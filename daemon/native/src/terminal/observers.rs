//! A single read-only attachment per core, pane and viewport. A new observer
//! receives an exact prefix before live frames. Never synthesize a parser
//! checkpoint halfway through an escape sequence. Once history exceeds the
//! cap, new viewers start a fresh group and existing viewers keep streaming.
use super::*;
use std::sync::Weak;

type Key = (String, String, u16, u16);
type Groups = HashMap<Key, Weak<Mutex<Group>>>;
static GROUPS: LazyLock<Mutex<Groups>> = LazyLock::new(Default::default);
const HISTORY: usize = 2 << 20;
const QUEUE: usize = 32;
// Private marker in the viewer queue only. The upstream forwards DATA only.
pub(super) const REATTACH: u8 = 255;
#[derive(Default)]
struct Group {
    closed: Arc<tokio::sync::Notify>,
    prefix: Option<Vec<u8>>,
    viewers: Vec<mpsc::Sender<Frame>>,
}
impl Group {
    fn join(&mut self, tx: mpsc::Sender<Frame>) -> bool {
        let Some(bytes) = &self.prefix else {
            return false;
        };
        if !bytes.is_empty()
            && tx
                .try_send(Frame {
                    channel: 1,
                    kind: 0,
                    bytes: bytes.clone(),
                })
                .is_err()
        {
            return false;
        }
        self.viewers.push(tx);
        true
    }
    fn publish(&mut self, bytes: &[u8]) {
        if let Some(prefix) = &mut self.prefix {
            if prefix.len() + bytes.len() <= HISTORY {
                prefix.extend_from_slice(bytes)
            } else {
                self.prefix = None
            }
        }
        // Isolate slow readers. Ending their attachment forces a clean replay
        // instead of letting their next diff reference a missing base.
        self.viewers.retain(|tx| {
            // Reserve one slot to distinguish a full queue from a PTY exit.
            // Leave room for a prefix and a complete maximum-sized core write.
            for part in bytes.chunks((MAX as usize).div_ceil(QUEUE - 2)) {
                if tx.capacity() <= 1 {
                    let _ = tx.try_send(Frame {
                        channel: 1,
                        kind: REATTACH,
                        bytes: vec![],
                    });
                    return false;
                }
                if tx
                    .try_send(Frame {
                        channel: 1,
                        kind: 0,
                        bytes: part.to_vec(),
                    })
                    .is_err()
                {
                    return false;
                }
            }
            true
        });
    }
}
pub(super) fn subscribe(core: &str, pane: &str, cols: u16, rows: u16) -> Channel {
    let key = (core.to_string(), pane.to_string(), cols, rows);
    let (tx, rx) = mpsc::channel(QUEUE);
    let mut channel = Channel {
        on_close: None,
        writer: None,
        id: 1,
        rx,
        reader: None,
    };
    let mut groups = GROUPS.lock().unwrap();
    groups.retain(|_, g| g.strong_count() > 0);
    if let Some(group) = groups.get(&key).and_then(Weak::upgrade) {
        let mut state = group.lock().unwrap();
        if state.join(tx.clone()) {
            channel.on_close = Some(state.closed.clone());
            return channel;
        }
    }
    let closed = Arc::new(tokio::sync::Notify::new());
    channel.on_close = Some(closed.clone());
    let group = Arc::new(Mutex::new(Group {
        closed,
        prefix: Some(vec![]),
        viewers: vec![tx],
    }));
    groups.insert(key.clone(), Arc::downgrade(&group));
    tokio::spawn(async move {
        let _ = drive(key, &group).await;
        let mut state = group.lock().unwrap();
        state.prefix = None;
        state.viewers.clear();
    });
    channel
}
async fn drive((core, pane, cols, rows): Key, group: &Mutex<Group>) -> Result<()> {
    let mut source = timeout(
        Duration::from_secs(12),
        Channel::attach(&core, &pane, cols, rows, false),
    )
    .await??;
    let closed = group.lock().unwrap().closed.clone();
    loop {
        tokio::select! {
            frame=source.rx.recv()=>{
                let Some(frame)=frame else {break};
                if frame.channel!=source.id{continue}
                if frame.kind==2{break}
                if frame.kind!=0 || frame.bytes.is_empty(){continue}
                let n=frame.bytes.len() as u32;
                group.lock().unwrap().publish(&frame.bytes);
                source.write(1,&n.to_le_bytes()).await?;
            }
            _=closed.notified()=>group.lock().unwrap().viewers.retain(|tx|!tx.is_closed()),
        }
        let mut state = group.lock().unwrap();
        if state.viewers.is_empty() {
            state.prefix = None;
            break;
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn two_readers_share_one_read_only_core_attachment() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("core");
        let listener = tokio::net::UnixListener::bind(&path)?;
        let core = path.to_str().unwrap();
        timeout(Duration::from_secs(3), async {
            let mut a = subscribe(core, "pane", 80, 24);
            let (read, mut w) = listener.accept().await?.0.into_split();
            let mut r = BufReader::new(read);
            r.read_line(&mut String::new()).await?;
            w.write_all(b"{\"result\":{\"framed\":true}}\n").await?;
            let call: Value = serde_json::from_slice(&read_frame(&mut r).await?.bytes)?;
            assert_eq!(call["method"], "terminal.attach");
            assert_eq!(call["params"]["observe"], true);
            send(&mut w, 0, 0, br#"{"id":1,"result":{"channel":7}}"#).await?;
            send(&mut w, 7, 0, b"prefix").await?;
            assert_eq!(a.rx.recv().await.unwrap().bytes, b"prefix");
            let mut b = subscribe(core, "pane", 80, 24);
            assert_eq!(b.rx.recv().await.unwrap().bytes, b"prefix");
            assert!(b.write(0, b"input").await.is_err());
            let credit = read_frame(&mut r).await?;
            assert_eq!((credit.channel, credit.kind), (7, 1));
            assert_eq!(credit.bytes, 6u32.to_le_bytes());
            drop(a);
            send(&mut w, 7, 0, b"next").await?;
            assert_eq!(b.rx.recv().await.unwrap().bytes, b"next");
            send(&mut w, 7, 2, b"").await?;
            assert!(b.rx.recv().await.is_none());
            Ok(())
        })
        .await?
    }

    #[test]
    fn joins_never_split_replay_or_block_other_readers() {
        let mut g = Group {
            prefix: Some(vec![]),
            ..Default::default()
        };
        let (slow, mut stalled) = mpsc::channel(2);
        assert!(g.join(slow));
        g.publish(b"abc\x1b[");
        let (tx, mut rx) = mpsc::channel(3);
        assert!(g.join(tx));
        g.publish(b"31mred");
        assert_eq!(stalled.try_recv().unwrap().bytes, b"abc\x1b[");
        assert_eq!(stalled.try_recv().unwrap().kind, REATTACH);
        assert_eq!(rx.try_recv().unwrap().bytes, b"abc\x1b[");
        assert_eq!(rx.try_recv().unwrap().bytes, b"31mred");
        assert_eq!(g.viewers.len(), 1);
        g.publish(&vec![0; HISTORY]);
        assert!(!g.join(mpsc::channel(1).0));
    }
}
