use super::*;

impl State {
    pub(super) fn subscriptions(&mut self, pane: &str, q: &Value) -> Value {
        if pane.is_empty() {
            return fail("agent pane required");
        }
        let mut rules = list(&self.data["subscriptions"], pane).to_vec();
        if q["op"] != "subscriptions" {
            let scope = s(q, "scope");
            let key = s(q, "key").trim();
            if !matches!(scope, "all" | "tag" | "project" | "from")
                || (scope == "all") != key.is_empty()
                || key.len() > 256
            {
                return fail("invalid subscription selector");
            }
            rules.retain(|r| r["scope"] != scope || r["key"] != key);
            if q["op"] == "subscribe" {
                let mode = s(q, "mode");
                let seconds = number(q, "seconds");
                if !matches!(mode, "eager" | "lazy" | "digest" | "silent")
                    || if mode == "digest" {
                        !(1..=86400).contains(&seconds)
                    } else {
                        !q["seconds"].is_null()
                    }
                {
                    return fail(
                        "choose eager, lazy, silent or digest with an interval of 1–86400 seconds",
                    );
                }
                rules.push(
                    json!({"scope":scope,"key":key,"mode":mode,"seconds":seconds,"since":now()}),
                );
            }
            self.data["subscriptions"][pane] = json!(rules);
        }
        json!({"ok":true,"pane":pane,"subscriptions":rules})
    }

    // Only change delivery for posts already routed to this pane.
    pub(super) fn subscription(&self, pane: &str, p: &Value) -> Option<&Value> {
        let rules = list(&self.data["subscriptions"], pane);
        rules
            .iter()
            .rev()
            .find(|r| match s(r, "scope") {
                "tag" => list(p, "tags").contains(&r["key"]),
                "project" => p["project"] == r["key"],
                "from" => p["authorPane"] == r["key"],
                _ => false,
            })
            .or_else(|| rules.iter().find(|r| r["scope"] == "all"))
    }

    pub(super) fn should_notify(
        &self,
        pane: &str,
        p: &Value,
        priority: &str,
        hook: bool,
        t: u64,
    ) -> bool {
        let Some(rule) = self.subscription(pane, p) else {
            return priority == "urgent";
        };
        match s(rule, "mode") {
            "eager" => true,
            "lazy" => {
                hook || self
                    .subscribers
                    .get(pane)
                    .and_then(|sub| sub.push.settled.as_ref())
                    .is_some_and(|(session, ids)| {
                        self.agent(pane)["session"] == *session && ids.contains(s(p, "id"))
                    })
            }
            "digest" => {
                // Fixed windows anchored at subscription time. A late poll
                // drains completed windows without including the current one.
                let start = number(rule, "since");
                let interval = number(rule, "seconds").saturating_mul(1000);
                interval > 0
                    && t.saturating_sub(start) / interval
                        > number(p, "at").saturating_sub(start) / interval
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn selectors_override_default_before_child_resume() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let mut st = f.state.lock().await;
        let child = json!({"pane":"t1","resumedPane":"t2"});
        let q = json!({"pane":"t3","cwd":"/tmp/web"});
        for (scope, key, mode, expected) in [
            ("project", "web", "silent", true),
            ("all", "", "eager", true),
            ("from", "t3", "eager", false),
            ("project", "web", "lazy", true),
        ] {
            let rule = json!({"op":"subscribe","scope":scope,"key":key,"mode":mode});
            assert_eq!(st.subscriptions("t2", &rule)["ok"], true);
            assert_eq!(st.deferred_child(&child, &q).is_some(), expected);
        }
        let remove = json!({"op":"unsubscribe","scope":"project","key":"web"});
        assert_eq!(st.subscriptions("t2", &remove)["ok"], true);
        assert!(st.deferred_child(&child, &q).is_none());
        Ok(())
    }

    #[tokio::test]
    async fn digest_batches_routine_posts_from_completed_windows_only() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let mut st = f.state.lock().await;
        st.agents = vec![json!({"pane":"t1","status":"idle"})];
        let rule = json!({"op":"subscribe","scope":"all","mode":"digest","seconds":60});
        assert_eq!(st.subscriptions("t1", &rule)["ok"], true);
        let start = now() - 90000;
        st.data["subscriptions"]["t1"][0]["since"] = json!(start);
        for delta in [1, 59999, 60000] {
            st.post(&json!({"pane":"t2","mentions":["all"],"title":delta.to_string()}))?;
            st.data["posts"][0]["at"] = json!(start + delta);
        }
        let batch = st.reserve_push("t1").unwrap();
        assert_eq!(batch.ids.len(), 2);
        assert!(!batch.ids.contains(&s(&st.posts()[0], "id").to_owned()));
        assert_eq!(st.items("t1").len(), 3);
        Ok(())
    }

    #[tokio::test]
    async fn mixed_modes_and_explicit_ack_survive_restart() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        for mode in ["lazy", "silent", "eager", "digest"] {
            let mut q = json!({"op":"subscribe","pane":"t1","scope":"tag","key":mode,"mode":mode});
            if mode == "digest" {
                q["seconds"] = json!(60);
            }
            assert_eq!(f.api("", &q).await?["ok"], true);
            f.api(
                "",
                &json!({"op":"post","pane":"t2","title":mode,"mentions":["t1","t3"],"tags":[mode]}),
            )
            .await?;
        }
        let feed = json!({"op":"feed","pane":"t1"});
        let items = f.api("", &feed).await?;
        assert_eq!(list(&items, "items").len(), 4);
        let id = &items["items"][0]["id"];
        assert_eq!(
            f.api("", &json!({"op":"show","pane":"t1","id":id})).await?["post"]["ackRequired"],
            true
        );
        {
            let mut st = f.state.lock().await;
            st.agents = vec![json!({"pane":"t1","status":"idle"})];
            let hook = st.stop_batch_info("t1").0.unwrap();
            assert_eq!(hook.ids.len(), 2);
            assert!(hook.text.contains("lazy") && hook.text.contains("eager"));
            let batch = st.reserve_push("t1").unwrap();
            assert_eq!(batch.ids.len(), 1);
            assert!(batch.text.contains("eager"));
            st.mark_delivery(&batch.ids[0], "t1", "pushed");
            let p = st.posts().iter().find(|p| p["title"] == "digest").unwrap();
            let start = number(st.subscription("t1", p).unwrap(), "since");
            assert!(!st.should_notify("t1", p, "urgent", true, start + 59999));
            assert!(st.should_notify("t1", p, "urgent", false, start + 60000));
            f.save(&mut st).await?;
        }
        drop(f);
        tokio::task::yield_now().await;
        let f = Feed::new(dir.path(), "").await?;
        assert_eq!(list(&f.api("", &feed).await?, "items").len(), 4);
        assert_eq!(list(&f.api("", &feed).await?, "items").len(), 4);
        for _ in 0..2 {
            assert_eq!(
                f.api("", &json!({"op":"ack","pane":"t1","id":id})).await?["ok"],
                true
            );
        }
        assert_eq!(list(&f.api("", &feed).await?, "items").len(), 3);
        let legacy = json!({"op":"feed","pane":"t3"});
        assert_eq!(list(&f.api("", &legacy).await?, "items").len(), 4);
        assert_eq!(f.api("", &legacy).await?["items"], json!([]));
        Ok(())
    }
}
