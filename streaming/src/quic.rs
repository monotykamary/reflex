// Dedicated HTTP/3 WebTransport sessions relay a single-use ticket to the
// loopback daemon. The browser never sees the daemon authorization token.
use anyhow::{bail, ensure, Context, Result};
use futures_util::{SinkExt, StreamExt};
use std::{env, sync::Arc, time::Duration};
use tokio::time::timeout;
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};
use wtransport::{
    endpoint::IncomingSession, Connection, Endpoint, Identity, RecvStream, ServerConfig,
};
type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;
struct Config {
    origin: String,
    port: u16,
    auth: String,
}
struct Lane {
    connection: Connection,
    ws: Socket,
    reader: RecvStream,
    primary: bool,
}

async fn open(incoming: IncomingSession, cfg: Arc<Config>) -> Result<Lane> {
    let req = incoming.await?;
    if req.origin() != Some(cfg.origin.as_str()) || !matches!(req.path(), "/term" | "/paint") {
        req.forbidden().await;
        bail!("unexpected origin or endpoint")
    }
    let primary = req.path() == "/term";
    let connection = req.accept().await?;
    let mut reader = connection.accept_uni().await?;
    let mut id = [0; 36];
    reader.read_exact(&mut id).await?;
    ensure!(
        id.iter()
            .all(|c| c.is_ascii_digit() || matches!(*c, b'a'..=b'f' | b'-')),
        "invalid ticket"
    );
    let ticket = std::str::from_utf8(&id)?;
    if !primary {
        ensure!(
            reader.read(&mut [0]).await?.is_none(),
            "unexpected observer input"
        )
    }
    let url = format!(
        "ws://127.0.0.1:{}/ws/term{}",
        cfg.port,
        if primary { "" } else { "?paint=1" }
    );
    let mut request = url.into_client_request()?;
    request
        .headers_mut()
        .insert("authorization", cfg.auth.parse()?);
    if primary {
        request
            .headers_mut()
            .insert("x-reflex-ticket", ticket.parse()?);
    }
    let config = WebSocketConfig::default()
        .max_message_size(Some(8 << 20))
        .max_frame_size(Some(8 << 20));
    let (mut ws, _) = timeout(
        Duration::from_secs(3),
        connect_async_with_config(request, Some(config), true),
    )
    .await??;
    if !primary {
        ws.send(Message::Text(format!("h3:{ticket}").into()))
            .await?
    }
    Ok(Lane {
        connection,
        ws,
        reader,
        primary,
    })
}
async fn observer(conn: &Connection, mut ws: Socket) -> Result<()> {
    while let Some(message) = ws.next().await {
        let msg = message?;
        if !msg.is_binary() && !msg.is_text() {
            continue;
        }
        let payload = msg.into_data();
        if payload.len() <= 1000 && conn.send_datagram(&payload).is_ok() {
            continue;
        }
        if !payload.is_empty() {
            let mut stream = conn.open_uni().await?.await?;
            stream.write_all(&payload).await?;
            stream.finish().await?;
        }
    }
    Ok(())
}
enum Input {
    Credit,
    Heartbeat,
    Text(String),
}
fn parse(data: &mut Vec<u8>, outstanding: &mut usize) -> Result<Option<Input>> {
    if data.len() < 4 {
        return Ok(None);
    }
    let n = u32::from_be_bytes(data[..4].try_into()?);
    let (consumed, action) = match n {
        u32::MAX => {
            ensure!(*outstanding > 0, "invalid credit");
            *outstanding -= 1;
            (4, Input::Credit)
        }
        0 => (4, Input::Heartbeat),
        n => {
            ensure!(n <= 1 << 20, "oversized input");
            let end = n as usize + 4;
            if data.len() < end {
                return Ok(None);
            }
            (
                end,
                Input::Text(std::str::from_utf8(&data[4..end])?.to_owned()),
            )
        }
    };
    data.drain(..consumed);
    Ok(Some(action))
}
async fn primary(conn: &Connection, mut ws: Socket, mut reader: RecvStream) -> Result<()> {
    let mut output = conn.open_uni().await?.await?;
    output.write_all(b"R").await?;
    let mut data = Vec::new();
    let mut outstanding = 0;
    let mut buf = [0u8; 16384];
    loop {
        tokio::select! {
           input=reader.read(&mut buf)=>{
              let n=input?.context("EOF")?;
              data.extend_from_slice(&buf[..n]);
              ensure!(data.len()<=2<<20,"too much pending input");
              while let Some(action)=parse(&mut data,&mut outstanding)?{
                match action{
                  Input::Credit=>{},
                  Input::Heartbeat=>output.write_all(&[0;4]).await?,
                  Input::Text(text)=>ws.send(Message::Text(text.into())).await?,
                }
              }
           }
           msg=ws.next(),if outstanding<8=>{
               let Some(msg)=msg else{return Ok(())};
               let msg=msg?;
               if msg.is_close(){return Ok(())}
               if !msg.is_binary()&&(!msg.is_text()||msg.is_empty()){continue}
               let length=(msg.len()as u32)|((msg.is_binary()as u32)<<31);
               output.write_all(&length.to_be_bytes()).await?;
               output.write_all(&msg.into_data()).await?;
               outstanding+=1;
           }
        }
    }
}
async fn serve(incoming: IncomingSession, cfg: Arc<Config>) -> Result<()> {
    let Lane {
        connection,
        ws,
        reader,
        primary: term,
    } = timeout(Duration::from_secs(10), open(incoming, cfg)).await??;
    tokio::select! {
      _=connection.closed()=>Ok(()),
      _=connection.accept_uni()=>bail!("duplicate binding"),
      _=connection.accept_bi()=>bail!("unexpected bidirectional stream"),
      r=async{if term{primary(&connection,ws,reader).await}else{observer(&connection,ws).await}}=>r
    }
}
#[tokio::main(flavor = "current_thread")]
pub async fn run(args: &[String]) -> Result<()> {
    let mut bind = "127.0.0.1".to_string();
    let mut port = 47824u16;
    let mut local = 47823u16;
    let mut origin = String::new();
    let mut key = String::new();
    let mut cert = String::new();
    let mut iter = args.iter();
    while let Some(k) = iter.next() {
        let value = iter.next().context("missing flag value")?;
        match k.as_str() {
            "--bind" => bind = value.clone(),
            "--port" => port = value.parse()?,
            "--local-port" => local = value.parse()?,
            "--origin" => origin = value.trim_end_matches('/').to_owned(),
            "--key" => key = value.clone(),
            "--cert" => cert = value.clone(),
            _ => bail!("unknown flag {k}"),
        }
    }
    let token = env::var("REFLEX_TOKEN")?;
    ensure!(
        !origin.is_empty() && !token.is_empty(),
        "missing origin or token"
    );
    let cfg = Arc::new(Config {
        origin,
        port: local,
        auth: format!("Bearer {token}"),
    });
    let identity = Identity::load_pemfiles(cert, key).await?;
    let config = ServerConfig::builder()
        .with_bind_address((bind.parse::<std::net::IpAddr>()?, port).into())
        .with_identity(identity)
        .max_idle_timeout(Some(Duration::from_secs(60)))?
        .build();
    let endpoint = Endpoint::server(config)?;
    println!("Reflex QUIC ready");
    loop {
        let incoming = endpoint.accept().await;
        let cfg = cfg.clone();
        tokio::spawn(async move {
            if let Err(e) = serve(incoming, cfg).await {
                eprintln!("WebTransport: {e}")
            }
        });
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credit_input() -> Result<()> {
        let mut bytes = vec![255; 8];
        bytes.extend(3u32.to_be_bytes());
        bytes.extend(b"key");
        let mut pending = 2;
        assert!(matches!(
            parse(&mut bytes, &mut pending)?,
            Some(Input::Credit)
        ));
        assert!(matches!(
            parse(&mut bytes, &mut pending)?,
            Some(Input::Credit)
        ));
        assert!(matches!(parse(&mut bytes,&mut pending)?,Some(Input::Text(s)) if s=="key"));
        assert!(bytes.is_empty());
        assert_eq!(pending, 0);
        assert!(parse(&mut vec![255; 4], &mut pending).is_err());
        Ok(())
    }
}
