//! Active owners have private channels. Read-only observers share a bounded replay. All reads are owned by a single
//! task so a competing browser input cannot cancel a partially consumed frame.
use super::*;
use axum::extract::ws::{Message, WebSocket};
use gdp_wired_macros::gdp_fun;
use std::{
    collections::VecDeque,
    sync::{Arc, LazyLock, Mutex},
    time::Instant,
};
use tokio::{net::unix::OwnedWriteHalf, sync::mpsc};

#[path = "grid.rs"]
mod grid;
#[path = "observers.rs"]
mod observers;
#[path = "ownership.rs"]
mod ownership;
use ownership::{Event as ViewEvent, Viewers, ViewersParams};

gdp_fun! {
 pub fn Authority {
  inputs { observer: Bool, owner: Bool, replay: Bool, changed: Bool }
  returns {
   input: bool = !observer,
   resize: bool = !observer && owner && changed,
   reply: bool = !observer && owner && !replay
  }
  law readonly("an observer never drives the terminal") { observer => (!out.input && !out.resize && !out.reply) }
  law no_replay("historical queries must not reach the PTY") { replay => !out.reply }
  law passive("a passive resize cannot steal control") { !owner => !out.resize }
 }
}
// Raw streams must preserve all bytes, including the glyphs which are
// temporarily buffered while a previous write awaits acknowledgement.
gdp_fun! {
 pub fn BatchPolicy {
  inputs { same:Bool, pending:Bool, replay:Bool, full:Bool }
  returns { hold:bool = same && pending && !replay && !full }
  law interactive("different writes are flushed immediately"){ !same => !out.hold }
  law bounded("a full batch is never held"){ full => !out.hold }
  law history("replay never waits on a spinner"){ replay => !out.hold }
 }
}
#[derive(Default)]
pub(crate) struct RawBatch {
    signature: Option<String>,
    bytes: Vec<u8>,
}
impl RawBatch {
    fn envelope(bytes: &[u8]) -> Option<String> {
        static ENVELOPE: LazyLock<regex::Regex> = LazyLock::new(|| {
            regex::Regex::new(r"^(?:\x1b\[[0-9;:?]*[HmhlK]|[ -~])*[✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?:\x1b\[[0-9;:?]*[HmhlK]|[ -~])*$").unwrap()
        });
        if !(8..=512).contains(&bytes.len()) || !bytes.contains(&27) {
            return None;
        }
        let s = std::str::from_utf8(bytes).ok()?;
        ENVELOPE
            .is_match(s)
            .then(|| s.replace(|c: char| !c.is_ascii(), "\0"))
    }
    pub(crate) fn push(&mut self, bytes: Vec<u8>, pending: bool, replay: bool) -> Option<Vec<u8>> {
        let next = Self::envelope(&bytes);
        let same = next.is_some() && self.signature == next;
        self.signature = next;
        let policy = BatchPolicy::run(&BatchPolicyInput {
            same,
            pending,
            replay,
            full: self.bytes.len() + bytes.len() >= 32768,
        });
        if self.bytes.is_empty() && !policy.hold {
            return Some(bytes);
        }
        self.bytes.extend(bytes);
        if policy.hold {
            None
        } else {
            self.take()
        }
    }
    pub(crate) fn take(&mut self) -> Option<Vec<u8>> {
        (!self.bytes.is_empty()).then(|| std::mem::take(&mut self.bytes))
    }
}

pub(crate) struct Frame {
    channel: u32,
    pub(crate) kind: u8,
    pub(crate) bytes: Vec<u8>,
}
async fn read_frame<R: tokio::io::AsyncRead + Unpin>(rd: &mut R) -> Result<Frame> {
    let channel = rd.read_u32_le().await?;
    let kind = rd.read_u8().await?;
    let len = rd.read_u32_le().await?;
    ensure!(u64::from(len) <= MAX, "invalid core frame size");
    let mut bytes = vec![0; len as usize];
    rd.read_exact(&mut bytes).await?;
    Ok(Frame {
        channel,
        kind,
        bytes,
    })
}
async fn send(w: &mut OwnedWriteHalf, id: u32, kind: u8, bytes: &[u8]) -> Result<()> {
    ensure!(bytes.len() as u64 <= MAX, "terminal payload too large");
    let mut packet = Vec::with_capacity(bytes.len() + 9);
    packet.extend(id.to_le_bytes());
    packet.push(kind);
    packet.extend((bytes.len() as u32).to_le_bytes());
    packet.extend(bytes);
    timeout(Duration::from_secs(10), w.write_all(&packet)).await??;
    Ok(())
}
pub(crate) struct Channel {
    writer: Option<OwnedWriteHalf>,
    id: u32,
    pub(crate) rx: mpsc::Receiver<Frame>,
    reader: Option<tokio::task::JoinHandle<()>>,
    on_close: Option<Arc<tokio::sync::Notify>>,
}
impl Drop for Channel {
    fn drop(&mut self) {
        if let Some(wake) = &self.on_close {
            self.rx.close();
            wake.notify_one();
        }
        if let Some(reader) = &self.reader {
            reader.abort()
        }
    }
}
impl Channel {
    async fn attach(core: &str, pane: &str, cols: u16, rows: u16, active: bool) -> Result<Self> {
        Self::open(
            core,
            "terminal.attach",
            json!({"terminal":pane,"observe":!active,"cols":cols,"rows":rows,"history":2000}),
        )
        .await
    }
    pub(crate) async fn open(core: &str, method: &str, params: Value) -> Result<Self> {
        let call = json!({"jsonrpc":"2.0","id":1,"method":method,"params":params});
        let (read, mut writer) = UnixStream::connect(core).await?.into_split();
        let mut rd = BufReader::new(read);
        writer.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"hello\",\"params\":{\"framed\":true}}\n").await?;
        let mut line = Vec::new();
        BufReader::new((&mut rd).take(65536))
            .read_until(b'\n', &mut line)
            .await?;
        ensure!(
            answer(serde_json::from_slice(&line)?)?["framed"] == true,
            "framing unavailable"
        );
        send(&mut writer, 0, 0, &serde_json::to_vec(&call)?).await?;
        let (tx, rx) = mpsc::channel(32);
        let mut id = 0;
        for _ in 0..32 {
            let f = read_frame(&mut rd).await?;
            if f.channel != 0 {
                tx.try_send(f)
                    .map_err(|_| anyhow!("early stream overflow"))?;
                continue;
            }
            let response: Value = serde_json::from_slice(&f.bytes)?;
            if response["id"] == 1 {
                id = u32::try_from(num(&answer(response)?["channel"]))?;
                break;
            }
        }
        ensure!(id != 0, "terminal.attach returned no channel");
        let reader = tokio::spawn(async move {
            while let Ok(f) = read_frame(&mut rd).await {
                if f.channel == id && tx.send(f).await.is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            writer: Some(writer),
            id,
            rx,
            reader: Some(reader),
            on_close: None,
        })
    }
    pub(crate) async fn write(&mut self, kind: u8, bytes: &[u8]) -> Result<()> {
        if let Some(writer) = &mut self.writer {
            return send(writer, self.id, kind, bytes).await;
        }
        ensure!(kind == 1, "read-only attachment");
        Ok(())
    }
}
pub(crate) fn packet(id: u32, bytes: &[u8], gzip: bool) -> Vec<u8> {
    let mut packet = Vec::with_capacity(bytes.len() + 9);
    packet.push(0);
    packet.extend(id.to_le_bytes());
    packet.extend([0; 4]);
    if gzip && bytes.len() >= 512 {
        use std::io::Write;
        let mut z = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        if z.write_all(bytes).is_ok() {
            if let Ok(body) = z.finish() {
                if body.len() < bytes.len() {
                    packet[0] = 128;
                    packet.extend(body);
                    return packet;
                }
            }
        }
    }
    packet.extend(bytes);
    packet
}
pub(super) fn size(c: u64, r: u64, prior: (u16, u16)) -> (u16, u16) {
    (
        if c == 0 {
            prior.0
        } else {
            c.clamp(20, 400) as u16
        },
        if r == 0 {
            prior.1
        } else {
            r.clamp(5, 200) as u16
        },
    )
}
pub(super) async fn json_send(ws: &mut WebSocket, v: Value) -> Result<()> {
    timeout(
        Duration::from_secs(10),
        ws.send(Message::Text(v.to_string().into())),
    )
    .await??;
    Ok(())
}
pub(crate) struct Receipt {
    pane: String,
    pub(crate) seq: u64,
    stopped: bool,
    expires: Instant,
}
pub(crate) type Counter = Arc<tokio::sync::Mutex<Receipt>>;
static INPUTS: LazyLock<Mutex<HashMap<String, Counter>>> = LazyLock::new(Default::default);
pub(crate) fn receipt(pane: &str) -> Result<(String, Counter)> {
    let mut book = INPUTS.lock().unwrap();
    book.retain(|_, c| {
        Arc::strong_count(c) > 1 || c.try_lock().map_or(true, |r| r.expires > Instant::now())
    });
    ensure!(book.len() < 2048, "too many terminal sessions");
    let token = uuid::Uuid::new_v4().to_string();
    let c = Arc::new(tokio::sync::Mutex::new(Receipt {
        pane: pane.into(),
        seq: 0,
        stopped: false,
        expires: Instant::now() + Duration::from_secs(30),
    }));
    book.insert(token.clone(), c.clone());
    Ok((token, c))
}
pub(crate) async fn check(token: &str, pane: &str) -> Option<u64> {
    let c = INPUTS.lock().unwrap().get(token).cloned()?;
    let mut r = c.lock().await;
    if r.pane != pane || r.expires <= Instant::now() {
        return None;
    }
    r.stopped = true;
    Some(r.seq)
}
// Keep event subscriptions separate from data channels so withheld paint
// credit cannot block an authoritative size change.
#[derive(Default)]
struct SizeEvents {
    bytes: Vec<u8>,
}
impl SizeEvents {
    fn push(&mut self, bytes: &[u8]) -> Option<(u16, u16)> {
        let mut newest = None;
        self.bytes.extend_from_slice(bytes);
        let mut used = 0;
        for raw in self.bytes.split_inclusive(|c| *c == b'\n') {
            if !raw.ends_with(b"\n") {
                break;
            }
            used += raw.len();
            let Ok(v) = serde_json::from_slice::<Value>(raw) else {
                continue;
            };
            if v["params"]["type"] != "size" {
                continue;
            }
            let data = &v["params"]["data"];
            let cols = num(&data["cols"]);
            let rows = num(&data["rows"]);
            if cols > 0 && rows > 0 {
                newest = Some(size(cols, rows, (80, 24)))
            }
        }
        self.bytes.drain(..used);
        if self.bytes.len() > 1 << 20 {
            self.bytes.clear()
        }
        newest
    }
}
pub async fn websocket(
    core: String,
    observer: bool,
    q: HashMap<String, String>,
    mut ws: WebSocket,
) {
    if q.get("paint").is_some_and(|x| x == "1") {
        let _ = paint::bind(ws).await;
        return;
    }
    if let Err(e) = session(&core, observer, &q, &mut ws).await {
        let _ = json_send(&mut ws, json!({"type":"error","message":e.to_string()})).await;
    }
    let _ = ws.send(Message::Close(None)).await;
}
// Only a known open -> closed window is a handoff. A failed RPC or
// another remote viewer changing the grid is not evidence of a close.
async fn window_change(p: &Value, open: bool) -> bool {
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if let Ok(result) = link("window", p.clone()).await {
            if result["open"] == !open {
                return !open;
            }
        }
    }
}
async fn session(
    core: &str,
    observer: bool,
    q: &HashMap<String, String>,
    ws: &mut WebSocket,
) -> Result<()> {
    let arg = |k: &str| q.get(k).map(String::as_str).unwrap_or("");
    let pane = arg("pane");
    if !observer && pane.contains(':') {
        let dims = size(
            arg("cols").parse().unwrap_or(80),
            arg("rows").parse().unwrap_or(24),
            (80, 24),
        );
        return legacy_stream::observe(ws, pane, dims).await;
    }
    ensure!(
        !pane.is_empty() && !pane.contains(':'),
        "core terminal required"
    );
    let v1 = observer || matches!(arg("stream"), "v1" | "screen-v1");
    let gzip = !observer && arg("codec") == "gzip";
    let mut request = Value::Null;
    let continuation = v1 && !observer && arg("continuity") == "1";
    if continuation {
        let Some(Ok(Message::Text(raw))) = timeout(Duration::from_secs(5), ws.recv()).await? else {
            bail!("expected continuation")
        };
        ensure!(
            raw.len() <= 512 && serde_json::from_str::<Value>(&raw)?["type"] == "continue",
            "expected continuation"
        );
        request = serde_json::from_str(&raw)?;
    }
    let (token, counter) = receipt(pane)?;
    if v1 {
        let mut hello =
            json!({"type":"stream","version":1,"codec":if gzip{"gzip"}else{"identity"}});
        if !observer {
            hello["input"] = json!(token)
        }
        json_send(ws, hello).await?;
    }
    let mut phone = size(
        arg("cols").parse().unwrap_or_default(),
        arg("rows").parse().unwrap_or_default(),
        (80, 24),
    );
    let p = json!({"terminal":pane});
    if !observer {
        if let Some((name, _)) = pane.split_once('/') {
            wake(core, name, Some(pane)).await
        }
    }
    let mut window_open = false;
    let mut dims = phone;
    if !observer {
        let (info, window) = tokio::join!(
            rpc(core, "terminal.get", p.clone()),
            link("window", p.clone())
        );
        let info = info?;
        window_open = window.is_ok_and(|r| r["open"] == true);
        if window_open {
            dims = size(num(&info["cols"]), num(&info["rows"]), phone)
        }
    }
    let mut facts = if observer {
        None
    } else {
        timeout(
            Duration::from_secs(3),
            Channel::open(core, "events.subscribe", p.clone()),
        )
        .await
        .ok()
        .and_then(Result::ok)
    };
    let mut events = SizeEvents::default();
    let mut asked = VecDeque::new();
    let mut viewers = Viewers::new(ViewersParams {}).map_err(|e| anyhow!("{e:?}"))?;
    if window_open {
        viewers.apply(ViewEvent::Native)?;
    }
    if !observer {
        viewers.apply(ViewEvent::Open)?;
    }
    let window = window_change(&p, window_open);
    tokio::pin!(window);
    let mut serial = 0u32;
    let mut renewals = tickets::Renewals::default();
    let mut generation = 0u64;
    let identity = continuity::Identity {
        core: core.into(),
        pane: pane.into(),
        stream: arg("stream").into(),
        gzip,
        dims,
    };
    let mut resumed = if continuation && viewers.state().owns {
        continuity::restore(
            text(&request, "token"),
            &identity,
            request["offset"].as_u64(),
        )
    } else {
        None
    };
    'attach: loop {
        let active = viewers.state().owns;
        let mut mac = viewers.state().mac;
        if active {
            asked.push_back((dims, Instant::now()))
        }
        let mut journal = continuity::Journal::default();
        let mut capability = (active && continuation).then(|| uuid::Uuid::new_v4().to_string());
        let warm = resumed.is_some();
        let (mut channel, payload, credit) = if let Some(old) = resumed.take() {
            old
        } else if observer {
            (
                observers::subscribe(core, pane, dims.0, dims.1),
                Vec::new(),
                0,
            )
        } else {
            (
                timeout(
                    Duration::from_secs(12),
                    Channel::attach(core, pane, dims.0, dims.1, active),
                )
                .await??,
                Vec::new(),
                0,
            )
        };
        generation = generation
            .checked_add(1)
            .ok_or_else(|| anyhow!("attachment generation exhausted"))?;
        let mut pending = VecDeque::<(u32, u32)>::new();
        let mut replay = !warm;
        let end = tokio::time::sleep(Duration::from_millis(220));
        tokio::pin!(end);
        if replay {
            json_send(
                ws,
                json!({"type":"replay-start","gen":generation,"cols":dims.0,"rows":dims.1}),
            )
            .await?;
        }
        if let Some(t) = &capability {
            json_send(ws, json!({"type":"continuity","token":t,"warm":warm})).await?
        }
        if !payload.is_empty() {
            journal.append(&payload);
            serial = serial.wrapping_add(1).max(1);
            pending.push_back((serial, credit));
            ws.send(Message::Binary(packet(serial, &payload, gzip).into()))
                .await?;
        } else if credit > 0 {
            channel.write(1, &credit.to_le_bytes()).await?;
        }
        let mut projected = (!active && (observer || arg("stream") == "screen-v1"))
            .then(|| paint::Screen::new(dims));
        let mut split = false;
        let mut hidden = false;
        let mut deferred = 0u32;
        let mut urgent = false;
        let mut batch = RawBatch::default();
        let mut grid =
            (active && !warm && arg("stream") == "screen-v1").then(|| grid::Grid::new(dims));
        let mut dirty = true;
        let mut last_printable_at: Option<Instant> = None;
        let mut in_bracketed_paste = false;
        loop {
            if dirty {
                json_send(ws,json!({"type":"state","pane":pane,"owner":if active{"phone"}else if mac{"other"}else{"none"},"mode":if active{"owning"}else{"observing"},"ptyCols":dims.0,"ptyRows":dims.1,"gen":generation,"macOpen":mac})).await?;
                dirty = false;
            }
            if split && !replay && !hidden {
                if let Some(screen) = &mut projected {
                    screen.offer(ws).await?
                }
            }
            if let Some(screen) = &mut projected {
                if deferred > 0 && (pending.is_empty() || urgent) {
                    serial = serial.wrapping_add(1).max(1);
                    let repair = screen.needs_repair();
                    screen.push(ws, serial, &[], repair).await?;
                    if repair {
                        deferred += pending.drain(..).map(|(_, n)| n).sum::<u32>()
                    }
                    pending.push_back((serial, std::mem::take(&mut deferred)));
                    urgent = false;
                }
            }
            if pending.is_empty() {
                if let Some(bytes) = batch.take() {
                    serial = serial.wrapping_add(1).max(1);
                    grid = None;
                    if capability.is_some() {
                        journal.append(&bytes)
                    }
                    pending.push_back((serial, bytes.len() as u32));
                    ws.send(Message::Binary(packet(serial, &bytes, gzip).into()))
                        .await?;
                }
            }
            let deadline = projected.as_ref().and_then(paint::Screen::deadline);
            let raw = tokio::select! {
            open=&mut window, if !observer => {
                let previous = dims;
                window.set(window_change(&p, open));
                if open {
                    let Ok(info) = rpc(core, "terminal.get", p.clone()).await else {
                        window.set(window_change(&p, false));
                        continue;
                    };
                    viewers.apply(ViewEvent::Native)?;
                    dims=size(num(&info["cols"]), num(&info["rows"]), dims);
                } else {
                    viewers.apply(ViewEvent::NativeClosed)?;
                    dims=phone;
                }
                asked.clear();
                if active == viewers.state().owns && previous == dims {
                    mac = viewers.state().mac;
                    dirty = true;
                    continue;
                }
                continue 'attach;
            },
            event=async{facts.as_mut().unwrap().rx.recv().await},if facts.is_some()=>{
                let Some(frame)=event.filter(|f|f.kind!=2)else{facts=None;continue};
                if frame.kind!=0{continue}
                let len=frame.bytes.len()as u32;
                if facts.as_mut().unwrap().write(1,&len.to_le_bytes()).await.is_err(){facts=None}
                let Some(next)=events.push(&frame.bytes)else{continue};
                asked.retain(|(_,at)|at.elapsed()<Duration::from_secs(5));
                if next==dims||active&&(next==phone||asked.iter().any(|(d,_)|*d==next)){continue}
                asked.clear();
                dims=next;
                viewers.apply(ViewEvent::Native)?;
                continue 'attach;
            },
            _=async { tokio::time::sleep_until(deadline.unwrap()).await }, if deadline.is_some()=>{
                serial=serial.wrapping_add(1).max(1);
                projected.as_mut().unwrap().push(ws,serial,&[],true).await?;
                let n=pending.drain(..).map(|(_,n)|n).sum::<u32>()+std::mem::take(&mut deferred);
                pending.push_back((serial,n));
                continue
            },
            _=&mut end,if replay=>{replay=false;json_send(ws,json!({"type":"replay-end","gen":generation})).await?;continue},
            frame=channel.rx.recv(),if (projected.is_none() && pending.len()<128) || (projected.is_some() && !hidden && (pending.is_empty()||projected.as_ref().is_some_and(paint::Screen::needs_repair)))=>{
            let Some(frame)=frame else{break};
            if frame.channel!=channel.id{continue}
            if observer && frame.kind==observers::REATTACH{continue 'attach}
            if frame.kind==2{break}
            if frame.kind!=0||frame.bytes.is_empty(){continue}
            let n=frame.bytes.len() as u32;
            if let Some(screen)=&mut projected{
                serial=serial.wrapping_add(1).max(1);
                if screen.needs_repair()&&!urgent{
                    screen.ingest(&frame.bytes);deferred+=n;continue
                }
                let repair=screen.needs_repair();
                screen.push(ws,serial,&frame.bytes,repair).await?;
                if repair{let total=pending.drain(..).map(|(_,n)|n).sum::<u32>();pending.push_back((serial,n+total));urgent=false;continue}
                if let Some(hint)=screen.hint(){json_send(ws,hint).await?}
                urgent=false;
                pending.push_back((serial,n));
                continue
            }
            let data=if gzip&&v1{
                let Some(data)=batch.push(frame.bytes,!pending.is_empty(),replay)else{continue};data
            }else{frame.bytes};
            let credit=data.len() as u32;
            let data=if let Some(grid)=&mut grid{grid.compact(data)}else{data};
            if capability.is_some(){journal.append(&data)}
            let bytes=if v1{
            serial=serial.wrapping_add(1).max(1);
            pending.push_back((serial,credit));packet(serial,&data,gzip)
            }else{data};
            timeout(Duration::from_secs(10),ws.send(Message::Binary(bytes.into()))).await??;
            if !v1{channel.write(1,&n.to_le_bytes()).await?;}
            continue
            },
            raw=ws.recv()=>match raw{
                Some(Ok(m)) if !matches!(m,Message::Close(_))=>m,
                _=>{
                    if !replay {if let Some(t)=capability.take(){
                        let mut credit=pending.iter().map(|(_,n)|*n).sum::<u32>();
                        if let Some(bytes)=batch.take(){credit+=bytes.len()as u32;journal.append(&bytes)}
                        let id=continuity::Identity{dims,..identity.clone()};
                        continuity::park(t,id,channel,journal,credit)
                    }}
                    return Ok(())
                }
            }
            };
            let msg: Value = match raw {
                Message::Close(_) => return Ok(()),
                Message::Binary(bytes) if !observer => {
                    activity(pane);
                    if active {
                        channel.write(0, &bytes).await?
                    } else {
                        api(
                            core,
                            "/api/text",
                            &json!({"pane":pane,"text":std::str::from_utf8(&bytes)?}),
                        )
                        .await?;
                    }
                    continue;
                }
                Message::Text(s) => match serde_json::from_str(&s) {
                    Ok(m) => m,
                    Err(_) => continue,
                },
                _ => continue,
            };
            let action = text(&msg, "type");
            if matches!(action, "take" | "release" | "resize" | "query-reply")
                && msg
                    .get("gen")
                    .is_some_and(|g| g.as_u64() != Some(generation))
            {
                viewers.apply(ViewEvent::Passive)?;
                continue;
            }
            let next = size(num(&msg["cols"]), num(&msg["rows"]), phone);
            let rights = Authority::run(&AuthorityInput {
                observer,
                owner: active,
                replay,
                changed: next != dims,
            });
            match action {
                "applied" => {
                    let id = num(&msg["id"]);
                    if let Some(screen) = &mut projected {
                        screen.ack(id as u32);
                        if let Some(hint) = screen.hint() {
                            json_send(ws, hint).await?
                        }
                    }
                    if let Some(i) = pending.iter().position(|(k, _)| u64::from(*k) == id) {
                        let bytes: u32 = pending.drain(..=i).map(|(_, n)| n).sum();
                        if bytes > 0 {
                            channel.write(1, &bytes.to_le_bytes()).await?;
                        }
                    }
                }
                "visibility" => {
                    split = msg["split"] == true;
                    if let Some(screen) = &mut projected {
                        screen.motion = msg["motion"] == true;
                    }
                    hidden = msg["view"] == "hidden";
                }
                "interact" => {
                    if let Some(screen) = &mut projected {
                        screen.interact()
                    }
                }
                "ping" => json_send(ws, json!({"type":"pong"})).await?,
                "finish" => {
                    viewers.apply(ViewEvent::Close)?;
                    return Ok(());
                }
                "resync" => continue 'attach,
                _ if !rights.input => continue,
                "renew" => {
                    if let Some(msg) = renewals.renew(q, phone) {
                        ws.send(Message::Text(msg.into())).await?
                    }
                }
                "input-check" => {
                    let prev = text(&msg, "token");
                    let seq = check(prev, pane).await;
                    json_send(ws, json!({"type":"input-status","token":prev,"seq":seq})).await?;
                }
                "input" | "keys" => {
                    activity(pane);
                    if let Some(screen) = &mut projected {
                        screen.interact();
                        urgent = true;
                    }
                    let seq = msg["seq"].as_u64();
                    let mut r = counter.lock().await;
                    ensure!(!r.stopped, "input sequence closed");
                    if let Some(s) = seq {
                        ensure!(s > 0 && s <= r.seq + 1, "invalid input sequence")
                    }
                    if seq.is_none_or(|s| s > r.seq) {
                        if action == "keys" {
                            last_printable_at = None;
                            api(
                                core,
                                "/api/keys",
                                &json!({"pane":pane,"key":text(&msg,"key")}),
                            )
                            .await?;
                        } else {
                            let raw_input = text(&msg, "data");
                            if raw_input.contains("\x1b[200~") {
                                in_bracketed_paste = true;
                            }
                            if !in_bracketed_paste && raw_input == "\r" {
                                // Separate fast typing + Enter over high-latency/coalesced links so
                                // remote TUIs (agy, Claude Code, Codex, pi, OpenCode) do not treat
                                // the trailing CR as an unbracketed paste newline.
                                if let Some(prev) = last_printable_at {
                                    let min_gap = Duration::from_millis(70);
                                    let elapsed = prev.elapsed();
                                    if elapsed < min_gap {
                                        tokio::time::sleep(min_gap - elapsed).await;
                                    }
                                }
                                last_printable_at = None;
                            } else if raw_input.bytes().any(|b| (0x20..=0x7e).contains(&b) || b >= 0x80) {
                                last_printable_at = Some(Instant::now());
                            } else {
                                last_printable_at = None;
                            }
                            if raw_input.contains("\x1b[201~") {
                                in_bracketed_paste = false;
                            }
                            if active {
                                channel.write(0, raw_input.as_bytes()).await?
                            } else {
                                api(
                                    core,
                                    "/api/text",
                                    &json!({"pane":pane,"text":raw_input}),
                                )
                                .await?;
                            }
                        }
                        if let Some(s) = seq {
                            r.seq = s;
                            r.expires = Instant::now() + Duration::from_secs(30);
                        }
                    }
                    drop(r);
                    if let Some(s) = seq {
                        json_send(ws, json!({"type":"input-ack","seq":s})).await?
                    }
                }
                "query-reply" if rights.reply => {
                    channel.write(0, text(&msg, "data").as_bytes()).await?
                }
                "display" if active => {
                    let mut facts = json!({});
                    for key in ["bg", "fg", "cursor"] {
                        if msg[key].is_string() {
                            facts[key] = msg[key].clone()
                        }
                    }
                    channel.write(5, &serde_json::to_vec(&facts)?).await?
                }
                "take" => {
                    phone = next;
                    viewers.apply(ViewEvent::Take)?;
                    if active && dims == phone {
                        continue;
                    }
                    dims = phone;
                    continue 'attach;
                }
                "release" if mac => {
                    viewers.apply(ViewEvent::Native)?;
                    continue 'attach;
                }
                "resize" => {
                    phone = next;
                    if rights.resize {
                        viewers.apply(ViewEvent::Resize)?;
                        capability = None;
                        grid = None;
                        dims = phone;
                        asked.push_back((dims, Instant::now()));
                        if asked.len() > 128 {
                            asked.pop_front();
                        }
                        channel
                            .write(3, &[dims.0.to_le_bytes(), dims.1.to_le_bytes()].concat())
                            .await?;
                        dirty = true;
                    }
                }
                "scroll" => {
                    let up = msg["direction"] == "up";
                    let n = msg["lines"].as_u64().unwrap_or(3).clamp(1, 20) as usize;
                    if active {
                        let wheel = format!(
                            "\x1b[<{};{};{}M",
                            if up { 64 } else { 65 },
                            dims.0 / 2,
                            dims.1 / 2
                        )
                        .repeat(n);
                        channel.write(0, wheel.as_bytes()).await?
                    } else {
                        let key = if up { "up " } else { "down " };
                        api(
                            core,
                            "/api/keys",
                            &json!({"pane":pane,"key":key.repeat(n.min(6))}),
                        )
                        .await?;
                    }
                }
                _ => {}
            }
        }
        return json_send(ws, json!({"type":"closed","reason":"detached"})).await;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn terminal_rights_are_proven() {
        let v = gdp_wired::prove_decision(&Authority::machine(), &Authority::laws());
        assert!(v.proven && v.checked);
    }
    #[test]
    fn facts_span_frame_boundaries() {
        let mut events = SizeEvents::default();
        assert_eq!(
            events.push(br#"{"params":{"type":"size","data":{"cols":99,"rows":"#),
            None
        );
        assert_eq!(events.push(b"32}}}\n"), Some((99, 32)));
        assert_eq!(events.push(b"{}\n"), None)
    }
    #[test]
    fn spinner_preserves_bytes() {
        let v = gdp_wired::prove_decision(&BatchPolicy::machine(), &BatchPolicy::laws());
        assert!(v.proven && v.checked);
        let mut batch = RawBatch::default();
        let frame = |c| format!("\x1b[1;1H{c} Working...").into_bytes();
        assert_eq!(batch.push(frame('✻'), true, false), Some(frame('✻')));
        assert!(batch.push(frame('✽'), true, false).is_none());
        assert_eq!(
            batch.push(b"echo".to_vec(), true, false),
            Some([frame('✽'), b"echo".to_vec()].concat())
        );
        assert!(RawBatch::envelope(b"\x1b[6n").is_none())
    }
    #[test]
    fn packet_header() {
        assert_eq!(
            packet(0x1234, b"hi", false),
            [0, 52, 18, 0, 0, 0, 0, 0, 0, 104, 105]
        )
    }
    #[tokio::test]
    async fn reject_oversized() {
        let b = [0, 0, 0, 0, 0, 255, 255, 255, 255];
        assert!(read_frame(&mut b.as_slice()).await.is_err());
    }
}

// One subscription for the whole registry. Facts invalidate the snapshot;
// a turn event alone (including "blocked") never authorizes terminal input.
pub(crate) async fn registry_events(
    core: &str,
    wake: &tokio::sync::Notify,
    online: &std::sync::atomic::AtomicBool,
) -> Result<()> {
    let mut channel = timeout(
        Duration::from_secs(4),
        Channel::open(core, "events.subscribe", json!({})),
    )
    .await??;
    online.store(true, std::sync::atomic::Ordering::Relaxed);
    wake.notify_one();
    let mut pending = Vec::new();
    while let Some(frame) = timeout(Duration::from_secs(40), channel.rx.recv()).await? {
        if frame.kind == 2 {
            break;
        }
        if registry_changed(&mut pending, &frame.bytes)? {
            wake.notify_one();
        }
    }
    Ok(())
}

fn registry_changed(pending: &mut Vec<u8>, bytes: &[u8]) -> Result<bool> {
    pending.extend_from_slice(bytes);
    ensure!(pending.len() <= MAX as usize, "oversized event");
    let mut changed = false;
    let mut used = 0;
    for line in pending.split_inclusive(|c| *c == b'\n') {
        if !line.ends_with(b"\n") {
            break;
        }
        used += line.len();
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let v: Value = serde_json::from_slice(line)?;
        // Animated titles can change many times a second. Refresh those
        // on reconciliation instead of scanning every machine per frame.
        changed |= !matches!(
            text(&v["params"], "type"),
            "heartbeat" | "size" | "title" | "output" | ""
        );
    }
    pending.drain(..used);
    Ok(changed)
}

#[test]
fn registry_handles_split_and_batched_facts() {
    let mut buf = vec![];
    assert!(!registry_changed(
        &mut buf,
        br#"{"params":{"type":"title"}}
{"params":{"type":"tu"#
    )
    .unwrap());
    assert!(registry_changed(
        &mut buf,
        br#"rn"}}
{"params":{"type":"size"}}
"#
    )
    .unwrap());
    assert!(buf.is_empty());
}
