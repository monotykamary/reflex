//! Connection lifecycle state machine for `/ws/state` and `/ws/term`.
//!
//! Guarantees:
//! - Never two live sockets per pane/stream (`live_sockets <= 1`, exclusive with `connecting`).
//! - Monotonic reconnect epoch fencing (`epoch` never decreases; stale `SocketOpened`,
//!   `SocketClosed`, and `BackoffTimerFired` events are rejected).
//! - Bounded exponential backoff (`backoff_ms <= max_backoff_ms`, reset to `base_backoff_ms` on open).
//! - Strict origin & token binding (`(live_sockets == 1 || connecting) => bound_auth`).
//! - Credential rotation immediately fences the epoch and tears down stale bindings.
//! - Permanent user close is terminal and holds zero live or connecting sockets.

use gdp_wired_macros::{gdp_rule, GdpChoice};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum ConnEvent {
    ConnectStart = 0,
    SocketOpened = 1,
    SocketClosed = 2,
    BackoffTimerFired = 3,
    CredentialsRotated = 4,
    UserClose = 5,
}

gdp_rule! {
    pub rule ConnectionLifecycle {
        params {
            base_backoff_ms: Nat,
            max_backoff_ms: Nat
        }
        pre {
            base_backoff_ms >= 100
            && max_backoff_ms >= base_backoff_ms
            && max_backoff_ms <= 60000
        }
        inputs {
            event: ConnEvent,
            event_epoch: Nat,
            has_token: Bool,
            origin_valid: Bool
        }
        state {
            epoch: Nat = 0,
            live_sockets: Nat = 0,
            connecting: Bool = false,
            closed_permanently: Bool = false,
            backoff_ms: Nat = 0,
            attempts: Nat = 0,
            bound_auth: Bool = false,
            accepted_event: Bool = false
        }
        flags {
            creds_ok = has_token && origin_valid;
            can_dial = event == ConnEvent::ConnectStart
                && !closed_permanently
                && live_sockets == 0
                && !connecting
                && creds_ok;
            can_retry = event == ConnEvent::BackoffTimerFired
                && !closed_permanently
                && live_sockets == 0
                && !connecting
                && epoch > 0
                && event_epoch == epoch
                && creds_ok;
            can_open = event == ConnEvent::SocketOpened
                && !closed_permanently
                && connecting
                && live_sockets == 0
                && event_epoch == epoch
                && bound_auth;
            can_close = event == ConnEvent::SocketClosed
                && !closed_permanently
                && (live_sockets == 1 || connecting)
                && event_epoch == epoch;
            can_rotate = event == ConnEvent::CredentialsRotated && !closed_permanently;
            do_shutdown = event == ConnEvent::UserClose && !closed_permanently;
        }
        step {
            epoch = if can_dial || can_retry || can_rotate || do_shutdown {
                epoch + 1
            } else {
                epoch
            };
            live_sockets = if can_open {
                1
            } else if can_close || can_rotate || do_shutdown {
                0
            } else {
                live_sockets
            };
            connecting = if can_dial || can_retry {
                true
            } else if can_open || can_close || can_rotate || do_shutdown {
                false
            } else {
                connecting
            };
            closed_permanently = if do_shutdown {
                true
            } else {
                closed_permanently
            };
            backoff_ms = if can_open {
                base_backoff_ms
            } else if can_close {
                min(max_backoff_ms, if backoff_ms == 0 { base_backoff_ms } else { backoff_ms + backoff_ms })
            } else if can_rotate || do_shutdown {
                0
            } else {
                backoff_ms
            };
            attempts = if can_open || can_rotate || do_shutdown {
                0
            } else if can_close {
                attempts + 1
            } else {
                attempts
            };
            bound_auth = if can_dial || can_retry {
                true
            } else if can_close || can_rotate || do_shutdown {
                false
            } else {
                bound_auth
            };
            accepted_event = can_dial || can_retry || can_open || can_close || can_rotate || do_shutdown;
        }
        law at_most_one_live_socket("never two live sockets per pane or stream") {
            live_sockets <= 1
        }
        law live_and_connecting_exclusive("a socket is never simultaneously connecting and live") {
            !(live_sockets == 1 && connecting)
        }
        law active_requires_auth("every live or connecting socket has bound origin and token") {
            (live_sockets == 1 || connecting) => bound_auth
        }
        law active_requires_epoch("every live or connecting socket carries a positive epoch") {
            (live_sockets == 1 || connecting) => (epoch > 0)
        }
        law backoff_bounded("exponential backoff stays within [0 | base_backoff_ms..=max_backoff_ms]") {
            backoff_ms == 0 || (backoff_ms >= base_backoff_ms && backoff_ms <= max_backoff_ms)
        }
        law closed_no_live("permanently closed lifecycle holds zero live sockets") {
            closed_permanently => (live_sockets == 0)
        }
        law closed_not_connecting("permanently closed lifecycle is never connecting") {
            closed_permanently => !connecting
        }
        law closed_no_auth("permanently closed lifecycle clears auth binding") {
            closed_permanently => !bound_auth
        }
        step_law epoch_monotonic("reconnect epoch never decreases") {
            then { after.epoch >= before.epoch }
        }
        step_law stale_open_rejected("stale SocketOpened from an older epoch is rejected") {
            when { event == ConnEvent::SocketOpened && event_epoch != epoch }
            then { after.live_sockets == before.live_sockets && !after.accepted_event }
        }
        step_law stale_close_ignored("stale SocketClosed from an older epoch cannot tear down the current socket") {
            when { event == ConnEvent::SocketClosed && event_epoch != epoch }
            then { after.live_sockets == before.live_sockets && !after.accepted_event }
        }
        step_law auth_required_to_dial("dialing or retrying without valid token and origin is refused") {
            when { (event == ConnEvent::ConnectStart || event == ConnEvent::BackoffTimerFired) && (!has_token || !origin_valid) }
            then { after.live_sockets == before.live_sockets && !after.accepted_event }
        }
        step_law no_second_socket_while_live("dial/open/retry while already live never spawns a second socket") {
            when { live_sockets == 1 && (event == ConnEvent::ConnectStart || event == ConnEvent::SocketOpened || event == ConnEvent::BackoffTimerFired) }
            then { after.live_sockets == 1 && !after.connecting && !after.accepted_event }
        }
        step_law open_resets_backoff("successful open resets backoff to base and clears attempt counter") {
            when { flag::can_open }
            then { after.live_sockets == 1 && after.backoff_ms == base_backoff_ms && after.attempts == 0 }
        }
        step_law close_bounds_backoff("disconnect updates backoff within [base_backoff_ms..=max_backoff_ms]") {
            when { flag::can_close }
            then { after.live_sockets == 0 && after.backoff_ms >= base_backoff_ms && after.backoff_ms <= max_backoff_ms }
        }
        step_law rotate_fences_epoch("credential rotation advances epoch and drops old socket") {
            when { flag::can_rotate }
            then { after.epoch == before.epoch + 1 && after.live_sockets == 0 && !after.connecting && !after.bound_auth }
        }
        step_law shutdown_terminal("once permanently closed, no further socket can open") {
            when { closed_permanently }
            then { after.closed_permanently && after.live_sockets == 0 && !after.connecting && !after.accepted_event }
        }
    }
}

impl ConnectionLifecycle {
    pub fn default_client() -> Self {
        Self::new(ConnectionLifecycleParams {
            base_backoff_ms: 500,
            max_backoff_ms: 5000,
        })
        .expect("default backoff params satisfy precondition")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdp_wired::prelude::*;

    #[test]
    fn connection_lifecycle_proven_and_audited() {
        let t0 = std::time::Instant::now();
        let m = ConnectionLifecycle::machine();
        let laws = ConnectionLifecycle::laws();
        let steps = ConnectionLifecycle::step_laws();
        let v = prove_steps(&m, &laws, &steps);
        eprintln!("ConnectionLifecycle prove_steps: {:?} (proven={} checked={} assumes={})", t0.elapsed(), v.proven, v.checked, v.assumes.len());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        let t1 = std::time::Instant::now();
        let audit = audit_rule(&m, &laws, &steps, &mut Default::default());
        eprintln!("ConnectionLifecycle audit_rule: {:?} (clean={})", t1.elapsed(), audit.clean);
        assert!(audit.clean, "audit issues: {audit:?}");
    }

    #[test]
    fn broken_variant_double_socket_is_refuted() {
        let mut m = ConnectionLifecycle::machine();
        // Bug: increment live_sockets without checking live_sockets == 0.
        m.step.state.as_mut().unwrap().insert(
            "live_sockets".into(),
            gdp_wired_ir::E::add(gdp_wired_ir::E::var("live_sockets"), gdp_wired_ir::E::konst(1)),
        );
        let v = prove_steps(&m, &ConnectionLifecycle::laws(), &ConnectionLifecycle::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_unbounded_backoff_is_refuted() {
        let mut m = ConnectionLifecycle::machine();
        // Bug: double backoff without clamping at max_backoff_ms.
        m.step.state.as_mut().unwrap().insert(
            "backoff_ms".into(),
            gdp_wired_ir::E::add(
                gdp_wired_ir::E::add(gdp_wired_ir::E::var("backoff_ms"), gdp_wired_ir::E::var("max_backoff_ms")),
                gdp_wired_ir::E::konst(1),
            ),
        );
        let v = prove_steps(&m, &ConnectionLifecycle::laws(), &ConnectionLifecycle::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
}
