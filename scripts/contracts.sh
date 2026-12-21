#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
work=$(mktemp -d)
trap 'rm -f "$work/contracts"; rmdir "$work"' EXIT
rustc --edition=2021 daemon/native/examples/contracts.rs -o "$work/contracts"
"$work/contracts" "$@"
