//! Formally verified optimistic typing (predictive echo) safety & activation laws.
//!
//! - `EchoGate` (`gdp_fun!`): RTT/latency-gated activation and safety suppression
//!   (password/secret prompts, alternate screens, scrollback, menus, cooldown).
//! - `OptimisticEchoLaw` (`gdp_rule!`): Bounded speculative echo buffer, cursor
//!   monotonicity on confirmation, password/secret suppression latch, prompt-boundary
//!   protection on bidirectional backspace, and mismatch rollback preserving trailing
//!   in-flight bytes.

use gdp_wired_macros::{gdp_fun, gdp_rule, GdpChoice};

gdp_fun! {
    pub fn EchoGate {
        inputs {
            enabled: Bool,
            is_remote: Bool,
            alternate_screen: Bool,
            scrolled_up: Bool,
            password_prompt: Bool,
            menu_prompt: Bool,
            in_cooldown: Bool,
            has_rtt: Bool,
            rtt_ms: Nat,
            threshold_ms: Nat,
            fast_skip_ms: Nat
        }
        returns {
            eligible: bool = enabled
                && !alternate_screen
                && !scrolled_up
                && !password_prompt
                && !menu_prompt
                && !in_cooldown,
            predict: bool = enabled
                && !alternate_screen
                && !scrolled_up
                && !password_prompt
                && !menu_prompt
                && !in_cooldown
                && ((has_rtt && rtt_ms >= threshold_ms) || (!has_rtt && is_remote)),
            silent_probe: bool = enabled
                && !alternate_screen
                && !scrolled_up
                && !password_prompt
                && !menu_prompt
                && !in_cooldown
                && !((has_rtt && rtt_ms >= threshold_ms) || (!has_rtt && is_remote))
                && (!has_rtt || rtt_ms >= fast_skip_ms)
        }
        law password_blocks("password or secret prompt hard-blocks prediction and probing") {
            password_prompt => (!out.eligible && !out.predict && !out.silent_probe)
        }
        law alt_screen_blocks("alternate screen hard-blocks prediction and probing") {
            alternate_screen => (!out.eligible && !out.predict && !out.silent_probe)
        }
        law scrolled_blocks("scrolled-up view hard-blocks prediction") {
            scrolled_up => (!out.eligible && !out.predict && !out.silent_probe)
        }
        law local_unknown_rtt_never_predicts("local sessions with unknown RTT never render speculative text") {
            (!is_remote && !has_rtt) => !out.predict
        }
        law fast_rtt_never_predicts("RTT below threshold never activates speculative echo") {
            (has_rtt && rtt_ms < threshold_ms) => !out.predict
        }
        law fast_skip_never_probes("known RTT below fast_skip_ms skips silent probing too") {
            (has_rtt && rtt_ms < fast_skip_ms && rtt_ms < threshold_ms) => (!out.predict && !out.silent_probe)
        }
        law predict_implies_eligible("prediction requires full eligibility") {
            out.predict => out.eligible
        }
        law exclusive_predict_and_probe("never predict and silent-probe simultaneously") {
            !(out.predict && out.silent_probe)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum EchoOp {
    Anchor = 0,
    Append = 1,
    Backspace = 2,
    Confirm = 3,
    MismatchRollback = 4,
    PasswordDetected = 5,
    Reset = 6,
}

gdp_rule! {
    pub rule OptimisticEchoLaw {
        params {
            max_pending: Nat,
            stop_col: Nat
        }
        pre {
            max_pending >= 1 && max_pending <= 64 && stop_col >= 2 && stop_col <= 400
        }
        inputs {
            op: EchoOp,
            anchor_col: Nat,
            min_col: Nat,
            count: Nat,
            keep_trailing: Nat,
            eligible: Bool,
            password: Bool
        }
        state {
            active: Bool = false,
            suppressed: Bool = false,
            confirmed_col: Nat = 0,
            min_delete_col: Nat = 0,
            pending: Nat = 0,
            deleted: Nat = 0,
            preserved_trailing: Nat = 0
        }
        flags {
            trigger_suppress = password || op == EchoOp::PasswordDetected;
            do_reset = !trigger_suppress && op == EchoOp::Reset;
            can_anchor = !trigger_suppress
                && op == EchoOp::Anchor
                && !active
                && eligible
                && !suppressed
                && anchor_col + 1 < stop_col
                && min_col <= anchor_col;
            can_append = !trigger_suppress
                && op == EchoOp::Append
                && active
                && eligible
                && !suppressed
                && pending < max_pending
                && (confirmed_col - deleted) + pending + 1 < stop_col;
            can_pop_pending = !trigger_suppress
                && op == EchoOp::Backspace
                && active
                && !suppressed
                && pending > 0;
            can_delete_confirmed = !trigger_suppress
                && op == EchoOp::Backspace
                && active
                && !suppressed
                && pending == 0
                && deleted < max_pending
                && confirmed_col > min_delete_col + deleted;
            can_confirm = !trigger_suppress
                && op == EchoOp::Confirm
                && active
                && !suppressed
                && deleted == 0
                && count > 0
                && count <= pending;
            can_rollback = !trigger_suppress
                && op == EchoOp::MismatchRollback
                && active
                && !suppressed
                && keep_trailing <= pending
                && (confirmed_col - deleted) + keep_trailing < stop_col;
        }
        step {
            suppressed = if trigger_suppress {
                true
            } else if do_reset {
                false
            } else {
                suppressed
            };
            active = if trigger_suppress || do_reset {
                false
            } else if can_anchor {
                true
            } else if can_rollback {
                keep_trailing > 0
            } else {
                active
            };
            confirmed_col = if trigger_suppress || do_reset {
                0
            } else if can_anchor {
                anchor_col
            } else if can_confirm {
                confirmed_col + count
            } else if can_rollback {
                if keep_trailing > 0 { confirmed_col - deleted } else { 0 }
            } else {
                confirmed_col
            };
            min_delete_col = if trigger_suppress || do_reset {
                0
            } else if can_anchor {
                min_col
            } else if can_rollback && keep_trailing == 0 {
                0
            } else {
                min_delete_col
            };
            pending = if trigger_suppress || do_reset || can_anchor {
                0
            } else if can_append {
                pending + 1
            } else if can_pop_pending {
                pending - 1
            } else if can_confirm {
                pending - count
            } else if can_rollback {
                keep_trailing
            } else {
                pending
            };
            deleted = if trigger_suppress || do_reset || can_anchor || can_rollback {
                0
            } else if can_delete_confirmed {
                deleted + 1
            } else {
                deleted
            };
            preserved_trailing = if can_rollback {
                keep_trailing
            } else {
                0
            };
        }
        law bounded_pending("pending speculative chars never exceed max_pending") {
            pending <= max_pending
        }
        law bounded_deleted("optimistic deletes never exceed max_pending") {
            deleted <= max_pending
        }
        law suppressed_inactive("password/secret suppression always leaves echo inactive") {
            suppressed => !active
        }
        law inactive_no_pending("inactive echo span holds zero pending chars") {
            !active => (pending == 0)
        }
        law inactive_no_deleted("inactive echo span holds zero deleted cells") {
            !active => (deleted == 0)
        }
        law inactive_zero_col("inactive echo span resets confirmed_col") {
            !active => (confirmed_col == 0)
        }
        law inactive_zero_min("inactive echo span resets min_delete_col") {
            !active => (min_delete_col == 0)
        }
        law prompt_boundary("optimistic delete never crosses min_delete_col prompt wall") {
            confirmed_col >= min_delete_col + deleted
        }
        law confirmed_ge_deleted("confirmed_col never underflows deleted count") {
            confirmed_col >= deleted
        }
        law within_stop_col("predicted text and caret stay strictly before stop_col") {
            active => (confirmed_col - deleted + pending < stop_col)
        }
        step_law cursor_monotonic_on_confirm("confirmed cursor strictly advances on echo confirmation") {
            when { flag::can_confirm }
            then {
                after.confirmed_col == before.confirmed_col + count
                && after.confirmed_col > before.confirmed_col
                && after.pending == before.pending - count
            }
        }
        step_law password_immediately_suppresses("password detection latches suppression and clears speculation immediately") {
            when { password || op == EchoOp::PasswordDetected }
            then { after.suppressed && !after.active && after.pending == 0 && after.deleted == 0 }
        }
        step_law rollback_preserves_trailing("mismatch rollback preserves trailing in-flight bytes") {
            when { flag::can_rollback }
            then {
                after.pending == keep_trailing
                && after.preserved_trailing == keep_trailing
                && after.deleted == 0
            }
        }
        step_law suppressed_rejects_append("no characters can be speculated while suppressed") {
            when { suppressed && op == EchoOp::Append }
            then { !after.active && after.pending == 0 }
        }
        step_law full_buffer_never_overflows("appending at max_pending never exceeds capacity") {
            when { pending == max_pending && op == EchoOp::Append }
            then { after.pending <= max_pending }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdp_wired::prelude::*;

    gdp_fun! {
        fn BrokenEchoGateAllowingPassword {
            inputs {
                enabled: Bool,
                password_prompt: Bool
            }
            returns {
                eligible: bool = enabled,
                predict: bool = enabled,
                silent_probe: bool = false
            }
            law password_blocks("password or secret prompt hard-blocks prediction and probing") {
                password_prompt => (!out.eligible && !out.predict && !out.silent_probe)
            }
        }
    }

    #[test]
    fn echo_gate_and_law_proven_and_audited() {
        let t0 = std::time::Instant::now();
        let gate_v = prove_decision(&EchoGate::machine(), &EchoGate::laws());
        eprintln!("EchoGate prove_decision: {:?} (proven={} checked={})", t0.elapsed(), gate_v.proven, gate_v.checked);
        assert!(gate_v.proven && gate_v.checked && gate_v.assumes.is_empty(), "{gate_v:?}");

        let t1 = std::time::Instant::now();
        let m = OptimisticEchoLaw::machine();
        let laws = OptimisticEchoLaw::laws();
        let steps = OptimisticEchoLaw::step_laws();
        let v = prove_steps(&m, &laws, &steps);
        eprintln!("OptimisticEchoLaw prove_steps: {:?} (proven={} checked={} assumes={})", t1.elapsed(), v.proven, v.checked, v.assumes.len());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");

        let t2 = std::time::Instant::now();
        let audit = audit_rule(&m, &laws, &steps, &mut Default::default());
        eprintln!("OptimisticEchoLaw audit_rule: {:?} (clean={})", t2.elapsed(), audit.clean);
        assert!(audit.clean, "audit issues: {audit:?}");
    }

    #[test]
    fn broken_variant_unbounded_pending_is_refuted() {
        let mut m = OptimisticEchoLaw::machine();
        m.step.state.as_mut().unwrap().insert(
            "pending".into(),
            gdp_wired_ir::E::add(gdp_wired_ir::E::var("pending"), gdp_wired_ir::E::konst(1)),
        );
        let v = prove_steps(&m, &OptimisticEchoLaw::laws(), &OptimisticEchoLaw::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_password_not_clearing_pending_is_refuted() {
        let mut m = OptimisticEchoLaw::machine();
        m.step.state.as_mut().unwrap().insert(
            "active".into(),
            gdp_wired_ir::E::konst(1),
        );
        let v = prove_steps(&m, &OptimisticEchoLaw::laws(), &OptimisticEchoLaw::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_gate_allowing_password_is_refuted() {
        let v = prove_decision(
            &BrokenEchoGateAllowingPassword::machine(),
            &BrokenEchoGateAllowingPassword::laws(),
        );
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
}
