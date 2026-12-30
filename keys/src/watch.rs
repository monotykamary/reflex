use super::*;
use std::{
    process::Child,
    sync::atomic::{AtomicBool, Ordering},
};
static STOP: AtomicBool = AtomicBool::new(false);
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Relaxed);
}
fn ms(key: &str, d: i64) -> i64 {
    var(&format!("REFLEX_KEYS_{key}"))
        .parse()
        .unwrap_or(d)
        .max(0)
}
fn sleep(delay: i64) {
    let until = Instant::now() + Duration::from_millis(delay as u64);
    while !STOP.load(Ordering::Relaxed) && Instant::now() < until {
        thread::sleep((until - Instant::now()).min(Duration::from_millis(100)))
    }
}
struct Logger(bool);
impl Logger {
    fn emit(&self, msg: &str) {
        let file = root().join("watch.log");
        if file
            .metadata()
            .is_ok_and(|m| m.len() > ms("LOG_BYTES", 256 * 1024) as u64)
        {
            let _ = fs::rename(&file, file.with_extension("log.1"));
        }
        let line = format!("{} {}", chrono::Utc::now().to_rfc3339(), redact(msg));
        if let Ok(mut f) = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .open(file)
        {
            let _ = writeln!(f, "{line}");
        }
        if !self.0 {
            eprintln!("{line}")
        }
    }
}
// A separate parent guards this exact child even when watch is killed abruptly.
const GUARD: &str = r#"w=$1; shift
"$@" & c=$!
trap 'kill "$c" 2>/dev/null; wait "$c"; exit 143' TERM INT HUP
while kill -0 "$w" 2>/dev/null && kill -0 "$c" 2>/dev/null; do sleep 1; done
kill "$c" 2>/dev/null; wait "$c""#;
#[derive(Default)]
struct Daemon {
    child: Option<Child>,
    started: i64,
    next: i64,
    delay: i64,
    external: bool,
}
impl Drop for Daemon {
    fn drop(&mut self) {
        if let Some(mut c) = self.child.take() {
            if matches!(c.try_wait(), Ok(None)) {
                unsafe {
                    libc::kill(c.id() as _, libc::SIGTERM);
                }
                if !matches!(c.wait_timeout(Duration::from_secs(10)), Ok(Some(_))) {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
        }
    }
}
impl Daemon {
    fn check(&mut self, p: &Profile, l: &Logger) -> Result<()> {
        let key = &p.key;
        if let Some(c) = &mut self.child {
            let Some(status) = c.try_wait()? else {
                return Ok(());
            };
            let ran = now() - self.started;
            if ran > 600000 || self.delay == 0 {
                self.delay = 5000
            }
            l.emit(&format!(
                "{key}: Claude's daemon exited ({status}) after {} s; again in {} s",
                ran / 1000,
                self.delay / 1000
            ));
            self.next = now() + self.delay;
            self.delay = (self.delay * 2).min(600000);
            self.child = None;
        }
        if now() < self.next {
            return Ok(());
        }
        if run(p.cmd("claude").args(["daemon", "status"]), "", 30)
            .is_ok_and(|r| r.code == 0 && !r.out.trim_start().starts_with("not running"))
        {
            if !self.external {
                l.emit(&format!(
                    "{key}: Claude's daemon already runs for this config; not starting another"
                ));
            }
            self.external = true;
            self.next = now() + ms("EXTERNAL_CHECK_MS", 300000);
            return Ok(());
        }
        self.external = false;
        let log = root().join(format!("claude-{key}.log"));
        let c = p
            .cmd("sh")
            .args([
                "-c",
                GUARD,
                "reflex-keys-guard",
                &std::process::id().to_string(),
                "claude",
                "daemon",
                "run",
                "--log-file",
            ])
            .arg(&log)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        l.emit(&format!(
            "{key}: started Claude's daemon (guard pid {}), log {}",
            c.id(),
            log.display()
        ));
        self.started = now();
        self.child = Some(c);
        Ok(())
    }
}
fn core_session() -> String {
    ops::hc(
        &[
            "exec",
            "--timeout",
            "10",
            "--",
            "/bin/launchctl",
            "managername",
        ],
        "",
        15,
    )
    .ok()
    .filter(|r| r.code == 0)
    .map(|r| r.out.trim().to_string())
    .unwrap_or_default()
}
#[derive(Default)]
struct Heal {
    next: i64,
    delay: i64,
}
impl Heal {
    fn check(&mut self, l: &Logger) {
        if now() < self.next
            || os() != "darwin"
            || keychain::session() != "Aqua"
            || !keychain::problem().is_empty()
        {
            return;
        }
        let session = core_session();
        if session.is_empty() || session == "Aqua" {
            *self = Self::default();
            return;
        }
        l.emit(&format!("watch: local herdr-core is in {session} (Keychain inaccessible); restarting it into Aqua"));
        let problem = match ops::hc(&["server", "restart", "--json"], "", 30) {
            Ok(r) if r.code == 0 => {
                sleep(ms("HEAL_SETTLE_MS", 2000));
                let after = core_session();
                if after == "Aqua" {
                    l.emit("watch: local herdr-core is now in Aqua");
                    *self = Self::default();
                    return;
                }
                format!(
                    "local herdr-core is still in {} after restart",
                    or(&after, "unknown")
                )
            }
            _ => "couldn't restart local herdr-core".into(),
        };
        if self.delay == 0 {
            self.delay = ms("HEAL_BACKOFF_MS", 60000)
        }
        l.emit(&format!(
            "watch: {problem}; retrying in {} s",
            self.delay / 1000
        ));
        self.next = now() + self.delay;
        self.delay = (self.delay * 2).min(3600000);
    }
}
pub fn watch(me: &str, quiet: bool) -> Result<()> {
    for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        unsafe {
            libc::signal(sig, stop as *const () as libc::sighandler_t);
        }
    }
    mkdir(&root())?;
    let l = Logger(quiet);
    let poll = ms("POLL_MS", 15000);
    let every = ms("TICK_MS", 600000);
    let mut daemons: BTreeMap<String, Daemon> = BTreeMap::new();
    let mut heal = Heal::default();
    let mut receiver_sync: BTreeMap<String, (u64, u64, u8)> = BTreeMap::new();
    let mut prev = now();
    let mut last = 0;
    l.emit(&format!(
        "watch: started (pid {}), polling every {poll} ms, a full tick every {every} ms",
        std::process::id()
    ));
    while !STOP.load(Ordering::Relaxed) {
        let woke = now() - prev > poll + 60000;
        prev = now();
        let full = woke || now() - last >= every;
        if full {
            if woke {
                l.emit("watch: awake again")
            }
            heal.check(&l)
        }
        let mut lines = vec![];
        match ops::tick(me, !full, &mut lines) {
            Ok(()) if full => {
                last = now();
                receiver_sync.clear();
            }
            Err(e) => l.emit(&format!("watch: {e}")),
            _ => {}
        }
        if !full {
            let pending: Vec<_> = ops::receiver_behind(me)
                .into_iter()
                .filter(|(k, e, g)| {
                    receiver_sync
                        .get(k)
                        .is_none_or(|&(pe, pg, n)| (pe, pg) != (*e, *g) || n < 2)
                })
                .collect();
            if !pending.is_empty() {
                sleep(ms("SETTLE_MS", 2000));
                if !STOP.load(Ordering::Relaxed) {
                    if let Err(e) = ops::sync_receiver_acks(me) {
                        l.emit(&format!("watch: {e}"));
                    } else {
                        for (k, e, g) in pending {
                            let count = receiver_sync
                                .get(&k)
                                .filter(|&&(pe, pg, _)| (pe, pg) == (e, g))
                                .map_or(0, |&(_, _, n)| n)
                                + 1;
                            receiver_sync.insert(k, (e, g, count));
                        }
                    }
                }
            }
        }
        for line in lines {
            l.emit(&line)
        }
        let profiles = known()
            .into_iter()
            .filter(|p| p.kind == "claude" && p.load().is_ok_and(|s| s.lease.holder == me))
            .collect::<Vec<_>>();
        daemons.retain(|key, d| {
            let keep = profiles.iter().any(|p| p.key == *key);
            if !keep && d.child.is_some() {
                l.emit(&format!(
                    "{key}: stopping Claude's daemon: this Mac no longer holds it"
                ))
            }
            keep
        });
        for p in profiles {
            if let Err(e) = daemons.entry(p.key.clone()).or_default().check(&p, &l) {
                l.emit(&format!("{}: {e}", p.key))
            }
        }
        sleep(poll);
    }
    l.emit("watch: stopping");
    Ok(())
}
