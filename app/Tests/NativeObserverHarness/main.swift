import Foundation
import SwiftTerm

struct Client {
    let base: URL
    let token = "fixture"
    static var local: Client { Client(base: URL(string: CommandLine.arguments[1])!) }
}

final class Sink: TerminalDelegate {
    func send(source: Terminal, data: ArraySlice<UInt8>) {}
}

@main struct Run {
    @MainActor static func main() async {
        let sink = Sink()
        let term = Terminal(delegate: sink, options: TerminalOptions(cols: 40, rows: 12))
        let observer = NativeObserver(pane: "t1", cols: 40, rows: 12, allowMotion: { true })!
        var paints = 0
        var animated = false, confirmed = false
        var failed = false
        observer.start(interval: { 1.0/60 }, paint: { data, reset in
            if reset { term.feed(text: CorePaint.blank) }
            term.feed(buffer: Array(data)[...])
            let text = String(decoding: data, as: UTF8.self)
            if text.contains("✽") { animated = true }
            if text.contains("confirmed") { confirmed = true }
            paints += 1
        }, failed: { failed = true })
        for _ in 0..<150 {
            if confirmed || failed { break }
            try? await Task.sleep(nanoseconds: 40_000_000)
        }
        observer.close()
        print("paints", paints, "failure", failed)
        precondition(!failed && confirmed && animated)
        func row(_ y: Int) -> String {
            term.getLine(row: y)!.getData().map { String($0.getCharacter()) }.joined()
        }
        precondition(row(0).hasPrefix("final"))
        precondition(row(1).hasPrefix("✻"))
        precondition(row(3).hasPrefix("$ wait"))
        precondition(!row(8).contains("stale"))
        precondition(term.isCurrentBufferAlternate)
        print("ok native observer, side patch, repair, resync, alternate row clearing and motion restoration")
    }
}
