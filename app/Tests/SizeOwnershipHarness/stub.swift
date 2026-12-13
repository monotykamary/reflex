import Foundation

@propertyWrapper struct Published<Value> {
    var wrappedValue: Value
}
enum Motion { static let enter = 0 }
/// A pane's machine ("" here) and whether boat stopped it: never, in the harness.
enum Machines { static func machine(of pane: String) -> String { pane.contains("/") ? String(pane.split(separator: "/")[0]) : "" } }
@MainActor final class BoatLifetime {
    static let shared = BoatLifetime()
    var resuming: Set<String> = []
    func isDown(_ machine: String) -> Bool { false }
    func noteActivity(on machine: String) {}
}
@MainActor final class Store {
    static let shared = Store()
    func isClosing(_ pane: String) -> Bool { false }
    func terminalEnded(_ pane: String) {}
}
@MainActor final class HerdrMove {
    static let shared = HerdrMove()
    var moving: Set<String> = []
}
func withAnimation(_ animation: Int, _ body: () -> Void) { body() }
enum HerdrCore {
    struct Failure: Error { let kind: String }
    static func isCore(_ pane: String) -> Bool { true }
}

@MainActor final class TestWindow {
    enum Visibility { case visible }
    var occlusionState: Set<Visibility> = [.visible]
    var isKeyWindow = true
}
@MainActor final class AgentTerminalView {
    let window: TestWindow? = TestWindow()
    var ownGrid: (cols: Int, rows: Int)
    var pinned: (cols: Int, rows: Int)?
    var onInput: ((ArraySlice<UInt8>) -> Bool)?
    var onTerminalResponse: ((ArraySlice<UInt8>) -> Void)?
    var onResize: ((Int, Int) -> Void)?
    var onFocus: ((Bool) -> Void)?
    var frames: [String] = []
    /// Simulates a terminal query inside incoming PTY output (e.g. DA/DSR/OSC)
    /// that causes SwiftTerm to reply synchronously during `feedOutput`.
    var emitQueryReplyOnFeed = false
    init(cols: Int, rows: Int) { ownGrid = (cols, rows) }
    func pin(_ size: (cols: Int, rows: Int)?) { pinned = size }
    func feed(text: String) {}
    func feedOutput(_ text: String) { feed(text: text) }
    func resetKeys() {}
    func feed(byteArray: ArraySlice<UInt8>) { frames.append(String(decoding: byteArray, as: UTF8.self)) }
    func feedObserver(_ bytes: ArraySlice<UInt8>) { feedOutput(bytes) }
    func feedOutput(_ bytes: ArraySlice<UInt8>) {
        feed(byteArray: bytes)
        if emitQueryReplyOnFeed {
            onTerminalResponse?(Array("\u{1b}[?62;4c".utf8)[...])
        }
    }
    func resize(_ cols: Int, _ rows: Int) {
        ownGrid = (cols, rows)
        pinned = nil
        onResize?(cols, rows)
    }
    func type(_ text: String) { _ = onInput?(Array(text.utf8)[...]) }
}

// The server models only protocol side effects: active attach, resize, focus
// and keys elect the latest controller; observe attaches never elect one.
@MainActor final class CoreLink {
    static let shared = CoreLink()
    var streams: [CoreStream] = []
    var size = (cols: 200, rows: 120)
    var owner: CoreStream?
    var serial = 0
    var resizes: [String] = []
    var actions: [String] = []
    var activeAttaches = 0
    var observerAttaches = 0
    var holdNextObserver = false
    var holdNextActive = false
    var held: (stream: CoreStream, continuation: CheckedContinuation<Void, Never>)?
    var holdNextFrame = false
    var unpainted: CoreStream?

    func attach(_ pane: String, cols: Int, rows: Int, history: Int,
                observe: Bool = false, display: [String: Any] = [:]) async throws -> CoreStream {
        let s = CoreStream(core: self, cols: cols, rows: rows, observe: observe)
        streams.append(s)
        if observe {
            observerAttaches += 1
            if holdNextObserver {
                holdNextObserver = false
                await withCheckedContinuation { held = (s, $0) }
            }
            if holdNextFrame { holdNextFrame = false; s.holdFrame = true; unpainted = s }
        } else {
            activeAttaches += 1
            activate(s, action: "attach")
            if holdNextActive {
                holdNextActive = false
                await withCheckedContinuation { held = (s, $0) }
            }
        }
        return s
    }
    func subscribe(_ pane: String) async throws -> CoreStream {
        let s = CoreStream(core: self, cols: 0, rows: 0, observe: true)
        s.subscription = true
        streams.append(s)
        return s
    }
    func activate(_ s: CoreStream, action: String) {
        precondition(!s.observe && !s.closed)
        serial += 1
        s.activity = serial
        owner = s
        actions.append(action)
        setSize(s.cols, s.rows)
    }
    func setSize(_ cols: Int, _ rows: Int) {
        guard size != (cols, rows) else { return }
        size = (cols, rows)
        resizes.append("\(cols)x\(rows)")
        let event = Data("{\"params\":{\"type\":\"size\",\"data\":{\"cols\":\(cols),\"rows\":\(rows)}}}\n".utf8)
        for s in streams where s.subscription && !s.closed {
            Task { @MainActor in if !s.closed { s.onData?(event) } }
        }
    }
    func release() -> CoreStream {
        let h = held!
        held = nil
        h.continuation.resume()
        return h.stream
    }
    var live: [CoreStream] { streams.filter { !$0.closed } }
}

@MainActor final class CoreStream {
    unowned let core: CoreLink
    var cols: Int, rows: Int
    let paintCols: Int, paintRows: Int
    let observe: Bool
    var subscription = false, closed = false, holdFrame = false
    var activity = 0
    var onData: ((Data) -> Void)?
    var onClose: ((String) -> Void)?
    init(core: CoreLink, cols: Int, rows: Int, observe: Bool) {
        self.core = core; self.cols = cols; self.rows = rows
        self.paintCols = cols; self.paintRows = rows; self.observe = observe
    }
    func start(refreshInterval: (() -> TimeInterval)? = nil, data: @escaping (Data) -> Void, closed: @escaping (String) -> Void) {
        onData = data; onClose = closed
        if !subscription && !holdFrame { Task { @MainActor in paint() } }
    }
    func paint() {
        guard !closed else { return }
        onData?(Data("paint \(paintCols)x\(paintRows)".utf8))
    }
    func prioritize() {}
    func facts(_ facts: [String: Any]) {}
    func resize(cols: Int, rows: Int) {
        self.cols = cols; self.rows = rows
        core.activate(self, action: "resize \(cols)x\(rows)")
    }
    func focus(_ on: Bool) { if on { core.activate(self, action: "focus") } }
    func write(_ data: Data) { core.activate(self, action: "keys " + String(decoding: data, as: UTF8.self)) }
    func close() {
        guard !closed else { return }
        closed = true
        if core.owner === self {
            if let next = core.live.filter({ !$0.observe }).max(by: { $0.activity < $1.activity }) {
                core.activate(next, action: "fallback")
            } else { core.owner = nil; core.setSize(200, 120) }
        }
    }
}

// Exercise the direct observer fallback when the local daemon is absent.
@MainActor final class NativeObserver {
    init?(pane: String, cols: Int, rows: Int) { return nil }
    func start(interval: @escaping () -> TimeInterval, paint: @escaping (Data, Bool) -> Void, failed: @escaping () -> Void) {}
    func close() {}
}
