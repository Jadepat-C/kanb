//! Departments (Admin → Departments): super admins create, rename, colour and delete them, and put people in one.
//! Everyone signed in can read the list (names show next to people, and boards can group cards by department).
//!
//! The Department page: each department has roles with permissions ([`PERMS`]); its built-in "Department admin" role
//! has them all. Super admins and Department admins edit the roles. "Manage members" gives people roles (never more than
//! your own, never the admin role, never yourself) and, when a super admin allows it for the department
//! (`members_managed`), adds people who have no department and takes people out.

use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    audit::ClientIp,
    auth::{CurrentUser, SuperAdmin},
    error::{AppError, AppResult},
};

#[derive(Serialize, sqlx::FromRow)]
pub struct Department {
    id: Uuid,
    name: String,
    color: String,
    /// active people in it
    members: i64,
    /// people with "Manage members" may add and remove people
    members_managed: bool,
}

/// GET /departments
pub async fn list(State(state): State<AppState>, _u: CurrentUser) -> AppResult<Json<Vec<Department>>> {
    let rows: Vec<Department> = sqlx::query_as(
        "SELECT d.id, d.name, d.color, d.members_managed,
                (SELECT count(*) FROM users u WHERE u.department_id = d.id AND u.deleted_at IS NULL AND u.is_active) AS members
         FROM departments d ORDER BY lower(d.name)",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct Upsert {
    name: Option<String>,
    color: Option<String>,
    /// Admin only: people with "Manage members" may add and remove people
    members_managed: Option<bool>,
}

/// What a department role can allow.
pub const PERMS: [&str; 3] = [
    "dept.edit",    // rename it, change its colour
    "dept.members", // give members roles; add and remove people when the department allows it
    "dept.boards",  // see and manage boards made by its members
];

fn clean_name(n: &str) -> AppResult<String> {
    let n = n.trim();
    if n.is_empty() {
        return Err(AppError::BadRequest("name_required"));
    }
    Ok(n.chars().take(80).collect())
}

pub async fn create(State(state): State<AppState>, SuperAdmin(me): SuperAdmin, ClientIp(ip): ClientIp, Json(r): Json<Upsert>) -> AppResult<Json<Value>> {
    let name = clean_name(r.name.as_deref().unwrap_or(""))?;
    crate::boards::check_color(r.color.as_deref())?;
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO departments (id, name, color, members_managed) VALUES ($1, $2, COALESCE($3, '#64748b'), COALESCE($4, false))")
        .bind(id)
        .bind(&name)
        .bind(&r.color)
        .bind(r.members_managed)
        .execute(&mut *tx)
        .await
        .map_err(|e| match AppError::from(e) {
            AppError::Conflict(_) => AppError::Conflict("department_exists"),
            e => e,
        })?;
    sqlx::query("INSERT INTO department_roles (id, department_id, name, is_admin, permissions) VALUES ($1, $2, 'Department admin', true, $3)")
        .bind(Uuid::now_v7())
        .bind(id)
        .bind(PERMS.map(String::from).to_vec())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    crate::audit::log(&state, Some(me.id), "department_created", None, ip.as_deref(), json!({ "name": name })).await;
    Ok(Json(json!({ "id": id })))
}

pub async fn update(
    State(state): State<AppState>,
    SuperAdmin(me): SuperAdmin,
    ClientIp(ip): ClientIp,
    Path(id): Path<Uuid>,
    Json(r): Json<Upsert>,
) -> AppResult<Json<Value>> {
    let name = r.name.as_deref().map(clean_name).transpose()?;
    crate::boards::check_color(r.color.as_deref())?;
    let old: Option<(String,)> = sqlx::query_as("SELECT name FROM departments WHERE id = $1").bind(id).fetch_optional(&state.db).await?;
    let (old,) = old.ok_or(AppError::NotFound)?;
    sqlx::query("UPDATE departments SET name = COALESCE($2, name), color = COALESCE($3, color), members_managed = COALESCE($4, members_managed) WHERE id = $1")
        .bind(id)
        .bind(&name)
        .bind(&r.color)
        .bind(r.members_managed)
        .execute(&state.db)
        .await
        .map_err(|e| match AppError::from(e) {
            AppError::Conflict(_) => AppError::Conflict("department_exists"),
            e => e,
        })?;
    if let Some(n) = name.filter(|n| *n != old) {
        crate::audit::log(&state, Some(me.id), "department_renamed", None, ip.as_deref(), json!({ "from": old, "to": n })).await;
    }
    Ok(Json(json!({ "ok": true })))
}

/// The people in it keep their accounts and simply have no department.
pub async fn delete(State(state): State<AppState>, SuperAdmin(me): SuperAdmin, ClientIp(ip): ClientIp, Path(id): Path<Uuid>) -> AppResult<Json<Value>> {
    let gone: Option<(String,)> = sqlx::query_as("DELETE FROM departments WHERE id = $1 RETURNING name").bind(id).fetch_optional(&state.db).await?;
    let (name,) = gone.ok_or(AppError::NotFound)?;
    crate::audit::log(&state, Some(me.id), "department_deleted", None, ip.as_deref(), json!({ "name": name })).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Members {
    #[serde(default)]
    add: Vec<Uuid>,
    #[serde(default)]
    remove: Vec<Uuid>,
}

/// PUT /admin/departments/{id}/members: put people in it (moving them from any other) or take them out.
pub async fn members(
    State(state): State<AppState>,
    SuperAdmin(me): SuperAdmin,
    ClientIp(ip): ClientIp,
    Path(id): Path<Uuid>,
    Json(r): Json<Members>,
) -> AppResult<Json<Value>> {
    let exists: Option<(String,)> = sqlx::query_as("SELECT name FROM departments WHERE id = $1").bind(id).fetch_optional(&state.db).await?;
    let (name,) = exists.ok_or(AppError::NotFound)?;
    let added = sqlx::query("UPDATE users SET department_id = $1, updated_at = now() WHERE id = ANY($2) AND deleted_at IS NULL AND signup IS NULL")
        .bind(id)
        .bind(&r.add)
        .execute(&state.db)
        .await?
        .rows_affected();
    let removed = sqlx::query("UPDATE users SET department_id = NULL, updated_at = now() WHERE id = ANY($2) AND department_id = $1")
        .bind(id)
        .bind(&r.remove)
        .execute(&state.db)
        .await?
        .rows_affected();
    if added + removed > 0 {
        crate::audit::log(&state, Some(me.id), "department_members", None, ip.as_deref(), json!({ "name": name, "added": added, "removed": removed })).await;
    }
    Ok(Json(json!({ "added": added, "removed": removed })))
}

/// For admin::update_user / create_user: the department must exist.
pub async fn check(db: &sqlx::PgPool, id: Option<Uuid>) -> AppResult<()> {
    if let Some(id) = id {
        let ok: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM departments WHERE id = $1").bind(id).fetch_optional(db).await?;
        if ok.is_none() {
            return Err(AppError::BadRequest("invalid_department"));
        }
    }
    Ok(())
}

// ---------- the Department page ----------

/// What the signed-in person may do in one department.
struct DeptAccess {
    me: Uuid,
    sup: bool,
    is_admin: bool,
    perms: Vec<String>,
}

impl DeptAccess {
    fn can(&self, p: &str) -> bool {
        self.sup || self.is_admin || self.perms.iter().any(|x| x == p)
    }
    fn require(&self, p: &str) -> AppResult<()> {
        if self.can(p) { Ok(()) } else { Err(AppError::Forbidden) }
    }
    /// edit role definitions, give or take the admin role
    fn admin(&self) -> AppResult<()> {
        if self.sup || self.is_admin { Ok(()) } else { Err(AppError::Forbidden) }
    }
    fn mine(&self) -> Vec<String> {
        if self.sup || self.is_admin { PERMS.map(String::from).to_vec() } else { self.perms.clone() }
    }
}

/// Super admins may open any department; others only their own, and only with a role that allows something.
async fn dept_access(db: &sqlx::PgPool, u: &crate::auth::User, id: Uuid) -> AppResult<DeptAccess> {
    let exists: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM departments WHERE id = $1").bind(id).fetch_optional(db).await?;
    exists.ok_or(AppError::NotFound)?;
    if u.is_super_admin {
        return Ok(DeptAccess { me: u.id, sup: true, is_admin: false, perms: vec![] });
    }
    let row: Option<(bool, Vec<String>)> = sqlx::query_as(
        "SELECT dr.is_admin, dr.permissions FROM users me
         JOIN department_roles dr ON dr.id = me.department_role_id AND dr.department_id = me.department_id
         WHERE me.id = $1 AND me.department_id = $2",
    )
    .bind(u.id)
    .bind(id)
    .fetch_optional(db)
    .await?;
    match row {
        Some((is_admin, perms)) if is_admin || !perms.is_empty() => Ok(DeptAccess { me: u.id, sup: false, is_admin, perms }),
        _ => Err(AppError::Forbidden),
    }
}

fn clean_perms(p: Vec<String>) -> AppResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for x in p {
        if !PERMS.contains(&x.as_str()) {
            return Err(AppError::BadRequest("invalid_permission"));
        }
        if !out.contains(&x) {
            out.push(x);
        }
    }
    Ok(out)
}

#[derive(Serialize, sqlx::FromRow)]
struct RoleRow {
    id: Uuid,
    name: String,
    permissions: Vec<String>,
    is_admin: bool,
}

#[derive(Serialize, sqlx::FromRow)]
struct MemberRow {
    id: Uuid,
    username: String,
    display_name: String,
    avatar_color: String,
    avatar_id: Option<Uuid>,
    is_active: bool,
    role_id: Option<Uuid>,
}

/// GET /departments/{id}/manage: the page's data.
pub async fn manage(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Value>> {
    let a = dept_access(&state.db, &u, id).await?;
    let (name, color, members_managed): (String, String, bool) =
        sqlx::query_as("SELECT name, color, members_managed FROM departments WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    let roles: Vec<RoleRow> =
        sqlx::query_as("SELECT id, name, CASE WHEN is_admin THEN $2 ELSE permissions END AS permissions, is_admin FROM department_roles WHERE department_id = $1 ORDER BY is_admin DESC, lower(name)")
            .bind(id)
            .bind(PERMS.map(String::from).to_vec())
            .fetch_all(&state.db)
            .await?;
    let members: Vec<MemberRow> = sqlx::query_as(
        "SELECT id, username, display_name, avatar_color, avatar_id, is_active, department_role_id AS role_id FROM users
         WHERE department_id = $1 AND deleted_at IS NULL AND signup IS NULL ORDER BY lower(display_name)",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let add_remove = a.sup || (members_managed && a.can("dept.members"));
    Ok(Json(json!({
        "department": { "id": id, "name": name, "color": color, "members_managed": members_managed },
        "roles": roles,
        "members": members,
        "my": {
            "permissions": a.mine(),
            "super_admin": a.sup,
            // edit roles, give the admin role
            "admin": a.sup || a.is_admin,
            "add_remove": add_remove,
            "user_id": a.me,
        },
    })))
}

#[derive(Deserialize)]
pub struct DeptEdit {
    name: Option<String>,
    color: Option<String>,
}

/// PATCH /departments/{id}: rename or recolour ("dept.edit").
pub async fn edit(State(state): State<AppState>, CurrentUser(u): CurrentUser, ClientIp(ip): ClientIp, Path(id): Path<Uuid>, Json(r): Json<DeptEdit>) -> AppResult<Json<Value>> {
    dept_access(&state.db, &u, id).await?.require("dept.edit")?;
    let name = r.name.as_deref().map(clean_name).transpose()?;
    crate::boards::check_color(r.color.as_deref())?;
    let (old,): (String,) = sqlx::query_as("SELECT name FROM departments WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    sqlx::query("UPDATE departments SET name = COALESCE($2, name), color = COALESCE($3, color) WHERE id = $1")
        .bind(id)
        .bind(&name)
        .bind(&r.color)
        .execute(&state.db)
        .await
        .map_err(|e| match AppError::from(e) {
            AppError::Conflict(_) => AppError::Conflict("department_exists"),
            e => e,
        })?;
    let mut data = json!({ "name": name.clone().unwrap_or_else(|| old.clone()) });
    if let Some(n) = name.filter(|n| *n != old) {
        data["from"] = old.into();
        data["to"] = n.into();
    }
    crate::audit::log(&state, Some(u.id), "department_updated", None, ip.as_deref(), data).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct RoleReq {
    name: Option<String>,
    permissions: Option<Vec<String>>,
}

async fn dept_name(db: &sqlx::PgPool, id: Uuid) -> AppResult<String> {
    let (n,): (String,) = sqlx::query_as("SELECT name FROM departments WHERE id = $1").bind(id).fetch_one(db).await?;
    Ok(n)
}

fn role_conflict(e: sqlx::Error) -> AppError {
    match AppError::from(e) {
        AppError::Conflict(_) => AppError::Conflict("role_exists"),
        e => e,
    }
}

/// POST /departments/{id}/roles (super admins and Department admins).
pub async fn create_role(State(state): State<AppState>, CurrentUser(u): CurrentUser, ClientIp(ip): ClientIp, Path(id): Path<Uuid>, Json(r): Json<RoleReq>) -> AppResult<Json<Value>> {
    dept_access(&state.db, &u, id).await?.admin()?;
    let name = clean_name(r.name.as_deref().unwrap_or(""))?;
    let perms = clean_perms(r.permissions.unwrap_or_default())?;
    let rid = Uuid::now_v7();
    sqlx::query("INSERT INTO department_roles (id, department_id, name, permissions) VALUES ($1, $2, $3, $4)")
        .bind(rid)
        .bind(id)
        .bind(&name)
        .bind(&perms)
        .execute(&state.db)
        .await
        .map_err(role_conflict)?;
    let dn = dept_name(&state.db, id).await?;
    crate::audit::log(&state, Some(u.id), "department_role_created", None, ip.as_deref(), json!({ "name": dn, "role": name, "permissions": perms })).await;
    Ok(Json(json!({ "id": rid })))
}

/// PATCH /department-roles/{id}: rename, or change what it allows (the admin role's permissions are fixed).
pub async fn update_role(State(state): State<AppState>, CurrentUser(u): CurrentUser, ClientIp(ip): ClientIp, Path(rid): Path<Uuid>, Json(r): Json<RoleReq>) -> AppResult<Json<Value>> {
    let (dept, is_admin, old): (Uuid, bool, String) =
        sqlx::query_as("SELECT department_id, is_admin, name FROM department_roles WHERE id = $1").bind(rid).fetch_one(&state.db).await?;
    dept_access(&state.db, &u, dept).await?.admin()?;
    let name = r.name.as_deref().map(clean_name).transpose()?;
    let perms = r.permissions.map(clean_perms).transpose()?;
    if is_admin && perms.is_some() {
        return Err(AppError::BadRequest("admin_role_fixed"));
    }
    sqlx::query("UPDATE department_roles SET name = COALESCE($2, name), permissions = COALESCE($3, permissions) WHERE id = $1")
        .bind(rid)
        .bind(&name)
        .bind(&perms)
        .execute(&state.db)
        .await
        .map_err(role_conflict)?;
    let dn = dept_name(&state.db, dept).await?;
    crate::audit::log(&state, Some(u.id), "department_role_changed", None, ip.as_deref(), json!({ "name": dn, "role": name.unwrap_or(old), "permissions": perms })).await;
    Ok(Json(json!({ "ok": true })))
}

/// DELETE /department-roles/{id}: its people become plain members. The admin role can't be deleted.
pub async fn delete_role(State(state): State<AppState>, CurrentUser(u): CurrentUser, ClientIp(ip): ClientIp, Path(rid): Path<Uuid>) -> AppResult<Json<Value>> {
    let (dept, is_admin, name): (Uuid, bool, String) =
        sqlx::query_as("SELECT department_id, is_admin, name FROM department_roles WHERE id = $1").bind(rid).fetch_one(&state.db).await?;
    dept_access(&state.db, &u, dept).await?.admin()?;
    if is_admin {
        return Err(AppError::BadRequest("admin_role_fixed"));
    }
    sqlx::query("DELETE FROM department_roles WHERE id = $1").bind(rid).execute(&state.db).await?;
    let dn = dept_name(&state.db, dept).await?;
    crate::audit::log(&state, Some(u.id), "department_role_deleted", None, ip.as_deref(), json!({ "name": dn, "role": name })).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct MemberRoleReq {
    /// null = plain member
    role_id: Option<Uuid>,
}

/// PUT /departments/{id}/members/{user}/role ("dept.members"). Nobody changes their own role (super admins aside);
/// only super admins and Department admins give or take the admin role; a role can't allow more than your own.
pub async fn set_member_role(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    ClientIp(ip): ClientIp,
    Path((id, user)): Path<(Uuid, Uuid)>,
    Json(r): Json<MemberRoleReq>,
) -> AppResult<Json<Value>> {
    let a = dept_access(&state.db, &u, id).await?;
    a.require("dept.members")?;
    let target: Option<(Option<Uuid>, String)> =
        sqlx::query_as("SELECT department_role_id, display_name FROM users WHERE id = $1 AND department_id = $2 AND deleted_at IS NULL").bind(user).bind(id).fetch_optional(&state.db).await?;
    let (current, who) = target.ok_or(AppError::NotFound)?;
    if user == u.id && !a.sup {
        return Err(AppError::Denied("own_role"));
    }
    let role_info = |rid: Option<Uuid>| {
        let db = state.db.clone();
        async move {
            match rid {
                None => Ok::<_, AppError>(None),
                Some(rid) => {
                    let row: Option<(bool, Vec<String>, String)> =
                        sqlx::query_as("SELECT is_admin, permissions, name FROM department_roles WHERE id = $1 AND department_id = $2").bind(rid).bind(id).fetch_optional(&db).await?;
                    row.map(Some).ok_or(AppError::BadRequest("invalid_role"))
                }
            }
        }
    };
    let cur = role_info(current).await.ok().flatten();
    let new = role_info(r.role_id).await?;
    let touches_admin = cur.as_ref().is_some_and(|c| c.0) || new.as_ref().is_some_and(|n| n.0);
    if touches_admin {
        a.admin()?;
    }
    // neither give a role allowing more than yours, nor change someone whose role does
    let mine = a.mine();
    for (_, perms, _) in cur.iter().chain(new.iter()) {
        if !perms.iter().all(|p| mine.contains(p)) {
            return Err(AppError::Forbidden);
        }
    }
    sqlx::query("UPDATE users SET department_role_id = $2, updated_at = now() WHERE id = $1").bind(user).bind(r.role_id).execute(&state.db).await?;
    let dn = dept_name(&state.db, id).await?;
    crate::audit::log(&state, Some(u.id), "department_member_role", Some(user), ip.as_deref(), json!({ "name": dn, "user": who, "role": new.map(|n| n.2) })).await;
    Ok(Json(json!({ "ok": true })))
}

/// May this person add and take out people here: super admins, or "Manage members" when the department allows it.
async fn require_add_remove(db: &sqlx::PgPool, a: &DeptAccess, id: Uuid) -> AppResult<()> {
    if a.sup {
        return Ok(());
    }
    let (managed,): (bool,) = sqlx::query_as("SELECT members_managed FROM departments WHERE id = $1").bind(id).fetch_one(db).await?;
    if managed && a.can("dept.members") { Ok(()) } else { Err(AppError::Forbidden) }
}

/// GET /departments/{id}/candidates: people with no department, who could be added.
pub async fn candidates(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Value>> {
    let a = dept_access(&state.db, &u, id).await?;
    require_add_remove(&state.db, &a, id).await?;
    let rows: Vec<(Uuid, String, String, String, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, username, display_name, avatar_color, avatar_id FROM users
         WHERE department_id IS NULL AND deleted_at IS NULL AND signup IS NULL AND is_active ORDER BY lower(display_name)",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!(rows
        .into_iter()
        .map(|(id, username, display_name, avatar_color, avatar_id)| json!({ "id": id, "username": username, "display_name": display_name, "avatar_color": avatar_color, "avatar_id": avatar_id }))
        .collect::<Vec<_>>())))
}

#[derive(Deserialize)]
pub struct AddReq {
    user_ids: Vec<Uuid>,
}

/// POST /departments/{id}/members: add people who have no department.
pub async fn add_members(State(state): State<AppState>, CurrentUser(u): CurrentUser, ClientIp(ip): ClientIp, Path(id): Path<Uuid>, Json(r): Json<AddReq>) -> AppResult<Json<Value>> {
    let a = dept_access(&state.db, &u, id).await?;
    require_add_remove(&state.db, &a, id).await?;
    let added = sqlx::query("UPDATE users SET department_id = $1, updated_at = now() WHERE id = ANY($2) AND department_id IS NULL AND deleted_at IS NULL AND signup IS NULL")
        .bind(id)
        .bind(&r.user_ids)
        .execute(&state.db)
        .await?
        .rows_affected();
    if added > 0 {
        let dn = dept_name(&state.db, id).await?;
        crate::audit::log(&state, Some(u.id), "department_members", None, ip.as_deref(), json!({ "name": dn, "added": added, "removed": 0 })).await;
    }
    Ok(Json(json!({ "added": added })))
}

/// DELETE /departments/{id}/members/{user}: take someone out (not yourself; a Department admin only by an admin).
pub async fn remove_member(State(state): State<AppState>, CurrentUser(u): CurrentUser, ClientIp(ip): ClientIp, Path((id, user)): Path<(Uuid, Uuid)>) -> AppResult<Json<Value>> {
    let a = dept_access(&state.db, &u, id).await?;
    require_add_remove(&state.db, &a, id).await?;
    if user == u.id && !a.sup {
        return Err(AppError::Denied("own_role"));
    }
    let target: Option<(bool, Vec<String>)> = sqlx::query_as(
        "SELECT COALESCE(dr.is_admin, false), COALESCE(dr.permissions, '{}') FROM users x LEFT JOIN department_roles dr ON dr.id = x.department_role_id
         WHERE x.id = $1 AND x.department_id = $2",
    )
    .bind(user)
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    let (is_admin, perms) = target.ok_or(AppError::NotFound)?;
    if is_admin {
        a.admin()?;
    }
    // not someone whose role allows more than yours
    let mine = a.mine();
    if !perms.iter().all(|p| mine.contains(p)) {
        return Err(AppError::Forbidden);
    }
    sqlx::query("UPDATE users SET department_id = NULL, updated_at = now() WHERE id = $1").bind(user).execute(&state.db).await?;
    let dn = dept_name(&state.db, id).await?;
    crate::audit::log(&state, Some(u.id), "department_members", None, ip.as_deref(), json!({ "name": dn, "added": 0, "removed": 1 })).await;
    Ok(Json(json!({ "ok": true })))
}

/// GET /departments/{id}/boards ("dept.boards"): boards made by people in the department (personal Getting started boards aside).
pub async fn boards(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Value>> {
    dept_access(&state.db, &u, id).await?.require("dept.boards")?;
    let rows: Vec<(Uuid, String, String, Option<chrono::DateTime<chrono::Utc>>, chrono::DateTime<chrono::Utc>, String, i64, i64, bool)> = sqlx::query_as(
        "SELECT b.id, b.name, b.color, b.archived_at, b.updated_at, cu.display_name,
                (SELECT count(*) FROM board_members m WHERE m.board_id = b.id),
                (SELECT count(*) FROM cards c WHERE c.board_id = b.id AND c.archived_at IS NULL),
                EXISTS (SELECT 1 FROM board_members m WHERE m.board_id = b.id AND m.user_id = $2)
         FROM boards b JOIN users cu ON cu.id = b.created_by
         WHERE cu.department_id = $1 AND NOT b.is_tutorial
         ORDER BY b.archived_at IS NOT NULL, lower(b.name)",
    )
    .bind(id)
    .bind(u.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!(rows
        .into_iter()
        .map(|(id, name, color, archived_at, updated_at, creator, members, cards, member)| json!({
            "id": id, "name": name, "color": color, "archived_at": archived_at, "updated_at": updated_at,
            "created_by_name": creator, "members": members, "cards": cards, "i_am_member": member,
        }))
        .collect::<Vec<_>>())))
}
