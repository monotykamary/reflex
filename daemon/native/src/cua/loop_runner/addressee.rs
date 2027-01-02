//! Deterministic (<2ms) addressee detection, ambient chatter rejection,
//! screen-echo filtering, conversational semantic undo, and clause extraction
//! for bidirectional live open-mic voice interaction.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum AddresseeClass {
    Stop,
    DirectCommand,
    MidTaskSteer,
    AmbientChatter,
    ScreenEcho,
    PraiseOrBackchannel,
}

impl AddresseeClass {
    #[allow(dead_code)]
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Stop => "stop",
            Self::DirectCommand => "direct_command",
            Self::MidTaskSteer => "mid_task_steer",
            Self::AmbientChatter => "ambient_chatter",
            Self::ScreenEcho => "screen_echo",
            Self::PraiseOrBackchannel => "praise_or_backchannel",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(super) struct AddresseeAnalysis {
    pub class: AddresseeClass,
    pub extracted_clause: String,
    pub stripped_aside: Option<String>,
    pub is_conversational_undo: bool,
    pub is_read_only_side_question: bool,
    pub reason: &'static str,
}

const STOP_EXACT: &[&str] = &[
    "stop",
    "cancel",
    "abort",
    "halt",
    "freeze",
    "stop it",
    "stop now",
    "stop that",
    "stop please",
    "please stop",
    "stop everything",
    "stop all",
    "cancel that",
    "cancel it",
    "abort that",
    "abort it",
    "never mind stop",
    "nevermind stop",
    "wait stop",
    "hey stop",
    "okay stop",
    "ok stop",
    "alright stop",
    "no stop",
    "whoa stop",
];

const PRAISE_OR_BACKCHANNEL_CLAUSES: &[&str] = &[
    "yes",
    "yeah",
    "yep",
    "yup",
    "yea",
    "uh huh",
    "uh-huh",
    "mm hmm",
    "mm-hmm",
    "mhmm",
    "mhm",
    "aha",
    "ah",
    "oh",
    "ooh",
    "whoa",
    "wow",
    "hmm",
    "hm",
    "okay",
    "ok",
    "alright",
    "all right",
    "right",
    "sure",
    "got it",
    "gotcha",
    "i see",
    "makes sense",
    "fair enough",
    "interesting",
    "neat",
    "nice",
    "very nice",
    "so nice",
    "oh nice",
    "whoa nice",
    "cool",
    "very cool",
    "so cool",
    "oh cool",
    "okay cool",
    "ok cool",
    "sweet",
    "awesome",
    "amazing",
    "perfect",
    "great",
    "fantastic",
    "wonderful",
    "brilliant",
    "excellent",
    "super",
    "lovely",
    "sick",
    "dope",
    "fire",
    "solid",
    "boom",
    "nailed it",
    "love it",
    "i love it",
    "love that",
    "i love that",
    "like it",
    "looks great",
    "looks good",
    "looks awesome",
    "looks perfect",
    "looks nice",
    "sounds good",
    "sounds great",
    "all good",
    "good stuff",
    "good job",
    "nice job",
    "well done",
    "thank you",
    "thanks",
    "thanks a lot",
    "appreciate it",
    "cheers",
    "exactly",
    "hell yeah",
    "heck yeah",
    "there we go",
    "that is great",
    "that's great",
    "that is awesome",
    "that's awesome",
    "that is perfect",
    "that's perfect",
    "that is nice",
    "that's nice",
    "that is cool",
    "that's cool",
    "that is what i'm talking about",
    "that's what i'm talking about",
    "that is what i am talking about",
    "yes okay",
    "yeah okay",
    "okay yes",
];

const SELF_TALK_PHRASES: &[&str] = &[
    "we're back at it",
    "we are back at it",
    "back at it",
    "alright let's see",
    "all right let's see",
    "okay let's see",
    "ok let's see",
    "let's see what we got",
    "let's see here",
    "here we go",
    "let's rip",
    "let's roll",
    "honestly what i've learned",
    "what i've learned",
    "grab a little more coffee",
    "grab some coffee",
    "get some coffee",
    "need more coffee",
    "just to let it go",
    "thinking out loud",
    "just thinking out loud",
    "talking to myself",
    "alright so anyway",
    "anyway moving on",
];

const COLLEAGUE_CHAT_PHRASES: &[&str] = &[
    "what did i just witness",
    "grab lunch",
    "get lunch",
    "want lunch",
    "she's talked about",
    "she talked about",
    "he's talked about",
    "he talked about",
    "she said",
    "he said",
    "they said",
    "she told me",
    "he told me",
    "they told me",
    "she was like",
    "he was like",
    "that was insane",
    "that's insane",
    "that was crazy",
    "that's crazy",
    "that was wild",
    "that's wild",
    "definitely need more time",
    "gonna need more time",
    "going to need more time",
    "need more time for that",
    "are you kidding me",
    "you're kidding",
    "no way man",
    "no way dude",
];

const COLLEAGUE_VOCATIVES: &[&str] = &["dude", "bro", "bruh", "man", "yo", "homie", "buddy"];

const IMPERATIVE_STARTERS: &[&str] = &[
    "open ",
    "click ",
    "tap ",
    "press ",
    "hit ",
    "scroll",
    "keep scrolling",
    "page down",
    "page up",
    "move ",
    "drag ",
    "drop ",
    "resize ",
    "maximize",
    "minimize",
    "close ",
    "quit ",
    "switch ",
    "focus ",
    "go to ",
    "go back",
    "go forward",
    "back a page",
    "refresh",
    "reload",
    "zoom ",
    "pan ",
    "select ",
    "highlight ",
    "copy",
    "paste",
    "cut ",
    "undo",
    "redo",
    "revert",
    "type ",
    "dictate ",
    "enter ",
    "fill ",
    "submit",
    "toggle ",
    "turn on ",
    "turn off ",
    "enable ",
    "disable ",
    "mute",
    "unmute",
    "play ",
    "pause",
    "resume",
    "skip ",
    "next tab",
    "previous tab",
    "prev tab",
    "new tab",
    "reopen tab",
    "hide ",
    "show ",
    "bring up ",
    "pull up ",
    "pop up ",
    "launch ",
    "start ",
    "run ",
    "execute ",
    "save",
    "export ",
    "import ",
    "print ",
    "upload ",
    "download ",
    "share ",
    "send ",
    "reply ",
    "forward ",
    "archive ",
    "delete ",
    "remove ",
    "trash ",
    "clear ",
    "clean ",
    "organize ",
    "rename ",
    "sort ",
    "filter ",
    "search ",
    "find ",
    "look up ",
    "lookup ",
    "browse ",
    "navigate ",
    "bookmark ",
    "pin ",
    "unpin ",
    "check ",
    "verify ",
    "inspect ",
    "read ",
    "scan ",
    "compare ",
    "calculate ",
    "compute ",
    "convert ",
    "create ",
    "make ",
    "build ",
    "draft ",
    "write ",
    "compose ",
    "edit ",
    "update ",
    "modify ",
    "change ",
    "set ",
    "put ",
    "adjust ",
    "tweak ",
    "bump ",
    "increase ",
    "decrease ",
    "add ",
    "subtract ",
    "take care of ",
    "handle ",
    "schedule ",
    "book ",
    "reschedule ",
    "remind ",
    "note ",
    "record ",
    "log ",
    "list ",
    "flag ",
    "batch ",
    "summarize",
    "explain ",
    "describe ",
    "translate ",
    "analyze ",
    "review ",
    "audit ",
    "debug ",
    "fix ",
    "refactor ",
    "test ",
    "deploy ",
    "commit ",
    "push ",
    "pull ",
    "hit up ",
    "reach out ",
    "message ",
    "text ",
    "email ",
    "call ",
    "ping ",
    "dm ",
    "slack ",
    "tell me ",
    "give me ",
    "give you ",
    "show me ",
    "let me see",
    "help me ",
    "walk me through ",
    "play with ",
    "use ",
    "pick ",
    "try ",
];

const ASSISTANT_REQUEST_PREFIXES: &[&str] = &[
    "can you ",
    "could you ",
    "would you ",
    "will you ",
    "please ",
    "i need you to ",
    "i want you to ",
    "i want to play with ",
    "i want to adjust ",
    "i want to tweak ",
    "i want to change ",
    "i want to open ",
    "i want to check ",
    "i want to find ",
    "i want to make ",
    "i want to create ",
    "i want to see ",
    "i want to draft ",
    "i want to send ",
    "i want to move ",
    "i want to compare ",
    "i'd like to ",
    "i would like to ",
    "i need to check ",
    "i need to find ",
    "i need to send ",
    "i need to draft ",
    "i need to open ",
    "i need to update ",
    "i need to schedule ",
    "i need to move ",
    "let's put ",
    "let's set ",
    "let's adjust ",
    "let's tweak ",
    "let's change ",
    "let's open ",
    "let's check ",
    "let's find ",
    "let's make ",
    "let's create ",
    "let's draft ",
    "let's write ",
    "let's move ",
    "let's scroll ",
    "let's zoom ",
    "let's compare ",
    "let's play with ",
    "let's look at ",
    "let's review ",
    "let's summarize ",
    "let's clean ",
    "let's organize ",
];

const DIRECT_QUESTION_STARTERS: &[&str] = &[
    "what should i ",
    "what do i ",
    "what is ",
    "what's ",
    "whats ",
    "what are ",
    "what does ",
    "what time ",
    "what happened ",
    "what have you ",
    "how many ",
    "how much ",
    "how do i ",
    "how long ",
    "how far ",
    "how is ",
    "how's ",
    "where is ",
    "where's ",
    "where are ",
    "when is ",
    "when's ",
    "when does ",
    "which ",
    "who sent ",
    "who is ",
    "who's ",
    "is my ",
    "is there ",
    "is this ",
    "is it ",
    "are my ",
    "are there ",
    "are we ",
    "did my ",
    "did that ",
    "does this ",
    "does that ",
    "do i have ",
    "have i ",
    "has my ",
    "why is ",
    "why did ",
];

const ECHO_STOPWORDS: &[&str] = &[
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has",
    "had", "not", "but", "you", "your", "our", "out", "all", "its", "it", "in", "on", "at", "to",
    "of", "is", "as", "by", "or", "an", "be", "my", "we", "he", "she", "they",
];

fn normalize_space_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = true;
    for ch in s.chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() || c == '\'' || c == '-' || c == '.' || c == '%' || c == '+' {
            out.push(c);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn normalize_words_only(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = true;
    for ch in s.chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() || c == '\'' {
            out.push(c);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn strip_clause_punctuation(s: &str) -> String {
    s.trim()
        .trim_matches(|c: char| matches!(c, '.' | ',' | '!' | ';' | ':' | '—' | '-' | '…' | '"'))
        .trim()
        .to_string()
}

fn strip_leading_discourse(s: &str) -> &str {
    let mut cur = s.trim();
    loop {
        let low = cur.to_ascii_lowercase();
        let mut stripped = false;
        for prefix in [
            "okay ",
            "okay, ",
            "ok ",
            "ok, ",
            "alright ",
            "alright, ",
            "all right ",
            "all right, ",
            "now ",
            "now, ",
            "actually ",
            "actually, ",
            "so ",
            "so, ",
            "hey ",
            "hey, ",
            "well ",
            "well, ",
            "um ",
            "um, ",
            "uh ",
            "uh, ",
            "just ",
            "go ahead and ",
        ] {
            if low.starts_with(prefix) && cur.len() > prefix.len() {
                cur = cur[prefix.len()..].trim();
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
    }
    cur
}

fn is_stop_utterance(raw: &str) -> bool {
    let norm = normalize_words_only(raw);
    if norm.is_empty() {
        return false;
    }
    if STOP_EXACT.contains(&norm.as_str()) {
        return true;
    }
    let words: Vec<&str> = norm.split_whitespace().collect();
    if words.len() <= 4 {
        let tail = *words.last().unwrap_or(&"");
        if matches!(tail, "stop" | "cancel" | "abort" | "halt") {
            let prefix_ok = words[..words.len() - 1].iter().all(|w| {
                matches!(
                    *w,
                    "wait"
                        | "no"
                        | "hey"
                        | "okay"
                        | "ok"
                        | "alright"
                        | "please"
                        | "never"
                        | "mind"
                        | "nevermind"
                        | "whoa"
                        | "hold"
                        | "on"
                        | "actually"
                )
            });
            if prefix_ok {
                return true;
            }
        }
    }
    false
}

fn detect_conversational_undo(raw: &str) -> Option<(String, Option<String>)> {
    let norm = normalize_words_only(raw);
    if norm.is_empty() {
        return None;
    }
    let has_undo_verb = norm == "undo"
        || norm == "revert"
        || norm.contains("undo that")
        || norm.contains("undo it")
        || norm.contains("undo the last")
        || norm.contains("revert that")
        || norm.contains("revert it")
        || norm.contains("roll back")
        || norm.contains("rollback")
        || norm.contains("scratch that")
        || norm.contains("take that back")
        || norm.contains("put it back")
        || norm.contains("change it back")
        || norm.ends_with(" undo")
        || norm.ends_with(" revert");

    let has_go_back = norm.contains("go back") || norm.ends_with(" back");
    let has_dissatisfaction = norm.starts_with("no ")
        || norm.starts_with("nope")
        || norm.contains("don't like")
        || norm.contains("do not like")
        || norm.contains("hate that")
        || norm.contains("hate it")
        || norm.contains("actually ")
        || norm.contains("scratch that")
        || norm.contains("never mind")
        || norm.contains("nevermind")
        || norm.contains("not that")
        || norm.contains("looks bad")
        || norm.contains("looks wrong")
        || norm.contains("too much")
        || norm.contains("ugh");

    if !has_undo_verb && !(has_go_back && has_dissatisfaction) {
        return None;
    }

    // If there is a leading dissatisfaction sentence/aside before the undo clause, split cleanly.
    if let Some((aside, tail)) = split_last_boundary(raw) {
        let tail_clean = strip_clause_punctuation(strip_leading_discourse(&tail));
        let tail_norm = normalize_words_only(&tail_clean);
        if matches!(
            tail_norm.as_str(),
            "go back" | "undo" | "undo that" | "undo it" | "revert" | "revert that" | "revert it"
        ) {
            return Some((tail_clean, Some(strip_clause_punctuation(&aside))));
        }
    }

    let cleaned = strip_clause_punctuation(raw);
    Some((cleaned, None))
}

fn is_numeric_or_relative_command(clause: &str) -> bool {
    let norm = normalize_space_lower(clause);
    if norm.is_empty() {
        return false;
    }
    let words: Vec<&str> = norm.split_whitespace().collect();
    if words.is_empty() {
        return false;
    }
    // Bare number: "130", "-0.5", "85.5%"
    if words.len() == 1 {
        let stripped = words[0].trim_end_matches('%');
        if stripped.parse::<f64>().is_ok() {
            return true;
        }
    }
    let has_number = words.iter().any(|w| {
        let t = w.trim_end_matches('%');
        t.parse::<f64>().is_ok()
            || matches!(
                t,
                "one"
                    | "two"
                    | "three"
                    | "four"
                    | "five"
                    | "six"
                    | "seven"
                    | "eight"
                    | "nine"
                    | "ten"
                    | "fifteen"
                    | "twenty"
                    | "thirty"
                    | "fifty"
                    | "hundred"
            )
    });
    if !has_number {
        return false;
    }
    // "do 10 more", "10 more", "5 less", "up 10", "down 10", "add 15", "at 130"
    let first = words[0];
    let last = *words.last().unwrap_or(&"");
    matches!(first, "do" | "add" | "up" | "down" | "plus" | "minus" | "by" | "at")
        || matches!(last, "more" | "less" | "higher" | "lower" | "up" | "down")
}

fn is_direct_question(clause: &str) -> bool {
    let trimmed = clause.trim();
    let low = normalize_words_only(trimmed);
    if low.is_empty() {
        return false;
    }
    if is_colleague_chatter(trimmed) {
        return false;
    }
    if DIRECT_QUESTION_STARTERS
        .iter()
        .any(|p| low.starts_with(p))
    {
        return true;
    }
    // Question mark with real interrogative structure (exclude rhetorical praise/chatter).
    if trimmed.ends_with('?') && !is_praise_or_backchannel(trimmed) && !is_self_talk(trimmed) {
        let first = low.split_whitespace().next().unwrap_or("");
        return matches!(
            first,
            "what"
                | "what's"
                | "whats"
                | "when"
                | "when's"
                | "where"
                | "where's"
                | "who"
                | "who's"
                | "which"
                | "how"
                | "how's"
                | "why"
                | "is"
                | "are"
                | "did"
                | "does"
                | "do"
                | "can"
                | "could"
                | "would"
                | "will"
                | "have"
                | "has"
                | "should"
        );
    }
    false
}

fn is_actionable_clause(clause: &str) -> bool {
    let stripped = strip_clause_punctuation(strip_leading_discourse(clause));
    if stripped.is_empty() {
        return false;
    }
    if is_self_talk(&stripped) || is_colleague_chatter(&stripped) {
        return false;
    }
    let low = stripped.to_ascii_lowercase();
    let norm = normalize_words_only(&stripped);
    if IMPERATIVE_STARTERS
        .iter()
        .any(|p| low.starts_with(p) || norm == p.trim())
    {
        return true;
    }
    if ASSISTANT_REQUEST_PREFIXES
        .iter()
        .any(|p| low.starts_with(p))
    {
        return true;
    }
    if is_numeric_or_relative_command(&stripped) {
        return true;
    }
    if is_direct_question(&stripped) {
        return true;
    }
    false
}

fn is_pure_praise_segment(seg: &str) -> bool {
    let norm = normalize_words_only(seg);
    if norm.is_empty() {
        return true;
    }
    if PRAISE_OR_BACKCHANNEL_CLAUSES.contains(&norm.as_str()) {
        return true;
    }
    // Strip leading filler interjections like "yes okay ..." or "oh ..."
    let stripped = strip_leading_discourse(seg);
    let stripped_norm = normalize_words_only(stripped);
    if !stripped_norm.is_empty() && PRAISE_OR_BACKCHANNEL_CLAUSES.contains(&stripped_norm.as_str()) {
        return true;
    }
    // Check combinations of short interjection tokens ("yes okay", "oh yeah nice")
    let words: Vec<&str> = norm.split_whitespace().collect();
    if !words.is_empty() && words.len() <= 5 {
        let all_backchannel = words.iter().all(|w| {
            matches!(
                *w,
                "yes"
                    | "yeah"
                    | "yep"
                    | "yup"
                    | "okay"
                    | "ok"
                    | "alright"
                    | "oh"
                    | "ooh"
                    | "whoa"
                    | "wow"
                    | "nice"
                    | "cool"
                    | "sweet"
                    | "great"
                    | "perfect"
                    | "awesome"
                    | "love"
                    | "it"
                    | "that"
                    | "so"
                    | "very"
                    | "really"
                    | "super"
                    | "got"
                    | "right"
                    | "mm"
                    | "hmm"
                    | "uh"
                    | "huh"
                    | "thanks"
                    | "thank"
                    | "you"
                    | "hell"
                    | "boom"
                    | "sick"
                    | "fire"
                    | "dope"
                    | "interesting"
                    | "good"
                    | "looks"
                    | "sounds"
            )
        });
        if all_backchannel {
            return true;
        }
    }
    false
}

fn is_praise_or_backchannel(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    if is_pure_praise_segment(trimmed) {
        return true;
    }
    // Split across sentence/comma boundaries: if EVERY non-empty sub-clause is praise/backchannel,
    // the entire utterance is praise/satisfaction closure (e.g. "Yes, okay, that is what I'm talking about! Love it.").
    let mut parts = Vec::new();
    let mut start = 0usize;
    let bytes = trimmed.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(b, b'!' | b'.' | b',' | b';') {
            let chunk = trimmed[start..i].trim();
            if !chunk.is_empty() {
                parts.push(chunk);
            }
            start = i + 1;
        }
    }
    if start < trimmed.len() {
        let chunk = trimmed[start..].trim();
        if !chunk.is_empty() {
            parts.push(chunk);
        }
    }
    !parts.is_empty() && parts.iter().all(|p| is_pure_praise_segment(p))
}

fn is_self_talk(raw: &str) -> bool {
    let norm = normalize_words_only(raw);
    if norm.is_empty() {
        return false;
    }
    if norm == "let's see" || norm == "lets see" || norm == "let's go" || norm == "lets go" {
        return true;
    }
    if SELF_TALK_PHRASES.iter().any(|p| norm.contains(p)) {
        return true;
    }
    false
}

fn is_colleague_chatter(raw: &str) -> bool {
    let norm = normalize_words_only(raw);
    if norm.is_empty() {
        return false;
    }
    if COLLEAGUE_CHAT_PHRASES.iter().any(|p| norm.contains(p)) {
        return true;
    }
    let first = norm.split_whitespace().next().unwrap_or("");
    if COLLEAGUE_VOCATIVES.contains(&first) {
        return true;
    }
    false
}

fn split_last_boundary(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    let low = trimmed.to_ascii_lowercase();
    let mut best: Option<(usize, usize)> = None;

    // 1. Explicit sentence / pause punctuation boundaries.
    for sep in ["...", "…", ". ", "! ", "? ", "; ", " — ", " -- "] {
        if let Some(idx) = trimmed.rfind(sep) {
            let after = idx + sep.len();
            if idx > 0 && after < trimmed.len() {
                if best.is_none_or(|(b_idx, _)| idx > b_idx) {
                    best = Some((idx, after));
                }
            }
        }
    }

    // 2. Conversational pivot boundaries (", okay ", ", actually ", ", now ", etc.).
    for sep in [
        ", okay ",
        ", ok ",
        ", alright ",
        ", all right ",
        ", actually ",
        ", now ",
        ", please ",
        ", hey ",
        ", can you ",
        ", could you ",
    ] {
        if let Some(idx) = low.rfind(sep) {
            let after = idx + sep.len();
            // Keep "can you " / "could you " inside the trailing clause!
            let clause_start = if sep.contains("can you") || sep.contains("could you") {
                idx + 2
            } else {
                after
            };
            if idx > 0 && clause_start < trimmed.len() {
                if best.is_none_or(|(b_idx, _)| idx > b_idx) {
                    best = Some((idx, clause_start));
                }
            }
        }
    }

    if let Some((left_end, right_start)) = best {
        let left = trimmed[..left_end].trim().to_string();
        let right = trimmed[right_start..].trim().to_string();
        if !left.is_empty() && !right.is_empty() {
            return Some((left, right));
        }
    }

    // 3. Comma after a short pure praise/reaction aside ("Nice, open Mail", "Whoa, zoom in").
    if let Some(idx) = trimmed.rfind(", ") {
        let left = trimmed[..idx].trim();
        let right = trimmed[idx + 2..].trim();
        if !left.is_empty()
            && !right.is_empty()
            && left.split_whitespace().count() <= 4
            && is_pure_praise_segment(left)
        {
            return Some((left.to_string(), right.to_string()));
        }
    }

    None
}

fn try_extract_mixed_aside_command(raw: &str) -> Option<(String, String)> {
    let (aside_raw, tail_raw) = split_last_boundary(raw)?;
    let aside = strip_clause_punctuation(&aside_raw);
    let tail_stripped = strip_clause_punctuation(strip_leading_discourse(&tail_raw));
    if aside.is_empty() || tail_stripped.is_empty() {
        return None;
    }
    // Only treat as mixed aside + trailing command if the leading clause is NOT itself
    // an actionable command (so multi-step commands like "Open Mail. Draft a reply." stay intact)
    // and the trailing clause IS clearly actionable!
    if is_actionable_clause(&aside) {
        return None;
    }
    if is_actionable_clause(&tail_stripped) {
        return Some((tail_stripped, aside));
    }
    None
}

fn tokenize_for_echo(text: &str) -> Vec<String> {
    // Normalize digit-comma-digit (e.g. "4,200" -> "4200") before tokenizing.
    let chars: Vec<char> = text.chars().collect();
    let mut normalized = String::with_capacity(text.len());
    for i in 0..chars.len() {
        let c = chars[i];
        if c == ','
            && i > 0
            && i + 1 < chars.len()
            && chars[i - 1].is_ascii_digit()
            && chars[i + 1].is_ascii_digit()
        {
            continue;
        }
        normalized.push(c.to_ascii_lowercase());
    }

    normalized
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|tok| tok.len() >= 2 && !ECHO_STOPWORDS.contains(tok))
        .map(str::to_string)
        .collect()
}

fn is_screen_echo(raw: &str, screen_text: &str) -> bool {
    if screen_text.trim().is_empty() {
        return false;
    }
    if is_actionable_clause(raw) || is_direct_question(raw) {
        return false;
    }
    let utt_tokens = tokenize_for_echo(raw);
    if utt_tokens.len() < 2 {
        return false;
    }
    let screen_tokens: HashSet<String> = tokenize_for_echo(screen_text).into_iter().collect();
    if screen_tokens.is_empty() {
        return false;
    }
    let matched = utt_tokens
        .iter()
        .filter(|t| screen_tokens.contains(*t))
        .count();
    matched * 100 >= utt_tokens.len() * 60
}

fn is_read_only_side_question_text(raw: &str) -> bool {
    if !is_direct_question(raw) {
        return false;
    }
    let low = normalize_words_only(raw);
    // Requests phrased as questions that mutate desktop state are steering, not read-only side questions.
    let mutating_cues = [
        "can you click",
        "could you click",
        "can you open",
        "could you open",
        "can you close",
        "can you scroll",
        "can you send",
        "can you delete",
        "can you move",
        "can you switch",
        "can you change",
        "can you set",
        "can you pick",
        "can you use",
        "instead",
    ];
    if mutating_cues.iter().any(|c| low.contains(c)) {
        return false;
    }
    true
}

/// Analyze a cleaned voice transcript in <2ms to decide whether the user is
/// addressing the assistant, issuing a stop/undo, steering a running task,
/// reading text off the screen, offering praise/backchannel, or speaking
/// ambiently to themselves or someone else in the room.
pub(super) fn analyze_addressee(
    cleaned: &str,
    woke: bool,
    screen_text: Option<&str>,
    mid_task_running: bool,
    intake_active: bool,
) -> AddresseeAnalysis {
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return AddresseeAnalysis {
            class: AddresseeClass::AmbientChatter,
            extracted_clause: String::new(),
            stripped_aside: None,
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: "empty_utterance",
        };
    }

    // 1. Stop words always take top priority.
    if is_stop_utterance(trimmed) {
        return AddresseeAnalysis {
            class: AddresseeClass::Stop,
            extracted_clause: strip_clause_punctuation(trimmed),
            stripped_aside: None,
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: "stop_word",
        };
    }

    // 2. Conversational semantic undo ("No, I don't like that. Go back.", "Actually undo that", etc.).
    if let Some((undo_clause, aside)) = detect_conversational_undo(trimmed) {
        return AddresseeAnalysis {
            class: AddresseeClass::DirectCommand,
            extracted_clause: undo_clause,
            stripped_aside: aside,
            is_conversational_undo: true,
            is_read_only_side_question: false,
            reason: "conversational_undo",
        };
    }

    // 3. Mixed aside + trailing actionable command ("That's a lot of elevation... Keep scrolling.").
    if let Some((cmd_clause, aside)) = try_extract_mixed_aside_command(trimmed) {
        let ro_side = mid_task_running && is_read_only_side_question_text(&cmd_clause);
        let class = if mid_task_running {
            AddresseeClass::MidTaskSteer
        } else {
            AddresseeClass::DirectCommand
        };
        return AddresseeAnalysis {
            class,
            extracted_clause: cmd_clause,
            stripped_aside: Some(aside),
            is_conversational_undo: false,
            is_read_only_side_question: ro_side,
            reason: if mid_task_running {
                "mixed_aside_mid_task_steer"
            } else {
                "mixed_aside_trailing_command"
            },
        };
    }

    // 4. Praise / backchannels / satisfaction closure.
    if is_praise_or_backchannel(trimmed) {
        return AddresseeAnalysis {
            class: AddresseeClass::PraiseOrBackchannel,
            extracted_clause: String::new(),
            stripped_aside: Some(strip_clause_punctuation(trimmed)),
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: "praise_or_backchannel",
        };
    }

    // 5. Explicit self-talk / camera outros / colleague room chatter (even during intake).
    if !woke && (is_self_talk(trimmed) || is_colleague_chatter(trimmed)) {
        return AddresseeAnalysis {
            class: AddresseeClass::AmbientChatter,
            extracted_clause: String::new(),
            stripped_aside: Some(strip_clause_punctuation(trimmed)),
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: if is_colleague_chatter(trimmed) {
                "colleague_chatter"
            } else {
                "self_talk_commentary"
            },
        };
    }

    // 6. Screen-echo reading aloud (when !woke and utterance mirrors visible screen text).
    if !woke {
        if let Some(st) = screen_text {
            if is_screen_echo(trimmed, st) {
                return AddresseeAnalysis {
                    class: AddresseeClass::ScreenEcho,
                    extracted_clause: String::new(),
                    stripped_aside: Some(strip_clause_punctuation(trimmed)),
                    is_conversational_undo: false,
                    is_read_only_side_question: false,
                    reason: "screen_echo_overlap",
                };
            }
        }
    }

    // 7. Mid-task steering & read-only side questions while a desktop task is actively running.
    if mid_task_running {
        if is_read_only_side_question_text(trimmed) {
            return AddresseeAnalysis {
                class: AddresseeClass::MidTaskSteer,
                extracted_clause: trimmed.to_string(),
                stripped_aside: None,
                is_conversational_undo: false,
                is_read_only_side_question: true,
                reason: "mid_task_read_only_side_question",
            };
        }
        if woke || is_actionable_clause(trimmed) {
            return AddresseeAnalysis {
                class: AddresseeClass::MidTaskSteer,
                extracted_clause: trimmed.to_string(),
                stripped_aside: None,
                is_conversational_undo: false,
                is_read_only_side_question: false,
                reason: "mid_task_steer",
            };
        }
    }

    // 8. Real actionable imperatives, direct questions, assistant requests, or active wake/intake.
    if is_actionable_clause(trimmed) {
        return AddresseeAnalysis {
            class: AddresseeClass::DirectCommand,
            extracted_clause: trimmed.to_string(),
            stripped_aside: None,
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: "direct_actionable_utterance",
        };
    }

    if woke {
        return AddresseeAnalysis {
            class: AddresseeClass::DirectCommand,
            extracted_clause: trimmed.to_string(),
            stripped_aside: None,
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: "explicit_wake_addressed",
        };
    }

    if intake_active {
        return AddresseeAnalysis {
            class: AddresseeClass::DirectCommand,
            extracted_clause: trimmed.to_string(),
            stripped_aside: None,
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: "agenda_intake_chunk",
        };
    }

    // 9. Fallback for unaddressed declarative commentary without 2nd-person assistant address.
    let padded = format!(" {} ", normalize_words_only(trimmed));
    let has_direct_second_person = (padded.contains(" you ")
        || padded.contains(" your ")
        || padded.contains(" you're "))
        && !padded.contains(" you know ");
    if has_direct_second_person {
        return AddresseeAnalysis {
            class: AddresseeClass::DirectCommand,
            extracted_clause: trimmed.to_string(),
            stripped_aside: None,
            is_conversational_undo: false,
            is_read_only_side_question: false,
            reason: "second_person_addressed",
        };
    }

    AddresseeAnalysis {
        class: AddresseeClass::AmbientChatter,
        extracted_clause: String::new(),
        stripped_aside: Some(strip_clause_punctuation(trimmed)),
        is_conversational_undo: false,
        is_read_only_side_question: false,
        reason: "unaddressed_declarative_commentary",
    }
}

/// Build a typed `jev-fabric` decision request for live open-mic addressee
/// disambiguation when an utterance is ambiguous.
pub(super) fn build_addressee_jev_request(
    cleaned: &str,
    screen_snippet: &str,
    mid_task_running: bool,
) -> Value {
    let trimmed = cleaned.trim();
    let snippet: String = screen_snippet.chars().take(400).collect();
    let trailing_candidate = split_last_boundary(trimmed)
        .map(|(_, tail)| strip_clause_punctuation(strip_leading_discourse(&tail)))
        .filter(|t| !t.is_empty());

    json!({
        "state": {
            "utterance": trimmed,
            "trailingClauseCandidate": trailing_candidate,
            "screenSnippet": snippet,
            "midTaskRunning": mid_task_running
        },
        "questions": {
            "addressee": {
                "type": "choice",
                "instructions": "Classify whether this live open-mic utterance is addressed to the desktop AI assistant, steering an active running task, or ambient chatter (self-talk, reading screen text aloud, praise/backchannel, or talking to another person in the room).",
                "criteria": {
                    "addressed_command": "User is directly commanding or asking the AI assistant to act or answer.",
                    "mid_task_steer": "A task is running and the user is steering, correcting, pausing, or asking a brief side question without cancelling.",
                    "ambient_chatter": "Self-talk, reading visible screen text aloud, satisfaction/praise backchannel, or chatting with someone else in the room."
                }
            },
            "extracted_command": {
                "type": "choice",
                "instructions": "Select which span of the utterance contains the actionable command for the assistant.",
                "criteria": {
                    "full_utterance": "The entire utterance is the command or question for the assistant.",
                    "trailing_clause": "Only trailingClauseCandidate is the actionable command; the leading part is an aside or commentary.",
                    "none": "No actionable command is addressed to the assistant."
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_words_always_classify_as_stop() {
        for phrase in ["stop", "Cancel.", "ABORT!", "halt", "never mind stop", "Wait, stop!"] {
            let res = analyze_addressee(phrase, false, None, true, false);
            assert_eq!(res.class, AddresseeClass::Stop, "failed for: {phrase}");
        }
    }

    #[test]
    fn conversational_semantic_undo_sets_flag() {
        for phrase in [
            "No, I don't like that. Go back.",
            "Actually undo that",
            "I hate that, revert",
            "Scratch that, go back",
        ] {
            let res = analyze_addressee(phrase, false, None, false, false);
            assert_eq!(res.class, AddresseeClass::DirectCommand, "failed for: {phrase}");
            assert!(res.is_conversational_undo, "undo flag missing for: {phrase}");
        }
        let split = analyze_addressee("No, I don't like that. Go back.", false, None, false, false);
        assert_eq!(split.extracted_clause, "Go back");
        assert_eq!(split.stripped_aside.as_deref(), Some("No, I don't like that"));
    }

    #[test]
    fn mixed_aside_extracts_trailing_command_only() {
        let cases = [
            ("That's a lot of elevation... Keep scrolling.", "Keep scrolling", "That's a lot of elevation"),
            ("Whoa nice, okay scroll down", "scroll down", "Whoa nice"),
            ("Hmm interesting. Open Calculator.", "Open Calculator", "Hmm interesting"),
            ("Wait hold on, actually zoom in", "zoom in", "Wait hold on"),
        ];
        for (input, expected_cmd, expected_aside) in cases {
            let res = analyze_addressee(input, false, None, false, false);
            assert_eq!(res.class, AddresseeClass::DirectCommand, "class for: {input}");
            assert_eq!(res.extracted_clause, expected_cmd, "cmd for: {input}");
            assert_eq!(res.stripped_aside.as_deref(), Some(expected_aside), "aside for: {input}");
        }
    }

    #[test]
    fn praise_and_backchannels_are_filtered() {
        for phrase in [
            "Yes, okay, that is what I'm talking about! Love it.",
            "Perfect.",
            "Nice.",
            "Cool",
            "Awesome",
            "Uh-huh",
            "Mm-hmm",
            "Yeah",
            "Got it",
            "Interesting",
            "Love it",
            "Looks great",
            "Sweet",
        ] {
            let res = analyze_addressee(phrase, false, None, false, false);
            assert_eq!(res.class, AddresseeClass::PraiseOrBackchannel, "failed for: {phrase}");
        }
    }

    #[test]
    fn screen_echo_detects_reading_aloud() {
        let screen = "5-day hike • 4,200 feet elevation • Yosemite National Park • Moderate";
        let res = analyze_addressee(
            "5-day hike, 4,200 feet elevation",
            false,
            Some(screen),
            false,
            false,
        );
        assert_eq!(res.class, AddresseeClass::ScreenEcho);

        // An imperative referencing screen text must NOT be treated as screen echo.
        let cmd = analyze_addressee(
            "Open the 5-day hike in Yosemite",
            false,
            Some(screen),
            false,
            false,
        );
        assert_eq!(cmd.class, AddresseeClass::DirectCommand);
    }

    #[test]
    fn ambient_self_talk_and_colleague_chatter_rejected() {
        for phrase in [
            "Okay we're back at it",
            "Alright let's see",
            "Here we go",
            "Let's rip",
            "Honestly what I've learned is just to let it go",
            "Grab a little more coffee",
            "Dude, what did I just witness",
            "Hey grab lunch",
            "She's talked about this for months",
            "He said it would ship next quarter",
            "That was insane",
            "Definitely need more time for that",
        ] {
            let res = analyze_addressee(phrase, false, None, false, false);
            assert_eq!(res.class, AddresseeClass::AmbientChatter, "failed for: {phrase}");
        }
    }

    #[test]
    fn real_imperatives_and_requests_are_never_rejected() {
        for phrase in [
            "Open Calculator",
            "Click Submit",
            "Scroll down",
            "Keep scrolling",
            "Move the crit to tomorrow",
            "Draft a reply to Kate",
            "Create a new note",
            "Check my calendar",
            "Find Aunt B's brownies recipe",
            "Show me previews",
            "Let me see some previews",
            "Pull up Linear",
            "Bring up Slack",
            "Hit up Tawny about house cleaning",
            "Take care of the Edge proposal",
            "Put this all in one list",
            "Set saturation to 130",
            "Do 10 more",
            "Zoom in",
            "Make it bigger",
            "I want to play with the saturation",
            "I need you to summarize this",
            "Can you check my email?",
            "What should I prioritize right now?",
            "How many meetings do I have today?",
            "Is my flight delayed?",
            "Summarize this page",
            "Explain this error",
        ] {
            let res = analyze_addressee(phrase, false, None, false, false);
            assert_eq!(res.class, AddresseeClass::DirectCommand, "rejected real command: {phrase}");
        }
    }

    #[test]
    fn mid_task_read_only_side_question_does_not_abort() {
        for q in [
            "What time is my next meeting?",
            "What's on that tab?",
            "How much time is left?",
            "What are you doing right now?",
        ] {
            let res = analyze_addressee(q, false, None, true, false);
            assert_eq!(res.class, AddresseeClass::MidTaskSteer, "class for: {q}");
            assert!(res.is_read_only_side_question, "side question flag for: {q}");
        }
    }

    #[test]
    fn build_jev_request_has_expected_typed_schema() {
        let req = build_addressee_jev_request(
            "Whoa nice, okay scroll down",
            "Yosemite trail map",
            false,
        );
        assert_eq!(req["state"]["midTaskRunning"], false);
        assert_eq!(req["state"]["trailingClauseCandidate"], "scroll down");
        assert_eq!(req["questions"]["addressee"]["type"], "choice");
        assert!(req["questions"]["addressee"]["criteria"]["addressed_command"].is_string());
        assert!(req["questions"]["addressee"]["criteria"]["mid_task_steer"].is_string());
        assert!(req["questions"]["addressee"]["criteria"]["ambient_chatter"].is_string());
        assert_eq!(req["questions"]["extracted_command"]["type"], "choice");
    }
}
