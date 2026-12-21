//! Passive screen projection and the one-use side-channel rendezvous.
//! A missing ACK supersedes the patch chain with a full primary frame.
use super::stream::json_send;
use super::*;
use axum::extract::ws::{Message, WebSocket};
use gdp_wired_macros::gdp_fun;
use std::{
    sync::{LazyLock, Mutex},
    time::Instant,
};
use tokio::sync::oneshot;

gdp_fun! {
 pub fn Delivery {
  inputs { bound:Bool, patch:Bool, pending:Bool, priority:Bool }
  returns { side: bool = bound && patch && !pending && !priority }
  law ordered("no dependent patch may pass a pending frame"){pending => !out.side}
  law independent("only patches cross the side socket"){out.side => (bound && patch)}
  law responsive("active input keeps the primary path"){priority => !out.side}
 }
}
// Let a primary interaction supersede a stalled side patch. The timer is
// only a last resort for a client that sends no other traffic.
gdp_wired_macros::gdp_rule! {
    pub rule Repair {
        inputs { start: Bool, serial: Nat, now: Nat }
        state { pending: Nat = 0, since: Nat = 0 }
        flags { arm = start && serial > 0 && pending == 0; }
        step {
            pending = if !start { 0 } else if arm { serial } else { pending };
            since = if !start { 0 } else if arm { now } else { since };
        }
        law inactive("idle clock has no start"){ (pending == 0) => (since == 0) }
        step_law first("first paint records its time and sequence"){
            when { flag::arm } then { after.pending == serial && after.since == now }
        }
        step_law repeat("new paints never extend an outstanding repair deadline"){
            when { start && pending > 0 } then { after.pending == before.pending && after.since == before.since }
        }
        step_law release("completion clears the clock"){ when { !start } then { after.pending == 0 && after.since == 0 } }
    }
}
#[test]
fn redraw_deadlines() {
    let v = gdp_wired::prove_steps(&Repair::machine(), &Repair::laws(), &Repair::step_laws());
    assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
}
const REPAIR_TIMEOUT: Duration = Duration::from_millis(2200);
type Offers = HashMap<String, oneshot::Sender<WebSocket>>;
static OFFERS: LazyLock<Mutex<Offers>> = LazyLock::new(Default::default);
pub(crate) async fn bind(ws: WebSocket) -> Result<()> {
    bind_with_ack(ws, false).await
}
pub(crate) async fn bind_with_ack(mut ws: WebSocket, notify: bool) -> Result<()> {
    let Some(Ok(Message::Text(s))) = timeout(Duration::from_secs(15), ws.recv()).await? else {
        bail!("paint ticket required")
    };
    let ticket = s.strip_prefix("h3:").unwrap_or(&s);
    let tx = OFFERS
        .lock()
        .unwrap()
        .remove(ticket)
        .ok_or_else(|| anyhow!("invalid paint ticket"))?;
    if notify && !s.starts_with("h3:") {
        ws.send(Message::Text(r#"{"type":"bound"}"#.into())).await?;
    }
    tx.send(ws).map_err(|_| anyhow!("paint session closed"))
}

fn glyph_patch(now: &vt100::Screen, before: &vt100::Screen) -> Option<(Vec<u8>, char)> {
    let (rows, cols) = now.size();
    let mut changed = None;
    for row in 0..rows {
        for col in 0..cols {
            let cell = now.cell(row, col)?;
            if Some(cell) != before.cell(row, col) {
                if changed.is_some() {
                    return None;
                }
                let c = cell.contents().chars().next()?;
                if !"✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏".contains(c) || cell.contents().chars().count() != 1
                {
                    return None;
                }
                changed = Some((row, col, cell, c))
            }
        }
    }
    let (r, c, cell, glyph) = changed?;
    let color = match cell.fgcolor() {
        vt100::Color::Default => String::new(),
        vt100::Color::Rgb(r, g, b) => format!("\x1b[38;2;{r};{g};{b}m"),
        vt100::Color::Idx(n) => format!("\x1b[38;5;{n}m"),
    };
    if cell.bgcolor() != vt100::Color::Default
        || cell.bold()
        || cell.italic()
        || cell.inverse()
        || cell.underline()
        || now.cursor_position() != before.cursor_position()
    {
        return None;
    }
    let (y, x) = now.cursor_position();
    Some((
        format!(
            "\x1b[{};{}H{color}{glyph}\x1b[m\x1b[{};{}H",
            r + 1,
            c + 1,
            y + 1,
            x + 1
        )
        .into_bytes(),
        glyph,
    ))
}

// A side patch may or may not have landed. Rewrite all rows differing
// from either possible client state without erasing unrelated rows.
fn recovery(current: &vt100::Screen, prior: &vt100::Screen, sent: &vt100::Screen) -> Vec<u8> {
    let (_, width) = current.size();
    let mut bytes = b"\x1b[?2026h".to_vec();
    for (i, row) in current.rows_formatted(0, width).enumerate() {
        let r = i as u16;
        if (0..width).any(|x| {
            current.cell(r, x) != prior.cell(r, x) || current.cell(r, x) != sent.cell(r, x)
        }) {
            bytes.extend(format!("\x1b[{};1H\x1b[m\x1b[2K", i + 1).as_bytes());
            bytes.extend(row)
        }
    }
    bytes.extend(current.cursor_state_formatted());
    bytes.extend(current.attributes_formatted());
    bytes.extend(b"\x1b[?2026l");
    bytes
}

pub(crate) struct Screen {
    prior: Option<vt100::Screen>,
    pub(crate) motion: bool,
    glyphs: Vec<char>,
    last_motion: Option<String>,
    parser: vt100::Parser,
    previous: Option<vt100::Screen>,
    base: u32,
    invitation: Option<oneshot::Receiver<WebSocket>>,
    socket: Option<WebSocket>,
    repair: Repair,
    epoch: tokio::time::Instant,
    offered: bool,
    priority_until: Instant,
}
impl Screen {
    pub(crate) fn new(dims: (u16, u16)) -> Self {
        Self {
            prior: None,
            motion: false,
            glyphs: vec![],
            last_motion: None,
            parser: vt100::Parser::new(dims.1, dims.0, 0),
            previous: None,
            base: 0,
            invitation: None,
            socket: None,
            repair: Repair::new(RepairParams {}).expect("no parameters"),
            epoch: tokio::time::Instant::now(),
            offered: false,
            priority_until: Instant::now(),
        }
    }
    pub(crate) async fn offer(&mut self, ws: &mut WebSocket) -> Result<()> {
        if self.offered {
            return Ok(());
        }
        let token = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        {
            let mut map = OFFERS.lock().unwrap();
            if map.len() >= 256 {
                return Ok(());
            }
            map.insert(token.clone(), tx);
        }
        self.invitation = Some(rx);
        self.offered = true;
        let ticket = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(15)).await;
            OFFERS.lock().unwrap().remove(&ticket);
        });
        let mut offer = json!({"type":"paint","ticket":token});
        if let Ok(endpoint) = env::var("REFLEX_QUIC_URL") {
            if endpoint.starts_with("https://") {
                offer["quic"] = json!(endpoint)
            }
        }
        json_send(ws, offer).await
    }
    pub(crate) fn bind_pending(&mut self) -> bool {
        if let Some(rx) = &mut self.invitation {
            if let Ok(socket) = rx.try_recv() {
                self.socket = Some(socket);
                self.invitation = None
            }
        }
        self.socket.is_some()
    }
    pub(crate) fn interact(&mut self) {
        self.priority_until = Instant::now() + Duration::from_millis(300)
    }
    fn set_pending(&mut self, id: u32) {
        self.repair
            .step(RepairInput {
                start: id != 0,
                serial: id.into(),
                now: self.epoch.elapsed().as_micros() as u64,
            })
            .expect("bounded repair clock");
    }
    pub(crate) fn deadline(&self) -> Option<tokio::time::Instant> {
        self.needs_repair()
            .then(|| self.epoch + Duration::from_micros(self.repair.state().since) + REPAIR_TIMEOUT)
    }
    pub(crate) fn ack(&mut self, id: u32) {
        if id != 0 && self.repair.state().pending == u64::from(id) {
            self.set_pending(0);
            self.prior = None;
        }
    }
    pub(crate) fn ingest(&mut self, bytes: &[u8]) {
        self.parser.process(bytes)
    }
    pub(crate) fn hint(&mut self) -> Option<Value> {
        if self.needs_repair() {
            return None;
        }
        self.last_motion
            .take()
            .map(|glyphs| json!({"type":"motion","base":self.base,"glyphs":glyphs,"ms":100}))
    }
    pub(crate) fn needs_repair(&self) -> bool {
        self.repair.state().pending != 0
    }
    pub(crate) async fn push(
        &mut self,
        ws: &mut WebSocket,
        id: u32,
        bytes: &[u8],
        repair: bool,
    ) -> Result<()> {
        self.parser.process(bytes);
        self.bind_pending();
        let screen = self.parser.screen();
        if repair {
            if let (Some(prior), Some(sent)) = (&self.prior, &self.previous) {
                if screen.alternate_screen() == prior.alternate_screen()
                    && screen.alternate_screen() == sent.alternate_screen()
                {
                    let mut packet = vec![3];
                    packet.extend(id.to_le_bytes());
                    packet.extend([0; 4]);
                    packet.extend(recovery(screen, prior, sent));
                    self.previous = Some(screen.clone());
                    self.prior = None;
                    self.set_pending(0);
                    self.base = id;
                    ws.send(Message::Binary(packet.into())).await?;
                    return Ok(());
                }
            }
        }
        let mut diff = self
            .previous
            .as_ref()
            .filter(|before| !repair && screen.alternate_screen() == before.alternate_screen())
            .map(|before| screen.state_diff(before));
        self.last_motion = None;
        if let Some((frame, glyph)) = self
            .previous
            .as_ref()
            .filter(|_| diff.is_some())
            .and_then(|prev| glyph_patch(screen, prev))
        {
            diff = Some(frame);
            self.glyphs.push(glyph);
            if self.glyphs.len() > 6 {
                self.glyphs.remove(0);
            }
            if self.motion && self.glyphs.len() == 6 && self.glyphs[..3] == self.glyphs[3..] {
                self.last_motion = Some(self.glyphs[3..].iter().collect());
            }
        } else {
            self.glyphs.clear()
        }
        let mut packet = vec![if diff.is_some() { 2 } else { 1 }];
        packet.extend(id.to_le_bytes());
        packet.extend(if diff.is_some() { self.base } else { 0 }.to_le_bytes());
        if let Some(bytes) = diff {
            packet.extend(b"\x1b[?2026h");
            packet.extend(bytes);
            packet.extend(b"\x1b[?2026l");
        } else {
            if screen.alternate_screen() {
                packet.extend(b"\x1b[?1049h");
            }
            packet.extend(screen.state_formatted());
        }
        let before = self.previous.replace(screen.clone());
        self.base = id;
        let rights = Delivery::run(&DeliveryInput {
            bound: self.socket.is_some(),
            patch: packet[0] == 2,
            pending: self.needs_repair(),
            priority: Instant::now() < self.priority_until,
        });
        if rights.side {
            let side = self.socket.as_mut().unwrap();
            if matches!(
                timeout(
                    Duration::from_millis(250),
                    side.send(Message::Binary(packet.clone().into()))
                )
                .await,
                Ok(Ok(()))
            ) {
                self.prior = before;
                self.set_pending(id);
                return Ok(());
            }
            self.socket = None;
        }
        self.set_pending(0);
        timeout(
            Duration::from_secs(10),
            ws.send(Message::Binary(packet.into())),
        )
        .await??;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delivery_proof() {
        let v = gdp_wired::prove_decision(&Delivery::machine(), &Delivery::laws());
        assert!(v.proven && v.checked)
    }
    #[test]
    fn screen_roundtrip() {
        let mut a = vt100::Parser::new(24, 80, 0);
        let mut b = vt100::Parser::new(24, 80, 0);
        a.process(b"hello");
        let prior = a.screen().clone();
        b.process(&prior.state_formatted());
        a.process(b"\r\nworld");
        b.process(&a.screen().state_diff(&prior));
        assert_eq!(a.screen().contents(), b.screen().contents())
    }
}
