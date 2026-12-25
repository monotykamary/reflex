import Foundation
import LocalAuthentication
import Security

struct VerifiedAction: Encodable, Sendable {
    enum Choice: String, Encodable, Sendable { case stop, resume }
    let domain = "dev.reflex.feed.action.v1"
    let eventId = UUID().uuidString.lowercased()
    let targetId: String
    let revision: Int
    let action: Choice
    let at = Int(Date.now.timeIntervalSince1970 * 1000)

    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    // Restrict the permanent key to the signed desktop app's private group.
    // Never import a key or fall back to a file-backed signing credential.
    private static let group = "35R8MS8N5Q.dev.reflex.app"
    private static let tag = Data("dev.reflex.feed.action.v1".utf8)

    private static func key(context: LAContext) throws -> SecKey? {
        let query: [CFString: Any] = [
            kSecClass: kSecClassKey, kSecAttrKeyClass: kSecAttrKeyClassPrivate,
            kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrTokenID: kSecAttrTokenIDSecureEnclave,
            kSecAttrApplicationTag: tag, kSecAttrAccessGroup: group,
            kSecUseDataProtectionKeychain: true, kSecUseAuthenticationContext: context,
            kSecReturnRef: true, kSecMatchLimit: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() else {
            throw Failure("Signing key unavailable. Use a signed Reflex build with private Keychain access (\(status)).")
        }
        return (item as! SecKey)
    }

    private static func publicKey(_ key: SecKey) throws -> String {
        guard let pub = SecKeyCopyPublicKey(key),
              let data = SecKeyCopyExternalRepresentation(pub, nil) as Data?, data.count == 65 else {
            throw Failure("Cannot read the signing key’s public identity.")
        }
        return data.base64EncodedString()
    }

    static func enrollment(create: Bool) throws -> String? {
        let context = LAContext()
        context.interactionNotAllowed = true
        if let existing = try key(context: context) { return try publicKey(existing) }
        guard create else { return nil }
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
              context.biometryType == .touchID,
              let acl = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                         [.privateKeyUsage, .biometryCurrentSet], nil) else {
            throw Failure("Set up Touch ID on this Mac before creating a signing key.")
        }
        let attributes: [CFString: Any] = [
            kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256,
            kSecAttrTokenID: kSecAttrTokenIDSecureEnclave, kSecUseDataProtectionKeychain: true,
            kSecPrivateKeyAttrs: [
                kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag,
                kSecAttrAccessGroup: group, kSecAttrAccessControl: acl
            ] as [CFString: Any]
        ]
        var error: Unmanaged<CFError>?
        guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
            throw error?.takeRetainedValue() as Error? ?? Failure("Secure Enclave unavailable.")
        }
        return try publicKey(privateKey)
    }

    func payload() throws -> Data {
        guard targetId.wholeMatch(of: #/f_[a-zA-Z0-9_-]{1,94}/#) != nil, revision > 0 else {
            throw Failure("Invalid post ID or revision.")
        }
        return try JSONEncoder().encode(self)
    }

    func sign(expectedKey: String, directory: URL) throws {
        let data = try payload()
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        context.localizedReason = "Sign \(action.rawValue.uppercased()) for \(targetId), revision \(revision)"
        defer { context.invalidate() }
        guard let privateKey = try Self.key(context: context),
              try Self.publicKey(privateKey) == expectedKey else {
            throw Failure("The signing key changed. Check enrollment before continuing.")
        }
        var error: Unmanaged<CFError>?
        guard let signature = SecKeyCreateSignature(privateKey, .ecdsaSignatureMessageX962SHA256,
                                                     data as CFData, &error) as Data? else {
            throw error?.takeRetainedValue() as Error? ?? Failure("Touch ID did not authorize this action.")
        }
        try save(payload: data, signature: signature, directory: directory)
    }

    func save(payload: Data, signature: Data, directory: URL) throws {
        let folder = directory.appendingPathComponent("verified-actions-v1").appendingPathComponent(targetId)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let record = try JSONEncoder().encode(["payload": payload.base64EncodedString(),
                                               "signature": signature.base64EncodedString()])
        try record.write(to: folder.appendingPathComponent(eventId + ".json"), options: .atomic)
    }
}
