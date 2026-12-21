// File and session transfers over the same authenticated hc transport as
// machine commands. Binary payloads never go through UTF-8 or argv.
use super::*;
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use std::io::{self, Seek};
use std::path::Component;
use tempfile::NamedTempFile;
mod creds;
mod lanes;
mod session;

const CHUNK: usize = 7_000_000; // hc limits each exec request/response to 8 MB
const TAR_FLAGS: &str =
    r#"$(tar --version 2>/dev/null | grep -q bsdtar && echo --no-mac-metadata --no-xattrs)"#;
fn txt(p: &Path) -> Result<&str> {
    p.to_str().context("non-UTF8 path")
}
fn relative(p: &str) -> Result<()> {
    ensure!(
        !p.is_empty()
            && !p.contains(['\n', '\r'])
            && Path::new(p)
                .components()
                .all(|c| matches!(c, Component::Normal(_) | Component::CurDir)),
        "expected a relative path below the source folder"
    );
    Ok(())
}
fn arg<'a>(a: &'a [String], i: usize, usage: &str) -> Result<&'a str> {
    a.get(i)
        .map(String::as_str)
        .with_context(|| usage.to_owned())
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn quiet(c: &mut Command) -> bool {
    c.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}
fn exists(m: &str, line: &str) -> bool {
    quiet(&mut rsh_raw(m, line))
}
fn input(m: &str, line: &str, bytes: &[u8]) -> Result<()> {
    let mut child = rsh_raw(m, line)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()?;
    let write = child.stdin.take().unwrap().write_all(bytes);
    let status = child.wait()?;
    write?;
    ensure!(status.success(), "transfer to {m} failed");
    Ok(())
}
fn mapped(src: &str, dst: &str, p: &str) -> Result<String> {
    let path = Path::new(p);
    ensure!(
        path.is_absolute()
            && !path.components().any(|c| c == Component::ParentDir)
            && !p.contains(['\n', '\r']),
        "invalid absolute path {p}"
    );
    if let Ok(rel) = path.strip_prefix(src) {
        return Ok(if rel.as_os_str().is_empty() {
            dst.into()
        } else {
            format!("{dst}/{}", txt(rel)?)
        });
    }
    if let Some(rel) = p.strip_prefix("/private/tmp/") {
        return Ok(format!("/tmp/{rel}"));
    }
    if p.starts_with("/tmp/") {
        return Ok(p.to_owned());
    }
    bail!("{p} is outside your home folder: only folders under ~ (and /tmp) move")
}
struct Source {
    machine: String,
    home: String,
}
impl Source {
    fn new(machine: &str) -> Result<Self> {
        Ok(Self {
            machine: machine.into(),
            home: remote_home(machine)?,
        })
    }
    fn expand(&self, p: &str, map_home: bool) -> String {
        if p == "~" || (map_home && Path::new(p) == home()) {
            return self.home.clone();
        }
        if let Some(rest) = p.strip_prefix("~/") {
            return format!("{}/{rest}", self.home);
        }
        if map_home && self.machine != "." {
            if let Ok(rest) = Path::new(p).strip_prefix(home()) {
                return format!("{}/{}", self.home, rest.display());
            }
        }
        p.into()
    }
    fn dest(&self, m: &str, p: &str) -> Result<String> {
        mapped(&self.home, &remote_home(m)?, p)
    }
    fn shell(&self, line: &str) -> Result<String> {
        rsh(&self.machine, line)
    }
    fn has(&self, line: &str) -> bool {
        exists(&self.machine, line)
    }
}

// Only remove names allocated by our transfer, including on failed sends.
struct Stage<'a> {
    m: &'a str,
    path: String,
    dir: bool,
}
impl<'a> Stage<'a> {
    fn new(m: &'a str, dir: bool) -> Result<Self> {
        let flag = if dir { "-d" } else { "" };
        let path = rsh(
            m,
            &format!(r#"umask 077; mktemp {flag} "${{TMPDIR:-/tmp}}/reflex.XXXXXX""#),
        )?;
        ensure!(
            path.starts_with('/')
                && path
                    .rsplit('/')
                    .next()
                    .is_some_and(|n| n.starts_with("reflex.") && n.len() == 13)
                && !path.contains('\n'),
            "invalid staging path"
        );
        Ok(Self { m, path, dir })
    }
}
impl Drop for Stage<'_> {
    fn drop(&mut self) {
        if !self.path.is_empty() {
            let flag = if self.dir { "-rf" } else { "-f" };
            let _ = rsh(self.m, &format!("rm {flag} {}", q(&self.path)));
        }
    }
}
pub(super) fn send(machine: &str, file: &Path, gzip: bool) -> Result<String> {
    let mut source = fs::File::open(file)?;
    if !gzip {
        let mut enc = GzEncoder::new(tempfile::tempfile()?, Compression::fast());
        io::copy(&mut source, &mut enc)?;
        source = enc.finish()?;
        source.rewind()?;
    }
    let mut stage = Stage::new(machine, false)?;
    let mut buf = vec![0; CHUNK];
    loop {
        let n = source.read(&mut buf)?;
        if n == 0 {
            break;
        }
        input(machine, &format!("cat >> {}", q(&stage.path)), &buf[..n])?;
    }
    Ok(std::mem::take(&mut stage.path))
}
fn uploaded(machine: &str, file: &Path, line: impl FnOnce(&str) -> String) -> Result<()> {
    let tmp = send(machine, file, false)?;
    let path = q(&tmp);
    let line = line(&path);
    let command = format!("trap {} EXIT; {line}", q(&format!("rm -f {path}")));
    if let Err(e) = rsh(machine, &command) {
        let _ = rsh(machine, &format!("rm -f {path}"));
        return Err(e);
    }
    Ok(())
}
fn write_remote(machine: &str, file: &Path, target: &str) -> Result<()> {
    let dest = q(target);
    uploaded(machine, file, |path| {
        format!(
            r#"set -e; umask 077; f={dest}; mkdir -p "$(dirname "$f")"
tmp=$(mktemp "$f.XXXXXX"); if gunzip -c {path} > "$tmp" && [ ! -d "$f" ] && mv -f "$tmp" "$f"; then exit 0; fi
rm -f "$tmp"; exit 1"#
        )
    })
}
pub(super) fn put(machine: &str, file: &Path, rel: &str) -> Result<()> {
    relative(rel)?;
    write_remote(machine, file, &format!("{}/{rel}", remote_home(machine)?))
}
fn unpack(machine: &str, file: &Path, dest: &str, private: bool) -> Result<()> {
    let dest = q(dest);
    let mask = if private { "umask 077;" } else { "" };
    uploaded(machine, file, |path| {
        format!(
            r#"set -e; {mask} mkdir -p {dest}
w=""; if tar --version 2>/dev/null | grep -q GNU; then w=--warning=no-unknown-keyword; fi
tar $w -xzf {path} -C {dest}"#
        )
    })
}
fn pull(src: &str, line: &str, out: &Path) -> Result<()> {
    let mut dest = fs::File::create(out)?;
    if src == "." {
        let status = rsh_raw(src, line)
            .stdout(dest)
            .stdin(Stdio::null())
            .status()?;
        ensure!(status.success(), "reading from {src} failed");
        return Ok(());
    }
    let stage = Stage::new(src, true)?;
    let d = q(&stage.path);
    // Preserve producer failures rather than silently accepting a partial archive.
    let pieces = rsh(
        src,
        &format!(
            r#"set -e; umask 077; d={d}; (
{line}
) > "$d/raw"
cd "$d"; gzip -c raw > all.gz; rm -f raw
split -b {CHUNK} -a 5 all.gz p.; printf '%s\n' p.*"#
        ),
    )?;
    let mut gz = tempfile::tempfile()?;
    for piece in pieces.lines() {
        ensure!(
            piece.starts_with("p.")
                && piece.len() == 7
                && piece[2..].bytes().all(|b| b.is_ascii_lowercase()),
            "invalid transfer chunk"
        );
        let mut cmd = rsh_raw(src, &format!("cat {d}/{piece}"));
        let r = cmd.stdin(Stdio::null()).output()?;
        ensure!(r.status.success(), "reading from {src} failed");
        gz.write_all(&r.stdout)?;
    }
    gz.rewind()?;
    io::copy(&mut GzDecoder::new(gz), &mut dest)?;
    Ok(())
}
fn file_bytes(m: &str, p: &str) -> Result<Vec<u8>> {
    let r = rsh_raw(m, &format!("cat {}", q(p)))
        .stdin(Stdio::null())
        .output()?;
    ensure!(r.status.success(), "cannot read {p} on {m}");
    Ok(r.stdout)
}
fn fixgit(m: &str, dest: &str, src: &Source) -> Result<()> {
    let target_home = remote_home(m)?;
    let files=rsh_raw(m,&format!(r#"cd {} || exit 1
find . -name node_modules -prune -o -name .git -print | while IFS= read -r g; do
 if [ -L "$g" ]; then continue; elif [ -f "$g" ]; then printf '%s\0' "$g"
 else find "$g" \( -name gitdir -o -name alternates -o -name config -o -name commondir \) -type f -size -64k -print0; fi
done"#,q(dest))).output()?;
    ensure!(
        files.status.success(),
        "cannot inspect repository in {dest}"
    );
    for f in std::str::from_utf8(&files.stdout)?
        .split('\0')
        .filter(|f| !f.is_empty())
    {
        relative(f)?;
        let path = format!("{dest}/{f}");
        let bytes = file_bytes(m, &path)?;
        let Ok(s) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let new = s
            .replace(&format!("{}/", src.home), &format!("{target_home}/"))
            .replace("/private/tmp/", "/tmp/");
        if s != new {
            let mut tmp = NamedTempFile::new()?;
            tmp.write_all(new.as_bytes())?;
            write_remote(m, tmp.path(), &path)?;
        }
    }
    Ok(())
}
fn sync(m: &str, src: &Source, d: &str, includes: &[&str], missing: bool) -> Result<String> {
    let path = if src.machine == "." {
        let folder = if d.is_empty() {
            env::current_dir()?
        } else {
            PathBuf::from(src.expand(d, false))
        };
        txt(&folder
            .canonicalize()
            .with_context(|| format!("no folder {d}"))?)?
        .to_owned()
    } else {
        ensure!(
            !d.is_empty(),
            "sync --from {}: name the folder there",
            src.machine
        );
        src.expand(d, true)
    };
    let top = src.shell(&format!(
        "cd {} && {{ git rev-parse --show-toplevel 2>/dev/null || pwd -P; }}",
        q(&path)
    ))?;
    let dest = src.dest(m, &top)?;
    if missing && exists(m, &format!("test -d {}", q(&dest))) {
        return Ok(dest);
    }
    eprintln!("Copying {}:{top} to {m}:{dest}...", src.machine);
    let mut extra = String::new();
    for f in includes {
        let f = Path::new(f);
        let f = if f.is_absolute() {
            f.strip_prefix(&top)
                .with_context(|| format!("sync: {} isn't in {top}", f.display()))?
        } else {
            f
        };
        let rel = txt(f)?;
        relative(rel)?;
        if src.machine == "." {
            ensure!(Path::new(&top).join(f).exists(), "sync: no {rel} in {top}")
        }
        extra.push_str(&format!("printf '%s\\0' {}; ", q(rel)));
    }
    let archive = NamedTempFile::new()?;
    pull(
        &src.machine,
        &format!(
            r#"cd {} && export COPYFILE_DISABLE=1 && if git rev-parse --git-dir >/dev/null 2>&1; then
{{ git ls-files -co --exclude-standard -z; printf '.git\0'; {extra} }} | tar {TAR_FLAGS} --null -T - -cf - 2>/dev/null
else tar {TAR_FLAGS} --exclude node_modules --exclude .DS_Store -cf - .; fi"#,
            q(&top)
        ),
        archive.path(),
    )?;
    unpack(m, archive.path(), &dest, false)?;
    fixgit(m, &dest, src)?;
    Ok(dest)
}
fn copy(m: &str, src: &Source, p: &str) -> Result<String> {
    let p = src.expand(p, true);
    let abs = if src.machine == "." {
        let f = Path::new(&p);
        ensure!(f.exists(), "copy: no {p}");
        let parent = f
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        txt(&parent
            .canonicalize()?
            .join(f.file_name().context("expected filename")?))?
        .into()
    } else {
        src.shell(&format!(r#"p={}; [ -e "$p" ] && cd "$(dirname "$p")" && printf '%s/%s' "$(pwd -P)" "$(basename "$p")""#,q(&p)))?
    };
    let dest = src.dest(m, &abs)?;
    eprintln!("Copying {}:{abs} to {m}:{dest}...", src.machine);
    let path = Path::new(&abs);
    let dir = txt(path.parent().context("expected parent")?)?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .context("expected filename")?;
    let archive = NamedTempFile::new()?;
    pull(
        &src.machine,
        &format!(
            "cd {} && COPYFILE_DISABLE=1 tar {TAR_FLAGS} --exclude .DS_Store -cf - -- {}",
            q(dir),
            q(name)
        ),
        archive.path(),
    )?;
    unpack(
        m,
        archive.path(),
        txt(Path::new(&dest)
            .parent()
            .context("missing destination parent")?)?,
        false,
    )?;
    Ok(dest)
}
fn run_at(a: &[String]) -> Result<()> {
    use std::{
        os::{
            fd::AsFd,
            unix::process::{CommandExt, ExitStatusExt},
        },
        time::{Duration, Instant},
    };
    let (mut machine, mut dir, mut seconds) = (".", "~", 120u64);
    let mut i = 0;
    while i < a.len() {
        let option = &a[i];
        match option.as_str() {
            "--" => {
                i += 1;
                break;
            }
            "--from" => machine = arg(a, i + 1, "--from needs a machine")?,
            "--cwd" => dir = arg(a, i + 1, "--cwd needs a folder")?,
            "--timeout" => seconds = arg(a, i + 1, "--timeout needs seconds")?.parse()?,
            _ => break,
        }
        i += 2
    }
    let src = Source::new(machine)?;
    let line = format!(
        "cd {} 2>/dev/null || cd; {}",
        q(&src.expand(dir, false)),
        a[i..].join(" ")
    );
    let mut cmd = if machine == "." {
        Command::new("sh")
    } else {
        let mut c = Command::new("hc");
        c.args([
            "exec",
            "--on",
            machine,
            "--timeout",
            &seconds.min(600).to_string(),
            "--",
            "sh",
        ]);
        c
    };
    cmd.args(["-lc", &line])
        .stderr(Stdio::from(io::stdout().as_fd().try_clone_to_owned()?));
    if machine != "." || seconds == 0 {
        return run_cmd(&mut cmd);
    }
    let mut child = cmd.process_group(0).spawn()?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            if status.success() {
                return Ok(());
            }
            bail!(Exit(
                status
                    .code()
                    .unwrap_or_else(|| 128 + status.signal().unwrap_or(1))
            ))
        }
        if start.elapsed().as_secs() >= seconds {
            // The login shell and its descendants are isolated in a fresh process group.
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.wait();
            bail!(Exit(128 + libc::SIGALRM))
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
pub(super) fn run(a: &[String]) -> Result<()> {
    let cmd = arg(a, 0, "expected a transfer command")?;
    let a = &a[1..];
    match cmd {
        "lane" => return lanes::run(a),
        "run-at" => return run_at(a),
        "list" => {
            let (p, from) = match a {
                [] => ("~", "."),
                [p] => (p.as_str(), "."),
                [k, m] if k == "--from" => ("~", m.as_str()),
                [p, k, m] if k == "--from" => (p.as_str(), m.as_str()),
                _ => bail!("list PATH [--from SRC]"),
            };
            let src = Source::new(from)?;
            return run_cmd(&mut rsh_raw(
                from,
                &format!("ls -lAh -- {}", q(&src.expand(p, false))),
            ));
        }
        _ => {}
    }
    let m = arg(a, 0, "a destination machine is required")?;
    let a = &a[1..];
    match cmd {
        "creds" => return creds::run(m, a),
        "session" => return session::run(m, a),
        "where" => {
            let p = arg(a, 0, "where MACHINE PATH")?;
            println!("{}", Source::new(".")?.dest(m, p)?);
            return Ok(());
        }
        "fixgit" => {
            let p = fs::canonicalize(a.first().map(String::as_str).unwrap_or("."))?;
            let src = Source::new(".")?;
            return fixgit(m, &src.dest(m, txt(&p)?)?, &src);
        }
        "sync" | "copy" | "bring" => {}
        _ => bail!("unknown transfer command {cmd}"),
    }
    let mut i = 0;
    let mut files = vec![];
    let mut include = vec![];
    let mut missing = false;
    let mut from = ".";
    while i < a.len() {
        match a[i].as_str() {
            "--from" => {
                i += 1;
                from = arg(a, i, "--from needs a machine")?
            }
            "--include" if cmd == "sync" => {
                i += 1;
                include.push(arg(a, i, "--include needs a path")?)
            }
            "--if-missing" if cmd == "sync" => missing = true,
            flag if cmd == "sync" && flag.starts_with('-') => bail!("sync: unknown {flag}"),
            file => files.push(file),
        }
        i += 1;
    }
    let src = Source::new(from)?;
    if cmd == "sync" {
        println!(
            "{}",
            sync(
                m,
                &src,
                files.last().copied().unwrap_or(""),
                &include,
                missing
            )?
        );
        return Ok(());
    }
    ensure!(!files.is_empty(), "{cmd} MACHINE PATH... [--from SRC]");
    for file in files {
        let p = src.expand(file, true);
        let p = if from == "." {
            txt(&env::current_dir()?.join(&p))?.to_owned()
        } else {
            p
        };
        let dest = if cmd == "bring" && src.has(&format!("test -e {}/.git", q(&p))) {
            sync(m, &src, &p, &[], false)?
        } else {
            copy(m, &src, &p)?
        };
        println!("{dest}");
    }
    Ok(())
}
#[cfg(test)]
mod tests;
