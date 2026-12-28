import Foundation

/// The helper needs only the folders the user wants to share. A lookup
/// failure isn't a denial, and a missing folder has no switch to fix.
struct FolderCheck: Equatable, Sendable {
    static let pane = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders"
    static let folders = ["Desktop", "Documents", "Downloads"]
    enum Status: String, Sendable { case readable, unavailable, missing }
    let results: [String: Status]

    // Run under the same Herdr Core that fetches files. Return no filenames.
    static let probe = """
    for d in \(folders.joined(separator: " ")); do
      if [ ! -e "$HOME/$d" ]; then state=missing
      elif [ -d "$HOME/$d" ] && /bin/ls -f "$HOME/$d" >/dev/null 2>&1; then state=readable
      else state=unavailable; fi
      echo "reflex-folder $d $state"
    done
    """

    init?(code: Int32, output: String) {
        guard code == 0 else { return nil }
        var parsed = [String: Status]()
        for line in output.split(whereSeparator: \.isNewline) {
            let fields = line.split(separator: " ").map(String.init)
            guard fields.first == "reflex-folder" else { continue }
            guard fields.count == 3, Self.folders.contains(fields[1]),
                  parsed[fields[1]] == nil, let status = Status(rawValue: fields[2]) else { return nil }
            parsed[fields[1]] = status
        }
        guard parsed.count == Self.folders.count else { return nil }
        results = parsed
    }

    var complete: Bool { results.values.allSatisfy { $0 == .readable } }
    var summary: String {
        if complete { return "Desktop, Documents and Downloads are readable." }
        return Self.folders.map { folder in
            let label = switch results[folder] {
            case .readable: "ready"
            case .unavailable: "unreadable"
            default: "not found"
            }
            return "\(folder) \(label)"
        }.joined(separator: " · ")
    }

    // The installer symlinks the command into an app. macOS lists the
    // enclosing bundle separately from any older standalone executable.
    static func target(_ binary: URL) -> URL {
        let macOS = binary.deletingLastPathComponent()
        let contents = macOS.deletingLastPathComponent()
        let app = contents.deletingLastPathComponent()
        if macOS.lastPathComponent == "MacOS", contents.lastPathComponent == "Contents",
           app.pathExtension == "app" { return app }
        return binary
    }
}
