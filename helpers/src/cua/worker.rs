use super::*;
use sha2::{Digest, Sha256};
use std::os::unix::fs::PermissionsExt;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command as Child;
use tokio::time::timeout;

pub const VERSION: &str = "0.91.1";

struct Scratch(PathBuf);
impl Scratch {
    fn new(base: &Path) -> Result<Self> {
        let dir = base.join(format!("rxcu-{}", Uuid::new_v4().simple()));
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
        Ok(Self(dir))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn install(target: &str, dest: &Path) -> Result<()> {
    let digest = match target {
        "darwin-universal" => "109f41a71009dc1071df6c9cec12894c259e73f884812d6a982ca8331b21f48f",
        "linux-x86_64" => "838f5c025b8bcc70580e29a117a365301b8a1a4b3b0612014300b1eaa196454d",
        "linux-arm64" => "005b2f5f964bf91e50eb2dfe4c0f03f099cb0b629632f0d50fd9c605e17b9c74",
        _ => bail!("unsupported desktop architecture"),
    };
    let parent = dest.parent().context("missing driver directory")?;
    mkdir(parent)?;
    let temp = Scratch::new(parent)?;
    let archive = temp.0.join("driver.tgz");
    let driver = temp.0.join("cua-driver");
    let url=format!("https://github.com/trycua/cua/releases/download/cua-driver-rs-v{VERSION}/cua-driver-rs-{VERSION}-{target}-binary.tar.gz");
    ensure!(
        Command::new("curl")
            .args([
                "-q",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "-fsSL",
                "--max-time",
                "90",
                &url,
                "-o"
            ])
            .arg(&archive)
            .status()?
            .success(),
        "download failed"
    );
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(&archive)?, &mut hash)?;
    ensure!(
        format!("{:x}", hash.finalize()) == digest,
        "Cua Driver archive checksum mismatch"
    );
    let list = Command::new("tar").arg("-tzf").arg(&archive).output()?;
    let name = std::str::from_utf8(&list.stdout)?
        .lines()
        .find(|s| matches!(*s, "cua-driver" | "./cua-driver"))
        .context("archive has no driver")?;
    ensure!(
        Command::new("tar")
            .arg("-xOzf")
            .arg(&archive)
            .arg(name)
            .stdout(fs::File::create(&driver)?)
            .status()?
            .success()
            && driver.metadata()?.len() > 0,
        "extracting driver"
    );
    fs::set_permissions(&driver, fs::Permissions::from_mode(0o755))?;
    fs::rename(driver, dest)?;
    Ok(())
}
fn linux_driver() -> Result<PathBuf> {
    ensure!(
        cfg!(target_os = "linux"),
        "use the signed Reflex app on macOS"
    );
    let path = home()?
        .join(".local/share/reflex/cua")
        .join(VERSION)
        .join("cua-driver");
    if !path.is_file() {
        install(
            match env::consts::ARCH {
                "aarch64" => "linux-arm64",
                "x86_64" => "linux-x86_64",
                _ => bail!("unsupported architecture"),
            },
            &path,
        )?
    }
    Ok(path)
}
fn driver(bin: &Path, dir: &Path) -> Result<Child> {
    let mut cmd = Child::new(bin);
    cmd.env_clear()
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for k in "HOME PATH USER LOGNAME LANG TMPDIR DISPLAY XAUTHORITY XDG_RUNTIME_DIR XDG_SESSION_TYPE WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS".split_whitespace(){
    if let Some(v)=env::var_os(k){cmd.env(k,v);}
 }
    cmd.env("CUA_DRIVER_EMBEDDED", "1")
        .env("CUA_DRIVER_HOST_BUNDLE_ID", "dev.reflex.app")
        .env("CUA_DRIVER_PERMISSION_MODE", "standard")
        .env("DO_NOT_TRACK", "1")
        .env("CUA_DRIVER_RS_HOME", dir);
    let runtime = path(
        "XDG_RUNTIME_DIR",
        format!("/run/user/{}", unsafe { libc::getuid() }).into(),
    );
    cmd.env("XDG_RUNTIME_DIR", &runtime);
    if env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none()
        && runtime
            .join("bus")
            .metadata()
            .is_ok_and(|m| m.file_type().is_socket())
    {
        cmd.env(
            "DBUS_SESSION_BUS_ADDRESS",
            format!("unix:path={}/bus", runtime.display()),
        );
    }
    if env::var_os("DISPLAY").is_none_or(|d| d.is_empty()) {
        let names: Vec<_> = fs::read_dir("/tmp/.X11-unix")?
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_socket()))
            .filter_map(|e| {
                e.file_name()
                    .to_str()?
                    .strip_prefix('X')?
                    .parse::<u32>()
                    .ok()
            })
            .collect();
        ensure!(
            names.len() == 1,
            "select an X11 DISPLAY on the desktop first"
        );
        cmd.env("DISPLAY", format!(":{}", names[0]));
    }
    // A disconnected SSH session or killed helper also terminates its driver.
    #[cfg(target_os = "linux")]
    unsafe {
        cmd.pre_exec(|| {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(cmd)
}
struct Host {
    bin: PathBuf,
    dir: Scratch,
    socket: PathBuf,
    live: Option<live::Live>,
    foreground: bool,
}
impl Host {
    async fn call(&mut self, b: &Value) -> Result<Value> {
        let name = s(b, "tool");
        ensure!(
            !name.is_empty()
                && name.bytes().all(|c| c.is_ascii_lowercase() || c == b'_')
                && b["args"].is_object(),
            "invalid driver request"
        );
        if matches!(name, "apps" | "computer") {
            if self.live.is_none() {
                let mut cmd = driver(&self.bin, &self.dir.0)?;
                // `cua-driver mcp --socket` serves the packed live surface unless
                // CUA_DRIVER_EMBEDDED=1 is set on the client process.
                cmd.env_remove("CUA_DRIVER_EMBEDDED")
                    .args(["mcp", "--socket"])
                    .arg(&self.socket);
                if self.foreground {
                    cmd.arg("--allow-foreground");
                }
                self.live = Some(live::Live::spawn(cmd).await?);
            }
            return self.live.as_mut().unwrap().call(name, &b["args"]).await;
        }
        let mut child = driver(&self.bin, &self.dir.0)?
            .args(["call", "--socket"])
            .arg(&self.socket)
            .arg(name)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b["args"].to_string().as_bytes())
            .await?;
        let mut bytes = vec![];
        child
            .stdout
            .take()
            .unwrap()
            .take(live::MAX + 1)
            .read_to_end(&mut bytes)
            .await?;
        ensure!(
            bytes.len() as u64 <= live::MAX && child.wait().await?.success(),
            "driver refused the call"
        );
        let result: Value = serde_json::from_slice(&bytes)?;
        ensure!(result["isError"] != true, "driver error");
        Ok(json!({"ok":true,"result":result}))
    }
}
async fn serve(args: &[String]) -> Result<()> {
    let bin = linux_driver()?;
    let lock = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(bin.parent().unwrap().parent().unwrap().join("desktop.lock"))?;
    lock.try_lock()
        .context("another controller owns this desktop")?;
    let dir = Scratch::new(Path::new("/tmp"))?;
    let socket = dir.0.join("driver.sock");
    let mut cmd = driver(&bin, &dir.0)?;
    cmd.args(["serve", "--embedded", "--socket"])
        .arg(&socket)
        .arg("--pid-file")
        .arg(dir.0.join("driver.pid"))
        .args(["--permission-mode", "standard", "--no-automation-prompts"]);
    if args.iter().any(|s| s == "profile") {
        cmd.args(["--grant", "existing-profile"]);
    }
    let mut daemon = cmd.spawn()?;
    let mut host = Host {
        bin,
        dir,
        socket,
        live: None,
        foreground: args.iter().any(|s| s == "foreground"),
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    let (eof, closed) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let mut input = tokio::io::BufReader::new(tokio::io::stdin());
        loop {
            let mut buf = Vec::new();
            if !matches!(
                (&mut input).take(131073).read_until(b'\n', &mut buf).await,
                Ok(1..=131072)
            ) {
                break;
            }
            let Ok(v) = serde_json::from_slice::<Value>(&buf) else {
                break;
            };
            if tx.send(v).await.is_err() {
                break;
            }
        }
        let _ = eof.send(());
    });
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let mut hup = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup())?;
    let result = tokio::select! {
      _=closed=>Ok(()),_=term.recv()=>Ok(()),_=hup.recv()=>Ok(()),
      _=daemon.wait()=>Err(anyhow::anyhow!("driver exited")),
      result=async{
        timeout(Duration::from_secs(10),async{while !host.socket.exists(){tokio::time::sleep(Duration::from_millis(50)).await}}).await?;
        while let Some(b)=rx.recv().await{
           let reply=match timeout(Duration::from_secs(130),host.call(&b)).await{
              Ok(Ok(reply))=>reply,
              _=>{host.live=None;json!({"ok":false,"error":"Driver refused or failed the call"})}
           };
           live::write(&mut tokio::io::stdout(),&reply).await?;
        }
        Ok(())
      }=>result,
    };
    let _ = daemon.kill().await;
    result
}
pub(super) fn run(args: &[String]) -> Result<()> {
    match args[0].as_str() {
        "_bundle" => install(
            "darwin-universal",
            Path::new(args.get(1).context("missing output path")?),
        ),
        "_provision" => {
            println!("{}", linux_driver()?.display());
            Ok(())
        }
        _ => {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?;
            let result = rt.block_on(serve(args));
            rt.shutdown_background();
            if let Err(e) = &result {
                println!("{}", json!({"ok":false,"error":e.to_string()}))
            }
            result
        }
    }
}
