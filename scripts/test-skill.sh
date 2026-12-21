#!/bin/sh
# Exercise both installation paths with a disposable home and loopback transport.
set -eu
cd "$(dirname "$0")/.."
HOME=$(mktemp -d)
export HOME
trap 'rm -rf "$HOME"' EXIT
src=integrations/skills/reflex
# Discovery stays in the entrypoint. Detailed commands are loaded on demand.
grep -q '^description: .*Amp' "$src/SKILL.md"
if grep -Fq 'reflex amp ' "$src/SKILL.md"; then exit 1; fi
for guide in profiles permissions feed migration; do
  grep -Fq '(amp.md#' "$src/references/$guide.md"
done
grep -Fq 'reflex amp orb' "$src/references/amp.md"
grep -Fq -- '--upload-to' "$src/references/amp.md"
check_skill() {
  for f in "$src"/references/*.md; do
    grep -Fq "(references/${f##*/})" "$src/SKILL.md"
  done
  for h in "$@"; do
    dir="$HOME/$h/skills/reflex"
    cmp "$src/SKILL.md" "$dir/SKILL.md"
    diff -r "$src/references" "$dir/references"
  done
}
mkdir -p "$HOME/.codex/skills/reflex"
echo old > "$HOME/.codex/skills/reflex/SKILL.md"
sh scripts/reflex.sh setup skill
check_skill .codex
test ! -e "$HOME/.claude"
echo stale > "$HOME/.codex/skills/reflex/references/feed.md"
echo stale > "$HOME/.codex/skills/reflex/references/amp.md"
sh scripts/reflex.sh setup skill
check_skill .codex
sh scripts/reflex.sh setup skill --on .
check_skill .claude .codex .pi/agent .gemini/config
test "$(readlink "$HOME/.local/bin/reflex")" = reflex-helper
"$HOME/.local/bin/reflex" --help | grep -q 'run agents'
