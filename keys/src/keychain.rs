use super::*;
use unicode_normalization::UnicodeNormalization;
pub fn active() -> bool {
    match var("REFLEX_KEYS_STORE").as_str() {
        "" => os() == "darwin",
        "keychain" => true,
        _ => false,
    }
}
pub fn session() -> String {
    env::var("REFLEX_KEYS_SESSION").unwrap_or_else(|_| {
        if os() == "darwin" {
            run(command("/bin/launchctl").arg("managername"), "", 5)
                .ok()
                .filter(|v| v.code == 0)
                .map(|v| v.out.trim().into())
                .unwrap_or_default()
        } else {
            String::new()
        }
    })
}
pub fn problem() -> String {
    if let Ok(x) = env::var("REFLEX_KEYS_KEYCHAIN_PROBLEM") {
        return x;
    }
    if !active() || !var("REFLEX_KEYS_KEYCHAIN").is_empty() {
        return String::new();
    }
    match run(
        command("/usr/bin/security").arg("show-keychain-info"),
        "",
        5,
    ) {
        Ok(v) if v.code == 0 => String::new(),
        _ => format!("Keychain inaccessible in {} session", session()),
    }
}
pub struct Item {
    service: String,
    account: String,
    chain: String,
    private: Option<PathBuf>,
}
fn quote(v: &str) -> Result<String> {
    ensure!(
        !v.contains(['"', '\n', '\r', '\\']),
        "invalid Keychain name"
    );
    Ok(format!("\"{v}\""))
}
impl Item {
    pub fn new(p: &Profile) -> Self {
        let mut chain = var("REFLEX_KEYS_KEYCHAIN");
        if p.kind == "claude" {
            let mut service = "Claude Code-credentials".to_owned();
            if !p.name.is_empty() {
                service += &format!(
                    "-{}",
                    &hash(p.dir.to_string_lossy().nfc().collect::<String>())[..8]
                )
            }
            let mut account = var("USER");
            if account.is_empty()
                || !account
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
            {
                account = "claude-code-user".into()
            }
            Self {
                service,
                account,
                chain,
                private: None,
            }
        } else {
            let private = (!p.name.is_empty()).then(|| p.dir.clone());
            if private.is_some() {
                chain = p
                    .dir
                    .join("Library/Keychains/reflex-profile.keychain-db")
                    .display()
                    .to_string()
            }
            Self {
                service: "gemini".into(),
                account: "antigravity".into(),
                chain,
                private,
            }
        }
    }
    pub fn description(&self) -> String {
        format!(
            "{} \"{}\"",
            if self.private.is_none() {
                "Keychain"
            } else {
                &self.chain
            },
            self.service
        )
    }
    fn command(&self) -> Command {
        let mut c = command("/usr/bin/security");
        if let Some(d) = &self.private {
            c.env("HOME", d);
        }
        c
    }
    fn interactive(&self, line: String) -> Result<()> {
        ensure!(line.len() < 4000, "login too long for security stdin");
        let r = run(self.command().arg("-i"), &(line + "\n"), 20)?;
        ensure!(r.code == 0, "Keychain write failed");
        Ok(())
    }
    pub fn open(&self, p: &Profile) -> Result<()> {
        if self.private.is_none() {
            return Ok(());
        }
        if !Path::new(&self.chain).exists() {
            let r = run(
                Command::new(home().join(".local/bin/reflex")).args(["profile", "new", &p.key]),
                "",
                60,
            )?;
            ensure!(
                r.code == 0 && Path::new(&self.chain).exists(),
                "profile Keychain unavailable"
            )
        }
        let pass = Self {
            service: "Reflex profile keychain".into(),
            account: format!("agy/{}", p.name),
            chain: var("REFLEX_KEYS_KEYCHAIN"),
            private: None,
        }
        .read()?
        .context("missing profile Keychain password")?;
        self.interactive(format!(
            "unlock-keychain -p {} {}",
            quote(&pass)?,
            quote(&self.chain)?
        ))?;
        ensure!(
            run(
                self.command().args(["show-keychain-info", &self.chain]),
                "",
                20
            )?
            .code
                == 0,
            "profile Keychain locked"
        );
        Ok(())
    }
    pub fn read(&self) -> Result<Option<String>> {
        let mut c = self.command();
        c.args([
            "find-generic-password",
            "-a",
            &self.account,
            "-s",
            &self.service,
            "-w",
        ]);
        if !self.chain.is_empty() {
            c.arg(&self.chain);
        }
        let r = run(&mut c, "", 20)?;
        match r.code {
            0 => Ok(Some(r.out.trim_end_matches('\n').into())),
            44 => Ok(None),
            _ => bail!(
                "reading {} failed (security exit {})",
                self.description(),
                r.code
            ),
        }
    }
    pub fn write(&self, value: &str) -> Result<()> {
        let chain = if self.chain.is_empty() {
            let account = run(command("/usr/bin/id").arg("-un"), "", 5)?;
            let real = run(
                command("/usr/bin/dscl").args([
                    ".",
                    "-read",
                    &format!("/Users/{}", account.out.trim()),
                    "NFSHomeDirectory",
                ]),
                "",
                5,
            )?;
            ensure!(
                real.code == 0
                    && real.out.trim().strip_prefix("NFSHomeDirectory: ")
                        == Some(var("HOME").as_str()),
                "not writing to default Keychain from another HOME"
            );
            String::new()
        } else {
            format!(" {}", quote(&self.chain)?)
        };
        let hex = value
            .as_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        self.interactive(format!(
            "add-generic-password -U -a {} -s {} -X \"{hex}\"{chain}",
            quote(&self.account)?,
            quote(&self.service)?
        ))?;
        ensure!(
            self.read()?.as_deref() == Some(value),
            "Keychain write did not persist"
        );
        Ok(())
    }
}
