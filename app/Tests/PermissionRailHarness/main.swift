import Foundation

// The Rust proof checks this same truth table for every input combination.
let path = CommandLine.arguments[1]
let table = try String(contentsOfFile: path, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
precondition(table.count == 16)
for (mask, expected) in table.enumerated() {
    let hide = PermissionRail.shouldHide(pinned: mask & 1 != 0, menu: mask & 2 != 0,
                                         elapsed: mask & 4 != 0, permission: mask & 8 != 0)
    precondition(hide == (expected == "1"))
}
for seconds in [0, 6, 7, 60, 3600] {
    precondition(!PermissionRail.shouldHide(pinned: false, menu: false, elapsed: seconds > 6, permission: true))
}
print("PASS permission rail timeout and all 16 proof cases")
