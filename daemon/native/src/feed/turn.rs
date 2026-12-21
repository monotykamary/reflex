// A foreground Stop hook is a delivery point even if background tasks keep
// Core working. Return context to that hook only, never type into the TUI.
use super::*;

impl Feed {
    pub(super) async fn turn_end(&self, stream: &mut UnixStream, q: &Value) -> Result<()> {
        let pane = s(q, "pane");
        let mut st = self.state.lock().await;
        let a = st.agent(pane);
        // Older Claude helpers omitted harness. A fresh non-Claude pane
        // may have only a pane address until its first session is published.
        let kind = q.get("harness").and_then(Value::as_str).unwrap_or("claude");
        let session = s(q, "session");
        let owner = s(a, "session");
        if pane.is_empty()
            || !machine(pane).is_empty()
            || !crate::capabilities::HARNESSES.contains(&kind)
            || a["kind"] != kind
            || session.is_empty()
            || a["status"] == "blocked"
            || (owner.is_empty() && !matches!(kind, "agy" | "opencode" | "codex"))
            || (!owner.is_empty() && !crate::identity::same(owner, session))
        {
            return Ok(());
        }
        let mut reason = String::new();
        let mut replies = vec![];
        if let Some(map) = st.data["outbox"].as_object() {
            for (key, entry) in map {
                let Some(i) = st.find(s(entry, "id")) else {
                    continue;
                };
                let target = entry.get("target").unwrap_or(&st.posts()[i]);
                if st.target(target) != pane || number(entry, "sendingUntil") > now() {
                    continue;
                }
                let text = s(entry, "text");
                if text.is_empty() || reason.len() + text.len() > 100_000 {
                    continue;
                }
                reason.push_str(text);
                reason.push('\n');
                replies.push(key.clone());
            }
        }
        let mut ids = vec![];
        // Include previously previewed posts. A PreToolUse hint is not a receipt.
        if let Some(batch) = st.stop_batch(pane) {
            reason.push_str(&batch.text);
            ids = batch.ids;
        }
        if reason.is_empty() {
            return Ok(());
        }
        // Serialize against idle dispatch until the helper confirms it wrote
        // the hook output. A lost client leaves every entry retryable.
        tokio::time::timeout(Duration::from_millis(400), async {
            stream
                .write_all(format!("{}\n", json!({"reason":reason})).as_bytes())
                .await?;
            ensure!(
                stream.read_u8().await? == b'+',
                "missing hook acknowledgement"
            );
            Ok::<_, anyhow::Error>(())
        })
        .await??;
        for id in ids {
            st.mark_delivery(&id, pane, "pushed");
        }
        for key in replies {
            let entry = st.data["outbox"]
                .as_object_mut()
                .unwrap()
                .remove(&key)
                .unwrap();
            let i = st.find(s(&entry, "id")).unwrap();
            if let Some(r) = st.data["posts"][i]["replies"]
                .as_array_mut()
                .and_then(|rs| rs.iter_mut().find(|r| r["id"] == entry["reply"]))
            {
                confirm_reply(r, pane, false);
            }
        }
        self.save(&mut st).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn session_and_harness_gate_every_adapter() -> Result<()> {
        for kind in crate::capabilities::HARNESSES {
            let dir = tempfile::tempdir()?;
            let f = Feed::new(dir.path(), "").await?;
            let mut a = json!({"pane":"t1","kind":kind,"session":"abc","status":"blocked"});
            f.observe(&[a.clone()]).await;
            f.api(
                "",
                &json!({"op":"post","pane":"t2","mentions":["t1"],"title":"Review"}),
            )
            .await?;
            let (mut server, mut client) = UnixStream::pair()?;
            let q = json!({"pane":"t1","harness":kind,"session":"abc"});
            f.turn_end(&mut server, &q).await?;
            a["status"] = json!("working");
            f.observe(&[a]).await;
            for wrong in [
                json!({"session":"def","harness":kind,"pane":"t1"}),
                json!({"session":"abc","harness":"unknown","pane":"t1"}),
            ] {
                f.turn_end(&mut server, &wrong).await?;
            }
            client.write_all(b"+").await?;
            f.turn_end(&mut server, &q).await?;
            drop(server);
            let mut response = String::new();
            client.read_to_string(&mut response).await?;
            assert_eq!(response.lines().count(), 1, "{kind}");
            assert!(response.contains("Review"));
        }
        Ok(())
    }
    #[tokio::test]
    async fn working_claude_gets_posts_and_replies_once_on_confirmed_stop() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        f.observe(&[
            json!({"pane":"t3","session":"abc","kind":"claude","status":"working","cwd":"/tmp"}),
        ])
        .await;
        let p = f
            .api("", &json!({"op":"post","pane":"t3","title":"Review?"}))
            .await?;
        let r = f
            .api(
                "",
                &json!({"op":"reply","id":p["post"]["id"],"body":"Retake"}),
            )
            .await?;
        assert_eq!(r["queued"], true);
        let direct = f
            .api(
                "",
                &json!({"op":"post","pane":"t1","mentions":["t3"],"title":"Parallel"}),
            )
            .await?;
        let id = s(&direct["post"], "id");
        let q = json!({"pane":"t3","session":"abc"});
        assert!(
            s(&f.api("", &json!({"op":"hint","pane":"t3"})).await?, "hint").contains("Parallel")
        );
        let (mut server, mut client) = UnixStream::pair()?;
        f.turn_end(&mut server, &json!({"pane":"t3","session":"other"}))
            .await?;
        drop(client);
        assert!(f.turn_end(&mut server, &q).await.is_err());
        let (mut server, mut client) = UnixStream::pair()?;
        client.write_all(b"+").await?;
        f.turn_end(&mut server, &q).await?;
        f.turn_end(&mut server, &q).await?;
        drop(server);
        let mut line = String::new();
        client.read_to_string(&mut line).await?;
        assert_eq!(line.lines().count(), 1);
        assert!(line.contains("Retake") && line.contains("Parallel"));
        let st = f.state.lock().await;
        assert_eq!(st.delivery(id, "t3"), "pushed");
        assert!(st.data["outbox"].as_object().unwrap().is_empty());
        Ok(())
    }
}
