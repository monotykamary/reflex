use super::*;
const LABEL: &str = "dev.reflex.keys";

pub(in crate::cli) fn keys_bin() -> Result<PathBuf> {
    for name in ["reflex-keys", "../reflex-keys", "../build/reflex-keys"] {
        let p = here().join(name);
        if executable(&p) {
            return Ok(p.canonicalize()?);
        }
    }
    bail!("no reflex-keys here (scripts/build-app.sh builds it)")
}
fn install_keys() -> Result<()> {
    ensure!(
        mac(),
        "keys install: a Mac's (a box gets it with skill install --on)"
    );
    let src = keys_bin()?;
    let path = home().join(".local/bin/reflex-keys");
    mkdir(path.parent().unwrap())?;
    mkdir(&home().join(".reflex/keys"))?;
    let tmp = tempfile::tempdir_in(path.parent().unwrap())?;
    let staged = tmp.path().join("keys");
    symlink(src, &staged)?;
    fs::rename(staged, path)?;
    let plist = home().join(format!("Library/LaunchAgents/{LABEL}.plist"));
    let h = home()
        .display()
        .to_string()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key><array><string>{h}/.local/bin/reflex-keys</string><string>watch</string><string>--quiet</string></array>
  <key>EnvironmentVariables</key><dict><key>HOME</key><string>{h}</string><key>PATH</key><string>{h}/.local/bin:{h}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>{h}/.reflex/keys/watch.err</string>
</dict>
</plist>
"#
    );
    let domain = format!("gui/{}", output(Command::new("id").arg("-u"))?);
    let service = format!("{domain}/{LABEL}");
    let quiet = |args: &[&str]| {
        Command::new("launchctl")
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    if fs::read_to_string(&plist).is_ok_and(|s| s == xml) && quiet(&["print", &service]) {
        quiet(&["kickstart", "-k", &service]);
    } else {
        atomic(&plist, xml.as_bytes())?;
        quiet(&["bootout", &service]);
        run_cmd(
            Command::new("launchctl")
                .args(["bootstrap", &domain])
                .arg(plist),
        )?;
    }
    println!("reflex-keys: ~/.local/bin/reflex-keys, running as {LABEL}");
    Ok(())
}
pub(in crate::cli) fn keys_send(machine: &str) -> Result<()> {
    if rsh(
        machine,
        r#"[ -L "$HOME/.local/bin/reflex-keys" ] && [ "$(uname)" = Darwin ]"#,
    )
    .is_err()
    {
        if let Err(e) = send_tool(machine, "reflex-keys", ".local/bin/reflex-keys") {
            eprintln!("couldn't install reflex-keys on {machine}: {e}");
        }
    }
    Ok(())
}
pub(super) fn keys(a: &[String]) -> Result<()> {
    match arg(a, 0) {
        "install" => install_keys(),
        "send" => {
            ensure!(a.len() == 2, "keys send MACHINE");
            keys_send(&a[1])
        }
        _ => {
            let bin = env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .map(|p| p.join("reflex-keys"))
                .find(|p| executable(p))
                .map(Ok)
                .unwrap_or_else(keys_bin)?;
            execute(Command::new(bin).args(a))
        }
    }
}
pub(in crate::cli) fn gate_send(machine: &str, a: &[String]) -> Result<()> {
    let launcher = here().join("reflex-gate.sh");
    if !executable(&launcher) {
        return Ok(());
    }
    if matches!(arg(a, 0), "install" | "") {
        if rsh(machine,r#"[ -L "$HOME/.local/bin/reflex-gate" ] && [ "$(uname)" = Darwin ] && readlink "$HOME/.local/bin/reflex-gate" | grep -qF "/Reflex.app/""#).is_ok(){return Ok(())}
        send_tool(
            machine,
            "reflex-helper",
            ".local/lib/reflex/scripts/reflex-helper",
        )?;
        put(
            machine,
            &launcher,
            ".local/lib/reflex/scripts/reflex-gate.sh",
        )?;
        for name in [
            "amp/reflex.ts",
            "pi/reflex-gate.ts",
            "opencode/reflex-gate.ts",
        ] {
            let src = here().join("../integrations").join(name);
            if src.is_file() {
                put(
                    machine,
                    &src,
                    &format!(".local/lib/reflex/integrations/{name}"),
                )?;
            }
        }
        rsh(
            machine,
            r#"chmod 755 "$HOME/.local/lib/reflex/scripts/reflex-gate.sh""#,
        )?;
    }
    if a.is_empty() {
        return Ok(());
    }
    let args = a.iter().map(|s| q(s)).collect::<Vec<_>>().join(" ");
    let script = format!(
        r#"for tool in "$HOME/.local/lib/reflex/scripts/reflex-gate.sh" "$HOME/.local/bin/reflex-gate"; do
        if [ -x "$tool" ]; then exec "$tool" {args}; fi
    done
    echo {} >&2; exit 1"#,
        q(&format!("reflex-gate not installed on {machine}"))
    );
    run_cmd(&mut rsh_raw(machine, &script))
}
pub(super) fn gate(args: &[String]) -> Result<()> {
    let mut a = args.to_vec();
    let install = matches!(arg(args, 0), "install" | "uninstall" | "status");
    if install {
        let mut machine = String::new();
        let mut i = 1;
        while i + 1 < a.len() {
            if a[i] == "--on" {
                machine = a.remove(i + 1);
                a.remove(i);
            } else {
                i += 1;
            }
        }
        if !machine.is_empty() {
            return gate_send(&machine, &a);
        }
    }
    let local = here().join("reflex-gate.sh");
    let fallback = home().join(".local/lib/reflex/scripts/reflex-gate.sh");
    if executable(&local) {
        return execute(Command::new(local).args(a));
    }
    if install && executable(&fallback) {
        return execute(Command::new(fallback).args(a));
    }
    ensure!(
        matches!(arg(&a, 0), "log" | "list" | "deferred" | "state"),
        "reflex-gate.sh isn't on this machine (use 'reflex gate log|deferred|state')"
    );
    ask_home("gate_log", 30, &[], &a)
}
pub(super) fn feed(a: &[String]) -> Result<()> {
    let socket = crate::gate::path("REFLEX_FEED_SOCKET", crate::gate::data()?.join("feed.sock"));
    if socket.metadata().is_ok_and(|m| m.file_type().is_socket())
        || matches!(arg(a, 1), "--help" | "-h")
    {
        return crate::feed::run(a);
    }
    if a[0] == "post" {
        let mut args = vec![
            "post".into(),
            "--cwd".into(),
            env::current_dir()?.display().to_string(),
        ];
        args.extend_from_slice(&a[1..]);
        ask_home("feed", 30, &[], &args)
    } else {
        ask_home("feed", 30, &[], a)
    }
}
