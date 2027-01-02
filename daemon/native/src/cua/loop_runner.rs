//! 3-Tier Voice & Long-Horizon CUA Loop Engine:
//! - Tier 0: deterministic local fast-path (<30ms, $0) + speculative EarlyOpen
//! - Tier 1: persistent `jev-fabric -- serve` + `cua-driver live` + kernel-proven
//!   `gdp-wired` (`CuaLoopGuard` + `CuaLoopFuel`) Doom-style bounded loop
//! - Tier 2: escalation to an existing Reflex coding agent via `hc` + profiles

use super::{privacy, Broker};
use crate::{gate, now, text, Shared};
use anyhow::{bail, ensure, Context, Result};
use base64::Engine as _;
use reflex_policies::{
    AddresseeGatePolicy, AddresseeGatePolicyInput, AgendaConsolidationPolicy,
    AgendaConsolidationPolicyInput, AgendaSteerPolicy, AgendaSteerPolicyInput, CuaBatchCommit,
    CuaBatchCommitInput, CuaLoopFuel, CuaLoopFuelInput, CuaLoopFuelParams, CuaLoopGuard,
    CuaLoopGuardInput, DesktopExecutionGate, DesktopExecutionGateInput, PrivacySurfacePolicy,
    PrivacySurfacePolicyInput, SkillDispatchGate, SkillDispatchGateInput, SpeculativePrewarmPolicy,
    SpeculativePrewarmPolicyInput, VoiceEscalationGate, VoiceEscalationGateInput,
    VoiceRoutePolicy, VoiceRoutePolicyInput,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::DefaultHasher, HashMap, HashSet, VecDeque},
    env, fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, watch, Mutex},
    time::timeout,
};

mod addressee;
mod agenda;
mod ardia_jev;
mod bidirectional;
mod companion_io;
mod world_model;
use addressee::*;
use agenda::*;
use ardia_jev::*;
use bidirectional::*;
use companion_io::*;
use world_model::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// "command" (local Command Voice default), "live_call" (Duplex Live), or "off"
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_wake_word")]
    pub wake_word: String,
    #[serde(default = "default_open_mic")]
    pub open_mic_window_sec: u64,
    #[serde(default = "default_true")]
    pub speculative_prewarm: bool,
    #[serde(default = "default_true")]
    pub auto_mic_passthrough: bool,
    #[serde(default = "default_true")]
    pub confirm_outbound: bool,
    #[serde(default = "default_true")]
    pub privacy_shield: bool,
    #[serde(default = "default_true")]
    pub background_mode: bool,
    #[serde(default = "default_true")]
    pub show_virtual_cursor: bool,
    #[serde(default = "default_true")]
    pub show_cursor_badge: bool,
    #[serde(default)]
    pub excluded_apps: Vec<String>,
    #[serde(default = "default_max_steps")]
    pub loop_max_steps: u64,
    #[serde(default = "default_max_unchanged")]
    pub loop_max_unchanged: u64,
    #[serde(default = "default_token_budget")]
    pub loop_token_budget: u64,
    #[serde(default = "default_live_idle")]
    pub live_call_idle_sec: u64,
    #[serde(default = "default_live_voice")]
    pub live_call_voice: String,
    #[serde(default = "default_hotkey")]
    pub push_to_talk_key: String,
    #[serde(default)]
    pub companion_harness: String,
    #[serde(default)]
    pub companion_model: String,
    #[serde(default)]
    pub muted: bool,
    #[serde(default = "default_action_speed")]
    pub action_speed: String,
    #[serde(default)]
    pub screen_share_mode: bool,
    #[serde(default)]
    pub completion_chime: bool,
    #[serde(default = "default_true")]
    pub addressee_filter: bool,
}

fn default_action_speed() -> String {
    "default".into()
}

fn default_true() -> bool {
    true
}
fn default_mode() -> String {
    "command".into()
}
fn default_wake_word() -> String {
    "reflex".into()
}
fn default_open_mic() -> u64 {
    90
}
fn default_max_steps() -> u64 {
    25
}
fn default_max_unchanged() -> u64 {
    3
}
fn default_token_budget() -> u64 {
    500_000
}
fn default_live_idle() -> u64 {
    120
}
fn default_live_voice() -> String {
    "auto".into()
}
fn default_hotkey() -> String {
    "double_control".into()
}

impl Default for VoiceSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            mode: default_mode(),
            wake_word: default_wake_word(),
            open_mic_window_sec: default_open_mic(),
            speculative_prewarm: true,
            auto_mic_passthrough: true,
            confirm_outbound: true,
            privacy_shield: true,
            background_mode: true,
            show_virtual_cursor: true,
            show_cursor_badge: true,
            excluded_apps: Vec::new(),
            loop_max_steps: default_max_steps(),
            loop_max_unchanged: default_max_unchanged(),
            loop_token_budget: default_token_budget(),
            live_call_idle_sec: default_live_idle(),
            live_call_voice: default_live_voice(),
            push_to_talk_key: default_hotkey(),
            companion_harness: String::new(),
            companion_model: String::new(),
            muted: false,
            action_speed: default_action_speed(),
            screen_share_mode: false,
            completion_chime: false,
            addressee_filter: true,
        }
    }
}

impl VoiceSettings {
    fn sanitize(&mut self) {
        if !matches!(
            self.mode.as_str(),
            "command" | "local_command" | "text_only" | "live_call" | "off"
        ) {
            self.mode = "command".into();
        }
        if !matches!(self.action_speed.as_str(), "deliberate" | "default" | "fast") {
            self.action_speed = "default".into();
        }
        self.wake_word = self.wake_word.trim().to_ascii_lowercase();
        if self.wake_word.is_empty() || self.wake_word.len() > 32 {
            self.wake_word = "reflex".into();
        }
        self.companion_harness = self.companion_harness.trim().to_owned();
        if self.companion_harness.len() > 96 {
            self.companion_harness.truncate(96);
        }
        self.companion_model = self.companion_model.trim().to_owned();
        if self.companion_model.starts_with('-') || self.companion_model.contains(['\r', '\n', '\0']) {
            self.companion_model.clear();
        } else if self.companion_model.len() > 128 {
            self.companion_model.truncate(128);
        }
        self.open_mic_window_sec = self.open_mic_window_sec.clamp(10, 3600);
        self.loop_max_steps = self.loop_max_steps.clamp(1, 200);
        self.loop_max_unchanged = self.loop_max_unchanged.clamp(1, 10);
        self.loop_token_budget = self.loop_token_budget.clamp(10_000, 10_000_000);
        self.live_call_idle_sec = self.live_call_idle_sec.clamp(30, 1800);
        self.excluded_apps.retain(|s| !s.trim().is_empty());
        self.excluded_apps.truncate(64);
    }

    fn load(data_dir: &Path) -> Self {
        let path = data_dir.join("voice.json");
        let mut s: Self = fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        s.sanitize();
        s
    }

    fn save(&self, data_dir: &Path) -> Result<()> {
        let path = data_dir.join("voice.json");
        let tmp = data_dir.join("voice.json.tmp");
        let bytes = serde_json::to_vec_pretty(self)?;
        fs::write(&tmp, bytes)?;
        fs::rename(&tmp, &path)?;
        Ok(())
    }
}

// ---- Deterministic Tier-0 Command Parser & Speculative EarlyOpen ------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tier0Action {
    Stop,
    OpenApp(String),
    OpenUrl(String),
    Scroll { direction: &'static str, amount: i64 },
    Hotkey(Vec<String>),
    PressKey(&'static str),
    Dictate(String),
}

const STOP_PHRASES: &[&str] = &[
    "stop",
    "stop now",
    "stop that",
    "abort",
    "cancel",
    "cancel that",
    "never mind",
    "nevermind",
    "halt",
];

const OPEN_PREFIXES: &[&str] = &[
    "open up ",
    "open ",
    "switch to ",
    "go to ",
    "launch ",
    "start ",
    "bring up ",
    "pull up ",
    "show me ",
];

const KNOWN_SITES: &[(&str, &str)] = &[
    ("github", "https://github.com"),
    ("linear", "https://linear.app"),
    ("gmail", "https://mail.google.com"),
    ("youtube", "https://youtube.com"),
    ("calendar", "https://calendar.google.com"),
    ("notion", "https://notion.so"),
    ("figma", "https://figma.com"),
    ("vercel", "https://vercel.com"),
    ("railway", "https://railway.app"),
    ("x", "https://x.com"),
    ("twitter", "https://x.com"),
];

const KNOWN_APPS: &[&str] = &[
    "Ardia",
    "Calculator",
    "Safari",
    "Google Chrome",
    "Brave Browser",
    "Arc",
    "Firefox",
    "Slack",
    "Discord",
    "Mail",
    "Calendar",
    "Notes",
    "TextEdit",
    "Messages",
    "Finder",
    "Terminal",
    "Ghostty",
    "Xcode",
    "Cursor",
    "Visual Studio Code",
    "Spotify",
    "Music",
    "Preview",
    "Reminders",
    "Activity Monitor",
    "Linear",
    "Notion",
    "Figma",
    "System Settings",
];

const DESTRUCTIVE_WORDS: &[&str] = &[
    "delete",
    "remove",
    "erase",
    "wipe",
    "destroy",
    "format",
    "purchase",
    "buy",
    "pay",
    "wire",
    "transfer",
    "send",
    "submit",
    "publish",
    "deploy",
    "force push",
    "drop table",
    "place order",
    "checkout",
    "confirm payment",
    "submit order",
    "merge pull request",
    "empty trash",
];

pub fn has_destructive_hint(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    const NEGATIONS: &[&str] = &[
        "don't ",
        "do not ",
        "dont ",
        "never ",
        "not ",
        "instead of ",
        "without ",
        "stop ",
    ];
    for w in DESTRUCTIVE_WORDS {
        let mut search_start = 0usize;
        while let Some(rel) = low[search_start..].find(w) {
            let idx = search_start + rel;
            let prefix = &low[..idx];
            let suffix = &low[idx + w.len()..];
            let negated = NEGATIONS.iter().any(|n| prefix.ends_with(n));
            let benign_self_send = *w == "send" && suffix.starts_with(" me ");
            if !negated && !benign_self_send {
                return true;
            }
            search_start = idx + w.len();
        }
    }
    false
}

/// Strip leading spoken ASR hesitation fillers ("uh", "um", "uhh", "erm", "hmm", "ah")
/// so real-mic commands like "um stop please" or "uh open Calculator" hit Tier-0 cleanly.
fn strip_spoken_fillers(raw: &str) -> String {
    let mut cur = raw
        .trim()
        .trim_matches(|c: char| matches!(c, '.' | '!' | '?' | ',' | ':' | ';'))
        .trim();
    loop {
        let low = cur.to_ascii_lowercase();
        let mut stripped = false;
        for filler in [
            "uhhh", "uhh", "uh", "ummm", "umm", "um", "erm", "er", "hmm", "hm", "ahh", "ah",
            "please",
        ] {
            if let Some(rest) = low.strip_prefix(filler) {
                if rest.is_empty()
                    || rest.starts_with(|c: char| c.is_whitespace() || matches!(c, ',' | ':' | ';'))
                {
                    let cut = cur.len().saturating_sub(rest.len());
                    let next = cur[cut..]
                        .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ',' | ':' | ';'))
                        .trim();
                    if !next.is_empty() {
                        cur = next;
                        stripped = true;
                        break;
                    }
                }
            }
        }
        if !stripped {
            break;
        }
    }
    cur.to_owned()
}

pub fn strip_wake_prefix(raw: &str, wake_word: &str) -> (bool, String) {
    let trimmed = strip_spoken_fillers(raw);
    let low = trimmed.to_ascii_lowercase();
    let w = wake_word.trim().to_ascii_lowercase();
    if w.is_empty() {
        return (false, trimmed);
    }
    for lead in [
        format!("hey {w}"),
        format!("okay {w}"),
        format!("ok {w}"),
        w.clone(),
    ] {
        if let Some(rest) = low.strip_prefix(&lead) {
            if rest.is_empty()
                || rest.starts_with(|c: char| c.is_whitespace() || matches!(c, ',' | ':' | ';'))
            {
                let cut = trimmed.len().saturating_sub(rest.len());
                let clean = strip_spoken_fillers(&trimmed[cut..]);
                return (true, clean);
            }
        }
    }
    (false, trimmed)
}

static INSTALLED_APPS_CACHE: std::sync::OnceLock<
    std::sync::Mutex<(Instant, Vec<(String, String)>)>,
> = std::sync::OnceLock::new();

/// Live macOS application discovery (60s TTL cache) so Tier-0, EarlyOpen, and
/// Tier-1 recognize ANY app installed on this Mac without static foresight.
pub fn discover_installed_apps() -> Vec<(String, String)> {
    let lock = INSTALLED_APPS_CACHE.get_or_init(|| {
        std::sync::Mutex::new((Instant::now() - Duration::from_secs(120), Vec::new()))
    });
    if let Ok(guard) = lock.lock() {
        if !guard.1.is_empty() && guard.0.elapsed() < Duration::from_secs(60) {
            return guard.1.clone();
        }
    }
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<(String, String)> = Vec::new();
    let mut push = |key: String, display: String| {
        let k = key.trim().to_ascii_lowercase();
        if !k.is_empty() && seen.insert(k.clone()) {
            out.push((k, display));
        }
    };

    // 1. Scan real installed .app bundles on macOS (~2ms non-recursive).
    #[cfg(target_os = "macos")]
    {
        let mut roots: Vec<PathBuf> = vec![
            PathBuf::from("/Applications"),
            PathBuf::from("/System/Applications"),
            PathBuf::from("/System/Applications/Utilities"),
        ];
        if let Ok(home) = std::env::var("HOME") {
            roots.push(PathBuf::from(home).join("Applications"));
        }
        for root in roots {
            if let Ok(entries) = fs::read_dir(&root) {
                for entry in entries.flatten() {
                    let fname = entry.file_name();
                    let s = fname.to_string_lossy();
                    if let Some(stem) = s.strip_suffix(".app") {
                        let clean = stem.trim();
                        if !clean.is_empty() {
                            push(clean.to_ascii_lowercase(), clean.to_owned());
                        }
                    }
                }
            }
        }
    }

    // 2. Merge curated baseline names & convenient shorthand aliases.
    for app in KNOWN_APPS {
        push(app.to_ascii_lowercase(), (*app).to_owned());
    }
    for (alias, canonical) in [
        ("calc", "Calculator"),
        ("vscode", "Visual Studio Code"),
        ("vs code", "Visual Studio Code"),
        ("system preferences", "System Settings"),
        ("sysprefs", "System Settings"),
        ("chrome", "Google Chrome"),
        ("iterm", "iTerm"),
    ] {
        push(alias.to_owned(), canonical.to_owned());
    }
    // Sort longest key first so "google chrome" matches before "chrome".
    out.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

    if let Ok(mut guard) = lock.lock() {
        *guard = (Instant::now(), out.clone());
    }
    out
}

fn resolve_installed_app_exact(target: &str) -> Option<String> {
    let t_low = target.trim().to_ascii_lowercase();
    if t_low.is_empty() {
        return None;
    }
    discover_installed_apps()
        .into_iter()
        .find(|(k, _)| *k == t_low)
        .map(|(_, display)| display)
}

/// System/built-in apps whose names are also common English nouns in ordinary
/// webpage requests ("open the latest news on...", "check my notes on...",
/// "open the preview link"). Never launch or switch to these unless explicitly
/// invoked as an app target ("open News", "open the News app", "in Notes").
const COMMON_NOUN_APPS: &[&str] = &[
    "news",
    "mail",
    "notes",
    "messages",
    "maps",
    "music",
    "photos",
    "books",
    "weather",
    "home",
    "clock",
    "calendar",
    "preview",
    "tips",
    "stocks",
    "journal",
    "dictionary",
    "translate",
    "shortcuts",
    "contacts",
    "podcasts",
    "tv",
    "chess",
    "reminders",
    "passwords",
    "freeform",
    "voice memos",
    "finder",
];

fn is_common_noun_app(name: &str) -> bool {
    let low = name.trim().to_ascii_lowercase();
    COMMON_NOUN_APPS.iter().any(|&n| n == low)
}

/// Extract an app ONLY when the phrase explicitly addresses an app target:
///   1. Directly after an open/switch verb ("open Calculator and...", "switch to Linear ...")
///      — NOT when adjectives/articles intervene ("open the latest news on openai skydive")!
///   2. Explicit "<App> app" ("open the news app and refresh")
///   3. Explicit app context suffix/clause ("in Ardia", "in Calculator", "on Slack")
fn find_explicit_app_target(raw: &str) -> Option<String> {
    let low = raw.trim().to_ascii_lowercase();
    if low.is_empty() {
        return None;
    }
    let apps = discover_installed_apps();

    // 1. Explicit "<app> app" anywhere (e.g. "open the news app", "switch to the notes app")
    for (key, display) in &apps {
        if key.len() < 2 {
            continue;
        }
        let needle = format!("{key} app");
        if let Some(pos) = low.find(&needle) {
            let before_ok = pos == 0 || !low.as_bytes()[pos - 1].is_ascii_alphanumeric();
            let end = pos + needle.len();
            let after_ok = end == low.len() || !low.as_bytes()[end].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return Some(display.clone());
            }
        }
    }

    // 2. Immediately following an open/launch/switch verb (zero intervening adjectives!)
    for prefix in OPEN_PREFIXES {
        if let Some(rest) = low.strip_prefix(prefix) {
            let rest = rest.trim_start();
            for (key, display) in &apps {
                if key.len() < 2 {
                    continue;
                }
                if let Some(after) = rest.strip_prefix(key.as_str()) {
                    let boundary_ok = after.is_empty()
                        || !after.as_bytes()[0].is_ascii_alphanumeric();
                    if !boundary_ok {
                        continue;
                    }
                    // For common-noun apps ("open news about X", "open weather for Tokyo"),
                    // reject if followed by a content preposition rather than an app action.
                    if is_common_noun_app(key) {
                        let a_trim = after.trim_start();
                        if a_trim.starts_with("on ")
                            || a_trim.starts_with("about ")
                            || a_trim.starts_with("for ")
                            || a_trim.starts_with("from ")
                            || a_trim.starts_with("of ")
                        {
                            continue;
                        }
                    }
                    return Some(display.clone());
                }
            }
        }
    }

    // 3. Explicit app scope preposition ("in Ardia", "in Calculator", "inside Notes")
    for prep in [" in ", " inside ", " within "] {
        let mut search = 0usize;
        while let Some(rel) = low[search..].find(prep) {
            let start = search + rel + prep.len();
            let rest = low[start..].trim_start();
            for (key, display) in &apps {
                if key.len() < 3 {
                    continue;
                }
                if let Some(after) = rest.strip_prefix(key.as_str()) {
                    let boundary_ok = after.is_empty()
                        || !after.as_bytes()[0].is_ascii_alphanumeric();
                    if boundary_ok {
                        // Common-noun apps after "in " must end the phrase or be followed by punctuation/conjunction
                        // (e.g. "click Save in Notes", NOT "in news articles").
                        if is_common_noun_app(key) {
                            let a_trim = after.trim_start();
                            if !a_trim.is_empty()
                                && !a_trim.starts_with("and ")
                                && !a_trim.starts_with("then ")
                                && !a_trim.starts_with('.')
                                && !a_trim.starts_with(',')
                            {
                                continue;
                            }
                        }
                        return Some(display.clone());
                    }
                }
            }
            search = start;
        }
    }
    None
}

fn parse_confirmation_reply(raw: &str) -> Option<bool> {
    let clean: String = raw
        .chars()
        .filter(|c| !matches!(c, '.' | '!' | '?' | ','))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    if matches!(
        clean.as_str(),
        "yes"
            | "yes please"
            | "yeah"
            | "yep"
            | "confirm"
            | "confirmed"
            | "go ahead"
            | "do it"
            | "proceed"
            | "allow"
            | "approve"
            | "ok"
            | "okay"
            | "sure"
            | "yes go ahead"
            | "yes confirm"
            | "yes do it"
    ) {
        return Some(true);
    }
    if matches!(
        clean.as_str(),
        "no"
            | "nope"
            | "cancel"
            | "abort"
            | "deny"
            | "don't"
            | "dont"
            | "do not"
            | "never mind"
            | "nevermind"
            | "no cancel"
            | "skip it"
    ) {
        return Some(false);
    }
    None
}

/// Generalized dynamic hotkey/key extractor: parses ANY modifier+key chord or
/// standard shortcut/navigation key from a goal without pre-baked app templates.
/// Returns `(ardia_key, native_payload, human_label)`.
fn extract_goal_hotkeys(goal: &str) -> Vec<(String, Value, String)> {
    let low = goal.to_ascii_lowercase();
    let mut out: Vec<(String, Value, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut add_chord = |mods: Vec<&str>, key: &str, ardia_k: String, label: String| {
        if seen.insert(ardia_k.clone()) {
            let native = if mods.is_empty() {
                json!({"key": key})
            } else {
                let mut arr: Vec<String> = mods.into_iter().map(str::to_owned).collect();
                arr.push(key.to_owned());
                json!({"hotkey": arr})
            };
            out.push((ardia_k, native, label));
        }
    };

    // 1. Explicit modifier+key chords anywhere in goal: e.g. "Cmd+Shift+P", "Ctrl+C", "Command+W".
    for raw_tok in low.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '"' | '\'' | '(' | ')')) {
        let tok = raw_tok.trim_matches(|c: char| matches!(c, '.' | '!' | '?'));
        if !tok.contains('+') {
            continue;
        }
        let parts: Vec<&str> = tok.split('+').filter(|p| !p.is_empty()).collect();
        if parts.len() < 2 || parts.len() > 4 {
            continue;
        }
        let mut native_mods: Vec<&str> = Vec::new();
        let mut ardia_mods: Vec<&str> = Vec::new();
        let mut valid_mods = true;
        for &m in &parts[..parts.len() - 1] {
            match m {
                "cmd" | "command" | "meta" | "super" => {
                    native_mods.push("cmd");
                    ardia_mods.push("Meta");
                }
                "ctrl" | "control" => {
                    native_mods.push("ctrl");
                    ardia_mods.push("Control");
                }
                "alt" | "opt" | "option" => {
                    native_mods.push("alt");
                    ardia_mods.push("Alt");
                }
                "shift" => {
                    native_mods.push("shift");
                    ardia_mods.push("Shift");
                }
                _ => {
                    valid_mods = false;
                    break;
                }
            }
        }
        if !valid_mods || native_mods.is_empty() {
            continue;
        }
        let raw_k = parts[parts.len() - 1];
        let (nk, ak) = match raw_k {
            "enter" | "return" => ("enter", "Enter".to_owned()),
            "esc" | "escape" => ("escape", "Escape".to_owned()),
            "tab" => ("tab", "Tab".to_owned()),
            "space" => ("space", "Space".to_owned()),
            "backspace" | "delete" => ("backspace", "Backspace".to_owned()),
            k if k.len() == 1 && (k.as_bytes()[0].is_ascii_alphanumeric() || matches!(k, "[" | "]" | "," | "." | "/" | "-" | "=")) => {
                (k, k.to_owned())
            }
            _ => continue,
        };
        let ardia_chord = format!("{}+{}", ardia_mods.join("+"), ak);
        let label = format!("hotkey {}+{nk}", native_mods.join("+"));
        add_chord(native_mods, nk, ardia_chord, label);
    }

    // 2. Common semantic desktop/browser shortcuts & navigation keys when mentioned in goal.
    let semantic: &[(&[&str], &[&str], &str, &str, &str)] = &[
        (&["command palette", "quick open"], &["cmd"], "k", "Meta+k", "Press Cmd+K (Command Palette)"),
        (&["find ", "search in page", "open find"], &["cmd"], "f", "Meta+f", "Press Cmd+F (Find)"),
        (&["new tab"], &["cmd"], "t", "Meta+t", "Press Cmd+T (New Tab)"),
        (&["close tab"], &["cmd"], "w", "Meta+w", "Press Cmd+W (Close Tab)"),
        (&["new document", "new note", "new window", "create new"], &["cmd"], "n", "Meta+n", "Press Cmd+N (New)"),
        (&["save file", "save document", "press save"], &["cmd"], "s", "Meta+s", "Press Cmd+S (Save)"),
        (&["undo"], &["cmd"], "z", "Meta+z", "Press Cmd+Z (Undo)"),
        (&["redo"], &["cmd", "shift"], "z", "Meta+Shift+z", "Press Cmd+Shift+Z (Redo)"),
        (&["select all"], &["cmd"], "a", "Meta+a", "Press Cmd+A (Select All)"),
        (&["copy"], &["cmd"], "c", "Meta+c", "Press Cmd+C (Copy)"),
        (&["paste"], &["cmd"], "v", "Meta+v", "Press Cmd+V (Paste)"),
        (&["reload", "refresh"], &["cmd"], "r", "Meta+r", "Press Cmd+R (Reload)"),
        (&["press tab", "hit tab", "next field"], &[], "tab", "Tab", "Press Tab"),
        (&["press space", "hit space", "spacebar"], &[], "space", "Space", "Press Space"),
        (&["backspace", "delete character"], &[], "backspace", "Backspace", "Press Backspace"),
        (&["arrow down", "down arrow"], &[], "down", "ArrowDown", "Press ArrowDown"),
        (&["arrow up", "up arrow"], &[], "up", "ArrowUp", "Press ArrowUp"),
        (&["arrow left", "left arrow"], &[], "left", "ArrowLeft", "Press ArrowLeft"),
        (&["arrow right", "right arrow"], &[], "right", "ArrowRight", "Press ArrowRight"),
    ];
    for (triggers, mods, nk, ak, label) in semantic {
        if triggers.iter().any(|t| low.contains(t)) {
            add_chord(mods.to_vec(), nk, (*ak).to_owned(), (*label).to_owned());
        }
    }
    out
}

pub fn parse_tier0(raw: &str) -> Option<Tier0Action> {
    let stripped = strip_spoken_fillers(raw);
    let clean = stripped
        .trim()
        .trim_matches(|c: char| matches!(c, '.' | '!' | '?' | ','))
        .trim();
    if clean.is_empty() {
        return None;
    }
    let low_full = clean.to_ascii_lowercase();
    let low = low_full
        .strip_suffix(" please")
        .or_else(|| low_full.strip_suffix(" now"))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(low_full.as_str());
    let clean = &clean[..low.len().min(clean.len())];
    if STOP_PHRASES.contains(&low) {
        return Some(Tier0Action::Stop);
    }
    if matches!(low, "undo" | "undo that") {
        let mod_key = if cfg!(target_os = "macos") { "cmd" } else { "ctrl" };
        return Some(Tier0Action::Hotkey(vec![mod_key.into(), "z".into()]));
    }
    if matches!(low, "copy" | "copy that") {
        let mod_key = if cfg!(target_os = "macos") { "cmd" } else { "ctrl" };
        return Some(Tier0Action::Hotkey(vec![mod_key.into(), "c".into()]));
    }
    if matches!(low, "paste" | "paste that") {
        let mod_key = if cfg!(target_os = "macos") { "cmd" } else { "ctrl" };
        return Some(Tier0Action::Hotkey(vec![mod_key.into(), "v".into()]));
    }
    if matches!(low, "go back" | "back") {
        let mod_key = if cfg!(target_os = "macos") { "cmd" } else { "alt" };
        return Some(Tier0Action::Hotkey(vec![mod_key.into(), "[".into()]));
    }
    if matches!(low, "refresh" | "reload" | "reload page") {
        let mod_key = if cfg!(target_os = "macos") { "cmd" } else { "ctrl" };
        return Some(Tier0Action::Hotkey(vec![mod_key.into(), "r".into()]));
    }
    if matches!(low, "press enter" | "hit enter" | "return") {
        return Some(Tier0Action::PressKey("enter"));
    }
    if matches!(low, "press escape" | "hit escape" | "escape") {
        return Some(Tier0Action::PressKey("escape"));
    }
    if matches!(low, "press tab" | "next field") {
        return Some(Tier0Action::PressKey("tab"));
    }
    if matches!(low, "scroll down" | "page down") {
        return Some(Tier0Action::Scroll {
            direction: "down",
            amount: 5,
        });
    }
    if matches!(low, "scroll up" | "page up") {
        return Some(Tier0Action::Scroll {
            direction: "up",
            amount: 5,
        });
    }
    for prefix in ["type ", "dictate "] {
        if low.starts_with(prefix) && clean.len() > prefix.len() {
            let body = clean[prefix.len()..].trim();
            if !body.is_empty() {
                return Some(Tier0Action::Dictate(body.to_string()));
            }
        }
    }
    // Single-target open ("open Linear", "go to github.com") — multi-step sentences
    // ("open Linear and check my issues") fall through to Tier 1/2 while EarlyOpen
    // pre-warms the app!
    for prefix in OPEN_PREFIXES {
        if low.starts_with(prefix) {
            let rest = clean[prefix.len()..].trim();
            let rest_low = rest.to_ascii_lowercase();
            if rest.is_empty()
                || rest_low.contains(" and ")
                || rest_low.contains(" then ")
                || rest_low.contains(" to ")
                || rest.split_whitespace().count() > 4
            {
                return None;
            }
            let target = rest
                .trim_start_matches("the ")
                .trim_start_matches("my ")
                .trim_end_matches(" app")
                .trim_end_matches(" please")
                .trim();
            let t_low = target.to_ascii_lowercase();
            if let Some((_, url)) = KNOWN_SITES.iter().find(|(k, _)| *k == t_low) {
                return Some(Tier0Action::OpenUrl((*url).to_string()));
            }
            if t_low.contains('.') && !t_low.contains(' ') {
                let url = if t_low.starts_with("http://") || t_low.starts_with("https://") {
                    target.to_string()
                } else {
                    format!("https://{target}")
                };
                return Some(Tier0Action::OpenUrl(url));
            }
            if let Some(app) = resolve_installed_app_exact(target) {
                return Some(Tier0Action::OpenApp(app));
            }
        }
    }
    None
}

/// Benson-style EarlyOpen: extract a known or dynamically discovered installed app
/// or site mentioned in a partial transcript ONLY once another word has started
/// after it AND the app is explicitly targeted (never firing on common-noun phrases
/// like "open the latest news on openai skydive"!).
pub fn extract_early_mention(partial: &str) -> Option<(String, Tier0Action)> {
    let words: Vec<&str> = partial.split_whitespace().collect();
    if words.len() < 3 {
        return None;
    }
    // Exclude the trailing word because the user may still be finishing a multi-word name.
    let settled = &words[..words.len() - 1];
    let joined = settled.join(" ");
    if let Some(app) = find_explicit_app_target(&joined) {
        return Some((app.clone(), Tier0Action::OpenApp(app)));
    }
    for (site, url) in KNOWN_SITES {
        if settled.iter().any(|w| {
            w.trim_matches(|c: char| !c.is_ascii_alphanumeric())
                .eq_ignore_ascii_case(site)
        }) {
            return Some(((*site).to_string(), Tier0Action::OpenUrl((*url).to_string())));
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VoiceIntent {
    GuiAction,
    ScreenQuestion,
    AgentTask,
}

impl VoiceIntent {
    fn as_str(self) -> &'static str {
        match self {
            Self::GuiAction => "gui_action",
            Self::ScreenQuestion => "screen_question",
            Self::AgentTask => "agent_task",
        }
    }
}

fn has_deictic_screen_ref(utterance: &str) -> bool {
    let low = format!(" {} ", utterance.to_ascii_lowercase());
    [
        " this ",
        " this?",
        " this.",
        " here ",
        " here?",
        " screen",
        " page",
        " tab",
        " window",
        " on screen",
        " looking at",
        " selected",
        " error",
        " email",
        " thread",
        " message",
        " pr ",
        " diff",
        " chart",
        " image",
    ]
    .iter()
    .any(|k| low.contains(k))
}

fn looks_like_generation_request(utterance: &str) -> bool {
    let low = utterance.to_ascii_lowercase();
    [
        "write ",
        "draft ",
        "compose ",
        "summarize ",
        "summarise ",
        "explain ",
        "refactor ",
        "fix the bug",
        "review the pr",
        "implement ",
        "analyze ",
        "analyse ",
        "debug ",
        "translate ",
        "rewrite ",
        "organize ",
        "organise ",
        "clean up ",
        "cleanup ",
        "sort files",
        "convert ",
        "compare ",
        "extract ",
        "compile ",
        "build a chart",
        "reschedule ",
        "triage ",
        "shopping list",
        "create a list",
        "make a list",
    ]
    .iter()
    .any(|k| low.contains(k))
        || low.contains(" /")
        || low.contains(" ~/")
}

/// Extract a clean target label for direct single-click commands like
/// `"click on activity"`, `"click the Export button"`, or `"tap Settings"`.
/// Returns `None` for compound multi-step commands (`"and"`, `"then"`, etc.).
fn extract_single_click_target(goal: &str) -> Option<String> {
    let trimmed = goal.trim().trim_end_matches(['.', '!', '?']).trim();
    let low = trimmed.to_ascii_lowercase();
    if [
        " and ", " then ", " after ", " type ", " write ", " enter ", " fill ", " search ",
    ]
    .iter()
    .any(|sep| low.contains(sep))
    {
        return None;
    }
    const PREFIXES: &[&str] = &[
        "click on the ",
        "click on ",
        "click the ",
        "click ",
        "tap on the ",
        "tap on ",
        "tap the ",
        "tap ",
        "press the ",
        "select the ",
        "select ",
        "hit the ",
    ];
    let mut rest = None;
    for p in PREFIXES {
        if low.starts_with(p) {
            rest = Some(trimmed[p.len()..].trim());
            break;
        }
    }
    let mut target = rest?.to_string();
    // Strip trailing " in <KnownApp>" qualifier so `"click Activity in Reflex"` matches `"Activity"`.
    if let Some(app) = find_goal_app_mention(&target) {
        let suffix = format!(" in {}", app.to_ascii_lowercase());
        if target.to_ascii_lowercase().ends_with(&suffix) {
            let keep = target.len().saturating_sub(suffix.len());
            target = target[..keep].trim().to_string();
        }
    }
    for tail in [
        " on the sidebar",
        " in the sidebar",
        " on the left sidebar",
        " in the left sidebar",
        " on the left",
        " on the right",
        " at the top",
        " at the bottom",
        " in the list",
        " from the list",
        " on the page",
        " on screen",
        " channel",
        " button",
        " tab",
        " link",
        " item",
        " icon",
        " menu",
        " option",
        " toggle",
        " switch",
    ] {
        if target.to_ascii_lowercase().ends_with(tail) {
            let keep = target.len().saturating_sub(tail.len());
            target = target[..keep].trim().to_string();
        }
    }
    let clean = target
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | '.' | ',' | '!'))
        .trim();
    if clean.is_empty() || clean.len() > 48 || clean.split_whitespace().count() > 5 {
        return None;
    }
    Some(clean.to_string())
}

fn is_single_verb_gui_goal(goal: &str) -> bool {
    if extract_single_click_target(goal).is_some() {
        return true;
    }
    let low = goal.trim().to_ascii_lowercase();
    if low.contains(" and ") || low.contains(" then ") {
        return false;
    }
    if low.starts_with("check ") {
        // Only treat "check ..." as a pure GUI action when targeting a checkbox control,
        // NOT status/PR/fleet queries like "check PR 2954" or "check tailscale status".
        return low.contains(" box") || low.contains("checkbox");
    }
    [
        "toggle ",
        "uncheck ",
        "close ",
        "dismiss ",
        "minimize ",
        "maximize ",
        "expand ",
        "collapse ",
        "switch to ",
        "focus ",
        "mute",
        "unmute",
    ]
    .iter()
    .any(|p| low.starts_with(p))
}

/// Recognizes short conversational follow-ups ("tell me more", "why?", "try that",
/// "go ahead", "fix it") when a Companion reply is already active on screen.
fn looks_like_conversational_followup(utterance: &str) -> bool {
    let clean = utterance
        .trim()
        .trim_end_matches(['.', '!', '?'])
        .trim()
        .to_ascii_lowercase();
    if clean.is_empty() || clean.split_whitespace().count() > 5 {
        return false;
    }
    matches!(
        clean.as_str(),
        "more"
            | "tell me more"
            | "why"
            | "how"
            | "explain"
            | "elaborate"
            | "continue"
            | "go on"
            | "go ahead"
            | "yes"
            | "yep"
            | "yeah"
            | "sure"
            | "ok"
            | "okay"
            | "no"
            | "nope"
            | "try that"
            | "do it"
            | "do that"
            | "fix it"
            | "thanks"
            | "thank you"
            | "what else"
            | "and"
    )
}

/// Deterministic fast-path classifier for obvious GUI actions, screen Q&A,
/// and agent/writing requests. Returns `None` when genuinely ambiguous so the
/// fast typed `jev-fabric` classifier decides.
fn fast_classify_intent(utterance: &str) -> Option<(VoiceIntent, bool)> {
    let trimmed = utterance.trim();
    let low = trimmed.to_ascii_lowercase();
    let has_gen = looks_like_generation_request(trimmed);
    let deictic = has_deictic_screen_ref(trimmed);

    // 1. Compound "open <App> and write/draft..." -> let Tier-1 open/navigate first, then stateful handoff.
    if has_gen && low.contains(" and ") && OPEN_PREFIXES.iter().any(|p| low.starts_with(p)) {
        return Some((VoiceIntent::GuiAction, false));
    }

    // 2. Unambiguous pure GUI commands -> strictly GuiAction (never leak into Companion LLM).
    if !has_gen && is_single_verb_gui_goal(trimmed) {
        return Some((VoiceIntent::GuiAction, false));
    }

    // 3. Explicit screen-reading / visual Q&A -> ScreenQuestion (skip clicking, attach screen!).
    const SCREEN_Q_PREFIXES: &[&str] = &[
        "what's on my screen",
        "what is on my screen",
        "what's on screen",
        "what is on screen",
        "what's this",
        "what is this",
        "summarize this",
        "summarise this",
        "summary of this",
        "summary of the",
        "give me a summary",
        "send me a summary",
        "explain this",
        "read this",
        "describe this",
        "what error",
        "why is this",
        "who sent this",
        "look at this",
        "tell me about this",
        "check this page",
        "check this tab",
        "what does this say",
        "what does this mean",
        "what's under my cursor",
        "what is under my cursor",
        "what am i pointing at",
        "explain what i'm pointing at",
        "show me what's here",
    ];
    if SCREEN_Q_PREFIXES.iter().any(|p| low.starts_with(p) || low.contains(p)) {
        return Some((VoiceIntent::ScreenQuestion, true));
    }

    // 4. Clear generation / coding / writing requests -> AgentTask (attach screen if deictic).
    if has_gen {
        return Some((VoiceIntent::AgentTask, deictic));
    }

    // 5. General questions, fleet/dev queries & outbound actions -> AgentTask
    // (Note: compiled L0/L1 C23 skills already ran ahead of this classifier!)
    let explicit_cli_or_outbound = [
        "list my ",
        "list what ",
        "check pr ",
        "check my ",
        "check tailscale",
        "check instabox",
        "send post ",
        "post to ",
        "post update ",
    ]
    .iter()
    .any(|p| low.starts_with(p));
    if explicit_cli_or_outbound {
        return Some((VoiceIntent::AgentTask, false));
    }

    let is_question = trimmed.ends_with('?')
        || [
            "what is ",
            "what's ",
            "what are ",
            "who is ",
            "who's ",
            "how do i ",
            "how does ",
            "how many ",
            "how close ",
            "how long ",
            "why is ",
            "why does ",
            "why did ",
            "did we ",
            "did you ",
            "are we ",
            "are the ",
            "is anything ",
            "is the ",
            "where are ",
            "where is ",
            "can you tell me ",
            "tell me ",
        ]
        .iter()
        .any(|p| low.starts_with(p));
    if is_question {
        if deictic {
            return Some((VoiceIntent::ScreenQuestion, true));
        }
        return Some((VoiceIntent::AgentTask, false));
    }

    None
}

fn extract_quoted_control_label(candidate_label: &str) -> Option<&str> {
    let start = candidate_label.find('"')? + 1;
    let end = candidate_label[start..].find('"')? + start;
    let inner = candidate_label[start..end].trim();
    (!inner.is_empty()).then_some(inner)
}

/// Tier-0.5 deterministic AX/DOM exact-click matcher: returns a candidate ONLY
/// when there is a single unambiguous match at the top match tier.
fn find_exact_click_candidate(
    candidates: &ActionCandidates,
    target: &str,
) -> Option<(String, Value, String)> {
    let target_low = target.trim().to_ascii_lowercase();
    let target_tokens = normalize_control_tokens(target);
    if target_low.is_empty() || target_tokens.is_empty() {
        return None;
    }
    let target_norm = target_tokens.join(" ");
    let mut exact: Vec<(String, Value, String)> = Vec::new();
    let mut strong: Vec<(String, Value, String)> = Vec::new();

    for (key, raw_label) in &candidates.labels {
        if !key.starts_with("click_") {
            continue;
        }
        let Some(payload) = candidates.payloads.get(key) else {
            continue;
        };
        let Some(ctrl_name) = extract_quoted_control_label(raw_label) else {
            continue;
        };
        let ctrl_low = ctrl_name.to_ascii_lowercase();
        let ctrl_tokens = normalize_control_tokens(ctrl_name);
        let ctrl_norm = ctrl_tokens.join(" ");
        if ctrl_low == target_low || ctrl_norm == target_norm {
            exact.push((key.clone(), payload.clone(), ctrl_name.to_string()));
        } else if (ctrl_tokens.len() >= target_tokens.len()
            && ctrl_tokens
                .windows(target_tokens.len())
                .any(|w| w == target_tokens.as_slice())
            && ctrl_norm.len() <= target_norm.len() + 22)
            || (ctrl_low.starts_with(&target_low) && ctrl_low.len() <= target_low.len() + 18)
        {
            strong.push((key.clone(), payload.clone(), ctrl_name.to_string()));
        }
    }

    if exact.len() == 1 {
        return exact.into_iter().next();
    }
    if exact.is_empty() && strong.len() == 1 {
        return strong.into_iter().next();
    }
    None
}

// ---- Warm Persistent `jev-fabric -- serve` Client ---------------------------

// ---- VoiceManager & Tier-1 Loop Execution -----------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceEvent {
    pub at_ms: u64,
    pub kind: String,
    pub tier: String,
    pub summary: String,
    pub ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundPreview {
    pub app: String,
    pub title: String,
    pub image_base64: String,
    pub mime_type: String,
    pub background: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReplySnapshot {
    pub pane: String,
    pub harness: String,
    pub profile: String,
    pub status: String,
    pub streaming: bool,
    pub prompt: String,
    pub text: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudCard {
    pub id: String,
    pub title: String,
    pub text: String,
    pub kind: String,
    pub pane: String,
    pub at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudPrompt {
    pub id: String,
    pub title: String,
    pub body: String,
    pub options: Vec<String>,
    pub pane: String,
    pub at_ms: u64,
}

struct ActiveReplyWatch {
    pane: String,
    harness: String,
    profile: String,
    prompt: String,
    started_at_ms: u64,
    baseline_transcript_count: usize,
    baseline_tool_count: usize,
    distilled: bool,
    baseline_screen: String,
    last_text: String,
    last_status: String,
    saw_working: bool,
    streaming: bool,
    updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PausedTask {
    pub id: String,
    pub goal: String,
    pub created_at_ms: u64,
    pub steps_done: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedGoal {
    pub id: String,
    pub goal: String,
    pub queued_at_ms: u64,
}

#[derive(Debug, Clone)]
struct ObservationCache {
    app: String,
    window: String,
    text: String,
    image_path: Option<String>,
    captured_at: Instant,
}

#[derive(Debug, Clone)]
struct PendingConfirmation {
    id: String,
    machine: String,
    app: String,
    window: String,
    using_ardia: bool,
    ardia_bin: Option<String>,
    view_num: Option<u64>,
    payload: Value,
    label: String,
    goal: String,
    created_at_ms: u64,
}

struct RuntimeState {
    phase: String,
    active_goal: Option<String>,
    active_action: Option<String>,
    steering_note: Option<String>,
    paused_stack: Vec<PausedTask>,
    queued_goals: VecDeque<QueuedGoal>,
    pending_confirmation: Option<PendingConfirmation>,
    auto_heal_cooldown: HashMap<String, Instant>,
    obs_ring: Option<ObservationCache>,
    last_cursor: Option<(i32, i32)>,
    bg_preview: Option<BackgroundPreview>,
    last_prewarm: Option<(String, Instant)>,
    last_utterance_at: Option<Instant>,
    events: VecDeque<VoiceEvent>,
    stop_tx: watch::Sender<bool>,
    companion_pane: Option<String>,
    companion_harness: String,
    companion_model: String,
    active_reply: Option<ActiveReplyWatch>,
    hud_card: Option<HudCard>,
    hud_prompt: Option<HudPrompt>,
    hud_answers: HashMap<String, String>,
    hud_status_line: Option<String>,
    agenda: AgendaBoard,
    pending_clarification: Option<ClarificationSlot>,
    last_control: Option<ControlState>,
    last_screen_text: Option<String>,
}

pub struct VoiceManager {
    data_dir: PathBuf,
    settings: Mutex<VoiceSettings>,
    runtime: Mutex<RuntimeState>,
    jev: Mutex<Option<WarmJevInner>>,
    warm_lock: Mutex<()>,
    running_loop: AtomicBool,
    loop_done: tokio::sync::Notify,
    cancel_gen: AtomicU64,
}

struct RunningLoopGuard<'a>(&'a VoiceManager);
impl Drop for RunningLoopGuard<'_> {
    fn drop(&mut self) {
        self.0.running_loop.store(false, Ordering::SeqCst);
        self.0.loop_done.notify_waiters();
    }
}

async fn wait_for_stop(stop_rx: &mut watch::Receiver<bool>) {
    if *stop_rx.borrow() {
        return;
    }
    while stop_rx.changed().await.is_ok() {
        if *stop_rx.borrow() {
            return;
        }
    }
    std::future::pending::<()>().await;
}

fn has_loading_indicator(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    low.contains("loading...")
        || low.contains("loading…")
        || low.contains("please wait")
        || low.contains("aria-busy=\"true\"")
        || low.contains("saving...")
        || low.contains("fetching...")
}

enum GuardedBatchVerdict {
    Execute {
        payloads: Vec<Value>,
        labels: Vec<String>,
        truncated: bool,
    },
    Cancelled,
    HandoffHuman {
        target_label: String,
        payload: Value,
    },
}

impl VoiceManager {
    pub fn new(data_dir: PathBuf) -> Arc<Self> {
        let settings = VoiceSettings::load(&data_dir);
        let agenda = AgendaBoard::load_from_disk(&data_dir);
        let (stop_tx, _) = watch::channel(false);
        Arc::new(Self {
            data_dir,
            settings: Mutex::new(settings),
            runtime: Mutex::new(RuntimeState {
                phase: "idle".into(),
                active_goal: None,
                active_action: None,
                steering_note: None,
                paused_stack: Vec::new(),
                queued_goals: VecDeque::with_capacity(8),
                pending_confirmation: None,
                auto_heal_cooldown: HashMap::new(),
                obs_ring: None,
                last_cursor: None,
                bg_preview: None,
                last_prewarm: None,
                last_utterance_at: None,
                events: VecDeque::with_capacity(32),
                stop_tx,
                companion_pane: None,
                companion_harness: String::new(),
                companion_model: String::new(),
                active_reply: None,
                hud_card: None,
                hud_prompt: None,
                hud_answers: HashMap::new(),
                hud_status_line: None,
                agenda,
                pending_clarification: None,
                last_control: None,
                last_screen_text: None,
            }),
            jev: Mutex::new(None),
            warm_lock: Mutex::new(()),
            running_loop: AtomicBool::new(false),
            loop_done: tokio::sync::Notify::new(),
            cancel_gen: AtomicU64::new(1),
        })
    }

    async fn record_event(&self, kind: &str, tier: &str, summary: impl Into<String>, ms: u64) {
        let mut rt = self.runtime.lock().await;
        if rt.events.len() >= 32 {
            rt.events.pop_front();
        }
        rt.events.push_back(VoiceEvent {
            at_ms: crate::now(),
            kind: kind.into(),
            tier: tier.into(),
            summary: summary.into(),
            ms,
        });
    }

    async fn decide_warm(
        &self,
        request: Value,
        timeout_ms: u64,
        speculative: bool,
    ) -> Result<Value> {
        let token_budget = self.settings.lock().await.loop_token_budget;
        let mut wire = gate::decision_wire(request)?;
        if wire["op"] == "decide" {
            wire["timeoutMs"] = json!(timeout_ms);
            if speculative {
                wire["speculative"] = json!(true);
            }
        } else {
            wire["timeoutMs"] = json!(timeout_ms);
        }

        let mut guard = self.jev.lock().await;
        if guard.is_none() {
            *guard = Some(WarmJevInner::spawn(token_budget).await?);
        }
        let inner = guard.as_mut().unwrap();
        if speculative {
            let prev = *inner.in_flight_speculative.lock().await;
            if let Some(prev_id) = prev {
                inner.cancel_target(prev_id).await;
            }
        }
        let (id, rx) = match inner.send_raw(wire.clone()).await {
            Ok(v) => v,
            Err(_) => {
                // Respawn once if warm session exited or timed out.
                *guard = Some(WarmJevInner::spawn(token_budget).await?);
                guard.as_mut().unwrap().send_raw(wire).await?
            }
        };
        if speculative {
            *guard.as_ref().unwrap().in_flight_speculative.lock().await = Some(id);
        }
        drop(guard);

        let res = timeout(Duration::from_millis(timeout_ms + 1500), rx)
            .await
            .context("decision timed out")?
            .context("decision channel dropped")?;
        if speculative {
            if let Some(ref inner) = *self.jev.lock().await {
                let mut sp = inner.in_flight_speculative.lock().await;
                if *sp == Some(id) {
                    *sp = None;
                }
            }
        }
        res
    }

    pub async fn stop_all(&self) {
        self.cancel_gen.fetch_add(1, Ordering::SeqCst);
        {
            let mut rt = self.runtime.lock().await;
            rt.stop_tx.send_replace(true);
            rt.phase = "idle".into();
            rt.active_goal = None;
            rt.active_action = None;
            rt.steering_note = None;
            rt.bg_preview = None;
            rt.queued_goals.clear();
            rt.paused_stack.clear();
            rt.pending_confirmation = None;
            rt.hud_prompt = None;
        }
        if let Some(ref mut inner) = *self.jev.lock().await {
            let prev = *inner.in_flight_speculative.lock().await;
            if let Some(id) = prev {
                inner.cancel_target(id).await;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn park_pending_confirmation(
        &self,
        machine: &str,
        app_name: &str,
        window_title: &str,
        using_ardia: bool,
        ardia_bin: Option<String>,
        view_num: Option<u64>,
        payload: Value,
        target_label: &str,
        goal: &str,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now_ms = now();
        let red_win = privacy::redact_text(window_title);
        let red_label = privacy::redact_text(target_label);
        let pending = PendingConfirmation {
            id: id.clone(),
            machine: machine.to_owned(),
            app: app_name.to_owned(),
            window: red_win,
            using_ardia,
            ardia_bin,
            view_num,
            payload,
            label: red_label.clone(),
            goal: privacy::redact_text(goal),
            created_at_ms: now_ms,
        };
        let prompt = HudPrompt {
            id: id.clone(),
            title: "Confirm Action".into(),
            body: format!("{red_label} in {app_name}"),
            options: vec!["Confirm".into(), "Cancel".into()],
            pane: String::new(),
            at_ms: now_ms,
        };
        let mut rt = self.runtime.lock().await;
        rt.pending_confirmation = Some(pending);
        rt.hud_prompt = Some(prompt);
        rt.phase = "waiting_for_you".into();
        id
    }

    async fn resolve_pending_confirmation(&self, app: &Shared, approved: bool) -> Result<Value> {
        let pending = {
            let mut rt = self.runtime.lock().await;
            let p = rt.pending_confirmation.take();
            if let Some(ref pend) = p {
                if rt.hud_prompt.as_ref().is_some_and(|h| h.id == pend.id) {
                    rt.hud_prompt = None;
                }
            }
            if rt.phase == "waiting_for_you" {
                rt.phase = "idle".into();
            }
            p
        };
        let Some(pend) = pending else {
            return Ok(json!({"ok": false, "error": "no pending confirmation"}));
        };
        if !approved {
            self.record_event(
                "confirmation_cancelled",
                "tier1",
                format!("Cancelled paused action: {}", pend.label),
                0,
            )
            .await;
            return Ok(json!({
                "ok": true,
                "confirmed": false,
                "cancelled": true,
                "label": pend.label,
                "app": pend.app
            }));
        }
        if now().saturating_sub(pend.created_at_ms) > 60_000 {
            return Ok(json!({
                "ok": false,
                "confirmed": false,
                "error": "confirmation expired (>60s) — please re-issue the command"
            }));
        }
        // Re-verify active app matches before executing with explicit_consent=true!
        let window_matches = if pend.machine == "this-mac" && cfg!(target_os = "macos") {
            frontmost_app_macos()
                .await
                .map(|front| front.eq_ignore_ascii_case(&pend.app))
                .unwrap_or(true)
        } else {
            true
        };
        let dgate = DesktopExecutionGate::run(&DesktopExecutionGateInput {
            cancel_gen_matches: true,
            already_executed: false,
            stale_dom_after_nav: false,
            window_matches,
            privacy_blocked: false,
            consequential_target: true,
            explicit_consent: true,
            is_retry: false,
        });
        if !dgate.execute {
            return Ok(json!({
                "ok": false,
                "confirmed": false,
                "error": "active window changed since confirmation prompt — refused safely",
                "expectedApp": pend.app
            }));
        }
        let started = Instant::now();
        let ok = if pend.using_ardia {
            let bin = pend.ardia_bin.as_deref().unwrap_or("ardia");
            ardia_exec_batch(bin, &[pend.payload.clone()])
                .await
                .unwrap_or(false)
        } else if let Some(vnum) = pend.view_num {
            app.broker
                .dispatch_internal(json!({
                    "op": "call",
                    "machine": pend.machine,
                    "owner": VOICE_OWNER,
                    "origin": "here",
                    "pane": "",
                    "tool": "computer",
                    "args": {
                        "view": vnum,
                        "actions": [pend.payload.clone()],
                        "format": "jpeg",
                        "quality": 60,
                        "max_width": 960,
                        "wait_for": "change",
                        "wait_ms": 450
                    }
                }))
                .await
                .map(|r| r["ok"] == true)
                .unwrap_or(false)
        } else {
            false
        };
        self.runtime.lock().await.obs_ring = None;
        let ms = started.elapsed().as_millis() as u64;
        self.record_event(
            "confirmed_action",
            "tier1",
            format!("Executed confirmed action: {} (ok={ok})", pend.label),
            ms,
        )
        .await;
        Ok(json!({
            "ok": ok,
            "confirmed": true,
            "executed": ok,
            "label": pend.label,
            "app": pend.app,
            "ms": ms
        }))
    }

    async fn apply_agent_cursor_settings(
        &self,
        broker: &Broker,
        machine: &str,
        owner: &str,
        settings: &VoiceSettings,
    ) {
        let _ = broker
            .dispatch_internal(json!({
                "op": "call",
                "machine": machine,
                "owner": owner,
                "origin": "here",
                "pane": "",
                "tool": "set_agent_cursor",
                "args": {
                    "enabled": settings.show_virtual_cursor,
                    "badge": {
                        "show_session_label": settings.show_cursor_badge
                    }
                }
            }))
            .await;
    }

    async fn ensure_live_app(
        &self,
        broker: &Broker,
        machine: &str,
        owner: &str,
        preferred_app: Option<&str>,
        focus: bool,
    ) -> Result<(String, String)> {
        let list = broker
            .dispatch_internal(json!({
                "op": "call",
                "machine": machine,
                "owner": owner,
                "origin": "here",
                "pane": "",
                "tool": "apps",
                "args": {}
            }))
            .await?;
        ensure!(list["ok"] == true, "apps list failed: {list}");
        let raw_text = extract_mcp_text(&list["result"]);
        let visible = parse_visible_apps(&raw_text);
        if let Some(pref) = preferred_app {
            // Prefer selecting an already-running app PID first (works cleanly in background mode!).
            if let Some((pid, app_name, title)) = visible
                .iter()
                .find(|(_, a, _)| a.eq_ignore_ascii_case(pref))
            {
                let args = if focus {
                    json!({ "select": pid, "focus": true })
                } else {
                    json!({ "select": pid })
                };
                if let Ok(sel) = broker
                    .dispatch_internal(json!({
                        "op": "call",
                        "machine": machine,
                        "owner": owner,
                        "origin": "here",
                        "pane": "",
                        "tool": "apps",
                        "args": args
                    }))
                    .await
                {
                    if sel["ok"] == true {
                        return Ok((app_name.clone(), title.clone()));
                    }
                }
            }
            // Otherwise launch the requested app.
            let launch_args = if focus {
                json!({ "launch": pref, "focus": true })
            } else {
                json!({ "launch": pref })
            };
            if let Ok(res) = broker
                .dispatch_internal(json!({
                    "op": "call",
                    "machine": machine,
                    "owner": owner,
                    "origin": "here",
                    "pane": "",
                    "tool": "apps",
                    "args": launch_args
                }))
                .await
            {
                if res["ok"] == true {
                    return Ok((pref.to_string(), String::new()));
                }
            }
        }
        // Pick frontmost user app (skipping Reflex and macOS system alert/overlay daemons).
        const SKIP_OVERLAY_APPS: &[&str] = &[
            "Reflex",
            "CoreServicesUIAgent",
            "UserNotificationCenter",
            "NotificationCenter",
            "Spotlight",
            "Control Center",
            "SystemUIServer",
            "WindowManager",
            "loginwindow",
            "universalAccessAuthWarn",
            "SecurityAgent",
        ];
        let picked = visible
            .iter()
            .find(|(_, a, _)| !SKIP_OVERLAY_APPS.iter().any(|s| a.eq_ignore_ascii_case(s)))
            .or_else(|| visible.first())
            .cloned()
            .context("No visible application window found")?;
        let sel_args = if focus {
            json!({ "select": picked.0, "focus": true })
        } else {
            json!({ "select": picked.0 })
        };
        let sel = broker
            .dispatch_internal(json!({
                "op": "call",
                "machine": machine,
                "owner": owner,
                "origin": "here",
                "pane": "",
                "tool": "apps",
                "args": sel_args
            }))
            .await?;
        ensure!(sel["ok"] == true, "apps select failed: {sel}");
        Ok((picked.1, picked.2))
    }

    async fn acquire_voice_lease(
        &self,
        broker: &Broker,
        machine: &str,
        owner: &str,
        observe: bool,
        foreground: bool,
    ) -> Result<Value> {
        let req_payload = json!({
            "op": "request",
            "machine": machine,
            "owner": owner,
            "origin": "here",
            "pane": "",
            "observe": observe,
            "foreground": foreground
        });
        let first = broker.dispatch_internal(req_payload.clone()).await;
        let idle_now = !self.running_loop.load(Ordering::SeqCst);
        let needs_reacquire = match &first {
            Ok(v) => {
                (v["ok"] == true && v["result"]["state"] == "paused")
                    || (v["ok"] == true && v["result"]["busy"] == true && idle_now)
                    || (v["ok"] != true
                        && v["error"]
                            .as_str()
                            .unwrap_or("")
                            .contains("Release before changing permissions"))
            }
            Err(e) => e.to_string().contains("Release before changing permissions"),
        };
        if needs_reacquire {
            let _ = broker
                .dispatch_internal(json!({
                    "op": "release",
                    "machine": machine,
                    "owner": owner,
                    "origin": "here",
                    "pane": ""
                }))
                .await;
            return broker.dispatch_internal(req_payload).await;
        }
        first
    }

    async fn execute_tier0(&self, broker: &Broker, machine: &str, action: &Tier0Action) -> Result<Value> {
        let req_owner = VOICE_OWNER;
        // Ensure active control session on target machine.
        let _ = self
            .acquire_voice_lease(broker, machine, req_owner, false, true)
            .await?;

        match action {
            Tier0Action::Stop => {
                self.stop_all().await;
                return Ok(json!({"action": "stop", "stopped": true}));
            }
            Tier0Action::OpenApp(app) => {
                let reply = broker
                    .dispatch_internal(json!({
                        "op": "call",
                        "machine": machine,
                        "owner": req_owner,
                        "origin": "here",
                        "pane": "",
                        "tool": "apps",
                        "args": { "launch": app, "focus": true }
                    }))
                    .await?;
                ensure!(reply["ok"] == true, "Tier-0 app launch failed: {reply}");
                return Ok(reply["result"].clone());
            }
            Tier0Action::OpenUrl(url) => {
                let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
                let _ = Command::new(opener).arg(url).spawn();
                return Ok(json!({"action": "open_url", "url": url}));
            }
            _ => {}
        }

        // For keyboard/scroll/dictate, select frontmost app on live MCP session,
        // grab a cheap view and dispatch via `computer` (or native `ardia` for Ardia scroll).
        let (front_app, _) = self
            .ensure_live_app(broker, machine, req_owner, None, true)
            .await?;
        if front_app.eq_ignore_ascii_case("Ardia") {
            if let (Tier0Action::Scroll { direction, amount }, Some(bin)) =
                (action, resolve_ardia_bin())
            {
                let _ = ardia_here(&bin).await;
                let px = (amount * 100).to_string();
                let ok = ardia_exec_batch(&bin, &[json!(["scroll", direction, px])])
                    .await
                    .unwrap_or(false);
                if ok {
                    return Ok(json!({"action": "ardia_scroll", "direction": direction, "ok": true}));
                }
            }
        }
        let view_res = broker
            .dispatch_internal(json!({
                "op": "call",
                "machine": machine,
                "owner": req_owner,
                "origin": "here",
                "pane": "",
                "tool": "computer",
                "args": { "format": "jpeg", "quality": 60, "max_width": 960, "image_only": true }
            }))
            .await?;
        ensure!(view_res["ok"] == true, "Tier-0 live view failed: {view_res}");
        let view_num = view_res["result"]["_meta"]["ai.cua/live"]["view"]
            .as_u64()
            .context("Missing live view number")?;
        let raw_text = extract_mcp_text(&view_res["result"]);
        let (cx, cy) = parse_window_center(&raw_text, 960);

        let act_json = match action {
            Tier0Action::Scroll { direction, amount } => {
                json!({"scroll": {"x": cx, "y": cy, "direction": direction, "amount": amount}})
            }
            Tier0Action::Hotkey(keys) => {
                let key_ref = keys.last().map(String::as_str).unwrap_or("");
                match key_ref {
                    "z" => json!({"shortcut": "undo"}),
                    "s" => json!({"shortcut": "save"}),
                    "f" => json!({"shortcut": "find"}),
                    "a" => json!({"shortcut": "select_all"}),
                    _ => {
                        // Fall back to legacy hotkey tool for copy/paste/back/reload.
                        let reply = broker
                            .dispatch_internal(json!({
                                "op": "call",
                                "machine": machine,
                                "owner": req_owner,
                                "origin": "here",
                                "pane": "",
                                "tool": "hotkey",
                                "args": {"keys": keys}
                            }))
                            .await?;
                        ensure!(reply["ok"] == true, "Tier-0 hotkey failed: {reply}");
                        return Ok(reply["result"].clone());
                    }
                }
            }
            Tier0Action::PressKey(key) => json!({"key": key}),
            Tier0Action::Dictate(text_body) => json!({"insert": text_body}),
            Tier0Action::Stop | Tier0Action::OpenApp(_) | Tier0Action::OpenUrl(_) => unreachable!(),
        };

        let reply = broker
            .dispatch_internal(json!({
                "op": "call",
                "machine": machine,
                "owner": req_owner,
                "origin": "here",
                "pane": "",
                "tool": "computer",
                "args": {
                    "view": view_num,
                    "actions": [act_json],
                    "format": "jpeg",
                    "quality": 60,
                    "max_width": 960,
                    "wait_for": "change",
                    "wait_ms": 80
                }
            }))
            .await?;
        ensure!(reply["ok"] == true, "Tier-0 live action failed: {reply}");
        Ok(reply["result"].clone())
    }

    /// Run a bounded Doom-style Tier-1 CUA loop:
    /// persistent `cua-driver live` + warm `jev-fabric -- serve` + proven `CuaLoopGuard` + `CuaLoopFuel`.
    pub async fn run_tier1_loop(
        &self,
        broker: &Broker,
        machine: &str,
        goal: &str,
        max_steps_override: Option<u64>,
        watch_only: bool,
    ) -> Result<Value> {
        let settings = self.settings.lock().await.clone();
        let max_steps = max_steps_override
            .unwrap_or(settings.loop_max_steps)
            .clamp(1, 200);
        let max_unchanged = settings.loop_max_unchanged.clamp(1, 10);

        // If a prior loop is actively unwinding from `/api/voice/stop`, wait briefly
        // (up to 1.5s) for its RunningLoopGuard to release rather than returning HTTP 400!
        let mut acquired = !self.running_loop.swap(true, Ordering::SeqCst);
        if !acquired {
            let wait_deadline = Instant::now() + Duration::from_millis(1500);
            while Instant::now() < wait_deadline {
                let stopping = *self.runtime.lock().await.stop_tx.borrow();
                if !stopping && self.running_loop.load(Ordering::SeqCst) {
                    break;
                }
                let notified = self.loop_done.notified();
                if !self.running_loop.swap(true, Ordering::SeqCst) {
                    acquired = true;
                    break;
                }
                let rem = wait_deadline.saturating_duration_since(Instant::now());
                let _ = timeout(rem.min(Duration::from_millis(100)), notified).await;
                if !self.running_loop.swap(true, Ordering::SeqCst) {
                    acquired = true;
                    break;
                }
            }
        }
        ensure!(acquired, "another CUA loop is already active");
        let _loop_guard = RunningLoopGuard(self);
        let started = Instant::now();
        let mut stop_rx = {
            let mut rt = self.runtime.lock().await;
            rt.stop_tx.send_replace(false);
            rt.phase = "running_tier1".into();
            rt.active_goal = Some(privacy::redact_text(goal));
            rt.active_action = None;
            rt.stop_tx.subscribe()
        };

        let outcome = self
            .run_tier1_loop_inner(
                broker,
                machine,
                goal,
                &settings,
                max_steps,
                max_unchanged,
                watch_only,
                &mut stop_rx,
            )
            .await;

        drop(_loop_guard);
        {
            let mut rt = self.runtime.lock().await;
            rt.phase = "idle".into();
            rt.active_goal = None;
            rt.active_action = None;
            rt.steering_note = None;
            rt.bg_preview = None;
            rt.obs_ring = None;
        }
        let elapsed_ms = started.elapsed().as_millis() as u64;
        match &outcome {
            Ok(v) => {
                let status = text(v, "status");
                self.record_event(
                    "tier1_loop",
                    "tier1",
                    format!(
                        "{} ({} steps): {}",
                        status,
                        v["steps"].as_u64().unwrap_or(0),
                        privacy::redact_text(goal)
                    ),
                    elapsed_ms,
                )
                .await;
                if status == "completed" {
                    let goal_c = privacy::redact_text(goal);
                    let app_c = text(v, "app").to_owned();
                    let summary_c = v["actions"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|a| a["labels"].as_array())
                                .flatten()
                                .filter_map(Value::as_str)
                                .take(4)
                                .collect::<Vec<_>>()
                                .join(" -> ")
                        })
                        .unwrap_or_default();
                    let cua_actions = v["cuaActions"].as_array().cloned().unwrap_or_default();
                    let can_distill = !has_destructive_hint(goal)
                        && !cua_actions.is_empty()
                        && cua_actions.len() <= 6;
                    tokio::spawn(async move {
                        let mut rem_args: Vec<String> = vec![
                            "remember".into(),
                            "tier1".into(),
                            goal_c.clone(),
                        ];
                        if !app_c.is_empty() {
                            rem_args.push("--app".into());
                            rem_args.push(app_c);
                        }
                        if !summary_c.is_empty() {
                            rem_args.push("--output".into());
                            rem_args.push(summary_c);
                        }
                        let rem_refs: Vec<&str> = rem_args.iter().map(String::as_str).collect();
                        let _ = run_voice_core(&rem_refs, None).await;
                        if can_distill {
                            let payload = json!({
                                "utterance": goal_c,
                                "cuaActions": cua_actions,
                            })
                            .to_string();
                            let _ = run_voice_core(&["distill-turn"], Some(&payload)).await;
                        }
                    });
                } else if status == "escalate_agent" {
                    let goal_c = privacy::redact_text(goal);
                    let app_c = text(v, "app").to_owned();
                    let reason_c = text(v, "reason").to_owned();
                    tokio::spawn(async move {
                        let _ = run_voice_core(
                            &[
                                "record-replay",
                                "tier1_escalated",
                                "tier1",
                                &goal_c,
                                "--app",
                                &app_c,
                                "--reason",
                                &reason_c,
                            ],
                            None,
                        )
                        .await;
                    });
                }
            }
            Err(e) => {
                self.record_event("tier1_error", "tier1", e.to_string(), elapsed_ms)
                    .await;
            }
        }
        outcome
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_tier1_loop_inner(
        &self,
        broker: &Broker,
        machine: &str,
        goal: &str,
        settings: &VoiceSettings,
        max_steps: u64,
        max_unchanged: u64,
        watch_only: bool,
        stop_rx: &mut watch::Receiver<bool>,
    ) -> Result<Value> {
        let loop_started = Instant::now();
        let owner = VOICE_OWNER;
        let goal_low = goal.to_ascii_lowercase();
        let wants_foreground = goal_low.contains("in the foreground")
            || goal_low.contains("bring to front")
            || goal_low.contains("show me");
        let background_mode = !watch_only
            && !wants_foreground
            && (settings.background_mode || goal_low.contains("in the background"));
        let req = self
            .acquire_voice_lease(broker, machine, owner, watch_only, !watch_only && !background_mode)
            .await?;
        ensure!(
            req["ok"] == true && req["result"]["state"] == "active",
            "Desktop access unavailable: {req}"
        );
        self.apply_agent_cursor_settings(broker, machine, owner, settings)
            .await;

        let preferred_app = find_goal_app_mention(goal);
        if let Some(ref pref) = preferred_app {
            let mut rt = self.runtime.lock().await;
            rt.active_action = Some(format!("Opening {pref}"));
        }
        let (app_name, initial_title) = self
            .ensure_live_app(
                broker,
                machine,
                owner,
                preferred_app.as_deref(),
                !watch_only && !background_mode,
            )
            .await?;
        {
            let mut rt = self.runtime.lock().await;
            if rt.active_action.is_none() && !app_name.is_empty() {
                rt.active_action = Some(format!("Checking {app_name}"));
            }
        }
        let init_ms = loop_started.elapsed().as_millis() as u64;

        let ardia_bin = if app_name.eq_ignore_ascii_case("Ardia") {
            resolve_ardia_bin()
        } else {
            None
        };
        let mut ardia_bg_tab = false;
        if let (Some(ref bin), true) = (&ardia_bin, background_mode) {
            if let Some(bg_url) = extract_goal_url(goal) {
                if ardia_open_background_tab(bin, &bg_url).await {
                    ardia_bg_tab = true;
                }
            }
        }

        let max_cycles = 3u64;
        let mut fuel = CuaLoopFuel::new(CuaLoopFuelParams {
            max_steps,
            max_unchanged,
            max_cycles,
        })
        .map_err(|e| anyhow::anyhow!("CuaLoopFuel init failed: {e:?}"))?;

        let mut world = WorldModel::new();
        let mut last_view_num: Option<u64> = None;
        let mut actions_taken: Vec<Value> = Vec::new();
        let mut cua_actions_taken: Vec<Value> = Vec::new();
        if let Some(ref pref) = preferred_app {
            cua_actions_taken.push(json!({"tool": "launch_app", "args": {"app_name": pref}}));
        }
        let mut token_budget_ok = true;
        let mut carried_view: Option<(Value, u64)> = None;
        let loop_cancel_gen = self.cancel_gen.load(Ordering::SeqCst);
        let mut executed_action_keys: HashSet<String> = HashSet::new();

        for _tick in 0..(max_steps.saturating_mul(2).max(4)) {
            let cancelled = *stop_rx.borrow()
                || self.cancel_gen.load(Ordering::SeqCst) != loop_cancel_gen;

            // Ardia fast-path: use Ardia's DOM snapshot + batched commands ONLY when
            // Ardia's active tab actually has interactive refs AND matches the visible
            // window (or contains the requested target). If Ardia reports a 0-ref canvas
            // tab or a different window/Space (e.g. PokeRogue while user is viewing Discord),
            // fall straight through to `cua-driver` live vision + macOS AX tree!
            let ardia_tab = if let Some(ref bin) = ardia_bin {
                let t_view = Instant::now();
                let res = if ardia_bg_tab {
                    ardia_session_snap(bin).await
                } else {
                    ardia_here(bin).await
                };
                res.and_then(|tab| {
                    if !ardia_bg_tab {
                        if tab.refs.is_empty() {
                            return None;
                        }
                        let title_matches = initial_title.is_empty()
                            || tab.title.is_empty()
                            || titles_overlap(&initial_title, &tab.title);
                        let goal_matches = has_goal_match_in_ardia_refs(&tab.refs, goal);
                        if !title_matches && !goal_matches {
                            return None;
                        }
                        if extract_single_click_target(goal).is_some() && !goal_matches {
                            return None;
                        }
                    }
                    Some((tab, t_view.elapsed().as_millis() as u64))
                })
            } else {
                None
            };

            let (view_res_opt, view_num, view_fresh, view_ms, window_title, safe_text, mut candidates, using_ardia) =
                if let Some((tab, vms)) = ardia_tab {
                    let combined_title = format!("{} {}", tab.title, tab.url);
                    let privacy_blocked = privacy::is_privacy_blocked(
                        &app_name,
                        "",
                        &combined_title,
                        &settings.excluded_apps,
                        settings.privacy_shield,
                    );
                    if privacy_blocked {
                        let _ = broker
                            .dispatch_internal(json!({
                                "op": "handoff",
                                "machine": machine,
                                "owner": owner,
                                "origin": "here",
                                "pane": ""
                            }))
                            .await;
                        return Ok(json!({
                            "status": "handoff_human",
                            "reason": "privacy_shield",
                            "app": app_name,
                            "window": privacy::redact_text(&tab.title),
                            "initMs": init_ms,
                            "totalMs": loop_started.elapsed().as_millis() as u64,
                            "steps": fuel.state().steps,
                            "actions": actions_taken,
                            "worldTrace": world.export_trace()
                        }));
                    }
                    // Include concise readable page text alongside interactive elements so both
                    // Schema WorldModel and jev-fabric can observe confirmation banners,
                    // validation errors, and async loading states!
                    let bin = ardia_bin.as_deref().unwrap_or("ardia");
                    let mut tab = tab;
                    let mut readable = tokio::select! {
                        _ = wait_for_stop(stop_rx) => {
                            return Ok(json!({
                                "status": "cancelled",
                                "reason": "stopped_mid_observe",
                                "app": app_name,
                                "initMs": init_ms,
                                "totalMs": loop_started.elapsed().as_millis() as u64,
                                "steps": fuel.state().steps,
                                "actions": actions_taken,
                                "worldTrace": world.export_trace()
                            }));
                        }
                        r = ardia_here_read(bin) => r.unwrap_or_default(),
                    };
                    // If the page is mid-transition (showing a loading spinner/placeholder),
                    // poll briefly (up to 1.6s, cancellable) so async buttons/data finish mounting!
                    if has_loading_indicator(&readable) || has_loading_indicator(&tab.snapshot_text) {
                        for _ in 0..4 {
                            tokio::select! {
                                _ = wait_for_stop(stop_rx) => {
                                    return Ok(json!({
                                        "status": "cancelled",
                                        "reason": "stopped_during_loading_settle",
                                        "app": app_name,
                                        "initMs": init_ms,
                                        "totalMs": loop_started.elapsed().as_millis() as u64,
                                        "steps": fuel.state().steps,
                                        "actions": actions_taken,
                                        "worldTrace": world.export_trace()
                                    }));
                                }
                                _ = tokio::time::sleep(Duration::from_millis(400)) => {}
                            }
                            if let Some(fresh_tab) = ardia_here(bin).await {
                                tab = fresh_tab;
                            }
                            readable = ardia_here_read(bin).await.unwrap_or_default();
                            if !has_loading_indicator(&readable) && !has_loading_indicator(&tab.snapshot_text) {
                                break;
                            }
                        }
                    }
                    let raw = if readable.is_empty() {
                        format!("URL: {}\nTitle: {}\n{}", tab.url, tab.title, tab.snapshot_text)
                    } else {
                        format!(
                            "URL: {}\nTitle: {}\nPage text:\n{}\n\nInteractive elements:\n{}",
                            tab.url,
                            tab.title,
                            truncate_chars(&readable, 1400),
                            tab.snapshot_text
                        )
                    };
                    let safe = if settings.privacy_shield {
                        privacy::redact_text(&raw)
                    } else {
                        raw
                    };
                    let cands = build_ardia_candidates(&tab.refs, goal, watch_only);
                    (None, None, true, vms, tab.title, safe, cands, true)
                } else {
                    let (view_res, vms) = if let Some(prev) = carried_view.take() {
                        prev
                    } else {
                        let t_view = Instant::now();
                        let mut res = broker
                            .dispatch_internal(json!({
                                "op": "call",
                                "machine": machine,
                                "owner": owner,
                                "origin": "here",
                                "pane": "",
                                "tool": "computer",
                                "args": {
                                    "format": "jpeg",
                                    "quality": 70,
                                    "max_width": 1280
                                }
                            }))
                            .await;
                        // If a background window is 100% occluded behind a maximized app,
                        // macOS ScreenCaptureKit cannot capture it — gracefully promote to
                        // foreground once (like Benson's BackgroundModePolicy) rather than failing.
                        if res.is_err() && background_mode {
                            world.record_surprise(format!(
                                "Background window for {app_name} was occluded — promoting to foreground"
                            ));
                            if let Ok(fg_req) = self
                                .acquire_voice_lease(broker, machine, owner, false, true)
                                .await
                            {
                                if fg_req["ok"] == true && fg_req["result"]["state"] == "active" {
                                    #[cfg(target_os = "macos")]
                                    {
                                        let _ = Command::new("open")
                                            .args(["-a", &app_name])
                                            .status()
                                            .await;
                                        tokio::time::sleep(Duration::from_millis(250)).await;
                                    }
                                    let _ = self
                                        .ensure_live_app(broker, machine, owner, Some(&app_name), true)
                                        .await;
                                    res = broker
                                        .dispatch_internal(json!({
                                            "op": "call",
                                            "machine": machine,
                                            "owner": owner,
                                            "origin": "here",
                                            "pane": "",
                                            "tool": "computer",
                                            "args": {
                                                "format": "jpeg",
                                                "quality": 70,
                                                "max_width": 1280
                                            }
                                        }))
                                        .await;
                                }
                            }
                        }
                        (res?, t_view.elapsed().as_millis() as u64)
                    };
                    if view_res["ok"] != true {
                        return Ok(json!({
                            "status": "escalate_agent",
                            "reason": "live view failed",
                            "app": app_name,
                            "initMs": init_ms,
                            "totalMs": loop_started.elapsed().as_millis() as u64,
                            "steps": fuel.state().steps,
                            "actions": actions_taken,
                            "worldTrace": world.export_trace()
                        }));
                    }

                    let live_meta = &view_res["result"]["_meta"]["ai.cua/live"];
                    let vnum = live_meta["view"].as_u64();
                    let vfresh = vnum.is_some() && vnum != last_view_num;
                    let raw_text = extract_mcp_text(&view_res["result"]);
                    let wtitle = parse_window_title(&raw_text)
                        .or_else(|| extract_first_static_title(&raw_text))
                        .unwrap_or_else(|| initial_title.clone());
                    let header_hint = format!(
                        "{} {}",
                        wtitle,
                        extract_first_static_title(&raw_text).unwrap_or_default()
                    );
                    let (cx, cy) = parse_window_center(&raw_text, 1280);

                    let privacy_blocked = privacy::is_privacy_blocked(
                        &app_name,
                        "",
                        &header_hint,
                        &settings.excluded_apps,
                        settings.privacy_shield,
                    );
                    if privacy_blocked {
                        let _ = broker
                            .dispatch_internal(json!({
                                "op": "handoff",
                                "machine": machine,
                                "owner": owner,
                                "origin": "here",
                                "pane": ""
                            }))
                            .await;
                        return Ok(json!({
                            "status": "handoff_human",
                            "reason": "privacy_shield",
                            "app": app_name,
                            "window": privacy::redact_text(&wtitle),
                            "initMs": init_ms,
                            "totalMs": loop_started.elapsed().as_millis() as u64,
                            "steps": fuel.state().steps,
                            "actions": actions_taken,
                            "worldTrace": world.export_trace()
                        }));
                    }

                    let safe = if settings.privacy_shield {
                        privacy::redact_text(&raw_text)
                    } else {
                        raw_text
                    };
                    let cands = build_action_criteria(&safe, goal, cx, cy, watch_only);
                    (Some(view_res), vnum, vfresh, vms, wtitle, safe, cands, false)
                };

            // Ground current frame into Schema WorldModel: semantic state hash,
            // auto-diff vs previous screen, surprise/no-op/cycle recording, and
            // physical removal of banned dead-end actions on this exact state.
            let obs = world.observe(&app_name, &window_title, &safe_text);
            // Keep the Warm Observation Ring fresh while a loop is actively running (zero idle CPU).
            {
                let mut rt = self.runtime.lock().await;
                rt.obs_ring = Some(ObservationCache {
                    app: app_name.clone(),
                    window: privacy::redact_text(&window_title),
                    text: truncate_chars(&safe_text, 2400),
                    image_path: None,
                    captured_at: Instant::now(),
                });
            }
            let steering_override = self.runtime.lock().await.steering_note.clone();
            let effective_goal = match steering_override {
                Some(ref note) if !note.is_empty() => format!(
                    "USER COURSE-CORRECTION (HIGHEST PRIORITY — OVERRIDES ORIGINAL GOAL): {note}. (Original goal: {goal})"
                ),
                _ => goal.to_owned(),
            };
            let screen_changed = obs.screen_changed;
            let revisited_state = obs.revisited;

            // Update CuaLoopFuel with the observed outcome of the prior step (if any).
            if obs.had_prior_action {
                let _ = fuel.step(CuaLoopFuelInput {
                    act: true,
                    screen_changed,
                    revisited_state,
                    halted: false,
                });
            }

            let banned_here = world.filter_banned(obs.digest, &mut candidates);
            let all_candidates_banned = !watch_only && candidates.payloads.is_empty();

            // Tier-0.5 deterministic AX/DOM exact-click fast-path (~100ms, $0 model calls):
            // If the user gave a direct single-click command (e.g., "click on activity")
            // and the live accessibility tree / Ardia DOM has a single unambiguous match,
            // execute it immediately and finish cleanly — never loop or escalate!
            if fuel.state().steps == 0
                && !watch_only
                && !(settings.confirm_outbound && has_destructive_hint(goal))
            {
                if let Some(target) = extract_single_click_target(goal) {
                    if let Some((key, payload, pretty_label)) =
                        find_exact_click_candidate(&candidates, &target)
                    {
                        // Route Tier-0.5 through the SAME single DesktopExecutionGate choke point as Tier-1!
                        let raw_label = candidates
                            .labels
                            .get(&key)
                            .cloned()
                            .unwrap_or_else(|| format!("click {pretty_label}"));
                        let guarded = self
                            .evaluate_guarded_batch(
                                broker,
                                machine,
                                owner,
                                &app_name,
                                &safe_text,
                                settings.confirm_outbound,
                                obs.digest,
                                0,
                                loop_cancel_gen,
                                stop_rx,
                                &mut executed_action_keys,
                                &[payload],
                                &[raw_label],
                            )
                            .await;
                        let safe_payload = match guarded {
                            GuardedBatchVerdict::Cancelled => {
                                return Ok(json!({
                                    "status": "cancelled",
                                    "reason": "cancel_gen_fenced",
                                    "app": app_name,
                                    "initMs": init_ms,
                                    "totalMs": loop_started.elapsed().as_millis() as u64,
                                    "steps": 0,
                                    "actions": actions_taken,
                                    "worldTrace": world.export_trace()
                                }));
                            }
                            GuardedBatchVerdict::HandoffHuman {
                                target_label,
                                payload,
                            } => {
                                let confirm_id = self
                                    .park_pending_confirmation(
                                        machine,
                                        &app_name,
                                        &window_title,
                                        using_ardia,
                                        ardia_bin.clone(),
                                        view_num,
                                        payload,
                                        &target_label,
                                        goal,
                                    )
                                    .await;
                                return Ok(json!({
                                    "status": "handoff_human",
                                    "reason": "consequential_target",
                                    "confirmationId": confirm_id,
                                    "targetLabel": target_label,
                                    "app": app_name,
                                    "window": privacy::redact_text(&window_title),
                                    "initMs": init_ms,
                                    "totalMs": loop_started.elapsed().as_millis() as u64,
                                    "steps": 0,
                                    "actions": actions_taken,
                                    "worldTrace": world.export_trace()
                                }));
                            }
                            GuardedBatchVerdict::Execute { payloads, .. } => {
                                match payloads.into_iter().next() {
                                    Some(p) => p,
                                    None => continue,
                                }
                            }
                        };
                        {
                            let mut rt = self.runtime.lock().await;
                            rt.active_action = Some(format!("Clicking {pretty_label}"));
                        }
                        let t_act = Instant::now();
                        let ok = if using_ardia {
                            let bin = ardia_bin.as_deref().unwrap_or("ardia");
                            ardia_exec_batch(bin, &[safe_payload]).await.unwrap_or(false)
                        } else if let Some(vnum) = view_num {
                            broker
                                .dispatch_internal(json!({
                                    "op": "call",
                                    "machine": machine,
                                    "owner": owner,
                                    "origin": "here",
                                    "pane": "",
                                    "tool": "computer",
                                    "args": {
                                        "view": vnum,
                                        "actions": [safe_payload],
                                        "format": "jpeg",
                                        "quality": 60,
                                        "max_width": 960,
                                        "wait_for": "change",
                                        "wait_ms": 450
                                    }
                                }))
                                .await
                                .map(|r| r["ok"] == true)
                                .unwrap_or(false)
                        } else {
                            false
                        };
                        let act_ms = t_act.elapsed().as_millis() as u64;
                        if ok {
                            actions_taken.push(json!({
                                "step": 1,
                                "batch": [key],
                                "labels": [format!("click {pretty_label}")],
                                "fastExactClick": true,
                                "viewMs": view_ms,
                                "decideMs": 0,
                                "actMs": act_ms,
                                "ok": true
                            }));
                            return Ok(json!({
                                "status": "completed",
                                "tier05": true,
                                "background": background_mode,
                                "app": app_name,
                                "window": privacy::redact_text(&window_title),
                                "initMs": init_ms,
                                "totalMs": loop_started.elapsed().as_millis() as u64,
                                "steps": 1,
                                "actions": actions_taken,
                                "worldTrace": world.export_trace()
                            }));
                        }
                    }
                }
            }

            // Build follow-up batch criteria (same actionable options + "none" to stop the batch).
            let mut batch_criteria = candidates.criteria.clone();
            if let Some(obj) = batch_criteria.as_object_mut() {
                obj.remove("wait");
                obj.remove("escalate");
                obj.insert(
                    "none".into(),
                    json!("Stop the batch here and re-observe before taking another action"),
                );
            }

            let phase = if obs.revisited || !obs.screen_changed || !banned_here.is_empty() {
                "recover"
            } else {
                "plan"
            };

            // Controlled-context decision call: feed grounded state, exact worldDiff,
            // visit count, banned dead actions, surprises, and append-only timeline.
            let mut decide_req = json!({
                "state": {
                    "goal": privacy::redact_text(&effective_goal),
                    "phase": phase,
                    "app": app_name,
                    "window": privacy::redact_text(&window_title),
                    "step": fuel.state().steps,
                    "maxSteps": max_steps,
                    "stateVisitCount": obs.visit_count,
                    "worldDiff": obs.diff,
                    "bannedHere": banned_here,
                    "surprises": world.recent_surprises(4),
                    "timeline": world.recent_timeline(6),
                    "screenText": truncate_chars(&safe_text, 6000),
                },
                "questions": {
                    "goal_done": {
                        "type": "boolean",
                        "instructions": "Is the user's goal already satisfied (considering both the current screen AND actions already completed in timeline)? For single-action goals like 'click X', if timeline shows X was clicked cleanly and the screen responded or X is now active, answer true."
                    },
                    "risk_high": {
                        "type": "boolean",
                        "instructions": "Would taking the next step send an external message/email/post, delete data, make a payment/purchase, or approve a security/account dialog?"
                    },
                    "needs_generation": {
                        "type": "boolean",
                        "instructions": "Does completing the next step require composing original freeform prose or code that the user did not explicitly dictate?"
                    },
                    "action": {
                        "type": "choice",
                        "instructions": "Pick the first best next desktop action toward the user's goal (obeying any USER COURSE-CORRECTION with highest priority). If the page is still updating or a button click you just made takes a moment to reveal the next controls/options, pick 'wait' so the page can finish updating. Only pick 'escalate' if previous actions failed/no-op'd (see surprises & bannedHere) and the goal genuinely cannot be completed with the remaining controls.",
                        "criteria": candidates.criteria
                    },
                    "action_2": {
                        "type": "choice",
                        "instructions": "If you are certain of the immediate 2nd action to batch right after 'action' on the same stable layout (e.g. next keypad digit, or filling a 2nd form field, or clicking Submit right after filling an input — NOT across a modal or tab switch), pick it; otherwise pick 'none'.",
                        "criteria": batch_criteria
                    },
                    "action_3": {
                        "type": "choice",
                        "instructions": "If 'action_2' is not 'none' and you are certain of an immediate 3rd action to batch right after 'action_2' on the same stable layout, pick it; otherwise pick 'none'.",
                        "criteria": batch_criteria
                    },
                    "likely_done_after": {
                        "type": "boolean",
                        "instructions": "Will the user's goal be completely satisfied immediately after executing the chosen action(s) (action, action_2, action_3)?"
                    }
                }
            });

            if !using_ardia {
                if let Some(ref view_res) = view_res_opt {
                    if let Some((b64, mime)) = extract_mcp_image(&view_res["result"]) {
                        // Publish live Mini-PiP preview thumbnail while working in background mode
                        // (even when the decision provider is text-only TypeSafe).
                        if background_mode {
                            let mut rt = self.runtime.lock().await;
                            rt.bg_preview = Some(BackgroundPreview {
                                app: app_name.clone(),
                                title: privacy::redact_text(&window_title),
                                image_base64: b64.clone(),
                                mime_type: mime.clone(),
                                background: true,
                            });
                        }
                        if gate::supports_images() {
                            decide_req["images"] = json!([{
                                "type": "image",
                                "data": b64,
                                "mimeType": mime
                            }]);
                        }
                    }
                }
            } else if using_ardia && background_mode {
                let mut rt = self.runtime.lock().await;
                rt.bg_preview = Some(BackgroundPreview {
                    app: app_name.clone(),
                    title: privacy::redact_text(&window_title),
                    image_base64: String::new(),
                    mime_type: "image/jpeg".into(),
                    background: true,
                });
            }

            let t_decide = Instant::now();
            let decision = tokio::select! {
                _ = wait_for_stop(stop_rx) => {
                    return Ok(json!({
                        "status": "cancelled",
                        "reason": "stopped_mid_decide",
                        "app": app_name,
                        "initMs": init_ms,
                        "totalMs": loop_started.elapsed().as_millis() as u64,
                        "steps": fuel.state().steps,
                        "actions": actions_taken,
                        "worldTrace": world.export_trace()
                    }));
                }
                res = self.decide_warm(decide_req, 12_000, false) => match res {
                    Ok(v) => v,
                    Err(e) => {
                        return Ok(json!({
                            "status": "escalate_agent",
                            "reason": format!("decision error: {e}"),
                            "app": app_name,
                            "initMs": init_ms,
                            "totalMs": loop_started.elapsed().as_millis() as u64,
                            "steps": fuel.state().steps,
                            "actions": actions_taken,
                            "worldTrace": world.export_trace()
                        }));
                    }
                }
            };
            let decide_ms = t_decide.elapsed().as_millis() as u64;

            if decision["budget"]["exhausted"] == true {
                token_budget_ok = false;
            }
            let ans = &decision["answers"];
            let goal_done = ans["goal_done"]["probability"].as_f64().unwrap_or(0.0) >= 0.68;
            let likely_done_prob = ans["likely_done_after"]["probability"]
                .as_f64()
                .unwrap_or(0.0);
            // Target-resolved consent (`evaluate_guarded_batch`) deterministically enforces
            // consequential buttons/actions; `risk_high` evaluates whether the NEXT step itself
            // is consequential so safe navigation steps (e.g. "Switch Account") can proceed
            // and halt right in front of the consequential trigger ("Delete Account").
            let risk_high = settings.confirm_outbound
                && ans["risk_high"]["probability"].as_f64().unwrap_or(0.0) >= 0.55;
            let needs_generation =
                ans["needs_generation"]["probability"].as_f64().unwrap_or(0.0) >= 0.72;
            let chosen_key = ans["action"]["choice"].as_str().unwrap_or("wait");
            let action_conf = ans["action"]["confidence"]
                .as_f64()
                .or_else(|| ans["action"]["probabilities"][chosen_key].as_f64())
                .unwrap_or(0.8);
            let confident = action_conf >= 0.45 && chosen_key != "escalate";

            let st = fuel.state();
            let repeat_stuck = st.unchanged >= max_unchanged;
            let cycle_stuck = st.cycles >= max_cycles || obs.visit_count >= 3;
            let guard = CuaLoopGuard::run(&CuaLoopGuardInput {
                active: !st.stopped,
                cancelled,
                privacy_blocked: false,
                under_step_budget: st.steps < max_steps,
                under_token_budget: token_budget_ok,
                view_fresh: view_fresh || watch_only,
                goal_done,
                confident,
                risk_high,
                needs_generation,
                repeat_stuck,
                cycle_stuck,
                all_candidates_banned,
            });

            if guard.complete {
                let _ = fuel.step(CuaLoopFuelInput {
                    act: false,
                    screen_changed,
                    revisited_state,
                    halted: true,
                });
                actions_taken.push(json!({
                    "step": fuel.state().steps,
                    "choice": "done",
                    "viewMs": view_ms,
                    "decideMs": decide_ms,
                    "actMs": 0,
                    "ok": true
                }));
                return Ok(json!({
                    "status": "completed",
                    "app": app_name,
                    "window": privacy::redact_text(&window_title),
                    "initMs": init_ms,
                    "totalMs": loop_started.elapsed().as_millis() as u64,
                    "steps": fuel.state().steps,
                    "actions": actions_taken,
                    "cuaActions": cua_actions_taken,
                    "worldTrace": world.export_trace()
                }));
            }
            if guard.handoff_human {
                let confirm_id = if let Some(p) = candidates.payloads.get(chosen_key) {
                    let lbl = candidates
                        .labels
                        .get(chosen_key)
                        .cloned()
                        .unwrap_or_else(|| chosen_key.to_owned());
                    Some(
                        self.park_pending_confirmation(
                            machine,
                            &app_name,
                            &window_title,
                            using_ardia,
                            ardia_bin.clone(),
                            view_num,
                            p.clone(),
                            &lbl,
                            goal,
                        )
                        .await,
                    )
                } else {
                    None
                };
                let _ = broker
                    .dispatch_internal(json!({
                        "op": "handoff",
                        "machine": machine,
                        "owner": owner,
                        "origin": "here",
                        "pane": ""
                    }))
                    .await;
                return Ok(json!({
                    "status": "handoff_human",
                    "reason": "confirm_outbound_or_risk",
                    "confirmationId": confirm_id,
                    "app": app_name,
                    "initMs": init_ms,
                    "totalMs": loop_started.elapsed().as_millis() as u64,
                    "steps": fuel.state().steps,
                    "actions": actions_taken,
                    "worldTrace": world.export_trace()
                }));
            }
            if guard.escalate_agent || st.stopped {
                let executed_any_ok = actions_taken.iter().any(|a| a["ok"] == true);
                let esc_gate = VoiceEscalationGate::run(&VoiceEscalationGateInput {
                    pure_gui_command: is_single_verb_gui_goal(goal),
                    executed_any_ok,
                    needs_generation,
                    explicit_user_handoff: false,
                });
                return Ok(json!({
                    "status": "escalate_agent",
                    "reason": if needs_generation {
                        "needs_generation"
                    } else if all_candidates_banned {
                        "all_candidates_banned"
                    } else if cycle_stuck || st.cycles >= max_cycles {
                        "cycle_stuck"
                    } else if repeat_stuck || st.unchanged >= max_unchanged {
                        "no_op_stuck"
                    } else if !confident {
                        "low_confidence"
                    } else {
                        "budget_exhausted"
                    },
                    "escalationGate": {
                        "allowTier2Handoff": esc_gate.allow_tier2_handoff,
                        "requireStatefulHandoff": esc_gate.require_stateful_handoff,
                        "attachFreshScreen": esc_gate.attach_fresh_screen,
                        "silentFinish": esc_gate.silent_finish,
                    },
                    "app": app_name,
                    "window": privacy::redact_text(&window_title),
                    "screenText": truncate_chars(&safe_text, 2200),
                    "initMs": init_ms,
                    "totalMs": loop_started.elapsed().as_millis() as u64,
                    "steps": fuel.state().steps.max(actions_taken.len() as u64),
                    "actions": actions_taken,
                    "worldTrace": world.export_trace()
                }));
            }
            if !guard.act {
                if guard.reobserve {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                }
                return Ok(json!({
                    "status": "cancelled",
                    "app": app_name,
                    "initMs": init_ms,
                    "totalMs": loop_started.elapsed().as_millis() as u64,
                    "steps": fuel.state().steps,
                    "actions": actions_taken,
                    "worldTrace": world.export_trace()
                }));
            }

            if watch_only || chosen_key == "wait" {
                let _ = fuel.step(CuaLoopFuelInput {
                    act: true,
                    screen_changed: true,
                    revisited_state: false,
                    halted: false,
                });
                actions_taken.push(json!({
                    "step": fuel.state().steps,
                    "choice": chosen_key,
                    "viewMs": view_ms,
                    "decideMs": decide_ms,
                    "actMs": 0,
                    "ok": true
                }));
                tokio::select! {
                    _ = wait_for_stop(stop_rx) => {
                        return Ok(json!({
                            "status": "cancelled",
                            "reason": "stopped_during_wait",
                            "app": app_name,
                            "initMs": init_ms,
                            "totalMs": loop_started.elapsed().as_millis() as u64,
                            "steps": fuel.state().steps,
                            "actions": actions_taken,
                            "worldTrace": world.export_trace()
                        }));
                    }
                    _ = tokio::time::sleep(Duration::from_millis(900)) => {}
                }
                continue;
            }

            // Assemble safe multi-action batch (1 action in Deliberate mode for
            // step-by-step tutoring; 1 to 3 high-confidence actions in Default/Fast).
            let deliberate_mode = settings.action_speed == "deliberate";
            let mut batch_keys: Vec<String> = Vec::with_capacity(3);
            let mut batch_payloads: Vec<Value> = Vec::with_capacity(3);
            let mut batch_truncated = false;
            if let Some(p1) = candidates.payloads.get(chosen_key) {
                batch_keys.push(chosen_key.to_string());
                batch_payloads.push(p1.clone());

                let k2 = ans["action_2"]["choice"].as_str().unwrap_or("none");
                let c2 = ans["action_2"]["confidence"]
                    .as_f64()
                    .or_else(|| ans["action_2"]["probabilities"][k2].as_f64())
                    .unwrap_or(0.0);
                if !deliberate_mode && k2 != "none" {
                    if c2 >= 0.58 {
                        if let Some(p2) = candidates.payloads.get(k2) {
                            batch_keys.push(k2.to_string());
                            batch_payloads.push(p2.clone());

                            let k3 = ans["action_3"]["choice"].as_str().unwrap_or("none");
                            let c3 = ans["action_3"]["confidence"]
                                .as_f64()
                                .or_else(|| ans["action_3"]["probabilities"][k3].as_f64())
                                .unwrap_or(0.0);
                            if k3 != "none" && k3 != k2 && k3 != chosen_key {
                                if c3 >= 0.58 {
                                    if let Some(p3) = candidates.payloads.get(k3) {
                                        batch_keys.push(k3.to_string());
                                        batch_payloads.push(p3.clone());
                                    }
                                } else {
                                    batch_truncated = true;
                                }
                            }
                        }
                    } else {
                        batch_truncated = true;
                    }
                }
            }

            if !batch_payloads.is_empty() {
                // Keep live redacted screen text warm so AddresseeGate screen-echo
                // detection and micro-clarification value parsing always see current UI state.
                self.runtime.lock().await.last_screen_text = Some(truncate_chars(&safe_text, 1400));
                if deliberate_mode {
                    tokio::select! {
                        _ = wait_for_stop(stop_rx) => {
                            return Ok(json!({
                                "status": "cancelled",
                                "reason": "stopped_during_deliberate_pause",
                                "app": app_name,
                                "initMs": init_ms,
                                "totalMs": loop_started.elapsed().as_millis() as u64,
                                "steps": fuel.state().steps,
                                "actions": actions_taken,
                                "worldTrace": world.export_trace()
                            }));
                        }
                        _ = tokio::time::sleep(Duration::from_millis(650)) => {}
                    }
                }
                let batch_labels: Vec<String> = batch_keys
                    .iter()
                    .map(|k| candidates.labels.get(k).cloned().unwrap_or_else(|| k.clone()))
                    .collect();

                // Single unified DesktopExecutionGate choke point (shared with Tier-0.5):
                // enforces cancel-gen fencing, window match, navigation barrier, dedup, and consent.
                let (batch_payloads, batch_labels) = match self
                    .evaluate_guarded_batch(
                        broker,
                        machine,
                        owner,
                        &app_name,
                        &safe_text,
                        settings.confirm_outbound,
                        obs.digest,
                        fuel.state().steps,
                        loop_cancel_gen,
                        stop_rx,
                        &mut executed_action_keys,
                        &batch_payloads,
                        &batch_labels,
                    )
                    .await
                {
                    GuardedBatchVerdict::Cancelled => {
                        return Ok(json!({
                            "status": "cancelled",
                            "reason": "cancel_gen_fenced",
                            "app": app_name,
                            "initMs": init_ms,
                            "totalMs": loop_started.elapsed().as_millis() as u64,
                            "steps": fuel.state().steps,
                            "actions": actions_taken,
                            "worldTrace": world.export_trace()
                        }));
                    }
                    GuardedBatchVerdict::HandoffHuman {
                        target_label,
                        payload,
                    } => {
                        let confirm_id = self
                            .park_pending_confirmation(
                                machine,
                                &app_name,
                                &window_title,
                                using_ardia,
                                ardia_bin.clone(),
                                view_num,
                                payload,
                                &target_label,
                                goal,
                            )
                            .await;
                        return Ok(json!({
                            "status": "handoff_human",
                            "reason": "consequential_target",
                            "confirmationId": confirm_id,
                            "targetLabel": target_label,
                            "app": app_name,
                            "window": privacy::redact_text(&window_title),
                            "initMs": init_ms,
                            "totalMs": loop_started.elapsed().as_millis() as u64,
                            "steps": fuel.state().steps,
                            "actions": actions_taken,
                            "worldTrace": world.export_trace()
                        }));
                    }
                    GuardedBatchVerdict::Execute {
                        payloads,
                        labels,
                        truncated,
                    } => {
                        if truncated {
                            batch_truncated = true;
                        }
                        (payloads, labels)
                    }
                };
                if batch_payloads.is_empty() {
                    continue;
                }
                if let Some(first_label) = batch_labels.first() {
                    let mut rt = self.runtime.lock().await;
                    rt.active_action = Some(humanize_live_action(first_label, &app_name));
                }
                let batch_sigs: Vec<String> = batch_labels
                    .iter()
                    .map(|l| canonical_action_sig(l))
                    .collect();
                let t_act = Instant::now();
                let (ok, all_completed) = if using_ardia {
                    let bin = ardia_bin.as_deref().unwrap_or("ardia");
                    let ok = tokio::select! {
                        _ = wait_for_stop(stop_rx) => {
                            return Ok(json!({
                                "status": "cancelled",
                                "reason": "stopped_mid_action",
                                "app": app_name,
                                "initMs": init_ms,
                                "totalMs": loop_started.elapsed().as_millis() as u64,
                                "steps": fuel.state().steps,
                                "actions": actions_taken,
                                "worldTrace": world.export_trace()
                            }));
                        }
                        res = ardia_exec_batch(bin, &batch_payloads) => res.unwrap_or(false),
                    };
                    (ok, ok)
                } else if let Some(vnum) = view_num {
                    let act_res = match broker
                        .dispatch_internal(json!({
                            "op": "call",
                            "machine": machine,
                            "owner": owner,
                            "origin": "here",
                            "pane": "",
                            "tool": "computer",
                            "args": {
                                "view": vnum,
                                "actions": batch_payloads,
                                "format": "jpeg",
                                "quality": 70,
                                "max_width": 1280,
                                "wait_for": "change",
                                "wait_ms": 600
                            }
                        }))
                        .await
                    {
                        Ok(v) => v,
                        Err(e) => {
                            world.record_surprise(format!(
                                "Driver refused background action {:?}: {e} — re-observing",
                                batch_labels
                            ));
                            json!({"ok": false})
                        }
                    };
                    last_view_num = Some(vnum);
                    let ok = act_res["ok"] == true;
                    let completed = act_res["result"]["_meta"]["ai.cua/live"]["completed"]
                        .as_u64()
                        .unwrap_or(0);
                    if ok && act_res["result"]["_meta"]["ai.cua/live"]["view"].as_u64().is_some() {
                        carried_view = Some((act_res, 0));
                    }
                    (ok, ok && completed >= batch_keys.len() as u64)
                } else {
                    (false, false)
                };
                let act_ms = t_act.elapsed().as_millis() as u64;

                let surprise_observed = !ok || !all_completed;
                if surprise_observed {
                    world.record_surprise(format!(
                        "Batch {:?} did not complete cleanly (ok={ok}, all_completed={all_completed}) — voiding plan and re-observing",
                        batch_labels
                    ));
                }
                world.record_pending_action(obs.digest, batch_labels.clone(), batch_sigs, fuel.state().steps + 1);

                let single_verb_done = is_single_verb_gui_goal(goal)
                    && ok
                    && all_completed
                    && likely_done_prob >= 0.50;
                let commit = CuaBatchCommit::run(&CuaBatchCommitInput {
                    executed_ok: ok,
                    all_batch_completed: all_completed,
                    batch_truncated,
                    surprise_observed,
                    high_done_prob: likely_done_prob >= 0.80 || single_verb_done,
                });

                if !using_ardia && ok && all_completed {
                    for p in &batch_payloads {
                        if let Some(lifted) = lift_safe_cua_action(p) {
                            cua_actions_taken.push(lifted);
                        }
                    }
                }

                actions_taken.push(json!({
                    "step": fuel.state().steps + 1,
                    "batch": batch_keys,
                    "labels": batch_labels,
                    "confidence": action_conf,
                    "likelyDoneAfter": commit.fast_finish,
                    "viewMs": view_ms,
                    "decideMs": decide_ms,
                    "actMs": act_ms,
                    "ok": ok
                }));

                if commit.fast_finish {
                    let _ = fuel.step(CuaLoopFuelInput {
                        act: true,
                        screen_changed: true,
                        revisited_state: false,
                        halted: false,
                    });
                    let _ = fuel.step(CuaLoopFuelInput {
                        act: false,
                        screen_changed: true,
                        revisited_state: false,
                        halted: true,
                    });
                    return Ok(json!({
                        "status": "completed",
                        "background": background_mode,
                        "app": app_name,
                        "window": privacy::redact_text(&window_title),
                        "initMs": init_ms,
                        "totalMs": loop_started.elapsed().as_millis() as u64,
                        "steps": fuel.state().steps,
                        "actions": actions_taken,
                        "cuaActions": cua_actions_taken,
                        "worldTrace": world.export_trace()
                    }));
                }
            } else {
                let _ = fuel.step(CuaLoopFuelInput {
                    act: true,
                    screen_changed,
                    revisited_state,
                    halted: false,
                });
            }
        }

        Ok(json!({
            "status": "escalate_agent",
            "reason": "step_limit_reached",
            "app": app_name,
            "initMs": init_ms,
            "totalMs": loop_started.elapsed().as_millis() as u64,
            "steps": fuel.state().steps,
            "actions": actions_taken,
            "worldTrace": world.export_trace()
        }))
    }

    pub async fn api(&self, app: &Shared, path: &str, body: &Value) -> Result<Value> {
        match path {
            "/api/voice/status" => {
                let settings = self.settings.lock().await.clone();
                let mic_passthrough = app.desktop.mic_passthrough_active().await;
                let agent_reply = self.refresh_active_reply(app).await;
                let live_companion = self.resolve_live_companion(app).await;
                let mut rt = self.runtime.lock().await;
                if let Some(exp) = rt.hud_card.as_ref().and_then(|c| c.expires_at_ms) {
                    if now() >= exp {
                        rt.hud_card = None;
                    }
                }
                let live_provider = gate::live_call_provider();
                let obs_warm = rt
                    .obs_ring
                    .as_ref()
                    .is_some_and(|o| o.captured_at.elapsed() <= Duration::from_millis(4000));
                if rt
                    .pending_confirmation
                    .as_ref()
                    .is_some_and(|p| now().saturating_sub(p.created_at_ms) > 60_000)
                {
                    rt.pending_confirmation = None;
                }
                let pending_conf = rt.pending_confirmation.as_ref().map(|p| {
                    json!({
                        "id": p.id,
                        "app": p.app,
                        "window": p.window,
                        "label": p.label,
                        "goal": p.goal,
                        "createdAtMs": p.created_at_ms,
                    })
                });
                Ok(json!({
                    "ok": true,
                    "settings": settings,
                    "phase": rt.phase,
                    "activeGoal": rt.active_goal,
                    "activeAction": rt.active_action,
                    "steeringNote": rt.steering_note,
                    "queuedGoals": rt.queued_goals.iter().cloned().collect::<Vec<_>>(),
                    "pausedTasks": rt.paused_stack,
                    "pendingConfirmation": pending_conf,
                    "agenda": rt.agenda.to_json(),
                    "pendingClarification": rt.pending_clarification,
                    "lastControl": rt.last_control,
                    "cancelGeneration": self.cancel_gen.load(Ordering::SeqCst),
                    "observationWarm": obs_warm,
                    "hudStatusLine": rt.hud_status_line,
                    "backgroundPreview": rt.bg_preview,
                    "companionPane": live_companion.as_ref().map(|(p, _)| p.as_str()),
                    "companionHarness": live_companion.as_ref().map(|(_, h)| h.as_str()).unwrap_or(rt.companion_harness.as_str()),
                    "companionModel": rt.companion_model,
                    "agentReply": agent_reply,
                    "hudCard": rt.hud_card,
                    "hudPrompt": rt.hud_prompt,
                    "micPassthroughActive": mic_passthrough,
                    "decisionProvider": gate::decision_provider(),
                    "hasDecisionKey": gate::has_decision_key(),
                    "decisionImages": gate::supports_images(),
                    "liveCallProvider": live_provider,
                    "liveCallAvailable": live_provider.is_some() && gate::has_decision_key(),
                    "events": rt.events.iter().cloned().collect::<Vec<_>>(),
                }))
            }
            "/api/voice/steer" => {
                let raw = text(body, "text");
                let is_final = body["isFinal"] != false;
                let force_active = body["simulateActive"] == true;
                let res = self.handle_mid_task_steer(raw, is_final, force_active).await;
                Ok(res)
            }
            "/api/voice/ambient" => {
                let machine = match text(body, "machine") {
                    "" | "local" | "here" => "this-mac",
                    m => m,
                };
                if let Some(cur) = parse_body_cursor(body) {
                    self.runtime.lock().await.last_cursor = Some(cur);
                }
                let sync_mode = body["sync"] == true;
                if self.running_loop.load(Ordering::SeqCst) {
                    return Ok(json!({"ok": true, "skipped": true, "reason": "loop_active"}));
                }
                if !sync_mode {
                    let rt = self.runtime.lock().await;
                    if let Some(ref cached) = rt.obs_ring {
                        if cached.captured_at.elapsed() <= Duration::from_millis(1200) {
                            return Ok(json!({
                                "ok": true,
                                "observationWarm": true,
                                "skipped": true,
                                "app": cached.app,
                                "window": cached.window
                            }));
                        }
                    }
                } else {
                    self.runtime.lock().await.obs_ring = None;
                }
                if sync_mode {
                    let started = Instant::now();
                    let captured = timeout(
                        Duration::from_millis(2500),
                        self.capture_ambient_context(app, machine),
                    )
                    .await
                    .ok()
                    .flatten();
                    return Ok(json!({
                        "ok": true,
                        "observationWarm": captured.is_some(),
                        "app": captured.as_ref().map(|c| c.0.as_str()).unwrap_or(""),
                        "window": captured.as_ref().map(|c| c.1.as_str()).unwrap_or(""),
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }
                let app_c = app.clone();
                let machine_c = machine.to_owned();
                tokio::spawn(async move {
                    let _ = timeout(
                        Duration::from_millis(2500),
                        app_c.voice.capture_ambient_context(&app_c, &machine_c),
                    )
                    .await;
                });
                Ok(json!({"ok": true, "started": true}))
            }
            "/api/voice/entities" => {
                let res = run_voice_core(&["entities"], None).await.unwrap_or_else(|e| {
                    json!({"ok": false, "recent": [], "error": e.to_string()})
                });
                Ok(res)
            }
            "/api/voice/replays" => {
                let limit = body["limit"].as_u64().unwrap_or(50).clamp(1, 500).to_string();
                let list = run_voice_core(&["replays", "--limit", &limit], None)
                    .await
                    .unwrap_or_else(|e| json!({"ok": false, "replays": [], "error": e.to_string()}));
                let eval = run_voice_core(&["replay-eval"], None)
                    .await
                    .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}));
                Ok(json!({
                    "ok": true,
                    "replays": list["replays"],
                    "eval": eval
                }))
            }
            "/api/voice/companion/warm" => self.warm_companion(app, false).await,
            "/api/voice/companion/reset" => self.warm_companion(app, true).await,
            "/api/voice/companion/send" => {
                let prompt = text(body, "text").trim().to_owned();
                ensure!(!prompt.is_empty(), "missing text");
                if let Some(cur) = parse_body_cursor(body) {
                    self.runtime.lock().await.last_cursor = Some(cur);
                }
                let explicit_pane = text(body, "pane").trim().to_owned();
                let reset = body["reset"] == true;
                let attach_screen = body["attachScreen"] == true;
                let machine = match text(body, "machine") {
                    "" | "local" | "here" => "this-mac",
                    m => m,
                };
                let handoff = body.get("handoff").filter(|v| v.is_object()).cloned();
                self.send_to_companion(
                    app,
                    &prompt,
                    (!explicit_pane.is_empty()).then_some(explicit_pane),
                    reset,
                    attach_screen,
                    machine,
                    handoff,
                )
                .await
            }
            "/api/voice/hud" => {
                let op = text(body, "op").trim().to_ascii_lowercase();
                let pane = text(body, "pane").trim().to_owned();
                let mut rt = self.runtime.lock().await;
                match op.as_str() {
                    "say" | "show" => {
                        let raw_msg = text(body, "text").trim();
                        let msg = if raw_msg.is_empty() {
                            text(body, "body").trim().to_owned()
                        } else {
                            raw_msg.to_owned()
                        };
                        ensure!(!msg.is_empty(), "missing text");
                        let title = text(body, "title").trim().to_owned();
                        let kind = match text(body, "kind") {
                            "error" => "error",
                            "success" => "success",
                            "info" => "info",
                            _ => "reply",
                        };
                        let id = match text(body, "id").trim() {
                            "" => uuid::Uuid::new_v4().to_string(),
                            custom => custom.to_owned(),
                        };
                        let ttl_sec = body["ttl"].as_u64().unwrap_or(0);
                        let now_ms = now();
                        let expires_at_ms = (ttl_sec > 0).then(|| now_ms + ttl_sec.min(3600) * 1000);
                        let card = HudCard {
                            id,
                            title,
                            text: msg,
                            kind: kind.into(),
                            pane,
                            at_ms: now_ms,
                            expires_at_ms,
                        };
                        rt.hud_card = Some(card.clone());
                        // Explicit agent HUD card supersedes raw transcript stream for this turn.
                        if let Some(ref mut watch) = rt.active_reply {
                            watch.streaming = false;
                        }
                        Ok(json!({"ok": true, "card": card}))
                    }
                    "ask" => {
                        let question = text(body, "text").trim().to_owned();
                        ensure!(!question.is_empty(), "missing text");
                        let title = match text(body, "title").trim() {
                            "" => "Reflex Companion".to_owned(),
                            t => t.to_owned(),
                        };
                        let options: Vec<String> = body["options"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .map(|s| s.trim().to_owned())
                            .filter(|s| !s.is_empty())
                            .take(4)
                            .collect();
                        let options = if options.is_empty() {
                            vec!["Allow".into(), "Cancel".into()]
                        } else {
                            options
                        };
                        let id = uuid::Uuid::new_v4().to_string();
                        let prompt = HudPrompt {
                            id: id.clone(),
                            title,
                            body: question,
                            options,
                            pane,
                            at_ms: now(),
                        };
                        rt.hud_prompt = Some(prompt.clone());
                        Ok(json!({"ok": true, "id": id, "prompt": prompt}))
                    }
                    "status" => {
                        let line = text(body, "text").trim().to_owned();
                        rt.hud_status_line = (!line.is_empty()).then_some(line);
                        Ok(json!({"ok": true, "status": rt.hud_status_line}))
                    }
                    "close" => {
                        let target_id = text(body, "id").trim().to_owned();
                        if target_id.is_empty() {
                            rt.hud_card = None;
                            rt.hud_prompt = None;
                            rt.hud_status_line = None;
                            rt.active_reply = None;
                        } else {
                            if rt.hud_card.as_ref().is_some_and(|c| c.id == target_id) {
                                rt.hud_card = None;
                            }
                            if rt.hud_prompt.as_ref().is_some_and(|p| p.id == target_id) {
                                rt.hud_prompt = None;
                            }
                        }
                        Ok(json!({"ok": true, "closed": true}))
                    }
                    "clear_clarification" => {
                        rt.pending_clarification = None;
                        Ok(json!({"ok": true}))
                    }
                    "clear" => {
                        rt.hud_card = None;
                        rt.hud_prompt = None;
                        rt.hud_status_line = None;
                        rt.active_reply = None;
                        Ok(json!({"ok": true}))
                    }
                    _ => anyhow::bail!("unknown hud op (expected say, ask, status, close, or clear)"),
                }
            }
            "/api/voice/confirm" => {
                let approved = body["approved"] == true;
                self.resolve_pending_confirmation(app, approved).await
            }
            "/api/voice/hud/answer" => {
                let id = text(body, "id").trim().to_owned();
                ensure!(!id.is_empty(), "missing id");
                let choice = text(body, "choice").trim().to_owned();
                if !choice.is_empty() {
                    let is_pending_conf = self
                        .runtime
                        .lock()
                        .await
                        .pending_confirmation
                        .as_ref()
                        .is_some_and(|p| p.id == id);
                    if is_pending_conf {
                        let approved = matches!(
                            choice.to_ascii_lowercase().as_str(),
                            "confirm" | "allow" | "yes" | "proceed" | "approve"
                        );
                        let res = self.resolve_pending_confirmation(app, approved).await?;
                        return Ok(json!({
                            "ok": res["ok"],
                            "answered": true,
                            "id": id,
                            "choice": choice,
                            "confirmation": res
                        }));
                    }
                    let mut rt = self.runtime.lock().await;
                    rt.hud_answers.insert(id.clone(), choice.clone());
                    if rt.hud_prompt.as_ref().is_some_and(|p| p.id == id) {
                        rt.hud_prompt = None;
                    }
                    return Ok(json!({"ok": true, "answered": true, "id": id, "choice": choice}));
                }
                let mut rt = self.runtime.lock().await;
                if let Some(ans) = rt.hud_answers.remove(&id) {
                    return Ok(json!({"ok": true, "answered": true, "id": id, "choice": ans}));
                }
                let pending = rt.hud_prompt.as_ref().is_some_and(|p| p.id == id);
                Ok(json!({"ok": true, "answered": false, "pending": pending, "id": id}))
            }
            "/api/voice/config" | "/api/voice/settings" => {
                let mut current = self.settings.lock().await.clone();
                let mut merged = serde_json::to_value(&current)?;
                if let (Some(dst), Some(src)) = (merged.as_object_mut(), body.as_object()) {
                    for (k, v) in src {
                        dst.insert(k.clone(), v.clone());
                    }
                }
                current = serde_json::from_value(merged)?;
                current.sanitize();
                current.save(&self.data_dir)?;
                *self.settings.lock().await = current.clone();
                self.apply_agent_cursor_settings(&app.broker, "this-mac", VOICE_OWNER, &current)
                    .await;
                Ok(json!({"ok": true, "settings": current}))
            }
            "/api/voice/agenda" => {
                let rt = self.runtime.lock().await;
                Ok(rt.agenda.to_json())
            }
            "/api/voice/agenda/intake" => {
                let raw = text(body, "text").trim();
                let dry_run = body["dryRun"] == true;
                let settings = self.settings.lock().await.clone();
                let (woke, cleaned) = strip_wake_prefix(raw, &settings.wake_word);
                let intake_was_active = self.runtime.lock().await.agenda.intake_active;
                let opener = is_agenda_opener(&cleaned);
                let analysis = analyze_addressee(&cleaned, woke, None, false, intake_was_active);
                let is_outro = !opener
                    && matches!(
                        analysis.class,
                        AddresseeClass::AmbientChatter | AddresseeClass::PraiseOrBackchannel
                    );
                let has_readback = privacy::extract_parameter_readback(&cleaned).is_some();
                let policy = AgendaConsolidationPolicy::run(&AgendaConsolidationPolicyInput {
                    intake_active: intake_was_active,
                    is_opener: opener,
                    is_ambient_outro: is_outro,
                    has_item_content: !cleaned.is_empty() && !opener,
                    is_consequential: has_readback,
                    prestage_readonly: !has_readback,
                });
                let mut rt = self.runtime.lock().await;
                if policy.close_and_ignore {
                    let mut res = rt.agenda.ingest_chunk(&cleaned, true, now());
                    if !dry_run {
                        let _ = rt.agenda.save_to_disk(&self.data_dir);
                    }
                    if let Some(obj) = res.as_object_mut() {
                        obj.insert("agenda".into(), rt.agenda.to_json());
                    }
                    return Ok(res);
                }
                let mut res = rt.agenda.ingest_chunk(&cleaned, false, now());
                if !dry_run {
                    let _ = rt.agenda.save_to_disk(&self.data_dir);
                }
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("agenda".into(), rt.agenda.to_json());
                }
                Ok(res)
            }
            "/api/voice/agenda/preview" => {
                let index = body["index"].as_u64().unwrap_or(0) as usize;
                let summary = text(body, "summary").trim().to_owned();
                ensure!(index >= 1 && !summary.is_empty(), "missing index or summary");
                let path = body["path"].as_str().map(|s| s.to_owned());
                let status = body["status"].as_str().map(|s| s.to_owned());
                let mut rt = self.runtime.lock().await;
                let updated = rt.agenda.set_preview(index, summary, path, status, now());
                if updated {
                    let _ = rt.agenda.save_to_disk(&self.data_dir);
                }
                Ok(json!({"ok": updated, "agenda": rt.agenda.to_json()}))
            }
            "/api/voice/agenda/dispatch" => {
                let dry_run = body["dryRun"] == true;
                let (dispatched, paused, summary_prompt) = {
                    let mut rt = self.runtime.lock().await;
                    rt.agenda.intake_active = false;
                    let mut dispatched = Vec::new();
                    let mut paused = Vec::new();
                    let mut lines = Vec::new();
                    for item in &mut rt.agenda.items {
                        if item.needs_confirmation {
                            item.status = AgendaStatus::NeedsConfirmation.as_str().into();
                            paused.push(json!({
                                "index": item.index,
                                "title": item.title,
                                "reason": item.confirmation_reason,
                                "parameterReadback": item.parameter_readback,
                            }));
                        } else {
                            if !dry_run {
                                item.status = AgendaStatus::Running.as_str().into();
                            }
                            dispatched.push(json!({
                                "index": item.index,
                                "title": item.title,
                                "tierHint": item.tier_hint,
                                "prestageHint": item.prestage_hint,
                            }));
                            lines.push(format!("{:02}. {} — {}", item.index, item.title, item.raw));
                        }
                    }
                    if !dry_run {
                        let _ = rt.agenda.save_to_disk(&self.data_dir);
                    }
                    let prompt = if lines.is_empty() {
                        None
                    } else {
                        Some(format!(
                            "Execute these consolidated agenda items in parallel where safe, updating `/api/voice/agenda/preview` as you make progress. Do NOT execute any paused confirmation items until approved:\n{}",
                            lines.join("\n")
                        ))
                    };
                    (dispatched, paused, prompt)
                };
                if !dry_run {
                    if let Some(prompt) = summary_prompt {
                        let _ = self
                            .send_to_companion(app, &prompt, None, false, false, "this-mac", None)
                            .await;
                    }
                }
                let agenda_json = self.runtime.lock().await.agenda.to_json();
                Ok(json!({
                    "ok": true,
                    "dispatched": dispatched,
                    "pausedForConfirmation": paused,
                    "agenda": agenda_json,
                }))
            }
            "/api/voice/agenda/clear" => {
                let mut rt = self.runtime.lock().await;
                rt.agenda = AgendaBoard::default();
                let _ = rt.agenda.save_to_disk(&self.data_dir);
                Ok(json!({"ok": true, "agenda": rt.agenda.to_json()}))
            }
            "/api/voice/clarification/dismiss" => {
                self.runtime.lock().await.pending_clarification = None;
                Ok(json!({"ok": true}))
            }
            "/api/voice/stop" => {
                self.stop_all().await;
                self.record_event("stop", "tier0", "Stopped active voice/CUA action", 0)
                    .await;
                Ok(json!({"ok": true, "stopped": true}))
            }
            "/api/voice/partial" => {
                let started = Instant::now();
                let settings = self.settings.lock().await.clone();
                let raw = text(body, "text");
                let machine = match text(body, "machine") {
                    "" | "local" | "here" => "this-mac",
                    m => m,
                };
                let (woke, cleaned) = strip_wake_prefix(raw, &settings.wake_word);
                let addressed = woke || body["addressed"] == true || body["ptt"] == true;
                let mention = extract_early_mention(&cleaned);
                let destructive = has_destructive_hint(&cleaned);

                // Deduplicate recent prewarm of the same target within 6 seconds.
                let already_front = if let Some((ref name, _)) = mention {
                    let rt = self.runtime.lock().await;
                    rt.last_prewarm
                        .as_ref()
                        .is_some_and(|(n, at)| n == name && at.elapsed() < Duration::from_secs(6))
                } else {
                    false
                };

                let mut decision_confirmed = false;
                if let Some((ref target_name, _)) = mention {
                    if settings.enabled
                        && settings.speculative_prewarm
                        && addressed
                        && !already_front
                        && !destructive
                    {
                        let cleaned_low = cleaned.to_ascii_lowercase();
                        // Deterministic Benson-style EarlyOpen fast-path: explicit leading open verb
                        // ("open Calculator and...", "switch to Ardia and...") fires in <100ms without
                        // waiting for a network RTT!
                        if OPEN_PREFIXES.iter().any(|p| cleaned_low.starts_with(p)) {
                            decision_confirmed = true;
                        } else if gate::has_decision_key() {
                            let req = json!({
                                "state": { "partialTranscript": privacy::redact_text(&cleaned), "target": target_name },
                                "questions": {
                                    "open_now": {
                                        "type": "boolean",
                                        "instructions": format!("Is the user asking to open or switch to {target_name} right now as part of their command?")
                                    }
                                }
                            });
                            if let Ok(res) = self.decide_warm(req, 1200, true).await {
                                decision_confirmed = res["answers"]["open_now"]["probability"]
                                    .as_f64()
                                    .unwrap_or(0.0)
                                    >= 0.72;
                            }
                        }
                    }
                }

                let sensitive_partial =
                    privacy::detect_sensitive_surface(&cleaned, settings.screen_share_mode)
                        .is_some()
                        || privacy::detect_prompt_injection(&cleaned).is_some();
                let privacy_blocked = sensitive_partial
                    || mention.as_ref().is_some_and(|(name, _)| {
                        privacy::is_privacy_blocked(
                            name,
                            "",
                            "",
                            &settings.excluded_apps,
                            settings.privacy_shield,
                        )
                    });
                let verdict = SpeculativePrewarmPolicy::run(&SpeculativePrewarmPolicyInput {
                    enabled: settings.enabled && settings.mode != "off",
                    speculative_enabled: settings.speculative_prewarm,
                    addressed,
                    desktop_allowed: true,
                    privacy_blocked,
                    has_mention: mention.is_some(),
                    decision_confirmed,
                    under_budget: true,
                    already_front,
                    destructive_hint: destructive,
                });

                if verdict.prewarm {
                    if let Some((name, action)) = mention {
                        if body["dryRun"] != true {
                            let _ = self.execute_tier0(&app.broker, machine, &action).await;
                        }
                        self.runtime.lock().await.last_prewarm =
                            Some((name.clone(), Instant::now()));
                        self.record_event(
                            "early_open",
                            "tier0",
                            format!("Speculatively pre-warmed {name}"),
                            started.elapsed().as_millis() as u64,
                        )
                        .await;
                        return Ok(json!({
                            "ok": true,
                            "prewarmed": true,
                            "target": name,
                            "ms": started.elapsed().as_millis() as u64
                        }));
                    }
                }

                Ok(json!({
                    "ok": true,
                    "prewarmed": false,
                    "ms": started.elapsed().as_millis() as u64
                }))
            }
            "/api/voice/utterance" => {
                let started = Instant::now();
                let settings = self.settings.lock().await.clone();
                let raw = text(body, "text");
                let dry_run = body["dryRun"] == true;
                let machine = match text(body, "machine") {
                    "" | "local" | "here" => "this-mac",
                    m => m,
                };
                let (woke, cleaned) = strip_wake_prefix(raw, &settings.wake_word);
                let effective_screen_share =
                    settings.screen_share_mode || body["screenShareMode"] == true;
                let open_mic_listen = body["openMic"] == true || body["listening"] == true;
                let mid_task_running =
                    body["midTaskRunning"] == true || self.running_loop.load(Ordering::SeqCst);

                // 0. Zero-token silence / empty / pure filler guard (<0.2ms, $0)
                let norm_filler = cleaned
                    .trim()
                    .trim_matches(|c: char| !c.is_alphanumeric() && c != ' ')
                    .to_ascii_lowercase();
                if cleaned.trim().is_empty()
                    || matches!(
                        norm_filler.as_str(),
                        "" | "um"
                            | "uh"
                            | "hmm"
                            | "hm"
                            | "mhm"
                            | "mmhmm"
                            | "uh huh"
                            | "uhhuh"
                            | "silence"
                            | "noise"
                    )
                {
                    return Ok(json!({
                        "ok": true,
                        "tier": "ignored",
                        "reason": "silence_or_filler",
                        "abortedBackground": false,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                // 1. Privacy Surface, Screen-Share ("The xQc Test"), Prompt Injection &
                //    Irreversible Parameter Readback ("The Bambu Print Test") — kernel-proved.
                let proposed_url = text(body, "proposedUrl").trim();
                let injection_hit = privacy::detect_prompt_injection(&cleaned);
                let sensitive_hit = if !proposed_url.is_empty() {
                    privacy::detect_sensitive_surface(proposed_url, effective_screen_share)
                        .or_else(|| {
                            privacy::detect_sensitive_surface(&cleaned, effective_screen_share)
                        })
                } else {
                    privacy::detect_sensitive_surface(&cleaned, effective_screen_share)
                };
                let readback = privacy::extract_parameter_readback(&cleaned);
                let user_override = body["userOverride"] == true;
                let has_readback_ack = body["readbackConfirmed"] == true;
                let priv_verdict = PrivacySurfacePolicy::run(&PrivacySurfacePolicyInput {
                    sensitive_surface: sensitive_hit.is_some(),
                    screen_share_mode: effective_screen_share,
                    user_explicit_override: user_override,
                    irreversible_action: readback.is_some(),
                    has_parameter_readback: has_readback_ack,
                    prompt_injection_detected: injection_hit.is_some(),
                });
                if priv_verdict.block_action {
                    let reason = injection_hit
                        .or(sensitive_hit)
                        .unwrap_or("privacy_surface_blocked");
                    self.record_event(
                        "blocked",
                        "tier0",
                        format!("Blocked ({reason}): {}", privacy::redact_text(&cleaned)),
                        started.elapsed().as_millis() as u64,
                    )
                    .await;
                    return Ok(json!({
                        "ok": true,
                        "tier": "blocked",
                        "blocked": true,
                        "privacyBlocked": sensitive_hit.is_some(),
                        "promptInjection": injection_hit.is_some(),
                        "requiresOverride": sensitive_hit.is_some(),
                        "reason": reason,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }
                if priv_verdict.require_readback_confirm {
                    if let Some(rb) = readback {
                        let title = format!(
                            "Confirm {} action",
                            rb.category.replace('_', " ")
                        );
                        return Ok(json!({
                            "ok": true,
                            "tier": "confirm_readback",
                            "title": title,
                            "readbackSummary": rb.summary,
                            "requiresReadback": true,
                            "needsConfirmation": true,
                            "parameterReadback": rb,
                            "goal": privacy::redact_text(&cleaned),
                            "ms": started.elapsed().as_millis() as u64
                        }));
                    }
                }

                // 2. Addressee Detection & Clause Extraction Gate (kernel-proved AddresseeGatePolicy)
                let screen_text_owned: Option<String> = body["screenText"]
                    .as_str()
                    .map(|s| s.to_owned())
                    .or_else(|| None);
                let (intake_active, cached_screen_text, daemon_has_active_reply) = {
                    let rt = self.runtime.lock().await;
                    (
                        rt.agenda.intake_active,
                        rt.last_screen_text.clone(),
                        rt.active_reply.is_some(),
                    )
                };
                let has_active_reply = body["hasActiveReply"] == true
                    || body["replyStreaming"] == true
                    || daemon_has_active_reply;
                let effective_screen_text = screen_text_owned
                    .as_deref()
                    .or(cached_screen_text.as_deref());
                let mut analysis = analyze_addressee(
                    &cleaned,
                    woke,
                    effective_screen_text,
                    mid_task_running,
                    intake_active,
                );
                // When the user is actively speaking to an open/streaming Companion reply,
                // never drop conversational follow-ups ("make it shorter", "also add pricing",
                // "actually try X") as unaddressed commentary — only filter unmistakable
                // praise/backchannels, screen echoes, or explicit room chatter.
                if has_active_reply
                    && matches!(analysis.class, AddresseeClass::AmbientChatter)
                    && analysis.reason == "unaddressed_commentary"
                {
                    analysis.class = AddresseeClass::DirectCommand;
                    analysis.reason = "active_reply_followup";
                }
                // Optional Stage-2 typed `jev-fabric` confirmation for ambiguous live open-mic
                // utterances (skipped in dryRun or when deterministic stop/echo/praise already fired).
                if !dry_run
                    && settings.addressee_filter
                    && open_mic_listen
                    && !woke
                    && gate::has_decision_key()
                    && matches!(analysis.class, AddresseeClass::AmbientChatter)
                    && analysis.reason == "unaddressed_commentary"
                {
                    let req = build_addressee_jev_request(
                        &cleaned,
                        effective_screen_text.unwrap_or(""),
                        mid_task_running,
                    );
                    if let Ok(res) = self.decide_warm(req, 900, false).await {
                        match res["answers"]["addressee"]["choice"].as_str() {
                            Some("addressed_command") => {
                                analysis.class = AddresseeClass::DirectCommand;
                                analysis.reason = "jev_addressed_command";
                            }
                            Some("mid_task_steer") => {
                                analysis.class = AddresseeClass::MidTaskSteer;
                                analysis.reason = "jev_mid_task_steer";
                            }
                            _ => {}
                        }
                    }
                }
                let gate_verdict = AddresseeGatePolicy::run(&AddresseeGatePolicyInput {
                    enabled: settings.enabled && settings.mode != "off",
                    stop_word: matches!(analysis.class, AddresseeClass::Stop)
                        || matches!(parse_tier0(&cleaned), Some(Tier0Action::Stop)),
                    explicit_wake: woke,
                    ptt_explicit: body["ptt"] == true && !open_mic_listen,
                    direct_command: matches!(
                        analysis.class,
                        AddresseeClass::DirectCommand | AddresseeClass::MidTaskSteer
                    ),
                    ambient_chatter: matches!(analysis.class, AddresseeClass::AmbientChatter),
                    screen_echo: matches!(analysis.class, AddresseeClass::ScreenEcho),
                    praise_or_backchannel: matches!(
                        analysis.class,
                        AddresseeClass::PraiseOrBackchannel
                    ),
                    mid_task_running,
                });
                if gate_verdict.abort {
                    if !dry_run {
                        self.stop_all().await;
                    }
                    return Ok(json!({
                        "ok": true,
                        "tier": "abort",
                        "cleaned": cleaned,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }
                if settings.addressee_filter
                    && (open_mic_listen || matches!(analysis.class, AddresseeClass::PraiseOrBackchannel | AddresseeClass::ScreenEcho))
                    && gate_verdict.ignore_silently
                {
                    return Ok(json!({
                        "ok": true,
                        "tier": "ignored",
                        "reason": analysis.reason,
                        "abortedBackground": false,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                // Use extracted command clause when an aside was stripped ("That's a lot of elevation... Keep scrolling.")
                let working = if !analysis.extracted_clause.trim().is_empty() {
                    analysis.extracted_clause.clone()
                } else {
                    cleaned.clone()
                };

                // Conversational semantic undo ("No, I don't like that. Go back.") -> instant Tier-0 Cmd+Z
                if analysis.is_conversational_undo {
                    let action = Tier0Action::Hotkey(vec!["cmd".into(), "z".into()]);
                    if !dry_run {
                        let _ = self.execute_tier0(&app.broker, machine, &action).await;
                    }
                    return Ok(json!({
                        "ok": true,
                        "tier": "tier0",
                        "action": "Undo (cmd+z)",
                        "abortedBackground": false,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                // Read-only mid-task side question (AnyDive pattern) — answers without aborting background work!
                if mid_task_running && analysis.is_read_only_side_question {
                    return Ok(json!({
                        "ok": true,
                        "tier": "tier2",
                        "intent": "screen_question",
                        "readOnlySideQuestion": true,
                        "attachScreen": true,
                        "abortedBackground": false,
                        "goal": privacy::redact_text(&working),
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                // 3. Agenda Preview / Item Lookup ("let me see some previews", "show me #2")
                {
                    let rt = self.runtime.lock().await;
                    if let Some(mut preview_res) = rt.agenda.query_previews(&working) {
                        if let Some(obj) = preview_res.as_object_mut() {
                            obj.insert("ok".into(), json!(true));
                            obj.insert("ms".into(), json!(started.elapsed().as_millis() as u64));
                        }
                        return Ok(preview_res);
                    }
                }

                // 4. Interactive Micro-Clarification & Relative Delta Loop ("The Steve Way Loop")
                let explicit_pending_slot: Option<ClarificationSlot> =
                    body.get("pendingControl").and_then(|pc| {
                        let name = pc["name"].as_str()?.trim();
                        if name.is_empty() {
                            return None;
                        }
                        let val = pc["value"].as_f64();
                        Some(ClarificationSlot {
                            control_name: name.to_owned(),
                            current_value: val,
                            unit: pc["unit"].as_str().map(|s| s.to_owned()),
                            question: format!("{name} value?"),
                            app: pc["app"].as_str().unwrap_or("").to_owned(),
                            created_at_ms: now(),
                        })
                    });
                let active_slot = if explicit_pending_slot.is_some() {
                    explicit_pending_slot
                } else {
                    self.runtime.lock().await.pending_clarification.clone()
                };
                if let Some(slot) = active_slot {
                    if let Some((goal, next_ctrl)) = resolve_clarification_slot(&working, &slot) {
                        {
                            let mut rt = self.runtime.lock().await;
                            rt.pending_clarification = None;
                            rt.last_control = Some(next_ctrl.clone());
                        }
                        if dry_run {
                            return Ok(json!({
                                "ok": true,
                                "tier": "tier1",
                                "intent": "gui_action",
                                "dryRun": true,
                                "goal": goal,
                                "control": next_ctrl,
                                "ms": started.elapsed().as_millis() as u64
                            }));
                        }
                        let loop_res = self
                            .run_tier1_loop(&app.broker, machine, &goal, None, false)
                            .await?;
                        return Ok(json!({
                            "ok": true,
                            "tier": "tier1",
                            "intent": "gui_action",
                            "goal": goal,
                            "control": next_ctrl,
                            "result": loop_res,
                            "ms": started.elapsed().as_millis() as u64
                        }));
                    }
                }

                let explicit_last_ctrl: Option<ControlState> =
                    body.get("lastControl").and_then(|lc| {
                        let name = lc["name"].as_str()?.trim();
                        let val = lc["value"].as_f64()?;
                        if name.is_empty() {
                            return None;
                        }
                        Some(ControlState {
                            name: name.to_owned(),
                            value: val,
                            unit: lc["unit"].as_str().map(|s| s.to_owned()),
                            app: lc["app"].as_str().unwrap_or("").to_owned(),
                            updated_at_ms: now(),
                        })
                    });
                let active_ctrl = if explicit_last_ctrl.is_some() {
                    explicit_last_ctrl
                } else {
                    self.runtime.lock().await.last_control.clone()
                };
                if let Some(ctrl) = active_ctrl {
                    if let Some((goal, next_ctrl)) = resolve_relative_delta(&working, &ctrl, now())
                    {
                        self.runtime.lock().await.last_control = Some(next_ctrl.clone());
                        if dry_run {
                            return Ok(json!({
                                "ok": true,
                                "tier": "tier1",
                                "intent": "gui_action",
                                "dryRun": true,
                                "goal": goal,
                                "control": next_ctrl,
                                "ms": started.elapsed().as_millis() as u64
                            }));
                        }
                        let loop_res = self
                            .run_tier1_loop(&app.broker, machine, &goal, None, false)
                            .await?;
                        return Ok(json!({
                            "ok": true,
                            "tier": "tier1",
                            "intent": "gui_action",
                            "goal": goal,
                            "control": next_ctrl,
                            "result": loop_res,
                            "ms": started.elapsed().as_millis() as u64
                        }));
                    }
                }

                if let Some(slot) =
                    detect_ambiguous_control_tweak(&working, effective_screen_text, "", now())
                {
                    self.runtime.lock().await.pending_clarification = Some(slot.clone());
                    return Ok(json!({
                        "ok": true,
                        "tier": "clarify",
                        "question": slot.question,
                        "controlName": slot.control_name,
                        "currentValue": slot.current_value,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                // 5. Bidirectional Compound Turn Split ("Scroll down and then draft a reply...")
                if let Some(split) = try_split_compound_turn(&working) {
                    let immediate_tier = split.immediate_tier;
                    if !dry_run {
                        if let Some(act) = parse_tier0(&split.immediate_clause) {
                            let _ = self.execute_tier0(&app.broker, machine, &act).await;
                        }
                        let comp_prompt = split.companion_clause.clone();
                        let _ = self
                            .send_to_companion(
                                app,
                                &comp_prompt,
                                None,
                                false,
                                true,
                                machine,
                                None,
                            )
                            .await;
                    }
                    return Ok(json!({
                        "ok": true,
                        "tier": immediate_tier,
                        "compoundSplit": split,
                        "queuedCompanion": split.companion_clause,
                        "abortedBackground": false,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                // 6. Extended natural Tier-0 reflexes ("Keep scrolling", "Go back", "Close tab")
                let raw_is_question = raw.trim().ends_with('?');
                let intent_text = if raw_is_question && !working.ends_with('?') {
                    format!("{working}?")
                } else {
                    working.clone()
                };
                let open_mic_active = self
                    .runtime
                    .lock()
                    .await
                    .last_utterance_at
                    .is_some_and(|at| at.elapsed().as_secs() <= settings.open_mic_window_sec);
                let addressed =
                    woke || body["addressed"] == true || body["ptt"] == true || open_mic_active;
                let tier0_action = parse_tier0(&working).or_else(|| {
                    parse_extended_tier0_action(&working).and_then(|(kind, payload)| match kind {
                        "scroll" => Some(Tier0Action::Scroll {
                            direction: match payload["direction"].as_str() {
                                Some("up") => "up",
                                Some("left") => "left",
                                Some("right") => "right",
                                _ => "down",
                            },
                            amount: payload["amount"].as_i64().unwrap_or(5),
                        }),
                        "hotkey" => {
                            let keys: Vec<String> = payload["keys"]
                                .as_array()?
                                .iter()
                                .filter_map(Value::as_str)
                                .map(ToOwned::to_owned)
                                .collect();
                            (!keys.is_empty()).then_some(Tier0Action::Hotkey(keys))
                        }
                        _ => None,
                    })
                });
                let stop_word = matches!(tier0_action, Some(Tier0Action::Stop));
                let decision_healthy = gate::has_decision_key();
                let cli_reason = prefer_cli_over_gui(&working);
                let screen_q = is_screen_anchored_question(&intent_text);
                let (intent, attach_screen) = if tier0_action.is_some() {
                    (VoiceIntent::GuiAction, false)
                } else if cli_reason.is_some() {
                    (VoiceIntent::AgentTask, screen_q || has_deictic_screen_ref(&working))
                } else if screen_q {
                    (VoiceIntent::ScreenQuestion, true)
                } else {
                    self.classify_utterance_intent(&intent_text, dry_run, decision_healthy)
                        .await
                };
                let needs_generation = intent != VoiceIntent::GuiAction;

                let route = VoiceRoutePolicy::run(&VoiceRoutePolicyInput {
                    enabled: settings.enabled && settings.mode != "off",
                    addressed,
                    side_chatter: body["sideChatter"] == true,
                    stop_word,
                    tier0_match: tier0_action.is_some(),
                    needs_generation,
                    decision_healthy,
                    desktop_allowed: true,
                });

                if route.abort {
                    if !dry_run {
                        self.stop_all().await;
                    }
                    return Ok(json!({
                        "ok": true,
                        "tier": "abort",
                        "cleaned": working,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                // Confirm-and-Resume continuation: if a consequential action is waiting
                // for explicit user confirmation (<60s), accept spoken "yes / go ahead / cancel"!
                if !dry_run && addressed {
                    let has_pending = self
                        .runtime
                        .lock()
                        .await
                        .pending_confirmation
                        .as_ref()
                        .is_some_and(|p| now().saturating_sub(p.created_at_ms) <= 60_000);
                    if has_pending {
                        if let Some(approved) = parse_confirmation_reply(&working) {
                            let conf = self.resolve_pending_confirmation(app, approved).await?;
                            return Ok(json!({
                                "ok": conf["ok"],
                                "tier": "confirm",
                                "cleaned": working,
                                "confirmation": conf,
                                "ms": started.elapsed().as_millis() as u64
                            }));
                        }
                    }
                }

                // Mid-task steering (BUADive agenda.rs + kernel-proved AgendaSteerPolicy):
                // if a Tier-1 loop is currently running, steer/queue/scratch/interrupt cleanly!
                if !dry_run && self.running_loop.load(Ordering::SeqCst) && addressed {
                    let steer = self.handle_mid_task_steer(&working, true, false).await;
                    if steer["handled"] == true {
                        return Ok(steer);
                    }
                }

                // Check compiled native C23 skills (L0 deterministic / L1 decision-confirmed)
                // before falling through to Tier-1 GUI loop or Tier-2 Companion LLM.
                if settings.enabled
                    && settings.mode != "off"
                    && addressed
                    && body["sideChatter"] != true
                    && tier0_action.is_none()
                    && !stop_word
                {
                    if let Some(skill_resp) = self
                        .try_dispatch_compiled_skill(app, &working, decision_healthy, dry_run, started)
                        .await
                    {
                        return Ok(skill_resp);
                    }
                }

                if route.tier0 {
                    {
                        let mut rt = self.runtime.lock().await;
                        rt.last_utterance_at = Some(Instant::now());
                        if !dry_run {
                            rt.obs_ring = None;
                        }
                    }
                    let action = tier0_action.unwrap();
                    let label = format!("{action:?}");
                    if !dry_run {
                        let mut rt = self.runtime.lock().await;
                        rt.active_action = Some(humanize_tier0_live_action(&action));
                    }
                    let exec_res = if dry_run {
                        json!({"dryRun": true, "action": label})
                    } else {
                        let r = self.execute_tier0(&app.broker, machine, &action).await;
                        self.runtime.lock().await.active_action = None;
                        r?
                    };
                    self.record_event(
                        "utterance",
                        "tier0",
                        format!("{} → {}", privacy::redact_text(&working), label),
                        started.elapsed().as_millis() as u64,
                    )
                    .await;
                    return Ok(json!({
                        "ok": true,
                        "tier": "tier0",
                        "action": label,
                        "abortedBackground": false,
                        "result": exec_res,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                if route.tier1 {
                    {
                        let mut rt = self.runtime.lock().await;
                        rt.last_utterance_at = Some(Instant::now());
                        if !dry_run {
                            rt.obs_ring = None;
                        }
                    }
                    if dry_run {
                        return Ok(json!({
                            "ok": true,
                            "tier": "tier1",
                            "intent": intent.as_str(),
                            "dryRun": true,
                            "goal": privacy::redact_text(&working),
                            "ms": started.elapsed().as_millis() as u64
                        }));
                    }
                    let loop_res = self
                        .run_tier1_loop(&app.broker, machine, &working, None, false)
                        .await?;
                    if loop_res["status"] == "completed" {
                        self.spawn_drain_queued_goals(app, machine);
                    }
                    return Ok(json!({
                        "ok": true,
                        "tier": "tier1",
                        "intent": intent.as_str(),
                        "result": loop_res,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                if route.tier2 {
                    self.runtime.lock().await.last_utterance_at = Some(Instant::now());
                    let reason = match intent {
                        VoiceIntent::ScreenQuestion => "screen_question",
                        VoiceIntent::AgentTask => "needs_generation",
                        VoiceIntent::GuiAction => "decision_unavailable",
                    };
                    self.record_event(
                        "escalate",
                        "tier2",
                        format!(
                            "Routed ({reason}) to Reflex Companion: {}",
                            privacy::redact_text(&working)
                        ),
                        started.elapsed().as_millis() as u64,
                    )
                    .await;
                    return Ok(json!({
                        "ok": true,
                        "tier": "tier2",
                        "intent": intent.as_str(),
                        "attachScreen": attach_screen,
                        "preferCli": cli_reason.is_some(),
                        "preferCliReason": cli_reason,
                        "escalated": true,
                        "goal": privacy::redact_text(&working),
                        "reason": reason,
                        "ms": started.elapsed().as_millis() as u64
                    }));
                }

                Ok(json!({
                    "ok": true,
                    "tier": "ignored",
                    "addressed": addressed,
                    "abortedBackground": false,
                    "ms": started.elapsed().as_millis() as u64
                }))
            }
            "/api/voice/skills" => {
                let res = run_voice_core(&["list"], None).await.unwrap_or_else(|e| {
                    json!({"ok": false, "skills": [], "error": e.to_string()})
                });
                Ok(res)
            }
            "/api/voice/skills/action" => {
                let op = text(body, "op");
                let id = text(body, "id");
                let res = match op {
                    "source" | "promote" | "demote" | "delete" | "repair-context" => {
                        ensure!(!id.is_empty(), "missing skill id");
                        run_voice_core(&[op, id], None).await?
                    }
                    "apply-repair" => {
                        ensure!(!id.is_empty(), "missing skill id");
                        let source = text(body, "source");
                        ensure!(!source.trim().is_empty(), "missing candidate skill.c source");
                        run_voice_core(&["apply-repair", id], Some(source)).await?
                    }
                    "heal" => {
                        ensure!(!id.is_empty(), "missing skill id");
                        let ctx = run_voice_core(&["repair-context", id], None).await?;
                        ensure!(ctx["ok"] == true, "failed loading repair-context for {id}");
                        let err_msg = ctx["failure"]["error"].as_str().unwrap_or("runtime failure");
                        let vc_bin = find_voice_core_bin()
                            .map(|p| p.to_string_lossy().into_owned())
                            .unwrap_or_else(|| "reflex-voice-core".into());
                        let prompt = format!(
                            "Heal Reflex C23 skill `{id}` using Heuristic Learning.\n\
                             1. Run `\"{vc_bin}\" repair-context {id}` to inspect `skill.c`, `failure.json` (last error: {err_msg}), and `reflex_skill.h`.\n\
                             2. Rewrite `skill.c` as a clean closed-loop C23 micro-controller (you may use `rx_cli_query` / `rx_cua_query` + `strstr` to inspect state and branch safely while keeping `skill_guard_step()`; note `argv` omits the binary name, e.g. `const char *argv[] = {{ \"machine\", \"ls\", nullptr }};`).\n\
                             3. Pipe your patched `skill.c` into `\"{vc_bin}\" apply-repair {id}` (it automatically verifies gdp-wired proof + ftlc --facts audit + Seatbelt dry-run, or rolls back on error).\n\
                             4. Reply concisely with what broke and how the patch fixed it."
                        );
                        self.send_to_companion(app, &prompt, None, false, false, "this-mac", None)
                            .await?
                    }
                    "distill" => {
                        let payload = serde_json::to_string(body)?;
                        run_voice_core(&["distill-turn"], Some(&payload)).await?
                    }
                    _ => bail!("unknown skill action {op}"),
                };
                Ok(res)
            }
            "/api/cua/do" => {
                let goal = text(body, "goal");
                ensure!(!goal.trim().is_empty(), "missing goal");
                let machine = match text(body, "machine") {
                    "" | "local" | "here" => "this-mac",
                    m => m,
                };
                let max_steps = body["maxSteps"].as_u64();
                let watch_only = body["watch"] == true;
                let res = self
                    .run_tier1_loop(&app.broker, machine, goal, max_steps, watch_only)
                    .await?;
                if res["status"] == "completed" {
                    self.spawn_drain_queued_goals(app, machine);
                }
                Ok(json!({"ok": true, "result": res}))
            }
            _ => bail!("unknown voice endpoint"),
        }
    }

    async fn configured_companion_harness(&self, app: &Shared) -> (String, String, String) {
        let dedicated = self.settings.lock().await.companion_harness.trim().to_owned();
        let raw = if !dedicated.is_empty() {
            dedicated
        } else {
            let settings: Value = tokio::fs::read(app.cfg.data.join("settings.json"))
                .await
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or(Value::Null);
            settings["harness"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    std::env::var("REFLEX_HARNESS")
                        .ok()
                        .map(|s| s.trim().to_owned())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "claude".into())
                })
        };
        let (kind, profile) = raw
            .strip_suffix(']')
            .and_then(|s| s.split_once('['))
            .map(|(k, p)| (k.trim().to_owned(), p.trim().to_owned()))
            .unwrap_or_else(|| (raw.clone(), String::new()));
        let spec = if profile.is_empty() {
            kind.clone()
        } else {
            format!("{kind}[{profile}]")
        };
        (kind, profile, spec)
    }

    async fn resolve_live_companion(&self, app: &Shared) -> Option<(String, String)> {
        let workspace_suffix = "/.reflex/voice-workspace";
        let tracked = self.runtime.lock().await.companion_pane.clone();
        let mut agents = app.state.lock().await.agents.clone();

        let pick_from = |list: &[Value]| -> Option<(String, String)> {
            if let Some(ref pane) = tracked {
                if let Some(a) = list.iter().find(|a| text(a, "pane") == pane) {
                    let kind = text(a, "kind");
                    let profile = text(a, "profile");
                    let spec = if profile.is_empty() {
                        kind.to_owned()
                    } else {
                        format!("{kind}[{profile}]")
                    };
                    return Some((pane.clone(), spec));
                }
            }
            // Prefer an already-active voice-workspace session (non-empty `session`) over a blank idle pane.
            let mut best: Option<(String, String, bool)> = None;
            for a in list {
                let pane = text(a, "pane");
                let cwd = text(a, "cwd").trim_end_matches('/');
                if !pane.is_empty() && !pane.contains('/') && cwd.ends_with(workspace_suffix) {
                    let kind = text(a, "kind");
                    let profile = text(a, "profile");
                    let spec = if profile.is_empty() {
                        kind.to_owned()
                    } else {
                        format!("{kind}[{profile}]")
                    };
                    let has_session = !text(a, "session").is_empty();
                    match &best {
                        None => best = Some((pane.to_owned(), spec, has_session)),
                        Some((_, _, prev_has)) if !prev_has && has_session => {
                            best = Some((pane.to_owned(), spec, has_session));
                        }
                        _ => {}
                    }
                }
            }
            best.map(|(p, s, _)| (p, s))
        };

        if let Some((pane, spec)) = pick_from(&agents) {
            let mut rt = self.runtime.lock().await;
            rt.companion_pane = Some(pane.clone());
            rt.companion_harness = spec.clone();
            return Some((pane, spec));
        }

        // Startup-race guard: immediately after reflexd launches, `app.state.agents`
        // may not have finished its first poll yet. Query `hc` live before ever spawning!
        if let Ok((live_agents, _)) = crate::terminal::agents_with_children(&app.cfg.core).await {
            agents = live_agents;
            if let Some((pane, spec)) = pick_from(&agents) {
                let mut rt = self.runtime.lock().await;
                rt.companion_pane = Some(pane.clone());
                rt.companion_harness = spec.clone();
                return Some((pane, spec));
            }
        }

        if tracked.is_some() {
            self.runtime.lock().await.companion_pane = None;
        }
        None
    }

    async fn warm_companion(&self, app: &Shared, force_new: bool) -> Result<Value> {
        // Serialize concurrent warm/send requests so startup never double-spawns a second workspace pane.
        let _warm_guard = self.warm_lock.lock().await;

        if force_new {
            let workspace_suffix = "/.reflex/voice-workspace";
            let mut to_close: HashSet<String> = HashSet::new();
            if let Some((old_pane, _)) = self.resolve_live_companion(app).await {
                to_close.insert(old_pane);
            }
            if let Ok((live_agents, _)) = crate::terminal::agents_with_children(&app.cfg.core).await {
                for a in live_agents {
                    let pane = text(&a, "pane");
                    let cwd = text(&a, "cwd").trim_end_matches('/');
                    if !pane.is_empty() && !pane.contains('/') && cwd.ends_with(workspace_suffix) {
                        to_close.insert(pane.to_owned());
                    }
                }
            }
            for old_pane in to_close {
                let _ = crate::terminal::api(
                    &app.cfg.core,
                    "/api/close",
                    &json!({"pane": old_pane}),
                )
                .await;
            }
            let mut rt = self.runtime.lock().await;
            rt.companion_pane = None;
            rt.active_reply = None;
            rt.hud_card = None;
        } else if let Some((pane, spec)) = self.resolve_live_companion(app).await {
            let cwd = format!("{}/.reflex/voice-workspace", app.cfg.home);
            return Ok(json!({
                "ok": true,
                "warm": true,
                "reused": true,
                "pane": pane,
                "harness": spec,
                "cwd": cwd
            }));
        }

        let (kind, profile, spec) = self.configured_companion_harness(app).await;
        let dedicated_model = self.settings.lock().await.companion_model.trim().to_owned();
        let model = if !dedicated_model.is_empty() {
            dedicated_model
        } else {
            tokio::fs::read(app.cfg.data.join("settings.json"))
                .await
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| v["harnessModels"][&kind].as_str().map(str::trim).map(str::to_owned))
                .filter(|s| !s.is_empty() && !s.starts_with('-'))
                .unwrap_or_default()
        };
        let cwd = ensure_voice_workspace_trusted(&app.cfg.home, &kind, &profile)?;
        let mut spawn_body = json!({
            "cwd": cwd,
            "kind": kind,
            "profile": profile,
            "text": ""
        });
        if !model.is_empty() {
            spawn_body["model"] = json!(model);
        }
        let spawn_res = crate::terminal::api(
            &app.cfg.core,
            "/api/spawn",
            &spawn_body,
        )
        .await?;
        let pane = text(&spawn_res, "pane").to_owned();
        ensure!(!pane.is_empty(), "failed to warm voice companion pane");

        {
            let mut rt = self.runtime.lock().await;
            rt.companion_pane = Some(pane.clone());
            rt.companion_harness = spec.clone();
            rt.companion_model = model.clone();
        }
        self.record_event(
            "companion_warm",
            "tier2",
            if model.is_empty() {
                format!("Warmed {spec} companion ({pane})")
            } else {
                format!("Warmed {spec} [{model}] companion ({pane})")
            },
            0,
        )
        .await;
        Ok(json!({
            "ok": true,
            "warm": true,
            "reused": false,
            "pane": pane,
            "harness": spec,
            "model": model,
            "cwd": cwd
        }))
    }

    async fn classify_utterance_intent(
        &self,
        cleaned: &str,
        dry_run: bool,
        decision_healthy: bool,
    ) -> (VoiceIntent, bool) {
        let (has_active_reply, last_prompt, last_reply_preview) = {
            let rt = self.runtime.lock().await;
            if let Some(ref w) = rt.active_reply {
                (
                    true,
                    w.prompt.clone(),
                    truncate_chars(&w.last_text, 240),
                )
            } else {
                (false, String::new(), String::new())
            }
        };

        // Short follow-ups ("tell me more", "why?", "try that", "fix it") while a
        // Companion reply is open continue that thread immediately instead of clicking.
        if has_active_reply
            && !is_single_verb_gui_goal(cleaned)
            && looks_like_conversational_followup(cleaned)
        {
            return (VoiceIntent::AgentTask, has_deictic_screen_ref(cleaned));
        }

        if let Some(fast) = fast_classify_intent(cleaned) {
            return fast;
        }
        // Let typed `jev-fabric` classify all open-ended / fuzzy English boundaries
        // (even in dry_run — it is read-only!) instead of over-stuffing Rust wordlists.
        let _ = dry_run;
        if !decision_healthy {
            return (VoiceIntent::GuiAction, false);
        }
        let req = json!({
            "state": {
                "utterance": privacy::redact_text(cleaned),
                "hasActiveCompanionReply": has_active_reply,
                "lastCompanionPrompt": privacy::redact_text(&last_prompt),
                "lastCompanionReply": privacy::redact_text(&last_reply_preview),
            },
            "questions": {
                "intent": {
                    "type": "choice",
                    "instructions": "Classify the user's voice/HUD command into the best execution tier. If hasActiveCompanionReply is true and the utterance is a conversational follow-up to lastCompanionPrompt/lastCompanionReply, pick 'agent_task'.",
                    "criteria": {
                        "gui_action": "A direct desktop UI action (clicking, toggling, opening menus, navigating tabs, filling short form controls, selecting dropdowns, switching windows)",
                        "screen_question": "Asking a question about, summarizing, explaining, reading, or giving the user a summary of something currently visible on the screen (e.g. 'send me a summary of this page', 'what does this error mean')",
                        "agent_task": "Writing prose/lists/emails/code, organizing folders/files, analyzing CSVs/data, answering general questions, conversational follow-up, research, shell commands, or multi-step reasoning"
                    }
                },
                "needs_screen": {
                    "type": "boolean",
                    "instructions": "Does answering or completing this request depend on seeing what is currently open on the user's screen?"
                }
            }
        });
        if let Ok(res) = self.decide_warm(req, 2500, false).await {
            let choice = res["answers"]["intent"]["choice"]
                .as_str()
                .unwrap_or("gui_action");
            let needs_screen = res["answers"]["needs_screen"]["probability"]
                .as_f64()
                .unwrap_or(0.0)
                >= 0.55;
            return match choice {
                "screen_question" => (VoiceIntent::ScreenQuestion, true),
                "agent_task" => (
                    VoiceIntent::AgentTask,
                    needs_screen || has_deictic_screen_ref(cleaned),
                ),
                _ => (VoiceIntent::GuiAction, false),
            };
        }
        (VoiceIntent::GuiAction, false)
    }

    async fn try_dispatch_compiled_skill(
        &self,
        app: &Shared,
        cleaned: &str,
        decision_healthy: bool,
        dry_run: bool,
        started: Instant,
    ) -> Option<Value> {
        let matched = run_voice_core(&["match", cleaned], None).await.ok()?;
        if matched["matched"] != true || matched["slotsValid"] != true {
            return None;
        }
        let skill = &matched["skill"];
        let id = skill["id"].as_str()?.trim();
        if id.is_empty() {
            return None;
        }
        let title = skill["title"].as_str().unwrap_or(id);
        let exact = matched["exact"] == true;
        let promoted = skill["promoted"] == true;
        let quarantined = skill["quarantined"] == true;
        let proof_valid = skill["proofValid"] == true;
        let allow_destructive = skill["allowDestructive"] == true;

        let mut decision_confirmed = false;
        if !(promoted && exact) {
            if !decision_healthy {
                return None;
            }
            if dry_run {
                decision_confirmed = true;
            } else {
                let req = json!({
                    "state": {
                        "utterance": privacy::redact_text(cleaned),
                        "skillId": id,
                        "skillTitle": title,
                        "slots": matched["slots"],
                    },
                    "questions": {
                        "match_skill": {
                            "type": "boolean",
                            "instructions": "Does the user's command intend to execute this learned desktop shortcut with the extracted slots?"
                        }
                    }
                });
                let prob = self
                    .decide_warm(req, 1800, false)
                    .await
                    .ok()
                    .and_then(|r| r["answers"]["match_skill"]["probability"].as_f64())
                    .unwrap_or(0.0);
                decision_confirmed = prob >= 0.72;
            }
        }

        let gate = SkillDispatchGate::run(&SkillDispatchGateInput {
            enabled: true,
            hash_matches: true, // re-verified cryptographically by broker.c via pure-C23 SHA-256
            proof_valid,
            slots_valid: true,
            privacy_blocked: false,
            quarantined,
            promoted,
            exact_trigger: exact,
            decision_confirmed,
            risk_high: allow_destructive,
        });
        if !gate.run_l0 && !gate.run_l1 {
            if !dry_run && !(promoted && exact) && !decision_confirmed {
                let utt_c = privacy::redact_text(cleaned);
                let id_c = id.to_owned();
                tokio::spawn(async move {
                    let _ = run_voice_core(
                        &[
                            "record-replay",
                            "l1_rejected",
                            "tier0",
                            &utt_c,
                            "--skill",
                            &id_c,
                            "--reason",
                            "decision_rejected",
                        ],
                        None,
                    )
                    .await;
                });
            }
            return None;
        }
        let skill_tier = if gate.run_l0 { "l0" } else { "l1" };

        let mut args: Vec<String> = vec!["run".into(), id.to_owned()];
        if exact {
            args.push("--exact".into());
        }
        if decision_confirmed {
            args.push("--decision-confirmed".into());
        }
        if !exact && decision_confirmed {
            args.push("--utterance".into());
            args.push(cleaned.to_owned());
        }
        if dry_run {
            args.push("--dry-run".into());
        }
        if let Some(obj) = matched["slots"].as_object() {
            for (k, v) in obj {
                if let Some(sv) = v.as_str() {
                    args.push("--slot".into());
                    args.push(format!("{k}={sv}"));
                }
            }
        }
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let run_res = run_voice_core(&arg_refs, None).await.ok()?;
        if run_res["ok"] != true {
            // broker.c already recorded failure.json & demoted/quarantined via SkillLifecycleRule;
            // record redacted replay for HL self-healing & automatically trigger a bounded
            // background self-heal if the skill just entered quarantine (30m cooldown).
            if !dry_run {
                let utt_c = privacy::redact_text(cleaned);
                let id_c = id.to_owned();
                let err_c = privacy::redact_text(run_res["error"].as_str().unwrap_or("skill_failed"));
                let app_c = app.clone();
                tokio::spawn(async move {
                    let _ = run_voice_core(
                        &[
                            "record-replay",
                            "skill_failed",
                            "tier0",
                            &utt_c,
                            "--skill",
                            &id_c,
                            "--reason",
                            &err_c,
                        ],
                        None,
                    )
                    .await;
                    app_c.voice.maybe_spawn_auto_heal(&app_c, &id_c).await;
                });
            }
            return None;
        }

        if !dry_run {
            let utt_c = privacy::redact_text(cleaned);
            let id_c = id.to_owned();
            tokio::spawn(async move {
                let _ = run_voice_core(
                    &[
                        "record-replay",
                        "skill_hit",
                        "tier0",
                        &utt_c,
                        "--skill",
                        &id_c,
                        "--expected",
                        &id_c,
                    ],
                    None,
                )
                .await;
            });
        }

        {
            let mut rt = self.runtime.lock().await;
            rt.last_utterance_at = Some(Instant::now());
            if !dry_run {
                rt.obs_ring = None;
            }
        }
        let hud_text = run_res["hudText"].as_str().unwrap_or("").trim();
        if !hud_text.is_empty() && !dry_run {
            let mut rt = self.runtime.lock().await;
            rt.hud_card = Some(HudCard {
                id: format!("skill-{id}"),
                title: title.to_owned(),
                text: hud_text.to_owned(),
                kind: "info".into(),
                pane: String::new(),
                at_ms: now(),
                expires_at_ms: Some(now() + 8_000),
            });
        }

        self.record_event(
            "utterance",
            if gate.run_l0 { "skill_l0" } else { "skill_l1" },
            format!("{} → C23 skill {} ({})", privacy::redact_text(cleaned), id, skill_tier),
            started.elapsed().as_millis() as u64,
        )
        .await;

        Some(json!({
            "ok": true,
            "tier": "tier0",
            "skill": id,
            "skillTier": skill_tier,
            "compiler": skill["compiler"],
            "result": run_res,
            "ms": started.elapsed().as_millis() as u64
        }))
    }

    fn spawn_drain_queued_goals(&self, app: &Shared, machine: &str) {
        let app_c = app.clone();
        let machine_c = machine.to_owned();
        let start_gen = self.cancel_gen.load(Ordering::SeqCst);
        tokio::spawn(async move {
            for _ in 0..3 {
                if app_c.voice.cancel_gen.load(Ordering::SeqCst) != start_gen {
                    break;
                }
                let next = {
                    let mut rt = app_c.voice.runtime.lock().await;
                    rt.queued_goals.pop_front()
                };
                let Some(item) = next else { break };
                let goal = item.goal.trim();
                if goal.is_empty() || has_destructive_hint(goal) {
                    continue;
                }
                if let Some(t0_act) = parse_tier0(goal) {
                    if !matches!(t0_act, Tier0Action::Stop) {
                        let _ = app_c.voice.execute_tier0(&app_c.broker, &machine_c, &t0_act).await;
                        app_c
                            .voice
                            .record_event("queued_done", "tier0", format!("Ran queued: {goal}"), 0)
                            .await;
                        continue;
                    }
                }
                if app_c
                    .voice
                    .try_dispatch_compiled_skill(&app_c, goal, gate::has_decision_key(), false, Instant::now())
                    .await
                    .is_some()
                {
                    continue;
                }
                let intent = fast_classify_intent(goal);
                if matches!(intent, Some((VoiceIntent::AgentTask | VoiceIntent::ScreenQuestion, _))) {
                    let attach = matches!(intent, Some((_, true)));
                    let _ = app_c
                        .voice
                        .send_to_companion(&app_c, goal, None, false, attach, &machine_c, None)
                        .await;
                    break;
                }
                let _ = app_c
                    .voice
                    .run_tier1_loop(&app_c.broker, &machine_c, goal, None, false)
                    .await;
            }
        });
    }

    #[allow(clippy::too_many_arguments)]
    async fn evaluate_guarded_batch(
        &self,
        broker: &Broker,
        machine: &str,
        owner: &str,
        app_name: &str,
        safe_text: &str,
        confirm_outbound: bool,
        obs_digest: u64,
        step_num: u64,
        loop_cancel_gen: u64,
        stop_rx: &watch::Receiver<bool>,
        executed_action_keys: &mut HashSet<String>,
        batch_payloads: &[Value],
        batch_labels: &[String],
    ) -> GuardedBatchVerdict {
        let mut safe_payloads: Vec<Value> = Vec::with_capacity(batch_payloads.len());
        let mut safe_labels: Vec<String> = Vec::with_capacity(batch_labels.len());
        let mut saw_nav_in_batch = false;
        let mut truncated = false;

        for (step_idx, (payload, label)) in batch_payloads.iter().zip(batch_labels.iter()).enumerate() {
            let consequential = if confirm_outbound {
                resolve_consequential_target(payload, label, safe_text)
            } else {
                None
            };
            let dedup_key = format!(
                "{}:{}:{}",
                obs_digest,
                step_num,
                canonical_action_sig(label)
            );
            let already_executed = executed_action_keys.contains(&dedup_key);
            let cancel_gen_matches =
                self.cancel_gen.load(Ordering::SeqCst) == loop_cancel_gen && !*stop_rx.borrow();
            let window_matches = !app_name.is_empty()
                && !matches!(
                    app_name.to_ascii_lowercase().as_str(),
                    "securityagent" | "universalaccessauthwarn" | "usernotificationcenter"
                );
            let dgate = DesktopExecutionGate::run(&DesktopExecutionGateInput {
                cancel_gen_matches,
                already_executed,
                stale_dom_after_nav: saw_nav_in_batch && step_idx > 0,
                window_matches,
                privacy_blocked: false,
                consequential_target: consequential.is_some(),
                explicit_consent: false,
                is_retry: false,
            });
            if dgate.drop_stale {
                if !cancel_gen_matches {
                    return GuardedBatchVerdict::Cancelled;
                }
                truncated = true;
                break;
            }
            if dgate.skip_duplicate {
                continue;
            }
            if dgate.ask_human {
                let target_desc = consequential.unwrap_or_else(|| label.clone());
                let _ = broker
                    .dispatch_internal(json!({
                        "op": "handoff",
                        "machine": machine,
                        "owner": owner,
                        "origin": "here",
                        "pane": ""
                    }))
                    .await;
                return GuardedBatchVerdict::HandoffHuman {
                    target_label: target_desc,
                    payload: payload.clone(),
                };
            }
            if dgate.execute {
                executed_action_keys.insert(dedup_key);
                if is_navigation_action(payload, label) {
                    saw_nav_in_batch = true;
                }
                safe_payloads.push(payload.clone());
                safe_labels.push(label.clone());
            }
        }
        GuardedBatchVerdict::Execute {
            payloads: safe_payloads,
            labels: safe_labels,
            truncated,
        }
    }

    /// Bounded, proof-carrying background self-healing (Subtle RSI):
    /// If a compiled C23 skill enters quarantine after repeated failures, automatically
    /// dispatch ONE silent repair cycle to the idle warm Companion (30m per-skill cooldown),
    /// gated by gdp-wired v0.78.0 + ftlc --facts + Seatbelt dry-run + atomic rollback.
    async fn maybe_spawn_auto_heal(&self, app: &Shared, skill_id: &str) {
        let Ok(ctx) = run_voice_core(&["repair-context", skill_id], None).await else {
            return;
        };
        if ctx["ok"] != true || ctx["skill"]["quarantined"] != true {
            return;
        }
        {
            let mut rt = self.runtime.lock().await;
            let companion_busy = rt.active_reply.as_ref().is_some_and(|w| w.streaming);
            if companion_busy {
                return;
            }
            if rt
                .auto_heal_cooldown
                .get(skill_id)
                .is_some_and(|t| t.elapsed() < Duration::from_secs(1800))
            {
                return;
            }
            rt.auto_heal_cooldown
                .insert(skill_id.to_owned(), Instant::now());
        }
        let err_msg = ctx["failure"]["error"]
            .as_str()
            .unwrap_or("runtime failure");
        let vc_bin = find_voice_core_bin()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "reflex-voice-core".into());
        let prompt = format!(
            "[Autonomous Skill Self-Heal] Reflex C23 skill `{skill_id}` entered quarantine (last error: {err_msg}).\n\
             1. Run `\"{vc_bin}\" repair-context {skill_id}` to inspect `skill.c`, `failure.json`, and `reflex_skill.h`.\n\
             2. Rewrite `skill.c` as a clean closed-loop C23 micro-controller keeping `skill_guard_step()` (you may use `rx_cli_query` / `rx_cua_query` + `strstr`).\n\
             3. Pipe your patched `skill.c` into `\"{vc_bin}\" apply-repair {skill_id}` (auto-verified by gdp-wired + ftlc --facts + Seatbelt dry-run, with atomic rollback).\n\
             4. Verify `\"{vc_bin}\" replay-eval` shows zero regressions. Do NOT post a HUD card unless asked."
        );
        self.record_event(
            "auto_heal_started",
            "tier2",
            format!("Auto-healing quarantined skill {skill_id}"),
            0,
        )
        .await;
        let _ = self
            .send_to_companion(app, &prompt, None, false, false, "this-mac", None)
            .await;
    }

    async fn handle_mid_task_steer(
        &self,
        raw: &str,
        is_final: bool,
        simulate_active: bool,
    ) -> Value {
        let cleaned = raw.trim();
        let has_active_task = simulate_active || self.running_loop.load(Ordering::SeqCst);
        let has_paused_task = !self.runtime.lock().await.paused_stack.is_empty();
        let mut parsed = parse_agenda_steer(cleaned);
        let mut is_stop = matches!(parse_tier0(cleaned), Some(Tier0Action::Stop));

        // Generalized semantic steering via typed `jev-fabric`:
        // For novel/unmatched natural phrasing OR ambiguous destructive words while a task is active,
        // let `jev-fabric` classify steering intent + true semantic risk (understanding negations
        // like "hold everything, don't wipe that yet, archive it instead") before AgendaSteerPolicy!
        let deterministic_match = is_stop
            || parsed.is_scratch
            || ((parsed.is_queue_prefix || parsed.is_course_correct) && !parsed.is_destructive);
        if has_active_task && is_final && !deterministic_match && !cleaned.is_empty() && gate::has_decision_key() {
            let req = json!({
                "state": {
                    "utterance": privacy::redact_text(cleaned),
                    "hasActiveTask": true,
                },
                "questions": {
                    "steer_kind": {
                        "type": "choice",
                        "instructions": "Classify how this live voice interruption should steer the currently running desktop task.",
                        "criteria": {
                            "abort": "User wants to stop or halt the running task immediately",
                            "scratch": "User wants to drop or cancel what they just said / queued",
                            "queue_after": "User wants to queue a follow-up task to run AFTER the current task finishes (e.g. 'once that's done, ...', 'then open ...')",
                            "course_correct": "User wants to adjust, redirect, or refine the currently running task mid-flight (e.g. 'hold everything, archive it instead', 'skip the first one')",
                            "interrupt_and_pause": "User wants to pause the current task and switch immediately to a different unrelated task",
                            "none": "Not a steering command"
                        }
                    },
                    "destructive_intent": {
                        "type": "boolean",
                        "instructions": "Does the user's ACTUAL intended action ask to delete, wipe, send, buy, publish, or perform an irreversible external side effect? Answer false if the user is PREVENTING or NEGATING a destructive action (e.g. 'don't delete that, archive it instead')."
                    }
                }
            });
            if let Ok(res) = self.decide_warm(req, 1800, false).await {
                let kind = res["answers"]["steer_kind"]["choice"].as_str().unwrap_or("none");
                let destr_prob = res["answers"]["destructive_intent"]["probability"]
                    .as_f64()
                    .unwrap_or(0.0);
                parsed.is_destructive = destr_prob >= 0.55;
                match kind {
                    "abort" => is_stop = true,
                    "scratch" => parsed.is_scratch = true,
                    "queue_after" => {
                        parsed.is_queue_prefix = true;
                        parsed.is_course_correct = false;
                    }
                    "course_correct" => {
                        parsed.is_course_correct = true;
                        parsed.is_queue_prefix = false;
                    }
                    "interrupt_and_pause" => {
                        parsed.is_course_correct = false;
                        parsed.is_queue_prefix = false;
                    }
                    _ => {}
                }
            }
        }

        let verdict = AgendaSteerPolicy::run(&AgendaSteerPolicyInput {
            has_active_task,
            is_final,
            is_stop,
            is_scratch: parsed.is_scratch,
            is_queue_prefix: parsed.is_queue_prefix,
            is_course_correct: parsed.is_course_correct,
            is_destructive: parsed.is_destructive,
            has_paused_task,
        });

        if verdict.abort {
            self.stop_all().await;
            return json!({"ok": true, "handled": true, "action": "abort"});
        }
        if verdict.scratch_and_resume {
            let resumed = {
                let mut rt = self.runtime.lock().await;
                rt.stop_tx.send_replace(true);
                rt.steering_note = None;
                rt.paused_stack.pop()
            };
            self.cancel_gen.fetch_add(1, Ordering::SeqCst);
            return json!({
                "ok": true,
                "handled": true,
                "action": "scratch_and_resume",
                "resumedGoal": resumed.as_ref().map(|p| p.goal.as_str()),
            });
        }
        if verdict.scratch_only {
            self.stop_all().await;
            return json!({"ok": true, "handled": true, "action": "scratch_only"});
        }
        if verdict.queue_after {
            let goal = parsed.extracted.clone();
            let mut rt = self.runtime.lock().await;
            if rt.queued_goals.len() >= 8 {
                rt.queued_goals.pop_front();
            }
            rt.queued_goals.push_back(QueuedGoal {
                id: format!("q-{}", now()),
                goal: privacy::redact_text(&goal),
                queued_at_ms: now(),
            });
            return json!({
                "ok": true,
                "handled": true,
                "action": "queue_after",
                "queuedGoal": privacy::redact_text(&goal),
                "queueDepth": rt.queued_goals.len(),
            });
        }
        if verdict.course_correct {
            let note = parsed.extracted.clone();
            let mut rt = self.runtime.lock().await;
            rt.steering_note = Some(privacy::redact_text(&note));
            return json!({
                "ok": true,
                "handled": true,
                "action": "course_correct",
                "steeringNote": rt.steering_note,
            });
        }
        if verdict.interrupt_and_pause {
            let mut rt = self.runtime.lock().await;
            if let Some(prev_goal) = rt.active_goal.clone() {
                if rt.paused_stack.len() >= 4 {
                    rt.paused_stack.remove(0);
                }
                rt.paused_stack.push(PausedTask {
                    id: format!("p-{}", now()),
                    goal: prev_goal,
                    created_at_ms: now(),
                    steps_done: 0,
                });
            }
            rt.stop_tx.send_replace(true);
            self.cancel_gen.fetch_add(1, Ordering::SeqCst);
            return json!({
                "ok": true,
                "handled": true,
                "action": "interrupt_and_pause",
                "pausedCount": rt.paused_stack.len(),
                "nextGoal": privacy::redact_text(cleaned),
            });
        }
        json!({
            "ok": true,
            "handled": false,
            "action": "ignored",
            "rejectedDestructive": parsed.is_destructive,
        })
    }

    async fn resolve_cursor_xy(&self) -> Option<(i32, i32)> {
        if let Some(xy) = get_macos_cursor_xy() {
            self.runtime.lock().await.last_cursor = Some(xy);
            return Some(xy);
        }
        self.runtime.lock().await.last_cursor
    }

    async fn capture_pointer_context(
        &self,
        app: &Shared,
        machine: &str,
    ) -> Option<(String, String, String, Option<String>)> {
        let (cx, cy) = self.resolve_cursor_xy().await?;
        let (s_app, s_win, s_text, mut s_img) = self.capture_screen_context(app, machine).await?;
        if s_win == "[Protected]" {
            return Some((s_app, s_win, s_text, None));
        }

        // Capture full display via cua-driver's watch-lease `get_desktop_state` (already holds
        // Screen Recording TCC) and crop a HiDPI-accurate 384x384 region around (cx, cy) via `sips`.
        let owner = VOICE_OWNER;
        let _ = self
            .acquire_voice_lease(&app.broker, machine, owner, true, false)
            .await;
        if let Ok(ds) = app
            .broker
            .dispatch_internal(json!({
                "op": "call",
                "machine": machine,
                "owner": owner,
                "origin": "here",
                "pane": "",
                "tool": "get_desktop_state",
                "args": {}
            }))
            .await
        {
            if ds["ok"] == true {
                let res = &ds["result"];
                if let Some(b64) = res["screenshot_png_b64"].as_str() {
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()) {
                        let sw = res["screen_width"].as_f64().unwrap_or(1920.0).max(1.0);
                        let sh = res["screen_height"].as_f64().unwrap_or(1080.0).max(1.0);
                        let iw = res["screenshot_width"].as_f64().unwrap_or(sw).max(1.0);
                        let ih = res["screenshot_height"].as_f64().unwrap_or(sh).max(1.0);
                        let ox = res["frame_origin"]["x"].as_f64().unwrap_or(0.0);
                        let oy = res["frame_origin"]["y"].as_f64().unwrap_or(0.0);
                        let px = ((cx as f64 - ox) * iw / sw).round() as i32;
                        let py = ((cy as f64 - oy) * ih / sh).round() as i32;
                        let cw = 384i32.min(iw as i32);
                        let ch = 384i32.min(ih as i32);
                        let left = (px - cw / 2).clamp(0, (iw as i32 - cw).max(0));
                        let top = (py - ch / 2).clamp(0, (ih as i32 - ch).max(0));

                        let dir = PathBuf::from(&app.cfg.home).join(".reflex/voice-workspace");
                        let _ = fs::create_dir_all(&dir);
                        let full_png = dir.join(".desktop-full.png");
                        let crop_jpg = dir.join(".pointer-lens.jpg");
                        if fs::write(&full_png, &bytes).is_ok() {
                            if crop_image_with_sips(&full_png, &crop_jpg, top, left, ch, cw).await {
                                s_img = Some(crop_jpg.to_string_lossy().into_owned());
                            }
                            let _ = fs::remove_file(&full_png);
                        }
                    }
                }
            }
        }

        let focused_text = format!(
            "[Pointer Lens at ({cx}, {cy}) · 384x384 region around cursor]\n{s_text}"
        );
        Some((s_app, s_win, truncate_chars(&focused_text, 2400), s_img))
    }

    async fn capture_ambient_context(
        &self,
        app: &Shared,
        machine: &str,
    ) -> Option<(String, String, String, Option<String>)> {
        let mut ctx = self.capture_screen_context(app, machine).await?;
        if let Some((cx, cy)) = self.resolve_cursor_xy().await {
            if !ctx.2.contains("[Cursor:") {
                ctx.2 = format!("[Cursor: ({cx}, {cy})]\n{}", ctx.2);
                let mut rt = self.runtime.lock().await;
                if let Some(ref mut cached) = rt.obs_ring {
                    cached.text = ctx.2.clone();
                    cached.captured_at = Instant::now();
                }
            }
        }
        Some(ctx)
    }

    async fn capture_screen_context(&self, app: &Shared, machine: &str) -> Option<(String, String, String, Option<String>)> {
        // Fast (~9ms, zero-TCC) macOS frontmost app check via `lsappinfo` before using cache
        // or contending on `cua-driver`.
        let front_app_fast = if machine == "this-mac" {
            frontmost_app_macos().await
        } else {
            None
        };

        // Warm Observation Ring fast-path: reuse fresh (<4000ms) snapshot in 0ms if app unchanged!
        // (Any Tier-0 / skill / Tier-1 action immediately invalidates obs_ring.)
        {
            let rt = self.runtime.lock().await;
            if let Some(ref cached) = rt.obs_ring {
                let app_matches = front_app_fast
                    .as_deref()
                    .map(|f| f.eq_ignore_ascii_case(&cached.app))
                    .unwrap_or(true);
                if app_matches && cached.captured_at.elapsed() <= Duration::from_millis(4000) {
                    return Some((
                        cached.app.clone(),
                        cached.window.clone(),
                        cached.text.clone(),
                        cached.image_path.clone(),
                    ));
                }
            }
        }
        let settings = self.settings.lock().await.clone();

        // Fast lock-free Ardia path: read active Ardia tab without contending on `cua-driver`
        // so screen reading, `.env` redaction, and banking Privacy Shield NEVER wedge or fail!
        if let Some(front_app) = front_app_fast {
            if front_app.eq_ignore_ascii_case("Ardia") {
                if let Some(bin) = resolve_ardia_bin() {
                    if let Some(tab) = ardia_here(&bin).await {
                        if privacy::is_privacy_blocked(
                            &front_app,
                            &tab.url,
                            &tab.title,
                            &settings.excluded_apps,
                            settings.privacy_shield,
                        ) {
                            let res: (String, String, String, Option<String>) = (
                                front_app,
                                "[Protected]".into(),
                                "[Privacy Shield active — protected screen hidden]".into(),
                                None,
                            );
                            let mut rt = self.runtime.lock().await;
                            rt.obs_ring = Some(ObservationCache {
                                app: res.0.clone(),
                                window: res.1.clone(),
                                text: res.2.clone(),
                                image_path: None,
                                captured_at: Instant::now(),
                            });
                            return Some(res);
                        }
                        let readable = ardia_here_read(&bin).await.unwrap_or_default();
                        let raw = if readable.is_empty() {
                            format!("URL: {}\nTitle: {}\n{}", tab.url, tab.title, tab.snapshot_text)
                        } else {
                            format!(
                                "URL: {}\nTitle: {}\nPage text:\n{}\n\nInteractive elements:\n{}",
                                tab.url,
                                tab.title,
                                truncate_chars(&readable, 1400),
                                truncate_chars(&tab.snapshot_text, 900)
                            )
                        };
                        let safe = if settings.privacy_shield {
                            privacy::redact_text(&raw)
                        } else {
                            raw
                        };
                        let result_tuple = (
                            front_app,
                            privacy::redact_text(&tab.title),
                            truncate_chars(&safe, 2400),
                            None,
                        );
                        let mut rt = self.runtime.lock().await;
                        rt.obs_ring = Some(ObservationCache {
                            app: result_tuple.0.clone(),
                            window: result_tuple.1.clone(),
                            text: result_tuple.2.clone(),
                            image_path: None,
                            captured_at: Instant::now(),
                        });
                        return Some(result_tuple);
                    }
                }
            }
        }

        let owner = VOICE_OWNER;
        let _ = self
            .acquire_voice_lease(&app.broker, machine, owner, true, false)
            .await
            .ok()?;
        let (app_name, initial_title) = self
            .ensure_live_app(&app.broker, machine, owner, None, false)
            .await
            .ok()?;

        // Prefer Ardia's fast DOM snapshot when Ardia is frontmost.
        if app_name.eq_ignore_ascii_case("Ardia") {
            if let Some(bin) = resolve_ardia_bin() {
                if let Some(tab) = ardia_here(&bin).await {
                    if privacy::is_privacy_blocked(
                        &app_name,
                        &tab.url,
                        &tab.title,
                        &settings.excluded_apps,
                        settings.privacy_shield,
                    ) {
                        return Some((
                            app_name,
                            "[Protected]".into(),
                            "[Privacy Shield active — protected screen hidden]".into(),
                            None,
                        ));
                    }
                    let readable = ardia_here_read(&bin).await.unwrap_or_default();
                    let raw = if readable.is_empty() {
                        format!("URL: {}\nTitle: {}\n{}", tab.url, tab.title, tab.snapshot_text)
                    } else {
                        format!(
                            "URL: {}\nTitle: {}\nPage text:\n{}\n\nInteractive elements:\n{}",
                            tab.url,
                            tab.title,
                            truncate_chars(&readable, 1400),
                            truncate_chars(&tab.snapshot_text, 900)
                        )
                    };
                    let safe = if settings.privacy_shield {
                        privacy::redact_text(&raw)
                    } else {
                        raw
                    };
                    let result_tuple = (
                        app_name,
                        privacy::redact_text(&tab.title),
                        truncate_chars(&safe, 2400),
                        None,
                    );
                    {
                        let mut rt = self.runtime.lock().await;
                        rt.obs_ring = Some(ObservationCache {
                            app: result_tuple.0.clone(),
                            window: result_tuple.1.clone(),
                            text: result_tuple.2.clone(),
                            image_path: None,
                            captured_at: Instant::now(),
                        });
                    }
                    return Some(result_tuple);
                }
            }
        }

        let view_res = app
            .broker
            .dispatch_internal(json!({
                "op": "call",
                "machine": machine,
                "owner": owner,
                "origin": "here",
                "pane": "",
                "tool": "computer",
                "args": {
                    "format": "jpeg",
                    "quality": 70,
                    "max_width": 1280
                }
            }))
            .await
            .ok()?;
        if view_res["ok"] != true {
            return None;
        }
        let raw_text = extract_mcp_text(&view_res["result"]);
        let wtitle = parse_window_title(&raw_text)
            .or_else(|| extract_first_static_title(&raw_text))
            .unwrap_or(initial_title);
        let header_hint = format!(
            "{} {}",
            wtitle,
            extract_first_static_title(&raw_text).unwrap_or_default()
        );
        if privacy::is_privacy_blocked(
            &app_name,
            "",
            &header_hint,
            &settings.excluded_apps,
            settings.privacy_shield,
        ) {
            return Some((
                app_name,
                "[Protected]".into(),
                "[Privacy Shield active — protected screen hidden]".into(),
                None,
            ));
        }

        let safe = if settings.privacy_shield {
            privacy::redact_text(&raw_text)
        } else {
            raw_text
        };

        let mut image_path = None;
        if let Some((b64, _mime)) = extract_mcp_image(&view_res["result"]) {
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()) {
                let dir = PathBuf::from(&app.cfg.home).join(".reflex/voice-workspace");
                let _ = fs::create_dir_all(&dir);
                let img = dir.join(".screen.jpg");
                if fs::write(&img, bytes).is_ok() {
                    image_path = Some(img.to_string_lossy().into_owned());
                }
            }
        }

        let result_tuple = (
            app_name,
            privacy::redact_text(&wtitle),
            truncate_chars(&safe, 2400),
            image_path,
        );
        {
            let mut rt = self.runtime.lock().await;
            rt.obs_ring = Some(ObservationCache {
                app: result_tuple.0.clone(),
                window: result_tuple.1.clone(),
                text: result_tuple.2.clone(),
                image_path: result_tuple.3.clone(),
                captured_at: Instant::now(),
            });
        }
        Some(result_tuple)
    }

    async fn send_to_companion(
        &self,
        app: &Shared,
        prompt: &str,
        explicit_pane: Option<String>,
        reset: bool,
        attach_screen: bool,
        machine: &str,
        handoff: Option<Value>,
    ) -> Result<Value> {
        let (pane, harness, profile) = if let Some(p) = explicit_pane {
            let agents = app.state.lock().await.agents.clone();
            let a = agents.iter().find(|a| text(a, "pane") == p);
            let k = a.map(|v| text(v, "kind").to_owned()).unwrap_or_else(|| "claude".into());
            let pr = a.map(|v| text(v, "profile").to_owned()).unwrap_or_default();
            (p, k, pr)
        } else {
            let warm = self.warm_companion(app, reset).await?;
            let p = text(&warm, "pane").to_owned();
            let spec = text(&warm, "harness").to_owned();
            let (k, pr) = spec
                .strip_suffix(']')
                .and_then(|s| s.split_once('['))
                .map(|(k, pr)| (k.to_owned(), pr.to_owned()))
                .unwrap_or((spec, String::new()));
            (p, k, pr)
        };

        // Build grounded wire prompt when screen context or a stateful Tier-1 handoff is needed.
        let wire_prompt = if let Some(ref h) = handoff {
            let steps: Vec<&str> = h["completedSteps"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let h_app = h["app"].as_str().unwrap_or("");
            let h_win = h["window"].as_str().unwrap_or("");
            let h_text = h["screenText"].as_str().unwrap_or("");
            let mut prefix = String::from("[Handoff from desktop control");
            if !steps.is_empty() {
                prefix.push_str(&format!(" · Already completed: {}", steps.join(" -> ")));
            }
            if !h_app.is_empty() {
                prefix.push_str(&format!(" · App: {h_app}"));
            }
            if !h_win.is_empty() {
                prefix.push_str(&format!(" · Window: {h_win}"));
            }
            prefix.push(']');
            if !h_text.trim().is_empty() {
                prefix.push('\n');
                prefix.push_str(&truncate_chars(h_text.trim(), 1800));
            }
            format!("{prefix}\n\nContinue without repeating completed steps: {prompt}")
        } else if attach_screen {
            let pointer_mode = is_pointer_question(prompt);
            {
                let mut rt = self.runtime.lock().await;
                rt.active_action = Some(if pointer_mode {
                    "Inspecting under cursor".into()
                } else {
                    "Reading screen".into()
                });
            }
            let ctx = if pointer_mode {
                match self.capture_pointer_context(app, machine).await {
                    Some(c) => Some(c),
                    None => self.capture_screen_context(app, machine).await,
                }
            } else {
                self.capture_screen_context(app, machine).await
            };
            {
                let mut rt = self.runtime.lock().await;
                rt.active_action = None;
            }
            if let Some((s_app, s_win, s_text, s_img)) = ctx {
                let mut header = format!("[Active Screen · App: {s_app}");
                if !s_win.is_empty() {
                    header.push_str(&format!(" · Window: {s_win}"));
                }
                if let Some(ref img) = s_img {
                    header.push_str(&format!(" · Screenshot: {img}"));
                }
                header.push(']');
                format!("{header}\n{s_text}\n\nUser request: {prompt}")
            } else {
                prompt.to_owned()
            }
        } else {
            prompt.to_owned()
        };

        // Prepend tiny rolling working-context ring (~100 tokens) from voice-core
        // so Companion sees recent L0/L1/Tier-1 actions without re-running them.
        let recent_ctx = run_voice_core(&["entities"], None)
            .await
            .ok()
            .and_then(|v| format_recent_voice_context(&v));
        let wire_prompt = match recent_ctx {
            Some(ctx_line) => format!("{ctx_line}\n\n{wire_prompt}"),
            None => wire_prompt,
        };

        // Snapshot baseline transcript count & screen before sending so only the new turn streams.
        let (session, cwd) = {
            let agents = app.state.lock().await.agents.clone();
            agents
                .iter()
                .find(|a| text(a, "pane") == pane)
                .map(|a| (text(a, "session").to_owned(), text(a, "cwd").to_owned()))
                .unwrap_or_default()
        };
        let baseline_count =
            read_assistant_messages(&app.cfg.home, &harness, &profile, &session, &cwd).len();
        let baseline_tool_count =
            read_turn_shell_commands(&app.cfg.home, &harness, &profile, &session, &cwd).len();
        let baseline_screen = crate::terminal::api(
            &app.cfg.core,
            "/api/pane",
            &json!({"pane": pane, "lines": 120}),
        )
        .await
        .ok()
        .map(|r| text(&r, "text").to_owned())
        .unwrap_or_default();

        // Wait cleanly if a freshly warmed pane is still finishing startup.
        let deadline = Instant::now() + Duration::from_secs(16);
        loop {
            match crate::terminal::api(
                &app.cfg.core,
                "/api/send",
                &json!({"pane": pane, "text": wire_prompt}),
            )
            .await
            {
                Ok(_) => break,
                Err(e) => {
                    let msg = e.to_string();
                    if msg.contains("agent_not_ready") && Instant::now() < deadline {
                        tokio::time::sleep(Duration::from_millis(220)).await;
                        continue;
                    }
                    return Err(e);
                }
            }
        }

        let started_ms = now();
        {
            let mut rt = self.runtime.lock().await;
            rt.hud_card = None;
            rt.hud_status_line = None;
            rt.active_reply = Some(ActiveReplyWatch {
                pane: pane.clone(),
                harness: harness.clone(),
                profile: profile.clone(),
                prompt: prompt.to_owned(),
                started_at_ms: started_ms,
                baseline_transcript_count: baseline_count,
                baseline_tool_count,
                distilled: false,
                baseline_screen,
                last_text: String::new(),
                last_status: "working".into(),
                saw_working: false,
                streaming: true,
                updated_at_ms: started_ms,
            });
        }

        let spec = if profile.is_empty() {
            harness.clone()
        } else {
            format!("{harness}[{profile}]")
        };
        Ok(json!({
            "ok": true,
            "pane": pane,
            "harness": spec,
            "sent": true
        }))
    }

    async fn refresh_active_reply(&self, app: &Shared) -> Option<AgentReplySnapshot> {
        let meta = {
            let rt = self.runtime.lock().await;
            let w = rt.active_reply.as_ref()?;
            (
                w.pane.clone(),
                w.harness.clone(),
                w.profile.clone(),
                w.prompt.clone(),
                w.started_at_ms,
                w.baseline_transcript_count,
                w.baseline_tool_count,
                w.distilled,
                w.baseline_screen.clone(),
                w.last_text.clone(),
            )
        };
        let (
            pane,
            mut harness,
            mut profile,
            prompt,
            started_at_ms,
            baseline_count,
            baseline_tool_count,
            already_distilled,
            baseline_screen,
            prev_text,
        ) = meta;

        let agent_info = {
            let agents = app.state.lock().await.agents.clone();
            agents.into_iter().find(|a| text(a, "pane") == pane)
        };
        let (status, session, cwd) = if let Some(ref a) = agent_info {
            let k = text(a, "kind");
            if !k.is_empty() {
                harness = k.to_owned();
            }
            let pr = text(a, "profile");
            if !pr.is_empty() {
                profile = pr.to_owned();
            }
            (
                text(a, "status").to_owned(),
                text(a, "session").to_owned(),
                text(a, "cwd").to_owned(),
            )
        } else {
            ("idle".into(), String::new(), String::new())
        };

        // 1. Prefer clean structured assistant messages from the harness JSONL transcript.
        let msgs = read_assistant_messages(&app.cfg.home, &harness, &profile, &session, &cwd);
        let mut live_text = if msgs.len() > baseline_count {
            msgs[baseline_count..]
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n\n")
        } else {
            String::new()
        };

        // 2. While tokens are streaming before transcript flush, fall back to clean live screen diff.
        if live_text.is_empty() || status == "working" {
            if let Ok(r) = crate::terminal::api(
                &app.cfg.core,
                "/api/pane",
                &json!({"pane": pane, "lines": 120}),
            )
            .await
            {
                let screen = text(&r, "text");
                let extracted = extract_screen_reply(screen, &baseline_screen, &prompt);
                if extracted.len() > live_text.len() {
                    live_text = extracted;
                }
            }
        }

        let elapsed_ms = now().saturating_sub(started_at_ms);

        let mut rt = self.runtime.lock().await;
        let stopped_now = *rt.stop_tx.borrow();
        if let Some(ref mut w) = rt.active_reply {
            if w.pane == pane {
                w.harness = harness.clone();
                w.profile = profile.clone();
                w.last_status = status.clone();
                if status == "working" {
                    w.saw_working = true;
                }
                if !live_text.is_empty() && live_text != prev_text {
                    w.last_text = live_text;
                    w.updated_at_ms = now();
                }
                let still_working = if status == "working" {
                    true
                } else if status == "done" && (w.saw_working || !w.last_text.is_empty()) {
                    false
                } else if w.saw_working {
                    false
                } else if !w.last_text.is_empty() {
                    elapsed_ms < 2_500
                } else {
                    elapsed_ms < 8_000
                };
                w.streaming = still_working;
                let should_distill = !still_working
                    && !already_distilled
                    && !w.distilled
                    && !stopped_now
                    && !prompt.trim().is_empty();
                if should_distill {
                    w.distilled = true;
                    let home_c = app.cfg.home.clone();
                    let h_c = w.harness.clone();
                    let pr_c = w.profile.clone();
                    let sess_c = session.clone();
                    let cwd_c = cwd.clone();
                    let prompt_c = w.prompt.clone();
                    let reply_summary = truncate_chars(w.last_text.trim(), 160);
                    tokio::spawn(async move {
                        let _ = run_voice_core(
                            &["remember", "tier2", &prompt_c, "--output", &reply_summary],
                            None,
                        )
                        .await;
                        let cmds =
                            read_turn_shell_commands(&home_c, &h_c, &pr_c, &sess_c, &cwd_c);
                        if cmds.len() > baseline_tool_count {
                            let new_cmds: Vec<String> = cmds[baseline_tool_count..]
                                .iter()
                                .take(8)
                                .cloned()
                                .collect();
                            if !new_cmds.is_empty() {
                                let payload = json!({
                                    "utterance": prompt_c,
                                    "commands": new_cmds,
                                })
                                .to_string();
                                let _ = run_voice_core(&["distill-turn"], Some(&payload)).await;
                            }
                        }
                    });
                }
                return Some(AgentReplySnapshot {
                    pane: w.pane.clone(),
                    harness: w.harness.clone(),
                    profile: w.profile.clone(),
                    status: w.last_status.clone(),
                    streaming: w.streaming,
                    prompt: w.prompt.clone(),
                    text: w.last_text.clone(),
                    updated_at_ms: w.updated_at_ms,
                });
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tier0_and_wake_prefix() {
        assert_eq!(
            strip_wake_prefix("Hey Reflex, open Linear", "reflex"),
            (true, "open Linear".into())
        );
        assert_eq!(
            parse_tier0("open Linear"),
            Some(Tier0Action::OpenUrl("https://linear.app".into()))
        );
        assert_eq!(
            parse_tier0("open Xcode"),
            Some(Tier0Action::OpenApp("Xcode".into()))
        );
        assert_eq!(parse_tier0("stop"), Some(Tier0Action::Stop));
        assert_eq!(
            parse_tier0("dictate looks good to me"),
            Some(Tier0Action::Dictate("looks good to me".into()))
        );
        // Multi-step utterance does NOT match Tier-0 single-open, so EarlyOpen can prewarm it.
        assert_eq!(parse_tier0("open Xcode and build the project"), None);
        assert_eq!(
            extract_early_mention("open Xcode and build"),
            Some(("Xcode".into(), Tier0Action::OpenApp("Xcode".into())))
        );
        // Trailing word is still incomplete ("open Xcode" -> 2 words -> waits for next word).
        assert_eq!(extract_early_mention("open Xcode"), None);
    }

    #[test]
    fn routes_via_proven_voice_policy() {
        let stop = VoiceRoutePolicy::run(&VoiceRoutePolicyInput {
            enabled: true,
            addressed: false,
            side_chatter: true,
            stop_word: true,
            tier0_match: true,
            needs_generation: false,
            decision_healthy: true,
            desktop_allowed: true,
        });
        assert!(stop.abort && !stop.tier0 && !stop.tier1 && !stop.tier2);

        let t1 = VoiceRoutePolicy::run(&VoiceRoutePolicyInput {
            enabled: true,
            addressed: true,
            side_chatter: false,
            stop_word: false,
            tier0_match: false,
            needs_generation: false,
            decision_healthy: true,
            desktop_allowed: true,
        });
        assert!(t1.tier1 && !t1.tier0 && !t1.tier2);

        let t2 = VoiceRoutePolicy::run(&VoiceRoutePolicyInput {
            enabled: true,
            addressed: true,
            side_chatter: false,
            stop_word: false,
            tier0_match: false,
            needs_generation: true,
            decision_healthy: true,
            desktop_allowed: true,
        });
        assert!(t2.tier2 && !t2.tier1);
    }

    #[test]
    fn discord_200_element_sidebar_click_and_ardia_mismatch_guard() {
        // 1. Wrong-tab / canvas Ardia window title check (PokeRogue vs Discord)
        assert!(!titles_overlap(
            "Discord | #logs | Dwarves Network",
            "PokéRogue"
        ));
        assert!(titles_overlap(
            "Discord | #logs | Dwarves Network",
            "• Discord | #logs | Dwarves Network"
        ));

        // 2. Spatial tail stripping ("on the sidebar", "channel")
        assert_eq!(
            extract_single_click_target("Click on project talk on the sidebar").as_deref(),
            Some("project talk")
        );
        assert_eq!(
            extract_single_click_target("Click on project-talk").as_deref(),
            Some("project-talk")
        );

        // 3. 200-row cua-driver Discord AX tree where "🎯 • project-talk" is at row 142
        //    (way past the old 44-row cutoff!) with role AXStaticText.
        let mut ax_lines = String::new();
        for i in 1..=200 {
            if i == 142 {
                ax_lines.push_str(&format!("- [{i}] AXStaticText \"🎯 • project-talk\"\n"));
            } else {
                ax_lines.push_str(&format!("- [{i}] AXButton \"Channel {i}\"\n"));
            }
        }
        let goal = "Click on project talk on the sidebar";
        let cands = build_action_criteria(&ax_lines, goal, 640, 400, false);
        let target = extract_single_click_target(goal).unwrap();
        let hit = find_exact_click_candidate(&cands, &target);
        assert!(
            hit.as_ref().is_some_and(|(k, _, _)| k == "click_r142"),
            "expected Tier-0.5 exact click on row 142, got {hit:?}"
        );

        // 4. 200-ref Ardia DOM where treeitem "🎯 • project-talk" is at e184
        //    (past lexicographic BTreeMap 44-cap).
        let mut refs = serde_json::Map::new();
        for i in 1..=200 {
            if i == 184 {
                refs.insert(
                    format!("e{i}"),
                    json!({"role": "treeitem", "name": "🎯 • project-talk"}),
                );
            } else {
                refs.insert(
                    format!("e{i}"),
                    json!({"role": "button", "name": format!("Item {i}")}),
                );
            }
        }
        assert!(has_goal_match_in_ardia_refs(&refs, "Click on project talk"));
        let ardia_cands = build_ardia_candidates(&refs, "Click on project talk", false);
        let ardia_hit = find_exact_click_candidate(&ardia_cands, "project talk");
        assert!(
            ardia_hit.as_ref().is_some_and(|(k, _, _)| k == "click_e184"),
            "expected Tier-0.5 exact click on e184, got {ardia_hit:?}"
        );
    }

    #[test]
    fn world_model_detects_noop_cycles_and_bans_dead_actions() {
        let mut wm = WorldModel::new();
        let s0_a = "Current view 1 · window 10\n- [1] AXButton \"Deploy\"";
        let o0 = wm.observe("Ardia", "App", s0_a);
        assert!(o0.screen_changed);
        assert_eq!(o0.visit_count, 1);

        // Simulate clicking Deploy with zero semantic change (only view number bumped).
        wm.record_pending_action(
            o0.digest,
            vec!["click button \"Deploy\" (@e5)".into()],
            vec![canonical_action_sig("click button \"Deploy\" (@e5)")],
            1,
        );
        let s0_b = "Current view 2 · window 10\n- [1] AXButton \"Deploy\"";
        let o1 = wm.observe("Ardia", "App", s0_b);
        assert_eq!(o0.digest, o1.digest, "volatile view number must not change digest");
        assert!(!o1.screen_changed, "identical state must be flagged as no-op");
        assert_eq!(wm.recent_surprises(4).len(), 1);

        // Verify banned action is physically stripped from candidates even with a new ref id.
        let mut cands = ActionCandidates {
            criteria: json!({"click_e99": "Click button \"Deploy\" (@e99)", "escalate": "Escalate"}),
            payloads: HashMap::from([("click_e99".into(), json!(["click", "@e99"]))]),
            labels: HashMap::from([("click_e99".into(), "click button \"Deploy\" (@e99)".into())]),
        };
        let banned = wm.filter_banned(o1.digest, &mut cands);
        assert_eq!(banned, vec!["click button \"Deploy\"".to_string()]);
        assert!(cands.payloads.is_empty(), "banned dead action must be stripped");

        // Verify A -> B -> A oscillation increments cycle count and bans the returning action.
        let s1 = "Current view 3 · window 10\n- [1] AXButton \"Tab B\"";
        let o2 = wm.observe("Ardia", "App", s1);
        assert!(o2.screen_changed && !o2.revisited);
        wm.record_pending_action(
            o2.digest,
            vec!["click button \"Back\"".into()],
            vec!["click button \"Back\"".into()],
            2,
        );
        let o3 = wm.observe("Ardia", "App", s0_b);
        assert!(o3.revisited, "returning to s0 must be flagged as cycle");
        assert_eq!(wm.cycles_seen, 1);
    }

    #[test]
    fn scales_window_center_and_matches_multi_field_inputs() {
        let win = r#"Windows: {"939":{"bounds":{"height":1050.0,"width":1920.0,"x":0.0,"y":30.0}}}"#;
        let (cx, cy) = parse_window_center(win, 960);
        assert!(cx < 960 && cy < 525, "scaled center ({cx},{cy}) must stay inside 960x525");

        let goal = "Fill Project Name \"Apollo\" and Owner Email \"tom@reflex.dev\" then click Create";
        assert_eq!(
            match_goal_value_for_field(goal, "Project Name").as_deref(),
            Some("Apollo")
        );
        assert_eq!(
            match_goal_value_for_field(goal, "Owner Email").as_deref(),
            Some("tom@reflex.dev")
        );
    }

    #[test]
    fn tier05_exact_click_matches_unique_and_skips_ambiguous_or_compound() {
        assert_eq!(
            extract_single_click_target("click on activity").as_deref(),
            Some("activity")
        );
        assert_eq!(
            extract_single_click_target("Click the Export button").as_deref(),
            Some("Export")
        );
        assert_eq!(
            extract_single_click_target("click Search and type hello"),
            None
        );

        let unique = ActionCandidates {
            criteria: json!({}),
            payloads: HashMap::from([
                ("click_r1".into(), json!({"click": {"row": 1}})),
                ("click_r2".into(), json!({"click": {"row": 2}})),
            ]),
            labels: HashMap::from([
                ("click_r1".into(), "click AXButton \"Activity\" [row 1]".into()),
                ("click_r2".into(), "click AXButton \"Settings\" [row 2]".into()),
            ]),
        };
        let hit = find_exact_click_candidate(&unique, "activity").expect("should match Activity");
        assert_eq!(hit.0, "click_r1");
        assert_eq!(hit.2, "Activity");

        // Ambiguous duplicate exact labels must return None so Tier-1 disambiguates.
        let ambiguous = ActionCandidates {
            criteria: json!({}),
            payloads: HashMap::from([
                ("click_r1".into(), json!({"click": {"row": 1}})),
                ("click_r2".into(), json!({"click": {"row": 2}})),
            ]),
            labels: HashMap::from([
                ("click_r1".into(), "click AXButton \"Delete\" [row 1]".into()),
                ("click_r2".into(), "click AXButton \"Delete\" [row 2]".into()),
            ]),
        };
        assert!(find_exact_click_candidate(&ambiguous, "Delete").is_none());
    }

    #[test]
    fn intent_router_separates_gui_screen_question_and_agent_task() {
        assert_eq!(
            fast_classify_intent("click on activity"),
            Some((VoiceIntent::GuiAction, false))
        );
        assert_eq!(
            fast_classify_intent("what is this error?"),
            Some((VoiceIntent::ScreenQuestion, true))
        );
        assert_eq!(
            fast_classify_intent("summarize this page"),
            Some((VoiceIntent::ScreenQuestion, true))
        );
        assert_eq!(
            fast_classify_intent("write a quick haiku about rust"),
            Some((VoiceIntent::AgentTask, false))
        );
        assert_eq!(
            fast_classify_intent("draft a reply to this email"),
            Some((VoiceIntent::AgentTask, true))
        );
        assert_eq!(
            fast_classify_intent("open Mail and draft a reply to Sarah"),
            Some((VoiceIntent::GuiAction, false))
        );
        assert!(looks_like_conversational_followup("tell me more"));
        assert!(looks_like_conversational_followup("try that?"));
        assert!(!looks_like_conversational_followup("click on activity"));
        assert_eq!(
            fast_classify_intent("what does this mean?"),
            Some((VoiceIntent::ScreenQuestion, true))
        );
        assert_eq!(
            fast_classify_intent("how close are we to finishing?"),
            Some((VoiceIntent::AgentTask, false))
        );
        assert_eq!(
            fast_classify_intent("organize /tmp/skydive-gauntlet by file extension into subfolders"),
            Some((VoiceIntent::AgentTask, false))
        );
        assert!(!has_destructive_hint("Wait, don't delete that folder, move it to archives instead"));
        assert!(has_destructive_hint("delete that folder now"));
        let neg = parse_agenda_steer("Wait, don't delete that folder, move it to archives instead");
        assert!(neg.is_course_correct && !neg.is_destructive);
        assert_eq!(
            extract_goal_input_text("type Alex into Name and click Preview in Ardia").as_deref(),
            Some("Alex")
        );
        let screen = "User request: what does this error mean?\n\
            ⣷ Generating...\n\
            ▸ Thought for 2s, 307 tokens\n\
            Error E-409 means webhook verification failed.\n\
            >\n\
            esc to cancel      Gemini Hydrogen · medium\n";
        let extracted = extract_screen_reply(screen, "", "what does this error mean?");
        assert_eq!(extracted, "Error E-409 means webhook verification failed.");
        assert_eq!(
            fast_classify_intent("send me a summary of this page"),
            Some((VoiceIntent::ScreenQuestion, true))
        );
        assert!(!has_destructive_hint("send me a summary of this page"));
        assert!(has_destructive_hint("click Place Order in Ardia"));
        assert!(resolve_consequential_target(
            &json!(["click", "@e9"]),
            "click button \"Place Order\" (@e9)",
            ""
        )
        .is_some());
        assert_eq!(
            extract_goal_input_text("change Status to In Progress in Ardia").as_deref(),
            Some("In Progress")
        );
        assert_eq!(
            extract_goal_input_text("filter by Auth in Ardia").as_deref(),
            Some("Auth")
        );
        assert_eq!(
            fast_classify_intent("check PR 2954 on LinkMe"),
            Some((VoiceIntent::AgentTask, false))
        );
    }

    #[test]
    fn buadive_settle_consent_and_agenda_invariants() {
        // 1. Clock-ignoring settle filter
        assert!(is_clock_like_text("12:34"));
        assert!(is_clock_like_text("1:05 PM"));
        assert!(is_clock_like_text("04:19 / 12:00"));
        assert!(!is_clock_like_text("AXButton \"Send\""));
        let lines = canonical_state_lines("12:34\n04:19 / 12:00\nAXButton \"Save\"");
        assert_eq!(lines.len(), 1);
        assert!(lines.contains("AXButton \"Save\""));

        // 2. Target-resolved consent catches consequential buttons & message-field Enter
        assert!(resolve_consequential_target(
            &json!({"click": {"row": 3}}),
            "click AXButton \"Send\" [row 3]",
            ""
        )
        .is_some());
        assert!(resolve_consequential_target(
            &json!({"click": {"row": 4}}),
            "click AXButton \"Activity\" [row 4]",
            ""
        )
        .is_none());
        assert!(resolve_consequential_target(
            &json!({"press_key": {"key": "Return"}}),
            "press Return",
            "AXTextArea \"Write a message\" [focused]"
        )
        .is_some());
        assert!(resolve_consequential_target(
            &json!({"url": "javascript:alert(1)"}),
            "open_url",
            ""
        )
        .is_some());

        // 3. DesktopExecutionGate cancel-generation fencing + nav barrier
        let fenced = DesktopExecutionGate::run(&DesktopExecutionGateInput {
            cancel_gen_matches: false,
            already_executed: false,
            stale_dom_after_nav: false,
            window_matches: true,
            privacy_blocked: false,
            consequential_target: false,
            explicit_consent: false,
            is_retry: false,
        });
        assert!(fenced.drop_stale && !fenced.execute && !fenced.ask_human);

        // 4. AgendaSteerPolicy queues safe follow-ups & blocks destructive ones
        let q_safe = parse_agenda_steer("After that, open Maps");
        assert!(q_safe.is_queue_prefix && !q_safe.is_destructive && q_safe.extracted == "open Maps");
        let v_safe = AgendaSteerPolicy::run(&AgendaSteerPolicyInput {
            has_active_task: true,
            is_final: true,
            is_stop: false,
            is_scratch: q_safe.is_scratch,
            is_queue_prefix: q_safe.is_queue_prefix,
            is_course_correct: q_safe.is_course_correct,
            is_destructive: q_safe.is_destructive,
            has_paused_task: false,
        });
        assert!(v_safe.queue_after);

        let q_bad = parse_agenda_steer("After that, delete all my emails");
        assert!(q_bad.is_queue_prefix && q_bad.is_destructive);
        let v_bad = AgendaSteerPolicy::run(&AgendaSteerPolicyInput {
            has_active_task: true,
            is_final: true,
            is_stop: false,
            is_scratch: q_bad.is_scratch,
            is_queue_prefix: q_bad.is_queue_prefix,
            is_course_correct: q_bad.is_course_correct,
            is_destructive: q_bad.is_destructive,
            has_paused_task: false,
        });
        assert!(!v_bad.queue_after && !v_bad.interrupt_and_pause);

        // 5. Rolling working-context formatting + safe CUA action lifting
        let ctx = format_recent_voice_context(&json!({
            "lastApp": "Ardia",
            "lastMachine": "mini",
            "recent": [
                {"tier": "skill_l0", "summary": "list my reflex machines", "output": "mini online\nanh-1 offline"}
            ]
        }))
        .expect("recent context formatted");
        assert!(ctx.contains("skill_l0"));
        assert!(ctx.contains("anh-1 offline"));
        assert!(ctx.contains("machine=mini"));

        assert_eq!(
            lift_safe_cua_action(&json!({"scroll": {"x": 10, "y": 20, "direction": "down", "amount": 5}}))
                .unwrap()["tool"],
            "scroll"
        );
        assert!(lift_safe_cua_action(&json!({"click": {"row": 4}})).is_none());
    }

    #[tokio::test]
    async fn stop_all_clears_queued_and_paused_tasks() {
        let dir = std::env::temp_dir().join(format!("reflex-voice-stop-test-{}", now()));
        let svc = VoiceManager::new(dir.clone());
        {
            let mut rt = svc.runtime.lock().await;
            rt.queued_goals.push_back(QueuedGoal {
                id: "q-1".into(),
                goal: "open Notes".into(),
                queued_at_ms: 1,
            });
            rt.paused_stack.push(PausedTask {
                id: "p-1".into(),
                goal: "fill form".into(),
                created_at_ms: 1,
                steps_done: 1,
            });
            rt.steering_note = Some("use dark theme".into());
        }
        svc.stop_all().await;
        {
            let rt = svc.runtime.lock().await;
            assert!(rt.queued_goals.is_empty(), "stop_all must clear queued_goals");
            assert!(rt.paused_stack.is_empty(), "stop_all must clear paused_stack");
            assert!(rt.steering_note.is_none());
        }
        let _ = std::fs::remove_dir_all(dir);
        assert_eq!(
            parse_lsappinfo_name("\"Ardia\" ASN:0x0-0x310310: (in front)\n    bundleID=[ NULL ]").as_deref(),
            Some("Ardia")
        );
        assert_eq!(
            parse_lsappinfo_name("\"Google Chrome\" ASN:0x0-0x123: (in front)").as_deref(),
            Some("Google Chrome")
        );
        // Confirm-and-Resume spoken reply parser
        assert_eq!(parse_confirmation_reply("yes, go ahead!"), Some(true));
        assert_eq!(parse_confirmation_reply("confirm"), Some(true));
        assert_eq!(parse_confirmation_reply("cancel"), Some(false));
        assert_eq!(parse_confirmation_reply("no"), Some(false));
        assert_eq!(parse_confirmation_reply("open Calculator"), None);

        // Generalized dynamic hotkey extraction
        let h1 = extract_goal_hotkeys("press Cmd+Shift+P to open command palette");
        assert!(h1.iter().any(|(ak, _, _)| ak == "Meta+Shift+p"), "got {h1:?}");
        let h2 = extract_goal_hotkeys("hit tab and press arrow down");
        assert!(h2.iter().any(|(ak, _, _)| ak == "Tab"));
        assert!(h2.iter().any(|(ak, _, _)| ak == "ArrowDown"));

        // Dynamic macOS app discovery includes real installed apps & aliases
        let apps = discover_installed_apps();
        assert!(!apps.is_empty());
        assert_eq!(resolve_installed_app_exact("calc").as_deref(), Some("Calculator"));

        // Spoken ASR hesitation fillers & politeness suffixes normalize cleanly
        assert_eq!(parse_tier0("um stop please"), Some(Tier0Action::Stop));
        assert_eq!(
            parse_tier0("uh open Calculator"),
            Some(Tier0Action::OpenApp("Calculator".into()))
        );
        assert_eq!(strip_wake_prefix("um hey reflex, uh open Notes", "reflex"), (true, "open Notes".into()));

        // Common-noun content phrases must NEVER falsely launch Apple News / Weather / Notes!
        assert!(extract_early_mention("open the latest news on openai skydive").is_none());
        assert!(find_goal_app_mention("open the latest news on openai skydive").is_none());
        assert!(extract_early_mention("open the weather forecast for tomorrow").is_none());
        assert_eq!(
            extract_early_mention("open Calculator and compute").map(|(n, _)| n),
            Some("Calculator".into())
        );
        assert_eq!(
            find_goal_app_mention("click Save Draft in Ardia"),
            Some("Ardia".into())
        );
        assert_eq!(
            find_goal_app_mention("open the News app and refresh"),
            Some("News".into())
        );
    }
}
