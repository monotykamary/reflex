//! Read-only folder index for routing. Exclude generated trees and symlinks.
//! Git metadata is collected once per project, including for parent summaries.
use anyhow::Result;
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};
type Paths = BTreeSet<PathBuf>;
fn clean(s: &str, n: usize) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(n)
        .collect()
}
fn describe(p: &Path) -> String {
    for name in [
        "package.json",
        "Cargo.toml",
        "pyproject.toml",
        "README.md",
        "readme.md",
        "README",
        "README.rst",
    ] {
        let Ok(file) = fs::File::open(p.join(name)) else {
            continue;
        };
        let readme = name.to_ascii_lowercase().starts_with("readme");
        for l in BufReader::new(file)
            .lines()
            .map_while(Result::ok)
            .take(if readme { 60 } else { 4096 })
        {
            let l = l.trim();
            if readme {
                if l.is_empty()
                    || ["#", "![", "<", "[![", "---", "===", "```", ">"]
                        .iter()
                        .any(|s| l.starts_with(s))
                {
                    continue;
                }
                let re = regex::Regex::new(r"\[([^\]]*)\]\([^)]*\)").unwrap();
                return clean(&re.replace_all(l, "$1").replace(['*', '_', '`'], ""), 200);
            } else if let Some((key, value)) = l.split_once([':', '=']) {
                if key.trim().trim_matches('"') == "description" {
                    let d = clean(value.trim().trim_end_matches(',').trim_matches('"'), 200);
                    if !d.is_empty() {
                        return d;
                    }
                }
            }
        }
    }
    String::new()
}
fn walk(path: &Path, depth: usize, out: &mut Paths) {
    if depth == 0 {
        return;
    }
    if path.join(".git").exists() {
        out.insert(path.to_owned());
    }
    if depth == 1 {
        return;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|f| f.is_dir()) {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.')
            || matches!(
                name.as_ref(),
                "node_modules"
                    | "vendor"
                    | "target"
                    | "dist"
                    | "build"
                    | "Pods"
                    | "DerivedData"
                    | "archive"
                    | "archived"
            )
        {
            continue;
        }
        walk(&entry.path(), depth - 1, out);
    }
}
fn basename(p: &Path) -> String {
    p.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
}
fn mtime(p: &Path) -> u64 {
    fs::metadata(p)
        .and_then(|m| m.modified())
        .unwrap_or_else(|_| SystemTime::now())
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn contents(p: impl AsRef<Path>) -> String {
    fs::read_to_string(p).unwrap_or_default()
}
fn info(p: &Path) -> (u64, String, String, String) {
    let mut at = mtime(p);
    let mut recent = vec![];
    let mut branch = String::new();
    if p.join(".git").exists() {
        if let Ok(log) = Command::new("git")
            .arg("-C")
            .arg(p)
            .args(["log", "-3", "--format=%ct%x09%s;"])
            .output()
        {
            for (i, line) in String::from_utf8_lossy(&log.stdout).lines().enumerate() {
                if let Some((ts, subject)) = line.split_once('\t') {
                    if i == 0 {
                        at = ts.parse().unwrap_or(at)
                    }
                    recent.push(subject.to_string())
                }
            }
        }
        let head = contents(p.join(".git/HEAD"));
        if head.starts_with("ref:") {
            branch = head.trim().rsplit('/').next().unwrap_or_default().into()
        }
    }
    (at, branch, describe(p), clean(&recent.join(" "), 240))
}
fn read_env(k: &str) -> String {
    env::var_os(k).map(contents).unwrap_or_default()
}
pub fn run(args: &[String]) -> Result<()> {
    let home = PathBuf::from(env::var_os("HOME").unwrap_or_default());
    let roots = env::split_paths(
        &env::var_os("REFLEX_ROOTS")
            .filter(|r| !r.is_empty())
            .unwrap_or_else(|| home.join("VCS").into_os_string()),
    )
    .collect::<Paths>();
    let mut repos = Paths::new();
    let mut dirs = Paths::new();
    let mut parents = BTreeMap::<PathBuf, Paths>::new();
    let mut uses = BTreeMap::<PathBuf, usize>::new();
    for l in read_env("REFLEX_USAGE").lines() {
        *uses.entry(l.into()).or_default() += 1
    }
    match args {
        [one, p] if one == "--one" => {
            dirs.insert(PathBuf::from(p.trim_end_matches("/.git")));
        }
        [parent, p, list] if parent == "--parent" => {
            let path = PathBuf::from(p);
            repos = contents(list)
                .lines()
                .map(PathBuf::from)
                .filter(|r| r.starts_with(&path))
                .collect();
            parents.insert(path, repos.clone());
        }
        [] => {
            let depth = env::var("REFLEX_SCAN_DEPTH")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(6);
            for root in &roots {
                walk(root, depth, &mut repos)
            }
            for p in &repos {
                for d in p.ancestors().skip(1) {
                    if d == home || roots.contains(d) {
                        break;
                    }
                    parents.entry(d.into()).or_default().insert(p.clone());
                }
            }
            parents.retain(|d, v| v.len() >= 2 && !repos.contains(d));
            let skip = parents
                .iter()
                .filter(|(d, v)| d.parent().and_then(|up| parents.get(up)) == Some(*v))
                .map(|(p, _)| p.clone())
                .collect::<Paths>();
            parents.retain(|k, _| !skip.contains(k));
            dirs = repos.clone();
            if let Some(data) = env::var_os("REFLEX_DATA") {
                for path in contents(PathBuf::from(data).join("sessions.tsv"))
                    .lines()
                    .filter_map(|l| l.split('\t').nth(2))
                    .map(PathBuf::from)
                {
                    if path.is_absolute() && path.is_dir() {
                        dirs.insert(path);
                    }
                }
            }
            dirs.extend(
                env::split_paths(&env::var_os("REFLEX_FOLDERS").unwrap_or_default())
                    .chain(read_env("REFLEX_FOLDERS_FILE").lines().map(PathBuf::from))
                    .filter(|p| p.is_dir()),
            );
        }
        _ => anyhow::bail!("scan [--one PATH | --parent PATH LIST]"),
    }
    let all: Vec<_> = repos.union(&dirs).cloned().collect();
    let mut details = BTreeMap::new();
    std::thread::scope(|scope| {
        let workers: Vec<_> = all
            .chunks(all.len().div_ceil(8).max(1))
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|p| (p.clone(), info(p)))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        for task in workers {
            details.extend(task.join().unwrap())
        }
    });
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let emit = |p: &Path, at: u64, b: &str, d: &str, r: &str| {
        let path = p.to_string_lossy();
        if !path.contains(['\n', '\r', '\t']) {
            println!(
                "{path}\t{}\t{}\t{b}\t{}\t{d}\t{r}",
                basename(p),
                (now as i64 - at as i64) / 3600,
                uses.get(p).copied().unwrap_or(0)
            );
        }
    };
    for (p, held) in parents {
        dirs.remove(&p);
        let n = held.len();
        let mut names = held
            .iter()
            .map(|r| basename(r))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .take(8)
            .collect::<Vec<_>>()
            .join(", ");
        if n > 8 {
            names += &format!(" and {} more", n - 8)
        }
        let prefix = if n > 12 { "A collection of" } else { "Holds" };
        let at = held
            .iter()
            .map(|r| details[r].0)
            .max()
            .unwrap_or_else(|| mtime(&p));
        emit(
            &p,
            at,
            "",
            &format!("{prefix} {n} repositories: {names}."),
            "",
        );
    }
    for p in dirs {
        let (at, b, d, r) = &details[&p];
        emit(&p, *at, b, d, r)
    }
    Ok(())
}
