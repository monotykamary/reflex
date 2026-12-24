use super::*;
use crate::terminal::{apply_parent, kind, shell};

fn split(pane: &str) -> (&str, &str) {
    pane.rsplit_once('/').unwrap_or(("", pane))
}

// Validate the whole request against one snapshot before writing any labels.
fn plan(ts: &mut [Value], q: &Value) -> Result<(Vec<String>, String)> {
    for t in &mut *ts {
        apply_parent(t);
    }
    let live: Vec<_> = ts
        .iter()
        .filter(|t| t["state"] != "finished" && !shell(t) && !kind(t).is_empty())
        .collect();
    let resolve = |id: &str| -> Result<String> {
        ensure!(!id.is_empty(), "missing agent");
        if live.iter().any(|t| t["address"] == id) {
            return Ok(id.into());
        }
        let mut matches = live.iter().filter(|t| t["name"] == id);
        let t = matches
            .next()
            .ok_or_else(|| anyhow!("no live agent named {id}"))?;
        ensure!(
            matches.next().is_none(),
            "ambiguous agent {id}, use a pane ID"
        );
        Ok(s(t, "address").into())
    };
    let mut children = Vec::new();
    for child in list(q, "children") {
        let pane = resolve(child.as_str().unwrap_or(""))?;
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
    let parent = resolve(id)?;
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
