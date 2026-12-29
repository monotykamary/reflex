//! Reflex KeyDeck — Nimvo × Meniscus Virtual Keyboard engine (`docs/mobile-nimvo-ux-spec.md` Section 3)
//! backed directly by the formally proven `KeyboardModifiers` state machine.
//!
//! Provides:
//! - Layout A: Compact Portrait 5-row Mac layout (`11` dual-legend number/symbol keys,
//!   corner-flicks, spacebar 4-way arrows).
//! - Layout B: Full 6-row Clamshell / Duo / iPad Mac layout with 13-key Row 0 Mac Media/Fn strip
//!   (toggles to `F1..F12` under `fn`), dual-legend number/symbol keys, and half-height inverted-T arrows.
//! - Layout C: Dedicated Symbol / F-key / Nav layer (Layer 2) + standalone Function pad.
//! - Frontmost-app & agent-harness contextual shortcut presets (`>_`, Claude, Safari, Finder, VS Code, Xcode).
//! - Dual output encoder: Terminal ANSI / Kitty CSI-u (`CSI 13;<mod>u`) + Remote Desktop USB HID chords.
//! - Predictive text & CLI/code completion engine ported from `frontend/src/keyboard/prediction.ts`.

use crate::machines::{KeyboardModifiers, ModEvent};
use reflex_wire::{
    AppShortcutSpec, EncodedKeyEvent, FrontmostAppShortcuts, KeyAlternateSpec, KeyPrediction,
    KeyboardKeySpec, KeyboardLayoutPreset, KeyboardLayoutSpec, KeyboardOutputMode, KeyboardRowSpec,
    ModifierKind, ModifierMode, ModifierSnapshot, ShortcutStep, SpecialKeyAction,
};
use std::collections::HashMap;

const ESC: &str = "\x1b";
const TAB: &str = "\t";
const BACKSPACE: &str = "\x7f";
const CR: &str = "\r";

const HISTORY_MAX_LEN: usize = 48;
const SESSION_VOCAB_MAX: usize = 96;

const COMMON_WORDS: &[&str] = &[
    "the", "and", "for", "that", "this", "with", "from", "have", "not", "but", "you", "can",
    "all", "are", "was", "were", "will", "would", "should", "could", "git", "bun", "npm", "npx",
    "pnpm", "yarn", "node", "python", "pytest", "cargo", "swift", "make", "docker", "kubectl",
    "ssh", "scp", "curl", "grep", "find", "status", "commit", "push", "pull", "diff", "checkout",
    "branch", "stash", "log", "merge", "rebase", "add", "remove", "test", "build", "run", "dev",
    "start", "stop", "restart", "check", "lint", "fix", "clean", "install", "update", "upgrade",
    "deploy", "help", "version", "clear", "exit", "quit", "const", "let", "var", "function",
    "return", "async", "await", "import", "export", "class", "interface", "type", "struct",
    "enum", "impl", "def", "pub", "true", "false", "null", "undefined", "void", "string",
    "number", "boolean", "array", "object", "map", "set", "promise", "error", "result", "value",
    "src", "lib", "bin", "docs", "web", "app", "daemon", "scripts", "tests", "config", "json",
    "yaml", "toml", "claude", "codex", "agy", "reflex", "herdr", "voxl", "gcloud", "boat", "instabox", "tmux",
    "vim", "nvim", "echo", "cat", "mkdir", "chmod", "kill", "env", "pwd", "sed", "awk",
];

const CLI_FLAGS: &[&str] = &[
    "help", "version", "all", "fix", "force", "check", "watch", "verbose", "quiet", "json",
    "stat", "oneline", "cached", "staged", "no-edit", "dry-run", "out", "port", "host", "filter",
    "env", "name", "file", "dir", "path", "branch", "delete", "list", "status", "diff", "log",
    "init", "open", "close", "reset", "clean", "amend", "hard", "soft", "rebase", "message",
    "keep", "release", "target", "features",
];

const SLASH_CMDS: &[&str] = &[
    "plan", "compact", "goal", "help", "clear", "model", "status", "diff", "review", "exit",
    "quit", "init", "mcp", "cost", "resume", "swarm", "src", "core", "daemon", "app", "android",
    "frontend", "docs", "scripts",
];

const DOT_TOKENS: &[&str] = &[
    "rs", "ts", "tsx", "swift", "kt", "py", "go", "md", "json", "yaml", "toml", "sh", "txt",
    "log", "env", "lock", "map", "filter", "trim", "split", "join", "push", "pop", "len",
];

fn subcommands(cmd: &str) -> &'static [&'static str] {
    match cmd {
        "git" => &[
            "status", "commit", "push", "pull", "diff", "checkout", "branch", "add", "log",
            "stash", "merge", "rebase", "fetch", "show", "reset", "switch", "restore", "tag",
            "clone", "init",
        ],
        "cargo" => &[
            "test", "build", "run", "check", "clippy", "fmt", "add", "clean", "bench", "doc",
        ],
        "bun" => &["test", "run", "install", "build", "dev", "add", "remove", "check", "x"],
        "npm" | "pnpm" | "yarn" => &["run", "test", "install", "build", "dev", "add", "exec"],
        "docker" => &["ps", "logs", "exec", "build", "run", "compose", "up", "down", "stop"],
        "kubectl" => &["get", "describe", "logs", "exec", "apply", "delete", "rollout"],
        "swift" => &["build", "test", "run", "package"],
        "reflex" => &["status", "start", "stop", "restart", "logs", "pair"],
        "gcloud" => &[
            "compute", "auth", "config", "projects", "ssh", "instances", "images", "storage",
        ],
        "boat" => &[
            "new", "ssh", "ls", "delete", "stop", "resume", "snapshot", "extend", "info",
        ],
        "instabox" => &[
            "create", "ssh", "exec", "ls", "rm", "push", "pull", "pause", "resume", "snapshot",
        ],
        "ovnfs" => &["new", "ls", "diff", "land", "apply", "pull", "snap", "fork", "rm"],
        _ => &[],
    }
}

fn is_on(mode: ModifierMode) -> bool {
    mode != ModifierMode::Idle
}

/// Predictive shell/code text model for tap-zone expansion and candidate chips.
#[derive(Debug, Default, Clone)]
pub struct KeyboardPredictor {
    history: String,
    session_vocab: HashMap<String, (u32, u64)>,
    vocab_seq: u64,
}

impl KeyboardPredictor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn history(&self) -> &str {
        &self.history
    }

    pub fn reset(&mut self) {
        self.history.clear();
        self.session_vocab.clear();
        self.vocab_seq = 0;
    }

    fn learn_token(&mut self, raw: &str) {
        if raw.len() < 2 || raw.len() > 32 {
            return;
        }
        let lower = raw.to_ascii_lowercase();
        if !lower.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return;
        }
        self.vocab_seq += 1;
        let seq = self.vocab_seq;
        if let Some(entry) = self.session_vocab.get_mut(&lower) {
            entry.0 = (entry.0 + 1).min(20);
            entry.1 = seq;
            return;
        }
        if self.session_vocab.len() >= SESSION_VOCAB_MAX {
            if let Some(oldest) = self
                .session_vocab
                .iter()
                .min_by_key(|(_, (_, s))| *s)
                .map(|(k, _)| k.clone())
            {
                self.session_vocab.remove(&oldest);
            }
        }
        self.session_vocab.insert(lower, (1, seq));
    }

    fn commit_trailing_token(&mut self) {
        let tok: String = self
            .history
            .chars()
            .rev()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        if tok.len() >= 2 {
            self.learn_token(&tok);
        }
    }

    pub fn record_output(&mut self, seq: &str, mods: &ModifierSnapshot) {
        if seq.is_empty() {
            return;
        }
        if is_on(mods.control)
            || is_on(mods.option_alt)
            || is_on(mods.command_meta)
            || is_on(mods.function)
        {
            self.history.clear();
            return;
        }
        if seq == CR || seq == "\n" || seq == TAB {
            self.commit_trailing_token();
            self.history.clear();
            return;
        }
        let mut chars = seq.chars();
        if let (Some(ch), None) = (chars.next(), chars.next()) {
            if (' '..='~').contains(&ch) {
                if !ch.is_ascii_alphanumeric() {
                    self.commit_trailing_token();
                }
                self.history.push(ch);
                if self.history.len() > HISTORY_MAX_LEN {
                    let drop_n = self.history.len() - HISTORY_MAX_LEN;
                    self.history.drain(..drop_n);
                }
                return;
            }
        }
        self.history.clear();
    }

    pub fn record_backspace(&mut self, mods: &ModifierSnapshot) {
        if is_on(mods.function) {
            return;
        }
        if is_on(mods.command_meta) {
            self.history.clear();
            return;
        }
        if is_on(mods.option_alt) {
            while self.history.ends_with(' ') {
                self.history.pop();
            }
            while self.history.chars().last().is_some_and(|c| !c.is_whitespace()) {
                self.history.pop();
            }
            return;
        }
        self.history.pop();
    }

    pub fn predict(&self, limit: usize) -> Vec<KeyPrediction> {
        if limit == 0 {
            return Vec::new();
        }
        let bytes = self.history.as_bytes();
        let len = bytes.len();
        let mut tok_start = len;
        while tok_start > 0 && bytes[tok_start - 1].is_ascii_alphanumeric() {
            tok_start -= 1;
        }
        let tok = self.history[tok_start..].to_ascii_lowercase();
        let delim = if tok_start > 0 {
            bytes[tok_start - 1] as char
        } else {
            '\0'
        };
        let prev_delim = if tok_start > 1 {
            bytes[tok_start - 2] as char
        } else {
            '\0'
        };

        let mut prev_word = String::new();
        if delim == ' ' {
            let mut w_end = tok_start - 1;
            while w_end > 0 && bytes[w_end - 1] == b' ' {
                w_end -= 1;
            }
            let mut w_start = w_end;
            while w_start > 0
                && (bytes[w_start - 1].is_ascii_alphanumeric()
                    || bytes[w_start - 1] == b'_'
                    || bytes[w_start - 1] == b'-')
            {
                w_start -= 1;
            }
            prev_word = self.history[w_start..w_end].to_ascii_lowercase();
        }

        let mut scores: HashMap<String, f32> = HashMap::new();
        let mut add_words = |words: &[&str], weight: f32| {
            for (idx, w) in words.iter().enumerate() {
                if !tok.is_empty() && !w.starts_with(&tok) {
                    continue;
                }
                if *w == tok {
                    continue;
                }
                let score = weight / (1.0 + 0.02 * idx as f32);
                *scores.entry((*w).to_string()).or_insert(0.0) += score;
            }
        };

        if delim == '-' && prev_delim == '-' {
            add_words(CLI_FLAGS, 3.2);
        } else if delim == '/' {
            add_words(SLASH_CMDS, 2.8);
        } else if delim == '.' {
            add_words(DOT_TOKENS, 2.8);
        } else if !prev_word.is_empty() && !subcommands(&prev_word).is_empty() {
            add_words(subcommands(&prev_word), 3.8);
        } else if !tok.is_empty() {
            add_words(COMMON_WORDS, 3.0);
        }

        if !tok.is_empty() {
            for (word, (count, _)) in &self.session_vocab {
                if word.starts_with(&tok) && word != &tok {
                    let boost = 2.6 + (*count as f32 * 0.4).min(2.0);
                    *scores.entry(word.clone()).or_insert(0.0) += boost;
                }
            }
        }

        let mut out: Vec<KeyPrediction> = scores
            .into_iter()
            .map(|(token, score)| KeyPrediction {
                token,
                score,
                is_word_completion: true,
            })
            .collect();
        out.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.token.cmp(&b.token))
        });
        out.truncate(limit);
        out
    }
}

/// Unified Reflex KeyDeck engine combining layouts, formally verified
/// `KeyboardModifiers`, dual Terminal ANSI + Remote Desktop HID encoding,
/// frontmost-app shortcut bars, and predictive completions.
pub struct VirtualKeyboardEngine {
    modifiers: KeyboardModifiers,
    predictor: KeyboardPredictor,
    output_mode: KeyboardOutputMode,
}

impl Default for VirtualKeyboardEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualKeyboardEngine {
    pub fn new() -> Self {
        Self {
            modifiers: KeyboardModifiers::fresh(),
            predictor: KeyboardPredictor::new(),
            output_mode: KeyboardOutputMode::TerminalAnsi,
        }
    }

    pub fn output_mode(&self) -> KeyboardOutputMode {
        self.output_mode
    }

    pub fn set_output_mode(&mut self, mode: KeyboardOutputMode) {
        self.output_mode = mode;
    }

    pub fn modifiers(&self) -> ModifierSnapshot {
        self.modifiers.snapshot()
    }

    pub fn tap_modifier(&mut self, kind: ModifierKind) -> ModifierSnapshot {
        let ev = match kind {
            ModifierKind::Control => ModEvent::TapCtrl,
            ModifierKind::OptionAlt => ModEvent::TapAlt,
            ModifierKind::CommandMeta => ModEvent::TapCmd,
            ModifierKind::Shift => ModEvent::TapShift,
            ModifierKind::Function => ModEvent::TapFn,
        };
        self.modifiers.apply(ev);
        self.modifiers.snapshot()
    }

    pub fn hold_shift(&mut self) -> ModifierSnapshot {
        self.modifiers.apply(ModEvent::HoldShift);
        self.modifiers.snapshot()
    }

    pub fn toggle_caps(&mut self) -> ModifierSnapshot {
        self.modifiers.apply(ModEvent::ToggleCaps);
        self.modifiers.snapshot()
    }

    pub fn on_blur(&mut self) -> ModifierSnapshot {
        self.modifiers.apply(ModEvent::Blur);
        self.modifiers.snapshot()
    }

    pub fn on_disconnect(&mut self) -> ModifierSnapshot {
        self.modifiers.apply(ModEvent::Disconnect);
        self.predictor.reset();
        self.modifiers.snapshot()
    }

    pub fn predictions(&self, limit: usize) -> Vec<KeyPrediction> {
        self.predictor.predict(limit)
    }

    pub fn history(&self) -> &str {
        self.predictor.history()
    }

    pub fn encode_char(&mut self, ch: &str, _kitty_flags: u32) -> EncodedKeyEvent {
        let before = self.modifiers.snapshot();
        let effective_shift = is_on(before.shift)
            ^ (before.caps_lock && ch.len() == 1 && ch.as_bytes()[0].is_ascii_alphabetic());

        let active_ctrl = is_on(before.control);
        let active_meta = is_on(before.option_alt) || is_on(before.command_meta);

        let mut base = ch.to_string();
        if active_ctrl && base.len() == 1 {
            let b = base.as_bytes()[0];
            if b.is_ascii_alphabetic() {
                base = ((b & 0x1f) as char).to_string();
            } else {
                base = match b {
                    b'[' | b'3' => ESC.to_string(),
                    b'\\' | b'4' => "\x1c".to_string(),
                    b']' | b'5' => "\x1d".to_string(),
                    b'^' | b'6' => "\x1e".to_string(),
                    b'_' | b'/' | b'7' => "\x1f".to_string(),
                    b' ' => "\x00".to_string(),
                    _ => base,
                };
            }
        } else if effective_shift && base.len() == 1 {
            base = apply_us_shift(base.as_bytes()[0]);
        }

        let vt100_sequence = if active_meta {
            format!("{ESC}{base}")
        } else {
            base
        };

        let hid_usage = char_to_hid_usage(ch);
        let hid_modifiers = snapshot_to_hid_mask(&before, effective_shift);

        self.predictor.record_output(&vt100_sequence, &before);
        self.modifiers.apply(ModEvent::EmitChord);

        EncodedKeyEvent {
            vt100_sequence,
            hid_usage,
            hid_modifiers,
            output_mode: self.output_mode,
            modifiers_after: self.modifiers.snapshot(),
        }
    }

    pub fn encode_special(&mut self, action: SpecialKeyAction, kitty_flags: u32) -> EncodedKeyEvent {
        match action {
            SpecialKeyAction::Shift => {
                let after = self.tap_modifier(ModifierKind::Shift);
                return self.mod_only_event(0xE1, after);
            }
            SpecialKeyAction::Control => {
                let after = self.tap_modifier(ModifierKind::Control);
                return self.mod_only_event(0xE0, after);
            }
            SpecialKeyAction::OptionAlt => {
                let after = self.tap_modifier(ModifierKind::OptionAlt);
                return self.mod_only_event(0xE2, after);
            }
            SpecialKeyAction::CommandMeta => {
                let after = self.tap_modifier(ModifierKind::CommandMeta);
                return self.mod_only_event(0xE3, after);
            }
            SpecialKeyAction::Function => {
                let after = self.tap_modifier(ModifierKind::Function);
                return self.mod_only_event(0, after);
            }
            SpecialKeyAction::CapsLock => {
                let after = self.toggle_caps();
                return self.mod_only_event(0x39, after);
            }
            SpecialKeyAction::SymbolLayerToggle
            | SpecialKeyAction::AlphaLayerToggle
            | SpecialKeyAction::AttachImage
            | SpecialKeyAction::KeyboardSettings
            | SpecialKeyAction::Dismiss => {
                let cur = self.modifiers.snapshot();
                return self.mod_only_event(0, cur);
            }
            _ => {}
        }

        let before = self.modifiers.snapshot();
        let fn_active = is_on(before.function);

        // When `fn` is active on Clamshell Row 0 media keys, emit F1–F12!
        let (vt100_sequence, hid_usage, hid_modifiers) = match action {
            SpecialKeyAction::BrightnessDown if fn_active => ("\x1bOP".into(), 0x3A, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::BrightnessUp if fn_active => ("\x1bOQ".into(), 0x3B, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::MissionControl if fn_active => ("\x1bOR".into(), 0x3C, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::Spotlight if fn_active => ("\x1bOS".into(), 0x3D, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::Dictation if fn_active => ("\x1b[15~".into(), 0x3E, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::FocusDnd if fn_active => ("\x1b[17~".into(), 0x3F, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::MediaPrevious if fn_active => ("\x1b[18~".into(), 0x40, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::MediaPlayPause if fn_active => ("\x1b[19~".into(), 0x41, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::MediaNext if fn_active => ("\x1b[20~".into(), 0x42, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::VolumeMute if fn_active => ("\x1b[21~".into(), 0x43, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::VolumeDown if fn_active => ("\x1b[23~".into(), 0x44, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::VolumeUp if fn_active => ("\x1b[24~".into(), 0x45, snapshot_to_hid_mask(&before, is_on(before.shift))),
            // Non-fn Row 0 macOS media/system actions (Section 3.3)
            SpecialKeyAction::MissionControl => (String::new(), 0x52, 0x01), // ⌃↑
            SpecialKeyAction::Spotlight => (String::new(), 0x2C, 0x08),      // ⌘Space
            SpecialKeyAction::VolumeMute => (String::new(), 0x7F, 0),
            SpecialKeyAction::VolumeUp => (String::new(), 0x80, 0),
            SpecialKeyAction::VolumeDown => (String::new(), 0x81, 0),
            SpecialKeyAction::BrightnessDown
            | SpecialKeyAction::BrightnessUp
            | SpecialKeyAction::Dictation
            | SpecialKeyAction::FocusDnd
            | SpecialKeyAction::MediaPrevious
            | SpecialKeyAction::MediaPlayPause
            | SpecialKeyAction::MediaNext => (String::new(), special_to_hid_usage(action), 0),
            SpecialKeyAction::Enter => {
                let has_mod = is_on(before.shift)
                    || is_on(before.option_alt)
                    || is_on(before.control)
                    || is_on(before.command_meta);
                let seq = if has_mod && (kitty_flags & 1) != 0 {
                    let mut m = 1u8;
                    if is_on(before.shift) {
                        m += 1;
                    }
                    if is_on(before.option_alt) {
                        m += 2;
                    }
                    if is_on(before.control) {
                        m += 4;
                    }
                    if is_on(before.command_meta) {
                        m += 8;
                    }
                    format!("{ESC}[13;{m}u")
                } else if is_on(before.shift)
                    || is_on(before.option_alt)
                    || is_on(before.command_meta)
                {
                    format!("{ESC}{CR}")
                } else {
                    CR.to_string()
                };
                (seq, 0x28, snapshot_to_hid_mask(&before, is_on(before.shift)))
            }
            SpecialKeyAction::Backspace => {
                let seq = if fn_active {
                    format!("{ESC}[3~")
                } else if is_on(before.command_meta) {
                    "\x15".to_string()
                } else if is_on(before.option_alt) {
                    format!("{ESC}{BACKSPACE}")
                } else {
                    BACKSPACE.to_string()
                };
                let usage = if fn_active { 0x4C } else { 0x2A };
                (seq, usage, snapshot_to_hid_mask(&before, is_on(before.shift)))
            }
            SpecialKeyAction::ForwardDelete => (format!("{ESC}[3~"), 0x4C, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::Tab => {
                let seq = if is_on(before.shift) {
                    format!("{ESC}[Z")
                } else {
                    TAB.to_string()
                };
                (seq, 0x2B, snapshot_to_hid_mask(&before, is_on(before.shift)))
            }
            SpecialKeyAction::Escape => (ESC.to_string(), 0x29, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::ArrowUp => {
                let seq = if fn_active {
                    format!("{ESC}[5~")
                } else if is_on(before.command_meta) {
                    "\x01".to_string()
                } else {
                    format!("{ESC}[A")
                };
                (seq, if fn_active { 0x4B } else { 0x52 }, snapshot_to_hid_mask(&before, is_on(before.shift)))
            }
            SpecialKeyAction::ArrowDown => {
                let seq = if fn_active {
                    format!("{ESC}[6~")
                } else if is_on(before.command_meta) {
                    "\x05".to_string()
                } else {
                    format!("{ESC}[B")
                };
                (seq, if fn_active { 0x4E } else { 0x51 }, snapshot_to_hid_mask(&before, is_on(before.shift)))
            }
            SpecialKeyAction::ArrowRight => {
                let seq = if fn_active {
                    format!("{ESC}[F")
                } else if is_on(before.command_meta) {
                    "\x05".to_string()
                } else if is_on(before.option_alt) || is_on(before.control) {
                    format!("{ESC}f")
                } else {
                    format!("{ESC}[C")
                };
                (seq, if fn_active { 0x4D } else { 0x4F }, snapshot_to_hid_mask(&before, is_on(before.shift)))
            }
            SpecialKeyAction::ArrowLeft => {
                let seq = if fn_active {
                    format!("{ESC}[H")
                } else if is_on(before.command_meta) {
                    "\x01".to_string()
                } else if is_on(before.option_alt) || is_on(before.control) {
                    format!("{ESC}b")
                } else {
                    format!("{ESC}[D")
                };
                (seq, if fn_active { 0x4A } else { 0x50 }, snapshot_to_hid_mask(&before, is_on(before.shift)))
            }
            SpecialKeyAction::Home => (format!("{ESC}[H"), 0x4A, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::End => (format!("{ESC}[F"), 0x4D, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::PageUp => (format!("{ESC}[5~"), 0x4B, snapshot_to_hid_mask(&before, is_on(before.shift))),
            SpecialKeyAction::PageDown => (format!("{ESC}[6~"), 0x4E, snapshot_to_hid_mask(&before, is_on(before.shift))),
            _ => (String::new(), 0, 0),
        };

        if action == SpecialKeyAction::Backspace {
            self.predictor.record_backspace(&before);
        } else {
            self.predictor.record_output(&vt100_sequence, &before);
        }

        self.modifiers.apply(ModEvent::EmitChord);
        EncodedKeyEvent {
            vt100_sequence,
            hid_usage,
            hid_modifiers,
            output_mode: self.output_mode,
            modifiers_after: self.modifiers.snapshot(),
        }
    }

    fn mod_only_event(&self, hid_usage: u16, after: ModifierSnapshot) -> EncodedKeyEvent {
        EncodedKeyEvent {
            vt100_sequence: String::new(),
            hid_usage,
            hid_modifiers: snapshot_to_hid_mask(&after, is_on(after.shift)),
            output_mode: self.output_mode,
            modifiers_after: after,
        }
    }

    pub fn layout(preset: KeyboardLayoutPreset) -> KeyboardLayoutSpec {
        build_layout(preset)
    }

    /// Returns the frontmost macOS app or Reflex agent harness contextual shortcut bar (Section 3.5).
    pub fn frontmost_app_shortcuts(app_or_harness: &str) -> FrontmostAppShortcuts {
        let lower = app_or_harness.to_ascii_lowercase();
        let cmd = |id: &str, glyph: &str, key: &str| AppShortcutSpec {
            id: id.into(),
            label: glyph.into(),
            glyph: glyph.into(),
            steps: vec![ShortcutStep {
                key: key.into(),
                special: None,
                control: false,
                option_alt: false,
                shift: false,
                command_meta: true,
                function: false,
            }],
        };

        if lower.contains("claude") || lower.contains("codex") || lower.contains("agy") {
            FrontmostAppShortcuts {
                app_id: lower,
                display_name: "Agent".into(),
                icon_token: "agent".into(),
                primary_shortcuts: vec![
                    AppShortcutSpec {
                        id: "clear".into(),
                        label: "/clear".into(),
                        glyph: "/clear".into(),
                        steps: vec![ShortcutStep {
                            key: "/clear\r".into(),
                            special: None,
                            control: false,
                            option_alt: false,
                            shift: false,
                            command_meta: false,
                            function: false,
                        }],
                    },
                    AppShortcutSpec {
                        id: "shift-tab".into(),
                        label: "⇧Tab".into(),
                        glyph: "⇧⇥".into(),
                        steps: vec![ShortcutStep {
                            key: String::new(),
                            special: Some(SpecialKeyAction::Tab),
                            control: false,
                            option_alt: false,
                            shift: true,
                            command_meta: false,
                            function: false,
                        }],
                    },
                    AppShortcutSpec {
                        id: "esc".into(),
                        label: "Esc".into(),
                        glyph: "⎋".into(),
                        steps: vec![ShortcutStep {
                            key: String::new(),
                            special: Some(SpecialKeyAction::Escape),
                            control: false,
                            option_alt: false,
                            shift: false,
                            command_meta: false,
                            function: false,
                        }],
                    },
                ],
                overflow_shortcuts: vec![AppShortcutSpec {
                    id: "ctrl-c".into(),
                    label: "⌃C".into(),
                    glyph: "⌃C".into(),
                    steps: vec![ShortcutStep {
                        key: "c".into(),
                        special: None,
                        control: true,
                        option_alt: false,
                        shift: false,
                        command_meta: false,
                        function: false,
                    }],
                }],
            }
        } else if lower.contains("safari") || lower.contains("chrome") || lower.contains("arc") {
            FrontmostAppShortcuts {
                app_id: lower,
                display_name: "Browser".into(),
                icon_token: "globe".into(),
                primary_shortcuts: vec![
                    cmd("url", "⌘L", "l"),
                    cmd("reload", "⌘R", "r"),
                    cmd("back", "⌘[", "["),
                ],
                overflow_shortcuts: vec![cmd("new-tab", "⌘T", "t"), cmd("close-tab", "⌘W", "w")],
            }
        } else if lower.contains("finder") {
            FrontmostAppShortcuts {
                app_id: "com.apple.finder".into(),
                display_name: "Finder".into(),
                icon_token: "folder".into(),
                primary_shortcuts: vec![
                    cmd("new-win", "⌘N", "n"),
                    AppShortcutSpec {
                        id: "trash".into(),
                        label: "⌘⌫".into(),
                        glyph: "⌘⌫".into(),
                        steps: vec![ShortcutStep {
                            key: String::new(),
                            special: Some(SpecialKeyAction::Backspace),
                            control: false,
                            option_alt: false,
                            shift: false,
                            command_meta: true,
                            function: false,
                        }],
                    },
                    AppShortcutSpec {
                        id: "quicklook".into(),
                        label: "Space".into(),
                        glyph: "␣".into(),
                        steps: vec![ShortcutStep {
                            key: " ".into(),
                            special: None,
                            control: false,
                            option_alt: false,
                            shift: false,
                            command_meta: false,
                            function: false,
                        }],
                    },
                ],
                overflow_shortcuts: vec![cmd("info", "⌘I", "i"), cmd("go", "⌘⇧G", "g")],
            }
        } else if lower.contains("code") || lower.contains("cursor") {
            FrontmostAppShortcuts {
                app_id: lower,
                display_name: "Code".into(),
                icon_token: "code".into(),
                primary_shortcuts: vec![
                    cmd("quick-open", "⌘P", "p"),
                    AppShortcutSpec {
                        id: "palette".into(),
                        label: "⌘⇧P".into(),
                        glyph: "⌘⇧P".into(),
                        steps: vec![ShortcutStep {
                            key: "p".into(),
                            special: None,
                            control: false,
                            option_alt: false,
                            shift: true,
                            command_meta: true,
                            function: false,
                        }],
                    },
                    cmd("save", "⌘S", "s"),
                ],
                overflow_shortcuts: vec![cmd("term", "⌃`", "`"), cmd("find", "⌘F", "f")],
            }
        } else {
            // Default: Terminal / Ghostty (`>_ | ⌘T | ⌘W | ⌘K`) per Section 3.5
            FrontmostAppShortcuts {
                app_id: if lower.is_empty() {
                    "terminal".into()
                } else {
                    lower
                },
                display_name: "Terminal".into(),
                icon_token: "terminal".into(),
                primary_shortcuts: vec![
                    cmd("new-tab", "⌘T", "t"),
                    cmd("close-tab", "⌘W", "w"),
                    cmd("clear", "⌘K", "k"),
                ],
                overflow_shortcuts: vec![cmd("find", "⌘F", "f"), cmd("paste", "⌘V", "v")],
            }
        }
    }
}

fn apply_us_shift(b: u8) -> String {
    let shifted = match b {
        b'a'..=b'z' => b.to_ascii_uppercase(),
        b'`' => b'~',
        b'1' => b'!',
        b'2' => b'@',
        b'3' => b'#',
        b'4' => b'$',
        b'5' => b'%',
        b'6' => b'^',
        b'7' => b'&',
        b'8' => b'*',
        b'9' => b'(',
        b'0' => b')',
        b'-' => b'_',
        b'=' => b'+',
        b'[' => b'{',
        b']' => b'}',
        b'\\' => b'|',
        b';' => b':',
        b'\'' => b'"',
        b',' => b'<',
        b'.' => b'>',
        b'/' => b'?',
        other => other,
    };
    (shifted as char).to_string()
}

fn snapshot_to_hid_mask(mods: &ModifierSnapshot, effective_shift: bool) -> u8 {
    let mut mask = 0u8;
    if is_on(mods.control) {
        mask |= 0x01;
    }
    if effective_shift {
        mask |= 0x02;
    }
    if is_on(mods.option_alt) {
        mask |= 0x04;
    }
    if is_on(mods.command_meta) {
        mask |= 0x08;
    }
    mask
}

fn char_to_hid_usage(ch: &str) -> u16 {
    let mut bytes = ch.bytes();
    let Some(b) = bytes.next() else {
        return 0;
    };
    if bytes.next().is_some() {
        return 0;
    }
    match b.to_ascii_lowercase() {
        b'a'..=b'z' => 0x04 + u16::from(b.to_ascii_lowercase() - b'a'),
        b'1'..=b'9' => 0x1E + u16::from(b - b'1'),
        b'0' => 0x27,
        b' ' => 0x2C,
        b'-' | b'_' => 0x2D,
        b'=' | b'+' => 0x2E,
        b'[' | b'{' => 0x2F,
        b']' | b'}' => 0x30,
        b'\\' | b'|' => 0x31,
        b';' | b':' => 0x33,
        b'\'' | b'"' => 0x34,
        b'`' | b'~' => 0x35,
        b',' | b'<' => 0x36,
        b'.' | b'>' => 0x37,
        b'/' | b'?' => 0x38,
        _ => 0,
    }
}

fn special_to_hid_usage(action: SpecialKeyAction) -> u16 {
    match action {
        SpecialKeyAction::Enter => 0x28,
        SpecialKeyAction::Escape => 0x29,
        SpecialKeyAction::Backspace => 0x2A,
        SpecialKeyAction::Tab => 0x2B,
        SpecialKeyAction::CapsLock => 0x39,
        SpecialKeyAction::Home => 0x4A,
        SpecialKeyAction::PageUp => 0x4B,
        SpecialKeyAction::ForwardDelete => 0x4C,
        SpecialKeyAction::End => 0x4D,
        SpecialKeyAction::PageDown => 0x4E,
        SpecialKeyAction::ArrowRight => 0x4F,
        SpecialKeyAction::ArrowLeft => 0x50,
        SpecialKeyAction::ArrowDown => 0x51,
        SpecialKeyAction::ArrowUp => 0x52,
        SpecialKeyAction::VolumeMute => 0x7F,
        SpecialKeyAction::VolumeUp => 0x80,
        SpecialKeyAction::VolumeDown => 0x81,
        _ => 0,
    }
}

fn alt(direction: &str, label: &str, output: &str, special: Option<SpecialKeyAction>) -> KeyAlternateSpec {
    KeyAlternateSpec {
        direction: direction.to_string(),
        label: label.to_string(),
        output: output.to_string(),
        special,
    }
}

fn char_key(
    id: &str,
    label: &str,
    secondary_label: Option<&str>,
    grow: f32,
    alternates: Vec<KeyAlternateSpec>,
) -> KeyboardKeySpec {
    KeyboardKeySpec {
        id: id.to_string(),
        label: label.to_string(),
        secondary_label: secondary_label.map(ToString::to_string),
        fn_label: None,
        output: label.to_string(),
        fn_output: None,
        special: None,
        is_modifier: false,
        grow,
        height_scale: 1.0,
        inverted_t_up_down: false,
        alternates,
    }
}

fn special_key(
    id: &str,
    label: &str,
    action: SpecialKeyAction,
    is_modifier: bool,
    grow: f32,
    alternates: Vec<KeyAlternateSpec>,
) -> KeyboardKeySpec {
    KeyboardKeySpec {
        id: id.to_string(),
        label: label.to_string(),
        secondary_label: None,
        fn_label: None,
        output: String::new(),
        fn_output: None,
        special: Some(action),
        is_modifier,
        grow,
        height_scale: 1.0,
        inverted_t_up_down: false,
        alternates,
    }
}

fn media_fn_key(
    id: &str,
    media_label: &str,
    fn_label: &str,
    fn_output: &str,
    action: SpecialKeyAction,
    grow: f32,
) -> KeyboardKeySpec {
    KeyboardKeySpec {
        id: id.to_string(),
        label: media_label.to_string(),
        secondary_label: None,
        fn_label: Some(fn_label.to_string()),
        output: String::new(),
        fn_output: Some(fn_output.to_string()),
        special: Some(action),
        is_modifier: true,
        grow,
        height_scale: 0.68,
        inverted_t_up_down: false,
        alternates: vec![],
    }
}

fn build_layout(preset: KeyboardLayoutPreset) -> KeyboardLayoutSpec {
    match preset {
        // Section 3.2: Exact 5-row Compact Portrait Mac layout
        KeyboardLayoutPreset::CompactPortrait => KeyboardLayoutSpec {
            preset,
            rows: vec![
                // Row 1 (11 dual-legend keys, 1.0u each = 11.0u)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        char_key("grave", "`", Some("~"), 1.0, vec![alt("s", "~", "~", None)]),
                        char_key("1", "1", Some("!"), 1.0, vec![alt("s", "!", "!", None)]),
                        char_key("2", "2", Some("@"), 1.0, vec![alt("s", "@", "@", None)]),
                        char_key("3", "3", Some("#"), 1.0, vec![alt("s", "#", "#", None)]),
                        char_key("4", "4", Some("$"), 1.0, vec![alt("s", "$", "$", None)]),
                        char_key("5", "5", Some("%"), 1.0, vec![alt("s", "%", "%", None)]),
                        char_key("6", "6", Some("^"), 1.0, vec![alt("s", "^", "^", None)]),
                        char_key("7", "7", Some("&"), 1.0, vec![alt("s", "&", "&", None)]),
                        char_key("8", "8", Some("*"), 1.0, vec![alt("s", "*", "*", None)]),
                        char_key("9", "9", Some("("), 1.0, vec![alt("se", "-", "-", None), alt("nw", "_", "_", None)]),
                        char_key("0", "0", Some(")"), 1.0, vec![alt("se", "=", "=", None), alt("nw", "+", "+", None)]),
                    ],
                },
                // Row 2 (11 keys, 1.0u each = 11.0u): ⇥ q w e r t y u i o p
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("tab", "⇥", SpecialKeyAction::Tab, true, 1.0, vec![]),
                        char_key("q", "q", Some("Q"), 1.0, vec![]),
                        char_key("w", "w", Some("W"), 1.0, vec![]),
                        char_key("e", "e", Some("E"), 1.0, vec![]),
                        char_key("r", "r", Some("R"), 1.0, vec![]),
                        char_key("t", "t", Some("T"), 1.0, vec![]),
                        char_key("y", "y", Some("Y"), 1.0, vec![]),
                        char_key("u", "u", Some("U"), 1.0, vec![]),
                        char_key("i", "i", Some("I"), 1.0, vec![]),
                        char_key("o", "o", Some("O"), 1.0, vec![alt("sw", "[", "[", None), alt("se", "]", "]", None), alt("nw", "{", "{", None), alt("ne", "}", "}", None)]),
                        char_key("p", "p", Some("P"), 1.0, vec![alt("se", "\\", "\\", None), alt("ne", "|", "|", None)]),
                    ],
                },
                // Row 3 (10 keys = 10.5u): ⇪(1.35) a..k(1.0) l(1.15)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("caps", "⇪", SpecialKeyAction::CapsLock, true, 1.35, vec![]),
                        char_key("a", "a", Some("A"), 1.0, vec![]),
                        char_key("s", "s", Some("S"), 1.0, vec![]),
                        char_key("d", "d", Some("D"), 1.0, vec![]),
                        char_key("f", "f", Some("F"), 1.0, vec![]),
                        char_key("g", "g", Some("G"), 1.0, vec![]),
                        char_key("h", "h", Some("H"), 1.0, vec![]),
                        char_key("j", "j", Some("J"), 1.0, vec![]),
                        char_key("k", "k", Some("K"), 1.0, vec![alt("se", ";", ";", None), alt("ne", ":", ":", None)]),
                        char_key("l", "l", Some("L"), 1.15, vec![alt("se", "'", "'", None), alt("ne", "\"", "\"", None)]),
                    ],
                },
                // Row 4 (10 keys = 10.1u): ⇧(1.35) z..m(1.0) ⌫(1.75)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("shift", "⇧", SpecialKeyAction::Shift, true, 1.35, vec![]),
                        char_key("z", "z", Some("Z"), 1.0, vec![]),
                        char_key("x", "x", Some("X"), 1.0, vec![]),
                        char_key("c", "c", Some("C"), 1.0, vec![]),
                        char_key("v", "v", Some("V"), 1.0, vec![]),
                        char_key("b", "b", Some("B"), 1.0, vec![]),
                        char_key("n", "n", Some("N"), 1.0, vec![alt("sw", ",", ",", None), alt("nw", "<", "<", None)]),
                        char_key("m", "m", Some("M"), 1.0, vec![alt("sw", ".", ".", None), alt("nw", ">", ">", None), alt("se", "/", "/", None), alt("ne", "?", "?", None)]),
                        special_key("backspace", "⌫", SpecialKeyAction::Backspace, true, 1.75, vec![]),
                    ],
                },
                // Row 5 (6 keys = 9.4u): esc(1.05) ^(1.00) ⌥(1.00) ⌘(1.10) U.S.(3.45) return(1.80)
                KeyboardRowSpec {
                    height_scale: 1.05,
                    keys: vec![
                        special_key("esc", "esc", SpecialKeyAction::Escape, true, 1.05, vec![alt("n", "#+=", "", Some(SpecialKeyAction::SymbolLayerToggle))]),
                        special_key("ctrl", "^", SpecialKeyAction::Control, true, 1.0, vec![alt("ne", "fn", "", Some(SpecialKeyAction::Function))]),
                        special_key("alt", "⌥", SpecialKeyAction::OptionAlt, true, 1.0, vec![alt("ne", "123", "", Some(SpecialKeyAction::SymbolLayerToggle))]),
                        special_key("cmd", "⌘", SpecialKeyAction::CommandMeta, true, 1.1, vec![]),
                        KeyboardKeySpec {
                            id: "space".into(),
                            label: "U.S.".into(),
                            secondary_label: None,
                            fn_label: None,
                            output: " ".into(),
                            fn_output: None,
                            special: None,
                            is_modifier: false,
                            grow: 3.45,
                            height_scale: 1.0,
                            inverted_t_up_down: false,
                            alternates: vec![
                                alt("w", "←", "\x1b[D", Some(SpecialKeyAction::ArrowLeft)),
                                alt("n", "↑", "\x1b[A", Some(SpecialKeyAction::ArrowUp)),
                                alt("e", "→", "\x1b[C", Some(SpecialKeyAction::ArrowRight)),
                                alt("s", "↓", "\x1b[B", Some(SpecialKeyAction::ArrowDown)),
                            ],
                        },
                        special_key("enter", "return", SpecialKeyAction::Enter, true, 1.8, vec![alt("se", "⌄", "", Some(SpecialKeyAction::Dismiss))]),
                    ],
                },
            ],
        },

        // Section 3.3: Exact 6-row Full Clamshell / Duo / iPad Mac layout
        KeyboardLayoutPreset::FullSixRowClamshell => KeyboardLayoutSpec {
            preset,
            rows: vec![
                // Row 0: 13-key Mac Media / Function Strip (0.68× height, toggles to F1–F12 under fn)
                KeyboardRowSpec {
                    height_scale: 0.68,
                    keys: vec![
                        KeyboardKeySpec {
                            id: "esc".into(),
                            label: "esc".into(),
                            secondary_label: None,
                            fn_label: Some("esc".into()),
                            output: ESC.into(),
                            fn_output: Some(ESC.into()),
                            special: Some(SpecialKeyAction::Escape),
                            is_modifier: true,
                            grow: 1.15,
                            height_scale: 0.68,
                            inverted_t_up_down: false,
                            alternates: vec![],
                        },
                        media_fn_key("f1", "🔅", "F1", "\x1bOP", SpecialKeyAction::BrightnessDown, 1.0),
                        media_fn_key("f2", "🔆", "F2", "\x1bOQ", SpecialKeyAction::BrightnessUp, 1.0),
                        media_fn_key("f3", "◫", "F3", "\x1bOR", SpecialKeyAction::MissionControl, 1.0),
                        media_fn_key("f4", "🔍", "F4", "\x1bOS", SpecialKeyAction::Spotlight, 1.0),
                        media_fn_key("f5", "🎙", "F5", "\x1b[15~", SpecialKeyAction::Dictation, 1.0),
                        media_fn_key("f6", "🌙", "F6", "\x1b[17~", SpecialKeyAction::FocusDnd, 1.0),
                        media_fn_key("f7", "⏪", "F7", "\x1b[18~", SpecialKeyAction::MediaPrevious, 1.0),
                        media_fn_key("f8", "⏯", "F8", "\x1b[19~", SpecialKeyAction::MediaPlayPause, 1.0),
                        media_fn_key("f9", "⏩", "F9", "\x1b[20~", SpecialKeyAction::MediaNext, 1.0),
                        media_fn_key("f10", "🔇", "F10", "\x1b[21~", SpecialKeyAction::VolumeMute, 1.0),
                        media_fn_key("f11", "🔉", "F11", "\x1b[23~", SpecialKeyAction::VolumeDown, 1.0),
                        media_fn_key("f12", "🔊", "F12", "\x1b[24~", SpecialKeyAction::VolumeUp, 1.0),
                    ],
                },
                // Row 1: Dual-legend number row (14 keys = 14.65u)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        char_key("grave", "`", Some("~"), 1.0, vec![]),
                        char_key("1", "1", Some("!"), 1.0, vec![]),
                        char_key("2", "2", Some("@"), 1.0, vec![]),
                        char_key("3", "3", Some("#"), 1.0, vec![]),
                        char_key("4", "4", Some("$"), 1.0, vec![]),
                        char_key("5", "5", Some("%"), 1.0, vec![]),
                        char_key("6", "6", Some("^"), 1.0, vec![]),
                        char_key("7", "7", Some("&"), 1.0, vec![]),
                        char_key("8", "8", Some("*"), 1.0, vec![]),
                        char_key("9", "9", Some("("), 1.0, vec![]),
                        char_key("0", "0", Some(")"), 1.0, vec![]),
                        char_key("minus", "-", Some("_"), 1.0, vec![]),
                        char_key("equal", "=", Some("+"), 1.0, vec![]),
                        special_key("backspace", "delete", SpecialKeyAction::Backspace, true, 1.65, vec![]),
                    ],
                },
                // Row 2: QWERTY (14 keys = 14.60u)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("tab", "tab", SpecialKeyAction::Tab, true, 1.45, vec![]),
                        char_key("q", "Q", None, 1.0, vec![]),
                        char_key("w", "W", None, 1.0, vec![]),
                        char_key("e", "E", None, 1.0, vec![]),
                        char_key("r", "R", None, 1.0, vec![]),
                        char_key("t", "T", None, 1.0, vec![]),
                        char_key("y", "Y", None, 1.0, vec![]),
                        char_key("u", "U", None, 1.0, vec![]),
                        char_key("i", "I", None, 1.0, vec![]),
                        char_key("o", "O", None, 1.0, vec![]),
                        char_key("p", "P", None, 1.0, vec![]),
                        char_key("lbracket", "[", Some("{"), 1.0, vec![]),
                        char_key("rbracket", "]", Some("}"), 1.0, vec![]),
                        char_key("backslash", "\\", Some("|"), 1.15, vec![]),
                    ],
                },
                // Row 3: Home row (13 keys = 14.50u)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("caps", "caps lock", SpecialKeyAction::CapsLock, true, 1.70, vec![]),
                        char_key("a", "A", None, 1.0, vec![]),
                        char_key("s", "S", None, 1.0, vec![]),
                        char_key("d", "D", None, 1.0, vec![]),
                        char_key("f", "F", None, 1.0, vec![]),
                        char_key("g", "G", None, 1.0, vec![]),
                        char_key("h", "H", None, 1.0, vec![]),
                        char_key("j", "J", None, 1.0, vec![]),
                        char_key("k", "K", None, 1.0, vec![]),
                        char_key("l", "L", None, 1.0, vec![]),
                        char_key("semicolon", ";", Some(":"), 1.0, vec![]),
                        char_key("quote", "'", Some("\""), 1.0, vec![]),
                        special_key("enter", "return", SpecialKeyAction::Enter, true, 1.80, vec![]),
                    ],
                },
                // Row 4: Bottom alpha row (12 keys = 14.30u)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("lshift", "⇧", SpecialKeyAction::Shift, true, 2.15, vec![]),
                        char_key("z", "Z", None, 1.0, vec![]),
                        char_key("x", "X", None, 1.0, vec![]),
                        char_key("c", "C", None, 1.0, vec![]),
                        char_key("v", "V", None, 1.0, vec![]),
                        char_key("b", "B", None, 1.0, vec![]),
                        char_key("n", "N", None, 1.0, vec![]),
                        char_key("m", "M", None, 1.0, vec![]),
                        char_key("comma", ",", Some("<"), 1.0, vec![]),
                        char_key("period", ".", Some(">"), 1.0, vec![]),
                        char_key("slash", "/", Some("?"), 1.0, vec![]),
                        special_key("rshift", "⇧", SpecialKeyAction::Shift, true, 2.15, vec![]),
                    ],
                },
                // Row 5: Modifiers, Space & Half-Height Inverted-T Arrow Cluster (14.50u)
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("fn", "🌐", SpecialKeyAction::Function, true, 1.0, vec![]),
                        special_key("ctrl", "^", SpecialKeyAction::Control, true, 1.0, vec![]),
                        special_key("lalt", "⌥", SpecialKeyAction::OptionAlt, true, 1.0, vec![]),
                        special_key("lcmd", "⌘", SpecialKeyAction::CommandMeta, true, 1.25, vec![]),
                        char_key("space", " ", None, 5.0, vec![]),
                        special_key("rcmd", "⌘", SpecialKeyAction::CommandMeta, true, 1.25, vec![]),
                        special_key("ralt", "⌥", SpecialKeyAction::OptionAlt, true, 1.0, vec![]),
                        KeyboardKeySpec {
                            id: "left".into(),
                            label: "←".into(),
                            secondary_label: None,
                            fn_label: Some("↖".into()),
                            output: "\x1b[D".into(),
                            fn_output: Some("\x1b[H".into()),
                            special: Some(SpecialKeyAction::ArrowLeft),
                            is_modifier: true,
                            grow: 1.0,
                            height_scale: 0.5,
                            inverted_t_up_down: false,
                            alternates: vec![],
                        },
                        KeyboardKeySpec {
                            id: "up".into(),
                            label: "↑".into(),
                            secondary_label: Some("↓".into()),
                            fn_label: Some("⇞".into()),
                            output: "\x1b[A".into(),
                            fn_output: Some("\x1b[5~".into()),
                            special: Some(SpecialKeyAction::ArrowUp),
                            is_modifier: true,
                            grow: 1.0,
                            height_scale: 0.5,
                            inverted_t_up_down: true,
                            alternates: vec![],
                        },
                        KeyboardKeySpec {
                            id: "down".into(),
                            label: "↓".into(),
                            secondary_label: None,
                            fn_label: Some("⇟".into()),
                            output: "\x1b[B".into(),
                            fn_output: Some("\x1b[6~".into()),
                            special: Some(SpecialKeyAction::ArrowDown),
                            is_modifier: true,
                            grow: 1.0,
                            height_scale: 0.5,
                            inverted_t_up_down: true,
                            alternates: vec![],
                        },
                        KeyboardKeySpec {
                            id: "right".into(),
                            label: "→".into(),
                            secondary_label: None,
                            fn_label: Some("↘".into()),
                            output: "\x1b[C".into(),
                            fn_output: Some("\x1b[F".into()),
                            special: Some(SpecialKeyAction::ArrowRight),
                            is_modifier: true,
                            grow: 1.0,
                            height_scale: 0.5,
                            inverted_t_up_down: false,
                            alternates: vec![],
                        },
                    ],
                },
            ],
        },

        // Section 3.2 Path 2: Dedicated Symbol / Nav Layer (Layer 2)
        KeyboardLayoutPreset::SymbolNavLayer => KeyboardLayoutSpec {
            preset,
            rows: vec![
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: ["`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/"]
                        .iter()
                        .map(|s| char_key(s, s, None, 1.0, vec![]))
                        .collect(),
                },
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: ["~", "_", "+", "{", "}", "|", ":", "\"", "<", ">", "?"]
                        .iter()
                        .map(|s| char_key(s, s, None, 1.0, vec![]))
                        .collect(),
                },
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: [
                        ("F1", "\x1bOP"),
                        ("F2", "\x1bOQ"),
                        ("F3", "\x1bOR"),
                        ("F4", "\x1bOS"),
                        ("F5", "\x1b[15~"),
                        ("F6", "\x1b[17~"),
                        ("F7", "\x1b[18~"),
                        ("F8", "\x1b[19~"),
                        ("F9", "\x1b[20~"),
                        ("F10", "\x1b[21~"),
                    ]
                    .iter()
                    .map(|(l, seq)| KeyboardKeySpec {
                        id: (*l).into(),
                        label: (*l).into(),
                        secondary_label: None,
                        fn_label: None,
                        output: (*seq).into(),
                        fn_output: None,
                        special: None,
                        is_modifier: true,
                        grow: 1.0,
                        height_scale: 1.0,
                        inverted_t_up_down: false,
                        alternates: vec![],
                    })
                    .collect(),
                },
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        char_key("F11", "F11", None, 1.0, vec![]),
                        char_key("F12", "F12", None, 1.0, vec![]),
                        special_key("home", "Home", SpecialKeyAction::Home, true, 1.0, vec![]),
                        special_key("pgup", "PgUp", SpecialKeyAction::PageUp, true, 1.0, vec![]),
                        special_key("pgdn", "PgDn", SpecialKeyAction::PageDown, true, 1.0, vec![]),
                        special_key("end", "End", SpecialKeyAction::End, true, 1.0, vec![]),
                        special_key("left", "←", SpecialKeyAction::ArrowLeft, true, 1.0, vec![]),
                        special_key("up", "↑", SpecialKeyAction::ArrowUp, true, 1.0, vec![]),
                        special_key("down", "↓", SpecialKeyAction::ArrowDown, true, 1.0, vec![]),
                        special_key("right", "→", SpecialKeyAction::ArrowRight, true, 1.0, vec![]),
                        special_key("fwd-del", "⌦", SpecialKeyAction::ForwardDelete, true, 1.0, vec![]),
                    ],
                },
                KeyboardRowSpec {
                    height_scale: 1.05,
                    keys: vec![
                        special_key("abc", "ABC", SpecialKeyAction::AlphaLayerToggle, true, 1.3, vec![]),
                        special_key("ctrl", "^", SpecialKeyAction::Control, true, 1.0, vec![]),
                        special_key("alt", "⌥", SpecialKeyAction::OptionAlt, true, 1.0, vec![]),
                        special_key("cmd", "⌘", SpecialKeyAction::CommandMeta, true, 1.0, vec![]),
                        char_key("space", "U.S.", None, 3.2, vec![]),
                        special_key("enter", "return", SpecialKeyAction::Enter, true, 1.8, vec![]),
                    ],
                },
            ],
        },

        KeyboardLayoutPreset::FunctionLayer => KeyboardLayoutSpec {
            preset,
            rows: vec![
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: (1..=6)
                        .map(|n| {
                            let label = format!("F{n}");
                            let seq = match n {
                                1 => "\x1bOP",
                                2 => "\x1bOQ",
                                3 => "\x1bOR",
                                4 => "\x1bOS",
                                5 => "\x1b[15~",
                                _ => "\x1b[17~",
                            };
                            KeyboardKeySpec {
                                id: label.clone(),
                                label,
                                secondary_label: None,
                                fn_label: None,
                                output: seq.to_string(),
                                fn_output: None,
                                special: None,
                                is_modifier: true,
                                grow: 1.0,
                                height_scale: 1.0,
                                inverted_t_up_down: false,
                                alternates: vec![],
                            }
                        })
                        .collect(),
                },
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: (7..=12)
                        .map(|n| {
                            let label = format!("F{n}");
                            let seq = match n {
                                7 => "\x1b[18~",
                                8 => "\x1b[19~",
                                9 => "\x1b[20~",
                                10 => "\x1b[21~",
                                11 => "\x1b[23~",
                                _ => "\x1b[24~",
                            };
                            KeyboardKeySpec {
                                id: label.clone(),
                                label,
                                secondary_label: None,
                                fn_label: None,
                                output: seq.to_string(),
                                fn_output: None,
                                special: None,
                                is_modifier: true,
                                grow: 1.0,
                                height_scale: 1.0,
                                inverted_t_up_down: false,
                                alternates: vec![],
                            }
                        })
                        .collect(),
                },
                KeyboardRowSpec {
                    height_scale: 1.0,
                    keys: vec![
                        special_key("home", "Home", SpecialKeyAction::Home, true, 1.0, vec![]),
                        special_key("pgup", "PgUp", SpecialKeyAction::PageUp, true, 1.0, vec![]),
                        special_key("pgdn", "PgDn", SpecialKeyAction::PageDown, true, 1.0, vec![]),
                        special_key("end", "End", SpecialKeyAction::End, true, 1.0, vec![]),
                        special_key("del", "⌦", SpecialKeyAction::ForwardDelete, true, 1.0, vec![]),
                        special_key("esc", "esc", SpecialKeyAction::Escape, true, 1.0, vec![]),
                    ],
                },
            ],
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamshell_six_row_layout_has_media_fn_row_and_inverted_t_arrows() {
        let layout = VirtualKeyboardEngine::layout(KeyboardLayoutPreset::FullSixRowClamshell);
        assert_eq!(layout.rows.len(), 6);
        assert_eq!(layout.rows[0].keys.len(), 13);
        assert_eq!(layout.rows[0].keys[1].fn_label.as_deref(), Some("F1"));
        assert_eq!(layout.rows[0].keys[12].fn_label.as_deref(), Some("F12"));
        assert!(layout.rows[5].keys.iter().any(|k| k.inverted_t_up_down));

        let compact = VirtualKeyboardEngine::layout(KeyboardLayoutPreset::CompactPortrait);
        assert_eq!(compact.rows.len(), 5);
        assert_eq!(compact.rows[0].keys.len(), 11);
        assert_eq!(compact.rows[0].keys[0].label, "`");
        assert_eq!(compact.rows[0].keys[0].secondary_label.as_deref(), Some("~"));
    }

    #[test]
    fn fn_toggles_media_row_to_f_keys_and_chords_clear_oneshot() {
        let mut kb = VirtualKeyboardEngine::new();
        kb.tap_modifier(ModifierKind::Function);
        let f1 = kb.encode_special(SpecialKeyAction::BrightnessDown, 0);
        assert_eq!(f1.vt100_sequence, "\x1bOP");
        assert_eq!(f1.hid_usage, 0x3A);
        assert_eq!(f1.modifiers_after.function, ModifierMode::Idle);

        kb.tap_modifier(ModifierKind::Control);
        let ev = kb.encode_char("c", 0);
        assert_eq!(ev.vt100_sequence, "\x03");
        assert_eq!(ev.hid_modifiers, 0x01);
        assert_eq!(ev.modifiers_after.control, ModifierMode::Idle);

        let shortcuts = VirtualKeyboardEngine::frontmost_app_shortcuts("claude");
        assert_eq!(shortcuts.primary_shortcuts[0].label, "/clear");
    }
}
