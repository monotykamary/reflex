// Explicit credential provisioning only. Never put secret values in command
// arguments, status lines, or error messages. Managed profiles renew via keys.
use super::*;
use std::os::unix::fs::PermissionsExt;
fn held(spec: &str) -> bool {
    home()
        .join(format!(".reflex/keys/profiles/{spec}.json"))
        .is_file()
}
fn available(name: &str) -> bool {
    env::split_paths(&env::var_os("PATH").unwrap_or_default()).any(|p| {
        p.join(name)
            .metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    })
}
fn import_accounts(m: &str) -> Result<bool> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("cswap.json");
    let current = Command::new("cswap")
        .args(["status", "--json"])
        .output()
        .ok()
        .and_then(|r| serde_json::from_slice::<Value>(&r.stdout).ok())
        .and_then(|v| {
            let n = &v["active"]["number"];
            n.as_u64().or_else(|| n.as_str()?.parse().ok())
        });
    if !quiet(Command::new("cswap").arg("export").arg(&file)) {
        return Ok(false);
    }
    let stage = Stage::new(m, false)?;
    write_remote(m, &file, &stage.path)?;
    let switch = current
        .map(|n| format!("cswap switch {n} </dev/null >/dev/null 2>&1 || true"))
        .unwrap_or_default();
    let script = format!(
        r#"export PATH="$HOME/.local/bin:$PATH"
command -v cswap >/dev/null || uv tool install claude-swap >/dev/null 2>&1 || exit 4
cswap import {} </dev/null >/dev/null 2>&1 || exit 1
{switch}
line='[ -f "$HOME/.reflex/cswap" ] && unset CLAUDE_CODE_OAUTH_TOKEN'
for f in .bashrc .profile .zshrc; do
 [ -f "$HOME/$f" ] || [ "$f" = .profile ] || continue
 grep -qF "$line" "$HOME/$f" 2>/dev/null || printf '%s\n' "$line" >> "$HOME/$f"
done
: > "$HOME/.reflex/cswap""#,
        q(&stage.path)
    );
    if !exists(m, &script) {
        eprintln!("cswap's accounts didn't import on {m}");
        return Ok(false);
    }
    Ok(true)
}
pub(super) fn run(m: &str, a: &[String]) -> Result<()> {
    let (mut claude, mut any) = (false, false);
    for flag in a {
        match flag.as_str() {
            "--claude" => claude = true,
            "--any" => any = true,
            _ => bail!("creds: unknown {flag}"),
        }
    }
    ensure!(
        !m.is_empty() && !m.starts_with('-') && !m.contains(['/', '\n', '\r']),
        "invalid destination machine"
    );
    let owned = dir().join("machines").join(m).is_file();
    ensure!(
        owned || any,
        "{m} isn't a machine Reflex made: pass --any once the user says to copy their logins there"
    );
    let service = if owned {
        machine::sandbox_info(m)?.0
    } else {
        provider()
    };
    let cswap = owned && available("cswap");
    if owned && service == "instabox" && !cswap {
        claude = true
    }
    let rh = remote_home(m)?;
    let template = if service == provider() {
        template_file()
    } else {
        dir().join(if service == "instabox" {
            "template-instabox.json"
        } else {
            "template.json"
        })
    };
    let manifest = fs::read(template)
        .ok()
        .and_then(|s| serde_json::from_slice::<Value>(&s).ok())
        .unwrap_or_default();
    let mut copied = vec![];
    let mut pushed = vec![];
    let defaults = [
        ".pi/agent/auth.json",
        ".codex/auth.json",
        ".mcporter/credentials.json",
    ];
    let extra = manifest["manifest"]["secrets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str()?.strip_prefix("~/"));
    // Mark before transfer, including partial failures. A credential-bearing disk
    // must not be selected for forking or template capture.
    input(
        m,
        r#"umask 077; mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/creds""#,
        b"in progress\n",
    )?;
    for rel in defaults.into_iter().chain(extra) {
        relative(rel)?;
        match rel {
            ".pi/agent/auth.json" if held("pi") || held("pi-fabric") => {
                for name in ["pi", "pi-fabric"] {
                    if held(name) {
                        pushed.push(name)
                    }
                }
                continue;
            }
            ".codex/auth.json" if held("codex") => {
                pushed.push("codex");
                continue;
            }
            _ => {}
        }
        let file = home().join(rel);
        if file.is_file() {
            put(m, &file, rel)?
        } else if file.is_dir() {
            let archive = NamedTempFile::new()?;
            let folder = file.parent().context("missing credential folder")?;
            let name = txt(file
                .file_name()
                .context("missing credential folder")?
                .as_ref())?;
            pull(
                ".",
                &format!(
                    "cd {} && COPYFILE_DISABLE=1 tar {TAR_FLAGS} -cf - -- {}",
                    q(txt(folder)?),
                    q(name)
                ),
                archive.path(),
            )?;
            let parent = Path::new(rel).parent().context("invalid folder")?;
            unpack(
                m,
                archive.path(),
                &format!("{rh}/{}", parent.display()),
                true,
            )?;
        } else {
            continue;
        }
        copied.push(rel.to_owned());
    }
    let boat = home().join("Library/Application Support/ascii/boat/config.json");
    if owned && boat.is_file() {
        rsh(
            m,
            r#"c="$HOME/.config/ascii/boat"; if [ -f "$c/config.json" ] && [ ! -f "$c/sandbox.json" ]; then cp -p "$c/config.json" "$c/sandbox.json"; fi"#,
        )?;
        let rel = ".config/ascii/boat/config.json";
        put(m, &boat, rel)?;
        copied.push(rel.into());
    }
    if cswap && import_accounts(m)? {
        copied.push("cswap".into());
    }
    let mc = ".mcporter/mcporter.json";
    if home().join(mc).is_file() {
        let mut tmp = NamedTempFile::new()?;
        let config = fs::read_to_string(home().join(mc))?
            .replace(&format!("{}/", home().display()), &format!("{rh}/"));
        tmp.write_all(config.as_bytes())?;
        put(m, tmp.path(), mc)?;
        copied.push(mc.into());
    }
    if claude && held("claude") {
        claude = false;
        pushed.push("claude");
    }
    if !pushed.is_empty() {
        profile::keys_send(m)?;
        let names = pushed.join(" ");
        if !quiet(Command::new("reflex-keys").args(["tick", "--quiet"])) {
            eprintln!("reflex-keys couldn't push {names} to {m} yet; its next run will")
        }
        copied.push(format!("(held: {names})"));
    }
    if claude {
        let tmp = NamedTempFile::new()?;
        let readable = Command::new("security")
            .args([
                "find-generic-password",
                "-s",
                "Claude Code-credentials",
                "-w",
            ])
            .stdout(tmp.reopen()?)
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if readable {
            let rel = ".claude/.credentials.json";
            put(m, tmp.path(), rel)?;
            copied.push(rel.into());
        } else {
            eprintln!("Claude's login isn't readable from the Keychain: claude there uses boat's")
        }
    }
    input(
        m,
        r#"cat > "$HOME/.reflex/creds""#,
        format!("{}\n", copied.join("\n")).as_bytes(),
    )?;
    println!(
        "copied: {}",
        if copied.is_empty() {
            "nothing".into()
        } else {
            copied.join(" ")
        }
    );
    Ok(())
}
