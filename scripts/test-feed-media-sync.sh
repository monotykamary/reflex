#!/bin/sh
# Verifies ReelMediaController + FullscreenVideoPresenter shared-AVPlayer sync
# by compiling the real controller/presenter from FeedMediaView.swift against minimal stubs.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
swiftc -target arm64-apple-macosx26.0 \
  -o "$work/feed-media-sync" \
  "$root/app/Sources/Reflex/Blocking.swift" \
  "$root/app/Sources/ReflexShared/AudioOrb.swift" \
  "$root/app/Sources/ReflexShared/CommentTime.swift" \
  "$root/app/Sources/Reflex/FeedRefresh.swift" \
  "$root/app/Sources/Reflex/MediaStream.swift" \
  "$root/app/Sources/Reflex/FeedMediaView.swift" \
  "$root/app/Tests/FeedMediaSyncHarness/main.swift"
"$work/feed-media-sync" "$root/site/assets/doomscroll.mp4"
