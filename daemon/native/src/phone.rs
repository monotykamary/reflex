use super::*;
use axum::extract::ws::{CloseFrame, Message, WebSocket};
use futures_util::SinkExt;
use tokio::{
    sync::oneshot,
    time::{timeout, Instant},
};

#[derive(Default)]
pub struct Relay {
    waiting: Mutex<HashMap<String, oneshot::Sender<(WebSocket, bool)>>>,
    misses: Mutex<Vec<Instant>>,
}
fn ticket(code: &str, prefix: &str) -> bool {
    code.strip_prefix(prefix)
        .is_some_and(|s| s.len() == 32 && s.bytes().all(|x| x.is_ascii_hexdigit()))
}
async fn reject(ws: &mut WebSocket) {
    let _ = ws
        .send(Message::Close(Some(CloseFrame {
            code: 4001,
            reason: "Phone session ended".into(),
        })))
        .await;
}
impl Relay {
    async fn wait(
        &self,
        ws: &mut WebSocket,
        code: &str,
        seconds: u64,
    ) -> Option<(WebSocket, bool)> {
        let (tx, rx) = oneshot::channel();
        {
            let mut map = self.waiting.lock().await;
            if map.len() >= 512 || map.contains_key(code) {
                return None;
            }
            map.insert(code.into(), tx);
        }
        let result = tokio::select! {pair=rx=>pair.ok(),_=tokio::time::sleep(Duration::from_secs(seconds))=>None,_=ws.recv()=>None};
        let mut map = self.waiting.lock().await;
        if map.get(code).is_some_and(|v| v.is_closed()) {
            map.remove(code);
        }
        result
    }
    pub async fn connect(&self, source: bool, mut ws: WebSocket) {
        let Ok(Some(Ok(Message::Text(raw)))) = timeout(Duration::from_secs(10), ws.recv()).await
        else {
            return;
        };
        let browser = !source && raw.starts_with("browser:");
        let code = if browser { &raw[8..] } else { &raw };
        let pin = code.len() == 8 && code.bytes().all(|b| b.is_ascii_digit());
        let (mut phone, mut viewer, browser) = if !source && code == "qr" {
            let id = format!("reflex-mirror:{}", auth::random());
            if ws
                .send(Message::Text(
                    json!({"t":"invite","ticket":id}).to_string().into(),
                ))
                .await
                .is_err()
            {
                return;
            }
            let Some((p, _)) = self.wait(&mut ws, &id, 120).await else {
                return reject(&mut ws).await;
            };
            (p, ws, browser)
        } else if source && pin {
            let Some((v, b)) = self.wait(&mut ws, code, 120).await else {
                return reject(&mut ws).await;
            };
            (ws, v, b)
        } else {
            if pin && !source {
                let mut failed = self.misses.lock().await;
                failed.retain(|t| t.elapsed() < Duration::from_secs(60));
                if failed.len() >= 20 {
                    drop(failed);
                    return reject(&mut ws).await;
                }
                let sender = self.waiting.lock().await.remove(code);
                if let Some(tx) = sender {
                    let _ = tx.send((ws, browser));
                    return;
                }
                failed.push(Instant::now());
            } else if (source && ticket(code, "reflex-mirror:"))
                || (!source && !browser && ticket(code, "reflex-view:"))
            {
                if let Some(tx) = self.waiting.lock().await.remove(code) {
                    let _ = tx.send((ws, false));
                    return;
                }
            }
            return reject(&mut ws).await;
        };
        if browser {
            let id = format!("reflex-view:{}", auth::random());
            if viewer
                .send(Message::Text(
                    json!({"t":"handoff","ticket":id}).to_string().into(),
                ))
                .await
                .is_err()
            {
                return;
            }
            let _ = viewer.close().await;
            let Some((v, _)) = self.wait(&mut phone, &id, 30).await else {
                return reject(&mut phone).await;
            };
            viewer = v;
        }
        if phone.send(Message::Text("joined".into())).await.is_err() {
            return;
        }
        loop {
            let (msg, dest) = tokio::select! {
            v=phone.recv()=>match v{
            Some(Ok(Message::Binary(b))) if b.len()<=4_000_000&&matches!(b.first(),Some(1|2))=>(Message::Binary(b),&mut viewer),
            Some(Ok(Message::Text(s))) if s.len()<=4096=>(Message::Text(s),&mut viewer),
            Some(Ok(Message::Ping(_)|Message::Pong(_)))=>continue,_=>break},
            v=viewer.recv()=>match v{
            Some(Ok(Message::Text(s))) if s.len()<=4096=>(Message::Text(s),&mut phone),
            Some(Ok(Message::Ping(_)|Message::Pong(_)))=>continue,_=>break}};
            if !matches!(
                timeout(Duration::from_secs(2), dest.send(msg)).await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
        let _ = tokio::join!(reject(&mut phone), reject(&mut viewer));
    }
}
