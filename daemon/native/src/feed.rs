// The CLI socket and HTTP handlers share the same transaction and notification path.
// Preserve unrecognized fields in feed.json so newer clients can round-trip posts.
use crate::terminal::rpc;
use anyhow::{anyhow, ensure, Result};
use gdp_wired_macros::gdp_fun;
use reflex_policies::{Order, OrderInput, Tier, TierInput};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    os::unix::fs::{FileTypeExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    fs,
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    sync::Mutex,
};
mod actions;
mod children;
mod hierarchy;
mod turn;
use delivery::confirm_reply;
mod delivery;
mod discovery;
mod media;
mod peers;
mod posts;
mod push;
mod ranking;
mod recipients;
mod replay;
mod subscriptions;
mod transcripts;
pub(crate) use transcripts::locate;

gdp_fun! {
 pub fn FeedRoute{
 inputs { open:Bool, author:Bool, direct:Bool, broadcast:Bool, relevant:Bool, high:Bool, decision:Bool }
 returns {
 enqueue: bool = open && !author && (direct || broadcast || relevant),
 urgent: bool = open && !author && (direct || (broadcast && high) || (relevant && (high || (!broadcast && decision))))
 }
 law exclusions("closed threads and own posts never enqueue"){ (!open || author) => (!out.enqueue && !out.urgent) }
 law directed("direct mentions are urgent"){(open && !author && direct) => out.urgent}
 law urgent_queued("urgency requires delivery"){out.urgent => out.enqueue}
 }
}
gdp_fun! {
 pub fn Nudge{
 inputs {pending: Bool, idle: Bool, hook: Bool, budget: Bool, owned: Bool, urgent: Bool, inflight: Bool}
 returns {deliver:bool = pending && owned && budget && !inflight && urgent && (hook || idle)}
 law owner("only owner may notify"){out.deliver => owned}
 law bounded("nudge budget cannot be exceeded"){!budget => !out.deliver}
 law busy("no interrupt on a busy session"){(!hook && !idle) => !out.deliver}
 law quiet("routine posts stay queued"){(!urgent) => !out.deliver}
 law once("only one push at a time"){inflight => !out.deliver}
 law wake("pending work reaches idle owners"){(pending && urgent && idle && !hook && owned && budget && !inflight) => out.deliver}
 }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("").trim()
}
fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}
fn number(v: &Value, k: &str) -> u64 {
    v[k].as_u64().or_else(|| s(v, k).parse().ok()).unwrap_or(0)
}
fn yes(v: &Value, k: &str) -> bool {
    v[k] == true || matches!(s(v, k), "true" | "1" | "yes")
}
fn fail(e: &str) -> Value {
    json!({"ok":false,"error":e})
}
fn machine(pane: &str) -> &str {
    pane.split_once('/').map_or("", |x| x.0)
}
fn read(p: &Value) -> bool {
    !p["userSeenAt"].is_null()
        && list(p, "replies")
            .iter()
            .all(|r| r["author"] == "user" || list(p, "userSeenReplies").contains(&r["id"]))
}
fn active(p: &Value, t: u64) -> bool {
    p["status"] == "open"
        && p["userUrgency"] != "ignore"
        && number(p, "snoozedUntil") <= t
        && !read(p)
}
fn annotate(p: &mut Value, t: u64) {
    let read = read(p);
    let tier = Tier::run(&TierInput {
        open: p["status"] == "open",
        read,
        snoozed: number(p, "snoozedUntil") > t,
        actionable: !list(p, "options").is_empty()
            || matches!(s(p, "kind"), "decision" | "question" | "blocker"),
    });
    p["read"] = json!(read);
    p["priority"] = json!(tier.priority);
    p["needsAnswer"] = json!(tier.answer)
}
fn ordered(a: &Value, b: &Value) -> std::cmp::Ordering {
    let (at, bt) = (number(a, "updatedAt"), number(b, "updatedAt"));
    let o = Order::run(&OrderInput {
        a: a["priority"] == true,
        b: b["priority"] == true,
        newer: at > bt,
        older: at < bt,
    });
    o.after.cmp(&o.before)
}

#[derive(Default)]
struct Subscriber {
    resolving: bool,
    last_passive: u64,
    push: push::Delivery,
    fg_idle: turn::ForegroundIdle,
    brief: String,
}
struct State {
    replay: replay::Replay,
    aliases: peers::Aliases,
    repair_due: HashMap<String, u64>,
    to_score: std::collections::VecDeque<String>,
    to_seed: std::collections::VecDeque<String>,
    seeded: HashSet<String>,
    data: Value,
    rev: u64,
    agents: Vec<Value>,
    subscribers: HashMap<String, Subscriber>,
    host: String,
    node: String,
    resumed: HashMap<String, (String, u64, Value)>,
    launches: HashMap<String, Vec<u64>>,
}
pub struct Feed {
    state: Mutex<State>,
    path: PathBuf,
    core: String,
    listener: tokio::task::AbortHandle,
    pub saved: tokio::sync::Notify,
    pub changed: tokio::sync::Notify,
    hierarchy: Mutex<()>,
    resume: Mutex<HashMap<String, std::sync::Weak<Mutex<()>>>>,
}
impl Drop for Feed {
    fn drop(&mut self) {
        self.listener.abort();
    }
}
#[derive(Clone, Copy, PartialEq)]
enum Ingress {
    Cli,
    Api,
    MacInbox,
}

impl Ingress {
    fn name(self) -> &'static str {
        match self {
            Self::Cli => "cli",
            Self::Api => "api",
            Self::MacInbox => "macInbox",
        }
    }
}

// Check the connecting process, never caller-provided labels. This attributes
// the app, not the person using it. Unsigned development builds retain ordinary replies.
#[cfg(target_os = "macos")]
async fn inbox_ingress(stream: &UnixStream) -> Option<Ingress> {
    use std::os::fd::AsRawFd;
    let mut pid: libc::pid_t = 0;
    let mut len = std::mem::size_of_val(&pid) as libc::socklen_t;
    // SAFETY: fd stays borrowed and len is the size of the writable pid.
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut len,
        )
    };
    if rc != 0
        || pid <= 1
        || pid != unsafe { libc::getppid() }
        || std::env::var("REFLEX_EXIT_WITH_PARENT").as_deref() != Ok("1")
    {
        return None;
    }
    let mut check = tokio::process::Command::new("/usr/bin/codesign");
    check.args(["--verify", r#"-R=anchor apple generic and identifier "dev.reflex.app" and certificate leaf[subject.OU] = "35R8MS8N5Q""#])
        .arg(pid.to_string()).kill_on_drop(true);
    let result = tokio::time::timeout(Duration::from_secs(3), check.output()).await;
    Some(if matches!(result, Ok(Ok(out)) if out.status.success()) {
        Ingress::MacInbox
    } else {
        Ingress::Api
    })
}

#[cfg(not(target_os = "macos"))]
async fn inbox_ingress(_: &UnixStream) -> Option<Ingress> {
    None
}

impl Feed {
    pub async fn new(data: &Path, core: &str) -> Result<Arc<Self>> {
        fs::create_dir_all(data).await?;
        let path = data.join("feed.json");
        let mut store: Value = match fs::read(&path).await {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                json!({"version":1,"posts":[],"contacts":[]})
            }
            Err(e) => return Err(e.into()),
        };
        for post in store["posts"]
            .as_array_mut()
            .ok_or_else(|| anyhow!("invalid feed store"))?
        {
            posts::restore_direct(post);
        }
        if !store["prefs"].is_object() {
            store["prefs"] = json!({"rules":"","likedExamples":[],"dismissedExamples":[]})
        }
        let seq = list(&store, "posts")
            .iter()
            .map(|p| number(p, "seq"))
            .max()
            .unwrap_or(0)
            .saturating_add(1);
        store["nextSeq"] = json!(seq.max(number(&store, "nextSeq")));
        let host = hostname::get()?
            .to_string_lossy()
            .to_lowercase()
            .trim_end_matches(".local")
            .to_string();
        let home = std::env::var("HOME").unwrap_or_default();
        let node = format!(
            "{:x}",
            Sha256::digest(format!("{host}|{home}|{}", data.display()))
        )[..6]
            .to_string();
        let socket = data.join("feed.sock");
        if let Ok(m) = fs::symlink_metadata(&socket).await {
            ensure!(m.file_type().is_socket(), "refusing to replace non-socket");
            match UnixStream::connect(&socket).await {
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                    fs::remove_file(&socket).await?
                }
                _ => anyhow::bail!("feed socket already in use"),
            }
        }
        let server = UnixListener::bind(&socket)?;
        fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).await?;
        let (tx, rx) = tokio::sync::oneshot::channel::<std::sync::Weak<Self>>();
        let task = tokio::spawn(async move {
            let Ok(weak) = rx.await else { return };
            while let Ok((stream, _)) = server.accept().await {
                let Some(feed) = weak.upgrade() else { break };
                tokio::spawn(async move {
                    let _ = feed.serve(stream).await;
                });
            }
        });
        let feed = Arc::new(Self {
            path,
            core: core.into(),
            state: Mutex::new(State {
                aliases: Default::default(),
                repair_due: Default::default(),
                to_score: Default::default(),
                to_seed: Default::default(),
                seeded: Default::default(),
                replay: replay::Replay::restore(&store),
                data: store,
                rev: now(),
                host,
                node,
                resumed: HashMap::new(),
                launches: HashMap::new(),
                agents: vec![],
                subscribers: HashMap::new(),
            }),
            listener: task.abort_handle(),
            saved: Default::default(),
            changed: Default::default(),
            hierarchy: Mutex::new(()),
            resume: Mutex::new(HashMap::new()),
        });
        {
            let mut st = feed.state.lock().await;
            if !st.data["stream"].is_string() {
                feed.save(&mut st).await?;
            }
        }
        let _ = tx.send(Arc::downgrade(&feed));
        feed.start_sync();
        Ok(feed)
    }
    async fn serve(&self, mut stream: UnixStream) -> Result<()> {
        let mut line = String::new();
        tokio::time::timeout(
            Duration::from_secs(10),
            BufReader::new((&mut stream).take(8 << 20)).read_line(&mut line),
        )
        .await??;
        let result = match serde_json::from_str::<Value>(&line) {
            Ok(v) if v["op"] == "inboxReply" || v["op"] == "inboxOrigin" => {
                match inbox_ingress(&stream).await {
                    None => fail("Mac Inbox connection required"),
                    Some(source) if v["op"] == "inboxOrigin" => {
                        json!({"ok":true,"source":source.name()})
                    }
                    Some(source) => self
                        .reply(&v, source)
                        .await
                        .unwrap_or_else(|e| fail(&e.to_string())),
                }
            }
            Ok(v) if v["op"] == "turn_end" => return self.turn_end(&mut stream, &v).await,
            Ok(v) if v["op"] == "mid_turn" => return self.mid_turn(&mut stream, &v).await,
            Ok(v) if v["op"] == "rename" => self
                .rename_agent(&v)
                .await
                .unwrap_or_else(|e| fail(&e.to_string())),
            Ok(v) if v["op"] == "reparent" => self
                .reparent(&v)
                .await
                .unwrap_or_else(|e| fail(&e.to_string())),
            Ok(v) => self
                .api("", &v)
                .await
                .unwrap_or_else(|e| fail(&e.to_string())),
            Err(_) => fail("invalid feed request"),
        };
        stream.write_all(format!("{result}\n").as_bytes()).await?;
        Ok(())
    }
    async fn save(&self, st: &mut State) -> Result<()> {
        st.record_events();
        let all_ids: HashSet<String> = st.posts().iter().map(|p| s(p, "id").to_owned()).collect();
        if let Some(map) = st.data["postKeys"].as_object_mut() {
            map.retain(|_, entry| all_ids.contains(s(entry, "id")));
        }
        if let Some(map) = st.data["replyKeys"].as_object_mut() {
            map.retain(|_, entry| all_ids.contains(s(entry, "postId")));
        }
        if let Some(map) = st.data["outbox"].as_object_mut() {
            map.retain(|_, entry| all_ids.contains(s(entry, "id")));
        }
        let outbox_keys: HashSet<String> = st.data["outbox"]
            .as_object()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        if st.data["feedDelivery"].is_object() {
            let ids: HashSet<_> = st
                .posts()
                .iter()
                .filter(|p| p["status"] == "open")
                .map(|p| s(p, "id").to_owned())
                .collect();
            for sub in st.subscribers.values_mut() {
                sub.push.prune(&ids, &outbox_keys);
            }
            st.data["feedDelivery"]
                .as_object_mut()
                .unwrap()
                .retain(|id, _| ids.contains(id));
        } else {
            for sub in st.subscribers.values_mut() {
                sub.push.prune_outbox(&outbox_keys);
            }
        }
        let tmp = self
            .path
            .with_extension(format!("tmp-{}", rand::random::<u64>()));
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)
            .await?;
        f.write_all(&serde_json::to_vec(&st.data)?).await?;
        f.sync_all().await?;
        fs::rename(tmp, &self.path).await?;
        self.saved.notify_one();
        st.rev += 1;
        Ok(())
    }
    pub async fn summary(&self) -> Value {
        self.state.lock().await.summary(now())
    }
    pub async fn alert_ids(&self) -> Vec<String> {
        let t = now();
        let mut ids = Vec::new();
        let st = self.state.lock().await;
        for p in st.posts().iter().filter(|p| active(p, t)) {
            ids.push(s(p, "id").into());
            for r in list(p, "replies") {
                if r["author"] != "user" && !list(p, "userSeenReplies").contains(&r["id"]) {
                    ids.push(format!("{}/{}", s(p, "id"), s(r, "id")))
                }
            }
        }
        ids
    }
    pub async fn verified_user_replies(&self) -> HashMap<String, Vec<String>> {
        let st = self.state.lock().await;
        let mut out: HashMap<String, Vec<String>> = HashMap::new();
        for post in list(&st.data, "posts") {
            let id = s(post, "id");
            if id.is_empty() {
                continue;
            }
            for reply in list(post, "replies") {
                if reply["author"] != "user" {
                    continue;
                }
                let body = s(reply, "body");
                if !body.is_empty() {
                    out.entry(id.to_owned()).or_default().push(body.to_owned());
                }
            }
        }
        out
    }

    pub async fn api(&self, path: &str, q: &Value) -> Result<Value> {
        let op = match path {
            "" => s(q, "op"),
            "/api/feed" => "feed",
            _ => path.strip_prefix("/api/feed/").unwrap_or(""),
        };
        if path.is_empty() && op == "actions" {
            return Ok(actions::read(self.path.parent().unwrap(), q)
                .await
                .unwrap_or_else(|e| fail(&e.to_string())));
        }
        let pane = s(q, "pane");
        let mut st = self.state.lock().await;
        let out = match op {
            "lookup" | "show"
                if path.is_empty()
                    && (op == "lookup" || yes(q, "peek") || q.get("replyId").is_some()) =>
            {
                return Ok(st.lookup(q));
            }
            "events" if path.is_empty() => return Ok(st.events(q)),
            "feed" => {
                let result = st.snapshot(q, path.is_empty());
                if !yes(q, "peek") && !pane.is_empty() {
                    let mut changed = false;
                    for p in list(&result, "items") {
                        if p["ackRequired"] != true {
                            st.mark_delivery(s(p, "id"), pane, "read");
                            changed = true;
                        }
                    }
                    if changed {
                        self.save(&mut st).await?;
                    }
                }
                return Ok(result);
            }
            "subscribe" | "unsubscribe" | "subscriptions" if path.is_empty() => {
                let result = st.subscriptions(pane, q);
                if op == "subscriptions" || result["ok"] != true {
                    return Ok(result);
                }
                result
            }
            "hint" => return Ok(st.hint(pane)),
            "profile" => {
                if pane.is_empty() {
                    return Ok(fail("pane required"));
                }
                let brief = s(q, "brief").chars().take(600).collect::<String>();
                let sub = st.subscribers.entry(pane.into()).or_default();
                let changed = sub.brief != brief;
                sub.brief = brief.clone();
                if changed {
                    st.seeded.remove(pane);
                    self.changed.notify_one();
                }
                return Ok(json!({"ok":true,"pane":pane,"brief":brief}));
            }
            "prefs" => {
                if q["rules"].is_string() {
                    st.data["prefs"]["rules"] =
                        json!(s(q, "rules").chars().take(1200).collect::<String>());
                    self.save(&mut st).await?
                }
                return Ok(json!({"ok":true,"prefs":st.data["prefs"]}));
            }
            "post" => {
                let key = s(q, "idempotencyKey");
                if q.get("idempotencyKey").is_some() && (key.trim().is_empty() || key.len() > 256) {
                    return Ok(fail("idempotency key must be 1–256 bytes"));
                }
                let retry = (!key.is_empty()).then(|| {
                    let scope = json!([pane, s(q, "machine"), key]);
                    (
                        format!("{:x}", Sha256::digest(scope.to_string())),
                        format!("{:x}", Sha256::digest(q.to_string())),
                    )
                });
                if let Some(result) = st.retry(&retry) {
                    return Ok(result);
                }
                let child = match st.child(pane, q) {
                    Ok(v) => v,
                    Err(e) => return Ok(fail(&e.to_string())),
                };
                let result = if let Some(c) = child {
                    let addr = if let Some(addr) = st.deferred_child(&c, q) {
                        addr
                    } else {
                        drop(st);
                        let addr = match self.address_child(&c).await {
                            Ok(v) => v,
                            Err(e) => return Ok(fail(&e.to_string())),
                        };
                        st = self.state.lock().await;
                        if let Some(result) = st.retry(&retry) {
                            return Ok(result);
                        }
                        addr
                    };
                    let mut q = q.clone();
                    q["_parent"] = Value::Null;
                    q["_child"] = json!(addr);
                    st.post(&q)?
                } else {
                    let mut q = q.clone();
                    if let Some(o) = q.as_object_mut() {
                        o.remove("_child");
                        o.remove("_parent");
                    }
                    st.post(&q)?
                };
                if result["ok"] == true {
                    st.replay.local(
                        &result["post"],
                        if path.is_empty() {
                            Ingress::Cli
                        } else {
                            Ingress::Api
                        },
                        "",
                    );
                }
                if let Some((key, fingerprint)) = retry.filter(|_| result["ok"] == true) {
                    st.data["postKeys"][key] =
                        json!({"id":result["post"]["id"],"fingerprint":fingerprint});
                }
                result
            }
            "sync" => {
                let result = st.sync(q)?;
                if result["changed"] == false {
                    return Ok(result);
                }
                result
            }
            "reply" => {
                drop(st);
                return self
                    .reply(
                        q,
                        if path.is_empty() {
                            Ingress::Cli
                        } else {
                            Ingress::Api
                        },
                    )
                    .await;
            }
            _ => {
                let Some(idx) = st.find(s(q, "id")) else {
                    return Ok(fail("post not found"));
                };
                if op == "open" {
                    let post = st.posts()[idx].clone();
                    drop(st);
                    let (pane, resumed) = self.ensure_session(&post, true, "", "").await?;
                    return Ok(json!({"ok":true,"post":post,"pane":pane,"resumed":resumed}));
                }
                if op == "ack" && path.is_empty() {
                    let id = s(q, "id");
                    if pane.is_empty() {
                        return Ok(fail("agent pane required"));
                    }
                    if st.delivery(id, pane) != "read" {
                        if st.unread(&st.posts()[idx], pane).is_none() {
                            return Ok(fail("post is not in this inbox"));
                        }
                        st.mark_delivery(id, pane, "read");
                        st.inbox_entry(id, pane)["ackAt"] = json!(now());
                        self.save(&mut st).await?;
                    }
                    return Ok(json!({"ok":true,"id":id,"pane":pane}));
                }
                if op == "show" {
                    let id = s(q, "id");
                    if path.is_empty()
                        && !pane.is_empty()
                        && st.unread(&st.posts()[idx], pane).is_some()
                    {
                        if st.subscription(pane, &st.posts()[idx]).is_some() {
                            let mut post = st.posts()[idx].clone();
                            post["ackRequired"] = json!(true);
                            return Ok(json!({"ok":true,"post":post}));
                        }
                        st.mark_delivery(id, pane, "read");
                        self.save(&mut st).await?;
                    }
                    return Ok(json!({"ok":true,"post":st.posts()[idx]}));
                }
                let host = st.host.clone();
                let p = &mut st.data["posts"][idx];
                match op {
                    "playback" if !path.is_empty() => {
                        let result = s(q, "result");
                        let Some((index, m)) = p["media"].as_array_mut().and_then(|items| {
                            items.iter_mut().enumerate().find(|(_, m)| {
                                matches!(s(m, "kind"), "audio" | "video")
                                    && m["path"] == q["mediaPath"]
                            })
                        }) else {
                            return Ok(fail("unknown playable attachment"));
                        };
                        if !matches!(result, "opened" | "failed") {
                            return Ok(fail("invalid playback result"));
                        }
                        if !m["playback"].is_object() {
                            m["playback"] = json!({});
                        }
                        m["playback"][&host] = json!({"at":now(),"result":result,"receiver":host,"postId":q["id"],"slot":index+1,"sha256":m["sha256"]});
                        p["playbackAt"] = json!(now());
                    }
                    "read" => {
                        let ids: Vec<_> = list(p, "replies")
                            .iter()
                            .filter(|r| r["author"] != "user")
                            .map(|r| r["id"].clone())
                            .collect();
                        if p["status"] != "open"
                            || !ids.iter().all(|id| list(q, "replyIds").contains(id))
                        {
                            return Ok(json!({"ok":false}));
                        }
                        if read(p) {
                            return Ok(json!({"ok":true}));
                        }
                        p["userSeenAt"] = json!(now());
                        p["userSeenReplies"] = json!(ids)
                    }
                    "snooze" => {
                        let minutes = number(q, "minutes");
                        p["snoozedUntil"] = json!(now().saturating_add(
                            if minutes > 0 { minutes } else { 60 }.saturating_mul(60000)
                        ));
                        p["updatedAt"] = json!(now())
                    }
                    "resolve" | "dismiss" => {
                        let by = [s(q, "by"), pane, "user"]
                            .into_iter()
                            .find(|x| !x.is_empty())
                            .unwrap();
                        posts::finish(
                            p,
                            if op == "resolve" {
                                "resolved"
                            } else {
                                "dismissed"
                            },
                            by,
                            s(q, "note"),
                        );
                    }
                    _ => return Ok(fail("unknown feed operation")),
                }
                let result = json!({"ok":true,"post":p});
                if op == "dismiss" && yes(q, "lessLikeThis") {
                    st.preference(idx, "dismissedExamples")
                }
                if op == "resolve" && result["post"]["resolvedBy"] == "user" {
                    st.preference(idx, "likedExamples")
                }
                result
            }
        };
        self.save(&mut st).await?;
        if matches!(op, "post" | "sync" | "subscribe" | "unsubscribe") && out["ok"] == true {
            self.changed.notify_one();
        }
        Ok(out)
    }
}
impl State {
    fn retry(&self, retry: &Option<(String, String)>) -> Option<Value> {
        let (key, fingerprint) = retry.as_ref()?;
        let entry = self.data["postKeys"].get(key)?;
        let post = &self.posts()[self.find(s(entry, "id"))?];
        Some(if s(entry, "fingerprint") == fingerprint {
            json!({"ok":true,"post":post,"replayed":true})
        } else {
            fail("idempotency key already used for a different post")
        })
    }
    pub(super) fn reply_retry(&self, retry: &Option<(String, String)>) -> Option<Value> {
        let (key, fingerprint) = retry.as_ref()?;
        let entry = self.data["replyKeys"].get(key)?;
        let mut post = self.posts()[self.find(s(entry, "postId"))?].clone();
        annotate(&mut post, now());
        Some(if s(entry, "fingerprint") == fingerprint {
            json!({"ok":true,"post":post,"replayed":true})
        } else {
            fail("idempotency key already used for a different reply")
        })
    }
    fn posts(&self) -> &[Value] {
        list(&self.data, "posts")
    }
    fn find(&self, id: &str) -> Option<usize> {
        self.posts().iter().position(|p| p["id"] == id)
    }
    fn summary(&self, t: u64) -> Value {
        let mut open = 0;
        let mut urgent = 0;
        for p in self.posts().iter().filter(|p| active(p, t)) {
            open += 1;
            if p["userUrgency"] == "urgent" {
                urgent += 1
            }
        }
        json!(crate::contracts::FeedSummaryInfo {
            rev: self.rev as i64,
            open,
            urgent
        })
    }
    fn snapshot(&self, q: &Value, cli: bool) -> Value {
        let pane = s(q, "pane");
        let scope = s(q, "scope");
        let limit = match number(q, "limit") {
            0 if cli => 12,
            0 => 80,
            n => n.min(if cli && !matches!(scope, "all" | "children") {
                50
            } else {
                500
            }) as usize,
        };
        if scope == "agent" || cli && !pane.is_empty() && scope.is_empty() {
            let mut items = self.items(pane);
            if yes(q, "urgentOnly") || yes(q, "urgent") {
                items.retain(|p| p["urgency"] == "urgent")
            }
            let offset = (number(q, "offset") as usize).min(items.len());
            items.drain(..offset);
            let total = items.len();
            items.truncate(limit);
            return json!({"ok":true,"pane":pane,"items":items,"remaining":total.saturating_sub(items.len())});
        }
        let t = now();
        let mut result = self.summary(t);
        result["ok"] = json!(true);
        let mut posts: Vec<_> = self
            .posts()
            .iter()
            .filter(|p| {
                s(q, "project").is_empty() || s(p, "project").eq_ignore_ascii_case(s(q, "project"))
            })
            .cloned()
            .collect();
        posts.sort_by_key(|p| std::cmp::Reverse(number(p, "updatedAt")));
        if scope == "children" || scope == "all" {
            if scope == "children" && pane.is_empty() {
                return fail("--children needs a parent terminal");
            }
            posts.retain(|p| {
                (scope != "children" || p["parentPane"] == pane)
                    && (yes(q, "includeClosed") || p["status"] == "open")
            });
            let offset = (number(q, "offset") as usize).min(posts.len());
            let end = (offset + limit).min(posts.len());
            result["remaining"] = json!(posts.len() - end);
            result["posts"] = json!(&posts[offset..end]);
            return result;
        }
        result["prefs"] = self.data["prefs"].clone();
        result["projects"] = json!(self
            .posts()
            .iter()
            .map(|p| s(p, "project"))
            .filter(|p| !p.is_empty())
            .collect::<BTreeSet<_>>());
        if scope == "timeline" {
            posts.retain(|p| p["status"] != "open" || p["userUrgency"] != "ignore");
            for p in &mut posts {
                annotate(p, t);
            }
            posts.sort_by(ordered);
            result["overflow"] = json!(posts
                .iter()
                .skip(limit)
                .map(|p| &p["id"])
                .collect::<Vec<_>>());
            posts.truncate(limit);
            result["posts"] = json!(posts);
        } else {
            let continuous = yes(q, "continuous");
            let mut unseen: Vec<_> = posts.iter().filter(|p| active(p, t)).collect();
            if !continuous {
                unseen.sort_by_key(|p| {
                    (
                        p["userUrgency"] != "urgent",
                        std::cmp::Reverse(number(p, "userScore") / 1500),
                    )
                })
            }
            let mut history: Vec<_> = posts
                .iter()
                .filter(|p| {
                    p["status"] != "open"
                        || read(p)
                        || (continuous
                            && p["userUrgency"] != "ignore"
                            && number(p, "snoozedUntil") > t)
                })
                .collect();
            if !continuous {
                history.sort_by_key(|p| {
                    std::cmp::Reverse(
                        p["resolvedAt"]
                            .as_u64()
                            .or_else(|| p["userSeenAt"].as_u64())
                            .unwrap_or_else(|| number(p, "updatedAt")),
                    )
                })
            }
            result["history"] = json!(history.iter().take(limit).collect::<Vec<_>>());
            result["resolved"] = json!(posts
                .iter()
                .filter(|p| !continuous && p["status"] != "open")
                .take(limit.min(40))
                .collect::<Vec<_>>());
            result["all"] = json!(posts
                .iter()
                .filter(|p| q["includeAll"] != "0"
                    && q["includeAll"] != false
                    && q["includeAll"] != "false"
                    && (yes(q, "includeClosed") || p["status"] == "open"))
                .take(limit)
                .collect::<Vec<_>>());
            result["forYou"] = json!(unseen.iter().take(limit).collect::<Vec<_>>());
            if continuous && (unseen.len() > limit || history.len() > limit) {
                result["overflow"] = json!({"forYou":unseen.iter().skip(limit).map(|p|&p["id"]).collect::<Vec<_>>(),"history":history.iter().skip(limit).map(|p|&p["id"]).collect::<Vec<_>>()})
            }
        }
        result
    }
}
mod alerts;
pub use alerts::Alerts;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delivery_laws() {
        use gdp_wired::prelude::prove_decision;
        let v = prove_decision(&FeedRoute::machine(), &FeedRoute::laws());
        assert!(v.proven && v.checked);
        let v = prove_decision(&Nudge::machine(), &Nudge::laws());
        assert!(v.proven && v.checked);
    }
    #[tokio::test]
    async fn socket_post_and_stale_read() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let socket = dir.path().join("feed.sock");
        assert_eq!(
            fs::metadata(&socket).await?.permissions().mode() & 0o777,
            0o600
        );
        let mut client = UnixStream::connect(&socket).await?;
        client.write_all(b"{\"op\":\"post\",\"pane\":\"t1\",\"kind\":\"decision\",\"title\":\"Ready?\",\"options\":[\"yes\",\"no\"]}\n").await?;
        let mut line = String::new();
        BufReader::new(client).read_line(&mut line).await?;
        let post = serde_json::from_str::<Value>(&line)?["post"].clone();
        let id = &post["id"];
        assert_eq!(post["options"][1]["key"], "2");
        assert_eq!(f.summary().await["urgent"], 1);
        let a = f
            .api(
                "/api/feed/reply",
                &json!({"id":id,"author":"t2","body":"check","resolve":false}),
            )
            .await?;
        let r = &a["post"]["replies"][0]["id"];
        assert_eq!(f.alert_ids().await.len(), 2);
        assert_eq!(
            f.api("/api/feed/read", &json!({"id":id})).await?["ok"],
            false
        );
        assert_eq!(
            f.api("/api/feed/read", &json!({"id":id,"replyIds":[r]}))
                .await?["ok"],
            true
        );
        let p = f.api("/api/feed", &json!({"scope":"timeline"})).await?["posts"][0].clone();
        serde_json::from_value::<crate::contracts::FeedPostInfo>(p.clone())?;
        assert_eq!(p["priority"], false);
        assert_eq!(p["needsAnswer"], true);
        assert!(f.alert_ids().await.is_empty());
        let disk: Value = serde_json::from_slice(&fs::read(dir.path().join("feed.json")).await?)?;
        assert!(read(&disk["posts"][0]));
        Ok(())
    }
    #[tokio::test]
    async fn restrict_media() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let p = dir.path().join("clip.mp4");
        fs::write(&p, b"test").await?;
        let p = p.to_str().unwrap();
        f.api(
            "/api/feed/post",
            &json!({"title":"clip","pane":"t3","media":[p]}),
        )
        .await?;
        assert!(f.media(p, "").await.is_some());
        assert!(f.media(p, "peer").await.is_none());
        assert!(f.media("/tmp/../.ssh/id.jpg", "").await.is_none());
        assert!(f.media("/tmp/.ssh/key.txt", "").await.is_none());
        Ok(())
    }
}
#[cfg(test)]
mod integration {
    use super::*;
    #[tokio::test]
    async fn queue_busy_replies_and_keep_peer_closure() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let agent = json!({"status":"working","pane":"t3","name":"Review","kind":"codex","session":"abc","cwd":"/tmp"});
        f.observe(&[agent]).await;
        let mut post = f
            .api(
                "/api/feed/post",
                &json!({"title":"Approve?","kind":"decision","pane":"t3"}),
            )
            .await?["post"]
            .clone();
        let id = post["id"].clone();
        let reply = f
            .api("/api/feed/reply", &json!({"id":id,"body":"Yes"}))
            .await?;
        assert_eq!(reply["queued"], true);
        assert_eq!(reply["delivered"], false);
        let mut st = f.state.lock().await;
        assert_eq!(st.data["outbox"].as_object().unwrap().len(), 1);
        post["updatedAt"] = json!(now() + 10000);
        post["replies"] = json!([{"author":"peer/t5","id":"later","at":now(),"body":"late note"}]);
        st.sync(&json!({"fromHost":"peer","posts":[post]}))?;
        assert_eq!(st.posts()[0]["status"], "resolved");
        assert_eq!(list(&st.posts()[0], "replies").len(), 2);
        Ok(())
    }
}
