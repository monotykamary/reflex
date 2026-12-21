use super::*;
use gdp_wired_macros::gdp_fun;
#[derive(Clone, Default, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Lease {
    pub epoch: u64,
    pub holder: String,
    pub gen: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Stamp {
    #[serde(flatten)]
    pub lease: Lease,
    pub full: bool,
}

gdp_fun! {
    pub fn Receipt {
        inputs { older: Bool, equal: Bool, conflict: Bool, full: Bool, addressed: Bool, holder: Bool, higher: Bool, same_gen: Bool }
        returns {
            reject: bool = !older && ((equal && conflict) || (full && !addressed)),
            apply: bool = !older && !(equal && conflict) && !(equal && holder)
                && ((full && addressed) || (!full && (!equal || higher))),
            content: bool = full || higher || (!equal && !older && same_gen),
            token: bool = !older && !(equal && conflict) && !(equal && holder) && full && addressed
        }
        law unique("an ordinary copy cannot transfer refresh authority") {
            !full => !out.token
        }
        law addressed_only("only the addressed holder accepts the handover") {
            out.token => (addressed && out.apply && out.content)
        }
        law stale("stale epochs cannot be applied") {
            older => !out.apply
        }
        law single("a holder cannot be displaced in the same epoch") {
            (holder && equal) => !out.apply
        }
        law exclusive("conflicts are never applied") {
            out.reject => !out.apply
        }
        law monotone("ordinary copies never replace newer content") {
            (out.apply && out.content && !full) => (higher || same_gen)
        }
    }
}
gdp_fun! {
    pub fn Authority {
        inputs { mine: Bool, usable: Bool, pending: Bool, different: Bool, known: Bool }
        returns {
            refresh: bool = mine && usable && !pending,
            release: bool = mine && usable && !pending && different,
            seed: bool = !known && usable && !pending
        }
        law alone("a receiver cannot refresh or release") {
            !mine => (!out.refresh && !out.release)
        }
        law stop("an in-flight handover stops the previous holder") {
            pending => (!out.refresh && !out.release && !out.seed)
        }
        law no_reseed("seed cannot replace an existing lease") {
            known => !out.seed
        }
        law distinct("a release changes holders") {
            out.release => different
        }
    }
}
impl Lease {
    pub fn incoming(&self, me: &str, s: &Stamp) -> ReceiptOutput {
        let p = &s.lease;
        Receipt::run(&ReceiptInput {
            older: p.epoch < self.epoch,
            equal: p.epoch == self.epoch,
            conflict: !self.holder.is_empty() && self.holder != p.holder,
            full: s.full,
            addressed: p.holder == me,
            holder: self.holder == me,
            higher: p.gen > self.gen,
            same_gen: p.gen == self.gen,
        })
    }
    pub fn authority(&self, me: &str, usable: bool, pending: bool, to: &str) -> AuthorityOutput {
        Authority::run(&AuthorityInput {
            mine: self.holder == me,
            usable,
            pending,
            different: me != to,
            known: self.epoch != 0,
        })
    }
}
#[test]
fn checked_decisions() {
    use gdp_wired::prelude::*;
    let v = prove_decision(&Receipt::machine(), &Receipt::laws());
    assert!(v.proven && v.checked, "{v:?}");
    let v = prove_decision(&Authority::machine(), &Authority::laws());
    assert!(v.proven && v.checked, "{v:?}");
}
