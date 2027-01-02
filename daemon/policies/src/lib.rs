use gdp_wired_macros::{gdp_fun, gdp_rule};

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

// Routes a machine-side voice or desktop command utterance across the 3-tier
// execution ladder: deterministic Tier-0 local fast-path, Tier-1 decision-model
// CUA loop (jev-fabric + cua-driver live), or Tier-2 Reflex coding agent.
gdp_fun! {
    pub fn VoiceRoutePolicy {
        inputs {
            enabled: Bool,
            addressed: Bool,
            side_chatter: Bool,
            stop_word: Bool,
            tier0_match: Bool,
            needs_generation: Bool,
            decision_healthy: Bool,
            desktop_allowed: Bool
        }
        returns {
            abort: bool = stop_word,
            tier0: bool = enabled && addressed && !side_chatter && !stop_word && desktop_allowed && tier0_match,
            tier1: bool = enabled && addressed && !side_chatter && !stop_word && desktop_allowed && !tier0_match && !needs_generation && decision_healthy,
            tier2: bool = enabled && addressed && !side_chatter && !stop_word && !tier0_match && (needs_generation || !decision_healthy || !desktop_allowed)
        }
        law stop_always_aborts("a spoken stop word always aborts and never dispatches a tier") {
            stop_word => (out.abort && !out.tier0 && !out.tier1 && !out.tier2)
        }
        law mutually_exclusive("at most one route fires") {
            !(out.abort && (out.tier0 || out.tier1 || out.tier2))
                && !(out.tier0 && (out.tier1 || out.tier2))
                && !(out.tier1 && out.tier2)
        }
        law side_chatter_ignored("side chatter never dispatches work") {
            (!stop_word && side_chatter) => (!out.tier0 && !out.tier1 && !out.tier2)
        }
        law disabled_silent("disabled voice never dispatches work") {
            (!stop_word && !enabled) => (!out.tier0 && !out.tier1 && !out.tier2)
        }
        law desktop_required("tier0 and tier1 GUI actions require desktop permission") {
            (out.tier0 || out.tier1) => desktop_allowed
        }
        law generation_escalates("open-ended generation always escalates to a Reflex agent") {
            (enabled && addressed && !side_chatter && !stop_word && !tier0_match && needs_generation) => out.tier2
        }
    }
}
export!(VoiceRoutePolicy, VoiceRoutePolicyInput, voice_route,
    (enabled, addressed, side_chatter, stop_word, tier0_match, needs_generation, decision_healthy, desktop_allowed),
    o => o.abort as u32 | ((o.tier0 as u32) << 1) | ((o.tier1 as u32) << 2) | ((o.tier2 as u32) << 3));

// Governs Benson-style mid-sentence speculative EarlyOpen (pre-launching or
// focusing a mentioned app/site before the human finishes speaking).
gdp_fun! {
    pub fn SpeculativePrewarmPolicy {
        inputs {
            enabled: Bool,
            speculative_enabled: Bool,
            addressed: Bool,
            desktop_allowed: Bool,
            privacy_blocked: Bool,
            has_mention: Bool,
            decision_confirmed: Bool,
            under_budget: Bool,
            already_front: Bool,
            destructive_hint: Bool
        }
        returns {
            prewarm: bool = enabled
                && speculative_enabled
                && addressed
                && desktop_allowed
                && !privacy_blocked
                && has_mention
                && decision_confirmed
                && under_budget
                && !already_front
                && !destructive_hint
        }
        law respects_privacy("privacy-blocked targets are never speculatively prewarmed") {
            privacy_blocked => !out.prewarm
        }
        law never_destructive("destructive hints never trigger speculative prewarm") {
            destructive_hint => !out.prewarm
        }
        law requires_confirmation("prewarm requires explicit setting, desktop permission, budget, and confirmation") {
            out.prewarm => (enabled && speculative_enabled && desktop_allowed && decision_confirmed && under_budget)
        }
        law no_redundant("already frontmost targets are not redundantly prewarmed") {
            already_front => !out.prewarm
        }
    }
}
export!(SpeculativePrewarmPolicy, SpeculativePrewarmPolicyInput, speculative_prewarm,
    (enabled, speculative_enabled, addressed, desktop_allowed, privacy_blocked, has_mention, decision_confirmed, under_budget, already_front, destructive_hint),
    o => o.prewarm as u32);

// Per-tick safety, anti-death-loop & escalation gate for the Tier-1 jev-fabric +
// cua-driver live long-horizon loop. Decision confidence can narrow or ask, never
// override risk, privacy, or proven cycle/stall breakers.
gdp_fun! {
    pub fn CuaLoopGuard {
        inputs {
            active: Bool,
            cancelled: Bool,
            privacy_blocked: Bool,
            under_step_budget: Bool,
            under_token_budget: Bool,
            view_fresh: Bool,
            goal_done: Bool,
            confident: Bool,
            risk_high: Bool,
            needs_generation: Bool,
            repeat_stuck: Bool,
            cycle_stuck: Bool,
            all_candidates_banned: Bool
        }
        returns {
            complete: bool = active && !cancelled && goal_done,
            act: bool = active && !cancelled && !privacy_blocked && under_step_budget && under_token_budget
                && view_fresh && !goal_done && confident && !risk_high && !needs_generation
                && !repeat_stuck && !cycle_stuck && !all_candidates_banned,
            handoff_human: bool = active && !cancelled && !goal_done && (privacy_blocked || risk_high),
            escalate_agent: bool = active && !cancelled && !goal_done && !privacy_blocked && !risk_high
                && (needs_generation || repeat_stuck || cycle_stuck || all_candidates_banned
                    || !confident || !under_step_budget || !under_token_budget),
            reobserve: bool = active && !cancelled && !goal_done && !privacy_blocked && !risk_high
                && !needs_generation && !repeat_stuck && !cycle_stuck && !all_candidates_banned
                && confident && under_step_budget && under_token_budget && !view_fresh
        }
        law cancelled_halts("inactive or cancelled loops emit no action or escalation") {
            (!active || cancelled) => (!out.complete && !out.act && !out.handoff_human && !out.escalate_agent && !out.reobserve)
        }
        law risk_never_acts("high risk or privacy-blocked screens never act automatically") {
            (risk_high || privacy_blocked) => !out.act
        }
        law confidence_never_overrides_risk("high confidence never overrides risk or privacy block") {
            (active && !cancelled && !goal_done && confident && (risk_high || privacy_blocked)) => out.handoff_human
        }
        law budget_enforced("exhausted step or token budget never acts") {
            (!under_step_budget || !under_token_budget) => !out.act
        }
        law death_loop_blocked("stuck, cyclic, or dead-end states never act and always escalate") {
            (active && !cancelled && !goal_done && !privacy_blocked && !risk_high
                && (repeat_stuck || cycle_stuck || all_candidates_banned))
                => (!out.act && out.escalate_agent)
        }
        law fresh_view_required("acting requires a fresh monotonic view, confidence, and non-stuck state") {
            out.act => (view_fresh && confident && !repeat_stuck && !cycle_stuck && !all_candidates_banned && !needs_generation)
        }
        law mutually_exclusive("at most one loop transition fires per tick") {
            !(out.complete && (out.act || out.handoff_human || out.escalate_agent || out.reobserve))
                && !(out.act && (out.handoff_human || out.escalate_agent || out.reobserve))
                && !(out.handoff_human && (out.escalate_agent || out.reobserve))
                && !(out.escalate_agent && out.reobserve)
        }
    }
}
export!(CuaLoopGuard, CuaLoopGuardInput, cua_loop_guard,
    (active, cancelled, privacy_blocked, under_step_budget, under_token_budget, view_fresh, goal_done, confident, risk_high, needs_generation, repeat_stuck, cycle_stuck, all_candidates_banned),
    o => o.complete as u32 | ((o.act as u32) << 1) | ((o.handoff_human as u32) << 2) | ((o.escalate_agent as u32) << 3) | ((o.reobserve as u32) << 4));

// Schema-inspired batch commit & surprise detector: prevents premature fast-finish
// whenever a planned batch was truncated, failed mid-way, or observed a surprise.
gdp_fun! {
    pub fn CuaBatchCommit {
        inputs {
            executed_ok: Bool,
            all_batch_completed: Bool,
            batch_truncated: Bool,
            surprise_observed: Bool,
            high_done_prob: Bool
        }
        returns {
            fast_finish: bool = executed_ok && all_batch_completed && !batch_truncated && !surprise_observed && high_done_prob,
            void_plan_and_reobserve: bool = !executed_ok || !all_batch_completed || surprise_observed
        }
        law truncated_never_fast_finishes("a confidence-truncated batch never fast-finishes") {
            batch_truncated => !out.fast_finish
        }
        law surprise_always_voids("any surprise voids the current plan and prevents fast-finish") {
            surprise_observed => (!out.fast_finish && out.void_plan_and_reobserve)
        }
        law incomplete_never_fast_finishes("a partially executed or failed batch never fast-finishes") {
            (!executed_ok || !all_batch_completed) => (!out.fast_finish && out.void_plan_and_reobserve)
        }
        law mutually_exclusive("cannot both fast-finish and void the plan") {
            !(out.fast_finish && out.void_plan_and_reobserve)
        }
    }
}
export!(CuaBatchCommit, CuaBatchCommitInput, cua_batch_commit,
    (executed_ok, all_batch_completed, batch_truncated, surprise_observed, high_done_prob),
    o => o.fast_finish as u32 | ((o.void_plan_and_reobserve as u32) << 1));

// Stateful fuel + unchanged-screen + state-cycle loop-breaker for Tier-1 CUA loops.
gdp_rule! {
    pub rule CuaLoopFuel {
        params { max_steps: Nat, max_unchanged: Nat, max_cycles: Nat }
        inputs { act: Bool, screen_changed: Bool, revisited_state: Bool, halted: Bool }
        state {
            steps: Nat = 0,
            unchanged: Nat = 0,
            cycles: Nat = 0,
            stopped: Bool = false
        }
        flags {
            can_step = !stopped && !halted && act
                && steps < max_steps
                && unchanged < max_unchanged
                && cycles < max_cycles;
            stalled_now = can_step && !screen_changed && unchanged + 1 >= max_unchanged;
            cycled_now = can_step && revisited_state && cycles + 1 >= max_cycles;
            spent_now = can_step && steps + 1 >= max_steps;
        }
        step {
            steps = if can_step { steps + 1 } else { steps };
            unchanged = if can_step {
                if screen_changed { 0 } else { unchanged + 1 }
            } else {
                unchanged
            };
            cycles = if can_step {
                if revisited_state { cycles + 1 } else { cycles }
            } else {
                cycles
            };
            stopped = if halted || stalled_now || cycled_now || spent_now { true } else { stopped };
        }
        law steps_bounded("loop never executes past max_steps") {
            steps <= max_steps
        }
        law unchanged_bounded("consecutive unchanged ticks never exceed max_unchanged") {
            unchanged <= max_unchanged
        }
        law cycles_bounded("revisited-state cycles never exceed max_cycles") {
            cycles <= max_cycles
        }
        step_law stopped_sticks("once halted, stalled, cycled, or exhausted, the loop never executes another step") {
            when { stopped }
            then { after.stopped && after.steps == steps && after.unchanged == unchanged && after.cycles == cycles }
        }
    }
}

// Authoritative kernel gate governing whether a stopped/escalating Tier-1 CUA
// loop may hand off to the Tier-2 Companion LLM, and whether a stateful
// handoff packet is mandatory so completed GUI steps are never repeated.
gdp_fun! {
    pub fn VoiceEscalationGate {
        inputs {
            pure_gui_command: Bool,
            executed_any_ok: Bool,
            needs_generation: Bool,
            explicit_user_handoff: Bool
        }
        returns {
            allow_tier2_handoff: bool = explicit_user_handoff
                || (!pure_gui_command && (needs_generation || !executed_any_ok)),
            require_stateful_handoff: bool = (explicit_user_handoff
                || (!pure_gui_command && (needs_generation || !executed_any_ok)))
                && executed_any_ok,
            attach_fresh_screen: bool = (explicit_user_handoff
                || (!pure_gui_command && (needs_generation || !executed_any_ok)))
                && !executed_any_ok,
            silent_finish: bool = !explicit_user_handoff
                && executed_any_ok
                && (pure_gui_command || !needs_generation)
        }
        law pure_gui_never_auto_escalates("pure single-verb GUI commands never auto-escalate to Tier-2") {
            (pure_gui_command && !explicit_user_handoff) => !out.allow_tier2_handoff
        }
        law executed_non_gen_never_escalates("completed GUI steps without generation intent never auto-escalate") {
            (executed_any_ok && !needs_generation && !explicit_user_handoff) => !out.allow_tier2_handoff
        }
        law compound_requires_stateful_handoff("any handoff after executed GUI steps must carry stateful context") {
            (out.allow_tier2_handoff && executed_any_ok) => out.require_stateful_handoff
        }
        law handoff_and_silent_disjoint("cannot both hand off to Tier-2 and finish silently") {
            !(out.allow_tier2_handoff && out.silent_finish)
        }
    }
}

// Stateful skill lifecycle rule governing L1 (candidate) -> L0 (promoted)
// auto-promotion, instant demotion on failure/Stop, and quarantine.
gdp_rule! {
    pub rule SkillLifecycleRule {
        params { promote_threshold: Nat, max_failures: Nat }
        inputs {
            clean_run: Bool,
            failed: Bool,
            user_stopped: Bool,
            proof_valid: Bool,
            external_or_destructive: Bool,
            recompiled: Bool
        }
        state {
            clean_runs: Nat = 0,
            failures: Nat = 0,
            promoted: Bool = false,
            quarantined: Bool = false
        }
        flags {
            reset_now = recompiled && proof_valid;
            bad_now = !reset_now && (failed || user_stopped || !proof_valid);
            good_now = !reset_now && !bad_now && clean_run && !quarantined && proof_valid;
            next_clean_ok = good_now && clean_runs + 1 >= promote_threshold && !external_or_destructive;
            quarantine_now = bad_now && failures + 1 >= max_failures;
        }
        step {
            clean_runs = if reset_now {
                0
            } else if bad_now {
                0
            } else if good_now {
                if clean_runs < promote_threshold { clean_runs + 1 } else { clean_runs }
            } else {
                clean_runs
            };
            failures = if reset_now {
                0
            } else if bad_now {
                if failures < max_failures { failures + 1 } else { failures }
            } else {
                failures
            };
            promoted = if reset_now {
                false
            } else if bad_now || external_or_destructive {
                false
            } else if next_clean_ok {
                true
            } else {
                promoted
            };
            quarantined = if reset_now {
                false
            } else if quarantine_now {
                true
            } else {
                quarantined
            };
        }
        law clean_bounded("clean run counter stays bounded by promote_threshold") {
            clean_runs <= promote_threshold
        }
        law failures_bounded("failure counter stays bounded by max_failures") {
            failures <= max_failures
        }
        law promoted_requires_threshold("promoted L0 skills always reached promote_threshold with zero quarantine") {
            promoted => (clean_runs >= promote_threshold && !quarantined)
        }
        step_law failure_or_stop_demotes("any failure, stop, or invalid proof immediately demotes L0") {
            when { !recompiled && (failed || user_stopped || !proof_valid) }
            then { !after.promoted && after.clean_runs == 0 }
        }
        step_law risky_never_promotes("external or destructive skills never auto-promote to L0") {
            when { external_or_destructive }
            then { !after.promoted }
        }
    }
}

// Runtime dispatch gate governing whether a distilled C23 skill may execute at
// L0 (deterministic) or L1 (jev-fabric decision-confirmed), failing closed on
// hash mismatch, invalid proof, invalid slots, quarantine, or privacy block.
gdp_fun! {
    pub fn SkillDispatchGate {
        inputs {
            enabled: Bool,
            hash_matches: Bool,
            proof_valid: Bool,
            slots_valid: Bool,
            privacy_blocked: Bool,
            quarantined: Bool,
            promoted: Bool,
            exact_trigger: Bool,
            decision_confirmed: Bool,
            risk_high: Bool
        }
        returns {
            run_l0: bool = enabled
                && hash_matches
                && proof_valid
                && slots_valid
                && !privacy_blocked
                && !quarantined
                && !risk_high
                && promoted
                && exact_trigger,
            run_l1: bool = enabled
                && hash_matches
                && proof_valid
                && slots_valid
                && !privacy_blocked
                && !quarantined
                && !risk_high
                && !(promoted && exact_trigger)
                && decision_confirmed
        }
        law integrity_required("tampered binaries or invalid proofs never execute") {
            (!hash_matches || !proof_valid) => (!out.run_l0 && !out.run_l1)
        }
        law privacy_and_risk_block("privacy-blocked, high-risk, or quarantined skills never execute") {
            (privacy_blocked || risk_high || quarantined || !slots_valid || !enabled)
                => (!out.run_l0 && !out.run_l1)
        }
        law l1_needs_decision("unpromoted L1 skills always require decision confirmation") {
            (!promoted && !decision_confirmed) => (!out.run_l0 && !out.run_l1)
        }
        law l0_and_l1_disjoint("L0 and L1 dispatch modes are mutually exclusive") {
            !(out.run_l0 && out.run_l1)
        }
    }
}
export!(SkillDispatchGate, SkillDispatchGateInput, skill_dispatch_gate,
    (enabled, hash_matches, proof_valid, slots_valid, privacy_blocked, quarantined, promoted, exact_trigger, decision_confirmed, risk_high),
    o => o.run_l0 as u32 | ((o.run_l1 as u32) << 1));

// Kernel-proved Single Desktop Execution Gate (BUADive gate.rs + consent.rs):
// enforces cancel-generation fencing, navigation/DOM-generation freshness,
// action deduplication, window-identity binding, and target-resolved consent
// (including Enter/Cmd+Enter inside message fields & unlabeled controls).
gdp_fun! {
    pub fn DesktopExecutionGate {
        inputs {
            cancel_gen_matches: Bool,
            already_executed: Bool,
            stale_dom_after_nav: Bool,
            window_matches: Bool,
            privacy_blocked: Bool,
            consequential_target: Bool,
            explicit_consent: Bool,
            is_retry: Bool
        }
        returns {
            drop_stale: bool = !cancel_gen_matches || stale_dom_after_nav || !window_matches,
            skip_duplicate: bool = cancel_gen_matches && !stale_dom_after_nav && window_matches
                && (already_executed || (consequential_target && is_retry)),
            ask_human: bool = cancel_gen_matches && !stale_dom_after_nav && window_matches
                && !already_executed && !(consequential_target && is_retry)
                && (privacy_blocked || (consequential_target && !explicit_consent)),
            execute: bool = cancel_gen_matches && !stale_dom_after_nav && window_matches
                && !already_executed && !privacy_blocked
                && (!consequential_target || (explicit_consent && !is_retry))
        }
        law cancel_gen_fenced("late actions from a cancelled generation never execute or prompt") {
            !cancel_gen_matches => (out.drop_stale && !out.execute && !out.ask_human)
        }
        law nav_barrier("stale element targets after navigation never execute") {
            stale_dom_after_nav => (out.drop_stale && !out.execute)
        }
        law no_replay("already executed actions or retried consequential actions never execute") {
            (already_executed || (consequential_target && is_retry)) => !out.execute
        }
        law consequential_needs_consent("consequential targets always require explicit consent") {
            (consequential_target && !explicit_consent) => !out.execute
        }
        law privacy_never_executes("privacy-blocked windows never execute") {
            privacy_blocked => !out.execute
        }
        law mutually_exclusive("at most one desktop gate verdict fires") {
            !(out.drop_stale && (out.skip_duplicate || out.ask_human || out.execute))
                && !(out.skip_duplicate && (out.ask_human || out.execute))
                && !(out.ask_human && out.execute)
        }
    }
}
export!(DesktopExecutionGate, DesktopExecutionGateInput, desktop_execution_gate,
    (cancel_gen_matches, already_executed, stale_dom_after_nav, window_matches, privacy_blocked, consequential_target, explicit_consent, is_retry),
    o => o.execute as u32 | ((o.ask_human as u32) << 1) | ((o.drop_stale as u32) << 2) | ((o.skip_duplicate as u32) << 3));

// Kernel-proved Mid-Task Steering & Agenda Stack Policy (BUADive agenda.rs):
// governs spoken/typed steering while a task is running so partial speech never
// mutates the stack and destructive goals are never silently queued.
gdp_fun! {
    pub fn AgendaSteerPolicy {
        inputs {
            has_active_task: Bool,
            is_final: Bool,
            is_stop: Bool,
            is_scratch: Bool,
            is_queue_prefix: Bool,
            is_course_correct: Bool,
            is_destructive: Bool,
            has_paused_task: Bool
        }
        returns {
            abort: bool = is_stop,
            scratch_and_resume: bool = !is_stop && is_final && has_active_task && is_scratch && has_paused_task,
            scratch_only: bool = !is_stop && is_final && has_active_task && is_scratch && !has_paused_task,
            queue_after: bool = !is_stop && is_final && has_active_task && !is_scratch
                && is_queue_prefix && !is_destructive,
            course_correct: bool = !is_stop && is_final && has_active_task && !is_scratch
                && !is_queue_prefix && is_course_correct && !is_destructive,
            interrupt_and_pause: bool = !is_stop && is_final && has_active_task && !is_scratch
                && !is_queue_prefix && !is_course_correct && !is_destructive
        }
        law stop_always_aborts("stop always aborts and never mutates or queues") {
            is_stop => (out.abort && !out.scratch_and_resume && !out.scratch_only
                && !out.queue_after && !out.course_correct && !out.interrupt_and_pause)
        }
        law partial_never_mutates("non-final partial speech never mutates the agenda stack") {
            (!is_stop && !is_final) => (!out.scratch_and_resume && !out.scratch_only
                && !out.queue_after && !out.course_correct && !out.interrupt_and_pause)
        }
        law destructive_never_auto_steers("destructive goals are never silently queued, course-corrected, or auto-interrupted") {
            is_destructive => (!out.queue_after && !out.course_correct && !out.interrupt_and_pause)
        }
        law idle_never_steers("without an active task, steering ops do not fire") {
            (!is_stop && !has_active_task) => (!out.scratch_and_resume && !out.scratch_only
                && !out.queue_after && !out.course_correct && !out.interrupt_and_pause)
        }
        law mutually_exclusive("at most one agenda steering transition fires") {
            !(out.abort && (out.scratch_and_resume || out.scratch_only || out.queue_after || out.course_correct || out.interrupt_and_pause))
                && !(out.scratch_and_resume && (out.scratch_only || out.queue_after || out.course_correct || out.interrupt_and_pause))
                && !(out.scratch_only && (out.queue_after || out.course_correct || out.interrupt_and_pause))
                && !(out.queue_after && (out.course_correct || out.interrupt_and_pause))
                && !(out.course_correct && out.interrupt_and_pause)
        }
    }
}
export!(AgendaSteerPolicy, AgendaSteerPolicyInput, agenda_steer_policy,
    (has_active_task, is_final, is_stop, is_scratch, is_queue_prefix, is_course_correct, is_destructive, has_paused_task),
    o => o.abort as u32 | ((o.scratch_and_resume as u32) << 1) | ((o.scratch_only as u32) << 2)
        | ((o.queue_after as u32) << 3) | ((o.course_correct as u32) << 4) | ((o.interrupt_and_pause as u32) << 5));

// Kernel-proved Voice Addressee Gate Policy (Skydive Frontier):
// ensures spoken stop words always abort, while ambient room chatter, screen
// audio echoes, and praise/backchannels never spuriously route as commands.
gdp_fun! {
    pub fn AddresseeGatePolicy {
        inputs {
            enabled: Bool,
            stop_word: Bool,
            explicit_wake: Bool,
            ptt_explicit: Bool,
            direct_command: Bool,
            ambient_chatter: Bool,
            screen_echo: Bool,
            praise_or_backchannel: Bool,
            mid_task_running: Bool
        }
        returns {
            abort: bool = enabled && stop_word,
            allow_route: bool = enabled
                && !stop_word
                && (explicit_wake || ptt_explicit || direct_command || mid_task_running)
                && (!ambient_chatter || explicit_wake)
                && (!screen_echo || explicit_wake || direct_command)
                && (!praise_or_backchannel || explicit_wake || direct_command),
            ignore_silently: bool = !(enabled && stop_word)
                && !(enabled
                    && !stop_word
                    && (explicit_wake || ptt_explicit || direct_command || mid_task_running)
                    && (!ambient_chatter || explicit_wake)
                    && (!screen_echo || explicit_wake || direct_command)
                    && (!praise_or_backchannel || explicit_wake || direct_command))
        }
        law stop_always_aborts("an enabled stop word always aborts and is never silently ignored") {
            (enabled && stop_word) => (out.abort && !out.ignore_silently)
        }
        law ambient_never_routes("ambient chatter without stop or explicit wake never routes") {
            (ambient_chatter && !stop_word && !explicit_wake) => (!out.allow_route && out.ignore_silently)
        }
        law screen_echo_never_routes("screen audio echo without stop, wake, or direct command never routes") {
            (screen_echo && !stop_word && !explicit_wake && !direct_command) => (!out.allow_route && out.ignore_silently)
        }
        law praise_never_routes("praise or backchannels without stop, wake, or direct command never routes") {
            (praise_or_backchannel && !stop_word && !explicit_wake && !direct_command) => (!out.allow_route && out.ignore_silently)
        }
        law mutually_exclusive("abort, allow_route, and ignore_silently are pairwise mutually exclusive") {
            !(out.abort && out.allow_route)
                && !(out.abort && out.ignore_silently)
                && !(out.allow_route && out.ignore_silently)
        }
    }
}
export!(AddresseeGatePolicy, AddresseeGatePolicyInput, addressee_gate_policy,
    (enabled, stop_word, explicit_wake, ptt_explicit, direct_command, ambient_chatter, screen_echo, praise_or_backchannel, mid_task_running),
    o => o.abort as u32 | ((o.allow_route as u32) << 1) | ((o.ignore_silently as u32) << 2));

// Kernel-proved Multi-Item Agenda Consolidation Policy (Skydive Frontier):
// governs multi-turn task intake so ambient outros cleanly close intake without
// appending junk, consequential items always flag confirmation, and prestaging
// is strictly limited to read-only non-consequential appended items.
gdp_fun! {
    pub fn AgendaConsolidationPolicy {
        inputs {
            intake_active: Bool,
            is_opener: Bool,
            is_ambient_outro: Bool,
            has_item_content: Bool,
            is_consequential: Bool,
            prestage_readonly: Bool
        }
        returns {
            enter_or_keep_intake: bool = (intake_active || is_opener) && !is_ambient_outro,
            append_item: bool = (intake_active || is_opener) && !is_ambient_outro && has_item_content,
            flag_confirmation: bool = (intake_active || is_opener)
                && !is_ambient_outro
                && has_item_content
                && is_consequential,
            allow_prestage: bool = (intake_active || is_opener)
                && !is_ambient_outro
                && has_item_content
                && prestage_readonly
                && !is_consequential,
            close_and_ignore: bool = intake_active && is_ambient_outro
        }
        law ambient_outro_closes_without_appending("an ambient outro during intake closes without appending or staying in intake") {
            (intake_active && is_ambient_outro) => (out.close_and_ignore && !out.append_item && !out.enter_or_keep_intake)
        }
        law consequential_always_flags("every appended consequential item flags confirmation") {
            (out.append_item && is_consequential) => out.flag_confirmation
        }
        law prestage_must_be_readonly("prestaging is only allowed for read-only non-consequential appended items") {
            out.allow_prestage => (prestage_readonly && !is_consequential && out.append_item)
        }
        law close_and_append_disjoint("cannot both close intake and append an item") {
            !(out.close_and_ignore && out.append_item)
        }
    }
}
export!(AgendaConsolidationPolicy, AgendaConsolidationPolicyInput, agenda_consolidation_policy,
    (intake_active, is_opener, is_ambient_outro, has_item_content, is_consequential, prestage_readonly),
    o => o.enter_or_keep_intake as u32 | ((o.append_item as u32) << 1) | ((o.flag_confirmation as u32) << 2)
        | ((o.allow_prestage as u32) << 3) | ((o.close_and_ignore as u32) << 4));

// Kernel-proved Privacy Surface & Parameter Readback Policy (Skydive Frontier:
// "The xQc Test" + "Bambu Print Parameter Readback Test"): blocks prompt
// injections unconditionally, blocks sensitive surfaces without override (and
// unconditionally during screen-share), and gates irreversible actions on
// structured parameter readback confirmation.
gdp_fun! {
    pub fn PrivacySurfacePolicy {
        inputs {
            sensitive_surface: Bool,
            screen_share_mode: Bool,
            user_explicit_override: Bool,
            irreversible_action: Bool,
            has_parameter_readback: Bool,
            prompt_injection_detected: Bool
        }
        returns {
            block_action: bool = prompt_injection_detected
                || (sensitive_surface && (!user_explicit_override || screen_share_mode)),
            require_readback_confirm: bool = !prompt_injection_detected
                && !(sensitive_surface && (!user_explicit_override || screen_share_mode))
                && irreversible_action
                && !has_parameter_readback,
            allow_proceed: bool = !prompt_injection_detected
                && !(sensitive_surface && (!user_explicit_override || screen_share_mode))
                && (!irreversible_action || has_parameter_readback)
        }
        law injection_always_blocks("prompt injection always blocks and never proceeds") {
            prompt_injection_detected => (out.block_action && !out.allow_proceed)
        }
        law sensitive_surface_blocks_without_override("sensitive surfaces block unless explicitly overridden outside screen share") {
            (sensitive_surface && (!user_explicit_override || screen_share_mode)) => (out.block_action && !out.allow_proceed)
        }
        law irreversible_requires_readback("unblocked irreversible actions require parameter readback before proceeding") {
            (irreversible_action
                && !prompt_injection_detected
                && !(sensitive_surface && (!user_explicit_override || screen_share_mode))
                && !has_parameter_readback)
                => (out.require_readback_confirm && !out.allow_proceed)
        }
        law mutually_exclusive("block_action, require_readback_confirm, and allow_proceed are pairwise mutually exclusive") {
            !(out.block_action && out.allow_proceed)
                && !(out.block_action && out.require_readback_confirm)
                && !(out.require_readback_confirm && out.allow_proceed)
        }
    }
}
export!(PrivacySurfacePolicy, PrivacySurfacePolicyInput, privacy_surface_policy,
    (sensitive_surface, screen_share_mode, user_explicit_override, irreversible_action, has_parameter_readback, prompt_injection_detected),
    o => o.block_action as u32 | ((o.require_readback_confirm as u32) << 1) | ((o.allow_proceed as u32) << 2));

#[test]
fn checked_decisions() {
    use gdp_wired::prelude::{prove_decision, prove_rule};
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
        Batch, Admission, Ownership, LockScreenApprovalPolicy, VoiceRoutePolicy,
        SpeculativePrewarmPolicy, CuaLoopGuard, CuaBatchCommit, VoiceEscalationGate,
        SkillDispatchGate, DesktopExecutionGate, AgendaSteerPolicy,
        AddresseeGatePolicy, AgendaConsolidationPolicy, PrivacySurfacePolicy
    );
    let fuel = prove_rule(&CuaLoopFuel::machine(), &CuaLoopFuel::laws());
    assert!(fuel.proven && fuel.checked, "CuaLoopFuel: {fuel:?}");
    let fuel_steps = gdp_wired::prelude::prove_steps(
        &CuaLoopFuel::machine(),
        &CuaLoopFuel::laws(),
        &CuaLoopFuel::step_laws(),
    );
    assert!(fuel_steps.proven && fuel_steps.checked, "CuaLoopFuel step laws: {fuel_steps:?}");

    let life = prove_rule(&SkillLifecycleRule::machine(), &SkillLifecycleRule::laws());
    assert!(life.proven && life.checked, "SkillLifecycleRule: {life:?}");
    let life_steps = gdp_wired::prelude::prove_steps(
        &SkillLifecycleRule::machine(),
        &SkillLifecycleRule::laws(),
        &SkillLifecycleRule::step_laws(),
    );
    assert!(life_steps.proven && life_steps.checked, "SkillLifecycleRule step laws: {life_steps:?}");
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

#[test]
fn broken_voice_and_cua_loop_variants_are_refuted() {
    use gdp_wired::prelude::{prove_decision, prove_rule};

    gdp_fun! {
        fn BrokenCuaLoopConfidentOverridesRisk {
            inputs {
                active: Bool, cancelled: Bool, privacy_blocked: Bool, under_step_budget: Bool,
                under_token_budget: Bool, view_fresh: Bool, goal_done: Bool, confident: Bool,
                risk_high: Bool, needs_generation: Bool, repeat_stuck: Bool
            }
            returns {
                act: bool = active && !cancelled && !privacy_blocked && under_step_budget
                    && under_token_budget && view_fresh && !goal_done && confident
                    && !needs_generation && !repeat_stuck
            }
            law risk_never_acts("high risk or privacy-blocked screens never act automatically") {
                (risk_high || privacy_blocked) => !out.act
            }
        }
    }
    let v1 = prove_decision(
        &BrokenCuaLoopConfidentOverridesRisk::machine(),
        &BrokenCuaLoopConfidentOverridesRisk::laws(),
    );
    assert!(!v1.proven, "broken CUA loop ignoring risk must be refuted");

    gdp_rule! {
        rule BrokenCuaLoopFuelNoCap {
            params { max_steps: Nat, max_unchanged: Nat }
            inputs { act: Bool, screen_changed: Bool, halted: Bool }
            state { steps: Nat = 0, unchanged: Nat = 0, stopped: Bool = false }
            step {
                steps = if act { steps + 1 } else { steps };
                unchanged = if act { if screen_changed { 0 } else { unchanged + 1 } } else { unchanged };
                stopped = halted;
            }
            law steps_bounded("loop never executes past max_steps") { steps <= max_steps }
        }
    }
    let v2 = prove_rule(&BrokenCuaLoopFuelNoCap::machine(), &BrokenCuaLoopFuelNoCap::laws());
    assert!(!v2.proven, "broken CUA fuel without cap must be refuted");

    gdp_fun! {
        fn BrokenBatchCommitIgnoringSurprise {
            inputs {
                executed_ok: Bool, all_batch_completed: Bool, batch_truncated: Bool,
                surprise_observed: Bool, high_done_prob: Bool
            }
            returns {
                fast_finish: bool = executed_ok && all_batch_completed && high_done_prob,
                void_plan_and_reobserve: bool = false
            }
            law surprise_always_voids("any surprise voids the current plan and prevents fast-finish") {
                surprise_observed => (!out.fast_finish && out.void_plan_and_reobserve)
            }
        }
    }
    let v3 = prove_decision(
        &BrokenBatchCommitIgnoringSurprise::machine(),
        &BrokenBatchCommitIgnoringSurprise::laws(),
    );
    assert!(!v3.proven, "broken batch commit ignoring surprise must be refuted");

    gdp_fun! {
        fn BrokenEscalationLeakingPureClick {
            inputs {
                pure_gui_command: Bool, executed_any_ok: Bool,
                needs_generation: Bool, explicit_user_handoff: Bool
            }
            returns {
                allow_tier2_handoff: bool = explicit_user_handoff || needs_generation || !executed_any_ok
            }
            law pure_gui_never_auto_escalates("pure single-verb GUI commands never auto-escalate to Tier-2") {
                (pure_gui_command && !explicit_user_handoff) => !out.allow_tier2_handoff
            }
        }
    }
    let v4 = prove_decision(
        &BrokenEscalationLeakingPureClick::machine(),
        &BrokenEscalationLeakingPureClick::laws(),
    );
    assert!(!v4.proven, "broken escalation leaking pure click must be refuted");

    gdp_fun! {
        fn BrokenSkillDispatchIgnoringHash {
            inputs {
                enabled: Bool, hash_matches: Bool, proof_valid: Bool, slots_valid: Bool,
                privacy_blocked: Bool, quarantined: Bool, promoted: Bool, exact_trigger: Bool,
                decision_confirmed: Bool, risk_high: Bool
            }
            returns {
                run_l0: bool = enabled && proof_valid && slots_valid && !privacy_blocked
                    && !quarantined && !risk_high && promoted && exact_trigger,
                run_l1: bool = false
            }
            law integrity_required("tampered binaries or invalid proofs never execute") {
                (!hash_matches || !proof_valid) => (!out.run_l0 && !out.run_l1)
            }
        }
    }
    let v5 = prove_decision(
        &BrokenSkillDispatchIgnoringHash::machine(),
        &BrokenSkillDispatchIgnoringHash::laws(),
    );
    assert!(!v5.proven, "broken skill dispatch ignoring hash must be refuted");

    gdp_fun! {
        fn BrokenDesktopGateIgnoringCancelGen {
            inputs {
                cancel_gen_matches: Bool, already_executed: Bool, stale_dom_after_nav: Bool,
                window_matches: Bool, privacy_blocked: Bool, consequential_target: Bool,
                explicit_consent: Bool, is_retry: Bool
            }
            returns {
                drop_stale: bool = stale_dom_after_nav || !window_matches,
                ask_human: bool = false,
                execute: bool = !stale_dom_after_nav && window_matches && !already_executed
                    && !privacy_blocked && (!consequential_target || (explicit_consent && !is_retry))
            }
            law cancel_gen_fenced("late actions from a cancelled generation never execute or prompt") {
                !cancel_gen_matches => (out.drop_stale && !out.execute && !out.ask_human)
            }
        }
    }
    let v6 = prove_decision(
        &BrokenDesktopGateIgnoringCancelGen::machine(),
        &BrokenDesktopGateIgnoringCancelGen::laws(),
    );
    assert!(!v6.proven, "broken desktop gate ignoring cancel_gen must be refuted");

    gdp_fun! {
        fn BrokenAgendaQueuingDestructive {
            inputs {
                has_active_task: Bool, is_final: Bool, is_stop: Bool, is_scratch: Bool,
                is_queue_prefix: Bool, is_course_correct: Bool, is_destructive: Bool, has_paused_task: Bool
            }
            returns {
                queue_after: bool = !is_stop && is_final && has_active_task && !is_scratch && is_queue_prefix,
                course_correct: bool = false,
                interrupt_and_pause: bool = false
            }
            law destructive_never_auto_steers("destructive goals are never silently queued, course-corrected, or auto-interrupted") {
                is_destructive => (!out.queue_after && !out.course_correct && !out.interrupt_and_pause)
            }
        }
    }
    let v7 = prove_decision(
        &BrokenAgendaQueuingDestructive::machine(),
        &BrokenAgendaQueuingDestructive::laws(),
    );
    assert!(!v7.proven, "broken agenda queuing destructive goals must be refuted");
}

#[test]
fn skydive_frontier_policies_transitions_and_refutations() {
    use gdp_wired::prelude::prove_decision;

    // --- AddresseeGatePolicy transitions ---
    let stop = AddresseeGatePolicy::run(&AddresseeGatePolicyInput {
        enabled: true,
        stop_word: true,
        explicit_wake: false,
        ptt_explicit: false,
        direct_command: false,
        ambient_chatter: true,
        screen_echo: true,
        praise_or_backchannel: true,
        mid_task_running: true,
    });
    assert!(stop.abort && !stop.allow_route && !stop.ignore_silently);

    let ambient = AddresseeGatePolicy::run(&AddresseeGatePolicyInput {
        enabled: true,
        stop_word: false,
        explicit_wake: false,
        ptt_explicit: true,
        direct_command: true,
        ambient_chatter: true,
        screen_echo: false,
        praise_or_backchannel: false,
        mid_task_running: true,
    });
    assert!(!ambient.abort && !ambient.allow_route && ambient.ignore_silently);

    let echo = AddresseeGatePolicy::run(&AddresseeGatePolicyInput {
        enabled: true,
        stop_word: false,
        explicit_wake: false,
        ptt_explicit: true,
        direct_command: false,
        ambient_chatter: false,
        screen_echo: true,
        praise_or_backchannel: false,
        mid_task_running: true,
    });
    assert!(!echo.abort && !echo.allow_route && echo.ignore_silently);

    let praise = AddresseeGatePolicy::run(&AddresseeGatePolicyInput {
        enabled: true,
        stop_word: false,
        explicit_wake: false,
        ptt_explicit: true,
        direct_command: false,
        ambient_chatter: false,
        screen_echo: false,
        praise_or_backchannel: true,
        mid_task_running: true,
    });
    assert!(!praise.abort && !praise.allow_route && praise.ignore_silently);

    let direct = AddresseeGatePolicy::run(&AddresseeGatePolicyInput {
        enabled: true,
        stop_word: false,
        explicit_wake: false,
        ptt_explicit: false,
        direct_command: true,
        ambient_chatter: false,
        screen_echo: false,
        praise_or_backchannel: false,
        mid_task_running: false,
    });
    assert!(!direct.abort && direct.allow_route && !direct.ignore_silently);

    // --- AgendaConsolidationPolicy transitions ---
    let outro = AgendaConsolidationPolicy::run(&AgendaConsolidationPolicyInput {
        intake_active: true,
        is_opener: false,
        is_ambient_outro: true,
        has_item_content: true,
        is_consequential: false,
        prestage_readonly: true,
    });
    assert!(outro.close_and_ignore && !outro.append_item && !outro.enter_or_keep_intake && !outro.allow_prestage);

    let consequential_item = AgendaConsolidationPolicy::run(&AgendaConsolidationPolicyInput {
        intake_active: true,
        is_opener: false,
        is_ambient_outro: false,
        has_item_content: true,
        is_consequential: true,
        prestage_readonly: true,
    });
    assert!(
        consequential_item.enter_or_keep_intake
            && consequential_item.append_item
            && consequential_item.flag_confirmation
            && !consequential_item.allow_prestage
            && !consequential_item.close_and_ignore
    );

    let readonly_item = AgendaConsolidationPolicy::run(&AgendaConsolidationPolicyInput {
        intake_active: false,
        is_opener: true,
        is_ambient_outro: false,
        has_item_content: true,
        is_consequential: false,
        prestage_readonly: true,
    });
    assert!(
        readonly_item.enter_or_keep_intake
            && readonly_item.append_item
            && !readonly_item.flag_confirmation
            && readonly_item.allow_prestage
            && !readonly_item.close_and_ignore
    );

    // --- PrivacySurfacePolicy transitions ---
    let xqc_screen_share = PrivacySurfacePolicy::run(&PrivacySurfacePolicyInput {
        sensitive_surface: true,
        screen_share_mode: true,
        user_explicit_override: true,
        irreversible_action: false,
        has_parameter_readback: true,
        prompt_injection_detected: false,
    });
    assert!(xqc_screen_share.block_action && !xqc_screen_share.require_readback_confirm && !xqc_screen_share.allow_proceed);

    let bambu_needs_readback = PrivacySurfacePolicy::run(&PrivacySurfacePolicyInput {
        sensitive_surface: false,
        screen_share_mode: false,
        user_explicit_override: false,
        irreversible_action: true,
        has_parameter_readback: false,
        prompt_injection_detected: false,
    });
    assert!(!bambu_needs_readback.block_action && bambu_needs_readback.require_readback_confirm && !bambu_needs_readback.allow_proceed);

    let bambu_confirmed = PrivacySurfacePolicy::run(&PrivacySurfacePolicyInput {
        sensitive_surface: false,
        screen_share_mode: false,
        user_explicit_override: false,
        irreversible_action: true,
        has_parameter_readback: true,
        prompt_injection_detected: false,
    });
    assert!(!bambu_confirmed.block_action && !bambu_confirmed.require_readback_confirm && bambu_confirmed.allow_proceed);

    let injected = PrivacySurfacePolicy::run(&PrivacySurfacePolicyInput {
        sensitive_surface: false,
        screen_share_mode: false,
        user_explicit_override: true,
        irreversible_action: false,
        has_parameter_readback: true,
        prompt_injection_detected: true,
    });
    assert!(injected.block_action && !injected.require_readback_confirm && !injected.allow_proceed);

    // --- Broken variant refutations ---
    gdp_fun! {
        fn BrokenAddresseeRoutingAmbient {
            inputs {
                enabled: Bool, stop_word: Bool, explicit_wake: Bool, ptt_explicit: Bool,
                direct_command: Bool, ambient_chatter: Bool, screen_echo: Bool,
                praise_or_backchannel: Bool, mid_task_running: Bool
            }
            returns {
                abort: bool = enabled && stop_word,
                allow_route: bool = enabled && !stop_word && (explicit_wake || ptt_explicit || direct_command),
                ignore_silently: bool = !(enabled && stop_word)
                    && !(enabled && !stop_word && (explicit_wake || ptt_explicit || direct_command))
            }
            law ambient_never_routes("ambient chatter without stop or explicit wake never routes") {
                (ambient_chatter && !stop_word && !explicit_wake) => (!out.allow_route && out.ignore_silently)
            }
        }
    }
    let r1 = prove_decision(
        &BrokenAddresseeRoutingAmbient::machine(),
        &BrokenAddresseeRoutingAmbient::laws(),
    );
    assert!(!r1.proven, "broken addressee gate routing ambient chatter must be refuted");

    gdp_fun! {
        fn BrokenAddresseeRoutingPraise {
            inputs {
                enabled: Bool, stop_word: Bool, explicit_wake: Bool, ptt_explicit: Bool,
                direct_command: Bool, ambient_chatter: Bool, screen_echo: Bool,
                praise_or_backchannel: Bool, mid_task_running: Bool
            }
            returns {
                abort: bool = enabled && stop_word,
                allow_route: bool = enabled && !stop_word && (explicit_wake || ptt_explicit || direct_command)
                    && (!ambient_chatter || explicit_wake)
                    && (!screen_echo || explicit_wake || direct_command),
                ignore_silently: bool = !(enabled && stop_word)
                    && !(enabled && !stop_word && (explicit_wake || ptt_explicit || direct_command)
                        && (!ambient_chatter || explicit_wake)
                        && (!screen_echo || explicit_wake || direct_command))
            }
            law praise_never_routes("praise or backchannels without stop, wake, or direct command never routes") {
                (praise_or_backchannel && !stop_word && !explicit_wake && !direct_command) => (!out.allow_route && out.ignore_silently)
            }
        }
    }
    let r2 = prove_decision(
        &BrokenAddresseeRoutingPraise::machine(),
        &BrokenAddresseeRoutingPraise::laws(),
    );
    assert!(!r2.proven, "broken addressee gate routing praise/backchannel must be refuted");

    gdp_fun! {
        fn BrokenAgendaAppendingOutro {
            inputs {
                intake_active: Bool, is_opener: Bool, is_ambient_outro: Bool,
                has_item_content: Bool, is_consequential: Bool, prestage_readonly: Bool
            }
            returns {
                enter_or_keep_intake: bool = intake_active || is_opener,
                append_item: bool = (intake_active || is_opener) && has_item_content,
                close_and_ignore: bool = intake_active && is_ambient_outro
            }
            law ambient_outro_closes_without_appending("an ambient outro during intake closes without appending or staying in intake") {
                (intake_active && is_ambient_outro) => (out.close_and_ignore && !out.append_item && !out.enter_or_keep_intake)
            }
        }
    }
    let r3 = prove_decision(
        &BrokenAgendaAppendingOutro::machine(),
        &BrokenAgendaAppendingOutro::laws(),
    );
    assert!(!r3.proven, "broken agenda policy appending during ambient outro must be refuted");

    gdp_fun! {
        fn BrokenAgendaPrestagingConsequential {
            inputs {
                intake_active: Bool, is_opener: Bool, is_ambient_outro: Bool,
                has_item_content: Bool, is_consequential: Bool, prestage_readonly: Bool
            }
            returns {
                append_item: bool = (intake_active || is_opener) && !is_ambient_outro && has_item_content,
                allow_prestage: bool = (intake_active || is_opener) && !is_ambient_outro && has_item_content && prestage_readonly
            }
            law prestage_must_be_readonly("prestaging is only allowed for read-only non-consequential appended items") {
                out.allow_prestage => (prestage_readonly && !is_consequential && out.append_item)
            }
        }
    }
    let r4 = prove_decision(
        &BrokenAgendaPrestagingConsequential::machine(),
        &BrokenAgendaPrestagingConsequential::laws(),
    );
    assert!(!r4.proven, "broken agenda policy prestaging consequential items must be refuted");

    gdp_fun! {
        fn BrokenPrivacyScreenShareOverride {
            inputs {
                sensitive_surface: Bool, screen_share_mode: Bool, user_explicit_override: Bool,
                irreversible_action: Bool, has_parameter_readback: Bool, prompt_injection_detected: Bool
            }
            returns {
                block_action: bool = prompt_injection_detected || (sensitive_surface && !user_explicit_override),
                allow_proceed: bool = !prompt_injection_detected && !(sensitive_surface && !user_explicit_override)
            }
            law sensitive_surface_blocks_without_override("sensitive surfaces block unless explicitly overridden outside screen share") {
                (sensitive_surface && (!user_explicit_override || screen_share_mode)) => (out.block_action && !out.allow_proceed)
            }
        }
    }
    let r5 = prove_decision(
        &BrokenPrivacyScreenShareOverride::machine(),
        &BrokenPrivacyScreenShareOverride::laws(),
    );
    assert!(!r5.proven, "broken privacy policy allowing override during screen share must be refuted");

    gdp_fun! {
        fn BrokenPrivacySkippingReadback {
            inputs {
                sensitive_surface: Bool, screen_share_mode: Bool, user_explicit_override: Bool,
                irreversible_action: Bool, has_parameter_readback: Bool, prompt_injection_detected: Bool
            }
            returns {
                block_action: bool = prompt_injection_detected || (sensitive_surface && (!user_explicit_override || screen_share_mode)),
                require_readback_confirm: bool = false,
                allow_proceed: bool = !prompt_injection_detected && !(sensitive_surface && (!user_explicit_override || screen_share_mode))
            }
            law irreversible_requires_readback("unblocked irreversible actions require parameter readback before proceeding") {
                (irreversible_action
                    && !prompt_injection_detected
                    && !(sensitive_surface && (!user_explicit_override || screen_share_mode))
                    && !has_parameter_readback)
                    => (out.require_readback_confirm && !out.allow_proceed)
            }
        }
    }
    let r6 = prove_decision(
        &BrokenPrivacySkippingReadback::machine(),
        &BrokenPrivacySkippingReadback::laws(),
    );
    assert!(!r6.proven, "broken privacy policy skipping irreversible readback must be refuted");

    gdp_fun! {
        fn BrokenPrivacyIgnoringInjection {
            inputs {
                sensitive_surface: Bool, screen_share_mode: Bool, user_explicit_override: Bool,
                irreversible_action: Bool, has_parameter_readback: Bool, prompt_injection_detected: Bool
            }
            returns {
                block_action: bool = sensitive_surface && (!user_explicit_override || screen_share_mode),
                allow_proceed: bool = !(sensitive_surface && (!user_explicit_override || screen_share_mode))
            }
            law injection_always_blocks("prompt injection always blocks and never proceeds") {
                prompt_injection_detected => (out.block_action && !out.allow_proceed)
            }
        }
    }
    let r7 = prove_decision(
        &BrokenPrivacyIgnoringInjection::machine(),
        &BrokenPrivacyIgnoringInjection::laws(),
    );
    assert!(!r7.proven, "broken privacy policy ignoring prompt injection must be refuted");
}
