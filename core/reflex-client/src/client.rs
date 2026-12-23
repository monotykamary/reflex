//! Async Reflex daemon REST + `/ws/state` streaming client using pure-Rust
//! `reqwest` (rustls-ring) and `tokio-tungstenite` (rustls-webpki-roots),
//! backed directly by the formally proven `ConnectionLifecycle` machine.

use crate::error::{ClientResult, ReflexClientError};
use crate::machines::{ConnEvent, ConnectionLifecycle, ConnectionLifecycleInput};
use crate::terminal::{connection_snapshot, validate_auth_binding};
use futures_util::{SinkExt, StreamExt};
use reflex_wire::{
    AuthGrantResponse, CandidatesResponse, ClientConfig, ConnectionSnapshot, DesktopInfo,
    DesktopLaunchResponse, DesktopsListResponse, FeedOpenResponse, FeedReplyRequest,
    FeedReplyResponse, FeedSnapshotResponse, FolderInfo, FoldersResponse, GateStatusInfo,
    HealthResponse, OkResponse, PaneResponse, PendingInfo, RouteResponse, StateInfo, StoppedInfo,
    StoppedResponse,
};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE, COOKIE, ORIGIN};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

pub type StateCallback = Arc<dyn Fn(StateInfo) + Send + Sync>;
pub type StateConnCallback = Arc<dyn Fn(ConnectionSnapshot) + Send + Sync>;
pub type StateErrCallback = Arc<dyn Fn(String) + Send + Sync>;

/// Pure-Rust async HTTP + WebSocket client for `reflexd`.
#[derive(Clone)]
pub struct DaemonClient {
    config: ClientConfig,
    http: reqwest::Client,
}

impl DaemonClient {
    pub fn new(config: ClientConfig) -> ClientResult<Self> {
        let (has_token, origin_valid) = validate_auth_binding(
            &config.base_url,
            &config.token,
            config.origin.as_deref(),
        );
        if !has_token || !origin_valid {
            return Err(ReflexClientError::Unauthorized {
                detail: "base_url, token, or origin binding is invalid".into(),
            });
        }
        url::Url::parse(&config.base_url).map_err(|e| ReflexClientError::InvalidConfig {
            detail: format!("invalid base_url: {e}"),
        })?;

        let mut headers = HeaderMap::new();
        let trimmed_tok = config.token.trim();
        if trimmed_tok.starts_with("reflex_session=") {
            headers.insert(
                COOKIE,
                HeaderValue::from_str(trimmed_tok).map_err(|e| {
                    ReflexClientError::InvalidConfig {
                        detail: format!("invalid cookie header: {e}"),
                    }
                })?,
            );
        } else {
            headers.insert(
                AUTHORIZATION,
                HeaderValue::from_str(&format!("Bearer {trimmed_tok}")).map_err(|e| {
                    ReflexClientError::InvalidConfig {
                        detail: format!("invalid token header: {e}"),
                    }
                })?,
            );
        }
        if let Some(orig) = &config.origin {
            headers.insert(
                ORIGIN,
                HeaderValue::from_str(orig).map_err(|e| ReflexClientError::InvalidConfig {
                    detail: format!("invalid origin header: {e}"),
                })?,
            );
        }

        let timeout_ms = if config.request_timeout_ms == 0 {
            30_000
        } else {
            config.request_timeout_ms
        };
        let http = reqwest::Client::builder()
            .default_headers(headers)
            .timeout(Duration::from_millis(timeout_ms))
            .build()
            .map_err(|e| ReflexClientError::Network {
                detail: format!("failed to construct reqwest client: {e}"),
            })?;

        Ok(Self { config, http })
    }

    pub fn config(&self) -> &ClientConfig {
        &self.config
    }

    fn url(&self, path: &str) -> String {
        format!(
            "{}/{}",
            self.config.base_url.trim_end_matches('/'),
            path.trim_start_matches('/')
        )
    }

    async fn get_json<T: DeserializeOwned>(&self, path: &str) -> ClientResult<T> {
        let resp = self
            .http
            .get(self.url(path))
            .send()
            .await
            .map_err(|e| ReflexClientError::Network {
                detail: e.to_string(),
            })?;
        Self::decode_response(resp).await
    }

    async fn post_json<T: DeserializeOwned>(&self, path: &str, body: Value) -> ClientResult<T> {
        let resp = self
            .http
            .post(self.url(path))
            .header(CONTENT_TYPE, "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| ReflexClientError::Network {
                detail: e.to_string(),
            })?;
        Self::decode_response(resp).await
    }

    async fn decode_response<T: DeserializeOwned>(resp: reqwest::Response) -> ClientResult<T> {
        let status = resp.status();
        let text = resp.text().await.map_err(|e| ReflexClientError::Network {
            detail: e.to_string(),
        })?;
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(ReflexClientError::Unauthorized {
                detail: format!("HTTP {}: {}", status.as_u16(), text),
            });
        }
        if !status.is_success() {
            return Err(ReflexClientError::Daemon {
                detail: format!("HTTP {}: {}", status.as_u16(), text),
            });
        }
        serde_json::from_str(&text).map_err(|e| ReflexClientError::Protocol {
            detail: format!("json decode failed: {e}"),
        })
    }

    pub async fn health(&self) -> ClientResult<HealthResponse> {
        self.get_json("/api/health").await
    }

    pub async fn state(&self) -> ClientResult<StateInfo> {
        self.get_json("/api/state").await
    }

    pub async fn stopped(&self) -> ClientResult<Vec<StoppedInfo>> {
        let res: StoppedResponse = self.get_json("/api/stopped").await?;
        Ok(res.stopped)
    }

    pub async fn route(&self, text: &str, dry: bool) -> ClientResult<RouteResponse> {
        self.post_json("/api/route", json!({ "text": text, "dry": dry }))
            .await
    }

    pub async fn candidates(
        &self,
        text: &str,
        harness: Option<&str>,
        machine: Option<&str>,
    ) -> ClientResult<CandidatesResponse> {
        let mut body = json!({ "text": text });
        if let Some(h) = harness {
            body["harness"] = json!(h);
        }
        if let Some(m) = machine {
            body["machine"] = json!(m);
        }
        self.post_json("/api/candidates", body).await
    }

    pub async fn send(&self, pane: &str, text: &str, label: &str) -> ClientResult<PendingInfo> {
        self.post_json(
            "/api/send",
            json!({ "pane": pane, "text": text, "label": label }),
        )
        .await
    }

    pub async fn spawn(
        &self,
        cwd: &str,
        kind: &str,
        profile: Option<&str>,
        text: &str,
    ) -> ClientResult<PendingInfo> {
        self.post_json(
            "/api/spawn",
            json!({
                "cwd": cwd,
                "kind": kind,
                "profile": profile.unwrap_or(""),
                "text": text
            }),
        )
        .await
    }

    pub async fn answer(&self, item: i64, pane: &str, key: &str) -> ClientResult<bool> {
        let mut body = json!({ "item": item, "key": key });
        if !pane.is_empty() {
            body["pane"] = json!(pane);
        }
        let res: OkResponse = self.post_json("/api/answer", body).await?;
        Ok(res.ok)
    }

    pub async fn dismiss_item(&self, item: i64) -> ClientResult<bool> {
        let res: OkResponse = self.post_json("/api/dismiss", json!({ "item": item })).await?;
        Ok(res.ok)
    }

    pub async fn close_pane(&self, pane: &str) -> ClientResult<bool> {
        let res: PaneResponse = self.post_json("/api/close", json!({ "pane": pane })).await?;
        if res.ok {
            return Ok(true);
        }
        let err = res.error.unwrap_or_default().to_ascii_lowercase();
        Ok(err.contains("not_found") || err.contains("no terminal") || err.contains("not found"))
    }

    pub async fn focus_pane(&self, pane: &str) -> ClientResult<bool> {
        let res: OkResponse = self.post_json("/api/focus", json!({ "pane": pane })).await?;
        Ok(res.ok)
    }

    pub async fn send_text(&self, pane: &str, text: &str) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/text", json!({ "pane": pane, "text": text }))
            .await?;
        Ok(res.ok)
    }

    pub async fn send_keys(&self, pane: &str, key: &str) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/keys", json!({ "pane": pane, "key": key }))
            .await?;
        Ok(res.ok)
    }

    pub async fn pane_text(&self, pane: &str, lines: u32) -> ClientResult<String> {
        let mut parsed = url::Url::parse(&self.url("/api/pane")).map_err(|e| {
            ReflexClientError::InvalidConfig {
                detail: e.to_string(),
            }
        })?;
        parsed
            .query_pairs_mut()
            .append_pair("id", pane)
            .append_pair("lines", &lines.to_string());
        let resp = self
            .http
            .get(parsed)
            .send()
            .await
            .map_err(|e| ReflexClientError::Network {
                detail: e.to_string(),
            })?;
        let res: PaneResponse = Self::decode_response(resp).await?;
        Ok(if res.ok { res.text.unwrap_or_default() } else { String::new() })
    }

    pub async fn folders(&self, query: &str, machine: Option<&str>) -> ClientResult<Vec<FolderInfo>> {
        let mut parsed = url::Url::parse(&self.url("/api/folders")).map_err(|e| {
            ReflexClientError::InvalidConfig {
                detail: e.to_string(),
            }
        })?;
        {
            let mut qp = parsed.query_pairs_mut();
            qp.append_pair("q", query);
            if let Some(m) = machine {
                qp.append_pair("machine", m);
            }
        }
        let resp = self
            .http
            .get(parsed)
            .send()
            .await
            .map_err(|e| ReflexClientError::Network {
                detail: e.to_string(),
            })?;
        let res: FoldersResponse = Self::decode_response(resp).await?;
        Ok(res.folders.unwrap_or_default())
    }

    pub async fn feed_snapshot(&self, project: Option<&str>) -> ClientResult<FeedSnapshotResponse> {
        let mut parsed = url::Url::parse(&self.url("/api/feed")).map_err(|e| {
            ReflexClientError::InvalidConfig {
                detail: e.to_string(),
            }
        })?;
        {
            let mut qp = parsed.query_pairs_mut();
            qp.append_pair("scope", "timeline");
            qp.append_pair("limit", "160");
            if let Some(p) = project.filter(|s| !s.is_empty()) {
                qp.append_pair("project", p);
            }
        }
        let resp = self
            .http
            .get(parsed)
            .send()
            .await
            .map_err(|e| ReflexClientError::Network {
                detail: e.to_string(),
            })?;
        Self::decode_response(resp).await
    }

    pub async fn feed_open(&self, id: &str) -> ClientResult<FeedOpenResponse> {
        self.post_json("/api/feed/open", json!({ "id": id })).await
    }

    pub async fn feed_reply(&self, req: &FeedReplyRequest) -> ClientResult<FeedReplyResponse> {
        let mut payload = json!({
            "id": req.id,
            "body": req.body,
            "resolve": req.resolve,
        });
        if let Some(key) = &req.choice_key {
            if !key.is_empty() {
                payload["choiceKey"] = json!(key);
            }
        }
        if !req.images.is_empty() {
            payload["images"] = json!(req.images);
        }
        if let Some(mp) = &req.media_path {
            payload["mediaPath"] = json!(mp);
        }
        if let Some(mdp) = &req.media_display_path {
            payload["mediaDisplayPath"] = json!(mdp);
        }
        if let Some(t) = req.media_time_ms {
            payload["mediaTimeMs"] = json!(t);
        }
        if let Some(i) = req.media_index {
            payload["mediaIndex"] = json!(i);
        }
        if let Some(c) = req.media_count {
            payload["mediaCount"] = json!(c);
        }
        self.post_json("/api/feed/reply", payload).await
    }

    pub async fn feed_read(&self, id: &str, reply_ids: &[String]) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/feed/read", json!({ "id": id, "replyIds": reply_ids }))
            .await?;
        Ok(res.ok)
    }

    pub async fn feed_snooze(&self, id: &str, until_ms: i64) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/feed/snooze", json!({ "id": id, "until": until_ms }))
            .await?;
        Ok(res.ok)
    }

    pub async fn feed_dismiss(&self, id: &str) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/feed/dismiss", json!({ "id": id }))
            .await?;
        Ok(res.ok)
    }

    pub async fn feed_resolve(&self, id: &str) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/feed/resolve", json!({ "id": id }))
            .await?;
        Ok(res.ok)
    }

    pub async fn gate_status(&self) -> ClientResult<GateStatusInfo> {
        self.get_json("/api/gate/status").await
    }

    pub async fn gate_veto(&self, pane: &str) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/gate/veto", json!({ "pane": pane }))
            .await?;
        Ok(res.ok)
    }

    pub async fn desktops(&self) -> ClientResult<Vec<DesktopInfo>> {
        let res: DesktopsListResponse = self.get_json("/api/desktops").await?;
        Ok(res.desktops.unwrap_or_default())
    }

    pub async fn desktop_launch(&self, machine: &str) -> ClientResult<DesktopLaunchResponse> {
        self.post_json("/api/desktops/launch", json!({ "machine": machine }))
            .await
    }

    pub async fn desktop_stop(&self, machine: &str) -> ClientResult<bool> {
        let res: OkResponse = self
            .post_json("/api/desktops/stop", json!({ "machine": machine }))
            .await?;
        Ok(res.ok)
    }

    pub async fn auth_grant(&self) -> ClientResult<AuthGrantResponse> {
        self.post_json("/api/auth/grant", json!({})).await
    }

    /// Builds the `/ws/state` WebSocket URL matching `base_url`.
    pub fn state_ws_url(&self) -> ClientResult<String> {
        let mut parsed = url::Url::parse(&self.config.base_url).map_err(|e| {
            ReflexClientError::InvalidConfig {
                detail: e.to_string(),
            }
        })?;
        let scheme = match parsed.scheme() {
            "https" | "wss" => "wss",
            "http" | "ws" => "ws",
            other => {
                return Err(ReflexClientError::InvalidConfig {
                    detail: format!("unsupported scheme {other}"),
                })
            }
        };
        parsed
            .set_scheme(scheme)
            .map_err(|_| ReflexClientError::InvalidConfig {
                detail: "failed to switch URL scheme".into(),
            })?;
        parsed.set_path("/ws/state");
        parsed.set_query(None);
        Ok(parsed.to_string())
    }

    /// Runs the `/ws/state` streaming loop governed by `ConnectionLifecycle`.
    pub async fn run_state_stream(
        &self,
        lifecycle: Arc<Mutex<ConnectionLifecycle>>,
        mut shutdown_rx: oneshot::Receiver<()>,
        on_state: StateCallback,
        on_conn: StateConnCallback,
        on_err: StateErrCallback,
    ) {
        let (has_token, origin_valid) = validate_auth_binding(
            &self.config.base_url,
            &self.config.token,
            self.config.origin.as_deref(),
        );
        let ws_url = match self.state_ws_url() {
            Ok(u) => u,
            Err(e) => {
                on_err(e.to_string());
                return;
            }
        };

        let mut active_epoch = {
            let mut lc = lifecycle.lock().unwrap();
            let _ = lc.step(ConnectionLifecycleInput {
                event: ConnEvent::ConnectStart,
                event_epoch: 0,
                has_token,
                origin_valid,
            });
            let ok = lc.state().accepted_event;
            let ep = lc.state().epoch;
            let snap = connection_snapshot(&lc, None);
            drop(lc);
            on_conn(snap);
            if !ok {
                on_err("state stream refused: invalid credentials or origin".into());
                return;
            }
            ep
        };

        let mut last_state: Option<StateInfo> = None;

        loop {
            let mut req = match ws_url.as_str().into_client_request() {
                Ok(r) => r,
                Err(e) => {
                    on_err(format!("ws request build error: {e}"));
                    return;
                }
            };
            let trimmed_tok = self.config.token.trim();
            if trimmed_tok.starts_with("reflex_session=") {
                if let Ok(val) = HeaderValue::from_str(trimmed_tok) {
                    req.headers_mut().insert(COOKIE, val);
                }
            } else if let Ok(val) = HeaderValue::from_str(&format!("Bearer {trimmed_tok}")) {
                req.headers_mut().insert(AUTHORIZATION, val);
            }
            if let Some(orig) = &self.config.origin {
                if let Ok(val) = HeaderValue::from_str(orig) {
                    req.headers_mut().insert(ORIGIN, val);
                }
            }

            let err_note = match tokio_tungstenite::connect_async(req).await {
                Ok((ws_stream, _)) => {
                    let opened = {
                        let mut lc = lifecycle.lock().unwrap();
                        let _ = lc.step(ConnectionLifecycleInput {
                            event: ConnEvent::SocketOpened,
                            event_epoch: active_epoch,
                            has_token,
                            origin_valid,
                        });
                        let ok = lc.state().accepted_event && lc.state().live_sockets == 1;
                        let snap = connection_snapshot(&lc, None);
                        drop(lc);
                        on_conn(snap);
                        ok
                    };
                    if !opened {
                        return;
                    }

                    let (mut write, mut read) = ws_stream.split();
                    let mut disconnect_reason: Option<String> = None;
                    loop {
                        tokio::select! {
                            _ = &mut shutdown_rx => {
                                let _ = write.send(Message::Close(None)).await;
                                let mut lc = lifecycle.lock().unwrap();
                                let _ = lc.step(ConnectionLifecycleInput {
                                    event: ConnEvent::UserClose,
                                    event_epoch: active_epoch,
                                    has_token,
                                    origin_valid,
                                });
                                let snap = connection_snapshot(&lc, None);
                                drop(lc);
                                on_conn(snap);
                                return;
                            }
                            frame = read.next() => {
                                match frame {
                                    Some(Ok(Message::Text(txt))) => {
                                        match serde_json::from_str::<StateInfo>(txt.as_str()) {
                                            Ok(next) => {
                                                let changed = last_state
                                                    .as_ref()
                                                    .map_or(true, |prev| !prev.same_content(&next));
                                                if changed {
                                                    last_state = Some(next.clone());
                                                    on_state(next);
                                                }
                                            }
                                            Err(e) => on_err(format!("state decode error: {e}")),
                                        }
                                    }
                                    Some(Ok(Message::Ping(p))) => {
                                        let _ = write.send(Message::Pong(p)).await;
                                    }
                                    Some(Ok(Message::Close(_))) | None => break,
                                    Some(Err(e)) => {
                                        disconnect_reason = Some(format!("state ws error: {e}"));
                                        break;
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    disconnect_reason
                }
                Err(e) => Some(format!("state ws connect error: {e}")),
            };

            let (backoff_ms, closed) = {
                let mut lc = lifecycle.lock().unwrap();
                let _ = lc.step(ConnectionLifecycleInput {
                    event: ConnEvent::SocketClosed,
                    event_epoch: active_epoch,
                    has_token,
                    origin_valid,
                });
                let snap = connection_snapshot(&lc, err_note.clone());
                let wait = lc.state().backoff_ms;
                let perm = lc.state().closed_permanently;
                drop(lc);
                on_conn(snap);
                (wait, perm)
            };
            if closed {
                return;
            }
            if let Some(msg) = err_note {
                on_err(msg);
            }

            tokio::select! {
                _ = &mut shutdown_rx => {
                    let mut lc = lifecycle.lock().unwrap();
                    let _ = lc.step(ConnectionLifecycleInput {
                        event: ConnEvent::UserClose,
                        event_epoch: active_epoch,
                        has_token,
                        origin_valid,
                    });
                    let snap = connection_snapshot(&lc, None);
                    drop(lc);
                    on_conn(snap);
                    return;
                }
                _ = tokio::time::sleep(Duration::from_millis(backoff_ms.max(100))) => {}
            }

            let next_epoch = {
                let mut lc = lifecycle.lock().unwrap();
                let _ = lc.step(ConnectionLifecycleInput {
                    event: ConnEvent::BackoffTimerFired,
                    event_epoch: active_epoch,
                    has_token,
                    origin_valid,
                });
                let snap = connection_snapshot(&lc, None);
                let ok = lc.state().accepted_event;
                let ep = lc.state().epoch;
                drop(lc);
                on_conn(snap);
                if !ok {
                    return;
                }
                ep
            };
            active_epoch = next_epoch;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn rest_health_and_state_ws_stream_work_end_to_end() {
        // Spin up a minimal local HTTP + WebSocket test server on an ephemeral port.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // 1. Serve /api/health
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 2048];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            assert!(req.contains("GET /api/health"));
            assert!(req.contains("authorization: Bearer secret-tok") || req.contains("Authorization: Bearer secret-tok"));
            let body = r#"{"ok":true,"service":"reflexd","desktopRelay":false}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
            drop(sock);

            // 2. Serve /ws/state
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let state_json = serde_json::to_string(&StateInfo::empty()).unwrap();
            ws.send(Message::Text(state_json.into())).await.unwrap();
            let _ = ws.next().await;
        });

        let client = DaemonClient::new(ClientConfig {
            base_url: format!("http://{addr}"),
            token: "secret-tok".into(),
            origin: Some(format!("http://{addr}")),
            request_timeout_ms: 5000,
        })
        .unwrap();

        let h = client.health().await.unwrap();
        assert!(h.ok);
        assert_eq!(h.service.as_deref(), Some("reflexd"));

        let lc = Arc::new(Mutex::new(ConnectionLifecycle::default_client()));
        let (tx_done, rx_done) = oneshot::channel();
        let (tx_seen, rx_seen) = oneshot::channel();
        let seen_slot = Arc::new(Mutex::new(Some(tx_seen)));
        let seen_cb = seen_slot.clone();

        let client_clone = client.clone();
        let lc_clone = lc.clone();
        let stream_task = tokio::spawn(async move {
            client_clone
                .run_state_stream(
                    lc_clone,
                    rx_done,
                    Arc::new(move |st| {
                        if let Some(tx) = seen_cb.lock().unwrap().take() {
                            let _ = tx.send(st);
                        }
                    }),
                    Arc::new(|_| {}),
                    Arc::new(|_| {}),
                )
                .await;
        });

        let received = tokio::time::timeout(Duration::from_secs(3), rx_seen)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(received.undo, 2000);
        let _ = tx_done.send(());
        let _ = tokio::time::timeout(Duration::from_secs(2), stream_task).await;
        let _ = tokio::time::timeout(Duration::from_secs(2), server).await;
    }

    #[tokio::test]
    async fn cookie_session_token_sends_cookie_header_for_rest_and_ws() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // 1. REST /api/health must carry Cookie: reflex_session=... (not Bearer)
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 2048];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            let lower = req.to_ascii_lowercase();
            assert!(lower.contains("cookie: reflex_session=cookie-tok-123"), "req={req}");
            assert!(!lower.contains("authorization: bearer"), "req={req}");
            let body = r#"{"ok":true,"service":"reflexd","desktopRelay":false}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
            drop(sock);

            // 2. WebSocket /ws/state must carry Cookie: reflex_session=...
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_hdr_async(
                stream,
                |req: &tokio_tungstenite::tungstenite::handshake::server::Request, resp| {
                    let cookie = req
                        .headers()
                        .get("cookie")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    assert_eq!(cookie, "reflex_session=cookie-tok-123");
                    assert!(req.headers().get("authorization").is_none());
                    Ok(resp)
                },
            )
            .await
            .unwrap();
            let state_json = serde_json::to_string(&StateInfo::empty()).unwrap();
            ws.send(Message::Text(state_json.into())).await.unwrap();
            let _ = ws.next().await;
        });

        let client = DaemonClient::new(ClientConfig {
            base_url: format!("http://{addr}"),
            token: "reflex_session=cookie-tok-123".into(),
            origin: Some(format!("http://{addr}")),
            request_timeout_ms: 5000,
        })
        .unwrap();

        let h = client.health().await.unwrap();
        assert!(h.ok);

        let lc = Arc::new(Mutex::new(ConnectionLifecycle::default_client()));
        let (tx_done, rx_done) = oneshot::channel();
        let (tx_seen, rx_seen) = oneshot::channel();
        let seen_slot = Arc::new(Mutex::new(Some(tx_seen)));
        let seen_cb = seen_slot.clone();

        let client_clone = client.clone();
        let lc_clone = lc.clone();
        let stream_task = tokio::spawn(async move {
            client_clone
                .run_state_stream(
                    lc_clone,
                    rx_done,
                    Arc::new(move |st| {
                        if let Some(tx) = seen_cb.lock().unwrap().take() {
                            let _ = tx.send(st);
                        }
                    }),
                    Arc::new(|_| {}),
                    Arc::new(|_| {}),
                )
                .await;
        });

        let received = tokio::time::timeout(Duration::from_secs(3), rx_seen)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(received.undo, 2000);
        let _ = tx_done.send(());
        let _ = tokio::time::timeout(Duration::from_secs(2), stream_task).await;
        let _ = tokio::time::timeout(Duration::from_secs(2), server).await;
    }
}
