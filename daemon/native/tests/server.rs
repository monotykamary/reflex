#[path = "../src/contracts.rs"]
mod contracts;
use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use reqwest::{redirect::Policy, Client};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    time::timeout,
};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, Message},
};

#[tokio::test]
async fn identity_grants_state_and_phone() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    std::fs::create_dir(root.join("machines"))?;
    std::fs::write(root.join("machines/list"), "box\n")?;
    std::fs::write(
        root.join("machines/box.folders"),
        "box:/src/rx\trx\t0\tmain\t1\ttest\twork\nother:/src/hide\thide\t0\tmain\t1\ttest\twork\n",
    )?;
    let secret = "never-log-this";
    std::fs::write(root.join("index.html"), "test home")?;
    std::fs::write(root.join("pair.txt"), "abcd")?;
    let mut child = Command::new(env!("CARGO_BIN_EXE_reflexd"))
        .env_clear()
        .env("HOME", root)
        .env("PATH", "/usr/bin:/bin")
        .env("REFLEX_TOKEN", secret)
        .env("REFLEX_WEB", root)
        .env("REFLEX_DATA", root)
        .env("REFLEX_CORE_SOCKET", root.join("missing"))
        .env("REFLEX_SCAN", "/usr/bin/false")
        .env("REFLEX_PORT", "0")
        .env("REFLEX_UNDO_MS", "30000")
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .spawn()?;
    let mut line = String::new();
    timeout(
        Duration::from_secs(15),
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line),
    )
    .await??;
    assert!(!line.contains(secret));
    let ready: Value = serde_json::from_str(&line)?;
    let url = ready["ready"]["url"].as_str().unwrap();
    let c = Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()?;
    let get = |path: &str| c.get(format!("{url}{path}"));
    let post = |path: &str| c.post(format!("{url}/api/{path}")).bearer_auth(secret);
    assert_eq!(get("/").send().await?.text().await?, "test home");
    assert_eq!(get("/api/state").send().await?.status(), 401);
    assert_eq!(
        get("/api/health").send().await?.json::<Value>().await?["service"],
        "reflexd"
    );
    let pair = || {
        c.post(format!("{url}/api/pair"))
            .json(&json!({"code":"abcd"}))
    };
    let a = pair().send().await?;
    let cookie = a.headers()["set-cookie"]
        .to_str()?
        .split(';')
        .next()
        .unwrap();
    assert_eq!(pair().send().await?.status(), 403);
    assert_eq!(
        c.post(format!("{url}/api/note"))
            .header("cookie", cookie)
            .header("origin", "https://unrelated.invalid")
            .send()
            .await?
            .status(),
        403
    );
    assert_eq!(
        get("/api/send?pane=t1&text=unexpected")
            .header("cookie", cookie)
            .send()
            .await?
            .status(),
        405
    );
    let grant = post("auth/grant").send().await?.json::<Value>().await?;
    let bootstrap = format!("/?g={}&other=1", grant["grant"].as_str().unwrap());
    let res = get(&bootstrap).send().await?;
    assert_eq!(res.status(), 302);
    assert_eq!(res.headers()["location"], "/?other=1");
    assert!(res.headers()["set-cookie"].to_str()?.contains("HttpOnly"));
    assert!(get(&bootstrap)
        .send()
        .await?
        .headers()
        .get("set-cookie")
        .is_none());
    timeout(Duration::from_secs(5), async {
        loop {
            let reply = get("/api/folders?machine=box")
                .bearer_auth(secret)
                .send()
                .await?
                .json::<Value>()
                .await?;
            if reply["folders"][0]["path"] == "box:/src/rx" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        Ok::<(), anyhow::Error>(())
    })
    .await??;
    let all = get("/api/folders")
        .bearer_auth(secret)
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(all["folders"].as_array().unwrap().len(), 1);
    let note = post("note")
        .json(&json!({"title":"hello","body":"test"}))
        .send()
        .await?
        .json::<Value>()
        .await?;
    let state = || get("/api/state").bearer_auth(secret);
    assert_eq!(
        state().send().await?.json::<Value>().await?["inbox"][0]["id"],
        note["item"]
    );
    post("dismiss")
        .json(&note)
        .send()
        .await?
        .error_for_status()?;
    let project = post("spawn")
        .json(&json!({"newFolder":"Cancelled project","kind":"claude"}))
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    assert_eq!(
        post("cancel")
            .json(&json!({"id":project["id"]}))
            .send()
            .await?
            .json::<Value>()
            .await?["cancelled"],
        true
    );
    assert!(!root.join("Cancelled project").exists());
    let pending = post("send")
        .json(&json!({"pane":"t55","text":"hello"}))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(
        post("cancel")
            .json(&json!({"id":pending["id"]}))
            .send()
            .await?
            .json::<Value>()
            .await?["cancelled"],
        true
    );
    let current = state().send().await?.json::<Value>().await?;
    assert_eq!(current["inbox"], json!([]));
    assert_eq!(current["pending"], json!([]));
    let ws = |path: &str| {
        let mut r = format!("{}/ws/{}", url.replace("http://", "ws://"), path)
            .into_client_request()
            .unwrap();
        r.headers_mut().insert("origin", url.parse().unwrap());
        r.headers_mut()
            .insert("authorization", format!("Bearer {secret}").parse().unwrap());
        r
    };
    let (mut stream, _) = connect_async(ws("state")).await?;
    let first = timeout(Duration::from_secs(3), stream.next())
        .await?
        .unwrap()?;
    assert_eq!(
        serde_json::from_str::<Value>(first.to_text()?)?["undo"],
        30000
    );
    let initial: contracts::StateInfo = serde_json::from_str(first.to_text()?)?;
    assert_eq!(initial.version, Some(1));
    let notice = post("note")
        .json(&json!({"title":"streamed","body":"new state"}))
        .send()
        .await?
        .json::<Value>()
        .await?;
    timeout(Duration::from_secs(4), async {
        loop {
            let frame = stream.next().await.unwrap()?;
            let update: contracts::StateInfo = serde_json::from_str(frame.to_text()?)?;
            if update.inbox.iter().any(|i| i.title == "streamed") {
                break;
            }
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    let (mut resumed, _) = connect_async(ws("state")).await?;
    let current = timeout(Duration::from_secs(3), resumed.next())
        .await?
        .unwrap()?;
    let snapshot: contracts::StateInfo = serde_json::from_str(current.to_text()?)?;
    assert!(snapshot.inbox.iter().any(|i| i.title == "streamed"));
    post("dismiss")
        .json(&notice)
        .send()
        .await?
        .error_for_status()?;
    let timeline = get("/api/feed?scope=timeline")
        .bearer_auth(secret)
        .send()
        .await?
        .json::<contracts::FeedSnapshotResponse>()
        .await?;
    assert!(timeline.ok);
    let (mut viewer, _) = connect_async(ws("phone/viewer")).await?;
    viewer.send(Message::Text("qr".into())).await?;
    let invite = timeout(Duration::from_secs(3), viewer.next())
        .await?
        .unwrap()?;
    let ticket = serde_json::from_str::<Value>(invite.to_text()?)?["ticket"]
        .as_str()
        .unwrap()
        .to_owned();
    let (mut phone, _) = connect_async(ws("phone/source")).await?;
    phone.send(Message::Text(ticket.into())).await?;
    assert_eq!(
        timeout(Duration::from_secs(3), phone.next())
            .await?
            .unwrap()?
            .to_text()?,
        "joined"
    );
    phone.send(Message::Binary(vec![1, 2, 3].into())).await?;
    assert_eq!(
        timeout(Duration::from_secs(3), viewer.next())
            .await?
            .unwrap()?
            .into_data()
            .as_ref(),
        &[1, 2, 3]
    );
    child.kill().await?;
    Ok(())
}

#[tokio::test]
async fn desktop_starts_before_keychain_and_decisions_resume() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    use tokio::io::AsyncWriteExt;
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let jev = root.join("jev");
    std::fs::write(
        &jev,
        r#"#!/bin/sh
read -r line
test "$GEMINI_API_KEY" = "fixture-key" || exit 1
if test -f "$HOME/reply"; then exec cat "$HOME/reply"; fi
echo '{"id":1,"ok":true,"result":{"answers":{"ready":{"choice":"yes"}}}}'
"#,
    )?;
    std::fs::set_permissions(&jev, std::fs::Permissions::from_mode(0o700))?;
    let mut child = Command::new(env!("CARGO_BIN_EXE_reflexd"))
        .env_clear()
        .env("HOME", root)
        .env("PATH", "/usr/bin:/bin")
        .env("REFLEX_TOKEN", "test-secret")
        .env("REFLEX_WEB", root)
        .env("REFLEX_DATA", root)
        .env("REFLEX_CORE_SOCKET", root.join("missing"))
        .env("REFLEX_PORT", "0")
        .env("REFLEX_EXIT_WITH_PARENT", "1")
        .env("DECISION_PROVIDER", "gemini")
        .env("REFLEX_DECISION_KEY_STDIN", "GEMINI_API_KEY")
        .env("REFLEX_JEV", jev)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut line = String::new();
    timeout(
        Duration::from_secs(10),
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line),
    )
    .await??;
    let ready: Value = serde_json::from_str(&line)?;
    let url = ready["ready"]["url"].as_str().unwrap();
    let c = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()?;
    let ping = || {
        c.post(format!("{url}/api/jev/ping"))
            .bearer_auth("test-secret")
            .json(&json!({}))
            .send()
    };
    let pending = tokio::spawn(ping());
    let health: Value = c
        .get(format!("{url}/api/health"))
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(health["ok"], true);
    #[cfg(target_os = "macos")]
    assert_eq!(health["desktopRelay"], true);
    assert!(!pending.is_finished());
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"fixture-key")
        .await?;
    for response in [pending.await??, ping().await?] {
        let result: Value = response.json().await?;
        assert_eq!(result["ok"], true, "{result}");
    }
    for (reply, expected) in [
        (
            json!({"status":"error","httpStatus":429,"error":{"message":"private"},"raw":"private"}),
            "HTTP 429",
        ),
        (
            json!({"status":"error","httpStatus":200}),
            "could not interpret",
        ),
        (json!({"answers":{}}), "lacked a valid readiness answer"),
        (
            json!({"answers":{"ready":{"choice":"no"}}}),
            "answered ‘no’",
        ),
    ] {
        let frame = json!({"id":1,"ok":true,"result":reply});
        std::fs::write(root.join("reply"), format!("{frame}\n"))?;
        let result: Value = ping().await?.json().await?;
        assert_eq!(result["ok"], false);
        assert!(
            result["error"].as_str().unwrap().contains(expected),
            "{result}"
        );
        assert!(!result.to_string().contains("private"));
    }
    Ok(())
}
