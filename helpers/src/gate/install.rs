use super::*;
use std::os::unix::fs::symlink;

fn roots(home: &Path, kind: &str, base: &str, profile: &str) -> Vec<PathBuf> {
    let mut roots = vec![home.join(base)];
    if let Ok(entries) = fs::read_dir(home.join(".reflex/profiles").join(kind)) {
        for e in entries.flatten() {
            let p = e.path().join(profile);
            if p.is_dir() && !p.is_symlink() {
                roots.push(p)
            }
        }
    }
    roots
}
fn ours(group: &Value, kind: &str) -> bool {
    group["hooks"].as_array().into_iter().flatten().any(|v| {
        let command = s(v, "command");
        command.contains(&format!("reflex-gate {kind}"))
            || command.contains(&format!("reflex-gate' {kind}"))
    })
}
fn json_hook(p: &Path, kind: &str, cmd: &str, sub: &str, legacy: bool) -> Result<bool> {
    if p.is_symlink() || p.parent().is_some_and(Path::is_symlink) {
        return Ok(false);
    }
    if !p.exists() && sub != "install" {
        return Ok(false);
    }
    let mut root = if p.exists() {
        read(p, 16 << 20)?
    } else {
        json!({})
    };
    ensure!(root.is_object(), "invalid settings in {}", p.display());
    let original = root.clone();
    let install = sub == "install";
    let handler = |pre: bool| json!({"type":"command","command":format!("{cmd} {kind}{}",if pre{" --pre"}else{""}),"timeout":20});
    let entry = |matcher: &str, pre: bool| json!({"matcher":matcher,"hooks":[handler(pre)]});
    let mut present = false;
    if kind == "agy" {
        // Antigravity only uses matcher groups for tool events. Flat handler
        // arrays are required for PreInvocation and Stop; nested groups
        // invalidate the entire named hook, including PreToolUse.
        let expected = json!({
            "enabled": true,
            "PreInvocation": [handler(false)],
            "PreToolUse": [entry("run_command|read_file|write_file|edit_file|view_file", false)],
            "Stop": [handler(false)]
        });
        if install {
            root["reflex-gate"] = expected.clone();
        } else if sub == "uninstall" {
            root.as_object_mut().unwrap().remove("reflex-gate");
        }
        present = root["reflex-gate"] == expected;
    } else {
        if root.get("hooks").is_none() && install {
            root["hooks"] = json!({})
        }
        if let Some(hooks) = root.get_mut("hooks") {
            let h = hooks.as_object_mut().context("hooks must be an object")?;
            for event in [
                "PermissionRequest",
                "PermissionDenied",
                "PreToolUse",
                "PostToolUse",
                "Stop",
            ] {
                let supported = if kind == "codex" {
                    matches!(event, "PermissionRequest" | "PostToolUse" | "Stop")
                } else {
                    event != "PostToolUse"
                };
                if !supported {
                    continue;
                }
                if !h.contains_key(event) && !install {
                    continue;
                }
                let list = h
                    .entry(event)
                    .or_insert(json!([]))
                    .as_array_mut()
                    .context("expected hook groups")?;
                if sub != "status" {
                    list.retain(|g| !ours(g, kind))
                }
                if install {
                    let pre = event == "PreToolUse";
                    list.push(entry(if pre{"Bash|Edit|Write|MultiEdit|NotebookEdit|WebFetch|Agent|SendMessage|mcp__.*"}else{""},pre))
                }
                present |= list.iter().any(|g| ours(g, kind));
                if list.is_empty() && sub == "uninstall" {
                    h.remove(event);
                }
            }
            if h.is_empty() && sub == "uninstall" {
                root.as_object_mut().unwrap().remove("hooks");
            }
        }
    }
    if original != root {
        if legacy && root.as_object().unwrap().is_empty() {
            fs::remove_file(p)?
        } else {
            atomic(
                p,
                format!("{}\n", serde_json::to_string_pretty(&root)?).as_bytes(),
            )?
        }
    }
    Ok(present)
}
pub(super) fn run(sub: &str, args: &[String]) -> Result<()> {
    let home = home()?;
    let bin = home.join(".local/bin/reflex-gate");
    let here = env::var_os("REFLEX_GATE_SCRIPTS")
        .map(PathBuf::from)
        .unwrap_or(env::current_exe()?.parent().unwrap().to_owned());
    let cmd = bin.to_string_lossy();
    let cmd = if cmd
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._/-".contains(c))
    {
        cmd.into_owned()
    } else {
        format!("'{}'", cmd.replace('\'', "'\"'\"'"))
    };
    if sub == "install" {
        mkdir(bin.parent().unwrap())?;
        let script = here.join("reflex-gate.sh").canonicalize()?;
        if bin.is_symlink() {
            fs::remove_file(&bin)?
        }
        if !bin.exists() {
            symlink(script, &bin)?
        } else {
            ensure!(
                bin.canonicalize()? == script,
                "refusing to replace {}",
                bin.display()
            )
        }
    }
    let mut status = json!({});
    for (kind, dir, profile, file) in [
        ("agy", ".gemini", "home/.gemini", "config/hooks.json"),
        ("claude", ".claude", "claude", "settings.json"),
        ("codex", ".codex", "codex", "hooks.json"),
        ("pi", ".pi/agent", "pi", "extensions/reflex-gate.ts"),
        (
            "opencode",
            ".config/opencode",
            "home/.config",
            "plugins/reflex-gate.ts",
        ),
        ("amp", ".config/amp", "", "plugins/reflex.ts"),
    ] {
        let selected = args.iter().all(|a| a.starts_with('-'))
            || args
                .iter()
                .any(|a| a == kind || kind == "pi" && a == "pi-fabric");
        if selected && sub == "install" && matches!(kind, "amp" | "opencode" | "pi") {
            atomic(
                &home.join(".local/lib/reflex/turn.mjs"),
                include_bytes!("../../../integrations/turn.mjs"),
            )?;
        }
        let action = if selected { sub } else { "status" };
        let mut bases = roots(&home, kind, dir, profile);
        if kind == "pi" {
            bases.extend(
                roots(&home, "pi-fabric", dir, "pi-fabric")
                    .into_iter()
                    .skip(1),
            )
        }
        if kind == "amp" {
            bases = vec![path("XDG_CONFIG_HOME", home.join(".config")).join("amp")]
        }
        for (i, base) in bases.into_iter().enumerate() {
            let base = if i > 0 && kind == "opencode" {
                base.join("opencode")
            } else {
                base
            };
            let dest = base.join(file);
            let present = if matches!(kind, "agy" | "claude" | "codex") {
                if kind == "agy" && action != "status" {
                    json_hook(
                        &base.join("antigravity-cli/hooks.json"),
                        kind,
                        &cmd,
                        "uninstall",
                        true,
                    )?;
                }
                json_hook(&dest, kind, &cmd, action, false)?
            } else {
                if base.is_symlink()
                    || dest.is_symlink()
                    || dest.parent().is_some_and(Path::is_symlink)
                {
                    continue;
                }
                let source = format!(
                    "{kind}/{}",
                    if kind == "amp" {
                        "reflex.ts"
                    } else {
                        "reflex-gate.ts"
                    }
                );
                let ours = kind != "amp"
                    || !dest.exists()
                    || fs::read_to_string(&dest)?.starts_with("// Amp system plugin. Only track");
                if action == "install" {
                    ensure!(ours, "refusing to replace unrelated plugin");
                    if let Some(src) = [here.join("../integrations"), here.join("..")]
                        .iter()
                        .map(|root| root.join(&source))
                        .find(|p| p.is_file())
                    {
                        atomic(&dest, &fs::read(src)?)?;
                        if kind == "amp" {
                            let hook = home.join(".local/lib/reflex/amp/reflex-gate.sh");
                            mkdir(hook.parent().unwrap())?;
                            if hook.exists() && !hook.is_symlink() {
                                let body = fs::read_to_string(&hook)?;
                                ensure!(
                                    body.starts_with("#!/bin/sh\n# Reflex permission gate")
                                        || body == fs::read_to_string(here.join("reflex-gate.sh"))?,
                                    "refusing to replace unrelated Amp hook"
                                )
                            }
                            // Keep the Amp adapter independently replaceable. A caller
                            // writing to it must never follow a link into the app bundle.
                            use std::os::unix::fs::PermissionsExt;
                            let launcher=format!("#!/bin/sh\n# Reflex permission gate Amp adapter\nexec {cmd} \"$@\"\n");
                            atomic(&hook, launcher.as_bytes())?;
                            fs::set_permissions(hook, fs::Permissions::from_mode(0o700))?;
                        }
                    }
                } else if action == "uninstall" && ours && dest.is_file() {
                    fs::remove_file(&dest)?
                }
                dest.is_file()
            };
            if i == 0 {
                status[kind] = if kind == "codex" {
                    json!(if present { "hook" } else { "tui" })
                } else {
                    json!(present)
                }
            }
        }
    }
    if args.iter().any(|s| s == "--json") {
        println!("{status}")
    } else {
        for (k, v) in status.as_object().unwrap() {
            println!(
                "{k}: {}",
                v.as_str().unwrap_or(if v == true {
                    "installed"
                } else {
                    "not installed"
                })
            )
        }
    }
    Ok(())
}
