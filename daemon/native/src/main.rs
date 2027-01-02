use sha2::Digest;
mod auth;
#[allow(dead_code)]
mod capabilities;
mod contracts;
mod cua;
mod desktop;
mod feed;
mod gate;
mod identity;
mod media;
mod phone;
mod routing;
mod state;
mod terminal;
use anyhow::Result;
use axum::{
    extract::{DefaultBodyLimit, Path, Query, Request, State, WebSocketUpgrade},
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{any, get},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    net::TcpListener,
    signal::unix::{signal, SignalKind},
    sync::Mutex,
};

type Shared = Arc<App>;
type Params = HashMap<String, String>;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn env(key: &str, fallback: &str) -> String {
    std::env::var(key)
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback.into())
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn error(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({"ok":false,"error":msg}))).into_response()
}
#[derive(Debug)]
struct HttpError {
    status: StatusCode,
    message: String,
}
impl HttpError {
    fn new(status: StatusCode, message: impl Into<String>) -> anyhow::Error {
        anyhow::Error::new(Self {
            status,
            message: message.into(),
        })
    }
}
impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for HttpError {}
struct Config {
    data: PathBuf,
    web: PathBuf,
    home: String,
    core: String,
    sock: String,
    backend: String,
    bind: String,
    port: u16,
    token: String,
    show: bool,
    harness: String,
    undo: u64,
}
impl Config {
    fn load() -> Result<Self> {
        let home = env("HOME", "/tmp");
        let session = env("HC_SESSION", "default");
        let h = env("HERDR_SESSION", "");
        let root = if h.is_empty() {
            format!("{home}/.config/herdr")
        } else {
            format!("{home}/.config/herdr/sessions/{h}")
        };
        let token = env("REFLEX_TOKEN", "");
        Ok(Self {
            data: env(
                "REFLEX_DATA",
                &format!("{home}/Library/Application Support/Reflex"),
            )
            .into(),
            web: env("REFLEX_WEB", "web").into(),
            core: env(
                "REFLEX_CORE_SOCKET",
                &format!("{home}/.local/state/herdr-core/{session}/{session}.sock"),
            ),
            sock: env("REFLEX_HERDR_SOCKET", &format!("{root}/herdr.sock")),
            backend: env("REFLEX_BACKEND", "core"),
            bind: env("REFLEX_BIND", "127.0.0.1"),
            port: env("REFLEX_PORT", "47823").parse()?,
            show: token.is_empty(),
            token: if token.is_empty() {
                format!("rx{}", auth::random())
            } else {
                token
            },
            harness: env("REFLEX_HARNESS", "claude"),
            undo: env("REFLEX_UNDO_MS", "0").parse()?,
            home,
        })
    }
    fn ready(&self) -> Value {
        json!({"ready":{"url":format!("http://{}:{}",self.bind,self.port),"port":self.port,
 "token":if self.show{&self.token}else{"(from REFLEX_TOKEN)"},"herdr":self.sock,"core":self.core,"backend":self.backend,"harness":self.harness,"data":self.data}})
    }
}
struct App {
    cfg: Config,
    relay: Option<String>,
    broker: Arc<cua::Broker>,
    voice: Arc<cua::VoiceManager>,
    feed: Arc<feed::Feed>,
    gate: Arc<gate::Gate>,
    state: Mutex<state::Model>,
    snapshots: tokio::sync::watch::Sender<String>,
    alert_snapshots: tokio::sync::watch::Sender<String>,
    alerts: Arc<feed::Alerts>,
    phones: phone::Relay,
    auth: auth::Sessions,
    desktop: desktop::Manager,
}
fn router(app: Shared) -> Router {
    Router::new()
        .route("/api/{*path}", any(api))
        .route("/ws/{*path}", any(websocket))
        .route("/desktop/{*path}", any(desktop::proxy))
        .fallback(get(media::asset))
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .layer(axum::middleware::from_fn_with_state(
            app.clone(),
            auth::check,
        ))
        .with_state(app)
}
async fn api(
    State(app): State<Shared>,
    Path(path): Path<String>,
    Query(params): Query<Params>,
    method: Method,
    headers: HeaderMap,
    bytes: axum::body::Bytes,
) -> Response {
    let mut body: Value = if bytes.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(v) if v.is_object() => v,
            _ => return error(StatusCode::BAD_REQUEST, "expected a JSON object"),
        }
    };
    for (k, v) in params {
        if k == "t" || k == "g" {
            continue;
        }
        body.as_object_mut()
            .unwrap()
            .entry(k)
            .or_insert(Value::String(v));
    }
    let path = format!("/api/{path}");
    // Cookie-authenticated GET and HEAD requests must never dispatch actions.
    if method != Method::POST
        && (!matches!(method, Method::GET | Method::HEAD)
            || !matches!(
                path.as_str(),
                "/api/health"
                    | "/api/auth/cookie"
                    | "/api/media"
                    | "/api/state"
                    | "/api/config"
                    | "/api/alerts"
                    | "/api/pane"
                    | "/api/folders"
                    | "/api/profiles"
                    | "/api/stopped"
                    | "/api/sessions"
                    | "/api/feed"
                    | "/api/feed/prefs"
                    | "/api/gate/status"
                    | "/api/gate/log"
                    | "/api/desktops"
                    | "/api/desktops/settings"
                    | "/api/desktops/stats"
                    | "/api/jev/ping"
                    | "/api/decision/ping"
                    | "/api/voice/status"
                    | "/api/voice/skills"
                    | "/api/voice/entities"
                    | "/api/voice/replays"
                    | "/api/voice/agenda"
            ))
    {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    if method != Method::POST && path == "/api/feed/prefs" {
        body = json!({});
    }
    if auth::relay(&app, &headers) && text(&body, "machine") != "this-mac" {
        return StatusCode::FORBIDDEN.into_response();
    }
    if path.starts_with("/api/desktops/") {
        body["_method"] = json!(method.as_str());
    }
    if path == "/api/gate/veto" {
        app.broker.revoke_pane(text(&body, "pane")).await;
    }
    match path.as_str() {
        "/api/health" => {
            return Json(json!({"ok":true,"service":"reflexd","desktopRelay":app.relay.is_some()}))
                .into_response()
        }
        "/api/auth/cookie" | "/api/pair" | "/api/auth/grant" => {
            return auth::session(&app, &path, &body, &headers).await
        }
        "/api/media" if method == Method::GET || method == Method::HEAD => {
            return media::serve(&app, &body, &headers, method == Method::HEAD).await
        }
        "/api/upload" => return media::upload(&app, &body).await,
        "/api/desktops/context" | "/api/desktops/action" | "/api/desktops/control" => {
            return app.desktop.control_api(&app, &path, &body).await
        }
        _ => {}
    }
    let result = match path.as_str() {
        "/api/alerts" => app.alerts.api(method == Method::GET, &body).await,
        "/api/feed" | "/api/feed/post" | "/api/feed/open" | "/api/feed/reply"
        | "/api/feed/playback" | "/api/feed/read" | "/api/feed/resolve" | "/api/feed/dismiss"
        | "/api/feed/snooze" | "/api/feed/prefs" => app.feed.api(&path, &body).await,
        "/api/gate" | "/api/gate/status" | "/api/gate/log" | "/api/gate/config"
        | "/api/gate/veto" | "/api/gate/hold" | "/api/gate/eval" | "/api/gate/key" => {
            app.gate.api(&path, &body).await
        }
        "/api/config" | "/api/profiles" | "/api/folders" | "/api/reindex" | "/api/route"
        | "/api/candidates" | "/api/explain" | "/api/jev/ping" | "/api/decision/ping" => {
            routing::api(&app, &path, &body).await
        }
        "/api/voice/status" | "/api/voice/config" | "/api/voice/settings" | "/api/voice/stop"
        | "/api/voice/partial" | "/api/voice/utterance" | "/api/voice/steer"
        | "/api/voice/ambient" | "/api/voice/confirm" | "/api/voice/entities"
        | "/api/voice/replays" | "/api/voice/companion/warm" | "/api/voice/companion/send"
        | "/api/voice/companion/reset" | "/api/voice/hud" | "/api/voice/hud/answer"
        | "/api/voice/skills" | "/api/voice/skills/action" | "/api/voice/agenda"
        | "/api/voice/agenda/intake" | "/api/voice/agenda/preview" | "/api/voice/agenda/dispatch"
        | "/api/voice/agenda/clear" | "/api/voice/clarification/dismiss"
        | "/api/cua/do" => app.voice.api(&app, &path, &body).await,
        "/api/desktops" | "/api/machine/pausing" => app.desktop.api(&app, &path, &body).await,
        p if p.starts_with("/api/desktops/") => app.desktop.api(&app, &path, &body).await,
        "/api/state" | "/api/focus" | "/api/note" | "/api/dismiss" | "/api/answer"
        | "/api/cancel" | "/api/send" | "/api/spawn" | "/api/resume" => {
            state::api(&app, &path, &body).await
        }
        "/api/keys" | "/api/text" | "/api/pane" | "/api/term" | "/api/stopped" | "/api/close"
        | "/api/sessions" => {
            let res = terminal::api(&app.cfg.core, &path, &body).await;
            if path == "/api/close" && res.as_ref().is_ok_and(|r| r["ok"] == true) {
                app.feed.cancel_child(text(&body, "pane")).await;
            }
            res
        }
        _ => return error(StatusCode::NOT_FOUND, "unknown endpoint"),
    };
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => {
            if let Some(http) = e.downcast_ref::<HttpError>() {
                error(http.status, &http.message)
            } else {
                error(StatusCode::BAD_REQUEST, &e.to_string())
            }
        }
    }
}
async fn websocket(
    State(app): State<Shared>,
    Path(path): Path<String>,
    Query(mut q): Query<Params>,
    req: Request,
) -> Response {
    if path == "term" && req.method() == Method::POST {
        return terminal::tickets::issue(q).await;
    }
    if let Some(id) = req.headers().get("x-reflex-ticket") {
        if path != "term"
            || req.method() != Method::GET
            || !auth::header(req.headers(), "upgrade").eq_ignore_ascii_case("websocket")
        {
            return StatusCode::BAD_REQUEST.into_response();
        }
        let Some(params) = terminal::tickets::redeem(id.to_str().unwrap_or_default()).await else {
            return StatusCode::FORBIDDEN.into_response();
        };
        q = params;
    }
    use axum::extract::FromRequestParts;
    let Ok(ws) = WebSocketUpgrade::from_request_parts(&mut req.into_parts().0, &()).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let ws = ws.max_message_size(64 * 1024 * 1024);
    match path.as_str() {
        "state" | "alerts" => {
            ws.on_upgrade(move |socket| state::stream(app, path == "alerts", socket))
        }
        "cam" => ws.on_upgrade(move |socket| {
            desktop::camera(app, q.get("role").is_some_and(|v| v == "sink"), socket)
        }),
        "phone/source" | "phone/viewer" => ws.on_upgrade(move |socket| async move {
            app.phones.connect(path == "phone/source", socket).await
        }),
        "term" | "observe" if q.contains_key("pane") || q.contains_key("paint") => {
            ws.on_upgrade(move |socket| {
                terminal::websocket(app.cfg.core.clone(), path == "observe", q, socket)
            })
        }
        _ => StatusCode::BAD_REQUEST.into_response(),
    }
}
async fn shutdown(parent: Option<libc::pid_t>) {
    let mut terminate = signal(SignalKind::terminate()).unwrap();
    tokio::select! {_=terminate.recv()=>{},_=tokio::signal::ctrl_c()=>{},_=async{loop{
    tokio::time::sleep(Duration::from_secs(2)).await;
    if parent.is_some_and(|pid|unsafe{libc::getppid()}!=pid){break}
    }}=>{}}
}
#[tokio::main]
async fn main() -> Result<()> {
    let parent = (env("REFLEX_EXIT_WITH_PARENT", "0") == "1").then(|| unsafe { libc::getppid() });
    gate::start_key_reader()?;
    let mut cfg = Config::load()?;
    let listener = TcpListener::bind((cfg.bind.as_str(), cfg.port))
        .await
        .map_err(|e| anyhow::anyhow!("cannot listen on {}:{}: {e}", cfg.bind, cfg.port))?;
    cfg.port = listener.local_addr()?.port();
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&cfg.data)?;
    let lock = std::fs::File::create(cfg.data.join("reflexd.lock"))?;
    lock.try_lock()?;
    let gate = gate::Gate::new(&cfg.data, &cfg.core).await?;
    let feed = feed::Feed::new(&cfg.data, &cfg.core).await?;
    gate.attach_feed(feed.clone()).await;
    let alerts = feed::Alerts::new(
        &cfg.data,
        &format!("{:x}", sha2::Sha256::digest(cfg.token.as_bytes())),
    );
    let broker = cua::Broker::new(&cfg.data, gate.clone()).await?;
    let voice = cua::VoiceManager::new(cfg.data.clone());
    broker.attach_voice(voice.clone()).await;
    let relay = if cfg!(target_os = "macos") && parent.is_some() {
        auth::create_relay(&cfg).ok()
    } else {
        None
    };
    let app = Arc::new(App {
        cfg,
        gate,
        feed,
        alerts,
        broker,
        voice,
        relay,
        state: Mutex::new(state::Model::default()),
        snapshots: tokio::sync::watch::channel(String::new()).0,
        alert_snapshots: tokio::sync::watch::channel(String::new()).0,
        phones: Default::default(),
        auth: Default::default(),
        desktop: Default::default(),
    });
    desktop::monitor(app.clone());
    state::start(app.clone());
    println!("{}", app.cfg.ready());
    let (stop, shutdown_rx) = tokio::sync::oneshot::channel();
    let mut server = tokio::spawn(async move {
        axum::serve(listener, router(app))
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await
    });
    tokio::select! {
    result=&mut server=>result??,
    _=shutdown(parent)=>{let _=stop.send(());let _=tokio::time::timeout(Duration::from_secs(2),server).await;}
    }
    Ok(())
}
