use super::mic::Mic;
use super::*;
use axum::{body::Body, extract::FromRequestParts};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, Message as Wire},
};

pub async fn proxy(State(app): State<Shared>, req: Request) -> Response {
    match forward(app, req).await {
        Ok(r) => r,
        Err(e) => error(StatusCode::SERVICE_UNAVAILABLE, &e.to_string()),
    }
}
async fn forward(app: Shared, req: Request) -> Result<Response> {
    let (mut parts, body) = req.into_parts();
    let mut body = Some(body);
    let rest = parts
        .uri
        .path()
        .strip_prefix("/desktop/")
        .context("Invalid desktop path")?;
    let Some((raw, suffix)) = rest.split_once('/') else {
        ensure!(valid(rest), "Invalid machine");
        return Ok(
            axum::response::Redirect::temporary(&format!("/desktop/{rest}/")).into_response(),
        );
    };
    let id = normalize(raw);
    ensure!(valid(id), "Invalid machine");
    let path = format!("/{suffix}");
    ensure!(
        !suffix.contains('\\')
            && !suffix.contains('%')
            && !suffix.split('/').any(|s| s == ".." || s == "."),
        "Invalid desktop path"
    );
    let cam = path == "/cam";
    let index = matches!(path.as_str(), "/" | "/index.html");
    let resize = if index && id == LOCAL {
        url::form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes())
            .find(|(k, _)| k == "rxResize")
            .and_then(|(_, scale)| match scale.as_ref() {
                "off" => Some(json!({"enableResize":false,"resizeScale":0})),
                raw => raw
                    .parse::<f64>()
                    .ok()
                    .filter(|v| (0.0..=2.0).contains(v))
                    .map(|v| json!({"enableResize":true,"resizeScale":v})),
            })
    } else {
        None
    };
    let host_audio = path == "/reflex-host-audio";
    let desktop_context = path == "/reflex-desktop-context";
    let desktop_action = path == "/reflex-desktop-action";
    let up = if cam || host_audio || desktop_context || desktop_action {
        app.desktop
            .running(id)
            .await
            .context("Desktop not running")?
    } else {
        app.desktop
            .start(&app, id, None, resize.as_ref(), index)
            .await?
    };
    let (allowed, can_cam) = up.policy();
    if !allowed || cam && !can_cam {
        return Ok(StatusCode::FORBIDDEN.into_response());
    }
    if matches!(path.as_str(), "/ws" | "/cam") && parts.headers.contains_key("upgrade") {
        let ws = WebSocketUpgrade::from_request_parts(&mut parts, &())
            .await
            .map_err(|_| anyhow::anyhow!("Desktop upgrade failed"))?;
        return Ok(ws.on_upgrade(move |ws| async move {
            if cam && !up.relay {
                let owner = rand::random::<u64>() | 1;
                up.camera_owner.store(owner, Ordering::Relaxed);
                if up.machine["os"] == "linux" {
                    let _ = linux_camera(&app.cfg, up, owner, ws).await;
                } else if up.machine["local"] == true {
                    relay_camera(app, false, ws, Some((up, owner))).await
                }
            } else {
                let _ = bridge(up, ws, cam).await;
            }
        }));
    }
    if host_audio {
        if up.readonly || up.machine["os"] != "macos" {
            return Ok(StatusCode::FORBIDDEN.into_response());
        }
        let change = match (&parts.method, parts.uri.query()) {
            (&Method::GET, _) => None,
            (&Method::POST, Some("play=1")) => Some(true),
            (&Method::POST, Some("play=0")) => Some(false),
            _ => return Ok(StatusCode::BAD_REQUEST.into_response()),
        };
        if !up.relay {
            let Some(control) = &up.audio else {
                return Ok(StatusCode::NOT_FOUND.into_response());
            };
            return Ok(Json(control.status(change)).into_response());
        }
    }
    if path == "/reflex-mic" && !up.relay {
        return Ok(Json(up.mic.lock().await.clone()).into_response());
    }
    if desktop_context {
        if parts.method != Method::GET {
            return Ok(StatusCode::METHOD_NOT_ALLOWED.into_response());
        }
        if !up.relay {
            return match app.desktop.context_for(&app, id, &up).await {
                Ok(v) => Ok(([("cache-control", "no-store")], Json(v)).into_response()),
                Err(e) => Ok(error(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())),
            };
        }
    }
    let mut buffered_body: Option<axum::body::Bytes> = None;
    if desktop_action {
        if parts.method != Method::POST {
            return Ok(StatusCode::METHOD_NOT_ALLOWED.into_response());
        }
        if up.readonly {
            return Ok(error(StatusCode::FORBIDDEN, "Desktop is read-only"));
        }
        if up.machine["os"] != "macos" {
            return Ok(error(StatusCode::BAD_REQUEST, "Requires macOS"));
        }
        let raw = axum::body::to_bytes(body.take().unwrap(), 4096)
            .await
            .map_err(|_| anyhow::anyhow!("Invalid desktop action payload"))?;
        let parsed = match serde_json::from_slice::<Value>(&raw) {
            Ok(v) if v.is_object() => v,
            _ => return Ok(error(StatusCode::BAD_REQUEST, "Expected a JSON object")),
        };
        if !Manager::is_allowed_action(text(&parsed, "action")) {
            return Ok(error(StatusCode::BAD_REQUEST, "Unknown desktop action"));
        }
        if !up.relay {
            let (status, value) = app.desktop.action_for(&app, id, &up, &parsed).await;
            return Ok((status, [("cache-control", "no-store")], Json(value)).into_response());
        }
        buffered_body = Some(raw);
    }
    let settings = app.desktop.settings(&app, None).await?;
    let s = &settings["settings"];
    if path == "/audio.js" && parts.method == Method::GET {
        if let Ok(js) = tokio::fs::read_to_string(app.cfg.web.join("voxl-audio.js")).await {
            return Ok((
                [
                    ("content-type", "application/javascript"),
                    ("cache-control", "no-store"),
                ],
                format!(
                    "globalThis.__REFLEX_AUDIO_CFG={};\n{js}",
                    json!({"mode":s["audioBuffer"]})
                ),
            )
                .into_response());
        }
    }
    if path == "/mic.js" && parts.method == Method::GET {
        if let Ok(js) = tokio::fs::read_to_string(app.cfg.web.join("voxl-mic.js")).await {
            return Ok((
                [
                    ("content-type", "application/javascript"),
                    ("cache-control", "no-store"),
                ],
                js,
            )
                .into_response());
        }
    }
    let mut url = url::Url::parse(&up.url(&path))?;
    if let Some(query) = parts.uri.query() {
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            if !matches!(
                k.as_ref(),
                "g" | "t" | "token" | "grant" | "auth" | "rxResize"
            ) {
                url.query_pairs_mut().append_pair(&k, &v);
            }
        }
    }
    let mut request = CLIENT
        .request(parts.method.clone(), url)
        .bearer_auth(up.life.credential().context("Desktop stopped")?);
    for name in [
        "content-type",
        "accept",
        "range",
        "if-range",
        "accept-language",
    ] {
        if let Some(v) = parts.headers.get(name) {
            request = request.header(name, v)
        }
    }
    if !matches!(parts.method, Method::GET | Method::HEAD) {
        if let Some(raw) = buffered_body {
            request = request.body(raw);
        } else if let Some(body) = body.take() {
            request = request.body(reqwest::Body::wrap_stream(body.into_data_stream()));
        }
    }
    let response = timeout(Duration::from_secs(30), request.send()).await??;
    let mut out = Response::builder()
        .status(response.status())
        .header("cache-control", "no-store");
    for name in [
        "content-type",
        "accept-ranges",
        "content-range",
        "content-disposition",
        "cross-origin-opener-policy",
        "cross-origin-embedder-policy",
    ] {
        if let Some(v) = response.headers().get(name) {
            out = out.header(name, v)
        }
    }
    let data = if matches!(path.as_str(), "/" | "/index.html")
        && response.status() == StatusCode::OK
        && auth::header(response.headers(), "content-type").contains("text/html")
    {
        let mut html = response.text().await?;
        if !html.contains("/voxl-overlay.js") {
            // Suppress the stock HUD before the browser can paint it. The
            // overlay removes this guard synchronously. If it cannot load,
            // the CSS animation expires and leaves the built-in controls.
            if let Some(head) = html.find("</head>") {
                html.insert_str(head, r#"<style id="rx-toolbar-pending">@keyframes rx-pending{from,to{visibility:hidden}}#tools{animation:rx-pending 3s}</style>"#);
            }
            let js = format!(
                "{}<script defer src=\"/voxl-overlay.js\"{}{}></script>",
                if s["showStats"] == true {
                    "<script>window.__reflexShowStats=true;</script>"
                } else {
                    ""
                },
                if up.audio.is_some() {
                    " data-reflex-host-audio"
                } else {
                    ""
                },
                if !up.readonly && up.machine["os"] == "macos" {
                    " data-reflex-desktop-controls=\"1\""
                } else {
                    ""
                }
            );
            html.insert_str(html.find("</body>").unwrap_or(html.len()), &js)
        }
        Body::from(html)
    } else if path == "/worker.js"
        && parts.method == Method::GET
        && response.status() == StatusCode::OK
        && auth::header(&parts.headers, "user-agent").contains("Android")
        && auth::header(response.headers(), "content-type").contains("javascript")
    {
        let worker = response.bytes().await?;
        match android_worker(&worker) {
            Some(patched) => Body::from(patched),
            None => Body::from(worker),
        }
    } else {
        Body::from_stream(response.bytes_stream())
    };
    Ok(out.body(data)?)
}

// Android MediaCodec can crop to 1280×720 without explicit coded dimensions.
// Only the stock Voxl 0.4.1 bundle below has these verified minified bindings:
// d = canvas, w = hello.stripes, t = decoder stripe index. A new hello resets
// all decoders, so each configure uses the current width and stripe height.
fn android_worker(worker: &[u8]) -> Option<String> {
    use sha2::{Digest, Sha256};
    const STOCK: &str = "f69eb1a0ae382fb456881b7bcee37dcd2e16946fa11d0a1b06b07849da677886";
    if format!("{:x}", Sha256::digest(worker)) != STOCK {
        return None;
    }
    let mut js = std::str::from_utf8(worker).ok()?.to_owned();
    let offset = js.find("optimizeForLatency:!0")?;
    js.insert_str(
        offset,
        "...(d&&w[t]?{codedWidth:d.width,codedHeight:w[t][1]}:{}),",
    );
    Some(js)
}

#[cfg(test)]
mod worker_tests {
    use super::android_worker;

    #[test]
    fn unknown_and_already_patched_workers_pass_through() {
        assert!(android_worker(b"s.configure({codec:e,optimizeForLatency:!0})").is_none());
        assert!(android_worker(b"s.configure({codec:e,codedWidth:200,codedHeight:80})").is_none());
        assert!(android_worker(&[0xff]).is_none());
    }

    // Use the upstream esbuild output without vendoring Voxl's worker.
    #[test]
    #[ignore = "set VOXL_WORKER_JS to the stock Voxl 0.4.1 worker.js"]
    fn stock_android_worker() {
        let path = std::env::var("VOXL_WORKER_JS").unwrap();
        let worker = std::fs::read(path).unwrap();
        let patched = android_worker(&worker).unwrap();
        assert!(
            patched.contains("codec:e,...(d&&w[t]?{codedWidth:d.width,codedHeight:w[t][1]}:{})")
        );
        assert!(android_worker(patched.as_bytes()).is_none());
    }
}

struct Viewer(Arc<Upstream>);
impl Drop for Viewer {
    fn drop(&mut self) {
        self.0.life.event(Event::Leave);
    }
}
async fn bridge(up: Arc<Upstream>, mut ws: WebSocket, cam: bool) -> Result<()> {
    let mut req = up
        .url(if cam { "/cam" } else { "/ws" })
        .replacen("http:", "ws:", 1)
        .into_client_request()?;
    req.headers_mut().insert(
        "authorization",
        format!(
            "Bearer {}",
            up.life.credential().context("Desktop stopped")?
        )
        .parse()?,
    );
    let (mut server, _) = timeout(Duration::from_secs(8), connect_async(req)).await??;
    let _view = if cam {
        None
    } else {
        ensure!(
            up.life.event(Event::Join) == Phase::Running,
            "Desktop stopped"
        );
        Some(Viewer(up.clone()))
    };
    let mut timer = tokio::time::interval(Duration::from_millis(20));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let owner = rand::random::<u64>() | 1;
    let mut mic = None::<Mic>;
    let buffer = !cam && !up.readonly && !up.relay;
    // SSH relays pass viewerResize to the target daemon. Only its bridge
    // sees the Voxl process and should translate the sizes.
    let match_viewer = buffer
        && up.machine["os"] == "macos"
        && up.viewer_resize["enableResize"] == true;
    // Voxl workers reply to a ping every 500 ms. Bound the lifetime of the
    // tap even if the client disappears without a TCP FIN.
    let idle = Duration::from_secs(20);
    let mut last_input = tokio::time::Instant::now();
    let mut audio = None;
    let mut viewer = viewer::ViewerSize::default();
    let mut modes = up.display_modes.subscribe();
    loop {
        tokio::select! {
        incoming=ws.recv()=>{
        let msg=match incoming{
        Some(Ok(Message::Text(s)))=>{
        if let Some(control) = up.audio.as_ref().filter(|_| !cam) {
            last_input = tokio::time::Instant::now();
            match s.as_str() {
                "au,1" if audio.is_none() => audio = Some(control.listen()),
                "au,0" => audio = None,
                _ => {}
            }
        }
        if buffer&&matches!(s.as_str(),"mi,0"|"mi,1"){
        if s.as_str()=="mi,1"{up.mic_owner.store(owner,Ordering::Relaxed);mic=Some(Mic::default())}
        else{mic=None;if up.mic_owner.compare_exchange(owner,0,Ordering::Relaxed,Ordering::Relaxed).is_ok(){*up.mic.lock().await=Value::Null}}
        }
        let sized = if match_viewer && s.starts_with("sz,") {
            viewer.request(s.as_str(), &mut modes).await
        } else if match_viewer && s.starts_with("ds,") {
            viewer.switch(s.as_str(), &up.display_modes);
            None
        } else { None };
        Wire::Text(sized.unwrap_or_else(|| s.to_string()).into())},
        Some(Ok(Message::Binary(b)))=>{
        if buffer&&matches!(b.first(),Some(0x12|0x13)){
        if let Some(m)=mic.as_mut(){if up.mic_owner.load(Ordering::Relaxed)==owner{m.push(b)}}
        continue
        }
        Wire::Binary(b)},
        Some(Ok(Message::Ping(_)|Message::Pong(_)))=>continue,
        _=>break};
        server.send(msg).await?
        },
        _=tokio::time::sleep_until(last_input + idle),if audio.is_some()=>break,
        _=modes.changed(),if viewer.pending()=>{
            let sized = viewer.retry(&modes.borrow_and_update());
            if let Some(command) = sized {
                server.send(Wire::Text(command.into())).await?;
            }
        },
        _=timer.tick(),if mic.is_some()=>{
        if up.mic_owner.load(Ordering::Relaxed)!=owner{mic=None;continue}
        let m=mic.as_mut().unwrap();
        if let Some(b)=m.tick(){server.send(Wire::Binary(b)).await?}
        *up.mic.lock().await=m.stats();
        },
        incoming=server.next()=>{
        let msg=match incoming{
        Some(Ok(Wire::Binary(b)))=>Message::Binary(b),
        Some(Ok(Wire::Text(s)))=>{
        let hello = if match_viewer && s.contains("\"hello\"") {
            viewer.hello(s.as_str(), &up.viewer_resize)
        } else { None };
        if mic.is_some()&&s.contains("\"mic\"")&&serde_json::from_str::<Value>(&s).is_ok_and(|v|v["t"]=="mic"&&v["on"]==false){mic=None;}
        Message::Text(hello.unwrap_or_else(|| s.to_string()).into())},
        Some(Ok(Wire::Ping(_)|Wire::Pong(_)))=>continue,
        _=>break};
        if audio.is_some() {
            tokio::time::timeout_at(last_input + idle, ws.send(msg)).await??;
        } else {
            ws.send(msg).await?;
        }
        }
        }
    }
    if up
        .mic_owner
        .compare_exchange(owner, 0, Ordering::Relaxed, Ordering::Relaxed)
        .is_ok()
    {
        *up.mic.lock().await = Value::Null
    }
    Ok(())
}
type Tx = mpsc::Sender<Message>;
#[derive(Default)]
pub(super) struct Cameras {
    sinks: HashMap<u64, (Tx, bool)>,
    source: Option<(u64, Tx)>,
    start: Option<Message>,
}
fn msg(v: Value) -> Message {
    Message::Text(v.to_string().into())
}
impl Cameras {
    fn status(&self) {
        if let Some((_, tx)) = &self.source {
            let _=tx.try_send(msg(json!({"type":"status","sinkConnected":!self.sinks.is_empty(),"ready":self.sinks.values().any(|(_,ready)|*ready)})));
        }
    }
    fn broadcast(&mut self, m: Message) {
        let delta = matches!(&m,Message::Binary(b) if b.first()==Some(&2));
        self.sinks.retain(|_, (tx, _)| {
            if delta && tx.capacity() <= 2 {
                return !tx.is_closed();
            }
            tx.try_send(m.clone()).is_ok()
        });
    }
    fn stop(&mut self) {
        self.start = None;
        self.broadcast(msg(json!({"type":"stop"})));
        self.source = None
    }
}
pub async fn camera(app: Shared, sink: bool, ws: WebSocket) {
    relay_camera(app, sink, ws, None).await
}
async fn relay_camera(
    app: Shared,
    sink: bool,
    mut ws: WebSocket,
    lease: Option<(Arc<Upstream>, u64)>,
) {
    let id = rand::random::<u64>();
    let (tx, mut rx) = mpsc::channel(6);
    let hub = &app.desktop.cams;
    {
        let mut state = hub.lock().await;
        if sink {
            if let Some(start) = &state.start {
                let _ = tx.try_send(start.clone());
            }
            state.sinks.insert(id, (tx, false));
        } else {
            if state.source.is_some() {
                state.stop()
            }
            state.source = Some((id, tx));
        }
        state.status()
    }
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
        _=tick.tick(),if lease.is_some()=>{if lease.as_ref().is_some_and(|(up,v)|up.camera_owner.load(Ordering::Relaxed)!=*v){break}},
        next=rx.recv()=>{let Some(m)=next else{break};if ws.send(m).await.is_err(){break}},
        next=ws.recv()=>{
        let Some(Ok(m))=next else{break};
        if matches!(m,Message::Close(_)){break}
        let mut state=hub.lock().await;
        if !sink&&state.source.as_ref().is_none_or(|(active,_)|*active!=id){break}
        match &m{
        Message::Text(s)if s.len()<=4096=>{
        let Ok(v)=serde_json::from_str::<Value>(s)else{continue};
        match text(&v,"type"){
        "ping"=>{drop(state);let _=ws.send(msg(json!({"type":"pong"}))).await;},
        "status" if sink=>{if let (Some(ready),Some((_,status)))=(v["ready"].as_bool(),state.sinks.get_mut(&id)){*status=ready}state.status()},
        "start" if !sink=>{state.start=Some(m.clone());state.broadcast(m)},
        "stop" if !sink=>{state.start=None;state.broadcast(m)},
        _=>()
        }
        },
        Message::Binary(b) if !sink&&(5..=4194304).contains(&b.len())&&matches!(b[0],1..=3)=>state.broadcast(m),
        _=>()
        }
        }
        }
    }
    let mut state = hub.lock().await;
    if sink {
        state.sinks.remove(&id);
        state.status()
    } else if state
        .source
        .as_ref()
        .is_some_and(|(active, _)| *active == id)
    {
        state.stop()
    }
}
async fn linux_camera(
    cfg: &Config,
    up: Arc<Upstream>,
    owner: u64,
    mut ws: WebSocket,
) -> Result<()> {
    const SCRIPT: &str = include_str!("camera.sh");
    let mut process = None::<Child>;
    let mut format = "";
    let mut ready = false;
    let mut need_key = true;
    let mut started = now();
    let mut tick = tokio::time::interval(Duration::from_millis(200));
    let (tx, mut rx) = mpsc::channel::<u64>(2);
    loop {
        if up.camera_owner.load(Ordering::Relaxed) != owner {
            break;
        }
        tokio::select! {
        _=tick.tick()=>{
        if let Some(child)=process.as_mut(){
        if child.try_wait()?.is_some()||(!ready&&now().saturating_sub(started)>15000){
        ws.send(msg(json!({"type":"status","sinkConnected":false,"ready":false,"error":"Check the Reflex Camera loopback device or PipeWire and GStreamer installation."}))).await?;break
        }
        }
        },
        stamp=rx.recv()=>{
        if stamp==Some(started)&&process.is_some(){ready=true;ws.send(msg(json!({"type":"status","sinkConnected":true,"ready":true}))).await?}
        },
        m=ws.recv()=>match m{
        Some(Ok(Message::Text(s)))=>{
        let Ok(v)=serde_json::from_str::<Value>(&s)else{continue};
        if v["type"]=="stop"{process=None;continue}
        if v["type"]!="start"{continue}
        let fmt=match text(&v,"codec"){"h264"=>"h264","jpeg"=>"mjpeg",_=>continue};
        if fmt==format&&process.is_some(){continue}
        format=fmt;
        let mut cmd=if up.machine["local"]==true{let mut c=Command::new("/bin/sh");c.args(["-c",SCRIPT,"reflex-camera",fmt]);c}else{ssh(cfg,&up.machine,None,Some(&format!("sh -c {} reflex-camera {fmt}",quote(SCRIPT))))?};
        let mut child=cmd.kill_on_drop(true).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        started=now();ready=false;need_key=true;
        let stamp=started;
        let sender=tx.clone();
        let mut lines=BufReader::new(child.stdout.take().unwrap()).lines();
        tokio::spawn(async move{
        let mut reported=false;
        while let Ok(Some(line))=lines.next_line().await{
        if !reported&&(line.contains("reflexcam.GstPad:sink: caps = video/x-raw")||line.strip_prefix("frame=").is_some_and(|n|n.trim().parse::<usize>().unwrap_or(0)>0)){
        let _=sender.send(stamp).await;reported=true
        }
        }
        });
        process=Some(child)
        },
        Some(Ok(Message::Binary(b))) if (6..=4194304).contains(&b.len())=>{
        let Some(child)=process.as_mut()else{continue};
        if !matches!((format,b[0]),("h264",1|2)|("mjpeg",3))||b[0]==2&&need_key{continue}
        need_key=false;
        timeout(Duration::from_secs(2),child.stdin.as_mut().unwrap().write_all(&b[5..])).await??;
        },
        Some(Ok(Message::Close(_)))|None|Some(Err(_))=>break,
        _=>()
        }
        }
    }
    Ok(())
}
