// Usage only uses existing access tokens. agy can renew non-rotating tokens.
use super::*;
use reqwest::blocking::{Client, RequestBuilder};
fn time(v: &V) -> Option<i64> {
    v.as_f64()
        .map(|x| {
            if x < 1e12 {
                (x * 1000.) as i64
            } else {
                x as i64
            }
        })
        .or_else(|| date(v))
}
fn words(x: &str) -> String {
    x.split(['_', '-'])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            format!("{}{}", c.next().unwrap().to_ascii_uppercase(), c.as_str())
        })
        .collect::<Vec<_>>()
        .join(" ")
}
fn add(out: &mut Vec<V>, label: String, p: Option<f64>, reset: Option<i64>) {
    if let Some(percent) = p.filter(|_| !out.iter().any(|v| v["label"] == label)) {
        out.push(
            json!({"label":label,"percent":percent.round().clamp(0.,100.) as u8,"resetsAt":reset}),
        );
    }
}
fn claude(o: &V, j: &V) -> (String, Vec<V>) {
    let mut out = vec![];
    for l in rows(j, "limits") {
        let label = match s(l, "kind") {
            "weekly_all" => "Week".into(),
            "weekly_scoped" => format!(
                "Week · {}",
                or(s(&l["scope"]["model"], "display_name"), "scoped")
            ),
            k if ["five", "session", "5h"].iter().any(|a| k.contains(a))
                || l["group"] == "session" =>
            {
                "5 hours".into()
            }
            k => words(k),
        };
        add(
            &mut out,
            label,
            l["percent"].as_f64(),
            time(&l["resets_at"]),
        );
    }
    for (k, label) in [
        ("five_hour", "5 hours"),
        ("seven_day", "Week"),
        ("seven_day_opus", "Week · Opus"),
        ("seven_day_sonnet", "Week · Sonnet"),
    ] {
        add(
            &mut out,
            label.into(),
            j[k]["utilization"].as_f64(),
            time(&j[k]["resets_at"]),
        );
    }
    let plan = regex::Regex::new(r"max_(\d+x)")
        .unwrap()
        .captures(s(o, "rateLimitTier"))
        .map(|c| format!("Max {}", &c[1]))
        .unwrap_or_else(|| words(s(o, "subscriptionType")));
    (plan, out)
}
fn codex(j: &V) -> (String, Vec<V>) {
    let mut out = vec![];
    for k in ["primary_window", "secondary_window"] {
        let w = &j["rate_limit"][k];
        let label = match n(w, "limit_window_seconds") {
            0 => "Window".into(),
            604800 => "Week".into(),
            x if x % 86400 == 0 => format!("{} days", x / 86400),
            x => format!("{} hours", (x as f64 / 3600.).round()),
        };
        add(
            &mut out,
            label,
            w["used_percent"].as_f64(),
            time(&w["reset_at"]).or_else(|| {
                w["reset_after_seconds"]
                    .as_i64()
                    .map(|x| now().saturating_add(x.saturating_mul(1000)))
            }),
        );
    }
    (
        match s(j, "plan_type") {
            "promax" => "Pro Max".into(),
            k => words(k),
        },
        out,
    )
}
fn group(g: &V) -> String {
    let name = or(s(g, "displayName"), "Models");
    let trim = regex::Regex::new(r"(?i)\s+models?$").unwrap();
    regex::Regex::new(r"(?i)\s+and\s+")
        .unwrap()
        .replace(&trim.replace(name, ""), " & ")
        .to_string()
}
fn agy(tiers: &V, models: &V, groups: &[V]) -> (String, Vec<V>) {
    let t = if tiers["paidTier"].is_object() {
        &tiers["paidTier"]
    } else {
        &tiers["currentTier"]
    };
    let plan = match s(t, "name") {
        "" | "Antigravity" => words(s(t, "id").trim_end_matches("-tier")),
        name => name.into(),
    };
    let mut out = vec![];
    let mut families = BTreeMap::new();
    for m in models["models"]
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
    {
        let q = &m["quotaInfo"];
        let Some(left) = q["remainingFraction"].as_f64() else {
            continue;
        };
        if m["isInternal"] == true || s(m, "displayName").is_empty() {
            continue;
        }
        let key = match s(m, "modelProvider") {
            "MODEL_PROVIDER_GOOGLE" => (0, "Gemini".to_owned()),
            "MODEL_PROVIDER_ANTHROPIC" => (1, "Claude".into()),
            "MODEL_PROVIDER_OPENAI" => (2, "GPT".into()),
            k => (
                3,
                words(
                    &or(k, "other")
                        .trim_start_matches("MODEL_PROVIDER_")
                        .to_lowercase(),
                ),
            ),
        };
        let slot = families.entry(key).or_insert((f64::INFINITY, None));
        if left < slot.0 {
            *slot = (left, time(&q["resetTime"]))
        }
    }
    for ((_, name), (left, reset)) in families {
        if groups.is_empty() || name == "Gemini" {
            add(
                &mut out,
                if groups.is_empty() {
                    name
                } else {
                    "Gemini · 5h".into()
                },
                Some((1. - left) * 100.),
                reset,
            )
        }
    }
    for g in groups {
        for b in rows(g, "buckets") {
            if b["disabled"] == true {
                continue;
            }
            let name = match s(b, "window") {
                "weekly" => "Week".into(),
                "5h" => "5h".into(),
                x => words(x),
            };
            add(
                &mut out,
                format!("{} · {name}", group(g)),
                b["remainingFraction"].as_f64().map(|x| (1. - x) * 100.),
                time(&b["resetTime"]),
            );
        }
    }
    if let (Some(i), Some(j)) = (
        out.iter().position(|x| x["label"] == "Gemini · Week"),
        out.iter().position(|x| x["label"] == "Gemini · 5h"),
    ) {
        if i > j {
            let v = out.remove(i);
            out.insert(j, v)
        }
    }
    (plan, out)
}
fn report_groups(j: &V) -> Vec<V> {
    if j["status"] != "SUCCESS" {
        return vec![];
    }
    rows(&j["command"]["data"],"groups").iter().map(|g|{
let buckets=rows(g,"buckets").iter().map(|b|json!({"window":b["window"],"remainingFraction":b["remaining_fraction"],"resetTime":b["reset_time"],"disabled":b["disabled"]})).collect::<Vec<_>>();
json!({"displayName":g["name"],"buckets":buckets})
}).collect()
}
fn report(p: &Profile) -> Vec<V> {
    let file = root().join(format!(
        "agy-report-{}.json",
        p.key.replace(['[', ']'], "_")
    ));
    let last = read(&file).unwrap_or_default();
    let fresh = || -> Result<Vec<V>> {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir()?;
        for name in ["open", "xdg-open"] {
            let f = dir.path().join(name);
            fs::write(&f, "#!/bin/sh\nexit 1\n")?;
            fs::set_permissions(f, fs::Permissions::from_mode(0o700))?;
        }
        let r = run(
            p.cmd("agy")
                .current_dir(dir.path())
                .env("BROWSER", dir.path().join("open"))
                .env("PATH", format!("{}:{}", dir.path().display(), path()))
                .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
                .args(["-p", "/usage", "--output-format", "json"]),
            "",
            60,
        )?;
        Ok(report_groups(&serde_json::from_str(&r.out)?))
    };
    if now().saturating_sub(last["at"].as_i64().unwrap_or_default()) >= 900000 {
        if let Ok(groups) = fresh() {
            if !groups.is_empty() {
                let _ = save(&file, &json!({"at":now(),"groups":groups}));
                return groups;
            }
        }
    }
    rows(&last, "groups").to_vec()
}
fn fetch(req: RequestBuilder) -> Result<V> {
    let resp = req.send()?;
    let status = resp.status().as_u16();
    ensure!(
        resp.status().is_success(),
        "{} said {status}{}",
        resp.url().host_str().unwrap_or("provider"),
        if matches!(status, 401 | 403) {
            ": the login here isn't accepted"
        } else {
            ""
        }
    );
    Ok(serde_json::from_reader(resp.take(8 << 20))?)
}
fn agy_token(v: &V) -> Result<V> {
    let j: V = serde_json::from_str(&store::decode(v)?).context("not signed in here")?;
    let t = if j["token"].is_object() {
        j["token"].clone()
    } else {
        j
    };
    ensure!(!s(&t, "access_token").is_empty(), "not signed in here");
    Ok(t)
}
fn query(p: &Profile, client: &Client) -> Result<(String, Vec<V>)> {
    let c = p.read()?;
    ensure!(!c.is_null(), "not signed in here");
    ensure!(
        !p.expiry(&c).is_some_and(|x| x < now()),
        "the access token here has run out (the holder pushes the next one)"
    );
    match p.kind.as_str() {
        "claude" => {
            let o = &c["claudeAiOauth"];
            ensure!(!s(o, "accessToken").is_empty(), "not signed in here");
            let j = fetch(
                client
                    .get("https://api.anthropic.com/api/oauth/usage")
                    .bearer_auth(s(o, "accessToken"))
                    .header("anthropic-beta", "oauth-2025-04-20"),
            )?;
            Ok(claude(o, &j))
        }
        "codex" => {
            let t = &c["tokens"];
            ensure!(!s(t, "access_token").is_empty(), "not signed in here");
            let mut req = client
                .get("https://chatgpt.com/backend-api/wham/usage")
                .bearer_auth(s(t, "access_token"));
            if let Some(id) = t["account_id"].as_str() {
                req = req.header("ChatGPT-Account-Id", id)
            }
            Ok(codex(&fetch(req)?))
        }
        "agy" => {
            let mut t = agy_token(&c)?;
            if time(&t["expiry"]).is_some_and(|e| e < now() + 120000) {
                run(p.cmd("agy").arg("models"), "", 60)?;
                t = agy_token(&p.read()?)?;
                ensure!(
                    !time(&t["expiry"]).is_some_and(|e| e < now()),
                    "agy didn't refresh its token"
                );
            }
            let api = |method: &str, body: &V| {
                fetch(
                    client
                        .post(format!(
                            "https://daily-cloudcode-pa.googleapis.com/v1internal:{method}"
                        ))
                        .bearer_auth(s(&t, "access_token"))
                        .header("User-Agent", "antigravity")
                        .json(body),
                )
            };
            let load = api(
                "loadCodeAssist",
                &json!({"metadata":{"ideType":"ANTIGRAVITY"}}),
            )?;
            let project = &load["cloudaicompanionProject"];
            let body = project
                .as_str()
                .or(project["id"].as_str())
                .map_or(json!({}), |id| json!({"project":id}));
            let models = api("fetchAvailableModels", &body)?;
            let summary = api("retrieveUserQuotaSummary", &body).unwrap_or_default();
            let live = rows(&summary, "groups");
            let mut groups = report(p);
            groups.retain(|g| {
                !live
                    .iter()
                    .any(|l| group(l).eq_ignore_ascii_case(&group(g)))
            });
            groups.extend_from_slice(live);
            Ok(agy(&load, &models, &groups))
        }
        k => bail!("no usage for {k}"),
    }
}
pub fn usage(args: &[&str], json: bool) -> Result<()> {
    let profiles = if args.is_empty() {
        known()
            .into_iter()
            .filter(|p| matches!(p.kind.as_str(), "claude" | "codex" | "agy"))
            .collect()
    } else {
        args.iter()
            .map(|k| Profile::parse(k))
            .collect::<Result<Vec<_>>>()?
    };
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("reflex-keys")
        .build()?;
    let file = root().join("usage.json");
    let mut last = read(&file)
        .ok()
        .filter(|v| v.is_object())
        .unwrap_or(json!({}));
    let mut out = vec![];
    for chunk in profiles.chunks(12) {
        thread::scope(|scope| {
            let tasks = chunk
                .iter()
                .map(|p| (p, scope.spawn(|| query(p, &client))))
                .collect::<Vec<_>>();
            for (p, t) in tasks {
                let key = &p.key;
                match t.join().expect("usage worker") {
                    Ok((plan, windows)) => {
                        let v = json!({"profile":key,"plan":(!plan.is_empty()).then_some(plan),"windows":windows,"at":now()});
                        last[key] = v.clone();
                        out.push(v)
                    }
                    Err(e) => {
                        let mut v = last[key].clone();
                        if !v.is_object() {
                            if p.name.is_empty() {
                                continue;
                            }
                            v = json!({"profile":key,"plan":null,"windows":[],"at":0});
                        }
                        v["error"] = json!(redact(&e.to_string()));
                        out.push(v)
                    }
                }
            }
        });
    }
    let _ = save(&file, &last);
    if json {
        println!("{}", json!(out))
    } else if out.is_empty() {
        println!("no logins here to read usage for")
    } else {
        for v in out {
            print!("{}", s(&v, "profile"));
            if let Some(plan) = v["plan"].as_str() {
                print!(" ({plan})")
            }
            if let Some(e) = v["error"].as_str() {
                print!(": {e}")
            }
            println!();
            for w in rows(&v, "windows") {
                let reset = w["resetsAt"]
                    .as_i64()
                    .and_then(chrono::DateTime::from_timestamp_millis)
                    .map(|t| t.with_timezone(&chrono::Local).to_string())
                    .unwrap_or("?".into());
                println!(
                    "  {}: {}% used, resets {reset}",
                    s(w, "label"),
                    n(w, "percent")
                )
            }
        }
    }
    Ok(())
}

#[test]
fn plan_windows() {
    let (plan, w) = claude(
        &json!({"rateLimitTier":"default_max_20x"}),
        &json!({"limits":[{"kind":"weekly_all","percent":31,"resets_at":"2026-11-28T23:00:00.168316+00:00"},{"kind":"weekly_scoped","percent":0,"scope":{"model":{"display_name":"Fable"}}}],"seven_day":{"utilization":50},"five_hour":{"utilization":12.4}}),
    );
    assert_eq!(plan, "Max 20x");
    assert_eq!(w.len(), 3);
    assert_eq!(w[0]["percent"], 31);
    assert_eq!(w[0]["resetsAt"].as_i64().unwrap() % 1000, 168);
    assert_eq!(w[1]["label"], "Week · Fable");
    assert_eq!(w[2]["percent"], 12);
    let (plan, w) = codex(
        &json!({"plan_type":"promax","rate_limit":{"primary_window":{"used_percent":59,"limit_window_seconds":604800,"reset_at":1795541728},"secondary_window":{"used_percent":3,"limit_window_seconds":18000}}}),
    );
    assert_eq!(plan, "Pro Max");
    assert_eq!(
        w[0],
        json!({"label":"Week","percent":59,"resetsAt":1795541728000i64})
    );
    assert_eq!(w[1]["label"], "5 hours");
    let models = json!({"models":{"a":{"displayName":"Gemini","modelProvider":"MODEL_PROVIDER_GOOGLE","quotaInfo":{"remainingFraction":0.8}},"b":{"displayName":"Flash","modelProvider":"MODEL_PROVIDER_GOOGLE","quotaInfo":{"remainingFraction":0.25}},"c":{"displayName":"Opus","modelProvider":"MODEL_PROVIDER_ANTHROPIC","quotaInfo":{"remainingFraction":1}}}});
    let (plan, w) = agy(
        &json!({"currentTier":{"id":"free-tier","name":"Antigravity"}}),
        &models,
        &[],
    );
    assert_eq!(plan, "Free");
    assert_eq!(w.len(), 2);
    assert_eq!(w[0]["percent"], 75);
    assert_eq!(w[1]["label"], "Claude");
    let mut groups = report_groups(
        &json!({"status":"SUCCESS","command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.95},{"window":"5h","remaining_fraction":0.5}]}]}}}),
    );
    groups.push(json!({"displayName":"Claude and GPT models","buckets":[{"window":"weekly","remainingFraction":0.9}]}));
    let (plan, w) = agy(
        &json!({"paidTier":{"name":"Google AI Ultra"}}),
        &models,
        &groups,
    );
    assert_eq!(plan, "Google AI Ultra");
    assert_eq!(w.len(), 3);
    assert_eq!(w[0]["label"], "Gemini · Week");
    assert_eq!(w[1]["percent"], 75);
    assert_eq!(w[2]["label"], "Claude & GPT · Week");
    assert_eq!(w[2]["percent"], 10);
}
