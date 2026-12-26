//! Nimvo × Meniscus remote control gesture, 350ms drag-lock, 5-posture foldable,
//! pinch zoom + Fit, 3-capsule hotbar, Mac Mic, and live dictation controller
//! backed directly by the formally proven `RemoteControlMode` state machine.

use crate::machines::{ControlEvent, RemoteControlMode, RemoteControlModeInput};
use reflex_wire::{
    ActiveGestureOwner, ControlSurfaceMode, DevicePosture, DictationCommitAction,
    DictationLifecycle, HotbarState, RemoteControlSnapshot,
};

pub struct RemoteControlController {
    machine: RemoteControlMode,
    pan_x: f32,
    pan_y: f32,
    dictation_draft: String,
    dictation_language: String,
}

impl Default for RemoteControlController {
    fn default() -> Self {
        Self::new()
    }
}

impl RemoteControlController {
    pub fn new() -> Self {
        Self {
            machine: RemoteControlMode::fresh(),
            pan_x: 0.0,
            pan_y: 0.0,
            dictation_draft: String::new(),
            dictation_language: "English".to_string(),
        }
    }

    fn step(
        &mut self,
        event: ControlEvent,
        target_zoom: u64,
        hold_ms: u64,
    ) -> RemoteControlSnapshot {
        self.machine
            .step(RemoteControlModeInput {
                event,
                target_zoom,
                hold_ms,
            })
            .expect("RemoteControlMode step is total");
        if self.machine.state().zoom_pct == 100 {
            self.pan_x = 0.0;
            self.pan_y = 0.0;
        }
        if self.machine.state().dictation == 0 {
            self.dictation_draft.clear();
        }
        self.snapshot()
    }

    pub fn set_pointer_mode(&mut self, mode: ControlSurfaceMode) -> RemoteControlSnapshot {
        let ev = match mode {
            ControlSurfaceMode::DedicatedTrackpad => ControlEvent::SetDedicatedTrackpad,
            ControlSurfaceMode::ScreenAsTrackpad => ControlEvent::SetScreenAsTrackpad,
            ControlSurfaceMode::DirectTouch => ControlEvent::SetDirectTouch,
        };
        self.step(ev, 100, 0)
    }

    pub fn set_posture(&mut self, posture: DevicePosture) -> RemoteControlSnapshot {
        let ev = match posture {
            DevicePosture::FoldedCover => ControlEvent::PostureFoldedCover,
            DevicePosture::Clamshell90 => ControlEvent::PostureClamshell90,
            DevicePosture::UnfoldedFlat => ControlEvent::PostureUnfoldedFlat,
            DevicePosture::RegularPortrait => ControlEvent::PostureRegularPortrait,
            DevicePosture::ExternalInput => ControlEvent::PostureExternalInput,
        };
        self.step(ev, 100, 0)
    }

    pub fn pinch_zoom(&mut self, zoom_pct: u32) -> RemoteControlSnapshot {
        self.step(ControlEvent::PinchZoom, u64::from(zoom_pct), 0)
    }

    pub fn pan_by(&mut self, dx: f32, dy: f32) -> RemoteControlSnapshot {
        if self.machine.state().zoom_pct > 100 && self.machine.state().dictation == 0 {
            let max_pan = ((self.machine.state().zoom_pct as f32 / 100.0) - 1.0).max(0.0);
            self.pan_x = (self.pan_x + dx).clamp(-max_pan, max_pan);
            self.pan_y = (self.pan_y + dy).clamp(-max_pan, max_pan);
        }
        self.snapshot()
    }

    pub fn fit(&mut self) -> RemoteControlSnapshot {
        self.pan_x = 0.0;
        self.pan_y = 0.0;
        self.step(ControlEvent::Fit, 100, 0)
    }

    pub fn long_press_drag_lock(&mut self, hold_ms: u32) -> RemoteControlSnapshot {
        self.step(ControlEvent::LongPressDragLock, 100, u64::from(hold_ms))
    }

    pub fn release_drag_lock(&mut self) -> RemoteControlSnapshot {
        self.step(ControlEvent::ReleaseDragLock, 100, 0)
    }

    pub fn begin_gesture(&mut self, owner: ActiveGestureOwner) -> RemoteControlSnapshot {
        let ev = match owner {
            ActiveGestureOwner::TrackpadDrag => ControlEvent::BeginTrackpadGesture,
            ActiveGestureOwner::DragLockHold => ControlEvent::LongPressDragLock,
            ActiveGestureOwner::DirectTouchPointer => ControlEvent::BeginDirectTouchGesture,
            ActiveGestureOwner::ZoomScrubberPan => ControlEvent::BeginZoomPanGesture,
            ActiveGestureOwner::DictationOverlay => ControlEvent::DictationStart,
            ActiveGestureOwner::None => ControlEvent::EndPointerGesture,
        };
        let hold_ms = if owner == ActiveGestureOwner::DragLockHold {
            350
        } else {
            0
        };
        self.step(ev, 100, hold_ms)
    }

    pub fn end_pointer_gesture(&mut self) -> RemoteControlSnapshot {
        self.step(ControlEvent::EndPointerGesture, 100, 0)
    }

    pub fn set_hotbar_state(&mut self, state: HotbarState) -> RemoteControlSnapshot {
        let ev = match state {
            HotbarState::ExpandedThreeCapsule => ControlEvent::ExpandHotbar,
            HotbarState::CollapsedPill => ControlEvent::CollapseHotbar,
            HotbarState::Hidden => ControlEvent::HideHotbar,
        };
        self.step(ev, 100, 0)
    }

    pub fn toggle_pin_hotbar(&mut self) -> RemoteControlSnapshot {
        self.step(ControlEvent::TogglePinHotbar, 100, 0)
    }

    pub fn toggle_mac_mic(&mut self) -> RemoteControlSnapshot {
        self.step(ControlEvent::ToggleMacMic, 100, 0)
    }

    pub fn set_dictation_language(&mut self, language: String) -> RemoteControlSnapshot {
        if !language.trim().is_empty() {
            self.dictation_language = language;
        }
        self.snapshot()
    }

    pub fn start_dictation(&mut self) -> RemoteControlSnapshot {
        self.dictation_draft.clear();
        self.step(ControlEvent::DictationStart, 100, 0)
    }

    pub fn stop_dictation_listening(&mut self) -> RemoteControlSnapshot {
        self.step(ControlEvent::DictationStopListening, 100, 0)
    }

    pub fn set_dictation_transcript(&mut self, text: String) -> RemoteControlSnapshot {
        if self.machine.state().dictation >= 1 {
            self.dictation_draft = text;
            if self.machine.state().dictation == 2 {
                return self.step(ControlEvent::DictationReady, 100, 0);
            }
        }
        self.snapshot()
    }

    /// `✓` button: commits dictation transcript without pressing Return.
    pub fn commit_dictation_only(&mut self) -> (String, RemoteControlSnapshot) {
        let committed = if self.machine.state().dictation > 0 {
            std::mem::take(&mut self.dictation_draft)
        } else {
            String::new()
        };
        let snap = self.step(ControlEvent::DictationCommitOnly, 100, 0);
        (committed, snap)
    }

    /// `↵` button: commits dictation transcript and signals caller to send Return.
    pub fn commit_dictation_and_return(&mut self) -> (String, RemoteControlSnapshot) {
        let committed = if self.machine.state().dictation > 0 {
            std::mem::take(&mut self.dictation_draft)
        } else {
            String::new()
        };
        let snap = self.step(ControlEvent::DictationCommitAndReturn, 100, 0);
        (committed, snap)
    }

    /// `×` button: cancels dictation cleanly without committing.
    pub fn cancel_dictation(&mut self) -> RemoteControlSnapshot {
        self.dictation_draft.clear();
        self.step(ControlEvent::DictationCancel, 100, 0)
    }

    pub fn snapshot(&self) -> RemoteControlSnapshot {
        let s = self.machine.state();
        let pointer_mode = match s.pointer_mode {
            1 => ControlSurfaceMode::ScreenAsTrackpad,
            2 => ControlSurfaceMode::DirectTouch,
            _ => ControlSurfaceMode::DedicatedTrackpad,
        };
        let posture = match s.posture {
            0 => DevicePosture::FoldedCover,
            1 => DevicePosture::Clamshell90,
            2 => DevicePosture::UnfoldedFlat,
            4 => DevicePosture::ExternalInput,
            _ => DevicePosture::RegularPortrait,
        };
        let hotbar_state = match s.hotbar_state {
            0 => HotbarState::Hidden,
            1 => HotbarState::CollapsedPill,
            _ => HotbarState::ExpandedThreeCapsule,
        };
        let gesture_owner = if s.dictation_active {
            ActiveGestureOwner::DictationOverlay
        } else if s.drag_locked {
            ActiveGestureOwner::DragLockHold
        } else if s.trackpad_active {
            ActiveGestureOwner::TrackpadDrag
        } else if s.direct_active {
            ActiveGestureOwner::DirectTouchPointer
        } else if s.zoom_pan_active {
            ActiveGestureOwner::ZoomScrubberPan
        } else {
            ActiveGestureOwner::None
        };
        let dictation_phase = match s.dictation {
            1 => DictationLifecycle::Listening,
            2 => DictationLifecycle::Transcribing,
            3 => DictationLifecycle::Review,
            _ => DictationLifecycle::Idle,
        };
        let last_dictation_commit = match s.last_dictation_commit {
            1 => DictationCommitAction::Cancelled,
            2 => DictationCommitAction::CommitOnly,
            3 => DictationCommitAction::CommitAndReturn,
            _ => DictationCommitAction::None,
        };

        RemoteControlSnapshot {
            pointer_mode,
            posture,
            zoom_pct: s.zoom_pct as u32,
            zoom_scrubber_visible: false,
            pan_x: self.pan_x,
            pan_y: self.pan_y,
            drag_locked: s.drag_locked,
            hotbar_state,
            hotbar_pinned: s.hotbar_pinned,
            gesture_owner,
            dictation_phase,
            last_dictation_commit,
            dictation_draft: self.dictation_draft.clone(),
            dictation_language: self.dictation_language.clone(),
            mac_mic_live: s.mac_mic_live,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nimvo_drag_lock_postures_hotbar_zoom_and_dictation_follow_spec() {
        let mut ctl = RemoteControlController::new();

        // Sub-350ms hold does NOT engage drag-lock; >=350ms DOES engage drag-lock.
        assert!(!ctl.long_press_drag_lock(200).drag_locked);
        let locked = ctl.long_press_drag_lock(350);
        assert!(locked.drag_locked);
        assert_eq!(locked.gesture_owner, ActiveGestureOwner::DragLockHold);
        assert!(!ctl.release_drag_lock().drag_locked);

        // UnfoldedFlat -> ScreenAsTrackpad + ExpandedThreeCapsule hotbar.
        let flat = ctl.set_posture(DevicePosture::UnfoldedFlat);
        assert_eq!(flat.pointer_mode, ControlSurfaceMode::ScreenAsTrackpad);
        assert_eq!(flat.hotbar_state, HotbarState::ExpandedThreeCapsule);

        // Zoom keeps the canvas clear and Fit resets both scale and pan.
        let zoomed = ctl.pinch_zoom(250);
        assert!(!zoomed.zoom_scrubber_visible);
        assert_eq!(zoomed.zoom_pct, 250);
        let panned = ctl.pan_by(0.25, -0.5);
        assert_eq!((panned.pan_x, panned.pan_y), (0.25, -0.5));
        let fitted = ctl.fit();
        assert_eq!((fitted.pan_x, fitted.pan_y), (0.0, 0.0));
        assert_eq!(fitted.zoom_pct, 100);
        assert!(!fitted.zoom_scrubber_visible);

        // Dictation preempts live Mac Mic and survives posture fold to Clamshell90!
        assert!(ctl.toggle_mac_mic().mac_mic_live);
        let dict = ctl.start_dictation();
        assert!(!dict.mac_mic_live);
        assert_eq!(dict.dictation_phase, DictationLifecycle::Listening);
        let folded = ctl.set_posture(DevicePosture::Clamshell90);
        assert_eq!(folded.dictation_phase, DictationLifecycle::Listening);
        ctl.set_dictation_transcript("git status".into());
        let (text, done) = ctl.commit_dictation_and_return();
        assert_eq!(text, "git status");
        assert_eq!(done.last_dictation_commit, DictationCommitAction::CommitAndReturn);
        assert_eq!(done.dictation_phase, DictationLifecycle::Idle);
    }
}
