use super::*;
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader},
    time::{SystemTime, UNIX_EPOCH},
};
fn sent(src: &Source, m: &str, name: &str) -> Result<PathBuf> {
    ensure!(
        Path::new(m).components().count() == 1
            && (m == "." || matches!(Path::new(m).components().next(), Some(Component::Normal(_)))),
        "invalid destination machine"
    );
    let dir = dir().join("sent").join(m);
    fs::create_dir_all(&dir)?;
    Ok(dir.join(format!("{}:{name}", src.machine).replace('/', "_")))
}
fn record(path: &Path, data: &str) -> Result<()> {
    let mut tmp = NamedTempFile::new_in(path.parent().context("missing record directory")?)?;
    tmp.write_all(data.as_bytes())?;
    tmp.persist(path)?;
    Ok(())
}
fn range(path: &str, from: u64, len: u64) -> String {
    format!("tail -c +{} {} | head -c {len}", from + 1, q(path))
}
fn tail(src: &Source, path: &str, end: u64, limit: u64) -> Result<Vec<u8>> {
    let len = end.min(limit);
    if len == 0 {
        return Ok(vec![]);
    }
    let data = rsh_raw(&src.machine, &range(path, end - len, len)).output()?;
    ensure!(
        data.status.success() && data.stdout.len() as u64 == len,
        "transcript changed during transfer"
    );
    Ok(data.stdout)
}
fn before(src: &Source, path: &str, at: u64) -> Result<String> {
    Ok(format!("{:x}", Sha256::digest(tail(src, path, at, 4096)?)))
}
fn end(src: &Source, path: &str) -> Result<u64> {
    let mut offset = src
        .shell(&format!("wc -c < {}", q(path)))?
        .trim()
        .parse::<u64>()?;
    while offset > 0 {
        let bytes = tail(src, path, offset, 65536)?;
        offset -= bytes.len() as u64;
        if let Some(last) = bytes.iter().rposition(|&x| x == b'\n') {
            return Ok(offset + last as u64 + 1);
        }
    }
    Ok(0)
}
// Match only serialized cwd properties, preserving signed transcript bytes.
// Do not parse and re-encode the whole line or replace occurrences in text.
fn rewrite(r: impl Read, mut w: impl Write, old: &str, new: &str) -> Result<()> {
    let prefix = |s: &str| -> Result<String> {
        let value = serde_json::to_string(s)?;
        Ok(format!("\"cwd\":{}", &value[..value.len() - 1]))
    };
    let from = prefix(old)?;
    let to = prefix(new)?;
    let mut reader = BufReader::new(r);
    let mut buf = vec![];
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf)? == 0 {
            break;
        }
        let mut start = 0;
        for (i, window) in buf.windows(from.len() + 1).enumerate() {
            if window.starts_with(from.as_bytes()) && matches!(window[from.len()], b'"' | b'/') {
                w.write_all(&buf[start..i])?;
                w.write_all(to.as_bytes())?;
                start = i + from.len();
            }
        }
        w.write_all(&buf[start..])?;
    }
    Ok(())
}
fn log(src: &Source, m: &str, path: &str, rel: &str) -> Result<()> {
    relative(rel)?;
    let marker = sent(src, m, rel)?;
    let finish = end(src, path)?;
    let digest = before(src, path, finish)?;
    let metadata = fs::read_to_string(&marker).unwrap_or_default();
    let lines = metadata.lines().collect::<Vec<_>>();
    let mut offset = 0;
    let mut written = 0;
    if let [prev, hash, size] = lines.as_slice() {
        if let (Ok(at), Ok(n)) = (prev.parse::<u64>(), size.parse::<u64>()) {
            if at > 0 && at <= finish && before(src, path, at)? == *hash {
                offset = at;
                written = n;
            }
        }
    }
    let dest_home = remote_home(m)?;
    loop {
        let raw = NamedTempFile::new()?;
        let mut data = NamedTempFile::new()?;
        if finish > offset {
            pull(
                &src.machine,
                &range(path, offset, finish - offset),
                raw.path(),
            )?;
            ensure!(
                raw.as_file().metadata()?.len() == finish - offset,
                "transcript changed during transfer"
            );
            rewrite(
                fs::File::open(raw.path())?,
                &mut data,
                &src.home,
                &dest_home,
            )?;
        }
        let size = data.as_file().metadata()?.len();
        if offset == 0 {
            put(m, data.path(), rel)?;
            written = size;
            break;
        }
        let dest = q(&format!("{dest_home}/{rel}"));
        // Append only to the copy left by the previous transfer. On failure,
        // retry from byte zero and replace the file atomically.
        let append = uploaded(m, data.path(), |tmp| {
            format!(
                r#"f={dest}
[ -f "$f" ] && [ ! -L "$f" ] && [ "$(wc -c < "$f")" -eq {written} ] && gunzip -c {tmp} >> "$f""#
            )
        });
        if append.is_ok() {
            written += size;
            break;
        }
        offset = 0;
    }
    record(&marker, &format!("{finish}\n{digest}\n{written}\n"))
}
fn directory(src: &Source, m: &str, parent: &str, name: &str, dest: &str) -> Result<()> {
    let path = format!("{parent}/{name}");
    if !src.has(&format!("test -d {}", q(&path))) {
        return Ok(());
    }
    let marker = sent(src, m, &path)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let list = if let Some(t) = fs::read_to_string(&marker)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
    {
        format!(
            "find {} -type f -mmin -{} -print0",
            q(name),
            now.saturating_sub(t) / 60 + 2
        )
    } else {
        format!("printf '%s\\0' {}", q(name))
    };
    let archive = NamedTempFile::new()?;
    pull(
        &src.machine,
        &format!(
            "cd {} && {list} | COPYFILE_DISABLE=1 tar {TAR_FLAGS} --null -T - -cf -",
            q(parent)
        ),
        archive.path(),
    )?;
    unpack(m, archive.path(), dest, false)?;
    record(&marker, &format!("{now}\n"))
}
fn trust(m: &str, hb: &str, profile: &str, cwd: &str) -> Result<()> {
    let rel = if profile.is_empty() {
        ".claude.json".into()
    } else {
        format!("{hb}/.claude.json")
    };
    let path = format!("{}/{rel}", remote_home(m)?);
    let mut v = if exists(m, &format!("test -f {}", q(&path))) {
        serde_json::from_slice(&file_bytes(m, &path)?)?
    } else {
        json!({})
    };
    ensure!(
        v.is_object() && (v["projects"].is_null() || v["projects"].is_object()),
        "invalid Claude settings"
    );
    ensure!(
        v["projects"][cwd].is_null() || v["projects"][cwd].is_object(),
        "invalid Claude project"
    );
    v["projects"][cwd]["hasTrustDialogAccepted"] = json!(true);
    v["hasCompletedOnboarding"] = json!(true);
    let mut temp = NamedTempFile::new()?;
    serde_json::to_writer_pretty(&mut temp, &v)?;
    put(m, temp.path(), &rel)
}
pub(super) fn run(m: &str, a: &[String]) -> Result<()> {
    ensure!(
        a.len() >= 3,
        "session MACHINE KIND ID CWD [--from SRC] [--profile NAME]"
    );
    let (kind, id, cwd) = (a[0].as_str(), a[1].as_str(), a[2].as_str());
    let (mut from, mut profile) = (".", "");
    for chunk in a[3..].chunks(2) {
        let value = arg(chunk, 1, "missing session option value")?;
        match chunk[0].as_str() {
            "--from" => from = value,
            "--profile" => profile = value,
            k => bail!("session: unknown {k}"),
        }
    }
    ensure!(
        !profile.starts_with('.')
            && profile
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b)),
        "session: no profile {profile}"
    );
    let pi = matches!(kind, "pi" | "pi-fabric");
    ensure!(
        crate::capabilities::CROSS_MACHINE.contains(&kind),
        "Reflex can't move a {kind} session (claude, pi, pi-fabric and codex only)"
    );
    ensure!(
        !id.is_empty()
            && !id.contains(['\r', '\n'])
            && ((pi && id.starts_with('/'))
                || (!id.contains(['/', '*', '?', '[', ']']) && !id.starts_with(['.', '-']))),
        "invalid session id"
    );
    let src = Source::new(from)?;
    let rh = remote_home(m)?;
    let rcwd = mapped(&src.home, &rh, cwd)?;
    rsh(m, &format!("mkdir -p {}", q(&rcwd)))?;
    let hb = if !profile.is_empty() {
        format!(".reflex/profiles/{kind}/{profile}/{kind}")
    } else if pi {
        ".pi/agent".into()
    } else {
        format!(".{kind}")
    };
    let base = format!("{}/{hb}", src.home);
    let mut out = id.to_owned();
    if kind == "claude" {
        let folder = |s: &str| s.replace(['/', '.'], "-");
        let parent = format!("{base}/projects/{}", folder(cwd));
        let f = format!("{parent}/{id}.jsonl");
        ensure!(
            src.has(&format!("test -f {}", q(&f))),
            "no claude session {id} for {cwd} on {from}"
        );
        let rel = format!("{hb}/projects/{}", folder(&rcwd));
        log(&src, m, &f, &format!("{rel}/{id}.jsonl"))?;
        for name in [id, "memory"] {
            directory(&src, m, &parent, name, &format!("{rh}/{rel}"))?
        }
        if trust(m, &hb, profile, &rcwd).is_err() {
            eprintln!("Could not update Claude project settings on {m}")
        }
    } else if pi {
        let folder = |s: &str| format!("--{}--", s.trim_start_matches('/').replace('/', "-"));
        let f = if id.starts_with('/') {
            id.into()
        } else {
            src.shell(&format!(
                "ls -t {}/*{}*.jsonl 2>/dev/null | head -n 1",
                q(&format!("{base}/sessions/{}", folder(cwd))),
                q(id)
            ))?
        };
        ensure!(
            !f.is_empty() && src.has(&format!("test -f {}", q(&f))),
            "no {kind} session {id} for {cwd} on {from}"
        );
        let name = Path::new(&f)
            .file_name()
            .and_then(|n| n.to_str())
            .context("invalid file name")?;
        let rel = format!("{hb}/sessions/{}/{name}", folder(&rcwd));
        log(&src, m, &f, &rel)?;
        if id.starts_with('/') {
            out = format!("{rh}/{rel}")
        }
    } else {
        let root = format!("{base}/sessions/");
        let f = src.shell(&format!(
            "find {} -name {} 2>/dev/null | head -n 1",
            q(&root),
            q(&format!("*{id}*.jsonl"))
        ))?;
        let suffix = f
            .strip_prefix(&root)
            .with_context(|| format!("no codex session {id} on {from}"))?;
        log(&src, m, &f, &format!("{hb}/sessions/{suffix}"))?;
    }
    if m != "." {
        input(
            m,
            r#"mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/home""#,
            format!("{}\n", json!({"home":self_id()?,"origin":from})).as_bytes(),
        )?;
    }
    println!("{rcwd}\t{out}");
    Ok(())
}
#[test]
fn signed_content_unchanged() {
    let source=br#"{"cwd":"/Users/j/a","text":"\"cwd\":\"/Users/j/a\"","other":"/Users/j","nested":{"cwd":"/Users/jj"}}"#;
    let mut out = vec![];
    rewrite(&source[..], &mut out, "/Users/j", "/home/new").unwrap();
    assert_eq!(out,br#"{"cwd":"/home/new/a","text":"\"cwd\":\"/Users/j/a\"","other":"/Users/j","nested":{"cwd":"/Users/jj"}}"#);
}
