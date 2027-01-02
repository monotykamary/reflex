#!/bin/sh
# Release: build, sign with the hardened runtime, notarize, package a DMG,
# write the Sparkle appcast (site/appcast.xml), and optionally publish.
#
#   scripts/release.sh            # ad-hoc signed: runs on this Mac only; checks
#                                 # the app works under the hardened runtime
#   DEVELOPER_ID="Developer ID Application: Your Name (TEAMID)" \
#   NOTARY_PROFILE=reflex scripts/release.sh
#
# NOTARY_PROFILE is a notarytool keychain profile, stored once with:
#   xcrun notarytool store-credentials reflex --apple-id you@example.com --team-id TEAMID
# REFLEX_SKIP_DAEMON=1 reuses build/reflexd (skips its laws, tests and build).
# PUBLISH=1 creates the GitHub release v<VERSION> with the DMG (gh), after
# which committing and pushing site/appcast.xml offers it to every Reflex.
# The appcast is signed with the Sparkle EdDSA key in your login keychain
# (app/.build/artifacts/sparkle/Sparkle/bin/generate_keys; back it up with -x).
set -eu
cd "$(dirname "$0")/.."

identity=${DEVELOPER_ID:--}
if [ -n "${REFLEX_SKIP_DAEMON:-}" ]; then scripts/build-app.sh --app; else scripts/build-app.sh; fi

app=build/Reflex.app
version=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$app/Contents/Info.plist")
stamp=""
[ "$identity" != "-" ] && stamp="--timestamp"

echo "signing ($identity)"
mic="$app/Contents/PlugIns/ReflexMicrophone.driver"
codesign --force --options runtime $stamp --sign "$identity" "$mic/Contents/Helpers/ready"
codesign --force --options runtime $stamp --sign "$identity" "$mic"
fw="$app/Contents/Frameworks/Sparkle.framework/Versions/B"
codesign --force --options runtime $stamp --sign "$identity" "$fw/Autoupdate"
codesign --force --options runtime $stamp --sign "$identity" "$fw/Updater.app"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Frameworks/Sparkle.framework"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/reflexd"
[ -f "$app/Contents/Resources/reflex-voice-core" ] && codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/reflex-voice-core"
[ -f "$app/Contents/Resources/libgdp_wired_ffi.dylib" ] && codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/libgdp_wired_ffi.dylib"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/reflex-viewer"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/reflex-host-audio"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/cua-driver"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/reflex-keys"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/scripts/reflex-link"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/scripts/reflex-stream-native"
codesign --force --options runtime $stamp --sign "$identity" "$app/Contents/Resources/scripts/reflex-helper"
gzip -nc "$app/Contents/Resources/scripts/reflex-helper" > "$app/Contents/Resources/scripts/reflex-helper.gz"

# Embed Developer ID provisioning profiles and sign the Reflex Camera CMIOExtension
# when signing with a Developer ID certificate.
app_entitlements="scripts/Reflex.entitlements"
cam_ext="$app/Contents/Library/SystemExtensions/dev.reflex.app.camera.systemextension"
prov_app="${PROVISION_APP:-$HOME/.config/reflex/signing/Reflex.provisionprofile}"
prov_cam="${PROVISION_CAMERA:-$HOME/.config/reflex/signing/ReflexCamera.provisionprofile}"
if [ "$identity" != "-" ] && [ -f "$prov_app" ] && [ -f "$prov_cam" ] && [ -d "$cam_ext" ]; then
  echo "embedding Developer ID profiles for Reflex Camera CMIOExtension"
  cp "$prov_cam" "$cam_ext/Contents/embedded.provisionprofile"
  cp "$prov_app" "$app/Contents/embedded.provisionprofile"
  codesign --force --options runtime $stamp --entitlements scripts/ReflexCamera.entitlements --sign "$identity" "$cam_ext"
  app_entitlements="scripts/Reflex.DeveloperID.entitlements"
elif [ -d "$cam_ext" ]; then
  codesign --force --options runtime $stamp --sign "$identity" "$cam_ext"
fi

codesign --force --options runtime $stamp --entitlements "$app_entitlements" --sign "$identity" "$app"
codesign --verify --deep --strict "$app"

dmg=build/Reflex-$version.dmg
stage=$(mktemp -d)
cp -R "$app" "$stage/"
ln -s /Applications "$stage/Applications"
rm -f "$dmg"
hdiutil create -volname "Reflex" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$dmg" >/dev/null
rm -rf "$stage"
[ "$identity" != "-" ] && codesign --force $stamp --sign "$identity" "$dmg"

if [ -n "${NOTARY_PROFILE:-}" ]; then
  [ "$identity" = "-" ] && { echo "notarizing needs DEVELOPER_ID"; exit 1; }
  echo "notarizing (a few minutes)"
  xcrun notarytool submit "$dmg" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$dmg"
  spctl --assess --type open --context context:primary-signature -v "$dmg"
fi
# The appcast: this version, signed for Sparkle, downloaded from its GitHub release.
tools=app/.build/artifacts/sparkle/Sparkle/bin
updates=$(mktemp -d)
cp "$dmg" "$updates/"
"$tools/generate_appcast" --download-url-prefix "https://github.com/monotykamary/reflex/releases/download/v$version/" \
  --link "https://reflex.farm/" -o site/appcast.xml "$updates"
rm -rf "$updates"

if [ -n "${PUBLISH:-}" ]; then
  [ -z "${NOTARY_PROFILE:-}" ] && { echo "publishing needs a notarized build (NOTARY_PROFILE)"; exit 1; }
  gh release create "v$version" "$dmg" --title "Reflex $version" --notes "Download Reflex-$version.dmg, open it, and drag Reflex to Applications."
fi
echo "released $dmg (appcast: site/appcast.xml)"
