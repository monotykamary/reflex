// Transcript reads are bound to one session. Never infer the author from
// the working directory, even when it contains a single recent transcript.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::{Read, Seek, SeekFrom};

#[derive(Debug)]
struct Answer {
    at: u64,
    body: String,
}

fn iso(raw: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(raw)
        .ok()?
        .timestamp_millis()
        .try_into()
        .ok()
}
fn profile(a: &Value) -> Option<&str> {
    let raw = s(a, "profile");
    let name = raw
        .strip_suffix(']')
        .and_then(|v| v.split_once('['))
        .map_or(raw, |(_, p)| p.trim());
    (!name.starts_with('.')
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
    .then_some(name)
}
pub(crate) fn locate(dir: &Path, suffix: &str, depth: u8) -> Option<PathBuf> {
    let mut dirs = vec![];
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let Ok(t) = e.file_type() else { continue };
        if t.is_file() && e.file_name().to_string_lossy().ends_with(suffix) {
            return Some(e.path());
        }
        if t.is_dir() && depth > 0 {
            dirs.push(e.path())
        }
    }
    dirs.sort_unstable();
    dirs.iter().rev().find_map(|d| locate(d, suffix, depth - 1))
}
fn path(home: &Path, a: &Value) -> Option<PathBuf> {
    let kind = s(a, "kind");
    let sid = s(a, "session");
    let name = profile(a)?;
    if sid.is_empty() {
        return None;
    }
    let (own, sub) = match kind {
        "agy" | "codex" => {
            if sid.len() != 36 || uuid::Uuid::parse_str(sid).is_err() {
                return None;
            }
            if kind == "agy" {
                (
                    ".gemini/antigravity-cli",
                    "home/.gemini/antigravity-cli".to_owned(),
                )
            } else {
                (".codex/sessions", "codex/sessions".to_owned())
            }
        }
        "pi" | "pi-fabric" => {
            if sid.starts_with('/') && sid.ends_with(".jsonl") {
                let path = std::fs::canonicalize(sid).ok()?;
                return path.starts_with(home).then_some(path);
            }
            if !sid.bytes().all(|x| x.is_ascii_alphanumeric() || x == b'-') {
                return None;
            }
            (".pi/agent/sessions", format!("{kind}/sessions"))
        }
        _ => return None,
    };
    let base = home.join(".reflex/profiles").join(kind);
    let mut roots = vec![];
    if name.is_empty() {
        roots.push(home.join(own));
        if let Ok(entries) = std::fs::read_dir(&base) {
            for e in entries.flatten().filter(|e| {
                e.file_type().is_ok_and(|t| t.is_dir())
                    && !e.file_name().to_string_lossy().starts_with('.')
            }) {
                roots.push(e.path().join(&sub));
            }
        }
    } else {
        roots.push(base.join(name).join(sub))
    }
    for root in roots {
        let file = match kind {
            "agy" => Some(
                root.join("brain")
                    .join(sid)
                    .join(".system_generated/logs/transcript.jsonl"),
            ),
            "codex" => locate(&root, &format!("{sid}.jsonl"), 4),
            _ => {
                let folder = s(a, "cwd")
                    .trim_start_matches('/')
                    .replace(['/', ':', '\\'], "-");
                locate(
                    &root.join(format!("--{folder}--")),
                    &format!("_{sid}.jsonl"),
                    0,
                )
            }
        };
        if let Some(p) = file.filter(|p| p.is_file()) {
            return Some(p);
        }
    }
    None
}
fn text(parts: &Value) -> String {
    if let Some(body) = parts.as_str() {
        return body.trim().to_owned();
    }
    parts
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| matches!(s(v, "type"), "text" | "output_text"))
        .map(|v| s(v, "text"))
        .collect::<Vec<_>>()
        .join("\n")
}
fn answers(kind: &str, tail: &str, history: bool) -> Vec<Answer> {
    let mut out = vec![];
    for line in tail.lines().rev().filter(|l| !l.trim().is_empty()) {
        let Ok(row) = serde_json::from_str::<Value>(line) else {
            if history {
                continue;
            } else {
                break;
            }
        };
        let stamp = if kind == "agy" {
            "created_at"
        } else {
            "timestamp"
        };
        let body = match kind {
            "codex" => {
                let p = &row["payload"];
                match (s(&row, "type"), s(p, "type")) {
                    ("event_msg", "task_complete") => s(p, "last_agent_message").to_owned(),
                    _ if history => continue,
                    ("event_msg", "task_started" | "user_message" | "turn_aborted") => break,
                    ("event_msg", "agent_message") if p["phase"] == "final_answer" => {
                        s(p, "message").to_owned()
                    }
                    ("response_item", "message")
                        if p["phase"] == "final_answer" && p["role"] == "assistant" =>
                    {
                        text(&p["content"])
                    }
                    ("event_msg", "agent_message") | ("response_item", _) => break,
                    _ => continue,
                }
            }
            "agy" => {
                if row["type"] == "SYSTEM_MESSAGE" && row["source"] == "SYSTEM" {
                    continue;
                }
                if row["status"] != "DONE"
                    || row["source"] != "MODEL"
                    || row["type"] != "PLANNER_RESPONSE"
                    || !list(&row, "tool_calls").is_empty()
                    || list(&row, "truncated_fields")
                        .iter()
                        .any(|x| x == "content")
                {
                    if history {
                        continue;
                    } else {
                        break;
                    }
                }
                s(&row, "content").to_owned()
            }
            "pi" | "pi-fabric" => {
                if row["type"] == "custom" {
                    continue;
                }
                let msg = &row["message"];
                if row["type"] != "message"
                    || msg["role"] != "assistant"
                    || msg["stopReason"] != "stop"
                    || list(msg, "content")
                        .iter()
                        .any(|p| matches!(s(p, "type"), "toolCall" | "tool_use"))
                {
                    break;
                }
                text(&msg["content"])
            }
            _ => break,
        };
        if let Some(at) = iso(s(&row, stamp)).filter(|_| !body.is_empty()) {
            out.push(Answer { at, body })
        }
        if !history {
            break;
        }
    }
    out
}
async fn read(a: &Value, history: bool) -> Vec<Answer> {
    let a = a.clone();
    tokio::task::spawn_blocking(move || -> Option<Vec<Answer>> {
        let home = std::env::var_os("HOME")?;
        let mut file = std::fs::File::open(path(Path::new(&home), &a)?).ok()?;
        let size = file.metadata().ok()?.len();
        let max = if history { 4 << 20 } else { 1 << 20 };
        file.seek(SeekFrom::Start(size.saturating_sub(max))).ok()?;
        let mut bytes = vec![];
        file.take(max).read_to_end(&mut bytes).ok()?;
        Some(answers(
            s(&a, "kind"),
            &String::from_utf8_lossy(&bytes),
            history,
        ))
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}
async fn amp(core: &str, a: &Value) -> Option<String> {
    let id = s(a, "session");
    let name = profile(a)?;
    let pane = s(a, "pane");
    let host = machine(pane);
    if !id
        .strip_prefix("T-")
        .is_some_and(|x| !x.is_empty() && x.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
    {
        return None;
    }
    let mut relative = format!(".local/share/amp/reflex/{id}.json");
    if !name.is_empty() {
        relative = format!(".reflex/profiles/amp/{name}/home/{relative}")
    }
    let bytes = if host.is_empty() {
        let file = fs::File::open(Path::new(&std::env::var_os("HOME")?).join(relative))
            .await
            .ok()?;
        let mut bytes = vec![];
        file.take(131073).read_to_end(&mut bytes).await.ok()?;
        bytes
    } else {
        let r = rpc(
            core,
            "machine.exec",
            json!({"on":host,"line":format!("head -c 131073 \"$HOME/{relative}\""),"timeout":3}),
        )
        .await
        .ok()?;
        if r["code"] != 0 {
            return None;
        }
        STANDARD.decode(s(&r, "stdout")).ok()?
    };
    if bytes.len() > 131072 {
        return None;
    }
    let row: Value = serde_json::from_slice(&bytes).ok()?;
    (row["id"] == id
        && row["pane"] == pane.rsplit('/').next()?
        && now().abs_diff(number(&row, "at")) <= 120000
        && !s(&row, "body").is_empty())
    .then(|| s(&row, "body").to_owned())
}
pub(super) fn pending(p: &Value) -> bool {
    p["source"] == "passive"
        && s(p, "machine").is_empty()
        && match s(p, "authorKind") {
            "agy" => p["agyMarkdown"] != true && s(p, "body").contains('│'),
            "codex" => {
                p["codexMarkdown"] != true
                    && (p["codexFallbackAt"].is_u64()
                        || s(p, "body").contains("› Ask Codex to do anything"))
            }
            _ => false,
        }
}
pub(super) fn overlap(a: &str, b: &str) -> f64 {
    fn tokens(s: &str) -> HashSet<String> {
        s.split(|c: char| !c.is_alphanumeric())
            .filter(|t| t.chars().count() > 1)
            .map(|t| t.to_lowercase())
            .collect()
    }
    let (a, b) = (tokens(a), tokens(b));
    if a.len().min(b.len()) < 4 {
        return 0.;
    }
    a.intersection(&b).count() as f64 / a.len().min(b.len()) as f64
}
impl Feed {
    pub(super) async fn markdown(&self, a: &Value) -> Option<String> {
        match s(a, "kind") {
            "amp" => amp(&self.core, a).await,
            "codex" | "agy" | "pi" | "pi-fabric" if machine(s(a, "pane")).is_empty() => {
                read(a, false)
                    .await
                    .into_iter()
                    .find(|v| now().abs_diff(v.at) <= 120000)
                    .map(|v| v.body)
            }
            _ => None,
        }
    }
    pub(super) async fn repair(&self, a: Value, ids: Vec<String>) -> Result<()> {
        let answers = read(&a, true).await;
        let mut st = self.state.lock().await;
        let mut changed = false;
        for id in ids {
            let Some(i) = st.find(&id) else { continue };
            let p = &mut st.data["posts"][i];
            if !pending(p)
                || (!s(p, "authorSession").is_empty() && p["authorSession"] != a["session"])
                || p["authorPane"] != a["pane"]
                || s(p, "authorProfile") != s(&a, "profile")
            {
                continue;
            }
            let at = p["codexFallbackAt"]
                .as_u64()
                .unwrap_or_else(|| number(p, "at"));
            let mut matches = answers.iter().filter(|r| {
                r.at >= at.saturating_sub(30000)
                    && r.at <= at.saturating_add(5000)
                    && overlap(s(p, "body"), &r.body) >= 0.8
            });
            let Some(answer) = matches.next() else {
                continue;
            };
            if matches.next().is_some() {
                continue;
            }
            p["authorSession"] = a["session"].clone();
            p["body"] = json!(answer.body.chars().take(16000).collect::<String>());
            p["title"] = json!(answer
                .body
                .lines()
                .next()
                .unwrap_or("")
                .trim_start_matches('#')
                .trim()
                .chars()
                .take(220)
                .collect::<String>());
            p[if a["kind"] == "agy" {
                "agyMarkdown"
            } else {
                "codexMarkdown"
            }] = json!(true);
            p["updatedAt"] = json!(number(p, "updatedAt").saturating_add(1).max(now()));
            changed = true;
        }
        if changed {
            self.save(&mut st).await?
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_incomplete_or_tool_output() {
        let completed = json!({"timestamp":"2026-01-02T03:04:05Z","type":"event_msg","payload":{"type":"task_complete","last_agent_message":"**Done**"}});
        let aborted = json!({"type":"event_msg","payload":{"type":"turn_aborted"}});
        let lines = format!("{completed}\n{aborted}");
        assert!(answers("codex", &lines, false).is_empty());
        assert_eq!(answers("codex", &lines, true)[0].body, "**Done**");
        let mut pi = json!({"timestamp":"2026-01-02T03:04:05Z","type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"Yes"}]}});
        assert_eq!(answers("pi", &pi.to_string(), false)[0].body, "Yes");
        pi["message"]["content"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"toolCall"}));
        assert!(answers("pi", &pi.to_string(), false).is_empty());
        let agy = json!({"created_at":"2026-01-02T03:04:05Z","type":"PLANNER_RESPONSE","source":"MODEL","status":"DONE","content":"No","tool_calls":[{}]});
        assert!(answers("agy", &agy.to_string(), false).is_empty());
        assert!(profile(&json!({"profile":"../other"})).is_none());
    }
}
