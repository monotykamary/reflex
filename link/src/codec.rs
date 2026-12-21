//! Independent raw deflate blocks and exact, checksummed byte-span redraws.
use super::*;
use flate2::{write::DeflateEncoder, Compression, Decompress, FlushDecompress, Status};
use std::io::Write;
pub const MAX: usize = 65536;
pub const BASE: u32 = 1 << 30;
pub const DIFF: u32 = 1 << 31;
pub const MASK: u32 = BASE | DIFF;
pub fn put(b: &mut Vec<u8>, mut n: u64) {
    while n >= 128 {
        b.push(n as u8 | 128);
        n >>= 7
    }
    b.push(n as u8)
}
pub fn take<'a>(b: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (a, rest) = b.split_at_checked(n).context("short body")?;
    *b = rest;
    Ok(a)
}
pub fn get(b: &mut &[u8]) -> Result<u64> {
    let mut n = 0;
    for i in (0..64).step_by(7) {
        let byte = take(b, 1)?[0];
        ensure!(i < 63 || byte <= 1, "overflow");
        n |= ((byte & 127) as u64) << i;
        if byte < 128 {
            return Ok(n);
        }
    }
    bail!("invalid varint")
}
pub fn zip(b: &[u8]) -> Result<Vec<u8>> {
    let mut e = DeflateEncoder::new(Vec::new(), Compression::fast());
    e.write_all(b)?;
    Ok(e.finish()?)
}
pub fn unzip(b: &[u8], limit: usize) -> Result<Vec<u8>> {
    let mut d = Decompress::new(false);
    let mut out = vec![0; limit + 1];
    let status = d.decompress(b, &mut out, FlushDecompress::Finish)?;
    ensure!(
        status == Status::StreamEnd
            && d.total_in() == b.len() as u64
            && d.total_out() <= limit as u64,
        "bad deflate"
    );
    out.truncate(d.total_out() as usize);
    Ok(out)
}
pub fn redraw(prev: &[u8], data: &[u8]) -> Option<Vec<u8>> {
    if prev.is_empty() || data.len() > MAX {
        return None;
    }
    let mut out = crc32fast::hash(data).to_le_bytes().to_vec();
    let prefix = prev.iter().zip(data).take_while(|(a, b)| a == b).count();
    let suffix = prev[prefix..]
        .iter()
        .rev()
        .zip(data[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    put(&mut out, suffix as u64);
    let end = data.len() - suffix;
    let mut i = 0;
    while i < end {
        let start = i;
        while i < end && prev.get(i) == Some(&data[i]) {
            i += 1
        }
        put(&mut out, (i - start) as u64);
        let start = i;
        while i < end && (i + 8 > end.min(prev.len()) || prev[i..i + 8] != data[i..i + 8]) {
            i += 1
        }
        put(&mut out, (i - start) as u64);
        out.extend(&data[start..i]);
        if out.len() >= data.len() {
            return None;
        }
    }
    Some(out)
}
pub fn restore(prev: &[u8], mut b: &[u8], n: usize) -> Result<Vec<u8>> {
    ensure!(!prev.is_empty() && n <= MAX, "invalid redraw");
    let crc = take(&mut b, 4)?;
    let suffix = usize::try_from(get(&mut b)?)?;
    ensure!(suffix <= n.min(prev.len()), "invalid suffix");
    let end = n - suffix;
    let mut out = Vec::with_capacity(n);
    while out.len() < end {
        let run = usize::try_from(get(&mut b)?)?;
        ensure!(run <= end - out.len(), "bad run");
        if run > 0 {
            out.extend(prev.get(out.len()..out.len() + run).context("short base")?)
        }
        let lit = usize::try_from(get(&mut b)?)?;
        ensure!(lit <= end - out.len() && run + lit > 0, "bad literal");
        out.extend(take(&mut b, lit)?)
    }
    out.extend(&prev[prev.len() - suffix..]);
    ensure!(
        b.is_empty() && crc32fast::hash(&out).to_le_bytes() == crc,
        "redraw mismatch"
    );
    Ok(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn patch_and_compression() {
        let b = b"abcdefghijklmnopqrstuvwxabcdefghijklmnopqrstuvwx";
        for i in 0..b.len() {
            let mut a = b.to_vec();
            a[i] = b'!';
            let p = redraw(b, &a).unwrap();
            assert_eq!(restore(b, &p, b.len()).unwrap(), a);
            for j in 0..p.len() {
                assert!(restore(b, &p[..j], b.len()).is_err())
            }
            let mut z = zip(&a).unwrap();
            assert_eq!(unzip(&z, b.len()).unwrap(), a);
            assert!(unzip(&z[..z.len() - 1], b.len()).is_err());
            z.push(0);
            assert!(unzip(&z, b.len()).is_err())
        }
    }
}
