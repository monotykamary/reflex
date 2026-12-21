#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
swiftc -target arm64-apple-macosx26.0 app/Sources/Reflex/Contracts.generated.swift app/Sources/Reflex/Models.swift app/Sources/Reflex/ReelPager.swift app/Sources/Reflex/ReelNavigation.swift app/Tests/ReelPagerHarness/main.swift -o "$work/test"
"$work/test"
