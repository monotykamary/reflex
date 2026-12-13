#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d" PATH="$d:$PATH" HC_TERMINAL_ID=t123
unset CODEX_HOME HERDR_PANE_ID
cat > "$d/codex" <<'STUB'
#!/bin/sh
if [ "${1:-}" = --help ]; then echo "${FLAGS:---no-daemon}"; exit; fi
echo "${HC_TERMINAL_ID:-none}:$*"
STUB
chmod +x "$d/codex"
launch() { sh scripts/reflex.sh profile run 'codex[test]' "$@"; }
test "$(launch)" = "t123:--no-daemon"
test "$(launch resume --last)" = "t123:--no-daemon resume --last"
test "$(launch --remote ws://example)" = "t123:--remote ws://example"
test "$(launch --no-daemon)" = "t123:--no-daemon"
test "$(launch exec task)" = "t123:exec task"
test "$(FLAGS=old launch)" = "t123:"
test "$(HC_TERMINAL_ID= launch)" = "none:"
test "$(launch -m e resume --last review)" = "t123:--no-daemon -m e resume --last review"
test "$(launch --version)" = "t123:--version"
test "$(launch features list)" = "t123:features list"
