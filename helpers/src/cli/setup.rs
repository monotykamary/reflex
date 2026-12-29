use super::*;
use sha2::{Digest, Sha256};

pub(super) fn template_file_for(service: &str) -> PathBuf {
    let filename = Provider::parse(service)
        .unwrap_or(Provider::Gcp)
        .template_filename();
    dir().join(filename)
}
pub(super) fn template_file() -> PathBuf {
    template_file_for(&provider())
}
fn strip(v: &mut Value) {
    static VOLATILE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re=VOLATILE.get_or_init(||regex::Regex::new("(?i)token|secret|auth|login|session|device|changelog|^last|updated|^recent|history|^default(model|provider|thinking)").unwrap());
    match v {
        Value::Object(obj) => obj.retain(|k, v| {
            if re.is_match(k) {
                return false;
            }
            strip(v);
            true
        }),
        Value::Array(a) => a.iter_mut().for_each(strip),
        _ => (),
    }
}
fn digest(path: &str) -> String {
    let p = path
        .strip_prefix("~/")
        .map(|s| home().join(s))
        .unwrap_or_else(|| PathBuf::from(path));
    let Ok(bytes) = fs::read(p) else {
        return String::new();
    };
    if path.ends_with(".json") {
        if let Ok(mut v @ Value::Object(_)) = serde_json::from_slice::<Value>(&bytes) {
            strip(&mut v);
            return format!("j:{:x}", Sha256::digest(v.to_string().as_bytes()));
        }
    }
    format!("{:x}", Sha256::digest(bytes))
}
fn save(value: &Value) -> Result<()> {
    fs::create_dir_all(dir())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir())?;
    writeln!(tmp, "{value:#}")?;
    tmp.persist(template_file())?;
    Ok(())
}
pub(super) fn template(mut a: &[String]) -> Result<()> {
    if arg(a, 0) == "--provider" {
        ensure!(
            Provider::parse(arg(a, 1)).is_some(),
            "unknown provider (expected gcp, boat or instabox)"
        );
        env::set_var("REFLEX_PROVIDER", &a[1]);
        a = &a[2..];
    }
    let opt = arg(a, 0);
    if !template_file().is_file() {
        println!(
            "{}",
            if opt == "--json" {
                r#"{"state":"none"}"#
            } else {
                "no template"
            }
        );
        bail!(Exit(2))
    }
    let mut t: Value = serde_json::from_slice(&fs::read(template_file())?)?;
    let keep = opt == "--keep" || t["hashing"].as_i64().unwrap_or(1) < 2;
    let mut changed = vec![];
    for (k, v) in t["hashes"]
        .as_object_mut()
        .context("missing template hashes")?
    {
        let now = digest(k);
        if keep {
            *v = now.into()
        } else if *v != now {
            changed.push(k.clone())
        }
    }
    if keep {
        t["hashing"] = 2.into();
        save(&t)?;
    }
    let state = if changed.is_empty() {
        "current"
    } else {
        "stale"
    };
    if opt == "--json" {
        println!(
            "{}",
            json!({"state":state,"snapshot":t["snapshot"],"at":t["at"],"changed":changed})
        )
    } else {
        println!(
            "{}: {state} (built {})",
            t["snapshot"].as_str().unwrap_or_default(),
            t["at"].as_str().unwrap_or_default()
        );
        for k in &changed {
            println!("  changed: {k}")
        }
    }
    if !changed.is_empty() {
        bail!(Exit(1))
    }
    Ok(())
}
pub(super) fn snapshot(a: &[String]) -> Result<()> {
    ensure!(
        a.len() == 3 && a[1] == "--manifest",
        "snapshot MACHINE --manifest FILE"
    );
    let m = &a[0];
    ensure!(
        !m.contains('/') && !matches!(m.as_str(), "" | "." | ".."),
        "invalid machine name"
    );
    let manifest: Value = serde_json::from_slice(&fs::read(&a[2])?)?;
    let mut hashes = json!({});
    for input in manifest["inputs"]
        .as_array()
        .context("manifest requires inputs")?
    {
        let key = input.as_str().context("invalid input path")?;
        hashes[key] = digest(key).into();
    }
    let rec =
        fs::read_to_string(dir().join("machines").join(m)).context("not a managed sandbox")?;
    let id = rec.lines().next().context("empty machine record")?;
    let prov_name = machine::id_provider(id);
    let prov = Provider::parse(prov_name).context("unknown sandbox provider")?;
    env::set_var("REFLEX_PROVIDER", prov.as_str());
    machine::clean_identity(m).context("Cannot verify sandbox is free of credentials, Link and Tailscale identity. Build a fresh template with machine new --no-link")?;
    let now = chrono::Utc::now();
    let mut name = env::var("REFLEX_TEMPLATE").unwrap_or_else(|_| "reflex-template".into());
    let old = fs::read(template_file())
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    if matches!(prov, Provider::Gcp | Provider::Instabox) {
        name.push_str(&now.format("-%Y%m%d-%H%M%S").to_string());
    }
    if prov == Provider::Gcp {
        name = machine::gcp::sanitize_instance_name(&name);
    }
    let gcp_meta = if prov == Provider::Gcp {
        Some(machine::gcp::meta_for(Some(m), id)?)
    } else {
        None
    };
    let mut t = json!({"snapshot":name,"sandbox":id,"at":now.format("%Y-%m-%dT%H:%M:%SZ").to_string(),"hashes":hashes,"manifest":manifest,"hashing":2});
    if let Some(meta) = &gcp_meta {
        t["project"] = meta.project.clone().into();
        t["zone"] = meta.zone.clone().into();
    }
    rsh_input(
        m,
        r#"mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/template.json""#,
        t.to_string().as_bytes(),
    )?;
    match prov {
        Provider::Gcp => {
            let meta = gcp_meta.as_ref().unwrap();
            machine::gcp::create_image(id, meta, &name)?;
        }
        Provider::Boat => {
            output(Command::new("boat").args(["snapshot", "--no-update", id, &name]))?;
        }
        Provider::Instabox => {
            output(Command::new("instabox").args(["snapshot", "save", id, "--name", &name]))?;
        }
    }
    save(&t)?;
    if let Some(prev) = old
        .as_ref()
        .and_then(|v| v["snapshot"].as_str())
        .filter(|p| !p.is_empty() && *p != name)
    {
        match prov {
            Provider::Gcp => {
                let prev_project = old
                    .as_ref()
                    .and_then(|v| v["project"].as_str())
                    .map(str::to_owned)
                    .or_else(|| gcp_meta.as_ref().map(|m| m.project.clone()));
                if let Some(proj) = prev_project {
                    if machine::gcp::delete_image(&proj, prev).is_err() {
                        eprintln!("the old template image {prev} is still there")
                    }
                }
            }
            Provider::Instabox => {
                if output(Command::new("instabox").args(["snapshot", "rm", "--yes", prev])).is_err()
                {
                    eprintln!("the old template {prev} is still there")
                }
            }
            Provider::Boat => {}
        }
    }
    println!("{name}");
    Ok(())
}
pub(super) fn send_tool(m: &str, tool: &str, dest: &str) -> Result<()> {
    let platform = rsh(m, r#"printf "%s-%s" "$(uname -s)" "$(uname -m)""#)?;
    let local = format!(
        "{}-{}",
        output(Command::new("uname").arg("-s"))?,
        output(Command::new("uname").arg("-m"))?
    );
    let tmp = tempfile::tempdir()?;
    let src = if platform == local {
        match tool {
            "reflex-helper" => helper(),
            "reflex-keys" => profile::keys_bin()?,
            _ => here().join(tool),
        }
    } else {
        let arch = match platform.as_str() {
            "Linux-x86_64" => "amd64",
            "Linux-aarch64" | "Linux-arm64" => "arm64",
            _ => bail!("unsupported platform {platform} for {tool}"),
        };
        let file = format!("{tool}-linux-{arch}");
        let gz = here().join(format!("{file}.gz"));
        if gz.is_file() {
            let path = tmp.path().join(tool);
            let mut d = flate2::read::GzDecoder::new(fs::File::open(gz)?);
            std::io::copy(&mut d, &mut fs::File::create(&path)?)?;
            path
        } else {
            here().join("../build").join(file)
        }
    };
    ensure!(src.is_file(), "missing {tool} for {platform}");
    let parent = Path::new(dest)
        .parent()
        .context("missing tool directory")?
        .display();
    let remote = rsh(
        m,
        &format!(r#"umask 077; mkdir -p "$HOME/{parent}" && mktemp "$HOME/{dest}.XXXXXXXX""#),
    )?;
    let suffix = remote.rsplit_once('.').context("invalid temporary path")?.1;
    ensure!(
        suffix.len() == 8
            && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
            && remote.starts_with('/')
            && remote.ends_with(&format!("/{dest}.{suffix}")),
        "unexpected staging path"
    );
    let stage = format!("{dest}.{suffix}");
    put(m, &src, &stage)?;
    rsh(
        m,
        &format!(
            r#"cd "$HOME" && chmod 700 {0} && [ ! -d {1} ] && mv -f {0} {1}"#,
            q(&stage),
            q(dest)
        ),
    )?;
    Ok(())
}
pub(super) fn install() -> Result<()> {
    let bin = home().join(".local/bin");
    fs::create_dir_all(&bin)?;
    let tmp = tempfile::tempdir_in(&bin)?;
    for (src, name) in [
        (helper(), "reflex"),
        (here().join("reflex-gate.sh"), "reflex-gate"),
    ] {
        if !src.is_file() {
            continue;
        }
        std::os::unix::fs::symlink(src, tmp.path().join(name))?;
        fs::rename(tmp.path().join(name), bin.join(name))?;
    }
    println!("linked ~/.local/bin/reflex");
    Ok(())
}
pub(super) fn skill(a: &[String]) -> Result<()> {
    let source = ["../skills/reflex", "../integrations/skills/reflex"]
        .iter()
        .map(|d| here().join(d))
        .find(|d| d.join("SKILL.md").is_file())
        .context("missing reflex skill")?;
    let paths = [".claude", ".codex", ".pi/agent", ".gemini/config"];
    let mut files = vec![];
    for entry in fs::read_dir(source.join("references"))? {
        let file = entry?.file_name();
        if Path::new(&file).extension().is_some_and(|s| s == "md") {
            files.push(Path::new("references").join(file))
        }
    }
    files.push("SKILL.md".into());
    if a.is_empty() {
        for h in paths {
            if !home().join(h).is_dir() {
                continue;
            }
            let d = home().join(h).join("skills/reflex");
            fs::create_dir_all(d.join("references"))?;
            for file in &files {
                fs::copy(source.join(file), d.join(file))?;
            }
            println!("installed ~/{h}/skills/reflex/SKILL.md")
        }
    } else {
        ensure!(
            a.len() == 2 && a[0] == "--on",
            "skill install [--on MACHINE]"
        );
        let m = &a[1];
        let archive = Command::new("tar")
            .current_dir(source)
            .env("COPYFILE_DISABLE", "1")
            .args(["-czf", "-"])
            .args(files)
            .output()?;
        ensure!(archive.status.success(), "couldn't pack skill");
        rsh_input(
            m,
            r#"set -eu
umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tar -xzf - -C "$tmp"
for h in .claude .codex .pi/agent .gemini/config; do
    d="$HOME/$h/skills/reflex"
    mkdir -p "$d/references"
    cp "$tmp"/references/*.md "$d/references/"
    cp "$tmp/SKILL.md" "$d/"
done"#,
            &archive.stdout,
        )?;
        if let Some(p) = ["reflex-workflow.js", "../build/reflex-workflow.js"]
            .iter()
            .map(|s| here().join(s))
            .find(|p| p.is_file())
        {
            put(m, &p, ".local/bin/reflex-workflow.js")?;
        }
        send_tool(m, "reflex-helper", ".local/bin/reflex-helper")?;
        rsh(
            m,
            r#"set -eu
cd "$HOME/.local/bin"
[ ! -d reflex ]
stage=$(mktemp -d .reflex-install.XXXXXXXX)
trap 'rm -f "$stage/reflex"; rmdir "$stage"' EXIT
ln -s reflex-helper "$stage/reflex"
mv -f "$stage/reflex" reflex"#,
        )?;
        profile::keys_send(m)?;
        let _ = profile::gate_send(m, &["install".into()]);
        println!("installed the reflex skill and command on {m}");
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn template_digests_ignore_rotating_credentials() {
        let mut v =
            json!({"token":"gone","a":[{"lastUsed":2,"keep":true}],"defaultModel":"volatile"});
        strip(&mut v);
        assert_eq!(v, json!({"a":[{"keep":true}]}));
    }
}
