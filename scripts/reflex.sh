#!/bin/sh
# Stable entry point for installed symlinks and older clients invoking sh.
set -eu
self=$0
while [ -L "$self" ]; do
    link=$(readlink "$self")
    case "$link" in /*) self=$link ;; *) self=$(dirname "$self")/$link ;; esac
done
REFLEX_SCRIPTS=$(cd "$(dirname "$self")" && pwd -P)
export REFLEX_SCRIPTS
for bin in "${REFLEX_HELPER:-}" "$REFLEX_SCRIPTS/reflex-helper" "$REFLEX_SCRIPTS/../build/reflex-helper" "$REFLEX_SCRIPTS/../helpers/target/debug/reflex-helper"; do
    if [ -x "$bin" ]; then exec "$bin" cli "$@"; fi
done
echo "reflex: build reflex-helper first" >&2
exit 1
