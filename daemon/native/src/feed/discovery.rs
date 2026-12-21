use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::GzDecoder;
use std::io::Read;

gdp_fun! {
 pub fn Passive {
 inputs { explicit:Bool,duplicate:Bool,decision:Bool,review:Bool,signal:Bool }
 returns { create:bool = !explicit && !duplicate && (decision || review || signal) }
 law deduplicate("an explicit or duplicate post precludes extraction") { (explicit || duplicate) => !out.create }
 law evidence("do not publish routine status") { out.create => (decision || review || signal) }
 }
}

impl Feed {
    pub(super) fn start_sync(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(15)).await;
                let Some(feed) = weak.upgrade() else { return };
                let Ok(machines) = rpc(&feed.core, "machine.list", json!({})).await else {
                    continue;
                };
                for m in list(&machines, "machines") {
                    if m["state"] == "connected"
                        && m["temporary"] != true
                        && !s(m, "name").is_empty()
                    {
                        let _ = feed.sync_peer(s(m, "name")).await;
                    }
                }
            }
        });
    }
    async fn sync_peer(&self, peer: &str) -> Result<()> {
        let st = self.state.lock().await;
        let posts = st.export();
        let data = json!({"op":"sync","fromHost":st.host,"toName":peer,"posts":posts,"prefs":st.data["prefs"]});
        drop(st);
        // Keep user content on stdin, not in shell arguments. Old peers use the
        // same newline-delimited feed.sock protocol and support half-close.
        let line = r#"for h in "/Applications/Reflex.app/Contents/Resources/scripts/reflex-helper" "$HOME/.local/bin/reflex-helper" "$HOME/.local/lib/reflex/scripts/reflex-helper"; do
    if [ -x "$h" ]; then exec "$h" feed-sync; fi
done
# Older macOS installs expose the same socket without the native CLI.
{ cat; printf '\n'; } | /usr/bin/nc -U -w 8 "$HOME/Library/Application Support/Reflex/feed.sock" | /usr/bin/gzip -c"#;
        let result=rpc(&self.core,"machine.exec",json!({"on":peer,"line":line,"input":STANDARD.encode(serde_json::to_vec(&data)?),"timeout":10})).await?;
        ensure!(result["code"] == 0, "peer unavailable");
        let bytes = STANDARD.decode(s(&result, "stdout"))?;
        let mut response: Value =
            serde_json::from_reader(GzDecoder::new(&bytes[..]).take(8388608))?;
        ensure!(response["ok"] == true, "sync failed");
        response["fromName"] = json!(peer);
        let mut st = self.state.lock().await;
        let r = st.sync(&response)?;
        if number(&r, "merged") > 0 {
            self.save(&mut st).await?
        }
        Ok(())
    }
    pub(super) async fn discover(&self, a: Value) -> Result<()> {
        let pane = s(&a, "pane");
        let captured = now();
        if self.state.lock().await.posts().iter().any(|p| {
            p["authorPane"] == pane
                && p["source"] == "explicit"
                && captured.saturating_sub(number(p, "at")) < 120000
        }) {
            return Ok(());
        }
        let mut markdown = self.markdown(&a).await;
        if matches!(s(&a, "kind"), "amp" | "codex") && !s(&a, "session").is_empty() {
            for delay in [150, 450] {
                if markdown.is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(delay)).await;
                markdown = self.markdown(&a).await;
            }
        }
        // Never republish an unfiltered terminal dump. Only accept a marked final
        // answer, and never inspect Amp's private tool output.
        let body = if let Some(body) = &markdown {
            body.clone()
        } else if !s(&a, "finalAnswer").is_empty() && a["kind"] != "amp" {
            s(&a, "finalAnswer").to_owned()
        } else {
            if s(&a, "kind") == "amp" {
                return Ok(());
            }
            let result = rpc(
                &self.core,
                "terminal.read",
                json!({"terminal":pane,"lines":80}),
            )
            .await?;
            let screen = s(&result, "text");
            let Some((_, last)) = screen
                .rsplit_once("\n⏺ ")
                .or_else(|| screen.rsplit_once("\n• "))
            else {
                return Ok(());
            };
            last.lines()
                .take_while(|l| !l.trim_start().starts_with(['❯', '›', '─', '⎿']))
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_string()
        };
        if body.len() < 28 || body.contains("reflex feed") || body.contains("⎿") {
            return Ok(());
        }
        let body = body.chars().take(16000).collect::<String>();
        let sig = format!("{:x}", Sha256::digest(format!("{pane}|{body}")));
        let q = json!({"pane":pane,"body":body,"cwd":a["cwd"]});
        let media = media::extract(&q, s(&a, "cwd"), machine(pane));
        let lower = body.to_lowercase();
        let mut decision = body.contains('?')
            && ["should", "which", "prefer", "would", "want", "approve"]
                .iter()
                .any(|k| lower.contains(k));
        let mut review = !media.is_empty();
        let mut signal = ["breaking change", "handoff", "blocked by", "blocker"]
            .iter()
            .any(|k| lower.contains(k));
        if !decision && !review && !signal && !body.contains('?') {
            return Ok(());
        }
        let mut st = self.state.lock().await;
        let related: Vec<_> = st
            .posts()
            .iter()
            .filter(|p| {
                p["status"] == "open"
                    && (p["authorPane"] == pane
                        || (!s(&a, "cwd").is_empty()
                            && a["cwd"] == p["cwd"]
                            && now().saturating_sub(number(p, "at")) < 1800000))
            })
            .collect();
        if related
            .iter()
            .any(|p| p["turnSig"] == sig || transcripts::overlap(s(p, "body"), &body) >= 0.85)
        {
            return Ok(());
        }
        let prior:Vec<_>=related.iter().take(6).map(|p|json!({"title":p["title"],"body":s(p,"body").chars().take(400).collect::<String>()})).collect();
        let sub = st.subscribers.entry(pane.into()).or_default();
        let cooldown = !media.iter().any(|m| m["kind"] != "file")
            && now().saturating_sub(sub.last_passive) < 45000;
        if !cooldown {
            sub.last_passive = now()
        }
        drop(st);
        let mut duplicate = false;
        let ask = |prompt: &str| json!({"type":"noul","instructions":prompt,"criteria":{"true":"clearly present","false":"absent or speculative"}});
        let request = json!({"state":{"latest_turn":body.chars().take(2400).collect::<String>(),"agent":a["name"],"open_posts":prior},"questions":{
 "covered":ask("Is this turn already covered by an open post?"),"decision":ask("Does the user need to make a decision?"),"review":ask("Is there an artifact for user review?"),"signal":ask("Is there a blocker or handoff relevant to other agents?")}});
        if !cooldown {
            if let Ok(answer) = crate::gate::decide(request).await {
                let score = |k: &str| answer["answers"][k]["noul"].as_f64().unwrap_or(0.);
                decision = score("decision") >= 0.7;
                review = score("review") >= 0.7;
                signal = score("signal") >= 0.75;
                duplicate = score("covered") >= 0.65;
            }
        }
        let mut st = self.state.lock().await;
        let Some(live) = st.agents.iter().find(|x| {
            x["pane"] == pane
                && x["session"] == a["session"]
                && x["seq"] == a["seq"]
                && matches!(s(x, "status"), "idle" | "finished" | "done")
        }) else {
            return Ok(());
        };
        if live["profile"] != a["profile"] {
            return Ok(());
        }
        let mut explicit = false;
        for p in st.posts().iter().filter(|p| p["authorPane"] == pane) {
            explicit |= p["source"] == "explicit" && now().saturating_sub(number(p, "at")) < 120000;
            duplicate |= s(p, "body") == body
                || p["status"] == "open" && media.iter().any(|m| list(p, "media").contains(m));
        }
        if Passive::run(&PassiveInput {
            explicit,
            duplicate,
            decision,
            review,
            signal,
        })
        .create
        {
            let mut q = q;
            q["passive"] = json!(true);
            q["kind"] = json!(if decision {
                "decision"
            } else if review {
                "review"
            } else {
                "discovery"
            });
            let post = st.post(&q)?;
            if post["ok"] == true {
                let p = &mut st.data["posts"][0];
                p["source"] = json!("passive");
                p["turnSig"] = json!(sig);
                if a["kind"] == "codex" {
                    if markdown.is_some() {
                        p["codexMarkdown"] = json!(true)
                    } else {
                        p["codexFallbackAt"] = json!(captured)
                    }
                } else if a["kind"] == "agy" && markdown.is_some() {
                    p["agyMarkdown"] = json!(true)
                }
                self.save(&mut st).await?
            }
        }
        Ok(())
    }
}

#[test]
fn passive_laws() {
    let v = gdp_wired::prelude::prove_decision(&Passive::machine(), &Passive::laws());
    assert!(v.proven && v.checked);
}
