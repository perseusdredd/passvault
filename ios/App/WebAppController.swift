import UIKit
import UniformTypeIdentifiers
import WebKit

/// Shows the bundled web UI (dist-ios). Nothing is loaded from the network: pages come from the app itself.
final class WebAppController: UIViewController, WKNavigationDelegate, WKDownloadDelegate {
    private let bridge = Bridge()
    private(set) var webView: WKWebView!
    private var downloads: [ObjectIdentifier: URL] = [:]

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(BundledFiles(), forURLScheme: BundledFiles.scheme)
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "pv")
        // Same interface as the desktop shell, so the shared UI needs no second bridge. Rejections are plain strings there.
        config.userContentController.addUserScript(WKUserScript(source: """
        window.__TAURI_INTERNALS__ = { invoke: (cmd, args) => webkit.messageHandlers.pv.postMessage({ cmd, args: args ?? {} })
          .catch((e) => { throw e instanceof Error ? e.message : String(e); }) };
        window.print = () => { void window.__TAURI_INTERNALS__.invoke('print'); };
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.contentInsetAdjustmentBehavior = .never // the page handles the safe area itself
        #if DEBUG
        webView.isInspectable = true
        #endif
        bridge.webView = webView
        view = webView
        load()
    }

    private func load() { webView.load(URLRequest(url: BundledFiles.start)) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.shouldPerformDownload { return .download }
        return action.request.url?.scheme == BundledFiles.scheme ? .allow : .cancel
    }

    // MARK: saved files (Emergency Kit, export, attachments) go to the share sheet

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: suggestedFilename)
        downloads[ObjectIdentifier(download)] = file
        return file
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        // the file may be a plain-text export: do not leave it behind
        sheet.completionWithItemsHandler = { _, _, _, _ in Self.discard(file) }
        present(sheet, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) { Self.discard(file) }
    }

    private static func discard(_ file: URL) { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
}

/// passvault://app/... -> files of the dist-ios folder in the app bundle.
final class BundledFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "passvault"
    static let start = URL(string: "passvault://app/index.html")!
    private static let root = Bundle.main.bundleURL.appending(path: "dist-ios").standardizedFileURL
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
