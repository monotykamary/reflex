use super::*;
use crate::auth::header;
use anyhow::{anyhow, ensure, Context};
use axum::body::{Body, Bytes};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    os::unix::fs::{DirBuilderExt, FileExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant, SystemTime},
};
use tokio::{
    fs,
    io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{watch, Semaphore},
    time::timeout,
};
use tokio_util::io::ReaderStream;

const REMOTE_BLOCK: u64 = 1024 * 1024;
const CACHE_MAX_BYTES: usize = 128 * 1024 * 1024;
const DISK_CACHE_MAX_BYTES: u64 = 1536 * 1024 * 1024;
const WARM_MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
const STAT_TTL: Duration = Duration::from_secs(10);
const IF_MATCH_STAT_TTL: Duration = Duration::from_secs(60);
const SSH_TARGET_TTL: Duration = Duration::from_secs(30);
const SSH_BACKOFF_TTL: Duration = Duration::from_secs(30);

const PY_MEDIA_WORKER: &str = r#"
import os, sys, stat, select
out = sys.stdout.buffer
inp = sys.stdin.buffer
fds = {}
def ver(st):
    return f"{st.st_size}:{st.st_ino}:{int(st.st_mtime)}"
while True:
    r, _, _ = select.select([inp], [], [], 120.0)
    if not r:
        break
    hdr = inp.readline()
    if not hdr:
        break
    parts = hdr.decode("utf-8", "replace").split()
    if not parts:
        continue
    op = parts[0]
    if op == "S" and len(parts) == 2:
        plen = int(parts[1])
        path = inp.read(plen).decode("utf-8", "surrogateescape")
        try:
            st = os.stat(path)
            if not stat.S_ISREG(st.st_mode):
                raise OSError()
            out.write(f"OK {ver(st)}\n".encode())
            out.flush()
        except Exception:
            out.write(b"ERR\n")
            out.flush()
    elif op == "R" and len(parts) == 5:
        off, ln, vlen, plen = int(parts[1]), int(parts[2]), int(parts[3]), int(parts[4])
        want = inp.read(vlen).decode("utf-8", "replace")
        path = inp.read(plen).decode("utf-8", "surrogateescape")
        try:
            fd = fds.get(path)
            if fd is None:
                if len(fds) >= 8:
                    k, old = next(iter(fds.items()))
                    os.close(old)
                    del fds[k]
                fd = os.open(path, os.O_RDONLY)
                fds[path] = fd
            st = os.fstat(fd)
            if ver(st) != want:
                os.close(fd)
                del fds[path]
                fd = os.open(path, os.O_RDONLY)
                fds[path] = fd
                st = os.fstat(fd)
                if ver(st) != want:
                    out.write(b"CHG\n")
                    out.flush()
                    continue
            data = os.pread(fd, ln, off)
            st2 = os.fstat(fd)
            if ver(st2) != want:
                out.write(b"CHG\n")
                out.flush()
                continue
            out.write(f"OK {len(data)}\n".encode())
            out.write(data)
            out.flush()
        except Exception:
            if path in fds:
                try:
                    os.close(fds.pop(path))
                except Exception:
                    pass
            out.write(b"ERR\n")
            out.flush()
"#;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum SshLane {
    Interactive,
    Warm,
}

struct LiveSshWorker {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

type WorkerSlot = Arc<tokio::sync::Mutex<Option<LiveSshWorker>>>;

fn ssh_workers() -> &'static Mutex<HashMap<(String, SshLane), WorkerSlot>> {
    static POOL: OnceLock<Mutex<HashMap<(String, SshLane), WorkerSlot>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ssh_targets() -> &'static Mutex<HashMap<(String, String), (Option<String>, Instant)>> {
    static TARGETS: OnceLock<Mutex<HashMap<(String, String), (Option<String>, Instant)>>> =
        OnceLock::new();
    TARGETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ssh_backoff() -> &'static Mutex<HashMap<String, Instant>> {
    static BACKOFF: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    BACKOFF.get_or_init(|| Mutex::new(HashMap::new()))
}

fn warm_state() -> &'static Mutex<HashMap<(String, String), (String, u64)>> {
    static WARM: OnceLock<Mutex<HashMap<(String, String), (String, u64)>>> = OnceLock::new();
    WARM.get_or_init(|| Mutex::new(HashMap::new()))
}

fn valid_ssh_host(h: &str) -> bool {
    static HOST: OnceLock<regex::Regex> = OnceLock::new();
    HOST.get_or_init(|| {
        regex::Regex::new(r"^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$")
            .unwrap()
    })
    .is_match(h)
}

fn extract_ssh_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains("gcloud ") || trimmed.contains("instabox ") {
        return None;
    }
    let h = if trimmed.contains(" reflex-stream ") {
        trimmed
            .rsplit_once(" /usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=15 ")?
            .1
    } else {
        trimmed
    };
    valid_ssh_host(h).then(|| h.to_owned())
}

async fn resolve_ssh_host(core: &str, machine: &str) -> Option<String> {
    if core.is_empty() || machine.is_empty() {
        return None;
    }
    let key = (core.to_owned(), machine.to_owned());
    if let Some((cached, at)) = ssh_targets().lock().unwrap().get(&key).cloned() {
        if at.elapsed() <= SSH_TARGET_TTL {
            return cached;
        }
    }
    for m in crate::desktop::machines() {
        if m["local"] != true && text(&m, "id") == machine {
            let t = extract_ssh_host(text(&m, "target"))
                .or_else(|| extract_ssh_host(text(&m, "host")));
            if t.is_some() {
                ssh_targets()
                    .lock()
                    .unwrap()
                    .insert(key, (t.clone(), Instant::now()));
                return t;
            }
        }
    }
    let found = match timeout(
        Duration::from_millis(1500),
        terminal::rpc(core, "machine.list", json!({})),
    )
    .await
    {
        Ok(Ok(res)) => res["machines"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|m| text(m, "name") == machine && text(m, "state") == "connected")
            .and_then(|m| {
                let raw = text(m, "target");
                let h = text(m, "host");
                extract_ssh_host(if raw.is_empty() { h } else { raw })
            }),
        _ => None,
    };
    ssh_targets()
        .lock()
        .unwrap()
        .insert(key, (found.clone(), Instant::now()));
    found
}

fn ssh_in_backoff(host: &str) -> bool {
    ssh_backoff()
        .lock()
        .unwrap()
        .get(host)
        .is_some_and(|at| at.elapsed() < SSH_BACKOFF_TTL)
}

fn mark_ssh_backoff(host: &str) {
    ssh_backoff()
        .lock()
        .unwrap()
        .insert(host.to_owned(), Instant::now());
}

fn spawn_ssh_worker(host: &str) -> Result<LiveSshWorker> {
    ensure!(valid_ssh_host(host), "invalid ssh host");
    let b64 = STANDARD.encode(PY_MEDIA_WORKER.as_bytes());
    let cmd = format!("python3 -u -c \"import base64;exec(base64.b64decode('{b64}'))\"");
    let mut child = Command::new("/usr/bin/ssh")
        .args([
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "ControlMaster=no",
            "-o",
            "ControlPath=none",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            "--",
            host,
            &cmd,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("REFLEX_TOKEN")
        .kill_on_drop(true)
        .spawn()?;
    let stdin = child.stdin.take().context("ssh stdin")?;
    let stdout = BufReader::new(child.stdout.take().context("ssh stdout")?);
    Ok(LiveSshWorker {
        _child: child,
        stdin,
        stdout,
    })
}

fn worker_slot(host: &str, lane: SshLane) -> WorkerSlot {
    let mut pool = ssh_workers().lock().unwrap();
    pool.entry((host.to_owned(), lane))
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(None)))
        .clone()
}

async fn ssh_stat(host: &str, path: &str) -> Result<String> {
    ensure!(!ssh_in_backoff(host), "ssh backoff");
    let slot = worker_slot(host, SshLane::Interactive);
    let mut guard = slot.lock().await;
    for attempt in 0..2 {
        let was_live = guard.is_some();
        if guard.is_none() {
            match spawn_ssh_worker(host) {
                Ok(w) => *guard = Some(w),
                Err(e) => {
                    mark_ssh_backoff(host);
                    return Err(e);
                }
            }
        }
        let w = guard.as_mut().unwrap();
        let pb = path.as_bytes();
        let header = format!("S {}\n", pb.len());
        let io_res: Result<String> = timeout(Duration::from_secs(10), async {
            w.stdin.write_all(header.as_bytes()).await?;
            w.stdin.write_all(pb).await?;
            w.stdin.flush().await?;
            let mut line = String::new();
            let n = w.stdout.read_line(&mut line).await?;
            ensure!(n > 0, "ssh worker eof");
            Ok(line)
        })
        .await
        .unwrap_or_else(|_| Err(anyhow!("ssh stat timeout")));
        match io_res {
            Ok(line) => {
                let trimmed = line.trim();
                if let Some(version) = trimmed.strip_prefix("OK ") {
                    ensure!(
                        version.split(':').count() == 3
                            && version.split(':').all(|s| s.parse::<u64>().is_ok()),
                        "bad stat"
                    );
                    return Ok(version.to_owned());
                }
                anyhow::bail!("remote stat error");
            }
            Err(e) => {
                *guard = None;
                if was_live && attempt == 0 {
                    continue;
                }
                mark_ssh_backoff(host);
                return Err(e);
            }
        }
    }
    anyhow::bail!("ssh stat failed")
}

async fn ssh_read_block(
    host: &str,
    lane: SshLane,
    path: &str,
    version: &str,
    offset: u64,
    expected_len: u64,
) -> std::result::Result<Bytes, FetchError> {
    if ssh_in_backoff(host) {
        return Err(FetchError::Unavailable("ssh backoff".into()));
    }
    let slot = worker_slot(host, lane);
    let mut guard = slot.lock().await;
    for attempt in 0..2 {
        let was_live = guard.is_some();
        if guard.is_none() {
            match spawn_ssh_worker(host) {
                Ok(w) => *guard = Some(w),
                Err(e) => {
                    mark_ssh_backoff(host);
                    return Err(FetchError::Unavailable(e.to_string()));
                }
            }
        }
        let w = guard.as_mut().unwrap();
        let vb = version.as_bytes();
        let pb = path.as_bytes();
        let header = format!(
            "R {} {} {} {}\n",
            offset,
            expected_len,
            vb.len(),
            pb.len()
        );
        let io_res: Result<(String, Vec<u8>)> = timeout(Duration::from_secs(15), async {
            w.stdin.write_all(header.as_bytes()).await?;
            w.stdin.write_all(vb).await?;
            w.stdin.write_all(pb).await?;
            w.stdin.flush().await?;
            let mut line = String::new();
            let n = w.stdout.read_line(&mut line).await?;
            ensure!(n > 0, "ssh worker eof");
            let trimmed = line.trim().to_owned();
            if let Some(len_str) = trimmed.strip_prefix("OK ") {
                let len: usize = len_str.parse()?;
                ensure!(len as u64 <= REMOTE_BLOCK, "oversized block");
                let mut buf = vec![0u8; len];
                w.stdout.read_exact(&mut buf).await?;
                Ok((trimmed, buf))
            } else {
                Ok((trimmed, Vec::new()))
            }
        })
        .await
        .unwrap_or_else(|_| Err(anyhow!("ssh read timeout")));
        match io_res {
            Ok((status, buf)) => {
                if status == "CHG" {
                    return Err(FetchError::Changed);
                }
                if status.starts_with("OK ") {
                    if buf.len() as u64 != expected_len {
                        return Err(FetchError::Changed);
                    }
                    return Ok(Bytes::from(buf));
                }
                return Err(FetchError::Unavailable(format!("ssh read status {status}")));
            }
            Err(e) => {
                *guard = None;
                if was_live && attempt == 0 {
                    continue;
                }
                mark_ssh_backoff(host);
                return Err(FetchError::Unavailable(e.to_string()));
            }
        }
    }
    Err(FetchError::Unavailable("ssh read failed".into()))
}

fn disk_cache_hash(file: &FileKey, version: &str) -> String {
    let mut h = Sha256::new();
    h.update(file.core.as_bytes());
    h.update(b"\0");
    h.update(file.machine.as_bytes());
    h.update(b"\0");
    h.update(file.path.as_bytes());
    h.update(b"\0");
    h.update(version.as_bytes());
    format!("{:x}", h.finalize())
}

fn disk_paths(dir: &Path, hash: &str) -> (PathBuf, PathBuf) {
    (dir.join(format!("{hash}.part")), dir.join(format!("{hash}.done")))
}

fn ensure_disk_cache_dir(dir: &Path) -> Result<()> {
    if !dir.exists() {
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
    }
    Ok(())
}

fn prune_disk_cache(dir: &Path, keep_hash: &str) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let len = meta.len();
        total = total.saturating_add(len);
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((p, len, modified));
    }
    if total <= DISK_CACHE_MAX_BYTES {
        return;
    }
    files.sort_by_key(|(_, _, m)| *m);
    for (p, len, _) in files {
        if total <= DISK_CACHE_MAX_BYTES * 3 / 4 {
            break;
        }
        if p.file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|stem| stem == keep_hash)
        {
            continue;
        }
        if std::fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

fn write_disk_block_sync(
    dir: &Path,
    hash: &str,
    size: u64,
    index: u64,
    bytes: &[u8],
) -> Result<bool> {
    ensure_disk_cache_dir(dir)?;
    let (part, done) = disk_paths(dir, hash);
    if done.is_file() {
        return Ok(true);
    }
    let created = !part.exists();
    if created {
        prune_disk_cache(dir, hash);
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(&part)?;
    if created {
        file.set_len(size)?;
    }
    file.write_all_at(bytes, index * REMOTE_BLOCK)?;
    let total_blocks = size.div_ceil(REMOTE_BLOCK);
    let complete = {
        let mut guard = cache().lock().unwrap();
        let set = guard.disk_blocks.entry(hash.to_owned()).or_default();
        set.insert(index);
        set.len() as u64 >= total_blocks
    };
    if complete {
        let _ = std::fs::rename(&part, &done);
        cache().lock().unwrap().disk_blocks.remove(hash);
        return Ok(true);
    }
    Ok(false)
}

fn read_disk_block_sync(
    dir: &Path,
    hash: &str,
    index: u64,
    expected_len: u64,
) -> Option<Bytes> {
    let (part, done) = disk_paths(dir, hash);
    let path = if done.is_file() {
        done
    } else {
        let present = cache()
            .lock()
            .unwrap()
            .disk_blocks
            .get(hash)
            .is_some_and(|set| set.contains(&index));
        if !present || !part.is_file() {
            return None;
        }
        part
    };
    let file = std::fs::File::open(path).ok()?;
    let mut buf = vec![0u8; expected_len as usize];
    file.read_exact_at(&mut buf, index * REMOTE_BLOCK).ok()?;
    Some(Bytes::from(buf))
}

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
    disk_blocks: HashMap<String, HashSet<u64>>,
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
async fn stat_cached_with_ssh(
    core: &str,
    machine: &str,
    path: &str,
    if_match: &str,
    ssh_host: Option<&str>,
) -> Result<(String, u64)> {
    let key = FileKey {
        core: core.to_owned(),
        machine: machine.to_owned(),
        path: path.to_owned(),
    };
    if let Some(hit) = cache().lock().unwrap().get_stat(&key, if_match) {
        return Ok(hit);
    }
    let version = if let Some(host) = ssh_host {
        match ssh_stat(host, path).await {
            Ok(v) => v,
            Err(_) => stat(core, machine, path).await?,
        }
    } else {
        stat(core, machine, path).await?
    };
    let size = version.split(':').next().context("size")?.parse()?;
    cache()
        .lock()
        .unwrap()
        .put_stat(key, version.clone(), size);
    Ok((version, size))
}
#[cfg(test)]
async fn stat_cached(
    core: &str,
    machine: &str,
    path: &str,
    if_match: &str,
) -> Result<(String, u64)> {
    stat_cached_with_ssh(core, machine, path, if_match, None).await
}
async fn fetch_remote_block(
    key: &BlockKey,
    expected_len: u64,
    ssh_host: Option<&str>,
    lane: SshLane,
) -> std::result::Result<Bytes, FetchError> {
    if let Some(host) = ssh_host {
        match ssh_read_block(
            host,
            lane,
            &key.file.path,
            &key.version,
            key.index * REMOTE_BLOCK,
            expected_len,
        )
        .await
        {
            Ok(bytes) => return Ok(bytes),
            Err(FetchError::Changed) => return Err(FetchError::Changed),
            Err(FetchError::Unavailable(_)) => {
                // Fall back to herdr-core machine.exec if direct SSH fails.
            }
        }
    }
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
fn start_block_fetch(
    key: BlockKey,
    size: u64,
    expected_len: u64,
    ssh_host: Option<String>,
    lane: SshLane,
    disk_dir: Option<PathBuf>,
    promote_ram: bool,
) -> BlockWatch {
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
        let res = fetch_remote_block(&key, expected_len, ssh_host.as_deref(), lane).await;
        if let (Ok(bytes), Some(dir)) = (&res, disk_dir.as_ref()) {
            let hash = disk_cache_hash(&key.file, &key.version);
            let dir = dir.clone();
            let bytes = bytes.clone();
            let idx = key.index;
            let _ = tokio::task::spawn_blocking(move || {
                let _ = write_disk_block_sync(&dir, &hash, size, idx, &bytes);
            })
            .await;
        }
        {
            let mut guard = cache().lock().unwrap();
            guard.inflight.remove(&key);
            match &res {
                Ok(bytes) => {
                    if promote_ram {
                        guard.put_block(key, bytes.clone());
                    }
                }
                Err(FetchError::Changed) => {
                    let hash = disk_cache_hash(&key.file, &key.version);
                    guard.disk_blocks.remove(&hash);
                    guard.invalidate_file(&key.file);
                    if let Some(dir) = disk_dir {
                        let (part, done) = disk_paths(&dir, &hash);
                        let _ = std::fs::remove_file(part);
                        let _ = std::fs::remove_file(done);
                    }
                }
                Err(FetchError::Unavailable(_)) => {}
            }
        }
        let _ = tx.send(Some(res));
    });
    rx
}
async fn load_block_with_cache(
    key: BlockKey,
    size: u64,
    expected_len: u64,
    ssh_host: Option<String>,
    disk_dir: Option<PathBuf>,
) -> Result<Bytes> {
    if let Some(hit) = cache().lock().unwrap().get_block(&key) {
        return Ok(hit);
    }
    if let Some(dir) = disk_dir.as_ref() {
        let hash = disk_cache_hash(&key.file, &key.version);
        let dir_clone = dir.clone();
        let idx = key.index;
        if let Ok(Some(bytes)) = tokio::task::spawn_blocking(move || {
            read_disk_block_sync(&dir_clone, &hash, idx, expected_len)
        })
        .await
        {
            cache().lock().unwrap().put_block(key, bytes.clone());
            return Ok(bytes);
        }
    }
    let mut rx = start_block_fetch(
        key,
        size,
        expected_len,
        ssh_host,
        SshLane::Interactive,
        disk_dir,
        true,
    );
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
#[cfg(test)]
async fn load_block(key: BlockKey, expected_len: u64) -> Result<Bytes> {
    load_block_with_cache(key, expected_len, expected_len, None, None).await
}
fn maybe_prefetch_next(
    file: &FileKey,
    version: &str,
    size: u64,
    next_index: u64,
    ssh_host: Option<String>,
    disk_dir: Option<PathBuf>,
) {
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
    let hash = disk_cache_hash(file, version);
    {
        let guard = cache().lock().unwrap();
        if guard.blocks.contains_key(&next_key)
            || guard.inflight.contains_key(&next_key)
            || guard
                .disk_blocks
                .get(&hash)
                .is_some_and(|set| set.contains(&next_index))
        {
            return;
        }
    }
    let Ok(permit) = prefetch_permits().clone().try_acquire_owned() else {
        return;
    };
    let expected = REMOTE_BLOCK.min(size - next_offset);
    let mut rx = start_block_fetch(
        next_key,
        size,
        expected,
        ssh_host,
        SshLane::Warm,
        disk_dir,
        true,
    );
    tokio::spawn(async move {
        let _ = rx.wait_for(|v| v.is_some()).await;
        drop(permit);
    });
}
fn maybe_warm_file(
    file: FileKey,
    version: String,
    size: u64,
    start_index: u64,
    ssh_host: String,
    disk_dir: PathBuf,
) {
    if size == 0 || size > WARM_MAX_FILE_BYTES {
        return;
    }
    let hash = disk_cache_hash(&file, &version);
    let (_, done) = disk_paths(&disk_dir, &hash);
    if done.is_file() {
        return;
    }
    let total_blocks = size.div_ceil(REMOTE_BLOCK);
    let slot_key = (file.core.clone(), file.machine.clone());
    let generation = {
        let mut guard = warm_state().lock().unwrap();
        if let Some((active_hash, _)) = guard.get(&slot_key) {
            if active_hash == &hash {
                return;
            }
        }
        let next_gen = guard.get(&slot_key).map_or(1, |(_, g)| g.wrapping_add(1));
        guard.insert(slot_key.clone(), (hash.clone(), next_gen));
        next_gen
    };
    tokio::spawn(async move {
        for step in 0..total_blocks {
            let still_active = warm_state()
                .lock()
                .unwrap()
                .get(&slot_key)
                .is_some_and(|(h, g)| h == &hash && *g == generation);
            if !still_active {
                break;
            }
            let (_, done) = disk_paths(&disk_dir, &hash);
            if done.is_file() {
                break;
            }
            let index = (start_index + 1 + step) % total_blocks;
            let key = BlockKey {
                file: file.clone(),
                version: version.clone(),
                index,
            };
            let already = {
                let guard = cache().lock().unwrap();
                guard.inflight.contains_key(&key)
                    || guard
                        .disk_blocks
                        .get(&hash)
                        .is_some_and(|set| set.contains(&index))
            };
            if already {
                continue;
            }
            let expected = REMOTE_BLOCK.min(size - index * REMOTE_BLOCK);
            // Keep RAM pressure bounded during full-file background warming;
            // only promote the first few blocks to RAM while writing every block to SSD.
            let promote_ram = step < 4;
            let mut rx = start_block_fetch(
                key,
                size,
                expected,
                Some(ssh_host.clone()),
                SshLane::Warm,
                Some(disk_dir.clone()),
                promote_ram,
            );
            let ok = match rx.wait_for(|v| v.is_some()).await {
                Ok(val) => matches!(val.as_ref(), Some(Ok(_))),
                Err(_) => false,
            };
            if !ok {
                break;
            }
        }
        let mut guard = warm_state().lock().unwrap();
        if guard
            .get(&slot_key)
            .is_some_and(|(h, g)| h == &hash && *g == generation)
        {
            guard.remove(&slot_key);
        }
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
    let disk_dir = app.cfg.data.join("media-cache");
    let ssh_host = if machine.is_empty() {
        None
    } else {
        resolve_ssh_host(&core, &machine).await
    };
    let (mut local, size, version, etag) = if machine.is_empty() {
        let file = fs::File::open(&path).await?;
        let meta = file.metadata().await?;
        ensure!(meta.is_file(), "not a file");
        (Some(file), meta.len(), String::new(), String::new())
    } else {
        let (v, n) =
            stat_cached_with_ssh(&core, &machine, &path, if_match, ssh_host.as_deref()).await?;
        let tag = format!("\"{v}\"");
        let file_key = FileKey {
            core: core.clone(),
            machine: machine.clone(),
            path: path.clone(),
        };
        let hash = disk_cache_hash(&file_key, &v);
        let (_, done) = disk_paths(&disk_dir, &hash);
        let cached_file = if done.is_file() {
            fs::File::open(&done)
                .await
                .ok()
                .filter(|_| std::fs::metadata(&done).is_ok_and(|m| m.len() == n))
        } else {
            None
        };
        (cached_file, n, v, tag)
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
    if !machine.is_empty() && local.is_none() {
        if let Some(host) = ssh_host.clone() {
            let file_key = FileKey {
                core: core.clone(),
                machine: machine.clone(),
                path: path.clone(),
            };
            maybe_warm_file(
                file_key,
                version.clone(),
                size,
                start / REMOTE_BLOCK,
                host,
                disk_dir.clone(),
            );
        }
    }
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
            (start, file_key, version, ssh_host, disk_dir),
            move |(offset, file_key, version, ssh_host, disk_dir)| async move {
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
                let chunk = load_block_with_cache(
                    block_key,
                    size,
                    expected,
                    ssh_host.clone(),
                    Some(disk_dir.clone()),
                )
                .await?;
                let next = end.min((index + 1) * REMOTE_BLOCK);
                let slice = chunk
                    .slice((offset % REMOTE_BLOCK) as usize..(next - index * REMOTE_BLOCK) as usize);
                if ssh_host.is_none() && next >= index * REMOTE_BLOCK + REMOTE_BLOCK / 2 {
                    maybe_prefetch_next(
                        &file_key,
                        &version,
                        size,
                        index + 1,
                        None,
                        Some(disk_dir.clone()),
                    );
                }
                Ok(Some((slice, (next, file_key, version, ssh_host, disk_dir))))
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

#[test]
fn extract_ssh_host_accepts_safe_hosts_and_rejects_sandboxes() {
    assert_eq!(
        extract_ssh_host("sh -c 'helper=$1' reflex-stream '/Applications/Reflex.app/Contents/Resources/scripts/reflex-stream-native' /usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=15 mini2").as_deref(),
        Some("mini2")
    );
    assert_eq!(extract_ssh_host("tom@mini.local").as_deref(), Some("tom@mini.local"));
    assert!(extract_ssh_host("gcloud compute ssh vm --project=p --zone=z").is_none());
    assert!(extract_ssh_host("instabox ssh box --").is_none());
    assert!(extract_ssh_host("-oProxyCommand=bad").is_none());
    assert!(extract_ssh_host("host;id").is_none());
}

#[test]
fn disk_sparse_cache_promotes_to_done_and_reads_back() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cache_dir = dir.path().join("media-cache");
    let file = FileKey {
        core: "/tmp/test.sock".into(),
        machine: "mini2".into(),
        path: "/demo/video.mp4".into(),
    };
    let version = "1572864:11:22";
    let hash = disk_cache_hash(&file, version);
    let size = REMOTE_BLOCK + 524_288;
    let block1 = vec![0xB2u8; 524_288];
    let block0 = vec![0xA1u8; REMOTE_BLOCK as usize];

    // Write out-of-order (simulating a seek to the end first, then warming block 0).
    assert!(!write_disk_block_sync(&cache_dir, &hash, size, 1, &block1)?);
    let (_, done) = disk_paths(&cache_dir, &hash);
    assert!(!done.exists());
    assert_eq!(
        read_disk_block_sync(&cache_dir, &hash, 1, block1.len() as u64)
            .unwrap()
            .as_ref(),
        block1.as_slice()
    );
    assert!(read_disk_block_sync(&cache_dir, &hash, 0, block0.len() as u64).is_none());

    // Writing the final missing block promotes `.part` -> `.done`.
    assert!(write_disk_block_sync(&cache_dir, &hash, size, 0, &block0)?);
    assert!(done.is_file());
    assert_eq!(std::fs::metadata(&done)?.len(), size);
    assert_eq!(
        read_disk_block_sync(&cache_dir, &hash, 0, block0.len() as u64)
            .unwrap()
            .as_ref(),
        block0.as_slice()
    );
    assert_eq!(
        read_disk_block_sync(&cache_dir, &hash, 1, block1.len() as u64)
            .unwrap()
            .as_ref(),
        block1.as_slice()
    );
    Ok(())
}
