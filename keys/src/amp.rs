use super::*;
const SERVER: &str = "https://ampcode.com/";
fn slots(a: &V) -> Result<(String, String)> {
    let id = s(a, "userID");
    let session = s(a, "sessionID");
    let valid = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    };
    ensure!(
        a["serverURL"] == SERVER
            && id.strip_prefix("user_").is_some_and(valid)
            && valid(session)
            && !s(a, "email").is_empty(),
        "Expected an Amp CLI OAuth account"
    );
    let suffix = format!("@{SERVER}#cli-account={id}&session={session}");
    Ok((
        format!("apiKey{suffix}"),
        format!("oauth-refresh-token{suffix}"),
    ))
}
fn erase(data: &mut V, a: &V) -> Result<()> {
    let (access, refresh) = slots(a)?;
    remove(data, &access);
    remove(data, &refresh);
    Ok(())
}
impl Profile {
    fn registry(&self) -> Result<V> {
        let v = read(&self.file)?;
        if v.is_null() {
            return Ok(
                json!({"version":1,"accounts":[],"active":{},"legacyHandled":{},"legacyDisabled":true}),
            );
        }
        ensure!(
            v["version"] == 1 && v["accounts"].is_array() && v["active"].is_object(),
            "Unsupported Amp account registry"
        );
        Ok(v)
    }
    fn secrets(&self) -> PathBuf {
        self.file.with_file_name("accounts/secrets.json")
    }
    pub fn amp_read(&self) -> Result<V> {
        let reg = self.registry()?;
        let Some(a) = rows(&reg, "accounts").iter().find(|a| {
            a["serverURL"] == SERVER
                && a["userID"] == reg["active"][SERVER]
                && !s(a, "sessionID").is_empty()
                && a["legacy"] != true
        }) else {
            return Ok(V::Null);
        };
        let (access, refresh) = slots(a)?;
        let data = read(&self.secrets())?;
        if exp(&data[&access]).is_none() {
            return Ok(V::Null);
        }
        let mut v = json!({"account":{"serverURL":SERVER,"userID":a["userID"],"sessionID":a["sessionID"],"email":a["email"]},"access":data[&access]});
        if !s(&data, &refresh).is_empty() {
            v["refresh"] = data[&refresh].clone()
        }
        Ok(v)
    }
    pub fn amp_write(&self, c: &V, full: bool) -> Result<()> {
        let a = &c["account"];
        let (access, refresh) = slots(a)?;
        ensure!(
            exp(&c["access"]).is_some() && (!full || self.usable(c)),
            "Incomplete Amp session"
        );
        let mut db = self.registry()?;
        let mut data = read(&self.secrets())?;
        ensure!(
            db["active"][SERVER].is_null() || db["active"][SERVER] == a["userID"],
            "Amp profile belongs to a different account"
        );
        let accounts = db["accounts"].as_array_mut().unwrap();
        if let Some(i) = accounts
            .iter()
            .position(|old| old["serverURL"] == SERVER && old["userID"] == a["userID"])
        {
            let old = accounts.remove(i);
            if !s(&old, "sessionID").is_empty() {
                erase(&mut data, &old)?
            }
        }
        accounts.push(json!({"serverURL":SERVER,"userID":a["userID"],"sessionID":a["sessionID"],"email":a["email"],"legacy":null,"legacyURL":null}));
        db["active"][SERVER] = a["userID"].clone();
        data[access] = c["access"].clone();
        remove(&mut data, &refresh);
        if full {
            data[refresh] = c["refresh"].clone()
        }
        save(&self.secrets(), &data)?;
        save(&self.file, &db)
    }
    pub fn amp_refresh(&self, c: &V) -> Result<String> {
        ensure!(
            run(
                self.cmd("amp").args(["threads", "list", "--limit", "1"]),
                "",
                30
            )?
            .code
                == 0,
            "Amp refresh failed"
        );
        let next = self.amp_read()?;
        ensure!(
            self.usable(&next) && next["account"]["userID"] == c["account"]["userID"],
            "Check the Amp holder login"
        );
        Ok(if c["access"] == next["access"] {
            "Amp session still current"
        } else {
            "Amp renewed its session"
        }
        .into())
    }
    pub fn adopt_amp(&self, email: &str) -> Result<()> {
        ensure!(
            self.kind == "amp" && !self.name.is_empty(),
            "Expected amp[NAME]"
        );
        let source = Profile::parse("amp")?;
        let _from = source.lock()?;
        let _to = self.lock()?;
        ensure!(
            self.load()?.lease.epoch == 0 && source.load()?.lease.epoch == 0,
            "Expected an unmanaged Amp account and a new profile"
        );
        let login = source.amp_read()?;
        ensure!(
            source.usable(&login) && login["account"]["email"] == email,
            "Expected the selected Amp account in the home login"
        );
        ensure!(
            rows(&self.registry()?, "accounts").is_empty(),
            "Amp profile already has accounts"
        );
        self.amp_write(&login, true)?;
        self.amp_refresh(&login)?;
        ensure!(
            source.amp_read()? == login,
            "Amp changed during adoption. Check both accounts."
        );
        let mut db = source.registry()?;
        let mut data = read(&source.secrets())?;
        db["accounts"]
            .as_array_mut()
            .unwrap()
            .retain(|a| a["serverURL"] != SERVER || a["userID"] != login["account"]["userID"]);
        remove(&mut db["active"], SERVER);
        erase(&mut data, &login["account"])?;
        save(&source.file, &db)?;
        save(&source.secrets(), &data)
    }
}
