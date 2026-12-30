use super::*;
use lease::{Lease, Stamp};
pub type Peers = BTreeMap<String, V>;
pub type Lines = Vec<String>;
pub fn hc(args: &[&str], input: &str, seconds: u64) -> Result<Reply> {
    run(
        command(or(&var("REFLEX_KEYS_HC"), "hc")).args(args),
        input,
        seconds,
    )
}
fn machines() -> Option<Vec<V>> {
    let r = hc(&["machine", "ls", "--json"], "", 30).ok()?;
    if r.code != 0 {
        return None;
    }
    let list: V = serde_json::from_str(&r.out).ok()?;
    Some(
        list["machines"]
            .as_array()?
            .iter()
            .filter(|m| !s(m, "name").is_empty())
            .cloned()
            .collect(),
    )
}
fn call(name: &str, args: &[&str], payload: Option<V>) -> Result<V> {
    let mut argv = vec![
        "exec",
        "--on",
        name,
        "-i",
        "--timeout",
        "120",
        "--",
        "sh",
        "-c",
        r#"exec "$HOME/.local/bin/reflex-keys" "$@""#,
        "reflex-keys",
    ];
    argv.extend(args);
    let r = hc(
        &argv,
        &payload.map(|v| v.to_string()).unwrap_or_default(),
        135,
    )?;
    let v: V = serde_json::from_str(&r.out).unwrap_or_default();
    if r.code != 0 || !v.is_object() {
        bail!(
            "{name}: {}",
            redact(or(
                s(&v, "error"),
                r.err.trim().lines().last().unwrap_or("peer call failed")
            ))
        )
    }
    Ok(v)
}
pub fn meta(me: &str) -> Result<V> {
    let mut v = json!({"id":me,"os":os(),"version":env!("CARGO_PKG_VERSION"),"ampOAuth":true,"profiles":{}});
    for p in known() {
        let mut l = json!(p.load()?.lease);
        if p.outbox().exists() {
            l["pending"] = json!(true)
        }
        v["profiles"][&p.key] = l
    }
    for (k, x) in [
        ("session", keychain::session()),
        ("keychainError", keychain::problem()),
    ] {
        if !x.is_empty() {
            v[k] = json!(x)
        }
    }
    Ok(v)
}
fn peers() -> Result<Peers> {
    let v = read(&root().join("peers.json"))?;
    if v.is_null() {
        Ok(Peers::new())
    } else {
        Ok(serde_json::from_value(v)?)
    }
}
fn name_of<'a>(id: &str, metas: &'a Peers) -> Option<&'a str> {
    metas
        .iter()
        .find(|(_, m)| m["id"] == id)
        .map(|(k, _)| k.as_str())
}
fn shown<'a>(id: &'a str, me: &str, seen: &'a Peers) -> &'a str {
    if id.is_empty() {
        "nobody"
    } else if id == me {
        "this machine"
    } else {
        name_of(id, seen).unwrap_or(id)
    }
}
pub fn survey(me: &str) -> Result<Peers> {
    let Some(list) = machines() else {
        return Ok(Peers::new());
    };
    let mut seen = peers()?;
    let mut metas = Peers::new();
    let live: HashSet<_> = list.iter().map(|m| s(m, "name")).collect();
    let mut keep = HashSet::new();
    for m in list.iter().filter(|m| m["state"] == "connected") {
        let name = s(m, "name");
        let Ok(v) = call(name, &["meta"], None) else {
            continue;
        };
        if s(&v, "id").is_empty() || v["id"] == me {
            continue;
        }
        let mut record = json!({"id":v["id"],"os":v["os"],"at":now()});
        for k in ["session", "keychainError"] {
            if !s(&v, k).is_empty() {
                record[k] = v[k].clone()
            }
        }
        seen.retain(|_, old| old["id"] != v["id"]);
        seen.insert(name.into(), record);
        metas.insert(name.into(), v);
    }
    for p in known() {
        let _lock = p.lock()?;
        let mut st = p.load()?;
        keep.insert(st.lease.holder.clone());
        keep.insert(s(&read(&p.outbox())?, "to").to_owned());
        let old = st.acked.clone();
        st.acked.retain(|id, a| {
            if let Some(name) = name_of(id, &metas) {
                a["name"] = json!(name)
            }
            let name = s(a, "name");
            id != me && live.contains(name) && seen.get(name).is_none_or(|v| v["id"] == *id)
        });
        if st.acked != old {
            p.save(&st)?
        }
    }
    seen.retain(|name, v| live.contains(name.as_str()) || keep.contains(s(v, "id")));
    save(&root().join("peers.json"), &seen)?;
    Ok(metas)
}
fn at(meta: &V, p: &Profile) -> Lease {
    serde_json::from_value(meta["profiles"][&p.key].clone()).unwrap_or_default()
}
fn greatest(p: &Profile, metas: &Peers) -> Result<Lease> {
    let mut best = p.load()?.lease;
    for m in metas.values() {
        let l = at(m, p);
        best.gen = best.gen.max(l.gen);
        if l.epoch > best.epoch {
            best.epoch = l.epoch;
            best.holder = l.holder
        }
    }
    Ok(best)
}
pub fn receive(v: &V, me: &str) -> Result<V> {
    ensure!(
        v["v"] == 1 && matches!(s(v, "kind"), "copy" | "handover"),
        "not a reflex-keys payload"
    );
    let p = Profile::parse(s(v, "spec"))?;
    let stamp: Stamp = serde_json::from_value(v["stamp"].clone())?;
    ensure!(
        stamp.full == (v["kind"] == "handover")
            && !stamp.lease.holder.is_empty()
            && stamp.lease.epoch > 0,
        "a copy carries the token only in a handover"
    );
    let _lock = p.lock()?;
    let mut st = p.load()?;
    let r = st.lease.incoming(me, &stamp);
    if !r.apply {
        let why = if r.reject {
            "conflicting holder or wrong recipient"
        } else if stamp.full && st.lease.holder == me {
            "already the holder"
        } else {
            "not newer"
        };
        return Ok(
            json!({"kind":if r.reject{"conflict"}else{"ignore"},"why":why,"lease":st.lease}),
        );
    }
    if r.content {
        ensure!(
            !r.token || p.usable(&v["content"]),
            "no usable login in handover"
        );
        p.write(&v["content"], r.token, false)?;
    } else if p.rotates() {
        let current = p.read()?;
        if p.usable(&current) {
            p.write(&current, false, false)?
        }
    }
    let mut next = stamp.lease;
    next.gen = next.gen.max(st.lease.gen);
    st.lease = next;
    let from = s(v, "from");
    if !from.is_empty() && from != me {
        let known_name = st
            .acked
            .get(from)
            .and_then(|a| a["name"].as_str())
            .map(String::from)
            .or_else(|| {
                peers()
                    .ok()
                    .and_then(|seen| name_of(from, &seen).map(String::from))
            });
        if let Some(name) = known_name {
            let a = json!({"name":name,"epoch":st.lease.epoch,"gen":st.lease.gen,"at":now()});
            st.acked.retain(|_, v| v["name"] != name);
            st.acked.insert(from.into(), a);
        }
    }
    let current = p.read()?;
    st.fingerprint(&p, &current);
    p.save(&st)?;
    Ok(json!({"kind":"apply","lease":st.lease}))
}
fn payload(p: &Profile, me: &str, lease: &Lease, c: &V) -> V {
    json!({"v":1,"kind":"copy","from":me,"spec":p.key,"stamp":Stamp{lease:lease.clone(),full:false},"content":p.strip(c)})
}
pub fn export(p: &Profile, me: &str) -> Result<V> {
    let _lock = p.lock()?;
    let st = p.load()?;
    ensure!(
        st.lease.epoch > 0,
        "this machine has no lease for {}",
        p.key
    );
    ensure!(
        !p.outbox().exists(),
        "a handover of {} is in flight from here",
        p.key
    );
    let c = p.read()?;
    ensure!(!c.is_null(), "no {} login in {}", p.key, p.location());
    Ok(payload(p, me, &st.lease, &c))
}
fn ack(p: &Profile, name: &str, id: &str, l: &Lease, error: Option<&str>) -> Result<()> {
    let _lock = p.lock()?;
    let mut st = p.load()?;
    let mut a = json!({"name":name,"epoch":l.epoch,"gen":l.gen,"at":now()});
    if let Some(e) = error {
        if let Some(prev) = st.acked.get(id) {
            for k in ["epoch", "gen"] {
                if a[k] == 0 {
                    a[k] = prev[k].clone()
                }
            }
        }
        a["error"] = json!(redact(e));
        a["errorAt"] = json!(now())
    }
    st.acked.retain(|_, v| v["name"] != name);
    st.acked.insert(id.into(), a);
    p.save(&st)
}
fn push(p: &Profile, me: &str, metas: &Peers, lines: &mut Lines) -> Result<()> {
    for (name, m) in metas {
        if m["id"] == me || m["profiles"][&p.key]["pending"] == true {
            continue;
        }
        if p.kind == "amp" && m["ampOAuth"] != true {
            lines.push(format!(
                "{}: update reflex-keys on {name} before sending Amp sessions",
                p.key
            ));
            continue;
        }
        let id = s(m, "id");
        let other = at(m, p);
        let msg = {
            let _lock = p.lock()?;
            let mut st = p.load()?;
            if p.outbox().exists() || st.lease.epoch == 0 {
                return Ok(());
            }
            let c = p.read()?;
            if c.is_null() {
                return Ok(());
            }
            if st.lease.holder == me && other.epoch < st.lease.epoch && other.gen >= st.lease.gen {
                st.lease.gen = other.gen.checked_add(1).context("generation overflow")?;
                p.save(&st)?
            }
            if (st.lease.epoch, st.lease.gen) > (other.epoch, other.gen) {
                Some(payload(p, me, &st.lease, &c))
            } else {
                None
            }
        };
        let Some(msg) = msg else {
            ack(p, name, id, &other, None)?;
            continue;
        };
        let gen = n(&msg["stamp"], "gen");
        match call(name, &["receive"], Some(msg)) {
            Ok(v) => {
                let lease = serde_json::from_value(v["lease"].clone())?;
                ack(p, name, id, &lease, None)?;
                let verb = match s(&v, "kind") {
                    "apply" => "took",
                    "conflict" => "REFUSED",
                    _ => "kept its own",
                };
                lines.push(format!("{}: {name} {verb} gen {gen}", p.key))
            }
            Err(e) => {
                ack(p, name, id, &other, Some(&e.to_string()))?;
                lines.push(format!("{}: couldn't push to {name}: {e}", p.key))
            }
        }
    }
    Ok(())
}
fn deliver(p: &Profile, me: &str, metas: &Peers, lines: &mut Lines) -> Result<bool> {
    // A crash can leave the outbox committed before the old store was
    // replaced. Both explicit retries and tick must retire it before sending.
    let o = {
        let _lock = p.lock()?;
        let o = read(&p.outbox())?;
        if o.is_null() {
            return Ok(true);
        }
        if p.rotates() {
            let _guard = p.guard()?;
            let c = p.read()?;
            if p.usable(&c) {
                p.write(&c, false, true)?;
            }
        }
        o
    };
    let to = s(&o, "to");
    let Some(name) = name_of(to, metas) else {
        lines.push(format!(
            "{}: the handover to {to} waits: it isn't reachable",
            p.key
        ));
        return Ok(false);
    };
    ensure!(
        p.kind != "amp" || metas[name]["ampOAuth"] == true,
        "Update reflex-keys on {name}"
    );
    let v = json!({"v":1,"kind":"handover","from":me,"spec":p.key,"stamp":o["stamp"],"content":o["content"]});
    match call(name, &["receive"], Some(v)) {
        Ok(res)
            if matches!(s(&res, "kind"), "apply" | "ignore")
                && res["lease"]["holder"] == to
                && res["lease"]["epoch"] == o["stamp"]["epoch"] =>
        {
            {
                let _lock = p.lock()?;
                if read(&p.outbox())? == o {
                    let st = p.load()?;
                    p.save(&st)?;
                    fs::remove_file(p.outbox())?
                }
            }
            ack(
                p,
                name,
                to,
                &serde_json::from_value(res["lease"].clone())?,
                None,
            )?;
            lines.push(format!(
                "{}: handed to {name} (epoch {})",
                p.key, o["stamp"]["epoch"]
            ));
            Ok(true)
        }
        Ok(res) => {
            lines.push(format!(
                "{}: {name} refused the handover: {}",
                p.key,
                s(&res, "why")
            ));
            Ok(false)
        }
        Err(e) => {
            lines.push(format!(
                "{}: the handover to {name} failed, kept to retry: {e}",
                p.key
            ));
            Ok(false)
        }
    }
}
pub fn release(p: &Profile, me: &str, to: &str, lines: &mut Lines) -> Result<()> {
    {
        let _lock = p.lock()?;
        let pending = read(&p.outbox())?;
        if !pending.is_null() {
            ensure!(pending["to"] == to, "a handover of {} is in flight", p.key)
        } else {
            let _guard = p.guard()?;
            let mut st = p.load()?;
            let c = p.read()?;
            let r = st.lease.authority(me, p.usable(&c), false, to);
            ensure!(r.release,"{}: this machine isn't the holder, recipient is unchanged, or there is no usable login to hand over",p.key);
            st.lease.epoch = st.lease.epoch.checked_add(1).context("epoch overflow")?;
            st.lease.holder = to.into();
            let stamp = Stamp {
                lease: st.lease.clone(),
                full: true,
            };
            save(
                &p.outbox(),
                &json!({"to":to,"stamp":stamp,"content":c,"at":now()}),
            )?;
            if p.rotates() {
                p.write(&c, false, true)?
            }
            p.save(&st)?
        }
    }
    deliver(p, me, &survey(me)?, lines)?;
    Ok(())
}
pub fn seed(p: &Profile, me: &str, force: bool, lines: &mut Lines) -> Result<()> {
    ensure!(
        os() == "darwin" || !var("REFLEX_KEYS_ANY_HOLDER").is_empty(),
        "a holder is a Mac for now"
    );
    let metas = survey(me)?;
    {
        let _lock = p.lock()?;
        let mut lease = greatest(p, &metas)?;
        if !force && lease.epoch != 0 {
            bail!(
                "{} is already held by {} at epoch {}: hand it over with hold",
                p.key,
                shown(&lease.holder, me, &peers()?),
                lease.epoch
            )
        }
        let c = p.read()?;
        ensure!(
            p.usable(&c),
            "no usable {} login in {}: sign in here first (reflex profile login {})",
            p.key,
            p.location(),
            p.key
        );
        ensure!(
            !p.outbox().exists() && (force || lease.authority(me, true, false, me).seed),
            "cannot replace a pending handover"
        );
        lease.epoch = lease.epoch.checked_add(1).context("epoch overflow")?;
        lease.gen = lease.gen.checked_add(1).context("generation overflow")?;
        lease.holder = me.into();
        let mut st = if force { p.load()? } else { State::default() };
        st.lease = lease;
        st.fingerprint(p, &c);
        p.save(&st)?;
        lines.push(format!(
            "{}: {} here, epoch {}",
            p.key,
            if force { "taken over" } else { "held" },
            st.lease.epoch
        ));
    }
    push(p, me, &metas, lines)
}
pub fn hold(p: &Profile, me: &str, on: &str, force: bool, lines: &mut Lines) -> Result<()> {
    let metas = survey(me)?;
    let (target, platform) = if matches!(on, "." | "here") {
        (me, os())
    } else {
        let m = metas
            .get(on)
            .with_context(|| format!("can't reach {on}, or it has no reflex-keys"))?;
        ensure!(
            p.kind != "amp" || m["ampOAuth"] == true,
            "Update reflex-keys on {on}"
        );
        (s(m, "id"), s(m, "os").into())
    };
    ensure!(
        platform == "darwin" || !var("REFLEX_KEYS_ANY_HOLDER").is_empty(),
        "{on} isn't a Mac: a holder is a Mac for now"
    );
    let cur = greatest(p, &metas)?;
    ensure!(
        cur.epoch != 0,
        "nobody holds {}: seed it where it's signed in",
        p.key
    );
    if cur.holder == target {
        lines.push(format!(
            "{}: {on} already holds it (epoch {})",
            p.key, cur.epoch
        ));
        return Ok(());
    }
    let current = name_of(&cur.holder, &metas);
    let r = if force {
        ensure!(
            cur.holder != me && current.is_none(),
            "the holder of {} is reachable: hand it over without --force",
            p.key
        );
        if target == me {
            return seed(p, me, true, lines);
        }
        call(on, &["takeover", &p.key], None)?
    } else {
        if cur.holder == me {
            return release(p, me, target, lines);
        }
        let from = current.with_context(|| format!("the holder of {} isn't reachable", p.key))?;
        call(from, &["release", &p.key, "--to", target], None)?
    };
    lines.extend(
        rows(&r, "lines")
            .iter()
            .filter_map(V::as_str)
            .map(String::from),
    );
    Ok(())
}
fn maintain(p: &Profile, me: &str, lines: &mut Lines, fast: bool) -> Result<bool> {
    let _lock = p.lock()?;
    let mut st = p.load()?;
    if p.outbox().exists() {
        return Ok(false);
    }
    let c = p.read()?;
    if st.lease.holder != me {
        if !fast && p.rotates() && p.usable(&c) {
            p.write(&c, false, false)?;
            lines.push(format!(
                "{}: replaced a non-holder login with a placeholder",
                p.key
            ))
        }
        return Ok(false);
    }
    if !p.usable(&c) {
        bail!(
            "the holder's {} has no usable {} login: sign in again here",
            p.location(),
            p.key
        )
    }
    let mut changed = st.fingerprint(p, &c);
    if changed {
        st.lease.gen = st.lease.gen.checked_add(1).context("generation overflow")?;
        lines.push(format!(
            "{}: the login changed here: gen {}",
            p.key, st.lease.gen
        ))
    }
    let refreshed = st
        .extra
        .get("refreshed")
        .and_then(V::as_i64)
        .unwrap_or_default();
    if (!fast || p.kind == "amp" && now().saturating_sub(refreshed) >= 30000)
        && p.due(&c)
        && st.lease.authority(me, true, false, me).refresh
    {
        if changed {
            p.save(&st)?
        }
        let note = p.refresh(&c)?;
        st.extra.insert("refreshNote".into(), json!(note));
        st.extra.insert("refreshed".into(), json!(now()));
        let next = p.read()?;
        if !next.is_null() && st.fingerprint(p, &next) {
            changed = true;
            st.lease.gen = st.lease.gen.checked_add(1).context("generation overflow")?;
            lines.push(format!("{}: refreshed, gen {}", p.key, st.lease.gen))
        } else {
            lines.push(format!("{}: {note}", p.key))
        }
    } else if fast && !changed {
        return Ok(false);
    }
    st.extra.remove("error");
    p.save(&st)?;
    Ok(changed)
}
fn tick_one(p: &Profile, me: &str, metas: &Peers, lines: &mut Lines) -> Result<()> {
    let st = p.load()?;
    if st.lease.epoch == 0 {
        return Ok(());
    }
    if p.outbox().exists() && !deliver(p, me, metas, lines)? {
        return Ok(());
    }
    let best = metas
        .iter()
        .filter(|(_, m)| m["profiles"][&p.key]["pending"] != true)
        .map(|(name, m)| (name, at(m, p)))
        .filter(|(_, l)| (l.epoch, l.gen) > (st.lease.epoch, st.lease.gen))
        .max_by_key(|(_, l)| (l.epoch, l.gen));
    if let Some((name, _)) = best {
        match call(name, &["export", &p.key], None).and_then(|v| {
            ensure!(
                v["spec"] == p.key && v["kind"] == "copy",
                "unexpected exported profile"
            );
            receive(&v, me)
        }) {
            Ok(r) => lines.push(format!(
                "{}: {} gen {} from {name}",
                p.key,
                if r["kind"] == "apply" {
                    "took"
                } else {
                    s(&r, "kind")
                },
                r["lease"]["gen"]
            )),
            Err(e) => lines.push(format!("{}: couldn't take {name}'s copy: {e}", p.key)),
        }
    }
    maintain(p, me, lines, false)?;
    push(p, me, metas, lines)
}
pub fn tick(me: &str, fast: bool, lines: &mut Lines) -> Result<()> {
    let mut metas = if fast { None } else { Some(survey(me)?) };
    for p in known() {
        let result = (|| -> Result<()> {
            if fast {
                if p.load()?.lease.holder == me && maintain(&p, me, lines, true)? {
                    if metas.is_none() {
                        metas = Some(survey(me)?)
                    }
                    push(&p, me, metas.as_ref().unwrap(), lines)?
                }
                Ok(())
            } else {
                tick_one(&p, me, metas.as_ref().unwrap(), lines)
            }
        })();
        if let Err(e) = result {
            lines.push(format!("{}: {e}", p.key));
            if let Ok(_lock) = p.lock() {
                if let Ok(mut st) = p.load() {
                    st.error(&e.to_string());
                    let _ = p.save(&st);
                }
            }
        }
    }
    Ok(())
}
pub fn sync_receiver_acks(me: &str) -> Result<()> {
    let metas = survey(me)?;
    for p in known() {
        let Ok(st) = p.load() else {
            continue;
        };
        if st.lease.epoch == 0 || st.lease.holder == me {
            continue;
        }
        for (name, m) in &metas {
            let id = s(m, "id");
            if id.is_empty() || id == me {
                continue;
            }
            let other = at(m, &p);
            let _ = ack(&p, name, id, &other, None);
        }
    }
    Ok(())
}
pub fn receiver_behind(me: &str) -> Vec<(String, u64, u64)> {
    let mut out = Vec::new();
    for p in known() {
        let Ok(st) = p.load() else {
            continue;
        };
        if st.lease.epoch == 0 || st.lease.holder == me {
            continue;
        }
        let stale = st
            .acked
            .values()
            .any(|a| (n(a, "epoch"), n(a, "gen")) < (st.lease.epoch, st.lease.gen));
        if stale {
            out.push((p.key, st.lease.epoch, st.lease.gen));
        }
    }
    out
}
pub fn status(me: &str) -> Result<Vec<V>> {
    let list = machines();
    let seen = peers()?;
    let mut output = vec![];
    for p in known() {
        let st = p.load()?;
        let mine = st.lease.holder == me;
        let holder = shown(&st.lease.holder, me, &seen);
        let mut warnings: Lines = vec![];
        let (login, c) = match p.read() {
            Ok(c) if c.is_null() => ("none", V::Null),
            Ok(c) => (
                if !p.rotates() || p.usable(&c) {
                    "usable"
                } else {
                    "placeholder"
                },
                c,
            ),
            Err(_) => ("unreadable", V::Null),
        };
        let expires = p.expiry(&c);
        let ends = c["claudeAiOauth"]["refreshTokenExpiresAt"].as_i64();
        if ends.is_some_and(|t| t.saturating_sub(now()) < 432000000) {
            warnings.push(format!(
                "Login ends {}. Sign in again on {holder}.",
                ago(ends)
            ))
        }
        if expires.is_some_and(|t| t < now()) {
            warnings.push("the access token here has expired".into())
        }
        if login == "unreadable" {
            let problem = keychain::problem();
            warnings.push(if problem.is_empty(){format!("login store is unreadable ({})",p.location())}else{format!("Keychain inaccessible here ({problem}) — run `hc server restart` from a GUI session")})
        }
        if mine && p.rotates() && login != "usable" {
            warnings.push("this is the holder but its store has no usable login".into())
        }
        if !mine && p.rotates() && login == "usable" {
            warnings.push("a usable refresh token on a machine that is not the holder".into())
        }
        let (mut current, mut behind) = (Lines::new(), Lines::new());
        for (id, a) in &st.acked {
            let name = s(a, "name");
            let peer = seen.get(name).unwrap_or(&V::Null);
            if id == me
                || list
                    .as_ref()
                    .is_some_and(|xs| !xs.iter().any(|m| m["name"] == name))
                || !peer.is_null() && peer["id"] != *id
            {
                continue;
            }
            if mine
                && matches!(p.kind.as_str(), "claude" | "agy")
                && peer["os"] == "darwin"
                && !s(peer, "keychainError").is_empty()
            {
                behind.push(format!("{name} (Keychain inaccessible)"));
                warnings.push(format!("{name}: Keychain inaccessible in herdr-core ({}) — run `hc server restart` on {name}",s(peer,"keychainError")))
            } else if mine && !s(a, "error").is_empty() {
                behind.push(format!("{name} (push failed)"));
                warnings.push(format!("{name}: push failed ({})", s(a, "error")))
            } else if n(a, "epoch") == st.lease.epoch && n(a, "gen") == st.lease.gen {
                current.push(name.into())
            } else {
                behind.push(format!("{name} (gen {})", n(a, "gen")))
            }
        }
        current.sort();
        behind.sort();
        let pending = read(&p.outbox())?;
        output.push(json!({"profile":p.key,"holder":holder,"holderId":st.lease.holder,"here":if mine{"holder"}else{"receiver"},"epoch":st.lease.epoch,"gen":st.lease.gen,"login":login,"where":p.location(),"expires":expires,"loginEnds":ends,"refreshed":st.extra.get("refreshed"),"current":current,"behind":behind,"pendingHandover":(!pending.is_null()).then(||shown(s(&pending,"to"),me,&seen)),"error":st.extra.get("error"),"warnings":warnings}));
    }
    Ok(output)
}
pub fn show_status(xs: &[V]) {
    if xs.is_empty() {
        println!("no profiles held or received here (reflex-keys seed SPEC on the Mac where it is signed in)")
    }
    for x in xs {
        println!(
            "{}: held by {}, epoch {}, gen {}; here: {}, login {} ({})",
            s(x, "profile"),
            s(x, "holder"),
            x["epoch"],
            x["gen"],
            s(x, "here"),
            s(x, "login"),
            s(x, "where")
        );
        print!("  access token ends {}", ago(x["expires"].as_i64()));
        for (k, title) in [("loginEnds", "the login ends"), ("refreshed", "refreshed")] {
            if let Some(t) = x[k].as_i64() {
                print!("; {title} {}", ago(Some(t)))
            }
        }
        println!();
        if x["here"] == "holder" {
            for k in ["current", "behind"] {
                let names = rows(x, k)
                    .iter()
                    .filter_map(V::as_str)
                    .collect::<Vec<_>>()
                    .join(", ");
                if k == "current" || !names.is_empty() {
                    println!("  {k}: {}", or(&names, "-"))
                }
            }
        }
        if let Some(v) = x["pendingHandover"].as_str() {
            println!("  handover to {v} in flight")
        }
        if let Some(v) = x["error"].as_str() {
            println!("  error: {v}")
        }
        for w in rows(x, "warnings").iter().filter_map(V::as_str) {
            println!("  warning: {w}")
        }
    }
}
