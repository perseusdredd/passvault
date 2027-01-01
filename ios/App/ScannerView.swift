import AVFoundation
import SwiftUI

/// Camera for the 2FA code a website shows.
struct ScannerView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let found: (String) -> Void
    @State private var allowed: Bool?

    var body: some View {
        NavigationStack {
            Group {
                if allowed == true {
                    Camera { text in
                        dismiss()
                        found(text)
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .overlay {
                        RoundedRectangle(cornerRadius: 24).strokeBorder(.white.opacity(0.9), lineWidth: 3).frame(width: 240, height: 240).accessibilityHidden(true)
                    }
                    .overlay(alignment: .bottom) {
                        Text(model.t("ios.scanHint")).multilineTextAlignment(.center).padding().background(.regularMaterial, in: .rect(cornerRadius: 16)).padding(24)
                    }
                } else if allowed == false {
                    ContentUnavailableView(model.t("ios.scanDenied"), systemImage: "camera")
                }
            }
            .navigationTitle(model.t("ios.scanTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(model.t("common.cancel")) { dismiss() } } }
        }
        .task {
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            allowed = granted && AVCaptureDevice.default(for: .video) != nil
        }
    }
}

private struct Camera: UIViewControllerRepresentable {
    let found: (String) -> Void
    func makeUIViewController(context: Context) -> CameraController { CameraController(found) }
    func updateUIViewController(_ controller: CameraController, context: Context) {}
}

private final class CameraController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "camera") // starting and stopping the camera blocks
    private lazy var preview = AVCaptureVideoPreviewLayer(session: session)
    private var found: ((String) -> Void)?

    init(_ found: @escaping (String) -> Void) {
        self.found = found
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let output = AVCaptureMetadataOutput()
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
              session.canAddInput(input), session.canAddOutput(output) else { return }
        session.addInput(input)
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        queue.async { [session] in session.startRunning() }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        queue.async { [session] in session.stopRunning() }
    }

    nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard let text = objects.lazy.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first else { return }
        MainActor.assumeIsolated { // the delegate queue is .main
            found?(text)
            found = nil // once
        }
    }
}
