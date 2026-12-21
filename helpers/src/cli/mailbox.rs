//! Outbound requests are published atomically. A moved session never retries
//! a denied request by executing it directly on the target.
use super::*;
use std::time::{Duration, Instant};
pub(super) fn moved() -> bool {
    home()
        .join(".reflex/home")
        .metadata()
        .is_ok_and(|m| m.len() > 0)
}
pub(super) fn self_id() -> Result<String> {
    let path = home().join(".reflex/id");
    if let Ok(id) = fs::read_to_string(&path) {
        if !id.trim().is_empty() {
            return Ok(id.trim().into());
        }
    }
    let parent = path.parent().unwrap();
    fs::create_dir_all(parent)?;
    let host = output(Command::new("hostname").arg("-s"))
        .or_else(|_| output(&mut Command::new("hostname")))?;
    let id = format!("{host}-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    writeln!(tmp, "{id}")?;
    if path.metadata().is_ok_and(|s| s.len() == 0) {
        tmp.persist(&path)?;
    } else if let Err(e) = tmp.persist_noclobber(&path) {
        if e.error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(e.into());
        }
    }
    Ok(fs::read_to_string(path)?.trim().into())
}
struct Pending([PathBuf; 4]);
impl Drop for Pending {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = fs::remove_file(p);
        }
    }
}
pub(super) fn ask_home(
    op: &str,
    seconds: u64,
    pairs: &[(&str, &str)],
    list: &[String],
) -> Result<()> {
    interruptible(async {
        let base = home().join(".reflex");
        let dir = directory()?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        let now = chrono::Utc::now().timestamp() as u64;
        let origin = match fs::read(base.join("home")) {
            Ok(b) if !b.is_empty() => serde_json::from_slice::<Value>(&b)?,
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => Value::Null,
        };
        let mut req = json!({"id":id,"op":op,"pane":env::var("HC_TERMINAL_ID").unwrap_or_default(),
        "cwd":env::current_dir()?,"at":now,"until":now.checked_add(seconds).context("invalid timeout")?,
        "home":origin["home"].as_str().unwrap_or(""),"origin":origin["origin"].as_str().unwrap_or(""),"paths":list});
        for &(k, v) in pairs {
            req[k] = v.into()
        }
        let pending = Pending([
            dir.join(format!("out/{id}.json")),
            dir.join("alive").join(&id),
            dir.join(format!("in/{id}.json")),
            dir.join(format!("taken/{id}.json")),
        ]);
        let [out, alive, reply, _] = &pending.0;
        let mut tmp = tempfile::NamedTempFile::new_in(dir.join("out"))?;
        writeln!(tmp, "{req}")?;
        let heart = fs::File::create_new(alive)?;
        tmp.persist_noclobber(out)?;
        let start = Instant::now();
        while !reply.is_file() {
            ensure!(start.elapsed().as_secs()<seconds,"no Reflex answered in {seconds} s (is the Mac that moved this session awake, with Reflex running?)");
            heart.set_modified(std::time::SystemTime::now())?;
            tokio::time::sleep(Duration::from_secs(1)).await
        }
        let v: Value = serde_json::from_slice(&fs::read(reply)?)?;
        for key in ["message", "output"] {
            if let Some(s) = v[key].as_str() {
                println!("{s}")
            }
        }
        let code = v["code"]
            .as_i64()
            .or_else(|| v["code"].as_str()?.parse().ok())
            .unwrap_or_else(|| {
                if v["ok"] == 1 || v["ok"] == true {
                    0
                } else {
                    1
                }
            });
        if code != 0 {
            bail!(Exit(code.try_into()?))
        }
        Ok(())
    })
}
fn portable(s: &str) -> String {
    if let Ok(rel) = Path::new(s).strip_prefix(home()) {
        if rel.as_os_str().is_empty() {
            "~".into()
        } else {
            format!("~/{}", rel.display())
        }
    } else {
        s.into()
    }
}
fn action(op: &str, target: &str, mut a: &[String], via_home: bool) -> Result<()> {
    let on = if target == "home" { "" } else { target };
    let via = via_home || target == "home" || target == "here" || moved();
    match op {
        "machines" => ask_home("machines", 60, &[], &[]),
        "ls" | "fetch" => {
            ensure!(
                if op == "ls" {
                    a.len() <= 1
                } else {
                    !a.is_empty()
                },
                "invalid paths for {op}"
            );
            let paths = if a.is_empty() {
                vec!["~".into()]
            } else {
                a.iter().map(|s| portable(s)).collect()
            };
            if via {
                return ask_home(
                    op,
                    if op == "ls" { 600 } else { 1800 },
                    &[("on", on)],
                    &paths,
                );
            }
            let mut args = if op == "ls" {
                vec!["list".into(), paths[0].clone()]
            } else {
                let mut v = vec!["bring".into(), ".".into()];
                v.extend_from_slice(a);
                v
            };
            args.extend(["--from".into(), target.into()]);
            transfer::run(&args)
        }
        "run" => {
            let mut cwd = None;
            let mut timeout = "120";
            while let Some(head) = a.first() {
                match head.as_str() {
                    "--cwd" => cwd = Some(a.get(1).context("missing directory")?.as_str()),
                    "--timeout" => timeout = a.get(1).context("missing timeout")?,
                    "--" => {
                        a = &a[1..];
                        break;
                    }
                    _ => break,
                }
                a = &a[2..]
            }
            ensure!(!a.is_empty(), "exec needs a command");
            let line = if a.len() == 1 || via_home {
                a.join(" ")
            } else {
                a.iter().map(|s| q(s)).collect::<Vec<_>>().join(" ")
            };
            if via {
                let cwd = cwd
                    .map(portable)
                    .unwrap_or(portable(&env::current_dir()?.to_string_lossy()));
                eprintln!("Asking Reflex to run that... (the user allows it there)");
                return ask_home(
                    "run",
                    timeout
                        .parse::<u64>()?
                        .checked_add(1800)
                        .context("invalid timeout")?,
                    &[
                        ("on", on),
                        ("command", &line),
                        ("dir", &cwd),
                        ("timeout", timeout),
                    ],
                    &[],
                );
            }
            let mut args = vec![
                "run-at".into(),
                "--from".into(),
                target.into(),
                "--timeout".into(),
                timeout.into(),
            ];
            if let Some(cwd) = cwd {
                args.extend(["--cwd".into(), cwd.into()])
            }
            args.extend(["--".into(), line]);
            transfer::run(&args)
        }
        _ => bail!("expected fetch, ls, run or machines"),
    }
}
const BEAT_TTL: u64 = 15;
const CLAIM_TTL: u64 = 1800;
const MAX_MESSAGE: u64 = 8 << 20;

gdp_wired_macros::gdp_fun! {
    pub fn Delivery {
        inputs { stale:Bool, expired:Bool, owner:Bool, unaddressed:Bool, local:Bool, age:Nat }
        returns {
            discard:bool = stale || expired,
            offer:bool = !stale && !expired && (owner || age > 20 || (unaddressed && (local || age >= 5)))
        }
        law fresh("abandoned and expired requests are never offered") { (stale || expired) => !out.offer }
        law priority("the addressed owner has priority for twenty seconds") {
            (!owner && !unaddressed && age <= 20) => !out.offer
        }
        law grace("unaddressed remote requests wait for a local listener") {
            (!local && unaddressed && !owner && age < 5) => !out.offer
        }
        law fallback("live unclaimed requests eventually reach any listener") {
            (!expired && !stale && age > 20) => out.offer
        }
    }
}

// Register handlers before publishing anything. Dropping the future unwinds
// the pending files and cancels an outstanding hc long poll on all three signals.
fn interruptible(future: impl std::future::Future<Output = Result<()>>) -> Result<()> {
    use tokio::signal::unix::{signal, SignalKind};
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let mut interrupt = signal(SignalKind::interrupt())?;
            let mut hangup = signal(SignalKind::hangup())?;
            let mut terminate = signal(SignalKind::terminate())?;
            tokio::select! {
                biased;
                _=interrupt.recv()=>Err(Exit(130).into()),
                _=hangup.recv()=>Err(Exit(130).into()),
                _=terminate.recv()=>Err(Exit(130).into()),
                r=future=>r
            }
        })
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
fn directory() -> Result<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    let d = home().join(".reflex/bus");
    for dir in [
        d.clone(),
        d.join("alive"),
        d.join("out"),
        d.join("taken"),
        d.join("in"),
    ] {
        ensure!(
            !dir.is_symlink(),
            "refusing linked mailbox {}",
            dir.display()
        );
        fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(dir)?;
    }
    Ok(d)
}
fn timestamp(p: &Path) -> Option<u64> {
    let m = p.symlink_metadata().ok()?;
    if !m.is_file() {
        return None;
    }
    Some(
        m.modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    )
}
fn clock() -> u64 {
    chrono::Utc::now().timestamp() as u64
}

fn accepted_path(path: &str) -> bool {
    let Some((folder, name)) = path.split_once('/') else {
        return false;
    };
    match folder {
        "out" | "taken" | "in" => {
            name.strip_suffix(".json").is_some_and(valid_id) || path == "in/.json"
        }
        "alive" => valid_id(name.strip_suffix(".cua").unwrap_or(name)),
        _ => false,
    }
}

#[derive(Default)]
struct Snapshot {
    now: u64,
    modified: std::collections::BTreeMap<String, u64>,
    messages: std::collections::BTreeMap<String, Value>,
}
impl Snapshot {
    fn load(root: &Path) -> Result<Self> {
        use std::os::unix::fs::OpenOptionsExt;
        let mut result = Self::default();
        for folder in ["out", "taken", "in", "alive"] {
            for file in fs::read_dir(root.join(folder))? {
                let file = file?;
                let key = format!("{folder}/{}", file.file_name().to_string_lossy());
                if !accepted_path(&key) {
                    continue;
                }
                let Some(stamp) = timestamp(&file.path()) else {
                    continue;
                };
                if folder == "out" {
                    if let Ok(stream) = fs::OpenOptions::new()
                        .read(true)
                        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                        .open(file.path())
                    {
                        if let Ok(value) = serde_json::from_reader(std::io::BufReader::new(
                            stream.take(MAX_MESSAGE),
                        )) {
                            result.messages.insert(key.clone(), value);
                        }
                    }
                }
                result.modified.insert(key, stamp);
            }
        }
        result.now = clock();
        Ok(result)
    }

    fn legacy(text: &str) -> Result<Self> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let mut lines = text.lines();
        let mut result = Self {
            now: lines.next().context("missing mailbox clock")?.parse()?,
            ..Self::default()
        };
        for row in lines {
            let mut fields = row.splitn(3, '\t');
            let key = fields.next().unwrap_or("");
            if !accepted_path(key) {
                continue;
            }
            let Some(stamp) = fields.next().and_then(|v| v.parse().ok()) else {
                continue;
            };
            result.modified.insert(key.into(), stamp);
            if key.starts_with("out/") {
                let Some(encoded) = fields.next() else {
                    continue;
                };
                if let Ok(raw) = STANDARD.decode(encoded) {
                    if let Ok(msg) = serde_json::from_slice(&raw) {
                        result.messages.insert(key.into(), msg);
                    }
                }
            }
        }
        Ok(result)
    }
    fn age(&self, key: &str) -> Option<u64> {
        self.modified.get(key).map(|t| self.now.saturating_sub(*t))
    }

    fn plan(&self, owner: &str, local: bool) -> Plan {
        let mut plan = Plan::default();
        for (path, &stamp) in &self.modified {
            let age = self.now.saturating_sub(stamp);
            let (folder, name) = path.split_once('/').unwrap();
            match folder {
                "in" if age > 600 => plan.delete(path, stamp),
                "alive" if name.ends_with(".cua") && age > 300 => plan.delete(path, stamp),
                "taken" if age > CLAIM_TTL => {
                    if self.modified.contains_key(&format!("in/{name}")) {
                        // Never replay an answered request once its reply expires.
                        plan.delete(path, stamp);
                    } else if !self.modified.contains_key(&format!("out/{name}")) {
                        plan.retry.push((name.into(), stamp));
                    } else if age > 86400 {
                        plan.delete(path, stamp)
                    }
                }
                "out" => {
                    let id = name.strip_suffix(".json").unwrap();
                    let beat = format!("alive/{id}");
                    let msg = self.messages.get(path).filter(|v| v["id"] == id);
                    let target = msg.and_then(|v| v["home"].as_str());
                    let until = msg.and_then(|v| v["until"].as_u64()).unwrap_or(0);
                    let decision = Delivery::run(&DeliveryInput {
                        stale: self
                            .age(&beat)
                            .map_or(age > CLAIM_TTL, |age| age > BEAT_TTL),
                        expired: until != 0 && self.now > until,
                        owner: target == Some(owner),
                        unaddressed: target == Some(""),
                        local,
                        age,
                    });
                    if decision.discard {
                        plan.delete(path, stamp);
                        if let Some(t) = self.modified.get(&beat) {
                            plan.delete(&beat, *t)
                        }
                    } else if decision.offer {
                        if let Some(msg) = msg {
                            plan.offer.push(msg.clone())
                        }
                    }
                }
                _ => (),
            }
        }
        plan
    }
}

#[derive(Default)]
struct Plan {
    delete: Vec<(String, u64)>,
    retry: Vec<(String, u64)>,
    offer: Vec<Value>,
}
impl Plan {
    fn delete(&mut self, key: &str, t: u64) {
        self.delete.push((key.to_owned(), t));
    }
    fn apply(&self, root: &Path) {
        for (name, t) in &self.retry {
            let src = root.join("taken").join(name);
            let dst = root.join("out").join(name);
            if timestamp(&src) == Some(*t) && !root.join("in").join(name).exists() && !dst.exists()
            {
                let _ = fs::rename(src, dst);
            }
        }
        for (path, t) in &self.delete {
            let p = root.join(path);
            if timestamp(&p) == Some(*t) {
                let _ = fs::remove_file(p);
            }
        }
    }
    async fn legacy(&self, m: &str) -> Result<()> {
        if self.delete.is_empty() && self.retry.is_empty() {
            return Ok(());
        }
        let mut commands = String::from(FS_PROLOGUE);
        // Only paths admitted by accepted_path and numeric mtimes enter this
        // batch. Compare mtimes again to avoid deleting a newer reply.
        for (name, t) in &self.retry {
            commands.push_str(&format!("if [ \"$(stamp taken/{name})\" = {t} ] && [ ! -e in/{name} ] && [ ! -e out/{name} ]; then mv taken/{name} out/{name}; fi\n"));
        }
        for (path, t) in &self.delete {
            commands.push_str(&format!(
                "if [ \"$(stamp {path})\" = {t} ]; then rm -f {path}; fi\n"
            ));
        }
        remote_output(m, &commands).await?;
        Ok(())
    }
}

const FS_PROLOGUE: &str = r#"umask 077
cd "$HOME/.reflex/bus" || exit 1
stamp() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }
"#;

// Unmanaged peers need only a POSIX shell and standard filesystem tools.
// Expiry, ownership, recovery and polling stay in this process. Never fetch
// private CUA payloads or the content of somebody else's reply.
const INVENTORY: &str = r#"date +%s
for f in out/*.json taken/*.json in/*.json in/.json alive/*; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    case "$f" in *[!A-Za-z0-9_./-]*) continue;; esac
    t=$(stamp "$f") || continue
    printf '%s\t%s\t' "$f" "$t"
    case "$f" in out/*) head -c 8388608 "$f" | base64 | tr -d '\r\n';; esac
    printf '\n'
done"#;
const PEER: &str = r#"for p in "$HOME/.local/bin/reflex-helper" "$HOME/.local/lib/reflex/scripts/reflex-helper" "/Applications/Reflex.app/Contents/Resources/scripts/reflex-helper"; do
    if [ -x "$p" ] && [ "$("$p" cli bus _protocol </dev/null 2>/dev/null)" = 1 ]; then exec "$p" cli bus "#;

async fn remote_output(machine: &str, script: &str) -> Result<String> {
    let mut c = rsh_raw(machine, script);
    c.stdin(Stdio::null());
    let result = tokio::process::Command::from(c)
        .kill_on_drop(true)
        .output()
        .await?;
    ensure!(
        result.status.success(),
        "mailbox poll failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    Ok(String::from_utf8(result.stdout)?)
}
async fn listen(peer: Option<&str>, owner: &str, seconds: u32, local: bool) -> Result<()> {
    let start = Instant::now();
    let limit = Duration::from_secs(seconds.into());
    let root = if let Some(machine) = peer {
        let script = format!(
            "{PEER}_listen {} {seconds}; fi\ndone\nprintf 'legacy\\n'\n",
            q(owner)
        );
        let result = remote_output(machine, &script).await?;
        if result != "legacy\n" {
            print!("{result}");
            return Ok(());
        }
        None
    } else {
        Some(directory()?)
    };
    let mut retried = false;
    loop {
        let snapshot = if let Some(d) = &root {
            Snapshot::load(d)?
        } else {
            let script=format!("umask 077; mkdir -p \"$HOME/.reflex/bus\" || exit 1\n{FS_PROLOGUE}mkdir -p out in taken alive || exit 1\n{INVENTORY}");
            Snapshot::legacy(&remote_output(peer.unwrap(), &script).await?)?
        };
        let plan = snapshot.plan(owner, local);
        if let Some(d) = &root {
            plan.apply(d)
        } else {
            plan.legacy(peer.unwrap()).await?;
        }
        if seconds == 0 {
            return Ok(());
        }
        if !plan.offer.is_empty() {
            for msg in plan.offer {
                println!("{msg}")
            }
            return Ok(());
        }
        if !retried && !plan.retry.is_empty() {
            retried = true;
            continue;
        }
        if start.elapsed() >= limit {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_secs(1).min(limit.saturating_sub(start.elapsed()))).await;
        if start.elapsed() >= limit {
            return Ok(());
        }
    }
}

fn local_bus(op: &str, id: &str, body: &[u8]) -> Result<()> {
    let d = directory()?;
    let name = format!("{id}.json");
    let taken = d.join("taken").join(&name);
    match op {
        "alive" => ensure!(
            timestamp(&d.join("alive").join(id))
                .is_some_and(|t| clock().saturating_sub(t) <= BEAT_TTL),
            "inactive request"
        ),
        "claim" => {
            let out = d.join("out").join(&name);
            ensure!(
                timestamp(&out).is_some() && !taken.exists(),
                "request unavailable"
            );
            fs::rename(out, &taken)?;
            if let Ok(f) = fs::File::open(taken) {
                let _ = f.set_modified(std::time::SystemTime::now());
            }
        }
        "reply" => {
            let mut tmp = tempfile::NamedTempFile::new_in(d.join("in"))?;
            tmp.write_all(body)?;
            tmp.persist(d.join("in").join(name))?;
            let _ = fs::remove_file(taken);
        }
        _ => bail!("unknown mailbox operation"),
    }
    Ok(())
}
fn bus(a: &[String]) -> Result<()> {
    let op = arg(a, 0);
    if op == "_protocol" {
        println!("1");
        return Ok(());
    }
    let m = a.get(1).context("bus requires a machine")?;
    let id = arg(a, 2);
    if matches!(op, "listen" | "_listen") {
        let seconds = if id.is_empty() {
            240
        } else {
            id.parse::<u32>()?
        };
        if op == "_listen" {
            return interruptible(listen(None, m, seconds, false));
        }
        return interruptible(listen(
            (m != ".").then_some(m),
            &self_id()?,
            seconds,
            m == ".",
        ));
    }
    ensure!(valid_id(id), "invalid bus id");
    let mut body = vec![];
    if op == "reply" {
        if let Some(s) = a.get(3) {
            body.extend_from_slice(s.as_bytes())
        } else {
            std::io::stdin().read_to_end(&mut body)?;
        }
    }
    if m == "." {
        return local_bus(op, id, &body);
    }
    let fallback=match op{
        "alive"=>format!(r#"a="alive/$id"; [ -f "$a" ] && [ ! -L "$a" ] && [ $(( $(date +%s) - $(stamp "$a") )) -le {BEAT_TTL} ]"#),
        "claim"=>r#"mkdir -p taken && [ ! -e "taken/$id.json" ] && mv "out/$id.json" "taken/$id.json" && touch -c "taken/$id.json""#.into(),
        "reply"=>r#"mkdir -p in || exit 1
tmp=$(mktemp "in/$id.XXXXXXXX") || exit 1
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" && mv "$tmp" "in/$id.json" && rm -f "taken/$id.json""#.into(),
        _=>bail!("bus listen|claim|alive|reply MACHINE ..."),
    };
    let script = format!("{PEER}{op} . {id}; fi\ndone\n{FS_PROLOGUE}id={id}\n{fallback}");
    if op == "reply" {
        rsh_input(m, &script, &body)?;
    } else {
        rsh(m, &script)?;
    }
    Ok(())
}
pub(super) fn run(a: &[String]) -> Result<()> {
    let cmd = arg(a, 0);
    let sub = arg(a, 1);
    match cmd {
        "id" => {
            println!("{}", self_id()?);
            Ok(())
        }
        "bus" => bus(&a[1..]),
        "exec" if a.len() >= 3 => action("run", sub, &a[2..], false),
        "files" if a.len() >= 3 => {
            let dst = &a[2];
            if sub == "push" {
                ensure!(
                    dst != "home" && a.len() > 3,
                    "files push requires a connected machine name and paths"
                );
                let mut args = vec!["bring".into()];
                args.extend_from_slice(&a[2..]);
                return transfer::run(&args);
            }
            ensure!(
                matches!(sub, "ls" | "fetch"),
                "files push|fetch|ls MACHINE PATH..."
            );
            action(sub, dst, &a[3..], false)
        }
        "home" | "on" => {
            let (on, i) = if cmd == "on" {
                (sub, 2)
            } else if sub == "--on" {
                (arg(a, 2), 3)
            } else {
                ("", 1)
            };
            ensure!(a.len() > i, "home [--on NAME] fetch|ls|run|machines");
            action(&a[i], on, &a[i + 1..], true)
        }
        "move" => {
            let i = if sub == "self" { 2 } else { 1 };
            ensure!(
                arg(a, i) == "--to" && !arg(a, i + 1).is_empty(),
                "move self --to MACHINE [PATH...]"
            );
            ensure!(
                env::var("HC_TERMINAL_ID").is_ok_and(|s| !s.is_empty()),
                "not in a herdr-core terminal (no HC_TERMINAL_ID)"
            );
            let mut paths = vec![];
            for p in &a[i + 2..] {
                let abs = env::current_dir()?.join(p);
                ensure!(abs.exists(), "no {p} here");
                let full = if let (Some(parent), Some(file)) = (abs.parent(), abs.file_name()) {
                    parent.canonicalize()?.join(file)
                } else {
                    abs.canonicalize()?
                };
                paths.push(full.display().to_string())
            }
            ask_home("move", 60, &[("to", &a[i + 1])], &paths)
        }
        _ => bail!("invalid {cmd} arguments (reflex --help)"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delivery_proof() {
        let v = gdp_wired::prove_decision(&Delivery::machine(), &Delivery::laws());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
    }
}
