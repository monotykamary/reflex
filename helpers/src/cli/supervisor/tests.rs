use super::*;
fn sample() -> MachineSample {
    MachineSample {
        name: "lane-test".into(),
        instabox: true,
        owner: true,
        state: "connected".into(),
        ..Default::default()
    }
}
fn event(kind: &str) -> MachineInput {
    MachineInput {
        kind: kind.into(),
        name: Some("lane-test".into()),
        ..Default::default()
    }
}
fn snapshot(s: &MachineSample) -> MachineInput {
    MachineInput {
        samples: Some(vec![s.clone()]),
        ..event("snapshot")
    }
}
fn job(es: &[Action], verb: &str) -> Option<i64> {
    es.iter()
        .find(|e| e.args.as_ref().is_some_and(|a| a[1] == verb))
        .and_then(|e| e.token)
}
fn reply(token: i64, value: &str) -> MachineInput {
    MachineInput {
        token: Some(token),
        value: Some(value.into()),
        ..event("reply")
    }
}
fn run(id: &str) -> MachineSession {
    MachineSession {
        kind: "codex".into(),
        session: id.into(),
        cwd: "/work".into(),
        profile: None,
    }
}
#[test]
fn no_lapse_during_probe_or_renewal() {
    let mut s = Supervisor::default();
    let first = s.step(0, Some(snapshot(&sample())));
    assert!(job(&first, "lapse").is_none() && job(&first, "extend").is_none());
    let probe = job(&first, "busy").unwrap();
    let input = s.step(1, Some(event("activity")));
    let renew = job(&input, "extend").unwrap();
    assert!(s.step(2, Some(reply(probe, "none"))).is_empty());
    assert!(s.step(3, Some(reply(renew, "ok"))).is_empty());
    assert!(s.step(4, Some(reply(probe, "none"))).is_empty());
    assert!(s
        .step(5, Some(event("wake")))
        .iter()
        .any(|e| e.kind == "sample"));
}
#[test]
fn pause_wins_over_window_and_stale_probe() {
    let mut s = Supervisor::default();
    let mut info = MachineSample {
        instabox: false,
        panes: vec!["a".into()],
        ..sample()
    };
    let first = s.step(0, Some(snapshot(&info)));
    let prepare = s.step(1, Some(event("pause")));
    assert_eq!(prepare[0].kind, "pause");
    assert_eq!(s.step(1, Some(event("resume")))[0].kind, "rejected");
    let ready = MachineInput {
        token: prepare[0].token,
        ..event("ready")
    };
    let pause = job(&s.step(1, Some(ready.clone())), "pause").unwrap();
    assert!(s.step(1, Some(ready)).is_empty());
    assert!(s
        .step(2, Some(reply(job(&first, "busy").unwrap(), "busy")))
        .is_empty());
    assert!(s
        .step(3, Some(reply(pause, "paused")))
        .iter()
        .any(|e| e.kind == "manual"));
    assert!(s
        .step(30, Some(snapshot(&info)))
        .iter()
        .all(|e| e.kind != "connected"));
    info.state = "offline".into();
    assert!(job(&s.step(500, Some(snapshot(&info))), "resume").is_none());
    info.state = "connected".into();
    let recovered = s.step(501, Some(snapshot(&info)));
    assert!(recovered.iter().any(|e| e.kind == "back"));
    assert!(job(&recovered, "sessions").is_none());
}
#[test]
fn loss_requires_sustained_error_and_ignores_late_state() {
    let mut s = Supervisor::default();
    let info = MachineSample {
        state: "offline".into(),
        ..sample()
    };
    let id = job(&s.step(0, Some(snapshot(&info))), "state").unwrap();
    s.step(1, Some(snapshot(&sample())));
    assert!(s.step(2, Some(reply(id, "stopped"))).is_empty());
    for now in [60, 600, 660] {
        let id = job(&s.step(now, Some(snapshot(&info))), "state").unwrap();
        let es = s.step(now + 1, Some(reply(id, "error")));
        assert_eq!(es.iter().any(|e| e.kind == "down"), now == 660);
    }
}
#[test]
fn checkpoint_and_restore_only_verified_missing_profiles() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = Supervisor::default();
    s.bus.sessions = dir.path().into();
    let first = s.step(0, Some(snapshot(&sample())));
    let profile = MachineSession {
        profile: Some("other".into()),
        ..run("a")
    };
    let want = vec![
        run("a"),
        run("path_a.jsonl"),
        profile.clone(),
        profile.clone(),
    ];
    assert!(missing(want.clone(), None).is_empty());
    let data = serde_json::json!({"up":600,"agents":want}).to_string();
    s.step(1, Some(reply(job(&first, "sessions").unwrap(), &data)));
    let id = job(&s.step(2, Some(event("resume"))), "resume").unwrap();
    assert!(s.step(3, Some(event("resume"))).is_empty());
    s.step(4, Some(reply(id, "ok")));
    assert!(s.step(6, None).is_empty());
    let inspect = job(&s.step(7, None), "sessions").unwrap();
    s.step(8, Some(reply(inspect, "unavailable")));
    assert!(s.step(12, None).is_empty());
    let retry = job(&s.step(13, None), "sessions").unwrap();
    let live = serde_json::json!({"up":1,"agents":[run("a")]}).to_string();
    let effects = s.step(14, Some(reply(retry, &live)));
    assert_eq!(effects[0].sessions.as_ref().unwrap(), &[profile]);
    assert_eq!(
        s.step(15, Some(reply(effects[0].token.unwrap(), "")))[0].kind,
        "finished"
    );
}
#[test]
fn unverified_inventory_stops_after_four_attempts() {
    let mut s = Supervisor::default();
    let mut start = event("resume");
    start.samples = Some(vec![sample()]);
    let id = job(&s.step(0, Some(start)), "resume").unwrap();
    s.machines
        .get_mut("lane-test")
        .unwrap()
        .seen
        .push(MachineAgent {
            run: run("a"),
            ..Default::default()
        });
    s.step(1, Some(reply(id, "ok")));
    for now in [4, 10, 16, 22] {
        let id = job(&s.step(now, None), "sessions").unwrap();
        let effects = s.step(now + 1, Some(reply(id, "bad")));
        assert_eq!(effects.iter().any(|e| e.kind == "finished"), now == 22);
        assert!(effects.iter().all(|e| e.sessions.is_none()));
    }
}

#[test]
fn gcp_idle_lapse_stops_and_resume_replays() {
    let mut s = Supervisor::default();
    let gcp_info = MachineSample {
        name: "gcp-demo".into(),
        gcp: true,
        instabox: false,
        owner: true,
        state: "connected".into(),
        ..Default::default()
    };
    let first = s.step(0, Some(snapshot(&gcp_info)));
    assert!(job(&first, "lapse").is_none() && job(&first, "extend").is_none());
    let probe = job(&first, "busy").unwrap();
    let actions = s.step(
        1,
        Some(MachineInput {
            kind: "reply".into(),
            name: Some("gcp-demo".into()),
            token: Some(probe),
            value: Some("none".into()),
            ..Default::default()
        }),
    );
    let prepare = actions.iter().find(|e| e.kind == "lapse").unwrap();
    let ready = MachineInput {
        kind: "ready".into(),
        name: Some("gcp-demo".into()),
        token: prepare.token,
        ..Default::default()
    };
    let lapse_cmd = job(&s.step(2, Some(ready)), "lapse").unwrap();
    let down = s.step(
        3,
        Some(MachineInput {
            kind: "reply".into(),
            name: Some("gcp-demo".into()),
            token: Some(lapse_cmd),
            value: Some("stopped".into()),
            ..Default::default()
        }),
    );
    assert!(down
        .iter()
        .any(|e| e.kind == "down" && e.value.as_deref() == Some("stopped")));
}

#[test]
fn terminal_activity_cancels_prepared_idle_pause() {
    let mut s = Supervisor::default();
    let probe = job(&s.step(0, Some(snapshot(&sample()))), "busy").unwrap();
    let actions = s.step(1, Some(reply(probe, "none")));
    let prepare = actions.iter().find(|e| e.kind == "lapse").unwrap();
    let activity = s.step(2, Some(event("activity")));
    assert_eq!(activity[0].kind, "unpause");
    assert!(job(&activity, "extend").is_some());
    let stale = MachineInput {
        token: prepare.token,
        ..event("ready")
    };
    assert!(s.step(3, Some(stale)).is_empty());
}
