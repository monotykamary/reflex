// Agy's visual diff may contain both wrapped lines and omitted regions.
// Preserve the original gutter when deciding if the full edit is visible.
use super::*;
use reflex_policies::{Diff, DiffInput};
use regex::Regex;
use std::sync::LazyLock;

pub(super) struct Menu {
    pub command: String,
    pub edit: bool,
    pub create: Option<String>,
    pub clipped: bool,
}
pub(super) fn parse(screen: &str, pane: &str) -> Option<Menu> {
    let lines: Vec<_> = screen.lines().filter(|l| !l.trim().is_empty()).collect();
    let idx = lines
        .iter()
        .rposition(|l| l.trim().starts_with("> 1. Yes,"))?;
    let head = lines.get(idx.checked_sub(1)?)?.trim();
    let options = menu_options(screen, pane);
    if options.len() < 2 {
        return None;
    }
    let first = s(&options[0], "label");
    let last = s(options.last()?, "label");
    let before = &lines[..idx - 1];
    let mut target = None;
    let (command, edit, clipped) = match (head, first, last) {
        ("Run this command?", "Yes, run command", "No, cancel") => {
            if !options[1..options.len() - 1]
                .iter()
                .all(|o| s(o, "label").starts_with("Yes, and always allow"))
            {
                return None;
            }
            let start = before
                .iter()
                .rposition(|l| l.trim() == "Requesting permission for:")?;
            let [cmd] = &before[start + 1..] else {
                return None;
            };
            (
                cmd.trim().to_string(),
                false,
                cmd.contains('…')
                    || cmd.contains("...")
                    || cmd.trim().chars().any(char::is_control),
            )
        }
        ("Accept this file edit?", "Yes, accept this change", "No, reject this change")
        | ("Allow creation of this file?", "Yes, allow creation", "No, deny creation")
            if options.len() == 2 =>
        {
            let create = head.starts_with("Allow");
            let start = before.iter().rposition(|l| {
                l.trim()
                    == if create {
                        "Create file"
                    } else {
                        "Pending edit"
                    }
            })?;
            let (body, complete, new_path) = diff(&before[start + 1..], create)?;
            target = new_path;
            (body, true, !complete)
        }
        _ => return None,
    };
    Some(Menu {
        command,
        edit,
        clipped,
        create: target,
    })
}

fn diff(lines: &[&str], create: bool) -> Option<(String, bool, Option<String>)> {
    static HEADER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(/.*?)\s+(?:\+(\d+))?\s*(?:-(\d+))?$").unwrap());
    static ROW: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(\s*\d+\s+)([+-])?(?:\s|$)").unwrap());
    let mut rows = lines.iter().copied().filter(|l| {
        !l.trim().chars().all(|c| c == '─')
            && !l.trim().to_ascii_lowercase().starts_with("shift+tab ")
    });
    let head = rows.next()?.trim();
    let header = HEADER.captures(head)?;
    let count = |idx| {
        header
            .get(idx)
            .and_then(|c| c.as_str().parse::<usize>().ok())
            .unwrap_or_default()
    };
    let (mut added, mut removed, mut gutter) = (0, 0, 0);
    let (mut wrapped, mut aligned, mut omitted) = (false, true, false);
    let mut body = format!("{} {}", if create { "create" } else { "edit" }, &header[1]);
    for row in rows {
        let text = row.trim();
        omitted |= text.ends_with("...") || text.ends_with('…') || text.contains(" more line");
        if gutter > 0 && row.len() - row.trim_start().len() >= gutter {
            wrapped = true;
            body.push(' ');
        } else if let Some(c) = ROW.captures(row) {
            gutter = c[1].len() + if c.get(2).is_some() { 2 } else { 0 };
            match c.get(2).map(|c| c.as_str()) {
                Some("+") => added += 1,
                Some("-") => removed += 1,
                _ => (),
            }
            body.push('\n');
        } else {
            wrapped = true;
            aligned = false;
            body.push('\n')
        }
        body.push_str(text)
    }
    let complete = Diff::run(&DiffInput {
        header: !head.contains("...") && !head.contains('…'),
        changed: added + removed > 0,
        counts: added == count(2) && removed == count(3) && (!create || removed == 0),
        wrapped,
        aligned,
        omitted,
    })
    .complete;
    let path = &header[1];
    let new_path = (create
        && added > 0
        && removed == 0
        && count(3) == 0
        && path.rsplit_once('.').is_some_and(|(_, ext)| {
            !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphanumeric())
        }))
    .then(|| path.to_owned());
    Some((body, complete, new_path))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diff_counts_and_gutters() {
        let screen="Pending edit\n──────────\n/work/main.ts +1\n1 + const version = 2\nAccept this file edit?\n> 1. Yes, accept this change\n  2. No, reject this change\n↑/↓ Navigate · f full diff\nesc to cancel";
        let m = parse(screen, "p1").unwrap();
        assert!(m.edit && !m.clipped);
        assert!(parse(&screen.replace("+1", "+2"), "p1").unwrap().clipped);
        assert!(
            parse(&screen.replace(" = 2", " = 2\nunattributed"), "p1")
                .unwrap()
                .clipped
        );
        assert!(
            !parse(&screen.replace(" = 2", " = 2\n    continuation"), "p1")
                .unwrap()
                .clipped
        );
    }
}
