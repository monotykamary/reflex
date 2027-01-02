// Driver operations enter only through the user-private socket. The desktop
// API can supervise leases, but never accepts tool arguments.
use crate::{gate::Gate, text};
use anyhow::{bail, ensure, Context, Result};
use axum::http::StatusCode;

use reflex_policies::{
    Admission, AdmissionInput, LockScreenApprovalPolicy, LockScreenApprovalPolicyInput,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    env, fs,
    os::unix::fs::{FileTypeExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    process::{Child, ChildStdout, Command},
    sync::{watch, Mutex, Semaphore},
    time::{sleep, timeout},
};
use uuid::Uuid;
mod live;
mod loop_runner;
mod privacy;
use live::{read, write, Live, MAX};
pub use loop_runner::VoiceManager;
fn success(v: impl Into<Value>) -> Value {
    json!({"ok":true,"result":v.into()})
}
fn fail(msg: &str) -> Value {
    json!({"ok":false,"error":msg})
}
fn name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.@:/-".contains(&b))
}
fn supported(tool: &str) -> bool {
    "apps computer active_context list_apps list_windows get_window_state get_accessibility_tree get_desktop_state check_permissions get_guide get_screen_size get_cursor_position get_browser_state get_agent_cursor_state set_agent_cursor verify_state zoom click double_click right_click drag scroll move_cursor type_text set_value hotkey press_key invoke_menu launch_app bring_to_front set_window_frame browser_prepare browser_click browser_type browser_select browser_navigate browser_dialog browser_pointer run_steps run_script".split_whitespace().any(|x|x==tool)
}
fn read_only_call(tool: &str, args: &Value) -> bool {
    let keys=match tool{
 "apps"=>"select","computer"=>"stop window query image_only replay wait_for wait_ms format quality max_width",
 "active_context"|"get_agent_cursor_state"=>"session",
 "list_windows"|"list_apps"|"get_window_state"|"get_desktop_state"|"check_permissions"=>"app pid window_id query include_screenshot include_accessibility_tree max_elements max_depth max_image_dimension prompt",
 _=>return false};
    args.as_object()
        .is_some_and(|obj| obj.keys().all(|k| keys.split_whitespace().any(|x| k == x)))
}
fn safe(v: &Value, depth: u32) -> bool {
    if depth > 24 {
        return false;
    }
    match v {
        Value::Object(obj) => obj.iter().all(|(k, x)| {
            !matches!(
                k.as_str(),
                "__proto__"
                    | "constructor"
                    | "prototype"
                    | "session"
                    | "browser_prepare"
                    | "screenshot_out_file"
                    | "debug_image_out"
            ) && (k != "tool"
                || x.as_str()
                    .is_some_and(|t| t != "browser_prepare" && supported(t)))
                && safe(x, depth + 1)
        }),
        Value::Array(a) => a.iter().all(|x| safe(x, depth + 1)),
        _ => true,
    }
}
// Accept only the driver forms for attaching by pid, launching an isolated
// profile, or explicitly selecting a signed-in window.
fn valid_prepare(args: &Value) -> bool {
    let positive = |v: &Value| matches!(v.as_u64(), Some(1..=9_007_199_254_740_991));
    let Some(obj) = args.as_object() else {
        return false;
    };
    if !obj.iter().all(|(key, v)| match key.as_str() {
        "pid" | "window_id" => positive(v),
        "allow_launch" => v.is_boolean(),
        "delivery_mode" => matches!(v.as_str(), Some("foreground" | "background")),
        "strategy" => v == &json!({"kind":"existing_profile"}),
        "profile" => {
            v == &json!({"mode":"isolated_new"})
                || (v["mode"] == "isolated_named"
                    && v.as_object().is_some_and(|o| o.len() == 2)
                    && v["name"].as_str().is_some_and(|n| {
                        (1..=64).contains(&n.len())
                            && n.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    }))
        }
        _ => false,
    }) {
        return false;
    }
    let launch = args["allow_launch"] == true;
    if obj.contains_key("strategy") {
        return obj.contains_key("pid")
            && obj.contains_key("window_id")
            && !launch
            && !obj.contains_key("profile");
    }
    !obj.contains_key("delivery_mode")
        && launch == obj.contains_key("profile")
        && (launch || obj.contains_key("pid"))
}

fn bind_session(tool: &str, args: &mut Value, id: &str) {
    if tool == "get_browser_state"
        || tool == "set_agent_cursor"
        || tool == "get_agent_cursor_state"
        || tool.starts_with("browser_")
    {
        args["session"] = json!(id);
    }
}
fn scripts() -> PathBuf {
    env::var_os("REFLEX_CUA_SCRIPTS")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("scripts"))
}
fn signed() -> Option<PathBuf> {
    env::var_os("REFLEX_CUA_DIR")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}
fn touch(p: &Path) -> Result<()> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(p)?;
    Ok(())
}
async fn process(cmd: &mut Command, v: &Value) -> Result<Value> {
    let mut p = cmd
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    write(&mut p.stdin.take().unwrap(), v).await?;
    let mut bytes = Vec::new();
    p.stdout
        .take()
        .unwrap()
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .await?;
    ensure!(
        bytes.len() as u64 <= MAX && p.wait().await?.success(),
        "Driver refused the call"
    );
    Ok(serde_json::from_slice(&bytes)?)
}
struct Mac {
    dir: PathBuf,
    path: PathBuf,
    request: PathBuf,
    live: Option<Live>,
    foreground: bool,
}
impl Drop for Mac {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.request);
        let _ = fs::remove_file(format!("{}.error", self.request.display()));
    }
}
struct Peer {
    machine: String,
    token: String,
    access: Access,
}
impl Peer {
    async fn send(&self, op: &str, tool: &str, args: &Value) -> Result<Value> {
        let body = json!({"op":op,"tool":tool,"args":args,"owner":self.token,"pane":"","existingProfile":self.access.profile,"observe":self.access.observe,"foreground":self.access.foreground});
        process(
            Command::new("hc").args([
                "exec",
                "--on",
                &self.machine,
                "-i",
                "--timeout",
                "245",
                "--",
                "/Applications/Reflex.app/Contents/Resources/scripts/reflex-helper",
                "cua",
                "_peer",
            ]),
            &body,
        )
        .await
    }
}
enum Driver {
    Mac(Mac),
    Pipe(Child, BufReader<ChildStdout>),
    Peer(Peer),
}
impl Drop for Driver {
    fn drop(&mut self) {
        if let Self::Peer(peer) = self {
            let close = Peer {
                machine: peer.machine.clone(),
                token: peer.token.clone(),
                access: peer.access,
            };
            if let Ok(rt) = tokio::runtime::Handle::try_current() {
                rt.spawn(async move {
                    let _ = timeout(
                        Duration::from_secs(10),
                        close.send("release", "", &Value::Null),
                    )
                    .await;
                });
            }
        }
    }
}
fn gcp_box(target: &str) -> Option<(String, String, String, bool)> {
    let words: Vec<&str> = target.split_whitespace().collect();
    if words.len() < 9 || words[0] != "gcloud" || words[1] != "compute" || words[2] != "ssh" {
        return None;
    }
    let inst = words[3];
    if inst.is_empty()
        || inst.starts_with('-')
        || !inst
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return None;
    }
    let proj = words[4].strip_prefix("--project=")?;
    let zone = words[5].strip_prefix("--zone=")?;
    if proj.is_empty()
        || zone.is_empty()
        || !proj
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-.:".contains(&b))
        || !zone
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return None;
    }
    let iap = words.contains(&"--tunnel-through-iap");
    Some((inst.to_owned(), proj.to_owned(), zone.to_owned(), iap))
}
fn box_id(target: &str) -> Option<&str> {
    let mut words = target.split_whitespace();
    if words.next() != Some("instabox") || words.next() != Some("ssh") {
        return None;
    }
    let id = words.next()?;
    (!id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        && matches!(words.next(), None | Some("--"))
        && words.next().is_none())
    .then_some(id)
}
impl Driver {
    fn open(machine: &Value, access: Access) -> Result<Self> {
        let id = Uuid::new_v4().to_string();
        let local = machine["local"] == true;
        if local && cfg!(target_os = "macos") {
            let dir = signed().context("Start Reflex.app")?;
            let request = dir.join(format!(
                "{id}{}",
                if access.profile {
                    ".profile.request"
                } else {
                    ".request"
                }
            ));
            touch(&request)?;
            return Ok(Self::Mac(Mac {
                path: dir.join(format!("{id}.sock")),
                dir,
                request,
                live: None,
                foreground: access.foreground,
            }));
        }
        let worker = scripts().join("reflex-helper");
        let mut flags = Vec::new();
        if access.profile {
            flags.push("profile")
        }
        if access.foreground {
            flags.push("foreground")
        }
        let mut command = if local {
            let mut c = Command::new(worker);
            c.args(["cua", "_worker"]).args(flags);
            c
        } else if let Some((inst, proj, zone, iap)) = gcp_box(text(machine, "target")) {
            let line = format!(
                r#"exec "$HOME/.local/bin/reflex-helper" cua _worker {}"#,
                flags.join(" ")
            );
            let mut c = Command::new("gcloud");
            c.args([
                "compute",
                "ssh",
                &inst,
                &format!("--project={proj}"),
                &format!("--zone={zone}"),
                "--quiet",
            ]);
            if iap {
                c.arg("--tunnel-through-iap");
            }
            c.args([
                "--ssh-flag=-T",
                "--ssh-flag=-oBatchMode=yes",
                "--ssh-flag=-oServerAliveInterval=10",
                "--ssh-flag=-oServerAliveCountMax=2",
                "--command",
                &line,
            ]);
            c
        } else if let Some(id) = box_id(text(machine, "target")) {
            let line = format!(
                r#"exec "$HOME/.local/bin/reflex-helper" cua _worker {}"#,
                flags.join(" ")
            );
            let mut c = Command::new("instabox");
            c.args([
                "ssh",
                id,
                "--no-paste",
                "--",
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "ServerAliveInterval=10",
                "-o",
                "ServerAliveCountMax=2",
                &line,
            ]);
            c
        } else {
            return Ok(Self::Peer(Peer {
                machine: text(machine, "id").into(),
                token: id,
                access,
            }));
        };
        let mut p = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let reader = BufReader::new(p.stdout.take().unwrap());
        Ok(Self::Pipe(p, reader))
    }
    async fn call(&mut self, name: &str, args: &Value) -> Result<Value> {
        match self {
            Self::Mac(m) => {
                for _ in 0..200 {
                    if m.path.exists() {
                        break;
                    }
                    ensure!(
                        !Path::new(&format!("{}.error", m.request.display())).exists(),
                        "Check Reflex Accessibility and Screen Recording permissions"
                    );
                    sleep(Duration::from_millis(50)).await;
                }
                ensure!(m.path.exists(), "Signed desktop driver unavailable");
                if matches!(name, "apps" | "computer") {
                    if m.live.is_none() {
                        let mut c = Command::new(scripts().join("../cua-driver"));
                        c.env_clear()
                            .arg("mcp")
                            .arg("--socket")
                            .arg(&m.path)
                            .env("HOME", env::var_os("HOME").unwrap_or_default())
                            .env("CUA_DRIVER_RS_HOME", &m.dir)
                            .env("DO_NOT_TRACK", "1");
                        if m.foreground {
                            c.arg("--allow-foreground");
                        }
                        m.live = Some(timeout(Duration::from_secs(30), Live::spawn(c)).await??);
                    }
                    return timeout(
                        Duration::from_secs(130),
                        m.live.as_mut().unwrap().call(name, args),
                    )
                    .await?;
                }
                let mut c = Command::new(scripts().join("../cua-driver"));
                c.arg("call")
                    .arg("--socket")
                    .arg(&m.path)
                    .arg(name)
                    .env_clear()
                    .env("HOME", env::var_os("HOME").unwrap_or_default())
                    .env("CUA_DRIVER_EMBEDDED", "1")
                    .env("CUA_DRIVER_RS_HOME", &m.dir)
                    .env("DO_NOT_TRACK", "1");
                let v = timeout(Duration::from_secs(130), process(&mut c, args)).await??;
                ensure!(v["isError"] != true, "Driver refused the call");
                Ok(success(v))
            }
            Self::Pipe(child, reader) => {
                write(
                    child.stdin.as_mut().unwrap(),
                    &json!({"tool":name,"args":args}),
                )
                .await?;
                let reply = read(reader, None).await?;
                ensure!(reply["ok"].is_boolean(), "Bad driver response");
                Ok(reply)
            }
            Self::Peer(peer) => {
                let approval = peer.send("request", "", &Value::Null).await?;
                ensure!(
                    approval["ok"] == true && approval["result"]["state"] == "active",
                    "Peer desktop unavailable or paused"
                );
                peer.send("call", name, args).await
            }
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Access {
    profile: bool,
    observe: bool,
    foreground: bool,
}
#[derive(Clone, PartialEq, Eq, Hash)]
struct Owner {
    origin: String,
    pane: String,
    name: String,
}
struct Lease {
    id: String,
    nonce: String,
    owner: Owner,
    target: String,
    access: Access,
    state: &'static str,
    last: Instant,
    expires_at_ms: Option<u64>,
    tool: String,
    busy: bool,
    window: Option<(u64, u64)>,
    driver: Option<Driver>,
    stop: watch::Sender<bool>,
}
impl Lease {
    fn status(&self) -> Value {
        let source = if self.owner.pane.is_empty() {
            &self.owner.origin
        } else {
            &self.owner.pane
        };
        json!({
            "id": self.id,
            "requestNonce": self.nonce,
            "state": self.state,
            "observe": self.access.observe,
            "existingProfile": self.access.profile,
            "foreground": self.access.foreground,
            "controller": format!("{source} · {}", self.owner.name),
            "tool": self.tool,
            "busy": self.busy,
            "expiresAtMs": self.expires_at_ms,
        })
    }
    fn marker(&self, remove: bool) {
        if let Some(dir) = signed() {
            for stage in ["active", "pending", "paused"] {
                let path = dir.join(format!("{}.{stage}", self.id));
                if !remove && self.state == stage {
                    let _ = touch(&path);
                } else {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
    fn pause(&mut self) {
        self.stop.send_replace(true);
        self.state = "paused";
        self.last = Instant::now();
        self.driver = None;
        self.window = None;
        self.marker(false);
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        self.stop.send_replace(true);
        self.marker(true);
    }
}
#[derive(Default)]
struct Sessions {
    current: HashMap<String, Lease>,
    read_only: HashSet<String>,
    stopped: HashMap<String, Owner>,
    expired: HashMap<String, Owner>,
    expired_ids: VecDeque<String>,
    resolved_ids: VecDeque<String>,
    diagnostics: HashSet<String>,
}
impl Sessions {
    fn record_expired(&mut self, id: String) {
        if self.expired_ids.iter().any(|x| x == &id) {
            return;
        }
        if self.expired_ids.len() >= 256 {
            self.expired_ids.pop_front();
        }
        self.expired_ids.push_back(id);
    }
    fn record_resolved(&mut self, id: String) {
        if self.resolved_ids.iter().any(|x| x == &id) {
            return;
        }
        if self.resolved_ids.len() >= 256 {
            self.resolved_ids.pop_front();
        }
        self.resolved_ids.push_back(id);
    }
    fn expire(&mut self) {
        let mut newly_expired = Vec::new();
        let now_ms = crate::now();
        self.current.retain(|machine, l| {
            let timed_out = l.last.elapsed().as_secs()
                >= if l.state == "pending" { 120 } else { 300 };
            let past_deadline = l.state == "pending"
                && l.expires_at_ms.is_some_and(|exp| now_ms > exp);
            if timed_out || past_deadline {
                self.expired.insert(machine.clone(), l.owner.clone());
                newly_expired.push(l.id.clone());
                false
            } else {
                true
            }
        });
        for id in newly_expired {
            self.record_expired(id);
        }
    }
}
pub struct Broker {
    boot_id: String,
    gate: Arc<Gate>,
    sessions: Mutex<Sessions>,
    voice: Mutex<Option<Arc<VoiceManager>>>,
}
impl Broker {
    pub async fn attach_voice(&self, voice: Arc<VoiceManager>) {
        *self.voice.lock().await = Some(voice);
    }

    pub(crate) async fn dispatch_internal(&self, req: Value) -> Result<Value> {
        Box::pin(self.request(&req)).await
    }

    pub async fn new(data: &Path, gate: Arc<Gate>) -> Result<Arc<Self>> {
        let path = data.join("cua.sock");
        if let Ok(meta) = fs::symlink_metadata(&path) {
            ensure!(
                meta.file_type().is_socket(),
                "Unexpected cua.sock file type"
            );
            match UnixStream::connect(&path).await {
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                    fs::remove_file(&path)?
                }
                _ => bail!("Computer use socket already in use"),
            }
        }
        let listener = UnixListener::bind(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        let service = Arc::new(Self {
            boot_id: Uuid::new_v4().simple().to_string(),
            gate,
            sessions: Mutex::default(),
            voice: Mutex::default(),
        });
        let weak = Arc::downgrade(&service);
        tokio::spawn(async move {
            let slots = Arc::new(Semaphore::new(32));
            let mut timer = tokio::time::interval(Duration::from_secs(5));
            loop {
                tokio::select! {
                _=timer.tick()=>{
                let Some(b)=weak.upgrade() else{break};
                let mut state=b.sessions.lock().await;state.expire();
                let mut blocked=vec![];
                for (machine,lease) in &state.current{if !b.gate.desktop_allowed(&lease.owner.pane).await{blocked.push(machine.clone())}}
                for machine in blocked{state.current.remove(&machine);}
                },
                result=listener.accept()=>{
                let Ok((mut sock,_))=result else{break};
                let Some(b)=weak.upgrade() else{break};
                let Ok(slot)=slots.clone().try_acquire_owned()else{continue};
                tokio::spawn(async move{
                let _slot=slot;let mut line=Vec::new();
                let read=timeout(Duration::from_secs(5),BufReader::new((&mut sock).take(131073)).read_until(10,&mut line)).await;
                if !matches!(read,Ok(Ok(_)))||line.len()>131072||line.last()!=Some(&10){return}
                let answer=match serde_json::from_slice::<Value>(&line){Ok(raw)=>b.request(&raw).await.unwrap_or_else(|e|fail(&e.to_string())),Err(_)=>fail("Invalid request")};
                let mut bytes=answer.to_string();if bytes.len()>=MAX as usize{bytes=fail("Driver response too large").to_string()}
                bytes.push('\n');let _=timeout(Duration::from_secs(10),sock.write_all(bytes.as_bytes())).await;
                });
                }
                }
            }
        });
        Ok(service)
    }
    pub async fn status(&self, machine: &str) -> Value {
        let mut m = self.sessions.lock().await;
        m.expire();
        m.current
            .get(machine)
            .map(Lease::status)
            .unwrap_or_default()
    }
    pub async fn read_only(&self, machine: &str) {
        let mut m = self.sessions.lock().await;
        m.read_only.insert(machine.into());
        if m.current.get(machine).is_some_and(|l| !l.access.observe) {
            m.current.remove(machine);
        }
    }
    pub async fn writable(&self, machine: &str) {
        self.sessions.lock().await.read_only.remove(machine);
    }
    pub async fn revoke_pane(&self, pane: &str) {
        self.sessions
            .lock()
            .await
            .current
            .retain(|_, l| l.owner.pane != pane)
    }
    pub async fn control(&self, machine: &str, id: &str, action: &str, meta: &Value) -> Value {
        self.control_status(machine, id, action, meta).await.1
    }
    pub async fn control_status(
        &self,
        machine: &str,
        id: &str,
        action: &str,
        meta: &Value,
    ) -> (StatusCode, Value) {
        let body_id = id.trim();
        let req_id = meta
            .get("requestId")
            .or_else(|| meta.get("request_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let req_nonce = meta
            .get("requestNonce")
            .or_else(|| meta.get("request_nonce"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if !body_id.is_empty() && req_id.is_some_and(|r| r != body_id) {
            return (StatusCode::CONFLICT, fail("Mismatched desktop request ID"));
        }
        let effective_id = if !body_id.is_empty() {
            body_id
        } else {
            req_id.unwrap_or("")
        };

        let mut st = self.sessions.lock().await;
        st.expire();
        let read_only = st.read_only.contains(machine);
        let is_lockscreen = matches!(
            text(meta, "source").trim().to_ascii_lowercase().as_str(),
            "lockscreen" | "lock_screen" | "notification"
        );
        if is_lockscreen {
            if meta.get("authenticated").and_then(Value::as_bool) != Some(true) {
                return (
                    StatusCode::UNAUTHORIZED,
                    fail("Authentication required for approval"),
                );
            }
            if effective_id.is_empty() {
                return (
                    StatusCode::BAD_REQUEST,
                    fail("Missing pending desktop request ID"),
                );
            }
            if action == "stop" {
                return (
                    StatusCode::CONFLICT,
                    fail("Use deny for pending notification approvals"),
                );
            }
        }
        let has_policy_fields = is_lockscreen
            || [
                "authenticated",
                "expired",
                "expiresAtMs",
                "expiresAt",
                "pending",
                "alreadyResolved",
                "resolved",
                "approveIntent",
                "denyIntent",
            ]
            .iter()
            .any(|k| meta.get(*k).is_some());

        let matching_lease = st.current.get(machine).filter(|l| l.id == effective_id);
        let current_state = matching_lease.map(|l| l.state);
        let host_expired = matching_lease.is_some_and(|l| {
            l.state == "pending" && l.expires_at_ms.is_some_and(|exp| crate::now() > exp)
        });
        let nonce_mismatch = req_nonce.is_some_and(|nonce| {
            matching_lease.is_some_and(|l| l.nonce != nonce)
        });
        if nonce_mismatch {
            return (StatusCode::CONFLICT, fail("Desktop request nonce mismatch"));
        }

        // Pending-only "deny" must NEVER terminate an active or paused session.
        if action == "deny" && matches!(current_state, Some("active" | "paused")) {
            return (
                StatusCode::CONFLICT,
                fail("Cannot deny an already active desktop lease"),
            );
        }
        // Keep "stop" solely for explicit Stop of active/paused sessions.
        if action == "stop" && current_state == Some("pending") {
            return (
                StatusCode::CONFLICT,
                fail("Use deny for pending desktop approval requests"),
            );
        }

        let lease_is_pending = current_state == Some("pending");
        let is_approval_action = matches!(action, "approve" | "deny") || has_policy_fields;

        let mut mark_resolved = false;
        if is_approval_action {
            let authenticated = match meta.get("authenticated") {
                Some(v) => v.as_bool() == Some(true),
                None => !is_lockscreen,
            };
            let expired = host_expired
                || meta["expired"] == true
                || meta["expiresAtMs"]
                    .as_u64()
                    .is_some_and(|exp| crate::now() > exp)
                || meta["expiresAt"]
                    .as_u64()
                    .is_some_and(|exp| crate::now() > exp)
                || (!effective_id.is_empty() && st.expired_ids.iter().any(|x| x == effective_id));
            let resolved = (!effective_id.is_empty()
                && st.resolved_ids.iter().any(|x| x == effective_id))
                || meta["alreadyResolved"] == true
                || meta["resolved"] == true;
            let pending = lease_is_pending && meta["pending"] != false;
            let approve_intent = meta
                .get("approveIntent")
                .and_then(Value::as_bool)
                .unwrap_or(action == "approve");
            let deny_intent = meta
                .get("denyIntent")
                .and_then(Value::as_bool)
                .unwrap_or(action == "deny");
            let decision = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
                authenticated,
                pending,
                expired,
                resolved,
                approve_intent,
                deny_intent,
            });
            let permitted = match action {
                "approve" => decision.approve,
                "deny" => decision.deny,
                _ => decision.approve || decision.deny,
            };
            if !permitted {
                if !authenticated {
                    return (
                        StatusCode::UNAUTHORIZED,
                        fail("Authentication required for approval"),
                    );
                }
                if expired {
                    return (StatusCode::CONFLICT, fail("Expired desktop request"));
                }
                if resolved {
                    return (
                        StatusCode::CONFLICT,
                        fail("Approval request already resolved"),
                    );
                }
                if !pending {
                    return (
                        StatusCode::CONFLICT,
                        fail(if current_state.is_some() {
                            "Desktop state changed"
                        } else {
                            "Expired desktop request"
                        }),
                    );
                }
                return (StatusCode::BAD_REQUEST, fail("Invalid approval intent"));
            }
            mark_resolved = decision.next_resolved;
        }

        let Some(l) = st.current.get_mut(machine).filter(|l| l.id == effective_id) else {
            return (StatusCode::CONFLICT, fail("Expired desktop request"));
        };
        let owner = l.owner.clone();
        match (action, l.state) {
            ("deny", "pending") => {
                st.stopped.insert(machine.into(), owner.clone());
                st.current.remove(machine);
                if mark_resolved {
                    st.record_resolved(effective_id.to_owned());
                }
            }
            ("stop", "active" | "paused") => {
                st.stopped.insert(machine.into(), owner.clone());
                st.current.remove(machine);
            }
            ("pause", "active") => l.pause(),
            ("approve", "pending") => {
                if (read_only && !l.access.observe) || !self.gate.desktop_allowed(&owner.pane).await
                {
                    return (
                        StatusCode::FORBIDDEN,
                        fail("Permission Guard or a read-only desktop blocks control"),
                    );
                }
                l.state = "active";
                l.expires_at_ms = None;
                l.stop = watch::channel(false).0;
                l.last = Instant::now();
                l.marker(false);
                if mark_resolved {
                    st.record_resolved(effective_id.to_owned());
                }
            }
            ("resume", "paused") => {
                if (read_only && !l.access.observe) || !self.gate.desktop_allowed(&owner.pane).await
                {
                    return (
                        StatusCode::FORBIDDEN,
                        fail("Permission Guard or a read-only desktop blocks control"),
                    );
                }
                l.state = "active";
                l.stop = watch::channel(false).0;
                l.last = Instant::now();
                l.marker(false);
            }
            _ => return (StatusCode::CONFLICT, fail("Desktop state changed")),
        }
        self.gate
            .audit_desktop(
                &owner.pane,
                machine,
                action,
                if matches!(action, "stop" | "deny" | "pause") {
                    "defer"
                } else {
                    "approve"
                },
            )
            .await;
        (
            StatusCode::OK,
            success(
                st.current
                    .get(machine)
                    .map(Lease::status)
                    .unwrap_or_default(),
            ),
        )
    }
    async fn request(&self, b: &Value) -> Result<Value> {
        let origin = b["origin"].as_str().unwrap_or("here");
        let owner = text(b, "owner");
        let pane = text(b, "pane");
        let op = text(b, "op");
        let machine = match text(b, "machine") {
            "here" | "local" => "this-mac",
            id => id,
        };
        ensure!(
            name(owner) && name(origin) && (pane.is_empty() || name(pane)),
            "Invalid desktop identity"
        );
        let identity = Owner {
            origin: origin.into(),
            pane: if origin == "here" || pane.is_empty() {
                pane.into()
            } else {
                format!("{origin}/{pane}")
            },
            name: owner.into(),
        };
        let mut st = self.sessions.lock().await;
        st.expire();
        if matches!(op, "release" | "stop" | "handoff") {
            let l = st
                .current
                .get_mut(machine)
                .filter(|l| l.owner == identity)
                .context("No matching controller")?;
            if op == "handoff" {
                ensure!(l.state == "active", "Desktop is not active");
                l.pause()
            } else {
                st.current.remove(machine);
            }
            self.gate
                .audit_desktop(&identity.pane, machine, op, "defer")
                .await;
            return Ok(success(if op == "handoff" {
                "paused"
            } else {
                "released"
            }));
        }
        if op == "do" {
            let goal = text(b, "goal");
            ensure!(!goal.trim().is_empty(), "Missing goal");
            let voice = self
                .voice
                .lock()
                .await
                .clone()
                .context("Voice/CUA loop engine unavailable")?;
            let max_steps = b["maxSteps"].as_u64();
            let watch_only = b["watch"] == true;
            let res = voice
                .run_tier1_loop(self, machine, goal, max_steps, watch_only)
                .await?;
            return Ok(success(res));
        }
        let machines = crate::desktop::machines();
        if op == "ls" {
            return Ok(success(machines.iter().map(|m|json!({"id":m["id"],"name":m["name"],"os":m["os"],"online":m["online"]!=false,"control":st.current.get(text(m,"id")).map(|l|l.state).unwrap_or("off")})).collect::<Vec<_>>()));
        }
        let Some(target) = machines
            .iter()
            .find(|m| m["id"] == machine && m["online"] != false)
        else {
            st.current.remove(machine);
            bail!("Unknown or offline desktop")
        };
        ensure!(!st.diagnostics.contains(machine), "Diagnostics in progress");
        if op == "doctor" {
            ensure!(!st.current.contains_key(machine), "Desktop in use");
            ensure!(
                target["local"] == true || box_id(text(target, "target")).is_some(),
                "Run doctor on the target Mac"
            );
            let mut worker = Driver::open(
                target,
                Access {
                    observe: true,
                    ..Access::default()
                },
            )?;
            st.diagnostics.insert(machine.into());
            drop(st);
            let output=timeout(Duration::from_secs(220),async {
 let permissions=worker.call("check_permissions",&json!({"prompt":false})).await?;
 if permissions["ok"]!=true{return Ok(permissions)}
 let probe=worker.call("run_script",&json!({"script":"return 6 * 7","max_calls":1,"timeout_ms":3000})).await?;
 if probe["ok"]!=true{return Ok(probe)}
 Ok(success(json!({"machine":machine,"permissions":permissions["result"],"probe":probe["result"]})))
 }).await;
            self.sessions.lock().await.diagnostics.remove(machine);
            return output?;
        }
        if op == "status" {
            let mut result = match st.current.get(machine) {
                Some(l) if l.owner == identity => l.status(),
                Some(_) => json!({"state":"occupied"}),
                None => json!({"state":"off"}),
            };
            result["machine"] = json!(machine);
            return Ok(success(result));
        }
        let mut args = b["args"].clone();
        let tool = if op == "request" {
            "request"
        } else {
            text(b, "tool")
        };
        ensure!(
            op == "request"
                || (op == "call"
                    && supported(tool)
                    && args.is_object()
                    && safe(&args, 0)
                    && (tool != "browser_prepare" || valid_prepare(&args))),
            "Unsupported operation or arguments"
        );
        let access = Access {
            observe: op == "request" && b["observe"] == true,
            foreground: op == "request" && b["foreground"] == true,
            profile: op == "request" && b["existingProfile"] == true,
        };
        ensure!(
            !access.observe || !(access.foreground || access.profile),
            "Profile and foreground require control"
        );
        let current = st.current.get(machine);
        if current.is_some_and(|l| l.target != text(target, "target")) {
            st.current.remove(machine);
            bail!("Desktop changed; request fresh access")
        }
        if (st.read_only.contains(machine) && !current.map_or(access.observe, |l| l.access.observe))
            || !self.gate.desktop_allowed(&identity.pane).await
        {
            if current.is_some_and(|l| l.owner.pane == identity.pane) {
                st.current.remove(machine);
            }
            self.gate
                .audit_desktop(&identity.pane, machine, tool, "defer")
                .await;
            bail!("Permission Guard or a read-only desktop blocks control")
        }
        let needs_profile = tool == "browser_prepare" && args.get("strategy").is_some();
        if !st.current.contains_key(machine) {
            ensure!(
                !needs_profile,
                "Signed-in Chromium access requires request --existing-profile"
            );
            ensure!(
                st.stopped.get(machine) != Some(&identity),
                "Desktop session stopped"
            );
            ensure!(
                st.expired.get(machine) != Some(&identity) || op == "request",
                "Desktop session expired"
            );
            let trusted = matches!(origin, "here" | "peer" | ".")
                || origin == machine
                || machines
                    .iter()
                    .any(|m| m["id"] == origin && m["online"] != false && m["os"] == "macos");
            let lease_id = Uuid::new_v4().to_string();
            let l = Lease {
                nonce: format!("{}-{lease_id}", self.boot_id),
                id: lease_id,
                owner: identity.clone(),
                target: text(target, "target").into(),
                access,
                state: if trusted { "active" } else { "pending" },
                last: Instant::now(),
                expires_at_ms: if trusted {
                    None
                } else {
                    Some(crate::now().saturating_add(120_000))
                },
                tool: tool.into(),
                busy: false,
                window: None,
                driver: None,
                stop: watch::channel(false).0,
            };
            l.marker(false);
            st.current.insert(machine.into(), l);
            self.gate
                .audit_desktop(
                    &identity.pane,
                    machine,
                    "request",
                    if trusted { "approve" } else { "ask" },
                )
                .await;
        }
        let lease = st.current.get_mut(machine).unwrap();
        ensure!(
            lease.owner == identity,
            "Another controller holds this desktop"
        );
        if op == "request" {
            ensure!(
                lease.access == access,
                "Release before changing permissions"
            );
            return Ok(success(lease.status()));
        }
        let allowed = Admission::run(&AdmissionInput {
            approved: lease.state == "active",
            observing: lease.access.observe,
            read: read_only_call(tool, &args),
            remaining: !lease.busy,
            profile: lease.access.profile,
            needs_profile,
        });
        ensure!(
            allowed.allow,
            if needs_profile && !lease.access.profile {
                "Signed-in Chromium access requires request --existing-profile"
            } else {
                "Desktop control unavailable, busy, or observation-only"
            }
        );
        if tool == "check_permissions" {
            args["prompt"] = json!(false);
            args.as_object_mut().unwrap().remove("probe_direct_capture");
        }
        if matches!(tool, "click" | "type_text" | "hotkey" | "press_key")
            && ["target", "scope", "pid", "window_id"]
                .iter()
                .all(|k| args[*k].is_null())
        {
            let (pid, window) = lease.window.context("Snapshot an exact window first")?;
            args["pid"] = json!(pid);
            args["window_id"] = json!(window);
        }
        if tool == "get_window_state" {
            lease.window = None
        }
        let mut driver = match lease.driver.take() {
            Some(d) => d,
            None => Driver::open(target, lease.access)?,
        };
        let id = lease.id.clone();
        // A peer validates the original args and binds its own local lease.
        if !matches!(driver, Driver::Peer(_)) {
            bind_session(tool, &mut args, &id);
        }
        let mut revoked = lease.stop.subscribe();
        lease.busy = true;
        lease.last = Instant::now();
        lease.tool = tool.into();
        drop(st);
        self.gate
            .audit_desktop(&identity.pane, machine, tool, "approve")
            .await;
        let answer = tokio::select! {biased;_=revoked.changed()=>Err(anyhow::anyhow!("Controller revoked")),result=timeout(Duration::from_secs(225),driver.call(tool,&args))=>result.unwrap_or_else(|_|Err(anyhow::anyhow!("Desktop operation timed out")))};
        let mut st = self.sessions.lock().await;
        let lease = st
            .current
            .get_mut(machine)
            .filter(|l| l.id == id)
            .context("Controller revoked")?;
        lease.busy = false;
        let valid = !*revoked.borrow();
        ensure!(
            lease.state == "active" && valid && self.gate.desktop_allowed(&identity.pane).await,
            "Controller revoked"
        );
        let answer = answer?;
        if tool == "get_window_state" && answer["ok"] == true {
            lease.window = args["pid"].as_u64().zip(args["window_id"].as_u64())
        }
        lease.driver = Some(driver);
        Ok(answer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_prepare_arguments() {
        let existing = json!({"pid":12,"window_id":4,"strategy":{"kind":"existing_profile"}});
        assert!(supported("browser_prepare"));
        assert!(!read_only_call("browser_prepare", &existing));
        assert!(valid_prepare(&existing));
        assert!(valid_prepare(&json!({"pid":12})));
        assert!(valid_prepare(
            &json!({"allow_launch":true,"profile":{"mode":"isolated_new"}})
        ));
        assert!(valid_prepare(
            &json!({"allow_launch":true,"profile":{"mode":"isolated_named","name":"work-1"}})
        ));
        for bad in [
            json!({}),
            json!({"pid":0}),
            json!({"pid":1.5}),
            json!({"pid":12,"session":"client"}),
            json!({"pid":12,"delivery_mode":"foreground"}),
            json!({"pid":12,"strategy":existing["strategy"]}),
            json!({"pid":12,"window_id":4,"strategy":{"kind":"existing_profile","extra":true}}),
            json!({"allow_launch":true}),
            json!({"pid":12,"profile":{"mode":"isolated_new"}}),
            json!({"allow_launch":true,"profile":{"mode":"isolated_named","name":"../escape"}}),
            json!({"allow_launch":true,"profile":{"mode":"isolated_new","path":"/tmp"}}),
        ] {
            assert!(!valid_prepare(&bad), "{bad}");
        }
        assert!(!safe(
            &json!({"steps":[{"tool":"browser_prepare","args":existing}]}),
            0
        ));
        assert!(!safe(&json!({"steps":[{"browser_prepare":existing}]}), 0));
        assert!(!safe(&json!({"steps":[{"args":{"session":"client"}}]}), 0));
    }

    #[test]
    fn browser_session_is_lease_owned() {
        let mut args = json!({});
        bind_session("list_windows", &mut args, "lease");
        assert_eq!(args, json!({}));
        for tool in ["get_browser_state", "browser_prepare", "browser_click"] {
            let mut args = json!({"pid":12});
            bind_session(tool, &mut args, "lease");
            assert_eq!(args, json!({"pid":12,"session":"lease"}));
        }
    }
    #[tokio::test]
    async fn packed_stream_matches_response_ids() -> Result<()> {
        let (client_io, server_io) = tokio::io::duplex(8192);
        let peer = tokio::spawn(async move {
            let (r, mut w) = tokio::io::split(server_io);
            let mut io = BufReader::new(r);
            assert_eq!(read(&mut io, None).await?["method"], "initialize");
            write(&mut w, &json!({"id":1,"result":{}})).await?;
            assert_eq!(
                read(&mut io, None).await?["method"],
                "notifications/initialized"
            );
            let request = read(&mut io, None).await?;
            assert_eq!(request["params"]["name"], "list_windows");
            write(&mut w, &json!({"method":"progress"})).await?;
            write(&mut w, &json!({"id":1,"result":"old"})).await?;
            write(
                &mut w,
                &json!({"id":request["id"],"result":"current"}),
            )
            .await
        });
        timeout(Duration::from_secs(5), async {
            let (r, mut w) = tokio::io::split(client_io);
            let mut reader = BufReader::new(r);
            live::handshake(&mut w, &mut reader).await?;
            assert_eq!(
                live::call_io(&mut w, &mut reader, 2, "list_windows", &json!({})).await?["result"],
                "current"
            );
            peer.await?
        })
        .await?
    }

    async fn test_broker_with_pending_lease(
        machine: &str,
        lease_id: &str,
    ) -> Result<(tempfile::TempDir, Arc<Broker>)> {
        let dir = tempfile::tempdir()?;
        let data = dir.path().to_path_buf();
        let core = data.join("core.sock").to_string_lossy().into_owned();
        let gate = Gate::new(&data, &core).await?;
        let broker = Broker::new(&data, gate).await?;
        {
            let mut st = broker.sessions.lock().await;
            st.current.insert(
                machine.to_owned(),
                Lease {
                    id: lease_id.to_owned(),
                    nonce: format!("{}-{lease_id}", broker.boot_id),
                    owner: Owner {
                        origin: "foreign-lane".into(),
                        pane: "p-lock".into(),
                        name: "agent".into(),
                    },
                    target: "local".into(),
                    access: Access::default(),
                    state: "pending",
                    last: Instant::now(),
                    expires_at_ms: Some(crate::now().saturating_add(120_000)),
                    tool: "request".into(),
                    busy: false,
                    window: None,
                    driver: None,
                    stop: watch::channel(false).0,
                },
            );
        }
        Ok((dir, broker))
    }

    #[tokio::test]
    async fn desktop_control_enforces_lock_screen_approval_policy() -> Result<()> {
        let (_dir, broker) = test_broker_with_pending_lease("this-mac", "lease-1").await?;

        // Unauthenticated lock-screen approval fails closed and keeps the lease pending.
        let unauth_missing = broker
            .control(
                "this-mac",
                "lease-1",
                "approve",
                &json!({"source": "lockscreen"}),
            )
            .await;
        assert_eq!(unauth_missing["ok"], false);
        assert!(
            text(&unauth_missing, "error").contains("Authentication"),
            "{unauth_missing}"
        );
        let unauth_false = broker
            .control(
                "this-mac",
                "lease-1",
                "approve",
                &json!({"source": "lockscreen", "authenticated": false}),
            )
            .await;
        assert_eq!(unauth_false["ok"], false);
        assert_eq!(broker.status("this-mac").await["state"], "pending");

        // Expired request fails closed and keeps the lease pending.
        let expired_flag = broker
            .control(
                "this-mac",
                "lease-1",
                "approve",
                &json!({"source": "lockscreen", "authenticated": true, "expired": true}),
            )
            .await;
        assert_eq!(expired_flag["ok"], false);
        assert!(
            text(&expired_flag, "error").contains("Expired"),
            "{expired_flag}"
        );
        let expired_ts = broker
            .control(
                "this-mac",
                "lease-1",
                "approve",
                &json!({"source": "lockscreen", "authenticated": true, "expiresAtMs": 1}),
            )
            .await;
        assert_eq!(expired_ts["ok"], false);
        assert_eq!(broker.status("this-mac").await["state"], "pending");

        // Valid authenticated approval transitions pending -> active.
        let approved = broker
            .control(
                "this-mac",
                "lease-1",
                "approve",
                &json!({"source": "lockscreen", "authenticated": true}),
            )
            .await;
        assert_eq!(approved["ok"], true, "{approved}");
        assert_eq!(approved["result"]["state"], "active");

        // Duplicate approval on the same lease is rejected as already resolved.
        let dup = broker
            .control(
                "this-mac",
                "lease-1",
                "approve",
                &json!({"source": "lockscreen", "authenticated": true}),
            )
            .await;
        assert_eq!(dup["ok"], false);
        assert!(
            text(&dup, "error").contains("already resolved"),
            "{dup}"
        );

        // Normal session supervision (pause/resume/stop) on the active lease still works.
        let paused = broker
            .control("this-mac", "lease-1", "pause", &json!({}))
            .await;
        assert_eq!(paused["ok"], true, "{paused}");
        assert_eq!(paused["result"]["state"], "paused");
        let resumed = broker
            .control("this-mac", "lease-1", "resume", &json!({}))
            .await;
        assert_eq!(resumed["ok"], true, "{resumed}");
        assert_eq!(resumed["result"]["state"], "active");

        // Valid authenticated denial removes a pending lease and rejects replay.
        let (_dir2, broker2) = test_broker_with_pending_lease("this-mac", "lease-2").await?;
        let denied = broker2
            .control(
                "this-mac",
                "lease-2",
                "deny",
                &json!({"source": "lockscreen", "authenticated": true}),
            )
            .await;
        assert_eq!(denied["ok"], true, "{denied}");
        assert!(broker2.status("this-mac").await.is_null());

        let replay = broker2
            .control(
                "this-mac",
                "lease-2",
                "approve",
                &json!({"source": "lockscreen", "authenticated": true}),
            )
            .await;
        assert_eq!(replay["ok"], false);
        assert!(
            text(&replay, "error").contains("already resolved"),
            "{replay}"
        );
        Ok(())
    }

    #[tokio::test]
    async fn pending_only_deny_never_stops_active_lease_and_enforces_host_deadline() -> Result<()> {
        let (_dir, broker) = test_broker_with_pending_lease("this-mac", "lease-active").await?;
        let nonce = broker.status("this-mac").await["requestNonce"]
            .as_str()
            .unwrap()
            .to_owned();

        // "stop" is rejected on a pending lease (must use "deny").
        let (stop_pending_status, stop_pending_body) = broker
            .control_status("this-mac", "lease-active", "stop", &json!({}))
            .await;
        assert_eq!(stop_pending_status, StatusCode::CONFLICT);
        assert_eq!(stop_pending_body["ok"], false);
        assert_eq!(broker.status("this-mac").await["state"], "pending");

        // Notification source without authenticated: true fails with 401.
        let (unauth_status, _) = broker
            .control_status(
                "this-mac",
                "",
                "approve",
                &json!({"source": "notification", "requestId": "lease-active", "requestNonce": nonce}),
            )
            .await;
        assert_eq!(unauth_status, StatusCode::UNAUTHORIZED);

        // Wrong requestNonce fails with 409 Conflict.
        let (bad_nonce_status, _) = broker
            .control_status(
                "this-mac",
                "",
                "approve",
                &json!({"source": "notification", "authenticated": true, "requestId": "lease-active", "requestNonce": "wrong-nonce"}),
            )
            .await;
        assert_eq!(bad_nonce_status, StatusCode::CONFLICT);

        // Matching requestId + requestNonce + authenticated approves cleanly.
        let (approve_status, approve_body) = broker
            .control_status(
                "this-mac",
                "",
                "approve",
                &json!({"source": "notification", "authenticated": true, "requestId": "lease-active", "requestNonce": nonce}),
            )
            .await;
        assert_eq!(approve_status, StatusCode::OK, "{approve_body}");
        assert_eq!(approve_body["result"]["state"], "active");

        // Pending-only "deny" against an already-active lease returns 409 Conflict and NEVER terminates it!
        let (deny_active_status, deny_active_body) = broker
            .control_status(
                "this-mac",
                "lease-active",
                "deny",
                &json!({"source": "notification", "authenticated": true}),
            )
            .await;
        assert_eq!(deny_active_status, StatusCode::CONFLICT, "{deny_active_body}");
        assert_eq!(deny_active_body["ok"], false);
        assert_eq!(broker.status("this-mac").await["state"], "active");

        // Notification "stop" against active lease is also rejected with 409 without killing active lease.
        let (notif_stop_status, _) = broker
            .control_status(
                "this-mac",
                "lease-active",
                "stop",
                &json!({"source": "notification", "authenticated": true}),
            )
            .await;
        assert_eq!(notif_stop_status, StatusCode::CONFLICT);
        assert_eq!(broker.status("this-mac").await["state"], "active");

        // Explicit in-app "stop" on active lease succeeds.
        let (stop_status, stop_body) = broker
            .control_status("this-mac", "lease-active", "stop", &json!({}))
            .await;
        assert_eq!(stop_status, StatusCode::OK, "{stop_body}");
        assert!(broker.status("this-mac").await.is_null());

        // Authoritative host deadline on pending lease rejects BOTH approve and deny even without client expiresAtMs.
        let (_dir2, broker2) = test_broker_with_pending_lease("this-mac", "lease-exp").await?;
        broker2
            .sessions
            .lock()
            .await
            .current
            .get_mut("this-mac")
            .unwrap()
            .expires_at_ms = Some(1);
        for action in ["approve", "deny"] {
            let (st, body) = broker2
                .control_status(
                    "this-mac",
                    "lease-exp",
                    action,
                    &json!({"source": "notification", "authenticated": true}),
                )
                .await;
            assert_eq!(st, StatusCode::CONFLICT, "{action}: {body}");
            assert!(
                text(&body, "error").contains("Expired"),
                "{action}: {body}"
            );
        }
        Ok(())
    }
}
