import PhotosUI
import SwiftUI

struct TagsView: View {
    @Environment(AppModel.self) private var model
    @State private var renaming: TagList.Tag?
    @State private var name = ""
    @State private var deleting: TagList.Tag?

    var body: some View {
        Loader { try await model.call("ui.tags") as TagList } content: { list in
            List(list.tags) { tag in
                LabeledContent("#\(tag.name)", value: "\(tag.count)")
                    .contentShape(.rect)
                    .contextMenu { buttons(tag) }
                    .swipeActions(allowsFullSwipe: false) { buttons(tag) }
            }
            .overlay { if list.tags.isEmpty { ContentUnavailableView(model.t("tagsNone"), systemImage: "tag") } }
        }
        .navigationTitle(model.t("tags"))
        .navigationBarTitleDisplayMode(.inline)
        .alert(model.t("tagsNewName"), isPresented: Binding { renaming != nil } set: { if !$0 { renaming = nil } }, presenting: renaming) { tag in
            TextField(model.t("tagsNewName"), text: $name)
            Button(model.t("tagsSave")) { change("tags.rename", ["from": tag.name, "to": name]) }
            Button(model.t("common.cancel"), role: .cancel) {}
        }
        .confirmationDialog("#\(deleting?.name ?? ""): \(model.t("tagsDeleteConfirm"))", isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, titleVisibility: .visible, presenting: deleting) { tag in
            Button(model.t("tagsDelete"), role: .destructive) { change("tags.delete", ["tag": tag.name]) }
        }
    }

    @ViewBuilder private func buttons(_ tag: TagList.Tag) -> some View {
        Button { deleting = tag } label: { Label(model.t("tagsDelete"), systemImage: "trash") }.tint(.red)
        Button { name = tag.name; renaming = tag } label: { Label(model.t("tagsRename"), systemImage: "pencil") }.tint(.blue)
    }

    private func change(_ method: String, _ args: [String: Any]) {
        model.perform {
            let done: TagChange = try await model.call(method, args)
            guard done.ok else { throw CoreError(message: model.t("tagsInvalid")) }
            model.changed()
            model.show("\(model.t("tagsDone")): \(done.changed)")
        }
    }
}

struct PasskeysView: View {
    @Environment(AppModel.self) private var model
    @State private var deleting: PasskeyList.Key?

    var body: some View {
        Loader { try await model.call("ui.passkeys") as PasskeyList } content: { list in
            List(list.passkeys) { key in
                VStack(alignment: .leading, spacing: 2) {
                    Text(key.rpId)
                    Text(key.userName).font(.subheadline).foregroundStyle(.secondary)
                    Text(key.created).font(.footnote).foregroundStyle(.secondary)
                }
                .swipeActions(allowsFullSwipe: false) { Button { deleting = key } label: { Label(model.t("common.delete"), systemImage: "trash") }.tint(.red) }
                .contextMenu { Button(role: .destructive) { deleting = key } label: { Label(model.t("common.delete"), systemImage: "trash") } }
            }
            .overlay { if list.passkeys.isEmpty { ContentUnavailableView(model.t("pk.empty"), systemImage: "person.badge.key") } }
        }
        .navigationTitle(model.t("pk.title"))
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(model.t("pk.deleteConfirm"), isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, titleVisibility: .visible, presenting: deleting) { key in
            Button(model.t("common.delete"), role: .destructive) {
                model.perform { try await model.run("items.delete", ["id": key.id]); model.changed(); model.show(model.t("pk.deleted")) }
            }
        }
    }
}

struct TrashView: View {
    @Environment(AppModel.self) private var model
    @State private var purging: Row?
    @State private var emptying = false

    var body: some View {
        Loader { try await model.call("ui.trash") as TrashList } content: { list in
            List(list.items) { row in
                HStack(spacing: 12) {
                    Avatar(initial: row.initial, hue: row.hue)
                    VStack(alignment: .leading) { Text(row.title); Text(row.subtitle).font(.footnote).foregroundStyle(.secondary) }
                    Spacer()
                    Button(model.t("trash.restore")) {
                        model.perform { try await model.check("trash.restore", ["id": row.id], "trash.failed"); model.changed(); model.show(model.t("trash.restored")) }
                    }.buttonStyle(.borderless).accessibilityLabel(model.t("trash.restoreN", ["name": row.title]))
                }
                .swipeActions(allowsFullSwipe: false) { Button { purging = row } label: { Label(model.t("trash.purge"), systemImage: "trash.slash") }.tint(.red) }
                .contextMenu { Button(role: .destructive) { purging = row } label: { Label(model.t("trash.purge"), systemImage: "trash.slash") } }
            }
            .overlay { if list.items.isEmpty { ContentUnavailableView(model.t("trash.empty"), systemImage: "trash") } }
            .toolbar { if !list.items.isEmpty { Button(model.t("trash.emptyAll"), role: .destructive) { emptying = true } } }
            .confirmationDialog(model.t("trash.emptyConfirm", ["n": list.items.count]), isPresented: $emptying, titleVisibility: .visible) {
                Button(model.t("trash.emptyAll"), role: .destructive) {
                    model.perform {
                        let done: Purged = try await model.call("trash.empty")
                        model.changed()
                        model.show(model.t("trash.emptied", ["n": done.purged]))
                    }
                }
            }
        }
        .navigationTitle(model.t("trash.title"))
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(model.t("trash.purgeConfirm"), isPresented: Binding { purging != nil } set: { if !$0 { purging = nil } }, titleVisibility: .visible, presenting: purging) { row in
            Button(model.t("trash.purge"), role: .destructive) {
                model.perform { try await model.check("trash.purge", ["id": row.id], "trash.failed"); model.changed(); model.show(model.t("trash.purged")) }
            }
        } message: { Text($0.title) }
    }
}

struct InboxView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loader { try await model.call("ui.inbox") as InboxList } content: { list in
            List(list.shares) { share in
                VStack(alignment: .leading, spacing: 6) {
                    Text(share.title)
                    Text(share.from).font(.footnote).foregroundStyle(.secondary)
                    HStack {
                        Button(model.t("inbox.accept")) { answer("shares.accept", share.id, "inbox.accepted") }.buttonStyle(.borderedProminent)
                        Button(model.t("inbox.dismiss")) { answer("shares.dismiss", share.id, nil) }.buttonStyle(.bordered)
                    }.controlSize(.small)
                }
            }
            .overlay { if list.shares.isEmpty { ContentUnavailableView(model.t("inbox.empty"), systemImage: "tray") } }
        }
        .navigationTitle(model.t("inbox.title"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func answer(_ method: String, _ id: String, _ done: String?) {
        model.perform {
            try await model.check(method, ["id": id], "inbox.actionFailed")
            model.changed()
            if let done { model.show(model.t(done)) }
        }
    }
}

struct KitView: View {
    @Environment(AppModel.self) private var model
    @State private var kit: Kit?
    @State private var file: SharedFile?

    var body: some View {
        Form {
            if let kit {
                Section(model.t("kit.keyLabel")) {
                    Text(kit.secretKey).font(.title3.monospaced()).textSelection(.enabled)
                    Button { model.copy(kit.secretKey, model.t("kit.keyLabel")) } label: { Label(model.t("ios.copy"), systemImage: "doc.on.doc") }
                }
                Section {
                    Button { printKit(kit.text) } label: { Label(model.t("kit.print"), systemImage: "printer") }
                    Button { model.perform { file = try SharedFile(name: kit.filename, data: Data(kit.text.utf8)) } } label: { Label(model.t("ios.shareFile"), systemImage: "square.and.arrow.up") }
                }
            } else {
                Section { Button(model.t("kit.show")) { model.perform { kit = try await model.call("ui.kit") } } } footer: { Text(model.t("kit.warning")) }
            }
        }
        .navigationTitle(model.t("kit.open"))
        .navigationBarTitleDisplayMode(.inline)
        .shareSheet($file)
    }

    private func printKit(_ text: String) {
        let formatter = UISimpleTextPrintFormatter(text: text)
        formatter.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        formatter.perPageContentInsets = UIEdgeInsets(top: 54, left: 54, bottom: 54, right: 54)
        let printer = UIPrintInteractionController.shared
        printer.printFormatter = formatter
        printer.present(animated: true)
    }
}

struct ImportExportView: View {
    @Environment(AppModel.self) private var model
    @State private var picking = false
    @State private var photo: PhotosPickerItem?
    @State private var preview: ImportPreview?
    @State private var filePassword = ""
    @State private var exportPassword = ""
    @State private var error: String?
    @State private var exportError: String?
    @State private var plain: String?
    @State private var file: SharedFile?
    @State private var busy = false

    var body: some View {
        Form {
            Section {
                if let preview {
                    if preview.needPassword {
                        Text(model.t("needPassword")).font(.subheadline)
                        SecretField(title: model.t("exportPassword"), text: $filePassword, content: nil)
                        Button(model.t("decrypt")) { read { try await model.call("ui.importUnlock", ["password": filePassword]) } }.disabled(filePassword.isEmpty || busy)
                    } else {
                        LabeledContent(model.t("detected"), value: preview.format)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(preview.count) \(model.t("previewCount"))")
                            Text(preview.types).font(.footnote).foregroundStyle(.secondary)
                            Text(preview.titles.joined(separator: ", ")).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                        }
                        Button(model.t("confirmImport")) {
                            busy = true
                            model.perform {
                                defer { busy = false }
                                let done: Message = try await model.call("ui.importConfirm")
                                self.preview = nil
                                model.changed()
                                model.show(done.text)
                                error = done.left // stays on screen: which files are still missing
                            }
                        }.disabled(busy)
                    }
                    Button(model.t("common.cancel"), role: .cancel) { model.perform { try await model.run("ui.importCancel"); self.preview = nil; filePassword = "" } }
                } else {
                    Button { picking = true } label: { Label(model.t("ios.file"), systemImage: "doc") }
                    PhotosPicker(selection: $photo, matching: .images) { Label(model.t("ios.qrPhoto"), systemImage: "photo") }
                }
                if busy { ProgressView() }
            } header: { Text(model.t("list.import")) } footer: {
                VStack(alignment: .leading, spacing: 8) { Text(model.t("importFile")); ErrorText(text: error) }
            }
            Section {
                SecretField(title: model.t("exportPassword"), text: $exportPassword, content: .newPassword)
                Button { export("encrypted") } label: { Label(model.t("exportEncrypted"), systemImage: "lock.doc") }.disabled(exportPassword.isEmpty)
            } header: { Text(model.t("exportBtn")) } footer: { ErrorText(text: exportError) }
            Section {
                Button(model.t("exportJson")) { plain = "json" }
                Button(model.t("exportCsv")) { plain = "csv" }
            } footer: { Text("\(model.t("exportWarn")) \(model.t("exportCsvNote"))") }
        }
        .navigationTitle(model.t("importExport"))
        .navigationBarTitleDisplayMode(.inline)
        .shareSheet($file)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.item]) { picked in
            read {
                let picked = try PickedFile(picked.get())
                return try await model.call("ui.importFile", ["name": picked.name, "mime": picked.mime, "dataB64": picked.data.base64EncodedString()])
            }
        }
        .task(id: photo) {
            guard let photo else { return }
            self.photo = nil
            read {
                let data = try await photo.loadTransferable(type: Data.self) ?? Data()
                return try await model.call("ui.importFile", ["name": "qr.png", "mime": "image/png", "dataB64": data.base64EncodedString()])
            }
        }
        .confirmationDialog(model.t("exportWarn"), isPresented: Binding { plain != nil } set: { if !$0 { plain = nil } }, titleVisibility: .visible, presenting: plain) { format in
            Button(model.t("exportBtn"), role: .destructive) { export(format) }
        }
    }

    private func read(_ work: @escaping @MainActor () async throws -> ImportPreview) {
        error = nil
        busy = true
        Task {
            defer { busy = false }
            do { preview = try await work() } catch { self.error = error.localizedDescription }
        }
    }

    private func export(_ format: String) {
        exportError = nil
        Task {
            do {
                let made: Export = try await model.call("ui.export", ["format": format, "password": exportPassword])
                file = try SharedFile(name: made.filename, data: Data(made.text.utf8))
                exportPassword = ""
            } catch { exportError = error.localizedDescription }
        }
    }
}
