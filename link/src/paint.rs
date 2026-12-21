//! Supersedable states are cumulative from a reliable checkpoint. Raw
//! controls, uncertain geometry and interactions always take the ordered path.
use super::{codec::*, *};
use gdp_wired_macros::gdp_fun;
use regex::Regex;
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    sync::LazyLock,
};
pub const LIMIT: usize = 1000;
const START: &str = "\x1b[?2026h\x1b[m";
const END: &str = "\x1b[m\x1b[?2026l";
static CUP: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\x1b\[([1-9][0-9]{0,3});([1-9][0-9]{0,3})H").unwrap());

gdp_fun! {
 pub fn Replace {
 inputs { alternate:Bool, bound:Bool, absolute:Bool, interactive:Bool, budget:Bool }
 returns { datagram:bool = alternate && bound && absolute && !interactive && budget }
 law generation("Only a live checkpoint may be replaced"){out.datagram => (bound && alternate)}
 law ordered("An input or control fence cannot be bypassed"){(interactive || !absolute) => !out.datagram}
 law bounded("Outstanding byte credit is bounded"){out.datagram => budget}
 }
}
#[derive(Debug, Clone, PartialEq)]
pub struct Packet {
    pub epoch: u64,
    pub id: u64,
    pub ch: u32,
    pub n: usize,
    pub mode: u8,
    pub data: Vec<u8>,
}
impl Packet {
    pub fn repair(&self) -> Vec<u8> {
        let mut v = self.epoch.to_le_bytes().to_vec();
        v.extend(self.id.to_le_bytes());
        v.extend(self.ch.to_le_bytes());
        v.extend((self.n as u32).to_le_bytes());
        v.push(self.mode);
        v.extend(&self.data);
        v
    }
    pub fn parse(mut b: &[u8]) -> Result<Self> {
        ensure!((26..=LIMIT).contains(&b.len()), "invalid repair");
        let epoch = u64::from_le_bytes(take(&mut b, 8)?.try_into()?);
        let id = u64::from_le_bytes(take(&mut b, 8)?.try_into()?);
        let ch = u32::from_le_bytes(take(&mut b, 4)?.try_into()?);
        let n = u32::from_le_bytes(take(&mut b, 4)?.try_into()?) as usize;
        let mode = take(&mut b, 1)?[0];
        Self {
            epoch,
            id,
            ch,
            n,
            mode,
            data: b.to_vec(),
        }
        .validate()
    }
    fn validate(self) -> Result<Self> {
        ensure!(
            self.epoch != 0
                && self.ch != 0
                && self.id != 0
                && self.n > 0
                && self.n <= MAX
                && self.data.len() + 25 <= LIMIT
                && ((self.mode == 0 && self.data.len() >= 5)
                    || (self.mode == 1 && self.data.len() == self.n)),
            "invalid paint state"
        );
        Ok(self)
    }
    pub fn pack(&self, compact: bool) -> Result<Vec<u8>> {
        let mut v = vec![];
        for n in [self.epoch, self.id, self.ch as u64] {
            put(&mut v, n)
        }
        let pos = v.len();
        v.push(self.mode);
        if self.mode == 0 {
            put(&mut v, self.n as u64);
            v.extend(&self.data)
        } else {
            let body = std::str::from_utf8(&self.data)?
                .strip_prefix(START)
                .and_then(|s| s.strip_suffix(END))
                .context("missing envelope")?;
            let pair = CUP.captures(body).and_then(|a| {
                let rest = &body[a[0].len()..];
                let last = rest.rfind('\x1b')?;
                let b = CUP.captures(&rest[last..])?;
                (last + b[0].len() == rest.len()).then_some((a, b, &rest[..last]))
            });
            if let Some((a, b, mid)) = pair {
                v[pos] = 2;
                for s in [&a[1], &a[2], &b[1], &b[2]] {
                    put(&mut v, s.parse()?)
                }
                v.extend(mid.as_bytes())
            } else {
                v.extend(body.as_bytes())
            }
        }
        if compact && v.len() >= 128 {
            let z = zip(&v[pos + 1..])?;
            if z.len() + 16 < v.len() - pos - 1 {
                v[pos] |= 128;
                v.truncate(pos + 1);
                v.extend(z)
            }
        }
        Ok(v)
    }
    pub fn unpack(mut b: &[u8], compact: bool) -> Result<Self> {
        let size = b.len();
        ensure!(size <= LIMIT, "oversized packet");
        let epoch = get(&mut b)?;
        let id = get(&mut b)?;
        let ch = u32::try_from(get(&mut b)?)?;
        let mut mode = take(&mut b, 1)?[0];
        let decoded;
        let mut b = b;
        if mode >= 128 {
            ensure!(compact, "unsupported compression");
            mode &= 127;
            decoded = unzip(b, LIMIT - (size - b.len()))?;
            ensure!(!decoded.is_empty(), "empty paint");
            b = &decoded
        }
        let (n, data) = match mode {
            0 => (usize::try_from(get(&mut b)?)?, b.to_vec()),
            1 | 2 => {
                let mut data = START.as_bytes().to_vec();
                if mode == 2 {
                    let mut c = [0; 4];
                    for v in &mut c {
                        *v = get(&mut b)?;
                        ensure!((1..=9999).contains(v), "invalid cursor")
                    }
                    data.extend(format!("\x1b[{};{}H", c[0], c[1]).as_bytes());
                    data.extend(b);
                    data.extend(format!("\x1b[{};{}H", c[2], c[3]).as_bytes());
                } else {
                    data.extend(b)
                }
                mode = 1;
                data.extend(END.as_bytes());
                (data.len(), data)
            }
            _ => bail!("invalid mode"),
        };
        Self {
            epoch,
            id,
            ch,
            n,
            mode,
            data,
        }
        .validate()
    }
}

#[derive(Default)]
pub struct Anchor {
    pub epoch: u64,
    pub ch: u32,
    pub base: Vec<u8>,
    pub count: usize,
}
// vt100 intentionally does not model image placement or OSC 8 metadata.
// Track their lifetimes separately, even if a control is split across hc
// frames. Never retain an image, URL or other unbounded string here.
#[derive(Default, Clone, Copy, PartialEq)]
enum Control {
    #[default]
    Ground,
    Escape,
    Csi,
    Osc,
    Apc,
    Dcs,
    Other,
}
#[derive(Default)]
struct Effects {
    control: Control,
    prefix: Vec<u8>,
    escaped: bool,
    alternate: bool,
    link_open: bool,
    graphics: bool,
    links: bool,
}
impl Effects {
    fn finish(&mut self) {
        match self.control {
            Control::Osc if self.prefix.starts_with(b"8;") => {
                self.link_open = self.prefix != b"8;;";
                self.links = true;
            }
            Control::Osc if self.prefix.starts_with(b"1337;") => self.graphics = true,
            Control::Apc if self.prefix.starts_with(b"G") => self.graphics = true,
            // An unknown DCS can also affect the cursor or place graphics.
            Control::Dcs => self.graphics = true,
            _ => {}
        }
        self.control = Control::Ground;
        self.escaped = false;
    }

    // Return true for an ordered fence, including the frame that restores
    // known geometry. Recovery must not itself be an unreliable update.
    fn observe(&mut self, b: &[u8]) -> bool {
        use Control::*;
        let mut fence = self.graphics || self.link_open || self.control != Ground;
        for &byte in b {
            if matches!(byte, 0x18 | 0x1a) {
                self.control = Ground;
                self.escaped = false;
                continue;
            }
            match self.control {
                Ground => {
                    if byte == 27 {
                        self.control = Escape
                    }
                }
                Escape => {
                    self.prefix.clear();
                    self.control = match byte {
                        b'[' => Csi,
                        b']' => Osc,
                        b'_' => Apc,
                        b'P' => Dcs,
                        b'^' | b'X' => Other,
                        27 => Escape,
                        b'c' => {
                            *self = Self::default();
                            fence = true;
                            Ground
                        }
                        _ => Ground,
                    };
                }
                Csi => {
                    if (0x40..=0x7e).contains(&byte) {
                        // A full display erase, unlike an erase-to-end or
                        // cursor move, removes the previous visible placements.
                        let switching = self.prefix == b"?1049" && matches!(byte, b'h' | b'l');
                        let fresh = switching && byte == b'h' && !self.alternate;
                        if switching {
                            self.alternate = byte == b'h'
                        }
                        if (fresh || byte == b'J' && self.prefix == b"2" && self.alternate)
                            && !self.link_open
                        {
                            fence |= self.links || self.graphics;
                            self.graphics = false;
                            self.links = false;
                        }
                        self.control = Ground;
                    } else if byte == 27 {
                        self.control = Escape
                    } else if self.prefix.len() < 8 {
                        self.prefix.push(byte)
                    }
                }
                _ => {
                    if self.escaped && byte == b'\\' || self.control == Osc && byte == 7 {
                        fence |= self.control != Osc
                            || self.prefix.starts_with(b"8;")
                            || self.prefix.starts_with(b"1337;");
                        self.finish()
                    } else {
                        if self.escaped && self.prefix.len() < 8 {
                            self.prefix.push(27)
                        }
                        self.escaped = byte == 27;
                        if !self.escaped && self.prefix.len() < 8 {
                            self.prefix.push(byte)
                        }
                    }
                }
            }
        }
        fence || self.control != Ground || self.link_open || self.graphics
    }
}

pub struct View {
    rows: u16,
    cols: u16,
    name: String,
    address: String,
    term: vt100::Parser,
    effects: Effects,
    // Blank at the last ordered hyperlink boundary. A first overwrite
    // removes a link even if the text and rendition are identical.
    unlinked: Option<vt100::Parser>,
    blocked: bool,
    valid: bool,
    interactive: Instant,
    charges: VecDeque<(u64, usize, usize, Instant)>,
    pace: (u64, Instant),
    dirty: BTreeSet<(u16, u16)>,
    settings: Vec<(String, String)>,
    pub ack: u64,
}
#[derive(Default)]
pub struct Inlet {
    pending: HashMap<String, Value>,
    events: HashMap<u32, String>,
    pub views: HashMap<u32, View>,
}
fn dimension(v: &Value, key: &str) -> u16 {
    v[key].as_u64().and_then(|n| n.try_into().ok()).unwrap_or(0)
}
fn string(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_owned()
}
impl Inlet {
    pub fn input(&mut self, ch: u32, kind: u8, b: &[u8]) {
        if ch == 0 && kind == 0 && b.len() <= 65536 {
            if let Ok(req) = serde_json::from_slice::<Value>(b) {
                let id = req["id"].to_string();
                self.pending.remove(&id);
                if self.pending.len() < 64
                    && !req["id"].is_null()
                    && matches!(
                        req["method"].as_str(),
                        Some("terminal.attach" | "events.subscribe")
                    )
                {
                    self.pending.insert(id, req);
                }
            }
        } else if kind == 2 {
            self.close(ch)
        } else if let Some(v) = self.views.get_mut(&ch) {
            match kind {
                0 | 4 => v.interactive = Instant::now() + Duration::from_millis(300),
                3 | 5 => v.blocked = true,
                _ => (),
            }
        }
    }
    pub fn close(&mut self, ch: u32) {
        self.views.remove(&ch);
        self.events.remove(&ch);
    }
    pub fn bind(&mut self, ch: u32, r: &Value) {
        self.close(ch);
        let req = self
            .pending
            .remove(&r["id"].to_string())
            .unwrap_or_default();
        if ch == 0 {
            return;
        }
        let p = &req["params"];
        let t = &r["result"]["terminal"];
        let name = string(p, "terminal");
        if req["method"] == "events.subscribe" && self.events.len() < 64 {
            self.events.insert(ch, name);
            return;
        }
        let address = string(t, "address");
        let (cols, rows) = (dimension(p, "cols"), dimension(p, "rows"));
        if req["method"] == "terminal.attach"
            && t.is_object()
            && p["observe"] != true
            && self.views.len() < 64
            && cols > 0
            && rows > 0
            && cols <= 1000
            && rows <= 1000
            && cols as usize * rows as usize <= 65536
        {
            self.views.insert(
                ch,
                View {
                    cols,
                    rows,
                    name,
                    address: address.clone(),
                    term: vt100::Parser::new(rows, cols, 0),
                    effects: Effects::default(),
                    unlinked: None,
                    blocked: false,
                    valid: false,
                    interactive: Instant::now(),
                    charges: VecDeque::new(),
                    pace: (0, Instant::now()),
                    dirty: BTreeSet::new(),
                    settings: Vec::new(),
                    ack: 0,
                },
            );
        }
        if !address.is_empty() && dimension(t, "cols") > 0 && dimension(t, "rows") > 0 {
            self.size(&address, t)
        }
    }
    fn size(&mut self, name: &str, v: &Value) {
        for view in self.views.values_mut() {
            if (name.is_empty() || name == view.name || name == view.address)
                && (view.cols != dimension(v, "cols") || view.rows != dimension(v, "rows"))
            {
                view.blocked = true
            }
        }
    }
    pub fn facts(&mut self, ch: u32, b: &[u8]) {
        let Some(name) = self.events.get(&ch).cloned() else {
            return;
        };
        if b.len() > 65536 || !b.ends_with(b"\n") {
            return self.size(&name, &Value::Null);
        }
        for line in b.split(|&c| c == 10).filter(|s| !s.is_empty()) {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                return self.size(&name, &Value::Null);
            };
            if v["params"]["type"] == "size" {
                self.size(&name, &v["params"]["data"])
            }
        }
    }
}

fn drawing(b: &[u8]) -> Option<&str> {
    let s = std::str::from_utf8(b).ok()?;
    let s = match s.strip_prefix("\x1b[?2026h") {
        Some(inner) => inner.strip_suffix("\x1b[?2026l")?,
        None => s,
    };
    let s = s
        .strip_prefix("\x1b[m")
        .or_else(|| s.strip_prefix("\x1b[0m"))
        .unwrap_or(s);
    let s = s
        .strip_suffix("\x1b[m")
        .or_else(|| s.strip_suffix("\x1b[0m"))
        .unwrap_or(s);
    static DRAW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:\x1b\[[0-9;]{0,48}[HfJKXm]|[^\x00-\x1f\x7f-\x9f])+$").unwrap()
    });
    if !DRAW.is_match(s) {
        return None;
    }
    let after = s.strip_prefix("\x1b[2J").unwrap_or(s);
    if !CUP.is_match(after) && !after.starts_with("\x1b[H") {
        return None;
    }
    for control in s.split("\x1b[").skip(1) {
        let Some((params, _)) = control.split_once('m') else {
            continue;
        };
        if params.bytes().all(|x| x == b';' || x.is_ascii_digit()) && !params.is_empty() {
            let mut parts = params.split(';').map(str::parse::<u8>);
            while let Some(p) = parts.next() {
                match p.ok()? {
                    0..=4 | 7 | 22..=24 | 27 | 30..=37 | 39..=47 | 49 | 90..=97 | 100..=107 => (),
                    38 | 48 => {
                        let count = match parts.next()?.ok()? {
                            2 => 3,
                            5 => 1,
                            _ => return None,
                        };
                        for _ in 0..count {
                            parts.next()?.ok()?;
                        }
                    }
                    _ => return None,
                }
            }
        }
    }
    Some(s)
}
fn plain(t: &vt100::Screen) -> bool {
    t.fgcolor() == vt100::Color::Default
        && t.bgcolor() == vt100::Color::Default
        && !t.bold()
        && !t.dim()
        && !t.italic()
        && !t.underline()
        && !t.inverse()
}
// Assignment order is meaningful for mutually exclusive mouse modes.
// Queries, relative changes and unrecognized OSCs stay on the ordered stream.
fn classify(b: &[u8], settings: &mut Vec<(String, String)>) -> Option<bool> {
    static ASSIGN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
 r"\x1b(?:\[\?(1|25|66|1000|1002|1003|1006|2004)([hl])|\](4;([0-9]{1,3})|10|11|12);(?:#[0-9a-fA-F]{6}|rgb:[0-9a-fA-F]{1,4}/[0-9a-fA-F]{1,4}/[0-9a-fA-F]{1,4})(?:\x07|\x1b\\))").unwrap()
    });
    let text = std::str::from_utf8(b).ok()?;
    let mut plain = String::new();
    let mut last = 0;
    for m in ASSIGN.captures_iter(text) {
        let op = m.get(0)?;
        if op.start() > last {
            plain += &text[last..op.start()]
        }
        last = op.end();
        let key = if let Some(mode) = m.get(1) {
            let mode = mode.as_str();
            if matches!(mode, "1000" | "1002" | "1003") {
                let group = format!("mouse{mode}");
                if settings
                    .iter()
                    .any(|(k, _)| k.starts_with("mouse") && !k.starts_with(&group))
                {
                    return None;
                }
                group + &m[2]
            } else if mode == "1006" {
                format!("1006{}", &m[2])
            } else {
                mode.to_owned()
            }
        } else {
            if let Some(idx) = m.get(4) {
                if idx.as_str().parse::<u8>().ok()?.to_string() != idx.as_str() {
                    return None;
                }
            }
            format!("color{}", &m[3])
        };
        settings.retain(|(old, _)| *old != key);
        if settings.len() >= 32 {
            return None;
        }
        settings.push((key, op.as_str().to_owned()));
    }
    plain += &text[last..];
    Some(drawing(plain.as_bytes())?.starts_with("\x1b[2J"))
}
fn style(c: &vt100::Cell) -> String {
    let mut v = vec![];
    for (yes, n) in [
        (c.bold(), 1),
        (c.dim(), 2),
        (c.italic(), 3),
        (c.underline(), 4),
        (c.inverse(), 7),
    ] {
        if yes {
            v.push(n.to_string())
        }
    }
    for (color, code) in [(c.fgcolor(), 38), (c.bgcolor(), 48)] {
        match color {
            vt100::Color::Default => (),
            vt100::Color::Idx(i) => v.push(format!("{code};5;{i}")),
            vt100::Color::Rgb(r, g, b) => v.push(format!("{code};2;{r};{g};{b}")),
        }
    }
    if v.is_empty() {
        String::new()
    } else {
        format!("\x1b[{}m", v.join(";"))
    }
}
impl View {
    pub fn applied(&mut self, id: u64) -> usize {
        let Some(i) = self.charges.iter().position(|c| c.0 == id) else {
            return 0;
        };
        self.ack = id;
        let rendered = self.charges[i].2;
        self.charges.drain(..=i).map(|c| c.1).sum::<usize>() - rendered
    }
    pub fn delay(&mut self, burst: u32, pace: u64) -> u64 {
        let now = Instant::now();
        let bytes = self.outstanding();
        let count = self.charges.len();
        if now < self.interactive {
            self.pace = (0, now);
            return 0;
        }
        if pace > 0 {
            if bytes >= 44 << 10 || count >= 44 {
                return pace.min(25);
            }
            return match burst {
                0 => 0,
                1 => pace.min(25),
                2 => pace.min(50),
                _ => pace,
            };
        }
        let age = self.charges.front().map_or(0, |c| (now - c.3).as_millis());
        let desired = if bytes >= 48 << 10 || count >= 28 {
            40
        } else if age >= 400 && (bytes >= 24 << 10 || count >= 10) {
            33
        } else if age >= 220 && (bytes >= 12 << 10 || count >= 7) {
            25
        } else {
            0
        };
        if now >= self.pace.1 || desired >= self.pace.0 {
            self.pace = (desired, now + Duration::from_millis(300))
        }
        self.pace.0
    }
    fn outstanding(&self) -> usize {
        self.charges.iter().map(|c| c.1).sum()
    }
    fn delta(&mut self, before: &vt100::Screen) -> Option<Vec<u8>> {
        let screen = self.term.screen();
        let (y, x) = screen.cursor_position();
        if x >= self.cols {
            return None;
        }
        for r in 0..self.rows {
            if before.row_wrapped(r) != screen.row_wrapped(r) {
                return None;
            }
            for c in 0..self.cols {
                if before.cell(r, c) != screen.cell(r, c) {
                    self.dirty.insert((r, c));
                    if self.dirty.len() > LIMIT {
                        return None;
                    }
                }
            }
        }
        let mut out = START.to_owned();
        for (_, assignment) in &self.settings {
            out += assignment
        }
        let mut next = None;
        let mut prev = String::new();
        for &(r, c) in &self.dirty {
            let cell = screen.cell(r, c)?;
            if cell.is_wide_continuation() {
                continue;
            }
            if c + 1 + u16::from(cell.is_wide()) >= self.cols {
                return None;
            }
            if next != Some((r, c)) {
                out += &format!("\x1b[{};{}H", r + 1, c + 1)
            }
            let current = style(cell);
            if prev != current {
                if !prev.is_empty() {
                    out += "\x1b[m"
                }
                out += &current;
                prev = current;
            }
            if cell.has_contents() {
                out += cell.contents();
                next = Some((r, c + 1 + u16::from(cell.is_wide())))
            } else {
                out += "\x1b[X";
                next = None
            }
            if out.len() > LIMIT {
                return None;
            }
        }
        out += &format!("\x1b[{};{}H{}", y + 1, x + 1, END);
        Some(out.into_bytes())
    }
    pub fn project(&mut self, a: &mut Anchor, id: u64, ch: u32, b: &[u8]) -> Option<Packet> {
        if self.blocked {
            return None;
        }
        // An unsupported mode can change the meaning of future absolute CUPs.
        static UNSAFE: LazyLock<regex::bytes::Regex> = LazyLock::new(|| {
            regex::bytes::Regex::new(
                r"(?-u)\x1b(?:\[\?6h|\[20h|\[4h|\[\?69h|[()*+][^B])|[\x0e\x0f]",
            )
            .unwrap()
        });
        if UNSAFE.is_match(b) {
            self.blocked = true;
            return None;
        }
        let fence = self.effects.observe(b);
        let had = self.valid;
        if a.count == 0 {
            self.dirty.clear();
            self.settings.clear()
        }
        let mut settings = self.settings.clone();
        let picture = if !fence && b.len() <= MAX {
            classify(b, &mut settings)
        } else {
            None
        };
        let absolute = picture.is_some() && plain(self.term.screen());
        let gate = Replace::run(&ReplaceInput {
            alternate: self.term.screen().alternate_screen(),
            bound: had && a.ch == ch && !a.base.is_empty(),
            absolute,
            interactive: self.interactive > Instant::now(),
            budget: a.count < 32 && self.charges.len() < 64 && self.outstanding() + b.len() <= MAX,
        });
        let before = gate.datagram.then(|| self.term.screen().clone());
        self.term.process(b);
        self.valid = absolute && self.term.screen().alternate_screen() && plain(self.term.screen());
        if !self.valid {
            // A non-paint may scroll or otherwise move linked cells.
            // Start the next checkpoint with all link positions unknown.
            self.unlinked = None;
            return None;
        }
        if self.effects.links {
            let shadow = self
                .unlinked
                .get_or_insert_with(|| vt100::Parser::new(self.rows, self.cols, 0));
            let old = before.as_ref().map(|_| shadow.screen().clone());
            shadow.process(b);
            if let Some(old) = old {
                for r in 0..self.rows {
                    for c in 0..self.cols {
                        if old.cell(r, c) != shadow.screen().cell(r, c) {
                            self.dirty.insert((r, c));
                            if self.dirty.len() > LIMIT {
                                return None;
                            }
                        }
                    }
                }
            }
        }
        let before = before?;
        self.settings = settings;
        let full = picture? && self.settings.is_empty();
        let mut data = self.delta(&before).unwrap_or_default();
        let mut mode = 1;
        let mut n = data.len();
        if full {
            if let Some(p) = redraw(&a.base, b).filter(|p| n == 0 || p.len() < n) {
                mode = 0;
                n = b.len();
                data = p
            }
        }
        if n == 0 || n > b.len() || data.len() + 25 > LIMIT {
            return None;
        }
        self.charges.push_back((id, b.len(), n, Instant::now()));
        a.count += 1;
        Some(Packet {
            epoch: a.epoch,
            id,
            ch,
            n,
            mode,
            data,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn proven() {
        let v = gdp_wired::prove_decision(&Replace::machine(), &Replace::laws());
        assert!(v.proven && v.checked)
    }
    #[test]
    fn packets() {
        for data in [
            "hello".to_owned(),
            format!("\x1b[1;2H{}\x1b[10;200H", "x".repeat(500)),
        ] {
            let data = format!("{START}{data}{END}").into_bytes();
            let p = Packet {
                epoch: 1,
                id: 200,
                ch: 42,
                n: data.len(),
                data,
                mode: 1,
            };
            assert_eq!(p, Packet::parse(&p.repair()).unwrap());
            for compact in [false, true] {
                assert_eq!(
                    p,
                    Packet::unpack(&p.pack(compact).unwrap(), compact).unwrap()
                )
            }
        }
    }
    #[test]
    fn cumulative_redraw_and_interaction() {
        let mut s = Inlet::default();
        s.input(
            0,
            0,
            &serde_json::to_vec(
                &json!({"id":1,"method":"terminal.attach","params":{"cols":80,"rows":24}}),
            )
            .unwrap(),
        );
        s.bind(1, &json!({"id":1,"result":{"terminal":{}}}));
        let v = s.views.get_mut(&1).unwrap();
        let mut a = Anchor::default();
        v.project(&mut a, 1, 1, b"\x1b[?1049h");
        let body = |i| format!("{START}\x1b[1;1H{}{i}{END}", "a".repeat(55)).into_bytes();
        assert!(v.project(&mut a, 2, 1, &body(0)).is_none());
        a = Anchor {
            epoch: 2,
            ch: 1,
            base: body(0),
            count: 0,
        };
        for i in 1..=3 {
            let p = v.project(&mut a, i + 2, 1, &body(i % 3)).unwrap();
            assert!(std::str::from_utf8(&p.data)
                .unwrap()
                .contains(&format!("\x1b[1;56H{}", i % 3)));
            assert_eq!(Packet::unpack(&p.pack(true).unwrap(), true).unwrap(), p);
            if i == 3 {
                assert_eq!(v.applied(p.id), 3 * body(0).len() - p.n);
                assert_eq!(v.applied(p.id), 0)
            }
        }
        s.input(1, 0, b"q");
        assert!(s
            .views
            .get_mut(&1)
            .unwrap()
            .project(&mut a, 6, 1, &body(4))
            .is_none());
        assert!(drawing(format!("{START}\x1b[1;1H\x1b[6n{END}").as_bytes()).is_none())
    }
}

#[cfg(test)]
mod trace {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::json;
    #[test]
    fn terminal_trace() {
        let mut s = Inlet::default();
        s.input(
            0,
            0,
            br#"{"id":1,"method":"terminal.attach","params":{"rows":12,"cols":80}}"#,
        );
        s.bind(1, &json!({"id":1,"result":{"terminal":{}}}));
        let v = s.views.get_mut(&1).unwrap();
        let mut trace = vec![];
        let mut a = Anchor::default();
        let mut projected = 0;
        let mut emit = |b: &str| {
            let id = trace.len() as u64 + 1;
            let p = v.project(&mut a, id, 1, b.as_bytes());
            let available = p.is_some();
            let data = if let Some(p) = p {
                let p = Packet::unpack(&p.pack(true).unwrap(), true).unwrap();
                v.applied(id);
                projected += 1;
                if p.mode == 0 {
                    restore(&a.base, &p.data, p.n).unwrap()
                } else {
                    p.data
                }
            } else {
                a = Anchor {
                    ch: 1,
                    epoch: id,
                    base: b.as_bytes().to_vec(),
                    count: 0,
                };
                a.base.clone()
            };
            trace.push(json!({"Input":STANDARD.encode(b),"Output":STANDARD.encode(data),"Replaceable":available}));
        };
        emit("shell\r\n\x1b[?1049h");
        emit(&format!("{START}\x1b[2J\x1b[Hbase\x1b[2;1H0123456789{END}"));
        let pad = format!("\x1b[10;1H{}", "=".repeat(60));
        // Exercise OSC 8 split across hc frames, a same-text overwrite,
        // then a bounded Kitty payload followed by a reliable full redraw.
        emit("\x1b[7;1H\x1b]8;id=x;https://example.");
        emit("org\x1b\\linked\x1b]8;;\x07");
        for i in 0..8 {
            emit(&format!("{START}{pad}\x1b[7;1Hlinked\x1b[7;10H{i}{END}"))
        }
        emit("\x1b_Ga=T;QUJD\x1b\\");
        emit("\x1b[2J\x1b[H");
        for i in 0..8 {
            emit(&format!("{START}{pad}\x1b[5;1H{i}{END}"))
        }
        for op in [
            "\x1b[?1h\x1b[?1002h\x1b[?1006h\x1b[?2004h",
            "\x1b[?1l",
            "\x1b[?1002l\x1b[?1006l\x1b[?2004l",
        ] {
            emit(&format!("{START}{pad}{op}\x1b[Hfirst{END}"))
        }
        for op in [
            "\x1b[2;4H\x1b[2@X",
            "\x1b[2;3H\x1b[3P",
            "\x1b[2;2H\x1b[2X",
            "\x1b[2;3H\x1b[1K",
            "\x1b[3;1H\x1b[1;38;5;42mcolor",
            "\x1b[4;1H\x1b[38;2;33;99;222mRGB",
            "\x1b[5;1Hcafé e\u{301} ┌─┐ 界面",
            "\x1b[1;2H\x1b[L",
            "\x1b[1;2H\x1b[M",
            "\x1b[2;1H\x1b[S",
            "\x1b[2;1H\x1b[T",
            "\x1b[3;1Habc\rdef\nnext",
        ] {
            emit("\x1b[6n");
            emit(&format!("{START}{pad}{op}{END}"));
        }
        for op in [
            "\x1b[2;7r",
            "\x1b[7;1Hscroll\r\nlast",
            "\x1b[r",
            "\x1b]0;split",
            "title\x07",
            "\x1b[?25l",
        ] {
            emit(op)
        }
        for i in 0..96 {
            emit(&format!("\x1b[0m{pad}\x1b[1;1Hline {i:03}\x1b[0m"));
            emit(&format!("{pad}\x1b[2;1Hplain {i:03}"));
            emit(&format!("\x1b[?2026h{pad}\x1b[3;1Hsync {i:03}\x1b[?2026l"));
        }
        emit("\x1b[?25h\x1b[?1049l");
        assert!(projected >= 260, "only {projected} projected");
        if let Some(path) = env::var_os("REFLEX_VT_TRACE") {
            std::fs::write(path, serde_json::to_vec(&trace).unwrap()).unwrap()
        }
    }
    #[test]
    fn semantic_fences() {
        let mut settings = vec![];
        for op in ["\x1b[?1002h", "\x1b[?1002l", "\x1b[?1h", "\x1b[?1l"] {
            classify(format!("\x1b[H{op}X").as_bytes(), &mut settings).unwrap();
        }
        assert_eq!(settings.len(), 3);
        for op in [
            "\x1b[?1000h",
            "\x1b[6n",
            "\x07",
            "\x1b]52;c;QQ==\x07",
            "\x1b]4;1;?\x07",
            "\x1b[?9999h",
            "\x1b]8;;url\x07",
        ] {
            assert!(classify(format!("\x1b[H{op}X").as_bytes(), &mut settings.clone()).is_none())
        }
    }
}

#[cfg(test)]
mod recovery {
    use super::*;
    use serde_json::json;
    fn attached() -> View {
        let mut stream = Inlet::default();
        stream.input(
            0,
            0,
            br#"{"id":1,"method":"terminal.attach","params":{"rows":12,"cols":80}}"#,
        );
        stream.bind(1, &json!({"id":1,"result":{"terminal":{}}}));
        stream.views.remove(&1).unwrap()
    }
    fn deliver(v: &mut View, a: &mut Anchor, b: &str) -> Option<String> {
        let id = a.epoch + a.count as u64 + 1;
        match v.project(a, id, 1, b.as_bytes()) {
            None => {
                *a = Anchor {
                    epoch: id,
                    ch: 1,
                    base: b.as_bytes().to_vec(),
                    count: 0,
                };
                None
            }
            Some(p) => {
                let p = Packet::unpack(&p.pack(true).unwrap(), true).unwrap();
                v.applied(p.id);
                let data = if p.mode == 0 {
                    restore(&a.base, &p.data, p.n).unwrap()
                } else {
                    p.data
                };
                Some(String::from_utf8(data).unwrap())
            }
        }
    }
    fn redraw(i: usize) -> String {
        format!("{START}\x1b[10;1H{}\x1b[3;1H{i}{END}", "a".repeat(64))
    }
    #[test]
    fn osc8_ordered_and_identical_glyph_overwrite() {
        let mut v = attached();
        let mut a = Anchor::default();
        for b in [
            "\x1b[?1049h",
            &redraw(0),
            "\x1b[2;1H\x1b]8;id=1;https://",
            "example.org\x1b",
            "\\link",
            &redraw(1),
            &redraw(2),
            "\x1b]8;",
            ";\x07",
            &redraw(3),
        ] {
            assert!(deliver(&mut v, &mut a, b).is_none(), "{b:?}");
        }
        assert!(deliver(&mut v, &mut a, &redraw(4)).is_some());
        let replace = format!(
            "{}\x1b[2;1Hlink",
            redraw(5).replace(START, "").replace(END, "")
        );
        let update = deliver(&mut v, &mut a, &replace).unwrap();
        assert!(update.contains("\x1b[2;1Hlink"));
        let repair = deliver(&mut v, &mut a, &redraw(6)).unwrap();
        assert!(repair.contains("\x1b[2;1Hlink") && !repair.contains("\x1b]8;"));
    }
    #[test]
    fn graphics_are_fenced_until_reliable_clear() {
        for op in [
            "\x1b_Ga=T;QUJD\x1b\\",
            "\x1bP0;q~~~~\x1b\\",
            "\x1b]1337;File=name:QUJD\x07",
        ] {
            for reset in [
                "\x1b[2J\x1b[H",
                "\x1b[?1049l\x1b[?1049h",
                "\x1bc\x1b[?1049h",
            ] {
                let mut v = attached();
                let mut a = Anchor::default();
                deliver(&mut v, &mut a, "\x1b[?1049h");
                deliver(&mut v, &mut a, &redraw(0));
                assert!(deliver(&mut v, &mut a, &redraw(1)).is_some());
                for i in 0..op.len() {
                    assert!(deliver(&mut v, &mut a, &op[i..i + 1]).is_none())
                }
                for b in ["\x1b[0J", &redraw(2), &redraw(3), reset, &redraw(4)] {
                    assert!(deliver(&mut v, &mut a, b).is_none(), "{b:?}")
                }
                assert!(
                    deliver(&mut v, &mut a, &redraw(5)).is_some(),
                    "{op:?} {reset:?}"
                );
            }
        }
    }
    #[test]
    fn preserve_assignment_eligibility() {
        let mut e = Effects::default();
        assert!(!e.observe(b"\x1b[1;1H\x1b]11;#112233\x07hello"));
        assert!(e.observe(b"\x1b]1337;File=:"));
        assert!(e.observe(b"\x1b[2J"));
        assert!(e.observe(b"QUJD\x07"));
        assert!(e.graphics);
        assert!(e.prefix.len() <= 8);
    }
}
