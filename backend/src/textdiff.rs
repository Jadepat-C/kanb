//! A short line-by-line comparison of two texts, for the card history ("what changed in the description").
//! Only the changed lines are kept (no context), capped so a rewritten page can't bloat the history. Images and files
//! inside the text are shown by name (`[image: logo.png]`); nothing but the names is stored, never a copy of the file.

use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

const MAX_LINES: usize = 3000; // either side: longer texts get no comparison
const MAX_OPS: usize = 200; // changed lines kept
const MAX_LINE: usize = 500; // characters kept per line
const MAX_CELLS: usize = 1_000_000; // size of the comparison table

#[derive(PartialEq, Clone, Copy)]
enum Op {
    Add,
    Del,
}

/// The changed lines to turn `old` into `new`, in reading order (None if either text is too long to compare).
fn changes<'a>(old: &'a str, new: &'a str) -> Option<Vec<(Op, &'a str)>> {
    let (a, b): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    if a.len() > MAX_LINES || b.len() > MAX_LINES {
        return None;
    }
    let pre = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let suf = a[pre..].iter().rev().zip(b[pre..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[pre..a.len() - suf], &b[pre..b.len() - suf]);
    let mut out = Vec::new();
    if a.len().saturating_mul(b.len()) > MAX_CELLS {
        // too much changed to line up: everything in the middle is replaced
        out.extend(a.iter().map(|l| (Op::Del, *l)));
        out.extend(b.iter().map(|l| (Op::Add, *l)));
        return Some(out);
    }
    // longest common subsequence of the middle
    let w = b.len() + 1;
    let mut t = vec![0u32; (a.len() + 1) * w];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            t[i * w + j] = if a[i] == b[j] { t[(i + 1) * w + j + 1] + 1 } else { t[(i + 1) * w + j].max(t[i * w + j + 1]) };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && a[i] == b[j] {
            (i, j) = (i + 1, j + 1);
        } else if i < a.len() && (j == b.len() || t[(i + 1) * w + j] >= t[i * w + j + 1]) {
            // removals first, so a changed line reads as "old, then new"
            out.push((Op::Del, a[i]));
            i += 1;
        } else {
            out.push((Op::Add, b[j]));
            j += 1;
        }
    }
    Some(out)
}

/// `![alt](/api/files/<id>)` and `[name](/api/files/<id>)` → `[image: name]` / `[file: name]`, by the stored file name.
/// Only files of this board are named: an id from somewhere else never reveals what the file is called.
async fn name_files(db: &mut PgConnection, board_id: Uuid, line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(p) = rest.find("](/api/files/") {
        // the bracket that opens the link text, and whether an exclamation mark sits before it
        let Some(open) = rest[..p].rfind('[') else { break };
        let image = rest[..open].ends_with('!');
        let start = if image { open - 1 } else { open };
        let after = &rest[p + "](/api/files/".len()..];
        let Some(end) = after.find(')') else { break };
        let id: Option<Uuid> = after[..end].split(['?', '#', ' ']).next().and_then(|s| s.parse().ok());
        let alt = &rest[open + 1..p];
        let name: Option<String> = match id {
            Some(id) => sqlx::query_scalar("SELECT filename FROM attachments WHERE id = $1 AND board_id = $2").bind(id).bind(board_id).fetch_optional(&mut *db).await.ok().flatten(),
            None => None,
        };
        let name = name.filter(|n| !n.is_empty()).unwrap_or_else(|| if alt.is_empty() { "?".into() } else { alt.to_string() });
        out.push_str(&rest[..start]);
        out.push_str(&format!("[{}: {}]", if image { "image" } else { "file" }, name));
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn cut(s: &str) -> String {
    if s.chars().count() > MAX_LINE { format!("{}…", s.chars().take(MAX_LINE).collect::<String>()) } else { s.to_string() }
}

/// What the history keeps for an edit: `{"diff": [{"k": "+"|"-", "s": line}, …], "more": n}`; `{}` when the texts are
/// too long to compare. `more` counts the changed lines left out.
pub async fn describe(db: &mut PgConnection, board_id: Uuid, old: &str, new: &str) -> Value {
    let Some(ops) = changes(old, new) else { return json!({}) };
    let more = ops.len().saturating_sub(MAX_OPS);
    let mut diff = Vec::new();
    for (op, line) in ops.into_iter().take(MAX_OPS) {
        diff.push(json!({ "k": if op == Op::Add { "+" } else { "-" }, "s": cut(&name_files(&mut *db, board_id, line).await) }));
    }
    let mut v = json!({ "diff": diff });
    if more > 0 {
        v["more"] = json!(more);
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    fn show(old: &str, new: &str) -> Vec<String> {
        changes(old, new).unwrap().into_iter().map(|(o, l)| format!("{}{l}", if o == Op::Add { '+' } else { '-' })).collect()
    }

    #[test]
    fn lines() {
        assert!(show("a\nb", "a\nb").is_empty());
        assert_eq!(show("a\nb\nc", "a\nB\nc"), ["-b", "+B"]);
        assert_eq!(show("a\nc", "a\nb\nc"), ["+b"]);
        assert_eq!(show("a\nb\nc", "a\nc"), ["-b"]);
        assert_eq!(show("", "x\ny"), ["+x", "+y"]);
        assert_eq!(show("x\ny", ""), ["-x", "-y"]);
        // a moved line is one removal and one addition
        assert_eq!(show("a\nb\nc\nd", "b\nc\nd\na"), ["-a", "+a"]);
        assert_eq!(show("one\ntwo\nthree\nfour", "one\n2\nthree\n4"), ["-two", "+2", "-four", "+4"]);
    }

    #[test]
    fn limits() {
        let long: String = (0..MAX_LINES + 1).map(|i| format!("{i}\n")).collect();
        assert!(changes(&long, "x").is_none());
        // a big rewrite still gives an answer
        let a: String = (0..900).map(|i| format!("a{i}\n")).collect();
        let b: String = (0..900).map(|i| format!("b{i}\n")).collect();
        assert_eq!(changes(&a, &b).unwrap().len(), 1800);
    }
}
