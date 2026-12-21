//! Ordered control, eight independent data lanes, and loss-tolerant screen
//! updates. Only terminal data can enter compression histories.
use super::{
    codec::*,
    paint::{Anchor, Inlet, Packet},
    resources::{Slot, FLAGS, REF, RESET, SEED},
    wire::Wire,
    *,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tokio::{
    io::{
        self, AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader, DuplexStream, ReadHalf, WriteHalf,
    },
    process::{ChildStdin, ChildStdout},
    sync::{watch, Notify, OwnedSemaphorePermit, Semaphore},
};
const FRAME: usize = 16 << 20;
type Shared = Arc<Mutex<Inlet>>;
type Writer = WriteHalf<DuplexStream>;
type Reader = ReadHalf<DuplexStream>;
fn lane(ch: u32) -> usize {
    if ch == 0 {
        0
    } else {
        1 + ch as usize % LANES
    }
}
fn le(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[..4].try_into().unwrap())
}
fn frame(ch: u32, kind: u8, b: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(9 + b.len());
    v.extend(ch.to_le_bytes());
    v.push(kind);
    v.extend((b.len() as u32).to_le_bytes());
    v.extend(b);
    v
}
async fn read_frame(r: &mut (impl AsyncRead + Unpin)) -> Result<Option<(u32, u8, Vec<u8>)>> {
    let mut h = [0; 9];
    if r.read(&mut h[..1]).await? == 0 {
        return Ok(None);
    }
    r.read_exact(&mut h[1..]).await?;
    let n = le(&h[5..]) as usize;
    ensure!(n <= FRAME, "oversized frame");
    let mut b = vec![0; n];
    r.read_exact(&mut b).await?;
    Ok(Some((le(&h), h[4], b)))
}
async fn hello(
    r: &mut BufReader<impl AsyncRead + Unpin>,
    w: &mut (impl AsyncWrite + Unpin),
    key: &str,
) -> Result<bool> {
    let mut b = vec![];
    (&mut *r).take(MAX as u64).read_until(b'\n', &mut b).await?;
    w.write_all(&b).await?;
    w.flush().await?;
    if serde_json::from_slice::<Value>(&b).is_ok_and(|v| v[key]["framed"] == true) {
        return Ok(true);
    }
    io::copy(r, w).await?;
    w.flush().await?;
    Ok(false)
}
async fn number(r: &mut (impl AsyncRead + Unpin)) -> Result<u64> {
    let mut b = [0; 10];
    for i in 0..10 {
        r.read_exact(&mut b[i..=i]).await?;
        if b[i] < 128 {
            return get(&mut &b[..=i]);
        }
    }
    bail!("invalid receipt")
}
async fn feedback(
    r: Reader,
    compact: bool,
    s: Shared,
    child: Arc<Mutex<ChildStdin>>,
) -> Result<()> {
    let mut r = BufReader::new(r);
    loop {
        let mut tag = number(&mut r).await?;
        let count = if compact {
            let n = (tag & 7) + 1;
            tag >>= 3;
            n
        } else {
            1
        };
        let ch = u32::try_from(tag)?;
        let id = number(&mut r).await?;
        ensure!(
            ch != 0 && id != 0 && id.checked_add(count - 1).is_some(),
            "invalid receipt"
        );
        let mut w = child.lock().await;
        let credit = s
            .lock()
            .await
            .views
            .get_mut(&ch)
            .map_or(0, |v| (0..count).map(|i| v.applied(id + i)).sum::<usize>());
        if credit > 0 {
            w.write_all(&frame(ch, 1, &(credit as u32).to_le_bytes()))
                .await?
        }
    }
}
async fn pump(
    input: Reader,
    mut child: ChildStdin,
    receipts: Reader,
    compact: bool,
    state: bool,
    s: Shared,
) -> Result<()> {
    let mut r = BufReader::new(input);
    if !hello(&mut r, &mut child, "params").await? {
        return Ok(());
    }
    let child = Arc::new(Mutex::new(child));
    tokio::select! {
    v=feedback(receipts,compact,s.clone(),child.clone()),if state=>v,
    v=async{
    while let Some((ch,kind,data))=read_frame(&mut r).await?{
    let mut w=child.lock().await;
    if state{s.lock().await.input(ch,kind,&data)}
    w.write_all(&frame(ch,kind,&data)).await?;
    }
    Ok(())
    }=>v
    }
}
struct Format {
    version: u8,
    state: bool,
    conn: watch::Receiver<Connection>,
}
impl From<&Wire> for Format {
    fn from(w: &Wire) -> Self {
        Self {
            version: w.version,
            state: w.state,
            conn: w.current.clone(),
        }
    }
}
fn record(tag: bool, dep: u64, flags: u32, ch: u32, kind: u8, n: usize, data: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(22 + data.len());
    if tag {
        v.push(0)
    }
    v.extend(dep.to_le_bytes());
    v.extend((flags | data.len() as u32).to_le_bytes());
    v.extend(ch.to_le_bytes());
    v.push(kind);
    v.extend((n as u32).to_le_bytes());
    v.extend(data);
    v
}
enum Message {
    Data(Vec<u8>, OwnedSemaphorePermit),
    Paint(Packet),
}
async fn flush(w: &mut Writer, s: &Shared, pending: &mut Option<Packet>) -> Result<()> {
    if let Some(p) = pending.take() {
        if !s
            .lock()
            .await
            .views
            .get(&p.ch)
            .is_some_and(|v| v.ack >= p.id)
        {
            w.write_all(&record(true, 0, MASK, p.ch, 0, 0, &p.repair()))
                .await?;
        }
    }
    Ok(())
}
fn configured_pace() -> u64 {
    match env::var("REFLEX_LINK_PACE_MS") {
        Ok(s) if !s.is_empty() => s.parse::<u64>().unwrap_or(0).min(250),
        _ if enabled("REFLEX_LINK_LOW_DATA") => 100,
        _ => 0,
    }
}
async fn writer(
    mut w: Writer,
    mut q: mpsc::Receiver<Message>,
    s: Shared,
    conn: watch::Receiver<Connection>,
    compact: bool,
) -> Result<()> {
    let pace = configured_pace();
    let mut pending = None;
    let mut sent = false;
    let mut deadline = Instant::now();
    let mut last = Instant::now();
    let mut previous = 0;
    let mut burst = 0;
    loop {
        tokio::select! {
        biased;
        _=tokio::time::sleep_until(deadline),if pending.is_some()=>{
        if sent{flush(&mut w,&s,&mut pending).await?}
        else{
        let p=pending.as_ref().unwrap();
        last=Instant::now();burst+=1;sent=true;deadline=last+Duration::from_millis(85);
        let failed=conn.borrow().send_datagram(p.pack(compact)?.into()).is_err();
        if failed{flush(&mut w,&s,&mut pending).await?}
        }
        },
        next=q.recv()=>match next{
        Some(Message::Paint(p))=>{
        if pending.as_ref().is_some_and(|q|q.ch!=p.ch||q.epoch!=p.epoch){flush(&mut w,&s,&mut pending).await?}
        if previous!=p.ch||last.elapsed()>=Duration::from_millis(150){burst=0}
        previous=p.ch;
        let wait=s.lock().await.views.get_mut(&p.ch).map_or(0,|v|v.delay(burst,pace));
        deadline=last+Duration::from_millis(wait);sent=false;pending=Some(p);
        },
        data=>{
        flush(&mut w,&s,&mut pending).await?;
        if let Some(Message::Data(b,_permit))=data{w.write_all(&b).await?}
        else{w.shutdown().await?;return Ok(())}
        }
        }
        }
    }
}
#[derive(Default)]
struct Encoder {
    terminals: HashSet<u32>,
    history: HashMap<u32, Vec<u8>>,
    images: [Slot; LANES + 1],
    previous: [Option<(u64, u32, usize)>; LANES + 1],
    sent: [u64; LANES + 1],
    anchors: [Anchor; LANES + 1],
    generation: u64,
}
impl Encoder {
    fn reset(&mut self, ch: u32) {
        self.terminals.remove(&ch);
        self.history.remove(&ch);
        self.images[lane(ch)].drop_channel(ch);
    }
    fn encode(&mut self, ch: u32, kind: u8, b: Vec<u8>, dep: u64, version: u8) -> Result<Vec<u8>> {
        let i = lane(ch);
        let n = b.len();
        let mut flags = 0;
        let mut encoded = None;
        if self.terminals.contains(&ch) && kind == 0 {
            if version >= 5 {
                (flags, encoded) = self.images[i].encode(ch, &b)
            }
            if flags == 0
                && version >= 2
                && (32..=MAX).contains(&n)
                && b.windows(2).any(|p| p == b"\x1b[")
            {
                let prev = self.history.insert(ch, b.clone());
                encoded = prev
                    .and_then(|v| redraw(&v, &b))
                    .filter(|v| v.len() < n / 2);
                flags = if encoded.is_some() { DIFF } else { BASE };
            }
            if flags != DIFF
                && (256..=1 << 20).contains(&n)
                && encoded.as_ref().is_none_or(|v| v.len() > 64)
            {
                let z = zip(&b)?;
                if z.len() < n && encoded.as_ref().is_none_or(|v| z.len() < v.len()) {
                    if flags & REF != 0 {
                        flags = SEED | (flags & RESET)
                    }
                    encoded = Some(z)
                }
            }
        }
        let body = encoded.unwrap_or(b);
        if flags == DIFF && self.previous[i] == Some((dep, ch, n)) && body.len() <= 255 {
            let mut v = vec![body.len() as u8];
            v.extend(body);
            return Ok(v);
        }
        self.previous[i] = (flags & MASK != 0).then_some((dep, ch, n));
        Ok(record(
            version >= 2 && i != 0,
            dep,
            flags,
            ch,
            kind,
            n,
            &body,
        ))
    }
}
async fn enqueue(q: &mpsc::Sender<Message>, budget: &Arc<Semaphore>, data: Vec<u8>) -> Result<()> {
    let permit = budget
        .clone()
        .acquire_many_owned(data.len().div_ceil(1024) as u32)
        .await?;
    q.send(Message::Data(data, permit))
        .await
        .map_err(|_| anyhow!("writer closed"))
}
async fn dispatch(
    mut r: BufReader<ChildStdout>,
    q: Vec<mpsc::Sender<Message>>,
    fmt: Format,
    s: Shared,
) -> Result<()> {
    let mut e = Encoder::default();
    let budget = Arc::new(Semaphore::new(32768));
    while let Some((ch, kind, b)) = read_frame(&mut r).await? {
        let i = lane(ch);
        let mut dep = e.sent[0];
        if ch == 0 {
            dep = 0;
            for (j, a) in e.anchors.iter_mut().enumerate() {
                if a.count > 0 {
                    enqueue(&q[j], &budget, record(true, 0, MASK, a.ch, 0, 0, &[])).await?;
                    e.sent[j] += 1
                }
                *a = Anchor::default()
            }
            if kind == 0 && b.len() <= 1 << 20 {
                if let Ok(v) = serde_json::from_slice::<Value>(&b) {
                    let bound = v["result"]["channel"]
                        .as_u64()
                        .and_then(|v| u32::try_from(v).ok())
                        .unwrap_or(0);
                    if fmt.state {
                        s.lock().await.bind(bound, &v)
                    }
                    if bound != 0 {
                        let j = lane(bound);
                        dep = e.sent[j] << 4 | j as u64;
                        e.reset(bound);
                        if v["result"]["terminal"].is_object() && e.terminals.len() < 64 {
                            e.terminals.insert(bound);
                        }
                    }
                }
            }
        } else {
            if kind == 2 {
                e.reset(ch);
                s.lock().await.close(ch)
            }
            if fmt.state {
                let terminal = kind == 0 && e.terminals.contains(&ch);
                if terminal {
                    e.generation += 1;
                    let packet = s
                        .lock()
                        .await
                        .views
                        .get_mut(&ch)
                        .and_then(|v| v.project(&mut e.anchors[i], e.generation, ch, &b));
                    if let Some(p) = packet {
                        q[i].send(Message::Paint(p))
                            .await
                            .map_err(|_| anyhow!("lane closed"))?;
                        continue;
                    }
                } else if kind == 0 {
                    s.lock().await.facts(ch, &b)
                }
                e.anchors[i] = if terminal && b.len() <= MAX {
                    Anchor {
                        epoch: e.sent[i] + 1,
                        ch,
                        base: b.clone(),
                        count: 0,
                    }
                } else {
                    Anchor::default()
                };
            }
        }
        e.sent[i] += 1;
        enqueue(&q[i], &budget, e.encode(ch, kind, b, dep, fmt.version)?).await?;
    }
    Ok(())
}
async fn downstream(
    child: ChildStdout,
    mut writers: Vec<Writer>,
    fmt: Format,
    s: Shared,
) -> Result<()> {
    let mut r = BufReader::new(child);
    if !hello(&mut r, &mut writers[0], "result").await? {
        writers[0].shutdown().await?;
        return Ok(());
    }
    let mut q = vec![];
    let mut tasks = JoinSet::new();
    for (i, mut w) in writers.drain(..).enumerate() {
        if i != 0 {
            w.write_u8(i as u8).await?
        }
        let (tx, rx) = mpsc::channel(4096);
        q.push(tx);
        tasks.spawn(writer(w, rx, s.clone(), fmt.conn.clone(), fmt.version >= 6));
    }
    let mut producer = Box::pin(dispatch(r, q, fmt, s));
    let mut done = false;
    while !tasks.is_empty() {
        tokio::select! {
        r=&mut producer,if !done=>{r?;done=true},
        r=tasks.join_next()=>r.unwrap()??
        }
    }
    ensure!(done, "writers ended early");
    Ok(())
}
pub async fn send(w: &mut Wire, child: ChildStdin, output: ChildStdout) -> Result<()> {
    let fmt = Format::from(&*w);
    let s = Shared::default();
    let mut reads = vec![];
    let mut writes = vec![];
    for i in 0..=LANES {
        let (a, b) = io::split(w.lane(i));
        reads.push(a);
        writes.push(b)
    }
    let upstream = pump(
        reads.remove(0),
        child,
        reads.remove(0),
        fmt.version >= 6,
        fmt.state,
        s.clone(),
    );
    let mut downstream = Box::pin(downstream(output, writes, fmt, s));
    tokio::select! {
    r=w.stopped()=>r,
    r=&mut downstream=>r,
    r=upstream=>{r?;tokio::select!{r=w.stopped()=>r,r=downstream=>r}}
    }
}

#[derive(Default)]
struct Replica {
    ch: u32,
    base: Vec<u8>,
    last: u64,
}
struct Sink {
    out: io::Stdout,
    counts: [u64; LANES + 1],
    ended: [bool; LANES + 1],
    replicas: [Replica; LANES + 1],
    receipts: mpsc::Sender<(u32, u64)>,
}
impl Sink {
    async fn write(&mut self, b: &[u8]) -> Result<()> {
        self.out.write_all(b).await?;
        self.out.flush().await?;
        Ok(())
    }
    async fn apply(&mut self, p: Packet, reliable: bool) -> Result<()> {
        let i = lane(p.ch);
        let r = &self.replicas[i];
        if self.ended[i] || self.counts[i] != p.epoch || r.ch != p.ch || r.base.is_empty() {
            ensure!(!reliable, "wrong repair epoch");
            return Ok(());
        }
        if p.id <= r.last {
            return Ok(());
        }
        let b = if p.mode == 0 {
            restore(&r.base, &p.data, p.n)?
        } else {
            p.data
        };
        self.write(&frame(p.ch, 0, &b)).await?;
        self.replicas[i].last = p.id;
        self.receipts.send((p.ch, p.id)).await?;
        Ok(())
    }
}
#[derive(Clone)]
struct Output {
    sink: Arc<Mutex<Sink>>,
    changed: Arc<Notify>,
}
impl Output {
    async fn emit(&self, i: usize, seq: u64, ch: u32, kind: u8, b: Vec<u8>) -> Result<()> {
        let (dep, need) = if i == 0 {
            ((seq & 15) as usize, seq >> 4)
        } else {
            (0, seq)
        };
        ensure!(
            dep <= LANES && !(i == 0 && dep == 0 && need > 0),
            "bad dependency"
        );
        loop {
            let notified = self.changed.notified();
            let mut sink = self.sink.lock().await;
            if sink.counts[dep] >= need {
                let barrier = i != 0 && ch == 0;
                if !barrier {
                    sink.write(&frame(ch, kind, &b)).await?
                }
                sink.counts[i] += 1;
                sink.replicas[i] = if i != 0 && kind == 0 && b.len() <= MAX {
                    Replica {
                        ch,
                        base: b,
                        last: 0,
                    }
                } else {
                    Replica::default()
                };
                self.changed.notify_waiters();
                return Ok(());
            }
            ensure!(!sink.ended[dep], "dependency ended");
            drop(sink);
            notified.await;
        }
    }
}
async fn reader(
    mut r: impl AsyncRead + Unpin,
    i: usize,
    version: u8,
    state: bool,
    out: Output,
) -> Result<()> {
    let mut prev = [0; 21];
    let mut history = HashMap::<u32, Vec<u8>>::new();
    let mut images = Slot::default();
    if i != 0 {
        ensure!(r.read_u8().await? == i as u8, "wrong lane")
    }
    loop {
        let mut h = [0; 21];
        if r.read(&mut h[..1]).await? == 0 {
            break;
        }
        if version >= 2 && i != 0 {
            let tag = h[0];
            if tag == 0 {
                r.read_exact(&mut h).await?;
            } else {
                ensure!(le(&prev[8..]) & MASK != 0, "missing header");
                h = prev;
                h[8..12].copy_from_slice(&(DIFF | tag as u32).to_le_bytes())
            }
            if le(&h[8..]) & MASK != MASK {
                prev = h
            }
        } else {
            r.read_exact(&mut h[1..]).await?;
        }
        let dep = u64::from_le_bytes(h[..8].try_into()?);
        let size = le(&h[8..]);
        let ch = le(&h[12..]);
        let kind = h[16];
        let n = le(&h[17..]) as usize;
        let wire = (size & !(FLAGS | MASK)) as usize;
        let flags = size & MASK;
        let image = size & FLAGS;
        ensure!(lane(ch) == i && n <= FRAME, "invalid lane or size");
        if image != 0 {
            ensure!(
                version >= 5
                    && flags == 0
                    && ch != 0
                    && kind == 0
                    && (256..=1 << 20).contains(&n)
                    && matches!(image & !RESET, REF | SEED),
                "invalid graphics flags"
            )
        }
        if flags == MASK {
            ensure!(
                state && i != 0 && wire <= paint::LIMIT && dep == 0 && kind == 0 && n == 0,
                "invalid repair"
            );
            if wire == 0 {
                out.emit(i, 0, 0, 0, vec![]).await?
            } else {
                let mut b = vec![0; wire];
                r.read_exact(&mut b).await?;
                let packet = Packet::parse(&b)?;
                ensure!(packet.ch == ch, "wrong repair channel");
                out.sink.lock().await.apply(packet, true).await?
            }
            continue;
        }
        ensure!(wire <= n, "oversized record");
        if flags != 0 {
            ensure!(
                version >= 2 && (32..=MAX).contains(&n) && kind == 0 && i != 0,
                "invalid redraw flags"
            )
        }
        let mut b = vec![0; wire];
        r.read_exact(&mut b).await?;
        if flags == DIFF {
            b = restore(history.get(&ch).context("no redraw base")?, &b, n)?
        } else if wire < n && image & REF == 0 {
            ensure!(
                kind == 0 && i != 0 && n <= 1 << 20,
                "invalid compressed frame"
            );
            b = unzip(&b, n)?;
            ensure!(b.len() == n, "wrong expanded size")
        }
        if image != 0 {
            b = images.decode(ch, image, &b, n)?
        }
        if kind == 2 {
            images.drop_channel(ch);
            history.remove(&ch);
        }
        if flags != 0 {
            ensure!(
                history.contains_key(&ch) || history.len() < 64,
                "too many redraw bases"
            );
            history.insert(ch, b.clone());
        }
        out.emit(i, dep, ch, kind, b).await?
    }
    out.sink.lock().await.ended[i] = true;
    out.changed.notify_waiters();
    Ok(())
}
fn pack_receipts(batch: &[(u32, u64)], compact: bool) -> Vec<u8> {
    let mut data = vec![];
    let mut i = 0;
    while i < batch.len() {
        let (ch, id) = batch[i];
        i += 1;
        let mut tag = ch as u64;
        if compact {
            let mut count = 0;
            while i < batch.len()
                && count < 7
                && batch[i].0 == ch
                && Some(batch[i].1) == id.checked_add(count + 1)
            {
                count += 1;
                i += 1
            }
            tag = tag << 3 | count;
        }
        put(&mut data, tag);
        put(&mut data, id);
    }
    data
}
async fn acknowledge(
    mut w: Writer,
    mut rx: mpsc::Receiver<(u32, u64)>,
    compact: bool,
) -> Result<()> {
    let (hold, max_delay) = if configured_pace() > 0 {
        (18, 22)
    } else {
        (36, 128)
    };
    let mut batch = Vec::with_capacity(8);
    let mut last = None;
    while let Some(mut receipt) = rx.recv().await {
        let deadline = Instant::now() + Duration::from_millis(max_delay);
        loop {
            batch.push(receipt);
            let now = Instant::now();
            let quiet = if last.is_some_and(|prev: Instant| now - prev >= Duration::from_millis(24))
            {
                18
            } else {
                hold
            };
            last = Some(now);
            if batch.len() == 8 || now >= deadline {
                break;
            }
            match tokio::time::timeout_at(
                deadline.min(now + Duration::from_millis(quiet)),
                rx.recv(),
            )
            .await
            {
                Ok(Some(next)) => receipt = next,
                _ => break,
            }
        }
        w.write_all(&pack_receipts(&batch, compact)).await?;
        batch.clear()
    }
    Ok(())
}
async fn datagrams(
    mut current: watch::Receiver<Connection>,
    compact: bool,
    out: Output,
) -> Result<()> {
    loop {
        let conn = current.borrow_and_update().clone();
        tokio::select! {
        v=current.changed()=>v?,
        d=conn.read_datagram()=>match d{
        Ok(d)=>if let Ok(p)=Packet::unpack(&d,compact){out.sink.lock().await.apply(p,false).await?},
        Err(_)=>current.changed().await?
        }
        }
    }
}
async fn client(read: Reader, lanes: Vec<Reader>, receipts: Writer, fmt: Format) -> Result<()> {
    let mut r = BufReader::new(read);
    let mut stdout = io::stdout();
    if !hello(&mut r, &mut stdout, "result").await? {
        return Ok(());
    }
    let (tx, rx) = mpsc::channel(4096);
    let out = Output {
        sink: Arc::new(Mutex::new(Sink {
            out: stdout,
            counts: [0; LANES + 1],
            ended: [false; LANES + 1],
            replicas: Default::default(),
            receipts: tx,
        })),
        changed: Arc::default(),
    };
    let mut tasks = JoinSet::new();
    tasks.spawn(reader(r, 0, fmt.version, fmt.state, out.clone()));
    for (i, read) in lanes.into_iter().enumerate() {
        tasks.spawn(reader(
            BufReader::new(read),
            i + 1,
            fmt.version,
            fmt.state,
            out.clone(),
        ));
    }
    let all = async {
        while let Some(v) = tasks.join_next().await {
            v??
        }
        Ok(())
    };
    tokio::select! {
    r=all=>r,
    r=acknowledge(receipts,rx,fmt.version>=6),if fmt.state=>r,
    r=datagrams(fmt.conn,fmt.version>=6,out),if fmt.state=>r,
    }
}
pub async fn receive(mut w: Wire) -> Result<()> {
    let fmt = Format::from(&w);
    let (read, mut write) = io::split(w.lane(0));
    let mut lanes = vec![];
    let mut ack = None;
    for i in 1..=LANES {
        let (a, b) = io::split(w.lane(i));
        lanes.push(a);
        if i == 1 {
            ack = Some(b)
        }
    }
    let mut rx = Box::pin(client(read, lanes, ack.unwrap(), fmt));
    let tx = async {
        io::copy(&mut io::stdin(), &mut write).await?;
        write.shutdown().await?;
        Ok::<_, anyhow::Error>(())
    };
    tokio::select! {
    r=w.stopped()=>r,
    r=&mut rx=>r,
    r=tx=>{r?;tokio::select!{r=w.stopped()=>r,r=rx=>r}}
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn receipt_runs() {
        assert_eq!(
            pack_receipts(&[(2, 5), (2, 6), (2, 8), (3, 9)], true),
            [17, 5, 16, 8, 24, 9]
        );
    }
    #[test]
    fn history_isolation() {
        let mut e = Encoder::default();
        e.terminals.insert(2);
        let body = format!("\x1b[m{}", "x".repeat(1024)).into_bytes();
        let encode = |e: &mut Encoder, ch, dep| e.encode(ch, 0, body.clone(), dep, 6).unwrap();
        assert_eq!(encode(&mut e, 2, 0)[0], 0);
        assert_ne!(encode(&mut e, 2, 0)[0], 0);
        assert_eq!(encode(&mut e, 2, 1)[0], 0);
        assert_eq!(encode(&mut e, 10, 1).len(), body.len() + 22);
        assert_eq!(encode(&mut e, 2, 1)[0], 0);
    }
}
