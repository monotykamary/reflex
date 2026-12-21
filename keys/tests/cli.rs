use serde_json::{json, Value};
use std::{
    io::Write,
    process::{Command, Stdio},
};
#[test]
fn handover_with_retries_and_offline_usage() {
    let tmp = tempfile::tempdir().unwrap();
    let call = |args: &[&str], data: &Value, ok: bool| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_reflex-keys"))
            .args(args)
            .env_clear()
            .env("HOME", tmp.path())
            .env("REFLEX_KEYS_STORE", "file")
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        if !data.is_null() {
            child
                .stdin
                .take()
                .unwrap()
                .write_all(data.to_string().as_bytes())
                .unwrap();
        }
        let reply = child.wait_with_output().unwrap();
        assert_eq!(reply.status.success(), ok);
        String::from_utf8(reply.stdout).unwrap()
    };
    let id = call(&["id"], &Value::Null, true);
    let key = "claude[t]";
    let mut handover = json!({"v":1,"kind":"handover","spec":key,"from":"old","stamp":{"full":true,"holder":"elsewhere","epoch":2,"gen":7},"content":{"claudeAiOauth":{"accessToken":"synthetic","refreshToken":"private","expiresAt":1}}});
    let receive = |data: &Value| {
        serde_json::from_str::<Value>(&call(&["receive"], data, true)).unwrap()["kind"].clone()
    };
    assert_eq!(receive(&handover), "conflict");
    assert!(call(&["require-holder", key], &Value::Null, false).is_empty());
    handover["stamp"]["holder"] = json!(id.trim());
    assert_eq!(receive(&handover), "apply");
    assert_eq!(receive(&handover), "ignore");
    call(&["require-holder", key], &Value::Null, true);
    let export = call(&["export", key], &Value::Null, true);
    assert!(!export.contains("private"));
    let usage = call(&["usage", "--json", key], &Value::Null, true);
    assert!(usage.contains("has run out"));
    assert!(!usage.contains("synthetic"));
    handover["stamp"]["epoch"] = json!(1);
    assert_eq!(receive(&handover), "ignore");
    handover["stamp"]["full"] = json!(false);
    call(&["receive"], &handover, false);
}
