use crate::codec::MAX;
use anyhow::{ensure, Context, Result};
use flate2::{Decompress, FlushDecompress, Status};
use std::{
    collections::HashMap,
    io::{Read, Write},
};
fn bytes<const N: usize>(input: &mut impl Read) -> Result<[u8; N]> {
    let mut buf = [0; N];
    input.read_exact(&mut buf)?;
    Ok(buf)
}
fn inflate(data: &[u8], base: &[u8]) -> Result<Vec<u8>> {
    if data.first() == Some(&b'D') {
        ensure!(
            (9..=25).contains(&data.len()) && !base.is_empty(),
            "invalid repaint"
        );
        let a = u16::from_be_bytes(data[1..3].try_into()?) as usize;
        let b = u16::from_be_bytes(data[3..5].try_into()?) as usize;
        ensure!(a + b <= base.len(), "invalid repaint range");
        let out = [&base[..a], &data[9..], &base[base.len() - b..]].concat();
        ensure!(
            adler2::adler32_slice(&out) == u32::from_be_bytes(data[5..9].try_into()?),
            "invalid repaint base"
        );
        return Ok(out);
    }
    let mut codec = Decompress::new(true);
    let mut out = vec![0; MAX + 1];
    let status = match codec.decompress(data, &mut out, FlushDecompress::Finish) {
        Err(e) if e.needs_dictionary().is_some() && !base.is_empty() => {
            codec.set_dictionary(base)?;
            codec.decompress(
                &data[codec.total_in() as usize..],
                &mut out,
                FlushDecompress::Finish,
            )?
        }
        other => other?,
    };
    ensure!(
        status == Status::StreamEnd
            && codec.total_in() == data.len() as u64
            && codec.total_out() <= MAX as u64,
        "invalid compressed record"
    );
    out.truncate(codec.total_out() as usize);
    Ok(out)
}
pub fn decode(mut input: impl Read, mut output: impl Write) -> Result<()> {
    let mut history = HashMap::<u32, Vec<u8>>::new();
    let mut slots = HashMap::<u8, (u32, Vec<u8>)>::new();
    loop {
        let [tag] = bytes(&mut input)?;
        if (0x20..0x80).contains(&tag) {
            let slot = tag & 31;
            let (id, payload) = if tag < 0x40 {
                let id = u32::from_be_bytes(bytes(&mut input)?);
                let [size] = bytes(&mut input)?;
                let mut data = vec![0; size as usize];
                input.read_exact(&mut data)?;
                (id, data)
            } else {
                let index = if tag < 0x60 {
                    slot
                } else {
                    bytes::<1>(&mut input)?[0]
                };
                let (id, prev) = slots.get(&index).context("missing tiny frame")?;
                if tag < 0x60 {
                    (*id, prev.clone())
                } else {
                    let [a, b, n] = bytes(&mut input)?.map(usize::from);
                    ensure!(a + b <= prev.len() && n <= 16, "invalid tiny edit");
                    let mut data = prev[..a].to_vec();
                    data.resize(a + n, 0);
                    input.read_exact(&mut data[a..])?;
                    data.extend(&prev[prev.len() - b..]);
                    (*id, data)
                }
            };
            ensure!(
                id != 0 && (12..=255).contains(&payload.len()),
                "invalid tiny frame"
            );
            output.write_all(&id.to_le_bytes())?;
            output.write_all(&[0])?;
            output.write_all(&(payload.len() as u32).to_le_bytes())?;
            output.write_all(&payload)?;
            slots.insert(slot, (id, payload));
        } else {
            let [a, b, c] = bytes(&mut input)?;
            let word = u32::from_be_bytes([tag, a, b, c]);
            if word == 0 {
                return Ok(());
            }
            let n = (word & 0x7fffffff) as usize;
            ensure!((1..=MAX).contains(&n), "invalid record length");
            let mut data = vec![0; n];
            input.read_exact(&mut data)?;
            if word >> 31 != 0 {
                ensure!(n >= 4, "short compressed record");
                let id = u32::from_be_bytes(data[..4].try_into()?);
                ensure!(id != 0, "invalid channel");
                if n == 4 {
                    history.remove(&id);
                    slots.retain(|_, x| x.0 != id);
                    continue;
                }
                ensure!(
                    history.len() < 64 || history.contains_key(&id),
                    "too many dictionaries"
                );
                data = inflate(
                    &data[4..],
                    history.get(&id).map(Vec::as_slice).unwrap_or_default(),
                )?;
                history.insert(id, data[data.len().saturating_sub(32768)..].to_vec());
            }
            output.write_all(&data)?;
        }
        output.flush()?;
    }
}
