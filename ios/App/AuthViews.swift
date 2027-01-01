import SwiftUI

struct UnlockView: View {
    @Environment(AppModel.self) private var model
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var away = false
    @Environment(\.scenePhase) private var scene
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                BrandMark().padding(.top, 72)
                Text(model.t("unlock.title")).font(.title2.bold())
                SecretField(title: model.t("unlock.master"), text: $password)
                    .focused($focused)
                    .submitLabel(.go)
                    .onSubmit(unlock)
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 12))
                    .accessibilityIdentifier("master")
                ErrorText(text: error)
                ActionButton(title: model.t("unlock.button"), busy: busy, action: unlock).controlSize(.large)
                if model.biometricsOn, let key = model.biometryKey {
                    Button { biometrics() } label: {
                        Label(model.t(key), systemImage: key == "ios.touchId" ? "touchid" : "faceid").frame(maxWidth: .infinity, minHeight: 28)
                    }
                    .buttonStyle(.bordered).controlSize(.large).disabled(busy)
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            // not right after the user locked the vault: Face ID would open it again at once
            if model.lockedByHand { return }
            prompt()
        }
        .onChange(of: scene) {
            if scene == .background { away = true } else if scene == .active, away {
                away = false
                prompt()
            }
        }
    }

    private func prompt() {
        if !model.biometricsOn { focused = true } else if model.biometryKey != nil, UIApplication.shared.applicationState == .active { biometrics() }
    }

    private func unlock() { enter("ui.unlock", ["password": password]) }
    private func biometrics() { enter("ui.bioUnlock", [:]) }

    private func enter(_ method: String, _ args: [String: Any]) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let result: Unlocked = try await model.call(method, args)
                password = ""
                model.didUnlock(failed: result.failed)
            } catch {
                if (error as? CoreError)?.isCancelled != true { self.error = error.localizedDescription }
            }
        }
    }
}

struct OnboardingView: View {
    private static let minimum = 10 // as src/popup/screens/Onboarding.tsx
    @Environment(AppModel.self) private var model
    @State private var password = ""
    @State private var confirmation = ""
    @State private var info: PasswordInfo?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        if let key = model.newSecretKey { SecretKeyView(key: key) } else { create }
    }

    private var create: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 14) {
                        BrandMark()
                        Text(model.t("onb.createTitle")).font(.title2.bold())
                        Text(model.t("onb.createBody")).font(.subheadline).foregroundStyle(.secondary)
                    }
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .bareRow()
                }
                Section {
                    SecretField(title: model.t("unlock.master"), text: $password, content: .newPassword).accessibilityIdentifier("master")
                    if !password.isEmpty, let info { StrengthBar(score: info.score, label: info.label) }
                    SecretField(title: model.t("onb.confirm"), text: $confirmation, content: .newPassword).accessibilityIdentifier("confirm")
                } footer: { ErrorText(text: error) }
                Section {
                    ActionButton(title: model.t("onb.create"), busy: busy, disabled: password.isEmpty, action: submit).controlSize(.large).bareRow()
                }
                Section {
                    NavigationLink(model.t("onb.haveAccount")) { SignInView() }.accessibilityIdentifier("signin")
                }
            }
            .task(id: password) { info = try? await model.call("ui.passwordInfo", ["password": password]) }
        }
    }

    private func submit() {
        if password.count < Self.minimum { error = model.t("onb.minLength", ["n": Self.minimum]); return }
        if password != confirmation { error = model.t("onb.mismatch"); return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let made: Created = try await model.call("vault.create", ["masterPassword": password])
                guard made.ok else { throw CoreError(message: model.t("onb.createFailed")) }
                (password, confirmation) = ("", "")
                model.newSecretKey = made.secretKey
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// Shown once after a vault is made.
private struct SecretKeyView: View {
    @Environment(AppModel.self) private var model
    let key: String
    @State private var written = false

    var body: some View {
        Form {
            Section {
                Text(key).font(.title3.monospaced()).textSelection(.enabled).accessibilityLabel(model.t("onb.keyLabel"))
                Button { model.copy(key, model.t("onb.keyLabel")) } label: { Label(model.t("onb.copyKey"), systemImage: "doc.on.doc") }
            } header: {
                Text(model.t("onb.keyTitle")).font(.title2.bold()).foregroundStyle(.primary).textCase(nil).padding(.top, 32)
            } footer: { Text(model.t("onb.keyBody")) }
            Section { Toggle(model.t("onb.ack"), isOn: $written).accessibilityIdentifier("ack") }
            Section {
                ActionButton(title: model.t("onb.saved"), disabled: !written) {
                    model.newSecretKey = nil
                    Task { await model.boot() } // the vault may have locked itself meanwhile
                }.controlSize(.large).bareRow()
            }
        }
    }
}

/// New device: email, master password and Secret Key open the account's vault.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var email = ""
    @State private var password = ""
    @State private var secretKey = ""
    @State private var server = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Form {
            Section {
                TextField(model.t("signin.email"), text: $email).textContentType(.username).keyboardType(.emailAddress).plainInput()
                SecretField(title: model.t("unlock.master"), text: $password)
                TextField(model.t("signin.secretKey"), text: $secretKey, axis: .vertical).fontDesign(.monospaced).plainInput()
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    Text(model.t("signin.body"))
                    ErrorText(text: error)
                }
            }
            Section {
                DisclosureGroup(model.t("signin.advanced")) {
                    TextField(model.t("signin.server"), text: $server).keyboardType(.URL).plainInput()
                }
            }
            Section {
                ActionButton(title: model.t("signin.submit"), busy: busy, disabled: email.isEmpty || password.isEmpty || secretKey.isEmpty, action: submit)
                    .controlSize(.large).bareRow()
            }
        }
        .navigationTitle(model.t("signin.title"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            let info: AccountInfo? = try? await model.call("account.info")
            if server.isEmpty { server = info?.serverUrl ?? "" }
        }
    }

    private func submit() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await model.run("ui.signin", ["serverUrl": server, "email": email, "masterPassword": password, "secretKey": secretKey.trimmingCharacters(in: .whitespacesAndNewlines)])
                (password, secretKey) = ("", "")
                model.didUnlock()
            } catch { self.error = error.localizedDescription }
        }
    }
}
