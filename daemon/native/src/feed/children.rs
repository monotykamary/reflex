use super::*;
impl State {
    pub(super) fn child(&self, pane: &str, q: &Value) -> Result<Option<Value>> {
        if pane.is_empty() || list(q, "mentions").len() != 1 {
            return Ok(None);
        }
        let id = list(q, "mentions")[0]
            .as_str()
            .unwrap_or("")
            .trim()
            .trim_start_matches('@')
            .to_lowercase();
        if matches!(
            id.as_str(),
            "" | "parent"
                | "user"
                | "human"
                | "me"
                | "owner"
                | "all"
                | "everyone"
                | "agents"
                | "team"
                | "swarm"
                | "*"
        ) {
            return Ok(None);
        }
        let contacts = list(&self.data, "contacts");
        let mut matches = contacts
            .iter()
            .filter(|c| c["parent"] == pane && s(c, "name").to_lowercase() == id);
        let c = if let Some(exact) = contacts
            .iter()
            .find(|c| c["parent"] == pane && (c["pane"] == id || c["resumedPane"] == id))
        {
            exact
        } else if let Some(c) = matches.next() {
            ensure!(
                matches.next().is_none(),
                "Multiple children have that name. Use the exact pane."
            );
            c
        } else {
            return Ok(None);
        };
        ensure!(c["cancelled"] != true, "Child was explicitly stopped");
        Ok(Some(c.clone()))
    }
}
impl Feed {
    pub(super) async fn address_child(&self, c: &Value) -> Result<String> {
        let mut target = recipients::recipient(c);
        if !s(c, "resumedPane").is_empty() {
            target["authorPane"] = c["resumedPane"].clone()
        }
        let key = format!("child:{}@{}", s(c, "pane"), s(c, "created"));
        let (pane, _) = self.ensure_session(&target, true, "", &key).await?;
        let mut st = self.state.lock().await;
        if let Some(contact) = st.data["contacts"]
            .as_array_mut()
            .and_then(|items| items.iter_mut().find(|x| x["pane"] == c["pane"]))
        {
            ensure!(contact["cancelled"] != true, "Child was explicitly stopped");
            if pane != s(c, "pane") {
                contact["resumedPane"] = json!(pane)
            }
        }
        Ok(pane)
    }
}
#[tokio::test]
async fn target_only_own_child_and_respect_stop() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let f = Feed::new(dir.path(), "").await?;
    let child = json!({"pane":"t3","name":"reviewer","parent":"t1","session":"a","kind":"claude","cwd":"/tmp","status":"working"});
    f.observe(&[child]).await;
    let q = json!({"op":"post","mentions":["reviewer"],"pane":"t1","title":"Status?"});
    assert_eq!(f.api("", &q).await?["post"]["childPane"], "t3");
    f.cancel_child("t3").await;
    assert_eq!(f.api("", &q).await?["ok"], false);
    Ok(())
}

impl Feed {
    pub async fn child_post(&self, mut post: Value) {
        let key = s(&post, "childWait").to_owned();
        let mut st = self.state.lock().await;
        if !key.is_empty()
            && st.posts().iter().any(|p| {
                p["childWait"] == key && p["status"] == "open" && p["originHost"] == st.host
            })
        {
            return;
        }
        post["pane"] = post["authorPane"].clone();
        post["_parent"] = post["parentPane"].clone();
        if st.post(&post).is_ok_and(|v| v["ok"] == true) {
            if !key.is_empty() {
                st.data["posts"][0]["childWait"] = json!(key)
            }
            let _ = self.save(&mut st).await;
        }
    }
    pub async fn clear_child_wait(&self, key: &str) {
        if key.is_empty() {
            return;
        }
        let mut st = self.state.lock().await;
        let host = st.host.clone();
        let mut changed = false;
        for p in st.data["posts"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .filter(|p| p["childWait"] == key && p["status"] == "open" && p["originHost"] == host)
        {
            posts::finish(p, "resolved", "terminal", "");
            changed = true;
        }
        if changed {
            let _ = self.save(&mut st).await;
        }
    }
}
#[tokio::test]
async fn child_waits_clear_only_daemon_notices() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let f = Feed::new(dir.path(), "").await?;
    let q = json!({"title":"Please review","childWait":"t4.1","kind":"blocker","authorPane":"t4","parentPane":"t1","mentions":["parent"]});
    f.child_post(q.clone()).await;
    f.child_post(q).await;
    f.api(
        "/api/feed/post",
        &json!({"title":"Separate blocker","pane":"t4","childWait":"t4.1"}),
    )
    .await?;
    f.clear_child_wait("t4.1").await;
    let st = f.state.lock().await;
    assert_eq!(st.posts().len(), 2);
    assert_eq!(st.posts()[0]["status"], "open");
    assert_eq!(st.posts()[1]["status"], "resolved");
    Ok(())
}
