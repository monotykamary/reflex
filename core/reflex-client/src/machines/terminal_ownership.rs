//! Client-side terminal size ownership and replay fencing for `/ws/term`.
//!
//! Guarantees:
//! - Never sends `resize` while observing another viewer (`!owns || observing_other`).
//! - Never sends `resize`, `take`, or terminal query replies (`DA1`/`DA2`/`CPR`/`OSC`) while
//!   `in_replay` is active — preventing replay output from bouncing PTY size.
//! - Monotonic generation fencing (`gen` never decreases; stale `gen` frames are ignored).
//! - Explicit takeover only (`sent_takeover` requires `UserTakeover`, connected, not in replay, not already owner).

use gdp_wired_macros::{gdp_rule, GdpChoice};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum OwnershipEvent {
    ServerState = 0,
    ReplayStart = 1,
    ReplayEnd = 2,
    UserTakeover = 3,
    UserRelease = 4,
    ViewportResize = 5,
    TerminalQueryReply = 6,
    Disconnect = 7,
}

gdp_rule! {
    pub rule TerminalOwnership {
        inputs {
            event: OwnershipEvent,
            incoming_gen: Nat,
            server_owns: Bool,
            dims_changed: Bool
        }
        state {
            connected: Bool = false,
            owns: Bool = false,
            observing_other: Bool = false,
            in_replay: Bool = false,
            gen: Nat = 0,
            sent_resize: Bool = false,
            sent_takeover: Bool = false,
            sent_query_reply: Bool = false,
            resizes_sent: Nat = 0
        }
        flags {
            fresh_gen = incoming_gen >= gen;
            accept_state = event == OwnershipEvent::ServerState && fresh_gen;
            accept_replay_start = event == OwnershipEvent::ReplayStart && fresh_gen;
            accept_replay_end = event == OwnershipEvent::ReplayEnd && in_replay && incoming_gen == gen;
            can_resize = event == OwnershipEvent::ViewportResize
                && connected
                && owns
                && !observing_other
                && !in_replay
                && dims_changed;
            can_takeover = event == OwnershipEvent::UserTakeover
                && connected
                && !in_replay
                && !owns;
            can_release = event == OwnershipEvent::UserRelease
                && connected
                && owns
                && !in_replay;
            can_query_reply = event == OwnershipEvent::TerminalQueryReply
                && connected
                && owns
                && !observing_other
                && !in_replay;
        }
        step {
            connected = if event == OwnershipEvent::Disconnect {
                false
            } else if accept_state || accept_replay_start {
                true
            } else {
                connected
            };
            owns = if event == OwnershipEvent::Disconnect || accept_replay_start {
                false
            } else if accept_state {
                server_owns
            } else if can_release {
                false
            } else {
                owns
            };
            observing_other = if event == OwnershipEvent::Disconnect || accept_replay_start {
                false
            } else if accept_state {
                !server_owns
            } else if can_release {
                true
            } else {
                observing_other
            };
            in_replay = if event == OwnershipEvent::Disconnect {
                false
            } else if accept_replay_start {
                true
            } else if accept_replay_end {
                false
            } else {
                in_replay
            };
            gen = if accept_state || accept_replay_start {
                incoming_gen
            } else {
                gen
            };
            sent_resize = can_resize;
            sent_takeover = can_takeover;
            sent_query_reply = can_query_reply;
            resizes_sent = if can_resize { resizes_sent + 1 } else { resizes_sent };
        }
        law exclusive_ownership("cannot simultaneously own and observe another owner") {
            !(owns && observing_other)
        }
        law owns_requires_connected("ownership requires a connected session") {
            owns => connected
        }
        law observing_requires_connected("observing requires a connected session") {
            observing_other => connected
        }
        law replay_requires_connected("replay only runs on a connected session") {
            in_replay => connected
        }
        law resize_implies_owns("a resize frame is only emitted by an owner") {
            sent_resize => owns
        }
        law resize_implies_not_observing("a resize frame is never emitted while observing another") {
            sent_resize => !observing_other
        }
        law resize_implies_not_replay("a resize frame is never emitted during replay") {
            sent_resize => !in_replay
        }
        law query_reply_implies_owns("query replies are only forwarded by an active non-replaying owner") {
            sent_query_reply => (owns && !in_replay)
        }
        law takeover_excludes_replay("explicit takeover is never emitted during replay or while already owning") {
            sent_takeover => (!in_replay && !owns)
        }
        step_law gen_monotonic("generation never decreases") {
            then { after.gen >= before.gen }
        }
        step_law stale_gen_preserves_gen("stale server generations never change gen") {
            when { (event == OwnershipEvent::ServerState || event == OwnershipEvent::ReplayStart) && incoming_gen < gen }
            then { after.gen == before.gen }
        }
        step_law stale_gen_preserves_owns("stale server generations never change ownership") {
            when { (event == OwnershipEvent::ServerState || event == OwnershipEvent::ReplayStart) && incoming_gen < gen }
            then { (after.owns && before.owns) || (!after.owns && !before.owns) }
        }
        step_law stale_gen_preserves_replay("stale server generations never change replay state") {
            when { (event == OwnershipEvent::ServerState || event == OwnershipEvent::ReplayStart) && incoming_gen < gen }
            then { (after.in_replay && before.in_replay) || (!after.in_replay && !before.in_replay) }
        }
        step_law never_resize_while_observing("an observing viewer never sends a resize") {
            when { event == OwnershipEvent::ViewportResize && (!owns || observing_other) }
            then { !after.sent_resize && after.resizes_sent == before.resizes_sent }
        }
        step_law replay_fences_resize("replay-in-progress never bounces size") {
            when { in_replay && event == OwnershipEvent::ViewportResize }
            then { !after.sent_resize && after.resizes_sent == before.resizes_sent }
        }
        step_law replay_fences_queries("replay-in-progress never emits query replies") {
            when { in_replay && event == OwnershipEvent::TerminalQueryReply }
            then { !after.sent_query_reply }
        }
        step_law explicit_takeover_only("takeover requires explicit UserTakeover while connected and non-owning") {
            then { after.sent_takeover => (event == OwnershipEvent::UserTakeover && before.connected && !before.in_replay && !before.owns) }
        }
        step_law disconnect_clears_state("disconnect clears ownership, replay, and outbound pulses") {
            when { event == OwnershipEvent::Disconnect }
            then { !after.connected && !after.owns && !after.observing_other && !after.in_replay && !after.sent_resize }
        }
    }
}

impl TerminalOwnership {
    pub fn fresh() -> Self {
        Self::new(TerminalOwnershipParams {}).expect("TerminalOwnership has no failing params")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdp_wired::prelude::*;

    #[test]
    fn terminal_ownership_proven_and_audited() {
        let t0 = std::time::Instant::now();
        let m = TerminalOwnership::machine();
        let laws = TerminalOwnership::laws();
        let steps = TerminalOwnership::step_laws();
        let v = prove_steps(&m, &laws, &steps);
        eprintln!("TerminalOwnership prove_steps: {:?} (proven={} checked={} assumes={})", t0.elapsed(), v.proven, v.checked, v.assumes.len());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        let t1 = std::time::Instant::now();
        let audit = audit_rule(&m, &laws, &steps, &mut Default::default());
        eprintln!("TerminalOwnership audit_rule: {:?} (clean={})", t1.elapsed(), audit.clean);
        assert!(audit.clean, "audit issues: {audit:?}");
    }

    #[test]
    fn broken_variant_resize_while_observing_is_refuted() {
        let mut m = TerminalOwnership::machine();
        // Bug: emit resize unconditionally whenever ViewportResize arrives, ignoring ownership/replay.
        m.step.state.as_mut().unwrap().insert(
            "sent_resize".into(),
            gdp_wired_ir::E::konst(1),
        );
        let v = prove_steps(&m, &TerminalOwnership::laws(), &TerminalOwnership::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_non_monotonic_gen_is_refuted() {
        let mut m = TerminalOwnership::machine();
        // Bug: accept any incoming_gen without checking incoming_gen >= gen.
        m.step.state.as_mut().unwrap().insert(
            "gen".into(),
            gdp_wired_ir::E::var("incoming_gen"),
        );
        let v = prove_steps(&m, &TerminalOwnership::laws(), &TerminalOwnership::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
}
