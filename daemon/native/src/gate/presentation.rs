// The terminal belongs to the harness. Only Reflex cards and notifications
// wait for a confirmed handoff. A card never authorizes a keypress.
use std::time::Instant;

gdp_wired_macros::gdp_rule! {
    pub rule Presentation {
        inputs { live: Bool, same: Bool, confirmed: Bool, elapsed_ms: Nat }
        state { armed: Bool = false, visible: Bool = false }
        flags {
            stable = live && same && armed && elapsed_ms >= 1200;
        }
        step {
            armed = live && (confirmed || (same && armed));
            visible = live && same && (visible || (stable && confirmed));
        }
        law handoff("only a previously confirmed request can be shown") {
            visible => armed
        }
        step_law settle("a new card requires the same confirmed request after the delay") {
            when { !visible }
            then { after.visible => (before.armed && same && live && confirmed && elapsed_ms >= 1200) }
        }
        step_law start("first confirmation starts a candidate without displaying it") {
            when { live && confirmed && !same }
            then { after.armed && !after.visible }
        }
        step_law surface("a stable, confirmed handoff reaches the user") {
            when { live && same && armed && confirmed && elapsed_ms >= 1200 }
            then { after.visible }
        }
        step_law hold("a missed refresh alone cannot drop a live, identical card") {
            when { visible && live && same }
            then { after.visible }
        }
        step_law retire("a withdrawn or expired handoff leaves no candidate") {
            when { !live }
            then { !after.visible && !after.armed }
        }
        step_law replace("a different request cannot inherit visibility") {
            when { !same }
            then { !after.visible }
        }
    }
}

pub(super) enum Evidence {
    Local,
    Remote(Instant),
    Grace,
}

pub(super) struct Card {
    id: String,
    since: Instant,
    machine: Presentation,
}

impl Card {
    pub(super) fn id(&self) -> &str {
        &self.id
    }

    pub(super) fn observe(
        slot: &mut Option<Self>,
        id: &str,
        evidence: Option<Evidence>,
        now: Instant,
    ) -> bool {
        if slot.is_none() && evidence.is_none() {
            return false;
        }
        let card = slot.get_or_insert_with(|| Self {
            id: String::new(),
            since: now,
            machine: Presentation::new(PresentationParams {}).expect("initial presentation"),
        });
        let same = card.id == id;
        // A single cached owner snapshot must never open a card by itself.
        let confirmed = match evidence {
            Some(Evidence::Local) => true,
            Some(Evidence::Remote(sample)) => !same || sample > card.since,
            _ => false,
        };
        card.machine
            .step(PresentationInput {
                live: evidence.is_some(),
                same,
                confirmed,
                elapsed_ms: now.saturating_duration_since(card.since).as_millis() as u64,
            })
            .expect("bounded presentation");
        if !card.machine.state().armed {
            *slot = None;
            return false;
        }
        if !same {
            card.id = id.to_owned();
            card.since = now;
        }
        card.machine.state().visible
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdp_wired::prelude::*;
    use std::time::Duration;

    #[test]
    fn checked_presentation_and_refuted_flash() {
        let mut m = Presentation::machine();
        let laws = Presentation::laws();
        let steps = Presentation::step_laws();
        let v = prove_steps(&m, &laws, &steps);
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        let audit = audit_rule(&m, &laws, &steps, &mut Default::default());
        assert!(audit.clean, "{audit:?}");
        m.step
            .state
            .as_mut()
            .unwrap()
            .insert("visible".into(), gdp_wired_ir::E::var("live"));
        let broken = prove_steps(&m, &laws, &steps);
        assert!(!broken.proven && broken.witness.is_some(), "{broken:?}");
    }

    #[test]
    fn overlapping_menus_and_refresh_loss() {
        use Evidence::*;
        let start = Instant::now();
        let mut slot = None;
        let mut show = |id, evidence, ms| {
            Card::observe(&mut slot, id, evidence, start + Duration::from_millis(ms))
        };
        assert!(!show("create", Some(Local), 0));
        assert!(!show("create", Some(Local), 1199));
        assert!(!show("grep1", Some(Local), 1200));
        assert!(!show("grep2", Some(Remote(start)), 1300));
        assert!(!show("grep2", Some(Remote(start)), 2600));
        assert!(!show("grep2", Some(Grace), 2700));
        assert!(show(
            "grep2",
            Some(Remote(start + Duration::from_secs(2))),
            2800
        ));
        assert!(show("grep2", Some(Grace), 3300));
        assert!(!show("grep2", None, 3400));
        assert!(!show("grep2", Some(Grace), 5000));
        assert!(!show("grep2", Some(Local), 5010));
        assert!(show("grep2", Some(Local), 6210));
    }
}

// Swift consumes the same 16-case contract in PermissionRailHarness. Explicit
// dismissal and withdrawal remain separate from the passive idle deadline.
#[cfg(test)]
mod rail {
    gdp_wired_macros::gdp_fun! {
        pub fn RailTimeout {
            inputs { pinned: Bool, menu: Bool, elapsed: Bool, permission: Bool }
            returns { hide: bool = elapsed && !pinned && !menu && !permission }
            law persist("a pending permission survives every idle timeout") {
                permission => !out.hide
            }
            law transient("other notices still time out") {
                (elapsed && !pinned && !menu && !permission) => out.hide
            }
            law respect("a menu, pinned rail or live hold prevents timeout") {
                (menu || pinned || !elapsed) => !out.hide
            }
        }
    }

    #[test]
    fn checked_mac_timeout_contract() {
        let v = gdp_wired::prove_decision(&RailTimeout::machine(), &RailTimeout::laws());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        let table: String = (0..16)
            .map(|bits| {
                let r = RailTimeout::run(&RailTimeoutInput {
                    pinned: bits & 1 != 0,
                    menu: bits & 2 != 0,
                    elapsed: bits & 4 != 0,
                    permission: bits & 8 != 0,
                });
                if r.hide {
                    '1'
                } else {
                    '0'
                }
            })
            .collect();
        assert_eq!(
            table,
            include_str!("../../tests/fixtures/rail-timeout.txt").trim()
        );
    }
}
