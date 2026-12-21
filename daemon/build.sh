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
    exit 0 ;;
  build) set --; dir=$CARGO_TARGET_DIR; name=reflexd ;;
  linux) target=x86_64-unknown-linux-gnu
    set -- --target "$target"; dir=$CARGO_TARGET_DIR/$target; name=reflexd-linux-x64 ;;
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
cargo build --locked --release --manifest-path native/Cargo.toml --bin reflexd "$@"
if [ "$(uname -s)" = Darwin ] && [ "$name" = reflexd ]; then
    if otool -L "$dir/release/reflexd" | grep -Eq '/(libcrypto|libssl)[.].*dylib'; then
        echo 'Set OPENSSL_DIR to a prefix with static OpenSSL libraries.' >&2
        exit 1
    fi
fi
mkdir -p ../build
install -m 755 "$dir/release/reflexd" "../build/$name"
