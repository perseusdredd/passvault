import PhotosUI
import SwiftUI

struct EditorView: View {
    private static let matches = ["host", "domain", "startsWith", "exact", "regex", "never"]
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var draft: Draft
    let onSaved: (_ newID: String) -> Void
    @State private var original: Draft?
    @State private var errors: [String: String] = [:]
    @State private var failure: String?
    @State private var busy = false
    @State private var discarding = false
    @State private var scanning = false
    @State private var photo: PhotosPickerItem?
    @State private var aliasOn = false

    private var dirty: Bool { original != nil && original != draft }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(model.t("edit.title"), text: $draft.title).accessibilityIdentifier("title")
                } footer: { ErrorText(text: errors["title"]) }
                ForEach($draft.sections) { $section in
                    Section {
                        ForEach($section.fields) { $field in
                            FieldEditor(field: $field, itemID: draft.isNew ? nil : draft.id, error: errors["label:\(field.id)"], alias: aliasOn && draft.type == "login" ? alias : nil)
                        }
                        .onDelete { offsets in
                            // built-in fields stay: autofill and the lists rely on them
                            section.fields.remove(atOffsets: IndexSet(offsets.filter { section.fields[$0].custom }))
                        }
                        addField(to: $section)
                    } header: { if let title = section.title, !title.isEmpty { Text(title) } }
                }
                if draft.type == "login" {
                    sites
                    totp
                }
                Section(model.t("edit.notes")) { TextField(model.t("edit.notes"), text: $draft.notes, axis: .vertical).lineLimit(3...12) }
                Section { TextField(model.t("edit.tags"), text: $draft.tags).plainInput() } footer: { Text(model.t("edit.tagsHint")) }
            }
            .navigationTitle(model.t(draft.isNew ? "edit.newItem" : "edit.editItem"))
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(dirty || busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(model.t("common.cancel")) { if dirty { discarding = true } else { dismiss() } }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button(model.t("common.save"), action: save).accessibilityIdentifier("save") }
                }
            }
            .confirmationDialog(model.t("ios.discardQ"), isPresented: $discarding, titleVisibility: .visible) {
                Button(model.t("ios.discard"), role: .destructive) { dismiss() }
                Button(model.t("ios.keepEditing"), role: .cancel) {}
            }
            .alert(model.t("edit.saveFailed"), isPresented: Binding { failure != nil } set: { if !$0 { failure = nil } }) {} message: { Text(failure ?? "") }
            .sheet(isPresented: $scanning) { ScannerView { text in scanned(text) } }
        }
        .onAppear { if original == nil { original = draft } }
        .onChange(of: draft) { model.touch() } // typing counts as activity: no auto-lock in the middle of an edit
        .task {
            let status: AliasStatus? = try? await model.call("alias.status")
            aliasOn = status?.configured == true && model.settings?.aliasProvider != "none"
        }
        .task(id: photo) {
            guard let photo else { return }
            self.photo = nil
            do {
                guard let data = try await photo.loadTransferable(type: Data.self) else { return }
                let code: ScannedCode = try await model.call("ui.otpImage", ["dataB64": data.base64EncodedString()])
                setCode(code)
            } catch { errors["totp"] = error.localizedDescription }
        }
    }

    private func addField(to section: Binding<Draft.Section>) -> some View {
        Menu {
            ForEach(model.kinds) { kind in
                Button(kind.label) {
                    section.wrappedValue.fields.append(.init(id: UUID().uuidString.lowercased(), label: "", kind: kind.value, value: "", name: "", custom: true))
                }
            }
        } label: { Label(model.t("edit.addField"), systemImage: "plus") }
    }

    private var sites: some View {
        Section {
            ForEach(draft.uris.indices, id: \.self) { index in
                if draft.uris.indices.contains(index) { // a deleted row may be drawn once more
                    HStack {
                        TextField("https://", text: $draft.uris[index].href).keyboardType(.URL).textContentType(.URL).plainInput().accessibilityLabel(model.t("edit.website"))
                        Menu {
                            Picker(model.t("edit.match"), selection: $draft.uris[index].match) {
                                ForEach(Self.matches, id: \.self) { Text(model.t("match.\($0)")).tag($0) }
                            }
                        } label: { Text(model.t("match.\(draft.uris[index].match)")).font(.footnote) }
                    }
                }
            }
            .onDelete { draft.uris.remove(atOffsets: $0) }
            Button { draft.uris.append(.init(href: "", match: "host")) } label: { Label(model.t("ios.addSite"), systemImage: "plus") }
        } header: { Text(model.t("edit.website")) } footer: { ErrorText(text: errors["uri"]) }
    }

    private var totp: some View {
        Section {
            SecretField(title: model.t("edit.totp"), text: $draft.totp, content: nil)
            Button { scanning = true } label: { Label(model.t("ios.scan"), systemImage: "qrcode.viewfinder") }
            PhotosPicker(selection: $photo, matching: .images) { Label(model.t("ios.qrPhoto"), systemImage: "photo") }
        } header: { Text(model.t("edit.totp")) } footer: { ErrorText(text: errors["totp"]) }
    }

    private func scanned(_ text: String) {
        Task {
            do { setCode(try await model.call("ui.otpText", ["text": text])) } catch { errors["totp"] = error.localizedDescription }
        }
    }

    private func setCode(_ code: ScannedCode) {
        draft.totp = code.totp
        errors["totp"] = nil
    }

    private func alias() async throws -> String {
        let made: Alias = try await model.call("ui.alias", ["href": draft.uris.first?.href ?? ""])
        return made.alias
    }

    private func save() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(draft))
                let result: SaveResult = try await model.call("ui.save", ["draft": json])
                errors = result.errors
                guard let id = result.id, errors.isEmpty else { return }
                model.changed()
                dismiss()
                onSaved(id)
            } catch { failure = error.localizedDescription }
        }
    }
}

private struct FieldEditor: View {
    @Environment(AppModel.self) private var model
    @Binding var field: Draft.Field
    let itemID: String?
    let error: String?
    let alias: (() async throws -> String)?
    @State private var info: PasswordInfo?
    @State private var hint = ""

    private var label: String { field.custom ? field.label : field.name }
    private var isLoginPassword: Bool { field.kind == "password" && field.id != "cvv" && field.id != "pin" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if field.custom {
                TextField(model.t("edit.fieldName"), text: $field.label).font(.subheadline).foregroundStyle(.secondary)
            } else {
                Text(label).font(.caption).foregroundStyle(.secondary).accessibilityHidden(true)
            }
            HStack {
                input
                if field.kind == "password", field.id != "cvv" {
                    Button { model.perform {
                        let made: Password = try await model.call("ui.generateField", ["pin": field.id == "pin"])
                        field.value = made.password
                    } } label: { Image(systemName: "dice").frame(minWidth: 30, minHeight: 30) }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(model.t("pw.generate", ["label": label]))
                }
                if field.id == "username", let alias {
                    Button { model.perform { field.value = try await alias() } } label: { Image(systemName: "at").frame(minWidth: 30, minHeight: 30) }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(model.t("edit.aliasTitle"))
                }
            }
            if isLoginPassword, !field.value.isEmpty, let info {
                StrengthBar(score: info.score, label: info.label)
                if !info.reused.isEmpty { Label(info.reused, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange) }
            }
            if !hint.isEmpty { Label(hint, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange) }
            ErrorText(text: error)
        }
        .task(id: field.value) { await refreshHints() }
    }

    @ViewBuilder private var input: some View {
        let title = label.isEmpty ? model.t("edit.value") : label
        if field.isSecret {
            SecretField(title: title, text: $field.value, content: nil).accessibilityIdentifier("field-\(field.id)")
        } else {
            TextField(field.kind == "monthYear" ? model.t("edit.monthYear") : title, text: $field.value)
                .keyboardType(keyboard)
                .textInputAutocapitalization(field.kind == "text" && field.id != "username" && field.id != "iban" ? .words : .never)
                .autocorrectionDisabled()
                .accessibilityLabel(title)
                .accessibilityIdentifier("field-\(field.id)")
        }
    }

    private var keyboard: UIKeyboardType {
        switch field.kind {
        case "email": .emailAddress
        case "url": .URL
        case "phone": .phonePad
        case "number", "monthYear", "date": .numbersAndPunctuation
        default: field.id == "username" ? .emailAddress : .default
        }
    }

    private func refreshHints() async {
        if isLoginPassword {
            try? await Task.sleep(for: .milliseconds(200)) // not on every key
            guard !Task.isCancelled else { return }
            var args: [String: Any] = ["password": field.value, "reuse": true]
            if let itemID { args["exceptId"] = itemID }
            info = try? await model.call("ui.passwordInfo", args)
        } else if field.id == "iban" {
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            let answer: Message? = try? await model.call("ui.ibanHint", ["iban": field.value])
            hint = answer?.text ?? ""
        }
    }
}
