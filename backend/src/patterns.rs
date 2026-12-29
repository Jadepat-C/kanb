//! Patterns in the title and description of recurring cards: `{dd/mm/yyyy}` becomes the date the card is made and
//! `{#}` a number that counts up with every card the schedule makes (`{###}` pads it to three digits: 001, 002 …).
//! Anything else in braces is left exactly as written.
//!
//! Date letters (any case): `d` day, `dd` day with two digits, `ddd` / `dddd` short / full weekday name, `m` month,
//! `mm` month with two digits, `mmm` / `mmmm` short / full month name, `yy` / `yyyy` year, `bbbb` Buddhist-era year.
//! Between them: space, `/`, `-`, `.`, `,`. Names are in the language of the person who set the schedule up.

use chrono::{Datelike, NaiveDate};

pub struct Ctx {
    pub date: NaiveDate,
    pub number: i32,
    pub th: bool,
}

const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_TH: [&str; 12] = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const MONTHS_TH_SHORT: [&str; 12] = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const DAYS: [&str; 7] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAYS_TH: [&str; 7] = ["จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์", "อาทิตย์"];
const DAYS_TH_SHORT: [&str; 7] = ["จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส.", "อา."];

/// One run of the same letter → its text; None if it isn't a known token.
fn token(run: &str, c: &Ctx) -> Option<String> {
    let d = c.date;
    let (mi, wi) = (d.month0() as usize, d.weekday().num_days_from_monday() as usize);
    Some(match run {
        "d" => d.day().to_string(),
        "dd" => format!("{:02}", d.day()),
        "ddd" => if c.th { DAYS_TH_SHORT[wi].into() } else { DAYS[wi][..3].into() },
        "dddd" => if c.th { DAYS_TH[wi].into() } else { DAYS[wi].into() },
        "m" => d.month().to_string(),
        "mm" => format!("{:02}", d.month()),
        "mmm" => if c.th { MONTHS_TH_SHORT[mi].into() } else { MONTHS[mi][..3].into() },
        "mmmm" => if c.th { MONTHS_TH[mi].into() } else { MONTHS[mi].into() },
        "yy" => format!("{:02}", d.year().rem_euclid(100)),
        "yyyy" => d.year().to_string(),
        "bbbb" => (d.year() + 543).to_string(),
        _ => return None,
    })
}

/// What a `{…}` holds → its text, or None when it is not a pattern.
fn expand(inner: &str, c: &Ctx) -> Option<String> {
    if !inner.is_empty() && inner.len() <= 9 && inner.chars().all(|ch| ch == '#') {
        return Some(format!("{:0width$}", c.number, width = inner.len()));
    }
    let lower = inner.to_lowercase();
    let mut out = String::new();
    let mut any = false;
    let mut chars = lower.chars().peekable();
    while let Some(ch) = chars.next() {
        if matches!(ch, ' ' | '/' | '-' | '.' | ',') {
            out.push(ch);
        } else if matches!(ch, 'd' | 'm' | 'y' | 'b') {
            let mut run = String::from(ch);
            while chars.peek() == Some(&ch) {
                run.push(chars.next()?);
            }
            out.push_str(&token(&run, c)?);
            any = true;
        } else {
            return None;
        }
    }
    any.then_some(out)
}

/// `text` with every pattern replaced.
pub fn render(text: &str, c: &Ctx) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        // the nearest closing brace, with no other opening brace in between
        match after.find(['{', '}']) {
            Some(i) if after.as_bytes()[i] == b'}' => match expand(&after[..i], c) {
                Some(s) => {
                    out.push_str(&s);
                    rest = &after[i + 1..];
                }
                None => {
                    out.push('{');
                    rest = after;
                }
            },
            _ => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(th: bool, n: i32) -> Ctx {
        Ctx { date: NaiveDate::from_ymd_opt(2026, 12, 29).unwrap(), number: n, th }
    }

    #[test]
    fn dates() {
        let c = ctx(false, 1);
        assert_eq!(render("Report {dd/mm/yyyy}", &c), "Report 29/12/2026");
        assert_eq!(render("{DD-MM-YY}", &c), "29-12-26");
        assert_eq!(render("{d/m/yyyy}", &ctx(false, 1)), "29/12/2026");
        assert_eq!(render("{dddd}, {d} {mmmm} {yyyy}", &c), "Tuesday, 29 December 2026");
        assert_eq!(render("{ddd} {mmm}", &c), "Tue Dec");
        assert_eq!(render("{bbbb}", &c), "2569");
        let th = ctx(true, 1);
        assert_eq!(render("{dddd} {d} {mmmm} {bbbb}", &th), "อังคาร 29 ธันวาคม 2569");
        assert_eq!(render("{ddd} {mmm}", &th), "อ. ธ.ค.");
        let jan = Ctx { date: NaiveDate::from_ymd_opt(2027, 1, 5).unwrap(), number: 1, th: false };
        assert_eq!(render("{dd/mm/yyyy} {d}/{m}", &jan), "05/01/2027 5/1");
    }

    #[test]
    fn numbers() {
        assert_eq!(render("Issue #{#}", &ctx(false, 7)), "Issue #7");
        assert_eq!(render("{###}", &ctx(false, 7)), "007");
        assert_eq!(render("{##}", &ctx(false, 1234)), "1234");
        assert_eq!(render("{#} and {#}", &ctx(false, 3)), "3 and 3");
    }

    #[test]
    fn everything_else_is_left_alone() {
        let c = ctx(false, 1);
        for s in ["{todo}", "{yyy}", "{dd/xx}", "{}", "{ }", "{dd/mm", "no braces", "}{", "{{", "{#a}", "{##########}", "a { b } c"] {
            assert_eq!(render(s, &c), s, "{s}");
        }
        assert_eq!(render("{{dd}}", &c), "{29}");
        assert_eq!(render("{todo} {dd}", &c), "{todo} 29");
        assert_eq!(render("ผู้ใช้ {dd}", &c), "ผู้ใช้ 29");
    }
}
