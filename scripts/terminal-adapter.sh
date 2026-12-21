#!/bin/sh
# Locate the Rust integration fixture before any test switches HOME.
set -eu
if [ -n "${REFLEX_TEST_BIN:-}" ]; then
    printf '%s\n' "$REFLEX_TEST_BIN"
    exit 0
fi
cd "$(dirname "$0")/.."
target=${CARGO_TARGET_DIR:-"$PWD/daemon/native/target"}
if [ -x "$HOME/.cargo/bin/cargo" ]; then PATH="$HOME/.cargo/bin:$PATH"; fi
cargo build --locked --manifest-path daemon/native/Cargo.toml --target-dir "$target" --example adapters >&2
printf '%s/debug/examples/adapters\n' "$target"
