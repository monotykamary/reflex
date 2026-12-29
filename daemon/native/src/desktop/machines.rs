use super::*;
use regex::Regex;
static MACHINES: LazyLock<std::sync::RwLock<Vec<Value>>> =
    LazyLock::new(|| std::sync::RwLock::new(vec![local()]));
fn local() -> Value {
    let host = hostname::get()
        .unwrap_or_default()
        .to_string_lossy()
        .trim_end_matches(".local")
        .to_string();
    json!({"id":LOCAL,"local":true,"name":host,"host":host,"target":"","online":true,"os":std::env::consts::OS,"model":if cfg!(target_os="macos"){"This Mac"}else{"This Machine"}})
}
pub fn machines() -> Vec<Value> {
    MACHINES.read().unwrap().clone()
}
pub(super) fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && !matches!(s, "." | "..")
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}
pub(super) fn normalize(id: &str) -> &str {
    match id.trim() {
        "" | "." | "local" | "here" => LOCAL,
        s => s,
    }
}
fn gcp_target(raw: &str) -> Option<(String, String, String, bool)> {
    static GCP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^| )(?:/[\w./-]+/)?gcloud compute ssh ([a-z][a-z0-9-]{0,62}) --project=([A-Za-z0-9_.:-]+) --zone=([a-z0-9-]+)((?: --tunnel-through-iap)?) --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command$").unwrap()
    });
    let wrapped = raw.contains(" reflex-stream ");
    let c = GCP.captures(raw)?;
    if !wrapped && c.get(0)?.start() != 0 {
        return None;
    }
    Some((
        c[1].to_owned(),
        c[2].to_owned(),
        c[3].to_owned(),
        !c[4].is_empty(),
    ))
}
fn target(raw: &str) -> Option<String> {
    if let Some((inst, proj, zone, iap)) = gcp_target(raw) {
        let iap_flag = if iap { " --tunnel-through-iap" } else { "" };
        return Some(format!(
            "gcloud compute ssh {inst} --project={proj} --zone={zone}{iap_flag} --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command"
        ));
    }
    static BOX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^| )(?:/[\w./-]+/)?instabox ssh ([A-Za-z0-9_][A-Za-z0-9_.-]*)(?: --)?$")
            .unwrap()
    });
    static HOST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$").unwrap()
    });
    let wrapped = raw.contains(" reflex-stream ");
    if let Some(c) = BOX.captures(raw) {
        if wrapped || c.get(0)?.start() == 0 {
            return Some(format!("instabox ssh {} --", &c[1]));
        }
    }
    let h = if wrapped {
        raw.rsplit_once(" /usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=15 ")?
            .1
    } else {
        raw
    };
    HOST.is_match(h).then(|| h.to_owned())
}
pub(super) async fn discover(app: &Shared) -> Vec<Value> {
    let mut out = vec![local()];
    if let Ok(Ok(res)) = timeout(
        Duration::from_secs(3),
        terminal::rpc(&app.cfg.core, "machine.list", json!({})),
    )
    .await
    {
        for m in res["machines"].as_array().into_iter().flatten() {
            let id = text(m, "name");
            if !valid(id)
                || normalize(id) != id
                || id.starts_with("sc-")
                || out.iter().any(|x| x["id"] == id)
            {
                continue;
            }
            let h = text(m, "host");
            let raw = text(m, "target");
            let Some(t) = target(if raw.is_empty() { h } else { raw }) else {
                continue;
            };
            let gcp_vm = t.starts_with("gcloud ");
            let boxed = gcp_vm || t.starts_with("instabox ");
            if !boxed && (m["temporary"] == true || id.starts_with("lane-")) {
                continue;
            }
            let model = if gcp_vm {
                "Google Cloud"
            } else if boxed {
                "Instabox"
            } else {
                "Mac"
            };
            out.push(json!({"id":id,"name":id,"target":t,"host":if h.is_empty(){&t}else{h},"local":false,"online":m["state"]=="connected","os":if boxed{"linux"}else{"macos"},"model":model}))
        }
    }
    *MACHINES.write().unwrap() = out.clone();
    out
}
pub(super) fn binary(home: &str, tool: &str) -> Option<PathBuf> {
    let override_path = PathBuf::from(env(&format!("REFLEX_{}", tool.to_ascii_uppercase()), ""));
    if override_path.is_file() {
        return Some(override_path);
    }
    let path = env("PATH", "");
    std::env::split_paths(&path)
        .chain(
            [
                ".cargo/bin",
                ".local/bin",
                ".bun/bin",
                ".npm-global/bin",
                "/opt/homebrew/bin",
                "/usr/local/bin",
            ]
            .map(|d| PathBuf::from(home).join(d)),
        )
        .map(|d| d.join(tool))
        .find(|p| p.is_file())
}
pub(super) fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
pub(super) fn ssh(
    cfg: &Config,
    m: &Value,
    forward: Option<(u16, u16)>,
    script: Option<&str>,
) -> Result<Command> {
    let t = text(m, "target");
    ensure!(target(t).as_deref() == Some(t), "Invalid SSH target");
    if let Some((inst, proj, zone, iap)) = gcp_target(t) {
        let mut c = Command::new(binary(&cfg.home, "gcloud").context("gcloud CLI missing")?);
        c.args([
            "compute",
            "ssh",
            &inst,
            &format!("--project={proj}"),
            &format!("--zone={zone}"),
            "--quiet",
        ]);
        if iap {
            c.arg("--tunnel-through-iap");
        }
        c.args([
            "--ssh-flag=-T",
            "--ssh-flag=-oBatchMode=yes",
            "--ssh-flag=-oConnectTimeout=12",
            "--ssh-flag=-oControlMaster=no",
            "--ssh-flag=-oControlPath=none",
        ]);
        if let Some((local, remote)) = forward {
            c.args([
                "--ssh-flag=-oExitOnForwardFailure=yes",
                "--ssh-flag=-oServerAliveInterval=15",
                "--ssh-flag=-oServerAliveCountMax=3",
                &format!("--ssh-flag=-L127.0.0.1:{local}:127.0.0.1:{remote}"),
            ]);
        }
        if let Some(s) = script {
            c.args(["--command", s]);
        } else {
            c.arg("--ssh-flag=-N");
        }
        c.kill_on_drop(true)
            .env_remove("REFLEX_TOKEN")
            .stderr(Stdio::null());
        return Ok(c);
    }
    let bx = t
        .strip_prefix("instabox ssh ")
        .and_then(|s| s.strip_suffix(" --"));
    let mut c = if let Some(id) = bx {
        let mut c = Command::new(binary(&cfg.home, "instabox").context("Instabox CLI missing")?);
        c.args(["ssh", id, "--no-paste", "--"]);
        c
    } else {
        Command::new("/usr/bin/ssh")
    };
    c.args([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=12",
        "-o",
        "ControlMaster=no",
        "-o",
        "ControlPath=none",
    ]);
    if let Some((local, remote)) = forward {
        c.args([
            "-o",
            "ExitOnForwardFailure=yes",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            "-L",
            &format!("127.0.0.1:{local}:127.0.0.1:{remote}"),
        ]);
    }
    if script.is_none() {
        c.arg("-N");
    }
    if bx.is_none() {
        c.arg("--").arg(t);
    }
    if let Some(s) = script {
        c.arg(s);
    }
    c.kill_on_drop(true)
        .env_remove("REFLEX_TOKEN")
        .stderr(Stdio::null());
    Ok(c)
}
pub(super) async fn probe(cfg: &Config, m: &Value, script: &str, input: &str) -> Result<String> {
    let mut proc = ssh(cfg, m, None, Some(&format!("sh -c {}", quote(script))))?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    proc.stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .await?;
    let res = timeout(Duration::from_secs(6), proc.wait_with_output()).await??;
    ensure!(
        res.status.success() && res.stdout.len() < 65536,
        "Remote probe failed"
    );
    Ok(String::from_utf8(res.stdout)?)
}
pub(super) async fn direct(cfg: &Config, m: &Value) -> Option<(String, String)> {
    if m["os"] != "macos" || m["local"] == true || m["online"] != true {
        return None;
    }
    let grant = auth::random();
    let out = probe(
        cfg,
        m,
        include_str!("direct.sh"),
        &format!("{grant}\n{}\n", now() + 60000),
    )
    .await
    .ok()?;
    let port = out
        .lines()
        .find_map(|s| s.strip_prefix("PORT="))?
        .parse::<u16>()
        .ok()?;
    let ver = out
        .lines()
        .find_map(|s| s.strip_prefix("VER="))?
        .split('.')
        .take(3)
        .map(|s| s.parse::<u32>().ok())
        .collect::<Option<Vec<_>>>()?;
    if ver.as_slice() < &[0, 1, 143][..] {
        return None;
    }
    let v: Value = serde_json::from_str(
        out.split_once("SERVE_BEGIN\n")?
            .1
            .split_once("\nSERVE_END")?
            .0,
    )
    .ok()?;
    for (hp, entry) in v["Web"].as_object()? {
        let Some((host, p)) = hp.rsplit_once(':') else {
            continue;
        };
        if host.is_empty()
            || !host
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
            || p.parse::<u16>().unwrap_or(0) == 0
        {
            continue;
        }
        for h in entry["Handlers"].as_object()?.values() {
            if ["127.0.0.1", "localhost", "[::1]"]
                .iter()
                .any(|a| text(h, "Proxy").trim_end_matches('/') == format!("http://{a}:{port}"))
            {
                return Some((
                    format!("https://{}", if p == "443" { host } else { hp }),
                    grant,
                ));
            }
        }
    }
    None
}
#[test]
fn safe_targets() {
    assert_eq!(
        target("/opt/homebrew/bin/gcloud compute ssh gcp-demo --project=my-proj --zone=us-central1-a --tunnel-through-iap --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command").as_deref(),
        Some("gcloud compute ssh gcp-demo --project=my-proj --zone=us-central1-a --tunnel-through-iap --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command")
    );
    assert_eq!(
        target("/opt/bin/instabox ssh workbench --").as_deref(),
        Some("instabox ssh workbench --")
    );
    assert_eq!(target("user@desk").as_deref(), Some("user@desk"));
    for t in [
        "-J",
        "x;id",
        "user@-o",
        "gcloud compute ssh -V --project=a --zone=b --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command",
        "instabox ssh -V --",
        "../a",
        "abc ssh foobar",
    ] {
        assert!(target(t).is_none())
    }
}

// A desktop card is polled frequently. Never start capture or fetch the
// relay credential merely to report installation and availability.
#[derive(Default, Clone)]
pub(super) struct Setup {
    pub checked: u64,
    pub installed: Option<bool>,
    pub version: String,
    pub relay: Option<bool>,
    pub direct: String,
    pub name: String,
}
const CHECK: &str = r#"
PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if command -v voxl >/dev/null; then echo installed; else echo missing; fi
port=$(defaults read dev.reflex.app port 2>/dev/null || echo 47823)
case "$port" in ""|*[!0-9]*) exit 0;; esac
if [ -s "$HOME/Library/Application Support/Reflex/desktop-relay" ] &&
    curl -fsS -m 1 "http://127.0.0.1:$port/api/health" 2>/dev/null | grep -Eq '"desktopRelay"[[:space:]]*:[[:space:]]*true'; then
    echo relay
fi
"#;
pub(super) async fn setup(app: &Shared, m: &Value) -> Setup {
    let key = text(m, "target").to_string();
    let mut cache = app.desktop.checks.lock().await;
    let info = cache.entry(key.clone()).or_default();
    let local = m["local"] == true;
    if m["online"] != true || now().saturating_sub(info.checked) < if local { 15000 } else { 30000 }
    {
        return info.clone();
    }
    info.checked = now();
    if local {
        let bin = binary(&app.cfg.home, "voxl");
        info.installed = Some(bin.is_some());
        info.version.clear();
        if let Some(bin) = bin {
            if let Ok(Ok(out)) = timeout(
                Duration::from_millis(2500),
                Command::new(bin)
                    .arg("--version")
                    .env_remove("REFLEX_TOKEN")
                    .kill_on_drop(true)
                    .output(),
            )
            .await
            {
                let output = format!(
                    "{} {}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                if let Some(v) = Regex::new(r"\d+\.\d+\.\d+").unwrap().find(&output) {
                    info.version = v.as_str().to_string()
                }
            }
        }
        if cfg!(target_os = "macos") && info.name.is_empty() {
            if let Ok(Ok(out)) = timeout(
                Duration::from_millis(1500),
                Command::new("/usr/sbin/scutil")
                    .args(["--get", "ComputerName"])
                    .kill_on_drop(true)
                    .output(),
            )
            .await
            {
                if out.status.success() {
                    info.name = String::from_utf8_lossy(&out.stdout).trim().into()
                }
            }
        }
    } else if m["os"] == "macos" {
        let machine = m.clone();
        let app = app.clone();
        tokio::spawn(async move {
            let out = probe(&app.cfg, &machine, CHECK, "")
                .await
                .unwrap_or_default();
            let mut cache = app.desktop.checks.lock().await;
            let info = cache.entry(key).or_default();
            info.installed = out.lines().find_map(|line| match line {
                "installed" => Some(true),
                "missing" => Some(false),
                _ => None,
            });
            info.relay = info
                .installed
                .map(|_| out.lines().any(|line| line == "relay"));
        });
    }
    info.clone()
}
