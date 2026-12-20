#!/bin/sh
# Build without installing or restarting the audio server.
set -eu
out=${1:?destination .driver bundle}
src=$(dirname "$0")/../app/ReflexMicrophone
mkdir -p "$out/Contents/MacOS" "$out/Contents/Helpers"
cp "$src/Info.plist" "$out/Contents/"
set -- -std=c11 -O2 -Wall -Werror -arch arm64 -arch x86_64 \
  -mmacosx-version-min=13.0 -framework CoreAudio -framework CoreFoundation
xcrun clang "$@" "$src/Ready.c" -o "$out/Contents/Helpers/ready"
codesign --force --sign - "$out/Contents/Helpers/ready"
xcrun clang "$@" -bundle "$src/Driver.c" -o "$out/Contents/MacOS/ReflexMicrophone"
codesign --force --sign - "$out"
