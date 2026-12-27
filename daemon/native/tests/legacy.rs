//! Exercise the old herdr socket through the public HTTP entry point.
use anyhow::Result;
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::UnixListener,
    process::Command,
    time::timeout,
};

#[tokio::test]
async fn legacy_launch_and_bind_diagnostic() -> Result<()> {
    let dir = tempfile::tempdir_in("/tmp")?;
    let sock = dir.path().join("herdr.sock");
    let listener = UnixListener::bind(&sock)?;
    let (tx, mut messages) = tokio::sync::mpsc::channel(8);
    let serve = tokio::spawn(async move {
        loop {
            let (mut conn, _) = listener.accept().await?;
            let mut line = String::new();
            BufReader::new(&mut conn).read_line(&mut line).await?;
            let req: Value = serde_json::from_str(&line)?;
            let result = match req["method"].as_str().unwrap_or_default() {
                "agent.list" => json!({"agents":[]}),
                method => {
                    tx.send(req.clone()).await?;
                    match method {
                        "workspace.create" => json!({"root_pane":{"pane_id":"1:2"}}),
                        "agent.get" => json!({"agent":{"agent_status":"idle"}}),
                        _ => json!({}),
                    }
                }
            };
            conn.write_all(format!("{}\n", json!({"result":result,"id":req["id"]})).as_bytes())
                .await?;
        }
        #[allow(unreachable_code)]
        Ok::<(), anyhow::Error>(())
    });
    let daemon = || {
        let mut c = Command::new(env!("CARGO_BIN_EXE_reflexd"));
        c.env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", dir.path())
            .env("REFLEX_PORT", "0")
            .env("REFLEX_TOKEN", "fixture")
            .env("REFLEX_DATA", dir.path())
            .env("REFLEX_SCAN", "/usr/bin/false")
            .env("REFLEX_BACKEND", "herdr")
            .env("REFLEX_HERDR_SOCKET", &sock)
            .stdout(Stdio::piped())
            .kill_on_drop(true);
        c
    };
    let mut child = daemon().spawn()?;
    let mut line = String::new();
    timeout(
        Duration::from_secs(10),
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line),
    )
    .await??;
    let ready: Value = serde_json::from_str(&line)?;
    let port = ready["ready"]["port"].to_string();
    let conflict = daemon().env("REFLEX_PORT", &port).output().await?;
    assert!(!conflict.status.success());
    let last = String::from_utf8(conflict.stderr)?.to_lowercase();
    assert!(
        last.contains("cannot listen on") && last.contains("in use"),
        "{last}"
    );
    reqwest::Client::new()
        .post(format!("http://127.0.0.1:{port}/api/resume"))
        .bearer_auth("fixture")
        .json(&json!({"cwd":"/tmp","kind":"pi","session":"abc","mode":"resume","text":"hello"}))
        .send()
        .await?
        .error_for_status()?;
    for method in [
        "workspace.create",
        "agent.start",
        "agent.get",
        "agent.prompt",
    ] {
        let msg = timeout(Duration::from_secs(5), messages.recv())
            .await?
            .unwrap();
        assert_eq!(msg["method"], method);
        if method == "agent.start" {
            assert_eq!(msg["params"]["args"], json!(["--session", "abc"]));
        }
        if method == "agent.prompt" {
            assert_eq!(msg["params"]["text"], "hello");
        }
    }
    let parent = dir.path().join("projects");
    std::fs::create_dir(&parent)?;
    std::fs::write(
        dir.path().join("settings.json"),
        json!({"newFolderParent":parent}).to_string(),
    )?;
    let client = reqwest::Client::new();
    let api = |path: &str| {
        client
            .post(format!("http://127.0.0.1:{port}/api/{path}"))
            .bearer_auth("fixture")
    };
    let config: Value = api("config").json(&json!({})).send().await?.json().await?;
    assert_eq!(config["newFolderParent"], json!(parent));
    assert_eq!(config["canCreateFolder"], true);
    std::os::unix::fs::symlink("missing", parent.join("link"))?;
    for name in [
        "",
        ".",
        "..",
        "../bad",
        "/tmp",
        "a/b",
        "a\\b",
        "box:bad",
        "link",
        "bad\tname",
    ] {
        let res = api("spawn").json(&json!({"newFolder":name})).send().await?;
        assert_eq!(res.status(), 400, "{name:?}");
    }
    let project = json!({"newFolder":"New project","kind":"pi"});
    api("spawn")
        .json(&project)
        .send()
        .await?
        .error_for_status()?;
    let msg = timeout(Duration::from_secs(5), messages.recv())
        .await?
        .unwrap();
    assert_eq!(msg["method"], "workspace.create");
    let child_dir = parent.join("New project");
    assert_eq!(msg["params"]["cwd"], json!(child_dir));
    assert!(child_dir.is_dir());
    assert_eq!(api("spawn").json(&project).send().await?.status(), 400);
    serve.abort();
    child.kill().await?;
    Ok(())
}
