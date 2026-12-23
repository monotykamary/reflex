//! UniFFI 0.28 public FFI surface for Swift (iOS/macOS XCFramework) and Kotlin (Android).
//!
//! Aligned 100% with `docs/mobile-nimvo-ux-spec.md` (Meniscus × Nimvo):
//! - `meniscus_design_tokens()` / `reflex_core_version()`
//! - `ReflexClientHandle` (async REST + `/ws/state` listener + terminal session factory)
//! - `TerminalSessionHandle` (`/ws/term` live socket + `vt100` grid snapshots + `OptimisticEcho`)
//! - `VirtualKeyboardHandle` (KeyDeck 5-row compact + 6-row clamshell layouts, frontmost-app shortcuts,
//!   proven `KeyboardModifiers`, dual Terminal ANSI + Remote Desktop HID encoder, predictions)
//! - `RemoteControlHandle` (proven `RemoteControlMode`: 3 pointer modes, 350ms drag-lock, 5 foldable
//!   postures, zoom scrubber + Fit, 3-capsule hotbar collapse/pin, live dictation commit & Mac Mic priority)
//! - `FeedInboxHandle` (proven `FeedPriority`/`FeedOrder`/`FeedThreadLaw` inbox engine)

use crate::design::meniscus_tokens;
use crate::error::ReflexClientError;
use crate::feed::FeedInboxEngine;
use crate::keyboard::VirtualKeyboardEngine;
use crate::machines::ConnectionLifecycle;
use crate::remote_control::RemoteControlController;
use crate::terminal::{connection_snapshot, OutboundTermCommand, TerminalSessionEngine};
use reflex_wire::*;
use std::sync::{Arc, Mutex};

#[cfg(feature = "native-net")]
use crate::client::DaemonClient;
#[cfg(feature = "native-net")]
use tokio::sync::{mpsc, oneshot};

#[uniffi::export]
pub fn meniscus_design_tokens() -> MeniscusTokens {
    meniscus_tokens()
}

#[uniffi::export]
pub fn reflex_core_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[uniffi::export(callback_interface)]
pub trait StateListener: Send + Sync {
    fn on_state(&self, state: StateInfo);
    fn on_connection(&self, status: ConnectionSnapshot);
    fn on_error(&self, message: String);
}

#[uniffi::export(callback_interface)]
pub trait TerminalListener: Send + Sync {
    fn on_grid(&self, snapshot: TerminalGridSnapshot);
    fn on_connection(&self, status: ConnectionSnapshot);
    fn on_error(&self, message: String);
}

// ---------------------------------------------------------------------------
// VirtualKeyboardHandle (KeyDeck)
// ---------------------------------------------------------------------------

#[derive(uniffi::Object)]
pub struct VirtualKeyboardHandle {
    inner: Mutex<VirtualKeyboardEngine>,
}

#[uniffi::export]
impl VirtualKeyboardHandle {
    #[uniffi::constructor]
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(VirtualKeyboardEngine::new()),
        })
    }

    pub fn layout(&self, preset: KeyboardLayoutPreset) -> KeyboardLayoutSpec {
        VirtualKeyboardEngine::layout(preset)
    }

    pub fn frontmost_app_shortcuts(&self, app_or_harness: String) -> FrontmostAppShortcuts {
        VirtualKeyboardEngine::frontmost_app_shortcuts(&app_or_harness)
    }

    pub fn set_output_mode(&self, mode: KeyboardOutputMode) {
        self.inner.lock().unwrap().set_output_mode(mode);
    }

    pub fn output_mode(&self) -> KeyboardOutputMode {
        self.inner.lock().unwrap().output_mode()
    }

    pub fn modifiers(&self) -> ModifierSnapshot {
        self.inner.lock().unwrap().modifiers()
    }

    pub fn tap_modifier(&self, kind: ModifierKind) -> ModifierSnapshot {
        self.inner.lock().unwrap().tap_modifier(kind)
    }

    pub fn hold_shift(&self) -> ModifierSnapshot {
        self.inner.lock().unwrap().hold_shift()
    }

    pub fn toggle_caps(&self) -> ModifierSnapshot {
        self.inner.lock().unwrap().toggle_caps()
    }

    pub fn on_blur(&self) -> ModifierSnapshot {
        self.inner.lock().unwrap().on_blur()
    }

    pub fn on_disconnect(&self) -> ModifierSnapshot {
        self.inner.lock().unwrap().on_disconnect()
    }

    pub fn encode_char(&self, ch: String, kitty_flags: u32) -> EncodedKeyEvent {
        self.inner.lock().unwrap().encode_char(&ch, kitty_flags)
    }

    pub fn encode_special(&self, action: SpecialKeyAction, kitty_flags: u32) -> EncodedKeyEvent {
        self.inner.lock().unwrap().encode_special(action, kitty_flags)
    }

    pub fn predictions(&self, limit: u32) -> Vec<KeyPrediction> {
        self.inner.lock().unwrap().predictions(limit as usize)
    }
}

// ---------------------------------------------------------------------------
// RemoteControlHandle (Nimvo × Meniscus Gesture, Posture, Drag-Lock, Hotbar, Dictation)
// ---------------------------------------------------------------------------

#[derive(uniffi::Object)]
pub struct RemoteControlHandle {
    inner: Mutex<RemoteControlController>,
}

#[uniffi::export]
impl RemoteControlHandle {
    #[uniffi::constructor]
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(RemoteControlController::new()),
        })
    }

    pub fn snapshot(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().snapshot()
    }

    pub fn set_pointer_mode(&self, mode: ControlSurfaceMode) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().set_pointer_mode(mode)
    }

    pub fn set_posture(&self, posture: DevicePosture) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().set_posture(posture)
    }

    pub fn pinch_or_scrub_zoom(&self, zoom_pct: u32) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().pinch_or_scrub_zoom(zoom_pct)
    }

    pub fn pan_by(&self, dx: f32, dy: f32) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().pan_by(dx, dy)
    }

    pub fn fit(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().fit()
    }

    pub fn long_press_drag_lock(&self, hold_ms: u32) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().long_press_drag_lock(hold_ms)
    }

    pub fn release_drag_lock(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().release_drag_lock()
    }

    pub fn begin_gesture(&self, owner: ActiveGestureOwner) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().begin_gesture(owner)
    }

    pub fn end_pointer_gesture(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().end_pointer_gesture()
    }

    pub fn set_hotbar_state(&self, state: HotbarState) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().set_hotbar_state(state)
    }

    pub fn toggle_pin_hotbar(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().toggle_pin_hotbar()
    }

    pub fn toggle_mac_mic(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().toggle_mac_mic()
    }

    pub fn set_dictation_language(&self, language: String) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().set_dictation_language(language)
    }

    pub fn start_dictation(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().start_dictation()
    }

    pub fn stop_dictation_listening(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().stop_dictation_listening()
    }

    pub fn set_dictation_transcript(&self, text: String) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().set_dictation_transcript(text)
    }

    pub fn commit_dictation_only(&self) -> String {
        self.inner.lock().unwrap().commit_dictation_only().0
    }

    pub fn commit_dictation_and_return(&self) -> String {
        self.inner.lock().unwrap().commit_dictation_and_return().0
    }

    pub fn cancel_dictation(&self) -> RemoteControlSnapshot {
        self.inner.lock().unwrap().cancel_dictation()
    }
}

// ---------------------------------------------------------------------------
// FeedInboxHandle
// ---------------------------------------------------------------------------

#[derive(uniffi::Object)]
pub struct FeedInboxHandle {
    inner: Mutex<FeedInboxEngine>,
}

#[uniffi::export]
impl FeedInboxHandle {
    #[uniffi::constructor]
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(FeedInboxEngine::new()),
        })
    }

    pub fn apply_snapshot(&self, snapshot: FeedSnapshotResponse, now_ms: u64) {
        self.inner.lock().unwrap().apply_snapshot(snapshot, now_ms);
    }

    pub fn sorted_posts(&self, now_ms: u64) -> Vec<FeedPostInfo> {
        self.inner.lock().unwrap().sorted_posts(now_ms)
    }

    pub fn mark_read(&self, post_id: String, now_ms: u64) -> bool {
        self.inner.lock().unwrap().mark_read(&post_id, now_ms)
    }

    pub fn snooze(&self, post_id: String, until_ms: u64, now_ms: u64) -> bool {
        self.inner
            .lock()
            .unwrap()
            .snooze(&post_id, until_ms, now_ms)
    }

    pub fn dismiss(&self, post_id: String, now_ms: u64) -> bool {
        self.inner.lock().unwrap().dismiss(&post_id, now_ms)
    }

    pub fn append_reply(&self, post_id: String, reply: FeedReplyInfo, now_ms: u64) -> bool {
        self.inner
            .lock()
            .unwrap()
            .append_reply(&post_id, reply, now_ms)
    }

    pub fn unread_count(&self, now_ms: u64) -> u32 {
        self.inner.lock().unwrap().unread_count(now_ms)
    }

    pub fn actionable_count(&self, now_ms: u64) -> u32 {
        self.inner.lock().unwrap().actionable_count(now_ms)
    }
}

// ---------------------------------------------------------------------------
// TerminalSessionHandle
// ---------------------------------------------------------------------------

#[derive(uniffi::Object)]
pub struct TerminalSessionHandle {
    engine: Arc<Mutex<TerminalSessionEngine>>,
    lifecycle: Arc<Mutex<ConnectionLifecycle>>,
    #[cfg(feature = "native-net")]
    config: Option<ClientConfig>,
    #[cfg(feature = "native-net")]
    outbound_tx: Mutex<Option<mpsc::UnboundedSender<OutboundTermCommand>>>,
}

#[uniffi::export]
impl TerminalSessionHandle {
    #[uniffi::constructor]
    pub fn new_offline(pane: String, cols: u16, rows: u16, is_remote: bool) -> Arc<Self> {
        Arc::new(Self {
            engine: Arc::new(Mutex::new(TerminalSessionEngine::new(
                pane, cols, rows, is_remote,
            ))),
            lifecycle: Arc::new(Mutex::new(ConnectionLifecycle::default_client())),
            #[cfg(feature = "native-net")]
            config: None,
            #[cfg(feature = "native-net")]
            outbound_tx: Mutex::new(None),
        })
    }

    pub fn snapshot(&self) -> TerminalGridSnapshot {
        self.engine.lock().unwrap().snapshot()
    }

    pub fn connection_status(&self) -> ConnectionSnapshot {
        connection_snapshot(&self.lifecycle.lock().unwrap(), None)
    }

    pub fn set_optimistic_echo_enabled(&self, enabled: bool) {
        self.engine
            .lock()
            .unwrap()
            .set_optimistic_echo_enabled(enabled);
    }

    pub fn set_scroll_offset(&self, offset: u32) {
        self.engine
            .lock()
            .unwrap()
            .set_scroll_offset(offset as usize);
    }

    pub fn feed_bytes_offline(&self, bytes: Vec<u8>, now_ms: u64) -> TerminalGridSnapshot {
        let mut eng = self.engine.lock().unwrap();
        eng.process_bytes(&bytes, now_ms);
        eng.snapshot()
    }

    pub fn handle_text_frame(
        &self,
        raw: String,
        now_ms: u64,
    ) -> Result<TerminalStepResult, ReflexClientError> {
        let mut eng = self.engine.lock().unwrap();
        let cmds = eng.handle_text_frame(&raw, now_ms)?;
        let outbound_json = cmds
            .into_iter()
            .map(|OutboundTermCommand::Json(s)| s)
            .collect();
        Ok(TerminalStepResult {
            outbound_json,
            snapshot: eng.snapshot(),
        })
    }

    pub fn handle_binary_frame(
        &self,
        frame: Vec<u8>,
        now_ms: u64,
    ) -> Result<TerminalStepResult, ReflexClientError> {
        let mut eng = self.engine.lock().unwrap();
        let ack = eng.handle_binary_frame(&frame, now_ms)?;
        let outbound_json = ack
            .into_iter()
            .map(|OutboundTermCommand::Json(s)| s)
            .collect();
        Ok(TerminalStepResult {
            outbound_json,
            snapshot: eng.snapshot(),
        })
    }

    pub fn prepare_input(&self, text: String, now_ms: u64) -> TerminalStepResult {
        let (cmd, snapshot) = {
            let mut eng = self.engine.lock().unwrap();
            let cmd = eng.prepare_input(&text, now_ms);
            (cmd, eng.snapshot())
        };
        let OutboundTermCommand::Json(json) = &cmd;
        let outbound_json = vec![json.clone()];
        #[cfg(feature = "native-net")]
        if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
            let _ = tx.send(cmd);
        }
        #[cfg(not(feature = "native-net"))]
        let _ = cmd;
        TerminalStepResult {
            outbound_json,
            snapshot,
        }
    }

    pub fn request_takeover_json(&self, cols: u16, rows: u16) -> Option<String> {
        let cmd = self.engine.lock().unwrap().request_takeover(cols, rows)?;
        let OutboundTermCommand::Json(json) = &cmd;
        let out = json.clone();
        #[cfg(feature = "native-net")]
        if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
            let _ = tx.send(cmd);
        }
        #[cfg(not(feature = "native-net"))]
        let _ = cmd;
        Some(out)
    }

    pub fn request_release_json(&self) -> Option<String> {
        let cmd = self.engine.lock().unwrap().request_release()?;
        let OutboundTermCommand::Json(json) = &cmd;
        let out = json.clone();
        #[cfg(feature = "native-net")]
        if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
            let _ = tx.send(cmd);
        }
        #[cfg(not(feature = "native-net"))]
        let _ = cmd;
        Some(out)
    }

    pub fn request_resize_json(&self, cols: u16, rows: u16) -> Option<String> {
        let cmd = self.engine.lock().unwrap().request_resize(cols, rows)?;
        let OutboundTermCommand::Json(json) = &cmd;
        let out = json.clone();
        #[cfg(feature = "native-net")]
        if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
            let _ = tx.send(cmd);
        }
        #[cfg(not(feature = "native-net"))]
        let _ = cmd;
        Some(out)
    }

    pub fn tick_echo(&self, now_ms: u64) -> TerminalGridSnapshot {
        let mut eng = self.engine.lock().unwrap();
        eng.tick_echo(now_ms);
        eng.snapshot()
    }

    pub fn send_input(&self, text: String, now_ms: u64) -> TerminalGridSnapshot {
        let (cmd, snap) = {
            let mut eng = self.engine.lock().unwrap();
            let cmd = eng.prepare_input(&text, now_ms);
            (cmd, eng.snapshot())
        };
        #[cfg(feature = "native-net")]
        if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
            let _ = tx.send(cmd);
        }
        #[cfg(not(feature = "native-net"))]
        let _ = cmd;
        snap
    }

    pub fn send_key(&self, key: String) {
        let cmd = self.engine.lock().unwrap().prepare_key(&key);
        #[cfg(feature = "native-net")]
        if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
            let _ = tx.send(cmd);
        }
        #[cfg(not(feature = "native-net"))]
        let _ = cmd;
    }

    pub fn resize(&self, cols: u16, rows: u16) -> bool {
        let cmd = self.engine.lock().unwrap().request_resize(cols, rows);
        let emitted = cmd.is_some();
        #[cfg(feature = "native-net")]
        if let Some(c) = cmd {
            if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
                let _ = tx.send(c);
            }
        }
        emitted
    }

    pub fn takeover(&self, cols: u16, rows: u16) -> bool {
        let cmd = self.engine.lock().unwrap().request_takeover(cols, rows);
        let emitted = cmd.is_some();
        #[cfg(feature = "native-net")]
        if let Some(c) = cmd {
            if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
                let _ = tx.send(c);
            }
        }
        emitted
    }

    pub fn release(&self) -> bool {
        let cmd = self.engine.lock().unwrap().request_release();
        let emitted = cmd.is_some();
        #[cfg(feature = "native-net")]
        if let Some(c) = cmd {
            if let Some(tx) = self.outbound_tx.lock().unwrap().as_ref() {
                let _ = tx.send(c);
            }
        }
        emitted
    }

    pub fn disconnect(&self) {
        #[cfg(feature = "native-net")]
        self.outbound_tx.lock().unwrap().take();
        self.engine.lock().unwrap().on_disconnect();
    }
}

#[cfg(feature = "native-net")]
#[uniffi::export(async_runtime = "tokio")]
impl TerminalSessionHandle {
    pub async fn connect(
        &self,
        listener: Box<dyn TerminalListener>,
    ) -> Result<(), ReflexClientError> {
        let config = self
            .config
            .clone()
            .ok_or_else(|| ReflexClientError::InvalidConfig {
                detail: "offline terminal session has no daemon config".into(),
            })?;
        let (tx, rx) = mpsc::unbounded_channel();
        *self.outbound_tx.lock().unwrap() = Some(tx);

        let listener: Arc<dyn TerminalListener> = Arc::from(listener);
        let l1 = listener.clone();
        let l2 = listener.clone();
        let l3 = listener;

        let engine = self.engine.clone();
        let lifecycle = self.lifecycle.clone();
        tokio::spawn(async move {
            crate::terminal::live::run_term_loop(
                config,
                engine,
                lifecycle,
                rx,
                Arc::new(move |grid| l1.on_grid(grid)),
                Arc::new(move |conn| l2.on_connection(conn)),
                Arc::new(move |err| l3.on_error(err)),
            )
            .await;
        });
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// ReflexClientHandle (REST + /ws/state + Terminal factory)
// ---------------------------------------------------------------------------

#[cfg(feature = "native-net")]
#[derive(uniffi::Object)]
pub struct ReflexClientHandle {
    client: DaemonClient,
    state_lifecycle: Arc<Mutex<ConnectionLifecycle>>,
    state_shutdown: Mutex<Option<oneshot::Sender<()>>>,
}

#[cfg(feature = "native-net")]
#[uniffi::export(async_runtime = "tokio")]
impl ReflexClientHandle {
    #[uniffi::constructor]
    pub fn new(config: ClientConfig) -> Result<Arc<Self>, ReflexClientError> {
        let client = DaemonClient::new(config)?;
        Ok(Arc::new(Self {
            client,
            state_lifecycle: Arc::new(Mutex::new(ConnectionLifecycle::default_client())),
            state_shutdown: Mutex::new(None),
        }))
    }

    pub fn open_terminal(
        &self,
        pane: String,
        cols: u16,
        rows: u16,
        is_remote: bool,
    ) -> Arc<TerminalSessionHandle> {
        Arc::new(TerminalSessionHandle {
            engine: Arc::new(Mutex::new(TerminalSessionEngine::new(
                pane, cols, rows, is_remote,
            ))),
            lifecycle: Arc::new(Mutex::new(ConnectionLifecycle::default_client())),
            config: Some(self.client.config().clone()),
            outbound_tx: Mutex::new(None),
        })
    }

    pub async fn subscribe_state(
        &self,
        listener: Box<dyn StateListener>,
    ) -> Result<(), ReflexClientError> {
        if let Some(prev) = self.state_shutdown.lock().unwrap().take() {
            let _ = prev.send(());
        }
        let (tx, rx) = oneshot::channel();
        *self.state_shutdown.lock().unwrap() = Some(tx);

        let listener: Arc<dyn StateListener> = Arc::from(listener);
        let l1 = listener.clone();
        let l2 = listener.clone();
        let l3 = listener;

        let client = self.client.clone();
        let lifecycle = self.state_lifecycle.clone();
        tokio::spawn(async move {
            client
                .run_state_stream(
                    lifecycle,
                    rx,
                    Arc::new(move |st| l1.on_state(st)),
                    Arc::new(move |conn| l2.on_connection(conn)),
                    Arc::new(move |err| l3.on_error(err)),
                )
                .await;
        });
        Ok(())
    }

    pub fn unsubscribe_state(&self) {
        if let Some(tx) = self.state_shutdown.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }

    pub fn state_connection_status(&self) -> ConnectionSnapshot {
        connection_snapshot(&self.state_lifecycle.lock().unwrap(), None)
    }

    pub async fn health(&self) -> Result<HealthResponse, ReflexClientError> {
        self.client.health().await
    }

    pub async fn state(&self) -> Result<StateInfo, ReflexClientError> {
        self.client.state().await
    }

    pub async fn stopped(&self) -> Result<Vec<StoppedInfo>, ReflexClientError> {
        self.client.stopped().await
    }

    pub async fn route(&self, text: String, dry: bool) -> Result<RouteResponse, ReflexClientError> {
        self.client.route(&text, dry).await
    }

    pub async fn candidates(
        &self,
        text: String,
        harness: Option<String>,
        machine: Option<String>,
    ) -> Result<CandidatesResponse, ReflexClientError> {
        self.client
            .candidates(&text, harness.as_deref(), machine.as_deref())
            .await
    }

    pub async fn send(
        &self,
        pane: String,
        text: String,
        label: String,
    ) -> Result<PendingInfo, ReflexClientError> {
        self.client.send(&pane, &text, &label).await
    }

    pub async fn spawn(
        &self,
        cwd: String,
        kind: String,
        profile: Option<String>,
        text: String,
    ) -> Result<PendingInfo, ReflexClientError> {
        self.client
            .spawn(&cwd, &kind, profile.as_deref(), &text)
            .await
    }

    pub async fn answer(
        &self,
        item: i64,
        pane: String,
        key: String,
    ) -> Result<bool, ReflexClientError> {
        self.client.answer(item, &pane, &key).await
    }

    pub async fn dismiss_item(&self, item: i64) -> Result<bool, ReflexClientError> {
        self.client.dismiss_item(item).await
    }

    pub async fn close_pane(&self, pane: String) -> Result<bool, ReflexClientError> {
        self.client.close_pane(&pane).await
    }

    pub async fn focus_pane(&self, pane: String) -> Result<bool, ReflexClientError> {
        self.client.focus_pane(&pane).await
    }

    pub async fn send_text(&self, pane: String, text: String) -> Result<bool, ReflexClientError> {
        self.client.send_text(&pane, &text).await
    }

    pub async fn send_keys(&self, pane: String, key: String) -> Result<bool, ReflexClientError> {
        self.client.send_keys(&pane, &key).await
    }

    pub async fn pane_text(&self, pane: String, lines: u32) -> Result<String, ReflexClientError> {
        self.client.pane_text(&pane, lines).await
    }

    pub async fn folders(
        &self,
        query: String,
        machine: Option<String>,
    ) -> Result<Vec<FolderInfo>, ReflexClientError> {
        self.client.folders(&query, machine.as_deref()).await
    }

    pub async fn feed_snapshot(
        &self,
        project: Option<String>,
    ) -> Result<FeedSnapshotResponse, ReflexClientError> {
        self.client.feed_snapshot(project.as_deref()).await
    }

    pub async fn feed_open(&self, id: String) -> Result<FeedOpenResponse, ReflexClientError> {
        self.client.feed_open(&id).await
    }

    pub async fn feed_reply(
        &self,
        req: FeedReplyRequest,
    ) -> Result<FeedReplyResponse, ReflexClientError> {
        self.client.feed_reply(&req).await
    }

    pub async fn feed_read(
        &self,
        id: String,
        reply_ids: Vec<String>,
    ) -> Result<bool, ReflexClientError> {
        self.client.feed_read(&id, &reply_ids).await
    }

    pub async fn feed_snooze(&self, id: String, until_ms: i64) -> Result<bool, ReflexClientError> {
        self.client.feed_snooze(&id, until_ms).await
    }

    pub async fn feed_dismiss(&self, id: String) -> Result<bool, ReflexClientError> {
        self.client.feed_dismiss(&id).await
    }

    pub async fn feed_resolve(&self, id: String) -> Result<bool, ReflexClientError> {
        self.client.feed_resolve(&id).await
    }

    pub async fn gate_status(&self) -> Result<GateStatusInfo, ReflexClientError> {
        self.client.gate_status().await
    }

    pub async fn gate_veto(&self, pane: String) -> Result<bool, ReflexClientError> {
        self.client.gate_veto(&pane).await
    }

    pub async fn desktops(&self) -> Result<Vec<DesktopInfo>, ReflexClientError> {
        self.client.desktops().await
    }

    pub async fn desktop_launch(
        &self,
        machine: String,
    ) -> Result<DesktopLaunchResponse, ReflexClientError> {
        self.client.desktop_launch(&machine).await
    }

    pub async fn desktop_stop(&self, machine: String) -> Result<bool, ReflexClientError> {
        self.client.desktop_stop(&machine).await
    }

    pub async fn auth_grant(&self) -> Result<AuthGrantResponse, ReflexClientError> {
        self.client.auth_grant().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::echo::WATCHDOG_MS;
    use flate2::{write::GzEncoder, Compression};
    use serde_json::Value;
    use std::io::Write;

    #[test]
    fn terminal_session_handle_exposes_live_ws_frames_ownership_and_tick_echo() {
        let handle = TerminalSessionHandle::new_offline("pane-ffi".into(), 80, 24, true);

        // 1. stream v1 -> emits visibility JSON
        let step1 = handle
            .handle_text_frame(r#"{"type":"stream","version":1,"codec":"gzip"}"#.into(), 100)
            .unwrap();
        assert_eq!(step1.outbound_json.len(), 1);
        let vis: Value = serde_json::from_str(&step1.outbound_json[0]).unwrap();
        assert_eq!(vis["type"], "visibility");

        // 2. replay-start -> state (observing) -> binary prompt -> replay-end
        handle
            .handle_text_frame(r#"{"type":"replay-start","gen":1,"cols":80,"rows":24}"#.into(), 110)
            .unwrap();
        handle
            .handle_text_frame(
                r#"{"type":"state","owner":"other","mode":"observing","ptyCols":80,"ptyRows":24,"gen":1,"macOpen":true}"#.into(),
                115,
            )
            .unwrap();

        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        gz.write_all(b"user@mac:~$ ").unwrap();
        let body = gz.finish().unwrap();
        let mut pkt = TermPacketHeader {
            compressed: true,
            kind: 0,
            serial: 1,
            base: 0,
        }
        .encode()
        .to_vec();
        pkt.extend_from_slice(&body);

        let bin_step = handle.handle_binary_frame(pkt, 120).unwrap();
        assert_eq!(bin_step.outbound_json, vec![r#"{"id":1,"type":"applied"}"#]);
        assert!(bin_step.snapshot.ownership.in_replay);

        // While replaying, takeover/resize/release must all return None.
        assert!(handle.request_takeover_json(90, 30).is_none());
        assert!(handle.request_resize_json(90, 30).is_none());
        assert!(handle.request_release_json().is_none());

        let end_step = handle
            .handle_text_frame(r#"{"type":"replay-end","gen":1}"#.into(), 130)
            .unwrap();
        assert!(!end_step.snapshot.ownership.in_replay);

        // Observing viewer cannot resize, CAN request takeover.
        assert!(handle.request_resize_json(90, 30).is_none());
        let take_json = handle
            .request_takeover_json(90, 30)
            .expect("observing viewer can request takeover");
        let take: Value = serde_json::from_str(&take_json).unwrap();
        assert_eq!(take["type"], "take");
        assert_eq!(take["cols"], 90);
        assert_eq!(take["rows"], 30);
        assert_eq!(take["gen"], 1);

        // Server grants ownership on gen=2 -> resize & release work cleanly.
        handle
            .handle_text_frame(
                r#"{"type":"state","owner":"phone","mode":"owning","ptyCols":80,"ptyRows":24,"gen":2,"macOpen":true}"#.into(),
                140,
            )
            .unwrap();
        let resize_json = handle
            .request_resize_json(100, 32)
            .expect("owning viewer can resize");
        let resize: Value = serde_json::from_str(&resize_json).unwrap();
        assert_eq!(resize["type"], "resize");
        assert_eq!(resize["cols"], 100);
        assert_eq!(resize["rows"], 32);
        assert_eq!(resize["gen"], 2);

        let release_json = handle
            .request_release_json()
            .expect("owning viewer can release");
        let release: Value = serde_json::from_str(&release_json).unwrap();
        assert_eq!(release["type"], "release");
        assert_eq!(release["gen"], 2);

        // 3. prepare_input("ls") -> optimistic overlay + outbound JSON; tick_echo expires if silent!
        let input_step = handle.prepare_input("ls".into(), 200);
        assert_eq!(input_step.outbound_json.len(), 1);
        let inp: Value = serde_json::from_str(&input_step.outbound_json[0]).unwrap();
        assert_eq!(inp["type"], "input");
        assert_eq!(inp["seq"], 1);
        assert_eq!(inp["data"], "ls");
        assert_eq!(
            input_step
                .snapshot
                .echo_overlay
                .as_ref()
                .map(|o| o.text.as_str()),
            Some("ls")
        );

        let still_active = handle.tick_echo(200 + WATCHDOG_MS - 1);
        assert!(still_active.echo_overlay.is_some());
        let expired = handle.tick_echo(200 + WATCHDOG_MS);
        assert!(expired.echo_overlay.is_none());
    }
}
