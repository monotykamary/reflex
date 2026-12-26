use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::path::Path;
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    net::UnixStream,
};
pub(crate) const MAX: u64 = 16 * 1024 * 1024;
pub(crate) async fn write(w: &mut (impl AsyncWrite + Unpin), v: &Value) -> Result<()> {
    w.write_all(format!("{v}\n").as_bytes()).await?;
    w.flush().await?;
    Ok(())
}
pub(crate) async fn read(r: &mut (impl AsyncBufRead + Unpin), id: Option<u64>) -> Result<Value> {
    loop {
        let mut line = Vec::new();
        (&mut *r).take(MAX + 1).read_until(b'\n', &mut line).await?;
        ensure!(
            !line.is_empty() && (line.len() as u64) <= MAX,
            "Driver disconnected or response too large"
        );
        let v: Value = serde_json::from_slice(&line)?;
        if id.is_none() || v["id"].as_u64() == id {
            return Ok(v);
        }
    }
}
pub(crate) struct Live {
    channel: BufReader<UnixStream>,
    next: u64,
}
impl Live {
    pub(crate) async fn connect(path: &Path, foreground: bool) -> Result<Self> {
        let mut channel = BufReader::new(UnixStream::connect(path).await?);
        write(
            channel.get_mut(),
            &json!({"method":"packed_mcp_stream","args":{"foreground":foreground}}),
        )
        .await?;
        ensure!(
            read(&mut channel, None).await?["ok"] == true,
            "Live stream unavailable"
        );
        write(channel.get_mut(),&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"reflex","version":"0.84.1"}}})).await?;
        ensure!(
            read(&mut channel, Some(1)).await?["error"].is_null(),
            "Live initialization failed"
        );
        write(
            channel.get_mut(),
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        )
        .await?;
        Ok(Self { channel, next: 2 })
    }
    pub(crate) async fn call(&mut self, name: &str, args: &Value) -> Result<Value> {
        let id = self.next;
        self.next += 1;
        write(self.channel.get_mut(),&json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}})).await?;
        let msg = read(&mut self.channel, Some(id)).await?;
        ensure!(
            msg["error"].is_null() && !msg["result"].is_null() && msg["result"]["isError"] != true,
            "Driver refused the call"
        );
        Ok(json!({"ok":true,"result":msg["result"]}))
    }
}
