import SwiftUI

struct AccountView: View {
    private enum Question: String { case others, this }
    @Environment(AppModel.self) private var model
    @State private var info: SyncInfo?
    @State private var question: Question?
    @State private var relogin = false
    @State private var syncing = false

    var body: some View {
        Form {
            if let info {
                if info.email != nil || info.configured { status(info) }
                if info.email != nil { signedIn } else if !info.configured {
                    NewAccount(server: info.serverUrl)
                    SelfHosted()
                }
            }
        }
        .navigationTitle(model.t("ios.accountSync"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: model.revision) { do { info = try await model.call("ui.sync") } catch { model.show(error) } }
        .sheet(isPresented: $relogin) { ReloginView() }
        .confirmationDialog(model.t(question == .others ? "accOthersConfirm" : "accThisConfirm"), isPresented: Binding { question != nil } set: { if !$0 { question = nil } }, titleVisibility: .visible, presenting: question) { asked in
            Button(model.t(asked == .others ? "accOthers" : "accThis"), role: .destructive) {
                model.perform {
                    if asked == .others {
                        let gone: Removed = try await model.call("ui.signOutOthers")
                        model.show("\(model.t("accOthersDone")) (\(gone.removed ?? 0)).")
                    } else {
                        try await model.run("account.signOutSync")
                        model.show(model.t("accThisDone"))
                    }
                    model.changed()
                }
            }
        }
    }

    private func status(_ info: SyncInfo) -> some View {
        Section {
            if let email = info.email { LabeledContent(model.t("accSignedIn"), value: email) }
            LabeledContent(model.t("serverUrl"), value: info.serverUrl)
            LabeledContent(model.t("lastSync"), value: info.lastSync)
            if info.kind == "relogin" {
                Label(info.text, systemImage: "exclamationmark.icloud").foregroundStyle(.orange)
                Button(model.t("sync.reloginBtn")) { relogin = true }
            } else {
                Button {
                    syncing = true
                    model.perform {
                        defer { syncing = false }
                        try await model.check("sync.now", [:], "sync.failed")
                        model.changed()
                        model.show(model.t("syncDone"))
                    }
                } label: { HStack { Text(model.t("syncNow")); if syncing { Spacer(); ProgressView() } } }.disabled(syncing)
            }
            if info.email == nil {
                Button(model.t("disableSync"), role: .destructive) { model.perform { try await model.run("sync.disable"); model.changed(); model.show(model.t("disabledDone")) } }
            }
        } header: { Text(model.t("syncStatus")) } footer: { if !info.lastError.isEmpty { Text("\(model.t("lastError")): \(info.lastError)") } }
    }

    private var signedIn: some View {
        Group {
            Section { Button(model.t("accOthers")) { question = .others } } footer: { Text(model.t("accOthersHint")) }
            Section { Button(model.t("accThis"), role: .destructive) { question = .this } } footer: { Text(model.t("accSignedInHint")) }
        }
    }
}

private struct NewAccount: View {
    @Environment(AppModel.self) private var model
    @State var server: String
    @State private var email = ""
    @State private var code = ""
    @State private var password = ""
    @State private var sent = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Section {
            TextField(model.t("accEmail"), text: $email).textContentType(.emailAddress).keyboardType(.emailAddress).plainInput().disabled(sent)
            if sent {
                TextField(model.t("accCode"), text: $code).textContentType(.oneTimeCode).keyboardType(.numberPad)
                SecretField(title: model.t("accMaster"), text: $password)
            } else {
                DisclosureGroup(model.t("accAdvanced")) { TextField(model.t("serverUrl"), text: $server).keyboardType(.URL).plainInput() }
            }
            Button(action: submit) { HStack { Text(model.t(sent ? "accCreate" : "accSendCode")); if busy { Spacer(); ProgressView() } } }
                .disabled(busy || email.isEmpty || (sent && (code.isEmpty || password.isEmpty)))
            if sent { Button(model.t("accBack")) { (sent, code, error) = (false, "", nil) }.disabled(busy) }
        } header: { Text(model.t("account")) } footer: {
            VStack(alignment: .leading, spacing: 8) { Text(model.t(sent ? "accCodeSent" : "accIntro")); ErrorText(text: error) }
        }
    }

    private func submit() {
        busy = true
        error = nil
        let address = email.trimmingCharacters(in: .whitespaces)
        let url = server.trimmingCharacters(in: .whitespaces)
        Task {
            defer { busy = false }
            do {
                if sent {
                    try await model.run("ui.signup", ["serverUrl": url, "email": address, "code": code.trimmingCharacters(in: .whitespaces), "masterPassword": password])
                    password = ""
                    model.show(model.t("accCreated"))
                    model.changed()
                } else {
                    try await model.run("ui.requestCode", ["serverUrl": url, "email": address])
                    sent = true
                }
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// A server without accounts: link with the id and token the first device shows.
private struct SelfHosted: View {
    @Environment(AppModel.self) private var model
    @State private var server = ""
    @State private var account = ""
    @State private var token = ""
    @State private var error: String?

    var body: some View {
        Section {
            DisclosureGroup(model.t("selfHosted")) {
                TextField(model.t("serverUrl"), text: $server).keyboardType(.URL).plainInput()
                TextField(model.t("accountId"), text: $account).plainInput()
                SecretField(title: model.t("token"), text: $token, content: nil)
                Button(model.t("linkBtn")) {
                    error = nil
                    Task {
                        do {
                            try await model.run("ui.linkSync", ["serverUrl": server, "accountId": account, "token": token])
                            model.show(model.t("linkDone"))
                            model.changed()
                        } catch { self.error = error.localizedDescription }
                    }
                }.disabled(server.isEmpty || account.isEmpty || token.isEmpty)
                ErrorText(text: error)
            }
        }
    }
}
