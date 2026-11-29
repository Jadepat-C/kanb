//! `kanban rekey`: re-encrypt every secret stored in the database from one SECRET_KEY to another.
//!
//! Used to move to a new key, or to give a copy of the database (a test or standby server) a key of its own.
//! The old key comes from OLD_SECRET_KEY and the new one from SECRET_KEY, both from the environment, so neither
//! shows up in the process list or shell history.
//!
//! It doesn't rely on a list of which columns hold secrets: every text, JSON and text-array column is scanned for
//! values carrying the "enc:v1:" prefix, so secrets added in later versions are covered too. Everything runs in one
//! transaction: if any encrypted value can't be opened with the old key (and isn't already under the new one),
//! nothing is changed. Values already under the new key are left alone, so running it twice is harmless.

use aes_gcm::Aes256Gcm;
use anyhow::Context;
use serde_json::Value;
use sqlx::{Connection, PgConnection};

use crate::crypto;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Text,
    Json,
    Array,
}

struct Keys {
    old: Aes256Gcm,
    new: Aes256Gcm,
}

impl Keys {
    /// One stored value → (value under the new key, whether it changed). Plain values pass through.
    fn convert(&self, v: &str) -> anyhow::Result<(String, bool)> {
        if !crypto::is_sealed(v) {
            return Ok((v.to_string(), false));
        }
        match crypto::open_with(&self.old, v) {
            Ok(plain) => Ok((crypto::seal_with(&self.new, &plain), true)),
            // already re-encrypted by an earlier run
            Err(_) if crypto::open_with(&self.new, v).is_ok() => Ok((v.to_string(), false)),
            Err(e) => Err(e),
        }
    }

    /// Walks a JSON document and converts every string value; returns how many changed.
    fn convert_json(&self, v: &mut Value) -> anyhow::Result<usize> {
        Ok(match v {
            Value::String(s) => {
                let (out, changed) = self.convert(s)?;
                *s = out;
                usize::from(changed)
            }
            Value::Array(items) => items.iter_mut().map(|i| self.convert_json(i)).sum::<anyhow::Result<usize>>()?,
            Value::Object(map) => map.values_mut().map(|i| self.convert_json(i)).sum::<anyhow::Result<usize>>()?,
            _ => 0,
        })
    }
}

fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

pub async fn run(database_url: &str, new_key: Option<&str>, dry_run: bool) -> anyhow::Result<()> {
    let old_hex = std::env::var("OLD_SECRET_KEY").ok().filter(|k| !k.trim().is_empty()).context("set OLD_SECRET_KEY to the key the secrets are encrypted with now")?;
    let new_hex = new_key.map(str::trim).filter(|k| !k.is_empty()).context("set SECRET_KEY to the new key (`kanban gen-key` makes one)")?;
    anyhow::ensure!(old_hex.trim() != new_hex, "OLD_SECRET_KEY and SECRET_KEY are the same key");
    let keys = Keys { old: crypto::cipher(&old_hex).context("OLD_SECRET_KEY")?, new: crypto::cipher(new_hex).context("SECRET_KEY")? };

    let mut conn = PgConnection::connect(database_url).await.context("connecting to database")?;
    let mut tx = conn.begin().await?;
    let columns: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT c.table_name::text, c.column_name::text, c.data_type::text, c.udt_name::text
           FROM information_schema.columns c
           JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
          WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE' AND c.is_generated = 'NEVER'
            AND c.table_name <> '_sqlx_migrations'
            AND (c.data_type IN ('text', 'character varying', 'json', 'jsonb') OR c.udt_name IN ('_text', '_varchar'))
          ORDER BY 1, 2",
    )
    .fetch_all(&mut *tx)
    .await?;

    let mut report: Vec<(String, usize)> = Vec::new();
    for (table, column, data_type, udt) in columns {
        let kind = match data_type.as_str() {
            "json" | "jsonb" => Kind::Json,
            "ARRAY" => Kind::Array,
            _ => Kind::Text,
        };
        let (t, c) = (ident(&table), ident(&column));
        let place = format!("{table}.{column}");
        let mut changed = 0usize;
        match kind {
            Kind::Text | Kind::Json => {
                let filter = if kind == Kind::Text { format!("{c} LIKE 'enc:v1:%'") } else { format!("{c}::text LIKE '%enc:v1:%'") };
                let rows: Vec<(String, String)> =
                    sqlx::query_as(sqlf!("SELECT ctid::text, {c}::text FROM {t} WHERE {filter}")).fetch_all(&mut *tx).await?;
                for (ctid, value) in rows {
                    let (out, n) = if kind == Kind::Text {
                        let (out, ch) = keys.convert(&value).with_context(|| format!("can't decrypt a value in {place} with OLD_SECRET_KEY"))?;
                        (out, usize::from(ch))
                    } else {
                        let mut doc: Value = serde_json::from_str(&value)?;
                        let n = keys.convert_json(&mut doc).with_context(|| format!("can't decrypt a value in {place} with OLD_SECRET_KEY"))?;
                        (doc.to_string(), n)
                    };
                    if n > 0 {
                        sqlx::query(sqlf!("UPDATE {t} SET {c} = $2::text::{} WHERE ctid = $1::tid", ident(&udt)))
                            .bind(&ctid)
                            .bind(&out)
                            .execute(&mut *tx)
                            .await?;
                        changed += n;
                    }
                }
            }
            Kind::Array => {
                let rows: Vec<(String, Vec<Option<String>>)> = sqlx::query_as(sqlf!(
                    "SELECT ctid::text, {c}::text[] FROM {t} WHERE EXISTS (SELECT 1 FROM unnest({c}) x WHERE x LIKE 'enc:v1:%')"
                ))
                .fetch_all(&mut *tx)
                .await?;
                for (ctid, items) in rows {
                    let mut n = 0;
                    let mut out = Vec::with_capacity(items.len());
                    for item in items {
                        out.push(match item {
                            Some(v) => {
                                let (o, ch) = keys.convert(&v).with_context(|| format!("can't decrypt a value in {place} with OLD_SECRET_KEY"))?;
                                n += usize::from(ch);
                                Some(o)
                            }
                            None => None,
                        });
                    }
                    if n > 0 {
                        sqlx::query(sqlf!("UPDATE {t} SET {c} = $2::text[] WHERE ctid = $1::tid")).bind(&ctid).bind(&out).execute(&mut *tx).await?;
                        changed += n;
                    }
                }
            }
        }
        if changed > 0 {
            report.push((place, changed));
        }
    }

    let total: usize = report.iter().map(|(_, n)| n).sum();
    let detail = report.iter().map(|(p, n)| format!("{p} {n}")).collect::<Vec<_>>().join(", ");
    if dry_run {
        tx.rollback().await?;
        println!("dry run: would re-encrypt {total} secret(s){}", if detail.is_empty() { String::new() } else { format!(": {detail}") });
    } else {
        tx.commit().await?;
        println!("re-encrypted {total} secret(s){}", if detail.is_empty() { String::new() } else { format!(": {detail}") });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys() -> Keys {
        Keys { old: crypto::cipher(&crypto::new_key()).unwrap(), new: crypto::cipher(&crypto::new_key()).unwrap() }
    }

    #[test]
    fn converts_text_and_leaves_plain_values() {
        let k = keys();
        let sealed = crypto::seal_with(&k.old, "smtp-password");
        let (out, changed) = k.convert(&sealed).unwrap();
        assert!(changed && out != sealed);
        assert_eq!(crypto::open_with(&k.new, &out).unwrap(), "smtp-password");
        assert!(crypto::open_with(&k.old, &out).is_err());
        assert_eq!(k.convert("plain text").unwrap(), ("plain text".to_string(), false));
    }

    #[test]
    fn second_run_is_a_no_op_and_wrong_key_fails() {
        let k = keys();
        let under_new = crypto::seal_with(&k.new, "x");
        assert_eq!(k.convert(&under_new).unwrap(), (under_new.clone(), false));
        let stranger = crypto::seal_with(&crypto::cipher(&crypto::new_key()).unwrap(), "x");
        assert!(k.convert(&stranger).is_err());
    }

    #[test]
    fn walks_nested_json() {
        let k = keys();
        let mut doc = serde_json::json!({
            "host": "smtp.example.com",
            "password": crypto::seal_with(&k.old, "pw"),
            "list": [crypto::seal_with(&k.old, "a"), 3, null, {"deep": crypto::seal_with(&k.old, "b")}],
        });
        assert_eq!(k.convert_json(&mut doc).unwrap(), 3);
        assert_eq!(doc["host"], "smtp.example.com");
        assert_eq!(crypto::open_with(&k.new, doc["password"].as_str().unwrap()).unwrap(), "pw");
        assert_eq!(crypto::open_with(&k.new, doc["list"][3]["deep"].as_str().unwrap()).unwrap(), "b");
    }
}
