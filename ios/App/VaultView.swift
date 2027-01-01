import SwiftUI

struct VaultView: View {
    @Environment(AppModel.self) private var model
    @State private var list: ItemList?
    @State private var sync: SyncInfo?
    @State private var query = ""
    @State private var type = "all"
    @State private var tag = ""
    @State private var favorites = false
    @State private var archived = false
    @State private var sort = ""
    @State private var draft: Draft?
    @State private var deleting: Row?
    @State private var path: [String] = []
    @State private var relogin = false

    private var filtered: Bool { type != "all" || !tag.isEmpty || favorites || archived }

    private struct Load: Equatable {
        let query, type, tag, sort: String
        let favorites, archived: Bool
        let revision: Int
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let list { content(list) } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .navigationTitle(model.t(archived ? "list.archive" : "ios.vault"))
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: model.t("search.placeholder"))
            .plainInput()
            .toolbar { toolbar }
            .navigationDestination(for: String.self) { DetailView(id: $0) }
            .refreshable { await syncNow() }
            .task(id: Load(query: query, type: type, tag: tag, sort: sort, favorites: favorites, archived: archived, revision: model.revision)) { await load() }
            .task(id: model.revision) { sync = try? await model.call("ui.sync") }
            .sheet(item: $draft) { draft in EditorView(draft: draft) { path = [$0] } }
            .sheet(isPresented: $relogin) { ReloginView() }
            .confirmationDialog(model.t("detail.trashQ"), isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, titleVisibility: .visible, presenting: deleting) { row in
                Button(model.t("common.delete"), role: .destructive) {
                    model.perform { try await model.run("items.delete", ["id": row.id]); model.changed() }
                }
            } message: { Text($0.title) }
        }
    }

    @ViewBuilder private func content(_ list: ItemList) -> some View {
        List {
            if let sync, sync.kind == "relogin" || sync.kind == "error" { banner(sync) }
            ForEach(list.groups) { group in
                Section(group.label) { ForEach(group.items) { row($0) } }
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if list.groups.isEmpty {
                if !query.isEmpty { ContentUnavailableView.search(text: query) } else if filtered {
                    ContentUnavailableView {
                        Label(model.t("list.noFiltered"), systemImage: "line.3.horizontal.decrease.circle")
                    } actions: { Button(model.t("vault.all")) { clearFilters() } }
                } else {
                    ContentUnavailableView {
                        Label(model.t("list.empty"), systemImage: "key")
                    } actions: {
                        Button(model.t("list.newLogin")) { create("login") }.buttonStyle(.borderedProminent)
                        Button(model.t("list.import")) { model.tab = .more }
                    }
                }
            }
        }
    }

    private func banner(_ sync: SyncInfo) -> some View {
        Section {
            Label(sync.text, systemImage: "exclamationmark.icloud").font(.subheadline)
            if sync.kind == "relogin" { Button(model.t("sync.reloginBtn")) { relogin = true } } else {
                Button(model.t("sync.now")) { Task { await syncNow() } }
            }
        }
    }

    private func row(_ row: Row) -> some View {
        NavigationLink(value: row.id) {
            HStack(spacing: 12) {
                Avatar(initial: row.initial, hue: row.hue)
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title).lineLimit(1)
                    Text(row.subtitle).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                if row.otp { Image(systemName: "clock.badge.checkmark").foregroundStyle(.secondary).imageScale(.small).accessibilityLabel(model.t("list.has2fa")) }
                if row.favorite { Image(systemName: "star.fill").foregroundStyle(.yellow).imageScale(.small).accessibilityLabel(model.t("list.favorite")) }
            }
        }
        .contextMenu { actions(row) }
        .swipeActions(edge: .leading) {
            if row.type != "secureNote", row.type != "passkey" {
                Button { model.copyValue(of: row.id, "main") } label: { Label(model.t("ios.copy"), systemImage: "doc.on.doc") }.tint(.brand)
            }
            if row.otp { Button { model.copyValue(of: row.id, "code") } label: { Label(model.t("ios.copyCode"), systemImage: "clock") }.tint(.indigo) }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button { deleting = row } label: { Label(model.t("common.delete"), systemImage: "trash") }.tint(.red)
            Button { flag(row, "favorite", !row.favorite) } label: {
                Label(model.t(row.favorite ? "detail.favRemove" : "detail.favAdd"), systemImage: row.favorite ? "star.slash" : "star")
            }.tint(.yellow)
        }
    }

    @ViewBuilder private func actions(_ row: Row) -> some View {
        if row.type == "login" {
            Button { model.copyValue(of: row.id, "username") } label: { Label(model.t("ios.copyUser"), systemImage: "person") }
        }
        if row.type != "secureNote", row.type != "passkey" {
            Button { model.copyValue(of: row.id, "main") } label: { Label(model.t("ios.copy"), systemImage: "doc.on.doc") }
        }
        if row.otp { Button { model.copyValue(of: row.id, "code") } label: { Label(model.t("ios.copyCode"), systemImage: "clock") } }
        Divider()
        Button { flag(row, "favorite", !row.favorite) } label: {
            Label(model.t(row.favorite ? "detail.favRemove" : "detail.favAdd"), systemImage: row.favorite ? "star.slash" : "star")
        }
        Button { flag(row, "archived", !row.archived) } label: {
            Label(model.t(row.archived ? "detail.unarchive" : "detail.archive"), systemImage: "archivebox")
        }
        Button(role: .destructive) { deleting = row } label: { Label(model.t("common.delete"), systemImage: "trash") }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button { Task { await model.lock() } } label: { Image(systemName: "lock") }.accessibilityLabel(model.t("vault.lock"))
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            Menu {
                Picker(model.t("vault.filterByType"), selection: $type) {
                    Text(model.t("vault.all")).tag("all")
                    ForEach(model.types) { Text($0.label).tag($0.value) }
                }.pickerStyle(.menu)
                if let tags = list?.tags, !tags.isEmpty {
                    Picker(model.t("edit.tags"), selection: $tag) {
                        Text(model.t("vault.all")).tag("")
                        ForEach(tags, id: \.self) { Text("#\($0)").tag($0) }
                    }.pickerStyle(.menu)
                }
                Toggle(isOn: $favorites) { Label(model.t("list.favorites"), systemImage: "star") }
                if archived || list?.hasArchived == true {
                    Toggle(isOn: $archived) { Label(model.t("list.archive"), systemImage: "archivebox") }
                }
                Picker(model.t("vault.sort"), selection: Binding { list?.sort ?? "title" } set: { sort = $0 }) {
                    ForEach(["title", "used", "updated"], id: \.self) { Text(model.t("vault.sort.\($0)")).tag($0) }
                }.pickerStyle(.menu)
            } label: {
                Image(systemName: filtered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
            }.accessibilityLabel(model.t("ios.filter"))
            Menu {
                ForEach(model.types) { type in Button(type.label) { create(type.value) } }
            } label: { Image(systemName: "plus") }
                .accessibilityLabel(model.t("vault.new"))
                .accessibilityIdentifier("new")
        }
    }

    private func clearFilters() { (type, tag, favorites, archived) = ("all", "", false, false) }

    private func create(_ type: String) {
        model.perform { draft = try await model.call("ui.newDraft", ["type": type]) }
    }

    private func flag(_ row: Row, _ name: String, _ on: Bool) {
        model.perform { try await model.run("ui.flag", ["id": row.id, name: on]); model.changed() }
    }

    private func load() async {
        var args: [String: Any] = ["query": query, "favorites": favorites, "archived": archived]
        if type != "all" { args["type"] = type }
        if !tag.isEmpty { args["tag"] = tag }
        if !sort.isEmpty { args["sort"] = sort }
        do {
            let fresh: ItemList = try await model.call("ui.list", args)
            if !Task.isCancelled { list = fresh }
        } catch { model.show(error) }
    }

    private func syncNow() async {
        guard sync?.configured == true else { return }
        do { try await model.check("sync.now", [:], "sync.failed") } catch { model.show(error) }
        model.changed()
    }
}
