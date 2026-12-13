#!/bin/bash
set -eu
export OUT="${SUPERCOMPUTER_OUTPUT_DIR:-$PWD/renders}"
mkdir -p "$OUT" frames
npm install --no-save --no-audit --no-fund @sparticuz/chromium@133.0.0 puppeteer-core@24.2.1 gsap@3.14.2
node render.mjs
if [ -n "${STILLS:-}" ]; then exit 0; fi
ffmpeg -loglevel error -framerate 30 -i frames/%04d.jpg -i assets/sunny-side.mp3 $(cat mix.txt) -filter_complex_script mix.filter -map 0:v -map '[mix]' -c:v libx264 -threads 8 -preset fast -crf 15 -pix_fmt yuv420p -c:a aac -b:a 256k -movflags +faststart -y "$OUT/reflex-link.mp4"
ffmpeg -loglevel error -i "$OUT/reflex-link.mp4" -vf 'fps=1/2,scale=384:216,tile=4x6' -frames:v 1 -y "$OUT/review.jpg"
ffprobe -v error -show_entries stream=codec_name,width,height,duration,nb_frames "$OUT/reflex-link.mp4"
ffmpeg -v error -xerror -i "$OUT/reflex-link.mp4" -vf "select='eq(n,468)+eq(n,531)+eq(n,630)+eq(n,1200)',crop=960:1080:960:0" -fps_mode vfr -q:v 2 "$OUT/detail-%d.jpg"
ffmpeg -hide_banner -i "$OUT/reflex-link.mp4" -vn -af ebur128=peak=true -f null - 2>&1 | tail -16
