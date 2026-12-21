use super::*;
const PI_PLACEHOLDER: &str = "reflex-keys:not-the-holder";
fn pi(k: &str, v: &V) -> bool {
    matches!(k, "openai-codex" | "anthropic") && v["type"] == "oauth"
}
fn rot(row: &V) -> bool {
    matches!(
        s(row, "integration_id"),
        "openai" | "xai" | "opencode" | "gitlab"
    ) && row["value"]["type"] == "oauth"
}
fn copied(row: &V) -> bool {
    rot(row)
        || row["value"]["type"] == "key"
        || matches!(
            s(row, "integration_id"),
            "github-copilot" | "poe" | "digitalocean"
        )
}
fn entries(v: &V) -> impl Iterator<Item = (&String, &V)> {
    v.as_object().into_iter().flatten()
}
pub fn decode(v: &V) -> Result<String> {
    let value = s(v, "value");
    Ok(if let Some(b) = value.strip_prefix("go-keyring-base64:") {
        String::from_utf8(STANDARD.decode(b)?)?
    } else {
        value.into()
    })
}
fn margin(k: &str, fallback: i64) -> i64 {
    var(&format!("REFLEX_KEYS_MARGIN_{}", k.to_uppercase()))
        .parse::<i64>()
        .or_else(|_| var("REFLEX_KEYS_MARGIN").parse())
        .map(|v| v.saturating_mul(1000))
        .unwrap_or(fallback)
}
fn merge(mut a: V, b: V) -> Result<V> {
    if a.is_null() {
        a = json!({})
    }
    a.as_object_mut()
        .context("invalid existing login")?
        .extend(b.as_object().context("invalid login")?.clone());
    Ok(a)
}
impl Profile {
    pub fn rotates(&self) -> bool {
        self.kind != "agy"
    }
    fn kc(&self) -> bool {
        matches!(self.kind.as_str(), "claude" | "agy") && keychain::active()
    }
    pub fn location(&self) -> String {
        if self.kc() {
            keychain::Item::new(self).description()
        } else {
            self.file.display().to_string()
        }
    }
    fn claude(&self) -> Result<V> {
        if self.kc() {
            if let Some(raw) = keychain::Item::new(self).read()? {
                return Ok(serde_json::from_str(&raw)?);
            }
        }
        read(&self.file)
    }
    pub fn read(&self) -> Result<V> {
        match self.kind.as_str() {
            "claude" => {
                let v = self.claude()?;
                if v["claudeAiOauth"].is_object() {
                    Ok(json!({"claudeAiOauth":v["claudeAiOauth"]}))
                } else {
                    Ok(V::Null)
                }
            }
            "agy" if self.kc() => {
                let item = keychain::Item::new(self);
                item.open(self)?;
                Ok(item
                    .read()?
                    .map(|value| json!({"value":value}))
                    .unwrap_or_default())
            }
            "agy" => {
                if !self.file.exists() {
                    return Ok(V::Null);
                }
                let b = fs::read_to_string(&self.file)?;
                Ok(if b.trim().is_empty() {
                    V::Null
                } else {
                    json!({"value":format!("go-keyring-base64:{}",STANDARD.encode(b.trim()))})
                })
            }
            "amp" => self.amp_read(),
            "opencode" => self.sql_read(),
            _ => read(&self.file),
        }
    }
    pub fn usable(&self, v: &V) -> bool {
        match self.kind.as_str() {
            "claude" => !s(&v["claudeAiOauth"], "refreshToken").is_empty(),
            "codex" => !s(&v["tokens"], "refresh_token").is_empty(),
            "pi" | "pi-fabric" => {
                entries(v).any(|(k, x)| pi(k, x) && !matches!(s(x, "refresh"), "" | PI_PLACEHOLDER))
            }
            "grok" => entries(v)
                .any(|(_, x)| x["auth_mode"] == "oidc" && !s(x, "refresh_token").is_empty()),
            "opencode" => rows(v, "rows")
                .iter()
                .any(|r| rot(r) && !s(&r["value"], "refresh").is_empty()),
            "amp" => !s(v, "refresh").is_empty() && exp(&v["access"]).is_some(),
            _ => !s(v, "value").is_empty(),
        }
    }
    pub fn strip(&self, v: &V) -> V {
        let mut x = v.clone();
        match self.kind.as_str() {
            "claude" => remove(&mut x["claudeAiOauth"], "refreshToken"),
            "codex" if x["tokens"].is_object() => x["tokens"]["refresh_token"] = json!(""),
            "pi" | "pi-fabric" => {
                for (k, t) in x.as_object_mut().into_iter().flatten() {
                    if pi(k, t) {
                        t["refresh"] = json!(PI_PLACEHOLDER)
                    }
                }
            }
            "grok" => {
                for (_, t) in x.as_object_mut().into_iter().flatten() {
                    if t["auth_mode"] == "oidc" {
                        remove(t, "refresh_token")
                    }
                }
            }
            "opencode" if x.is_object() => {
                for r in x["rows"].as_array_mut().into_iter().flatten() {
                    if rot(r) {
                        r["value"]["refresh"] = json!("");
                        r["value"]["expires"] = json!(0)
                    }
                }
            }
            "amp" => remove(&mut x, "refresh"),
            _ => {}
        }
        x
    }
    pub fn expiry(&self, v: &V) -> Option<i64> {
        match self.kind.as_str() {
            "claude" => v["claudeAiOauth"]["expiresAt"].as_i64(),
            "codex" => exp(&v["tokens"]["access_token"]),
            "pi" | "pi-fabric" => entries(v)
                .filter(|(k, x)| pi(k, x))
                .filter_map(|(_, x)| x["expires"].as_i64())
                .min(),
            "grok" => entries(v)
                .filter(|(_, x)| x["auth_mode"] == "oidc")
                .filter_map(|(_, x)| date(&x["expires_at"]))
                .min(),
            "opencode" => rows(v, "rows")
                .iter()
                .filter(|r| rot(r))
                .filter_map(|r| r["value"]["expires"].as_i64())
                .filter(|n| *n > 0)
                .min(),
            "amp" => exp(&v["access"]),
            _ => None,
        }
    }
    pub fn fp(&self, v: &V) -> String {
        let values = match self.kind.as_str() {
            "claude" => {
                let x = &v["claudeAiOauth"];
                json!([x["accessToken"], x["refreshToken"], x["expiresAt"]])
            }
            "codex" => json!([
                v["tokens"]["access_token"],
                v["tokens"]["refresh_token"],
                v["last_refresh"]
            ]),
            "amp" => json!([v["account"], v["access"], v["refresh"]]),
            "agy" => json!([decode(v).unwrap_or_default()]),
            "opencode" => json!([rows(v, "rows")
                .iter()
                .map(|r| json!([r["id"], r["value"]]))
                .collect::<Vec<_>>()]),
            _ => json!([v]),
        };
        hash(values.to_string())[..16].into()
    }
    pub fn guard(&self) -> Result<Vec<Lock>> {
        let file_lock = PathBuf::from(format!("{}.lock", target(&self.file).display()));
        Ok(match self.kind.as_str() {
            "claude" => vec![
                Lock::dir(&self.dir.join(".oauth_refresh.lock"), 30, 60)?,
                Lock::dir(
                    &PathBuf::from(format!("{}.lock", target(&self.dir).display())),
                    30,
                    60,
                )?,
            ],
            "codex" => vec![Lock::file(&self.dir.join("auth.lock"))?],
            "pi" | "pi-fabric" => vec![Lock::dir(&file_lock, 30, 30)?],
            "grok" => vec![Lock::file(&file_lock)?],
            _ => vec![],
        })
    }
    pub fn write(&self, v: &V, full: bool, guarded: bool) -> Result<()> {
        ensure!(v.is_object(), "invalid login");
        let next = if full { v.clone() } else { self.strip(v) };
        mkdir(&self.dir)?;
        let _guards =
            if !guarded && matches!(self.kind.as_str(), "pi" | "pi-fabric" | "codex" | "grok") {
                self.guard()?
            } else {
                vec![]
            };
        match self.kind.as_str() {
            "claude" => {
                ensure!(
                    next["claudeAiOauth"].is_object(),
                    "no claudeAiOauth in this copy"
                );
                let _lock = Lock::dir(&self.dir.join(".storage-write.lock"), 15, 15)?;
                let all = merge(
                    self.claude()?,
                    json!({"claudeAiOauth":next["claudeAiOauth"]}),
                )?;
                if self.kc() {
                    keychain::Item::new(self).write(&all.to_string())?;
                    if self.file.exists() {
                        fs::remove_file(&self.file)?
                    }
                } else {
                    save(&self.file, &all)?
                }
            }
            "codex" => {
                ensure!(next["tokens"].is_object(), "this Codex copy has no tokens");
                let _lock =
                    Lock::file(Path::new(&format!("{}.lock", target(&self.file).display())))?;
                let old = self.read()?;
                let (a, b) = (
                    s(&old["tokens"], "account_id"),
                    s(&next["tokens"], "account_id"),
                );
                ensure!(
                    a.is_empty() || b.is_empty() || a == b,
                    "{} is signed in to another account; not replacing it",
                    self.file.display()
                );
                save(&self.file, &next)?
            }
            "agy" if self.kc() => {
                let item = keychain::Item::new(self);
                item.open(self)?;
                item.write(s(&next, "value"))?
            }
            "agy" => {
                let txt = decode(&next)?;
                serde_json::from_str::<V>(&txt)?;
                atomic(&self.file, txt.as_bytes())?
            }
            "opencode" => self.sql_write(&next)?,
            "amp" => self.amp_write(&next, full)?,
            _ => save(&self.file, &merge(self.read()?, next)?)?,
        }
        Ok(())
    }
    pub fn due(&self, c: &V) -> bool {
        let left = self.expiry(c).unwrap_or_default().saturating_sub(now());
        match self.kind.as_str() {
            "codex" => {
                left < margin("codex", 86400000)
                    || now().saturating_sub(date(&c["last_refresh"]).unwrap_or_default()) > 86400000
            }
            "pi" | "pi-fabric" => self.expiry(c).is_some() && left < margin("pi", 7200000),
            "amp" => left <= margin("amp", 300000),
            _ => false,
        }
    }
    pub fn refresh(&self, c: &V) -> Result<String> {
        match self.kind.as_str() {
            "codex" => {
                self.codex_refresh()?;
                let next = self.read()?;
                ensure!(
                    self.usable(&next) && self.fp(&next) != self.fp(c),
                    "Codex didn't refresh (auth.json unchanged)"
                );
                Ok("refreshed".into())
            }
            "pi" | "pi-fabric" => {
                let left = margin("pi", 7200000);
                let mut changed = vec![];
                for (k, v) in entries(c).filter(|(k, v)| pi(k, v)) {
                    if v["expires"]
                        .as_i64()
                        .is_some_and(|t| t.saturating_sub(now()) < left)
                    {
                        let res = run(
                            self.cmd(&self.kind).args([
                                "auth",
                                "print-bearer-token",
                                "--provider",
                                k,
                                "--min-expiry",
                                &format!("{}m", (left + 59999) / 60000),
                            ]),
                            "",
                            120,
                        )?;
                        ensure!(res.code == 0, "pi auth failed (exit {})", res.code);
                        changed.push(k.as_str());
                    }
                }
                Ok(format!("refreshed {}", changed.join(", ")))
            }
            "amp" => self.amp_refresh(c),
            _ => bail!("refresh is managed by the harness"),
        }
    }
    fn codex_refresh(&self) -> Result<()> {
        use std::io::{BufRead, BufReader};
        let mut child = self
            .cmd("codex")
            .arg("app-server")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut input = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<V>(&line) {
                    if v["id"].is_number() && tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        let result = (|| -> Result<()> {
            for msg in [
                json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"reflex-keys","version":env!("CARGO_PKG_VERSION")}}}),
                json!({"method":"initialized"}),
                json!({"id":2,"method":"account/read","params":{"refreshToken":true}}),
            ] {
                writeln!(input, "{msg}")?;
                if let Some(id) = msg["id"].as_u64() {
                    loop {
                        let response = rx.recv_timeout(Duration::from_secs(45))?;
                        if response["id"] == id {
                            ensure!(
                                response["error"].is_null(),
                                "Codex app-server refused {}",
                                s(&msg, "method")
                            );
                            break;
                        }
                    }
                }
            }
            Ok(())
        })();
        drop(input);
        if child.wait_timeout(Duration::from_secs(5))?.is_none() {
            let _ = child.kill();
            let _ = child.wait();
        }
        result
    }
    fn sql_read(&self) -> Result<V> {
        use rusqlite::{types::ValueRef, Connection, OpenFlags};
        if !self.file.exists() {
            return Ok(V::Null);
        }
        let db = Connection::open_with_flags(&self.file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut stmt = db.prepare("SELECT * FROM credential")?;
        let mut rows = stmt.query([])?;
        let mut items = vec![];
        while let Some(r) = rows.next()? {
            let mut v = json!({});
            for (i, key) in r.as_ref().column_names().into_iter().enumerate() {
                v[key] = match r.get_ref(i)? {
                    ValueRef::Integer(x) => json!(x),
                    ValueRef::Real(x) => json!(x),
                    ValueRef::Text(x) if key == "value" => serde_json::from_slice(x)?,
                    ValueRef::Text(x) => json!(std::str::from_utf8(x)?),
                    _ => V::Null,
                }
            }
            if copied(&v) {
                items.push(v)
            }
        }
        Ok(if items.is_empty() {
            V::Null
        } else {
            json!({"rows":items})
        })
    }
    fn sql_write(&self, c: &V) -> Result<()> {
        use rusqlite::{types::Value, Connection, OpenFlags};
        ensure!(
            self.file.exists(),
            "{} doesn't exist: run opencode once in {} there first",
            self.file.display(),
            self.key
        );
        let mut db = Connection::open_with_flags(&self.file, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction()?;
        let cols = tx
            .prepare("PRAGMA table_info(credential)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        for r in rows(c, "rows") {
            ensure!(copied(r) && !r["id"].is_null(), "invalid OpenCode row");
            let mut names = vec![];
            let mut params = vec![];
            let mut updates = vec![];
            for (k, v) in entries(r).filter(|(k, _)| cols.contains(*k)) {
                let quoted = format!("\"{}\"", k.replace('"', "\"\""));
                if k != "id" {
                    updates.push(format!("{quoted}=excluded.{quoted}"))
                }
                names.push(quoted);
                params.push(match v {
                    _ if k == "value" => Value::Text(v.to_string()),
                    V::String(t) => Value::Text(t.clone()),
                    V::Number(n) => Value::Integer(n.as_i64().context("invalid integer")?),
                    V::Null => Value::Null,
                    _ => bail!("invalid OpenCode column"),
                });
            }
            tx.execute(
                &format!(
                    "INSERT INTO credential ({}) VALUES ({}) ON CONFLICT(id) DO UPDATE SET {}",
                    names.join(","),
                    vec!["?"; names.len()].join(","),
                    updates.join(",")
                ),
                rusqlite::params_from_iter(params),
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}
