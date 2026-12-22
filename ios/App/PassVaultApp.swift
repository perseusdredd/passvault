import SwiftUI

@main
struct PassVaultApp: App {
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ZStack {
                WebApp().ignoresSafeArea()
                // the app switcher keeps a picture of the last screen: never one with passwords on it
                if phase != .active { Color(red: 11 / 255, green: 11 / 255, blue: 15 / 255).ignoresSafeArea() }
            }
        }
    }
}

struct WebApp: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WebAppController { WebAppController() }
    func updateUIViewController(_ controller: WebAppController, context: Context) {}
}
