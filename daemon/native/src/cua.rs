// Driver operations enter only through the user-private socket. The desktop
// API can supervise leases, but never accepts tool arguments.
use crate::{gate::Gate, text};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use reflex_policies::{Admission, AdmissionInput};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    os::unix::fs::{FileTypeExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    process::{Child, ChildStdout, Command},
    sync::{watch, Mutex, Semaphore},
    time::{sleep, timeout},
};
use uuid::Uuid;
const MAX: u64 = 16 * 1024 * 1024;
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
    "apps computer list_apps list_windows get_window_state get_accessibility_tree get_desktop_state check_permissions get_guide get_screen_size get_cursor_position get_browser_state get_agent_cursor_state verify_state zoom click double_click right_click drag scroll move_cursor type_text set_value hotkey press_key invoke_menu launch_app bring_to_front set_window_frame browser_click browser_type browser_select browser_navigate browser_dialog browser_pointer run_steps run_script".split_whitespace().any(|x|x==tool)
}
fn read_only_call(tool: &str, args: &Value) -> bool {
    let keys=match tool{
 "apps"=>"select","computer"=>"stop window query image_only replay wait_for wait_ms",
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
                    | "screenshot_out_file"
                    | "debug_image_out"
            ) && (k != "tool" || x.as_str().is_some_and(supported))
                && safe(x, depth + 1)
        }),
        Value::Array(a) => a.iter().all(|x| safe(x, depth + 1)),
        _ => true,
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
async fn write(w: &mut (impl AsyncWrite + Unpin), v: &Value) -> Result<()> {
    w.write_all(format!("{v}\n").as_bytes()).await?;
    w.flush().await?;
    Ok(())
}
async fn read(r: &mut (impl AsyncBufRead + Unpin), id: Option<u64>) -> Result<Value> {
    loop {
        let mut line = Vec::new();
        (&mut *r).take(MAX + 1).read_until(b'\n', &mut line).await?;
        ensure!(
            !line.is_empty() && (line.len() as u64) <= MAX,
            "Driver disconnected or response too large"
        );
        let v: Value = serde_json::from_slice(&line)?;
        if id.is_none() || v["id"].as_u64() == id {
            return Ok(v);
        }
    }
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
struct Live {
    channel: BufReader<UnixStream>,
    next: u64,
}
impl Live {
    async fn connect(path: &Path, foreground: bool) -> Result<Self> {
        let mut channel = BufReader::new(UnixStream::connect(path).await?);
        write(
            channel.get_mut(),
            &json!({"method":"packed_mcp_stream","args":{"foreground":foreground}}),
        )
        .await?;
        ensure!(
            read(&mut channel, None).await?["ok"] == true,
            "Live stream unavailable"
        );
        write(channel.get_mut(),&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"reflex","version":"0.81.1"}}})).await?;
        ensure!(
            read(&mut channel, Some(1)).await?["error"].is_null(),
            "Live initialization failed"
        );
        write(
            channel.get_mut(),
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        )
        .await?;
        Ok(Self { channel, next: 2 })
    }
    async fn call(&mut self, name: &str, args: &Value) -> Result<Value> {
        let id = self.next;
        self.next += 1;
        write(self.channel.get_mut(),&json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}})).await?;
        let msg = read(&mut self.channel, Some(id)).await?;
        ensure!(
            msg["error"].is_null() && !msg["result"].is_null() && msg["result"]["isError"] != true,
            "Driver refused the call"
        );
        Ok(success(msg["result"].clone()))
    }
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
                "python3",
                "-I",
                "/Applications/Reflex.app/Contents/Resources/scripts/reflex-cua.py",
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
        let worker = scripts().join("cua-worker.py");
        let mut flags = Vec::new();
        if access.profile {
            flags.push("profile")
        }
        if access.foreground {
            flags.push("foreground")
        }
        let mut command = if local {
            let mut c = Command::new("python3");
            c.args(["-I", "-u"]).arg(worker).args(flags);
            c
        } else if let Some(id) = box_id(text(machine, "target")) {
            let source = STANDARD.encode(fs::read(worker)?);
            let line = format!(
                "python3 -I -u -c 'import base64;exec(base64.b64decode(\"{source}\"))' {}",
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
                        m.live = Some(
                            timeout(
                                Duration::from_secs(30),
                                Live::connect(&m.path, m.foreground),
                            )
                            .await??,
                        )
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
    owner: Owner,
    target: String,
    access: Access,
    state: &'static str,
    last: Instant,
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
        json!({"id":self.id,"state":self.state,"observe":self.access.observe,"existingProfile":self.access.profile,"foreground":self.access.foreground,"controller":format!("{source} · {}",self.owner.name),"tool":self.tool,"busy":self.busy})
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
    diagnostics: HashSet<String>,
}
impl Sessions {
    fn expire(&mut self) {
        self.current.retain(|machine, l| {
            if l.last.elapsed().as_secs() >= if l.state == "pending" { 120 } else { 300 } {
                self.expired.insert(machine.clone(), l.owner.clone());
                false
            } else {
                true
            }
        });
    }
}
pub struct Broker {
    gate: Arc<Gate>,
    sessions: Mutex<Sessions>,
}
impl Broker {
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
            gate,
            sessions: Mutex::default(),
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
    pub async fn control(&self, machine: &str, id: &str, action: &str) -> Value {
        let mut st = self.sessions.lock().await;
        st.expire();
        let read_only = st.read_only.contains(machine);
        let Some(l) = st.current.get_mut(machine).filter(|l| l.id == id) else {
            return fail("Expired desktop request");
        };
        let owner = l.owner.clone();
        match (action, l.state) {
            ("stop", _) => {
                st.stopped.insert(machine.into(), owner.clone());
                st.current.remove(machine);
            }
            ("pause", "active") => l.pause(),
            ("approve", "pending") | ("resume", "paused") => {
                if (read_only && !l.access.observe) || !self.gate.desktop_allowed(&owner.pane).await
                {
                    return fail("Permission Guard or a read-only desktop blocks control");
                }
                l.state = "active";
                l.stop = watch::channel(false).0;
                l.last = Instant::now();
                l.marker(false)
            }
            _ => return fail("Desktop state changed"),
        }
        self.gate
            .audit_desktop(
                &owner.pane,
                machine,
                action,
                if matches!(action, "stop" | "pause") {
                    "defer"
                } else {
                    "approve"
                },
            )
            .await;
        success(
            st.current
                .get(machine)
                .map(Lease::status)
                .unwrap_or_default(),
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
                || (op == "call" && supported(tool) && args.is_object() && safe(&args, 0)),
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
        if !st.current.contains_key(machine) {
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
            let l = Lease {
                id: Uuid::new_v4().to_string(),
                owner: identity.clone(),
                target: text(target, "target").into(),
                access,
                state: if trusted { "active" } else { "pending" },
                last: Instant::now(),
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
        });
        ensure!(
            allowed.allow,
            "Desktop control unavailable, busy, or observation-only"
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
    #[tokio::test]
    async fn packed_stream_matches_response_ids() -> Result<()> {
        let dir = tempfile::tempdir_in("/tmp")?;
        let path = dir.path().join("driver.sock");
        let server = UnixListener::bind(&path)?;
        let peer = tokio::spawn(async move {
            let mut io = BufReader::new(server.accept().await?.0);
            assert_eq!(read(&mut io, None).await?["method"], "packed_mcp_stream");
            write(io.get_mut(), &success("ready")).await?;
            assert_eq!(read(&mut io, None).await?["method"], "initialize");
            write(io.get_mut(), &json!({"id":1,"result":{}})).await?;
            assert_eq!(
                read(&mut io, None).await?["method"],
                "notifications/initialized"
            );
            let request = read(&mut io, None).await?;
            assert_eq!(request["params"]["name"], "list_windows");
            write(io.get_mut(), &json!({"method":"progress"})).await?;
            write(io.get_mut(), &json!({"id":1,"result":"old"})).await?;
            write(
                io.get_mut(),
                &json!({"id":request["id"],"result":"current"}),
            )
            .await
        });
        timeout(Duration::from_secs(5), async {
            let mut client = Live::connect(&path, false).await?;
            assert_eq!(
                client.call("list_windows", &json!({})).await?["result"],
                "current"
            );
            peer.await?
        })
        .await?
    }
}
