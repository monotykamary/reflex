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

# Stub LaunchServices so this also runs on Linux without opening a window.
mkdir -p "$d/Applications/Codex.app" "$d/project space"
printf '%s\n' '#!/bin/sh' 'echo Darwin' > "$d/uname"
printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$@"' > "$d/open"
chmod +x "$d/uname" "$d/open"
p="$d/.reflex/profiles/codex/test"
launch app "$d/project space" > "$d/args"
grep -Fx "CODEX_HOME=$p/codex" "$d/args"
grep -Fx "CODEX_ELECTRON_USER_DATA_PATH=$p/desktop" "$d/args"
grep -Fx -- "--user-data-dir=$p/desktop" "$d/args"
test "$(tail -1 "$d/args")" = "--open-project=$(cd "$d/project space" && pwd -P)"
test -d "$p/desktop"
test "$(launch app --help)" = "t123:app --help"
if launch app "$d/missing" 2>/dev/null; then exit 1; fi
sh scripts/reflex.sh profile default 'codex[test]' >/dev/null
sh scripts/reflex.sh run codex app | grep -Fx "REFLEX_HARNESS_PROFILE=codex[test]"
sh scripts/reflex.sh run 'codex[other]' app | grep -Fx "CODEX_HOME=$d/.reflex/profiles/codex/other/codex"
