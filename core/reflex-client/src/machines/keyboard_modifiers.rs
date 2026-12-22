//! Nimvo-style virtual keyboard modifier state machine.
//!
//! State encodings for Ctrl, Option/Alt, Command/Meta, Shift, and Fn:
//! - `0`: Idle
//! - `1`: OneShot (cleared automatically when a key chord is emitted)
//! - `2`: Locked (preserved across key chords until tapped again or blurred/disconnected)
//!
//! Guarantees:
//! - Emitting a key chord clears every `OneShot` modifier to `Idle` while keeping every `Locked` modifier.
//! - Blur (focus-loss) and Disconnect clear ALL active modifiers and CapsLock (zero stuck keys).
//! - Shift tap cycles `Idle -> OneShot -> Idle` (never locks accidentally); `HoldShift` locks Shift.
//! - `ToggleCaps` toggles `caps_lock` independently of chord emission.

use gdp_wired_macros::{gdp_rule, GdpChoice};
use reflex_wire::{ModifierMode, ModifierSnapshot};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum ModEvent {
    TapCtrl = 0,
    TapAlt = 1,
    TapCmd = 2,
    TapShift = 3,
    HoldShift = 4,
    TapFn = 5,
    ToggleCaps = 6,
    EmitChord = 7,
    Blur = 8,
    Disconnect = 9,
}

gdp_rule! {
    pub rule KeyboardModifiers {
        inputs {
            event: ModEvent
        }
        state {
            ctrl: Nat = 0,
            alt: Nat = 0,
            cmd: Nat = 0,
            shift: Nat = 0,
            func: Nat = 0,
            caps_lock: Bool = false
        }
        flags {
            clear_all = event == ModEvent::Blur || event == ModEvent::Disconnect;
            emit = event == ModEvent::EmitChord;
        }
        step {
            ctrl = if clear_all {
                0
            } else if emit {
                if ctrl == 2 { 2 } else { 0 }
            } else if event == ModEvent::TapCtrl {
                if ctrl == 2 { 0 } else { ctrl + 1 }
            } else {
                ctrl
            };
            alt = if clear_all {
                0
            } else if emit {
                if alt == 2 { 2 } else { 0 }
            } else if event == ModEvent::TapAlt {
                if alt == 2 { 0 } else { alt + 1 }
            } else {
                alt
            };
            cmd = if clear_all {
                0
            } else if emit {
                if cmd == 2 { 2 } else { 0 }
            } else if event == ModEvent::TapCmd {
                if cmd == 2 { 0 } else { cmd + 1 }
            } else {
                cmd
            };
            shift = if clear_all {
                0
            } else if emit {
                if shift == 2 { 2 } else { 0 }
            } else if event == ModEvent::TapShift {
                if shift == 0 { 1 } else { 0 }
            } else if event == ModEvent::HoldShift {
                2
            } else {
                shift
            };
            func = if clear_all {
                0
            } else if emit {
                if func == 2 { 2 } else { 0 }
            } else if event == ModEvent::TapFn {
                if func == 2 { 0 } else { func + 1 }
            } else {
                func
            };
            caps_lock = if clear_all {
                false
            } else if event == ModEvent::ToggleCaps {
                !caps_lock
            } else {
                caps_lock
            };
        }
        law valid_ctrl("ctrl stays in Idle(0)..=Locked(2)") { ctrl <= 2 }
        law valid_alt("alt stays in Idle(0)..=Locked(2)") { alt <= 2 }
        law valid_cmd("cmd stays in Idle(0)..=Locked(2)") { cmd <= 2 }
        law valid_shift("shift stays in Idle(0)..=Locked(2)") { shift <= 2 }
        law valid_func("func stays in Idle(0)..=Locked(2)") { func <= 2 }
        step_law emit_clears_oneshot_ctrl("emitting a chord clears one-shot Ctrl") {
            when { event == ModEvent::EmitChord && ctrl == 1 }
            then { after.ctrl == 0 }
        }
        step_law emit_clears_oneshot_alt("emitting a chord clears one-shot Alt") {
            when { event == ModEvent::EmitChord && alt == 1 }
            then { after.alt == 0 }
        }
        step_law emit_clears_oneshot_cmd("emitting a chord clears one-shot Cmd") {
            when { event == ModEvent::EmitChord && cmd == 1 }
            then { after.cmd == 0 }
        }
        step_law emit_clears_oneshot_shift("emitting a chord clears one-shot Shift") {
            when { event == ModEvent::EmitChord && shift == 1 }
            then { after.shift == 0 }
        }
        step_law emit_keeps_locked_ctrl("emitting a chord preserves locked Ctrl") {
            when { event == ModEvent::EmitChord && ctrl == 2 }
            then { after.ctrl == 2 }
        }
        step_law emit_keeps_locked_alt("emitting a chord preserves locked Alt") {
            when { event == ModEvent::EmitChord && alt == 2 }
            then { after.alt == 2 }
        }
        step_law emit_keeps_locked_cmd("emitting a chord preserves locked Cmd") {
            when { event == ModEvent::EmitChord && cmd == 2 }
            then { after.cmd == 2 }
        }
        step_law emit_keeps_locked_shift("emitting a chord preserves locked Shift") {
            when { event == ModEvent::EmitChord && shift == 2 }
            then { after.shift == 2 }
        }
        step_law emit_keeps_locked_func("emitting a chord preserves locked Fn") {
            when { event == ModEvent::EmitChord && func == 2 }
            then { after.func == 2 }
        }
        step_law emit_preserves_caps("emitting a chord preserves CapsLock state") {
            when { event == ModEvent::EmitChord }
            then { (after.caps_lock && before.caps_lock) || (!after.caps_lock && !before.caps_lock) }
        }
        step_law blur_clears_everything("focus loss clears every modifier and CapsLock") {
            when { event == ModEvent::Blur }
            then { after.ctrl == 0 && after.alt == 0 && after.cmd == 0 && after.shift == 0 && after.func == 0 && !after.caps_lock }
        }
        step_law disconnect_clears_everything("disconnect clears every modifier and CapsLock") {
            when { event == ModEvent::Disconnect }
            then { after.ctrl == 0 && after.alt == 0 && after.cmd == 0 && after.shift == 0 && after.func == 0 && !after.caps_lock }
        }
        step_law shift_tap_never_locks("tapping Shift never locks it") {
            when { event == ModEvent::TapShift }
            then { after.shift <= 1 }
        }
        step_law shift_hold_locks("holding Shift always locks it") {
            when { event == ModEvent::HoldShift }
            then { after.shift == 2 }
        }
        step_law caps_toggle_flips("ToggleCaps flips CapsLock") {
            when { event == ModEvent::ToggleCaps }
            then { (after.caps_lock && !before.caps_lock) || (!after.caps_lock && before.caps_lock) }
        }
    }
}

fn decode_mode(v: u64) -> ModifierMode {
    match v {
        1 => ModifierMode::OneShot,
        2 => ModifierMode::Locked,
        _ => ModifierMode::Idle,
    }
}

impl KeyboardModifiers {
    pub fn fresh() -> Self {
        Self::new(KeyboardModifiersParams {}).expect("KeyboardModifiers has no failing params")
    }

    pub fn apply(&mut self, event: ModEvent) {
        self.step(KeyboardModifiersInput { event })
            .expect("KeyboardModifiers step is total");
    }

    pub fn snapshot(&self) -> ModifierSnapshot {
        let s = self.state();
        ModifierSnapshot {
            shift: decode_mode(s.shift),
            control: decode_mode(s.ctrl),
            option_alt: decode_mode(s.alt),
            command_meta: decode_mode(s.cmd),
            function: decode_mode(s.func),
            caps_lock: s.caps_lock,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdp_wired::prelude::*;

    #[test]
    fn keyboard_modifiers_proven_and_audited() {
        let t0 = std::time::Instant::now();
        let m = KeyboardModifiers::machine();
        let laws = KeyboardModifiers::laws();
        let steps = KeyboardModifiers::step_laws();
        let v = prove_steps(&m, &laws, &steps);
        eprintln!("KeyboardModifiers prove_steps: {:?} (proven={} checked={} assumes={})", t0.elapsed(), v.proven, v.checked, v.assumes.len());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        let t1 = std::time::Instant::now();
        let audit = audit_rule(&m, &laws, &steps, &mut Default::default());
        eprintln!("KeyboardModifiers audit_rule: {:?} (clean={})", t1.elapsed(), audit.clean);
        assert!(audit.clean, "audit issues: {audit:?}");
    }

    #[test]
    fn broken_variant_sticky_oneshot_is_refuted() {
        let mut m = KeyboardModifiers::machine();
        // Bug: Ctrl stays unchanged on EmitChord instead of clearing OneShot.
        m.step.state.as_mut().unwrap().insert(
            "ctrl".into(),
            gdp_wired_ir::E::var("ctrl"),
        );
        let v = prove_steps(&m, &KeyboardModifiers::laws(), &KeyboardModifiers::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_blur_leaves_locked_shift_is_refuted() {
        let mut m = KeyboardModifiers::machine();
        m.step.state.as_mut().unwrap().insert(
            "shift".into(),
            gdp_wired_ir::E::konst(2),
        );
        let v = prove_steps(&m, &KeyboardModifiers::laws(), &KeyboardModifiers::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
}
