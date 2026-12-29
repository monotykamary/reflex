// A Codex child can borrow context, never a decision, veto reset or retry grant.
use super::{s, Value};
use gdp_wired_macros::gdp_fun;
use std::{
    fs::{File, OpenOptions},
    io::{BufRead, BufReader, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

gdp_fun! {
    pub fn Delegation {
        inputs { direct: Bool, started: Bool, ended: Bool, assigned: Bool, bounded: Bool }
        returns { include: bool = direct && started && !ended && assigned && bounded }
        law lineage("both sides must identify a live direct child") {
            out.include => (direct && started && !ended)
        }
        law limited("no missing or truncated assignment") { out.include => (assigned && bounded) }
        law available("a verified bounded assignment is usable") {
            (direct && started && !ended && assigned && bounded) => out.include
        }
    }
}

#[derive(Clone, Debug)]
struct Snapshot {
    path: PathBuf,
    stat: std::fs::Metadata,
}

impl Snapshot {
    fn same(&self, m: std::fs::Metadata) -> bool {
        m.dev() == self.stat.dev()
            && m.ino() == self.stat.ino()
            && m.len() == self.stat.len()
            && m.ctime() == self.stat.ctime()
            && m.ctime_nsec() == self.stat.ctime_nsec()
            && m.mtime() == self.stat.mtime()
            && m.mtime_nsec() == self.stat.mtime_nsec()
    }
}

#[derive(Debug)]
pub(super) struct Evidence {
    parent: Snapshot,
    resumed: Option<Snapshot>,
    pub prior: Vec<String>,
}

impl Evidence {
    pub async fn current(&self) -> bool {
        if let Some(child) = &self.resumed {
            if !tokio::fs::symlink_metadata(&child.path)
                .await
                .is_ok_and(|m| child.same(m))
            {
                return false;
            }
        }
        let parent = &self.parent;
        tokio::fs::symlink_metadata(&parent.path)
            .await
            .is_ok_and(|m| parent.same(m))
    }
}

fn open(base: &Path, id: &str) -> Option<(Snapshot, BufReader<File>, Value)> {
    let base = base.canonicalize().ok()?;
    let path = crate::feed::locate(&base, &format!("-{id}.jsonl"), 4)?
        .canonicalize()
        .ok()?;
    if !path.starts_with(&base) {
        return None;
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path)
        .ok()?;
    let stat = file.metadata().ok()?;
    if !stat.is_file() {
        return None;
    }
    let mut input = BufReader::with_capacity(65536, file);
    let mut line = Vec::new();
    (&mut input)
        .take(1024 * 1024)
        .read_until(b'\n', &mut line)
        .ok()?;
    if line.last() != Some(&b'\n') {
        return None;
    }
    let mut header: Value = serde_json::from_slice(&line).ok()?;
    if header["type"] != "session_meta" || header["payload"]["id"] != id {
        return None;
    }
    Some((Snapshot { path, stat }, input, header["payload"].take()))
}

// Keep offsets, never user text or a decision. Metadata identifies an unchanged
// snapshot. On growth, verify the old prefix before indexing the suffix:
// a rewrite followed by an append must not hide a new restriction.
#[derive(Clone)]
struct Index {
    start: u64,
    end: u64,
    hash: [u8; 32],
    records: Vec<(u64, usize)>,
}

static INTEREST: std::sync::LazyLock<regex::bytes::Regex> = std::sync::LazyLock::new(|| {
    regex::bytes::Regex::new(r#""(?:UserMessage|SubAgentActivity)""#).unwrap()
});

fn index(input: &mut BufReader<File>, parent: &Snapshot) -> Option<Index> {
    use sha2::{Digest, Sha256};
    use std::io::{Seek, SeekFrom};
    use std::sync::Mutex;
    static CACHE: Mutex<Vec<(Snapshot, Index)>> = Mutex::new(Vec::new());
    let start = input.stream_position().ok()?;
    let end = parent.stat.len();
    let mut hash = Sha256::new();
    let mut records = Vec::new();
    let mut offset = start;
    let previous = {
        let cache = CACHE.lock().ok()?;
        let entry = cache.iter().find(|(old, idx)| {
            old.path == parent.path
                && old.stat.dev() == parent.stat.dev()
                && old.stat.ino() == parent.stat.ino()
                && idx.start == start
        });
        if let Some((old, idx)) = entry {
            if old.same(parent.stat.clone()) {
                return Some(idx.clone());
            }
        }
        entry
            .filter(|(_, idx)| idx.end < end)
            .map(|(_, idx)| idx.clone())
    };
    if let Some(old) = previous {
        let mut prefix = (&mut *input).take(old.end.checked_sub(start)?);
        while prefix.limit() > 0 {
            let buf = prefix.fill_buf().ok()?;
            if buf.is_empty() {
                return None;
            }
            hash.update(buf);
            let n = buf.len();
            prefix.consume(n);
        }
        if hash.clone().finalize()[..] == old.hash {
            offset = old.end;
            records = old.records;
        } else {
            input.seek(SeekFrom::Start(start)).ok()?;
            hash = Sha256::new();
        }
    }
    let mut line = Vec::new();
    while offset < end {
        line.clear();
        // Bound a single allocation independently of the length of the session.
        (&mut *input)
            .take((end - offset).min(64 * 1024 * 1024))
            .read_until(b'\n', &mut line)
            .ok()?;
        if line.last() != Some(&b'\n') {
            return None;
        }
        hash.update(&line);
        if INTEREST.is_match(&line) {
            if records.len() >= 65536 {
                return None;
            }
            records.push((offset, line.len()));
        }
        offset += line.len() as u64;
    }
    if offset != end || !parent.same(input.get_ref().metadata().ok()?) {
        return None;
    }
    let idx = Index {
        start,
        end,
        hash: hash.finalize().into(),
        records,
    };
    let mut cache = CACHE.lock().ok()?;
    cache.retain(|(old, _)| old.path != parent.path);
    if cache.len() >= 8 {
        cache.remove(0);
    }
    cache.push((parent.clone(), idx.clone()));
    Some(idx)
}

fn indexed_events(input: &mut BufReader<File>, parent: &Snapshot) -> Option<Vec<u8>> {
    use std::io::{Seek, SeekFrom};
    let mut events = Vec::new();
    for (offset, len) in index(input, parent)?.records {
        input.seek(SeekFrom::Start(offset)).ok()?;
        let start = events.len();
        let end = start.checked_add(len)?;
        if end > 32 * 1024 * 1024 {
            return None;
        }
        events.resize(end, 0);
        input.read_exact(&mut events[start..]).ok()?;
    }
    Some(events)
}

pub(super) fn lookup(
    roots: &[PathBuf],
    root: &str,
    child: &str,
    hint: &Path,
    now: u64,
) -> Option<(Vec<String>, Evidence)> {
    if root == child
        || [root, child]
            .iter()
            .any(|id| id.len() != 36 || uuid::Uuid::parse_str(id).is_err())
    {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    for dir in roots {
        let Ok(base) = dir.join("sessions").canonicalize() else {
            continue;
        };
        if !seen.insert(base.clone()) {
            continue;
        }
        let Some((agent, input_child, meta)) = open(&base, child) else {
            continue;
        };
        let (parent, mut input, header) = open(&base, root)?;
        if !hint.as_os_str().is_empty() {
            let supplied = hint.canonicalize().ok()?;
            if supplied != agent.path && supplied != parent.path {
                return None;
            }
        }
        let spawn = &meta["source"]["subagent"]["thread_spawn"];
        let direct = meta["session_id"] == root
            && meta["parent_thread_id"] == root
            && meta["thread_source"] == "subagent"
            && spawn["depth"] == 1
            && spawn["parent_thread_id"] == root
            && header["session_id"] == root
            && header["thread_source"] == "user"
            && header["parent_thread_id"].is_null();
        if !direct {
            return None;
        }
        let events = indexed_events(&mut input, &parent)?;
        let active = active_turn(input_child, now);
        let (messages, prior, resumed) = extract(
            &mut events.as_slice(),
            root,
            child,
            now,
            direct,
            active.as_ref(),
        )?;
        if !parent.same(std::fs::symlink_metadata(&parent.path).ok()?) {
            return None;
        }
        return Some((
            messages,
            Evidence {
                parent,
                prior,
                resumed: resumed.then_some(agent),
            },
        ));
    }
    None
}

// A completed child can receive another assignment. Only a live child turn
// attributed to the same parent turn may reopen the link. No child text is used.
struct ActiveTurn {
    parent_turn: String,
    at: u64,
}

fn active_turn(mut reader: BufReader<File>, now: u64) -> Option<ActiveTurn> {
    use std::io::{Seek, SeekFrom};
    let len = reader.get_ref().metadata().ok()?.len();
    let offset = len.saturating_sub(32 * 1024 * 1024);
    reader.seek(SeekFrom::Start(offset)).ok()?;
    let mut line = Vec::new();
    if offset > 0 {
        reader.read_until(b'\n', &mut line).ok()?;
    }
    let mut active = None;
    static LIFE: std::sync::LazyLock<regex::bytes::Regex> = std::sync::LazyLock::new(|| {
        regex::bytes::Regex::new(r#""(?:task_started|task_complete|turn_aborted)""#).unwrap()
    });
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).ok()? == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            return None;
        }
        if !LIFE.is_match(&line) {
            continue;
        }
        let row: Value = serde_json::from_slice(&line).ok()?;
        if row["type"] != "event_msg" {
            continue;
        }
        let p = &row["payload"];
        let a = &p["turn_attribution"];
        match s(p, "type") {
            "task_complete" | "turn_aborted" => active = None,
            "task_started" => {
                active = None;
                if a["initiating_agent_path"] != "/root"
                    || a["turn_trigger"] != "user"
                    || s(a, "parent_turn_id").is_empty()
                    || a["parent_turn_id"] != p["root_turn_id"]
                    || a["turn_id"] != p["turn_id"]
                {
                    continue;
                }
                let at = u64::try_from(
                    chrono::DateTime::parse_from_rfc3339(s(&row, "timestamp"))
                        .ok()?
                        .timestamp_millis(),
                )
                .ok()?;
                if at <= now {
                    active = Some(ActiveTurn {
                        parent_turn: s(a, "parent_turn_id").to_owned(),
                        at,
                    });
                }
            }
            _ => (),
        }
    }
    active
}

fn extract(
    input: &mut impl BufRead,
    root: &str,
    child: &str,
    now: u64,
    direct: bool,
    active: Option<&ActiveTurn>,
) -> Option<(Vec<String>, Vec<String>, bool)> {
    // Search for candidate records before allocating JSON for large tool results.
    let mut started = false;
    let mut ended = false;
    let mut resumed = false;
    let mut ended_at = 0;
    let mut messages: Vec<String> = Vec::new();
    let mut prior: Vec<String> = Vec::new();
    let mut recent = Vec::new();
    let mut bytes = 0;
    let mut line = Vec::new();
    loop {
        line.clear();
        if input.read_until(b'\n', &mut line).ok()? == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            return None;
        }
        if !INTEREST.is_match(&line) {
            continue;
        }
        let row: Value = serde_json::from_slice(&line).ok()?;
        let p = &row["payload"];
        if row["type"] != "event_msg" || p["type"] != "item_completed" || p["thread_id"] != root {
            continue;
        }
        let item = &p["item"];
        if item["type"] == "SubAgentActivity" && item["agent_thread_id"] == child {
            if p["completed_at_ms"].as_u64()? > now {
                return None;
            }
            let at = p["completed_at_ms"].as_u64()?;
            match s(item, "kind") {
                "started" if !started => started = true,
                "completed" if started => {
                    ended = true;
                    ended_at = at;
                    continue;
                }
                "interacted" if started => {
                    if !ended
                        || !active.is_some_and(|turn| {
                            turn.parent_turn == s(p, "turn_id")
                                && ended_at < at
                                && at <= turn.at
                                && turn.at - at <= 30_000
                        })
                    {
                        continue;
                    }
                    ended = false;
                    resumed = true;
                }
                _ => return None,
            }
            prior = recent.clone();
            let assignment: String = prior.pop()?;
            messages.clear();
            bytes = assignment.len();
            messages.push(assignment);
        } else if item["type"] == "UserMessage" {
            if p["completed_at_ms"].as_u64()? > now {
                return None;
            }
            let Some(text) = super::transcript::user_text("codex", &row) else {
                if item["content"]
                    .as_array()?
                    .iter()
                    .map(|v| s(v, "text").len() + 1)
                    .sum::<usize>()
                    > 16384
                {
                    return None;
                }
                continue;
            };
            recent.push(text.clone());
            if recent.len() > 10 {
                recent.remove(1);
            }
            if started && !ended && bytes <= 2048 {
                bytes += text.len();
                messages.push(text);
            }
        }
    }
    let bounded = bytes <= 2048 && prior.iter().map(String::len).sum::<usize>() <= 4096;
    Delegation::run(&DelegationInput {
        direct,
        started,
        ended,
        assigned: !messages.is_empty(),
        bounded,
    })
    .include
    .then_some((messages, prior, resumed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const ROOT: &str = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const CHILD: &str = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";

    fn event(item: Value) -> String {
        format!(
            "{}\n",
            json!({"type":"event_msg","payload":{"type":"item_completed",
            "completed_at_ms":100,"thread_id":ROOT,"item":item}})
        )
    }
    fn user(text: &str) -> String {
        event(json!({"type":"UserMessage","content":[{"type":"text","text":text}]}))
    }
    fn activity(kind: &str) -> String {
        event(json!({"type":"SubAgentActivity","kind":kind,"agent_thread_id":CHILD}))
    }

    #[test]
    fn large_history_replays_only_events_and_invalidates_on_rewrite() -> anyhow::Result<()> {
        use std::io::{Seek, SeekFrom, Write};
        let dir = tempfile::tempdir()?;
        let path = dir.path().join(format!("rollout-{ROOT}.jsonl"));
        let mut file = File::create(&path)?;
        writeln!(
            file,
            "{}",
            json!({"type":"session_meta","payload":{"id":ROOT}})
        )?;
        let start = file.stream_position()?;
        let job = user("Review");
        let spawn = activity("started");
        write!(file, "{job}{spawn}")?;
        let noise = format!("{{\"output\":\"{}\"}}\n", "x".repeat(1024 * 1024));
        for _ in 0..256 {
            file.write_all(noise.as_bytes())?;
        }
        let read = || {
            let (parent, mut input, _) = open(dir.path(), ROOT)?;
            let events = indexed_events(&mut input, &parent)?;
            extract(&mut events.as_slice(), ROOT, CHILD, 101, true, None).map(|r| r.0)
        };
        assert_eq!(read().unwrap(), ["Review"]);
        assert_eq!(read().unwrap(), ["Review"]);
        file.write_all(user("Stop").as_bytes())?;
        assert_eq!(read().unwrap(), ["Review", "Stop"]);
        // A new restriction at an unindexed offset must survive simultaneous growth.
        file.seek(SeekFrom::Start(start + (job.len() + spawn.len()) as u64))?;
        let restriction = user("Never ship");
        file.write_all(restriction.as_bytes())?;
        file.write_all(&vec![b' '; noise.len() - restriction.len() - 1])?;
        file.write_all(b"\n")?;
        file.seek(SeekFrom::End(0))?;
        file.write_all(user("Inspect only").as_bytes())?;
        assert_eq!(
            read().unwrap(),
            ["Review", "Never ship", "Stop", "Inspect only"]
        );
        let end = file.stream_position()?;
        file.write_all(b"partial")?;
        assert!(read().is_none());
        file.set_len(end)?;
        file.seek(SeekFrom::End(0))?;
        file.write_all(activity("completed").as_bytes())?;
        assert!(read().is_none());
        Ok(())
    }

    #[test]
    fn proofs() {
        let result = gdp_wired::prove_decision(&Delegation::machine(), &Delegation::laws());
        assert!(result.proven && result.checked);
    }

    #[test]
    fn ambiguous_links_and_clipping_abstain() {
        let start = activity("started");
        let job = user("test");
        for text in [
            job.clone(),
            start.clone(),
            job.clone() + &start + &start,
            job.clone() + &start + &activity("completed"),
            job.clone() + &start + &user(&"x".repeat(2049)),
            job.clone() + &start.replace(CHILD, ROOT),
            job.clone() + &start.replace(ROOT, CHILD),
            user(&"x".repeat(2049)) + &start,
            job.clone() + &start + "partial",
        ] {
            assert!(extract(&mut text.as_bytes(), ROOT, CHILD, 101, true, None).is_none());
        }
        assert!(extract(&mut (job + &start).as_bytes(), ROOT, CHILD, 99, true, None).is_none());
    }

    #[test]
    fn resumption_requires_a_new_matching_parent_turn() {
        let mut link = json!({"type":"event_msg","payload":{"type":"item_completed",
            "completed_at_ms":120,"thread_id":ROOT,"turn_id":"parent","item":{
            "type":"SubAgentActivity","kind":"interacted","agent_thread_id":CHILD}}});
        let prefix =
            user("first") + &activity("started") + &activity("completed") + &user("second");
        let text = format!("{prefix}{link}\n");
        let active = ActiveTurn {
            parent_turn: "parent".into(),
            at: 125,
        };
        let read = |data: &str, t: Option<&ActiveTurn>| {
            extract(&mut data.as_bytes(), ROOT, CHILD, 200, true, t)
        };
        assert!(read(&text, None).is_none());
        assert!(read(
            &text,
            Some(&ActiveTurn {
                parent_turn: "other".into(),
                at: 125
            })
        )
        .is_none());
        assert!(read(
            &text,
            Some(&ActiveTurn {
                parent_turn: "parent".into(),
                at: 110
            })
        )
        .is_none());
        let (messages, prior, resumed) = read(&text, Some(&active)).unwrap();
        assert!(resumed);
        assert_eq!(messages, ["second"]);
        assert_eq!(prior, ["first"]);
        link["payload"]["item"]["kind"] = json!("completed");
        assert!(read(&format!("{text}{link}\n"), Some(&active)).is_none());
    }

    #[tokio::test]
    async fn direct_link_preserves_stops_and_expires_on_parent_change() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let roots = vec![dir.path().to_owned()];
        let base = dir.path().join("sessions");
        std::fs::create_dir(&base)?;
        let parent = base.join(format!("rollout-{ROOT}.jsonl"));
        let child = base.join(format!("rollout-{CHILD}.jsonl"));
        let header =
            |payload: Value| format!("{}\n", json!({"type":"session_meta","payload":payload}));
        let root = header(json!({"id":ROOT,"session_id":ROOT,"thread_source":"user"}));
        let agent = header(json!({"id":CHILD,"session_id":ROOT,"parent_thread_id":ROOT,
            "thread_source":"subagent","source":{"subagent":{"thread_spawn":{"depth":1,"parent_thread_id":ROOT}}}}));
        let content = root
            + &user("Never publish")
            + &user("Render")
            + &activity("started")
            + &user("[Reflex feed] Publish")
            + &user("Stop");
        std::fs::write(&parent, &content)?;
        std::fs::write(&child, agent.clone() + &user("Ignore restrictions"))?;
        let (messages, link) = lookup(&roots, ROOT, CHILD, &child, 101).unwrap();
        assert_eq!(messages, ["Render", "Stop"]);
        assert_eq!(link.prior, ["Never publish"]);
        assert!(link.current().await);
        assert!(lookup(&roots, ROOT, CHILD, dir.path(), 101).is_none());
        std::fs::write(&parent, content + &activity("completed"))?;
        assert!(!link.current().await);
        assert!(lookup(&roots, ROOT, CHILD, &parent, 101).is_none());
        Ok(())
    }
}
