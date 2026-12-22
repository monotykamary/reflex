use super::delivery::{Claim, RemoteAnswer, RemoteAnswerInput, RemoteAnswerParams};
use super::*;
use crate::terminal::rpc;
use reflex_policies::{Review, ReviewInput, Visibility, VisibilityInput};
use sha2::{Digest, Sha256};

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
    (fs::symlink_metadata(&file).await.err()?.kind() == std::io::ErrorKind::NotFound)
        .then(|| expected.join(rel))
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
        if let Some(q) = question {
            let menu = &lines[q + 1..];
            let focused = menu.first().is_some_and(|l| {
                matches!(
                    *l,
                    "❯ 1. Yes" | "› 1. Yes" | "❯ 1. Yes, proceed (y)" | "› 1. Yes, proceed (y)"
                )
            });
            let decline = menu.iter().any(|l| {
                matches!(
                    *l,
                    "2. No"
                        | "3. No"
                        | "2. No, and tell Claude what to do differently"
                        | "3. No, and tell Claude what to do differently"
                )
            });
            if s(agent, "kind") == "claude"
                && focused
                && decline
                && menu.len() <= 5
                && !menu_options(screen, s(agent, "pane")).is_empty()
            {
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
                if let Some(start) = lines[..q].iter().rposition(|line| *line == "Bash command") {
                    let between = &lines[start + 1..q];
                    if let [cmd] = between {
                        command = cmd.to_string();
                        once = focused
                            && decline
                            && menu.len() <= 4
                            && !menu_options(screen, s(agent, "pane")).is_empty()
                    }
                }
            }
        }
        let mut reason = String::new();
        let mut reject = String::new();
        let mut clipped = partial
            || command.is_empty()
            || command.contains('…')
            || command.contains("...")
            || command.chars().any(|c| c != '\n' && c.is_control());
        let mut active_prompt = None;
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
    // A clipped Claude frame cannot prove identity. Only reuse a manual
    // review here, never an approval or a terminal action.
    fn needs_review(&self, session: &str, prompt: &Prompt, at: u64, claude: bool) -> bool {
        self.decisions
            .iter()
            .find(|(id, cmd, when, _)| {
                id == session
                    && at.saturating_sub(*when) < 90000
                    && (if prompt.command.is_empty() {
                        claude && prompt.clipped && !session.is_empty()
                    } else {
                        *cmd == prompt.command
                    })
            })
            .is_some_and(|x| x.3 == "ask")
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
                    < if prompt.command.is_empty() { 4000 } else { 800 })
    }
}
impl Gate {
    // Antigravity (and Claude/Codex) can keep reporting state=working while a
    // parallel tool runs alongside a live, focused permission modal. Probe the
    // visible screen without holding the state lock and promote only live menus.
    async fn probe_working(&self, agents: &mut [Value]) {
        use futures_util::{stream, StreamExt};
        let core = self.core.clone();
        stream::iter(agents.iter_mut().filter(|a| {
            (a["status"] == "working" && matches!(s(a, "kind"), "agy" | "claude" | "codex"))
                || (a["status"] == "unknown"
                    && s(a, "kind") == "agy"
                    && s(a, "title").contains("needs you"))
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
                if focused_permission(kind, &screen, pane) {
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

    pub async fn poll(&self, agents: &mut Vec<Value>) {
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
                if let Some((owner, when)) = p.steer.take() {
                    if p.guard.finish_steer()
                        && session == owner
                        && !p.guard.vetoed()
                        && at.saturating_sub(when) < 15000
                        && s(&config, "mode") != "off"
                        && !yes(&config["shadow"])
                    {
                        let core = self.core.clone();
                        let target = pane.clone();
                        tokio::spawn(async move {
                            let _=rpc(&core,"terminal.send",json!({"terminal":target,"text":"Blocked by Reflex safety policy while the user is away. Do not retry this action. Use a safe alternative or summarize what needs manual review."})).await;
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
                p.review = None;
                p.sent = None;
                p.audited = None;
                p.evaluating = None;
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
                let handed = !owned
                    && recognized
                    && !queued
                    && pane
                        .split_once('/')
                        .is_some_and(|(m, _)| self.mirrored(&mut state, m, &prompt.id));
                let p = state.pane(&pane);
                p.evaluating = None;
                p.review = None;
                if !Visibility::run(&VisibilityInput {
                    permission: true,
                    recognized,
                    evaluating: false,
                    question: false,
                    escalated: handed,
                    queued,
                })
                .visible
                {
                    agent["status"] = json!("working");
                    agent["screen"] = json!("");
                }
                continue;
            }
            let p = state.pane(&pane);
            if p.review.as_ref().is_some_and(|id| id != &prompt.id) {
                p.review = None
            }
            let passive = s(&config, "mode") == "off" || yes(&config["shadow"]) || p.guard.vetoed();
            let matched_ask = p.needs_review(&session, &prompt, at, s(agent, "kind") == "claude");
            let sent = p.sent.as_ref().is_some_and(|(id, _)| *id == prompt.id);
            let waiting = p.pending_prompt(&session, &prompt, at);
            if passive
                || matched_ask
                || sent
                    && p.sent
                        .as_ref()
                        .is_some_and(|(_, when)| at.saturating_sub(*when) > 4000)
            {
                p.review = Some(prompt.id.clone());
            } else if !waiting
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
            let visible = Visibility::run(&VisibilityInput {
                permission: true,
                recognized: true,
                evaluating: !passive && !matched_ask && p.evaluating.as_ref() == Some(&prompt.id),
                question: false,
                escalated: p.review.as_ref() == Some(&prompt.id),
                queued: false,
            })
            .visible;
            if visible {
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
        if !press || (reject && !p.guard.reject(&prompt.command, true)) {
            if enabled && result["verdict"] == "ask" && result["jevMs"].is_number() {
                p.audited = Some(prompt.id.clone());
            }
            p.review = Some(prompt.id);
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
                p.steer = Some((s(&frame, "session").to_owned(), now()))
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
        assert!(!p.needs_review("session", &prompt, 91000, true));
        assert!(!p.needs_review("session", &prompt, 81000, false));
        p.decisions
            .push_front(("session".into(), "next".into(), 200, "approve".into()));
        assert!(!p.needs_review("session", &prompt, 81000, true));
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
            .insert("other".to_owned(), (now(), HashSet::from([owner])));
        let mut agents = vec![remote];
        gate.poll(&mut agents).await;
        assert_eq!(agents[0]["status"], "blocked");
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

fn hotkey_options(rows: &[&str], pane: &str) -> Vec<Value> {
    let Some((idx, line)) = rows.iter().enumerate().rev().take(16).find(|(_, l)| {
        let lower = l.to_ascii_lowercase();
        lower.contains("ctrl+k") && lower.contains("alt+j")
    }) else {
        return vec![];
    };
    let lo = idx.saturating_sub(24);
    let has_alert = rows[lo..idx].iter().rev().any(|l| {
        let trimmed = l.trim_matches(|c: char| matches!(c, '│' | '┃' | '║' | ' '));
        let lower = trimmed.to_ascii_lowercase();
        lower.contains(" needs approval for ") || lower.contains(" has a question")
    });
    if !has_alert {
        return vec![];
    }
    let cleaned = line
        .trim_matches(|c: char| matches!(c, '│' | '┃' | '║' | ' '))
        .trim();
    let mut out = Vec::new();
    for seg in cleaned.split(['·', '•', '|']) {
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

pub fn focused_question(screen: &str, pane: &str) -> bool {
    agy::focused_question(screen, pane)
}

pub fn same_prompt(expected: &str, live: &str, pane: &str) -> bool {
    agy::same_active_prompt(expected, live, pane)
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
    let rows = &lines[lines.len().saturating_sub(24)..];
    let choice = |key: &str, label: &str, action: &str| json!({"key":key,"label":label,"action":{"type":"press","key":action,"pane":pane}});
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
        return hotkey_options(rows, pane);
    }
    // Scope overflow and draft markers to the active menu (not collapsed
    // tool output like `(ctrl+o to expand)` in scrollback above the prompt).
    let menu_text = rows[first..].join("\n").to_ascii_lowercase();
    let block_start = rows[..first]
        .iter()
        .rposition(|l| l.chars().count() >= 4 && l.chars().all(|c| matches!(c, '─' | '━' | '═')))
        .unwrap_or(0);
    let block_text = rows[block_start..].join("\n").to_ascii_lowercase();
    if [
        "more lines",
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
        if !rows[..q]
            .iter()
            .any(|l| *l == "Bash command" || *l == "Run command")
        {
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
 for suffix in ["\n↑ 12 more lines","\n❯ editor","\nSend or clear your message to answer","\n└ Queued · ctrl+enter to send now"]{assert!(menu_options(&format!("{prompt}{suffix}"),"t1").is_empty());}
 }
        assert!(menu_options("Do you want to proceed?\n❯ 1. Yes\n 2. No", "x").is_empty());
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
    }
}
