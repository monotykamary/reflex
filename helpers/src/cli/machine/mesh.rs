//! Replicate only connected registrations owned by this Mac. A marker in
//! the receiving Mac's shared directory identifies the source for removal.
use super::*;
use std::collections::BTreeSet;
const SHARED: &str = "$HOME/Library/Application Support/Reflex/boat/shared";
const BOAT_LOGIN: &str = "Library/Application Support/ascii/boat/config.json";
const SEARCH: &str = r#"export PATH="$HOME/.local/bin:$PATH""#;
fn local_host() -> Result<String> {
    let s = raw(Command::new("scutil").args(["--get", "LocalHostName"]))
        .or_else(|_| raw(Command::new("hostname").arg("-s")))?;
    check(&s)?;
    Ok(s)
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn peers(mine: &[Value]) -> impl Iterator<Item = &Value> {
    mine.iter()
        .filter(|v| v["state"] == "connected" && v["temporary"] != true && valid(text(v, "name")))
}
fn peer_cli(peer: &str, p: Provider) -> Option<String> {
    let command = match p {
        Provider::Gcp => {
            r#"b=$(PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH" command -v gcloud) && "$b" auth list --filter=status:ACTIVE --format="value(account)" --quiet 2>/dev/null | grep -q . && printf %s "$b""#
        }
        Provider::Boat => {
            r#"b=$(PATH="$HOME/.ascii/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH" command -v boat) && PATH="$(dirname "$b"):$PATH" boat status --check --no-update >/dev/null 2>&1 && printf %s "$b""#
        }
        Provider::Instabox => {
            r#"b=$(PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH" command -v instabox) && INSTABOX_NO_UPDATE_CHECK=1 "$b" whoami >/dev/null 2>&1 && printf %s "$b""#
        }
    };
    rsh(peer, command)
        .ok()
        .filter(|p| p.starts_with('/') && !p.contains(['\r', '\n']))
}
fn give_boat(peer: &str, bin: &Path) -> Result<()> {
    let login = home().join(BOAT_LOGIN);
    ensure!(login.is_file(), "missing login");
    let dest = format!(r#""$HOME/{BOAT_LOGIN}""#);
    rsh(peer, &format!("[ ! -e {dest} ] && [ ! -L {dest} ]"))?;
    if rsh(
        peer,
        r#"PATH="$HOME/.ascii/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH" command -v boat"#,
    )
    .is_err()
    {
        put(peer, bin, ".ascii/bin/boat")?;
        rsh(peer, r#"chmod 700 "$HOME/.ascii/bin/boat""#)?;
    }
    // Publish with a hard link so a simultaneous login is never overwritten.
    let tmp = send(peer, &login, false)?;
    let line = format!(
        r#"set -eu; umask 077; f={dest}; src={}; t=
trap 'rm -f "$src"; if [ -n "$t" ]; then rm -f "$t"; fi' EXIT
mkdir -p "$(dirname "$f")"
t=$(mktemp "$f.XXXXXX")
gunzip -c "$src" > "$t"
ln "$t" "$f""#,
        q(&tmp)
    );
    rsh(peer, &line)?;
    eprintln!("{peer} has your boat login now");
    Ok(())
}
fn word(x: &str) -> String {
    if x.bytes()
        .all(|c| c.is_ascii_alphanumeric() || b"._/-@".contains(&c))
    {
        x.to_owned()
    } else {
        q(x)
    }
}
#[derive(Default)]
struct Providers {
    local_gcp: Option<String>,
    local_boat: Option<String>,
    local_ib: Option<String>,
    gcp: Option<String>,
    boat: Option<String>,
    ib: Option<String>,
}
#[derive(Debug, PartialEq)]
enum Plan {
    Add { via: String, direct: bool },
    Mark,
}
fn plan(
    m: &Value,
    existing: Option<&Value>,
    from: bool,
    same_host: bool,
    back: Option<&str>,
    providers: &Providers,
) -> Option<Plan> {
    static DIRECT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:sh -c .* reflex-stream .*? )?\S*?(?:gcloud (compute ssh [a-z][a-z0-9-]{0,62} --project=[A-Za-z0-9_.:-]+ --zone=[a-z0-9-]+(?: --tunnel-through-iap)? --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command)|boat ssh (bx_[A-Za-z0-9_]+)|instabox ssh (m_[A-Za-z0-9_]+) --)$").unwrap()
    });
    let target = text(m, "target");
    let captured = DIRECT.captures(target);
    let route = captured.as_ref().map(|c| {
        if let Some(gcp_args) = c.get(1) {
            (
                &providers.gcp,
                &providers.local_gcp,
                gcp_args.as_str().to_owned(),
            )
        } else if let Some(id) = c.get(2) {
            (
                &providers.boat,
                &providers.local_boat,
                format!("ssh {}", id.as_str()),
            )
        } else {
            (
                &providers.ib,
                &providers.local_ib,
                format!("ssh {} --", &c[3]),
            )
        }
    });
    if let Some(t) = existing {
        let upgrade = from
            && route.as_ref().is_some_and(|(own, _, _)| own.is_some())
            && text(t, "target").ends_with(" relay");
        if !upgrade {
            if t["state"] == "connected" && m["temporary"] == true && !from {
                return Some(Plan::Mark);
            }
            if t["state"] == "connected" || !from {
                return None;
            }
        }
    } else if same_host {
        return None;
    }
    if let Some((Some(bin), _, args)) = &route {
        return Some(Plan::Add {
            via: format!("{} {args}", word(bin)),
            direct: true,
        });
    }
    let back = back.filter(|s| valid(s))?;
    let script = if let Some((_, Some(bin), args)) = route {
        format!(
            r#"exec ssh -T -o BatchMode=yes {back} {} {args} "$(printf %q "$1")""#,
            word(bin)
        )
    } else if captured.is_none() && m["via"] != true && valid(target) {
        format!(
            r#"exec ssh -T -o BatchMode=yes {back} "ssh -T -o BatchMode=yes {target} $(printf %q "$(printf %q "$1")")""#
        )
    } else {
        return None;
    };
    Some(Plan::Add {
        via: format!("sh -c {} relay", q(&script)),
        direct: false,
    })
}
fn drop_peer(peer: &str, name: &str, me: &str) -> Result<()> {
    check(name)?;
    let file = format!("\"{SHARED}/\"{}", q(name));
    rsh(
        peer,
        &format!(
            r#"{SEARCH}; [ "$(cat {file} 2>/dev/null)" = {} ] || exit 0
hc machine rm {} >/dev/null 2>&1; rm -f {file}"#,
            q(me),
            q(name)
        ),
    )?;
    Ok(())
}
pub(super) fn unshare(name: &str) -> Result<()> {
    let me = local_host()?;
    for p in peers(&machines()?) {
        let _ = drop_peer(text(p, "name"), name, &me);
    }
    Ok(())
}
pub(super) fn sync() -> Result<()> {
    let me = local_host()?;
    let mine = machines()?;
    let mut providers = Providers {
        local_gcp: which("gcloud").map(|p| p.to_string_lossy().into_owned()),
        local_boat: which("boat").map(|p| p.to_string_lossy().into_owned()),
        local_ib: which("instabox").map(|p| p.to_string_lossy().into_owned()),
        ..Default::default()
    };
    for peer in peers(&mine) {
        let p = text(peer, "name");
        if rsh(p, r#"[ -d "$HOME/Library/Application Support/Reflex" ]"#).is_err() {
            continue;
        }
        let Ok(raw) = rsh(p, &format!("{SEARCH}; hc machine ls --json")) else {
            continue;
        };
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(theirs) = v["machines"].as_array() else {
            continue;
        };
        let back = theirs
            .iter()
            .find(|x| x["temporary"] != true && text(x, "host").eq_ignore_ascii_case(&me))
            .map(|x| text(x, "name"));
        let from = rsh(
            p,
            &format!(
                "cd \"{SHARED}\" 2>/dev/null && grep -Flx -- {} * 2>/dev/null; true",
                q(&me)
            ),
        )
        .unwrap_or_default();
        let from: BTreeSet<_> = from.lines().filter(|s| valid(s)).collect();
        providers.gcp = peer_cli(p, Provider::Gcp);
        providers.boat = peer_cli(p, Provider::Boat);
        providers.ib = peer_cli(p, Provider::Instabox);
        if let Some(bin) = providers.local_boat.as_deref() {
            if providers.boat.is_none()
                && quiet(Command::new(bin).args(["status", "--check", "--no-update"]))
                && give_boat(p, Path::new(bin)).is_ok()
            {
                providers.boat = peer_cli(p, Provider::Boat)
            }
        }
        for m in &mine {
            let name = text(m, "name");
            let host = text(m, "host");
            if !valid(name)
                || m["state"] != "connected"
                || name == p
                || host.eq_ignore_ascii_case(peer["host"].as_str().unwrap_or("-"))
                || dir().join("shared").join(name).exists()
            {
                continue;
            }
            let existing = theirs.iter().find(|x| x["name"] == name);
            let same = theirs
                .iter()
                .any(|x| x["state"] == "connected" && text(x, "host").eq_ignore_ascii_case(host));
            let Some(action) = plan(m, existing, from.contains(name), same, back, &providers)
            else {
                continue;
            };
            let mark = format!(
                "mkdir -p \"{SHARED}\" && printf '%s\\n' {} > \"{SHARED}/\"{}",
                q(&me),
                q(name)
            );
            match action {
                Plan::Mark => {
                    if rsh(p, &mark).is_ok() {
                        eprintln!("{p} shows {name} now")
                    }
                }
                Plan::Add { mut via, direct } => {
                    if direct {
                        if let Ok(wrapper) = rsh(
                            p,
                            &format!("{SEARCH}; reflex machine stream-via {}", q(&via)),
                        ) {
                            if !wrapper.is_empty() && !wrapper.contains(['\n', '\r']) {
                                via = wrapper
                            }
                        }
                    }
                    let temp = if m["temporary"] == true { "--temp" } else { "" };
                    let command=format!("{SEARCH}; hc machine rm {n} >/dev/null 2>&1; hc machine add --via {} --name {n} {temp} --install --json >/dev/null 2>&1 && {mark}",q(&via),n=q(name));
                    if rsh(p, &command).is_ok() {
                        eprintln!("{p} reaches {name} now")
                    } else {
                        eprintln!("couldn't share {name} with {p}")
                    }
                }
            }
        }
        for name in from {
            if !mine.iter().any(|m| m["name"] == name) {
                let _ = drop_peer(p, name, &me);
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sharing() {
        let gcp_m = json!({"target":"sh -c 'relay' reflex-stream '/bin/stream' gcloud compute ssh gcp-abc12345 --project=demo-proj --zone=us-central1-a --tunnel-through-iap --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command","temporary":true});
        let prior = json!({"target":"sh -c '...' relay","state":"connected"});
        let gcp_tools = Providers {
            gcp: Some("/opt/homebrew/bin/gcloud".into()),
            ..Default::default()
        };
        assert_eq!(
            plan(&gcp_m, Some(&prior), true, false, None, &gcp_tools),
            Some(Plan::Add {
                via: "/opt/homebrew/bin/gcloud compute ssh gcp-abc12345 --project=demo-proj --zone=us-central1-a --tunnel-through-iap --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command".into(),
                direct: true
            })
        );
        let m = json!({"target":"sh -c 'relay' reflex-stream '/bin/stream' instabox ssh m_23 --","temporary":true});
        let tools = Providers {
            ib: Some("/bin/instabox".into()),
            ..Default::default()
        };
        assert_eq!(
            plan(&m, Some(&prior), false, false, None, &tools),
            Some(Plan::Mark)
        );
        assert_eq!(
            plan(&m, Some(&prior), true, false, None, &tools),
            Some(Plan::Add {
                via: "/bin/instabox ssh m_23 --".into(),
                direct: true
            })
        );
        assert_eq!(plan(&m, None, false, true, None, &tools), None);
        assert_eq!(
            plan(
                &json!({"target":"bad;code"}),
                None,
                false,
                false,
                Some("back"),
                &tools
            ),
            None
        );
    }
}
