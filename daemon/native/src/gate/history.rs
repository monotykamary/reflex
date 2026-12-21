use super::*;
use gdp_wired_macros::gdp_fun;
use std::cmp::Reverse;
gdp_fun! {
    pub fn Retain {
        inputs { active: Bool, blocked: Bool, review: Bool, day: Bool, two_days: Bool, week: Bool }
        returns { keep: bool = active || (blocked && week) || (!blocked && review && two_days) || (!blocked && !review && day) }
        law active_kept("active events never age out") { active => out.keep }
        law blocked_kept("blocked events stay for a week") { (blocked && week) => out.keep }
        law review_aged("ended review expires after two days") { (!active && !blocked && review && !two_days) => !out.keep }
        law approval_aged("routine approvals expire after a day") { (!active && !blocked && !review && !day) => !out.keep }
    }
}
pub(super) fn effective(event: &Value) -> &str {
    let raw = s(event, "rawVerdict");
    if s(event, "verdict") == "ask" && !raw.is_empty() {
        raw
    } else {
        s(event, "verdict")
    }
}
impl State {
    fn retained(&self, at: u64) -> VecDeque<Value> {
        let mut keep = Vec::new();
        for e in &self.events {
            let active = self.active_event(e);
            let elapsed = at.saturating_sub(number(&e["at"]).unwrap_or_default());
            let v = effective(e);
            let day = 86_400_000;
            let result = Retain::run(&RetainInput {
                active,
                blocked: matches!(v, "reject_hard" | "defer"),
                review: v == "ask",
                day: elapsed <= day,
                two_days: elapsed <= 2 * day,
                week: elapsed <= 7 * day,
            });
            if result.keep {
                keep.push((active, v != "approve", e))
            }
        }
        keep.sort_by_key(|(active, important, e)| Reverse((*active, *important, number(&e["at"]))));
        let mut counts = HashMap::new();
        let mut rows: Vec<_> = keep
            .into_iter()
            .filter_map(|(active, _, e)| {
                if active {
                    let key = if s(e, "session").is_empty() {
                        s(e, "pane")
                    } else {
                        s(e, "session")
                    };
                    let n = counts.entry(key).or_insert(0);
                    *n += 1;
                    if *n > 200 {
                        return None;
                    }
                }
                Some(e.clone())
            })
            .take(1000)
            .collect();
        rows.sort_by_key(|e| Reverse(number(&e["at"])));
        rows.into()
    }
    // The state mutex serializes compaction with append. Replace the file
    // atomically and only discard in-memory entries after the rename succeeds.
    pub(super) async fn compact(&mut self, dir: &Path, at: u64) -> Result<()> {
        if at.saturating_sub(self.compacted) < 60000 && self.events.len() < 1100 {
            return Ok(());
        }
        self.compacted = at;
        let retained = self.retained(at);
        if retained.len() == self.events.len() {
            return Ok(());
        }
        let temp = dir.join(format!("gate-log.tmp-{}", uuid::Uuid::new_v4()));
        let mut writer = tokio::io::BufWriter::new(
            fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(&temp)
                .await?,
        );
        let rewrite = async {
            for e in retained.iter().rev() {
                writer.write_all(format!("{e}\n").as_bytes()).await?
            }
            writer.flush().await?;
            writer.get_ref().sync_all().await?;
            fs::rename(&temp, dir.join("gate-log.jsonl")).await
        }
        .await;
        if let Err(e) = rewrite {
            let _ = fs::remove_file(&temp).await;
            return Err(e.into());
        }
        self.events = retained;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retention_proofs() {
        let result = gdp_wired::prove_decision(&Retain::machine(), &Retain::laws());
        assert!(result.proven && result.checked);
    }
    #[tokio::test]
    async fn expiry_preserves_live_and_manual_events() {
        let dir = tempfile::tempdir().unwrap();
        let g = Gate::new(dir.path(), "").await.unwrap();
        let mut st = g.state.lock().await;
        st.active.insert("active".into(), "s".into());
        let day = 86_400_000;
        for (pane, verdict) in [
            ("active", "approve"),
            ("old", "approve"),
            ("old", "ask"),
            ("old", "reject_hard"),
        ] {
            g.record(&mut st, json!({"at":day,"pane":pane,"verdict":verdict}))
                .await
                .unwrap();
        }
        st.compact(dir.path(), 3 * day).await.unwrap();
        assert_eq!(st.events.len(), 3);
        assert_eq!(
            fs::read_to_string(dir.path().join("gate-log.jsonl"))
                .await
                .unwrap()
                .lines()
                .count(),
            3
        );
    }
}
