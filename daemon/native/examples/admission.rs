//! Emit checked Rust law reports and the native ABI results for the workflow build.
use reflex_policies::{Admission, AdmissionInput};
use serde_json::json;

fn main() {
    let machine = Admission::machine();
    let mut laws = vec![];
    for law in Admission::laws() {
        let verdict = gdp_wired::prove_decision(&machine, std::slice::from_ref(&law));
        assert!(
            verdict.proven && verdict.checked && verdict.assumes.is_empty(),
            "{verdict:?}"
        );
        laws.push(json!({"name":law.name, "kind":"decision", "proven":verdict.proven, "checked":verdict.checked}));
    }
    assert!(!laws.is_empty());
    let outputs: Vec<_> = (0..64)
        .map(|mask| {
            Admission::run(&AdmissionInput {
                approved: mask & 1 != 0,
                observing: mask & 2 != 0,
                read: mask & 4 != 0,
                remaining: mask & 8 != 0,
                profile: mask & 16 != 0,
                needs_profile: mask & 32 != 0,
            })
            .allow
        })
        .collect();
    println!("{}", json!({"laws": laws, "outputs":outputs}));
}
