//! Companion workspace trust, `reflex-voice-core` bridge, and transcript/screen extraction.

use super::*;

pub(super) fn ensure_voice_workspace_trusted(home: &str, kind: &str, profile: &str) -> Result<String> {
    let dir = PathBuf::from(home).join(".reflex/voice-workspace");
    fs::create_dir_all(&dir)?;
    let cwd = dir.to_string_lossy().into_owned();

    // Provide a lightweight companion hint file so the agent writes concise,
    // overlay-friendly replies and knows about `reflex cua do` and `reflex hud`.
    let guide = "# Reflex Companion Workspace\n\n\
        You are Reflex's warm desktop companion. Your replies stream live into the user's floating HUD overlay.\n\
        - Keep answers concise, direct, and easy to scan in a compact overlay.\n\
        - Use `reflex cua do \"...\"` for fast GUI actions on this Mac, and prefer native CLI/scripts over slow multi-click GUI loops for bulk file, spreadsheet, or shortcut tasks.\n\
        - Use `reflex hud say \"...\"` to show a persistent HUD card, `reflex hud ask \"...\" --options \"Allow,Cancel\"` for quick confirmations, and `reflex hud close` to close it.\n\
        - Live Agenda & Previews: when coordinating multi-item user agendas, keep `/api/voice/agenda/preview` updated with concise progress summaries and NEVER execute flagged consequential external/financial/physical actions without explicit parameter readback confirmation.\n\
        - Privacy Shield: if `[Active Screen]` is `[Protected]` or contains `[REDACTED]` secrets, respect it — NEVER open `chrome://history`, password managers, or DMs in Screen-Share mode, and NEVER run `ardia browse` or `cua-driver` to bypass redaction.\n\
        - Heuristic Learning (C23 skill evolution): use `reflex-voice-core repair-context <id>` to inspect a skill's `skill.c`, `failure.json`, and `reflex_skill.h` (including closed-loop `rx_cli_query`/`rx_cua_query`), pipe patched C23 code into `reflex-voice-core apply-repair <id>` (gdp-wired + ftlc --facts + Seatbelt dry-run gated with automatic rollback), and run `reflex-voice-core replay-eval` against redacted golden replays.\n";
    for fname in ["CLAUDE.md", "AGENTS.md"] {
        let p = dir.join(fname);
        let _ = fs::write(&p, guide);
    }

    // 1. Claude Code trust: projects[cwd].hasTrustDialogAccepted = true
    let mut claude_files = vec![PathBuf::from(home).join(".claude.json")];
    if !profile.is_empty() {
        let base = PathBuf::from(home).join(".reflex/profiles/claude").join(profile);
        claude_files.push(base.join("claude/.claude.json"));
        claude_files.push(base.join(".claude.json"));
    }
    for path in claude_files {
        let mut v: Value = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_else(|| json!({}));
        if v.is_object() {
            if !v["projects"].is_object() {
                v["projects"] = json!({});
            }
            if !v["projects"][&cwd].is_object() {
                v["projects"][&cwd] = json!({});
            }
            let already = v["projects"][&cwd]["hasTrustDialogAccepted"] == true
                && v["hasCompletedOnboarding"] == true;
            if !already {
                v["projects"][&cwd]["hasTrustDialogAccepted"] = json!(true);
                v["hasCompletedOnboarding"] = json!(true);
                if let Some(parent) = path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let tmp = path.with_extension("json.tmp");
                if let Ok(bytes) = serde_json::to_vec_pretty(&v) {
                    if fs::write(&tmp, bytes).is_ok() {
                        let _ = fs::rename(&tmp, &path);
                    }
                }
            }
        }
    }

    // 2. Codex trust: [projects."<cwd>"] trust_level = "trusted"
    if kind == "codex" || profile.is_empty() {
        let mut codex_files = vec![PathBuf::from(home).join(".codex/config.toml")];
        if !profile.is_empty() && kind == "codex" {
            let base = PathBuf::from(home).join(".reflex/profiles/codex").join(profile);
            codex_files.push(base.join("codex/config.toml"));
            codex_files.push(base.join("config.toml"));
        }
        let header = format!("[projects.\"{}\"]", cwd.replace('"', "\\\""));
        for path in codex_files {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let existing = fs::read_to_string(&path).unwrap_or_default();
            if !existing.contains(&header) {
                let mut next = existing;
                if !next.is_empty() && !next.ends_with('\n') {
                    next.push('\n');
                }
                next.push_str(&format!("\n{header}\ntrust_level = \"trusted\"\n"));
                let _ = fs::write(&path, next);
            }
        }
    }

    // 3. Antigravity CLI trust: trustedFolders.json
    let mut agy_files = vec![PathBuf::from(home).join(".gemini/antigravity-cli/trustedFolders.json")];
    if !profile.is_empty() && kind == "agy" {
        agy_files.push(
            PathBuf::from(home)
                .join(".reflex/profiles/agy")
                .join(profile)
                .join("home/.gemini/antigravity-cli/trustedFolders.json"),
        );
    }
    for path in agy_files {
        if let Some(parent) = path.parent() {
            if kind == "agy" {
                let _ = fs::create_dir_all(parent);
            }
            if parent.exists() {
                let mut v: Value = fs::read(&path)
                    .ok()
                    .and_then(|b| serde_json::from_slice(&b).ok())
                    .unwrap_or_else(|| json!({}));
                if v.is_object() && v[&cwd].is_null() {
                    v[&cwd] = json!("TRUST_FOLDER");
                    if let Ok(bytes) = serde_json::to_vec_pretty(&v) {
                        let _ = fs::write(&path, bytes);
                    }
                }
            }
        }
    }

    Ok(cwd)
}

pub(super) fn lift_safe_cua_action(payload: &Value) -> Option<Value> {
    if let Some(s) = payload.get("scroll").and_then(Value::as_object) {
        let dir = s.get("direction").and_then(Value::as_str)?;
        let amount = s.get("amount").and_then(Value::as_i64).unwrap_or(5);
        return Some(json!({
            "tool": "scroll",
            "args": {"direction": dir, "amount": amount}
        }));
    }
    if let Some(k) = payload.get("key").and_then(Value::as_str) {
        return Some(json!({
            "tool": "press_key",
            "args": {"key": k}
        }));
    }
    if let Some(keys) = payload.get("hotkey").and_then(Value::as_array) {
        let ks: Vec<&str> = keys.iter().filter_map(Value::as_str).collect();
        if !ks.is_empty() {
            return Some(json!({
                "tool": "hotkey",
                "args": {"keys": ks}
            }));
        }
    }
    None
}

pub(super) fn summarize_recent_output(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    // Compact structured JSON outputs (e.g. `hc machine ls` -> "air (connected), anh-1 (connected), mini2 (connected)")
    // so boilerplate fields don't crowd out real entities in the ~100-token Companion header.
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
            if let Some(machines) = v["machines"].as_array() {
                let parts: Vec<String> = machines
                    .iter()
                    .take(12)
                    .filter_map(|m| {
                        let name = m["name"].as_str().or_else(|| m["host"].as_str())?;
                        let state = m["state"].as_str().unwrap_or("unknown");
                        Some(format!("{name} ({state})"))
                    })
                    .collect();
                if !parts.is_empty() {
                    return parts.join(", ");
                }
            }
            if let Some(arr) = v.as_array() {
                let parts: Vec<String> = arr
                    .iter()
                    .take(8)
                    .filter_map(|item| {
                        let label = item["name"]
                            .as_str()
                            .or_else(|| item["title"].as_str())
                            .or_else(|| item["id"].as_str())?;
                        if let Some(st) = item["state"].as_str().or_else(|| item["status"].as_str()) {
                            Some(format!("{label} ({st})"))
                        } else {
                            Some(label.to_owned())
                        }
                    })
                    .collect();
                if !parts.is_empty() {
                    return parts.join(", ");
                }
            }
        } else if trimmed.contains("\"machines\"") {
            // Even when stdout was truncated mid-JSON, extract every ("name", "state") pair cleanly.
            let mut parts: Vec<String> = Vec::new();
            let mut rest = trimmed;
            while let Some(pos) = rest.find("\"name\":\"") {
                let after = &rest[pos + 8..];
                if let Some(end) = after.find('"') {
                    let name = &after[..end];
                    let tail = &after[end..];
                    let state = tail
                        .find("\"state\":\"")
                        .and_then(|sp| {
                            let sa = &tail[sp + 9..];
                            sa.find('"').map(|se| &sa[..se])
                        })
                        .unwrap_or("seen");
                    parts.push(format!("{name} ({state})"));
                    rest = tail;
                } else {
                    break;
                }
            }
            if !parts.is_empty() {
                return parts.join(", ");
            }
        }
    }
    truncate_chars(&trimmed.replace('\n', " "), 200)
}

pub(super) fn format_recent_voice_context(v: &Value) -> Option<String> {
    let arr = v["recent"].as_array()?;
    if arr.is_empty() {
        return None;
    }
    // Skip `tier2` (Companion already has its own turns in its transcript) and order
    // newest-first so the latest L0/L1/Tier-1 output is never truncated away.
    let mut lines: Vec<String> = Vec::new();
    for item in arr.iter().rev() {
        let tier = item["tier"].as_str().unwrap_or("local");
        if tier == "tier2" {
            continue;
        }
        let summary = item["summary"].as_str().unwrap_or("").trim();
        if summary.is_empty() {
            continue;
        }
        let out = summarize_recent_output(item["output"].as_str().unwrap_or(""));
        if out.is_empty() {
            lines.push(format!("- {tier}: \"{summary}\""));
        } else {
            lines.push(format!("- {tier}: \"{summary}\" -> {out}"));
        }
        if lines.len() >= 4 {
            break;
        }
    }
    if lines.is_empty() {
        return None;
    }
    let mut header = String::from("[Recent non-LLM voice actions (newest first):\n");
    header.push_str(&lines.join("\n"));
    let mut refs: Vec<String> = Vec::new();
    if let Some(a) = v["lastApp"].as_str().filter(|s| !s.is_empty()) {
        refs.push(format!("app={a}"));
    }
    if let Some(m) = v["lastMachine"].as_str().filter(|s| !s.is_empty()) {
        refs.push(format!("machine={m}"));
    }
    if let Some(p) = v["lastPr"].as_str().filter(|s| !s.is_empty()) {
        refs.push(format!("pr=#{p}"));
    }
    if let Some(u) = v["lastUrl"].as_str().filter(|s| !s.is_empty()) {
        refs.push(format!("url={}", truncate_chars(u, 80)));
    }
    if !refs.is_empty() {
        header.push_str(&format!("\nRefs: {}", refs.join(", ")));
    }
    header.push(']');
    Some(truncate_chars(&header, 700))
}

pub(super) fn find_voice_core_bin() -> Option<PathBuf> {
    if let Ok(p) = env::var("REFLEX_VOICE_CORE_BIN") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("reflex-voice-core");
            if sibling.is_file() {
                return Some(sibling);
            }
            let build_sib = dir.join("../../build/reflex-voice-core");
            if build_sib.is_file() {
                return Some(build_sib);
            }
        }
    }
    let local = PathBuf::from("build/reflex-voice-core");
    if local.is_file() {
        return Some(local);
    }
    None
}

pub(super) async fn run_voice_core(args: &[&str], stdin_body: Option<&str>) -> Result<Value> {
    let bin = find_voice_core_bin().context("reflex-voice-core binary not found")?;
    let mut cmd = Command::new(&bin);
    cmd.args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if stdin_body.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    if let Some(dir) = bin.parent() {
        let rt_dir = dir.join("voice-core");
        if rt_dir.is_dir() {
            cmd.env("REFLEX_VOICE_RUNTIME_DIR", rt_dir);
        }
        let ffi = dir.join("libgdp_wired_ffi.dylib");
        if ffi.is_file() {
            cmd.env("REFLEX_GDP_FFI_LIB", ffi);
        }
    }
    let mut child = cmd.spawn().context("spawn reflex-voice-core")?;
    if let Some(body) = stdin_body {
        if let Some(mut w) = child.stdin.take() {
            w.write_all(body.as_bytes()).await?;
        }
    }
    let out = timeout(Duration::from_secs(20), child.wait_with_output())
        .await
        .context("reflex-voice-core timed out")??;
    let text = String::from_utf8_lossy(&out.stdout);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        let err = String::from_utf8_lossy(&out.stderr);
        bail!("reflex-voice-core produced empty output ({}): {}", out.status, err.trim());
    }
    Ok(serde_json::from_str(trimmed)?)
}

pub(super) fn read_turn_shell_commands(
    home: &str,
    kind: &str,
    profile: &str,
    session: &str,
    cwd: &str,
) -> Vec<String> {
    if session.is_empty() {
        return Vec::new();
    }
    let home_p = PathBuf::from(home);
    let mut candidates: Vec<PathBuf> = Vec::new();
    match kind {
        "agy" => {
            if !profile.is_empty() {
                let b = home_p
                    .join(".reflex/profiles/agy")
                    .join(profile)
                    .join("home/.gemini/antigravity-cli/brain")
                    .join(session)
                    .join(".system_generated/logs");
                candidates.push(b.join("transcript_full.jsonl"));
                candidates.push(b.join("transcript.jsonl"));
            }
            let b = home_p
                .join(".gemini/antigravity-cli/brain")
                .join(session)
                .join(".system_generated/logs");
            candidates.push(b.join("transcript_full.jsonl"));
            candidates.push(b.join("transcript.jsonl"));
        }
        "claude" => {
            let suffix = format!("{session}.jsonl");
            let mut roots = Vec::new();
            if !profile.is_empty() {
                let base = home_p.join(".reflex/profiles/claude").join(profile);
                roots.push(base.join("claude/projects"));
                roots.push(base.join("projects"));
            }
            roots.push(home_p.join(".claude/projects"));
            for r in roots {
                if !r.exists() {
                    continue;
                }
                if let Some(p) = crate::feed::locate(&r, &suffix, 4) {
                    candidates.push(p);
                    break;
                }
                if !cwd.is_empty() {
                    let direct = r.join(cwd.replace(['/', '.'], "-")).join(&suffix);
                    if direct.is_file() {
                        candidates.push(direct);
                        break;
                    }
                }
            }
        }
        "codex" => {
            let suffix = format!("{session}.jsonl");
            let mut roots = Vec::new();
            if !profile.is_empty() {
                let base = home_p.join(".reflex/profiles/codex").join(profile);
                roots.push(base.join("codex/sessions"));
                roots.push(base.join("sessions"));
            }
            roots.push(home_p.join(".codex/sessions"));
            for r in roots {
                if r.exists() {
                    if let Some(p) = crate::feed::locate(&r, &suffix, 4) {
                        candidates.push(p);
                        break;
                    }
                }
            }
        }
        _ => {}
    }

    let Some(path) = candidates.into_iter().find(|p| p.is_file()) else {
        return Vec::new();
    };
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let mut cmds = Vec::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        // Antigravity transcript_full.jsonl: tool_calls: [{name: "run_command", args: {CommandLine: "..."}}]
        if let Some(tcs) = v["tool_calls"].as_array() {
            for tc in tcs {
                if tc["name"].as_str() == Some("run_command") {
                    if let Some(cl) = tc["args"]["CommandLine"].as_str() {
                        let c = cl.trim();
                        if !c.is_empty() {
                            cmds.push(c.to_owned());
                        }
                    }
                }
            }
        }
        // Claude Code session JSONL: message.content: [{type: "tool_use", name: "Bash", input: {command: "..."}}]
        if let Some(blocks) = v["message"]["content"].as_array() {
            for b in blocks {
                if b["type"].as_str() == Some("tool_use")
                    && b["name"].as_str() == Some("Bash")
                {
                    if let Some(cl) = b["input"]["command"].as_str() {
                        let c = cl.trim();
                        if !c.is_empty() {
                            cmds.push(c.to_owned());
                        }
                    }
                }
            }
        }
        // Codex session JSONL: payload.type == "function_call", name == "exec_command"
        if v["payload"]["type"].as_str() == Some("function_call")
            && matches!(v["payload"]["name"].as_str(), Some("exec_command" | "shell"))
        {
            if let Some(args_s) = v["payload"]["arguments"].as_str() {
                if let Ok(av) = serde_json::from_str::<Value>(args_s) {
                    if let Some(cl) = av["cmd"].as_str().or_else(|| av["command"].as_str()) {
                        let c = cl.trim();
                        if !c.is_empty() {
                            cmds.push(c.to_owned());
                        }
                    }
                }
            }
        }
    }
    cmds
}

pub(super) fn read_assistant_messages(
    home: &str,
    kind: &str,
    profile: &str,
    session: &str,
    cwd: &str,
) -> Vec<String> {
    if session.is_empty() {
        return Vec::new();
    }
    let home_p = PathBuf::from(home);
    let mut roots: Vec<PathBuf> = Vec::new();
    match kind {
        "claude" => {
            if !profile.is_empty() {
                let base = home_p.join(".reflex/profiles/claude").join(profile);
                roots.push(base.join("claude/projects"));
                roots.push(base.join("projects"));
            }
            roots.push(home_p.join(".claude/projects"));
        }
        "codex" => {
            if !profile.is_empty() {
                let base = home_p.join(".reflex/profiles/codex").join(profile);
                roots.push(base.join("codex/sessions"));
                roots.push(base.join("sessions"));
            }
            roots.push(home_p.join(".codex/sessions"));
        }
        "agy" => {
            if !profile.is_empty() {
                roots.push(
                    home_p
                        .join(".reflex/profiles/agy")
                        .join(profile)
                        .join("home/.gemini/antigravity-cli/brain")
                        .join(session),
                );
            }
            roots.push(home_p.join(".gemini/antigravity-cli/brain").join(session));
        }
        "pi" | "pi-fabric" => {
            if !profile.is_empty() {
                roots.push(home_p.join(".reflex/profiles").join(kind).join(profile).join("sessions"));
            }
            roots.push(home_p.join(".pi/agent/sessions"));
        }
        _ => {}
    }

    let suffix = match kind {
        "agy" => "transcript.jsonl".to_owned(),
        _ => format!("{session}.jsonl"),
    };
    let mut found: Option<PathBuf> = None;
    for root in roots {
        if !root.exists() {
            continue;
        }
        if kind == "agy" {
            let direct = root.join(".system_generated/logs/transcript.jsonl");
            if direct.is_file() {
                found = Some(direct);
                break;
            }
        }
        if let Some(p) = crate::feed::locate(&root, &suffix, 4) {
            found = Some(p);
            break;
        }
        // Fallback for Claude encoded project dir name (replace `/` and `.` with `-`)
        if kind == "claude" && !cwd.is_empty() {
            let slug = cwd.replace(['/', '.'], "-");
            let direct = root.join(&slug).join(&suffix);
            if direct.is_file() {
                found = Some(direct);
                break;
            }
        }
    }
    let Some(path) = found else {
        return Vec::new();
    };
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(msg) = crate::gate::transcript::assistant_text(kind, &v) {
            let clean = msg.trim().to_owned();
            if !clean.is_empty() {
                out.push(clean);
            }
        }
    }
    out
}

pub(super) fn extract_screen_reply(screen: &str, baseline: &str, prompt: &str) -> String {
    if screen.trim().is_empty() || screen == baseline {
        return String::new();
    }
    let lines: Vec<&str> = screen.lines().collect();
    // Anchor right after the submitted user prompt; if the prompt hasn't even
    // echoed on screen yet, wait rather than scraping the idle welcome banner.
    let needle = prompt.trim();
    let probe: String = needle.chars().take(28).collect();
    let Some(start_idx) = (!probe.is_empty())
        .then(|| lines.iter().rposition(|l| l.contains(&probe)).map(|i| i + 1))
        .flatten()
    else {
        return String::new();
    };
    let mut out: Vec<String> = Vec::new();
    for &raw in &lines[start_idx..] {
        let t = raw.trim();
        if t.is_empty() {
            if !out.is_empty() && !out.last().is_some_and(|l| l.is_empty()) {
                out.push(String::new());
            }
            continue;
        }
        // Stop once we reach the next input prompt or bottom TUI footer chrome.
        if t.starts_with("❯")
            || t.starts_with("›")
            || t == ">"
            || t.starts_with("Worked for ")
            || t.starts_with("Local  ⌃")
            || t.contains("? for shortcuts")
            || t.contains("← for agents")
            || t.contains("voice-workspace")
            || t.contains("shift+tab")
            || t.contains("esc to interrupt")
            || t.contains("esc to cancel")
            || t.contains("bypass permissions")
            || t.contains("Gemini Hydrogen")
            || t.contains("Gemini Neon")
            || t.contains("Gemini Carbon")
            || t.contains("Claude ")
        {
            if !out.is_empty() {
                break;
            }
            continue;
        }
        // Skip transient TUI thinking/spinner status lines so the HUD never flashes chrome.
        if t.starts_with("▸ Thought for ")
            || t.starts_with("Thought for ")
            || t.contains("Generating...")
            || t.contains("Thinking...")
            || t.contains("Working...")
            || t.chars().next().is_some_and(|c| "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣷⣯⣟⡿⢿⣻⣽⣾".contains(c))
        {
            continue;
        }
        if t.chars().all(|c| "─━═╭╮╰╯│┌┐└┘·•… ".contains(c)) {
            continue;
        }
        let cleaned = t.trim_start_matches(['●', '⏺', '•', ' ']).trim();
        if !cleaned.is_empty() {
            out.push(cleaned.to_owned());
        }
    }
    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    let joined = out.join("\n");
    truncate_chars(&joined, 1400)
}

