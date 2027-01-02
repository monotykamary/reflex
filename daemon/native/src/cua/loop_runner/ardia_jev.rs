//! Warm `jev-fabric` subprocess bridge and Ardia browser CLI helpers.

use super::*;

pub(super) struct WarmJevInner {
    pub(super) _child: Child,
    pub(super) stdin: ChildStdin,
    pub(super) pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value>>>>>,
    pub(super) next_id: AtomicU64,
    pub(super) in_flight_speculative: Mutex<Option<u64>>,
    pub(super) has_cancel: bool,
}

pub(super) const VOICE_OWNER: &str = "reflex-voice";

pub(super) fn resolve_jev_bin() -> String {
    if let Ok(explicit) = env::var("REFLEX_JEV") {
        if !explicit.trim().is_empty() {
            return explicit;
        }
    }
    let home = env::var("HOME").unwrap_or_default();
    let candidates = [
        format!("{home}/.local/bin/jev-fabric"),
        format!("{home}/.cargo/bin/jev-fabric"),
        "/opt/homebrew/bin/jev-fabric".to_string(),
        "/usr/local/bin/jev-fabric".to_string(),
    ];
    for c in candidates {
        if !c.starts_with('/') {
            continue;
        }
        if Path::new(&c).is_file() {
            return c;
        }
    }
    "jev-fabric".into()
}

pub(super) fn resolve_ardia_bin() -> Option<String> {
    if let Ok(explicit) = env::var("REFLEX_ARDIA") {
        if !explicit.trim().is_empty() && Path::new(&explicit).is_file() {
            return Some(explicit);
        }
    }
    let home = env::var("HOME").unwrap_or_default();
    for c in [
        format!("{home}/.local/bin/ardia"),
        "/opt/homebrew/bin/ardia".to_string(),
        "/usr/local/bin/ardia".to_string(),
    ] {
        if c.starts_with('/') && Path::new(&c).is_file() {
            return Some(c);
        }
    }
    None
}

pub(super) struct ArdiaTab {
    pub(super) title: String,
    pub(super) url: String,
    pub(super) snapshot_text: String,
    pub(super) refs: serde_json::Map<String, Value>,
}

pub(super) async fn ardia_here(bin: &str) -> Option<ArdiaTab> {
    let out = timeout(
        Duration::from_secs(3),
        Command::new(bin)
            .args(["browse", "--session", "reflex-voice", "here", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let v: Value = serde_json::from_slice(&out.stdout).ok()?;
    if v["success"] != true {
        return None;
    }
    let data = &v["data"];
    let title = data["title"].as_str().unwrap_or("").to_string();
    let url = data["url"].as_str().unwrap_or("").to_string();
    let snapshot_text = data["snapshot"]["snapshot"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let refs = data["snapshot"]["refs"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    Some(ArdiaTab {
        title,
        url,
        snapshot_text,
        refs,
    })
}

pub(super) async fn ardia_here_read(bin: &str) -> Option<String> {
    let out = timeout(
        Duration::from_secs(3),
        Command::new(bin)
            .args(["browse", "--session", "reflex-voice", "here", "--read", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let v: Value = serde_json::from_slice(&out.stdout).ok()?;
    if v["success"] != true {
        return None;
    }
    let content = v["data"]["read"]["content"].as_str()?.trim();
    if content.is_empty() {
        None
    } else {
        Some(content.to_owned())
    }
}

pub(super) async fn ardia_open_background_tab(bin: &str, url: &str) -> bool {
    timeout(
        Duration::from_secs(6),
        Command::new(bin)
            .args(["browse", "--session", "reflex-voice", "open", url])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status(),
    )
    .await
    .ok()
    .and_then(|r| r.ok())
    .is_some_and(|s| s.success())
}

pub(super) async fn ardia_session_snap(bin: &str) -> Option<ArdiaTab> {
    let out = timeout(
        Duration::from_secs(3),
        Command::new(bin)
            .args(["browse", "--session", "reflex-voice", "snapshot", "-i", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return ardia_here(bin).await;
    }
    let v: Value = serde_json::from_slice(&out.stdout).ok()?;
    if v["success"] != true {
        return ardia_here(bin).await;
    }
    let data = &v["data"];
    let title = data["title"].as_str().unwrap_or("").to_string();
    let url = data["url"]
        .as_str()
        .or_else(|| data["origin"].as_str())
        .unwrap_or("")
        .to_string();
    let snapshot_text = data["snapshot"].as_str().unwrap_or("").to_string();
    let refs = data["refs"].as_object().cloned().unwrap_or_default();
    if refs.is_empty() && snapshot_text.is_empty() {
        return ardia_here(bin).await;
    }
    Some(ArdiaTab {
        title,
        url,
        snapshot_text,
        refs,
    })
}

pub(super) fn extract_goal_url(goal: &str) -> Option<String> {
    for tok in goal.split_whitespace() {
        let clean = tok.trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | '.' | ')' | '('));
        if clean.starts_with("http://") || clean.starts_with("https://") {
            return Some(clean.to_string());
        }
    }
    None
}

pub(super) async fn ardia_exec_batch(bin: &str, commands: &[Value]) -> Result<bool> {
    let mut cmd = Command::new(bin);
    cmd.args(["browse", "--session", "reflex-voice", "batch", "--bail"]);
    for c in commands {
        cmd.arg(c.to_string());
    }
    let out = timeout(
        Duration::from_secs(10),
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output(),
    )
    .await
    .context("ardia browse batch timed out")??;
    Ok(out.status.success())
}

impl WarmJevInner {
    pub(super) async fn spawn(token_budget: u64) -> Result<Self> {
        let bin = resolve_jev_bin();
        let mut cmd = Command::new(&bin);
        gate::apply_decision_key(&mut cmd).await;
        let mut child = cmd
            .args([
                "--",
                "serve",
                "--timeout-ms",
                "1800000",
                "--decision-concurrency",
                "4",
                "500",
                &token_budget.to_string(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .context("jev-fabric serve spawn failed")?;

        let stdin = child.stdin.take().context("missing jev-fabric stdin")?;
        let mut reader = BufReader::new(child.stdout.take().context("missing jev-fabric stdout")?).lines();
        let banner_line = timeout(Duration::from_secs(5), reader.next_line())
            .await
            .context("jev-fabric serve banner timeout")??
            .context("jev-fabric closed before banner")?;
        let banner: Value = serde_json::from_str(&banner_line)?;
        let has_cancel = banner["ready"]["features"]
            .as_array()
            .is_some_and(|fs| fs.iter().any(|f| f.as_str() == Some("decision-cancel")));

        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let pending_reader = Arc::clone(&pending);
        tokio::spawn(async move {
            while let Ok(Some(line)) = reader.next_line().await {
                let Ok(frame) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let Some(id) = frame["id"].as_u64() else {
                    continue;
                };
                if let Some(tx) = pending_reader.lock().await.remove(&id) {
                    if frame["ok"] == true {
                        let _ = tx.send(Ok(frame["result"].clone()));
                    } else {
                        let msg = frame["error"]["message"]
                            .as_str()
                            .unwrap_or("decision error")
                            .to_string();
                        let _ = tx.send(Err(anyhow::anyhow!(msg)));
                    }
                }
            }
            let mut map = pending_reader.lock().await;
            for (_, tx) in map.drain() {
                let _ = tx.send(Err(anyhow::anyhow!("jev-fabric session closed")));
            }
        });

        Ok(Self {
            _child: child,
            stdin,
            pending,
            next_id: AtomicU64::new(1),
            in_flight_speculative: Mutex::new(None),
            has_cancel,
        })
    }

    pub(super) async fn send_raw(&mut self, mut wire: Value) -> Result<(u64, oneshot::Receiver<Result<Value>>)> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        wire["id"] = json!(id);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);
        let line = format!("{wire}\n");
        if let Err(e) = self.stdin.write_all(line.as_bytes()).await {
            self.pending.lock().await.remove(&id);
            return Err(e.into());
        }
        let _ = self.stdin.flush().await;
        Ok((id, rx))
    }

    pub(super) async fn cancel_target(&mut self, target_id: u64) {
        if !self.has_cancel {
            return;
        }
        if let Ok((_, rx)) = self
            .send_raw(json!({"op":"cancel","targetId":target_id}))
            .await
        {
            let _ = timeout(Duration::from_millis(500), rx).await;
        }
    }
}

