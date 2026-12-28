use super::*;
const LAUNCH: &str = include_str!("launch.sh");
const RELAY: &str = r#"
set -eu
port=$(defaults read dev.reflex.app port 2>/dev/null || echo 47823)
case "$port" in ""|*[!0-9]*) exit 1;; esac
file="$HOME/Library/Application Support/Reflex/desktop-relay"
[ -s "$file" ]
curl -fsS -m 1 "http://127.0.0.1:$port/api/health" | grep -Eq '"desktopRelay"[[:space:]]*:[[:space:]]*true' || exit 1
printf '%s\n' "$port"
cat "$file"
"#;
async fn relay(cfg: &Config, m: &Value) -> Option<(u16, String)> {
    if m["local"] == true || m["os"] != "macos" {
        return None;
    }
    let output = machines::probe(cfg, m, RELAY, "").await.ok()?;
    let (port, token) = output.trim().split_once('\n')?;
    if !(16..=256).contains(&token.len())
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
    {
        return None;
    }
    Some((port.parse().ok()?, token.into()))
}
async fn diagnostics(
    stderr: tokio::process::ChildStderr,
    state: Arc<Mutex<Value>>,
    modes: viewer::ModeList,
) {
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(list) = viewer::modes(&line) {
            modes.send_replace(list);
            continue;
        }
        let mut d = state.lock().await;
        let s = line.to_ascii_lowercase();
        if line == "REFLEX_VIEWER:temporary" {
            d["temporaryViewer"] = json!(true);
        }
        if s.contains("accessibility") {
            d["accessibilityWarning"] = json!(true)
        }
        if let Some((_, tail)) = line.split_once("microphone: playing into \"") {
            d["micDevice"] = json!(tail.split('"').next().unwrap_or(""));
            d["micMissingLoopback"] = json!(false)
        }
        if s.contains("microphone off: no ") {
            d["micMissingLoopback"] = json!(true)
        }
        if s.contains("voxl_err:not_installed") {
            d["error"] = json!("voxl is not installed")
        } else if s.contains("voxl_err:viewer_display") {
            d["error"] = json!("Cannot connect the configured BetterDisplay virtual screen. Open BetterDisplay and check the screen and CLI settings.")
        } else if s.contains("screen recording")
            && (s.contains("missing") || s.contains("denied") || s.contains("permission"))
        {
            d["error"] = json!("Screen Recording permission is missing")
        } else if s.contains("permission denied") || s.contains("connection refused") {
            d["error"] = json!("SSH connection refused")
        }
    }
}
pub(super) async fn launch(
    cfg: &Config,
    m: &Value,
    readonly: bool,
    s: &Value,
    life: Arc<Lifecycle>,
) -> Result<(Child, Arc<Upstream>)> {
    let local = m["local"] == true;
    let relay = relay(cfg, m).await;
    let address = TcpListener::bind(("127.0.0.1", 0)).await?.local_addr()?;
    let port = address.port();
    let (remote, secret) = relay.clone().unwrap_or_else(|| {
        (
            if local {
                port
            } else {
                rand::random_range(39100..48900)
            },
            auth::random(),
        )
    });
    ensure!(
        life.begin(address, &secret),
        "Desktop requires a secret on loopback"
    );
    let mut args = vec![
        remote.to_string(),
        format!("{} — Reflex", text(m, "name")),
        if readonly { "1" } else { "0" }.to_string(),
    ];
    args.extend(settings::args(s, m["os"] == "macos", readonly));
    let mut cmd = if local {
        let bin = binary(&cfg.home, "voxl").context("voxl is not installed")?;
        let icon = cfg.web.join("favicon.png");
        if icon.is_file() {
            args.push(format!("--favicon={}", icon.display()))
        }
        let mut c = Command::new("/bin/sh");
        // Resolve the signed helper next to this daemon, never from PATH.
        if let Ok(exe) = std::env::current_exe() {
            c.env("REFLEX_VIEWER_HELPER", exe.with_file_name("reflex-viewer"));
        }
        c.args(["-c", LAUNCH, "reflex-voxl"])
            .args(args)
            .env("REFLEX_VOXL", bin)
            .env_remove("REFLEX_TOKEN");
        // Dropping stdin notifies the watchdog. Let the wrapper reap voxl and
        // unload its own PulseAudio module before exiting.
        c
    } else if relay.is_some() {
        ssh(cfg, m, Some((port, remote)), None)?
    } else {
        let script = format!(
            "sh -c {} reflex-voxl {}",
            quote(LAUNCH),
            args.iter().map(|s| quote(s)).collect::<Vec<_>>().join(" ")
        );
        ssh(cfg, m, Some((port, remote)), Some(&script))?
    };
    let mut proc = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let diag = Arc::new(Mutex::new(json!({})));
    let display_modes = tokio::sync::watch::channel(Vec::new()).0;
    tokio::spawn(diagnostics(
        proc.stderr.take().unwrap(),
        diag.clone(),
        display_modes.clone(),
    ));
    if relay.is_none() {
        proc.stdin
            .as_mut()
            .unwrap()
            .write_all(format!("{secret}\n").as_bytes())
            .await?
    }
    let health = format!(
        "http://127.0.0.1:{port}{}",
        if relay.is_some() {
            "/api/health"
        } else {
            "/healthz"
        }
    );
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        if proc.try_wait()?.is_some() || tokio::time::Instant::now() > deadline {
            let state = diag.lock().await;
            let msg = text(&state, "error");
            bail!(
                "{}",
                if !msg.is_empty() {
                    msg
                } else if local {
                    "Desktop did not start"
                } else {
                    "SSH desktop did not start"
                }
            )
        }
        if CLIENT
            .get(&health)
            .timeout(Duration::from_millis(700))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
        {
            if relay.is_some() {
                let response: Value = CLIENT
                    .post(format!("http://127.0.0.1:{port}/api/desktops/start"))
                    .bearer_auth(&secret)
                    .json(&json!({"machine":LOCAL,"readOnly":readonly, "viewerResize":settings::viewer_resize(s)}))
                    .timeout(Duration::from_secs(17))
                    .send()
                    .await?
                    .json()
                    .await?;
                ensure!(
                    response["ok"] == true,
                    "Remote desktop failed to start: {}",
                    text(&response, "error")
                );
            }
            break;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    if local && cfg!(target_os = "macos") {
        if let Some(pid) = proc.id() {
            let _ = Command::new("/usr/bin/caffeinate")
                .args(["-d", "-w", &pid.to_string()])
                .spawn();
        }
    }
    Ok((
        proc,
        Arc::new(Upstream {
            port,
            relay: relay.is_some(),
            readonly,
            viewer_resize: settings::viewer_resize(s),
            machine: m.clone(),
            life,
            diagnostics: diag,
            display_modes,
            audio: (relay.is_none() && !readonly && m["os"] == "macos" && s["audioEnabled"] == true)
                .then(|| audio::Audio::new(cfg, m)),
            mic: Mutex::default(),
            mic_owner: AtomicU64::default(),
            camera_owner: AtomicU64::default(),
        }),
    ))
}
