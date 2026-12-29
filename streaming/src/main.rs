// Paired connections fail over to the original transport only on exit 75.
// Never replay a remote command after an ambiguous handshake.
mod codec;
mod decode;
mod quic;
use anyhow::{ensure, Context, Result};
use std::{
    env,
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
};
fn direct(transport: &[String], command: &str) -> Result<Option<i32>> {
    let name = std::path::Path::new(&transport[0])
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let target = match name {
        "ssh" => transport.last().unwrap().clone(),
        "gcloud" if transport.len() >= 4 && transport[1] == "compute" && transport[2] == "ssh" => {
            format!("gcp-gcp_{}", transport[3])
        }
        "boat" | "instabox" if transport.len() >= 3 && transport[1] == "ssh" => {
            format!("{name}-{}", transport[2])
        }
        _ => return Ok(None),
    };
    if !regex::Regex::new(r"^[a-zA-Z0-9_][a-zA-Z0-9_.@-]{0,199}$")?.is_match(&target) {
        return Ok(None);
    }
    let root = env::var_os("REFLEX_LINK_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env::var_os("HOME").unwrap_or_default()).join(".reflex/link")
        });
    if !root.join("routes").join(format!("{target}.json")).is_file() {
        return Ok(None);
    }
    if command.starts_with("cmd /d /c") {
        return Ok(Some(1));
    }
    let Some(args) = shlex::split(command) else {
        return Ok(None);
    };
    if args.len() != 3 || args[0] != "sh" || args[1] != "-c" {
        return Ok(None);
    }
    let prefix = r#"p=$(command -v herdr-core) || p=$HOME/.local/bin/herdr-core; [ -x "$p" ] || { echo "herdr-core is not installed here" >&2; exit 127; }; "#;
    let Some(suffix) = args[2].strip_prefix(prefix) else {
        return Ok(None);
    };
    let re = regex::Regex::new(r#"^(?:HC_SESSION=([a-zA-Z0-9_.-]+) )?exec "\$p" connect$"#)?;
    let Some(parts) = re.captures(suffix) else {
        return Ok(None);
    };
    let path = env::var_os("REFLEX_LINK_BIN")
        .map(PathBuf::from)
        .unwrap_or(env::current_exe()?.with_file_name("reflex-link"));
    let mut cmd = Command::new(path);
    cmd.args(["dial", &target]);
    if let Some(session) = parts.get(1) {
        cmd.arg(session.as_str());
    }
    let code = match cmd.spawn() {
        Ok(mut child) => {
            let _signals = codec::ForwardSignals::new(&child);
            child.wait()?.code().unwrap_or(1)
        }
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
            ) =>
        {
            return Ok(None)
        }
        Err(e) => return Err(e.into()),
    };
    Ok((code != 75).then_some(code))
}
fn relay(transport: &[String], command: &str) -> Result<i32> {
    let bootstrap = r#"for p in "$HOME/.local/bin/reflex-helper" "$HOME/.local/lib/reflex/scripts/reflex-helper" "/Applications/Reflex.app/Contents/Resources/scripts/reflex-helper"; do if [ -x "$p" ]; then exec "$p" stream-encode "$1"; fi; done; printf RS2R; exec sh -c "$1""#;
    let remote = format!(
        "exec sh -c {} relay {}",
        shlex::try_quote(bootstrap)?,
        shlex::try_quote(command)?
    );
    let mut p = Command::new(&transport[0])
        .args(&transport[1..])
        .arg(remote)
        .stdout(Stdio::piped())
        .spawn()?;
    let _signals = codec::ForwardSignals::new(&p);
    let mut stream = p.stdout.take().unwrap();
    let mut tag = [0; 4];
    let result = (|| -> Result<()> {
        stream.read_exact(&mut tag)?;
        let mut out = std::io::stdout().lock();
        match &tag {
            b"RS2Z" => decode::decode(&mut stream, out)?,
            b"RS2R" => {
                let mut bytes = vec![0; codec::MAX];
                loop {
                    let n = stream.read(&mut bytes)?;
                    if n == 0 {
                        break;
                    }
                    out.write_all(&bytes[..n])?;
                    out.flush()?;
                }
            }
            _ => anyhow::bail!("missing Reflex stream handshake"),
        }
        Ok(())
    })();
    drop(stream);
    if result.is_err() {
        let _ = p.kill();
    }
    let status = p.wait()?.code().unwrap_or(1);
    result?;
    Ok(status)
}
fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let op = args.first().context("expected transport and command")?;
    match op.as_str() {
        "--quic" => quic::run(&args[1..]),
        "--encode" => codec::encode(
            std::io::stdin().lock(),
            std::io::stdout().lock(),
            args.get(1)
                .map(|s| s.parse())
                .transpose()?
                .unwrap_or(codec::MAX),
        ),
        "--encode-command" => codec::run_command(args.get(1).context("missing command")?),
        "--decode" => decode::decode(std::io::stdin().lock(), std::io::stdout().lock()),
        _ => {
            ensure!(args.len() >= 2, "expected transport and command");
            let (command, transport) = args.split_last().unwrap();
            let status = match direct(transport, command)? {
                Some(code) => code,
                None => relay(transport, command)?,
            };
            std::process::exit(status)
        }
    }
}
