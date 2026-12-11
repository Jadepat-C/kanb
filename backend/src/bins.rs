//! Bin columns: a card left in a bin column with no activity for the board's chosen number of days is archived
//! or permanently deleted by this job (the board's `bin_action` / `bin_days`).
//!
//! A card's last activity is the latest of: any change to the card (moves included), its history, comments,
//! time entries (when they were made or stopped; a running timer counts as now) and files. The clock never starts before the column became a bin (`lists.bin_since`), so marking
//! a column full of old cards as a bin, switching to "delete" or shortening the time doesn't clear it out at once.

use serde_json::json;
use uuid::Uuid;

use crate::AppState;

/// When the card was last touched, as SQL over `cards c` (the job's own events don't count).
pub const LAST_ACTIVITY_SQL: &str = "GREATEST(
    c.updated_at,
    (SELECT max(e.created_at) FROM card_events e WHERE e.card_id = c.id AND NOT (e.data ? 'auto')),
    (SELECT max(GREATEST(cm.created_at, cm.updated_at)) FROM comments cm WHERE cm.card_id = c.id),
    (SELECT max(CASE WHEN t.ended_at IS NULL THEN now() ELSE GREATEST(t.created_at, t.ended_at) END) FROM time_entries t WHERE t.card_id = c.id),
    (SELECT max(a.created_at) FROM attachments a WHERE a.card_id = c.id)
)";

/// Cards due for their bin's action: (card, board, action, column name).
fn due_sql() -> String {
    format!(
        "SELECT c.id, c.board_id, b.bin_action, l.name
         FROM cards c JOIN lists l ON l.id = c.list_id JOIN boards b ON b.id = c.board_id
         WHERE l.is_bin AND l.archived_at IS NULL AND c.archived_at IS NULL AND b.archived_at IS NULL
           AND GREATEST({LAST_ACTIVITY_SQL}, COALESCE(l.bin_since, '-infinity')) < now() - make_interval(days => b.bin_days)
         ORDER BY c.board_id
         LIMIT 500"
    )
}

pub fn spawn_job(state: AppState) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(900));
        loop {
            tick.tick().await;
            if let Err(e) = run(&state).await {
                tracing::warn!(error = %e, "bin column job failed");
                crate::metrics::job_failed("bins");
            }
        }
    });
}

/// One pass. Archived cards get an "archived" history entry with no person (shown as "Kanb") and `auto`
/// set, which keeps them out of personal and team-channel notifications; deleted cards are gone with
/// their files. Both are written to the admin audit log, one entry per board and pass.
pub async fn run(state: &AppState) -> anyhow::Result<()> {
    let rows: Vec<(Uuid, Uuid, String, String)> = sqlx::query_as(sqlx::AssertSqlSafe(due_sql())).fetch_all(&state.db).await?;
    let mut per_board: std::collections::BTreeMap<Uuid, (String, Vec<Uuid>)> = Default::default();
    for (card, board, action, list) in rows {
        let mut tx = state.db.begin().await?;
        // the card may have moved or been touched since the query: check again under a lock
        let still: Option<(bool,)> = sqlx::query_as(sqlf!(
            "SELECT true FROM cards c JOIN lists l ON l.id = c.list_id JOIN boards b ON b.id = c.board_id
             WHERE c.id = $1 AND l.is_bin AND c.archived_at IS NULL
               AND GREATEST({LAST_ACTIVITY_SQL}, COALESCE(l.bin_since, '-infinity')) < now() - make_interval(days => b.bin_days)
             FOR UPDATE OF c"
        ))
        .bind(card)
        .fetch_optional(&mut *tx)
        .await?;
        if still.is_none() {
            continue;
        }
        if action == "delete" {
            let keys = crate::files::purge_card_rows(&mut tx, card, board).await?;
            tx.commit().await?;
            crate::files::delete_objects(&state.store, keys).await;
        } else {
            sqlx::query("UPDATE cards SET archived_at = now() WHERE id = $1").bind(card).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO card_events (card_id, board_id, actor_id, kind, data) VALUES ($1, $2, NULL, 'archived', $3)")
                .bind(card)
                .bind(board)
                .bind(json!({ "auto": true, "list": list }))
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
        per_board.entry(board).or_insert_with(|| (action.clone(), vec![])).1.push(card);
    }
    for (board, (action, cards)) in per_board {
        tracing::info!(board = %board, action = %action, cards = cards.len(), "bin column cleared old cards");
        state.hub.notify(board, "card", None, Uuid::nil());
        crate::audit::log(
            state,
            None,
            if action == "delete" { "bin_deleted" } else { "bin_archived" },
            Some(board),
            None,
            json!({ "cards": cards.len() }),
        )
        .await;
    }
    Ok(())
}
