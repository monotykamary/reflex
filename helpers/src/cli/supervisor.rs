//! App-scoped supervisor. The clock and policy live here. The desktop owns
//! observations and performs UI effects over a private pipe.
use super::{dir, machine, self_id, timing::*};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::PathBuf,
    process::Stdio,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
mod policy;
use policy::*;

macro_rules! wire {
    ($($name:ident { $($field:ident : $ty:ty,)* })*) => {$(
        #[allow(non_snake_case)]
        #[derive(Clone,Debug,Default,Deserialize,Serialize,PartialEq)]
        struct $name { $($field:$ty,)* }
    )*}
}
include!("supervisor/wire.rs");

#[derive(Deserialize)]
struct Inventory {
    up: u64,
    agents: Vec<MachineSession>,
}

impl MachineSession {
    fn same(&self, other: &Self) -> bool {
        self.kind == other.kind
            && crate::identity::profile(self.profile.as_deref().unwrap_or_default())
                == crate::identity::profile(other.profile.as_deref().unwrap_or_default())
            && crate::identity::same(&self.session, &other.session)
    }
}
fn missing(want: Vec<MachineSession>, live: Option<&Inventory>) -> Vec<MachineSession> {
    let mut out: Vec<MachineSession> = vec![];
    for r in want {
        if Replay::run(&ReplayInput {
            verified: live.is_some(),
            eligible: !r.session.is_empty() && crate::capabilities::MOVE.contains(&r.kind.as_str()),
            live: live.is_some_and(|v| v.agents.iter().any(|a| a.same(&r))),
            duplicate: out.iter().any(|a| a.same(&r)),
        })
        .launch
        {
            out.push(r)
        }
    }
    out
}

#[derive(Default)]
struct Machine {
    info: MachineSample,
    seen: Vec<MachineAgent>,
    down: Option<String>,
    manual: bool,
    grace: Option<u64>,
    error: Option<u64>,
    active: Option<bool>,
    quiet: Option<u64>,
    renewed: Option<u64>,
    probed: Option<u64>,
    asked: Option<u64>,
    lapsed: Option<u64>,
    recorded: Option<u64>,
    retry: Option<u64>,
    held: Option<(u64, Vec<String>)>,
    preparing: Option<&'static str>,
    pending: BTreeMap<&'static str, i64>,
    holding: Vec<String>,
    restore_at: Option<u64>,
    attempts: u8,
    announce: bool,
    replay: bool,
    lapse_after_probe: bool,
}

#[derive(Default)]
struct Action {
    ui: MachineEffect,
    args: Option<Vec<String>>,
    timeout: u64,
}
impl std::ops::Deref for Action {
    type Target = MachineEffect;
    fn deref(&self) -> &MachineEffect {
        &self.ui
    }
}
impl std::ops::DerefMut for Action {
    fn deref_mut(&mut self) -> &mut MachineEffect {
        &mut self.ui
    }
}
#[derive(Default)]
struct Bus {
    seq: i64,
    now: u64,
    effects: Vec<Action>,
    sessions: PathBuf,
    holder: Option<String>,
}
impl Bus {
    fn emit(&mut self, m: &str, kind: &str, value: Option<&str>) -> &mut Action {
        self.effects.push(Action {
            ui: MachineEffect {
                name: m.into(),
                kind: kind.into(),
                value: value.map(String::from),
                ..Default::default()
            },
            ..Default::default()
        });
        self.effects.last_mut().unwrap()
    }
    fn file(&self, m: &str) -> PathBuf {
        self.sessions.join(format!("{m}.json"))
    }
    fn save(&self, m: &str, agents: &[MachineSession]) -> Result<()> {
        let data = serde_json::to_vec(agents)?;
        if fs::read(self.file(m)).ok().as_ref() == Some(&data) {
            return Ok(());
        }
        fs::create_dir_all(&self.sessions)?;
        let mut f = tempfile::NamedTempFile::new_in(&self.sessions)?;
        f.write_all(&data)?;
        f.persist(self.file(m))?;
        Ok(())
    }
}
fn due(now: u64, last: Option<u64>, interval: u64) -> bool {
    last.is_none_or(|t| now.saturating_sub(t) >= interval)
}
impl Machine {
    fn local_expiry(&self) -> bool {
        self.info.gcp || self.info.instabox
    }
    fn ttl(&self) -> u64 {
        if self.info.gcp {
            if self.info.name.starts_with("lane-") {
                LANE_IDLE
            } else {
                GCP_IDLE
            }
        } else if self.info.instabox {
            machine::ttl(&self.info.name)
        } else {
            BOAT_IDLE
        }
    }
    fn renewing(&self, now: u64) -> bool {
        due(now, self.renewed, HOLD_REFRESH.min(self.ttl() / 3))
    }
    fn busy(&self) -> bool {
        self.restore_at.is_some()
            || [
                "prepare", "resume", "pause", "off", "lapse", "inspect", "restore",
            ]
            .iter()
            .any(|k| self.pending.contains_key(k))
    }
    fn event(&self, b: &mut Bus, kind: &str, value: Option<&str>) {
        b.emit(&self.info.name, kind, value);
    }
    fn request(&mut self, b: &mut Bus, job: &'static str, extra: Vec<String>) {
        if self.pending.contains_key(job) {
            return;
        }
        b.seq += 1;
        self.pending.insert(job, b.seq);
        let token = b.seq;
        let verb = match job {
            "inspect" | "record" => "sessions",
            _ => job,
        };
        let mut args = vec!["machine".to_string(), verb.into(), self.info.name.clone()];
        args.extend(extra);
        let e = b.emit(&self.info.name, "run", None);
        e.args = Some(args);
        e.token = Some(token);
        e.timeout = match job {
            "resume" => 2400,
            "off" | "pause" => 600,
            "state" => 30,
            _ => 60,
        };
    }
    fn extend(&mut self, b: &mut Bus) {
        self.lapse_after_probe = false;
        if self.pending.contains_key("lapse") {
            return;
        }
        self.request(b, "extend", vec![self.ttl().to_string()]);
    }
    fn power(&mut self, b: &mut Bus, job: &'static str) {
        if self.busy() {
            return;
        }
        self.pending.clear();
        self.lapse_after_probe = false;
        if job != "resume" {
            b.seq += 1;
            let token = b.seq;
            self.pending.insert("prepare", token);
            self.preparing = Some(job);
            b.emit(&self.info.name, job, None).token = Some(token);
            return;
        }
        self.event(b, "resuming", None);
        self.execute_power(b, job)
    }
    fn execute_power(&mut self, b: &mut Bus, job: &'static str) {
        let args = match job {
            "resume" => self.info.resumeArgs.clone(),
            "lapse" => vec![self.ttl().to_string()],
            _ => vec![],
        };
        self.request(b, job, args)
    }
    fn down(&mut self, b: &mut Bus, why: &str, manual: bool, local: bool) {
        self.down = Some(why.into());
        self.manual = manual;
        self.grace = local.then_some(b.now);
        self.active = None;
        self.held = None;
        self.pending.clear();
        self.quiet = None;
        self.event(b, if manual { "manual" } else { "down" }, Some(why));
        if !local && (self.info.owner || !self.info.ownerAround) {
            self.event(b, "notice", self.seen.first().map(|a| a.pane.as_str()));
        }
    }
    fn connected(&mut self, b: &mut Bus, replay: bool, delay: u64) {
        self.down = None;
        self.manual = false;
        self.grace = None;
        self.error = None;
        self.active = None;
        self.renewed = Some(b.now);
        self.recorded = Some(b.now);
        self.event(b, "connected", None);
        self.announce = delay == 8;
        if !self.announce {
            self.event(b, "back", None)
        }
        self.replay = replay;
        self.attempts = 0;
        self.restore_at = Some(b.now + delay);
    }
    fn wanted(&self, b: &Bus) -> Vec<MachineSession> {
        let mut want: Vec<MachineSession> = fs::read(b.file(&self.info.name))
            .ok()
            .and_then(|d| serde_json::from_slice(&d).ok())
            .unwrap_or_default();
        if want.is_empty() {
            want = self.seen.iter().map(|a| a.run.clone()).collect()
        }
        want
    }
    fn restore(&mut self, b: &mut Bus) {
        if self.restore_at.is_none_or(|at| at > b.now) {
            return;
        }
        self.restore_at = None;
        if self.announce {
            self.event(b, "back", None);
            self.announce = false
        }
        if self.replay && !self.wanted(b).is_empty() {
            self.attempts += 1;
            self.request(b, "inspect", vec![]);
        } else {
            self.event(b, "finished", None)
        }
    }
    fn inspect(&mut self, b: &mut Bus, inventory: Option<Inventory>) {
        if inventory.is_none() && self.attempts < 4 {
            self.restore_at = Some(b.now + 5);
            return;
        }
        let want = self.wanted(b);
        let sessions = missing(want, inventory.as_ref());
        if sessions.is_empty() {
            self.event(b, "finished", None);
            return;
        }
        b.seq += 1;
        let token = b.seq;
        self.pending.insert("restore", token);
        let e = b.emit(&self.info.name, "restore", None);
        e.token = Some(token);
        e.sessions = Some(sessions);
    }
    fn cancel_idle_pause(&mut self, b: &mut Bus) {
        if self.preparing == Some("lapse") {
            self.preparing = None;
            self.pending.remove("prepare");
            self.event(b, "unpause", None);
        }
    }
    fn tick(&mut self, b: &mut Bus) {
        let now = b.now;
        let up = self.info.state == "connected";
        let local_exp = self.local_expiry();
        if !up {
            self.grace = None
        }
        let active = self.info.agents.iter().any(|a| {
            Active::run(&ActiveInput {
                local_expiry: local_exp,
                working: matches!(a.status.as_str(), "working" | "busy"),
                blocked: a.status == "blocked",
            })
            .active
        });
        if active || !up {
            self.cancel_idle_pause(b)
        }
        if self.busy() {
            return;
        }
        let hold = Hold::run(&HoldInput {
            open: !local_exp && !self.info.panes.is_empty(),
            down: self.down.is_some(),
            manual: self.manual,
            resuming: self.busy(),
            retry: due(now, self.retry, AUTO_RESUME),
            up,
            due: due(now, self.renewed, HOLD_REFRESH),
        });
        if let Some(why) = self.down.as_deref() {
            let plan = Recovery::run(&RecoveryInput {
                connected: up,
                grace: !due(now, self.grace, SLEEP_GRACE),
                resuming: self.busy(),
                owner: self.info.owner,
                suspended: why == "suspended",
            });
            if plan.restored {
                self.connected(b, plan.replay, 0)
            } else if hold.wake && !up {
                self.retry = Some(now);
                self.power(b, "resume")
            }
            return;
        }
        if !up {
            self.pending.remove("busy");
            if self.info.state != "connecting" && due(now, self.asked, 60) {
                self.asked = Some(now);
                self.request(b, "state", vec![]);
            }
            return;
        }
        self.pending.remove("state");
        self.error = None;
        if !self.info.agents.is_empty() {
            self.seen = self.info.agents.clone()
        }
        let probe_interval = if self.info.gcp {
            GCP_PROBE
        } else if self.info.instabox {
            INSTABOX_PROBE
        } else {
            BOAT_PROBE
        };
        let plan = Tick::run(&TickInput {
            local_expiry: local_exp,
            active,
            previous: self.active == Some(true),
            first: self.active.is_none(),
            due: self.renewing(now),
            probeDue: due(now, self.probed, probe_interval),
            lapseDue: due(now, self.lapsed, LAPSE_INTERVAL),
        });
        self.active = Some(active);
        if active {
            self.quiet = None;
            self.lapse_after_probe = false
        } else if plan.resetIdle || self.quiet.is_none() {
            self.quiet = Some(now)
        }
        if plan.extend || hold.extend {
            self.extend(b)
        }
        if !local_exp
            && self.held.as_ref().is_none_or(|(at, panes)| {
                panes != &self.info.panes
                    || (!panes.is_empty() && due(now, Some(*at), HOLD_REFRESH))
            })
            && !self.pending.contains_key("hold")
        {
            if let Some(id) = b.holder.clone() {
                self.holding = self.info.panes.clone();
                let mut args = vec![id];
                args.extend(self.holding.clone());
                self.request(b, "hold", args)
            }
        }
        if plan.probe {
            self.probed = Some(now);
            self.request(b, "busy", vec![])
        }
        if plan.lapse && !self.pending.contains_key("extend") {
            if self.pending.contains_key("busy") {
                self.lapse_after_probe = true
            } else {
                self.lapse(b);
                return;
            }
        }
        if due(now, self.recorded, 120) {
            self.recorded = Some(now);
            self.request(b, "record", vec![])
        }
    }
    fn lapse(&mut self, b: &mut Bus) {
        self.lapsed = Some(b.now);
        self.power(b, "lapse")
    }

    fn reply(&mut self, b: &mut Bus, input: &MachineInput) {
        let Some(job) = self
            .pending
            .iter()
            .find_map(|(&job, &id)| (Some(id) == input.token).then_some(job))
        else {
            return;
        };
        self.pending.remove(job);
        let value = input.value.as_deref().unwrap_or_default().trim();
        let error = input.error.as_deref();
        let now = b.now;
        match job {
            "extend" => {
                if error.is_none() {
                    self.renewed = Some(now)
                } else {
                    self.renewed = None;
                    self.active = Some(true)
                }
            }
            "hold" => {
                if error.is_none() {
                    self.held = Some((now, self.holding.clone()))
                }
            }
            "state" if error.is_none() => {
                if value != "error" {
                    self.error = None
                }
                let expired = value == "error"
                    && now.saturating_sub(*self.error.get_or_insert(now)) >= ERROR_GRACE;
                let loss = Loss::run(&LossInput {
                    disconnected: !matches!(self.info.state.as_str(), "connected" | "connecting"),
                    stopped: matches!(value, "stopped" | "stopping" | "archived" | "suspended"),
                    error: value == "error",
                    expired,
                });
                if loss.down {
                    self.down(b, value, false, false)
                }
            }
            "busy" if self.active == Some(false) && self.down.is_none() => {
                let mut lines = value.lines();
                let limit = if self.info.gcp {
                    GCP_BACKGROUND
                } else if self.info.instabox {
                    INSTABOX_BACKGROUND
                } else {
                    BOAT_BACKGROUND
                };
                let busy = lines.next().is_some_and(|l| l != "none");
                let background = Background::run(&BackgroundInput {
                    busy,
                    unanswered: error.is_some(),
                    cpu: lines.next().is_some_and(|l| l.starts_with("cpu:")),
                    within: !due(now, self.quiet, limit),
                    due: self.renewing(now),
                });
                if background.extend {
                    self.extend(b)
                } else if self.lapse_after_probe
                    && !self.pending.contains_key("extend")
                    && error.is_none()
                    && (!busy || background.capped)
                {
                    self.lapse(b)
                }
                self.lapse_after_probe = false;
            }
            "lapse" => {
                if error.is_none() && matches!(value, "paused" | "stopped") {
                    self.down(
                        b,
                        if value == "paused" {
                            "suspended"
                        } else {
                            "stopped"
                        },
                        false,
                        true,
                    )
                } else {
                    self.event(b, "unpause", None)
                }
            }
            "pause" | "off" | "resume" if error.is_some() => self.event(b, "failed", error),
            "pause" | "off" => self.down(
                b,
                if value == "paused" {
                    "suspended"
                } else {
                    "stopped"
                },
                true,
                true,
            ),
            "resume" => {
                let retained = self.info.instabox
                    && !matches!(self.down.as_deref(), Some("stopped" | "error" | "archived"));
                self.connected(b, self.info.owner, if retained { 3 } else { 8 })
            }
            "record" | "inspect" => {
                let inventory = error
                    .is_none()
                    .then(|| serde_json::from_str::<Inventory>(value).ok())
                    .flatten();
                if job == "inspect" {
                    self.inspect(b, inventory)
                } else if let Some(i) = inventory.filter(|i| i.up >= 600) {
                    if let Err(e) = b.save(&self.info.name, &i.agents) {
                        eprintln!("session checkpoint failed: {e}")
                    }
                }
            }
            "restore" => self.event(b, "finished", error),
            _ => {}
        }
    }
}
#[derive(Default)]
struct Supervisor {
    machines: BTreeMap<String, Machine>,
    bus: Bus,
    next: u64,
}
impl Supervisor {
    fn handle(&mut self, input: MachineInput) {
        let b = &mut self.bus;
        let kind = input.kind.as_str();
        if kind == "wake" {
            self.next = 0;
            for m in self.machines.values_mut() {
                m.lapsed = None
            }
            return;
        }
        let samples = input.samples.as_deref().unwrap_or_default();
        if kind == "snapshot" {
            self.machines.retain(|name, m| {
                if m.busy() || samples.iter().any(|s| &s.name == name) {
                    return true;
                }
                if m.down.is_some() {
                    m.event(b, "removed", None)
                }
                false
            });
        }
        for s in samples {
            if !machine::valid(&s.name) {
                continue;
            }
            let m = self.machines.entry(s.name.clone()).or_default();
            m.info = s.clone();
            if kind == "snapshot" {
                m.tick(b)
            }
        }
        let Some(name) = &input.name else { return };
        let Some(m) = self.machines.get_mut(name) else {
            if matches!(kind, "resume" | "pause" | "off") {
                b.emit(name, "failed", Some("Unknown machine"));
            }
            return;
        };
        if matches!(kind, "activity" | "resume" | "pause" | "off") {
            m.cancel_idle_pause(b)
        }
        match kind {
            "down" | "manual" => {
                m.manual = kind == "manual";
                m.down = input.value;
                m.grace = Some(b.now)
            }
            "forget" => m.seen.retain(|a| Some(&a.pane) != input.value.as_ref()),
            "resume" if m.pending.contains_key("resume") => {}
            "resume" if m.busy() => m.event(b, "rejected", Some("Machine is changing power state")),
            "resume" => m.power(b, "resume"),
            "pause" | "off" if !m.busy() && m.down.is_none() => {
                if !m.info.agents.is_empty() {
                    m.seen = m.info.agents.clone()
                }
                m.power(b, if kind == "pause" { "pause" } else { "off" })
            }
            "activity" if m.local_expiry() && m.down.is_none() && !m.busy() => {
                m.quiet = Some(b.now);
                m.lapse_after_probe = false;
                if m.renewing(b.now) {
                    m.extend(b)
                }
            }
            "ready"
                if input.token.is_some() && input.token.as_ref() == m.pending.get("prepare") =>
            {
                m.pending.remove("prepare");
                if let Some(job) = m.preparing.take() {
                    m.execute_power(b, job)
                }
            }
            "reply" => m.reply(b, &input),
            _ => {}
        }
    }
    fn step(&mut self, now: u64, input: Option<MachineInput>) -> Vec<Action> {
        self.bus.now = now;
        if let Some(input) = input {
            self.handle(input)
        }
        if now >= self.next {
            self.next = now + 30;
            self.bus.emit("", "sample", None);
        }
        for m in self.machines.values_mut() {
            m.restore(&mut self.bus)
        }
        std::mem::take(&mut self.bus.effects)
    }
}

// A CLI child has no access to the bridge pipes. Drain both streams together
// and reap the child on timeout or when the app closes its input.
async fn execute(action: Action) -> MachineInput {
    let mut reply = MachineInput {
        kind: "reply".into(),
        name: Some(action.name.clone()),
        token: action.token,
        ..Default::default()
    };
    let result: Result<String> = async {
        let mut cmd = tokio::process::Command::new(std::env::current_exe()?);
        cmd.arg("cli")
            .args(action.args.unwrap())
            .stdin(Stdio::null())
            .kill_on_drop(true);
        let output = tokio::time::timeout(Duration::from_secs(action.timeout), cmd.output())
            .await
            .map_err(|_| anyhow::anyhow!("Machine command timed out"))??;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            anyhow::bail!(
                "{}",
                stderr
                    .lines()
                    .rev()
                    .find(|l| !l.is_empty())
                    .unwrap_or("Machine command failed")
                    .trim_start_matches("reflex: ")
            )
        }
        Ok(String::from_utf8(output.stdout)?.trim().to_owned())
    }
    .await;
    match result {
        Ok(value) => reply.value = Some(value),
        Err(e) => reply.error = Some(e.to_string()),
    }
    reply
}
pub(crate) fn serve() -> Result<()> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(run())
}
async fn run() -> Result<()> {
    use tokio::io::AsyncBufReadExt;
    let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
    let mut jobs = tokio::task::JoinSet::new();
    let mut supervisor = Supervisor::default();
    supervisor.bus.sessions = dir().join("sessions");
    supervisor.bus.holder = self_id().ok().filter(|s| !s.is_empty());
    let mut input = None;
    let mut out = io::stdout().lock();
    loop {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        for action in supervisor.step(now, input) {
            if action.args.is_some() {
                jobs.spawn(execute(action));
                continue;
            }
            serde_json::to_writer(&mut out, &action.ui)?;
            writeln!(out)?;
        }
        out.flush()?;
        let next = supervisor
            .machines
            .values()
            .filter_map(|m| m.restore_at)
            .fold(supervisor.next, u64::min);
        input = tokio::select! {
            line=lines.next_line()=>match line?{Some(line)=>Some(serde_json::from_str(&line)?),None=>break},
            Some(result)=jobs.join_next(),if !jobs.is_empty()=>Some(result?),
            _=tokio::time::sleep(Duration::from_secs(next.saturating_sub(now)))=>None
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
