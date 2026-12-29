//! Google Cloud Compute Engine sandbox provider (`gcp`).
//! Never hardcode any GCP project ID: always resolve from explicit flags,
//! environment variables (`REFLEX_GCP_PROJECT`, `GCP_PROJECT`, `GOOGLE_CLOUD_PROJECT`),
//! Reflex settings (`settings.json`), or `gcloud config get-value project`.
use super::*;
use serde::{Deserialize, Serialize};

pub(crate) const DEFAULT_ZONE: &str = "us-central1-a";
pub(crate) const DEFAULT_MACHINE_TYPE: &str = "e2-standard-4";
pub(crate) const DEFAULT_DISK_SIZE: &str = "50GB";
pub(crate) const DEFAULT_IMAGE_FAMILY: &str = "ubuntu-2404-lts-amd64";
pub(crate) const DEFAULT_IMAGE_PROJECT: &str = "ubuntu-os-cloud";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct GcpMeta {
    pub project: String,
    pub zone: String,
    #[serde(default = "default_iap")]
    pub iap: bool,
}

fn default_iap() -> bool {
    true
}

fn non_empty_env(keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| {
        env::var(k)
            .ok()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty() && v != "(unset)")
    })
}

fn gcloud_config_value(key: &str) -> Option<String> {
    let out = Command::new("gcloud")
        .args(["config", "get-value", key, "--quiet"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let val = String::from_utf8(out.stdout).ok()?.trim().to_owned();
    (!val.is_empty() && val != "(unset)").then_some(val)
}

fn valid_gcp_token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-.:".contains(&b))
}

fn valid_instance_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.as_bytes()[s.len() - 1].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub(crate) fn sanitize_instance_name(requested: &str) -> String {
    let mut out = String::with_capacity(requested.len().min(63));
    for b in requested.bytes() {
        let c = b.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' {
            out.push(c as char);
        } else {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_owned();
    let mut name = if trimmed.is_empty() {
        format!("gcp-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
    } else if !trimmed.as_bytes()[0].is_ascii_lowercase() {
        format!("gcp-{trimmed}")
    } else {
        trimmed
    };
    if name.len() > 63 {
        name.truncate(63);
        while name.ends_with('-') {
            name.pop();
        }
    }
    if name.is_empty() {
        format!("gcp-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
    } else {
        name
    }
}

pub(crate) fn sanitize_label(s: &str) -> String {
    let mut out = String::with_capacity(s.len().min(63));
    for b in s.bytes() {
        let c = b.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || c == b'_' {
            out.push(c as char);
        } else {
            out.push('-');
        }
        if out.len() >= 63 {
            break;
        }
    }
    out.trim_matches(['-', '_']).to_owned()
}

pub(crate) fn resolve_project(explicit: Option<&str>) -> Result<String> {
    if let Some(p) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        ensure!(valid_gcp_token(p), "invalid GCP project id: {p}");
        return Ok(p.to_owned());
    }
    if let Some(p) = non_empty_env(&["REFLEX_GCP_PROJECT", "GCP_PROJECT", "GOOGLE_CLOUD_PROJECT"]) {
        ensure!(valid_gcp_token(&p), "invalid GCP project id: {p}");
        return Ok(p);
    }
    if let Some(p) = settings_string("gcpProject").filter(|s| s != "(unset)") {
        ensure!(valid_gcp_token(&p), "invalid GCP project id: {p}");
        return Ok(p);
    }
    if let Some(p) = gcloud_config_value("project") {
        ensure!(valid_gcp_token(&p), "invalid GCP project id: {p}");
        return Ok(p);
    }
    bail!(
        "no GCP project configured: pass --project, set REFLEX_GCP_PROJECT / GCP_PROJECT / GOOGLE_CLOUD_PROJECT, configure Settings → Machines → Google Cloud, or run `gcloud config set project PROJECT_ID`"
    )
}

pub(crate) fn resolve_zone(explicit: Option<&str>) -> Result<String> {
    let candidate = explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| non_empty_env(&["REFLEX_GCP_ZONE", "CLOUDSDK_COMPUTE_ZONE", "GCP_ZONE"]))
        .or_else(|| settings_string("gcpZone").filter(|s| s != "(unset)"))
        .or_else(|| gcloud_config_value("compute/zone"))
        .unwrap_or_else(|| DEFAULT_ZONE.to_owned());
    ensure!(
        valid_gcp_token(&candidate) && !candidate.contains(':'),
        "invalid GCP zone: {candidate}"
    );
    Ok(candidate)
}

pub(crate) fn resolve_machine_type(size: &str) -> Result<String> {
    let raw = if !size.trim().is_empty() {
        size.trim().to_owned()
    } else if let Some(v) = non_empty_env(&["REFLEX_GCP_MACHINE_TYPE"]) {
        v
    } else if let Some(v) = settings_string("gcpMachineType") {
        v
    } else {
        DEFAULT_MACHINE_TYPE.to_owned()
    };
    let mapped = match raw.as_str() {
        "small" => "e2-standard-2",
        "default" => DEFAULT_MACHINE_TYPE,
        "large" => "e2-standard-8",
        "xlarge" => "e2-standard-16",
        "2x4" => "e2-medium",
        "2x8" => "e2-standard-2",
        "4x8" => "e2-highcpu-4",
        "4x16" => "e2-standard-4",
        "8x16" => "e2-highcpu-8",
        "8x32" => "e2-standard-8",
        "16x32" => "e2-highcpu-16",
        "16x64" => "e2-standard-16",
        "32x64" => "n2-standard-16",
        other => other,
    };
    ensure!(
        valid_instance_name(mapped),
        "invalid GCP machine type: {raw}"
    );
    Ok(mapped.to_owned())
}

pub(crate) fn resolve_iap(no_iap: bool) -> bool {
    if no_iap {
        return false;
    }
    if let Some(v) = non_empty_env(&["REFLEX_GCP_IAP"]) {
        return !matches!(v.to_ascii_lowercase().as_str(), "0" | "false" | "no" | "off");
    }
    if let Some(b) = settings_bool("gcpIap") {
        return b;
    }
    true
}

pub(crate) fn has_auth() -> bool {
    if let Some(creds) = non_empty_env(&["GOOGLE_APPLICATION_CREDENTIALS"]) {
        if Path::new(&creds).is_file() {
            return true;
        }
    }
    let Ok(out) = Command::new("gcloud")
        .args([
            "auth",
            "list",
            "--filter=status:ACTIVE",
            "--format=value(account)",
            "--quiet",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    out.status.success() && !String::from_utf8_lossy(&out.stdout).trim().is_empty()
}

pub(crate) fn available() -> bool {
    which("gcloud").is_some() && resolve_project(None).is_ok() && has_auth()
}

pub(crate) fn instance_from_id(id: &str) -> Option<&str> {
    id.strip_prefix("gcp_")
        .filter(|s| valid_instance_name(s))
}

pub(crate) fn via_command(instance: &str, meta: &GcpMeta) -> String {
    let iap = if meta.iap {
        " --tunnel-through-iap"
    } else {
        ""
    };
    format!(
        "gcloud compute ssh {instance} --project={} --zone={}{iap} --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command",
        meta.project, meta.zone
    )
}

pub(crate) fn parse_via(s: &str) -> Option<(String, GcpMeta)> {
    static RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?:^|\s)\S*?gcloud\s+compute\s+ssh\s+([a-z][a-z0-9-]{0,62})\s+--project=([A-Za-z0-9_.:-]+)\s+--zone=([a-z0-9-]+)((?:\s+--tunnel-through-iap)?)\s+--quiet\s+--ssh-flag=-T\s+--ssh-flag=-oBatchMode=yes\s+--command(?:\s|$)",
        )
        .unwrap()
    });
    let c = RE.captures(s)?;
    let instance = c[1].to_owned();
    let project = c[2].to_owned();
    let zone = c[3].to_owned();
    let iap = !c[4].trim().is_empty();
    if !valid_instance_name(&instance) || !valid_gcp_token(&project) || !valid_gcp_token(&zone) {
        return None;
    }
    Some((
        format!("gcp_{instance}"),
        GcpMeta { project, zone, iap },
    ))
}

pub(crate) fn meta_for(name: Option<&str>, id: &str) -> Result<GcpMeta> {
    if let Some(n) = name {
        if record(n).is_file() {
            if let Ok(data) = fs::read_to_string(record(n)) {
                if let Some(line3) = data.lines().nth(2).filter(|l| !l.trim().is_empty()) {
                    if let Ok(m) = serde_json::from_str::<GcpMeta>(line3) {
                        return Ok(m);
                    }
                }
            }
        }
        if let Some(t) = target(n) {
            if let Some((_, m)) = parse_via(&t) {
                return Ok(m);
            }
        }
    }
    // Scan managed records by id if caller only had the id (e.g. lane cleanup).
    if let Ok(entries) = fs::read_dir(dir().join("machines")) {
        for entry in entries.flatten() {
            if let Ok(data) = fs::read_to_string(entry.path()) {
                let mut lines = data.lines();
                if lines.next() == Some(id) {
                    let _ = lines.next();
                    if let Some(line3) = lines.next() {
                        if let Ok(m) = serde_json::from_str::<GcpMeta>(line3) {
                            return Ok(m);
                        }
                    }
                }
            }
        }
    }
    Ok(GcpMeta {
        project: resolve_project(None)?,
        zone: resolve_zone(None)?,
        iap: resolve_iap(false),
    })
}

pub(crate) fn create(
    requested_name: &str,
    from: &str,
    size: &str,
    meta_pairs: &[String],
    explicit_project: Option<&str>,
    explicit_zone: Option<&str>,
    no_iap: bool,
) -> Result<(String, String, String, GcpMeta)> {
    let project = resolve_project(explicit_project)?;
    let zone = resolve_zone(explicit_zone)?;
    let machine_type = resolve_machine_type(size)?;
    let iap = resolve_iap(no_iap);

    let (display_name, instance) = if requested_name.is_empty() {
        let short = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let n = format!("gcp-{short}");
        (n.clone(), n)
    } else {
        let inst = if requested_name.starts_with("gcp-")
            || requested_name.starts_with("lane-")
            || requested_name.starts_with("reflex-")
        {
            sanitize_instance_name(requested_name)
        } else {
            sanitize_instance_name(&format!("reflex-{requested_name}"))
        };
        (requested_name.to_owned(), inst)
    };
    ensure!(
        valid_instance_name(&instance),
        "invalid GCP instance name: {instance}"
    );

    let mut labels = vec![
        "managed-by=reflex".to_owned(),
        format!("reflex-machine={}", sanitize_label(&display_name)),
    ];
    for pair in meta_pairs {
        if let Some((k, v)) = pair.split_once('=') {
            let k = sanitize_label(k);
            let v = sanitize_label(v);
            if !k.is_empty() && k.as_bytes()[0].is_ascii_lowercase() && !labels.iter().any(|l| l.starts_with(&format!("{k}="))) {
                labels.push(format!("{k}={v}"));
            }
        }
    }

    let disk_size = non_empty_env(&["REFLEX_GCP_DISK_SIZE"]).unwrap_or_else(|| DEFAULT_DISK_SIZE.into());
    let mut cmd = Command::new("gcloud");
    cmd.args([
        "compute",
        "instances",
        "create",
        &instance,
        &format!("--project={project}"),
        &format!("--zone={zone}"),
        &format!("--machine-type={machine_type}"),
        &format!("--labels={}", labels.join(",")),
        "--boot-disk-auto-delete",
        &format!("--boot-disk-size={disk_size}"),
        "--boot-disk-type=pd-balanced",
        "--format=json",
        "--quiet",
    ]);
    if !from.is_empty() {
        cmd.args([
            &format!("--image={from}"),
            &format!("--image-project={project}"),
        ]);
    } else {
        let family = non_empty_env(&["REFLEX_GCP_IMAGE_FAMILY"])
            .unwrap_or_else(|| DEFAULT_IMAGE_FAMILY.into());
        let img_proj = non_empty_env(&["REFLEX_GCP_IMAGE_PROJECT"])
            .unwrap_or_else(|| DEFAULT_IMAGE_PROJECT.into());
        cmd.args([
            &format!("--image-family={family}"),
            &format!("--image-project={img_proj}"),
        ]);
    }
    let out = cmd.stdin(Stdio::null()).output().context("running gcloud compute instances create")?;
    ensure!(
        out.status.success(),
        "gcloud compute instances create failed: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );

    let gcp_meta = GcpMeta { project, zone, iap };
    let id = format!("gcp_{instance}");
    let via = via_command(&instance, &gcp_meta);

    // Wait briefly for sshd on the new VM so `hc machine add --install` succeeds cleanly.
    wait_for_ssh(&instance, &gcp_meta);

    Ok((display_name, id, via, gcp_meta))
}

fn wait_for_ssh(instance: &str, meta: &GcpMeta) {
    if non_empty_env(&["REFLEX_GCP_SKIP_SSH_WAIT"]).is_some() {
        return;
    }
    for _ in 0..24 {
        let mut c = Command::new("gcloud");
        c.args([
            "compute",
            "ssh",
            instance,
            &format!("--project={}", meta.project),
            &format!("--zone={}", meta.zone),
        ]);
        if meta.iap {
            c.arg("--tunnel-through-iap");
        }
        c.args([
            "--quiet",
            "--ssh-flag=-T",
            "--ssh-flag=-oBatchMode=yes",
            "--ssh-flag=-oConnectTimeout=10",
            "--command",
            "true",
        ]);
        if quiet(&mut c) {
            return;
        }
        sleep(Duration::from_secs(5));
    }
}

pub(crate) fn describe(id: &str, meta: &GcpMeta) -> Result<Value> {
    let instance = instance_from_id(id).context("invalid GCP sandbox id")?;
    let out = raw(Command::new("gcloud").args([
        "compute",
        "instances",
        "describe",
        instance,
        &format!("--project={}", meta.project),
        &format!("--zone={}", meta.zone),
        "--format=json",
        "--quiet",
    ]))?;
    Ok(serde_json::from_str(&out)?)
}

pub(crate) fn normalize_status(v: &Value) -> Result<String> {
    let status = v["status"].as_str().context("missing GCE instance status")?;
    Ok(match status {
        "RUNNING" => "running",
        "PROVISIONING" | "STAGING" | "REPAIRING" => "starting",
        "STOPPING" | "SUSPENDING" => "stopping",
        "SUSPENDED" => "suspended",
        "TERMINATED" => "stopped",
        _ => "error",
    }
    .into())
}

pub(crate) fn power(op: &str, id: &str, meta: &GcpMeta) -> Result<()> {
    let instance = instance_from_id(id).context("invalid GCP sandbox id")?;
    let out = Command::new("gcloud")
        .args([
            "compute",
            "instances",
            op,
            instance,
            &format!("--project={}", meta.project),
            &format!("--zone={}", meta.zone),
            "--quiet",
        ])
        .stdin(Stdio::null())
        .output()?;
    ensure!(
        out.status.success(),
        "gcloud compute instances {op} {instance} failed: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(())
}

pub(crate) fn delete(id: &str, meta: &GcpMeta) -> bool {
    let Some(instance) = instance_from_id(id) else {
        return false;
    };
    quiet(Command::new("gcloud").args([
        "compute",
        "instances",
        "delete",
        instance,
        &format!("--project={}", meta.project),
        &format!("--zone={}", meta.zone),
        "--delete-disks=all",
        "--quiet",
    ]))
}

pub(crate) fn create_image(id: &str, meta: &GcpMeta, image_name: &str) -> Result<()> {
    let instance = instance_from_id(id).context("invalid GCP sandbox id")?;
    ensure!(valid_instance_name(image_name), "invalid GCE image name: {image_name}");
    power("stop", id, meta)?;
    let out = Command::new("gcloud")
        .args([
            "compute",
            "images",
            "create",
            image_name,
            &format!("--project={}", meta.project),
            &format!("--source-disk={instance}"),
            &format!("--source-disk-zone={}", meta.zone),
            "--labels=managed-by=reflex,reflex-template=1",
            "--quiet",
        ])
        .stdin(Stdio::null())
        .output()?;
    ensure!(
        out.status.success(),
        "gcloud compute images create {image_name} failed: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(())
}

pub(crate) fn delete_image(project: &str, image_name: &str) -> Result<()> {
    ensure!(valid_gcp_token(project), "invalid GCP project");
    ensure!(valid_instance_name(image_name), "invalid GCE image name");
    output(Command::new("gcloud").args([
        "compute",
        "images",
        "delete",
        image_name,
        &format!("--project={project}"),
        "--quiet",
    ]))?;
    Ok(())
}

pub(crate) fn list_lanes() -> Result<Vec<(String, String, String, GcpMeta)>> {
    let project = resolve_project(None)?;
    let raw_out = output(Command::new("gcloud").args([
        "compute",
        "instances",
        "list",
        &format!("--project={project}"),
        "--filter=labels.managed-by=reflex AND labels.reflex=lane",
        "--format=json",
        "--quiet",
    ]))
    .context("gcloud compute instances list failed")?;
    let rows: Vec<Value> = serde_json::from_str(&raw_out)?;
    let mut out = vec![];
    for v in rows {
        let Some(instance) = v["name"].as_str() else {
            continue;
        };
        let zone = v["zone"]
            .as_str()
            .and_then(|z| z.rsplit('/').next())
            .unwrap_or(DEFAULT_ZONE)
            .to_owned();
        let lane = v["labels"]["lane"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| {
                instance
                    .strip_prefix("lane-")
                    .unwrap_or(instance)
                    .to_owned()
            });
        let state = normalize_status(&v).unwrap_or_else(|_| "unknown".into());
        out.push((
            lane,
            format!("gcp_{instance}"),
            state,
            GcpMeta {
                project: project.clone(),
                zone,
                iap: resolve_iap(false),
            },
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn machine_type_mapping_and_validation() {
        assert_eq!(resolve_machine_type("small").unwrap(), "e2-standard-2");
        assert_eq!(resolve_machine_type("large").unwrap(), "e2-standard-8");
        assert_eq!(resolve_machine_type("4x16").unwrap(), "e2-standard-4");
        assert_eq!(resolve_machine_type("n2-standard-8").unwrap(), "n2-standard-8");
        assert!(resolve_machine_type("bad;type").is_err());
        assert!(resolve_machine_type("-evil").is_err());
    }

    #[test]
    fn instance_and_label_sanitization() {
        assert_eq!(sanitize_instance_name("My_Box.1"), "my-box-1");
        assert_eq!(sanitize_instance_name("123box"), "gcp-123box");
        assert_eq!(sanitize_label("My/Machine.Name"), "my-machine-name");
    }

    #[test]
    fn via_roundtrip_with_and_without_iap() {
        let meta = GcpMeta {
            project: "my-sandbox-proj".into(),
            zone: "us-central1-a".into(),
            iap: true,
        };
        let via = via_command("gcp-1234abcd", &meta);
        assert_eq!(
            parse_via(&via),
            Some(("gcp_gcp-1234abcd".into(), meta.clone()))
        );
        let wrapped = format!(
            "sh -c 'relay' reflex-stream /bin/stream /opt/homebrew/bin/{via}"
        );
        assert_eq!(parse_via(&wrapped), Some(("gcp_gcp-1234abcd".into(), meta)));

        let no_iap = GcpMeta {
            project: "my-sandbox-proj".into(),
            zone: "europe-west4-a".into(),
            iap: false,
        };
        let via2 = via_command("lane-demo", &no_iap);
        assert!(!via2.contains("--tunnel-through-iap"));
        assert_eq!(parse_via(&via2), Some(("gcp_lane-demo".into(), no_iap)));
    }

    #[test]
    fn status_normalization() {
        assert_eq!(normalize_status(&json!({"status": "RUNNING"})).unwrap(), "running");
        assert_eq!(normalize_status(&json!({"status": "STAGING"})).unwrap(), "starting");
        assert_eq!(normalize_status(&json!({"status": "STOPPING"})).unwrap(), "stopping");
        assert_eq!(normalize_status(&json!({"status": "SUSPENDED"})).unwrap(), "suspended");
        assert_eq!(normalize_status(&json!({"status": "TERMINATED"})).unwrap(), "stopped");
    }
}
