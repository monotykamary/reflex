use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};

// Re-exec so a temporary HOME and test-only profile paths cannot leak to any
// other test thread. No host profiles or real Keychain are used.
fn fixture(name: &str, mode: &str) -> Result<bool> {
    if var("ISOLATED_KEYS_TEST") == name {
        return Ok(true);
    }
    let dir = tempfile::tempdir()?;
    let status = Command::new(env::current_exe()?)
        .args(["--exact", &format!("tests::{name}"), "--nocapture"])
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("USER", "tester")
        .env("ISOLATED_KEYS_TEST", name)
        .env("HOME", dir.path())
        .env("REFLEX_KEYS_STORE", mode)
        .env("REFLEX_KEYS_KEYCHAIN", dir.path().join("test.keychain-db"))
        .status()?;
    assert!(status.success());
    Ok(false)
}
#[test]
fn stores() -> Result<()> {
    if !fixture("stores", "file")? {
        return Ok(());
    }
    let p = Profile::parse("agy[t]")?;
    let c = json!({"token":{"access_token":"synthetic","expiry":"2030-01-01T00:00:00Z"}});
    let encoded = json!({"value":format!("go-keyring-base64:{}",STANDARD.encode(c.to_string()))});
    assert!(p.read()?.is_null());
    p.write(&encoded, false, false)?;
    assert_eq!(p.read()?, encoded);
    assert!(p.write(&json!({"value":"not JSON"}), false, false).is_err());
    assert_eq!(read(&p.file)?, c);
    assert_eq!(p.file.metadata()?.permissions().mode() & 0o777, 0o600);
    let p = Profile::parse("pi-fabric[w]")?;
    assert!(Profile::parse("pi-fabric")?.name.is_empty());
    assert!(p.file.ends_with("pi-fabric/auth.json"));
    let c = json!({"anthropic":{"type":"oauth","refresh":"r","access":"a","expires":100}});
    p.write(&c, false, false)?;
    assert!(!p.usable(&p.read()?));
    let p = Profile::parse("amp[t]")?;
    let file = p.dir.join(".local/share/amp/accounts/secrets.json");
    save(&file, &json!({"mcp-oauth-token@x":"local"}))?;
    let access = format!(
        "e30.{}.sig",
        URL_SAFE_NO_PAD.encode(r#"{"exp":1900000000}"#)
    );
    let mut login = json!({"account":{"serverURL":"https://ampcode.com/","userID":"user_1","sessionID":"abc-123","email":"test@example.com"},"access":access,"refresh":"holder-only"});
    p.write(&login, true, false)?;
    assert_eq!(p.read()?, login);
    assert_eq!(p.expiry(&login), Some(1900000000000));
    p.write(&login, false, false)?;
    assert_eq!(p.read()?, p.strip(&login));
    assert_eq!(read(&file)?["mcp-oauth-token@x"], "local");
    assert!(!read(&file)?.to_string().contains("holder-only"));
    login["account"]["sessionID"] = json!("new");
    p.write(&login, true, false)?;
    assert!(!read(&file)?.to_string().contains("abc-123"));
    login["account"]["userID"] = json!("different");
    assert!(p.write(&login, false, false).is_err());
    Ok(())
}
#[test]
fn sqlite() -> Result<()> {
    if !fixture("sqlite", "file")? {
        return Ok(());
    }
    let p = Profile::parse("opencode[t]")?;
    mkdir(p.file.parent().unwrap())?;
    let db = rusqlite::Connection::open(&p.file)?;
    db.execute_batch(
        r#"PRAGMA journal_mode=WAL;
CREATE TABLE credential(id TEXT PRIMARY KEY,integration_id TEXT,value TEXT);
INSERT INTO credential VALUES('mcp','mcp:x','{"type":"oauth","refresh":"keep"}');"#,
    )?;
    let mut c = json!({"rows":[{"id":"oa","integration_id":"openai","value":{"type":"oauth","refresh":"r","access":"a","expires":50}},{"id":"gh","integration_id":"github-copilot","value":{"type":"oauth","refresh":"gh","access":"gh"}}]});
    assert!(p.usable(&c));
    p.write(&c, false, false)?;
    let v = p.read()?;
    assert_eq!(v["rows"][0]["value"]["refresh"], "");
    assert_eq!(v["rows"][0]["value"]["expires"], 0);
    assert_eq!(v["rows"][1]["value"]["refresh"], "gh");
    c["rows"][0]["value"]["access"] = json!("b");
    p.write(&c, true, false)?;
    assert_eq!(p.read()?, c);
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM credential WHERE id='mcp'", [], |r| {
            r.get::<_, i64>(0)
        })?,
        1
    );
    Ok(())
}
#[test]
fn atomic_and_locks() -> Result<()> {
    let t = tempfile::tempdir()?;
    let d = t.path();
    let f = d.join("login");
    let alias = d.join("link");
    atomic(&f, b"first")?;
    symlink(&f, &alias)?;
    atomic(&alias, b"second")?;
    assert!(alias.is_symlink());
    assert_eq!(fs::read_to_string(&f)?, "second");
    assert_eq!(f.metadata()?.permissions().mode() & 0o777, 0o600);
    let lock = d.join("login.lock");
    let handle = Lock::file(&lock)?;
    assert!(fs::File::open(&lock)?.try_lock().is_err());
    drop(handle);
    fs::remove_file(&lock)?;
    mkdir(&lock)?;
    atomic(&d.join("login.lock.reflex-keys"), b"2147483647")?;
    let guard = Lock::dir(&lock, 2, 60)?;
    assert!(Lock::dir(&lock, 0, 60).is_err());
    drop(guard);
    assert!(!lock.exists());
    assert_eq!(
        redact("failed: sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 bad"),
        "failed: […] bad"
    );
    assert_eq!(redact("claude[work]: gen 3"), "claude[work]: gen 3");
    Ok(())
}

#[test]
fn receive_updates_sender_ack() -> Result<()> {
    if !fixture("receive_updates_sender_ack", "file")? {
        return Ok(());
    }
    let me = "air-id";
    let holder = "mini2-id";
    save(
        &root().join("peers.json"),
        &json!({
            "mini2": {"id": holder, "os": "darwin", "at": now()},
            "mini": {"id": "mini-id", "os": "darwin", "at": now()}
        }),
    )?;
    let p = Profile::parse("agy[t]")?;
    let c = json!({"token":{"access_token":"tok1","expiry":"2030-01-01T00:00:00Z"}});
    let encoded = json!({"value":format!("go-keyring-base64:{}", STANDARD.encode(c.to_string()))});
    let payload1 = json!({
        "v": 1, "kind": "copy", "from": holder, "spec": "agy[t]",
        "stamp": {"epoch": 2, "holder": holder, "gen": 10, "full": false},
        "content": encoded
    });
    assert_eq!(ops::receive(&payload1, me)?["kind"], "apply");
    let mut st = p.load()?;
    st.acked.insert(
        "mini-id".into(),
        json!({"name": "mini", "epoch": 2, "gen": 10, "at": now()}),
    );
    p.save(&st)?;
    assert!(ops::receiver_behind(me).is_empty());

    let c2 = json!({"token":{"access_token":"tok2","expiry":"2030-01-01T00:00:00Z"}});
    let encoded2 = json!({"value":format!("go-keyring-base64:{}", STANDARD.encode(c2.to_string()))});
    let payload2 = json!({
        "v": 1, "kind": "copy", "from": holder, "spec": "agy[t]",
        "stamp": {"epoch": 2, "holder": holder, "gen": 11, "full": false},
        "content": encoded2
    });
    assert_eq!(ops::receive(&payload2, me)?["kind"], "apply");
    let st2 = p.load()?;
    assert_eq!(n(&st2.acked[holder], "gen"), 11);
    assert_eq!(s(&st2.acked[holder], "name"), "mini2");
    // Sibling mini is still at gen 10, so watch knows to trigger a catch-up survey.
    assert_eq!(ops::receiver_behind(me), vec![("agy[t]".into(), 2, 11)]);
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn temporary_keychains() -> Result<()> {
    if var("REFLEX_KEYS_KEYCHAIN_TESTS") != "1"
        && var("ISOLATED_KEYS_TEST") != "temporary_keychains"
    {
        return Ok(());
    }
    if !fixture("temporary_keychains", "keychain")? {
        return Ok(());
    }
    let chain = var("REFLEX_KEYS_KEYCHAIN");
    let run_security = |args: &[&str]| -> Result<()> {
        ensure!(
            !chain.is_empty() && Path::new(&chain).starts_with(home()),
            "missing temporary Keychain"
        );
        let r = run(Command::new("/usr/bin/security").args(args), "", 15)?;
        ensure!(r.code == 0, "security failed in synthetic fixture");
        Ok(())
    };
    run_security(&["create-keychain", "-p", "synthetic", &chain])?;
    run_security(&["unlock-keychain", "-p", "synthetic", &chain])?;
    let claude = Profile::parse("claude[t]")?;
    save(&claude.file, &json!({}))?;
    let login =
        json!({"claudeAiOauth":{"accessToken":"a","refreshToken":"r","expiresAt":now()+3600000}});
    claude.write(&login, true, false)?;
    assert_eq!(claude.read()?, login);
    assert!(!claude.file.exists());
    claude.write(&login, false, false)?;
    assert!(!claude.usable(&claude.read()?));
    let agy = Profile::parse("agy[t]")?;
    let path = agy.dir.join("Library/Keychains/reflex-profile.keychain-db");
    mkdir(path.parent().unwrap())?;
    let path = path.to_str().unwrap();
    run_security(&["create-keychain", "-p", "test-profile", path])?;
    run_security(&[
        "add-generic-password",
        "-U",
        "-s",
        "Reflex profile keychain",
        "-a",
        "agy/t",
        "-w",
        "test-profile",
        &chain,
    ])?;
    run_security(&["lock-keychain", path])?;
    let value = json!({"value":r#"{"token":"test"}"#});
    agy.write(&value, false, false)?;
    assert_eq!(agy.read()?, value);
    for c in [path, &chain] {
        run_security(&["delete-keychain", c])?;
    }
    Ok(())
}
