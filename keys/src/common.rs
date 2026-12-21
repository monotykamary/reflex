use super::*;
pub fn var(k: &str) -> String {
    env::var(k).unwrap_or_default()
}
pub fn or<'a>(a: &'a str, b: &'a str) -> &'a str {
    if a.is_empty() {
        b
    } else {
        a
    }
}
pub fn os() -> String {
    or(
        &var("REFLEX_KEYS_OS"),
        if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        },
    )
    .into()
}
pub fn now() -> i64 {
    var("REFLEX_KEYS_NOW")
        .parse()
        .unwrap_or_else(|_| chrono::Utc::now().timestamp_millis())
}
pub fn date(t: &V) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(t.as_str()?)
        .ok()
        .map(|x| x.timestamp_millis())
}
pub fn ago(t: Option<i64>) -> String {
    let Some(t) = t else { return "-".into() };
    let d = t.saturating_sub(now());
    let a = d.unsigned_abs();
    let (unit, scale) = if a < 3600000 {
        ("m", 60000)
    } else if a < 172800000 {
        ("h", 3600000)
    } else {
        ("d", 86400000)
    };
    let v = format!("{}{unit}", (a + scale / 2) / scale);
    if d >= 0 {
        format!("in {v}")
    } else {
        format!("{v} ago")
    }
}
pub fn jwt(t: &V) -> Option<V> {
    let raw = t.as_str()?.split('.').nth(1)?;
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(raw.trim_end_matches('=')).ok()?).ok()
}
pub fn exp(t: &V) -> Option<i64> {
    jwt(t)?["exp"].as_i64()?.checked_mul(1000)
}
pub fn redact(s: &str) -> String {
    static REDACT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    REDACT
        .get_or_init(|| regex::Regex::new(r"[A-Za-z0-9_\-.+=]{32,}").unwrap())
        .replace_all(s, "[…]")
        .chars()
        .take(2000)
        .collect()
}
pub fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
pub fn n(v: &V, k: &str) -> u64 {
    v[k].as_u64().unwrap_or_default()
}
pub fn rows<'a>(v: &'a V, k: &str) -> &'a [V] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}
pub fn remove(v: &mut V, key: &str) {
    if let Some(o) = v.as_object_mut() {
        o.remove(key);
    }
}
pub fn hash(b: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(b))
}
pub fn read(p: &Path) -> Result<V> {
    match fs::read(p) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).with_context(|| format!("{} isn't JSON", p.display()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(V::Null),
        Err(e) => Err(e.into()),
    }
}
pub fn mkdir(p: &Path) -> Result<()> {
    Ok(fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(p)?)
}
pub fn target(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_owned())
}
pub fn atomic(p: &Path, bytes: &[u8]) -> Result<()> {
    let dest = target(p);
    let dir = dest.parent().context("missing directory")?;
    mkdir(dir)?;
    let mut file = tempfile::Builder::new()
        .prefix(".reflex-keys-")
        .tempfile_in(dir)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(&dest)?;
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}
pub fn save(p: &Path, v: &impl Serialize) -> Result<()> {
    let mut data = serde_json::to_vec_pretty(v)?;
    data.push(b'\n');
    atomic(p, &data)
}
pub fn home() -> PathBuf {
    PathBuf::from(var("HOME"))
}
pub fn root() -> PathBuf {
    env::var_os("REFLEX_KEYS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".reflex/keys"))
}
pub fn path() -> String {
    let h = home();
    format!(
        "{}:{}:{}/.local/bin:{}/.bun/bin:{}/.amp/bin:/opt/homebrew/bin:/usr/local/bin",
        var("REFLEX_KEYS_PATH"),
        var("PATH"),
        h.display(),
        h.display(),
        h.display()
    )
    .trim_start_matches(':')
    .into()
}
pub fn command(exe: &str) -> Command {
    let mut c = Command::new(exe);
    c.env("PATH", path());
    c
}
pub struct Reply {
    pub code: i32,
    pub out: String,
    pub err: String,
}
pub fn run(c: &mut Command, data: &str, secs: u64) -> Result<Reply> {
    let mut child = c
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let data = data.as_bytes().to_vec();
    let writer = thread::spawn(move || {
        let _ = stdin.write_all(&data);
    });
    fn drain(r: impl Read) -> String {
        let mut b = vec![];
        let _ = r.take(16 << 20).read_to_end(&mut b);
        String::from_utf8_lossy(&b).into_owned()
    }
    let out = thread::spawn(move || drain(&mut stdout));
    let err = thread::spawn(move || drain(&mut stderr));
    let Some(result) = child.wait_timeout(Duration::from_secs(secs))? else {
        let _ = child.kill();
        let _ = child.wait();
        bail!("command timed out")
    };
    let _ = writer.join();
    Ok(Reply {
        code: result.code().unwrap_or(-1),
        out: out.join().unwrap_or_default(),
        err: err.join().unwrap_or_default(),
    })
}

pub struct Lock {
    dir: Option<PathBuf>,
    _file: Option<fs::File>,
}
impl Lock {
    pub fn file(path: &Path) -> Result<Self> {
        mkdir(path.parent().unwrap())?;
        let f = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .read(true)
            .mode(0o600)
            .open(path)?;
        let begun = Instant::now();
        loop {
            match f.try_lock() {
                Ok(()) => {
                    return Ok(Self {
                        dir: None,
                        _file: Some(f),
                    })
                }
                Err(fs::TryLockError::WouldBlock) => {
                    ensure!(
                        begun.elapsed().as_secs() < 10,
                        "{} is locked",
                        path.display()
                    );
                    thread::sleep(Duration::from_millis(50))
                }
                Err(e) => return Err(e.into()),
            }
        }
    }
    pub fn dir(path: &Path, wait: u64, stale: u64) -> Result<Self> {
        mkdir(path.parent().unwrap())?;
        let mark = marker(path);
        let begun = Instant::now();
        loop {
            match fs::DirBuilder::new().mode(0o700).create(path) {
                Ok(()) => break,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let pid = fs::read_to_string(&mark)
                        .ok()
                        .and_then(|v| v.trim().parse::<i32>().ok())
                        .filter(|pid| *pid > 0);
                    let stale_mark=pid.is_some_and(|pid|unsafe{libc::kill(pid,0)}!=0&&std::io::Error::last_os_error().raw_os_error()==Some(libc::ESRCH));
                    let old = fs::metadata(path)
                        .and_then(|x| x.modified())
                        .ok()
                        .and_then(|x| x.elapsed().ok())
                        .is_some_and(|age| age.as_secs() > stale);
                    if stale_mark || (pid.is_none() && old) {
                        let _ = fs::remove_file(&mark);
                        let _ = fs::remove_dir(path);
                    }
                    ensure!(
                        begun.elapsed().as_secs() < wait,
                        "{} is locked (by another process); try again",
                        path.display()
                    );
                    thread::sleep(Duration::from_millis(50))
                }
                Err(e) => return Err(e.into()),
            }
        }
        let guard = Self {
            dir: Some(path.to_owned()),
            _file: None,
        };
        atomic(&mark, std::process::id().to_string().as_bytes())?;
        Ok(guard)
    }
}
fn marker(p: &Path) -> PathBuf {
    format!("{}.reflex-keys", p.display()).into()
}
impl Drop for Lock {
    fn drop(&mut self) {
        if let Some(p) = &self.dir {
            let _ = fs::remove_file(marker(p));
            let _ = fs::remove_dir(p);
        }
    }
}

pub fn machine_id() -> Result<String> {
    let file = home().join(".reflex/id");
    let existing = || {
        fs::read_to_string(&file)
            .unwrap_or_default()
            .trim()
            .to_string()
    };
    let id = existing();
    if !id.is_empty() {
        return Ok(id);
    }
    let _lock = Lock::file(&root().join("id.lock"))?;
    let id = existing();
    if !id.is_empty() {
        return Ok(id);
    }
    let id = format!(
        "{}-{:08x}",
        hostname::get()?
            .to_string_lossy()
            .split('.')
            .next()
            .unwrap(),
        rand::random::<u32>()
    );
    atomic(&file, format!("{id}\n").as_bytes())?;
    Ok(id)
}
