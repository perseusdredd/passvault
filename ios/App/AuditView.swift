import SwiftUI

struct AuditView: View {
    @Environment(AppModel.self) private var model
    @State private var audit: Audit?
    @State private var checking = false
    @State private var merging: Audit.Duplicate?

    var body: some View {
        NavigationStack {
            Group {
                if let audit { content(audit) } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .navigationTitle(model.t("wt.title"))
            .navigationDestination(for: String.self) { DetailView(id: $0) }
        }
        .task(id: model.revision) {
            do { audit = try await model.call("ui.watchtower") } catch { model.show(error) }
        }
        .confirmationDialog(model.t("wt.mergeConfirm"), isPresented: Binding { merging != nil } set: { if !$0 { merging = nil } }, titleVisibility: .visible, presenting: merging) { group in
            Button(model.t("wt.merge")) {
                model.perform {
                    audit = try await model.call("ui.wtMerge", ["ids": group.items.map(\.itemId)])
                    model.changed()
                    model.show(model.t("wt.merged"))
                }
            }
        }
    }

    private func content(_ audit: Audit) -> some View {
        List {
            Section {
                HStack(spacing: 20) {
                    Gauge(value: Double(audit.score), in: 0...100) { EmptyView() } currentValueLabel: { Text("\(audit.score)").font(.headline) }
                        .gaugeStyle(.accessoryCircularCapacity).tint(color(audit.band)).scaleEffect(1.15)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(model.t("wt.score")).font(.subheadline).foregroundStyle(.secondary)
                        Text(audit.bandText).font(.title2.bold()).foregroundStyle(color(audit.band))
                    }
                }
                .padding(.vertical, 8)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(model.t("wt.score")): \(audit.score), \(audit.bandText)")
                Button(action: checkBreaches) {
                    HStack {
                        Label(model.t(checking ? "wt.breachChecking" : "wt.breachCheck"), systemImage: "network")
                        if checking { Spacer(); ProgressView() }
                    }
                }.disabled(checking)
            } footer: { Text(model.t("wt.breachNote")) }
            if audit.count == 0, audit.duplicates.isEmpty {
                Section { Label(model.t("wt.noIssues"), systemImage: "checkmark.seal.fill").foregroundStyle(.green) }
            }
            ForEach(audit.sections) { section in
                Section("\(section.title) (\(section.rows.count))") {
                    ForEach(section.rows) { row in
                        NavigationLink(value: row.itemId) { issue(row) }
                            .swipeActions { Button(model.t("wt.ignore")) { ignore(section.category, row.itemId, true) }.tint(.gray) }
                            .contextMenu { Button { ignore(section.category, row.itemId, true) } label: { Label(model.t("wt.ignore"), systemImage: "bell.slash") } }
                    }
                }
            }
            ForEach(audit.duplicates) { group in
                Section("\(model.t("wt.cat.duplicates")) · \(group.title)") {
                    ForEach(group.items) { row in NavigationLink(value: row.itemId) { issue(row) } }
                    Button(model.t("wt.merge")) { merging = group }
                }
            }
            if !audit.ignored.isEmpty {
                Section(model.t("wt.ignored")) {
                    ForEach(audit.ignored) { row in
                        HStack {
                            VStack(alignment: .leading) { Text(row.title); Text(row.hint).font(.footnote).foregroundStyle(.secondary) }
                            Spacer()
                            Button(model.t("wt.unignore")) { ignore(row.category, row.itemId, false) }.buttonStyle(.borderless)
                                .accessibilityLabel(model.t("wt.unignoreItem", ["title": row.title]))
                        }
                    }
                }
            }
        }
    }

    private func issue(_ row: Audit.Issue) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(row.title)
            if !row.hint.isEmpty { Text(row.hint).font(.footnote).foregroundStyle(.secondary) }
        }
    }

    private func color(_ band: String) -> Color { band == "good" ? .green : band == "fair" ? .orange : .red }

    private func ignore(_ category: String, _ id: String, _ on: Bool) {
        model.perform { audit = try await model.call("ui.wtIgnore", ["category": category, "itemId": id, "on": on]) }
    }

    private func checkBreaches() {
        checking = true
        Task {
            defer { checking = false }
            do {
                let result: Audit = try await model.call("ui.watchtower", ["breaches": true])
                audit = result
                model.show(result.note ?? model.t("wt.breachDone"))
            } catch { model.show(error) }
        }
    }
}
