use super::*;
use std::os::unix::fs::PermissionsExt;

#[test]
fn path_boundaries() -> Result<()> {
    assert_eq!(mapped("/home/me", "/other", "/home/me/a b")?, "/other/a b");
    assert_eq!(mapped("/home/me", "/other", "/private/tmp/w")?, "/tmp/w");
    for p in [
        "/home/me-extra",
        "/home/me/../other",
        "/tmp/../../etc",
        "relative",
        "/etc",
    ] {
        assert!(mapped("/home/me", "/other", p).is_err(), "{p}")
    }
    for p in ["/tmp", "../outside", "a/../../outside"] {
        assert!(relative(p).is_err())
    }
    Ok(())
}
fn call(args: &[&str]) -> Result<()> {
    run(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
}
fn script(file: &Path, body: &str) -> Result<()> {
    fs::write(file, format!("#!/bin/sh\nset -eu\n{body}"))?;
    fs::set_permissions(file, fs::Permissions::from_mode(0o700))?;
    Ok(())
}
// Re-exec in a clean environment, with fake hc and provider executables.
// The fixture uses no user's profiles, Keychains or external connections.
#[test]
fn round_trip() -> Result<()> {
    if env::var_os("REFLEX_TRANSFER_FIXTURE").is_none() {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;
        for name in ["bin", "source", "dest", "data", "stage"] {
            fs::create_dir(root.join(name))?;
        }
        script(
            &root.join("bin/hc"),
            r#"
if [ "$1" = machine ]; then echo '{"machines":[{"name":"lane-demo","state":"connected"}]}'; exit; fi
[ "$1" = exec ] && [ "$2" = --on ] && { [ "$3" = target ] || [ "$3" = lane-demo ]; } || exit 1
while [ "$1" != -- ]; do shift; done
shift
HOME="$REFLEX_TRANSFER_FIXTURE/dest"; export HOME; cd "$HOME"; exec "$@"
"#,
        )?;
        script(
            &root.join("bin/instabox"),
            r#"
case "$1" in
whoami) exit 0 ;;
ls) echo '{"sandboxes":[{"metadata":{"lane":"demo"},"id":"m_demo","state":"running"}]}' ;;
*) exit 1 ;;
esac
"#,
        )?;
        let status = Command::new(env::current_exe()?)
            .args(["--exact", "cli::transfer::tests::round_trip", "--nocapture"])
            .env_clear()
            .env("REFLEX_TRANSFER_FIXTURE", &root)
            .env("HOME", root.join("source"))
            .env("TMPDIR", root.join("stage"))
            .env("REFLEX_DATA", root.join("data"))
            .env("PATH", format!("{}/bin:/usr/bin:/bin", root.display()))
            .current_dir(root.join("source"))
            .status()?;
        ensure!(status.success(), "transfer fixture failed");
        return Ok(());
    }
    let root = PathBuf::from(env::var("REFLEX_TRANSFER_FIXTURE")?);
    ensure!(
        home() == root.join("source") && env::current_dir()? == home(),
        "expected an isolated test HOME"
    );
    let dest = root.join("dest");
    let repo = home().join("test ' repo");
    let here = txt(&repo)?;
    fs::create_dir(&repo)?;
    let git = |d: &Path, args: &[&str]| output(Command::new("git").current_dir(d).args(args));
    git(&repo, &["init", "-q"])?;
    git(&repo, &["config", "user.name", "Test"])?;
    git(&repo, &["config", "user.email", "test@example.invalid"])?;
    fs::write(repo.join(".gitignore"), "ignored*\n")?;
    fs::write(repo.join("tracked"), "initial")?;
    fs::write(repo.join("ignored1"), "extra")?;
    fs::write(repo.join("ignored2"), "absent")?;
    git(&repo, &["add", "."])?;
    git(&repo, &["commit", "-qm", "start"])?;
    git(&repo, &["config", "reflex.test", here])?;
    call(&["sync", "target", here, "--include", "ignored1"])?;
    let remote = dest.join("test ' repo");
    assert_eq!(fs::read_to_string(remote.join("ignored1"))?, "extra");
    assert!(!remote.join("ignored2").exists());
    assert_eq!(git(&remote, &["config", "reflex.test"])?, txt(&remote)?);
    assert!(call(&["sync", "target", here, "--include", "../outside"]).is_err());
    // A lane begins with a clean baseline. A new commit is fetched to
    // its own branch, and outstanding uncommitted edits still prevent removal.
    let mut start = git(
        &remote,
        &[
            "for-each-ref",
            "--format=branch %(refname:short) %(objectname)",
            "refs/heads",
        ],
    )?;
    start.push_str(&format!("\ndirty e3b0c44298fc1c14 {}\n", remote.display()));
    fs::create_dir_all(dest.join(".reflex"))?;
    fs::write(dest.join(".reflex/lane-start"), start)?;
    fs::write(
        dest.join(".reflex/lane"),
        json!({"from":".","repo":here,"repo_there":remote}).to_string(),
    )?;
    git(&remote, &["switch", "-qc", "lane/demo"])?;
    fs::write(remote.join("tracked"), "second")?;
    git(&remote, &["commit", "-qam", "next"])?;
    assert!(call(&["lane", "rm", "demo"])
        .unwrap_err()
        .to_string()
        .contains("not fetched"));
    call(&["lane", "fetch", "demo"])?;
    assert_eq!(git(&repo, &["show", "lane/demo:tracked"])?, "second");
    assert_eq!(fs::read_to_string(repo.join("tracked"))?, "initial");
    fs::write(remote.join("unsaved"), "work")?;
    assert!(call(&["lane", "rm", "demo"])
        .unwrap_err()
        .to_string()
        .contains("uncommitted"));
    assert!(call(&["lane", "new", "bad/name"]).is_err());
    assert!(call(&["lane", "new", "demo"]).is_err());
    let raw = dest.join("binary");
    let mut bytes = vec![0; CHUNK + 100_000];
    fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    fs::write(&raw, &bytes)?;
    call(&["copy", ".", "~/binary", "--from", "target"])?;
    assert!(fs::read(home().join("binary"))? == bytes);
    let log = home().join("session.jsonl");
    let row = format!("{{\"cwd\":\"{here}\",\"text\":\"{here}\"}}\n");
    fs::write(&log, format!("{row}partial"))?;
    let args = ["session", "target", "pi", txt(&log)?, here];
    call(&args)?;
    let folder = format!(
        "--{}--",
        txt(&remote)?.trim_start_matches('/').replace('/', "-")
    );
    let file = dest
        .join(".pi/agent/sessions")
        .join(folder)
        .join("session.jsonl");
    let expected = row.replacen(here, txt(&remote)?, 1);
    assert_eq!(fs::read_to_string(&file)?, expected);
    fs::write(&log, format!("{row}{row}"))?;
    call(&args)?;
    assert_eq!(fs::read_to_string(&file)?, expected.repeat(2));
    fs::write(&file, "different")?;
    call(&args)?;
    assert_eq!(fs::read_to_string(&file)?, expected.repeat(2));
    let code = home().join(".codex/sessions/2026/01/02/rollout-code-id.jsonl");
    fs::create_dir_all(code.parent().unwrap())?;
    fs::write(&code, &row)?;
    call(&["session", "target", "codex", "code-id", here])?;
    assert_eq!(
        fs::read_to_string(dest.join(code.strip_prefix(home())?))?,
        expected
    );
    let project = home()
        .join(".reflex/profiles/claude/tom/claude/projects")
        .join(here.replace(['/', '.'], "-"));
    fs::create_dir_all(project.join("run-id"))?;
    fs::write(project.join("run-id.jsonl"), &row)?;
    fs::write(project.join("run-id/artifact"), "fixture")?;
    call(&[
        "session",
        "target",
        "claude",
        "run-id",
        here,
        "--profile",
        "tom",
    ])?;
    let new_project = dest
        .join(".reflex/profiles/claude/tom/claude/projects")
        .join(txt(&remote)?.replace(['/', '.'], "-"));
    assert_eq!(
        fs::read_to_string(new_project.join("run-id/artifact"))?,
        "fixture"
    );
    assert_eq!(
        fs::read_to_string(new_project.join("run-id.jsonl"))?,
        expected
    );
    assert!(call(&["creds", "target"]).is_err());
    fs::create_dir_all(home().join(".codex"))?;
    fs::write(home().join(".codex/auth.json"), "synthetic")?;
    call(&["creds", "target", "--any"])?;
    let config = dest.join(".codex/auth.json");
    assert_eq!(fs::read_to_string(&config)?, "synthetic");
    assert_eq!(config.metadata()?.permissions().mode() & 0o777, 0o600);
    assert!(dest.join(".reflex/creds").exists());
    assert_eq!(fs::read_dir(root.join("stage"))?.count(), 0);
    Ok(())
}
