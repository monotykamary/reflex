import PhotosUI
import ReflexShared
import SwiftUI

// The daemon carries a profile separately from kind. Preserve both without
// changing the shared UniFFI action record or dropping remote session metadata.
struct AskRanking: Decodable {
    struct Action: Decodable {
        let type: String
        var pane, cwd, kind, profile, text, session, mode: String?

        func request(target: String, prompt: String, label: String) throws -> (String, [String: String]) {
            let message = text ?? prompt
            guard !message.isEmpty else { throw URLError(.badServerResponse) }
            let machine = target == "." ? "" : target
            switch type {
            case "prompt", "send":
                guard let pane, !pane.isEmpty, target.isEmpty || PaneAddress.machine(of: pane) == machine else {
                    throw URLError(.badServerResponse)
                }
                return ("/api/send", ["pane": pane, "text": message, "label": label.bare])
            case "spawn", "resume":
                guard let cwd, Place.path(cwd).hasPrefix("/") else { throw URLError(.badServerResponse) }
                let host = Place.machine(cwd)
                guard target.isEmpty || host.isEmpty || host == machine else { throw URLError(.badServerResponse) }
                let spec = ProfileSpec.split(kind ?? "")
                let destination = host.isEmpty ? Place.on(machine, cwd) : cwd
                var body = ["cwd": destination, "kind": spec.kind, "profile": profile ?? spec.profile, "text": message]
                if type == "resume" {
                    body["session"] = session ?? ""
                    body["mode"] = mode ?? "attach"
                    body["label"] = label.bare
                }
                return ("/api/" + type, body)
            default: throw URLError(.unsupportedURL)
            }
        }
    }
    struct Choice: Decodable {
        let bp: Int
        let label: String
        let action: Action
    }
    struct Decision: Decodable {
        let decision: String
        let action: Action?
        let label: String?
    }
    let ok: Bool
    var ranked: [Choice]?
    var decision: Decision?
    var error: String?
}

/// Native photos and daemon decisions stay on the device. React gets only
/// thumbnail previews, editable draft state and opaque candidate identifiers.
@MainActor @Observable
final class AskDraft {
    struct Attachment {
        let id = UUID().uuidString
        let thumbnail: String
        let preview: String
        let path: String
    }

    private struct Accepted: Decodable { let ok: Bool; let path: String? }
    private var ranking: Task<Void, Never>?
    private var choices: [AskRanking.Choice] = []
    private var decision: AskRanking.Decision?
    private var attachments: [Attachment] = []
    private var sending = false
    private var error = ""
    private var machine = ""
    private var text = ""
    private var stripped = ""
    private var harness = ""
    private var overrideTarget = ""
    private var target: String { overrideTarget.isEmpty ? (machine == "local" ? "." : machine) : overrideTarget }

    func snapshot(store: ReflexMobileStore) -> [String: Any] {
        let names = store.state.railAgents.map(\.machine) + store.desktops.filter { !$0.local }.map(\.id)
        let machines = ["local"] + Set(names.filter { !$0.isEmpty && $0 != "." && $0 != "local" }).sorted()
        let candidates = choices.enumerated().map { idx, choice in
            ["id": String(idx), "title": choice.label.bare, "detail": "\(choice.action.type) · \(choice.bp / 100)%"]
        }
        return ["text": text, "machine": machine, "machines": machines, "sending": sending,
                "error": error, "candidates": candidates,
                "images": attachments.map { ["id": $0.id, "thumbnail": $0.thumbnail] }]
    }

    func handle(_ action: [String: String], store: ReflexMobileStore) {
        guard !sending else { return }
        let id = action["id"] ?? ""
        error = ""
        switch action["type"] {
        case "draft":
            text = action["text"] ?? ""
            stripped = (action["prompt"] ?? text).trimmingCharacters(in: .whitespacesAndNewlines)
            overrideTarget = action["target"] ?? ""
            harness = ProfileSpec.spec(action["harness"] ?? "", action["profile"])
        case "machine": machine = id
        case "removeImage": attachments.removeAll { $0.id == id }
        case "submit":
            guard text.trimmingCharacters(in: .whitespacesAndNewlines) == action["text"],
                  machine == action["machine"] else { return }
            submit(id: id, store: store)
            return
        default: return
        }
        schedule(store)
    }

    private var prompt: String {
        ([stripped] + attachments.map(\.path)).joined(separator: " ")
    }

    func attach(_ item: PhotosPickerItem, store: ReflexMobileStore) async {
        guard !sending else { return }
        guard attachments.count < 4 else { error = "Attach up to four images."; return }
        sending = true
        defer { sending = false }
        do {
            guard let data = try await item.loadTransferable(type: Data.self),
                  let photo = UIImage(data: data),
                  let jpeg = photo.jpegData(compressionQuality: 0.88),
                  let small = photo.preparingThumbnail(of: CGSize(width: 128, height: 128))?.jpegData(compressionQuality: 0.7),
                  let preview = photo.preparingThumbnail(of: CGSize(width: 768, height: 768))?.jpegData(compressionQuality: 0.75)
            else { throw CocoaError(.fileReadCorruptFile) }
            func uri(_ data: Data) -> String { "data:image/jpeg;base64," + data.base64EncodedString() }
            let path: String
            if store.isDemoMode {
                path = "demo-image-\(attachments.count + 1).jpg"
            } else {
                guard store.askDraft === self, let client = store.makeDirectAPIClient() else { return }
                let upload = try await client.post("/api/upload", ["name": "image.jpg", "dataUrl": uri(jpeg)], as: Accepted.self)
                guard upload.ok, let uploaded = upload.path, !uploaded.isEmpty else { throw CocoaError(.fileWriteUnknown) }
                path = uploaded
            }
            attachments.append(Attachment(thumbnail: uri(small), preview: preview.base64EncodedString(), path: path))
            error = ""
            schedule(store)
        } catch { self.error = "Couldn’t attach the image. Try again." }
    }

    private func schedule(_ store: ReflexMobileStore) {
        ranking?.cancel()
        choices = []
        decision = nil
        guard stripped.count >= 3 else { return }
        ranking = Task {
            do { try await Task.sleep(for: .milliseconds(220)) } catch { return }
            await rank(store)
        }
    }

    private func rank(_ store: ReflexMobileStore) async {
        let response = await store.fetchCandidates(text: prompt,
            harness: harness.isEmpty ? nil : harness, machine: target.isEmpty ? nil : target,
            images: attachments.map(\.preview))
        guard !Task.isCancelled, store.askDraft === self else { return }
        guard let response, response.ok else {
            choices = []
            decision = nil
            error = response?.error ?? "Couldn’t reach the router on your Mac."
            return
        }
        choices = response.ranked ?? []
        decision = response.decision
    }

    private func submit(id: String, store: ReflexMobileStore) {
        guard !stripped.isEmpty else { return }
        ranking?.cancel()
        sending = true
        Task {
            defer { sending = false }
            if id.isEmpty && choices.isEmpty && decision == nil { await rank(store) }
            guard store.askDraft === self else { return }
            let choice: AskRanking.Choice?
            if let index = Int(id), choices.indices.contains(index) { choice = choices[index] }
            else if id.isEmpty && store.isDemoMode { choice = choices.first }
            else { choice = nil }
            guard let action = choice?.action ?? (id.isEmpty && decision?.decision == "go" ? decision?.action : nil) else {
                if error.isEmpty { error = choices.isEmpty ? "No matching agent or folder." : "Choose a destination above." }
                return
            }
            let label = choice?.label ?? decision?.label ?? ""
            do {
                if store.isDemoMode {
                    store.state.receipts.insert(ReceiptInfo(id: Int.random(in: 1000...9999), label: label, ok: true,
                        detail: prompt, at: Int(Date().timeIntervalSince1970 * 1000)), at: 0)
                } else {
                    guard let client = store.makeDirectAPIClient() else { throw URLError(.notConnectedToInternet) }
                    let (path, body) = try action.request(target: target, prompt: prompt, label: label)
                    guard attachments.allSatisfy({ body["text"]?.contains($0.path) == true }) else {
                        error = "The router left out an attachment. Your draft is still here."
                        return
                    }
                    let accepted = try await client.post(path, body, as: Accepted.self)
                    guard accepted.ok else { throw URLError(.badServerResponse) }
                }
                text = ""
                stripped = ""
                overrideTarget = ""
                harness = ""
                machine = ""
                attachments = []
                choices = []
                decision = nil
                MeniscusHaptics.shared.dictationCommit()
            } catch { self.error = "Couldn’t send. Your draft is still here." }
        }
    }
}
