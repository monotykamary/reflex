// Desktop actions are local JSONL requests. The broker owns all authorization.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    io::IsTerminal,
    os::unix::fs::FileTypeExt,
    process::{Command, Stdio},
};
#[path = "../../daemon/native/src/cua/live.rs"]
mod live;
#[path = "cua/worker.rs"]
mod worker;

fn stdin(limit: u64) -> Result<String> {
    let mut input = String::new();
    std::io::stdin()
        .take(limit + 1)
        .read_to_string(&mut input)?;
    ensure!(input.len() as u64 <= limit, "request too large");
    Ok(input)
}
fn parse_json(v: &str, empty: &str) -> Result<Value> {
    let input = if v == "-" {
        stdin(131072)?
    } else {
        v.to_string()
    };
    Ok(serde_json::from_str(if input.trim().is_empty() {
        empty
    } else {
        &input
    })?)
}
fn local(req: &Value) -> Result<Value> {
    request(
        &data()?.join("cua.sock"),
        req,
        Duration::from_secs(235),
        live::MAX,
    )
}
fn mailbox(req: &Value) -> Result<Value> {
    let root = home()?.join(".reflex");
    let bus = root.join("bus");
    for d in ["in", "out", "alive"] {
        mkdir(&bus.join(d))?
    }
    let id = Uuid::new_v4().simple().to_string();
    let out = bus.join(format!("out/{id}.json"));
    let payload = bus.join(format!("alive/{id}.cua"));
    let beat = bus.join(format!("alive/{id}"));
    let answer = bus.join(format!("in/{id}.json"));
    let route = root.join("home");
    let hub = if route.exists() {
        read(&route, 65536)?
    } else {
        Value::Null
    };
    let result = (|| {
        let marker = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&beat)?;
        atomic(&payload, req.to_string().as_bytes())?;
        let envelope = json!({"op":"cua","id":id,"home":s(&hub,"home"),"pane":req["pane"],"until":now()/1000+260});
        atomic(&out, format!("{envelope}\n").as_bytes())?;
        for _ in 0..520 {
            if answer.exists() {
                return read(&answer, live::MAX);
            }
            marker.set_modified(SystemTime::now())?;
            sleep(Duration::from_millis(500));
        }
        bail!("Reflex did not answer. Check the desktop before retrying.")
    })();
    for path in [out, payload, beat, answer] {
        let _ = fs::remove_file(path);
    }
    result
}
fn process(mut command: Command, payload: &[u8], secs: u64) -> Result<Value> {
    use tokio::{io::AsyncWriteExt, process::Command as TokioCommand, time::timeout};
    command.stdin(Stdio::piped()).stdout(Stdio::piped());
    let mut command = TokioCommand::from(command);
    let result = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            timeout(Duration::from_secs(secs), async {
                let mut child = command.kill_on_drop(true).spawn()?;
                if let Some(mut writer) = child.stdin.take() {
                    writer.write_all(payload).await?
                }
                child.wait_with_output().await
            })
            .await
        })??;
    ensure!(
        result.status.success(),
        "subprocess failed ({})",
        result.status
    );
    if result.stdout.is_empty() {
        return Ok(Value::Null);
    }
    ensure!(
        result.stdout.len() <= live::MAX as usize,
        "response too large"
    );
    Ok(serde_json::from_slice(&result.stdout)?)
}
fn answer_bus(machine: &str, id: &str) -> Result<()> {
    ensure!(
        id.len() == 32
            && id.bytes().all(|b| b.is_ascii_hexdigit())
            && !machine.is_empty()
            && !machine.starts_with('-')
            && machine
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "invalid bus address"
    );
    let remote = |line: &str, data: &[u8]| {
        let mut c = if machine == "." {
            Command::new("sh")
        } else {
            let mut c = Command::new("hc");
            c.args(["exec", "--on", machine, "--timeout", "30", "-i", "--", "sh"]);
            c
        };
        c.args(["-c", line]);
        process(c, data, 35)
    };
    let result = (|| -> Result<Value> {
        let msg = remote(&format!(r#"cat "$HOME/.reflex/bus/taken/{id}.json""#), b"")?;
        ensure!(
            msg["id"] == id
                && msg["op"] == "cua"
                && msg["until"].as_u64().unwrap_or(0) > now() / 1000,
            "expired desktop request"
        );
        if !s(&msg, "home").is_empty() {
            ensure!(
                fs::read_to_string(home()?.join(".reflex/id"))?.trim() == s(&msg, "home"),
                "wrong hub"
            )
        }
        let mut body = remote(&format!(r#"cat "$HOME/.reflex/bus/alive/{id}.cua""#), b"")?;
        ensure!(
            body.is_object() && body.to_string().len() <= 131072,
            "malformed request"
        );
        body["origin"] = json!(machine);
        if body["machine"] == "local" {
            body["machine"] = json!(if machine == "." { "this-mac" } else { machine })
        }
        local(&body)
    })()
    .unwrap_or_else(|_| json!({"ok":false,"error":"Unable to deliver desktop request"}));
    remote(
        &format!(
            r#"cd "$HOME/.reflex/bus" && umask 077 && cat > in/{id}.tmp && mv in/{id}.tmp in/{id}.json && unlink taken/{id}.json"#
        ),
        result.to_string().as_bytes(),
    )?;
    Ok(())
}
fn save(path: &str, image: &str, live: bool) -> Result<Value> {
    let bytes = STANDARD.decode(image)?;
    ensure!(
        bytes.starts_with(b"\x89PNG\r\n\x1a\n") || live && bytes.starts_with(b"\xff\xd8\xff"),
        "expected a PNG or JPEG image"
    );
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(&bytes)?;
    Ok(json!({"path":path,"bytes":bytes.len()}))
}
fn args(xs: &[String]) -> Result<(Value, Vec<String>)> {
    let mut flags = json!({"on":"local","max_calls":100,"timeout_ms":30000});
    let mut params = vec![];
    let mut it = xs.iter();
    while let Some(v) = it.next() {
        if v == "--" {
            params.extend(it.cloned());
            break;
        }
        let Some(flag) = v.strip_prefix("--") else {
            params.push(v.clone());
            continue;
        };
        let key = flag.replace('-', "_");
        flags[&key] = match key.as_str() {
            "observe" | "existing_profile" | "foreground" | "host" | "image_only" | "replay" | "watch" => {
                json!(true)
            }
            "max_calls" | "timeout_ms" | "pid" | "window" | "wait_ms" | "max_steps" => {
                json!(it.next().context("missing integer")?.parse::<u64>()?)
            }
            "on" | "session" | "app" | "query" | "model" | "out" | "wait_for" => {
                json!(it.next().context("missing option value")?)
            }
            _ => bail!("unknown option {v}"),
        };
    }
    ensure!(
        (1..=500).contains(&flags["max_calls"].as_u64().unwrap_or_default())
            && (1..=120000).contains(&flags["timeout_ms"].as_u64().unwrap_or_default()),
        "invalid call or time limit"
    );
    ensure!(
        matches!(s(&flags, "wait_for"), "" | "change" | "window")
            && flags["wait_ms"].as_u64().unwrap_or_default() <= 3000,
        "invalid wait options"
    );
    Ok((flags, params))
}
fn cli(xs: &[String]) -> Result<Value> {
    let (a, pos) = args(xs)?;
    let (cmd, p) = pos.split_first().context("missing command")?;
    let cmd = cmd.as_str();
    let owner = if a["session"].is_string() {
        s(&a, "session").to_owned()
    } else {
        ["HC_TERMINAL_ID", "REFLEX_SESSION_ID"]
            .iter()
            .filter_map(|key| env::var(key).ok())
            .find(|v| !v.is_empty())
            .unwrap_or_else(|| unsafe { libc::getppid() }.to_string())
    };
    let base = json!({"machine":a["on"],"owner":owner,"pane":env::var("HC_TERMINAL_ID").unwrap_or_default()});
    ensure!(base.to_string().len() <= 512, "invalid session");
    let send = |op: &str, mut req: Value| -> Result<Value> {
        req.as_object_mut()
            .unwrap()
            .extend(base.as_object().unwrap().clone());
        req["op"] = json!(op);
        ensure!(req.to_string().len() <= 131072, "request exceeds 128 KiB");
        let response = if data()?
            .join("cua.sock")
            .metadata()
            .is_ok_and(|m| m.file_type().is_socket())
        {
            local(&req)?
        } else {
            ensure!(
                !cfg!(target_os = "macos") || home()?.join(".reflex/home").exists(),
                "Start Reflex first"
            );
            mailbox(&req)?
        };
        ensure!(response["ok"] == true, "{response}");
        Ok(response["result"].clone())
    };
    let call = |tool: &str, arguments: Value| send("call", json!({"tool":tool,"args":arguments}));
    let first = p.first().map(String::as_str).unwrap_or_default();
    let typed = matches!(cmd, "script" | "check" | "prove") && first.ends_with(".ts");
    ensure!(
        match cmd {
            "live" => p.len() <= 3,
            "run" | "script" | "check" | "prove" | "type" | "key" | "click" | "do" => p.len() == 1,
            "call" => (1..=2).contains(&p.len()),
            _ => p.is_empty(),
        },
        "wrong arguments for {cmd}"
    );
    ensure!(
        typed || (!matches!(cmd, "check" | "prove") && a["host"] != true && a["model"].is_null()),
        "requires a TypeScript workflow"
    );
    ensure!(
        cmd == "request"
            || !["observe", "foreground", "existing_profile"]
                .iter()
                .any(|k| a[*k] == true),
        "permission options require request"
    );
    ensure!(
        cmd == "live" && matches!(first, "view" | "act")
            || ["wait_ms", "wait_for", "image_only", "replay"]
                .iter()
                .all(|k| a[*k].is_null()),
        "observation options require live view or act"
    );
    ensure!(
        a["out"].is_null() || matches!(cmd, "screenshot" | "live"),
        "--out requires screenshot or live"
    );
    if typed {
        let exe = env::current_exe()?;
        let here = exe.parent().unwrap();
        let compiler = [
            here.join("reflex-workflow.js"),
            here.join("../build/reflex-workflow.js"),
        ]
        .into_iter()
        .find(|p| p.is_file())
        .context("missing workflow compiler")?;
        let config = json!({"machine":base["machine"],"pane":base["pane"],"owner":owner,"command":cmd,"file":first,"host":a["host"]==true,"model":a["model"],"cli":exe,"maxCalls":a["max_calls"]});
        let fallback = home()?.join(".bun/bin/bun");
        let mut c = if fallback.is_file() {
            Command::new(fallback)
        } else {
            Command::new("bun")
        };
        c.args(["--no-install", "--no-macros", "--config=/dev/null"])
            .arg(compiler);
        let mut compiled = process(
            c,
            config.to_string().as_bytes(),
            30 + a["timeout_ms"].as_u64().unwrap() / 1000,
        )?;
        if cmd != "script" || a["host"] == true {
            return Ok(compiled);
        }
        ensure!(compiled.is_object(), "invalid workflow");
        compiled["timeout_ms"] = a["timeout_ms"].clone();
        compiled["max_calls"] = a["max_calls"].clone();
        return call("run_script", compiled);
    }
    let subset = |keys: &[&str]| {
        let mut out = json!({});
        for k in keys {
            if !a[*k].is_null() {
                out[*k] = a[*k].clone()
            }
        }
        out
    };
    match cmd {
        "request" => {
            ensure!(
                !(a["observe"] == true
                    && (a["existing_profile"] == true || a["foreground"] == true)),
                "observation only"
            );
            send(
                "request",
                json!({"existingProfile":a["existing_profile"]==true,"observe":a["observe"]==true,"foreground":a["foreground"]==true}),
            )
        }
        "ls" | "doctor" | "status" | "release" | "handoff" | "stop" => send(cmd, json!({})),
        "do" => send(
            "do",
            json!({
                "goal": if first == "-" { stdin(131072)? } else { first.to_owned() },
                "maxSteps": a["max_steps"],
                "watch": a["watch"] == true
            }),
        ),
        "apps" => call("list_apps", json!({})),
        "permissions" => call("check_permissions", json!({"prompt":false})),
        "windows" => call("list_windows", subset(&["app", "pid"])),
        "call" => call(
            first,
            parse_json(
                p.get(1)
                    .map(String::as_str)
                    .unwrap_or(if std::io::stdin().is_terminal() {
                        "{}"
                    } else {
                        "-"
                    }),
                "{}",
            )?,
        ),
        "run" | "script" => {
            let text = if first == "-" {
                stdin(131072)?
            } else {
                fs::read_to_string(first)?
            };
            if cmd == "script" {
                return call(
                    "run_script",
                    json!({"script":text,"max_calls":a["max_calls"],"timeout_ms":a["timeout_ms"]}),
                );
            }
            let body: Value = serde_json::from_str(&text)?;
            call(
                "run_steps",
                if body.is_array() {
                    json!({"steps":body})
                } else {
                    body
                },
            )
        }
        "live" => {
            let sub = if first.is_empty() {
                if a["pid"].is_null() && a["app"].is_null() {
                    "apps"
                } else {
                    "select"
                }
            } else {
                first
            };
            match sub {
                "apps" if p.len() <= 1 => call("apps", json!({})),
                "select" if p.len() <= 2 => {
                    let pid = if let Some(x) = p.get(1) {
                        x.parse::<u64>()?
                    } else if let Some(x) = a["pid"].as_u64() {
                        x
                    } else {
                        ensure!(a["app"].is_string(), "expected pid or app");
                        let windows = call("list_windows", subset(&["app"]))?;
                        let ids: std::collections::HashSet<_> = windows["windows"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|w| w["pid"].as_u64())
                            .collect();
                        ensure!(ids.len() == 1, "no unique app match");
                        *ids.iter().next().unwrap()
                    };
                    call("apps", json!({"select":pid}))
                }
                "launch" if p.len() == 2 => call("apps", json!({"launch":p[1]})),
                "stop" if p.len() == 1 => call("computer", json!({"stop":true})),
                "view" | "act" => {
                    let mut opts = subset(&[
                        "query",
                        "window",
                        "wait_for",
                        "wait_ms",
                        "image_only",
                        "replay",
                    ]);
                    if sub == "act" {
                        ensure!(
                            p.len() == 3 && a["window"].is_null(),
                            "expected live act VIEW JSON"
                        );
                        let body = parse_json(&p[2], "[]")?;
                        opts["view"] = json!(p[1].parse::<u64>()?);
                        opts["actions"] = body.get("actions").unwrap_or(&body).clone()
                    } else {
                        ensure!(p.len() == 1, "expected live view")
                    }
                    let mut result = call("computer", opts)?;
                    if let Some(path) = a["out"].as_str() {
                        if let Some(blocks) = result["content"].as_array_mut() {
                            if let Some(i) = blocks
                                .iter()
                                .rposition(|b| b["type"] == "image" && b["data"].is_string())
                            {
                                let image = blocks.remove(i);
                                let mut saved = save(path, s(&image, "data"), true)?;
                                saved["mimeType"] = image["mimeType"].clone();
                                result["image"] = saved
                            }
                        }
                    }
                    Ok(result)
                }
                _ => bail!("expected live apps, select, launch, view, act or stop"),
            }
        }
        "click" | "type" | "snapshot" | "key" | "screenshot" => {
            let mut target = json!({});
            if a["app"].is_string() {
                ensure!(
                    a["pid"].is_null() && a["window"].is_null(),
                    "specify app or pid and window"
                );
                let wins = call("list_windows", subset(&["app"]))?;
                let [w] = wins["windows"]
                    .as_array()
                    .context("missing windows")?
                    .as_slice()
                else {
                    bail!("no unique match")
                };
                target = json!({"pid":w["pid"].as_u64().context("invalid pid")?,"window_id":w["window_id"].as_u64().context("invalid window")?});
            } else if !a["pid"].is_null() || !a["window"].is_null() {
                ensure!(
                    a["pid"].is_number() && a["window"].is_number(),
                    "both --pid and --window required"
                );
                target = json!({"pid":a["pid"],"window_id":a["window"]});
            }
            match cmd {
                "snapshot" => {
                    ensure!(!target["pid"].is_null(), "specify a window");
                    target["include_screenshot"] = json!(false);
                    if a["query"].is_string() {
                        target["query"] = a["query"].clone()
                    }
                    call("get_window_state", target)
                }
                "click" => {
                    target["element_token"] = json!(first);
                    call("click", target)
                }
                "type" => {
                    target["text"] = json!(if first == "-" {
                        stdin(131072)?
                    } else {
                        first.to_owned()
                    });
                    call("type_text", target)
                }
                "key" if first.contains('+') => {
                    target["keys"] = json!(first.split('+').collect::<Vec<_>>());
                    call("hotkey", target)
                }
                "key" => {
                    target["key"] = json!(first);
                    call("press_key", target)
                }
                _ => {
                    let out = a["out"].as_str().context("specify --out PATH")?;
                    let result = if target["pid"].is_null() {
                        call("get_desktop_state", target)?
                    } else {
                        target["include_accessibility_tree"] = json!(false);
                        call("get_window_state", target)?
                    };
                    let image = ["screenshot_png_b64", "screenshot_b64", "screenshot"]
                        .iter()
                        .find_map(|k| result[*k].as_str())
                        .context("missing screenshot")?;
                    save(out, image, false)
                }
            }
        }
        _ => bail!("unknown command {cmd}"),
    }
}
pub(super) fn run(args: &[String]) -> Result<()> {
    unsafe { libc::umask(0o077) };
    let answer = match args.first().map(String::as_str) {
        Some("_worker" | "_provision" | "_bundle") => return worker::run(args),
        Some("_peer") => {
            let mut req: Value = serde_json::from_str(&stdin(131072)?)?;
            ensure!(req.is_object(), "invalid request");
            req["origin"] = json!("peer");
            req["machine"] = json!("this-mac");
            local(&req)?
        }
        Some("_bus") if args.len() == 3 => return answer_bus(&args[1], &args[2]),
        Some("--help" | "-h") | None => {
            println!("reflex cua [--on MACHINE] [--session NAME] ls|status|request|release|handoff|stop|doctor|apps|windows|permissions|snapshot|click|type|key|screenshot|live|do|call|run|script|check|prove\nUse --observe for read-only requests. Use `do [--max-steps N] [--watch] GOAL` for bounded Tier-1 jev-fabric + gdp-wired loops.");
            return Ok(());
        }
        _ => cli(args)?,
    };
    println!("{answer}");
    Ok(())
}
