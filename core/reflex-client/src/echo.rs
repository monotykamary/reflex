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

    /// Advances the watchdog timer so stale unconfirmed predictions expire cleanly
    /// even when no bytes arrive from the server.
    pub fn tick(&mut self, now_ms: u64) {
        if !self.law.state().active {
            return;
        }
        if let Some(oldest) = self.pending.first() {
            let base = oldest.sent_at_ms.max(self.last_progress_ms);
            if now_ms.saturating_sub(base) >= WATCHDOG_MS {
                self.cooldown_until_ms = now_ms.saturating_add(COOLDOWN_MS);
                self.reset();
            }
        } else if self.law.state().deleted > 0 {
            if now_ms.saturating_sub(self.last_progress_ms) >= WATCHDOG_MS {
                self.cooldown_until_ms = now_ms.saturating_add(COOLDOWN_MS);
                self.reset();
            }
        } else if now_ms.saturating_sub(self.last_progress_ms) >= WATCHDOG_MS {
            self.reset();
        }
    }

    fn anchor_if_needed(&mut self, screen: &vt100::Screen, now_ms: u64) -> bool {
        if self.law.state().active {
            return true;
        }
        let (_rows, cols) = screen.size();
        let (cur_row, cur_col) = screen.cursor_position();
        let line = row_text(screen, cur_row);
        let stop_col = compute_stop_col(&line, cur_col, cols);
        let min_col = compute_min_delete_col(&line, cur_col);
        if u64::from(cur_col) + 1 >= u64::from(stop_col) || stop_col < 2 {
            return false;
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
        self.law.state().active
    }

    /// Processes an outgoing user keystroke (or short printable IME/word burst)
    /// against the current rendered `vt100::Screen`.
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
            if !eligible {
                self.reset();
                return;
            }
            if !self.law.state().active {
                if !predict {
                    return;
                }
                let (cur_row, cur_col) = screen.cursor_position();
                let line = row_text(screen, cur_row);
                let min_col = compute_min_delete_col(&line, cur_col);
                if cur_col <= min_col || !self.anchor_if_needed(screen, now_ms) {
                    return;
                }
            }
            let before_pending = self.law.state().pending;
            let before_deleted = self.law.state().deleted;
            let _ = self.law.step(OptimisticEchoLawInput {
                op: EchoOp::Backspace,
                anchor_col: 0,
                min_col: 0,
                count: 0,
                keep_trailing: 0,
                eligible: true,
                password: false,
            });
            if self.law.state().pending < before_pending {
                self.pending.pop();
            }
            if self.law.state().deleted > before_deleted && before_deleted == 0 {
                self.last_progress_ms = now_ms;
            }
            return;
        }

        if data.is_empty() {
            return;
        }

        // Control characters, escape sequences, Enter, or large pastes end speculation cleanly.
        let char_count = data.chars().count();
        if char_count > MAX_PENDING as usize || !data.chars().all(is_single_cell_printable) {
            self.reset();
            return;
        }

        if !eligible {
            self.reset();
            return;
        }
        if !predict {
            return;
        }

        if !self.anchor_if_needed(screen, now_ms) {
            return;
        }

        for ch in data.chars() {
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
            } else {
                break;
            }
        }
    }

    /// Reconciles active speculative echo against an updated `vt100::Screen`.
    /// Confirms matching echoed prefixes monotonically, and rolls back mismatched
    /// prefixes while preserving trailing in-flight bytes.
    pub fn reconcile(&mut self, screen: &vt100::Screen, now_ms: u64) {
        if self.law.state().suppressed {
            let (password, _) = Self::detect_sensitive_prompt(screen);
            if !password {
                self.reset();
            }
            return;
        }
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
        self.tick(now_ms);
        if !self.law.state().active {
            return;
        }

        if self.pending.is_empty() && self.law.state().deleted == 0 {
            self.reset();
            return;
        }

        let (cur_row, cur_col) = screen.cursor_position();
        if cur_row != self.row {
            self.reset();
            return;
        }

        let line_chars: Vec<char> = row_text(screen, self.row).chars().collect();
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
                return;
            }
            // If the server coalesced delete + replacement echo into a single frame,
            // re-anchor at edit_col and fall through to confirm the echoed prefix.
            let coalesced_match = self.pending.first().is_some_and(|first| {
                line_chars.get(edit_col as usize).copied() == Some(first.ch)
            });
            if coalesced_match {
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
            } else {
                return;
            }
        }

        // Match confirmed prefix starting at `confirmed_col`.
        let confirmed_col = self.law.state().confirmed_col as usize;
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
    for (idx, ch) in line.chars().enumerate().skip(usize::from(cur_col)) {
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

    #[test]
    fn backspace_respects_prompt_wall_and_reconciles_coalesced_retype() {
        let mut parser = vt100::Parser::new(24, 80, 0);
        parser.process(b"$ echo");
        let mut echo = OptimisticEchoEngine::new(true, true);

        // Append "x", then backspace pops pending, then backspaces confirmed "o" without crossing "$ ".
        echo.on_input("x", parser.screen(), 100);
        assert_eq!(echo.overlay().unwrap().text, "x");
        echo.on_input("\x7f", parser.screen(), 110);
        assert!(echo.overlay().is_none());

        // Erase confirmed "o" then type "a".
        echo.on_input("\x7f", parser.screen(), 120);
        let del_ov = echo.overlay().expect("optimistic erase active");
        assert_eq!(del_ov.col, 5);
        assert_eq!(del_ov.text, "");
        echo.on_input("a", parser.screen(), 130);
        let retype_ov = echo.overlay().expect("retype overlay active");
        assert_eq!(retype_ov.col, 5);
        assert_eq!(retype_ov.text, "a");

        // Server coalesces backspace + 'a' into one frame -> reconciles cleanly!
        parser.process(b"\x08 \x08a");
        echo.reconcile(parser.screen(), 180);
        assert!(echo.overlay().is_none());

        // Prompt boundary protection: cannot delete into "$ ".
        let mut parser2 = vt100::Parser::new(24, 80, 0);
        parser2.process(b"$ a");
        let mut echo2 = OptimisticEchoEngine::new(true, true);
        echo2.on_input("\x7f", parser2.screen(), 100);
        assert_eq!(echo2.overlay().unwrap().col, 2);
        echo2.on_input("\x7f", parser2.screen(), 110);
        assert_eq!(echo2.overlay().unwrap().col, 2, "must never cross prompt boundary");
    }

    #[test]
    fn right_border_menu_alt_screen_rtt_and_watchdog_tick_enforced() {
        // 1. Right border protection ('│' at col 6).
        let mut border_parser = vt100::Parser::new(24, 20, 0);
        border_parser.process("$     \u{2502}".as_bytes());
        border_parser.process(b"\x1b[1;3H"); // cursor at row 0, col 2 ("$ ")
        let mut echo = OptimisticEchoEngine::new(true, true);
        echo.on_input("abcdef", border_parser.screen(), 100);
        let ov = echo.overlay().expect("bounded prediction before border");
        // stop_col = 6, anchor_col = 2 => at most 3 chars (cols 2,3,4 + caret at 5 < 6)
        assert_eq!(ov.text, "abc");
        assert!(u64::from(ov.col) + u64::from(ov.clear_cols) <= 6);

        // 2. Menu row suppresses prediction.
        let mut menu_parser = vt100::Parser::new(24, 80, 0);
        menu_parser.process("Continue? [y/n] ".as_bytes());
        let mut menu_echo = OptimisticEchoEngine::new(true, true);
        menu_echo.on_input("y", menu_parser.screen(), 100);
        assert!(menu_echo.overlay().is_none());

        // 3. Alternate screen suppresses and clears active prediction.
        let mut alt_parser = vt100::Parser::new(24, 80, 0);
        alt_parser.process(b"$ ");
        let mut alt_echo = OptimisticEchoEngine::new(true, true);
        alt_echo.on_input("vim", alt_parser.screen(), 100);
        assert_eq!(alt_echo.overlay().unwrap().text, "vim");
        alt_parser.process(b"\x1b[?1049h");
        alt_echo.reconcile(alt_parser.screen(), 150);
        assert!(alt_echo.overlay().is_none());
        alt_echo.on_input("j", alt_parser.screen(), 200);
        assert!(alt_echo.overlay().is_none());

        // 4. Fast RTT below threshold disables prediction; slow RTT enables it.
        let mut rtt_parser = vt100::Parser::new(24, 80, 0);
        rtt_parser.process(b"$ ");
        let mut rtt_echo = OptimisticEchoEngine::new(true, false);
        rtt_echo.record_rtt_sample(15);
        rtt_echo.on_input("a", rtt_parser.screen(), 100);
        assert!(rtt_echo.overlay().is_none());
        for _ in 0..8 {
            rtt_echo.record_rtt_sample(120);
        }
        rtt_echo.on_input("ls", rtt_parser.screen(), 200);
        assert_eq!(rtt_echo.overlay().unwrap().text, "ls");

        // 5. Watchdog tick expires unconfirmed prediction and triggers cooldown.
        rtt_echo.tick(200 + WATCHDOG_MS - 1);
        assert!(rtt_echo.overlay().is_some());
        rtt_echo.tick(200 + WATCHDOG_MS);
        assert!(rtt_echo.overlay().is_none());
        // Still inside cooldown: next keystroke suppressed.
        rtt_echo.on_input("x", rtt_parser.screen(), 200 + WATCHDOG_MS + 100);
        assert!(rtt_echo.overlay().is_none());
        // After cooldown elapses: prediction resumes cleanly.
        rtt_echo.on_input("x", rtt_parser.screen(), 200 + WATCHDOG_MS + COOLDOWN_MS + 1);
        assert_eq!(rtt_echo.overlay().unwrap().text, "x");
    }
}
