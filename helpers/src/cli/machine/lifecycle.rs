use super::*;
gdp_fun! {
 pub fn Lifecycle {
   inputs { instabox:Bool, expired:Bool, reachable:Bool, pause:Bool, off:Bool, stop_failed:Bool, forced:Bool }
   returns {
    suspend:bool = instabox && !off && (pause || (expired && reachable)),
    stop:bool = off || (!instabox && pause),
    force:bool = !instabox && stop_failed && !forced
   }
   law memory("A pause retains an Instabox session"){(instabox && pause && !off) => out.suspend}
   law unavailable("No automatic suspend without a live clock"){(!reachable && !pause) => !out.suspend}
   law snapshot("A forced stop requires a failed snapshot and is never retried"){out.force => (stop_failed && !forced && !instabox)}
   law exclusive("A single power transition"){out.stop => !out.suspend}
 }
}
fn transition(
    ib: bool,
    action: &str,
    clock: Option<bool>,
    failed: bool,
    forced: bool,
) -> LifecycleOutput {
    Lifecycle::run(&LifecycleInput {
        instabox: ib,
        expired: clock == Some(true),
        reachable: clock.is_some(),
        pause: action == "pause",
        off: action == "off",
        stop_failed: failed,
        forced,
    })
}
fn provider_cmd(ib: bool, op: &str, id: &str, extra: &[&str]) -> Command {
    let mut c = Command::new(if ib { "instabox" } else { "boat" });
    c.args([op, id]).args(extra);
    if !ib {
        c.args(["--json", "--no-update"]);
    }
    c
}
fn power(ib: bool, op: &str, id: &str, extra: &[&str]) -> Result<()> {
    ensure!(
        quiet(&mut provider_cmd(ib, op, id, extra)),
        "{} {op} {id} failed",
        if ib { "instabox" } else { "boat" }
    );
    Ok(())
}
fn info(ib: bool, id: &str) -> Result<Value> {
    let mut c = provider_cmd(ib, if ib { "get" } else { "info" }, id, &[]);
    if ib {
        c.arg("--json");
    }
    Ok(serde_json::from_str(&raw(&mut c)?)?)
}
fn normalize(ib: bool, v: &Value) -> Result<String> {
    if !ib {
        return Ok(v["sandbox"]["state"]
            .as_str()
            .context("missing sandbox state")?
            .into());
    }
    Ok(
        match v["state"].as_str().context("missing Instabox state")? {
            "running" if v["runtime"]["hostUnreachable"] == true => "error",
            "paused" => "suspended",
            "creating" | "starting" | "resuming" | "restarting" => "starting",
            s => s,
        }
        .into(),
    )
}
fn state(ib: bool, id: &str) -> Result<String> {
    normalize(ib, &info(ib, id)?)
}
pub(super) fn extend_remote(name: &str, secs: u64) -> Result<()> {
    check_ttl(secs)?;
    rsh(
        name,
        &format!(
            r#"mkdir -p "$HOME/.reflex" && echo $(( $(date +%s) + {secs} )) > "$HOME/.reflex/until""#
        ),
    )?;
    Ok(())
}
fn lapse(name: &str, ib: bool, id: &str, secs: u64) -> Result<()> {
    if !ib {
        println!("kept");
        return Ok(());
    }
    check_ttl(secs)?;
    let clock = rsh(
        name,
        &format!(
            r#"rm -rf "$HOME/.reflex/held" 2>/dev/null || true
u=$(cat "$HOME/.reflex/until" 2>/dev/null); now=$(date +%s) || exit 1
if [ -z "$u" ]; then mkdir -p "$HOME/.reflex" && echo $((now+{secs})) > "$HOME/.reflex/until" && echo kept
else printf '%s %s' "$now" "$u"; fi"#
        ),
    );
    let Ok(value) = clock else {
        println!("unreachable");
        return Ok(());
    };
    if value == "kept" {
        println!("kept");
        return Ok(());
    }
    let (now, until) = value.split_once(' ').context("invalid sandbox clock")?;
    let (now, until) = (now.parse::<u64>()?, until.parse::<u64>()?);
    if transition(ib, "lapse", Some(now >= until), false, false).suspend {
        power(true, "suspend", id, &[])?;
        println!("paused")
    } else {
        println!("kept {}", until - now)
    }
    Ok(())
}
fn ready(s: &str) -> bool {
    matches!(s, "running" | "idle" | "ready" | "busy")
}
fn await_state(ib: bool, id: &str) -> Result<()> {
    for _ in 0..if ib { 200 } else { 100 } {
        let s = state(ib, id).unwrap_or_default();
        if s == "running" || !ib && ready(&s) {
            return Ok(());
        }
        sleep(Duration::from_secs(3))
    }
    bail!("{id} hasn't come back")
}
fn resume(name: &str, ib: bool, id: &str, size: &str) -> Result<()> {
    let mut s = state(ib, id).unwrap_or_default();
    if ib {
        let verb = match s.as_str() {
            "suspended" => Some("resume"),
            "stopped" => Some("start"),
            "error" => Some("restart"),
            _ => None,
        };
        if let Some(op) = verb {
            power(true, op, id, &[])?
        }
        await_state(true, id)?;
        wait_for(name, Some(""))?;
        let _ = extend_remote(name, ttl(name));
    } else {
        let via = target(name)
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| format!("boat ssh {id}"));
        if s == "error" {
            eprintln!("boat lost {id}'s machine; power-cycling it...");
            if power(false, "recover", id, &[]).is_ok() {
                await_state(false, id)?;
                s = "running".into()
            } else {
                let _ = power(false, "stop", id, &[]);
                s = "stopping".into()
            }
        }
        if s == "stopping" {
            let mut forced = false;
            for _ in 0..600 {
                if let Ok(v) = info(false, id) {
                    s = normalize(false, &v)?;
                    if !matches!(s.as_str(), "stopping" | "error") {
                        break;
                    }
                    let failed = matches!(
                        v["sandbox"]["stop"]["status"].as_str(),
                        Some("failed" | "failing")
                    );
                    if transition(false, "recover", None, failed, forced).force {
                        eprintln!("{id} couldn't be saved; stopping at its last good snapshot");
                        let _ = power(false, "stop", id, &["--force"]);
                        forced = true
                    }
                }
                sleep(Duration::from_secs(3))
            }
            ensure!(
                !matches!(s.as_str(), "stopping" | "error"),
                "{id} is still stopping after 30 minutes"
            );
        }
        if !ready(&s) {
            let mut flags = vec!["--ttl", "3600"];
            if !size.is_empty() {
                flags.extend(["--type", size])
            }
            power(false, "resume", id, &flags)?;
        }
        wait_for(name, Some(&via))?;
        if !size.is_empty() {
            let _ = mesh::sync();
        }
    }
    provision::probe(name, id)?;
    println!("{name}");
    Ok(())
}
pub(super) fn sessions(name: &str) -> Result<()> {
    if name == "." {
        return run_cmd(Command::new(helper()).arg("sessions"));
    }
    check(name)?;
    let probe = r#"for tool in "$HOME/.local/bin/reflex-helper" "$HOME/.local/lib/reflex/scripts/reflex-helper"; do
 if [ -x "$tool" ] && "$tool" sessions 2>/dev/null; then exit 0; fi
 done; exit 1"#;
    let out = match rsh(name, probe) {
        Ok(s) => s,
        Err(_) => {
            send_tool(name, "reflex-helper", ".local/bin/reflex-helper")?;
            rsh(name, r#""$HOME/.local/bin/reflex-helper" sessions"#)?
        }
    };
    println!("{out}");
    Ok(())
}
const KEEP: &str = r#"id=$1; d="$HOME/.reflex/held"
PATH="$HOME/.ascii/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
while ls "$d"/* >/dev/null 2>&1; do
 boat extend "$id" --ttl 3600 --json --no-update >/dev/null 2>&1 || boat extend "$id" --ttl 3600 --json --no-update >/dev/null 2>&1
 sleep 600
done
"#;
fn hold(name: &str, ib: bool, id: &str, holder: &str, panes: &[&str]) -> Result<()> {
    if ib {
        let _ = rsh(name, r#"rm -rf "$HOME/.reflex/held" 2>/dev/null || true"#);
        println!("free");
        return Ok(());
    }
    ensure!(
        !holder.is_empty() && !holder.starts_with('.') && !holder.contains('/'),
        "hold: a holder name"
    );
    let file = format!("\"$d\"/{}", q(holder));
    let op = if panes.is_empty() {
        format!("rm -f {file}")
    } else {
        format!(
            "printf '%s\\n' {} > {file}",
            panes.iter().map(|p| q(p)).collect::<Vec<_>>().join(" ")
        )
    };
    let script = format!(
        r#"d="$HOME/.reflex/held"; mkdir -p "$d" || exit 1
cat > "$HOME/.reflex/reflex-keep" || exit 1
{op}
ls "$d"/* >/dev/null 2>&1 || {{ systemctl --user stop reflex-keep >/dev/null 2>&1; echo free; exit 0; }}
if command -v systemd-run >/dev/null 2>&1; then
 systemctl --user is-active -q reflex-keep 2>/dev/null || {{ systemctl --user reset-failed reflex-keep >/dev/null 2>&1; systemd-run --user --unit=reflex-keep --collect sh "$HOME/.reflex/reflex-keep" {id} >/dev/null 2>&1; }}
else
 pgrep -f reflex-keep >/dev/null 2>&1 || (setsid nohup sh "$HOME/.reflex/reflex-keep" {id} </dev/null >/dev/null 2>&1 &)
fi
echo held"#,
        id = q(id)
    );
    println!("{}", rsh_input(name, &script, KEEP.as_bytes())?);
    Ok(())
}
pub(super) fn run(sub: &str, name: &str, rest: &[&str]) -> Result<()> {
    let (provider, id) = sandbox_info(name)?;
    let ib = provider == "instabox";
    match (sub, rest) {
        ("busy", []) => busy::probe(name),
        ("state", []) => {
            println!("{}", state(ib, &id)?);
            Ok(())
        }
        ("resume", []) => resume(name, ib, &id, ""),
        ("resume", ["--size" | "--type", size]) => resume(name, ib, &id, size),
        ("extend", [seconds]) => {
            let secs = seconds.parse()?;
            check_ttl(secs)?;
            if ib {
                extend_remote(name, secs)
            } else {
                power(false, "extend", &id, &["--ttl", seconds])
            }
        }
        ("lapse", []) => lapse(name, ib, &id, ttl(name)),
        ("lapse", [fallback]) => lapse(name, ib, &id, fallback.parse()?),
        ("hold", [holder, panes @ ..]) => hold(name, ib, &id, holder, panes),
        ("pause" | "off", []) => {
            if connected(name) {
                let _ = rsh(
                    name,
                    r#"rm -f "$HOME/.reflex/held"/* 2>/dev/null; systemctl --user stop reflex-keep >/dev/null 2>&1; true"#,
                );
            }
            let decision = transition(ib, sub, None, false, false);
            if decision.suspend {
                power(ib, "suspend", &id, &[])?;
                println!("paused")
            } else if decision.stop {
                power(ib, "stop", &id, &[])?;
                println!("stopped")
            }
            Ok(())
        }
        _ => bail!("invalid machine {sub} arguments"),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn laws() {
        let v = gdp_wired::prove_decision(&Lifecycle::machine(), &Lifecycle::laws());
        assert!(v.proven && v.checked)
    }
    #[test]
    fn provider_states() {
        assert_eq!(
            normalize(
                true,
                &json!({"state":"running","runtime":{"hostUnreachable":true}})
            )
            .unwrap(),
            "error"
        );
        assert_eq!(
            normalize(true, &json!({"state":"paused"})).unwrap(),
            "suspended"
        );
        assert_eq!(
            normalize(false, &json!({"sandbox":{"state":"idle"}})).unwrap(),
            "idle"
        );
        assert!(transition(true, "lapse", Some(true), false, false).suspend);
        assert!(!transition(false, "pause", None, false, false).suspend);
        assert!(!transition(false, "recover", None, true, true).force);
    }
}
