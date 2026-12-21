//! One interactive WebSocket and the competing native viewer. A read-only
//! observer never opens an interactive view. PTY dimensions and the view
//! modes are derived from the same owner, never independent registers.
use gdp_wired_macros::{gdp_rule, GdpChoice};
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum Event {
    Native,
    NativeClosed,
    Open,
    Close,
    Take,
    Resize,
    Passive,
}
gdp_rule! {
    pub rule Viewers {
        inputs { event: Event }
        state { mac: Bool = false, phone: Bool = false, owns: Bool = false,
                generation: Nat = 0, resizes: Nat = 0 }
        flags {
            claim = (event == Event::Take && phone)
                 || (event == Event::Open && !phone && !mac)
                 || (event == Event::NativeClosed && phone && mac);
            drop_phone = event == Event::Close || event == Event::Native;
            change = (claim && !owns) || (drop_phone && owns)
                 || (event == Event::Native && !mac)
                 || (event == Event::NativeClosed && mac && !phone);
            fit = event == Event::Resize && owns;
        }
        step {
            mac = event == Event::Native || (mac && event != Event::NativeClosed);
            phone = event == Event::Open || (phone && event != Event::Close);
            owns = claim || (owns && !drop_phone);
            generation = if change || fit { generation + 1 } else { generation };
            resizes = if fit || (claim && !owns) { resizes + 1 } else { resizes };
        }
        law owner_open("phone ownership requires an open phone"){ owns => phone }
        law native_open("only an open native viewer may hold an open phone in follow mode"){ (phone && !owns) => mac }
        law bounded("one fit per generation"){resizes <= generation}
        step_law passive("stale frames, query replies and passive layout never take ownership"){
            when { event == Event::Passive }
            then { ((after.owns && before.owns) || (!after.owns && !before.owns)) && ((after.mac && before.mac) || (!after.mac && !before.mac)) && ((after.phone && before.phone) || (!after.phone && !before.phone)) && after.resizes == before.resizes && after.generation == before.generation }
        }
        step_law observe("opening while the Mac owns preserves the grid"){
            when { event == Event::Open && mac && !phone }
            then { !after.owns && after.resizes == before.resizes }
        }
        step_law unheld("an open phone takes an unheld terminal"){
            when { event == Event::Open && !mac } then { after.owns }
        }
        step_law explicit("explicit takeover fits at most once"){
            when { event == Event::Take && phone }
            then { after.owns && after.resizes <= before.resizes + 1 }
        }
        step_law native("native activity reclaims the terminal"){
            when { event == Event::Native } then { after.mac && !after.owns }
        }
        step_law close("closing the native view hands off to an open phone"){
            when { event == Event::NativeClosed && phone } then { after.owns }
        }
        step_law resize("a following phone cannot resize the PTY"){
            when { event == Event::Resize && !owns }
            then { !after.owns && after.resizes == before.resizes }
        }
        step_law fence("the grid generation advances at most once per event"){
            then { after.generation >= before.generation && after.generation <= before.generation + 1 }
        }
    }
}
impl Viewers {
    pub fn apply(&mut self, event: Event) -> anyhow::Result<()> {
        self.step(ViewersInput { event })
            .map_err(|e| anyhow::anyhow!("{e:?}"))?;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_permanent_owns() {
        let mut machine = Viewers::machine();
        machine
            .step
            .state
            .as_mut()
            .unwrap()
            .insert("owns".into(), gdp_wired_ir::E::konst(1));
        let v = gdp_wired::prove_steps(&machine, &Viewers::laws(), &Viewers::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
    #[test]
    fn ownership_histories() {
        let v = gdp_wired::prelude::prove_steps(
            &Viewers::machine(),
            &Viewers::laws(),
            &Viewers::step_laws(),
        );
        assert!(v.checked && v.proven && v.assumes.is_empty(), "{v:?}");
    }
    #[test]
    fn handoff_does_not_bounce() -> anyhow::Result<()> {
        use Event::*;
        let mut v = Viewers::new(ViewersParams {}).unwrap();
        for event in [Native, Open, Resize, Passive] {
            v.apply(event)?;
        }
        assert!(!v.state().owns);
        assert_eq!(v.state().resizes, 0);
        for event in [Take, Passive, Take] {
            v.apply(event)?;
        }
        assert_eq!(v.state().resizes, 1);
        v.apply(Native)?;
        assert!(!v.state().owns);
        v.apply(NativeClosed)?;
        assert!(v.state().owns);
        v.apply(Close)?;
        assert!(!v.state().owns);
        Ok(())
    }
}
