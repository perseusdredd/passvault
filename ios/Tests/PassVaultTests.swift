import CryptoKit
import UIKit
import XCTest
@testable import PassVault

final class PassVaultTests: XCTestCase {
    /// RFC 6238 appendix B
    func testOneTimeCodes() {
        func code(_ seed: String, _ algorithm: String) -> String {
            OneTimeCode(key: Data(seed.utf8), algorithm: algorithm, digits: 8, period: 30).code(at: Date(timeIntervalSince1970: 1_111_111_109))
        }
        let digits = String(repeating: "1234567890", count: 7)
        XCTAssertEqual(code(String(digits.prefix(20)), "SHA1"), "07081804")
        XCTAssertEqual(code(String(digits.prefix(32)), "SHA256"), "68084774")
        XCTAssertEqual(code(String(digits.prefix(64)), "SHA512"), "25091201")
    }

    func testEntryFromTheWebSideAndSiteMatching() throws {
        let json = #"[{"id":"1","title":"Site","user":"ada","password":"pw","otp":{"key":"MTIzNDU=","algorithm":"SHA1","digits":6,"period":30},"sites":[{"host":"example.com","exact":false},{"host":"a.test","exact":true}]}]"#
        let entry = try JSONDecoder().decode([AutofillEntry].self, from: Data(json.utf8))[0]
        XCTAssertEqual(entry.otp?.key, Data("12345".utf8))
        XCTAssertTrue(entry.sites[0].matches("login.example.com"))
        XCTAssertFalse(entry.sites[0].matches("badexample.com"))
        XCTAssertFalse(entry.sites[1].matches("b.a.test"))
    }

    /// A key made by Web Crypto (the browser extension) signs here; the key pair exists only for this test.
    func testPasskeyFromTheWebSideSigns() throws {
        let passkey = Passkey(rpId: "example.com", credentialId: Data([1]), userHandle: Data([2]),
                              privateKey: try XCTUnwrap(Data(base64Encoded: "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg9oDpX1+63XQA82X9bdY0sfgwJFs8/OTY39JsHIwcDjahRANCAAReBHqZUwvkC8x47wZ6g0V8c6TD8tK+mBFQMHwXDo2/Ub7JSaCJC1ZPVMEUzJbIM80Y+2RbVx67TOgXXTZetQUX")))
        let hash = Data(SHA256.hash(data: Data("client".utf8)))
        let signed = try passkey.assertion(hash)
        XCTAssertEqual(signed.authenticatorData, Data(SHA256.hash(data: Data("example.com".utf8))) + Data([0x05, 0, 0, 0, 0]))
        let publicKey = try P256.Signing.PublicKey(derRepresentation: XCTUnwrap(Data(base64Encoded: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEXgR6mVML5AvMeO8GeoNFfHOkw/LSvpgRUDB8Fw6Nv1G+yUmgiQtWT1TBFMyWyDPNGPtkW1ceu0zoF102XrUFFw==")))
        XCTAssertTrue(publicKey.isValidSignature(try .init(derRepresentation: signed.signature), for: signed.authenticatorData + hash))
    }

    func testNewPasskey() throws {
        let made = Passkey.create(rpId: "example.com", userHandle: Data([7]))
        let hash = Data(SHA256.hash(data: Data("client".utf8)))
        let signed = try made.passkey.assertion(hash)
        let publicKey = try P256.Signing.PublicKey(derRepresentation: made.publicKey)
        XCTAssertTrue(publicKey.isValidSignature(try .init(derRepresentation: signed.signature), for: signed.authenticatorData + hash))
        // { fmt: "none", attStmt: {}, authData: rp hash, flags, counter, AAGUID, id, COSE key }
        let head = Data([0xa3, 0x63]) + Data("fmt".utf8) + Data([0x64]) + Data("none".utf8) + Data([0x67]) + Data("attStmt".utf8) + Data([0xa0, 0x68]) + Data("authData".utf8) + Data([0x58, 164])
        XCTAssertEqual(made.attestation.prefix(head.count), head)
        let data = Data(made.attestation.dropFirst(head.count))
        XCTAssertEqual(data.count, 164)
        XCTAssertEqual(data[32], 0x45)
        XCTAssertEqual(Data(data[53..<87]), Data([0, 32]) + made.passkey.credentialId)
        XCTAssertEqual(Data(data[97..<129]) + Data(data[132..<164]), publicKey.rawRepresentation)
    }

    /// The bundled core starts, has Web Crypto (needs a secure context) and creates a vault that reaches the file on disk.
    @MainActor
    func testCoreCreatesAndOpensAVault() async throws {
        let model = AppModel()
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.addSubview(model.engine.webView)
        window.makeKeyAndVisible()
        for _ in 0..<120 where model.phase == .starting { try await Task.sleep(for: .milliseconds(500)) }
        XCTAssertEqual(model.phase, .onboarding)
        XCTAssertEqual(model.t("ios.vault"), "Kasa")
        let made: Created = try await model.call("vault.create", ["masterPassword": "correct horse battery"])
        XCTAssertTrue(made.ok)
        model.didUnlock()
        var draft: Draft = try await model.call("ui.newDraft", ["type": "login"])
        draft.title = "Örnek"
        let saved: SaveResult = try await model.call("ui.save", ["draft": JSONSerialization.jsonObject(with: JSONEncoder().encode(draft))])
        XCTAssertNotNil(saved.id)
        await model.lock()
        XCTAssertEqual(model.phase, .locked)
        do {
            let _: Unlocked = try await model.call("ui.unlock", ["password": "nope"])
            XCTFail("a wrong password opened the vault")
        } catch { XCTAssertEqual(error.localizedDescription, "Ana parola yanlış.") }
        let opened: Unlocked = try await model.call("ui.unlock", ["password": "correct horse battery"])
        XCTAssertEqual(opened.failed, 1)
        let list: ItemList = try await model.call("ui.list")
        XCTAssertEqual(list.groups.flatMap(\.items).map(\.title), ["Örnek"])
    }
}
