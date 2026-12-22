import WebKit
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

    /// The bundled UI starts, has Web Crypto (needs a secure context) and creates a vault that reaches the file on disk.
    @MainActor
    func testWebAppCreatesAndSavesAVault() async throws {
        let controller = WebAppController()
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        var ready = false
        for _ in 0..<120 where !ready {
            try await Task.sleep(for: .milliseconds(500))
            ready = (try? await controller.webView.evaluateJavaScript("!!document.querySelector('#app button')")) as? Bool == true
        }
        XCTAssertTrue(ready, "the UI did not render")
        let result = try await controller.webView.callAsyncJavaScript("""
        const rpc = (method, payload) => chrome.runtime.sendMessage({ __passvault: true, method, payload });
        const made = await rpc('vault.create', { masterPassword: 'correct horse battery' });
        await rpc('vault.lock', {});
        const wrong = await rpc('vault.unlock', { masterPassword: 'nope' });
        const right = await rpc('vault.unlock', { masterPassword: 'correct horse battery' });
        const stored = await window.__TAURI_INTERNALS__.invoke('load_store');
        return JSON.stringify({ secure: isSecureContext, made: made.ok, wrong: wrong.ok, right: right.ok, saved: stored.includes('pv:blob') });
        """, contentWorld: .page) as? String
        XCTAssertEqual(result, #"{"secure":true,"made":true,"wrong":false,"right":true,"saved":true}"#)
    }
}
