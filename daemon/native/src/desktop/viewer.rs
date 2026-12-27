//! Voxl 0.4.1 reports the selected display's usable logical modes on stderr,
//! after filtering by HiDPI, refresh rate and the encoder budget. It accepts
//! only a bounding box over the socket. Asking for an exact streamed mode
//! makes its largest-fitting-area rule pick that mode without changing macOS
//! settings outside the lifetime of the stream.
use super::*;

type Size = (u32, u32);
pub(super) type ModeList = tokio::sync::watch::Sender<Vec<Size>>;
type ModeUpdates = tokio::sync::watch::Receiver<Vec<Size>>;

fn size(s: &str, separator: char) -> Option<Size> {
    let (w, h) = s.split_once(separator)?;
    let w = w.parse().ok()?;
    let h = h.parse().ok()?;
    ((1..=32768).contains(&w) && (1..=32768).contains(&h)).then_some((w, h))
}

pub(super) fn modes(line: &str) -> Option<Vec<Size>> {
    let (_, list) = line.split_once("display modes: ")?;
    let modes: Vec<_> = list
        .split(',')
        .filter_map(|s| size(s.trim().split('\x1b').next()?, 'x'))
        .collect();
    (!modes.is_empty()).then_some(modes)
}

#[derive(Default)]
pub(super) struct ViewerSize {
    capture: Option<f64>,
    displays: Value,
    pending: Option<String>,
}

impl ViewerSize {
    // Keep Voxl's actual capture scale even when the viewer prefers a
    // different number of streamed pixels per CSS pixel. A new hello can
    // select a different monitor, including one without dynamic modes.
    pub(super) fn hello(&mut self, text: &str, preference: &Value) -> Option<String> {
        let mut msg: Value = serde_json::from_str(text).ok()?;
        if msg["t"] != "hello" {
            return None;
        }
        self.displays = msg["displays"].clone();
        self.capture = msg["resize"]["scale"]
            .as_f64()
            .filter(|v| (0.25..=4.).contains(v));
        if self.capture.is_none() {
            self.pending = None;
            return None;
        }
        let scale = preference["resizeScale"]
            .as_f64()
            .filter(|v| (0.5..=2.).contains(v))?;
        msg["resize"]["scale"] = json!(scale);
        Some(msg.to_string())
    }

    // Voxl retires the current sockets on a display change. Invalidate the
    // old list before forwarding ds so a reconnect never uses the old monitor.
    pub(super) fn switch(&mut self, command: &str, modes: &ModeList) {
        let Some(id) = command
            .strip_prefix("ds,")
            .and_then(|s| s.parse::<u32>().ok())
        else {
            return;
        };
        if self.displays["selected"] != id
            && self.displays["available"]
                .as_array()
                .is_some_and(|list| list.iter().any(|item| item["id"] == id))
        {
            self.pending = None;
            modes.send_replace(Vec::new());
        }
    }

    // stderr and WebSocket delivery are independent. Give diagnostics a
    // short head start, then forward a fallback and retain only the newest
    // request for replay if the mode list arrives after the deadline.
    pub(super) async fn request(
        &mut self,
        command: &str,
        modes: &mut ModeUpdates,
    ) -> Option<String> {
        self.capture?;
        size(command.strip_prefix("sz,")?, ',')?;
        if self.pending.is_none() && modes.borrow().is_empty() {
            let _ = timeout(
                Duration::from_millis(80),
                modes.wait_for(|list| !list.is_empty()),
            )
            .await;
        }
        let list = modes.borrow_and_update();
        self.pending = list.is_empty().then(|| command.to_owned());
        self.command(command, &list)
    }

    pub(super) fn pending(&self) -> bool {
        self.pending.is_some()
    }

    pub(super) fn retry(&mut self, modes: &[Size]) -> Option<String> {
        let command = self.pending.take()?;
        if modes.is_empty() {
            return None;
        }
        self.command(&command, modes)
    }

    pub(super) fn command(&self, command: &str, modes: &[Size]) -> Option<String> {
        let scale = self.capture?;
        let (w, h) = size(command.strip_prefix("sz,")?, ',')?;
        // Match the even pixel rounding used by Voxl's 4:2:0 encoder.
        let pixels = |points: u32| ((points as f64 * scale).round() as u32) & !1;
        let candidates = modes
            .iter()
            .map(|&(x, y)| (pixels(x), pixels(y)))
            .filter(|&(x, y)| x >= 640 && y >= 480);
        // Fraction of the viewer lost to letterboxing or pillarboxing.
        let bars = |(x, y): Size| {
            let a = f64::from(x) * f64::from(h);
            let b = f64::from(y) * f64::from(w);
            1. - a.min(b) / a.max(b)
        };
        // Avoid trading a clean desktop for a tiny mode to shave a narrow
        // border. Penalize severe upscaling, bounded so a mismatched monitor
        // orientation cannot outweigh the viewer's shape.
        let area = f64::from(w) * f64::from(h);
        let ratio = |(x, y): Size| f64::from(x) * f64::from(y) / area;
        let cost = |mode| bars(mode) + (2. / 3. - ratio(mode).sqrt()).clamp(0., 1. / 6.);
        let best = candidates.clone().map(cost).reduce(f64::min);
        if let Some(best) = best {
            // Treat sub-percent aspect differences (including even rounding)
            // as equivalent, then honor the requested size in either direction.
            let distance = |mode| {
                let delta = ratio(mode).ln();
                if delta < 0. {
                    -delta * 1.1
                } else {
                    delta
                }
            };
            let (x, y) = candidates
                .filter(|&mode| cost(mode) <= best + 0.005)
                .min_by(|&a, &b| {
                    distance(a)
                        .total_cmp(&distance(b))
                        .then_with(|| bars(a).total_cmp(&bars(b)))
                })?;
            return Some(format!("sz,{x},{y}"));
        }
        // Older Voxl builds may not log their modes. Preserve the aspect
        // ratio while lifting a small phone above minimum desktop dimensions.
        let min_width = if w < h {
            (800. * scale).max(640.)
        } else {
            640.
        };
        let factor = (min_width / f64::from(w)).max(480. / f64::from(h));
        if factor <= 1. || f64::from(w.max(h)) * factor > 16384. {
            return None;
        }
        Some(format!(
            "sz,{:.0},{:.0}",
            f64::from(w) * factor,
            f64::from(h) * factor
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn select_by_aspect_before_area_in_both_orientations() {
        let modes = modes("[INFO voxl::mac::screen] display modes: 800x600, 800x1200, 900x1600, 800x1732, 1732x800, 1600x900, 1200x800, 1024x1024").unwrap();
        let viewer = ViewerSize {
            capture: Some(1.),
            ..Default::default()
        };
        for (input, expected) in [
            ("sz,390,844", "sz,800,1732"),
            ("sz,844,390", "sz,1732,800"),
            ("sz,1440,2560", "sz,900,1600"),
            ("sz,1920,1080", "sz,1600,900"),
            ("sz,744,1133", "sz,800,1200"),
            ("sz,1133,744", "sz,1200,800"),
            ("sz,880,902", "sz,1024,1024"),
        ] {
            assert_eq!(viewer.command(input, &modes).as_deref(), Some(expected));
        }
    }

    #[test]
    fn custom_scale_and_monitor_changes() {
        let mut viewer = ViewerSize::default();
        let pref = json!({"resizeScale":1.5});
        let modes = [(800, 1200), (1200, 1800)];
        let hello = viewer
            .hello(r#"{"t":"hello","resize":{"scale":1.333},"w":2000}"#, &pref)
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&hello).unwrap(),
            json!({"t":"hello","resize":{"scale":1.5},"w":2000})
        );
        assert_eq!(
            viewer.command("sz,585,880", &modes).as_deref(),
            Some("sz,1066,1600")
        );
        assert_eq!(
            viewer.command("sz,1600,2400", &modes).as_deref(),
            Some("sz,1600,2398")
        );
        viewer.hello(r#"{"t":"hello","resize":{"scale":2}}"#, &Value::Null);
        assert_eq!(
            viewer.command("sz,585,880", &modes).as_deref(),
            Some("sz,1600,2400")
        );
        viewer.hello(r#"{"t":"hello"}"#, &pref);
        assert!(viewer.command("sz,585,880", &modes).is_none());
    }

    #[test]
    fn matched_retina_uses_backing_pixels_in_both_orientations() {
        let mut viewer = ViewerSize::default();
        viewer.hello(
            r#"{"t":"hello","resize":{"scale":2}}"#,
            &json!({"resizeScale":0}),
        );
        let modes = [
            (1920, 1080),
            (1280, 720),
            (800, 1732),
            (1732, 800),
            (800, 1218),
        ];
        for (request, expected) in [
            ("sz,3840,2160", "sz,3840,2160"),
            ("sz,780,1688", "sz,1600,3464"),
            ("sz,1688,780", "sz,3464,1600"),
            ("sz,1488,2266", "sz,1600,2436"),
        ] {
            assert_eq!(viewer.command(request, &modes).as_deref(), Some(expected));
        }
    }

    #[test]
    fn betterdisplay_modes_cover_phones_tablets_and_folds_at_retina_scale() {
        let script = include_str!("../../../../scripts/betterdisplay-viewer.sh");
        let output = std::process::Command::new("bash")
            .args(["-c", script, "betterdisplay-viewer", "--modes"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let list = String::from_utf8(output.stdout).unwrap();
        let modes = modes(&format!("display modes: {list}")).unwrap();
        assert!(modes.len() <= 32);
        assert_eq!(modes[0], (1920, 1080));
        assert!(modes.contains(&(3840, 2160)));
        assert!(modes.contains(&(800, 1218)));
        for (scale, budget) in [
            (1., 2_073_600.),
            (1.4, 4_096_000.),
            (1.69, 4_096_000.),
            (2., 6_144_000.),
        ] {
            let eligible: Vec<_> = modes
                .iter()
                .copied()
                .filter(|&(x, y)| x >= 800 && f64::from(x * y) * scale * scale <= budget)
                .collect();
            let viewer = ViewerSize {
                capture: Some(scale),
                ..Default::default()
            };
            for (w, h) in [
                (390, 844),
                (412, 915),
                (768, 1024),
                (744, 1133),
                (800, 1132),
                (800, 800),
                (1440, 900),
                (1920, 1080),
            ] {
                for (w, h) in [(w, h), (h, w)] {
                    let cmd = viewer.command(&format!("sz,{w},{h}"), &eligible).unwrap();
                    let (x, y) = size(cmd.strip_prefix("sz,").unwrap(), ',').unwrap();
                    assert!(
                        (f64::from(x * h) / f64::from(y * w) - 1.).abs() < 0.006,
                        "{w}x{h} at {scale} selected {cmd}"
                    );
                }
            }
        }
    }

    #[test]
    fn relay_preference_is_applied_by_the_target_bridge() {
        let base = &settings::PRESETS["sharp"];
        let hub = json!({"enableResize":true,"resizeScale":1.5});
        let forwarded = settings::viewer_resize(&hub);
        let target = settings::for_viewer(base, Some(&forwarded));
        let mut viewer = ViewerSize::default();
        let outgoing = viewer
            .hello(
                r#"{"t":"hello","resize":{"scale":1.25}}"#,
                &settings::viewer_resize(&target),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&outgoing).unwrap()["resize"]["scale"],
            1.5
        );
        assert_eq!(
            viewer.command("sz,585,1266", &[(800, 1732)]).as_deref(),
            Some("sz,1000,2164")
        );
        assert_eq!(base["enableResize"], false);
    }

    #[test]
    fn fractional_capture_round_trips_through_voxl_fit() {
        let modes = [(800, 1200), (1200, 1800), (1920, 1080)];
        for scale in [1.333_f64, 4. / 3., 1.707231284510334, 2.] {
            let mut viewer = ViewerSize::default();
            let hello = json!({"t":"hello","resize":{"scale":scale}});
            viewer.hello(&hello.to_string(), &json!({"resizeScale":1.}));
            let command = viewer.command("sz,2400,3600", &modes).unwrap();
            let (w, h) = size(&command[3..], ',').unwrap();
            // Voxl fits the largest eligible area within both limits.
            let px = |n| (f64::from(n) * scale).round() as u32 & !1;
            let fitted = modes
                .into_iter()
                .filter(|&(x, y)| px(x) <= w && px(y) <= h)
                .max_by_key(|&(x, y)| px(x) * px(y));
            assert_eq!(fitted, Some((1200, 1800)));
        }
    }

    #[test]
    fn avoid_severe_upscaling_and_preserve_landscape_fallback() {
        let mut viewer = ViewerSize {
            capture: Some(1.),
            ..Default::default()
        };
        for (input, tiny) in [("sz,1500,1000", (720, 480)), ("sz,1920,1100", (840, 480))] {
            assert_eq!(
                viewer.command(input, &[tiny, (1920, 1080)]).as_deref(),
                Some("sz,1920,1080")
            );
        }
        assert!(viewer.command("sz,1280,720", &[]).is_none());
        viewer.capture = Some(2.);
        assert!(viewer.command("sz,1920,1080", &[]).is_none());
    }

    #[tokio::test]
    async fn late_modes_replay_only_latest_request_and_clear_on_switch() {
        assert!(modes("display modes: none").is_none());
        let list = modes("display modes: 800x1200, 1200x800\x1b[0m").unwrap();
        assert_eq!(list.len(), 2);
        let (tx, mut rx) = tokio::sync::watch::channel(Vec::new());
        let mut viewer = ViewerSize::default();
        viewer.hello(r#"{"t":"hello","resize":{"scale":1},"displays":{"selected":1,"available":[{"id":1},{"id":2}]}}"#, &Value::Null);
        viewer.request("sz,390,844", &mut rx).await;
        assert!(viewer.pending());
        viewer.request("sz,844,390", &mut rx).await;
        tx.send_replace(list);
        rx.changed().await.unwrap();
        assert_eq!(
            viewer.retry(&rx.borrow_and_update()).as_deref(),
            Some("sz,1200,800")
        );
        assert!(!viewer.pending());
        viewer.switch("ds,1", &tx);
        viewer.switch("ds,99", &tx);
        assert_eq!(rx.borrow().len(), 2);
        viewer.switch("ds,2", &tx);
        assert!(rx.borrow().is_empty());
        let mut next = ViewerSize {
            capture: Some(1.5),
            ..Default::default()
        };
        let mut fresh = tx.subscribe();
        let (sized, _) = tokio::join!(next.request("sz,390,844", &mut fresh), async {
            tokio::task::yield_now().await;
            tx.send_replace(vec![(800, 1732)]);
        });
        assert_eq!(sized.as_deref(), Some("sz,1200,2598"));
        assert!(!next.pending());
    }

    #[test]
    fn fallback_and_unrelated_messages() {
        let viewer = ViewerSize {
            capture: Some(1.),
            ..Default::default()
        };
        assert_eq!(
            viewer.command("sz,390,844", &[]).as_deref(),
            Some("sz,800,1731")
        );
        assert_eq!(
            viewer.command("sz,844,390", &[]).as_deref(),
            Some("sz,1039,480")
        );
        for cmd in ["sz,900,1440", "sz,0,20", "mi,1", "sz,2,3,4", "sz,1,32768"] {
            assert!(viewer.command(cmd, &[]).is_none());
        }
    }
}
