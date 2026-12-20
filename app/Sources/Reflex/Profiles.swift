import Foundation

/// Harness profiles (`reflex profile`): one harness signed in to another
/// account, named "claude[tom]". Its login and sessions are its own (in
/// ~/.reflex/profiles/<harness>/<name>/), everything else is shared. Reflex
/// starts an agent in one through `reflex profile run`, so a machine's
/// default profile applies to a bare "claude" there too.
enum Profiles {
    /// "claude" with nil or "" → "claude"; with "tom" → "claude[tom]".
    static func spec(_ kind: String, _ profile: String?) -> String {
        guard let p = profile, !p.isEmpty else { return kind }
        return "\(kind)[\(p)]"
    }

    /// "claude[tom]" → ("claude", "tom"); "claude" → ("claude", "").
    static func split(_ spec: String) -> (kind: String, profile: String) {
        guard spec.hasSuffix("]"), let open = spec.firstIndex(of: "[") else { return (spec, "") }
        return (String(spec[..<open]), String(spec[spec.index(after: open)..<spec.index(before: spec.endIndex)]))
    }

    /// Whether a session or agent is what "/claude" or "/claude[tom]" picks:
    /// a bare harness any of its, a profile only that profile's.
    static func matches(_ wanted: String, kind: String, profile: String?) -> Bool {
        let (k, p) = split(wanted)
        guard k == kind else { return false }
        return p.isEmpty || p == (profile ?? "")
    }

    /// This Mac's profiles, as specs, sorted.
    static func local(home: String = NSHomeDirectory()) -> [String] {
        let root = home + "/.reflex/profiles"
        let fm = FileManager.default
        var out: [String] = []
        for h in ["claude", "codex", "agy", "pi", "pi-fabric", "opencode", "amp", "grok"] {  // (reflex profile's)
            let names = (try? fm.contentsOfDirectory(atPath: "\(root)/\(h)")) ?? []
            for n in names.sorted() where !n.hasPrefix(".") {
                var dir: ObjCBool = false
                if fm.fileExists(atPath: "\(root)/\(h)/\(n)", isDirectory: &dir), dir.boolValue { out.append(spec(h, n)) }
            }
        }
        return out
    }

    /// Harnesses that don't require a Reflex profile: still offered bare
    /// ("pi", "pi-fabric", "opencode", "amp") even when other harnesses have profiles, unless they
    /// have signed-in profiles of their own.
    static let bareAllowed = ["pi", "pi-fabric", "opencode", "amp"]

    /// What new sessions can start with: this Mac's profiles, in Reflex's
    /// harness order, only those signed in where that is known (`signedIn`).
    /// Your own logins (a bare harness) aren't offered while any profile is:
    /// only on a Mac with no profile yet — except `bareAllowed` (`pi`,
    /// `opencode`), which are offered bare when they have no profile of their own.
    static func choices(signedIn: Set<String>? = nil, home: String = NSHomeDirectory()) -> [String] {
        choices(from: local(home: home), signedIn: signedIn)
    }

    static func choices(from profiles: [String], signedIn: Set<String>? = nil) -> [String] {
        let order = ProfilesModel.harnesses
        let rank = { (x: String) in (order.firstIndex(of: split(x).kind) ?? order.count, x) }
        let ps = profiles.filter { signedIn?.contains($0) ?? true }
        if ps.isEmpty { return Onboarding.harnesses }
        let bare = bareAllowed.filter { h in !ps.contains { split($0).kind == h } }
        return (ps + bare).sorted { rank($0) < rank($1) }
    }

    /// Bare commands use the destination's defaults. Named choices come
    /// only from its profile list, independent of logins on this Mac.
    static func remoteChoices(_ profiles: [String]) -> [String] {
        let specs = Set(profiles)
        return ProfilesModel.harnesses.flatMap { kind in
            [kind] + specs.filter { split($0).kind == kind && !split($0).profile.isEmpty }.sorted()
        }
    }

    /// This Mac's default profile for each harness (`reflex profile default`:
    /// ~/.reflex/profiles/defaults, "claude tom" lines).
    static func defaults(home: String = NSHomeDirectory()) -> [String: String] {
        let text = (try? String(contentsOfFile: home + "/.reflex/profiles/defaults", encoding: .utf8)) ?? ""
        var out: [String: String] = [:]
        for line in text.split(separator: "\n") {
            let w = line.split(separator: " ", omittingEmptySubsequences: true)
            if w.count == 2 { out[String(w[0])] = String(w[1]) }
        }
        return out
    }

    /// A stored default as one of `choices()`: a harness's default profile
    /// here (else its first) for a bare one or a profile that is gone, and
    /// for a harness with no profile at all, Claude's.
    static func resolve(_ stored: String, home: String = NSHomeDirectory()) -> String {
        let options = choices(home: home)
        if options.contains(stored) { return stored }
        let d = defaults(home: home)
        func of(_ kind: String) -> String? {
            let mine = options.filter { split($0).kind == kind }
            if let p = d[kind], mine.contains(spec(kind, p)) { return spec(kind, p) }
            return mine.first
        }
        return of(split(stored).kind) ?? of("claude") ?? options.first ?? stored
    }
}
