#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
products=app/.build/out/Products/Release
work=$(mktemp -d)
trap 'rm -f "$work/test"; rmdir "$work"' EXIT
swiftc -O -swift-version 5 -I "$products" app/Sources/Reflex/ObserverPaint.swift \
  app/Tests/ObserverPaintHarness/main.swift "$products/SwiftTerm.o" -o "$work/test"
"$work/test"
