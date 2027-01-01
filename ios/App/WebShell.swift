import UniformTypeIdentifiers
import WebKit

extension WKWebViewConfiguration {
    /// Web view of the iOS and Mac apps: only bundled pages, and `bridge` behind the desktop shell's interface.
    @MainActor
    static func passVault(_ bridge: Bridge) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(BundledFiles(), forURLScheme: BundledFiles.scheme)
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "pv")
        // Same interface as the desktop shell, so the shared UI needs no second bridge. Rejections are plain strings there.
        config.userContentController.addUserScript(WKUserScript(source: """
        window.__TAURI_INTERNALS__ = { invoke: (cmd, args) => webkit.messageHandlers.pv.postMessage({ cmd, args: args ?? {} })
          .catch((e) => { throw e instanceof Error ? e.message : String(e); }) };
        window.print = () => { void window.__TAURI_INTERNALS__.invoke('print'); };
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        return config
    }
}

/// passvault://app/... -> files of the dist-ios (iOS) or dist-mac (macOS) folder in the app bundle.
final class BundledFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "passvault"
    static let start = URL(string: "passvault://app/index.html")!
    #if os(macOS)
    private static let folder = "dist-mac"
    #else
    private static let folder = "dist-ios"
    #endif
    private static let root = Bundle.main.resourceURL!.appending(path: folder).standardizedFileURL
    // same policy as src-tauri/tauri.conf.json: own scripts only, https for the sync server
    private static let csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https:"

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        let file = Self.root.appending(path: url.path).standardizedFileURL
        guard file.path.hasPrefix(Self.root.path + "/"), let data = try? Data(contentsOf: file) else {
            return task.didFailWithError(URLError(.fileDoesNotExist))
        }
        // modules only run with a JavaScript type
        let type = file.pathExtension == "js" ? "text/javascript" : UTType(filenameExtension: file.pathExtension)?.preferredMIMEType
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
            "Content-Type": type ?? "application/octet-stream",
            "Content-Length": String(data.count),
            "Content-Security-Policy": Self.csp,
        ])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {} // start answers in one go
}
