//! Explicit enrollment only. Saved routes are probed before attempting any
//! change and a private key never travels as an argument or in a service file.
use super::*;
use sha2::{Digest, Sha256};

gdp_fun! {
 pub fn Enrollment {
   inputs { optout:Bool, configured:Bool, stream:Bool, saved:Bool, reachable:Bool, network:Bool, tailnet:Bool }
   returns {
    bootstrap:bool = !optout && configured && stream,
    fallback:bool = saved && !reachable && network,
    enroll:bool = !saved && configured && !tailnet,
    listen:bool = !saved && tailnet
   }
   law template("Clean templates never auto-enroll"){optout => !out.bootstrap}
   law identity("A pinned route cannot trigger enrollment or replacement"){saved => (!out.enroll && !out.listen)}
   law private("A listener requires a private tailnet address"){out.listen => tailnet}
   law fallback_rule("Never downgrade a failed verification"){!network => !out.fallback}
 }
}
fn link_home() -> PathBuf {
    env::var_os("REFLEX_LINK_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".reflex/link"))
}
fn binary() -> PathBuf {
    env::var_os("REFLEX_LINK_BIN")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| here().join("reflex-link"))
}
fn enrollment(
    optout: bool,
    saved: bool,
    reachable: bool,
    network: bool,
    tailnet: bool,
) -> EnrollmentOutput {
    Enrollment::run(&EnrollmentInput {
        optout,
        configured: executable(&link_home().join("enroll")),
        stream: compressed(),
        saved,
        reachable,
        network,
        tailnet,
    })
}
pub(super) fn automatic(disabled: bool) -> bool {
    enrollment(disabled, false, false, false, false).bootstrap
}
pub(in crate::cli) fn clean_identity(name: &str) -> Result<()> {
    if name != "." {
        check(name)?
    }
    rsh(
        name,
        r#"set -e
if test -d "$HOME/.reflex"; then test -x "$HOME/.reflex"; fi
for f in "$HOME/.reflex/link" "$HOME/.reflex/creds" "$HOME/.local/share/tailscale"; do
 test ! -e "$f"; test ! -L "$f"
done
test -x /var/lib
if test -d /var/lib/tailscale; then
 if test -x /var/lib/tailscale; then test ! -e /var/lib/tailscale/tailscaled.state
 else sudo -n test ! -e /var/lib/tailscale/tailscaled.state; fi
fi
if command -v tailscale >/dev/null && tailscale ip -4 >/dev/null 2>&1; then exit 1; fi"#,
    )?;
    Ok(())
}
fn route(name: &str, id: &str) -> Result<(String, bool)> {
    id_check(id)?;
    // A hand-added Instabox registration can be addressed by a name
    // such as workbench. The stream helper uses the actual provider alias.
    let (provider, current) = sandbox_info(name)?;
    ensure!(current == id, "sandbox changed during provisioning");
    let target = format!("{provider}-{id}");
    check(&target)?;
    let route = link_home().join("routes").join(format!("{target}.json"));
    match fs::symlink_metadata(route) {
        Ok(m) => {
            ensure!(m.is_file(), "invalid Link route");
            Ok((target, true))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((target, false)),
        Err(e) => Err(e.into()),
    }
}
fn verify(name: &str, target: &str, allow_offline: bool) -> Result<()> {
    let o = Command::new(binary())
        .args(["probe", target])
        .stdin(Stdio::null())
        .output()?;
    if o.status.success() {
        eprintln!(
            "{name} Link probe: {}",
            String::from_utf8_lossy(&o.stdout).trim_end()
        )
    } else if allow_offline
        && enrollment(false, true, false, o.status.code() == Some(75), false).fallback
    {
        eprintln!("{name} Link unreachable, provider fallback available")
    } else {
        bail!("{name} Link verification failed. Check its pinned identity.")
    }
    Ok(())
}
pub(super) fn probe(name: &str, id: &str) -> Result<()> {
    let (target, saved) = route(name, id)?;
    if saved {
        verify(name, &target, true)?
    }
    Ok(())
}
fn tailnet(ip: &str) -> bool {
    ip.parse::<std::net::Ipv4Addr>()
        .is_ok_and(|v| matches!(v.octets(), [100, 64..=127, _, _]))
}
fn auth_key(key: &[u8]) -> bool {
    key.strip_prefix(b"tskey-auth-")
        .is_some_and(|s| !s.is_empty() && s.iter().all(|c| c.is_ascii_graphic()))
}
fn authorize(name: &str, target: &str) -> Result<()> {
    let out = Command::new(link_home().join("enroll"))
        .args([target, name])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()?;
    ensure!(out.status.success(), "Tailscale provisioner failed");
    let mut key = out.stdout;
    while key.last() == Some(&b'\n') {
        key.pop();
    }
    ensure!(auth_key(&key), "invalid Tailscale provisioner output");
    let mut host = target.replace('_', "-");
    if host.len() > 63 {
        host.truncate(63);
        while host.ends_with('-') {
            host.pop();
        }
    }
    let command=format!("sudo -n tailscale up --timeout=45s --auth-key=file:/dev/stdin --hostname={} --accept-dns=false --accept-routes=false",q(&host));
    let ok = rsh_input(name, &command, &key).is_ok();
    key.fill(0);
    ensure!(ok, "Tailscale enrollment failed");
    Ok(())
}
const SERVICE: &str = r##"
trap 'rm -f "$tmp" "$tmp.bin"' EXIT
gzip -dc "$tmp" > "$tmp.bin"
d="$HOME/.reflex/link"
mkdir -p "$d" "$HOME/.config/systemd/user"
bin="$d/reflex-link"
unit="$HOME/.config/systemd/user/reflex-link.service"
if [ -L "$unit" ] || { [ -e "$unit" ] && ! grep -qx "# Managed by Reflex" "$unit"; }; then
  echo "Existing unmanaged Link service, pair manually" >&2; exit 1
fi
stage=$(mktemp "$d/reflex-link.XXXXXX")
install -m 700 "$tmp.bin" "$stage"
mv "$stage" "$bin"
"$bin" init
pin="$d/allowed/$grant.json"
if [ -f "$pin" ]; then test "$(cat "$pin")" = "\"$client\""
else "$bin" allow "$grant" "$client"; fi
stage=$(mktemp "$unit.XXXXXX")
cat > "$stage" <<UNIT
# Managed by Reflex
[Unit]
Description=Reflex Link on Tailscale
StartLimitIntervalSec=0
[Service]
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=%h/.reflex/link/reflex-link serve $addr
Restart=always
RestartSec=5
[Install]
WantedBy=default.target
UNIT
mv "$stage" "$unit"
systemctl --user daemon-reload
systemctl --user enable reflex-link.service >&2
systemctl --user restart reflex-link.service >&2"##;
pub(super) fn install(name: &str, id: &str) -> Result<()> {
    check(name)?;
    let (target, saved) = route(name, id)?;
    let bin = binary();
    ensure!(executable(&bin), "missing {}", bin.display());
    if saved {
        return verify(name, &target, false);
    }
    let arch=rsh(name,"set -e; command -v tailscale >/dev/null; systemctl --user show-environment >/dev/null; uname -m").with_context(||format!("Install Tailscale and enable user systemd on {name} first"))?;
    let arch = match arch.as_str() {
        "x86_64" => "amd64",
        "arm64" | "aarch64" => "arm64",
        _ => bail!("unsupported Link architecture {arch}"),
    };
    let asset = here().join(format!("reflex-link-linux-{arch}.gz"));
    ensure!(asset.is_file(), "missing {}", asset.display());
    let ip_cmd = "tailscale ip -4";
    let mut ip = rsh(name, ip_cmd).unwrap_or_default();
    if ip.is_empty() {
        ensure!(
            enrollment(false, saved, false, false, false).enroll,
            "Sign {name} into Tailscale first, or configure {}/enroll",
            link_home().display()
        );
        rsh(name, "sudo -n systemctl enable --now tailscaled")?;
        ip = rsh(name, ip_cmd).unwrap_or_default();
        if ip.is_empty() {
            authorize(name, &target)?;
            ip = rsh(name, ip_cmd)?
        }
    }
    ensure!(
        enrollment(false, saved, false, false, tailnet(&ip)).listen,
        "no private Tailscale IPv4 address"
    );
    let client = raw(Command::new(&bin).arg("init"))?;
    ensure!(!client.is_empty(), "missing Link certificate");
    let grant = format!(
        "mac-{}",
        &format!("{:x}", Sha256::digest(client.as_bytes()))[..24]
    );
    let tmp = send(name, &asset, true)?;
    let addr = format!("{ip}:47825");
    let server = rsh(
        name,
        &format!(
            "set -eu; umask 077; tmp={}; client={}; grant={grant}; addr={addr};{SERVICE}",
            q(&tmp),
            q(&client)
        ),
    )?;
    ensure!(!server.is_empty(), "missing server identity");
    raw(Command::new(&bin).args(["pair", &target, &addr, &server]))?;
    verify(name, &target, false)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn laws() {
        let r = gdp_wired::prove_decision(&Enrollment::machine(), &Enrollment::laws());
        assert!(r.proven && r.checked)
    }
    #[test]
    fn restricted_addresses() {
        for bad in [
            "127.0.0.1",
            "192.168.0.1",
            "100.63.255.255",
            "100.128.0.1",
            "100.65.2.3\naddr",
            "100.71.2.256",
        ] {
            assert!(!tailnet(bad))
        }
        for ip in ["100.64.0.0", "100.127.255.255"] {
            assert!(tailnet(ip))
        }
        assert!(!auth_key(b"tskey-auth-"));
        assert!(!auth_key(b"tskey-auth-test\nmore"));
        assert!(auth_key(b"tskey-auth-test"));
    }
}
