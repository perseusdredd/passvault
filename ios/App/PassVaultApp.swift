import SwiftUI

@main
struct PassVaultApp: App {
    @Environment(\.scenePhase) private var scene
    @State private var model = AppModel()
    private let shield = Shield()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .background { EngineHost(engine: model.engine).frame(width: 1, height: 1).accessibilityHidden(true) }
                .tint(.brand)
                .preferredColorScheme(model.settings?.theme == "light" ? .light : model.settings?.theme == "dark" ? .dark : nil)
                .onChange(of: scene) { _, now in
                    guard now == .active else { return shield.show() }
                    Task {
                        await model.resume() // an overdue auto-lock comes first, then the picture
                        shield.hide()
                    }
                }
        }
    }
}

/// The app switcher keeps a picture of the last screen: never one with passwords on it. A window of its own also covers sheets.
@MainActor
final class Shield {
    private var window: UIWindow?

    func show() {
        guard window == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .alert + 1
        cover.rootViewController = UIHostingController(rootView: Color(.systemBackground).ignoresSafeArea().overlay { BrandMark() })
        cover.isHidden = false
        window = cover
    }

    func hide() {
        window?.isHidden = true
        window = nil
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            switch model.phase {
            case .starting: ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failed(let message): failed(message)
            case .onboarding: OnboardingView()
            case .locked: UnlockView()
            case .unlocked: MainView()
            }
        }
        .toastOverlay()
    }

    /// Texts are not loaded yet when the core fails.
    private func failed(_ message: String) -> some View {
        ContentUnavailableView {
            Label(localized("Kasa açılamadı", "The vault could not be opened"), systemImage: "exclamationmark.triangle")
        } description: { Text(message) } actions: {
            Button(localized("Tekrar dene", "Try again")) { model.retry() }.buttonStyle(.borderedProminent)
        }
    }
}

struct MainView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        TabView(selection: $model.tab) {
            VaultView().tabItem { Label(model.t("ios.vault"), systemImage: "key.fill") }.tag(AppModel.Tab.vault)
            GeneratorView().tabItem { Label(model.t("ios.generator"), systemImage: "dice.fill") }.tag(AppModel.Tab.generator)
            AuditView().tabItem { Label(model.t("ios.audit"), systemImage: "checkmark.shield.fill") }.tag(AppModel.Tab.audit)
            MoreView().tabItem { Label(model.t("ios.more"), systemImage: "ellipsis.circle.fill") }.tag(AppModel.Tab.more)
        }
    }
}
