#!/bin/sh
# Exercise only the assembled app's tools. Use a disposable home and loopback
# setup so no remote account, login, or installed copy of Reflex is needed.
set -eu
cd "$(dirname "$0")/.."
app="$PWD/build/Reflex.app"
resources="$app/Contents/Resources"
scripts="$resources/scripts"
codesign --verify --deep --strict "$app"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export HOME="$work" REFLEX_DATA="$work/data" XDG_CONFIG_HOME="$work/config"
unset REFLEX_HELPER REFLEX_LINK_BIN REFLEX_STREAM_BIN HC_TERMINAL_ID HERDR_PANE_ID
for bin in "$resources/reflexd" "$resources/reflex-viewer" "$resources/reflex-host-audio" "$resources/reflex-keys" "$scripts/reflex-helper" "$scripts/reflex-link" "$scripts/reflex-stream-native"; do
    test -x "$bin"
    file "$bin" | grep 'Mach-O.*arm64'
    if otool -l "$bin" | grep -Eq '__go_buildinfo|__bun'; then
        echo "Unexpected runtime in $bin" >&2
        exit 1
    fi
done
# Read-only probes. Neither command registers or mirrors a display.
"$resources/reflex-viewer" --check | grep -Eq '^virtual=[01] eligible=[01] headless=[01]$'
"$resources/reflex-viewer" --modes > "$work/viewer-modes"
for mode in 1920x1080 800x1218 1218x800 800x1732 1732x800; do
    grep -qx "$mode" "$work/viewer-modes"
done
gzip -dc "$scripts/reflex-helper.gz" | cmp - "$scripts/reflex-helper"
for arch in amd64 arm64; do
    case $arch in amd64) cpu=x86-64 ;; arm64) cpu=aarch64 ;; esac
    for tool in reflex-link reflex-keys reflex-helper; do
        gzip -dc "$scripts/$tool-linux-$arch.gz" > "$work/$tool"
        file "$work/$tool" | grep -E "ELF.*$cpu.*(statically|static-pie) linked"
        cmp "$work/$tool" "build/$tool-linux-$arch"
    done
done
for old in reflex-keys.js reflex-provision.sh reflex-remote.sh reflex-scan.sh reflex-feed.sh; do
    test ! -e "$scripts/$old"
done
"$scripts/reflex-helper" cli machine stream-via 'boat ssh bx_test' | grep -q 'reflex-stream-native'
route=$("$scripts/reflex-helper" cli machine ssh-route user@demo)
printf '%s' "$route" | grep -q 'reflex-stream-native'
printf '%s' "$route" | grep -q '"--name","demo"'
if "$scripts/reflex-helper" cli machine ssh-route 'not;an-alias' >/dev/null 2>&1; then exit 1; fi
"$scripts/reflex-helper" cli --help > "$work/direct"
"$scripts/reflex.sh" --help | cmp - "$work/direct"
test -z "$(find "$scripts" -name '*.py' -print)"
"$scripts/reflex.sh" setup skill --on .
cmp "$HOME/.local/bin/reflex-helper" "$scripts/reflex-helper"
test "$(readlink "$HOME/.local/bin/reflex")" = reflex-helper
"$HOME/.local/bin/reflex" --help | cmp - "$work/direct"
cmp "$HOME/.local/bin/reflex-keys" "$resources/reflex-keys"
"$HOME/.local/bin/reflex-helper" index-version | grep -x 1
"$HOME/.local/bin/reflex-keys" --version
"$HOME/.local/bin/reflex" cua check "$resources/workflow/windows.ts" >/dev/null
"$scripts/reflex.sh" cua prove "$resources/workflow/review.ts" --model "$resources/workflow/guard.ts" >/dev/null
printf 'loopback' | "$scripts/reflex-stream" sh -c cat | grep -x loopback
printf 'legacy' | python3 -I "$scripts/reflex-stream" sh -c cat | grep -x legacy
echo 'Native bundle checks passed'
