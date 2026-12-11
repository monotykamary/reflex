#!/bin/sh
# Verifies ReelMediaController + FullscreenVideoPresenter shared-AVPlayer sync
# by compiling the real controller/presenter from FeedMediaView.swift against minimal stubs.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
awk '/^\/\/ MARK: - Full-Bleed Reels Media Stage/{exit} {print}' "$root/app/Sources/Reflex/FeedMediaView.swift" > "$work/feed_media_core.swift"
grep -q 'final class FullscreenVideoPresenter' "$work/feed_media_core.swift" || { echo "FullscreenVideoPresenter not found" >&2; exit 1; }
grep -q 'final class ReelMediaController' "$work/feed_media_core.swift" || { echo "ReelMediaController not found" >&2; exit 1; }
swiftc -module-cache-path "$work/modcache" \
  -o "$work/feed-media-sync" \
  "$work/feed_media_core.swift" \
  "$root/app/Tests/FeedMediaSyncHarness/main.swift"
"$work/feed-media-sync" "$root/site/assets/doomscroll.mp4"
