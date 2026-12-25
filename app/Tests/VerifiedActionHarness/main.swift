import Foundation
import CryptoKit

// No real credential or interactive prompts. Export a public compatibility
// vector for the daemon tests using a fresh throwaway software key.
let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? FileManager.default.removeItem(at: directory) }
let key = P256.Signing.PrivateKey()
var receipts = [[String:String]]()
for action in [VerifiedAction.Choice.stop, .resume] {
    let event = VerifiedAction(targetId: "f_fixture_1", revision: 1234, action: action)
    let payload = try event.payload()
    let signature = try key.signature(for: payload)
    precondition(key.publicKey.isValidSignature(signature, for: payload))
    try event.save(payload: payload, signature: signature.derRepresentation, directory: directory)
    let url = directory.appendingPathComponent("verified-actions-v1/f_fixture_1/\(event.eventId).json")
    let record = try JSONDecoder().decode([String:String].self, from: Data(contentsOf: url))
    precondition(record["payload"] == payload.base64EncodedString())
    receipts.append(record)
}
precondition(receipts[0] != receipts[1])
for target in ["", "f_a/../b", "f_a\n", "f_a\u{202e}"] {
    precondition((try? VerifiedAction(targetId: target, revision: 1, action: .stop).payload()) == nil)
}
let vector: [String:Any] = ["publicKey":key.publicKey.x963Representation.base64EncodedString(), "receipts":receipts]
print(String(decoding: try JSONSerialization.data(withJSONObject: vector, options: [.prettyPrinted,.sortedKeys]), as: UTF8.self))
