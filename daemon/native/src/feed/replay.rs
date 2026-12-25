// Local arrival order is independent of peer clocks, post order and unread state.
// Commit the journal in the same atomic rename as the board.
use super::*;

const RETENTION: usize = 2048;

#[derive(Default)]
pub(super) struct Replay {
    known: HashMap<String, HashSet<String>>,
    pending: Vec<Value>,
}

impl Replay {
    pub(super) fn restore(data: &Value) -> Self {
        let mut replay = Self::default();
        if data["stream"].is_string() {
            for p in list(data, "posts") {
                replay.known.insert(
                    s(p, "id").into(),
                    list(p, "replies")
                        .iter()
                        .map(|r| s(r, "id").into())
                        .collect(),
                );
            }
            for event in list(data, "events") {
                let replies = replay.known.entry(s(event, "postId").into()).or_default();
                if event["type"] == "reply" {
                    replies.insert(s(&event["reply"], "id").into());
                }
            }
        }
        replay
    }

    // Only local daemon ingress can annotate an event. A peer's post fields,
    // pane, machine and display labels never determine this classification.
    pub(super) fn local(&mut self, post: &Value, source: Ingress, reply_id: &str) {
        let start = self.pending.len();
        self.observe(post);
        for event in &mut self.pending[start..] {
            if (reply_id.is_empty() && event["type"] == "post")
                || (!reply_id.is_empty() && event["reply"]["id"] == reply_id)
            {
                event["ingress"] = json!(source.name());
            }
        }
    }

    pub(super) fn observe(&mut self, p: &Value) -> bool {
        let before = self.pending.len();
        let id = s(p, "id");
        if !self.known.contains_key(id) {
            self.known.insert(id.into(), HashSet::new());
            let mut post = p.clone();
            post["replies"] = json!([]);
            self.pending
                .push(json!({"type":"post","postId":id,"post":post}));
        }
        let replies = self.known.get_mut(id).unwrap();
        for reply in list(p, "replies") {
            let rid = s(reply, "id");
            if !rid.is_empty() && !replies.contains(rid) {
                replies.insert(rid.into());
                self.pending
                    .push(json!({"type":"reply","postId":id,"reply":reply}));
            }
        }
        self.pending.len() != before
    }
}

impl State {
    pub(super) fn record_events(&mut self) {
        if !self.data["stream"].is_string() {
            self.data["stream"] = json!(uuid::Uuid::new_v4().to_string());
            self.data["events"] = json!([]);
        }
        for p in list(&self.data, "posts").iter().rev() {
            self.replay.observe(p);
        }
        let new = std::mem::take(&mut self.replay.pending);
        if new.is_empty() {
            return;
        }
        let mut end = number(&self.data, "eventSeq");
        let events = self.data["events"].as_array_mut().unwrap();
        for mut event in new {
            end += 1;
            event["seq"] = json!(end);
            events.push(event);
        }
        events.drain(..events.len().saturating_sub(RETENTION));
        self.data["eventSeq"] = json!(end);
        if self.replay.known.len() > 4096
            || self.replay.known.values().map(HashSet::len).sum::<usize>() > 25000
        {
            self.replay = Replay::restore(&self.data);
        }
    }

    pub(super) fn lookup(&self, q: &Value) -> Value {
        let id = s(q, "id");
        let rid = s(q, "replyId");
        if id.is_empty() || q.get("replyId").is_some() && rid.is_empty() {
            return fail("expected a post ID and optional reply ID");
        }
        let mut history = list(&self.data, "events")
            .iter()
            .rev()
            .filter(|e| e["postId"] == id);
        let original = history.clone().find(|e| e["type"] == "post");
        let reply =
            history.find(|e| !rid.is_empty() && e["type"] == "reply" && e["reply"]["id"] == rid);
        let current = self.find(id).map(|i| &self.posts()[i]);
        let provenance = |event: Option<&Value>| {
            let ingress = event.map(|e| s(e, "ingress")).unwrap_or("");
            let source = match ingress {
                "cli" => "cli",
                "api" => "api",
                "macInbox" => "macInbox",
                _ if event.is_none() => "missingOrExpired",
                _ => "unknown",
            };
            let origin = event.filter(|_| !ingress.is_empty()).map(|e| {
                let record = if e["type"] == "post" {
                    &e["post"]
                } else {
                    &e["reply"]
                };
                &record["originHost"]
            });
            json!({"source":source,"authenticatedHuman":false,"humanVerification":"unsupported",
                "originHost":origin})
        };
        let mut delivery = json!({});
        if let Some(entries) = self.data["feedDelivery"][id].as_object() {
            for (pane, entry) in entries {
                delivery[pane] = json!({"status":entry["status"],"ackAt":entry["ackAt"]});
            }
        }
        let pane = s(q, "pane");
        let ack = !pane.is_empty()
            && current.is_some_and(|p| {
                self.subscription(pane, p).is_some() && self.unread(p, pane).is_some()
            });
        let mut post = current
            .or_else(|| original.map(|e| &e["post"]))
            .cloned()
            .unwrap_or_default();
        if ack {
            post["ackRequired"] = json!(true);
        }
        let mut result = json!({"ok":true,"post":post,"currentRetained":current.is_some(),"originalPost":original.map(|e|&e["post"]),
            "postProvenance":provenance(original),"delivery":delivery,
            "found":original.is_some() && (rid.is_empty() || reply.is_some())});
        if !rid.is_empty() {
            result["reply"] = reply.map(|e| e["reply"].clone()).unwrap_or_default();
            result["replyProvenance"] = provenance(reply);
        }
        result
    }

    pub(super) fn events(&self, q: &Value) -> Value {
        let stream = s(&self.data, "stream");
        let end = number(&self.data, "eventSeq");
        let events = list(&self.data, "events");
        let floor = end - events.len() as u64;
        let (after, gap) = match s(q, "cursor") {
            "" => (floor, floor > 0),
            "now" => (end, false),
            cursor => match cursor.split_once(':') {
                Some((source, n)) => match n.parse::<u64>() {
                    Ok(n) if source == stream && (floor..=end).contains(&n) => (n, false),
                    Ok(_) => (floor, true),
                    Err(_) => return fail("invalid feed cursor"),
                },
                None => return fail("invalid feed cursor"),
            },
        };
        let limit = match number(q, "limit") {
            0 => 100,
            n => n.min(500),
        };
        let next = (after + limit).min(end);
        json!({"ok":true,"machine":self.host,"historyGap":gap,"nextCursor":format!("{stream}:{next}"),
            "remaining":end-next,"events":&events[(after-floor) as usize..(next-floor) as usize]})
    }
}

#[tokio::test]
async fn expired_cursor_reports_gap_without_losing_retained_events() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let feed = Feed::new(dir.path(), "").await?;
    let mut st = feed.state.lock().await;
    let start = st.events(&json!({"cursor":"now"}));
    for i in 0..=RETENTION {
        st.replay.observe(&json!({"id":format!("p{i}")}));
    }
    st.record_events();
    let page = st.events(&json!({"cursor":start["nextCursor"],"limit":1}));
    assert_eq!(page["historyGap"], true);
    assert_eq!(page["events"][0]["seq"], 2);
    assert_eq!(
        st.events(&json!({"cursor":page["nextCursor"]}))["historyGap"],
        false
    );
    Ok(())
}

#[tokio::test]
async fn inbox_origin_is_bound_to_one_local_reply() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let f = Feed::new(dir.path(), "").await?;
    let p = f.api("", &json!({"op":"post","title":"Review"})).await?;
    let id = &p["post"]["id"];
    let mut q = json!({"id":id,"body":"Stop","resolve":false,"targetRevision":p["post"]["updatedAt"],"via":"macInbox"});
    for (i, source) in [Ingress::MacInbox, Ingress::Api, Ingress::MacInbox]
        .into_iter()
        .enumerate()
    {
        let out = if source == Ingress::Api {
            f.api("/api/feed/reply", &q).await?
        } else {
            f.reply(&q, source).await?
        };
        let rid = &out["post"]["replies"][i]["id"];
        assert!(rid.is_string(), "{out}");
        let st = f.state.lock().await;
        let found = st.lookup(&json!({"id":id,"replyId":rid}));
        assert_eq!(found["replyProvenance"]["source"], source.name());
        assert_eq!(found["replyProvenance"]["authenticatedHuman"], false);
        assert_eq!(found["post"]["status"], "open");
        if source == Ingress::MacInbox {
            assert_eq!(found["reply"]["revisionMatched"], i == 0);
            assert_eq!(found["reply"]["via"], "macInbox");
        } else {
            assert_eq!(found["reply"]["via"], "ui");
            assert!(found["reply"]["revisionMatched"].is_null());
        }
        q["targetRevision"] = json!(1);
    }
    Ok(())
}
