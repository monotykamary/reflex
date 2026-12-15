import Foundation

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
