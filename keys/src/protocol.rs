// Global view of the normal handover protocol. Machine IDs are arbitrary naturals.
// A forced, fresh sign-in starts a separate lineage and is outside this guarantee.
// The owner register witnesses uniqueness without bounding the number of machines.
use gdp_wired_macros::gdp_rule;
gdp_rule! {
    pub rule Holder {
        // Operations 0..=4 are seed, refresh, push, release and deliver.
        inputs { op: Nat, m: Nat, to: Nat }
        state { top: Nat = 0, epoch: Nat = 0, flight: Nat = 0, dest: Nat = 0, sent: Nat = 0, version: Nat = 0, owner: Nat = 0 }
        // For each machine, track epoch, generation, holder and usable token.
        maps { e: Map<Nat, Nat> = 0, g: Map<Nat, Nat> = 0, r: Map<Nat, Nat> = 0, f: Map<Nat, Nat> = 0 }
        flags {
            seed = op == 0 && epoch == 0;
            refresh = op == 1 && f[m] == 1;
            push = op == 2 && m != to && !(flight == 1 && e[m] == version)
                && e[m] >= e[to] && (e[m] > e[to] || (g[m] > g[to] && r[to] == 0));
            release = op == 3 && r[m] == 1 && f[m] == 1 && flight == 0 && m != to;
            deliver = op == 4 && flight == 1;
        }
        step {
            top = if seed { 1 } else if refresh { g[m] + 1 } else { top };
            epoch = if seed || release { epoch + 1 } else { epoch };
            owner = if seed { m } else if deliver { dest } else { owner };
            flight = if release { 1 } else if deliver { 0 } else { flight };
            dest = if release { to } else { dest };
            sent = if release { g[m] } else { sent };
            version = if release { epoch + 1 } else { version };
            e[if deliver { dest } else if push { to } else { m }] =
                if seed || release { epoch + 1 } else if deliver { version } else { e[m] };
            g[if deliver { dest } else if push { to } else { m }] =
                if seed { 1 } else if refresh { g[m] + 1 } else if push { max(g[m], g[to]) } else if deliver { sent } else { g[m] };
            r[if deliver { dest } else if push { to } else { m }] =
                if seed || deliver { 1 } else if release || push { 0 } else { r[m] };
            f[if deliver { dest } else if push { to } else { m }] =
                if seed || deliver { 1 } else if release || push { 0 } else { f[m] };
        }
        law one("at most one handover in flight") {
            flight <= 1
        }
        law token("only the holder stores a usable token") forall k {
            f[k] <= r[k] && r[k] <= 1
        }
        law unique("only one possible holder, none in transit or before seeding") forall k {
            (r[k] == 1) => (k == owner && flight == 0 && epoch > 0)
        }
        law newest("holder always has newest copy") forall k {
            (r[k] == 1) => (g[k] == top && e[k] == epoch)
        }
        law transfer("handover carries the newest copy") {
            (flight == 1) => (sent == top && version == epoch)
        }
        law bounds("copies are bounded by global versions") forall k {
            g[k] <= top && e[k] <= epoch
        }
        law initial("no copy or transfer before first seed") {
            (epoch == 0) => (top == 0 && flight == 0)
        }
        step_law gen("generation never decreases") forall k {
            then { after.g[k] >= before.g[k] }
        }
        step_law monotone("epoch never decreases") forall k {
            then { after.e[k] >= before.e[k] }
        }
        step_law handover("delivery gives the recipient the newest generation and token") {
            when { flag::deliver } then { after.g[before.dest] == after.top && after.r[before.dest] == 1 && after.f[before.dest] == 1 }
        }
    }
}
#[test]
fn holder_protocol() {
    let v =
        gdp_wired::prelude::prove_steps(&Holder::machine(), &Holder::laws(), &Holder::step_laws());
    assert!(v.proven && v.checked && v.assumes.is_empty(), "{v:?}");
}

// Compare the production receiver and authority decisions with the proven
// network transition after every operation, including out-of-order pushes.
#[test]
fn decisions_agree_on_network_traces() {
    use crate::lease::{Lease, Stamp};
    use rand::{Rng, SeedableRng};
    let mut rng = rand::rngs::StdRng::seed_from_u64(7);
    let id = |k: usize| format!("m{k}");
    let mut deliveries = 0;
    for _ in 0..400 {
        let mut machine = Holder::new(HolderParams {}).unwrap();
        let mut leases: [Lease; 4] = Default::default();
        let mut tokens = [false; 4];
        let mut flight: Option<(usize, usize, Lease)> = None;
        for _ in 0..30 {
            let op = rng.random_range(0..5);
            let m = tokens
                .iter()
                .position(|b| *b)
                .filter(|_| rng.random_bool(0.5))
                .unwrap_or_else(|| rng.random_range(0..4));
            let to = rng.random_range(0..4);
            let known = leases.iter().max_by_key(|l| l.epoch).unwrap().clone();
            let authority = leases[m].authority(&id(m), tokens[m], flight.is_some(), &id(to));
            let mut incoming = None;
            match op {
                0 if known.authority(&id(m), true, flight.is_some(), "").seed => {
                    leases[m] = Lease {
                        epoch: 1,
                        holder: id(m),
                        gen: 1,
                    };
                    tokens[m] = true
                }
                1 if authority.refresh => leases[m].gen += 1,
                2 if m != to && !flight.as_ref().is_some_and(|f| f.0 == m) => {
                    incoming = Some((
                        to,
                        Stamp {
                            lease: leases[m].clone(),
                            full: false,
                        },
                    ))
                }
                3 if authority.release => {
                    leases[m].epoch += 1;
                    leases[m].holder = id(to);
                    tokens[m] = false;
                    flight = Some((m, to, leases[m].clone()));
                }
                4 => {
                    if let Some((_, target, lease)) = flight.take() {
                        deliveries += 1;
                        incoming = Some((target, Stamp { lease, full: true }));
                    }
                }
                _ => {}
            }
            if let Some((k, msg)) = incoming {
                let receipt = leases[k].incoming(&id(k), &msg);
                if receipt.apply {
                    let gen = leases[k].gen.max(msg.lease.gen);
                    leases[k] = msg.lease;
                    leases[k].gen = gen;
                    tokens[k] = receipt.token;
                }
            }
            machine
                .step(HolderInput {
                    op,
                    m: m as u64,
                    to: to as u64,
                })
                .unwrap();
            let st = machine.to_ir_state();
            assert_eq!(st.scalars["flight"], u64::from(flight.is_some()));
            for (k, l) in leases.iter().enumerate() {
                for (name, value) in [
                    ("e", l.epoch),
                    ("g", l.gen),
                    ("r", u64::from(l.holder == id(k))),
                    ("f", u64::from(tokens[k])),
                ] {
                    assert_eq!(
                        st.maps
                            .get(name)
                            .and_then(|map| map.get(&(k as u64)))
                            .copied()
                            .unwrap_or_default(),
                        value,
                        "machine {k} field {name}"
                    );
                }
            }
        }
    }
    assert!(deliveries > 100);
}

// Mutate the final transition of concrete runs in the same IR the kernel
// checks. Each broken protocol must produce an actual invariant violation.
#[test]
fn broken_transitions_have_witnesses() {
    use gdp_wired_ir::{eval_law, init_state, step_state, Env, Machine, MapUpdate, E};
    fn replace(model: &mut Machine, name: &str, key: u64, value: u64) {
        model.step.maps.as_mut().unwrap().insert(
            name.into(),
            MapUpdate::Point {
                key: E::konst(key),
                value: E::konst(value),
            },
        );
    }
    let check = |op, m, to, break_step: fn(&mut Machine)| {
        let mut model = Holder::machine();
        let env = Env::new();
        let mut state = init_state(&model, &env).unwrap();
        let valid = |model: &Machine, state: &gdp_wired_ir::State| {
            Holder::laws()
                .iter()
                .all(|law| eval_law(law, &env, state, model).unwrap())
        };
        for action in [0, 2, 1] {
            // seed machine 0, push to 1, refresh on 0
            let req = HolderInput {
                op: action,
                m: 0,
                to: 1,
            }
            .to_request();
            state = step_state(&model, &env, &state, &req).unwrap().0;
            assert!(valid(&model, &state));
        }
        let req = HolderInput { op, m, to }.to_request();
        assert!(valid(
            &model,
            &step_state(&model, &env, &state, &req).unwrap().0
        ));
        break_step(&mut model);
        let broken = step_state(&model, &env, &state, &req).unwrap().0;
        assert!(!valid(&model, &broken));
    };
    check(3, 0, 1, |m| {
        replace(m, "r", 0, 1);
        replace(m, "f", 0, 1)
    }); // old holder keeps refreshing
    check(0, 1, 0, |m| {
        replace(m, "r", 1, 1);
        replace(m, "f", 1, 1)
    }); // forced reseed
    check(2, 1, 0, |m| replace(m, "g", 0, 1)); // stale push replaces newer generation
    check(2, 0, 1, |m| replace(m, "f", 1, 1)); // push includes token
    check(3, 0, 1, |m| {
        m.step
            .state
            .as_mut()
            .unwrap()
            .insert("sent".into(), E::konst(1));
    }); // older handover
}
