use std::{
    io::{Read, Write},
    os::unix::net::UnixListener,
    process::{Command, Stdio},
};

#[test]
fn feed_sync_keeps_content_on_stdin_and_half_closes() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("feed.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_reflex-helper"))
        .arg("feed-sync")
        .env("REFLEX_FEED_SOCKET", &socket)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let request = br#"{"op":"sync","posts":[{"title":"line\n2"}]}"#;
    child.stdin.take().unwrap().write_all(request).unwrap();
    let (mut peer, _) = listener.accept().unwrap();
    peer.set_read_timeout(Some(std::time::Duration::from_secs(3)))
        .unwrap();
    let mut buf = Vec::new();
    peer.read_to_end(&mut buf).unwrap();
    assert_eq!(buf.strip_suffix(b"\n"), Some(request.as_slice()));
    peer.write_all(b"{\"ok\":true}\n").unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let decoded = flate2::read::GzDecoder::new(out.stdout.as_slice());
    let result: serde_json::Value = serde_json::from_reader(decoded).unwrap();
    assert_eq!(result, serde_json::json!({"ok":true}));
}
