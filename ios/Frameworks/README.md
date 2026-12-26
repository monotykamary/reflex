# ReflexClientFFI.xcframework

`ReflexClientFFI.xcframework` is a gitignored binary artifact built from `core/reflex-client` (UniFFI 0.28 + formally verified `gdp-wired` Rust core).

## Build & Stage

Run from the repository root on a macOS build host with Xcode and Rust toolchains (`aarch64-apple-ios`, `aarch64-apple-ios-sim`, `aarch64-apple-darwin`):

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  REFLEX_RUST_BUILD=portable \
  REFLEX_AUDIT_NATIVE=1 \
  ./scripts/build-reflex-client-ffi.sh apple

(cd mobile && npm ci)
cd ios
xcodegen generate
pod install
xcodebuild -workspace ReflexiOS.xcworkspace -scheme ReflexiOS \
  -destination 'generic/platform=iOS Simulator' build
```

This stages:
- `ios/Frameworks/ReflexClientFFI.xcframework` (gitignored binary XCFramework)
- `ios/ReflexiOS/Generated/reflex_client.swift`
- `ios/ReflexiOS/Generated/reflex_wire.swift`

The application uses CocoaPods 1.16.2 to integrate React Native. Run
`pod install` after regenerating the Xcode project. Open `ReflexiOS.xcworkspace`
in Xcode and allow the pinned SwiftTerm build information plugin. Both Debug and
Release builds bundle JavaScript and logo assets from the repository, so the
simulator and device can launch without a Metro server. The Swift package
alone does not include the application host.

## Paired web smoke test

Use a disposable simulator. This test replaces its saved pairing with the
loopback fixture on port 19645. The fixture serves the real built web app and
its stream overlay over a placeholder canvas. It never starts a Mac capture.

From the repository root, build the web assets and leave the fixture running
in one terminal. Use a dummy test token, never a pairing credential.

```bash
(cd frontend && bun run build)
REFLEX_SIM_FIXTURE_TOKEN=simulator-test bun scripts/visual-parity/server.js
```

In another terminal, after workspace setup, run from `ios/`. Set `SIMULATOR_ID`
to the UDID of an iPhone or iPad simulator from `xcrun simctl list devices`.

```bash
dest="platform=iOS Simulator,id=$SIMULATOR_ID"
xcodebuild -workspace ReflexiOS.xcworkspace -scheme ReflexiOS -configuration Debug \
  -destination "$dest" -derivedDataPath build/Paired build-for-testing
run=$(ls -t build/Paired/Build/Products/ReflexiOS_*xctestrun | head -1)
plutil -replace MobileUITests.EnvironmentVariables.REFLEX_SIM_FIXTURE_TOKEN \
  -string simulator-test "$run"
xcodebuild test-without-building -xctestrun "$run" -destination "$dest" \
  -only-testing:MobileUITests/Mobile/testPairedWebSurfaces
```

The UI test is skipped without the fixture token. It checks the iPad landscape
split, New / Resume, Feed comments, Back navigation and stream entry and exit.
The Xcode test results include screenshots. Stop the fixture with Control-C.
