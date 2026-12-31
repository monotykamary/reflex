use super::*;
use crate::auth::header;
use anyhow::{anyhow, ensure, Context};
use axum::body::{Body, Bytes};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::{watch, Semaphore},
};
use tokio_util::io::ReaderStream;

const REMOTE_BLOCK: u64 = 1024 * 1024;
const CACHE_MAX_BYTES: usize = 128 * 1024 * 1024;
const STAT_TTL: Duration = Duration::from_secs(10);
const IF_MATCH_STAT_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct FileKey {
    core: String,
    machine: String,
    path: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct BlockKey {
    file: FileKey,
    version: String,
    index: u64,
}

#[derive(Clone, Debug)]
struct StatEntry {
    version: String,
    size: u64,
    fetched_at: Instant,
}

#[derive(Clone, Debug)]
enum FetchError {
    Changed,
    Unavailable(String),
}

type BlockWatch = watch::Receiver<Option<Result<Bytes, FetchError>>>;

#[derive(Default)]
struct RemoteMediaCache {
    stats: HashMap<FileKey, StatEntry>,
    blocks: HashMap<BlockKey, (Bytes, u64)>,
    inflight: HashMap<BlockKey, BlockWatch>,
    total_bytes: usize,
    tick: u64,
}

impl RemoteMediaCache {
    fn get_stat(&self, key: &FileKey, if_match: &str) -> Option<(String, u64)> {
        let entry = self.stats.get(key)?;
        let age = entry.fetched_at.elapsed();
        let etag = format!("\"{}\"", entry.version);
        if (!if_match.is_empty() && if_match == etag && age <= IF_MATCH_STAT_TTL)
            || (if_match.is_empty() && age <= STAT_TTL)
        {
            return Some((entry.version.clone(), entry.size));
        }
        None
    }

    fn put_stat(&mut self, key: FileKey, version: String, size: u64) {
        let changed = self
            .stats
            .get(&key)
            .is_some_and(|prev| prev.version != version);
        if changed {
            self.purge_file_blocks(&key, Some(&version));
        }
        self.stats.insert(
            key,
            StatEntry {
                version,
                size,
                fetched_at: Instant::now(),
            },
        );
    }

    fn invalidate_file(&mut self, key: &FileKey) {
        self.stats.remove(key);
        self.purge_file_blocks(key, None);
    }

    fn purge_file_blocks(&mut self, key: &FileKey, keep_version: Option<&str>) {
        let mut removed = 0usize;
        self.blocks.retain(|k, (bytes, _)| {
            let drop_it = &k.file == key && keep_version.is_none_or(|v| k.version != v);
            if drop_it {
                removed += bytes.len();
            }
            !drop_it
        });
        self.total_bytes = self.total_bytes.saturating_sub(removed);
    }

    fn get_block(&mut self, key: &BlockKey) -> Option<Bytes> {
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        let (bytes, last) = self.blocks.get_mut(key)?;
        *last = tick;
        Some(bytes.clone())
    }

    fn put_block(&mut self, key: BlockKey, bytes: Bytes) {
        if let Some((prev, _)) = self.blocks.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.len());
        }
        self.tick = self.tick.wrapping_add(1);
        self.total_bytes += bytes.len();
        self.blocks.insert(key, (bytes, self.tick));
        while self.total_bytes > CACHE_MAX_BYTES && self.blocks.len() > 1 {
            let Some(oldest) = self
                .blocks
                .iter()
                .min_by_key(|(_, (_, tick))| *tick)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some((evicted, _)) = self.blocks.remove(&oldest) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
            }
        }
    }
}

fn cache() -> &'static Mutex<RemoteMediaCache> {
    static CACHE: OnceLock<Mutex<RemoteMediaCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(RemoteMediaCache::default()))
}

fn prefetch_permits() -> &'static Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(2)))
}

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
async fn remote_raw(core: &str, machine: &str, args: Value) -> Result<(i64, Vec<u8>)> {
    let r = terminal::rpc(
        core,
        "machine.exec",
        json!({"on":machine,"argv":args,"timeout":30}),
    )
    .await?;
    let code = r["code"].as_i64().unwrap_or(-1);
    let out = if code == 0 {
        STANDARD.decode(text(&r, "stdout").trim())?
    } else {
        Vec::new()
    };
    Ok((code, out))
}
async fn remote(core: &str, machine: &str, args: Value) -> Result<Vec<u8>> {
    let (code, out) = remote_raw(core, machine, args).await?;
    ensure!(code == 0, "remote media unavailable");
    Ok(out)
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
async fn stat_cached(
    core: &str,
    machine: &str,
    path: &str,
    if_match: &str,
) -> Result<(String, u64)> {
    let key = FileKey {
        core: core.to_owned(),
        machine: machine.to_owned(),
        path: path.to_owned(),
    };
    if let Some(hit) = cache().lock().unwrap().get_stat(&key, if_match) {
        return Ok(hit);
    }
    let version = stat(core, machine, path).await?;
    let size = version.split(':').next().context("size")?.parse()?;
    cache()
        .lock()
        .unwrap()
        .put_stat(key, version.clone(), size);
    Ok((version, size))
}
async fn fetch_remote_block(
    key: &BlockKey,
    expected_len: u64,
) -> std::result::Result<Bytes, FetchError> {
    let args = json!([
        "sh",
        "-c",
        "test -f \"$1\" || exit 2; v=$(stat -c '%s:%i:%Y' \"$1\" 2>/dev/null || stat -f '%z:%i:%m' \"$1\") || exit 2; [ \"$v\" = \"$2\" ] || exit 3; dd if=\"$1\" bs=\"$3\" skip=\"$4\" count=1 2>/dev/null || exit 4; v2=$(stat -c '%s:%i:%Y' \"$1\" 2>/dev/null || stat -f '%z:%i:%m' \"$1\") || exit 2; [ \"$v2\" = \"$2\" ] || exit 3",
        "readblock",
        &key.file.path,
        &key.version,
        REMOTE_BLOCK.to_string(),
        key.index.to_string()
    ]);
    let (code, bytes) = remote_raw(&key.file.core, &key.file.machine, args)
        .await
        .map_err(|e| FetchError::Unavailable(e.to_string()))?;
    if code == 3 {
        return Err(FetchError::Changed);
    }
    if code != 0 {
        return Err(FetchError::Unavailable(format!("remote read exit {code}")));
    }
    if bytes.len() as u64 != expected_len {
        return Err(FetchError::Changed);
    }
    Ok(Bytes::from(bytes))
}
fn start_block_fetch(key: BlockKey, expected_len: u64) -> BlockWatch {
    let (tx, rx) = watch::channel(None);
    {
        let mut guard = cache().lock().unwrap();
        if let Some(bytes) = guard.get_block(&key) {
            let _ = tx.send(Some(Ok(bytes)));
            return rx;
        }
        if let Some(existing) = guard.inflight.get(&key) {
            return existing.clone();
        }
        guard.inflight.insert(key.clone(), rx.clone());
    }
    tokio::spawn(async move {
        let res = fetch_remote_block(&key, expected_len).await;
        {
            let mut guard = cache().lock().unwrap();
            guard.inflight.remove(&key);
            match &res {
                Ok(bytes) => guard.put_block(key, bytes.clone()),
                Err(FetchError::Changed) => guard.invalidate_file(&key.file),
                Err(FetchError::Unavailable(_)) => {}
            }
        }
        let _ = tx.send(Some(res));
    });
    rx
}
async fn load_block(key: BlockKey, expected_len: u64) -> Result<Bytes> {
    if let Some(hit) = cache().lock().unwrap().get_block(&key) {
        return Ok(hit);
    }
    let mut rx = start_block_fetch(key, expected_len);
    let result = rx
        .wait_for(|v| v.is_some())
        .await
        .map_err(|_| anyhow!("remote block fetch cancelled"))?
        .clone()
        .ok_or_else(|| anyhow!("remote block fetch empty"))?;
    match result {
        Ok(bytes) => Ok(bytes),
        Err(FetchError::Changed) => Err(anyhow!("changed media")),
        Err(FetchError::Unavailable(msg)) => Err(anyhow!(msg)),
    }
}
fn maybe_prefetch_next(file: &FileKey, version: &str, size: u64, next_index: u64) {
    let Some(next_offset) = next_index.checked_mul(REMOTE_BLOCK) else {
        return;
    };
    if next_offset >= size {
        return;
    }
    let next_key = BlockKey {
        file: file.clone(),
        version: version.to_owned(),
        index: next_index,
    };
    {
        let guard = cache().lock().unwrap();
        if guard.blocks.contains_key(&next_key) || guard.inflight.contains_key(&next_key) {
            return;
        }
    }
    let Ok(permit) = prefetch_permits().clone().try_acquire_owned() else {
        return;
    };
    let expected = REMOTE_BLOCK.min(size - next_offset);
    let mut rx = start_block_fetch(next_key, expected);
    tokio::spawn(async move {
        let _ = rx.wait_for(|v| v.is_some()).await;
        drop(permit);
    });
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
    let if_match = if h.contains_key("if-match") {
        header(h, "if-match")
    } else {
        ""
    };
    let (mut local, size, version, etag) = if machine.is_empty() {
        let file = fs::File::open(&path).await?;
        let meta = file.metadata().await?;
        ensure!(meta.is_file(), "not a file");
        (Some(file), meta.len(), String::new(), String::new())
    } else {
        let (v, n) = stat_cached(&core, &machine, &path, if_match).await?;
        let tag = format!("\"{v}\"");
        (None, n, v, tag)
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
        let file_key = FileKey {
            core,
            machine,
            path,
        };
        let stream = futures_util::stream::try_unfold(
            (start, file_key, version),
            move |(offset, file_key, version)| async move {
                if offset == end {
                    return Ok::<_, anyhow::Error>(None);
                }
                let index = offset / REMOTE_BLOCK;
                let expected = REMOTE_BLOCK.min(size - index * REMOTE_BLOCK);
                let block_key = BlockKey {
                    file: file_key.clone(),
                    version: version.clone(),
                    index,
                };
                let chunk = load_block(block_key, expected).await?;
                let next = end.min((index + 1) * REMOTE_BLOCK);
                let slice =
                    chunk.slice((offset % REMOTE_BLOCK) as usize..(next - index * REMOTE_BLOCK) as usize);
                // Speculatively warm the following 1 MiB block once playback/scrubbing
                // reaches the second half of this block (or crosses its boundary).
                if next >= index * REMOTE_BLOCK + REMOTE_BLOCK / 2 {
                    maybe_prefetch_next(&file_key, &version, size, index + 1);
                }
                Ok(Some((slice, (next, file_key, version))))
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

#[tokio::test]
async fn remote_media_caches_blocks_and_coalesces_concurrent_reads() -> Result<()> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncBufReadExt, BufReader};

    let dir = tempfile::tempdir()?;
    let sock = dir.path().join("core.sock");
    let server = tokio::net::UnixListener::bind(&sock)?;
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_srv = calls.clone();
    let payload = vec![0x5Au8; 4096];
    let payload_srv = payload.clone();
    let mock = tokio::spawn(async move {
        while let Ok((mut conn, _)) = server.accept().await {
            let calls_srv = calls_srv.clone();
            let payload_srv = payload_srv.clone();
            tokio::spawn(async move {
                let mut line = String::new();
                BufReader::new(&mut conn).read_line(&mut line).await.unwrap();
                let request: Value = serde_json::from_str(&line).unwrap();
                let n = calls_srv.fetch_add(1, Ordering::SeqCst);
                let argv = request["params"]["argv"].as_array().unwrap();
                let reply = if argv[2].as_str().unwrap().contains("dd ") {
                    tokio::time::sleep(Duration::from_millis(40)).await;
                    json!({"result":{"code":0,"stdout":STANDARD.encode(&payload_srv)}})
                } else {
                    json!({"result":{"code":0,"stdout":STANDARD.encode("4096:7:8")}})
                };
                let _ = n;
                let _ = conn.write_all(format!("{reply}\n").as_bytes()).await;
            });
        }
    });

    let core = sock.to_str().unwrap().to_owned();
    let (v1, sz1) = stat_cached(&core, "mini", "/demo.mp4", "").await?;
    assert_eq!((v1.as_str(), sz1), ("4096:7:8", 4096));
    // Cached stat hit (both empty and matching If-Match) must not trigger another RPC.
    let (v2, sz2) = stat_cached(&core, "mini", "/demo.mp4", "\"4096:7:8\"").await?;
    assert_eq!((v2.as_str(), sz2), ("4096:7:8", 4096));
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    let key = BlockKey {
        file: FileKey {
            core: core.clone(),
            machine: "mini".into(),
            path: "/demo.mp4".into(),
        },
        version: v1,
        index: 0,
    };
    // Two concurrent misses for the same block must coalesce into a single remote RPC.
    let (a, b) = tokio::try_join!(load_block(key.clone(), 4096), load_block(key.clone(), 4096))?;
    assert_eq!(a.as_ref(), payload.as_slice());
    assert_eq!(b.as_ref(), payload.as_slice());
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    // Subsequent backwards scrub / re-read hits RAM cache with zero additional RPCs.
    let c = load_block(key, 4096).await?;
    assert_eq!(c.as_ref(), payload.as_slice());
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    mock.abort();
    Ok(())
}

#[tokio::test]
async fn remote_media_invalidates_cache_when_file_changes() -> Result<()> {
    use tokio::io::{AsyncBufReadExt, BufReader};

    let dir = tempfile::tempdir()?;
    let sock = dir.path().join("core.sock");
    let server = tokio::net::UnixListener::bind(&sock)?;
    let mock = tokio::spawn(async move {
        for step in 0..3 {
            let (mut conn, _) = server.accept().await.unwrap();
            let mut line = String::new();
            BufReader::new(&mut conn).read_line(&mut line).await.unwrap();
            let reply = match step {
                0 => json!({"result":{"code":0,"stdout":STANDARD.encode("4096:7:8")}}),
                1 => json!({"result":{"code":3,"stdout":""}}),
                _ => json!({"result":{"code":0,"stdout":STANDARD.encode("8192:7:9")}}),
            };
            conn.write_all(format!("{reply}\n").as_bytes()).await.unwrap();
        }
    });

    let core = sock.to_str().unwrap().to_owned();
    let (v1, _) = stat_cached(&core, "mini", "/changing.mp4", "").await?;
    let key = BlockKey {
        file: FileKey {
            core: core.clone(),
            machine: "mini".into(),
            path: "/changing.mp4".into(),
        },
        version: v1,
        index: 0,
    };
    assert!(load_block(key, 4096).await.is_err());
    // Cache was invalidated on exit code 3, so next stat fetches the new version.
    let (v2, sz2) = stat_cached(&core, "mini", "/changing.mp4", "").await?;
    assert_eq!((v2.as_str(), sz2), ("8192:7:9", 8192));
    mock.await?;
    Ok(())
}
