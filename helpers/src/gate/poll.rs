// The remote end of the authenticated Core long-poll. It only collects hook
// data and user-authored context. The owning daemon decides every request.
use super::*;
use std::io::{Seek, SeekFrom};
fn yes(v: &Value) -> bool {
    v == true || matches!(v.as_str(), Some("1" | "true" | "yes" | "on"))
}
#[path = "../../../daemon/native/src/gate/transcript.rs"]
mod transcript;

fn context(req: &Value) -> Result<Value> {
    let h = home()?.canonicalize()?;
    if req["harness"] == "amp" {
        let path = transcript::amp_path(&h, req).context("invalid Amp thread")?;
        ensure!(
            path.canonicalize()? == path && path.is_file(),
            "invalid thread path"
        );
        let mut bytes = Vec::new();
        fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?
            .take(16 * 1024 * 1024)
            .read_to_end(&mut bytes)?;
        let turns = transcript::turns("amp", s(req, "session"), &bytes, false);
        return Ok(
            json!({"userMessages":turns.messages,"lastExplicitUserMessage":turns.messages.last()}),
        );
    }
    let mut file = PathBuf::from(s(req, "transcriptPath")).canonicalize()?;
    ensure!(
        file.starts_with(&h) && file.is_file(),
        "not a local transcript"
    );
    let root = s(req, "rootSession");
    let kind = s(req, "harness");
    if kind == "agy"
        && root != s(req, "session")
        && (8..=128).contains(&root.len())
        && root
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        && file.ends_with(".system_generated/logs/transcript.jsonl")
    {
        let p = file
            .ancestors()
            .nth(4)
            .context("bad session")?
            .join(root)
            .join(".system_generated/logs/transcript.jsonl");
        if let Ok(parent) = p.canonicalize() {
            if parent.starts_with(&h) && parent.is_file() {
                file = parent
            }
        }
    }
    let mut fd = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(file)?;
    let n = fd.metadata()?.len();
    let mut bytes = Vec::new();
    if n > 524288 {
        (&mut fd).take(262144).read_to_end(&mut bytes)?;
        bytes.push(b'\n');
        fd.seek(SeekFrom::Start(n - 524288))?;
    }
    fd.take(524288).read_to_end(&mut bytes)?;
    let mut users = Vec::new();
    let mut proposal = String::new();
    let mut last = String::new();
    for line in bytes.split(|b| *b == 10) {
        let Ok(v) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        if let Some(t) = transcript::user_text(kind, &v) {
            let text = t
                .chars()
                .take(if users.is_empty() { 2400 } else { 1200 })
                .collect::<String>();
            if users.last() != Some(&text) {
                users.push(text);
                if users.len() > 10 {
                    users.remove(1);
                }
            }
            proposal = last.clone();
        } else {
            let model = match (kind, s(&v, "type")) {
                ("agy", "PLANNER_RESPONSE") if v["source"] == "MODEL" => &v["content"],
                ("codex", "event_msg") if v["payload"]["type"] == "agent_message" => {
                    &v["payload"]["message"]
                }
                ("claude", "assistant") | ("pi" | "pi-fabric", "message")
                    if v["message"]["role"] == "assistant" =>
                {
                    &v["message"]["content"]
                }
                _ => continue,
            };
            let txt = if let Some(parts) = model.as_array() {
                parts
                    .iter()
                    .filter(|v| v["type"] == "text")
                    .map(|v| s(v, "text"))
                    .collect::<Vec<_>>()
                    .join("\n")
            } else {
                model.as_str().unwrap_or_default().to_owned()
            };
            if !txt.trim().is_empty() {
                last = txt
                    .chars()
                    .rev()
                    .take(800)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect()
            }
        }
    }
    Ok(
        json!({"userMessages":users,"proposalBeforeLastUser":proposal,"lastAssistantText":last,"lastExplicitUserMessage":users.last()}),
    )
}
fn heartbeat(p: &Path, mode: &str, away: bool, generation: u64) -> Result<bool> {
    let prev = read(p, 4096).unwrap_or_default();
    let mut body = if prev["gen"].as_u64().unwrap_or_default() > generation {
        prev
    } else {
        json!({"v":1,"gen":generation,"mode":mode,"away":away})
    };
    body["ts"] = json!(now() as f64 / 1000.);
    atomic(p, body.to_string().as_bytes())?;
    Ok(body["mode"] != "off")
}
fn requests(dir: &Path) -> Result<Vec<Value>> {
    let mut out = vec![];
    let mut size = 0;
    for entry in fs::read_dir(dir)?.flatten() {
        if out.len() >= 16 {
            break;
        }
        let p = entry.path();
        if !p.extension().is_some_and(|e| e == "json") {
            continue;
        }
        let id = p.file_stem().and_then(|v| v.to_str()).unwrap_or("");
        if !(8..=96).contains(&id.len())
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            continue;
        }
        let request = read(&p, 131072);
        if let Ok(req) = request {
            if req.is_object() {
                let mut item =
                    json!({"id":id,"req":req,"context":context(&req).unwrap_or_default()});
                if item.to_string().len() > 262144 {
                    item["context"] = json!({})
                }
                size += item.to_string().len();
                if size > 262144 {
                    break;
                }
                if fs::remove_file(&p).is_ok() {
                    out.push(item)
                }
                continue;
            }
        }
        let _ = fs::remove_file(p);
    }
    Ok(out)
}
pub(super) fn run(args: &[String]) -> Result<()> {
    let mode = args.first().context("missing bridge mode")?;
    ensure!(
        matches!(mode.as_str(), "intent" | "harmless" | "off"),
        "bad bridge mode"
    );
    let away = args.get(1).is_some_and(|v| v == "1");
    let duration = Duration::from_secs(
        args.get(2)
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(25)
            .clamp(1, 55),
    );
    let generation = args.get(3).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    let dir = bridge()?;
    let beat = dir.join("bridge.json");
    let socket = socket()?;
    let req = dir.join("req");
    for d in [&dir, &req, &dir.join("res")] {
        mkdir(d)?;
        ensure!(!d.is_symlink(), "bridge directories cannot be symlinks");
        for e in fs::read_dir(d)?.flatten() {
            let file = e.path();
            let Some(name) = file.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if (d == &dir && !name.starts_with("retry.")) || (d != &dir && !name.ends_with(".json"))
            {
                continue;
            }
            if file
                .symlink_metadata()?
                .modified()?
                .elapsed()
                .unwrap_or_default()
                .as_secs()
                > if d == &dir { 30 } else { 60 }
            {
                let _ = fs::remove_file(file);
            }
        }
    }
    let started = Instant::now();
    let mut last = None;
    loop {
        if socket.exists() && UnixStream::connect(&socket).is_ok() {
            let _ = fs::remove_file(&beat);
            println!("{}", json!({"localGate":true}));
            return Ok(());
        }
        let done = started.elapsed() >= duration;
        if done || last.is_none_or(|at: Instant| at.elapsed() >= Duration::from_secs(4)) {
            if !heartbeat(&beat, mode, away, generation)? || done {
                println!("{}", json!({"items":[]}));
                return Ok(());
            }
            last = Some(Instant::now())
        }
        let batch = requests(&req)?;
        if !batch.is_empty() {
            println!("{}", json!({"items":batch}));
            return Ok(());
        }
        sleep(Duration::from_millis(20));
    }
}
