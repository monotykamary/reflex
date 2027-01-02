//! Compound turn splitting, micro-clarification for ambiguous parameter/slider
//! tweaks, relative delta tracking, screen-anchored question detection,
//! CLI-over-GUI routing hints, and extended natural Tier-0 reflexes.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ClarificationSlot {
    pub control_name: String,
    pub current_value: Option<f64>,
    pub unit: Option<String>,
    pub question: String,
    pub app: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ControlState {
    pub name: String,
    pub value: f64,
    pub unit: Option<String>,
    pub app: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CompoundSplit {
    pub immediate_clause: String,
    pub immediate_tier: &'static str,
    pub companion_clause: String,
}

const ADJUSTABLE_CONTROLS: &[&str] = &[
    "font size",
    "line height",
    "letter spacing",
    "saturation",
    "exposure",
    "contrast",
    "brightness",
    "scale",
    "volume",
    "gain",
    "opacity",
    "temperature",
    "tint",
    "highlights",
    "shadows",
    "whites",
    "blacks",
    "clarity",
    "vibrance",
    "sharpness",
    "blur",
    "radius",
    "zoom",
    "speed",
    "pitch",
    "tempo",
    "spacing",
    "width",
    "height",
    "rotation",
    "angle",
    "feather",
    "threshold",
    "gamma",
    "hue",
    "lightness",
    "bass",
    "treble",
    "balance",
];

const TWEAK_VERBS: &[&str] = &[
    "play with",
    "adjust",
    "tweak",
    "change",
    "modify",
    "dial in",
    "mess with",
    "tune",
    "fiddle with",
    "touch up",
    "alter",
    "work on",
];

fn normalize_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = true;
    for ch in s.chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() || matches!(c, '\'' | '.' | '-' | '+' | '%') {
            out.push(c);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn title_case(s: &str) -> String {
    s.split_whitespace()
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn format_number(val: f64) -> String {
    let rounded = (val * 10_000.0).round() / 10_000.0;
    let normalized = if rounded == 0.0 { 0.0 } else { rounded };
    if (normalized - normalized.round()).abs() < 1e-6 {
        format!("{}", normalized.round() as i64)
    } else {
        let s = format!("{normalized:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

fn unit_suffix(unit: Option<&str>) -> String {
    match unit {
        Some(u) if !u.is_empty() => {
            if u == "%" || u == "°" || u == "x" {
                u.to_string()
            } else {
                format!(" {u}")
            }
        }
        _ => String::new(),
    }
}

fn parse_word_number(tok: &str) -> Option<f64> {
    let clean = tok
        .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '+')
        .to_ascii_lowercase();
    if let Ok(v) = clean.parse::<f64>() {
        return Some(v);
    }
    match clean.as_str() {
        "zero" => Some(0.0),
        "half" => Some(0.5),
        "one" => Some(1.0),
        "two" => Some(2.0),
        "three" => Some(3.0),
        "four" => Some(4.0),
        "five" => Some(5.0),
        "six" => Some(6.0),
        "seven" => Some(7.0),
        "eight" => Some(8.0),
        "nine" => Some(9.0),
        "ten" => Some(10.0),
        "twelve" => Some(12.0),
        "fifteen" => Some(15.0),
        "twenty" => Some(20.0),
        "twenty-five" => Some(25.0),
        "thirty" => Some(30.0),
        "forty" => Some(40.0),
        "fifty" => Some(50.0),
        "hundred" => Some(100.0),
        _ => None,
    }
}

fn extract_first_number_and_unit(s: &str) -> Option<(f64, Option<String>)> {
    let tokens: Vec<&str> = s.split_whitespace().collect();
    for i in 0..tokens.len() {
        let raw_tok = tokens[i].trim_matches(|c: char| matches!(c, ',' | '.' | '!' | '?' | ';' | ':'));
        if raw_tok.is_empty() {
            continue;
        }
        // Check for negative/minus word prefix ("minus 0.5", "negative 2").
        if matches!(raw_tok.to_ascii_lowercase().as_str(), "minus" | "negative") {
            if let Some(next_raw) = tokens.get(i + 1) {
                if let Some((num, unit)) = parse_numeric_token(next_raw) {
                    return Some((-num.abs(), unit));
                }
            }
        }
        if let Some((num, mut unit)) = parse_numeric_token(raw_tok) {
            if unit.is_none() {
                if let Some(next) = tokens.get(i + 1) {
                    let n_clean =
                        next.trim_matches(|c: char| matches!(c, ',' | '.' | '!' | '?' | ';' | ':'));
                    if is_known_unit(n_clean) {
                        unit = Some(n_clean.to_string());
                    }
                }
            }
            return Some((num, unit));
        }
    }
    None
}

fn is_known_unit(s: &str) -> bool {
    matches!(
        s.to_ascii_lowercase().as_str(),
        "%" | "px" | "pt" | "em" | "rem" | "db" | "ev" | "deg" | "°" | "ms" | "s" | "hz" | "x"
    )
}

fn parse_numeric_token(tok: &str) -> Option<(f64, Option<String>)> {
    let trimmed = tok.trim_matches(|c: char| matches!(c, ',' | ';' | ':' | '!' | '?' | '(' | ')'));
    if trimmed.is_empty() {
        return None;
    }
    // Separate trailing unit like "114.4%", "120px", "2x", "-3dB".
    let mut split_at = trimmed.len();
    for (idx, ch) in trimmed.char_indices() {
        let valid_num = ch.is_ascii_digit()
            || ch == '.'
            || (idx == 0 && (ch == '-' || ch == '+'));
        if !valid_num {
            split_at = idx;
            break;
        }
    }
    if split_at == 0 {
        return parse_word_number(trimmed).map(|v| (v, None));
    }
    let num_part = &trimmed[..split_at];
    let unit_part = &trimmed[split_at..];
    let val = num_part.parse::<f64>().ok()?;
    let unit = if unit_part.is_empty() {
        None
    } else if is_known_unit(unit_part) {
        Some(unit_part.to_string())
    } else {
        return None;
    };
    Some((val, unit))
}

fn classify_immediate_clause_tier(clause: &str) -> Option<&'static str> {
    let trimmed = clause.trim();
    if trimmed.is_empty() {
        return None;
    }
    if parse_extended_tier0_action(trimmed).is_some() {
        return Some("tier0");
    }
    let low = normalize_lower(trimmed);
    let words: Vec<&str> = low.split_whitespace().collect();
    if words.is_empty() {
        return None;
    }

    // Standard single-target Tier-0 actions ("scroll down", "open Mail", "switch to Safari").
    if matches!(
        low.as_str(),
        "scroll down"
            | "scroll up"
            | "page down"
            | "page up"
            | "undo"
            | "undo that"
            | "copy"
            | "copy that"
            | "paste"
            | "paste that"
            | "refresh"
            | "reload"
            | "go back"
    ) {
        return Some("tier0");
    }
    if words.len() <= 4
        && matches!(words[0], "open" | "launch" | "focus")
        && !low.contains(" and ")
    {
        return Some("tier0");
    }
    if words.len() <= 5 && low.starts_with("switch to ") {
        return Some("tier0");
    }

    // Concrete GUI / Tier-1 desktop actions ("move the crit to tomorrow", "click ...", "reschedule ...").
    let tier1_verbs = [
        "move ",
        "reschedule ",
        "click ",
        "tap ",
        "select ",
        "toggle ",
        "close ",
        "hide ",
        "minimize ",
        "maximize ",
        "resize ",
        "drag ",
        "set ",
        "adjust ",
        "mute ",
        "unmute ",
        "navigate ",
        "switch ",
        "open ",
        "go to ",
        "pull up ",
        "bring up ",
        "scroll ",
    ];
    if tier1_verbs.iter().any(|v| low.starts_with(v)) {
        return Some("tier1");
    }
    None
}

fn is_companion_reasoning_clause(clause: &str) -> bool {
    let low = normalize_lower(clause);
    if low.is_empty() {
        return false;
    }
    // Pure arithmetic or single GUI actions belong together in Tier-1, NOT split to Companion.
    let non_companion_prefixes = [
        "compute ",
        "calculate ",
        "click ",
        "tap ",
        "press ",
        "scroll ",
        "zoom ",
        "close ",
        "go to ",
        "open ",
        "type ",
    ];
    if non_companion_prefixes.iter().any(|p| low.starts_with(p)) {
        return false;
    }

    let companion_cues = [
        "draft ",
        "write ",
        "compose ",
        "reply ",
        "summarize",
        "summary",
        "explain ",
        "prioritize",
        "research ",
        "plan ",
        "brainstorm",
        "outline ",
        "analyze ",
        "compare ",
        "recipe",
        "potluck",
        "brownies",
        "i need ",
        "find me ",
        "look up ",
        "recommend ",
        "suggest ",
        "what should i",
        "what do i",
        "help me ",
        "tell me ",
        "figure out",
        "prepare ",
        "put together ",
        "make a list",
        "review ",
        "audit ",
    ];
    companion_cues.iter().any(|c| low.contains(c))
}

/// 1. Split spoken compound turns joining an immediate GUI/Tier-0/Tier-1 clause
/// with a deeper Companion reasoning/drafting/research clause.
pub(super) fn try_split_compound_turn(text: &str) -> Option<CompoundSplit> {
    let trimmed = text.trim();
    if trimmed.len() < 12 {
        return None;
    }
    let low = trimmed.to_ascii_lowercase();

    for sep in [" and then ", " while you ", " and also ", " then ", " and "] {
        if let Some(idx) = low.find(sep) {
            let left = trimmed[..idx]
                .trim()
                .trim_end_matches(|c: char| matches!(c, ',' | ';'));
            let right = trimmed[idx + sep.len()..]
                .trim()
                .trim_start_matches(|c: char| matches!(c, ',' | ';'));
            if left.is_empty() || right.is_empty() {
                continue;
            }
            if let Some(tier) = classify_immediate_clause_tier(left) {
                if is_companion_reasoning_clause(right) {
                    return Some(CompoundSplit {
                        immediate_clause: left.to_string(),
                        immediate_tier: tier,
                        companion_clause: right.to_string(),
                    });
                }
            }
        }
    }
    None
}

fn find_control_value_on_screen(control: &str, screen_text: &str) -> Option<(f64, Option<String>)> {
    let screen_low = screen_text.to_ascii_lowercase();
    let ctrl_low = control.to_ascii_lowercase();
    let mut search_from = 0usize;

    while let Some(rel) = screen_low[search_from..].find(&ctrl_low) {
        let start = search_from + rel + ctrl_low.len();
        let tail = &screen_text[start..];
        let line_end = tail.find('\n').unwrap_or(tail.len());
        let window: String = tail[..line_end].chars().take(28).collect();
        let cleaned_window = window
            .trim_start_matches(|c: char| matches!(c, ':' | '=' | ' ' | '\t' | '|' | '•' | '·'));
        if let Some(found) = extract_first_number_and_unit(cleaned_window) {
            return Some(found);
        }
        search_from = start;
    }
    None
}

/// 2. Detect open-ended parameter/slider tweaks without an explicit target number
/// (e.g. "I want to play with the saturation"), reading current value from screen if visible.
pub(super) fn detect_ambiguous_control_tweak(
    text: &str,
    screen_text: Option<&str>,
    app: &str,
    now_ms: u64,
) -> Option<ClarificationSlot> {
    let low = normalize_lower(text);
    if !TWEAK_VERBS.iter().any(|v| low.contains(v)) {
        return None;
    }
    // If the utterance already contains a target number, it is NOT ambiguous.
    if extract_first_number_and_unit(&low).is_some() {
        return None;
    }

    let matched_control = ADJUSTABLE_CONTROLS.iter().copied().find(|ctrl| {
        let padded = format!(" {low} ");
        padded.contains(&format!(" {ctrl} "))
    })?;

    let control_name = title_case(matched_control);
    let (current_value, unit) = screen_text
        .and_then(|st| find_control_value_on_screen(matched_control, st))
        .map(|(v, u)| (Some(v), u))
        .unwrap_or((None, None));

    let question = match current_value {
        Some(v) => format!(
            "{control_name} is {}{}. What value?",
            format_number(v),
            unit_suffix(unit.as_deref())
        ),
        None => format!("What value would you like for {control_name}?"),
    };

    Some(ClarificationSlot {
        control_name,
        current_value,
        unit,
        question,
        app: app.to_string(),
        created_at_ms: now_ms,
    })
}

/// 3. Resolve a spoken numeric reply to an open `ClarificationSlot` into a concrete
/// Tier-1 goal and updated `ControlState`.
pub(super) fn resolve_clarification_slot(
    text: &str,
    slot: &ClarificationSlot,
) -> Option<(String, ControlState)> {
    // Support explicit relative reply when current_value is known (e.g. "10 more" / "5 less"),
    // while keeping bare signed values like "-0.5" or "make it -0.5" as absolute targets!
    if let Some(cur) = slot.current_value {
        let low = normalize_lower(text);
        let explicit_relative = [
            "more", "less", "fewer", "up", "down", "higher", "lower", "add", "increase",
            "decrease", "raise", "bump", "another",
        ]
        .iter()
        .any(|kw| format!(" {low} ").contains(&format!(" {kw} ")));
        if explicit_relative {
            let temp_state = ControlState {
                name: slot.control_name.clone(),
                value: cur,
                unit: slot.unit.clone(),
                app: slot.app.clone(),
                updated_at_ms: slot.created_at_ms,
            };
            if let Some((goal, mut state)) =
                resolve_relative_delta(text, &temp_state, slot.created_at_ms)
            {
                state.updated_at_ms = slot.created_at_ms;
                return Some((goal, state));
            }
        }
    }

    let (val, reply_unit) = extract_first_number_and_unit(text)?;
    let unit = reply_unit.or_else(|| slot.unit.clone());
    let goal = format!(
        "Set {} to {}{}",
        slot.control_name,
        format_number(val),
        unit_suffix(unit.as_deref())
    );
    let state = ControlState {
        name: slot.control_name.clone(),
        value: val,
        unit,
        app: slot.app.clone(),
        updated_at_ms: slot.created_at_ms,
    };
    Some((goal, state))
}

/// 4. Resolve relative delta follow-ups ("Do 10 more", "5 less", "down 10",
/// "bump it up 20", "decrease by 5") against the last modified `ControlState`.
pub(super) fn resolve_relative_delta(
    text: &str,
    last: &ControlState,
    now_ms: u64,
) -> Option<(String, ControlState)> {
    let low = normalize_lower(text);
    if low.is_empty() {
        return None;
    }

    // Relative control deltas ("do 10 more", "5 less", "bump it up 20") are short,
    // focused follow-ups — never match full unrelated tasks like "clean up 50 screenshots"
    // or "work through 25 rows and update the CRM".
    let tokens: Vec<&str> = low
        .split(|c: char| !c.is_alphanumeric() && c != '+' && c != '-' && c != '.')
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() || tokens.len() > 8 {
        return None;
    }
    const UNRELATED_TASK_WORDS: &[&str] = &[
        "clean", "organize", "organise", "open", "work", "update", "create", "send", "draft",
        "find", "check", "delete", "print", "email", "folder", "folders", "file", "files",
        "screenshot", "screenshots", "sheet", "sheets", "rows", "crm", "desktop", "tab", "tabs",
        "website", "mail", "flight", "shortcut", "slide", "chart",
    ];
    if tokens.iter().any(|t| UNRELATED_TASK_WORDS.contains(t)) {
        return None;
    }

    let negative_cues = [
        "less",
        "fewer",
        "down",
        "decrease",
        "lower",
        "subtract",
        "minus",
        "drop",
        "reduce",
        "back",
    ];
    let positive_cues = [
        "more",
        "add",
        "plus",
        "up",
        "bump",
        "increase",
        "raise",
        "higher",
        "another",
    ];

    let padded = format!(" {low} ");
    let is_neg = negative_cues.iter().any(|c| tokens.contains(c))
        || padded.contains(" take off ");
    let is_pos = positive_cues.iter().any(|c| tokens.contains(c));

    // Also allow bare signed delta like "+10" or "-5" when it's a short utterance.
    let bare_signed = (low.starts_with('+') || low.starts_with('-')) && low.split_whitespace().count() <= 2;

    if !is_neg && !is_pos && !bare_signed {
        return None;
    }

    let (raw_num, _) = extract_first_number_and_unit(&low)?;
    let magnitude = raw_num.abs();
    let delta = if bare_signed {
        raw_num
    } else if is_neg {
        -magnitude
    } else {
        magnitude
    };

    let new_value = ((last.value + delta) * 10_000.0).round() / 10_000.0;
    let goal = format!(
        "Set {} to {}{}",
        last.name,
        format_number(new_value),
        unit_suffix(last.unit.as_deref())
    );
    let state = ControlState {
        name: last.name.clone(),
        value: new_value,
        unit: last.unit.clone(),
        app: last.app.clone(),
        updated_at_ms: now_ms,
    };
    Some((goal, state))
}

/// 5. Recognize questions grounded in the user's current screen or live workspace
/// so `attachScreen: true` is always set when routing to Companion.
pub(super) fn is_screen_anchored_question(text: &str) -> bool {
    let low = normalize_lower(text);
    if low.is_empty() {
        return false;
    }

    let screen_cues = [
        "on my screen",
        "on screen",
        "on the screen",
        "looking at",
        "in front of me",
        "what should i prioritize",
        "what do i prioritize",
        "what should i focus on",
        "what's my next meeting",
        "whats my next meeting",
        "when is my next meeting",
        "what time is my next meeting",
        "what's on my calendar",
        "whats on my calendar",
        "what's in my inbox",
        "whats in my inbox",
        "this error",
        "that error",
        "this page",
        "this tab",
        "that tab",
        "this window",
        "this screen",
        "this email",
        "this thread",
        "this message",
        "this chart",
        "this image",
        "this code",
        "this diff",
        "this pr",
        "which one is cheaper",
        "which one is better",
        "which one should i",
        "which of these",
        "compare these",
        "summarize this",
        "summarize what",
        "explain this",
        "what does this",
        "what is this",
        "read this",
        "flight cancellation",
        "go through",
        "did my ",
        "right here",
        "highlighted",
        "selected",
    ];
    screen_cues.iter().any(|c| low.contains(c))
}

/// 6. Detect bulk file, desktop, data, or macOS automation chores where Companion
/// CLI/script execution is dramatically faster and cleaner than repetitive GUI clicks.
pub(super) fn prefer_cli_over_gui(goal: &str) -> Option<&'static str> {
    let low = normalize_lower(goal);
    if low.is_empty() {
        return None;
    }

    if (low.contains("clean up") || low.contains("cleanup") || low.contains("organize") || low.contains("tidy") || low.contains("sort"))
        && (low.contains("desktop") || low.contains("downloads") || low.contains("folder") || low.contains("files"))
    {
        return Some("bulk_file_organization");
    }

    if low.contains("macos shortcut")
        || low.contains("apple shortcut")
        || low.contains("convert to a shortcut")
        || low.contains("shell script")
        || low.contains("automator")
        || low.contains("cron job")
    {
        return Some("system_automation_script");
    }

    if (low.contains("rename all")
        || low.contains("batch rename")
        || low.contains("convert all")
        || low.contains("resize all")
        || low.contains("compress all"))
        && (low.contains("screenshot")
            || low.contains("file")
            || low.contains("photo")
            || low.contains("image")
            || low.contains("pdf")
            || low.contains("doc"))
    {
        return Some("bulk_file_transform");
    }

    if low.contains("batch update")
        || low.contains("update all rows")
        || low.contains("merge csv")
        || low.contains("parse csv")
    {
        return Some("batch_data_processing");
    }

    // Generic bulk-count heuristic: bulk verb + count >= 10 + item noun.
    let bulk_verb = [
        "organize", "rename", "move", "delete", "convert", "resize", "update", "process", "sort",
        "tag", "export", "compress",
    ]
    .iter()
    .any(|v| low.contains(v));
    let bulk_noun = [
        "files",
        "folders",
        "rows",
        "records",
        "screenshots",
        "photos",
        "images",
        "pdfs",
        "documents",
        "items",
    ]
    .iter()
    .any(|n| low.contains(n));

    if bulk_verb && bulk_noun {
        if let Some((count, _)) = extract_first_number_and_unit(&low) {
            if count >= 10.0 {
                return Some("bulk_cli_operation");
            }
        }
    }

    None
}

/// 7. Parse natural spoken Tier-0 reflexes missed by strict parsers.
pub(super) fn parse_extended_tier0_action(cleaned: &str) -> Option<(&'static str, Value)> {
    let mut low = normalize_lower(cleaned);
    for prefix in ["please ", "can you ", "could you ", "just "] {
        if let Some(rest) = low.strip_prefix(prefix) {
            low = rest.trim().to_string();
        }
    }
    if let Some(rest) = low.strip_suffix(" please") {
        low = rest.trim().to_string();
    }

    match low.as_str() {
        "keep scrolling"
        | "scroll a bit more"
        | "scroll more"
        | "scroll down more"
        | "scroll down a bit"
        | "scroll further"
        | "keep going down"
        | "scroll down some more" => {
            Some(("scroll", json!({ "direction": "down", "amount": 5 })))
        }
        "scroll back up"
        | "scroll up more"
        | "scroll up a bit"
        | "keep scrolling up"
        | "scroll back up a bit" => {
            Some(("scroll", json!({ "direction": "up", "amount": 5 })))
        }
        "go back" | "back a page" | "previous page" | "go back a page" | "navigate back" => {
            Some(("hotkey", json!(["cmd", "["])))
        }
        "go forward" | "forward a page" | "next page" | "navigate forward" => {
            Some(("hotkey", json!(["cmd", "]"])))
        }
        "close tab" | "close this tab" | "close the tab" | "close current tab" => {
            Some(("hotkey", json!(["cmd", "w"])))
        }
        "new tab" | "open new tab" | "open a new tab" => Some(("hotkey", json!(["cmd", "t"]))),
        "reopen tab" | "reopen closed tab" | "undo close tab" => {
            Some(("hotkey", json!(["cmd", "shift", "t"])))
        }
        "next tab" | "switch to next tab" | "tab right" => {
            Some(("hotkey", json!(["ctrl", "tab"])))
        }
        "previous tab" | "prev tab" | "switch to previous tab" | "tab left" => {
            Some(("hotkey", json!(["ctrl", "shift", "tab"])))
        }
        "zoom in" | "zoom in a bit" | "zoom in more" | "make it bigger" => {
            Some(("hotkey", json!(["cmd", "="])))
        }
        "zoom out" | "zoom out a bit" | "zoom out more" | "make it smaller" => {
            Some(("hotkey", json!(["cmd", "-"])))
        }
        "reset zoom" | "actual size" => Some(("hotkey", json!(["cmd", "0"]))),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_compound_gui_and_companion_turns() {
        let s1 = try_split_compound_turn(
            "Scroll down and then draft a reply to Kate's email about the brownies",
        )
        .expect("should split");
        assert_eq!(s1.immediate_clause, "Scroll down");
        assert_eq!(s1.immediate_tier, "tier0");
        assert_eq!(
            s1.companion_clause,
            "draft a reply to Kate's email about the brownies"
        );

        let s2 = try_split_compound_turn(
            "Move the crit to tomorrow and then for today's potluck I need Aunt B's brownies",
        )
        .expect("should split");
        assert_eq!(s2.immediate_clause, "Move the crit to tomorrow");
        assert_eq!(s2.immediate_tier, "tier1");
        assert_eq!(
            s2.companion_clause,
            "for today's potluck I need Aunt B's brownies"
        );

        let s3 = try_split_compound_turn("Open Mail and summarize what I should prioritize")
            .expect("should split");
        assert_eq!(s3.immediate_clause, "Open Mail");
        assert_eq!(s3.immediate_tier, "tier0");
        assert_eq!(s3.companion_clause, "summarize what I should prioritize");

        // Simple non-companion commands must stay intact.
        assert!(try_split_compound_turn("open Calculator and compute 42 * 19").is_none());
        assert!(try_split_compound_turn("scroll down and click submit").is_none());
    }

    #[test]
    fn ambiguous_control_tweak_and_clarification_resolution() {
        let screen = "Color Adjustments\nExposure 0.15\nSaturation 114.4\nContrast 100";
        let slot = detect_ambiguous_control_tweak(
            "I want to play with the saturation",
            Some(screen),
            "Photos",
            1000,
        )
        .expect("should detect ambiguous saturation tweak");
        assert_eq!(slot.control_name, "Saturation");
        assert_eq!(slot.current_value, Some(114.4));
        assert_eq!(slot.question, "Saturation is 114.4. What value?");

        // Missing from screen falls back cleanly.
        let slot_no_screen = detect_ambiguous_control_tweak(
            "Let's adjust the exposure",
            None,
            "Lightroom",
            2000,
        )
        .expect("should detect exposure");
        assert_eq!(
            slot_no_screen.question,
            "What value would you like for Exposure?"
        );

        // Explicit value is NOT ambiguous.
        assert!(detect_ambiguous_control_tweak(
            "Set saturation to 130",
            Some(screen),
            "Photos",
            1000
        )
        .is_none());

        // Resolve clarification replies.
        let (goal, state) =
            resolve_clarification_slot("Let's put it at 130", &slot).expect("resolve 130");
        assert_eq!(goal, "Set Saturation to 130");
        assert_eq!(state.value, 130.0);
        assert_eq!(state.name, "Saturation");

        let (goal_neg, state_neg) =
            resolve_clarification_slot("make it -0.5", &slot_no_screen).expect("resolve -0.5");
        assert_eq!(goal_neg, "Set Exposure to -0.5");
        assert_eq!(state_neg.value, -0.5);
    }

    #[test]
    fn relative_delta_updates_last_control_state() {
        let last = ControlState {
            name: "Scale".into(),
            value: 115.0,
            unit: None,
            app: "Final Cut Pro".into(),
            updated_at_ms: 1000,
        };

        let (g1, s1) = resolve_relative_delta("Do 10 more", &last, 2000).expect("10 more");
        assert_eq!(g1, "Set Scale to 125");
        assert_eq!(s1.value, 125.0);

        let (g2, s2) = resolve_relative_delta("5 less", &s1, 3000).expect("5 less");
        assert_eq!(g2, "Set Scale to 120");
        assert_eq!(s2.value, 120.0);

        let (g3, s3) = resolve_relative_delta("bump it up 20", &s2, 4000).expect("bump up 20");
        assert_eq!(g3, "Set Scale to 140");
        assert_eq!(s3.value, 140.0);

        let (g4, s4) = resolve_relative_delta("decrease by 5", &s3, 5000).expect("decrease 5");
        assert_eq!(g4, "Set Scale to 135");
        assert_eq!(s4.value, 135.0);

        let (g5, s5) = resolve_relative_delta("down 10", &s4, 6000).expect("down 10");
        assert_eq!(g5, "Set Scale to 125");
        assert_eq!(s5.value, 125.0);
    }

    #[test]
    fn screen_anchored_questions_recognized() {
        for q in [
            "What should I prioritize right now?",
            "What's on my screen?",
            "What does this error mean?",
            "Which one is cheaper?",
            "Summarize what I'm looking at",
            "Did my flight cancellation go through?",
            "What's my next meeting?",
        ] {
            assert!(is_screen_anchored_question(q), "missed screen question: {q}");
        }
        assert!(!is_screen_anchored_question("What is the capital of France?"));
    }

    #[test]
    fn prefer_cli_over_gui_catches_bulk_chores() {
        for goal in [
            "Clean up my desktop",
            "Organize 50 files in Downloads",
            "Rename all screenshots by date",
            "Convert to a macOS shortcut",
            "Batch update 25 rows in the CSV",
        ] {
            assert!(prefer_cli_over_gui(goal).is_some(), "missed CLI chore: {goal}");
        }
        assert!(prefer_cli_over_gui("Open Calculator").is_none());
        assert!(prefer_cli_over_gui("Move the crit to tomorrow").is_none());
    }

    #[test]
    fn extended_tier0_reflexes_parse_cleanly() {
        assert_eq!(
            parse_extended_tier0_action("Keep scrolling"),
            Some(("scroll", json!({ "direction": "down", "amount": 5 })))
        );
        assert_eq!(
            parse_extended_tier0_action("scroll a bit more"),
            Some(("scroll", json!({ "direction": "down", "amount": 5 })))
        );
        assert_eq!(
            parse_extended_tier0_action("scroll back up"),
            Some(("scroll", json!({ "direction": "up", "amount": 5 })))
        );
        assert_eq!(
            parse_extended_tier0_action("go back"),
            Some(("hotkey", json!(["cmd", "["])))
        );
        assert_eq!(
            parse_extended_tier0_action("back a page"),
            Some(("hotkey", json!(["cmd", "["])))
        );
        assert_eq!(
            parse_extended_tier0_action("close tab"),
            Some(("hotkey", json!(["cmd", "w"])))
        );
        assert_eq!(
            parse_extended_tier0_action("next tab"),
            Some(("hotkey", json!(["ctrl", "tab"])))
        );
        assert_eq!(
            parse_extended_tier0_action("previous tab"),
            Some(("hotkey", json!(["ctrl", "shift", "tab"])))
        );
        assert_eq!(
            parse_extended_tier0_action("zoom in"),
            Some(("hotkey", json!(["cmd", "="])))
        );
        assert_eq!(
            parse_extended_tier0_action("zoom out"),
            Some(("hotkey", json!(["cmd", "-"])))
        );
    }
}
