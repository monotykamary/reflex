use super::*;
use crate::terminal::{apply_labels, kind, shell};

fn split(pane: &str) -> (&str, &str) {
    pane.rsplit_once('/').unwrap_or(("", pane))
}

fn live_agents(ts: &mut [Value]) -> Vec<&Value> {
    for t in &mut *ts {
        apply_labels(t);
    }
    ts.iter()
        .filter(|t| t["state"] != "finished" && !shell(t) && !kind(t).is_empty())
        .collect()
}

fn resolve<'a>(live: &[&'a Value], id: &str) -> Result<&'a Value> {
    ensure!(!id.is_empty(), "missing agent");
    if let Some(t) = live.iter().find(|t| t["address"] == id) {
        return Ok(t);
    }
    let (machine, name) = split(id);
    let mut matches = live.iter().copied().filter(|t| {
        (machine.is_empty() || split(s(t, "address")).0 == machine)
            && s(t, "name").eq_ignore_ascii_case(name)
    });
    let t = matches
        .next()
        .ok_or_else(|| anyhow!("no live agent named {id}"))?;
    ensure!(
        matches.next().is_none(),
        "ambiguous agent {id}, use a pane ID"
    );
    Ok(t)
}

fn rename_plan(ts: &mut [Value], q: &Value) -> Result<(String, String, String)> {
    let name = s(q, "name");
    ensure!(
        name.len() <= 128
            && name.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            && !posts::reserved(&name.to_ascii_lowercase()),
        "invalid or reserved agent name {name:?}"
    );
    let live = live_agents(ts);
    let t = resolve(&live, s(q, "target"))?;
    let pane = s(t, "address").to_owned();
    let old = s(t, "name").to_owned();
    ensure!(
        !ts.iter().any(|other| other["state"] != "finished"
            && (split(s(other, "address")).1.eq_ignore_ascii_case(name)
                || (other["address"] != pane && s(other, "name").eq_ignore_ascii_case(name)))),
        "name already in use: {name}"
    );
    Ok((pane, old, name.into()))
}

// Validate the whole request against one snapshot before writing any labels.
fn plan(ts: &mut [Value], q: &Value) -> Result<(Vec<String>, String)> {
    let live = live_agents(ts);
    let address = |id: &str| -> Result<String> { Ok(s(resolve(&live, id)?, "address").into()) };
    let mut children = Vec::new();
    for child in list(q, "children") {
        let pane = address(child.as_str().unwrap_or(""))?;
        if !children.contains(&pane) {
            children.push(pane);
        }
    }
    ensure!(!children.is_empty(), "missing children");
    ensure!(q["under"].is_string(), "missing parent");
    let id = s(q, "under");
    if id.is_empty() {
        return Ok((children, String::new()));
    }
    let parent = address(id)?;
    ensure!(
        children.iter().all(|c| split(c).0 == split(&parent).0),
        "parent and children must be on the same machine"
    );
    let mut up = parent.as_str();
    let mut seen = HashSet::new();
    while !up.is_empty() {
        ensure!(
            seen.insert(up) && !children.iter().any(|c| c == up),
            "parent would create a cycle at {up}"
        );
        let Some(t) = ts.iter().find(|t| t["address"] == up) else {
            break;
        };
        up = s(t, "parent");
    }
    Ok((children, parent))
}

impl Feed {
    pub(super) async fn rename_agent(&self, q: &Value) -> Result<Value> {
        // Serialize the list/check/write transaction with remote requests and reparent.
        let _guard = self.hierarchy.lock().await;
        let mut snap = rpc(&self.core, "terminal.list", json!({"all":true})).await?;
        let ts = snap["terminals"]
            .as_array_mut()
            .ok_or_else(|| anyhow!("missing terminal list"))?;
        let (pane, old, name) = rename_plan(ts, q)?;
        if old != name {
            let mut st = self.state.lock().await;
            // Bind outstanding mentions before the old name becomes reusable.
            let live = live_agents(ts);
            let agents: Vec<_> = live
                .iter()
                .map(|t| json!({"name":t["name"],"pane":t["address"]}))
                .collect();
            for post in st.data["posts"].as_array_mut().unwrap() {
                if post["status"] == "open" {
                    posts::bind_mentions(post, &agents);
                }
            }
            self.save(&mut st).await?;
            rpc(
                &self.core,
                "terminal.label",
                json!({"terminal":pane,"labels":{"reflex.name":name}}),
            )
            .await?;
            for agent in &mut st.agents {
                if agent["pane"] == pane {
                    agent["name"] = json!(name);
                }
            }
            if let Some(contacts) = st.data["contacts"].as_array_mut() {
                for c in contacts {
                    if c["pane"] == pane || c["resumedPane"] == pane {
                        c["name"] = json!(name);
                    }
                }
            }
            self.save(&mut st).await?;
        }
        Ok(json!({"ok":true,"pane":pane,"oldName":old,"name":name}))
    }

    pub(super) async fn reparent(&self, q: &Value) -> Result<Value> {
        let _guard = self.hierarchy.lock().await;
        let mut snap = rpc(&self.core, "terminal.list", json!({"all":true})).await?;
        let ts = snap["terminals"]
            .as_array_mut()
            .ok_or_else(|| anyhow!("missing terminal list"))?;
        let (children, parent) = plan(ts, q)?;
        let label = if parent.is_empty() {
            "-"
        } else {
            split(&parent).1
        };
        for (i, child) in children.iter().enumerate() {
            rpc(
                &self.core,
                "terminal.label",
                json!({"terminal":child,"labels":{"reflex.parent":label}}),
            )
            .await
            .map_err(|e| anyhow!("could not update {child} after {i} moves: {e}"))?;
            let mut st = self.state.lock().await;
            if let Some(a) = st.agents.iter_mut().find(|a| a["pane"] == *child) {
                a["parent"] = json!(parent);
            }
            if let Some(contacts) = st.data["contacts"].as_array_mut() {
                contacts.retain(|c| c["pane"] != *child);
            }
        }
        Ok(json!({"ok":true,"children":children,"parent":parent}))
    }
}

#[test]
fn move_live_agents() {
    let mut ts: Vec<Value> = [("t1","lead",""),("t2","worker","t1"),("t3","same","t2"),("t4","same",""),("mac/t5","away",""),("mac/t6","remote","")].into_iter().map(|(address,name,parent)|json!({"address":address,"name":name,"parent":parent,"labels":{"reflex.kind":"codex"}})).collect();
    let req = |children: &[&str], parent: &str| json!({"children":children,"under":parent});
    let (cs, p) = plan(&mut ts, &req(&["worker", "t4", "t2"], "lead")).unwrap();
    assert_eq!(cs, ["t2", "t4"]);
    assert_eq!(p, "t1");
    for q in [
        req(&["t4", "t1"], "t3"),
        req(&["lead"], "t1"),
        req(&["same"], "lead"),
        req(&["t4", "missing"], "t1"),
        req(&["away"], "lead"),
    ] {
        assert!(plan(&mut ts, &q).is_err());
    }
    ts[1]["labels"]["reflex.parent"] = json!("-");
    ts[4]["labels"]["reflex.parent"] = json!("t6");
    assert!(plan(&mut ts, &req(&["lead"], "t3")).is_ok());
    assert_eq!(ts[1]["parent"], "");
    assert_eq!(ts[4]["parent"], "mac/t6");
    assert!(plan(&mut ts, &req(&["remote"], "away")).is_err());
    ts[0]["state"] = json!("finished");
    assert!(plan(&mut ts, &req(&["worker"], "lead")).is_err());
}

#[test]
fn rename_alias_and_pending_mentions() {
    let mut ts = vec![
        json!({"address":"mini/t1","name":"review","parent":"mini/t2","labels":{"reflex.kind":"codex","reflex.session":"abc"}}),
        json!({"address":"t2","name":"lead","labels":{"reflex.kind":"codex"}}),
    ];
    let mut post =
        json!({"status":"open","mentions":["review"],"authorPane":"t2","authorName":"lead"});
    posts::bind_mentions(&mut post, &[json!({"name":"review","pane":"mini/t1"})]);
    let req = |target: &str, name: &str| json!({"target":target,"name":name});
    for bad in ["LEAD", "t2", "all", "parent", "bad/name", ""] {
        assert!(rename_plan(&mut ts, &req("mini/t1", bad)).is_err());
    }
    let (pane, old, name) = rename_plan(&mut ts, &req("mini/review", "elmo-v2.1")).unwrap();
    assert_eq!(pane, "mini/t1");
    assert_eq!(old, "review");
    ts[0]["labels"]["reflex.name"] = json!(name);
    assert!(rename_plan(&mut ts, &req("review", "new")).is_err());
    assert_eq!(ts[0]["labels"]["reflex.session"], "abc");
    assert_eq!(ts[0]["parent"], "mini/t2");
    assert!(posts::route(&post, &pane, &ts[0], None).is_some());
    assert!(posts::route(&post, "t4", &json!({"name":"review"}), None).is_none());
    assert_eq!(post["authorName"], "lead");
}
