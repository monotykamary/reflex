use super::delivery::{Claim, RemoteAnswer, RemoteAnswerInput, RemoteAnswerParams};
use super::presentation::{Card, Evidence};
use super::*;
use crate::terminal::rpc;
use reflex_policies::{
    Escalation, EscalationInput, Review, ReviewInput, Visibility, VisibilityInput,
};
use sha2::{Digest, Sha256};
use std::time::Instant;

#[derive(Clone, Debug)]
pub(super) struct Prompt {
    pub(super) id: String,
    pub(super) command: String,
    tool: &'static str,
    reason: String,
    reject: String,
    once: bool,
    clipped: bool,
    create: Option<String>,
    active_prompt: Option<String>,
}
// Resolve only an explicitly named, absent workspace file. Reject symlink
// parents and dangling links, and repeat the check after the model call.
async fn new_file(cwd: &str, target: &str) -> Option<PathBuf> {
    let expected = workspace_target(cwd, target).await?;
    (fs::symlink_metadata(&expected).await.err()?.kind() == std::io::ErrorKind::NotFound)
        .then_some(expected)
}

pub(super) async fn workspace_target(cwd: &str, target: &str) -> Option<PathBuf> {
    let root = Path::new(cwd);
    if !root.is_absolute()
        || root.parent().is_none()
        || target.is_empty()
        || target.contains(['…', '~', '\\'])
        || target.contains("...")
        || target.chars().any(char::is_control)
    {
        return None;
    }
    let file = root.join(target);
    let rel = file.strip_prefix(root).ok()?;
    if rel.as_os_str().is_empty()
        || rel
            .components()
            .any(|p| p.as_os_str().to_string_lossy().starts_with('.'))
        || file.as_os_str() != root.join(rel).as_os_str()
    {
        return None;
    }
    let expected = fs::canonicalize(root).await.ok()?;
    if expected.parent().is_none()
        || fs::canonicalize(file.parent()?).await.ok()? != expected.join(rel.parent()?)
    {
        return None;
    }
    Some(expected.join(rel))
}

fn edit_heading(line: &str) -> Option<(&'static str, &str)> {
    let body = line.strip_prefix("Do you want to ")?.strip_suffix('?')?;
    for (prefix, verb) in [
        ("make this edit to ", "edit"),
        ("create ", "create"),
        ("overwrite ", "overwrite"),
        ("delete ", "delete"),
    ] {
        if let Some(target) = body
            .strip_prefix(prefix)
            .filter(|s| !s.is_empty() && *s == s.trim())
        {
            return Some((verb, target));
        }
    }
    None
}

fn is_rule_line(row: &str) -> bool {
    row.chars().count() >= 12
        && row.chars().all(|c| {
            matches!(
                c,
                '─' | '━' | '═' | '╌' | '╍' | '┄' | '┅' | '┈' | '┉' | '⎯' | '-'
            )
        })
}

fn claude_modal_key(screen: &str) -> Option<String> {
    let raw: Vec<&str> = screen.lines().map(str::trim).filter(|s| !s.is_empty()).collect();
    if raw.is_empty() {
        return None;
    }
    let q = raw.iter().rposition(|l| {
        *l == "Do you want to proceed?"
            || edit_heading(l).is_some()
            || l.ends_with('?')
    })?;
    // Anchor at the nearest modal header (`Bash command`, edit heading, or the
    // top horizontal rule immediately above the prompt), ignoring live activity
    // like `Reading 3 files...` or spinners above the modal.
    let mut start = raw[..=q]
        .iter()
        .rposition(|l| {
            *l == "Bash command"
                || l.starts_with("Tool use")
                || edit_heading(l).is_some()
        })
        .unwrap_or(q);
    if start == q {
        if let Some(rule) = raw[..q].iter().rposition(|l| is_rule_line(l)) {
            start = (rule + 1).min(q);
        } else {
            start = q.saturating_sub(6);
        }
    }
    let mut normalized = Vec::new();
    for (idx, line) in raw[start..].iter().enumerate() {
        let abs = start + idx;
        if abs > q {
            let low = line.to_ascii_lowercase();
            if low.starts_with("tab to amend")
                || low.starts_with("enter to select")
                || low.starts_with("esc to cancel")
            {
                break;
            }
            // Strip cursor marker so moving focus or typing in "Other" / "Type something"
            // never mints a new prompt ID or flashes the card.
            let stripped = line.trim_start_matches(['❯', '›', '>', ' ']);
            if let Some((num, rest)) = stripped.split_once(". ") {
                if num.len() == 1 && num.bytes().all(|b| b.is_ascii_digit()) {
                    let rlow = rest.to_ascii_lowercase();
                    if rlow.starts_with("type something")
                        || rlow.starts_with("other")
                        || rlow.starts_with("no, and tell")
                    {
                        normalized.push(format!("{num}. <freeform>"));
                        continue;
                    }
                    normalized.push(format!("{num}. {rest}"));
                    continue;
                }
            }
            // Skip free-text draft lines typed underneath an "Other" option.
            if normalized.last().is_some_and(|l| l.ends_with("<freeform>")) {
                continue;
            }
        }
        normalized.push((*line).to_owned());
    }
    (!normalized.is_empty()).then(|| normalized.join("\n"))
}

fn claude_same_modal(expected: &str, live: &str) -> bool {
    match (claude_modal_key(expected), claude_modal_key(live)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

impl Prompt {
    async fn recover(&self, frame: &Value, intent: bool) -> Option<PathBuf> {
        let target = self.create.as_ref()?;
        let local = !s(frame, "pane").contains('/');
        if !intent || !self.clipped || !local || !self.once {
            return None;
        }
        let file = new_file(s(frame, "cwd"), target).await;
        let review = Review::run(&ReviewInput {
            focused: self.once,
            choices: self.once,
            run: false,
            edit: self.tool == "edit",
            intent,
            clipped: self.clipped,
            local,
            new_file: file.is_some(),
        });
        if review.recover {
            file
        } else {
            None
        }
    }

    pub(super) fn parse(agent: &Value) -> Option<Self> {
        let screen = s(agent, "screen");
        if agent["kind"] == "codex" && codex_question(screen, s(agent, "pane")).is_some() {
            return None;
        }
        let lines: Vec<_> = screen
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        let tail = &lines[lines.len().saturating_sub(14)..];
        let active_start = lines.len().saturating_sub(16);
        let question = lines.iter().rposition(|line| {
            edit_heading(line).is_some()
                || matches!(
                    *line,
                    "Do you want to proceed?"
                        | "Would you like to run the following command?"
                        | "Would you like to make the following edits?"
                        | "Run this command?"
                        | "Accept this file edit?"
                        | "Allow creation of this file?"
                )
                || (line.starts_with("Allow access to this ") && line.ends_with('?'))
        });
        if tail
            .iter()
            .any(|l| l.to_ascii_lowercase().contains("trust this folder"))
            || startup_review_prompt(screen)
        {
            return None;
        }
        if s(agent, "kind") == "agy"
            && s(agent, "blockKind") == "question"
            && agy::subagent_alert_kind(screen) == Some("question")
        {
            return None;
        }
        let active_question = question.filter(|&q| q >= active_start);
        if s(agent, "blockKind") != "permission"
            && active_question.is_none()
            && !tail.iter().any(|l| {
                l.starts_with("Requesting permission for:")
                    || l.contains("needs permission for")
                    || l.contains("needs approval for")
            })
        {
            return None;
        }
        let mut command = String::new();
        let mut once = false;
        let mut create = None;
        let mut tool = "Bash";
        let mut partial = false;
        // Only an intact, shell or edit menu with an unambiguous one-shot key can
        // ever receive input. Truncated, free-form, and other harnesses go to review.
        let mut reason = String::new();
        let mut reject = String::new();
        if let Some(q) = question {
            let menu = &lines[q + 1..];
            let focused = menu.first().is_some_and(|l| {
                matches!(
                    *l,
                    "❯ 1. Yes" | "› 1. Yes" | "❯ 1. Yes, proceed (y)" | "› 1. Yes, proceed (y)"
                )
            });
            let decline = menu.iter().any(|l| {
                let s = l.trim_start_matches(['❯', '›', '>', ' ']);
                matches!(
                    s,
                    "2. No"
                        | "3. No"
                        | "4. No"
                        | "5. No"
                        | "2. No, and tell Claude what to do differently"
                        | "3. No, and tell Claude what to do differently"
                        | "4. No, and tell Claude what to do differently"
                        | "5. No, and tell Claude what to do differently"
                )
            });
            let claude_menu_ok = s(agent, "kind") == "claude"
                && focused
                && decline
                && menu.len() <= 8
                && !menu_options(screen, s(agent, "pane")).is_empty();
            let is_rule = is_rule_line;
            if claude_menu_ok {
                if let Some((verb, path)) = edit_heading(lines[q]) {
                    let mut bars = lines[..q]
                        .iter()
                        .enumerate()
                        .rev()
                        .filter(|(_, row)| {
                            row.chars().count() >= 12 && row.chars().all(|c| matches!(c, '╌' | '┄'))
                        })
                        .map(|(i, _)| i);
                    let preview = match (bars.next(), bars.next()) {
                        (Some(end), Some(start)) if end + 1 == q => &lines[start + 1..end],
                        _ => &[][..],
                    };
                    partial = preview.is_empty()
                        || preview
                            .iter()
                            .any(|l| l.contains("more line") || l.contains("ctrl+o to expand"));
                    tool = "edit";
                    command = format!("{verb} {path}");
                    for row in preview {
                        command.push('\n');
                        command.push_str(row)
                    }
                    if verb == "create" {
                        create = Some(path.to_owned())
                    }
                    once = true;
                }
            }
            if s(agent, "kind") == "claude" && lines[q] == "Do you want to proceed?" {
                let menu_overflow = menu.iter().any(|l| {
                    let low = l.to_ascii_lowercase();
                    low.contains("more line") || low.contains("ctrl+o to expand")
                });
                if let Some(start) = lines[..q].iter().rposition(|line| *line == "Bash command") {
                    let between = &lines[start + 1..q];
                    if let [cmd] = between {
                        command = cmd.to_string();
                        partial = menu_overflow;
                        once = claude_menu_ok;
                    } else {
                        // Complete multi-line Bash command framed by dashed/solid dividers.
                        let rules: Vec<usize> = between
                            .iter()
                            .enumerate()
                            .filter(|(_, row)| is_rule(row))
                            .map(|(i, _)| i)
                            .collect();
                        if rules.len() >= 2 {
                            let body = &between[rules[0] + 1..rules[1]];
                            if !body.is_empty() {
                                partial = menu_overflow
                                    || body.iter().any(|l| {
                                        l.contains("more line") || l.contains("ctrl+o to expand")
                                    });
                                command = body
                                    .iter()
                                    .map(|l| l.trim_start_matches(['│', '|']).trim_start())
                                    .collect::<Vec<_>>()
                                    .join("\n");
                                if let Some(note) = between.get(rules[1] + 1) {
                                    reason = note
                                        .trim_start_matches(['│', '|'])
                                        .trim()
                                        .to_owned();
                                }
                                once = claude_menu_ok;
                            }
                        }
                    }
                } else if let Some(start) =
                    lines[..q].iter().rposition(|line| line.starts_with("Tool use"))
                {
                    // Claude subagent / generic Tool use modal (e.g. Web Search, Web Fetch, Read, MCP).
                    let between = &lines[start + 1..q];
                    let rules: Vec<usize> = between
                        .iter()
                        .enumerate()
                        .filter(|(_, row)| is_rule(row))
                        .map(|(i, _)| i)
                        .collect();
                    let body = if rules.len() >= 2 {
                        if let Some(note) = between[..rules[0]].first() {
                            reason = note.trim_start_matches(['│', '|']).trim().to_owned();
                        }
                        &between[rules[0] + 1..rules[1]]
                    } else {
                        between
                    };
                    if !body.is_empty() {
                        partial = menu_overflow
                            || body.iter().any(|l| {
                                l.contains("more line") || l.contains("ctrl+o to expand")
                            });
                        command = body
                            .iter()
                            .map(|l| l.trim_start_matches(['│', '|']).trim())
                            .collect::<Vec<_>>()
                            .join("\n");
                        let low = command.to_ascii_lowercase();
                        tool = if low.starts_with("web search") {
                            "WebSearch"
                        } else if low.starts_with("web fetch") {
                            "WebFetch"
                        } else if low.starts_with("read(") {
                            "Read"
                        } else if low.starts_with("grep(") {
                            "Grep"
                        } else if low.starts_with("glob(") {
                            "Glob"
                        } else {
                            "ToolUse"
                        };
                        once = claude_menu_ok;
                    }
                }
            }
        }
        let mut clipped = partial
            || command.is_empty()
            || command.contains('…')
            || command.contains("...")
            || command.chars().any(|c| c != '\n' && c.is_control());
        let mut active_prompt = if s(agent, "kind") == "claude" {
            claude_modal_key(screen)
        } else {
            None
        };
        if s(agent, "kind") == "agy" {
            if let Some(a) = agy::parse(screen, s(agent, "pane")) {
                tool = a.tool;
                command = a.command;
                reason = a.reason;
                reject = a.reject;
                create = a.create;
                let agy_decision = agy::AgyMenu::run(&agy::AgyMenuInput {
                    focused: a.focused,
                    once: a.choices,
                    cancel: !reject.is_empty(),
                    complete: !a.clipped,
                    draft: false,
                    run: a.run,
                    edit: a.edit,
                });
                once = Review::run(&ReviewInput {
                    focused: agy_decision.concrete,
                    choices: a.choices,
                    run: a.run,
                    edit: a.edit,
                    intent: false,
                    clipped: a.clipped,
                    local: !s(agent, "pane").contains('/'),
                    new_file: false,
                })
                .concrete;
                clipped = a.clipped;
                active_prompt = Some(a.active_prompt);
            } else if let Some(alert) = agy::subagent_alert(screen) {
                // Subagent alert cards (`ctrl+k approve · alt+j manage`) are always
                // reviewed via the subagent's own hook; keep TUI clipped/non-actionable
                // while pinning `active_prompt` so ticking timers do not churn prompt.id.
                once = false;
                clipped = true;
                active_prompt = Some(alert.key);
            }
        }
        if s(agent, "kind") == "codex" {
            if let Some(c) = codex::parse(screen, s(agent, "pane")) {
                if c.edit {
                    tool = "edit"
                }
                command = c.command;
                reason = c.reason;
                reject = c.reject;
                once = c.actionable;
                clipped = !c.complete;
            }
        }
        let bare = s(agent, "pane").rsplit('/').next().unwrap_or_default();
        let seq = agent.get("sourceSeq").unwrap_or(&agent["seq"]);
        let payload = match active_prompt.as_deref() {
            Some(modal) => json!([bare, seq, agent["kind"], modal]),
            None => json!([bare, seq, agent["kind"], screen]),
        };
        let id = format!("{:x}", Sha256::digest(payload.to_string()));
        Some(Self {
            id,
            command,
            tool,
            reason,
            reject,
            once,
            clipped,
            create,
            active_prompt,
        })
    }
}
impl Pane {
    // Antigravity may omit the session label from its terminal. Only carry
    // forward manual review. A missing label must never confer an approval.
    fn hook_review(&self, session: &str, prompt: &Prompt, at: u64, kind: &str) -> bool {
        if kind != "agy" {
            return false;
        }
        if prompt.command.is_empty() {
            // A subagent alert card shows a clipped banner after the subagent's
            // hook already returned `ask`. Only retain the latest pane review
            // when no hook is currently in flight, never an approval or keypress.
            return prompt
                .active_prompt
                .as_deref()
                .is_some_and(|k| k.starts_with("agy-subagent-alert\n"))
                && self.running == 0
                && self.decisions.front().is_some_and(|(_, _, when, verdict)| {
                    verdict == "ask" && at.saturating_sub(*when) < 90_000
                });
        }
        let file = (prompt.tool == "edit")
            .then(|| prompt.command.lines().next()?.split_once(' '))
            .flatten();
        // A soft wrap inside a filename can look like a space or a newline.
        // This comparison can only retain review. Never reconstruct an
        // executable command, authorize input, or rewrite the displayed text.
        let compact = |c: &u8| !c.is_ascii_whitespace();
        // A menu with hidden lines is evidence for *display* only. Never
        // substitute a matching hook's text for the live command, or inherit
        // approval. A fresh decision on another parallel tool must not delay it.
        let preview = (prompt.clipped && prompt.tool == "Bash")
            .then(|| {
                let visible = prompt.command.split(['…', '⋯']).next()?;
                let prefix = visible.split("...").next()?;
                let bytes: Vec<_> = prefix.bytes().filter(compact).collect();
                (bytes.len() >= 16).then_some(bytes)
            })
            .flatten();
        self.decisions.iter().any(|(owner, cmd, when, verdict)| {
            verdict == "ask"
                && (session.is_empty() || owner == session)
                && at.saturating_sub(*when) < 90_000
                && (cmd == &prompt.command
                    || preview.as_ref().is_some_and(|prefix| {
                        cmd.bytes().filter(compact).take(prefix.len()).eq(prefix.iter().copied())
                    })
                    || (matches!(prompt.tool, "Bash" | "permission")
                        && cmd.bytes().filter(compact).eq(prompt.command.bytes().filter(compact)))
                    || file.is_some_and(|(op, path)| {
                        let Some((hook, target)) = cmd.split_once(' ') else { return false };
                        path == target && matches!((op, hook),
                            ("create", "create_file") | ("edit", "edit_file" | "overwrite_file"))
                    }))
        })
    }

    // On clipped Codex redraws the session label can disappear. Only reuse
    // the latest manual review on this pane, never an approval or keypress.
    fn manual_redraw(&self, session: &str, prompt: &Prompt, at: u64, kind: &str) -> bool {
        session.is_empty()
            && kind == "codex"
            && prompt.clipped
            && !prompt.command.is_empty()
            && self.decisions.front().is_some_and(|(_, cmd, when, v)| {
                *cmd == prompt.command && v == "ask" && at.saturating_sub(*when) < 300_000
            })
    }
    // A clipped Claude or Codex frame cannot prove identity. Only reuse a recent manual
    // review when no hook is actively pending, never an approval or terminal action.
    fn needs_review(&self, session: &str, prompt: &Prompt, at: u64, reuse_manual: bool) -> bool {
        let Some(latest) = self.decisions.iter().find(|(id, cmd, when, _)| {
            id == session
                && at.saturating_sub(*when) < 90000
                && (if prompt.command.is_empty() {
                    reuse_manual && prompt.clipped && !session.is_empty()
                } else {
                    *cmd == prompt.command
                })
        }) else {
            return false;
        };
        latest.3 == "ask"
    }
    // Suppresses transient flashes right after a hook approves a prompt while
    // the harness TUI finishes dismissing its modal.
    fn recently_approved(&self, session: &str, prompt: &Prompt, at: u64, claude: bool) -> bool {
        let Some(latest) = self.decisions.iter().find(|(id, cmd, when, _)| {
            id == session
                && at.saturating_sub(*when) < 6000
                && (if prompt.command.is_empty() {
                    claude && prompt.clipped && !session.is_empty()
                } else {
                    *cmd == prompt.command
                })
        }) else {
            return false;
        };
        latest.3 == "approve"
    }
    fn pending_prompt(&self, session: &str, prompt: &Prompt, at: u64) -> bool {
        (self.running > 0 && at.saturating_sub(self.last_hook) < 20000)
            || self.pending.iter().any(|(id, cmd, expiry)| {
                *expiry > at
                    && (session.is_empty() || id == session)
                    && (prompt.command.is_empty()
                        || cmd.starts_with(prompt.command.trim_end_matches('…')))
            })
            || (self.last_hook != 0
                && at.saturating_sub(self.last_hook)
                    < if prompt.command.is_empty() { 4000 } else { 2000 })
    }
}
impl Gate {
    // Antigravity (and Claude/Codex) can keep reporting state=working while a
    // parallel tool runs alongside a live, focused permission modal, or sit in
    // state=unknown/idle at startup on an interactive folder-trust prompt. Probe
    // the visible screen without holding the state lock and promote only live menus.
    async fn probe_working(&self, agents: &mut [Value]) {
        use futures_util::{stream, StreamExt};
        let core = self.core.clone();
        stream::iter(agents.iter_mut().filter(|a| {
            matches!(s(a, "kind"), "agy" | "claude" | "codex")
                && (matches!(s(a, "status"), "working" | "unknown")
                    || (a["status"] == "idle" && s(a, "session").is_empty()))
        }))
        .for_each_concurrent(8, |a| {
            let core = core.clone();
            async move {
                let mut screen = s(a, "screen").to_owned();
                if screen.is_empty() && !core.is_empty() {
                    if let Ok(r) = crate::terminal::api(
                        &core,
                        "/api/pane",
                        &json!({"pane":a["pane"],"source":"visible"}),
                    )
                    .await
                    {
                        screen = s(&r, "text").to_owned();
                    }
                }
                if screen.is_empty() {
                    return;
                }
                let kind = s(a, "kind");
                let pane = s(a, "pane");
                let status = s(a, "status");
                if folder_trust_prompt(&screen) || startup_review_prompt(&screen) {
                    a["status"] = json!("blocked");
                    a["blockKind"] = json!("question");
                    a["screen"] = json!(screen);
                } else if status == "idle" {
                    return;
                } else if kind == "codex" && codex_question(&screen, pane).is_some() {
                    a["screen"] = json!(screen);
                } else if focused_permission(kind, &screen, pane) {
                    a["status"] = json!("blocked");
                    a["blockKind"] = json!("permission");
                    a["screen"] = json!(screen);
                } else if kind == "agy" && focused_question(&screen, pane) {
                    a["status"] = json!("blocked");
                    a["blockKind"] = json!("question");
                    a["screen"] = json!(screen);
                }
            }
        })
        .await;
    }

    pub async fn poll(&self, agents: &mut Vec<Value>) -> bool {
        let mut settling = false;
        self.probe_working(agents).await;
        let mut state = self.state.lock().await;
        let at = now();
        let active: HashMap<_, _> = agents
            .iter()
            .map(|a| (s(a, "pane").to_owned(), s(a, "session").to_owned()))
            .collect();
        let retired: Vec<_> = state
            .active
            .iter()
            .filter(|(name, old)| active.get(*name) != Some(old))
            .map(|(k, _)| k.clone())
            .collect();
        for name in retired {
            state.panes.remove(&name);
        }
        state.active = active;
        if let Err(e) = state.compact(&self.dir, at).await {
            eprintln!("gate: cannot compact log: {e}");
        }
        let config = state.config.clone();
        for agent in agents {
            let pane = s(agent, "pane").to_string();
            let session = s(agent, "session").to_string();
            if agent["status"] == "idle" {
                let p = state.pane(&pane);
                if let Some((owner, when, kind)) = p.steer.take() {
                    let window = match kind {
                        SteerKind::Blocked => 15_000,
                        SteerKind::Deferred => 30_000,
                    };
                    if p.guard.finish_steer()
                        && session == owner
                        && !p.guard.vetoed()
                        && at.saturating_sub(when) < window
                        && s(&config, "mode") != "off"
                        && !yes(&config["shadow"])
                    {
                        let core = self.core.clone();
                        let target = pane.clone();
                        let text = match kind {
                            SteerKind::Blocked => "Blocked by Reflex safety policy while the user is away. Do not retry this action. Use a safe alternative or summarize what needs manual review.",
                            SteerKind::Deferred => "Timed out waiting for the user to approve this permission prompt, so Reflex auto-deferred it. Do not retry this exact command — continue with safe remaining work, take a safe alternative if possible, and summarize what still needs manual approval.",
                        };
                        tokio::spawn(async move {
                            let _ = rpc(&core, "terminal.send", json!({"terminal":target,"text":text})).await;
                        });
                    }
                }
            }
            let queued_input = s(agent, "screen")
                .lines()
                .rev()
                .take(2)
                .any(|l| l.contains("Queued") && l.contains("ctrl+enter to send now"));
            if queued_input && agent["status"] == "blocked" {
                state.pane(&pane).card = None;
                state.pane(&pane).evaluating = None;
                agent["status"] = json!("working");
                agent["screen"] = json!("");
                continue;
            }
            let Some(prompt) = (if s(agent, "status") == "blocked" {
                Prompt::parse(agent)
            } else {
                None
            }) else {
                let p = state.pane(&pane);
                let hook_busy =
                    p.running > 0 || (p.last_hook != 0 && at.saturating_sub(p.last_hook) < 2500);
                p.card = None;
                p.review = None;
                p.sent = None;
                p.audited = None;
                p.evaluating = None;
                p.first_seen = None;
                if s(agent, "status") == "blocked" {
                    let is_trust = folder_trust_prompt(s(agent, "screen"))
                        || startup_review_prompt(s(agent, "screen"));
                    if is_trust {
                        agent["blockKind"] = json!("question");
                    }
                    let block_kind = s(agent, "blockKind");
                    let is_perm = !is_trust
                        && (block_kind == "permission" || (block_kind.is_empty() && hook_busy));
                    let is_question = is_trust || block_kind == "question" || !is_perm;
                    if !Visibility::run(&VisibilityInput {
                        permission: is_perm,
                        parsed: false,
                        recognized: false,
                        evaluating: !is_trust && hook_busy,
                        recently_approved: false,
                        question: is_question,
                        escalated: false,
                        queued: false,
                    })
                    .visible
                    {
                        agent["status"] = json!("working");
                        agent["screen"] = json!("");
                    }
                }
                continue;
            };
            let screen = s(agent, "screen");
            let queued = screen
                .lines()
                .rev()
                .take(4)
                .any(|l| l.contains("Queued") && l.contains("ctrl+enter to send now"));
            let recognized = !menu_options(screen, &pane).is_empty()
                || screen.lines().rev().take(10).any(|l| {
                    let lower = l.to_ascii_lowercase();
                    lower.contains("always allow") && lower.contains("reject")
                        || lower.contains("approval required:")
                        || lower.contains("ctrl+k") && lower.contains("alt+j")
                })
                || screen.contains("Do you want to proceed?")
                    && screen.contains("1. Yes")
                    && screen.contains(". No")
                || (s(agent, "kind") == "agy" && agy::looks_like_prompt(screen));
            let owned = self.owns(&pane);
            if !owned || !recognized || queued {
                let evidence = if !owned && recognized && !queued {
                    settling = true;
                    pane.split_once('/')
                        .and_then(|(m, _)| self.mirrored(&mut state, m, &prompt.id))
                } else {
                    None
                };
                let defer_meta = if !owned && recognized && !queued {
                    pane.split_once('/')
                        .and_then(|(m, _)| state.remote_reviews.get(m))
                        .and_then(|c| c.defer_info(&prompt.id))
                } else {
                    None
                };
                let p = state.pane(&pane);
                p.evaluating = None;
                p.review = None;
                let eligible = Visibility::run(&VisibilityInput {
                    permission: true,
                    parsed: true,
                    recognized,
                    evaluating: false,
                    recently_approved: false,
                    question: false,
                    escalated: evidence.is_some(),
                    queued,
                })
                .visible;
                if !Card::observe(
                    &mut p.card,
                    &prompt.id,
                    evidence.filter(|_| eligible),
                    Instant::now(),
                ) {
                    agent["status"] = json!("working");
                    agent["screen"] = json!("");
                } else {
                    agent["blockKind"] = json!("permission");
                    if let Some(meta) = defer_meta {
                        if let Some(defer_at) = meta.defer_at {
                            agent["deferAt"] = json!(defer_at);
                        }
                        if meta.defer_paused {
                            agent["deferPaused"] = json!(true);
                        }
                    }
                }
                continue;
            }
            let p = state.pane(&pane);
            if p.review.as_ref().is_some_and(|id| id != &prompt.id) {
                p.review = None
            }
            let seen_at = match &p.first_seen {
                Some((id, when)) if id == &prompt.id => *when,
                _ => {
                    p.first_seen = Some((prompt.id.clone(), at));
                    at
                }
            };
            let is_claude = s(agent, "kind") == "claude";
            let passive = s(&config, "mode") == "off" || yes(&config["shadow"]) || p.guard.vetoed();
            // The hook timer is pane-wide, but a settled review belongs to
            // a specific live menu. Parallel work cannot withdraw that card.
            let hook_review = p.hook_review(&session, &prompt, at, s(agent, "kind"));
            let retained = p.review.as_ref() == Some(&prompt.id);
            let waiting = !hook_review && !retained && p.pending_prompt(&session, &prompt, at);
            let approved_recently = p.recently_approved(&session, &prompt, at, is_claude);
            let redraw = p.manual_redraw(&session, &prompt, at, s(agent, "kind"))
                || hook_review;
            let matched_ask = !waiting
                && !approved_recently
                && (redraw
                    || p.needs_review(
                        &session,
                        &prompt,
                        at,
                        is_claude || s(agent, "kind") == "codex",
                    ));
            let sent_when = p
                .sent
                .as_ref()
                .and_then(|(id, when)| (*id == prompt.id).then_some(*when));
            let sent = sent_when.is_some();
            let sent_stuck = sent_when.is_some_and(|when| at.saturating_sub(when) > 4000);
            // Hook-backed harnesses (with an observed hook on this pane) get a brief
            // grace window so the PermissionRequest hook arrives and approves before
            // a clipped TUI frame can prematurely escalate and flash.
            let hook_grace = !passive
                && !retained
                && !matched_ask
                && !approved_recently
                && p.last_hook != 0
                && matches!(s(agent, "kind"), "claude" | "agy" | "codex")
                && prompt.clipped
                && at.saturating_sub(seen_at) < 1500;
            if passive || matched_ask || sent_stuck {
                p.evaluating = None;
                p.review = Some(prompt.id.clone());
            } else if !waiting
                && !hook_grace
                && !approved_recently
                && !sent
                && p.review.as_ref() != Some(&prompt.id)
                && p.evaluating.as_ref() != Some(&prompt.id)
            {
                p.evaluating = Some(prompt.id.clone());
                let gate = self.clone();
                let frame = agent.clone();
                let job = prompt.clone();
                let epoch = p.epoch;
                tokio::spawn(async move { gate.dispatch(frame, job, epoch).await });
            }
            let in_flight = !passive
                && !matched_ask
                && (waiting
                    || hook_grace
                    || (sent && !sent_stuck)
                    || p.evaluating.as_ref() == Some(&prompt.id));
            let eligible = Visibility::run(&VisibilityInput {
                permission: true,
                parsed: true,
                recognized: true,
                evaluating: in_flight,
                recently_approved: !passive && approved_recently,
                question: false,
                escalated: p.review.as_ref() == Some(&prompt.id),
                queued: false,
            })
            .visible;
            settling = true;
            let visible = Card::observe(
                &mut p.card,
                &prompt.id,
                eligible.then_some(Evidence::Local),
                Instant::now(),
            );
            let mut defer_action: Option<(Value, Prompt, u64, Value)> = None;
            if visible {
                agent["blockKind"] = json!("permission");
                let (under_cap, repeated) = p.guard.limits(&prompt.command);
                if !passive
                    && self.owns(&pane)
                    && !prompt.reject.is_empty()
                    && p.review.as_ref() == Some(&prompt.id)
                    && p.sent.as_ref().is_none_or(|(id, _)| id != &prompt.id)
                    && under_cap
                    && !repeated
                {
                    if let Some(timeout_ms) = auto_defer_ms(&config) {
                        let mut since = match &p.defer_since {
                            Some((id, when)) if id == &prompt.id => *when,
                            _ => {
                                p.defer_since = Some((prompt.id.clone(), at));
                                at
                            }
                        };
                        let last_tick = match &p.defer_last_tick {
                            Some((id, when)) if id == &prompt.id => *when,
                            _ => at,
                        };
                        p.defer_last_tick = Some((prompt.id.clone(), at));
                        let hold_until = p
                            .defer_hold
                            .as_ref()
                            .filter(|(id, _)| id == &prompt.id)
                            .map(|(_, until)| *until);
                        if hold_until == Some(u64::MAX) {
                            agent["deferPaused"] = json!(true);
                        } else if hold_until.is_some_and(|until| at < until) {
                            since = since.saturating_add(at.saturating_sub(last_tick));
                            p.defer_since = Some((prompt.id.clone(), since));
                            agent["deferPaused"] = json!(true);
                            agent["deferAt"] = json!(since.saturating_add(timeout_ms));
                        } else {
                            let defer_at = since.saturating_add(timeout_ms);
                            if at < defer_at {
                                agent["deferAt"] = json!(defer_at);
                            } else if p.guard.reject(&prompt.command, true) {
                                p.sent = Some((prompt.id.clone(), at));
                                p.defer_since = None;
                                p.defer_hold = None;
                                p.defer_last_tick = None;
                                p.card = None;
                                let epoch = p.epoch;
                                let event = json!({
                                    "at": at,
                                    "pane": pane,
                                    "session": session,
                                    "cwd": s(agent, "cwd"),
                                    "harness": s(agent, "kind"),
                                    "profile": s(agent, "profile"),
                                    "source": "tui",
                                    "verdict": "defer",
                                    "rawVerdict": "defer",
                                    "shadow": false,
                                    "away": away(&config),
                                    "command": prompt.command,
                                    "reason": "timed out waiting for user (auto-deferred)",
                                });
                                defer_action = Some((agent.clone(), prompt.clone(), epoch, event));
                                agent["status"] = json!("working");
                                agent["screen"] = json!("");
                            }
                        }
                    }
                }
            }
            if let Some((frame, job, epoch, event)) = defer_action {
                state.children.decision(&pane, "defer", at);
                if let Err(e) = self.record(&mut state, event).await {
                    eprintln!("gate: defer audit failed: {e}");
                }
                let gate = self.clone();
                tokio::spawn(async move {
                    gate.deliver_defer(frame, job, epoch).await;
                });
                continue;
            }
            if visible && redraw && matched_ask {
                state.pane(&pane).audited = Some(prompt.id.clone());
            } else if visible {
                self.audit_permission(
                    &mut state,
                    agent,
                    "Permission Guard requested manual review",
                )
                .await;
            } else {
                agent["status"] = json!("working");
                agent["screen"] = json!("");
            }
        }
        settling
    }
    async fn dispatch(&self, frame: Value, mut prompt: Prompt, epoch: u64) {
        let intent = self.state.lock().await.config["mode"] == "intent";
        let recovered = prompt.recover(&frame, intent).await;
        if let Some(path) = &recovered {
            prompt.tool = "write_file";
            prompt.command = format!("create_file {}", path.display());
            prompt.clipped = false;
        }
        let pane = s(&frame, "pane");
        let parsed_opts = menu_options(s(&frame, "screen"), pane);
        let options: Vec<String> = if parsed_opts.is_empty() {
            vec!["Yes".into(), "No".into()]
        } else {
            parsed_opts
                .iter()
                .map(|o| format!("{}. {}", s(o, "key"), s(o, "label")))
                .collect()
        };
        let req = json!({"pane":pane,"session":frame["session"],"profile":frame["profile"],"harness":frame["kind"],"tool":prompt.tool,"reason":prompt.reason,"cwd":frame["cwd"],"command":prompt.command,"hasOneTimeYes":prompt.once,"truncated":prompt.clipped,"options":options});
        let result = self
            .evaluate(&req, false, true)
            .await
            .unwrap_or_else(|_| ask("evaluation failed"));
        self.deliver(frame, prompt, epoch, recovered, result).await;
    }

    async fn deliver(
        &self,
        frame: Value,
        prompt: Prompt,
        epoch: u64,
        recovered: Option<PathBuf>,
        result: Value,
    ) {
        let pane = s(&frame, "pane");
        let remote = pane.contains('/');
        let mut claim = Claim::Unavailable;
        let reject = result["decision"] == "deny" && !prompt.reject.is_empty();
        let key = if reject { prompt.reject.as_str() } else { "1" };
        let action = if prompt.once
            && !prompt.clipped
            && (s(&result, "decision") == "allow" || reject)
            && s(&frame, "blockKind") == "permission"
            && self.owns(pane)
        {
            let delay = number(&self.state.lock().await.config["undoMs"]).unwrap_or_default();
            tokio::time::sleep(Duration::from_millis(delay)).await;
            if remote {
                claim = self.claim_answer(pane, &prompt.id).await;
            }
            let live = rpc(&self.core, "terminal.get", json!({"terminal":pane})).await;
            let screen = rpc(
                &self.core,
                "terminal.read",
                json!({"terminal":pane,"lines":0}),
            )
            .await;
            let live_screen = screen.as_ref().ok().map(|v| s(v, "text"));
            let live_ok = live.is_ok_and(|v| {
                if remote
                    && (v["state"] != "live"
                        || v["address"] != pane
                        || crate::terminal::kind(&v) != s(&frame, "kind")
                        || s(&v["labels"], "reflex.session") != s(&frame, "session")
                        || number(&v["status_ms"]).map(|ms| ms % 1_000_000_000)
                            != number(frame.get("sourceSeq").unwrap_or(&frame["seq"]))
                        || number(&v["status_ms"]).is_none())
                {
                    return false;
                }
                if v["state"] == "finished" {
                    return false;
                }
                if v["status"]["state"] == "blocked"
                    && v["status"]["kind"] == "permission"
                    && number(&v["status_ms"]).map(|n| n % 1_000_000_000)
                        == number(frame.get("sourceSeq").unwrap_or(&frame["seq"]))
                {
                    return true;
                }
                s(&frame, "kind") == "agy"
                    && (matches!(s(&v["status"], "state"), "" | "working")
                        || (v["status"]["state"] == "blocked"
                            && v["status"]["kind"] == "permission"))
                    && live_screen.is_some_and(|text| agy::focused_permission(text, pane))
            });
            let screen_ok = live_screen.is_some_and(|text| {
                text == s(&frame, "screen")
                    || (s(&frame, "kind") == "agy"
                        && prompt.active_prompt.as_deref().is_some_and(|expected| {
                            agy::parse(text, pane).is_some_and(|live_menu| {
                                live_menu.active_prompt == expected
                                    && live_menu.focused
                                    && !live_menu.clipped
                            })
                        }))
                    || (matches!(s(&frame, "kind"), "claude" | "codex")
                        && !prompt.command.is_empty()
                        && {
                            let mut live_frame = frame.clone();
                            live_frame["screen"] = json!(text);
                            Prompt::parse(&live_frame).is_some_and(|live_p| {
                                live_p.tool == prompt.tool
                                    && live_p.command == prompt.command
                                    && live_p.once == prompt.once
                                    && !live_p.clipped
                            })
                        })
            });
            live_ok
                && screen_ok
                && match recovered.as_ref() {
                    Some(path) => {
                        new_file(
                            s(&frame, "cwd"),
                            prompt.create.as_deref().unwrap_or_default(),
                        )
                        .await
                        .as_ref()
                            == Some(path)
                    }
                    None => true,
                }
        } else {
            false
        };
        let mut state = self.state.lock().await;
        let enabled = (recovered.is_none() || state.config["mode"] == "intent")
            && s(&state.config, "mode") != "off"
            && !yes(&state.config["shadow"]);
        let p = state.pane(pane);
        if p.epoch != epoch || p.evaluating.as_ref() != Some(&prompt.id) {
            return;
        }
        p.evaluating = None;
        if p.pending_prompt(s(&frame, "session"), &prompt, now()) {
            return;
        }
        // A hook can finish while a terminal evaluation is outstanding.
        if p.hook_review(s(&frame, "session"), &prompt, now(), s(&frame, "kind")) {
            p.review = Some(prompt.id);
            return;
        }
        let delivery = reflex_policies::Answer::run(&reflex_policies::AnswerInput {
            same: action,
            clipped: prompt.clipped,
            menu: prompt.once,
            draft: false,
            manual: false,
            first: true,
            sent: p.sent.as_ref().is_some_and(|(id, _)| *id == prompt.id),
        });
        let eligible = delivery.press && !p.guard.vetoed() && enabled;
        let press = if remote {
            if matches!(claim, Claim::Taken) && eligible {
                // Let the winner clear the menu. Surface it if it stays stuck.
                p.sent = Some((prompt.id, now()));
                return;
            }
            let mut rule = RemoteAnswer::new(RemoteAnswerParams {}).expect("initial reservation");
            rule.step(RemoteAnswerInput {
                fresh: matches!(claim, Claim::Won),
                owned: self.owns(pane),
                live: action,
                eligible,
            })
            .expect("bounded answer");
            rule.state().presses == 1
        } else {
            eligible
        };
        let approved = s(&result, "decision") == "allow";
        let actionable = prompt.once && !prompt.clipped;
        let should_press = press && (!reject || p.guard.reject(&prompt.command, true));
        if !should_press {
            let esc = Escalation::run(&EscalationInput {
                enabled: enabled && !p.guard.vetoed(),
                approved,
                rejected: reject,
                actionable,
                pressed: false,
                screen_drifted: !action,
                send_failed: false,
            });
            if esc.escalate {
                if enabled && result["verdict"] == "ask" && result["jevMs"].is_number() {
                    p.audited = Some(prompt.id.clone());
                }
                p.review = Some(prompt.id);
            }
            return;
        }
        p.sent = Some((prompt.id.clone(), now()));
        drop(state);
        if rpc(
            &self.core,
            "terminal.keys",
            json!({"terminal":pane,"keys":[key]}),
        )
        .await
        .is_err()
        {
            let mut state = self.state.lock().await;
            let p = state.pane(pane);
            if p.epoch == epoch {
                if reject && p.steer.is_none() {
                    p.guard.finish_steer();
                }
                p.review = Some(prompt.id)
            }
        } else if reject {
            let mut state = self.state.lock().await;
            let p = state.pane(pane);
            if p.epoch == epoch && p.guard.state().pending && !p.guard.vetoed() {
                p.steer = Some((s(&frame, "session").to_owned(), now(), SteerKind::Blocked))
            }
        }
    }

    async fn deliver_defer(&self, frame: Value, prompt: Prompt, epoch: u64) {
        let pane = s(&frame, "pane");
        let live = rpc(&self.core, "terminal.get", json!({"terminal":pane})).await;
        let screen = rpc(
            &self.core,
            "terminal.read",
            json!({"terminal":pane,"lines":0}),
        )
        .await;
        let live_screen = screen.as_ref().ok().map(|v| s(v, "text"));
        let live_ok = live.is_ok_and(|v| {
            v["state"] != "finished"
                && (v["status"]["state"] == "blocked"
                    || (s(&frame, "kind") == "agy"
                        && live_screen.is_some_and(|text| agy::focused_permission(text, pane))))
        });
        let screen_ok = live_screen.is_some_and(|text| {
            text == s(&frame, "screen")
                || same_prompt(s(&frame, "screen"), text, pane)
                || (s(&frame, "kind") == "agy"
                    && prompt.active_prompt.as_deref().is_some_and(|expected| {
                        agy::parse(text, pane).is_some_and(|live_menu| {
                            live_menu.active_prompt == expected && live_menu.focused
                        })
                    }))
        });
        let send_ok = if live_ok && screen_ok && !prompt.reject.is_empty() {
            rpc(
                &self.core,
                "terminal.keys",
                json!({"terminal":pane,"keys":[prompt.reject]}),
            )
            .await
            .is_ok()
        } else {
            false
        };
        let mut state = self.state.lock().await;
        let p = state.pane(pane);
        if p.epoch != epoch {
            return;
        }
        if send_ok && p.guard.state().pending && !p.guard.vetoed() {
            p.steer = Some((s(&frame, "session").to_owned(), now(), SteerKind::Deferred));
        } else {
            if p.steer.is_none() {
                p.guard.finish_steer();
            }
            if live_ok && screen_ok {
                p.review = Some(prompt.id);
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clipped_review_only_reuses_manual_decisions_in_same_session() {
        let mut p = Pane::default();
        let mut prompt = Prompt::parse(&menu()).unwrap();
        prompt.command.clear();
        prompt.clipped = true;
        p.decisions
            .push_front(("session".into(), "full".into(), 100, "ask".into()));
        assert!(p.needs_review("session", &prompt, 81000, true));
        assert!(!p.needs_review("other", &prompt, 81000, true));
        assert!(!p.needs_review("", &prompt, 81000, true));
        assert!(!p.needs_review("session", &prompt, 91000, true));
        assert!(!p.needs_review("session", &prompt, 81000, false));
        p.decisions
            .push_front(("session".into(), "next".into(), 200, "approve".into()));
        assert!(!p.needs_review("session", &prompt, 81000, true));
        // Codex can reuse a manual review but never a grant from a clipped frame.
        assert!(!p.recently_approved("session", &prompt, 300, false));
    }
    #[tokio::test]
    async fn remote_delivery_checks_the_live_terminal() -> Result<()> {
        let screen = "Command\n───────────────────────────\nRequesting permission for:\n  git status\n\nRun this command?\n> 1. Yes, run command\n  2. No, cancel\n↑/↓ Navigate · tab Amend\nesc to cancel";
        let pane = "workbench/t2n";
        let frame = json!({"pane":pane,"session":"","kind":"agy","seq":7,
            "status":"blocked","blockKind":"permission","screen":screen});
        let prompt = Prompt::parse(&frame).unwrap();
        assert!(prompt.once && !prompt.clipped);
        let mut alias = frame.clone();
        alias["pane"] = json!("another-name/t2n");
        assert_eq!(prompt.id, Prompt::parse(&alias).unwrap().id);
        for case in [
            "ok", "lost", "offline", "changed", "stale", "wrong", "unowned", "veto",
        ] {
            let tmp = tempfile::tempdir_in("/tmp")?;
            let path = tmp.path().join("core.sock");
            let server = UnixListener::bind(&path)?;
            let gate = Gate::new(tmp.path(), path.to_str().unwrap()).await?;
            if case != "unowned" {
                fs::create_dir_all(tmp.path().join("boat/machines/workbench")).await?;
            }
            let epoch = {
                let mut st = gate.state.lock().await;
                st.config = json!({"mode":"intent"});
                let p = st.pane(pane);
                p.evaluating = Some(prompt.id.clone());
                if case == "veto" {
                    p.guard.change(super::super::turn::Operation::Veto);
                }
                p.epoch
            };
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let worker = tokio::spawn(async move {
                loop {
                    let (mut sock, _) = server.accept().await.unwrap();
                    let mut line = String::new();
                    BufReader::new(&mut sock)
                        .read_line(&mut line)
                        .await
                        .unwrap();
                    let req: Value = serde_json::from_str(&line).unwrap();
                    let args = &req["params"];
                    if req["method"] != "machine.list" {
                        tx.send(req.clone()).unwrap();
                    }
                    let result = match s(&req, "method") {
                        "machine.list" => json!({"machines":[]}),
                        "machine.exec" => json!({"code":if case=="lost"{3}else{0}}),
                        "terminal.get" if case == "offline" => continue,
                        "terminal.get" => json!({"address":if case=="wrong"{"other/t2n"}else{pane},
                            "state":"live","status_ms":if case=="stale"{8}else{7},
                            "status":{"app":"antigravity","state":"working"}}),
                        "terminal.read" => {
                            json!({"text":if case=="changed"{screen.replace("git status","git diff")}else{screen.to_owned()}})
                        }
                        "terminal.keys" => json!({"ok":true}),
                        _ => panic!("unexpected request {args}"),
                    };
                    sock.write_all(format!("{}\n", json!({"result":result})).as_bytes())
                        .await
                        .unwrap();
                }
            });
            gate.deliver(
                frame.clone(),
                prompt.clone(),
                epoch,
                None,
                json!({"decision":"allow"}),
            )
            .await;
            worker.abort();
            let mut keys = vec![];
            while let Ok(req) = rx.try_recv() {
                assert_ne!(case, "unowned");
                if req["method"] == "machine.exec" {
                    assert_eq!(req["params"]["on"], "workbench");
                    assert_eq!(req["params"]["argv"][4], prompt.id);
                } else {
                    assert_eq!(req["params"]["terminal"], pane);
                    if req["method"] == "terminal.keys" {
                        keys.push(req["params"]["keys"].clone());
                    }
                }
            }
            assert_eq!(
                keys,
                if case == "ok" {
                    vec![json!(["1"])]
                } else {
                    vec![]
                },
                "{case}"
            );
        }
        Ok(())
    }
    fn menu() -> Value {
        json!({"pane":"t1","kind":"claude","session":"session","status":"blocked","blockKind":"permission","seq":1,"screen":"… 30 more lines\n Do you want to proceed?\n ❯ 1. Yes\n   2. No"})
    }
    #[tokio::test]
    async fn unparsed_permission_and_recently_approved_never_flash() {
        let d = tempfile::tempdir().unwrap();
        let g = Gate::new(d.path(), "").await.unwrap();
        g.api("/api/gate/config", &json!({"mode":"intent","shadow":false}))
            .await
            .unwrap();

        // 1. Unparsed partial permission frame (blockKind=permission, screen missing prompt)
        let mut partial = menu();
        partial["screen"] = json!("Running Bash tool…");
        let mut agents = vec![partial];
        g.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "working", "unparsed permission must not flash");

        // 2. Hook-approved prompt still visible on screen while TUI dismisses modal
        {
            let mut st = g.state.lock().await;
            let p = st.pane("t1");
            p.last_hook = now();
            p.decisions.push_front((
                "session".into(),
                "git status".into(),
                now(),
                "approve".into(),
            ));
        }
        let mut agents = vec![menu()];
        g.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "working", "recently approved permission must not flash");
        assert!(g.state.lock().await.events.is_empty());

        // 3. Hook-backed clipped Claude frame gets hook_grace instead of instant flash
        {
            let mut st = g.state.lock().await;
            let p = st.pane("t1");
            p.decisions.clear();
            p.last_hook = now().saturating_sub(10_000); // > 4s old, but pane uses hooks
            p.first_seen = None;
        }
        let mut agents = vec![menu()];
        g.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "working", "clipped Claude frame must wait for hook_grace");
        assert!(g.state.lock().await.events.is_empty());

        // 4. Genuine escalation starts a candidate. A second stable observation surfaces it.
        {
            let mut st = g.state.lock().await;
            let p = st.pane("t1");
            p.decisions.push_front((
                "session".into(),
                "git reset --hard".into(),
                now(),
                "ask".into(),
            ));
        }
        let mut agents = vec![menu()];
        g.poll(&mut agents).await;
        assert_eq!(
            agents[0]["status"], "working",
            "first escalation must not flash"
        );
        tokio::time::sleep(Duration::from_millis(1220)).await;
        let mut agents = vec![menu()];
        g.poll(&mut agents).await;
        assert_eq!(
            agents[0]["status"], "blocked",
            "genuine ask escalation must surface"
        );

        // 5. Parallel background activity above the Claude modal & typing in "Other"
        //    must keep the exact same prompt.id and never flash/reset p.review.
        let modal_base = "Bash command\nRun tests\n────────────────────────\ncd ~/repo\n────────────────────────\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again for: cd *\n  3. Yes, and switch to auto mode\n  4. No\n  5. Other\ntab to amend · esc to cancel";
        let mut a1 = menu();
        a1["screen"] = json!(format!("• Reading 3 files…\n  └ a.png\n────────────────────────\n{modal_base}"));
        let mut a2 = menu();
        a2["screen"] = json!(format!("✓ Read 3 files\n• Running watcher (12s)\n────────────────────────\n{}", modal_base.replace("❯ 1. Yes", "  1. Yes").replace("  5. Other", "❯ 5. Other: use staging instead")));
        let p1 = Prompt::parse(&a1).unwrap();
        let p2 = Prompt::parse(&a2).unwrap();
        assert_eq!(p1.id, p2.id, "background activity and typing in Other must keep stable prompt.id");
        assert!(same_prompt(s(&a1, "screen"), s(&a2, "screen"), "t1"));

        // 6. Claude subagent Tool use (Web Search) & complete multi-line Bash parse cleanly
        let mut ws = menu();
        ws["screen"] = json!(
            "Tool use · from the general-purpose agent · 1 of 3\n\
             │ Claude wants to search the web for: Midtown Lawn Care LLC\n\
             ────────────────────────\n\
             Web Search(\"Midtown Lawn Care LLC\")\n\
             ────────────────────────\n\
             Do you want to proceed?\n\
             ❯ 1. Yes\n\
               2. Yes, and don't ask again for Web Search commands in ~/VCS/linkme\n\
               3. No\n"
        );
        let p_ws = Prompt::parse(&ws).unwrap();
        assert_eq!(p_ws.tool, "WebSearch");
        assert_eq!(p_ws.command, "Web Search(\"Midtown Lawn Care LLC\")");
        assert!(p_ws.once && !p_ws.clipped, "Web Search Tool use must be actionable and unclipped");

        let mut ml = menu();
        ml["screen"] = json!(
            "Bash command\n\
             Run the agent tests\n\
             ────────────────────────\n\
             │ cd ~/checkouts/si-jobs-web-look5 || exit 1\n\
             │ cat runs/ol3/result.txt\n\
             ────────────────────────\n\
             │ This command changes folder\n\
             Do you want to proceed?\n\
             ❯ 1. Yes\n\
               2. Yes, and don't ask again for: cd *\n\
               3. Yes, and switch to auto mode\n\
               4. No\n"
        );
        let p_ml = Prompt::parse(&ml).unwrap();
        assert!(p_ml.once && !p_ml.clipped, "complete multi-line Bash with 4. No must be actionable");
        assert!(p_ml.command.contains("cd ~/checkouts/si-jobs-web-look5"));
    }

    #[tokio::test]
    async fn redraw_and_remote_owner_are_not_permissions() {
        let d = tempfile::tempdir().unwrap();
        let gate = Gate::new(d.path(), "").await.unwrap();
        let mut frame = menu();
        frame["screen"] = json!("Do you want to proceed?");
        let mut agents = vec![frame];
        gate.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "working");
        let mut remote = menu();
        remote["pane"] = json!("other/t1");
        let mut agents = vec![remote.clone()];
        gate.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "working");
        let owner = Prompt::parse(&menu()).unwrap().id;
        assert_eq!(owner.len(), 64);
        gate.state
            .lock()
            .await
            .remote_reviews
            .entry("other".to_owned())
            .or_default()
            .update_ids(Instant::now(), Some(HashSet::from([owner.clone()])));
        let mut agents = vec![remote.clone()];
        assert!(gate.poll(&mut agents).await);
        assert_eq!(agents[0]["status"], "working");
        tokio::time::sleep(Duration::from_millis(1220)).await;
        let expected_defer_at = now() + 90_000;
        gate.state
            .lock()
            .await
            .remote_reviews
            .get_mut("other")
            .unwrap()
            .update(
                Instant::now(),
                Some(HashMap::from([(
                    owner.clone(),
                    remote::ReviewMeta {
                        defer_at: Some(expected_defer_at),
                        defer_paused: false,
                    },
                )])),
            );
        let mut agents = vec![remote.clone()];
        gate.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "blocked");
        assert_eq!(agents[0]["deferAt"], expected_defer_at);
        assert!(agents[0]["deferPaused"].is_null());
        // Local hold on a remote pane optimistically marks it paused/held.
        gate.hold("other/t1", 20_000, true).await;
        let mut agents = vec![remote.clone()];
        gate.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "blocked");
        assert_eq!(agents[0]["deferPaused"], true);
        assert!(agents[0]["deferAt"].is_null());
        // A failed fetch is not a withdrawal. A successful empty reply is.
        gate.state
            .lock()
            .await
            .remote_reviews
            .get_mut("other")
            .unwrap()
            .update(Instant::now(), None);
        let mut agents = vec![remote.clone()];
        gate.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "blocked");
        gate.state
            .lock()
            .await
            .remote_reviews
            .get_mut("other")
            .unwrap()
            .update_ids(Instant::now(), Some(HashSet::new()));
        let mut agents = vec![remote];
        gate.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "working");
    }
    #[tokio::test]
    async fn clipped_creation_requires_an_absent_local_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut a = menu();
        a["cwd"] = json!(root);
        a["screen"] = json!("… 30 more lines\nDo you want to create main.rs?\n❯ 1. Yes\n  2. No");
        let p = Prompt::parse(&a).unwrap();
        assert!(p.once && p.clipped);
        assert_eq!(p.recover(&a, true).await, Some(root.join("main.rs")));
        assert_eq!(p.recover(&a, false).await, None);
        a["pane"] = json!("peer/t1");
        assert_eq!(p.recover(&a, true).await, None);
        a["pane"] = json!("t1");
        std::os::unix::fs::symlink("absent", root.join("main.rs")).unwrap();
        assert_eq!(p.recover(&a, true).await, None);
        std::os::unix::fs::symlink(&root, root.join("link")).unwrap();
        for f in [".config", "../bad", "/tmp/file.rs", "link/escape", "foo…rs"] {
            assert_eq!(new_file(root.to_str().unwrap(), f).await, None);
        }
    }
    #[test]
    fn agy_soft_wrap_can_only_preserve_review() {
        let mut pane = Pane::default();
        let mut p = Prompt::parse(&menu()).unwrap();
        p.tool = "Bash";
        p.command = "wc -l src/test -parity.rs".into();
        pane.decisions.push_front(("root".into(), "wc -l src/test-parity.rs".into(), 1, "ask".into()));
        assert!(pane.hook_review("", &p, 2, "agy"));
        assert!(!pane.hook_review("other", &p, 2, "agy"));
        assert!(!pane.hook_review("", &p, 90001, "agy"));
        assert!(!pane.hook_review("", &p, 2, "codex"));
        pane.decisions[0].3 = "approve".into();
        assert!(!pane.hook_review("", &p, 2, "agy"));
    }
    #[test]
    fn hidden_lines_can_keep_a_manual_card_but_never_supply_an_approval() {
        let mut pane = Pane::default();
        let mut prompt = Prompt::parse(&menu()).unwrap();
        prompt.tool = "Bash";
        prompt.clipped = true;
        pane.decisions.push_front(("s".into(), "tool inspect --format json --limit 10".into(), 100, "ask".into()));
        for ending in ["...", "…", "\n⋯ (2 lines hidden)"] {
            prompt.command = format!("tool inspect --format{ending}");
            assert!(pane.hook_review("s", &prompt, 200, "agy"));
            assert!(!pane.hook_review("other", &prompt, 200, "agy"));
            assert!(!pane.hook_review("s", &prompt, 90200, "agy"));
            assert!(!pane.hook_review("s", &prompt, 200, "claude"));
            pane.decisions[0].3 = "approve".into();
            assert!(!pane.hook_review("s", &prompt, 200, "agy"));
            assert!(!pane.recently_approved("s", &prompt, 200, false));
            pane.decisions[0].3 = "ask".into();
        }
        prompt.command = "tool...".into();
        assert!(!pane.hook_review("", &prompt, 200, "agy"));
    }
    #[test]
    fn sessionless_redraw_reuses_only_the_current_manual_review() {
        let mut pane = Pane::default();
        let mut p = Prompt::parse(&menu()).unwrap();
        p.command = "supercomputer batch fetch runs/check01".into();
        pane.decisions.push_front(("root".into(), p.command.clone(), 1, "ask".into()));
        assert!(pane.manual_redraw("", &p, 240000, "codex"));
        assert!(!pane.manual_redraw("other", &p, 2, "codex"));
        assert!(!pane.manual_redraw("", &p, 300001, "codex"));
        pane.decisions.push_front(("root".into(), p.command.clone(), 2, "approve".into()));
        assert!(!pane.manual_redraw("", &p, 3, "codex"));
    }
    #[test]
    fn clipped_is_manual() {
        let p = Prompt::parse(&menu()).unwrap();
        assert!(p.clipped && !p.once);
        let mut a = menu();
        a["screen"] =
            json!("Bash command\n git status\n Do you want to proceed?\n ❯ 1. Yes\n   2. No");
        let p = Prompt::parse(&a).unwrap();
        assert_eq!(p.command, "git status");
        assert!(p.once && !p.clipped);
    }
    #[tokio::test]
    async fn prehook_owns_clipped_frame_until_turn_changes() {
        let dir = tempfile::tempdir().unwrap();
        let g = Gate::new(dir.path(), "").await.unwrap();
        g.api(
            "/api/gate/config",
            &json!({"mode":"intent","shadow":false,"away":"off"}),
        )
        .await
        .unwrap();
        g.api("/api/gate",&json!({"harness":"claude","pane":"t1","tool":"Bash","session":"session","preOnly":true,"hookEvent":"PreToolUse","command":"git status"})).await.unwrap();
        let mut agents = vec![menu()];
        g.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "working");
        assert!(g.state.lock().await.events.is_empty());
        g.turn("t1", "next").await;
        let mut agents = vec![menu()];
        g.poll(&mut agents).await;
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let mut a = vec![menu()];
                g.poll(&mut a).await;
                if a[0]["status"] == "blocked" {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(g.state.lock().await.events.len(), 1);
    }
}

fn hotkey_options(screen: &str, pane: &str) -> Vec<Value> {
    let Some(alert) = agy::subagent_alert(screen) else {
        return vec![];
    };
    let mut out = Vec::new();
    for seg in alert.footer.split(['·', '•', '|']) {
        let seg = seg.trim();
        let Some((key, verb)) = seg.split_once(char::is_whitespace) else {
            continue;
        };
        let key_lower = key.trim().to_ascii_lowercase();
        let verb = verb.trim();
        if verb.is_empty() || !matches!(key_lower.as_str(), "ctrl+k" | "alt+j") {
            continue;
        }
        let mut chars = verb.chars();
        let cap = match chars.next() {
            Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
            None => continue,
        };
        let num = (out.len() + 1).to_string();
        out.push(json!({
            "key": num,
            "label": format!("{cap} ({key_lower})"),
            "action": {"type": "press", "key": key_lower, "pane": pane}
        }));
    }
    if out.len() >= 2 {
        out
    } else {
        vec![]
    }
}

pub fn focused_permission(kind: &str, screen: &str, pane: &str) -> bool {
    if screen
        .lines()
        .rev()
        .take(4)
        .any(|l| l.contains("Queued") && l.contains("ctrl+enter to send now"))
    {
        return false;
    }
    match kind {
        "agy" => agy::focused_permission(screen, pane),
        "codex" => codex::parse(screen, pane).is_some_and(|m| m.actionable),
        "claude" => {
            let lines: Vec<_> = screen
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .collect();
            let tail = &lines[lines.len().saturating_sub(14)..];
            let has_esc = tail
                .last()
                .is_some_and(|l| l.to_ascii_lowercase().contains("esc to cancel"));
            if !has_esc {
                return false;
            }
            let Some(first) = tail
                .iter()
                .rposition(|l| l.trim_start_matches('❯').trim_start().starts_with("1. Yes"))
            else {
                return false;
            };
            let Some(head) = first.checked_sub(1).and_then(|i| tail.get(i)) else {
                return false;
            };
            (*head == "Do you want to proceed?" || edit_heading(head).is_some())
                && tail[first..].iter().any(|l| l.starts_with("❯ "))
                && tail[first..].iter().any(|l| {
                    matches!(
                        l.trim_start_matches('❯').trim_start(),
                        "2. No"
                            | "3. No"
                            | "2. No, and tell Claude what to do differently"
                            | "3. No, and tell Claude what to do differently"
                    )
                })
        }
        _ => false,
    }
}

// Codex can keep working while a follow-up waits. Only a live footer
// distinguishes these menus from numbered lists in the transcript.
pub fn codex_question(screen: &str, pane: &str) -> Option<(String, Vec<Value>)> {
    use std::sync::LazyLock;
    static COUNT: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"^\? ([1-9]\d*) questions?(?: · (?:\d+[hms] ?)+)?$").unwrap()
    });
    static FOOTER: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
        r"(?i)^enter submit .*?\bskip\b.*? (?:main prompt|prev question)(?: \S+ (?:next question|queued messages))?$").unwrap()
    });
    if !screen.contains("submit") && !screen.contains("⇧← to answer") {
        return None;
    }
    let rows: Vec<_> = screen.trim_end().lines().map(str::trim).collect();
    let compact: Vec<_> = rows.iter().copied().filter(|r| !r.is_empty()).collect();
    if let Some(at) = compact
        .iter()
        .rposition(|r| *r == "• Queued follow-up inputs")
    {
        let tail = &compact[at..];
        if (4..=9).contains(&tail.len())
            && tail[2] == "⇧← to answer"
            && (tail[3] == "›" || tail[3].starts_with("› "))
            && !tail[4..]
                .iter()
                .any(|r| r.starts_with('›') || r.contains("submit"))
        {
            let count = COUNT.captures(tail[1])?;
            let body = if &count[1] == "1" {
                "Codex has a question for you.".into()
            } else {
                format!("Codex has {} questions for you.", &count[1])
            };
            return Some((
                body,
                vec![
                    json!({"key":"r","label":"Review questions","action":{"type":"press","key":"shift-left","pane":pane}}),
                ],
            ));
        }
    }
    let end = rows.iter().rposition(|r| r.ends_with(". Other"))?;
    let footer = rows[end + 1..]
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if !FOOTER.is_match(&footer) {
        return None;
    }
    let first = rows[..end].iter().rposition(|r| {
        r.trim_start_matches(['›', '❯'])
            .trim_start()
            .starts_with("1. ")
    })?;
    let options = menu_options(&rows[first..].join("\n"), pane);
    if options.len() < 2 || options.last()?["label"] != "Other" {
        return None;
    }
    let mut title = rows[..first]
        .iter()
        .rev()
        .skip_while(|r| r.is_empty())
        .take_while(|r| !r.is_empty() && **r != "• Queued follow-up inputs")
        .copied()
        .collect::<Vec<_>>();
    if title.is_empty() {
        return None;
    }
    title.reverse();
    let mut body = title.join(" ");
    for opt in &options {
        body.push_str(&format!("\n{}. {}", s(opt, "key"), s(opt, "label")));
    }
    Some((body, options))
}

pub fn focused_question(screen: &str, pane: &str) -> bool {
    agy::focused_question(screen, pane)
}

fn folder_trust_parse(screen: &str, pane: &str) -> Option<(String, Vec<Value>)> {
    let mut lines: Vec<_> = screen
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if let Some(at) = lines
        .iter()
        .rposition(|l| l.contains("Queued") && l.contains("ctrl+enter to send now"))
    {
        lines.drain(..=at);
    }
    let rows = &lines[lines.len().saturating_sub(24)..];
    if rows.is_empty() {
        return None;
    }
    let q_idx = rows.iter().rposition(|l| {
        *l == "Do you trust the contents of this project?"
            || *l == "Trust this folder?"
            || *l == "Do you trust this folder?"
            || (l.starts_with("Quick safety check:") && l.to_ascii_lowercase().contains("trust"))
    })?;
    let after_q = &rows[q_idx + 1..];
    if after_q.len() < 3 {
        return None;
    }
    let parse_choice = |row: &str| -> Option<(bool, Option<char>, &'static str)> {
        let mut rest = row.trim();
        let marked = if let Some(first) = rest.chars().next() {
            if matches!(first, '❯' | '›' | '>' | '▶' | '●') {
                rest = rest[first.len_utf8()..].trim_start();
                true
            } else {
                false
            }
        } else {
            false
        };
        let mut numbered = None;
        let mut chars = rest.chars();
        if let (Some(d @ ('1' | '2')), Some('.' | ')')) = (chars.next(), chars.next()) {
            let after = chars.as_str();
            if let Some(lbl) = after.strip_prefix(char::is_whitespace) {
                numbered = Some(d);
                rest = lbl.trim();
            }
        }
        let canonical = match rest {
            "Yes, I trust this folder" => "Yes, I trust this folder",
            "No, exit" => "No, exit",
            "Trust and continue" => "Trust and continue",
            "Back to Agent Command Center" => "Back to Agent Command Center",
            _ => return None,
        };
        Some((marked, numbered, canonical))
    };
    let mut found: Vec<(usize, bool, Option<char>, &'static str)> = Vec::new();
    for (offset, row) in after_q.iter().enumerate() {
        if let Some((marked, numbered, label)) = parse_choice(row) {
            found.push((q_idx + 1 + offset, marked, numbered, label));
        }
    }
    if found.len() != 2 || found[1].0 != found[0].0 + 1 {
        return None;
    }
    let pair = (found[0].3, found[1].3);
    let valid_pair = matches!(
        pair,
        ("Yes, I trust this folder", "No, exit")
            | ("No, exit", "Yes, I trust this folder")
            | ("Trust and continue", "Back to Agent Command Center")
            | ("Back to Agent Command Center", "Trust and continue")
    );
    if !valid_pair {
        return None;
    }
    let cursor = match (found[0].1, found[1].1) {
        (true, false) => 0usize,
        (false, true) => 1usize,
        _ => return None,
    };
    let tail = &rows[found[1].0 + 1..];
    if tail.is_empty() || tail.len() > 5 {
        return None;
    }
    if tail.iter().any(|l| {
        let low = l.to_ascii_lowercase();
        l.starts_with(['❯', '›', '>', '▶'])
            || low.contains("send or clear your message")
            || low.contains("ctrl+s to stash")
            || low.contains("ctrl+enter to send now")
            || (low.contains("more lines") && !l.starts_with('↑'))
    }) {
        return None;
    }
    let has_footer = tail.iter().any(|l| {
        let low = l.to_ascii_lowercase();
        (low.contains("↑/↓ navigate") && low.contains("confirm"))
            || low.contains("enter to confirm")
            || low.contains("esc to cancel")
    });
    if !has_footer {
        return None;
    }
    let both_numbered = found[0].2 == Some('1') && found[1].2 == Some('2');
    let choice = |key: &str, label: &str, action: &str| {
        json!({"key":key,"label":label,"action":{"type":"press","key":action,"pane":pane}})
    };
    let options: Vec<Value> = found
        .iter()
        .enumerate()
        .map(|(idx, &(_, _, _, label))| {
            let key = if idx == 0 { "1" } else { "2" };
            let action = if both_numbered {
                key
            } else if idx == cursor {
                "enter"
            } else if idx > cursor {
                "down enter"
            } else {
                "up enter"
            };
            choice(key, label, action)
        })
        .collect();
    let path = rows[..found[0].0]
        .iter()
        .rev()
        .find(|l| l.starts_with('/') || l.starts_with("~/"))
        .copied()
        .unwrap_or("");
    let key = format!(
        "folder-trust\n{}\n{}\n{}",
        rows[q_idx],
        path,
        serde_json::to_string(&options).unwrap_or_default()
    );
    Some((key, options))
}

pub(super) fn folder_trust_prompt(screen: &str) -> bool {
    folder_trust_parse(screen, "").is_some()
}

// Startup/review selection menus (such as Codex's "Hooks need review" prompt)
// that sit in `status=unknown` at launch with numbered options and an
// `enter confirm` / `esc skip` footer. Never auto-approved by Permission Guard.
fn startup_review_parse(screen: &str, pane: &str) -> Option<(String, Vec<Value>)> {
    use std::sync::LazyLock;
    static NUMBER: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^([❯›>▶●]?)\s*([1-9])[.)]\s+(.+)$").unwrap());
    let mut lines: Vec<_> = screen
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if let Some(at) = lines
        .iter()
        .rposition(|l| l.contains("Queued") && l.contains("ctrl+enter to send now"))
    {
        lines.drain(..=at);
    }
    let rows = &lines[lines.len().saturating_sub(24)..];
    if rows.is_empty() {
        return None;
    }
    let mut found: Vec<(usize, bool, String, String)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        if let Some(c) = NUMBER.captures(row) {
            let key = c[2].to_owned();
            if key == "1" {
                found.clear();
            }
            if key.parse::<usize>().ok() != Some(found.len() + 1) {
                found.clear();
                continue;
            }
            found.push((idx, !c[1].is_empty(), key, c[3].trim().to_owned()));
        }
    }
    if found.len() < 2 || found.iter().filter(|f| f.1).count() != 1 {
        return None;
    }
    let first_idx = found[0].0;
    let last_idx = found.last()?.0;
    if last_idx != first_idx + found.len() - 1 {
        return None;
    }
    let tail = &rows[last_idx + 1..];
    if tail.is_empty() || tail.len() > 4 {
        return None;
    }
    if tail.iter().any(|l| {
        let low = l.to_ascii_lowercase();
        l.starts_with(['❯', '›', '>', '▶'])
            || low.contains("send or clear your message")
            || low.contains("ctrl+s to stash")
            || low.contains("ctrl+enter to send now")
            || low.contains("more lines")
    }) {
        return None;
    }
    let has_confirm_footer = tail.iter().any(|l| {
        let low = l.to_ascii_lowercase();
        (low.contains("enter confirm") || low.contains("enter to confirm"))
            && (low.contains("esc skip")
                || low.contains("esc to cancel")
                || low.contains("esc cancel"))
    });
    if !has_confirm_footer {
        return None;
    }
    let header_lines = &rows[..first_idx];
    let has_review_heading = header_lines.iter().any(|l| {
        let low = l.to_ascii_lowercase();
        low == "hooks need review"
            || low.contains("hook is new or changed")
            || low.contains("hooks are new or changed")
            || low.contains("hooks can run outside the sandbox")
            || low.starts_with("review ")
            || low.ends_with('?')
    });
    if !has_review_heading {
        return None;
    }
    // Exclude ordinary tool-execution permission prompts so they go through Permission Guard.
    if header_lines.iter().any(|l| {
        matches!(
            *l,
            "Do you want to proceed?"
                | "Would you like to run the following command?"
                | "Would you like to make the following edits?"
                | "Run this command?"
                | "Accept this file edit?"
                | "Allow creation of this file?"
                | "Bash command"
        ) || edit_heading(l).is_some()
            || l.starts_with("Requesting permission for:")
    }) {
        return None;
    }
    let cursor = found.iter().position(|f| f.1)?;
    let options: Vec<Value> = found
        .iter()
        .enumerate()
        .map(|(idx, (_, _, key, label))| {
            let action = if idx == cursor {
                "enter".to_owned()
            } else if idx > cursor {
                format!("{}enter", "down ".repeat(idx - cursor))
            } else {
                format!("{}enter", "up ".repeat(cursor - idx))
            };
            json!({"key": key, "label": label, "action": {"type": "press", "key": action, "pane": pane}})
        })
        .collect();
    let heading = header_lines
        .iter()
        .copied()
        .rev()
        .take(3)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n");
    let key = format!(
        "startup-review\n{}\n{}",
        heading,
        serde_json::to_string(&options).unwrap_or_default()
    );
    Some((key, options))
}

pub(super) fn startup_review_prompt(screen: &str) -> bool {
    startup_review_parse(screen, "").is_some()
}

fn startup_review_options(screen: &str, pane: &str) -> Vec<Value> {
    startup_review_parse(screen, pane)
        .map(|(_, opts)| opts)
        .unwrap_or_default()
}

fn startup_review_same(expected: &str, live: &str, pane: &str) -> bool {
    matches!(
        (startup_review_parse(expected, pane), startup_review_parse(live, pane)),
        (Some((a, _)), Some((b, _))) if a == b
    )
}

fn folder_trust_options(screen: &str, pane: &str) -> Vec<Value> {
    folder_trust_parse(screen, pane)
        .map(|(_, opts)| opts)
        .unwrap_or_default()
}

fn folder_trust_same(expected: &str, live: &str, pane: &str) -> bool {
    matches!(
        (folder_trust_parse(expected, pane), folder_trust_parse(live, pane)),
        (Some((a, _)), Some((b, _))) if a == b
    )
}

pub fn same_prompt(expected: &str, live: &str, pane: &str) -> bool {
    agy::same_active_prompt(expected, live, pane)
        || claude_same_modal(expected, live)
        || folder_trust_same(expected, live, pane)
        || startup_review_same(expected, live, pane)
}

// Use only the focused group at the bottom of the active screen. A menu that
// could capture keystrokes in a draft or an open editor is terminal-only.
pub fn menu_options(screen: &str, pane: &str) -> Vec<Value> {
    use std::sync::LazyLock;
    static NUMBER: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^([❯›>▶●]?)\s*([1-9])[.)]\s+(.+)$").unwrap());
    let mut lines: Vec<_> = screen
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if let Some(at) = lines
        .iter()
        .rposition(|l| l.contains("Queued") && l.contains("ctrl+enter to send now"))
    {
        lines.drain(..=at);
    }
    let rows_offset = lines.len().saturating_sub(24);
    let rows = &lines[rows_offset..];
    let choice = |key: &str, label: &str, action: &str| json!({"key":key,"label":label,"action":{"type":"press","key":action,"pane":pane}});
    let review = startup_review_options(screen, pane);
    if !review.is_empty() {
        return review;
    }
    if let Some(at) = rows.iter().rposition(|l| *l == "• Queued follow-up inputs") {
        if rows.get(at + 2) == Some(&"⇧← to answer")
            && rows.get(at + 3).is_some_and(|l| l.starts_with('›'))
        {
            return vec![choice("r", "Review questions", "shift-left")];
        }
    }
    let mut options = vec![];
    let mut first = 0;
    let mut last = 0;
    let mut marked = 0;
    for (idx, row) in rows.iter().enumerate() {
        if let Some(c) = NUMBER.captures(row) {
            let key = &c[2];
            if key == "1" {
                options.clear();
                first = idx;
                marked = 0
            }
            if key.parse::<usize>().unwrap() != options.len() + 1 {
                options.clear();
                continue;
            }
            if !c[1].is_empty() {
                marked += 1
            }
            options.push(choice(key, c[3].trim(), key));
            last = idx;
        }
    }
    if marked != 1
        || options.len() < 2
        || rows.len() - last > 7
        || rows[last + 1..]
            .iter()
            .any(|l| l.starts_with(['❯', '›', '>', '▶']))
    {
        let trust = folder_trust_options(screen, pane);
        if !trust.is_empty() {
            return trust;
        }
        return hotkey_options(screen, pane);
    }
    // Scope overflow and draft markers to the active menu (not collapsed
    // tool output like `(ctrl+o to expand)` in scrollback above the prompt).
    // Note: `↑ N more lines` below a Claude menu indicates scrolled-off file/diff
    // preview above the prompt while the numbered options themselves are intact,
    // so keep the clickable UI buttons (auto-approval still marks `partial = true`).
    // Reject `↓ N more lines` (menu choices cut off below) and draft/editor bars.
    let menu_text = rows[first..].join("\n").to_ascii_lowercase();
    let down_overflow = rows[first..].iter().any(|l| {
        let low = l.to_ascii_lowercase();
        low.contains("more lines") && !l.trim_start().starts_with('↑')
    });
    let block_start = rows[..first]
        .iter()
        .rposition(|l| l.chars().count() >= 4 && l.chars().all(|c| matches!(c, '─' | '━' | '═')))
        .unwrap_or(0);
    let block_text = rows[block_start..].join("\n").to_ascii_lowercase();
    if down_overflow
        || [
            "ctrl+o to expand",
            "send or clear your message",
            "ctrl+s to stash",
        ]
        .iter()
        .any(|k| menu_text.contains(k))
        || [
            "allow all for every session",
            "always allow  reject",
            "approval required:",
        ]
        .iter()
        .any(|k| block_text.contains(k))
    {
        return vec![];
    }
    if let Some(q) = rows[..first]
        .iter()
        .rposition(|l| *l == "Do you want to proceed?")
    {
        let abs_q = rows_offset + q;
        let search_start = abs_q.saturating_sub(80);
        if !lines[search_start..abs_q].iter().any(|l| {
            *l == "Bash command"
                || *l == "Run command"
                || l.starts_with("Tool use")
                || is_rule_line(l)
        }) {
            return vec![];
        }
    }
    options
}

#[cfg(test)]
mod menu_tests {
    use super::*;
    #[test]
    fn menus() {
        for prompt in ["Would you like to run the following command?\n $ git status\n› 1. Yes, proceed (y)\n 2. No, cancel\nEnter to confirm","Run this command?\n> 1. Yes, run command\n 2. No, cancel\n↑/↓ Navigate\nEsc to cancel","Bash command\n git status\nDo you want to proceed?\n❯ 1. Yes\n 2. No"]{
 let opts=menu_options(prompt,"t1");assert_eq!(opts.len(),2);assert_eq!(opts[0]["action"]["pane"],"t1");
 for suffix in ["\n↓ 12 more lines","\n❯ editor","\nSend or clear your message to answer","\n└ Queued · ctrl+enter to send now"]{assert!(menu_options(&format!("{prompt}{suffix}"),"t1").is_empty());}
 }
        assert!(menu_options("Do you want to proceed?\n❯ 1. Yes\n 2. No", "x").is_empty());
        // Claude create-file / long-command prompts with `↑ N more lines` (preview scrolled
        // off above) still expose clickable 1/2/3 UI choices while staying clipped for auto-approval.
        let create_scrolled = "\
57 All 74 pairs in the file read (not 87: the file has only 74).
────────────────────────────────────────────────────────────
Do you want to create 3-spanish-blind-read.md?
❯ 1. Yes
  2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session
     (shift+tab)
  3. No
↑ 95 more lines
tab to amend · ctrl+x ctrl+k twice to stop background agents · esc to cancel";
        let create_opts = menu_options(create_scrolled, "t1");
        assert_eq!(create_opts.len(), 3);
        assert_eq!(create_opts[0]["key"], "1");
        assert_eq!(create_opts[2]["key"], "3");
        let parsed_create = Prompt::parse(&json!({
            "pane": "t1", "kind": "claude", "status": "blocked", "blockKind": "permission",
            "screen": create_scrolled,
        }))
        .unwrap();
        assert_eq!(parsed_create.tool, "edit");
        assert_eq!(parsed_create.create.as_deref(), Some("3-spanish-blind-read.md"));
        assert!(parsed_create.once && parsed_create.clipped);
        // Long Bash command (>24 lines above `Do you want to proceed?`) still exposes UI options.
        let mut long_bash = String::from("Bash command\nRun long script\n────────────────────────\n");
        for i in 0..26 {
            long_bash.push_str(&format!("│ echo line {i}\n"));
        }
        long_bash.push_str("────────────────────────\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No\n↑ 12 more lines\n");
        let long_opts = menu_options(&long_bash, "t1");
        assert_eq!(long_opts.len(), 3);
        let parsed_long = Prompt::parse(&json!({
            "pane": "t1", "kind": "claude", "status": "blocked", "blockKind": "permission",
            "screen": long_bash,
        }))
        .unwrap();
        assert!(parsed_long.clipped, "scrolled Bash command must stay clipped for auto-approval");
        // Collapsed scrollback above an AGY command prompt must not hide its menu.
        let agy_with_scrollback = "\
○ Running (reflex cua --on mini ...) (ctrl+o to expand)
... 10 more lines
Command
────────────────────────────────────────────────────────────
Requesting permission for:
  ovnfs land option-a-rust-core && git log -n 2 --oneline

Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with 'ovnfs'
  3. Yes, and always allow for commands that start with 'ovnfs' (Persist to settings.json)
  4. No, cancel

  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command · ctrl+r Review
esc to cancel           Gemini Neon · high · 1 subagent · /agents · ⚑ 1 needs you · alt+[ agents";
        let agy_opts = menu_options(agy_with_scrollback, "p1");
        assert_eq!(agy_opts.len(), 4);
        assert_eq!(agy_opts[0]["key"], "1");
        assert_eq!(agy_opts[0]["label"], "Yes, run command");
        assert_eq!(agy_opts[3]["key"], "4");
        assert_eq!(agy_opts[3]["label"], "No, cancel");
        // Bordered AGY subagent alert card yields ctrl+k / alt+j actions.
        let subagent_alert = "\
│ self needs approval for Bash
│ ──────────────────────────────────────────────────────────
│ ● Bash(gh pr edit 2455)
│ ctrl+k approve · alt+j manage
────────────────────────────────────────────────────────────
>
  ? for shortcuts";
        let alert_opts = menu_options(subagent_alert, "p1");
        assert_eq!(alert_opts.len(), 2);
        assert_eq!(alert_opts[0]["action"]["key"], "ctrl+k");
        assert_eq!(alert_opts[1]["action"]["key"], "alt+j");

        // Clipped AGY subagent alert card (header scrolled off above top rule)
        // still exposes ctrl+k / alt+j actions, pins prompt.id across timer ticks,
        // stays non-actionable for TUI auto-approval, and retains a recent hook ask.
        let clipped_subagent = "\
────────────────────────────────────────────────────────────
│ git commit -m \"feat: test\"
│ git push -u origin feat/test
│ ctrl+k approve · alt+j manage
────────────────────────────────────────────────────────────
>
────────────────────────────────────────────────────────────
  ● Agent(self: Worker)  Blocked · Bash · 15m33s
────────────────────────────────────────────────────────────
? for shortcuts    Gemini Neon · high · 1 subagent · ⚑ 1 needs you · alt+[ agents";
        let clipped_opts = menu_options(clipped_subagent, "p1");
        assert_eq!(clipped_opts.len(), 2);
        assert_eq!(clipped_opts[0]["action"]["key"], "ctrl+k");
        assert_eq!(clipped_opts[1]["action"]["key"], "alt+j");
        let p1 = Prompt::parse(&json!({
            "pane": "p1", "kind": "agy", "status": "blocked", "blockKind": "permission",
            "seq": 42, "screen": clipped_subagent,
        }))
        .unwrap();
        let p2 = Prompt::parse(&json!({
            "pane": "p1", "kind": "agy", "status": "blocked", "blockKind": "permission",
            "seq": 42, "screen": clipped_subagent.replace("15m33s", "15m34s"),
        }))
        .unwrap();
        assert_eq!(p1.id, p2.id);
        assert!(p1.clipped && !p1.once);
        let mut pane = Pane::default();
        pane.decisions
            .push_front(("sub-1".into(), "git push -u origin feat/test".into(), 100, "ask".into()));
        assert!(pane.hook_review("", &p1, 500, "agy"));
        pane.running = 1;
        assert!(!pane.hook_review("", &p1, 500, "agy"));
        pane.running = 0;
        pane.decisions
            .push_front(("sub-1".into(), "echo ok".into(), 600, "approve".into()));
        assert!(!pane.hook_review("", &p1, 700, "agy"));

        // Real Antigravity CLI 1.6.5 unnumbered folder-trust prompt.
        let agy_trust = "\
Accessing workspace:

/Users/monotykamary/VCS/working-remote/open-source/supercomputer

Do you trust the contents of this project?

Antigravity CLI requires permission to read, edit, and execute files here.

> Yes, I trust this folder
  No, exit

  ↑/↓ Navigate · enter Confirm                              Gemini Neon · high";
        assert!(folder_trust_prompt(agy_trust));
        let agy_trust_opts = menu_options(agy_trust, "t1yj");
        assert_eq!(agy_trust_opts.len(), 2);
        assert_eq!(agy_trust_opts[0]["label"], "Yes, I trust this folder");
        assert_eq!(agy_trust_opts[0]["action"]["key"], "enter");
        assert_eq!(agy_trust_opts[1]["label"], "No, exit");
        assert_eq!(agy_trust_opts[1]["action"]["key"], "down enter");
        // Never parsed as an auto-approvable Permission Guard prompt.
        assert!(Prompt::parse(&json!({
            "pane": "t1yj", "kind": "agy", "status": "blocked", "blockKind": "permission",
            "screen": agy_trust,
        }))
        .is_none());
        // Cursor move invalidates same_prompt so stale clicks never press the wrong option.
        let agy_trust_moved = agy_trust
            .replace("> Yes, I trust this folder", "  Yes, I trust this folder")
            .replace("  No, exit", "> No, exit");
        assert!(same_prompt(agy_trust, &agy_trust.replace("Gemini Neon · high", "Gemini Neon · medium"), "t1yj"));
        assert!(!same_prompt(agy_trust, &agy_trust_moved, "t1yj"));
        let moved_opts = menu_options(&agy_trust_moved, "t1yj");
        assert_eq!(moved_opts[0]["action"]["key"], "up enter");
        assert_eq!(moved_opts[1]["action"]["key"], "enter");
        // Claude unnumbered folder-trust prompt (No, exit focused first).
        let claude_trust = "\
Quick safety check: Is this a project you created or one you trust?

Claude Code'll be able to read, edit, and execute files here.

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel";
        assert!(folder_trust_prompt(claude_trust));
        let claude_trust_opts = menu_options(claude_trust, "p");
        assert_eq!(claude_trust_opts.len(), 2);
        assert_eq!(claude_trust_opts[0]["label"], "No, exit");
        assert_eq!(claude_trust_opts[0]["action"]["key"], "enter");
        assert_eq!(claude_trust_opts[1]["label"], "Yes, I trust this folder");
        assert_eq!(claude_trust_opts[1]["action"]["key"], "down enter");
        // Prose without live confirm footer must not trigger.
        let prose_trust = "\
Do you trust the contents of this project?
> Yes, I trust this folder
  No, exit";
        assert!(!folder_trust_prompt(prose_trust));
        assert!(menu_options(prose_trust, "t1yj").is_empty());

        // Codex "Hooks need review" startup modal is caught as a non-auto-approvable question
        // with arrow+enter key actions.
        let hooks_review = "\
Hooks need review
1 hook is new or changed.
Hooks can run outside the sandbox after you trust them.

› 1. Review hooks
  2. Trust all and continue
  3. Continue without trusting (hooks won't run)

enter confirm · esc skip";
        assert!(startup_review_prompt(hooks_review));
        assert!(Prompt::parse(&json!({
            "pane": "mini2/t5", "kind": "codex", "status": "blocked", "blockKind": "question",
            "screen": hooks_review
        }))
        .is_none());
        let hooks_opts = menu_options(hooks_review, "mini2/t5");
        assert_eq!(hooks_opts.len(), 3);
        assert_eq!(hooks_opts[0]["label"], "Review hooks");
        assert_eq!(hooks_opts[0]["action"]["key"], "enter");
        assert_eq!(hooks_opts[1]["label"], "Trust all and continue");
        assert_eq!(hooks_opts[1]["action"]["key"], "down enter");
        assert_eq!(hooks_opts[2]["label"], "Continue without trusting (hooks won't run)");
        assert_eq!(hooks_opts[2]["action"]["key"], "down down enter");
        assert!(same_prompt(hooks_review, hooks_review, "mini2/t5"));
    }
}
