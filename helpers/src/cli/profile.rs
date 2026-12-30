//! Harness profiles select login and session directories. They don't sandbox
//! code. All environment changes are applied only to the launched program.
use super::*;
use std::io::{self, IsTerminal};
use std::os::unix::{
    fs::{symlink, DirBuilderExt, FileTypeExt, PermissionsExt},
    process::CommandExt,
};
mod files;
mod platform;
mod tools;
use files::{adopted, atomic, default_name, dirs, mkdir, profiles};
pub(super) use tools::{gate_send, keys_bin, keys_send};

fn var(name: &str) -> String {
    env::var(name).unwrap_or_default()
}
fn mac() -> bool {
    output(&mut Command::new("uname")).is_ok_and(|s| s.trim() == "Darwin")
}
fn execute(c: &mut Command) -> Result<()> {
    Err(c.exec()).with_context(|| format!("couldn't run {}", c.get_program().to_string_lossy()))
}
fn executable(p: &Path) -> bool {
    p.metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

struct Profile {
    harness: String,
    name: String,
    path: PathBuf,
}
const RESUME_CONFLICT_EXIT: i32 = 75;

enum ClaimError {
    Busy(anyhow::Error),
    Other(anyhow::Error),
}

// Independent daemons can both observe a vacant sandbox. Take the final
// claim on the execution host. The OS releases it on exit, even after a crash.
fn claim_resume(dir: &Path, harness: &str, session: &str) -> std::result::Result<fs::File, ClaimError> {
    use sha2::{Digest, Sha256};
    use std::os::unix::fs::OpenOptionsExt;
    mkdir(dir).map_err(ClaimError::Other)?;
    let key = Sha256::digest(format!("{harness}/{}", crate::identity::id(session)));
    let fd = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join(format!("{key:x}")))
        .map_err(|e| ClaimError::Other(e.into()))?;
    fd.try_lock()
        .context("session already resuming or active on this machine")
        .map_err(ClaimError::Busy)?;
    Ok(fd)
}

fn should_label_pane(label_pane: bool, existing_profile: &str, terminal_id: &str) -> bool {
    label_pane && existing_profile.is_empty() && !terminal_id.is_empty()
}

#[test]
fn concurrent_resumes_share_a_host_claim() -> Result<()> {
    let d = tempfile::tempdir()?;
    let first = claim_resume(d.path(), "amp", "T-abc").ok().unwrap();
    assert!(matches!(
        claim_resume(d.path(), "amp", "T-abc"),
        Err(ClaimError::Busy(_))
    ));
    assert!(claim_resume(d.path(), "amp", "T-def").is_ok());
    drop(first);
    assert!(claim_resume(d.path(), "amp", "T-abc").is_ok());
    let _pi = claim_resume(d.path(), "pi", "time_abc.jsonl").ok().unwrap();
    assert!(matches!(
        claim_resume(d.path(), "pi", "abc"),
        Err(ClaimError::Busy(_))
    ));
    Ok(())
}

#[test]
fn nested_or_non_launch_profile_does_not_relabel_pane() {
    assert!(should_label_pane(true, "", "t6g"));
    // Nested harness invocation (e.g. `reflex amp run` inside `agy[mono]`) must not clobber pane label.
    assert!(!should_label_pane(true, "agy[mono]", "t6g"));
    assert!(!should_label_pane(true, "agy[]", "t6g"));
    // Transient `profile exec` / `profile login` must not clobber pane label.
    assert!(!should_label_pane(false, "", "t6g"));
    assert!(!should_label_pane(true, "", ""));
}

impl Profile {
    fn parse(spec: &str) -> Result<Self> {
        let (h, explicit) = match spec.strip_suffix(']').and_then(|v| v.split_once('[')) {
            Some((h, n)) => (h, Some(n)),
            None => (spec, None),
        };
        ensure!(
            crate::capabilities::HARNESSES.contains(&h),
            "profile: no harness {h} ({})",
            crate::capabilities::HARNESSES.join(", ")
        );
        let mut name = explicit
            .map(str::to_owned)
            .unwrap_or_else(|| default_name(h));
        if name.is_empty() {
            name = adopted(h)
        }
        ensure!(
            !name.starts_with('.')
                && name
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c)),
            "profile: a name is lowercase letters, digits, '.', '_' or '-'"
        );
        let path = profiles().join(h).join(&name);
        Ok(Self {
            harness: h.to_owned(),
            name,
            path,
        })
    }
    fn label(&self) -> String {
        format!("{}[{}]", self.harness, self.name)
    }
    fn exec(&self, cmd: &mut Command, label_pane: bool) -> Result<()> {
        self.prepare(cmd)?;
        let id = var("HC_TERMINAL_ID");
        if should_label_pane(label_pane, &var("REFLEX_HARNESS_PROFILE"), &id)
            && io::stdin().is_terminal()
            && io::stdout().is_terminal()
        {
            let _ = Command::new("hc")
                .arg("label")
                .arg(id)
                .arg(format!("reflex.profile={}", self.name))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
        }
        let session = var("REFLEX_RESUME_ID");
        if !session.is_empty() {
            use std::os::unix::process::ExitStatusExt;
            let _claim = match claim_resume(&home().join(".reflex/resume"), &self.harness, &session)
            {
                Ok(claim) => claim,
                Err(ClaimError::Busy(err)) => {
                    eprintln!("reflex: {err:#}");
                    std::process::exit(RESUME_CONFLICT_EXIT);
                }
                Err(ClaimError::Other(err)) => return Err(err),
            };
            let status = cmd.env_remove("REFLEX_RESUME_ID").status()?;
            std::process::exit(
                status
                    .code()
                    .unwrap_or_else(|| 128 + status.signal().unwrap_or(1)),
            )
        }
        execute(cmd)
    }
    fn login(&self, args: &[String]) -> Result<()> {
        let mut cmd = Command::new(&self.harness);
        match self.harness.as_str() {
            "claude" | "opencode" => {
                cmd.args(["auth", "login"]);
            }
            "pi" | "pi-fabric" => {
                let provider=args.first().filter(|s|!s.is_empty()&&!s.starts_with('-')).with_context(||format!("profile login {} PROVIDER (anthropic, openai-codex, github-copilot...)",self.label()))?;
                cmd.args(["auth", "login", provider]);
            }
            "codex" => {
                cmd.arg("login");
                if !var("SSH_CONNECTION").is_empty() || !mac() {
                    cmd.arg("--device-auth");
                }
            }
            _ => {
                cmd.arg("login");
            }
        }
        self.exec(&mut cmd, false)
    }
    fn launch(&self, args: &[String]) -> Result<()> {
        let mut cmd = Command::new(&self.harness);
        if self.harness == "codex" {
            if args.first().is_some_and(|v| v == "app")
                && !self.name.is_empty()
                && mac()
                && !matches!(args.get(1).map(String::as_str), Some("-h" | "--help"))
            {
                self.prepare(&mut cmd)?;
                return self.codex_app(&args[1..]);
            }
            if (!var("HC_TERMINAL_ID").is_empty() || !var("HERDR_PANE_ID").is_empty())
                && local_tui(args)
                && Command::new("codex")
                    .arg("--help")
                    .output()
                    .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains("--no-daemon"))
            {
                cmd.arg("--no-daemon");
            }
        }
        if self.harness == "amp" {
            cmd = Command::new(helper());
            cmd.args(["amp", "run"]);
        }
        self.exec(cmd.args(args), true)
    }
}

// Only local interactive Codex sessions should inherit the pane through hooks.
// A value consumed by a flag isn't a subcommand, even if it looks like one.
fn local_tui(args: &[String]) -> bool {
    let mut positional = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--remote" | "--no-daemon" | "-h" | "--help" | "-V" | "--version" => return false,
            _ if arg.starts_with("--remote=") => return false,
            "-c" | "-m" | "-p" | "-C" | "-a" | "-s" | "-i" | "--config" | "--model"
            | "--profile" | "--cd" | "--ask-for-approval" | "--sandbox" | "--image"
            | "--add-dir" | "--enable" | "--disable" => {
                iter.next();
            }
            "--" => break,
            _ if arg.starts_with('-') => (),
            "exec" | "e" | "app" | "app-server" | "remote-control" | "login" | "logout" | "mcp"
            | "mcp-server" | "review" | "help" | "features" | "cloud" | "sandbox" | "apply"
            | "a" | "completion" | "debug"
                if !positional =>
            {
                return false
            }
            _ => positional = true,
        }
    }
    true
}
fn launch(spec: &str, args: &[String]) -> Result<()> {
    let mut p = Profile::parse(spec)?;
    if !spec.contains('[') {
        if let Some(owner) = files::session_home(&p.harness, args) {
            p = Profile::parse(&format!("{}[{owner}]", p.harness))?;
        }
    }
    p.launch(args)
}

fn relogin(key: &str) -> Result<()> {
    // Settings supplies the exact key. A bare key always denotes the home login.
    let p = if key.contains('[') && key.ends_with(']') {
        Profile::parse(key)?
    } else {
        let p = Profile::parse(&format!("{key}[]"))?;
        ensure!(
            p.name.is_empty(),
            "The home login was adopted by {}. Check Settings → Profiles.",
            p.label()
        );
        p
    };
    let mut args = Vec::new();
    if matches!(p.harness.as_str(), "pi" | "pi-fabric") {
        print!("Provider for {key} (anthropic, openai-codex, github-copilot, …): ");
        io::stdout().flush()?;
        let mut provider = String::new();
        io::stdin().read_line(&mut provider)?;
        let provider = provider.trim();
        ensure!(
            !provider.is_empty() && !provider.starts_with('-'),
            "Enter a provider name."
        );
        args.push(provider.to_owned());
    }
    let bin = keys_bin().with_context(|| format!("Cannot verify which Mac refreshes {key}."))?;
    run_cmd(Command::new(bin).args(["require-holder", key]))?;
    p.login(&args)
}
fn profile(args: &[String]) -> Result<()> {
    let (sub, args) = args
        .split_first()
        .map(|(s, a)| (s.as_str(), a))
        .unwrap_or_default();
    match (sub, args) {
        ("ls", _) => {
            for h in dirs(&profiles()) {
                let default = default_name(&h);
                for name in dirs(&profiles().join(&h)) {
                    println!(
                        "{h}[{name}]{}",
                        if default == name {
                            "\tdefault here"
                        } else {
                            ""
                        }
                    )
                }
            }
            Ok(())
        }
        ("shell", _) => files::shell(),
        ("relogin", [key]) => relogin(key),
        ("login", [spec, rest @ ..]) => Profile::parse(spec)?.login(rest),
        ("exec", [spec, exe, rest @ ..]) => {
            Profile::parse(spec)?.exec(Command::new(exe).args(rest), false)
        }
        ("run", [spec, rest @ ..]) => launch(spec, rest),
        ("default", [spec]) => {
            ensure!(
                spec.contains('[') && spec.ends_with(']'),
                "profile default: name it, {spec}[NAME] (or {spec}[] for your own)"
            );
            let p = Profile::parse(spec)?;
            ensure!(
                p.name.is_empty() || p.path.is_dir(),
                "profile default: no profile {spec} here (reflex profile login {spec})"
            );
            files::set_default(&p.harness, &p.name)?;
            println!(
                "{} here starts as {}",
                p.harness,
                if p.name.is_empty() {
                    "your own".into()
                } else {
                    p.label()
                }
            );
            Ok(())
        }
        ("new", [spec]) => {
            let p = Profile::parse(spec)?;
            ensure!(
                !p.name.is_empty(),
                "profile new: give it a name, {}[NAME]",
                p.harness
            );
            p.prepare(&mut Command::new(&p.harness))?;
            println!("{}: {}", p.label(), p.path.display());
            Ok(())
        }
        ("rm", [spec, yes]) if yes == "--yes" => Profile::parse(spec)?.remove(),
        ("rm", _) => bail!("profile rm SPEC --yes (its login and sessions are deleted)"),
        ("adopt", [spec, email]) if spec.starts_with("amp[") => {
            let p = Profile::parse(spec)?;
            ensure!(!p.name.is_empty(), "profile adopt amp[NAME] EMAIL");
            p.prepare(&mut Command::new("amp"))?;
            tools::keys(&["adopt-amp".into(), spec.clone(), email.clone()])
        }
        ("adopt", [spec]) => Profile::parse(spec)?.adopt(),
        _ => bail!("profile new|login|relogin|run|exec|ls|default|shell|adopt|rm"),
    }
}
fn agent(mut a: &[String]) -> Result<()> {
    let (mut bg, mut machine, mut cwd, mut name, mut executor) = (false, "", "", "", "");
    while let Some((flag, rest)) = a.split_first() {
        match flag.as_str() {
            "--" => {
                a = rest;
                break;
            }
            "--bg" => {
                bg = true;
                a = rest
            }
            "--on" | "--cwd" | "--name" | "--executor" => {
                let (v, next) = rest
                    .split_first()
                    .with_context(|| format!("run: {flag} needs a value"))?;
                match flag.as_str() {
                    "--on" => machine = v,
                    "--cwd" => cwd = v,
                    "--name" => name = v,
                    _ => {
                        ensure!(
                            matches!(v.as_str(), "local" | "orb")
                                || v.strip_prefix("runner:").is_some_and(|id| !id.is_empty()),
                            "expected local, orb or runner:ID"
                        );
                        executor = v;
                    }
                }
                a = next;
            }
            _ if flag.starts_with('-') => bail!("run: unknown option {flag}"),
            _ => break,
        }
    }
    let (spec, args) = a
        .split_first()
        .context("run [--bg] [--on MACHINE] [--cwd DIR] [--name NAME] SPEC [ARG...]")?;
    let kind = spec.split('[').next().unwrap();
    let mut argv = Vec::new();
    if !executor.is_empty() {
        ensure!(kind == "amp", "--executor requires amp");
        argv.extend(["--executor".to_owned(), executor.to_owned()]);
    }
    if kind == "amp" && args.len() == 1 && !args[0].starts_with('-') {
        argv.push("--reflex-prompt".to_owned())
    }
    argv.extend_from_slice(args);
    if !bg && machine.is_empty() && name.is_empty() {
        if !cwd.is_empty() {
            env::set_current_dir(cwd)?;
        }
        return launch(spec, &argv);
    }
    let mut cmd = Command::new("hc");
    cmd.args(["run", "--no-notify"]);
    if bg {
        cmd.arg("--bg");
    }
    for (k, v) in [("--on", machine), ("--cwd", cwd), ("--name", name)] {
        if !v.is_empty() {
            cmd.args([k, v]);
        }
    }
    execute(
        cmd.args([
            "--label",
            "reflex.feed=1",
            "--label",
            &format!("reflex.kind={kind}"),
            "--",
            "reflex",
            "profile",
            "run",
            spec,
        ])
        .args(argv),
    )
}
pub(super) fn run(a: &[String]) -> Result<()> {
    let (command, args) = a.split_first().context("missing command")?;
    let sub = args.first().map(String::as_str).unwrap_or("");
    match command.as_str() {
        "profile" => profile(args),
        "run" => agent(args),
        "keys" => tools::keys(args),
        "gate" => tools::gate(args),
        "permissions"
            if matches!(
                sub,
                "log" | "list" | "deferred" | "state" | "install" | "uninstall" | "status"
            ) =>
        {
            tools::gate(args)
        }
        "permissions" => tools::gate(&[&["log".into()][..], args].concat()),
        "feed" | "post" => tools::feed(a),
        "amp" => match sub {
            "install" => tools::gate(&["install".into(), "amp".into()]),
            "run" => launch("amp", &args[1..]),
            _ => {
                let mut cmd = Command::new(helper());
                Profile::parse("amp")?.prepare(&mut cmd)?;
                execute(cmd.args(a))
            }
        },
        _ => bail!("unknown command {command}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_codex() {
        let tui = |s: &str| local_tui(&s.split_whitespace().map(str::to_owned).collect::<Vec<_>>());
        assert!(tui("-m e resume --last review"));
        assert!(tui("fork --last"));
        assert!(!tui("--remote=ws://example"));
        assert!(!tui("exec task"));
        assert!(!tui("features list"));
    }
}
