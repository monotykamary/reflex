// RS2 never compresses file or control traffic. A successful attach response
// assigns a terminal channel. CLOSE and reassignment invalidate all its slots.
use anyhow::{ensure, Result};
use flate2::{Compress, Compression, FlushCompress};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    env,
    io::{Read, Write},
    net::IpAddr,
    process::{Command, Stdio},
    sync::atomic::{AtomicI32, Ordering},
    time::{Duration, Instant},
};
pub const MAX: usize = 65536;

// Both relay sides own exactly one child. A disconnected SSH session must
// stop its transport even while the relay is blocked in read_exact.
static CHILD: AtomicI32 = AtomicI32::new(0);
extern "C" fn stop(signal: libc::c_int) {
    let pid = CHILD.load(Ordering::Relaxed);
    // Only async-signal-safe operations are permitted in this handler.
    unsafe {
        if pid > 0 {
            libc::kill(pid, signal);
        }
        libc::_exit(128 + signal)
    }
}
pub struct ForwardSignals;
impl ForwardSignals {
    pub fn new(child: &std::process::Child) -> Self {
        CHILD.store(child.id() as i32, Ordering::Relaxed);
        unsafe {
            for signal in [libc::SIGHUP, libc::SIGTERM, libc::SIGINT] {
                libc::signal(signal, stop as *const () as libc::sighandler_t);
            }
        }
        Self
    }
}
impl Drop for ForwardSignals {
    fn drop(&mut self) {
        CHILD.store(0, Ordering::Relaxed);
    }
}

fn local() -> bool {
    let ssh = env::var("SSH_CONNECTION").unwrap_or_default();
    let fields: Vec<_> = ssh.split_whitespace().collect();
    let ip = |value: &str| value.split('%').next()?.parse::<IpAddr>().ok();
    let [a, _, b, _] = &fields[..] else {
        return false;
    };
    match (ip(a), ip(b)) {
        (Some(IpAddr::V4(a)), Some(IpAddr::V4(b))) => {
            (a.is_private() || a.is_loopback()) && a.octets()[..3] == b.octets()[..3]
        }
        (Some(IpAddr::V6(a)), Some(IpAddr::V6(b))) => {
            (a.is_unique_local() || a.is_loopback()) && a.octets()[..8] == b.octets()[..8]
        }
        _ => false,
    }
}
fn common(a: &[u8], b: &[u8]) -> (usize, usize) {
    let first = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let suffix = a[first..]
        .iter()
        .rev()
        .zip(b[first..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    (first, suffix)
}
fn repaint(a: &[u8], b: &[u8]) -> Option<Vec<u8>> {
    if a.len().min(b.len()) < 512
        || a.len().abs_diff(b.len()) > 32
        || !b.windows(2).any(|p| p == b"\x1b[")
    {
        return None;
    }
    let (first, last) = common(a, b);
    let mid = &b[first..b.len() - last];
    if mid.len() > 16 {
        return None;
    }
    let mut data = vec![b'D'];
    data.extend((first as u16).to_be_bytes());
    data.extend((last as u16).to_be_bytes());
    data.extend(adler2::adler32_slice(b).to_be_bytes());
    data.extend(mid);
    Some(data)
}
#[derive(Default)]
struct Slot {
    channel: u32,
    bytes: Vec<u8>,
    used: u64,
}
#[derive(Default)]
struct Encoder {
    local: bool,
    clock: u64,
    slots: [Slot; 32],
    history: HashMap<u32, Vec<u8>>,
    terms: HashSet<u32>,
    retry: HashMap<u32, (Instant, usize)>,
    hello: Vec<u8>,
    ready: bool,
    raw_only: bool,
    header: Vec<u8>,
    remaining: usize,
    kind: u8,
    channel: u32,
    small: Option<Vec<u8>>,
    reply: Option<Vec<u8>>,
    raw: Vec<u8>,
    wire: Vec<u8>,
}
impl Encoder {
    fn flush(&mut self) {
        for chunk in self.raw.chunks(MAX) {
            self.wire.extend((chunk.len() as u32).to_be_bytes());
            self.wire.extend(chunk);
        }
        self.raw.clear();
    }
    fn forget(&mut self, id: u32) {
        self.terms.remove(&id);
        self.retry.remove(&id);
        let mut reset = self.history.remove(&id).is_some();
        for slot in &mut self.slots {
            if slot.channel == id && id != 0 {
                *slot = Slot::default();
                reset = true
            }
        }
        if reset {
            self.flush();
            self.wire.extend(0x80000004u32.to_be_bytes());
            self.wire.extend(id.to_be_bytes())
        }
    }
    fn tiny(&mut self, id: u32, payload: Vec<u8>) {
        if !payload.windows(2).any(|p| p == b"\x1b[")
            || !payload.windows(3).any(|p| {
                matches!(
                    p,
                    [0xe2, 0x9c, 0xa2 | 0xa3 | 0xb3 | 0xb6 | 0xbb | 0xbd]
                        | [
                            0xe2,
                            0xa0,
                            0x8b | 0x99 | 0xb9 | 0xb8 | 0xbc | 0xb4 | 0xa6 | 0xa7 | 0x87 | 0x8f
                        ]
                )
            })
        {
            self.raw.extend(id.to_le_bytes());
            self.raw.push(0);
            self.raw.extend((payload.len() as u32).to_le_bytes());
            self.raw.extend(payload);
            return;
        }
        self.flush();
        self.clock += 1;
        if let Some((i, slot)) = self
            .slots
            .iter_mut()
            .enumerate()
            .find(|(_, s)| s.channel == id && s.bytes == payload)
        {
            slot.used = self.clock;
            self.wire.push(0x40 + i as u8);
            return;
        }
        let mut counts = HashMap::new();
        for s in &self.slots {
            if s.channel != 0 {
                *counts.entry(s.channel).or_insert(0) += 1;
            }
        }
        let victim = if counts.get(&id).copied().unwrap_or_default() >= 10 {
            id
        } else if let Some(i) = self.slots.iter().position(|s| s.channel == 0) {
            self.store_tiny(i, id, payload);
            return;
        } else {
            *counts.iter().max_by_key(|(ch, n)| (**n, **ch)).unwrap().0
        };
        let i = self
            .slots
            .iter()
            .enumerate()
            .filter(|(_, s)| s.channel == victim)
            .min_by_key(|(_, s)| s.used)
            .unwrap()
            .0;
        self.store_tiny(i, id, payload)
    }
    fn store_tiny(&mut self, index: usize, id: u32, payload: Vec<u8>) {
        let mut encoded = vec![0x20 + index as u8];
        encoded.extend(id.to_be_bytes());
        encoded.push(payload.len() as u8);
        encoded.extend(&payload);
        for (i, slot) in self
            .slots
            .iter()
            .enumerate()
            .filter(|(_, s)| s.channel == id)
        {
            let (first, last) = common(&slot.bytes, &payload);
            let mid = &payload[first..payload.len() - last];
            if mid.len() <= 16 && mid.len() + 5 < encoded.len() {
                encoded = vec![
                    0x60 + index as u8,
                    i as u8,
                    first as u8,
                    last as u8,
                    mid.len() as u8,
                ];
                encoded.extend(mid);
            }
        }
        self.wire.extend(encoded);
        self.slots[index] = Slot {
            channel: id,
            used: self.clock,
            bytes: payload,
        }
    }
    fn record(&mut self, data: &[u8]) -> Result<()> {
        let id = self.channel;
        if self.kind == 0
            && self.terms.contains(&id)
            && data.len() >= if self.local { 1024 } else { 256 }
        {
            if let Some((at, left)) = self.retry.get_mut(&id) {
                if at.elapsed() < Duration::from_millis(250) && *left != 0 {
                    *left = left.saturating_sub(data.len());
                    self.raw.extend(data);
                    return Ok(());
                }
            }
            self.retry.remove(&id);
            let prev = self.history.get(&id).map(Vec::as_slice).unwrap_or_default();
            let packed = if let Some(value) = repaint(prev, data) {
                value
            } else {
                let mut codec = Compress::new(Compression::new(2), true);
                if !prev.is_empty() {
                    codec.set_dictionary(prev)?;
                }
                let mut out = Vec::with_capacity(data.len() + 2048);
                let status = codec.compress_vec(data, &mut out, FlushCompress::Finish)?;
                ensure!(
                    status == flate2::Status::StreamEnd,
                    "incomplete compression"
                );
                out
            };
            let saved = data.len().saturating_sub(packed.len() + 4);
            if saved >= data.len() / if self.local { 4 } else { 16 } {
                self.flush();
                self.wire
                    .extend((0x80000000u32 | ((packed.len() + 4) as u32)).to_be_bytes());
                self.wire.extend(id.to_be_bytes());
                self.wire.extend(packed);
                self.history
                    .insert(id, data[data.len().saturating_sub(32768)..].to_vec());
                return Ok(());
            }
            self.retry.insert(id, (Instant::now(), MAX));
        }
        self.raw.extend(data);
        Ok(())
    }
    fn encode(&mut self, mut data: &[u8]) -> Result<()> {
        if !self.ready {
            let len = data
                .iter()
                .position(|v| *v == 10)
                .map_or(data.len(), |i| i + 1);
            self.hello.extend(&data[..len]);
            self.raw.extend(&data[..len]);
            data = &data[len..];
            if self.hello.last() == Some(&10) || self.hello.len() > MAX {
                self.ready = true;
                self.raw_only = !serde_json::from_slice::<Value>(&self.hello)
                    .is_ok_and(|v| v["result"]["framed"] == true);
                self.hello.clear();
            }
        }
        if self.raw_only {
            self.raw.extend(data);
            return Ok(());
        }
        while !data.is_empty() {
            if self.remaining == 0 {
                let n = data.len().min(9 - self.header.len());
                self.header.extend(&data[..n]);
                data = &data[n..];
                if self.header.len() < 9 {
                    break;
                }
                self.channel = u32::from_le_bytes(self.header[..4].try_into()?);
                self.kind = self.header[4];
                self.remaining = u32::from_le_bytes(self.header[5..].try_into()?) as usize;
                if self.kind == 0
                    && self.terms.contains(&self.channel)
                    && (12..=255).contains(&self.remaining)
                {
                    self.small = Some(Vec::new())
                } else {
                    self.raw.extend(&self.header)
                }
                self.header.clear();
                if self.kind == 2 {
                    self.forget(self.channel)
                }
                self.reply = (self.channel == 0 && self.kind == 0 && self.remaining <= 1048576)
                    .then(Vec::new);
                if self.remaining == 0 {
                    continue;
                }
            }
            let n = data.len().min(self.remaining);
            let chunk = &data[..n];
            data = &data[n..];
            self.remaining -= n;
            if let Some(small) = &mut self.small {
                small.extend(chunk);
                if self.remaining == 0 {
                    let frame = self.small.take().unwrap();
                    self.tiny(self.channel, frame)
                }
                continue;
            }
            self.record(chunk)?;
            if let Some(reply) = &mut self.reply {
                reply.extend(chunk);
                if self.remaining == 0 {
                    let value = serde_json::from_slice::<Value>(reply).unwrap_or_default();
                    let r = &value["result"];
                    if let Some(id) = r["channel"]
                        .as_u64()
                        .and_then(|v| u32::try_from(v).ok())
                        .filter(|id| *id != 0)
                    {
                        self.forget(id);
                        if r["terminal"].is_object() && self.terms.len() < 64 {
                            self.terms.insert(id);
                        }
                    }
                    self.reply = None;
                }
            }
        }
        Ok(())
    }
    fn write(&mut self, output: &mut impl Write) -> Result<()> {
        self.flush();
        output.write_all(&self.wire)?;
        output.flush()?;
        self.wire.clear();
        Ok(())
    }
}
pub fn encode(mut input: impl Read, mut output: impl Write, block: usize) -> Result<()> {
    ensure!((1..=MAX).contains(&block), "invalid block size");
    let mut encoder = Encoder {
        local: local(),
        ..Default::default()
    };
    let mut buf = vec![0; block];
    output.write_all(b"RS2Z")?;
    output.flush()?;
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        encoder.encode(&buf[..n])?;
        encoder.write(&mut output)?;
    }
    if let Some(small) = encoder.small.take() {
        encoder.raw.extend(encoder.channel.to_le_bytes());
        encoder.raw.push(encoder.kind);
        encoder
            .raw
            .extend(((small.len() + encoder.remaining) as u32).to_le_bytes());
        encoder.raw.extend(small)
    }
    encoder.raw.extend(&encoder.header);
    encoder.flush();
    encoder.wire.extend([0; 4]);
    encoder.write(&mut output)
}
pub fn run_command(command: &str) -> Result<()> {
    let mut child = Command::new("sh")
        .args(["-c", command])
        .stdout(Stdio::piped())
        .spawn()?;
    let _signals = ForwardSignals::new(&child);
    let result = encode(child.stdout.take().unwrap(), std::io::stdout().lock(), MAX);
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    result?;
    if !status.success() {
        std::process::exit(status.code().unwrap_or(1))
    }
    Ok(())
}
