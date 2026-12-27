// A controlled core: suspend the first get so several phone requests share
// one opening task, then complete it together. Never starts a real core.
import Foundation

// Rendering is outside this regression. Only the viewer's lifecycle methods
// are compiled from PhoneLink.swift; the terminal is never fed or inspected.
@MainActor protocol TerminalDelegate: AnyObject {}
struct TerminalOptions { let cols: Int; let rows: Int; let scrollback: Int }
@MainActor final class Terminal {
    init(delegate: TerminalDelegate, options: TerminalOptions) {}
    func feed(byteArray: [UInt8]) {}
}

@MainActor
enum HerdrCore {
    enum Failure: Error { case unavailable }
    static var gets = 0
    static var hold = false
    static var fail = false
    static var waiting: CheckedContinuation<Void, Never>?
    static func isCore(_ pane: String) -> Bool { !pane.isEmpty && !pane.contains(":") }
    static func call(_ method: String, _ params: [String: Any]) async throws -> [String: Any] {
        gets += 1
        if hold {
            hold = false
            await withCheckedContinuation { waiting = $0 }
        }
        if fail { fail = false; throw Failure.unavailable }
        return ["cols": 80, "rows": 24]
    }
    static func release() { let w = waiting; waiting = nil; w?.resume() }
}

@MainActor
final class CoreLink {
    static let shared = CoreLink()
    var attaches = 0
    var modes: [Bool] = []
    var observeWait: CheckedContinuation<Void, Never>?
    var holdObserver = false
    let facts = CoreStream()
    var latest: CoreStream?
    func attach(_ pane: String, cols: Int, rows: Int, history: Int, observe: Bool) async throws -> CoreStream {
        attaches += 1
        modes.append(observe)
        let stream = CoreStream()
        latest = stream
        if observe && holdObserver {
            await withCheckedContinuation { observeWait = $0 }
        }
        return stream
    }
    func subscribe(_ pane: String) async throws -> CoreStream {
        facts
    }
}

@MainActor
final class CoreStream {
    var receive: ((Data) -> Void)?
    var closed = false
    var written = Data()
    func start(data: @escaping (Data) -> Void, closed: @escaping (String) -> Void) { receive = data }
    func close() { closed = true }
    func write(_ bytes: Data) { written.append(bytes) }
    func resize(cols: Int, rows: Int) {}
}

enum Settings {
    static var supportDir: URL { FileManager.default.temporaryDirectory }
}
