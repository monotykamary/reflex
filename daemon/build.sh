#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -x "$HOME/.cargo/bin/cargo" ]; then PATH="$HOME/.cargo/bin:$PATH"; fi
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/native/target}"
case "${1:-build}" in
  check)
    # The Wasm crate also emits an un-hashed rlib. Keep its standalone
    # build separate from the daemon graph, which enables different features.
    cargo test --locked --manifest-path policies/Cargo.toml --target-dir "$CARGO_TARGET_DIR/policy-tests"
    cargo test --locked --manifest-path native/Cargo.toml
    cargo run --locked --manifest-path native/Cargo.toml --example ui
    ../scripts/contracts.sh
    exit 0 ;;
  build) target=host; name=reflexd ;;
  linux) target=x86_64-unknown-linux-gnu; name=reflexd-linux-x64 ;;
  *) echo 'usage: build.sh [check|build|linux]' >&2; exit 2 ;;
esac
# Web Push depends on OpenSSL through ece. The signed app must be portable
# to machines without the builder's Homebrew libraries.
if [ "$(uname -s)" = Darwin ] && [ "$name" = reflexd ]; then
    if [ -z "${OPENSSL_DIR:-}" ] && command -v brew >/dev/null; then
        OPENSSL_DIR=$(brew --prefix openssl)
        export OPENSSL_DIR
    fi
    export OPENSSL_STATIC=1
fi
# The shared builder checks macOS linkage before publishing any backend.
out=${REFLEX_BUILD_DIR:-build}
case "$out" in /*) ;; *) out=../$out ;; esac
exec ../scripts/rust-build.sh native/Cargo.toml reflexd "$target" "$CARGO_TARGET_DIR" "$out/$name" build
