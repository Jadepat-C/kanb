//! Attachments. The object store is private: every upload and download streams through
//! this service, which checks board permissions first. Nothing is presigned or public.

use std::sync::Arc;

use axum::{
    Json,
    body::Body,
    extract::{Multipart, Path, Query, State},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use futures::TryStreamExt;
use anyhow::Context;
use object_store::{
    ObjectStore, ObjectStoreExt, PutPayload, WriteMultipart, aws::AmazonS3Builder, local::LocalFileSystem, path::Path as ObjPath,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::{
    AppState,
    auth::{CurrentUser, SuperAdmin},
    cards::{Attachment, log_event},
    config::Config,
    error::{AppError, AppResult},
    perms::{self, board_access},
};

/// Only these are ever rendered inline by the browser; everything else (incl. SVG/HTML) is a download.
const INLINE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];
const MULTIPART_THRESHOLD: usize = 8 * 1024 * 1024;
/// A standby writes to its own disk, which has no minimum part size (S3 wants 5 MB+): small pieces keep a large upload
/// to a few MB of memory there, where memory is tight.
const STANDBY_PART: usize = 1024 * 1024;

pub fn build_store(c: &Config) -> anyhow::Result<Arc<dyn ObjectStore>> {
    if c.standby() {
        match c.standby_files_dir() {
            Some(d) => tracing::warn!(dir = d, "standby mode: new uploads are kept in STANDBY_FILES_DIR; older files are on the main server"),
            None => tracing::warn!("standby mode: attachments and pictures are unavailable (no file store)"),
        }
        return Ok(Arc::new(StandbyStore::new(c.standby_files_dir())?));
    }
    let s3 = AmazonS3Builder::new()
        .with_endpoint(&c.s3_endpoint)
        .with_allow_http(true)
        .with_virtual_hosted_style_request(false)
        .with_bucket_name(&c.s3_bucket)
        .with_region(&c.s3_region)
        .with_access_key_id(&c.s3_access_key)
        .with_secret_access_key(&c.s3_secret_key)
        .build()?;
    Ok(Arc::new(s3))
}

pub(crate) fn clean_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = base.chars().filter(|c| !c.is_control() && *c != '"').take(200).collect();
    let s = s.trim().to_string();
    if s.is_empty() { "file".into() } else { s }
}

#[derive(Deserialize)]
pub struct UploadQuery {
    inline: Option<String>,
}

pub async fn upload(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(card_id): Path<Uuid>,
    Query(q): Query<UploadQuery>,
    mut mp: Multipart,
) -> AppResult<Json<Attachment>> {
    if state.config.standby() && state.config.standby_files_dir().is_none() {
        return Err(AppError::FilesUnavailable); // before reading the upload
    }
    let inline = q.inline.as_deref().is_some_and(|v| !matches!(v, "0" | "false"));
    let (board_id, creator) = perms::card_owner(&state.db, card_id).await?;
    let access = board_access(&state.db, &u, board_id).await?;
    // pasting an image into the description (or a comment) is part of editing the card (or commenting)
    if inline {
        if !(access.can_on(perms::ATTACHMENTS_UPLOAD, creator) || access.can_on(perms::CARDS_EDIT, creator) || access.can(perms::COMMENTS_CREATE)) {
            return Err(AppError::Forbidden);
        }
    } else {
        access.require_on(perms::ATTACHMENTS_UPLOAD, creator)?;
    }
    let max = state.config.max_upload_mb * 1024 * 1024;
    // what's left under MAX_STORAGE_GB (None = no limit). Uploads running at the same moment can each use the same
    // remaining space, so the limit can be passed by at most a few uploads' worth: it's a budget, not a hard quota.
    let room = match storage_limit(&state) {
        Some(limit) => {
            let left = limit.saturating_sub(storage_used(&state.db).await?);
            if left == 0 {
                return Err(AppError::StorageFull);
            }
            Some(left)
        }
        None => None,
    };
    // a standby keeps new uploads on its own disk, with a limit of its own
    let room = match standby_room(&state).await? {
        Some(0) => return Err(AppError::StorageFull),
        Some(left) => Some(room.map_or(left, |r| r.min(left))),
        None => room,
    };

    // one of UPLOAD_SLOTS, held while the file is received (that's what takes memory)
    let _slot = state.uploads.acquire().await.expect("semaphore never closed");
    let mut field = loop {
        match mp.next_field().await.map_err(|_| AppError::BadRequest("invalid_upload"))? {
            Some(f) if f.name() == Some("file") => break f,
            Some(_) => continue,
            None => return Err(AppError::BadRequest("invalid_upload")),
        }
    };
    let filename = clean_filename(field.file_name().unwrap_or("file"));
    let declared = field.content_type().map(|s| s.to_ascii_lowercase());
    let content_type = match declared {
        Some(ct) if !ct.is_empty() && ct != "application/octet-stream" => ct,
        _ => mime_guess::from_path(&filename).first_or_octet_stream().essence_str().to_string(),
    };
    if inline && !INLINE_TYPES.contains(&content_type.as_str()) {
        return Err(AppError::BadRequest("not_an_image"));
    }

    let id = Uuid::now_v7();
    let key = format!("boards/{board_id}/{id}");
    let path = ObjPath::from(key.as_str());

    // Small files: buffer and PUT once. Large files: switch to a streamed multipart upload.
    let part = if state.config.standby_files_dir().is_some() { STANDBY_PART } else { MULTIPART_THRESHOLD };
    let mut buf: Vec<u8> = Vec::new();
    let mut writer: Option<WriteMultipart> = None;
    let mut size: usize = 0;
    let read_err = |_| AppError::BadRequest("invalid_upload");
    while let Some(chunk) = field.chunk().await.map_err(read_err)? {
        size += chunk.len();
        let over = if size > max {
            Some(AppError::TooLarge)
        } else if room.is_some_and(|r| size as u64 > r) {
            Some(AppError::StorageFull)
        } else {
            None
        };
        if let Some(e) = over {
            if let Some(w) = writer.take() {
                let _ = w.abort().await;
            }
            return Err(e);
        }
        match writer.as_mut() {
            Some(w) => {
                w.wait_for_capacity(4).await?;
                w.write(&chunk);
            }
            None => {
                buf.extend_from_slice(&chunk);
                if buf.len() > part {
                    let upload = state.store.put_multipart(&path).await?;
                    let mut w = WriteMultipart::new_with_chunk_size(upload, part);
                    w.write(&buf);
                    buf = Vec::new();
                    writer = Some(w);
                }
            }
        }
    }
    match writer {
        Some(w) => {
            w.finish().await?;
        }
        None => {
            state.store.put(&path, PutPayload::from(Bytes::from(buf))).await?;
        }
    }

    let mut tx = state.db.begin().await?;
    let att: Attachment = sqlx::query_as(
        "INSERT INTO attachments (id, board_id, card_id, uploaded_by, filename, content_type, size, object_key, is_inline)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, filename, content_type, size, is_inline, uploaded_by, created_at",
    )
    .bind(id)
    .bind(board_id)
    .bind(card_id)
    .bind(u.id)
    .bind(&filename)
    .bind(&content_type)
    .bind(size as i64)
    .bind(&key)
    .bind(inline)
    .fetch_one(&mut *tx)
    .await?;
    if !inline {
        log_event(&mut tx, card_id, board_id, u.id, "attachment_added", json!({ "filename": filename })).await?;
    }
    tx.commit().await?;
    state.hub.notify(board_id, "attachment", Some(card_id), u.id);
    Ok(Json(att))
}

/// Upload routes: the multipart parser (multer) reads everything the connection has ready into its own buffer before
/// handing out a piece, so a fast sender (or nginx with a full buffer) put a whole upload in memory: about the file's
/// size per upload in progress. Handing it the body one piece per poll keeps that to one piece; the upload code then
/// streams it on to the file store as before.
pub async fn one_piece_at_a_time(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let req = req.map(|body| Body::from_stream(OnePieceAtATime { inner: body.into_data_stream(), gave: false }));
    next.run(req).await
}

struct OnePieceAtATime<S> {
    inner: S,
    gave: bool,
}

impl<S: futures::Stream + Unpin> futures::Stream for OnePieceAtATime<S> {
    type Item = S::Item;
    fn poll_next(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<Option<S::Item>> {
        use std::task::Poll;
        if self.gave {
            // "nothing yet" once after every piece (and ask to be polled again at once): the reader stops there and
            // passes on what it has instead of reading ahead
            self.gave = false;
            cx.waker().wake_by_ref();
            return Poll::Pending;
        }
        let r = std::pin::Pin::new(&mut self.inner).poll_next(cx);
        if let Poll::Ready(Some(_)) = r {
            self.gave = true;
        }
        r
    }
}

/// MAX_STORAGE_GB in bytes, or None when there's no limit.
pub fn storage_limit(state: &AppState) -> Option<u64> {
    let gb = state.config.max_storage_gb;
    (gb.is_finite() && gb > 0.0).then(|| (gb * 1e9) as u64)
}

/// Bytes taken by uploaded files that still exist (a deleted attachment's file is removed right away).
pub async fn storage_used(db: &sqlx::PgPool) -> AppResult<u64> {
    let used: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size), 0)::bigint FROM attachments WHERE deleted_at IS NULL")
        .fetch_one(db)
        .await?;
    Ok(used.max(0) as u64)
}

#[derive(Serialize, sqlx::FromRow)]
pub struct BoardStorage {
    id: Uuid,
    name: String,
    bytes: i64,
    files: i64,
}

#[derive(Serialize)]
pub struct StorageReport {
    used_bytes: u64,
    /// None = no limit
    limit_bytes: Option<u64>,
    /// the boards whose files take the most space, largest first
    boards: Vec<BoardStorage>,
}

/// GET /admin/storage: how much space uploads take, against MAX_STORAGE_GB.
pub async fn storage_report(State(state): State<AppState>, _a: SuperAdmin) -> AppResult<Json<StorageReport>> {
    let boards: Vec<BoardStorage> = sqlx::query_as(
        "SELECT b.id, b.name, SUM(a.size)::bigint AS bytes, COUNT(*) AS files
         FROM attachments a JOIN boards b ON b.id = a.board_id
         WHERE a.deleted_at IS NULL
         GROUP BY b.id, b.name ORDER BY bytes DESC LIMIT 10",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(StorageReport { used_bytes: storage_used(&state.db).await?, limit_bytes: storage_limit(&state), boards }))
}

#[derive(Deserialize)]
pub struct DownloadQuery {
    /// `?download`, `?download=1` or `?download=true` force a download
    download: Option<String>,
}

impl DownloadQuery {
    pub(crate) fn forced(&self) -> bool {
        self.download.as_deref().is_some_and(|v| !matches!(v, "0" | "false"))
    }
}

/// RFC 6266 / 5987 header that survives non-ASCII (e.g. Thai) filenames.
pub(crate) fn content_disposition(kind: &str, filename: &str) -> String {
    let ascii: String = filename.chars().map(|c| if c.is_ascii_graphic() || c == ' ' { c } else { '_' }).collect();
    let mut enc = String::new();
    for b in filename.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            enc.push(b as char);
        } else {
            enc.push_str(&format!("%{b:02X}"));
        }
    }
    format!("{kind}; filename=\"{ascii}\"; filename*=UTF-8''{enc}")
}

pub async fn download(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<DownloadQuery>,
) -> AppResult<Response> {
    let row: (Uuid, String, String, String, i64, Option<Uuid>) = sqlx::query_as(
        "SELECT board_id, filename, content_type, object_key, size, card_id FROM attachments WHERE id = $1 AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_one(&state.db)
    .await?;
    let (board_id, filename, content_type, key, size, card_id) = row;
    match card_id {
        // a file on an archived card needs "archive.view", like the card
        Some(card) => {
            perms::card_for_read(&state.db, &u, card).await?;
        }
        None => {
            board_access(&state.db, &u, board_id).await?;
        }
    }
    serve(&state, &filename, &content_type, &key, size, q.forced(), "private, max-age=86400").await
}

/// Streams a stored file: images inline, everything else as a download, never sniffed or run as a page.
pub(crate) async fn serve(state: &AppState, filename: &str, content_type: &str, key: &str, size: i64, forced: bool, cache: &'static str) -> AppResult<Response> {
    let obj = state.store.get(&ObjPath::from(key)).await?;
    let stream = obj.into_stream().map_err(std::io::Error::other);

    let inline = !forced && INLINE_TYPES.contains(&content_type);
    let ct = if inline { content_type } else { "application/octet-stream" };
    let mut resp = Body::from_stream(stream).into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(ct).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(size));
    if let Ok(v) = HeaderValue::from_str(&content_disposition(if inline { "inline" } else { "attachment" }, filename)) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; sandbox"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    Ok(resp)
}

pub async fn delete_attachment(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (board_id, card_id, uploaded_by, filename, key, is_inline): (Uuid, Option<Uuid>, Option<Uuid>, String, String, bool) =
        sqlx::query_as(
            "SELECT board_id, card_id, uploaded_by, filename, object_key, is_inline FROM attachments WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let access = board_access(&state.db, &u, board_id).await?;
    match card_id {
        // an archived card's files stay until it's restored (or deleted for good), whoever uploaded them
        Some(c) => {
            let (_, owner) = perms::card_owner(&state.db, c).await?;
            if uploaded_by != Some(u.id) {
                access.require_on(perms::ATTACHMENTS_DELETE, owner)?;
            }
        }
        None if uploaded_by != Some(u.id) => access.require_all(perms::ATTACHMENTS_DELETE)?,
        None => {}
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE attachments SET deleted_at = now() WHERE id = $1").bind(id).execute(&mut *tx).await?;
    if let (Some(card_id), false) = (card_id, is_inline) {
        log_event(&mut tx, card_id, board_id, u.id, "attachment_removed", json!({ "filename": filename })).await?;
    }
    tx.commit().await?;
    if let Err(e) = state.store.delete(&ObjPath::from(key.as_str())).await {
        tracing::warn!(error = %e, %key, "object delete failed (row already marked deleted)");
    }
    state.hub.notify(board_id, "attachment", card_id, u.id);
    Ok(Json(json!({ "ok": true })))
}

// ---------- permanent deletion helpers ----------

/// Best-effort removal of stored objects after their rows are gone (a failure only leaves an orphan file).
pub async fn delete_objects(store: &Arc<dyn ObjectStore>, keys: Vec<String>) {
    for key in keys {
        match store.delete(&ObjPath::from(key.as_str())).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => {}
            Err(e) => tracing::warn!(error = %e, %key, "object delete failed"),
        }
    }
}

/// Deletes every object under `boards/<id>/` (catches anything not tracked in the database too).
pub async fn delete_board_objects(store: &Arc<dyn ObjectStore>, board_id: Uuid) -> usize {
    let prefix = ObjPath::from(format!("boards/{board_id}"));
    let keys: Vec<String> = match store.list(Some(&prefix)).map_ok(|m| m.location.to_string()).try_collect().await {
        Ok(k) => k,
        Err(e) => {
            tracing::warn!(error = %e, %board_id, "listing board objects failed");
            return 0;
        }
    };
    let n = keys.len();
    delete_objects(store, keys).await;
    n
}

/// Permanently deletes a card and its comments/log/attachments, inside `tx`.
/// Returns the object keys to delete once the transaction commits. Images that another card or
/// comment on the board still references (e.g. after "Duplicate") are kept and detached instead.
pub async fn purge_card_rows(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    card_id: Uuid,
    board_id: Uuid,
) -> AppResult<Vec<String>> {
    let atts: Vec<(Uuid, String)> = sqlx::query_as("SELECT id, object_key FROM attachments WHERE card_id = $1")
        .bind(card_id)
        .fetch_all(&mut **tx)
        .await?;
    let mut keys = Vec::new();
    for (aid, key) in atts {
        let needle = aid.to_string();
        let (used,): (bool,) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM cards WHERE board_id = $1 AND id <> $2 AND strpos(description, $3) > 0)
                 OR EXISTS (SELECT 1 FROM comments cm JOIN cards c ON c.id = cm.card_id
                            WHERE c.board_id = $1 AND cm.card_id <> $2 AND strpos(cm.body, $3) > 0)
                 OR EXISTS (SELECT 1 FROM card_templates t WHERE t.board_id = $1 AND strpos(t.description, $3) > 0)",
        )
        .bind(board_id)
        .bind(card_id)
        .bind(&needle)
        .fetch_one(&mut **tx)
        .await?;
        if used {
            sqlx::query("UPDATE attachments SET card_id = NULL WHERE id = $1").bind(aid).execute(&mut **tx).await?;
        } else {
            keys.push(key);
        }
    }
    // comments, events, labels, assignees and attachment rows go with the card (ON DELETE CASCADE)
    sqlx::query("DELETE FROM cards WHERE id = $1").bind(card_id).execute(&mut **tx).await?;
    Ok(keys)
}

/// The file store in standby mode (STANDBY_DATA_AS_OF): a backup server stands in with a copy of the database.
///
/// Without STANDBY_FILES_DIR every call fails at once with `files_unavailable`, instead of retrying a file store
/// that isn't there for minutes. With it, files uploaded on the standby are kept in that folder (and moved to the
/// main file store at switch-back by `kanban import-files`); a file that isn't in the folder was uploaded before the
/// copy and lives on the main server only, so reading it answers `file_on_main_server`.
#[derive(Debug)]
pub struct StandbyStore {
    local: Option<LocalFileSystem>,
}

pub const STANDBY_STORE: &str = "standby";
/// marks "this file is on the main server" (see AppError::FileOnMainServer)
pub const STANDBY_MAIN_ONLY: &str = "standby-main-only";

fn standby_err() -> object_store::Error {
    object_store::Error::Generic { store: STANDBY_STORE, source: "files are unavailable on the standby server".into() }
}

fn on_main(e: object_store::Error) -> object_store::Error {
    match e {
        object_store::Error::NotFound { path, .. } => object_store::Error::Generic {
            store: STANDBY_MAIN_ONLY,
            source: format!("{path} is on the main server only").into(),
        },
        other => other,
    }
}

impl StandbyStore {
    pub fn new(dir: Option<&str>) -> anyhow::Result<Self> {
        let local = match dir {
            None => None,
            Some(d) => {
                std::fs::create_dir_all(d).with_context(|| format!("STANDBY_FILES_DIR {d}"))?;
                Some(LocalFileSystem::new_with_prefix(d).with_context(|| format!("STANDBY_FILES_DIR {d}"))?.with_automatic_cleanup(true))
            }
        };
        Ok(Self { local })
    }

    fn local(&self) -> object_store::Result<&LocalFileSystem> {
        self.local.as_ref().ok_or_else(standby_err)
    }
}

impl std::fmt::Display for StandbyStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StandbyStore")
    }
}

#[async_trait::async_trait]
impl ObjectStore for StandbyStore {
    async fn put_opts(&self, p: &ObjPath, v: PutPayload, o: object_store::PutOptions) -> object_store::Result<object_store::PutResult> {
        self.local()?.put_opts(p, v, o).await
    }
    async fn put_multipart_opts(
        &self,
        p: &ObjPath,
        o: object_store::PutMultipartOptions,
    ) -> object_store::Result<Box<dyn object_store::MultipartUpload>> {
        self.local()?.put_multipart_opts(p, o).await
    }
    async fn get_opts(&self, p: &ObjPath, o: object_store::GetOptions) -> object_store::Result<object_store::GetResult> {
        self.local()?.get_opts(p, o).await.map_err(on_main)
    }
    fn delete_stream(
        &self,
        locations: futures::stream::BoxStream<'static, object_store::Result<ObjPath>>,
    ) -> futures::stream::BoxStream<'static, object_store::Result<ObjPath>> {
        use futures::StreamExt;
        match &self.local {
            // a file from before the copy isn't here: NotFound, which every caller already accepts (the main
            // server's copy stays, as an unused file)
            Some(l) => l.delete_stream(locations),
            None => locations.map(|_| Err(standby_err())).boxed(),
        }
    }
    fn list(&self, prefix: Option<&ObjPath>) -> futures::stream::BoxStream<'static, object_store::Result<object_store::ObjectMeta>> {
        use futures::StreamExt;
        match &self.local {
            Some(l) => l.list(prefix),
            None => futures::stream::once(async { Err(standby_err()) }).boxed(),
        }
    }
    async fn list_with_delimiter(&self, prefix: Option<&ObjPath>) -> object_store::Result<object_store::ListResult> {
        self.local()?.list_with_delimiter(prefix).await
    }
    async fn copy_opts(&self, from: &ObjPath, to: &ObjPath, o: object_store::CopyOptions) -> object_store::Result<()> {
        self.local()?.copy_opts(from, to, o).await.map_err(on_main)
    }
}

/// Standby with STANDBY_FILES_DIR: what's left under STANDBY_FILES_MAX_GB (None = no limit). Not on a normal server.
pub async fn standby_room(state: &AppState) -> AppResult<Option<u64>> {
    let gb = state.config.standby_files_max_gb;
    if state.config.standby_files_dir().is_none() || !(gb.is_finite() && gb > 0.0) {
        return Ok(None);
    }
    let used: u64 = state.store.list(None).map_ok(|m| m.size).try_fold(0u64, |a, n| async move { Ok(a + n) }).await?;
    Ok(Some(((gb * 1e9) as u64).saturating_sub(used)))
}
