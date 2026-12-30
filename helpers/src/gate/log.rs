use super::*;
fn since(v: &str) -> Result<u64> {
    if let Ok(n) = v.parse::<u64>() {
        return Ok(if n < 1_000_000_000_000 { n * 1000 } else { n });
    }
    let unit = v
        .chars()
        .last()
        .context("missing duration")?
        .to_ascii_lowercase();
    let factor = match unit {
        's' => 1,
        'm' => 60,
        'h' => 3600,
        'd' => 86400,
        'w' => 604800,
        _ => bail!("invalid duration"),
    };
    Ok(now().saturating_sub(
        v[..v.len() - 1]
            .trim()
            .parse::<u64>()?
            .saturating_mul(factor * 1000),
    ))
}
fn offline(q: &Value) -> Result<Value> {
    let file = path("REFLEX_GATE_LOG", data()?.join("gate-log.jsonl"));
    let mut rows = vec![];
    if let Ok(fd) = fs::File::open(&file) {
        for line in BufReader::new(fd).lines() {
            let Ok(event) = serde_json::from_str::<Value>(&line?) else {
                continue;
            };
            if q["activeOnly"] == true
                || event["at"].as_u64().unwrap_or(0) < q["sinceMs"].as_u64().unwrap_or(0)
            {
                continue;
            }
            if ["session", "harness"]
                .iter()
                .any(|k| !s(q, k).is_empty() && s(&event, k) != s(q, k))
                || !s(&event, "cwd").contains(s(q, "cwd"))
            {
                continue;
            }
            let p = s(q, "pane");
            if !p.is_empty()
                && s(&event, "pane") != p
                && !s(&event, "pane").ends_with(&format!("/{p}"))
            {
                continue;
            }
            if q["verdicts"].as_array().is_some_and(|v| {
                !v.is_empty() && !v.contains(&event["verdict"]) && !v.contains(&event["rawVerdict"])
            }) {
                continue;
            }
            rows.push(event)
        }
    }
    rows.reverse();
    let n = q["limit"].as_u64().unwrap_or(50);
    if n > 0 {
        rows.truncate(n as usize)
    }
    Ok(json!({"ok":true,"offline":true,"mode":"offline","logPath":file,"events":rows}))
}
pub(super) fn run(sub: &str, args: &[String]) -> Result<()> {
    let mut q = json!({"op":if sub=="state"{"state"}else{"log"},"limit":50});
    let mut raw = false;
    let mut it = args.iter();
    if sub == "deferred" {
        q["verdicts"] = json!(["defer", "reject_hard"])
    }
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--mine" => {
                ensure!(!pane().is_empty(), "--mine requires an active terminal");
                q["pane"] = json!(pane())
            }
            "--json" => raw = true,
            "--all" => q["limit"] = json!(0),
            "--active" => q["activeOnly"] = json!(true),
            "--deferred" => q["verdicts"] = json!(["defer", "reject_hard"]),
            "--help" | "-h" => {
                println!("reflex gate log [--json] [--active] [--deferred] [--mine] [--pane P] [--session ID] [--harness H] [--cwd DIR] [--since DURATION] [--verdict LIST] [--all|--limit N]");
                return Ok(());
            }
            option => {
                let val = it.next().context("missing filter value")?;
                match option {
                    "--verdict" => {
                        q["verdicts"] = json!(val.split(',').map(str::trim).collect::<Vec<_>>())
                    }
                    "--pane" | "--session" | "--cwd" | "--harness" => q[&option[2..]] = json!(val),
                    "--limit" => q["limit"] = json!(val.parse::<u64>()?),
                    "--since" => q["sinceMs"] = json!(since(val)?),
                    _ => bail!("unknown option {option}"),
                }
            }
        }
    }
    let out = request(&socket()?, &q, Duration::from_secs(5), 32 << 20).or_else(|_| offline(&q))?;
    if raw {
        println!("{out}");
        return Ok(());
    }
    let counts = &out["counts"];
    let provider_err = s(&out, "providerError");
    if provider_err.is_empty() {
        println!(
            "Permission Guard: {} · {} · {} deferred · {} blocked",
            s(&out, "mode"),
            if out["isAway"] == true {
                "away"
            } else {
                "present"
            },
            counts["defer"].as_u64().unwrap_or_default(),
            counts["reject_hard"].as_u64().unwrap_or_default()
        );
    } else {
        println!(
            "Permission Guard: {} · {} · {} deferred · {} blocked · PROVIDER ERROR: {}",
            s(&out, "mode"),
            if out["isAway"] == true {
                "away"
            } else {
                "present"
            },
            counts["defer"].as_u64().unwrap_or_default(),
            counts["reject_hard"].as_u64().unwrap_or_default(),
            provider_err
        );
    }
    if sub == "state" {
        return Ok(());
    }
    for e in out["events"].as_array().into_iter().flatten() {
        let label = match s(e, "verdict") {
            "reject_hard" => "BLOCKED",
            "defer" => "DEFERRED",
            "approve" => "APPROVED",
            _ => "ASK",
        };
        let active = out["activePanes"]
            .as_array()
            .is_some_and(|a| a.contains(&e["pane"]))
            || out["activeSessions"]
                .as_array()
                .is_some_and(|a| a.contains(&e["session"]));
        let time = chrono::DateTime::from_timestamp_millis(e["at"].as_i64().unwrap_or_default())
            .map(|t| {
                t.with_timezone(&chrono::Local)
                    .format("%Y-%m-%d %H:%M:%S")
                    .to_string()
            })
            .unwrap_or_default();
        println!(
            "{time} [{label}] {}{} {} {}\n  {}\n  {}",
            if active { "[active] " } else { "" },
            s(e, "pane"),
            s(e, "harness"),
            s(e, "session"),
            s(e, "command"),
            s(e, "reason")
        )
    }
    Ok(())
}
