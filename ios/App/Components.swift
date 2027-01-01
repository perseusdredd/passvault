import SwiftUI

extension Color {
    static let brand = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.48, green: 0.62, blue: 1, alpha: 1) : UIColor(red: 0.16, green: 0.33, blue: 0.85, alpha: 1) })

    static func strength(_ score: Int) -> Color { score <= 1 ? .red : score == 2 ? .orange : .green }
}

struct BrandMark: View {
    var body: some View {
        Image("Logo").resizable().scaledToFit().frame(width: 88, height: 88)
            .clipShape(.rect(cornerRadius: 20)).accessibilityHidden(true)
    }
}

struct Avatar: View {
    @Environment(\.colorScheme) private var scheme
    let initial: String
    let hue: Double
    var size: CGFloat = 36

    var body: some View {
        let dark = scheme == .dark
        Text(initial).font(.system(size: size * 0.45, weight: .bold, design: .rounded))
            .foregroundStyle(Color(hue: hue / 360, saturation: dark ? 0.35 : 0.8, brightness: dark ? 0.95 : 0.42))
            .frame(width: size, height: size)
            .background(Color(hue: hue / 360, saturation: dark ? 0.55 : 0.18, brightness: dark ? 0.36 : 0.94), in: .rect(cornerRadius: size * 0.26))
            .accessibilityHidden(true)
    }
}

/// A password box with a show/hide button.
struct SecretField: View {
    @Environment(AppModel.self) private var model
    let title: String
    @Binding var text: String
    var content: UITextContentType? = .password
    @State private var shown = false

    var body: some View {
        HStack {
            Group {
                if shown { TextField(title, text: $text).fontDesign(.monospaced) } else { SecureField(title, text: $text) }
            }
            .textContentType(content)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            Button { shown.toggle() } label: { Image(systemName: shown ? "eye.slash" : "eye").frame(minWidth: 30, minHeight: 30) }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                .accessibilityLabel(model.t(shown ? "pw.hide" : "pw.show", ["label": title]))
        }
    }
}

/// The main button of a form: shows progress and cannot be tapped twice.
struct ActionButton: View {
    let title: String
    var busy = false
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group { if busy { ProgressView() } else { Text(title).fontWeight(.semibold) } }.frame(maxWidth: .infinity, minHeight: 28)
        }
        .buttonStyle(.borderedProminent)
        .disabled(busy || disabled)
    }
}

/// The same, as a full-width row without the form's card around it.
extension View {
    func bareRow() -> some View { listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }

    func plainInput() -> some View { textInputAutocapitalization(.never).autocorrectionDisabled() }

    func toastOverlay() -> some View { modifier(ToastOverlay()) }
}

struct ErrorText: View {
    let text: String?
    var body: some View {
        if let text, !text.isEmpty {
            Label(text, systemImage: "exclamationmark.circle.fill").font(.footnote).foregroundStyle(.red)
        }
    }
}

private struct ToastOverlay: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let toast = model.toast {
                Text(toast).font(.subheadline.weight(.medium)).multilineTextAlignment(.center)
                    .padding(.horizontal, 18).padding(.vertical, 12)
                    .background(.regularMaterial, in: .rect(cornerRadius: 22))
                    .overlay { RoundedRectangle(cornerRadius: 22).strokeBorder(.separator.opacity(0.5)) }
                    .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
                    .padding(.horizontal, 24).padding(.bottom, 64)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                    .allowsHitTesting(false)
                    .accessibilityHidden(true) // announced in AppModel.show
            }
        }
    }
}

struct StrengthBar: View {
    let score: Int
    let label: String

    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 4) {
                ForEach(1..<5) { step in
                    Capsule().fill(step <= score ? Color.strength(score) : Color(.systemFill)).frame(height: 5)
                }
            }
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
        .animation(.snappy, value: score)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}

/// Loads when shown and after every vault change; keeps the old content while a new one loads.
struct Loader<T, Content: View>: View {
    @Environment(AppModel.self) private var model
    let load: () async throws -> T
    @ViewBuilder let content: (T) -> Content
    @State private var value: T?
    @State private var error: String?

    var body: some View {
        Group {
            if let value { content(value) } else if let error {
                ContentUnavailableView(error, systemImage: "exclamationmark.triangle")
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .task(id: model.revision) {
            do { value = try await load() } catch is CancellationError {} catch { self.error = error.localizedDescription; value = nil }
        }
    }
}

/// A file for the share sheet; `done` runs when the sheet closes, so nothing in plain text stays behind.
struct SharedFile: Identifiable {
    let url: URL
    var id: URL { url }

    init(name: String, data: Data) throws {
        let folder = Self.root.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        url = folder.appending(path: name.isEmpty ? "file" : name)
        try data.write(to: url, options: .completeFileProtection)
    }

    private static let root = FileManager.default.temporaryDirectory.appending(path: "shared")

    static func discardAll() { try? FileManager.default.removeItem(at: root) }

    func discard() { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}

struct ShareSheet: UIViewControllerRepresentable {
    let file: SharedFile
    let close: () -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let sheet = UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in
            file.discard()
            close()
        }
        return sheet
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

extension View {
    func shareSheet(_ file: Binding<SharedFile?>) -> some View {
        sheet(item: file) { shared in
            ShareSheet(file: shared) { file.wrappedValue = nil }
                .presentationDetents([.medium, .large])
                .onDisappear { shared.discard() }
        }
    }
}
