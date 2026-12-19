import Foundation
import SwiftUI

let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let cases = try JSONDecoder().decode([[String]].self, from: data)
for row in cases {
    let result = FeedMarkdown.displayTitle(row[1], body: row[2], source: row[0])
    precondition(result == row[3], "Unexpected title \(result) for \(row)")
}
print("Swift feed titles passed \(cases.count) cases")

let report = String(repeating: "- A finding with **Markdown**\n", count: 80)
let copy = FeedMarkdown.reelCopy(title: "V3 fix\n\n" + report, body: "", source: "explicit")
precondition(copy.title == "V3 fix" && copy.body == String(report.dropLast()))
let separate = FeedMarkdown.reelCopy(title: "Two\nlines", body: report, source: "explicit")
precondition(separate.title == "Two\nlines" && separate.body == report)

let machineComparison = """
| | desk-1 | Air |
|---|---|---|
| Status | Blocked | Working |
| Permission card | Visible | Missing |
| Sequence number | 333966274 | 334058174 |
"""
precondition(FeedMarkdown.parseBlocks(machineComparison) == [
    .table(headers: ["", "desk-1", "Air"], rows: [
        ["Status", "Blocked", "Working"], ["Permission card", "Visible", "Missing"],
        ["Sequence number", "333966274", "334058174"]
    ])
])


@MainActor
func checkCaptionLayout() {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: NSRect(x: -5000, y: 0, width: 460, height: 400),
                          styleMask: .borderless, backing: .buffered, defer: false)
    window.orderFrontRegardless()
    defer { window.orderOut(nil) }
    func check(_ title: String, _ body: String, width: CGFloat = 320, truncated: Bool) {
        var result: Bool?
        let caption = FeedCaption(title: title, text: body, onDark: true)
            .equatable()
            .onPreferenceChange(Text.LayoutKey.self) { layouts in
                result = FeedCaption.overflows(layouts)
            }
            .frame(width: width)
        window.contentView = NSHostingView(rootView: caption)
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        precondition(result == truncated, "Caption \(title.prefix(12)) / \(body.prefix(18)) got \(String(describing: result))")
    }
    check("Title", "One\nTwo\nThree", truncated: false)
    check("Title", "One\nTwo\nThree\nFour", truncated: true)
    check("Title", String(repeating: "W", count: 68), width: 140, truncated: true)
    check("Title", String(repeating: "W", count: 68), width: 380, truncated: false)
    check(String(repeating: "Title ", count: 60), "", truncated: true)
    check("", "1\n2\n3\n4", truncated: false)
    check("Table", machineComparison, truncated: true)
    check("", "```\na\nb\nc\nd\ne\n```", truncated: true)
    print("Four-line caption layout passed for titles, wrapping, tables and code")
}
MainActor.assumeIsolated { checkCaptionLayout() }
