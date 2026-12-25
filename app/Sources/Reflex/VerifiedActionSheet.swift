import SwiftUI

struct VerifiedActionSheet: View {
    let target: String
    let revision: Int
    let title: String
    @Environment(\.dismiss) private var dismiss
    @State private var publicKey: String?
    @State private var busy = true
    @State private var message: String?
    @State private var saved = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Sign an instruction", systemImage: "touchid").font(.title2.bold())
            Text(title).lineLimit(3)
            Text("\(target)  ·  revision \(revision)").font(.system(.body, design: .monospaced))
                .textSelection(.enabled)
            Text("Touch ID records an instruction for this post on this Mac. A connected handler decides whether to act.")
            if let publicKey {
                Text("Enroll this public key with your handler before use.").font(.callout)
                Text(publicKey).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Copy public key") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(publicKey, forType: .string)
                }
            }
            if let message { Text(message).foregroundStyle(saved ? Color.green : .secondary) }
            HStack {
                Button(saved ? "Done" : "Cancel") { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
                Spacer()
                if busy { ProgressView().controlSize(.small) }
                else if !saved {
                    if let publicKey {
                        Button("Sign Stop", role: .destructive) { submit(.stop, key: publicKey) }
                        Button("Sign Resume") { submit(.resume, key: publicKey) }
                    } else if message == nil {
                        Button("Create Touch ID key") {
                            guard !busy else { return }
                            busy = true
                            Task { await enroll(create: true) }
                        }
                    }
                }
            }
        }
        .padding(24).frame(width: 440)
        .interactiveDismissDisabled(busy)
        .task { await enroll(create: false) }
    }

    private func enroll(create: Bool) async {
        busy = true
        defer { busy = false }
        do { publicKey = try await Blocking.run { try VerifiedAction.enrollment(create: create) } }
        catch { message = error.localizedDescription }
    }

    private func submit(_ choice: VerifiedAction.Choice, key: String) {
        guard !busy, !saved else { return }
        busy = true
        message = nil
        let action = VerifiedAction(targetId: target, revision: revision, action: choice)
        let directory = Settings.supportDir
        Task {
            defer { busy = false }
            do {
                try await Blocking.run { try action.sign(expectedKey: key, directory: directory) }
                saved = true
                message = "Signed \(choice.rawValue) instruction saved locally."
            } catch { message = error.localizedDescription }
        }
    }
}
