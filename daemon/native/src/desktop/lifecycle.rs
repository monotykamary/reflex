// One machine per launch generation. The entry lock serializes child ownership.
// The shorter synchronous lock also admits viewer joins and leaves from Drop.
use gdp_wired_macros::{gdp_rule, GdpChoice};
use serde::{Deserialize, Serialize};
use std::{
    net::SocketAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, GdpChoice)]
pub(super) enum Phase {
    Stopped,
    Starting,
    Running,
    Backoff,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, GdpChoice)]
pub(super) enum Event {
    Launch,
    Healthy,
    Touch,
    Join,
    Leave,
    Tick,
    Exit,
    Stop,
    Reset,
}

gdp_rule! {
    pub rule Sidecar {
        inputs { event: Event, credential: Bool, bound_local: Bool }
        state {
            phase: Phase = Phase::Stopped, viewers: Nat = 0, idle: Nat = 0,
            crashes: Nat = 0, secret: Bool = false, loopback: Bool = false
        }
        flags {
            running = phase == Phase::Running;
            launch = event == Event::Launch && phase == Phase::Stopped && credential && bound_local;
            healthy = event == Event::Healthy && phase == Phase::Starting;
            join = event == Event::Join && running;
            leave = event == Event::Leave && running && viewers > 0;
            tick = event == Event::Tick && running && viewers == 0;
            expired = tick && idle >= 4;
            stop = event == Event::Stop || expired || (event == Event::Reset && phase == Phase::Backoff);
            // A setup error (before binding a socket) counts as a failed attempt too.
            failed = event == Event::Exit && phase != Phase::Backoff;
            clear = stop || failed;
        }
        step {
            phase = if stop { Phase::Stopped } else if failed && crashes >= 3 { Phase::Backoff }
                    else if failed { Phase::Stopped } else if launch { Phase::Starting }
                    else if healthy { Phase::Running } else { phase };
            viewers = if clear { 0 } else if join { viewers + 1 }
                      else if leave { viewers - 1 } else { viewers };
            idle = if clear || launch || healthy || join || leave || event == Event::Touch || viewers > 0 { 0 }
                   else if tick { idle + 1 } else { idle };
            crashes = if stop || healthy { 0 } else if failed { crashes + 1 } else { crashes };
            secret = !clear && (secret || (launch && credential));
            loopback = !clear && (loopback || (launch && bound_local));
        }
        law secured("active sidecars hold a secret and bind only on loopback") {
            (phase == Phase::Starting || phase == Phase::Running) => (secret && loopback)
        }
        law cleared("inactive sidecars have no live secret or viewers") {
            (phase == Phase::Stopped || phase == Phase::Backoff) => (!secret && viewers == 0)
        }
        law bounded("the fourth consecutive failure enters backoff") {
            crashes <= 4 && (crashes >= 4 => phase == Phase::Backoff)
        }
        law limited("idle minutes stay below the shutdown threshold") { idle < 5 }
        step_law visible("active viewers prevent an idle shutdown") {
            when { event == Event::Tick && phase == Phase::Running && viewers > 0 }
            then { after.phase == Phase::Running && after.idle == 0 }
        }
        step_law timeout("the fifth unobserved minute stops the desktop") {
            when { event == Event::Tick && phase == Phase::Running && viewers == 0 && idle >= 4 }
            then { after.phase == Phase::Stopped && !after.secret && after.viewers == 0 }
        }
        step_law stopped("explicit stop always clears ownership") {
            when { event == Event::Stop }
            then { after.phase == Phase::Stopped && !after.secret && after.viewers == 0 && after.crashes == 0 }
        }
        step_law blocked("backoff denies launches until explicit reset or stop") {
            when { phase == Phase::Backoff && event != Event::Reset && event != Event::Stop }
            then { after.phase == Phase::Backoff }
        }
    }
}

const MINUTE: Duration = Duration::from_secs(60);
struct Clock {
    machine: Sidecar,
    credential: Option<String>,
    last: Instant,
    last_leave: Option<Instant>,
}
impl Default for Clock {
    fn default() -> Self {
        Self {
            machine: Sidecar::new(SidecarParams {}).unwrap(),
            credential: None,
            last: Instant::now(),
            last_leave: None,
        }
    }
}
impl Clock {
    fn apply(&mut self, event: Event, credential: bool, bound_local: bool) -> Phase {
        self.machine
            .step(SidecarInput {
                event,
                credential,
                bound_local,
            })
            .expect("bounded desktop transition");
        if !self.machine.state().secret {
            self.credential = None;
        }
        self.machine.state().phase
    }
    fn poll(&mut self, at: Instant) -> Phase {
        if self.machine.state().viewers > 0 {
            self.last = at;
        }
        while self.machine.state().phase == Phase::Running
            && at.saturating_duration_since(self.last) >= MINUTE
        {
            self.last += MINUTE;
            self.apply(Event::Tick, false, false);
        }
        self.machine.state().phase
    }
}
#[derive(Default)]
pub(super) struct Lifecycle(Mutex<Clock>);
impl Lifecycle {
    // Old websocket guards can only reach a retired machine after a restart.
    pub fn retire(&self) -> Self {
        Self(Mutex::new(std::mem::take(&mut *self.0.lock().unwrap())))
    }
    pub fn begin(&self, address: SocketAddr, secret: &str) -> bool {
        let mut c = self.0.lock().unwrap();
        if c.machine.state().phase != Phase::Stopped {
            return false;
        }
        c.apply(
            Event::Launch,
            !secret.is_empty(),
            address.ip().is_loopback() && address.port() != 0,
        );
        if c.machine.state().phase != Phase::Starting {
            return false;
        }
        c.credential = Some(secret.to_owned());
        true
    }
    pub fn access(&self) -> (bool, bool, bool) {
        let c = self.0.lock().unwrap();
        let state = c.machine.state();
        (
            state.phase == Phase::Running,
            c.credential.is_some(),
            state.loopback,
        )
    }
    pub fn credential(&self) -> Option<String> {
        let c = self.0.lock().unwrap();
        if c.machine.state().phase != Phase::Running {
            return None;
        }
        c.credential.clone()
    }
    pub fn event(&self, event: Event) -> Phase {
        let mut c = self.0.lock().unwrap();
        c.last = Instant::now();
        match event {
            Event::Healthy => c.last_leave = None,
            Event::Leave => c.last_leave = Some(c.last),
            _ => {}
        }
        c.apply(event, false, false)
    }
    pub fn poll(&self) -> Phase {
        self.0.lock().unwrap().poll(Instant::now())
    }
    // Serialize the final viewer check with Join. Requests for stats and
    // static assets must not hold a laptop in mirror mode after disconnect.
    pub fn expire_temporary_viewer(&self, started: Instant, now: Instant) -> bool {
        let mut c = self.0.lock().unwrap();
        let state = c.machine.state();
        if state.phase != Phase::Running || state.viewers != 0 {
            return false;
        }
        let (since, seconds) = c.last_leave.map_or((started, 30), |last| (last, 5));
        if now.saturating_duration_since(since) < Duration::from_secs(seconds) {
            return false;
        }
        c.apply(Event::Stop, false, false);
        true
    }
    pub fn phase(&self) -> Phase {
        self.0.lock().unwrap().machine.state().phase
    }
    pub fn viewers(&self) -> u64 {
        self.0.lock().unwrap().machine.state().viewers
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proofs() {
        let mut m = Sidecar::machine();
        let laws = Sidecar::laws();
        let steps = Sidecar::step_laws();
        let v = gdp_wired::prove_steps(&m, &laws, &steps);
        assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
        // The invariant must reject a broken launch that forgets its secret.
        m.step
            .state
            .as_mut()
            .unwrap()
            .insert("secret".into(), gdp_wired_ir::E::Const { value: 0 });
        assert!(!gdp_wired::prove_steps(&m, &laws, &steps).proven);
    }
    #[test]
    fn idle_and_viewer_generation() {
        let session = Lifecycle::default();
        let addr = "127.0.0.1:4567".parse().unwrap();
        assert!(!session.begin(addr, ""));
        assert!(!session.begin("0.0.0.0:4567".parse().unwrap(), "test"));
        assert!(session.begin(addr, "test"));
        assert_eq!(session.event(Event::Healthy), Phase::Running);
        assert_eq!(session.credential().as_deref(), Some("test"));
        session.event(Event::Join);
        {
            let mut c = session.0.lock().unwrap();
            let t = c.last;
            assert_eq!(c.poll(t + MINUTE * 8), Phase::Running);
        }
        session.event(Event::Leave);
        {
            let mut c = session.0.lock().unwrap();
            let t = c.last;
            assert_eq!(
                c.poll(t + MINUTE * 5 - Duration::from_millis(1)),
                Phase::Running
            );
            assert_eq!(c.poll(t + MINUTE * 5), Phase::Stopped);
        }
        let next = session.retire();
        assert_eq!(next.access(), (false, false, false));
        assert!(next.begin(addr, "new"));
        next.event(Event::Healthy);
        next.event(Event::Join);
        session.event(Event::Leave);
        assert_eq!(next.viewers(), 1);
        assert_eq!(next.event(Event::Stop), Phase::Stopped);
        assert_eq!(next.access(), (false, false, false));
        assert_eq!(next.viewers(), 0);
    }
    #[test]
    fn temporary_mirror_releases_after_last_viewer_or_abandoned_start() {
        let life = Lifecycle::default();
        let addr = "127.0.0.1:4567".parse().unwrap();
        let start = Instant::now();
        assert!(life.begin(addr, "first"));
        life.event(Event::Healthy);
        assert!(!life.expire_temporary_viewer(start, start + Duration::from_secs(29)));
        assert!(life.expire_temporary_viewer(start, start + Duration::from_secs(30)));
        assert!(life.begin(addr, "next"));
        life.event(Event::Healthy);
        life.event(Event::Join);
        life.event(Event::Join);
        life.event(Event::Leave);
        assert!(!life.expire_temporary_viewer(start, start + MINUTE));
        life.event(Event::Leave);
        assert!(!life.expire_temporary_viewer(start, start + Duration::from_secs(4)));
        life.event(Event::Join);
        assert!(!life.expire_temporary_viewer(start, start + MINUTE));
        life.event(Event::Leave);
        life.event(Event::Touch);
        let left = life.0.lock().unwrap().last_leave.unwrap();
        assert!(life.expire_temporary_viewer(start, left + Duration::from_secs(5)));
        assert_eq!(life.event(Event::Join), Phase::Stopped);
        assert_eq!(life.access(), (false, false, false));
    }
    #[test]
    fn backoff_and_healthy_reset() {
        let s = Lifecycle::default();
        let addr = "127.0.0.1:80".parse().unwrap();
        for _ in 0..3 {
            assert!(s.begin(addr, "test"));
            assert_eq!(s.event(Event::Exit), Phase::Stopped);
        }
        assert!(s.begin(addr, "test"));
        s.event(Event::Healthy);
        for _ in 0..3 {
            assert_eq!(s.event(Event::Exit), Phase::Stopped);
            assert!(s.begin(addr, "test"));
        }
        assert_eq!(s.event(Event::Exit), Phase::Backoff);
        assert!(!s.begin(addr, "test"));
        assert_eq!(s.event(Event::Reset), Phase::Stopped);
        assert!(s.begin(addr, "test"));
    }
}
