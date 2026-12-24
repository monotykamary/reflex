# ReflexClientFFI.xcframework

`ReflexClientFFI.xcframework` is a gitignored binary artifact built from `core/reflex-client` (UniFFI 0.28 + formally verified `gdp-wired` Rust core).

## Build & Stage

Run from the repository root on a macOS build host with Xcode and Rust toolchains (`aarch64-apple-ios`, `aarch64-apple-ios-sim`, `aarch64-apple-darwin`):

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  REFLEX_RUST_BUILD=portable \
  REFLEX_AUDIT_NATIVE=1 \
  ./scripts/build-reflex-client-ffi.sh apple

cd ios && xcodegen generate
```

This stages:
- `ios/Frameworks/ReflexClientFFI.xcframework` (gitignored binary XCFramework)
- `ios/ReflexiOS/Generated/reflex_client.swift`
- `ios/ReflexiOS/Generated/reflex_wire.swift`
