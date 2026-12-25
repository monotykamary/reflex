//! Terminal engine (`/ws/term` binary/JSON protocol + `vt100` screen grid snapshotter
//! + unified `OptimisticEchoEngine` + formally verified `TerminalOwnership`).

use crate::echo::OptimisticEchoEngine;
use crate::error::{ClientResult, ReflexClientError};
use crate::machines::{
    ConnectionLifecycle, OwnershipEvent, TerminalOwnership, TerminalOwnershipInput,
};
use flate2::read::GzDecoder;
use reflex_wire::{
    ConnectionPhase, ConnectionSnapshot, TermPacketHeader, TerminalCell, TerminalColor,
    TerminalCursor, TerminalGridSnapshot, TerminalOwnershipSnapshot, TerminalRow,
    TerminalUrlMatch,
};
use regex::Regex;
use serde_json::{json, Value};
use std::io::Read;
use std::sync::LazyLock;

const DEFAULT_SCROLLBACK: usize = 5000;
const MAX_DECOMPRESSED_PACKET: usize = 16 * 1024 * 1024;

static URL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?:https?|file)://[^\s<>'"`()\[\]{}]+"#).expect("valid url regex")
});

/// Outbound JSON text frame emitted by `TerminalSessionEngine` when stepping the
/// proven `TerminalOwnership` machine or acknowledging packets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutboundTermCommand {
    Json(String),
}

#[derive(Default)]
struct TitleCallbacks {
    title: String,
}

impl vt100::Callbacks for TitleCallbacks {
    fn set_window_title(&mut self, _: &mut vt100::Screen, title: &[u8]) {
        self.title = String::from_utf8_lossy(title).into_owned();
    }
}

/// Pure, platform-agnostic terminal session engine combining:
/// - `vt100::Parser` (screen grid, ANSI/256/RGB colors, scrollback, URL detection)
/// - `TerminalOwnership` (`gdp_rule!`) for zero-flicker ownership & replay fencing
/// - `OptimisticEchoEngine` (`EchoGate` + `OptimisticEchoLaw`) for 0ms remote typing
/// - `/ws/term` v1 binary packet codec (raw & gzip) and JSON control handler
pub struct TerminalSessionEngine {
    pane: String,
    parser: vt100::Parser<TitleCallbacks>,
    ownership: TerminalOwnership,
    echo: OptimisticEchoEngine,
    pty_cols: u16,
    pty_rows: u16,
    mac_open: bool,
    stream_v1: bool,
    input_seq: u64,
    input_ack: u64,
    last_input_sent_ms: Option<(u64, u64)>,
}

impl TerminalSessionEngine {
    pub fn new(pane: impl Into<String>, cols: u16, rows: u16, is_remote: bool) -> Self {
        let cols = cols.clamp(20, 400);
        let rows = rows.clamp(5, 200);
        Self {
            pane: pane.into(),
            parser: vt100::Parser::new_with_callbacks(
                rows,
                cols,
                DEFAULT_SCROLLBACK,
                TitleCallbacks::default(),
            ),
            ownership: TerminalOwnership::fresh(),
            echo: OptimisticEchoEngine::new(true, is_remote),
            pty_cols: cols,
            pty_rows: rows,
            mac_open: false,
            stream_v1: false,
            input_seq: 0,
            input_ack: 0,
            last_input_sent_ms: None,
        }
    }

    pub fn pane(&self) -> &str {
        &self.pane
    }

    pub fn set_optimistic_echo_enabled(&mut self, enabled: bool) {
        self.echo.enabled = enabled;
        if !enabled {
            self.echo.reset();
        }
    }

    pub fn set_scroll_offset(&mut self, offset: usize) {
        let clamped = offset.min(DEFAULT_SCROLLBACK);
        self.parser.screen_mut().set_scrollback(clamped);
    }

    pub fn tick_echo(&mut self, now_ms: u64) {
        self.echo.tick(now_ms);
    }

    pub fn echo_rtt_ms(&self) -> Option<u64> {
        self.echo.ema_rtt_ms()
    }

    /// Feeds raw VT100 bytes directly into the parser (used offline or after packet decoding).
    pub fn process_bytes(&mut self, bytes: &[u8], now_ms: u64) {
        self.parser.process(bytes);
        if !self.ownership.state().in_replay {
            self.echo.reconcile(self.parser.screen(), now_ms);
        }
    }

    /// Decodes a `/ws/term` binary WebSocket message (v1 header + optional gzip) and
    /// applies it to the `vt100` parser. Returns an optional `applied` ack frame.
    pub fn handle_binary_frame(
        &mut self,
        frame: &[u8],
        now_ms: u64,
    ) -> ClientResult<Option<OutboundTermCommand>> {
        if !self.stream_v1 {
            self.process_bytes(frame, now_ms);
            return Ok(None);
        }
        let header = TermPacketHeader::parse(frame).ok_or_else(|| ReflexClientError::Protocol {
            detail: "v1 binary terminal packet shorter than 9-byte header".into(),
        })?;
        let payload = &frame[TermPacketHeader::SIZE..];
        let owned_bytes: Vec<u8>;
        let decoded: &[u8] = if header.compressed {
            let mut decoder = GzDecoder::new(payload);
            let mut out = Vec::new();
            decoder
                .by_ref()
                .take((MAX_DECOMPRESSED_PACKET + 1) as u64)
                .read_to_end(&mut out)
                .map_err(|e| ReflexClientError::Protocol {
                    detail: format!("gzip terminal packet inflate failed: {e}"),
                })?;
            if out.len() > MAX_DECOMPRESSED_PACKET {
                return Err(ReflexClientError::Protocol {
                    detail: "decompressed terminal packet exceeds safety limit".into(),
                });
            }
            owned_bytes = out;
            &owned_bytes
        } else {
            payload
        };

        self.process_bytes(decoded, now_ms);

        if header.serial > 0 {
            let ack = json!({ "type": "applied", "id": header.serial }).to_string();
            Ok(Some(OutboundTermCommand::Json(ack)))
        } else {
            Ok(None)
        }
    }

    /// Processes a `/ws/term` JSON control message through the proven `TerminalOwnership` machine.
    pub fn handle_text_frame(&mut self, raw: &str, now_ms: u64) -> ClientResult<Vec<OutboundTermCommand>> {
        let msg: Value = serde_json::from_str(raw).map_err(|e| ReflexClientError::Protocol {
            detail: format!("invalid terminal control json: {e}"),
        })?;
        let kind = msg["type"].as_str().unwrap_or("");
        let mut outbound = Vec::new();

        match kind {
            "stream" => {
                if msg["version"].as_u64() == Some(1) {
                    self.stream_v1 = true;
                    self.input_seq = 0;
                    self.input_ack = 0;
                    self.last_input_sent_ms = None;
                    outbound.push(OutboundTermCommand::Json(
                        json!({ "type": "visibility", "view": "visible" }).to_string(),
                    ));
                }
            }
            "state" => {
                let incoming_gen = msg["gen"].as_u64().unwrap_or(self.ownership.state().gen);
                let owner = msg["owner"].as_str().unwrap_or("none");
                let server_owns = owner == "phone";
                let prev_gen = self.ownership.state().gen;

                let _ = self.ownership.step(TerminalOwnershipInput {
                    event: OwnershipEvent::ServerState,
                    incoming_gen,
                    server_owns,
                    dims_changed: false,
                });

                if incoming_gen >= prev_gen {
                    self.mac_open = msg["macOpen"].as_bool().unwrap_or(false);
                    let cols = msg["ptyCols"].as_u64().unwrap_or(u64::from(self.pty_cols)).clamp(20, 400) as u16;
                    let rows = msg["ptyRows"].as_u64().unwrap_or(u64::from(self.pty_rows)).clamp(5, 200) as u16;
                    if cols != self.pty_cols || rows != self.pty_rows {
                        self.pty_cols = cols;
                        self.pty_rows = rows;
                        self.resize_screen(rows, cols);
                        self.echo.reset();
                    }
                }
            }
            "replay-start" => {
                let incoming_gen = msg["gen"].as_u64().unwrap_or(self.ownership.state().gen);
                let prev_gen = self.ownership.state().gen;
                let _ = self.ownership.step(TerminalOwnershipInput {
                    event: OwnershipEvent::ReplayStart,
                    incoming_gen,
                    server_owns: false,
                    dims_changed: false,
                });
                if incoming_gen >= prev_gen {
                    let cols = msg["cols"].as_u64().unwrap_or(u64::from(self.pty_cols)).clamp(20, 400) as u16;
                    let rows = msg["rows"].as_u64().unwrap_or(u64::from(self.pty_rows)).clamp(5, 200) as u16;
                    self.pty_cols = cols;
                    self.pty_rows = rows;
                    self.parser = vt100::Parser::new_with_callbacks(
                        rows,
                        cols,
                        DEFAULT_SCROLLBACK,
                        TitleCallbacks::default(),
                    );
                    self.echo.reset();
                }
            }
            "replay-end" => {
                let incoming_gen = msg["gen"].as_u64().unwrap_or(self.ownership.state().gen);
                let _ = self.ownership.step(TerminalOwnershipInput {
                    event: OwnershipEvent::ReplayEnd,
                    incoming_gen,
                    server_owns: self.ownership.state().owns,
                    dims_changed: false,
                });
            }
            "input-ack" => {
                if let Some(seq) = msg["seq"].as_u64() {
                    if seq <= self.input_seq && seq > self.input_ack {
                        self.input_ack = seq;
                        if let Some((sample_seq, sent_at)) = self.last_input_sent_ms {
                            if seq >= sample_seq {
                                self.echo.record_rtt_sample(now_ms.saturating_sub(sent_at));
                                self.last_input_sent_ms = None;
                            }
                        }
                    }
                }
            }
            "data" => {
                if let Some(data) = msg["data"].as_str() {
                    if !data.is_empty() {
                        self.process_bytes(data.as_bytes(), now_ms);
                    }
                }
            }
            "error" => {
                let err_msg = msg["message"].as_str().unwrap_or("terminal error");
                return Err(ReflexClientError::Daemon {
                    detail: err_msg.to_string(),
                });
            }
            "closed" => {
                self.on_disconnect();
            }
            _ => {}
        }

        Ok(outbound)
    }

    fn resize_screen(&mut self, rows: u16, cols: u16) {
        // vt100 truncates the bottom on shrink. Move displaced lines into
        // scrollback first so a keyboard resize cannot erase the live prompt.
        let screen = self.parser.screen_mut();
        let shift = (screen.cursor_position().0 + 1).saturating_sub(rows);
        if shift > 0 && !screen.alternate_screen() {
            // Keep the stream parser intact even mid-escape or mid-UTF-8.
            let mut layout = vt100::Parser::new(1, 1, 0);
            std::mem::swap(layout.screen_mut(), screen);
            layout.process(format!("\x1b[{shift}S\x1b[{shift}A").as_bytes());
            std::mem::swap(layout.screen_mut(), screen);
        }
        screen.set_size(rows, cols);
    }

    /// Requests a viewport resize. Consults the proven `TerminalOwnership` machine so
    /// observing viewers and replaying sessions NEVER emit `resize`.
    pub fn request_resize(&mut self, cols: u16, rows: u16) -> Option<OutboundTermCommand> {
        let cols = cols.clamp(20, 400);
        let rows = rows.clamp(5, 200);
        let dims_changed = cols != self.pty_cols || rows != self.pty_rows;
        let _ = self.ownership.step(TerminalOwnershipInput {
            event: OwnershipEvent::ViewportResize,
            incoming_gen: self.ownership.state().gen,
            server_owns: self.ownership.state().owns,
            dims_changed,
        });
        if self.ownership.state().sent_resize {
            self.pty_cols = cols;
            self.pty_rows = rows;
            self.resize_screen(rows, cols);
            self.echo.reset();
            let gen = self.ownership.state().gen;
            Some(OutboundTermCommand::Json(
                json!({ "type": "resize", "cols": cols, "rows": rows, "gen": gen }).to_string(),
            ))
        } else {
            None
        }
    }

    /// Explicitly requests ownership takeover ("Fit to phone / Take size").
    pub fn request_takeover(&mut self, cols: u16, rows: u16) -> Option<OutboundTermCommand> {
        let cols = cols.clamp(20, 400);
        let rows = rows.clamp(5, 200);
        let _ = self.ownership.step(TerminalOwnershipInput {
            event: OwnershipEvent::UserTakeover,
            incoming_gen: self.ownership.state().gen,
            server_owns: false,
            dims_changed: cols != self.pty_cols || rows != self.pty_rows,
        });
        if self.ownership.state().sent_takeover {
            let gen = self.ownership.state().gen;
            Some(OutboundTermCommand::Json(
                json!({ "type": "take", "cols": cols, "rows": rows, "gen": gen }).to_string(),
            ))
        } else {
            None
        }
    }

    /// Releases size ownership back to the competing native viewer.
    pub fn request_release(&mut self) -> Option<OutboundTermCommand> {
        let was_owning = self.ownership.state().owns && !self.ownership.state().in_replay;
        let _ = self.ownership.step(TerminalOwnershipInput {
            event: OwnershipEvent::UserRelease,
            incoming_gen: self.ownership.state().gen,
            server_owns: false,
            dims_changed: false,
        });
        if was_owning && !self.ownership.state().owns {
            let gen = self.ownership.state().gen;
            Some(OutboundTermCommand::Json(
                json!({ "type": "release", "gen": gen }).to_string(),
            ))
        } else {
            None
        }
    }

    /// Gate terminal query replies (DA1/DA2/CPR/OSC) through `TerminalOwnership`.
    pub fn filter_query_reply(&mut self, reply: &str) -> Option<OutboundTermCommand> {
        let _ = self.ownership.step(TerminalOwnershipInput {
            event: OwnershipEvent::TerminalQueryReply,
            incoming_gen: self.ownership.state().gen,
            server_owns: self.ownership.state().owns,
            dims_changed: false,
        });
        if self.ownership.state().sent_query_reply {
            let gen = self.ownership.state().gen;
            Some(OutboundTermCommand::Json(
                json!({ "type": "query-reply", "data": reply, "gen": gen }).to_string(),
            ))
        } else {
            None
        }
    }

    /// Prepares an outbound user text input frame and updates `OptimisticEchoEngine`.
    pub fn prepare_input(&mut self, data: &str, now_ms: u64) -> OutboundTermCommand {
        self.set_scroll_offset(0);
        if !self.ownership.state().in_replay {
            self.echo.on_input(data, self.parser.screen(), now_ms);
        }
        self.input_seq += 1;
        let seq = self.input_seq;
        if self.last_input_sent_ms.is_none() {
            self.last_input_sent_ms = Some((seq, now_ms));
        }
        let payload = if self.stream_v1 {
            json!({ "type": "input", "data": data, "seq": seq })
        } else {
            json!({ "type": "input", "data": data })
        };
        OutboundTermCommand::Json(payload.to_string())
    }

    pub fn prepare_key(&mut self, key: &str) -> OutboundTermCommand {
        self.echo.reset();
        self.input_seq += 1;
        let seq = self.input_seq;
        let payload = if self.stream_v1 {
            json!({ "type": "keys", "key": key, "seq": seq })
        } else {
            json!({ "type": "keys", "key": key })
        };
        OutboundTermCommand::Json(payload.to_string())
    }

    pub fn on_disconnect(&mut self) {
        let _ = self.ownership.step(TerminalOwnershipInput {
            event: OwnershipEvent::Disconnect,
            incoming_gen: self.ownership.state().gen,
            server_owns: false,
            dims_changed: false,
        });
        self.last_input_sent_ms = None;
        self.echo.reset();
    }

    pub fn ownership_snapshot(&self) -> TerminalOwnershipSnapshot {
        let s = self.ownership.state();
        TerminalOwnershipSnapshot {
            connected: s.connected,
            owns: s.owns,
            observing_other: s.observing_other,
            in_replay: s.in_replay,
            mac_open: self.mac_open,
            gen: s.gen,
            pty_cols: self.pty_cols,
            pty_rows: self.pty_rows,
            resizes_sent: s.resizes_sent,
        }
    }

    /// Produces a complete, UniFFI-ready screen grid snapshot with cells, ANSI/256/RGB
    /// colors, cursor, scrollback state, URL match ranges, and optimistic echo overlay.
    pub fn snapshot(&self) -> TerminalGridSnapshot {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let (cur_row, cur_col) = screen.cursor_position();

        let mut lines = Vec::with_capacity(usize::from(rows));
        let mut urls = Vec::new();

        for r in 0..rows {
            let mut cells = Vec::with_capacity(usize::from(cols));
            let mut row_plain = String::with_capacity(usize::from(cols));
            let mut byte_to_col: Vec<(usize, u16)> = Vec::with_capacity(usize::from(cols));

            for c in 0..cols {
                byte_to_col.push((row_plain.len(), c));
                if let Some(cell) = screen.cell(r, c) {
                    let contents = cell.contents();
                    if contents.is_empty() {
                        row_plain.push(' ');
                    } else {
                        row_plain.push_str(contents);
                    }
                    cells.push(TerminalCell {
                        text: contents.to_string(),
                        fg: map_color(cell.fgcolor()),
                        bg: map_color(cell.bgcolor()),
                        bold: cell.bold(),
                        italic: cell.italic(),
                        underline: cell.underline(),
                        inverse: cell.inverse(),
                        dim: cell.dim(),
                        wide: cell.is_wide(),
                        wide_continuation: cell.is_wide_continuation(),
                    });
                } else {
                    row_plain.push(' ');
                    cells.push(TerminalCell {
                        text: String::new(),
                        fg: TerminalColor::DEFAULT,
                        bg: TerminalColor::DEFAULT,
                        bold: false,
                        italic: false,
                        underline: false,
                        inverse: false,
                        dim: false,
                        wide: false,
                        wide_continuation: false,
                    });
                }
            }

            // Detect clickable URLs on this row.
            for m in URL_RE.find_iter(&row_plain) {
                let raw_url = m.as_str().trim_end_matches(&['.', ',', ';', ':', '!', '?'][..]);
                if raw_url.is_empty() {
                    continue;
                }
                let start_col = byte_offset_to_col(&byte_to_col, m.start());
                let end_byte = m.start() + raw_url.len();
                let end_col = byte_offset_to_col(&byte_to_col, end_byte.saturating_sub(1)) + 1;
                urls.push(TerminalUrlMatch {
                    row: r,
                    start_col,
                    end_col: end_col.min(cols),
                    url: raw_url.to_string(),
                });
            }

            lines.push(TerminalRow {
                row: r,
                wrapped: screen.row_wrapped(r),
                cells,
            });
        }

        TerminalGridSnapshot {
            pane: self.pane.clone(),
            cols,
            rows,
            // A mouse-reporting TUI handles wheel events itself.
            scrollback_len: if screen.alternate_screen()
                || screen.mouse_protocol_mode() != vt100::MouseProtocolMode::None
            {
                0
            } else {
                DEFAULT_SCROLLBACK as u32
            },
            scroll_offset: screen.scrollback() as u32,
            alternate_screen: screen.alternate_screen(),
            title: self.parser.callbacks().title.clone(),
            cursor: TerminalCursor {
                row: cur_row,
                col: cur_col,
                visible: !screen.hide_cursor(),
            },
            lines,
            urls,
            echo_overlay: self.echo.overlay(),
            ownership: self.ownership_snapshot(),
        }
    }
}

fn byte_offset_to_col(map: &[(usize, u16)], byte_idx: usize) -> u16 {
    match map.binary_search_by_key(&byte_idx, |(b, _)| *b) {
        Ok(i) => map[i].1,
        Err(i) => map[i.saturating_sub(1)].1,
    }
}

fn map_color(c: vt100::Color) -> TerminalColor {
    match c {
        vt100::Color::Default => TerminalColor::DEFAULT,
        vt100::Color::Idx(i) => TerminalColor::indexed(i),
        vt100::Color::Rgb(r, g, b) => TerminalColor::rgb(r, g, b),
    }
}

/// Converts a `ConnectionLifecycle` machine state into a UniFFI `ConnectionSnapshot`.
pub fn connection_snapshot(
    lifecycle: &ConnectionLifecycle,
    last_error: Option<String>,
) -> ConnectionSnapshot {
    let s = lifecycle.state();
    let phase = if s.closed_permanently {
        ConnectionPhase::Closed
    } else if s.live_sockets == 1 {
        ConnectionPhase::Connected
    } else if s.connecting {
        ConnectionPhase::Connecting
    } else if s.attempts > 0 {
        ConnectionPhase::BackoffWait
    } else {
        ConnectionPhase::Disconnected
    };
    ConnectionSnapshot {
        phase,
        epoch: s.epoch,
        live_sockets: s.live_sockets as u32,
        backoff_ms: s.backoff_ms,
        attempts: s.attempts,
        bound_auth: s.bound_auth,
        last_error,
    }
}

/// Validates origin & token credentials before feeding them to `ConnectionLifecycle`.
pub fn validate_auth_binding(base_url: &str, token: &str, origin: Option<&str>) -> (bool, bool) {
    let trimmed = token.trim();
    let has_token = if let Some(val) = trimmed.strip_prefix("reflex_session=") {
        !val.split(';').next().unwrap_or("").trim().is_empty()
    } else {
        !trimmed.is_empty()
    };
    let origin_valid = match origin {
        None => base_url.starts_with("http://") || base_url.starts_with("https://"),
        Some(orig) => {
            !orig.is_empty()
                && (orig.starts_with("http://") || orig.starts_with("https://"))
                && base_url
                    .trim_end_matches('/')
                    .eq_ignore_ascii_case(orig.trim_end_matches('/'))
        }
    };
    (has_token, origin_valid)
}

#[cfg(feature = "native-net")]
pub mod live {
    use super::*;
    use crate::machines::{ConnEvent, ConnectionLifecycleInput};
    use futures_util::{SinkExt, StreamExt};
    use reflex_wire::ClientConfig;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use tokio::sync::mpsc;
    use tokio_tungstenite::tungstenite::{
        client::IntoClientRequest,
        http::{header, HeaderValue},
        Message,
    };

    pub type GridCallback = Arc<dyn Fn(TerminalGridSnapshot) + Send + Sync>;
    pub type ConnCallback = Arc<dyn Fn(ConnectionSnapshot) + Send + Sync>;
    pub type ErrCallback = Arc<dyn Fn(String) + Send + Sync>;

    pub(crate) fn now_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }

    pub fn build_term_ws_url(
        config: &ClientConfig,
        pane: &str,
        cols: u16,
        rows: u16,
    ) -> ClientResult<String> {
        let mut parsed = url::Url::parse(&config.base_url).map_err(|e| {
            ReflexClientError::InvalidConfig {
                detail: format!("invalid base_url: {e}"),
            }
        })?;
        let ws_scheme = match parsed.scheme() {
            "https" => "wss",
            "http" => "ws",
            "ws" => "ws",
            "wss" => "wss",
            other => {
                return Err(ReflexClientError::InvalidConfig {
                    detail: format!("unsupported url scheme: {other}"),
                })
            }
        };
        parsed
            .set_scheme(ws_scheme)
            .map_err(|_| ReflexClientError::InvalidConfig {
                detail: "failed to switch URL scheme to ws/wss".into(),
            })?;
        parsed.set_path("/ws/term");
        parsed
            .query_pairs_mut()
            .clear()
            .append_pair("pane", pane)
            .append_pair("cols", &cols.to_string())
            .append_pair("rows", &rows.to_string())
            .append_pair("stream", "v1")
            .append_pair("codec", "gzip");
        Ok(parsed.to_string())
    }

    /// Drives a `/ws/term` WebSocket connection with epoch-fenced reconnects and
    /// strictly at most one live socket governed by `ConnectionLifecycle`.
    pub async fn run_term_loop(
        config: ClientConfig,
        engine: Arc<Mutex<TerminalSessionEngine>>,
        lifecycle: Arc<Mutex<ConnectionLifecycle>>,
        mut outbound_rx: mpsc::UnboundedReceiver<OutboundTermCommand>,
        on_grid: GridCallback,
        on_conn: ConnCallback,
        on_err: ErrCallback,
    ) {
        let (has_token, origin_valid) = validate_auth_binding(
            &config.base_url,
            &config.token,
            config.origin.as_deref(),
        );
        let initial_epoch = {
            let mut lc = lifecycle.lock().unwrap();
            let _ = lc.step(ConnectionLifecycleInput {
                event: ConnEvent::ConnectStart,
                event_epoch: 0,
                has_token,
                origin_valid,
            });
            let snap = connection_snapshot(&lc, None);
            let accepted = lc.state().accepted_event;
            let ep = lc.state().epoch;
            drop(lc);
            on_conn(snap);
            if !accepted {
                on_err("connection refused: missing token or origin mismatch".into());
                return;
            }
            ep
        };

        let mut active_epoch = initial_epoch;
        loop {
            let (pane, cols, rows) = {
                let eng = engine.lock().unwrap();
                (eng.pane().to_string(), eng.pty_cols, eng.pty_rows)
            };
            let ws_url = match build_term_ws_url(&config, &pane, cols, rows) {
                Ok(u) => u,
                Err(e) => {
                    on_err(e.to_string());
                    return;
                }
            };
            let mut req = match ws_url.into_client_request() {
                Ok(r) => r,
                Err(e) => {
                    on_err(format!("invalid ws request: {e}"));
                    return;
                }
            };
            let trimmed_tok = config.token.trim();
            if trimmed_tok.starts_with("reflex_session=") {
                if let Ok(val) = HeaderValue::from_str(trimmed_tok) {
                    req.headers_mut().insert(header::COOKIE, val);
                }
            } else if let Ok(val) = HeaderValue::from_str(&format!("Bearer {trimmed_tok}")) {
                req.headers_mut().insert(header::AUTHORIZATION, val);
            }
            if let Some(orig) = &config.origin {
                if let Ok(val) = HeaderValue::from_str(orig) {
                    req.headers_mut().insert(header::ORIGIN, val);
                }
            }

            let connect_res = tokio_tungstenite::connect_async(req).await;
            let err_note = match connect_res {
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
                            cmd = outbound_rx.recv() => {
                                let Some(OutboundTermCommand::Json(txt)) = cmd else {
                                    // Sender dropped -> shut down permanently.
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
                                };
                                if let Err(e) = write.send(Message::Text(txt.into())).await {
                                    disconnect_reason = Some(format!("ws send failed: {e}"));
                                    break;
                                }
                            }
                            incoming = read.next() => {
                                match incoming {
                                    Some(Ok(Message::Binary(bytes))) => {
                                        let (ack, snap) = {
                                            let mut eng = engine.lock().unwrap();
                                            match eng.handle_binary_frame(&bytes, now_ms()) {
                                                Ok(ack) => (ack, Some(eng.snapshot())),
                                                Err(e) => {
                                                    disconnect_reason = Some(e.to_string());
                                                    (None, None)
                                                }
                                            }
                                        };
                                        if disconnect_reason.is_some() {
                                            break;
                                        }
                                        if let Some(OutboundTermCommand::Json(txt)) = ack {
                                            if write.send(Message::Text(txt.into())).await.is_err() {
                                                break;
                                            }
                                        }
                                        if let Some(grid) = snap {
                                            on_grid(grid);
                                        }
                                    }
                                    Some(Ok(Message::Text(txt))) => {
                                        let (replies, snap, err) = {
                                            let mut eng = engine.lock().unwrap();
                                            match eng.handle_text_frame(txt.as_str(), now_ms()) {
                                                Ok(r) => (r, Some(eng.snapshot()), None),
                                                Err(e) => (vec![], None, Some(e.to_string())),
                                            }
                                        };
                                        if let Some(e) = err {
                                            on_err(e);
                                        }
                                        for OutboundTermCommand::Json(reply) in replies {
                                            if write.send(Message::Text(reply.into())).await.is_err() {
                                                break;
                                            }
                                        }
                                        if let Some(grid) = snap {
                                            on_grid(grid);
                                        }
                                    }
                                    Some(Ok(Message::Ping(p))) => {
                                        let _ = write.send(Message::Pong(p)).await;
                                    }
                                    Some(Ok(Message::Close(_))) | None => {
                                        break;
                                    }
                                    Some(Err(e)) => {
                                        disconnect_reason = Some(format!("ws read error: {e}"));
                                        break;
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }

                    engine.lock().unwrap().on_disconnect();
                    disconnect_reason
                }
                Err(e) => Some(format!("ws connect failed: {e}")),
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

            tokio::time::sleep(Duration::from_millis(backoff_ms.max(100))).await;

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
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    #[test]
    fn scrollback_tracks_available_rows_and_returns_to_live_on_input() {
        let mut eng = TerminalSessionEngine::new("pane", 80, 24, false);
        eng.process_bytes(&b"row\r\n".repeat(26), 1);
        eng.set_scroll_offset(999);
        assert_eq!(eng.snapshot().scroll_offset, 3);
        eng.prepare_input("\x1b[1;2D", 2);
        assert_eq!(eng.snapshot().scroll_offset, 0);
        eng.process_bytes(b"\x1b[?1000h", 3);
        assert_eq!(eng.snapshot().scrollback_len, 0);
        eng.process_bytes(b"\x1b[?1000l", 4);
        assert!(eng.snapshot().scrollback_len > 0);
    }

    #[test]
    fn grid_snapshot_extracts_ansi_colors_cursor_and_urls() {
        let mut eng = TerminalSessionEngine::new("pane-1", 80, 24, false);
        eng.process_bytes(
            b"\x1b[38;2;255;128;64mhello\x1b[0m https://reflex.dev/docs/v1, ok\r\n",
            100,
        );
        let snap = eng.snapshot();
        assert_eq!(snap.cols, 80);
        assert_eq!(snap.rows, 24);
        assert_eq!(snap.lines[0].cells[0].text, "h");
        assert_eq!(snap.lines[0].cells[0].fg, TerminalColor::rgb(255, 128, 64));
        assert_eq!(snap.urls.len(), 1);
        assert_eq!(snap.urls[0].url, "https://reflex.dev/docs/v1");
        assert_eq!(snap.urls[0].row, 0);
        assert_eq!(snap.urls[0].start_col, 6);
    }

    #[test]
    fn resize_preserves_prompt_history_and_partial_input() {
        let mut eng = TerminalSessionEngine::new("pane", 60, 42, true);
        eng.handle_text_frame(
            r#"{"type":"state","owner":"phone","ptyCols":60,"ptyRows":42,"gen":1}"#,
            1,
        )
        .unwrap();
        for n in 1..=90 {
            eng.process_bytes(format!("Line {n}\r\n").as_bytes(), 2);
        }
        eng.process_bytes(b"> \xe2", 3);
        assert!(eng.request_resize(55, 38).is_some());
        eng.process_bytes(b"\x9c\x93", 4);
        assert!(eng.request_resize(55, 22).is_some());
        assert!(eng.parser.screen().contents().ends_with("Line 90\n> ✓"));
        assert_eq!(eng.parser.screen().cursor_position(), (21, 3));
        eng.set_scroll_offset(5);
        assert!(eng.parser.screen().contents().starts_with("Line 65\n"));
    }

    #[test]
    fn ownership_and_replay_fencing_blocks_bouncing_resizes_and_inflates_gzip() {
        let mut eng = TerminalSessionEngine::new("pane-2", 80, 24, true);
        eng.handle_text_frame(r#"{"type":"stream","version":1,"codec":"gzip"}"#, 10)
            .unwrap();
        eng.handle_text_frame(r#"{"type":"replay-start","gen":1,"cols":100,"rows":30}"#, 20)
            .unwrap();
        eng.handle_text_frame(
            r#"{"type":"state","owner":"phone","mode":"owning","ptyCols":100,"ptyRows":30,"gen":1,"macOpen":false}"#,
            25,
        )
        .unwrap();

        // While replay is in progress, resize and query replies MUST be blocked!
        assert!(eng.request_resize(60, 20).is_none());
        assert!(eng.filter_query_reply("\x1b[?1;2c").is_none());

        // Compressed v1 binary frame decodes and emits applied ack.
        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        gz.write_all(b"$ ready").unwrap();
        let body = gz.finish().unwrap();
        let hdr = TermPacketHeader {
            compressed: true,
            kind: 0,
            serial: 7,
            base: 0,
        };
        let mut packet = hdr.encode().to_vec();
        packet.extend_from_slice(&body);
        let ack = eng.handle_binary_frame(&packet, 30).unwrap();
        assert_eq!(
            ack,
            Some(OutboundTermCommand::Json(r#"{"id":7,"type":"applied"}"#.into()))
        );

        // Once replay-end arrives for gen=1, owner resize is permitted!
        eng.handle_text_frame(r#"{"type":"replay-end","gen":1}"#, 40)
            .unwrap();
        assert!(eng.request_resize(60, 20).is_some());

        // Stale gen=0 state saying other owns must be ignored.
        eng.handle_text_frame(
            r#"{"type":"state","owner":"other","mode":"observing","ptyCols":120,"ptyRows":40,"gen":0,"macOpen":true}"#,
            50,
        )
        .unwrap();
        assert!(eng.ownership_snapshot().owns);

        // Fresh gen=2 state saying other owns blocks resize and permits explicit takeover.
        eng.handle_text_frame(
            r#"{"type":"state","owner":"other","mode":"observing","ptyCols":120,"ptyRows":40,"gen":2,"macOpen":true}"#,
            60,
        )
        .unwrap();
        assert!(eng.request_resize(50, 20).is_none());
        assert!(eng.request_takeover(50, 20).is_some());
    }

    #[test]
    fn full_live_ws_term_sequence_with_optimistic_echo_input_ack_and_reconcile() {
        let mut eng = TerminalSessionEngine::new("pane-live", 80, 24, true);

        // 1. stream v1 handshake
        let out = eng
            .handle_text_frame(r#"{"type":"stream","version":1,"codec":"gzip"}"#, 100)
            .unwrap();
        assert_eq!(out.len(), 1);
        let OutboundTermCommand::Json(ref vis_json) = out[0];
        let vis: Value = serde_json::from_str(vis_json).unwrap();
        assert_eq!(vis["type"], "visibility");
        assert_eq!(vis["view"], "visible");

        // 2. state -> replay-start -> binary prompt bytes -> replay-end
        eng.handle_text_frame(
            r#"{"type":"state","owner":"phone","mode":"owning","ptyCols":80,"ptyRows":24,"gen":1,"macOpen":false}"#,
            110,
        )
        .unwrap();
        eng.handle_text_frame(
            r#"{"type":"replay-start","gen":1,"cols":80,"rows":24}"#,
            115,
        )
        .unwrap();

        let make_pkt = |serial: u32, payload: &[u8], compressed: bool| -> Vec<u8> {
            let body = if compressed {
                let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
                gz.write_all(payload).unwrap();
                gz.finish().unwrap()
            } else {
                payload.to_vec()
            };
            let hdr = TermPacketHeader {
                compressed,
                kind: 0,
                serial,
                base: 0,
            };
            let mut pkt = hdr.encode().to_vec();
            pkt.extend_from_slice(&body);
            pkt
        };

        let prompt_pkt = make_pkt(1, b"user@host:~$ ", true);
        let ack1 = eng.handle_binary_frame(&prompt_pkt, 120).unwrap();
        assert_eq!(
            ack1,
            Some(OutboundTermCommand::Json(r#"{"id":1,"type":"applied"}"#.into()))
        );
        assert!(eng.ownership_snapshot().in_replay);

        eng.handle_text_frame(r#"{"type":"replay-end","gen":1}"#, 130)
            .unwrap();
        assert!(!eng.ownership_snapshot().in_replay);

        // 3. prepare_input("ls") -> emits v1 seq=1 input JSON & shows echoOverlay.text == "ls"
        let OutboundTermCommand::Json(input_json) = eng.prepare_input("ls", 200);
        let parsed_input: Value = serde_json::from_str(&input_json).unwrap();
        assert_eq!(parsed_input["type"], "input");
        assert_eq!(parsed_input["seq"], 1);
        assert_eq!(parsed_input["data"], "ls");

        let snap_pending = eng.snapshot();
        let overlay = snap_pending
            .echo_overlay
            .expect("optimistic echo overlay must be active");
        assert_eq!(overlay.text, "ls");
        assert_eq!(overlay.row, 0);
        assert_eq!(overlay.col, 13);

        // 4. input-ack samples RTT EMA (80ms)
        eng.handle_text_frame(r#"{"type":"input-ack","seq":1}"#, 280)
            .unwrap();
        assert_eq!(eng.echo_rtt_ms(), Some(80));

        // 5. echoed binary bytes reconcile -> applied ack + echoOverlay == None
        let echo_pkt = make_pkt(2, b"ls", false);
        let ack2 = eng.handle_binary_frame(&echo_pkt, 285).unwrap();
        assert_eq!(
            ack2,
            Some(OutboundTermCommand::Json(r#"{"id":2,"type":"applied"}"#.into()))
        );
        let snap_done = eng.snapshot();
        assert!(
            snap_done.echo_overlay.is_none(),
            "echoOverlay must clear once server echoes bytes"
        );
        assert_eq!(snap_done.cursor.col, 15);
        assert_eq!(snap_done.lines[0].cells[13].text, "l");
        assert_eq!(snap_done.lines[0].cells[14].text, "s");
    }
}
