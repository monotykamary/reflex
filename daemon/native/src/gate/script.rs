// Inspect local, project-owned scripts only. No shell expansion, remote
// path resolution, pipes, device reads or inherited environment expansion.
use super::analyze::{parse_shell, split_assignment, Word};
use super::*;
use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;

const MAX_SCAN_BYTES: usize = 2 * 1024 * 1024;
const MAX_SCAN_TOTAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_SNIPPET_BYTES: usize = 131_072;
const MAX_SCRIPTS: usize = 16;
const MAX_DEPTH: usize = 4;

pub(super) struct Inspected {
    pub(super) body: String,
    pub(super) snippet: String,
    pub(super) clipped: bool,
    pub(super) hard: Option<&'static str>,
}

fn is_script_ext(file: &str) -> bool {
    !file.starts_with('-')
        && file.rsplit('.').next().is_some_and(|ext| {
            matches!(
                ext,
                "bash" | "sh" | "zsh" | "py" | "js" | "mjs" | "ts" | "rb" | "pl"
            )
        })
}

fn is_python_noarg_flag(flag: &str) -> bool {
    let Some(rest) = flag.strip_prefix('-') else {
        return false;
    };
    !rest.is_empty()
        && rest.bytes().all(|b| {
            matches!(
                b,
                b'u' | b'B' | b'E' | b'I' | b'O' | b'P' | b'S' | b's' | b'v' | b'q' | b'x' | b'b'
                    | b'd' | b'R'
            )
        })
}

fn is_shell_noarg_flag(flag: &str) -> bool {
    let Some(rest) = flag.strip_prefix('-') else {
        return false;
    };
    !rest.is_empty()
        && rest
            .bytes()
            .all(|b| matches!(b, b'e' | b'u' | b'x' | b'f' | b'v'))
}

fn is_json_ext(file: &str) -> bool {
    !file.starts_with('-') && file.rsplit('.').next() == Some("json")
}

fn extract_supercomputer_jobs(words: &[Word], start: usize) -> Option<&str> {
    let mut i = start;
    while i < words.len() {
        let w = &words[i];
        if w.has_var || w.has_subst {
            return None;
        }
        if let Some(path) = w.text.strip_prefix("--jobs=") {
            return is_json_ext(path).then_some(path);
        }
        if w.text == "--jobs" {
            let next = words.get(i + 1)?;
            if next.has_var || next.has_subst {
                return None;
            }
            return is_json_ext(&next.text).then_some(next.text.as_str());
        }
        i += 1;
    }
    None
}

fn extract_script_arg(words: &[Word]) -> Option<&str> {
    let mut i = 0usize;
    while i < words.len() {
        let w = &words[i];
        if w.has_var || w.has_subst {
            return None;
        }
        let name = w.text.rsplit('/').next().unwrap_or("");
        match name {
            "env" => {
                i += 1;
                while i < words.len() {
                    let arg = &words[i];
                    if arg.has_var || arg.has_subst {
                        return None;
                    }
                    if matches!(arg.text.as_str(), "-i" | "--ignore-environment" | "-") {
                        i += 1;
                    } else if arg.text == "-u" {
                        i += 2;
                    } else if arg.text.starts_with("--unset=")
                        || split_assignment(&arg.text).is_some()
                    {
                        i += 1;
                    } else if arg.text.starts_with('-') {
                        return None;
                    } else {
                        break;
                    }
                }
            }
            "time" | "nohup" | "exec" | "caffeinate" => i += 1,
            "command" => {
                i += 1;
                if words
                    .get(i)
                    .is_some_and(|a| !a.has_var && !a.has_subst && a.text == "-p")
                {
                    i += 1;
                }
            }
            "nice" => {
                i += 1;
                if words
                    .get(i)
                    .is_some_and(|a| !a.has_var && !a.has_subst && a.text == "-n")
                {
                    i += 2;
                }
            }
            _ => break,
        }
    }
    let first = words.get(i)?;
    if first.has_var || first.has_subst {
        return None;
    }
    let name = first.text.rsplit('/').next()?;
    let candidate = if name == "python" || name == "python3" || name.starts_with("python3.") {
        i += 1;
        let mut found = None;
        while i < words.len() {
            let w = &words[i];
            if w.has_var || w.has_subst {
                return None;
            }
            if w.text.starts_with('-') {
                if is_python_noarg_flag(&w.text) {
                    i += 1;
                    continue;
                }
                return None;
            }
            found = Some(w.text.as_str());
            break;
        }
        found?
    } else if matches!(name, "bash" | "sh" | "zsh") {
        i += 1;
        let mut found = None;
        while i < words.len() {
            let w = &words[i];
            if w.has_var || w.has_subst {
                return None;
            }
            if w.text.starts_with('-') {
                if is_shell_noarg_flag(&w.text) {
                    i += 1;
                    continue;
                }
                return None;
            }
            found = Some(w.text.as_str());
            break;
        }
        found?
    } else if matches!(name, "node" | "bun" | "ruby" | "perl") {
        i += 1;
        if name == "bun"
            && words
                .get(i)
                .is_some_and(|w| !w.has_var && !w.has_subst && w.text == "run")
        {
            i += 1;
        }
        let w = words.get(i)?;
        if w.has_var || w.has_subst || w.text.starts_with('-') {
            return None;
        }
        w.text.as_str()
    } else if name == "supercomputer" {
        return extract_supercomputer_jobs(words, i + 1);
    } else if first.text.starts_with("./") || first.text.contains('/') {
        first.text.as_str()
    } else {
        return None;
    };
    is_script_ext(candidate).then_some(candidate)
}

fn collect_candidates(
    input: &str,
    initial_cwd: &Path,
    depth: usize,
    out: &mut Vec<(PathBuf, String)>,
) {
    if depth >= MAX_DEPTH {
        return;
    }
    let parsed = parse_shell(input);
    let mut cwd = initial_cwd.to_path_buf();
    for cmd in parsed.commands {
        for (_, sub) in &cmd.assign_substs {
            collect_candidates(sub, &cwd, depth + 1, out);
        }
        for w in &cmd.words {
            for sub in &w.substs {
                collect_candidates(sub, &cwd, depth + 1, out);
            }
        }
        if cmd.words.first().is_some_and(|w| {
            !w.has_var && !w.has_subst && matches!(w.text.as_str(), "cd" | "pushd")
        }) {
            let mut idx = 1usize;
            while cmd
                .words
                .get(idx)
                .is_some_and(|w| !w.has_var && !w.has_subst && matches!(w.text.as_str(), "-P" | "-L" | "--"))
            {
                let stop = cmd.words[idx].text == "--";
                idx += 1;
                if stop {
                    break;
                }
            }
            if let Some(dir) = cmd.words.get(idx) {
                if !dir.has_var
                    && !dir.has_subst
                    && !dir.text.is_empty()
                    && !dir.text.starts_with('~')
                    && dir.text != "-"
                {
                    let next = if Path::new(&dir.text).is_absolute() {
                        PathBuf::from(&dir.text)
                    } else {
                        cwd.join(&dir.text)
                    };
                    cwd = next;
                }
            }
            continue;
        }
        if let Some(file) = extract_script_arg(&cmd.words) {
            out.push((cwd.clone(), file.to_owned()));
        }
    }
}

fn is_allowed_scratch_json(path: &Path, home: Option<&Path>) -> bool {
    if path.extension().and_then(|e| e.to_str()) != Some("json") {
        return false;
    }
    let Some(text) = path.to_str() else {
        return false;
    };
    if !text.contains("/antigravity-cli/brain/") || !text.contains("/scratch/") {
        return false;
    }
    let Some(home) = home.and_then(|h| std::fs::canonicalize(h).ok()) else {
        return false;
    };
    path.starts_with(home.join(".gemini/antigravity-cli/brain"))
        || path.starts_with(home.join(".reflex/profiles/agy"))
}

async fn resolve_project_script(
    root: &Path,
    cwd: &Path,
    file: &str,
    home: Option<&Path>,
) -> Option<PathBuf> {
    let raw = Path::new(file);
    let candidate = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        let primary = cwd.join(raw);
        if cwd != root && fs::symlink_metadata(&primary).await.is_err() {
            root.join(raw)
        } else {
            primary
        }
    };
    let path = fs::canonicalize(candidate).await.ok()?;
    (path.is_file() && (path.starts_with(root) || is_allowed_scratch_json(&path, home)))
        .then_some(path)
}

fn strip_comment_lines(content: &str, prefix: &str) -> String {
    content
        .lines()
        .filter(|line| !line.trim_start().starts_with(prefix))
        .collect::<Vec<_>>()
        .join("\n")
}

fn guard_json_cmds(v: &Value) -> Option<&'static str> {
    match v {
        Value::Array(items) => items.iter().find_map(guard_json_cmds),
        Value::Object(map) => {
            for (k, val) in map {
                if matches!(k.as_str(), "cmd" | "command" | "script") {
                    if let Some(cmd) = val.as_str() {
                        if let Some(rule) = super::decision::guard(cmd) {
                            return Some(rule);
                        }
                    }
                }
                if let Some(rule) = guard_json_cmds(val) {
                    return Some(rule);
                }
            }
            None
        }
        _ => None,
    }
}

fn guard_script(ext: &str, content: &str) -> Option<&'static str> {
    match ext {
        "sh" | "bash" | "zsh" => super::decision::guard(content),
        "json" => match serde_json::from_str::<Value>(content) {
            Ok(v) => guard_json_cmds(&v),
            Err(_) => super::decision::guard(content),
        },
        "py" | "rb" | "pl" => {
            let code = strip_comment_lines(content, "#");
            if super::analyze::guard_code_has_exec(ext, &code) {
                super::decision::guard(&code)
            } else {
                None
            }
        }
        "js" | "mjs" | "ts" => {
            let code = strip_comment_lines(content, "//");
            if super::analyze::guard_code_has_exec(ext, &code) {
                super::decision::guard(&code)
            } else {
                None
            }
        }
        _ => super::decision::guard(content),
    }
}

fn has_dynamic_obfuscation(content: &str) -> bool {
    static OBFUSCATION_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)\b(?:eval|exec|__import__|importlib|ctypes)\s*\(|\b(?:b64decode|fromhex|Function)\s*\(|\bvm\.runIn"#)
            .unwrap()
    });
    OBFUSCATION_RE.is_match(content)
}

fn condense_script(label: &str, content: &str) -> String {
    static EFFECT_LINE_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?i)(?:https?://|wss?://|\b(?:",
            r"fetch|urllib|requests|httpx|axios|got|curl|wget|socket|smtp|sendmail|webhook",
            r"|slack|roam|discord|twilio|stripe|sendgrid",
            r"|subprocess|popen|spawn\w*|child_process|os\.system|os\.remove|os\.unlink|os\.rmdir",
            r"|shutil\.rm\w*|fs\.rm\w*|fs\.unlink\w*|unlinkSync|rmSync",
            r"|ssh|scp|rsync|launchctl|systemctl|docker|kubectl|terraform|pulumi|gcloud|aws|railway",
            r"|gh\s|git\s|amp\s|reflex\s|supercomputer",
            r"|sqlite3|psycopg|pymysql|sqlalchemy|pymongo|redis|prisma|drizzle|knex",
            r"|drop\s|truncate\s|delete\s+from|deleteMany|publish|deploy|release|upload",
            r"|os\.environ|process\.env|getenv|\.env\b|keychain|secret|token|password|id_rsa|id_ed25519|credentials",
            r")\b)"
        ))
        .unwrap()
    });
    let lines: Vec<&str> = content.lines().collect();
    let n = lines.len();
    let mut keep = vec![false; n];
    for i in 0..n.min(50) {
        keep[i] = true;
    }
    for i in n.saturating_sub(50)..n {
        keep[i] = true;
    }
    for (idx, line) in lines.iter().enumerate() {
        if EFFECT_LINE_RE.is_match(line) {
            let start = idx.saturating_sub(2);
            let end = (idx + 2).min(n.saturating_sub(1));
            for slot in &mut keep[start..=end] {
                *slot = true;
            }
        }
    }
    let mut out = format!(
        "# --- {label} [condensed from {} bytes / {n} lines: head, tail, and all network/subprocess/DB/mutation/env lines; full file passed hard-guardrail scan] ---\n",
        content.len()
    );
    let mut i = 0usize;
    while i < n {
        if !keep[i] {
            let start = i;
            while i < n && !keep[i] {
                i += 1;
            }
            out.push_str(&format!("# ... ({} lines omitted) ...\n", i - start));
        } else {
            out.push_str(&format!("{}: {}\n", i + 1, lines[i]));
            i += 1;
        }
    }
    out
}

pub(super) async fn inspect(b: &Value) -> Option<Inspected> {
    if s(b, "pane").contains('/') || !s(b, "machine").is_empty() {
        return None;
    }
    let root = Path::new(s(b, "cwd"));
    if !root.is_absolute() {
        return None;
    }
    let root = fs::canonicalize(root).await.ok()?;
    let mut candidates = Vec::new();
    collect_candidates(s(b, "command"), &root, 0, &mut candidates);
    if candidates.is_empty() {
        return None;
    }

    let mut seen = HashSet::new();
    let mut entries: Vec<(String, String, String)> = Vec::new(); // (label, ext, content)
    let mut total_bytes = 0usize;
    let mut clipped = false;

    let home = std::env::var_os("HOME").map(PathBuf::from);
    for (cwd, file) in candidates {
        let Some(path) = resolve_project_script(&root, &cwd, &file, home.as_deref()).await else {
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        if entries.len() >= MAX_SCRIPTS {
            clipped = true;
            break;
        }
        let Ok(fd) = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
            .await
        else {
            continue;
        };
        if !fd.metadata().await.ok().is_some_and(|m| m.is_file()) {
            continue;
        }
        let mut body = String::new();
        if fd
            .take((MAX_SCAN_BYTES + 1) as u64)
            .read_to_string(&mut body)
            .await
            .is_err()
        {
            continue;
        }
        if body.contains('\0') {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let label = path
            .strip_prefix(&root)
            .unwrap_or(&path)
            .display()
            .to_string();
        if body.len() > MAX_SCAN_BYTES {
            clipped = true;
        }
        total_bytes += body.len();
        if total_bytes > MAX_SCAN_TOTAL_BYTES {
            clipped = true;
            if entries.is_empty() {
                entries.push((label, ext, body));
            }
            break;
        }
        entries.push((label, ext, body));
    }

    if entries.is_empty() {
        return None;
    }

    let mut hard = None;
    for (_, ext, content) in &entries {
        if let Some(rule) = guard_script(ext, content) {
            hard = Some(rule);
            break;
        }
    }

    let body = if entries.len() == 1 {
        entries[0].2.clone()
    } else {
        entries
            .iter()
            .map(|(label, _, content)| format!("# --- {label} ---\n{content}"))
            .collect::<Vec<_>>()
            .join("\n\n")
    };

    let snippet = if !clipped && body.len() <= MAX_SNIPPET_BYTES {
        body.clone()
    } else if !clipped {
        let mut condensed_parts = Vec::with_capacity(entries.len());
        let mut obfuscated = false;
        for (label, _, content) in &entries {
            if content.len() <= MAX_SNIPPET_BYTES / 2 {
                if entries.len() == 1 {
                    condensed_parts.push(content.clone());
                } else {
                    condensed_parts.push(format!("# --- {label} ---\n{content}"));
                }
            } else {
                if has_dynamic_obfuscation(content) {
                    obfuscated = true;
                }
                condensed_parts.push(condense_script(label, content));
            }
        }
        let combined = condensed_parts.join("\n\n");
        if obfuscated || combined.len() > MAX_SNIPPET_BYTES {
            clipped = true;
        }
        combined
    } else {
        body.chars().take(MAX_SNIPPET_BYTES).collect()
    };

    Some(Inspected {
        body,
        snippet,
        clipped,
        hard,
    })
}

pub(super) fn external(text: &str) -> bool {
    static MUTATIONS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?ix)
      \bgit(?:\s+(?:-C|-c)\s+\S+)*\s+push\b |
      \bgh\s+[^;&|\n]*\b(?:dispatches|mutation|POST|PATCH|PUT|DELETE|create|merge|edit|close|reopen|review|comment|upload|ready|rerun|cancel|workflow\s+(?:run|enable|disable))\b |
      \b(?:(?:npm|pnpm|yarn|bun)\s+publish|docker\s+push|kubectl\s+(?:apply|delete|rollout)|scp|rsync\b[^;&|\n]*\S+:\S+) |
      \bssh\s+\S+\s+[^\n|]*(?:install|restart|deploy|ditto|\brm\s) |
      \bcurl\b[^\n;&|]*\s(?:--(?:data(?:-\w+)?|upload-file|form)\b|-[dFT](?:\s|@)|(?:-X\s*|--request[ =])(?:POST|PUT|DELETE|PATCH)\b) |
      \b(?:curl|wget)\b[^;\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b
    ").unwrap()
    });
    MUTATIONS.is_match(&text.replace(['\'', '"'], "").replace("\\\n", ""))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn project_only() -> Result<()> {
        let d = tempfile::tempdir()?;
        fs::write(d.path().join("task.sh"), "git push origin main").await?;
        let mut b = json!({"command":"bash task.sh","cwd":d.path()});
        let inspected = inspect(&b).await.unwrap();
        assert!(!inspected.clipped);
        assert!(external(&inspected.body));
        assert!(!external("git status"));
        b["pane"] = json!("box/1");
        assert!(inspect(&b).await.is_none());
        Ok(())
    }

    #[tokio::test]
    async fn chained_commands_inspect_all_project_scripts() -> Result<()> {
        let d = tempfile::tempdir()?;
        let ops = d.path().join("ops");
        fs::create_dir_all(&ops).await?;
        fs::write(ops.join("commit.py"), "print('local sqlite add')\n").await?;
        fs::write(
            ops.join("verify_and_send.py"),
            "if stage == 'clarify':\n    reflex_post_user()\n",
        )
        .await?;
        let cmd = concat!(
            "python3 ops/commit.py add --id x && ",
            "python3 -c 'print(1)' && ",
            "python3 ops/verify_and_send.py scratch/r.json --stage clarify"
        );
        let b = json!({"command": cmd, "cwd": d.path()});
        let inspected = inspect(&b).await.unwrap();
        assert!(!inspected.clipped);
        assert!(inspected.body.contains("# --- ops/commit.py ---"));
        assert!(inspected.body.contains("local sqlite add"));
        assert!(inspected.body.contains("# --- ops/verify_and_send.py ---"));
        assert!(inspected.body.contains("reflex_post_user()"));
        Ok(())
    }

    #[tokio::test]
    async fn export_cd_and_command_subst_inspect_scripts() -> Result<()> {
        let d = tempfile::tempdir()?;
        let sub = d.path().join("sub");
        fs::create_dir_all(&sub).await?;
        fs::write(sub.join("a.py"), "print('from_a')\n").await?;
        fs::write(sub.join("b.py"), "print('from_b')\n").await?;
        fs::write(d.path().join("root_only.sh"), "echo root_only\n").await?;

        // export PATH=... on line 1, python3 -u on line 2
        let b1 = json!({
            "command": "export PATH=\"/usr/local/bin:$PATH\"\npython3 -u sub/a.py --flag",
            "cwd": d.path()
        });
        let r1 = inspect(&b1).await.unwrap();
        assert!(!r1.clipped);
        assert_eq!(r1.body, "print('from_a')\n");

        // cd into subdir, subshell fallback to root, and $(...) substitution, deduplicated
        let b2 = json!({
            "command": "(cd sub && python3 a.py && RESP=$(python3 b.py) && python3 a.py) && bash root_only.sh",
            "cwd": d.path()
        });
        let r2 = inspect(&b2).await.unwrap();
        assert!(!r2.clipped);
        assert_eq!(r2.body.matches("from_a").count(), 1);
        assert!(r2.body.contains("from_b"));
        assert!(r2.body.contains("root_only"));
        Ok(())
    }

    #[tokio::test]
    async fn skips_inline_module_and_outside_scripts() -> Result<()> {
        let d = tempfile::tempdir()?;
        let outside = tempfile::tempdir()?;
        fs::write(outside.path().join("ext.py"), "print('outside')\n").await?;
        fs::write(d.path().join("local.py"), "print('inside')\n").await?;

        // python3 -m py_compile should not treat args as executed scripts
        let b_mod = json!({"command": "python3 -m py_compile local.py", "cwd": d.path()});
        assert!(inspect(&b_mod).await.is_none());

        // Outside-project script is skipped while inside-project script is still inspected
        let cmd = format!(
            "python3 {} && python3 local.py",
            outside.path().join("ext.py").display()
        );
        let b_mix = json!({"command": cmd, "cwd": d.path()});
        let r = inspect(&b_mix).await.unwrap();
        assert!(!r.clipped);
        assert_eq!(r.body, "print('inside')\n");
        Ok(())
    }

    #[tokio::test]
    async fn large_script_scanning_condensation_and_fail_closed_limits() -> Result<()> {
        let d = tempfile::tempdir()?;
        // 1. A 75 KB local test script (like replay_test.py) fits verbatim under MAX_SNIPPET_BYTES.
        let medium = format!("# test suite\n{}", "def test_ok(): assert True\n".repeat(2800));
        assert!(medium.len() > 65536 && medium.len() < MAX_SNIPPET_BYTES);
        fs::write(d.path().join("replay_test.py"), &medium).await?;
        let r_med = inspect(&json!({"command": "python3 replay_test.py", "cwd": d.path()}))
            .await
            .unwrap();
        assert!(!r_med.clipped);
        assert!(r_med.hard.is_none());
        assert_eq!(r_med.snippet, medium);

        // 2. A ~200 KB test script is scanned 100% locally and condensed with all effect lines kept.
        let mut large = String::new();
        for i in 0..7500 {
            large.push_str(&format!("def test_{i}(): assert {i} == {i}\n"));
        }
        large.push_str("import urllib.request\nurllib.request.urlopen('https://example.org/hook')\n");
        assert!(large.len() > MAX_SNIPPET_BYTES && large.len() < MAX_SCAN_BYTES);
        fs::write(d.path().join("large_test.py"), &large).await?;
        let r_large = inspect(&json!({"command": "python3 large_test.py", "cwd": d.path()}))
            .await
            .unwrap();
        assert!(!r_large.clipped);
        assert!(r_large.hard.is_none());
        assert!(r_large.snippet.contains("condensed from"));
        assert!(r_large.snippet.contains("https://example.org/hook"));

        // 3. A hard guardrail hidden past 128 KB is STILL caught by full-file scanning.
        let mut hidden_bad = large.clone();
        hidden_bad.push_str("import subprocess\nsubprocess.run('rm -rf /', shell=True)\n");
        fs::write(d.path().join("hidden_bad.py"), &hidden_bad).await?;
        let r_bad = inspect(&json!({"command": "python3 hidden_bad.py", "cwd": d.path()}))
            .await
            .unwrap();
        assert!(r_bad.hard.is_some());

        // 4. An oversized script containing dynamic obfuscation fails closed (clipped = true).
        let mut obf = large.clone();
        obf.push_str("exec(base64.b64decode('cHJpbnQoMSk='))\n");
        fs::write(d.path().join("obf.py"), &obf).await?;
        let r_obf = inspect(&json!({"command": "python3 obf.py", "cwd": d.path()}))
            .await
            .unwrap();
        assert!(r_obf.clipped);

        // 5. A script exceeding MAX_SCAN_BYTES (> 2 MB) fails closed (clipped = true).
        fs::write(d.path().join("huge.py"), "a".repeat(MAX_SCAN_BYTES + 10)).await?;
        let r_huge = inspect(&json!({"command": "python3 huge.py", "cwd": d.path()}))
            .await
            .unwrap();
        assert!(r_huge.clipped);

        // 6. Non-shell comments or non-exec test strings mentioning destructive phrases don't false-positive.
        fs::write(
            d.path().join("comments_only.py"),
            "# never run rm -rf / or DROP TABLE users or git reset --hard\nmsg = 'DELETE FROM notes'\nprint(msg)\n",
        )
        .await?;
        let r_comm = inspect(&json!({"command": "python3 comments_only.py", "cwd": d.path()}))
            .await
            .unwrap();
        assert!(r_comm.hard.is_none());
        Ok(())
    }

    #[tokio::test]
    async fn inspects_supercomputer_jobs_json_in_project_or_agy_scratch() -> Result<()> {
        let d = tempfile::tempdir()?;
        let runs = d.path().join("runs");
        fs::create_dir_all(&runs).await?;
        fs::write(runs.join("jobs.json"), r#"[{"name":"test","cmd":"cargo test"}]"#).await?;
        let b = json!({
            "command": "supercomputer run --provider gcp --jobs runs/jobs.json --out runs/out",
            "cwd": d.path()
        });
        let r = inspect(&b).await.unwrap();
        assert!(!r.clipped);
        assert!(r.body.contains("cargo test"));

        let scratch_root = tempfile::tempdir()?;
        let scratch = scratch_root
            .path()
            .join(".gemini/antigravity-cli/brain/sess-1/scratch");
        fs::create_dir_all(&scratch).await?;
        let jobs = scratch.join("final-gate.json");
        fs::write(&jobs, r#"[{"name":"lean","cmd":"lean --version"}]"#).await?;
        let canonical_jobs = fs::canonicalize(&jobs).await?;
        assert!(is_allowed_scratch_json(
            &canonical_jobs,
            Some(scratch_root.path())
        ));
        assert!(!is_allowed_scratch_json(
            &canonical_jobs,
            Some(d.path())
        ));

        // Non-scratch JSON outside project must not be read.
        let outside = tempfile::tempdir()?;
        let secret = outside.path().join("creds.json");
        fs::write(&secret, r#"{"token":"secret"}"#).await?;
        let b3 = json!({
            "command": format!("supercomputer run --jobs {}", secret.display()),
            "cwd": d.path()
        });
        assert!(inspect(&b3).await.is_none());
        Ok(())
    }
}
