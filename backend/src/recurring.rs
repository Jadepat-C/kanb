//! Recurring cards: "every Monday at 09:00, create a card from the template ‘Weekly report’ in To Do".
//! Daily / weekly (chosen weekdays) / monthly (day of month; 31 = last day of shorter months), every N periods,
//! at a server-local time. A background job checks every minute. Managed with "Manage card templates".

use axum::{
    Json,
    extract::{Path, State},
};
use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    auth::CurrentUser,
    error::{AppError, AppResult},
    perms::{self, board_access},
};

#[derive(Serialize, sqlx::FromRow, Clone)]
pub struct Recurrence {
    pub id: Uuid,
    pub template_id: Uuid,
    pub list_id: Uuid,
    pub freq: String,
    pub every: i32,
    pub weekdays: Vec<i16>,
    pub month_day: Option<i16>,
    pub at_time: NaiveTime,
    pub anchor: NaiveDate,
    pub assignee_ids: Vec<Uuid>,
    pub enabled: bool,
    pub next_run_at: Option<DateTime<Utc>>,
    pub last_run_at: Option<DateTime<Utc>>,
    /// the card starts this many days after the day it is made (None = no start date)
    pub start_days: Option<i32>,
    /// the time of day it starts (None = the beginning of that day)
    pub start_time: Option<NaiveTime>,
    /// the card is due this many days after the day it is made (None = no due date)
    pub due_days: Option<i32>,
    /// the time of day it is due (None = the end of that day)
    pub due_time: Option<NaiveTime>,
    /// what `{#}` in the title or description becomes on the next card
    pub next_number: i32,
    /// the zone the times above and the schedule are read in: the one of whoever set the rule up (None = the server's)
    pub time_zone: Option<String>,
}

const COLS: &str = "id, template_id, list_id, freq, every, weekdays, month_day, at_time, anchor, assignee_ids, enabled, next_run_at, last_run_at, \
                    start_days, start_time, due_days, due_time, next_number, time_zone";

fn zone(r: &Recurrence) -> Tz {
    crate::tz::of(r.time_zone.as_deref())
}

fn days_in_month(y: i32, m: u32) -> u32 {
    let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    NaiveDate::from_ymd_opt(ny, nm, 1).unwrap().pred_opt().unwrap().day()
}

/// Does the rule fire on this day?
fn matches(r: &Recurrence, d: NaiveDate) -> bool {
    if d < r.anchor {
        return false;
    }
    let every = r.every.max(1) as i64;
    match r.freq.as_str() {
        "daily" => (d - r.anchor).num_days() % every == 0,
        "weekly" => {
            let wd = d.weekday().number_from_monday() as i16;
            let monday = r.anchor - Duration::days(r.anchor.weekday().num_days_from_monday() as i64);
            r.weekdays.contains(&wd) && ((d - monday).num_days() / 7) % every == 0
        }
        "monthly" => {
            let want = r.month_day.unwrap_or(1).clamp(1, 31) as u32;
            let months = (d.year() - r.anchor.year()) as i64 * 12 + d.month() as i64 - r.anchor.month() as i64;
            d.day() == want.min(days_in_month(d.year(), d.month())) && months % every == 0
        }
        _ => false,
    }
}

/// First firing strictly after `after` (in the rule's time zone), within ~3 years.
pub fn next_after(r: &Recurrence, after: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let tz = zone(r);
    let start = after.with_timezone(&tz).date_naive().max(r.anchor);
    for i in 0..1200 {
        let d = start + Duration::days(i);
        if !matches(r, d) {
            continue;
        }
        let local = tz.from_local_datetime(&d.and_time(r.at_time)).earliest()?;
        let t = local.with_timezone(&Utc);
        if t > after {
            return Some(t);
        }
    }
    None
}

#[derive(Deserialize)]
pub struct Req {
    template_id: Option<Uuid>,
    list_id: Option<Uuid>,
    freq: Option<String>,
    every: Option<i32>,
    weekdays: Option<Vec<i16>>,
    month_day: Option<Option<i16>>,
    /// "HH:MM"
    at_time: Option<String>,
    assignee_ids: Option<Vec<Uuid>>,
    enabled: Option<bool>,
    /// days after the day the card is made; null = no start date
    #[serde(default, deserialize_with = "crate::boards::double_option")]
    start_days: Option<Option<i32>>,
    /// "HH:MM"; null = the whole day
    #[serde(default, deserialize_with = "crate::boards::double_option")]
    start_time: Option<Option<String>>,
    #[serde(default, deserialize_with = "crate::boards::double_option")]
    due_days: Option<Option<i32>>,
    #[serde(default, deserialize_with = "crate::boards::double_option")]
    due_time: Option<Option<String>>,
    next_number: Option<i32>,
}

fn clock(t: &str) -> AppResult<NaiveTime> {
    NaiveTime::parse_from_str(t.trim(), "%H:%M").map_err(|_| AppError::BadRequest("invalid_time"))
}

async fn manage(state: &AppState, u: &crate::auth::User, board_id: Uuid) -> AppResult<()> {
    board_access(&state.db, u, board_id).await?.require(perms::TEMPLATES_MANAGE)
}

/// Saving a rule: managing templates, plus being allowed to add cards to the column it fills.
async fn manage_rule(state: &AppState, u: &crate::auth::User, board_id: Uuid, list_id: Option<Uuid>) -> AppResult<()> {
    let access = board_access(&state.db, u, board_id).await?;
    access.require(perms::TEMPLATES_MANAGE)?;
    match list_id {
        Some(l) => access.require_create_in(l),
        None => Ok(()),
    }
}

pub async fn for_board(db: &sqlx::PgPool, board_id: Uuid) -> AppResult<Vec<Recurrence>> {
    Ok(sqlx::query_as(sqlf!("SELECT {COLS} FROM card_recurrences WHERE board_id = $1 ORDER BY created_at")).bind(board_id).fetch_all(db).await?)
}

pub async fn list(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(board_id): Path<Uuid>) -> AppResult<Json<Vec<Recurrence>>> {
    board_access(&state.db, &u, board_id).await?;
    Ok(Json(for_board(&state.db, board_id).await?))
}

/// Validates and fills a rule; returns it with the next run computed. `new_in` is the time zone of whoever creates it
/// (None for an existing rule): a new rule that doesn't say when its card starts and is due takes the template's
/// "due in N days" at the time the card is made, as rules always did.
async fn build(state: &AppState, board_id: Uuid, mut r: Recurrence, req: Req, new_in: Option<Option<String>>) -> AppResult<Recurrence> {
    let say_due = req.due_days.is_some() || req.due_time.is_some();
    let creating = new_in.is_some();
    if let Some(z) = new_in {
        r.time_zone = z;
    }
    if let Some(t) = req.template_id {
        r.template_id = t;
    }
    if let Some(l) = req.list_id {
        r.list_id = l;
    }
    if let Some(f) = req.freq {
        r.freq = f;
    }
    if let Some(e) = req.every {
        r.every = e;
    }
    if let Some(w) = req.weekdays {
        r.weekdays = w;
    }
    if let Some(m) = req.month_day {
        r.month_day = m;
    }
    if let Some(t) = req.at_time {
        r.at_time = clock(&t)?;
    }
    if let Some(d) = req.start_days {
        r.start_days = d;
    }
    if let Some(t) = req.start_time {
        r.start_time = t.filter(|t| !t.trim().is_empty()).map(|t| clock(&t)).transpose()?;
    }
    if let Some(d) = req.due_days {
        r.due_days = d;
    }
    if let Some(t) = req.due_time {
        r.due_time = t.filter(|t| !t.trim().is_empty()).map(|t| clock(&t)).transpose()?;
    }
    if let Some(n) = req.next_number {
        if !(1..=1_000_000_000).contains(&n) {
            return Err(AppError::BadRequest("invalid_number"));
        }
        r.next_number = n;
    }
    // a time without a day makes no sense, and nothing may be due before it starts
    if r.start_days.is_none() {
        r.start_time = None;
    }
    if r.due_days.is_none() {
        r.due_time = None;
    }
    if r.start_days.is_some_and(|d| !(0..=365).contains(&d)) || r.due_days.is_some_and(|d| !(0..=365).contains(&d)) {
        return Err(AppError::BadRequest("invalid_schedule"));
    }
    if let (Some(s), Some(d)) = (r.start_days, r.due_days) {
        let before = d < s || (d == s && matches!((r.start_time, r.due_time), (Some(st), Some(dt)) if dt < st));
        if before {
            return Err(AppError::BadRequest("start_after_due"));
        }
    }
    if let Some(a) = req.assignee_ids {
        r.assignee_ids = a;
    }
    if let Some(e) = req.enabled {
        r.enabled = e;
    }
    if !["daily", "weekly", "monthly"].contains(&r.freq.as_str()) || !(1..=99).contains(&r.every) {
        return Err(AppError::BadRequest("invalid_schedule"));
    }
    r.weekdays.retain(|d| (1..=7).contains(d));
    r.weekdays.sort();
    r.weekdays.dedup();
    if r.freq == "weekly" && r.weekdays.is_empty() {
        return Err(AppError::BadRequest("invalid_schedule"));
    }
    if r.freq == "monthly" && !r.month_day.is_some_and(|d| (1..=31).contains(&d)) {
        return Err(AppError::BadRequest("invalid_schedule"));
    }
    let ok: Option<(Uuid, Option<i32>)> = sqlx::query_as(
        "SELECT t.id, t.due_in_days FROM card_templates t JOIN lists l ON l.id = $2 AND l.board_id = t.board_id AND l.archived_at IS NULL
         WHERE t.id = $1 AND t.board_id = $3",
    )
    .bind(r.template_id)
    .bind(r.list_id)
    .bind(board_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((_, template_due)) = ok else {
        return Err(AppError::BadRequest("invalid_template"));
    };
    if creating && !say_due && r.due_days.is_none() && let Some(d) = template_due.filter(|d| (0..=365).contains(d)) {
        r.due_days = Some(d);
        r.due_time = Some(r.at_time);
    }
    let members: Vec<(Uuid,)> = sqlx::query_as("SELECT user_id FROM board_members WHERE board_id = $1 AND user_id = ANY($2)")
        .bind(board_id)
        .bind(&r.assignee_ids)
        .fetch_all(&state.db)
        .await?;
    r.assignee_ids = members.into_iter().map(|m| m.0).collect();
    r.next_run_at = if r.enabled { next_after(&r, Utc::now()) } else { None };
    Ok(r)
}

pub async fn create(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(board_id): Path<Uuid>, Json(req): Json<Req>) -> AppResult<Json<Recurrence>> {
    manage_rule(&state, &u, board_id, req.list_id).await?;
    // the rule runs in the time zone of whoever sets it up (the server's when they have none)
    let my_zone: Option<String> = sqlx::query_scalar::<_, Option<String>>("SELECT time_zone FROM users WHERE id = $1")
        .bind(u.id)
        .fetch_one(&state.db)
        .await?
        .filter(|z| crate::tz::parse(z).is_some());
    let blank = Recurrence {
        id: Uuid::now_v7(),
        template_id: Uuid::nil(),
        list_id: Uuid::nil(),
        freq: "weekly".into(),
        every: 1,
        weekdays: vec![],
        month_day: None,
        at_time: NaiveTime::from_hms_opt(9, 0, 0).unwrap(),
        anchor: Utc::now().with_timezone(&crate::tz::of(my_zone.as_deref())).date_naive(),
        assignee_ids: vec![],
        enabled: true,
        next_run_at: None,
        last_run_at: None,
        start_days: None,
        start_time: None,
        due_days: None,
        due_time: None,
        next_number: 1,
        time_zone: my_zone.clone(),
    };
    let r = build(&state, board_id, blank, req, Some(my_zone)).await?;
    let saved: Recurrence = sqlx::query_as(sqlf!(
        "INSERT INTO card_recurrences (id, board_id, template_id, list_id, freq, every, weekdays, month_day, at_time, anchor, assignee_ids, enabled, next_run_at, created_by,
                                      start_days, start_time, due_days, due_time, next_number, time_zone)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING {COLS}"
    ))
    .bind(r.id)
    .bind(board_id)
    .bind(r.template_id)
    .bind(r.list_id)
    .bind(&r.freq)
    .bind(r.every)
    .bind(&r.weekdays)
    .bind(r.month_day)
    .bind(r.at_time)
    .bind(r.anchor)
    .bind(&r.assignee_ids)
    .bind(r.enabled)
    .bind(r.next_run_at)
    .bind(u.id)
    .bind(r.start_days)
    .bind(r.start_time)
    .bind(r.due_days)
    .bind(r.due_time)
    .bind(r.next_number)
    .bind(&r.time_zone)
    .fetch_one(&state.db)
    .await?;
    state.hub.notify(board_id, "template", None, u.id);
    Ok(Json(saved))
}

async fn load(state: &AppState, id: Uuid) -> AppResult<(Uuid, Recurrence)> {
    let (board_id,): (Uuid,) = sqlx::query_as("SELECT board_id FROM card_recurrences WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    let r: Recurrence = sqlx::query_as(sqlf!("SELECT {COLS} FROM card_recurrences WHERE id = $1")).bind(id).fetch_one(&state.db).await?;
    Ok((board_id, r))
}

pub async fn update(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(id): Path<Uuid>, Json(req): Json<Req>) -> AppResult<Json<Recurrence>> {
    let (board_id, old) = load(&state, id).await?;
    manage_rule(&state, &u, board_id, req.list_id).await?;
    let r = build(&state, board_id, old, req, None).await?;
    let saved: Recurrence = sqlx::query_as(sqlf!(
        "UPDATE card_recurrences SET template_id = $2, list_id = $3, freq = $4, every = $5, weekdays = $6, month_day = $7,
                at_time = $8, assignee_ids = $9, enabled = $10, next_run_at = $11,
                start_days = $12, start_time = $13, due_days = $14, due_time = $15, next_number = $16
         WHERE id = $1 RETURNING {COLS}"
    ))
    .bind(id)
    .bind(r.template_id)
    .bind(r.list_id)
    .bind(&r.freq)
    .bind(r.every)
    .bind(&r.weekdays)
    .bind(r.month_day)
    .bind(r.at_time)
    .bind(&r.assignee_ids)
    .bind(r.enabled)
    .bind(r.next_run_at)
    .bind(r.start_days)
    .bind(r.start_time)
    .bind(r.due_days)
    .bind(r.due_time)
    .bind(r.next_number)
    .fetch_one(&state.db)
    .await?;
    state.hub.notify(board_id, "template", None, u.id);
    Ok(Json(saved))
}

pub async fn delete(State(state): State<AppState>, CurrentUser(u): CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Value>> {
    let (board_id, _) = load(&state, id).await?;
    manage(&state, &u, board_id).await?;
    sqlx::query("DELETE FROM card_recurrences WHERE id = $1").bind(id).execute(&state.db).await?;
    state.hub.notify(board_id, "template", None, u.id);
    Ok(Json(json!({ "ok": true })))
}

// ---------- the job ----------

pub fn spawn_job(state: AppState) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            tick.tick().await;
            if let Err(e) = run_due(&state).await {
                tracing::warn!(error = %e, "recurring cards job failed");
                crate::metrics::job_failed("recurring_cards");
            }
        }
    });
}

async fn run_due(state: &AppState) -> anyhow::Result<()> {
    // claim each due rule by moving its next run forward first, so two servers never create the same card twice
    let due: Vec<(Uuid,)> = sqlx::query_as(
        "SELECT r.id FROM card_recurrences r JOIN boards b ON b.id = r.board_id
         WHERE r.enabled AND r.next_run_at <= now() AND b.archived_at IS NULL ORDER BY r.next_run_at LIMIT 100",
    )
    .fetch_all(&state.db)
    .await?;
    for (id,) in due {
        let row: Option<(Uuid, Option<Uuid>)> = sqlx::query_as("SELECT board_id, created_by FROM card_recurrences WHERE id = $1").bind(id).fetch_optional(&state.db).await?;
        let Some((board_id, created_by)) = row else { continue };
        let r: Recurrence = sqlx::query_as(sqlf!("SELECT {COLS} FROM card_recurrences WHERE id = $1")).bind(id).fetch_one(&state.db).await?;
        let Some(when) = r.next_run_at else { continue };
        // missed runs (server was down) collapse into one card, then the schedule continues from now
        let next = next_after(&r, Utc::now().max(when));
        let claimed = sqlx::query("UPDATE card_recurrences SET next_run_at = $2, last_run_at = now() WHERE id = $1 AND next_run_at = $3")
            .bind(id)
            .bind(next)
            .bind(when)
            .execute(&state.db)
            .await?
            .rows_affected()
            == 1;
        if !claimed {
            continue;
        }
        let Ok((_, t)) = crate::templates::get(&state.db, r.template_id).await else { continue };
        // the card is made "by" whoever set up the schedule (or a board owner if they're gone)
        let actor: Option<(Uuid,)> = match created_by {
            Some(c) => Some((c,)),
            None => sqlx::query_as("SELECT m.user_id FROM board_members m JOIN board_roles ro ON ro.id = m.role_id WHERE m.board_id = $1 AND ro.is_owner LIMIT 1")
                .bind(board_id)
                .fetch_optional(&state.db)
                .await?,
        };
        let Some((actor,)) = actor else { continue };
        // the schedule's own times, read in its time zone; a missing time is the whole day
        let tz = zone(&r);
        let today = Utc::now().with_timezone(&tz).date_naive();
        let at = |days: Option<i32>, time: Option<NaiveTime>, end_of_day: bool| -> Option<DateTime<Utc>> {
            let day = today + Duration::days(days? as i64);
            let wall = match time {
                Some(t) => day.and_time(t),
                None if end_of_day => day.and_hms_milli_opt(23, 59, 59, 999)?,
                None => day.and_hms_opt(0, 0, 0)?,
            };
            // a time that doesn't exist (clocks going forward) is read an hour later
            let local = tz.from_local_datetime(&wall).earliest().or_else(|| tz.from_local_datetime(&(wall + Duration::hours(1))).earliest())?;
            Some(local.with_timezone(&Utc))
        };
        let (start_at, due_at) = (at(r.start_days, r.start_time, false), at(r.due_days, r.due_time, true));
        let th: bool = sqlx::query_scalar("SELECT locale = 'th' FROM users WHERE id = $1").bind(actor).fetch_one(&state.db).await.unwrap_or(false);
        // the number moves on in the same transaction as the card, so a card that can't be made doesn't use one up
        let made: AppResult<(Uuid, Vec<Uuid>)> = async {
            let mut tx = state.db.begin().await?;
            let number: i32 = sqlx::query_scalar("UPDATE card_recurrences SET next_number = next_number + 1 WHERE id = $1 RETURNING next_number - 1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
            let ctx = crate::patterns::Ctx { date: today, number, th };
            let (title, description) = (crate::patterns::render(&t.title, &ctx), crate::patterns::render(&t.description, &ctx));
            let made = crate::cards::insert_card_in(&mut tx, board_id, r.list_id, actor, &title, &description, start_at, due_at, Some(&t), false, &r.assignee_ids, json!({ "recurring": true })).await?;
            sqlx::query("UPDATE card_recurrences SET last_card_id = $2 WHERE id = $1").bind(id).bind(made.0).execute(&mut *tx).await?;
            tx.commit().await?;
            Ok(made)
        }
        .await;
        match made {
            Ok((card_id, assigned)) => {
                state.hub.notify(board_id, "card", Some(card_id), actor);
                let others: Vec<Uuid> = assigned.into_iter().filter(|a| *a != actor).collect();
                crate::notify::send(state, &others, "assigned", board_id, Some(card_id), Some(actor), json!({})).await;
                tracing::info!(recurrence = %id, card = %card_id, "recurring card created");
            }
            Err(e) => tracing::warn!(recurrence = %id, error = %e, "recurring card could not be created"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn rule(freq: &str, every: i32, weekdays: Vec<i16>, month_day: Option<i16>, anchor: (i32, u32, u32)) -> Recurrence {
        Recurrence {
            id: Uuid::nil(),
            template_id: Uuid::nil(),
            list_id: Uuid::nil(),
            freq: freq.into(),
            every,
            weekdays,
            month_day,
            at_time: NaiveTime::from_hms_opt(9, 0, 0).unwrap(),
            anchor: NaiveDate::from_ymd_opt(anchor.0, anchor.1, anchor.2).unwrap(),
            assignee_ids: vec![],
            enabled: true,
            next_run_at: None,
            last_run_at: None,
            start_days: None,
            start_time: None,
            due_days: None,
            due_time: None,
            next_number: 1,
            time_zone: None,
        }
    }
    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    #[test]
    fn schedules() {
        // every 2 days from Nov 1
        let r = rule("daily", 2, vec![], None, (2026, 11, 1));
        assert!(matches(&r, d(2026, 11, 3)) && !matches(&r, d(2026, 11, 4)) && !matches(&r, d(2026, 10, 30)));
        // Mon + Fri every other week (anchor Wed Nov 4 2026 → week of Mon Nov 2)
        let r = rule("weekly", 2, vec![1, 5], None, (2026, 11, 4));
        assert!(matches(&r, d(2026, 11, 6)) && !matches(&r, d(2026, 11, 9)) && matches(&r, d(2026, 11, 16)) && !matches(&r, d(2026, 11, 2)));
        // the 31st → last day of shorter months
        let r = rule("monthly", 1, vec![], Some(31), (2026, 1, 1));
        assert!(matches(&r, d(2026, 2, 28)) && matches(&r, d(2026, 4, 30)) && matches(&r, d(2026, 5, 31)) && !matches(&r, d(2026, 5, 30)));
        // quarterly on the 1st
        let r = rule("monthly", 3, vec![], Some(1), (2026, 1, 15));
        assert!(matches(&r, d(2026, 4, 1)) && !matches(&r, d(2026, 2, 1)) && matches(&r, d(2026, 7, 1)));
        // next_after is strictly later and lands on 09:00 in the rule's zone (the server's when it has none)
        let r = rule("daily", 1, vec![], None, (2026, 1, 1));
        let tz = crate::tz::server();
        let now = tz.with_ymd_and_hms(2026, 3, 10, 9, 0, 0).unwrap().with_timezone(&Utc);
        let n = next_after(&r, now).unwrap().with_timezone(&tz);
        assert_eq!((n.day(), n.hour()), (11, 9));
    }

    #[test]
    fn runs_in_the_rules_own_zone() {
        // 09:00 in Bangkok (UTC+7) is 02:00 UTC; after 01:00 UTC on 10 March the next firing is that morning
        let mut r = rule("daily", 1, vec![], None, (2026, 1, 1));
        r.time_zone = Some("Asia/Bangkok".into());
        let after = Utc.with_ymd_and_hms(2026, 3, 10, 1, 0, 0).unwrap();
        assert_eq!(next_after(&r, after).unwrap(), Utc.with_ymd_and_hms(2026, 3, 10, 2, 0, 0).unwrap());
        // in New York (UTC-5 in winter, -4 from 8 March 2026) 09:00 is 13:00 UTC
        r.time_zone = Some("America/New_York".into());
        assert_eq!(next_after(&r, after).unwrap(), Utc.with_ymd_and_hms(2026, 3, 10, 13, 0, 0).unwrap());
    }
}
