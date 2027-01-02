#!/bin/sh
# Build reflexd (Rust) and Reflex.app (Swift),
# then assemble build/Reflex.app.
#
#   scripts/build-app.sh            # daemon + app
#   scripts/build-app.sh --app      # app and reflex-keys (reuse build/reflexd)
#   scripts/build-app.sh --daemon   # daemon only
set -eu
cd "$(dirname "$0")/.."
root=$PWD
mode=${1:-all}
scripts/contracts.sh

bun=$(command -v bun || echo "$HOME/.bun/bin/bun")
[ -x "$bun" ] || { echo "Reflex needs Bun: curl -fsSL https://bun.sh/install | bash"; exit 1; }
# With REFLEX_PREBUILT=1 use the portable artifacts built from this
# checkout on the build worker. Swift and signing still run on macOS.
if [ "${REFLEX_PREBUILT:-0}" != 1 ]; then
# Both app-only and daemon-only builds serve the same mobile client.
echo "Reflex web: building"
(
  cd frontend
  "$bun" install --frozen-lockfile
  "$bun" run laws
  "$bun" run typecheck
  "$bun" run build
)

if [ "$mode" != --app ]; then
  mkdir -p build
  (
    cd daemon
    echo "reflexd: native rules and tests"
    ./build.sh check
    echo "reflexd: building"
    ./build.sh build
  )
fi
if [ "$mode" = --daemon ]; then
  scripts/build-tools.sh host helpers
  exit 0
fi

scripts/build-tools.sh
build/reflex-helper cua _bundle build/cua-driver

echo "reflex cua: building TypeScript and gdp-wired support"
"$bun" test daemon/tests/bridge.test.ts
(cd workflow && "$bun" install --frozen-lockfile && "$bun" build.ts && "$bun" run tsc -p .)
cp workflow/node_modules/typescript/LICENSE.txt build/typescript-LICENSE.txt
cp workflow/node_modules/gdp-wired/LICENSE build/gdp-LICENSE.txt
fi

echo "Reflex.app: building"
scripts/prepare-swiftterm.sh
if swift build --build-system native -c release --package-path app; then
  bin=$(swift build --build-system native -c release --package-path app --show-bin-path 2>/dev/null)/Reflex
else
  swift build -c release --package-path app
  bin=$(swift build -c release --package-path app --show-bin-path 2>/dev/null)/Reflex
fi

# App icon, drawn by code (scripts/make-icon.swift) into an .icns.
icon=build/AppIcon.icns
if [ ! -f "$icon" ] || [ scripts/make-icon.swift -nt "$icon" ]; then
  set_dir=build/AppIcon.iconset
  rm -rf "$set_dir" && mkdir -p "$set_dir"
  swift scripts/make-icon.swift build/AppIcon-1024.png
  for s in 16 32 128 256 512; do
    sips -z $s $s build/AppIcon-1024.png --out "$set_dir/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) build/AppIcon-1024.png --out "$set_dir/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$set_dir" -o "$icon"
fi

app=build/Reflex.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/scripts" "$app/Contents/Resources/web"
cp "$bin" "$app/Contents/MacOS/Reflex"
scripts/build-microphone.sh "$app/Contents/PlugIns/ReflexMicrophone.driver"
# Sparkle (updates), without its XPC services: Reflex isn't sandboxed.
mkdir -p "$app/Contents/Frameworks"
ditto "$(dirname "$bin")/Sparkle.framework" "$app/Contents/Frameworks/Sparkle.framework"
rm -rf "$app/Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices" "$app/Contents/Frameworks/Sparkle.framework/XPCServices"
cp "$icon" "$app/Contents/Resources/AppIcon.icns"
cp build/reflexd "$app/Contents/Resources/reflexd"
if [ -x voice-core/build.sh ]; then
  sh voice-core/build.sh
fi
if [ -f build/reflex-voice-core ]; then
  cp build/reflex-voice-core "$app/Contents/Resources/reflex-voice-core"
  mkdir -p "$app/Contents/Resources/voice-core/include" "$app/Contents/Resources/voice-core/src"
  cp voice-core/include/reflex_skill.h "$app/Contents/Resources/voice-core/include/"
  cp voice-core/src/reflex_skill_rt.c "$app/Contents/Resources/voice-core/src/"
fi
if [ -f build/libgdp_wired_ffi.dylib ]; then
  cp build/libgdp_wired_ffi.dylib "$app/Contents/Resources/libgdp_wired_ffi.dylib"
fi
xcrun clang -fobjc-arc -Wall -Werror -O2 -arch arm64 -arch x86_64 \
  -mmacosx-version-min=13.0 -framework Foundation -framework CoreGraphics \
  app/ReflexViewer/Viewer.m -o "$app/Contents/Resources/reflex-viewer"
xcrun clang -fobjc-arc -Wall -Werror -O2 -arch arm64 -arch x86_64 \
  -mmacosx-version-min=14.2 -framework Foundation -framework CoreAudio \
  app/ReflexAudio/HostAudio.m -o "$app/Contents/Resources/reflex-host-audio"
cp build/reflex-keys "$app/Contents/Resources/reflex-keys"
cp build/reflex-helper "$app/Contents/Resources/scripts/"
cp build/reflex-stream "$app/Contents/Resources/scripts/reflex-stream-native"
for arch in amd64 arm64; do
  for tool in reflex-link reflex-helper reflex-keys; do
    gzip -nc "build/$tool-linux-$arch" > "$app/Contents/Resources/scripts/$tool-linux-$arch.gz"
  done
done
expected_driver=$(sed -n 's/^pub const VERSION: &str = "\(.*\)";/\1/p' helpers/src/cua/worker.rs)
[ -n "$expected_driver" ] && [ "$(build/cua-driver --version)" = "cua-driver $expected_driver" ] || {
  echo "Stale Cua Driver. Rebuild with build/reflex-helper cua _bundle build/cua-driver" >&2
  exit 1
}
cp build/cua-driver "$app/Contents/Resources/cua-driver"
cp build/reflex-workflow.js build/typescript-LICENSE.txt build/gdp-LICENSE.txt workflow/api.d.ts "$app/Contents/Resources/scripts/"
mkdir -p "$app/Contents/Resources/workflow"
cp workflow/examples/*.ts "$app/Contents/Resources/workflow/"
cp scripts/cua-LICENSE.md "$app/Contents/Resources/scripts/"
cp build/reflex-link scripts/reflex-stream scripts/reflex-gate.sh scripts/reflex.sh "$app/Contents/Resources/scripts/"
cp -R web/. "$app/Contents/Resources/web/"
mkdir -p "$app/Contents/Resources/logos"
cp app/Resources/logos/*.png "$app/Contents/Resources/logos/"
mkdir -p "$app/Contents/Resources/integrations/amp"
cp integrations/amp/reflex.ts "$app/Contents/Resources/integrations/amp/"
mkdir -p "$app/Contents/Resources/integrations/pi"
cp integrations/pi/reflex-shells.ts integrations/pi/reflex-gate.ts "$app/Contents/Resources/integrations/pi/"
mkdir -p "$app/Contents/Resources/integrations/opencode"
cp integrations/opencode/reflex-gate.ts "$app/Contents/Resources/integrations/opencode/"
skill="$app/Contents/Resources/integrations/skills/reflex"
mkdir -p "$skill/references"
cp integrations/skills/reflex/SKILL.md "$skill/"
cp integrations/skills/reflex/references/*.md "$skill/references/"
# CFBundleVersion must be numeric (updaters compare it): the commit count.
# The commit itself is kept in ReflexCommit.
build_number=$(git -C "$root" rev-list --count HEAD 2>/dev/null || echo 1)
commit=$(git -C "$root" rev-parse --short HEAD 2>/dev/null || echo unknown)
version=$(cat "$root/VERSION")

# CoreMediaIO Camera System Extension ("Reflex Camera")
# Keep its own independent CFBundleVersion so routine Reflex app/web/daemon
# updates do NOT kill & replace the running camera extension (which triggers
# Apple's CoreMediaIO DAL teardown in already-open Chrome/Ardia/Meet/Zoom
# VideoCaptureService processes). Bump cam_build_version ONLY when
# app/Sources/ReflexCamera/ changes.
cam_short_version="1.0.0"
cam_build_version="559"
cam_bin="$(dirname "$bin")/ReflexCamera"
if [ -x "$cam_bin" ]; then
  cam_ext="$app/Contents/Library/SystemExtensions/dev.reflex.app.camera.systemextension"
  mkdir -p "$cam_ext/Contents/MacOS"
  cp "$cam_bin" "$cam_ext/Contents/MacOS/dev.reflex.app.camera"
  cat > "$cam_ext/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleIdentifier</key><string>dev.reflex.app.camera</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>dev.reflex.app.camera</string>
  <key>CFBundleDisplayName</key><string>Reflex Camera</string>
  <key>CFBundleExecutable</key><string>dev.reflex.app.camera</string>
  <key>CFBundlePackageType</key><string>SYSX</string>
  <key>CFBundleShortVersionString</key><string>$cam_short_version</string>
  <key>CFBundleSupportedPlatforms</key>
  <array>
    <string>MacOSX</string>
  </array>
  <key>CFBundleVersion</key><string>$cam_build_version</string>
  <key>LSMinimumSystemVersion</key><string>26.0</string>
  <key>NSSystemExtensionUsageDescription</key><string>Provides the Reflex Camera virtual webcam so your phone or remote Mac camera can be used in meetings.</string>
  <key>CMIOExtension</key>
  <dict>
    <key>CMIOExtensionMachServiceName</key><string>35R8MS8N5Q.dev.reflex.app.camera</string>
  </dict>
</dict>
</plist>
EOF
fi

cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>dev.reflex.app</string>
  <key>CFBundleName</key><string>Reflex</string>
  <key>CFBundleDisplayName</key><string>Reflex</string>
  <key>CFBundleExecutable</key><string>Reflex</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$build_number</string>
  <key>ReflexCommit</key><string>$commit</string>
  <key>LSMinimumSystemVersion</key><string>26.0</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAudioCaptureUsageDescription</key><string>Reflex uses system audio to play sound on the remote viewer and silence this Mac during streaming.</string>
  <key>NSMicrophoneUsageDescription</key><string>Reflex uses your microphone to stream audio into a remote Mac during desktop sessions and listen for voice control commands.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>Reflex uses on-device speech recognition to turn spoken commands into local desktop actions.</string>
  <key>NSCameraUsageDescription</key><string>Reflex uses your camera when sharing video during remote Mac desktop sessions.</string>
  <key>SUFeedURL</key><string>https://reflex.farm/appcast.xml</string>
  <key>SUPublicEDKey</key><string>nZ4HvEpyNprzUA/CbKoJfrxbQYhE35SU3UGC0YPDD3Y=</string>
  <key>SUEnableAutomaticChecks</key><true/>
</dict>
</plist>
EOF
codesign --force --sign - "$app/Contents/Frameworks/Sparkle.framework"
if [ -d "$app/Contents/Library/SystemExtensions/dev.reflex.app.camera.systemextension" ]; then
  codesign --force --sign - "$app/Contents/Library/SystemExtensions/dev.reflex.app.camera.systemextension"
fi
codesign --force --sign - "$app/Contents/Resources/reflexd"
[ -f "$app/Contents/Resources/reflex-voice-core" ] && codesign --force --sign - "$app/Contents/Resources/reflex-voice-core"
[ -f "$app/Contents/Resources/libgdp_wired_ffi.dylib" ] && codesign --force --sign - "$app/Contents/Resources/libgdp_wired_ffi.dylib"
codesign --force --sign - "$app/Contents/Resources/reflex-viewer"
codesign --force --sign - "$app/Contents/Resources/reflex-host-audio"
codesign --force --sign - "$app/Contents/Resources/reflex-keys"
codesign --force --sign - "$app/Contents/Resources/cua-driver"
codesign --force --sign - "$app/Contents/Resources/scripts/reflex-helper"
gzip -nc "$app/Contents/Resources/scripts/reflex-helper" > "$app/Contents/Resources/scripts/reflex-helper.gz"
codesign --force --sign - "$app/Contents/Resources/scripts/reflex-link"
codesign --force --sign - "$app/Contents/Resources/scripts/reflex-stream-native"
codesign --force --sign - "$app"
echo "built $app"
