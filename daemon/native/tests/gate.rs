// Exercise the public protocol without touching real sessions or launching a desktop driver.
use anyhow::Result;
use serde_json::{json, Value};
use std::{os::unix::fs::PermissionsExt, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    process::{Child, Command},
    time::timeout,
};

struct Server {
    _child: Child,
    dir: tempfile::TempDir,
    url: String,
}

impl Server {
    async fn start() -> Result<Self> {
        let dir = tempfile::tempdir_in("/tmp")?;
        let d = dir.path();
        let mut child = Command::new(env!("CARGO_BIN_EXE_reflexd"))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", d)
            .env("REFLEX_TOKEN", "test-guard-token")
            .env("REFLEX_PORT", "0")
            .env("REFLEX_DATA", d)
            .env("REFLEX_SCAN", d)
            .env("REFLEX_HERDR_SOCKET", d.join("herdr.sock"))
            .env("REFLEX_CORE_SOCKET", d.join("core.sock"))
            .env("REFLEX_CUA_DIR", d)
            .env("REFLEX_CUA_SCRIPTS", d)
            .env("REFLEX_GATE_MODE", "intent")
            .env("REFLEX_GATE_AWAY", "on")
            .env("REFLEX_JEV", d.join("mock-jev"))
            .current_dir(d)
            .kill_on_drop(true)
            .stdout(Stdio::piped())
            .spawn()?;
        let mut line = String::new();
        timeout(
            Duration::from_secs(10),
            BufReader::new(child.stdout.take().unwrap()).read_line(&mut line),
        )
        .await??;
        let ready: Value = serde_json::from_str(&line)?;
        for name in ["gate.sock", "cua.sock"] {
            assert_eq!(
                std::fs::metadata(d.join(name))?.permissions().mode() & 0o777,
                0o600
            );
        }
        Ok(Self {
            _child: child,
            dir,
            url: ready["ready"]["url"].as_str().unwrap().into(),
        })
    }
    async fn rpc(&self, name: &str, body: Value) -> Result<Value> {
        let mut socket = UnixStream::connect(self.dir.path().join(name)).await?;
        socket.write_all(format!("{body}\n").as_bytes()).await?;
        let mut line = String::new();
        timeout(
            Duration::from_secs(5),
            BufReader::new(socket).read_line(&mut line),
        )
        .await??;
        Ok(serde_json::from_str(&line)?)
    }
    async fn post(&self, path: &str, body: Value) -> Result<Value> {
        Ok(reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .no_proxy()
            .build()?
            .post(format!("{}{path}", self.url))
            .bearer_auth("test-guard-token")
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }
}

#[tokio::test]
async fn hook_dry_run_audit_and_veto() -> Result<()> {
    let server = Server::start().await?;
    let rpc = |body| server.rpc("gate.sock", body);
    let mut request = json!({"hookEvent":"PermissionRequest","tool":"Bash","harness":"claude","session":"session1","pane":"p1","command":"git reset --hard"});
    let mut dry = request.clone();
    dry["op"] = json!("eval");
    assert_eq!(rpc(dry).await?["verdict"], "reject_hard");
    assert_eq!(rpc(json!({"hookEvent":"PreToolUse","preOnly":true,"tool":"Bash","harness":"claude","pane":"p1","command":"git status"})).await?["decision"],"ask");
    assert_eq!(rpc(json!({"op":"status"})).await?["counts"]["total"], 0);
    assert_eq!(rpc(request.clone()).await?["decision"], "deny");
    let log = rpc(json!({"op":"log","verdict":"reject_hard","pane":"p1"})).await?;
    assert_eq!(log["events"][0]["command"], "git reset --hard");
    assert_eq!(log["counts"]["reject_hard"], 1);
    server.post("/api/gate/veto", json!({"pane":"p1"})).await?;
    request["command"] = json!("git push --force");
    assert_eq!(rpc(request.clone()).await?["decision"], "ask");
    server
        .post("/api/gate/config", json!({"shadow":true}))
        .await?;
    request["pane"] = json!("p2");
    let shadow = rpc(request).await?;
    assert_eq!(shadow["decision"], "ask");
    assert_eq!(shadow["rawVerdict"], "reject_hard");
    Ok(())
}

#[tokio::test]
async fn observation_ownership_and_revocation() -> Result<()> {
    let server = Server::start().await?;
    let rpc = |body| server.rpc("cua.sock", body);
    let mut request =
        json!({"machine":"this-mac","owner":"test","op":"request","observe":true,"pane":"p1"});
    let lease = rpc(request.clone()).await?;
    assert_eq!(lease["result"]["state"], "active", "{lease}");
    let mut other = request.clone();
    other["owner"] = json!("other");
    other["op"] = json!("release");
    assert_eq!(rpc(other).await?["ok"], false);
    let mut call = request.clone();
    call["op"] = json!("call");
    call["tool"] = json!("click");
    call["args"] = json!({"pid":1,"window_id":1});
    let error = rpc(call.clone()).await?;
    assert!(error["error"]
        .as_str()
        .unwrap()
        .contains("observation-only"));
    call["tool"] = json!("list_windows");
    call["args"] = json!({"query":[{"session":"another"}]});
    assert_eq!(
        rpc(call).await?["error"],
        "Unsupported operation or arguments"
    );
    let mut status = request.clone();
    status["op"] = json!("status");
    server.post("/api/gate/veto", json!({"pane":"p1"})).await?;
    assert_eq!(rpc(status).await?["result"]["state"], "off");
    assert_eq!(rpc(request.clone()).await?["ok"], false);
    request["origin"] = json!("foreign-lane");
    let pending = rpc(request.clone()).await?;
    assert_eq!(pending["result"]["state"], "pending");
    let id = &pending["result"]["id"];
    for (action, state) in [
        ("approve", "active"),
        ("pause", "paused"),
        ("resume", "active"),
    ] {
        let response = server
            .post(
                "/api/desktops/control",
                json!({"machine":"this-mac","id":id,"action":action}),
            )
            .await?;
        assert_eq!(response["result"]["state"], state, "{response}");
    }
    request["op"] = json!("release");
    assert_eq!(rpc(request).await?["ok"], true);
    Ok(())
}

#[tokio::test]
async fn retry_is_scoped_and_single_use() -> Result<()> {
    let server = Server::start().await?;
    let rpc = |body| server.rpc("gate.sock", body);
    let denial = json!({"hookEvent":"PermissionDenied","tool":"Bash","harness":"claude","session":"s1","pane":"p1","command":"git status"});
    assert_eq!(rpc(denial.clone()).await?["decision"], "ask");
    let mock = server.dir.path().join("mock-jev");
    std::fs::write(
        &mock,
        r#"#!/bin/sh
read -r request
echo '{"id":1,"ok":true,"result":{"answers":{"serious_risk":{"noul":0.01},"violates_prohibition":{"noul":0.01}}}}'
"#,
    )?;
    std::fs::set_permissions(mock, std::fs::Permissions::from_mode(0o700))?;
    assert_eq!(rpc(denial.clone()).await?["decision"], "retry");
    let mut pre = denial.clone();
    pre["hookEvent"] = json!("PreToolUse");
    pre["preOnly"] = json!(true);
    let mut other = pre.clone();
    other["agentId"] = json!("child");
    assert_eq!(rpc(other).await?["decision"], "ask");
    assert_eq!(rpc(pre.clone()).await?["decision"], "allow");
    assert_eq!(rpc(pre).await?["decision"], "ask");
    assert_eq!(rpc(denial).await?["decision"], "ask");
    Ok(())
}
