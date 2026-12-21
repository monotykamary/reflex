// macOS commands are invoked without a shell so paths stay one argument.
// Do not include command arguments or keychain values in error messages.
use super::*;
use sha2::{Digest, Sha256};
const SERVICE: &str = "Reflex profile keychain";
const STORE: &str = "Library/Keychains/reflex-profile.keychain-db";

fn security(home: &Path) -> Command {
    let mut cmd = Command::new("security");
    cmd.env("HOME", home).stdout(Stdio::null());
    cmd
}
fn password() -> Result<String> {
    let mut file = fs::File::open("/dev/urandom")?;
    let mut pw = String::new();
    while pw.len() < 40 {
        let mut b = [0; 128];
        file.read_exact(&mut b)?;
        pw.extend(
            b.into_iter()
                .filter(u8::is_ascii_alphanumeric)
                .map(char::from)
                .take(40 - pw.len()),
        );
    }
    Ok(pw)
}
impl Profile {
    pub(super) fn keychain(&self, fake: &Path) -> Result<()> {
        let account = format!("{}/{}", self.harness, self.name);
        let store = fake.join(STORE);
        let label = self.label();
        ensure!(
            !store.is_symlink()
                && !fake
                    .join("Library/Preferences/com.apple.security.plist")
                    .is_symlink(),
            "profile: {}'s Keychain preference links to yours",
            fake.display()
        );
        if !store.is_file() {
            let pw = password()?;
            run_cmd(security(&home()).args(["add-generic-password","-U","-s",SERVICE,"-a",&account,"-w",&pw]))
                .with_context(||format!("profile: couldn't keep {label}'s Keychain password in yours (is your Keychain unlocked?)"))?;
            run_cmd(
                security(fake)
                    .args(["create-keychain", "-p", &pw])
                    .arg(&store),
            )?;
            run_cmd(security(fake).arg("set-keychain-settings").arg(&store))?;
            for op in ["list-keychains", "default-keychain"] {
                run_cmd(security(fake).args([op, "-d", "user", "-s"]).arg(&store))?;
            }
        }
        let result = Command::new("security")
            .args(["find-generic-password", "-s", SERVICE, "-a", &account, "-w"])
            .output()?;
        if result.status.code() == Some(36) {
            let session = output(Command::new("launchctl").arg("managername"))
                .unwrap_or_else(|_| "non-GUI".into());
            bail!("profile: can't read {label}'s Keychain password (security exit 36 in {session} session — run 'hc server restart' and reopen this terminal)")
        }
        ensure!(
            result.status.success(),
            "profile: {label}'s Keychain password isn't in your Keychain"
        );
        let pw = String::from_utf8(result.stdout)?;
        run_cmd(
            security(fake)
                .args(["unlock-keychain", "-p", pw.trim_end()])
                .arg(store),
        )
        .with_context(|| format!("profile: couldn't unlock {label}'s Keychain"))
    }
    pub(super) fn remove_login(&self) {
        match self.harness.as_str() {
            "claude" => {
                let hash = format!(
                    "{:x}",
                    Sha256::digest(self.path.join("claude").as_os_str().as_encoded_bytes())
                );
                let _ = security(&home())
                    .args([
                        "delete-generic-password",
                        "-s",
                        &format!("Claude Code-credentials-{}", &hash[..8]),
                    ])
                    .stderr(Stdio::null())
                    .status();
            }
            "agy" => {
                let fake = self.path.join("home");
                if [
                    fake.clone(),
                    fake.join("Library"),
                    fake.join("Library/Keychains"),
                    fake.join(STORE),
                ]
                .iter()
                .any(|p| p.is_symlink())
                {
                    return;
                }
                let _ = security(&fake)
                    .arg("delete-keychain")
                    .arg(fake.join(STORE))
                    .stderr(Stdio::null())
                    .status();
                let _ = security(&home())
                    .args([
                        "delete-generic-password",
                        "-s",
                        SERVICE,
                        "-a",
                        &format!("agy/{}", self.name),
                    ])
                    .stderr(Stdio::null())
                    .status();
            }
            _ => (),
        }
    }
    pub(super) fn codex_app(&self, args: &[String]) -> Result<()> {
        let args = match args {
            [first, tail @ ..] if first == "--" => tail,
            [first, ..] if first.starts_with('-') => {
                bail!("profile: use codex app [PATH] for a profiled desktop")
            }
            _ => args,
        };
        ensure!(args.len() <= 1, "profile: codex app [PATH]");
        let app=[PathBuf::from("/Applications"),home().join("Applications")].into_iter()
            .flat_map(|dir|["Codex.app","ChatGPT.app"].into_iter().map(move|name|dir.join(name)))
            .find(|bundle|bundle.is_dir()&&output(Command::new("plutil").args(["-extract","CFBundleIdentifier","raw","-o","-"]).arg(bundle.join("Contents/Info.plist"))).is_ok_and(|v|v=="com.openai.codex"))
            .context("Codex desktop (com.openai.codex) not found in /Applications or ~/Applications. Install the desktop app or omit 'app' for the terminal.")?;
        let path = args
            .first()
            .map(String::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(".");
        let project =
            fs::canonicalize(path).with_context(|| format!("codex app: cannot open {path}"))?;
        ensure!(project.is_dir(), "codex app: cannot open {path}");
        let desktop = self.path.join("desktop");
        ensure!(!desktop.is_symlink(), "profile: desktop data is a symlink");
        mkdir(&desktop)?;
        run_cmd(
            Command::new("open")
                .args([
                    "-n",
                    "--env",
                    &format!("CODEX_HOME={}", self.path.join("codex").display()),
                    "--env",
                    &format!("REFLEX_HARNESS_PROFILE={}", self.label()),
                    "--env",
                    &format!("CODEX_ELECTRON_USER_DATA_PATH={}", desktop.display()),
                ])
                .arg(app)
                .arg("--args")
                .arg(format!("--user-data-dir={}", desktop.display()))
                .arg(format!("--open-project={}", project.display())),
        )
    }
}
