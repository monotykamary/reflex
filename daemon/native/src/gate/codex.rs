use super::*;
use gdp_wired_macros::gdp_fun;

gdp_fun! {
    pub fn CodexMenu{
       inputs { focused: Bool, once: Bool, cancel: Bool, complete: Bool, draft: Bool, run: Bool, edit: Bool }
       returns { actionable: bool = focused && once && cancel && complete && !draft && (run || edit) }
       law single("never choose a persistent grant"){out.actionable => (focused && once && cancel)}
       law draft("drafts and partial previews need review"){ (draft || !complete) => !out.actionable }
       law concrete("only explicit execution and edit menus qualify"){out.actionable => (run || edit)}
    }
}
pub(super) struct Menu {
    pub command: String,
    pub reason: String,
    pub reject: String,
    pub edit: bool,
    pub complete: bool,
    pub actionable: bool,
}
pub(super) fn parse(screen: &str, pane: &str) -> Option<Menu> {
    let rows: Vec<_> = screen
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    let q = rows.iter().rposition(|line| {
        matches!(
            line.trim(),
            "Would you like to run the following command?"
                | "Would you like to make the following edits?"
        )
    })?;
    let edit = rows[q].trim().contains("edits");
    let start = rows.iter().rposition(|l| {
        l.trim()
            .trim_start_matches(['›', '❯', '>'])
            .trim()
            .starts_with("1. Yes")
    })?;
    if start <= q {
        return None;
    }
    let preview = &rows[q + 1..start];
    let mut reason = String::new();
    let mut complete = !preview.is_empty()
        && !preview.iter().any(|l| {
            l.contains("...")
                || l.contains('…')
                || l.contains(" more lines")
                || l.trim().chars().any(char::is_control)
        });
    let command = if edit {
        complete &= preview.iter().any(|line| {
            line.trim_start().starts_with(['+', '-'])
                || line.contains(" + ")
                || line.contains(" - ")
        });
        format!("edit\n{}", preview.join("\n"))
    } else {
        let (cmd, preamble) = preview.split_last()?;
        if let [r] = preamble {
            reason = r.trim().strip_prefix("Reason:")?.trim().to_owned()
        } else if !preamble.is_empty() {
            complete = false
        }
        cmd.trim().strip_prefix("$ ")?.trim().to_string()
    };
    complete &= !command.is_empty();
    let opts = menu_options(screen, pane);
    let once = opts
        .first()
        .is_some_and(|o| s(o, "label") == "Yes, proceed (y)");
    let focused = matches!(
        rows[start].trim(),
        "› 1. Yes, proceed (y)" | "❯ 1. Yes, proceed (y)"
    );
    let last = opts.last();
    let cancel = last.is_some_and(|o| {
        matches!(
            s(o, "label"),
            "No, and tell Codex what to do differently (esc)" | "No, cancel" | "No, cancel (esc)"
        )
    });
    let reject = last.map(|o| s(o, "key").to_string()).unwrap_or_default();
    let draft = screen.lines().rev().take(12).any(|l| {
        l.contains("ctrl+enter to send now")
            || l.to_ascii_lowercase()
                .contains("send or clear your message")
    });
    let actionable = CodexMenu::run(&CodexMenuInput {
        focused,
        once,
        cancel,
        complete,
        draft,
        run: !edit,
        edit,
    })
    .actionable;
    Some(Menu {
        command,
        reason,
        reject,
        edit,
        complete,
        actionable,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proofs() {
        let proof = gdp_wired::prove_decision(&CodexMenu::machine(), &CodexMenu::laws());
        assert!(proof.proven && proof.checked)
    }
    #[test]
    fn one_time_only() {
        let screen="Would you like to run the following command?\nReason: verify status\n$ git status\n› 1. Yes, proceed (y)\n  2. Yes, and don't ask again for commands that start with git (p)\n  3. No, and tell Codex what to do differently (esc)";
        let p = parse(screen, "p1").unwrap();
        assert!(p.actionable);
        assert_eq!(p.command, "git status");
        assert_eq!(p.reject, "3");
        for other in [
            screen.replace("git status", "git ..."),
            screen.replace("proceed (y)", "always"),
            format!("{screen}\n› draft"),
            screen.replace("git status", "git status\n  && echo later"),
        ] {
            assert!(!parse(&other, "p1").is_some_and(|x| x.actionable))
        }
    }
}
