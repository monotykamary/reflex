#!/bin/bash
set -eu
cd "$(dirname "$0")"
mkdir -p assets
for file in icon.png fonts/{SFNS,GeistMono}.ttf media/slide2-terrain.jpg logos/codex.png sfx/{card_glide,jev_lock,opt_tap,ui_approve,cam_toggle}.wav; do
  cp "../doomscroll/assets/$file" assets/
done
(cd ../../frontend && bun install --frozen-lockfile && bun run build)
cp ../../web/keyboard.js assets/
sed -n '/^\.rkbd {/,/^\.rkbd-callout {/p' ../../web/styles.css | sed '$d' > assets/keys.css
curl -fsSL https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js -o assets/gsap.min.js
node components.mjs
COLORTERM=truecolor bun session.ts
