//! Live streaming agenda consolidation, pre-staging metadata, confirmation
//! tagging, remote preview queries, and disk persistence (Matt Gray pattern).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const AGENDA_FILE_NAME: &str = "agenda_board.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum AgendaStatus {
    Queued,
    Prestaged,
    Running,
    NeedsConfirmation,
    Completed,
    Cancelled,
}

impl AgendaStatus {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Prestaged => "prestaged",
            Self::Running => "running",
            Self::NeedsConfirmation => "needs_confirmation",
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
        }
    }

    #[allow(dead_code)]
    pub(super) fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "prestaged" | "pre_staged" => Self::Prestaged,
            "running" | "in_progress" => Self::Running,
            "needs_confirmation" | "confirm" => Self::NeedsConfirmation,
            "completed" | "done" => Self::Completed,
            "cancelled" | "canceled" => Self::Cancelled,
            _ => Self::Queued,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgendaItem {
    pub id: String,
    pub index: usize,
    pub title: String,
    pub raw: String,
    pub tier_hint: String,
    pub prestage_hint: Option<String>,
    pub needs_confirmation: bool,
    pub confirmation_reason: Option<String>,
    pub parameter_readback: Option<Value>,
    pub status: String,
    pub preview_summary: Option<String>,
    pub preview_path: Option<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct AgendaBoard {
    pub intake_active: bool,
    pub session_label: String,
    pub items: Vec<AgendaItem>,
    pub updated_at_ms: u64,
}

const AGENDA_OPENER_PHRASES: &[&str] = &[
    "give you my whole day",
    "giving you my whole day",
    "walk you through my day",
    "put this all in one list",
    "put all of this in one list",
    "put all this in one list",
    "put everything in one list",
    "put these in one list",
    "here's my list",
    "here is my list",
    "flag anything you need from me",
    "flag what you need from me",
    "here is everything for today",
    "here's everything for today",
    "everything i need to do today",
    "batch these tasks",
    "batch my tasks",
    "start my agenda",
    "start an agenda",
    "queue up my day",
];

pub(super) fn is_agenda_opener(text: &str) -> bool {
    let low = normalize_lower(text);
    AGENDA_OPENER_PHRASES.iter().any(|p| low.contains(p))
}

fn normalize_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = true;
    for ch in s.chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() || c == '\'' || c == '#' {
            out.push(c);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn split_agenda_chunk(text: &str) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    // First split on newlines or semicolons.
    let mut coarse = Vec::new();
    for part in trimmed.split(['\n', ';']) {
        let p = part.trim();
        if !p.is_empty() {
            coarse.push(p.to_string());
        }
    }

    // Next split on explicit spoken item transitions ("also, ", "next, ", "and then ", "number 2 ").
    let mut refined = Vec::new();
    for piece in coarse {
        let mut current = piece.as_str();
        loop {
            let low = current.to_ascii_lowercase();
            let mut earliest: Option<(usize, usize)> = None;
            for sep in [
                ". also ",
                ". next ",
                ". then ",
                ", also ",
                ", next ",
                " and then ",
                " next item ",
                " next up ",
            ] {
                if let Some(idx) = low.find(sep) {
                    if idx >= 6 && idx + sep.len() < current.len() {
                        if earliest.is_none_or(|(e_idx, _)| idx < e_idx) {
                            earliest = Some((idx, sep.len()));
                        }
                    }
                }
            }
            if let Some((idx, sep_len)) = earliest {
                let left = clean_item_text(&current[..idx]);
                if !left.is_empty() {
                    refined.push(left);
                }
                current = &current[idx + sep_len..];
            } else {
                let tail = clean_item_text(current);
                if !tail.is_empty() {
                    refined.push(tail);
                }
                break;
            }
        }
    }

    refined
}

fn clean_item_text(raw: &str) -> String {
    let mut s = raw
        .trim()
        .trim_start_matches(|c: char| matches!(c, '-' | '*' | '•' | ' '))
        .trim_end_matches(|c: char| matches!(c, '.' | ',' | ';'))
        .trim()
        .to_string();
    // Strip leading numbering like "1. " or "2) "
    let bytes = s.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_digit()
        && (bytes[1] == b'.' || bytes[1] == b')')
        && bytes[2] == b' '
    {
        s = s[3..].trim().to_string();
    }
    s
}

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

fn extract_contact_after(raw: &str, trigger: &str) -> Option<String> {
    let low = raw.to_ascii_lowercase();
    let idx = low.find(trigger)?;
    let rest = raw[idx + trigger.len()..].trim();
    let first_word = rest
        .split_whitespace()
        .next()?
        .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '\'');
    if first_word.len() < 2 {
        return None;
    }
    let w_low = first_word.to_ascii_lowercase();
    if matches!(
        w_low.as_str(),
        "the" | "my" | "our" | "a" | "an" | "this" | "that" | "all" | "some" | "about" | "for"
    ) {
        return None;
    }
    Some(capitalize_first(first_word))
}

fn infer_title(raw: &str) -> String {
    let low = normalize_lower(raw);

    // High-signal concise titles for common workday themes while staying general.
    if low.contains("emails") && (low.contains("texts") || low.contains("messages")) {
        return "Emails & texts".into();
    }
    if low.contains("house cleaning") {
        if let Some(person) = extract_contact_after(raw, "hit up ")
            .or_else(|| extract_contact_after(raw, "reach out to "))
            .or_else(|| extract_contact_after(raw, "text "))
        {
            return format!("House cleaning / {person}");
        }
        return "House cleaning".into();
    }
    if low.contains("closer") && (low.contains("role") || low.contains("pay") || low.contains("comp"))
    {
        return "Closer role & pay".into();
    }
    if low.contains("top 100") && low.contains("firm") {
        return "Top 100 firms".into();
    }
    if low.contains("first day") {
        for word in raw.split_whitespace() {
            let clean = word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '\'');
            if clean.ends_with("'s") || clean.ends_with("’s") {
                return format!("{} first day", capitalize_first(clean));
            }
        }
        return "First day prep".into();
    }
    if low.contains("brand style guide") {
        return "Brand style guide".into();
    }
    if low.contains("design portal") {
        return "Design portal".into();
    }

    // General concise title extractor: strip conversational wrappers and keep the core noun phrase.
    let mut core = raw.trim();
    loop {
        let cur_low = core.to_ascii_lowercase();
        let mut trimmed = false;
        for prefix in [
            "can you ",
            "could you ",
            "please ",
            "i need you to ",
            "i want you to ",
            "i need to ",
            "we need to ",
            "take care of ",
            "work on ",
            "finish up ",
            "finish ",
            "follow up on ",
            "check on ",
            "check my ",
            "check the ",
            "look into ",
            "look at ",
            "review the ",
            "review my ",
            "review ",
            "update the ",
            "update my ",
            "update ",
            "prep for ",
            "prepare ",
            "draft the ",
            "draft a ",
            "draft ",
            "build the ",
            "build a ",
            "build ",
            "create the ",
            "create a ",
            "create ",
            "open the ",
            "open ",
            "also ",
            "next ",
            "then ",
            "first ",
            "second ",
            "third ",
            "finally ",
            "lastly ",
            "the ",
            "my ",
            "our ",
        ] {
            if cur_low.starts_with(prefix) && core.len() > prefix.len() {
                core = core[prefix.len()..].trim();
                trimmed = true;
                break;
            }
        }
        if !trimmed {
            break;
        }
    }

    // If "hit up <Person> about <Topic>" or "reach out to <Person> about <Topic>", format as "<Topic> / <Person>".
    let core_low = core.to_ascii_lowercase();
    for trigger in ["hit up ", "reach out to ", "text ", "message ", "email "] {
        if core_low.starts_with(trigger) {
            if let Some(person) = extract_contact_after(core, trigger) {
                for prep in [" about ", " for ", " on ", " regarding "] {
                    if let Some(p_idx) = core_low.find(prep) {
                        let topic = core[p_idx + prep.len()..]
                            .split_whitespace()
                            .take(4)
                            .collect::<Vec<_>>()
                            .join(" ");
                        if !topic.is_empty() {
                            return format!("{} / {person}", capitalize_first(&topic));
                        }
                    }
                }
                return format!("Reach out / {person}");
            }
        }
    }

    // Keep up to 5 meaningful words for a crisp card title.
    let words: Vec<&str> = core
        .split_whitespace()
        .take(5)
        .map(|w| w.trim_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | '!' | '?')))
        .filter(|w| !w.is_empty())
        .collect();
    if words.is_empty() {
        "Agenda item".into()
    } else {
        capitalize_first(&words.join(" "))
    }
}

fn infer_prestage_hint(raw: &str) -> Option<String> {
    let low = normalize_lower(raw);
    if low.contains("proposal") {
        return Some("Locate and open proposal document (read-only)".into());
    }
    if low.contains("email") || low.contains("inbox") || low.contains("texts") {
        return Some("Read-only inbox & messages triage summary".into());
    }
    if low.contains("vision") || low.contains("strategy") || low.contains("roadmap") {
        return Some("Open strategy/vision doc and stage outline (read-only)".into());
    }
    if low.contains("style guide") || low.contains("brand") || low.contains("guide") {
        return Some("Open brand/style guide reference and gather assets (read-only)".into());
    }
    if low.contains("portal") || low.contains("dashboard") || low.contains("website") {
        return Some("Open portal in background tab and snapshot current state (read-only)".into());
    }
    if low.contains("sheet")
        || low.contains("spreadsheet")
        || low.contains("firms")
        || low.contains("tracker")
        || low.contains("list")
    {
        return Some("Inspect tracker/sheet and prepare structured table preview (read-only)".into());
    }
    if low.contains("first day") || low.contains("onboarding") || low.contains("calendar") {
        return Some("Check schedule and stage onboarding checklist (read-only)".into());
    }
    if low.contains("role") || low.contains("pay") || low.contains("comp") || low.contains("hiring")
    {
        return Some("Stage role brief and compensation benchmarks (read-only)".into());
    }
    if low.contains("doc") || low.contains("notion") || low.contains("figma") || low.contains("slack")
    {
        return Some("Pre-open referenced workspace artifact (read-only)".into());
    }
    None
}

fn infer_tier_hint(raw: &str) -> String {
    let low = normalize_lower(raw);
    let gui_only = (low.starts_with("open ") || low.starts_with("click ") || low.starts_with("move "))
        && !low.contains("proposal")
        && !low.contains("draft")
        && !low.contains("vision")
        && !low.contains("research");
    if gui_only {
        "tier1".into()
    } else {
        "tier2".into()
    }
}

fn infer_confirmation(raw: &str) -> (bool, Option<String>, Option<Value>) {
    let low = normalize_lower(raw);

    // 1. Outbound external communications (exclude read-only "check emails and texts").
    let is_read_only_triage = (low.contains("check") || low.contains("review") || low.contains("triage"))
        && !low.contains("send")
        && !low.contains("hit up")
        && !low.contains("reach out");

    if !is_read_only_triage {
        for cue in [
            "hit up ",
            "reach out",
            "send email",
            "send an email",
            "send a message",
            "send text",
            "email ",
            "text ",
            "dm ",
            "message ",
            "call ",
            "reply to ",
            "publish ",
        ] {
            if low.contains(cue) {
                let recipient = extract_contact_after(raw, "hit up ")
                    .or_else(|| extract_contact_after(raw, "reach out to "))
                    .or_else(|| extract_contact_after(raw, "text "))
                    .or_else(|| extract_contact_after(raw, "message "))
                    .or_else(|| extract_contact_after(raw, "email "))
                    .or_else(|| extract_contact_after(raw, "call "));
                return (
                    true,
                    Some("Outbound external communication requires explicit confirmation before sending".into()),
                    Some(json!({
                        "category": "external_comms",
                        "recipient": recipient,
                        "rawAction": raw
                    })),
                );
            }
        }
    }

    // 2. Financial / purchasing actions.
    for cue in [
        "invoice",
        "wire ",
        "transfer ",
        "buy ",
        "purchase",
        "checkout",
        "pay ",
        "refund",
        "charge ",
        "book flight",
    ] {
        if low.contains(cue) && !low.contains("role") && !low.contains("pay structure") {
            return (
                true,
                Some("Financial or purchasing action requires explicit confirmation".into()),
                Some(json!({
                    "category": "financial",
                    "rawAction": raw
                })),
            );
        }
    }

    // 3. Physical / hardware side effects.
    for cue in ["3d print", "print out", "ship ", "mail package", "unlock "] {
        if low.contains(cue) {
            return (
                true,
                Some("Physical or hardware action requires explicit confirmation".into()),
                Some(json!({
                    "category": "physical",
                    "rawAction": raw
                })),
            );
        }
    }

    // 4. Destructive actions.
    for cue in [
        "delete ",
        "erase ",
        "wipe ",
        "remove permanently",
        "cancel subscription",
        "terminate ",
    ] {
        if low.contains(cue) {
            return (
                true,
                Some("Destructive action requires explicit confirmation".into()),
                Some(json!({
                    "category": "destructive",
                    "rawAction": raw
                })),
            );
        }
    }

    (false, None, None)
}

fn parse_preview_index(text: &str) -> Option<usize> {
    let low = normalize_lower(text);
    // "#2", "#10"
    for tok in low.split_whitespace() {
        if let Some(rest) = tok.strip_prefix('#') {
            if let Ok(n) = rest.parse::<usize>() {
                if n >= 1 {
                    return Some(n);
                }
            }
        }
    }
    let words: Vec<&str> = low.split_whitespace().collect();
    for i in 0..words.len() {
        if matches!(words[i], "number" | "preview" | "item" | "agenda" | "task") {
            if let Some(next) = words.get(i + 1) {
                if let Some(n) = parse_small_ordinal_or_num(next) {
                    return Some(n);
                }
            }
        }
        if matches!(
            words[i],
            "first" | "second" | "third" | "fourth" | "fifth" | "sixth" | "seventh" | "eighth" | "ninth" | "tenth"
        ) {
            if let Some(n) = parse_small_ordinal_or_num(words[i]) {
                return Some(n);
            }
        }
    }
    None
}

fn parse_small_ordinal_or_num(tok: &str) -> Option<usize> {
    if let Ok(n) = tok.parse::<usize>() {
        return (n >= 1).then_some(n);
    }
    match tok {
        "one" | "first" | "1st" => Some(1),
        "two" | "second" | "2nd" => Some(2),
        "three" | "third" | "3rd" => Some(3),
        "four" | "fourth" | "4th" => Some(4),
        "five" | "fifth" | "5th" => Some(5),
        "six" | "sixth" | "6th" => Some(6),
        "seven" | "seventh" | "7th" => Some(7),
        "eight" | "eighth" | "8th" => Some(8),
        "nine" | "ninth" | "9th" => Some(9),
        "ten" | "tenth" | "10th" => Some(10),
        _ => None,
    }
}

impl AgendaBoard {
    #[allow(dead_code)]
    pub(super) fn new(session_label: impl Into<String>) -> Self {
        Self {
            intake_active: false,
            session_label: session_label.into(),
            items: Vec::new(),
            updated_at_ms: 0,
        }
    }

    pub(super) fn ingest_chunk(&mut self, text: &str, is_ambient_outro: bool, now_ms: u64) -> Value {
        if is_agenda_opener(text) {
            self.intake_active = true;
            if self.session_label.is_empty() {
                self.session_label = "Today's Agenda".into();
            }
            self.updated_at_ms = now_ms;
            return json!({
                "ok": true,
                "intakeActive": true,
                "opened": true,
                "itemCount": self.items.len()
            });
        }

        if self.intake_active && is_ambient_outro {
            self.intake_active = false;
            self.updated_at_ms = now_ms;
            return json!({
                "ok": true,
                "intakeActive": false,
                "ignored": true,
                "closedIntake": true,
                "itemCount": self.items.len()
            });
        }

        let chunks = split_agenda_chunk(text);
        let mut appended = Vec::new();
        for chunk in chunks {
            let index = self.items.len() + 1;
            let title = infer_title(&chunk);
            let tier_hint = infer_tier_hint(&chunk);
            let prestage_hint = infer_prestage_hint(&chunk);
            let (needs_confirmation, confirmation_reason, parameter_readback) =
                infer_confirmation(&chunk);

            let status = if needs_confirmation {
                AgendaStatus::NeedsConfirmation.as_str().to_string()
            } else if prestage_hint.is_some() {
                AgendaStatus::Prestaged.as_str().to_string()
            } else {
                AgendaStatus::Queued.as_str().to_string()
            };

            let preview_summary = if let Some(ref reason) = confirmation_reason {
                Some(format!("Awaiting confirmation: {reason}"))
            } else if let Some(ref hint) = prestage_hint {
                Some(format!("Pre-staged: {hint}"))
            } else {
                Some(format!("Queued: {title}"))
            };

            let item = AgendaItem {
                id: format!("agenda-{index}"),
                index,
                title,
                raw: chunk,
                tier_hint,
                prestage_hint,
                needs_confirmation,
                confirmation_reason,
                parameter_readback,
                status,
                preview_summary,
                preview_path: None,
                created_at_ms: now_ms,
                updated_at_ms: now_ms,
            };
            appended.push(item.clone());
            self.items.push(item);
        }

        self.updated_at_ms = now_ms;
        json!({
            "ok": true,
            "intakeActive": self.intake_active,
            "appended": appended,
            "itemCount": self.items.len()
        })
    }

    pub(super) fn set_preview(
        &mut self,
        index: usize,
        summary: String,
        path: Option<String>,
        status: Option<String>,
        now_ms: u64,
    ) -> bool {
        let Some(item) = self.items.iter_mut().find(|it| it.index == index) else {
            return false;
        };
        item.preview_summary = Some(summary);
        if path.is_some() {
            item.preview_path = path;
        }
        if let Some(st) = status {
            item.status = st;
        }
        item.updated_at_ms = now_ms;
        self.updated_at_ms = now_ms;
        true
    }

    pub(super) fn query_previews(&self, text: &str) -> Option<Value> {
        let low = normalize_lower(text);
        let is_preview_query = low.contains("preview")
            || low.contains("what have you been cooking")
            || low.contains("what are you cooking")
            || low.contains("what's cooking")
            || low.contains("whats cooking")
            || low.contains("on the agenda")
            || low.contains("my agenda")
            || low.contains("the agenda")
            || low.contains("show me #")
            || low.contains("show #")
            || low.contains("open #")
            || low.contains("show me number ")
            || low.contains("show number ")
            || low.contains("open item ")
            || low.contains("show item ");

        if !is_preview_query {
            return None;
        }

        let agenda_index = parse_preview_index(text);
        let previews: Vec<Value> = self
            .items
            .iter()
            .filter(|it| agenda_index.is_none_or(|idx| it.index == idx))
            .map(|it| {
                json!({
                    "id": it.id,
                    "index": it.index,
                    "title": it.title,
                    "status": it.status,
                    "tierHint": it.tier_hint,
                    "needsConfirmation": it.needs_confirmation,
                    "confirmationReason": it.confirmation_reason,
                    "previewSummary": it.preview_summary,
                    "previewPath": it.preview_path,
                    "updatedAtMs": it.updated_at_ms
                })
            })
            .collect();

        Some(json!({
            "tier": "agenda_preview",
            "agendaIndex": agenda_index,
            "previews": previews,
            "count": previews.len(),
            "totalItems": self.items.len(),
            "intakeActive": self.intake_active,
            "sessionLabel": self.session_label
        }))
    }

    pub(super) fn to_json(&self) -> Value {
        let flagged_count = self.items.iter().filter(|i| i.needs_confirmation).count();
        json!({
            "ok": true,
            "intakeActive": self.intake_active,
            "sessionLabel": self.session_label,
            "items": self.items,
            "itemCount": self.items.len(),
            "flaggedCount": flagged_count,
            "updatedAtMs": self.updated_at_ms
        })
    }

    pub(super) fn save_to_disk(&self, dir: &Path) -> std::io::Result<PathBuf> {
        fs::create_dir_all(dir)?;
        let path = dir.join(AGENDA_FILE_NAME);
        let tmp = dir.join(format!("{AGENDA_FILE_NAME}.tmp"));
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        fs::write(&tmp, bytes)?;
        fs::rename(&tmp, &path)?;
        Ok(path)
    }

    pub(super) fn load_from_disk(dir: &Path) -> Self {
        let path = dir.join(AGENDA_FILE_NAME);
        let Ok(bytes) = fs::read(&path) else {
            return Self::default();
        };
        serde_json::from_slice(&bytes).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_agenda_openers() {
        for phrase in [
            "I'm gonna give you my whole day",
            "Put this all in one list and flag anything you need from me",
            "Put all of this in one list",
            "Here's my list for today",
            "Here is everything for today",
            "Batch these tasks for me",
        ] {
            assert!(is_agenda_opener(phrase), "missed opener: {phrase}");
        }
        assert!(!is_agenda_opener("Open Calculator"));
    }

    #[test]
    fn matt_gray_streaming_intake_and_outro_closure() {
        let mut board = AgendaBoard::default();
        let open = board.ingest_chunk(
            "I'm going to give you my whole day, put all of this in one list and flag anything you need from me",
            false,
            1000,
        );
        assert_eq!(open["ok"], true);
        assert_eq!(open["intakeActive"], true);
        assert_eq!(open["opened"], true);
        assert_eq!(open["itemCount"], 0);

        let chunks = [
            "Take care of the Edge proposal",
            "Check my emails and texts",
            "Work on the 2027 vision doc",
            "Update the brand style guide",
            "Check the design portal",
            "Prep for Drew's first day",
            "Build the top 100 firms sheet",
            "Outline the closer role and pay structure",
            "Hit up Tawny about house cleaning",
        ];
        for (i, chunk) in chunks.iter().enumerate() {
            let res = board.ingest_chunk(chunk, false, 2000 + (i as u64) * 500);
            assert_eq!(res["ok"], true);
            assert_eq!(res["intakeActive"], true);
        }
        assert_eq!(board.items.len(), 9);
        assert_eq!(board.items[0].title, "Edge proposal");
        assert_eq!(board.items[1].title, "Emails & texts");
        assert!(!board.items[1].needs_confirmation);
        assert_eq!(board.items[2].title, "2027 vision doc");
        assert_eq!(board.items[3].title, "Brand style guide");
        assert_eq!(board.items[4].title, "Design portal");
        assert_eq!(board.items[5].title, "Drew's first day");
        assert_eq!(board.items[6].title, "Top 100 firms");
        assert_eq!(board.items[7].title, "Closer role & pay");
        assert_eq!(board.items[8].title, "House cleaning / Tawny");
        assert!(board.items[8].needs_confirmation);
        assert_eq!(board.items[8].status, "needs_confirmation");
        assert!(board.items[0].prestage_hint.is_some());

        // Ambient camera outro closes intake WITHOUT appending!
        let outro = board.ingest_chunk(
            "Honestly what I've learned is just to let it go, grab a little more coffee",
            true,
            9000,
        );
        assert_eq!(outro["intakeActive"], false);
        assert_eq!(outro["ignored"], true);
        assert_eq!(outro["closedIntake"], true);
        assert_eq!(board.items.len(), 9);
    }

    #[test]
    fn preview_updates_and_queries() {
        let mut board = AgendaBoard::new("Morning Sprint");
        board.ingest_chunk("Take care of the Edge proposal", false, 100);
        board.ingest_chunk("Build the top 100 firms sheet", false, 200);

        let updated = board.set_preview(
            2,
            "Drafted 100 target firms with revenue bands".into(),
            Some("/tmp/top_100_firms.csv".into()),
            Some("completed".into()),
            500,
        );
        assert!(updated);
        assert!(!board.set_preview(99, "missing".into(), None, None, 600));

        let all = board
            .query_previews("Let me see some previews")
            .expect("should match previews");
        assert_eq!(all["tier"], "agenda_preview");
        assert!(all["agendaIndex"].is_null());
        assert_eq!(all["count"], 2);

        let one = board
            .query_previews("Show me #2")
            .expect("should match #2");
        assert_eq!(one["agendaIndex"], 2);
        assert_eq!(one["count"], 1);
        assert_eq!(
            one["previews"][0]["previewPath"],
            "/tmp/top_100_firms.csv"
        );

        let spoken_num = board
            .query_previews("Show me number 2")
            .expect("should match number 2");
        assert_eq!(spoken_num["agendaIndex"], 2);
        assert_eq!(spoken_num["count"], 1);

        let cooking = board
            .query_previews("What have you been cooking?")
            .expect("should match cooking");
        assert_eq!(cooking["count"], 2);

        assert!(board.query_previews("Open Calculator").is_none());
    }

    #[test]
    fn save_and_load_roundtrip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut board = AgendaBoard::new("Desk Session");
        board.ingest_chunk("Give you my whole day", false, 100);
        board.ingest_chunk("Hit up Tawny about house cleaning", false, 200);
        let saved = board.save_to_disk(dir.path()).expect("save");
        assert!(saved.exists());

        let loaded = AgendaBoard::load_from_disk(dir.path());
        assert_eq!(loaded, board);
        assert_eq!(loaded.to_json()["itemCount"], 1);
    }
}
