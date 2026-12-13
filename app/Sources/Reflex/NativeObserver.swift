import AppKit
import Foundation

/// A passive projection on the local daemon. The interactive CoreStream owns
/// input, size, focus and terminal replies for the entire lifetime of the view.
@MainActor final class NativeObserver {
    private let primary: URLSessionWebSocketTask
    private let client: Client
    private var side: URLSessionWebSocketTask?
    private var stopped = false
    private var base: UInt32 = 0
    private var recovering = false
    private var reset = true
    private var received = false
    private var lastView = ""
    private var candidate: Data?
    private var animation: Task<Void, Never>?
    private var predicted = false
    private var motion = false
    private let allowMotion: () -> Bool
    private var onPaint: ((Data, Bool) -> Void)?
    private var onFailure: (() -> Void)?
    private var heartbeat: Task<Void, Never>?
    private var interval: (() -> TimeInterval)?

    private static func socket(_ client: Client, _ path: String, _ items: [URLQueryItem]) -> URLSessionWebSocketTask {
        var url = URLComponents(url: client.base, resolvingAgainstBaseURL: false)!
        url.scheme = "ws"
        url.path = path
        url.queryItems = items
        var request = URLRequest(url: url.url!)
        request.setValue("Bearer " + client.token, forHTTPHeaderField: "Authorization")
        let socket = URLSession.shared.webSocketTask(with: request)
        socket.maximumMessageSize = 8 << 20
        return socket
    }

    init?(pane: String, cols: Int, rows: Int, client: Client = .local,
          allowMotion: @escaping () -> Bool = { !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }) {
        guard client.base.host == "127.0.0.1", (20...400).contains(cols), (5...200).contains(rows),
              ProcessInfo.processInfo.environment["REFLEX_NATIVE_OBSERVER"] != "0" else { return nil }
        self.allowMotion = allowMotion
        self.client = client
        primary = Self.socket(client, "/ws/observe", [
            .init(name: "pane", value: pane), .init(name: "cols", value: String(cols)),
            .init(name: "rows", value: String(rows))
        ])
    }

    func start(interval: @escaping () -> TimeInterval, paint: @escaping (Data, Bool) -> Void,
               failed: @escaping () -> Void) {
        self.interval = interval
        onPaint = paint
        onFailure = failed
        primary.resume()
        listen(primary)
        heartbeat = Task { [weak self] in
            var ticks = 0
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 500_000_000) } catch { return }
                guard let self, !self.stopped else { return }
                ticks += 1
                if !self.received && ticks >= 30 { self.fail(); return }
                self.visibility()
                if ticks % 40 == 0 { self.send(#"{"type":"ping"}"#) }
            }
        }
    }

    private func visibility() {
        let delay = interval?() ?? 0
        let view = delay >= 0.15 ? "thumbnail" : delay >= 0.04 ? "background" : "visible"
        let enabled = view == "visible" && allowMotion()
        if lastView == view && motion == enabled { return }
        if !enabled { stopMotion() }
        motion = enabled
        lastView = view
        send(#"{"type":"visibility","view":"\#(view)","split":true,"repair":true,"motion":\#(enabled)}"#)
    }

    private func send(_ json: String) {
        guard !stopped else { return }
        primary.send(.string(json)) { [weak self] error in
            if error != nil { Task { @MainActor in self?.fail() } }
        }
    }

    private func listen(_ socket: URLSessionWebSocketTask) {
        Task { [weak self] in
            do {
                while true {
                    let message = try await socket.receive()
                    guard let self, !self.stopped, socket === self.primary || socket === self.side else { return }
                    switch message {
                    case .data(let data): self.packet(data, side: socket === self.side)
                    case .string(let text): self.control(text, side: socket === self.side)
                    @unknown default: self.fail()
                    }
                }
            } catch {
                guard let self, !self.stopped else { return }
                if socket === self.primary { self.fail() }
                else if socket === self.side { self.side = nil }
            }
        }
    }

    private func control(_ text: String, side fromSide: Bool) {
        guard let msg = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
        if msg["type"] as? String == "motion" { animate(msg); return }
        guard !fromSide else { return }
        switch msg["type"] as? String {
        case "stream": visibility()
        case "replay-start":
            stopMotion()
            side?.cancel(with: .goingAway, reason: nil)
            side = nil
            reset = true
            recovering = false
            base = 0
        case "paint":
            guard side == nil, let ticket = msg["ticket"] as? String else { return }
            let socket = Self.socket(client, "/ws/term", [.init(name: "paint", value: "1")])
            side = socket
            socket.resume()
            socket.send(.string(ticket)) { error in
                if error != nil { socket.cancel(with: .goingAway, reason: nil) }
            }
            listen(socket)
        case "error", "closed": fail()
        default: break
        }
    }

    private func packet(_ data: Data, side: Bool) {
        guard data.count >= 9 else { if !side { fail() }; return }
        let kind = data[data.startIndex]
        let id = data.withUnsafeBytes { UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: 1, as: UInt32.self)) }
        let parent = data.withUnsafeBytes { UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: 5, as: UInt32.self)) }
        if side && (id == 0 || kind != 2 || recovering || base == 0 || parent != base) { return }
        guard id != 0, kind <= 3 else { fail(); return }
        stopMotion()
        if kind >= 2 {
            if recovering { return }
            if base == 0 || (kind == 2 && parent != base) {
                recovering = true
                send(#"{"type":"resync"}"#)
                return
            }
        }
        if kind == 1 { recovering = false }
        if kind != 0 { base = id }
        // SwiftTerm keeps some alternate rows across RIS. Clear those
        // before a full snapshot, never before a partial repair.
        let payload = Data(data.dropFirst(9))
        if kind == 2 && motion && payload.count <= 151 { candidate = payload }
        onPaint?(payload, reset || kind == 1)
        received = true
        reset = false
        send(#"{"type":"applied","id":\#(id)}"#)
    }

    private func stopMotion() {
        animation?.cancel()
        animation = nil
        if predicted, let candidate { onPaint?(candidate, false) }
        predicted = false
        candidate = nil
    }

    // Predictions never advance the wire base or return credit. The only
    // substitution allowed is one whitelisted glyph in a single-cell patch.
    private func animate(_ msg: [String: Any]) {
        guard motion, animation == nil, !recovering, let candidate,
              msg["base"] as? UInt32 == base, let ms = msg["ms"] as? Int, (45...250).contains(ms),
              let sequence = msg["glyphs"] as? String, (3...10).contains(sequence.count),
              sequence.allSatisfy({ "✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏".contains($0) }),
              let frame = String(data: candidate, encoding: .utf8),
              frame.range(of: #"^\x1b\[\?2026h\x1b\[[0-9;]*H(?:\x1b\[[0-9;:]*m)?.(?:\x1b\[m)?\x1b\[[0-9;]*H\x1b\[\?2026l$"#, options: .regularExpression) != nil,
              let index = frame.firstIndex(of: sequence.last!) else { return }
        let glyphs = Array(sequence)
        let start = ProcessInfo.processInfo.systemUptime
        animation = Task { [weak self] in
            while true {
                let elapsed = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
                let wait = max(1, min(ms, 1200 - elapsed))
                do { try await Task.sleep(nanoseconds: UInt64(wait) * 1_000_000) } catch { return }
                guard let self, !Task.isCancelled else { return }
                let age = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
                guard age < 1200, self.allowMotion(), (self.interval?() ?? 0) < 0.04 else {
                    self.stopMotion()
                    return
                }
                let glyph = glyphs[max(0, age / ms - 1) % glyphs.count]
                var patch = frame
                patch.replaceSubrange(index...index, with: [glyph])
                self.predicted = true
                self.onPaint?(Data(patch.utf8), false)
            }
        }
    }

    private func fail() {
        guard !stopped else { return }
        let callback = onFailure
        close()
        callback?()
    }

    func close() {
        stopMotion()
        stopped = true
        heartbeat?.cancel()
        onPaint = nil
        onFailure = nil
        side?.cancel(with: .goingAway, reason: nil)
        primary.cancel(with: .goingAway, reason: nil)
    }
}
