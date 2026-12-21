#!/bin/sh
# Regression tests for Profiles.choices and Profiles.resolve:
# bare pi, pi-fabric, opencode and amp remain available when other harnesses have profiles,
# unless they have signed-in profiles of their own.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

cat > "$d/stub.swift" <<'SWIFT'
import Foundation
enum ProfilesModel {
    nonisolated static let harnesses = ["claude", "codex", "agy", "pi", "pi-fabric", "opencode", "amp", "grok"]
}
enum Onboarding {
    nonisolated static let harnesses = ["claude", "codex", "pi", "pi-fabric", "grok", "opencode", "amp", "agy"]
}
SWIFT

cat > "$d/main.swift" <<'SWIFT'
import Foundation

// 1. Other harnesses have profiles, pi/pi-fabric/opencode do not -> bare choices offered in harness order.
let c1 = Profiles.choices(
    from: ["agy[tom]", "agy[mono]", "claude[tom]", "codex[tom]"],
    signedIn: ["claude[tom]", "codex[tom]", "agy[mono]", "agy[tom]"]
)
precondition(c1 == ["claude[tom]", "codex[tom]", "agy[mono]", "agy[tom]", "pi", "pi-fabric", "opencode", "amp"], "c1: \(c1)")

// 2. Unknown signedIn (nil) still offers bare pi/pi-fabric/opencode alongside local profiles.
let c2 = Profiles.choices(from: ["claude[tom]", "agy[tom]"], signedIn: nil)
precondition(c2 == ["claude[tom]", "agy[tom]", "pi", "pi-fabric", "opencode", "amp"], "c2: \(c2)")

// 3. When pi has a signed-in profile, bare pi is not duplicated; bare pi-fabric & opencode remain.
let c3 = Profiles.choices(
    from: ["claude[tom]", "pi[work]"],
    signedIn: ["claude[tom]", "pi[work]"]
)
precondition(c3 == ["claude[tom]", "pi[work]", "pi-fabric", "opencode", "amp"], "c3: \(c3)")

// 4. When pi's profile is signed out, bare pi is still offered.
let c4 = Profiles.choices(
    from: ["claude[tom]", "pi[work]"],
    signedIn: ["claude[tom]"]
)
precondition(c4 == ["claude[tom]", "pi", "pi-fabric", "opencode", "amp"], "c4: \(c4)")

// 5. No signed-in profiles -> full Onboarding.harnesses fallback.
let c5 = Profiles.choices(from: [], signedIn: nil)
precondition(c5 == Onboarding.harnesses, "c5: \(c5)")

// Machine-first selection keeps bare defaults alongside the destination's profiles.
let remote = Profiles.remoteChoices(["agy[tom]", "agy[mono]", "agy[tom]", "codex[work]", "unknown[x]"])
precondition(remote.filter { $0.hasPrefix("agy") } == ["agy", "agy[mono]", "agy[tom]"])
precondition(remote.contains("codex[work]") && !remote.contains("codex[tom]") && !remote.contains("unknown[x]"))
precondition(Profiles.remoteChoices([]) == ProfilesModel.harnesses)

// 6. Real filesystem local() + defaults() + resolve() with temp HOME.
let home = CommandLine.arguments[1]
let c6 = Profiles.choices(home: home)
precondition(c6 == ["claude[tom]", "codex[tom]", "agy[tom]", "pi", "pi-fabric", "opencode", "amp"], "c6: \(c6)")
precondition(Profiles.resolve("pi", home: home) == "pi", "resolve pi: \(Profiles.resolve("pi", home: home))")
precondition(Profiles.resolve("pi-fabric", home: home) == "pi-fabric", "resolve pi-fabric: \(Profiles.resolve("pi-fabric", home: home))")
precondition(Profiles.resolve("opencode", home: home) == "opencode", "resolve opencode: \(Profiles.resolve("opencode", home: home))")
precondition(Profiles.resolve("claude", home: home) == "claude[tom]", "resolve claude: \(Profiles.resolve("claude", home: home))")
precondition(Profiles.resolve("amp", home: home) == "amp", "resolve amp: \(Profiles.resolve("amp", home: home))")

print("Profiles.choices: ok")
SWIFT

CLANG_MODULE_CACHE_PATH="${CLANG_MODULE_CACHE_PATH:-$d/clang-cache}" \
  swiftc -o "$d/profiles-test" "$d/stub.swift" "$root/app/Sources/Reflex/HarnessCapabilities.generated.swift" "$root/app/Sources/Reflex/Profiles.swift" "$d/main.swift"

HOME_DIR="$d/home"
mkdir -p \
  "$HOME_DIR/.reflex/profiles/claude/tom" \
  "$HOME_DIR/.reflex/profiles/codex/tom" \
  "$HOME_DIR/.reflex/profiles/agy/tom"
printf 'claude tom\n' > "$HOME_DIR/.reflex/profiles/defaults"

"$d/profiles-test" "$HOME_DIR"
