import Foundation

let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let cases = try JSONDecoder().decode([[String]].self, from: data)
for row in cases {
    let result = FeedMarkdown.displayTitle(row[1], body: row[2], source: row[0])
    precondition(result == row[3], "Unexpected title \(result) for \(row)")
}
print("Swift feed titles passed \(cases.count) cases")
