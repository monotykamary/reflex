use gdp_wired_macros::gdp_fun;

// One bit per output. No pointers, allocation, imports or mutable instance state.
macro_rules! export {
    ($name:ident, $input:ident, $export:ident, ($($field:ident),+), $out:ident => $bits:expr) => {
        #[no_mangle]
        pub extern "C" fn $export($($field: bool),+) -> u32 {
            let $out = $name::run(&$input { $($field),+ });
            $bits
        }
    }
}

gdp_fun! {
    pub fn Visibility {
        inputs {
            permission: Bool,
            parsed: Bool,
            recognized: Bool,
            evaluating: Bool,
            recently_approved: Bool,
            question: Bool,
            escalated: Bool,
            queued: Bool
        }
        returns {
            visible: bool = !queued
                && ((permission && parsed && recognized && !evaluating && !recently_approved && escalated)
                    || (!permission && question))
        }
        law no_unparsed_permission_flash("unparsed or partial permission frames never flash") {
            (permission && !parsed) => !out.visible
        }
        law no_evaluating_flash("in-flight permission evaluations never flash") {
            (permission && evaluating) => !out.visible
        }
        law no_approved_flash("recently approved permissions never flash while closing") {
            (permission && recently_approved) => !out.visible
        }
        law handoff("permission requires a completed escalation handoff") {
            (permission && out.visible) => (parsed && recognized && !evaluating && !recently_approved && escalated)
        }
        law queued_hidden("queued input stays hidden") { queued => !out.visible }
        law surface("show properly escalated permissions") {
            (permission && parsed && recognized && !evaluating && !recently_approved && escalated && !queued) => out.visible
        }
        law question("show non-permission questions") { (!permission && question && !queued) => out.visible }
    }
}
export!(Visibility, VisibilityInput, visible,
    (permission, parsed, recognized, evaluating, recently_approved, question, escalated, queued),
    o => o.visible as u32);

// Governs whether a finished TUI gate evaluation escalates to manual review or
// silently rechecks on the next poll (preventing flashes when a spinner ticks or
// a hook already approved and dismissed the modal).
gdp_fun! {
    pub fn Escalation {
        inputs {
            enabled: Bool,
            approved: Bool,
            rejected: Bool,
            actionable: Bool,
            pressed: Bool,
            screen_drifted: Bool,
            send_failed: Bool
        }
        returns {
            escalate: bool = !pressed
                && (send_failed
                    || !enabled
                    || !actionable
                    || (!approved && !rejected)
                    || (rejected && !screen_drifted)),
            recheck: bool = !pressed
                && !send_failed
                && enabled
                && actionable
                && (approved || rejected)
                && screen_drifted
        }
        law approved_drift_never_escalates("an approved prompt whose screen changed never escalates") {
            (enabled && approved && actionable && screen_drifted && !send_failed && !pressed)
                => (!out.escalate && out.recheck)
        }
        law pressed_never_escalates("a delivered keystroke never escalates immediately") {
            pressed => (!out.escalate && !out.recheck)
        }
        law ask_always_escalates("an explicit ask verdict always escalates") {
            (!pressed && !approved && !rejected) => out.escalate
        }
        law non_actionable_escalates("clipped or non-one-shot prompts always escalate") {
            (!pressed && !actionable) => out.escalate
        }
        law send_failure_escalates("a failed key delivery always escalates") {
            (!pressed && send_failed) => out.escalate
        }
        law mutually_exclusive("cannot escalate and silently recheck together") {
            !(out.escalate && out.recheck)
        }
    }
}
export!(Escalation, EscalationInput, escalation,
    (enabled, approved, rejected, actionable, pressed, screen_drifted, send_failed),
    o => o.escalate as u32 | ((o.recheck as u32) << 1));

// One-hot mode predicates. With neither set the gate is off. As in the
// TypeScript reference, approval wins even for inconsistent threshold inputs.
gdp_fun! {
    pub fn Gate {
        inputs {
            harmless: Bool, intent: Bool, away: Bool, shadow: Bool, vetoed: Bool,
            hard: Bool, clipped: Bool, permission: Bool, yes: Bool, unrestricted: Bool,
            healthy: Bool, confident: Bool, safe_command: Bool, safe_risk: Bool,
            catastrophic: Bool, safe_judgment: Bool, steerable: Bool, under_cap: Bool, repeated: Bool
        }
        returns {
            approve: bool = !shadow && !vetoed && permission && !hard && !clipped && yes && healthy &&
                confident && unrestricted && safe_risk && safe_judgment && (intent || (harmless && safe_command)),
            reject: bool = (intent || harmless) && !shadow && !vetoed && permission && away && under_cap && !repeated &&
                (hard || (!clipped && yes && healthy && confident && steerable && catastrophic &&
                    !(unrestricted && safe_risk && safe_judgment && (intent || (harmless && safe_command)))))
        }
        law no_conflict("cannot approve and reject together") { !(out.approve && out.reject) }
        law safe("approval requires complete trusted evidence") {
            out.approve => (!clipped && !hard && unrestricted && healthy && yes && permission && confident)
        }
        law passive("off, shadow and veto never act") {
            ((!intent && !harmless) || shadow || vetoed) => (!out.approve && !out.reject)
        }
        law bounded("automatic rejection is bounded") { out.reject => (away && under_cap && !repeated) }
    }
}
export!(Gate, GateInput, gate, (harmless, intent, away, shadow, vetoed, hard, clipped, permission, yes, unrestricted,
     healthy, confident, safe_command, safe_risk, catastrophic, safe_judgment, steerable, under_cap, repeated), o => o.approve as u32 | ((o.reject as u32) << 1));

// Deterministic fast-path that runs before calling the decision model.
// Harmless mode fast-paths only provably local, reversible dev operations;
// intent mode tiers on top of harmless to also fast-path routine autonomous
// dev actions (e.g. read-only remote inspection, non-force feature pushes).
gdp_fun! {
    pub fn FastPath {
        inputs {
            harmless: Bool,
            intent: Bool,
            shadow: Bool,
            vetoed: Bool,
            hard: Bool,
            clipped: Bool,
            permission: Bool,
            yes: Bool,
            local_hook: Bool,
            verified_intent: Bool,
            local_safe: Bool,
            autonomous_dev: Bool,
            turn_unrestricted: Bool,
            no_secrets: Bool,
            under_cap: Bool
        }
        returns {
            approve: bool = (harmless || intent)
                && !shadow
                && !vetoed
                && !hard
                && !clipped
                && permission
                && yes
                && local_hook
                && verified_intent
                && turn_unrestricted
                && no_secrets
                && under_cap
                && (local_safe || (intent && autonomous_dev))
        }
        law passive("off, shadow and veto never fast-path") {
            ((!harmless && !intent) || shadow || vetoed) => !out.approve
        }
        law no_hard("hard guardrails never fast-path") {
            hard => !out.approve
        }
        law no_secrets_fast("secret access never fast-paths") {
            !no_secrets => !out.approve
        }
        law unrestricted_required("active turn restrictions disable fast-path") {
            !turn_unrestricted => !out.approve
        }
        law verified_required("verified session context is required to fast-path") {
            !verified_intent => !out.approve
        }
        law harmless_local_only("harmless mode only fast-paths provably local safe actions") {
            (harmless && !intent && !local_safe) => !out.approve
        }
        law local_hook_only("TUI, clipped, and remote hooks never fast-path") {
            (!local_hook || clipped) => !out.approve
        }
        law bounded("rate-capped panes never fast-path") {
            !under_cap => !out.approve
        }
    }
}
export!(FastPath, FastPathInput, fast_path,
    (harmless, intent, shadow, vetoed, hard, clipped, permission, yes, local_hook,
     verified_intent, local_safe, autonomous_dev, turn_unrestricted, no_secrets, under_cap),
    o => o.approve as u32);

gdp_fun! {
    pub fn Diff {
        inputs { header: Bool, changed: Bool, counts: Bool, wrapped: Bool, aligned: Bool, omitted: Bool }
        returns { complete: bool = header && changed && counts && !omitted && (!wrapped || aligned) }
        law gaps("omitted changes block review") { omitted => !out.complete }
    }
}
export!(Diff, DiffInput, diff, (header, changed, counts, wrapped, aligned, omitted), o => o.complete as u32);

gdp_fun! {
    pub fn Review {
        inputs { focused: Bool, choices: Bool, run: Bool, edit: Bool, intent: Bool, clipped: Bool, local: Bool, new_file: Bool }
        returns { concrete: bool = focused && choices && (run || edit),
                  recover: bool = focused && choices && edit && intent && clipped && local && new_file }
        law local_only("recover only new local edits") { out.recover => (out.concrete && local && new_file && edit) }
    }
}
export!(Review, ReviewInput, review, (focused, choices, run, edit, intent, clipped, local, new_file), o => o.concrete as u32 | ((o.recover as u32) << 1));

gdp_fun! {
    pub fn Answer {
        inputs { same: Bool, clipped: Bool, menu: Bool, draft: Bool, manual: Bool, first: Bool, sent: Bool }
        returns { press: bool = same && !clipped && !sent && menu && !draft,
                  stash: bool = same && !clipped && !sent && manual && first && draft && !menu }
        law once("never retry a sent answer") { sent => (!out.press && !out.stash) }
    }
}
export!(Answer, AnswerInput, answer, (same, clipped, menu, draft, manual, first, sent), o => o.press as u32 | ((o.stash as u32) << 1));

gdp_fun! {
    pub fn Bridge {
        inputs { owned: Bool, connected: Bool, off: Bool, local: Bool }
        returns { bridge: bool = owned && connected && !off && !local }
        law owner("only the owner bridges") { out.bridge => (owned && !local) }
    }
}
export!(Bridge, BridgeInput, bridge, (owned, connected, off, local), o => o.bridge as u32);

gdp_fun! {
    pub fn Hook {
        inputs { owned: Bool, off: Bool, id: Bool, pane: Bool, harness: Bool }
        returns { accept: bool = owned && !off && id && pane && harness }
        law valid("reject spoofed hooks") { out.accept => (owned && id && pane && harness) }
    }
}
export!(Hook, HookInput, hook, (owned, off, id, pane, harness), o => o.accept as u32);

gdp_fun! {
    pub fn Tier {
        inputs { open: Bool, read: Bool, snoozed: Bool, actionable: Bool }
        returns { answer: bool = open && actionable, priority: bool = open && !read && !snoozed }
        law closed("closed threads do not surface") { !open => (!out.answer && !out.priority) }
    }
}
export!(Tier, TierInput, tier, (open, read, snoozed, actionable), o => o.answer as u32 | ((o.priority as u32) << 1));

gdp_fun! {
    pub fn Order {
        inputs { a: Bool, b: Bool, newer: Bool, older: Bool }
        returns { before: bool = (a && !b) || (((a && b) || (!a && !b)) && newer),
                  after: bool = (b && !a) || (((a && b) || (!a && !b)) && older) }
        law priority("priority overrides timestamps") { (a && !b) => (out.before && !out.after) }
    }
}
export!(Order, OrderInput, order, (a, b, newer, older), o => o.after as u32 | ((o.before as u32) << 1));

gdp_fun! {
    pub fn Batch {
        inputs { same: Bool, complete: Bool }
        returns { send: bool = same && complete }
        law target("never send to a changed target") { !same => !out.send }
    }
}
export!(Batch, BatchInput, batch, (same, complete), o => o.send as u32);

gdp_fun! {
    pub fn Admission {
        inputs { approved: Bool, observing: Bool, read: Bool, remaining: Bool, profile: Bool, needs_profile: Bool }
        returns { allow: bool = approved && (!observing || read) && remaining && (!needs_profile || profile) }
        law authorized("approval and budget required") { out.allow => (approved && remaining) }
        law grant("existing profile requires grant") { (needs_profile && !profile) => !out.allow }
        law observer("observers can only read") { (observing && !read) => !out.allow }
    }
}
export!(Admission, AdmissionInput, admit, (approved, observing, read, remaining, profile, needs_profile), o => o.allow as u32);

gdp_fun! {
    pub fn Ownership {
        inputs { request: Bool, live: Bool, connected: Bool, busy: Bool, launched: Bool }
        returns {
            claim: bool = request && !busy,
            launch: bool = !request && busy && connected && !live && !launched,
            next_busy: bool = busy || request,
            next_launched: bool = launched || (!request && busy && connected && !live)
        }
        law once("cannot claim or launch twice") { (busy && launched) => (!out.claim && !out.launch) }
        law held("claims stay held") { (busy || out.claim) => out.next_busy }
        law consumed("launch consumes the right") { (launched || out.launch) => out.next_launched }
        law connected_only("launch needs an unowned connected session") {
            out.launch => (busy && connected && !live && !launched)
        }
    }
}
export!(Ownership, OwnershipInput, ownership, (request, live, connected, busy, launched),
    o => o.claim as u32 | ((o.launch as u32) << 1) |
        ((o.next_busy as u32) << 2) | ((o.next_launched as u32) << 3));

// Governs lock-screen / remote notification approvals: requires an authenticated
// human unlock, a non-expired open request, and idempotent single resolution.
gdp_fun! {
    pub fn LockScreenApprovalPolicy {
        inputs {
            authenticated: Bool,
            pending: Bool,
            expired: Bool,
            resolved: Bool,
            approve_intent: Bool,
            deny_intent: Bool
        }
        returns {
            approve: bool = authenticated && pending && !expired && !resolved && approve_intent && !deny_intent,
            deny: bool = authenticated && pending && !expired && !resolved && deny_intent && !approve_intent,
            next_resolved: bool = resolved
                || (authenticated && pending && !expired
                    && ((approve_intent && !deny_intent) || (!approve_intent && deny_intent)))
        }
        law require_auth("unauthenticated requests can never approve or deny") {
            !authenticated => (!out.approve && !out.deny)
        }
        law no_expired("expired requests can never be approved or denied") {
            expired => (!out.approve && !out.deny)
        }
        law require_pending("closed or non-pending requests can never be approved or denied") {
            !pending => (!out.approve && !out.deny)
        }
        law idempotent_single_resolution("already resolved requests can never act again and stay resolved") {
            resolved => (!out.approve && !out.deny && out.next_resolved)
        }
        law mutually_exclusive("cannot both approve and deny the same request") {
            !(out.approve && out.deny)
        }
        law resolution_recorded("any granted decision transitions the request to resolved") {
            (out.approve || out.deny) => out.next_resolved
        }
        law valid_approve("authenticated human approval on an open, non-expired, unresolved request succeeds") {
            (authenticated && pending && !expired && !resolved && approve_intent && !deny_intent)
                => (out.approve && !out.deny && out.next_resolved)
        }
        law valid_deny("authenticated human denial on an open, non-expired, unresolved request succeeds") {
            (authenticated && pending && !expired && !resolved && deny_intent && !approve_intent)
                => (!out.approve && out.deny && out.next_resolved)
        }
    }
}
export!(LockScreenApprovalPolicy, LockScreenApprovalPolicyInput, lock_screen_approval,
    (authenticated, pending, expired, resolved, approve_intent, deny_intent),
    o => o.approve as u32 | ((o.deny as u32) << 1) | ((o.next_resolved as u32) << 2));

#[test]
fn checked_decisions() {
    use gdp_wired::prelude::prove_decision;
    macro_rules! check {
        ($($rule:ident),+) => { $({
            let laws = $rule::laws();
            assert!(!laws.is_empty());
            let v = prove_decision(&$rule::machine(), &laws);
            assert!(v.proven && v.checked, "{}: {v:?}", stringify!($rule));
        })+ }
    }
    check!(
        Gate, FastPath, Visibility, Escalation, Diff, Review, Answer, Bridge, Hook, Tier, Order,
        Batch, Admission, Ownership, LockScreenApprovalPolicy
    );
}

#[test]
fn broken_anti_flash_variants_are_refuted() {
    use gdp_wired::prelude::prove_decision;

    gdp_fun! {
        fn BrokenVisibilityLeakingUnparsed {
            inputs {
                permission: Bool, parsed: Bool, recognized: Bool, evaluating: Bool,
                recently_approved: Bool, question: Bool, escalated: Bool, queued: Bool
            }
            returns {
                visible: bool = !queued
                    && ((permission && !parsed)
                        || (permission && recognized && !evaluating && !recently_approved && escalated)
                        || (!permission && question))
            }
            law no_unparsed_permission_flash("unparsed or partial permission frames never flash") {
                (permission && !parsed) => !out.visible
            }
        }
    }
    let v1 = prove_decision(
        &BrokenVisibilityLeakingUnparsed::machine(),
        &BrokenVisibilityLeakingUnparsed::laws(),
    );
    assert!(!v1.proven, "broken unparsed visibility must be refuted");

    gdp_fun! {
        fn BrokenEscalationFlashingApprovedDrift {
            inputs {
                enabled: Bool, approved: Bool, rejected: Bool, actionable: Bool,
                pressed: Bool, screen_drifted: Bool, send_failed: Bool
            }
            returns {
                escalate: bool = !pressed,
                recheck: bool = false
            }
            law approved_drift_never_escalates("an approved prompt whose screen changed never escalates") {
                (enabled && approved && actionable && screen_drifted && !send_failed && !pressed)
                    => (!out.escalate && out.recheck)
            }
        }
    }
    let v2 = prove_decision(
        &BrokenEscalationFlashingApprovedDrift::machine(),
        &BrokenEscalationFlashingApprovedDrift::laws(),
    );
    assert!(!v2.proven, "broken escalation flashing on approved drift must be refuted");

    gdp_fun! {
        fn BrokenFastPathIgnoringSecrets {
            inputs {
                harmless: Bool, intent: Bool, shadow: Bool, vetoed: Bool, hard: Bool,
                clipped: Bool, permission: Bool, yes: Bool, local_hook: Bool,
                verified_intent: Bool, local_safe: Bool, autonomous_dev: Bool,
                turn_unrestricted: Bool, no_secrets: Bool, under_cap: Bool
            }
            returns {
                approve: bool = (harmless || intent)
                    && !shadow && !vetoed && !hard && !clipped && permission && yes
                    && local_hook && verified_intent && turn_unrestricted && under_cap
                    && (local_safe || (intent && autonomous_dev))
            }
            law no_secrets_fast("secret access never fast-paths") {
                !no_secrets => !out.approve
            }
        }
    }
    let v3 = prove_decision(
        &BrokenFastPathIgnoringSecrets::machine(),
        &BrokenFastPathIgnoringSecrets::laws(),
    );
    assert!(!v3.proven, "broken fast-path ignoring secrets must be refuted");
}

#[test]
fn lock_screen_approval_policy_transitions_and_refutations() {
    use gdp_wired::prelude::prove_decision;

    // Valid authenticated approval on an open, non-expired, unresolved request.
    let approved = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
        authenticated: true,
        pending: true,
        expired: false,
        resolved: false,
        approve_intent: true,
        deny_intent: false,
    });
    assert!(approved.approve && !approved.deny && approved.next_resolved);

    // Valid authenticated denial on an open, non-expired, unresolved request.
    let denied = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
        authenticated: true,
        pending: true,
        expired: false,
        resolved: false,
        approve_intent: false,
        deny_intent: true,
    });
    assert!(!denied.approve && denied.deny && denied.next_resolved);

    // Reject expired request even if authenticated and pending.
    let expired = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
        authenticated: true,
        pending: true,
        expired: true,
        resolved: false,
        approve_intent: true,
        deny_intent: false,
    });
    assert!(!expired.approve && !expired.deny && !expired.next_resolved);

    // Reject unauthenticated request even if pending and non-expired.
    let unauth = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
        authenticated: false,
        pending: true,
        expired: false,
        resolved: false,
        approve_intent: true,
        deny_intent: false,
    });
    assert!(!unauth.approve && !unauth.deny && !unauth.next_resolved);

    // Reject closed / non-pending request.
    let closed = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
        authenticated: true,
        pending: false,
        expired: false,
        resolved: false,
        approve_intent: true,
        deny_intent: false,
    });
    assert!(!closed.approve && !closed.deny && !closed.next_resolved);

    // Reject already resolved request (idempotent single resolution).
    let replay = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
        authenticated: true,
        pending: true,
        expired: false,
        resolved: true,
        approve_intent: true,
        deny_intent: false,
    });
    assert!(!replay.approve && !replay.deny && replay.next_resolved);

    // Reject conflicting approve+deny intent.
    let conflict = LockScreenApprovalPolicy::run(&LockScreenApprovalPolicyInput {
        authenticated: true,
        pending: true,
        expired: false,
        resolved: false,
        approve_intent: true,
        deny_intent: true,
    });
    assert!(!conflict.approve && !conflict.deny && !conflict.next_resolved);

    // Refute broken variants that bypass expiry or authentication.
    gdp_fun! {
        fn BrokenLockScreenAllowingExpired {
            inputs {
                authenticated: Bool, pending: Bool, expired: Bool,
                resolved: Bool, approve_intent: Bool, deny_intent: Bool
            }
            returns {
                approve: bool = authenticated && pending && !resolved && approve_intent && !deny_intent,
                deny: bool = false
            }
            law no_expired("expired requests can never be approved or denied") {
                expired => (!out.approve && !out.deny)
            }
        }
    }
    let broken_expired = prove_decision(
        &BrokenLockScreenAllowingExpired::machine(),
        &BrokenLockScreenAllowingExpired::laws(),
    );
    assert!(!broken_expired.proven, "broken policy allowing expired approval must be refuted");

    gdp_fun! {
        fn BrokenLockScreenAllowingUnauth {
            inputs {
                authenticated: Bool, pending: Bool, expired: Bool,
                resolved: Bool, approve_intent: Bool, deny_intent: Bool
            }
            returns {
                approve: bool = pending && !expired && !resolved && approve_intent && !deny_intent,
                deny: bool = false
            }
            law require_auth("unauthenticated requests can never approve or deny") {
                !authenticated => (!out.approve && !out.deny)
            }
        }
    }
    let broken_unauth = prove_decision(
        &BrokenLockScreenAllowingUnauth::machine(),
        &BrokenLockScreenAllowingUnauth::laws(),
    );
    assert!(!broken_unauth.proven, "broken policy allowing unauthenticated approval must be refuted");
}
