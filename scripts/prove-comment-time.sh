#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# The 0.71 SwiftPM fallback copies the reader into a non-executable file.
# Restore only the owner's execute bit on the reader built for this toolchain.
(cd frontend && node --input-type=module <<'JS'
import {swiftReader} from 'gdp-wired/extract-swift'
import {chmodSync, statSync} from 'node:fs'
const reader = swiftReader()
const mode = statSync(reader).mode
if (!(mode & 0o100)) chmodSync(reader, (mode & 0o777) | 0o100)
JS
)
# The Swift reader accepts libraries and standalone files. Reflex is an
# executable target, so check its exact source as a standalone file.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
source_file=app/Sources/ReflexShared/CommentTime.swift
check_time() {
  frontend/node_modules/.bin/gdp-wired check "$work/CommentTime.swift" --entry CommentTime --from any --no-propose
}
cp "$source_file" "$work/"
check_time > "$work/proof" || { cat "$work/proof"; exit 1; }
cat "$work/proof"
test "$(grep -c 'kernel checked' "$work/proof")" -eq 11
# Negative control: resuming playback must never overwrite a saved time.
sed 's/if !pinned { ms = cursor }/ms = cursor/' "$source_file" > "$work/CommentTime.swift"
if check_time > "$work/mutant"; then
  echo "Unexpected success for a draft that recaptures on refocus" >&2
  exit 1
fi
grep 'broken .*refocus restores the original' "$work/mutant" || { cat "$work/mutant"; exit 1; }
