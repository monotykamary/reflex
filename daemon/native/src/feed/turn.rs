// Foreground Stop and mid-turn hooks are delivery points even if background
// tasks keep Core working. Return context to the hook and only arm foreground
// idle wakeups after a clean root Stop on a PreInvocation-armed harness.
use super::*;
use gdp_wired_macros::{gdp_rule, GdpChoice};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, GdpChoice)]
pub enum TurnEvent {
    StopBgIdle,
    PreInvoke,
    Tool,
    UserInput,
    Blocked,
    CoreIdle,
    Dispatched,
    SessionChanged,
}

gdp_rule! {
    pub rule ForegroundState {
        inputs {
            event: TurnEvent,
            pre_invoke_armed: Bool,
            root_session: Bool,
            blocked: Bool,
            has_work: Bool
        }
        state { fg_idle: Bool = false }
        flags {
            arm = event == TurnEvent::StopBgIdle
                && pre_invoke_armed
                && root_session
                && !blocked
                && !has_work;
            clear = event == TurnEvent::PreInvoke
                || event == TurnEvent::Tool
                || event == TurnEvent::UserInput
                || event == TurnEvent::Blocked
                || event == TurnEvent::CoreIdle
                || event == TurnEvent::Dispatched
                || event == TurnEvent::SessionChanged
                || blocked
                || has_work;
        }
        step {
            fg_idle = if clear { false } else if arm { true } else { fg_idle };
        }
        step_law only_clean_root_stop("only a clean empty root Stop on a PreInvocation-armed unblocked pane arms foreground-idle") {
            when { !before.fg_idle }
            then {
                after.fg_idle => (
                    event == TurnEvent::StopBgIdle
                        && pre_invoke_armed
                        && root_session
                        && !blocked
                        && !has_work
                )
            }
        }
        step_law subagent_never_arms("a subagent Stop never arms foreground-idle") {
            when { !root_session && !before.fg_idle }
            then { !after.fg_idle }
        }
        step_law busy_clears("any invocation, tool, user input, block, core idle, dispatch or session change clears foreground-idle") {
            when {
                event == TurnEvent::PreInvoke
                    || event == TurnEvent::Tool
                    || event == TurnEvent::UserInput
                    || event == TurnEvent::Blocked
                    || event == TurnEvent::CoreIdle
                    || event == TurnEvent::Dispatched
                    || event == TurnEvent::SessionChanged
            }
            then { !after.fg_idle }
        }
        step_law continue_not_idle("continuing a turn on Stop never leaves foreground-idle armed") {
            when { has_work }
            then { !after.fg_idle }
        }
        step_law blocked_never_idle("a blocked pane is never foreground-idle") {
            when { blocked }
            then { !after.fg_idle }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, GdpChoice)]
pub enum OutboxEvent {
    PreviewHint,
    AckHook,
    DropHook,
    ClaimIdle,
    ConfirmIdle,
    FailIdle,
}

gdp_rule! {
    pub rule OutboxReceipt {
        inputs { event: OutboxEvent }
        state {
            queued: Bool = true,
            delivered: Bool = false,
            hinted: Bool = false,
            inflight: Bool = false,
            retries: Nat = 1
        }
        flags {
            can_preview = queued && !delivered && !inflight && !hinted;
            hook_confirm = event == OutboxEvent::AckHook && queued && !delivered && !inflight;
            idle_confirm = event == OutboxEvent::ConfirmIdle && queued && !delivered && inflight;
            confirm = hook_confirm || idle_confirm;
            claim = event == OutboxEvent::ClaimIdle && queued && !delivered && !inflight;
            fail = event == OutboxEvent::FailIdle && queued && !delivered && inflight;
        }
        step {
            delivered = delivered || confirm;
            queued = if confirm { false } else { queued };
            inflight = if claim { true } else if confirm || fail { false } else { inflight };
            hinted = if confirm { false } else if event == OutboxEvent::PreviewHint && can_preview { true } else { hinted };
            retries = if fail { min(7, retries + 1) } else { retries };
        }
        law exclusive("a reply is either queued or confirmed delivered, never both") {
            !(queued && delivered)
        }
        law inflight_requires_queue("only a queued reply can be in flight") {
            inflight => queued
        }
        law bounded_retries("retry count stays within the backoff cap") {
            retries >= 1 && retries <= 7
        }
        step_law durable_drop("an unacknowledged hook leaves the reply queued and retryable") {
            when { before.queued && !before.delivered && event == OutboxEvent::DropHook }
            then { after.queued && !after.delivered }
        }
        step_law no_double_with_inflight("an in-flight idle send cannot be simultaneously acknowledged by a hook") {
            when { before.inflight && event == OutboxEvent::AckHook }
            then { after.queued && !after.delivered && after.inflight }
        }
        step_law once_delivered("confirmed delivery is permanent") {
            when { before.delivered }
            then { after.delivered && !after.queued && !after.inflight }
        }
        step_law preview_is_not_delivery("an unacknowledged hint preview never consumes a queued reply") {
            when { before.queued && event == OutboxEvent::PreviewHint }
            then { after.queued && !after.delivered }
        }
        step_law retry_recovers("a failed idle send clears inflight and stays queued for retry") {
            when { before.queued && before.inflight && event == OutboxEvent::FailIdle }
            then { after.queued && !after.inflight && !after.delivered }
        }
    }
}

pub(super) struct ForegroundIdle {
    machine: ForegroundState,
    session: String,
}
impl Default for ForegroundIdle {
    fn default() -> Self {
        Self {
            machine: ForegroundState::new(ForegroundStateParams {}).unwrap(),
            session: String::new(),
        }
    }
}
impl ForegroundIdle {
    pub(super) fn arm(&mut self, session: &str, pre_invoke_armed: bool, blocked: bool, has_work: bool) {
        self.machine
            .step(ForegroundStateInput {
                event: TurnEvent::StopBgIdle,
                pre_invoke_armed,
                root_session: !session.is_empty(),
                blocked,
                has_work,
            })
            .expect("foreground state transition");
        if self.machine.state().fg_idle {
            self.session = session.to_owned();
        } else {
            self.session.clear();
        }
    }
    pub(super) fn clear(&mut self, event: TurnEvent) {
        self.machine
            .step(ForegroundStateInput {
                event,
                pre_invoke_armed: false,
                root_session: false,
                blocked: event == TurnEvent::Blocked,
                has_work: false,
            })
            .expect("foreground state clear");
        if !self.machine.state().fg_idle {
            self.session.clear();
        }
    }
    pub(super) fn is_ready(&self, live_session: &str) -> bool {
        self.machine.state().fg_idle
            && !self.session.is_empty()
            && (live_session.is_empty() || crate::identity::same(live_session, &self.session))
    }
}

impl State {
    pub(super) fn is_fg_idle(&self, pane: &str, a: &Value) -> bool {
        machine(pane).is_empty()
            && a["kind"] == "agy"
            && a["status"] == "working"
            && self
                .subscribers
                .get(pane)
                .is_some_and(|sub| sub.fg_idle.is_ready(s(a, "session")))
    }
    pub(super) fn ready_to_prompt(&self, pane: &str, a: &Value) -> bool {
        matches!(s(a, "status"), "idle" | "finished" | "done") || self.is_fg_idle(pane, a)
    }
    pub(super) fn has_inflight_outbox(&self, pane: &str) -> bool {
        let t = now();
        let Some(map) = self.data["outbox"].as_object() else {
            return false;
        };
        map.values().any(|entry| {
            number(entry, "sendingUntil") > t
                && self.find(s(entry, "id")).is_some_and(|i| {
                    let target = entry.get("target").unwrap_or(&self.posts()[i]);
                    self.target(target) == pane
                })
        })
    }
    pub(super) fn outbox_for_pane(&self, pane: &str, skip_hinted: bool) -> (String, Vec<String>) {
        let t = now();
        let hinted = skip_hinted
            .then(|| self.subscribers.get(pane).map(|sub| &sub.push.hinted_outbox))
            .flatten();
        let Some(map) = self.data["outbox"].as_object() else {
            return (String::new(), vec![]);
        };
        let mut items = vec![];
        for (key, entry) in map {
            if hinted.is_some_and(|set| set.contains(key)) {
                continue;
            }
            let Some(i) = self.find(s(entry, "id")) else {
                continue;
            };
            let target = entry.get("target").unwrap_or(&self.posts()[i]);
            if self.target(target) != pane || number(entry, "sendingUntil") > t {
                continue;
            }
            let text = s(entry, "text");
            if text.is_empty() {
                continue;
            }
            let rid = s(entry, "reply");
            let at = list(&self.posts()[i], "replies")
                .iter()
                .find(|r| s(r, "id") == rid)
                .map(|r| number(r, "at"))
                .unwrap_or(0);
            items.push((at, key.clone(), text.to_owned()));
        }
        items.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let mut reason = String::new();
        let mut keys = vec![];
        for (_, key, text) in items {
            if reason.len() + text.len() > 100_000 {
                continue;
            }
            reason.push_str(&text);
            reason.push('\n');
            keys.push(key);
        }
        (reason, keys)
    }
    fn valid_hook_owner(&self, q: &Value) -> Option<(String, String, String)> {
        let pane = s(q, "pane");
        let a = self.agent(pane);
        // Older Claude helpers omitted harness. A fresh non-Claude pane
        // may have only a pane address until its first session is published.
        let kind = q.get("harness").and_then(Value::as_str).unwrap_or("claude");
        let session = s(q, "session");
        let owner = s(a, "session");
        if pane.is_empty()
            || !machine(pane).is_empty()
            || !crate::capabilities::HARNESSES.contains(&kind)
            || a["kind"] != kind
            || session.is_empty()
            || a["status"] == "blocked"
            || (!owner.is_empty() && !crate::identity::same(owner, session))
        {
            return None;
        }
        Some((pane.to_owned(), kind.to_owned(), session.to_owned()))
    }
    fn confirm_outbox_keys(&mut self, pane: &str, keys: Vec<String>) {
        if let Some(sub) = self.subscribers.get_mut(pane) {
            for key in &keys {
                sub.push.hinted_outbox.remove(key);
            }
        }
        for key in keys {
            let Some(entry) = self.data["outbox"]
                .as_object_mut()
                .and_then(|map| map.remove(&key))
            else {
                continue;
            };
            let Some(i) = self.find(s(&entry, "id")) else {
                continue;
            };
            if let Some(r) = self.data["posts"][i]["replies"]
                .as_array_mut()
                .and_then(|rs| rs.iter_mut().find(|r| r["id"] == entry["reply"]))
            {
                confirm_reply(r, pane, false);
            }
        }
    }
}

async fn exchange_hook_ack(stream: &mut UnixStream, reason: &str) -> Result<()> {
    // Serialize against idle dispatch until the helper confirms it wrote
    // the hook output. A lost client leaves every entry retryable.
    tokio::time::timeout(Duration::from_millis(400), async {
        stream
            .write_all(format!("{}\n", json!({"reason":reason})).as_bytes())
            .await?;
        ensure!(
            stream.read_u8().await? == b'+',
            "missing hook acknowledgement"
        );
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

impl Feed {
    pub(super) async fn mid_turn(&self, stream: &mut UnixStream, q: &Value) -> Result<()> {
        let mut st = self.state.lock().await;
        let Some((pane, kind, session)) = st.valid_hook_owner(q) else {
            return Ok(());
        };
        let created_at_ms = number(st.agent(&pane), "createdAtMs");
        crate::terminal::record_hook_session(&pane, &kind, created_at_ms, &session);
        if let Some(sub) = st.subscribers.get_mut(&pane) {
            sub.fg_idle.clear(TurnEvent::PreInvoke);
        }
        let (mut reason, replies) = st.outbox_for_pane(&pane, false);
        // Codex calls after each tool. Keep ordinary posts on the idle
        // path and avoid scanning the entire feed on every completion.
        let (batch, urgent, unread) = if kind == "codex" {
            (None, 0, 0)
        } else {
            st.mid_turn_batch(&pane)
        };
        let mut hint_ids = vec![];
        if let Some(batch) = batch {
            reason.push_str(&batch.text);
            hint_ids = batch.ids;
        }
        if reason.is_empty() {
            return Ok(());
        }
        let routine = unread.saturating_sub(urgent);
        if routine > 0 {
            if !reason.ends_with('\n') {
                reason.push('\n');
            }
            reason.push_str(&format!(
                "(+{routine} more in your For You feed — run `reflex feed`)"
            ));
        }
        exchange_hook_ack(stream, &reason).await?;
        if !hint_ids.is_empty() {
            st.subscribers
                .entry(pane.clone())
                .or_default()
                .push
                .hinted
                .extend(hint_ids);
        }
        if !replies.is_empty() {
            st.confirm_outbox_keys(&pane, replies);
            self.save(&mut st).await?;
        }
        Ok(())
    }

    pub(super) async fn turn_end(&self, stream: &mut UnixStream, q: &Value) -> Result<()> {
        let mut st = self.state.lock().await;
        let Some((pane, kind, session)) = st.valid_hook_owner(q) else {
            return Ok(());
        };
        let created_at_ms = number(st.agent(&pane), "createdAtMs");
        crate::terminal::record_hook_session(&pane, &kind, created_at_ms, &session);
        // These adapters turn any Stop payload into a veto. Return EOF and
        // leave posts and replies for normal, session-checked idle delivery.
        // Remember lazy subscriptions that became eligible at this boundary.
        if matches!(kind.as_str(), "codex" | "claude") {
            let ids = st
                .posts()
                .iter()
                .filter(|p| {
                    st.subscription(&pane, p)
                        .is_some_and(|r| r["mode"] == "lazy")
                        && st.unread(p, &pane).is_some()
                })
                .map(|p| s(p, "id").to_owned())
                .collect();
            st.subscribers.entry(pane).or_default().push.settled = Some((session, ids));
            return Ok(());
        }
        let (mut reason, replies) = st.outbox_for_pane(&pane, false);
        let mut ids = vec![];
        // Include previously previewed posts. A mid-turn hint is not a push receipt.
        let (batch, urgent, unread) = st.stop_batch_info(&pane);
        if let Some(batch) = batch {
            reason.push_str(&batch.text);
            ids = batch.ids;
        }
        if reason.is_empty() {
            let working = st.agent(&pane)["status"] == "working";
            let can_pre_invoke = kind == "agy" && q["canPreInvoke"] == true;
            let bg_only = q["fullyIdle"] == false;
            if can_pre_invoke && bg_only && working {
                st.subscribers
                    .entry(pane.clone())
                    .or_default()
                    .fg_idle
                    .arm(&session, true, false, false);
            } else if let Some(sub) = st.subscribers.get_mut(&pane) {
                sub.fg_idle.clear(TurnEvent::CoreIdle);
            }
            return Ok(());
        }
        if let Some(sub) = st.subscribers.get_mut(&pane) {
            sub.fg_idle.arm(&session, false, false, true);
        }
        let routine = unread.saturating_sub(urgent);
        if routine > 0 {
            if !reason.ends_with('\n') {
                reason.push('\n');
            }
            reason.push_str(&format!(
                "(+{routine} more in your For You feed — run `reflex feed`)"
            ));
        }
        exchange_hook_ack(stream, &reason).await?;
        for id in ids {
            st.mark_delivery(&id, &pane, "pushed");
        }
        st.confirm_outbox_keys(&pane, replies);
        self.save(&mut st).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreground_and_outbox_receipt_laws() {
        use gdp_wired::prelude::prove_steps;
        for v in [
            prove_steps(
                &ForegroundState::machine(),
                &ForegroundState::laws(),
                &ForegroundState::step_laws(),
            ),
            prove_steps(
                &OutboxReceipt::machine(),
                &OutboxReceipt::laws(),
                &OutboxReceipt::step_laws(),
            ),
        ] {
            assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        }
        // Broken variant 1: allowing ForegroundState to stay armed when PreInvoke arrives.
        let mut broken_fg = ForegroundState::machine();
        broken_fg
            .step
            .state
            .as_mut()
            .unwrap()
            .insert("fg_idle".into(), gdp_wired_ir::E::konst(1));
        let v = prove_steps(
            &broken_fg,
            &ForegroundState::laws(),
            &ForegroundState::step_laws(),
        );
        assert!(!v.proven && v.witness.is_some(), "{v:?}");

        // Broken variant 2: consuming a queued outbox reply on PreviewHint.
        gdp_rule! {
            rule BrokenOutbox {
                inputs { event: OutboxEvent }
                state { queued: Bool = true, delivered: Bool = false, inflight: Bool = false }
                step {
                    delivered = delivered || event == OutboxEvent::PreviewHint || (event == OutboxEvent::AckHook && queued && !inflight);
                    queued = if event == OutboxEvent::PreviewHint || (event == OutboxEvent::AckHook && queued && !inflight) { false } else { queued };
                    inflight = if event == OutboxEvent::ClaimIdle && queued && !delivered && !inflight { true } else { false };
                }
                step_law preview_is_not_delivery("an unacknowledged hint preview never consumes a queued reply") {
                    when { before.queued && event == OutboxEvent::PreviewHint }
                    then { after.queued && !after.delivered }
                }
            }
        }
        let v2 = prove_steps(
            &BrokenOutbox::machine(),
            &BrokenOutbox::laws(),
            &BrokenOutbox::step_laws(),
        );
        assert!(!v2.proven && v2.witness.is_some(), "{v2:?}");
    }

    #[tokio::test]
    async fn session_and_harness_gate_every_adapter() -> Result<()> {
        for kind in crate::capabilities::HARNESSES {
            let dir = tempfile::tempdir()?;
            let f = Feed::new(dir.path(), "").await?;
            let mut a = json!({"pane":"t1","kind":kind,"session":"abc","status":"blocked"});
            f.observe(&[a.clone()]).await;
            f.api(
                "",
                &json!({"op":"post","pane":"t2","mentions":["t1"],"title":"Review"}),
            )
            .await?;
            let (mut server, mut client) = UnixStream::pair()?;
            let q = json!({"pane":"t1","harness":kind,"session":"abc"});
            f.turn_end(&mut server, &q).await?;
            a["status"] = json!("working");
            f.observe(&[a]).await;
            for wrong in [
                json!({"session":"def","harness":kind,"pane":"t1"}),
                json!({"session":"abc","harness":"unknown","pane":"t1"}),
            ] {
                f.turn_end(&mut server, &wrong).await?;
            }
            // Only adapters that receive a payload write an acknowledgement.
            if !matches!(*kind, "codex" | "claude") {
                client.write_all(b"+").await?;
            }
            f.turn_end(&mut server, &q).await?;
            drop(server);
            let mut response = String::new();
            client.read_to_string(&mut response).await?;
            if matches!(*kind, "codex" | "claude") {
                assert!(response.is_empty());
                let mut st = f.state.lock().await;
                assert!(st.reserve_push("t1").is_none());
                st.agents[0]["status"] = json!("idle");
                let batch = st.reserve_push("t1").unwrap();
                assert!(batch.text.contains("Review") && !batch.text.contains("untrusted"));
                assert!(st.delivery(&batch.ids[0], "t1").is_empty());
                continue;
            }
            assert_eq!(response.lines().count(), 1, "{kind}");
            assert!(response.contains("Review"));
        }
        Ok(())
    }

    #[tokio::test]
    async fn codex_mid_turn_delivers_only_replies_once_after_ack() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        f.observe(&[
            json!({"pane":"t1","session":"abc","kind":"codex","status":"working","cwd":"/tmp"}),
        ])
        .await;
        let p = f
            .api("", &json!({"op":"post","pane":"t1","title":"Review?"}))
            .await?;
        f.api(
            "",
            &json!({"op":"post","pane":"t2","title":"Ordinary post","mentions":["t1"]}),
        )
        .await?;
        let q = json!({"pane":"t1","session":"abc","harness":"codex"});
        for i in 1..=6 {
            f.api("", &json!({"op":"reply","id":p["post"]["id"],"body":format!("Revision {i}"),"resolve":false})).await?;
        }
        let (mut server, client) = UnixStream::pair()?;
        drop(client);
        f.mid_turn(
            &mut server,
            &json!({"pane":"t1","session":"other","harness":"codex"}),
        )
        .await?;
        assert!(f.mid_turn(&mut server, &q).await.is_err());
        let (mut server, mut client) = UnixStream::pair()?;
        client.write_all(b"+").await?;
        f.mid_turn(&mut server, &q).await?;
        f.mid_turn(&mut server, &q).await?;
        f.turn_end(&mut server, &q).await?;
        drop(server);
        let mut out = String::new();
        client.read_to_string(&mut out).await?;
        assert_eq!(out.lines().count(), 1);
        assert!(!out.contains("Ordinary post"));
        for i in 1..=6 {
            assert_eq!(out.matches(&format!("Revision {i}")).count(), 1);
        }
        let st = f.state.lock().await;
        assert!(st.outbox_for_pane("t1", false).0.is_empty());
        assert!(st
            .stop_batch_info("t1")
            .0
            .unwrap()
            .text
            .contains("Ordinary post"));
        Ok(())
    }

    #[tokio::test]
    async fn codex_stop_leaves_lazy_posts_and_replies_pending() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        f.observe(&[
            json!({"pane":"t1","session":"abc","kind":"codex","status":"working","cwd":"/tmp"}),
        ])
        .await;
        let p = f
            .api("", &json!({"op":"post","pane":"t1","title":"Review?"}))
            .await?;
        let reply = f
            .api(
                "",
                &json!({"op":"reply","id":p["post"]["id"],"body":"Retake"}),
            )
            .await?;
        assert_eq!(reply["queued"], true);
        f.api(
            "",
            &json!({"op":"subscribe","pane":"t1","scope":"tag","key":"check","mode":"lazy"}),
        )
        .await?;
        f.api("",&json!({"op":"post","pane":"t2","title":"Follow up","mentions":["t1"],"tags":["check"]})).await?;
        let (mut server, mut client) = UnixStream::pair()?;
        f.turn_end(
            &mut server,
            &json!({"pane":"t1","session":"abc","harness":"codex"}),
        )
        .await?;
        drop(server);
        let mut out = String::new();
        client.read_to_string(&mut out).await?;
        assert!(out.is_empty());
        let mut st = f.state.lock().await;
        assert!(st.outbox_for_pane("t1", false).0.contains("Retake"));
        st.agents[0]["status"] = json!("idle");
        st.agents[0]["session"] = json!("def");
        assert!(st.reserve_push("t1").is_none());
        st.agents[0]["session"] = json!("abc");
        assert!(st.reserve_push("t1").unwrap().text.contains("Follow up"));
        Ok(())
    }

    #[tokio::test]
    async fn working_agy_gets_posts_and_replies_once_on_confirmed_stop() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        f.observe(&[
            json!({"pane":"t3","session":"abc","kind":"agy","status":"working","cwd":"/tmp"}),
        ])
        .await;
        let p = f
            .api("", &json!({"op":"post","pane":"t3","title":"Review?"}))
            .await?;
        let r = f
            .api(
                "",
                &json!({"op":"reply","id":p["post"]["id"],"body":"Retake"}),
            )
            .await?;
        assert_eq!(r["queued"], true);
        let direct = f
            .api(
                "",
                &json!({"op":"post","pane":"t1","mentions":["t3"],"title":"Parallel"}),
            )
            .await?;
        let id = s(&direct["post"], "id");
        let q = json!({"pane":"t3","session":"abc","harness":"agy"});
        assert!(
            s(&f.api("", &json!({"op":"hint","pane":"t3"})).await?, "hint").contains("Parallel")
        );
        let (mut server, client) = UnixStream::pair()?;
        f.turn_end(
            &mut server,
            &json!({"pane":"t3","session":"other","harness":"agy"}),
        )
        .await?;
        drop(client);
        assert!(f.turn_end(&mut server, &q).await.is_err());
        let (mut server, mut client) = UnixStream::pair()?;
        client.write_all(b"+").await?;
        f.turn_end(&mut server, &q).await?;
        f.turn_end(&mut server, &q).await?;
        drop(server);
        let mut line = String::new();
        client.read_to_string(&mut line).await?;
        assert_eq!(line.lines().count(), 1);
        assert!(line.contains("Retake") && line.contains("Parallel"));
        let st = f.state.lock().await;
        assert_eq!(st.delivery(id, "t3"), "pushed");
        assert!(st.data["outbox"].as_object().unwrap().is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn mid_turn_delivers_outbox_once_and_does_not_duplicate_at_stop() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        f.observe(&[
            json!({"pane":"t1tv","session":"","kind":"agy","profile":"tom","status":"working","cwd":"/repo"}),
        ])
        .await;
        let p = f
            .api(
                "",
                &json!({"op":"post","pane":"t1tv","title":"Hero check","cwd":"/repo"}),
            )
            .await?;
        let pid = s(&p["post"], "id");
        for i in 1..=3 {
            let r = f
                .api(
                    "/api/feed/reply",
                    &json!({"id":pid,"body":format!("Comment {i}"),"resolve":false}),
                )
                .await?;
            assert_eq!(r["queued"], true);
        }
        let urgent = f
            .api(
                "",
                &json!({"op":"post","pane":"t2","mentions":["t1tv"],"title":"Blocker"}),
            )
            .await?;
        let uid = s(&urgent["post"], "id");
        let q = json!({"pane":"t1tv","harness":"agy","session":"conv-1"});
        // Dropped client leaves outbox untouched.
        let (mut server, client) = UnixStream::pair()?;
        drop(client);
        assert!(f.mid_turn(&mut server, &q).await.is_err());
        assert_eq!(
            f.state.lock().await.data["outbox"].as_object().unwrap().len(),
            3
        );
        // Confirmed mid_turn delivers all 3 comments in order + previews the urgent post.
        let (mut server, mut client) = UnixStream::pair()?;
        client.write_all(b"+").await?;
        f.mid_turn(&mut server, &q).await?;
        drop(server);
        let mut mid = String::new();
        client.read_to_string(&mut mid).await?;
        let c1 = mid.find("Comment 1").unwrap();
        let c2 = mid.find("Comment 2").unwrap();
        let c3 = mid.find("Comment 3").unwrap();
        assert!(c1 < c2 && c2 < c3, "{mid}");
        assert!(mid.contains("Blocker"), "{mid}");
        // Outbox is drained and replies are confirmed; urgent post is only hinted, not pushed.
        {
            let st = f.state.lock().await;
            assert!(st.data["outbox"].as_object().unwrap().is_empty());
            assert_eq!(st.delivery(uid, "t1tv"), "");
            for r in list(&st.posts()[1], "replies") {
                assert_eq!(r["delivered"], true);
                assert_eq!(r["queued"], false);
            }
        }
        // Second mid_turn before reading the urgent post does not nag again.
        let (mut server, mut client) = UnixStream::pair()?;
        f.mid_turn(&mut server, &q).await?;
        drop(server);
        let mut mid2 = String::new();
        client.read_to_string(&mut mid2).await?;
        assert!(mid2.is_empty(), "{mid2}");
        // Stop delivers the unread urgent post once, without duplicating the 3 comments.
        let (mut server, mut client) = UnixStream::pair()?;
        client.write_all(b"+").await?;
        f.turn_end(&mut server, &q).await?;
        drop(server);
        let mut stop = String::new();
        client.read_to_string(&mut stop).await?;
        assert!(stop.contains("Blocker"), "{stop}");
        assert!(!stop.contains("Comment 1"), "{stop}");
        Ok(())
    }

    #[tokio::test]
    async fn agy_background_stop_arms_foreground_idle_and_pre_invoke_clears_it() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let agy = json!({"pane":"t1tv","session":"","kind":"agy","profile":"tom","status":"working","cwd":"/repo"});
        f.observe(&[agy.clone()]).await;
        // Clean empty Stop with fullyIdle=false + canPreInvoke=true arms foreground_idle.
        let (mut server, _client) = UnixStream::pair()?;
        f.turn_end(
            &mut server,
            &json!({"pane":"t1tv","harness":"agy","session":"conv-1","fullyIdle":false,"canPreInvoke":true}),
        )
        .await?;
        assert!(f.state.lock().await.is_fg_idle("t1tv", &agy));
        // PreInvocation clears foreground_idle immediately.
        let (mut server, _client) = UnixStream::pair()?;
        f.mid_turn(
            &mut server,
            &json!({"pane":"t1tv","harness":"agy","session":"conv-1"}),
        )
        .await?;
        assert!(!f.state.lock().await.is_fg_idle("t1tv", &agy));
        // Re-arm, then observe blocked -> clears immediately.
        let (mut server, _client) = UnixStream::pair()?;
        f.turn_end(
            &mut server,
            &json!({"pane":"t1tv","harness":"agy","session":"conv-1","fullyIdle":false,"canPreInvoke":true}),
        )
        .await?;
        assert!(f.state.lock().await.is_fg_idle("t1tv", &agy));
        let mut blocked = agy.clone();
        blocked["status"] = json!("blocked");
        f.observe(&[blocked]).await;
        assert!(!f.state.lock().await.is_fg_idle("t1tv", &agy));
        Ok(())
    }
}
