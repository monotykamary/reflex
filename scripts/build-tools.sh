#!/bin/sh
# Linux assets use static musl for boxes with different glibc versions.
# See scripts/rust-build.sh for optional Forge, portable and audit controls.
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
out=${REFLEX_BUILD_DIR:-build}
mode=${1:-all}
[ "$#" = 0 ] || shift
case "$mode" in host|linux|all) ;; *) echo 'usage: build-tools.sh [host|linux|all] [keys|helpers|link|streaming ...]' >&2; exit 2 ;; esac
if [ "$#" = 0 ]; then set -- keys helpers link streaming; fi
for package in "$@"; do
  case "$package" in
    helpers) name=reflex-helper ;;
    streaming) name=reflex-stream ;;
    keys|link) name=reflex-$package ;;
    *) echo "Unknown tool $package" >&2; exit 1 ;;
  esac
  if [ "$mode" != linux ]; then
    scripts/rust-build.sh "$package/Cargo.toml" "$name" host "$out/tools" "$out/$name" build
  fi
  if [ "$mode" != host ] && [ "$package" != streaming ]; then
    for arch in amd64 arm64; do
      case $arch in amd64) target=x86_64 ;; arm64) target=aarch64 ;; esac
      scripts/rust-build.sh "$package/Cargo.toml" "$name" "$target-unknown-linux-musl" \
        "$out/cross" "$out/$name-linux-$arch" zigbuild
    done
  fi
done
