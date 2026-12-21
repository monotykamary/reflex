//! Bounded microphone playout at the final proxy, one 20 ms mono packet per tick.
use super::*;
use axum::body::Bytes;
use std::{collections::VecDeque, time::Instant};
#[derive(Default)]
pub(super) struct Mic {
    queue: VecDeque<Bytes>,
    running: bool,
    misses: u8,
    stable: u16,
    target: usize,
    tail: i16,
    underruns: u64,
    trimmed: u64,
    dropped: u64,
    concealed: u64,
    jitter: f64,
    arrival: Option<Instant>,
    silent: bool,
    last_opus: bool,
    decoder: Decoder,
}
impl Mic {
    pub(super) fn push(&mut self, b: Bytes) {
        if !matches!(
            (b.first(), b.len()),
            (Some(0x12), 2..=1276) | (Some(0x13), 1921)
        ) {
            self.dropped += 1;
            return;
        }
        let now = Instant::now();
        if let Some(last) = self.arrival {
            let deviation = (now.duration_since(last).as_secs_f64() * 1000. - 20.)
                .abs()
                .min(200.);
            self.jitter += (deviation - self.jitter) / 16.
        }
        self.arrival = Some(now);
        self.target = self.target.max(if self.jitter > 12. { 5 } else { 3 });
        if self.queue.len() == 8 {
            self.queue.pop_front();
            self.dropped += 1
        }
        self.queue.push_back(b);
        self.running |= self.queue.len() >= self.target;
    }
    pub(super) fn stats(&self) -> Value {
        json!({"underruns":self.underruns,"dropped":self.dropped,"trimmedSilence":self.trimmed,"concealed":self.concealed,"jitterMs":self.jitter,"targetMs":self.target.max(3)*20,"bufferedMs":self.queue.len()*20,"opusPLC":self.decoder.enabled()})
    }
    pub(super) fn tick(&mut self) -> Option<Bytes> {
        if !self.running {
            return None;
        }
        if self.queue.is_empty() {
            self.misses += 1;
            if self.misses == 1 {
                self.underruns += 1;
                self.target = (self.target + 1).min(6);
                self.stable = 0
            }
            if self.misses > 2 {
                self.running = false;
                self.misses = 0;
                self.tail = 0;
                return None;
            }
            if self.last_opus {
                if let Some(p) = self.decoder.decode(None) {
                    self.concealed += 1;
                    return Some(p);
                }
            }
            let mut silence = vec![0u8; 1921];
            silence[0] = 0x13;
            for (i, v) in silence[1..481].chunks_exact_mut(2).enumerate() {
                v.copy_from_slice(
                    &((self.tail as i32 * (240 - i as i32) / 240) as i16).to_le_bytes(),
                )
            }
            self.tail = 0;
            self.silent = false;
            return Some(silence.into());
        }
        self.misses = 0;
        self.stable += 1;
        if self.stable >= 500 {
            self.stable = 0;
            if self.jitter < 5. {
                self.target = self.target.saturating_sub(1).max(3)
            }
        }
        loop {
            let mut b = self.queue.pop_front()?;
            self.last_opus = b[0] == 0x12;
            if self.last_opus {
                if !self.decoder.enabled() {
                    self.silent = false;
                    return Some(b);
                }
                b = self.decoder.decode(Some(&b[1..])).unwrap_or_else(|| {
                    self.dropped += 1;
                    let mut p = vec![0; 1921];
                    p[0] = 0x13;
                    p.into()
                })
            }
            let silent = b[1..].iter().all(|&c| c == 0);
            if self.silent && silent && self.queue.len() >= self.target {
                self.trimmed += 1;
                continue;
            }
            self.tail = i16::from_le_bytes([b[1919], b[1920]]);
            self.silent = silent;
            return Some(b);
        }
    }
}

type Decode = unsafe extern "C" fn(*mut libc::c_void, *const u8, i32, *mut i16, i32, i32) -> i32;
struct Opus {
    size: usize,
    init: unsafe extern "C" fn(*mut libc::c_void, i32, i32) -> i32,
    decode: Decode,
}
static OPUS: LazyLock<Option<Opus>> = LazyLock::new(|| {
    for path in [
        "/opt/homebrew/lib/libopus.0.dylib",
        "/usr/local/lib/libopus.0.dylib",
        "/usr/lib/x86_64-linux-gnu/libopus.so.0",
        "/usr/lib/aarch64-linux-gnu/libopus.so.0",
        "/usr/lib64/libopus.so.0",
        "/usr/lib/libopus.so.0",
    ] {
        let path = std::ffi::CString::new(path).ok()?;
        // SAFETY: use only the stable mono decoder C ABI, check every symbol and
        // retain the loaded library for the lifetime of these function pointers.
        unsafe {
            let h = libc::dlopen(path.as_ptr(), libc::RTLD_LOCAL | libc::RTLD_NOW);
            if h.is_null() {
                continue;
            }
            let size = libc::dlsym(h, c"opus_decoder_get_size".as_ptr());
            let init = libc::dlsym(h, c"opus_decoder_init".as_ptr());
            let decode = libc::dlsym(h, c"opus_decode".as_ptr());
            if size.is_null() || init.is_null() || decode.is_null() {
                libc::dlclose(h);
                continue;
            }
            let get_size: unsafe extern "C" fn(i32) -> i32 = std::mem::transmute(size);
            let bytes = get_size(1);
            if !(1..=1024 * 1024).contains(&bytes) {
                libc::dlclose(h);
                continue;
            }
            return Some(Opus {
                size: bytes as usize,
                init: std::mem::transmute(init),
                decode: std::mem::transmute(decode),
            });
        }
    }
    None
});
struct Decoder {
    state: Vec<u128>,
    prediction: Option<Vec<u128>>,
}
impl Default for Decoder {
    fn default() -> Self {
        let mut state = vec![];
        if let Some(api) = &*OPUS {
            state.resize(api.size.div_ceil(16), 0u128);
            // SAFETY: aligned allocation spans at least opus_decoder_get_size(1) bytes.
            if unsafe { (api.init)(state.as_mut_ptr().cast(), 48000, 1) } != 0 {
                state.clear()
            }
        }
        Self {
            state,
            prediction: None,
        }
    }
}
impl Decoder {
    fn enabled(&self) -> bool {
        !self.state.is_empty()
    }
    fn decode(&mut self, packet: Option<&[u8]>) -> Option<Bytes> {
        if !self.enabled() {
            return None;
        }
        let api = OPUS.as_ref()?;
        // Predict on a copy. Delayed WebSocket packets still arrive in order.
        let state = if packet.is_some() {
            self.prediction = None;
            &mut self.state
        } else {
            self.prediction.get_or_insert_with(|| self.state.clone())
        };
        let (data, len) = packet.map_or((std::ptr::null(), 0), |p| (p.as_ptr(), p.len() as i32));
        let mut samples = [0i16; 960];
        // SAFETY: initialized mono state, bounded packet and exact output length.
        if unsafe {
            (api.decode)(
                state.as_mut_ptr().cast(),
                data,
                len,
                samples.as_mut_ptr(),
                960,
                0,
            )
        } != 960
        {
            return None;
        }
        let mut frame = Vec::with_capacity(1921);
        frame.push(0x13);
        for s in samples {
            frame.extend(s.to_le_bytes())
        }
        Some(frame.into())
    }
}
#[test]
fn playout() {
    let mut m = Mic::default();
    let mut pcm = vec![0; 1921];
    pcm[0] = 0x13;
    for _ in 0..2 {
        m.push(pcm.clone().into());
        assert!(m.tick().is_none())
    }
    for _ in 0..8 {
        m.push(pcm.clone().into())
    }
    assert_eq!(m.queue.len(), 8);
    assert_eq!(m.dropped, 2);
    assert_eq!(m.tick().unwrap().len(), 1921);
    assert!(m.tick().is_some());
    assert!(m.trimmed > 0);
}
