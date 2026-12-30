// Owned hosts use the same authenticated Core connection as the terminal.
// Remote requests cannot select a machine, local transcript or administrative API.
use super::presentation::Evidence;
use super::*;
use crate::terminal::rpc;
use base64::{engine::general_purpose::STANDARD, Engine};
use reflex_policies::{Bridge, BridgeInput, Hook, HookInput};
use std::sync::Weak;
use std::time::Instant;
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
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct ReviewMeta {
    pub(super) defer_at: Option<u64>,
    pub(super) defer_paused: bool,
}

pub(super) struct Reviews {
    attempt: Instant,
    success: Option<Instant>,
    meta: HashMap<String, ReviewMeta>,
}

impl Default for Reviews {
    fn default() -> Self {
        Self {
            attempt: Instant::now(),
            success: None,
            meta: HashMap::new(),
        }
    }
}

impl Reviews {
    pub(super) fn update(&mut self, at: Instant, result: Option<HashMap<String, ReviewMeta>>) {
        self.attempt = at;
        if let Some(meta) = result {
            self.meta = meta;
            self.success = Some(at);
        }
    }

    #[cfg(test)]
    pub(super) fn update_ids(&mut self, at: Instant, result: Option<HashSet<String>>) {
        self.update(
            at,
            result.map(|ids| ids.into_iter().map(|id| (id, ReviewMeta::default())).collect()),
        );
    }

    pub(super) fn defer_info(&self, id: &str) -> Option<ReviewMeta> {
        self.meta.get(id).copied()
    }

    pub(super) fn set_local_hold(&mut self, id: &str, permanent: bool) {
        if let Some(entry) = self.meta.get_mut(id) {
            entry.defer_paused = true;
            if permanent {
                entry.defer_at = None;
            }
        }
    }

    fn evidence(&self, id: &str, now: Instant) -> Option<Evidence> {
        let sample = self.success?;
        if !self.meta.contains_key(id) {
            return None;
        }
        let age = now.saturating_duration_since(sample).as_millis();
        if age >= 8000 {
            return None;
        }
        if age >= 3000 || self.attempt != sample {
            return Some(Evidence::Grace);
        }
        Some(Evidence::Remote(sample))
    }
}

impl Gate {
    // Mirror only exact permissions already escalated by the host daemon.
    // No transcript, tool argument, or answer is exchanged between Macs.
    pub(super) fn mirrored(&self, state: &mut State, m: &str, id: &str) -> Option<Evidence> {
        if !valid(m, "machine") {
            return None;
        }
        let cache = state.remote_reviews.get(m);
        let verified = cache.and_then(|c| c.evidence(id, Instant::now()));
        if cache.is_none_or(|c| c.attempt.elapsed().as_millis() >= 750)
            && state.checking.insert(m.to_owned())
        {
            let g = self.clone();
            let machine = m.to_owned();
            tokio::spawn(async move {
                let sampled = Instant::now();
                let reviews = g.query_reviews(&machine).await;
                let mut st = g.state.lock().await;
                st.checking.remove(&machine);
                // An unavailable owner is distinct from a successful empty snapshot.
                let cache = st.remote_reviews.entry(machine).or_default();
                cache.update(sampled, reviews.ok());
            });
        }
        verified
    }
    async fn query_reviews(&self, m: &str) -> Result<HashMap<String, ReviewMeta>> {
        let line = r#"printf '%s\n' '{"op":"state","reviews":true,"defer":true}' | nc -w 1 -U "$HOME/Library/Application Support/Reflex/gate.sock""#;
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
        let items: Vec<Value> = serde_json::from_slice(&raw)?;
        let mut out = HashMap::new();
        for item in items {
            if let Some(id) = item.as_str() {
                out.insert(id.to_owned(), ReviewMeta::default());
            } else if let Some(id) = item["id"].as_str() {
                out.insert(
                    id.to_owned(),
                    ReviewMeta {
                        defer_at: item["deferAt"].as_u64(),
                        defer_paused: yes(&item["deferPaused"]),
                    },
                );
            }
        }
        Ok(out)
    }
    pub(super) async fn hold_remote(
        &self,
        m: &str,
        remote_pane: &str,
        hold_sec: u64,
        permanent: bool,
    ) {
        if !valid(m, "machine") || !valid(remote_pane, "pane") {
            return;
        }
        let payload = json!({
            "op": "hold",
            "pane": remote_pane,
            "holdSec": hold_sec,
            "permanent": permanent,
        })
        .to_string();
        let script = r#"printf '%s\n' "$1" | nc -w 1 -U "$HOME/Library/Application Support/Reflex/gate.sock""#;
        let _ = rpc(
            &self.core,
            "machine.exec",
            json!({"on": m, "argv": ["sh", "-c", script, "reflex", payload], "timeout": 3}),
        )
        .await;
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
            let mut fleet = HashSet::new();
            if let Ok(mut rd) = tokio::fs::read_dir(g.dir.join("boat/machines")).await {
                while let Ok(Some(entry)) = rd.next_entry().await {
                    if let Some(name) = entry.file_name().to_str() {
                        if valid(name, "machine") {
                            fleet.insert(name.to_owned());
                        }
                    }
                }
            }
            for entry in machines["machines"].as_array().into_iter().flatten() {
                let m = s(entry, "name");
                if valid(m, "machine") {
                    fleet.insert(m.to_owned());
                }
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
            {
                let mut st = g.state.lock().await;
                st.bridges = active;
                if !fleet.is_empty() {
                    st.fleet = fleet;
                }
            }
            last = state;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_refresh_preserves_only_a_bounded_exact_handoff() {
        let mut cache = Reviews::default();
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let sample = || Some(HashSet::from(["menu".to_owned()]));
        cache.update_ids(start, sample());
        assert!(matches!(
            cache.evidence("menu", at(2999)),
            Some(Evidence::Remote(_))
        ));
        assert!(matches!(
            cache.evidence("menu", at(3000)),
            Some(Evidence::Grace)
        ));
        cache.update(at(3100), None);
        assert!(cache.evidence("replacement", at(3200)).is_none());
        assert!(matches!(
            cache.evidence("menu", at(7999)),
            Some(Evidence::Grace)
        ));
        assert!(cache.evidence("menu", at(8000)).is_none());
        cache.update_ids(at(8100), sample());
        cache.update(at(8200), None);
        assert!(matches!(
            cache.evidence("menu", at(8300)),
            Some(Evidence::Grace)
        ));
        cache.update_ids(at(8400), Some(HashSet::new()));
        assert!(cache.evidence("menu", at(8400)).is_none());
    }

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
