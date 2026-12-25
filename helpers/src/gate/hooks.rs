use super::*;

fn field<'a>(v: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter()
        .map(|k| s(v, k))
        .find(|v| !v.is_empty())
        .unwrap_or_default()
}
fn summarize(name: &str, args: &Value) -> (String, String) {
    let reason = field(args, &["description", "justification"]).to_string();
    if matches!(
        name.to_ascii_lowercase().as_str(),
        "bash" | "shell" | "shell_command" | "exec_command" | "local_shell" | "run_command"
    ) {
        let v = args
            .get("command")
            .or_else(|| args.get("cmd"))
            .unwrap_or(&Value::Null);
        let cmd = if let Some(parts) = v.as_array() {
            parts
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            v.as_str().unwrap_or_default().into()
        };
        return (cmd, reason);
    }
    let target = field(args, &["file_path", "notebook_path", "path", "url", "host"]);
    if !target.is_empty() {
        return (format!("{name} {target}"), reason);
    }
    let input = args
        .as_str()
        .map(String::from)
        .unwrap_or_else(|| args.to_string());
    (
        format!("{name} {}", input.chars().take(360).collect::<String>()),
        reason,
    )
}
fn normalized(h: &str, b: &Value, pre: bool) -> Option<Value> {
    let profile = env::var("REFLEX_HARNESS_PROFILE").unwrap_or_default();
    let profile = profile
        .split_once('[')
        .and_then(|(_, name)| name.strip_suffix(']'))
        .unwrap_or(&profile);
    let event = field(b, &["hook_event_name", "hookEventName"]);
    let event = if !event.is_empty() {
        event
    } else if matches!(h, "codex" | "amp") {
        "PermissionRequest"
    } else {
        "PreToolUse"
    };
    let mut req = json!({"harness":h,"hookEvent":event,"pane":pane(),"profile":profile,"session":field(b,&["session_id","conversationId","conversation_id"]),"cwd":s(b,"cwd"),"transcriptPath":field(b,&["transcript_path","transcriptPath"]),"sandboxed":false,"preOnly":pre});
    if h == "agy" {
        let call = b.get("toolCall").or_else(|| b.get("tool_call"))?;
        let name = s(call, "name").to_ascii_lowercase();
        let name = name.trim_start_matches("cortex_step_type_");
        let args = &call["args"];
        req["rootSession"] = json!(field(b, &["rootConversationId", "root_conversation_id"]));
        req["parentSession"] = json!(field(
            b,
            &["parentConversationId", "parent_conversation_id"]
        ));
        req["agentName"] = json!(field(b, &["agentName", "agent_name"]));
        req["lastUserInput"] = json!(field(b, &["lastUserInput", "last_user_input"]));
        req["tool"] = json!(name);
        req["reason"] = json!(field(args, &["toolSummary", "tool_summary"]));
        match name {
            "run_command" => {
                let bypass = args.get("BypassSandbox").unwrap_or(&args["bypassSandbox"]);
                req["sandboxed"] = json!(
                    !(bypass == true
                        || bypass
                            .as_str()
                            .is_some_and(|s| s.trim().eq_ignore_ascii_case("true")))
                );
                req["command"] = json!(field(args, &["CommandLine", "commandLine", "command"]));
            }
            "read_file" | "view_file" | "write_file" | "edit_file" => {
                let raw = field(args, &["Path", "path", "AbsolutePath", "TargetFile"]);
                let target = serde_json::from_str::<String>(raw).unwrap_or_else(|_| raw.to_owned());
                if target.trim().is_empty() {
                    return None;
                }
                let path = Path::new(&target);
                if matches!(name, "read_file" | "view_file") {
                    let ws = b.get("workspacePaths").unwrap_or(&b["workspace_paths"]);
                    if let Ok(real) = path.canonicalize().or_else(|e| {
                        if e.kind() == std::io::ErrorKind::NotFound && !path.is_symlink() {
                            if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
                                return parent.canonicalize().map(|p| p.join(name));
                            }
                        }
                        Err(e)
                    }) {
                        if ws
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .chain([
                                s(b, "cwd"),
                                field(b, &["artifactDirectoryPath", "artifact_directory_path"]),
                                "/tmp",
                                "/private/tmp",
                            ])
                            .filter(|v| !v.is_empty())
                            .any(|root| fs::canonicalize(root).is_ok_and(|p| real.starts_with(p)))
                        {
                            return None;
                        }
                    }
                }
                let op = if name == "write_file" && path.is_absolute() {
                    match path.symlink_metadata() {
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "create_file",
                        _ => "overwrite_file",
                    }
                } else {
                    name
                };
                req["command"] = json!(format!("{op} {target}"));
            }
            _ => return None,
        }
    } else {
        let name = s(b, "tool_name");
        if matches!(name, "" | "AskUserQuestion" | "request_user_input") {
            return None;
        }
        let (command, reason) = summarize(name, &b["tool_input"]);
        req["tool"] = json!(name);
        req["reason"] = json!(reason);
        req["command"] = json!(command);
        req["agentId"] = json!(s(b, "agent_id"));
        req["agentType"] = json!(s(b, "agent_type"));
        req["denialReason"] = json!(s(b, "reason"));
    }
    (!s(&req, "command").trim().is_empty()).then_some(req)
}

fn live(dir: &Path) -> Option<Value> {
    let state = read(&dir.join("bridge.json"), 4096).ok()?;
    let age = now() as f64 / 1000.0 - state["ts"].as_f64()?;
    ((-2.0..=15.0).contains(&age) && matches!(s(&state, "mode"), "intent" | "harmless"))
        .then_some(state)
}
fn remote(dir: &Path, req: &Value, pre: bool) -> Result<Value> {
    let state = live(dir).context("no active permission bridge")?;
    let safe: String = s(req, "pane")
        .chars()
        .take(64)
        .map(|c| {
            if c.is_ascii_alphanumeric() || "_.:-".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let marker = dir.join(format!("retry.{safe}"));
    if pre
        && state["away"] != true
        && !marker
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|t| t.elapsed().is_ok_and(|dt| dt.as_secs() <= 20))
    {
        return Ok(Value::Null);
    }
    let id = format!("{}.json", Uuid::new_v4().simple());
    let request = dir.join("req").join(&id);
    let reply = dir.join("res").join(id);
    atomic(&request, req.to_string().as_bytes())?;
    let start = Instant::now();
    let answer = loop {
        if reply.exists() {
            break read(&reply, 131072);
        }
        if start.elapsed() > Duration::from_millis(if pre { 2500 } else { 18000 })
            || live(dir).is_none()
        {
            break Ok(Value::Null);
        }
        sleep(Duration::from_millis(
            if start.elapsed().as_millis() < 500 {
                15
            } else {
                50
            },
        ));
    };
    let _ = fs::remove_file(request);
    let _ = fs::remove_file(reply);
    let reply = answer?;
    if reply["decision"] == "retry" {
        atomic(&marker, b"")?
    } else if pre && reply["decision"] == "allow" {
        let _ = fs::remove_file(marker);
    }
    Ok(reply)
}

fn query(req: &Value, pre: bool) -> Result<Value> {
    let sock = socket()?;
    let dir = bridge()?;
    if !sock.exists() && dir.join("bridge.json").exists() {
        return remote(&dir, req, pre);
    }
    if !sock.exists()
        && env::var_os("REFLEX_GATE_SOCKET").is_none()
        && !sock.parent().is_some_and(Path::is_dir)
    {
        return Ok(Value::Null);
    }
    let end = Instant::now() + Duration::from_secs(if pre { 1 } else { 18 });
    let mut delay = 50;
    loop {
        let Some(remaining) = end.checked_duration_since(Instant::now()) else {
            bail!("permission hook timed out")
        };
        if let Ok(v) = request(&sock, req, remaining, 1 << 20) {
            return Ok(v);
        }
        sleep(Duration::from_millis(delay));
        delay = (delay * 2).min(500);
    }
}

fn output(h: &str, event: &str, reply: &Value, hint: &str) -> Option<Value> {
    let decision = s(reply, "decision");
    let reason = field(reply, &["reason", "summary"]);
    let mut out = json!({"hookEventName":event});
    if h == "claude" && event == "PermissionDenied" {
        if decision != "retry" {
            return None;
        }
        out["retry"] = json!(true);
    } else {
        if !hint.is_empty() {
            out["additionalContext"] = json!(hint)
        }
        if matches!(decision, "allow" | "deny") {
            if h == "agy" {
                return Some(
                    json!({"decision":if decision=="allow"{"auto_approve"}else{"deny"},"reason":reason}),
                );
            }
            if event == "PermissionRequest" {
                out["decision"] = json!({"behavior":decision});
                if decision == "deny" {
                    out["decision"]["message"] = json!(if reason.is_empty() {
                        "Blocked by Reflex permission gate."
                    } else {
                        reason
                    })
                }
            } else if h == "claude" && event == "PreToolUse" {
                out["permissionDecision"] = json!(decision);
                out["permissionDecisionReason"] = json!(if reason.is_empty() {
                    format!("Reflex permission gate: {decision}")
                } else {
                    reason.into()
                });
            } else {
                return None;
            }
        } else if hint.is_empty() {
            return None;
        }
    }
    Some(json!({"hookSpecificOutput":out}))
}
fn feed_exchange(q: &Value, timeout_ms: u64) -> Option<(UnixStream, String)> {
    let mut socket =
        UnixStream::connect(path("REFLEX_FEED_SOCKET", data().ok()?.join("feed.sock"))).ok()?;
    let limit = Some(Duration::from_millis(timeout_ms));
    socket.set_read_timeout(limit).ok()?;
    socket.set_write_timeout(limit).ok()?;
    writeln!(socket, "{q}").ok()?;
    let mut line = String::new();
    BufReader::new((&socket).take(512 * 1024))
        .read_line(&mut line)
        .ok()?;
    if line.is_empty() {
        return None;
    }
    let response: Value = serde_json::from_str(&line).ok()?;
    let reason = s(&response, "reason").to_owned();
    (!reason.is_empty()).then_some((socket, reason))
}

fn emit_and_ack(mut socket: UnixStream, payload: &Value) -> Result<()> {
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{payload}")?;
    stdout.flush()?;
    let _ = socket.write_all(b"+");
    Ok(())
}

pub(super) fn run(h: &str, args: &[String]) -> Result<Option<Value>> {
    let pre = args
        .iter()
        .any(|a| matches!(a.as_str(), "--pre" | "--away-only"));
    let body: Value = serde_json::from_reader(std::io::stdin().take(4 << 20))?;
    let raw_event = field(&body, &["hook_event_name", "hookEventName"]);
    if h == "codex" && raw_event == "PostToolUse" {
        // Deliver replies alongside the tool result. Never replace the result
        // or ask the permission gate to decide on an already completed tool.
        let session = s(&body, "session_id");
        if session.is_empty() || !s(&body, "agent_id").is_empty() {
            return Ok(None);
        }
        let q = json!({"op":"mid_turn","pane":pane(),"harness":h,"session":session});
        if let Some((socket, reason)) = feed_exchange(&q, 200) {
            emit_and_ack(
                socket,
                &json!({"hookSpecificOutput":{
                    "hookEventName":raw_event, "additionalContext":reason
                }}),
            )?;
        }
        return Ok(None);
    }
    if h == "agy" && raw_event == "PreInvocation" {
        let session = field(&body, &["conversationId", "conversation_id"]);
        let root = field(&body, &["rootConversationId", "root_conversation_id"]);
        let parent = field(&body, &["parentConversationId", "parent_conversation_id"]);
        if session.is_empty() || !parent.is_empty() || (!root.is_empty() && root != session) {
            return Ok(None);
        }
        let q = json!({"op":"mid_turn","pane":pane(),"harness":"agy","session":session});
        if let Some((socket, reason)) = feed_exchange(&q, 200) {
            emit_and_ack(
                socket,
                &json!({"injectSteps":[{"systemMessage":{"systemMessage":reason}}]}),
            )?;
        }
        return Ok(None);
    }
    if matches!(h, "claude" | "codex" | "agy") && raw_event == "Stop" {
        let session = field(&body, &["session_id", "conversationId", "conversation_id"]);
        let root = field(&body, &["rootConversationId", "root_conversation_id"]);
        let parent = field(&body, &["parentConversationId", "parent_conversation_id"]);
        if h == "agy"
            && (body["continuationActive"] == true
                || !matches!(
                    s(&body, "terminationReason"),
                    "NO_TOOL_CALL" | "TERMINAL_STEP_TYPE"
                )
                || !parent.is_empty()
                || (!root.is_empty() && root != session))
        {
            return Ok(None);
        }
        // Never recursively extend a turn, or let a subagent claim the parent's inbox.
        if body["stop_hook_active"] == true
            || !s(&body, "agent_id").is_empty()
            || session.is_empty()
        {
            return Ok(None);
        }
        let mut q = json!({"op":"turn_end","pane":pane(),"harness":h,"session":session});
        if h == "agy" {
            q["canPreInvoke"] = json!(true);
            if body["fullyIdle"].is_boolean() {
                q["fullyIdle"] = body["fullyIdle"].clone();
            }
        }
        if let Some((socket, reason)) = feed_exchange(&q, 750) {
            emit_and_ack(
                socket,
                &json!({"decision":if h=="agy"{"continue"}else{"block"},"reason":reason}),
            )?;
        }
        return Ok(None);
    }
    let Some(req) = normalized(h, &body, pre) else {
        return Ok(None);
    };
    let reply = if super::feed_write::allowed(h, &body, &req) {
        json!({"decision":"allow","reason":"Literal Reflex feed write"})
    } else {
        query(&req, pre).unwrap_or_default()
    };
    let event = s(&req, "hookEvent");
    let session = s(&req, "session");
    if h == "claude"
        && event == "PreToolUse"
        && s(&body, "agent_id").is_empty()
        && s(&reply, "decision") != "deny"
        && !session.is_empty()
    {
        let q = json!({"op":"mid_turn","pane":pane(),"harness":"claude","session":session});
        if let Some((socket, reason)) = feed_exchange(&q, 200) {
            if let Some(payload) = output(h, event, &reply, &reason) {
                emit_and_ack(socket, &payload)?;
                return Ok(None);
            }
        }
    }
    Ok(output(h, event, &reply, ""))
}
