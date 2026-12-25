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
    let receipt = d
        .post(
            "feed/playback",
            json!({"id":posted["post"]["id"],"mediaPath":clip,"result":"opened"}),
        )
        .await?;
    let results = receipt["post"]["media"][0]["playback"].as_object().unwrap();
    assert_eq!(results.values().next().unwrap()["result"], "opened");
    assert_eq!(
        d.post(
            "feed/playback",
            json!({"id":posted["post"]["id"],"mediaPath":"absent","result":"opened"})
        )
        .await?["ok"],
        false
    );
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
                if BufReader::new(&mut conn)
                    .read_line(&mut line)
                    .await
                    .is_err()
                {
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

#[tokio::test]
async fn board_pages_retries_and_late_replies() -> Result<()> {
    let home = tempfile::tempdir()?;
    let mut d = Daemon::start(home.path()).await?;
    let posts: Vec<_> = (0..105).map(|i| json!({"id":format!("old{i}"),"updatedAt":i,"status":"resolved","replies":[],"media":[]})).collect();
    let sync = json!({"op":"sync","fromHost":"other.local","toName":"mac","posts":posts});
    assert_eq!(d.socket(sync).await?["ok"], true);
    let page = |offset, limit| json!({"op":"feed","scope":"all","includeClosed":true,"peek":true,"offset":offset,"limit":limit});
    assert_eq!(
        d.socket(page(0, 1200)).await?["posts"]
            .as_array()
            .unwrap()
            .len(),
        105
    );
    for offset in [0, 50, 100] {
        let r = d.socket(page(offset, 50)).await?;
        assert_eq!(r["posts"][0]["id"], format!("old{}", 104 - offset));
        assert_eq!(r["remaining"], (55i32 - offset).max(0));
    }
    assert_eq!(d.socket(page(106, 50)).await?["posts"], json!([]));
    let q = json!({"op":"post","title":"first","idempotencyKey":"trial-1"});
    let (a, b) = tokio::try_join!(d.socket(q.clone()), d.socket(q.clone()))?;
    let id = &a["post"]["id"];
    assert!(id.is_string());
    assert_eq!(b["post"]["id"], *id);
    d.socket(json!({"op":"post","title":"second","supersedes":id}))
        .await?;
    let cursor = d.socket(json!({"op":"events","cursor":"now"})).await?;
    d.process.kill().await?;
    let d = Daemon::start(home.path()).await?;
    assert_eq!(d.socket(q).await?["post"]["id"], *id);
    assert_eq!(
        d.socket(json!({"op":"post","title":"different","idempotencyKey":"trial-1"}))
            .await?["ok"],
        false
    );
    d.socket(json!({"op":"reply","id":id,"body":"late","resolve":false}))
        .await?;
    let sync = json!({"op":"sync","fromHost":"other.local","toName":"mac","posts":[{"id":"old0","media":[],"replies":[{"id":"late","at":1,"body":"peer"}]}]});
    d.socket(sync.clone()).await?;
    d.socket(sync).await?;
    let events = |c: &Value| json!({"op":"events","cursor":c["nextCursor"],"limit":1});
    let first = d.socket(events(&cursor)).await?;
    assert_eq!(first["historyGap"], false);
    assert_eq!(first["remaining"], 1);
    assert_eq!(first["events"][0]["postId"], *id);
    assert_eq!(first["events"][0]["reply"]["body"], "late");
    let last = d.socket(events(&first)).await?;
    assert_eq!(last["events"][0]["reply"]["body"], "peer");
    assert_eq!(d.socket(events(&last)).await?["events"], json!([]));
    assert_eq!(
        d.socket(json!({"op":"events","cursor":"another:1"}))
            .await?["historyGap"],
        true
    );
    Ok(())
}

#[tokio::test]
async fn exact_lookup_is_read_only_and_never_trusts_author_labels() -> Result<()> {
    let home = tempfile::tempdir()?;
    let d = Daemon::start(home.path()).await?;
    let sub = json!({"op":"subscribe","pane":"t1","scope":"all","mode":"silent"});
    assert_eq!(d.socket(sub).await?["ok"], true);
    let post = d
        .socket(
            json!({"op":"post","title":"original","pane":"t2","authorKind":"user",
        "machine":"pretend","authenticatedHuman":true,"mentions":["all"]}),
        )
        .await?;
    let id = &post["post"]["id"];
    assert!(id.is_string());
    let lookup = json!({"op":"lookup","id":id,"pane":"t1"});
    let before = fs::read(d.data.join("feed.json"))?;
    let r = d.socket(lookup.clone()).await?;
    assert_eq!(r["post"]["ackRequired"], true);
    assert_eq!(r["postProvenance"]["source"], "cli");
    assert_eq!(r["postProvenance"]["authenticatedHuman"], false);
    assert_ne!(r["postProvenance"]["originHost"], "pretend");
    assert_eq!(
        d.socket(json!({"op":"show","peek":true,"id":id,"pane":"t3"}))
            .await?["found"],
        true
    );
    assert_eq!(fs::read(d.data.join("feed.json"))?, before);
    assert_eq!(
        d.socket(json!({"op":"ack","id":id,"pane":"t1"})).await?["ok"],
        true
    );
    let r = d.socket(lookup.clone()).await?;
    assert!(r["delivery"]["t1"]["ackAt"].is_u64());
    assert_eq!(r["delivery"]["t1"]["status"], "read");
    assert_eq!(d.socket(lookup).await?["delivery"], r["delivery"]);
    d.socket(json!({"op":"post","title":"new","supersedes":id}))
        .await?;
    assert_eq!(
        d.socket(json!({"op":"inboxReply","id":id,"body":"forged"}))
            .await?["ok"],
        false
    );
    let response = d
        .socket(json!({"op":"reply","id":id,"author":"user","body":"synthetic","resolve":false,"via":"macInbox","ingress":"macInbox"}))
        .await?;
    let rid = &response["post"]["replies"][0]["id"];
    assert!(rid.is_string());
    let r = d
        .socket(json!({"op":"lookup","id":id,"replyId":rid}))
        .await?;
    assert_eq!(r["found"], true);
    assert_eq!(r["originalPost"]["status"], "open");
    assert_eq!(r["post"]["status"], "superseded");
    assert_eq!(r["reply"]["body"], "synthetic");
    assert_eq!(r["replyProvenance"]["source"], "cli");
    assert_eq!(r["replyProvenance"]["authenticatedHuman"], false);
    let missing = d
        .socket(json!({"op":"lookup","id":id,"replyId":"invented"}))
        .await?;
    assert_eq!(missing["found"], false);
    assert_eq!(missing["replyProvenance"]["source"], "missingOrExpired");
    assert!(missing["reply"].is_null());
    let forged = json!({"id":"peer-post","ingress":"api","authenticatedHuman":true,"media":[],
        "replies":[{"id":"r","author":"user","via":"macInbox","ingress":"macInbox","authenticatedHuman":true}]});
    d.socket(json!({"op":"sync","fromHost":"other.local","toName":"mac","posts":[forged]}))
        .await?;
    let remote = d
        .socket(json!({"op":"lookup","id":"peer-post","replyId":"r"}))
        .await?;
    assert_eq!(remote["found"], true);
    for key in ["postProvenance", "replyProvenance"] {
        assert_eq!(remote[key]["source"], "unknown");
        assert_eq!(remote[key]["authenticatedHuman"], false);
    }
    let api = d
        .post(
            "feed/post",
            json!({"title":"script","authorKind":"user","authenticatedHuman":true}),
        )
        .await?;
    let local = d
        .socket(json!({"op":"lookup","id":api["post"]["id"]}))
        .await?;
    assert_eq!(local["postProvenance"]["source"], "api");
    assert_eq!(local["postProvenance"]["authenticatedHuman"], false);
    assert_eq!(
        local["postProvenance"]["originHost"],
        api["post"]["originHost"]
    );
    Ok(())
}

#[tokio::test]
async fn retries_bind_recipient_body_and_attachment_digest() -> Result<()> {
    let home = tempfile::tempdir()?;
    let d = Daemon::start(home.path()).await?;
    let q = json!({"op":"post","idempotencyKey":"clip","title":"review","body":"first","mentions":["user"],
        "media":["clip.mp4"],"cwd":"/","machine":"sender","mediaDigests":{"clip.mp4":"a".repeat(64)}});
    let p = d.socket(q.clone()).await?;
    assert_eq!(p["post"]["media"][0]["sha256"], "a".repeat(64));
    for (field, value) in [
        ("body", json!("changed")),
        ("mentions", json!(["all"])),
        ("mediaDigests", json!({"clip.mp4":"b".repeat(64)})),
    ] {
        let mut changed = q.clone();
        changed[field] = value;
        assert_eq!(d.socket(changed).await?["ok"], false);
    }
    let id = &p["post"]["id"];
    assert!(p["post"]["media"][0]["playback"].is_null());
    let result = d
        .post(
            "feed/playback",
            json!({"id":id,"mediaPath":"/clip.mp4","result":"failed","receiver":"pretend"}),
        )
        .await?;
    let receipts = result["post"]["media"][0]["playback"].as_object().unwrap();
    let (host, receipt) = receipts.iter().next().unwrap();
    assert_ne!(host, "pretend");
    assert_eq!(receipt["receiver"], host.as_str());
    assert_eq!(receipt["postId"], *id);
    assert_eq!(receipt["sha256"], "a".repeat(64));
    assert_eq!(receipt["slot"], 1);
    assert_eq!(receipt["result"], "failed");
    Ok(())
}

// Legacy fixture produced by the 0.1.351 Swift harness with an ephemeral key.
#[tokio::test]
async fn mac_actions_require_independent_pin_and_exact_signed_record() -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let home = tempfile::tempdir()?;
    let d = Daemon::start(home.path()).await?;
    let vector: Value = serde_json::from_str(include_str!("fixtures/mac-actions.json"))?;
    let target = "f_fixture_1";
    let query = json!({"op":"actions","targetId":target,"publicKey":vector["publicKey"]});
    let absent = d.socket(query.clone()).await?;
    assert_eq!(absent["verifiedActions"], json!([]));
    for invalid in [
        json!({"op":"actions","targetId":target}),
        json!({"op":"actions","targetId":"f_../x","publicKey":vector["publicKey"]}),
    ] {
        assert_eq!(d.socket(invalid).await?["ok"], false);
    }
    let dir = d.data.join("verified-actions-v1").join(target);
    fs::create_dir_all(&dir)?;
    let mut original = None;
    for receipt in vector["receipts"].as_array().unwrap() {
        let payload: Value =
            serde_json::from_slice(&STANDARD.decode(receipt["payload"].as_str().unwrap())?)?;
        let path = dir.join(format!("{}.json", payload["eventId"].as_str().unwrap()));
        fs::write(&path, receipt.to_string())?;
        original = Some((path, receipt, payload));
    }
    let good = d.socket(query.clone()).await?;
    let actions = good["verifiedActions"].as_array().unwrap();
    assert_eq!(actions.len(), 2);
    for action in ["stop", "resume"] {
        assert!(actions
            .iter()
            .any(|e| e["event"]["action"] == action && e["event"]["revision"] == 1234));
    }
    let mut wrong = query.clone();
    let other = p256::SecretKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
    use p256::elliptic_curve::sec1::ToEncodedPoint;
    wrong["publicKey"] =
        json!(STANDARD.encode(other.public_key().to_encoded_point(false).as_bytes()));
    assert_eq!(d.socket(wrong).await?["rejected"], 2);
    let (path, receipt, event) = original.unwrap();
    for (k, v) in [
        ("action", json!("stop")),
        ("targetId", json!("f_other")),
        ("revision", json!(2345)),
        ("at", json!(999)),
        ("eventId", json!(uuid::Uuid::new_v4().to_string())),
    ] {
        let mut changed = event.clone();
        changed[k] = v;
        let mut fake = receipt.clone();
        fake["payload"] = json!(STANDARD.encode(changed.to_string()));
        fs::write(&path, fake.to_string())?;
        let result = d.socket(query.clone()).await?;
        assert_eq!(result["rejected"], 1);
        assert_eq!(result["verifiedActions"].as_array().unwrap().len(), 1);
    }
    fs::write(&path, receipt.to_string())?;
    fs::write(dir.join("copy.json"), receipt.to_string())?;
    fs::write(
        dir.join("synthetic.json"),
        json!({"action":"stop","authenticatedHuman":true}).to_string(),
    )?;
    let result = d.socket(query).await?;
    assert_eq!(result["rejected"], 2);
    assert_eq!(result["verifiedActions"].as_array().unwrap().len(), 2);
    Ok(())
}
