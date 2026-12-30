use super::*;
use reflex_policies::{Ownership, OwnershipInput};

// Resolve the evidence before handing the existing ownership rule the
// right to launch. A missing identity is not proof the author exited.
gdp_fun! {
    pub fn ResumeEvidence {
        inputs { connected:Bool, matched:Bool, unidentified:Bool, starting:Bool }
        returns {
            reuse:bool = connected && matched,
            vacant:bool = connected && !matched && !unidentified && !starting,
            wait:bool = !connected || (!matched && (unidentified || starting))
        }
        law unknown("an unidentified writer never permits launch") { unidentified => !out.vacant }
        law live("reuse a known connected writer") { (connected && matched) => (out.reuse && !out.vacant) }
        law concurrent("an in-flight start holds the slot") { starting => !out.vacant }
        law down("a disconnected snapshot cannot authorize any action") { !connected => (out.wait && !out.vacant && !out.reuse) }
        law exclusive("exactly one outcome") {
            (out.wait || out.reuse || out.vacant) && !(out.wait && out.reuse) &&
            !(out.wait && out.vacant) && !(out.reuse && out.vacant)
        }
        law progress("confirmed vacancy permits a claim") {
            (connected && !matched && !unidentified && !starting) => out.vacant
        }
    }
}

#[derive(Debug)]
pub(super) struct AwaitOwner;
impl std::fmt::Display for AwaitOwner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("session owner unconfirmed; waiting for a fresh terminal list")
    }
}
impl std::error::Error for AwaitOwner {}

impl State {
    pub(super) fn resume_budget(&self, id: &str) -> bool {
        self.launches.get(id).is_none_or(|ts| {
            ts.iter()
                .filter(|t| now().saturating_sub(**t) < 600000)
                .count()
                < 4
        })
    }
}
impl Feed {
    pub async fn resume_action(&self, q: &Value) -> Result<Value> {
        if s(q, "mode") == "fork" {
            ensure!(
                matches!(
                    s(q, "kind").split('[').next(),
                    Some("claude" | "pi" | "pi-fabric")
                ),
                "this harness cannot fork safely"
            );
            return crate::terminal::api(&self.core, "/api/resume", q).await;
        }
        let spec = s(q, "kind");
        let (kind, inline) = spec
            .strip_suffix(']')
            .and_then(|x| x.split_once('['))
            .unwrap_or((spec, ""));
        let profile = if s(q, "profile").is_empty() {
            inline
        } else {
            s(q, "profile")
        };
        let raw = s(q, "cwd");
        let (host, cwd) = if raw.starts_with('/') {
            ("", raw)
        } else {
            raw.split_once(':').unwrap_or(("", raw))
        };
        let target = json!({"authorSession":q["session"],"authorProfile":profile,"authorKind":kind,"cwd":cwd,"machine":host});
        ensure!(
            !s(q, "session").is_empty() || q["mode"] == "continue",
            "invalid session"
        );
        let (pane, resumed) = self.obtain(&target, q, "").await?;
        if !resumed && !s(q, "text").is_empty() {
            ensure!(
                matches!(
                    s(self.state.lock().await.agent(&pane), "status"),
                    "idle" | "finished" | "done"
                ),
                "session busy"
            );
            crate::terminal::api(
                &self.core,
                "/api/send",
                &json!({"pane":pane,"text":q["text"]}),
            )
            .await?;
        }
        Ok(json!({"ok":true,"pane":pane,"text":pane,"resumed":resumed}))
    }
    pub(super) async fn ensure_session(
        &self,
        p: &Value,
        permit: bool,
        prompt: &str,
        budget: &str,
    ) -> Result<(String, bool)> {
        let target = self.state.lock().await.target(p);
        if !target.is_empty() {
            return Ok((target, false));
        }
        let cwd = s(p, "cwd");
        let host = s(p, "machine");
        ensure!(
            permit
                && !s(p, "authorSession").is_empty()
                && !cwd.is_empty()
                && !s(p, "authorKind").is_empty(),
            "author session unavailable"
        );
        let path = if host.is_empty() {
            cwd.to_owned()
        } else {
            format!("{host}:{cwd}")
        };
        self.obtain(p,&json!({"kind":p["authorKind"],"cwd":path,"session":p["authorSession"],"profile":p["authorProfile"],"text":prompt}),budget).await
    }
    fn resume_owner(
        agents: &[Value],
        p: &Value,
        connected: bool,
        starting: bool,
    ) -> Result<String> {
        let target = State::target_in(agents, p);
        let unidentified = agents.iter().any(|a| {
            if machine(s(a, "pane")) != s(p, "machine")
                || (!s(p, "authorSession").is_empty() && !s(a, "session").is_empty())
            {
                return false;
            }
            (!s(p, "authorPane").is_empty() && a["pane"] == p["authorPane"])
                || (State::compatible(a, p)
                    && (s(a, "cwd").is_empty() || s(p, "cwd").is_empty() || a["cwd"] == p["cwd"]))
        });
        let evidence = ResumeEvidence::run(&ResumeEvidenceInput {
            connected,
            matched: !target.is_empty(),
            unidentified,
            starting,
        });
        if evidence.reuse {
            return Ok(target);
        }
        ensure!(evidence.vacant, AwaitOwner);
        Ok(String::new())
    }
    async fn obtain(&self, p: &Value, request: &Value, budget: &str) -> Result<(String, bool)> {
        let session = s(p, "authorSession");
        let host = s(p, "machine");
        // Profile-less feed metadata and named restores can refer to the same
        // writer. Serialize before testing compatibility with an existing pane.
        let key = if session.is_empty() {
            format!(
                "{host}/continue/{}/{}/{}",
                s(p, "authorKind"),
                s(p, "authorProfile"),
                s(p, "cwd")
            )
        } else {
            format!("{host}/{}", crate::identity::id(session))
        };
        let guard = {
            let mut locks = self.resume.lock().await;
            locks.retain(|_, v| v.strong_count() > 0);
            let lock = locks
                .get(&key)
                .and_then(|v| v.upgrade())
                .unwrap_or_default();
            locks.insert(key.clone(), Arc::downgrade(&lock));
            lock
        };
        let _owner = guard.lock().await;
        let st = self.state.lock().await;
        let live = st.target(p);
        let booting = st.resumed.get(&key).filter(|(_, until, _)| *until > now());
        let claim = Ownership::run(&OwnershipInput {
            request: true,
            live: !live.is_empty(),
            connected: true,
            busy: false,
            launched: booting.is_some(),
        });
        if !live.is_empty() {
            return Ok((live, false));
        }
        if let Some((pane, _, owner)) = booting {
            ensure!(
                State::compatible(owner, p) || (!session.is_empty() && State::same_kind(owner, p)),
                AwaitOwner
            );
            return Ok((pane.clone(), false));
        }
        drop(st);
        if !host.is_empty() && budget.is_empty() {
            // A resumed sandbox may restore the old pane. Query it again
            // after waking, before giving this owner permission to launch.
            let addr = s(p, "authorPane");
            crate::terminal::wake(&self.core, host, (!addr.is_empty()).then_some(addr)).await;
        }
        // Background replies also need a fresh lookup. Remote Claude panes
        // can be live before their owning Mac has published a session label.
        let (agents, connected) = crate::terminal::session_snapshot(&self.core, host)
            .await
            .map_err(|_| AwaitOwner)?;
        let mut st = self.state.lock().await;
        // A poll may have found the owner while this lookup was in flight.
        let observed = st.target(p);
        if !observed.is_empty() {
            return Ok((observed, false));
        }
        let starting = st
            .resumed
            .get(&key)
            .is_some_and(|(_, until, _)| *until > now());
        let live = Self::resume_owner(&agents, p, connected, starting)?;
        let decide = Ownership::run(&OwnershipInput {
            request: false,
            live: !live.is_empty(),
            connected,
            busy: claim.next_busy,
            launched: claim.next_launched,
        });
        if !live.is_empty() {
            return Ok((live, false));
        }
        ensure!(decide.launch, "session unavailable");
        if !budget.is_empty() {
            ensure!(st.resume_budget(budget), "resume limit reached");
            st.launches.retain(|_, ts| {
                ts.retain(|t| now().saturating_sub(*t) < 600000);
                !ts.is_empty()
            });
            st.launches.entry(budget.into()).or_default().push(now());
        }
        drop(st);
        let mut launch = request.clone();
        // --last can select a different thread than the one we just checked.
        if !session.is_empty() && launch["mode"] == "continue" {
            launch["mode"] = json!("resume");
        }
        let result = crate::terminal::api(&self.core, "/api/resume", &launch).await?;
        let pane = s(&result, "pane");
        ensure!(!pane.is_empty(), "resume failed");
        let mut st = self.state.lock().await;
        st.resumed.retain(|_, (_, until, _)| *until > now());
        let owner = json!({"kind":p["authorKind"],"profile":p["authorProfile"],"session":session});
        st.resumed
            .insert(key, (pane.to_owned(), now() + 30000, owner));
        let mut changed = false;
        for post in st.data["posts"].as_array_mut().unwrap() {
            if crate::identity::same(s(post, "authorSession"), session)
                && s(post, "machine") == host
                && s(post, "authorKind") == s(p, "authorKind")
                && s(post, "authorProfile") == s(p, "authorProfile")
            {
                post["authorPane"] = json!(pane);
                changed = true
            }
        }
        if changed {
            self.save(&mut st).await?
        }
        Ok((pane.into(), true))
    }
    pub(super) async fn record(
        &self,
        id: &str,
        rid: &str,
        pane: &str,
        resumed: bool,
        pending: Option<&str>,
        target: &Value,
    ) -> Result<()> {
        let mut st = self.state.lock().await;
        let Some(i) = st.find(id) else { return Ok(()) };
        let Some(r) = st.data["posts"][i]["replies"]
            .as_array_mut()
            .and_then(|items| items.iter_mut().find(|x| x["id"] == rid))
        else {
            return Ok(());
        };
        let key = format!("{id}/{rid}/{}", s(target, "authorPane"));
        if let Some(text) = pending {
            r["queued"] = json!(true);
            if !st.data["outbox"].is_object() {
                st.data["outbox"] = json!({})
            }
            let mut dest = json!({});
            for k in [
                "authorPane",
                "authorKind",
                "authorProfile",
                "authorSession",
                "cwd",
                "authorPaneCwd",
                "machine",
            ] {
                if !target[k].is_null() {
                    dest[k] = target[k].clone()
                }
            }
            let retries = number(&st.data["outbox"][&key], "retries")
                .saturating_add(1)
                .min(7);
            st.data["outbox"][&key] = json!({"id":id,"reply":rid,"pane":pane,"text":text,"target":dest,"retries":retries,"retryAt":now()+500*(1u64<<retries)});
        } else {
            confirm_reply(r, pane, resumed);
            if let Some(map) = st.data["outbox"].as_object_mut() {
                map.remove(&key);
            }
            if let Some(sub) = st.subscribers.get_mut(pane) {
                sub.push.hinted_outbox.remove(&key);
            }
        }
        self.save(&mut st).await
    }
    pub(super) async fn dispatch(
        &self,
        id: &str,
        rid: &str,
        pane: &str,
        text: &str,
        target: &Value,
        foreground_idle: bool,
    ) -> Result<bool> {
        let ok = crate::terminal::send_feed(
            &self.core,
            pane,
            text,
            s(target, "authorSession"),
            foreground_idle,
        )
        .await
        .is_ok();
        self.record(id, rid, pane, false, (!ok).then_some(text), target)
            .await?;
        Ok(ok)
    }
    pub(super) async fn dispatch_batch(&self, batch: OutboxBatch) -> Result<bool> {
        let ok = crate::terminal::send_feed(
            &self.core,
            &batch.pane,
            &batch.text,
            &batch.session,
            batch.foreground_idle,
        )
        .await
        .is_ok();
        let mut st = self.state.lock().await;
        let t = now();
        for item in batch.items {
            let Some(i) = st.find(&item.id) else {
                if let Some(map) = st.data["outbox"].as_object_mut() {
                    map.remove(&item.key);
                }
                continue;
            };
            let Some(r) = st.data["posts"][i]["replies"]
                .as_array_mut()
                .and_then(|items| items.iter_mut().find(|x| x["id"] == item.rid))
            else {
                if let Some(map) = st.data["outbox"].as_object_mut() {
                    map.remove(&item.key);
                }
                continue;
            };
            if ok {
                confirm_reply(r, &batch.pane, false);
                if let Some(map) = st.data["outbox"].as_object_mut() {
                    map.remove(&item.key);
                }
                if let Some(sub) = st.subscribers.get_mut(&batch.pane) {
                    sub.push.hinted_outbox.remove(&item.key);
                }
            } else {
                r["queued"] = json!(true);
                if !st.data["outbox"].is_object() {
                    st.data["outbox"] = json!({})
                }
                let mut dest = json!({});
                for k in [
                    "authorPane",
                    "authorKind",
                    "authorProfile",
                    "authorSession",
                    "cwd",
                    "authorPaneCwd",
                    "machine",
                ] {
                    if !item.target[k].is_null() {
                        dest[k] = item.target[k].clone();
                    }
                }
                let retries = number(&st.data["outbox"][&item.key], "retries")
                    .saturating_add(1)
                    .min(7);
                st.data["outbox"][&item.key] = json!({
                    "id": item.id,
                    "reply": item.rid,
                    "pane": batch.pane,
                    "text": item.text,
                    "target": dest,
                    "retries": retries,
                    "retryAt": t + 500 * (1u64 << retries),
                });
            }
        }
        self.save(&mut st).await?;
        Ok(ok)
    }
    pub(super) fn collect_pending(&self, st: &mut State) -> Vec<OutboxBatch> {
        let t = now();
        let Some(map) = st.data["outbox"].as_object() else {
            return vec![];
        };
        let mut due = vec![];
        for (key, entry) in map {
            if number(entry, "retryAt") > t || number(entry, "sendingUntil") > t {
                continue;
            }
            let id = s(entry, "id");
            let rid = s(entry, "reply");
            let Some(i) = st.find(id) else { continue };
            let p = entry.get("target").unwrap_or(&st.posts()[i]);
            let target = st.target(p);
            if target.is_empty()
                || !st.ready_to_prompt(&target, st.agent(&target))
                || st.has_inflight_outbox(&target)
            {
                continue;
            }
            let at = list(&st.posts()[i], "replies")
                .iter()
                .find(|r| s(r, "id") == rid)
                .map(|r| number(r, "at"))
                .unwrap_or(0);
            due.push((
                at,
                key.clone(),
                id.to_owned(),
                rid.to_owned(),
                target,
                s(entry, "text").to_owned(),
                p.clone(),
            ));
        }
        due.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let mut by_pane: HashMap<String, usize> = HashMap::new();
        let mut batches: Vec<OutboxBatch> = vec![];
        for (_, key, id, rid, pane, text, target) in due {
            let idx = *by_pane.entry(pane.clone()).or_insert_with(|| {
                let agent = st.agent(&pane);
                batches.push(OutboxBatch {
                    session: s(agent, "session").to_owned(),
                    foreground_idle: st.is_fg_idle(&pane, agent),
                    pane: pane.clone(),
                    items: vec![],
                    text: String::new(),
                });
                batches.len() - 1
            });
            let batch = &mut batches[idx];
            if !batch.items.is_empty() && batch.text.len() + text.len() + 1 > 100_000 {
                continue;
            }
            if !batch.text.is_empty() {
                batch.text.push('\n');
            }
            batch.text.push_str(&text);
            st.data["outbox"][&key]["sendingUntil"] = json!(t + 60000);
            st.data["outbox"][&key]["retryAt"] = json!(t + 60000);
            batch.items.push(OutboxItem {
                key,
                id,
                rid,
                text,
                target,
            });
        }
        for batch in &batches {
            if !matches!(s(st.agent(&batch.pane), "status"), "idle" | "finished" | "done") {
                if let Some(sub) = st.subscribers.get_mut(&batch.pane) {
                    sub.fg_idle.clear(turn::TurnEvent::Dispatched);
                }
            }
        }
        batches
    }
}

pub(super) struct OutboxItem {
    pub(super) key: String,
    pub(super) id: String,
    pub(super) rid: String,
    pub(super) text: String,
    pub(super) target: Value,
}
pub(super) struct OutboxBatch {
    session: String,
    foreground_idle: bool,
    pub(super) pane: String,
    pub(super) items: Vec<OutboxItem>,
    pub(super) text: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sandbox_restores_wait_for_identity_across_harnesses() -> Result<()> {
        for kind in crate::capabilities::FEED_RESUME {
            let post = json!({"machine":"box","authorKind":kind,"authorProfile":"tom","authorSession":"T-abc","cwd":"/repo"});
            let mut pane =
                json!({"pane":"box/t2","kind":kind,"cwd":"/repo","profile":format!("{kind}[tom]")});
            assert!(Feed::resume_owner(&[pane.clone()], &post, true, false).is_err());
            pane["session"] = json!("T-abc");
            assert_eq!(
                Feed::resume_owner(&[pane.clone()], &post, true, false)?,
                "box/t2"
            );
            assert!(Feed::resume_owner(&[pane], &post, false, false).is_err());
        }
        Ok(())
    }
    #[test]
    fn resume_evidence_laws() {
        let v =
            gdp_wired::prelude::prove_decision(&ResumeEvidence::machine(), &ResumeEvidence::laws());
        assert!(v.proven && v.checked, "{v:?}");
    }
    #[test]
    fn same_folder_is_not_session_identity() -> Result<()> {
        let target =
            json!({"authorKind":"codex","authorSession":"second","machine":"","cwd":"/reflex"});
        let mut pane = json!({"pane":"t1","kind":"codex","session":"","cwd":"/reflex"});
        assert!(Feed::resume_owner(&[pane.clone()], &target, true, false).is_err());
        pane["session"] = json!("first");
        assert!(Feed::resume_owner(&[pane.clone()], &target, true, false)?.is_empty());
        pane["session"] = json!("second");
        assert_eq!(Feed::resume_owner(&[pane], &target, true, false)?, "t1");
        Ok(())
    }

    #[test]
    fn reply_never_relaunches_an_unidentified_live_author() -> Result<()> {
        let post = json!({"authorPane":"air/t1","machine":"air","authorKind":"claude","authorProfile":"tom","authorSession":"abc"});
        let mut live = json!({"pane":"air/t1","kind":"claude","profile":"tom","session":""});
        assert!(Feed::resume_owner(&[live.clone()], &post, true, false).is_err());
        live["session"] = json!("abc");
        assert_eq!(Feed::resume_owner(&[live], &post, true, false)?, "air/t1");
        assert!(Feed::resume_owner(&[], &post, true, false)?.is_empty());
        Ok(())
    }

    #[test]
    fn live_session_with_drifted_profile_label_is_reused_not_relaunched() -> Result<()> {
        let post = json!({"authorPane":"mini2/t6g","machine":"mini2","authorKind":"agy","authorProfile":"mono","authorSession":"4220970b-4d4e-4a5a-a2bb-66de1cedf7fa","cwd":"/repo"});
        let drifted = json!({"pane":"mini2/t6g","kind":"agy","profile":"linkme","session":"4220970b-4d4e-4a5a-a2bb-66de1cedf7fa","cwd":"/repo"});
        assert_eq!(
            Feed::resume_owner(&[drifted.clone()], &post, true, false)?,
            "mini2/t6g"
        );
        // Exact profile match still wins over a drifted label when both exist.
        let exact = json!({"pane":"mini2/t6z","kind":"agy","profile":"mono","session":"4220970b-4d4e-4a5a-a2bb-66de1cedf7fa","cwd":"/repo"});
        assert_eq!(
            Feed::resume_owner(&[drifted, exact], &post, true, false)?,
            "mini2/t6z"
        );
        // A different harness kind never aliases the session.
        let other_kind = json!({"pane":"mini2/t6g","kind":"codex","profile":"linkme","session":"4220970b-4d4e-4a5a-a2bb-66de1cedf7fa","cwd":"/repo"});
        assert!(Feed::resume_owner(&[other_kind], &post, true, false)?.is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn remote_reply_waits_for_identity_then_uses_original_pane() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("fake.sock");
        let core = UnixListener::bind(&path)?;
        let f = Feed::new(dir.path(), path.to_str().unwrap()).await?;
        let task = tokio::spawn(async move {
            let (mut conn, _) = core.accept().await.unwrap();
            let mut line = String::new();
            BufReader::new(&mut conn)
                .read_line(&mut line)
                .await
                .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&line).unwrap()["method"],
                "terminal.list"
            );
            let resp = json!({"result":{"machines":[{"name":"air","state":"connected"}],
                "terminals":[{"address":"air/t1","state":"live","status":{"app":"claude-code","state":"done"},
                "labels":{"reflex.kind":"claude","reflex.profile":"tom"}}]}});
            conn.write_all(format!("{resp}\n").as_bytes())
                .await
                .unwrap();
        });
        let post = json!({"authorPane":"air/t1","machine":"air","authorKind":"claude","authorProfile":"tom","authorSession":"abc","cwd":"/tmp","id":"p","replies":[{"id":"r"}]});
        let reply = json!({"author":"t2","id":"r"});
        f.state.lock().await.data["posts"] = json!([post]);
        let result = f.deliver("p", &reply, &post, "hello").await?;
        task.await?;
        assert_eq!(result, ("air/t1".to_owned(), false, false));
        let mut st = f.state.lock().await;
        assert!(st.resumed.is_empty());
        assert_eq!(st.data["posts"][0]["replies"][0]["queued"], true);
        st.data["outbox"]["p/r/air/t1"]["retryAt"] = json!(0);
        assert!(f.collect_pending(&mut st).is_empty());
        st.agents = vec![
            json!({"pane":"air/t1","session":"abc","kind":"claude","profile":"tom","status":"done"}),
        ];
        let pending = f.collect_pending(&mut st);
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].pane, "air/t1");
        assert_eq!(pending[0].items.len(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn batched_idle_outbox_sends_all_queued_comments_together_in_order() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("fake.sock");
        let core = UnixListener::bind(&path)?;
        let f = Feed::new(dir.path(), path.to_str().unwrap()).await?;
        let task = tokio::spawn(async move {
            let (mut conn, _) = core.accept().await.unwrap();
            let mut line = String::new();
            BufReader::new(&mut conn).read_line(&mut line).await.unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&line).unwrap()["method"],
                "terminal.get"
            );
            conn.write_all(b"{\"result\":{\"status\":{\"app\":\"antigravity\",\"state\":\"idle\"}}}\n")
                .await
                .unwrap();
            let (mut conn, _) = core.accept().await.unwrap();
            let mut line = String::new();
            BufReader::new(&mut conn).read_line(&mut line).await.unwrap();
            let q: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(q["method"], "terminal.send");
            let text = s(&q["params"], "text").to_owned();
            conn.write_all(b"{\"result\":{\"ok\":true}}\n")
                .await
                .unwrap();
            text
        });
        f.observe(&[
            json!({"pane":"t1tv","session":"","kind":"agy","profile":"tom","status":"working","cwd":"/repo"}),
        ])
        .await;
        // Post authored from an ovnfs checkout subdirectory while pane cwd is /repo.
        let p = f
            .api(
                "",
                &json!({"op":"post","pane":"t1tv","title":"Hero","cwd":"/checkouts/wave3"}),
            )
            .await?;
        let pid = s(&p["post"], "id");
        for i in 1..=8 {
            let r = f
                .api(
                    "/api/feed/reply",
                    &json!({"id":pid,"body":format!("Note {i}"),"resolve":false}),
                )
                .await?;
            assert_eq!(r["queued"], true);
        }
        {
            let mut st = f.state.lock().await;
            for v in st.data["outbox"].as_object_mut().unwrap().values_mut() {
                v["retryAt"] = json!(0);
            }
            st.agents[0]["status"] = json!("idle");
            let batches = f.collect_pending(&mut st);
            assert_eq!(batches.len(), 1);
            assert_eq!(batches[0].pane, "t1tv");
            assert_eq!(batches[0].items.len(), 8);
            drop(st);
            assert!(f.dispatch_batch(batches.into_iter().next().unwrap()).await?);
        }
        let sent = task.await?;
        let mut last = 0;
        for i in 1..=8 {
            let pos = sent.find(&format!("Note {i}")).unwrap();
            assert!(pos >= last, "out of order: {sent}");
            last = pos;
        }
        let st = f.state.lock().await;
        assert!(st.data["outbox"].as_object().unwrap().is_empty());
        assert_eq!(list(&st.posts()[0], "replies").len(), 8);
        assert!(list(&st.posts()[0], "replies")
            .iter()
            .all(|r| r["delivered"] == true && r["queued"] == false));
        Ok(())
    }

    #[tokio::test]
    async fn feed_and_ui_share_a_single_launch() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("fake.sock");
        let core = UnixListener::bind(&path)?;
        let f = Feed::new(dir.path(), path.to_str().unwrap()).await?;
        let task = tokio::spawn(async move {
            let (mut snapshot, _) = core.accept().await.unwrap();
            let mut line = String::new();
            BufReader::new(&mut snapshot)
                .read_line(&mut line)
                .await
                .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&line).unwrap()["method"],
                "terminal.list"
            );
            snapshot
                .write_all(b"{\"result\":{\"terminals\":[]}}\n")
                .await
                .unwrap();
            let (mut conn, _) = core.accept().await.unwrap();
            let mut line = String::new();
            BufReader::new(&mut conn)
                .read_line(&mut line)
                .await
                .unwrap();
            let q: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(q["method"], "terminal.run");
            assert_eq!(q["params"]["labels"]["reflex.session"], "abc");
            conn.write_all(b"{\"result\":{\"address\":\"t9\"}}\n")
                .await
                .unwrap();
            // A second launch would either be refused or get no reply.
        });
        let q = json!({"pane":"t3","kind":"decision","title":"Test","authorKind":"codex","session":"abc","cwd":"/tmp"});
        let post = f.api("/api/feed/post", &q).await?;
        let action = json!({"kind":"codex","session":"abc","cwd":"/tmp"});
        let open = json!({"id":post["post"]["id"]});
        let (api, feed) = tokio::join!(f.resume_action(&action), f.api("/api/feed/open", &open));
        task.await?;
        let (a, b) = (api?, feed?);
        assert_eq!(a["pane"], "t9");
        assert_eq!(a["pane"], b["pane"]);
        assert_ne!(a["resumed"], b["resumed"]);
        f.observe(&[json!({"pane":"t9","kind":"codex","session":"","cwd":"/tmp"})])
            .await;
        let alias = json!({"kind":"codex[tom]","session":"time_abc.jsonl","cwd":"/tmp"});
        assert_eq!(f.resume_action(&alias).await?["pane"], "t9");
        f.observe(&[json!({"pane":"t9","kind":"codex","session":"abc","cwd":"/tmp"})])
            .await;
        assert_eq!(f.resume_action(&action).await?["pane"], "t9");
        f.observe(&[]).await;
        assert!(f.state.lock().await.resumed.is_empty());
        Ok(())
    }
}

pub(super) fn confirm_reply(r: &mut Value, pane: &str, resumed: bool) {
    r["delivered"] = json!(true);
    let mut delivered = list(r, "deliveredTo").to_vec();
    if !delivered.iter().any(|x| x == pane) {
        delivered.push(json!(pane))
    }
    r["deliveredTo"] = json!(delivered);
    r["queued"] = json!(false);
    r["resumed"] = json!(resumed);
}
