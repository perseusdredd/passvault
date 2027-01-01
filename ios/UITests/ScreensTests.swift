import XCTest

/// Walks through the app like a new user and keeps a picture of every screen (the "screens" artifact in CI).
@MainActor
final class ScreensTests: XCTestCase {
    private let app = XCUIApplication()
    private let master = "correct horse battery"

    override func setUp() async throws { continueAfterFailure = false }

    private func picture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "missing: \(element)", file: file, line: line)
        element.tap()
    }

    private func type(_ text: String, into element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        tap(element, file: file, line: line)
        element.typeText(text)
    }

    func testFromANewVaultToEveryScreen() {
        app.launchArguments = ["-vaultFile", "ui-\(UUID().uuidString).json", "-askedForAutofill", "YES", "-AppleLanguages", "(tr)"]
        app.launch()

        XCTAssertTrue(app.secureTextFields["Ana parola"].waitForExistence(timeout: 60))
        picture("01-onboarding")
        type(master, into: app.secureTextFields["Ana parola"])
        type(master, into: app.secureTextFields["Ana parolayı doğrulayın"])
        app.swipeUp()
        tap(app.buttons["Kasayı oluştur"])
        XCTAssertTrue(app.switches["ack"].waitForExistence(timeout: 60))
        picture("02-secret-key")
        app.switches["ack"].switches.firstMatch.tap()
        tap(app.buttons["Kaydettim"])

        XCTAssertTrue(app.buttons["new"].waitForExistence(timeout: 20))
        picture("03-empty")
        addLogin("GitHub", "ada", "k7#Vq!mZ2p@Lw9xT", "github.com", code: "GEZDGNBVGY3TQOJQ", shot: "04-editor")
        addLogin("Örnek Banka", "ada@example.com", "123456", "example.com")
        addLogin("Forum", "ada", "123456", "http://forum.example.org")
        picture("05-list")

        tap(app.staticTexts["GitHub"])
        XCTAssertTrue(app.staticTexts["ada"].waitForExistence(timeout: 20))
        picture("06-detail")
        tap(app.buttons["Parola göster"])
        picture("07-detail-shown")
        app.navigationBars.buttons.firstMatch.tap()

        tap(app.tabBars.buttons["Üreteç"])
        XCTAssertTrue(app.staticTexts["generated"].waitForExistence(timeout: 20))
        picture("08-generator")
        tap(app.buttons["Parola cümlesi"])
        picture("09-generator-words")

        tap(app.tabBars.buttons["Denetim"])
        XCTAssertTrue(app.staticTexts["Forum"].firstMatch.waitForExistence(timeout: 20))
        picture("10-audit")

        tap(app.tabBars.buttons["Diğer"])
        XCTAssertTrue(app.buttons["account"].waitForExistence(timeout: 20))
        picture("11-more")
        app.swipeUp()
        picture("12-more-end")
        tap(app.buttons["data"])
        XCTAssertTrue(app.staticTexts["Dışa aktar"].firstMatch.waitForExistence(timeout: 20))
        picture("13-data")
        app.navigationBars.buttons.firstMatch.tap()
        app.swipeDown()
        tap(app.buttons["account"])
        XCTAssertTrue(app.textFields["E-posta"].waitForExistence(timeout: 20))
        picture("14-account")
        app.navigationBars.buttons.firstMatch.tap()

        tap(app.tabBars.buttons["Kasa"])
        tap(app.buttons["Kasayı kilitle"])
        type("yanlis", into: app.secureTextFields["Ana parola"])
        tap(app.buttons["Kilidi aç"])
        XCTAssertTrue(app.staticTexts["Ana parola yanlış."].waitForExistence(timeout: 20))
        picture("15-wrong-password")
        app.secureTextFields["Ana parola"].typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 10) + master + "\n")
        XCTAssertTrue(app.staticTexts["GitHub"].waitForExistence(timeout: 20))
        picture("16-unlocked")
    }

    private func addLogin(_ title: String, _ user: String, _ password: String, _ site: String, code: String? = nil, shot: String? = nil) {
        tap(app.buttons["new"])
        tap(app.buttons["Hesap"])
        type(title, into: app.textFields["title"])
        type(user, into: app.textFields["field-username"])
        type(password, into: app.secureTextFields["Parola"])
        if let shot { picture(shot) }
        type(site, into: app.textFields["Web sitesi"])
        if let code {
            app.swipeUp()
            type(code, into: app.secureTextFields["Tek kullanımlık parola (TOTP)"])
        }
        tap(app.buttons["save"])
        XCTAssertTrue(app.staticTexts[user].firstMatch.waitForExistence(timeout: 20))
        app.navigationBars.buttons.firstMatch.tap() // a new item opens; back to the list
    }
}
