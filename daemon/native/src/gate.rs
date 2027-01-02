// The HTTP and local-hook interfaces use the same state and native decision.
// Never hold the state lock over a model call or a terminal read.
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    env,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    fs,
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    sync::{Mutex, Semaphore},
    time::timeout,
};

mod agy;
mod analyze;
mod children;
mod codex;
mod decision;
mod delegation;
mod delivery;
mod effects;
mod hard;
mod history;
mod presentation;
mod prompt;
mod remote;
mod script;
mod topic;
pub(crate) mod transcript;
mod turn;
use turn::{Operation, PaneGate};
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.parse().ok())
}
fn yes(v: &Value) -> bool {
    v.as_bool() == Some(true) || matches!(v.as_str(), Some("true" | "1" | "yes" | "on"))
}
fn ask(reason: &str) -> Value {
    json!({"ok":true,"verdict":"ask","rawVerdict":"ask","decision":"ask","reason":reason,"summary":reason})
}
fn config() -> Value {
    let mut c = json!({"mode":"off","away":"auto","awayIdleSec":600,"idleSec":0,"shadow":false,"undoMs":0,"overnightDesign":false,"autoDefer":"always","autoDeferSec":240,"autoDeferAwaySec":90});
    c["parentPermissionGraceSec"] = json!(env::var("REFLEX_PARENT_PERMISSION_GRACE_SEC")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(60));
    for (key, name) in [
        ("mode", "MODE"),
        ("away", "AWAY"),
        ("awayIdleSec", "AWAY_IDLE_SEC"),
        ("shadow", "SHADOW"),
        ("undoMs", "UNDO_MS"),
        ("overnightDesign", "OVERNIGHT_DESIGN"),
        ("autoDefer", "AUTO_DEFER"),
        ("autoDeferSec", "AUTO_DEFER_SEC"),
        ("autoDeferAwaySec", "AUTO_DEFER_AWAY_SEC"),
    ] {
        if let Ok(v) = env::var(format!("REFLEX_GATE_{name}")) {
            configure(&mut c, &json!({(key):v}));
        }
    }
    c
}
fn configure(c: &mut Value, b: &Value) {
    if matches!(s(b, "mode"), "off" | "intent" | "harmless") {
        c["mode"] = b["mode"].clone()
    }
    if matches!(s(b, "away"), "auto" | "on" | "off") {
        c["away"] = b["away"].clone()
    }
    if matches!(s(b, "autoDefer"), "always" | "away" | "off") {
        c["autoDefer"] = b["autoDefer"].clone()
    }
    for k in ["shadow", "overnightDesign"] {
        if !b[k].is_null() {
            c[k] = json!(yes(&b[k]))
        }
    }
    for (k, min, max) in [
        ("idleSec", 0, u32::MAX as u64),
        ("parentPermissionGraceSec", 0, u32::MAX as u64),
        ("awayIdleSec", 30, u32::MAX as u64),
        ("undoMs", 0, 10000),
        ("autoDeferSec", 1, 3600),
        ("autoDeferAwaySec", 1, 3600),
    ] {
        if let Some(n) = number(&b[k]) {
            c[k] = json!(n.clamp(min, max))
        }
    }
}
fn away(c: &Value) -> bool {
    match s(c, "away") {
        "on" => true,
        "auto" => number(&c["idleSec"]) >= number(&c["awayIdleSec"]),
        _ => false,
    }
}
fn auto_defer_ms(c: &Value) -> Option<u64> {
    if s(c, "mode") == "off" || yes(&c["shadow"]) {
        return None;
    }
    match s(c, "autoDefer") {
        "off" => None,
        "away" => away(c).then(|| number(&c["autoDeferAwaySec"]).unwrap_or(90) * 1000),
        _ => {
            let sec = if away(c) {
                number(&c["autoDeferAwaySec"]).unwrap_or(90)
            } else {
                number(&c["autoDeferSec"]).unwrap_or(240)
            };
            Some(sec * 1000)
        }
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum SteerKind {
    Blocked,
    Deferred,
}
struct Retry {
    key: String,
    expires: u64,
    consumed: bool,
}
#[derive(Default)]
struct Pane {
    epoch: u64,
    guard: PaneGate,
    veto_at: Option<u64>,
    intent: Vec<String>,
    pending: Vec<(String, String, u64)>,
    running: usize,
    last_hook: u64,
    decisions: VecDeque<(String, String, u64, String)>,
    review: Option<String>,
    card: Option<presentation::Card>,
    audited: Option<String>,
    steer: Option<(String, u64, SteerKind)>,
    sent: Option<(String, u64)>,
    evaluating: Option<String>,
    first_seen: Option<(String, u64)>,
    defer_since: Option<(String, u64)>,
    defer_hold: Option<(String, u64)>,
    defer_last_tick: Option<(String, u64)>,
    retries: VecDeque<Retry>,
}
impl Pane {
    fn new_turn(&mut self, intent: Vec<String>) {
        self.guard.change(Operation::NewTurn);
        *self = Pane {
            guard: std::mem::take(&mut self.guard),
            epoch: self.epoch + 1,
            intent,
            ..Default::default()
        };
    }

    fn resume_after_veto(&mut self, epoch: u64, user_at: Option<u64>, start: u64) -> bool {
        if self.epoch != epoch
            || !self.guard.vetoed()
            || !matches!((self.veto_at, user_at), (Some(v), Some(t)) if v < t && t <= start)
        {
            return false;
        }
        let intent = std::mem::take(&mut self.intent);
        self.new_turn(intent);
        // This hook belongs to the new turn. Older in-flight results stay stale.
        self.running = 1;
        true
    }
}

struct State {
    children: children::Children,
    config: Value,
    panes: HashMap<String, Pane>,
    events: VecDeque<Value>,
    active: HashMap<String, String>,
    next: u64,
    compacted: u64,
    bridges: Vec<String>,
    fleet: HashSet<String>,
    provider_error: Option<String>,
    remote_reviews: HashMap<String, remote::Reviews>,
    checking: HashSet<String>,
}
impl State {
    fn pane(&mut self, p: &str) -> &mut Pane {
        self.panes.entry(p.to_owned()).or_default()
    }
    fn active_event(&self, e: &Value) -> bool {
        let session = s(e, "session");
        self.active.contains_key(s(e, "pane"))
            || (!session.is_empty() && self.active.values().any(|v| v == session))
    }
    fn status(&self, b: &Value, log: bool, dir: &Path) -> Value {
        let mut counts = json!({"total":self.events.len(),"activeSession":0,"approve":0,"redirect":0,"defer":0,"reject_hard":0,"ask":0});
        let mut events = Vec::new();
        let mut verdicts: Vec<&str> = s(b, "verdict")
            .split(',')
            .filter(|v| !v.is_empty())
            .collect();
        if let Some(a) = b["verdicts"].as_array() {
            verdicts.extend(a.iter().filter_map(Value::as_str))
        }
        let limit = number(&b["limit"]).unwrap_or(50) as usize;
        let since = number(&b["sinceMs"])
            .or_else(|| number(&b["since"]))
            .unwrap_or_default();
        for e in &self.events {
            let active = self.active_event(e);
            let verdict = history::effective(e);
            if let Some(n) = number(&counts[verdict]) {
                counts[verdict] = json!(n + 1)
            }
            if active {
                counts["activeSession"] =
                    json!(number(&counts["activeSession"]).unwrap_or_default() + 1)
            }
            if limit > 0 && events.len() >= limit {
                continue;
            }
            let pane = s(b, "pane");
            if log
                && ((!active && (yes(&b["activeOnly"]) || yes(&b["active"])))
                    || number(&e["at"]).unwrap_or_default() < since
                    || !["harness", "session"]
                        .iter()
                        .all(|k| s(b, k).is_empty() || s(e, k) == s(b, k))
                    || !s(e, "cwd").contains(s(b, "cwd"))
                    || !(pane.is_empty()
                        || s(e, "pane") == pane
                        || (!pane.contains('/') && s(e, "pane").ends_with(&format!("/{pane}"))))
                    || (!verdicts.is_empty()
                        && !verdicts.contains(&verdict)
                        && !verdicts.contains(&s(e, "verdict"))))
            {
                continue;
            }
            events.push(e)
        }
        let mut out = self.config.clone();
        out["ok"] = json!(true);
        out["isAway"] = json!(away(&self.config));
        out["counts"] = counts;
        out["sock"] = json!(dir.join("gate.sock"));
        out["logPath"] = json!(dir.join("gate-log.jsonl"));
        out["activeSessions"] = json!(self
            .active
            .values()
            .filter(|v| !v.is_empty())
            .collect::<HashSet<_>>());
        out["activePanes"] = json!(self.active.keys().collect::<Vec<_>>());
        out["remoteBridges"] = json!(self.bridges);
        let mut fleet: Vec<&String> = self.fleet.iter().collect();
        fleet.sort();
        out["fleet"] = json!(fleet);
        out["providerError"] = json!(self.provider_error);
        out[if log { "events" } else { "recent" }] = json!(events);
        out
    }
}
#[derive(Clone)]
pub struct Gate {
    dir: PathBuf,
    core: String,
    state: Arc<Mutex<State>>,
    slots: Arc<Semaphore>,
    feed: Arc<tokio::sync::RwLock<Option<Arc<crate::feed::Feed>>>>,
}
impl Gate {
    pub async fn new(data: &Path, core: &str) -> Result<Arc<Self>> {
        fs::create_dir_all(data).await?;
        let path = data.join("gate.sock");
        if fs::symlink_metadata(&path).await.is_ok() {
            use std::os::unix::fs::FileTypeExt;
            if !fs::symlink_metadata(&path).await?.file_type().is_socket() {
                bail!("gate.sock is not a socket")
            }
            match UnixStream::connect(&path).await {
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                    fs::remove_file(&path).await?
                }
                _ => bail!("gate.sock already active"),
            }
        }
        let listener = UnixListener::bind(&path)?;
        fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).await?;
        let mut events = VecDeque::<Value>::new();
        match fs::File::open(data.join("gate-log.jsonl")).await {
            Ok(file) => {
                let mut lines = BufReader::new(file).lines();
                while let Some(line) = lines.next_line().await? {
                    if let Ok(v) = serde_json::from_str::<Value>(&line) {
                        if v.is_object() {
                            events.push_front(v)
                        }
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        let next = events
            .iter()
            .filter_map(|e| number(&e["id"]))
            .max()
            .unwrap_or_default()
            + 1;
        let mut initial_fleet = HashSet::new();
        if let Ok(mut rd) = fs::read_dir(data.join("boat/machines")).await {
            while let Ok(Some(entry)) = rd.next_entry().await {
                if let Some(name) = entry.file_name().to_str() {
                    if !name.is_empty() && !name.starts_with('.') {
                        initial_fleet.insert(name.to_owned());
                    }
                }
            }
        }
        let gate = Arc::new(Self {
            dir: data.to_owned(),
            core: core.to_owned(),
            state: Arc::new(Mutex::new(State {
                children: Default::default(),
                config: config(),
                panes: HashMap::new(),
                events,
                active: HashMap::new(),
                next,
                compacted: 0,
                bridges: Vec::new(),
                fleet: initial_fleet,
                provider_error: None,
                remote_reviews: HashMap::new(),
                checking: HashSet::new(),
            })),
            slots: Arc::new(Semaphore::new(16)),
            feed: Arc::new(tokio::sync::RwLock::new(None)),
        });
        remote::start(Arc::downgrade(&gate));
        let weak = Arc::downgrade(&gate);
        tokio::spawn(async move {
            let connections = Arc::new(Semaphore::new(64));
            while let Ok((mut socket, _)) = listener.accept().await {
                let Some(gate) = weak.upgrade() else { break };
                let Ok(slot) = connections.clone().try_acquire_owned() else {
                    continue;
                };
                tokio::spawn(async move {
                    let _slot = slot;
                    let mut line = Vec::new();
                    let request = timeout(
                        Duration::from_secs(3),
                        BufReader::new((&mut socket).take(1048577)).read_until(b'\n', &mut line),
                    )
                    .await;
                    if !matches!(request, Ok(Ok(_))) || line.len() > 1048576 {
                        return;
                    }
                    let out = match serde_json::from_slice::<Value>(&line) {
                        Ok(b) => {
                            let path = match s(&b, "op") {
                                "state" | "status" => "/api/gate/status",
                                "log" => "/api/gate/log",
                                "eval" => "/api/gate/eval",
                                "hold" => "/api/gate/hold",
                                _ => "/api/gate",
                            };
                            gate.api(path, &b)
                                .await
                                .unwrap_or_else(|_| ask("gate failure"))
                        }
                        Err(_) => ask("invalid json"),
                    };
                    let _ = timeout(
                        Duration::from_secs(3),
                        socket.write_all(format!("{out}\n").as_bytes()),
                    )
                    .await;
                });
            }
        });
        Ok(gate)
    }
    pub async fn turn(&self, pane: &str, text: &str) {
        let mut state = self.state.lock().await;
        let p = state.pane(pane);
        let mut intent = std::mem::take(&mut p.intent);
        if !text.is_empty() {
            intent.push(text.chars().take(8192).collect());
            if intent.len() > 8 {
                intent.remove(0);
            }
        }
        p.new_turn(intent);
    }
    pub async fn veto(&self, pane: &str) {
        let mut state = self.state.lock().await;
        let p = state.pane(pane);
        p.guard.change(Operation::Veto);
        p.veto_at = Some(now());
        p.steer = None;
        p.epoch += 1;
        p.pending.clear();
        p.retries.clear();
        p.running = 0;
        p.decisions.clear();
        p.evaluating = None;
        p.defer_since = None;
        p.defer_hold = None;
        p.defer_last_tick = None;
    }
    pub async fn hold(&self, pane: &str, hold_ms: u64, permanent: bool) {
        if pane.is_empty() {
            return;
        }
        if !self.owns(pane) {
            if let Some((machine, remote_pane)) = pane.split_once('/') {
                {
                    let mut state = self.state.lock().await;
                    let card_id = state
                        .panes
                        .get(pane)
                        .and_then(|p| p.card.as_ref())
                        .map(|c| c.id().to_owned());
                    if let (Some(id), Some(cache)) = (card_id, state.remote_reviews.get_mut(machine))
                    {
                        cache.set_local_hold(&id, permanent);
                    }
                }
                let gate = self.clone();
                let machine = machine.to_owned();
                let remote_pane = remote_pane.to_owned();
                let hold_sec = (hold_ms / 1000).clamp(5, 3600);
                tokio::spawn(async move {
                    gate.hold_remote(&machine, &remote_pane, hold_sec, permanent)
                        .await;
                });
            }
            return;
        }
        let mut state = self.state.lock().await;
        let p = state.pane(pane);
        let prompt_id = p
            .review
            .clone()
            .or_else(|| p.defer_since.as_ref().map(|(id, _)| id.clone()))
            .or_else(|| p.card.as_ref().map(|c| c.id().to_owned()));
        if let Some(id) = prompt_id {
            let until = if permanent {
                u64::MAX
            } else {
                now().saturating_add(hold_ms)
            };
            let existing = p
                .defer_hold
                .as_ref()
                .filter(|(eid, _)| eid == &id)
                .map(|(_, u)| *u)
                .unwrap_or(0);
            p.defer_hold = Some((id, existing.max(until)));
        }
    }
    pub async fn api(&self, path: &str, b: &Value) -> Result<Value> {
        match path {
            "/api/gate/veto" => {
                self.veto(s(b, "pane")).await;
                Ok(json!({"ok":true}))
            }
            "/api/gate/key" => {
                let variable = s(b, "variable");
                let key = s(b, "key");
                decision::update_key(variable, key.to_owned())?;
                self.state.lock().await.provider_error = None;
                Ok(json!({"ok":true}))
            }
            "/api/gate/hold" => {
                let sec = number(&b["holdSec"]).unwrap_or(20).clamp(5, 3600);
                self.hold(s(b, "pane"), sec * 1000, yes(&b["permanent"])).await;
                Ok(json!({"ok":true}))
            }
            "/api/gate/status" | "/api/gate/log" | "/api/gate/config" => {
                let mut state = self.state.lock().await;
                if path.ends_with("/config") {
                    configure(&mut state.config, b)
                }
                if yes(&b["reviews"]) {
                    if yes(&b["defer"]) {
                        let at = now();
                        let timeout_ms = auto_defer_ms(&state.config);
                        return Ok(json!(state
                            .panes
                            .iter()
                            .filter(|(name, _)| !name.contains('/'))
                            .filter_map(|(_, p)| {
                                let id = p.card.as_ref()?.id();
                                let mut obj = json!({"id": id});
                                if let Some(ms) = timeout_ms {
                                    let hold_until = p
                                        .defer_hold
                                        .as_ref()
                                        .filter(|(hid, _)| hid == id)
                                        .map(|(_, u)| *u);
                                    if hold_until == Some(u64::MAX) {
                                        obj["deferPaused"] = json!(true);
                                    } else if let Some(since) = p
                                        .defer_since
                                        .as_ref()
                                        .filter(|(sid, _)| sid == id)
                                        .map(|(_, w)| *w)
                                    {
                                        obj["deferAt"] = json!(since.saturating_add(ms));
                                        if hold_until.is_some_and(|u| at < u) {
                                            obj["deferPaused"] = json!(true);
                                        }
                                    }
                                }
                                Some(obj)
                            })
                            .collect::<Vec<_>>()));
                    }
                    return Ok(json!(state
                        .panes
                        .iter()
                        .filter(|(name, _)| !name.contains('/'))
                        .filter_map(|(_, p)| p.card.as_ref().map(presentation::Card::id))
                        .collect::<Vec<_>>()));
                }
                Ok(state.status(b, path.ends_with("/log"), &self.dir))
            }
            "/api/gate" | "/api/gate/eval" => {
                self.evaluate(b, path.ends_with("/eval"), false).await
            }
            _ => bail!("unknown gate endpoint"),
        }
    }
    async fn record(&self, state: &mut State, mut event: Value) -> Result<()> {
        event["id"] = json!(format!("{}-{}", now(), state.next));
        state.next += 1;
        let mut file = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .open(self.dir.join("gate-log.jsonl"))
            .await?;
        file.write_all(format!("{event}\n").as_bytes()).await?;
        file.flush().await?;
        state.events.push_front(event);
        Ok(())
    }
}

pub(crate) use decision::{
    apply_key as apply_decision_key, current_provider as decision_provider,
    has_decision_key, live_call_provider, start_key_reader,
};
pub use decision::{decide, decision_wire, supports_images};
pub use prompt::{codex_question, menu_options, same_prompt};

impl Gate {
    pub async fn attach_feed(&self, feed: Arc<crate::feed::Feed>) {
        *self.feed.write().await = Some(feed);
    }
    pub async fn desktop_allowed(&self, pane: &str) -> bool {
        pane.is_empty()
            || !self
                .state
                .lock()
                .await
                .panes
                .get(pane)
                .is_some_and(|p| p.guard.vetoed())
    }
    pub async fn audit_desktop(&self, pane: &str, machine: &str, name: &str, verdict: &str) {
        let mut state = self.state.lock().await;
        let event = json!({"at":now(),"pane":pane,"session":state.active.get(pane).map(String::as_str).unwrap_or(""),"cwd":"","harness":"reflex","source":"prompt","verdict":verdict,"rawVerdict":verdict,"shadow":false,"away":away(&state.config),"command":format!("reflex cua --on {machine} {name}"),"reason":"Desktop control"});
        if let Err(e) = self.record(&mut state, event).await {
            eprintln!("desktop audit failed: {e}")
        }
    }
}
