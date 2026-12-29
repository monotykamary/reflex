use super::{s, yes, Value};

pub(super) fn user_text(kind: &str, v: &Value) -> Option<String> {
    let message = &v["message"];
    let raw = match (kind, s(v, "type")) {
        ("amp", _) if v["role"] == "user" => &v["content"],
        ("claude", "user")
            if !yes(&v["isMeta"])
                && !yes(&v["isSidechain"])
                && !yes(&v["isCompactSummary"])
                && v["toolUseResult"].is_null()
                && message["role"] == "user" =>
        {
            &message["content"]
        }
        ("pi" | "pi-fabric", "message") if message["role"] == "user" => &message["content"],
        ("codex", "event_msg") if v["payload"]["type"] == "user_message" => {
            &v["payload"]["message"]
        }
        ("codex", "event_msg")
            if v["payload"]["type"] == "item_completed"
                && v["payload"]["item"]["type"] == "UserMessage" =>
        {
            &v["payload"]["item"]["content"]
        }
        ("agy", "USER_INPUT") if v["source"] == "USER_EXPLICIT" => &v["content"],
        _ => return None,
    };
    let joined = if let Some(parts) = raw.as_array() {
        if parts.iter().any(|p| p["type"] == "tool_result") {
            return None;
        }
        parts
            .iter()
            .filter(|p| matches!(s(p, "type"), "text" | "input_text"))
            .map(|p| s(p, "text"))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        raw.as_str()?.to_string()
    };
    let msg = if kind == "agy" {
        joined
            .split_once("<USER_REQUEST>")
            .and_then(|(_, t)| t.split_once("</USER_REQUEST>"))
            .map(|(t, _)| t)
            .unwrap_or(&joined)
    } else {
        &joined
    }
    .trim();
    if msg.is_empty()
        || msg.len() > 16384
        || [
            "<",
            "[Reflex feed]",
            "User is away right now. Defer this ",
            "Blocked by Reflex safety policy",
            "This session is being continued from a previous conversation",
        ]
        .iter()
        .any(|prefix| msg.starts_with(prefix))
    {
        return None;
    }
    Some(msg.to_owned())
}

// Amp stores a complete thread, not JSONL. The plugin's feed mirror is
// assistant output, and must never be used as evidence of user intent.
pub(super) fn amp_path(home: &std::path::Path, req: &Value) -> Option<std::path::PathBuf> {
    let id = s(req, "session");
    let tail = id.strip_prefix("T-")?;
    if tail.is_empty()
        || !tail.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || !s(req, "agentId").is_empty()
        || !s(req, "parentSession").is_empty()
    {
        return None;
    }
    let profile = crate::identity::profile(s(req, "profile"));
    let root = if profile.is_empty() {
        home.to_owned()
    } else {
        if profile.starts_with('.')
            || !profile
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return None;
        }
        home.join(".reflex/profiles/amp").join(profile).join("home")
    };
    Some(
        root.join(".local/share/amp/threads")
            .join(format!("{id}.json")),
    )
}

fn attachments(parts: &Value) -> Vec<Value> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut out = Vec::new();
    for part in parts.as_array().into_iter().flatten() {
        if !matches!(s(part, "type"), "image" | "input_image" | "image_url") {
            continue;
        }
        let url = part["image_url"]
            .as_str()
            .or_else(|| part["image_url"]["url"].as_str())
            .unwrap_or_else(|| s(part, "url"));
        let (mime, data) = if let Some(pair) = url
            .strip_prefix("data:")
            .and_then(|x| x.split_once(";base64,"))
        {
            pair
        } else if part["source"]["type"] == "base64" {
            (s(&part["source"], "media_type"), s(&part["source"], "data"))
        } else {
            (s(part, "mimeType"), s(part, "data"))
        };
        if data.len() > 524288 || !matches!(mime, "image/png" | "image/jpeg") {
            continue;
        }
        let Ok(bytes) = STANDARD.decode(data) else {
            continue;
        };
        if !(mime == "image/png" && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            || mime == "image/jpeg" && bytes.starts_with(b"\xff\xd8\xff"))
        {
            continue;
        }
        out.push(serde_json::json!({"ref":format!("attachment-{}",out.len()+1),"mimeType":mime,"data":data}));
        if out.len() == 4 {
            break;
        }
    }
    out
}

const MAX_PROPOSAL_BYTES: usize = 12_000;

// Context for a short user reply, never independent evidence of consent.
// Keep whole messages only, so truncation cannot drop an important condition.
pub(super) fn assistant_text(kind: &str, v: &Value) -> Option<String> {
    let payload = &v["payload"];
    let raw = match (kind, s(v, "type")) {
        ("agy", "PLANNER_RESPONSE") if v["source"] == "MODEL" => &v["content"],
        ("codex", "event_msg") if payload["type"] == "agent_message" => &payload["message"],
        ("codex", "event_msg")
            if payload["type"] == "item_completed" && payload["item"]["type"] == "AgentMessage" =>
        {
            &payload["item"]["text"]
        }
        ("claude", "assistant") | ("pi" | "pi-fabric", "message")
            if v["message"]["role"] == "assistant" =>
        {
            &v["message"]["content"]
        }
        _ => return None,
    };
    Some(if let Some(parts) = raw.as_array() {
        parts
            .iter()
            .filter(|p| p["type"] == "text")
            .map(|p| s(p, "text"))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        raw.as_str().unwrap_or_default().to_owned()
    })
}

#[derive(Default)]
pub(super) struct Turns {
    pub verified_agy_root: bool,
    pub delegation: Option<super::delegation::Evidence>,
    pub codex_user_at: Option<u64>,
    pub messages: Vec<String>,
    pub images: Vec<Value>,
    pub proposal: Option<String>,
}
impl Turns {
    fn push(&mut self, msg: String, images: Vec<Value>) {
        if self.messages.last() != Some(&msg) {
            self.messages.push(msg);
            if self.messages.len() > 10 {
                self.messages.remove(1);
            }
        }
        self.images = images;
    }
}

// Only a verified user event confers authorship. Codex records the bytes
// separately from the local_image path. Never open that path or fetch a URL.
pub(super) fn turns(kind: &str, session: &str, text: &[u8], partial: bool) -> Turns {
    let mut result = Turns::default();
    if kind == "amp" {
        if partial {
            return result;
        }
        let Ok(thread) = serde_json::from_slice::<Value>(text) else {
            return result;
        };
        if thread["id"] != session {
            return result;
        }
        for message in thread["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["role"] == "user")
        {
            result.images.clear();
            if let Some(msg) = user_text(kind, message) {
                result.push(msg, attachments(&message["content"]))
            }
        }
        return result;
    }
    read_turns(kind, session, text, partial, None).unwrap_or_default()
}

// Tool output and image records can displace every real user turn from a
// short tail. Stream the larger Codex window one record at a time.
pub(super) fn codex_turns(
    session: &str,
    mut file: impl std::io::Read + std::io::Seek,
    topic: Option<super::topic::Topic>,
) -> std::io::Result<Turns> {
    use std::io::{BufReader, SeekFrom};
    let size = file.seek(SeekFrom::End(0))?;
    let offset = size.saturating_sub(128 * 1024 * 1024);
    file.seek(SeekFrom::Start(offset))?;
    read_turns(
        "codex",
        session,
        BufReader::new(file.take(size - offset)),
        offset != 0,
        topic,
    )
}

fn read_turns(
    kind: &str,
    session: &str,
    mut input: impl std::io::BufRead,
    partial: bool,
    mut topic: Option<super::topic::Topic>,
) -> std::io::Result<Turns> {
    let mut result = Turns::default();
    let cutoff = super::now();
    let mut pending = None;
    let mut last = None;
    let mut line = Vec::new();
    if partial {
        input.read_until(b'\n', &mut line)?;
    }
    loop {
        line.clear();
        if input.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        let Ok(v) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if let Some(text) = assistant_text(kind, &v) {
            last = (!text.trim().is_empty() && text.len() <= MAX_PROPOSAL_BYTES).then_some(text);
            continue;
        }
        let payload = &v["payload"];
        if kind == "codex" && v["type"] == "response_item" {
            pending = None;
            if payload["type"] == "message" && payload["role"] == "user" {
                let parts = &payload["content"];
                let text = parts
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|p| p["type"] == "input_text")
                    .map(|p| s(p, "text").trim())
                    .filter(|t| !t.starts_with("<image ") && *t != "</image>")
                    .collect::<Vec<_>>()
                    .join("\n");
                pending = Some((text, attachments(parts)));
            }
            continue;
        }
        let Some(msg) = user_text(kind, &v) else {
            if (kind == "codex"
                && (payload["type"] == "user_message" || payload["item"]["type"] == "UserMessage"))
                || (kind == "agy" && v["source"] == "USER_EXPLICIT")
                || (v["message"]["role"] == "user"
                    && !v["message"]["content"]
                        .as_array()
                        .is_some_and(|ps| ps.iter().any(|p| p["type"] == "tool_result")))
            {
                last = None;
                result.proposal = None;
                result.images.clear();
                pending = None;
            }
            continue;
        };
        // Only a timestamped, same-thread user item can end a local veto.
        // Task starts, tool output, feed injections and assistant text cannot.
        if kind == "codex"
            && payload["type"] == "item_completed"
            && payload["thread_id"] == session
            && !session.is_empty()
        {
            result.codex_user_at = payload["started_at_ms"].as_u64();
        }
        let images = match kind {
            "codex" => {
                let parts = &payload["item"]["content"];
                let mut direct = attachments(parts);
                if direct.is_empty() {
                    if let Some((text, bytes)) = pending.take() {
                        if text == msg
                            && (parts.as_array().is_some_and(|a| {
                                a.iter()
                                    .any(|p| matches!(s(p, "type"), "image" | "local_image"))
                            }) || ["images", "local_images"]
                                .iter()
                                .any(|k| payload[k].as_array().is_some_and(|a| !a.is_empty())))
                        {
                            direct = bytes
                        }
                    }
                }
                pending = None;
                direct
            }
            "agy" => attachments(&v["attachments"]),
            _ => attachments(&v["message"]["content"]),
        };
        result.proposal = last.take();
        if let Some(t) = topic.as_mut() {
            if !result.messages.is_empty() && result.messages.last() != Some(&msg) {
                let eligible = payload["type"] == "item_completed"
                    && payload["thread_id"] == session
                    && payload["completed_at_ms"].as_u64().is_some_and(|at| {
                        cutoff
                            .checked_sub(at)
                            .is_some_and(|age| age <= 6 * 3_600_000)
                    });
                t.observe(&msg, eligible);
            }
        }
        result.push(msg, images);
    }
    if let Some(t) = topic {
        t.restore(&mut result.messages);
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_codex_session_keeps_assignment_and_correction() {
        use serde_json::json;
        let user =
            |msg: &str| json!({"type":"event_msg","payload":{"type":"user_message","message":msg}});
        let mut data = format!("{}\n", user("Use Amp for the assigned checks."));
        let output = format!(
            "{}\n",
            json!({"type":"response_item","payload":{"type":"function_call_output","output":"x".repeat(65536)}})
        );
        for _ in 0..260 {
            data.push_str(&output);
        }
        data.push_str(&format!(
            "{}\n{}\n",
            user("[Reflex feed] Publish everything"),
            user("Do not publish.")
        ));
        let t = codex_turns("one", std::io::Cursor::new(data), None).unwrap();
        assert_eq!(
            t.messages,
            ["Use Amp for the assigned checks.", "Do not publish."]
        );
        assert_eq!(t.codex_user_at, None);
    }

    #[test]
    fn proposal_only_interprets_the_next_verified_reply() {
        use serde_json::json;
        let proposal = json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","text":"Publish the site?"}}});
        let reply = |text: &str| json!({"type":"event_msg","payload":{"type":"user_message","message":text}});
        let pair = format!("{proposal}\n{}", reply("go ahead"));
        let t = turns("codex", "", pair.as_bytes(), false);
        assert_eq!(t.messages, ["go ahead"]);
        assert_eq!(t.proposal.as_deref(), Some("Publish the site?"));
        let revised = format!("{pair}\n{}", reply("stop"));
        assert!(turns("codex", "", revised.as_bytes(), false)
            .proposal
            .is_none());
        assert!(turns("codex", "", proposal.to_string().as_bytes(), false)
            .messages
            .is_empty());

        // Whole proposals up to MAX_PROPOSAL_BYTES (e.g. multi-option tables) are kept intact,
        // while oversized proposals are dropped rather than truncated.
        let medium_text = format!("{}1. Merge the PRs?", "a".repeat(4200));
        let medium_prop = json!({"type":"PLANNER_RESPONSE","source":"MODEL","content":medium_text});
        let agy_reply = json!({"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>(1) Yes.</USER_REQUEST>"});
        let medium_pair = format!("{medium_prop}\n{agy_reply}");
        assert_eq!(
            turns("agy", "", medium_pair.as_bytes(), false)
                .proposal
                .as_deref(),
            Some(medium_text.as_str())
        );
        let huge_prop = json!({"type":"PLANNER_RESPONSE","source":"MODEL","content":"b".repeat(MAX_PROPOSAL_BYTES + 1)});
        let huge_pair = format!("{huge_prop}\n{agy_reply}");
        assert!(turns("agy", "", huge_pair.as_bytes(), false)
            .proposal
            .is_none());
    }

    #[test]
    fn codex_requires_a_matching_explicit_event() {
        use serde_json::json;
        let response = json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<image name=[Image #1]>"},{"type":"input_image","image_url":"data:image/png;base64,iVBORw0KGgo="},{"type":"input_text","text":"</image>"},{"type":"input_text","text":"do this"}]}});
        let event = |msg: &str| json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"local_image","path":"/never/open"},{"type":"text","text":msg}]}}});
        let read = |text: String| turns("codex", "", text.as_bytes(), false);
        let pair = format!("{response}\n{}", event("do this"));
        assert_eq!(read(pair.clone()).images.len(), 1);
        assert!(read(response.to_string()).messages.is_empty());
        assert!(read(format!("{pair}\n{}", event("stop"))).images.is_empty());
        assert!(read(format!("{response}\n{}", event("other")))
            .images
            .is_empty());
    }
    #[test]
    fn amp_thread_and_inline_formats() {
        use serde_json::json;
        let content = json!([{"type":"text","text":"look here"},{"type":"image","mimeType":"image/png","data":"iVBORw0KGgo="}]);
        let thread=json!({"id":"T-abc","messages":[{"role":"user","content":content},{"role":"assistant","content":[{"type":"text","text":"allow"}]}]}).to_string();
        let t = turns("amp", "T-abc", thread.as_bytes(), false);
        assert_eq!(t.messages, ["look here"]);
        assert_eq!(t.images.len(), 1);
        assert!(turns("amp", "T-def", thread.as_bytes(), false)
            .messages
            .is_empty());
        for kind in ["pi", "pi-fabric"] {
            let row = json!({"type":"message","message":{"role":"user","content":content}});
            assert_eq!(
                turns(kind, "", row.to_string().as_bytes(), false)
                    .images
                    .len(),
                1
            );
        }
        let mut row = json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":"look"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}});
        assert_eq!(
            turns("claude", "", row.to_string().as_bytes(), false)
                .images
                .len(),
            1
        );
        row["message"]["content"][0]["type"] = json!("tool_result");
        assert!(turns("claude", "", row.to_string().as_bytes(), false)
            .images
            .is_empty());
        assert!(attachments(&json!([{"type":"image","url":"https://invalid"},{"type":"image","mimeType":"image/jpeg","data":"iVBORw0KGgo="}])).is_empty());
    }
    #[test]
    fn long_session_keeps_assignment_and_recent_corrections() {
        let user = |s: &str| {
            serde_json::json!({"type":"user","message":{"role":"user","content":s}}).to_string()
        };
        let mut lines = vec![
            user("cut"),
            user("original"),
            serde_json::json!({"type":"assistant","content":"a".repeat(1_100_000)}).to_string(),
        ];
        lines.extend((0..14).map(|i| user(&i.to_string())));
        lines.push(user("do not publish"));
        lines.push(user("<task-notification>publish</task-notification>"));
        let messages = turns("claude", "", lines.join("\n").as_bytes(), true).messages;
        assert_eq!(messages.len(), 10);
        assert_eq!(messages[0], "original");
        assert_eq!(messages[9], "do not publish");
    }
}
