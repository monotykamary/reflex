// Small, portable entry point for harness hooks and permission-log queries.
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{
        fs::{DirBuilderExt, OpenOptionsExt},
        net::UnixStream,
    },
    path::{Path, PathBuf},
    thread::sleep,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
#[path = "../../streaming/src/codec.rs"]
mod codec;
#[path = "cua.rs"]
mod cua;
mod feed_write;
mod hooks;
mod install;
mod log;
mod poll;

pub(crate) fn home() -> Result<PathBuf> {
    let h = PathBuf::from(env::var_os("HOME").context("missing HOME")?);
    ensure!(h.is_absolute(), "expected an absolute HOME");
    if let Some(base) = h.ancestors().nth(5) {
        if h.file_name().is_some_and(|n| n == "home")
            && h.ancestors().nth(3) == Some(base.join(".reflex/profiles").as_path())
        {
            return Ok(base.to_owned());
        }
    }
    Ok(h)
}
pub(crate) fn path(key: &str, default: PathBuf) -> PathBuf {
    env::var_os(key)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or(default)
}
pub(crate) fn data() -> Result<PathBuf> {
    Ok(path(
        "REFLEX_DATA",
        home()?.join("Library/Application Support/Reflex"),
    ))
}
fn socket() -> Result<PathBuf> {
    Ok(path("REFLEX_GATE_SOCKET", data()?.join("gate.sock")))
}
fn bridge() -> Result<PathBuf> {
    Ok(path("REFLEX_GATE_BRIDGE", home()?.join(".reflex/gate")))
}
pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub(crate) fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}
pub(crate) fn pane() -> String {
    ["HC_TERMINAL_ID", "HERDR_PANE_ID"]
        .iter()
        .filter_map(|k| env::var(k).ok())
        .find(|v| !v.is_empty())
        .unwrap_or_default()
}
pub(crate) fn mkdir(dir: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    Ok(())
}
pub(crate) fn atomic(p: &Path, text: &[u8]) -> Result<()> {
    let dir = p.parent().context("missing parent directory")?;
    mkdir(dir)?;
    let temp = dir.join(format!(".{}.tmp", Uuid::new_v4()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)?;
    let result = file.write_all(text).and_then(|_| fs::rename(&temp, p));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    Ok(result?)
}
pub(crate) fn read(p: &Path, limit: u64) -> Result<Value> {
    let f = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(p)?;
    let meta = f.metadata()?;
    ensure!(
        meta.is_file() && meta.len() <= limit,
        "invalid {} file",
        p.display()
    );
    Ok(serde_json::from_reader(f.take(limit + 1))?)
}
pub(crate) fn request(p: &Path, body: &Value, timeout: Duration, limit: u64) -> Result<Value> {
    let mut socket = UnixStream::connect(p)?;
    socket.set_read_timeout(Some(timeout))?;
    socket.set_write_timeout(Some(timeout))?;
    socket.write_all(format!("{body}\n").as_bytes())?;
    let mut buf = Vec::new();
    BufReader::new(socket.take(limit + 1)).read_until(b'\n', &mut buf)?;
    ensure!(buf.len() as u64 <= limit, "response too large");
    Ok(serde_json::from_slice(&buf)?)
}
pub fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("stream-encode") => codec::run_command(args.get(1).context("missing command")?),
        Some("gate-poll") => poll::run(&args[1..]),
        Some("cua") => cua::run(&args[1..]),
        Some("gate") => match args.get(1).map(String::as_str) {
            Some(sub @ ("install" | "uninstall" | "status")) => install::run(sub, &args[2..]),
            Some(sub @ ("log" | "list" | "deferred" | "state")) => log::run(sub, &args[2..]),
            Some(kind @ ("amp" | "claude" | "codex" | "agy")) => {
                // Hooks must never block unmanaged terminals or turn failures into approvals.
                if !pane().is_empty() {
                    if let Ok(Some(reply)) = hooks::run(kind, &args[2..]) {
                        println!("{reply}")
                    }
                }
                Ok(())
            }
            _ => bail!("usage: reflex gate install|uninstall|status|log|deferred|state"),
        },
        _ => bail!("expected gate, gate-poll or cua"),
    }
}
