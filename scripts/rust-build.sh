#!/bin/sh
# Shared release builder for scripts/build-tools.sh and daemon/build.sh.
#
# REFLEX_RUST_BUILD=auto tries cargo-portable with audit before Cargo or Zig.
# REFLEX_RUST_BUILD=portable requires cargo-portable and a passing audit.
# REFLEX_RUST_BUILD=cargo selects the original Cargo / Zig path explicitly.
# REFLEX_AUDIT_NATIVE=1 requires cargo portable audit even on Cargo / Zig.
# REFLEX_BUILD_DIR changes the output directory in the two entry scripts.
#
# Linux portable daemon builds compile vendored OpenSSL against the SDK.
# They require make and Perl. Standard builds still use system OpenSSL.
# Provision those first. No installer runs here. cargo-portable can populate
# SDK caches and ask rustup for missing targets when its commands are used.
#
# Usage: rust-build.sh MANIFEST BINARY host|TRIPLE TARGET_DIR DEST build|zigbuild
set -eu
[ "$#" = 6 ] || { echo 'rust-build.sh: expected 6 arguments' >&2; exit 2; }
manifest=$1 binary=$2 requested=$3 cache=$4 dest=$5 fallback=$6
mode=${REFLEX_RUST_BUILD:-auto}
audit=${REFLEX_AUDIT_NATIVE:-0}
case $mode in auto|portable|cargo) ;; *) echo "Invalid REFLEX_RUST_BUILD=$mode" >&2; exit 2 ;; esac
case $audit in 0|1) ;; *) echo 'REFLEX_AUDIT_NATIVE must be 0 or 1' >&2; exit 2 ;; esac
case $fallback in build|zigbuild) ;; *) exit 2 ;; esac
case $binary in ''|*[!a-zA-Z0-9_-]*) exit 2 ;; esac
[ -n "$cache" ] && [ -n "$dest" ] || exit 2
case $cache in /*) ;; *) cache=$PWD/$cache ;; esac
case $dest in /*) ;; *) dest=$PWD/$dest ;; esac
[ -f "$manifest" ] && [ "${manifest##*/}" = Cargo.toml ] || { echo "Invalid manifest $manifest" >&2; exit 2; }
cd "$(dirname "$manifest")"
[ -f Cargo.lock ] || { echo "Missing Cargo.lock for $binary" >&2; exit 1; }
target=$requested
if [ "$target" = host ]; then
  target=$(rustc -vV | sed -n 's/^host: //p')
  [ -n "$target" ] || { echo 'Cannot determine rustc host' >&2; exit 1; }
fi
case $target in ''|*[!a-zA-Z0-9_-]*) echo "Invalid Rust target $target" >&2; exit 2 ;; esac
log() { printf '%s (%s): %s\n' "$binary" "$target" "$*" >&2; }
fail() { log "$*"; exit 1; }
set --
case "$binary:$target" in reflexd:*-linux-*) set -- --features vendored-openssl ;; esac

portable=
if [ "$mode" != cargo ] || [ "$audit" = 1 ]; then
  if command -v cargo-portable >/dev/null 2>&1 && cargo portable --version >/dev/null 2>&1; then
    portable=yes
  elif [ "$mode" != auto ] || [ "$audit" = 1 ]; then
    fail 'cargo-portable is required'
  fi
fi
portable_build() (
  export CARGO_TARGET_DIR="$cache/portable"
  cargo portable build --locked --release --target "$target" --bin "$binary" "$@"
)
standard_build() (
  export CARGO_TARGET_DIR="$cache"
  set --
  if [ "$requested" != host ]; then set -- --target "$target"; fi
  cargo "$fallback" --locked --release --bin "$binary" "$@"
)
publish() {
  if [ "$1" != cargo ] || [ "$audit" = 1 ]; then
    log "auditing $1 artifact"
    cargo portable audit "$artifact" --target "$target" || fail "audit failed for $1"
  fi
  if [ "$binary" = reflexd ] && [ "$requested" = host ] && [ "$(uname -s)" = Darwin ]; then
    linked=$(otool -L "$artifact") || fail 'otool failed'
    if printf '%s\n' "$linked" | grep -Eq '/(libcrypto|libssl)[.].*dylib'; then
      fail 'Set OPENSSL_DIR to a prefix with static OpenSSL libraries.'
    fi
  fi
  mkdir -p "$(dirname "$dest")"
  stage=$(mktemp "$dest.XXXXXXXX")
  trap 'rm -f "$stage"' EXIT
  install -m 755 "$artifact" "$stage"
  mv -f "$stage" "$dest"
  trap - EXIT
  log "published via $1"
  exit 0
}
try_optional() {
  artifact=$cache/$1/$target/release/$binary
  # A failed compiler must not leave a stale candidate for a later invocation.
  # Keep Cargo's hashed dependency cache, but require a fresh top-level file.
  rm -f "$artifact"
  log "trying $1"
  driver=$1
  shift
  if "${driver}_build" "$@" && [ -s "$artifact" ] && [ -x "$artifact" ]; then publish "$driver"; fi
  [ "$mode" = auto ] || fail "$driver build failed"
  log "$driver failed, trying the next builder"
}
if [ -n "$portable" ] && [ "$mode" != cargo ]; then try_optional portable "$@"; fi
artifact=$cache/release/$binary
if [ "$requested" != host ]; then artifact=$cache/$target/release/$binary; fi
log "cargo $fallback"
standard_build
[ -s "$artifact" ] && [ -x "$artifact" ] || fail "missing $artifact"
publish cargo
