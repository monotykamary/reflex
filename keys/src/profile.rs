use super::*;
#[derive(Clone)]
pub struct Profile {
    pub key: String,
    pub kind: String,
    pub name: String,
    pub dir: PathBuf,
    pub file: PathBuf,
}
impl Profile {
    pub fn parse(key: &str) -> Result<Self> {
        let (kind, name) =
            if let Some((k, n)) = key.strip_suffix(']').and_then(|k| k.split_once('[')) {
                ensure!(
                    !n.is_empty()
                        && !n.starts_with('.')
                        && n.bytes().all(|c| c.is_ascii_lowercase()
                            || c.is_ascii_digit()
                            || b"._-".contains(&c)),
                    "invalid profile name"
                );
                (k, n)
            } else {
                (key, "")
            };
        let base = env::var_os("REFLEX_PROFILES")
            .map(PathBuf::from)
            .unwrap_or_else(|| home().join(".reflex/profiles"))
            .join(kind)
            .join(name);
        let (own, sub, file) = match kind {
            "claude" => (".claude", kind, ".credentials.json"),
            "codex" => (".codex", kind, "auth.json"),
            "pi" | "pi-fabric" => (".pi/agent", kind, "auth.json"),
            "agy" => (
                "",
                "home",
                ".gemini/antigravity-cli/antigravity-oauth-token",
            ),
            "opencode" => ("", "home", ".local/share/opencode/opencode.db"),
            "grok" => ("", "home", ".grok/auth.json"),
            "amp" => ("", "home", ".local/share/amp/accounts.json"),
            _ => bail!("not a profile: {key}"),
        };
        let dir = if name.is_empty() {
            home().join(own)
        } else {
            base.join(sub)
        };
        Ok(Self {
            key: key.into(),
            kind: kind.into(),
            name: name.into(),
            file: dir.join(file),
            dir,
        })
    }
    pub fn cmd(&self, exe: &str) -> Command {
        let mut c = command(exe);
        c.env(
            "REFLEX_HARNESS_PROFILE",
            format!("{}[{}]", self.kind, self.name),
        );
        if !self.name.is_empty() {
            c.env(
                match self.kind.as_str() {
                    "claude" => "CLAUDE_CONFIG_DIR",
                    "codex" => "CODEX_HOME",
                    "pi" | "pi-fabric" => "PI_CODING_AGENT_DIR",
                    _ => "HOME",
                },
                &self.dir,
            );
        }
        if self.kind == "amp" {
            c.env("HOME", home())
                .env("XDG_DATA_HOME", self.dir.join(".local/share"))
                .env("XDG_CACHE_HOME", self.dir.join(".cache"))
                .env_remove("AMP_API_KEY")
                .env_remove("AMP_URL");
        }
        c
    }
    pub fn record(&self) -> PathBuf {
        root().join("profiles").join(format!("{}.json", self.key))
    }
    pub fn outbox(&self) -> PathBuf {
        root().join("outbox").join(format!("{}.json", self.key))
    }
    pub fn lock(&self) -> Result<Lock> {
        Lock::dir(
            &root().join("locks").join(format!("{}.lock", self.key)),
            180,
            600,
        )
    }
    pub fn load(&self) -> Result<State> {
        let mut st: State = if self.record().exists() {
            serde_json::from_value(read(&self.record())?)?
        } else {
            State::default()
        };
        let o = read(&self.outbox())?;
        if n(&o["stamp"], "epoch") > st.lease.epoch {
            st.lease = serde_json::from_value(o["stamp"].clone())?
        }
        Ok(st)
    }
    pub fn save(&self, st: &State) -> Result<()> {
        save(&self.record(), st)
    }
}
#[derive(Default, Serialize, Deserialize)]
pub struct State {
    pub lease: lease::Lease,
    #[serde(default)]
    pub acked: BTreeMap<String, V>,
    #[serde(default, flatten)]
    pub extra: BTreeMap<String, V>,
}
impl State {
    pub fn error(&mut self, msg: &str) {
        self.extra.insert("error".into(), json!(redact(msg)));
        self.extra.insert("errorAt".into(), json!(now()));
    }
    pub fn fingerprint(&mut self, p: &Profile, c: &V) -> bool {
        let fp = json!(p.fp(c));
        if self.extra.get("fp") == Some(&fp) {
            return false;
        }
        self.extra.insert("fp".into(), fp);
        true
    }
}
pub fn known() -> Vec<Profile> {
    let mut ps: Vec<_> = fs::read_dir(root().join("profiles"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Profile::parse(e.file_name().to_str()?.strip_suffix(".json")?).ok())
        .collect();
    ps.sort_by(|a, b| a.key.cmp(&b.key));
    ps
}
