//! Recent cards: what a person opened last. Recorded when a card is opened, listed for the search palette
//! (all boards) and for one board's filter box. Access is checked again on every listing, so a card
//! that was archived, moved to an archived board or whose board the person left never shows up.

use std::collections::HashMap;

use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{AppState, auth::CurrentUser, error::AppResult, perms};

/// How many views are kept per person.
const KEEP: i64 = 50;
/// The most a listing returns.
const MAX: usize = 10;

/// Record that the caller opened this card. Anyone who may read the card can record it.
pub async fn record(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (board_id, _, archived) = perms::card_for_read(&state.db, &u, id).await?;
    // archived cards aren't listed again, so they aren't recorded either
    if !archived {
        sqlx::query(
            "INSERT INTO card_views (user_id, card_id, board_id) VALUES ($1, $2, $3)
             ON CONFLICT (user_id, card_id) DO UPDATE SET viewed_at = now(), board_id = EXCLUDED.board_id",
        )
        .bind(u.id)
        .bind(id)
        .bind(board_id)
        .execute(&state.db)
        .await?;
        sqlx::query(
            "DELETE FROM card_views WHERE user_id = $1 AND card_id IN
               (SELECT card_id FROM card_views WHERE user_id = $1 ORDER BY viewed_at DESC OFFSET $2)",
        )
        .bind(u.id)
        .bind(KEEP)
        .execute(&state.db)
        .await?;
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct RecentQuery {
    board_id: Option<Uuid>,
    limit: Option<usize>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct RecentCard {
    id: Uuid,
    board_id: Uuid,
    board_name: String,
    board_color: String,
    list_name: String,
    number: i32,
    title: String,
    viewed_at: chrono::DateTime<chrono::Utc>,
}

/// The caller's most recently opened cards, newest first: across every board, or for one board.
pub async fn list(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Query(q): Query<RecentQuery>,
) -> AppResult<Json<Vec<RecentCard>>> {
    let limit = q.limit.unwrap_or(5).clamp(1, MAX);
    let rows: Vec<RecentCard> = sqlx::query_as(
        "SELECT c.id, c.board_id, b.name AS board_name, b.color AS board_color, l.name AS list_name, c.number, c.title, v.viewed_at
         FROM card_views v
         JOIN cards c ON c.id = v.card_id AND c.archived_at IS NULL
         JOIN lists l ON l.id = c.list_id AND l.archived_at IS NULL
         JOIN boards b ON b.id = c.board_id AND b.archived_at IS NULL
         WHERE v.user_id = $1 AND ($2::uuid IS NULL OR c.board_id = $2)
         ORDER BY v.viewed_at DESC",
    )
    .bind(u.id)
    .bind(q.board_id)
    .fetch_all(&state.db)
    .await?;

    // the same access rules as opening the board (membership, department admin, super admin)
    let mut allowed: HashMap<Uuid, bool> = HashMap::new();
    let mut out = Vec::with_capacity(limit);
    for r in rows {
        let ok = match allowed.get(&r.board_id) {
            Some(ok) => *ok,
            None => {
                let ok = perms::board_access(&state.db, &u, r.board_id).await.is_ok();
                allowed.insert(r.board_id, ok);
                ok
            }
        };
        if ok {
            out.push(r);
            if out.len() == limit {
                break;
            }
        }
    }
    Ok(Json(out))
}
