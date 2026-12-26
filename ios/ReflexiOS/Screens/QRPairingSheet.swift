import AVFoundation
import CoreImage
import PhotosUI
import ReflexShared
import SwiftUI
import UIKit

// Native Pairing Onboarding ("Pair your Mac"), AVCaptureSession QR Scanner,
// PhotosPicker QR Image Decoder, and Paste Pairing Link / Manual Tailscale Entry.
// Parses Reflex's `https://<tailnet>/connect.html#<code>[.ticket]` and `/?p=<code>`
// formats and exchanges the one-time code at `/api/pair` for a device-only Keychain bearer token.

// MARK: - CoreImage QR Code Decoder (Photo Library Images & Screenshots)

public enum QRCodeImageDecoder {
    public static func decode(from data: Data) -> String? {
        guard let ciImage = CIImage(data: data) else { return nil }
        return decode(from: ciImage)
    }

    public static func decode(from ciImage: CIImage) -> String? {
        let context = CIContext()
        let options: [String: Any] = [CIDetectorAccuracy: CIDetectorAccuracyHigh]
        guard let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: context, options: options) else {
            return nil
        }
        let features = detector.features(in: ciImage)
        for feature in features {
            if let qr = feature as? CIQRCodeFeature,
               let message = qr.messageString,
               !message.isEmpty {
                return message
            }
        }
        // Retry inverted (dark-on-dark or inverted screenshot QRs)
        if let invert = CIFilter(name: "CIColorInvert") {
            invert.setValue(ciImage, forKey: kCIInputImageKey)
            if let inverted = invert.outputImage {
                for feature in detector.features(in: inverted) {
                    if let qr = feature as? CIQRCodeFeature,
                       let message = qr.messageString,
                       !message.isEmpty {
                        return message
                    }
                }
            }
        }
        return nil
    }
}

struct PairingScreen: View {
    @ObservedObject var store: ReflexMobileStore
    var canCancel = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dismiss) private var dismiss
    @State private var manual = false
    @State private var scanning = false
    @State private var chooseImage = false
    @State private var address = ""
    @State private var token = ""
    @State private var error = ""
    @State private var busy = false
    @State private var item: PhotosPickerItem?

    var body: some View {
        MobileSurface(snapshot: [
            "screen": "pairing", "dark": scheme == .dark, "connected": store.connected,
            "loading": busy, "error": error,
            "pairingActions": ["scan", "image", "paste", "manual"] + (canCancel ? ["cancel"] : []),
        ]) { action in
            guard !busy, action["type"] == "pairing" else { return }
            error = ""
            switch action["id"] {
            case "scan":
                Task {
                    guard AVCaptureDevice.default(for: .video) != nil, await AVCaptureDevice.requestAccess(for: .video) else {
                        error = "Camera unavailable. Open a QR image or paste a pairing link."
                        return
                    }
                    scanning = true
                }
            case "paste": pair(UIPasteboard.general.string ?? "")
            case "image": chooseImage = true
            case "manual": manual = true
            case "cancel": dismiss()
            default: break
            }
        }
        .sheet(isPresented: $scanning) {
            NavigationStack {
                QRCameraScannerView { raw in
                    scanning = false
                    pair(raw)
                }
                .navigationTitle("Scan QR code")
                .toolbar { Button("Cancel") { scanning = false } }
            }
        }
        .photosPicker(isPresented: $chooseImage, selection: $item, matching: .images)
        .onChange(of: item) { _, picked in
            guard let picked else { return }
            item = nil
            Task {
                guard let data = try? await picked.loadTransferable(type: Data.self),
                      let raw = QRCodeImageDecoder.decode(from: data) else {
                    error = "No QR code detected in that image."
                    return
                }
                pair(raw)
            }
        }
        .alert("Connect to a Mac", isPresented: $manual) {
            TextField("Server URL or pairing link", text: $address)
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField("Token", text: $token)
            Button("Connect", action: connect)
            Button("Cancel", role: .cancel) { token = "" }
        }
    }

    private func connect() {
        let value = address.trimmingCharacters(in: .whitespacesAndNewlines)
        defer { token = "" }
        if ReflexCoreBridge.parsePairingQR(value) != nil { pair(value); return }
        guard let url = URL(string: value), ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              url.host?.isEmpty == false, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil else {
            error = "Enter an HTTP or HTTPS server address or a Reflex pairing link."
            return
        }
        store.configureServer(url: url, token: token.trimmingCharacters(in: .whitespacesAndNewlines))
        if canCancel { dismiss() }
    }

    private func pair(_ raw: String) {
        guard !busy else { return }
        guard let parsed = ReflexCoreBridge.parsePairingQR(raw.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            error = "Not a Reflex pairing link."
            return
        }
        busy = true
        Task {
            defer { busy = false }
            switch await store.pair(baseURL: parsed.baseURL, code: parsed.code) {
            case .success:
                MeniscusHaptics.shared.dictationCommit()
                if canCancel { dismiss() }
            case .failure(let failure): error = failure.localizedDescription
            }
        }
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
