import SwiftUI

struct GeneratorView: View {
    @Environment(AppModel.self) private var model
    @State private var prefs: GeneratorPrefs?
    @State private var result: Generated?
    @State private var draft: Draft?

    var body: some View {
        NavigationStack {
            Form {
                if let result, prefs != nil {
                    Section {
                        Text(result.password).font(.title3.monospaced()).textSelection(.enabled)
                            .frame(maxWidth: .infinity, minHeight: 72, alignment: .center).multilineTextAlignment(.center)
                            .accessibilityIdentifier("generated")
                        StrengthBar(score: result.score, label: result.label)
                    }
                    Section {
                        Button { model.copy(result.password, model.t("gen.\(result.prefs.kind)")) } label: { Label(model.t("ios.copy"), systemImage: "doc.on.doc") }
                        Button { refresh(nil) } label: { Label(model.t("gen.regenerate"), systemImage: "arrow.clockwise") }
                        Button { model.perform { draft = try await model.call("ui.newDraft", ["type": "login", "password": result.password]) } } label: {
                            Label(model.t("gen.useNew"), systemImage: "plus")
                        }
                    }
                    options(result)
                }
            }
            .navigationTitle(model.t("gen.title"))
        }
        .task { if result == nil { refresh(nil) } }
        .sheet(item: $draft) { draft in EditorView(draft: draft) { _ in } }
    }

    @ViewBuilder private func options(_ result: Generated) -> some View {
        let bound = Binding<GeneratorPrefs> { prefs ?? result.prefs } set: { next in
            guard next != prefs else { return }
            prefs = next
            refresh(next)
        }
        let kind = bound.wrappedValue.kind
        Section {
            Picker(model.t("gen.kind"), selection: bound.kind) {
                ForEach(["password", "passphrase", "pin"], id: \.self) { Text(model.t("gen.\($0)")).tag($0) }
            }.pickerStyle(.segmented)
            VStack(alignment: .leading) {
                let text = model.t(kind == "passphrase" ? "gen.words" : "gen.length", ["n": bound.wrappedValue.length])
                Text(text)
                if result.prefs.kind == kind { // the limits belong to the kind of the last answer
                    Slider(value: Binding { Double(bound.wrappedValue.length) } set: { bound.wrappedValue.length = Int($0.rounded()) },
                           in: Double(result.min)...Double(result.max), step: 1)
                        .accessibilityLabel(text)
                }
            }
            if kind != "pin" {
                Toggle(model.t(kind == "passphrase" ? "gen.capitalize" : "gen.uppercase"), isOn: bound.uppercase)
                Toggle(model.t(kind == "passphrase" ? "gen.addDigit" : "gen.digits"), isOn: bound.digits)
            }
            if kind == "password" {
                Toggle(model.t("gen.symbols"), isOn: bound.symbols)
                Toggle(model.t("gen.avoidAmbiguous"), isOn: bound.avoidAmbiguous)
            }
            if kind == "passphrase" {
                Picker(model.t("gen.separator"), selection: bound.separator) {
                    ForEach(separators(bound.wrappedValue.separator), id: \.self) { Text($0 == " " ? "␣" : $0).tag($0) }
                }
            }
        }
    }

    private func separators(_ current: String) -> [String] {
        let usual = ["-", ".", "_", " "]
        return usual.contains(current) ? usual : usual + [current]
    }

    private func refresh(_ next: GeneratorPrefs?) {
        model.perform {
            var args: [String: Any] = [:]
            if let next { args["prefs"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(next)) }
            let fresh: Generated = try await model.call("ui.generate", args)
            guard next == nil || next == prefs else { return } // a newer setting is on its way
            result = fresh
            prefs = fresh.prefs
        }
    }
}
