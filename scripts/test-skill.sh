#!/bin/sh
# Exercise both installation paths with a disposable home and loopback transport.
set -eu
cd "$(dirname "$0")/.."
HOME=$(mktemp -d)
export HOME
trap 'rm -rf "$HOME"' EXIT
src=integrations/skills/reflex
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
sh scripts/reflex.sh setup skill
check_skill .codex
sh scripts/reflex.sh setup skill --on .
check_skill .claude .codex .pi/agent .gemini/config
cmp scripts/reflex.sh "$HOME/.local/bin/reflex"
