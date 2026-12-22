#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
swiftc -target arm64-apple-macosx26.0 app/Sources/ReflexShared/Contracts.generated.swift app/Sources/ReflexShared/Models.swift app/Sources/ReflexShared/ReelPager.swift app/Sources/ReflexShared/ReelNavigation.swift app/Tests/ReelPagerHarness/main.swift -o "$work/test"
"$work/test"
