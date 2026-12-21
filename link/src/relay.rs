//! A two-peer authenticated datagram rendezvous. The relay never learns the
//! inner session keys or accepts an arbitrary destination.
use super::*;
use std::{
    collections::HashMap,
    sync::atomic::{AtomicU32, Ordering},
};
use tokio::net::UdpSocket;
pub async fn serve(dir: &Path, addr: &str, left: &str, right: &str) -> Result<()> {
    let (cfg, pins) = identity::server(dir, Some((left, right)))?;
    let ep = Endpoint::server(cfg, explicit(addr)?)?;
    eprintln!("Reflex relay listening {}", ep.local_addr()?);
    let slots: Arc<Mutex<[Option<Connection>; 2]>> = Arc::default();
    let mut tasks = JoinSet::new();
    loop {
        tokio::select! {
        Some(incoming)=ep.accept()=>{
        if tasks.len()>32{incoming.refuse();continue}
        let slots=slots.clone();let pins=pins.clone();
        tasks.spawn(async move{
        let Ok((conn,i))=accept(incoming,&pins).await else{return};
        if let Some(old)=slots.lock().await[i].replace(conn.clone()){old.close(0u32.into(),b"replaced")}
        while let Ok(data)=conn.read_datagram().await{
        let slots=slots.lock().await;
        if slots[i].as_ref().is_none_or(|c|c.stable_id()!=conn.stable_id()){return}
        if let Some(peer)=&slots[1-i]{
        if data.len()<=1008&&peer.send_datagram(data).is_err(){peer.close(2u32.into(),b"datagram failed")}
        }
        }
        let mut slots=slots.lock().await;
        if slots[i].as_ref().is_some_and(|c|c.stable_id()==conn.stable_id()){slots[i]=None}
        });
        },
        Some(_)=tasks.join_next()=>{}
        }
    }
}
type Slot = (u32, u16, u8, Bytes);
#[derive(Default)]
struct Fragments(HashMap<u32, Slot>);
impl Fragments {
    fn join(&mut self, p: Bytes) -> Option<(u16, Bytes)> {
        if !(8..=1007).contains(&p.len()) {
            return None;
        }
        let port = u16::from_le_bytes(p[..2].try_into().ok()?);
        let key = u32::from_le_bytes(p[2..6].try_into().ok()?);
        if port == 0 || p[6] > 2 {
            return None;
        }
        if p[6] == 0 {
            return Some((port, p.slice(7..)));
        }
        let slot = key % 128;
        if let Some((other, peer, kind, body)) = self.0.remove(&slot) {
            if key == other && p[6] != kind {
                if peer != port {
                    return None;
                }
                let joined = if kind == 1 {
                    [body.as_ref(), &p[7..]].concat()
                } else {
                    [&p[7..], body.as_ref()].concat()
                };
                return Some((port, joined.into()));
            }
        }
        self.0.insert(slot, (key, port, p[6], p.slice(7..)));
        None
    }
}
#[derive(Clone)]
struct Tunnel {
    conn: Connection,
    seq: Arc<AtomicU32>,
}
impl Tunnel {
    fn send(&self, port: u16, data: &[u8]) -> Result<()> {
        if data.is_empty() || data.len() > 2000 {
            return Ok(());
        }
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let part = |kind: u8, body: &[u8]| {
            let mut packet = Vec::with_capacity(body.len() + 7);
            packet.extend(port.to_le_bytes());
            packet.extend(id.to_le_bytes());
            packet.push(kind);
            packet.extend(body);
            self.conn.send_datagram(packet.into())
        };
        if data.len() <= 1000 {
            part(0, data)?
        } else {
            let (a, b) = data.split_at(data.len() / 2);
            part(1, a)?;
            part(2, b)?
        }
        Ok(())
    }
}
pub async fn path(dir: &Path, name: &str, listen: bool, port: u16) -> Result<()> {
    ensure!(port >= 1024, "invalid path port");
    let target = identity::target(dir, name, true)?;
    let conn = connect(&target, Instant::now() + Duration::from_secs(5)).await?;
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let tunnel = Tunnel {
        conn: conn.clone(),
        seq: Arc::default(),
    };
    let mut parts = Fragments::default();
    if listen {
        let sock = UdpSocket::bind(addr).await?;
        let mut clients = HashMap::<u16, Instant>::new();
        let mut buf = [0; 2048];
        eprintln!("Reflex path ready {addr}");
        loop {
            tokio::select! {
            r=sock.recv_from(&mut buf)=>{
            let(n,from)=r?;
            if from.ip()!=addr.ip()||from.port()==port{continue}
            clients.retain(|_,at|at.elapsed()<Duration::from_secs(20));
            clients.insert(from.port(),Instant::now());tunnel.send(from.port(),&buf[..n])?
            },
            r=conn.read_datagram()=>{
            let Some((port,data))=parts.join(r?)else{continue};
            if clients.get(&port).is_some_and(|at|at.elapsed()<Duration::from_secs(20)){
            sock.send_to(&data,SocketAddr::new(addr.ip(),port)).await?;
            }
            }
            }
        }
    }
    let mut sockets = HashMap::<u16, Arc<UdpSocket>>::new();
    let mut workers = JoinSet::new();
    eprintln!("Reflex path ready {addr}");
    loop {
        tokio::select! {
        Some(r)=workers.join_next()=>{sockets.remove(&r?);},
        r=conn.read_datagram()=>{
        let Some((key,data))=parts.join(r?)else{continue};
        if !sockets.contains_key(&key){
        if sockets.len()>=32{continue}
        let udp=Arc::new(UdpSocket::bind("127.0.0.1:0").await?);udp.connect(addr).await?;
        sockets.insert(key,udp.clone());
        let tunnel=tunnel.clone();
        workers.spawn(async move{
        let mut buf=[0;2048];
        while let Ok(Ok(n))=timeout(Duration::from_secs(30),udp.recv(&mut buf)).await{
        if tunnel.send(key,&buf[..n]).is_err(){break}
        }
        key
        });
        }
        sockets[&key].send(&data).await?;
        }
        }
    }
}
#[test]
fn fragmented() {
    let mut f = Fragments::default();
    let part = |port: u8, k: u8, kind: u8, v: u8| Bytes::from(vec![port, 0, k, 0, 0, 0, kind, v]);
    assert!(f.join(part(1, 1, 2, 9)).is_none());
    assert_eq!(
        f.join(part(1, 1, 1, 8)),
        Some((1, Bytes::from_static(&[8, 9])))
    );
    assert!(f.join(part(2, 1, 1, 8)).is_none());
    assert!(f.join(part(3, 1, 2, 9)).is_none());
    assert_eq!(f.join(part(4, 3, 0, 7)).unwrap().0, 4);
}
