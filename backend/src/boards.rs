//! Boards, lists (columns), labels, roles and members.

use axum::{
    Json,
    extract::{Path, Query, State},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    AppState,
    auth::CurrentUser,
    cards::{CardSummary, load_card_summaries},
    error::{AppError, AppResult},
    perms::{self, board_access, board_of_list},
    position,
};

#[derive(Serialize, sqlx::FromRow)]
pub struct Board {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub color: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// who new cards are assigned to (see [`AutoAssign`])
    pub auto_assign: serde_json::Value,
    /// bin columns: what happens to a card left in one ("archive" or "delete") after `bin_days` without activity
    pub bin_action: String,
    pub bin_days: i32,
}

/// The columns of [`Board`], for SELECT and RETURNING.
pub const BOARD_COLS: &str = "id, name, description, color, created_at, updated_at, auto_assign, bin_action, bin_days";

/// Board setting: assign every new card to its creator and/or chosen members. A card template's assignees, or
/// assignees picked for the card (a recurring rule's), take its place.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct AutoAssign {
    pub enabled: bool,
    pub creator: bool,
    pub user_ids: Vec<Uuid>,
}

impl AutoAssign {
    pub fn of(v: &serde_json::Value) -> AutoAssign {
        serde_json::from_value(v.clone()).unwrap_or_default()
    }
    /// who a card created by `creator` gets
    pub fn people(&self, creator: Uuid) -> Vec<Uuid> {
        if !self.enabled {
            return vec![];
        }
        let mut v: Vec<Uuid> = self.creator.then_some(creator).into_iter().chain(self.user_ids.iter().copied()).collect();
        v.dedup();
        v
    }
}

#[derive(Serialize, sqlx::FromRow)]
pub struct BoardListItem {
    id: Uuid,
    name: String,
    description: String,
    color: String,
    updated_at: DateTime<Utc>,
    is_member: bool,
    card_count: i64,
    done_count: i64,
    member_count: i64,
    /// [{id, display_name, avatar_color}] of members holding the owner role
    owners: serde_json::Value,
    archived_at: Option<DateTime<Utc>>,
    can_manage: bool,
    can_archive: bool,
    can_delete: bool,
}

#[derive(Deserialize)]
pub struct BoardsQuery {
    q: Option<String>,
    /// list archived boards instead of active ones
    #[serde(default)]
    archived: bool,
}

/// Boards visible to the user (super admins see all). `q` filters by name/description (substring; works for Thai).
pub async fn list_boards(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Query(q): Query<BoardsQuery>,
) -> AppResult<Json<Vec<BoardListItem>>> {
    let rows: Vec<BoardListItem> = sqlx::query_as(
        "SELECT b.id, b.name, b.description, b.color, b.updated_at,
                EXISTS (SELECT 1 FROM board_members m WHERE m.board_id = b.id AND m.user_id = $1) AS is_member,
                (SELECT count(*) FROM cards c JOIN lists l ON l.id = c.list_id
                 WHERE c.board_id = b.id AND c.archived_at IS NULL AND l.archived_at IS NULL) AS card_count,
                (SELECT count(*) FROM cards c JOIN lists l ON l.id = c.list_id JOIN board_statuses s ON s.id = c.status_id AND s.is_done
                 WHERE c.board_id = b.id AND c.archived_at IS NULL AND l.archived_at IS NULL) AS done_count,
                (SELECT count(*) FROM board_members m WHERE m.board_id = b.id) AS member_count,
                COALESCE((SELECT json_agg(json_build_object('id', u.id, 'display_name', u.display_name, 'username', u.username, 'avatar_color', u.avatar_color, 'avatar_id', u.avatar_id)
                                          ORDER BY lower(u.display_name))
                          FROM board_members m JOIN board_roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
                          WHERE m.board_id = b.id AND r.is_owner), '[]'::json) AS owners,
                b.archived_at,
                ($2 OR COALESCE((SELECT r.is_owner OR 'board.manage' = ANY(r.permissions) FROM board_members m
                                 JOIN board_roles r ON r.id = m.role_id WHERE m.board_id = b.id AND m.user_id = $1), false)) AS can_manage,
                ($2 OR COALESCE((SELECT r.is_owner OR 'board.archive' = ANY(r.permissions) FROM board_members m
                                 JOIN board_roles r ON r.id = m.role_id WHERE m.board_id = b.id AND m.user_id = $1), false)) AS can_archive,
                ($2 OR COALESCE((SELECT r.is_owner OR 'board.delete' = ANY(r.permissions) FROM board_members m
                                 JOIN board_roles r ON r.id = m.role_id WHERE m.board_id = b.id AND m.user_id = $1), false)) AS can_delete
         FROM boards b
         LEFT JOIN board_prefs p ON p.board_id = b.id AND p.user_id = $1
         WHERE (b.archived_at IS NOT NULL) = $4
           -- super admins see every board except other people's personal Getting started boards (Admin → Boards can show them)
           AND (($2 AND NOT b.is_tutorial) OR EXISTS (SELECT 1 FROM board_members m WHERE m.board_id = b.id AND m.user_id = $1))
           AND ($3::text IS NULL OR strpos(lower(b.name || ' ' || b.description), $3) > 0)
         ORDER BY CASE WHEN $4 THEN NULL ELSE p.position END NULLS FIRST, COALESCE(b.archived_at, b.updated_at) DESC",
    )
    .bind(u.id)
    .bind(u.is_super_admin)
    .bind(q.q.as_ref().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()))
    .bind(q.archived)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct CreateBoard {
    name: String,
    #[serde(default)]
    description: String,
    color: Option<String>,
    /// Initial column names; defaults are created when omitted.
    lists: Option<Vec<String>>,
    /// start from a board template (its columns replace `lists`)
    template_id: Option<Uuid>,
}

pub async fn create_board(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Json(r): Json<CreateBoard>,
) -> AppResult<Json<Board>> {
    check_color(r.color.as_deref())?;
    if !(u.is_super_admin || u.can_create_boards) {
        return Err(AppError::Forbidden);
    }
    let name = r.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("name_required"));
    }
    let template = match r.template_id {
        Some(id) => Some(crate::board_templates::load_data(&state, id).await?),
        None => None,
    };
    let mut tx = state.db.begin().await?;
    let names = match &template {
        Some(t) => t.lists.iter().map(|l| l.name.clone()).collect(),
        None => r.lists.unwrap_or_else(|| vec!["To Do".into(), "In Progress".into(), "Done".into()]),
    };
    let (board, list_ids, status_ids) = insert_board(&mut tx, Some(u.id), u.id, &u.locale, name, r.description.trim(), r.color.as_deref(), &names).await?;
    if let Some(t) = &template {
        crate::board_templates::apply(&mut tx, board.id, u.id, &list_ids, &status_ids, t).await?;
    }
    tx.commit().await?;
    Ok(Json(board))
}

/// Creates a board with the default roles, `owner` as Owner, localized default statuses and the given columns.
/// Returns the board, its column ids and its status ids (both in order).
#[allow(clippy::too_many_arguments)]
pub async fn insert_board(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    created_by: Option<Uuid>,
    owner: Uuid,
    locale: &str,
    name: &str,
    description: &str,
    color: Option<&str>,
    lists: &[String],
) -> AppResult<(Board, Vec<Uuid>, Vec<Uuid>)> {
    let board: Board = sqlx::query_as(sqlf!(
        "INSERT INTO boards (id, name, description, color, created_by) VALUES ($1,$2,$3,COALESCE($4,'#2f5bd3'),$5)
         RETURNING {BOARD_COLS}",
    ))
    .bind(Uuid::now_v7())
    .bind(name)
    .bind(description)
    .bind(color)
    .bind(created_by)
    .fetch_one(&mut **tx)
    .await?;
    let mut owner_role = None;
    for (i, (role_name, is_owner, perms)) in perms::default_roles().into_iter().enumerate() {
        let id = Uuid::now_v7();
        sqlx::query("INSERT INTO board_roles (id, board_id, name, permissions, is_owner, position) VALUES ($1,$2,$3,$4,$5,$6)")
            .bind(id)
            .bind(board.id)
            .bind(role_name)
            .bind(perms)
            .bind(is_owner)
            .bind(i as i32)
            .execute(&mut **tx)
            .await?;
        if is_owner {
            owner_role = Some(id);
        }
    }
    sqlx::query("INSERT INTO board_members (board_id, user_id, role_id) VALUES ($1,$2,$3)")
        .bind(board.id)
        .bind(owner)
        .bind(owner_role)
        .execute(&mut **tx)
        .await?;
    let statuses: [(&str, &str); 4] = if locale == "th" {
        [("ปกติ", "#a1a1aa"), ("ติดปัญหา", "#ef4444"), ("พร้อม", "#22c55e"), ("เสร็จแล้ว", "#2f5bd3")]
    } else {
        [("Normal", "#a1a1aa"), ("Blocked", "#ef4444"), ("Ready", "#22c55e"), ("Done", "#2f5bd3")]
    };
    let mut status_ids = Vec::new();
    for (i, (name, color)) in statuses.iter().enumerate() {
        let sid = Uuid::now_v7();
        sqlx::query("INSERT INTO board_statuses (id, board_id, name, color, position, is_done) VALUES ($1,$2,$3,$4,$5,$6)")
            .bind(sid)
            .bind(board.id)
            .bind(name)
            .bind(color)
            .bind(i as i32)
            .bind(i == 3)
            .execute(&mut **tx)
            .await?;
        status_ids.push(sid);
    }
    let mut list_ids = Vec::new();
    let mut prev: Option<String> = None;
    for n in lists.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let pos = position::between(prev.as_deref(), None);
        let lid = Uuid::now_v7();
        sqlx::query("INSERT INTO lists (id, board_id, name, position) VALUES ($1,$2,$3,$4)")
            .bind(lid)
            .bind(board.id)
            .bind(n)
            .bind(&pos)
            .execute(&mut **tx)
            .await?;
        list_ids.push(lid);
        prev = Some(pos);
    }
    Ok((board, list_ids, status_ids))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct List {
    pub id: Uuid,
    pub name: String,
    pub position: String,
    pub color: Option<String>,
    pub folded: bool,
    pub wip_limit: Option<i32>,
    /// a bin: cards left here without activity are archived or deleted (the board's `bin_action` / `bin_days`)
    pub is_bin: bool,
    /// linked statuses: a card moved here gets one of them (asked when there are several), a card given one moves here
    pub status_ids: Vec<Uuid>,
}

/// `status_ids` of a row of `lists` (no alias), in the board's status order.
pub const LIST_STATUS_IDS: &str = "COALESCE((SELECT array_agg(ls.status_id ORDER BY s.position, s.name) FROM list_statuses ls
    JOIN board_statuses s ON s.id = ls.status_id WHERE ls.list_id = lists.id), '{}') AS status_ids";

#[derive(Serialize, sqlx::FromRow)]
pub struct Label {
    pub id: Uuid,
    pub name: String,
    pub color: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Member {
    pub user_id: Uuid,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub avatar_id: Option<Uuid>,
    pub role_id: Uuid,
    pub department_id: Option<Uuid>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Role {
    pub id: Uuid,
    pub name: String,
    pub permissions: Vec<String>,
    pub is_owner: bool,
    /// card and attachment permissions only cover cards the member created
    pub own_cards_only: bool,
    /// columns the role may add cards to (None = any)
    pub card_list_ids: Option<Vec<Uuid>>,
}

const ROLE_COLS: &str = "id, name, permissions, is_owner, own_cards_only, card_list_ids";

#[derive(Serialize, sqlx::FromRow)]
pub struct Status {
    pub id: Uuid,
    pub name: String,
    pub color: String,
    pub position: i32,
    /// cards with this status count as finished
    pub is_done: bool,
}

#[derive(Serialize)]
pub struct BoardDetail {
    board: Board,
    my_permissions: Vec<String>,
    my_role_id: Option<Uuid>,
    /// my card permissions only cover cards I created
    my_own_cards_only: bool,
    /// columns I may add cards to (None = any)
    my_card_list_ids: Option<Vec<Uuid>>,
    all_permissions: Vec<&'static str>,
    /// [(topic, [permission…])] for the role editor
    permission_groups: Vec<(&'static str, Vec<&'static str>)>,
    lists: Vec<List>,
    cards: Vec<CardSummary>,
    labels: Vec<Label>,
    statuses: Vec<Status>,
    members: Vec<Member>,
    roles: Vec<Role>,
    templates: Vec<crate::templates::Template>,
    /// cards I watch
    watching: Vec<Uuid>,
}

pub async fn get_board(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<axum::response::Response> {
    let access = board_access(&state.db, &u, id).await?;
    let _slot = crate::heavy(&state).await;
    let db = &state.db;
    let board: Board =
        sqlx::query_as(sqlf!("SELECT {BOARD_COLS} FROM boards WHERE id = $1"))
            .bind(id)
            .fetch_one(db)
            .await?;
    let lists: Vec<List> = sqlx::query_as(sqlf!(
        r#"SELECT id, name, position, color, folded, wip_limit, is_bin, {LIST_STATUS_IDS} FROM lists WHERE board_id = $1 AND archived_at IS NULL
           ORDER BY position COLLATE "C""#
    ))
    .bind(id)
    .fetch_all(db)
    .await?;
    let cards = load_card_summaries(db, id, None).await?;
    let labels: Vec<Label> = sqlx::query_as("SELECT id, name, color FROM labels WHERE board_id = $1 ORDER BY name")
        .bind(id)
        .fetch_all(db)
        .await?;
    let statuses: Vec<Status> =
        sqlx::query_as("SELECT id, name, color, position, is_done FROM board_statuses WHERE board_id = $1 ORDER BY position, name")
            .bind(id)
            .fetch_all(db)
            .await?;
    let members: Vec<Member> = sqlx::query_as(
        "SELECT u.id AS user_id, u.username, u.display_name, u.avatar_color, u.avatar_id, m.role_id, u.department_id
         FROM board_members m JOIN users u ON u.id = m.user_id WHERE m.board_id = $1 ORDER BY lower(u.display_name)",
    )
    .bind(id)
    .fetch_all(db)
    .await?;
    let roles: Vec<Role> =
        sqlx::query_as(sqlf!("SELECT {ROLE_COLS} FROM board_roles WHERE board_id = $1 ORDER BY position, name"))
            .bind(id)
            .fetch_all(db)
            .await?;
    crate::json_now(&BoardDetail {
        board,
        my_permissions: access.granted(),
        my_role_id: access.role_id,
        my_own_cards_only: access.own_cards_only && !access.is_owner,
        my_card_list_ids: if access.is_owner { None } else { access.card_list_ids.clone() },
        all_permissions: perms::ALL.to_vec(),
        permission_groups: perms::GROUPS.iter().map(|(g, p)| (*g, p.to_vec())).collect(),
        lists,
        cards,
        labels,
        statuses,
        members,
        roles,
        templates: crate::templates::for_board(db, id).await?,
        watching: sqlx::query_scalar("SELECT w.card_id FROM card_watchers w JOIN cards c ON c.id = w.card_id WHERE c.board_id = $1 AND w.user_id = $2")
            .bind(id)
            .bind(u.id)
            .fetch_all(db)
            .await?,
    })
}

#[derive(Deserialize)]
pub struct UpdateBoard {
    name: Option<String>,
    description: Option<String>,
    color: Option<String>,
    auto_assign: Option<AutoAssign>,
    /// bin columns: "archive" or "delete"
    bin_action: Option<String>,
    /// bin columns: days without activity (1–365)
    bin_days: Option<i32>,
}

pub async fn update_board(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    Path(id): Path<Uuid>,
    Json(r): Json<UpdateBoard>,
) -> AppResult<Json<Board>> {
    check_color(r.color.as_deref())?;
    let access = board_access(&state.db, &u, id).await?;
    access.require(perms::BOARD_MANAGE)?;
    let (old_name,): (String,) = sqlx::query_as("SELECT name FROM boards WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    // only people on the board can be auto-assigned
    let auto_assign = match r.auto_assign {
        Some(mut a) => {
            let members: Vec<(Uuid,)> = sqlx::query_as("SELECT user_id FROM board_members WHERE board_id = $1 AND user_id = ANY($2)")
                .bind(id)
                .bind(&a.user_ids)
                .fetch_all(&state.db)
                .await?;
            let mut seen = std::collections::HashSet::new();
            a.user_ids.retain(|u| members.iter().any(|m| m.0 == *u) && seen.insert(*u));
            Some(serde_json::to_value(a).unwrap_or_default())
        }
        None => None,
    };
    if r.name.as_deref().is_some_and(|n| n.trim().is_empty()) {
        return Err(AppError::BadRequest("name_required"));
    }
    if r.bin_action.as_deref().is_some_and(|a| !matches!(a, "archive" | "delete")) || r.bin_days.is_some_and(|d| !(1..=365).contains(&d)) {
        return Err(AppError::BadRequest("invalid_bin"));
    }
    // bin columns act on every card that ends up in them: changing how needs that right on every card
    let (cur_action, cur_days): (String, i32) = sqlx::query_as("SELECT bin_action, bin_days FROM boards WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    let action = r.bin_action.as_deref().unwrap_or(&cur_action);
    if r.bin_action.as_deref().is_some_and(|a| a != cur_action) || r.bin_days.is_some_and(|d| d != cur_days) {
        access.require_all(if action == "delete" { perms::CARDS_DELETE } else { perms::CARDS_ARCHIVE })?;
    }
    // switching to "delete" or shortening the time restarts every bin's clock: nothing goes at once
    let restart_bins = (r.bin_action.as_deref() == Some("delete") && cur_action != "delete") || r.bin_days.is_some_and(|d| d < cur_days);
    let b: Board = sqlx::query_as(sqlf!(
        "UPDATE boards SET name = COALESCE($2, name), description = COALESCE($3, description), color = COALESCE($4, color),
         auto_assign = COALESCE($5, auto_assign), bin_action = COALESCE($6, bin_action), bin_days = COALESCE($7, bin_days),
         updated_at = now() WHERE id = $1 RETURNING {BOARD_COLS}"
    ))
    .bind(id)
    .bind(r.name.map(|s| s.trim().to_string()))
    .bind(r.description)
    .bind(r.color)
    .bind(auto_assign)
    .bind(r.bin_action)
    .bind(r.bin_days)
    .fetch_one(&state.db)
    .await?;
    if restart_bins {
        sqlx::query("UPDATE lists SET bin_since = now() WHERE board_id = $1 AND is_bin").bind(id).execute(&state.db).await?;
    }
    state.hub.notify(id, "board", None, u.id);
    let mut data = serde_json::json!({ "board_name": b.name });
    if b.name != old_name {
        data["from"] = old_name.into();
    }
    admin_audit(&state, &u, &access, "board_updated", id, ip.as_deref(), data).await;
    Ok(Json(b))
}

/// Archive (soft delete). The board can be restored or deleted permanently from the archive.
pub async fn delete_board(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let access = board_access(&state.db, &u, id).await?;
    access.require(perms::BOARD_ARCHIVE)?;
    sqlx::query("UPDATE boards SET archived_at = now() WHERE id = $1").bind(id).execute(&state.db).await?;
    state.hub.notify(id, "board_deleted", None, u.id);
    admin_audit(&state, &u, &access, "board_archived", id, ip.as_deref(), serde_json::json!({})).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn restore_board(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let access = crate::perms::board_access_incl_archived(&state.db, &u, id).await?;
    access.require(perms::BOARD_ARCHIVE)?;
    sqlx::query("UPDATE boards SET archived_at = NULL, updated_at = now() WHERE id = $1").bind(id).execute(&state.db).await?;
    state.hub.notify(id, "board", None, u.id);
    admin_audit(&state, &u, &access, "board_restored", id, ip.as_deref(), serde_json::json!({})).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Deletes a board for good: every column, card, comment, log entry and attachment (rows and stored files).
pub async fn purge_board(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    crate::perms::board_access_incl_archived(&state.db, &u, id).await?.require(perms::BOARD_DELETE)?;
    let (name,): (String,) = sqlx::query_as("SELECT name FROM boards WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    sqlx::query("DELETE FROM boards WHERE id = $1").bind(id).execute(&state.db).await?;
    let files = crate::files::delete_board_objects(&state.store, id).await;
    tracing::info!(board = %id, %name, user = %u.username, files, "board permanently deleted");
    crate::audit::log(&state, Some(u.id), "board_deleted", Some(id), ip.as_deref(), serde_json::json!({ "board_name": name, "files": files })).await;
    state.hub.notify(id, "board_deleted", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true, "files_deleted": files })))
}

// ---------- lists ----------

#[derive(Deserialize)]
pub struct CreateList {
    name: String,
}

pub async fn create_list(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(board_id): Path<Uuid>,
    Json(r): Json<CreateList>,
) -> AppResult<Json<List>> {
    board_access(&state.db, &u, board_id).await?.require(perms::LISTS_CREATE)?;
    let name = r.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("name_required"));
    }
    let last: Option<(String,)> =
        sqlx::query_as(r#"SELECT position FROM lists WHERE board_id = $1 ORDER BY position COLLATE "C" DESC LIMIT 1"#)
            .bind(board_id)
            .fetch_optional(&state.db)
            .await?;
    let pos = position::between(last.as_ref().map(|l| l.0.as_str()), None);
    let list: List = sqlx::query_as(
        "INSERT INTO lists (id, board_id, name, position) VALUES ($1,$2,$3,$4)
         RETURNING id, name, position, color, folded, wip_limit, is_bin, '{}'::uuid[] AS status_ids",
    )
    .bind(Uuid::now_v7())
    .bind(board_id)
    .bind(name)
    .bind(pos)
    .fetch_one(&state.db)
    .await?;
    touch_board(&state, board_id).await?;
    state.hub.notify(board_id, "list", None, u.id);
    Ok(Json(list))
}

#[derive(Deserialize)]
pub struct UpdateList {
    name: Option<String>,
    folded: Option<bool>,
    #[serde(default, deserialize_with = "double_option")]
    color: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    wip_limit: Option<Option<i32>>,
    /// the column's linked statuses (replaces the whole set; [] unlinks)
    status_ids: Option<Vec<Uuid>>,
    /// 0.5.1's single link: an id stands for [id], null for []
    #[serde(default, deserialize_with = "double_option")]
    status_id: Option<Option<Uuid>>,
    /// New index among the board's lists (0-based).
    index: Option<usize>,
    /// make the column a bin (or a normal column again)
    is_bin: Option<bool>,
}

pub async fn update_list(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
    Json(r): Json<UpdateList>,
) -> AppResult<Json<List>> {
    check_color(r.color.as_ref().and_then(|c| c.as_deref()))?;
    let board_id = board_of_list(&state.db, id).await?;
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::LISTS_EDIT)?;
    if r.is_bin == Some(true) {
        // a bin archives or deletes whatever lands in it: it needs that right on every card
        let (action,): (String,) = sqlx::query_as("SELECT bin_action FROM boards WHERE id = $1").bind(board_id).fetch_one(&state.db).await?;
        access.require_all(if action == "delete" { perms::CARDS_DELETE } else { perms::CARDS_ARCHIVE })?;
    }
    let links: Option<Vec<Uuid>> = match (r.status_ids, r.status_id) {
        (Some(mut ids), _) => {
            ids.sort();
            ids.dedup();
            Some(ids)
        }
        (None, Some(one)) => Some(one.into_iter().collect()),
        (None, None) => None,
    };
    if let Some(ids) = &links {
        let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM board_statuses WHERE id = ANY($1) AND board_id = $2")
            .bind(ids)
            .bind(board_id)
            .fetch_one(&state.db)
            .await?;
        if n != ids.len() as i64 {
            return Err(AppError::BadRequest("invalid_status"));
        }
    }
    let mut tx = state.db.begin().await?;
    let new_pos = match r.index {
        Some(index) => {
            let others: Vec<(String,)> = sqlx::query_as(
                r#"SELECT position FROM lists WHERE board_id = $1 AND id <> $2 AND archived_at IS NULL
                   ORDER BY position COLLATE "C" FOR UPDATE"#,
            )
            .bind(board_id)
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
            Some(position_at(&others.into_iter().map(|o| o.0).collect::<Vec<_>>(), index))
        }
        None => None,
    };
    sqlx::query(
        "UPDATE lists SET name = COALESCE($2, name), folded = COALESCE($3, folded),
            color = CASE WHEN $4 THEN $5 ELSE color END,
            wip_limit = CASE WHEN $6 THEN $7 ELSE wip_limit END,
            position = COALESCE($8, position),
            bin_since = CASE WHEN $9 AND NOT is_bin THEN now() ELSE bin_since END,
            is_bin = COALESCE($9, is_bin)
         WHERE id = $1",
    )
    .bind(id)
    .bind(r.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
    .bind(r.folded)
    .bind(r.color.is_some())
    .bind(r.color.flatten())
    .bind(r.wip_limit.is_some())
    .bind(r.wip_limit.flatten())
    .bind(new_pos)
    .bind(r.is_bin)
    .execute(&mut *tx)
    .await?;
    if let Some(ids) = &links {
        sqlx::query("DELETE FROM list_statuses WHERE list_id = $1").bind(id).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO list_statuses (list_id, status_id) SELECT $1, unnest($2::uuid[])").bind(id).bind(ids).execute(&mut *tx).await?;
    }
    let list: List = sqlx::query_as(sqlf!("SELECT id, name, position, color, folded, wip_limit, is_bin, {LIST_STATUS_IDS} FROM lists WHERE id = $1"))
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    state.hub.notify(board_id, "list", None, u.id);
    Ok(Json(list))
}

/// Deletes a column permanently together with ALL its cards (and their attachments' stored files).
/// Works for active and archived columns. Needs `lists.manage`, plus `cards.delete` when it has cards.
pub async fn delete_list(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let board_id = crate::perms::board_of_list_any(&state.db, id).await?;
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::LISTS_DELETE)?;
    let mut tx = state.db.begin().await?;
    let cards: Vec<(Uuid, Option<Uuid>)> =
        sqlx::query_as("SELECT id, owner_id FROM cards WHERE list_id = $1").bind(id).fetch_all(&mut *tx).await?;
    // every card in it must be one they may delete
    for (_, creator) in &cards {
        access.require_on(perms::CARDS_DELETE, *creator)?;
    }
    let mut keys = Vec::new();
    for (cid, _) in &cards {
        keys.extend(crate::files::purge_card_rows(&mut tx, *cid, board_id).await?);
    }
    sqlx::query("DELETE FROM lists WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    let files = keys.len();
    crate::files::delete_objects(&state.store, keys).await;
    tracing::info!(list = %id, user = %u.username, cards = cards.len(), files, "column permanently deleted");
    state.hub.notify(board_id, "list", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true, "cards_deleted": cards.len(), "files_deleted": files })))
}

/// Hides a column and everything in it; it can be restored from Board settings → Archive.
pub async fn archive_list(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let board_id = board_of_list(&state.db, id).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::LISTS_ARCHIVE)?;
    sqlx::query("UPDATE lists SET archived_at = now() WHERE id = $1").bind(id).execute(&state.db).await?;
    touch_board(&state, board_id).await?;
    state.hub.notify(board_id, "list", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Brings a column back, as the last column (fresh position so ordering keys never collide).
pub async fn restore_list(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let board_id = crate::perms::board_of_list_any(&state.db, id).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::LISTS_ARCHIVE)?;
    let mut tx = state.db.begin().await?;
    let last: Option<(String,)> = sqlx::query_as(
        r#"SELECT position FROM lists WHERE board_id = $1 AND archived_at IS NULL ORDER BY position COLLATE "C" DESC LIMIT 1 FOR UPDATE"#,
    )
    .bind(board_id)
    .fetch_optional(&mut *tx)
    .await?;
    let pos = position::between(last.as_ref().map(|l| l.0.as_str()), None);
    sqlx::query("UPDATE lists SET archived_at = NULL, position = $2 WHERE id = $1").bind(id).bind(pos).execute(&mut *tx).await?;
    tx.commit().await?;
    state.hub.notify(board_id, "list", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct ArchivedList {
    id: Uuid,
    name: String,
    card_count: i64,
    archived_at: DateTime<Utc>,
}

pub async fn archived_lists(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(board_id): Path<Uuid>,
) -> AppResult<Json<Vec<ArchivedList>>> {
    board_access(&state.db, &u, board_id).await?.require(perms::ARCHIVE_VIEW)?;
    let rows: Vec<ArchivedList> = sqlx::query_as(
        "SELECT l.id, l.name, l.archived_at,
                (SELECT count(*) FROM cards c WHERE c.list_id = l.id AND c.archived_at IS NULL) AS card_count
         FROM lists l WHERE l.board_id = $1 AND l.archived_at IS NOT NULL ORDER BY l.archived_at DESC",
    )
    .bind(board_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

// ---------- personal board order ----------

#[derive(Deserialize)]
pub struct BoardOrder {
    ids: Vec<Uuid>,
}

/// Saves the current user's arrangement of the Boards page.
pub async fn set_board_order(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Json(r): Json<BoardOrder>,
) -> AppResult<Json<serde_json::Value>> {
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM board_prefs WHERE user_id = $1").bind(u.id).execute(&mut *tx).await?;
    // only boards that exist (unknown ids are ignored); visibility is checked when listing anyway
    sqlx::query(
        "INSERT INTO board_prefs (user_id, board_id, position)
         SELECT $1, t.id, t.ord::int FROM unnest($2::uuid[]) WITH ORDINALITY AS t(id, ord)
         WHERE EXISTS (SELECT 1 FROM boards WHERE id = t.id)",
    )
    .bind(u.id)
    .bind(&r.ids)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Key for inserting at `index` into an ordered list of existing keys.
/// Colours end up in style attributes (also on public board links): only `#rrggbb` / `#rgb` may be stored.
pub fn check_color(c: Option<&str>) -> AppResult<()> {
    match c {
        Some(c) if crate::import_formats::hex(c).is_none() => Err(AppError::BadRequest("invalid_color")),
        _ => Ok(()),
    }
}

pub fn position_at(keys: &[String], index: usize) -> String {
    let index = index.min(keys.len());
    let before = if index == 0 { None } else { Some(keys[index - 1].as_str()) };
    let after = keys.get(index).map(String::as_str);
    position::between(before, after)
}

pub async fn touch_board(state: &AppState, board_id: Uuid) -> AppResult<()> {
    sqlx::query("UPDATE boards SET updated_at = now() WHERE id = $1").bind(board_id).execute(&state.db).await?;
    Ok(())
}

// ---------- labels ----------

#[derive(Deserialize)]
pub struct LabelReq {
    name: Option<String>,
    color: Option<String>,
}

pub async fn create_label(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(board_id): Path<Uuid>,
    Json(r): Json<LabelReq>,
) -> AppResult<Json<Label>> {
    check_color(r.color.as_deref())?;
    board_access(&state.db, &u, board_id).await?.require(perms::LABELS_MANAGE)?;
    let name = r.name.unwrap_or_default().trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest("name_required"));
    }
    let l: Label = sqlx::query_as("INSERT INTO labels (id, board_id, name, color) VALUES ($1,$2,$3,$4) RETURNING id, name, color")
        .bind(Uuid::now_v7())
        .bind(board_id)
        .bind(name)
        .bind(r.color.unwrap_or_else(|| "#64748b".into()))
        .fetch_one(&state.db)
        .await?;
    state.hub.notify(board_id, "label", None, u.id);
    Ok(Json(l))
}

pub async fn update_label(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
    Json(r): Json<LabelReq>,
) -> AppResult<Json<Label>> {
    check_color(r.color.as_deref())?;
    let (board_id,): (Uuid,) = sqlx::query_as("SELECT board_id FROM labels WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::LABELS_MANAGE)?;
    let l: Label = sqlx::query_as(
        "UPDATE labels SET name = COALESCE($2, name), color = COALESCE($3, color) WHERE id = $1 RETURNING id, name, color",
    )
    .bind(id)
    .bind(r.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
    .bind(r.color)
    .fetch_one(&state.db)
    .await?;
    state.hub.notify(board_id, "label", None, u.id);
    Ok(Json(l))
}

pub async fn delete_label(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (board_id,): (Uuid,) = sqlx::query_as("SELECT board_id FROM labels WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::LABELS_MANAGE)?;
    sqlx::query("DELETE FROM labels WHERE id = $1").bind(id).execute(&state.db).await?;
    state.hub.notify(board_id, "label", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ---------- statuses ----------

#[derive(Deserialize)]
pub struct StatusReq {
    name: Option<String>,
    color: Option<String>,
    /// new index among the board's statuses
    index: Option<usize>,
    is_done: Option<bool>,
}

pub async fn create_status(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(board_id): Path<Uuid>,
    Json(r): Json<StatusReq>,
) -> AppResult<Json<Status>> {
    check_color(r.color.as_deref())?;
    board_access(&state.db, &u, board_id).await?.require(perms::STATUSES_MANAGE)?;
    let name = r.name.unwrap_or_default().trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest("name_required"));
    }
    let st: Status = sqlx::query_as(
        "INSERT INTO board_statuses (id, board_id, name, color, position)
         VALUES ($1,$2,$3,$4,(SELECT coalesce(max(position),-1)+1 FROM board_statuses WHERE board_id = $2))
         RETURNING id, name, color, position, is_done",
    )
    .bind(Uuid::now_v7())
    .bind(board_id)
    .bind(name)
    .bind(r.color.unwrap_or_else(|| "#64748b".into()))
    .fetch_one(&state.db)
    .await?;
    state.hub.notify(board_id, "status", None, u.id);
    Ok(Json(st))
}

pub async fn update_status(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
    Json(r): Json<StatusReq>,
) -> AppResult<Json<Status>> {
    check_color(r.color.as_deref())?;
    let (board_id,): (Uuid,) =
        sqlx::query_as("SELECT board_id FROM board_statuses WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::STATUSES_MANAGE)?;
    let mut tx = state.db.begin().await?;
    if let Some(index) = r.index {
        // renumber all statuses with this one at `index`
        let mut ids: Vec<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM board_statuses WHERE board_id = $1 AND id <> $2 ORDER BY position, name FOR UPDATE",
        )
        .bind(board_id)
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        ids.insert(index.min(ids.len()), (id,));
        for (i, (sid,)) in ids.iter().enumerate() {
            sqlx::query("UPDATE board_statuses SET position = $2 WHERE id = $1").bind(sid).bind(i as i32).execute(&mut *tx).await?;
        }
    }
    let st: Status = sqlx::query_as(
        "UPDATE board_statuses SET name = COALESCE($2, name), color = COALESCE($3, color), is_done = COALESCE($4, is_done) WHERE id = $1
         RETURNING id, name, color, position, is_done",
    )
    .bind(id)
    .bind(r.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
    .bind(r.color)
    .bind(r.is_done)
    .fetch_one(&mut *tx)
    .await?;
    if r.is_done.is_some() {
        sqlx::query(
            "UPDATE cards SET done_at = CASE WHEN $2 THEN COALESCE(done_at, now()) END WHERE status_id = $1 AND (done_at IS NULL) = $2",
        )
        .bind(id)
        .bind(st.is_done)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    state.hub.notify(board_id, "status", None, u.id);
    Ok(Json(st))
}

pub async fn delete_status(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (board_id,): (Uuid,) =
        sqlx::query_as("SELECT board_id FROM board_statuses WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::STATUSES_MANAGE)?;
    // cards using it fall back to "no status" (FK ON DELETE SET NULL)
    sqlx::query("DELETE FROM board_statuses WHERE id = $1").bind(id).execute(&state.db).await?;
    state.hub.notify(board_id, "status", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ---------- sort a column ----------

#[derive(Deserialize)]
pub struct SortReq {
    /// priority | due | created | updated | title | number
    by: String,
    #[serde(default)]
    desc: bool,
}

/// One-off reorder of a column's cards (like Trello's "Sort by…"); manual dragging keeps working afterwards.
pub async fn sort_list(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
    Json(r): Json<SortReq>,
) -> AppResult<Json<serde_json::Value>> {
    let board_id = board_of_list(&state.db, id).await?;
    // reorders everyone's cards in the column
    board_access(&state.db, &u, board_id).await?.require_all(perms::CARDS_MOVE)?;
    // NULL due dates always go last; ties keep their current order
    let order = match (r.by.as_str(), r.desc) {
        ("priority", false) => "priority ASC",
        ("priority", true) => "priority DESC",
        ("due", false) => "due_at ASC NULLS LAST",
        ("due", true) => "due_at DESC NULLS LAST",
        ("created", false) => "created_at ASC",
        ("created", true) => "created_at DESC",
        ("updated", false) => "updated_at ASC",
        ("updated", true) => "updated_at DESC",
        ("title", false) => "lower(title) ASC",
        ("title", true) => "lower(title) DESC",
        ("number", false) => "number ASC",
        ("number", true) => "number DESC",
        _ => return Err(AppError::BadRequest("invalid_sort")),
    };
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT 1 FROM lists WHERE id = $1 FOR UPDATE").bind(id).execute(&mut *tx).await?;
    let ids: Vec<(Uuid,)> = sqlx::query_as(sqlf!(
        r#"SELECT id FROM cards WHERE list_id = $1 AND archived_at IS NULL ORDER BY {order}, position COLLATE "C""#
    ))
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let mut prev: Option<String> = None;
    for (cid,) in ids {
        let pos = position::between(prev.as_deref(), None);
        sqlx::query("UPDATE cards SET position = $2 WHERE id = $1").bind(cid).bind(&pos).execute(&mut *tx).await?;
        prev = Some(pos);
    }
    tx.commit().await?;
    state.hub.notify(board_id, "list", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ---------- roles ----------

#[derive(Deserialize)]
pub struct RoleReq {
    name: Option<String>,
    permissions: Option<Vec<String>>,
    own_cards_only: Option<bool>,
    /// null = any column
    #[serde(default, deserialize_with = "double_option")]
    card_list_ids: Option<Option<Vec<Uuid>>>,
}

/// Column limits must name columns of this board (archived ones are fine: they may come back).
async fn clean_lists(state: &AppState, board_id: Uuid, ids: Option<Vec<Uuid>>) -> AppResult<Option<Vec<Uuid>>> {
    let Some(mut ids) = ids else { return Ok(None) };
    ids.sort();
    ids.dedup();
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM lists WHERE board_id = $1 AND id = ANY($2)")
        .bind(board_id)
        .bind(&ids)
        .fetch_one(&state.db)
        .await?;
    if n as usize != ids.len() {
        return Err(AppError::BadRequest("invalid_list"));
    }
    Ok(Some(ids))
}

fn clean_perms(p: Vec<String>) -> AppResult<Vec<String>> {
    if let Some(bad) = p.iter().find(|x| !perms::ALL.contains(&x.as_str())) {
        tracing::debug!(%bad, "unknown permission");
        return Err(AppError::BadRequest("invalid_permission"));
    }
    Ok(perms::ALL.iter().filter(|a| p.iter().any(|x| x == *a)).map(|s| s.to_string()).collect())
}

pub async fn create_role(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(board_id): Path<Uuid>,
    Json(r): Json<RoleReq>,
) -> AppResult<Json<Role>> {
    board_access(&state.db, &u, board_id).await?.require(perms::ROLES_MANAGE)?;
    let name = r.name.unwrap_or_default().trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest("name_required"));
    }
    let p = clean_perms(r.permissions.unwrap_or_default())?;
    let lists = clean_lists(&state, board_id, r.card_list_ids.flatten()).await?;
    let role: Role = sqlx::query_as(sqlf!(
        "INSERT INTO board_roles (id, board_id, name, permissions, own_cards_only, card_list_ids, position)
         VALUES ($1,$2,$3,$4,$5,$6,(SELECT coalesce(max(position),0)+1 FROM board_roles WHERE board_id = $2))
         RETURNING {ROLE_COLS}"
    ))
    .bind(Uuid::now_v7())
    .bind(board_id)
    .bind(name)
    .bind(p)
    .bind(r.own_cards_only.unwrap_or(false))
    .bind(lists)
    .fetch_one(&state.db)
    .await?;
    state.hub.notify(board_id, "role", None, u.id);
    Ok(Json(role))
}

async fn role_board(state: &AppState, id: Uuid) -> AppResult<(Uuid, bool)> {
    Ok(sqlx::query_as("SELECT board_id, is_owner FROM board_roles WHERE id = $1").bind(id).fetch_one(&state.db).await?)
}

pub async fn update_role(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
    Json(r): Json<RoleReq>,
) -> AppResult<Json<Role>> {
    let (board_id, is_owner) = role_board(&state, id).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::ROLES_MANAGE)?;
    if is_owner && (r.permissions.is_some() || r.own_cards_only.is_some() || r.card_list_ids.is_some()) {
        return Err(AppError::BadRequest("owner_role_fixed"));
    }
    let p = r.permissions.map(clean_perms).transpose()?;
    let lists = match r.card_list_ids {
        Some(l) => Some(clean_lists(&state, board_id, l).await?),
        None => None,
    };
    let role: Role = sqlx::query_as(sqlf!(
        "UPDATE board_roles SET name = COALESCE($2, name), permissions = COALESCE($3, permissions),
                own_cards_only = COALESCE($4, own_cards_only),
                card_list_ids = CASE WHEN $5 THEN $6 ELSE card_list_ids END
         WHERE id = $1
         RETURNING {ROLE_COLS}"
    ))
    .bind(id)
    .bind(r.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
    .bind(p)
    .bind(r.own_cards_only)
    .bind(lists.is_some())
    .bind(lists.flatten())
    .fetch_one(&state.db)
    .await?;
    state.hub.notify(board_id, "role", None, u.id);
    Ok(Json(role))
}

pub async fn delete_role(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let (board_id, is_owner) = role_board(&state, id).await?;
    board_access(&state.db, &u, board_id).await?.require(perms::ROLES_MANAGE)?;
    if is_owner {
        return Err(AppError::BadRequest("owner_role_fixed"));
    }
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM board_members WHERE role_id = $1").bind(id).fetch_one(&state.db).await?;
    if n > 0 {
        return Err(AppError::Conflict("role_in_use"));
    }
    sqlx::query("DELETE FROM board_roles WHERE id = $1").bind(id).execute(&state.db).await?;
    state.hub.notify(board_id, "role", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ---------- members ----------

#[derive(Deserialize)]
pub struct MemberReq {
    user_id: Option<Uuid>,
    role_id: Uuid,
}

async fn check_role_on_board(state: &AppState, role_id: Uuid, board_id: Uuid) -> AppResult<bool> {
    let (b, is_owner) = role_board(state, role_id).await?;
    if b != board_id {
        return Err(AppError::BadRequest("invalid_role"));
    }
    Ok(is_owner)
}

/// Only owners (or super admins) may grant or take away the owner role.
/// A super admin changing a board they aren't a member of (Admin → Boards) leaves an entry in the admin audit log;
/// the board's own members changing it don't (that's what the board's activity is for).
async fn admin_audit(
    state: &AppState,
    u: &crate::auth::User,
    access: &perms::BoardAccess,
    kind: &str,
    board_id: Uuid,
    ip: Option<&str>,
    mut data: serde_json::Value,
) {
    // members' own changes stay in the board's history; this is for super admins and department managers
    if access.role_id.is_some() {
        return;
    }
    if data.get("board_name").is_none() {
        if let Ok(Some((name,))) = sqlx::query_as::<_, (String,)>("SELECT name FROM boards WHERE id = $1").bind(board_id).fetch_optional(&state.db).await {
            data["board_name"] = name.into();
        }
    }
    crate::audit::log(state, Some(u.id), kind, Some(board_id), ip, data).await;
}

async fn role_name(state: &AppState, role_id: Uuid) -> Option<String> {
    sqlx::query_as::<_, (String,)>("SELECT name FROM board_roles WHERE id = $1").bind(role_id).fetch_optional(&state.db).await.ok().flatten().map(|r| r.0)
}

fn guard_owner_change(access: &perms::BoardAccess, touches_owner: bool) -> AppResult<()> {
    if touches_owner && !access.is_owner {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

async fn owner_count(state: &AppState, board_id: Uuid) -> AppResult<i64> {
    let (n,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM board_members m JOIN board_roles r ON r.id = m.role_id WHERE m.board_id = $1 AND r.is_owner",
    )
    .bind(board_id)
    .fetch_one(&state.db)
    .await?;
    Ok(n)
}

async fn member_is_owner(state: &AppState, board_id: Uuid, user_id: Uuid) -> AppResult<bool> {
    let (o,): (bool,) = sqlx::query_as(
        "SELECT r.is_owner FROM board_members m JOIN board_roles r ON r.id = m.role_id WHERE m.board_id = $1 AND m.user_id = $2",
    )
    .bind(board_id)
    .bind(user_id)
    .fetch_one(&state.db)
    .await?;
    Ok(o)
}

pub async fn add_member(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    Path(board_id): Path<Uuid>,
    Json(r): Json<MemberReq>,
) -> AppResult<Json<serde_json::Value>> {
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::MEMBERS_MANAGE)?;
    let user_id = r.user_id.ok_or(AppError::BadRequest("user_required"))?;
    let new_is_owner = check_role_on_board(&state, r.role_id, board_id).await?;
    guard_owner_change(&access, new_is_owner)?;
    sqlx::query("INSERT INTO board_members (board_id, user_id, role_id) SELECT $1, id, $3 FROM users WHERE id = $2 AND is_active")
        .bind(board_id)
        .bind(user_id)
        .bind(r.role_id)
        .execute(&state.db)
        .await
        .map_err(|e| match AppError::from(e) {
            AppError::Conflict(_) => AppError::Conflict("already_member"),
            e => e,
        })?;
    state.hub.notify(board_id, "member", None, u.id);
    let role = role_name(&state, r.role_id).await;
    admin_audit(&state, &u, &access, "board_member_added", board_id, ip.as_deref(), serde_json::json!({ "user_id": user_id, "role": role })).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn update_member(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    Path((board_id, user_id)): Path<(Uuid, Uuid)>,
    Json(r): Json<MemberReq>,
) -> AppResult<Json<serde_json::Value>> {
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::MEMBERS_MANAGE)?;
    let new_is_owner = check_role_on_board(&state, r.role_id, board_id).await?;
    let was_owner = member_is_owner(&state, board_id, user_id).await?;
    guard_owner_change(&access, new_is_owner || was_owner)?;
    if was_owner && !new_is_owner && owner_count(&state, board_id).await? <= 1 {
        return Err(AppError::Conflict("last_owner"));
    }
    sqlx::query("UPDATE board_members SET role_id = $3 WHERE board_id = $1 AND user_id = $2")
        .bind(board_id)
        .bind(user_id)
        .bind(r.role_id)
        .execute(&state.db)
        .await?;
    state.hub.notify(board_id, "member", None, u.id);
    let role = role_name(&state, r.role_id).await;
    admin_audit(&state, &u, &access, "board_member_changed", board_id, ip.as_deref(), serde_json::json!({ "user_id": user_id, "role": role })).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn remove_member(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    crate::audit::ClientIp(ip): crate::audit::ClientIp,
    Path((board_id, user_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    let access = board_access(&state.db, &u, board_id).await?;
    // anyone may leave a board; removing others needs members.manage
    if user_id != u.id {
        access.require(perms::MEMBERS_MANAGE)?;
    }
    let was_owner = member_is_owner(&state, board_id, user_id).await?;
    if user_id != u.id {
        guard_owner_change(&access, was_owner)?;
    }
    if was_owner && owner_count(&state, board_id).await? <= 1 {
        return Err(AppError::Conflict("last_owner"));
    }
    sqlx::query("DELETE FROM board_members WHERE board_id = $1 AND user_id = $2")
        .bind(board_id)
        .bind(user_id)
        .execute(&state.db)
        .await?;
    if user_id != u.id {
        admin_audit(&state, &u, &access, "board_member_removed", board_id, ip.as_deref(), serde_json::json!({ "user_id": user_id })).await;
    }
    // a timer left running on this board stops now
    crate::timelog::stop_running(&state.db, user_id, Some(board_id)).await?;
    sqlx::query("DELETE FROM card_watchers w USING cards c WHERE w.card_id = c.id AND c.board_id = $1 AND w.user_id = $2")
        .bind(board_id)
        .bind(user_id)
        .execute(&state.db)
        .await?;
    sqlx::query("DELETE FROM card_assignees a USING cards c WHERE a.card_id = c.id AND c.board_id = $1 AND a.user_id = $2")
        .bind(board_id)
        .bind(user_id)
        .execute(&state.db)
        .await?;
    state.hub.notify(board_id, "member", None, u.id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Distinguishes "field absent" (None) from "field: null" (Some(None)).
pub fn double_option<'de, T, D>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Option::<T>::deserialize(de).map(Some)
}

#[cfg(test)]
mod auto_assign_tests {
    use super::AutoAssign;
    use uuid::Uuid;

    #[test]
    fn who_a_new_card_goes_to() {
        let (me, a) = (Uuid::now_v7(), Uuid::now_v7());
        assert!(AutoAssign::of(&serde_json::json!({})).people(me).is_empty(), "off unless switched on");
        assert!(AutoAssign { enabled: false, creator: true, user_ids: vec![a] }.people(me).is_empty(), "switched off keeps the choices");
        assert_eq!(AutoAssign { enabled: true, creator: true, user_ids: vec![a] }.people(me), vec![me, a]);
        assert_eq!(AutoAssign { enabled: true, creator: false, user_ids: vec![a] }.people(me), vec![a]);
        assert_eq!(AutoAssign::of(&serde_json::json!({"enabled": true, "nope": 1})), AutoAssign::default(), "odd data = off");
    }
}
