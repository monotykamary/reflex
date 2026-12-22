use super::*;

gdp_fun! {
 pub fn Direct {
 inputs { sender:Bool, sent:Bool, live:Bool, ready:Bool, resumable:Bool, user:Bool, budget:Bool }
 returns {
 prompt:bool = !sender && !sent && live && ready,
 queue:bool = !sender && !sent && live && !ready,
 resume:bool = !sender && !sent && !live && resumable && (user || budget)
 }
 law once("no repeat or self delivery") { (sender || sent) => (!out.prompt && !out.queue && !out.resume) }
 law busy("busy targets only queue") { (live && !ready) => (!out.prompt && !out.resume) }
 law cap("agents cannot exceed auto resume cap") { (!user && !budget) => !out.resume }
 law exclusive("prompt, queue and resume are exclusive") { !(out.prompt && out.queue) && !(out.resume && (out.prompt || out.queue)) }
 }
}

pub(super) fn recipient(a: &Value) -> Value {
    json!({"authorPane":a["pane"],"authorName":a["name"],"authorKind":a["kind"],"authorSession":a["session"],"authorProfile":a["profile"],"cwd":a["cwd"],"machine":machine(s(a,"pane"))})
}
fn is_self(p: &Value, r: &Value) -> bool {
    r["author"] == p["authorPane"]
        || (!s(p, "authorSession").is_empty()
            && p["authorSession"] == r["authorSession"]
            && p["machine"] == r["authorMachine"])
}
impl State {
    pub(super) fn recipients(&self, p: &Value, r: &Value) -> Vec<Value> {
        let mut out = vec![];
        let author = is_self(p, r);
        let has_author = !s(p, "authorPane").is_empty() || !s(p, "authorSession").is_empty();
        if has_author && !author {
            out.push(p.clone())
        }
        let mut seen = HashSet::new();
        let mut participants = vec![];
        for prev in list(p, "replies").iter().rev() {
            let pane = s(prev, "author");
            if pane == "user" || pane.is_empty() || p["authorPane"] == pane || !seen.insert(pane) {
                continue;
            }
            let mut t = recipient(self.agent(pane));
            t["authorPane"] = json!(pane);
            t["machine"] = json!(machine(pane));
            for (key, field) in [
                ("authorKind", "authorKind"),
                ("authorProfile", "authorProfile"),
                ("authorSession", "authorSession"),
                ("cwd", "authorCwd"),
                ("machine", "authorMachine"),
            ] {
                if !s(prev, field).is_empty() {
                    t[key] = prev[field].clone()
                }
            }
            if s(&t, "authorName").is_empty() {
                t["authorName"] = json!(s(prev, "authorLabel")
                    .rsplit('·')
                    .next()
                    .unwrap_or("")
                    .trim())
            }
            if !is_self(&t, r) {
                participants.push(t)
            }
        }
        let mentions: HashSet<_> = s(r, "body")
            .split_whitespace()
            .filter_map(|w| w.strip_prefix('@'))
            .map(|w| {
                w.trim_end_matches(['.', ',', ':', ';', '!', '?'])
                    .to_lowercase()
            })
            .filter(|m| !m.is_empty())
            .collect();
        let mut matched = false;
        for t in participants
            .iter()
            .cloned()
            .chain(self.agents.iter().map(recipient))
        {
            if (mentions.contains(&s(&t, "authorName").to_lowercase())
                || mentions.contains(&s(&t, "authorPane").to_lowercase()))
                && !is_self(&t, r)
            {
                matched = true;
                out.push(t)
            }
        }
        if !matched && (author || (!has_author && r["author"] == "user")) {
            for (i, t) in participants.into_iter().enumerate() {
                if i == 0 || !self.target(&t).is_empty() {
                    out.push(t)
                }
            }
        }
        let mut panes = HashSet::new();
        out.retain(|t| panes.insert(s(t, "authorPane").to_owned()));
        out
    }
}

impl Feed {
    pub(super) async fn deliver(
        &self,
        id: &str,
        r: &Value,
        t: &Value,
        prompt: &str,
    ) -> Result<(String, bool, bool)> {
        let mut st = self.state.lock().await;
        let pane = st.target(t);
        let agent = st.agent(&pane).clone();
        let cancelled = list(&st.data, "contacts").iter().any(|c| {
            c["cancelled"] == true
                && (c["pane"] == t["authorPane"] || c["resumedPane"] == t["authorPane"])
        });
        let user = r["author"] == "user";
        let core_idle = matches!(s(&agent, "status"), "idle" | "finished" | "done");
        let ready =
            !pane.is_empty() && st.ready_to_prompt(&pane, &agent) && !st.has_inflight_outbox(&pane);
        let allowed = Direct::run(&DirectInput {
            sender: is_self(t, r) || r["author"] == pane,
            sent: list(r, "deliveredTo")
                .iter()
                .any(|x| x == &pane || x == &t["authorPane"]),
            live: !pane.is_empty(),
            ready,
            resumable: !s(t, "authorSession").is_empty()
                && !s(t, "cwd").is_empty()
                && (user || !cancelled),
            user,
            budget: st.resume_budget(id),
        });
        if allowed.prompt && !core_idle {
            if let Some(sub) = st.subscribers.get_mut(&pane) {
                sub.fg_idle.clear(turn::TurnEvent::Dispatched);
            }
        }
        drop(st);
        if !allowed.resume && !allowed.prompt && !allowed.queue {
            return Ok(Default::default());
        }
        let (pane, resumed) = if allowed.resume {
            match self
                .ensure_session(t, true, prompt, if user { "" } else { id })
                .await
            {
                Ok(owner) => owner,
                Err(err) if err.is::<super::delivery::AwaitOwner>() => {
                    // Queue by session. Only collect_pending may resolve it to
                    // a verified idle owner when the identity arrives.
                    let addr = s(t, "authorPane");
                    self.record(id, s(r, "id"), addr, false, Some(prompt), t)
                        .await?;
                    return Ok((addr.to_owned(), false, false));
                }
                Err(_) => return Ok(Default::default()),
            }
        } else {
            (pane, false)
        };
        if pane.is_empty() {
            return Ok(Default::default());
        }
        let rid = s(r, "id");
        let delivered = if resumed {
            self.record(id, rid, &pane, true, None, t).await?;
            true
        } else if allowed.prompt {
            self.dispatch(id, rid, &pane, prompt, t).await?
        } else {
            self.record(id, rid, &pane, false, Some(prompt), t).await?;
            false
        };
        Ok((pane, delivered, resumed))
    }
}
#[test]
fn direct_laws() {
    let v = gdp_wired::prelude::prove_decision(&Direct::machine(), &Direct::laws());
    assert!(v.proven && v.checked)
}
