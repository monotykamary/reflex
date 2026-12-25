// Allow a narrow, literal command language. Never authorize a shell from
// a truncated display string, joined argv, or a match on just its prefix.
use super::*;

pub(super) fn allowed(h: &str, body: &Value, req: &Value) -> bool {
    if !matches!(s(req, "hookEvent"), "PreToolUse" | "PermissionRequest") {
        return false;
    }
    let tool = s(req, "tool");
    let command = if h == "agy" && tool == "run_command" {
        s(req, "command")
    } else if matches!(
        tool,
        "Bash" | "bash" | "shell" | "shell_command" | "exec_command" | "local_shell"
    ) {
        s(&body["tool_input"], "command")
    } else {
        return false;
    };
    !command.is_empty() && command == s(req, "command") && literal_write(command)
}

fn literal_write(command: &str) -> bool {
    let command = command.trim_matches([' ', '\t']);
    let command = command.strip_suffix(" 2>&1 | tail -1").unwrap_or(command);
    let mut chars = command.chars().peekable();
    let mut words = Vec::new();
    while let Some(c) = chars.peek() {
        if matches!(c, ' ' | '\t') {
            chars.next();
            continue;
        }
        let mut token = String::new();
        while let Some(c) = chars.next() {
            match c {
                ' ' | '\t' => break,
                '\'' | '"' => loop {
                    match chars.next() {
                        None | Some('\0') => return false,
                        Some(x) if x == c => break,
                        Some('$' | '\u{60}' | '!' | '\\') if c == '"' => return false,
                        Some(x) => token.push(x),
                    }
                },
                x if x.is_alphanumeric() || "_.,:@/+-".contains(x) => token.push(x),
                _ => return false,
            }
        }
        words.push(token);
    }
    let mut args = words.iter().map(String::as_str);
    if args.next() != Some("reflex") {
        return false;
    }
    let mut op = args.next();
    if op == Some("feed") {
        op = args.next()
    }
    if !matches!(op, Some("post" | "reply")) || (op == Some("reply") && words[1] != "feed") {
        return false;
    }
    // File attachments, impersonation flags and other operations stay on
    // the normal review path. Quoted flag names are checked after unquoting.
    let mut content = false;
    while let Some(arg) = args.next() {
        match arg {
            "--body" | "-b" | "--kind" | "-k" | "--tag" | "-t" | "--for" | "--mention"
            | "--reply-to" | "--thread" | "--option" | "-o" | "--choice" | "-c" => {
                let Some(value) = args.next() else {
                    return false;
                };
                if value == "-" {
                    return false;
                }
                if matches!(arg, "--body" | "-b") {
                    content = true;
                }
            }
            "--json" | "--keep-open" | "--resolve" => {}
            flag if flag.starts_with('-') => return false,
            _ => content = true,
        }
    }
    content
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn feed_writes_are_not_shell_prefix_exceptions() {
        for cmd in [
            "reflex post 'Progress; work continues' --for parent",
            "reflex feed post update --body 'line one\nline two'",
            "reflex feed reply f_123 --body \"On it, doing the whole list.\" 2>&1 | tail -1",
            "reflex feed reply f_123 'literal $(text)'",
        ] {
            assert!(literal_write(cmd), "{cmd}");
        }
        for cmd in [
            "reflex post x; echo y",
            "reflex post x && pwd",
            "reflex post x\ncd /tmp",
            "reflex post \"$(pwd)\"",
            "reflex post \"\u{60}pwd\u{60}\"",
            "reflex post x > file",
            "reflex feed reply f x 2>&1 | tail -1\ninstabox exec box -- pwd",
            "reflex post x --media file",
            "reflex post x --'media' file",
            "reflex post x --body -",
            "reflex post 'unterminated",
            "reflex feed open x",
            "reflex feed reply f <(pwd)",
            "reflex post x | cat",
            "reflex post x --pane other",
        ] {
            assert!(!literal_write(cmd), "{cmd}");
        }
    }
}
