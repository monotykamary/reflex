use super::*;
use anyhow::{bail, ensure, Context};
use axum::extract::ws::{Message, WebSocket};
use gdp_wired_macros::gdp_fun;
use std::time::Instant;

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
 law note("notes persist until dismissed"){(!question && !completion) => out.keep}
 }
}
gdp_fun! {
 pub fn Dispatch {
 inputs { cancelled:Bool, due:Bool, answered:Bool, same:Bool }
 returns { fire:bool = !cancelled && due && (!answered || same), wait:bool = !cancelled && !due }
 law early("never fire before the deadline"){!due => !out.fire}
 law cancelled("cancelled actions disappear"){cancelled => (!out.fire && !out.wait)}
 law stale("never act on an obsolete menu"){(answered && !same) => !out.fire}
 }
}
#[derive(Default)]
pub struct Model {
    pub agents: Vec<Value>,
    pub machines: std::collections::BTreeMap<String, String>,
    pub folders: Vec<Value>,
    inbox: Vec<Value>,
    pending: Vec<Value>,
    receipts: Vec<Value>,
    next: u64,
    online: bool,
    started: Option<Instant>,
}
fn find<'a>(agents: &'a [Value], pane: &str) -> Option<&'a Value> {
    agents.iter().find(|a| a["pane"] == pane)
}
use crate::gate::menu_options as menu;
impl Model {
    fn time(&self) -> u64 {
        self.started.map_or(0, |s| s.elapsed().as_millis() as u64)
    }
    fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }
    pub fn post(&mut self, mut i: Value) -> u64 {
        let id = self.id();
        i["id"] = json!(id);
        i["at"] = json!(self.time());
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
                blocked: here.is_some_and(|a| a["status"] == "blocked"),
                working: here.is_some_and(|a| a["status"] == "working"),
            })
            .keep
        });
        for a in &agents {
            let pane = text(a, "pane");
            let screen = text(a, "screen");
            let prior = find(&self.agents, pane);
            let options = menu(screen, pane);
            let same = prior.is_some_and(|p| {
                p["status"] == "blocked"
                    && p["seq"] == a["seq"]
                    && p["session"] == a["session"]
                    && (p["screen"] == a["screen"]
                        || (a["kind"] != "claude" && menu(text(p, "screen"), pane) == options))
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
        let d = json!({"ok":true,"id":self.id(),"label":label,"item":item,"action":action,"due":self.time()+undo,"left":undo});
        self.pending.push(d.clone());
        public_dispatch(d)
    }
    fn drain(&mut self, cancel: Option<u64>) -> Vec<Value> {
        let now = self.time();
        let mut due = vec![];
        self.pending.retain_mut(|d| {
            let left = d["due"].as_u64().unwrap().saturating_sub(now);
            d["left"] = json!(left);
            let id = d["item"].as_u64().unwrap_or_default();
            let disposition = Dispatch::run(&DispatchInput {
                cancelled: cancel.is_some_and(|c| d["id"] == c),
                due: cancel.is_none() && left == 0,
                answered: id != 0,
                same: self.inbox.iter().any(|i| i["id"] == id),
            });
            if disposition.fire {
                due.push(d.clone());
                self.inbox.retain(|i| i["id"] != id);
            }
            disposition.wait
        });
        due
    }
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
    json!({"now":s.time(),"undo":app.cfg.undo,"herdr":s.online,"folders":s.folders.len(),"agents":agents,"inbox":s.inbox,"pending":s.pending.iter().cloned().map(public_dispatch).collect::<Vec<_>>(),"receipts":s.receipts,"feed":feed})
}
pub async fn stream(app: Shared, alerts: bool, mut ws: WebSocket) {
    let mut prior = Value::Null;
    let mut interval = tokio::time::interval(Duration::from_millis(200));
    loop {
        tokio::select! {
        _=interval.tick()=>{
        let v=snapshot(&app,alerts).await;
        let mut comparable=v.clone();if let Some(o)=comparable.as_object_mut(){o.remove("now");}
        if prior!=comparable{
        if ws.send(Message::Text(v.to_string().into())).await.is_err(){return}
        prior=comparable;
        }},
        msg=ws.recv()=>if !matches!(msg,Some(Ok(Message::Ping(_)|Message::Pong(_)|Message::Text(_)))){return}
        }
    }
}
async fn execute(app: &App, d: &Value) -> Result<String> {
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
            ensure!(
                !text(a, "expectedQuestion").is_empty()
                    && text(&raw, "text")
                        .trim_end()
                        .ends_with(text(a, "expectedQuestion").trim_end()),
                "question changed; open the terminal"
            );
            "/api/keys"
        }
        _ => bail!("unknown action"),
    };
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
    let a = app.clone();
    tokio::spawn(async move {
        a.state.lock().await.started = Some(Instant::now());
        loop {
            match terminal::agents_with_children(&a.cfg.core).await {
                Ok((mut agents, terminals)) => {
                    a.gate.poll(&mut agents).await;
                    a.gate.children(&a.feed, &terminals, &agents).await;
                    a.state.lock().await.polled(agents.clone());
                    a.feed.observe(&agents).await;
                }
                Err(_) => a.state.lock().await.online = false,
            }
            let ids = snapshot(&a, true).await;
            a.alerts
                .observe(serde_json::from_value(ids).unwrap_or_default())
                .await;
            tokio::time::sleep(Duration::from_millis(450)).await;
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
        loop {
            tokio::time::sleep(Duration::from_millis(40)).await;
            let due = app.state.lock().await.drain(None);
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
                });
            }
        }
    });
}
pub async fn api(app: &Shared, path: &str, b: &Value) -> Result<Value> {
    if path == "/api/state" {
        return Ok(snapshot(app, false).await);
    }
    let pane = text(b, "pane");
    let item = b["item"].as_u64().unwrap_or_default();
    let mut s = app.state.lock().await;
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
            Ok(json!({"ok":true,"cancelled":len!=s.pending.len()}))
        }
        "/api/answer" => {
            let i = s
                .inbox
                .iter()
                .find(|i| i["id"] == item)
                .context("stale item")?;
            ensure!(
                !s.pending.iter().any(|d| d["item"] == item),
                "already queued"
            );
            let opt = i["options"]
                .as_array()
                .and_then(|os| os.iter().find(|o| o["key"] == b["key"]))
                .context("invalid choice")?;
            let label = text(opt, "label").to_owned();
            let pane = text(i, "pane").to_owned();
            let mut action = opt["action"].clone();
            if action["type"] == "press" {
                action["expectedQuestion"] = i["body"].clone();
            }
            let d = s.enqueue(action, label.clone(), item, app.cfg.undo);
            drop(s);
            if matches!(
                label
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .trim_end_matches(',')
                    .to_lowercase()
                    .as_str(),
                "no" | "reject" | "deny" | "cancel" | "decline"
            ) {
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
            if kind == "prompt" {
                ensure!(!pane.is_empty(), "missing pane");
                drop(s);
                app.gate.turn(pane, text(b, "text")).await;
                app.feed.user_sent(pane, text(b, "text")).await;
                s = app.state.lock().await
            } else if text(b, "kind").is_empty() {
                // A remote host resolves its own default profile.
                let harness = if text(b, "cwd").starts_with('/') {
                    app.cfg.harness.as_str()
                } else {
                    app.cfg.harness.split('[').next().unwrap_or_default()
                };
                action["kind"] = json!(harness)
            }
            Ok(s.enqueue(
                action,
                format!(
                    "{} {}",
                    kind,
                    if pane.is_empty() {
                        text(b, "cwd")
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
        prove!(Dispatch);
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
}
