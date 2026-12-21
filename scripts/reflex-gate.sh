#!/bin/sh
# The symlink in ~/.local/bin and profile launchers share this entry point.
set -eu
self=$0
while [ -L "$self" ]; do
  target=$(readlink "$self")
  case $target in /*) self=$target ;; *) self=$(dirname "$self")/$target ;; esac
done
export REFLEX_GATE_SCRIPTS=$(cd "$(dirname "$self")" && pwd -P)
case "${1:-}" in
  agy|claude|codex|amp) [ -n "${HC_TERMINAL_ID:-}${HERDR_PANE_ID:-}" ] || exit 0 ;;
esac
for binary in "${REFLEX_HELPER:-}" "$REFLEX_GATE_SCRIPTS/reflex-helper" "$REFLEX_GATE_SCRIPTS/../build/reflex-helper" "$REFLEX_GATE_SCRIPTS/../helpers/target/debug/reflex-helper"; do
  if [ -x "$binary" ]; then exec "$binary" gate "$@"; fi
done
case "${1:-}" in agy|claude|codex|amp) exit 0 ;; esac
echo "reflex-gate: missing reflex-helper" >&2
exit 1
