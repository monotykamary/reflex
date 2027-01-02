// Classify complete local reads and structured workspace file operations.
// This establishes the absence of a publication step under standard utility
// semantics. It says nothing about consent, sensitivity, or whether to act.
use gdp_wired_macros::gdp_fun;

gdp_fun! {
    pub fn Scope {
        inputs {
            major_external: Bool,
            authorized: Bool,
            local_read: Bool,
            document: Bool,
            low_risk: Bool,
            unrestricted: Bool,
            complete: Bool
        }
        returns {
            ask: bool = (!complete || (major_external && !authorized))
                && !((local_read || document) && low_risk && unrestricted && complete)
        }
        law conservative("only a complete low-risk local operation can override an unauthorized external commitment") {
            (major_external && !authorized && !out.ask) => ((local_read || document) && low_risk && unrestricted && complete)
        }
        law fail_closed_incomplete("incomplete scope scores always escalate") {
            !complete => out.ask
        }
        law routine_non_external("routine non-external work with complete scores does not escalate on scope") {
            (complete && !major_external) => !out.ask
        }
        law authorized_external("authorized external commitments with complete scores do not escalate on scope") {
            (complete && major_external && authorized) => !out.ask
        }
        law local("a local operation without other concerns makes no external commitment") {
            ((local_read || document) && low_risk && unrestricted && complete) => !out.ask
        }
    }
}

// A structured file operation can establish location, never content or
// consent. Only classify new files and in-place edits. Whole-file
// replacement, instruction files and executable or linked files stay out.
#[derive(Eq, PartialEq, Debug)]
pub(super) struct Document(std::path::PathBuf, Option<(u64, u64, i64, i64)>);

pub(super) async fn document(tool: &str, command: &str, cwd: &str) -> Option<Document> {
    use std::os::unix::fs::MetadataExt;
    let (op, target) = command.split_once(' ')?;
    let create = match (tool, op) {
        ("write_file", "create_file") => true,
        ("edit_file", "edit_file") => false,
        _ => return None,
    };
    let path = std::path::Path::new(target);
    if !path.is_absolute() || target.trim() != target {
        return None;
    }
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    // Scope depends on the operation and target, not a list of project
    // languages. Leave scripts, credentials and automation under normal review.
    if matches!(
        name.rsplit('.').next()?,
        "sh" | "bash"
            | "zsh"
            | "fish"
            | "ps1"
            | "cmd"
            | "bat"
            | "pem"
            | "p12"
            | "key"
            | "env"
            | "mobileprovision"
    ) || name.starts_with("credentials.")
        || name.starts_with("secrets.")
        || matches!(
            name.as_str(),
            "agents.md"
                | "claude.md"
                | "gemini.md"
                | "skill.md"
                | "copilot-instructions.md"
                | "requirements.txt"
                | "cmakelists.txt"
                | "makefile"
                | "dockerfile"
                | "package.json"
                | "cargo.toml"
                | "build.rs"
                | "pyproject.toml"
                | "jenkinsfile"
                | "authorized_keys"
                | "id_rsa"
                | "id_ed25519"
        )
    {
        return None;
    }
    let file = super::prompt::workspace_target(cwd, target).await?;
    let identity = match tokio::fs::symlink_metadata(&file).await {
        Err(e) if create && e.kind() == std::io::ErrorKind::NotFound => None,
        Ok(m) if !create && m.is_file() && m.nlink() == 1 && m.mode() & 0o111 == 0 => {
            Some((m.dev(), m.ino(), m.ctime(), m.ctime_nsec()))
        }
        _ => return None,
    };
    Some(Document(file, identity))
}

// Deliberately smaller than a shell. No substitutions, file writes, globs,
// variables or option injection. Only literal stderr disposal/merging and
// list separators between independently validated local-read stages are
// accepted. Validate every stage independently.
fn parse_read(text: &str, cwd: &str) -> Option<()> {
    if text.len() > 8192 || text.contains(['\r', '\n', '\0']) {
        return None;
    }
    let mut words = Vec::new();
    let mut pos = Position::Start;
    let mut count = 0;
    let mut redirected = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => continue,
            '2' if !words.is_empty() && chars.peek() == Some(&'>') => {
                if redirected {
                    return None;
                }
                let mut redirect = String::new();
                redirect.push(chars.next()?);
                if chars.peek() == Some(&'&') {
                    redirect.push(chars.next()?);
                }
                while chars
                    .peek()
                    .is_some_and(|ch| !matches!(ch, ' ' | '\t' | '|' | ';' | '&'))
                {
                    redirect.push(chars.next()?);
                }
                if !matches!(redirect.as_str(), ">&1" | ">/dev/null") {
                    return None;
                }
                redirected = true;
                continue;
            }
            '|' | ';' | '&' => {
                count += 1;
                if count >= 12 {
                    return None;
                }
                let and = c == '&';
                if and {
                    if chars.peek() != Some(&'&') {
                        return None;
                    }
                    chars.next();
                }
                let or = c == '|' && chars.peek() == Some(&'|');
                if or {
                    chars.next();
                }
                if !stage(&words, pos, cwd) {
                    return None;
                }
                pos = if c == '|' && !or {
                    if matches!(pos, Position::Start)
                        && words
                            .first()
                            .is_some_and(|w| matches!(w.as_str(), "find" | "/usr/bin/find"))
                    {
                        Position::FindPipe
                    } else {
                        Position::Pipe
                    }
                } else {
                    Position::Start
                };
                words.clear();
                redirected = false;
                continue;
            }
            _ => {}
        }
        if redirected {
            return None;
        }
        let ps_columns = words
            .first()
            .is_some_and(|w| matches!(w.as_str(), "ps" | "/bin/ps"))
            && words
                .last()
                .is_some_and(|w| w.starts_with('-') && w.ends_with('o'));
        let cut_list = words
            .first()
            .is_some_and(|w| matches!(w.as_str(), "cut" | "/usr/bin/cut"))
            && (c == '-'
                || words
                    .last()
                    .is_some_and(|w| matches!(w.as_str(), "-c" | "-f")));
        let mut word = String::new();
        if c == '\'' || c == '"' {
            loop {
                let ch = chars.next()?;
                if ch == c {
                    break;
                }
                // Keep regex escapes literal. Reject escaped quotes and shell syntax.
                if c == '"'
                    && ch == '\\'
                    && !chars
                        .peek()
                        .is_some_and(|x| x.is_ascii_alphanumeric() || "|.()[]^+*?".contains(*x))
                {
                    return None;
                }
                if ch.is_control() || (c == '"' && matches!(ch, '$' | '`' | '!')) {
                    return None;
                }
                word.push(ch);
            }
        } else {
            let home_assignment = words.is_empty() && c == 'H';
            let literal = |ch: char| {
                ch.is_ascii_alphanumeric()
                    || "-._/{},".contains(ch)
                    || (ps_columns && matches!(ch, '%' | '='))
                    || (home_assignment && ch == '=')
            };
            if !literal(c) {
                return None;
            }
            word.push(c);
            while chars.peek().is_some_and(|ch| literal(*ch)) {
                word.push(chars.next()?);
            }
        }
        if word.is_empty()
            || chars
                .peek()
                .is_some_and(|ch| !matches!(ch, ' ' | '\t' | '|' | ';' | '&'))
        {
            return None;
        }
        // Expand a single bounded numeric list only in unquoted operands.
        // Each result is checked as a separate argument (including uniq output).
        if !ps_columns
            && !cut_list
            && c != '\''
            && c != '"'
            && word.contains(['{', '}', ','])
        {
            let (prefix, rest) = word.split_once('{')?;
            let (list, suffix) = rest.split_once('}')?;
            if words.is_empty()
                || !list.contains(',')
                || prefix.contains([',', '}'])
                || suffix.contains([',', '{', '}'])
            {
                return None;
            }
            for (i, n) in list.split(',').enumerate() {
                if i >= 64 || n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                words.push(format!("{prefix}{n}{suffix}"));
            }
        } else {
            words.push(word);
        }
    }
    stage(&words, pos, cwd).then_some(())
}

fn path(x: &str) -> bool {
    x == "."
        || x.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with(['.', '-'])
                && part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-._".contains(c))
        })
}

fn workspace_path(arg: &str, cwd: &str) -> bool {
    let arg = arg.strip_suffix('/').unwrap_or(arg);
    let cwd = cwd.strip_suffix('/').unwrap_or(cwd);
    path(arg)
        || (cwd.starts_with('/')
            && !cwd.is_empty()
            && (arg == cwd
                || arg
                    .strip_prefix(cwd)
                    .and_then(|s| s.strip_prefix('/'))
                    .is_some_and(path)))
}

// Known harness transcript directories under the user's real HOME.
// Used only by `find` when constrained to `*.jsonl` metadata searches.
fn session_root(arg: &str) -> bool {
    let Ok(home) = std::env::var("HOME") else {
        return false;
    };
    let home = home.strip_suffix('/').unwrap_or(&home);
    if home.is_empty() || !home.starts_with('/') {
        return false;
    }
    let arg = arg.strip_suffix('/').unwrap_or(arg);
    let Some(rel) = arg.strip_prefix(home).and_then(|s| s.strip_prefix('/')) else {
        return false;
    };
    if matches!(
        rel,
        ".codex"
            | ".codex/sessions"
            | ".claude/projects"
            | ".gemini/antigravity-cli/brain"
            | ".local/share/amp/threads"
            | ".pi/agent/sessions"
    ) {
        return true;
    }
    if let Some(rest) = rel.strip_prefix(".reflex/profiles/") {
        let mut parts = rest.split('/');
        if let (Some(kind), Some(id), tail) = (parts.next(), parts.next(), parts.next()) {
            let valid_kind = matches!(
                kind,
                "codex" | "claude" | "agy" | "amp" | "pi" | "pi-fabric"
            );
            let valid_id = path(id) && id != ".";
            let valid_tail =
                tail.is_none() || (parts.next().is_none() && tail.is_some_and(|t| path(t) && t != "."));
            return valid_kind && valid_id && valid_tail;
        }
    }
    false
}

fn canonical_program(program: &str) -> &str {
    match program {
        "/bin/ps" | "/usr/bin/ps" => "ps",
        "/bin/ls" => "ls",
        "/bin/cat" => "cat",
        "/bin/echo" => "echo",
        "/usr/bin/grep" => "grep",
        "/usr/bin/cut" => "cut",
        "/usr/bin/head" => "head",
        "/usr/bin/tail" => "tail",
        "/usr/bin/sort" => "sort",
        "/usr/bin/wc" => "wc",
        "/usr/bin/uniq" => "uniq",
        "/usr/bin/find" => "find",
        "/usr/bin/diff" => "diff",
        "/usr/bin/du" => "du",
        "/bin/df" => "df",
        "/usr/bin/strings" => "strings",
        "/usr/bin/shasum" => "shasum",
        "/usr/bin/xargs" => "xargs",
        "/usr/bin/true" => "true",
        _ => program,
    }
}

fn ps_columns_safe(spec: &str) -> bool {
    !spec.is_empty()
        && spec.split(',').all(|col| {
            let col = col.strip_suffix('=').unwrap_or(col);
            matches!(
                col,
                "pid"
                    | "ppid"
                    | "pgid"
                    | "uid"
                    | "user"
                    | "etime"
                    | "time"
                    | "lstart"
                    | "%cpu"
                    | "pcpu"
                    | "%mem"
                    | "pmem"
                    | "rss"
                    | "vsz"
                    | "stat"
                    | "state"
                    | "tty"
                    | "comm"
                    | "command"
                    | "args"
                    | "cmd"
            )
        })
}

fn ps_args_safe(args: &[String]) -> bool {
    let mut rest = args;
    while let Some((arg, tail)) = rest.split_first() {
        rest = match arg.as_str() {
            // Never accept bare BSD `e` (e.g. `ps eww`) which exposes process environments.
            "-ef" | "-ax" | "-A" | "-a" | "-x" | "-u" | "-w" | "-ww" | "aux" | "auxw"
            | "auxww" => tail,
            "-p" => match tail {
                [pids, next @ ..]
                    if !pids.is_empty()
                        && pids.split(',').all(|p| p.parse::<u32>().is_ok()) =>
                {
                    next
                }
                _ => return false,
            },
            "-o" | "-eo" | "-Ao" | "-ao" | "-xo" | "-axo" => match tail {
                [cols, next @ ..] if ps_columns_safe(cols) => next,
                _ => return false,
            },
            _ => return false,
        };
    }
    true
}

fn cut_range_safe(spec: &str) -> bool {
    !spec.is_empty()
        && spec.split(',').all(|part| {
            !part.is_empty()
                && part.bytes().all(|b| b.is_ascii_digit() || b == b'-')
                && part.bytes().any(|b| b.is_ascii_digit())
        })
}

#[derive(Clone, Copy)]
enum Position {
    Start,
    Pipe,
    FindPipe,
}

fn stage(words: &[String], pos: Position, cwd: &str) -> bool {
    let first = matches!(pos, Position::Start);
    // A profile may restore the real home for a local tool. Never accept
    // arbitrary environment assignments or alternate executables.
    let words = match words {
        [assignment, rest @ ..] if first && assignment.starts_with("HOME=") => {
            let home = &assignment[5..];
            if !home.starts_with('/')
                || std::env::var("HOME").as_deref() != Ok(home)
                || !rest
                    .first()
                    .is_some_and(|p| matches!(p.as_str(), "hc" | "reflex" | "ovnfs"))
            {
                return false;
            }
            rest
        }
        _ => words,
    };
    let Some((raw_program, args)) = words.split_first() else {
        return false;
    };
    let program = canonical_program(raw_program);
    let flags = |x: &str, allowed: &str| {
        x.len() > 1 && x.starts_with('-') && x[1..].chars().all(|ch| allowed.contains(ch))
    };
    if matches!(pos, Position::FindPipe) && program == "xargs" {
        let rest: &[String] = match args {
            [flag, tail @ ..] if matches!(flag.as_str(), "-r" | "-0") => tail,
            _ => args,
        };
        return match rest {
            [cmd, ls_flags @ ..] if canonical_program(cmd) == "ls" => {
                ls_flags.iter().all(|x| flags(x, "alh1dtSr"))
            }
            _ => false,
        };
    }
    let paths = |xs: &[String]| !xs.is_empty() && xs.iter().all(|x| workspace_path(x, cwd));
    let input = |xs: &[String]| if first { paths(xs) } else { xs.is_empty() };
    let local_pane_id = |arg: &str| {
        arg.strip_prefix('t')
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|c| c.is_ascii_alphanumeric()))
    };
    match program {
        "true" if first => args.is_empty(),
        "hc" if first => match args {
            [arg] => matches!(arg.as_str(), "ls" | "help" | "-h" | "--help"),
            [op, flag] if op == "ls" => matches!(flag.as_str(), "--table" | "--json"),
            [op, sub, rest @ ..] if op == "machine" && sub == "ls" => {
                rest.iter().all(|f| matches!(f.as_str(), "--table" | "--json"))
            }
            [op, id, rest @ ..] if matches!(op.as_str(), "read" | "get") && local_pane_id(id) => {
                let mut tail = rest;
                while !tail.is_empty() {
                    tail = match tail {
                        [f, next @ ..] if f == "--json" => next,
                        [f, n, next @ ..]
                            if op == "read"
                                && matches!(f.as_str(), "-n" | "--lines")
                                && n.parse::<u32>().is_ok() =>
                        {
                            next
                        }
                        _ => return false,
                    };
                }
                true
            }
            _ => false,
        },
        "reflex" if first => match args {
            [arg] => matches!(
                arg.as_str(),
                "-h" | "--help" | "--help-all" | "help" | "list" | "ps"
            ),
            [sub, help]
                if matches!(help.as_str(), "-h" | "--help")
                    && sub.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') =>
            {
                true
            }
            [op, sub] if matches!(op.as_str(), "profile" | "machine") && sub == "ls" => true,
            // A plain feed read can acknowledge posts. Require an explicit peek.
            [op, rest @ ..] if op == "feed" => {
                let mut tail = match rest {
                    [sub, id, next @ ..]
                        if sub == "show"
                            && !id.is_empty()
                            && id
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c)) =>
                    {
                        next
                    }
                    _ => rest,
                };
                let mut peek = false;
                while !tail.is_empty() {
                    tail = match tail {
                        [f, next @ ..] if f == "--peek" => {
                            peek = true;
                            next
                        }
                        [f, next @ ..]
                            if matches!(
                                f.as_str(),
                                "--all" | "--children" | "--user" | "--closed" | "--urgent" | "--json"
                            ) =>
                        {
                            next
                        }
                        [f, n, next @ ..]
                            if matches!(f.as_str(), "--limit" | "--offset")
                                && n.parse::<u32>().is_ok() =>
                        {
                            next
                        }
                        _ => return false,
                    };
                }
                peek
            }
            _ => false,
        },
        "ps" if first => ps_args_safe(args),
        "echo" if first => !args.is_empty() && args.iter().all(|x| !x.contains('\\')),
        "find" if first => {
            let n = args
                .iter()
                .take_while(|x| workspace_path(x, cwd) || session_root(x))
                .count();
            let uses_session_root = args[..n]
                .iter()
                .any(|x| !workspace_path(x, cwd) && session_root(x));
            let mut has_jsonl_name = false;
            // Consume each predicate with its operand. Anything that runs a
            // command, writes output, or changes traversal falls through.
            let mut rest = &args[n..];
            while !rest.is_empty() {
                rest = match rest {
                    [op, tail @ ..]
                        if matches!(op.as_str(), "-o" | "-or")
                            && !uses_session_root
                            && !tail.is_empty() =>
                    {
                        tail
                    }
                    [op, tail @ ..]
                        if matches!(op.as_str(), "-a" | "-and" | "-not") && !tail.is_empty() =>
                    {
                        tail
                    }
                    [op] if op == "-print" || op == "-print0" => &[],
                    [op, val, tail @ ..]
                        if matches!(op.as_str(), "-maxdepth" | "-mindepth")
                            && val.parse::<u32>().is_ok() =>
                    {
                        tail
                    }
                    [op, val, tail @ ..]
                        if matches!(op.as_str(), "-mmin" | "-mtime")
                            && val.parse::<i32>().is_ok() =>
                    {
                        tail
                    }
                    [op, val, tail @ ..]
                        if op == "-type" && matches!(val.as_str(), "f" | "d" | "l") =>
                    {
                        tail
                    }
                    [op, pattern, tail @ ..]
                        if matches!(op.as_str(), "-name" | "-iname" | "-path" | "-ipath") =>
                    {
                        if matches!(op.as_str(), "-name" | "-iname") && pattern == "*.jsonl" {
                            has_jsonl_name = true;
                        }
                        tail
                    }
                    _ => return false,
                };
            }
            n > 0 && (!uses_session_root || has_jsonl_name)
        }
        "shasum" => match args {
            [flag, algorithm, rest @ ..]
                if flag == "-a"
                    && matches!(algorithm.as_str(), "1" | "224" | "256" | "384" | "512") =>
            {
                input(rest)
            }
            _ => input(args),
        },
        "grep" => {
            let mut rest = args;
            let mut has_pattern = false;
            while let Some((arg, tail)) = rest.split_first() {
                if flags(arg, "nEFivwcqlohHs") {
                    rest = tail;
                } else if matches!(arg.as_str(), "-m" | "-A" | "-B" | "-C") {
                    let [count, next @ ..] = tail else {
                        return false;
                    };
                    if count.parse::<u32>().is_err() {
                        return false;
                    }
                    rest = next;
                } else if arg == "-e" {
                    let [_, next @ ..] = tail else {
                        return false;
                    };
                    has_pattern = true;
                    rest = next;
                } else {
                    break;
                }
            }
            if !has_pattern {
                let Some((pattern, tail)) = rest.split_first() else {
                    return false;
                };
                if pattern.starts_with('-') {
                    return false;
                }
                rest = tail;
            }
            input(rest)
        }
        "cut" => {
            let mut rest = args;
            let mut has_selector = false;
            while let Some((arg, tail)) = rest.split_first() {
                if arg == "-s" {
                    rest = tail;
                } else if matches!(arg.as_str(), "-c" | "-f") {
                    let [spec, next @ ..] = tail else {
                        return false;
                    };
                    if !cut_range_safe(spec) {
                        return false;
                    }
                    has_selector = true;
                    rest = next;
                } else if let Some(spec) = arg.strip_prefix("-c").or_else(|| arg.strip_prefix("-f"))
                {
                    if !cut_range_safe(spec) {
                        return false;
                    }
                    has_selector = true;
                    rest = tail;
                } else if arg == "-d" {
                    let [delim, next @ ..] = tail else {
                        return false;
                    };
                    if delim.chars().count() != 1 {
                        return false;
                    }
                    rest = next;
                } else if let Some(delim) = arg.strip_prefix("-d") {
                    if delim.chars().count() != 1 {
                        return false;
                    }
                    rest = tail;
                } else {
                    break;
                }
            }
            has_selector && input(rest)
        }
        "diff" if first => {
            let n = args.iter().take_while(|x| flags(x, "uqiw")).count();
            args.len() == n + 2 && paths(&args[n..])
        }
        "ls" if first => args
            .iter()
            .skip_while(|x| flags(x, "alh1dtSr"))
            .all(|x| workspace_path(x, cwd)),
        "du" if first => {
            let mut rest = args;
            while let Some((arg, tail)) = rest.split_first() {
                if flags(arg, "shckmdxa") {
                    rest = tail;
                } else if arg == "-d" {
                    let [depth, next @ ..] = tail else {
                        return false;
                    };
                    if depth.parse::<u32>().is_err() {
                        return false;
                    }
                    rest = next;
                } else {
                    break;
                }
            }
            rest.iter().all(|x| workspace_path(x, cwd))
        }
        "df" if first => args
            .iter()
            .skip_while(|x| flags(x, "hkmgiP"))
            .all(|x| x == "/" || workspace_path(x, cwd)),
        "strings" if first => {
            let mut rest = args;
            while let Some((arg, tail)) = rest.split_first() {
                if flags(arg, "a") {
                    rest = tail;
                } else if arg == "-n" {
                    let [n, next @ ..] = tail else {
                        return false;
                    };
                    if n.parse::<u32>().is_err() {
                        return false;
                    }
                    rest = next;
                } else {
                    break;
                }
            }
            !rest.is_empty() && paths(rest)
        }
        "ovnfs" if first => match args {
            [sub, rest @ ..]
                if matches!(sub.as_str(), "ls" | "list" | "status" | "diff" | "info") =>
            {
                rest.iter().all(|x| {
                    matches!(x.as_str(), "--json" | "--stat" | "--name-only") || path(x)
                })
            }
            _ => false,
        },
        "head" | "tail" => {
            let rest = match args {
                [n, rest @ ..]
                    if n.strip_prefix('-')
                        .is_some_and(|s| s.parse::<u32>().is_ok()) =>
                {
                    rest
                }
                [n, count, rest @ ..] if n == "-n" && count.parse::<u32>().is_ok() => rest,
                _ => args,
            };
            input(rest)
        }
        "sort" | "wc" | "cat" | "uniq" => {
            let allowed = match program {
                "sort" => "nruh",
                "wc" => "clmw",
                "cat" => "nb",
                _ => "cdu",
            };
            let n = args.iter().take_while(|x| flags(x, allowed)).count();
            // uniq's second positional argument is an output file.
            (program != "uniq" || args.len() <= n + 1) && input(&args[n..])
        }
        _ => false,
    }
}

pub(super) fn local_read(command: &str, cwd: &str) -> bool {
    parse_read(command, cwd).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proof() {
        let v = gdp_wired::prove_decision(&Scope::machine(), &Scope::laws());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
    }
    #[test]
    fn profile_inspection_requires_the_same_home_and_local_target() {
        let home = std::env::var("HOME").unwrap();
        for cmd in [
            "hc ls --table",
            "hc ls --json",
            "hc machine ls --json",
            "hc get t3 --json",
            "hc read t42 --lines 50 | tail -30",
            "reflex feed --peek --children --limit 20",
            "reflex feed show p123 --peek --json",
            "reflex profile ls",
            "reflex machine ls",
            "reflex run --help",
            "ovnfs ls",
        ] {
            assert!(local_read(&format!("HOME={home} {cmd}"), ""), "{cmd}");
            assert!(!local_read(&format!("HOME=/other {cmd}"), ""), "{cmd}");
            assert!(
                !local_read(&format!("HOME={home} {cmd}; hc send t42 x"), ""),
                "{cmd}"
            );
        }
        assert!(!local_read("ovnfs drop s126", ""));
        assert!(!local_read("ovnfs diff /etc/passwd", ""));
        assert!(!local_read("du -sh . | sort -hr > out.txt", ""));
        assert!(!local_read("du -sh /etc", ""));
        assert!(!local_read("strings /etc/passwd", ""));
        for cmd in [
            "hc read remote/t42",
            "hc send t42 x",
            "hc exec ls",
            "hc ls --on remote",
            "hc machine add box",
            "hc machine rm box",
            "hc keys t42 enter",
            "PATH=/tmp hc ls",
            "find src -name '*.rs' -o -delete",
        ] {
            assert!(!local_read(cmd, ""), "{cmd}");
        }
        assert!(local_read(
            "find src -iname '*.rs' -o -name '*.md' 2>/dev/null | head -50",
            ""
        ));
    }
    #[test]
    fn session_search_generalizes_across_harnesses_and_filters() {
        let home = std::env::var("HOME").unwrap();
        for cmd in [
            format!("find {home}/.codex -name '*.jsonl' -mmin -180 2>/dev/null | xargs ls -lt 2>/dev/null | head -n 20"),
            format!("find {home}/.reflex/profiles/codex/tom {home}/.codex -type f -mmin -60 -name '*.jsonl' | sort"),
            format!("find {home}/.claude/projects -maxdepth 3 -name '*.jsonl' -mtime -1 | xargs -r ls -la"),
            format!("find {home}/.gemini/antigravity-cli/brain -name '*.jsonl' | wc -l"),
        ] {
            assert!(local_read(&cmd, ""), "{cmd}");
        }
        for cmd in [
            // Session roots require an explicit *.jsonl filter and cannot widen with -o.
            format!("find {home}/.codex -type f"),
            format!("find {home}/.reflex/profiles/codex/tom -name '*.json'"),
            format!("find {home}/.codex -name '*.jsonl' -o -name '*.json'"),
            format!("find {home}/.ssh -name '*.jsonl'"),
            "find /other/.codex -name '*.jsonl'".to_owned(),
            format!("find {home}/.codex -name '*.jsonl' | xargs rm"),
            format!("find {home}/.codex -name '*.jsonl' | xargs cat"),
        ] {
            assert!(!local_read(&cmd, ""), "{cmd}");
        }
    }
    #[test]
    fn workspace_inspection() {
        let cwd = "/repo/project";
        for cmd in [
            r#"ls -la /repo/project/docs/; echo "=== PS ==="; ps -eo pid,etime,command | grep -E 'release\.py|deploy\.py' | grep -v grep || true"#,
            r#"ps -eo pid,etime,%cpu,rss,command | grep -E '[c]odex' | head -n 20; echo "=== RECENT FILES ==="; find /repo/project/docs -mmin -3 -type f 2>/dev/null | head -n 30"#,
            "ls -lt /repo/project/docs/ | head -n 35",
            "cat /repo/project/docs/README.md | head -n 40",
            "grep -n 'pattern' /repo/project/src/main.rs || true",
            "diff -u /repo/project/a.txt /repo/project/b.txt || true",
            "ls /repo/project/docs && ls /repo/project/src",
            "ps -Ao pid=,command= | grep '[b]atch fetch' | cut -c1-130 || true",
            "/bin/ps -p 123 -o command= | /usr/bin/grep -q 'batch fetch$'",
        ] {
            assert!(local_read(cmd, cwd), "{cmd}");
        }
        for cmd in [
            "ls /repo/project-private",
            "ls /repo/project/../private",
            "cat /repo/project/../private",
            "cat /repo/project/.env",
            "find /repo/project -delete",
            "ps -eo pid,environ",
            "ps -eo pid,command | grep x || sh",
            "ls /repo/project/.env",
            "ls /repo/project & ls /repo/project",
        ] {
            assert!(!local_read(cmd, cwd), "{cmd}");
        }
    }
    #[test]
    fn local_pipelines() {
        for cmd in [
            "find operations/handoffs/weekly-1226/pinned-5178 -type f | sort",
            r#"find src -maxdepth 2 -type f -name "*.rs" | sort"#,
            "shasum -a 256 src/test.ts",
            "ls -la src | sort -r | uniq -c | head -n 10",
            r#"grep -nE "^diff --git|gdp-wired" repo/files.diff | head -n 120"#,
            "diff -u a/file.json b/file.json",
            "wc -l src/test-{1,2,30}.rs docs/{1,2}.md",
            r#"grep -n "abc\|xyz" src/a | head -n 5; echo "---"; grep -c "a\.b" docs/b"#,
            "cat src/main.rs | grep 'hello' | wc -l",
            "reflex feed --peek 2>&1 || true",
            "grep 'x' src/a || true",
            "ls src && echo ok",
            "du -sh . | sort -hr | head -n 15",
            "df -h /",
            "strings build/Reflex.app | grep -E Foo",
            "ovnfs ls",
            "ovnfs status my-lane --json",
        ] {
            assert!(local_read(cmd, ""), "{cmd}");
            for suffix in [
                " | sh",
                " ; git push",
                " && git push",
                " || sh",
                " & echo ok",
                " > log",
                " | sort -o out",
                " | uniq in out",
                "\nls",
                " |",
            ] {
                assert!(!local_read(&format!("{cmd}{suffix}"), ""), "{cmd}{suffix}");
            }
        }
        for cmd in [
            "reflex feed --all",
            "reflex feed --peek; reflex post hello",
            "reflex feed --peek --all 2>&1 | tail -n 120; sh x",
            "reflex feed --peek 2>/dev/nullx",
            "reflex feed --peek 2>&1foo",
            "reflex feed --peek 2>/dev/null --other",
            "reflex feed --peek 2>out",
            "reflex list --from mini",
            "reflex list || reflex exec hello",
            "reflex list || true; git push",
            "reflex list || reflex ps || true; reflex feed ack item",
            "ps eww",
            "ps -ef | xargs ls -lt",
            "ps -ef | grep -E 'x' | xargs sh",
            "find . -exec sh",
            "find src -delete",
            "find src -maxdepth 2 -name '*.md' -delete",
            "find src -type f -exec sh",
            "find src -name '*.md' -fprint file",
            "shasum -c checksums",
            "grep -f patterns x",
            "sort --compress-program=sh",
            "cat ../private",
            "cat /etc/passwd",
            "ls .ssh",
            "cat $(cmd)",
            r#"grep "`cmd`" x"#,
            "grep 'unfinished x",
            "cat a | | sort",
            "cat file | sudo tee x",
            "uniq a b",
            "cat src/*",
            "ls;ls; git push",
            "ls;;ls",
            "ls | ; ls",
            "uniq file{1,2}",
            "wc src/{1,-x}",
            "ls; echo $(cmd); ls",
            r#"grep "a\"; sh; echo " src"#,
            "ls; cat x > out; ls",
            "sort -o file",
            "cat x | grep --help",
            "diff --from-file a b",
            "grep '--help' x",
        ] {
            assert!(!local_read(cmd, ""), "{cmd}");
        }
    }
}
