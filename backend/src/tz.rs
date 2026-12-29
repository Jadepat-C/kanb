//! Time zones. Everyone has their own (`users.time_zone`, an IANA name such as Asia/Bangkok that the app fills in from
//! the browser); when someone has none, or the name is unknown, the server's own (the TZ setting) applies, and UTC
//! when that isn't set either. Used wherever the server writes a time for a person: notification texts, the calendar
//! feed, exports, imports and recurring cards.

use chrono::{DateTime, Timelike, Utc};
use chrono_tz::Tz;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

/// An IANA zone name → zone (None if it isn't one).
pub fn parse(name: &str) -> Option<Tz> {
    name.trim().parse().ok()
}

/// The server's own zone: TZ, else the machine's, else UTC.
pub fn server() -> Tz {
    std::env::var("TZ")
        .ok()
        .and_then(|t| parse(t.trim_start_matches(':')))
        .or_else(|| iana_time_zone::get_timezone().ok().and_then(|n| parse(&n)))
        .unwrap_or(Tz::UTC)
}

/// A stored zone name, or the server's.
pub fn of(name: Option<&str>) -> Tz {
    name.and_then(parse).unwrap_or_else(server)
}

/// This person's zone.
pub async fn of_user(db: &PgPool, user_id: Uuid) -> Tz {
    let name: Option<Option<String>> = sqlx::query_scalar("SELECT time_zone FROM users WHERE id = $1").bind(user_id).fetch_optional(db).await.ok().flatten();
    of(name.flatten().as_deref())
}

/// What a person typed as their zone: "" clears it, otherwise it has to be a real IANA name.
pub fn clean(name: &str) -> AppResult<Option<String>> {
    let n = name.trim();
    if n.is_empty() {
        return Ok(None);
    }
    parse(n).map(|z| Some(z.name().to_string())).ok_or(AppError::BadRequest("invalid_time_zone"))
}

/// A start with no time of day set: the very beginning of its day.
pub fn is_day_start(d: DateTime<Utc>, tz: Tz) -> bool {
    let l = d.with_timezone(&tz);
    l.hour() == 0 && l.minute() == 0 && l.second() == 0 && l.nanosecond() == 0
}

/// A due date with no time of day set: the very end of its day (23:59:59.999).
pub fn is_day_end(d: DateTime<Utc>, tz: Tz) -> bool {
    let l = d.with_timezone(&tz);
    l.hour() == 23 && l.minute() == 59 && l.second() == 59 && l.nanosecond() / 1_000_000 == 999
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn zones() {
        assert!(parse("Asia/Bangkok").is_some() && parse("Nowhere/City").is_none());
        assert_eq!(clean("  ").unwrap(), None);
        assert_eq!(clean("Asia/Bangkok").unwrap().as_deref(), Some("Asia/Bangkok"));
        assert!(clean("Mars/Base").is_err());
    }

    #[test]
    fn whole_day_is_relative_to_the_zone() {
        let bkk = parse("Asia/Bangkok").unwrap();
        // 29 Dec 23:59:59.999 in Bangkok is 16:59:59.999 UTC
        let end = Utc.with_ymd_and_hms(2026, 12, 29, 16, 59, 59).unwrap() + chrono::Duration::milliseconds(999);
        assert!(is_day_end(end, bkk) && !is_day_end(end, Tz::UTC));
        let start = Utc.with_ymd_and_hms(2026, 12, 28, 17, 0, 0).unwrap();
        assert!(is_day_start(start, bkk) && !is_day_start(start, Tz::UTC));
        assert!(!is_day_end(end - chrono::Duration::milliseconds(1), bkk));
    }
}
