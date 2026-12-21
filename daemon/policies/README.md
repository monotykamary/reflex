# Rust daemon policies

The daemon runs 12 gdp-wired decisions in one embedded WebAssembly module.
Bun loads it once. There is no external library, filesystem lookup or per-call
serialization. The normal daemon build uses the checked-in module and needs
only Bun. The web client and standalone workflow CLI keep their existing builds.

Edit `src/lib.rs` for decisions and their Rust laws. The adapter in
`../src/policies.ts` converts scores, timestamps and counters to predicates
before crossing the Wasm boundary. Outputs use one bit per flag. Resume state
belongs to the caller and the next state comes from the Rust decision.
The Rust proofs cover these predicates. They do not cover terminal parsing,
hook scheduling, score thresholds, or the TypeScript adapter.

The checked-in module was built with rustc 1.99.0 and gdp-wired 0.72.2.
From `daemon/`, use the following commands to update a rule.

```sh
rustup target add wasm32-unknown-unknown
bun run policies:build
cargo test --locked --manifest-path policies/Cargo.toml
bun test tests/policies.test.ts
bun run laws
```

Commit the regenerated `src/policies.generated.ts` with the Rust change.
On a clean checkout, `bun run policies:check` rebuilds and checks the diff.
The source hash catches stale generated code in ordinary Bun tests. Rebuilding with
a different Rust compiler can change the binary even if behavior is unchanged.

The TypeScript reference models in `../laws/` and the workflow admission model in
`../src/cua-policy.ts` provide independent comparisons. The test covers all
393,216 gate inputs, all menu and hook flags, ordering and budget boundaries,
and all 4,096 four-event resume traces. Run `bun policies/bench.ts` for a
warmed gate microbenchmark. It excludes startup, I/O and model inference.
