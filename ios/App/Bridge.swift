import AuthenticationServices
import CryptoKit
import LocalAuthentication
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Answers the desktop shell's commands (src-tauri/src/main.rs) on iOS, plus `autofill_update` and `print`.
@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var webView: WKWebView?
    private var copied: Int?
    private var saved = true
    /// "ready", "failed", "locked" and "changed" from ios/web/main.ts
    var onCore: ((_ command: String, _ message: String) -> Void)?

    /// The message is what the page sees as the rejection reason.
    private struct Refusal: Error { let message: String }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == BundledFiles.scheme,
              let body = message.body as? [String: Any], let command = body["cmd"] as? String
        else { return (nil, "unsupported") }
        do {
            return (try await run(command, body["args"] as? [String: Any] ?? [:]) ?? NSNull(), nil)
        } catch let refusal as Refusal {
            return (nil, refusal.message)
        } catch {
            return (nil, "failed: \(error)")
        }
    }

    private func run(_ command: String, _ args: [String: Any]) async throws -> Any? {
        switch command {
        case "load_store":
            let file = try Self.vaultFile()
            // only a missing file means "new device"; a read error must not start an empty vault over the real one
            return FileManager.default.fileExists(atPath: file.path) ? try String(contentsOf: file, encoding: .utf8) : "{}"
        case "save_store":
            saved = false
            try Data(text(args, "data").utf8).write(to: Self.vaultFile(), options: .atomic)
            saved = true
        case "write_clipboard":
            copy(try text(args, "text"), for: 180)
        case "clear_clipboard":
            clearClipboard()
        case "idle_state":
            return [0, false, 0] // the page locks by wall clock when it becomes visible again
        case "open_url":
            guard let url = URL(string: try text(args, "url")), ["https", "http"].contains(url.scheme) else { throw Refusal(message: "invalid") }
            await UIApplication.shared.open(url)
        case "hello_enroll":
            guard LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { throw Refusal(message: "unsupported") }
            try BiometricStore.save(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }, as: BiometricStore.quickUnlock)
        case "hello_sign":
            guard let challenge = args["challenge"] as? [UInt8] else { throw Refusal(message: "invalid") }
            do {
                let secret = try await BiometricStore.read(BiometricStore.quickUnlock, reason: localized("Kasanın kilidini aç", "Unlock your vault"))
                return HMAC<SHA256>.authenticationCode(for: challenge, using: SymmetricKey(data: secret)).map { Int($0) }
            } catch let failure as BiometricStore.Failure where failure.isCancelled {
                throw Refusal(message: "cancelled")
            }
        case "autofill_update":
            try await updateAutofill(Data(text(args, "entries").utf8))
        case "new_passkeys":
            return String(decoding: try JSONEncoder().encode(PasskeyInbox.all()), as: UTF8.self)
        case "new_passkey_stored":
            // the Keychain copy goes only once the vault with the passkey is on disk
            if saved { PasskeyInbox.remove(try text(args, "credentialId")) }
        case "ready", "failed", "locked", "changed":
            onCore?(command, args["message"] as? String ?? "")
        case "print":
            guard let webView else { return nil }
            let printer = UIPrintInteractionController.shared
            printer.printFormatter = webView.viewPrintFormatter()
            printer.present(animated: true)
        default:
            throw Refusal(message: "unsupported")
        }
        return nil
    }

    /// Not to other devices; iOS removes it after `seconds` (0: never) even when the app is closed.
    func copy(_ text: String, for seconds: Int) {
        var options: [UIPasteboard.OptionsKey: Any] = [.localOnly: true]
        if seconds > 0 { options[.expirationDate] = Date(timeIntervalSinceNow: TimeInterval(seconds)) }
        UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: text]], options: options)
        copied = UIPasteboard.general.changeCount
    }

    func clearClipboard() {
        if copied == UIPasteboard.general.changeCount { UIPasteboard.general.items = [] } // something copied since then is not ours
        copied = nil
    }

    private func text(_ args: [String: Any], _ name: String) throws -> String {
        guard let value = args[name] as? String else { throw Refusal(message: "invalid") }
        return value
    }

    private static var vaultName: String {
        #if DEBUG
        if let name = UserDefaults.standard.string(forKey: "vaultFile") { return name } // UI tests: a vault of their own
        #endif
        return "vault.json"
    }

    /// The encrypted vault, as the desktop app stores it.
    private static func vaultFile() throws -> URL {
        try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appending(path: vaultName)
    }

    /// Turning PassVault on in iOS settings is the opt-in: until then no copy leaves the vault.
    private func updateAutofill(_ json: Data) async throws {
        let store = ASCredentialIdentityStore.shared
        var enabled = await store.state().isEnabled
        if !enabled, !UserDefaults.standard.bool(forKey: "askedForAutofill") {
            UserDefaults.standard.set(true, forKey: "askedForAutofill")
            enabled = await ASSettingsHelper.requestToTurnOnCredentialProviderExtension()
        }
        guard enabled else { return BiometricStore.delete(BiometricStore.logins) }

        let entries = try JSONDecoder().decode([AutofillEntry].self, from: json)
        try BiometricStore.save(json, as: BiometricStore.logins)
        var identities: [any ASCredentialIdentity] = []
        for entry in entries {
            for site in entry.sites {
                let service = site.exact
                    ? ASCredentialServiceIdentifier(identifier: "https://\(site.host)", type: .URL)
                    : ASCredentialServiceIdentifier(identifier: site.host, type: .domain)
                if entry.password != nil {
                    identities.append(ASPasswordCredentialIdentity(serviceIdentifier: service, user: entry.user, recordIdentifier: entry.id))
                }
                if entry.otp != nil {
                    identities.append(ASOneTimeCodeCredentialIdentity(serviceIdentifier: service, label: entry.user.isEmpty ? entry.title : entry.user, recordIdentifier: entry.id))
                }
            }
            if let passkey = entry.passkey {
                identities.append(ASPasskeyCredentialIdentity(relyingPartyIdentifier: passkey.rpId, userName: entry.user, credentialID: passkey.credentialId,
                                                              userHandle: passkey.userHandle, recordIdentifier: entry.id))
            }
        }
        try await store.replaceCredentialIdentities(identities)
    }
}
