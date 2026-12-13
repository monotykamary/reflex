#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
products=app/.build/out/Products/Release
work=$(mktemp -d)
pid=
cleanup() {
    if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
    rm -f "$work/test" "$work/url"
    rmdir "$work"
}
trap cleanup EXIT
swiftc -swift-version 5 -parse-as-library -I "$products" app/Sources/Reflex/NativeObserver.swift \
  app/Sources/Reflex/CoreSize.swift app/Tests/NativeObserverHarness/main.swift "$products/SwiftTerm.o" -o "$work/test"
bun run daemon/tests/native-link.ts > "$work/url" &
pid=$!
for n in $(seq 1 100); do [ -s "$work/url" ] && break; sleep 0.05; done
"$work/test" "$(head -1 "$work/url")"
