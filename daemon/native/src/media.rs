use super::*;
use crate::auth::header;
use anyhow::{ensure, Context};
use axum::body::{Body, Bytes};
use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
use tokio_util::io::ReaderStream;

pub async fn asset(State(app): State<Shared>, req: Request) -> Response {
    let name = match req.uri().path() {
        "/" => "index.html",
        s => s.trim_start_matches('/'),
    };
    let leaf = name
        .strip_prefix("logos/")
        .filter(|s| s.ends_with(".png"))
        .or_else(|| {
            name.strip_prefix("fonts/")
                .filter(|s| s.ends_with(".woff2"))
        })
        .unwrap_or(name);
    if leaf.starts_with('.')
        || !leaf
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut file = fs::File::open(app.cfg.web.join(name)).await;
    if file.is_err() && name.starts_with("logos/") {
        for dir in ["../logos", "../app/Resources/logos"] {
            file = fs::File::open(app.cfg.web.join(dir).join(leaf)).await;
            if file.is_ok() {
                break;
            }
        }
    }
    let Ok(file) = file else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    let cache = if name.starts_with("xterm-") || name.contains('/') {
        "public, max-age=86400"
    } else {
        "no-store"
    };
    Response::builder()
        .header("content-type", mime.as_ref())
        .header("cache-control", cache)
        .header("x-content-type-options", "nosniff")
        .body(Body::from_stream(ReaderStream::new(file)))
        .unwrap()
}

fn range(s: &str, size: u64) -> Result<Option<(u64, u64)>> {
    let Some((unit, raw)) = s.trim().split_once('=') else {
        return Ok(None);
    };
    if !unit.eq_ignore_ascii_case("bytes") {
        return Ok(None);
    }
    let Some((first, last)) = raw.split_once('-') else {
        return Ok(None);
    };
    if !first
        .bytes()
        .chain(last.bytes())
        .all(|x| x.is_ascii_digit())
    {
        return Ok(None);
    }
    let (a, b) = if first.is_empty() {
        (size.saturating_sub(last.parse()?), size)
    } else {
        (
            first.parse()?,
            if last.is_empty() {
                size
            } else {
                size.min(last.parse::<u64>()?.saturating_add(1))
            },
        )
    };
    ensure!(a < b, "invalid range");
    Ok(Some((a, b)))
}
async fn remote(core: &str, machine: &str, args: Value) -> Result<Vec<u8>> {
    let r = terminal::rpc(
        core,
        "machine.exec",
        json!({"on":machine,"argv":args,"timeout":30}),
    )
    .await?;
    ensure!(r["code"] == 0, "remote media unavailable");
    Ok(STANDARD.decode(text(&r, "stdout").trim())?)
}
async fn stat(core: &str, machine: &str, path: &str) -> Result<String> {
    let args = json!([
        "sh",
        "-c",
        "test -f \"$1\" && (stat -c '%s:%i:%Y' \"$1\" 2>/dev/null || stat -f '%z:%i:%m' \"$1\")",
        "stat",
        path
    ]);
    let version = String::from_utf8(remote(core, machine, args).await?)?
        .trim()
        .to_owned();
    ensure!(
        version.split(':').count() == 3 && version.split(':').all(|s| s.parse::<u64>().is_ok()),
        "bad stat"
    );
    Ok(version)
}
async fn stream(
    app: &App,
    path: String,
    machine: String,
    mime: String,
    h: &HeaderMap,
    head: bool,
) -> Result<Response> {
    let core = app.cfg.core.clone();
    let (mut local, size, etag) = if machine.is_empty() {
        let file = fs::File::open(&path).await?;
        let meta = file.metadata().await?;
        ensure!(meta.is_file(), "not a file");
        (Some(file), meta.len(), String::new())
    } else {
        let v = stat(&core, &machine, &path).await?;
        let n = v.split(':').next().context("size")?.parse()?;
        (None, n, format!("\"{v}\""))
    };
    let mut res = Response::builder()
        .header("content-type", &mime)
        .header("x-content-type-options", "nosniff")
        .header("accept-ranges", "bytes")
        .header(
            "cache-control",
            if mime.starts_with("text/") || mime == "application/json" {
                "private, no-cache"
            } else {
                "private, max-age=60"
            },
        );
    if mime.starts_with("image/svg+xml") {
        res = res.header(
            "content-security-policy",
            "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        );
    }
    if !etag.is_empty() {
        res = res.header("etag", &etag);
        if h.contains_key("if-match") && header(h, "if-match") != etag {
            return Ok(StatusCode::PRECONDITION_FAILED.into_response());
        }
    }
    let r = if !h.contains_key("if-range") || (!etag.is_empty() && header(h, "if-range") == etag) {
        range(header(h, "range"), size)
    } else {
        Ok(None)
    };
    let (start, end) = match r {
        Ok(None) => (0, size),
        Ok(Some((a, b))) => {
            res = res
                .status(206)
                .header("content-range", format!("bytes {a}-{}/{size}", b - 1));
            (a, b)
        }
        Err(_) => {
            return Ok(res
                .status(416)
                .header("content-range", format!("bytes */{size}"))
                .body(Body::empty())?)
        }
    };
    let body = if head || start == end {
        Body::empty()
    } else if let Some(mut file) = local.take() {
        file.seek(std::io::SeekFrom::Start(start)).await?;
        Body::from_stream(ReaderStream::new(file.take(end - start)))
    } else {
        let stream = futures_util::stream::try_unfold(
            (start, core, machine, path, etag),
            move |(offset, core, machine, path, etag)| async move {
                if offset == end {
                    return Ok::<_, anyhow::Error>(None);
                }
                const BLOCK: u64 = 512 * 1024;
                let index = offset / BLOCK;
                let chunk = remote(
                    &core,
                    &machine,
                    json!([
                        "dd",
                        format!("if={path}"),
                        format!("bs={BLOCK}"),
                        format!("skip={index}"),
                        "count=1"
                    ]),
                )
                .await?;
                ensure!(
                    chunk.len() as u64 == BLOCK.min(size - index * BLOCK)
                        && stat(&core, &machine, &path).await? == etag.trim_matches('"'),
                    "changed media"
                );
                let next = end.min((index + 1) * BLOCK);
                let bytes = Bytes::from(chunk)
                    .slice((offset % BLOCK) as usize..(next - index * BLOCK) as usize);
                Ok(Some((bytes, (next, core, machine, path, etag))))
            },
        );
        Body::from_stream(stream)
    };
    Ok(res.header("content-length", end - start).body(body)?)
}
pub async fn serve(app: &App, b: &Value, h: &HeaderMap, head: bool) -> Response {
    let machine = text(b, "machine");
    let Some((path, mime)) = app.feed.media(text(b, "path"), machine).await else {
        return error(StatusCode::FORBIDDEN, "not an allowed media path");
    };
    stream(app, path, machine.to_owned(), mime, h, head)
        .await
        .unwrap_or_else(|_| {
            if machine.is_empty() {
                StatusCode::NOT_FOUND.into_response()
            } else {
                StatusCode::BAD_GATEWAY.into_response()
            }
        })
}
async fn save(app: &App, b: &Value) -> Result<Value> {
    use std::os::unix::fs::DirBuilderExt;
    let (ext, raw) = text(b, "dataUrl")
        .strip_prefix("data:image/")
        .and_then(|v| v.split_once(";base64,"))
        .context("expected image")?;
    let ext = if ext == "jpeg" { "jpg" } else { ext };
    ensure!(
        matches!(ext, "jpg" | "png" | "webp" | "gif"),
        "invalid image type"
    );
    let bytes = STANDARD.decode(raw.split_whitespace().collect::<String>())?;
    ensure!(
        (1..=12 * 1024 * 1024).contains(&bytes.len()),
        "invalid image size"
    );
    let dir = app.cfg.data.join("uploads");
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let file = dir.join(format!("{}.{}", auth::random(), ext));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&file)
        .await?;
    f.write_all(&bytes).await?;
    f.flush().await?;
    Ok(json!({"ok":true,"path":file,"bytes":bytes.len()}))
}
pub async fn upload(app: &App, b: &Value) -> Response {
    match save(app, b).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(StatusCode::BAD_REQUEST, &e.to_string()),
    }
}
#[test]
fn byte_ranges() {
    assert_eq!(range("bytes=4-6", 9).unwrap(), Some((4, 7)));
    assert_eq!(range("bytes=-4", 9).unwrap(), Some((5, 9)));
    assert!(range("bytes=9-", 9).is_err());
    assert_eq!(range("bytes=0-100", 9).unwrap(), Some((0, 9)));
    assert_eq!(range("bytes=0-1,4-6", 9).unwrap(), None)
}

#[tokio::test]
async fn remote_media_uses_numeric_exec_timeout() -> Result<()> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("core.sock");
    let server = tokio::net::UnixListener::bind(&path)?;
    let mock = tokio::spawn(async move {
        let (mut conn, _) = server.accept().await.unwrap();
        let mut line = String::new();
        BufReader::new(&mut conn).read_line(&mut line).await.unwrap();
        let request: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(request["method"], "machine.exec");
        assert_eq!(request["params"]["timeout"], 30);
        let reply = json!({"result":{"code":0,"stdout":STANDARD.encode("4096:1:2")}});
        conn.write_all(format!("{reply}\n").as_bytes()).await.unwrap();
    });
    let result = stat(path.to_str().unwrap(), "mini", "/clip.mp4").await;
    mock.await?;
    assert_eq!(result?, "4096:1:2");
    Ok(())
}
