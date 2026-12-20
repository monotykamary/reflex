#!/bin/sh
# Install a test copy in a temporary directory. No admin access or audio restart.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
source="$work/Reflex's test.driver"
scripts/build-microphone.sh "$source"
cat > "$work/main.swift" <<'SWIFT'
import Foundation
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let target = CommandLine.arguments[2]
let script = try MicrophoneInstaller.installScript(from: source)
guard let restart = script.range(of: "for p in $(pgrep"),
      script.contains(MicrophoneInstaller.destination) else { fatalError("Unexpected installer") }
print(script[..<restart.lowerBound].replacingOccurrences(of: MicrophoneInstaller.destination, with: target))
SWIFT
swiftc -module-cache-path "$work/cache" app/Sources/Reflex/MicrophoneInstaller.swift "$work/main.swift" -o "$work/installer"
target="$work/ReflexMicrophone.driver"
"$work/installer" "$source" "$target" > "$work/install.sh"
sh "$work/install.sh"
codesign --verify --strict --deep "$target"
echo 'modified' >> "$source/Contents/Info.plist"
if sh "$work/install.sh" >/dev/null 2>&1; then
    echo "Installer accepted modified payload" >&2
    exit 1
fi
codesign --verify --strict --deep "$target"
xcrun clang -std=c11 -Wall -Werror -framework CoreAudio -framework CoreFoundation \
    app/ReflexMicrophone/Test.c -o "$work/test"
"$work/test" "$target"
