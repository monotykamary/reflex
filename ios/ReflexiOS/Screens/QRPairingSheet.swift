import AVFoundation
import ReflexShared
import SwiftUI

// Native AVCaptureSession QR Pairing Scanner + Manual Tailscale URL / Token fallback.
// Parses Reflex's `https://<tailnet>/connect.html#<code>[.ticket]` format and exchanges
// the one-time code at `/api/pair` for a device-only Keychain bearer token.

public struct QRPairingSheet: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    @State private var manualURL: String = ""
    @State private var manualToken: String = ""
    @State private var pairingStatus: String? = nil
    @State private var pairingError: String? = nil
    @State private var busy = false
    @State private var showManualEntry = false

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                if !showManualEntry {
                    ZStack {
                        QRCameraScannerView { raw in
                            handleScannedCode(raw)
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))

                        // Meniscus viewfinder reticle
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(Tone.working.opacity(0.85), lineWidth: 2.5)
                            .frame(width: 210, height: 210)
                            .shadow(color: Tone.working.opacity(0.5), radius: 12)
                    }
                    .frame(height: 300)
                    .padding(.horizontal, 16)

                    Text("Open Reflex on your Mac → Desktops → Connect Phone, then scan the QR code.")
                        .font(.system(size: 13))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Tailscale HTTPS or LAN URL")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                        TextField("https://mac-studio.tailnet.ts.net", text: $manualURL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .padding(12)
                            .meniscusContentCard(radius: 12)

                        Text("Bearer Token (or paste full QR link above)")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                        SecureField("Optional if pairing URL includes #code", text: $manualToken)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(12)
                            .meniscusContentCard(radius: 12)

                        Button {
                            connectManual()
                        } label: {
                            Text(busy ? "Connecting…" : "Connect Mac")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity)
                                .frame(height: 46)
                                .background(Tone.keyPressedGlow, in: Capsule())
                        }
                        .buttonStyle(Pressable())
                        .disabled(busy || manualURL.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    .padding(16)
                }

                if let pairingStatus {
                    Label(pairingStatus, systemImage: "checkmark.circle.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Tone.done)
                }
                if let pairingError {
                    Text(pairingError)
                        .font(.system(size: 12.5))
                        .foregroundStyle(.red)
                        .padding(.horizontal, 20)
                        .multilineTextAlignment(.center)
                }

                Spacer()

                Button(showManualEntry ? "Scan QR Code Instead" : "Enter Tailscale URL / Token Manually") {
                    withAnimation(Motion.swap) { showManualEntry.toggle() }
                }
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(Tone.working)
                .padding(.bottom, 16)
            }
            .padding(.top, 12)
            .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
            .navigationTitle("Pair Mac")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }

    private func handleScannedCode(_ raw: String) {
        guard !busy else { return }
        guard let parsed = ReflexCoreBridge.parsePairingQR(raw) else {
            pairingError = "Not a Reflex pairing QR code."
            return
        }
        busy = true
        pairingError = nil
        Task {
            let result = await store.pair(baseURL: parsed.baseURL, code: parsed.code)
            busy = false
            switch result {
            case .success:
                MeniscusHaptics.shared.dictationCommit()
                pairingStatus = "Paired with \(parsed.baseURL.host ?? "Mac")!"
                try? await Task.sleep(for: .milliseconds(650))
                dismiss()
            case .failure(let err):
                pairingError = err.localizedDescription
            }
        }
    }

    private func connectManual() {
        let trimmed = manualURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if let parsed = ReflexCoreBridge.parsePairingQR(trimmed) {
            handleScannedCode(trimmed)
            return
        }
        guard let url = URL(string: trimmed) else {
            pairingError = "Enter a valid http:// or https:// URL."
            return
        }
        store.configureServer(url: url, token: manualToken.trimmingCharacters(in: .whitespacesAndNewlines))
        dismiss()
    }
}

// MARK: - Native AVCaptureSession QR Scanner Representable

private struct QRCameraScannerView: UIViewRepresentable {
    var onCode: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    func makeUIView(context: Context) -> CameraPreviewUIView {
        let view = CameraPreviewUIView()
        context.coordinator.start(in: view)
        return view
    }

    func updateUIView(_ uiView: CameraPreviewUIView, context: Context) {}

    static func dismantleUIView(_ uiView: CameraPreviewUIView, coordinator: Coordinator) {
        coordinator.stop()
    }

    final class CameraPreviewUIView: UIView {
        override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate {
        let onCode: (String) -> Void
        private let session = AVCaptureSession()
        private var started = false

        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }

        func start(in view: CameraPreviewUIView) {
            #if targetEnvironment(simulator)
            view.backgroundColor = UIColor(red: 0.08, green: 0.09, blue: 0.12, alpha: 1)
            #else
            guard !started,
                  let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input) else {
                view.backgroundColor = UIColor(red: 0.08, green: 0.09, blue: 0.12, alpha: 1)
                return
            }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            if session.canAddOutput(output) {
                session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                output.metadataObjectTypes = [.qr]
            }
            view.previewLayer.session = session
            view.previewLayer.videoGravity = .resizeAspectFill
            started = true
            DispatchQueue.global(qos: .userInitiated).async { [session] in
                session.startRunning()
            }
            #endif
        }

        func stop() {
            if session.isRunning {
                DispatchQueue.global(qos: .userInitiated).async { [session] in
                    session.stopRunning()
                }
            }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
            if let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
               let str = obj.stringValue {
                onCode(str)
            }
        }
    }
}
