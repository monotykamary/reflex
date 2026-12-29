//! One newline-framed request to the owning daemon. Routing and unread state
//! always belong to reflexd, including when this CLI is run by a remote bus.
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    env,
    io::{self, BufRead, BufReader, ErrorKind, Read, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    thread::sleep,
    time::{Duration, Instant},
};

fn get(k: &str) -> String {
    env::var(k).unwrap_or_default()
}
fn first(p: &Value, keys: &[&str]) -> String {
    keys.iter()
        .filter_map(|k| p.get(*k)?.as_str())
        .find(|v| !v.is_empty())
        .unwrap_or("")
        .to_owned()
}
fn array<'a>(p: &'a Value, k: &str) -> &'a [Value] {
    p[k].as_array().map(Vec::as_slice).unwrap_or_default()
}
fn can_retry_after_send(q: &Value) -> bool {
    match q["op"].as_str().unwrap_or("") {
        "post" | "reply" => q["idempotencyKey"]
            .as_str()
            .is_some_and(|k| !k.trim().is_empty()),
        "feed" => q["peek"] == true,
        "ack" | "resolve" | "dismiss" | "snooze" | "subscribe" | "unsubscribe" | "sync"
        | "events" | "subscriptions" | "actions" | "show" | "lookup" | "prefs" | "rename"
        | "reparent" | "hint" => true,
        _ => false,
    }
}

fn transient_io(kind: ErrorKind) -> bool {
    matches!(
        kind,
        ErrorKind::NotFound
            | ErrorKind::ConnectionRefused
            | ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::BrokenPipe
            | ErrorKind::UnexpectedEof
            | ErrorKind::WouldBlock
            | ErrorKind::TimedOut
            | ErrorKind::Interrupted
    )
}

fn feed_wait_budget() -> Duration {
    let ms = env::var("REFLEX_FEED_WAIT_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(|v| v.clamp(100, 30_000))
        .unwrap_or(18_000);
    Duration::from_millis(ms)
}

fn query(q: &Value) -> Result<Value> {
    let path = env::var_os("REFLEX_FEED_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = get("HOME");
            let real = home.split("/.reflex/profiles/").next().unwrap_or(&home);
            env::var_os("REFLEX_DATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(real).join("Library/Application Support/Reflex"))
                .join("feed.sock")
        });
    if !path.exists()
        && env::var_os("REFLEX_FEED_SOCKET").is_none()
        && !path.parent().is_some_and(Path::is_dir)
    {
        bail!("reflexd is not listening at {}", path.display());
    }
    let deadline = Instant::now() + feed_wait_budget();
    let mut delay = 50u64;
    let payload = format!("{q}\n");
    let retry_send = can_retry_after_send(q);
    loop {
        let mut sock = match UnixStream::connect(&path) {
            Ok(s) => s,
            Err(e) if transient_io(e.kind()) && Instant::now() < deadline => {
                sleep(Duration::from_millis(delay));
                delay = (delay * 2).min(500);
                continue;
            }
            Err(e) => {
                return Err(e)
                    .with_context(|| format!("reflexd is not listening at {}", path.display()));
            }
        };
        sock.set_read_timeout(Some(Duration::from_secs(20)))?;
        sock.set_write_timeout(Some(Duration::from_secs(20)))?;
        let exchange = (|| -> io::Result<String> {
            sock.write_all(payload.as_bytes())?;
            let _ = sock.shutdown(std::net::Shutdown::Write);
            let mut line = String::new();
            BufReader::new(sock).take(64 << 20).read_line(&mut line)?;
            if line.is_empty() {
                return Err(io::Error::new(
                    ErrorKind::UnexpectedEof,
                    "empty response from reflexd",
                ));
            }
            Ok(line)
        })();
        let line = match exchange {
            Ok(l) => l,
            Err(e) if retry_send && transient_io(e.kind()) && Instant::now() < deadline => {
                sleep(Duration::from_millis(delay));
                delay = (delay * 2).min(500);
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        let r: Value = serde_json::from_str(&line).context("invalid response from reflexd")?;
        ensure!(
            r["ok"] == true,
            "{}",
            r["error"].as_str().unwrap_or("feed request failed")
        );
        return Ok(r);
    }
}

pub fn sync() -> Result<()> {
    let request: Value = serde_json::from_reader(io::stdin().lock().take(64 << 20))?;
    ensure!(request["op"] == "sync", "expected feed sync request");
    let response = query(&request)?;
    let mut out = flate2::write::GzEncoder::new(io::stdout().lock(), flate2::Compression::fast());
    serde_json::to_writer(&mut out, &response)?;
    out.finish()?.flush()?;
    Ok(())
}

fn post(p: &Value, full: bool) {
    let text = |k: &str| p[k].as_str().unwrap_or("");
    let urgent = if first(p, &["urgency", "userUrgency"]) == "urgent" {
        "URGENT "
    } else {
        ""
    };
    let status = match text("status") {
        "" | "open" => String::new(),
        s => format!(" ({s})"),
    };
    println!(
        "{}  [{urgent}{}]{status}  {}",
        text("id"),
        text("kind").to_uppercase(),
        text("title")
    );
    if p["ackRequired"] == true {
        println!("  After handling, run `reflex feed ack {}`", text("id"));
    }
    let mut meta = vec![first(p, &["author", "authorName"]), text("project").into()];
    if !text("machine").is_empty() {
        meta.push(format!("@{}", text("machine")))
    }
    if let Some(d) = p["at"]
        .as_i64()
        .and_then(chrono::DateTime::from_timestamp_millis)
    {
        meta.push(d.with_timezone(&chrono::Local).format("%H:%M").to_string())
    }
    meta.push(first(p, &["reason", "userReason"]));
    meta.retain(|v| !v.is_empty());
    if !meta.is_empty() {
        println!("  {}", meta.join(" · "))
    }
    let mut lines = text("body").trim().lines();
    for l in lines.by_ref().take(if full { usize::MAX } else { 6 }) {
        println!("  {l}")
    }
    let n = lines.count();
    if n > 0 {
        println!(
            "  … ({n} more lines — run `reflex feed show {}`)",
            text("id")
        )
    }
    for m in array(p, "media") {
        println!(
            "  media: {}:{}",
            first(m, &["kind"]),
            first(m, &["displayPath", "path"])
        );
        if full {
            if let Some(hash) = m["sha256"].as_str() {
                println!("    sha256 {hash}");
            }
            if let Some(results) = m["playback"].as_object() {
                for (host, receipt) in results {
                    println!("    {host} · {}", first(receipt, &["result"]));
                }
            }
        }
    }
    for o in array(p, "options") {
        println!("  {}. {}", first(o, &["key"]), first(o, &["label"]))
    }
    let rs = array(p, "replies");
    for r in rs
        .iter()
        .skip(if full { 0 } else { rs.len().saturating_sub(8) })
    {
        let mut parts = vec![];
        if let Some(i) = r["mediaIndex"].as_u64() {
            parts.push(
                r["mediaCount"]
                    .as_u64()
                    .map(|n| format!("{i}/{n}"))
                    .unwrap_or_else(|| format!("slide {i}")),
            )
        }
        if let Some(path) = r["mediaDisplayPath"].as_str() {
            parts.push(path.to_owned())
        }
        let tag = if parts.is_empty() {
            String::new()
        } else {
            format!(" [{}]", parts.join(" · "))
        };
        print!(
            "  ↳ {}{tag}: {}",
            first(r, &["authorLabel", "author"]),
            first(r, &["body"])
        );
        for image in array(r, "images") {
            print!(" [image: {}]", image.as_str().unwrap_or(""))
        }
        println!()
    }
}
fn attachment_digest(path: &std::path::Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let meta = path.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash).ok()?;
    Some(format!("{:x}", hash.finalize()))
}

fn parse(args: &[String]) -> Result<Option<(Value, bool)>> {
    let mut it = args.iter().map(String::as_str).peekable();
    let cmd = it.next().unwrap_or("feed");
    let op = if cmd == "post" {
        "post"
    } else if it.peek().is_some_and(|s| !s.starts_with('-')) {
        it.next().unwrap()
    } else {
        "feed"
    };
    if op == "help" || (op == "post" && it.peek().is_none()) {
        return Ok(None);
    }
    let mut q = json!({"op":op});
    let mut pane = get("HC_TERMINAL_ID");
    if pane.is_empty() {
        pane = get("HERDR_PANE_ID")
    }
    let mut pos = vec![];
    let mut as_json = false;
    let mut cwd = env::current_dir()?.display().to_string();
    if op == "post" {
        q = json!({"op":"post","body":"","kind":"update","mentions":[],"options":[],"tags":[],"media":[]})
    }
    if op == "feed" {
        q = json!({"op":"feed","scope":"","peek":false,"urgentOnly":false,"includeClosed":false,"limit":12,"project":""})
    }
    while let Some(a) = it.next() {
        let mut val = || it.next().with_context(|| format!("{a} requires a value"));
        match (op, a) {
            (_, "--help" | "-h") => return Ok(None),
            (_, "--json") => as_json = true,
            (_, "--pane") => pane = val()?.trim().into(),
            ("post", "--body" | "-b") => {
                let v = val()?;
                q["body"] = json!(if v == "-" {
                    io::read_to_string(io::stdin())?
                } else {
                    v.to_string()
                })
            }
            ("rename", "--on") => {
                let machine = val()?;
                ensure!(
                    q["machine"].is_null() && !machine.is_empty() && !machine.contains('/'),
                    "provide one machine"
                );
                q["machine"] = json!(machine);
            }
            ("reparent", "--under" | "--root") => {
                ensure!(
                    q["under"].is_null(),
                    "choose one of --under PARENT or --root"
                );
                q["under"] = if a == "--root" {
                    json!("")
                } else {
                    let parent = val()?.trim();
                    ensure!(
                        !parent.is_empty() && !parent.starts_with('-'),
                        "missing parent"
                    );
                    json!(parent)
                };
            }
            ("post", "--idempotency-key") => {
                let key = val()?.trim();
                ensure!(
                    !key.is_empty() && key.len() <= 256,
                    "key must be 1–256 bytes"
                );
                q["idempotencyKey"] = json!(key);
            }
            ("post", "--kind" | "-k") => q["kind"] = json!(val()?),
            ("post", "--tag" | "-t" | "--for" | "--mention") => {
                let k = if matches!(a, "--tag" | "-t") {
                    "tags"
                } else {
                    "mentions"
                };
                q[k].as_array_mut().unwrap().extend(
                    val()?
                        .split(',')
                        .map(str::trim)
                        .filter(|v| !v.is_empty())
                        .map(Value::from),
                );
            }
            ("post", "--media" | "--artifact" | "-m" | "--option" | "-o") => {
                let k = if matches!(a, "--option" | "-o") {
                    "options"
                } else {
                    "media"
                };
                q[k].as_array_mut().unwrap().push(json!(val()?));
            }
            ("post", "--reply-to") => {
                let addr = val()?.trim();
                ensure!(!addr.is_empty(), "--reply-to requires a live pane");
                q["replyPane"] = json!(addr)
            }
            ("post", "--cwd") => cwd = val()?.trim().into(),
            (
                "post",
                "--name" | "--harness" | "--session" | "--thread" | "--machine" | "--supersedes",
            ) => {
                let k = match a {
                    "--name" => "authorName",
                    "--harness" => "authorKind",
                    "--session" => "authorSession",
                    "--thread" => "threadId",
                    _ => &a[2..],
                };
                q[k] = json!(val()?.trim())
            }
            ("reply", "--body" | "-b") => {
                ensure!(q["body"].is_null(), "provide one reply body");
                q["body"] = json!(val()?.trim());
            }
            ("reply", "--choice" | "-c") => q["choiceKey"] = json!(val()?.trim()),
            ("reply", "--resolve" | "--keep-open") => q["resolve"] = json!(a == "--resolve"),
            ("reply", "--media" | "-m") => q["mediaPath"] = json!(val()?.trim()),
            ("reply", "--image" | "-i") => {
                let v = val()?.trim();
                let path = v
                    .strip_prefix("~/")
                    .map(|p| PathBuf::from(get("HOME")).join(p))
                    .unwrap_or_else(|| PathBuf::from(v));
                if q["images"].is_null() {
                    q["images"] = json!([])
                }
                q["images"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!(std::path::absolute(path)?));
            }
            ("reply", "--slide") => {
                let mut bits = val()?.split('/');
                q["mediaIndex"] = json!(bits.next().unwrap().parse::<u64>()?);
                if let Some(n) = bits.next() {
                    q["mediaCount"] = json!(n.parse::<u64>()?)
                }
            }
            ("resolve", "--note") => q["note"] = json!(val()?),
            ("dismiss", "--less") => q["lessLikeThis"] = json!(true),
            ("subscribe" | "unsubscribe", "--project" | "--tag" | "--from") => {
                ensure!(q["scope"].is_null(), "choose one subscription selector");
                q["scope"] = json!(&a[2..]);
                q["key"] = json!(val()?.trim());
            }
            ("subscribe", "--eager" | "--lazy" | "--silent" | "--digest") => {
                ensure!(q["mode"].is_null(), "choose one delivery mode");
                q["mode"] = json!(&a[2..]);
                if a == "--digest" {
                    let seconds = val()?.parse::<u64>()?;
                    ensure!(
                        (1..=86400).contains(&seconds),
                        "digest interval must be 1–86400 seconds"
                    );
                    q["seconds"] = json!(seconds);
                }
            }
            ("feed", "--offset") => q["offset"] = json!(val()?.parse::<u64>()?),
            ("show", "--reply") => {
                let id = val()?.trim();
                ensure!(!id.is_empty(), "reply ID required");
                q["replyId"] = json!(id);
                q["peek"] = json!(true);
                as_json = true;
            }
            ("feed" | "show", "--peek") => q["peek"] = json!(true),
            ("feed", "--closed") => q["includeClosed"] = json!(true),
            ("feed", "--urgent") => q["urgentOnly"] = json!(true),
            ("feed", "--children" | "--all" | "--user") => q["scope"] = json!(&a[2..]),
            ("feed", "--project") => q["project"] = json!(val()?.trim()),
            ("actions", "--public-key") => q["publicKey"] = json!(val()?.trim()),
            ("events", "--cursor") => q["cursor"] = json!(val()?),
            ("feed" | "events", "--limit") => q["limit"] = json!(val()?.parse::<i64>()?.max(1)),
            (_, v) if !v.starts_with('-') => pos.push(v),
            _ => bail!("reflex {op}: unknown option {a:?}"),
        }
    }
    if op == "post" || (op == "reply" && !pane.is_empty()) {
        q["cwd"] = json!(cwd);
        let spec = get("REFLEX_HARNESS_PROFILE");
        let (kind, profile) = spec
            .strip_suffix(']')
            .and_then(|v| v.split_once('['))
            .unwrap_or((&spec, ""));
        let mut session = get("CLAUDE_SESSION_ID");
        if session.is_empty() {
            session = get("REFLEX_SESSION_ID")
        }
        for (k, v) in [
            ("authorKind", kind),
            ("authorProfile", profile),
            ("authorSession", &session),
        ] {
            if !v.is_empty() && q[k].is_null() {
                q[k] = json!(v)
            }
        }
    }
    if matches!(
        op,
        "post"
            | "show"
            | "reply"
            | "profile"
            | "resolve"
            | "hint"
            | "feed"
            | "ack"
            | "subscribe"
            | "unsubscribe"
            | "subscriptions"
    ) {
        q["pane"] = json!(pane)
    }
    match op {
        "rename" => {
            ensure!(
                pos.len() == 2,
                "usage: reflex rename PANE|NAME NEW-NAME [--on MACHINE] [--json]"
            );
            q["target"] = if let Some(machine) = q["machine"].as_str() {
                ensure!(!pos[0].contains('/'), "use --on or a qualified target");
                json!(format!("{machine}/{}", pos[0]))
            } else if let Some((origin, _)) = pane.split_once('/').filter(|_| !pos[0].contains('/'))
            {
                // Remote mailbox requests carry the calling pane qualified by the home Mac.
                json!(format!("{origin}/{}", pos[0]))
            } else {
                json!(pos[0])
            };
            q["name"] = json!(pos[1]);
        }
        "reparent" => {
            ensure!(
                !pos.is_empty() && q["under"].is_string(),
                "usage: reflex reparent CHILD... (--under PARENT | --root)"
            );
            q["children"] = json!(pos);
        }
        "post" => {
            q["title"] = json!(pos.join(" ").trim());
            ensure!(
                q["title"] != "" || q["body"] != "",
                "provide a title or --body"
            )
        }
        "subscribe" | "unsubscribe" | "subscriptions" => {
            ensure!(pos.is_empty(), "unexpected subscription argument");
            ensure!(
                op != "subscribe" || q["mode"].is_string(),
                "choose --eager, --lazy, --digest SECONDS or --silent"
            );
            if q["scope"].is_null() {
                q["scope"] = json!("all");
            }
        }
        "ack" => {
            ensure!(pos.len() == 1, "provide one post ID");
            q["id"] = json!(pos[0]);
        }
        "show" | "open" | "reply" | "dismiss" | "resolve" | "snooze" => {
            ensure!(
                op == "reply" || pos.len() <= if op == "snooze" { 2 } else { 1 },
                "unexpected argument for feed {op}"
            );
            q["id"] = json!(pos.first().context("post ID required")?);
            // A pre-upgrade daemon ignores peek on show and marks the post read.
            if op == "show" && q["peek"] == true {
                q["op"] = json!("lookup");
            }
            if op == "reply" {
                if q["body"].is_null() {
                    q["body"] = json!(pos[1..].join(" ").trim())
                } else {
                    ensure!(
                        pos.len() == 1,
                        "use positional reply text or --body, not both"
                    );
                }
            }
            if op == "snooze" {
                q["minutes"] = json!(pos.get(1).unwrap_or(&"60").parse::<u64>()?)
            }
        }
        "prefs" => {
            if !pos.is_empty() {
                q["rules"] = json!(pos.join(" "))
            }
        }
        "profile" => q["brief"] = json!(pos.join(" ")),
        "actions" => {
            ensure!(
                pos.len() == 1 && q["publicKey"].as_str().is_some_and(|s| !s.is_empty()),
                "usage: reflex feed actions POST_ID --public-key ENROLLED_KEY"
            );
            q["targetId"] = json!(pos[0]);
            as_json = true;
        }
        "events" => {
            ensure!(pos.is_empty(), "unexpected events argument");
            as_json = true;
        }
        "hint" => {}
        "feed" => {
            if q["scope"] == "" {
                q["scope"] = json!(if pane.is_empty() { "user" } else { "agent" })
            }
        }
        _ => bail!("unknown feed command {op}"),
    }
    Ok(Some((q, as_json)))
}
pub fn run(args: &[String]) -> Result<()> {
    let Some((mut q, raw)) = parse(args)? else {
        print!("{}", include_str!("feed-help.txt"));
        return Ok(());
    };
    if q["op"] == "post"
        && q["machine"].as_str().unwrap_or("").is_empty()
        && !q["pane"].as_str().unwrap_or("").contains('/')
    {
        let cwd = PathBuf::from(first(&q, &["cwd"]));
        let mut digests = json!({});
        for raw in array(&q, "media").iter().take(32).filter_map(Value::as_str) {
            let path = raw
                .strip_prefix("~/")
                .map(|p| PathBuf::from(get("HOME")).join(p))
                .unwrap_or_else(|| cwd.join(raw));
            if let Some(hash) = attachment_digest(&path) {
                digests[raw] = json!(hash);
            }
        }
        if digests != json!({}) {
            q["mediaDigests"] = digests;
        }
    }
    if matches!(q["op"].as_str(), Some("post" | "reply"))
        && q["idempotencyKey"].as_str().unwrap_or("").is_empty()
    {
        q["idempotencyKey"] = json!(format!("cli-{}", uuid::Uuid::new_v4()));
    }
    let r = query(&q)?;
    if raw {
        println!("{}", serde_json::to_string_pretty(&r)?);
        return Ok(());
    }
    let id = first(&q, &["id"]);
    let pane = first(&r, &["pane"]);
    match q["op"].as_str().unwrap() {
        "post" => {
            let p = &r["post"];
            let n = array(p, "media").len();
            let info = if n > 0 {
                format!(" · {n} media preview{}", if n == 1 { "" } else { "s" })
            } else {
                String::new()
            };
            println!(
                "posted {} [{}]{info}: {}",
                first(p, &["id"]),
                first(p, &["kind"]),
                first(p, &["title"])
            );
            if let Some(addr) = p["replyPane"].as_str() {
                println!("  Replies go to {addr}");
            } else if first(p, &["authorPane", "authorSession"]).is_empty() {
                eprintln!("No automatic reply destination. Use --reply-to PANE for a live inbox.");
            }
        }
        "rename" => println!(
            "{}: {} -> {}",
            pane,
            first(&r, &["oldName"]),
            first(&r, &["name"])
        ),
        "reparent" => {
            for child in array(&r, "children") {
                println!(
                    "{} -> {}",
                    child.as_str().unwrap_or_default(),
                    r["parent"]
                        .as_str()
                        .filter(|p| !p.is_empty())
                        .unwrap_or("top level")
                );
            }
        }
        "ack" => println!("acknowledged {id}"),
        "subscribe" | "unsubscribe" | "subscriptions" => {
            let rules = array(&r, "subscriptions");
            if rules.is_empty() {
                println!("{pane} uses default delivery and pop-on-read.");
            }
            for rule in rules {
                let interval = if rule["mode"] == "digest" {
                    format!(" every {}s", rule["seconds"])
                } else {
                    String::new()
                };
                println!(
                    "{pane}  {} {}  {}{interval}",
                    first(rule, &["scope"]),
                    first(rule, &["key"]),
                    first(rule, &["mode"])
                );
            }
        }
        "lookup" if r["post"].is_null() => bail!("post unavailable or expired"),
        "show" | "lookup" => post(&r["post"], true),
        "open" => println!(
            "{}: {pane}",
            if r["resumed"] == true {
                "resumed"
            } else {
                "live"
            }
        ),
        "reply" => println!(
            "replied to {id}{}",
            if r["resumed"] == true {
                format!(" (resumed session in {pane} & delivered)")
            } else if r["delivered"] == true {
                " (delivered to agent)".into()
            } else if r["queued"] == true {
                " (queued — will deliver when agent is idle)".into()
            } else {
                String::new()
            }
        ),
        "resolve" => println!("resolved {id}"),
        "dismiss" => println!("dismissed {id}"),
        "snooze" => println!("snoozed {id} for {}m", q["minutes"]),
        "profile" => println!("updated feed brief for {pane}"),
        "prefs" => {
            let p = &r["prefs"];
            println!(
                "Rules: {}",
                p["rules"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .unwrap_or("(none)")
            );
            let v = array(p, "dismissedExamples");
            if !v.is_empty() {
                println!(
                    "Less like this: {}",
                    v.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("; ")
                )
            }
        }
        "hint" => {
            if let Some(h) = r["hint"].as_str().filter(|v| !v.is_empty()) {
                println!("{h}")
            }
        }
        _ => {
            let items = ["items", "forYou", "posts"]
                .iter()
                .find_map(|k| r[*k].as_array())
                .context("no feed items")?;
            if items.is_empty() {
                println!("For You feed is clear.")
            }
            for (i, p) in items.iter().enumerate() {
                if i > 0 {
                    println!()
                }
                post(p, false)
            }
            if let Some(n) = r["remaining"].as_u64().filter(|n| *n > 0) {
                if r["posts"].is_array() {
                    let next = q["offset"].as_u64().unwrap_or(0) + items.len() as u64;
                    println!("\n({n} more posts — use --offset {next})");
                    return Ok(());
                }
                println!("\n({n} more unread in feed — acknowledge handled items or use --peek --offset N)")
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn request(s: &[&str]) -> Value {
        parse(&s.iter().map(|s| s.to_string()).collect::<Vec<_>>())
            .unwrap()
            .unwrap()
            .0
    }
    #[test]
    fn rename_options() {
        let parse_args =
            |s: &str| parse(&s.split_whitespace().map(String::from).collect::<Vec<_>>());
        let (q, raw) = parse_args("feed rename review elmo-v2.1 --on mini --json")
            .unwrap()
            .unwrap();
        assert!(raw);
        assert_eq!(q["target"], "mini/review");
        assert_eq!(q["name"], "elmo-v2.1");
        for bad in [
            "feed rename x",
            "feed rename a b c",
            "feed rename mini/t1 y --on mini",
            "feed open a b",
            "feed snooze a 2 3",
        ] {
            assert!(parse_args(bad).is_err());
        }
    }
    #[test]
    fn reparent_options() {
        let parse_args =
            |s: &str| parse(&s.split_whitespace().map(String::from).collect::<Vec<_>>());
        let (q, _) = parse_args("feed reparent t1 worker --under lead")
            .unwrap()
            .unwrap();
        assert_eq!(q["children"], json!(["t1", "worker"]));
        assert_eq!(q["under"], "lead");
        assert_eq!(
            parse_args("feed reparent t1 --root").unwrap().unwrap().0["under"],
            ""
        );
        for bad in [
            "feed reparent --root",
            "feed reparent t1",
            "feed reparent t1 --root --under lead",
        ] {
            assert!(parse_args(bad).is_err());
        }
    }
    #[test]
    fn subscriptions() {
        let q = request(&[
            "feed",
            "subscribe",
            "--pane",
            "t1",
            "--tag",
            "build",
            "--digest",
            "60",
        ]);
        assert_eq!(
            q,
            json!({"op":"subscribe","pane":"t1","scope":"tag","key":"build","mode":"digest","seconds":60})
        );
        assert_eq!(request(&["feed", "subscribe", "--lazy"])["mode"], "lazy");
        assert_eq!(
            request(&["feed", "ack", "f1", "--pane", "t2"])["pane"],
            "t2"
        );
        for args in [
            ["--lazy", "--silent"],
            ["--digest", "0"],
            ["--digest", "86401"],
        ] {
            assert!(parse(&["feed", "subscribe", args[0], args[1]].map(String::from)).is_err());
        }
    }
    #[test]
    fn attachment_hash() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), b"abc").unwrap();
        assert_eq!(
            attachment_digest(file.path()).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
    #[test]
    fn arguments() {
        assert_eq!(
            request(&["feed", "actions", "f_test", "--public-key", "key"]),
            json!({"op":"actions","targetId":"f_test","publicKey":"key"})
        );
        assert!(parse(&["feed", "actions", "f_test"].map(String::from)).is_err());
        let peek = request(&["feed", "show", "p", "--json", "--peek"]);
        assert_eq!(peek["op"], "lookup");
        let exact = request(&["feed", "show", "p", "--reply", "r"]);
        assert_eq!(exact["op"], "lookup");
        assert_eq!(exact["replyId"], "r");
        assert_eq!(request(&["feed", "show", "p"])["op"], "show");
        assert_eq!(
            request(&["post", "trial", "--idempotency-key", "job-2"])["idempotencyKey"],
            "job-2"
        );
        assert_eq!(
            request(&["feed", "events", "--cursor", "abc:2", "--limit", "80"]),
            json!({"op":"events","cursor":"abc:2","limit":80})
        );
        let routed = request(&["post", "review", "--reply-to", "mini/t7", "--pane", "t2"]);
        assert_eq!(routed["replyPane"], "mini/t7");
        assert_eq!(routed["pane"], "t2");
        let q = request(&[
            "post",
            "review",
            "--for",
            "parent, t3",
            "--body",
            "--help",
            "-o",
            "yes",
            "-o",
            "no",
        ]);
        assert_eq!(q["mentions"], json!(["parent", "t3"]));
        assert_eq!(q["options"], json!(["yes", "no"]));
        assert_eq!(q["body"], "--help");
        let q = request(&[
            "feed",
            "reply",
            "f",
            "--slide",
            "2/3",
            "--keep-open",
            "note",
        ]);
        assert_eq!(
            request(&["feed", "reply", "f", "--body", "On it"])["body"],
            "On it"
        );
        assert_eq!(q["mediaCount"], 3);
        assert_eq!(q["resolve"], false);
        assert_eq!(
            request(&["feed", "--peek", "--children"])["scope"],
            "children"
        );
    }
    #[test]
    fn query_retries_across_restart_and_midflight_drop() {
        use std::os::unix::net::UnixListener;
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let sock = dir.path().join("feed.sock");

        // 1. Socket appears after a brief restart delay; connect retries until ready.
        let sock_late = sock.clone();
        let server = std::thread::spawn(move || {
            sleep(Duration::from_millis(160));
            let listener = UnixListener::bind(&sock_late).unwrap();
            // First connection: drop mid-flight before replying (simulates restart).
            let (mut s1, _) = listener.accept().unwrap();
            let mut buf = String::new();
            let _ = BufReader::new(&mut s1).read_line(&mut buf);
            drop(s1);
            // Second connection: reply cleanly.
            let (mut s2, _) = listener.accept().unwrap();
            let mut buf2 = String::new();
            BufReader::new(&mut s2).read_line(&mut buf2).unwrap();
            let req: Value = serde_json::from_str(&buf2).unwrap();
            assert_eq!(req["idempotencyKey"], "retry-1");
            writeln!(s2, r#"{{"ok":true,"post":{{"id":"f_1"}}}}"#).unwrap();
        });
        env::set_var("REFLEX_FEED_SOCKET", &sock);
        env::set_var("REFLEX_FEED_WAIT_MS", "3000");
        let r = query(&json!({"op":"post","title":"hi","idempotencyKey":"retry-1"})).unwrap();
        assert_eq!(r["post"]["id"], "f_1");
        server.join().unwrap();

        // 2. Non-peek pop-on-read feed must not retry after bytes were sent and connection dropped.
        let _ = std::fs::remove_file(&sock);
        let sock_pop = sock.clone();
        let server2 = std::thread::spawn(move || {
            let listener = UnixListener::bind(&sock_pop).unwrap();
            let (mut s1, _) = listener.accept().unwrap();
            let mut buf = String::new();
            let _ = BufReader::new(&mut s1).read_line(&mut buf);
            drop(s1);
        });
        sleep(Duration::from_millis(40));
        let err = query(&json!({"op":"feed","peek":false}));
        assert!(err.is_err());
        server2.join().unwrap();
        env::remove_var("REFLEX_FEED_SOCKET");
        env::remove_var("REFLEX_FEED_WAIT_MS");
    }
}
