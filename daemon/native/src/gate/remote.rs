// Owned hosts use the same authenticated Core connection as the terminal.
// Remote requests cannot select a machine, local transcript or administrative API.
use super::*;
use crate::terminal::rpc;
use base64::{engine::general_purpose::STANDARD, Engine};
use reflex_policies::{Bridge, BridgeInput, Hook, HookInput};
use std::sync::Weak;
use tokio::{task::JoinSet, time::sleep};

const POLL: &str = r#"exec "$HOME/.local/lib/reflex/scripts/reflex-helper" gate-poll "$@""#;

fn valid(s: &str, kind: &str) -> bool {
    let (min, max, punct) = match kind {
        "pane" if !s.contains("..") => (1, 64, "_.:-"),
        "machine" if s != "." && s != ".." => (1, 64, "_.-"),
        "id" => (8, 96, "_-"),
        _ => return false,
    };
    (min..=max).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || punct.contains(c))
}
impl Gate {
    // Mirror only exact permissions already escalated by the host daemon.
    // No transcript, tool argument, or answer is exchanged between Macs.
    pub(super) fn mirrored(&self, state: &mut State, m: &str, id: &str) -> bool {
        if !valid(m, "machine") {
            return false;
        }
        let cache = state.remote_reviews.get(m);
        let verified =
            cache.is_some_and(|(at, ids)| now().saturating_sub(*at) < 3000 && ids.contains(id));
        if cache.is_none_or(|(at, _)| now().saturating_sub(*at) >= 750)
            && state.checking.insert(m.to_owned())
        {
            let g = self.clone();
            let machine = m.to_owned();
            tokio::spawn(async move {
                let reviews = g.query_reviews(&machine).await.unwrap_or_default();
                let mut st = g.state.lock().await;
                st.checking.remove(&machine);
                st.remote_reviews.insert(machine, (now(), reviews));
            });
        }
        verified
    }
    async fn query_reviews(&self, m: &str) -> Result<HashSet<String>> {
        let line = r#"printf '%s\n' '{"op":"state","reviews":true}' | nc -w 1 -U "$HOME/Library/Application Support/Reflex/gate.sock""#;
        let result = rpc(
            &self.core,
            "machine.exec",
            json!({"on":m,"line":line,"timeout":3}),
        )
        .await?;
        if result["code"] != 0 {
            bail!("owner unavailable")
        }
        let raw = STANDARD.decode(s(&result, "stdout"))?;
        if raw.len() > 131072 {
            bail!("too many review records")
        }
        let ids: HashSet<String> = serde_json::from_slice(&raw)?;
        Ok(ids)
    }
    fn owner_record(&self, m: &str) -> bool {
        valid(m, "machine") && self.dir.join("boat/machines").join(m).exists()
    }
    pub(super) fn owns(&self, pane: &str) -> bool {
        pane.split_once('/')
            .is_none_or(|(m, p)| valid(p, "pane") && self.owner_record(m))
    }
    async fn write_remote(&self, m: &str, path: &str, body: &Value) -> Result<()> {
        if !self.owner_record(m) {
            bail!("ownership changed")
        }
        rpc(&self.core,"file.write",json!({"on":m,"path":format!(".reflex/gate/{path}"),"data":STANDARD.encode(body.to_string())})).await?;
        Ok(())
    }
    async fn dispatch_remote(&self, m: &str, item: &Value) -> Result<()> {
        let id = s(item, "id");
        let mut req = item["req"].clone();
        let pane = s(&req, "pane");
        let input = HookInput {
            owned: self.owner_record(m),
            off: s(&self.state.lock().await.config, "mode") == "off",
            id: valid(id, "id"),
            pane: valid(pane, "pane"),
            harness: matches!(
                s(&req, "harness"),
                "claude" | "codex" | "agy" | "pi" | "pi-fabric" | "opencode" | "amp"
            ),
        };
        let answer = if Hook::run(&input).accept {
            req["pane"] = json!(format!("{m}/{pane}"));
            req["machine"] = json!(m);
            req["transcriptPath"] = Value::Null;
            self.evaluate_source(&req, false, false, Some(&item["context"]))
                .await
                .unwrap_or_else(|_| ask("remote hook error"))
        } else {
            ask("remote hook rejected")
        };
        if input.id {
            self.write_remote(m, &format!("res/{id}.json"), &answer)
                .await?;
        }
        Ok(())
    }
    async fn poll_remote(&self, m: &str) -> Result<Value> {
        let state = self.state.lock().await;
        let mode = s(&state.config, "mode");
        if !self.owner_record(m) || mode == "off" {
            bail!("bridge inactive")
        }
        let params = json!({"on":m,"argv":["sh","-c",POLL,"reflex",mode,if away(&state.config){"1"}else{"0"},"25",now().to_string()],"timeout":30});
        drop(state);
        let result = rpc(&self.core, "machine.exec", params).await?;
        if result["code"] != 0 {
            bail!("remote transport unavailable")
        }
        Ok(serde_json::from_slice(
            &STANDARD.decode(s(&result, "stdout"))?,
        )?)
    }
}

async fn bridge(weak: Weak<Gate>, machine: String) -> String {
    let mut backoff = 500;
    let mut pending = JoinSet::new();
    while let Some(gate) = weak.upgrade() {
        while pending.try_join_next().is_some() {}
        match gate.poll_remote(&machine).await {
            Ok(v) if v["localGate"] == true => break,
            Ok(v) => {
                backoff = 500;
                for item in v["items"].as_array().into_iter().flatten().take(16) {
                    if pending.len() >= 64 {
                        break;
                    }
                    let m = machine.clone();
                    let g = gate.clone();
                    let item = item.clone();
                    pending.spawn(async move {
                        let _ = g.dispatch_remote(&m, &item).await;
                    });
                }
            }
            Err(_) => {
                sleep(Duration::from_millis(backoff)).await;
                backoff = (backoff * 2).min(10000)
            }
        }
    }
    machine
}

pub(super) fn start(weak: Weak<Gate>) {
    tokio::spawn(async move {
        let mut workers = JoinSet::<String>::new();
        let mut running = HashMap::<String, tokio::task::AbortHandle>::new();
        let mut local_until = HashMap::new();
        let mut last = Value::Null;
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tokio::select! {
                Some(result)=workers.join_next()=> {
                    if let Ok(m)=result {
                        local_until.insert(m.clone(),now()+300000);
                        running.remove(&m);
                        if let Some(g)=weak.upgrade(){g.state.lock().await.bridges.retain(|id|id!=&m)}
                    }
                }
                _=tick.tick()=>{}
            }
            let Some(g) = weak.upgrade() else { break };
            let config = g.state.lock().await.config.clone();
            let mode = s(&config, "mode");
            let state = json!({"mode":mode,"away":away(&config)});
            if mode == "off" && running.is_empty() {
                last = state;
                continue;
            }
            let machines = rpc(&g.core, "machine.list", json!({}))
                .await
                .unwrap_or_default();
            let mut want = HashSet::new();
            for entry in machines["machines"].as_array().into_iter().flatten() {
                let m = s(entry, "name");
                let input = BridgeInput {
                    owned: g.owner_record(m),
                    connected: entry["state"] == "connected",
                    off: mode == "off",
                    local: local_until.get(m).is_some_and(|t| *t > now()),
                };
                if Bridge::run(&input).bridge {
                    want.insert(m.to_string());
                }
                if running.contains_key(m)
                    && last != state
                    && input.owned
                    && input.connected
                    && !input.local
                {
                    let payload = json!({"v":1,"gen":now(),"ts":now() as f64/1000.0,"mode":mode,"away":away(&config)});
                    let _ = g.write_remote(m, "bridge.json", &payload).await;
                }
            }
            running.retain(|m, task: &mut tokio::task::AbortHandle| {
                if want.contains(m) {
                    true
                } else {
                    task.abort();
                    false
                }
            });
            for m in want {
                running
                    .entry(m.clone())
                    .or_insert_with(|| workers.spawn(bridge(weak.clone(), m)));
            }
            let mut active: Vec<String> = running.keys().cloned().collect();
            active.sort();
            g.state.lock().await.bridges = active;
            last = state;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn remote_namespace() {
        for s in ["", "..", ".", "a/b", "../local"] {
            assert!(!valid(s, "machine"))
        }
        for s in ["..", "x/y", "local/1", "a..b"] {
            assert!(!valid(s, "pane"))
        }
        for s in ["short", "abcd.txt", "bad/12345"] {
            assert!(!valid(s, "id"))
        }
        assert!(valid("abcdefg_1", "id"));
        assert!(valid("term:1", "pane"));
    }

    #[tokio::test]
    async fn machine_is_taken_from_transport_and_local_gate_wins() -> Result<()> {
        use tokio::net::UnixListener;
        let dir = tempfile::tempdir_in("/tmp")?;
        let d = dir.path();
        let path = d.join("core.sock");
        let gate = Gate::new(d, path.to_str().unwrap()).await?;
        gate.api("/api/gate/config", &json!({"mode":"intent","away":"on"}))
            .await?;
        fs::create_dir_all(d.join("boat/machines/owned")).await?;
        let server = UnixListener::bind(path)?;
        let listener = tokio::spawn(async move {
            let mut called = false;
            let mut results = HashMap::new();
            loop {
                let (mut sock, _) = server.accept().await?;
                let mut raw = String::new();
                BufReader::new(&mut sock).read_line(&mut raw).await?;
                let req: Value = serde_json::from_str(&raw)?;
                let params = &req["params"];
                let reply = match s(&req, "method") {
                    "machine.list" => {
                        json!({"machines":[{"name":"owned","state":"connected"},{"name":"other","state":"connected"}]})
                    }
                    "machine.exec" => {
                        assert_eq!(params["on"], "owned");
                        let items = json!({"items":[
                          {"id":"abcdefgh","req":{"pane":"p1","machine":"other","command":"git reset --hard","harness":"claude","tool":"Bash","hookEvent":"PermissionRequest"}},
                          {"id":"abcdefgh2","req":{"pane":"other/p1","command":"git reset --hard","harness":"claude","tool":"Bash","hookEvent":"PermissionRequest"}}
                        ]});
                        let body = if !called {
                            items
                        } else if results.len() == 2 {
                            json!({"localGate":true})
                        } else {
                            sleep(Duration::from_millis(30)).await;
                            json!({"items":[]})
                        };
                        called = true;
                        json!({"code":0,"stdout":STANDARD.encode(body.to_string())})
                    }
                    "file.write" => {
                        assert_eq!(params["on"], "owned");
                        let reply: Value =
                            serde_json::from_slice(&STANDARD.decode(s(params, "data"))?)?;
                        results.insert(s(params, "path").to_string(), reply);
                        json!({})
                    }
                    _ => panic!("unexpected RPC"),
                };
                let msg = json!({"result":reply});
                sock.write_all(format!("{msg}\n").as_bytes()).await?;
                if reply["stdout"] == STANDARD.encode(json!({"localGate":true}).to_string()) {
                    return Ok::<_, anyhow::Error>(results);
                }
            }
        });
        let results = timeout(Duration::from_secs(8), listener).await???;
        assert_eq!(
            results[".reflex/gate/res/abcdefgh.json"]["decision"],
            "deny"
        );
        assert_eq!(
            results[".reflex/gate/res/abcdefgh2.json"]["decision"],
            "ask"
        );
        let log = gate.api("/api/gate/log", &json!({})).await?;
        assert_eq!(log["events"][0]["pane"], "owned/p1");
        timeout(Duration::from_secs(1), async {
            while !gate.state.lock().await.bridges.is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await?;
        Ok(())
    }
}
