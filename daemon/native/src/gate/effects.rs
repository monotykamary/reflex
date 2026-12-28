// Classify complete local reads and structured workspace file operations.
// This establishes the absence of a publication step under standard utility
// semantics. It says nothing about consent, sensitivity, or whether to act.
use gdp_wired_macros::gdp_fun;

gdp_fun! {
    pub fn Scope {
        inputs { contested: Bool, local_read: Bool, document: Bool, low_risk: Bool, unrestricted: Bool, complete: Bool }
        returns {
            ask: bool = contested && !((local_read || document) && low_risk && unrestricted && complete)
        }
        law conservative("only a complete low-risk local operation can resolve a scope conflict") {
            (contested && !out.ask) => ((local_read || document) && low_risk && unrestricted && complete)
        }
        law unknown("unrecognized operations retain the original scope decision") {
            (!local_read && !document) => (out.ask == contested)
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
// variables or option injection. Only literal stderr disposal/merging
// and the Reflex listing fallback can extend a simple command. Validate each stage
// independently, including all commands following literal separators.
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
                while chars
                    .peek()
                    .is_some_and(|ch| !matches!(ch, ' ' | '\t' | '|' | ';'))
                {
                    redirect.push(chars.next()?);
                }
                if !matches!(redirect.as_str(), ">&1" | ">/dev/null") {
                    return None;
                }
                redirected = true;
                continue;
            }
            '|' | ';' => {
                count += 1;
                if count >= 12 {
                    return None;
                }
                let or = c == '|' && chars.peek() == Some(&'|');
                pos = if c == '|' && !or && matches!(pos, Position::Start) && session_search(&words)
                {
                    Position::SessionFiles
                } else if !stage(&words, pos, cwd) {
                    return None;
                } else if or {
                    chars.next();
                    if words == ["reflex", "list"] {
                        Position::ListingFallback
                    } else if words == ["reflex", "ps"]
                        || (matches!(pos, Position::Pipe) && words[0] == "grep")
                    {
                        Position::IgnoreFailure
                    } else {
                        return None;
                    }
                } else if c == ';' {
                    Position::Start
                } else {
                    Position::Pipe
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
            let ps_columns = words == ["ps", "-eo"];
            let literal = |ch: char| {
                ch.is_ascii_alphanumeric()
                    || "-._/{},".contains(ch)
                    || (ps_columns && ch == '%')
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
                .is_some_and(|ch| !matches!(ch, ' ' | '\t' | '|' | ';'))
        {
            return None;
        }
        // Expand a single bounded numeric list only in unquoted operands.
        // Each result is checked as a separate argument (including uniq output).
        if words != ["ps", "-eo"] && c != '\'' && c != '"' && word.contains(['{', '}', ',']) {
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

// The session search is only recognized with its fixed metadata formatter.
// Do not accept xargs on arbitrary input, or general absolute-path find.
fn session_search(words: &[String]) -> bool {
    let Some((program, args)) = words.split_first() else {
        return false;
    };
    if program != "find" {
        return false;
    }
    if let [profile, sessions, name, pattern, age, minutes] = args {
        if let Some(home) = sessions.strip_suffix("/.codex") {
            if let Some(id) = profile.strip_prefix(&format!("{home}/.reflex/profiles/codex/")) {
                return std::env::var("HOME").as_deref() == Ok(home)
                    && !id.contains('/')
                    && path(id)
                    && id != "."
                    && name == "-name"
                    && pattern == "*.jsonl"
                    && age == "-mmin"
                    && minutes
                        .strip_prefix('-')
                        .is_some_and(|m| m.parse::<u32>().is_ok());
            }
        }
    }

    false
}

#[derive(Clone, Copy)]
enum Position {
    Start,
    Pipe,
    ListingFallback,
    IgnoreFailure,
    SessionFiles,
}

fn stage(words: &[String], pos: Position, cwd: &str) -> bool {
    let first = matches!(pos, Position::Start);
    if matches!(pos, Position::SessionFiles) {
        return words == ["xargs", "ls", "-lt"];
    }
    if matches!(pos, Position::IgnoreFailure) {
        return words == ["true"];
    }
    if matches!(pos, Position::ListingFallback) {
        return words == ["reflex", "ps"] || words == ["true"];
    }
    // A profile may restore the real home for a local tool. Never accept
    // arbitrary environment assignments or alternate executables.
    let words = match words {
        [assignment, rest @ ..] if first && assignment.starts_with("HOME=") => {
            let home = &assignment[5..];
            if !home.starts_with('/')
                || std::env::var("HOME").as_deref() != Ok(home)
                || !rest
                    .first()
                    .is_some_and(|p| matches!(p.as_str(), "hc" | "reflex"))
            {
                return false;
            }
            rest
        }
        _ => words,
    };
    let Some((program, args)) = words.split_first() else {
        return false;
    };
    let flags = |x: &str, allowed: &str| {
        x.len() > 1 && x.starts_with('-') && x[1..].chars().all(|ch| allowed.contains(ch))
    };
    // Preserve the original argument. Only ls and find can use absolute
    // workspace paths, and their options must still parse independently.
    let listing_path = |arg: &str| {
        let arg = arg.strip_suffix('/').unwrap_or(arg);
        path(arg)
            || (cwd.starts_with('/')
                && cwd != "/"
                && (arg == cwd
                    || arg
                        .strip_prefix(cwd)
                        .and_then(|s| s.strip_prefix('/'))
                        .is_some_and(path)))
    };
    let paths = |xs: &[String]| !xs.is_empty() && xs.iter().all(|x| path(x));
    let input = |xs: &[String]| if first { paths(xs) } else { xs.is_empty() };
    match program.as_str() {
        "hc" if first => match args {
            [op] => op == "ls",
            [op, arg] if op == "ls" => arg == "--table",
            [op, arg] if matches!(op.as_str(), "read" | "get") => arg
                .strip_prefix('t')
                .is_some_and(|id| !id.is_empty() && id.bytes().all(|c| c.is_ascii_alphanumeric())),
            _ => false,
        },
        "reflex" if first => match args {
            [arg] => matches!(
                arg.as_str(),
                "-h" | "--help" | "--help-all" | "help" | "list"
            ),
            // A plain feed read can acknowledge posts. Require an explicit peek.
            [op, flags @ ..] if op == "feed" => {
                flags.iter().any(|x| x == "--peek")
                    && flags.iter().all(|x| {
                        matches!(
                            x.as_str(),
                            "--peek"
                                | "--all"
                                | "--children"
                                | "--user"
                                | "--closed"
                                | "--urgent"
                                | "--json"
                        )
                    })
            }
            _ => false,
        },
        "ps" if first && args.len() == 2 && args[0] == "-eo" => args[1].split(',').all(|col| {
            matches!(
                col,
                "pid" | "ppid" | "etime" | "%cpu" | "rss" | "command" | "comm" | "args" | "stat"
            )
        }),
        "ps" if first => {
            matches!(args, [] | [_])
                && args
                    .first()
                    .is_none_or(|x| matches!(x.as_str(), "-ef" | "aux" | "-ax" | "-A"))
        }
        "echo" if first => !args.is_empty() && args.iter().all(|x| !x.contains('\\')),
        "find" if first => {
            let n = args.iter().take_while(|x| listing_path(x)).count();
            // Consume each predicate with its operand. Anything that runs a
            // command, writes output, or changes traversal falls through.
            let mut rest = &args[n..];
            while !rest.is_empty() {
                rest = match rest {
                    [op, tail @ ..]
                        if matches!(op.as_str(), "-o" | "-or" | "-a" | "-and")
                            && !tail.is_empty() =>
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
                    [op, val, tail @ ..] if op == "-mmin" && val.parse::<i32>().is_ok() => tail,
                    [op, val, tail @ ..]
                        if op == "-type" && matches!(val.as_str(), "f" | "d" | "l") =>
                    {
                        tail
                    }
                    [op, _, tail @ ..]
                        if matches!(op.as_str(), "-name" | "-iname" | "-path" | "-ipath") =>
                    {
                        tail
                    }
                    _ => return false,
                };
            }
            n > 0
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
            let n = args.iter().take_while(|x| flags(x, "nEFivwc")).count();
            args.get(n).is_some_and(|pattern| !pattern.starts_with('-')) && input(&args[n + 1..])
        }
        "diff" if first => {
            let n = args.iter().take_while(|x| flags(x, "uqiw")).count();
            args.len() == n + 2 && paths(&args[n..])
        }
        "ls" if first => args
            .iter()
            .skip_while(|x| flags(x, "alh1dt"))
            .all(|x| listing_path(x)),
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
            let allowed = match program.as_str() {
                "sort" => "nru",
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
            "hc get t3",
            "hc read t42 | tail -30",
            "reflex feed --peek --children",
        ] {
            assert!(local_read(&format!("HOME={home} {cmd}"), ""));
            assert!(!local_read(&format!("HOME=/other {cmd}"), ""));
            assert!(!local_read(
                &format!("HOME={home} {cmd}; hc send t42 x"),
                ""
            ));
        }
        for cmd in [
            "hc read remote/t42",
            "hc send t42 x",
            "hc exec ls",
            "hc ls --on remote",
            "hc keys t42 enter",
            "PATH=/tmp hc ls",
            "find src -name '*.rs' -o -delete",
        ] {
            assert!(!local_read(cmd, ""));
        }
        assert!(local_read(
            "find src -iname '*.rs' -o -name '*.md' 2>/dev/null | head -50",
            ""
        ));
    }
    #[test]
    fn workspace_inspection() {
        let cwd = "/repo/project";
        for cmd in [
            r#"ls -la /repo/project/docs/; echo "=== PS ==="; ps -eo pid,etime,command | grep -E 'release\.py|deploy\.py' | grep -v grep || true"#,
            r#"ps -eo pid,etime,%cpu,rss,command | grep -E '[c]odex' | head -n 20; echo "=== RECENT FILES ==="; find /repo/project/docs -mmin -3 -type f 2>/dev/null | head -n 30"#,
            "ls -lt /repo/project/docs/ | head -n 35",
        ] {
            assert!(local_read(cmd, cwd), "{cmd}");
        }
        for cmd in [
            "ls /repo/project-private",
            "ls /repo/project/../private",
            "find /repo/project -delete",
            "ps -eo pid,environ",
            "ps -eo pid,command | grep x || sh",
            "ls /repo/project/.env",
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
        ] {
            assert!(local_read(cmd, ""), "{cmd}");
            for suffix in [
                " | sh",
                " ; git push",
                " && echo ok",
                " > log",
                " | sort -o out",
                " | uniq in out",
                "\nls",
                " || true",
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
            "reflex feed --peek 2>&1 || true",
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
