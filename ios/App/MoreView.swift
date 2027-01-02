import AuthenticationServices
import SwiftUI

struct MoreView: View {
    private enum Panel: String, Identifiable { case biometrics, password; var id: String { rawValue } }
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scene
    @State private var panel: Panel?
    @State private var autofill: Bool?
    @State private var sync: SyncInfo?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    NavigationLink { AccountView() } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(model.t("ios.accountSync"))
                                if let sync { Text(sync.text.isEmpty ? model.t("syncOff") : sync.text).font(.footnote).foregroundStyle(sync.kind == "ok" || sync.kind == "off" ? Color.secondary : .orange) }
                            }
                        } icon: { Image(systemName: "arrow.triangle.2.circlepath.icloud") }
                    }.accessibilityIdentifier("account")
                }
                if let settings = model.settings { security(settings) }
                Section {
                    LabeledContent { Text(model.t(autofill == true ? "ios.autofillOn" : "ios.autofillOff")) } label: { Label(model.t("ios.autofill"), systemImage: "rectangle.and.pencil.and.ellipsis") }
                    if autofill == false {
                        Button(model.t("ios.autofillTurnOn")) {
                            Task {
                                if await !ASSettingsHelper.requestToTurnOnCredentialProviderExtension() { try? await ASSettingsHelper.openCredentialProviderAppSettings() }
                                await readAutofill()
                                if autofill == true { model.engine.refreshAutofill() }
                            }
                        }
                    }
                    NavigationLink(model.t("neverFill").components(separatedBy: " (")[0]) { NeverFillView() }
                } footer: { Text(model.t("ios.autofillHint")) }
                Section(model.t("ios.items")) {
                    NavigationLink { TagsView() } label: { Label(model.t("tags"), systemImage: "tag") }
                    NavigationLink { PasskeysView() } label: { Label(model.t("pk.open"), systemImage: "person.badge.key") }
                    NavigationLink { InboxView() } label: { Label(model.t("inbox.open"), systemImage: "tray.and.arrow.down") }
                    NavigationLink { TrashView() } label: { Label(model.t("trash.open"), systemImage: "trash") }.accessibilityIdentifier("trash")
                }
                Section(model.t("ios.data")) {
                    NavigationLink { ImportExportView() } label: { Label(model.t("importExport"), systemImage: "arrow.up.arrow.down") }.accessibilityIdentifier("data")
                    NavigationLink { KitView() } label: { Label(model.t("kit.open"), systemImage: "lifepreserver") }
                }
                if let settings = model.settings { appearance(settings) }
                Section {
                    Button(model.t("ios.lockNow"), role: .destructive) { Task { await model.lock() } }
                } footer: { Text("PassVault \(model.build)").frame(maxWidth: .infinity).padding(.top, 8) }
            }
            .navigationTitle(model.t("ios.more"))
        }
        .task { await readAutofill() }
        .task(id: model.revision) { sync = try? await model.call("ui.sync") }
        .onChange(of: scene) { if scene == .active { Task { await readAutofill() } } } // back from iOS Settings
        .sheet(item: $panel) { panel in
            switch panel {
            case .biometrics: BiometricsView()
            case .password: ChangePasswordView()
            }
        }
    }

    private func security(_ settings: AppSettings) -> some View {
        Section {
            if model.biometryKey != nil || model.biometricsOn {
                Toggle(isOn: Binding { model.biometricsOn } set: { on in
                    if on { panel = .biometrics } else {
                        model.perform {
                            try await model.run("quickunlock.disable")
                            BiometricStore.delete(BiometricStore.quickUnlock)
                            await model.refreshBiometrics()
                        }
                    }
                }) { Label(model.t(model.biometryKey ?? "ios.faceId"), systemImage: model.biometryKey == "ios.touchId" ? "touchid" : "faceid") }
                    .accessibilityIdentifier("biometrics")
            }
            Picker(selection: Binding { settings.autoLockMinutes } set: { set("autoLockMinutes", $0) }) {
                ForEach(settings.autoLockOptions) { Text($0.label).tag($0.value) }
            } label: { Label(model.t("ios.minutes"), systemImage: "timer") }
            Picker(selection: Binding { settings.clipboardClearSeconds } set: { set("clipboardClearSeconds", $0) }) {
                ForEach(settings.clipboardOptions) { Text($0.label).tag($0.value) }
            } label: { Label(model.t("ios.clipboard"), systemImage: "doc.on.clipboard") }
            Button { panel = .password } label: { Label(model.t("changePw"), systemImage: "key.horizontal") }
        } header: { Text(model.t("security")) } footer: { if model.biometryKey == nil { Text(model.t("ios.bioNone")) } }
    }

    private func appearance(_ settings: AppSettings) -> some View {
        Section(model.t("appearance")) {
            Picker(selection: Binding { settings.theme } set: { set("theme", $0) }) {
                Text(model.t("themeSystem")).tag("system")
                Text(model.t("themeLight")).tag("light")
                Text(model.t("themeDark")).tag("dark")
            } label: { Label(model.t("theme"), systemImage: "circle.lefthalf.filled") }
                .accessibilityIdentifier("theme")
            Picker(selection: Binding { settings.locale } set: { set("locale", $0) }) {
                Text("Türkçe").tag("tr")
                Text("English").tag("en")
            } label: { Label(model.t("locale"), systemImage: "globe") }
            NavigationLink { AliasView() } label: { Label(model.t("alias"), systemImage: "at") }
        }
    }

    private func set(_ name: String, _ value: Any) { Task { await model.update([name: value]) } }

    private func readAutofill() async { autofill = await ASCredentialIdentityStore.shared.state().isEnabled }
}

private struct BiometricsView: View {
    @Environment(AppModel.self) private var model
    @State private var password = ""

    var body: some View {
        FormSheet(title: model.t("qu.enrollTitle"), action: model.t("qu.confirm"), hint: "\(model.t("qu.enrollHint")) \(model.t("ios.bioHint"))", disabled: password.isEmpty) {
            SecretField(title: model.t("unlock.master"), text: $password)
        } submit: {
            try await model.run("ui.bioEnroll", ["password": password])
            await model.refreshBiometrics()
            return model.t("qu.enabled")
        }
    }
}

private struct ChangePasswordView: View {
    @Environment(AppModel.self) private var model
    @State private var old = ""
    @State private var new = ""
    @State private var confirmation = ""
    @State private var info: PasswordInfo?

    var body: some View {
        FormSheet(title: model.t("changePw"), action: model.t("common.save"), hint: model.t("pwHint"), disabled: old.isEmpty || new.isEmpty) {
            SecretField(title: model.t("pwOld"), text: $old)
            SecretField(title: model.t("pwNew"), text: $new, content: .newPassword)
            if !new.isEmpty, let info { StrengthBar(score: info.score, label: info.label) }
            SecretField(title: model.t("pwConfirm"), text: $confirmation, content: .newPassword)
        } submit: {
            let done: Message = try await model.call("ui.changePassword", ["oldPassword": old, "newPassword": new, "confirm": confirmation])
            await model.refreshBiometrics() // sealed with the old password, so the core dropped it
            return done.text
        }
        .task(id: new) { info = try? await model.call("ui.passwordInfo", ["password": new]) }
    }
}

struct ReloginView: View {
    @Environment(AppModel.self) private var model
    @State private var password = ""

    var body: some View {
        FormSheet(title: model.t("relogin.title"), action: model.t("signin.submit"), hint: model.t("relogin.body"), disabled: password.isEmpty) {
            SecretField(title: model.t("unlock.master"), text: $password)
        } submit: {
            try await model.run("ui.relogin", ["password": password])
            await model.refreshBiometrics() // sealed with the old password, so the core dropped it
            model.changed()
            return model.t("relogin.done")
        }
    }
}

private struct NeverFillView: View {
    @Environment(AppModel.self) private var model
    @State private var sites = ""

    var body: some View {
        Form {
            Section { TextField("example.com", text: $sites, axis: .vertical).lineLimit(5...20).keyboardType(.URL).plainInput() } footer: {
                Text("\(model.t("neverFill")). \(model.t("neverFillHint"))")
            }
        }
        .navigationTitle(model.t("neverFill").components(separatedBy: " (")[0])
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { sites = model.settings?.neverFill ?? "" }
        .onDisappear {
            guard sites != model.settings?.neverFill else { return }
            let list = sites.split(whereSeparator: \.isWhitespace).map { $0.lowercased() }
            Task {
                await model.update(["neverFillSites": list])
                model.engine.refreshAutofill()
            }
        }
    }
}

private struct AliasView: View {
    @Environment(AppModel.self) private var model
    @State private var key = ""
    @State private var saved = false

    var body: some View {
        Form {
            Section {
                Picker(model.t("aliasProvider"), selection: Binding { model.settings?.aliasProvider ?? "none" } set: { next in Task { await model.update(["aliasProvider": next]); await refresh() } }) {
                    Text(model.t("aliasNone")).tag("none")
                    Text("SimpleLogin").tag("simplelogin")
                    Text("addy.io").tag("addy")
                }
            } footer: { Text(model.t("aliasHint")) }
            if model.settings?.aliasProvider != "none" {
                Section {
                    SecretField(title: model.t("aliasKey"), text: $key, content: nil)
                    Button(model.t("aliasSaveKey")) { store(key) }.disabled(key.isEmpty)
                    if saved { Button(model.t("aliasClearKey"), role: .destructive) { store("") } }
                } footer: { Text(model.t(saved ? "aliasKeySaved" : "aliasKeyMissing")) }
            }
        }
        .navigationTitle(model.t("alias"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await refresh() }
    }

    private func store(_ value: String) {
        model.perform {
            try await model.run("ui.aliasKey", ["key": value])
            key = ""
            await refresh()
            model.show(model.t("saved"))
        }
    }

    private func refresh() async {
        let status: AliasStatus? = try? await model.call("alias.status")
        saved = status?.configured == true
    }
}
