use super::*;

pub(super) fn profiles() -> PathBuf {
    env::var_os("REFLEX_PROFILES")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".reflex/profiles"))
}
pub(super) fn mkdir(p: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(p)?;
    Ok(())
}
pub(super) fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("missing parent")?;
    mkdir(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.persist(path)?;
    Ok(())
}
fn entries(root: &Path) -> Vec<PathBuf> {
    let mut v = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .collect::<Vec<_>>();
    v.sort();
    v
}
pub(super) fn dirs(path: &Path) -> Vec<String> {
    entries(path)
        .into_iter()
        .filter(|p| p.is_dir())
        .filter_map(|p| p.file_name()?.to_str().map(str::to_owned))
        .filter(|s| !s.starts_with('.'))
        .collect()
}
pub(super) fn default_name(h: &str) -> String {
    let text = fs::read_to_string(profiles().join("defaults")).unwrap_or_default();
    text.lines()
        .find_map(|l| {
            let mut words = l.split_whitespace();
            if words.next()? == h {
                words.next()
            } else {
                None
            }
        })
        .unwrap_or("")
        .into()
}
pub(super) fn adopted(h: &str) -> String {
    fs::read_to_string(profiles().join(h).join(".adopted"))
        .unwrap_or_default()
        .trim()
        .to_owned()
}
pub(super) fn set_default(h: &str, name: &str) -> Result<()> {
    let path = profiles().join("defaults");
    let old = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.into()),
    };
    let mut lines = String::new();
    for line in old
        .lines()
        .filter(|l| l.split_whitespace().next() != Some(h))
    {
        lines.push_str(line);
        lines.push('\n')
    }
    if !name.is_empty() {
        lines.push_str(&format!("{h} {name}\n"))
    }
    atomic(&path, lines.as_bytes())
}

fn session_id<'a>(h: &str, args: &'a [String]) -> Option<&'a str> {
    for (i, arg) in args.iter().enumerate() {
        let id = match (h, arg.as_str()) {
            ("claude", "--resume" | "-r" | "--session-id")
            | ("amp", "continue")
            | ("codex", "resume" | "fork") => args.get(i + 1)?.as_str(),
            ("claude", v) if v.starts_with("--resume=") => &v[9..],
            _ => continue,
        };
        return (!id.is_empty()
            && !(h == "codex" && id.starts_with('-'))
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
        .then_some(id);
    }
    None
}
pub(super) fn session_home(h: &str, args: &[String]) -> Option<String> {
    let id = session_id(h, args)?;
    let (own, sub, levels, suffix) = match h {
        "claude" => (
            ".claude/projects",
            "claude/projects",
            1,
            format!("{id}.jsonl"),
        ),
        "amp" => (
            ".local/share/amp/reflex",
            "home/.local/share/amp/reflex",
            0,
            format!("{id}.json"),
        ),
        "codex" => (
            ".codex/sessions",
            "codex/sessions",
            3,
            format!("{id}.jsonl"),
        ),
        _ => return None,
    };
    let base = profiles().join(h);
    let mut best = None;
    let mut latest = None;
    for name in std::iter::once(String::new()).chain(dirs(&base)) {
        let root = if name.is_empty() {
            home().join(own)
        } else {
            base.join(&name).join(sub)
        };
        if !root.is_dir() || (!name.is_empty() && root.is_symlink()) {
            continue;
        }
        let mut paths = vec![root];
        for _ in 0..levels {
            paths = paths
                .into_iter()
                .flat_map(|p| dirs(&p).into_iter().map(move |d| p.join(d)))
                .collect();
        }
        for dir in paths {
            let candidates = if h == "codex" {
                entries(&dir)
                    .into_iter()
                    .filter(|f| {
                        f.file_name()
                            .is_some_and(|n| n.to_string_lossy().ends_with(&suffix))
                    })
                    .collect()
            } else {
                vec![dir.join(&suffix)]
            };
            for f in candidates {
                if let Ok(m) = f.metadata() {
                    if m.is_file() {
                        let t = m.modified().unwrap_or(std::time::UNIX_EPOCH);
                        if latest.is_none_or(|last| last < t) {
                            best = Some(name.clone());
                            latest = Some(t);
                        }
                    }
                }
            }
        }
    }
    best
}

// Never descend through a link in the private part of an alternate home.
fn private_dir(path: &Path) -> Result<()> {
    ensure!(
        !path.is_symlink(),
        "profile: {} is a symlink",
        path.display()
    );
    mkdir(path)
}
fn link(src: &Path, dst: &Path, shared: &str) -> Result<()> {
    private_dir(dst)?;
    for name in shared.split_whitespace() {
        let from = src.join(name);
        let to = dst.join(name);
        if to.is_symlink() && !to.exists() {
            fs::remove_file(&to)?;
        }
        if from.symlink_metadata().is_ok() && to.symlink_metadata().is_err() {
            symlink(from, to)?;
        }
    }
    Ok(())
}
fn farm(src: &Path, dst: &Path, rel: &Path, private: &[&str]) -> Result<()> {
    private_dir(dst)?;
    for from in entries(src) {
        let name = from.file_name().context("missing home entry")?;
        let relative = rel.join(name);
        if private.iter().any(|p| relative == Path::new(p)) {
            continue;
        }
        let to = dst.join(name);
        if private.iter().any(|p| Path::new(p).starts_with(&relative)) {
            if to.is_symlink() {
                fs::remove_file(&to)?;
            }
            if from.is_dir() {
                farm(&from, &to, &relative, private)?
            }
        } else if to.symlink_metadata().is_err() {
            symlink(from, to)?;
        }
    }
    Ok(())
}

fn onboard(path: &Path) -> Result<()> {
    let mut json: Value = match fs::read(path) {
        Ok(b) => serde_json::from_slice(&b)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e.into()),
    };
    ensure!(json.is_object(), "invalid Claude settings");
    if json["hasCompletedOnboarding"] == true {
        return Ok(());
    }
    let own: Value = fs::read(home().join(".claude.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    json["hasCompletedOnboarding"] = json!(true);
    for k in ["theme", "lastOnboardingVersion"] {
        if json[k].is_null() && !own[k].is_null() {
            json[k] = own[k].clone()
        }
    }
    atomic(path, &serde_json::to_vec_pretty(&json)?)
}
impl Profile {
    pub(super) fn prepare(&self, cmd: &mut Command) -> Result<()> {
        cmd.env("REFLEX_HARNESS_PROFILE", self.label());
        if self.name.is_empty() {
            return Ok(());
        }
        let h = &self.harness;
        let root = profiles();
        for dir in [&root, &root.join(h), &self.path] {
            private_dir(dir)?;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        let dst = self.path.join(h);
        let fake = self.path.join("home");
        match h.as_str() {
            "claude" => {
                link(&home().join(".claude"),&dst,"settings.json settings.local.json CLAUDE.md agents commands hooks skills plugins output-styles keybindings.json")?;
                if let Err(e) = onboard(&dst.join(".claude.json")) {
                    eprintln!("reflex profile: couldn't prepare Claude onboarding ({e})");
                }
                if io::stderr().is_terminal() && mac() {
                    if let Ok(session) = output(
                        Command::new("launchctl")
                            .arg("managername")
                            .stderr(Stdio::null()),
                    ) {
                        if !session.is_empty() && session != "Aqua" {
                            eprintln!("profile: warning: running in macOS {session} session — Claude can't read synced Keychain logins here (run 'hc server restart' and reopen this terminal)")
                        }
                    }
                }
                cmd.env("CLAUDE_CONFIG_DIR", &dst);
            }
            "codex" => {
                link(&home().join(".codex"),&dst,"config.toml AGENTS.md instructions.md hooks.json herdr-agent-state.sh rules skills plugins prompts")?;
                cmd.env("CODEX_HOME", &dst);
            }
            "pi" | "pi-fabric" => {
                link(&home().join(".pi/agent"),&dst,"settings.json fabric.json models.json AGENTS.md SYSTEM.md APPEND_SYSTEM.md mcp.json keybindings.json extensions skills prompts themes agents bin git npm")?;
                cmd.env("PI_CODING_AGENT_DIR", &dst);
            }
            "amp" => {
                private_dir(&fake)?;
                for name in [
                    ".local",
                    ".local/share",
                    ".local/share/amp",
                    ".cache",
                    ".cache/amp",
                ] {
                    private_dir(&fake.join(name))?;
                }
                cmd.env_remove("AMP_API_KEY")
                    .env_remove("AMP_URL")
                    .env("XDG_DATA_HOME", fake.join(".local/share"))
                    .env("XDG_CACHE_HOME", fake.join(".cache"));
            }
            _ => {
                let mut private = match h.as_str() {
                    "agy" => vec![".gemini"],
                    "opencode" => vec![".local/share/opencode", ".local/state/opencode"],
                    "grok" => vec![".grok"],
                    _ => bail!("unsupported harness"),
                };
                private.push(".reflex");
                let darwin = mac();
                if darwin {
                    private.extend([
                        "Library/Keychains",
                        "Library/Preferences/com.apple.security.plist",
                    ]);
                }
                farm(&home(), &fake, Path::new(""), &private)?;
                for item in private {
                    let mut d = fake.clone();
                    for part in Path::new(item).parent().unwrap().components() {
                        d.push(part);
                        private_dir(&d)?;
                    }
                    ensure!(
                        !fake.join(item).is_symlink(),
                        "profile: private path {item} is a link"
                    );
                }
                if darwin {
                    private_dir(&fake.join("Library/Keychains"))?;
                    self.keychain(&fake)?;
                    if let Ok(token) = output(
                        Command::new("gh")
                            .args(["auth", "token"])
                            .stderr(Stdio::null()),
                    ) {
                        if !token.is_empty() {
                            cmd.env("GH_TOKEN", token);
                        }
                    }
                }
                if h == "agy" {
                    link(
                        &home().join(".gemini"),
                        &fake.join(".gemini"),
                        "settings.json GEMINI.md skills config bin trustedFolders.json",
                    )?;
                }
                cmd.env("HOME", fake);
            }
        }
        Ok(())
    }
    fn existing(&self) -> Result<()> {
        ensure!(
            !self.name.is_empty()
                && self.path.is_dir()
                && !self.path.is_symlink()
                && !profiles().join(&self.harness).is_symlink()
                && !profiles().is_symlink(),
            "profile: no profile {} here",
            self.label()
        );
        Ok(())
    }
    pub(super) fn remove(&self) -> Result<()> {
        self.existing()?;
        if mac() {
            self.remove_login();
        }
        if default_name(&self.harness) == self.name {
            set_default(&self.harness, "")?;
        }
        if adopted(&self.harness) == self.name {
            fs::remove_file(profiles().join(&self.harness).join(".adopted"))?;
        }
        fs::remove_dir_all(&self.path)?;
        println!("removed {}", self.label());
        Ok(())
    }
    pub(super) fn adopt(&self) -> Result<()> {
        self.existing()?;
        let names = match self.harness.as_str() {
            "claude" => "projects file-history todos plans",
            "codex" => "sessions archived_sessions",
            _ => bail!("profile adopt: claude or codex"),
        };
        let dst = self.path.join(&self.harness);
        private_dir(&dst)?;
        for name in names.split_whitespace() {
            let profile = dst.join(name);
            let own = home().join(format!(".{}", self.harness)).join(name);
            mkdir(&own)?;
            if profile.is_symlink() {
                fs::remove_file(&profile)?;
            } else if profile.is_dir() {
                let src = profile.canonicalize()?;
                let target = own.canonicalize()?;
                ensure!(
                    !target.starts_with(&src) && !src.starts_with(&target),
                    "profile adopt: source and destination overlap"
                );
                run_cmd(
                    Command::new("rsync")
                        .args(["-a", "--update"])
                        .arg(profile.join(""))
                        .arg(own.join("")),
                )
                .with_context(|| {
                    format!(
                        "profile adopt: couldn't merge {} into {}",
                        profile.display(),
                        own.display()
                    )
                })?;
                fs::remove_dir_all(&profile)?;
            }
            symlink(own, profile)?;
        }
        atomic(
            &profiles().join(&self.harness).join(".adopted"),
            format!("{}\n", self.name).as_bytes(),
        )?;
        println!(
            "{} has your own sessions now; {}[] and a bare {} with no default start in it",
            self.label(),
            self.harness,
            self.harness
        );
        Ok(())
    }
}
pub(super) fn shell() -> Result<()> {
    atomic(&profiles().join("shell.sh"), include_bytes!("shell.sh"))?;
    for rc in [".zshrc", ".bashrc"] {
        let path = home().join(rc);
        if !path.is_file()
            && !(rc == ".zshrc"
                && Path::new(&var("SHELL"))
                    .file_name()
                    .is_some_and(|s| s == "zsh"))
        {
            continue;
        }
        if !fs::read_to_string(&path)
            .unwrap_or_default()
            .contains("reflex/profiles/shell.sh")
        {
            let mut file = fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(&path)?;
            writeln!(
                file,
                "\n{}",
                r#"[ -f "$HOME/.reflex/profiles/shell.sh" ] && . "$HOME/.reflex/profiles/shell.sh"  # reflex profile shell"#
            )?;
            println!("added to {}", path.display());
        }
    }
    println!("plain claude, codex and agy start in this machine's default profile (new shells)");
    Ok(())
}
