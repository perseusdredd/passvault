import LocalAuthentication
import SwiftUI

@MainActor @Observable
final class AppModel {
    enum Phase: Equatable { case starting, failed(String), onboarding, locked, unlocked }
    enum Tab: Hashable { case vault, generator, audit, more }

    private(set) var phase = Phase.starting
    private(set) var settings: AppSettings?
    private(set) var types: [Named] = []
    private(set) var kinds: [Named] = []
    private(set) var build = ""
    /// Goes up with every vault change: lists reload on it.
    private(set) var revision = 0
    private(set) var toast: String?
    private(set) var biometricsOn = false
    private(set) var lockedByHand = false
    var tab = Tab.vault
    /// The new vault's Secret Key, until the user says it is written down.
    var newSecretKey: String?

    @ObservationIgnored let engine = Engine()
    @ObservationIgnored private var strings: [String: String] = [:]
    @ObservationIgnored private var lastTouch = Date.distantPast
    @ObservationIgnored private var toastTask: Task<Void, Never>?

    init() {
        SharedFile.discardAll() // left behind when the app was ended with a share sheet open
        engine.onEvent = { [weak self] event in
            guard let self else { return }
            switch event {
            case .ready: Task { await self.boot() }
            case .failed(let message): phase = .failed(message)
            case .changed: if phase == .unlocked { changed() }
            case .locked: if phase == .unlocked { didLock() }
            }
        }
    }

    // MARK: texts

    func t(_ key: String, _ values: [String: Any] = [:]) -> String {
        values.reduce(strings[key] ?? key) { $0.replacingOccurrences(of: "{\($1.key)}", with: "\($1.value)") }
    }

    // MARK: core calls

    func call<T: Decodable>(_ method: String, _ args: [String: Any] = [:]) async throws -> T {
        touch()
        return try await engine.call(method, args)
    }

    func run(_ method: String, _ args: [String: Any] = [:]) async throws {
        let _: Empty = try await call(method, args)
    }

    /// Calls that answer { ok, error } instead of failing.
    func check(_ method: String, _ args: [String: Any] = [:], _ failure: String = "common.requestFailed") async throws {
        let outcome: Outcome = try await call(method, args)
        if !outcome.ok { throw CoreError(message: [t(failure), outcome.error ?? ""].joined(separator: " ").trimmingCharacters(in: .whitespaces)) }
    }

    func changed() { revision += 1 }

    /// The user is active: the auto-lock countdown starts over (at most every 20 s).
    func touch() {
        guard phase == .unlocked, Date().timeIntervalSince(lastTouch) > 20 else { return }
        lastTouch = Date()
        Task { let _: Empty? = try? await engine.call("ui.touch", [:]) }
    }

    // MARK: state

    func boot() async {
        do {
            let boot: Boot = try await engine.call("ui.boot", [:])
            (settings, strings, types, kinds, build) = (boot.settings, boot.strings, boot.types, boot.kinds, boot.build)
            await refreshBiometrics()
            switch boot.state {
            case "uninitialized": phase = .onboarding
            case "unlocked": if newSecretKey == nil { phase = .unlocked }
            default: phase = .locked
            }
        } catch { phase = .failed(error.localizedDescription) }
    }

    func retry() {
        phase = .starting
        engine.load()
    }

    func update(_ patch: [String: Any]) async {
        do {
            settings = try await call("ui.settings", ["patch": patch])
            if patch["locale"] != nil { await boot() }
            changed()
        } catch { show(t("saveError")) }
    }

    func didUnlock(failed: Int = 0) {
        lastTouch = Date()
        lockedByHand = false
        phase = .unlocked
        if failed > 0 { show(t("unlock.failedSince", ["n": failed])) }
    }

    func lock() async {
        lockedByHand = true // before the core says "locked" and the unlock screen appears
        let _: Empty? = try? await engine.call("ui.lock", [:])
        didLock()
    }

    private func didLock() {
        phase = .locked
        tab = .vault
        engine.bridge.clearClipboard() // a copied secret does not outlive the open vault
    }

    /// Back in front: iOS froze the core's timers, so an overdue auto-lock happens now.
    func resume() async {
        guard phase == .unlocked else { return }
        let state: VaultState? = try? await engine.call("ui.resume", [:])
        if let state, state.state != "unlocked", phase == .unlocked { didLock() }
    }

    func refreshBiometrics() async {
        let status: Enabled? = try? await engine.call("quickunlock.status", [:])
        biometricsOn = status?.enabled == true
    }

    /// The name of this iPhone's biometry for a button, nil without one.
    var biometryKey: String? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return nil }
        return context.biometryType == .touchID ? "ios.touchId" : "ios.faceId"
    }

    // MARK: notices

    func show(_ text: String) {
        toastTask?.cancel()
        withAnimation(.snappy) { toast = text }
        UIAccessibility.post(notification: .announcement, argument: text)
        toastTask = Task {
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { withAnimation(.snappy) { toast = nil } }
        }
    }

    func show(_ error: any Error) {
        if error is CancellationError || (error as? CoreError)?.isCancelled == true || phase != .unlocked { return }
        show(error.localizedDescription)
    }

    /// Runs an action of a button and shows what went wrong.
    func perform(_ work: @escaping @MainActor () async throws -> Void) {
        Task { do { try await work() } catch { show(error) } }
    }

    func copy(_ text: String, _ name: String) {
        let seconds = settings?.clipboardClearSeconds ?? 45
        engine.bridge.copy(text, for: seconds)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        let notice = t("ios.copied", ["what": name])
        show(seconds > 0 ? "\(notice) · \(t("keys.clearsIn", ["n": seconds]))" : notice)
    }

    func copyValue(of id: String, _ what: String) {
        perform {
            let value: CopyValue = try await self.call("ui.copyValue", ["id": id, "what": what])
            self.copy(value.text, value.name)
        }
    }
}
