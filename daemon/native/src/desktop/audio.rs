// One private output tap per writable Mac desktop, shared across its listeners.
// The WebSocket owns the subscription, not the longer-lived desktop process.
use super::*;
use tokio::sync::{oneshot, watch};

#[derive(Default)]
pub(super) struct Audio {
    playback: std::sync::Mutex<Playback>,
}

#[derive(Default)]
struct Playback {
    command: Option<Command>,
    listeners: usize,
    play_here: bool,
    tap: Option<Tap>,
}

struct Tap {
    _stop: oneshot::Sender<()>,
    ready: watch::Receiver<bool>,
}

impl Playback {
    fn reconcile(&mut self) {
        if self.listeners == 0 || self.play_here {
            self.tap = None;
        } else if self.tap.is_none() {
            if let Some(cmd) = &mut self.command {
                self.tap = launch(cmd).ok();
            }
        }
    }
}

fn launch(cmd: &mut Command) -> Result<Tap> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("REFLEX_TOKEN")
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let (stop, stopped) = oneshot::channel();
    let (tx, ready) = watch::channel(false);
    tokio::spawn(async move {
        let keep_alive = async {
            if let Ok(Ok(Some(line))) = timeout(Duration::from_secs(15), lines.next_line()).await {
                if line == "ready" {
                    tx.send_replace(true);
                    while input.write_all(b".").await.is_ok() {
                        tokio::time::sleep(Duration::from_secs(3)).await;
                    }
                }
            }
        };
        tokio::select! {
            _ = stopped => {},
            _ = keep_alive => {},
            _ = child.wait() => return,
        }
        drop(input);
        let _ = timeout(Duration::from_secs(2), child.wait()).await;
    });
    Ok(Tap { _stop: stop, ready })
}

impl Audio {
    pub fn new(cfg: &Config, machine: &Value) -> Self {
        let command = if machine["local"] == true {
            std::env::current_exe()
                .ok()
                .map(|exe| Command::new(exe.with_file_name("reflex-host-audio")))
        } else {
            ssh(
                cfg,
                machine,
                None,
                Some("exec /Applications/Reflex.app/Contents/Resources/reflex-host-audio"),
            )
            .ok()
        };
        Self {
            playback: std::sync::Mutex::new(Playback {
                command,
                ..Default::default()
            }),
        }
    }

    pub fn listen(&self) -> Listener<'_> {
        let mut p = self.playback.lock().unwrap();
        p.listeners += 1;
        p.reconcile();
        Listener(self)
    }

    pub fn stop(&self) {
        let mut p = self.playback.lock().unwrap();
        p.command = None;
        p.tap = None;
    }

    pub fn status(&self, change: Option<bool>) -> Value {
        let mut p = self.playback.lock().unwrap();
        if let Some(play) = change {
            p.play_here = play;
            p.reconcile();
        }
        let state = if p.listeners == 0 {
            "idle"
        } else if p.play_here {
            "local"
        } else {
            match &p.tap {
                Some(t) if t.ready.has_changed().is_ok() => {
                    if *t.ready.borrow() {
                        "silent"
                    } else {
                        "starting"
                    }
                }
                _ => "unavailable",
            }
        };
        json!({"playOnHost": p.play_here, "state": state})
    }
}

pub(super) struct Listener<'a>(&'a Audio);
impl Drop for Listener<'_> {
    fn drop(&mut self) {
        let mut p = self.0.playback.lock().unwrap();
        p.listeners -= 1;
        if p.listeners == 0 {
            p.play_here = false;
        }
        p.reconcile();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_last_listener_releases_and_resets_host_playback() {
        let audio = Audio::default();
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "echo ready; cat >/dev/null"]);
        audio.playback.lock().unwrap().command = Some(cmd);
        let a = audio.listen();
        let b = audio.listen();
        let mut ready = audio
            .playback
            .lock()
            .unwrap()
            .tap
            .as_ref()
            .unwrap()
            .ready
            .clone();
        timeout(Duration::from_secs(3), ready.changed())
            .await
            .unwrap()
            .unwrap();
        drop(a);
        assert_eq!(audio.status(None)["state"], "silent");
        assert_eq!(audio.status(Some(true))["state"], "local");
        timeout(Duration::from_secs(3), ready.changed())
            .await
            .unwrap()
            .unwrap_err();
        drop(b);
        assert_eq!(
            audio.status(None),
            json!({"state":"idle","playOnHost":false})
        );
        let _c = audio.listen();
        assert!(audio.playback.lock().unwrap().tap.is_some());
        audio.stop();
        assert_eq!(audio.status(None)["state"], "unavailable");
    }

    #[tokio::test]
    async fn missing_helper_does_not_claim_silence() {
        let audio = Audio::default();
        audio.playback.lock().unwrap().command =
            Some(Command::new("/nonexistent/reflex-host-audio"));
        let _listener = audio.listen();
        assert_eq!(audio.status(None)["state"], "unavailable");
    }
}
