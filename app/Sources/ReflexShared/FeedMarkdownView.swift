import SwiftUI

/// Block + inline Markdown parser and renderer for For You Reels cards and comments.
///
/// Design contract (matches terminal TUI markdown):
/// - Strictly ONE uniform content font size everywhere (`fontSize`, default 13pt):
///   headings and titles NEVER enlarge the font — they use bold + primary ink +
///   vertical spacing above and below.
/// - Supports headings, paragraphs, hanging-indent unordered/ordered lists,
///   fenced code blocks, GFM pipe tables, multi-line blockquotes, horizontal rules,
///   inline code, bold/italic/strikethrough, markdown links (`https://`, `file://`),
///   and bare URLs without mangling `snake_case` identifiers.
public enum FeedMdBlock: Equatable {
    public struct ListItem: Equatable {
        public let marker: String
        public let indent: Int
        public let text: String
        public init(marker: String, indent: Int, text: String) {
            self.marker = marker
            self.indent = indent
            self.text = text
        }
    }

    case heading(String)
    case paragraph([String])
    case list([ListItem])
    case quote([String])
    case codeBlock(lang: String, code: String)
    case table(headers: [String], rows: [[String]])
    case rule
}

public enum FeedMarkdown {
    public static let bodyFontSize: CGFloat = 13

    private static let dividerChars = CharacterSet(charactersIn: "─━═—-_│┃╭╮╰╯┌┐└┘├┤┬┴┼ \t")

    /// True if a line is decorative TUI box-drawing / compaction banner noise.
    public static func isNoiseDivider(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return false }
        if t.unicodeScalars.allSatisfy({ dividerChars.contains($0) }) { return true }
        var run = 0
        for ch in t {
            if ch == "─" || ch == "━" || ch == "═" {
                run += 1
                if run >= 4 { return true }
            } else {
                run = 0
            }
        }
        return false
    }

    // A CLI post can put the entire report in the title. Keep its first
    // line as the heading and give the rest normal Markdown and preview controls.
    public static func reelCopy(title: String, body: String, source: String) -> (title: String, body: String) {
        let display = displayTitle(title, body: body, source: source)
        if body.isEmpty, let lineBreak = display.firstIndex(where: { $0.isNewline }) {
            let rest = display[lineBreak...].trimmingCharacters(in: .whitespacesAndNewlines)
            return (String(display[..<lineBreak]), rest)
        }
        return (display, body)
    }

    // Passive posts derive their title from the body. Prefer the original rich
    // text (including links) when the first visible line already says it.
    public static func displayTitle(_ rawTitle: String, body: String, source: String) -> String {
        let title = cleanTitle(rawTitle, body: body)
        guard source == "passive", !title.isEmpty, let first = parseBlocks(body).first else { return title }
        let opening: String
        switch first {
        case .heading(let text): opening = text
        case .paragraph(let lines), .quote(let lines): opening = lines.first ?? ""
        case .list(let items): opening = items.first?.text ?? ""
        default: return title
        }
        if opening == title || body.split(separator: "\n").first?.trimmingCharacters(in: .whitespaces) == title { return "" }
        // feed-decision clips generated titles to 95 UTF-16 units plus an ellipsis.
        if title.utf16.count == 96, title.hasSuffix("…") {
            let line = opening.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
            if line.utf16.count > 96, line.hasPrefix(title.dropLast()) { return "" }
        }
        return inline(opening).characters.elementsEqual(inline(title).characters) ? "" : title
    }

    /// Cleans a post title for display; if a legacy passive post captured a TUI
    /// box-drawing banner as its title, falls back to the first clean line of body.
    private static func cleanTitle(_ rawTitle: String, body: String) -> String {
        let trimmed = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && !isNoiseDivider(trimmed) {
            return trimmed
        }
        for block in parseBlocks(body) {
            switch block {
            case .heading(let h):
                if !h.isEmpty { return h }
            case .list(let items):
                if let first = items.first?.text, !first.isEmpty {
                    return first.count > 96 ? String(first.prefix(95)) + "…" : first
                }
            case .paragraph(let lines):
                if let first = lines.first(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) {
                    let clean = first.trimmingCharacters(in: .whitespaces)
                    if clean.count >= 6 {
                        return clean.count > 96 ? String(clean.prefix(95)) + "…" : clean
                    }
                }
            default:
                continue
            }
        }
        return ""
    }

    // MARK: Block Parser

    public static func parseBlocks(_ raw: String) -> [FeedMdBlock] {
        let normalized = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.components(separatedBy: "\n")
        var blocks: [FeedMdBlock] = []
        var i = 0

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                i += 1
                continue
            }

            // Fenced code block (``` or ~~~)
            if let fence = parseFenceOpen(trimmed) {
                var codeLines: [String] = []
                i += 1
                while i < lines.count {
                    let curTrimmed = lines[i].trimmingCharacters(in: .whitespaces)
                    if curTrimmed.hasPrefix(fence.marker) && curTrimmed.dropFirst(fence.marker.count).trimmingCharacters(in: .whitespaces).isEmpty {
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
                }
                let code = codeLines.joined(separator: "\n")
                if !code.isEmpty {
                    blocks.append(.codeBlock(lang: fence.lang, code: code))
                }
                continue
            }

            // Heading (# .. ######)
            if let heading = stripHeading(trimmed) {
                blocks.append(.heading(heading))
                i += 1
                continue
            }

            // Horizontal rule (---, ***, ___, ────)
            if isHorizontalRule(trimmed) {
                blocks.append(.rule)
                i += 1
                continue
            }

            // GFM Pipe Table (header + |---| separator + 0..N rows)
            if i + 1 < lines.count,
               let headers = parseTableRow(line),
               headers.count >= 2,
               isTableSeparator(lines[i + 1]) {
                i += 2
                var rows: [[String]] = []
                while i < lines.count {
                    let rTrim = lines[i].trimmingCharacters(in: .whitespaces)
                    if rTrim.isEmpty || !rTrim.contains("|") { break }
                    if stripHeading(rTrim) != nil || parseFenceOpen(rTrim) != nil { break }
                    if isTableSeparator(lines[i]) { i += 1; continue }
                    guard var cells = parseTableRow(lines[i]) else { break }
                    if cells.count < headers.count {
                        cells.append(contentsOf: Array(repeating: "", count: headers.count - cells.count))
                    } else if cells.count > headers.count {
                        cells = Array(cells.prefix(headers.count))
                    }
                    rows.append(cells)
                    i += 1
                }
                blocks.append(.table(headers: headers, rows: rows))
                continue
            }

            // Blockquote (> ...)
            if trimmed.hasPrefix(">") && (trimmed.count == 1 || trimmed.dropFirst().first == " ") {
                var quoteLines: [String] = []
                while i < lines.count {
                    let qt = lines[i].trimmingCharacters(in: .whitespaces)
                    if qt.hasPrefix("> ") {
                        quoteLines.append(String(qt.dropFirst(2)))
                        i += 1
                    } else if qt == ">" {
                        quoteLines.append("")
                        i += 1
                    } else {
                        break
                    }
                }
                blocks.append(.quote(quoteLines))
                continue
            }

            // Unordered or ordered list
            if parseListItem(line) != nil {
                var items: [FeedMdBlock.ListItem] = []
                var baseSpaces: Int? = nil
                while i < lines.count {
                    let curLine = lines[i]
                    let curTrim = curLine.trimmingCharacters(in: .whitespaces)
                    if curTrim.isEmpty { break }
                    if let parsed = parseListItem(curLine) {
                        if baseSpaces == nil { baseSpaces = parsed.rawSpaces }
                        let rel = max(0, parsed.rawSpaces - (baseSpaces ?? 0))
                        let level = min(3, rel / 2)
                        items.append(FeedMdBlock.ListItem(marker: parsed.marker, indent: level, text: parsed.text))
                        i += 1
                    } else if !items.isEmpty,
                              stripHeading(curTrim) == nil,
                              !isHorizontalRule(curTrim),
                              parseFenceOpen(curTrim) == nil,
                              !curTrim.hasPrefix("> "),
                              !(i + 1 < lines.count && parseTableRow(curLine) != nil && isTableSeparator(lines[i + 1])),
                              let last = items.last,
                              shouldContinueListItem(prevText: last.text, nextLine: curLine, nextTrimmed: curTrim) {
                        items[items.count - 1] = FeedMdBlock.ListItem(
                            marker: last.marker,
                            indent: last.indent,
                            text: last.text + " " + curTrim
                        )
                        i += 1
                    } else {
                        break
                    }
                }
                blocks.append(.list(items))
                continue
            }

            // Paragraph (collect contiguous plain lines until blank or block start)
            var paraLines: [String] = []
            while i < lines.count {
                let curLine = lines[i]
                let curTrim = curLine.trimmingCharacters(in: .whitespaces)
                if curTrim.isEmpty { break }
                if !paraLines.isEmpty {
                    if parseFenceOpen(curTrim) != nil
                        || stripHeading(curTrim) != nil
                        || isHorizontalRule(curTrim)
                        || curTrim.hasPrefix("> ")
                        || parseListItem(curLine) != nil
                        || (i + 1 < lines.count && parseTableRow(curLine) != nil && isTableSeparator(lines[i + 1])) {
                        break
                    }
                }
                paraLines.append(curTrim)
                i += 1
            }
            if !paraLines.isEmpty {
                blocks.append(.paragraph(paraLines))
            }
        }

        return blocks
    }

    private static func shouldContinueListItem(prevText: String, nextLine: String, nextTrimmed: String) -> Bool {
        if isNoiseDivider(nextTrimmed) { return false }
        // Don't swallow a standalone TUI section header (short title-case line after a sentence-ending bullet)
        if let lastCh = prevText.last, ".!?)".contains(lastCh) {
            let leadingSpaces = nextLine.prefix(while: { $0 == " " }).count
            if leadingSpaces >= 2 && nextTrimmed.first?.isLowercase == true { return true }
            return false
        }
        return true
    }

    private static func parseFenceOpen(_ trimmed: String) -> (marker: String, lang: String)? {
        if trimmed.hasPrefix("```") {
            let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
            return ("```", lang)
        }
        if trimmed.hasPrefix("~~~") {
            let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
            return ("~~~", lang)
        }
        return nil
    }

    private static func stripHeading(_ trimmed: String) -> String? {
        var hashes = 0
        for ch in trimmed {
            if ch == "#" { hashes += 1 } else { break }
        }
        guard (1...6).contains(hashes) else { return nil }
        let idx = trimmed.index(trimmed.startIndex, offsetBy: hashes)
        guard idx < trimmed.endIndex, trimmed[idx] == " " else { return nil }
        let rest = trimmed[trimmed.index(after: idx)...].trimmingCharacters(in: .whitespaces)
        return rest.isEmpty ? nil : rest
    }

    private static func isHorizontalRule(_ trimmed: String) -> Bool {
        if isNoiseDivider(trimmed) && trimmed.count >= 3 {
            let nonSpace = trimmed.filter { !$0.isWhitespace }
            if nonSpace.count >= 3 { return true }
        }
        let stripped = trimmed.filter { !$0.isWhitespace }
        guard stripped.count >= 3 else { return false }
        if stripped.allSatisfy({ $0 == "-" }) { return true }
        if stripped.allSatisfy({ $0 == "*" }) { return true }
        if stripped.allSatisfy({ $0 == "_" }) { return true }
        return false
    }

    private static func parseListItem(_ line: String) -> (marker: String, rawSpaces: Int, text: String)? {
        let expanded = line.replacingOccurrences(of: "\t", with: "  ")
        let spaces = expanded.prefix(while: { $0 == " " }).count
        let rest = expanded.dropFirst(spaces)
        for prefix in ["- ", "* ", "• ", "● ", "⏺ "] {
            if rest.hasPrefix(prefix) {
                let text = String(rest.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
                if !text.isEmpty { return ("•", spaces, text) }
            }
        }
        // Ordered list: 1. item or 1) item
        let digits = rest.prefix(while: { $0.isNumber })
        if !digits.isEmpty && digits.count <= 3 {
            let afterDigits = rest.dropFirst(digits.count)
            if afterDigits.hasPrefix(". ") || afterDigits.hasPrefix(") ") {
                let text = String(afterDigits.dropFirst(2)).trimmingCharacters(in: .whitespaces)
                if !text.isEmpty { return ("\(digits).", spaces, text) }
            }
        }
        return nil
    }

    private static func parseTableRow(_ line: String) -> [String]? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("|") else { return nil }
        var s = trimmed
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|") && !s.hasSuffix("\\|") { s.removeLast() }
        var cells: [String] = []
        var cur = ""
        var inCode = false
        let chars = Array(s)
        var idx = 0
        while idx < chars.count {
            let ch = chars[idx]
            if ch == "\\" && idx + 1 < chars.count && chars[idx + 1] == "|" {
                cur.append("|")
                idx += 2
                continue
            }
            if ch == "`" {
                inCode.toggle()
                cur.append(ch)
                idx += 1
                continue
            }
            if ch == "|" && !inCode {
                cells.append(cur.trimmingCharacters(in: .whitespaces))
                cur = ""
                idx += 1
                continue
            }
            cur.append(ch)
            idx += 1
        }
        cells.append(cur.trimmingCharacters(in: .whitespaces))
        return cells.count >= 2 ? cells : nil
    }

    private static func isTableSeparator(_ line: String) -> Bool {
        guard let cells = parseTableRow(line), !cells.isEmpty else { return false }
        for cell in cells {
            let c = cell.trimmingCharacters(in: .whitespaces)
            guard !c.isEmpty else { return false }
            let core = c.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
            guard core.count >= 2, core.allSatisfy({ $0 == "-" }) else { return false }
        }
        return true
    }

    // MARK: Compact Preview (for four-line collapsed media captions)

    public static func compactPreview(_ raw: String, title: String, fontSize: CGFloat = bodyFontSize, onDark: Bool = false) -> AttributedString {
        let blocks = parseBlocks(raw)
        var out = AttributedString()
        var lineCount = 0
        let probeLimit = FeedCaption.limit + 1

        func appendLine(_ attr: AttributedString) {
            if lineCount > 0 { out.append(AttributedString("\n")) }
            out.append(attr)
            lineCount += 1
        }

        if !title.isEmpty {
            appendLine(inline(title, fontSize: fontSize, baseBold: true, onDark: onDark))
        }
        // Include one extra line for the overflow probe, even for short
        // lists, tables and code blocks. Skip purely decorative rules.
        for block in blocks {
            let remaining = probeLimit - lineCount
            if remaining <= 0 { break }
            switch block {
            case .heading(let h):
                appendLine(inline(h, fontSize: fontSize, baseBold: true, onDark: onDark))
            case .paragraph(let lines):
                appendLine(inline(lines.prefix(remaining).joined(separator: "\n"), fontSize: fontSize, onDark: onDark))
            case .list(let items):
                for item in items.prefix(remaining) {
                    var prefix = AttributedString("\(item.marker) ")
                    prefix.font = .system(size: fontSize, weight: .regular)
                    prefix.foregroundColor = onDark ? Color.white.opacity(0.65) : Color.secondary
                    prefix.append(inline(item.text, fontSize: fontSize, onDark: onDark))
                    appendLine(prefix)
                }
            case .quote(let lines):
                var q = AttributedString("│ ")
                q.font = .system(size: fontSize, weight: .regular)
                q.foregroundColor = onDark ? Color.white.opacity(0.45) : Color.secondary.opacity(0.6)
                q.append(inline(lines.prefix(remaining).joined(separator: "\n"), fontSize: fontSize, onDark: onDark))
                appendLine(q)
            case .codeBlock(_, let code):
                var attr = AttributedString(code.split(separator: "\n", maxSplits: remaining, omittingEmptySubsequences: false)
                    .prefix(remaining).joined(separator: "\n"))
                attr.font = .system(size: fontSize, design: .monospaced)
                attr.foregroundColor = onDark ? .white : .primary
                appendLine(attr)
            case .table(let headers, let rows):
                appendLine(inline(headers.joined(separator: " · "), fontSize: fontSize, baseBold: true, onDark: onDark))
                for row in rows.prefix(remaining - 1) {
                    appendLine(inline(row.joined(separator: " · "), fontSize: fontSize, onDark: onDark))
                }
            case .rule:
                continue
            }
        }
        return out
    }

    // MARK: Inline Tokenizer (strict uniform fontSize, never breaks snake_case)

    private struct InlineStyle {
        var fontSize: CGFloat
        var bold: Bool
        var italic: Bool
        var strike: Bool
        var onDark: Bool
        var baseColor: Color?

        var primaryColor: Color { onDark ? .white : .primary }
        var bodyColor: Color { baseColor ?? (onDark ? Color.white.opacity(0.9) : Color.primary.opacity(0.84)) }
        var linkColor: Color { onDark ? Color(red: 0.56, green: 0.72, blue: 1.0) : Color.accentColor }
        var codeBg: Color { onDark ? Color.white.opacity(0.15) : Color.primary.opacity(0.075) }

        func font(mono: Bool = false) -> Font {
            if mono {
                return .system(size: fontSize, weight: bold ? .semibold : .regular, design: .monospaced)
            }
            if bold && italic {
                return .system(size: fontSize, weight: .semibold).italic()
            }
            if bold {
                return .system(size: fontSize, weight: .semibold)
            }
            if italic {
                return .system(size: fontSize, weight: .regular).italic()
            }
            return .system(size: fontSize, weight: .regular)
        }
    }

    private final class InlineBox {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private static let inlineCache: NSCache<NSString, InlineBox> = {
        let c = NSCache<NSString, InlineBox>()
        c.countLimit = 384
        c.totalCostLimit = 2 * 1024 * 1024
        return c
    }()

    public static func inline(
        _ text: String,
        fontSize: CGFloat = bodyFontSize,
        baseBold: Bool = false,
        baseColor: Color? = nil,
        onDark: Bool = false
    ) -> AttributedString {
        let canCache = baseColor == nil && text.utf8.count <= 4096
        let cacheKey: NSString? = canCache
            ? "\(Int((fontSize * 10).rounded()))|\(baseBold ? 1 : 0)|\(onDark ? 1 : 0)|\(text)" as NSString
            : nil
        if let key = cacheKey, let hit = inlineCache.object(forKey: key) {
            return hit.value
        }
        let style = InlineStyle(
            fontSize: fontSize,
            bold: baseBold,
            italic: false,
            strike: false,
            onDark: onDark,
            baseColor: baseColor
        )
        let rendered = renderInline(Array(text), style: style)
        if let key = cacheKey {
            inlineCache.setObject(InlineBox(rendered), forKey: key, cost: text.utf8.count)
        }
        return rendered
    }

    private static func renderInline(_ chars: [Character], style: InlineStyle) -> AttributedString {
        var out = AttributedString()
        var plain = ""
        let n = chars.count
        var i = 0

        func flushPlain() {
            guard !plain.isEmpty else { return }
            var run = AttributedString(plain)
            run.font = style.font()
            run.foregroundColor = style.bold ? style.primaryColor : style.bodyColor
            if style.strike { run.strikethroughStyle = .single }
            out.append(run)
            plain = ""
        }

        while i < n {
            let ch = chars[i]

            // Backslash escape for punctuation
            if ch == "\\" && i + 1 < n && "\\`*_~[]()".contains(chars[i + 1]) {
                plain.append(chars[i + 1])
                i += 2
                continue
            }

            // Inline code: `...`
            if ch == "`" {
                if let close = findSingleBacktickClose(chars, from: i + 1), close > i + 1 {
                    flushPlain()
                    let codeText = String(chars[(i + 1)..<close])
                    var run = AttributedString(codeText)
                    run.font = style.font(mono: true)
                    run.foregroundColor = style.primaryColor
                    run.backgroundColor = style.codeBg
                    if style.strike { run.strikethroughStyle = .single }
                    out.append(run)
                    i = close + 1
                    continue
                }
            }

            // Markdown link: [label](https://... | file://...)
            if ch == "[", let link = parseMarkdownLink(chars, from: i) {
                flushPlain()
                let isFile = link.url.hasPrefix("file://")
                var run = AttributedString(link.label)
                run.font = style.font(mono: isFile)
                run.foregroundColor = style.linkColor
                if isFile {
                    run.backgroundColor = style.codeBg
                } else {
                    run.underlineStyle = .single
                }
                if let parsedURL = URL(string: link.url) {
                    run.link = parsedURL
                }
                out.append(run)
                i = link.nextIndex
                continue
            }

            // Bare URL: https://... or http://...
            if ch == "h", let urlMatch = parseBareURL(chars, from: i) {
                flushPlain()
                var run = AttributedString(urlMatch.url)
                run.font = style.font()
                run.foregroundColor = style.linkColor
                run.underlineStyle = .single
                if let parsedURL = URL(string: urlMatch.url) {
                    run.link = parsedURL
                }
                out.append(run)
                i = urlMatch.nextIndex
                continue
            }

            // Bold + Italic: ***...***
            if ch == "*" && i + 2 < n && chars[i + 1] == "*" && chars[i + 2] == "*",
               let close = findDelimiterClose(chars, from: i + 3, delim: ["*", "*", "*"]) {
                flushPlain()
                var nested = style
                nested.bold = true
                nested.italic = true
                out.append(renderInline(Array(chars[(i + 3)..<close]), style: nested))
                i = close + 3
                continue
            }

            // Bold: **...**
            if ch == "*" && i + 1 < n && chars[i + 1] == "*",
               let close = findDelimiterClose(chars, from: i + 2, delim: ["*", "*"]) {
                flushPlain()
                var nested = style
                nested.bold = true
                out.append(renderInline(Array(chars[(i + 2)..<close]), style: nested))
                i = close + 2
                continue
            }

            // Bold: __...__ (word-boundary safe)
            if ch == "_" && i + 1 < n && chars[i + 1] == "_" && isWordBoundaryBefore(chars, idx: i),
               let close = findDelimiterClose(chars, from: i + 2, delim: ["_", "_"], requireBoundaryAfter: true) {
                flushPlain()
                var nested = style
                nested.bold = true
                out.append(renderInline(Array(chars[(i + 2)..<close]), style: nested))
                i = close + 2
                continue
            }

            // Strikethrough: ~~...~~
            if ch == "~" && i + 1 < n && chars[i + 1] == "~",
               let close = findDelimiterClose(chars, from: i + 2, delim: ["~", "~"]) {
                flushPlain()
                var nested = style
                nested.strike = true
                out.append(renderInline(Array(chars[(i + 2)..<close]), style: nested))
                i = close + 2
                continue
            }

            // Italic: *...*
            if ch == "*" && (i + 1 >= n || chars[i + 1] != "*"),
               let close = findSingleEmphasisClose(chars, from: i + 1, mark: "*", requireWordBoundary: false) {
                flushPlain()
                var nested = style
                nested.italic = true
                out.append(renderInline(Array(chars[(i + 1)..<close]), style: nested))
                i = close + 1
                continue
            }

            // Italic: _..._ (strict word-boundary safe — never triggers on snake_case)
            if ch == "_" && isWordBoundaryBefore(chars, idx: i) && (i + 1 >= n || chars[i + 1] != "_"),
               let close = findSingleEmphasisClose(chars, from: i + 1, mark: "_", requireWordBoundary: true) {
                flushPlain()
                var nested = style
                nested.italic = true
                out.append(renderInline(Array(chars[(i + 1)..<close]), style: nested))
                i = close + 1
                continue
            }

            plain.append(ch)
            i += 1
        }

        flushPlain()
        return out
    }

    private static func isWordChar(_ ch: Character) -> Bool {
        ch.isLetter || ch.isNumber
    }

    private static func isWordBoundaryBefore(_ chars: [Character], idx: Int) -> Bool {
        idx == 0 || !isWordChar(chars[idx - 1])
    }

    private static func isWordBoundaryAfter(_ chars: [Character], idx: Int) -> Bool {
        idx >= chars.count || !isWordChar(chars[idx])
    }

    private static func findSingleBacktickClose(_ chars: [Character], from start: Int) -> Int? {
        var j = start
        while j < chars.count {
            if chars[j] == "\n" { return nil }
            if chars[j] == "`" { return j }
            j += 1
        }
        return nil
    }

    private static func findDelimiterClose(
        _ chars: [Character],
        from start: Int,
        delim: [Character],
        requireBoundaryAfter: Bool = false
    ) -> Int? {
        let m = delim.count
        guard start < chars.count, !chars[start].isWhitespace else { return nil }
        var j = start
        var inCode = false
        while j + m <= chars.count {
            if chars[j] == "\n" { return nil }
            if chars[j] == "`" {
                inCode.toggle()
                j += 1
                continue
            }
            if !inCode && j > start && !chars[j - 1].isWhitespace {
                var matched = true
                for k in 0..<m where chars[j + k] != delim[k] {
                    matched = false
                    break
                }
                if matched && (!requireBoundaryAfter || isWordBoundaryAfter(chars, idx: j + m)) {
                    return j
                }
            }
            j += 1
        }
        return nil
    }

    private static func findSingleEmphasisClose(
        _ chars: [Character],
        from start: Int,
        mark: Character,
        requireWordBoundary: Bool
    ) -> Int? {
        guard start < chars.count, !chars[start].isWhitespace, chars[start] != mark else { return nil }
        var j = start
        var inCode = false
        while j < chars.count {
            if chars[j] == "\n" { return nil }
            if chars[j] == "`" {
                inCode.toggle()
                j += 1
                continue
            }
            if !inCode && chars[j] == mark {
                let isDouble = (j + 1 < chars.count && chars[j + 1] == mark)
                if !isDouble && j > start && !chars[j - 1].isWhitespace {
                    if !requireWordBoundary || isWordBoundaryAfter(chars, idx: j + 1) {
                        return j
                    }
                }
            }
            j += 1
        }
        return nil
    }

    private static func parseMarkdownLink(_ chars: [Character], from start: Int) -> (label: String, url: String, nextIndex: Int)? {
        let n = chars.count
        var j = start + 1
        var depth = 1
        while j < n {
            let ch = chars[j]
            if ch == "\n" { return nil }
            if ch == "[" { depth += 1 }
            else if ch == "]" {
                depth -= 1
                if depth == 0 { break }
            }
            j += 1
        }
        guard j < n, chars[j] == "]", j + 1 < n, chars[j + 1] == "(" else { return nil }
        let label = String(chars[(start + 1)..<j])
        guard !label.isEmpty else { return nil }
        var k = j + 2
        var parenDepth = 1
        while k < n {
            let ch = chars[k]
            if ch.isWhitespace || ch == "\n" { return nil }
            if ch == "(" { parenDepth += 1 }
            else if ch == ")" {
                parenDepth -= 1
                if parenDepth == 0 { break }
            }
            k += 1
        }
        guard k < n, chars[k] == ")" else { return nil }
        let url = String(chars[(j + 2)..<k])
        guard url.hasPrefix("https://") || url.hasPrefix("http://") || url.hasPrefix("file://") else { return nil }
        return (label, url, k + 1)
    }

    private static func parseBareURL(_ chars: [Character], from start: Int) -> (url: String, nextIndex: Int)? {
        let n = chars.count
        guard start == 0 || !isWordChar(chars[start - 1]) else { return nil }
        let tail = String(chars[start..<min(n, start + 8)])
        guard tail.hasPrefix("https://") || tail.hasPrefix("http://") else { return nil }
        var j = start
        while j < n {
            let ch = chars[j]
            if ch.isWhitespace || ch == "<" || ch == ">" || ch == "\"" || ch == "'" { break }
            j += 1
        }
        var end = j
        let trailingPunct: Set<Character> = [".", ",", ";", ":", "!", "?", ")"]
        while end > start + 8 && trailingPunct.contains(chars[end - 1]) {
            if chars[end - 1] == ")" {
                let slice = chars[start..<end]
                let opens = slice.filter { $0 == "(" }.count
                let closes = slice.filter { $0 == ")" }.count
                if opens >= closes { break }
            }
            end -= 1
        }
        guard end > start + 8 else { return nil }
        return (String(chars[start..<end]), end)
    }
}

// MARK: - Block-Level SwiftUI Markdown View

// Playback ticks and reply edits should not reformat an unchanged caption.
public struct FeedCaption: View, Equatable {
    public nonisolated static let limit = 4

    public nonisolated static func overflows(_ layouts: Text.LayoutKey.Value) -> Bool {
        layouts.contains { $0.layout.count > limit }
    }

    public let title: String
    public let text: String
    public let onDark: Bool

    public init(title: String, text: String, onDark: Bool = false) {
        self.title = title
        self.text = text
        self.onDark = onDark
    }

    public var body: some View {
        let caption = Text(FeedMarkdown.compactPreview(text, title: title, onDark: onDark))
            .font(.system(size: FeedMarkdown.bodyFontSize, weight: .regular))
            .lineSpacing(2)
            .shadow(color: onDark ? .black.opacity(0.72) : .clear, radius: 2, y: 1)
            .fixedSize(horizontal: false, vertical: true)
        caption.lineLimit(Self.limit)
            // SwiftUI reports isTruncated == false when a whole paragraph
            // is omitted. Probe one more line at the same available width.
            .frame(maxWidth: .infinity, alignment: .leading)
            .background { caption.lineLimit(Self.limit + 1).hidden() }
    }
}

public struct FeedMarkdownView: View, Equatable {
    // Layout probes and remounted pages can ask for the same blocks repeatedly.
    // Cache only the syntax tree so theme, font and selection remain live.
    private final class Parsed {
        let blocks: [FeedMdBlock]
        init(_ text: String) { blocks = FeedMarkdown.parseBlocks(text) }
    }
    @MainActor private static let cache: NSCache<NSString, Parsed> = {
        let cache = NSCache<NSString, Parsed>()
        cache.countLimit = 64
        cache.totalCostLimit = 512 * 1024
        return cache
    }()

    @MainActor private static func blocks(for text: String) -> [FeedMdBlock] {
        let key = text as NSString
        if let hit = cache.object(forKey: key) { return hit.blocks }
        let parsed = Parsed(text)
        cache.setObject(parsed, forKey: key, cost: text.utf8.count)
        return parsed.blocks
    }

    public let text: String
    public var fontSize: CGFloat
    public var onDark: Bool

    public init(text: String, fontSize: CGFloat = FeedMarkdown.bodyFontSize, onDark: Bool = false) {
        self.text = text
        self.fontSize = fontSize
        self.onDark = onDark
    }

    public var body: some View {
        let blocks = Self.blocks(for: text)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { idx, block in
                let isLast = idx == blocks.count - 1
                blockView(block, isFirst: idx == 0, isLast: isLast)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func blockView(_ block: FeedMdBlock, isFirst: Bool, isLast: Bool) -> some View {
        switch block {
        case .heading(let title):
            // TUI-style heading: exact same font size, semibold + primary ink + vertical spacing
            Text(FeedMarkdown.inline(title, fontSize: fontSize, baseBold: true, onDark: onDark))
                .font(.system(size: fontSize, weight: .semibold))
                .lineSpacing(2.5)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, isFirst ? 0 : 10)
                .padding(.bottom, isLast ? 0 : 4)

        case .paragraph(let lines):
            Text(FeedMarkdown.inline(lines.joined(separator: "\n"), fontSize: fontSize, onDark: onDark))
                .font(.system(size: fontSize, weight: .regular))
                .lineSpacing(2.5)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, isLast ? 0 : 7)

        case .list(let items):
            VStack(alignment: .leading, spacing: 3.5) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(item.marker)
                            .font(.system(size: fontSize, weight: .regular, design: item.marker == "•" ? .default : .monospaced))
                            .foregroundStyle(onDark ? Color.white.opacity(0.62) : Color.secondary)
                            .frame(minWidth: item.marker == "•" ? 10 : 18, alignment: .trailing)
                        Text(FeedMarkdown.inline(item.text, fontSize: fontSize, onDark: onDark))
                            .font(.system(size: fontSize, weight: .regular))
                            .lineSpacing(2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, CGFloat(item.indent) * 12)
                }
            }
            .padding(.bottom, isLast ? 0 : 7)

        case .quote(let lines):
            HStack(alignment: .top, spacing: 9) {
                Capsule()
                    .fill(onDark ? Color.white.opacity(0.35) : Color.secondary.opacity(0.45))
                    .frame(width: 2.5)
                Text(
                    FeedMarkdown.inline(
                        lines.joined(separator: "\n"),
                        fontSize: fontSize,
                        baseColor: onDark ? Color.white.opacity(0.76) : Color.secondary,
                        onDark: onDark
                    )
                )
                .font(.system(size: fontSize, weight: .regular))
                .lineSpacing(2.5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 2)
            .padding(.bottom, isLast ? 0 : 7)

        case .codeBlock(_, let code):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(size: fontSize, design: .monospaced))
                    .foregroundStyle(onDark ? Color.white.opacity(0.94) : Color.primary)
                    .lineSpacing(2)
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                onDark ? Color.white.opacity(0.10) : Color.primary.opacity(0.055),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(onDark ? Color.white.opacity(0.14) : Color.primary.opacity(0.10), lineWidth: 0.7)
            )
            .padding(.bottom, isLast ? 0 : 8)

        case .table(let headers, let rows):
            let headerFill = onDark ? Color.white.opacity(0.09) : Color.primary.opacity(0.05)
            ScrollView(.horizontal, showsIndicators: false) {
                // Empty corner cells have no text baseline. Center by row bounds
                // so they cannot pull the other headers above the clip.
                Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(headers.enumerated()), id: \.offset) { _, h in
                            Text(FeedMarkdown.inline(h.isEmpty ? "\u{00a0}" : h, fontSize: fontSize, baseBold: true, onDark: onDark))
                                .font(.system(size: fontSize, weight: .semibold))
                                .fixedSize(horizontal: true, vertical: true)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Rectangle().fill(headerFill))
                        }
                    }

                    Rectangle()
                        .fill(onDark ? Color.white.opacity(0.22) : Color.primary.opacity(0.14))
                        .frame(height: 1)
                        .gridCellUnsizedAxes(.horizontal)

                    ForEach(Array(rows.enumerated()), id: \.offset) { rIdx, row in
                        if rIdx > 0 {
                            Rectangle()
                                .fill(onDark ? Color.white.opacity(0.10) : Color.primary.opacity(0.08))
                                .frame(height: 0.5)
                                .gridCellUnsizedAxes(.horizontal)
                        }
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                Text(FeedMarkdown.inline(cell.isEmpty ? "\u{00a0}" : cell, fontSize: fontSize, onDark: onDark))
                                    .font(.system(size: fontSize, weight: .regular))
                                    .fixedSize(horizontal: true, vertical: true)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
                // Decorate the intrinsic grid, not the full-width scroll viewport.
                .fixedSize(horizontal: true, vertical: true)
                .background(
                    onDark ? Color.black.opacity(0.28) : Color.primary.opacity(0.02),
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(onDark ? Color.white.opacity(0.16) : Color.primary.opacity(0.12), lineWidth: 0.7)
                )
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .modifier(TableScrollEdges())
            .padding(.bottom, isLast ? 0 : 8)

        case .rule:
            Rectangle()
                .fill(onDark ? Color.white.opacity(0.18) : Color.primary.opacity(0.12))
                .frame(height: 1)
                .padding(.vertical, 7)
        }
    }
}

/// Keep the fade on the viewport so the first and last cells can scroll fully into view.
private struct TableScrollEdges: ViewModifier {
    @State private var edges: Edge.Set = []

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Edge.Set.self) { geometry in
                var hidden: Edge.Set = []
                if geometry.visibleRect.minX > 1 { hidden.insert(.leading) }
                if geometry.visibleRect.maxX < geometry.contentSize.width - 1 { hidden.insert(.trailing) }
                return hidden
            } action: { _, hidden in
                edges = hidden
            }
            .overlay {
                HStack(spacing: 0) {
                    if edges.contains(.leading) { blurEdge(from: .leading, to: .trailing) }
                    Spacer(minLength: 0)
                    if edges.contains(.trailing) { blurEdge(from: .trailing, to: .leading) }
                }
                .allowsHitTesting(false)
            }
            .mask {
                HStack(spacing: 0) {
                    if edges.contains(.leading) { gradient(from: .trailing, to: .leading) }
                    Rectangle()
                    if edges.contains(.trailing) { gradient(from: .leading, to: .trailing) }
                }
            }
    }

    private func gradient(from: UnitPoint, to: UnitPoint) -> some View {
        LinearGradient(colors: [.black, .clear], startPoint: from, endPoint: to)
            .frame(width: 22)
    }

    private func blurEdge(from: UnitPoint, to: UnitPoint) -> some View {
        Rectangle().fill(.ultraThinMaterial).frame(width: 22)
            .mask(gradient(from: from, to: to))
    }
}
