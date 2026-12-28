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
#[derive(Default)]
pub struct Manager {
    checks: Mutex<HashMap<String, machines::Setup>>,
    entries: Mutex<HashMap<String, Arc<Mutex<Entry>>>>,
    settings: Mutex<Option<Value>>,
    cams: Mutex<transport::Cameras>,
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
                    .control(id, text(b, "id"), text(b, "action"))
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
}
