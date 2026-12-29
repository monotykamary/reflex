use super::*;
gdp_fun! {
 pub fn Lifecycle {
   inputs { can_suspend:Bool, local_expiry:Bool, boat:Bool, expired:Bool, reachable:Bool, pause:Bool, off:Bool, stop_failed:Bool, forced:Bool }
   returns {
    suspend:bool = can_suspend && !off && (pause || (expired && reachable)),
    stop:bool = off || (!can_suspend && pause) || (!can_suspend && local_expiry && !off && expired && reachable),
    force:bool = boat && stop_failed && !forced
   }
   law memory("A pause retains an Instabox session"){(can_suspend && pause && !off) => out.suspend}
   law unavailable("No automatic power transition without a live clock"){(!reachable && !pause && !off) => (!out.suspend && !out.stop)}
   law snapshot("A forced stop requires a failed boat snapshot and is never retried"){out.force => (stop_failed && !forced && boat)}
   law exclusive("A single power transition"){out.stop => !out.suspend}
 }
}
fn transition(
    p: Provider,
    action: &str,
    clock: Option<bool>,
    failed: bool,
    forced: bool,
) -> LifecycleOutput {
    Lifecycle::run(&LifecycleInput {
        can_suspend: p == Provider::Instabox,
        local_expiry: matches!(p, Provider::Gcp | Provider::Instabox),
        boat: p == Provider::Boat,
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
fn power(p: Provider, name: Option<&str>, op: &str, id: &str, extra: &[&str]) -> Result<()> {
    match p {
        Provider::Gcp => {
            let meta = gcp::meta_for(name, id)?;
            gcp::power(op, id, &meta)
        }
        Provider::Boat => {
            ensure!(
                quiet(&mut provider_cmd(false, op, id, extra)),
                "boat {op} {id} failed"
            );
            Ok(())
        }
        Provider::Instabox => {
            ensure!(
                quiet(&mut provider_cmd(true, op, id, extra)),
                "instabox {op} {id} failed"
            );
            Ok(())
        }
    }
}
fn info(p: Provider, name: Option<&str>, id: &str) -> Result<Value> {
    match p {
        Provider::Gcp => {
            let meta = gcp::meta_for(name, id)?;
            gcp::describe(id, &meta)
        }
        Provider::Boat => {
            let mut c = provider_cmd(false, "info", id, &[]);
            Ok(serde_json::from_str(&raw(&mut c)?)?)
        }
        Provider::Instabox => {
            let mut c = provider_cmd(true, "get", id, &[]);
            c.arg("--json");
            Ok(serde_json::from_str(&raw(&mut c)?)?)
        }
    }
}
fn normalize(p: Provider, v: &Value) -> Result<String> {
    match p {
        Provider::Gcp => gcp::normalize_status(v),
        Provider::Boat => Ok(v["sandbox"]["state"]
            .as_str()
            .context("missing sandbox state")?
            .into()),
        Provider::Instabox => Ok(
            match v["state"].as_str().context("missing Instabox state")? {
                "running" if v["runtime"]["hostUnreachable"] == true => "error",
                "paused" => "suspended",
                "creating" | "starting" | "resuming" | "restarting" => "starting",
                s => s,
            }
            .into(),
        ),
    }
}
fn state(p: Provider, name: Option<&str>, id: &str) -> Result<String> {
    normalize(p, &info(p, name, id)?)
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
fn lapse(name: &str, p: Provider, id: &str, secs: u64) -> Result<()> {
    if p == Provider::Boat {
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
    let decision = transition(p, "lapse", Some(now >= until), false, false);
    if decision.suspend {
        power(p, Some(name), "suspend", id, &[])?;
        println!("paused")
    } else if decision.stop {
        power(p, Some(name), "stop", id, &[])?;
        println!("stopped")
    } else {
        println!("kept {}", until - now)
    }
    Ok(())
}
fn ready(s: &str) -> bool {
    matches!(s, "running" | "idle" | "ready" | "busy")
}
fn await_state(p: Provider, name: Option<&str>, id: &str) -> Result<()> {
    let tries = match p {
        Provider::Gcp | Provider::Instabox => 200,
        Provider::Boat => 100,
    };
    for _ in 0..tries {
        let s = state(p, name, id).unwrap_or_default();
        if s == "running" || (p == Provider::Boat && ready(&s)) {
            return Ok(());
        }
        sleep(Duration::from_secs(3))
    }
    bail!("{id} hasn't come back")
}
fn resume(name: &str, p: Provider, id: &str, size: &str) -> Result<()> {
    let mut s = state(p, Some(name), id).unwrap_or_default();
    match p {
        Provider::Gcp => {
            if s == "stopping" {
                for _ in 0..100 {
                    s = state(p, Some(name), id).unwrap_or_default();
                    if s != "stopping" {
                        break;
                    }
                    sleep(Duration::from_secs(3));
                }
            }
            let verb = match s.as_str() {
                "suspended" => Some("resume"),
                "stopped" | "error" => Some("start"),
                _ => None,
            };
            if let Some(op) = verb {
                power(p, Some(name), op, id, &[])?;
            }
            await_state(p, Some(name), id)?;
            wait_for(name, Some(""))?;
            let _ = extend_remote(name, ttl_for(p, name));
        }
        Provider::Boat => {
            let via = target(name)
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| format!("boat ssh {id}"));
            if s == "error" {
                eprintln!("boat lost {id}'s machine; power-cycling it...");
                if power(p, Some(name), "recover", id, &[]).is_ok() {
                    await_state(p, Some(name), id)?;
                    s = "running".into()
                } else {
                    let _ = power(p, Some(name), "stop", id, &[]);
                    s = "stopping".into()
                }
            }
            if s == "stopping" {
                let mut forced = false;
                for _ in 0..600 {
                    if let Ok(v) = info(p, Some(name), id) {
                        s = normalize(p, &v)?;
                        if !matches!(s.as_str(), "stopping" | "error") {
                            break;
                        }
                        let failed = matches!(
                            v["sandbox"]["stop"]["status"].as_str(),
                            Some("failed" | "failing")
                        );
                        if transition(p, "recover", None, failed, forced).force {
                            eprintln!("{id} couldn't be saved; stopping at its last good snapshot");
                            let _ = power(p, Some(name), "stop", id, &["--force"]);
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
                power(p, Some(name), "resume", id, &flags)?;
            }
            wait_for(name, Some(&via))?;
            if !size.is_empty() {
                let _ = mesh::sync();
            }
        }
        Provider::Instabox => {
            let verb = match s.as_str() {
                "suspended" => Some("resume"),
                "stopped" => Some("start"),
                "error" => Some("restart"),
                _ => None,
            };
            if let Some(op) = verb {
                power(p, Some(name), op, id, &[])?
            }
            await_state(p, Some(name), id)?;
            wait_for(name, Some(""))?;
            let _ = extend_remote(name, ttl_for(p, name));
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
fn hold(name: &str, p: Provider, id: &str, holder: &str, panes: &[&str]) -> Result<()> {
    if p != Provider::Boat {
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
    let (prov_name, id) = sandbox_info(name)?;
    let p = Provider::parse(&prov_name).context("unknown sandbox provider")?;
    match (sub, rest) {
        ("busy", []) => busy::probe(name),
        ("state", []) => {
            println!("{}", state(p, Some(name), &id)?);
            Ok(())
        }
        ("resume", []) => resume(name, p, &id, ""),
        ("resume", ["--size" | "--type", size]) => resume(name, p, &id, size),
        ("extend", [seconds]) => {
            let secs = seconds.parse()?;
            check_ttl(secs)?;
            match p {
                Provider::Gcp | Provider::Instabox => extend_remote(name, secs),
                Provider::Boat => power(p, Some(name), "extend", &id, &["--ttl", seconds]),
            }
        }
        ("lapse", []) => lapse(name, p, &id, ttl_for(p, name)),
        ("lapse", [fallback]) => lapse(name, p, &id, fallback.parse()?),
        ("hold", [holder, panes @ ..]) => hold(name, p, &id, holder, panes),
        ("pause" | "off", []) => {
            if connected(name) {
                let _ = rsh(
                    name,
                    r#"rm -f "$HOME/.reflex/held"/* 2>/dev/null; systemctl --user stop reflex-keep >/dev/null 2>&1; true"#,
                );
            }
            let decision = transition(p, sub, None, false, false);
            if decision.suspend {
                power(p, Some(name), "suspend", &id, &[])?;
                println!("paused")
            } else if decision.stop {
                power(p, Some(name), "stop", &id, &[])?;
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
            normalize(Provider::Gcp, &json!({"status":"RUNNING"})).unwrap(),
            "running"
        );
        assert_eq!(
            normalize(Provider::Gcp, &json!({"status":"TERMINATED"})).unwrap(),
            "stopped"
        );
        assert_eq!(
            normalize(Provider::Boat, &json!({"sandbox":{"state":"idle"}})).unwrap(),
            "idle"
        );
        assert_eq!(
            normalize(
                Provider::Instabox,
                &json!({"state":"running","runtime":{"hostUnreachable":true}})
            )
            .unwrap(),
            "error"
        );
        assert_eq!(
            normalize(Provider::Instabox, &json!({"state":"paused"})).unwrap(),
            "suspended"
        );
        assert!(transition(Provider::Gcp, "lapse", Some(true), false, false).stop);
        assert!(!transition(Provider::Gcp, "pause", None, false, false).suspend);
        assert!(transition(Provider::Gcp, "pause", None, false, false).stop);
        assert!(transition(Provider::Instabox, "lapse", Some(true), false, false).suspend);
        assert!(!transition(Provider::Boat, "pause", None, false, false).suspend);
        assert!(!transition(Provider::Boat, "recover", None, true, true).force);
    }
}
