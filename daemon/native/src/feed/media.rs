use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use reflex_policies::{Batch, BatchInput};
fn classify(path: &str) -> Option<(&'static str, String)> {
    let ext = Path::new(path).extension()?.to_str()?.to_lowercase();
    let kind = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "heic" | "avif" | "bmp" | "svg" => "image",
        "mp4" | "mov" | "m4v" | "webm" | "mkv" => "video",
        "mp3" | "wav" | "m4a" | "aac" | "ogg" | "oga" | "opus" | "flac" | "aif" | "aiff"
        | "caf" => "audio",
        "md" | "markdown" | "mdx" | "txt" | "csv" | "tsv" | "json" | "yaml" | "yml" | "log"
        | "html" | "pdf" => "file",
        _ => return None,
    };
    let mime = match ext.as_str() {
        "md" | "mdx" | "markdown" => "text/markdown",
        "yaml" | "yml" | "log" => "text/plain",
        "m4a" => "audio/mp4",
        "opus" => "audio/opus",
        _ => mime_guess::from_ext(&ext)
            .first_raw()
            .unwrap_or("application/octet-stream"),
    };
    Some((kind, mime.into()))
}
fn safe(path: &str) -> bool {
    let p = Path::new(path);
    let low = path.to_lowercase();
    p.is_absolute()
        && !path.contains('\0')
        && !p.components().any(|x| x == std::path::Component::ParentDir)
        && !["/.ssh/", "/keychains/", "/.gnupg/"]
            .iter()
            .any(|x| low.contains(x))
        && !low.ends_with("/.env")
}
pub(super) fn extract(q: &Value, cwd: &str, target: &str) -> Vec<Value> {
    let mut media = vec![];
    let mut paths = HashSet::new();
    let text = format!("{} {}", s(q, "title"), s(q, "body"));
    let explicit = list(q, "media").iter().filter_map(Value::as_str);
    let inline = text
        .split_whitespace()
        .map(|x| x.trim_matches(|c: char| "[]()`.,:;\"'".contains(c)));
    static LINK: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let markdown = LINK
        .get_or_init(|| regex::Regex::new(r"\]\(([^)\r\n]+)\)").unwrap())
        .captures_iter(&text)
        .filter_map(|c| c.get(1).map(|v| v.as_str().trim().trim_matches(['<', '>'])));
    for raw in explicit.chain(markdown).chain(inline) {
        if raw.contains("://") || raw.contains("](") {
            continue;
        }
        let home = std::env::var("HOME").unwrap_or_default();
        let path = if let Some(p) = raw.strip_prefix("~/") {
            Path::new(&home).join(p)
        } else {
            Path::new(cwd).join(raw)
        };
        let Some(name) = path.to_str() else { continue };
        let Some((kind, mime)) = classify(name) else {
            continue;
        };
        if !safe(name) || !paths.insert(name.to_owned()) || target.is_empty() && !path.is_file() {
            continue;
        }
        let mut item =
            json!({"path":name,"displayPath":raw,"machine":target,"kind":kind,"mime":mime});
        if let Some(hash) = q["mediaDigests"][raw]
            .as_str()
            .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            item["sha256"] = json!(hash);
        }
        media.push(item);
        if media.len() >= 32 {
            break;
        }
    }
    media
}
impl Feed {
    pub async fn media(&self, path: &str, target: &str) -> Option<(String, String)> {
        if !safe(path) {
            return None;
        }
        let (kind, mut mime) = classify(path)?;
        if kind == "file" {
            if matches!(mime.as_str(), "text/html" | "application/pdf") {
                return None;
            }
            mime.push_str("; charset=utf-8")
        }
        let file = Path::new(path);
        if target.is_empty() {
            let canonical = fs::canonicalize(file).await.ok()?;
            if let Some(data) = self.path.parent() {
                let root = fs::canonicalize(data).await.ok()?;
                if canonical.starts_with(&root)
                    && !canonical.starts_with(root.join("uploads"))
                    && matches!(
                        canonical.file_name()?.to_str()?,
                        "web-push.json"
                            | "feed.json"
                            | "gate-log.jsonl"
                            | "auth.json"
                            | "gate.json"
                            | "config.json"
                    )
                {
                    return None;
                }
            }
            if !safe(canonical.to_str()?) || !fs::metadata(&canonical).await.ok()?.is_file() {
                return None;
            }
            // Accept macOS's /tmp and /var aliases, never arbitrary symlinks in an allowed tree.
            let alias = if path.starts_with("/tmp/") || path.starts_with("/var/") {
                format!("/private{path}")
            } else {
                String::new()
            };
            if canonical != file && canonical != Path::new(&alias) {
                return None;
            }
        }
        let st = self.state.lock().await;
        let referenced = st.posts().iter().any(|p| {
            if target.is_empty() && !s(p, "originHost").is_empty() && s(p, "originHost") != st.host
            {
                return false;
            }
            list(p, "media")
                .iter()
                .any(|m| s(m, "path") == path && s(m, "machine") == target)
                || s(p, "machine") == target
                    && list(p, "replies").iter().any(|r| {
                        (!target.is_empty()
                            || s(r, "originHost").is_empty()
                            || s(r, "originHost") == st.host)
                            && list(r, "images").iter().any(|x| x == path)
                    })
        });
        let workspace = st.agents.iter().any(|a| {
            machine(s(a, "pane")) == target
                && s(a, "cwd").len() > 1
                && file.starts_with(s(a, "cwd"))
        });
        let local = target.is_empty()
            && (path.starts_with("/tmp/")
                || self
                    .path
                    .parent()
                    .is_some_and(|d| file.starts_with(d.join("uploads")))
                || path.starts_with("/private/tmp/")
                || path.starts_with("/var/folders/")
                || path.starts_with("/private/var/folders/")
                || std::env::var_os("HOME")
                    .is_some_and(|h| file.starts_with(Path::new(&h).join("VCS"))));
        (referenced || workspace || local).then(|| (path.into(), mime))
    }
    pub(super) async fn copy_images(&self, raw: &[Value], target: &str) -> Result<Vec<String>> {
        ensure!(raw.len() <= 8, "expected up to eight image paths");
        let mut out = vec![];
        for image in raw {
            let path = image
                .as_str()
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .ok_or_else(|| anyhow!("invalid image"))?;
            ensure!(
                classify(path).is_some_and(|(k, _)| k == "image"),
                "unsupported image"
            );
            if target.is_empty() {
                ensure!(
                    safe(path) && fs::metadata(path).await.is_ok_and(|m| m.is_file()),
                    "invalid image path"
                );
                out.push(path.into());
                continue;
            }
            ensure!(
                self.media(path, "").await.is_some(),
                "image outside workspace"
            );
            let size = fs::metadata(path).await?.len();
            ensure!((1..=12 * 1024 * 1024).contains(&size), "invalid image size");
            let content = fs::read(path).await?;
            ensure!(content.len() as u64 == size, "image size changed");
            let digest = format!("{:x}", Sha256::digest(&content));
            let input = STANDARD.encode(content);
            let mut verified = None;
            for _ in 0..2 {
                let name = format!(
                    "image-{:024x}.{}",
                    rand::random::<u128>(),
                    Path::new(path).extension().unwrap().to_string_lossy()
                );
                let line = format!(
                    r#"sh -c '
umask 077
d="${{TMPDIR:-$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)}}"
d="${{d:-/tmp}}"
d="${{d%/}}/Reflex"
mkdir -p "$d" || exit 1
f="$d/{name}"
cat > "$f" || exit 1
sum=$(sha256sum < "$f" 2>/dev/null || shasum -a 256 < "$f") || exit 1
test "${{sum%% *}}" = "{digest}" || exit 1
printf %s "$f"'"#
                );
                let Ok(r) = rpc(
                    &self.core,
                    "machine.exec",
                    json!({"on":target,"input":input,"line":line,"timeout":30}),
                )
                .await
                else {
                    continue;
                };
                if r["code"] != 0 {
                    continue;
                }
                let Ok(bytes) = STANDARD.decode(s(&r, "stdout")) else {
                    continue;
                };
                let Ok(remote) = String::from_utf8(bytes) else {
                    continue;
                };
                if safe(&remote)
                    && remote.ends_with(&format!("/{name}"))
                    && !remote.contains(['\r', '\n'])
                {
                    verified = Some(remote);
                    break;
                }
            }
            let remote = verified.ok_or_else(|| anyhow!("could not verify image on target"))?;
            out.push(remote)
        }
        Ok(out)
    }
}
pub(super) fn verified(same: bool, complete: bool) -> bool {
    Batch::run(&BatchInput { same, complete }).send
}

#[tokio::test]
async fn remote_digest_retry_requires_verified_path() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let core = dir.path().join("core.sock");
    let socket = UnixListener::bind(&core)?;
    let feed = Feed::new(dir.path(), core.to_str().unwrap()).await?;
    let image = dir.path().join("example.png");
    fs::write(&image, b"pixels").await?;
    feed.api(
        "/api/feed/post",
        &json!({"title":"check","pane":"t5","media":[image]}),
    )
    .await?;
    let task = tokio::spawn(async move {
        let mut names = HashSet::new();
        for attempt in 0..2 {
            let (mut stream, _) = socket.accept().await.unwrap();
            let mut line = String::new();
            BufReader::new(&mut stream)
                .read_line(&mut line)
                .await
                .unwrap();
            let req: Value = serde_json::from_str(&line).unwrap();
            let params = &req["params"];
            assert_eq!(params["on"], "box");
            assert_eq!(params["input"], STANDARD.encode(b"pixels"));
            let script = s(params, "line");
            assert!(script.contains(&format!("{:x}", Sha256::digest(b"pixels"))));
            let name = script
                .split("f=\"$d/")
                .nth(1)
                .unwrap()
                .split('"')
                .next()
                .unwrap()
                .to_owned();
            let path = if attempt == 0 {
                "/tmp/wrong.png".into()
            } else {
                format!("/tmp/{name}")
            };
            assert!(names.insert(name));
            let response = json!({"result":{"code":0,"stdout":STANDARD.encode(path)}});
            stream
                .write_all(format!("{response}\n").as_bytes())
                .await
                .unwrap();
        }
    });
    let result = feed.copy_images(&[json!(image)], "box").await;
    tokio::time::timeout(Duration::from_secs(5), task).await??;
    assert!(result?[0].starts_with("/tmp/image-"));
    Ok(())
}

#[tokio::test]
async fn staged_temp_image_is_allowed_for_remote_copy() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let feed = Feed::new(dir.path(), dir.path().join("core.sock").to_str().unwrap()).await?;
    let staged_dir = std::env::temp_dir().join("reflex-media-test");
    fs::create_dir_all(&staged_dir).await?;
    let staged = staged_dir.join(format!("img-{:x}.png", rand::random::<u64>()));
    fs::write(&staged, b"\x89PNG\r\n\x1a\n").await?;
    let canonical = fs::canonicalize(&staged).await?;
    let res = feed.media(canonical.to_str().unwrap(), "").await;
    let _ = fs::remove_file(&staged).await;
    assert!(
        res.is_some(),
        "expected canonical macOS temp path {} to be allowed",
        canonical.display()
    );
    Ok(())
}
