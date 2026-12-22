//! Formally verified Nimvo × Meniscus remote control, gesture, 350ms drag-lock,
//! 5-posture foldable, zoom scrubber + Fit, 3-capsule hotbar, Mac Mic, and live
//! dictation overlay state machine (`docs/mobile-nimvo-ux-spec.md` Sections 4–6).
//!
//! Encodings:
//! - `pointer_mode`: `0 = DedicatedTrackpad`, `1 = ScreenAsTrackpad`, `2 = DirectTouch`
//! - `posture`: `0 = FoldedCover`, `1 = Clamshell90`, `2 = UnfoldedFlat`, `3 = RegularPortrait`, `4 = ExternalInput`
//! - `hotbar_state`: `0 = Hidden`, `1 = CollapsedPill`, `2 = ExpandedThreeCapsule`
//! - `dictation`: `0 = Idle`, `1 = Listening`, `2 = Transcribing`, `3 = Review`
//! - `last_dictation_commit`: `0 = None`, `1 = Cancelled`, `2 = CommitOnly (✓)`, `3 = CommitAndReturn (↵)`
//!
//! Guarantees proven by `gdp-wired` (zero `assumes`):
//! - Active gesture owners (`trackpad_active`, `direct_active`, `zoom_pan_active`, `dictation_active`)
//!   are strictly mutually exclusive.
//! - 350ms Long-Press Drag Lock (`drag_locked`) only engages when `hold_ms >= 350` in a trackpad mode
//!   (`pointer_mode <= 1`) with no active dictation or zoom gesture, and releases cleanly on tap/Fit/mode change.
//! - Zoom scrubber is visible iff `zoom_pct > 100` (clamped `100..=400`), and `Fit` always resets
//!   `zoom_pct == 100`, clears `zoom_scrubber_visible`, clears `zoom_pan_active`, and releases `drag_locked`.
//! - 3-capsule hotbar pinning enforces `hotbar_pinned => hotbar_state == 2`; hiding/collapsing respects pin.
//! - On-device dictation always takes priority over live Mac Mic passthrough (`!(dictation > 0 && mac_mic_live)`).
//! - Posture transitions preserve active dictation cleanly without losing state.

use gdp_wired_macros::{gdp_rule, GdpChoice};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum ControlEvent {
    SetDedicatedTrackpad = 0,
    SetScreenAsTrackpad = 1,
    SetDirectTouch = 2,
    PostureFoldedCover = 3,
    PostureClamshell90 = 4,
    PostureUnfoldedFlat = 5,
    PostureRegularPortrait = 6,
    PostureExternalInput = 7,
    PinchOrScrubZoom = 8,
    Fit = 9,
    BeginTrackpadGesture = 10,
    LongPressDragLock = 11,
    ReleaseDragLock = 12,
    BeginDirectTouchGesture = 13,
    BeginZoomPanGesture = 14,
    EndPointerGesture = 15,
    ExpandHotbar = 16,
    CollapseHotbar = 17,
    HideHotbar = 18,
    TogglePinHotbar = 19,
    DictationStart = 20,
    DictationStopListening = 21,
    DictationReady = 22,
    DictationCommitOnly = 23,
    DictationCommitAndReturn = 24,
    DictationCancel = 25,
    ToggleMacMic = 26,
}

gdp_rule! {
    pub rule RemoteControlMode {
        inputs {
            event: ControlEvent,
            target_zoom: Nat,
            hold_ms: Nat
        }
        state {
            pointer_mode: Nat = 0,
            posture: Nat = 3,
            zoom_pct: Nat = 100,
            zoom_scrubber_visible: Bool = false,
            drag_locked: Bool = false,
            hotbar_state: Nat = 2,
            hotbar_pinned: Bool = false,
            dictation: Nat = 0,
            last_dictation_commit: Nat = 0,
            mac_mic_live: Bool = false,
            trackpad_active: Bool = false,
            direct_active: Bool = false,
            zoom_pan_active: Bool = false,
            dictation_active: Bool = false
        }
        flags {
            no_gesture = !trackpad_active && !direct_active && !zoom_pan_active && !dictation_active;
            can_zoom = event == ControlEvent::PinchOrScrubZoom && dictation == 0;
            can_begin_trackpad = event == ControlEvent::BeginTrackpadGesture
                && dictation == 0
                && pointer_mode <= 1
                && no_gesture;
            can_drag_lock = event == ControlEvent::LongPressDragLock
                && hold_ms >= 350
                && dictation == 0
                && pointer_mode <= 1
                && !direct_active
                && !zoom_pan_active
                && !dictation_active;
            can_begin_direct = event == ControlEvent::BeginDirectTouchGesture
                && dictation == 0
                && pointer_mode == 2
                && !drag_locked
                && no_gesture;
            can_begin_zoom_pan = event == ControlEvent::BeginZoomPanGesture
                && dictation == 0
                && zoom_pct > 100
                && !drag_locked
                && no_gesture;
            can_start_dictation = event == ControlEvent::DictationStart && dictation == 0;
            can_stop_listening = event == ControlEvent::DictationStopListening && dictation == 1;
            can_dictation_ready = event == ControlEvent::DictationReady && dictation == 2;
            do_commit_only = event == ControlEvent::DictationCommitOnly && dictation > 0;
            do_commit_return = event == ControlEvent::DictationCommitAndReturn && dictation > 0;
            do_cancel_dictation = event == ControlEvent::DictationCancel && dictation > 0;
            do_end_dictation = do_commit_only || do_commit_return || do_cancel_dictation;
            mode_or_posture_change = event == ControlEvent::SetDedicatedTrackpad
                || event == ControlEvent::SetScreenAsTrackpad
                || event == ControlEvent::SetDirectTouch
                || event == ControlEvent::PostureFoldedCover
                || event == ControlEvent::PostureClamshell90
                || event == ControlEvent::PostureUnfoldedFlat
                || event == ControlEvent::PostureRegularPortrait
                || event == ControlEvent::PostureExternalInput;
            clear_pointer_gestures = mode_or_posture_change
                || can_zoom
                || event == ControlEvent::Fit
                || event == ControlEvent::EndPointerGesture
                || event == ControlEvent::ReleaseDragLock
                || can_start_dictation;
            can_toggle_mac_mic = event == ControlEvent::ToggleMacMic && dictation == 0;
        }
        step {
            posture = if event == ControlEvent::PostureFoldedCover {
                0
            } else if event == ControlEvent::PostureClamshell90 {
                1
            } else if event == ControlEvent::PostureUnfoldedFlat {
                2
            } else if event == ControlEvent::PostureRegularPortrait {
                3
            } else if event == ControlEvent::PostureExternalInput {
                4
            } else {
                posture
            };
            pointer_mode = if event == ControlEvent::SetDedicatedTrackpad
                || event == ControlEvent::PostureFoldedCover
                || event == ControlEvent::PostureClamshell90
                || event == ControlEvent::PostureRegularPortrait
            {
                0
            } else if event == ControlEvent::SetScreenAsTrackpad
                || event == ControlEvent::PostureUnfoldedFlat
                || event == ControlEvent::PostureExternalInput
            {
                1
            } else if event == ControlEvent::SetDirectTouch {
                2
            } else {
                pointer_mode
            };
            zoom_pct = if event == ControlEvent::Fit {
                100
            } else if can_zoom {
                if target_zoom < 100 {
                    100
                } else if target_zoom > 400 {
                    400
                } else {
                    target_zoom
                }
            } else {
                zoom_pct
            };
            zoom_scrubber_visible = if event == ControlEvent::Fit {
                false
            } else if can_zoom {
                target_zoom > 100
            } else {
                zoom_scrubber_visible
            };
            drag_locked = if clear_pointer_gestures {
                false
            } else if can_drag_lock {
                true
            } else {
                drag_locked
            };
            hotbar_pinned = if event == ControlEvent::TogglePinHotbar {
                !hotbar_pinned
            } else {
                hotbar_pinned
            };
            hotbar_state = if event == ControlEvent::ExpandHotbar
                || event == ControlEvent::PostureUnfoldedFlat
                || (event == ControlEvent::TogglePinHotbar && !hotbar_pinned)
            {
                2
            } else if event == ControlEvent::CollapseHotbar && !hotbar_pinned {
                1
            } else if (event == ControlEvent::HideHotbar || event == ControlEvent::PostureExternalInput)
                && !hotbar_pinned
            {
                0
            } else {
                hotbar_state
            };
            dictation = if can_start_dictation {
                1
            } else if can_stop_listening {
                2
            } else if can_dictation_ready {
                3
            } else if do_end_dictation {
                0
            } else {
                dictation
            };
            last_dictation_commit = if do_cancel_dictation {
                1
            } else if do_commit_only {
                2
            } else if do_commit_return {
                3
            } else if can_start_dictation {
                0
            } else {
                last_dictation_commit
            };
            mac_mic_live = if can_start_dictation {
                false
            } else if can_toggle_mac_mic {
                !mac_mic_live
            } else {
                mac_mic_live
            };
            trackpad_active = if clear_pointer_gestures {
                false
            } else if can_begin_trackpad || can_drag_lock {
                true
            } else {
                trackpad_active
            };
            direct_active = if clear_pointer_gestures {
                false
            } else if can_begin_direct {
                true
            } else {
                direct_active
            };
            zoom_pan_active = if clear_pointer_gestures {
                false
            } else if can_begin_zoom_pan {
                true
            } else {
                zoom_pan_active
            };
            dictation_active = if can_start_dictation {
                true
            } else if do_end_dictation {
                false
            } else {
                dictation_active
            };
        }
        law valid_pointer_mode("pointer_mode stays in 0..=2") { pointer_mode <= 2 }
        law valid_posture("posture stays in 0..=4") { posture <= 4 }
        law valid_hotbar("hotbar_state stays in 0..=2") { hotbar_state <= 2 }
        law valid_dictation("dictation stays in 0..=3") { dictation <= 3 }
        law valid_commit("last_dictation_commit stays in 0..=3") { last_dictation_commit <= 3 }
        law zoom_min("zoom factor is at least 100%") { zoom_pct >= 100 }
        law zoom_max("zoom factor is at most 400%") { zoom_pct <= 400 }
        law scrubber_implies_zoomed("Zoom Scrubber bar visible implies zoom_pct > 100") {
            zoom_scrubber_visible => (zoom_pct > 100)
        }
        law zoomed_implies_scrubber("zoom_pct > 100 implies Zoom Scrubber bar visible") {
            (zoom_pct > 100) => zoom_scrubber_visible
        }
        law pinned_hotbar_expanded("a pinned 3-capsule hotbar is always fully expanded") {
            hotbar_pinned => (hotbar_state == 2)
        }
        law excl_trackpad_direct("trackpad and direct gestures are mutually exclusive") {
            !(trackpad_active && direct_active)
        }
        law excl_trackpad_zoom("trackpad and zoom-pan gestures are mutually exclusive") {
            !(trackpad_active && zoom_pan_active)
        }
        law excl_trackpad_dictation("trackpad and dictation overlay are mutually exclusive") {
            !(trackpad_active && dictation_active)
        }
        law excl_direct_zoom("direct and zoom-pan gestures are mutually exclusive") {
            !(direct_active && zoom_pan_active)
        }
        law excl_direct_dictation("direct and dictation overlay are mutually exclusive") {
            !(direct_active && dictation_active)
        }
        law excl_zoom_dictation("zoom-pan and dictation overlay are mutually exclusive") {
            !(zoom_pan_active && dictation_active)
        }
        law drag_lock_requires_trackpad_mode("drag lock requires DedicatedTrackpad or ScreenAsTrackpad") {
            drag_locked => (pointer_mode <= 1)
        }
        law drag_lock_requires_trackpad_active("drag lock implies trackpad_active owner") {
            drag_locked => trackpad_active
        }
        law dictation_active_implies_phase("dictation_active implies dictation > 0") {
            dictation_active => (dictation > 0)
        }
        law dictation_phase_implies_active("dictation > 0 implies dictation_active") {
            (dictation > 0) => dictation_active
        }
        law dictation_preempts_mac_mic("on-device dictation always takes priority over live Mac Mic passthrough") {
            !(dictation > 0 && mac_mic_live)
        }
        law trackpad_matches_mode("trackpad gesture requires trackpad pointer mode") {
            trackpad_active => (pointer_mode <= 1)
        }
        law direct_matches_mode("direct gesture requires DirectTouch mode") {
            direct_active => (pointer_mode == 2)
        }
        law zoom_pan_matches_zoom("zoom-pan gesture requires zoom_pct > 100") {
            zoom_pan_active => (zoom_pct > 100)
        }
        step_law fit_resets_zoom("Fit always resets zoom to 100% and hides zoom scrubber") {
            when { event == ControlEvent::Fit }
            then { after.zoom_pct == 100 && !after.zoom_scrubber_visible }
        }
        step_law fit_clears_gestures("Fit clears drag-lock and all pointer/pan gestures") {
            when { event == ControlEvent::Fit }
            then { !after.drag_locked && !after.trackpad_active && !after.direct_active && !after.zoom_pan_active }
        }
        step_law drag_lock_requires_350ms("long-press shorter than 350ms never engages drag lock") {
            when { event == ControlEvent::LongPressDragLock && hold_ms < 350 && !drag_locked }
            then { !after.drag_locked }
        }
        step_law tap_releases_drag_lock("ReleaseDragLock always releases drag lock cleanly") {
            when { event == ControlEvent::ReleaseDragLock }
            then { !after.drag_locked && !after.trackpad_active }
        }
        step_law pinned_ignores_collapse_and_hide("CollapseHotbar and HideHotbar never shrink a pinned 3-capsule hotbar") {
            when { (event == ControlEvent::CollapseHotbar || event == ControlEvent::HideHotbar) && hotbar_pinned }
            then { after.hotbar_state == 2 && after.hotbar_pinned }
        }
        step_law no_hijack_during_trackpad("DirectTouch cannot hijack an active trackpad gesture") {
            when { trackpad_active && event == ControlEvent::BeginDirectTouchGesture }
            then { after.trackpad_active && !after.direct_active }
        }
        step_law dictation_start_enters_listening("starting dictation enters Listening and stops Mac Mic") {
            when { flag::can_start_dictation }
            then { after.dictation == 1 && after.dictation_active && !after.mac_mic_live }
        }
        step_law dictation_start_clears_pointers("starting dictation clears drag-lock and pointer gestures") {
            when { flag::can_start_dictation }
            then { !after.drag_locked && !after.trackpad_active && !after.direct_active && !after.zoom_pan_active }
        }
        step_law dictation_commit_only_records_action("CommitOnly (✓) finishes dictation cleanly with action code 2") {
            when { flag::do_commit_only }
            then { after.dictation == 0 && !after.dictation_active && after.last_dictation_commit == 2 }
        }
        step_law dictation_commit_return_records_action("CommitAndReturn (↵) finishes dictation cleanly with action code 3") {
            when { flag::do_commit_return }
            then { after.dictation == 0 && !after.dictation_active && after.last_dictation_commit == 3 }
        }
        step_law posture_preserves_dictation("folding or unfolding never drops an active dictation session") {
            when {
                dictation > 0
                && (event == ControlEvent::PostureFoldedCover
                    || event == ControlEvent::PostureClamshell90
                    || event == ControlEvent::PostureUnfoldedFlat
                    || event == ControlEvent::PostureRegularPortrait)
            }
            then { after.dictation == before.dictation && after.dictation_active }
        }
    }
}

impl RemoteControlMode {
    pub fn fresh() -> Self {
        Self::new(RemoteControlModeParams {}).expect("RemoteControlMode has no failing params")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdp_wired::prelude::*;

    #[test]
    fn remote_control_mode_proven_and_audited() {
        let t0 = std::time::Instant::now();
        let m = RemoteControlMode::machine();
        let laws = RemoteControlMode::laws();
        let steps = RemoteControlMode::step_laws();
        let v = prove_steps(&m, &laws, &steps);
        eprintln!("RemoteControlMode prove_steps: {:?} (proven={} checked={} assumes={})", t0.elapsed(), v.proven, v.checked, v.assumes.len());
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        let t1 = std::time::Instant::now();
        let audit = audit_rule(&m, &laws, &steps, &mut Default::default());
        eprintln!("RemoteControlMode audit_rule: {:?} (clean={})", t1.elapsed(), audit.clean);
        assert!(audit.clean, "audit issues: {audit:?}");
    }

    #[test]
    fn broken_variant_overlapping_gestures_is_refuted() {
        let mut m = RemoteControlMode::machine();
        m.step.state.as_mut().unwrap().insert(
            "direct_active".into(),
            gdp_wired_ir::E::konst(1),
        );
        let v = prove_steps(&m, &RemoteControlMode::laws(), &RemoteControlMode::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_drag_lock_under_350ms_is_refuted() {
        let mut m = RemoteControlMode::machine();
        m.step.state.as_mut().unwrap().insert(
            "drag_locked".into(),
            gdp_wired_ir::E::konst(1),
        );
        let v = prove_steps(&m, &RemoteControlMode::laws(), &RemoteControlMode::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_mac_mic_during_dictation_is_refuted() {
        let mut m = RemoteControlMode::machine();
        m.step.state.as_mut().unwrap().insert(
            "mac_mic_live".into(),
            gdp_wired_ir::E::konst(1),
        );
        let v = prove_steps(&m, &RemoteControlMode::laws(), &RemoteControlMode::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }

    #[test]
    fn broken_variant_fit_leaving_zoom_is_refuted() {
        let mut m = RemoteControlMode::machine();
        m.step.state.as_mut().unwrap().insert(
            "zoom_pct".into(),
            gdp_wired_ir::E::var("zoom_pct"),
        );
        let v = prove_steps(&m, &RemoteControlMode::laws(), &RemoteControlMode::step_laws());
        assert!(!v.proven && v.witness.is_some(), "{v:?}");
    }
}
