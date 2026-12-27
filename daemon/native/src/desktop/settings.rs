use super::*;
pub(super) static PRESETS: LazyLock<Value> = LazyLock::new(|| {
    let sharp = json!({"profile":"sharp","preset":"superfast","crf":18,"minKbps":2000,"maxKbps":45000,"framerate":60,"encoderThreads":4,"adaptiveThreads":false,"paintoverCrf":12,"paintoverBurst":3,"paintoverDelayMs":120,"captureScale":0,"maxCapturePixels":4096000,"audioEnabled":true,"audioBitrate":128000,"audioBuffer":"adaptive","enableClipboard":"true","enableResize":false,"resizeScale":0,"showCursor":false,"scrollPxPerNotch":180,"stripes":1,"convertThreads":4,"coalesceUs":0,"showStats":false});
    let mut out = json!({"sharp":sharp});
    for patch in [
        json!({"profile":"balanced","crf":21,"minKbps":1500,"maxKbps":30000,"paintoverCrf":14,"paintoverDelayMs":150}),
        json!({"profile":"low-bandwidth","crf":26,"minKbps":1000,"maxKbps":12000,"framerate":30,"encoderThreads":2,"adaptiveThreads":true,"paintoverCrf":18,"paintoverBurst":2,"paintoverDelayMs":200,"maxCapturePixels":2073600,"audioBitrate":96000,"audioBuffer":"smooth"}),
        json!({"profile":"stock","preset":"ultrafast","crf":24,"maxKbps":30000,"encoderThreads":0,"paintoverCrf":16,"paintoverDelayMs":150,"audioBuffer":"low"}),
    ] {
        let mut p = sharp.clone();
        p.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        out[text(&patch, "profile")] = p;
    }
    out
});
fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.trim().parse().ok())
        .filter(|n| n.is_finite())
}
pub(super) fn truth(v: &Value) -> Option<bool> {
    v.as_bool()
        .or_else(|| v.as_f64().map(|n| n != 0.))
        .or_else(|| match v.as_str()?.trim().to_ascii_lowercase().as_str() {
            "true" | "on" | "1" | "yes" => Some(true),
            "false" | "off" | "0" | "no" => Some(false),
            _ => None,
        })
}
fn equivalent(a: &Value, b: &Value) -> bool {
    PRESETS["sharp"]
        .as_object()
        .unwrap()
        .keys()
        .filter(|k| !matches!(k.as_str(), "profile" | "showStats" | "audioBuffer"))
        .all(|k| a[k] == b[k])
}
fn normalize(raw: &Value, base: &Value) -> Value {
    let profile = text(raw, "profile").trim().to_ascii_lowercase();
    let mut v = PRESETS.get(&profile).unwrap_or(base).clone();
    v["showStats"] = base["showStats"].clone();
    for (k, l, h) in [
        ("crf", 10, 35),
        ("minKbps", 500, 25000),
        ("maxKbps", 2000, 100000),
        ("framerate", 15, 120),
        ("encoderThreads", 0, 8),
        ("paintoverCrf", 8, 30),
        ("paintoverBurst", 0, 8),
        ("paintoverDelayMs", 50, 1000),
        ("maxCapturePixels", 921600, 8294400),
        ("audioBitrate", 32000, 320000),
        ("scrollPxPerNotch", 40, 480),
        ("stripes", 1, 4),
        ("convertThreads", 1, 8),
        ("coalesceUs", 0, 16000),
    ] {
        if let Some(n) = number(&raw[k]) {
            v[k] = json!((n.round() as i64).clamp(l, h))
        }
    }
    if v["minKbps"].as_i64() > v["maxKbps"].as_i64() {
        v["maxKbps"] = v["minKbps"].clone()
    }
    if v["stripes"] == 3 {
        v["stripes"] = json!(1)
    }
    for k in ["captureScale", "resizeScale"] {
        if let Some(n) = number(&raw[k]) {
            v[k] = if n <= 0. {
                json!(0)
            } else {
                json!((n * 100.).round().clamp(50., 200.) / 100.)
            }
        }
    }
    for k in [
        "adaptiveThreads",
        "audioEnabled",
        "enableResize",
        "showCursor",
        "showStats",
    ] {
        if let Some(b) = truth(&raw[k]) {
            v[k] = json!(b)
        }
    }
    for (k, allowed) in [
        ("preset", "ultrafast superfast veryfast faster fast"),
        ("enableClipboard", "true in out false"),
        ("audioBuffer", "adaptive low smooth"),
    ] {
        let s = text(raw, k).trim().to_ascii_lowercase();
        if allowed.split_whitespace().any(|a| a == s) {
            v[k] = json!(s)
        }
    }
    v["profile"] = json!(PRESETS
        .as_object()
        .unwrap()
        .iter()
        .find(|(_, p)| equivalent(&v, p))
        .map(|(k, _)| k.as_str())
        .unwrap_or("custom"));
    v
}
// Only forward viewer sizing. A relay must never persist preferences on the remote Mac.
pub(super) fn viewer_resize(s: &Value) -> Value {
    json!({"enableResize": s["enableResize"], "resizeScale": s["resizeScale"]})
}
pub(super) fn for_viewer(base: &Value, request: Option<&Value>) -> Value {
    match request {
        Some(v) if v["enableResize"].is_boolean() => normalize(&viewer_resize(v), base),
        _ => base.clone(),
    }
}

pub(super) fn args(s: &Value, mac: bool, read_only: bool) -> Vec<String> {
    let mut args = Vec::new();
    // Voxl fixes its capture scale at startup. Keep the native scale and
    // admit 1920×1080 points at 2×, including on a low-bandwidth preset.
    // Forcing a numeric 2× would upscale displays without HiDPI backing.
    let matched = mac && !read_only && s["enableResize"] == true;
    for k in PRESETS["sharp"].as_object().unwrap().keys() {
        let enabled = match k.as_str() {
            "showStats" | "audioBuffer" | "profile" => false,
            "enableResize" => {
                if mac && !read_only && s[k] == true {
                    args.push("--enable-resize".into())
                }
                false
            }
            "encoderThreads" => s[k] != 0,
            "captureScale" => mac && !matched && s[k] != 0,
            // On macOS preserve the capture scale in Voxl's hello. The bridge
            // applies the viewer scale after reading the display geometry.
            "resizeScale" => !read_only && !mac && s[k] != 0,
            "showCursor" => mac && s[k] == true,
            "maxCapturePixels" if matched => {
                args.push("--max-capture-pixels=8294400".into());
                false
            }
            "maxCapturePixels" => mac,
            _ => true,
        };
        if enabled {
            let mut name = String::from("--");
            for c in k.chars() {
                if c.is_ascii_uppercase() {
                    name.push('-')
                }
                name.push(c.to_ascii_lowercase())
            }
            args.push(format!("{}={}", name, s[k].to_string().trim_matches('"')))
        }
    }
    args
}
impl Manager {
    pub(super) async fn settings(&self, app: &Shared, patch: Option<&Value>) -> Result<Value> {
        let path = app.cfg.data.join("voxl-settings.json");
        let mut guard = self.settings.lock().await;
        if guard.is_none() {
            let raw = tokio::fs::read(&path)
                .await
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or(Value::Null);
            *guard = Some(normalize(&raw, &PRESETS["sharp"]));
        }
        let s = guard.as_mut().unwrap();
        let mut restart = false;
        if let Some(p) = patch {
            let next = normalize(p, s);
            let mut f = tokio::fs::OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o600)
                .open(path)
                .await?;
            f.write_all(&serde_json::to_vec_pretty(&next)?).await?;
            restart = p["restart"] != false && !equivalent(&next, s);
            *s = next;
        }
        let s = s.clone();
        drop(guard);
        let restarted = restart && self.stop(LOCAL).await;
        Ok(
            json!({"ok":true,"settings":s,"restarted":restarted,"presets":&*PRESETS,"args":args(&s,cfg!(target_os="macos"),false)}),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded() {
        let s = normalize(
            &json!({"profile":"balanced","stripes":3,"minKbps":90000,"maxKbps":1,"captureScale":0,"preset":"; echo x","enableResize":true}),
            &PRESETS["sharp"],
        );
        assert_eq!(s["maxKbps"], 25000);
        assert_eq!(s["stripes"], 1);
        assert_eq!(s["crf"], 21);
        assert_eq!(s["preset"], "superfast");
        assert!(!args(&s, true, true).iter().any(|v| v.contains("resize")));
    }
    #[test]
    fn mac_matching_uses_native_capture_without_changing_saved_quality() {
        let saved = normalize(
            &json!({"captureScale":1,"framerate":120}),
            &PRESETS["low-bandwidth"],
        );
        let request = json!({"enableResize":true,"resizeScale":1});
        let matched = for_viewer(&saved, Some(&request));
        let flags = args(&matched, true, false);
        assert!(flags.contains(&"--max-capture-pixels=8294400".into()));
        assert!(flags.contains(&"--framerate=120".into()));
        assert!(!flags.iter().any(|v| v.starts_with("--capture-scale")));
        assert_eq!(
            flags
                .iter()
                .filter(|v| v.starts_with("--max-capture-pixels"))
                .count(),
            1
        );
        for flags in [args(&saved, true, false), args(&matched, true, true)] {
            assert!(flags.contains(&"--max-capture-pixels=2073600".into()));
            assert!(flags.contains(&"--capture-scale=1.0".into()));
        }
        assert!(!args(&matched, false, false)
            .iter()
            .any(|v| v.contains("capture")));
    }
    #[test]
    fn relay_resize_is_bounded_and_session_scoped() {
        let base = &PRESETS["sharp"];
        let request = json!({"enableResize":true, "resizeScale":8, "crf":33});
        let s = for_viewer(base, Some(&request));
        let flags = args(&s, true, false);
        assert!(flags.contains(&"--enable-resize".to_string()));
        assert!(!flags.iter().any(|v| v.starts_with("--resize-scale")));
        assert_eq!(viewer_resize(&s)["resizeScale"], 2.0);
        assert!(args(&s, false, false).contains(&"--resize-scale=2.0".to_string()));
        assert_eq!(s["crf"], base["crf"]);
        assert_eq!(base["enableResize"], false);
        assert!(!args(&s, true, true).iter().any(|v| v.contains("resize")));
        assert_eq!(for_viewer(base, None), *base);
    }
    #[test]
    fn client_only() {
        let p = &PRESETS["stock"];
        assert!(equivalent(
            p,
            &normalize(&json!({"showStats":true,"audioBuffer":"smooth"}), p)
        ))
    }
}
