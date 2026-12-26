//! Shared client/terminal/keyboard/remote-control/design-token DTOs.
//! Aligned 100% with `docs/mobile-nimvo-ux-spec.md` (Meniscus × Nimvo) and
//! zero-server-dep, serde-serializable, and UniFFI-compatible.

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Daemon client configuration & connection status
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ClientConfig {
    pub base_url: String,
    pub token: String,
    pub origin: Option<String>,
    pub request_timeout_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ConnectionPhase {
    Disconnected,
    Connecting,
    Connected,
    BackoffWait,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ConnectionSnapshot {
    pub phase: ConnectionPhase,
    pub epoch: u64,
    pub live_sockets: u32,
    pub backoff_ms: u64,
    pub attempts: u64,
    pub bound_auth: bool,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct HealthResponse {
    pub ok: bool,
    pub service: Option<String>,
    #[serde(rename = "desktopRelay")]
    pub desktop_relay: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct OkResponse {
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FeedReplyRequest {
    pub id: String,
    pub body: String,
    pub choice_key: Option<String>,
    pub images: Vec<String>,
    pub resolve: bool,
    pub media_path: Option<String>,
    pub media_display_path: Option<String>,
    pub media_time_ms: Option<i64>,
    pub media_index: Option<i64>,
    pub media_count: Option<i64>,
}

// ---------------------------------------------------------------------------
// Terminal wire framing (/ws/term) & VT100 grid snapshot DTOs
// ---------------------------------------------------------------------------

/// Decoded 9-byte v1 binary packet header emitted by `daemon/native/src/terminal/stream.rs`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TermPacketHeader {
    pub compressed: bool,
    /// 0 = raw stream, 1 = snapshot, 2 = delta, 3 = repair.
    pub kind: u8,
    pub serial: u32,
    pub base: u32,
}

impl TermPacketHeader {
    pub const SIZE: usize = 9;

    pub fn parse(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < Self::SIZE {
            return None;
        }
        let flags = bytes[0];
        let serial = u32::from_le_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
        let base = u32::from_le_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]);
        Some(Self {
            compressed: (flags & 0x80) != 0,
            kind: flags & 0x7f,
            serial,
            base,
        })
    }

    pub fn encode(&self) -> [u8; Self::SIZE] {
        let mut out = [0u8; Self::SIZE];
        out[0] = (self.kind & 0x7f) | if self.compressed { 0x80 } else { 0 };
        out[1..5].copy_from_slice(&self.serial.to_le_bytes());
        out[5..9].copy_from_slice(&self.base.to_le_bytes());
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum TerminalColorKind {
    Default,
    Indexed,
    Rgb,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalColor {
    pub kind: TerminalColorKind,
    pub index: u8,
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl TerminalColor {
    pub const DEFAULT: Self = Self {
        kind: TerminalColorKind::Default,
        index: 0,
        r: 0,
        g: 0,
        b: 0,
    };

    pub const fn indexed(index: u8) -> Self {
        Self {
            kind: TerminalColorKind::Indexed,
            index,
            r: 0,
            g: 0,
            b: 0,
        }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self {
            kind: TerminalColorKind::Rgb,
            index: 0,
            r,
            g,
            b,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalCell {
    pub text: String,
    pub fg: TerminalColor,
    pub bg: TerminalColor,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub inverse: bool,
    pub dim: bool,
    pub wide: bool,
    pub wide_continuation: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalRow {
    pub row: u16,
    pub wrapped: bool,
    pub cells: Vec<TerminalCell>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalCursor {
    pub row: u16,
    pub col: u16,
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalUrlMatch {
    pub row: u16,
    pub start_col: u16,
    pub end_col: u16,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct EchoOverlaySnapshot {
    pub row: u16,
    pub col: u16,
    pub text: String,
    pub clear_cols: u16,
    pub show_caret: bool,
    pub bg_hex: Option<String>,
    pub suppressed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalOwnershipSnapshot {
    pub connected: bool,
    pub owns: bool,
    pub observing_other: bool,
    pub in_replay: bool,
    pub mac_open: bool,
    pub gen: u64,
    pub pty_cols: u16,
    pub pty_rows: u16,
    pub resizes_sent: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalGridSnapshot {
    pub pane: String,
    pub cols: u16,
    pub rows: u16,
    pub scrollback_len: u32,
    pub scroll_offset: u32,
    pub alternate_screen: bool,
    pub title: String,
    pub cursor: TerminalCursor,
    pub lines: Vec<TerminalRow>,
    pub urls: Vec<TerminalUrlMatch>,
    pub echo_overlay: Option<EchoOverlaySnapshot>,
    pub ownership: TerminalOwnershipSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TerminalStepResult {
    pub outbound_json: Vec<String>,
    pub snapshot: TerminalGridSnapshot,
}

// ---------------------------------------------------------------------------
// Reflex KeyDeck DTOs (Nimvo × Meniscus Spec Section 3)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ModifierKind {
    Shift,
    Control,
    OptionAlt,
    CommandMeta,
    Function,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ModifierMode {
    Idle,
    OneShot,
    Locked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ModifierSnapshot {
    pub shift: ModifierMode,
    pub control: ModifierMode,
    pub option_alt: ModifierMode,
    pub command_meta: ModifierMode,
    pub function: ModifierMode,
    pub caps_lock: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum KeyboardLayoutPreset {
    /// 5-row Compact Portrait Mac layout (Section 3.2 Layer 1).
    CompactPortrait,
    /// 6-row Full Clamshell / Duo / Landscape / iPad Mac layout with 13-key Media/Fn row & inverted-T arrows (Section 3.3).
    FullSixRowClamshell,
    /// Dedicated Symbol / F-key / Nav layer for Compact Portrait (Section 3.2 Layer 2).
    SymbolNavLayer,
    /// Standalone Function & Navigation pad.
    FunctionLayer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum KeyboardOutputMode {
    TerminalAnsi,
    RemoteDesktopHid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum SpecialKeyAction {
    Enter,
    Backspace,
    ForwardDelete,
    Tab,
    Escape,
    ArrowUp,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    Home,
    End,
    PageUp,
    PageDown,
    CapsLock,
    Shift,
    Control,
    OptionAlt,
    CommandMeta,
    Function,
    // Row 0 Mac media / hardware keys (Section 3.3)
    BrightnessDown,
    BrightnessUp,
    MissionControl,
    Spotlight,
    Dictation,
    FocusDnd,
    MediaPrevious,
    MediaPlayPause,
    MediaNext,
    VolumeMute,
    VolumeDown,
    VolumeUp,
    // Layer / deck controls
    SymbolLayerToggle,
    AlphaLayerToggle,
    AttachImage,
    KeyboardSettings,
    Dismiss,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct KeyAlternateSpec {
    pub direction: String,
    pub label: String,
    pub output: String,
    pub special: Option<SpecialKeyAction>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct KeyboardKeySpec {
    pub id: String,
    pub label: String,
    /// Dual-legend bottom shifted symbol (`! @ # $ % ^ & * ( ) _ + { } | : " < > ?`) or uppercase variant.
    pub secondary_label: Option<String>,
    /// Label displayed when `fn` modifier is active (e.g. `F1`..`F12` on Row 0 media keys).
    pub fn_label: Option<String>,
    pub output: String,
    pub fn_output: Option<String>,
    pub special: Option<SpecialKeyAction>,
    pub is_modifier: bool,
    pub grow: f32,
    /// Relative row height scale (1.0 for normal rows, 0.68 for Clamshell Row 0 media/Fn row, 0.5 for inverted-T stacked Up/Down).
    pub height_scale: f32,
    /// Marks the stacked half-height ↑/↓ column inside the Clamshell Row 5 inverted-T arrow cluster.
    pub inverted_t_up_down: bool,
    pub alternates: Vec<KeyAlternateSpec>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct KeyboardRowSpec {
    pub height_scale: f32,
    pub keys: Vec<KeyboardKeySpec>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct KeyboardLayoutSpec {
    pub preset: KeyboardLayoutPreset,
    pub rows: Vec<KeyboardRowSpec>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ShortcutStep {
    pub key: String,
    pub special: Option<SpecialKeyAction>,
    pub control: bool,
    pub option_alt: bool,
    pub shift: bool,
    pub command_meta: bool,
    pub function: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct AppShortcutSpec {
    pub id: String,
    pub label: String,
    pub glyph: String,
    pub steps: Vec<ShortcutStep>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FrontmostAppShortcuts {
    pub app_id: String,
    pub display_name: String,
    pub icon_token: String,
    pub primary_shortcuts: Vec<AppShortcutSpec>,
    pub overflow_shortcuts: Vec<AppShortcutSpec>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct EncodedKeyEvent {
    /// VT100/ANSI byte sequence to transmit over `/ws/term`.
    pub vt100_sequence: String,
    /// USB HID Usage ID (Page 0x07) for remote desktop / Nimvo HID injection.
    pub hid_usage: u16,
    /// Standard USB HID modifier bitmask (LCtrl=0x01, LShift=0x02, LAlt=0x04, LMeta=0x08).
    pub hid_modifiers: u8,
    /// Output mode used to produce this event.
    pub output_mode: KeyboardOutputMode,
    /// Modifier state immediately after emitting this chord.
    pub modifiers_after: ModifierSnapshot,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct KeyPrediction {
    pub token: String,
    pub score: f32,
    pub is_word_completion: bool,
}

// ---------------------------------------------------------------------------
// Remote Control / Nimvo Gesture, Posture, Drag-Lock, Hotbar & Dictation DTOs
// (Matches `docs/mobile-nimvo-ux-spec.md` Sections 4, 5, 6)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ControlSurfaceMode {
    /// Dedicated matte trackpad deck (Portrait split, Folded cover, Clamshell trackpad).
    DedicatedTrackpad,
    /// Fullscreen canvas acts as a precision relative Mac trackpad (Unfolded flat, Keyboard-only).
    ScreenAsTrackpad,
    /// Immediate 1-finger click-down + drag at exact coordinate (Blender, Figma, sliders).
    DirectTouch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum DevicePosture {
    /// 5.4" folded cover screen (top display + bottom trackpad + right-edge scroll wheel).
    FoldedCover,
    /// 90° clamshell / tabletop fold (top display + 14pt hinge gutter + bottom 6-row KeyDeck/Trackpad).
    Clamshell90,
    /// 7.6" unfolded flat landscape or iPad (full-bleed display + 3-capsule Liquid Glass bottom hotbar).
    UnfoldedFlat,
    /// Regular slab portrait phone (top 56% display + compact pill + 44% Trackpad/5-row KeyDeck).
    RegularPortrait,
    /// Landscape slab/stand or external hardware keyboard + pointer attached.
    ExternalInput,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum HotbarState {
    /// Clean fullscreen (hidden).
    Hidden,
    /// Single centered floating grabber pill.
    CollapsedPill,
    /// Full 3-capsule Liquid Glass bottom hotbar.
    ExpandedThreeCapsule,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ActiveGestureOwner {
    None,
    TrackpadDrag,
    DragLockHold,
    DirectTouchPointer,
    ZoomScrubberPan,
    DictationOverlay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum DictationLifecycle {
    Idle,
    Listening,
    Transcribing,
    Review,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum DictationCommitAction {
    None,
    Cancelled,
    /// `✓` button: commit text without pressing Return.
    CommitOnly,
    /// `↵` button: commit text and send Return.
    CommitAndReturn,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct RemoteControlSnapshot {
    pub pointer_mode: ControlSurfaceMode,
    pub posture: DevicePosture,
    pub zoom_pct: u32,
    // Retained for UniFFI record layout compatibility. Always false.
    pub zoom_scrubber_visible: bool,
    pub pan_x: f32,
    pub pan_y: f32,
    pub drag_locked: bool,
    pub hotbar_state: HotbarState,
    pub hotbar_pinned: bool,
    pub gesture_owner: ActiveGestureOwner,
    pub dictation_phase: DictationLifecycle,
    pub last_dictation_commit: DictationCommitAction,
    pub dictation_draft: String,
    pub dictation_language: String,
    pub mac_mic_live: bool,
}

// ---------------------------------------------------------------------------
// Meniscus × Nimvo Design System Canonical Token Table DTOs (Section 2)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusRgba {
    pub hex: String,
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusMotionTokens {
    pub enter_ms: u32,
    pub exit_ms: u32,
    pub swap_ms: u32,
    pub micro_ms: u32,
    pub spring_ms: u32,
    pub arrive_ms: u32,
    pub arrive_bounce: f32,
    pub hover_intent_ms: u32,
    pub stagger_ms: u32,
    pub reduced_motion_ms: u32,
    pub ease_out_quint: Vec<f32>,
    pub bead_breathe_period_ms: u32,
    // Nimvo mobile interaction timings (Section 2.5 & 5.2)
    pub key_release_fade_ms: u32,
    pub hotbar_collapse_ms: u32,
    pub drag_lock_hold_ms: u32,
    pub drag_lock_enter_ms: u32,
    pub double_tap_drag_ms: u32,
    pub posture_resize_debounce_ms: u32,
    pub fullscreen_idle_hide_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusToneTokens {
    pub working: MeniscusRgba,
    pub blocked: MeniscusRgba,
    pub done: MeniscusRgba,
    pub idle: MeniscusRgba,
    pub route: MeniscusRgba,
    pub remote: MeniscusRgba,
    pub mic_live: MeniscusRgba,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusMaterialPalette {
    pub canvas_bg: MeniscusRgba,
    pub glass_veil: MeniscusRgba,
    pub glass_capsule: MeniscusRgba,
    pub glass_rim: MeniscusRgba,
    pub glass_rim_top: MeniscusRgba,
    pub deck_shell: MeniscusRgba,
    pub deck_keywell: MeniscusRgba,
    pub deck_keywell_rim: MeniscusRgba,
    pub key_fill: MeniscusRgba,
    pub key_mod_fill: MeniscusRgba,
    pub key_rim: MeniscusRgba,
    pub key_pressed_glow: MeniscusRgba,
    pub key_latched: MeniscusRgba,
    pub key_locked: MeniscusRgba,
    pub key_legend_primary: MeniscusRgba,
    pub key_legend_secondary: MeniscusRgba,
    pub pad_surface: MeniscusRgba,
    pub pad_touch_halo: MeniscusRgba,
    pub pad_drag_lock_outline: MeniscusRgba,
    pub commit_primary_bg: MeniscusRgba,
    pub commit_primary_ink: MeniscusRgba,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusTypographyTokens {
    pub title_pt: f32,
    pub body_pt: f32,
    pub meta_pt: f32,
    pub mono_pt: f32,
    pub count_pt: f32,
    pub field_pt: f32,
    pub default_terminal_pt: f32,
    pub key_alpha_portrait_pt: f32,
    pub key_alpha_clamshell_pt: f32,
    pub key_num_primary_portrait_pt: f32,
    pub key_num_primary_clamshell_pt: f32,
    pub key_num_sub_portrait_pt: f32,
    pub key_num_sub_clamshell_pt: f32,
    pub key_word_portrait_pt: f32,
    pub key_word_clamshell_pt: f32,
    pub key_flick_pt: f32,
    pub shortcut_chip_pt: f32,
    pub dictation_live_pt: f32,
    pub hud_clock_pt: f32,
    pub hud_pill_pt: f32,
    pub mono_font_stack: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusSurfaceTokens {
    pub veil_opacity: f32,
    pub hairline_opacity: f32,
    pub pill_opacity: f32,
    pub pill_selected_opacity: f32,
    pub press_scale: f32,
    pub surface_enter_scale: f32,
    pub surface_enter_offset_y_pt: f32,
    pub surface_enter_blur_pt: f32,
    pub bead_size_pt: f32,
    pub keycap_size_pt: f32,
    pub keycap_corner_radius_pt: f32,
    // Mobile Nimvo geometry tokens (Section 2.4)
    pub radius_deck_top_portrait_pt: f32,
    pub radius_deck_top_clamshell_pt: f32,
    pub radius_keywell_portrait_pt: f32,
    pub radius_keywell_clamshell_pt: f32,
    pub radius_keycap_portrait_pt: f32,
    pub radius_keycap_clamshell_pt: f32,
    pub radius_keycap_fn_pt: f32,
    pub gap_key_portrait_h_pt: f32,
    pub gap_key_portrait_v_pt: f32,
    pub gap_key_clamshell_h_pt: f32,
    pub gap_key_clamshell_v_pt: f32,
    pub gap_capsules_phone_pt: f32,
    pub gap_capsules_tablet_pt: f32,
    pub height_hotbar_compact_pt: f32,
    pub height_hotbar_tablet_pt: f32,
    pub height_accessory_bar_pt: f32,
    pub gutter_hinge_crease_pt: f32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusThemePalette {
    pub name: String,
    pub is_dark: bool,
    pub background: String,
    pub foreground: String,
    pub cursor: String,
    pub selection: String,
    pub ansi_palette: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct MeniscusTokens {
    pub version: String,
    pub motion: MeniscusMotionTokens,
    pub tones_dark: MeniscusToneTokens,
    pub tones_light: MeniscusToneTokens,
    pub materials_dark: MeniscusMaterialPalette,
    pub materials_light: MeniscusMaterialPalette,
    pub typography: MeniscusTypographyTokens,
    pub surfaces: MeniscusSurfaceTokens,
    pub built_in_themes: Vec<MeniscusThemePalette>,
}
