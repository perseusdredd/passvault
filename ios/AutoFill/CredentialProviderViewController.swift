import AuthenticationServices
import SwiftUI

/// Fills passwords, one-time codes and passkeys in Safari and other apps, after Face ID / Touch ID.
final class CredentialProviderViewController: ASCredentialProviderViewController {
    private enum Work {
        case list(hosts: [String], codes: Bool), fill(id: String, code: Bool)
        case passkeyList(ASPasskeyCredentialRequestParameters, hosts: [String]), passkey(ASPasskeyCredentialRequest), newPasskey(ASPasskeyCredentialRequest)
        case setup
    }
    private var work: Work?

    // MARK: what iOS asks for

    override func prepareCredentialList(for services: [ASCredentialServiceIdentifier]) {
        work = .list(hosts: services.compactMap(Self.host), codes: false)
    }

    override func prepareOneTimeCodeCredentialList(for services: [ASCredentialServiceIdentifier]) {
        work = .list(hosts: services.compactMap(Self.host), codes: true)
    }

    override func provideCredentialWithoutUserInteraction(for request: any ASCredentialRequest) {
        cancel(.userInteractionRequired) // always Face ID first
    }

    override func prepareInterfaceToProvideCredential(for request: any ASCredentialRequest) {
        if let request = request as? ASPasskeyCredentialRequest { return work = .passkey(request) }
        guard let id = request.credentialIdentity.recordIdentifier else { return cancel(.credentialIdentityNotFound) }
        work = .fill(id: id, code: request.type == .oneTimeCode)
    }

    /// Passwords and passkeys in one list
    override func prepareCredentialList(for services: [ASCredentialServiceIdentifier], requestParameters: ASPasskeyCredentialRequestParameters) {
        work = .passkeyList(requestParameters, hosts: services.compactMap(Self.host))
    }

    override func prepareInterface(forPasskeyRegistration request: any ASCredentialRequest) {
        guard let request = request as? ASPasskeyCredentialRequest else { return cancel(.failed) }
        work = .newPasskey(request)
    }

    override func prepareInterfaceForExtensionConfiguration() { work = .setup }

    // MARK: Face ID, then fill or list

    override func viewDidAppear(_ animated: Bool) { // the prompt needs a visible view
        super.viewDidAppear(animated)
        guard let work else { return }
        self.work = nil
        if case .setup = work { return showSetup { [weak self] in self?.extensionContext.completeExtensionConfigurationRequest() } }
        Task { await run(work) }
    }

    private func run(_ work: Work) async {
        let entries: [AutofillEntry]
        do {
            let data = try await BiometricStore.read(BiometricStore.logins, reason: localized("Parolanı doldur", "Fill your password"))
            entries = try JSONDecoder().decode([AutofillEntry].self, from: data)
        } catch let failure as BiometricStore.Failure where failure.isMissing {
            return showSetup { [weak self] in self?.cancel(.userCanceled) }
        } catch let failure as BiometricStore.Failure where failure.isCancelled {
            return cancel(.userCanceled)
        } catch {
            return cancel(.failed)
        }
        switch work {
        case .fill(let id, let code):
            guard let entry = entries.first(where: { $0.id == id }) else { return cancel(.credentialIdentityNotFound) }
            fill(entry, code: code)
        case .list(let hosts, let codes):
            let usable = entries.filter { codes ? $0.otp != nil : $0.password != nil }
                .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
            let matches = usable.filter { e in e.sites.contains { s in hosts.contains(where: s.matches) } }
            let ids = Set(matches.map(\.id))
            show(CredentialList(matches: matches, others: usable.filter { !ids.contains($0.id) },
                                pick: { [weak self] in self?.fill($0, code: codes) },
                                cancel: { [weak self] in self?.cancel(.userCanceled) }))
        case .passkeyList(let parameters, let hosts):
            let allowed = Set(parameters.allowedCredentials)
            let keys = entries.filter { e in e.passkey.map { $0.rpId == parameters.relyingPartyIdentifier && (allowed.isEmpty || allowed.contains($0.credentialId)) } ?? false }
            let logins = entries.filter { $0.password != nil }.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
            let matches = logins.filter { e in e.sites.contains { s in hosts.contains(where: s.matches) } }
            let ids = Set(matches.map(\.id))
            show(CredentialList(matches: keys + matches, others: logins.filter { !ids.contains($0.id) },
                                pick: { [weak self] in
                                    if let passkey = $0.passkey { self?.sign(passkey, parameters.clientDataHash) } else { self?.fill($0, code: false) }
                                },
                                cancel: { [weak self] in self?.cancel(.userCanceled) }))
        case .passkey(let request):
            guard let identity = request.credentialIdentity as? ASPasskeyCredentialIdentity,
                  let passkey = entries.lazy.compactMap(\.passkey).first(where: { $0.credentialId == identity.credentialID && $0.rpId == identity.relyingPartyIdentifier })
            else { return cancel(.credentialIdentityNotFound) }
            sign(passkey, request.clientDataHash)
        case .newPasskey(let request):
            await register(request, entries)
        case .setup:
            break
        }
    }

    private func fill(_ entry: AutofillEntry, code: Bool) {
        if code, let otp = entry.otp {
            extensionContext.completeOneTimeCodeRequest(using: ASOneTimeCodeCredential(code: otp.code()))
        } else if !code, let password = entry.password {
            extensionContext.completeRequest(withSelectedCredential: ASPasswordCredential(user: entry.user, password: password))
        } else {
            cancel(.credentialIdentityNotFound)
        }
    }

    private func sign(_ passkey: Passkey, _ clientDataHash: Data) {
        do {
            let signed = try passkey.assertion(clientDataHash)
            extensionContext.completeAssertionRequest(using: ASPasskeyAssertionCredential(
                userHandle: passkey.userHandle, relyingParty: passkey.rpId, signature: signed.signature, clientDataHash: clientDataHash,
                authenticatorData: signed.authenticatorData, credentialID: passkey.credentialId))
        } catch { cancel(.failed) }
    }

    /// The new passkey waits in the Keychain until the app is unlocked next; until then it already works from here.
    private func register(_ request: ASPasskeyCredentialRequest, _ entries: [AutofillEntry]) async {
        guard let identity = request.credentialIdentity as? ASPasskeyCredentialIdentity, request.supportedAlgorithms.contains(.ES256) else { return cancel(.failed) }
        let excluded = Set((request.excludedCredentials ?? []).map(\.credentialID))
        if entries.contains(where: { $0.passkey.map { excluded.contains($0.credentialId) } ?? false }) { return cancel(.matchedExcludedCredential) }
        let made = Passkey.create(rpId: identity.relyingPartyIdentifier, userHandle: identity.userHandle)
        do {
            try PasskeyInbox.add(NewPasskey(passkey: made.passkey, publicKey: made.publicKey, userName: identity.userName, createdAt: (Date().timeIntervalSince1970 * 1000).rounded()))
        } catch { return cancel(.failed) } // never hand a site a passkey that is not stored
        let id = UUID().uuidString
        let entry = AutofillEntry(id: id, title: identity.relyingPartyIdentifier, user: identity.userName, password: nil, otp: nil, passkey: made.passkey, sites: [])
        if let json = try? JSONEncoder().encode(entries + [entry]) { try? BiometricStore.save(json, as: BiometricStore.logins) }
        try? await ASCredentialIdentityStore.shared.saveCredentialIdentities([ASPasskeyCredentialIdentity(
            relyingPartyIdentifier: identity.relyingPartyIdentifier, userName: identity.userName, credentialID: made.passkey.credentialId,
            userHandle: identity.userHandle, recordIdentifier: id)] as [any ASCredentialIdentity])
        await extensionContext.completeRegistrationRequest(using: ASPasskeyRegistrationCredential(
            relyingParty: identity.relyingPartyIdentifier, clientDataHash: request.clientDataHash, credentialID: made.passkey.credentialId, attestationObject: made.attestation))
    }

    private func cancel(_ code: ASExtensionError.Code) { extensionContext.cancelRequest(withError: ASExtensionError(code)) }

    private static func host(_ service: ASCredentialServiceIdentifier) -> String? {
        (service.type == .URL ? URL(string: service.identifier)?.host() : service.identifier)?.lowercased()
    }

    private func showSetup(done: @escaping () -> Void) {
        show(ContentUnavailableView {
            Label("PassVault", systemImage: "lock.shield")
        } description: {
            Text(localized("PassVault uygulamasını aç ve kasanın kilidini bir kez aç. Girişlerin ondan sonra burada görünür.",
                           "Open the PassVault app and unlock your vault once. Your logins appear here after that."))
        } actions: {
            Button(localized("Tamam", "Done"), action: done).buttonStyle(.borderedProminent)
        })
    }

    private func show(_ content: some View) {
        let host = UIHostingController(rootView: content)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

private struct CredentialList: View {
    let matches: [AutofillEntry]
    let others: [AutofillEntry]
    let pick: (AutofillEntry) -> Void
    let cancel: () -> Void
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List {
                section(localized("Bu site", "This site"), matches)
                section(localized("Diğer girişler", "Other logins"), others)
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
            .navigationTitle("PassVault")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(localized("Vazgeç", "Cancel"), action: cancel) } }
        }
    }

    @ViewBuilder private func section(_ title: String, _ entries: [AutofillEntry]) -> some View {
        let shown = query.isEmpty ? entries : entries.filter { e in
            ([e.title, e.user] + e.sites.map(\.host)).contains { $0.localizedStandardContains(query) }
        }
        if !shown.isEmpty {
            Section(title) {
                ForEach(shown) { entry in
                    Button { pick(entry) } label: {
                        VStack(alignment: .leading) {
                            Text(entry.title).foregroundStyle(.primary)
                            if entry.passkey != nil { Label(localized("Geçiş anahtarı", "Passkey"), systemImage: "person.badge.key").font(.footnote).foregroundStyle(.secondary) }
                            if !entry.user.isEmpty { Text(entry.user).font(.subheadline).foregroundStyle(.secondary) }
                        }
                    }
                }
            }
        }
    }
}
