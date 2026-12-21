//! Legacy Herdr sessions remain addressable after adopting herdr-core.
use super::*;
use axum::extract::ws::{Message, WebSocket};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::process::Stdio;
use stream::{json_send, size};
use tokio::process::Command;

fn command(socket: &str, id: &str, verb: &str, dims: (u16, u16)) -> Result<Command> {
    ensure!(
        !id.starts_with('-') && !id.contains('/'),
        "invalid legacy pane"
    );
    let mut cmd = Command::new("herdr");
    cmd.env_remove("HERDR_SESSION")
        .env("HERDR_SOCKET_PATH", socket)
        .args([
            "terminal",
            "session",
            verb,
            id,
            "--cols",
            &dims.0.to_string(),
            "--rows",
            &dims.1.to_string(),
        ])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    Ok(cmd)
}
pub(super) async fn control(
    socket: &str,
    id: &str,
    dims: (u16, u16),
    take: bool,
    b: &Value,
) -> Result<bool> {
    let mut cmd = command(socket, id, "control", dims)?;
    if take {
        cmd.arg("--takeover");
    }
    let direction = first(&[text(b, "scroll"), text(b, "direction")]);
    let mut child = cmd.stdin(Stdio::piped()).spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    if matches!(direction, "up" | "down") {
        let lines = num(&b["n"]).max(num(&b["lines"])).clamp(1, 20);
        let msg = json!({"type":"terminal.scroll","lines":lines,"direction":direction});
        stdin.write_all(format!("{msg}\n").as_bytes()).await?;
    }
    drop(stdin);
    let out = timeout(Duration::from_secs(6), child.wait_with_output()).await??;
    if String::from_utf8_lossy(&out.stdout).contains("already has an attached client") {
        return Ok(true);
    }
    ensure!(out.status.success(), "legacy control failed");
    Ok(false)
}
pub(super) async fn observe(ws: &mut WebSocket, pane: &str, mut dims: (u16, u16)) -> Result<()> {
    let (socket, id) = legacy_address(pane)?;
    let mut held = control(&socket, id, dims, false, &Value::Null).await?;
    let mut generation = 0;
    'restart: loop {
        generation += 1;
        let mut child = command(&socket, id, "observe", dims)?.spawn()?;
        let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
        json_send(ws,json!({"type":"state","pane":pane,"owner":if held{"other"}else{"phone"},"mode":if held{"observing"}else{"owning"},"macOpen":held,"gen":generation,"ptyCols":dims.0,"ptyRows":dims.1})).await?;
        json_send(
            ws,
            json!({"type":"replay-start","gen":generation,"cols":dims.0,"rows":dims.1}),
        )
        .await?;
        let mut replay = true;
        let done = tokio::time::sleep(Duration::from_millis(220));
        tokio::pin!(done);
        loop {
            let raw = tokio::select! {
            _=&mut done,if replay=>{replay=false;json_send(ws,json!({"type":"replay-end","gen":generation})).await?; continue},
            line=output.next_line()=>{
            let Some(line)=line? else{break};
            let frame:Value=serde_json::from_str(&line)?;
            match text(&frame,"type"){
            "terminal.frame"=>{let bytes=STANDARD.decode(text(&frame,"bytes"))?;ws.send(Message::Binary(bytes.into())).await?},
            "terminal.closed"=>break,
            _=>{}
            }
            continue
            },
            msg=ws.recv()=>match msg{Some(m)=>m?,None=>return Ok(())}
            };
            let msg: Value = match raw {
                Message::Close(_) => return Ok(()),
                Message::Text(s) => serde_json::from_str(&s)?,
                Message::Binary(b) => json!({"type":"input","data":std::str::from_utf8(&b)?}),
                _ => continue,
            };
            let action = text(&msg, "type");
            match action {
                "input" => {
                    legacy("/api/text", pane, &json!({"text":msg["data"]})).await?;
                }
                "keys" => {
                    legacy("/api/keys", pane, &msg).await?;
                }
                "ping" => json_send(ws, json!({"type":"pong"})).await?,
                "take" | "scroll" | "resize" => {
                    if held && action == "resize" {
                        continue;
                    }
                    dims = size(num(&msg["cols"]), num(&msg["rows"]), dims);
                    held = control(&socket, id, dims, action == "take", &msg).await?;
                    child.kill().await.ok();
                    continue 'restart;
                }
                "finish" => return Ok(()),
                _ => {}
            }
        }
        return json_send(ws, json!({"type":"closed","reason":"closed"})).await;
    }
}
