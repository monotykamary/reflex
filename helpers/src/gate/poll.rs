// The remote end of the authenticated Core long-poll. It only collects hook
// data and user-authored context. The owning daemon decides every request.
use super::*;
use std::io::{Seek, SeekFrom};
fn yes(v: &Value) -> bool {
    v == true || matches!(v.as_str(), Some("1" | "true" | "yes" | "on"))
}
// Remote helpers only parse transcripts. Only the owning daemon can
// produce delegation evidence, so the shared field must stay None here.
mod delegation {
    pub(super) enum Evidence {}
}
#[allow(dead_code)]
#[path = "../../../daemon/native/src/gate/topic.rs"]
mod topic;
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
    let parent_session = s(req, "parentSession");
    let kind = s(req, "harness");
    let is_agy_subagent = kind == "agy"
        && (!parent_session.is_empty() || (!root.is_empty() && root != s(req, "session")));
    if is_agy_subagent {
        let valid_transcript = file.ends_with(".system_generated/logs/transcript.jsonl")
            || file.ends_with(".system_generated/logs/transcript_full.jsonl");
        ensure!(
            !root.is_empty()
                && root != s(req, "session")
                && (8..=128).contains(&root.len())
                && root
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                && valid_transcript,
            "unverified agy subagent root"
        );
        let brain = file.ancestors().nth(4).context("bad session")?;
        let parent = brain
            .join(root)
            .join(".system_generated/logs/transcript.jsonl")
            .canonicalize()
            .or_else(|_| {
                brain
                    .join(root)
                    .join(".system_generated/logs/transcript_full.jsonl")
                    .canonicalize()
            })?;
        ensure!(
            parent.starts_with(&h) && parent.is_file(),
            "not a local root transcript"
        );
        file = parent;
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
    let mut candidate = String::new();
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
            proposal = std::mem::take(&mut candidate);
        } else if let Some(txt) = transcript::assistant_text(kind, &v) {
            if !txt.trim().is_empty() {
                last = txt
                    .chars()
                    .rev()
                    .take(800)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
            }
            // Don't use the shortened display excerpt to interpret a go-ahead.
            candidate = if txt.len() <= 12_000 {
                txt
            } else {
                String::new()
            };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agy_subagent_resolves_root_from_transcript_full() -> Result<()> {
        let dir = env::temp_dir().join(format!("reflex-poll-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let brain = dir.join(".gemini/antigravity-cli/brain");
        let root_logs = brain.join("root-12345678/.system_generated/logs");
        let child_logs = brain.join("child-87654321/.system_generated/logs");
        fs::create_dir_all(&root_logs)?;
        fs::create_dir_all(&child_logs)?;
        fs::write(
            root_logs.join("transcript.jsonl"),
            format!(
                "{}\n",
                json!({"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>Push feature branch and open draft PR</USER_REQUEST>"})
            ),
        )?;
        let child_full = child_logs.join("transcript_full.jsonl");
        fs::write(
            &child_full,
            format!(
                "{}\n",
                json!({"type":"SYSTEM_MESSAGE","source":"SYSTEM","content":"subagent prompt"})
            ),
        )?;
        let prev = env::var_os("HOME");
        env::set_var("HOME", &dir);
        let ok = context(&json!({
            "harness": "agy",
            "session": "child-87654321",
            "rootSession": "root-12345678",
            "transcriptPath": child_full.to_string_lossy(),
        }));
        let bad = context(&json!({
            "harness": "agy",
            "session": "child-87654321",
            "parentSession": "root-12345678",
            "transcriptPath": child_full.to_string_lossy(),
        }));
        match prev {
            Some(v) => env::set_var("HOME", v),
            None => env::remove_var("HOME"),
        }
        let _ = fs::remove_dir_all(&dir);
        let ctx = ok?;
        assert_eq!(
            ctx["userMessages"],
            json!(["Push feature branch and open draft PR"])
        );
        assert!(bad.is_err(), "parentSession without rootSession must fail closed");
        Ok(())
    }
}
