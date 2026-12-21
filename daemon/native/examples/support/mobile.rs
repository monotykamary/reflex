//! Loopback PTY substitute. The screen encoder, side lane, tickets and
//! receipt store are shared with the native terminal.
use super::*;
use axum::{
    extract::{FromRequestParts, Query, Request},
    http::Method,
    response::Html,
};
use std::{
    collections::HashMap,
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
};
use terminal::{paint, stream, tickets};
use tokio::sync::mpsc;

static STALLED: AtomicBool = AtomicBool::new(false);
static ATTEMPT: AtomicUsize = AtomicUsize::new(0);
type Params = HashMap<String, String>;

pub(super) async fn serve() -> Result<()> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    println!("http://{}/", listener.local_addr()?);
    axum::serve(listener, Router::new().fallback(route)).await?;
    Ok(())
}
async fn route(Query(mut q): Query<Params>, req: Request) -> Response {
    let path = req.uri().path();
    if path == "/resume" {
        STALLED.store(false, Ordering::Relaxed);
        return "ready".into_response();
    }
    if path == "/stall" {
        STALLED.store(true, Ordering::Relaxed)
    }
    if STALLED.load(Ordering::Relaxed) && !req.headers().contains_key("upgrade") {
        sleep(Duration::from_secs(10)).await;
        return "delayed".into_response();
    }
    match path{
 "/"=>Html(r#"<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/xterm-6.0.0.css"><div id="terminal"></div>"#).into_response(),
 "/optimistic-echo.js"|"/term.js"|"/xterm-6.0.0.js"|"/xterm-6.0.0.css"|"/xterm-addon-unicode11-0.9.0.js"=>{
 let mime=if path.ends_with(".css"){"text/css"}else{"application/javascript"};
 match tokio::fs::read(format!("../web{path}")).await{Ok(s)=>([("content-type",mime)],s).into_response(),Err(_)=>StatusCode::NOT_FOUND.into_response()}
 },
 "/ws/term"=>{
 if req.method()==Method::POST{return tickets::issue(q).await}
 if let Some(id)=req.headers().get("x-reflex-ticket"){
 let Some(next)=tickets::redeem(id.to_str().unwrap_or("")).await else{return StatusCode::FORBIDDEN.into_response()};q=next
 }
 let Ok(ws)=WebSocketUpgrade::from_request_parts(&mut req.into_parts().0,&()).await else{return StatusCode::BAD_REQUEST.into_response()};
 ws.on_upgrade(move|ws|async move{
 let result=if q.contains_key("paint"){paint::bind_with_ack(ws,true).await}else{session(ws,q).await};
 if let Err(err)=result{eprintln!("{err}")}
 })
 },
 _=>StatusCode::NOT_FOUND.into_response()
 }
}
fn initial(test: &str, attempt: usize) -> String {
    if test.is_empty() {
        let rows: String = (0..11)
            .map(|i| {
                format!(
                    "\x1b[{};1H\x1b[38;5;{}m{:-<37}\x1b[m",
                    i + 2,
                    33 + i,
                    format!("session {attempt} line {i}")
                )
            })
            .collect();
        return format!("\x1b[?1049h\x1b[?2026h{rows}\x1b[Hsession {attempt}\x1b[?2026l");
    }
    if test.starts_with("rate-") {
        let mut out = String::from("\x1b[?1049h");
        for y in 0..6 {
            out += &format!("\x1b[{};1Hstable", y + 7);
            for x in 0..30 {
                out += &format!("\x1b[38;5;{}mX", 1 + (x * 37 + y * 77) % 254)
            }
        }
        return out + "\x1b[m\x1b[Hstart\x1b[4;1H$ ";
    }
    let prefix = if matches!(test, "baseline" | "active" | "idle") {
        ""
    } else {
        "\x1b[?1049h"
    };
    format!("{prefix}\x1b[H✻ Puzzling...\x1b[4;1H$ ")
}
type Tx = mpsc::Sender<String>;
async fn animation(tx: Tx, attempt: usize) {
    for i in 0..60 {
        sleep(Duration::from_millis(if i == 15 { 800 } else { 16 })).await;
        if tx
            .send(format!(
                "\x1b[?2026h\x1b[1;13H\x1b[1;31m界 {i:02}\x1b[m\x1b[?2026l"
            ))
            .await
            .is_err()
        {
            return;
        }
        if attempt < 3 && i == 23 {
            let _ = tx.send(String::new()).await;
            return;
        }
    }
}
async fn burst(tx: Tx, v: Value) {
    if v["large"] == true {
        let mut s = String::new();
        for y in [1, 2, 3, 5, 6, 7, 8, 9, 10] {
            s += &format!("\x1b[{y};1H");
            for x in 32..68 {
                s += &format!("\x1b[38;5;{x}mX")
            }
        }
        let _ = tx.send(s + "\x1b[m\x1b[4;3H").await;
    } else if v["burst"] == true {
        for n in 0..if v["early"] == true { 1 } else { 12 } {
            let mut s = String::new();
            if v["dense"] == true {
                for y in [2, 3, 5, 6] {
                    s += &format!("\x1b[{y};1H{}", char::from(b'A' + n).to_string().repeat(36))
                }
            }
            s += &format!("\x1b[1;1Hframe {n:02}\x1b[K\x1b[4;3H");
            if tx.send(s).await.is_err() {
                return;
            }
            sleep(Duration::from_millis(25)).await
        }
    } else {
        let motion = v["motion"] == true;
        for glyph in (if motion {
            "✽✶✻✽✶✻✽✶✻✽"
        } else {
            "✽✶✳✢✣✻✽✶✳"
        })
        .chars()
        {
            if tx.send(format!("\x1b[?2026h\x1b[1;1H\x1b[38;2;215;119;87m{glyph} Puzzling...\x1b[m\x1b[4;3H\x1b[?2026l")).await.is_err(){return}
            sleep(Duration::from_millis(if motion { 110 } else { 166 })).await
        }
    }
}
async fn session(mut ws: WebSocket, q: Params) -> Result<()> {
    let test = env::var("SPIN_TEST").unwrap_or_default();
    let attempt = ATTEMPT.fetch_add(1, Ordering::Relaxed) + 1;
    let (token, counter) = stream::receipt("t1")?;
    let mut hello = json!({"type":"stream","version":1,"codec":"gzip"});
    if test == "quic" {
        hello["input"] = json!(token)
    }
    send(&mut ws, hello).await?;
    send(
        &mut ws,
        json!({"type":"replay-start","gen":1,"cols":40,"rows":12}),
    )
    .await?;
    let mut grid = paint::Screen::new((40, 12));
    let mut renewals = tickets::Renewals::default();
    let mut id = 1u32;
    let first = initial(&test, attempt);
    let raw = matches!(test.as_str(), "baseline" | "idle" | "active");
    let packed = raw && test != "baseline";
    let mut acked = 0;
    let mut batch = stream::RawBatch::default();
    if raw {
        ws.send(Message::Binary(
            stream::packet(id, first.as_bytes(), false).into(),
        ))
        .await?
    } else {
        grid.push(&mut ws, id, first.as_bytes(), false).await?
    }
    send(&mut ws, json!({"type":"replay-end","gen":1})).await?;
    let (tx, mut rx) = mpsc::channel(64);
    if test.is_empty() {
        tokio::spawn(animation(tx.clone(), attempt));
    }
    let mut dirty = false;
    let mut deadline = Instant::now();
    let mut delayed_ack = None;
    // Emulate a PTY read that combines adjacent input echoes in one frame.
    let mut echo = String::new();
    let mut flush = Instant::now();
    loop {
        let mut urgent = false;
        let mut repair = false;
        let mut bytes = String::new();
        tokio::select! {
        _=tokio::time::sleep_until(flush),if !echo.is_empty()=>{urgent=true;bytes=std::mem::take(&mut echo);grid.interact()},
        _=tokio::time::sleep_until(deadline),if grid.needs_repair()=>{repair=true},
        _=tokio::time::sleep_until(delayed_ack.map(|(t,_)|t).unwrap_or_else(Instant::now)),if delayed_ack.is_some()=>{
        let (_,ack)=delayed_ack.take().unwrap();grid.ack(ack);
        if !dirty||grid.needs_repair(){continue}
        },
        incoming=rx.recv()=>{
        let Some(data)=incoming else{break};
        if data.is_empty(){break}
        bytes=data;
        },
        incoming=ws.recv()=>{
        let Some(Ok(Message::Text(s)))=incoming else{break};
        let v:Value=serde_json::from_str(&s)?;
        match text(&v,"type"){
        "visibility"=>{grid.motion=v["motion"]==true;if v["split"]==true&&!raw{grid.offer(&mut ws).await?}continue},
        "renew"=>{if let Some(s)=renewals.renew(&q,(40,12)){ws.send(Message::Text(s.into())).await?}continue},
        "fixture"=>{tokio::spawn(burst(tx.clone(),v));continue},
        "applied"=>{
        let ack=v["id"].as_u64().unwrap_or(0)as u32;
        if raw{
            acked=ack;
            if acked==id{
                if let Some(data)=batch.take(){
                    id+=1;
                    ws.send(Message::Binary(stream::packet(id,&data,packed).into())).await?;
                }
            }
            continue
        }
        if test.is_empty(){delayed_ack=Some((Instant::now()+Duration::from_millis(180),ack));continue}
        grid.ack(ack);if let Some(hint)=grid.hint(){send(&mut ws,hint).await?}if !dirty||grid.needs_repair(){continue}
        },
        "input-check"=>{let token=text(&v,"token");let seq=stream::check(token,"t1").await;send(&mut ws,json!({"type":"input-status","token":token,"seq":seq})).await?;continue},
        "input"=>{
        if let Some(seq)=v["seq"].as_u64(){
        let mut r=counter.lock().await;
        ensure!(seq==r.seq+1,"out of sequence input");r.seq=seq;
        if attempt!=1{send(&mut ws,json!({"type":"input-ack","seq":seq})).await?}
        }
        if echo.is_empty(){flush=Instant::now()+Duration::from_millis(12)}
        echo.push_str(text(&v,"data"));continue
        },
        "resync"=>{repair=true},
        "finish"=>break,
        _=>continue
        }
        }
        }
        if grid.needs_repair() && !repair && !urgent {
            grid.ingest(bytes.as_bytes());
            dirty = true;
            continue;
        }
        dirty = false;
        if raw {
            let data = if packed {
                let Some(data) = batch.push(bytes.into_bytes(), acked < id, false) else {
                    continue;
                };
                data
            } else {
                bytes.into_bytes()
            };
            id += 1;
            ws.send(Message::Binary(stream::packet(id, &data, packed).into()))
                .await?;
            continue;
        }
        id += 1;
        repair |= urgent && grid.needs_repair();
        grid.push(&mut ws, id, bytes.as_bytes(), repair).await?;
        if grid.needs_repair() {
            deadline = Instant::now() + paint::REPAIR_TIMEOUT
        }
        if grid.motion {
            if let Some(hint) = grid.hint() {
                send(&mut ws, hint).await?
            }
        }
    }
    Ok(())
}
