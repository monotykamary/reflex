use anyhow::{Context, ensure, Result};
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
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
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next: u64,
}
impl Live {
    /// Connect to a running Cua Driver 0.88+ daemon's live packed surface (`apps`,
    /// `computer`) by spawning `cua-driver mcp --socket <path>`. The proxy handles
    /// the v1 `session_begin` lanes handshake and shared-memory frame ring (`SCM_RIGHTS`)
    /// and speaks standard MCP JSON-RPC 2.0 over stdio.
    pub(crate) async fn spawn(mut cmd: Command) -> Result<Self> {
        cmd.kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = cmd.spawn().context("Failed to start live driver proxy")?;
        let mut stdin = child.stdin.take().context("Missing live driver stdin")?;
        let mut stdout = BufReader::new(child.stdout.take().context("Missing live driver stdout")?);
        handshake(&mut stdin, &mut stdout).await?;
        Ok(Self {
            _child: child,
            stdin,
            stdout,
            next: 2,
        })
    }
    pub(crate) async fn call(&mut self, name: &str, args: &Value) -> Result<Value> {
        let id = self.next;
        self.next += 1;
        call_io(&mut self.stdin, &mut self.stdout, id, name, args).await
    }
}
pub(crate) async fn handshake(
    w: &mut (impl AsyncWrite + Unpin),
    r: &mut (impl AsyncBufRead + Unpin),
) -> Result<()> {
    write(
        w,
        &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"reflex","version":"0.88.0"}}}),
    )
    .await?;
    ensure!(
        read(r, Some(1)).await?["error"].is_null(),
        "Live initialization failed"
    );
    write(
        w,
        &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
    )
    .await
}
pub(crate) async fn call_io(
    w: &mut (impl AsyncWrite + Unpin),
    r: &mut (impl AsyncBufRead + Unpin),
    id: u64,
    name: &str,
    args: &Value,
) -> Result<Value> {
    write(
        w,
        &json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}}),
    )
    .await?;
    let msg = read(r, Some(id)).await?;
    ensure!(
        msg["error"].is_null() && !msg["result"].is_null() && msg["result"]["isError"] != true,
        "Driver refused the call"
    );
    Ok(json!({"ok":true,"result":msg["result"]}))
}
