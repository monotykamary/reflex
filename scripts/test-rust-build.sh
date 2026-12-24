#!/bin/sh
# Exercise selection, isolation and publication without touching a developer's
# cargo, installed toolchains, or any files under the checkout's build/.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d "${TMPDIR:-/tmp}/reflex-rust.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
# Optional integration path on a provisioned worker. Keep all release
# artifacts in this test's directory, and run only binaries for the host.
case ${1:-fixtures} in
  portable)
    export REFLEX_RUST_BUILD="$1" REFLEX_BUILD_DIR="$tmp/out" CARGO_TARGET_DIR="$tmp/daemon"
    scripts/build-tools.sh all
    "$REFLEX_BUILD_DIR/reflex-keys" --version
    REFLEX_HELPER="$REFLEX_BUILD_DIR/reflex-helper" python3 scripts/test-machine-sessions.py
    python3 link/tests/integration.py "$REFLEX_BUILD_DIR/reflex-link"
    daemon/build.sh build
    exit 0 ;;
  fixtures) ;;
  *) echo 'usage: test-rust-build.sh [fixtures|portable]' >&2; exit 2 ;;
esac
export HOME="$tmp" PATH="$tmp/bin:/usr/bin:/bin" REFLEX_BUILD_DIR="$tmp/out dir" CARGO_TARGET_DIR="$tmp/daemon"
export REFLEX_AUDIT_NATIVE=0 REFLEX_RUST_BUILD=auto
export log="$tmp/calls" triple=x86_64-unknown-linux-gnu
mkdir -p "$tmp/bin"
cat >"$tmp/bin/rustc" <<'SH'
#!/bin/sh
echo "host: $triple"
SH
printf '#!/bin/sh\necho Linux\n' >"$tmp/bin/uname"
printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/cargo-portable"
cat >"$tmp/bin/cargo" <<'SH'
#!/bin/sh
set -eu
[ -z "${CC_x86_64_unknown_linux_gnu:-}" ] || exit 14
if [ "$1" = portable ]; then
  case $2 in
    --version) echo 'cargo-portable 0.11.0'; exit ;;
    audit)
      test -s "$3"
      echo "audit $5" >>"$log"
      [ "${reject:-0}" != 1 ]
      exit ;;
  esac
  shift
  exec "$HOME/bin/fixture" portable "$@"
fi
exec "$HOME/bin/fixture" "$@"
SH
cat >"$tmp/bin/fixture" <<'SH'
#!/bin/sh
set -eu
tool=$1
shift
case " $* " in *' --locked --release '*) ;; *) exit 15 ;; esac
case "$tool $*" in
  portable*' --bin reflexd'*)
    case " $* " in *' --features vendored-openssl '*) ;; *) exit 17 ;; esac ;;
  *' --features vendored-openssl'*) exit 18 ;;
esac
target=
while [ "$#" -gt 0 ]; do
  case $1 in --target) target=$2/; shift ;; --bin) bin=$2; shift ;; esac
  shift
done
echo "$tool $target$bin" >>"$log"
case ",${broken:-}," in *,"$tool",*) exit 16 ;; esac
[ "${missing:-}" != "$tool" ] || exit 0
out="$CARGO_TARGET_DIR/${target}release"
mkdir -p "$out"
echo "$tool" >"$out/$bin"
chmod +x "$out/$bin"
SH
chmod +x "$tmp"/bin/*
tools() { env "$@" scripts/build-tools.sh host helpers; }
refuse() { if "$@" >"$tmp/error" 2>&1; then echo "Unexpected success: $*" >&2; exit 1; fi; }
out="$REFLEX_BUILD_DIR/reflex-helper"
tools
test "$(cat "$out")" = portable
grep -q "^audit $triple" "$log"
REFLEX_RUST_BUILD=portable daemon/build.sh build
test "$(cat "$REFLEX_BUILD_DIR/reflexd")" = portable
# A missing artifact must not reuse an old target. A failed audit also
# leaves the last good destination unchanged, with no silently trusted copy.
refuse tools REFLEX_RUST_BUILD=portable missing=portable
refuse tools reject=1
refuse tools REFLEX_RUST_BUILD=cargo REFLEX_AUDIT_NATIVE=1 reject=1
test "$(cat "$out")" = portable
tools broken=portable
test "$(cat "$out")" = build
refuse tools REFLEX_RUST_BUILD=portable broken=portable
tools
test "$(cat "$out")" = portable
REFLEX_RUST_BUILD=portable daemon/build.sh linux
test "$(cat "$REFLEX_BUILD_DIR/reflexd-linux-x64")" = portable
mv "$tmp/bin/cargo-portable" "$tmp/cargo-portable"
scripts/build-tools.sh linux keys link
for tool in keys link; do
  for arch in amd64 arm64; do
    test "$(cat "$REFLEX_BUILD_DIR/reflex-$tool-linux-$arch")" = zigbuild
  done
done
refuse tools REFLEX_RUST_BUILD=portable
refuse tools REFLEX_AUDIT_NATIVE=1
REFLEX_RUST_BUILD=cargo daemon/build.sh build
test "$(cat "$REFLEX_BUILD_DIR/reflexd")" = build
printf '#!/bin/sh\necho Darwin\n' >"$tmp/bin/uname"
printf '#!/bin/sh\necho "${linked:-/usr/lib/libSystem.B.dylib}"\n' >"$tmp/bin/otool"
chmod +x "$tmp/bin/otool"
export OPENSSL_DIR="$tmp/ssl"
daemon/build.sh build
test "$(cat "$REFLEX_BUILD_DIR/reflexd")" = build
refuse env linked=/opt/homebrew/lib/libcrypto.3.dylib daemon/build.sh build
grep -q "static OpenSSL" "$tmp/error"
echo 'Portable selection, audit, strict mode, fallback and publication passed'
