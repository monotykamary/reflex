// Both hook verdicts and terminal key dispatch reserve rejections through this
// machine under the pane lock. Its flags also feed the shared Gate decision.
use gdp_wired_macros::{gdp_rule, GdpChoice};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, GdpChoice)]
pub(super) enum Operation {
    NewTurn,
    Veto,
    Reject,
    SteerDone,
}

gdp_rule! {
    pub rule PaneGate {
        inputs { op: Operation, command: Nat, asynchronous: Bool }
        state { rejects: Nat = 0, vetoed: Bool = false, pending: Bool = false, previous: Nat = 0 }
        flags {
            repeated = command > 0 && command == previous;
            under_cap = rejects < 2;
            accept = op == Operation::Reject && !vetoed && under_cap && !repeated;
            reset = op == Operation::NewTurn;
        }
        step {
            rejects = if reset { 0 } else if accept { rejects + 1 } else { rejects };
            vetoed = !reset && (op == Operation::Veto || vetoed);
            pending = !reset && op != Operation::Veto && op != Operation::SteerDone &&
                      ((accept && asynchronous) || pending);
            previous = if reset { 0 } else if accept { command } else { previous };
        }
        law bounded("at most two guided rejections per user turn") { rejects <= 2 }
        law safe("a veto cannot leave an outstanding steer") { vetoed => !pending }
        step_law veto("a vetoed pane cannot reserve a rejection") {
            when { vetoed && op == Operation::Reject }
            then { after.rejects == before.rejects && after.vetoed }
        }
        step_law cleared("a new user turn clears the full gate state") {
            when { op == Operation::NewTurn }
            then { after.rejects == 0 && !after.vetoed && !after.pending && after.previous == 0 }
        }
        step_law duplicate("a duplicate command cannot consume another rejection") {
            when { op == Operation::Reject && command > 0 && command == previous }
            then { after.rejects == before.rejects }
        }
        step_law completion("a veto or completed steer consumes pending work") {
            when { op == Operation::SteerDone || op == Operation::Veto }
            then { !after.pending }
        }
    }
}

impl Default for PaneGate {
    fn default() -> Self {
        Self::new(PaneGateParams {}).unwrap()
    }
}

impl PaneGate {
    fn input(op: Operation, cmd: &str, asynchronous: bool) -> PaneGateInput {
        // Zero is the empty history marker. A collision can only force review.
        let command = if op == Operation::Reject {
            u64::from_le_bytes(Sha256::digest(cmd.as_bytes())[..8].try_into().unwrap()).max(1)
        } else {
            0
        };
        PaneGateInput {
            op,
            command,
            asynchronous,
        }
    }
    pub(super) fn change(&mut self, op: Operation) {
        self.step(Self::input(op, "", false))
            .expect("bounded pane transition")
    }
    pub(super) fn vetoed(&self) -> bool {
        self.state().vetoed
    }
    pub(super) fn limits(&self, cmd: &str) -> (bool, bool) {
        let flags = self.flags(&Self::input(Operation::Reject, cmd, false));
        (flags.under_cap, flags.repeated)
    }
    pub(super) fn reject(&mut self, cmd: &str, asynchronous: bool) -> bool {
        let input = Self::input(Operation::Reject, cmd, asynchronous);
        let accepted = self.flags(&input).accept;
        self.step(input).expect("bounded pane rejection");
        accepted
    }
    pub(super) fn finish_steer(&mut self) -> bool {
        let pending = self.state().pending;
        self.change(Operation::SteerDone);
        pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proof() {
        let mut m = PaneGate::machine();
        let laws = PaneGate::laws();
        let steps = PaneGate::step_laws();
        let v = gdp_wired::prove_steps(&m, &laws, &steps);
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        m.step
            .state
            .as_mut()
            .unwrap()
            .insert("rejects".into(), gdp_wired_ir::E::Const { value: 3 });
        assert!(!gdp_wired::prove_steps(&m, &laws, &steps).proven);
    }
    #[test]
    fn reservations() {
        let mut gate = PaneGate::default();
        assert!(gate.reject("first", true));
        assert!(!gate.reject("first", false));
        assert!(gate.finish_steer());
        assert!(!gate.finish_steer());
        gate.change(Operation::Veto);
        assert!(!gate.reject("second", false));
        gate.change(Operation::NewTurn);
        assert!(gate.reject("first", false));
        assert!(gate.reject("second", true));
        assert!(!gate.reject("third", false));
        gate.change(Operation::Veto);
        assert!(!gate.finish_steer());
    }
}
