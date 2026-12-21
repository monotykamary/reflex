//! Replace a failed physical path beneath the same hc process. Logical
//! readers survive replacement. Only output and receipts have replay tails.
use super::*;
use std::{
    collections::{HashMap, VecDeque},
    sync::atomic::{AtomicBool, Ordering},
};
use tokio::{
    io::{duplex, DuplexStream, ReadHalf, WriteHalf},
    sync::watch,
};
type Token = [u8; 32];
type Parked = (Pin, mpsc::Sender<PathConnection>);
pub type Registry = Arc<Mutex<HashMap<Token, Parked>>>;
const WINDOW: usize = 256 << 10;

pub async fn claim(registry: &Registry, token: Token, path: PathConnection) -> Result<()> {
    let peer = identity::peer(&path.conn)?;
    let mut reg = registry.lock().await;
    let (expected, tx) = reg.get(&token).context("expired capability")?;
    ensure!(peer == *expected, "wrong identity");
    tx.try_send(path).map_err(|_| anyhow!("already claimed"))?;
    reg.remove(&token);
    Ok(())
}
#[derive(Default)]
struct Position {
    read: u64,
    sent: u64,
    tail: VecDeque<u8>,
    fin: bool,
}
impl Position {
    fn record(&mut self, data: &[u8], retain: bool) {
        self.sent += data.len() as u64;
        if retain {
            let n = (self.tail.len() + data.len())
                .saturating_sub(WINDOW)
                .min(self.tail.len());
            self.tail.drain(..n);
            self.tail.extend(&data[data.len().saturating_sub(WINDOW)..]);
        }
    }
    fn missing(&self, at: u64) -> Result<Vec<u8>> {
        let n = self.sent.checked_sub(at).context("future offset")?;
        ensure!(n <= self.tail.len() as u64, "unrecoverable offset");
        Ok(self
            .tail
            .iter()
            .skip(self.tail.len() - n as usize)
            .copied()
            .collect())
    }
}
type Positions = Arc<[std::sync::Mutex<Position>; LANES + 1]>;
struct Physical {
    conn: Connection,
    tx: Vec<Mutex<SendStream>>,
    rx: Vec<Mutex<RecvStream>>,
    retired: AtomicBool,
}
impl Physical {
    async fn establish(path: PathConnection, server: bool) -> Result<Self> {
        let PathConnection { conn, send, recv } = path;
        let (outgoing, incoming) = if server { (LANES, 1) } else { (1, LANES) };
        let mut tx = vec![Mutex::new(send)];
        let mut rx = vec![Mutex::new(recv)];
        for i in 1..=outgoing {
            let mut s = conn.open_uni().await?;
            s.write_all(&[i as u8]).await?;
            tx.push(Mutex::new(s));
        }
        for i in 1..=incoming {
            let mut s = conn.accept_uni().await?;
            ensure!(
                s.id().index() + 1 == i as u64 && s.read_u8().await? == i as u8,
                "invalid preface"
            );
            rx.push(Mutex::new(s));
        }
        Ok(Self {
            conn,
            tx,
            rx,
            retired: AtomicBool::new(false),
        })
    }
    async fn freeze(&self) {
        self.retired.store(true, Ordering::Release);
        self.conn.close(4u32.into(), b"replace");
        for s in &self.tx {
            drop(s.lock().await)
        }
        for s in &self.rx {
            drop(s.lock().await)
        }
    }
    async fn synchronize(&self, positions: &Positions) -> Result<()> {
        let mut offsets = [0; 8 * (LANES + 1)];
        for (i, p) in positions.iter().enumerate() {
            offsets[i * 8..][..8].copy_from_slice(&p.lock().unwrap().read.to_le_bytes())
        }
        let mut tx = self.tx[0].lock().await;
        let mut rx = self.rx[0].lock().await;
        tx.write_all(&offsets).await?;
        rx.read_exact(&mut offsets).await?;
        let mut replay = Vec::new();
        for (i, p) in positions.iter().enumerate() {
            let p = p.lock().unwrap();
            let at = u64::from_le_bytes(offsets[i * 8..][..8].try_into()?);
            replay.push((p.missing(at)?, p.fin));
        }
        tx.write_all(&[1]).await?;
        ensure!(rx.read_u8().await? == 1, "replacement refused");
        drop(tx);
        drop(rx);
        // The replay window is smaller than the QUIC receive window, so both
        // endpoints can enqueue all replay data before exposing a fresh writer.
        for (sender, (suffix, fin)) in self.tx.iter().zip(replay) {
            let mut s = sender.lock().await;
            if !suffix.is_empty() {
                s.write_all(&suffix).await?
            }
            if fin {
                s.finish()?
            }
        }
        Ok(())
    }
}
type Paths = watch::Receiver<Arc<Physical>>;
async fn upload(
    mut paths: Paths,
    i: usize,
    positions: Positions,
    server: bool,
    mut input: ReadHalf<DuplexStream>,
) -> Result<()> {
    let mut buf = [0; 16384];
    loop {
        let n = input.read(&mut buf).await?;
        let mut start = 0;
        loop {
            let path = paths.borrow_and_update().clone();
            let mut tx = path.tx[i].lock().await;
            if !path.retired.load(Ordering::Acquire) {
                if n == 0 {
                    positions[i].lock().unwrap().fin = true;
                    if tx.finish().is_err() {
                        path.conn.close(4u32.into(), b"FIN interrupted")
                    }
                    return Ok(());
                }
                match tx.write(&buf[start..n]).await {
                    Ok(k) => {
                        positions[i]
                            .lock()
                            .unwrap()
                            .record(&buf[start..start + k], server || i != 0);
                        start += k;
                        if start == n {
                            break;
                        } else {
                            continue;
                        }
                    }
                    Err(quinn::WriteError::Stopped(_)) => bail!("stream stopped"),
                    Err(_) => {}
                }
            }
            drop(tx);
            paths.changed().await?;
        }
    }
}
async fn download(
    mut paths: Paths,
    i: usize,
    positions: Positions,
    mut output: WriteHalf<DuplexStream>,
) -> Result<()> {
    let mut buf = [0; 16384];
    loop {
        let path = paths.borrow_and_update().clone();
        let mut rx = path.rx[i].lock().await;
        if !path.retired.load(Ordering::Acquire) {
            match rx.read(&mut buf).await {
                Ok(Some(n)) => {
                    positions[i].lock().unwrap().read += n as u64;
                    drop(rx);
                    output.write_all(&buf[..n]).await?;
                    continue;
                }
                Ok(None) => {
                    output.shutdown().await?;
                    return Ok(());
                }
                Err(quinn::ReadError::Reset(_)) => bail!("stream reset"),
                Err(_) => {}
            }
        }
        drop(rx);
        paths.changed().await?;
    }
}

struct Owner {
    registry: Registry,
    peer: Pin,
    tx: mpsc::Sender<PathConnection>,
    rx: mpsc::Receiver<PathConnection>,
}
impl Owner {
    async fn publish(&self, key: Token) {
        self.registry
            .lock()
            .await
            .insert(key, (self.peer.clone(), self.tx.clone()));
    }
}
impl Drop for Owner {
    fn drop(&mut self) {
        let registry = self.registry.clone();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            registry
                .lock()
                .await
                .retain(|_, (_, sender)| !sender.same_channel(&tx));
        });
    }
}
enum Role {
    Server(Owner),
    Client(Target, String),
}
async fn issue(path: &mut PathConnection, server: bool) -> Result<Token> {
    let mut key = [0; 32];
    if server {
        key = identity::random()?;
        path.send.write_all(&key).await?
    } else {
        path.recv.read_exact(&mut key).await?
    }
    Ok(key)
}
fn can_retry(e: quinn::ConnectionError) -> bool {
    !matches!(e,quinn::ConnectionError::ApplicationClosed(c) if c.error_code.into_inner()!=4)
}
async fn maintain(
    mut role: Role,
    mut token: Token,
    paths: watch::Sender<Arc<Physical>>,
    positions: Positions,
    updates: watch::Sender<Connection>,
) -> Result<()> {
    let server = matches!(role, Role::Server(_));
    loop {
        let old = paths.borrow().clone();
        let mut candidate = match &mut role {
            Role::Server(owner) => tokio::select! {
            p=owner.rx.recv()=>Some(p.context("listener closed")?),
            e=old.conn.closed()=>{ensure!(can_retry(e),"peer closed");None}
            },
            Role::Client(..) => {
                ensure!(can_retry(old.conn.closed().await), "peer closed");
                None
            }
        };
        let deadline = Instant::now() + Duration::from_secs(if server { 60 } else { 50 });
        loop {
            let mut next = match candidate.take() {
                Some(next) => next,
                None => match &mut role {
                    Role::Server(owner) => tokio::time::timeout_at(deadline, owner.rx.recv())
                        .await?
                        .context("no replacement")?,
                    Role::Client(target, session) => {
                        match tokio::time::timeout_at(deadline, open(target, session)).await? {
                            Ok(mut p) => {
                                let mut msg = vec![2];
                                msg.extend(token);
                                p.send.write_all(&msg).await?;
                                p
                            }
                            Err(e) if unavailable(&e) => {
                                sleep(Duration::from_millis(250)).await;
                                continue;
                            }
                            Err(e) => return Err(e),
                        }
                    }
                },
            };
            ensure!(
                protocol(&next.conn)? == protocol(&old.conn)?
                    && next.conn.max_datagram_size().is_some()
                        == old.conn.max_datagram_size().is_some(),
                "incompatible path"
            );
            let replacement = next.conn.clone();
            let result = timeout(Duration::from_secs(5), async {
                let new_token = issue(&mut next, server).await?;
                let new = Physical::establish(next, server).await?;
                old.freeze().await;
                new.synchronize(&positions).await?;
                Ok::<_, anyhow::Error>((new_token, new))
            })
            .await;
            if let Ok(Ok((new_token, new))) = result {
                token = new_token;
                if let Role::Server(owner) = &role {
                    owner.publish(token).await;
                }
                updates.send_replace(new.conn.clone());
                paths.send_replace(Arc::new(new));
                break;
            }
            if replacement.close_reason().is_none() {
                replacement.close(2u32.into(), b"resume refused");
                bail!("invalid resumption")
            }
            if let Role::Server(owner) = &role {
                owner.publish(token).await
            }
            ensure!(Instant::now() < deadline, "replacement timeout");
            sleep(Duration::from_millis(250)).await;
        }
    }
}

pub struct Wire {
    pub version: u8,
    pub state: bool,
    pub current: watch::Receiver<Connection>,
    lanes: Vec<Option<DuplexStream>>,
    tasks: JoinSet<Result<()>>,
}
impl Drop for Wire {
    fn drop(&mut self) {
        self.current.borrow().close(0u32.into(), b"finished")
    }
}
impl Wire {
    pub fn lane(&mut self, i: usize) -> DuplexStream {
        self.lanes[i].take().unwrap()
    }
    pub async fn finish(&self) {
        let c = self.current.borrow().clone();
        let _ = timeout(Duration::from_secs(15), c.closed()).await;
    }
    pub async fn client(p: PathConnection, t: Target, session: String) -> Result<Self> {
        Self::start(p, Role::Client(t, session)).await
    }
    pub async fn server(p: PathConnection, registry: Registry) -> Result<Self> {
        let (tx, rx) = mpsc::channel(1);
        let peer = identity::peer(&p.conn)?;
        Self::start(
            p,
            Role::Server(Owner {
                registry,
                peer,
                tx,
                rx,
            }),
        )
        .await
    }
    async fn start(mut p: PathConnection, role: Role) -> Result<Self> {
        let server = matches!(role, Role::Server(_));
        let v = version(&p.conn)?;
        let state = v >= 3 && p.conn.max_datagram_size().is_some();
        let (updates, current) = watch::channel(p.conn.clone());
        let mut w = Self {
            version: v,
            state,
            current,
            lanes: vec![],
            tasks: JoinSet::new(),
        };
        let mut ends = Vec::new();
        for _ in 0..=LANES {
            let (a, b) = duplex(128 << 10);
            w.lanes.push(Some(a));
            ends.push(b)
        }
        if v < 4 {
            let PathConnection {
                conn,
                mut send,
                mut recv,
            } = p;
            let (mut rd, mut wr) = tokio::io::split(ends.remove(0));
            w.tasks.spawn(async move {
                tokio::io::copy(&mut rd, &mut send).await?;
                send.finish()?;
                Ok(())
            });
            w.tasks.spawn(async move {
                tokio::io::copy(&mut recv, &mut wr).await?;
                wr.shutdown().await?;
                Ok(())
            });
            let n = if state { 1 } else { 0 };
            let mut senders = Vec::new();
            let mut readers = Vec::new();
            for (j, pipe) in ends.into_iter().enumerate() {
                let (a, b) = tokio::io::split(pipe);
                if server || j < n {
                    senders.push(a)
                }
                if !server || j < n {
                    readers.push(b)
                }
            }
            for mut rd in senders {
                let mut tx = conn.open_uni().await?;
                w.tasks.spawn(async move {
                    tokio::io::copy(&mut rd, &mut tx).await?;
                    tx.finish()?;
                    Ok(())
                });
            }
            w.tasks.spawn(async move {
                let mut reads = JoinSet::new();
                for mut wr in readers {
                    let mut rx = conn.accept_uni().await?;
                    reads.spawn(async move { tokio::io::copy(&mut rx, &mut wr).await });
                }
                while let Some(r) = reads.join_next().await {
                    r??;
                }
                Ok(())
            });
            return Ok(w);
        }
        let (key, path) = timeout(Duration::from_secs(5), async {
            let key = issue(&mut p, server).await?;
            if let Role::Server(owner) = &role {
                owner.publish(key).await;
            }
            Ok::<_, anyhow::Error>((key, Physical::establish(p, server).await?))
        })
        .await??;
        let tx_count = path.tx.len();
        let rx_count = path.rx.len();
        let (publisher, paths) = watch::channel(Arc::new(path));
        let positions = Positions::default();
        for (i, pipe) in ends.into_iter().enumerate() {
            let (rd, wr) = tokio::io::split(pipe);
            if i < tx_count {
                w.tasks
                    .spawn(upload(paths.clone(), i, positions.clone(), server, rd));
            }
            if i < rx_count {
                w.tasks
                    .spawn(download(paths.clone(), i, positions.clone(), wr));
            }
        }
        w.tasks
            .spawn(maintain(role, key, publisher, positions, updates));
        Ok(w)
    }
    pub async fn stopped(&mut self) -> Result<()> {
        while let Some(task) = self.tasks.join_next().await {
            task??
        }
        // A clean transport FIN still has to drain through the local writer.
        std::future::pending().await
    }
}
#[test]
fn no_replaying_input() {
    let mut pos = Position::default();
    pos.record(b"abc", false);
    assert!(pos.missing(2).is_err());
    assert!(pos.missing(3).unwrap().is_empty());
    pos.record(&vec![42; WINDOW + 1], true);
    assert!(pos.missing(3).is_err());
    assert_eq!(pos.missing(4).unwrap().len(), WINDOW)
}

#[tokio::test]
async fn replacement_preserves_logical_streams() -> Result<()> {
    use std::fs;
    // Create two local identities and force a replacement while the logical
    // stdin and output readers are alive. No hc process or user keys involved.
    let tmp = env::temp_dir().join(format!(
        "reflex-link-{:x}",
        u64::from_le_bytes(identity::random()?[..8].try_into()?)
    ));
    let server = tmp.join("server");
    let client = tmp.join("client");
    let s = identity::init(&server)?;
    let c = identity::init(&client)?;
    identity::allow(&server, "client", &c, None)?;
    let (cfg, pins) = identity::server(&server, None)?;
    let ep = Endpoint::server(cfg, "127.0.0.1:0".parse()?)?;
    identity::pair(&client, "server", &ep.local_addr()?.to_string(), Some(&s))?;
    let target = identity::target(&client, "server", false)?;
    fs::remove_dir_all(tmp)?;
    let registry = Registry::default();
    let remote = async {
        let (conn, _) = accept(ep.accept().await.unwrap(), &pins).await?;
        let (send, mut recv) = conn.accept_bi().await?;
        assert_eq!(recv.read_u8().await?, 1);
        let mut w = Wire::server(PathConnection { conn, send, recv }, registry.clone()).await?;
        let mut input = w.lane(0);
        let mut output = w.lane(2);
        assert_eq!(input.read_u8().await?, 42);
        output.write_u8(17).await?;
        let (conn, _) = accept(ep.accept().await.unwrap(), &pins).await?;
        let (mut send, mut recv) = conn.accept_bi().await?;
        assert_eq!(recv.read_u8().await?, 0);
        send.write_all(b"READY").await?;
        assert_eq!(recv.read_u8().await?, 2);
        let mut token = [0; 32];
        recv.read_exact(&mut token).await?;
        let mut changes = w.current.clone();
        claim(&registry, token, PathConnection { conn, send, recv }).await?;
        tokio::select! {
        r=w.stopped()=>r?,
        r=changes.changed()=>r?,
        }
        assert_eq!(input.read_u8().await?, 43);
        output.write_all(b"ok").await?;
        assert_eq!(input.read_u8().await?, 44);
        Ok::<_, anyhow::Error>(())
    };
    let local = async {
        let conn = connect(&target, Instant::now() + Duration::from_secs(2)).await?;
        let (mut send, recv) = conn.open_bi().await?;
        send.write_u8(1).await?;
        let mut w =
            Wire::client(PathConnection { conn, send, recv }, target, String::new()).await?;
        let mut input = w.lane(0);
        let mut output = w.lane(2);
        input.write_u8(42).await?;
        assert_eq!(output.read_u8().await?, 17);
        let mut changes = w.current.clone();
        changes
            .borrow_and_update()
            .close(4u32.into(), b"simulate replacement");
        tokio::select! {r=w.stopped()=>r?,r=changes.changed()=>r?}
        input.write_u8(43).await?;
        let mut data = [0; 2];
        output.read_exact(&mut data).await?;
        assert_eq!(data, *b"ok");
        input.write_u8(44).await?;
        let conn = w.current.borrow().clone();
        conn.closed().await;
        Ok::<_, anyhow::Error>(())
    };
    timeout(Duration::from_secs(10), async {
        tokio::try_join!(remote, local)
    })
    .await??;
    Ok(())
}
