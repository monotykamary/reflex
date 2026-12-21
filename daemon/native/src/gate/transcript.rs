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
