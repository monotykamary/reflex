// Agy's visual diff may contain both wrapped lines and omitted regions.
// Preserve the original gutter when deciding if the full edit is visible.
use super::*;
use gdp_wired_macros::gdp_fun;
use reflex_policies::{Diff, DiffInput};
use regex::Regex;
use std::sync::LazyLock;

gdp_fun! {
    pub fn AgyMenu {
        inputs {
            focused: Bool,
            once: Bool,
            cancel: Bool,
            complete: Bool,
            draft: Bool,
            run: Bool,
            edit: Bool
        }
        returns {
            actionable: bool = focused && once && cancel && complete && !draft && (run || edit),
            concrete: bool = focused && once && cancel && !draft && (run || edit)
        }
        law single("never choose a persistent grant") {
            out.concrete => (focused && once && cancel)
        }
        law complete_action("truncated or drafted prompts never auto-act") {
            (draft || !complete) => !out.actionable
        }
        law explicit("only explicit run or edit prompts qualify") {
            out.concrete => (run || edit)
        }
    }
}

pub(super) struct Menu {
    pub command: String,
    pub reason: String,
    pub reject: String,
    pub tool: &'static str,
    pub edit: bool,
    pub run: bool,
    pub focused: bool,
    pub choices: bool,
    pub create: Option<String>,
    pub clipped: bool,
    pub active_prompt: String,
    pub has_footer: bool,
}

fn is_rule(line: &str) -> bool {
    let t = line.trim();
    t.chars().count() >= 4 && t.chars().all(|c| matches!(c, '─' | '━' | '═'))
}

fn is_nav_line(line: &str) -> bool {
    line.trim().to_ascii_lowercase().starts_with("↑/↓ navigate")
}

fn is_inline_nav_footer(line: &str) -> bool {
    let low = line.trim().to_ascii_lowercase();
    low.starts_with("↑/↓ navigate")
        && (low.contains("esc deny")
            || low.contains("esc dismiss")
            || low.contains("esc to cancel")
            || low.contains("esc cancel"))
}

fn is_footer_chrome(line: &str) -> bool {
    let t = line.trim();
    let low = t.to_ascii_lowercase();
    is_rule(t)
        || low.starts_with("esc to cancel")
        || low.starts_with("? for shortcuts")
        || t.starts_with("● Agent(")
}

fn has_footer(raw_lines: &[&str], after: &[usize]) -> bool {
    if after.is_empty() || after.len() > 4 {
        return false;
    }
    let first = raw_lines[after[0]].trim();
    if !is_nav_line(first) {
        return false;
    }
    if is_inline_nav_footer(first) {
        return after[1..].iter().all(|&i| is_footer_chrome(raw_lines[i]));
    }
    if after.len() < 2 {
        return false;
    }
    let last = raw_lines[*after.last().unwrap()].trim().to_ascii_lowercase();
    last.starts_with("esc to cancel")
}

fn has_draft(raw_lines: &[&str], after: &[usize]) -> bool {
    after.iter().any(|&i| {
        let lower = raw_lines[i].to_ascii_lowercase();
        lower.contains("send or clear your message")
            || lower.contains("ctrl+s to stash")
            || lower.contains("ctrl+enter to send now")
    })
}

fn strip_option_prefix(line: &str) -> Option<(bool, &str, &str)> {
    let t = line.trim();
    let (marked, rest) = if let Some(r) = t.strip_prefix('>') {
        (true, r.trim_start())
    } else {
        (false, t)
    };
    let mut chars = rest.chars();
    let key = chars.next()?;
    if !('1'..='9').contains(&key) {
        return None;
    }
    let sep = chars.next()?;
    if !matches!(sep, '.' | ')') {
        return None;
    }
    let after = chars.as_str();
    let label = after.strip_prefix(char::is_whitespace)?.trim();
    Some((marked, &rest[..1], label))
}

fn extract_reason(raw_lines: &[&str], rule_idx: Option<usize>, stop_idx: usize) -> String {
    let start = rule_idx.map_or_else(|| stop_idx.saturating_sub(12), |r| r + 1);
    let mut reason = Vec::new();
    let mut in_reason = false;
    for &line in &raw_lines[start..stop_idx] {
        let t = line.trim();
        if t.is_empty() {
            if in_reason {
                break;
            }
            continue;
        }
        if is_rule(t) {
            reason.clear();
            in_reason = false;
            continue;
        }
        let lower = t.to_ascii_lowercase();
        if lower.starts_with("reason:") {
            in_reason = true;
            let rest = t["reason:".len()..].trim();
            if !rest.is_empty() {
                reason.push(rest);
            }
        } else if in_reason {
            reason.push(t);
        }
    }
    reason.join(" ")
}

fn reconstruct_command(cmd_lines: &[&str], rule_width: usize) -> String {
    let mut trimmed_bounds = cmd_lines;
    while trimmed_bounds.first().is_some_and(|l| l.trim().is_empty()) {
        trimmed_bounds = &trimmed_bounds[1..];
    }
    while trimmed_bounds.last().is_some_and(|l| l.trim().is_empty()) {
        trimmed_bounds = &trimmed_bounds[..trimmed_bounds.len() - 1];
    }
    if trimmed_bounds.is_empty() {
        return String::new();
    }
    if trimmed_bounds.len() == 1 {
        return trimmed_bounds[0].trim().to_string();
    }
    let first_indent = trimmed_bounds[0].len() - trimmed_bounds[0].trim_start().len();
    let mut out = trimmed_bounds[0].trim().to_string();
    let mut prev_raw = trimmed_bounds[0];
    let mut prev_was_blank = false;
    for &raw in &trimmed_bounds[1..] {
        let cur_trim = raw.trim();
        if cur_trim.is_empty() {
            if !prev_was_blank {
                out.push('\n');
                prev_was_blank = true;
            }
            continue;
        }
        if prev_was_blank {
            out.push('\n');
            out.push_str(cur_trim);
            prev_raw = raw;
            prev_was_blank = false;
            continue;
        }
        let prev_trim_end = prev_raw.trim_end();
        let prev_trim = prev_trim_end.trim();
        let prev_len = prev_trim_end.chars().count();
        let cur_indent = raw.len() - raw.trim_start().len();
        let first_word_len = cur_trim
            .split_whitespace()
            .next()
            .map_or(0, |w| w.chars().count());
        let is_token_char = |c: char| c.is_ascii_alphanumeric() || "._/~=".contains(c);
        let mid_token_wrap = rule_width >= 40
            && prev_len >= rule_width.saturating_sub(2)
            && !cur_trim.starts_with('-')
            && ((cur_indent == 0 && first_indent > 0)
                || prev_trim.ends_with(['/', ':', '=', '_', '-']))
            && prev_trim.chars().last().is_some_and(|c| is_token_char(c) || c == '-' || c == ':')
            && cur_trim.chars().next().is_some_and(is_token_char);
        let word_wrap = !prev_trim.ends_with('\\')
            && ((cur_indent == 0 && first_indent > 0)
                || (rule_width >= 40
                    && prev_len + 1 + first_word_len > rule_width
                    && cur_indent <= first_indent)
                || cur_trim.starts_with('-')
                || cur_trim.starts_with("&&")
                || cur_trim.starts_with("||")
                || cur_trim.starts_with('|')
                || prev_trim.ends_with("&&")
                || prev_trim.ends_with("||")
                || prev_trim.ends_with('|'));
        if mid_token_wrap {
            out.push_str(cur_trim);
        } else if word_wrap {
            out.push(' ');
            out.push_str(cur_trim);
        } else {
            out.push('\n');
            out.push_str(cur_trim);
        }
        prev_raw = raw;
    }
    out.trim().to_string()
}

fn command_clipped(cmd: &str) -> bool {
    cmd.is_empty()
        || cmd.contains(['…', '⋯'])
        || cmd.to_ascii_lowercase().contains("lines hidden")
        || cmd.to_ascii_lowercase().contains("line hidden")
        || cmd.contains("...")
        || cmd.to_ascii_lowercase().contains("more line")
        || cmd.chars().any(|c| c != '\n' && c.is_control())
}

fn normalize_footer(raw_lines: &[&str], after: &[usize]) -> Vec<String> {
    let mut out = Vec::new();
    for (idx, &line_i) in after.iter().enumerate() {
        let t = raw_lines[line_i].trim();
        let low = t.to_ascii_lowercase();
        if idx + 1 == after.len() && low.starts_with("esc to cancel") {
            out.push("esc to cancel".to_string());
        } else if idx + 1 == after.len() && low.starts_with("? for shortcuts") {
            out.push("? for shortcuts".to_string());
        } else {
            out.push(t.to_string());
        }
    }
    out
}

fn build_active_prompt(
    raw_lines: &[&str],
    block_start: usize,
    opt_last_raw_idx: usize,
    after: &[usize],
) -> String {
    let mut parts: Vec<String> = raw_lines[block_start..=opt_last_raw_idx]
        .iter()
        .map(|l| l.trim_end().to_string())
        .filter(|l| !l.trim().is_empty())
        .collect();
    parts.extend(normalize_footer(raw_lines, after));
    parts.join("\n")
}

fn find_block_start(raw_lines: &[&str], anchor_raw_idx: usize) -> (usize, Option<usize>) {
    let rule = raw_lines[..anchor_raw_idx]
        .iter()
        .enumerate()
        .rev()
        .take(16)
        .find(|(_, l)| is_rule(l))
        .map(|(i, _)| i);
    let Some(r) = rule else {
        return (anchor_raw_idx, None);
    };
    let title = raw_lines[..r]
        .iter()
        .enumerate()
        .rev()
        .find(|(_, l)| !l.trim().is_empty())
        .filter(|(_, l)| {
            let t = l.trim();
            t.len() <= 32
                && !t.contains("ctrl+o to expand")
                && !t.starts_with(['○', '●', '•', '◦', '▸', '⏺'])
        })
        .map(|(i, _)| i);
    (title.unwrap_or(r), Some(r))
}

pub(super) fn parse(screen: &str, pane: &str) -> Option<Menu> {
    let raw_lines: Vec<_> = screen.lines().collect();
    let non_empty: Vec<usize> = raw_lines
        .iter()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
        .map(|(i, _)| i)
        .collect();
    let options = menu_options(screen, pane);
    if options.len() < 2 {
        return None;
    }
    let first = s(&options[0], "label");
    let last = s(options.last()?, "label");
    let last_key = s(options.last()?, "key");
    let opt1_ne_idx = non_empty.iter().rposition(|&i| {
        strip_option_prefix(raw_lines[i])
            .is_some_and(|(_, k, lbl)| k == "1" && lbl == first)
    })?;
    let opt_last_ne_idx = non_empty[opt1_ne_idx + 1..].iter().position(|&i| {
        strip_option_prefix(raw_lines[i])
            .is_some_and(|(_, k, lbl)| k == last_key && lbl == last)
    })? + opt1_ne_idx
        + 1;
    let opt1_raw_idx = non_empty[opt1_ne_idx];
    let opt_last_raw_idx = non_empty[opt_last_ne_idx];
    let has_agy_cursor = non_empty[opt1_ne_idx..=opt_last_ne_idx]
        .iter()
        .any(|&i| raw_lines[i].trim().starts_with("> "));
    if !has_agy_cursor {
        return None;
    }
    let focused_one = raw_lines[opt1_raw_idx].trim().starts_with("> 1.");
    let after = &non_empty[opt_last_ne_idx + 1..];
    let footer = has_footer(&raw_lines, after);
    if has_draft(&raw_lines, after) {
        return None;
    }
    let head_ne_idx = opt1_ne_idx.checked_sub(1)?;
    let head_raw_idx = non_empty[head_ne_idx];
    let head = raw_lines[head_raw_idx].trim();
    let middle_always = options[1..options.len() - 1]
        .iter()
        .all(|o| s(o, "label").starts_with("Yes, and always allow"));

    let mut target = None;
    let mut reason = String::new();
    let mut reject = String::new();
    let mut tool = "Bash";
    let mut run = false;
    let mut edit = false;
    let mut choices = false;
    let block_start;
    let (command, clipped) = match (head, first, last) {
        ("Run this command?", "Yes, run command", "No, cancel") if middle_always => {
            let mut req_idx = None;
            for i in (0..head_raw_idx).rev() {
                let t = raw_lines[i].trim();
                if is_rule(t) {
                    break;
                }
                if t == "Requesting permission for:" || t.starts_with("Requesting permission for: ")
                {
                    req_idx = Some(i);
                    break;
                }
            }
            let req_raw_idx = req_idx?;
            let (start, rule_idx) = find_block_start(&raw_lines, req_raw_idx);
            block_start = start;
            let rule_width = rule_idx
                .map(|r| raw_lines[r].trim().chars().count())
                .unwrap_or_else(|| {
                    raw_lines[block_start..=opt_last_raw_idx]
                        .iter()
                        .map(|l| l.trim_end().chars().count())
                        .max()
                        .unwrap_or_default()
                });
            reason = extract_reason(&raw_lines, rule_idx, req_raw_idx);
            let inline = raw_lines[req_raw_idx]
                .trim()
                .strip_prefix("Requesting permission for:")
                .unwrap_or("")
                .trim();
            let mut cmd_lines: Vec<&str> = Vec::new();
            if !inline.is_empty() {
                cmd_lines.push(inline);
            }
            cmd_lines.extend_from_slice(&raw_lines[req_raw_idx + 1..head_raw_idx]);
            let cmd = reconstruct_command(&cmd_lines, rule_width);
            if cmd.is_empty() {
                return None;
            }
            let is_clipped = command_clipped(&cmd);
            run = true;
            choices = true;
            reject = last_key.to_owned();
            (cmd, is_clipped)
        }
        ("Accept this file edit?", "Yes, accept this change", "No, reject this change")
        | ("Allow creation of this file?", "Yes, allow creation", "No, deny creation")
            if middle_always =>
        {
            let create = head.starts_with("Allow");
            let label = if create {
                "Create file"
            } else {
                "Pending edit"
            };
            let start = raw_lines[..head_raw_idx]
                .iter()
                .rposition(|l| l.trim() == label)?;
            block_start = start;
            let diff_lines: Vec<&str> = raw_lines[start + 1..head_raw_idx]
                .iter()
                .copied()
                .filter(|l| !l.trim().is_empty())
                .collect();
            let (body, complete, new_path) = diff(&diff_lines, create)?;
            target = new_path;
            tool = "edit";
            edit = true;
            choices = true;
            reject = last_key.to_owned();
            (body, !complete)
        }
        (
            "Allow access to this file?" | "Allow access to this directory?",
            "Yes, allow access",
            "No, deny access",
        ) if middle_always => {
            let (start, found_rule) = find_block_start(&raw_lines, head_raw_idx);
            block_start = start;
            let rule_width = found_rule
                .map(|r| raw_lines[r].trim().chars().count())
                .unwrap_or(80);
            let body_start = found_rule.map_or(start + 1, |r| r + 1);
            let mut read_lines: Vec<&str> = Vec::new();
            let mut collecting_read = false;
            let mut has_write = false;
            for &raw in &raw_lines[body_start..head_raw_idx] {
                let t = raw.trim();
                if t.is_empty() {
                    collecting_read = false;
                    continue;
                }
                if let Some(r) = t.strip_prefix("Reason:") {
                    collecting_read = false;
                    let r = r.trim();
                    if !r.is_empty() {
                        reason = r.to_owned();
                    }
                    continue;
                }
                if t.starts_with("Write:") || t.starts_with("Edit:") || t.starts_with("Delete:") {
                    collecting_read = false;
                    has_write = true;
                    continue;
                }
                if let Some(rest) = t
                    .strip_prefix("Read:")
                    .or_else(|| t.strip_prefix("List:"))
                    .or_else(|| t.strip_prefix("Search:"))
                    .or_else(|| t.strip_prefix("Glob:"))
                    .or_else(|| t.strip_prefix("Grep:"))
                {
                    collecting_read = true;
                    read_lines.clear();
                    let rest = rest.trim();
                    if !rest.is_empty() {
                        read_lines.push(rest);
                    }
                    continue;
                }
                if collecting_read {
                    read_lines.push(t);
                }
            }
            if !has_write && !read_lines.is_empty() {
                let path = reconstruct_command(&read_lines, rule_width);
                let is_clipped = path.is_empty() || command_clipped(&path) || path.contains('…');
                tool = "read_file";
                edit = true;
                choices = true;
                reject = last_key.to_owned();
                (format!("read_file {path}"), is_clipped)
            } else {
                let cmd = reconstruct_command(&raw_lines[body_start..head_raw_idx], rule_width);
                tool = "permission";
                let is_clipped = command_clipped(&cmd);
                (cmd, is_clipped)
            }
        }
        _ if head.ends_with('?')
            && first.starts_with("Yes,")
            && !first.to_ascii_lowercase().contains("always")
            && last.starts_with("No,") =>
        {
            let mut req_idx = None;
            let mut rule_idx = None;
            for i in (0..head_raw_idx).rev() {
                let t = raw_lines[i].trim();
                if is_rule(t) {
                    rule_idx = Some(i);
                    break;
                }
                if t == "Requesting permission for:" || t.starts_with("Requesting permission for: ")
                {
                    req_idx = Some(i);
                }
            }
            let is_access = head.starts_with("Allow access to this ");
            if req_idx.is_none() && !(is_access && footer) {
                return None;
            }
            let anchor = req_idx.or(rule_idx).unwrap_or(head_raw_idx);
            let (start, found_rule) = if let Some(req_i) = req_idx {
                find_block_start(&raw_lines, req_i)
            } else {
                find_block_start(&raw_lines, head_raw_idx)
            };
            block_start = start;
            let rule_i = found_rule.or(rule_idx);
            let rule_width = rule_i
                .map(|r| raw_lines[r].trim().chars().count())
                .unwrap_or(80);
            if let Some(req_i) = req_idx {
                reason = extract_reason(&raw_lines, rule_i, req_i);
                let inline = raw_lines[req_i]
                    .trim()
                    .strip_prefix("Requesting permission for:")
                    .unwrap_or("")
                    .trim();
                let mut cmd_lines = Vec::new();
                if !inline.is_empty() {
                    cmd_lines.push(inline);
                }
                cmd_lines.extend_from_slice(&raw_lines[req_i + 1..head_raw_idx]);
                let cmd = reconstruct_command(&cmd_lines, rule_width);
                tool = "permission";
                let is_clipped = command_clipped(&cmd);
                (cmd, is_clipped)
            } else {
                let body_start = rule_i.map_or(anchor, |r| r + 1);
                let cmd = reconstruct_command(&raw_lines[body_start..head_raw_idx], rule_width);
                tool = "permission";
                let is_clipped = command_clipped(&cmd);
                (cmd, is_clipped)
            }
        }
        _ => return None,
    };

    let focused = focused_one && (after.is_empty() || footer);
    let active_prompt = build_active_prompt(&raw_lines, block_start, opt_last_raw_idx, after);
    Some(Menu {
        command,
        reason,
        reject,
        tool,
        edit,
        run,
        focused,
        choices,
        create: target,
        clipped,
        active_prompt,
        has_footer: footer,
    })
}

pub(super) fn same_active_prompt(expected: &str, live: &str, pane: &str) -> bool {
    matches!(
        (parse(expected, pane), parse(live, pane)),
        (Some(a), Some(b)) if a.active_prompt == b.active_prompt
    )
}

pub(super) struct SubagentAlert {
    pub kind: &'static str,
    pub key: String,
    pub footer: String,
}

fn strip_box(line: &str) -> &str {
    line.trim_matches(|c: char| matches!(c, '│' | '┃' | '║' | ' '))
        .trim()
}

fn is_bordered(line: &str) -> bool {
    let t = line.trim();
    t.starts_with(['│', '┃', '║']) || t.ends_with(['│', '┃', '║'])
}

fn parse_subagent_hotkeys(line: &str) -> Option<(String, String)> {
    let cleaned = strip_box(line);
    let mut ctrl_k = None;
    let mut alt_j = None;
    for seg in cleaned.split(['·', '•', '|']) {
        let seg = seg.trim();
        let Some((key, verb)) = seg.split_once(char::is_whitespace) else {
            continue;
        };
        let key_lower = key.trim().to_ascii_lowercase();
        let verb = verb
            .trim()
            .split(" (+")
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        if verb.is_empty() {
            continue;
        }
        match key_lower.as_str() {
            "ctrl+k" => ctrl_k = Some(verb),
            "alt+j" => alt_j = Some(verb),
            _ => {}
        }
    }
    Some((ctrl_k?, alt_j?))
}

pub(super) fn subagent_alert(screen: &str) -> Option<SubagentAlert> {
    let lines: Vec<_> = screen
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let (footer, (ctrl_k_verb, _)) = lines
        .iter()
        .enumerate()
        .rev()
        .take(16)
        .find_map(|(i, l)| parse_subagent_hotkeys(l).map(|hk| (i, hk)))?;
    let lo = footer.saturating_sub(48);
    let mut header_idx = None;
    let mut kind = None;
    let mut top_bordered = None;
    let mut hit_top_or_rule = false;
    for i in (lo..footer).rev() {
        let line = lines[i];
        if is_rule(line) {
            // Top rule directly framing a clipped card (e.g. orange viewport border).
            if i <= 2 {
                hit_top_or_rule = true;
            }
            break;
        }
        if is_bordered(line) {
            top_bordered = Some(i);
        }
        let lower = strip_box(line).to_ascii_lowercase();
        if lower.contains(" needs approval for ") {
            header_idx = Some(i);
            kind = Some("permission");
            break;
        }
        if lower.contains(" has a question") {
            header_idx = Some(i);
            kind = Some("question");
            break;
        }
        if i == 0 {
            hit_top_or_rule = true;
        }
    }
    // When a long subagent command scrolls the card header off the top of the
    // viewport, confirm we have a live bordered card + AGY subagent chrome below
    // so prose or examples in scrollback can never match.
    let (start, kind) = match (header_idx, kind) {
        (Some(idx), Some(k)) => (idx, k),
        _ => {
            let has_live_chrome = lines[footer + 1..].iter().any(|l| {
                let lower = l.to_ascii_lowercase();
                lower.contains("alt+[ agents")
                    || lower.contains("needs you")
                    || lower.contains("blocked · ")
            });
            let clipped_kind = if ctrl_k_verb == "approve" {
                Some("permission")
            } else if matches!(ctrl_k_verb.as_str(), "answer" | "reply" | "respond" | "view") {
                Some("question")
            } else {
                None
            };
            if is_bordered(lines[footer]) && hit_top_or_rule && has_live_chrome {
                (top_bordered?, clipped_kind?)
            } else {
                return None;
            }
        }
    };
    let mut key = String::from("agy-subagent-alert\n");
    for line in &lines[start..=footer] {
        key.push_str(strip_box(line));
        key.push('\n');
    }
    Some(SubagentAlert {
        kind,
        key,
        footer: strip_box(lines[footer]).to_owned(),
    })
}

pub(super) fn subagent_alert_kind(screen: &str) -> Option<&'static str> {
    subagent_alert(screen).map(|a| a.kind)
}

// Strict live-modal check used to promote a working agy pane to blocked.
// Requires the live interactive footer (`↑/↓ Navigate` + `esc to cancel`) or
// a bordered subagent approval alert so prose/examples in output never trigger.
pub(super) fn focused_permission(screen: &str, pane: &str) -> bool {
    if parse(screen, pane).is_some_and(|m| m.has_footer) {
        return true;
    }
    subagent_alert_kind(screen) == Some("permission")
}

pub(super) fn focused_question(screen: &str, _pane: &str) -> bool {
    subagent_alert_kind(screen) == Some("question")
}

// Fallback recognizer when an agy permission prompt is clipped or scrolled so
// Gate::poll escalates to manual review instead of hiding it as "working".
pub(super) fn looks_like_prompt(screen: &str) -> bool {
    let lines: Vec<_> = screen
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let tail = &lines[lines.len().saturating_sub(14)..];
    let has_esc = tail.iter().any(|l| {
        let low = l.to_ascii_lowercase();
        low.starts_with("esc to cancel") || is_inline_nav_footer(l)
    });
    let has_nav = tail.iter().any(|l| is_nav_line(l));
    let has_yes = tail.iter().any(|l| {
        let t = l.trim_start_matches('>').trim_start();
        t.starts_with("1. Yes,")
    });
    let has_no = tail.iter().any(|l| {
        strip_option_prefix(l).is_some_and(|(_, k, lbl)| k != "1" && lbl.starts_with("No,"))
    });
    let has_head = tail.iter().any(|l| {
        matches!(
            *l,
            "Run this command?"
                | "Accept this file edit?"
                | "Allow creation of this file?"
                | "Requesting permission for:"
        ) || (l.starts_with("Allow access to this ") && l.ends_with('?'))
    });
    has_esc && has_nav && has_yes && has_no && has_head
}

fn diff(lines: &[&str], create: bool) -> Option<(String, bool, Option<String>)> {
    static HEADER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(/.*?)\s+(?:\+(\d+))?\s*(?:-(\d+))?$").unwrap());
    static ROW: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(\s*\d+\s+)([+-])?(?:\s|$)").unwrap());
    let mut rows = lines.iter().copied().filter(|l| {
        !l.trim().chars().all(|c| c == '─')
            && !l.trim().to_ascii_lowercase().starts_with("shift+tab ")
    });
    let head = rows.next()?.trim();
    let header = HEADER.captures(head)?;
    let count = |idx| {
        header
            .get(idx)
            .and_then(|c| c.as_str().parse::<usize>().ok())
            .unwrap_or_default()
    };
    let (mut added, mut removed, mut gutter) = (0, 0, 0);
    let (mut wrapped, mut aligned, mut omitted) = (false, true, false);
    let mut body = format!("{} {}", if create { "create" } else { "edit" }, &header[1]);
    for row in rows {
        let text = row.trim();
        omitted |= text.ends_with("...") || text.ends_with('…') || text.contains(" more line");
        if gutter > 0 && row.len() - row.trim_start().len() >= gutter {
            wrapped = true;
            body.push(' ');
        } else if let Some(c) = ROW.captures(row) {
            gutter = c[1].len() + if c.get(2).is_some() { 2 } else { 0 };
            match c.get(2).map(|c| c.as_str()) {
                Some("+") => added += 1,
                Some("-") => removed += 1,
                _ => (),
            }
            body.push('\n');
        } else {
            wrapped = true;
            aligned = false;
            body.push('\n')
        }
        body.push_str(text)
    }
    let complete = Diff::run(&DiffInput {
        header: !head.contains("...") && !head.contains('…'),
        changed: added + removed > 0,
        counts: added == count(2) && removed == count(3) && (!create || removed == 0),
        wrapped,
        aligned,
        omitted,
    })
    .complete;
    let path = &header[1];
    let new_path = (create
        && added > 0
        && removed == 0
        && count(3) == 0
        && path.rsplit_once('.').is_some_and(|(_, ext)| {
            !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphanumeric())
        }))
    .then(|| path.to_owned());
    Some((body, complete, new_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agy_menu_proofs() {
        let proof = gdp_wired::prove_decision(&AgyMenu::machine(), &AgyMenu::laws());
        assert!(proof.proven && proof.checked && proof.assumes.is_empty(), "{proof:?}");
        // Refute a broken variant that drops the focused-cursor requirement.
        gdp_fun! {
            fn BrokenAgyMenu {
                inputs {
                    focused: Bool,
                    once: Bool,
                    cancel: Bool,
                    complete: Bool,
                    draft: Bool,
                    run: Bool,
                    edit: Bool
                }
                returns {
                    actionable: bool = once && cancel && complete && !draft && (run || edit),
                    concrete: bool = once && cancel && !draft && (run || edit)
                }
                law single("never choose a persistent grant") {
                    out.concrete => (focused && once && cancel)
                }
            }
        }
        let broken = gdp_wired::prove_decision(&BrokenAgyMenu::machine(), &BrokenAgyMenu::laws());
        assert!(!broken.proven && broken.witness.is_some(), "{broken:?}");
    }

    #[test]
    fn diff_counts_and_gutters() {
        let screen = "Pending edit\n──────────\n/work/main.ts +1\n1 + const version = 2\nAccept this file edit?\n> 1. Yes, accept this change\n  2. No, reject this change\n↑/↓ Navigate · f full diff\nesc to cancel";
        let m = parse(screen, "p1").unwrap();
        assert!(m.edit && !m.clipped && m.focused && m.reject == "2");
        assert!(parse(&screen.replace("+1", "+2"), "p1").unwrap().clipped);
        assert!(
            parse(&screen.replace(" = 2", " = 2\nunattributed"), "p1")
                .unwrap()
                .clipped
        );
        assert!(
            !parse(&screen.replace(" = 2", " = 2\n    continuation"), "p1")
                .unwrap()
                .clipped
        );
    }

    #[test]
    fn parses_screenshot_command_with_running_ctrl_o_above() {
        let screen = "\
Xcode 27.3 (10.43 GB, Swift 6.4 + iOS 27.3 / iPhone Duo SDK) is now downloading on mini via App Store
○ Ran 3 commands (reflex cua --on mini... · ovnfs land option-a-... · reflex post \"Milesto...)
○ Running (reflex cua --on mini --session xcode-setup snapshot --pid 85242 --wind...) (ctrl+o to expand)

Command
────────────────────────────────────────────────────────────────────────────────────────────────────
Requesting permission for:
  ovnfs land option-a-rust-core && git log -n 2 --oneline

Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with 'ovnfs'
  3. Yes, and always allow for commands that start with 'ovnfs' (Persist to settings.json)
  4. No, cancel

  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command · ctrl+r Review
esc to cancel                 Gemini Neon · high · 1 subagent · /agents · ⚑ 1 needs you · alt+[ agents";

        let opts = menu_options(screen, "p1");
        assert_eq!(opts.len(), 4);
        assert_eq!(opts[0]["key"], "1");
        assert_eq!(opts[0]["label"], "Yes, run command");
        assert_eq!(opts[3]["key"], "4");
        assert_eq!(opts[3]["label"], "No, cancel");

        let m = parse(screen, "p1").unwrap();
        assert_eq!(
            m.command,
            "ovnfs land option-a-rust-core && git log -n 2 --oneline"
        );
        assert_eq!(m.tool, "Bash");
        assert_eq!(m.reject, "4");
        assert!(m.run && !m.edit && m.focused && m.choices && !m.clipped && m.has_footer);
        assert!(focused_permission(screen, "p1"));

        for omission in ["⋯ (15 lines hidden)", "(1 line hidden)", "… (2 lines hidden)"] {
            let hidden = screen.replace(&m.command, &format!("python3 -c 'x = 1\n{omission}"));
            assert!(parse(&hidden, "p1").unwrap().clipped);
        }
        // Spinner and subagent counter ticks keep the active prompt identical.
        let ticked = screen
            .replace("○ Running", "● Running")
            .replace("1 subagent", "2 subagents");
        assert!(same_active_prompt(screen, &ticked, "p1"));

        // Moving cursor off option 1 disables auto-action while still parsing the prompt.
        let moved = screen
            .replace("> 1. Yes, run command", "  1. Yes, run command")
            .replace("  2. Yes, and always", "> 2. Yes, and always");
        let m_moved = parse(&moved, "p1").unwrap();
        assert!(!m_moved.focused);
        assert!(focused_permission(&moved, "p1"));
        assert!(!same_active_prompt(screen, &moved, "p1"));
    }

    #[test]
    fn parses_wrapped_multiline_and_reason_and_other_tools() {
        let wrapped = "\
Command
────────────────────────────────────────────────────────────
Reason: Land the Rust core checkout and inspect the last two commits.
Requesting permission for:
  ovnfs land option-a-rust-core --rebase && git log -n 2
  --oneline --stat

Run this command?
> 1. Yes, run command
  2. No, cancel

↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
esc to cancel";
        let m = parse(wrapped, "p1").unwrap();
        assert_eq!(
            m.command,
            "ovnfs land option-a-rust-core --rebase && git log -n 2 --oneline --stat"
        );
        assert_eq!(
            m.reason,
            "Land the Rust core checkout and inspect the last two commits."
        );
        assert!(!m.clipped && m.focused && m.reject == "2");

        // Generic AGY access/MCP prompt parses cleanly but stays non-concrete (manual review).
        let access = "\
Read file
────────────────────────────────────────────────────────────
Requesting permission for:
  /etc/hosts

Allow access to this file?
> 1. Yes, allow once
  2. No, deny

↑/↓ Navigate
esc to cancel";
        let a = parse(access, "p1").unwrap();
        assert_eq!(a.command, "/etc/hosts");
        assert_eq!(a.tool, "permission");
        assert!(!a.run && !a.edit && !a.choices && a.reject.is_empty());
        assert!(focused_permission(access, "p1"));

        // Outside-workspace AGY File access `Read:` prompt with explicit one-time Yes/No
        // parses as concrete `read_file` so Permission Guard can evaluate safe /tmp or ovnfs reads.
        let file_read = "\
File access
────────────────────────────────────────────────────────────
Read: /private/tmp/pr4876_playbooks.ts
Reason: outside workspace

Allow access to this file?
> 1. Yes, allow access
  2. Yes, and always allow non-workspace access
  3. No, deny access

↑/↓ Navigate
esc to cancel";
        let fr = parse(file_read, "p1").unwrap();
        assert_eq!(fr.tool, "read_file");
        assert_eq!(fr.command, "read_file /private/tmp/pr4876_playbooks.ts");
        assert_eq!(fr.reason, "outside workspace");
        assert!(fr.edit && fr.choices && fr.focused && !fr.clipped && fr.reject == "3");

        // AGY 1.6.7+ lowercase inline footer (`↑/↓ navigate · 1-3 select · enter confirm · esc deny`)
        // with and without trailing status bar must keep `focused` and `has_footer` true so
        // Permission Guard evaluates safe outside-workspace /tmp reads instead of failing with
        // "no unambiguous one-time Yes option".
        for footer in [
            "↑/↓ navigate · 1-3 select · enter confirm · esc deny",
            "↑/↓ navigate · 1-3 select · enter confirm · esc dismiss",
            "↑/↓ navigate · 1-3 select · enter confirm · esc deny\nesc to cancel                 Gemini Neon · high",
            "↑/↓ navigate · 1-3 select · enter confirm · esc deny\n? for shortcuts               Gemini Neon · high",
        ] {
            let screen = format!(
                "\
File access
────────────────────────────────────────────────────────────
Read: /private/tmp/pr5351.diff
Reason: outside workspace

Allow access to this file?
> 1. Yes, allow access
  2. Yes, and always allow non-workspace access
  3. No, deny access

{footer}"
            );
            let parsed = parse(&screen, "t82").unwrap();
            assert_eq!(parsed.tool, "read_file", "footer={footer}");
            assert_eq!(parsed.command, "read_file /private/tmp/pr5351.diff");
            assert_eq!(parsed.reason, "outside workspace");
            assert!(
                parsed.edit && parsed.choices && parsed.focused && parsed.has_footer && !parsed.clipped && parsed.reject == "3",
                "expected focused concrete read_file for footer={footer}"
            );
            assert!(focused_permission(&screen, "t82"), "focused_permission failed for footer={footer}");
            assert!(looks_like_prompt(&screen), "looks_like_prompt failed for footer={footer}");
        }

        // Trailing non-chrome output after an inline footer must still fail has_footer/focused.
        let trailing_output = "\
File access
────────────────────────────────────────────────────────────
Read: /private/tmp/pr5351.diff
Reason: outside workspace

Allow access to this file?
> 1. Yes, allow access
  2. Yes, and always allow non-workspace access
  3. No, deny access

↑/↓ navigate · 1-3 select · enter confirm · esc deny
Agent resumed printing normal output";
        let trailing = parse(trailing_output, "t82").unwrap();
        assert!(!trailing.has_footer && !trailing.focused);
        assert!(!focused_permission(trailing_output, "t82"));

        // Outside-workspace `Write:` file access stays non-concrete (manual review).
        let file_write = "\
File access
────────────────────────────────────────────────────────────
Write: /etc/hosts
Reason: outside workspace

Allow access to this file?
> 1. Yes, allow access
  2. Yes, and always allow non-workspace access
  3. No, deny access

↑/↓ Navigate
esc to cancel";
        let fw = parse(file_write, "p1").unwrap();
        assert_eq!(fw.tool, "permission");
        assert!(!fw.edit && !fw.choices && fw.reject.is_empty());

        // Normal output mentioning a command without AGY footer does not trigger focused_permission.
        let prose = "\
Requesting permission for:
  ovnfs land option-a-rust-core

Run this command?
> 1. Yes, run command
  2. No, cancel";
        assert!(!focused_permission(prose, "p1"));
    }

    #[test]
    fn clipped_subagent_alert_card_is_recognized_and_stable() {
        let clipped = "\
────────────────────────────────────────────────────────────────────────────
│ git diff --cached --full-index --binary > \"$RUN_DIR/api-v2.patch\"
│ git commit -m \"feat(profile): add opt-in visibility\"
│ git push -u origin feat/linkme-3160-public-add-to-contacts
│
│ ctrl+k approve · alt+j manage
────────────────────────────────────────────────────────────────────────────
>
────────────────────────────────────────────────────────────────────────────
  ● Agent(self: LINKME-3160 Engineer)  Blocked · Bash · 15m33s
────────────────────────────────────────────────────────────────────────────
? for shortcuts          Gemini Neon · high · 1 subagent · /agents · ⚑ 1 needs you · alt+[ agents";
        assert_eq!(subagent_alert_kind(clipped), Some("permission"));
        assert!(focused_permission(clipped, "p1"));
        assert!(!focused_question(clipped, "p1"));
        let a1 = subagent_alert(clipped).unwrap();
        let ticked = clipped.replace("15m33s", "15m34s");
        let a2 = subagent_alert(&ticked).unwrap();
        assert_eq!(a1.key, a2.key, "timer tick must not change alert key");

        let clipped_q = clipped.replace("ctrl+k approve · alt+j manage", "ctrl+k answer · alt+j manage");
        assert_eq!(subagent_alert_kind(&clipped_q), Some("question"));
        assert!(focused_question(&clipped_q, "p1"));
        assert!(!focused_permission(&clipped_q, "p1"));

        // Prose mentioning ctrl+k/alt+j in normal output without top-clipped bordered card must not trigger.
        let scrollback_prose = "\
Some output above
────────────────────────────────────────────────────────────────────────────
│ ctrl+k approve · alt+j manage
? for shortcuts          Gemini Neon · high · 1 subagent · /agents · ⚑ 1 needs you · alt+[ agents";
        assert_eq!(subagent_alert_kind(scrollback_prose), None);
    }
}
