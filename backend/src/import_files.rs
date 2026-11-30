//! `kanban import-files <folder>`: copy the files a standby kept (its STANDBY_FILES_DIR) into this server's file
//! store, at switch-back.
//!
//! Safe to run more than once, and on a folder from a machine you trust less than this one:
//! - only names Kanb itself gives files are copied (`boards/<uuid>/<uuid>`, `avatars/<uuid>`); anything else,
//!   symbolic links included, is skipped and reported;
//! - a file that's already in the store is never replaced: the same size counts as already copied, a different size
//!   is reported as a conflict (and the command fails, so a switch-back stops before using the copied database);
//! - every copy is checked (size) once it's in the store.
//!
//! Names are unique ids made when a file is uploaded, so a standby's file can't have the name of one already here.
//! It needs only the file store settings (S3_*); it doesn't touch the database.

use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use bytes::Bytes;
use object_store::{ObjectStore, ObjectStoreExt, PutPayload, WriteMultipart, path::Path as ObjPath};
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::config::Config;

const CHUNK: usize = 8 * 1024 * 1024;

/// A name Kanb gives stored files, or None.
fn valid_key(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    let id = |s: &str| Uuid::parse_str(s).is_ok_and(|u| u.hyphenated().to_string() == s);
    match parts.as_slice() {
        ["boards", board, file] => id(board) && id(file),
        ["avatars", file] => id(file),
        _ => false,
    }
}

/// Every entry under `dir` (not following symbolic links), as (relative name with '/', full path, is a plain file).
fn walk(dir: &Path) -> anyhow::Result<Vec<(String, PathBuf, bool)>> {
    let mut out = Vec::new();
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        for e in std::fs::read_dir(&d).with_context(|| format!("reading {}", d.display()))? {
            let e = e?;
            let ft = e.file_type()?; // the entry itself: a symbolic link stays a link
            let path = e.path();
            if ft.is_dir() {
                todo.push(path);
                continue;
            }
            let rel = path.strip_prefix(dir)?.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
            out.push((rel, path, ft.is_file()));
        }
    }
    out.sort();
    Ok(out)
}

async fn upload(store: &dyn ObjectStore, key: &ObjPath, path: &Path, size: u64) -> anyhow::Result<()> {
    let mut f = tokio::fs::File::open(path).await?;
    if size as usize <= CHUNK {
        let mut buf = Vec::with_capacity(size as usize);
        f.read_to_end(&mut buf).await?;
        store.put(key, PutPayload::from(Bytes::from(buf))).await?;
        return Ok(());
    }
    let mut w = WriteMultipart::new_with_chunk_size(store.put_multipart(key).await?, CHUNK);
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        if let Err(e) = w.wait_for_capacity(4).await {
            let _ = w.abort().await;
            return Err(e.into());
        }
        w.write(&buf[..n]);
    }
    w.finish().await?;
    Ok(())
}

pub async fn run(config: &Config, dir: &Path, dry_run: bool) -> anyhow::Result<()> {
    if config.standby() {
        bail!("this is a standby (STANDBY_DATA_AS_OF is set): run import-files on the main server");
    }
    if !dir.is_dir() {
        bail!("{} is not a folder", dir.display());
    }
    let store = crate::files::build_store(config)?;
    let (mut copied, mut present, mut skipped, mut conflicts, mut failed) = (0usize, 0usize, 0usize, 0usize, 0usize);
    let mut bytes = 0u64;
    for (rel, path, plain) in walk(dir)? {
        if !plain || !valid_key(&rel) {
            println!("skipped (not a Kanb file{}): {rel}", if plain { "" } else { ", not a plain file" });
            skipped += 1;
            continue;
        }
        let size = std::fs::symlink_metadata(&path)?.len();
        let key = ObjPath::from(rel.as_str());
        match store.head(&key).await {
            Ok(m) if m.size == size => {
                present += 1;
                continue;
            }
            Ok(m) => {
                println!("CONFLICT, not replaced: {rel} is here already with {} bytes, the standby's has {size}", m.size);
                conflicts += 1;
                continue;
            }
            Err(object_store::Error::NotFound { .. }) => {}
            Err(e) => {
                println!("FAILED: {rel}: checking the file store: {e}");
                failed += 1;
                continue;
            }
        }
        if dry_run {
            println!("would copy: {rel} ({size} bytes)");
            copied += 1;
            bytes += size;
            continue;
        }
        let res = match upload(store.as_ref(), &key, &path, size).await {
            Ok(()) => match store.head(&key).await {
                Ok(m) if m.size == size => Ok(()),
                Ok(m) => Err(anyhow::anyhow!("stored with {} bytes instead of {size}", m.size)),
                Err(e) => Err(anyhow::anyhow!("not found after copying: {e}")),
            },
            Err(e) => Err(e),
        };
        match res {
            Ok(()) => {
                copied += 1;
                bytes += size;
            }
            Err(e) => {
                println!("FAILED: {rel}: {e:#}");
                failed += 1;
            }
        }
    }
    println!(
        "{} {copied} file(s) ({bytes} bytes); already here: {present}; skipped: {skipped}; conflicts: {conflicts}; failed: {failed}",
        if dry_run { "would copy" } else { "copied" }
    );
    if conflicts + failed > 0 {
        bail!("{} file(s) not copied (see above)", conflicts + failed);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::valid_key;

    #[test]
    fn only_kanb_names() {
        let a = "0195f3c2-7d1e-7a00-8000-000000000001";
        let b = "0195f3c2-7d1e-7a00-8000-000000000002";
        assert!(valid_key(&format!("boards/{a}/{b}")));
        assert!(valid_key(&format!("avatars/{a}")));
        assert!(!valid_key(&format!("boards/{a}/{b}#1")));
        assert!(!valid_key(&format!("boards/{a}")));
        assert!(!valid_key(&format!("boards/{a}/../{b}")));
        assert!(!valid_key(&format!("other/{a}")));
        assert!(!valid_key(&format!("avatars/{}", a.to_uppercase())));
        assert!(!valid_key(&format!("avatars/{a}/x")));
        assert!(!valid_key(""));
    }
}
