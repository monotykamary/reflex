//! Pinned hc transport. Pairing never grants an arbitrary command on the server.
use anyhow::{anyhow, bail, ensure, Context, Result};
use bytes::Bytes;
use futures_util::{stream::FuturesUnordered, StreamExt};
use quinn::{Connection, Endpoint, RecvStream, SendStream};
use std::{
    env,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{mpsc, Mutex},
    task::JoinSet,
    time::{sleep, timeout, Instant},
};
mod codec;
mod frames;
mod identity;
mod paint;
mod relay;
mod resources;
mod wire;
use identity::{Pin, Target};
const LANES: usize = 8;
const USAGE:&str="usage: reflex-link init | allow NAME CLIENT_CERT | invite NAME CLIENT_CERT HOST:PORT[,HOST:PORT] | pair TARGET INVITE | pair TARGET HOST:PORT SERVER_CERT | serve IP:PORT [SESSION] | dial TARGET [SESSION] | probe TARGET [SESSION] | relay IP:PORT LEFT RIGHT | path RELAY listen|forward PORT";
fn enabled(key: &str) -> bool {
    env::var(key).as_deref() == Ok("1")
}
fn explicit(addr: &str) -> Result<SocketAddr> {
    let a: SocketAddr = addr.parse().context("use an explicit IP:port")?;
    ensure!(
        !a.ip().is_unspecified() && !a.ip().is_multicast(),
        "use an explicit IP:port"
    );
    Ok(a)
}
fn candidates(raw: &str) -> Result<Vec<String>> {
    let mut out = vec![];
    for addr in raw.split(',') {
        let (host, port) = addr.rsplit_once(':').context("missing port")?;
        ensure!(
            out.len() < 4 && port.parse::<u16>()? > 0,
            "invalid link endpoint"
        );
        if let Ok(a) = addr.parse::<SocketAddr>() {
            ensure!(
                !a.ip().is_unspecified() && !a.ip().is_multicast(),
                "invalid route"
            )
        } else {
            ensure!(
                identity::valid(host) && !host.contains('@'),
                "invalid hostname"
            )
        }
        out.push(addr.into());
    }
    Ok(out)
}
fn protocol(c: &Connection) -> Result<String> {
    let d = c
        .handshake_data()
        .and_then(|d| d.downcast::<quinn::crypto::rustls::HandshakeData>().ok())
        .context("missing handshake")?;
    Ok(String::from_utf8(d.protocol.context("missing ALPN")?)?)
}
fn version(c: &Connection) -> Result<u8> {
    let v = protocol(c)?
        .strip_prefix("reflex-hc/")
        .context("not hc")?
        .parse::<u8>()?;
    ensure!((1..=6).contains(&v), "unsupported protocol");
    Ok(v)
}
#[derive(Debug)]
struct Unavailable;
impl std::fmt::Display for Unavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "direct link unavailable before commit")
    }
}
impl std::error::Error for Unavailable {}
fn unavailable(err: &anyhow::Error) -> bool {
    err.is::<Unavailable>()||err.is::<tokio::time::error::Elapsed>()||err.downcast_ref::<std::io::Error>().is_some_and(|e|matches!(e.kind(),std::io::ErrorKind::ConnectionRefused|std::io::ErrorKind::NetworkUnreachable|std::io::ErrorKind::HostUnreachable|std::io::ErrorKind::TimedOut))||
 err.downcast_ref::<quinn::ConnectionError>().is_some_and(|e|matches!(e,quinn::ConnectionError::TimedOut)||matches!(e,quinn::ConnectionError::ApplicationClosed(c) if c.error_code.into_inner()==1))
}
fn precommit(e: anyhow::Error) -> anyhow::Error {
    if unavailable(&e) {
        Unavailable.into()
    } else {
        e
    }
}
async fn attempt(t: &Target, addr: &str, index: usize) -> Result<Connection> {
    sleep(Duration::from_millis(125 * index as u64)).await;
    let ips: Vec<_> = tokio::net::lookup_host(addr)
        .await
        .map_err(|_| Unavailable)?
        .take(16)
        .collect();
    for (i, addr) in ips.iter().copied().enumerate() {
        ensure!(
            !addr.ip().is_unspecified() && !addr.ip().is_multicast(),
            "invalid resolved address"
        );
        let ep = Endpoint::client(
            if addr.is_ipv4() {
                "0.0.0.0:0"
            } else {
                "[::]:0"
            }
            .parse()?,
        )?;
        let connecting = ep.connect_with(t.config.clone(), addr, "reflex.invalid")?;
        let result = if i == 0 && ips.len() > 1 {
            match timeout(Duration::from_millis(650), connecting).await {
                Ok(res) => res,
                Err(_) => continue,
            }
        } else {
            connecting.await
        };
        match result {
            Ok(c) => {
                ensure!(
                    identity::peer(&c)? == t.pin,
                    "unexpected server certificate"
                );
                return Ok(c);
            }
            Err(e) if matches!(e, quinn::ConnectionError::TimedOut) => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(Unavailable.into())
}
async fn connect(t: &Target, deadline: Instant) -> Result<Connection> {
    let mut race: FuturesUnordered<_> = t
        .routes
        .iter()
        .enumerate()
        .map(|(i, a)| attempt(t, a, i))
        .collect();
    let mut failure = Unavailable.into();
    while let Ok(Some(r)) = tokio::time::timeout_at(deadline, race.next()).await {
        match r {
            Ok(c) => return Ok(c),
            Err(e) if !unavailable(&e) => failure = e,
            _ => (),
        }
    }
    Err(failure)
}
struct PathConnection {
    conn: Connection,
    send: SendStream,
    recv: RecvStream,
}
async fn open(target: &Target, session: &str) -> Result<PathConnection> {
    let deadline = Instant::now() + Duration::from_millis(1800);
    let conn = connect(target, deadline).await?;
    let (send, recv) = tokio::time::timeout_at(deadline, async {
        let (mut send, mut recv) = conn.open_bi().await?;
        let mut hello = vec![session.len() as u8];
        hello.extend(session.as_bytes());
        send.write_all(&hello).await?;
        let mut ready = [0; 5];
        if let Err(err) = recv.read_exact(&mut ready).await {
            if let Some(why) = conn.close_reason() {
                return Err(why.into());
            }
            return Err(err.into());
        }
        ensure!(&ready == b"READY", "server rejected session");
        Ok::<_, anyhow::Error>((send, recv))
    })
    .await??;
    Ok(PathConnection { conn, send, recv })
}
async fn dial(target: Target, session: String, probe: bool) -> Result<()> {
    let mut initial = open(&target, &session).await.map_err(precommit)?;
    if probe {
        println!("{} ready", protocol(&initial.conn)?);
        return Ok(());
    }
    // Once commit may have reached the peer, never signal fallback.
    initial.send.write_all(&[1]).await?;
    let wire = wire::Wire::client(initial, target, session).await?;
    frames::receive(wire).await
}
async fn accept(incoming: quinn::Incoming, pins: &[Pin]) -> Result<(Connection, usize)> {
    let conn = timeout(Duration::from_secs(3), incoming).await??;
    let id = identity::peer(&conn)?;
    let index = pins
        .iter()
        .position(|p| p == &id)
        .context("untrusted certificate")?;
    Ok((conn, index))
}
async fn handle(
    conn: Connection,
    session: &str,
    bin: &Path,
    registry: wire::Registry,
    slots: Arc<tokio::sync::Semaphore>,
) -> Result<()> {
    let Ok(_slot) = slots.try_acquire_owned() else {
        conn.close(1u32.into(), b"busy");
        return Ok(());
    };
    let (send, recv, commit) = timeout(Duration::from_secs(5), async {
        let (mut send, mut recv) = conn.accept_bi().await?;
        let len = recv.read_u8().await?;
        let mut name = vec![0; len as usize];
        recv.read_exact(&mut name).await?;
        if session.as_bytes() != name {
            conn.close(3u32.into(), b"wrong session");
            bail!("wrong session")
        }
        send.write_all(b"READY").await?;
        let commit = recv.read_u8().await?;
        Ok::<_, anyhow::Error>((send, recv, commit))
    })
    .await??;
    let mut path = PathConnection { conn, send, recv };
    if commit == 2 && version(&path.conn)? >= 4 {
        let mut token = [0; 32];
        timeout(Duration::from_secs(5), path.recv.read_exact(&mut token)).await??;
        return wire::claim(&registry, token, path).await;
    }
    ensure!(commit == 1, "missing commitment");
    let mut wire = wire::Wire::server(path, registry).await?;
    let mut cmd = tokio::process::Command::new(bin);
    cmd.arg("connect");
    if !session.is_empty() {
        cmd.args(["--session", session]);
    }
    use std::process::Stdio;
    let mut child = cmd
        .env_remove("HC_SESSION")
        .env_remove("HC_SOCKET")
        .env_remove("HC_TERMINAL_ID")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()?;
    let input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    frames::send(&mut wire, input, output).await?;
    ensure!(child.wait().await?.success(), "hc ended");
    wire.finish().await;
    Ok(())
}
async fn serve(dir: &Path, addr: &str, session: &str) -> Result<()> {
    let path = env::var_os("PATH").unwrap_or_default();
    let bin = ["herdr-core", "hc"]
        .iter()
        .find_map(|name| {
            env::split_paths(&path)
                .map(|d| d.join(name))
                .find(|p| p.is_file())
        })
        .context("install herdr-core or hc")?;
    let (conf, pins) = identity::server(dir, None)?;
    let ep = Endpoint::server(conf, explicit(addr)?)?;
    eprintln!("reflex-link listening {}", ep.local_addr()?);
    let slots = Arc::new(tokio::sync::Semaphore::new(32));
    let mut tasks = JoinSet::new();
    let registry = wire::Registry::default();
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    loop {
        tokio::select! {
        _=term.recv()=>break,
        _=tokio::signal::ctrl_c()=>break,
        Some(_)=tasks.join_next()=>{},
        Some(incoming)=ep.accept()=>{
        if tasks.len()>=96{incoming.refuse();continue}
        let (pins,session,bin,registry,slots)=(pins.clone(),session.to_string(),bin.clone(),registry.clone(),slots.clone());
        tasks.spawn(async move{
        if let Ok((conn,_))=accept(incoming,&pins).await{
        let _=handle(conn,&session,&bin,registry,slots).await;
        }
        });
        }
        }
    }
    ep.close(0u32.into(), b"shutdown");
    tasks.shutdown().await;
    Ok(())
}
async fn run() -> Result<()> {
    let dir = env::var_os("REFLEX_LINK_DIR")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or(
            PathBuf::from(env::var_os("HOME").context("missing home")?).join(".reflex/link"),
        );
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["init"] => println!("{}", identity::init(&dir)?),
        ["allow", name, cert] => identity::allow(&dir, name, cert, None)?,
        ["invite", name, cert, addr] => identity::allow(&dir, name, cert, Some(addr))?,
        ["pair", name, invite] => identity::pair(&dir, name, invite, None)?,
        ["pair", name, addr, cert] => identity::pair(&dir, name, addr, Some(cert))?,
        ["serve" | "dial" | "probe", name, rest @ ..]
            if rest.is_empty() || rest.len() == 1 && identity::valid(rest[0]) =>
        {
            let session = rest.first().copied().unwrap_or("");
            if args[0] == "serve" {
                serve(&dir, name, session).await?
            } else {
                dial(
                    identity::target(&dir, name, false)?,
                    session.into(),
                    args[0] == "probe",
                )
                .await?
            }
        }
        ["relay", addr, left, right] => relay::serve(&dir, addr, left, right).await?,
        ["path", name, mode, port] if matches!(*mode, "listen" | "forward") => {
            relay::path(&dir, name, *mode == "listen", port.parse()?).await?
        }
        _ => bail!(USAGE),
    }
    Ok(())
}
fn main() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("runtime");
    let result = runtime.block_on(run());
    runtime.shutdown_background();
    if let Err(e) = result {
        eprintln!("reflex-link: {e:#}");
        std::process::exit(if e.is::<Unavailable>() { 75 } else { 1 })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routes() {
        assert!(candidates("localhost:1,[::1]:6000").is_ok());
        for bad in [
            "name",
            "bad name:1",
            "0.0.0.0:4",
            "[::]:80",
            "239.1.2.3:1",
            "host:0",
            "a:1,b:2,c:3,d:4,e:5",
        ] {
            assert!(candidates(bad).is_err())
        }
    }
}
