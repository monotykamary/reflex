#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -f "$work/stream-input"; rmdir "$work"' EXIT
swiftc app/Sources/Reflex/StreamInputCapture.swift app/Tests/StreamInputHarness/main.swift -o "$work/stream-input"
"$work/stream-input"
