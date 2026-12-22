#!/bin/sh
set -eu

export WAITLIST_HOST="${WAITLIST_HOST:-127.0.0.1}"
export WAITLIST_PORT="${WAITLIST_PORT:-8787}"
export WAITLIST_DATA_DIR="${WAITLIST_DATA_DIR:-/data}"

mkdir -p "$WAITLIST_DATA_DIR"

node /app/waitlist-server.mjs &

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
