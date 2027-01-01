import SwiftUI
import UniformTypeIdentifiers

struct DetailView: View {
    private enum Panel: String, Identifiable { case history, link, account; var id: String { rawValue } }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var draft: Draft?
    @State private var panel: Panel?
    @State private var deleting = false
    @State private var picking = false
    @State private var removing: Detail.Attachment?
    @State private var file: SharedFile?

    var body: some View {
        Loader { try await model.call("ui.detail", ["id": id]) as Detail } content: { item in
            List {
                header(item)
                if item.hasOtp { Section { TotpRow(id: id) } }
                ForEach(item.sections) { section in
                    Section { ForEach(section.rows) { LineRow(line: $0) } } header: { if !section.title.isEmpty { Text(section.title) } }
                }
                if !item.sites.isEmpty { Section { ForEach(item.sites) { LineRow(line: $0) } } }
                if let key = item.passkey {
                    Section(model.t("type.passkey")) {
                        LabeledContent(model.t("detail.website"), value: key.rpId)
                        LabeledContent(model.t("flabel.username"), value: key.userName)
                    }
                }
                if !item.notes.isEmpty { Section(model.t("detail.notes")) { Text(item.notes).textSelection(.enabled) } }
                attachments(item)
                Section { ForEach(item.dates, id: \.self) { Text($0).font(.footnote).foregroundStyle(.secondary) } }
            }
            .toolbar { toolbar(item) }
        }
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $draft) { draft in EditorView(draft: draft) { _ in } }
        .sheet(item: $panel) { panel in
            switch panel {
            case .history: HistoryView(id: id)
            case .link: ShareLinkView(id: id)
            case .account: ShareToAccountView(id: id)
            }
        }
        .shareSheet($file)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.item]) { attach($0) }
        .confirmationDialog(model.t("detail.trashQ"), isPresented: $deleting, titleVisibility: .visible) {
            Button(model.t("common.delete"), role: .destructive) {
                model.perform {
                    try await model.run("items.delete", ["id": id])
                    dismiss()
                    model.changed()
                }
            }
        }
        .confirmationDialog(model.t("attach.removeQ"), isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } }, titleVisibility: .visible, presenting: removing) { attachment in
            Button(model.t("common.delete"), role: .destructive) {
                model.perform { try await model.run("attach.remove", ["itemId": id, "attachmentId": attachment.id]); model.changed() }
            }
        } message: { Text($0.name) }
    }

    private func header(_ item: Detail) -> some View {
        Section {
            HStack(spacing: 14) {
                Avatar(initial: item.initial, hue: item.hue, size: 52)
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.title).font(.title3.bold())
                    Text(item.typeName).font(.subheadline).foregroundStyle(.secondary)
                    if !item.tags.isEmpty { Text(item.tags.map { "#\($0)" }.joined(separator: "  ")).font(.footnote).foregroundStyle(.tint) }
                }
            }
            .accessibilityElement(children: .combine)
        } footer: { if item.archived { Text(model.t("detail.archivedNote")) } }
    }

    private func attachments(_ item: Detail) -> some View {
        Section(model.t("attach.title")) {
            ForEach(item.attachments) { attachment in
                Button {
                    model.perform {
                        let data: FileData = try await model.call("ui.attachGet", ["itemId": id, "attachmentId": attachment.id])
                        file = try SharedFile(name: data.name, data: Data(base64Encoded: data.dataB64) ?? Data())
                    }
                } label: { LabeledContent { Text(attachment.size) } label: { Label(attachment.name, systemImage: "paperclip") } }
                    .swipeActions(allowsFullSwipe: false) {
                        Button { removing = attachment } label: { Label(model.t("common.delete"), systemImage: "trash") }.tint(.red)
                    }
            }
            Button { picking = true } label: { Label(model.t("attach.add"), systemImage: "plus") }
        }
    }

    @ToolbarContentBuilder private func toolbar(_ item: Detail) -> some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Menu {
                Button { flag("favorite", !item.favorite) } label: {
                    Label(model.t(item.favorite ? "detail.favRemove" : "detail.favAdd"), systemImage: item.favorite ? "star.slash" : "star")
                }
                Button { flag("archived", !item.archived) } label: { Label(model.t(item.archived ? "detail.unarchive" : "detail.archive"), systemImage: "archivebox") }
                if !item.isPasskey {
                    Button { model.perform { let _: NewID = try await model.call("ui.duplicate", ["id": id]); model.changed(); dismiss() } } label: {
                        Label(model.t("detail.duplicate"), systemImage: "plus.square.on.square")
                    }
                    Button { panel = .link } label: { Label(model.t("share.title"), systemImage: "link") }
                    Button { panel = .account } label: { Label(model.t("acct.share"), systemImage: "person.badge.plus") }
                }
                Button { panel = .history } label: { Label(model.t("detail.history"), systemImage: "clock.arrow.circlepath") }
                Divider()
                Button(role: .destructive) { deleting = true } label: { Label(model.t("detail.deleteItem"), systemImage: "trash") }
            } label: { Image(systemName: "ellipsis.circle") }.accessibilityLabel(model.t("ios.more"))
            Button(model.t("common.edit")) { model.perform { draft = try await model.call("ui.draft", ["id": id]) } }
        }
    }

    private func flag(_ name: String, _ on: Bool) {
        model.perform { try await model.run("ui.flag", ["id": id, name: on]); model.changed() }
    }

    private func attach(_ picked: Swift.Result<URL, any Error>) {
        model.perform {
            let picked = try PickedFile(picked.get())
            try await model.run("ui.attachAdd", ["itemId": id, "name": picked.name, "mime": picked.mime, "dataB64": picked.data.base64EncodedString()])
            model.changed()
        }
    }
}

/// A file from the Files app, read while iOS allows it.
struct PickedFile {
    let name: String
    let mime: String
    let data: Data

    init(_ url: URL) throws {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        data = try Data(contentsOf: url)
        name = url.lastPathComponent
        mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    }
}

/// One value: tap to copy. A revealed secret hides again after 30 s.
private struct LineRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scene
    let line: Detail.Line
    @State private var shown = false

    var body: some View {
        HStack {
            Button { model.copy(line.value, line.label) } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(line.label).font(.caption).foregroundStyle(.secondary)
                    Text(line.secret && !shown ? "••••••••••" : line.display)
                        .font(line.mono ? .body.monospaced() : .body).foregroundStyle(.primary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(line.secret && !shown ? line.label : "\(line.label), \(line.display)")
            .accessibilityHint(model.t("ios.copy"))
            if line.secret {
                Button { shown.toggle() } label: { Image(systemName: shown ? "eye.slash" : "eye").frame(minWidth: 36, minHeight: 36) }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(model.t(shown ? "pw.hide" : "pw.show", ["label": line.label]))
            }
            if let href = line.href, let url = URL(string: href) {
                Button { openURL(url) } label: { Image(systemName: "safari").frame(minWidth: 36, minHeight: 36) }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(model.t("ios.openSite"))
            }
        }
        .task(id: shown) {
            guard shown else { return }
            try? await Task.sleep(for: .seconds(30))
            if !Task.isCancelled { shown = false }
        }
        .onChange(of: scene) { if scene != .active { shown = false } }
    }
}

private struct TotpRow: View {
    @Environment(AppModel.self) private var model
    let id: String
    @State private var code: String?
    @State private var left = 0
    @State private var total = 30

    var body: some View {
        Button { if let code { model.copy(code, model.t("ios.copyCode")) } } label: {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text(model.t("detail.otp")).font(.caption).foregroundStyle(.secondary)
                    Text(grouped).font(.title2.monospacedDigit().weight(.semibold)).foregroundStyle(.primary).contentTransition(.numericText())
                }
                Spacer()
                ZStack {
                    Circle().stroke(Color(.systemFill), lineWidth: 3)
                    Circle().trim(from: 0, to: Double(left) / Double(total)).stroke(left <= 5 ? Color.red : .brand, style: .init(lineWidth: 3, lineCap: .round))
                        .rotationEffect(.degrees(-90)).animation(.linear(duration: 1), value: left)
                    Text("\(left)").font(.caption2.monospacedDigit())
                }
                .frame(width: 32, height: 32)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(model.t("totp.codeLabel", ["code": code ?? ""]))
        .accessibilityValue(model.t("totp.secondsLeft", ["n": left]))
        .accessibilityHint(model.t("ios.copy"))
        .task {
            var until = Date.distantPast
            while !Task.isCancelled {
                if until <= Date() {
                    // straight to the engine: a code on screen is no user activity, auto-lock goes on
                    guard let now: Totp = try? await model.engine.call("totp.now", ["id": id]), let fresh = now.code, let seconds = now.secondsLeft else { return }
                    until = Date(timeIntervalSinceNow: Double(seconds))
                    total = max(30, seconds)
                    withAnimation(.snappy) { code = fresh }
                }
                left = max(0, Int(until.timeIntervalSinceNow.rounded(.up)))
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private var grouped: String {
        guard let code else { return "••• •••" }
        let half = code.index(code.startIndex, offsetBy: code.count / 2)
        return "\(code[..<half]) \(code[half...])"
    }
}

private struct HistoryView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var restoring: VersionList.Version?
    @State private var clearing = false

    var body: some View {
        NavigationStack {
            Loader { try await model.call("ui.history", ["id": id]) as VersionList } content: { history in
                List {
                    ForEach(history.versions) { version in
                        Button { restoring = version } label: {
                            LabeledContent { Text(model.t("hist.restore")).foregroundStyle(.tint) } label: {
                                Text(version.when).foregroundStyle(Color.primary)
                                Text(version.newest ? "\(version.ago) · \(model.t("hist.newest"))" : version.ago)
                            }
                        }
                    }
                    if !history.versions.isEmpty { Button(model.t("hist.clear"), role: .destructive) { clearing = true } }
                }
                .overlay { if history.versions.isEmpty { ContentUnavailableView(model.t("hist.empty"), systemImage: "clock") } }
                .confirmationDialog(model.t("hist.clearQ", ["n": history.versions.count]), isPresented: $clearing, titleVisibility: .visible) {
                    Button(model.t("hist.clear"), role: .destructive) { act("items.clearHistory", ["id": id], "hist.cleared") }
                }
            }
            .navigationTitle(model.t("hist.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(model.t("ios.done")) { dismiss() } } }
            .confirmationDialog(model.t("hist.restoreQ"), isPresented: Binding { restoring != nil } set: { if !$0 { restoring = nil } }, titleVisibility: .visible, presenting: restoring) { version in
                Button(model.t("hist.restoreConfirm")) { act("items.restore", ["id": id, "index": version.index], "hist.restored") }
            }
        }
    }

    private func act(_ method: String, _ args: [String: Any], _ done: String) {
        model.perform {
            try await model.check(method, args, "hist.restoreFailed")
            model.changed()
            dismiss()
            model.show(model.t(done))
        }
    }
}

private struct ShareLinkView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var link: URL?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                if let link {
                    Section(model.t("share.linkLabel")) {
                        Text(link.absoluteString).font(.footnote.monospaced()).textSelection(.enabled)
                        Button { model.copy(link.absoluteString, model.t("share.linkLabel")) } label: { Label(model.t("share.copyLink"), systemImage: "doc.on.doc") }
                        ShareLink(item: link) { Label(model.t("detail.share"), systemImage: "square.and.arrow.up") }
                    }
                } else {
                    Section {
                        ActionButton(title: model.t("share.create"), busy: busy) {
                            busy = true
                            error = nil
                            Task {
                                defer { busy = false }
                                do {
                                    let made: OneTimeLink = try await model.call("ui.shareLink", ["id": id])
                                    link = URL(string: made.url)
                                } catch { self.error = error.localizedDescription }
                            }
                        }.bareRow()
                    } footer: {
                        VStack(alignment: .leading, spacing: 8) { Text(model.t("share.warning")); ErrorText(text: error) }
                    }
                }
            }
            .navigationTitle(model.t("share.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(model.t("ios.done")) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct ShareToAccountView: View {
    @Environment(AppModel.self) private var model
    let id: String
    @State private var to = ""

    var body: some View {
        FormSheet(title: model.t("acct.title"), action: model.t("acct.send"), disabled: to.isEmpty) {
            TextField(model.t("acct.idLabel"), text: $to, axis: .vertical).fontDesign(.monospaced).plainInput()
        } submit: {
            try await model.run("ui.shareToAccount", ["id": id, "to": to])
            return model.t("acct.shared")
        }
    }
}

/// A small form in a sheet: cancel, one action, its error under the fields. Closes with a notice when it worked.
struct FormSheet<Fields: View>: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let title: String
    let action: String
    var hint = ""
    var disabled = false
    @ViewBuilder let fields: Fields
    let submit: () async throws -> String
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section { fields } footer: {
                    VStack(alignment: .leading, spacing: 8) { if !hint.isEmpty { Text(hint) }; ErrorText(text: error) }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(model.t("common.cancel")) { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button(action, action: run).disabled(disabled) }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func run() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let notice = try await submit()
                dismiss()
                if !notice.isEmpty { model.show(notice) }
            } catch { if (error as? CoreError)?.isCancelled != true { self.error = error.localizedDescription } }
        }
    }
}
