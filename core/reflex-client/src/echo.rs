//! Unified Rust OptimisticEcho engine backed directly by the formally proven
//! `EchoGate` and `OptimisticEchoLaw` state machines.
//!
//! Operates purely on `vt100::Screen` snapshots — zero VT100 stream mutation.
//! Shared by iOS/macOS (Swift), Android (Kotlin), and WebAssembly clients.

use crate::machines::{
    EchoGate, EchoGateInput, EchoOp, OptimisticEchoLaw, OptimisticEchoLawInput,
    OptimisticEchoLawParams,
};
use reflex_wire::EchoOverlaySnapshot;
use regex::Regex;
use std::sync::LazyLock;

pub const RTT_THRESHOLD_MS: u64 = 45;
pub const RTT_FAST_SKIP_MS: u64 = 25;
pub const MAX_PENDING: u64 = 64;
pub const WATCHDOG_MS: u64 = 1_200;
pub const COOLDOWN_MS: u64 = 5_000;

static PASSWORD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:password|passphrase|passcode|pin|secret(?:\s+access)?(?:\s+key)?|api[\s_-]?key|access[\s_-]?key|private[\s_-]?key|token|otp|totp|(?:2fa|mfa|verification|security|one[-\s]?time)\s+code|enter\s+(?:key|pass))(?:\s*(?:(?:for|of)\s+[^\r\n]{1,80})?\s*[:?>]?\s*$)",
    )
    .expect("valid password regex")
});

static MENU_ROW_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^\s*(?:[│┃║▎▌]\s*)?[❯>▸•›]\s*\d+[.)]\s|\[(?:[yYnN]/[yYnN]|yes/no)\]\s*$|\((?:[yYnN]/[yYnN]|yes/no)\)\s*$|\bpress\s+(?:any\s+key|enter)\b)",
    )
    .expect("valid menu regex")
});

static PROMPT_PREFIX_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^.{0,120}?[~)\]\w/-]\s?[$%#❯›➜λ✗]\s|^\s*(?:[│┃║▎▌]\s*)?(?:>>>|\.\.\.|[❯›>$%#])\s")
        .expect("valid prompt regex")
});

#[derive(Debug, Clone)]
struct PendingChar {
    ch: char,
    sent_at_ms: u64,
}

/// Pure, non-destructive predictive echo engine governed by `OptimisticEchoLaw`.
pub struct OptimisticEchoEngine {
    pub enabled: bool,
    pub is_remote: bool,
    law: OptimisticEchoLaw,
    row: u16,
    stop_col: u16,
    pending: Vec<PendingChar>,
    ema_rtt_ms: Option<f64>,
    cooldown_until_ms: u64,
    last_progress_ms: u64,
    consecutive_mismatches: u32,
}

impl OptimisticEchoEngine {
    pub fn new(enabled: bool, is_remote: bool) -> Self {
        Self {
            enabled,
            is_remote,
            law: Self::make_law(120),
            row: 0,
            stop_col: 120,
            pending: Vec::new(),
            ema_rtt_ms: None,
            cooldown_until_ms: 0,
            last_progress_ms: 0,
            consecutive_mismatches: 0,
        }
    }

    fn make_law(stop_col: u16) -> OptimisticEchoLaw {
        let clamped_stop = u64::from(stop_col).clamp(2, 400);
        OptimisticEchoLaw::new(OptimisticEchoLawParams {
            max_pending: MAX_PENDING,
            stop_col: clamped_stop,
        })
        .expect("clamped OptimisticEchoLaw params satisfy pre")
    }

    pub fn ema_rtt_ms(&self) -> Option<u64> {
        self.ema_rtt_ms.map(|v| v.round() as u64)
    }

    pub fn record_rtt_sample(&mut self, rtt_ms: u64) {
        let sample = (rtt_ms.min(5_000)) as f64;
        self.ema_rtt_ms = Some(match self.ema_rtt_ms {
            None => sample,
            Some(prev) => prev * 0.7 + sample * 0.3,
        });
    }

    pub fn is_suppressed(&self) -> bool {
        self.law.state().suppressed
    }

    pub fn has_pending(&self) -> bool {
        self.law.state().active && (!self.pending.is_empty() || self.law.state().deleted > 0)
    }

    pub fn reset(&mut self) {
        let _ = self.law.step(OptimisticEchoLawInput {
            op: EchoOp::Reset,
            anchor_col: 0,
            min_col: 0,
            count: 0,
            keep_trailing: 0,
            eligible: false,
            password: false,
        });
        self.pending.clear();
        self.consecutive_mismatches = 0;
    }

    /// Inspects the current `vt100::Screen` cursor line for password/secret or menu prompts.
    pub fn detect_sensitive_prompt(screen: &vt100::Screen) -> (bool, bool) {
        let (row, col) = screen.cursor_position();
        let line = row_text(screen, row);
        let prefix: String = line.chars().take(usize::from(col)).collect();
        let mut password = PASSWORD_RE.is_match(&prefix);
        if !password && prefix.trim().is_empty() && row > 0 {
            let prev = row_text(screen, row - 1);
            password = PASSWORD_RE.is_match(&prev);
        }
        let menu = MENU_ROW_RE.is_match(&line);
        (password, menu)
    }

    fn evaluate_gate(&self, screen: &vt100::Screen, now_ms: u64) -> (bool, bool, bool) {
        let (password_prompt, menu_prompt) = Self::detect_sensitive_prompt(screen);
        let gate = EchoGate::run(&EchoGateInput {
            enabled: self.enabled,
            is_remote: self.is_remote,
            alternate_screen: screen.alternate_screen(),
            scrolled_up: screen.scrollback() > 0,
            password_prompt,
            menu_prompt,
            in_cooldown: now_ms < self.cooldown_until_ms,
            has_rtt: self.ema_rtt_ms.is_some(),
            rtt_ms: self.ema_rtt_ms().unwrap_or(0),
            threshold_ms: RTT_THRESHOLD_MS,
            fast_skip_ms: RTT_FAST_SKIP_MS,
        });
        (gate.eligible, gate.predict, password_prompt)
    }

    /// Processes an outgoing user keystroke against the current rendered `vt100::Screen`.
    pub fn on_input(&mut self, data: &str, screen: &vt100::Screen, now_ms: u64) {
        let (eligible, predict, password) = self.evaluate_gate(screen, now_ms);
        if password {
            let _ = self.law.step(OptimisticEchoLawInput {
                op: EchoOp::PasswordDetected,
                anchor_col: 0,
                min_col: 0,
                count: 0,
                keep_trailing: 0,
                eligible: false,
                password: true,
            });
            self.pending.clear();
            return;
        }

        if data == "\x7f" || data == "\x08" {
            if self.law.state().active {
                let before_pending = self.law.state().pending;
                let _ = self.law.step(OptimisticEchoLawInput {
                    op: EchoOp::Backspace,
                    anchor_col: 0,
                    min_col: 0,
                    count: 0,
                    keep_trailing: 0,
                    eligible,
                    password: false,
                });
                if self.law.state().pending < before_pending {
                    self.pending.pop();
                }
            }
            return;
        }

        // Control characters / escape sequences / Enter end speculation cleanly.
        let mut chars = data.chars();
        let Some(ch) = chars.next() else {
            return;
        };
        if chars.next().is_some() || !is_single_cell_printable(ch) {
            self.reset();
            return;
        }

        if !predict {
            return;
        }

        if !self.law.state().active {
            let (_rows, cols) = screen.size();
            let (cur_row, cur_col) = screen.cursor_position();
            let line = row_text(screen, cur_row);
            let stop_col = compute_stop_col(&line, cur_col, cols);
            let min_col = compute_min_delete_col(&line, cur_col);
            if u64::from(cur_col) + 1 >= u64::from(stop_col) || stop_col < 2 {
                return;
            }
            if stop_col != self.stop_col {
                self.stop_col = stop_col;
                self.law = Self::make_law(stop_col);
            }
            self.row = cur_row;
            self.last_progress_ms = now_ms;
            let _ = self.law.step(OptimisticEchoLawInput {
                op: EchoOp::Anchor,
                anchor_col: u64::from(cur_col),
                min_col: u64::from(min_col),
                count: 0,
                keep_trailing: 0,
                eligible: true,
                password: false,
            });
            self.pending.clear();
        }

        let before = self.law.state().pending;
        let _ = self.law.step(OptimisticEchoLawInput {
            op: EchoOp::Append,
            anchor_col: 0,
            min_col: 0,
            count: 0,
            keep_trailing: 0,
            eligible: true,
            password: false,
        });
        if self.law.state().pending == before + 1 {
            self.pending.push(PendingChar {
                ch,
                sent_at_ms: now_ms,
            });
        }
    }

    /// Reconciles active speculative echo against an updated `vt100::Screen`.
    /// Confirms matching echoed prefixes monotonically, and rolls back mismatched
    /// prefixes while preserving trailing in-flight bytes.
    pub fn reconcile(&mut self, screen: &vt100::Screen, now_ms: u64) {
        if !self.law.state().active {
            return;
        }
        let (password, menu) = Self::detect_sensitive_prompt(screen);
        if password {
            let _ = self.law.step(OptimisticEchoLawInput {
                op: EchoOp::PasswordDetected,
                anchor_col: 0,
                min_col: 0,
                count: 0,
                keep_trailing: 0,
                eligible: false,
                password: true,
            });
            self.pending.clear();
            return;
        }
        if screen.alternate_screen() || screen.scrollback() > 0 || menu {
            self.reset();
            return;
        }

        // Watchdog expiry on silent/no-echo commands.
        if let Some(oldest) = self.pending.first() {
            let base = oldest.sent_at_ms.max(self.last_progress_ms);
            if now_ms.saturating_sub(base) >= WATCHDOG_MS {
                self.cooldown_until_ms = now_ms.saturating_add(COOLDOWN_MS);
                self.reset();
                return;
            }
        }

        let (cur_row, cur_col) = screen.cursor_position();
        if cur_row != self.row {
            self.reset();
            return;
        }

        let st = self.law.state();
        if st.deleted > 0 {
            let edit_col = st.confirmed_col.saturating_sub(st.deleted);
            if u64::from(cur_col) <= edit_col {
                // Server caught up with deletes; re-anchor remaining pending chars cleanly.
                let keep = self.pending.len() as u64;
                let _ = self.law.step(OptimisticEchoLawInput {
                    op: EchoOp::MismatchRollback,
                    anchor_col: 0,
                    min_col: 0,
                    count: 0,
                    keep_trailing: keep,
                    eligible: true,
                    password: false,
                });
                self.last_progress_ms = now_ms;
            }
            return;
        }

        // Match confirmed prefix starting at `confirmed_col`.
        let confirmed_col = st.confirmed_col as usize;
        let line_chars: Vec<char> = row_text(screen, self.row).chars().collect();
        let mut matched = 0usize;
        let mut mismatch_at = None;

        for (i, p) in self.pending.iter().enumerate() {
            let c = confirmed_col + i;
            let screen_ch = line_chars.get(c).copied().unwrap_or(' ');
            let cursor_past = usize::from(cur_col) > c;
            if screen_ch == p.ch && (p.ch != ' ' || cursor_past) {
                matched += 1;
            } else if cursor_past && screen_ch != ' ' {
                mismatch_at = Some(i);
                break;
            } else {
                break;
            }
        }

        if matched > 0 {
            let sample_sent = self.pending[matched - 1].sent_at_ms;
            self.record_rtt_sample(now_ms.saturating_sub(sample_sent));
            let _ = self.law.step(OptimisticEchoLawInput {
                op: EchoOp::Confirm,
                anchor_col: 0,
                min_col: 0,
                count: matched as u64,
                keep_trailing: 0,
                eligible: true,
                password: false,
            });
            self.pending.drain(..matched);
            self.last_progress_ms = now_ms;
            self.consecutive_mismatches = 0;
            if self.pending.is_empty() && self.law.state().deleted == 0 {
                self.reset();
            }
            return;
        }

        if let Some(idx) = mismatch_at {
            // Preserve trailing in-flight bytes after the mismatched index (those still
            // in transit on the wire).
            let trailing_start = idx + 1;
            let keep = self.pending.len().saturating_sub(trailing_start);
            self.pending.drain(..trailing_start);
            let _ = self.law.step(OptimisticEchoLawInput {
                op: EchoOp::MismatchRollback,
                anchor_col: 0,
                min_col: 0,
                count: 0,
                keep_trailing: keep as u64,
                eligible: true,
                password: false,
            });
            self.consecutive_mismatches += 1;
            if self.consecutive_mismatches >= 3 {
                self.cooldown_until_ms = now_ms.saturating_add(COOLDOWN_MS);
                self.reset();
            }
        }
    }

    /// Produces the overlay snapshot for Swift/Kotlin/Web rendering, or `None` if idle/suppressed.
    pub fn overlay(&self) -> Option<EchoOverlaySnapshot> {
        let st = self.law.state();
        if !st.active || st.suppressed {
            return None;
        }
        if self.pending.is_empty() && st.deleted == 0 {
            return None;
        }
        let edit_col = st.confirmed_col.saturating_sub(st.deleted);
        let avail = u64::from(self.stop_col).saturating_sub(edit_col).max(1);
        let raw_clear = (self.pending.len() as u64 + 1).max(st.deleted + 1);
        let clear_cols = raw_clear.min(avail) as u16;
        let text: String = self.pending.iter().map(|p| p.ch).collect();
        Some(EchoOverlaySnapshot {
            row: self.row,
            col: edit_col as u16,
            text,
            clear_cols,
            show_caret: true,
            bg_hex: None,
            suppressed: st.suppressed,
        })
    }
}

fn is_single_cell_printable(ch: char) -> bool {
    let cp = ch as u32;
    (0x20..=0x7e).contains(&cp) || (0xa0..=0xff).contains(&cp)
}

fn row_text(screen: &vt100::Screen, row: u16) -> String {
    let (_rows, cols) = screen.size();
    let mut out = String::with_capacity(usize::from(cols));
    for col in 0..cols {
        if let Some(cell) = screen.cell(row, col) {
            let s = cell.contents();
            if s.is_empty() {
                out.push(' ');
            } else {
                out.push_str(s);
            }
        } else {
            out.push(' ');
        }
    }
    out
}

fn compute_stop_col(line: &str, cur_col: u16, cols: u16) -> u16 {
    for (idx, ch) in line.chars().enumerate().skip(usize::from(cur_col) + 1) {
        if matches!(ch, '│' | '┃' | '║' | '┤' | '╡' | '╢' | '╣' | '┐' | '┘' | '╮' | '╯') {
            return (idx as u16).min(cols);
        }
    }
    cols
}

fn compute_min_delete_col(line: &str, cur_col: u16) -> u16 {
    let before: String = line.chars().take(usize::from(cur_col)).collect();
    if let Some(m) = PROMPT_PREFIX_RE.find(&before) {
        return (before[..m.end()].chars().count() as u16).min(cur_col);
    }
    cur_col
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optimistic_echo_predicts_confirms_and_suppresses_passwords() {
        let mut parser = vt100::Parser::new(24, 80, 0);
        parser.process(b"user@host:~$ ");
        let mut echo = OptimisticEchoEngine::new(true, true);

        echo.on_input("l", parser.screen(), 100);
        echo.on_input("s", parser.screen(), 110);
        let ov = echo.overlay().expect("overlay active on remote link");
        assert_eq!(ov.text, "ls");
        assert_eq!(ov.col, 13);

        // Server echoes "l" first.
        parser.process(b"l");
        echo.reconcile(parser.screen(), 180);
        let ov2 = echo.overlay().expect("remaining 's' still pending");
        assert_eq!(ov2.text, "s");
        assert_eq!(ov2.col, 14);

        // Server echoes "s" -> span completes cleanly.
        parser.process(b"s");
        echo.reconcile(parser.screen(), 200);
        assert!(echo.overlay().is_none());

        // Password prompt hard-suppresses speculation.
        parser.process(b"\r\nPassword: ");
        echo.on_input("s", parser.screen(), 300);
        assert!(echo.is_suppressed());
        assert!(echo.overlay().is_none());
    }

    #[test]
    fn mismatch_rollback_preserves_trailing_inflight_bytes() {
        let mut parser = vt100::Parser::new(24, 80, 0);
        parser.process(b"$ ");
        let mut echo = OptimisticEchoEngine::new(true, true);
        echo.on_input("a", parser.screen(), 100);
        echo.on_input("b", parser.screen(), 105);
        echo.on_input("c", parser.screen(), 110);
        assert_eq!(echo.overlay().unwrap().text, "abc");

        // Server echoes 'X' instead of 'a' while 'b', 'c' are still in flight.
        parser.process(b"X");
        echo.reconcile(parser.screen(), 160);
        let ov = echo.overlay().expect("trailing 'bc' preserved");
        assert_eq!(ov.text, "bc");
    }
}
