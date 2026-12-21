use super::*;
use crate::terminal::rpc;
use reflex_policies::{Visibility, VisibilityInput};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug)]
pub(super) struct Prompt {
    pub(super) id: String,
    pub(super) command: String,
    tool: &'static str,
    once: bool,
    clipped: bool,
}
impl Prompt {
    pub(super) fn parse(agent: &Value) -> Option<Self> {
        let screen = s(agent, "screen");
        let lines: Vec<_> = screen
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        let tail = &lines[lines.len().saturating_sub(10)..];
        let question = lines.iter().rposition(|line| {
            matches!(
                *line,
                "Do you want to proceed?"
                    | "Would you like to run the following command?"
                    | "Run this command?"
            )
        });
        if tail
            .iter()
            .any(|l| l.to_ascii_lowercase().contains("trust this folder"))
        {
            return None;
        }
        if s(agent, "blockKind") != "permission"
            && question.is_none()
            && !tail.iter().any(|l| {
                l.starts_with("Requesting permission for:") || l.contains("needs permission for")
            })
        {
            return None;
        }
        let mut command = String::new();
        let mut once = false;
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
            if s(agent, "kind") == "codex"
                && lines[q] == "Would you like to run the following command?"
            {
                if let Some(row) = menu.iter().position(|l| l.starts_with("$ ")) {
                    command = menu[row][2..].trim().to_string();
                    // Codex menus require a confirmation sequence. Preserve terminal review.
                }
            }
        }
        let mut clipped = command.is_empty()
            || command.contains('…')
            || command.contains("...")
            || command.chars().any(char::is_control);
        let mut tool = "Bash";
        if s(agent, "kind") == "agy" {
            if let Some(a) = agy::parse(screen, s(agent, "pane")) {
                if a.edit {
                    tool = "edit"
                }
                command = a.command;
                once = a.once;
                clipped = a.clipped;
            }
        }
        let bare = s(agent, "pane").rsplit('/').next().unwrap_or_default();
        let seq = agent.get("sourceSeq").unwrap_or(&agent["seq"]);
        let payload = json!([bare, seq, agent["kind"], screen]);
        let id = format!("{:x}", Sha256::digest(payload.to_string()));
        Some(Self {
            id,
            command,
            tool,
            once,
            clipped,
        })
    }
}
impl Pane {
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
    pub async fn poll(&self, agents: &mut Vec<Value>) {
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
                    && screen.contains(". No");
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
            let passive = s(&config, "mode") == "off" || yes(&config["shadow"]) || p.veto;
            let matched_ask = !prompt.command.is_empty()
                && p.decisions
                    .iter()
                    .find(|(id, cmd, when, _)| {
                        id == &session && *cmd == prompt.command && at.saturating_sub(*when) < 90000
                    })
                    .is_some_and(|x| x.3 == "ask");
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
    async fn dispatch(&self, frame: Value, prompt: Prompt, epoch: u64) {
        let pane = s(&frame, "pane");
        let req = json!({"pane":pane,"session":frame["session"],"profile":frame["profile"],"harness":frame["kind"],"tool":prompt.tool,"cwd":frame["cwd"],"command":prompt.command,"hasOneTimeYes":prompt.once,"truncated":prompt.clipped,"options":["Yes","No"]});
        let result = self
            .evaluate(&req, false, true)
            .await
            .unwrap_or_else(|_| ask("evaluation failed"));
        let action = if prompt.once
            && !prompt.clipped
            && s(&result, "decision") == "allow"
            && s(&frame, "blockKind") == "permission"
            && !pane.contains('/')
        {
            let delay = number(&self.state.lock().await.config["undoMs"]).unwrap_or_default();
            tokio::time::sleep(Duration::from_millis(delay)).await;
            let live = rpc(&self.core, "terminal.get", json!({"terminal":pane})).await;
            let screen = rpc(
                &self.core,
                "terminal.read",
                json!({"terminal":pane,"lines":0}),
            )
            .await;
            live.is_ok_and(|v| {
                v["status"]["state"] == "blocked"
                    && v["status"]["kind"] == "permission"
                    && number(&v["status_ms"]).map(|n| n % 1_000_000_000) == number(&frame["seq"])
            }) && screen.is_ok_and(|v| v["text"] == frame["screen"])
        } else {
            false
        };
        let mut state = self.state.lock().await;
        let enabled = s(&state.config, "mode") != "off" && !yes(&state.config["shadow"]);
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
        if !delivery.press || p.veto || !enabled {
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
            json!({"terminal":pane,"keys":["1"]}),
        )
        .await
        .is_err()
        {
            self.state.lock().await.pane(pane).review = Some(prompt.id)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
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
    let tail = rows.join("\n").to_ascii_lowercase();
    if [
        "send or clear your message",
        "ctrl+s to stash",
        "more lines",
        "ctrl+o to expand",
        "allow all for every session",
        "always allow  reject",
        "approval required:",
    ]
    .iter()
    .any(|k| tail.contains(k))
    {
        return vec![];
    }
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
    }
}
