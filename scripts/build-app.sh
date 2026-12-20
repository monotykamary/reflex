#!/bin/sh
# Build reflexd (TypeScript, one native binary by Bun) and Reflex.app (Swift),
# then assemble build/Reflex.app.
#
#   scripts/build-app.sh            # daemon + app
#   scripts/build-app.sh --app      # app and reflex-keys (reuse build/reflexd)
#   scripts/build-app.sh --daemon   # daemon only
set -eu
cd "$(dirname "$0")/.."
root=$PWD
mode=${1:-all}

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
    PATH="$(dirname "$bun"):$PATH"
    "$bun" install --frozen-lockfile >/dev/null
    echo "reflexd: types, laws and tests"
    "$bun" run check >/dev/null 2>&1 || { "$bun" run check; exit 1; }
    echo "reflexd: building"
    "$bun" run build >/dev/null
  )
fi
[ "$mode" = --daemon ] && exit 0

# reflex-keys (keys/): this Mac's own, and as one script for boxes, run with their Bun.
# Always built (seconds): --app reuses only reflexd, and a reused reflex-keys once
# shipped an app whose Settings asked it for a command it didn't have yet.
echo "reflex-keys: building"
(cd keys && bun install --frozen-lockfile >/dev/null &&
  bun build --compile --minify --target=bun-darwin-arm64 src/cli.ts --outfile ../build/reflex-keys >/dev/null &&
  bun build --minify --target=bun src/cli.ts --outfile ../build/reflex-keys.js >/dev/null)

echo "reflex cua: building TypeScript and gdp-wired support"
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
cp build/reflex-keys "$app/Contents/Resources/reflex-keys"
cp build/reflex-keys.js "$app/Contents/Resources/scripts/reflex-keys.js"
if [ "${REFLEX_PREBUILT:-0}" != 1 ]; then
  (cd link && CGO_ENABLED=0 go build -trimpath -o ../build/reflex-link .)
  python3 -I scripts/cua-worker.py bundle build/cua-driver
fi
for arch in amd64 arm64; do
  if [ "${REFLEX_PREBUILT:-0}" != 1 ]; then
    (cd link && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags="-s -w" -o "../build/reflex-link-linux-$arch" .)
  fi
  gzip -nc "build/reflex-link-linux-$arch" > "$app/Contents/Resources/scripts/reflex-link-linux-$arch.gz"
done
expected_driver=$(sed -n 's/^VERSION = "\(.*\)"/\1/p' scripts/cua-worker.py)
[ -n "$expected_driver" ] && [ "$(build/cua-driver --version)" = "cua-driver $expected_driver" ] || {
  echo "Stale Cua Driver. Rebuild with python3 -I scripts/cua-worker.py bundle build/cua-driver" >&2
  exit 1
}
cp build/cua-driver "$app/Contents/Resources/cua-driver"
cp build/reflex-workflow.js build/typescript-LICENSE.txt build/gdp-LICENSE.txt workflow/api.d.ts "$app/Contents/Resources/scripts/"
mkdir -p "$app/Contents/Resources/workflow"
cp workflow/examples/*.ts "$app/Contents/Resources/workflow/"
cp scripts/cua-worker.py scripts/cua-LICENSE.md scripts/reflex-cua.py "$app/Contents/Resources/scripts/"
cp build/reflex-link scripts/amp.py scripts/reflex-provision.sh scripts/reflex-stream scripts/reflex-quic.py scripts/reflex-scan.sh scripts/reflex-remote.sh scripts/reflex-gate.sh scripts/reflex-feed.sh scripts/reflex.sh "$app/Contents/Resources/scripts/"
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
  <key>NSMicrophoneUsageDescription</key><string>Reflex uses your microphone to stream audio into a remote Mac during desktop sessions.</string>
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
codesign --force --sign - --entitlements scripts/bun.entitlements "$app/Contents/Resources/reflexd"
codesign --force --sign - --entitlements scripts/bun.entitlements "$app/Contents/Resources/reflex-keys"
codesign --force --sign - "$app/Contents/Resources/cua-driver"
codesign --force --sign - "$app/Contents/Resources/scripts/reflex-link"
codesign --force --sign - "$app"
echo "built $app"
