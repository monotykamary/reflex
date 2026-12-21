//! A parked channel remains subject to HC flow control. Replay only complete
//! writes counted by the browser parser, never a TCP receive offset.
use super::stream::Channel;
use std::{
    collections::{HashMap, VecDeque},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct Journal {
    floor: u64,
    position: u64,
    writes: VecDeque<Vec<u8>>,
}
impl Journal {
    pub(super) fn append(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.position += bytes.len() as u64;
        self.writes.push_back(bytes.to_vec());
        while self.position - self.floor > 1 << 20 || self.writes.len() > 4096 {
            self.floor += self.writes.pop_front().unwrap().len() as u64;
        }
    }
    fn suffix(&self, offset: u64) -> Option<Vec<u8>> {
        let mut at = self.floor;
        let mut out = Vec::new();
        for chunk in &self.writes {
            if at >= offset {
                if at - offset != out.len() as u64 {
                    return None;
                }
                out.extend_from_slice(chunk)
            }
            at += chunk.len() as u64;
        }
        if offset.checked_add(out.len() as u64) == Some(at) {
            Some(out)
        } else {
            None
        }
    }
}
#[derive(Clone, PartialEq)]
pub(super) struct Identity {
    pub core: String,
    pub pane: String,
    pub stream: String,
    pub gzip: bool,
    pub dims: (u16, u16),
}
struct Parked {
    identity: Identity,
    expires: Instant,
    channel: Channel,
    journal: Journal,
    credit: u32,
}
static PARKED: LazyLock<Mutex<HashMap<String, Parked>>> = LazyLock::new(Default::default);

pub(super) fn park(
    token: String,
    identity: Identity,
    channel: Channel,
    journal: Journal,
    credit: u32,
) {
    let ttl = Duration::from_secs(60);
    let mut map = PARKED.lock().unwrap();
    if map.len() >= 16 {
        return;
    }
    map.insert(
        token.clone(),
        Parked {
            identity,
            channel,
            journal,
            credit,
            expires: Instant::now() + ttl,
        },
    );
    tokio::spawn(async move {
        tokio::time::sleep(ttl).await;
        PARKED.lock().unwrap().remove(&token);
    });
}

pub(super) fn restore(
    token: &str,
    identity: &Identity,
    offset: Option<u64>,
) -> Option<(Channel, Vec<u8>, u32)> {
    let mut map = PARKED.lock().unwrap();
    let p = map.get(token)?;
    if &p.identity != identity {
        return None;
    }
    let p = map.remove(token)?;
    if p.expires <= Instant::now() {
        return None;
    }
    // A reload lost its parser and cannot apply a suffix. Reattach to core
    // for a clean snapshot instead of replaying side effects such as OSC 52.
    Some((p.channel, p.journal.suffix(offset?)?, p.credit))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_parser_boundaries() {
        let mut j = Journal::default();
        j.append(b"abc");
        j.append(b"def");
        assert_eq!(j.suffix(3).unwrap(), b"def");
        assert!(j.suffix(1).is_none());
        assert_eq!(j.suffix(6).unwrap(), b"");
        assert!(j.suffix(7).is_none());
        j.append(&vec![0; 1 << 20]);
        assert!(j.suffix(3).is_none());
        assert_eq!(j.suffix(6).unwrap().len(), 1 << 20);
    }
}
