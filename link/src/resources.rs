//! Only complete graphics payloads are interned. Placement, escape
//! sequences and terminators remain literal.
use super::{
    codec::{get, put, take},
    *,
};
use std::{collections::VecDeque, sync::LazyLock};
pub const SEED: u32 = 1 << 29;
pub const REF: u32 = 1 << 28;
pub const RESET: u32 = 1 << 27;
pub const FLAGS: u32 = SEED | REF | RESET;
const LIMIT: usize = 256 * 1024;
fn spans(b: &[u8]) -> Vec<(usize, usize)> {
    static IMAGE: LazyLock<regex::bytes::Regex> = LazyLock::new(|| {
        regex::bytes::Regex::new(
 r##"(?-u)\x1b(?:_G((?:[a-zA-Z0-9]+=[a-zA-Z0-9_.+-]+(?:,[a-zA-Z0-9]+=[a-zA-Z0-9_.+-]+)*)?);([a-zA-Z0-9+/=]+)\x1b\\|P[0-9;]*q([?-~0-9!"#$;\r\n-]+)\x1b\\|\]1337;(?:File=[ -9;-~]*:|FilePart=)([a-zA-Z0-9+/=]+)(?:\x07|\x1b\\))"##).unwrap()
    });
    if !b.contains(&27) {
        return vec![];
    }
    IMAGE
        .captures_iter(b)
        .filter_map(|c| {
            if let Some(args) = c.get(1) {
                for pair in args.as_bytes().split(|&x| x == b',') {
                    if (pair.starts_with(b"t=") && pair != b"t=d")
                        || (pair.starts_with(b"a=") && !matches!(pair, b"a=t" | b"a=T" | b"a=f"))
                    {
                        return None;
                    }
                }
            }
            let m = (2..=4).find_map(|i| c.get(i))?;
            (64..=LIMIT)
                .contains(&m.len())
                .then_some((m.start(), m.end()))
        })
        .collect()
}
#[derive(Default, Clone)]
pub struct Slot {
    ch: u32,
    next: u64,
    size: usize,
    entries: VecDeque<(u64, Bytes)>,
}
impl Slot {
    pub fn drop_channel(&mut self, ch: u32) {
        if self.ch == ch {
            *self = Self::default()
        }
    }
    fn touch(&mut self, i: usize) -> u64 {
        let entry = self.entries.remove(i).unwrap();
        let id = entry.0;
        self.entries.push_back(entry);
        id
    }
    fn store(&mut self, data: &[u8]) {
        while self.size + data.len() > LIMIT || self.entries.len() >= 64 {
            self.size -= self.entries.pop_front().unwrap().1.len()
        }
        self.size += data.len();
        self.next += 1;
        self.entries
            .push_back((self.next, Bytes::copy_from_slice(data)))
    }
    pub fn encode(&mut self, ch: u32, b: &[u8]) -> (u32, Option<Vec<u8>>) {
        if !(256..=1 << 20).contains(&b.len()) {
            return (0, None);
        }
        let spans = spans(b);
        if spans.is_empty() {
            return (0, None);
        }
        let reset = if self.ch == ch {
            0
        } else {
            *self = Self {
                ch,
                ..Default::default()
            };
            RESET
        };
        let mut out = vec![1];
        out.extend(crc32fast::hash(b).to_le_bytes());
        let mut pos = 0;
        let mut hit = false;
        for (a, z) in spans {
            if pos < a {
                put(&mut out, ((a - pos) as u64) << 2);
                out.extend(&b[pos..a])
            }
            let chunk = &b[a..z];
            if let Some(i) = self.entries.iter().position(|(_, d)| d.as_ref() == chunk) {
                put(&mut out, self.touch(i) << 2 | 1);
                hit = true
            } else {
                self.store(chunk);
                put(&mut out, (chunk.len() as u64) << 2 | 2);
                out.extend(chunk)
            }
            pos = z;
        }
        if pos < b.len() {
            put(&mut out, ((b.len() - pos) as u64) << 2);
            out.extend(&b[pos..])
        }
        if hit && out.len() < b.len() {
            (REF | reset, Some(out))
        } else {
            (SEED | reset, None)
        }
    }
    pub fn decode(&mut self, ch: u32, flags: u32, mut b: &[u8], n: usize) -> Result<Vec<u8>> {
        let mut next = if flags & RESET != 0 {
            Self {
                ch,
                ..Default::default()
            }
        } else {
            self.clone()
        };
        ensure!(ch == next.ch, "wrong cache owner");
        if flags & REF == 0 {
            ensure!(next.encode(ch, b).0 != 0, "invalid seed");
            *self = next;
            return Ok(b.to_vec());
        }
        ensure!(b.len() < n && take(&mut b, 1)? == [1], "invalid reference");
        let crc = take(&mut b, 4)?;
        let mut out = Vec::with_capacity(n);
        let mut hit = false;
        while !b.is_empty() {
            let val = get(&mut b)?;
            let id = val >> 2;
            ensure!(id > 0, "empty op");
            match val & 3 {
                1 => {
                    let idx = next
                        .entries
                        .iter()
                        .position(|e| e.0 == id)
                        .context("unknown resource")?;
                    let data = &next.entries[idx].1;
                    ensure!(data.len() <= n - out.len(), "oversize ref");
                    out.extend(data);
                    next.touch(idx);
                    hit = true
                }
                op @ (0 | 2) => {
                    let len = usize::try_from(id)?;
                    ensure!(len <= n - out.len(), "oversize literal");
                    let data = take(&mut b, len)?;
                    if op == 2 {
                        ensure!((64..=LIMIT).contains(&len), "bad resource size");
                        next.store(data)
                    }
                    out.extend(data)
                }
                _ => bail!("bad graphics op"),
            }
        }
        ensure!(
            hit && out.len() == n && crc32fast::hash(&out).to_le_bytes() == crc,
            "invalid graphics record"
        );
        *self = next;
        Ok(out)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn graphics() {
        let (mut a, mut b) = (Slot::default(), Slot::default());
        for head in [
            "\x1b_Ga=T,t=d;",
            "\x1bP0;q",
            "\x1b]1337;File=test:",
            "\x1b]1337;FilePart=",
        ] {
            let body = format!("{}{}\x1b\\", head, "A".repeat(500));
            for _ in 0..3 {
                let (f, data) = a.encode(1, body.as_bytes());
                assert_ne!(f, 0);
                assert_eq!(
                    b.decode(1, f, data.as_deref().unwrap_or(body.as_bytes()), body.len())
                        .unwrap(),
                    body.as_bytes()
                )
            }
        }
    }
}
