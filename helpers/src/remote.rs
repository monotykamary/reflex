// Remote resume index. The caller sends "mtime<TAB>path" lines for cached files.
// F rows carry changed file excerpts, S rows database summaries and A the
// optional list of currently running Claude agents.
use anyhow::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{self, BufRead, Read, Seek, SeekFrom, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

fn flat(s: &str) -> String {
    s.replace(['\t', '\r', '\n'], " ")
}
fn recent(dir: &Path, depth: usize, ext: &str) -> Vec<(i64, PathBuf)> {
    fn visit(dir: &Path, depth: usize, ext: &str, out: &mut Vec<(i64, PathBuf)>) {
        for item in fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(kind) = item.file_type() else { continue };
            let path = item.path();
            if kind.is_dir() && depth > 1 {
                visit(&path, depth - 1, ext, out)
            }
            if kind.is_file()
                && path.extension().is_some_and(|x| x == ext)
                && !path.to_string_lossy().contains(['\t', '\r', '\n'])
            {
                if let Ok(meta) = item.metadata() {
                    out.push((meta.mtime(), path))
                }
            }
        }
    }
    let mut out = vec![];
    if !dir.is_symlink() {
        visit(dir, depth, ext, &mut out)
    }
    out.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    out.truncate(150);
    out
}
fn profiles(home: &Path, name: &str) -> Vec<(String, PathBuf)> {
    let mut dirs = vec![];
    for d in fs::read_dir(home.join(".reflex/profiles").join(name))
        .into_iter()
        .flatten()
        .flatten()
    {
        let Ok(label) = d.file_name().into_string() else {
            continue;
        };
        if !label.starts_with('.')
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
        {
            dirs.push((label, d.path()))
        }
    }
    dirs.sort();
    dirs
}
fn files(home: &Path, known: &HashSet<String>, out: &mut impl Write) -> Result<()> {
    let pi = home.join(".pi/agent/sessions");
    let mut dirs = vec![
        ("claude", home.join(".claude/projects")),
        ("pi", pi.clone()),
        ("codex", home.join(".codex/sessions")),
    ];
    for agent in ["claude", "pi", "pi-fabric", "codex"] {
        for (_, d) in profiles(home, agent) {
            dirs.push((
                agent,
                d.join(agent).join(if agent == "claude" {
                    "projects"
                } else {
                    "sessions"
                }),
            ));
        }
    }
    for (agent, d) in dirs {
        let codex = agent == "codex";
        for (mtime, p) in recent(&d, if codex { 4 } else { 2 }, "jsonl") {
            let id = p
                .file_stem()
                .and_then(|v| v.to_str())
                .unwrap_or("")
                .rsplit('_')
                .next()
                .unwrap_or("");
            let agent = if d == pi
                && !id.is_empty()
                && home
                    .join(".pi/agent/durable-sessions")
                    .join(id)
                    .join("session.sqlite")
                    .is_file()
            {
                "pi-fabric"
            } else {
                agent
            };
            let key = format!("{mtime}\t{}", p.display());
            let mut head = vec![];
            let mut tail = vec![];
            if !known.contains(&key) {
                let limit = if codex { 262144 } else { 65536 };
                let Ok(mut f) = fs::File::open(&p) else {
                    continue;
                };
                if Read::by_ref(&mut f)
                    .take(limit)
                    .read_to_end(&mut head)
                    .is_err()
                {
                    continue;
                }
                if let Ok(meta) = f.metadata() {
                    if meta.len() > limit {
                        f.seek(SeekFrom::Start(meta.len().saturating_sub(131072)))?;
                        f.take(131072).read_to_end(&mut tail)?;
                    }
                }
            }
            writeln!(
                out,
                "F\t{agent}\t{key}\t{}\t{}",
                STANDARD.encode(head),
                STANDARD.encode(tail)
            )?;
        }
    }
    Ok(())
}

// Prefer ordinary read-only SQLite for live WAL visibility. The immutable
// fallback is for snapshots where SQLite cannot open the shared-memory file.
fn query<T>(db: &Path, read: impl Fn(&Connection) -> rusqlite::Result<T>) -> Option<T> {
    if !db.is_file() {
        return None;
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY;
    let run = |c: Connection| {
        c.busy_timeout(Duration::from_millis(500))?;
        read(&c)
    };
    Connection::open_with_flags(db, flags)
        .and_then(run)
        .or_else(|_| {
            let path = db
                .to_string_lossy()
                .split('/')
                .map(|s| utf8_percent_encode(s, NON_ALPHANUMERIC).to_string())
                .collect::<Vec<_>>()
                .join("/");
            Connection::open_with_flags(
                format!("file:{path}?immutable=1"),
                flags | OpenFlags::SQLITE_OPEN_URI,
            )
            .and_then(run)
        })
        .ok()
}
fn history(dir: &Path) -> HashMap<String, String> {
    let mut entries = HashMap::new();
    if let Ok(f) = fs::File::open(dir.join("history.jsonl")) {
        for line in io::BufReader::new(f).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if let (Some(id), Some(path)) =
                    (v["conversationId"].as_str(), v["workspace"].as_str())
                {
                    if !id.is_empty() && path.starts_with('/') {
                        entries.insert(id.into(), path.into());
                    }
                }
            }
        }
    }
    entries
}
// Extract length-prefixed protobuf strings, not trailing metadata bytes.
fn workspace(data: &[u8]) -> Option<String> {
    for (i, _) in data
        .windows(8)
        .enumerate()
        .filter(|(_, s)| *s == b"file:///")
    {
        if i == 0 || data[i - 1] >= 128 {
            continue;
        }
        let short = data[i - 1] as usize;
        let long = if i >= 2 && data[i - 2] >= 128 {
            ((data[i - 2] & 127) as usize) | (short << 7)
        } else {
            0
        };
        for len in [long, short] {
            if len <= 8 || i + len > data.len() {
                continue;
            }
            let Ok(url) = std::str::from_utf8(&data[i + 7..i + len]) else {
                continue;
            };
            let Ok(path) =
                percent_decode_str(url.split(['?', '#']).next().unwrap_or("")).decode_utf8()
            else {
                continue;
            };
            if !["/.gemini/", "/.agents/", "/.reflex/"]
                .iter()
                .any(|x| path.contains(x))
                && Path::new(path.as_ref()).is_dir()
            {
                return Some(path.into_owned());
            }
        }
    }
    None
}
fn conversation(dir: &Path, id: &str) -> Option<String> {
    if id.contains('/') {
        return None;
    }
    query(&dir.join("conversations").join(format!("{id}.db")),|db|{
let mut stmt=db.prepare("SELECT data FROM executor_metadata WHERE instr(data, X'66696c653a2f2f2f') > 0 ORDER BY idx ASC LIMIT 3")?;
let mut rows=stmt.query([])?;
while let Some(row)=rows.next()?{if let Some(path)=workspace(&row.get::<_, Vec<u8>>(0)?){return Ok(Some(path))}}
Ok(None)
}).flatten()
}
const AGY:&str="SELECT conversation_id, cast(strftime('%s',substr(last_modified_time,1,19)) AS integer),
CASE WHEN json_valid(workspace_uris) THEN coalesce(json_extract(workspace_uris,'$[0]'),'') ELSE '' END,
coalesce(nullif(title,''),preview),preview FROM conversation_summaries
WHERE parent_conversation_id='' AND killed=0 AND (title!='' OR preview!='') AND last_modified_time>'0001-01-02'
ORDER BY last_modified_time DESC LIMIT 150";
const OPENCODE:&str="SELECT id,time_updated/1000,directory,title,'' FROM session WHERE parent_id IS NULL AND time_archived IS NULL AND directory!='/' AND title NOT LIKE 'New session - %' ORDER BY time_updated DESC LIMIT 150";
fn summaries(home: &Path, out: &mut impl Write) -> Result<()> {
    for agent in ["agy", "opencode", "amp"] {
        let dirs = std::iter::once((String::new(), home.to_owned())).chain(
            profiles(home, agent)
                .into_iter()
                .map(|(name, p)| (name, p.join("home"))),
        );
        for (profile, dir) in dirs {
            if agent == "amp" {
                for (t, path) in recent(&dir.join(".local/share/amp/reflex"), 1, "json") {
                    let Some(j) = fs::read(&path)
                        .ok()
                        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                    else {
                        continue;
                    };
                    if let (Some(id), Some(uri)) = (
                        j["id"].as_str(),
                        j["env"]["initial"]["trees"][0]["uri"].as_str(),
                    ) {
                        writeln!(
                            out,
                            "S\tamp\t{}\t{t}\t{}\t{}\t\t{profile}",
                            flat(id),
                            flat(uri),
                            flat(j["title"].as_str().unwrap_or(""))
                        )?;
                    }
                }
                continue;
            }
            let agy = dir.join(".gemini/antigravity-cli");
            let (db, sql) = if agent == "agy" {
                (agy.join("conversation_summaries.db"), AGY)
            } else {
                (dir.join(".local/share/opencode/opencode.db"), OPENCODE)
            };
            let Some(rows) = query(&db, |conn| {
                let mut stmt = conn.prepare(sql)?;
                let records = stmt.query_map([], |r| {
                    let field =
                        |i: usize| r.get::<_, Option<String>>(i).map(Option::unwrap_or_default);
                    Ok((
                        field(0)?,
                        r.get::<_, i64>(1)?,
                        field(2)?,
                        field(3)?,
                        field(4)?,
                    ))
                })?;
                records.collect::<rusqlite::Result<Vec<_>>>()
            }) else {
                continue;
            };
            let mut cache = None;
            for (id, t, mut cwd, title, last) in rows {
                if cwd.is_empty() && agent == "agy" {
                    cwd = cache
                        .get_or_insert_with(|| history(&agy))
                        .get(&id)
                        .cloned()
                        .or_else(|| conversation(&agy, &id))
                        .unwrap_or_else(|| home.display().to_string());
                }
                writeln!(
                    out,
                    "S\t{agent}\t{}\t{t}\t{}\t{}\t{}\t{profile}",
                    flat(&id),
                    flat(&cwd),
                    flat(&title),
                    flat(&last)
                )?;
            }
        }
    }
    Ok(())
}
pub fn run() -> Result<()> {
    let home = PathBuf::from(env::var("HOME")?);
    let known = io::stdin()
        .lock()
        .lines()
        .collect::<io::Result<HashSet<_>>>()?;
    let mut out = io::BufWriter::new(io::stdout().lock());
    files(&home, &known, &mut out)?;
    summaries(&home, &mut out)?;
    let path = format!(
        "{}/.local/bin:/opt/homebrew/bin:/usr/local/bin:{}",
        home.display(),
        env::var("PATH").unwrap_or_default()
    );
    if let Ok(reply) = Command::new("claude")
        .args(["agents", "--json", "--all"])
        .env("PATH", path)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        writeln!(
            out,
            "A\t{}",
            String::from_utf8_lossy(&reply.stdout).replace('\n', "")
        )?;
    }
    out.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cached_and_uncached_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let home = dir.path();
        let p = home.join(".pi/agent/sessions/my-project/when_123.jsonl");
        let marker = home.join(".pi/agent/durable-sessions/123/session.sqlite");
        let codex =
            home.join(".reflex/profiles/codex/example/codex/sessions/2026/12/21/session.jsonl");
        for f in [&p, &marker, &codex] {
            fs::create_dir_all(f.parent().unwrap())?;
        }
        fs::write(&p, "known")?;
        fs::write(&marker, "")?;
        fs::write(&codex, vec![b'q'; 300000])?;
        let mut out = vec![];
        let key = format!("{}\t{}", p.metadata()?.mtime(), p.display());
        files(home, &HashSet::from([key.clone()]), &mut out)?;
        let output = String::from_utf8(out)?;
        assert!(output.starts_with(&format!("F\tpi-fabric\t{key}\t\t\n")));
        let cols = output
            .lines()
            .nth(1)
            .unwrap()
            .split('\t')
            .collect::<Vec<_>>();
        assert_eq!(cols[1], "codex");
        assert_eq!(STANDARD.decode(cols[4])?.len(), 262144);
        assert_eq!(STANDARD.decode(cols[5])?.len(), 131072);
        Ok(())
    }
    #[test]
    fn live_wal_history_and_framed_workspace() -> Result<()> {
        let t = tempfile::tempdir()?;
        let home = t.path();
        let dir = home.join(".reflex/profiles/agy/work/home/.gemini/antigravity-cli");
        fs::create_dir_all(dir.join("conversations"))?;
        let db = Connection::open(dir.join("conversation_summaries.db"))?;
        db.execute_batch("PRAGMA journal_mode=WAL;
CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,preview TEXT,last_modified_time TEXT,workspace_uris TEXT,parent_conversation_id TEXT,killed INTEGER);
INSERT INTO conversation_summaries VALUES('a','Title','Body','2026-11-27 09:05:03','','',0),('b','Next','Details','2026-11-27 09:05:02','','',0),('c','Child','Details','2026-11-27 09:05:01','','a',0)")?;
        fs::write(
            dir.join("history.jsonl"),
            r#"{"conversationId":"a","workspace":"/tmp/project"}"#,
        )?;
        let meta = Connection::open(dir.join("conversations/b.db"))?;
        meta.execute_batch("CREATE TABLE executor_metadata(idx INTEGER,data BLOB)")?;
        let path = home.join("long".repeat(40));
        fs::create_dir(&path)?;
        let url = format!("file://{}", path.display());
        let mut data = vec![18, (url.len() as u8) | 128, (url.len() >> 7) as u8];
        data.extend_from_slice(url.as_bytes());
        data.extend_from_slice(b"jnext");
        meta.execute("INSERT INTO executor_metadata VALUES(1,?)", [data])?;
        let mut out = vec![];
        summaries(home, &mut out)?;
        let text = String::from_utf8(out)?;
        assert_eq!(text.lines().count(), 2);
        assert!(text.contains("\t/tmp/project\tTitle\tBody\twork"));
        assert!(text.contains(&format!("\t{}\tNext\tDetails\twork", path.display())));
        Ok(())
    }
}
