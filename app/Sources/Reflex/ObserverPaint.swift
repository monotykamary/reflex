import SwiftTerm

/// Keep the terminal parser authoritative (including modes, wraps, and replies).
/// For a large observer redraw, compare the actual SwiftTerm cells on either
/// side of the feed. Only shrink the invalidation if we own the entire update.
enum ObserverPaint {
    static func apply(_ bytes: ArraySlice<UInt8>, to t: Terminal, feed: () -> Void) {
        let rows = t.rows, cols = t.cols
        guard rows > 2, cols > 0, rows <= 512, cols <= 65536 / rows,
              bytes.count >= max(512, rows * cols / 3),
              t.isCurrentBufferAlternate, !t.synchronizedOutputActive,
              t.getUpdateRange() == nil, t.getTopVisibleRow() == 0,
              ordinaryPaint(bytes) else { return feed() }

        var before = [[CharData]]()
        for y in 0..<rows {
            guard let line = t.getLine(row: y), !line.isWrapped, line.count == cols else { return feed() }
            before.append(line.getData())
        }
        let cursor = t.getCursorLocation()
        feed()
        guard t.isCurrentBufferAlternate, !t.synchronizedOutputActive,
              t.rows == rows, t.cols == cols, t.getTopVisibleRow() == 0,
              let dirty = t.getUpdateRange(), dirty.startY >= 0, dirty.endY < rows,
              dirty.endY - dirty.startY >= 2 else { return }

        var first = rows, last = -1
        for y in dirty.startY...dirty.endY {
            guard let line = t.getLine(row: y), !line.isWrapped, line.count == cols else { return }
            let previous = before[y]
            for x in 0..<cols {
                let a = previous[x], b = line[x]
                if a.hasPayload || b.hasPayload || !a.isSimpleRune || !b.isSimpleRune ||
                    a.width != b.width || a.attribute != b.attribute ||
                    a.getCharacter() != b.getCharacter() {
                    first = min(first, y)
                    last = y
                    break
                }
            }
        }
        let end = t.getCursorLocation()
        if cursor != end {
            first = min(first, cursor.y, end.y)
            last = max(last, cursor.y, end.y)
        }
        // Keep a cursor invalidation even for byte-different, identical paints.
        if last < first { first = end.y; last = end.y }
        guard first >= dirty.startY, last <= dirty.endY,
              last - first < dirty.endY - dirty.startY else { return }
        t.clearUpdateRange()
        t.refresh(startRow: first, endRow: last)
    }

    // Whole CSI text repaints only. No palette changes, images, mode switches,
    // scrolling, split controls, or changes to line geometry.
    private static func ordinaryPaint(_ bytes: ArraySlice<UInt8>) -> Bool {
        var i = bytes.startIndex
        while i < bytes.endIndex {
            let byte = bytes[i]
            i += 1
            if byte >= 32 && byte <= 126 { continue }
            guard byte == 27, i < bytes.endIndex, bytes[i] == 91 else { return false }
            i += 1
            if i < bytes.endIndex, bytes[i] == 63 {
                let tail = bytes[i...]
                if tail.starts(with: "?2026h".utf8) || tail.starts(with: "?2026l".utf8) { i += 6; continue }
                if tail.starts(with: "?25h".utf8) || tail.starts(with: "?25l".utf8) { i += 4; continue }
                return false
            }
            while i < bytes.endIndex && (48...59).contains(bytes[i]) { i += 1 }
            guard i < bytes.endIndex else { return false }
            switch bytes[i] {
            case 72, 75, 109: break // CUP, EL, SGR
            default: return false
            }
            i += 1
        }
        return true
    }
}
