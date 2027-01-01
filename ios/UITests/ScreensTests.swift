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

    /// A slow simulator drops taps during an animation: try until the tab is really selected.
    private func open(_ tab: String) {
        let button = app.tabBars.buttons[tab]
        for _ in 0..<5 {
            tap(button)
            if XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isSelected == true"), object: button)], timeout: 4) == .completed { return }
        }
        XCTFail("tab \(tab) did not open")
    }

    /// Long forms build their rows while scrolling.
    private func scroll(to element: XCUIElement) {
        let low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        for _ in 0..<12 where !(element.exists && element.isHittable && element.frame.maxY < 780) {
            low.press(forDuration: 0.05, thenDragTo: low.withOffset(CGVector(dx: 0, dy: -260)), withVelocity: .slow, thenHoldForDuration: 0.1)
        }
    }

    /// Scrolls the field between the bars and the keyboard, then types once it really has the focus.
    private func type(_ text: String, into element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), "missing: \(element)", file: file, line: line)
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
        for _ in 0..<6 {
            let y = element.frame.midY
            if y > 130, y < 480 { break }
            middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: y > 480 ? -150 : 150)), withVelocity: .slow, thenHoldForDuration: 0.1)
        }
        let focus = NSPredicate(format: "hasKeyboardFocus == true")
        for _ in 0..<3 {
            element.tap()
            if XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: focus, object: element)], timeout: 4) == .completed { break }
        }
        element.typeText(text)
    }

    func testFromANewVaultToEveryScreen() {
        launch()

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

        open("Üreteç")
        XCTAssertTrue(app.staticTexts["generated"].waitForExistence(timeout: 20))
        picture("08-generator")
        tap(app.buttons["Parola cümlesi"])
        picture("09-generator-words")

        open("Denetim")
        XCTAssertTrue(app.staticTexts["Forum"].firstMatch.waitForExistence(timeout: 20))
        picture("10-audit")

        open("Diğer")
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

        open("Kasa")
        tap(app.buttons["Kasayı kilitle"])
        type("yanlis", into: app.secureTextFields["Ana parola"])
        tap(app.buttons["Kilidi aç"])
        XCTAssertTrue(app.staticTexts["Ana parola yanlış."].waitForExistence(timeout: 20))
        picture("15-wrong-password")
        app.secureTextFields["Ana parola"].typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 10) + master + "\n")
        XCTAssertTrue(app.staticTexts["GitHub"].waitForExistence(timeout: 20))
        picture("16-unlocked")
    }

    private func launch(_ arguments: [String] = []) {
        app.launchArguments = ["-vaultFile", "ui-\(UUID().uuidString).json", "-askedForAutofill", "YES", "-AppleLanguages", "(tr)"] + arguments
        app.launch()
        XCTAssertTrue(app.secureTextFields["Ana parola"].waitForExistence(timeout: 90)) // a new simulator starts its first web process slowly
    }

    private func createVault() {
        type(master, into: app.secureTextFields["Ana parola"])
        type(master, into: app.secureTextFields["Ana parolayı doğrulayın"])
        app.swipeUp()
        tap(app.buttons["Kasayı oluştur"])
        XCTAssertTrue(app.switches["ack"].waitForExistence(timeout: 60))
        app.switches["ack"].switches.firstMatch.tap()
        tap(app.buttons["Kaydettim"])
        XCTAssertTrue(app.buttons["new"].waitForExistence(timeout: 20))
    }

    /// Dark mode with large text, plus Apple's accessibility audit as a report ("audit" attachment).
    func testDarkLargeTextAndAccessibility() throws {
        launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"])
        createVault()
        addLogin("GitHub", "ada", "123456", "github.com", code: "GEZDGNBVGY3TQOJQ")
        open("Diğer")
        scroll(to: app.buttons["theme"])
        tap(app.buttons["theme"])
        tap(app.buttons["Koyu"])
        open("Kasa")
        tap(app.staticTexts["GitHub"])
        XCTAssertTrue(app.staticTexts["ada"].waitForExistence(timeout: 20))
        picture("20-dark-detail")
        tap(app.buttons["Düzenle"])
        XCTAssertTrue(app.textFields["title"].waitForExistence(timeout: 20))
        picture("21-dark-editor")
        tap(app.buttons["Vazgeç"])
        tap(app.buttons["BackButton"])
        // pictures first: the audit itself can leave a screen that takes no taps
        let tabs = ["Kasa", "Üreteç", "Denetim", "Diğer"]
        for (index, tab) in tabs.enumerated() {
            open(tab)
            _ = app.staticTexts["missing"].waitForExistence(timeout: 2)
            picture("2\(index + 2)-dark-\(tab)")
        }
        var issues: [String] = []
        for tab in tabs.reversed() {
            open(tab)
            try app.performAccessibilityAudit(for: [.contrast, .hitRegion, .sufficientElementDescription, .textClipped]) { issue in
                issues.append("\(tab): \(issue.compactDescription) | \(issue.element?.debugDescription.prefix(160) ?? "")")
                return true
            }
        }
        let report = XCTAttachment(string: issues.joined(separator: "\n"))
        report.name = "audit"
        report.lifetime = .keepAlways
        add(report)
    }

    /// Turn Face ID on, lock, open with a face. CI enrolls a face in the simulator first.
    func testFaceID() throws {
        launch()
        createVault()
        open("Diğer")
        let toggle = app.switches["biometrics"]
        try XCTSkipUnless(toggle.waitForExistence(timeout: 10), "no face enrolled in this simulator")
        toggle.switches.firstMatch.tap()
        type(master, into: app.secureTextFields["Ana parola"])
        tap(app.buttons["Etkinleştir"])
        allowFaceID()
        picture("30-faceid-on")
        XCTAssertTrue(app.secureTextFields["Ana parola"].waitForNonExistence(timeout: 20))
        scroll(to: app.buttons["Şimdi kilitle"])
        tap(app.buttons["Şimdi kilitle"])
        tap(app.buttons["Face ID ile aç"])
        allowFaceID()
        XCTAssertTrue(app.buttons["new"].waitForExistence(timeout: 20))
        picture("31-faceid-unlocked")
    }

    private func allowFaceID() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let permission = springboard.alerts.buttons.element(boundBy: 1) // "Allow", asked once
        if permission.waitForExistence(timeout: 4) { permission.tap() }
        sleep(2)
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("com.apple.BiometricKit_Sim.pearl.match" as CFString), nil, nil, true)
    }

    private func addLogin(_ title: String, _ user: String, _ password: String, _ site: String, code: String? = nil, shot: String? = nil) {
        tap(app.buttons["new"])
        if !app.buttons["Hesap"].waitForExistence(timeout: 5) { app.buttons["new"].tap() } // tapped during an animation
        tap(app.buttons["Hesap"])
        type(title, into: app.textFields["title"])
        type(user, into: app.textFields["field-username"])
        type(password, into: app.secureTextFields["Parola"])
        if let shot { picture(shot) }
        type(site, into: app.textFields["Web sitesi"])
        if let code { type(code, into: app.secureTextFields["Tek kullanımlık parola (TOTP)"]) }
        tap(app.buttons["save"])
        XCTAssertTrue(app.staticTexts[user].firstMatch.waitForExistence(timeout: 20))
        tap(app.buttons["BackButton"]) // a new item opens; back to the list
        if !app.buttons["new"].waitForExistence(timeout: 5) { app.buttons["BackButton"].tap() } // tapped during the push
    }
}
