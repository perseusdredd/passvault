import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// One login or passkey for AutoFill, written by ios/web/autofill.ts: keep both in step.
struct AutofillEntry: Codable, Identifiable {
    struct Site: Codable {
        let host: String
        let exact: Bool

        func matches(_ h: String) -> Bool { h == host || (!exact && h.hasSuffix("." + host)) }
    }

    let id: String
    let title: String
    let user: String
    let password: String?
    let otp: OneTimeCode?
    var passkey: Passkey?
    let sites: [Site]
}

/// RFC 6238 (the vault side is src/core/totp).
struct OneTimeCode: Codable {
    let key: Data
    let algorithm: String
    let digits: Int
    let period: Int

    func code(at date: Date = Date()) -> String {
        var counter = (UInt64(date.timeIntervalSince1970) / UInt64(period)).bigEndian
        let message = Data(bytes: &counter, count: 8)
        let secret = SymmetricKey(data: key)
        let mac: [UInt8] = switch algorithm {
        case "SHA256": Array(HMAC<SHA256>.authenticationCode(for: message, using: secret))
        case "SHA512": Array(HMAC<SHA512>.authenticationCode(for: message, using: secret))
        default: Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: secret))
        }
        let offset = Int(mac[mac.count - 1] & 0x0f)
        let number = mac[offset..<offset + 4].reduce(UInt64(0)) { $0 << 8 | UInt64($1) } & 0x7fff_ffff
        let modulus = (0..<digits).reduce(UInt64(1)) { n, _ in n * 10 }
        let text = String(number % modulus)
        return String(repeating: "0", count: digits - text.count) + text
    }
}

/// Keychain values that need Face ID / Touch ID on every read, stay on this device, and die when the
/// enrolled faces or fingers change. The app and the AutoFill extension share the access group.
enum BiometricStore {
    /// Every login for AutoFill, as JSON.
    /// shortcut: one Keychain value holds them all, move to an encrypted App Group file if vaults reach several MB.
    static let logins = "autofill-logins"
    /// Random secret that seals the master password for quick unlock (src/popup/quickunlock.ts).
    static let quickUnlock = "quick-unlock"

    struct Failure: Error {
        let status: OSStatus
        /// Nothing saved yet, or the enrolled biometrics changed.
        var isMissing: Bool { status == errSecItemNotFound }
        var isCancelled: Bool { status == errSecUserCanceled }
    }

    private static func query(_ name: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "PassVault", kSecAttrAccount: name,
         kSecUseDataProtectionKeychain: true]
    }

    static func save(_ data: Data, as name: String) throws {
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil)
        else { throw Failure(status: errSecParam) }
        delete(name) // an update would ask for Face ID; delete and add do not
        let status = SecItemAdd(query(name).merging([kSecAttrAccessControl: access, kSecValueData: data]) { $1 } as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    /// Shows Face ID / Touch ID.
    static func read(_ name: String, reason: String) async throws -> Data {
        try await Task.detached { // SecItemCopyMatching blocks until the user answers
            let context = LAContext()
            context.localizedReason = reason
            var out: CFTypeRef?
            let status = SecItemCopyMatching(query(name).merging([kSecReturnData: true, kSecUseAuthenticationContext: context]) { $1 } as CFDictionary, &out)
            guard status == errSecSuccess, let data = out as? Data else { throw Failure(status: status) }
            return data
        }.value
    }

    static func delete(_ name: String) { SecItemDelete(query(name) as CFDictionary) }
}

func localized(_ tr: String, _ en: String) -> String {
    Locale.preferredLanguages.first?.hasPrefix("tr") == true ? tr : en
}
