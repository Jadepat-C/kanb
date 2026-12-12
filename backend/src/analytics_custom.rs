//! Customisable Analytics: the board's shared dashboard, each person's own charts, and the chart builder's query.
//!
//! - The shared dashboard (`analytics_dashboards.user_id IS NULL`) is arranged by people with `analytics.manage`;
//!   without a saved one the board shows [`default_layout`]. Personal charts need only `analytics.view` and are
//!   only ever seen by their owner.
//! - A custom chart is a [`ChartSpec`]: every part is an enum mapped to a fixed SQL fragment, and every id is a bound
//!   parameter, so nothing a user types reaches the SQL. "open", "finished" etc. come from [`analytics::BASE`] and
//!   mean exactly what the built-in charts mean.
//! - Labels and assignees are multi-valued: grouped by them, a card counts once for each of its labels / people.
//! - Time logged per person follows `time.view`: without it, other people's time folds into one "others" bucket.

use std::collections::HashSet;

use axum::{
    Json,
    extract::{Path, State},
    response::Response,
};
use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    analytics::{self, BASE},
    auth::CurrentUser,
    error::{AppError, AppResult},
    perms::{self, board_access},
};

const MAX_BOARD_ITEMS: usize = 30;
const MAX_MY_ITEMS: usize = 20;
const MAX_FILTER_IDS: usize = 50;
const MAX_TITLE: usize = 80;

// ---------------------------------------------------------------------------------------------------------------
// Chart specs

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Measure {
    /// number of cards
    Cards,
    /// sum of the cards' estimates (minutes)
    Estimate,
    /// time logged (minutes), by when the work started
    Time,
    /// average lead time (days) of finished cards
    LeadTime,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum CardSet {
    /// open now
    Open,
    /// created in the period
    Created,
    /// finished in the period
    Finished,
    /// every card not archived (open or finished)
    All,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Dim {
    Column,
    Status,
    Label,
    Assignee,
    Owner,
    Creator,
    Priority,
    /// when the card was created / finished / is due, and when time was logged (bucketed by day, week or month)
    Created,
    Finished,
    Due,
    Logged,
    /// who logged the time
    Person,
}

impl Dim {
    fn is_time(self) -> bool {
        matches!(self, Dim::Created | Dim::Finished | Dim::Due | Dim::Logged)
    }
    fn is_multi(self) -> bool {
        matches!(self, Dim::Label | Dim::Assignee)
    }
    fn only_for_time_measure(self) -> bool {
        matches!(self, Dim::Logged | Dim::Person)
    }
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "snake_case")]
pub enum Bucket {
    Day,
    #[default]
    Week,
    Month,
}

impl Bucket {
    fn sql(self) -> &'static str {
        match self {
            Bucket::Day => "day",
            Bucket::Week => "week",
            Bucket::Month => "month",
        }
    }
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum ChartType {
    /// horizontal bars
    Bar,
    /// vertical columns (grouped when split)
    Column,
    /// stacked columns
    Stacked,
    /// part of a whole
    Donut,
    Line,
    Table,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default)]
#[serde(deny_unknown_fields)]
pub struct Filters {
    #[serde(default)]
    columns: Vec<Uuid>,
    #[serde(default)]
    statuses: Vec<Uuid>,
    #[serde(default)]
    labels: Vec<Uuid>,
    #[serde(default)]
    assignees: Vec<Uuid>,
    #[serde(default)]
    priorities: Vec<i16>,
}

impl Filters {
    fn is_empty(&self) -> bool {
        self.columns.is_empty() && self.statuses.is_empty() && self.labels.is_empty() && self.assignees.is_empty() && self.priorities.is_empty()
    }
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ChartSpec {
    measure: Measure,
    #[serde(default = "default_set")]
    set: CardSet,
    group: Dim,
    #[serde(default)]
    split: Option<Dim>,
    #[serde(default)]
    bucket: Bucket,
    chart: ChartType,
    #[serde(default)]
    filters: Filters,
}

fn default_set() -> CardSet {
    CardSet::Open
}

impl ChartSpec {
    fn validate(&self) -> AppResult<()> {
        let bad = |m: &'static str| Err(AppError::BadRequest(m));
        let dims = [Some(self.group), self.split];
        for d in dims.into_iter().flatten() {
            if d.only_for_time_measure() && self.measure != Measure::Time {
                return bad("chart_dim_needs_time");
            }
            if self.measure == Measure::Time && matches!(d, Dim::Created | Dim::Finished | Dim::Due) {
                return bad("chart_dim_not_for_time");
            }
        }
        if let Some(s) = self.split {
            if s == self.group {
                return bad("chart_split_same");
            }
            if s.is_time() {
                return bad("chart_split_time");
            }
        }
        if self.chart == ChartType::Donut && (self.split.is_some() || self.group.is_multi() || self.measure == Measure::LeadTime) {
            return bad("chart_donut");
        }
        if self.chart == ChartType::Line && !self.group.is_time() {
            return bad("chart_line_needs_time");
        }
        // stacked columns and split bars add their segments up, which averages can't be
        if self.measure == Measure::LeadTime && (self.chart == ChartType::Stacked || (self.chart == ChartType::Bar && self.split.is_some())) {
            return bad("chart_stacked_average");
        }
        let f = &self.filters;
        if [f.columns.len(), f.statuses.len(), f.labels.len(), f.assignees.len(), f.priorities.len()].iter().any(|n| *n > MAX_FILTER_IDS) {
            return bad("chart_filters");
        }
        if f.priorities.iter().any(|p| !(0..=3).contains(p)) {
            return bad("chart_filters");
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Dashboard items

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Builtin {
    Kpis,
    Throughput,
    Burnup,
    Flow,
    Forecast,
    Columns,
    Aging,
    People,
    PerPerson,
    Scatter,
    Time,
    Labels,
    StatusPriority,
    Stale,
    Blocked,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Width {
    Half,
    Full,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Item {
    /// chosen by the page (any short string, unique in the list)
    id: String,
    width: Width,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    builtin: Option<Builtin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    spec: Option<ChartSpec>,
}

fn item(b: Builtin, width: Width) -> Item {
    Item { id: format!("b-{}", serde_json::to_value(b).unwrap().as_str().unwrap()), width, builtin: Some(b), title: None, spec: None }
}

/// What a board shows until someone arranges its dashboard.
fn default_layout() -> Vec<Item> {
    use Builtin::*;
    use Width::*;
    vec![
        item(Kpis, Full),
        item(Throughput, Half),
        item(Burnup, Half),
        item(Flow, Half),
        item(Forecast, Half),
        item(Columns, Half),
        item(Aging, Half),
        item(People, Half),
        item(PerPerson, Half),
        item(Scatter, Full),
        item(Time, Half),
        item(Labels, Half),
        item(StatusPriority, Half),
        item(Stale, Half),
        item(Blocked, Half),
    ]
}

/// Checks and tidies a list of items (trimmed titles, one of each built-in chart, valid specs).
fn clean(items: Vec<Item>, max: usize) -> AppResult<Vec<Item>> {
    if items.len() > max {
        return Err(AppError::BadRequest("chart_too_many"));
    }
    let mut ids = HashSet::new();
    let mut builtins = HashSet::new();
    let mut out = Vec::with_capacity(items.len());
    for mut it in items {
        let id = it.id.trim().to_string();
        if id.is_empty() || id.len() > 40 || !ids.insert(id.clone()) {
            return Err(AppError::BadRequest("chart_id"));
        }
        it.id = id;
        it.title = it.title.map(|t| t.trim().chars().take(MAX_TITLE).collect::<String>()).filter(|t| !t.is_empty());
        match (&it.builtin, &it.spec) {
            (Some(b), None) => {
                if !builtins.insert(*b) {
                    return Err(AppError::BadRequest("chart_duplicate"));
                }
                if *b == Builtin::Kpis {
                    it.width = Width::Full;
                }
                it.title = None;
            }
            (None, Some(spec)) => spec.validate()?,
            _ => return Err(AppError::BadRequest("chart_kind")),
        }
        out.push(it);
    }
    Ok(out)
}

async fn load(db: &sqlx::PgPool, board_id: Uuid, user_id: Option<Uuid>) -> AppResult<Option<Vec<Item>>> {
    let row: Option<Value> = sqlx::query_scalar("SELECT items FROM analytics_dashboards WHERE board_id = $1 AND user_id IS NOT DISTINCT FROM $2")
        .bind(board_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    // a stored item this version no longer understands is dropped rather than breaking the dashboard
    Ok(row.map(|v| {
        v.as_array()
            .map(|a| a.iter().filter_map(|i| serde_json::from_value::<Item>(i.clone()).ok()).collect())
            .unwrap_or_default()
    }))
}

async fn store(db: &sqlx::PgPool, board_id: Uuid, user_id: Option<Uuid>, by: Uuid, items: &[Item]) -> AppResult<()> {
    let v = serde_json::to_value(items).map_err(|e| anyhow::anyhow!(e))?;
    let n = sqlx::query("UPDATE analytics_dashboards SET items = $3, updated_by = $4, updated_at = now() WHERE board_id = $1 AND user_id IS NOT DISTINCT FROM $2")
        .bind(board_id)
        .bind(user_id)
        .bind(&v)
        .bind(by)
        .execute(db)
        .await?
        .rows_affected();
    if n == 0 {
        sqlx::query("INSERT INTO analytics_dashboards (board_id, user_id, items, updated_by) VALUES ($1, $2, $3, $4)")
            .bind(board_id)
            .bind(user_id)
            .bind(&v)
            .bind(by)
            .execute(db)
            .await?;
    }
    Ok(())
}

async fn dashboard_view(db: &sqlx::PgPool, board_id: Uuid, user_id: Uuid, can_manage: bool) -> AppResult<Value> {
    let shared = load(db, board_id, None).await?;
    let mine = load(db, board_id, Some(user_id)).await?.unwrap_or_default();
    Ok(json!({
        "customized": shared.is_some(),
        "board": shared.unwrap_or_else(default_layout),
        "mine": mine,
        "can_manage": can_manage,
    }))
}

/// `GET /boards/{id}/analytics/dashboard`: the shared layout (or the built-in one) and the caller's own charts.
pub async fn get_dashboard(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(board_id): Path<Uuid>) -> AppResult<Json<Value>> {
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::ANALYTICS_VIEW)?;
    Ok(Json(dashboard_view(&state.db, board_id, u.id, access.can(perms::ANALYTICS_MANAGE)).await?))
}

#[derive(Deserialize)]
pub struct SaveItems {
    items: Vec<Item>,
}

/// `PUT /boards/{id}/analytics/dashboard`: arrange the shared dashboard (`analytics.manage`).
pub async fn put_dashboard(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(board_id): Path<Uuid>,
    Json(r): Json<SaveItems>,
) -> AppResult<Json<Value>> {
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::ANALYTICS_VIEW)?;
    access.require(perms::ANALYTICS_MANAGE)?;
    let items = clean(r.items, MAX_BOARD_ITEMS)?;
    store(&state.db, board_id, None, u.id, &items).await?;
    Ok(Json(dashboard_view(&state.db, board_id, u.id, true).await?))
}

/// `DELETE /boards/{id}/analytics/dashboard`: back to the built-in layout (`analytics.manage`).
pub async fn reset_dashboard(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(board_id): Path<Uuid>) -> AppResult<Json<Value>> {
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::ANALYTICS_VIEW)?;
    access.require(perms::ANALYTICS_MANAGE)?;
    sqlx::query("DELETE FROM analytics_dashboards WHERE board_id = $1 AND user_id IS NULL").bind(board_id).execute(&state.db).await?;
    Ok(Json(dashboard_view(&state.db, board_id, u.id, true).await?))
}

/// `PUT /boards/{id}/analytics/dashboard/mine`: the caller's own charts (`analytics.view`).
pub async fn put_mine(
    State(state): State<AppState>,
    CurrentUser(u): CurrentUser,
    Path(board_id): Path<Uuid>,
    Json(r): Json<SaveItems>,
) -> AppResult<Json<Value>> {
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::ANALYTICS_VIEW)?;
    let items = clean(r.items, MAX_MY_ITEMS)?;
    if items.is_empty() {
        sqlx::query("DELETE FROM analytics_dashboards WHERE board_id = $1 AND user_id = $2").bind(board_id).bind(u.id).execute(&state.db).await?;
    } else {
        store(&state.db, board_id, Some(u.id), u.id, &items).await?;
    }
    Ok(Json(dashboard_view(&state.db, board_id, u.id, access.can(perms::ANALYTICS_MANAGE)).await?))
}

// ---------------------------------------------------------------------------------------------------------------
// The chart query

#[derive(Deserialize)]
pub struct QueryReq {
    spec: ChartSpec,
    /// period in days: 7, 30, 90 (default), 180 or 365
    days: Option<i32>,
}

/// SQL for one dimension: (JOIN clause, key expression). `a` is the table alias prefix ("g" or "s").
fn dim_sql(d: Dim, a: &str, bucket: Bucket, others_time: bool) -> (String, String) {
    let b = bucket.sql();
    match d {
        Dim::Column => (String::new(), "f.list_id::text".into()),
        Dim::Status => (String::new(), "f.status_id::text".into()),
        Dim::Label => (format!("LEFT JOIN card_labels {a}l ON {a}l.card_id = f.id"), format!("{a}l.label_id::text")),
        Dim::Assignee => (format!("LEFT JOIN card_assignees {a}a ON {a}a.card_id = f.id"), format!("{a}a.user_id::text")),
        Dim::Owner => (String::new(), "f.owner_id::text".into()),
        Dim::Creator => (String::new(), "f.created_by::text".into()),
        Dim::Priority => (String::new(), "f.priority::text".into()),
        Dim::Created => (String::new(), format!("date_trunc('{b}', f.created_at AT TIME ZONE $3)::date::text")),
        Dim::Finished => (String::new(), format!("date_trunc('{b}', f.done_at AT TIME ZONE $3)::date::text")),
        Dim::Due => (String::new(), format!("date_trunc('{b}', f.due_at AT TIME ZONE $3)::date::text")),
        Dim::Logged => (String::new(), format!("date_trunc('{b}', f.logged_at AT TIME ZONE $3)::date::text")),
        // without "See everyone's time", other people's entries have no key (shown as "others")
        Dim::Person if others_time => (String::new(), "CASE WHEN f.logger = $4 THEN f.logger::text END".into()),
        Dim::Person => (String::new(), "f.logger::text".into()),
    }
}

#[derive(sqlx::FromRow)]
struct Row {
    k1: Option<String>,
    k2: Option<String>,
    value: Option<f64>,
    n: i64,
}

/// Keeps only the ids that belong to this board (or, for people, exist). Returns whether any were dropped.
async fn own_ids(db: &sqlx::PgPool, sql: &'static str, board_id: Uuid, ids: &mut Vec<Uuid>) -> AppResult<bool> {
    if ids.is_empty() {
        return Ok(false);
    }
    let keep: Vec<Uuid> = sqlx::query_scalar(sql).bind(board_id).bind(&*ids).fetch_all(db).await?;
    let before = ids.len();
    ids.retain(|i| keep.contains(i));
    Ok(ids.len() != before)
}

fn next_bucket(d: NaiveDate, b: Bucket) -> NaiveDate {
    match b {
        Bucket::Day => d + Duration::days(1),
        Bucket::Week => d + Duration::weeks(1),
        Bucket::Month => {
            let (y, m) = if d.month() == 12 { (d.year() + 1, 1) } else { (d.year(), d.month() + 1) };
            NaiveDate::from_ymd_opt(y, m, 1).unwrap_or(d + Duration::days(31))
        }
    }
}

/// `POST /boards/{id}/analytics/query`: the numbers for one custom chart (`analytics.view`).
pub async fn query(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(board_id): Path<Uuid>, Json(r): Json<QueryReq>) -> AppResult<Response> {
    let access = board_access(&state.db, &u, board_id).await?;
    access.require(perms::ANALYTICS_VIEW)?;
    let mut spec = r.spec;
    spec.validate()?;
    let days = match r.days.unwrap_or(90) {
        d @ (7 | 30 | 90 | 180 | 365) => d,
        _ => 90,
    };
    let others_time = !access.can(perms::TIME_VIEW);
    let db = &state.db;
    let tz = analytics::tz(db).await;
    let _slot = crate::heavy(&state).await;
    let since: DateTime<Utc> = Utc::now() - Duration::days(days as i64);

    // filters: only this board's columns, statuses and labels, and people who exist
    let had_filters = !spec.filters.is_empty();
    let f = &mut spec.filters;
    let mut dropped = own_ids(db, "SELECT id FROM lists WHERE board_id = $1 AND id = ANY($2)", board_id, &mut f.columns).await?;
    dropped |= own_ids(db, "SELECT id FROM board_statuses WHERE board_id = $1 AND id = ANY($2)", board_id, &mut f.statuses).await?;
    dropped |= own_ids(db, "SELECT id FROM labels WHERE board_id = $1 AND id = ANY($2)", board_id, &mut f.labels).await?;
    dropped |= own_ids(db, "SELECT id FROM users WHERE $1::uuid IS NOT NULL AND id = ANY($2)", board_id, &mut f.assignees).await?;
    // every filter value was deleted: nothing matches (rather than silently showing everything)
    let filters_gone = had_filters && f.is_empty();

    let opt = |v: &Vec<Uuid>| if v.is_empty() { None } else { Some(v.clone()) };
    let (columns, statuses, labels, assignees) = (opt(&f.columns), opt(&f.statuses), opt(&f.labels), opt(&f.assignees));
    let priorities = if f.priorities.is_empty() { None } else { Some(f.priorities.clone()) };

    let filter_sql = "($5::uuid[] IS NULL OR c.list_id = ANY($5))
        AND ($6::uuid[] IS NULL OR c.status_id = ANY($6))
        AND ($7::uuid[] IS NULL OR EXISTS (SELECT 1 FROM card_labels x WHERE x.card_id = c.id AND x.label_id = ANY($7)))
        AND ($8::uuid[] IS NULL OR EXISTS (SELECT 1 FROM card_assignees x WHERE x.card_id = c.id AND x.user_id = ANY($8)))
        AND ($9::int2[] IS NULL OR c.priority = ANY($9))";

    let facts = match spec.measure {
        Measure::Time => format!(
            "f AS (SELECT c.*, t.minutes::float8 AS v, t.user_id AS logger, t.started_at AS logged_at
                   FROM time_entries t JOIN c ON c.id = t.card_id
                   WHERE t.ended_at IS NOT NULL AND t.started_at >= $2 AND {filter_sql})"
        ),
        Measure::LeadTime => format!(
            "f AS (SELECT c.*, EXTRACT(EPOCH FROM (c.done_at - c.created_at))::float8 / 86400 AS v FROM c
                   WHERE c.fin AND c.done_at >= $2 AND c.done_at >= c.created_at AND {filter_sql})"
        ),
        m => {
            let set = match spec.set {
                CardSet::Open => "c.open",
                CardSet::Created => "c.created_at >= $2",
                CardSet::Finished => "c.fin AND c.done_at >= $2",
                CardSet::All => "c.archived_at IS NULL AND c.list_archived IS NULL",
            };
            let v = if m == Measure::Estimate { "c.estimate_minutes::float8" } else { "1::float8" };
            format!("f AS (SELECT c.*, {v} AS v FROM c WHERE {set} AND {filter_sql})")
        }
    };
    let agg = match spec.measure {
        Measure::Cards => "count(DISTINCT f.id)::float8",
        Measure::Estimate => "COALESCE(sum(f.v), 0)",
        Measure::Time => "COALESCE(sum(f.v), 0)",
        Measure::LeadTime => "avg(f.v)",
    };
    let (gj, gk) = dim_sql(spec.group, "g", spec.bucket, others_time);
    let (sj, sk) = match spec.split {
        Some(d) => dim_sql(d, "s", spec.bucket, others_time),
        None => (String::new(), "NULL::text".into()),
    };
    // $4 is the caller (for "others" time); ids keep $5..$9
    let sql = format!(
        "{BASE}, {facts}
         SELECT {gk} AS k1, {sk} AS k2, {agg} AS value, count(DISTINCT f.id) AS n
         FROM f {gj} {sj}
         WHERE $2::timestamptz IS NOT NULL AND $3::text IS NOT NULL AND $4::uuid IS NOT NULL
         GROUP BY 1, 2"
    );
    let rows: Vec<Row> = if filters_gone {
        Vec::new()
    } else {
        sqlx::query_as(sqlx::AssertSqlSafe(sql))
            .bind(board_id)
            .bind(since)
            .bind(&tz)
            .bind(u.id)
            .bind(columns)
            .bind(statuses)
            .bind(labels)
            .bind(assignees)
            .bind(priorities)
            .fetch_all(db)
            .await?
    };

    // names, colours and the stable order of every key that appears
    let group_keys = describe(db, board_id, spec.group, &spec, rows.iter().map(|r| r.k1.clone()), since, &tz, others_time).await?;
    let split_keys = match spec.split {
        Some(d) => Some(describe(db, board_id, d, &spec, rows.iter().map(|r| r.k2.clone()), since, &tz, others_time).await?),
        None => None,
    };
    let total_cards: i64 = if filters_gone {
        0
    } else {
        let sql = format!("{BASE}, {facts} SELECT count(DISTINCT f.id) FROM f WHERE $2::timestamptz IS NOT NULL AND $3::text IS NOT NULL AND $4::uuid IS NOT NULL");
        sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .bind(board_id)
            .bind(since)
            .bind(&tz)
            .bind(u.id)
            .bind(opt(&spec.filters.columns))
            .bind(opt(&spec.filters.statuses))
            .bind(opt(&spec.filters.labels))
            .bind(opt(&spec.filters.assignees))
            .bind(if spec.filters.priorities.is_empty() { None } else { Some(spec.filters.priorities.clone()) })
            .fetch_one(db)
            .await?
    };

    crate::json_now(&json!({
        "spec": spec,
        "days": days,
        "groups": group_keys,
        "splits": split_keys,
        "rows": rows.iter().map(|r| json!({ "k1": r.k1, "k2": r.k2, "value": r.value.unwrap_or(0.0), "n": r.n })).collect::<Vec<_>>(),
        "total_cards": total_cards,
        "multi": spec.group.is_multi() || spec.split.is_some_and(|d| d.is_multi()),
        "filters_dropped": dropped,
        "filters_gone": filters_gone,
        "time_others": others_time && (spec.group == Dim::Person || spec.split == Some(Dim::Person)),
    }))
}

/// The keys of one dimension, in a stable order (column / status position, names, dates), with names and colours.
/// `null` keys (no label, unassigned, no due date, other people's time…) come last, with `key: null`.
#[allow(clippy::too_many_arguments)]
async fn describe(
    db: &sqlx::PgPool,
    board_id: Uuid,
    d: Dim,
    spec: &ChartSpec,
    keys: impl Iterator<Item = Option<String>>,
    since: DateTime<Utc>,
    tz: &str,
    others_time: bool,
) -> AppResult<Vec<Value>> {
    let mut seen: Vec<String> = Vec::new();
    let mut has_null = false;
    let mut set = HashSet::new();
    for k in keys {
        match k {
            Some(k) => {
                if set.insert(k.clone()) {
                    seen.push(k)
                }
            }
            None => has_null = true,
        }
    }
    let mut out: Vec<Value> = Vec::new();
    match d {
        Dim::Column | Dim::Status | Dim::Label => {
            let sql = match d {
                Dim::Column => r#"SELECT id, name, color FROM lists WHERE board_id = $1 ORDER BY position COLLATE "C""#,
                Dim::Status => "SELECT id, name, color FROM board_statuses WHERE board_id = $1 ORDER BY position, name",
                _ => "SELECT id, name, color FROM labels WHERE board_id = $1 ORDER BY lower(name)",
            };
            let all: Vec<(Uuid, String, Option<String>)> = sqlx::query_as(sql).bind(board_id).fetch_all(db).await?;
            for (id, name, color) in all {
                if set.contains(&id.to_string()) {
                    out.push(json!({ "key": id, "name": name, "color": color }));
                }
            }
        }
        Dim::Assignee | Dim::Owner | Dim::Creator | Dim::Person => {
            let ids: Vec<Uuid> = seen.iter().filter_map(|k| k.parse().ok()).collect();
            let all: Vec<(Uuid, String, String, Option<Uuid>)> =
                sqlx::query_as("SELECT id, display_name, avatar_color, avatar_id FROM users WHERE id = ANY($1) ORDER BY lower(display_name)")
                    .bind(&ids)
                    .fetch_all(db)
                    .await?;
            for (id, name, color, avatar) in all {
                out.push(json!({ "key": id, "name": name, "avatar_color": color, "avatar_id": avatar }));
            }
        }
        Dim::Priority => {
            for p in ["3", "2", "1", "0"] {
                if set.contains(p) {
                    out.push(json!({ "key": p }));
                }
            }
        }
        Dim::Created | Dim::Finished | Dim::Due | Dim::Logged => {
            let mut dates: Vec<NaiveDate> = seen.iter().filter_map(|k| k.parse().ok()).collect();
            // a period-bound axis runs over the whole period, so quiet weeks show as zero
            let period_bound = match d {
                Dim::Created => spec.set == CardSet::Created,
                Dim::Finished => spec.set == CardSet::Finished || spec.measure == Measure::LeadTime,
                Dim::Logged => true,
                _ => false,
            };
            if period_bound {
                let ends: Vec<NaiveDate> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                    "SELECT date_trunc('{b}', x AT TIME ZONE $2)::date FROM unnest(ARRAY[$1, now()]) AS x",
                    b = spec.bucket.sql()
                )))
                .bind(since)
                .bind(tz)
                .fetch_all(db)
                .await?;
                dates.extend(ends);
            }
            dates.sort();
            dates.dedup();
            if let (Some(first), Some(last)) = (dates.first().copied(), dates.last().copied()) {
                let mut filled = Vec::new();
                let mut cur = first;
                while cur <= last && filled.len() <= 400 {
                    filled.push(cur);
                    cur = next_bucket(cur, spec.bucket);
                }
                // too many to fill (e.g. day buckets over years): just the ones that have data
                let list = if filled.len() > 400 { dates } else { filled };
                for day in list {
                    out.push(json!({ "key": day.to_string() }));
                }
            }
        }
    }
    // keys whose entity is gone (e.g. a deleted user) still show, unnamed
    let named: HashSet<String> = out.iter().filter_map(|v| v["key"].as_str().map(str::to_string)).collect();
    for k in &seen {
        if !named.contains(k) {
            out.push(json!({ "key": k, "name": Value::Null }));
        }
    }
    if has_null {
        let note = if d == Dim::Person && others_time { "others" } else { "none" };
        out.push(json!({ "key": Value::Null, "none": note }));
    }
    Ok(out)
}
