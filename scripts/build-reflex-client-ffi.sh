#!/usr/bin/env bash
# Reproducible cross-platform FFI & WASM build script for `core/reflex-client`.
#
# Usage:
#   scripts/build-reflex-client-ffi.sh desktop [triple]
#       Build desktop native cdylib/staticlib via Prism Forge + cargo-portable + audit
#       (default triple: host rustc triple, e.g. aarch64-apple-darwin or x86_64-unknown-linux-gnu)
#   scripts/build-reflex-client-ffi.sh android
#       Generate UniFFI 0.28 Kotlin bindings + cross-compile arm64-v8a & x86_64 libreflex_client.so via cargo-ndk
#   scripts/build-reflex-client-ffi.sh apple
#       Generate UniFFI 0.28 Swift bindings + ReflexClientFFI.xcframework
#       (aarch64-apple-darwin via Forge + cargo-portable + audit; iOS/iOS-sim via Xcode iOS SDK)
#       and stage ios/ReflexiOS/Generated/{reflex_client.swift,reflex_wire.swift}
#       + ios/Frameworks/ReflexClientFFI.xcframework (disable staging with IOS_STAGE_FFI=0)
#   scripts/build-reflex-client-ffi.sh wasm
#       Build wasm32-unknown-unknown release bundle
#   scripts/build-reflex-client-ffi.sh all
#       Run all targets supported by the current host OS
#
# Honors Reflex's shared Rust build conventions (matching scripts/rust-build.sh,
# jev-fabric/scripts/build-rust.mjs, and pi-fabric/scripts/rust-builder.mjs):
#   REFLEX_RUST_BUILD=auto|forge|portable|cargo   (default: auto)
#   REFLEX_AUDIT_NATIVE=0|1                       (default: 0; always audited for forge/portable)
#   CARGO_TARGET_DIR   Custom Cargo target directory (e.g. /data/target on build boxes)
#   ANDROID_NDK_HOME   Path to Android NDK (auto-detected from $ANDROID_HOME/ndk/* if unset)
#   DEVELOPER_DIR      Xcode Developer dir for Apple builds (default: /Applications/Xcode.app/Contents/Developer)
#   DESKTOP_OUT_DIR    Output directory for desktop native libs (default: core/build/desktop)
#   APPLE_OUT_DIR      Output directory for Swift bindings + XCFramework (default: core/build/apple)
#   WASM_OUT_DIR       Output directory for WASM artifact (default: core/build/wasm)

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CORE_DIR="$ROOT/core"
MANIFEST="$CORE_DIR/Cargo.toml"
TARGET_DIR="${CARGO_TARGET_DIR:-$CORE_DIR/target}"
export CARGO_TARGET_DIR="$TARGET_DIR"

MODE="${REFLEX_RUST_BUILD:-auto}"
AUDIT="${REFLEX_AUDIT_NATIVE:-0}"

case "$MODE" in
    auto|forge|portable|cargo) ;;
    *) echo "Invalid REFLEX_RUST_BUILD=$MODE (expected auto|forge|portable|cargo)" >&2; exit 2 ;;
esac
case "$AUDIT" in
    0|1) ;;
    *) echo "REFLEX_AUDIT_NATIVE must be 0 or 1" >&2; exit 2 ;;
esac

# Prefer Prism Forge and rustup toolchains ahead of single-target system/Homebrew binaries.
if [ -d "${FORGE_HOME:-$HOME/.forge}/bin" ]; then
    export PATH="${FORGE_HOME:-$HOME/.forge}/bin:$PATH"
fi
if [ -d "$HOME/.cargo/bin" ]; then
    export PATH="$HOME/.cargo/bin:$PATH"
fi

log() {
    printf '[reflex-ffi] %s\n' "$*" >&2
}

fail() {
    log "ERROR: $*"
    exit 1
}

[ -f "$CORE_DIR/Cargo.lock" ] || fail "Missing $CORE_DIR/Cargo.lock"

# Probe cargo-portable and Prism Forge identically to scripts/rust-build.sh.
PORTABLE=""
if [ "$MODE" != "cargo" ] || [ "$AUDIT" = "1" ]; then
    if command -v cargo-portable >/dev/null 2>&1 && cargo portable --version >/dev/null 2>&1; then
        PORTABLE="yes"
    elif [ "$MODE" != "auto" ] || [ "$AUDIT" = "1" ]; then
        fail "cargo-portable is required for REFLEX_RUST_BUILD=$MODE REFLEX_AUDIT_NATIVE=$AUDIT"
    fi
fi

FORGE=""
FORGE_VERSION=""
if [ -n "$PORTABLE" ] && { [ "$MODE" = "auto" ] || [ "$MODE" = "forge" ]; }; then
    # Foundry also ships a `forge`; only Prism Forge answers --forge-version.
    for cmd in rforge forge "${FORGE_HOME:-$HOME/.forge}/bin/rforge" "${FORGE_HOME:-$HOME/.forge}/bin/forge"; do
        candidate="$(command -v "$cmd" 2>/dev/null || true)"
        [ -n "$candidate" ] && [ -x "$candidate" ] || continue
        version="$("$candidate" --forge-version 2>&1 || true)"
        if printf '%s\n' "$version" | grep -Eiq '^(prism )?r?forge v?[0-9]+\.'; then
            FORGE="$candidate"
            FORGE_VERSION="$(printf '%s\n' "$version" | head -n 1)"
            break
        fi
    done
    if [ -z "$FORGE" ] && [ "$MODE" = "forge" ]; then
        fail "Prism Forge not found (rforge or forge --forge-version). Install via: curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/0xtlt/forge/main/install.sh | sh"
    fi
fi

host_triple() {
    rustc -vV | sed -n 's/^host: //p'
}

cdylib_name_for_target() {
    case "$1" in
        *-apple-darwin) echo "libreflex_client.dylib" ;;
        *-windows-*)    echo "reflex_client.dll" ;;
        *)              echo "libreflex_client.so" ;;
    esac
}

staticlib_name_for_target() {
    case "$1" in
        *-windows-msvc) echo "reflex_client.lib" ;;
        *)              echo "libreflex_client.a" ;;
    esac
}

is_portable_desktop_target() {
    case "$1" in
        aarch64-apple-darwin|x86_64-apple-darwin|x86_64-unknown-linux-gnu|aarch64-unknown-linux-gnu|x86_64-unknown-linux-musl|aarch64-unknown-linux-musl)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

audit_desktop_artifact() {
    local driver="$1" artifact="$2" target="$3"
    if [ "$driver" != "cargo" ] || [ "$AUDIT" = "1" ]; then
        if [ -n "$PORTABLE" ]; then
            log "auditing $driver artifact ($target): $artifact"
            cargo portable audit "$artifact" --target "$target" || fail "cargo portable audit failed for $artifact ($target)"
        elif [ "$AUDIT" = "1" ]; then
            fail "REFLEX_AUDIT_NATIVE=1 requires cargo-portable"
        fi
    fi
}

# Build a desktop target via Prism Forge + cargo-portable SDK -> cargo-portable -> cargo,
# honoring REFLEX_RUST_BUILD strictness and running `cargo portable audit` on the cdylib.
# Publishes both staticlib and cdylib (if produced) into `out_dir`.
build_desktop_target() {
    local target="$1" out_dir="$2"
    shift 2
    local extra_args=("$@")

    is_portable_desktop_target "$target" || fail "Unsupported desktop target for Forge/cargo-portable: $target"

    if command -v rustup >/dev/null 2>&1; then
        rustup target add "$target" >/dev/null
    fi

    local cdylib_name staticlib_name
    cdylib_name="$(cdylib_name_for_target "$target")"
    staticlib_name="$(staticlib_name_for_target "$target")"

    # musl defaults to +crt-static which disables cdylib unless -crt-static is passed.
    local extra_rustflags=""
    case "$target" in
        *-linux-musl)
            extra_rustflags="-C target-feature=-crt-static"
            ;;
    esac

    local used_driver=""
    local built_dir=""

    # 1. Prism Forge with sanitized cargo-portable SDK environment (never eval/source).
    if [ -n "$FORGE" ] && { [ "$MODE" = "auto" ] || [ "$MODE" = "forge" ]; }; then
        local forge_dir="$TARGET_DIR/forge"
        local forge_release="$forge_dir/$target/release"
        rm -f "$forge_release/$cdylib_name" "$forge_release/$staticlib_name"
        log "building $target with Prism Forge ($FORGE_VERSION) + cargo-portable SDK"
        if (
            cd "$CORE_DIR"
            export CARGO_TARGET_DIR="$forge_dir"
            if [ -n "$extra_rustflags" ]; then
                export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }$extra_rustflags"
            fi
            python3 - "$FORGE" "$target" "${extra_args[@]}" <<'PY'
import json, os, subprocess, sys
forge, target, *extra = sys.argv[1:]
res = subprocess.run(["cargo", "portable", "env", "--json", "--target", target], stdout=subprocess.PIPE)
if res.returncode:
    sys.exit(res.returncode)
sdk = json.loads(res.stdout)
env = os.environ.copy()
for name, value in sdk["env"].items():
    if not name.startswith(("CARGO_TARGET_", "CC_", "CXX_", "CFLAGS_", "CXXFLAGS_",
                            "AR_", "RANLIB_", "NM_", "CXXSTDLIB_", "PKG_CONFIG_",
                            "CMAKE_", "BINDGEN_", "SDKROOT", "MACOSX_DEPLOYMENT_TARGET")):
        sys.exit("unsupported portable SDK variable: " + name)
    env[name] = value
paths = sdk["path_prepend"] + os.get_exec_path() + sdk["path_append"]
env["PATH"] = os.pathsep.join(paths)
os.execve(forge, [forge, "build", "--locked", "--release", "--target", target,
                  "-p", "reflex-client", "--lib", *extra], env)
PY
        ) && [ -s "$forge_release/$cdylib_name" ] && [ -s "$forge_release/$staticlib_name" ]; then
            used_driver="forge"
            built_dir="$forge_release"
        elif [ "$MODE" = "forge" ]; then
            fail "Prism Forge build failed for $target (strict REFLEX_RUST_BUILD=forge; no fallback)"
        else
            log "Prism Forge build failed for $target, falling back to next driver"
        fi
    fi

    # 2. cargo-portable build
    if [ -z "$used_driver" ] && [ -n "$PORTABLE" ] && [ "$MODE" != "cargo" ]; then
        local port_dir="$TARGET_DIR/portable"
        local port_release="$port_dir/$target/release"
        rm -f "$port_release/$cdylib_name" "$port_release/$staticlib_name"
        log "building $target with cargo-portable"
        if (
            cd "$CORE_DIR"
            export CARGO_TARGET_DIR="$port_dir"
            if [ -n "$extra_rustflags" ]; then
                export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }$extra_rustflags"
            fi
            cargo portable build --locked --release --target "$target" -p reflex-client --lib "${extra_args[@]}"
        ) && [ -s "$port_release/$cdylib_name" ] && [ -s "$port_release/$staticlib_name" ]; then
            used_driver="portable"
            built_dir="$port_release"
        elif [ "$MODE" = "portable" ]; then
            fail "cargo portable build failed for $target (strict REFLEX_RUST_BUILD=portable; no fallback)"
        else
            log "cargo portable build failed for $target, falling back to cargo"
        fi
    fi

    # 3. Standard cargo fallback (only permitted in auto or cargo mode)
    if [ -z "$used_driver" ]; then
        [ "$MODE" = "auto" ] || [ "$MODE" = "cargo" ] || fail "no permitted driver succeeded for $target"
        local std_release="$TARGET_DIR/$target/release"
        log "building $target with cargo"
        (
            cd "$CORE_DIR"
            if [ -n "$extra_rustflags" ]; then
                export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }$extra_rustflags"
            fi
            cargo build --locked --release --target "$target" -p reflex-client --lib "${extra_args[@]}"
        )
        [ -s "$std_release/$cdylib_name" ] && [ -s "$std_release/$staticlib_name" ] || fail "missing desktop artifacts in $std_release"
        used_driver="cargo"
        built_dir="$std_release"
    fi

    audit_desktop_artifact "$used_driver" "$built_dir/$cdylib_name" "$target"

    mkdir -p "$out_dir"
    cp -f "$built_dir/$cdylib_name" "$out_dir/$cdylib_name"
    cp -f "$built_dir/$staticlib_name" "$out_dir/$staticlib_name"
    log "published $out_dir/{$cdylib_name,$staticlib_name} via $used_driver"
}

ensure_bindgen() {
    log "Building host reflex-client cdylib and uniffi-bindgen CLI..."
    cargo build --locked --manifest-path "$MANIFEST" -p reflex-client --lib
    cargo build --locked --manifest-path "$MANIFEST" -p reflex-client --features bindgen-cli --bin uniffi-bindgen
}

build_desktop() {
    local target="${1:-$(host_triple)}"
    local out_dir="${DESKTOP_OUT_DIR:-$CORE_DIR/build/desktop}/$target"
    log "=== Desktop Native Build ($target, mode=$MODE audit=$AUDIT) ==="
    build_desktop_target "$target" "$out_dir"
    ls -lh "$out_dir/"
    log "Desktop build complete."
}

build_android() {
    log "=== Android FFI Build (UniFFI Kotlin + arm64-v8a & x86_64 libreflex_client.so) ==="
    if [ -z "${ANDROID_NDK_HOME:-}" ]; then
        if [ -n "${ANDROID_HOME:-}" ] && [ -d "$ANDROID_HOME/ndk" ]; then
            ANDROID_NDK_HOME="$(ls -1d "$ANDROID_HOME"/ndk/* 2>/dev/null | sort -V | tail -n 1 || true)"
            export ANDROID_NDK_HOME
        fi
    fi
    if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "$ANDROID_NDK_HOME" ]; then
        fail "ANDROID_NDK_HOME is unset or missing"
    fi
    command -v cargo-ndk >/dev/null 2>&1 || fail "cargo-ndk is required for Android NDK cross-compilation"
    log "Using ANDROID_NDK_HOME=$ANDROID_NDK_HOME (Android NDK owns mobile sysroot)"

    if command -v rustup >/dev/null 2>&1; then
        rustup target add aarch64-linux-android x86_64-linux-android >/dev/null
    fi

    ensure_bindgen

    local ext host_lib kotlin_out jni_out
    ext="$(cdylib_name_for_target "$(host_triple)")"
    host_lib="$TARGET_DIR/debug/$ext"
    kotlin_out="$ROOT/android/src/main/java"
    jni_out="$ROOT/android/src/main/jniLibs"

    log "Generating UniFFI 0.28 Kotlin bindings into $kotlin_out ..."
    rm -rf "$kotlin_out/uniffi/reflex_client" "$kotlin_out/uniffi/reflex_wire"
    (
        cd "$CORE_DIR"
        "$TARGET_DIR/debug/uniffi-bindgen" generate \
            --library "$host_lib" \
            --language kotlin \
            --config "$CORE_DIR/reflex-client/uniffi.toml" \
            --out-dir "$kotlin_out"
    )

    mkdir -p "$jni_out"
    log "Cross-compiling libreflex_client.so via cargo-ndk (arm64-v8a & x86_64, API 30+)..."
    (
        cd "$CORE_DIR"
        cargo ndk \
            -t arm64-v8a \
            -t x86_64 \
            -o "$jni_out" \
            --platform 30 \
            build --locked --release -p reflex-client --lib
    )

    ls -lh \
        "$kotlin_out/uniffi/reflex_client/reflex_client.kt" \
        "$kotlin_out/uniffi/reflex_wire/reflex_wire.kt" \
        "$jni_out/arm64-v8a/libreflex_client.so" \
        "$jni_out/x86_64/libreflex_client.so"
    log "Android FFI build complete."
}

build_apple() {
    log "=== Apple FFI Build (UniFFI Swift + ReflexClientFFI.xcframework) ==="
    if [ "$(uname -s)" != "Darwin" ]; then
        fail "Apple XCFramework builds must run on macOS (e.g. mini)"
    fi

    export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
    export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.0}"
    export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-14.0}"

    if ! command -v rustup >/dev/null 2>&1; then
        fail "rustup is required for Apple multi-target builds"
    fi
    rustup target add aarch64-apple-ios aarch64-apple-ios-sim aarch64-apple-darwin >/dev/null

    ensure_bindgen

    local out_dir swift_dir headers_dir libs_dir xcfw_path host_lib
    out_dir="${APPLE_OUT_DIR:-$CORE_DIR/build/apple}"
    swift_dir="$out_dir/swift"
    headers_dir="$out_dir/headers"
    libs_dir="$out_dir/libs"
    xcfw_path="$out_dir/ReflexClientFFI.xcframework"
    host_lib="$TARGET_DIR/debug/libreflex_client.dylib"

    rm -rf "$swift_dir" "$headers_dir" "$libs_dir" "$xcfw_path"
    mkdir -p "$swift_dir" "$headers_dir" "$libs_dir"

    log "Generating UniFFI 0.28 Swift bindings into $swift_dir ..."
    (
        cd "$CORE_DIR"
        "$TARGET_DIR/debug/uniffi-bindgen" generate \
            --library "$host_lib" \
            --language swift \
            --out-dir "$swift_dir"
    )

    # Combine both crate FFI headers + modulemaps so one XCFramework exposes
    # both `reflex_wireFFI` and `reflex_clientFFI` cleanly to Swift with a single
    # canonical RustBuffer/ForeignBytes/RustCallStatus definition shared via
    # Clang module import (preventing cross-module RustBuffer type mismatches).
    cp "$swift_dir/reflex_wireFFI.h" "$headers_dir/reflex_wireFFI.h"
    {
        printf '#pragma once\n'
        printf '#include "reflex_wireFFI.h"\n\n'
        cat "$swift_dir/reflex_clientFFI.h"
    } > "$headers_dir/reflex_clientFFI.h"
    {
        cat "$swift_dir/reflex_wireFFI.modulemap"
        printf '\n'
        cat "$swift_dir/reflex_clientFFI.modulemap"
    } > "$headers_dir/module.modulemap"

    # Desktop macOS slice uses Prism Forge + cargo-portable + cargo portable audit.
    build_desktop_target aarch64-apple-darwin "$libs_dir/aarch64-apple-darwin"

    # Mobile iOS & iOS Simulator slices use Xcode iOS SDK sysroots directly.
    for triple in aarch64-apple-ios aarch64-apple-ios-sim; do
        log "building $triple with Xcode iOS SDK (cargo --locked --release)"
        cargo build --locked --release --manifest-path "$MANIFEST" -p reflex-client --lib --target "$triple"
        mkdir -p "$libs_dir/$triple"
        cp -f "$TARGET_DIR/$triple/release/libreflex_client.a" "$libs_dir/$triple/libreflex_client.a"
    done

    log "Packaging $xcfw_path ..."
    xcodebuild -create-xcframework \
        -library "$libs_dir/aarch64-apple-ios/libreflex_client.a" -headers "$headers_dir" \
        -library "$libs_dir/aarch64-apple-ios-sim/libreflex_client.a" -headers "$headers_dir" \
        -library "$libs_dir/aarch64-apple-darwin/libreflex_client.a" -headers "$headers_dir" \
        -output "$xcfw_path"

    if [ "${IOS_STAGE_FFI:-1}" = "1" ] && [ -d "$ROOT/ios/ReflexiOS" ]; then
        local ios_generated_dir="$ROOT/ios/ReflexiOS/Generated"
        local ios_frameworks_dir="$ROOT/ios/Frameworks"
        local ios_xcfw="$ios_frameworks_dir/ReflexClientFFI.xcframework"
        log "Staging UniFFI Swift bindings into $ios_generated_dir and XCFramework into $ios_xcfw ..."
        mkdir -p "$ios_generated_dir" "$ios_frameworks_dir"
        cp -f "$swift_dir/reflex_client.swift" "$ios_generated_dir/reflex_client.swift"
        cp -f "$swift_dir/reflex_wire.swift" "$ios_generated_dir/reflex_wire.swift"
        rm -rf "$ios_xcfw"
        cp -R "$xcfw_path" "$ios_xcfw"
        ls -lh "$ios_generated_dir/reflex_client.swift" "$ios_generated_dir/reflex_wire.swift"
        ls -ld "$ios_xcfw"
    fi

    ls -lh "$swift_dir/reflex_client.swift" "$swift_dir/reflex_wire.swift"
    ls -ld "$xcfw_path"
    log "Apple XCFramework build complete."
}

build_wasm() {
    log "=== WASM Build (wasm32-unknown-unknown) ==="
    if command -v rustup >/dev/null 2>&1; then
        rustup target add wasm32-unknown-unknown >/dev/null
    fi

    local out_dir
    out_dir="${WASM_OUT_DIR:-$CORE_DIR/build/wasm}"
    cargo build --locked --release --manifest-path "$MANIFEST" \
        -p reflex-client --lib \
        --target wasm32-unknown-unknown \
        --no-default-features --features wasm

    mkdir -p "$out_dir"
    cp -f "$TARGET_DIR/wasm32-unknown-unknown/release/reflex_client.wasm" "$out_dir/reflex_client.wasm"

    if command -v wasm-bindgen >/dev/null 2>&1; then
        log "Running wasm-bindgen --target web into $out_dir/pkg ..."
        wasm-bindgen --target web --out-dir "$out_dir/pkg" "$out_dir/reflex_client.wasm"
    fi

    ls -lh "$out_dir/reflex_client.wasm"
    log "WASM build complete."
}

usage() {
    echo "Usage: $0 [desktop [triple]|android|apple|wasm|all]" >&2
    exit 2
}

subcmd="${1:-all}"
shift || true
case "$subcmd" in
    desktop) build_desktop "${1:-}" ;;
    android) build_android ;;
    apple)   build_apple ;;
    wasm)    build_wasm ;;
    all)
        build_desktop
        build_wasm
        if [ "$(uname -s)" = "Darwin" ]; then
            build_apple
        fi
        if command -v cargo-ndk >/dev/null 2>&1 && [ -n "${ANDROID_NDK_HOME:-${ANDROID_HOME:-}}" ]; then
            build_android
        fi
        ;;
    *) usage ;;
esac
