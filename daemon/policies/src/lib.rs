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
        inputs { permission: Bool, recognized: Bool, evaluating: Bool, question: Bool, escalated: Bool, queued: Bool }
        returns {
            visible: bool = !queued && ((permission && recognized && !evaluating && escalated) ||
                (!permission && question))
        }
        law handoff("permission requires a completed handoff") {
            (permission && out.visible) => (recognized && !evaluating && escalated)
        }
        law queued_hidden("queued input stays hidden") { queued => !out.visible }
        law surface("show escalated permissions") {
            (permission && recognized && !evaluating && escalated && !queued) => out.visible
        }
        law question("show questions") { (!permission && question && !queued) => out.visible }
    }
}
export!(Visibility, VisibilityInput, visible,
    (permission, recognized, evaluating, question, escalated, queued), o => o.visible as u32);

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
        inputs { approved: Bool, observing: Bool, read: Bool, remaining: Bool }
        returns { allow: bool = approved && (!observing || read) && remaining }
        law authorized("approval and budget required") { out.allow => (approved && remaining) }
        law observer("observers can only read") { (observing && !read) => !out.allow }
    }
}
export!(Admission, AdmissionInput, admit, (approved, observing, read, remaining), o => o.allow as u32);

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
        Gate, Visibility, Diff, Review, Answer, Bridge, Hook, Tier, Order, Batch, Admission,
        Ownership
    );
}
