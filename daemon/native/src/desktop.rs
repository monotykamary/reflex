//! Supervise one authenticated, loopback-only desktop process per configured machine.
use super::*;
use anyhow::{bail, ensure, Context};
use axum::extract::ws::{Message, WebSocket};
use gdp_wired_macros::gdp_fun;
use std::{
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock,
    },
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::mpsc,
    time::timeout,
};
mod audio;
mod lifecycle;
use lifecycle::{Event, Lifecycle, Phase};
mod machines;
mod mic;
mod process;
mod settings;
mod transport;
mod viewer;
pub use machines::machines;
use machines::{binary, discover, normalize, quote, ssh, valid};
pub use transport::{camera, proxy};
const LOCAL: &str = "this-mac";

gdp_fun! {
 pub fn DesktopPolicy {
 inputs { running: Bool, readonly: Bool, secret: Bool, loopback: Bool }
 returns {
 proxy: bool = running && secret && loopback,
 camera: bool = running && secret && loopback && !readonly
 }
 law no_camera("read-only viewers cannot drive a camera") { readonly => !out.camera }
 law protected("every upstream requires a secret on loopback") { out.proxy => (loopback && secret) }
 law camera_access("camera requires an active protected desktop") { out.camera => out.proxy }
 law live("retired generations cannot proxy") { out.proxy => running }
 }
}
pub(super) const ALLOWED_ACTIONS: &[&str] = &[
    "brightness-down",
    "brightness-up",
    "mission-control",
    "spotlight",
    "dnd",
    "media-prev",
    "media-play",
    "media-next",
    "volume-mute",
    "volume-down",
    "volume-up",
    "lock",
    "sleep",
];

#[derive(Default)]
struct FocusTracker {
    initialized: bool,
    gen: u64,
    bundle_id: Option<String>,
    locked: bool,
}

impl FocusTracker {
    fn record(&mut self, bundle_id: Option<String>, locked: bool) -> u64 {
        let normalized_bundle = if locked { None } else { bundle_id };
        if !self.initialized
            || self.bundle_id != normalized_bundle
            || self.locked != locked
        {
            self.gen = self.gen.saturating_add(1);
            self.initialized = true;
            self.bundle_id = normalized_bundle;
            self.locked = locked;
        }
        self.gen
    }

    fn current(&self) -> u64 {
        self.gen
    }
}

#[derive(Default)]
pub struct Manager {
    checks: Mutex<HashMap<String, machines::Setup>>,
    entries: Mutex<HashMap<String, Arc<Mutex<Entry>>>>,
    settings: Mutex<Option<Value>>,
    cams: Mutex<transport::Cameras>,
    focus: std::sync::Mutex<HashMap<String, FocusTracker>>,
}
#[derive(Default)]
struct Entry {
    proc: Option<Child>,
    up: Option<Arc<Upstream>>,
    life: Arc<Lifecycle>,
    error: String,
    code: String,
    readonly: bool,
}
struct Upstream {
    port: u16,
    relay: bool,
    readonly: bool,
    viewer_resize: Value,
    machine: Value,
    life: Arc<Lifecycle>,
    diagnostics: Arc<Mutex<Value>>,
    display_modes: viewer::ModeList,
    audio: Option<audio::Audio>,
    mic: Mutex<Value>,
    mic_owner: AtomicU64,
    camera_owner: AtomicU64,
}
impl Upstream {
    fn url(&self, sub: &str) -> String {
        format!(
            "http://127.0.0.1:{}{}{}",
            self.port,
            if self.relay { "/desktop/this-mac" } else { "" },
            sub
        )
    }
    fn stats(&self) -> String {
        format!(
            "http://127.0.0.1:{}{}",
            self.port,
            if self.relay {
                "/api/desktops/stats?machine=this-mac"
            } else {
                "/stats"
            }
        )
    }
    fn policy(&self) -> (bool, bool) {
        let (running, secret, loopback) = self.life.access();
        let p = DesktopPolicy::run(&DesktopPolicyInput {
            running,
            readonly: self.readonly,
            loopback,
            secret,
        });
        (p.proxy, p.camera)
    }
}
impl Entry {
    fn stop(&mut self) {
        self.life.event(Event::Stop);
        self.detach();
    }
    fn detach(&mut self) {
        // Retire before releasing the child so a late viewer cannot subscribe
        // to another launch or decrement its viewer count.
        if let Some(up) = self.up.take() {
            self.life = Arc::new(self.life.retire());
            if let Some(audio) = &up.audio {
                audio.stop();
            }
            up.camera_owner.store(0, Ordering::Relaxed);
            up.mic_owner.store(0, Ordering::Relaxed);
        }
        self.proc.take();
    }
    fn poll(&mut self) {
        // Launch holds the entry lock through its health check. Finding a
        // starting generation here means the request was cancelled.
        if self.life.phase() == Phase::Starting
            || self
                .proc
                .as_mut()
                .is_some_and(|p| !matches!(p.try_wait(), Ok(None)))
        {
            self.failed("Desktop process exited".into());
        } else if self.up.is_some() && self.life.poll() != Phase::Running {
            self.detach()
        }
    }
    fn failed(&mut self, msg: String) {
        let phase = self.life.event(Event::Exit);
        self.detach();
        self.code = if phase == Phase::Backoff {
            "backoff"
        } else if msg.contains("not installed") {
            "not_installed"
        } else if msg.contains("Screen Recording") {
            "screen_recording_denied"
        } else if msg.contains("SSH") {
            "ssh_failed"
        } else {
            "start_failed"
        }
        .into();
        self.error = msg;
    }
}
// This task owns neither the process nor the slot. Never retire a replacement
// stream on the same machine, even if the old websocket is still draining.
fn watch_temporary_viewer(slot: &Arc<Mutex<Entry>>, up: &Arc<Upstream>) {
    let (slot, up) = (Arc::downgrade(slot), Arc::downgrade(up));
    tokio::spawn(async move {
        let started = std::time::Instant::now();
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let (Some(slot), Some(up)) = (slot.upgrade(), up.upgrade()) else {
                return;
            };
            let mut entry = slot.lock().await;
            if !entry
                .up
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &up))
            {
                return;
            }
            if up.diagnostics.lock().await["temporaryViewer"] == true
                && up
                    .life
                    .expire_temporary_viewer(started, std::time::Instant::now())
            {
                entry.detach();
                return;
            }
        }
    });
}
pub fn monitor(app: Shared) {
    let weak = Arc::downgrade(&app);
    tokio::spawn(async move {
        loop {
            let Some(app) = weak.upgrade() else { return };
            discover(&app).await;
            for slot in app.desktop.slots().await.values() {
                if let Ok(mut e) = slot.try_lock() {
                    e.poll()
                }
            }
            drop(app);
            tokio::time::sleep(Duration::from_secs(20)).await;
        }
    });
}
static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(3))
        .build()
        .unwrap()
});
impl Manager {
    async fn slots(&self) -> HashMap<String, Arc<Mutex<Entry>>> {
        self.entries.lock().await.clone()
    }
    async fn stop(&self, id: &str) -> bool {
        let slot = self.entries.lock().await.get(id).cloned();
        if let Some(slot) = slot {
            let mut e = slot.lock().await;
            let running = e.up.is_some();
            e.stop();
            *e = Entry::default();
            return running;
        }
        false
    }
    async fn running(&self, id: &str) -> Option<Arc<Upstream>> {
        let slot = self.entries.lock().await.get(id).cloned()?;
        let mut e = slot.lock().await;
        e.poll();
        e.up.clone()
    }
    async fn start(
        &self,
        app: &Shared,
        id: &str,
        mode: Option<bool>,
        viewer_resize: Option<&Value>,
        reset: bool,
    ) -> Result<Arc<Upstream>> {
        ensure!(valid(id), "Invalid machine");
        let mut list = machines();
        if id != LOCAL && !list.iter().any(|m| m["id"] == id && m["online"] == true) {
            list = discover(app).await
        }
        let m = list
            .iter()
            .find(|m| m["id"] == id)
            .context("Unknown machine")?;
        ensure!(m["online"] == true, "SSH machine offline");
        let slot = self
            .entries
            .lock()
            .await
            .entry(id.into())
            .or_default()
            .clone();
        let mut e = slot.lock().await;
        e.poll();
        // Asset and WebSocket requests inherit the launch options. An explicit start
        // can replace an idle stream after a policy change without evicting a viewer.
        if mode.is_none() && viewer_resize.is_none() {
            if let Some(up) = &e.up {
                up.life.event(Event::Touch);
                return Ok(up.clone());
            }
        }
        let base = self.settings(app, None).await?;
        let settings = settings::for_viewer(&base["settings"], viewer_resize);
        if let Some(up) = &e.up {
            let changed = !up.readonly
                && m["os"] == "macos"
                && up.viewer_resize != settings::viewer_resize(&settings);
            if mode.unwrap_or(up.readonly) == up.readonly && !changed {
                up.life.event(Event::Touch);
                return Ok(up.clone());
            }
            ensure!(
                !changed || up.life.viewers() == 0,
                "Display in use. Disconnect other viewers before changing resolution."
            );
            e.stop()
        }
        if reset {
            e.life.event(Event::Reset);
        }
        ensure!(e.life.phase() == Phase::Stopped, "Desktop is in backoff");
        if let Some(ro) = mode {
            e.readonly = ro
        }
        if e.readonly {
            app.broker.read_only(id).await
        } else {
            app.broker.writable(id).await
        }
        match process::launch(&app.cfg, m, e.readonly, &settings, e.life.clone()).await {
            Ok((proc, up)) => {
                e.life.event(Event::Healthy);
                e.proc = Some(proc);
                e.up = Some(up.clone());
                if !up.relay
                    && !up.readonly
                    && m["os"] == "macos"
                    && settings["enableResize"] == true
                {
                    watch_temporary_viewer(&slot, &up);
                }
                e.error.clear();
                e.code.clear();
                Ok(up)
            }
            Err(err) => {
                e.failed(err.to_string());
                Err(err)
            }
        }
    }
    async fn list(&self, app: &Shared) -> Value {
        let mut list = discover(app).await;
        let slots = self.slots().await;

        for m in &mut list {
            let id = text(m, "id").to_owned();
            let cua = app.broker.status(&id).await;
            let mut phase = "stopped";
            let mut viewers = 0;
            let mut ro = false;
            let mut error = String::new();
            let mut code = String::new();
            let setup = machines::setup(app, m).await;
            if !setup.name.is_empty() {
                m["name"] = json!(setup.name)
            }
            let mut relay = if m["online"] == true {
                setup.relay
            } else {
                None
            };
            let mut diag = Value::Null;
            if let Some(slot) = slots.get(&id) {
                if let Ok(mut e) = slot.try_lock() {
                    e.poll();
                    ro = e.readonly;
                    error = e.error.clone();
                    code = e.code.clone();
                    if let Some(up) = &e.up {
                        phase = "running";
                        viewers = up.life.viewers();
                        diag = up.diagnostics.lock().await.clone();
                        if id != LOCAL {
                            relay = Some(up.relay)
                        }
                    } else if e.life.phase() == Phase::Backoff {
                        phase = "backoff"
                    }
                } else {
                    phase = "starting"
                }
            }
            m.as_object_mut().unwrap().remove("target");
            let status = json!({"phase":phase,"viewers":viewers,"readOnly":ro,"relayAvailable":relay,"voxlInstalled":if phase=="running"{Some(true)}else{setup.installed},"voxlVersion":setup.version,"errorCode":code,"error":error,"accessibilityWarning":diag["accessibilityWarning"]==true,"micDevice":text(&diag,"micDevice"),"micMissingLoopback":diag["micMissingLoopback"]==true,"url":format!("/desktop/{id}/"),"directUrl":setup.direct,"cua":cua});
            m.as_object_mut()
                .unwrap()
                .extend(status.as_object().unwrap().clone());
        }
        json!({"ok":true,"desktops":list})
    }
    async fn desktop_apps(&self, app: &Shared, id: &str, b: &Value) -> Result<Value> {
        ensure!(
            b["_method"] == "POST" && !text(b, "machine").is_empty(),
            "Missing desktop"
        );
        let up = self.running(id).await.context("Desktop stopped")?;
        ensure!(up.policy().0 && !up.readonly, "Desktop control unavailable");
        ensure!(up.machine["os"] == "macos", "Requires macOS");
        let mut script = format!(
            "/usr/bin/osascript -l JavaScript -e {}",
            quote(include_str!("desktop/apps.js"))
        );
        if let Some(value) = b.get("bundle") {
            let bundle = value.as_str().context("Missing bundle ID")?;
            ensure!(
                !bundle.is_empty()
                    && bundle.len() <= 255
                    && !bundle.starts_with('-')
                    && bundle
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
                "Invalid bundle ID"
            );
            script.push(' ');
            script.push_str(&quote(bundle));
        }
        let mut cmd = if id == LOCAL {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", &script]);
            cmd
        } else {
            ssh(&app.cfg, &up.machine, None, Some(&script))?
        };
        let out = timeout(Duration::from_secs(6), cmd.kill_on_drop(true).output()).await??;
        ensure!(out.status.success(), "Mac application unavailable");
        Ok(serde_json::from_slice(&out.stdout)?)
    }

    fn is_allowed_action(action: &str) -> bool {
        ALLOWED_ACTIONS.contains(&action)
    }

    fn record_focus(&self, id: &str, bundle_id: Option<String>, locked: bool) -> u64 {
        let mut map = self.focus.lock().unwrap();
        map.entry(id.to_owned())
            .or_default()
            .record(bundle_id, locked)
    }

    fn current_focus_gen(&self, id: &str) -> u64 {
        let map = self.focus.lock().unwrap();
        map.get(id).map_or(0, FocusTracker::current)
    }

    fn check_focus_gen(&self, id: &str, expected: u64) -> Result<(), u64> {
        if expected == 0 {
            return Ok(());
        }
        let current = self.current_focus_gen(id);
        if current != expected {
            return Err(current);
        }
        Ok(())
    }

    async fn context_for(&self, app: &Shared, id: &str, up: &Upstream) -> Result<Value> {
        ensure!(up.policy().0, "Desktop control unavailable");
        if up.machine["os"] != "macos" {
            return Ok(json!({
                "ok": true,
                "bundleId": Value::Null,
                "appName": Value::Null,
                "locked": false,
                "focusGen": 0,
                "supported": false
            }));
        }
        if up.relay {
            let resp = CLIENT
                .post(format!("http://127.0.0.1:{}/api/desktops/context", up.port))
                .bearer_auth(up.life.credential().context("Desktop stopped")?)
                .json(&json!({"machine": LOCAL}))
                .timeout(Duration::from_secs(5))
                .send()
                .await?
                .error_for_status()?
                .json::<Value>()
                .await?;
            return Ok(resp);
        }
        let script = format!(
            "/usr/bin/osascript -l JavaScript -e {}",
            quote(include_str!("desktop/context.js"))
        );
        let mut cmd = if id == LOCAL {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", &script]);
            cmd
        } else {
            ssh(&app.cfg, &up.machine, None, Some(&script))?
        };
        let out = timeout(Duration::from_secs(5), cmd.kill_on_drop(true).output()).await??;
        ensure!(out.status.success(), "Mac context unavailable");
        let parsed: Value = serde_json::from_slice(&out.stdout)?;
        let locked = parsed["locked"] == true;
        let bundle_id = if locked {
            None
        } else {
            parsed["bundleId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        };
        let app_name = if locked {
            None
        } else {
            parsed["appName"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        };
        let focus_gen = self.record_focus(id, bundle_id.clone(), locked);
        Ok(json!({
            "ok": true,
            "bundleId": bundle_id,
            "appName": app_name,
            "locked": locked,
            "focusGen": focus_gen,
            "supported": true
        }))
    }

    async fn action_for(
        &self,
        app: &Shared,
        id: &str,
        up: &Upstream,
        b: &Value,
    ) -> (StatusCode, Value) {
        if !up.policy().0 || up.readonly {
            return (
                StatusCode::FORBIDDEN,
                json!({"ok": false, "error": "Desktop is read-only"}),
            );
        }
        if up.machine["os"] != "macos" {
            return (
                StatusCode::BAD_REQUEST,
                json!({"ok": false, "error": "Requires macOS"}),
            );
        }
        let action = text(b, "action");
        if !Self::is_allowed_action(action) {
            return (
                StatusCode::BAD_REQUEST,
                json!({"ok": false, "error": "Unknown desktop action"}),
            );
        }
        let expected = b
            .get("expectedFocusGen")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if up.relay {
            let Some(cred) = up.life.credential() else {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    json!({"ok": false, "error": "Desktop stopped"}),
                );
            };
            let mut payload = json!({"machine": LOCAL, "action": action});
            if expected != 0 {
                payload["expectedFocusGen"] = json!(expected);
            }
            match CLIENT
                .post(format!("http://127.0.0.1:{}/api/desktops/action", up.port))
                .bearer_auth(cred)
                .json(&payload)
                .timeout(Duration::from_secs(7))
                .send()
                .await
            {
                Ok(resp) => {
                    let status = resp.status();
                    let body = resp
                        .json::<Value>()
                        .await
                        .unwrap_or_else(|_| json!({"ok": false, "error": "Invalid relay response"}));
                    return (status, body);
                }
                Err(e) => {
                    return (
                        StatusCode::SERVICE_UNAVAILABLE,
                        json!({"ok": false, "error": e.to_string()}),
                    );
                }
            }
        }
        if expected != 0 {
            if let Err(current) = self.check_focus_gen(id, expected) {
                return (
                    StatusCode::OK,
                    json!({"ok": false, "stale": true, "focusGen": current}),
                );
            }
            if let Ok(ctx) = self.context_for(app, id, up).await {
                let live = ctx["focusGen"].as_u64().unwrap_or_else(|| self.current_focus_gen(id));
                if live != expected {
                    return (
                        StatusCode::OK,
                        json!({"ok": false, "stale": true, "focusGen": live}),
                    );
                }
            }
        }
        let script = format!(
            "/usr/bin/osascript -l JavaScript -e {} {}",
            quote(include_str!("desktop/action.js")),
            quote(action)
        );
        let cmd = if id == LOCAL {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", &script]);
            Ok(cmd)
        } else {
            ssh(&app.cfg, &up.machine, None, Some(&script))
        };
        let mut cmd = match cmd {
            Ok(c) => c,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({"ok": false, "error": e.to_string()}),
                );
            }
        };
        let out = match timeout(Duration::from_secs(6), cmd.kill_on_drop(true).output()).await {
            Ok(Ok(o)) => o,
            Ok(Err(e)) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({"ok": false, "error": e.to_string()}),
                );
            }
            Err(_) => {
                return (
                    StatusCode::GATEWAY_TIMEOUT,
                    json!({"ok": false, "error": "Desktop action timed out"}),
                );
            }
        };
        if !out.status.success() {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({"ok": false, "action": action, "error": "Mac action failed"}),
            );
        }
        let parsed: Value = serde_json::from_slice(&out.stdout)
            .unwrap_or_else(|_| json!({"ok": false, "error": "Invalid action output"}));
        if parsed["ok"] == true {
            (
                StatusCode::OK,
                json!({"ok": true, "action": action, "focusGen": self.current_focus_gen(id)}),
            )
        } else {
            let msg = parsed["error"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("Action failed");
            (
                StatusCode::OK,
                json!({"ok": false, "action": action, "error": msg}),
            )
        }
    }

    pub async fn control_api(&self, app: &Shared, path: &str, b: &Value) -> Response {
        let id = normalize(text(b, "machine"));
        if !valid(id) {
            return error(StatusCode::BAD_REQUEST, "Invalid desktop machine");
        }
        let Some(up) = self.running(id).await else {
            return error(StatusCode::SERVICE_UNAVAILABLE, "Desktop stopped");
        };
        match path {
            "/api/desktops/context" => {
                if !up.policy().0 {
                    return error(StatusCode::FORBIDDEN, "Desktop control unavailable");
                }
                match self.context_for(app, id, &up).await {
                    Ok(v) => Json(v).into_response(),
                    Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
                }
            }
            "/api/desktops/action" => {
                let (status, value) = self.action_for(app, id, &up, b).await;
                (status, Json(value)).into_response()
            }
            _ => error(StatusCode::NOT_FOUND, "Unknown desktop operation"),
        }
    }

    pub async fn api(&self, app: &Shared, path: &str, b: &Value) -> Result<Value> {
        let id = normalize(text(b, "machine"));
        ensure!(valid(id), "Invalid desktop machine");
        Ok(match path {
            "/api/desktops" => self.list(app).await,
            "/api/desktops/apps" => self.desktop_apps(app, id, b).await?,
            "/api/desktops/settings" => {
                self.settings(app, (b["_method"] == "POST").then_some(b))
                    .await?
            }
            "/api/desktops/control" => {
                app.broker
                    .control(id, text(b, "id"), text(b, "action"), b)
                    .await
            }
            "/api/desktops/start" => match self
                .start(
                    app,
                    id,
                    Some(settings::truth(&b["readOnly"]).unwrap_or(false)),
                    b.get("viewerResize"),
                    true,
                )
                .await
            {
                Ok(_) => json!({"ok":true,"machine":id,"url":format!("/desktop/{id}/")}),
                Err(err) => {
                    let slot = self.slots().await.remove(id);
                    let code = if let Some(s) = slot {
                        s.lock().await.code.clone()
                    } else {
                        "start_failed".into()
                    };
                    json!({"ok":false,"code":code,"error":err.to_string()})
                }
            },
            "/api/desktops/stop" => {
                let stopped = self.stop(id).await;
                app.broker.writable(id).await;
                json!({"ok":stopped})
            }
            "/api/desktops/stats" => {
                let Some(up) = self.running(id).await else {
                    return Ok(json!({"ok":false,"error":"not running"}));
                };
                let v: Value = CLIENT
                    .get(up.stats())
                    .bearer_auth(up.life.credential().context("Desktop stopped")?)
                    .timeout(Duration::from_secs(2))
                    .send()
                    .await?
                    .error_for_status()?
                    .json()
                    .await?;
                if up.relay {
                    v
                } else {
                    json!({"ok":true,"stats":v,"mic":up.mic.lock().await.clone()})
                }
            }
            "/api/desktops/launch" | "/api/desktops/permissions" => {
                let m = discover(app)
                    .await
                    .into_iter()
                    .find(|m| m["id"] == id)
                    .context("Unknown machine")?;
                if path.ends_with("permissions") {
                    let url = format!(
                        "x-apple.systempreferences:com.apple.preference.security?Privacy_{}",
                        if b["pane"] == "accessibility" {
                            "Accessibility"
                        } else {
                            "ScreenCapture"
                        }
                    );
                    let mut cmd = if id == LOCAL {
                        let mut cmd = Command::new("/usr/bin/open");
                        cmd.arg(url);
                        cmd
                    } else {
                        ssh(&app.cfg, &m, None, Some(&format!("open {}", quote(&url))))?
                    };
                    let ok = matches!(timeout(Duration::from_secs(12),cmd.kill_on_drop(true).status()).await,Ok(Ok(rc)) if rc.success());
                    json!({"ok":ok,"message":if ok{"Opened System Settings."}else{"Could not open System Settings."}})
                } else {
                    let (base, grant, mode, target) =
                        if let Some((base, g)) = machines::direct(&app.cfg, &m).await {
                            self.checks
                                .lock()
                                .await
                                .entry(text(&m, "target").into())
                                .or_default()
                                .direct = format!("{base}/desktop/{LOCAL}/");
                            (base, g, "direct", LOCAL)
                        } else {
                            let v = auth::grant(&app.cfg).await?;
                            (
                                text(&v, "baseUrl").to_string(),
                                text(&v, "grant").to_string(),
                                if id == LOCAL { "local" } else { "proxy" },
                                id,
                            )
                        };
                    let clean = format!("{base}/desktop/{target}/");
                    let mut url = format!("{clean}?g={grant}");
                    if mode == "direct" {
                        // The grant redirect preserves sizing parameters. Never put the
                        // full settings object or a change of access mode into a URL.
                        let config = self.settings(app, None).await?;
                        let s = &config["settings"];
                        if s["enableResize"] == true {
                            url.push_str(&format!("&rxResize={}", s["resizeScale"]));
                        } else {
                            url.push_str("&rxResize=off");
                        }
                    }
                    json!({"ok":true,"mode":mode,"machine":id,"baseUrl":base,"cleanUrl":clean,"url":url})
                }
            }
            "/api/machine/pausing" => {
                terminal::pausing(id, settings::truth(&b["paused"]) == Some(true));
                json!({"ok":true})
            }
            _ => bail!("Unknown desktop operation"),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upstream_proof() {
        let result = gdp_wired::prove_decision(&DesktopPolicy::machine(), &DesktopPolicy::laws());
        assert!(result.proven && result.checked)
    }

    #[test]
    fn focus_tracker_is_monotonic_and_clears_bundle_when_locked() {
        let manager = Manager::default();
        assert_eq!(manager.current_focus_gen("this-mac"), 0);
        assert_eq!(manager.check_focus_gen("this-mac", 0), Ok(()));
        assert_eq!(manager.check_focus_gen("this-mac", 1), Err(0));

        let g1 = manager.record_focus("this-mac", Some("com.apple.Safari".into()), false);
        assert_eq!(g1, 1);
        // Same app & unlocked stays at the same focusGen.
        assert_eq!(
            manager.record_focus("this-mac", Some("com.apple.Safari".into()), false),
            1
        );
        assert_eq!(manager.check_focus_gen("this-mac", 1), Ok(()));

        // App switch increments focusGen.
        let g2 = manager.record_focus("this-mac", Some("com.apple.Terminal".into()), false);
        assert_eq!(g2, 2);
        assert_eq!(manager.check_focus_gen("this-mac", 1), Err(2));
        assert_eq!(manager.check_focus_gen("this-mac", 2), Ok(()));

        // Locking increments focusGen and ignores any stale bundleId.
        let g3 = manager.record_focus("this-mac", Some("com.apple.Terminal".into()), true);
        assert_eq!(g3, 3);
        assert_eq!(manager.record_focus("this-mac", None, true), 3);

        // Unlocking to Terminal increments focusGen again.
        let g4 = manager.record_focus("this-mac", Some("com.apple.Terminal".into()), false);
        assert_eq!(g4, 4);
    }

    #[test]
    fn action_allowlist_accepts_only_known_actions() {
        for action in [
            "brightness-down",
            "brightness-up",
            "mission-control",
            "spotlight",
            "dnd",
            "media-prev",
            "media-play",
            "media-next",
            "volume-mute",
            "volume-down",
            "volume-up",
            "lock",
            "sleep",
        ] {
            assert!(Manager::is_allowed_action(action), "missing {action}");
        }
        for rejected in [
            "",
            "shutdown",
            "reboot",
            "volume-up; rm -rf /",
            "LOCK",
            "../lock",
        ] {
            assert!(!Manager::is_allowed_action(rejected), "unexpected {rejected}");
        }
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
            state: Mutex::new(state::Model::default()),
            snapshots: tokio::sync::watch::channel(String::new()).0,
            alert_snapshots: tokio::sync::watch::channel(String::new()).0,
            alerts,
            phones: Default::default(),
            auth: Default::default(),
            desktop: Default::default(),
        });
        (dir, app)
    }

    fn running_upstream(os: &str, readonly: bool) -> Upstream {
        let life = Arc::new(Lifecycle::default());
        assert!(life.begin("127.0.0.1:4567".parse().unwrap(), "secret"));
        assert_eq!(life.event(Event::Healthy), Phase::Running);
        Upstream {
            port: 4567,
            relay: false,
            readonly,
            viewer_resize: json!({}),
            machine: json!({"id": LOCAL, "local": true, "os": os}),
            life,
            diagnostics: Arc::new(Mutex::new(json!({}))),
            display_modes: tokio::sync::watch::channel(Vec::new()).0,
            audio: None,
            mic: Mutex::default(),
            mic_owner: AtomicU64::default(),
            camera_owner: AtomicU64::default(),
        }
    }

    #[tokio::test]
    async fn linux_context_reports_unsupported_and_rejects_actions() {
        let (_dir, app) = test_app().await;
        let up = running_upstream("linux", false);
        let ctx = app.desktop.context_for(&app, LOCAL, &up).await.unwrap();
        assert_eq!(
            ctx,
            json!({
                "ok": true,
                "bundleId": Value::Null,
                "appName": Value::Null,
                "locked": false,
                "focusGen": 0,
                "supported": false
            })
        );
        let (status, body) = app
            .desktop
            .action_for(&app, LOCAL, &up, &json!({"action": "volume-up"}))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["ok"], false);
    }

    #[tokio::test]
    async fn readonly_unknown_and_stale_actions_are_rejected_without_executing() {
        let (_dir, app) = test_app().await;
        let ro = running_upstream("macos", true);
        let (status, body) = app
            .desktop
            .action_for(&app, LOCAL, &ro, &json!({"action": "volume-up"}))
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["ok"], false);

        let rw = running_upstream("macos", false);
        let (status, body) = app
            .desktop
            .action_for(&app, LOCAL, &rw, &json!({"action": "rm-rf"}))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["ok"], false);

        // Stale expectedFocusGen returns {ok: false, stale: true, focusGen: current} without executing.
        let current = app
            .desktop
            .record_focus(LOCAL, Some("com.apple.Terminal".into()), false);
        assert_eq!(current, 1);
        let (status, body) = app
            .desktop
            .action_for(
                &app,
                LOCAL,
                &rw,
                &json!({"action": "lock", "expectedFocusGen": 99}),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, json!({"ok": false, "stale": true, "focusGen": 1}));
    }

    #[tokio::test]
    async fn stopped_desktop_control_api_returns_service_unavailable() {
        let (_dir, app) = test_app().await;
        let ctx_resp = app
            .desktop
            .control_api(&app, "/api/desktops/context", &json!({"machine": LOCAL}))
            .await;
        assert_eq!(ctx_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let act_resp = app
            .desktop
            .control_api(
                &app,
                "/api/desktops/action",
                &json!({"machine": LOCAL, "action": "volume-up"}),
            )
            .await;
        assert_eq!(act_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    }
}
