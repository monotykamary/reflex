import SwiftTerm
final class Sink: TerminalDelegate {
    func send(source: Terminal, data: ArraySlice<UInt8>) {}
}
let sink = Sink()
let t = Terminal(delegate: sink, options: TerminalOptions(cols: 80, rows: 24))
func paint(_ n: Int, _ extra: String = "") {
    let text = (1...24).map { y in
        "\u{1b}[\(y);1H\u{1b}[\(y == 10 ? n : 32)m" + String(repeating: "A", count: 60)
    }.joined() + extra
    let bytes = Array(text.utf8)[...]
    var count = 0
    ObserverPaint.apply(bytes, to: t) { count += 1; t.feed(buffer: bytes) }
    precondition(count == 1)
}
t.feed(text: "\u{1b}[?1049h")
paint(31)
t.clearUpdateRange()
paint(34)
precondition(t.getUpdateRange()?.startY == 9 && t.getUpdateRange()?.endY == 9, "color-only row")
t.refresh(startRow: 1, endRow: 21)
paint(35)
precondition(t.getUpdateRange()!.startY <= 1 && t.getUpdateRange()!.endY >= 21)
t.clearUpdateRange()
paint(31, "\u{1b}]0;changed\u{7}")
precondition(t.getUpdateRange()!.startY == 0)
t.feed(text: "\u{1b}[?1049l")
paint(31)
t.clearUpdateRange()
paint(32)
precondition(t.getUpdateRange()!.startY == 0)
print("ok   observer dirty rows, attributes, pending invalidations, OSC and normal screen")
