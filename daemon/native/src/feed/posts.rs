use super::*;

gdp_fun! {
 pub fn Merge {
 inputs { local_closed:Bool, remote_closed:Bool, newer:Bool, tie:Bool, outranks:Bool }
 returns { take:bool = (remote_closed && !local_closed) ||
     (((local_closed && remote_closed) || (!local_closed && !remote_closed)) && (newer || (tie && outranks))) }
 law terminal("a stale peer cannot reopen a closed post"){(local_closed && !remote_closed) => !out.take}
 law converge("peer closure beats an open local copy"){(!local_closed && remote_closed) => out.take}
 }
}
fn rank(p: &Value) -> u8 {
    match s(p, "status") {
        "dismissed" => 1,
        "resolved" => 2,
        "superseded" => 3,
        _ => 0,
    }
}
#[test]
fn merge_laws() {
    let v = gdp_wired::prelude::prove_decision(&Merge::machine(), &Merge::laws());
    assert!(v.proven && v.checked);
}

fn or<'a>(a: &'a str, b: &'a str) -> &'a str {
    if a.is_empty() {
        b
    } else {
        a
    }
}
fn field<'a>(q: &'a Value, a: &'a Value, k: &str, alt: &str) -> &'a str {
    or(s(q, k), s(a, alt))
}
fn project_name(cwd: &str) -> &str {
    Path::new(cwd)
        .file_name()
        .and_then(|p| p.to_str())
        .unwrap_or("")
}
fn append(post: &mut Value, r: Value) {
    if !post["replies"].is_array() {
        post["replies"] = json!([])
    }
    let replies = post["replies"].as_array_mut().unwrap();
    replies.push(r);
    if replies.len() > 40 {
        replies.remove(0);
    }
    post["updatedAt"] = json!(now());
}
pub(super) fn finish(p: &mut Value, status: &str, by: &str, note: &str) {
    let t = now();
    p["status"] = json!(status);
    p["resolvedBy"] = json!(by);
    p["resolvedAt"] = json!(t);
    p["updatedAt"] = json!(t);
    if !note.is_empty() {
        append(
            p,
            json!({"id":format!("r_{}",uuid::Uuid::new_v4()),"at":t,"author":by,"authorLabel":if by=="user"{"You"}else{by},"via":if by=="user"{"ui"}else{"agent"},"body":note}),
        )
    }
}
fn options(q: &Value) -> Vec<Value> {
    let mut opts = vec![];
    for x in list(q, "options") {
        let label = x.as_str().unwrap_or_else(|| s(x, "label")).trim();
        if label.is_empty() {
            continue;
        }
        let mut option = json!({"key":or(s(x,"key"),&(opts.len()+1).to_string()),"label":label});
        if !s(x, "detail").is_empty() {
            option["detail"] = x["detail"].clone()
        }
        opts.push(option);
        if opts.len() == 9 {
            break;
        }
    }
    opts
}
pub(super) fn broadcast_alias(name: &str) -> bool {
    matches!(name, "all" | "everyone" | "team" | "swarm" | "agents" | "*")
}
fn user_alias(name: &str) -> bool {
    matches!(name, "user" | "human" | "owner" | "me")
}
pub(super) fn reserved(name: &str) -> bool {
    name.is_empty() || name == "parent" || broadcast_alias(name) || user_alias(name)
}
// Keep the displayed mentions intact. Only unresolved names use late binding.
pub(super) fn bind_mentions(p: &mut Value, agents: &[Value]) {
    let mut bindings = serde_json::Map::new();
    for name in list(p, "mentions").iter().filter_map(Value::as_str) {
        if reserved(name) || p["mentionPanes"].get(name).is_some() {
            continue;
        }
        let panes: Vec<_> = agents
            .iter()
            .filter(|a| {
                s(a, "name").eq_ignore_ascii_case(name) || s(a, "pane").eq_ignore_ascii_case(name)
            })
            .map(|a| a["pane"].clone())
            .collect();
        if !panes.is_empty() {
            bindings.insert(name.into(), json!(panes));
        }
    }
    if !bindings.is_empty() {
        if !p["mentionPanes"].is_object() {
            p["mentionPanes"] = json!({});
        }
        p["mentionPanes"].as_object_mut().unwrap().extend(bindings);
    }
}

// Repair stored routing from old peers without changing identity, read
// state, ordering timestamps, snoozes or closed threads.
pub(super) fn restore_direct(p: &mut Value) {
    if p["userUrgency"] == "ignore"
        && p["status"] == "open"
        && list(p, "mentions")
            .iter()
            .any(|m| m.as_str().is_some_and(user_alias))
        && route(p, "user", &Value::Null, None) == Some("urgent")
    {
        p["userUrgency"] = json!("urgent");
        p["userScore"] = json!(20000);
        p["userReason"] = json!("explicit audience");
    }
}

pub(super) fn route(p: &Value, pane: &str, a: &Value, score: Option<u32>) -> Option<&'static str> {
    let mentions = list(p, "mentions");
    let user = pane == "user";
    let broadcast = mentions
        .iter()
        .any(|x| x.as_str().is_some_and(broadcast_alias));
    let direct = if !s(p, "childPane").is_empty() {
        p["childPane"] == pane
    } else if user {
        mentions.iter().any(|x| x.as_str().is_some_and(user_alias))
    } else {
        p["parentPane"] == pane
            || mentions.iter().any(|x| {
                let name = x.as_str().unwrap_or("");
                !reserved(name)
                    && p["mentionPanes"][name].as_array().map_or_else(
                        || x == &pane.to_lowercase() || x == &s(a, "name").to_lowercase(),
                        |panes| panes.iter().any(|id| id == pane),
                    )
            })
    };
    let relevant = mentions.is_empty()
        && score.map_or(
            user || (!s(a, "cwd").is_empty() && s(a, "cwd") == s(p, "cwd")),
            |v| v >= 6500,
        );
    let r = FeedRoute::run(&FeedRouteInput {
        open: p["status"] == "open",
        // A pane-less CLI post defaults to "user". An explicit human
        // destination takes precedence over that fallback, even over SSH.
        author: !(user && direct)
            && (p["authorPane"] == pane
                || (user && s(p, "authorPane").is_empty() && p["authorKind"] == "user")),
        direct,
        broadcast,
        relevant,
        high: score.map_or(
            user && matches!(s(p, "kind"), "blocker" | "question"),
            |v| v >= 15500,
        ),
        decision: user && p["kind"] == "decision",
    });
    r.enqueue
        .then_some(if r.urgent { "urgent" } else { "queue" })
}
impl State {
    pub(super) fn agent(&self, pane: &str) -> &Value {
        self.agents
            .iter()
            .find(|a| a["pane"] == pane)
            .unwrap_or(&Value::Null)
    }
    pub(super) fn target(&self, p: &Value) -> String {
        Self::target_in(&self.agents, p)
    }
    pub(super) fn same_kind(a: &Value, p: &Value) -> bool {
        matches!(s(p, "authorKind"), "" | "agent")
            || s(a, "kind").is_empty()
            || p["authorKind"] == a["kind"]
    }
    pub(super) fn compatible(a: &Value, p: &Value) -> bool {
        let x = crate::identity::profile(s(p, "authorProfile"));
        let y = crate::identity::profile(s(a, "profile"));
        (x.is_empty() || y.is_empty() || x == y) && Self::same_kind(a, p)
    }
    pub(super) fn target_in(agents: &[Value], p: &Value) -> String {
        let session = s(p, "authorSession");
        if session.is_empty() {
            return agents
                .iter()
                .find(|a| {
                    machine(s(a, "pane")) == s(p, "machine")
                        && a["pane"] == p["authorPane"]
                        && Self::compatible(a, p)
                        && (s(p, "cwd").is_empty()
                            || p["cwd"] == a["cwd"]
                            || (!s(p, "authorPaneCwd").is_empty()
                                && p["authorPaneCwd"] == a["cwd"]))
                })
                .map(|a| s(a, "pane").into())
                .unwrap_or_default();
        }
        // Prefer an exact compatible (kind + profile) match; fall back to any live
        // pane on the same machine holding the same harness session ID so a drifted
        // profile label never triggers a duplicate resume (which fails claim_resume).
        agents
            .iter()
            .find(|a| {
                machine(s(a, "pane")) == s(p, "machine")
                    && crate::identity::same(s(a, "session"), session)
                    && Self::compatible(a, p)
            })
            .or_else(|| {
                agents.iter().find(|a| {
                    machine(s(a, "pane")) == s(p, "machine")
                        && crate::identity::same(s(a, "session"), session)
                        && Self::same_kind(a, p)
                })
            })
            .map(|a| s(a, "pane").into())
            .unwrap_or_default()
    }
    // Address deferred posts without launching a finished child just to
    // resolve its pane. The inbox remains accessible by the saved address.
    pub(super) fn deferred_child(&self, child: &Value, q: &Value) -> Option<String> {
        let addr = or(s(child, "resumedPane"), s(child, "pane"));
        let pane = s(q, "pane");
        let cwd = field(q, self.agent(pane), "cwd", "cwd");
        let project = project_name(cwd);
        let post = json!({"authorPane":pane,"tags":q["tags"],"project":project});
        self.subscription(addr, &post)
            .filter(|rule| rule["mode"] != "eager")
            .map(|_| addr.to_owned())
    }

    pub(super) fn post(&mut self, q: &Value) -> Result<Value> {
        let pane = s(q, "pane");
        let agent = self.agent(pane);
        let cwd = field(q, agent, "cwd", "cwd");
        let project = project_name(cwd);
        let target = or(s(q, "machine"), machine(pane));
        let kind = match s(q, "kind") {
            k @ ("review" | "decision" | "question" | "blocker" | "discovery") => k,
            _ => "update",
        };
        let body = s(q, "body");
        let title = or(s(q, "title"), body.lines().next().unwrap_or("Update"))
            .chars()
            .take(220)
            .collect::<String>();
        let mut mentions: Vec<_> = list(q, "mentions")
            .iter()
            .filter_map(Value::as_str)
            .map(|m| m.trim_start_matches('@').to_lowercase())
            .filter(|x| !x.is_empty())
            .collect();
        if mentions.is_empty() && q["passive"] != true {
            for w in title.split_whitespace().chain(body.split_whitespace()) {
                if let Some(m) = w.strip_prefix('@') {
                    let m = m.trim_end_matches(['.', ',', ':', ';']);
                    if !m.is_empty() {
                        mentions.push(m.to_lowercase())
                    }
                }
            }
        }
        let mut parent = s(q, "_parent");
        if parent.is_empty() && mentions.iter().any(|m| m == "parent") {
            parent = s(agent, "parent");
            if parent.is_empty() {
                parent = list(&self.data, "contacts")
                    .iter()
                    .find(|c| c["pane"] == pane || c["resumedPane"] == pane)
                    .map(|c| s(c, "parent"))
                    .unwrap_or("")
            }
            if parent.is_empty() {
                return Ok(fail("No parent terminal found for this agent"));
            }
        }
        let seq = number(&self.data, "nextSeq");
        let id = format!("f_{}_{seq:04}", self.node);
        let t = now();
        let mut p = json!({"id":id,"at":t,"updatedAt":t,"seq":seq,"kind":kind,"status":"open","source":"explicit","originHost":self.host,
 "authorPane":pane,"authorName":or(field(q,agent,"authorName","name"),or(pane,"user")),"authorKind":or(field(q,agent,"authorKind","kind"),if pane.is_empty(){"user"}else{"agent"}),
 "machine":target,"cwd":cwd,"project":project,"title":title,"body":body,"mentions":mentions,"tags":list(q,"tags"),"options":options(q),"media":media::extract(q,cwd,target),"replies":[]});
        for (k, v) in [
            (
                "authorSession",
                or(s(q, "authorSession"), field(q, agent, "session", "session")),
            ),
            ("authorProfile", field(q, agent, "authorProfile", "profile")),
            (
                "authorPaneCwd",
                if !s(agent, "cwd").is_empty() && s(agent, "cwd") != cwd {
                    s(agent, "cwd")
                } else {
                    ""
                },
            ),
            ("threadId", s(q, "threadId")),
            ("supersedes", s(q, "supersedes")),
            ("parentPane", parent),
        ] {
            if !v.is_empty() {
                p[k] = json!(v)
            }
        }
        if !s(q, "_child").is_empty() {
            p["childPane"] = q["_child"].clone()
        } else if parent.is_empty()
            && !pane.is_empty()
            && mentions.len() == 1
            && !reserved(&mentions[0])
        {
            let children: Vec<_> = self
                .agents
                .iter()
                .filter(|a| {
                    a["parent"] == pane && (a["pane"] == mentions[0] || a["name"] == mentions[0])
                })
                .collect();
            if children.len() > 1 {
                return Ok(fail(
                    "Multiple children have that name. Use the exact pane.",
                ));
            }
            if let Some(child) = children.first() {
                p["childPane"] = child["pane"].clone()
            }
        }
        let reply_pane = s(q, "replyPane");
        if !reply_pane.is_empty() {
            let dest = self.agent(reply_pane);
            if dest.is_null() || dest["status"] == "finished" {
                return Ok(fail("reply destination must be a live pane"));
            }
            p["replyPane"] = json!(reply_pane);
            p["replyTarget"] = recipients::recipient(dest);
        }
        bind_mentions(&mut p, &self.agents);
        let urgency = route(&p, "user", &Value::Null, None).unwrap_or("ignore");
        p["userUrgency"] = json!(urgency);
        p["userScore"] = json!(match urgency {
            "urgent" => 20000,
            "queue" => 10000,
            _ => 0,
        });
        p["userReason"] = json!(if mentions.is_empty() {
            "project update"
        } else {
            "explicit audience"
        });
        self.data["nextSeq"] = json!(seq + 1);
        let posts = self.data["posts"].as_array_mut().unwrap();
        for old in posts.iter_mut() {
            if old["status"] == "open"
                && (old["id"] == q["supersedes"]
                    || (old["source"] == "passive"
                        && old["authorPane"] == pane
                        && old["title"] == title
                        && t.saturating_sub(number(old, "at")) < 900000))
            {
                old["status"] = json!("superseded");
                old["supersededBy"] = json!(id);
                old["updatedAt"] = json!(t)
            }
        }
        let has_broadcast = mentions.iter().any(|m| broadcast_alias(m));
        if mentions.is_empty() || has_broadcast {
            self.to_score.push_back(id);
            if self.to_score.len() > 500 {
                self.to_score.pop_front();
            }
        }
        posts.insert(0, p.clone());
        posts.truncate(500);
        Ok(json!({"ok":true,"post":p}))
    }
    pub(super) fn preference(&mut self, i: usize, k: &str) {
        let p = &self.posts()[i];
        let summary = format!("{} {}: {}", s(p, "project"), s(p, "kind"), s(p, "title"));
        let bucket = &mut self.data["prefs"][k];
        if !bucket.is_array() {
            *bucket = json!([])
        }
        let items = bucket.as_array_mut().unwrap();
        items.retain(|x| x != &summary);
        items.push(json!(summary));
        if items.len() > 20 {
            items.remove(0);
        }
    }
    pub(super) fn unread(&self, p: &Value, pane: &str) -> Option<(&'static str, Option<u32>)> {
        let id = s(p, "id");
        if pane.is_empty()
            || p["status"] != "open"
            || self.delivery(id, pane) == "read"
            || p["parentPane"] == pane && p["parentRead"] == true
        {
            return None;
        }
        let agent = self.agent(pane);
        let entry = &self.data["feedDelivery"][id][pane];
        let score = entry["score"]
            .as_u64()
            .filter(|_| s(entry, "session") == s(agent, "session"))
            .map(|v| v as u32);
        route(p, pane, agent, score).map(|urgency| (urgency, score))
    }
    pub(super) fn items(&self, pane: &str) -> Vec<Value> {
        let mut items = vec![];
        for p in self.posts() {
            let Some((urgency, score)) = self.unread(p, pane) else {
                continue;
            };
            let mut item = p.clone();
            if let Some(rule) = self.subscription(pane, p) {
                item["ackRequired"] = json!(true);
                item["deliveryMode"] = rule["mode"].clone();
            }
            item["urgency"] = json!(urgency);
            item["scoreBp"] =
                json!(score.unwrap_or(if urgency == "urgent" { 20000 } else { 10000 }));
            item["reason"] = json!(if score.is_some() {
                "decision model"
            } else if urgency == "urgent" {
                "direct @mention"
            } else {
                "project update"
            });
            item["author"] = json!(format!("{} · {}", s(p, "authorKind"), s(p, "authorName")));
            items.push(item)
        }
        items.sort_by_key(|p| {
            (
                p["urgency"] != "urgent",
                std::cmp::Reverse(number(p, "scoreBp")),
            )
        });
        items
    }
    pub(super) fn sync(&mut self, q: &Value) -> Result<Value> {
        let (peer, peer_host, mut merged) = self.bind_peer(q)?;
        if s(&self.data["prefs"], "rules").is_empty() && !s(&q["prefs"], "rules").is_empty() {
            self.data["prefs"]["rules"] = json!(s(&q["prefs"], "rules")
                .chars()
                .take(1200)
                .collect::<String>());
            merged += 1;
        }
        for key in ["likedExamples", "dismissedExamples"] {
            let mut values = list(&self.data["prefs"], key).to_vec();
            for example in list(&q["prefs"], key).iter().rev().take(20).rev() {
                if example
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s.len() <= 2000)
                    && !values.contains(example)
                {
                    values.push(example.clone())
                }
            }
            let recent = &values[values.len().saturating_sub(20)..];
            if recent != list(&self.data["prefs"], key) {
                self.data["prefs"][key] = json!(recent);
                merged += 1
            }
        }
        let mut fresh = vec![];
        for raw in list(q, "posts").iter().take(500) {
            if !raw.is_object()
                || s(raw, "id").is_empty()
                || !raw["replies"].is_array()
                || !raw["media"].is_array()
            {
                continue;
            }
            let raw = &self.aliases.translate(raw, &peer, &peer_host);
            let mut p = raw.clone();
            if let Some(idx) = self.find(s(raw, "id")) {
                let old = &self.posts()[idx];
                let lt = number(old, "updatedAt");
                let rt = number(raw, "updatedAt");
                let adopt = Merge::run(&MergeInput {
                    local_closed: rank(old) > 0,
                    remote_closed: rank(raw) > 0,
                    newer: rt > lt,
                    tie: rt == lt,
                    outranks: rank(raw) > rank(old),
                })
                .take;
                // The origin owns identity, media paths and session metadata.
                // A peer may contribute replies and lifecycle updates only.
                p = old.clone();
                // A receiver reports AVPlayer status without changing the origin's attachment.
                for (index, m) in p["media"].as_array_mut().into_iter().flatten().enumerate() {
                    let Some(remote) = list(raw, "media")
                        .iter()
                        .find(|r| r["path"] == m["path"] && r["sha256"] == m["sha256"])
                    else {
                        continue;
                    };
                    let receipt = &remote["playback"][&peer_host];
                    if receipt["postId"] == raw["id"]
                        && receipt["receiver"] == peer_host
                        && receipt["slot"] == index + 1
                        && receipt["sha256"] == m["sha256"]
                        && matches!(s(receipt, "result"), "opened" | "failed")
                        && number(receipt, "at") > number(&m["playback"][&peer_host], "at")
                    {
                        if !m["playback"].is_object() {
                            m["playback"] = json!({});
                        }
                        m["playback"][&peer_host] = receipt.clone();
                    }
                }
                if transcripts::pending(old)
                    && !s(old, "turnSig").is_empty()
                    && old["turnSig"] == raw["turnSig"]
                    && old["authorSession"] == raw["authorSession"]
                    && (raw["codexMarkdown"] == true || raw["agyMarkdown"] == true)
                {
                    for k in ["body", "title", "agyMarkdown", "codexMarkdown"] {
                        if let Some(v) = raw.get(k) {
                            p[k] = v.clone()
                        }
                    }
                }
                if adopt {
                    for key in [
                        "status",
                        "updatedAt",
                        "resolvedBy",
                        "resolvedAt",
                        "supersededBy",
                        "snoozedUntil",
                    ] {
                        if let Some(value) = raw.get(key) {
                            p[key] = value.clone()
                        }
                    }
                }
                if raw["userSeenAt"].is_u64() {
                    p["userSeenAt"] =
                        json!(number(raw, "userSeenAt").max(number(old, "userSeenAt")));
                    let mut seen = list(old, "userSeenReplies").to_vec();
                    for id in list(raw, "userSeenReplies") {
                        if !seen.contains(id) {
                            seen.push(id.clone())
                        }
                    }
                    p["userSeenReplies"] = json!(seen)
                }
                let mut replies = list(old, "replies").to_vec();
                for r in list(raw, "replies") {
                    if !s(r, "id").is_empty() && !replies.iter().any(|x| x["id"] == r["id"]) {
                        let r = r.clone();
                        p["updatedAt"] = json!(lt.max(rt));
                        if now().abs_diff(number(&r, "at")) < 900000
                            && r["delivered"] != true
                            && r["queued"] != true
                        {
                            fresh.push((s(raw, "id").to_owned(), r.clone()))
                        }
                        replies.push(r)
                    }
                }
                replies.sort_by_key(|r| number(r, "at"));
                // Observe backdated replies before applying the thread display cap.
                p["replies"] = Value::Array(replies);
                if list(&p, "replies").len() > 40 {
                    let mut trimmed = p.clone();
                    let replies = list(&p, "replies");
                    trimmed["replies"] = json!(&replies[replies.len() - 40..]);
                    let changed = &trimmed != old;
                    if !self.replay.observe(&p) && !changed {
                        continue;
                    }
                    self.data["posts"][idx] = trimmed;
                    merged += 1;
                    continue;
                }
                if &p == old {
                    continue;
                }
                self.data["posts"][idx] = p;
            } else {
                if s(&p, "originHost") == self.host {
                    continue;
                }
                restore_direct(&mut p);
                self.data["posts"].as_array_mut().unwrap().push(p)
            }
            merged += 1
        }
        for (id, r) in fresh {
            let Some(i) = self.find(&id) else { continue };
            let p = self.posts()[i].clone();
            for t in self.recipients(&p, &r) {
                if !s(&t, "machine").is_empty()
                    || list(&r, "deliveredTo").contains(&t["authorPane"])
                {
                    continue;
                }
                if !self.data["outbox"].is_object() {
                    self.data["outbox"] = json!({})
                }
                let key = format!("{id}/{}/{}", s(&r, "id"), s(&t, "authorPane"));
                let text = format!(
                    "<reflex-feed reply to=\"{id}\">{}</reflex-feed>",
                    s(&r, "body")
                );
                let mut dest = t;
                for k in ["replies", "media", "body", "title"] {
                    dest.as_object_mut().unwrap().remove(k);
                }
                self.data["outbox"][key] =
                    json!({"id":id,"reply":r["id"],"text":text,"target":dest,"retryAt":now()})
            }
        }
        let posts = self.data["posts"].as_array_mut().unwrap();
        posts.sort_by_key(|p| std::cmp::Reverse(number(p, "updatedAt")));
        for post in posts.iter().skip(500) {
            self.replay.observe(post);
        }
        posts.truncate(500);
        Ok(
            json!({"ok":true,"host":self.host,"rev":self.rev+u64::from(merged>0),"merged":merged,"changed":merged>0,"posts":self.export(),"prefs":self.data["prefs"]}),
        )
    }
}

impl Feed {
    pub async fn observe(self: &Arc<Self>, agents: &[Value]) {
        let mut st = self.state.lock().await;
        let completions: Vec<_> = agents
            .iter()
            .filter(|a| {
                matches!(s(a, "status"), "idle" | "finished" | "done")
                    && st.agent(s(a, "pane"))["status"] == "working"
            })
            .cloned()
            .collect();
        // Hand ownership from the launch cache to the live registry on the
        // first successful observation. A later stopped/restarted pane must
        // be immediately resumable, even within the original boot window.
        st.resumed.retain(|_, (pane, until, owner)| {
            *until > now()
                && !agents.iter().any(|a| {
                    s(a, "pane") == pane.as_str()
                        && (s(owner, "session").is_empty()
                            || crate::identity::same(s(owner, "session"), s(a, "session")))
                })
        });
        let live_panes: HashSet<&str> = agents.iter().map(|a| s(a, "pane")).collect();
        st.seeded.retain(|pane| live_panes.contains(pane.as_str()));
        for (pane, sub) in &mut st.subscribers {
            if !live_panes.contains(pane.as_str()) {
                sub.fg_idle.clear(turn::TurnEvent::SessionChanged);
            }
        }
        for a in agents {
            let pane = s(a, "pane");
            let old = st.agent(pane);
            if !s(old, "session").is_empty()
                && !s(a, "session").is_empty()
                && old["session"] != a["session"]
            {
                st.subscribers.remove(pane);
                st.seeded.remove(pane);
            } else if let Some(sub) = st.subscribers.get_mut(pane) {
                match s(a, "status") {
                    "blocked" => sub.fg_idle.clear(turn::TurnEvent::Blocked),
                    "idle" | "finished" | "done" => sub.fg_idle.clear(turn::TurnEvent::CoreIdle),
                    _ => {}
                }
            }
        }
        st.agents = agents.to_vec();
        let seed_window = now().saturating_sub(86_400_000);
        for a in agents {
            let pane = s(a, "pane");
            if pane.is_empty() || !machine(pane).is_empty() || st.seeded.contains(pane) {
                continue;
            }
            let has_candidates = st.posts().iter().any(|p| {
                p["status"] == "open"
                    && p["source"] == "explicit"
                    && p["authorPane"] != pane
                    && number(p, "at") >= seed_window
                    && (list(p, "mentions").is_empty()
                        || list(p, "mentions")
                            .iter()
                            .any(|m| m.as_str().is_some_and(broadcast_alias)))
                    && st.data["feedDelivery"][s(p, "id")][pane]["score"].is_null()
                    && st.delivery(s(p, "id"), pane).is_empty()
            });
            st.seeded.insert(pane.to_owned());
            if has_candidates && !st.to_seed.iter().any(|x| x == pane) {
                st.to_seed.push_back(pane.to_owned());
                if st.to_seed.len() > 32 {
                    st.to_seed.pop_front();
                }
            }
        }
        for a in agents.iter().filter(|a| {
            matches!(s(a, "kind"), "codex" | "agy")
                && machine(s(a, "pane")).is_empty()
                && !s(a, "session").is_empty()
        }) {
            let ids: Vec<_> = st
                .posts()
                .iter()
                .filter(|p| {
                    transcripts::pending(p)
                        && p["authorPane"] == a["pane"]
                        && p["authorKind"] == a["kind"]
                        && (s(p, "authorSession").is_empty() || p["authorSession"] == a["session"])
                        && s(p, "authorProfile") == s(a, "profile")
                        && st.repair_due.get(s(p, "id")).is_none_or(|t| *t <= now())
                })
                .map(|p| (s(p, "id").to_owned(), number(p, "at")))
                .collect();
            if !ids.is_empty() {
                for (id, at) in &ids {
                    let retry =
                        !st.repair_due.contains_key(id) && now().saturating_sub(*at) < 10000;
                    st.repair_due
                        .insert(id.clone(), if retry { now() + 5000 } else { u64::MAX });
                }
                let feed = self.clone();
                let a = a.clone();
                tokio::spawn(async move {
                    let _ = feed.repair(a, ids.into_iter().map(|v| v.0).collect()).await;
                });
            }
        }
        let mut contacts = list(&st.data, "contacts").to_vec();
        contacts.retain(|c| {
            !agents
                .iter()
                .any(|a| a["pane"] == c["pane"] && s(a, "parent").is_empty())
        });
        for a in agents.iter().filter(|a| !s(a, "parent").is_empty()) {
            let mut c = json!({"cancelled":false,"created":now().to_string(),"finished":false});
            for k in [
                "pane", "name", "kind", "session", "profile", "parent", "cwd",
            ] {
                c[k] = a[k].clone()
            }
            if let Some(i) = contacts.iter().position(|x| x["pane"] == a["pane"]) {
                if s(&contacts[i], "session") == s(&c, "session") {
                    for k in ["created", "resumedPane", "cancelled"] {
                        if let Some(v) = contacts[i].get(k) {
                            c[k] = v.clone()
                        }
                    }
                }
                contacts[i] = c
            } else {
                contacts.push(c)
            }
        }
        if contacts.len() > 500 {
            contacts.drain(..contacts.len() - 500);
        }
        if contacts != list(&st.data, "contacts") {
            st.data["contacts"] = json!(contacts);
            let _ = self.save(&mut st).await;
        }
        if let Some(id) = st.to_score.pop_front() {
            let feed = self.clone();
            tokio::spawn(async move {
                let _ = feed.rank(id).await;
            });
        }
        if let Some(pane) = st.to_seed.pop_front() {
            let feed = self.clone();
            tokio::spawn(async move {
                let _ = feed.seed_agent(pane).await;
            });
        }
        let pending = self.collect_pending(&mut st);
        let mut nudges = vec![];
        for a in agents {
            let pane = s(a, "pane");
            if !st.ready_to_prompt(pane, a) || pending.iter().any(|batch| batch.pane == pane) {
                continue;
            }
            if let Some(batch) = st.reserve_push(pane) {
                nudges.push(batch);
            }
        }
        drop(st);
        for a in completions {
            let feed = self.clone();
            tokio::spawn(async move {
                let _ = feed.discover(a).await;
            });
        }
        for batch in pending {
            let feed = self.clone();
            tokio::spawn(async move {
                let _ = feed.dispatch_batch(batch).await;
            });
        }
        for batch in nudges {
            let feed = self.clone();
            tokio::spawn(async move {
                feed.push(batch).await;
            });
        }
    }
    pub async fn cancel_child(&self, pane: &str) {
        let mut st = self.state.lock().await;
        st.subscribers.remove(pane);
        st.resumed.retain(|_, (addr, _, _)| addr.as_str() != pane);
        if let Some(c) = st.data["contacts"].as_array_mut() {
            for child in c
                .iter_mut()
                .filter(|c| c["pane"] == pane || c["resumedPane"] == pane)
            {
                child["cancelled"] = json!(true)
            }
        }
        st.agents.retain(|a| a["pane"] != pane);
        let _ = self.save(&mut st).await;
    }
    pub async fn user_sent(self: &Arc<Self>, pane: &str, text: &str) {
        if pane.is_empty() {
            return;
        }
        let mut st = self.state.lock().await;
        let sub = st.subscribers.entry(pane.into()).or_default();
        sub.push.reset_budget();
        sub.fg_idle.clear(turn::TurnEvent::UserInput);
        let text = text.trim();
        if text.is_empty()
            || text.starts_with('/')
            || (text.chars().count() == 1 && !matches!(text.as_bytes()[0], b'1'..=b'9'))
        {
            return;
        }
        let agent = st.agent(pane);
        let project = Path::new(s(agent, "cwd"))
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let open: Vec<_> = st
            .posts()
            .iter()
            .filter(|p| {
                p["status"] == "open"
                    && p["userUrgency"] != "ignore"
                    && (p["authorPane"] == pane
                        || (!project.is_empty()
                            && p["project"] == project
                            && !s(agent, "parent").is_empty()
                            && p["authorPane"] == agent["parent"]))
            })
            .collect();
        if open.is_empty() {
            return;
        }
        let direct: Vec<_> = open
            .iter()
            .filter(|p| text.contains(s(p, "id")))
            .map(|p| s(p, "id").to_owned())
            .collect();
        if !direct.is_empty() {
            for id in direct {
                if let Some(i) = st.find(&id) {
                    terminal_reply(&mut st.data["posts"][i], text)
                }
            }
            let _ = self.save(&mut st).await;
            return;
        }
        if st.subscribers[pane].resolving {
            return;
        }
        let mut request = json!({"state":{"message":text.chars().take(1400).collect::<String>(),"posts":{}},"questions":{}});
        let mut candidates = vec![];
        for (i, p) in open.into_iter().take(8).enumerate() {
            let key = format!("p{i}");
            request["state"]["posts"][&key] = json!({"kind":p["kind"],"title":p["title"],"body":s(p,"body").chars().take(600).collect::<String>()});
            request["questions"][&key] = json!({"type":"noul","instructions":format!("Does the user's message specifically answer or resolve posts.{key}?"),"criteria":{"true":"Concrete answer, resolution or explicit dismissal","false":"Follow-up question, unrelated, ambiguous, or incomplete"}});
            candidates.push((key, s(p, "id").to_owned(), number(p, "updatedAt")));
        }
        st.subscribers.get_mut(pane).unwrap().resolving = true;
        drop(st);
        let feed = self.clone();
        let text = text.chars().take(600).collect::<String>();
        let pane = pane.to_owned();
        tokio::spawn(async move {
            let result = crate::gate::decide(request).await;
            let mut st = feed.state.lock().await;
            if let Some(sub) = st.subscribers.get_mut(&pane) {
                sub.resolving = false
            }
            let Ok(result) = result else { return };
            let mut changed = false;
            for (key, id, rev) in candidates {
                let Some(i) = st.find(&id) else { continue };
                let p = &mut st.data["posts"][i];
                if result["answers"][&key]["noul"]
                    .as_f64()
                    .is_some_and(|v| (0.75..=1.).contains(&v))
                    && p["status"] == "open"
                    && number(p, "updatedAt") == rev
                {
                    terminal_reply(p, &text);
                    changed = true;
                }
            }
            if changed {
                let _ = feed.save(&mut st).await;
            }
        });
    }
    pub(super) async fn reply(&self, q: &Value, source: Ingress) -> Result<Value> {
        let ui = source != Ingress::Cli;
        let id = s(q, "id");
        let author = if source == Ingress::MacInbox {
            "user"
        } else {
            or(
                s(q, "author"),
                if ui { "user" } else { or(s(q, "pane"), "user") },
            )
        };
        let idem = s(q, "idempotencyKey");
        if q.get("idempotencyKey").is_some() && (idem.trim().is_empty() || idem.len() > 256) {
            return Ok(fail("idempotency key must be 1–256 bytes"));
        }
        let retry = (!idem.is_empty()).then(|| {
            let scope = json!([id, author, idem]);
            (
                format!("{:x}", Sha256::digest(scope.to_string())),
                format!("{:x}", Sha256::digest(q.to_string())),
            )
        });
        let st = self.state.lock().await;
        if let Some(result) = st.reply_retry(&retry) {
            return Ok(result);
        }
        let Some(idx) = st.find(id) else {
            return Ok(fail("post not found"));
        };
        let target_machine = s(recipients::reply_target(&st.posts()[idx]), "machine").to_owned();
        drop(st);
        if !q["images"].is_null() && !q["images"].is_array() {
            return Ok(fail("expected an array of images"));
        }
        let raw = list(q, "images");
        if yes(q, "imagesOnTarget") && !target_machine.is_empty() && !raw.is_empty() {
            return Ok(fail("local originals required"));
        }
        if !raw.is_empty() && !target_machine.is_empty() {
            crate::terminal::wake(&self.core, &target_machine, None).await
        }
        let images = match self.copy_images(raw, &target_machine).await {
            Ok(images) => images,
            Err(e) => return Ok(fail(&e.to_string())),
        };
        let mut st = self.state.lock().await;
        if let Some(result) = st.reply_retry(&retry) {
            return Ok(result);
        }
        let Some(idx) = st.find(id) else {
            return Ok(fail("post not found"));
        };
        if !media::verified(
            s(recipients::reply_target(&st.posts()[idx]), "machine") == target_machine,
            images.len() == raw.len(),
        ) {
            return Ok(fail("image verification failed"));
        }
        let target = st.posts()[idx].clone();
        let origin = st.host.clone();
        let agent = st.agent(author).clone();
        let p = &mut st.data["posts"][idx];
        let key = or(s(q, "choiceKey"), s(q, "choice"));
        let label = list(p, "options")
            .iter()
            .find(|o| s(o, "key") == key)
            .map(|o| s(o, "label"))
            .unwrap_or("");
        let body = or(or(s(q, "body"), s(q, "text")), label);
        if body.is_empty() && images.is_empty() {
            return Ok(fail("reply text or image required"));
        }
        let t = now();
        let rid = format!("r_{}", uuid::Uuid::new_v4());
        let mut reply = json!({"originHost":origin,"id":rid,"at":t,"author":author,"authorLabel":if author=="user"{"You"}else{author},"body":body,"via":if source == Ingress::MacInbox {"macInbox"} else if ui{"ui"}else if author=="user"{"cli"}else{"agent"}});
        if source == Ingress::MacInbox {
            reply["targetRevision"] = q["targetRevision"].clone();
            reply["revisionMatched"] =
                json!(q["targetRevision"].is_u64() && q["targetRevision"] == p["updatedAt"]);
        }
        if author != "user" {
            reply["authorMachine"] = json!(machine(author));
            for (key, v) in [
                ("authorKind", field(q, &agent, "authorKind", "kind")),
                (
                    "authorProfile",
                    field(q, &agent, "authorProfile", "profile"),
                ),
                (
                    "authorSession",
                    field(q, &agent, "authorSession", "session"),
                ),
                ("authorCwd", field(q, &agent, "cwd", "cwd")),
            ] {
                if !v.is_empty() {
                    reply[key] = json!(v)
                }
            }
            if !s(&agent, "name").is_empty() {
                reply["authorLabel"] =
                    json!(format!("{} · {}", s(&agent, "kind"), s(&agent, "name")))
            }
        }
        if !key.is_empty() {
            reply["choiceKey"] = json!(key)
        }
        if !images.is_empty() {
            reply["images"] = json!(images)
        }
        let visuals: Vec<_> = list(p, "media")
            .iter()
            .filter(|m| matches!(s(m, "kind"), "image" | "video" | "audio"))
            .collect();
        let mut attrs = String::new();
        // An exact path wins over a slide index from a stale client snapshot.
        let matched = [s(q, "mediaPath"), s(q, "mediaDisplayPath")]
            .into_iter()
            .filter(|x| !x.is_empty())
            .find_map(|x| {
                visuals
                    .iter()
                    .position(|m| m["path"] == x || m["displayPath"] == x)
            })
            .or_else(|| {
                number(q, "mediaIndex")
                    .checked_sub(1)
                    .and_then(|i| usize::try_from(i).ok())
            });
        if let Some((i, m)) = matched.and_then(|i| visuals.get(i).map(|m| (i, *m))) {
            reply["attachmentSlot"] = json!(
                list(p, "media")
                    .iter()
                    .position(|entry| entry == m)
                    .unwrap()
                    + 1
            );
            reply["mediaSha256"] = m["sha256"].clone();
            reply["mediaPath"] = m["path"].clone();
            reply["mediaDisplayPath"] = m["displayPath"].clone();
            reply["mediaIndex"] = json!(i + 1);
            reply["mediaCount"] = json!(visuals.len());
            attrs = format!(
                " slide=\"{}/{}\" path=\"{}\"",
                i + 1,
                visuals.len(),
                s(m, "path").replace('"', "'")
            );
            if m["kind"] != "image"
                && q["mediaTimeMs"]
                    .as_u64()
                    .is_some_and(|n| n <= 9007199254740991)
            {
                reply["mediaTimeMs"] = q["mediaTimeMs"].clone();
                attrs.push_str(&format!(" time_ms=\"{}\"", q["mediaTimeMs"]))
            }
        }
        let suffix = images
            .iter()
            .map(|x| format!(" [image: {x}]"))
            .collect::<String>();
        let prompt = format!(
            "<reflex-feed reply to=\"{id}\" title=\"{}\"{attrs}>{body}{suffix}</reflex-feed>",
            s(p, "title").replace('"', "'")
        );
        append(p, reply.clone());
        if q["resolve"].as_bool().unwrap_or(ui || author == "user") {
            finish(p, "resolved", author, "")
        }
        if author == "user" {
            st.preference(idx, "likedExamples")
        }
        let State { data, replay, .. } = &mut *st;
        replay.local(&data["posts"][idx], source, &rid);
        if let Some((key, fingerprint)) = retry {
            if !data["replyKeys"].is_object() {
                data["replyKeys"] = json!({});
            }
            data["replyKeys"][key] =
                json!({"postId": id, "replyId": rid, "fingerprint": fingerprint});
        }
        let recipients = st.recipients(&target, &reply);
        self.save(&mut st).await?;
        drop(st);
        self.changed.notify_one();
        let mut pane = String::new();
        let (mut delivered, mut resumed, mut queued) = (false, false, false);
        for recipient in recipients {
            if !images.is_empty() && recipient["machine"] != target_machine {
                continue;
            }
            let (addr, sent, launched) = self.deliver(id, &reply, &recipient, &prompt).await?;
            if !addr.is_empty() {
                if pane.is_empty() {
                    pane = addr
                }
                delivered |= sent;
                resumed |= launched;
                queued |= !sent;
            }
        }
        let st = self.state.lock().await;
        let Some(idx) = st.find(id) else {
            return Ok(fail("post not found"));
        };
        let mut post = st.posts()[idx].clone();
        annotate(&mut post, now());
        Ok(
            json!({"ok":true,"post":post,"delivered":delivered,"queued":queued,"resumed":resumed,"pane":pane}),
        )
    }
}

fn terminal_reply(p: &mut Value, text: &str) {
    finish(p, "resolved", "terminal", "");
    append(
        p,
        json!({"id":format!("r_{}",uuid::Uuid::new_v4()),"at":now(),"author":"user","authorLabel":"You (terminal)","via":"terminal","body":text.chars().take(600).collect::<String>()}),
    );
}

#[tokio::test]
async fn terminal_response_and_stale_slide_position() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let f = Feed::new(dir.path(), "").await?;
    let first = dir.path().join("one.png");
    let second = dir.path().join("two.mp4");
    fs::write(&first, b"still").await?;
    fs::write(&second, b"movie").await?;
    let v = f
        .api(
            "/api/feed/post",
            &json!({"pane":"t8","title":"Approve?","kind":"decision","media":[first,second]}),
        )
        .await?;
    let id = s(&v["post"], "id");
    let reply=f.api("/api/feed/reply",&json!({"id":id,"body":"Check","resolve":false,"mediaPath":second,"mediaIndex":1,"mediaTimeMs":75})).await?;
    assert_eq!(reply["post"]["replies"][0]["mediaIndex"], 2);
    f.user_sent("t8", &format!("/cancel {id}")).await;
    assert_eq!(f.summary().await["open"], 1);
    f.user_sent("t8", &format!("Approved ({id}).")).await;
    let p = f.api("", &json!({"op":"show","id":id})).await?;
    assert_eq!(p["post"]["resolvedBy"], "terminal");
    assert_eq!(p["post"]["replies"][1]["via"], "terminal");
    // Reply idempotency: retrying with the same key replays without duplicating,
    // while reusing the key with a different body is rejected.
    let r1 = f
        .api(
            "",
            &json!({"op":"reply","id":id,"body":"Idempotent reply","resolve":false,"idempotencyKey":"rk-1"}),
        )
        .await?;
    assert_eq!(r1["ok"], true);
    let count = r1["post"]["replies"].as_array().unwrap().len();
    let r2 = f
        .api(
            "",
            &json!({"op":"reply","id":id,"body":"Idempotent reply","resolve":false,"idempotencyKey":"rk-1"}),
        )
        .await?;
    assert_eq!(r2["ok"], true);
    assert_eq!(r2["replayed"], true);
    assert_eq!(r2["post"]["replies"].as_array().unwrap().len(), count);
    let r3 = f
        .api(
            "",
            &json!({"op":"reply","id":id,"body":"Different reply","resolve":false,"idempotencyKey":"rk-1"}),
        )
        .await?;
    assert_eq!(r3["ok"], false);
    Ok(())
}

#[tokio::test]
async fn pane_less_direct_posts_survive_reload_and_sync() -> Result<()> {
    let d = tempfile::tempdir()?;
    let old = json!({"id":"old","authorKind":"user","authorPane":"","mentions":["user"],"status":"open","userUrgency":"ignore","media":[],"replies":[]});
    fs::write(
        d.path().join("feed.json"),
        json!({"posts":[old]}).to_string(),
    )
    .await?;
    let feed = Feed::new(d.path(), "").await?;
    let mut st = feed.state.lock().await;
    assert!(active(&st.posts()[0], now()));
    let mut peer = old.clone();
    peer["id"] = json!("peer");
    st.sync(&json!({"fromHost":"other.local","toName":"mac","posts":[peer]}))?;
    assert_eq!(st.summary(now())["urgent"], 2);
    for alias in ["user", "me", "owner", "human"] {
        let p = st.post(&json!({"title":"Review","mentions":[alias]}))?;
        assert_eq!(p["post"]["userUrgency"], "urgent");
    }
    for audience in [json!([]), json!(["t2"])] {
        let mut p = old.clone();
        p["mentions"] = audience;
        restore_direct(&mut p);
        assert!(!active(&p, now()));
    }
    Ok(())
}
