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

public enum QRPairingMode: Equatable, Sendable {
    case camera
    case pasteLink
}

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

// MARK: - Rich Native "Pair your Mac" Onboarding View (Real Unpaired Users)

public struct PairingOnboardingView: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce

    @State private var activeSheetMode: QRPairingMode? = nil
    @State private var selectedPhotoItem: PhotosPickerItem? = nil
    @State private var busy = false
    @State private var statusText: String? = nil
    @State private var errorText: String? = nil

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        ZStack {
            MeniscusPalette.canvasBg(scheme).ignoresSafeArea()

            // Subtle ambient radial halo behind viewfinder
            RadialGradient(
                colors: [
                    Tone.working.opacity(scheme == .dark ? 0.14 : 0.08),
                    Color.clear,
                ],
                center: UnitPoint(x: 0.5, y: 0.24),
                startRadius: 16,
                endRadius: 320
            )
            .ignoresSafeArea()

            ScrollView(showsIndicators: false) {
                VStack(spacing: 0) {
                    Spacer(minLength: 28)

                    // Animated Meniscus Viewfinder Ring + Official Reflex Logo
                    PairingViewfinderArt(reduceMotion: reduce)
                        .frame(height: 236)
                        .padding(.bottom, 12)

                    Text("Pair your Mac")
                        .font(.system(size: 32, weight: .bold, design: .rounded))
                        .tracking(-0.7)
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.center)

                    Text("Connect both devices to Tailscale. On your Mac, open Reflex and choose Desktops → Connect Phone.")
                        .font(.system(size: 15.5, weight: .regular))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .lineSpacing(4)
                        .padding(.top, 10)
                        .padding(.horizontal, 12)

                    // Tailscale Quick Steps Pill
                    HStack(spacing: 8) {
                        Image(systemName: "lock.shield.fill")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Tone.remote)
                        Text("End-to-end over your private Tailscale tailnet")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(Color.primary.opacity(scheme == .dark ? 0.06 : 0.045), in: Capsule())
                    .overlay(
                        Capsule()
                            .strokeBorder(Color.primary.opacity(scheme == .dark ? 0.10 : 0.07), lineWidth: 0.5)
                    )
                    .padding(.top, 18)

                    // Live pairing feedback
                    if busy {
                        HStack(spacing: 10) {
                            ProgressView()
                                .controlSize(.small)
                            Text(statusText ?? "Pairing with your Mac…")
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.top, 18)
                    } else if let statusText {
                        Label(statusText, systemImage: "checkmark.circle.fill")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(Tone.done)
                            .padding(.top, 18)
                    }

                    if let errorText {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.system(size: 13))
                                .foregroundStyle(Tone.blocked)
                            Text(errorText)
                                .font(.system(size: 13))
                                .foregroundStyle(.primary)
                                .multilineTextAlignment(.leading)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Tone.blocked.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(Tone.blocked.opacity(0.32), lineWidth: 0.7)
                        )
                        .padding(.top, 16)
                    }

                    // Primary & Secondary Pairing Actions
                    VStack(spacing: 12) {
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            errorText = nil
                            activeSheetMode = .camera
                        } label: {
                            HStack(spacing: 9) {
                                Image(systemName: "qrcode.viewfinder")
                                    .font(.system(size: 16, weight: .semibold))
                                Text("Scan QR Code")
                                    .font(.system(size: 16, weight: .semibold))
                            }
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 52)
                            .background(Tone.keyPressedGlow, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
                            .shadow(color: Tone.keyPressedGlow.opacity(scheme == .dark ? 0.35 : 0.22), radius: 12, y: 4)
                        }
                        .buttonStyle(Pressable())
                        .disabled(busy)

                        PhotosPicker(selection: $selectedPhotoItem, matching: .images, photoLibrary: .shared()) {
                            HStack(spacing: 9) {
                                Image(systemName: "photo.on.rectangle.angled")
                                    .font(.system(size: 15.5, weight: .semibold))
                                Text("Open QR Image")
                                    .font(.system(size: 15.5, weight: .semibold))
                            }
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 50)
                            .meniscusContentCard(radius: 15)
                        }
                        .buttonStyle(Pressable())
                        .disabled(busy)

                        Button {
                            MeniscusHaptics.shared.keyTap()
                            errorText = nil
                            activeSheetMode = .pasteLink
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "link")
                                    .font(.system(size: 14, weight: .semibold))
                                Text("Paste Pairing Link")
                                    .font(.system(size: 15.5, weight: .semibold))
                            }
                            .foregroundStyle(Tone.working)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                        }
                        .buttonStyle(Pressable())
                        .disabled(busy)
                    }
                    .padding(.top, 30)

                    Spacer(minLength: 28)
                }
                .frame(maxWidth: 420)
                .padding(.horizontal, 26)
                .frame(maxWidth: .infinity)
            }
        }
        .sheet(item: $activeSheetMode) { mode in
            QRPairingSheet(store: store, initialMode: mode)
        }
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            decodePickedPhoto(item)
        }
    }

    private func decodePickedPhoto(_ item: PhotosPickerItem) {
        busy = true
        errorText = nil
        statusText = "Reading QR code from image…"
        Task {
            defer { selectedPhotoItem = nil }
            guard let data = try? await item.loadTransferable(type: Data.self),
                  let raw = QRCodeImageDecoder.decode(from: data) else {
                busy = false
                statusText = nil
                errorText = "No QR code found in that image. Screenshot the Connect Phone QR on your Mac and try again."
                return
            }
            guard let parsed = ReflexCoreBridge.parsePairingQR(raw) else {
                busy = false
                statusText = nil
                errorText = "That QR code isn't a Reflex pairing link."
                return
            }
            statusText = "Connecting to \(parsed.baseURL.host ?? "Mac")…"
            let result = await store.pair(baseURL: parsed.baseURL, code: parsed.code)
            busy = false
            switch result {
            case .success:
                MeniscusHaptics.shared.dictationCommit()
                statusText = "Paired with \(parsed.baseURL.host ?? "Mac")!"
            case .failure(let err):
                statusText = nil
                errorText = err.localizedDescription
            }
        }
    }
}

extension QRPairingMode: Identifiable {
    public var id: String {
        switch self {
        case .camera: return "camera"
        case .pasteLink: return "pasteLink"
        }
    }
}

// MARK: - Animated Viewfinder Ring Around Reflex Logo

private struct PairingViewfinderArt: View {
    var reduceMotion: Bool
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { ctx in
            let phase = reduceMotion ? 0.35 : Loop.phase(ctx.date, period: 3.4)
            let ringPulse = reduceMotion ? 1.0 : (0.97 + 0.03 * sin(phase * 2 * .pi))
            let scanY = reduceMotion ? 0.0 : (-68.0 + 136.0 * (0.5 - 0.5 * cos(phase * 2 * .pi)))

            ZStack {
                // Soft concentric pulse rings
                Circle()
                    .strokeBorder(
                        Tone.working.opacity(scheme == .dark ? 0.16 : 0.14),
                        lineWidth: 1
                    )
                    .frame(width: 214, height: 214)
                    .scaleEffect(ringPulse)

                Circle()
                    .strokeBorder(
                        Tone.working.opacity(scheme == .dark ? 0.24 : 0.20),
                        lineWidth: 1
                    )
                    .frame(width: 170, height: 170)
                    .scaleEffect(1.0 / ringPulse)

                // Rounded viewfinder square with corner reticles
                ZStack {
                    RoundedRectangle(cornerRadius: 28, style: .continuous)
                        .fill(
                            scheme == .dark
                                ? Color.white.opacity(0.03)
                                : Color.black.opacity(0.025)
                        )

                    ViewfinderCornerBrackets(cornerLength: 28, cornerRadius: 26)
                        .stroke(
                            Tone.working.opacity(0.82),
                            style: StrokeStyle(lineWidth: 2.8, lineCap: .round)
                        )

                    // Subtle laser sweep line
                    Rectangle()
                        .fill(
                            LinearGradient(
                                colors: [.clear, Tone.working.opacity(0.55), .clear],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                        .frame(width: 150, height: 2)
                        .blur(radius: 1.2)
                        .offset(y: scanY)
                }
                .frame(width: 178, height: 178)
                .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))

                // Official Reflex Mark centered inside viewfinder
                ReflexBrandMark(size: 82)
                    .shadow(color: Color.black.opacity(scheme == .dark ? 0.48 : 0.18), radius: 18, y: 8)
            }
        }
    }
}

private struct ViewfinderCornerBrackets: Shape {
    var cornerLength: CGFloat
    var cornerRadius: CGFloat

    func path(in rect: CGRect) -> Path {
        var p = Path()
        let r = min(cornerRadius, min(rect.width, rect.height) / 3)
        let l = max(cornerLength, r + 6)
        let minX = rect.minX + 1.5
        let maxX = rect.maxX - 1.5
        let minY = rect.minY + 1.5
        let maxY = rect.maxY - 1.5

        // Top-left
        p.move(to: CGPoint(x: minX, y: minY + l))
        p.addLine(to: CGPoint(x: minX, y: minY + r))
        p.addQuadCurve(to: CGPoint(x: minX + r, y: minY), control: CGPoint(x: minX, y: minY))
        p.addLine(to: CGPoint(x: minX + l, y: minY))

        // Top-right
        p.move(to: CGPoint(x: maxX - l, y: minY))
        p.addLine(to: CGPoint(x: maxX - r, y: minY))
        p.addQuadCurve(to: CGPoint(x: maxX, y: minY + r), control: CGPoint(x: maxX, y: minY))
        p.addLine(to: CGPoint(x: maxX, y: minY + l))

        // Bottom-right
        p.move(to: CGPoint(x: maxX, y: maxY - l))
        p.addLine(to: CGPoint(x: maxX, y: maxY - r))
        p.addQuadCurve(to: CGPoint(x: maxX - r, y: maxY), control: CGPoint(x: maxX, y: maxY))
        p.addLine(to: CGPoint(x: maxX - l, y: maxY))

        // Bottom-left
        p.move(to: CGPoint(x: minX + l, y: maxY))
        p.addLine(to: CGPoint(x: minX + r, y: maxY))
        p.addQuadCurve(to: CGPoint(x: minX, y: maxY - r), control: CGPoint(x: minX, y: maxY))
        p.addLine(to: CGPoint(x: minX, y: maxY - l))

        return p
    }
}

// MARK: - QR Pairing Sheet (Camera Scanner, Photo Picker, Paste Link / Manual)

public struct QRPairingSheet: View {
    @ObservedObject public var store: ReflexMobileStore
    public var initialMode: QRPairingMode
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    @State private var manualURL: String = ""
    @State private var manualToken: String = ""
    @State private var pairingStatus: String? = nil
    @State private var pairingError: String? = nil
    @State private var busy = false
    @State private var showManualEntry: Bool
    @State private var selectedPhotoItem: PhotosPickerItem? = nil

    public init(store: ReflexMobileStore, initialMode: QRPairingMode = .camera) {
        self.store = store
        self.initialMode = initialMode
        _showManualEntry = State(initialValue: initialMode == .pasteLink)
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
                        .font(.system(size: 13.5))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)

                    PhotosPicker(selection: $selectedPhotoItem, matching: .images, photoLibrary: .shared()) {
                        Label("Open QR Image from Photos", systemImage: "photo.on.rectangle.angled")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                            .meniscusContentCard(radius: 13)
                    }
                    .buttonStyle(Pressable())
                    .padding(.horizontal, 16)
                    .disabled(busy)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Text("Pairing Link or Tailscale URL")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button {
                                if let pasted = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
                                   !pasted.isEmpty {
                                    manualURL = pasted
                                    pairingError = nil
                                }
                            } label: {
                                Label("Paste", systemImage: "doc.on.clipboard")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(Tone.working)
                            }
                            .buttonStyle(.plain)
                        }

                        TextField("https://mac.tailnet.ts.net/connect.html#…", text: $manualURL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .padding(12)
                            .meniscusContentCard(radius: 12)

                        Text("Bearer Token (optional if link includes #code)")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                        SecureField("Optional bearer token", text: $manualToken)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(12)
                            .meniscusContentCard(radius: 12)

                        Button {
                            connectManual()
                        } label: {
                            HStack(spacing: 8) {
                                if busy {
                                    ProgressView().tint(.white).controlSize(.small)
                                }
                                Text(busy ? "Connecting…" : "Continue")
                                    .font(.system(size: 15.5, weight: .semibold))
                            }
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 48)
                            .background(Tone.keyPressedGlow, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(Pressable())
                        .disabled(busy || manualURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    .padding(16)
                }

                if let pairingStatus {
                    Label(pairingStatus, systemImage: "checkmark.circle.fill")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(Tone.done)
                }
                if let pairingError {
                    Text(pairingError)
                        .font(.system(size: 13))
                        .foregroundStyle(.red)
                        .padding(.horizontal, 20)
                        .multilineTextAlignment(.center)
                }

                Spacer()

                Button(showManualEntry ? "Scan QR Code Instead" : "Paste Pairing Link Manually") {
                    withAnimation(Motion.swap) {
                        pairingError = nil
                        showManualEntry.toggle()
                    }
                }
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Tone.working)
                .padding(.bottom, 16)
            }
            .padding(.top, 12)
            .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
            .navigationTitle(showManualEntry ? "Paste Pairing Link" : "Scan QR Code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .onChange(of: selectedPhotoItem) { _, item in
                guard let item else { return }
                Task {
                    defer { selectedPhotoItem = nil }
                    guard let data = try? await item.loadTransferable(type: Data.self),
                          let raw = QRCodeImageDecoder.decode(from: data) else {
                        pairingError = "No QR code detected in that image."
                        return
                    }
                    handleScannedCode(raw)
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
        if ReflexCoreBridge.parsePairingQR(trimmed) != nil {
            handleScannedCode(trimmed)
            return
        }
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(), (scheme == "http" || scheme == "https"),
              let host = url.host, !host.isEmpty else {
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
