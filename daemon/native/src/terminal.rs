//! Native herdr-core and legacy herdr transports. A core address always goes
//! to the local core, even when it names a remote machine.
use anyhow::{anyhow, bail, ensure, Result};
use serde_json::{json, Value};
use std::{collections::HashMap, env, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    time::timeout,
};
#[path = "terminal/continuity.rs"]
mod continuity;
#[path = "terminal/fallback.rs"]
mod fallback;
pub(crate) use fallback::use_legacy;
#[path = "terminal/herdr.rs"]
mod legacy_stream;
#[path = "terminal/paint.rs"]
pub(crate) mod paint;
#[path = "terminal/rollout.rs"]
mod rollout;
#[path = "terminal/stream.rs"]
pub(crate) mod stream;
#[path = "terminal/tickets.rs"]
pub mod tickets;
pub use stream::websocket;

const MAX: u64 = 8 * 1024 * 1024;
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn num(v: &Value) -> u64 {
    v.as_u64()
        .or_else(|| v.as_str()?.parse().ok())
        .unwrap_or_default()
}
fn first<'a>(v: &[&'a str]) -> &'a str {
    v.iter()
        .copied()
        .find(|s| !s.is_empty())
        .unwrap_or_default()
}
fn data_dir() -> String {
    env::var("REFLEX_DATA").unwrap_or_else(|_| {
        format!(
            "{}/Library/Application Support/Reflex",
            env::var("HOME").unwrap_or_default()
        )
    })
}
fn herdr() -> String {
    env::var("REFLEX_HERDR_SOCKET").unwrap_or_else(|_| {
        let mut dir = format!("{}/.config/herdr", env::var("HOME").unwrap_or_default());
        if let Ok(s) = env::var("HERDR_SESSION") {
            if !s.is_empty() {
                dir += &format!("/sessions/{s}")
            }
        }
        format!("{dir}/herdr.sock")
    })
}
async fn line(path: &str, request: Value, seconds: u64) -> Result<Value> {
    timeout(Duration::from_secs(seconds), async {
        let mut socket = UnixStream::connect(path).await?;
        let mut bytes = serde_json::to_vec(&request)?;
        bytes.push(b'\n');
        socket.write_all(&bytes).await?;
        let mut response = Vec::new();
        BufReader::new(socket.take(MAX + 1))
            .read_until(b'\n', &mut response)
            .await?;
        ensure!(response.len() as u64 <= MAX, "oversized socket reply");
        Ok(serde_json::from_slice(&response)?)
    })
    .await?
}
fn answer(mut reply: Value) -> Result<Value> {
    if let Some(v) = reply.get_mut("result") {
        return Ok(v.take());
    }
    let e = &reply["error"];
    bail!(
        "{}: {}",
        first(&[text(&e["data"], "kind"), text(e, "code"), "invalid reply"]),
        text(e, "message")
    )
}
pub async fn rpc(core: &str, method: &str, params: Value) -> Result<Value> {
    let seconds = match method {
        "terminal.run" => 30,
        "terminal.send" => 20,
        "terminal.kill" => 15,
        "terminal.read" | "terminal.get" => 3,
        "machine.exec" => num(&params["timeout"]).clamp(1, 600) + 5,
        _ => 10,
    };
    answer(
        line(
            core,
            json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}),
            seconds,
        )
        .await?,
    )
}
async fn link(method: &str, params: Value) -> Result<Value> {
    let path =
        env::var("REFLEX_LINK_SOCKET").unwrap_or_else(|_| format!("{}/link.sock", data_dir()));
    line(
        &path,
        json!({"method":method,"params":params}),
        match method {
            "window" | "activity" => 2,
            "wake" => 180,
            _ => 8,
        },
    )
    .await
}
type Times = std::sync::LazyLock<std::sync::Mutex<HashMap<String, std::time::Instant>>>;
static PAUSED: Times = Times::new(Default::default);
static ACTIVITY: Times = Times::new(Default::default);
pub fn pausing(name: &str, paused: bool) {
    let mut map = PAUSED.lock().unwrap();
    map.retain(|_, t| t.elapsed() < Duration::from_secs(180));
    if paused {
        map.insert(name.to_string(), std::time::Instant::now());
    } else {
        map.remove(name);
    }
}
fn activity(pane: &str) {
    let Some((name, _)) = pane.split_once('/') else {
        return;
    };
    if !simple(name) {
        return;
    }
    let mut active = ACTIVITY.lock().unwrap();
    active.retain(|_, t| t.elapsed() < Duration::from_secs(2));
    if !active.contains_key(name) {
        active.insert(name.to_owned(), std::time::Instant::now());
        let body = json!({"machine":name});
        tokio::spawn(async move {
            let _ = link("activity", body).await;
        });
    }
}
pub async fn wake(core: &str, name: &str, pane: Option<&str>) {
    if !simple(name) {
        return;
    }
    let paused = PAUSED
        .lock()
        .unwrap()
        .get(name)
        .is_some_and(|t| t.elapsed() < Duration::from_secs(180));
    let down = paused
        || timeout(Duration::from_secs(3), rpc(core, "machine.list", json!({})))
            .await
            .is_ok_and(|result| {
                result.is_ok_and(|v| {
                    v["machines"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|m| m["name"] == name && m["state"] != "connected")
                })
            });
    if !down
        || !link("wake", json!({"machine":name}))
            .await
            .is_ok_and(|v| v["ok"] == true)
    {
        return;
    }
    pausing(name, false);
    if let Some(pane) = pane.filter(|p| is_core(p)) {
        for _ in 0..32 {
            if rpc(core, "terminal.get", json!({"terminal":pane}))
                .await
                .is_ok()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await
        }
    }
}
pub(crate) async fn old(socket: &str, method: &str, params: Value) -> Result<Value> {
    answer(
        line(
            socket,
            json!({"id":"reflex","method":method,"params":params}),
            if method == "agent.start" { 50 } else { 10 },
        )
        .await?,
    )
}
fn known(kind: &str) -> bool {
    crate::capabilities::HARNESSES.contains(&kind)
        || matches!(
            kind,
            "droid" | "cursor-agent" | "copilot" | "qwen" | "aider" | "goose" | "crush" | "kimi"
        )
}
fn argv0(t: &Value) -> &str {
    t["argv"][0]
        .as_str()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim_start_matches('-')
}
pub(crate) fn shell(t: &Value) -> bool {
    matches!(
        argv0(&t["foreground"]),
        "bash" | "zsh" | "sh" | "fish" | "dash" | "ksh" | "tcsh" | "nu" | "login"
    ) && text(&t["status"], "app").is_empty()
}
pub(crate) fn kind(t: &Value) -> &str {
    let app = match text(&t["status"], "app") {
        "claude-code" => "claude",
        "codex-cli" => "codex",
        "antigravity" => "agy",
        k => k,
    };
    let explicit = first(&[text(&t["labels"], "reflex.kind"), app]);
    if !explicit.is_empty() {
        return explicit;
    }
    for name in [argv0(&t["foreground"]), argv0(t)] {
        if known(name) {
            return name;
        }
        if name.starts_with("pi-fabric-tty-") {
            return "pi-fabric";
        }
    }
    ""
}
// Labels travel with the terminal. A local pane ID needs the viewer's
// machine prefix when this snapshot came from a connected core.
pub(crate) fn apply_labels(t: &mut Value) {
    if !text(&t["labels"], "reflex.name").is_empty() {
        t["name"] = t["labels"]["reflex.name"].clone();
    }
    let parent = text(&t["labels"], "reflex.parent");
    if parent.is_empty() {
        return;
    }
    let prefix = text(t, "address")
        .rsplit_once('/')
        .map(|(m, _)| format!("{m}/"))
        .unwrap_or_default();
    t["parent"] = if parent == "-" {
        json!("")
    } else {
        json!(format!("{prefix}{parent}"))
    };
}
fn strip_title_glyph(raw: &str) -> (&str, &'static str) {
    let trimmed = raw.trim();
    if let Some((head, rest)) = trimmed.split_once(' ') {
        let rest = rest.trim_start();
        match head {
            "◐" | "◑" | "◓" | "◒" => return (rest, "working"),
            "✳" => return (rest, "idle"),
            _ => {
                let mut chars = head.chars();
                if matches!(chars.next(), Some('\u{2800}'..='\u{28FF}')) && chars.next().is_none() {
                    return (rest, "working");
                }
            }
        }
    }
    (trimmed, "unknown")
}

pub(super) fn clean_title(kind: &str, raw: &str, folder: &str) -> String {
    let sanitized: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let (mut title, _) = strip_title_glyph(&sanitized);
    match kind {
        "agy" => {
            if let Some((_, rest)) = title
                .split_once("Antigravity CLI · ")
                .or_else(|| title.split_once("Antigravity CLI - "))
                .or_else(|| title.split_once("Antigravity · "))
            {
                title = rest.trim();
            } else if title.eq_ignore_ascii_case("antigravity cli")
                || title.eq_ignore_ascii_case("antigravity")
                || title.ends_with(" · Antigravity CLI")
                || title.ends_with(" · Antigravity")
            {
                title = "";
            }
        }
        "codex" => {
            if !folder.is_empty() {
                if let Some(prefix) = title
                    .strip_suffix(folder)
                    .and_then(|p| p.strip_suffix(" | "))
                {
                    title = prefix.trim();
                }
            }
            if title.eq_ignore_ascii_case("codex")
                || title.eq_ignore_ascii_case("codex-cli")
                || (!folder.is_empty() && title == folder)
            {
                title = "";
            }
        }
        "claude" => {
            if title.eq_ignore_ascii_case("claude code") || title.eq_ignore_ascii_case("claude") {
                title = "";
            }
        }
        "pi" | "pi-fabric" => {
            if let Some(rest) = title
                .strip_prefix("π - ")
                .or_else(|| title.strip_prefix("π · "))
            {
                title = rest.trim();
                if !folder.is_empty() {
                    if title == folder {
                        title = "";
                    } else if let Some(prefix) = title
                        .strip_suffix(folder)
                        .and_then(|p| p.strip_suffix(" - "))
                    {
                        title = prefix.trim();
                    }
                }
            } else if title == "π" {
                title = "";
            }
        }
        "opencode" => {
            for prefix in ["OC | ", "OpenCode | ", "OpenCode · ", "OpenCode - "] {
                if let Some(rest) = title.strip_prefix(prefix) {
                    title = rest.trim();
                    break;
                }
            }
            if title.eq_ignore_ascii_case("opencode")
                || title.eq_ignore_ascii_case("oc")
                || title.starts_with("New session - ")
            {
                title = "";
            }
        }
        "amp" => {
            for prefix in ["Amp - ", "Amp · ", "Amp | "] {
                if let Some(rest) = title.strip_prefix(prefix) {
                    title = rest.trim();
                    break;
                }
            }
            if title.eq_ignore_ascii_case("amp") {
                title = "";
            }
        }
        _ => {}
    }
    title.to_owned()
}

struct CachedTitle {
    kind: String,
    created_ms: u64,
    session: String,
    title: String,
}
static LAST_TITLES: std::sync::LazyLock<std::sync::Mutex<HashMap<String, CachedTitle>>> =
    std::sync::LazyLock::new(Default::default);

fn resolve_title(
    pane: &str,
    kind: &str,
    created_ms: u64,
    session: &str,
    live: String,
) -> String {
    if pane.is_empty() {
        return live;
    }
    let mut map = LAST_TITLES.lock().unwrap();
    if !live.is_empty() {
        map.insert(
            pane.to_owned(),
            CachedTitle {
                kind: kind.to_owned(),
                created_ms,
                session: session.to_owned(),
                title: live.clone(),
            },
        );
        return live;
    }
    if let Some(entry) = map.get(pane) {
        if entry.kind == kind
            && (entry.created_ms == 0 || created_ms == 0 || entry.created_ms == created_ms)
            && (entry.session.is_empty() || session.is_empty() || entry.session == session)
        {
            return entry.title.clone();
        }
    }
    String::new()
}

fn clear_cached_title(pane: &str) {
    if !pane.is_empty() {
        LAST_TITLES.lock().unwrap().remove(pane);
    }
}

fn prune_cached_titles(raw: &[Value]) {
    let live: std::collections::HashSet<&str> = raw.iter().map(|t| text(t, "address")).collect();
    LAST_TITLES
        .lock()
        .unwrap()
        .retain(|pane, _| live.contains(pane.as_str()));
}

fn agent(t: &Value) -> Value {
    let pane = text(t, "address");
    let k = kind(t);
    let cwd = first(&[text(&t["foreground"], "cwd"), text(t, "cwd")]);
    let folder = cwd.rsplit('/').next().unwrap_or("");
    let (window_raw, glyph) = strip_title_glyph(text(t, "title"));
    let status_title = clean_title(k, text(&t["status"], "title"), folder);
    let window_title = clean_title(k, window_raw, folder);
    let live_title = if !status_title.is_empty() {
        status_title
    } else {
        window_title
    };
    let created_ms = num(&t["created_ms"]);
    let session = text(&t["labels"], "reflex.session");
    let title = resolve_title(pane, k, created_ms, session, live_title);
    let status = match text(&t["status"], "state") {
        "error" | "finished" | "done" => "done",
        s @ ("working" | "idle" | "blocked") => s,
        _ if k == "claude" => glyph,
        _ => "unknown",
    };
    json!({"pane":pane,"name":first(&[text(t,"name"),pane]),"kind":k,"status":status,"blockKind":text(&t["status"],"kind"),
 "cwd":cwd,"title":title,"seq":num(&t["status_ms"])%1_000_000_000,
 "createdAtMs":created_ms,"session":session,"parent":text(t,"parent"),"profile":text(&t["labels"],"reflex.profile")})
}
// Root session IDs reported by local turn hooks (PreInvocation / Stop) before
// or instead of process-file inspection (e.g. agy --server or Linux).
struct HookSession {
    kind: String,
    created_ms: u64,
    session: String,
}
static HOOK_SESSIONS: std::sync::LazyLock<std::sync::Mutex<HashMap<String, HookSession>>> =
    std::sync::LazyLock::new(Default::default);

pub(crate) fn record_hook_session(pane: &str, kind: &str, created_ms: u64, session: &str) {
    if pane.is_empty() || pane.contains('/') || kind.is_empty() || !simple(session) {
        return;
    }
    HOOK_SESSIONS.lock().unwrap().insert(
        pane.to_owned(),
        HookSession {
            kind: kind.to_owned(),
            created_ms,
            session: session.to_owned(),
        },
    );
}

fn clear_hook_session(pane: &str) {
    if !pane.is_empty() {
        HOOK_SESSIONS.lock().unwrap().remove(pane);
    }
}

fn hook_session(pane: &str, kind: &str, created_ms: u64) -> String {
    let map = HOOK_SESSIONS.lock().unwrap();
    let Some(entry) = map.get(pane) else {
        return String::new();
    };
    if entry.kind == kind && (entry.created_ms == 0 || created_ms == 0 || entry.created_ms == created_ms) {
        entry.session.clone()
    } else {
        String::new()
    }
}

// Mark a kept shell only after the foreground job is known. A replaced
// shell retains the old pid, which distinguishes restart from a normal exit.
// Returns true when this kept terminal currently holds a marked foreground agent.
async fn mark_shell(core: &str, t: &Value) -> bool {
    if text(t, "state") == "finished" {
        clear_hook_session(text(t, "address"));
        return false;
    }
    let pid = num(&t["pid"]);
    if t["keep"] != true || pid == 0 || num(&t["foreground"]["pid"]) == 0 {
        return false;
    }
    let previous = text(&t["labels"], "reflex.shell");
    let pid = pid.to_string();
    let next = if !shell(t) && !kind(t).is_empty() {
        pid.as_str()
    } else if previous == pid {
        ""
    } else {
        previous
    };
    if next != previous {
        let mut labels = json!({"reflex.shell": next});
        if next.is_empty() {
            clear_hook_session(text(t, "address"));
            clear_cached_title(text(t, "address"));
            if !text(&t["labels"], "reflex.session").is_empty() {
                labels["reflex.session"] = json!("");
            }
        }
        if rpc(
            core,
            "terminal.label",
            json!({"terminal":t["address"],"labels":labels}),
        )
        .await
        .is_err()
        {
            return false;
        }
    }
    next == pid
}
// A freshly listed pane may lack a label even when its process identifies
// the session. Use the same evidence for the rail and for ownership checks.
// Only the background poll may publish labels or reuse cached rollout IDs.
async fn recover_local_session(t: &Value, a: &mut Value, publish_to: Option<&str>, marked: bool) {
    if !text(a, "session").is_empty() || text(a, "pane").contains('/') {
        return;
    }
    let id = match text(a, "kind") {
        "claude" => {
            let pid = num(&t["foreground"]["pid"]);
            let profile = text(a, "profile");
            let mut found = String::new();
            if pid > 0 && (profile.is_empty() || simple(profile)) {
                let home = env::var("HOME").unwrap_or_default();
                let mut dirs = if profile.is_empty() {
                    vec![format!("{home}/.claude")]
                } else {
                    vec![format!("{home}/.reflex/profiles/claude/{profile}/claude")]
                };
                if profile.is_empty() {
                    if let Ok(mut entries) =
                        tokio::fs::read_dir(format!("{home}/.reflex/profiles/claude")).await
                    {
                        while let Ok(Some(entry)) = entries.next_entry().await {
                            if let Some(name) = entry.file_name().to_str().filter(|s| simple(s)) {
                                dirs.push(format!("{home}/.reflex/profiles/claude/{name}/claude"));
                            }
                        }
                    }
                }
                for dir in dirs {
                    if let Ok(raw) = tokio::fs::read(format!("{dir}/sessions/{pid}.json")).await {
                        if let Ok(record) = serde_json::from_slice::<Value>(&raw) {
                            let id = text(&record, "sessionId");
                            if !id.is_empty() {
                                found = id.to_owned();
                                break;
                            }
                        }
                    }
                }
            }
            if found.is_empty() {
                found = hook_session(text(a, "pane"), "claude", num(&t["created_ms"]));
            }
            found
        }
        "codex" => {
            let mut found = if cfg!(target_os = "macos") {
                rollout::recover(a, t, publish_to.is_some()).await
            } else {
                String::new()
            };
            if found.is_empty() {
                found = hook_session(text(a, "pane"), "codex", num(&t["created_ms"]));
            }
            found
        }
        "agy" => {
            let mut found = if cfg!(target_os = "macos") {
                rollout::recover_agy(a, t, publish_to.is_some()).await
            } else {
                String::new()
            };
            if found.is_empty() {
                found = hook_session(text(a, "pane"), "agy", num(&t["created_ms"]));
            }
            found
        }
        k if !k.is_empty() => hook_session(text(a, "pane"), k, num(&t["created_ms"])),
        _ => String::new(),
    };
    if id.is_empty() {
        return;
    }
    a["session"] = json!(id);
    // Only the owning Mac can inspect local PID/file records. Share the
    // identity with peers for direct agents and marked kept shells (mark_shell
    // clears reflex.session when a kept shell returns to the prompt).
    let publishable = t["keep"] == false || marked;
    if let Some(core) = publish_to.filter(|_| publishable && simple(&id)) {
        let _ = rpc(
            core,
            "terminal.label",
            json!({"terminal":t["address"],"labels":{"reflex.session":id}}),
        )
        .await;
    }
}

async fn recover_local_title(a: &mut Value, allow_cached: bool) {
    if !text(a, "title").is_empty()
        || text(a, "pane").contains('/')
        || text(a, "kind") != "agy"
        || text(a, "session").is_empty()
    {
        return;
    }
    let title = rollout::recover_agy_title(a, allow_cached).await;
    if !title.is_empty() {
        a["title"] = json!(title);
    }
}

/// Recheck ownership on the selected backend without collecting screens.
pub(crate) async fn session_snapshot(core: &str, host: &str) -> Result<(Vec<Value>, bool)> {
    if use_legacy(core, host).await {
        return Ok((fallback::agents(host).await?, true));
    }
    let snapshot = rpc(core, "terminal.list", json!({"all":true})).await?;
    let terminals = snapshot["terminals"]
        .as_array()
        .ok_or_else(|| anyhow!("missing terminal list"))?;
    // Connectivity and ownership must describe the same instant. A later
    // machine.list could see a reconnect after an incomplete terminal.list.
    let connected = host.is_empty()
        || snapshot["machines"].as_array().is_some_and(|ms| {
            ms.iter()
                .any(|m| m["name"] == host && m["state"] == "connected")
        });
    let mut owners = Vec::new();
    for t in terminals.iter().filter(|t| {
        t["state"] != "finished"
            && (!shell(t)
                || (!kind(t).is_empty()
                    && text(&t["labels"], "reflex.shell").is_empty()
                    && num(&t["foreground"]["pid"]) == 0))
    }) {
        let mut a = agent(t);
        if host.is_empty() {
            recover_local_session(t, &mut a, None, false).await;
        }
        owners.push(a);
    }
    Ok((owners, connected))
}

pub async fn agents_with_children(core: &str) -> Result<(Vec<Value>, Vec<Value>)> {
    let mut raw = vec![];
    let backend = env::var("REFLEX_BACKEND").unwrap_or_default();
    let mut out = Vec::new();
    let mut error = None;
    if backend != "herdr" {
        match rpc(core, "terminal.list", json!({"all":true})).await {
            Ok(mut list) => {
                if let Value::Array(xs) = list["terminals"].take() {
                    raw = xs;
                }
                prune_cached_titles(&raw);
                for t in &mut raw {
                    apply_labels(t);
                    let marked = mark_shell(core, t).await;
                    if text(t, "state") != "finished" && !shell(t) && !kind(t).is_empty() {
                        let mut a = agent(t);
                        recover_local_session(t, &mut a, Some(core), marked).await;
                        recover_local_title(&mut a, true).await;
                        out.push(a)
                    }
                }
            }
            Err(e) => error = Some(e),
        }
    }
    let mut tunnels = fallback::tunnels().await;
    if backend == "herdr" || tokio::fs::try_exists(herdr()).await.unwrap_or(false) {
        tunnels.push(String::new());
    }
    for result in futures_util::future::join_all(tunnels.iter().map(|m| fallback::agents(m))).await
    {
        match result {
            Ok(mut legacy) => {
                out.append(&mut legacy);
                error = None;
            }
            Err(e) if backend == "herdr" && out.is_empty() => error = Some(e),
            Err(_) => {}
        }
    }
    if let Some(e) = error {
        return Err(e);
    }
    // Fetch blocked frames concurrently without stalling the poller on each pane.
    use futures_util::{stream, StreamExt};
    stream::iter(out.iter_mut().filter(|a| a["status"] == "blocked"))
        .for_each_concurrent(8, |a| async move {
            let read = api(
                core,
                "/api/pane",
                &json!({"pane":a["pane"],"source":"visible"}),
            )
            .await;
            if let Ok(r) = read {
                a["screen"] = json!(text(&r, "text"));
            }
        })
        .await;
    Ok((out, raw))
}
fn stopped(list: &Value) -> Vec<Value> {
    let Some(all) = list["terminals"].as_array() else {
        return vec![];
    };
    all.iter()
        .filter_map(|t| {
            let why = match (text(t, "state"), text(t, "reason")) {
                (
                    "finished",
                    reason @ ("stopped_by_restart" | "server_stop" | "holder_lost"
                    | "host_shutdown" | "signaled"),
                ) => reason,
                ("finished", _) => return None,
                _ if shell(t)
                    && !text(&t["labels"], "reflex.shell").is_empty()
                    && num(&t["labels"]["reflex.shell"]) != num(&t["pid"]) =>
                {
                    "restart"
                }
                _ => return None,
            };
            let mut a = agent(t);
            let session = text(&a, "session");
            let name = text(t, "name");
            if kind(t).is_empty()
                || all.iter().any(|x| {
                    let other = text(&x["labels"], "reflex.session");
                    text(x, "state") != "finished"
                        && x["address"] != t["address"]
                        && ((!name.is_empty() && name == text(x, "name"))
                            || (!session.is_empty()
                                && !other.is_empty()
                                && crate::identity::same(session, other)))
                })
            {
                return None;
            }
            a["why"] = json!(why);
            a["at"] = json!(num(&t["finished_ms"]).to_string());
            Some(a)
        })
        .collect()
}
fn simple(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
fn key(k: &str) -> String {
    match k {
        "escape" => "esc".into(),
        "return" => "enter".into(),
        _ => k.replace('-', "+"),
    }
}
pub(crate) fn is_core(pane: &str) -> bool {
    !pane.is_empty() && !pane.contains(':')
}
pub(crate) fn address<'a>(
    core: &str,
    herdr: &str,
    dir: &str,
    pane: &'a str,
) -> Result<(String, &'a str)> {
    if is_core(pane) {
        return Ok((core.into(), pane));
    }
    let (socket, id) = if let Some((machine, id)) = pane.split_once('/') {
        ensure!(simple(machine), "invalid machine");
        (format!("{dir}/{machine}.sock"), id)
    } else {
        (herdr.into(), pane)
    };
    Ok((socket, id))
}
fn legacy_address(pane: &str) -> Result<(String, &str)> {
    address("", &herdr(), &format!("{}/machines", data_dir()), pane)
}
async fn legacy(path: &str, pane: &str, b: &Value) -> Result<Value> {
    let (socket, id) = legacy_address(pane)?;
    if path == "/api/term" {
        let dims = stream::size(num(&b["cols"]), num(&b["rows"]), (80, 24));
        let held = legacy_stream::control(
            &socket,
            id,
            dims,
            b["take"] == true || b["take"] == "true",
            b,
        )
        .await?;
        return Ok(json!({"ok":true,"held":held}));
    }
    let msg = text(b, "text");
    let (method, params, done) = match path {
        "/api/pane" => {
            let ansi = text(b, "format") == "ansi";
            let r=old(&socket,"pane.read",json!({"pane_id":id,"source":first(&[text(b,"source"),"recent_unwrapped"]),"lines":num(&b["lines"]),"format":if ansi{"ansi"}else{"text"},"strip_ansi":!ansi})).await?;
            return Ok(json!({"ok":true,"text":text(&r["read"],"text")}));
        }
        "/api/send" => ("agent.prompt", json!({"target":id,"text":msg}), "sent"),
        "/api/text" => ("pane.send_text", json!({"pane_id":id,"text":msg}), "typed"),
        "/api/keys" => (
            "pane.send_keys",
            json!({"pane_id":id,"keys":text(b,"key").split_whitespace().collect::<Vec<_>>()}),
            "pressed",
        ),
        "/api/close" => ("pane.close", json!({"pane_id":id}), "closed"),
        _ => bail!("unsupported legacy operation"),
    };
    old(&socket, method, params).await?;
    Ok(json!({"ok":true,"text":done}))
}
pub async fn api(core: &str, path: &str, b: &Value) -> Result<Value> {
    let pane = first(&[text(b, "pane"), text(b, "id")]);
    if path == "/api/sessions" {
        return sessions(b).await;
    }
    if path == "/api/stopped" {
        let list = rpc(core, "terminal.list", json!({"all":true})).await?;
        let mut items = stopped(&list);
        for a in &mut items {
            recover_local_title(a, true).await;
        }
        return Ok(json!({"ok":true,"stopped":items}));
    }
    if matches!(path, "/api/resume" | "/api/spawn") {
        return launch(core, b, path == "/api/resume").await;
    }
    ensure!(!pane.is_empty(), "missing pane");
    if matches!(path, "/api/send" | "/api/text" | "/api/keys") {
        if let Some((name, _)) = pane.split_once('/') {
            wake(core, name, Some(pane)).await;
            activity(pane)
        }
    }
    if !is_core(pane) {
        return legacy(path, pane, b).await;
    }
    let p = json!({"terminal":pane});
    let result=match path{
 "/api/pane"=>{
 if text(b,"format")=="ansi"{return link("screen",p).await}
 let lines=if text(b,"source")=="visible"{0}else if b["lines"].is_null(){120}else{num(&b["lines"]).min(100000)};
 let r=rpc(core,"terminal.read",json!({"terminal":pane,"lines":lines})).await?;
 return Ok(json!({"ok":true,"text":text(&r,"text")}))
 },
 "/api/send"=>{
 let t=rpc(core,"terminal.get",p).await?;
 if matches!(kind(&t),"claude"|"pi"|"pi-fabric"){ensure!(!text(&t["status"],"state").is_empty(),"agent_not_ready: it has not said it is ready yet")}
 rpc(core,"terminal.send",json!({"terminal":pane,"text":text(b,"text")})).await?;"sent"},
 "/api/keys"=>{let keys:Vec<_>=text(b,"key").split_whitespace().map(key).collect();
 rpc(core,"terminal.keys",json!({"terminal":pane,"keys":keys})).await?;"pressed"},
 "/api/text"=>{let r=link("type",json!({"terminal":pane,"text":text(b,"text")})).await?;
 ensure!(r["ok"]==true,"{}",text(&r,"error"));"typed"},
 "/api/close"=>{rpc(core,"terminal.kill",p.clone()).await?;let _=rpc(core,"terminal.rm",p).await;"closed"},
 "/api/term"=>return link("control",json!({"terminal":pane,"cols":num(&b["cols"]),"rows":num(&b["rows"]),"take":b["take"]==true||b["take"]=="true","scroll":text(b,"scroll"),"n":num(&b["n"])})).await,
 _=>bail!("unsupported terminal operation")
 };
    Ok(json!({"ok":true,"text":result}))
}
async fn sessions(b: &Value) -> Result<Value> {
    let path = format!("{}/sessions.tsv", data_dir());
    let mut data = String::new();
    if let Ok(f) = tokio::fs::File::open(path).await {
        f.take(MAX).read_to_string(&mut data).await?;
    }
    let search = text(b, "q").to_lowercase();
    let sessions:Vec<_>=data.lines().filter(|s|s.to_lowercase().contains(&search)).filter_map(|s|{
 let fields:Vec<_>=s.split('\t').collect();
 if fields.len()<7{return None}
 let mut v=json!({"agent":fields[0],"id":fields[1],"cwd":fields[2],"title":fields[3],"last":fields[4],"ageHours":fields[5].parse::<u32>().unwrap_or_default(),"state":fields[6]});
 if fields.len()>7&&!fields[7].is_empty(){v["profile"]=json!(fields[7])}
 Some(v)
 }).collect();
    Ok(json!({"ok":true,"sessions":sessions}))
}
fn resume_args<'a>(kind: &str, mode: &str, id: &'a str) -> Vec<&'a str> {
    match (kind, mode) {
        ("amp", m) => vec![
            "threads",
            "continue",
            if m == "continue" { "--last" } else { id },
        ],
        ("codex", "continue") => vec!["resume", "--last"],
        (_, "continue") => vec!["--continue"],
        ("codex", _) => vec!["resume", id],
        ("agy", _) => vec!["--conversation", id],
        ("claude", "attach") => vec!["attach", id],
        ("claude", "fork") => vec!["--resume", id, "--fork-session"],
        ("pi" | "pi-fabric", "fork") => vec!["--fork", id],
        ("pi" | "pi-fabric" | "opencode", _) => vec!["--session", id],
        _ => vec!["--resume", id],
    }
}
pub(crate) fn launch_params(b: &Value, resume: bool) -> Result<Value> {
    let fallback = env::var("REFLEX_HARNESS").unwrap_or_else(|_| "claude".into());
    let spec = first(&[text(b, "kind"), &fallback]);
    let (kind, inline) = spec
        .strip_suffix(']')
        .and_then(|s| s.split_once('['))
        .unwrap_or((spec, ""));
    ensure!(known(kind), "unknown harness");
    let raw = text(b, "cwd");
    let (machine, cwd) = if raw.starts_with('/') {
        ("", raw)
    } else {
        raw.split_once(':').unwrap_or(("", raw))
    };
    ensure!(machine.is_empty() || simple(machine), "invalid machine");
    let profile = first(&[
        text(b, "profile"),
        if machine.is_empty() || !text(b, "kind").is_empty() {
            inline
        } else {
            ""
        },
    ]);
    ensure!(profile.is_empty() || simple(profile), "invalid profile");
    let alias = if profile.is_empty() && !resume {
        kind.into()
    } else {
        format!("{kind}[{profile}]")
    };
    let mut args = Vec::<String>::new();
    let session = if resume {
        text(b, "session").to_owned()
    } else if matches!(kind, "pi" | "pi-fabric" | "claude") {
        uuid::Uuid::new_v4().to_string()
    } else {
        String::new()
    };
    if kind == "codex" {
        if !resume {
            args.push("--no-daemon".into())
        }
        args.push("--no-alt-screen".into())
    }
    if resume {
        let mode = text(b, "mode");
        ensure!(
            mode == "continue" || (!session.is_empty() && !session.starts_with('-')),
            "invalid session"
        );
        let id = session.as_str();
        let flags = resume_args(kind, mode, id);
        args.extend(flags.into_iter().map(str::to_owned));
    } else if !session.is_empty() {
        args.extend(["--session-id".into(), session.clone()])
    }
    let model = text(b, "model").trim();
    ensure!(
        model.is_empty()
            || (!model.starts_with('-')
                && model.len() <= 128
                && !model.contains(['\r', '\n', '\0'])),
        "invalid model"
    );
    if !model.is_empty()
        && !resume
        && matches!(kind, "claude" | "codex" | "agy" | "pi" | "pi-fabric")
    {
        args.extend(["--model".into(), model.to_owned()]);
    }
    let prompt = text(b, "text");
    if !prompt.trim().is_empty() && !(resume && b["mode"] == "attach") {
        match kind {
            "agy" => args.push("-i".into()),
            "amp" => args.push("--reflex-prompt".into()),
            _ if prompt.starts_with('-') => args.push("--".into()),
            _ => {}
        }
        args.push(prompt.into());
    }
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    let shell = if matches!(shell.rsplit('/').next(), Some("fish" | "nu")) {
        "/bin/sh"
    } else {
        &shell
    };
    let mut argv:Vec<String>=if machine.is_empty(){
 vec![shell,"-lic",r#""$@"; rc=$?; [ "$rc" -eq 75 ] && exit 75; exec "$0" -li"#,shell]
 }else{
 vec!["sh","-c",r#"s="${SHELL:-/bin/sh}"; case "${s##*/}" in fish|nu) s=/bin/sh;; esac; exec "$s" -lic '"$@"; rc=$?; [ "$rc" -eq 75 ] && exit 75; exec "$0" -li' "$s" "$@""#,"sh"]
 }.into_iter().map(str::to_owned).collect();
    if kind == "amp" {
        argv.extend(["reflex".into(), "profile".into(), "run".into(), alias])
    } else {
        argv.extend(["sh".into(),"-c".into(),r#"if command -v reflex >/dev/null 2>&1 && reflex profile ls >/dev/null 2>&1; then exec reflex profile run "$0" "$@"; else exec "${0%%[*}" "$@"; fi"#.into(),alias])
    }
    argv.extend(args);
    let mut params = json!({"name":format!("{}-{}",kind,&uuid::Uuid::new_v4().simple().to_string()[..8]),"cwd":cwd,"argv":argv,
 "labels":{"reflex.kind":kind},"env":{"TERM":"xterm-256color","COLORTERM":"truecolor","PI_CLIPBOARD_OSC52":"1"},"keep":true,"no_parent":true});
    if !machine.is_empty() {
        params["on"] = json!(machine)
    }
    if !session.is_empty() && b["mode"] != "fork" {
        if resume {
            params["env"]["REFLEX_RESUME_ID"] = json!(session);
        }
        params["labels"]["reflex.session"] = json!(session)
    }
    if !profile.is_empty() {
        params["labels"]["reflex.profile"] = json!(profile)
    }
    if !model.is_empty() {
        params["labels"]["reflex.model"] = json!(model)
    }
    if kind == "pi-fabric" {
        params["env"]["PI_FABRIC_WINDOW_ENV"] = json!("HC_*,HERDR_*,REFLEX_*,PI_CLIPBOARD_OSC52")
    }
    Ok(params)
}
async fn launch(core: &str, b: &Value, resume: bool) -> Result<Value> {
    let mut params = launch_params(b, resume)?;
    if use_legacy(core, text(&params, "on")).await {
        let args = if resume {
            resume_args(
                text(&params["labels"], "reflex.kind"),
                text(b, "mode"),
                text(b, "session"),
            )
        } else {
            vec![]
        };
        return fallback::start(&params, &args, text(b, "text")).await;
    }
    if params["on"].is_null() {
        let k = text(&params["labels"], "reflex.kind").to_owned();
        let key = match k.as_str() {
            "claude" => "CLAUDE_CONFIG_DIR",
            "codex" => "CODEX_HOME",
            "pi" | "pi-fabric" => "PI_CODING_AGENT_DIR",
            _ => "",
        };
        let mut profile = text(&params["labels"], "reflex.profile").to_string();
        let home = env::var("HOME").unwrap_or_default();
        let root = format!("{home}/.reflex/profiles");
        if !key.is_empty() && profile.is_empty() && !resume {
            if let Ok(defaults) = tokio::fs::read_to_string(format!("{root}/defaults")).await {
                for line in defaults.lines() {
                    let mut fields = line.split_whitespace();
                    if fields.next() != Some(k.as_str()) {
                        continue;
                    }
                    if let Some(name) = fields.next().filter(|s| simple(s)) {
                        if tokio::fs::try_exists(format!("{root}/{k}/{name}/{k}"))
                            .await
                            .unwrap_or(false)
                        {
                            profile = name.into()
                        }
                    }
                    break;
                }
            }
        }
        if !key.is_empty() && !profile.is_empty() && !home.is_empty() {
            params["env"][key] = json!(format!("{root}/{k}/{profile}/{k}"));
            params["env"]["REFLEX_HARNESS_PROFILE"] = json!(format!("{k}[{profile}]"));
            if text(&params["labels"], "reflex.profile").is_empty() {
                params["labels"]["reflex.profile"] = json!(profile);
            }
        }
    }
    wake(core, text(&params, "on"), None).await;
    let result = rpc(core, "terminal.run", params).await?;
    let addr = text(&result, "address");
    ensure!(!addr.is_empty(), "terminal.run omitted address");
    if resume && b["mode"] == "attach" && !text(b, "text").trim().is_empty() {
        timeout(Duration::from_secs(20), async {
            loop {
                let t = rpc(core, "terminal.get", json!({"terminal":addr})).await?;
                if !text(&t["status"], "state").is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            rpc(
                core,
                "terminal.send",
                json!({"terminal":addr,"text":b["text"]}),
            )
            .await
        })
        .await??;
    }
    Ok(json!({"ok":true,"pane":addr,"text":addr}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn classify() {
        let t = json!({"address":"box/t3","status":{"app":"claude-code"},"title":"◐ Running","created_ms":"1797868000000","status_ms":1797869120345u64});
        let a = agent(&t);
        assert_eq!(a["kind"], "claude");
        assert_eq!(a["title"], "Running");
        assert_eq!(a["seq"], 869120345);
        assert_eq!(a["createdAtMs"], 1797868000000i64);
        assert_eq!(a["status"], "working");
    }
    #[test]
    fn titles_across_harnesses() {
        // agy: status.title wins even when OSC window title is empty or prefixed.
        let a = agent(&json!({
            "address": "title-agy-1",
            "cwd": "/work/linkme",
            "title": "",
            "status": {"app": "antigravity", "state": "working", "title": "Check linkme Brand DNA onboarding fixes"},
            "created_ms": 1001,
            "labels": {"reflex.kind": "agy", "reflex.session": "sess-1"}
        }));
        assert_eq!(a["title"], "Check linkme Brand DNA onboarding fixes");

        // agy: status.title survives a transient blocked report without title, and stopped (status: null).
        let blocked = agent(&json!({
            "address": "title-agy-1",
            "cwd": "/work/linkme",
            "title": "",
            "status": {"app": "antigravity", "state": "blocked", "kind": "permission"},
            "created_ms": 1001,
            "labels": {"reflex.kind": "agy", "reflex.session": "sess-1"}
        }));
        assert_eq!(blocked["title"], "Check linkme Brand DNA onboarding fixes");

        let stopped_agy = agent(&json!({
            "address": "title-agy-1",
            "cwd": "/work/linkme",
            "title": "",
            "status": null,
            "created_ms": 1001,
            "labels": {"reflex.kind": "agy", "reflex.session": "sess-1"}
        }));
        assert_eq!(stopped_agy["title"], "Check linkme Brand DNA onboarding fixes");

        // agy: switching to a new session invalidates the cached title.
        let switched = agent(&json!({
            "address": "title-agy-1",
            "cwd": "/work/linkme",
            "title": "Antigravity CLI",
            "status": {"app": "antigravity", "state": "idle"},
            "created_ms": 1001,
            "labels": {"reflex.kind": "agy", "reflex.session": "sess-2"}
        }));
        assert_eq!(switched["title"], "");

        // agy: window title fallback strips alert + "Antigravity CLI · " prefix.
        assert_eq!(
            clean_title("agy", "⚑ 1 needs you · Antigravity CLI · Rune GitHub Repository Evaluation", "reflex"),
            "Rune GitHub Repository Evaluation"
        );
        assert_eq!(
            clean_title("agy", "Antigravity CLI · Create SkyX videos using Astra", "linkme"),
            "Create SkyX videos using Astra"
        );
        assert_eq!(clean_title("agy", "Antigravity CLI", "linkme"), "");
        assert_eq!(clean_title("agy", "⚑ 1 needs you · Antigravity CLI", "linkme"), "");

        // claude: braille and quarter-circle spinners set working status and strip cleanly; generic stripped.
        let claude_braille = agent(&json!({
            "address": "title-claude-1",
            "cwd": "/work/reflex",
            "title": "⠂ Fixing auth flow",
            "status": {"app": "claude-code"},
            "created_ms": 1002
        }));
        assert_eq!(claude_braille["status"], "working");
        assert_eq!(claude_braille["title"], "Fixing auth flow");

        let claude_generic = agent(&json!({
            "address": "title-claude-2",
            "cwd": "/work/reflex",
            "title": "✳ Claude Code",
            "status": {"app": "claude-code"},
            "created_ms": 1003
        }));
        assert_eq!(claude_generic["status"], "idle");
        assert_eq!(claude_generic["title"], "");

        // codex: braille spinner and matching trailing " | <folder>" stripped; non-matching kept.
        let codex = agent(&json!({
            "address": "title-codex-1",
            "cwd": "/work/ai-platform-private",
            "title": "⠸ List Son's AI platform tickets | ai-platform-private",
            "status": {"app": "codex", "state": "working"},
            "created_ms": 1004
        }));
        assert_eq!(codex["title"], "List Son's AI platform tickets");
        assert_eq!(
            clean_title("codex", "Build 5 frames | other-repo", "skyx"),
            "Build 5 frames | other-repo"
        );
        assert_eq!(clean_title("codex", "⠹ codex", "linkme"), "");

        // pi and pi-fabric: generic "π - <folder>" cleared; session name and fabric milestones kept.
        assert_eq!(clean_title("pi", "π - ai-platform-private", "ai-platform-private"), "");
        assert_eq!(
            clean_title("pi", "π - Fix auth - ai-platform-private", "ai-platform-private"),
            "Fix auth"
        );
        assert_eq!(
            clean_title("pi-fabric", "Migrate auth tables", "linkme"),
            "Migrate auth tables"
        );

        // opencode and amp: boilerplate prefixes and placeholders stripped.
        assert_eq!(clean_title("opencode", "OC | Fix checkout flow", "shop"), "Fix checkout flow");
        assert_eq!(clean_title("opencode", "OC | New session - 2026-12-29", "shop"), "");
        assert_eq!(clean_title("opencode", "OpenCode", "shop"), "");
        assert_eq!(clean_title("amp", "Amp · Refactor billing", "linkme"), "Refactor billing");
        assert_eq!(clean_title("amp", "Amp", "linkme"), "");

        // Control chars sanitized to clean single line.
        assert_eq!(clean_title("agy", "Fix\n\tlogin\r", "linkme"), "Fix  login");
    }
    #[test]
    fn launch_is_argument_safe() {
        let p = launch_params(
            &json!({"kind":"codex[tom]","session":"abcdef","cwd":"box:/work","text":"$(date)"}),
            true,
        )
        .unwrap();
        assert_eq!(p["on"], "box");
        assert_eq!(p["labels"]["reflex.profile"], "tom");
        assert_eq!(p["argv"].as_array().unwrap().last().unwrap(), "$(date)");
        assert!(launch_params(&json!({"kind":"sh","cwd":"/tmp"}), false).is_err());
    }
    #[tokio::test]
    async fn socket_request() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("test.sock");
        let l = tokio::net::UnixListener::bind(&path).unwrap();
        let t = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut b = String::new();
            BufReader::new(&mut s).read_line(&mut b).await.unwrap();
            let args: Value = serde_json::from_str(&b).unwrap();
            assert_eq!(args["params"]["keys"], json!(["ctrl+c", "esc", "enter"]));
            s.write_all(b"{\"result\":{}}\n").await.unwrap();
        });
        let r = api(
            path.to_str().unwrap(),
            "/api/keys",
            &json!({"pane":"t1","key":"ctrl-c escape return"}),
        )
        .await
        .unwrap();
        assert_eq!(r["ok"], true);
        t.await.unwrap()
    }
}

// Background messages must not submit a user's draft. "idle" only means
// the previous turn finished. Codex draws the placeholder on an empty line.
fn empty_codex_composer(screen: &str) -> bool {
    let rows: Vec<_> = screen
        .trim_end()
        .lines()
        .rev()
        .take(10)
        .map(str::trim)
        .collect();
    let Some(index) = rows.iter().position(|l| l.starts_with('›')) else {
        return false;
    };
    // A nonblank continuation row is part of a multiline draft.
    (index == 0 || rows[index - 1].is_empty())
        && matches!(rows[index], "› Ask Codex to do anything" | "›")
        && screen.lines().rev().take(10).all(|l| {
            !l.contains("⇧← to answer")
                && !l.contains("enter submit")
                && !l.contains("ctrl+enter to send now")
        })
}

pub(crate) async fn send_feed(
    core: &str,
    pane: &str,
    message: &str,
    session: &str,
    foreground_idle: bool,
) -> Result<()> {
    if !is_core(pane) {
        let r = api(core, "/api/send", &json!({"pane":pane,"text":message})).await?;
        ensure!(r["ok"] == true, "send rejected");
        return Ok(());
    }
    if let Some((name, _)) = pane.split_once('/') {
        wake(core, name, Some(pane)).await;
        activity(pane);
    }
    let t = rpc(core, "terminal.get", json!({"terminal":pane})).await?;
    ensure!(
        ready_for_feed(&t, session, foreground_idle),
        "agent unavailable"
    );
    if kind(&t) == "codex" {
        let frame = rpc(core, "terminal.read", json!({"terminal":pane,"lines":0})).await?;
        ensure!(
            empty_codex_composer(text(&frame, "text")),
            "composer occupied"
        );
    }
    let mut params = json!({"terminal":pane,"text":message});
    let state = text(&t["status"], "state");
    if matches!(state, "working" | "idle") {
        params["if"] = json!(state);
    }
    let r = rpc(core, "terminal.send", params).await?;
    ensure!(r["ok"] != false, "send rejected");
    Ok(())
}

#[test]
fn launch_params_injects_custom_model_flag_for_supported_harnesses() {
    for (spec, expected_kind) in [
        ("agy[mono]", "agy"),
        ("claude[tom]", "claude"),
        ("codex[tom]", "codex"),
        ("pi", "pi"),
        ("pi-fabric", "pi-fabric"),
    ] {
        let params = launch_params(
            &json!({"kind": spec, "cwd": "/tmp", "model": "gemini-4-hydrogen"}),
            false,
        )
        .expect("valid launch params");
        assert_eq!(params["labels"]["reflex.kind"], expected_kind);
        assert_eq!(params["labels"]["reflex.model"], "gemini-4-hydrogen");
        let argv: Vec<&str> = params["argv"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let idx = argv
            .iter()
            .position(|a| *a == "--model")
            .expect("missing --model flag");
        assert_eq!(argv.get(idx + 1).copied(), Some("gemini-4-hydrogen"));
    }
    assert!(launch_params(
        &json!({"kind": "agy[mono]", "cwd": "/tmp", "model": "--bad-flag"}),
        false
    )
    .is_err());
}

#[test]
fn codex_composer_defers_drafts_and_menus() {
    let screen = "output\n\n› Ask Codex to do anything\n\n GPT-6 · ~/project\n ? for shortcuts";
    assert!(empty_codex_composer(screen));
    for text in [
        "Did we ",
        "Let's continue working on longer",
        "1. Approve",
        "draft\n more",
    ] {
        assert!(!empty_codex_composer(
            &screen.replace("Ask Codex to do anything", text)
        ));
    }
    assert!(!empty_codex_composer(&format!("{screen}\n› Did we")));
    assert!(!empty_codex_composer(&format!("⇧← to answer\n{screen}")));
    assert!(!empty_codex_composer("still drawing"));
    assert!(!empty_codex_composer(
        "›
  second line

  footer"
    ));
}

/// Recheck the live process before sending an unsolicited feed notification,
/// allowing a verified foreground-idle AGY pane whose terminal status stays
/// "working" only because background tasks are running.
pub(crate) fn ready_for_feed(t: &Value, session: &str, foreground_idle: bool) -> bool {
    let live = agent(t);
    let current = text(&live, "session");
    let state = text(&t["status"], "state");
    let state_ok = matches!(state, "idle" | "finished" | "done")
        || (foreground_idle && kind(t) == "agy" && state == "working");
    !shell(t)
        && !kind(t).is_empty()
        && text(t, "state") != "finished"
        && state_ok
        && (session.is_empty() || current.is_empty() || current == session)
}
