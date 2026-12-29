//! Native command dispatch, on-disk protocol and approval boundaries.
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
};
fn cli(home: &Path) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_reflex-helper"));
    c.env_clear()
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .env("REFLEX_DATA", home.join("data"))
        .current_dir(home)
        .arg("cli");
    c
}
#[test]
fn installed_command_and_template_baseline() {
    let tmp = tempfile::tempdir().unwrap();
    let h = tmp.path();
    assert!(cli(h).arg("install").status().unwrap().success());
    let out = Command::new(h.join(".local/bin/reflex"))
        .env("HOME", h)
        .arg("--help-all")
        .output()
        .unwrap();
    assert!(out.status.success());
    assert!(String::from_utf8(out.stdout)
        .unwrap()
        .contains("Advanced operations"));
    let data = h.join("data/boat");
    fs::create_dir_all(&data).unwrap();
    let check = || cli(h).args(["template", "--json"]).output().unwrap();
    assert_eq!(check().status.code(), Some(2));
    let config = h.join("a file.json");
    fs::write(&config, r#"{"token":"one","root":1}"#).unwrap();
    fs::write(
        data.join("template-gcp.json"),
        json!({"hashes":{"~/a file.json":""},"snapshot":"s"}).to_string(),
    )
    .unwrap();
    assert!(check().status.success());
    fs::write(&config, r#"{"root":1,"token":"two"}"#).unwrap();
    assert!(check().status.success());
    fs::write(&config, r#"{"root":2}"#).unwrap();
    let stale = check();
    assert_eq!(stale.status.code(), Some(1));
    assert_eq!(
        serde_json::from_slice::<Value>(&stale.stdout).unwrap()["changed"],
        json!(["~/a file.json"])
    );
    assert!(cli(h)
        .args(["template", "--keep"])
        .status()
        .unwrap()
        .success());
    assert!(check().status.success());
    // Provider order is strictly gcp, boat, instabox.
    let prov = cli(h)
        .args(["machine", "available", "--providers", "--json"])
        .output()
        .unwrap();
    assert!(prov.status.success());
    let providers: Vec<Value> = serde_json::from_slice(&prov.stdout).unwrap();
    let names: Vec<&str> = providers
        .iter()
        .map(|p| p["provider"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["gcp", "boat", "instabox"]);
    // Explicit --provider selects its own template file.
    for (p, file) in [
        ("gcp", "template-gcp.json"),
        ("boat", "template.json"),
        ("instabox", "template-instabox.json"),
    ] {
        fs::write(
            data.join(file),
            json!({"hashes":{},"snapshot":format!("snap-{p}")}).to_string(),
        )
        .unwrap();
        let out = cli(h)
            .args(["template", "--provider", p, "--json"])
            .output()
            .unwrap();
        assert!(out.status.success(), "{p} template check failed");
        let parsed: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(parsed["snapshot"], format!("snap-{p}"));
    }
}
#[test]
fn moved_session_respects_denial_and_exit_code() {
    let tmp = tempfile::tempdir().unwrap();
    let h = tmp.path();
    let id = cli(h).arg("id").output().unwrap();
    let owner = String::from_utf8(id.stdout).unwrap();
    fs::write(
        h.join(".reflex/home"),
        json!({"home":owner.trim(),"origin":"work"}).to_string(),
    )
    .unwrap();
    let child = cli(h)
        .env("HC_TERMINAL_ID", "t4")
        .args([
            "exec",
            ".",
            "--timeout",
            "3",
            "--",
            "touch",
            "no 'permission'",
        ])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let out = cli(h).args(["bus", "listen", ".", "6"]).output().unwrap();
    assert!(out.status.success());
    let msg: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(msg["op"], "run");
    assert_eq!(msg["pane"], "t4");
    assert_eq!(msg["origin"], "work");
    assert_eq!(msg["command"], r#"'touch' 'no '\''permission'\'''"#);
    let id = msg["id"].as_str().unwrap();
    let bus = |op: &str| {
        cli(h)
            .args(["bus", op, ".", id])
            .output()
            .unwrap()
            .status
            .success()
    };
    assert!(bus("alive"));
    assert!(bus("claim"));
    assert!(!bus("claim"));
    assert!(cli(h)
        .args([
            "bus",
            "reply",
            ".",
            id,
            r#"{"message":"denied","ok":0,"code":17}"#
        ])
        .status()
        .unwrap()
        .success());
    let response = child.wait_with_output().unwrap();
    assert_eq!(response.status.code(), Some(17));
    assert_eq!(response.stdout, b"denied\n");
    assert!(!h.join("no 'permission'").exists());
    assert!(!bus("alive"));
    for name in ["out", "in", "alive", "taken"] {
        assert_eq!(
            fs::read_dir(h.join(".reflex/bus").join(name))
                .unwrap()
                .count(),
            0
        );
    }
}

fn fixture_mail(root: &Path, path: &str, body: &str, age: u64) {
    let path = root.join(".reflex/bus").join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, body).unwrap();
    fs::File::open(path)
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(age))
        .unwrap();
}
fn mailbox_files(home: &Path) {
    let dir = home.join(".reflex/bus");
    for (id, owner, age) in [
        ("owner", "local", 0),
        ("other", "remote", 0),
        ("remote", "remote", 24),
        ("generic", "", 0),
        ("old", "", 1810),
        ("stale", "local", 0),
    ] {
        fixture_mail(
            home,
            &format!("out/{id}.json"),
            &json!({"id":id,"home":owner,"op":"ls"}).to_string(),
            age,
        );
    }
    fixture_mail(home, "alive/stale", "", 25);
    fixture_mail(home, "alive/gone.cua", "private", 305);
    fixture_mail(home, "alive/present.cua", "private", 10);
    fixture_mail(home, "in/.json", "old", 610);
    fixture_mail(home, "in/gone.json", "old", 610);
    fixture_mail(
        home,
        "out/expired.json",
        r#"{"id":"expired","until":1,"home":"local"}"#,
        0,
    );
    fixture_mail(
        home,
        "out/mismatch.json",
        r#"{"id":"wrong","home":"local"}"#,
        0,
    );
    fixture_mail(
        home,
        "taken/retry.json",
        r#"{"id":"retry","home":"local","op":"run"}"#,
        1810,
    );
    fixture_mail(home, "alive/retry", "", 1);
    fixture_mail(
        home,
        "taken/recent.json",
        r#"{"id":"recent","home":"local"}"#,
        1,
    );
    fixture_mail(
        home,
        "taken/answered.json",
        r#"{"id":"answered","home":"local"}"#,
        86500,
    );
    fixture_mail(home, "in/answered.json", "done", 120);
    std::os::unix::fs::symlink(dir.join("out/owner.json"), dir.join("out/link.json")).unwrap();
}
fn listed(result: std::process::Output) -> Vec<String> {
    assert!(result.status.success(), "{result:?}");
    String::from_utf8(result.stdout)
        .unwrap()
        .lines()
        .map(|s| {
            serde_json::from_str::<Value>(s).unwrap()["id"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect()
}
fn checked_cleanup(h: &Path) {
    let d = h.join(".reflex/bus");
    for f in [
        "alive/stale",
        "alive/gone.cua",
        "in/.json",
        "in/gone.json",
        "out/old.json",
        "out/stale.json",
        "out/expired.json",
        "taken/answered.json",
        "taken/retry.json",
    ] {
        assert!(!d.join(f).exists(), "left {f}");
    }
    for f in [
        "out/other.json",
        "out/retry.json",
        "alive/present.cua",
        "out/link.json",
        "taken/recent.json",
        "in/answered.json",
    ] {
        assert!(d.join(f).exists(), "removed {f}");
    }
}
#[test]
fn native_listener_reclaims_and_expires() {
    let temp = tempfile::tempdir().unwrap();
    let h = temp.path();
    mailbox_files(h);
    fs::write(h.join(".reflex/id"), "local\n").unwrap();
    let listen = || listed(cli(h).args(["bus", "listen", ".", "1"]).output().unwrap());
    assert_eq!(listen(), ["generic", "owner", "remote"]);
    checked_cleanup(h);
    assert_eq!(listen(), ["generic", "owner", "remote", "retry"]);
    assert!(!cli(h)
        .args(["bus", "claim", ".", "../escape"])
        .output()
        .unwrap()
        .status
        .success());
}
#[test]
fn legacy_and_native_remote_mailboxes() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    for managed in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let h = temp.path();
        let peer = h.join("legacy peer");
        mailbox_files(&peer);
        fs::create_dir_all(h.join(".reflex")).unwrap();
        fs::write(h.join(".reflex/id"), "local\n").unwrap();
        let bin = peer.join(".local/bin/reflex-helper");
        if managed {
            fs::create_dir_all(bin.parent().unwrap()).unwrap();
            symlink(env!("CARGO_BIN_EXE_reflex-helper"), &bin).unwrap();
        }
        let hc = h.join("hc");
        fs::write(
            &hc,
            r#"#!/bin/sh
set -eu
[ "$1" = exec ] && [ "$2" = --on ] && [ "$3" = mock ] || exit 1
while [ "$1" != -- ]; do shift; done
shift
export HOME="$HOME/legacy peer"
cd "$HOME"
exec "$@"
"#,
        )
        .unwrap();
        fs::set_permissions(hc, fs::Permissions::from_mode(0o700)).unwrap();
        let bus = |op: &str, id: &str, body: &str| {
            cli(h)
                .env("PATH", format!("{}:/usr/bin:/bin", h.display()))
                .args(["bus", op, "mock", id, body])
                .output()
                .unwrap()
        };
        assert_eq!(listed(bus("listen", "2", "")), ["owner", "remote"]);
        checked_cleanup(&peer);
        assert_eq!(bin.exists(), managed);
        assert!(bus("alive", "retry", "").status.success());
        assert!(bus("claim", "retry", "").status.success());
        assert!(!bus("claim", "retry", "").status.success());
        assert!(bus("reply", "retry", r#"{"ok":1}"#).status.success());
        let d = peer.join(".reflex/bus");
        assert_eq!(
            fs::read_to_string(d.join("in/retry.json")).unwrap(),
            r#"{"ok":1}"#
        );
        assert!(!d.join("taken/retry.json").exists());
    }
}
#[test]
fn cancelled_ask_removes_request_and_heartbeat() {
    use std::{thread::sleep, time::Duration};
    for sig in [libc::SIGINT, libc::SIGHUP, libc::SIGTERM] {
        let tmp = tempfile::tempdir().unwrap();
        let h = tmp.path();
        let mut child = cli(h).args(["home", "machines"]).spawn().unwrap();
        let root = h.join(".reflex/bus");
        let mut id = None;
        for _ in 0..300 {
            id = fs::read_dir(root.join("out"))
                .into_iter()
                .flatten()
                .flatten()
                .map(|f| f.path())
                .find(|p| p.extension().is_some_and(|ext| ext == "json"));
            if id.is_some() {
                break;
            }
            sleep(Duration::from_millis(10));
        }
        let request = id.expect("request not published");
        if sig == libc::SIGTERM {
            let id = request.file_stem().unwrap().to_str().unwrap();
            assert!(cli(h)
                .args(["bus", "claim", ".", id])
                .status()
                .unwrap()
                .success());
        }
        // Only signal the child this test owns.
        assert_eq!(unsafe { libc::kill(child.id() as i32, sig) }, 0);
        assert_eq!(child.wait().unwrap().code(), Some(130));
        for name in ["out", "in", "alive", "taken"] {
            assert_eq!(fs::read_dir(root.join(name)).unwrap().count(), 0);
        }
    }
}
