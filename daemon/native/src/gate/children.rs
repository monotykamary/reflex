// Background children opt in to parent notifications with reflex.feed=1.
// An incomplete terminal listing must never look like completion.
use super::*;
use gdp_wired_macros::gdp_fun;

gdp_fun! {
    pub fn Reminder {
        inputs { tracked: Bool, finished: Bool, known: Bool, blocked: Bool, elapsed: Bool, sent: Bool, deferred: Bool }
        returns {
            publish: bool = tracked && !finished && !sent && (deferred || (known && blocked && elapsed)),
            clear: bool = tracked && (finished || (known && !blocked))
        }
        law grace("a temporary reminder requires a persistent block") { (out.publish && !deferred) => (known && blocked && elapsed) }
        law once("completed or notified children never publish") { (finished || sent) => !out.publish }
        law absence("an unknown observation never clears a pending wait") { (!finished && !known) => !out.clear }
        law scope("untracked children never notify") { !tracked => (!out.publish && !out.clear) }
    }
}

#[derive(Default)]
pub(super) struct Children {
    waits: HashMap<String, Wait>,
    finished: HashMap<String, String>,
    early: HashMap<String, u64>,
}
struct Wait {
    key: String,
    since: u64,
    command: String,
    sent: bool,
    deferred: bool,
}
enum Event {
    Post(Value),
    Clear(String),
}

impl Children {
    pub(super) fn decision(&mut self, pane: &str, verdict: &str, at: u64) {
        if !pane.is_empty() && verdict == "defer" {
            self.early.insert(pane.into(), at);
        }
    }
    fn observe(&mut self, t: &Value, agent: Option<&Value>, at: u64, grace: u64) -> Vec<Event> {
        let pane = s(t, "address");
        let mut events = vec![];
        let tracked = !pane.is_empty()
            && !s(t, "parent").is_empty()
            && t["labels"]["reflex.feed"] == "1"
            && t["notify"] == false;
        if !tracked {
            return events;
        }
        let created = t["created_ms"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| number(&t["created_ms"]).unwrap_or_default().to_string());
        let key = format!("{pane}@{created}");
        let finished = t["state"] == "finished";
        let known = agent.is_some_and(|a| !matches!(s(a, "status"), "" | "unknown"));
        let prompt = agent
            .filter(|a| a["status"] == "blocked")
            .and_then(prompt::Prompt::parse);
        let trust = agent
            .filter(|a| a["status"] == "blocked")
            .is_some_and(|a| {
                prompt::folder_trust_prompt(s(a, "screen"))
                    || prompt::startup_review_prompt(s(a, "screen"))
            });
        let kind = s(&t["status"], "kind");
        let permission = kind == "permission" || prompt.is_some() || trust;
        let blocked =
            agent.is_some_and(|a| a["status"] == "blocked") && (permission || kind.is_empty());
        let command = prompt.map(|p| p.command).unwrap_or_default();
        let deferred = self
            .early
            .remove(pane)
            .is_some_and(|when| at.saturating_sub(when) < 30000);
        let mut prior = self.waits.remove(pane);
        if prior.as_ref().is_some_and(|w| {
            w.key != key || (!command.is_empty() && !w.command.is_empty() && w.command != command)
        }) {
            events.push(Event::Clear(prior.take().unwrap().key));
        }
        let had_prior = prior.is_some();
        let mut wait = prior.unwrap_or_else(|| Wait {
            key: key.clone(),
            since: at,
            command: String::new(),
            sent: false,
            deferred: false,
        });
        if !command.is_empty() {
            wait.command = command
        }
        if deferred && !wait.deferred {
            if wait.sent {
                events.push(Event::Clear(key.clone()))
            }
            wait.sent = false;
            wait.deferred = true;
        }
        let output = Reminder::run(&ReminderInput {
            tracked,
            finished,
            known,
            blocked,
            elapsed: at.saturating_sub(wait.since) >= grace,
            sent: wait.sent,
            deferred,
        });
        if output.publish {
            let name = s(t, "name");
            let who = if name.is_empty() || name == pane {
                pane.to_string()
            } else {
                format!("{pane} {name}")
            };
            let reason = if deferred {
                "had a permission deferred"
            } else if permission {
                "is still waiting for permission"
            } else {
                "is still blocked"
            };
            let mut post = json!({"authorPane":pane,"authorName":name,"parentPane":t["parent"],"title":format!("{who} {reason}"),"kind":"blocker","mentions":["parent"],"tags":["child","permission"]});
            if deferred {
                post["mentions"] = json!(["parent", "user"]);
            } else {
                // Commands may contain secrets. Only a fixed rule label goes to the parent.
                let rule = decision::guard(&wait.command)
                    .map(|r| format!("Permission Guard flagged {r}. "))
                    .unwrap_or_default();
                post["body"] = json!(format!(
                    "{rule}Open the terminal to review the pending prompt."
                ));
                post["childWait"] = json!(key);
            }
            events.push(Event::Post(post));
            wait.sent = true;
        }
        let first_finished = if finished {
            self.finished.insert(pane.into(), key.clone()).as_ref() != Some(&key)
        } else {
            self.finished.remove(pane);
            false
        };
        if output.clear {
            if first_finished || had_prior {
                events.push(Event::Clear(key))
            }
        } else if known || had_prior || deferred {
            self.waits.insert(pane.into(), wait);
        }
        events
    }
}

impl Gate {
    pub async fn children(&self, feed: &crate::feed::Feed, terminals: &[Value], agents: &[Value]) {
        let at = now();
        let mut events = Vec::new();
        let mut state = self.state.lock().await;
        let grace = number(&state.config["parentPermissionGraceSec"])
            .unwrap_or(60)
            .saturating_mul(1000);
        state
            .children
            .early
            .retain(|_, when| at.saturating_sub(*when) < 30000);
        for t in terminals {
            let pane = s(t, "address");
            if !self.owns(pane) {
                continue;
            }
            let agent = agents.iter().find(|a| a["pane"] == pane);
            let actions = state.children.observe(t, agent, at, grace);
            if actions
                .iter()
                .any(|e| matches!(e,Event::Post(p) if p["childWait"].is_string()))
            {
                if let Some(a) = agent {
                    self.audit_permission(
                        &mut state,
                        a,
                        "Child still blocked after permission grace period",
                    )
                    .await;
                }
            }
            events.extend(actions);
        }
        drop(state);
        for event in events {
            match event {
                Event::Post(p) => feed.child_post(p).await,
                Event::Clear(key) => feed.clear_child_wait(&key).await,
            }
        }
    }
    pub(super) async fn audit_permission(&self, state: &mut State, a: &Value, reason: &str) {
        let pane = s(a, "pane");
        let Some(prompt) = prompt::Prompt::parse(a) else {
            return;
        };
        let p = state.pane(pane);
        if p.audited.as_deref() == Some(prompt.id.as_str()) {
            return;
        }
        p.audited = Some(prompt.id);
        let command: String = prompt.command.chars().take(400).collect();
        if !command.is_empty()
            && state.events.iter().take(64).any(|e| {
                e["pane"] == pane
                    && e["session"] == a["session"]
                    && e["command"] == command
                    && e["shadow"] == false
                    && e["verdict"] == "ask"
                    && now().saturating_sub(number(&e["at"]).unwrap_or_default()) <= 90000
            })
        {
            return;
        }
        let e = json!({"at":now(),"pane":pane,"session":s(a,"session"),"cwd":s(a,"cwd"),"harness":s(a,"kind"),"profile":s(a,"profile"),"source":"prompt","verdict":"ask","rawVerdict":"ask","shadow":false,"away":away(&state.config),"command":if state.config["mode"]=="off"{""}else{&command},"reason":reason});
        if let Err(e) = self.record(state, e).await {
            eprintln!("permission audit failed: {e}")
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proofs() {
        let proof = gdp_wired::prove_decision(&Reminder::machine(), &Reminder::laws());
        assert!(proof.proven && proof.checked);
    }
    #[test]
    fn redraw_absence_and_clear() {
        let mut c = Children::default();
        let mut terminal = json!({"address":"t2","created_ms":20,"parent":"t1","notify":false,"labels":{"reflex.feed":"1"},"status":{"kind":"permission"}});
        let agent = json!({"pane":"t2","kind":"claude","status":"blocked","blockKind":"permission","screen":"Bash command\ngit reset --hard SECRET\nDo you want to proceed?\n❯ 1. Yes\n2. No"});
        assert!(c.observe(&terminal, Some(&agent), 0, 30000).is_empty());
        assert!(c.observe(&terminal, None, 29999, 30000).is_empty());
        let events = c.observe(&terminal, Some(&agent), 30000, 30000);
        let [Event::Post(post)] = &events[..] else {
            panic!("missing child reminder")
        };
        assert_eq!(post["childWait"], "t2@20");
        assert!(!post.to_string().contains("SECRET"));
        assert!(c.observe(&terminal, Some(&agent), 31000, 30000).is_empty());
        c.decision("t2", "defer", 32000);
        assert!(
            matches!(&c.observe(&terminal,Some(&agent),32001,30000)[..],[Event::Clear(_),Event::Post(p)] if p["mentions"][1]=="user")
        );
        terminal["state"] = json!("finished");
        assert!(matches!(
            &c.observe(&terminal, None, 33000, 30000)[..],
            [Event::Clear(_)]
        ));
        assert!(c.observe(&terminal, None, 34000, 30000).is_empty());
    }

    #[test]
    fn child_folder_trust_notifies_parent() {
        let mut c = Children::default();
        let terminal = json!({"address":"t1yj","name":"supercomputer-gcp","created_ms":42,"parent":"t1y9","notify":false,"labels":{"reflex.feed":"1"},"status":{"kind":"question"}});
        let agent = json!({"pane":"t1yj","kind":"agy","status":"blocked","blockKind":"question","screen":"Accessing workspace:\n\n/Users/dev/supercomputer\n\nDo you trust the contents of this project?\n\nAntigravity CLI requires permission to read, edit, and execute files here.\n\n> Yes, I trust this folder\n  No, exit\n\n  ↑/↓ Navigate · enter Confirm                              Gemini Neon · high"});
        assert!(c.observe(&terminal, Some(&agent), 0, 60000).is_empty());
        let events = c.observe(&terminal, Some(&agent), 60000, 60000);
        let [Event::Post(post)] = &events[..] else {
            panic!("missing folder-trust child reminder")
        };
        assert_eq!(post["title"], "t1yj supercomputer-gcp is still waiting for permission");
        assert_eq!(post["childWait"], "t1yj@42");
    }
}
