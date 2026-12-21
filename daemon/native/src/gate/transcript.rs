use super::{s, yes, Value};

pub(super) fn user_text(kind: &str, v: &Value) -> Option<String> {
    let message = &v["message"];
    let raw = match (kind, s(v, "type")) {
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

// Never interpret a suffix of a cut JSON record as a separate user turn.
pub(super) fn verified_messages(kind: &str, text: &[u8], partial: bool) -> Vec<String> {
    let mut verified = Vec::new();
    for line in text.split(|c| *c == b'\n').skip(usize::from(partial)) {
        let Ok(v) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let Some(msg) = user_text(kind, &v) else {
            continue;
        };
        if verified.last() != Some(&msg) {
            verified.push(msg);
            if verified.len() > 10 {
                verified.remove(1);
            }
        }
    }
    verified
}

#[cfg(test)]
mod tests {
    use super::*;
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
        let messages = verified_messages("claude", lines.join("\n").as_bytes(), true);
        assert_eq!(messages.len(), 10);
        assert_eq!(messages[0], "original");
        assert_eq!(messages[9], "do not publish");
    }
}
