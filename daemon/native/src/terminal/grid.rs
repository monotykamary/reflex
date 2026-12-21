//! Optimize complete synchronized alternate-buffer redraws only. No primary
//! screen, terminal query, scroll, ambiguous width or mode change is elided.
use super::*;
const ENTER: &str = "\x1b[?1049h";
const EXIT: &str = "\x1b[?1049l";
const BEGIN: &str = "\x1b[?2026h\x1b[m";
const END: &str = "\x1b[m\x1b[?2026l";
gdp_fun! {
 pub fn Redraw {
 inputs { alternate:Bool, bounded:Bool, baseline:Bool, understood:Bool, shorter:Bool }
 returns { replace:bool=alternate && bounded && baseline && understood && shorter }
 law history("never compact the shell"){!alternate => !out.replace}
 law preserve("uncertain redraws are lossless"){(!understood || !baseline || !bounded) => !out.replace}
 law beneficial("patches save bytes"){out.replace => shorter}
 }
}
pub(super) struct Grid {
    dims: (u16, u16),
    parser: Option<vt100::Parser>,
    disabled: bool,
    baseline: bool,
}
impl Grid {
    pub(super) fn new(dims: (u16, u16)) -> Self {
        Self {
            dims,
            parser: None,
            disabled: usize::from(dims.0) * usize::from(dims.1) > 65536,
            baseline: false,
        }
    }
    pub(super) fn compact(&mut self, bytes: Vec<u8>) -> Vec<u8> {
        if self.disabled {
            return bytes;
        }
        let bounded = bytes.len() <= 65536;
        let old = self.baseline;
        let alternate = self.parser.is_some();
        let patch = if bounded {
            std::str::from_utf8(&bytes)
                .ok()
                .and_then(|text| self.update(text))
        } else {
            None
        };
        let decision = Redraw::run(&RedrawInput {
            alternate,
            bounded,
            baseline: old,
            understood: patch.is_some(),
            shorter: patch
                .as_ref()
                .is_some_and(|p| !p.is_empty() && p.len() < bytes.len()),
        });
        if patch.is_none() {
            self.disabled = true;
            self.parser = None
        }
        if decision.replace {
            patch.unwrap()
        } else {
            bytes
        }
    }
    fn update(&mut self, mut text: &str) -> Option<Vec<u8>> {
        static SHELL: LazyLock<regex::Regex> =
            LazyLock::new(|| regex::Regex::new(r"\A(?:[ -~\r\n]|\x1b\[[0-9;]*[mHJK])*\z").unwrap());
        if self.parser.is_none() {
            let (shell, rest) = text.split_once(ENTER).unwrap_or((text, ""));
            if !SHELL.is_match(shell) {
                return None;
            }
            if !text.contains(ENTER) {
                return Some(vec![]);
            }
            self.parser = Some(vt100::Parser::new(self.dims.1, self.dims.0, 0));
            self.parser.as_mut()?.process(ENTER.as_bytes());
            text = rest;
            if text.is_empty() {
                return Some(vec![]);
            }
        }
        if text.contains(EXIT) {
            self.parser = None;
            self.baseline = false;
            return None;
        }
        let mut body = text.strip_prefix(BEGIN)?.strip_suffix(END)?;
        let mut pos = None;
        let mut work = 0usize;
        let mut styled = false;
        // Whitelist absolute cursor moves, ordinary SGR, clear and ASCII.
        // Leave a column free to exclude delayed-wrap behavior.
        while !body.is_empty() {
            if let Some(rest) = body.strip_prefix("\x1b[") {
                let n = rest
                    .bytes()
                    .take_while(|b| b.is_ascii_digit() || *b == b';')
                    .count();
                if n > 32 {
                    return None;
                }
                let arg = &rest[..n];
                match *rest.as_bytes().get(n)? {
                    b'H' => {
                        let (y, x) = arg.split_once(';').unwrap_or((arg, "1"));
                        let coord = |s: &str| {
                            if s.is_empty() {
                                Some(1u16)
                            } else {
                                s.parse::<u16>().ok().map(|n| n.max(1))
                            }
                        };
                        let (y, x) = (coord(y)?, coord(x)?);
                        if y > self.dims.1 || x > self.dims.0 {
                            return None;
                        }
                        pos = Some(x as usize);
                    }
                    b'J' if arg == "2" && !styled => {
                        self.baseline = true;
                        work += usize::from(self.dims.0) * usize::from(self.dims.1);
                    }
                    b'K' if matches!(arg, "" | "0" | "2") && !styled && pos.is_some() => {
                        work += usize::from(self.dims.0)
                    }
                    b'm' => {
                        styled = !matches!(arg, "" | "0");
                        if styled
                            && !arg.split(';').all(|s| {
                                matches!(
                                    s.parse::<u16>(),
                                    Ok(
                                        0
                                        | 1
                                        | 3
                                        | 4
                                        | 7
                                        | 22
                                        | 23
                                        | 24
                                        | 27
                                        | 30..=37
                                        | 39..=47
                                        | 49
                                        | 90..=97
                                        | 100..=107,
                                    )
                                )
                            })
                        {
                            return None;
                        }
                    }
                    _ => return None,
                }
                body = &rest[n + 1..];
            } else {
                let n = body.bytes().take_while(|b| (32..=126).contains(b)).count();
                if n == 0 || pos? + n > usize::from(self.dims.0) {
                    return None;
                }
                pos = Some(pos? + n);
                body = &body[n..];
            }
            if work > 262144 {
                return None;
            }
        }
        pos?;
        let parser = self.parser.as_mut()?;
        let old = parser.screen().clone();
        parser.process(text.as_bytes());
        let mut result = BEGIN.as_bytes().to_vec();
        result.extend(parser.screen().state_diff(&old));
        result.extend(END.as_bytes());
        Some(result)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn laws() {
        let result = gdp_wired::prove_decision(&Redraw::machine(), &Redraw::laws());
        assert!(result.proven && result.checked);
    }
    #[test]
    fn projection_matches_full_and_falls_back() {
        let mut g = Grid::new((80, 24));
        let mut raw = vt100::Parser::new(24, 80, 0);
        let mut client = vt100::Parser::new(24, 80, 0);
        for (i, text) in [
            ENTER.to_owned(),
            format!("{BEGIN}\x1b[2J\x1b[H{}a{END}", "A".repeat(70)),
            format!("{BEGIN}\x1b[2J\x1b[H{}b{END}", "A".repeat(70)),
            format!("{BEGIN}\x1b[6n{END}"),
            EXIT.into(),
            "shell".into(),
        ]
        .into_iter()
        .enumerate()
        {
            let out = g.compact(text.as_bytes().to_vec());
            if i == 2 {
                assert!(out.len() < text.len())
            } else {
                assert_eq!(out, text.as_bytes())
            }
            raw.process(text.as_bytes());
            client.process(&out);
            assert_eq!(
                client.screen().state_formatted(),
                raw.screen().state_formatted()
            );
        }
    }
}
