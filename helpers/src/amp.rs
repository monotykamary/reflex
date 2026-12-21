//! Amp imports always use private visibility. Upload requires a destination.
use anyhow::{bail, ensure, Context, Result};
use regex::Regex;
use std::{
    env,
    fs::{self, OpenOptions},
    io::{Seek, Write},
    os::unix::{fs::OpenOptionsExt, process::CommandExt},
    path::PathBuf,
    process::{Command, Stdio},
};
pub fn run(args: &[String]) -> Result<()> {
    let Some((action, rest)) = args.split_first() else {
        bail!("amp run | orb | follow | import")
    };
    let mut cmd = Command::new("amp");
    match action.as_str() {
        "run" => {
            if !env::var("REFLEX_HARNESS_PROFILE").is_ok_and(|p| p.starts_with("amp[")) {
                cmd.env("REFLEX_HARNESS_PROFILE", "amp[]");
            }
            let args = if let [args @ .., flag, text] = rest {
                if flag == "--reflex-prompt" {
                    let path = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
                    let mut input = OpenOptions::new()
                        .mode(0o600)
                        .read(true)
                        .write(true)
                        .create_new(true)
                        .open(&path)?;
                    fs::remove_file(path)?;
                    input.write_all(text.as_bytes())?;
                    input.rewind()?;
                    cmd.stdin(input);
                    args
                } else {
                    rest
                }
            } else {
                rest
            };
            if args
                .iter()
                .any(|s| matches!(s.as_str(), "-x" | "-ox" | "--execute"))
            {
                if !args.iter().any(|s| s == "--plugin-ready-timeout") {
                    cmd.args(["--plugin-ready-timeout", "10"]);
                }
                if !args.iter().any(|s| s == "--no-archive-after-execute") {
                    cmd.arg("--no-archive-after-execute");
                }
            }
            cmd.args(args);
        }
        "import" => {
            let [spec, id, extra @ ..] = rest else {
                bail!("amp import SPEC ID [--upload-to EMAIL]")
            };
            let re =
                Regex::new(r"^(claude|codex|pi|agy|opencode)(?:\[([a-z0-9_-][a-z0-9._-]*)\])?$")?;
            let parts = re.captures(spec).context("expected a supported source")?;
            ensure!(
                Regex::new("^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")?.is_match(id),
                "expected a session ID"
            );
            let kind = &parts[1];
            cmd.args([
                "threads",
                "import",
                if kind == "agy" { "antigravity" } else { kind },
                id,
                "--visibility",
                "private",
            ]);
            if let Some(profile) = parts.get(2) {
                let home = PathBuf::from(env::var_os("HOME").context("missing HOME")?);
                let root = home
                    .join(".reflex/profiles")
                    .join(kind)
                    .join(profile.as_str());
                let dir = root.join(match kind {
                    "agy" => "home/.gemini/antigravity-cli/brain",
                    "claude" => "claude",
                    "codex" => "codex/sessions",
                    "pi" => "pi/sessions",
                    _ => "home/.local/share/opencode",
                });
                ensure!(dir.is_dir(), "profile data missing: {}", dir.display());
                if kind == "agy" {
                    for (k, p) in [
                        ("XDG_DATA_HOME", ".local/share"),
                        ("XDG_CONFIG_HOME", ".config"),
                        ("XDG_CACHE_HOME", ".cache"),
                    ] {
                        if env::var_os(k).is_none() {
                            cmd.env(k, home.join(p));
                        }
                    }
                    cmd.env("HOME", root.join("home"));
                } else {
                    cmd.arg(format!("--{kind}-dir")).arg(dir);
                }
            }
            match extra {
                [] => {
                    cmd.arg("--dry-run");
                }
                [flag, email]
                    if flag == "--upload-to"
                        && Regex::new(r"^[^@\s-][^@\s]*@[^@\s]+$")?.is_match(email) =>
                {
                    cmd.arg("--expect-user-email").arg(email);
                }
                _ => bail!("provide the destination Amp email with --upload-to EMAIL"),
            }
        }
        "orb" | "follow" => {
            let [target, prompt] = rest else {
                bail!("expected a target and prompt")
            };
            ensure!(
                rest.iter().all(|s| !s.is_empty() && !s.starts_with('-')),
                "invalid target or prompt"
            );
            if action == "follow" {
                ensure!(
                    Regex::new("^T-[a-fA-F0-9-]+$")?.is_match(target),
                    "expected one Amp thread ID"
                );
                cmd.args(["threads", "continue", target]);
            } else {
                cmd.args(["--visibility", "private", "--project", target]);
            }
            cmd.stdin(Stdio::null())
                .args(["--no-archive-after-execute", "-ox", prompt]);
        }
        _ => bail!("amp run | orb | follow | import"),
    }
    Err(cmd.exec().into())
}
