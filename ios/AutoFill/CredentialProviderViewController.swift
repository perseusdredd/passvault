import AuthenticationServices
import SwiftUI

/// Fills passwords and one-time codes in Safari and other apps, after Face ID / Touch ID.
final class CredentialProviderViewController: ASCredentialProviderViewController {
    private enum Work { case list(hosts: [String], codes: Bool), fill(id: String, code: Bool), setup }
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
        guard let id = request.credentialIdentity.recordIdentifier else { return cancel(.credentialIdentityNotFound) }
        work = .fill(id: id, code: request.type == .oneTimeCode)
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
                            if !entry.user.isEmpty { Text(entry.user).font(.subheadline).foregroundStyle(.secondary) }
                        }
                    }
                }
            }
        }
    }
}
