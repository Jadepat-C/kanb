//! "My day": the open cards assigned to me (and, if I choose, the ones I watch or created) that are due soon (or
//! overdue) or already started, across every board I'm a member of. The page groups them by the viewer's own days
//! (overdue, today, the coming days, started), so this only narrows them down: due by the end of the look-ahead plus a
//! day's margin for time zones, or starting within a day.

use axum::extract::State;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::AppState;

/// enough for a to-do list; anyone with more cards than this due within a week has a different problem
const LIMIT: i64 = 300;

/// Each person's "My day" choices (Profile → My day), kept in users.my_day.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct Prefs {
    /// shown on the boards page at all
    pub show: bool,
    /// days after today to look ahead (0 = today only)
    pub days: i32,
    /// also the cards I watch / created, not only those assigned to me
    pub watching: bool,
    pub created: bool,
    /// the "Overdue" and "Started" groups
    pub overdue: bool,
    pub started: bool,
    /// cards per group before "show more" (0 = all)
    pub per_group: i32,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { show: true, days: 7, watching: false, created: false, overdue: true, started: true, per_group: 5 }
    }
}

pub const DAYS: &[i32] = &[0, 1, 3, 7, 14, 30];
pub const PER_GROUP: &[i32] = &[0, 3, 5, 10];

impl Prefs {
    /// What's stored, with the defaults for anything missing (or anything an older version stored differently).
    pub fn of(v: &Value) -> Prefs {
        serde_json::from_value::<Prefs>(v.clone()).ok().filter(|p| p.validate().is_ok()).unwrap_or_default()
    }
    pub fn validate(&self) -> AppResult<()> {
        if DAYS.contains(&self.days) && PER_GROUP.contains(&self.per_group) { Ok(()) } else { Err(AppError::BadRequest("invalid_my_day")) }
    }
}

#[derive(Serialize, sqlx::FromRow)]
pub struct AgendaCard {
    id: Uuid,
    board_id: Uuid,
    board_name: String,
    board_color: String,
    list_name: String,
    number: i32,
    title: String,
    start_at: Option<DateTime<Utc>>,
    due_at: Option<DateTime<Utc>>,
    priority: i16,
    status_id: Option<Uuid>,
    status_name: Option<String>,
    status_color: Option<String>,
    labels: Value,
    /// the board's first "done" status: ticking the card off sets it (null: the board has none)
    done_status_id: Option<Uuid>,
    /// may I change this card's status (roles can be limited to the cards their members created)
    can_status: bool,
    /// why it's on my list: "assigned", "watching" or "created"
    reason: String,
}

pub async fn mine(State(state): State<AppState>, CurrentUser(u): CurrentUser) -> AppResult<axum::response::Response> {
    let p = Prefs::of(&u.my_day);
    // only boards I'm still a member of, even for super admins: this is my list, not everything I could see
    let cards: Vec<AgendaCard> = sqlx::query_as(
        "SELECT c.id, c.board_id, b.name AS board_name, b.color AS board_color, l.name AS list_name, c.number, c.title,
                c.start_at, c.due_at, c.priority, c.status_id, s.name AS status_name, s.color AS status_color,
                COALESCE((SELECT json_agg(json_build_object('name', x.name, 'color', x.color) ORDER BY x.name)
                          FROM card_labels cl JOIN labels x ON x.id = cl.label_id WHERE cl.card_id = c.id), '[]'::json) AS labels,
                (SELECT d.id FROM board_statuses d WHERE d.board_id = b.id AND d.is_done ORDER BY d.position, d.name LIMIT 1) AS done_status_id,
                COALESCE($2 OR r.is_owner OR ('cards.status' = ANY(r.permissions) AND (NOT r.own_cards_only OR c.created_by = $1)), false) AS can_status,
                CASE WHEN EXISTS (SELECT 1 FROM card_assignees a WHERE a.card_id = c.id AND a.user_id = $1) THEN 'assigned'
                     WHEN EXISTS (SELECT 1 FROM card_watchers w WHERE w.card_id = c.id AND w.user_id = $1) THEN 'watching'
                     ELSE 'created' END AS reason
         FROM cards c
         JOIN boards b ON b.id = c.board_id
         JOIN lists l ON l.id = c.list_id
         JOIN board_members m ON m.board_id = b.id AND m.user_id = $1
         JOIN board_roles r ON r.id = m.role_id
         LEFT JOIN board_statuses s ON s.id = c.status_id
         WHERE (EXISTS (SELECT 1 FROM card_assignees a WHERE a.card_id = c.id AND a.user_id = $1)
                OR ($5 AND EXISTS (SELECT 1 FROM card_watchers w WHERE w.card_id = c.id AND w.user_id = $1))
                OR ($6 AND c.created_by = $1))
           AND c.archived_at IS NULL AND l.archived_at IS NULL AND b.archived_at IS NULL
           AND NOT COALESCE(s.is_done, false)
           AND (c.due_at < now() + make_interval(days => $4 + 2) OR ($7 AND c.start_at < now() + interval '1 day'))
           AND ($8 OR c.due_at IS NULL OR c.due_at >= now() - interval '1 day')
         ORDER BY c.due_at NULLS LAST, c.priority DESC, c.number
         LIMIT $3",
    )
    .bind(u.id)
    .bind(u.is_super_admin)
    .bind(LIMIT)
    .bind(p.days)
    .bind(p.watching)
    .bind(p.created)
    .bind(p.started)
    .bind(p.overdue)
    .fetch_all(&state.db)
    .await?;
    crate::json_now(&cards)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_odd_choices_fall_back_to_the_defaults() {
        assert_eq!(Prefs::of(&serde_json::json!({})), Prefs::default());
        assert_eq!(Prefs::of(&serde_json::json!({"days": 99})), Prefs::default());
        assert_eq!(Prefs::of(&serde_json::json!({"days": 14})).days, 14);
        assert!(Prefs { per_group: 7, ..Prefs::default() }.validate().is_err());
    }
}
