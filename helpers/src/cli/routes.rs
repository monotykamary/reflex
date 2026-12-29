//! Upgrade explicitly named, direct hc registrations to the native stream relay.
use super::*;
use regex::Regex;
use std::{sync::LazyLock, time::Duration};
use tokio::{
    process::Command as Hc,
    signal::unix::{signal, Signal, SignalKind},
    time::timeout,
};

pub(super) const WRAPPER: &str =
    r#"helper=$1; shift; if [ -x "$helper" ]; then exec "$helper" "$@"; fi; exec "$@""#;
const LEGACY: &str = r#"helper=$1; shift; if [ -x "$helper" ] && python3 -I -c "import zlib" 2>/dev/null; then exec python3 -I "$helper" "$@"; fi; exec "$@""#;
const SSH: &str = "/usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=15 ";
const USAGE: &str = "reflex machine migrate-routes [--apply] NAME...";

pub(super) fn wrap(path: &Path, via: &str) -> String {
    format!(
        "sh -c {} reflex-stream {} {via}",
        q(WRAPPER),
        q(&path.to_string_lossy())
    )
}

// Only accept the old launcher's exact grammar. The path can move with the app.
// q() writes '\'' while Python's shlex.join writes '"'"' or an unquoted path.
fn unwrap_route(target: &str) -> Result<&str> {
    static PATH: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"^(/[\w./@+-]+|'/(?:[^'\r\n]|'\\''|'"'"')*') (.+)$"#).unwrap()
    });
    for shell in [WRAPPER, LEGACY] {
        let prefix = format!("sh -c {} reflex-stream ", q(shell));
        if let Some(rest) = target.strip_prefix(&prefix) {
            let parts = PATH.captures(rest).context("invalid relay path")?;
            let (_, [path, via]) = parts.extract();
            let path = path.trim_end_matches('\'');
            ensure!(
                path.ends_with("/reflex-stream") || path.ends_with("/reflex-stream-native"),
                "unknown relay"
            );
            return Ok(via);
        }
    }
    bail!("unsupported relay")
}

fn route(machine: &Value, helper: &Path) -> Result<String> {
    static ALIAS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(super::supervisor::SSH_ALIAS).unwrap());
    static BOX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:/[\w./-]+/)?(?:gcloud compute ssh [a-z][a-z0-9-]{0,62} --project=[A-Za-z0-9_.:-]+ --zone=[a-z0-9-]+(?: --tunnel-through-iap)? --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command|boat ssh bx_\w+|instabox ssh m_\w+ --)$").unwrap()
    });
    let target = machine["target"].as_str().context("missing target")?;
    if !machine["via"].as_bool().context("missing via flag")? {
        ensure!(ALIAS.is_match(target), "unsupported SSH alias");
        return Ok(wrap(helper, &format!("{SSH}{target}")));
    }
    let wrapped = target.starts_with("sh -c ");
    let via = if wrapped {
        unwrap_route(target)?
    } else {
        target
    };
    ensure!(
        BOX.is_match(via)
            || (wrapped
                && via
                    .strip_prefix(SSH)
                    .is_some_and(|host| ALIAS.is_match(host))),
        "expected a direct sandbox or Reflex SSH route"
    );
    Ok(wrap(helper, via))
}

/// Build the argv for Settings using the same grammar as route migration.
pub(super) fn ssh_route(target: &str) -> Result<()> {
    let helper = machine::native_relay(&here()).context("missing native relay")?;
    let via = route(&json!({"via":false,"target":target}), &helper)?;
    let name = target.rsplit('@').next().unwrap_or(target);
    println!(
        "{}",
        json!(["machine", "add", "--via", via, "--name", name, "--json"])
    );
    Ok(())
}

struct Core<'a> {
    hc: &'a Path,
    probe: Option<&'a Path>,
}
impl Core<'_> {
    async fn call(&self, args: &[&str]) -> Result<Vec<u8>> {
        let mut cmd = Hc::new(self.hc);
        if let Some(tmp) = self.probe {
            let session = tmp.file_name().context("missing session name")?;
            cmd.env("HC_SESSION", session)
                .env("XDG_STATE_HOME", tmp.join("state"))
                .env("XDG_RUNTIME_DIR", tmp)
                .env_remove("HC_SOCKET")
                .env_remove("HC_TERMINAL_ID");
        }
        let out = timeout(
            Duration::from_secs(60),
            cmd.args(args)
                .stdin(Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .context("hc timed out")?
        .context("running hc")?;
        ensure!(
            out.status.success(),
            "hc {} failed ({}): {}",
            args[0],
            out.status,
            String::from_utf8_lossy(&out.stderr).trim_end()
        );
        Ok(out.stdout)
    }
    async fn list(&self) -> Result<Vec<Value>> {
        let data = self.call(&["machine", "ls", "--json"]).await?;
        let v: Value = serde_json::from_slice(&data)?;
        v["machines"]
            .as_array()
            .cloned()
            .context("invalid machine list")
    }
    async fn find(&self, name: &str) -> Result<Option<Value>> {
        let mut all = self.list().await?.into_iter().filter(|m| m["name"] == name);
        let first = all.next();
        ensure!(all.next().is_none(), "ambiguous machine name");
        Ok(first)
    }
    async fn add(&self, machine: &Value, via: Option<&str>) -> Result<()> {
        let mut args = vec![
            "machine",
            "add",
            "--json",
            "--name",
            machine["name"].as_str().context("missing name")?,
        ];
        if machine["temporary"]
            .as_bool()
            .context("missing temporary flag")?
        {
            args.push("--temp");
        }
        if let Some(session) = machine["session"].as_str().filter(|s| !s.is_empty()) {
            args.extend(["--session", session]);
        }
        if via.is_some() || machine["via"] == true {
            args.push("--via");
        }
        args.push(via.unwrap_or(machine["target"].as_str().context("missing target")?));
        let added: Value = serde_json::from_slice(&self.call(&args).await?)?;
        ensure!(added["id"] == machine["id"], "unexpected peer identity");
        Ok(())
    }
    async fn check(&self, m: &Value, name: &str, via: &str) -> Result<()> {
        self.add(m, Some(via)).await?;
        let reply = self
            .call(&["exec", "--on", name, "--", "printf", "ready"])
            .await?;
        ensure!(reply == b"ready", "probe failed");
        Ok(())
    }
    async fn probe(&self, m: &Value, name: &str, via: &str) -> Result<()> {
        let tmp = tempfile::Builder::new()
            .prefix("rxcheck")
            .tempdir_in("/tmp")?;
        let probe = Core {
            hc: self.hc,
            probe: Some(tmp.path()),
        };
        // Never stop a server that might belong to the user.
        ensure!(
            probe.list().await?.is_empty(),
            "expected an isolated empty probe session"
        );
        let result = probe.check(m, name, via).await;
        probe
            .call(&["server", "stop"])
            .await
            .context("stopping probe session")?;
        result
    }
    async fn rollback(&self, m: &Value, name: &str, via: &str) -> Result<()> {
        if let Some(current) = self.find(name).await? {
            if current == *m {
                return Ok(());
            }
            ensure!(
                current["via"] == true && current["target"] == via,
                "registration changed during install, leaving it untouched"
            );
            self.call(&["machine", "rm", name]).await?;
        }
        ensure!(self.find(name).await?.is_none(), "name already in use");
        self.add(m, None).await
    }
}

fn backup(backups: &Path, m: &Value) -> Result<PathBuf> {
    fs::create_dir_all(backups)?;
    let mut file = tempfile::Builder::new()
        .prefix("route-")
        .suffix(".json")
        .tempfile_in(backups)?;
    serde_json::to_writer_pretty(&mut file, m)?;
    file.as_file().sync_all()?;
    Ok(file.keep()?.1)
}

// Let each hc operation finish (or hit its timeout) before deciding what to
// restore. Dropping an in-flight machine add could race the rollback.
async fn interrupted(stop: &mut Signal, term: &mut Signal) -> Result<()> {
    tokio::select! {
        biased;
        _ = stop.recv() => bail!("interrupted"),
        _ = term.recv() => bail!("terminated"),
        _ = std::future::ready(()) => Ok(())
    }
}
async fn migrate(core: &Core<'_>, helper: &Path, backups: &Path, a: &[String]) -> Result<()> {
    let mut stop = signal(SignalKind::interrupt())?;
    let mut term = signal(SignalKind::terminate())?;
    let apply = a.first().is_some_and(|s| s == "--apply");
    let names = &a[usize::from(apply)..];
    ensure!(
        !names.is_empty()
            && names
                .iter()
                .all(|n| !n.is_empty() && !n.starts_with('-') && !n.contains(char::is_control)),
        USAGE
    );
    let mut plans = vec![];
    for (i, name) in names.iter().enumerate() {
        interrupted(&mut stop, &mut term).await?;
        ensure!(!names[..i].contains(name), "duplicate machine {name}");
        let m = core
            .find(name)
            .await?
            .with_context(|| format!("missing machine {name}"))?;
        ensure!(
            m["state"] == "connected"
                && (m["id"].as_str().is_some_and(|s| !s.is_empty()) || m["id"].is_u64()),
            "{name}: expected a connected machine"
        );
        ensure!(
            m["temporary"].is_boolean() && (m["session"].is_null() || m["session"].is_string()),
            "{name}: invalid registration"
        );
        let via = route(&m, helper).with_context(|| format!("validating {name}"))?;
        if m["target"] == via {
            println!("{name} already current");
        } else if apply {
            plans.push((name, m, via));
        } else {
            println!("{name} would register --via {}", q(&via));
        }
    }
    for (name, m, via) in plans {
        interrupted(&mut stop, &mut term).await?;
        core.probe(&m, name, &via)
            .await
            .with_context(|| format!("probing {name}"))?;
        interrupted(&mut stop, &mut term).await?;
        let saved = backup(backups, &m)?;
        println!("{name} backup {}", saved.display());
        std::io::stdout().flush()?;
        ensure!(
            core.find(name).await?.as_ref() == Some(&m),
            "{name}: registration changed during probe"
        );
        interrupted(&mut stop, &mut term).await?;
        let result: Result<()> = async {
            core.call(&["machine", "rm", name]).await?;
            interrupted(&mut stop, &mut term).await?;
            core.check(&m, name, &via).await?;
            interrupted(&mut stop, &mut term).await
        }
        .await;
        if let Err(err) = result {
            core.rollback(&m, name, &via).await.with_context(|| {
                format!(
                    "{name}: {err:#}, rollback failed, backup {}",
                    saved.display()
                )
            })?;
            return Err(err.context(format!("{name}: original registration restored")));
        }
        println!("{name} verified {}", m["id"]);
    }
    Ok(())
}
pub(super) fn run(a: &[String]) -> Result<()> {
    if a == ["--help"] {
        println!("{USAGE}");
        return Ok(());
    }
    ensure!(!a.is_empty() && a != ["--apply"], USAGE);
    let helper = machine::native_relay(&here()).context(
        "missing native relay (from a checkout run scripts/build-tools.sh host streaming)",
    )?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(migrate(
        &Core {
            hc: Path::new("hc"),
            probe: None,
        },
        &helper,
        &dir().join("route-backups"),
        a,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    const RELAY: &str = "/New App's/scripts/reflex-stream-native";
    #[test]
    fn recognized_direct_routes_only() -> Result<()> {
        let helper = Path::new(RELAY);
        let ssh = format!("{SSH}user@example.test");
        let expected = wrap(helper, &ssh);
        let from = |via: bool, t: &str| route(&json!({"via":via,"target":t}), helper);
        assert_eq!(from(false, "user@example.test")?, expected);
        assert_eq!(from(true, &expected)?, expected);
        for shell in [LEGACY, WRAPPER] {
            for path in [
                "/old/reflex-stream",
                "'/old app/reflex-stream'",
                "'/Mac/scripts/reflex-stream-native'",
                r#"'/user'"'"'s/old app/reflex-stream'"#,
            ] {
                let prefix = format!("sh -c {} reflex-stream {path} ", q(shell));
                assert_eq!(from(true, &format!("{prefix}{ssh}"))?, expected);
                for via in [
                    "gcloud compute ssh gcp-demo --project=my-proj --zone=us-central1-a --tunnel-through-iap --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command",
                    "/opt/homebrew/bin/gcloud compute ssh gcp-demo --project=my-proj --zone=us-central1-a --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command",
                    "boat ssh bx_demo",
                    "instabox ssh m_abc --",
                    "/usr/bin/boat ssh bx_demo",
                ] {
                    assert_eq!(from(true, via)?, wrap(helper, via));
                    assert_eq!(from(true, &format!("{prefix}{via}"))?, wrap(helper, via));
                }
                for extra in ["; touch fail", " --", "\n", " && echo fail"] {
                    assert!(from(true, &format!("{prefix}{ssh}{extra}")).is_err());
                }
            }
        }
        for target in [
            "host:22", "-option", "@addr", "user@a@b", "foo\n", "x; true",
        ] {
            assert!(from(false, target).is_err())
        }
        for target in [
            "sh -c 'unknown' reflex-stream /app/reflex-stream boat ssh bx_test",
            "boat ssh bx_test; true",
            "instabox ssh m_demo",
            "ssh -T demo",
            "ssh alias relay",
        ] {
            assert!(from(true, target).is_err())
        }
        Ok(())
    }

    // The test invokes only this hc by absolute path. No network or user settings.
    const FAKE: &str = r#"#!/bin/sh
set -eu
cd "$(dirname "$0")"
mode=live
case "${HC_SESSION:-}" in
rxcheck*)
  [ "$XDG_RUNTIME_DIR" = "/tmp/$HC_SESSION" ] && [ "$XDG_STATE_HOME" = "$XDG_RUNTIME_DIR/state" ] || exit 66
  [ -z "${HC_SOCKET+x}" ] && [ -z "${HC_TERMINAL_ID+x}" ] || exit 67
  mode=probe ;;
esac
printf '%s %s\n' "$mode" "$*" >>calls
case "$mode $1 $2" in
  "probe machine ls") if [ -f occupied ]; then cat original; else cat empty; fi ;;
  "live machine ls") cat state ;;
  "probe machine add"|"live machine add")
    [ "$3 $4 $5 $6 $7 $8" = "--json --name demo --temp --session main" ] || exit 68
    if [ "$9" = "--via" ]; then
      [ "${10}" = "$(cat expected)" ] || exit 69
      if [ "$mode" = live ]; then cp installed state; fi
    else
      [ "$9" = "mac" ] || exit 70
      cp original state
    fi
    if [ "$mode" = probe ] && [ -f wrong-id ]; then echo '{"id":"other"}'; else echo '{"id":"peer"}'; fi ;;
  "live machine rm") cp empty state ;;
  "probe server stop") if [ -f race ]; then cp other state; fi ;;
  "probe exec --on") printf ready ;;
  "live exec --on")
     if [ -f conflict ]; then cp other state; exit 1; fi
     if [ -f postfail ]; then printf 'no'; else printf ready; fi ;;
  *) exit 71 ;;
esac
"#;
    #[tokio::test]
    async fn isolated_migrations() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let d = tmp.path();
        let path = d.join("hc");
        fs::write(&path, FAKE)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
        let core = Core {
            hc: &path,
            probe: None,
        };
        let backups = d.join("backups");
        let relay = Path::new(RELAY);
        let original = json!({"name":"demo","state":"connected","target":"mac","temporary":true,
             "session":"main","via":false,"id":"peer"});
        let mut installed = original.clone();
        installed["target"] = route(&original, relay)?.into();
        installed["via"] = true.into();
        fs::write(d.join("expected"), installed["target"].as_str().unwrap())?;
        for (file, m) in [
            ("original", &original),
            ("installed", &installed),
            ("other", &json!({"name":"demo","target":"external"})),
        ] {
            fs::write(d.join(file), json!({"machines":[m]}).to_string())?;
        }
        fs::write(d.join("empty"), r#"{"machines":[]}"#)?;
        let reset = || -> Result<()> {
            fs::copy(d.join("original"), d.join("state"))?;
            fs::write(d.join("calls"), "")?;
            Ok(())
        };
        let calls = || fs::read_to_string(d.join("calls"));
        reset()?;
        migrate(&core, relay, &backups, &["demo".into()]).await?;
        assert_eq!(calls()?, "live machine ls --json\n");
        assert!(!backups.exists());
        // Validate every requested machine before changing the first one.
        for invalid in ["demo", "missing", "--unknown"] {
            assert!(migrate(
                &core,
                relay,
                &backups,
                &["--apply".into(), "demo".into(), invalid.into()],
            )
            .await
            .is_err());
        }
        assert!(calls()?.lines().all(|s| s == "live machine ls --json"));
        assert!(!backups.exists());
        let args = ["--apply".into(), "demo".into()];
        for fault in ["occupied", "wrong-id", "race", "postfail", "conflict"] {
            reset()?;
            fs::write(d.join(fault), "")?;
            let err = migrate(&core, relay, &backups, &args).await.unwrap_err();
            fs::remove_file(d.join(fault))?;
            assert_eq!(
                calls()?.contains("live machine rm"),
                matches!(fault, "postfail" | "conflict"),
                "{fault}: {err:#}"
            );
            assert_eq!(
                calls()?.contains("probe server stop"),
                fault != "occupied",
                "{fault}: {err:#}"
            );
            let state = core.find("demo").await?.unwrap();
            if matches!(fault, "race" | "conflict") {
                assert_eq!(state["target"], "external");
            } else {
                assert_eq!(state, original);
            }
        }
        reset()?;
        migrate(&core, relay, &backups, &args).await?;
        assert_eq!(core.find("demo").await?, Some(installed));
        assert!(calls()?.contains("live exec --on demo -- printf ready"));
        let backup = fs::read_dir(&backups)?.next().unwrap()?.path();
        assert_eq!(fs::metadata(&backup)?.permissions().mode() & 0o777, 0o600);
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&backup)?)?,
            original
        );
        fs::write(d.join("calls"), "")?;
        migrate(&core, relay, &backups, &args).await?;
        assert_eq!(calls()?, "live machine ls --json\n");
        Ok(())
    }
}
