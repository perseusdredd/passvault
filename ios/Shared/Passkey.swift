import CryptoKit
import Foundation

/// WebAuthn with ES256, as src/content/passkey/webauthn.ts: same flags, zero counter, "none" attestation.
struct Passkey: Codable {
    let rpId: String
    let credentialId: Data
    let userHandle: Data
    /// PKCS#8
    let privateKey: Data

    /// User present and verified: Face ID or Touch ID ran before every use.
    private static let verified: UInt8 = 0x05
    private static let attested: UInt8 = 0x40

    func assertion(_ clientDataHash: Data) throws -> (authenticatorData: Data, signature: Data) {
        let data = Self.header(rpId, Self.verified)
        let signature = try P256.Signing.PrivateKey(derRepresentation: privateKey).signature(for: data + clientDataHash)
        return (data, signature.derRepresentation)
    }

    static func create(rpId: String, userHandle: Data) -> (passkey: Passkey, publicKey: Data, attestation: Data) {
        let key = P256.Signing.PrivateKey()
        let id = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        let point = key.publicKey.rawRepresentation // x || y
        // COSE key: { 1: 2, 3: -7, -1: 1, -2: x, -3: y }
        let cose = Data([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]) + point.prefix(32) + Data([0x22, 0x58, 0x20]) + point.suffix(32)
        let data = header(rpId, verified | attested) + Data(count: 16) + Data([0, UInt8(id.count)]) + id + cose
        // CBOR { "fmt": "none", "attStmt": {}, "authData": data }; data is 164 bytes, so its length fits one byte
        let attestation = Data([0xa3, 0x63]) + Data("fmt".utf8) + Data([0x64]) + Data("none".utf8) + Data([0x67]) + Data("attStmt".utf8)
            + Data([0xa0, 0x68]) + Data("authData".utf8) + Data([0x58, UInt8(data.count)]) + data
        return (Passkey(rpId: rpId, credentialId: id, userHandle: userHandle, privateKey: key.derRepresentation), key.publicKey.derRepresentation, attestation)
    }

    private static func header(_ rpId: String, _ flags: UInt8) -> Data {
        Data(SHA256.hash(data: Data(rpId.utf8))) + Data([flags]) + Data(count: 4)
    }
}

/// A passkey made in the AutoFill extension, kept in the Keychain until the app puts it into the vault (ios/web/autofill.ts).
struct NewPasskey: Codable {
    let passkey: Passkey
    let publicKey: Data
    let userName: String
    /// ms since 1970
    let createdAt: Double
}

enum PasskeyInbox {
    private static let service = "PassVault new passkeys"

    private static var query: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecUseDataProtectionKeychain: true]
    }

    static func add(_ new: NewPasskey) throws {
        let item: [CFString: Any] = [kSecAttrAccount: new.passkey.credentialId.base64EncodedString(), kSecValueData: try JSONEncoder().encode(new),
                                     kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemAdd(query.merging(item) { $1 } as CFDictionary, nil)
        guard status == errSecSuccess else { throw BiometricStore.Failure(status: status) }
    }

    static func all() throws -> [NewPasskey] {
        var out: CFTypeRef?
        let status = SecItemCopyMatching(query.merging([kSecReturnData: true, kSecReturnAttributes: true, kSecMatchLimit: kSecMatchLimitAll]) { $1 } as CFDictionary, &out)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = out as? [[CFString: Any]] else { throw BiometricStore.Failure(status: status) }
        return items.compactMap { ($0[kSecValueData] as? Data).flatMap { try? JSONDecoder().decode(NewPasskey.self, from: $0) } }
    }

    static func remove(_ credentialId: String) { SecItemDelete(query.merging([kSecAttrAccount: credentialId]) { $1 } as CFDictionary) }
}
