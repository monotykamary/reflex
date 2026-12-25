use super::*;
use crate::terminal;
use gdp_wired_macros::{gdp_rule, GdpChoice};
use std::collections::VecDeque;

// Project one post's receipt from the existing persisted status and ephemeral
// hook set. A preview never acknowledges a push. A late send cannot undo a read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum ReceiptEvent {
    Hint,
    Confirm,
    Read,
}
gdp_rule! {
    pub rule Receipt {
        inputs { event: ReceiptEvent }
        // No receipt < hint < confirmed < read. Every transition is monotone.
        state { stage: Nat = 0 }
        step {
            stage = if event == ReceiptEvent::Read { 3 }
                    else if event == ReceiptEvent::Confirm { max(stage, 2) }
                    else { max(stage, 1) };
        }
        law bounded("receipts stay in the four defined stages") { stage <= 3 }
        step_law preview("hooks never consume a post or acknowledge a push") {
            when { event == ReceiptEvent::Hint }
            then { after.stage == max(before.stage, 1) }
        }
        step_law pop("consuming a post clears both pending notifications") {
            when { event == ReceiptEvent::Read }
            then { after.stage == 3 }
        }
        step_law durable("a read wins a race with a late confirmation") {
            when { before.stage == 3 }
            then { after.stage == 3 }
        }
        step_law receipt("confirmation suppresses subsequent nudges until read") {
            when { before.stage < 3 && event == ReceiptEvent::Confirm }
            then { after.stage == 2 }
        }
    }
}
impl Receipt {
    fn apply(&mut self, event: ReceiptEvent) {
        self.step(ReceiptInput { event })
            .expect("receipt transition");
    }
    fn restore(status: &str, hinted: bool) -> Self {
        let mut r = Self::new(ReceiptParams {}).unwrap();
        match status {
            "read" => r.apply(ReceiptEvent::Read),
            value if !value.is_empty() => r.apply(ReceiptEvent::Confirm),
            _ if hinted => r.apply(ReceiptEvent::Hint),
            _ => {}
        }
        r
    }
}

// The retained log and active minute of successful sends are authoritative.
// Rebuild this bounded view when polling, so expiry, partial reads, and restarts
// cannot leave a second stale counter next to persisted delivery receipts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, GdpChoice)]
pub enum WindowEvent {
    Queue,
    Urgent,
    Candidate,
    Pop,
    Sent,
    Reset,
}
gdp_rule! {
    pub rule Window {
        params { retained: Nat }
        inputs { event: WindowEvent }
        state { unread: Nat = 0, urgent: Nat = 0, pending: Nat = 0, sent: Nat = 0 }
        flags {
            high = event == WindowEvent::Urgent || event == WindowEvent::Candidate;
            added = unread < retained && (high || event == WindowEvent::Queue);
            clear = event == WindowEvent::Pop;
            budget = sent < 4;
        }
        step {
            unread = if clear { 0 } else if added { unread + 1 } else { unread };
            urgent = if clear { 0 } else if added && high { urgent + 1 } else { urgent };
            pending = if clear { 0 } else if added && event == WindowEvent::Candidate { min(12, pending + 1) } else { pending };
            sent = if event == WindowEvent::Reset { 0 } else if event == WindowEvent::Sent && budget { sent + 1 } else { sent };
        }
        law bounded("agent queue is bounded by retained history") { unread <= retained }
        law subset("urgent posts are unread and every selected post is urgent") {
            pending <= urgent && urgent <= unread
        }
        law batch("at most twelve posts in a hint or idle push") { pending <= 12 }
        law budget_limit("at most four confirmed nudges in the active minute") { sent <= 4 }
        step_law drained("a full pop clears unread, urgent and pending counts without refunding sends") {
            when { flag::clear }
            then { after.unread == 0 && after.urgent == 0 && after.pending == 0 && after.sent == before.sent }
        }
        step_law charge("only confirmed pushes spend the minute budget") {
            when { event != WindowEvent::Sent && event != WindowEvent::Reset }
            then { after.sent == before.sent }
        }
        step_law fresh("user input resets the send budget without consuming the inbox") {
            when { event == WindowEvent::Reset }
            then { after.sent == 0 && after.unread == before.unread && after.urgent == before.urgent && after.pending == before.pending }
        }
    }
}
impl Window {
    fn apply(&mut self, event: WindowEvent) {
        self.step(WindowInput { event })
            .expect("bounded inbox transition");
    }
    fn budget(&self) -> bool {
        self.flags(&WindowInput {
            event: WindowEvent::Sent,
        })
        .budget
    }
}
const MINUTE: u64 = 60_000;

// Hook previews are ephemeral. Only a confirmed send or a consuming read
// writes a local receipt. Neither action changes the human's timeline.
#[derive(Default)]
pub(super) struct Delivery {
    pub(super) settled: Option<(String, HashSet<String>)>,
    pub(super) hinted: HashSet<String>,
    pub(super) hinted_outbox: HashSet<String>,
    sent: VecDeque<u64>,
    inflight: Option<u64>,
    retry_at: u64,
}
impl Delivery {
    pub(super) fn prune(&mut self, ids: &HashSet<String>, outbox_keys: &HashSet<String>) {
        if let Some((_, pending)) = &mut self.settled {
            pending.retain(|id| ids.contains(id));
        }
        self.hinted.retain(|id| ids.contains(id));
        self.hinted_outbox.retain(|key| outbox_keys.contains(key));
    }
    pub(super) fn prune_outbox(&mut self, outbox_keys: &HashSet<String>) {
        self.hinted_outbox.retain(|key| outbox_keys.contains(key));
    }
    pub(super) fn reset_budget(&mut self) {
        self.sent.clear();
    }
}
pub(super) struct Batch {
    token: u64,
    pane: String,
    session: String,
    foreground_idle: bool,
    pub(super) ids: Vec<String>,
    pub(super) text: String,
}
fn idle(a: &Value) -> bool {
    matches!(s(a, "status"), "idle" | "done" | "finished")
}
impl State {
    pub(super) fn delivery(&self, id: &str, pane: &str) -> &str {
        s(&self.data["feedDelivery"][id][pane], "status")
    }
    pub(super) fn inbox_entry(&mut self, id: &str, pane: &str) -> &mut Value {
        let mut entry = &mut self.data["feedDelivery"];
        for key in [id, pane] {
            if !entry.is_object() {
                *entry = json!({});
            }
            entry = &mut entry[key];
        }
        if !entry.is_object() {
            *entry = json!({});
        }
        entry
    }
    pub(super) fn mark_delivery(&mut self, id: &str, pane: &str, status: &str) {
        let mut receipt = Receipt::restore(self.delivery(id, pane), false);
        receipt.apply(match status {
            "pushed" => ReceiptEvent::Confirm,
            "read" => ReceiptEvent::Read,
            _ => return,
        });
        if let Some(sub) = self.subscribers.get_mut(pane) {
            sub.push.hinted.remove(id);
        }
        self.inbox_entry(id, pane)["status"] = json!(if receipt.state().stage == 3 {
            "read"
        } else {
            "pushed"
        });
        if receipt.state().stage == 3 {
            if let Some(i) = self.find(id) {
                if self.posts()[i]["parentPane"] == pane {
                    self.data["posts"][i]["parentRead"] = json!(true);
                }
            }
        }
    }
    pub(super) fn stop_batch_info(&self, pane: &str) -> (Option<Batch>, usize, usize) {
        self.select_batch(pane, true, false)
    }
    pub(super) fn mid_turn_batch(&self, pane: &str) -> (Option<Batch>, usize, usize) {
        self.select_batch(pane, true, true)
    }
    fn batch(&self, pane: &str, hook: bool) -> (Option<Batch>, usize, usize) {
        self.select_batch(pane, hook, hook)
    }
    fn select_batch(&self, pane: &str, hook: bool, preview: bool) -> (Option<Batch>, usize, usize) {
        let a = self.agent(pane);
        let delivery = self.subscribers.get(pane).map(|sub| &sub.push);
        let t = now();
        let mut window = Window::new(WindowParams {
            retained: self.posts().len() as u64,
        })
        .unwrap();
        if let Some(d) = delivery {
            for _ in d.sent.iter().filter(|&&v| t.saturating_sub(v) < MINUTE) {
                window.apply(WindowEvent::Sent);
            }
        }
        let mut pending = vec![];
        for p in self.posts() {
            let id = s(p, "id");
            if !hook && (p["source"] != "explicit" || !self.delivery(id, pane).is_empty()) {
                continue;
            }
            let Some((priority, score)) = self.unread(p, pane) else {
                continue;
            };
            if !self.should_notify(pane, p, priority, hook, t) {
                if self.subscription(pane, p).is_some() {
                    continue;
                }
                window.apply(WindowEvent::Queue);
                continue;
            }
            let receipt = Receipt::restore(
                self.delivery(id, pane),
                delivery.is_some_and(|d| d.hinted.contains(id)),
            );
            if p["source"] != "explicit"
                || receipt.state().stage >= 2
                || (preview && receipt.state().stage == 1)
            {
                window.apply(WindowEvent::Urgent);
            } else {
                window.apply(WindowEvent::Candidate);
                pending.push((score.is_some(), number(p, "at"), p));
            }
        }
        // Direct handoffs first, oldest first within each class. Scan the
        // retained log independently of CLI pagination and the user view.
        pending.sort_by_key(|&(scored, at, p)| (scored, at, number(p, "seq")));
        let unread = window.state().unread as usize;
        let urgent = window.state().urgent as usize;
        let fg_idle = !hook && !idle(a) && self.is_fg_idle(pane, a);
        let can = Nudge::run(&NudgeInput {
            pending: window.state().pending > 0,
            urgent: urgent > 0,
            hook,
            idle: idle(a) || fg_idle,
            owned: !pane.is_empty() && machine(pane).is_empty(),
            inflight: delivery.is_some_and(|d| d.inflight.is_some()),
            budget: hook || (window.budget() && delivery.is_none_or(|d| t >= d.retry_at)),
        });
        if !can.deliver {
            return (None, urgent, unread);
        }
        let mut ids = vec![];
        let mut text=String::from("[Reflex feed] Posts. Inspect with `reflex feed show <id>` or `reflex feed`. For items requiring acknowledgment, run `reflex feed ack <id>` after handling.");
        for (_, _, p) in pending.into_iter().take(window.state().pending as usize) {
            ids.push(s(p, "id").to_owned());
            let clip = |k: &str, n| s(p, k).chars().take(n).collect::<String>();
            text.push_str(&format!(
                "\n{}",
                json!({"id":p["id"],"from":clip("authorName",40),"title":clip("title",120)})
            ));
        }
        (
            Some(Batch {
                token: rand::random(),
                pane: pane.into(),
                session: s(a, "session").into(),
                foreground_idle: fg_idle,
                ids,
                text,
            }),
            urgent,
            unread,
        )
    }
    pub(super) fn hint(&mut self, pane: &str) -> Value {
        let (mut reply_text, reply_keys) = self.outbox_for_pane(pane, true);
        let (batch, urgent, unread) = self.batch(pane, true);
        if !reply_keys.is_empty() {
            self.subscribers
                .entry(pane.into())
                .or_default()
                .push
                .hinted_outbox
                .extend(reply_keys);
        }
        if let Some(b) = batch {
            self.subscribers
                .entry(pane.into())
                .or_default()
                .push
                .hinted
                .extend(b.ids);
            reply_text.push_str(&b.text);
        }
        let hint = reply_text.trim_end_matches('\n').to_owned();
        json!({"ok":true,"hint":hint,"urgent":urgent,"unread":unread})
    }
    pub(super) fn reserve_push(&mut self, pane: &str) -> Option<Batch> {
        let batch = self.batch(pane, false).0?;
        self.subscribers
            .entry(pane.into())
            .or_default()
            .push
            .inflight = Some(batch.token);
        Some(batch)
    }
}
impl Feed {
    async fn send_batch(&self, b: &Batch) -> Result<()> {
        let pane = &b.pane;
        if terminal::is_core(pane) {
            let t = rpc(&self.core, "terminal.get", json!({"terminal":pane})).await?;
            ensure!(
                terminal::ready_for_feed(&t, &b.session, b.foreground_idle),
                "agent unavailable"
            );
        }
        {
            let mut st = self.state.lock().await;
            let a = st.agent(pane).clone();
            let ready = idle(&a) || (b.foreground_idle && st.is_fg_idle(pane, &a));
            ensure!(ready && s(&a, "session") == b.session, "agent changed");
            for id in &b.ids {
                ensure!(
                    st.delivery(id, pane).is_empty()
                        && st.find(id).is_some_and(|i| {
                            let p = &st.posts()[i];
                            st.unread(p, pane).is_some_and(|(priority, _)| {
                                st.should_notify(pane, p, priority, false, now())
                            })
                        }),
                    "post changed"
                );
            }
            if !idle(&a) {
                if let Some(sub) = st.subscribers.get_mut(pane) {
                    sub.fg_idle.clear(turn::TurnEvent::Dispatched);
                }
            }
        }
        let result = if terminal::is_core(pane) {
            rpc(
                &self.core,
                "terminal.send",
                json!({"terminal":pane,"text":b.text}),
            )
            .await?
        } else {
            terminal::api(&self.core, "/api/send", &json!({"pane":pane,"text":b.text})).await?
        };
        ensure!(result["ok"] != false, "send rejected");
        Ok(())
    }
    pub(super) async fn push(&self, b: Batch) {
        let sent = self.send_batch(&b).await.is_ok();
        let mut st = self.state.lock().await;
        let Some(sub) = st.subscribers.get_mut(&b.pane) else {
            return;
        };
        let d = &mut sub.push;
        if d.inflight != Some(b.token) {
            return;
        }
        d.inflight = None;
        let t = now();
        if !sent {
            d.retry_at = t + 3000;
            return;
        }
        d.sent.retain(|&v| t.saturating_sub(v) < MINUTE);
        d.sent.push_back(t);
        for id in b.ids {
            st.mark_delivery(&id, &b.pane, "pushed");
        }
        if let Err(e) = self.save(&mut st).await {
            eprintln!("feed delivery receipt: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delivery_laws() {
        use gdp_wired::prelude::prove_steps;
        for v in [
            prove_steps(&Receipt::machine(), &Receipt::laws(), &Receipt::step_laws()),
            prove_steps(&Window::machine(), &Window::laws(), &Window::step_laws()),
        ] {
            assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        }
    }
    // Compare symbolic IR, the native rule and the actual retained post view
    // through a preview, confirmed handoff, partial read and complete drain.
    #[tokio::test]
    async fn delivery_history_matches_agent_api() -> Result<()> {
        use gdp_wired_ir::{init_state, step_state};
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let mut st = f.state.lock().await;
        st.agents = vec![json!({"pane":"t1","status":"idle","session":"demo"})];
        let mut ids = vec![];
        let model = Window::machine();
        let params = WindowParams { retained: 45 };
        let env = params.to_env();
        let mut ir = init_state(&model, &env).unwrap();
        let mut window = Window::new(params).unwrap();
        let mut step = |event| {
            let req = WindowInput { event }.to_request();
            ir = step_state(&model, &env, &ir, &req).unwrap().0;
            window.apply(event);
            assert_eq!(window.to_ir_state().scalars, ir.scalars);
            (
                window.state().unread,
                window.state().urgent,
                window.state().pending,
                window.budget(),
            )
        };
        for i in 0..45 {
            let post =
                st.post(&json!({"pane":"t2","title":format!("message {i}"),"mentions":["t1"]}))?;
            ids.push(s(&post["post"], "id").to_owned());
            let (unread, urgent, pending, _) = step(WindowEvent::Candidate);
            let (batch, high, total) = st.batch("t1", true);
            assert_eq!(
                (total as u64, high as u64, batch.unwrap().ids.len() as u64),
                (unread, urgent, pending)
            );
        }
        let preview = st.hint("t1");
        assert!(s(&preview, "hint").contains(&ids[0]));
        let receipt_model = Receipt::machine();
        let env = ReceiptParams {}.to_env();
        let mut ledger = init_state(&receipt_model, &env).unwrap();
        let mut check = |st: &State, event| {
            ledger = step_state(
                &receipt_model,
                &env,
                &ledger,
                &ReceiptInput { event }.to_request(),
            )
            .unwrap()
            .0;
            let d = &st.subscribers["t1"].push;
            let r = Receipt::restore(st.delivery(&ids[0], "t1"), d.hinted.contains(&ids[0]));
            assert_eq!(r.to_ir_state().scalars, ledger.scalars);
        };
        check(&st, ReceiptEvent::Hint);
        assert_eq!(st.batch("t1", true).0.unwrap().ids, ids[12..24]);
        assert_eq!(st.batch("t1", false).0.unwrap().ids, ids[..12]);
        st.mark_delivery(&ids[0], "t1", "pushed");
        check(&st, ReceiptEvent::Confirm);
        for _ in 0..4 {
            st.subscribers
                .get_mut("t1")
                .unwrap()
                .push
                .sent
                .push_back(now());
            assert_eq!(st.batch("t1", false).0.is_some(), step(WindowEvent::Sent).3);
        }
        drop(st);
        let pop = |limit| json!({"op":"feed","pane":"t1","limit":limit});
        let page = f.api("", &pop(12)).await?;
        assert_eq!(page["remaining"], 33);
        let st = f.state.lock().await;
        assert_eq!(st.batch("t1", true).2, 33);
        // Same priority is sorted newest first in the CLI, oldest first in pushes.
        drop(st);
        f.api("", &pop(50)).await?;
        let mut st = f.state.lock().await;
        check(&st, ReceiptEvent::Read);
        st.mark_delivery(&ids[0], "t1", "pushed");
        check(&st, ReceiptEvent::Confirm);
        let (unread, urgent, pending, budget) = step(WindowEvent::Pop);
        let hint = st.hint("t1");
        assert_eq!(
            (hint["unread"].as_u64(), hint["urgent"].as_u64()),
            (Some(unread), Some(urgent))
        );
        assert_eq!(pending, 0);
        assert_eq!(hint["hint"], "");
        assert!(!budget);
        assert_eq!(st.subscribers["t1"].push.sent.len(), 4);
        st.subscribers.get_mut("t1").unwrap().push.reset_budget();
        assert!(step(WindowEvent::Reset).3);
        assert!(st.subscribers["t1"].push.sent.is_empty());
        Ok(())
    }
    #[tokio::test]
    async fn buried_handoff_survives_hooks_busy_and_pagination() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let mut st = f.state.lock().await;
        st.agents = vec![
            json!({"pane":"t1","status":"working"}),
            json!({"pane":"t2","name":"Astra","parent":"t1"}),
            json!({"pane":"t3","name":"parent","status":"idle"}),
        ];
        let mut ids = vec![];
        for n in 0..45 {
            let p =
                st.post(&json!({"pane":"t2","mentions":["parent"],"title":format!("Report {n}")}))?;
            ids.push(s(&p["post"], "id").to_owned());
        }
        assert!(st.to_score.is_empty());
        assert!(st.reserve_push("t3").is_none());
        assert!(st.reserve_push("t1").is_none());
        let hint = st.hint("t1");
        assert_eq!(hint["urgent"], 45);
        assert!(s(&hint, "hint").contains(&ids[0]));
        assert!(s(&hint, "hint").contains(&ids[11]));
        for _ in 0..3 {
            assert_ne!(st.hint("t1")["hint"], "");
        }
        assert_eq!(st.hint("t1")["hint"], "");
        st.agents[0]["status"] = json!("idle");
        let b = st.reserve_push("t1").unwrap();
        assert_eq!(b.ids, ids[..12]);
        assert!(st.reserve_push("t1").is_none());
        for id in &b.ids {
            st.mark_delivery(id, "t1", "pushed");
        }
        let d = &mut st.subscribers.get_mut("t1").unwrap().push;
        d.inflight = None;
        d.sent = VecDeque::from([now(); 4]);
        assert!(st.reserve_push("t1").is_none());
        st.subscribers.get_mut("t1").unwrap().push.sent[0] = now() - 60000;
        assert_eq!(st.reserve_push("t1").unwrap().ids, ids[12..24]);
        Ok(())
    }
    #[tokio::test]
    async fn retry_then_confirm_and_restart() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("fake.sock");
        let core = UnixListener::bind(&path)?;
        let f = Feed::new(dir.path(), path.to_str().unwrap()).await?;
        let task = tokio::spawn(async move {
            for n in 0..5 {
                let (mut conn, _) = core.accept().await.unwrap();
                let mut line = String::new();
                BufReader::new(&mut conn)
                    .read_line(&mut line)
                    .await
                    .unwrap();
                let q: Value = serde_json::from_str(&line).unwrap();
                let result = if n == 2 || n == 4 {
                    assert_eq!(q["method"], "terminal.send");
                    assert!(s(&q["params"], "text").contains("Review ready"));
                    json!({"ok":n==4})
                } else {
                    assert_eq!(q["method"], "terminal.get");
                    json!({"status":{"app":"claude-code","state":if n==0{"working"}else{"idle"}}})
                };
                conn.write_all(format!("{}\n", json!({"result":result})).as_bytes())
                    .await
                    .unwrap();
            }
        });
        let a = json!({"pane":"t1","status":"idle","session":"abc"});
        f.observe(&[a.clone()]).await;
        let p = f
            .api(
                "",
                &json!({"op":"post","pane":"t2","mentions":["t1"],"title":"Review ready"}),
            )
            .await?;
        let id = s(&p["post"], "id");
        assert!(!id.is_empty());
        tokio::time::timeout(Duration::from_secs(1), f.changed.notified()).await?;
        for _ in 0..2 {
            let b = {
                let mut st = f.state.lock().await;
                if let Some(sub) = st.subscribers.get_mut("t1") {
                    assert!(sub.push.sent.is_empty());
                    assert!(sub.push.retry_at > 0);
                    sub.push.retry_at = 0;
                }
                st.reserve_push("t1").unwrap()
            };
            f.push(b).await;
        }
        f.state
            .lock()
            .await
            .subscribers
            .get_mut("t1")
            .unwrap()
            .push
            .retry_at = 0;
        f.observe(std::slice::from_ref(&a)).await;
        tokio::time::timeout(Duration::from_secs(3), task).await??;
        tokio::time::timeout(Duration::from_secs(3), async {
            while f.state.lock().await.delivery(id, "t1") != "pushed" {
                tokio::task::yield_now().await;
            }
        })
        .await?;
        drop(f);
        tokio::task::yield_now().await;
        let f = Feed::new(dir.path(), "").await?;
        let mut st = f.state.lock().await;
        st.agents = vec![a];
        assert_eq!(st.delivery(id, "t1"), "pushed");
        assert!(st.reserve_push("t1").is_none());
        drop(st);
        let peek = json!({"op":"feed","pane":"t1","peek":true});
        assert_eq!(f.api("", &peek).await?["items"][0]["id"], id);
        f.api("", &json!({"op":"show","id":id,"pane":"t1"})).await?;
        assert_eq!(f.api("", &peek).await?["items"], json!([]));
        Ok(())
    }
    #[tokio::test]
    async fn only_urgent_explicit_posts_wake() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let f = Feed::new(dir.path(), "").await?;
        let mut st = f.state.lock().await;
        st.agents = vec![json!({"pane":"t1","name":"all","status":"idle","cwd":"x"})];
        for (score, source, mentions, author) in [
            (6499, "explicit", "", "t2"),
            (6500, "explicit", "", "t2"),
            (15499, "explicit", "", "t2"),
            (15500, "explicit", "", "t2"),
            (20000, "passive", "", "t2"),
            (0, "explicit", "all", "t2"),
            (0, "explicit", "t1", "t1"),
        ] {
            let post=st.post(&json!({"pane":author,"title":format!("score {score}"),"mentions":if mentions.is_empty(){json!([])}else{json!([mentions])}}))?;
            st.data["posts"][0]["source"] = json!(source);
            st.inbox_entry(s(&post["post"], "id"), "t1")["score"] = json!(score);
        }
        f.save(&mut st).await?;
        drop(st);
        drop(f);
        tokio::task::yield_now().await;
        let f = Feed::new(dir.path(), "").await?;
        let mut st = f.state.lock().await;
        st.agents = vec![json!({"pane":"t1","name":"all","status":"idle","cwd":"x"})];
        assert_eq!(st.items("t1").len(), 5);
        let b = st.reserve_push("t1").unwrap();
        assert_eq!(b.ids.len(), 1);
        assert!(b.text.contains("score 15500"));
        Ok(())
    }
}
