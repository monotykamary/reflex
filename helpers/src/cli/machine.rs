//! Provider commands run locally. Remote commands are limited to hc exec,
// service installation and inspection of the managed host.
use super::*;
use gdp_wired_macros::gdp_fun;
use regex::Regex;
use std::{os::unix::fs::PermissionsExt, sync::LazyLock, thread::sleep, time::Duration};
mod busy;
pub(super) mod gcp;
mod lifecycle;
mod mesh;
mod provision;
pub(super) use provision::clean_identity;

pub(super) fn executable(p: &Path) -> bool {
    p.metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}
pub(super) fn which(tool: &str) -> Option<PathBuf> {
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .map(|d| d.join(tool))
        .find(|p| executable(p))
}
pub(super) fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && !s.starts_with(['.', '-'])
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-@".contains(&b))
}
fn check(s: &str) -> Result<()> {
    ensure!(valid(s), "invalid machine name or id");
    Ok(())
}
pub(super) fn record(name: &str) -> PathBuf {
    dir().join("machines").join(name)
}
pub(super) fn id_provider(id: &str) -> &'static str {
    if id.starts_with("gcp_") {
        "gcp"
    } else if id.starts_with("bx_") {
        "boat"
    } else if id.starts_with("m_") {
        "instabox"
    } else {
        "boat"
    }
}
pub(super) fn valid_provider_id(id: &str) -> bool {
    id.starts_with("gcp_") || id.starts_with("bx_") || id.starts_with("m_")
}
pub(super) fn ttl_for(provider: Provider, name: &str) -> u64 {
    if name.starts_with("lane-") {
        timing::LANE_IDLE
    } else {
        match provider {
            Provider::Gcp => timing::GCP_IDLE,
            Provider::Boat => timing::BOAT_IDLE,
            Provider::Instabox => timing::INSTABOX_IDLE,
        }
    }
}
pub(super) fn ttl(name: &str) -> u64 {
    if name.starts_with("lane-") {
        timing::LANE_IDLE
    } else {
        timing::INSTABOX_IDLE
    }
}
fn id_check(id: &str) -> Result<()> {
    ensure!(valid(id) && !id.contains('@'), "invalid sandbox id");
    Ok(())
}
pub(super) fn quiet(c: &mut Command) -> bool {
    c.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}
pub(super) fn raw(c: &mut Command) -> Result<String> {
    let o = c.stdin(Stdio::null()).output()?;
    ensure!(
        o.status.success(),
        "{} failed",
        c.get_program().to_string_lossy()
    );
    Ok(String::from_utf8(o.stdout)?
        .trim_end_matches('\n')
        .to_owned())
}
fn machines() -> Result<Vec<Value>> {
    let data = raw(Command::new("hc").args(["machine", "ls", "--json"]))
        .context("herdr-core isn't answering")?;
    let mut v: Value = serde_json::from_str(&data)?;
    serde_json::from_value(v["machines"].take()).context("missing machine list")
}
pub(super) fn target(name: &str) -> Option<String> {
    let m = machines().ok()?.into_iter().find(|m| m["name"] == name)?;
    Some(m["target"].as_str()?.to_owned())
}
pub(super) fn provider_ready(p: Provider) -> bool {
    match p {
        Provider::Gcp => gcp::available(),
        Provider::Boat => {
            which("boat").is_some()
                && quiet(Command::new("boat").args(["status", "--check", "--no-update"]))
        }
        Provider::Instabox => {
            which("instabox").is_some() && quiet(Command::new("instabox").arg("whoami"))
        }
    }
}
/// Auto-select sandbox provider in canonical priority order:
/// 1) gcp, 2) boat, 3) instabox.
/// Prefers the first installed & authenticated provider, then falls back to
/// the first installed CLI, then `gcp`.
pub(super) fn default_provider() -> Provider {
    for p in Provider::ALL {
        if provider_ready(p) {
            return p;
        }
    }
    for p in Provider::ALL {
        if which(p.cli_bin()).is_some() {
            return p;
        }
    }
    Provider::Gcp
}
fn providers_status() -> Vec<Value> {
    let selected = provider();
    Provider::ALL
        .iter()
        .map(|&p| {
            let installed = which(p.cli_bin()).is_some();
            let ready = installed && provider_ready(p);
            let mut row = json!({
                "provider": p.as_str(),
                "cli": p.cli_bin(),
                "installed": installed,
                "ready": ready,
                "selected": selected == p.as_str(),
            });
            if p == Provider::Gcp && installed {
                if let Ok(proj) = gcp::resolve_project(None) {
                    row["project"] = proj.into();
                }
                if let Ok(zone) = gcp::resolve_zone(None) {
                    row["zone"] = zone.into();
                }
            }
            row
        })
        .collect()
}
fn parsed_target(s: &str, shared: bool) -> Option<(String, String)> {
    if let Some((id, _)) = gcp::parse_via(s) {
        return Some(("gcp".into(), id));
    }
    static PROVIDERS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^|\s)\S*?(boat|instabox)\s+ssh\s+([a-zA-Z0-9_.-]+)(?:\s|$)").unwrap()
    });
    let c = PROVIDERS.captures(s)?;
    if !valid(&c[2]) || &c[1] == "boat" && (!shared || !c[2].starts_with("bx_")) {
        return None;
    }
    Some((c[1].to_owned(), c[2].to_owned()))
}
pub(super) fn sandbox_info(name: &str) -> Result<(String, String)> {
    check(name)?;
    if record(name).is_file() {
        let data = fs::read_to_string(record(name))?;
        let id = data.lines().next().context("empty machine record")?;
        id_check(id)?;
        return Ok((id_provider(id).to_owned(), id.to_owned()));
    }
    target(name)
        .and_then(|s| parsed_target(&s, dir().join("shared").join(name).is_file()))
        .with_context(|| format!("{name} isn't a sandbox Reflex manages"))
}
pub(super) fn size_flags(size: &str) -> Result<Vec<String>> {
    if size.is_empty() {
        return Ok(vec![]);
    }
    let parsed = size.split_once('x').and_then(|(v, m)| {
        Some((
            v.parse::<u32>().ok()?,
            m.parse::<u32>().ok()?.checked_mul(1024)?,
        ))
    });
    let (v, m) = parsed
        .filter(|&(v, m)| v > 0 && m > 0)
        .with_context(|| format!("an instabox size is VCPUSxGB (8x16), not {size}"))?;
    Ok(vec![
        "--vcpus".into(),
        v.to_string(),
        "--mem-mib".into(),
        m.to_string(),
    ])
}
pub(super) fn native_relay(scripts: &Path) -> Option<PathBuf> {
    let bundled = scripts.join("reflex-stream-native");
    if executable(&bundled) {
        return Some(bundled);
    }
    // Installed registrations must survive upgrades. Never resolve an app
    // symlink to a versioned build, or select an unrelated sibling build/.
    if !scripts.ends_with("scripts") || !scripts.join("../streaming/Cargo.toml").is_file() {
        return None;
    }
    let repo = scripts.parent()?.canonicalize().ok()?;
    [
        "build/reflex-stream",
        "streaming/target/debug/reflex-stream",
    ]
    .iter()
    .map(|s| repo.join(s))
    .find(|p| executable(p))
}
fn relay_path() -> Option<PathBuf> {
    if env::var("REFLEX_STREAM").as_deref() == Ok("raw") {
        return None;
    }
    let scripts = here();
    native_relay(&scripts).or_else(|| {
        let launcher = scripts.join("reflex-stream");
        executable(&launcher).then_some(launcher)
    })
}
fn compressed() -> bool {
    relay_path().is_some()
}
fn stream_via(via: &str) -> String {
    let Some(path) = relay_path() else {
        return via.to_owned();
    };
    super::routes::wrap(&path, via)
}
fn new_machine(args: &[String]) -> Result<()> {
    let mut explicit_provider: Option<String> = None;
    let (mut from, mut size, mut name, mut idle) =
        (String::new(), String::new(), String::new(), String::new());
    let (mut gcp_project, mut gcp_zone) = (None::<String>, None::<String>);
    let (mut no_link, mut template, mut no_iap) = (false, false, false);
    let mut lifetime = None;
    let mut meta = vec![];
    let mut it = args.iter();
    while let Some(k) = it.next() {
        if k == "--no-link" {
            no_link = true;
            continue;
        }
        if k == "--template" {
            template = true;
            continue;
        }
        if k == "--no-iap" {
            no_iap = true;
            continue;
        }
        let value = it
            .next()
            .with_context(|| format!("machine new: missing value for {k}"))?
            .clone();
        match k.as_str() {
            "--provider" => explicit_provider = Some(value),
            "--project" => gcp_project = Some(value),
            "--zone" => gcp_zone = Some(value),
            "--from" => from = value,
            "--size" | "--type" => size = value,
            "--name" => name = value,
            "--ttl" => lifetime = Some(value.parse::<u64>().context("invalid ttl")?),
            "--idle" => idle = value,
            "--meta" => meta.push(value),
            _ => bail!("machine new: unknown {k}"),
        }
    }
    let service = explicit_provider.unwrap_or_else(provider);
    let Some(prov) = Provider::parse(&service) else {
        bail!("machine new: no provider {service} (gcp, boat or instabox)");
    };
    if !name.is_empty() {
        check(&name)?;
        ensure!(
            !record(&name).try_exists()?,
            "a machine already owns {name}"
        );
    }
    ensure!(
        which(prov.cli_bin()).is_some(),
        "the {} CLI isn't installed",
        prov.cli_bin()
    );
    if template {
        let file = template_file_for(prov.as_str());
        let v: Value = serde_json::from_slice(&fs::read(file).with_context(|| {
            format!("no {service} template yet: build one with the reflex skill")
        })?)?;
        from = v["snapshot"]
            .as_str()
            .context("missing template snapshot")?
            .to_owned();
    }
    ensure!(!from.contains(['\r', '\n']), "invalid snapshot");
    let lifetime = lifetime.unwrap_or_else(|| ttl_for(prov, &name));
    check_ttl(lifetime)?;
    fs::create_dir_all(dir().join("machines"))?;
    eprintln!("Starting {service} sandbox...");
    let (id, via, gcp_meta) = match prov {
        Provider::Gcp => {
            let (display, id, via, gmeta) = gcp::create(
                &name,
                &from,
                &size,
                &meta,
                gcp_project.as_deref(),
                gcp_zone.as_deref(),
                no_iap,
            )?;
            if name.is_empty() {
                name = display;
            }
            (id, via, Some(gmeta))
        }
        Provider::Boat => {
            let mut c = Command::new("boat");
            c.args(["new", "--json", "--no-update"]);
            if !from.is_empty() {
                c.args(["--from", &from]);
            }
            if !size.is_empty() {
                c.args(["--type", &size]);
            }
            let out = c
                .arg("--ttl")
                .arg(lifetime.to_string())
                .args(["--name", if name.is_empty() { "reflex" } else { &name }])
                .output()?;
            ensure!(out.status.success(), "boat new failed");
            let mut data = out.stdout;
            data.extend(out.stderr);
            let id = regex::bytes::Regex::new(r#""id"\s*:\s*"(bx_[A-Za-z0-9]+)""#)?
                .captures_iter(&data)
                .last()
                .context("boat new gave no sandbox id")?;
            let id = std::str::from_utf8(&id[1])?;
            if name.is_empty() {
                name = format!("boat-{}", &id[3..])
            }
            (id.to_owned(), format!("boat ssh {id}"), None)
        }
        Provider::Instabox => {
            let flags = size_flags(&size)?;
            if idle.is_empty() {
                idle = env::var("REFLEX_INSTABOX_IDLE").unwrap_or_else(|_| "15m".into())
            }
            if meta.is_empty() {
                meta.push("reflex=1".into())
            }
            let display = if name.is_empty() {
                format!("reflex-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
            } else {
                name.clone()
            };
            let create = |suspend: bool| {
                let mut c = Command::new("instabox");
                c.args(["create", "--json"]);
                if suspend {
                    c.args(["--auto-suspend", &idle]);
                }
                for m in &meta {
                    c.args(["--meta", m]);
                }
                if !from.is_empty() {
                    c.args(["--snapshot", &from]);
                }
                c.args(&flags).args(["--name", &display]).output()
            };
            let mut result = create(true)?;
            if !result.status.success()
                && String::from_utf8_lossy(&result.stdout).contains("spec_not_allowed")
            {
                result = create(false)?;
            }
            let v: Value =
                serde_json::from_slice(&result.stdout).context("instabox create failed")?;
            ensure!(
                result.status.success(),
                "instabox create failed: {}",
                v["error"]["message"].as_str().unwrap_or("no details")
            );
            let id = v["id"].as_str().context("instabox create gave no box id")?;
            let short = id
                .strip_prefix("m_")
                .filter(|s| !s.is_empty())
                .context("invalid instabox id")?;
            id_check(id)?;
            if name.is_empty() {
                name = format!("instabox-{}", &short[..short.len().min(8)])
            }
            (id.to_owned(), format!("instabox ssh {id} --"), None)
        }
    };
    join_with_meta(&name, &id, &via, &from, lifetime, no_link, gcp_meta.as_ref())?;
    println!("{name}");
    Ok(())
}
fn check_ttl(t: u64) -> Result<()> {
    ensure!(t <= i64::MAX as u64 - 4_000_000_000, "invalid ttl");
    Ok(())
}
fn add(name: &str, via: &str) -> bool {
    quiet(Command::new("hc").args([
        "machine",
        "add",
        "--via",
        via,
        "--name",
        name,
        "--temp",
        "--install",
        "--json",
    ]))
}
fn disconnect(name: &str) {
    quiet(Command::new("hc").args(["machine", "rm", name]));
}
fn wait_for(name: &str, via: Option<&str>) -> Result<()> {
    for i in 1..=if via.is_some() { 180 } else { 90 } {
        if connected(name) {
            return Ok(());
        }
        if let Some(via) = via.filter(|v| i == 20 && !v.is_empty()) {
            if machines()?
                .iter()
                .any(|m| m["name"] == name && m.to_string().contains("different core answers"))
            {
                disconnect(name);
                ensure!(add(name, via), "hc machine add {name} failed");
            }
        }
        sleep(Duration::from_secs(1));
    }
    bail!("{name} didn't connect (hc machine ls)")
}
pub(super) fn join(
    name: &str,
    id: &str,
    via: &str,
    from: &str,
    lifetime: u64,
    no_link: bool,
) -> Result<()> {
    join_with_meta(name, id, via, from, lifetime, no_link, None)
}
fn join_with_meta(
    name: &str,
    id: &str,
    via: &str,
    from: &str,
    lifetime: u64,
    no_link: bool,
    gcp_meta: Option<&gcp::GcpMeta>,
) -> Result<()> {
    check(name)?;
    id_check(id)?;
    check_ttl(lifetime)?;
    ensure!(valid_provider_id(id), "invalid provider id");
    ensure!(!from.contains(['\r', '\n']), "invalid snapshot");
    fs::create_dir_all(dir().join("machines"))?;
    let path = record(name);
    if path.try_exists()? {
        ensure!(
            fs::symlink_metadata(&path)?.is_file()
                && fs::read_to_string(&path)?.lines().next() == Some(id),
            "a different machine already owns {name}"
        );
    }
    let mut f = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    if let Some(meta) = gcp_meta {
        writeln!(f, "{id}\n{from}\n{}", serde_json::to_string(meta)?)?;
    } else {
        writeln!(f, "{id}\n{from}")?;
    }
    f.persist(&path)?;
    let via = stream_via(via);
    eprintln!("Adding {id} to herdr-core as {name}...");
    for i in 1..=4 {
        if add(name, &via) {
            break;
        }
        if i == 4 {
            if target(name).as_deref() == Some(via.as_str()) {
                disconnect(name);
            }
            if delete_with_meta(Some(name), id, gcp_meta) {
                fs::remove_file(&path)?
            }
            bail!("hc machine add {name} failed")
        }
        sleep(Duration::from_secs(5))
    }
    wait_for(name, None)?;
    if matches!(id_provider(id), "gcp" | "instabox") {
        let _ = lifecycle::extend_remote(name, lifetime);
    }
    if provision::automatic(no_link) {
        provision::probe(name, id)?;
        match provision::install(name, id) {
            Ok(()) => {
                raw(Command::new("hc").args(["machine", "rm", name]))?;
                ensure!(add(name, &via), "could not reconnect {name}");
                wait_for(name, None)?;
            }
            Err(e) => eprintln!(
                "{name} remains on provider transport ({e}). Retry with reflex machine link {name}"
            ),
        }
    }
    if !quiet(&mut cli(&["skill", "install", "--on", name])) {
        eprintln!("the reflex skill isn't on {name}: reflex setup skill --on {name}")
    }
    let _ = mesh::sync();
    Ok(())
}
fn delete_with_meta(name: Option<&str>, id: &str, gcp_meta: Option<&gcp::GcpMeta>) -> bool {
    match id_provider(id) {
        "gcp" => {
            let owned_meta;
            let meta = match gcp_meta {
                Some(m) => m,
                None => match gcp::meta_for(name, id) {
                    Ok(m) => {
                        owned_meta = m;
                        &owned_meta
                    }
                    Err(_) => return false,
                },
            };
            gcp::delete(id, meta)
        }
        "boat" => quiet(Command::new("boat").args(["delete", "--yes", "--no-update", id])),
        _ => quiet(Command::new("instabox").args(["rm", "--yes", id])),
    }
}
pub(super) fn remove(name: &str) -> Result<()> {
    check(name)?;
    let path = record(name);
    ensure!(
        path.is_file() && !path.is_symlink(),
        "{name} isn't a machine Reflex made: remove it with hc machine rm"
    );
    let (prov, id) = sandbox_info(name)?;
    ensure!(valid_provider_id(&id), "invalid managed machine record");
    let gcp_meta = if prov == "gcp" {
        gcp::meta_for(Some(name), &id).ok()
    } else {
        None
    };
    disconnect(name);
    let _ = mesh::unshare(name);
    if !delete_with_meta(Some(name), &id, gcp_meta.as_ref()) {
        eprintln!("deleting {id} failed: delete it with {}", id_provider(&id))
    }
    fs::remove_file(path)?;
    let sent = dir().join("sent").join(name);
    if sent.is_dir() {
        fs::remove_dir_all(sent)?
    }
    println!("removed {name} ({id})");
    Ok(())
}
fn list() -> Result<()> {
    let d = dir().join("machines");
    if !d.exists() {
        return Ok(());
    }
    let mut paths = fs::read_dir(d)?.collect::<std::io::Result<Vec<_>>>()?;
    paths.sort_by_key(|p| p.file_name());
    for entry in paths {
        if !entry.file_type()?.is_file() || entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let b = fs::read_to_string(entry.path())?;
        let mut lines = b.lines();
        println!(
            "{}\t{}\t{}",
            entry.file_name().to_string_lossy(),
            lines.next().unwrap_or_default(),
            lines.next().unwrap_or_default()
        );
    }
    Ok(())
}
fn print_providers(as_json: bool) -> Result<()> {
    let list = providers_status();
    if as_json {
        println!("{}", Value::Array(list));
    } else {
        for p in list {
            let name = p["provider"].as_str().unwrap_or_default();
            let state = if p["ready"] == true {
                "ready"
            } else if p["installed"] == true {
                "installed (not configured)"
            } else {
                "not installed"
            };
            let mark = if p["selected"] == true { "*" } else { " " };
            println!("{mark} {name}\t{state}");
        }
    }
    Ok(())
}
pub(super) fn run(a: &[String]) -> Result<()> {
    let args: Vec<_> = a.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["new", ..] => new_machine(&a[1..]),
        ["ls"] => list(),
        ["providers"] => print_providers(false),
        ["providers", "--json"] => print_providers(true),
        ["available", "--providers"] => print_providers(false),
        ["available", "--providers", "--json"] | ["available", "--json", "--providers"] => {
            print_providers(true)
        }
        ["available"] => {
            if home().join(".reflex/home").metadata().is_ok_and(|f|f.len()>0) {
                run_cmd(&mut cli(&["home", "machines"]))
            } else {
                run_cmd(Command::new("hc").args(["machine", "ls"]))
            }
        }
        ["mesh"] | ["mesh", "sync"] => mesh::sync(),
        ["ssh-route", target] => super::routes::ssh_route(target),
        ["stream-via", via] => {
            print!("{}", stream_via(via));
            Ok(())
        }
        ["rm", name] => remove(name),
        ["unshare", name] => {
            check(name)?;
            mesh::unshare(name)
        }
        ["link" | "provision", name] => {
            let (_, id) = sandbox_info(name)?;
            provision::install(name, &id)?;
            eprintln!("Link verified. Already connected sessions keep their transport until reconnect.");
            Ok(())
        }
        ["sessions", name] => lifecycle::sessions(name),
        ["terminals", name] => {
            if *name != "." {check(name)?}
            let data=rsh(name, r#"PATH="$HOME/.local/bin:$PATH"; herdr-core ls --json"#)?;
            println!("{data}");
            Ok(())
        }
        [sub, name, rest @ ..] => lifecycle::run(sub, name, rest),
        _ => bail!("machine new|link|rm|ls|available|providers|extend|state|resume|pause|off|lapse|busy|hold|terminals|sessions")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_canonical_order() {
        let names: Vec<_> = Provider::ALL.iter().map(|p| p.as_str()).collect();
        assert_eq!(names, ["gcp", "boat", "instabox"]);
    }
    #[test]
    fn native_relay_location() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;
        let scripts = root.join("scripts");
        fs::create_dir(&scripts)?;
        fs::create_dir(root.join("build"))?;
        let binary = root.join("build/reflex-stream");
        fs::write(&binary, b"fixture")?;
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o755))?;
        assert!(native_relay(&scripts).is_none());
        fs::create_dir(root.join("streaming"))?;
        fs::write(root.join("streaming/Cargo.toml"), b"")?;
        assert_eq!(native_relay(&scripts), Some(binary.clone()));
        let bundled = scripts.join("reflex-stream-native");
        std::os::unix::fs::symlink(&binary, &bundled)?;
        assert_eq!(native_relay(&scripts), Some(bundled));
        Ok(())
    }
    #[test]
    fn targets() {
        assert_eq!(
            parsed_target(
                "sh -c 'relay' reflex-stream /bin/app /opt/homebrew/bin/gcloud compute ssh gcp-abc12345 --project=demo-proj --zone=us-central1-a --tunnel-through-iap --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command",
                false
            ),
            Some(("gcp".into(), "gcp_gcp-abc12345".into()))
        );
        assert_eq!(
            parsed_target(
                "sh -c 'relay' reflex-stream /bin/app /bin/instabox ssh m_abc --",
                false
            ),
            Some(("instabox".into(), "m_abc".into()))
        );
        assert_eq!(parsed_target("boat ssh bx_abc", false), None);
        assert_eq!(
            parsed_target("boat ssh bx_abc", true),
            Some(("boat".into(), "bx_abc".into()))
        );
        assert_eq!(id_provider("gcp_demo"), "gcp");
        assert_eq!(id_provider("bx_abc"), "boat");
        assert_eq!(id_provider("m_abc"), "instabox");
        assert_eq!(
            size_flags("8x16").unwrap(),
            ["--vcpus", "8", "--mem-mib", "16384"]
        );
        for bad in ["..", "-evil", "foo;bad", "../x", "/tmp"] {
            assert!(!valid(bad))
        }
        for bad in ["x", "0x0", "8x", "2x9999999999"] {
            assert!(size_flags(bad).is_err())
        }
    }
}
pub(super) fn delete_sandbox(id: &str) -> Result<()> {
    id_check(id)?;
    ensure!(valid_provider_id(id), "invalid sandbox id");
    ensure!(delete_with_meta(None, id, None), "deleting {id} failed");
    Ok(())
}
pub(super) fn delete_gcp_sandbox(id: &str, meta: &gcp::GcpMeta) -> Result<()> {
    id_check(id)?;
    ensure!(id.starts_with("gcp_"), "invalid gcp sandbox id");
    ensure!(gcp::delete(id, meta), "deleting {id} failed");
    Ok(())
}
