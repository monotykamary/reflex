use super::*;
use anyhow::{bail, ensure, Context};
use axum::extract::ws::{Message, WebSocket};
use gdp_wired_macros::gdp_fun;
use reflex_policies::{LockScreenApprovalPolicy, LockScreenApprovalPolicyInput};
use std::{
    collections::{HashSet, VecDeque},
    time::Instant,
};
use uuid::Uuid;

gdp_fun! {
 pub fn Transition {
 inputs { blocked: Bool, ready: Bool, was_working: Bool, same: Bool }
 returns { ask:bool = blocked && !same, finished:bool = !blocked && ready && was_working }
 law stable("same question does not recur"){same => !out.ask}
 law first("new blocked pane asks"){(blocked && !same) => out.ask}
 law done("working to ready posts a receipt"){(!blocked && ready && was_working) => out.finished}
 }
}
gdp_fun! {
 pub fn Lifetime {
 inputs { question:Bool, completion:Bool, present:Bool, blocked:Bool, working:Bool }
 returns { keep:bool = (!question || (present && blocked)) && (!completion || (present && !working)) }
 law stale("questions expire on unblock"){(question && !blocked) => !out.keep}
 law gone("agent cards disappear with their agent"){(!present && (question || completion)) => !out.keep}
 law ongoing("a blocked question stays visible"){(question && !completion && present && blocked) => out.keep}
 law note("notes persist until dismissed"){(!question && !completion) => out.keep}
 }
}
// Every enqueue creates one independent clock. Keeping completed clocks
// inert makes the once-only guarantee hold even across repeated ticks.
gdp_wired_macros::gdp_rule! {
 pub rule Dispatch {
    params { due: Nat }
    inputs { now: Nat, tick: Bool, cancelled: Bool, current: Bool }
    state { pending: Bool = true, runs: Nat = 0, fire: Bool = false }
    flags {
        ripe = tick && now >= due;
        execute = pending && !cancelled && ripe && current;
    }
    step {
        pending = pending && !cancelled && !ripe;
        runs = if execute { runs + 1 } else { runs };
        fire = execute;
    }
    law once("a dispatch runs at most once"){runs <= 1}
    law gone("a completed dispatch is never pending"){(runs > 0) => !pending}
    law emitted("a firing has exactly one execution"){fire => runs == 1}
    step_law deadline("only a live, ripe tick fires"){
        then { after.fire => (before.pending && tick && now >= due && current && !cancelled) }
    }
    step_law cancel("cancelling removes a dispatch immediately"){
        when { cancelled } then { !after.pending && !after.fire }
    }
    step_law keep("early ticks and unrelated commands preserve the pending queue"){
        when { !cancelled && (!tick || now < due) }
        then { ((after.pending && before.pending) || (!after.pending && !before.pending)) && !after.fire }
    }
    step_law partition("every due action leaves the queue and only current ones execute"){
        when { pending && tick && now >= due && !cancelled }
        then { !after.pending && ((after.fire && current) || (!after.fire && !current)) }
    }
    step_law terminal("completed or cancelled actions never return"){
        when { !pending } then { !after.pending && !after.fire }
    }
 }
}
struct Queued {
    data: Value,
    clock: Dispatch,
}
pub struct Model {
    pub agents: Vec<Value>,
    pub machines: std::collections::BTreeMap<String, String>,
    pub folders: Vec<Value>,
    boot_id: String,
    nonce_seq: u64,
    inbox: Vec<Value>,
    pending: Vec<Queued>,
    pending_approvals: HashSet<u64>,
    resolved_approvals: VecDeque<u64>,
    dispatch: Arc<tokio::sync::Notify>,
    pub changed: Arc<tokio::sync::Notify>,
    receipts: Vec<Value>,
    next: u64,
    online: bool,
    started: Option<Instant>,
}
impl Default for Model {
    fn default() -> Self {
        Self {
            agents: Vec::new(),
            machines: std::collections::BTreeMap::new(),
            folders: Vec::new(),
            boot_id: Uuid::new_v4().simple().to_string(),
            nonce_seq: 0,
            inbox: Vec::new(),
            pending: Vec::new(),
            pending_approvals: HashSet::new(),
            resolved_approvals: VecDeque::new(),
            dispatch: Arc::new(tokio::sync::Notify::new()),
            changed: Arc::new(tokio::sync::Notify::new()),
            receipts: Vec::new(),
            next: 0,
            online: false,
            started: None,
        }
    }
}
fn find<'a>(agents: &'a [Value], pane: &str) -> Option<&'a Value> {
    agents.iter().find(|a| a["pane"] == pane)
}
use crate::gate::menu_options as menu;
fn follow_up(a: &Value) -> Option<(String, Vec<Value>)> {
    if a["kind"] != "codex" || !matches!(text(a, "status"), "working" | "blocked") {
        return None;
    }
    crate::gate::codex_question(text(a, "screen"), text(a, "pane"))
}
impl Model {
    fn time(&self) -> u64 {
        self.started.map_or(0, |s| s.elapsed().as_millis() as u64)
    }
    fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }
    fn record_resolved_approval(&mut self, item: u64) {
        if self.resolved_approvals.contains(&item) {
            return;
        }
        if self.resolved_approvals.len() >= 256 {
            self.resolved_approvals.pop_front();
        }
        self.resolved_approvals.push_back(item);
    }
    pub fn post(&mut self, mut i: Value) -> u64 {
        let id = self.id();
        self.nonce_seq += 1;
        let approval_nonce = format!("{}-{id}-{}", self.boot_id, self.nonce_seq);
        let (approve_key, deny_key) = if i["followUp"] == true {
            (None, None)
        } else {
            i["options"]
                .as_array()
                .map(|opts| classify_binary_options(opts))
                .unwrap_or((None, None))
        };
        i["id"] = json!(id);
        i["at"] = json!(self.time());
        i["approvalNonce"] = json!(approval_nonce);
        i["approveKey"] = json!(approve_key);
        i["denyKey"] = json!(deny_key);
        self.changed.notify_one();
        self.inbox.insert(0, i);
        self.inbox.truncate(60);
        id
    }
    fn polled(&mut self, agents: Vec<Value>) {
        self.online = true;
        self.inbox.retain(|i| {
            let here = find(&agents, text(i, "pane"));
            Lifetime::run(&LifetimeInput {
                question: i["kind"] == "ask",
                completion: i["kind"] == "ready",
                present: here.is_some(),
                blocked: here.is_some_and(|a| a["status"] == "blocked" || follow_up(a).is_some()),
                working: here.is_some_and(|a| a["status"] == "working"),
            })
            .keep
        });
        for a in &agents {
            let pane = text(a, "pane");
            let screen = text(a, "screen");
            let prior = find(&self.agents, pane);
            if let Some((body, options)) = follow_up(a) {
                if prior.is_some_and(|p| p["session"] == a["session"])
                    && self.inbox.iter().any(|i| {
                        i["pane"] == pane
                            && i["kind"] == "ask"
                            && i["body"] == body
                            && i["options"].as_array() == Some(&options)
                    })
                {
                    continue;
                }
                self.inbox
                    .retain(|i| i["pane"] != pane || i["kind"] != "ask");
                let agent = format!(
                    "codex · {}",
                    text(a, "cwd").rsplit('/').next().unwrap_or_default()
                );
                self.post(json!({"kind":"ask","pane":pane,"agent":agent,"title":"needs you","body":body,"options":options, "followUp":true}));
                continue;
            }
            let options = menu(screen, pane);
            let same = prior.is_some_and(|p| {
                follow_up(p).is_none()
                    && p["status"] == "blocked"
                    && p["seq"] == a["seq"]
                    && p["session"] == a["session"]
                    && (p["screen"] == a["screen"]
                        || (matches!(text(a, "kind"), "claude" | "agy")
                            && crate::gate::same_prompt(text(p, "screen"), screen, pane))
                        || (!matches!(text(a, "kind"), "claude" | "agy")
                            && menu(text(p, "screen"), pane) == options))
            });
            let change = Transition::run(&TransitionInput {
                blocked: a["status"] == "blocked",
                ready: matches!(text(a, "status"), "idle" | "finished" | "done"),
                was_working: prior.is_some_and(|p| p["status"] == "working"),
                same,
            });
            if !(change.ask || change.finished) {
                continue;
            }
            if change.ask {
                self.inbox
                    .retain(|i| i["pane"] != pane || i["kind"] != "ask");
            }
            let (kind, title, n) = if change.ask {
                ("ask", "needs you", 24)
            } else {
                ("ready", "finished", 10)
            };
            let body = screen
                .lines()
                .rev()
                .take(n)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            let agent = format!(
                "{} · {}",
                text(a, "kind"),
                text(a, "cwd").rsplit('/').next().unwrap_or_default()
            );
            self.post(json!({"kind":kind,"pane":pane,"agent":agent,"title":title,"body":body,"options":if change.ask{options}else{vec![]}}));
        }
        self.agents = agents
    }
    fn enqueue(&mut self, action: Value, label: String, item: u64, undo: u64) -> Value {
        self.enqueue_with_veto(action, label, item, undo, None)
    }
    fn enqueue_with_veto(
        &mut self,
        action: Value,
        label: String,
        item: u64,
        undo: u64,
        veto_pane: Option<String>,
    ) -> Value {
        let due = self.time().saturating_add(undo);
        let mut d = json!({"ok":true,"queued":true,"id":self.id(),"label":label,"item":item,"action":action,"due":due,"left":undo});
        if let Some(pane) = veto_pane.filter(|p| !p.is_empty()) {
            d["_vetoPane"] = json!(pane);
        }
        self.dispatch.notify_one();
        self.changed.notify_one();
        self.pending.push(Queued {
            data: d.clone(),
            clock: Dispatch::new(DispatchParams { due }).expect("unconstrained deadline"),
        });
        public_dispatch(d)
    }
    fn drain(&mut self, cancel: Option<u64>) -> Vec<Value> {
        self.drain_at(cancel, self.time())
    }
    fn drain_at(&mut self, cancel: Option<u64>, now: u64) -> Vec<Value> {
        let mut due = vec![];
        let mut resolved = vec![];
        let mut released = vec![];
        self.pending.retain_mut(|entry| {
            let d = &mut entry.data;
            let left = d["due"].as_u64().unwrap().saturating_sub(now);
            d["left"] = json!(left);
            let id = d["item"].as_u64().unwrap_or_default();
            let cancelled = cancel.is_some_and(|c| d["id"] == c);
            entry
                .clock
                .step(DispatchInput {
                    now,
                    tick: cancel.is_none(),
                    cancelled,
                    current: id == 0 || self.inbox.iter().any(|i| i["id"] == id),
                })
                .expect("bounded dispatch transition");
            if entry.clock.state().fire {
                due.push(d.clone());
                self.inbox.retain(|i| i["id"] != id);
                if id != 0 {
                    resolved.push(id);
                }
            } else if !entry.clock.state().pending && id != 0 {
                released.push(id);
            }
            entry.clock.state().pending
        });
        for id in released {
            self.pending_approvals.remove(&id);
        }
        for id in resolved {
            self.pending_approvals.remove(&id);
            self.record_resolved_approval(id);
        }
        due
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OptionRole {
    Approve,
    Deny,
    Other,
}

fn tokenize_label(label: &str) -> Vec<String> {
    let normalized = label.replace(['’', '‘', '`'], "'");
    normalized
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .map(|tok| tok.trim_matches('\'').to_ascii_lowercase())
        .filter(|tok| !tok.is_empty())
        .collect()
}

fn is_persistent_grant(tokens: &[String]) -> bool {
    if tokens.iter().any(|t| {
        matches!(
            t.as_str(),
            "always"
                | "forever"
                | "permanent"
                | "permanently"
                | "remember"
                | "session"
                | "workspace"
                | "project"
                | "repo"
                | "repository"
                | "directory"
                | "folder"
                | "all"
                | "trust"
                | "auto"
                | "every"
                | "whenever"
                | "again"
                | "future"
                | "persist"
                | "persistent"
        )
    }) {
        return true;
    }
    for pair in tokens.windows(2) {
        if matches!(
            (pair[0].as_str(), pair[1].as_str()),
            ("don't", "ask") | ("dont", "ask") | ("never", "ask") | ("this", "session")
        ) {
            return true;
        }
    }
    for triple in tokens.windows(3) {
        if triple[0] == "do" && triple[1] == "not" && triple[2] == "ask" {
            return true;
        }
    }
    false
}

fn is_approve_token(t: &str) -> bool {
    matches!(t, "yes" | "allow" | "approve" | "accept" | "confirm" | "permit")
}

fn is_deny_token(t: &str) -> bool {
    matches!(
        t,
        "no" | "deny"
            | "denied"
            | "reject"
            | "rejected"
            | "decline"
            | "declined"
            | "cancel"
            | "cancelled"
            | "canceled"
            | "refuse"
            | "refused"
            | "disallow"
            | "forbid"
            | "block"
            | "abort"
    )
}

fn is_negation_token(t: &str) -> bool {
    matches!(t, "not" | "don't" | "dont" | "never")
}

fn classify_option_label(label: &str) -> OptionRole {
    let tokens = tokenize_label(label);
    if tokens.is_empty() || is_persistent_grant(&tokens) {
        return OptionRole::Other;
    }
    if (tokens.len() >= 2 && tokens[0] == "do" && tokens[1] == "not")
        || is_negation_token(&tokens[0])
    {
        return OptionRole::Deny;
    }
    if is_deny_token(&tokens[0]) {
        let has_unnegated_approve = tokens[1..].iter().enumerate().any(|(idx, tok)| {
            if !is_approve_token(tok) {
                return false;
            }
            let prev = tokens.get(idx).map(String::as_str);
            let prev2 = idx
                .checked_sub(1)
                .and_then(|i| tokens.get(i))
                .map(String::as_str);
            !(prev.is_some_and(is_negation_token)
                || (prev == Some("not") && prev2 == Some("do")))
        });
        if has_unnegated_approve {
            return OptionRole::Other;
        }
        return OptionRole::Deny;
    }
    if is_approve_token(&tokens[0]) {
        if tokens[1..].iter().any(|t| {
            is_deny_token(t) || is_negation_token(t) || matches!(t.as_str(), "skip" | "stop")
        }) {
            return OptionRole::Other;
        }
        return OptionRole::Approve;
    }
    OptionRole::Other
}

fn classify_binary_options(options: &[Value]) -> (Option<String>, Option<String>) {
    if options.len() != 2 {
        return (None, None);
    }
    let k0 = text(&options[0], "key").trim();
    let k1 = text(&options[1], "key").trim();
    if k0.is_empty() || k1.is_empty() || k0 == k1 {
        return (None, None);
    }
    let a0 = text(&options[0]["action"], "key").trim();
    let a1 = text(&options[1]["action"], "key").trim();
    if !a0.is_empty() && !a1.is_empty() && a0 == a1 {
        return (None, None);
    }
    let r0 = classify_option_label(text(&options[0], "label"));
    let r1 = classify_option_label(text(&options[1], "label"));
    match (r0, r1) {
        (OptionRole::Approve, OptionRole::Deny) => (Some(k0.to_owned()), Some(k1.to_owned())),
        (OptionRole::Deny, OptionRole::Approve) => (Some(k1.to_owned()), Some(k0.to_owned())),
        _ => (None, None),
    }
}

fn is_deny_label(label: &str) -> bool {
    classify_option_label(label) == OptionRole::Deny
}

fn public_dispatch(mut d: Value) -> Value {
    if let Some(o) = d.as_object_mut() {
        o.remove("_vetoPane");
    }
    if let Some(a) = d["action"].as_object_mut() {
        a.remove("expectedQuestion");
    }
    d
}

async fn snapshot(app: &App, alerts: bool) -> Value {
    if alerts {
        let mut ids: Vec<_> = app
            .feed
            .alert_ids()
            .await
            .into_iter()
            .map(|id| format!("feed:{id}"))
            .collect();
        let s = app.state.lock().await;
        ids.extend(
            s.inbox
                .iter()
                .filter(|i| {
                    i["kind"] == "ask" || i["options"].as_array().is_some_and(|v| !v.is_empty())
                })
                .map(|i| format!("prompt:{}:{}", i["at"], i["id"])),
        );
        return json!(ids);
    }
    let feed = app.feed.summary().await;
    let s = app.state.lock().await;
    let mut agents = s.agents.clone();
    for agent in &mut agents {
        if let Some(o) = agent.as_object_mut() {
            o.remove("screen");
        }
    }
    let now = s.time();
    let pending: Vec<_> = s
        .pending
        .iter()
        .map(|entry| {
            let mut d = public_dispatch(entry.data.clone());
            d["left"] = json!(d["due"].as_u64().unwrap_or_default().saturating_sub(now));
            d
        })
        .collect();
    json!({"version":1,"now":now,"undo":app.cfg.undo,"herdr":s.online,"folders":s.folders.len(),"agents":agents,"inbox":s.inbox,"pending":pending,"receipts":s.receipts,"feed":feed})
}
// Serialize once for every connected UI. Each update is a complete snapshot,
// so a slow reader can skip revisions and a reconnect needs no replay log.
async fn publish(app: Shared) {
    let changed = app.state.lock().await.changed.clone();
    let mut prior = Value::Null;
    let mut last = Instant::now();
    loop {
        tokio::select! {
            _=changed.notified()=>{},
            _=app.feed.saved.notified()=>{},
            _=tokio::time::sleep_until((last+Duration::from_secs(3)).into())=>{},
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
        if app.alert_snapshots.receiver_count() > 0 {
            let ids = snapshot(&app, true).await.to_string();
            app.alert_snapshots.send_replace(ids);
        }
        if app.snapshots.receiver_count() == 0 {
            last = Instant::now();
            prior = Value::Null;
            continue;
        }
        let mut next = snapshot(&app, false).await;
        let now = next["now"].take();
        if next != prior || last.elapsed() >= Duration::from_secs(3) {
            prior = next.clone();
            next["now"] = now;
            app.snapshots.send_replace(next.to_string());
            last = Instant::now();
        }
    }
}
pub async fn stream(app: Shared, alerts: bool, mut ws: WebSocket) {
    let mut updates = if alerts {
        app.alert_snapshots.subscribe()
    } else {
        app.snapshots.subscribe()
    };
    // Subscribe before reading so changes during the initial send aren't lost.
    let mut initial = snapshot(&app, alerts).await.to_string();
    if ws
        .send(Message::Text(initial.clone().into()))
        .await
        .is_err()
    {
        return;
    }
    loop {
        tokio::select! {
            result=updates.changed()=>{
                if result.is_err(){return}
                let data=updates.borrow_and_update().clone();
                if alerts {if initial==data {continue} initial=data.clone();}
                if ws.send(Message::Text(data.into())).await.is_err(){return}
            }
            msg=ws.recv()=>if !matches!(msg,Some(Ok(Message::Ping(_)|Message::Pong(_)|Message::Text(_)))){return}
        }
    }
}
async fn execute(app: &Shared, d: &Value) -> Result<String> {
    let a = &d["action"];
    let path = match text(a, "type") {
        "prompt" => "/api/send",
        "resume" => "/api/resume",
        "spawn" => "/api/spawn",
        "press" => {
            let raw = terminal::api(
                &app.cfg.core,
                "/api/pane",
                &json!({"id":a["pane"],"lines":120}),
            )
            .await?;
            let expected = text(a, "expectedQuestion");
            let live = text(&raw, "text");
            if a["followUp"] == true {
                ensure!(
                    crate::gate::codex_question(live, text(a, "pane"))
                        .is_some_and(|(body, opts)| body == expected
                            && opts.iter().any(|o| o["action"]["key"] == a["key"])),
                    "question changed; open the terminal"
                );
            } else {
                ensure!(
                    !expected.is_empty()
                        && (live.trim_end().ends_with(expected.trim_end())
                            || crate::gate::same_prompt(expected, live, text(a, "pane"))),
                    "question changed; open the terminal"
                );
            }
            "/api/keys"
        }
        _ => bail!("unknown action"),
    };
    // Wait out the undo window before touching the filesystem. create_dir
    // atomically rejects a file, directory or symlink created since enqueue.
    if path == "/api/spawn" && a["createFolder"] == true {
        tokio::fs::create_dir(text(a, "cwd")).await?;
        let app = app.clone();
        tokio::spawn(async move { routing::index(&app, true).await });
    }
    let r = if path == "/api/resume" {
        app.feed.resume_action(a).await?
    } else if path == "/api/spawn" && text(a, "model").trim().is_empty() {
        let mut spawn_payload = a.clone();
        if let Ok(raw) = tokio::fs::read(app.cfg.data.join("settings.json")).await {
            if let Ok(settings) = serde_json::from_slice::<Value>(&raw) {
                let spec = [
                    text(a, "kind"),
                    settings["harness"].as_str().unwrap_or(""),
                    "claude",
                ]
                .into_iter()
                .find(|s| !s.trim().is_empty())
                .unwrap_or("claude");
                let base_kind = spec.split_once('[').map(|(k, _)| k).unwrap_or(spec).trim();
                if let Some(m) = settings["harnessModels"][base_kind]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && !s.starts_with('-'))
                {
                    spawn_payload["model"] = json!(m);
                }
            }
        }
        terminal::api(&app.cfg.core, path, &spawn_payload).await?
    } else {
        terminal::api(&app.cfg.core, path, a).await?
    };
    ensure!(r["ok"] != false, "{}", text(&r, "error"));
    if path == "/api/spawn" {
        use tokio::io::AsyncWriteExt;
        let cwd = text(a, "cwd");
        if !cwd.contains(['\r', '\n']) {
            if let Ok(mut file) = tokio::fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(app.cfg.data.join("usage.tsv"))
                .await
            {
                let _ = file.write_all(format!("{cwd}\n").as_bytes()).await;
            }
        }
    }
    Ok(r.get("pane")
        .or_else(|| r.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("sent")
        .to_owned())
}
pub fn start(app: Shared) {
    tokio::spawn(publish(app.clone()));
    let a = app.clone();
    tokio::spawn(async move {
        let changed = {
            let mut state = a.state.lock().await;
            state.started = Some(Instant::now());
            state.changed.clone()
        };
        let wake = Arc::new(tokio::sync::Notify::new());
        let events = wake.clone();
        let core = a.cfg.core.clone();
        let connected = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let online = connected.clone();
        tokio::spawn(async move {
            loop {
                let _ = terminal::stream::registry_events(&core, &events, &online).await;
                online.store(false, std::sync::atomic::Ordering::Relaxed);
                events.notify_one();
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        });
        // A restored shell can briefly look stopped before the process and
        // its labels reappear. Reconcile promptly while Core reconnects.
        let mut settling = Instant::now();
        loop {
            let fast;
            match terminal::agents_with_children(&a.cfg.core).await {
                Ok((mut agents, terminals)) => {
                    let reviewing = a.gate.poll(&mut agents).await;
                    fast = reviewing
                        || agents.iter().any(|a| {
                            a["status"] == "blocked" || !terminal::is_core(text(a, "pane"))
                        });
                    a.gate.children(&a.feed, &terminals, &agents).await;
                    a.state.lock().await.polled(agents.clone());
                    a.feed.observe(&agents).await;
                }
                Err(_) => {
                    fast = true;
                    a.state.lock().await.online = false
                }
            }
            if !connected.load(std::sync::atomic::Ordering::Relaxed) {
                settling = Instant::now();
            }
            changed.notify_one();
            let ids = snapshot(&a, true).await;
            a.alerts
                .observe(serde_json::from_value(ids).unwrap_or_default())
                .await;
            tokio::select! {
                _ = a.feed.changed.notified() => {},
                _ = wake.notified() => {tokio::time::sleep(Duration::from_millis(100)).await;},
                _ = tokio::time::sleep(if fast || settling.elapsed()<Duration::from_secs(4) {Duration::from_millis(450)}else{Duration::from_secs(5)}) => {},
            }
        }
    });
    let a = app.clone();
    tokio::spawn(async move {
        loop {
            routing::index(&a, true).await;
            tokio::time::sleep(Duration::from_secs(300)).await;
        }
    });
    tokio::spawn(async move {
        let dispatch = app.state.lock().await.dispatch.clone();
        loop {
            let mut state = app.state.lock().await;
            let due = state.drain(None);
            if !due.is_empty() {
                state.changed.notify_one();
            }
            let delay = state
                .pending
                .iter()
                .filter_map(|d| d.data["left"].as_u64())
                .min();
            drop(state);

            for d in due {
                let app = app.clone();
                tokio::spawn(async move {
                    if let Some(veto_pane) = d
                        .get("_vetoPane")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        app.gate.veto(veto_pane).await;
                        app.broker.revoke_pane(veto_pane).await;
                    }
                    let outcome = execute(&app, &d).await;
                    let ok = outcome.is_ok();
                    let detail = outcome.unwrap_or_else(|e| e.to_string());
                    let mut s = app.state.lock().await;
                    let at = s.time();
                    if !ok {
                        s.post(json!({"kind":"note","pane":"","agent":"reflex","title":format!("failed: {}",text(&d,"label")),"body":detail,"options":[]}));
                    }
                    s.receipts.insert(
                        0,
                        json!({"id":d["id"],"label":d["label"],"detail":detail,"ok":ok,"at":at}),
                    );
                    s.receipts.truncate(30);
                    s.changed.notify_one();
                });
            }
            match delay {
                Some(ms) => tokio::select! {
                    _=dispatch.notified()=>{},
                    _=tokio::time::sleep(Duration::from_millis(ms))=>{},
                },
                None => dispatch.notified().await,
            }
        }
    });
}
pub async fn api(app: &Shared, path: &str, b: &Value) -> Result<Value> {
    if path == "/api/state" {
        return Ok(snapshot(app, false).await);
    }
    let pane = text(b, "pane");
    let project = if b.get("newFolder").is_some() {
        ensure!(path == "/api/spawn", "new folders require spawn");
        Some(routing::new_project(&app.cfg, b).await?)
    } else {
        None
    };
    let item = b["item"].as_u64().unwrap_or_default();
    let mut s = app.state.lock().await;
    s.changed.notify_one();
    match path {
        "/api/note" => {
            let id=s.post(json!({"title":text(b,"title"),"body":text(b,"body"),"agent":text(b,"agent"),"pane":pane,"kind":"note","options":[]}));
            Ok(json!({"ok":true,"item":id}))
        }
        "/api/dismiss" => {
            s.inbox.retain(|i| i["id"] != item);
            Ok(json!({"ok":true}))
        }
        "/api/focus" => {
            s.inbox
                .retain(|i| i["pane"] != pane || matches!(text(i, "kind"), "ask" | "route"));
            Ok(json!({"ok":true}))
        }
        "/api/cancel" => {
            let id = b["id"].as_u64().context("missing dispatch id")?;
            let len = s.pending.len();
            s.drain(Some(id));
            s.dispatch.notify_one();
            Ok(json!({"ok":true,"cancelled":len!=s.pending.len()}))
        }
        "/api/answer" => {
            let inbox_item = s.inbox.iter().find(|i| i["id"] == item).cloned();
            let req_pane = b
                .get("pane")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|p| !p.is_empty());
            let req_nonce = b
                .get("approvalNonce")
                .or_else(|| b.get("approval_nonce"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|n| !n.is_empty());
            let req_key = b.get("key").and_then(Value::as_str).map(str::trim);
            let source = b
                .get("source")
                .and_then(Value::as_str)
                .map(|v| v.trim().to_ascii_lowercase());
            let is_lockscreen = matches!(
                source.as_deref(),
                Some("lockscreen" | "lock_screen" | "notification")
            );
            let intent = match b.get("intent") {
                None | Some(Value::Null) => None,
                Some(Value::String(raw)) => match raw.trim().to_ascii_lowercase().as_str() {
                    "approve" => Some("approve"),
                    "deny" => Some("deny"),
                    _ => {
                        return Err(HttpError::new(
                            StatusCode::BAD_REQUEST,
                            "invalid approval intent",
                        ))
                    }
                },
                Some(_) => {
                    return Err(HttpError::new(
                        StatusCode::BAD_REQUEST,
                        "invalid approval intent",
                    ))
                }
            };
            let requires_strict_auth = is_lockscreen || intent.is_some();
            let authenticated = match b.get("authenticated") {
                Some(v) => v.as_bool() == Some(true),
                None => !requires_strict_auth,
            };
            if !authenticated {
                return Err(HttpError::new(
                    StatusCode::UNAUTHORIZED,
                    "approval requires authentication",
                ));
            }
            if let (Some(expected_pane), Some(live_item)) = (req_pane, inbox_item.as_ref()) {
                if text(live_item, "pane") != expected_pane {
                    return Err(HttpError::new(
                        StatusCode::CONFLICT,
                        "approval pane mismatch",
                    ));
                }
            }
            if let (Some(expected_nonce), Some(live_item)) = (req_nonce, inbox_item.as_ref()) {
                if text(live_item, "approvalNonce") != expected_nonce {
                    return Err(HttpError::new(
                        StatusCode::CONFLICT,
                        "approval nonce mismatch",
                    ));
                }
            }
            let opt = inbox_item.as_ref().and_then(|i| {
                i["options"]
                    .as_array()
                    .and_then(|os| os.iter().find(|o| o["key"] == b["key"]))
                    .cloned()
            });
            let already_pending = s.pending_approvals.contains(&item)
                || s.pending.iter().any(|d| d.data["item"] == item);
            let already_resolved = already_pending
                || s.resolved_approvals.contains(&item)
                || b["alreadyResolved"] == true
                || b["resolved"] == true;
            let pending = inbox_item.is_some() && b["pending"] != false;
            let host_expired = inbox_item
                .as_ref()
                .and_then(|i| {
                    i["expiresAtMs"]
                        .as_u64()
                        .or_else(|| i["expires_at_ms"].as_u64())
                })
                .is_some_and(|exp| now() > exp);
            let expired = host_expired
                || b["expired"] == true
                || b["expiresAtMs"].as_u64().is_some_and(|exp| now() > exp)
                || b["expiresAt"].as_u64().is_some_and(|exp| now() > exp);
            let inferred_deny = opt
                .as_ref()
                .is_some_and(|o| is_deny_label(text(o, "label")));
            let (approve_intent, deny_intent) = match intent {
                Some("approve") => (
                    true,
                    b.get("denyIntent").and_then(Value::as_bool).unwrap_or(false),
                ),
                Some("deny") => (
                    b.get("approveIntent")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    true,
                ),
                _ => (
                    b.get("approveIntent")
                        .and_then(Value::as_bool)
                        .unwrap_or(!inferred_deny),
                    b.get("denyIntent")
                        .and_then(Value::as_bool)
                        .unwrap_or(inferred_deny),
                ),
            };

            let decision = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
                authenticated,
                pending,
                expired,
                resolved: already_resolved,
                approve_intent,
                deny_intent,
            });
            if !(decision.approve || decision.deny) {
                if !authenticated {
                    return Err(HttpError::new(
                        StatusCode::UNAUTHORIZED,
                        "approval requires authentication",
                    ));
                }
                if expired {
                    return Err(HttpError::new(
                        StatusCode::CONFLICT,
                        "approval request expired",
                    ));
                }
                if already_resolved {
                    return Err(HttpError::new(
                        StatusCode::CONFLICT,
                        "approval request already resolved",
                    ));
                }
                if !pending {
                    return Err(HttpError::new(StatusCode::CONFLICT, "stale item"));
                }
                return Err(HttpError::new(
                    StatusCode::BAD_REQUEST,
                    "invalid approval intent",
                ));
            }
            let i = inbox_item
                .ok_or_else(|| HttpError::new(StatusCode::CONFLICT, "stale item"))?;
            if requires_strict_auth {
                let Some(approve_key) = i["approveKey"].as_str().filter(|k| !k.is_empty()) else {
                    return Err(HttpError::new(
                        StatusCode::CONFLICT,
                        "prompt does not support binary approval",
                    ));
                };
                let Some(deny_key) = i["denyKey"].as_str().filter(|k| !k.is_empty()) else {
                    return Err(HttpError::new(
                        StatusCode::CONFLICT,
                        "prompt does not support binary approval",
                    ));
                };
                let expected_key = if decision.approve {
                    approve_key
                } else {
                    deny_key
                };
                if req_key != Some(expected_key) {
                    return Err(HttpError::new(
                        StatusCode::CONFLICT,
                        "approval intent does not match option key",
                    ));
                }
            }
            let opt = opt
                .ok_or_else(|| HttpError::new(StatusCode::BAD_REQUEST, "invalid choice"))?;
            let label = text(&opt, "label").to_owned();
            let pane = text(&i, "pane").to_owned();
            let mut action = opt["action"].clone();
            if action["type"] == "press" {
                action["expectedQuestion"] = i["body"].clone();
                if i["followUp"] == true {
                    action["followUp"] = json!(true);
                }
            }
            let veto_pane = (decision.deny || is_deny_label(&label)).then_some(pane);
            let d = s.enqueue_with_veto(action, label, item, app.cfg.undo, veto_pane);
            s.pending_approvals.insert(item);
            Ok(d)
        }
        "/api/send" | "/api/resume" | "/api/spawn" => {
            let kind = if path == "/api/send" {
                "prompt"
            } else {
                &path[5..]
            };
            let mut action = json!({});
            for field in ["kind", "profile", "model", "session", "mode", "text", "pane", "cwd"] {
                if let Some(value) = b[field].as_str() {
                    action[field] = json!(value);
                }
            }
            action["type"] = json!(kind);
            if let Some(cwd) = project {
                action["cwd"] = json!(cwd);
                action["createFolder"] = json!(true);
            }
            if kind == "prompt" {
                ensure!(!pane.is_empty(), "missing pane");
                drop(s);
                app.gate.turn(pane, text(b, "text")).await;
                app.feed.user_sent(pane, text(b, "text")).await;
                s = app.state.lock().await
            } else if text(b, "kind").is_empty() {
                // A remote host resolves its own default profile.
                let harness = if text(&action, "cwd").starts_with('/') {
                    app.cfg.harness.as_str()
                } else {
                    app.cfg.harness.split('[').next().unwrap_or_default()
                };
                action["kind"] = json!(harness)
            }
            if action["createFolder"] == true {
                terminal::launch_params(&action, false)?;
            }
            let cwd = text(&action, "cwd").to_owned();
            Ok(s.enqueue(
                action,
                format!(
                    "{} {}",
                    kind,
                    if pane.is_empty() {
                        &cwd
                    } else {
                        b["label"]
                            .as_str()
                            .filter(|v| !v.is_empty())
                            .unwrap_or(pane)
                    }
                ),
                0,
                app.cfg.undo,
            ))
        }
        _ => bail!("unknown action"),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks() {
        macro_rules! prove {
            ($t:ident) => {{
                let v = gdp_wired::prove_decision(&$t::machine(), &$t::laws());
                assert!(v.proven && v.checked, "{v:?}");
            }};
        }
        prove!(Transition);
        prove!(Lifetime);
        let proof = gdp_wired::prelude::prove_steps(
            &Dispatch::machine(),
            &Dispatch::laws(),
            &Dispatch::step_laws(),
        );
        assert!(
            proof.proven && proof.checked && proof.assumes.is_empty(),
            "{proof:?}"
        );
    }
    #[test]
    fn reject_permanent_pending() {
        let mut machine = Dispatch::machine();
        machine
            .step
            .state
            .as_mut()
            .unwrap()
            .insert("pending".into(), gdp_wired_ir::E::konst(1));
        let v = gdp_wired::prove_steps(&machine, &Dispatch::laws(), &Dispatch::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
    #[test]
    fn draining_partitions_the_queue_and_only_consumes_a_menu_once() {
        let mut state = Model::default();
        let item = state.post(json!({"kind":"ask"}));
        let first = state.enqueue(json!({}), "first".into(), item, 0);
        state.enqueue(json!({}), "duplicate".into(), item, 0);
        let later = state.enqueue(json!({}), "later".into(), 0, 1);
        let cancel = state.enqueue(json!({}), "cancel".into(), 0, 1);
        assert!(state.drain(cancel["id"].as_u64()).is_empty());
        let fired = state.drain(None);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0]["id"], first["id"]);
        assert!(state.inbox.is_empty());
        assert_eq!(state.pending.len(), 1);
        assert_eq!(state.pending[0].data["id"], later["id"]);
        assert_eq!(state.drain_at(None, 1).len(), 1);
        assert!(state.drain(None).is_empty());
    }
    #[test]
    fn cancelled_and_stale_actions_do_not_run() {
        let mut s = Model::default();
        let a = s.enqueue(json!({}), "x".into(), 0, 0);
        s.enqueue(json!({}), "y".into(), 42, 0);
        s.drain(a["id"].as_u64());
        assert!(s.drain(None).is_empty());
    }
    #[test]
    fn codex_followups_survive_work_and_expire_on_change() {
        let mut m = Model::default();
        let queue="• Queued follow-up inputs\n? 2 questions · 12s\n⇧← to answer\n› Ask Codex\n? for shortcuts";
        let question="• Working (5m 34s • esc to interrupt)\n• Queued follow-up inputs\n\nDo you authorize\npublication?\n\n› 1. Scoped actions only\n  2. Preparation only\n  3. Other\n\nenter submit   ^] skip   ⇧⇥ main prompt";
        let agent = |screen: &str| json!({"pane":"t1","kind":"codex","status":"working","session":"abc","screen":screen});
        m.polled(vec![agent(queue)]);
        assert_eq!(m.inbox[0]["options"][0]["action"]["key"], "shift-left");
        let id = m.inbox[0]["id"].clone();
        m.polled(vec![agent(&queue.replace("12s", "1m 3s"))]);
        assert_eq!(m.inbox[0]["id"], id);
        m.polled(vec![agent(question)]);
        assert_eq!(m.inbox.len(), 1);
        assert_eq!(m.agents[0]["status"], "working");
        let first = m.inbox[0].clone();
        assert_ne!(first["id"], id);
        assert!(text(&first, "body").starts_with("Do you authorize publication?"));
        assert_eq!(first["options"][1]["action"]["key"], "2");
        m.polled(vec![agent(
            &question
                .replace("34s", "35s")
                .replace("› 1.", "  1.")
                .replace("  2.", "› 2."),
        )]);
        assert_eq!(m.inbox[0], first);
        m.polled(vec![agent(
            &question.replace("publication", "a new action"),
        )]);
        assert_ne!(m.inbox[0]["id"], first["id"]);
        for historical in [
            question.replace("›", " "),
            question.replace("submit", "cancel"),
            format!("{question}\n› composer"),
            queue.replace("⇧←", "⇧→"),
        ] {
            m.polled(vec![agent(&historical)]);
            assert!(m.inbox.is_empty());
        }
        m.polled(vec![agent(question)]);
        let mut idle = agent("");
        idle["status"] = json!("idle");
        m.polled(vec![idle]);
        assert_eq!(m.inbox[0]["kind"], "ready");
    }
    #[test]
    fn repeat_menu_keeps_one_card_but_new_turn_invalidates_old_click() {
        let mut s = Model::default();
        let menu = |seq| {
            json!({"status":"blocked","pane":"t1","session":"s","kind":"claude","seq":seq,
            "screen":"Bash command\n git status\nDo you want to proceed?\n ❯ 1. Yes\n   2. No"})
        };
        s.polled(vec![menu(1)]);
        s.polled(vec![menu(1)]);
        assert_eq!(s.inbox.len(), 1);
        let first = s.inbox[0].clone();
        assert_eq!(first["options"].as_array().unwrap().len(), 2);
        let mut act = first["options"][0]["action"].clone();
        act["expectedQuestion"] = first["body"].clone();
        let public = s.enqueue(act, "Yes".into(), first["id"].as_u64().unwrap(), 0);
        assert_eq!(public["ok"], true);
        assert!(public["action"].get("expectedQuestion").is_none());
        s.polled(vec![menu(2)]);
        assert!(s.drain(None).is_empty());
        assert_eq!(s.inbox.len(), 1);
        assert_ne!(s.inbox[0]["id"], first["id"]);
    }

    async fn test_app() -> (tempfile::TempDir, Shared) {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().to_path_buf();
        let cfg = Config {
            data: data.clone(),
            web: data.clone(),
            home: data.to_string_lossy().into_owned(),
            core: data.join("core.sock").to_string_lossy().into_owned(),
            sock: data.join("herdr.sock").to_string_lossy().into_owned(),
            backend: "core".into(),
            bind: "127.0.0.1".into(),
            port: 0,
            token: "test-token".into(),
            show: false,
            harness: "claude".into(),
            undo: 0,
        };
        let gate = gate::Gate::new(&cfg.data, &cfg.core).await.unwrap();
        let feed = feed::Feed::new(&cfg.data, &cfg.core).await.unwrap();
        let alerts = feed::Alerts::new(&cfg.data, "test-hash");
        let broker = cua::Broker::new(&cfg.data, gate.clone()).await.unwrap();
        let voice = cua::VoiceManager::new(cfg.data.clone());
        let app = Arc::new(App {
            cfg,
            relay: None,
            broker,
            voice,
            feed,
            gate,
            state: Mutex::new(Model::default()),
            snapshots: tokio::sync::watch::channel(String::new()).0,
            alert_snapshots: tokio::sync::watch::channel(String::new()).0,
            alerts,
            phones: Default::default(),
            auth: Default::default(),
            desktop: Default::default(),
        });
        (dir, app)
    }

    async fn post_sample_ask(app: &Shared) -> u64 {
        app.state.lock().await.post(json!({
            "kind": "ask",
            "pane": "t-lock",
            "agent": "claude · repo",
            "title": "needs you",
            "body": "Run git status?",
            "options": [
                {"key": "1", "label": "Yes, run command", "action": {"type": "press", "pane": "t-lock", "key": "1"}},
                {"key": "2", "label": "No, cancel", "action": {"type": "press", "pane": "t-lock", "key": "2"}}
            ]
        }))
    }

    #[tokio::test]
    async fn answer_enforces_lock_screen_approval_policy() {
        let (_dir, app) = test_app().await;
        let item = post_sample_ask(&app).await;

        // Unauthenticated lock-screen approval (omitting authenticated or setting false) is rejected.
        let unauth_missing = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen"}),
        )
        .await
        .unwrap_err();
        assert!(
            unauth_missing.to_string().contains("authentication"),
            "{unauth_missing}"
        );
        let unauth_false = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen", "authenticated": false}),
        )
        .await
        .unwrap_err();
        assert!(
            unauth_false.to_string().contains("authentication"),
            "{unauth_false}"
        );

        // Expired request (explicit flag or past expiresAtMs) is rejected.
        let expired_flag = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen", "authenticated": true, "expired": true}),
        )
        .await
        .unwrap_err();
        assert!(
            expired_flag.to_string().contains("expired"),
            "{expired_flag}"
        );
        let expired_ts = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen", "authenticated": true, "expiresAtMs": 1}),
        )
        .await
        .unwrap_err();
        assert!(expired_ts.to_string().contains("expired"), "{expired_ts}");

        // Conflicting approve + deny intent is rejected.
        let conflict = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen", "authenticated": true, "approveIntent": true, "denyIntent": true}),
        )
        .await
        .unwrap_err();
        assert!(
            conflict.to_string().contains("invalid approval intent"),
            "{conflict}"
        );

        // None of the rejected attempts should have enqueued or resolved the item.
        assert!(app.state.lock().await.pending.is_empty());

        // Valid authenticated lock-screen approval succeeds.
        let approved = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen", "authenticated": true}),
        )
        .await
        .unwrap();
        assert_eq!(approved["ok"], true);
        assert_eq!(app.state.lock().await.pending.len(), 1);

        // Duplicate submission while queued is rejected as already resolved.
        let dup_queued = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen", "authenticated": true}),
        )
        .await
        .unwrap_err();
        assert!(
            dup_queued.to_string().contains("already resolved"),
            "{dup_queued}"
        );

        // Even after draining removes the item from inbox and pending, replay stays rejected.
        let drained = app.state.lock().await.drain(None);
        assert_eq!(drained.len(), 1);
        let dup_after_drain = api(
            &app,
            "/api/answer",
            &json!({"item": item, "key": "1", "source": "lockscreen", "authenticated": true}),
        )
        .await
        .unwrap_err();
        assert!(
            dup_after_drain.to_string().contains("already resolved"),
            "{dup_after_drain}"
        );

        // Valid authenticated lock-screen denial succeeds and also enforces single resolution.
        let item2 = post_sample_ask(&app).await;
        let denied = api(
            &app,
            "/api/answer",
            &json!({"item": item2, "key": "2", "source": "lockscreen", "authenticated": true}),
        )
        .await
        .unwrap();
        assert_eq!(denied["ok"], true);
        let replay_denied = api(
            &app,
            "/api/answer",
            &json!({"item": item2, "key": "1", "source": "lockscreen", "authenticated": true}),
        )
        .await
        .unwrap_err();
        assert!(
            replay_denied.to_string().contains("already resolved"),
            "{replay_denied}"
        );
    }

    #[test]
    fn binary_option_classifier_handles_allow_deny_and_rejects_unsafe_menus() {
        let opt = |key: &str, label: &str| {
            json!({
                "key": key,
                "label": label,
                "action": {"type": "press", "pane": "t1", "key": key}
            })
        };

        // Safe single-use binary prompts.
        assert_eq!(
            classify_binary_options(&[opt("1", "Allow now"), opt("2", "Do not allow")]),
            (Some("1".into()), Some("2".into()))
        );
        assert_eq!(
            classify_binary_options(&[opt("1", "Allow once"), opt("2", "Deny")]),
            (Some("1".into()), Some("2".into()))
        );
        assert_eq!(
            classify_binary_options(&[opt("y", "Approve"), opt("n", "Reject")]),
            (Some("y".into()), Some("n".into()))
        );
        // Reversed order maps approveKey/denyKey to the right keys.
        assert_eq!(
            classify_binary_options(&[opt("1", "Do not allow"), opt("2", "Allow once")]),
            (Some("2".into()), Some("1".into()))
        );
        assert_eq!(
            classify_binary_options(&[opt("1", "No, cancel"), opt("2", "Yes, proceed (y)")]),
            (Some("2".into()), Some("1".into()))
        );

        // Persistent / broad grants MUST be rejected from binary lock-screen approval.
        for persistent in [
            vec![opt("1", "Always allow"), opt("2", "Deny")],
            vec![opt("1", "Allow for session"), opt("2", "Do not allow")],
            vec![opt("1", "Yes, don't ask again"), opt("2", "No")],
            vec![opt("1", "Allow all in workspace"), opt("2", "Reject")],
        ] {
            assert_eq!(classify_binary_options(&persistent), (None, None), "{persistent:?}");
        }

        // Localized / unrecognized prompts MUST fail closed.
        for localized in [
            vec![opt("1", "Oui"), opt("2", "Non")],
            vec![opt("1", "Sí"), opt("2", "No")],
            vec![opt("1", "許可"), opt("2", "拒否")],
        ] {
            assert_eq!(classify_binary_options(&localized), (None, None), "{localized:?}");
        }

        // Single-option, 3-option, arbitrary, and duplicate-key menus MUST fail closed.
        assert_eq!(classify_binary_options(&[opt("1", "Allow once")]), (None, None));
        assert_eq!(
            classify_binary_options(&[
                opt("1", "Yes"),
                opt("2", "Always allow"),
                opt("3", "No"),
            ]),
            (None, None)
        );
        assert_eq!(
            classify_binary_options(&[opt("1", "Use Rust"), opt("2", "Use TypeScript")]),
            (None, None)
        );
        assert_eq!(
            classify_binary_options(&[opt("1", "Allow once"), opt("1", "Deny")]),
            (None, None)
        );
        // Word boundary check: "Allow now" is NOT a deny label; "Do not allow" IS a deny label.
        assert!(!is_deny_label("Allow now"));
        assert!(is_deny_label("Do not allow"));
    }

    #[tokio::test]
    async fn answer_rejects_restart_nonce_collision_wrong_pane_and_intent_mismatch() {
        let (_dir1, app1) = test_app().await;
        let id1 = post_sample_ask(&app1).await;
        let item1 = app1.state.lock().await.inbox[0].clone();
        let nonce1 = text(&item1, "approvalNonce").to_owned();
        assert_eq!(id1, 1);
        assert!(!nonce1.is_empty());
        assert_eq!(item1["approveKey"], "1");
        assert_eq!(item1["denyKey"], "2");

        // Simulated daemon restart produces a fresh boot_id and nonce for new item #1.
        let (_dir2, app2) = test_app().await;
        let id2 = post_sample_ask(&app2).await;
        let item2 = app2.state.lock().await.inbox[0].clone();
        let nonce2 = text(&item2, "approvalNonce").to_owned();
        assert_eq!(id2, 1);
        assert_ne!(nonce1, nonce2);

        // Stale approvalNonce from prior daemon boot is rejected with 409 Conflict.
        let stale_nonce = api(
            &app2,
            "/api/answer",
            &json!({
                "item": 1,
                "pane": "t-lock",
                "key": "1",
                "approvalNonce": nonce1,
                "source": "notification",
                "intent": "approve",
                "authenticated": true
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            stale_nonce.downcast_ref::<HttpError>().map(|e| e.status),
            Some(StatusCode::CONFLICT)
        );

        // Wrong pane is rejected with 409 Conflict.
        let wrong_pane = api(
            &app2,
            "/api/answer",
            &json!({
                "item": 1,
                "pane": "other-pane",
                "key": "1",
                "approvalNonce": nonce2,
                "source": "notification",
                "intent": "approve",
                "authenticated": true
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            wrong_pane.downcast_ref::<HttpError>().map(|e| e.status),
            Some(StatusCode::CONFLICT)
        );

        // Notification source without explicit authenticated: true fails with 401.
        for bad_auth in [
            json!({"item": 1, "pane": "t-lock", "key": "1", "approvalNonce": nonce2, "source": "notification", "intent": "approve"}),
            json!({"item": 1, "pane": "t-lock", "key": "1", "approvalNonce": nonce2, "source": "notification", "intent": "approve", "authenticated": false}),
            json!({"item": 1, "pane": "t-lock", "key": "1", "approvalNonce": nonce2, "intent": "approve"}),
        ] {
            let err = api(&app2, "/api/answer", &bad_auth).await.unwrap_err();
            assert_eq!(
                err.downcast_ref::<HttpError>().map(|e| e.status),
                Some(StatusCode::UNAUTHORIZED),
                "{bad_auth} -> {err}"
            );
        }

        // Deny intent paired with approve key MUST be rejected (Deny can never execute affirmative!).
        let deny_with_approve_key = api(
            &app2,
            "/api/answer",
            &json!({
                "item": 1,
                "pane": "t-lock",
                "key": "1",
                "approvalNonce": nonce2,
                "source": "notification",
                "intent": "deny",
                "authenticated": true
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            deny_with_approve_key
                .downcast_ref::<HttpError>()
                .map(|e| e.status),
            Some(StatusCode::CONFLICT)
        );

        // Approve intent paired with deny key MUST also be rejected.
        let approve_with_deny_key = api(
            &app2,
            "/api/answer",
            &json!({
                "item": 1,
                "pane": "t-lock",
                "key": "2",
                "approvalNonce": nonce2,
                "source": "notification",
                "intent": "approve",
                "authenticated": true
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            approve_with_deny_key
                .downcast_ref::<HttpError>()
                .map(|e| e.status),
            Some(StatusCode::CONFLICT)
        );

        // Matching nonce + pane + intent + key + authenticated succeeds and reports queued: true.
        let ok = api(
            &app2,
            "/api/answer",
            &json!({
                "item": 1,
                "pane": "t-lock",
                "key": "1",
                "approvalNonce": nonce2,
                "source": "notification",
                "intent": "approve",
                "authenticated": true
            }),
        )
        .await
        .unwrap();
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["queued"], true);
        assert!(ok["id"].as_u64().is_some());
    }

    #[tokio::test]
    async fn answer_enforces_host_deadline_and_non_binary_rejection() {
        let (_dir, app) = test_app().await;

        // Authoritative host expiresAtMs on item rejects BOTH approve and deny even if request omits it.
        let expired_item = app.state.lock().await.post(json!({
            "kind": "ask",
            "pane": "t-exp",
            "agent": "claude · repo",
            "title": "needs you",
            "body": "Run command?",
            "expiresAtMs": 1,
            "options": [
                {"key": "1", "label": "Allow once", "action": {"type": "press", "pane": "t-exp", "key": "1"}},
                {"key": "2", "label": "Do not allow", "action": {"type": "press", "pane": "t-exp", "key": "2"}}
            ]
        }));
        for (intent, key) in [("approve", "1"), ("deny", "2")] {
            let err = api(
                &app,
                "/api/answer",
                &json!({
                    "item": expired_item,
                    "pane": "t-exp",
                    "key": key,
                    "source": "notification",
                    "intent": intent,
                    "authenticated": true
                }),
            )
            .await
            .unwrap_err();
            assert_eq!(
                err.downcast_ref::<HttpError>().map(|e| e.status),
                Some(StatusCode::CONFLICT),
                "{intent}: {err}"
            );
            assert!(err.to_string().contains("expired"), "{err}");
        }

        // Persistent-grant prompt has approveKey=null, denyKey=null and is rejected for notification approval.
        let persistent_item = app.state.lock().await.post(json!({
            "kind": "ask",
            "pane": "t-persist",
            "agent": "claude · repo",
            "title": "needs you",
            "body": "Always allow bash?",
            "options": [
                {"key": "1", "label": "Always allow", "action": {"type": "press", "pane": "t-persist", "key": "1"}},
                {"key": "2", "label": "Deny", "action": {"type": "press", "pane": "t-persist", "key": "2"}}
            ]
        }));
        {
            let st = app.state.lock().await;
            let posted = st.inbox.iter().find(|i| i["id"] == persistent_item).unwrap();
            assert!(posted["approveKey"].is_null());
            assert!(posted["denyKey"].is_null());
        }
        let err = api(
            &app,
            "/api/answer",
            &json!({
                "item": persistent_item,
                "pane": "t-persist",
                "key": "1",
                "source": "notification",
                "intent": "approve",
                "authenticated": true
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.downcast_ref::<HttpError>().map(|e| e.status),
            Some(StatusCode::CONFLICT)
        );
    }

    #[tokio::test]
    async fn answer_cancel_undo_releases_pending_reservation_for_reanswer() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().to_path_buf();
        let cfg = Config {
            data: data.clone(),
            web: data.clone(),
            home: data.to_string_lossy().into_owned(),
            core: data.join("core.sock").to_string_lossy().into_owned(),
            sock: data.join("herdr.sock").to_string_lossy().into_owned(),
            backend: "core".into(),
            bind: "127.0.0.1".into(),
            port: 0,
            token: "test-token".into(),
            show: false,
            harness: "claude".into(),
            undo: 5_000,
        };
        let gate = gate::Gate::new(&cfg.data, &cfg.core).await.unwrap();
        let feed = feed::Feed::new(&cfg.data, &cfg.core).await.unwrap();
        let alerts = feed::Alerts::new(&cfg.data, "test-hash");
        let broker = cua::Broker::new(&cfg.data, gate.clone()).await.unwrap();
        let voice = cua::VoiceManager::new(cfg.data.clone());
        let app = Arc::new(App {
            cfg,
            relay: None,
            broker,
            voice,
            feed,
            gate,
            state: Mutex::new(Model::default()),
            snapshots: tokio::sync::watch::channel(String::new()).0,
            alert_snapshots: tokio::sync::watch::channel(String::new()).0,
            alerts,
            phones: Default::default(),
            auth: Default::default(),
            desktop: Default::default(),
        });

        let item = post_sample_ask(&app).await;
        // First answer (deny) is queued inside the undo window, not yet resolved.
        let first = api(
            &app,
            "/api/answer",
            &json!({"item": item, "pane": "t-lock", "key": "2", "source": "notification", "intent": "deny", "authenticated": true}),
        )
        .await
        .unwrap();
        assert_eq!(first["ok"], true);
        assert_eq!(first["queued"], true);
        let dispatch_id = first["id"].as_u64().unwrap();
        {
            let st = app.state.lock().await;
            assert!(st.pending_approvals.contains(&item));
            assert!(!st.resolved_approvals.contains(&item));
            assert!(st.inbox.iter().any(|i| i["id"] == item));
        }

        // Duplicate while queued is still rejected.
        assert!(api(
            &app,
            "/api/answer",
            &json!({"item": item, "pane": "t-lock", "key": "1", "source": "notification", "intent": "approve", "authenticated": true}),
        )
        .await
        .is_err());

        // Cancel (Undo) releases pending_approvals without marking resolved_approvals.
        let cancelled = api(&app, "/api/cancel", &json!({"id": dispatch_id}))
            .await
            .unwrap();
        assert_eq!(cancelled["ok"], true);
        assert_eq!(cancelled["cancelled"], true);
        {
            let st = app.state.lock().await;
            assert!(!st.pending_approvals.contains(&item));
            assert!(!st.resolved_approvals.contains(&item));
            assert!(st.inbox.iter().any(|i| i["id"] == item));
        }

        // Answering again after Undo succeeds cleanly!
        let second = api(
            &app,
            "/api/answer",
            &json!({"item": item, "pane": "t-lock", "key": "1", "source": "notification", "intent": "approve", "authenticated": true}),
        )
        .await
        .unwrap();
        assert_eq!(second["ok"], true);
        assert_eq!(second["queued"], true);

        // Once actually drained/executed, item moves to resolved_approvals and cannot replay.
        let fired = app.state.lock().await.drain_at(None, 5_000);
        assert_eq!(fired.len(), 1);
        {
            let st = app.state.lock().await;
            assert!(!st.pending_approvals.contains(&item));
            assert!(st.resolved_approvals.contains(&item));
        }
        assert!(api(
            &app,
            "/api/answer",
            &json!({"item": item, "pane": "t-lock", "key": "1"}),
        )
        .await
        .is_err());
    }
}
