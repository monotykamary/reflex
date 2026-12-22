//! Feed & Inbox formal laws:
//! - `FeedPriority` (`gdp_fun!`): Unread/actionable visibility & priority rules.
//! - `FeedOrder` (`gdp_fun!`): Strict priority-over-timestamp ordering decision.
//! - `FeedThreadLaw` (`gdp_rule!`): Snooze/dismiss idempotency and monotonic thread reply ordering.

use gdp_wired_macros::{gdp_fun, gdp_rule, GdpChoice};

gdp_fun! {
    pub fn FeedPriority {
        inputs {
            open: Bool,
            read: Bool,
            snoozed: Bool,
            dismissed: Bool,
            actionable: Bool,
            urgent: Bool
        }
        returns {
            visible: bool = open && !dismissed && !snoozed,
            needs_answer: bool = open && !dismissed && actionable,
            high_priority: bool = open && !dismissed && !snoozed && (!read || actionable || urgent)
        }
        law dismissed_hidden("dismissed threads never surface or request answers") {
            dismissed => (!out.visible && !out.needs_answer && !out.high_priority)
        }
        law closed_hidden("closed threads never surface or request answers") {
            !open => (!out.visible && !out.needs_answer && !out.high_priority)
        }
        law snoozed_hidden("snoozed threads stay hidden from active priority") {
            snoozed => (!out.visible && !out.high_priority)
        }
        law unread_open_prioritized("open unread non-snoozed threads are prioritized") {
            (open && !dismissed && !snoozed && !read) => out.high_priority
        }
        law actionable_needs_answer("open actionable non-dismissed threads flag needs_answer") {
            (open && !dismissed && actionable) => out.needs_answer
        }
        law priority_requires_visible("high-priority items are always visible") {
            out.high_priority => out.visible
        }
    }
}

gdp_fun! {
    pub fn FeedOrder {
        inputs {
            a_actionable: Bool,
            b_actionable: Bool,
            a_priority: Bool,
            b_priority: Bool,
            a_newer: Bool,
            a_older: Bool
        }
        assume {
            !(a_newer && a_older);
        }
        returns {
            before: bool = (a_actionable && !b_actionable)
                || (((a_actionable && b_actionable) || (!a_actionable && !b_actionable)) && a_priority && !b_priority)
                || (((a_actionable && b_actionable) || (!a_actionable && !b_actionable)) && ((a_priority && b_priority) || (!a_priority && !b_priority)) && a_newer),
            after: bool = (b_actionable && !a_actionable)
                || (((a_actionable && b_actionable) || (!a_actionable && !b_actionable)) && b_priority && !a_priority)
                || (((a_actionable && b_actionable) || (!a_actionable && !b_actionable)) && ((a_priority && b_priority) || (!a_priority && !b_priority)) && a_older)
        }
        law antisymmetric("no item is simultaneously before and after another") {
            !(out.before && out.after)
        }
        law actionable_first("actionable threads always outrank passive ones") {
            (a_actionable && !b_actionable) => (out.before && !out.after)
        }
        law priority_breaks_tie("priority outranks non-priority within the same actionability tier") {
            (((a_actionable && b_actionable) || (!a_actionable && !b_actionable)) && a_priority && !b_priority) => (out.before && !out.after)
        }
        law newer_breaks_equal_tier("newer timestamp wins within equal tiers") {
            (((a_actionable && b_actionable) || (!a_actionable && !b_actionable)) && ((a_priority && b_priority) || (!a_priority && !b_priority)) && a_newer) => (out.before && !out.after)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum FeedEvent {
    ReceivePost = 0,
    MarkRead = 1,
    Snooze = 2,
    Unsnooze = 3,
    Dismiss = 4,
    Resolve = 5,
    AppendReply = 6,
    Reopen = 7,
}

gdp_rule! {
    pub rule FeedThreadLaw {
        inputs {
            event: FeedEvent,
            now_ms: Nat,
            snooze_until_ms: Nat,
            reply_at_ms: Nat,
            reply_from_user: Bool,
            actionable: Bool
        }
        state {
            open: Bool = true,
            read: Bool = false,
            dismissed: Bool = false,
            snoozed_until: Nat = 0,
            actionable_flag: Bool = false,
            reply_count: Nat = 0,
            last_reply_at: Nat = 0,
            dismiss_count: Nat = 0,
            reply_accepted: Bool = false
        }
        flags {
            can_snooze = event == FeedEvent::Snooze
                && open
                && !dismissed
                && snooze_until_ms > now_ms;
            can_dismiss = event == FeedEvent::Dismiss && !dismissed;
            can_resolve = event == FeedEvent::Resolve && open && !dismissed;
            can_reply = event == FeedEvent::AppendReply
                && !dismissed
                && reply_at_ms >= last_reply_at;
            do_receive = event == FeedEvent::ReceivePost;
            do_reopen = event == FeedEvent::Reopen;
        }
        step {
            open = if do_receive || do_reopen {
                true
            } else if can_dismiss || can_resolve {
                false
            } else {
                open
            };
            dismissed = if can_dismiss {
                true
            } else if do_receive || do_reopen {
                false
            } else {
                dismissed
            };
            dismiss_count = if can_dismiss {
                dismiss_count + 1
            } else if do_receive || do_reopen {
                0
            } else {
                dismiss_count
            };
            snoozed_until = if can_snooze {
                max(snoozed_until, snooze_until_ms)
            } else if event == FeedEvent::Unsnooze || can_dismiss || can_resolve || do_receive || do_reopen {
                0
            } else {
                snoozed_until
            };
            read = if event == FeedEvent::MarkRead {
                true
            } else if do_receive || (can_reply && !reply_from_user) {
                false
            } else {
                read
            };
            actionable_flag = if do_receive {
                actionable
            } else if can_dismiss || can_resolve {
                false
            } else {
                actionable_flag
            };
            reply_count = if can_reply {
                reply_count + 1
            } else {
                reply_count
            };
            last_reply_at = if can_reply {
                reply_at_ms
            } else {
                last_reply_at
            };
            reply_accepted = can_reply;
        }
        law dismissed_is_closed("a dismissed thread is closed") {
            dismissed => !open
        }
        law dismissed_clears_snooze("a dismissed thread clears snooze") {
            dismissed => (snoozed_until == 0)
        }
        law dismissed_not_actionable("a dismissed thread is non-actionable") {
            dismissed => !actionable_flag
        }
        law dismiss_idempotent_count("dismiss transition executes at most once per open lifecycle") {
            dismiss_count <= 1
        }
        law dismiss_count_one("dismissed thread has dismiss_count == 1") {
            dismissed => (dismiss_count == 1)
        }
        law dismiss_count_zero("non-dismissed thread has dismiss_count == 0") {
            !dismissed => (dismiss_count == 0)
        }
        law closed_not_actionable("closed threads are never actionable") {
            !open => !actionable_flag
        }
        step_law reply_timestamps_monotonic("accepted thread reply timestamps never move backward") {
            then { after.last_reply_at >= before.last_reply_at }
        }
        step_law reply_count_monotonic("reply count never decreases") {
            then { after.reply_count >= before.reply_count }
        }
        step_law out_of_order_reply_rejected("stale out-of-order replies are rejected without mutating thread order") {
            when { event == FeedEvent::AppendReply && reply_at_ms < last_reply_at }
            then { !after.reply_accepted && after.reply_count == before.reply_count && after.last_reply_at == before.last_reply_at }
        }
        step_law dismiss_idempotent("repeated Dismiss on an already dismissed thread is an exact no-op") {
            when { dismissed && event == FeedEvent::Dismiss }
            then { after.dismissed && after.dismiss_count == before.dismiss_count && !after.open }
        }
        step_law snooze_idempotent_same_deadline("repeating Snooze with the same or earlier deadline is idempotent") {
            when { event == FeedEvent::Snooze && open && !dismissed && snooze_until_ms > now_ms && snooze_until_ms <= snoozed_until }
            then { after.snoozed_until == before.snoozed_until }
        }
        step_law snooze_never_shortens("Snooze never shortens an existing snooze deadline") {
            when { event == FeedEvent::Snooze }
            then { after.snoozed_until >= before.snoozed_until }
        }
        step_law agent_reply_marks_unread("a new non-user reply marks the thread unread") {
            when { flag::can_reply && !reply_from_user }
            then { !after.read }
        }
    }
}

impl FeedThreadLaw {
    pub fn fresh() -> Self {
        Self::new(FeedThreadLawParams {}).expect("FeedThreadLaw has no failing params")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdp_wired::prelude::*;

    #[test]
    fn feed_inbox_laws_proven_and_audited() {
        let t0 = std::time::Instant::now();
        let p = prove_decision(&FeedPriority::machine(), &FeedPriority::laws());
        assert!(p.proven && p.checked && p.assumes.is_empty(), "{p:?}");

        let o = prove_decision(&FeedOrder::machine(), &FeedOrder::laws());
        assert!(o.proven && o.checked && o.assumes.is_empty(), "{o:?}");
        eprintln!("FeedPriority + FeedOrder prove_decision: {:?}", t0.elapsed());

        let t1 = std::time::Instant::now();
        let m = FeedThreadLaw::machine();
        let laws = FeedThreadLaw::laws();
        let steps = FeedThreadLaw::step_laws();
        let v = prove_steps(&m, &laws, &steps);
        eprintln!("FeedThreadLaw prove_steps: {:?} (proven={} checked={} assumes={})", t1.elapsed(), v.proven, v.checked, v.assumes.len());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");

        let t2 = std::time::Instant::now();
        let audit = audit_rule(&m, &laws, &steps, &mut Default::default());
        eprintln!("FeedThreadLaw audit_rule: {:?} (clean={})", t2.elapsed(), audit.clean);
        assert!(audit.clean, "audit issues: {audit:?}");
    }

    #[test]
    fn broken_variant_duplicate_dismiss_is_refuted() {
        let mut m = FeedThreadLaw::machine();
        // Bug: increment dismiss_count on every step without guarding !dismissed.
        m.step.state.as_mut().unwrap().insert(
            "dismiss_count".into(),
            gdp_wired_ir::E::add(gdp_wired_ir::E::var("dismiss_count"), gdp_wired_ir::E::konst(1)),
        );
        let v = prove_steps(&m, &FeedThreadLaw::laws(), &FeedThreadLaw::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_out_of_order_reply_is_refuted() {
        let mut m = FeedThreadLaw::machine();
        // Bug: overwrite last_reply_at unconditionally with reply_at_ms.
        m.step.state.as_mut().unwrap().insert(
            "last_reply_at".into(),
            gdp_wired_ir::E::var("reply_at_ms"),
        );
        let v = prove_steps(&m, &FeedThreadLaw::laws(), &FeedThreadLaw::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
}
