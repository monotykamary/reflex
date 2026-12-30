use super::*;
use anyhow::{bail, ensure, Context};
use axum::extract::ws::{Message, WebSocket};
use gdp_wired_macros::gdp_fun;
use reflex_policies::{LockScreenApprovalPolicy, LockScreenApprovalPolicyInput};
use std::{collections::VecDeque, time::Instant};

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
#[derive(Default)]
pub struct Model {
    pub agents: Vec<Value>,
    pub machines: std::collections::BTreeMap<String, String>,
    pub folders: Vec<Value>,
    inbox: Vec<Value>,
    pending: Vec<Queued>,
    resolved_approvals: VecDeque<u64>,
    dispatch: Arc<tokio::sync::Notify>,
    pub changed: Arc<tokio::sync::Notify>,
    receipts: Vec<Value>,
    next: u64,
    online: bool,
    started: Option<Instant>,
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
        i["id"] = json!(id);
        i["at"] = json!(self.time());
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
        let due = self.time().saturating_add(undo);
        let d = json!({"ok":true,"id":self.id(),"label":label,"item":item,"action":action,"due":due,"left":undo});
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
        self.pending.retain_mut(|entry| {
            let d = &mut entry.data;
            let left = d["due"].as_u64().unwrap().saturating_sub(now);
            d["left"] = json!(left);
            let id = d["item"].as_u64().unwrap_or_default();
            entry
                .clock
                .step(DispatchInput {
                    now,
                    tick: cancel.is_none(),
                    cancelled: cancel.is_some_and(|c| d["id"] == c),
                    current: id == 0 || self.inbox.iter().any(|i| i["id"] == id),
                })
                .expect("bounded dispatch transition");
            if entry.clock.state().fire {
                due.push(d.clone());
                self.inbox.retain(|i| i["id"] != id);
            }
            entry.clock.state().pending
        });
        due
    }
}

fn is_deny_label(label: &str) -> bool {
    matches!(
        label
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches(',')
            .to_lowercase()
            .as_str(),
        "no" | "reject" | "deny" | "cancel" | "decline"
    )
}

fn public_dispatch(mut d: Value) -> Value {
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
            let opt = inbox_item.as_ref().and_then(|i| {
                i["options"]
                    .as_array()
                    .and_then(|os| os.iter().find(|o| o["key"] == b["key"]))
                    .cloned()
            });
            let already_queued = s.pending.iter().any(|d| d.data["item"] == item);
            let already_resolved = already_queued
                || s.resolved_approvals.contains(&item)
                || b["alreadyResolved"] == true
                || b["resolved"] == true;
            let pending = inbox_item.is_some() && b["pending"] != false;
            let is_lockscreen = matches!(
                text(b, "source").to_ascii_lowercase().as_str(),
                "lockscreen" | "lock_screen" | "notification"
            );
            let authenticated = match b.get("authenticated") {
                Some(v) => v.as_bool() == Some(true),
                None => !is_lockscreen,
            };
            let expired = b["expired"] == true
                || b["expiresAtMs"].as_u64().is_some_and(|exp| now() > exp)
                || b["expiresAt"].as_u64().is_some_and(|exp| now() > exp);
            let inferred_deny = opt
                .as_ref()
                .is_some_and(|o| is_deny_label(text(o, "label")));
            let approve_intent = b
                .get("approveIntent")
                .and_then(Value::as_bool)
                .unwrap_or(!inferred_deny);
            let deny_intent = b
                .get("denyIntent")
                .and_then(Value::as_bool)
                .unwrap_or(inferred_deny);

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
                    bail!("approval requires authentication");
                }
                if expired {
                    bail!("approval request expired");
                }
                if already_resolved {
                    bail!("approval request already resolved");
                }
                if !pending {
                    bail!("stale item");
                }
                bail!("invalid approval intent");
            }
            let i = inbox_item.context("stale item")?;
            let opt = opt.context("invalid choice")?;
            let label = text(&opt, "label").to_owned();
            let pane = text(&i, "pane").to_owned();
            let mut action = opt["action"].clone();
            if action["type"] == "press" {
                action["expectedQuestion"] = i["body"].clone();
                if i["followUp"] == true {
                    action["followUp"] = json!(true);
                }
            }
            let d = s.enqueue(action, label.clone(), item, app.cfg.undo);
            if decision.next_resolved {
                s.record_resolved_approval(item);
            }
            drop(s);
            if decision.deny || is_deny_label(&label) {
                app.gate.veto(&pane).await;
                app.broker.revoke_pane(&pane).await
            }
            Ok(d)
        }
        "/api/send" | "/api/resume" | "/api/spawn" => {
            let kind = if path == "/api/send" {
                "prompt"
            } else {
                &path[5..]
            };
            let mut action = json!({});
            for field in ["kind", "profile", "session", "mode", "text", "pane", "cwd"] {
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
        let app = Arc::new(App {
            cfg,
            relay: None,
            broker,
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
}
