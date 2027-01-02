//! One CLI for the app, local checkout and remote installations.
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::{
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
mod hud;
mod machine;
mod mailbox;
mod profile;
mod routes;
mod setup;
pub(crate) mod supervisor;
#[allow(dead_code)]
mod timing;
mod transfer;
use mailbox::{ask_home, self_id};
use setup::{send_tool, template_file_for};
use transfer::{put, send};

#[derive(Debug)]
struct Exit(i32);
impl std::fmt::Display for Exit {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "command exited with status {}", self.0)
    }
}
impl std::error::Error for Exit {}
fn home() -> PathBuf {
    PathBuf::from(env::var_os("HOME").expect("HOME"))
}
fn data_dir() -> PathBuf {
    env::var_os("REFLEX_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join("Library/Application Support/Reflex"))
}
fn dir() -> PathBuf {
    data_dir().join("boat")
}
fn settings_json() -> Value {
    fs::read(data_dir().join("settings.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null)
}
fn settings_string(key: &str) -> Option<String> {
    settings_json()[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}
fn settings_bool(key: &str) -> Option<bool> {
    settings_json()[key].as_bool()
}
fn here() -> PathBuf {
    env::var_os("REFLEX_SCRIPTS")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let dir = helper().parent().unwrap().to_owned();
            if dir.ends_with("build") && dir.join("../scripts/reflex.sh").is_file() {
                dir.join("../scripts")
            } else {
                dir
            }
        })
}
fn helper() -> PathBuf {
    env::current_exe()
        .and_then(fs::canonicalize)
        .expect("cannot resolve reflex-helper")
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Provider {
    Gcp,
    Boat,
    Instabox,
}
impl Provider {
    pub(super) const ALL: [Self; 3] = [Self::Gcp, Self::Boat, Self::Instabox];
    pub(super) fn parse(s: &str) -> Option<Self> {
        match s {
            "gcp" => Some(Self::Gcp),
            "boat" => Some(Self::Boat),
            "instabox" => Some(Self::Instabox),
            _ => None,
        }
    }
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Gcp => "gcp",
            Self::Boat => "boat",
            Self::Instabox => "instabox",
        }
    }
    pub(super) fn cli_bin(self) -> &'static str {
        match self {
            Self::Gcp => "gcloud",
            Self::Boat => "boat",
            Self::Instabox => "instabox",
        }
    }
    pub(super) fn template_filename(self) -> &'static str {
        match self {
            Self::Gcp => "template-gcp.json",
            Self::Boat => "template.json",
            Self::Instabox => "template-instabox.json",
        }
    }
}
fn provider() -> String {
    if let Ok(p) = env::var("REFLEX_PROVIDER") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    machine::default_provider().as_str().to_owned()
}
fn q(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
fn cli(args: &[&str]) -> Command {
    let mut c = Command::new(helper());
    c.arg("cli").args(args);
    c
}
fn run_cmd(c: &mut Command) -> Result<()> {
    let s = c
        .status()
        .with_context(|| format!("starting {:?}", c.get_program()))?;
    if !s.success() {
        bail!(Exit(
            s.code().unwrap_or_else(|| 128 + s.signal().unwrap_or(0))
        ))
    }
    Ok(())
}
fn output(c: &mut Command) -> Result<String> {
    let out = c
        .output()
        .with_context(|| format!("starting {:?}", c.get_program()))?;
    decode(c, &out)
}
fn decode(c: &Command, out: &std::process::Output) -> Result<String> {
    ensure!(
        out.status.success(),
        "{:?} failed ({}): {}",
        c.get_program(),
        out.status,
        String::from_utf8_lossy(&out.stderr).trim_end()
    );
    Ok(String::from_utf8(out.stdout.clone())?
        .trim_end_matches('\n')
        .to_owned())
}
fn rsh_raw(machine: &str, line: &str) -> Command {
    let mut c = if machine == "." {
        let mut c = Command::new("sh");
        c.current_dir(home());
        c
    } else {
        let mut c = Command::new("hc");
        c.args([
            "exec",
            "--on",
            machine,
            "-i",
            "--timeout",
            "600",
            "--",
            "sh",
        ]);
        c
    };
    c.args(["-c", line]);
    c
}
fn rsh(machine: &str, line: &str) -> Result<String> {
    output(rsh_raw(machine, line).stdin(Stdio::null()))
}
fn rsh_input(machine: &str, line: &str, input: &[u8]) -> Result<String> {
    let mut c = rsh_raw(machine, line);
    let mut child = c
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    std::thread::scope(|s| {
        let writer = s.spawn(move || stdin.write_all(input));
        let out = child.wait_with_output()?;
        let text = decode(&c, &out)?;
        writer.join().unwrap()?;
        Ok(text)
    })
}
fn remote_home(m: &str) -> Result<String> {
    if m == "." {
        return Ok(home().display().to_string());
    }
    let path = rsh(m, r#"printf %s "$HOME""#)?;
    ensure!(path.starts_with('/'), "invalid HOME on {m}");
    Ok(path)
}
fn connected(m: &str) -> bool {
    if m == "." {
        return true;
    }
    let Ok(s) = output(Command::new("hc").args(["machine", "ls", "--json"])) else {
        return false;
    };
    let Ok(v) = serde_json::from_str::<Value>(&s) else {
        return false;
    };
    v["machines"].as_array().is_some_and(|xs| {
        xs.iter()
            .any(|x| x["name"] == m && x["state"] == "connected")
    })
}
fn arg(a: &[String], i: usize) -> &str {
    a.get(i).map(String::as_str).unwrap_or_default()
}
pub(super) fn main(a: &[String]) -> Result<()> {
    ensure!(
        env::var_os("HOME").is_some_and(|v| !v.is_empty()),
        "missing HOME"
    );
    let mut paths = env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>();
    for name in [".ascii/bin", ".local/bin"] {
        let p = home().join(name);
        if p.is_dir() && !paths.contains(&p) {
            paths.push(p)
        }
    }
    env::set_var("PATH", env::join_paths(paths)?);
    env::set_var("INSTABOX_NO_UPDATE_CHECK", "1");
    if let Err(e) = dispatch(a) {
        if let Some(Exit(code)) = e.downcast_ref::<Exit>() {
            std::process::exit(*code)
        }
        if arg(a, 0) == "rename" && a.iter().any(|v| v == "--json") {
            println!("{}", json!({"ok":false,"error":format!("{e:#}")}));
        } else {
            eprintln!("reflex: {e:#}");
        }
        std::process::exit(1)
    }
    Ok(())
}
fn dispatch(a: &[String]) -> Result<()> {
    let cmd = arg(a, 0);
    let sub = arg(a, 1);
    let rest = a.get(1..).unwrap_or_default();
    if cmd == "help"
        && matches!(
            sub,
            "run"
                | "files"
                | "exec"
                | "move"
                | "setup"
                | "machine"
                | "lane"
                | "profile"
                | "rename"
                | "reparent"
                | "feed"
                | "post"
        )
    {
        return dispatch(&[sub.to_owned(), "--help".into()]);
    }
    if matches!(sub, "--help" | "-h") && matches!(cmd, "rename" | "reparent") {
        let usage = include_str!("help.txt")
            .lines()
            .find(|line| line.split_whitespace().next() == Some(cmd))
            .unwrap();
        println!("Usage: reflex {}", usage.trim());
        println!("Use a unique live agent name or a pane ID such as t7 or mini/t7.");
        if cmd == "rename" {
            println!("Example: reflex rename review elmo-v2.1 --on mini --json");
        }
        return Ok(());
    }
    if (matches!(sub, "--help" | "-h")
        && matches!(
            cmd,
            "run" | "files" | "exec" | "move" | "setup" | "machine" | "lane" | "profile"
        ))
        || matches!(cmd, "" | "-h" | "--help" | "help" | "--help-all")
    {
        if !matches!(cmd, "" | "-h" | "--help" | "help" | "--help-all") {
            for line in include_str!("help.txt")
                .lines()
                .filter(|l| l.split_whitespace().next() == Some(cmd))
            {
                println!("  reflex {}", line.trim());
            }
            println!("See reflex --help-all for detailed syntax.");
            return Ok(());
        }
        print!("{}", include_str!("help.txt"));
        if cmd == "--help-all" {
            print!("{}", include_str!("advanced.txt"))
        }
        return Ok(());
    }
    match cmd {
        "cua" => Err(Command::new(helper()).args(a).exec().into()),
        "hud" => hud::run(rest),
        "_cuaBus" => Err(Command::new(helper())
            .args(["cua", "_bus"])
            .args(rest)
            .exec()
            .into()),
        "link" => Err(Command::new(
            env::var_os("REFLEX_LINK_BIN")
                .map(PathBuf::from)
                .unwrap_or_else(|| here().join("reflex-link")),
        )
        .args(rest)
        .exec()
        .into()),
        "setup" if sub == "skill" => setup::skill(&a[2..]),
        "setup" if sub == "mesh" => machine::run(&["mesh".into()]),
        "setup" if matches!(sub, "install" | "template" | "snapshot" | "link") => dispatch(rest),
        "machine" if sub == "migrate-routes" => routes::run(&a[2..]),
        "machine" => machine::run(rest),
        "mesh" if sub == "sync" => machine::run(&["mesh".into()]),
        "lane" | "where" | "sync" | "fixgit" | "copy" | "list" | "bring" | "run-at" | "creds"
        | "session" => transfer::run(a),
        "rename" | "reparent" => {
            let mut args = vec!["feed".into()];
            args.extend_from_slice(a);
            profile::run(&args)
        }
        "gate" | "permissions" | "post" | "feed" | "amp" | "run" | "profile" | "keys" => {
            profile::run(a)
        }
        "bus" | "on" | "move" | "home" | "id" | "files" | "exec" => mailbox::run(a),
        "skill" if sub == "install" => setup::skill(&a[2..]),
        "install" => setup::install(),
        "template" => setup::template(rest),
        "snapshot" => setup::snapshot(rest),
        _ => bail!("unknown command {cmd} (reflex --help)"),
    }
}
