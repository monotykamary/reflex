// Linux sandbox recovery. Only consider the caller's interactive agents.
// Read just the session hints needed for recovery from each matching process.
use anyhow::Result;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env, fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
fn argv(proc: &Path) -> Vec<String> {
    fs::read(proc.join("cmdline"))
        .unwrap_or_default()
        .split(|b| *b == 0)
        .filter(|a| !a.is_empty())
        .map(|a| String::from_utf8_lossy(a).into_owned())
        .collect()
}
fn command(args: &[String]) -> &str {
    let base = |i: usize| args.get(i).and_then(|a| a.rsplit('/').next()).unwrap_or("");
    let name = if base(0) == "node" && args.len() > 1 {
        base(1)
    } else {
        base(0)
    };
    if name.starts_with("pi-fabric-tty-") {
        "pi-fabric"
    } else {
        name
    }
}
fn agent(name: &str) -> bool {
    matches!(name, "pi" | "pi-fabric" | "claude" | "codex" | "amp")
}
fn parent_args(root: &Path, p: &Path) -> Option<Vec<String>> {
    let mut item = p.to_owned();
    let mut first = vec![];
    for i in 0..4 {
        let stat = fs::read_to_string(item.join("stat")).ok()?;
        let pid = stat
            .rsplit_once(')')?
            .1
            .split_whitespace()
            .nth(1)?
            .parse::<u32>()
            .ok()?;
        item = root.join(pid.to_string());
        let args = argv(&item);
        let name = command(&args);
        if agent(name) {
            return None;
        }
        let stop = pid <= 1 || matches!(name, "herdr-core" | "systemd" | "init");
        if i == 0 {
            first = args
        }
        if stop {
            break;
        }
    }
    Some(first)
}
fn named<'a>(args: &'a [String], kind: &str) -> Option<&'a str> {
    for (i, pair) in args.windows(2).enumerate() {
        let (arg, next) = (pair[0].as_str(), pair[1].as_str());
        if kind == "amp" {
            if i > 0
                && args[i - 1] == "threads"
                && arg == "continue"
                && next.strip_prefix("T-").is_some_and(|s| {
                    !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                })
            {
                return Some(next);
            }
        } else if (kind == "codex" && arg == "resume" && !next.starts_with('-'))
            || matches!(arg, "--session" | "--resume" | "--session-id" | "-r")
        {
            return Some(next);
        }
    }
    None
}
async fn core_session(home: &Path, pane: &str, kind: &str) -> Option<String> {
    if !pane
        .strip_prefix('t')?
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        || pane.len() < 2
    {
        return None;
    }
    let path = format!(
        "{}/.local/bin:{}",
        home.display(),
        env::var("PATH").unwrap_or_default()
    );
    for cli in ["herdr-core", "hc"] {
        let mut cmd = tokio::process::Command::new(cli);
        cmd.env("PATH", &path)
            .args(["get", pane, "--json"])
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        let output = match tokio::time::timeout(Duration::from_secs(2), cmd.output())
            .await
            .ok()?
        {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            r => r.ok()?,
        };
        if !output.status.success() {
            return None;
        }
        let term: Value = serde_json::from_slice(&output.stdout).ok()?;
        if term["state"] != "finished" && term["labels"]["reflex.kind"] == kind {
            return term["labels"]["reflex.session"]
                .as_str()
                .filter(|x| !x.is_empty())
                .map(str::to_owned);
        }
    }
    None
}
// A disk handover can move a running process's cwd under the retired
// mount. Prefer its original PWD if the same workspace still exists.
fn workspace(home: &Path, cwd: &Path, pwd: &str) -> String {
    let pwd = Path::new(pwd.trim_end_matches('/'));
    if pwd != cwd && pwd.is_dir() {
        let same = fs::metadata(pwd)
            .ok()
            .zip(fs::metadata(cwd).ok())
            .is_some_and(|(a, b)| a.dev() == b.dev() && a.ino() == b.ino());
        if same
            || pwd
                .strip_prefix(home)
                .is_ok_and(|rel| !rel.as_os_str().is_empty() && cwd.ends_with(rel))
        {
            return pwd.display().to_string();
        }
    }
    cwd.display().to_string()
}
fn pi_ids(dir: &Path, cwd: &str, processes: &[(i64, String)]) -> Vec<String> {
    let name = format!("--{}--", cwd.trim_matches('/').replace('/', "-"));
    let since = processes.iter().map(|x| x.0).min().unwrap_or_default() - 5;
    let mut files = vec![];
    for f in fs::read_dir(dir.join("sessions").join(name))
        .into_iter()
        .flatten()
        .flatten()
    {
        let path = f.path();
        let Ok(meta) = f.metadata() else { continue };
        if meta.mtime() < since || path.extension().is_none_or(|x| x != "jsonl") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|x| x.to_str()) else {
            continue;
        };
        let id = stem.split_once('_').map_or(stem, |(_, id)| id);
        files.push((meta.mtime(), meta.mtime_nsec(), id.to_string()));
    }
    files.sort_unstable_by(|a, b| b.cmp(a));
    let mut ids = files
        .into_iter()
        .take(processes.len())
        .map(|(_, _, id)| id)
        .collect::<Vec<_>>();
    for (_, hint) in processes {
        if ids.len() >= processes.len() {
            break;
        }
        if !hint.is_empty()
            && !ids
                .iter()
                .any(|id| hint.ends_with(id) || id.ends_with(hint))
        {
            ids.push(hint.clone())
        }
    }
    ids
}
type Group = (String, String, PathBuf, String);
async fn probe(root: &Path, home: &Path) -> Result<Value> {
    let up = fs::read_to_string(root.join("uptime"))?
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .parse::<f64>()? as u64;
    let mut found = vec![];
    let mut pis: BTreeMap<Group, Vec<(i64, String)>> = BTreeMap::new();
    let uid = unsafe { libc::getuid() };
    for entry in fs::read_dir(root)?.flatten() {
        let Ok(pid) = entry.file_name().into_string() else {
            continue;
        };
        if pid.parse::<u32>().is_err() {
            continue;
        }
        let p = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.uid() != uid
            || !["fd/0", "fd/1"]
                .iter()
                .any(|fd| fs::read_link(p.join(fd)).is_ok_and(|x| x.starts_with("/dev/pts")))
        {
            continue;
        }
        let args = argv(&p);
        let mut kind = command(&args);
        if !agent(kind) {
            continue;
        }
        let Some(parent) = parent_args(root, &p) else {
            continue;
        };
        let Ok(cwd) = fs::read_link(p.join("cwd")) else {
            continue;
        };
        let vars = fs::read(p.join("environ")).unwrap_or_default();
        let get = |key: &str| {
            vars.split(|b| *b == 0)
                .find_map(|entry| entry.strip_prefix(key.as_bytes())?.strip_prefix(b"="))
                .and_then(|v| std::str::from_utf8(v).ok())
                .unwrap_or("")
        };
        let cwd = workspace(home, &cwd, get("PWD"));
        let spec = get("REFLEX_HARNESS_PROFILE");
        let profile = spec
            .strip_suffix(']')
            .and_then(|v| v.split_once('['))
            .map(|(_, v)| v)
            .unwrap_or("");
        let mut hint = named(&args, kind)
            .or_else(|| named(&parent, kind))
            .unwrap_or("")
            .to_owned();
        if kind == "amp" || kind == "codex" && hint.is_empty() {
            let pane = match get("HC_TERMINAL_ID") {
                "" => get("HERDR_PANE_ID"),
                s => s,
            };
            if let Some(id) = core_session(home, pane, kind).await {
                hint = id
            }
        }
        let dir = |key: &str, default: &str| match get(key) {
            "" => home.join(default),
            s => PathBuf::from(s),
        };
        if kind == "pi"
            && (spec.starts_with("pi-fabric[")
                || fs::read_link(p.join("exe")).is_ok_and(|x| {
                    x.file_name()
                        .is_some_and(|n| n.as_encoded_bytes().starts_with(b"pi-fabric-tty-"))
                }))
        {
            kind = "pi-fabric"
        }
        match kind {
            "pi" | "pi-fabric" => {
                let adir = dir("PI_CODING_AGENT_DIR", ".pi/agent");
                pis.entry((kind.into(), profile.into(), adir, cwd))
                    .or_default()
                    .push((meta.mtime(), hint));
                continue;
            }
            "claude" => {
                let file = dir("CLAUDE_CONFIG_DIR", ".claude")
                    .join("sessions")
                    .join(format!("{pid}.json"));
                if let Some(v) = fs::read(file)
                    .ok()
                    .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                {
                    if let Some(id) = v["sessionId"].as_str().filter(|s| !s.is_empty()) {
                        hint = id.into()
                    }
                }
            }
            _ => {}
        }
        if !hint.is_empty() {
            found.push(json!({"kind":kind,"cwd":cwd,"session":hint,"profile":profile}))
        }
    }
    for ((kind, profile, dir, cwd), processes) in pis {
        for id in pi_ids(&dir, &cwd, &processes) {
            let mut row = json!({"kind":kind,"cwd":cwd,"session":id});
            if !profile.is_empty() {
                row["profile"] = json!(profile)
            }
            found.push(row);
        }
    }
    Ok(json!({"up":up,"agents":found}))
}
#[tokio::main(flavor = "current_thread")]
pub async fn run() -> Result<()> {
    let home = PathBuf::from(env::var("HOME")?);
    println!("{}", probe(Path::new("/proc"), &home).await?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};
    #[tokio::test]
    async fn cold_recovery() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = temp.path();
        let root = home.join("proc");
        let cli = home.join(".local/bin/herdr-core");
        fs::create_dir_all(cli.parent().unwrap())?;
        fs::write(
            &cli,
            r#"#!/bin/sh
[ "$1" = get ] && [ "$2" = t1 ] || exit 1
echo '{"labels":{"reflex.kind":"amp","reflex.session":"T-abc"}}'
"#,
        )?;
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700))?;
        let workspace = home.join("work");
        fs::create_dir(&workspace)?;
        for (i, (command, spec, parent)) in [
            ("amp threads continue T-123", "amp[tom]", 1),
            ("amp threads continue T-234", "amp[tom]", 1),
            ("codex --no-alt-screen resume codex1", "codex[tom]", 1),
            ("codex resume --last", "codex[tom]", 1),
            ("node /bin/claude --resume old", "claude[tom]", 1),
            ("pi --session fallback", "", 1),
            ("pi --session fabric", "pi-fabric[tom]", 1),
            ("codex resume nested", "codex[tom]", 11),
            ("pi-fabric-tty-foo --session fabric2", "pi-fabric[other]", 1),
        ]
        .iter()
        .enumerate()
        {
            let p = root.join((i + 11).to_string());
            fs::create_dir_all(p.join("fd"))?;
            symlink("/dev/null", p.join("fd/0"))?;
            symlink("/dev/pts/7", p.join("fd/1"))?;
            fs::write(p.join("cmdline"), command.replace(' ', "\0"))?;
            fs::write(p.join("stat"), format!("X (test) S {parent}"))?;
            symlink("/retired/home/work", p.join("cwd"))?;
            fs::write(
                p.join("environ"),
                format!(
                    "HC_TERMINAL_ID=t{}\0REFLEX_HARNESS_PROFILE={spec}\0PWD={}",
                    i + 1,
                    workspace.display()
                ),
            )?;
        }
        fs::write(root.join("uptime"), "800.99 900")?;
        let claude = home.join(".claude/sessions");
        fs::create_dir_all(&claude)?;
        fs::write(claude.join("15.json"), r#"{"sessionId":"actual"}"#)?;
        let rows = probe(&root, home).await?;
        assert_eq!(rows["up"], 800);
        let mut sessions = vec![];
        for row in rows["agents"].as_array().unwrap() {
            assert_eq!(row["cwd"], workspace.to_str().unwrap());
            sessions.push((
                row["kind"].as_str().unwrap(),
                row["session"].as_str().unwrap(),
                row["profile"].as_str().unwrap_or(""),
            ));
        }
        sessions.sort();
        assert_eq!(
            sessions,
            vec![
                ("amp", "T-234", "tom"),
                ("amp", "T-abc", "tom"),
                ("claude", "actual", "tom"),
                ("codex", "codex1", "tom"),
                ("pi", "fallback", ""),
                ("pi-fabric", "fabric", "tom"),
                ("pi-fabric", "fabric2", "other")
            ]
        );
        let dir = home.join("sessions/--tmp-foo--");
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("date_id.jsonl"), "")?;
        assert_eq!(
            pi_ids(home, "/tmp/foo", &[(0, "id".into()), (0, "next".into())]),
            vec!["id", "next"]
        );
        Ok(())
    }
}
