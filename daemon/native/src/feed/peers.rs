use super::*;

fn host(name: &str) -> String {
    name.trim()
        .to_ascii_lowercase()
        .trim_end_matches(".local")
        .to_string()
}
fn valid(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.starts_with('-')
        && name.len() < 256
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

#[derive(Default)]
pub(super) struct Aliases {
    local: HashSet<String>,
    peers: HashMap<String, String>,
}
impl Aliases {
    fn machine(&self, name: &str, origin: &str, peer: &str) -> String {
        let tag = if name.is_empty() { origin } else { name };
        let key = host(tag);
        if self.local.contains(&key) {
            return String::new();
        }
        self.peers.get(&key).cloned().unwrap_or_else(|| {
            if valid(tag) {
                tag.into()
            } else {
                peer.into()
            }
        })
    }
    fn pane(&self, addr: &str, origin: &str, peer: &str) -> String {
        if matches!(addr, "" | "user") {
            return addr.into();
        }
        let (name, bare) = addr.split_once('/').unwrap_or(("", addr));
        let machine = self.machine(name, origin, peer);
        if machine.is_empty() {
            bare.into()
        } else {
            format!("{machine}/{bare}")
        }
    }
    pub(super) fn translate(&self, raw: &Value, peer: &str, peer_host: &str) -> Value {
        let mut p = raw.clone();
        let origin = if valid(s(raw, "originHost")) {
            s(raw, "originHost")
        } else {
            peer_host
        };
        p["originHost"] = json!(origin);
        p["machine"] = json!(self.machine(s(raw, "machine"), origin, peer));
        for k in ["authorPane", "parentPane", "childPane"] {
            if !s(raw, k).is_empty() {
                p[k] = json!(self.pane(s(raw, k), origin, peer))
            }
        }
        if !s(raw, "replyPane").is_empty() && raw["replyTarget"].is_object() {
            let addr = self.pane(s(raw, "replyPane"), origin, peer);
            p["replyTarget"]["machine"] = json!(machine(&addr));
            p["replyTarget"]["authorPane"] = json!(addr);
            p["replyPane"] = json!(addr);
        }
        if let Some(bindings) = p["mentionPanes"].as_object_mut() {
            for panes in bindings.values_mut().filter_map(Value::as_array_mut) {
                for pane in panes {
                    if let Some(id) = pane.as_str() {
                        *pane = json!(self.pane(id, origin, peer));
                    }
                }
            }
        }
        p["media"] = json!(list(raw, "media")
            .iter()
            .filter(|m| m.is_object())
            .map(|m| {
                let mut out = m.clone();
                out["machine"] = json!(self.machine(s(m, "machine"), origin, peer));
                out
            })
            .collect::<Vec<_>>());
        p["replies"] = json!(list(raw, "replies")
            .iter()
            .filter(|r| !s(r, "id").is_empty())
            .map(|r| {
                let mut out = r.clone();
                if out["via"] == "macInbox" {
                    out["via"] = json!("peer");
                }
                let sender = if valid(s(r, "originHost")) {
                    s(r, "originHost")
                } else {
                    peer_host
                };
                out["originHost"] = json!(sender);
                out["author"] = json!(self.pane(s(r, "author"), sender, peer));
                if r["author"] != "user" {
                    out["authorMachine"] = json!(self.machine(s(r, "authorMachine"), sender, peer))
                }
                if r["deliveredTo"].is_array() {
                    out["deliveredTo"] = json!(list(r, "deliveredTo")
                        .iter()
                        .filter_map(Value::as_str)
                        .map(|v| self.pane(v, peer_host, peer))
                        .collect::<Vec<_>>())
                }
                out
            })
            .collect::<Vec<_>>());
        p
    }
}
impl State {
    pub(super) fn bind_peer(&mut self, q: &Value) -> Result<(String, String, usize)> {
        let peer_host = [s(q, "fromHost"), s(q, "host"), s(q, "fromName")]
            .into_iter()
            .find(|h| valid(h))
            .ok_or_else(|| anyhow!("invalid peer"))?;
        let alias = s(q, "fromName");
        ensure!(alias.is_empty() || valid(alias), "invalid peer alias");
        let key = host(peer_host);
        let peer = if !alias.is_empty() {
            alias.to_owned()
        } else {
            self.aliases
                .peers
                .get(&key)
                .cloned()
                .unwrap_or_else(|| key.clone())
        };
        self.aliases.local.insert(host(&self.host));
        if valid(s(q, "toName")) {
            self.aliases.local.insert(host(s(q, "toName")));
        }
        let old = self.aliases.peers.insert(key.clone(), peer.clone());
        self.aliases.peers.insert(host(&peer), peer.clone());
        let mut count = 0;
        if old.as_ref() != Some(&peer) {
            // A push can precede the first machine.list response. Rebind
            // cached machine tags once the local alias becomes known.
            for p in self.data["posts"].as_array_mut().unwrap() {
                let mut changed = false;
                let rewrite = |value: &mut Value| -> bool {
                    let Some(v) = value.as_str() else {
                        return false;
                    };
                    let (prefix, suffix) = v
                        .split_once('/')
                        .map_or((v, ""), |(h, _)| (h, &v[h.len()..]));
                    if prefix == peer || host(prefix) != key && old.as_deref() != Some(prefix) {
                        return false;
                    }
                    *value = json!(format!("{peer}{suffix}"));
                    true
                };
                if let Some(addr) = p.get_mut("replyPane") {
                    if rewrite(addr) {
                        let addr = s(p, "replyPane").to_owned();
                        p["replyTarget"]["machine"] = json!(machine(&addr));
                        p["replyTarget"]["authorPane"] = json!(addr);
                        changed = true;
                    }
                }
                for k in ["authorPane", "parentPane", "childPane", "machine"] {
                    if let Some(v) = p.get_mut(k) {
                        changed |= rewrite(v)
                    }
                }
                for m in p["media"].as_array_mut().into_iter().flatten() {
                    if let Some(v) = m.get_mut("machine") {
                        changed |= rewrite(v)
                    }
                }
                for r in p["replies"].as_array_mut().into_iter().flatten() {
                    for k in ["author", "authorMachine"] {
                        if let Some(v) = r.get_mut(k) {
                            changed |= rewrite(v)
                        }
                    }
                    for addr in r["deliveredTo"].as_array_mut().into_iter().flatten() {
                        changed |= rewrite(addr)
                    }
                }
                count += changed as usize;
            }
        }
        Ok((peer, peer_host.to_owned(), count))
    }
    pub(super) fn export(&self) -> Vec<&Value> {
        let mut posts: Vec<_> = self.posts().iter().collect();
        posts.sort_by_key(|p| {
            std::cmp::Reverse(
                number(p, "updatedAt")
                    .max(number(p, "userSeenAt"))
                    .max(number(p, "playbackAt")),
            )
        });
        posts.truncate(100);
        posts
    }
}

#[tokio::test]
async fn late_machine_alias_repairs_peer_routing() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let f = Feed::new(dir.path(), "").await?;
    let mut st = f.state.lock().await;
    let remote = json!({"id":"remote","status":"open","authorPane":"t3","parentPane":"mac/t1","media":[{"path":"/tmp/demo.mp4"}],"replies":[{"id":"r","author":"t4"}]});
    st.sync(&json!({"fromHost":"other.local","toName":"mac","posts":[remote]}))?;
    let p = &st.posts()[0];
    assert_eq!(p["authorPane"], "other/t3");
    assert_eq!(p["parentPane"], "t1");
    st.sync(&json!({"fromName":"desk","host":"other.local","posts":[]}))?;
    let p = &st.posts()[0];
    assert_eq!(p["authorPane"], "desk/t3");
    assert_eq!(p["media"][0]["machine"], "desk");
    assert_eq!(p["replies"][0]["author"], "desk/t4");
    Ok(())
}
