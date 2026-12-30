// All harnesses, user data, symlink targets and command scripts are local
// fixtures. No personal profile, system Keychain or real hc is consulted.
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::Path,
    process::{Command, Output},
};
use tempfile::TempDir;

fn executable(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, format!("#!/bin/sh\nset -eu\n{body}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}
struct Fixture(TempDir);
impl Fixture {
    fn new() -> Self {
        let f = Self(
            tempfile::Builder::new()
                .prefix("reflex profile ")
                .tempdir()
                .unwrap(),
        );
        executable(
            &f.home().join("bin/uname"),
            "case ${1:-} in -m) echo x86_64 ;; *) echo Linux ;; esac",
        );
        fs::create_dir_all(f.home().join("scripts")).unwrap();
        f
    }
    fn home(&self) -> &Path {
        self.0.path()
    }
    fn cli(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_reflex-helper"))
            .arg("cli")
            .args(args)
            .current_dir(self.home())
            .env_clear()
            .env("HOME", self.home())
            .env("REFLEX_SCRIPTS", self.home().join("scripts"))
            .env(
                "PATH",
                format!(
                    "{}/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                    self.home().display()
                ),
            )
            .env("AMP_API_KEY", "fixture")
            .env("AMP_URL", "fixture")
            .output()
            .unwrap()
    }
    fn ok(&self, args: &[&str]) -> String {
        let o = self.cli(args);
        assert!(o.status.success(), "{args:?} {o:?}");
        String::from_utf8(o.stdout).unwrap().trim_end().into()
    }
}

#[test]
fn private_home_and_amp_environment() {
    let f = Fixture::new();
    let h = f.home();
    fs::create_dir_all(h.join(".local/share/opencode")).unwrap();
    fs::write(h.join(".local/share/opencode/auth.json"), "home").unwrap();
    fs::write(h.join(".gitconfig"), "shared").unwrap();
    let fake = h.join(".reflex/profiles/opencode/work/home");
    let shown = f.ok(&[
        "profile",
        "exec",
        "opencode[work]",
        "sh",
        "-c",
        r#"printf '%s' "$HOME""#,
    ]);
    assert_eq!(shown, fake.display().to_string());
    assert!(fake.join(".gitconfig").is_symlink());
    assert!(!fake.join(".local/share").is_symlink());
    assert!(!fake.join(".local/share/opencode").exists());
    assert!(!fake.join(".reflex").exists());
    symlink(
        h.join(".local/share/opencode"),
        fake.join(".local/share/opencode"),
    )
    .unwrap();
    assert!(!f
        .cli(&["profile", "new", "opencode[work]"])
        .status
        .success());
    f.ok(&["profile", "rm", "opencode[work]", "--yes"]);
    assert_eq!(
        fs::read_to_string(h.join(".local/share/opencode/auth.json")).unwrap(),
        "home"
    );
    let shown = f.ok(&[
        "profile",
        "exec",
        "amp[team]",
        "sh",
        "-c",
        r#"test -z "${AMP_API_KEY:-}${AMP_URL:-}" && echo "$XDG_DATA_HOME""#,
    ]);
    assert_eq!(
        shown,
        h.join(".reflex/profiles/amp/team/home/.local/share")
            .display()
            .to_string()
    );
    let unsafe_profile = h.join(".reflex/profiles/amp/unsafe");
    fs::create_dir_all(&unsafe_profile).unwrap();
    symlink(h, unsafe_profile.join("home")).unwrap();
    assert!(!f.cli(&["profile", "new", "amp[unsafe]"]).status.success());
    assert!(!h.join(".local/share/amp").exists());
}

#[test]
fn resume_and_adoption_preserve_sessions() {
    let f = Fixture::new();
    let h = f.home();
    executable(&h.join("bin/codex"), r#"echo "$REFLEX_HARNESS_PROFILE""#);
    for p in ["codex[team]", "codex[work]"] {
        f.ok(&["profile", "new", p]);
    }
    f.ok(&["profile", "default", "codex[team]"]);
    let data = h.join(".codex/sessions/2025/12/21");
    fs::create_dir_all(&data).unwrap();
    let file = data.join("rollout-abc.jsonl");
    fs::write(&file, "fixture").unwrap();
    assert_eq!(
        f.ok(&["profile", "run", "codex", "resume", "abc"]),
        "codex[]"
    );
    assert_eq!(
        f.ok(&["profile", "run", "codex", "resume", "--last"]),
        "codex[team]"
    );
    assert_eq!(
        f.ok(&["profile", "run", "codex[work]", "resume", "abc"]),
        "codex[work]"
    );
    f.ok(&["profile", "adopt", "codex[work]"]);
    assert_eq!(
        f.ok(&["profile", "run", "codex", "fork", "abc"]),
        "codex[work]"
    );
    assert!(!f.cli(&["profile", "rm", "codex[work]"]).status.success());
    assert!(!f
        .cli(&["profile", "new", "codex[../../home]"])
        .status
        .success());
    f.ok(&["profile", "rm", "codex[work]", "--yes"]);
    assert_eq!(fs::read_to_string(&file).unwrap(), "fixture");
}

#[test]
fn remote_gate_arguments_and_keys_staging() {
    let f = Fixture::new();
    let h = f.home();
    executable(&h.join("scripts/reflex-gate.sh"), "exit 91");
    executable(&h.join(".local/bin/reflex-gate"), r#"printf '%s\n' "$@""#);
    let marker = "literal ' $(touch injected)";
    assert_eq!(
        f.ok(&["permissions", "status", "--on", ".", marker]),
        format!("status\n{marker}")
    );
    assert!(!h.join("injected").exists());
    let own = h.join("app-key-binary");
    fs::write(&own, "must not change").unwrap();
    let link = h.join(".local/bin/reflex-keys");
    symlink(&own, &link).unwrap();
    executable(&h.join("reflex-keys"), "echo replacement");
    f.ok(&["keys", "send", "."]);
    assert_eq!(fs::read_to_string(&own).unwrap(), "must not change");
    assert!(!link.is_symlink());
    assert_eq!(
        fs::read(&link).unwrap(),
        fs::read(h.join("reflex-keys")).unwrap()
    );
}

#[test]
fn resume_conflict_exits_with_tempfail_code() {
    let f = Fixture::new();
    let h = f.home();
    let ready = h.join("ready");
    executable(
        &h.join("bin/codex"),
        &format!(
            "touch '{}' && sleep 3",
            ready.display()
        ),
    );
    let mut first = Command::new(env!("CARGO_BIN_EXE_reflex-helper"))
        .args(["cli", "profile", "run", "codex[]"])
        .current_dir(h)
        .env_clear()
        .env("HOME", h)
        .env("REFLEX_SCRIPTS", h.join("scripts"))
        .env("PATH", format!("{}/bin:/usr/bin:/bin:/usr/sbin:/sbin", h.display()))
        .env("REFLEX_RESUME_ID", "4220970b-4d4e-4a5a-a2bb-66de1cedf7fa")
        .spawn()
        .unwrap();
    for _ in 0..50 {
        if ready.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert!(ready.exists(), "first resume holder did not start");
    let second = Command::new(env!("CARGO_BIN_EXE_reflex-helper"))
        .args(["cli", "profile", "run", "codex[]"])
        .current_dir(h)
        .env_clear()
        .env("HOME", h)
        .env("REFLEX_SCRIPTS", h.join("scripts"))
        .env("PATH", format!("{}/bin:/usr/bin:/bin:/usr/sbin:/sbin", h.display()))
        .env("REFLEX_RESUME_ID", "4220970b-4d4e-4a5a-a2bb-66de1cedf7fa")
        .output()
        .unwrap();
    let _ = first.kill();
    let _ = first.wait();
    assert_eq!(second.status.code(), Some(75), "{second:?}");
    let stderr = String::from_utf8_lossy(&second.stderr);
    assert!(
        stderr.contains("session already resuming or active on this machine"),
        "{stderr}"
    );
}
