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
    locked: Option<bool>,
}

impl FocusTracker {
    fn record(&mut self, bundle_id: Option<String>, locked: Option<bool>) -> u64 {
        let normalized_bundle = if locked == Some(false) {
            bundle_id
        } else {
            None
        };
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
        self.start_with_upgrade(app, id, mode, viewer_resize, reset, false)
            .await
    }
    async fn start_with_upgrade(
        &self,
        app: &Shared,
        id: &str,
        mode: Option<bool>,
        viewer_resize: Option<&Value>,
        reset: bool,
        allow_upgrade: bool,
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
            let requested_ro = mode.unwrap_or(up.readonly);
            // Never silently stop and restart an already-running read-only desktop
            // into writable mode unless the caller explicitly requests an upgrade.
            if up.readonly && !requested_ro && !allow_upgrade {
                up.life.event(Event::Touch);
                return Ok(up.clone());
            }
            let changed = !up.readonly
                && m["os"] == "macos"
                && up.viewer_resize != settings::viewer_resize(&settings);
            if requested_ro == up.readonly && !changed {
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
        e.readonly = mode.unwrap_or(false);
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

    #[cfg(test)]
    fn record_focus(&self, id: &str, bundle_id: Option<String>, locked: bool) -> u64 {
        self.record_focus_state(id, bundle_id, Some(locked))
    }

    fn record_focus_state(
        &self,
        id: &str,
        bundle_id: Option<String>,
        locked: Option<bool>,
    ) -> u64 {
        let mut map = self.focus.lock().unwrap();
        map.entry(id.to_owned())
            .or_default()
            .record(bundle_id, locked)
    }

    fn current_focus_gen(&self, id: &str) -> u64 {
        let map = self.focus.lock().unwrap();
        map.get(id).map_or(0, FocusTracker::current)
    }

    #[cfg(test)]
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

    fn parse_context_output(&self, id: &str, parsed: &Value) -> Result<Value> {
        ensure!(
            parsed.is_object() && parsed["ok"] == true,
            "Invalid Mac context output"
        );
        let lock_unknown = parsed["lockUnknown"] == true || !parsed["locked"].is_boolean();
        let locked = if lock_unknown {
            None
        } else {
            parsed["locked"].as_bool()
        };
        let bundle_id = if locked == Some(false) {
            parsed["bundleId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        } else {
            None
        };
        let app_name = if locked == Some(false) {
            parsed["appName"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        } else {
            None
        };
        let focus_gen = self.record_focus_state(id, bundle_id.clone(), locked);
        Ok(json!({
            "ok": true,
            "bundleId": bundle_id,
            "appName": app_name,
            "locked": locked,
            "lockUnknown": lock_unknown,
            "focusGen": focus_gen,
            "supported": true
        }))
    }

    fn parse_action_output(&self, id: &str, action: &str, stdout: &[u8]) -> (StatusCode, Value) {
        let Ok(parsed) = serde_json::from_slice::<Value>(stdout) else {
            return (
                StatusCode::BAD_GATEWAY,
                json!({"ok": false, "action": action, "error": "Invalid action output"}),
            );
        };
        if !parsed.is_object() {
            return (
                StatusCode::BAD_GATEWAY,
                json!({"ok": false, "action": action, "error": "Invalid action output"}),
            );
        }
        let Some(ok) = parsed.get("ok").and_then(Value::as_bool) else {
            return (
                StatusCode::BAD_GATEWAY,
                json!({"ok": false, "action": action, "error": "Invalid action output"}),
            );
        };
        let reported_action = parsed["action"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(action);
        if ok {
            let mut resp = json!({
                "ok": true,
                "action": reported_action,
                "focusGen": self.current_focus_gen(id),
            });
            if let Some(requested) = parsed.get("requested").and_then(Value::as_bool) {
                resp["requested"] = json!(requested);
            }
            if let Some(verified) = parsed.get("verified").and_then(Value::as_bool) {
                resp["verified"] = json!(verified);
            }
            (StatusCode::OK, resp)
        } else {
            let msg = parsed["error"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("Action failed");
            (
                StatusCode::OK,
                json!({"ok": false, "action": reported_action, "error": msg}),
            )
        }
    }

    fn validate_cached_focus(
        &self,
        id: &str,
        expected_gen: Option<u64>,
        expected_bundle: Option<&str>,
    ) -> Result<(), (StatusCode, Value)> {
        let map = self.focus.lock().unwrap();
        let current = map.get(id).map_or(0, FocusTracker::current);
        if let Some(tracker) = map.get(id) {
            if tracker.initialized {
                if tracker.locked == Some(true) {
                    return Err((
                        StatusCode::LOCKED,
                        json!({
                            "ok": false,
                            "locked": true,
                            "stale": true,
                            "focusGen": current,
                            "error": "Desktop is locked"
                        }),
                    ));
                }
                if tracker.locked.is_none() {
                    return Err((
                        StatusCode::LOCKED,
                        json!({
                            "ok": false,
                            "lockUnknown": true,
                            "stale": true,
                            "focusGen": current,
                            "error": "Desktop lock state unknown"
                        }),
                    ));
                }
            }
        }
        if let Some(exp) = expected_gen {
            if current != exp {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "ok": false,
                        "stale": true,
                        "focusGen": current,
                        "error": "Desktop focus generation mismatch"
                    }),
                ));
            }
        }
        if let Some(exp_bundle) = expected_bundle {
            if let Some(tracker) = map.get(id).filter(|t| t.initialized) {
                if tracker.bundle_id.as_deref() != Some(exp_bundle) {
                    return Err((
                        StatusCode::CONFLICT,
                        json!({
                            "ok": false,
                            "stale": true,
                            "focusGen": current,
                            "bundleId": tracker.bundle_id,
                            "error": "Frontmost application changed"
                        }),
                    ));
                }
            }
        }
        Ok(())
    }

    fn validate_live_focus(
        &self,
        id: &str,
        expected_gen: Option<u64>,
        expected_bundle: Option<&str>,
        fresh_ctx: Result<Value>,
    ) -> Result<(), (StatusCode, Value)> {
        let ctx = match fresh_ctx {
            Ok(v) if v.is_object() && v["ok"] == true => v,
            Ok(_) => {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "ok": false,
                        "stale": true,
                        "error": "Unable to verify desktop focus"
                    }),
                ));
            }
            Err(e) => {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "ok": false,
                        "stale": true,
                        "error": format!("Unable to verify desktop focus: {e}")
                    }),
                ));
            }
        };
        let live_gen = ctx["focusGen"]
            .as_u64()
            .unwrap_or_else(|| self.current_focus_gen(id));
        if ctx["locked"] == true {
            return Err((
                StatusCode::LOCKED,
                json!({
                    "ok": false,
                    "locked": true,
                    "stale": true,
                    "focusGen": live_gen,
                    "error": "Desktop is locked"
                }),
            ));
        }
        if ctx["lockUnknown"] == true || !ctx["locked"].is_boolean() {
            return Err((
                StatusCode::LOCKED,
                json!({
                    "ok": false,
                    "lockUnknown": true,
                    "stale": true,
                    "focusGen": live_gen,
                    "error": "Desktop lock state unknown"
                }),
            ));
        }
        if let Some(exp) = expected_gen {
            if live_gen != exp {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "ok": false,
                        "stale": true,
                        "focusGen": live_gen,
                        "bundleId": ctx["bundleId"],
                        "error": "Desktop focus generation mismatch"
                    }),
                ));
            }
        }
        if let Some(exp_bundle) = expected_bundle {
            let live_bundle = ctx["bundleId"].as_str().filter(|s| !s.is_empty());
            if live_bundle != Some(exp_bundle) {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "ok": false,
                        "stale": true,
                        "focusGen": live_gen,
                        "bundleId": ctx["bundleId"],
                        "error": "Frontmost application changed"
                    }),
                ));
            }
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
                "lockUnknown": false,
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
        self.parse_context_output(id, &parsed)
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
        let expected_gen = b
            .get("expectedFocusGen")
            .or_else(|| b.get("expectedGeneration"))
            .or_else(|| b.get("expected_generation"))
            .and_then(Value::as_u64)
            .filter(|&g| g != 0);
        let expected_bundle = b
            .get("expectedBundleId")
            .or_else(|| b.get("expected_bundle_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if up.relay {
            let Some(cred) = up.life.credential() else {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    json!({"ok": false, "error": "Desktop stopped"}),
                );
            };
            let mut payload = json!({"machine": LOCAL, "action": action});
            if let Some(expected) = expected_gen {
                payload["expectedFocusGen"] = json!(expected);
            }
            if let Some(bundle) = expected_bundle {
                payload["expectedBundleId"] = json!(bundle);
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
        if expected_gen.is_some() || expected_bundle.is_some() {
            if let Err(err_resp) = self.validate_cached_focus(id, expected_gen, expected_bundle) {
                return err_resp;
            }
            let fresh = self.context_for(app, id, up).await;
            if let Err(err_resp) =
                self.validate_live_focus(id, expected_gen, expected_bundle, fresh)
            {
                return err_resp;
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
        self.parse_action_output(id, action, &out.stdout)
    }

    pub async fn control_api(&self, app: &Shared, path: &str, b: &Value) -> Response {
        let id = normalize(text(b, "machine"));
        if !valid(id) {
            return error(StatusCode::BAD_REQUEST, "Invalid desktop machine");
        }
        if path == "/api/desktops/control" {
            let (status, value) = app
                .broker
                .control_status(id, text(b, "id"), text(b, "action"), b)
                .await;
            return (status, Json(value)).into_response();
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

    pub(crate) async fn mic_passthrough_active(&self) -> bool {
        let entries: Vec<Arc<Mutex<Entry>>> = {
            self.entries.lock().await.values().cloned().collect()
        };
        for entry in entries {
            let g = entry.lock().await;
            if let Some(ref up) = g.up {
                if up.mic_owner.load(Ordering::Relaxed) != 0 {
                    return true;
                }
            }
        }
        false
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
            "/api/desktops/start" => {
                let mode = settings::truth(&b["readOnly"]);
                let allow_upgrade = settings::truth(&b["upgrade"])
                    .or_else(|| settings::truth(&b["allowUpgrade"]))
                    .unwrap_or(false);
                match self
                    .start_with_upgrade(app, id, mode, b.get("viewerResize"), true, allow_upgrade)
                    .await
                {
                    Ok(up) => json!({"ok":true,"machine":id,"readOnly":up.readonly,"url":format!("/desktop/{id}/")}),
                    Err(err) => {
                        let slot = self.slots().await.remove(id);
                        let code = if let Some(s) = slot {
                            s.lock().await.code.clone()
                        } else {
                            "start_failed".into()
                        };
                        json!({"ok":false,"code":code,"error":err.to_string()})
                    }
                }
            }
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
                    let running_ro = self.running(id).await.is_some_and(|u| u.readonly);
                    let clean = format!("{base}/desktop/{target}/");
                    let mut url = format!("{clean}?g={grant}");
                    if mode == "direct" && !running_ro {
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
                    json!({"ok":true,"mode":mode,"machine":id,"readOnly":running_ro,"baseUrl":base,"cleanUrl":clean,"url":url})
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
        let voice = cua::VoiceManager::new(cfg.data.clone());
        let app = Arc::new(App {
            cfg,
            relay: None,
            broker,
            voice,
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
                "lockUnknown": false,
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

        // Stale expectedFocusGen returns 409 Conflict without executing osascript.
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
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["ok"], false);
        assert_eq!(body["stale"], true);
        assert_eq!(body["focusGen"], 1);

        // Mismatched expectedBundleId returns 409 Conflict without executing osascript.
        let (status, body) = app
            .desktop
            .action_for(
                &app,
                LOCAL,
                &rw,
                &json!({"action": "volume-up", "expectedBundleId": "com.apple.Safari"}),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["ok"], false);
        assert_eq!(body["stale"], true);

        // Locked host returns 423 Locked without executing osascript.
        let locked_gen = app.desktop.record_focus(LOCAL, None, true);
        let (status, body) = app
            .desktop
            .action_for(
                &app,
                LOCAL,
                &rw,
                &json!({"action": "volume-up", "expectedGeneration": locked_gen}),
            )
            .await;
        assert_eq!(status, StatusCode::LOCKED);
        assert_eq!(body["ok"], false);
        assert_eq!(body["locked"], true);
    }

    #[test]
    fn live_focus_validation_rejects_errors_locked_unknown_and_mismatches() {
        let manager = Manager::default();
        let g = manager.record_focus(LOCAL, Some("com.apple.Terminal".into()), false);
        assert_eq!(g, 1);

        // Context read failure fails closed with 409 Conflict (never proceeds).
        let (status, body) = manager
            .validate_live_focus(
                LOCAL,
                Some(1),
                Some("com.apple.Terminal"),
                Err(anyhow::anyhow!("context read failed")),
            )
            .unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["ok"], false);

        // Locked host fails closed with 423 Locked.
        let (status, body) = manager
            .validate_live_focus(
                LOCAL,
                Some(1),
                None,
                Ok(json!({"ok": true, "locked": true, "lockUnknown": false, "focusGen": 1, "bundleId": null})),
            )
            .unwrap_err();
        assert_eq!(status, StatusCode::LOCKED);
        assert_eq!(body["locked"], true);

        // Unknown lock state fails closed with 423 Locked.
        let (status, body) = manager
            .validate_live_focus(
                LOCAL,
                Some(1),
                None,
                Ok(json!({"ok": true, "locked": null, "lockUnknown": true, "focusGen": 1, "bundleId": null})),
            )
            .unwrap_err();
        assert_eq!(status, StatusCode::LOCKED);
        assert_eq!(body["lockUnknown"], true);

        // Bundle mismatch fails with 409 Conflict.
        let (status, body) = manager
            .validate_live_focus(
                LOCAL,
                Some(1),
                Some("com.apple.Safari"),
                Ok(json!({"ok": true, "locked": false, "lockUnknown": false, "focusGen": 1, "bundleId": "com.apple.Terminal"})),
            )
            .unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["stale"], true);

        // Generation mismatch fails with 409 Conflict.
        let (status, body) = manager
            .validate_live_focus(
                LOCAL,
                Some(1),
                Some("com.apple.Terminal"),
                Ok(json!({"ok": true, "locked": false, "lockUnknown": false, "focusGen": 2, "bundleId": "com.apple.Terminal"})),
            )
            .unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["focusGen"], 2);

        // Exact match succeeds.
        assert!(manager
            .validate_live_focus(
                LOCAL,
                Some(1),
                Some("com.apple.Terminal"),
                Ok(json!({"ok": true, "locked": false, "lockUnknown": false, "focusGen": 1, "bundleId": "com.apple.Terminal"})),
            )
            .is_ok());
    }

    #[test]
    fn context_and_action_parsers_enforce_honest_outputs() {
        let manager = Manager::default();

        // context.js lockUnknown preserves locked: null and never coerces to false.
        let unknown = manager
            .parse_context_output(
                LOCAL,
                &json!({"ok": true, "bundleId": "com.apple.Safari", "appName": "Safari", "locked": null, "lockUnknown": true}),
            )
            .unwrap();
        assert!(unknown["locked"].is_null());
        assert_eq!(unknown["lockUnknown"], true);
        assert!(unknown["bundleId"].is_null());

        // Malformed / missing-ok action output is rejected with 502 Bad Gateway.
        for bad in [
            b"not json".as_slice(),
            b"[]".as_slice(),
            b"{\"action\":\"lock\"}".as_slice(),
            b"{\"ok\":\"yes\"}".as_slice(),
        ] {
            let (status, body) = manager.parse_action_output(LOCAL, "lock", bad);
            assert_eq!(status, StatusCode::BAD_GATEWAY);
            assert_eq!(body["ok"], false);
        }

        // Honest lock output preserves requested/verified flags.
        let (status, body) = manager.parse_action_output(
            LOCAL,
            "lock",
            br#"{"ok":true,"action":"lock","requested":true,"verified":false}"#,
        );
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], true);
        assert_eq!(body["requested"], true);
        assert_eq!(body["verified"], false);

        // Honest sleep output preserves system-sleep + requested: true.
        let (status, body) = manager.parse_action_output(
            LOCAL,
            "sleep",
            br#"{"ok":true,"action":"system-sleep","requested":true}"#,
        );
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], true);
        assert_eq!(body["action"], "system-sleep");
        assert_eq!(body["requested"], true);
    }

    #[test]
    fn desktop_jxa_scripts_respect_safety_invariants() {
        let action_js = include_str!("desktop/action.js");
        assert!(
            !action_js.contains("displaysleepnow"),
            "lock must never fall back to pmset displaysleepnow"
        );
        assert!(action_js.contains("SACLockScreenImmediate"));
        assert!(action_js.contains("verified: false"));
        assert!(action_js.contains("system-sleep"));
        // postAuxKey must verify Accessibility trust before touching IOHIDSystem.
        let aux_section = action_js
            .split("function postAuxKey")
            .nth(1)
            .expect("postAuxKey present");
        let aux_body = aux_section
            .split("function postKey")
            .next()
            .expect("postKey follows postAuxKey");
        assert!(aux_body.contains("isAccessibilityTrusted()"));
        assert!(aux_body.contains("ACCESSIBILITY_ERROR"));

        let context_js = include_str!("desktop/context.js");
        assert!(context_js.contains("lockUnknown: true"));
        assert!(context_js.contains("locked: null"));
    }

    #[tokio::test]
    async fn start_preserves_running_readonly_stream_without_explicit_upgrade() {
        let (_dir, app) = test_app().await;
        let ro = Arc::new(running_upstream("macos", true));
        {
            let slot = app
                .desktop
                .entries
                .lock()
                .await
                .entry(LOCAL.into())
                .or_default()
                .clone();
            let mut e = slot.lock().await;
            e.life = ro.life.clone();
            e.readonly = true;
            e.up = Some(ro.clone());
        }

        // Calling /api/desktops/start with omitted readOnly or readOnly: false (no upgrade flag)
        // preserves the existing read-only upstream without stopping/kicking viewers.
        for payload in [
            json!({"machine": LOCAL}),
            json!({"machine": LOCAL, "readOnly": false}),
        ] {
            let reply = app
                .desktop
                .api(&app, "/api/desktops/start", &payload)
                .await
                .unwrap();
            assert_eq!(reply["ok"], true, "{payload} -> {reply}");
            assert_eq!(reply["readOnly"], true, "{payload} -> {reply}");
            let current = app.desktop.running(LOCAL).await.unwrap();
            assert!(Arc::ptr_eq(&current, &ro));
            assert!(current.readonly);
            assert_eq!(current.life.phase(), Phase::Running);
        }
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
