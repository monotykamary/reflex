// Exercise both transports against the shipped binary and its on-disk data.
use anyhow::Result;
use futures_util::StreamExt;
use reqwest::{Client, RequestBuilder};
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    process::{Child, Command},
    time::timeout,
};

const TOKEN: &str = "integration-test-only";
const WAIT: Duration = Duration::from_secs(10);

struct Daemon {
    process: Child,
    data: PathBuf,
    url: String,
    http: Client,
}
impl Daemon {
    async fn start(home: &Path) -> Result<Self> {
        let data = home.join("data");
        let mut process = Command::new(env!("CARGO_BIN_EXE_reflexd"))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", home)
            .env("REFLEX_DATA", &data)
            .env("REFLEX_PORT", "0")
            .env("REFLEX_TOKEN", TOKEN)
            .env("REFLEX_CORE_SOCKET", home.join("absent.sock"))
            .env("REFLEX_SCAN", "/usr/bin/false")
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let mut line = String::new();
        timeout(
            WAIT,
            BufReader::new(process.stdout.take().unwrap()).read_line(&mut line),
        )
        .await??;
        let ready: Value = serde_json::from_str(&line)?;
        let url = ready["ready"]["url"].as_str().unwrap().to_owned();
        let http = Client::builder().timeout(WAIT).no_proxy().build()?;
        Ok(Self {
            process,
            data,
            url,
            http,
        })
    }
    fn get(&self, path: &str) -> RequestBuilder {
        self.http
            .get(format!("{}/api/{path}", self.url))
            .bearer_auth(TOKEN)
    }
    async fn fetch(&self, path: &str) -> Result<Value> {
        Ok(self
            .get(path)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }
    async fn post(&self, path: &str, q: Value) -> Result<Value> {
        Ok(self
            .http
            .post(format!("{}/api/{path}", self.url))
            .bearer_auth(TOKEN)
            .json(&q)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }
    async fn socket(&self, q: Value) -> Result<Value> {
        let mut stream = UnixStream::connect(self.data.join("feed.sock")).await?;
        stream.write_all(format!("{q}\n").as_bytes()).await?;
        let mut reply = String::new();
        timeout(WAIT, BufReader::new(stream).read_line(&mut reply)).await??;
        Ok(serde_json::from_str(&reply)?)
    }
}

#[tokio::test]
async fn unread_replies_alerts_and_restart() -> Result<()> {
    let home = tempfile::tempdir()?;
    let mut d = Daemon::start(home.path()).await?;
    let keys = d.fetch("alerts").await?;
    assert!(keys["publicKey"].is_string() && keys["privateKey"].is_null());
    assert_eq!(
        d.post("alerts", json!({"endpoint":"http://localhost/push"}))
            .await?["ok"],
        false
    );
    let ws = format!("{}/ws/alerts?t={TOKEN}", d.url.replace("http:", "ws:"));
    let (mut alerts, _) = timeout(WAIT, tokio_tungstenite::connect_async(ws)).await??;
    macro_rules! next_ids {
        () => {
            serde_json::from_str::<Value>(timeout(WAIT, alerts.next()).await?.unwrap()?.to_text()?)?
        };
    }
    assert_eq!(next_ids!(), json!([]));
    let posted=d.socket(json!({"op":"post","pane":"t3","kind":"decision","title":"Ship?","mentions":["user"],"options":["Yes","No"]})).await?;
    let id = posted["post"]["id"].as_str().unwrap();
    assert_eq!(next_ids!(), json!([format!("feed:{id}")]));
    assert_eq!(d.fetch("state").await?["feed"]["open"], 1);
    let timeline = d.fetch("feed?scope=timeline").await?;
    assert_eq!(timeline["posts"][0]["priority"], true);
    let reply = d
        .post(
            "feed/reply",
            json!({"id":id,"author":"t2","body":"Looks ready","resolve":false}),
        )
        .await?;
    let rid = reply["post"]["replies"][0]["id"].as_str().unwrap();
    assert_eq!(
        next_ids!(),
        json!([format!("feed:{id}"), format!("feed:{id}/{rid}")])
    );
    assert_eq!(
        d.post("feed/read", json!({"id":id,"replyIds":[]})).await?["ok"],
        false
    );
    assert_eq!(
        d.post("feed/read", json!({"id":id,"replyIds":[rid]}))
            .await?["ok"],
        true
    );
    assert_eq!(next_ids!(), json!([]));
    assert_eq!(
        d.socket(json!({"op":"prefs","rules":"prioritize reviews"}))
            .await?["ok"],
        true
    );
    for name in ["feed.sock", "feed.json", "web-push.json"] {
        assert_eq!(
            fs::metadata(d.data.join(name))?.permissions().mode() & 0o777,
            0o600
        );
    }
    d.process.kill().await?;
    let d = Daemon::start(home.path()).await?;
    assert_eq!(d.fetch("alerts").await?, keys);
    let timeline = d.fetch("feed?scope=timeline").await?;
    assert_eq!(timeline["prefs"]["rules"], "prioritize reviews");
    assert_eq!(timeline["open"], 0);
    let post = &timeline["posts"][0];
    assert_eq!(post["id"], id);
    assert_eq!(post["read"], true);
    assert_eq!(post["priority"], false);
    assert_eq!(post["needsAnswer"], true);
    let choice = &post["options"][0]["key"];
    let resolved = d
        .post("feed/reply", json!({"id":id,"choiceKey":choice}))
        .await?;
    assert_eq!(resolved["post"]["status"], "resolved");
    let show = d.socket(json!({"op":"show","id":id})).await?;
    assert_eq!(show["post"]["replies"][1]["body"], "Yes");
    let second = d
        .post("feed/post", json!({"pane":"t3","title":"Follow-up"}))
        .await?;
    let other = &second["post"]["id"];
    assert_ne!(other, id);
    assert_eq!(
        d.post("feed/snooze", json!({"id":other,"minutes":20}))
            .await?["ok"],
        true
    );
    assert_eq!(d.fetch("feed").await?["open"], 0);
    assert_eq!(
        d.socket(json!({"op":"dismiss","id":other,"lessLikeThis":true}))
            .await?["post"]["status"],
        "dismissed"
    );
    Ok(())
}

#[tokio::test]
async fn media_ranges_access_and_playback_position() -> Result<()> {
    let home = tempfile::tempdir()?;
    let d = Daemon::start(home.path()).await?;
    let clip = home.path().join("my clip.mp4");
    fs::write(&clip, b"0123456789")?;
    let posted = d
        .post(
            "feed/post",
            json!({"pane":"t3","title":"Review","media":[clip]}),
        )
        .await?;
    assert_eq!(posted["post"]["media"][0]["kind"], "video");
    let media = || d.get("media").query(&[("path", &clip)]);
    let r = media().header("Range", "bytes=2-5").send().await?;
    assert_eq!(r.status(), 206);
    assert_eq!(r.headers()["content-range"], "bytes 2-5/10");
    assert_eq!(r.headers()["content-type"], "video/mp4");
    assert_eq!(r.bytes().await?.as_ref(), b"2345");
    assert_eq!(
        media()
            .header("Range", "bytes=-2")
            .send()
            .await?
            .bytes()
            .await?
            .as_ref(),
        b"89"
    );
    assert_eq!(
        media().header("Range", "bytes=10-").send().await?.status(),
        416
    );
    assert_eq!(
        d.http
            .get(format!("{}/api/media", d.url))
            .query(&[("path", &clip)])
            .send()
            .await?
            .status(),
        401
    );
    let secret = home.path().join(".ssh/private.mp4");
    fs::create_dir(secret.parent().unwrap())?;
    fs::write(&secret, b"restricted")?;
    let link = home.path().join("link.mp4");
    std::os::unix::fs::symlink(&secret, &link)?;
    for path in [secret, link] {
        assert_eq!(
            d.get("media")
                .query(&[("path", path)])
                .send()
                .await?
                .status(),
            403
        );
    }
    let reply=d.post("feed/reply",json!({"id":posted["post"]["id"],"mediaIndex":1,"mediaTimeMs":1234,"body":"At this frame","resolve":false})).await?;
    let r = &reply["post"]["replies"][0];
    assert_eq!(r["mediaPath"], json!(clip));
    assert_eq!(r["mediaTimeMs"], 1234);
    assert_eq!(r["mediaCount"], 1);
    Ok(())
}

#[tokio::test]
async fn directed_delivery_sync_and_upload() -> Result<()> {
    let home = tempfile::tempdir()?;
    let d = Daemon::start(home.path()).await?;
    let upload = d
        .post("upload", json!({"dataUrl":"data:image/png;base64,YWJj"}))
        .await?;
    assert_eq!(upload["bytes"], 3);
    let path = upload["path"].as_str().unwrap();
    assert_eq!(
        d.get("media")
            .query(&[("path", path)])
            .send()
            .await?
            .bytes()
            .await?
            .as_ref(),
        b"abc"
    );
    let posted=d.socket(json!({"op":"post","pane":"t1","mentions":["t2"],"title":"Review","body":format!("Preview ![image]({path})")})).await?;
    let mut post = posted["post"].clone();
    assert_eq!(post["media"][0]["path"], path);
    assert_eq!(post["userUrgency"], "ignore");
    let peek = json!({"op":"feed","pane":"t2","peek":true});
    let other = d.socket(json!({"op":"feed","pane":"t3"})).await?;
    assert_eq!(other["items"], json!([]));
    let item = d.socket(peek.clone()).await?;
    assert_eq!(item["items"][0]["urgency"], "urgent");
    assert_eq!(
        d.socket(json!({"op":"feed","pane":"t2"})).await?["items"],
        item["items"]
    );
    assert_eq!(d.socket(peek).await?["items"], json!([]));
    let id = post["id"].clone();
    post["status"] = json!("resolved");
    post["replies"] = json!([{"author":"t5","body":"Reviewed","id":"peer-reply","at":post["at"]}]);
    let merge = json!({"op":"sync","fromHost":"peer","posts":[post],"prefs":{"rules":"keep decisions","likedExamples":["Review"]}});
    assert_eq!(d.socket(merge.clone()).await?["changed"], true);
    assert_eq!(d.socket(merge).await?["changed"], false);
    let show = d.socket(json!({"op":"show","id":id})).await?;
    assert_eq!(show["post"]["status"], "resolved");
    assert_eq!(show["post"]["replies"][0]["author"], "peer/t5");
    let prefs = d.fetch("feed/prefs").await?;
    assert_eq!(prefs["prefs"]["rules"], "keep decisions");
    Ok(())
}

#[tokio::test]
async fn agy_mid_turn_and_background_stop_foreground_idle_delivery() -> Result<()> {
    use std::sync::Arc;
    use tokio::{
        net::UnixListener,
        sync::{mpsc, Mutex},
    };

    let home = tempfile::tempdir()?;
    let core_sock = home.path().join("core.sock");
    let core = UnixListener::bind(&core_sock)?;
    let (sent_tx, mut sent_rx) = mpsc::unbounded_channel::<String>();
    let core_task = tokio::spawn(async move {
        let sent_tx = Arc::new(sent_tx);
        let term = Arc::new(Mutex::new(json!({
            "address": "t1tv",
            "name": "agy-test",
            "state": "live",
            "cwd": "/repo",
            "status": {"app": "antigravity", "state": "working"},
            "labels": {"reflex.kind": "agy", "reflex.profile": "tom"},
        })));
        while let Ok((mut conn, _)) = core.accept().await {
            let sent_tx = sent_tx.clone();
            let term = term.clone();
            tokio::spawn(async move {
                let mut line = String::new();
                if BufReader::new(&mut conn).read_line(&mut line).await.is_err() {
                    return;
                }
                let Ok(req) = serde_json::from_str::<Value>(&line) else {
                    return;
                };
                let t = term.lock().await.clone();
                let resp = match req["method"].as_str().unwrap_or("") {
                    "terminal.list" => json!({"result": {"machines": [], "terminals": [t]}}),
                    "terminal.get" => json!({"result": t}),
                    "terminal.send" => {
                        let _ = sent_tx.send(
                            req["params"]["text"]
                                .as_str()
                                .unwrap_or_default()
                                .to_owned(),
                        );
                        json!({"result": {"ok": true}})
                    }
                    _ => json!({"result": {}}),
                };
                let _ = conn.write_all(format!("{resp}\n").as_bytes()).await;
            });
        }
    });

    let data = home.path().join("data");
    let mut process = Command::new(env!("CARGO_BIN_EXE_reflexd"))
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", home.path())
        .env("REFLEX_DATA", &data)
        .env("REFLEX_PORT", "0")
        .env("REFLEX_TOKEN", TOKEN)
        .env("REFLEX_CORE_SOCKET", &core_sock)
        .env("REFLEX_SCAN", "/usr/bin/false")
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut line = String::new();
    timeout(
        WAIT,
        BufReader::new(process.stdout.take().unwrap()).read_line(&mut line),
    )
    .await??;
    let ready: Value = serde_json::from_str(&line)?;
    let url = ready["ready"]["url"].as_str().unwrap().to_owned();
    let http = Client::builder().timeout(WAIT).no_proxy().build()?;
    let d = Daemon {
        process,
        data,
        url,
        http,
    };

    // Wait for reflexd to observe the working AGY pane from core.sock.
    timeout(WAIT, async {
        loop {
            if let Ok(state) = d.fetch("state").await {
                if state["agents"]
                    .as_array()
                    .is_some_and(|xs| xs.iter().any(|a| a["pane"] == "t1tv"))
                {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;

    // Post authored from a checkout subdirectory while pane cwd is /repo.
    let posted = d
        .socket(json!({
            "op": "post",
            "pane": "t1tv",
            "title": "Hero redesign",
            "cwd": "/checkouts/wave3"
        }))
        .await?;
    let id = posted["post"]["id"].as_str().unwrap().to_owned();

    // 1. User leaves 3 comments while AGY is actively working -> queued in outbox.
    for i in 1..=3 {
        let r = d
            .post(
                "feed/reply",
                json!({"id": id, "body": format!("Comment {i}"), "resolve": false}),
            )
            .await?;
        assert_eq!(r["queued"], true, "{r}");
        assert_eq!(r["delivered"], false, "{r}");
    }

    // 2. AGY PreInvocation (mid_turn) delivers all 3 comments in order & confirms on `+`.
    {
        let mut s = UnixStream::connect(d.data.join("feed.sock")).await?;
        s.write_all(
            format!(
                "{}\n",
                json!({"op":"mid_turn","pane":"t1tv","harness":"agy","session":"conv-1"})
            )
            .as_bytes(),
        )
        .await?;
        let mut buf = String::new();
        timeout(WAIT, BufReader::new(&mut s).read_line(&mut buf)).await??;
        let msg: Value = serde_json::from_str(&buf)?;
        let reason = msg["reason"].as_str().unwrap();
        assert!(
            reason.find("Comment 1").unwrap() < reason.find("Comment 2").unwrap()
                && reason.find("Comment 2").unwrap() < reason.find("Comment 3").unwrap(),
            "{reason}"
        );
        s.write_all(b"+").await?;
    }
    let show = d.socket(json!({"op": "show", "id": id})).await?;
    for r in show["post"]["replies"].as_array().unwrap() {
        assert_eq!(r["delivered"], true);
        assert_eq!(r["queued"], false);
    }

    // 3. AGY Stop with fullyIdle=false (background task still running): nothing to duplicate,
    //    and foreground_idle arms cleanly.
    {
        let mut s = UnixStream::connect(d.data.join("feed.sock")).await?;
        s.write_all(
            format!(
                "{}\n",
                json!({
                    "op": "turn_end",
                    "pane": "t1tv",
                    "harness": "agy",
                    "session": "conv-1",
                    "fullyIdle": false,
                    "canPreInvoke": true
                })
            )
            .as_bytes(),
        )
        .await?;
        let mut buf = String::new();
        timeout(WAIT, BufReader::new(&mut s).read_line(&mut buf)).await??;
        assert!(buf.is_empty(), "expected no duplicate Stop delivery: {buf}");
    }

    // 4. User comments while AGY is parked waiting on the background task -> pushes IMMEDIATELY!
    let r4 = d
        .post(
            "feed/reply",
            json!({"id": id, "body": "Immediate while bg task runs", "resolve": false}),
        )
        .await?;
    assert_eq!(r4["delivered"], true, "{r4}");
    assert_eq!(r4["queued"], false, "{r4}");
    let pushed = timeout(WAIT, sent_rx.recv()).await?.unwrap();
    assert!(pushed.contains("Immediate while bg task runs"), "{pushed}");

    // 5. Next comment immediately after queues cleanly (foreground_idle was consumed on send).
    let r5 = d
        .post(
            "feed/reply",
            json!({"id": id, "body": "Follow-up mid-turn", "resolve": false}),
        )
        .await?;
    assert_eq!(r5["queued"], true, "{r5}");
    assert_eq!(r5["delivered"], false, "{r5}");

    core_task.abort();
    Ok(())
}
