//! Recover Codex and Antigravity (agy) sessions from the foreground
//! process's open local session files within the selected profile.
use super::*;
use std::{
    collections::HashSet,
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::Instant,
};
use tokio::process::Command;
type Files = HashMap<String, (Instant, String)>;
static CACHE: LazyLock<Mutex<Files>> = LazyLock::new(Default::default);
static TITLE_CACHE: LazyLock<Mutex<Files>> = LazyLock::new(Default::default);

fn sqlite3_bin() -> &'static str {
    if std::path::Path::new("/usr/bin/sqlite3").exists() {
        "/usr/bin/sqlite3"
    } else {
        "sqlite3"
    }
}

async fn lsof(pid: u64, commands: &[&str]) -> Option<String> {
    let mut child = Command::new("/usr/sbin/lsof")
        .args(["-nP", "-a", "-p", &pid.to_string(), "-Fpcn"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut listing = String::new();
    child
        .stdout
        .take()?
        .take(524289)
        .read_to_string(&mut listing)
        .await
        .ok()?;
    if listing.len() > 524288 || !child.wait().await.ok()?.success() {
        return None;
    }
    let matches_cmd = commands
        .iter()
        .any(|cmd| listing.starts_with(&format!("p{pid}\nc{cmd}\n")));
    matches_cmd.then_some(listing)
}

fn unique(files: &str, root: &str) -> Option<String> {
    static PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)^\d{4}/\d{2}/\d{2}/rollout-[^/]+-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$").unwrap()
    });
    let ids: HashSet<_> = files
        .lines()
        .filter_map(|l| {
            let rest = l.strip_prefix('n')?.strip_prefix(root)?.strip_prefix('/')?;
            Some(PATTERN.captures(rest)?.get(1)?.as_str())
        })
        .collect();
    if ids.len() == 1 {
        ids.into_iter().next().map(str::to_string)
    } else {
        None
    }
}

fn agy_conversations(files: &str, root: &str) -> HashSet<String> {
    static PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r"(?i)^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.db(?:-wal|-shm)?$",
        )
        .unwrap()
    });
    files
        .lines()
        .filter_map(|l| {
            let rest = l.strip_prefix('n')?.strip_prefix(root)?.strip_prefix('/')?;
            Some(PATTERN.captures(rest)?.get(1)?.as_str().to_string())
        })
        .collect()
}

async fn agy_root_conversation(agy_dir: &str, ids: &HashSet<String>) -> Option<String> {
    let db = format!("{agy_dir}/conversation_summaries.db");
    if !tokio::fs::try_exists(&db).await.unwrap_or(false) {
        return None;
    }
    let quoted = ids
        .iter()
        .map(|id| format!("'{id}'"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT conversation_id FROM conversation_summaries WHERE conversation_id IN ({quoted}) AND parent_conversation_id = ''"
    );
    let mut child = Command::new(sqlite3_bin())
        .args(["-readonly", "-batch", "-cmd", ".timeout 200", &db, &sql])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut out = String::new();
    child
        .stdout
        .take()?
        .take(65537)
        .read_to_string(&mut out)
        .await
        .ok()?;
    if out.len() > 65536 || !child.wait().await.ok()?.success() {
        return None;
    }
    let roots: HashSet<&str> = out
        .lines()
        .map(str::trim)
        .filter(|id| ids.contains(*id))
        .collect();
    if roots.len() == 1 {
        roots.into_iter().next().map(str::to_string)
    } else {
        None
    }
}

async fn codex_dirs(home: &str, profile: &str) -> Vec<String> {
    if !profile.is_empty() {
        return vec![format!("{home}/.reflex/profiles/codex/{profile}/codex")];
    }
    let mut dirs = vec![format!("{home}/.codex")];
    if let Ok(mut entries) = tokio::fs::read_dir(format!("{home}/.reflex/profiles/codex")).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            if let Some(name) = entry.file_name().to_str().filter(|s| simple(s)) {
                dirs.push(format!("{home}/.reflex/profiles/codex/{name}/codex"));
            }
        }
    }
    dirs
}

async fn find(pid: u64, home: &str, profile: &str) -> Option<String> {
    let dirs = codex_dirs(home, profile).await;
    let mut seen_roots = HashSet::new();
    let mut roots = Vec::new();
    for dir in dirs {
        if let Ok(root) = tokio::fs::canonicalize(format!("{dir}/sessions")).await {
            if let Some(root) = root.to_str() {
                if seen_roots.insert(root.to_owned()) {
                    roots.push(root.to_owned());
                }
            }
        }
    }
    if roots.is_empty() {
        return None;
    }
    let listing = lsof(pid, &["codex"]).await?;
    let mut matched = Vec::new();
    for root in roots {
        if let Some(id) = unique(&listing, &root) {
            matched.push(id);
        }
    }
    let ids: HashSet<String> = matched.into_iter().collect();
    if ids.len() == 1 {
        ids.into_iter().next()
    } else {
        None
    }
}

async fn agy_dirs(home: &str, profile: &str) -> Vec<String> {
    if !profile.is_empty() {
        return vec![format!(
            "{home}/.reflex/profiles/agy/{profile}/home/.gemini/antigravity-cli"
        )];
    }
    let mut dirs = vec![format!("{home}/.gemini/antigravity-cli")];
    if let Ok(mut entries) = tokio::fs::read_dir(format!("{home}/.reflex/profiles/agy")).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            if let Some(name) = entry.file_name().to_str().filter(|s| simple(s)) {
                dirs.push(format!(
                    "{home}/.reflex/profiles/agy/{name}/home/.gemini/antigravity-cli"
                ));
            }
        }
    }
    dirs
}

async fn find_agy(pid: u64, home: &str, profile: &str) -> Option<String> {
    let dirs = agy_dirs(home, profile).await;
    let mut seen_roots = HashSet::new();
    let mut roots = Vec::new();
    for dir in dirs {
        if let Ok(root) = tokio::fs::canonicalize(format!("{dir}/conversations")).await {
            if let Some(root) = root.to_str() {
                if seen_roots.insert(root.to_owned()) {
                    roots.push((dir, root.to_owned()));
                }
            }
        }
    }
    if roots.is_empty() {
        return None;
    }
    let listing = lsof(pid, &["agy", "antigravity"]).await?;
    let mut matched: Vec<(String, HashSet<String>)> = Vec::new();
    for (dir, root) in roots {
        let ids = agy_conversations(&listing, &root);
        if !ids.is_empty() {
            matched.push((dir, ids));
        }
    }
    if matched.len() != 1 {
        return None;
    }
    let (dir, ids) = matched.into_iter().next()?;
    if ids.len() == 1 {
        ids.into_iter().next()
    } else {
        agy_root_conversation(&dir, &ids).await
    }
}

pub(super) async fn recover(agent: &Value, t: &Value, allow_cached: bool) -> String {
    let pid = num(&t["foreground"]["pid"]);
    let profile = text(agent, "profile");
    if pid == 0 || (!profile.is_empty() && !simple(profile)) {
        return String::new();
    }
    let home = env::var("HOME").unwrap_or_default();
    let key = json!(["codex", home, profile, pid, t["created_ms"], agent["status"]]).to_string();
    if allow_cached {
        let mut cache = CACHE.lock().unwrap();
        cache.retain(|_, (expiry, _)| *expiry > Instant::now());
        if let Some((_, id)) = cache.get(&key) {
            return id.clone();
        }
    }
    let id = timeout(Duration::from_secs(1), find(pid, &home, profile))
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let ttl = if id.is_empty() { 5 } else { 60 };
    CACHE
        .lock()
        .unwrap()
        .insert(key, (Instant::now() + Duration::from_secs(ttl), id.clone()));
    id
}

fn parse_pbtxt_title(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut depth: usize = 0;
    while i < len {
        match bytes[i] {
            b'{' => {
                depth += 1;
                i += 1;
            }
            b'}' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'#' => {
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            b'"' | b'\'' => {
                let quote = bytes[i];
                i += 1;
                while i < len {
                    if bytes[i] == b'\\' && i + 1 < len {
                        i += 2;
                    } else if bytes[i] == quote {
                        i += 1;
                        break;
                    } else {
                        i += 1;
                    }
                }
            }
            b if depth == 0 && (b.is_ascii_alphabetic() || b == b'_') => {
                let start = i;
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                let ident = &text[start..i];
                if ident != "title" {
                    continue;
                }
                while i < len && matches!(bytes[i], b' ' | b'\t' | b'\r' | b'\n') {
                    i += 1;
                }
                if i >= len || bytes[i] != b':' {
                    continue;
                }
                i += 1;
                while i < len && matches!(bytes[i], b' ' | b'\t' | b'\r' | b'\n') {
                    i += 1;
                }
                if i >= len || bytes[i] != b'"' {
                    continue;
                }
                i += 1;
                let mut raw = Vec::new();
                while i < len {
                    match bytes[i] {
                        b'"' => {
                            return Some(String::from_utf8_lossy(&raw).into_owned());
                        }
                        b'\\' if i + 1 < len => {
                            i += 1;
                            match bytes[i] {
                                b'n' => {
                                    raw.push(b'\n');
                                    i += 1;
                                }
                                b'r' => {
                                    raw.push(b'\r');
                                    i += 1;
                                }
                                b't' => {
                                    raw.push(b'\t');
                                    i += 1;
                                }
                                b'"' => {
                                    raw.push(b'"');
                                    i += 1;
                                }
                                b'\'' => {
                                    raw.push(b'\'');
                                    i += 1;
                                }
                                b'\\' => {
                                    raw.push(b'\\');
                                    i += 1;
                                }
                                b'0'..=b'7' => {
                                    let mut val: u32 = 0;
                                    let mut count = 0;
                                    while i < len && count < 3 && matches!(bytes[i], b'0'..=b'7') {
                                        val = val * 8 + u32::from(bytes[i] - b'0');
                                        i += 1;
                                        count += 1;
                                    }
                                    raw.push((val & 0xff) as u8);
                                }
                                b'x' if i + 2 < len => {
                                    if let Ok(v) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
                                        raw.push(v);
                                        i += 3;
                                    } else {
                                        raw.push(b'x');
                                        i += 1;
                                    }
                                }
                                other => {
                                    raw.push(other);
                                    i += 1;
                                }
                            }
                        }
                        other => {
                            raw.push(other);
                            i += 1;
                        }
                    }
                }
                return None;
            }
            _ => {
                i += 1;
            }
        }
    }
    None
}

fn normalize_fallback_title(raw: &str, folder: &str) -> String {
    let collapsed = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let cleaned = clean_title("agy", &collapsed, folder);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.chars().count() <= 120 {
        trimmed.to_owned()
    } else {
        let prefix: String = trimmed.chars().take(119).collect();
        format!("{}…", prefix.trim_end())
    }
}

async fn agy_title_in_dir(agy_dir: &str, session: &str, folder: &str) -> Option<(String, bool)> {
    let ann_path = format!("{agy_dir}/annotations/{session}.pbtxt");
    if let Ok(contents) = tokio::fs::read_to_string(&ann_path).await {
        if let Some(raw) = parse_pbtxt_title(&contents) {
            let title = normalize_fallback_title(&raw, folder);
            if !title.is_empty() {
                return Some((title, true));
            }
        }
    }
    let db = format!("{agy_dir}/conversation_summaries.db");
    if !tokio::fs::try_exists(&db).await.unwrap_or(false) {
        return None;
    }
    let sql = format!(
        "SELECT CASE WHEN title != '' THEN 'T:' ELSE 'P:' END || replace(replace(coalesce(nullif(title, ''), preview), char(10), ' '), char(13), ' ') \
         FROM conversation_summaries WHERE conversation_id = '{session}' AND parent_conversation_id = '' LIMIT 1"
    );
    let mut child = Command::new(sqlite3_bin())
        .args(["-readonly", "-batch", "-cmd", ".timeout 200", &db, &sql])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut out = String::new();
    child
        .stdout
        .take()?
        .take(65537)
        .read_to_string(&mut out)
        .await
        .ok()?;
    if out.len() > 65536 || !child.wait().await.ok()?.success() {
        return None;
    }
    let line = out.trim();
    let (tag, raw) = line.split_once(':')?;
    let title = normalize_fallback_title(raw, folder);
    if title.is_empty() {
        None
    } else {
        Some((title, tag == "T"))
    }
}

async fn find_agy_title(
    home: &str,
    profile: &str,
    session: &str,
    folder: &str,
) -> Option<(String, bool)> {
    for dir in agy_dirs(home, profile).await {
        if let Some(found) = agy_title_in_dir(&dir, session, folder).await {
            return Some(found);
        }
    }
    None
}

pub(super) async fn recover_agy_title(agent: &Value, allow_cached: bool) -> String {
    let session = text(agent, "session");
    let profile = text(agent, "profile");
    if text(agent, "kind") != "agy"
        || text(agent, "pane").contains('/')
        || !simple(session)
        || (!profile.is_empty() && !simple(profile))
    {
        return String::new();
    }
    let home = env::var("HOME").unwrap_or_default();
    let folder = text(agent, "cwd").rsplit('/').next().unwrap_or("");
    let key = json!(["agy-title", home, profile, session]).to_string();
    if allow_cached {
        let mut cache = TITLE_CACHE.lock().unwrap();
        cache.retain(|_, (expiry, _)| *expiry > Instant::now());
        if let Some((_, title)) = cache.get(&key) {
            return title.clone();
        }
    }
    let found = timeout(
        Duration::from_secs(1),
        find_agy_title(&home, profile, session, folder),
    )
    .await
    .ok()
    .flatten();
    let (title, ttl) = match found {
        Some((t, true)) => (t, 15),
        Some((t, false)) => (t, 10),
        None => (String::new(), 5),
    };
    TITLE_CACHE
        .lock()
        .unwrap()
        .insert(key, (Instant::now() + Duration::from_secs(ttl), title.clone()));
    title
}

pub(super) async fn recover_agy(agent: &Value, t: &Value, allow_cached: bool) -> String {
    let pid = num(&t["foreground"]["pid"]);
    let profile = text(agent, "profile");
    if pid == 0 || (!profile.is_empty() && !simple(profile)) {
        return String::new();
    }
    let home = env::var("HOME").unwrap_or_default();
    let key = json!(["agy", home, profile, pid, t["created_ms"], agent["status"]]).to_string();
    if allow_cached {
        let mut cache = CACHE.lock().unwrap();
        cache.retain(|_, (expiry, _)| *expiry > Instant::now());
        if let Some((_, id)) = cache.get(&key) {
            return id.clone();
        }
    }
    let id = timeout(Duration::from_secs(1), find_agy(pid, &home, profile))
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let ttl = if id.is_empty() { 5 } else { 60 };
    CACHE
        .lock()
        .unwrap()
        .insert(key, (Instant::now() + Duration::from_secs(ttl), id.clone()));
    id
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unambiguous_only() {
        let id = "aa000001-00bb-4eee-a123-123456789abc";
        let a = format!("n/root/2026/10/01/rollout-time-{id}.jsonl");
        assert_eq!(unique(&a, "/root").as_deref(), Some(id));
        assert!(unique(&a, "/roo").is_none());
        assert!(unique(&format!("{a}\n{}", a.replace("aa00", "bb00")), "/root").is_none())
    }
    #[test]
    fn agy_dedupes_wal_and_shm_and_rejects_other_roots() {
        let id = "5edc7aff-f5db-4cd3-8d24-25ca3a46f29e";
        let listing = format!(
            "p4646\ncagy\nn/root/conversations\nn/root/conversations/{id}.db\nn/root/conversations/{id}.db-wal\nn/root/conversations/{id}.db-shm\nn/root/conversation_summaries.db\n"
        );
        let ids = agy_conversations(&listing, "/root/conversations");
        assert_eq!(ids.len(), 1);
        assert!(ids.contains(id));
        assert!(agy_conversations(&listing, "/root/conversation").is_empty());
    }
    #[tokio::test]
    async fn agy_root_disambiguates_subagent_dbs() {
        let tmp = tempfile::tempdir().unwrap();
        let root_id = "5edc7aff-f5db-4cd3-8d24-25ca3a46f29e";
        let child_id = "8e8fbd60-4b28-450d-a03f-4f8a32a77f93";
        let db = tmp.path().join("conversation_summaries.db");
        let status = Command::new(sqlite3_bin())
            .arg(&db)
            .arg(format!(
                "CREATE TABLE conversation_summaries (conversation_id text primary key, parent_conversation_id text not null default ''); \
                 INSERT INTO conversation_summaries VALUES ('{root_id}', ''), ('{child_id}', '{root_id}');"
            ))
            .status()
            .await
            .unwrap();
        assert!(status.success());
        let ids: HashSet<String> = [root_id.into(), child_id.into()].into_iter().collect();
        assert_eq!(
            agy_root_conversation(tmp.path().to_str().unwrap(), &ids).await.as_deref(),
            Some(root_id)
        );
        // Two independent top-level conversations remain ambiguous and fail closed.
        let other_root = "c0c05892-fb2f-4863-846c-288b6c378a1d";
        let status = Command::new(sqlite3_bin())
            .arg(&db)
            .arg(format!(
                "INSERT INTO conversation_summaries VALUES ('{other_root}', '');"
            ))
            .status()
            .await
            .unwrap();
        assert!(status.success());
        let both: HashSet<String> = [root_id.into(), other_root.into()].into_iter().collect();
        assert!(agy_root_conversation(tmp.path().to_str().unwrap(), &both)
            .await
            .is_none());
    }
    #[test]
    fn parses_pbtxt_annotation_titles() {
        assert_eq!(
            parse_pbtxt_title(
                r#"title:"Manage LinkMe and Elmo operations" last_user_view_time:{seconds:1798703761} marked_as_unread:false"#
            )
            .as_deref(),
            Some("Manage LinkMe and Elmo operations")
        );
        assert_eq!(
            parse_pbtxt_title(r#"nested:{title:"ignored"} title: "Fix \"quote\" \342\200\224 dash""#)
                .as_deref(),
            Some("Fix \"quote\" — dash")
        );
        assert_eq!(
            parse_pbtxt_title(r#"other_title:"ignored" marked_as_unread:false"#),
            None
        );
    }
    #[tokio::test]
    async fn agy_title_fallback_prefers_annotation_then_summary_title_then_preview() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_str().unwrap();
        let ann_dir = tmp.path().join("annotations");
        std::fs::create_dir_all(&ann_dir).unwrap();
        let db = tmp.path().join("conversation_summaries.db");
        let s1 = "23cb605a-9836-42b1-954a-07d5f4670c61";
        let s2 = "7f06282b-4cc6-4087-9e7d-9704346926dc";
        let s3 = "86a563c5-dfe0-43c8-8ec3-c0fbdddbd66d";
        let child = "c9221817-2f3d-4689-9942-f672bdbe799a";
        let status = Command::new(sqlite3_bin())
            .arg(&db)
            .arg(format!(
                "CREATE TABLE conversation_summaries (conversation_id text primary key, title text not null default '', preview text not null default '', parent_conversation_id text not null default ''); \
                 INSERT INTO conversation_summaries VALUES \
                   ('{s1}', '', 'I closed the old gcp migration session,\nstarting fresh for linkme + elmo.', ''), \
                   ('{s2}', 'Debug reflex session title update', 'raw prompt', ''), \
                   ('{s3}', '', 'Antigravity CLI', ''), \
                   ('{child}', 'Child task', 'Child preview', '{s1}');"
            ))
            .status()
            .await
            .unwrap();
        assert!(status.success());

        // Without annotation, empty title falls back to flattened preview.
        assert_eq!(
            agy_title_in_dir(dir, s1, "linkme").await,
            Some((
                "I closed the old gcp migration session, starting fresh for linkme + elmo.".into(),
                false
            ))
        );
        // Non-empty DB title wins over preview.
        assert_eq!(
            agy_title_in_dir(dir, s2, "reflex").await,
            Some(("Debug reflex session title update".into(), true))
        );
        // Generic placeholder in DB is stripped.
        assert_eq!(agy_title_in_dir(dir, s3, "linkme").await, None);
        // Child conversations are ignored.
        assert_eq!(agy_title_in_dir(dir, child, "linkme").await, None);

        // Annotation title overrides empty DB title and preview.
        std::fs::write(
            ann_dir.join(format!("{s1}.pbtxt")),
            r#"title:"Manage LinkMe and Elmo operations" marked_as_unread:false"#,
        )
        .unwrap();
        assert_eq!(
            agy_title_in_dir(dir, s1, "linkme").await,
            Some(("Manage LinkMe and Elmo operations".into(), true))
        );
    }
}
