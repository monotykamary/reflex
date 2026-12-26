# Shared Rust decisions

The native daemon links this crate directly. Edit the decisions and their
gdp-wired laws together in `src/lib.rs`. Service-specific laws live beside
their callers in `../native/src`. Run `./build.sh check` from `daemon` to run
both crates' tests, including the proof checks.

The workflow CLI is a TypeScript compiler. Its admission check uses the same
Rust decision through a small Wasm module. The bridge generator runs the Rust prover and compares all 64 native results
with Wasm. The compiler includes those checked law reports. The bridge
does not need a Wasm runtime in the daemon.

To regenerate the checked-in bridge from `daemon` with rustc 1.101.0 and Bun, run

```sh
rustup target add wasm32-unknown-unknown
bun run policies:build
bun test tests/bridge.test.ts
```

The test checks the source digest and ABI. Use `bun run policies:check` in a
clean checkout to also compare the rebuilt bytes against Git.
