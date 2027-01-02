#!/bin/sh
# Build Reflex C23 Voice & Skill Core (`reflex-voice-core`) using FTLC (fallback: clang -std=c23).
set -eu
cd "$(dirname "$0")/.."

FTLC_BIN="${FTLC:-}"
if [ -z "$FTLC_BIN" ] && [ -x "$HOME/.ftlc/bin/ftlc" ]; then
  FTLC_BIN="$HOME/.ftlc/bin/ftlc"
elif [ -z "$FTLC_BIN" ] && command -v ftlc >/dev/null 2>&1; then
  FTLC_BIN="$(command -v ftlc)"
fi

mkdir -p build
CORE_SRCS="
voice-core/vendor/gdp-wired/gdp_wired_kernel.c
voice-core/vendor/gdp-wired/gdp_wired_ffi_bridge.c
voice-core/src/policies.c
voice-core/src/ftlc_audit.c
voice-core/src/privacy.c
voice-core/src/entities.c
voice-core/src/replays.c
voice-core/src/matcher.c
voice-core/src/compiler.c
voice-core/src/broker.c
voice-core/src/distill.c
"
INCS="-Ivoice-core/include -Ivoice-core/vendor/gdp-wired"

if [ -n "$FTLC_BIN" ]; then
  echo "[voice-core] compiling with $FTLC_BIN -O3"
  "$FTLC_BIN" -O3 -Wall -Wextra -Werror $INCS $CORE_SRCS voice-core/src/main.c -o build/reflex-voice-core
  if [ "${1:-}" = "--test" ]; then
    echo "[voice-core] building & running test_voice_core with $FTLC_BIN"
    "$FTLC_BIN" -O0 -Wall -Wextra -Werror $INCS $CORE_SRCS voice-core/tests/test_voice_core.c -o build/test_voice_core
    ./build/test_voice_core
  fi
else
  echo "[voice-core] compiling with clang -std=c23 -O3"
  clang -std=c23 -O3 -Wall -Wextra -Werror $INCS $CORE_SRCS voice-core/src/main.c -o build/reflex-voice-core
  if [ "${1:-}" = "--test" ]; then
    clang -std=c23 -O0 -Wall -Wextra -Werror $INCS $CORE_SRCS voice-core/tests/test_voice_core.c -o build/test_voice_core
    ./build/test_voice_core
  fi
fi
