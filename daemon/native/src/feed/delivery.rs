use super::*;
use reflex_policies::{Ownership, OwnershipInput};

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
        if s(q, "mode") == "fork" || s(q, "session").is_empty() {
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
        if !host.is_empty() && crate::terminal::use_legacy(&self.core, host).await {
            return crate::terminal::api(&self.core, "/api/resume", q).await;
        }
        let target = json!({"authorSession":q["session"],"authorProfile":profile,"authorKind":kind,"cwd":cwd,"machine":host});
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
    async fn obtain(&self, p: &Value, request: &Value, budget: &str) -> Result<(String, bool)> {
        let session = s(p, "authorSession");
        let host = s(p, "machine");
        let key = format!(
            "{host}/{}/{}:{session}",
            s(p, "authorKind"),
            s(p, "authorProfile")
        );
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
        let booting = st.resumed.get(&key).filter(|(_, until)| *until > now());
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
        if let Some((pane, _)) = booting {
            return Ok((pane.clone(), false));
        }
        drop(st);
        if !host.is_empty() && budget.is_empty() {
            // A resumed sandbox may restore the old pane. Query it again
            // after waking, before giving this owner permission to launch.
            let addr = s(p, "authorPane");
            crate::terminal::wake(&self.core, host, (!addr.is_empty()).then_some(addr)).await;
            let (agents, _) = crate::terminal::agents_with_children(&self.core).await?;
            let target = State::target_in(&agents, p);
            if !target.is_empty() {
                return Ok((target, false));
            }
        }
        let connected = host.is_empty()
            || rpc(&self.core, "machine.list", json!({}))
                .await
                .is_ok_and(|r| {
                    list(&r, "machines")
                        .iter()
                        .any(|m| m["name"] == host && m["state"] == "connected")
                });
        let mut st = self.state.lock().await;
        let live = st.target(p);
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
        let result = crate::terminal::api(&self.core, "/api/resume", request).await?;
        let pane = s(&result, "pane");
        ensure!(!pane.is_empty(), "resume failed");
        let mut st = self.state.lock().await;
        st.resumed.retain(|_, (_, until)| *until > now());
        st.resumed.insert(key, (pane.to_owned(), now() + 30000));
        let mut changed = false;
        for post in st.data["posts"].as_array_mut().unwrap() {
            if s(post, "authorSession") == session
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
                "machine",
            ] {
                dest[k] = target[k].clone()
            }
            let retries = number(&st.data["outbox"][&key], "retries")
                .saturating_add(1)
                .min(7);
            st.data["outbox"][&key] = json!({"id":id,"reply":rid,"pane":pane,"text":text,"target":dest,"retries":retries,"retryAt":now()+500*(1u64<<retries)});
        } else {
            r["delivered"] = json!(true);
            let mut delivered = list(r, "deliveredTo").to_vec();
            if !delivered.iter().any(|x| x == pane) {
                delivered.push(json!(pane))
            }
            r["deliveredTo"] = json!(delivered);
            r["queued"] = json!(false);
            r["resumed"] = json!(resumed);
            if let Some(map) = st.data["outbox"].as_object_mut() {
                map.remove(&key);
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
    ) -> Result<bool> {
        let ok = crate::terminal::api(&self.core, "/api/send", &json!({"pane":pane,"text":text}))
            .await
            .is_ok_and(|x| x["ok"] == true);
        self.record(id, rid, pane, false, (!ok).then_some(text), target)
            .await?;
        Ok(ok)
    }
    pub(super) fn collect_pending(
        &self,
        st: &mut State,
    ) -> Vec<(String, String, String, String, Value)> {
        let mut pending = vec![];
        let mut targets = HashSet::new();
        let Some(map) = st.data["outbox"].as_object() else {
            return pending;
        };
        let entries = map.clone();
        for (key, entry) in entries {
            let id = s(&entry, "id");
            let rid = s(&entry, "reply");
            if number(&entry, "retryAt") > now() {
                continue;
            }
            let Some(i) = st.find(id) else { continue };
            let p = entry.get("target").unwrap_or(&st.posts()[i]);
            let target = st.target(p);
            if target.is_empty()
                || !matches!(s(st.agent(&target), "status"), "idle" | "finished" | "done")
                || !targets.insert(target.clone())
            {
                continue;
            }
            let destination = p.clone();
            st.data["outbox"][&key]["retryAt"] = json!(now() + 60000);
            pending.push((
                id.into(),
                rid.into(),
                target,
                s(&entry, "text").into(),
                destination,
            ));
        }
        pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn feed_and_ui_share_a_single_launch() -> Result<()> {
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
        f.observe(&[json!({"pane":"t9","kind":"codex","session":"abc","cwd":"/tmp"})])
            .await;
        assert_eq!(f.resume_action(&action).await?["pane"], "t9");
        f.observe(&[]).await;
        assert!(f.state.lock().await.resumed.is_empty());
        Ok(())
    }
}
