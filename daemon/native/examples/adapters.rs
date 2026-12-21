//! Disposable socket, SwiftTerm consumer and traffic probes using the native daemon code.
#[allow(dead_code)]
#[path = "../src/capabilities.rs"]
mod capabilities;
#[allow(dead_code)]
#[path = "../src/identity.rs"]
mod identity;
#[path = "support/mobile.rs"]
mod mobile;
#[allow(dead_code, unused_imports)]
#[path = "../src/terminal.rs"]
mod terminal;
use anyhow::{ensure, Context, Result};
use axum::{
    extract::{
        ws::{Message, WebSocket},
        WebSocketUpgrade,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde_json::{json, Value};
use std::{env, io::Write, time::Duration};
use terminal::{api, rpc};
use tokio::time::{sleep, timeout, Instant};
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn yes(ok: bool) -> &'static str {
    if ok {
        "yes"
    } else {
        "no"
    }
}
async fn core() -> Result<()> {
    let sock = env::var("REFLEX_TEST_CORE")?;
    let s = &sock;
    if env::var("REFLEX_TEST_PHASE").as_deref() == Ok("after") {
        println!("stopped-json {}", api(s, "/api/stopped", &json!({})).await?);
        return Ok(());
    }
    for p in ["t7", "box/t12", "wBE:p1", "work/wBE:p1", ""] {
        let core = terminal::is_core(p);
        let (at, bare) = terminal::address("/core.sock", "/herdr.sock", "/m", p)?;
        println!(
            "{p} core={} at={at} bare={bare} on={}{p}",
            yes(core),
            if core { "" } else { "work/" }
        )
    }
    let id = uuid::Uuid::new_v4();
    println!("uuid {id}");
    for a in terminal::agents_with_children(s).await?.0 {
        println!(
            "agent {} kind={} status={} session={} title={} parent={}",
            text(&a, "name"),
            text(&a, "kind"),
            text(&a, "status"),
            text(&a, "session"),
            text(&a, "title"),
            text(&a, "parent")
        )
    }
    let echo = rpc(s, "terminal.get", json!({"terminal":"echo"})).await?;
    println!("echo status {}", text(&echo["status"], "state"));
    for (label, pane, prompt) in [
        ("prompt", "echo", "hello there"),
        ("prompt before ready", "slow", "too soon"),
        ("prompt while blocked", "asks", "over a question"),
    ] {
        let result = api(s, "/api/send", &json!({"pane":pane,"text":prompt})).await;
        println!(
            "{label} {}",
            match result {
                Ok(_) => "ok".into(),
                Err(e) => format!("fail {e}"),
            }
        )
    }
    for (label, source, needle) in [
        ("echo answered", "recent_unwrapped", "got:hello there"),
        ("keys ok", "visible", "got:keys"),
    ] {
        if source == "visible" {
            api(
                s,
                "/api/keys",
                &json!({"pane":"echo","key":"k e y s enter"}),
            )
            .await?;
        }
        timeout(Duration::from_secs(8), async {
            loop {
                if let Ok(v) = api(
                    s,
                    "/api/pane",
                    &json!({"pane":"echo","source":source,"lines":20}),
                )
                .await
                {
                    if text(&v, "text").contains(needle) {
                        break;
                    }
                }
                sleep(Duration::from_millis(120)).await
            }
        })
        .await?;
        println!("{label} yes")
    }
    let mut params = terminal::launch_params(&json!({"kind":"pi","cwd":"/tmp"}), false)?;
    params["name"] = json!("rx9-1");
    params["labels"]["reflex.session"] = json!("sess-1");
    let args = params["argv"].as_array_mut().unwrap();
    args.truncate(args.len() - 2);
    args.push(json!("--version"));
    let res = rpc(s, "terminal.run", params).await?;
    println!("run {}", text(&res, "address"));
    let info = rpc(s, "terminal.get", json!({"terminal":"rx9-1"})).await?;
    println!(
        "run labels {},{} argv0={}",
        text(&info["labels"], "reflex.kind"),
        text(&info["labels"], "reflex.session"),
        info["argv"][0]
            .as_str()
            .unwrap_or("")
            .rsplit('/')
            .next()
            .unwrap_or("")
    );
    api(s, "/api/close", &json!({"pane":"rx9-1"})).await?;
    println!("close ok");
    let closed = rpc(s, "terminal.get", json!({"terminal":"rx9-1"}))
        .await
        .unwrap_or_default();
    println!("closed status [{}]", text(&closed["status"], "state"));
    println!(
        "up {} {}",
        yes(tokio::net::UnixStream::connect(s).await.is_ok()),
        yes(tokio::net::UnixStream::connect("/nonexistent/core.sock")
            .await
            .is_ok())
    );
    Ok(())
}
async fn status() -> Result<()> {
    let socket = env::var("REFLEX_TEST_SOCKET")?;
    for (target, want) in [
        ("w1:p1", "idle"),
        ("w1:p2", "working"),
        ("w1:p3", "blocked"),
        ("named-agent", "done"),
        ("w1:p5", "unknown"),
        ("missing-agent", ""),
        ("missing-status", ""),
        ("old-pane-payload", ""),
        ("failed-read", ""),
    ] {
        let out = terminal::old(&socket, "agent.get", json!({"target":target}))
            .await
            .unwrap_or_default();
        ensure!(
            text(&out["agent"], "agent_status") == want,
            "Wrong status for {target}"
        )
    }
    println!("agent status checks passed");
    Ok(())
}
async fn measure(pane: String) -> Result<()> {
    let session = env::var("HC_SESSION").unwrap_or_else(|_| "default".into());
    let home = env::var("HOME")?;
    let path = env::var("REFLEX_CORE_SOCKET")
        .or_else(|_| env::var("HC_SOCKET"))
        .unwrap_or_else(|_| format!("{home}/.local/state/herdr-core/{session}/{session}.sock"));
    let info = rpc(&path, "terminal.get", json!({"terminal":pane})).await?;
    let mut c = terminal::stream::Channel::open(
        &path,
        "terminal.attach",
        json!({"terminal":pane,"cols":info["cols"],"rows":info["rows"],"history":0,"observe":true}),
    )
    .await?;
    let mut codec = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(3));
    let start = Instant::now();
    let end = start
        + Duration::from_millis(
            250 + env::var("MEASURE_MS")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(2000u64),
        );
    let (mut paint, mut bytes, mut chunks, mut largest, mut sync) = (0, 0, 0, 0, 0);
    let mut tail = vec![];
    while let Ok(Some(f)) = tokio::time::timeout_at(end, c.rx.recv()).await {
        if f.kind == 2 {
            break;
        }
        if f.kind != 0 {
            continue;
        }
        let n = f.bytes.len();
        c.write(1, &(n as u32).to_le_bytes()).await?;
        if start.elapsed() < Duration::from_millis(250) {
            paint += n;
            continue;
        }
        chunks += 1;
        bytes += n;
        largest = largest.max(n);
        tail.extend_from_slice(&f.bytes);
        sync += tail.windows(8).filter(|b| *b == b"\x1b[?2026l").count();
        tail.drain(..tail.len().saturating_sub(7));
        codec.write_all(&f.bytes)?;
        codec.flush()?
    }
    let compressed = if bytes > 0 { codec.finish()?.len() } else { 0 };
    println!(
        "{}",
        json!({"pane":pane,"paint":paint,"bytes":bytes,"chunks":chunks,"largest":largest,"sync":sync,"compressed":compressed})
    );
    Ok(())
}
async fn send(ws: &mut WebSocket, v: Value) -> Result<()> {
    ws.send(Message::Text(v.to_string().into())).await?;
    Ok(())
}
async fn observer(mut ws: WebSocket) -> Result<()> {
    let mut screen = terminal::paint::Screen::new((40, 12));
    send(
        &mut ws,
        json!({"type":"stream","version":1,"codec":"identity"}),
    )
    .await?;
    send(
        &mut ws,
        json!({"type":"replay-start","gen":1,"cols":40,"rows":12}),
    )
    .await?;
    screen
        .push(
            &mut ws,
            1,
            b"\x1b[?1049h\x1b[Hstart\x1b[9;1Hstale\x1b[4;1H$ ",
            false,
        )
        .await?;
    send(&mut ws, json!({"type":"replay-end","gen":1})).await?;
    while let Some(Ok(Message::Text(s))) = ws.recv().await {
        let v: Value = serde_json::from_str(&s)?;
        if v["type"] != "applied" {
            continue;
        }
        let id = v["id"].as_u64().context("missing id")? as u32;
        if id != 2 {
            screen.ack(id)
        }
        match id {
            1 => {
                screen.offer(&mut ws).await?;
                timeout(Duration::from_secs(3), async {
                    while !screen.bind_pending() {
                        sleep(Duration::from_millis(5)).await
                    }
                })
                .await?;
                screen
                    .push(&mut ws, 2, b"\x1b[Hpatch\x1b[4;3H", false)
                    .await?;
                ensure!(screen.needs_repair(), "side patch missing");
            }
            2 => screen.push(&mut ws, 3, b"", true).await?,
            3 => {
                screen
                    .push(&mut ws, 4, b"\x1b[Hfinal\x1b[9;1H\x1b[K\x1b[4;3Hwait", true)
                    .await?
            }
            4 => {
                screen
                    .push(&mut ws, 5, "\x1b[2;1H✻\x1b[4;7H".as_bytes(), false)
                    .await?
            }
            5 => {
                send(
                    &mut ws,
                    json!({"type":"motion","base":id,"glyphs":"✽✶✻","ms":90}),
                )
                .await?;
                sleep(Duration::from_millis(370)).await;
                screen
                    .push(&mut ws, 6, b"\x1b[3;1Hconfirmed\x1b[4;7H", false)
                    .await?
            }
            _ => (),
        }
    }
    Ok(())
}
async fn upgrade(h: HeaderMap, uri: axum::http::Uri, ws: WebSocketUpgrade) -> Response {
    if !h
        .get("authorization")
        .is_some_and(|v| v == "Bearer fixture")
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.on_upgrade(move |ws| async move {
        let result = if uri.path() == "/ws/term" {
            terminal::paint::bind(ws).await
        } else {
            observer(ws).await
        };
        if let Err(err) = result {
            eprintln!("observer fixture: {err}")
        }
    })
}
#[tokio::main]
async fn main() -> Result<()> {
    match env::args().nth(1).as_deref() {
        Some("status") => status().await?,
        Some("core") => core().await?,
        Some("measure") => {
            let panes: Vec<_> = env::args().skip(2).collect();
            ensure!(!panes.is_empty(), "supply one or more hc addresses");
            futures_util::future::try_join_all(panes.into_iter().map(measure)).await?;
        }
        Some("mobile") => mobile::serve().await?,
        Some("observer") => {
            let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            println!("http://{}/", socket.local_addr()?);
            axum::serve(
                socket,
                Router::new()
                    .route("/ws/observe", get(upgrade))
                    .route("/ws/term", get(upgrade)),
            )
            .await?
        }
        Some("amp") => {
            let params = terminal::launch_params(
                &json!({"kind":"amp","session":"T-123","text":env::args().nth(2).unwrap_or_default()}),
                true,
            )?;
            let args = params["argv"].as_array().unwrap();
            let offset = args
                .iter()
                .position(|v| v == "reflex")
                .context("profile runner missing")?;
            println!("{}", json!(&args[offset..]));
        }
        _ => anyhow::bail!("expected core, status, measure, observer or amp"),
    }
    Ok(())
}
