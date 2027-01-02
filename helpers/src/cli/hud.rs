//! `reflex hud` — let agents show crisp text overlays, live status lines,
//! or interactive confirmation cards directly on the user's floating HUD.
use super::*;
use std::time::{Duration, Instant};

fn daemon_port() -> u16 {
    if let Ok(raw) = env::var("REFLEX_PORT") {
        if let Ok(p) = raw.trim().parse::<u16>() {
            return p;
        }
    }
    if let Ok(out) = Command::new("/usr/bin/defaults")
        .args(["read", "dev.reflex.app", "port"])
        .output()
    {
        if out.status.success() {
            if let Ok(p) = String::from_utf8_lossy(&out.stdout).trim().parse::<u16>() {
                return p;
            }
        }
    }
    47823
}

fn daemon_token() -> Result<String> {
    if let Ok(t) = env::var("REFLEX_TOKEN") {
        let trimmed = t.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_owned());
        }
    }
    let path = data_dir().join("token");
    let raw = fs::read_to_string(&path)
        .with_context(|| format!("cannot read Reflex token at {}", path.display()))?;
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "empty Reflex daemon token");
    Ok(trimmed.to_owned())
}

fn post_api(endpoint: &str, body: &Value) -> Result<Value> {
    let port = daemon_port();
    let token = daemon_token()?;
    let url = format!("http://127.0.0.1:{port}{endpoint}");
    let out = Command::new("/usr/bin/curl")
        .args([
            "-sS",
            "--max-time",
            "10",
            "-X",
            "POST",
            "-H",
            &format!("Authorization: Bearer {token}"),
            "-H",
            "Content-Type: application/json",
            "-d",
            &body.to_string(),
            &url,
        ])
        .output()
        .context("failed to call local reflexd")?;
    ensure!(
        out.status.success(),
        "reflexd request failed: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    let val: Value = serde_json::from_slice(&out.stdout)
        .with_context(|| format!("invalid JSON from reflexd: {}", String::from_utf8_lossy(&out.stdout)))?;
    ensure!(
        val["ok"] != false,
        "{}",
        val["error"].as_str().unwrap_or("hud request failed")
    );
    Ok(val)
}

fn current_pane() -> String {
    for k in ["REFLEX_PANE", "HC_TERMINAL", "HERDR_PANE"] {
        if let Ok(v) = env::var(k) {
            let t = v.trim();
            if !t.is_empty() {
                return t.to_owned();
            }
        }
    }
    String::new()
}

pub(super) fn run(args: &[String]) -> Result<()> {
    let sub = args.first().map(String::as_str).unwrap_or("");
    if matches!(sub, "" | "-h" | "--help" | "help") {
        println!(
            "Usage:\n  reflex hud say TEXT [--title TITLE] [--kind reply|info|success|error] [--ttl SECONDS] [--id ID]\n  reflex hud ask QUESTION [--title TITLE] [--options \"Allow,Cancel\"] [--timeout S]\n  reflex hud status TEXT\n  reflex hud close [--id ID]\n  reflex hud clear"
        );
        return Ok(());
    }

    let pane = current_pane();
    match sub {
        "clear" => {
            let res = post_api("/api/voice/hud", &json!({"op": "clear", "pane": pane}))?;
            println!("{res}");
            Ok(())
        }
        "close" => {
            let mut id = String::new();
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--id" if i + 1 < args.len() => {
                        id = args[i + 1].clone();
                        i += 2;
                    }
                    other if id.is_empty() && !other.starts_with('-') => {
                        id = other.to_owned();
                        i += 1;
                    }
                    _ => i += 1,
                }
            }
            let res = post_api("/api/voice/hud", &json!({"op": "close", "id": id, "pane": pane}))?;
            println!("{res}");
            Ok(())
        }
        "status" => {
            let text = args.get(1..).unwrap_or_default().join(" ");
            let res = post_api(
                "/api/voice/hud",
                &json!({"op": "status", "text": text, "pane": pane}),
            )?;
            println!("{res}");
            Ok(())
        }
        "say" => {
            let mut title = String::new();
            let mut kind = "reply".to_owned();
            let mut id = String::new();
            let mut ttl: u64 = 0;
            let mut parts: Vec<String> = Vec::new();
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--title" if i + 1 < args.len() => {
                        title = args[i + 1].clone();
                        i += 2;
                    }
                    "--kind" if i + 1 < args.len() => {
                        kind = args[i + 1].clone();
                        i += 2;
                    }
                    "--id" if i + 1 < args.len() => {
                        id = args[i + 1].clone();
                        i += 2;
                    }
                    "--ttl" if i + 1 < args.len() => {
                        ttl = args[i + 1].parse().unwrap_or(0);
                        i += 2;
                    }
                    other => {
                        parts.push(other.to_owned());
                        i += 1;
                    }
                }
            }
            let text = parts.join(" ");
            ensure!(!text.trim().is_empty(), "reflex hud say requires TEXT");
            let res = post_api(
                "/api/voice/hud",
                &json!({
                    "op": "say",
                    "id": id,
                    "title": title,
                    "text": text,
                    "kind": kind,
                    "ttl": ttl,
                    "pane": pane
                }),
            )?;
            println!("{res}");
            Ok(())
        }
        "ask" => {
            let mut title = String::new();
            let mut options_raw = "Allow,Cancel".to_owned();
            let mut timeout_secs: u64 = 120;
            let mut parts: Vec<String> = Vec::new();
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--title" if i + 1 < args.len() => {
                        title = args[i + 1].clone();
                        i += 2;
                    }
                    "--options" if i + 1 < args.len() => {
                        options_raw = args[i + 1].clone();
                        i += 2;
                    }
                    "--timeout" if i + 1 < args.len() => {
                        timeout_secs = args[i + 1].parse().unwrap_or(120).clamp(5, 600);
                        i += 2;
                    }
                    other => {
                        parts.push(other.to_owned());
                        i += 1;
                    }
                }
            }
            let text = parts.join(" ");
            ensure!(!text.trim().is_empty(), "reflex hud ask requires QUESTION");
            let options: Vec<String> = options_raw
                .split(',')
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect();
            let created = post_api(
                "/api/voice/hud",
                &json!({
                    "op": "ask",
                    "title": title,
                    "text": text,
                    "options": options,
                    "pane": pane
                }),
            )?;
            let id = created["id"]
                .as_str()
                .context("missing prompt id from reflexd")?
                .to_owned();
            let deadline = Instant::now() + Duration::from_secs(timeout_secs);
            while Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(250));
                let poll = post_api("/api/voice/hud/answer", &json!({"id": id}))?;
                if poll["answered"] == true {
                    println!("{}", poll["choice"].as_str().unwrap_or(""));
                    return Ok(());
                }
                if poll["pending"] != true {
                    bail!("HUD prompt was dismissed");
                }
            }
            let _ = post_api("/api/voice/hud", &json!({"op": "close", "id": id, "pane": pane}));
            bail!("timed out waiting for HUD response");
        }
        other => bail!("unknown hud subcommand {other} (expected say, ask, status, close, or clear)"),
    }
}
