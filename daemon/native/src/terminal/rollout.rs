//! Recover a Codex session only when the foreground Codex process has
//! exactly one open rollout within the selected profile.
use super::*;
use std::{
    collections::HashSet,
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::Instant,
};
use tokio::process::Command;
type Files = HashMap<String, (Instant, String)>;
static CACHE: LazyLock<Mutex<Files>> = LazyLock::new(Default::default);

fn unique(files: &str, root: &str) -> Option<String> {
    static PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)^\d{4}/\d{2}/\d{2}/rollout-[^/]+-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$").unwrap()
    });
    let ids: HashSet<_> = files
        .lines()
        .filter_map(|l| {
            let rest = l.strip_prefix('n')?.strip_prefix(root)?.strip_prefix('/')?;
            Some(PATTERN.captures(rest)?.get(1)?.as_str())
        })
        .collect();
    if ids.len() == 1 {
        ids.into_iter().next().map(str::to_string)
    } else {
        None
    }
}
async fn find(pid: u64, dir: &str) -> Option<String> {
    let root = tokio::fs::canonicalize(format!("{dir}/sessions"))
        .await
        .ok()?;
    let mut child = Command::new("/usr/sbin/lsof")
        .args(["-nP", "-a", "-p", &pid.to_string(), "-Fpcn"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut listing = String::new();
    child
        .stdout
        .take()?
        .take(524289)
        .read_to_string(&mut listing)
        .await
        .ok()?;
    if listing.len() > 524288
        || !child.wait().await.ok()?.success()
        || !listing.starts_with(&format!("p{pid}\nccodex\n"))
    {
        return None;
    }
    unique(&listing, root.to_str()?)
}
pub(super) async fn recover(agent: &Value, t: &Value, allow_cached: bool) -> String {
    let pid = num(&t["foreground"]["pid"]);
    let profile = text(agent, "profile");
    if pid == 0 || (!profile.is_empty() && !simple(profile)) {
        return String::new();
    }
    let home = env::var("HOME").unwrap_or_default();
    let dir = if profile.is_empty() {
        format!("{home}/.codex")
    } else {
        format!("{home}/.reflex/profiles/codex/{profile}/codex")
    };
    let key = json!([dir, pid, t["created_ms"], agent["status"]]).to_string();
    if allow_cached {
        let mut cache = CACHE.lock().unwrap();
        cache.retain(|_, (expiry, _)| *expiry > Instant::now());
        if let Some((_, id)) = cache.get(&key) {
            return id.clone();
        }
    }
    let id = timeout(Duration::from_secs(1), find(pid, &dir))
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let ttl = if id.is_empty() { 5 } else { 60 };
    CACHE
        .lock()
        .unwrap()
        .insert(key, (Instant::now() + Duration::from_secs(ttl), id.clone()));
    id
}
#[test]
fn unambiguous_only() {
    let id = "aa000001-00bb-4eee-a123-123456789abc";
    let a = format!("n/root/2026/10/01/rollout-time-{id}.jsonl");
    assert_eq!(unique(&a, "/root").as_deref(), Some(id));
    assert!(unique(&a, "/roo").is_none());
    assert!(unique(&format!("{a}\n{}", a.replace("aa00", "bb00")), "/root").is_none())
}
