#!/bin/sh
# Deterministic unit tests for macOS OptimisticEchoEngine (no AppKit or live sessions needed).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
swiftc -swift-version 5 -o "$work/optimistic-echo" \
  "$root/app/Sources/Reflex/OptimisticEcho.swift" \
  "$root/app/Tests/OptimisticEchoHarness/main.swift"
"$work/optimistic-echo"
