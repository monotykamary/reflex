//! Optional WebAssembly (`wasm-bindgen`) bindings exposing the formally verified
//! Meniscus × Nimvo tokens, KeyDeck, Remote Control, Terminal Grid + OptimisticEcho,
//! and Feed Inbox engines to browser/PWA clients.

use crate::design::meniscus_tokens;
use crate::feed::FeedInboxEngine;
use crate::keyboard::VirtualKeyboardEngine;
use crate::remote_control::RemoteControlController;
use crate::terminal::TerminalSessionEngine;
use reflex_wire::{
    ControlSurfaceMode, DevicePosture, FeedSnapshotResponse, HotbarState, KeyboardLayoutPreset,
    ModifierKind, SpecialKeyAction,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn meniscus_tokens_json() -> String {
    serde_json::to_string(&meniscus_tokens()).unwrap_or_else(|_| "{}".into())
}

#[wasm_bindgen]
pub struct WasmVirtualKeyboard {
    inner: VirtualKeyboardEngine,
}

#[wasm_bindgen]
impl WasmVirtualKeyboard {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: VirtualKeyboardEngine::new(),
        }
    }

    pub fn layout_json(&self, preset_name: &str) -> String {
        let preset = match preset_name {
            "clamshell" | "full_clamshell" => KeyboardLayoutPreset::FullSixRowClamshell,
            "symbol" | "symbol_nav" => KeyboardLayoutPreset::SymbolNavLayer,
            "function" => KeyboardLayoutPreset::FunctionLayer,
            _ => KeyboardLayoutPreset::CompactPortrait,
        };
        serde_json::to_string(&VirtualKeyboardEngine::layout(preset)).unwrap_or_default()
    }

    pub fn frontmost_app_shortcuts_json(&self, app_or_harness: &str) -> String {
        serde_json::to_string(&VirtualKeyboardEngine::frontmost_app_shortcuts(
            app_or_harness,
        ))
        .unwrap_or_default()
    }

    pub fn tap_modifier(&mut self, name: &str) -> String {
        let kind = match name {
            "ctrl" => ModifierKind::Control,
            "alt" => ModifierKind::OptionAlt,
            "cmd" => ModifierKind::CommandMeta,
            "fn" => ModifierKind::Function,
            _ => ModifierKind::Shift,
        };
        serde_json::to_string(&self.inner.tap_modifier(kind)).unwrap_or_default()
    }

    pub fn encode_char(&mut self, ch: &str, kitty_flags: u32) -> String {
        serde_json::to_string(&self.inner.encode_char(ch, kitty_flags)).unwrap_or_default()
    }

    pub fn encode_special(&mut self, action_name: &str, kitty_flags: u32) -> String {
        let action = match action_name {
            "enter" => SpecialKeyAction::Enter,
            "backspace" => SpecialKeyAction::Backspace,
            "tab" => SpecialKeyAction::Tab,
            "escape" => SpecialKeyAction::Escape,
            "up" => SpecialKeyAction::ArrowUp,
            "down" => SpecialKeyAction::ArrowDown,
            "left" => SpecialKeyAction::ArrowLeft,
            "right" => SpecialKeyAction::ArrowRight,
            _ => SpecialKeyAction::Dismiss,
        };
        serde_json::to_string(&self.inner.encode_special(action, kitty_flags)).unwrap_or_default()
    }

    pub fn on_blur(&mut self) -> String {
        serde_json::to_string(&self.inner.on_blur()).unwrap_or_default()
    }

    pub fn predictions_json(&self, limit: u32) -> String {
        serde_json::to_string(&self.inner.predictions(limit as usize)).unwrap_or_default()
    }
}

#[wasm_bindgen]
pub struct WasmRemoteControl {
    inner: RemoteControlController,
}

#[wasm_bindgen]
impl WasmRemoteControl {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: RemoteControlController::new(),
        }
    }

    pub fn set_pointer_mode(&mut self, mode: &str) -> String {
        let m = match mode {
            "screen_as_trackpad" => ControlSurfaceMode::ScreenAsTrackpad,
            "direct" => ControlSurfaceMode::DirectTouch,
            _ => ControlSurfaceMode::DedicatedTrackpad,
        };
        serde_json::to_string(&self.inner.set_pointer_mode(m)).unwrap_or_default()
    }

    pub fn set_posture(&mut self, posture: &str) -> String {
        let p = match posture {
            "folded_cover" => DevicePosture::FoldedCover,
            "clamshell" | "clamshell90" => DevicePosture::Clamshell90,
            "unfolded_flat" => DevicePosture::UnfoldedFlat,
            "external_input" => DevicePosture::ExternalInput,
            _ => DevicePosture::RegularPortrait,
        };
        serde_json::to_string(&self.inner.set_posture(p)).unwrap_or_default()
    }

    pub fn long_press_drag_lock(&mut self, hold_ms: u32) -> String {
        serde_json::to_string(&self.inner.long_press_drag_lock(hold_ms)).unwrap_or_default()
    }

    pub fn release_drag_lock(&mut self) -> String {
        serde_json::to_string(&self.inner.release_drag_lock()).unwrap_or_default()
    }

    pub fn set_hotbar_state(&mut self, state: &str) -> String {
        let hs = match state {
            "hidden" => HotbarState::Hidden,
            "collapsed" => HotbarState::CollapsedPill,
            _ => HotbarState::ExpandedThreeCapsule,
        };
        serde_json::to_string(&self.inner.set_hotbar_state(hs)).unwrap_or_default()
    }

    pub fn pinch_or_scrub_zoom(&mut self, zoom_pct: u32) -> String {
        serde_json::to_string(&self.inner.pinch_or_scrub_zoom(zoom_pct)).unwrap_or_default()
    }

    pub fn fit(&mut self) -> String {
        serde_json::to_string(&self.inner.fit()).unwrap_or_default()
    }

    pub fn snapshot_json(&self) -> String {
        serde_json::to_string(&self.inner.snapshot()).unwrap_or_default()
    }
}

#[wasm_bindgen]
pub struct WasmTerminalSession {
    inner: TerminalSessionEngine,
}

#[wasm_bindgen]
impl WasmTerminalSession {
    #[wasm_bindgen(constructor)]
    pub fn new(pane: &str, cols: u16, rows: u16, is_remote: bool) -> Self {
        Self {
            inner: TerminalSessionEngine::new(pane, cols, rows, is_remote),
        }
    }

    pub fn process_bytes(&mut self, bytes: &[u8], now_ms: u64) -> String {
        self.inner.process_bytes(bytes, now_ms);
        serde_json::to_string(&self.inner.snapshot()).unwrap_or_default()
    }

    pub fn handle_text_frame(&mut self, raw: &str, now_ms: u64) -> Result<String, JsValue> {
        self.inner
            .handle_text_frame(raw, now_ms)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(serde_json::to_string(&self.inner.snapshot()).unwrap_or_default())
    }

    pub fn snapshot_json(&self) -> String {
        serde_json::to_string(&self.inner.snapshot()).unwrap_or_default()
    }
}

#[wasm_bindgen]
pub struct WasmFeedInbox {
    inner: FeedInboxEngine,
}

#[wasm_bindgen]
impl WasmFeedInbox {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: FeedInboxEngine::new(),
        }
    }

    pub fn apply_snapshot_json(&mut self, raw: &str, now_ms: u64) -> Result<(), JsValue> {
        let snap: FeedSnapshotResponse =
            serde_json::from_str(raw).map_err(|e| JsValue::from_str(&e.to_string()))?;
        self.inner.apply_snapshot(snap, now_ms);
        Ok(())
    }

    pub fn sorted_posts_json(&self, now_ms: u64) -> String {
        serde_json::to_string(&self.inner.sorted_posts(now_ms)).unwrap_or_default()
    }
}
