import OSLog
import SwiftUI
import WebKit

struct CoreError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    /// The user closed the Face ID prompt: nothing to report.
    var isCancelled: Bool { message == "cancelled" }
}

/// Runs the vault core (dist-ios: encryption, sync, audit) in a web view that shows nothing. The screens are SwiftUI.
@MainActor
final class Engine: NSObject, WKNavigationDelegate {
    enum Event { case ready, failed(String), locked, changed }

    let bridge = Bridge()
    let webView: WKWebView
    var onEvent: (Event) -> Void = { _ in }

    override init() {
        webView = WKWebView(frame: .zero, configuration: .passVault(bridge))
        super.init()
        webView.navigationDelegate = self
        webView.isUserInteractionEnabled = false
        webView.isAccessibilityElement = false
        webView.accessibilityElementsHidden = true
        #if DEBUG
        webView.isInspectable = true
        #endif
        bridge.onCore = { [weak self] command, message in
            switch command {
            case "ready": self?.onEvent(.ready)
            case "locked": self?.onEvent(.locked)
            case "changed": self?.onEvent(.changed)
            default: self?.onEvent(.failed(message))
            }
        }
        load()
    }

    func load() { webView.load(URLRequest(url: BundledFiles.start)) }

    /// Write the AutoFill logins again, after the user turned the extension on.
    func refreshAutofill() { webView.evaluateJavaScript("window.dispatchEvent(new Event('pv:unlocked'))") }

    /// iOS may end the web process in the background. The vault file is safe; the vault is locked again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        onEvent(.locked)
        load()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url?.scheme == BundledFiles.scheme ? .allow : .cancel
    }

    private struct Reply<T: Decodable>: Decodable {
        let ok: T?
        let error: String?
        let locked: Bool?
    }

    /// One call to ios/web/api.ts: JSON in, JSON out.
    func call<T: Decodable>(_ method: String, _ args: [String: Any]) async throws -> T {
        let json = String(decoding: try JSONSerialization.data(withJSONObject: args), as: UTF8.self)
        let answer = try await webView.callAsyncJavaScript(
            "return await window.pv.call(method, json)", arguments: ["method": method, "json": json], contentWorld: .page)
        guard let text = answer as? String else { throw CoreError(message: "no answer") }
        let reply: Reply<T>
        do { reply = try JSONDecoder().decode(Reply<T>.self, from: Data(text.utf8)) } catch {
            // the method only: answers hold secrets
            Logger(subsystem: "com.numanbayram.passvault", category: "core").error("unexpected answer to \(method, privacy: .public)")
            throw CoreError(message: "unexpected answer")
        }
        if reply.locked == true { onEvent(.locked) }
        if let error = reply.error { throw CoreError(message: error) }
        guard let ok = reply.ok else { throw CoreError(message: "no answer") }
        return ok
    }
}

/// Keeps the core's web view in the window: outside one, iOS treats its page as hidden and holds back its timers.
struct EngineHost: UIViewRepresentable {
    let engine: Engine
    func makeUIView(context: Context) -> WKWebView { engine.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
