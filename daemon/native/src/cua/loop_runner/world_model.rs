//! Schema WorldModel, settle/consent/steer invariants, macOS helpers, and action candidate builders.

use super::*;

pub(super) struct ActionCandidates {
    pub(super) criteria: Value,
    pub(super) payloads: HashMap<String, Value>,
    pub(super) labels: HashMap<String, String>,
}

pub(super) fn humanize_tier0_live_action(action: &Tier0Action) -> String {
    match action {
        Tier0Action::OpenApp(app) => format!("Opening {app}"),
        Tier0Action::OpenUrl(_) => "Opening link".into(),
        Tier0Action::Scroll { .. } => "Scrolling".into(),
        Tier0Action::Hotkey(_) => "Running shortcut".into(),
        Tier0Action::PressKey(k) => format!("Pressing {k}"),
        Tier0Action::Dictate(_) => "Typing".into(),
        Tier0Action::Stop => "Stopping".into(),
    }
}

pub(super) fn humanize_live_action(label: &str, app: &str) -> String {
    let raw = privacy::redact_text(label);
    let trimmed = raw.trim();
    let out = if let Some(rest) = trimmed.strip_prefix("Click ").or_else(|| trimmed.strip_prefix("click ")) {
        let target = rest.trim().trim_matches('"').trim_matches('\'');
        if target.is_empty() {
            "Clicking".into()
        } else {
            format!("Clicking {target}")
        }
    } else if trimmed.starts_with("Type ") || trimmed.starts_with("type ") || trimmed.starts_with("Fill ") || trimmed.starts_with("fill ") {
        if app.is_empty() { "Typing".into() } else { format!("Typing in {app}") }
    } else if trimmed.to_ascii_lowercase().starts_with("scroll") {
        "Scrolling".into()
    } else if let Some(rest) = trimmed.strip_prefix("Press ").or_else(|| trimmed.strip_prefix("press ")) {
        format!("Pressing {}", rest.trim())
    } else if let Some(rest) = trimmed.strip_prefix("Open ").or_else(|| trimmed.strip_prefix("open ")) {
        format!("Opening {}", rest.trim())
    } else if trimmed.is_empty() {
        if app.is_empty() { "Working".into() } else { format!("Working in {app}") }
    } else {
        trimmed.to_owned()
    };
    truncate_chars(&out, 32)
}

pub(super) fn find_goal_app_mention(goal: &str) -> Option<String> {
    find_explicit_app_target(goal)
}

pub(super) fn parse_visible_apps(text: &str) -> Vec<(u64, String, String)> {
    let Some(start) = text.find('[') else {
        return Vec::new();
    };
    let Some(end) = text[start..].find("].") else {
        return Vec::new();
    };
    let slice = &text[start..start + end + 1];
    let Ok(arr) = serde_json::from_str::<Vec<Value>>(slice) else {
        return Vec::new();
    };
    arr.into_iter()
        .filter_map(|v| {
            let pid = v["pid"].as_u64()?;
            let app = v["app"].as_str()?.to_string();
            let title = v["title"].as_str().unwrap_or("").to_string();
            Some((pid, app, title))
        })
        .collect()
}

pub(super) fn parse_window_json(text: &str) -> Option<Value> {
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("Windows:") {
            if let Ok(v) = serde_json::from_str::<Value>(rest.trim()) {
                return Some(v);
            }
        }
    }
    None
}

pub(super) fn parse_window_title(text: &str) -> Option<String> {
    let v = parse_window_json(text)?;
    let obj = v.as_object()?;
    for (_, win) in obj {
        if let Some(t) = win["title"].as_str() {
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

pub(super) struct WorldObservation {
    pub(super) digest: u64,
    pub(super) screen_changed: bool,
    pub(super) revisited: bool,
    pub(super) visit_count: u32,
    pub(super) had_prior_action: bool,
    pub(super) diff: Value,
}

pub(super) struct PendingAction {
    pub(super) from_digest: u64,
    pub(super) labels: Vec<String>,
    pub(super) sigs: Vec<String>,
    pub(super) step: u64,
}

/// Schema-inspired grounded world model for Tier-1 CUA loops:
/// - semantic state hashing (strips volatile view/ref/row numbers)
/// - auto-diffing (`+added` / `-removed` lines) between consecutive observations
/// - append-only transition timeline + surprise counterexamples
/// - per-state dead-action banning (no-op and cycle-causing actions are removed from candidates)
pub(super) struct WorldModel {
    pub(super) last_digest: Option<u64>,
    pub(super) prev_lines: HashSet<String>,
    pub(super) state_visits: HashMap<u64, u32>,
    pub(super) banned_here: HashMap<u64, HashSet<String>>,
    pub(super) pending: Option<PendingAction>,
    pub(super) timeline: Vec<Value>,
    pub(super) surprises: Vec<String>,
    pub(super) cycles_seen: u32,
}

impl WorldModel {
    pub(super) fn new() -> Self {
        Self {
            last_digest: None,
            prev_lines: HashSet::new(),
            state_visits: HashMap::new(),
            banned_here: HashMap::new(),
            pending: None,
            timeline: Vec::new(),
            surprises: Vec::new(),
            cycles_seen: 0,
        }
    }

    pub(super) fn record_surprise(&mut self, msg: String) {
        if self.surprises.len() >= 16 {
            self.surprises.remove(0);
        }
        self.surprises.push(msg);
    }

    pub(super) fn record_pending_action(
        &mut self,
        from_digest: u64,
        labels: Vec<String>,
        sigs: Vec<String>,
        step: u64,
    ) {
        self.pending = Some(PendingAction {
            from_digest,
            labels,
            sigs,
            step,
        });
    }

    pub(super) fn observe(&mut self, app: &str, window: &str, safe_text: &str) -> WorldObservation {
        let lines = canonical_state_lines(safe_text);
        let mut sorted: Vec<&String> = lines.iter().collect();
        sorted.sort();
        let mut h = DefaultHasher::new();
        app.hash(&mut h);
        window.hash(&mut h);
        for l in &sorted {
            l.hash(&mut h);
        }
        let digest = h.finish();

        let screen_changed = self.last_digest.is_none_or(|prev| prev != digest);
        let visit_count = {
            let entry = self.state_visits.entry(digest).or_insert(0);
            *entry += 1;
            *entry
        };
        let revisited = self.last_digest.is_some() && screen_changed && visit_count >= 2;
        if revisited {
            self.cycles_seen += 1;
        }

        let added: Vec<String> = if self.last_digest.is_some() {
            lines
                .difference(&self.prev_lines)
                .take(10)
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let removed: Vec<String> = if self.last_digest.is_some() {
            self.prev_lines
                .difference(&lines)
                .take(10)
                .cloned()
                .collect()
        } else {
            Vec::new()
        };

        let mut had_prior_action = false;
        if let Some(prev) = self.pending.take() {
            had_prior_action = true;
            let mut surprise: Option<String> = None;
            if !screen_changed {
                // Action had zero semantic effect on this state: ban it on `from_digest`!
                let ban_set = self.banned_here.entry(prev.from_digest).or_default();
                for sig in &prev.sigs {
                    ban_set.insert(sig.clone());
                }
                let msg = format!(
                    "NO_OP: {:?} produced no screen change and is now banned on this state",
                    prev.labels
                );
                self.record_surprise(msg.clone());
                surprise = Some(msg);
            } else if revisited {
                // Action returned us to an already-visited state (A->B->A oscillation!):
                // ban this action on `from_digest` so we break cycles cleanly.
                let ban_set = self.banned_here.entry(prev.from_digest).or_default();
                for sig in &prev.sigs {
                    ban_set.insert(sig.clone());
                }
                let msg = format!(
                    "CYCLE: {:?} returned to a previously visited state (visit #{visit_count}) and is now banned from its origin state",
                    prev.labels
                );
                self.record_surprise(msg.clone());
                surprise = Some(msg);
            }
            self.timeline.push(json!({
                "step": prev.step,
                "from": format!("{:x}", prev.from_digest & 0xffff),
                "to": format!("{:x}", digest & 0xffff),
                "actions": prev.labels,
                "changed": screen_changed,
                "revisited": revisited,
                "added": added.iter().take(4).cloned().collect::<Vec<_>>(),
                "surprise": surprise
            }));
        }

        self.last_digest = Some(digest);
        self.prev_lines = lines;

        WorldObservation {
            digest,
            screen_changed,
            revisited,
            visit_count,
            had_prior_action,
            diff: json!({
                "changed": screen_changed,
                "added": added,
                "removed": removed
            }),
        }
    }

    pub(super) fn filter_banned(&self, digest: u64, candidates: &mut ActionCandidates) -> Vec<String> {
        let Some(banned) = self.banned_here.get(&digest) else {
            return Vec::new();
        };
        if banned.is_empty() {
            return Vec::new();
        }
        let mut removed_keys = Vec::new();
        for (key, label) in &candidates.labels {
            if banned.contains(&canonical_action_sig(label)) {
                removed_keys.push(key.clone());
            }
        }
        if let Some(obj) = candidates.criteria.as_object_mut() {
            for k in &removed_keys {
                obj.remove(k);
                candidates.payloads.remove(k);
            }
        }
        let mut list: Vec<String> = banned.iter().cloned().collect();
        list.sort();
        list
    }

    pub(super) fn recent_surprises(&self, n: usize) -> Vec<String> {
        self.surprises
            .iter()
            .rev()
            .take(n)
            .rev()
            .cloned()
            .collect()
    }

    pub(super) fn recent_timeline(&self, n: usize) -> Vec<Value> {
        self.timeline
            .iter()
            .rev()
            .take(n)
            .rev()
            .cloned()
            .collect()
    }

    pub(super) fn export_trace(&self) -> Value {
        json!({
            "uniqueStates": self.state_visits.len(),
            "cycles": self.cycles_seen,
            "surprises": self.surprises,
            "bannedStates": self.banned_here.len(),
            "timeline": self.timeline
        })
    }
}

/// Strip volatile frame/view/ref/row counters so identical screens across ticks
/// produce identical semantic lines and digests.
pub(super) fn canonical_state_lines(safe_text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    for raw in safe_text.lines() {
        let t = raw.trim();
        if t.is_empty()
            || t.starts_with("Current view ")
            || t.starts_with("Partial accessibility context")
            || t.starts_with("Showing the frontmost window")
        {
            continue;
        }
        let mut cleaned = strip_leading_row_index(t);
        // Strip volatile Ardia `ref=eN` and `focused` attributes inside bracket lists
        // (e.g. `[focused, ref=e5]`, `[level=1, ref=e3]`, `[ref=e5]`) so no-op clicks
        // that merely move focus don't look like semantic screen progress.
        cleaned = strip_ref_and_focused(&cleaned);
        let norm = cleaned.trim().to_string();
        if !norm.is_empty() && !is_clock_like_text(&norm) {
            out.insert(norm);
        }
    }
    out
}

/// Clock-ignoring adaptive settle filter (BUADive settle.rs): returns true for
/// ticking clocks, media timestamps (`04:19 / 12:00`, `1:05 PM`), or pure timer
/// counters so unchanged-screen & death-loop detectors ignore them.
pub(super) fn is_clock_like_text(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() || t.len() > 28 {
        return false;
    }
    let stripped = t
        .to_ascii_lowercase()
        .replace("am", "")
        .replace("pm", "")
        .replace('/', " ")
        .replace('-', " ");
    let parts: Vec<&str> = stripped.split_whitespace().collect();
    if parts.is_empty() {
        return false;
    }
    let mut saw_colon = false;
    for part in parts {
        if !part.contains(':') {
            return false;
        }
        saw_colon = true;
        let segs: Vec<&str> = part.split(':').collect();
        if !(2..=3).contains(&segs.len()) {
            return false;
        }
        if segs
            .iter()
            .any(|seg| seg.is_empty() || seg.len() > 2 || !seg.chars().all(|c| c.is_ascii_digit()))
        {
            return false;
        }
    }
    saw_colon
}

/// Target-resolved consequential action classifier (BUADive consent.rs):
/// checks the resolved button label, Enter/Cmd+Enter inside message/compose fields,
/// and non-web URL schemes so opaque action IDs never silently send, buy, or delete.
pub(super) fn resolve_consequential_target(payload: &Value, label: &str, safe_text: &str) -> Option<String> {
    let low_label = label.to_ascii_lowercase();
    let payload_str = payload.to_string().to_ascii_lowercase();

    // 1. Non-web URI schemes on navigation/open actions
    if let Some(url) = payload["url"].as_str().or_else(|| payload["open_url"].as_str()) {
        let ul = url.trim().to_ascii_lowercase();
        if ul.contains(':') && !ul.starts_with("https://") && !ul.starts_with("http://") {
            return Some(format!("non-web URL '{}'", truncate_chars(url, 48)));
        }
    }

    // 2. Explicit consequential click/toggle target labels
    const CONSEQUENTIAL_WORDS: &[&str] = &[
        "send", "post", "publish", "tweet", "buy", "pay", "purchase", "checkout",
        "place order", "confirm payment", "transfer", "delete", "erase", "remove permanently",
        "empty trash", "unsubscribe", "submit order", "merge pull request",
    ];
    if low_label.starts_with("click ") || low_label.starts_with("press ") || low_label.starts_with("toggle ") {
        for kw in CONSEQUENTIAL_WORDS {
            let quoted = format!("\"{kw}\"");
            if low_label.contains(&quoted)
                || low_label.contains(&format!("\"{kw} "))
                || low_label.contains(&format!(" {kw}\""))
            {
                return Some(label.to_owned());
            }
        }
    }

    // 3. Pressing Enter / Cmd+Enter or typing '\n' while focused inside a message/compose box
    let is_enter = payload_str.contains("\"return\"")
        || payload_str.contains("\"enter\"")
        || payload["text"].as_str().is_some_and(|t| t.contains('\n'));
    if is_enter {
        let screen_low = safe_text.to_ascii_lowercase();
        let in_message_box = [
            "message", "compose", "reply to", "write a comment", "send a message", "new email",
        ]
        .iter()
        .any(|m| screen_low.contains(m) && (screen_low.contains("focused") || low_label.contains(m)));
        if in_message_box {
            return Some("submit message field (Enter)".into());
        }
    }
    None
}

pub(super) fn is_navigation_action(payload: &Value, label: &str) -> bool {
    let low = label.to_ascii_lowercase();
    payload.get("url").is_some()
        || low.contains("open_url")
        || low.contains("navigate")
        || low.contains("axlink")
        || low.contains(" link ")
        || low.contains("\"next")
        || low.contains("\"continue\"")
}

pub(super) struct ParsedAgendaSteer {
    pub(super) is_scratch: bool,
    pub(super) is_queue_prefix: bool,
    pub(super) is_course_correct: bool,
    pub(super) is_destructive: bool,
    pub(super) extracted: String,
}

pub(super) fn parse_agenda_steer(utterance: &str) -> ParsedAgendaSteer {
    let raw = utterance.trim();
    let low = raw.to_ascii_lowercase();
    let is_scratch = matches!(
        low.trim_end_matches(['.', '!', '?']),
        "scratch that" | "never mind" | "nevermind" | "drop that" | "cancel that" | "forget it"
    );
    for pref in [
        "after that, ",
        "after that ",
        "when you're done, ",
        "when you're done ",
        "queue this: ",
        "queue this ",
    ] {
        if low.starts_with(pref) {
            let rest = raw[pref.len()..].trim().to_owned();
            return ParsedAgendaSteer {
                is_scratch: false,
                is_queue_prefix: !rest.is_empty(),
                is_course_correct: false,
                is_destructive: has_destructive_hint(&rest),
                extracted: rest,
            };
        }
    }
    for pref in [
        "actually, ",
        "actually ",
        "instead, ",
        "instead ",
        "make it ",
        "wait, ",
        "wait ",
        "hold on, ",
        "hold on ",
        "no, ",
    ] {
        if low.starts_with(pref) {
            let rest = raw[pref.len()..].trim().to_owned();
            return ParsedAgendaSteer {
                is_scratch: false,
                is_queue_prefix: false,
                is_course_correct: !rest.is_empty(),
                is_destructive: has_destructive_hint(&rest),
                extracted: rest,
            };
        }
    }
    ParsedAgendaSteer {
        is_scratch,
        is_queue_prefix: false,
        is_course_correct: false,
        is_destructive: has_destructive_hint(raw),
        extracted: raw.to_owned(),
    }
}

pub(super) fn is_pointer_question(utterance: &str) -> bool {
    let low = utterance.trim().to_ascii_lowercase();
    [
        "what does this mean",
        "under my cursor",
        "under the cursor",
        "pointing at",
        "what's here",
        "what is here",
    ]
    .iter()
    .any(|p| low.contains(p))
}

pub(super) fn parse_body_cursor(body: &Value) -> Option<(i32, i32)> {
    let arr = body.get("cursor")?.as_array()?;
    if arr.len() < 2 {
        return None;
    }
    let x = arr[0].as_f64()?.round() as i32;
    let y = arr[1].as_f64()?.round() as i32;
    Some((x, y))
}

#[cfg(target_os = "macos")]
pub(super) fn get_macos_cursor_xy() -> Option<(i32, i32)> {
    #[repr(C)]
    #[derive(Copy, Clone)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *const std::ffi::c_void;
        fn CGEventGetLocation(event: *const std::ffi::c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const std::ffi::c_void);
    }
    unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if ev.is_null() {
            return None;
        }
        let pt = CGEventGetLocation(ev);
        CFRelease(ev);
        Some((pt.x.round() as i32, pt.y.round() as i32))
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn get_macos_cursor_xy() -> Option<(i32, i32)> {
    None
}

pub(super) fn parse_lsappinfo_name(raw: &str) -> Option<String> {
    let first = raw.lines().next()?.trim();
    if let Some(rest) = first.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            let name = rest[..end].trim();
            if !name.is_empty() {
                return Some(name.to_owned());
            }
        }
    }
    None
}

pub(super) async fn frontmost_app_macos() -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    // Use LaunchServices `lsappinfo` (~9ms, zero AppleEvents/System Events TCC hang).
    let front = timeout(
        Duration::from_millis(500),
        Command::new("/usr/bin/lsappinfo")
            .arg("front")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !front.status.success() {
        return None;
    }
    let asn = String::from_utf8_lossy(&front.stdout).trim().to_owned();
    if asn.is_empty() {
        return None;
    }
    let info = timeout(
        Duration::from_millis(500),
        Command::new("/usr/bin/lsappinfo")
            .args(["info", "-only", "name", &asn])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !info.status.success() {
        return None;
    }
    parse_lsappinfo_name(&String::from_utf8_lossy(&info.stdout))
}

pub(super) async fn crop_image_with_sips(
    src: &Path,
    dest: &Path,
    top: i32,
    left: i32,
    height: i32,
    width: i32,
) -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    let h_s = height.to_string();
    let w_s = width.to_string();
    let t_s = top.to_string();
    let l_s = left.to_string();
    let out = timeout(
        Duration::from_millis(1200),
        Command::new("/usr/bin/sips")
            .args(["-c", &h_s, &w_s, "--cropOffset", &t_s, &l_s])
            .arg(src)
            .args(["-s", "format", "jpeg", "--out"])
            .arg(dest)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status(),
    )
    .await;
    matches!(out, Ok(Ok(st)) if st.success()) && dest.is_file()
}

pub(super) fn strip_ref_and_focused(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(lb) = rest.find('[') {
        out.push_str(&rest[..lb]);
        if let Some(rel_rb) = rest[lb + 1..].find(']') {
            let inside = &rest[lb + 1..lb + 1 + rel_rb];
            let kept: Vec<&str> = inside
                .split(',')
                .map(str::trim)
                .filter(|part| {
                    !part.is_empty()
                        && *part != "focused"
                        && !part.starts_with("ref=e")
                })
                .collect();
            if !kept.is_empty() {
                out.push('[');
                out.push_str(&kept.join(", "));
                out.push(']');
            }
            rest = &rest[lb + 1 + rel_rb + 1..];
        } else {
            out.push_str(&rest[lb..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) fn strip_bracket_token(s: &str, prefix: &str, end_ch: char) -> String {
    let mut res = s.to_string();
    while let Some(pos) = res.find(prefix) {
        if let Some(rel_end) = res[pos..].find(end_ch) {
            let end = pos + rel_end + 1;
            res.replace_range(pos..end, "");
        } else {
            break;
        }
    }
    res
}

pub(super) fn strip_leading_row_index(s: &str) -> String {
    // Turn `- [14] AXButton "1"` into `- AXButton "1"` so row renumbering doesn't break state equality.
    if let Some(lb) = s.find('[') {
        if let Some(rel_rb) = s[lb + 1..].find(']') {
            let inner = &s[lb + 1..lb + 1 + rel_rb];
            if !inner.is_empty() && inner.bytes().all(|b| b.is_ascii_digit()) {
                let mut res = s.to_string();
                res.replace_range(lb..=lb + 1 + rel_rb, "");
                return res;
            }
        }
    }
    s.to_string()
}

pub(super) fn canonical_action_sig(label: &str) -> String {
    // Strip volatile `(@e169)` or `[row 14]` suffixes so banning works even after DOM ref renumbering.
    let mut s = strip_bracket_token(label, "[row ", ']');
    s = strip_bracket_token(&s, "(@e", ')');
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) fn parse_window_center(text: &str, max_width: u64) -> (u64, u64) {
    if let Some(v) = parse_window_json(text) {
        if let Some(obj) = v.as_object() {
            if let Some((_, win)) = obj.iter().next() {
                let w = win["bounds"]["width"].as_f64().unwrap_or(800.0).max(100.0);
                let h = win["bounds"]["height"].as_f64().unwrap_or(600.0).max(100.0);
                let scale = if w > max_width as f64 {
                    max_width as f64 / w
                } else {
                    1.0
                };
                let sw = (w * scale).max(60.0);
                let sh = (h * scale).max(60.0);
                let cx = ((sw / 2.0) as u64).min((sw as u64).saturating_sub(2));
                let cy = ((sh / 2.0) as u64).min((sh as u64).saturating_sub(2));
                return (cx.max(20), cy.max(20));
            }
        }
    }
    (320, 240)
}

/// Extract all quoted values along with their surrounding prompt context so multi-field
/// forms (`Project Name "Apollo" and Owner Email "tom@reflex.dev"`) match each value to
/// its corresponding input field cleanly.
pub(super) fn extract_goal_quoted_pairs(goal: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    let bytes = goal.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' || b == b'\'' {
            let q = b;
            let start = i + 1;
            let mut end = start;
            while end < bytes.len() && bytes[end] != q {
                end += 1;
            }
            if end < bytes.len() {
                let val = goal[start..end].trim();
                if !val.is_empty() && val.len() <= 160 {
                    // Capture up to 40 chars before and after the quote as field hint context.
                    let ctx_start = goal[..i]
                        .char_indices()
                        .rev()
                        .nth(40)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    let ctx_end = goal[end + 1..]
                        .char_indices()
                        .nth(40)
                        .map(|(idx, _)| end + 1 + idx)
                        .unwrap_or(goal.len());
                    let ctx = format!(
                        "{} {}",
                        goal[ctx_start..i].to_ascii_lowercase(),
                        goal[end + 1..ctx_end].to_ascii_lowercase()
                    );
                    pairs.push((ctx, val.to_string()));
                }
                i = end + 1;
                continue;
            }
        }
        i += 1;
    }
    pairs
}

pub(super) fn match_goal_value_for_field(goal: &str, field_name: &str) -> Option<String> {
    let pairs = extract_goal_quoted_pairs(goal);
    if pairs.is_empty() {
        return extract_goal_input_text(goal);
    }
    if pairs.len() == 1 {
        return Some(pairs[0].1.clone());
    }
    let field_tokens: Vec<String> = field_name
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| t.len() >= 2)
        .map(str::to_string)
        .collect();
    let mut best: Option<(usize, &str)> = None;
    for (ctx, val) in &pairs {
        let mut score = 0usize;
        for tok in &field_tokens {
            if ctx.contains(tok) {
                score += tok.len();
            }
        }
        // Bonus: email-looking value matches email field strongly.
        if field_tokens.iter().any(|t| t == "email") && val.contains('@') {
            score += 20;
        }
        if score > best.map(|(s, _)| s).unwrap_or(0) {
            best = Some((score, val.as_str()));
        }
    }
    best.map(|(_, v)| v.to_string())
        .or_else(|| Some(pairs[0].1.clone()))
}

pub(super) fn extract_goal_input_text(goal: &str) -> Option<String> {
    // 1. Prefer explicitly quoted text ("..." or '...').
    for quote in ['"', '\''] {
        if let Some(s) = goal.find(quote) {
            let rest = &goal[s + 1..];
            if let Some(e) = rest.find(quote) {
                let inner = rest[..e].trim();
                if !inner.is_empty() && inner.len() <= 160 {
                    return Some(inner.to_string());
                }
            }
        }
    }
    // 2. Otherwise match "type <text>", "enter <text>", "search for <text>", "filter by <text>",
    //    "set <field> to <val>", "change <field> to <val>".
    let low = goal.to_ascii_lowercase();
    for marker in [
        "type ",
        "enter ",
        "search for ",
        "filter by ",
        "filter for ",
        "fill in ",
        "input ",
        "reply ",
        "comment ",
        " to ",
    ] {
        if marker == " to "
            && !(low.contains("change ")
                || low.contains("set ")
                || low.contains("switch ")
                || low.contains("rename "))
        {
            continue;
        }
        if let Some(idx) = low.find(marker) {
            let tail = goal[idx + marker.len()..].trim();
            let tail_low = tail.to_ascii_lowercase();
            let stop = [" into ", " in the ", " in ardia", " and ", " then "]
                .iter()
                .filter_map(|sep| tail_low.find(sep))
                .min()
                .unwrap_or(tail.len());
            let clean = tail[..stop].trim().trim_matches(|c: char| matches!(c, '.' | ',' | '!'));
            if !clean.is_empty() && clean.len() <= 120 {
                return Some(clean.to_string());
            }
        }
    }
    None
}

pub(super) fn normalize_control_tokens(raw: &str) -> Vec<String> {
    raw.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

pub(super) fn goal_search_tokens(goal: &str) -> Vec<String> {
    const STOP: &[&str] = &[
        "click", "tap", "press", "select", "hit", "open", "on", "the", "a", "an", "in", "at",
        "to", "of", "for", "my", "this", "that", "sidebar", "left", "right", "top", "bottom",
        "button", "tab", "link", "item", "icon", "menu", "channel", "option", "please", "now",
    ];
    normalize_control_tokens(goal)
        .into_iter()
        .filter(|t| t.len() >= 2 && !STOP.contains(&t.as_str()))
        .collect()
}

pub(super) fn goal_relevance_score(label: &str, role: &str, goal_tokens: &[String]) -> u32 {
    if goal_tokens.is_empty() || label.trim().is_empty() {
        return 0;
    }
    let ctrl_tokens = normalize_control_tokens(label);
    if ctrl_tokens.is_empty() {
        return 0;
    }
    let mut score: u32 = 0;
    let ctrl_joined = ctrl_tokens.join(" ");
    let goal_joined = goal_tokens.join(" ");
    if ctrl_joined == goal_joined {
        score += 1000;
    } else if ctrl_tokens.len() >= goal_tokens.len()
        && ctrl_tokens
            .windows(goal_tokens.len())
            .any(|w| w == goal_tokens)
    {
        score += 850;
    } else {
        let mut matched = 0u32;
        for gt in goal_tokens {
            if ctrl_tokens.iter().any(|ct| ct == gt) {
                matched += 1;
            } else if gt.len() >= 4
                && ctrl_tokens
                    .iter()
                    .any(|ct| ct.starts_with(gt.as_str()) || gt.starts_with(ct.as_str()))
            {
                matched += 1;
            }
        }
        if matched > 0 {
            score += matched * 150;
            if matched as usize == goal_tokens.len() {
                score += 300;
            }
        }
    }
    if score > 0 {
        let is_primary = matches!(
            role,
            "button"
                | "link"
                | "tab"
                | "treeitem"
                | "listitem"
                | "menuitem"
                | "AXButton"
                | "AXLink"
                | "AXMenuItem"
                | "AXRadioButton"
                | "AXCheckBox"
        );
        if is_primary {
            score += 25;
        }
    }
    score
}

pub(super) fn titles_overlap(a: &str, b: &str) -> bool {
    let ta: HashSet<String> = normalize_control_tokens(a)
        .into_iter()
        .filter(|t| t.len() >= 3 && t != "ardia" && t != "window")
        .collect();
    let tb: HashSet<String> = normalize_control_tokens(b)
        .into_iter()
        .filter(|t| t.len() >= 3 && t != "ardia" && t != "window")
        .collect();
    if ta.is_empty() || tb.is_empty() {
        return true;
    }
    ta.intersection(&tb).next().is_some()
}

pub(super) fn has_goal_match_in_ardia_refs(
    refs: &serde_json::Map<String, Value>,
    goal: &str,
) -> bool {
    let gtoks = goal_search_tokens(goal);
    if gtoks.is_empty() {
        return !refs.is_empty();
    }
    refs.values().any(|meta| {
        let role = meta["role"].as_str().unwrap_or("");
        let name = meta["name"].as_str().unwrap_or("");
        goal_relevance_score(name, role, &gtoks) >= 150
    })
}

pub(super) fn parse_live_row(line: &str) -> Option<(u64, String, String)> {
    let lb = line.find('[')?;
    let rb = line[lb + 1..].find(']')? + lb + 1;
    let row: u64 = line[lb + 1..rb].trim().parse().ok()?;
    let after = line[rb + 1..].trim();
    let role = after.split_whitespace().next()?.to_string();
    // Skip pure layout containers unless they have a quoted label.
    let label = extract_control_label(after).unwrap_or_else(|| {
        // Check `= "..."` or `(description)`
        if let (Some(lp), Some(rp)) = (after.find('('), after.find(')')) {
            if rp > lp + 1 {
                return after[lp + 1..rp].trim().to_string();
            }
        }
        String::new()
    });
    if label.is_empty()
        && !matches!(
            role.as_str(),
            "AXTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox"
        )
    {
        return None;
    }
    // Always skip pure chrome/scroll containers, but keep labeled AXStaticText /
    // AXGroup / AXRow / AXCell because Electron & web apps (Discord, Slack, Notion)
    // expose clickable sidebar channels and rows with those roles!
    if matches!(
        role.as_str(),
        "AXWindow" | "AXOutline" | "AXScrollArea" | "AXSplitGroup"
    ) {
        return None;
    }
    Some((row, role, label))
}

pub(super) fn extract_first_static_title(text: &str) -> Option<String> {
    for line in text.lines() {
        if let Some(idx) = line.find("AXStaticText = ") {
            if let Some(label) = extract_control_label(&line[idx..]) {
                if label.len() >= 3 {
                    return Some(label);
                }
            }
        }
    }
    None
}

pub(super) fn build_ardia_candidates(
    refs: &serde_json::Map<String, Value>,
    goal: &str,
    watch_only: bool,
) -> ActionCandidates {
    let mut criteria = serde_json::Map::new();
    let mut payloads = HashMap::new();
    let mut labels = HashMap::new();
    criteria.insert(
        "wait".into(),
        json!("Wait for the page to finish loading or updating without clicking"),
    );
    criteria.insert(
        "escalate".into(),
        json!("Escalate to a full agent because the page is ambiguous or requires writing"),
    );
    if watch_only {
        return ActionCandidates {
            criteria: Value::Object(criteria),
            payloads,
            labels,
        };
    }

    criteria.insert("scroll_down".into(), json!("Scroll down the page"));
    payloads.insert("scroll_down".into(), json!(["scroll", "down", "500"]));
    labels.insert("scroll_down".into(), "scroll down".into());

    criteria.insert("scroll_up".into(), json!("Scroll up the page"));
    payloads.insert("scroll_up".into(), json!(["scroll", "up", "500"]));
    labels.insert("scroll_up".into(), "scroll up".into());

    criteria.insert("press_enter".into(), json!("Press Enter"));
    payloads.insert("press_enter".into(), json!(["press", "Enter"]));
    labels.insert("press_enter".into(), "press Enter".into());

    criteria.insert("press_escape".into(), json!("Press Escape to dismiss a modal or popup"));
    payloads.insert("press_escape".into(), json!(["press", "Escape"]));
    labels.insert("press_escape".into(), "press Escape".into());

    // Dynamic hotkey/key candidates parsed directly from the user's goal (zero static templates).
    for (idx, (ardia_key, _, label)) in extract_goal_hotkeys(goal).into_iter().enumerate() {
        let key = format!("hotkey_dyn_{idx}");
        criteria.insert(key.clone(), json!(label));
        payloads.insert(key.clone(), json!(["press", ardia_key]));
        labels.insert(key, format!("press {ardia_key}"));
    }

    // Score ALL refs across the entire DOM against goal tokens first (never blind-truncate
    // at 44 in lexicographic BTreeMap order on 200+ element apps like Discord/Slack/Notion!).
    let gtoks = goal_search_tokens(goal);
    let mut ranked: Vec<(u32, u64, &String, &Value, &str, &str, bool)> = Vec::new();
    for (ref_id, meta) in refs {
        let role = meta["role"].as_str().unwrap_or("");
        let name = meta["name"].as_str().unwrap_or("").trim();
        let is_input = matches!(role, "textbox" | "searchbox" | "combobox" | "spinbutton");
        let is_primary_clickable = matches!(
            role,
            "button"
                | "link"
                | "tab"
                | "radio"
                | "checkbox"
                | "menuitem"
                | "menuitemcheckbox"
                | "menuitemradio"
                | "option"
                | "switch"
                | "treeitem"
                | "listitem"
                | "row"
                | "gridcell"
                | "heading"
        ) || is_input;
        let score = goal_relevance_score(name, role, &gtoks);
        if !is_primary_clickable && (name.is_empty() || score == 0) {
            continue;
        }
        let ref_num = ref_id
            .trim_start_matches(|c: char| !c.is_ascii_digit())
            .parse::<u64>()
            .unwrap_or(u64::MAX);
        ranked.push((score, ref_num, ref_id, meta, role, name, is_input));
    }
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut count = 0usize;
    for (_score, _ref_num, ref_id, _meta, role, name, is_input) in ranked {
        if count >= 64 {
            break;
        }
        let selector = format!("@{ref_id}");
        let display = if name.is_empty() {
            format!("{role} ({selector})")
        } else {
            format!("{role} \"{name}\" ({selector})")
        };
        if is_input {
            if let Some(txt) = match_goal_value_for_field(goal, name) {
                let fkey = format!("fill_{ref_id}");
                if role == "combobox" {
                    criteria.insert(
                        fkey.clone(),
                        json!(format!("Select \"{txt}\" in {display} dropdown (single-step, preferred over clicking options)")),
                    );
                    payloads.insert(fkey.clone(), json!(["fill", selector, txt]));
                    labels.insert(fkey, format!("select \"{txt}\" -> {display}"));
                } else {
                    criteria.insert(
                        fkey.clone(),
                        json!(format!("Fill \"{txt}\" into {display}")),
                    );
                    payloads.insert(fkey.clone(), json!(["fill", selector, txt]));
                    labels.insert(fkey, format!("fill \"{txt}\" -> {display}"));
                }
                count += 1;
            }
        }
        let ckey = format!("click_{ref_id}");
        criteria.insert(ckey.clone(), json!(format!("Click {display}")));
        payloads.insert(ckey.clone(), json!(["click", format!("@{ref_id}")]));
        labels.insert(ckey, format!("click {display}"));
        count += 1;
    }

    ActionCandidates {
        criteria: Value::Object(criteria),
        payloads,
        labels,
    }
}

pub(super) fn build_action_criteria(
    screen_text: &str,
    goal: &str,
    cx: u64,
    cy: u64,
    watch_only: bool,
) -> ActionCandidates {
    let mut criteria = serde_json::Map::new();
    let mut payloads = HashMap::new();
    let mut labels = HashMap::new();
    criteria.insert(
        "wait".into(),
        json!("Wait for the screen or background progress to finish without clicking"),
    );
    criteria.insert(
        "escalate".into(),
        json!("Escalate to a full coding agent because the screen is ambiguous or requires writing"),
    );
    if watch_only {
        return ActionCandidates {
            criteria: Value::Object(criteria),
            payloads,
            labels,
        };
    }

    criteria.insert("scroll_down".into(), json!("Scroll down the active window"));
    payloads.insert(
        "scroll_down".into(),
        json!({"scroll": {"x": cx, "y": cy, "direction": "down", "amount": 5}}),
    );
    labels.insert("scroll_down".into(), "scroll down".into());

    criteria.insert("scroll_up".into(), json!("Scroll up the active window"));
    payloads.insert(
        "scroll_up".into(),
        json!({"scroll": {"x": cx, "y": cy, "direction": "up", "amount": 5}}),
    );
    labels.insert("scroll_up".into(), "scroll up".into());

    criteria.insert("press_enter".into(), json!("Press Enter / Return"));
    payloads.insert("press_enter".into(), json!({"key": "enter"}));
    labels.insert("press_enter".into(), "press enter".into());

    criteria.insert("press_escape".into(), json!("Press Escape to dismiss"));
    payloads.insert("press_escape".into(), json!({"key": "escape"}));
    labels.insert("press_escape".into(), "press escape".into());

    // Dynamic hotkey/key candidates parsed directly from the user's goal (zero static templates).
    for (idx, (_, native_payload, label)) in extract_goal_hotkeys(goal).into_iter().enumerate() {
        let key = format!("hotkey_dyn_{idx}");
        criteria.insert(key.clone(), json!(label.clone()));
        payloads.insert(key.clone(), native_payload);
        labels.insert(key, label);
    }

    let goal_text = extract_goal_input_text(goal);
    if let Some(ref txt) = goal_text {
        criteria.insert(
            "insert_text".into(),
            json!(format!("Type \"{txt}\" at the currently focused caret/input")),
        );
        payloads.insert("insert_text".into(), json!({"insert": txt}));
        labels.insert("insert_text".into(), format!("insert \"{txt}\""));
    }

    // Score ALL row-indexed controls from `cua-driver` live output against `goal`
    // first so deep sidebar items (e.g. Discord row #140 "🎯 • project-talk") are
    // NEVER truncated away by an arbitrary top-44 cutoff!
    let gtoks = goal_search_tokens(goal);
    let mut ranked_rows: Vec<(u32, usize, u64, String, String)> = Vec::new();
    for (idx, line) in screen_text.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.len() < 4 || trimmed.len() > 260 {
            continue;
        }
        if let Some((row, role, label)) = parse_live_row(trimmed) {
            let is_soft_role = matches!(role.as_str(), "AXStaticText" | "AXGroup" | "AXRow");
            let score = goal_relevance_score(&label, &role, &gtoks);
            // Keep labeled AXStaticText / AXGroup / AXRow ONLY when they match a goal
            // token (so non-matching prose doesn't crowd out real buttons, while
            // Electron/Discord channels matching the user's request jump straight to #1!).
            if is_soft_role && score == 0 {
                continue;
            }
            ranked_rows.push((score, idx, row, role, label));
        }
    }
    ranked_rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut count = 0usize;
    for (_score, _idx, row, role, label) in ranked_rows {
        if count >= 64 {
            break;
        }
        let is_input = matches!(
            role.as_str(),
            "AXTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox"
        );
        let display = if label.is_empty() {
            format!("{role} [row {row}]")
        } else {
            format!("{role} \"{label}\" [row {row}]")
        };
        if is_input {
            if let Some(txt) = match_goal_value_for_field(goal, &label) {
                let tkey = format!("type_r{row}");
                criteria.insert(
                    tkey.clone(),
                    json!(format!("Type \"{txt}\" into {display}")),
                );
                payloads.insert(tkey.clone(), json!({"type": {"row": row, "value": txt}}));
                labels.insert(tkey, format!("type \"{txt}\" -> {display}"));
                count += 1;
            }
        }
        let key = format!("click_r{row}");
        criteria.insert(key.clone(), json!(format!("Click {display}")));
        payloads.insert(key.clone(), json!({"click": {"row": row}}));
        labels.insert(key, format!("click {display}"));
        count += 1;
    }

    ActionCandidates {
        criteria: Value::Object(criteria),
        payloads,
        labels,
    }
}

pub(super) fn extract_control_label(line: &str) -> Option<String> {
    let start = line.find('"')?;
    let rest = &line[start + 1..];
    let end = rest.find('"')?;
    let label = rest[..end].trim();
    if label.is_empty() || label.len() > 64 {
        return None;
    }
    Some(label.to_string())
}

pub(super) fn extract_mcp_text(result: &Value) -> String {
    result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| b["type"] == "text")
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn extract_mcp_image(result: &Value) -> Option<(String, String)> {
    result["content"].as_array()?.iter().rev().find_map(|b| {
        if b["type"] == "image" {
            Some((
                b["data"].as_str()?.to_string(),
                b["mimeType"].as_str().unwrap_or("image/jpeg").to_string(),
            ))
        } else {
            None
        }
    })
}

pub(super) fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

