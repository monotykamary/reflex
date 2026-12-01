import AppKit
import CoreImage
import CoreMedia
import CoreMediaIO
import CoreVideo
import Foundation
import ImageIO
import SystemExtensions
import VideoToolbox
import os.log

// Reflex Camera Host Integration:
//   1. CameraExtensionManager — activates/replaces dev.reflex.app.camera via OSSystemExtensionManager
//      and queries CoreMediaIO live for the "Reflex Camera" virtual webcam device.
//   2. CMIOSinkFeeder — discovers Reflex Camera's CMIO sink stream, composites incoming
//      frames into an IOSurface-backed 1280x720 BGRA CVPixelBuffer (aspect-fit on matte #141418),
//      and enqueues CMSampleBuffers into the sink stream's CMSimpleQueue.
//   3. CameraSinkBridge — connects to local reflexd (/ws/cam?role=sink), decodes incoming
//      Annex-B H.264 (hardware VideoToolbox) or JPEG fallback frames, and feeds CMIOSinkFeeder.

private let camLog = Logger(subsystem: "dev.reflex.app", category: "camera")

enum ReflexCameraConstants {
    static let extensionBundleID = "dev.reflex.app.camera"
    static let legacyDeviceUID = "dev.reflex.app.camera.device"
    static let deviceName = "Reflex Camera"
    static let width = 1280
    static let height = 720
    static let fps: Int32 = 30
    static let pixelFormat: OSType = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
}

// MARK: - CoreMediaIO Discovery Helpers

enum CMIOCameraDiscovery {
    nonisolated static func findDeviceID() -> CMIODeviceID? {
        var addr = CMIOObjectPropertyAddress(
            mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyDevices),
            mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
            mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain)
        )
        var dataSize: UInt32 = 0
        guard CMIOObjectGetPropertyDataSize(CMIOObjectID(kCMIOObjectSystemObject), &addr, 0, nil, &dataSize) == noErr,
              dataSize > 0 else { return nil }
        let count = Int(dataSize) / MemoryLayout<CMIODeviceID>.size
        var devices = [CMIODeviceID](repeating: 0, count: count)
        var dataUsed: UInt32 = 0
        guard CMIOObjectGetPropertyData(
            CMIOObjectID(kCMIOObjectSystemObject), &addr, 0, nil, dataSize, &dataUsed, &devices
        ) == noErr else { return nil }

        for dev in devices {
            if let uid = stringProperty(dev, selector: CMIOObjectPropertySelector(kCMIODevicePropertyDeviceUID)),
               uid == ReflexCameraConstants.legacyDeviceUID {
                return dev
            }
            if let name = stringProperty(dev, selector: CMIOObjectPropertySelector(kCMIOObjectPropertyName)),
               name == ReflexCameraConstants.deviceName {
                return dev
            }
        }
        return nil
    }

    nonisolated static func isPresent() -> Bool {
        findDeviceID() != nil
    }

    nonisolated static func findSinkStreamID(deviceID: CMIODeviceID) -> CMIOStreamID? {
        var addr = CMIOObjectPropertyAddress(
            mSelector: CMIOObjectPropertySelector(kCMIODevicePropertyStreams),
            mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
            mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain)
        )
        var dataSize: UInt32 = 0
        guard CMIOObjectGetPropertyDataSize(deviceID, &addr, 0, nil, &dataSize) == noErr,
              dataSize > 0 else { return nil }
        let count = Int(dataSize) / MemoryLayout<CMIOStreamID>.size
        var streams = [CMIOStreamID](repeating: 0, count: count)
        var dataUsed: UInt32 = 0
        guard CMIOObjectGetPropertyData(deviceID, &addr, 0, nil, dataSize, &dataUsed, &streams) == noErr else {
            return nil
        }
        for streamID in streams {
            var dirAddr = CMIOObjectPropertyAddress(
                mSelector: CMIOObjectPropertySelector(kCMIOStreamPropertyDirection),
                mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
                mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain)
            )
            var dir: UInt32 = 1
            var used: UInt32 = 0
            let status = CMIOObjectGetPropertyData(
                streamID, &dirAddr, 0, nil, UInt32(MemoryLayout<UInt32>.size), &used, &dir
            )
            // kCMIOStreamPropertyDirection: 0 = output/sink stream (host writes into virtual camera)
            if status == noErr && dir == 0 {
                return streamID
            }
        }
        return nil
    }

    nonisolated private static func stringProperty(_ obj: CMIOObjectID, selector: CMIOObjectPropertySelector) -> String? {
        var addr = CMIOObjectPropertyAddress(
            mSelector: selector,
            mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
            mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain)
        )
        var cfStr: Unmanaged<CFString>?
        var used: UInt32 = 0
        let status = CMIOObjectGetPropertyData(
            obj, &addr, 0, nil, UInt32(MemoryLayout<Unmanaged<CFString>?>.size), &used, &cfStr
        )
        guard status == noErr else { return nil }
        return cfStr?.takeRetainedValue() as String?
    }
}

// MARK: - System Extension Activation Manager

@MainActor
final class CameraExtensionManager: NSObject, ObservableObject, OSSystemExtensionRequestDelegate {
    static let shared = CameraExtensionManager()

    @Published private(set) var activating = false
    @Published private(set) var pendingApproval = false
    @Published private(set) var needsRelaunch = false
    @Published private(set) var lastError: String?

    /// True once sysextd confirms dev.reflex.app.camera is active & enabled.
    private var sysextdEnabled = false
    /// Gates all in-process CoreMediaIO queries. macOS CoreMediaIO caches DAL
    /// plugins per-process and tears them down permanently when an extension is
    /// replaced in-flight (`no plugin for:`), so we MUST NOT touch CoreMediaIO
    /// until sysextd finishes probing and any pending silent upgrade.
    private var canQueryCMIO = false
    private var activePropertiesReq: OSSystemExtensionRequest?
    private var activeActivationReq: OSSystemExtensionRequest?
    private var allowUpgradeOnProbe = false
    private var lastProbeAt: Date = .distantPast
    private var approvalPoll: Timer?
    private var settleTask: Task<Void, Never>?

    var extensionBundled: Bool {
        FileManager.default.fileExists(atPath: bundledExtensionURL.path)
    }

    private var bundledExtensionURL: URL {
        Bundle.main.bundleURL
            .appendingPathComponent("Contents/Library/SystemExtensions/\(ReflexCameraConstants.extensionBundleID).systemextension")
    }

    /// Reads CFBundleVersion from the bundled ReflexCamera.systemextension itself
    /// (independent of Reflex.app's build number so routine app updates do not
    /// needlessly replace the camera extension and disrupt open browsers/Meet).
    private var bundledExtensionVersion: String {
        let plistURL = bundledExtensionURL.appendingPathComponent("Contents/Info.plist")
        if let dict = NSDictionary(contentsOf: plistURL),
           let ver = dict["CFBundleVersion"] as? String, !ver.isEmpty {
            return ver
        }
        return Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""
    }

    /// Returns true when Reflex Camera is live in CoreMediaIO.
    /// Deliberately avoids initializing CoreMediaIO until sysextd confirms the
    /// extension is enabled and up to date (prevents macOS CMIO DAL stale teardown).
    func isDeviceReady() -> Bool {
        guard canQueryCMIO else {
            // If the user toggled Reflex Camera on directly in System Settings,
            // discover it via sysextd without initializing CoreMediaIO prematurely.
            if extensionBundled && !activating && activePropertiesReq == nil && Date().timeIntervalSince(lastProbeAt) >= 4.0 {
                probeProperties(allowUpgrade: false)
            }
            return false
        }
        let present = CMIOCameraDiscovery.isPresent()
        if present && needsRelaunch {
            needsRelaunch = false
        }
        return present
    }

    /// Probes sysextd without initializing CoreMediaIO and silently upgrades an
    /// already-approved Reflex Camera extension whenever Reflex.app updates.
    func start() {
        guard extensionBundled else {
            canQueryCMIO = true
            return
        }
        probeProperties(allowUpgrade: true)
    }

    private func probeProperties(allowUpgrade: Bool) {
        guard activePropertiesReq == nil else { return }
        lastProbeAt = Date()
        allowUpgradeOnProbe = allowUpgrade
        let req = OSSystemExtensionRequest.propertiesRequest(
            forExtensionWithIdentifier: ReflexCameraConstants.extensionBundleID,
            queue: .main
        )
        req.delegate = self
        activePropertiesReq = req
        OSSystemExtensionManager.shared.submitRequest(req)
    }

    func activate() {
        guard !activating else { return }
        if needsRelaunch {
            relaunchApp()
            return
        }
        if !extensionBundled {
            lastError = "Camera extension isn't bundled in this build."
            Onboarding.shared.refresh()
            return
        }
        lastError = nil
        activating = true
        pendingApproval = false
        needsRelaunch = false
        let req = OSSystemExtensionRequest.activationRequest(
            forExtensionWithIdentifier: ReflexCameraConstants.extensionBundleID,
            queue: .main
        )
        req.delegate = self
        activeActivationReq = req
        OSSystemExtensionManager.shared.submitRequest(req)
        Onboarding.shared.refresh()
    }

    /// Relaunches Reflex.app cleanly (herdr-core agents stay untouched) if macOS's
    /// in-process CoreMediaIO DAL tore down the plugin after an extension swap.
    func relaunchApp() {
        let bundlePath = Bundle.main.bundlePath
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", #"sleep 0.5; /usr/bin/open -n "$1""#, "_", bundlePath]
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try? p.run()
        NSApp.terminate(nil)
    }

    func openCameraExtensionSettings() {
        // macOS 15/26: General -> Login Items & Extensions -> Camera Extensions
        for raw in [
            "x-apple.systempreferences:com.apple.LoginItems-Settings.extension?ExtensionItems",
            "x-apple.systempreferences:com.apple.preference.security?Privacy",
        ] {
            if let url = URL(string: raw), NSWorkspace.shared.open(url) { return }
        }
    }

    private func startApprovalPoll() {
        guard approvalPoll == nil else { return }
        approvalPoll = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.pendingApproval else { return }
                self.probeProperties(allowUpgrade: false)
            }
        }
    }

    private func stopApprovalPoll() {
        approvalPoll?.invalidate()
        approvalPoll = nil
    }

    private func unlockCMIOAndVerify(initialDelayMs: Int) {
        settleTask?.cancel()
        settleTask = Task { [weak self] in
            if initialDelayMs > 0 {
                try? await Task.sleep(for: .milliseconds(initialDelayMs))
            }
            guard !Task.isCancelled, let self else { return }
            self.canQueryCMIO = true
            // Poll briefly while CoreMediaIO connects to the newly launched extension.
            for attempt in 0..<8 {
                if CMIOCameraDiscovery.isPresent() {
                    self.needsRelaunch = false
                    self.lastError = nil
                    Onboarding.shared.refresh()
                    CameraSinkBridge.shared.reportStatus()
                    return
                }
                if attempt < 7 {
                    try? await Task.sleep(for: .milliseconds(350))
                    guard !Task.isCancelled else { return }
                }
            }
            // sysextd reports the extension active & enabled, but this process's
            // CoreMediaIO DAL is stale and couldn't bind to it — offer one-click Relaunch.
            if self.sysextdEnabled && !CMIOCameraDiscovery.isPresent() {
                self.needsRelaunch = true
                camLog.warning("Reflex Camera is enabled in sysextd but missing from in-process CoreMediaIO DAL; relaunch needed")
            }
            Onboarding.shared.refresh()
            CameraSinkBridge.shared.reportStatus()
        }
    }

    nonisolated func request(
        _ request: OSSystemExtensionRequest,
        foundProperties properties: [OSSystemExtensionProperties]
    ) {
        let active = properties.first(where: { $0.isEnabled && !$0.isUninstalling })
        let activeVer = active?.bundleVersion
        let awaiting = properties.contains(where: { $0.isAwaitingUserApproval && !$0.isUninstalling })
        Task { @MainActor in
            if self.activePropertiesReq === request {
                self.activePropertiesReq = nil
            }
            let allowUpgrade = self.allowUpgradeOnProbe
            self.allowUpgradeOnProbe = false
            let curVer = self.bundledExtensionVersion

            if let activeVer {
                self.sysextdEnabled = true
                self.pendingApproval = false
                self.stopApprovalPoll()
                if allowUpgrade && !curVer.isEmpty && activeVer != curVer {
                    // Upgrade BEFORE ever touching CoreMediaIO in this process!
                    camLog.info("Upgrading Reflex Camera extension from build \(activeVer) to \(curVer) prior to CMIO init")
                    self.activate()
                    return
                }
                if !curVer.isEmpty {
                    UserDefaults.standard.set(curVer, forKey: "reflexCameraExtVersion")
                }
                self.unlockCMIOAndVerify(initialDelayMs: self.canQueryCMIO ? 0 : 150)
            } else {
                self.sysextdEnabled = false
                self.needsRelaunch = false
                self.pendingApproval = awaiting
                if awaiting {
                    self.startApprovalPoll()
                } else {
                    self.stopApprovalPoll()
                }
                Onboarding.shared.refresh()
                CameraSinkBridge.shared.reportStatus()
            }
        }
    }

    nonisolated func request(
        _ request: OSSystemExtensionRequest,
        actionForReplacingExtension existing: OSSystemExtensionProperties,
        withExtension ext: OSSystemExtensionProperties
    ) -> OSSystemExtensionRequest.ReplacementAction {
        .replace
    }

    nonisolated func requestNeedsUserApproval(_ request: OSSystemExtensionRequest) {
        Task { @MainActor in
            self.activating = false
            self.pendingApproval = true
            self.lastError = nil
            Onboarding.shared.refresh()
            self.openCameraExtensionSettings()
            self.startApprovalPoll()
        }
    }

    nonisolated func request(_ request: OSSystemExtensionRequest, didFinishWithResult result: OSSystemExtensionRequest.Result) {
        Task { @MainActor in
            if self.activeActivationReq === request {
                self.activeActivationReq = nil
            }
            self.activating = false
            self.pendingApproval = false
            self.lastError = nil
            self.sysextdEnabled = true
            self.stopApprovalPoll()
            let extVer = self.bundledExtensionVersion
            if !extVer.isEmpty {
                UserDefaults.standard.set(extVer, forKey: "reflexCameraExtVersion")
            }
            // Wait for sysextd to finish launching the new ReflexCamera XPC service
            // BEFORE this process initializes CoreMediaIO for the first time.
            self.unlockCMIOAndVerify(initialDelayMs: 900)
        }
    }

    nonisolated func request(_ request: OSSystemExtensionRequest, didFailWithError error: Error) {
        let nsErr = error as NSError
        let msg: String
        switch nsErr.code {
        case OSSystemExtensionError.unsupportedParentBundleLocation.rawValue:
            msg = "Move Reflex.app to /Applications to enable Reflex Camera."
        case OSSystemExtensionError.missingEntitlement.rawValue:
            msg = "This Reflex build isn't signed with System Extension entitlements."
        case OSSystemExtensionError.extensionNotFound.rawValue:
            msg = "Camera extension not found in Reflex.app."
        case OSSystemExtensionError.requestCanceled.rawValue:
            msg = "Activation canceled."
        default:
            msg = error.localizedDescription
        }
        Task { @MainActor in
            if self.activePropertiesReq === request {
                self.activePropertiesReq = nil
                self.allowUpgradeOnProbe = false
                // Graceful fallback for dev/unentitled builds: allow CMIO discovery directly.
                self.canQueryCMIO = true
                Onboarding.shared.refresh()
                CameraSinkBridge.shared.reportStatus()
                return
            }
            if self.activeActivationReq === request {
                self.activeActivationReq = nil
            }
            camLog.error("System extension activation failed (\(nsErr.code)): \(msg)")
            self.activating = false
            self.pendingApproval = false
            self.lastError = msg
            Onboarding.shared.refresh()
        }
    }
}

// MARK: - CoreMediaIO Sink Stream Feeder + Aspect-Fit Compositor

private func sinkQueueAltered(_ streamID: CMIOStreamID, _ token: UnsafeMutableRawPointer?, _ refCon: UnsafeMutableRawPointer?) {
    // Required non-nil callback for CMIOStreamCopyBufferQueue; Reflex Camera drains asynchronously.
}

private final class CMIOSinkFeeder: @unchecked Sendable {
    private var deviceID: CMIODeviceID = 0
    private var sinkStreamID: CMIOStreamID = 0
    private var bufferQueue: CMSimpleQueue?
    private var pixelBufferPool: CVPixelBufferPool?
    private var formatDesc: CMVideoFormatDescription?
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let bgColor = CIColor(red: 20.0 / 255.0, green: 20.0 / 255.0, blue: 24.0 / 255.0, alpha: 1.0)
    private var started = false

    func ensureStarted() -> Bool {
        if started, bufferQueue != nil { return true }
        stop()

        guard let devID = CMIOCameraDiscovery.findDeviceID(),
              let streamID = CMIOCameraDiscovery.findSinkStreamID(deviceID: devID) else {
            return false
        }

        var unmanagedQueue: Unmanaged<CMSimpleQueue>?
        let qStatus = CMIOStreamCopyBufferQueue(streamID, sinkQueueAltered, nil, &unmanagedQueue)
        guard qStatus == noErr, let queue = unmanagedQueue?.takeRetainedValue() else {
            camLog.error("CMIOStreamCopyBufferQueue failed: \(qStatus)")
            return false
        }

        let startStatus = CMIODeviceStartStream(devID, streamID)
        guard startStatus == noErr else {
            camLog.error("CMIODeviceStartStream failed: \(startStatus)")
            return false
        }

        if pixelBufferPool == nil {
            let pbAttrs: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: ReflexCameraConstants.pixelFormat,
                kCVPixelBufferWidthKey: ReflexCameraConstants.width,
                kCVPixelBufferHeightKey: ReflexCameraConstants.height,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
            ]
            var pool: CVPixelBufferPool?
            CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, pbAttrs as CFDictionary, &pool)
            pixelBufferPool = pool
        }
        if formatDesc == nil {
            var desc: CMVideoFormatDescription?
            CMVideoFormatDescriptionCreate(
                allocator: kCFAllocatorDefault,
                codecType: ReflexCameraConstants.pixelFormat,
                width: Int32(ReflexCameraConstants.width),
                height: Int32(ReflexCameraConstants.height),
                extensions: nil,
                formatDescriptionOut: &desc
            )
            formatDesc = desc
        }

        deviceID = devID
        sinkStreamID = streamID
        bufferQueue = queue
        started = true
        camLog.info("Started Reflex Camera CMIO sink stream")
        return true
    }

    func stop() {
        if started && deviceID != 0 && sinkStreamID != 0 {
            CMIODeviceStopStream(deviceID, sinkStreamID)
            camLog.info("Stopped Reflex Camera CMIO sink stream")
        }
        started = false
        bufferQueue = nil
        deviceID = 0
        sinkStreamID = 0
    }

    func enqueue(pixelBuffer sourcePB: CVPixelBuffer) {
        guard ensureStarted(), let queue = bufferQueue else { return }
        if CMSimpleQueueGetCount(queue) >= CMSimpleQueueGetCapacity(queue) { return }

        let srcW = CVPixelBufferGetWidth(sourcePB)
        let srcH = CVPixelBufferGetHeight(sourcePB)
        let srcFmt = CVPixelBufferGetPixelFormatType(sourcePB)

        let outPB: CVPixelBuffer
        if srcW == ReflexCameraConstants.width && srcH == ReflexCameraConstants.height && srcFmt == ReflexCameraConstants.pixelFormat {
            outPB = sourcePB
        } else {
            guard let composed = composeAspectFit(CIImage(cvPixelBuffer: sourcePB)) else { return }
            outPB = composed
        }
        enqueueReadyBuffer(outPB, into: queue)
    }

    func enqueue(cgImage: CGImage) {
        guard ensureStarted(), let queue = bufferQueue else { return }
        if CMSimpleQueueGetCount(queue) >= CMSimpleQueueGetCapacity(queue) { return }
        guard let composed = composeAspectFit(CIImage(cgImage: cgImage)) else { return }
        enqueueReadyBuffer(composed, into: queue)
    }

    private func composeAspectFit(_ image: CIImage) -> CVPixelBuffer? {
        guard let pool = pixelBufferPool else { return nil }
        var outPB: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &outPB) == kCVReturnSuccess,
              let pb = outPB else { return nil }

        let targetW = CGFloat(ReflexCameraConstants.width)
        let targetH = CGFloat(ReflexCameraConstants.height)
        let extent = image.extent
        guard extent.width > 0 && extent.height > 0 else { return nil }

        let scale = min(targetW / extent.width, targetH / extent.height)
        let scaledW = extent.width * scale
        let scaledH = extent.height * scale
        let tx = (targetW - scaledW) / 2.0 - extent.origin.x * scale
        let ty = (targetH - scaledH) / 2.0 - extent.origin.y * scale

        let transformed = image
            .transformed(by: CGAffineTransform(scaleX: scale, y: scale).concatenating(CGAffineTransform(translationX: tx, y: ty)))
        let canvas = CIImage(color: bgColor).cropped(to: CGRect(x: 0, y: 0, width: targetW, height: targetH))
        let finalImg = transformed.composited(over: canvas)
        CVBufferSetAttachment(pb, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(pb, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(pb, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
        ciContext.render(finalImg, to: pb, bounds: CGRect(x: 0, y: 0, width: targetW, height: targetH), colorSpace: CGColorSpaceCreateDeviceRGB())
        return pb
    }

    private func enqueueReadyBuffer(_ pb: CVPixelBuffer, into queue: CMSimpleQueue) {
        var dynDesc: CMVideoFormatDescription?
        let descStatus = CMVideoFormatDescriptionCreateForImageBuffer(
            allocator: kCFAllocatorDefault,
            imageBuffer: pb,
            formatDescriptionOut: &dynDesc
        )
        guard let desc = (descStatus == noErr ? dynDesc : formatDesc) else { return }
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: ReflexCameraConstants.fps),
            presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
            decodeTimeStamp: .invalid
        )
        var sbuf: CMSampleBuffer?
        let status = CMSampleBufferCreateForImageBuffer(
            allocator: kCFAllocatorDefault,
            imageBuffer: pb,
            dataReady: true,
            makeDataReadyCallback: nil,
            refcon: nil,
            formatDescription: desc,
            sampleTiming: &timing,
            sampleBufferOut: &sbuf
        )
        guard status == noErr, let sample = sbuf else { return }
        let retained = Unmanaged.passRetained(sample).toOpaque()
        if CMSimpleQueueEnqueue(queue, element: retained) != noErr {
            Unmanaged<CMSampleBuffer>.fromOpaque(retained).release()
        }
    }
}

// MARK: - Hardware VideoToolbox H.264 + JPEG Decoder

private final class CameraFrameDecoder: @unchecked Sendable {
    private var formatDesc: CMVideoFormatDescription?
    private var session: VTDecompressionSession?
    private var lastSPS: Data?
    private var lastPPS: Data?
    private let onPixelBuffer: (CVPixelBuffer) -> Void
    private let onCGImage: (CGImage) -> Void

    init(onPixelBuffer: @escaping (CVPixelBuffer) -> Void, onCGImage: @escaping (CGImage) -> Void) {
        self.onPixelBuffer = onPixelBuffer
        self.onCGImage = onCGImage
    }

    deinit {
        reset()
    }

    func reset() {
        if let s = session {
            VTDecompressionSessionInvalidate(s)
            session = nil
        }
        formatDesc = nil
        lastSPS = nil
        lastPPS = nil
    }

    func decode(packet: Data) {
        guard packet.count > 5 else { return }
        let kind = packet[packet.startIndex]
        let payload = packet.subdata(in: (packet.startIndex + 5)..<packet.endIndex)
        if kind == 3 {
            decodeJPEG(payload)
        } else if kind == 1 || kind == 2 {
            decodeAnnexB(payload)
        }
    }

    private func decodeJPEG(_ data: Data) {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil),
              let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return }
        onCGImage(img)
    }

    private func decodeAnnexB(_ data: Data) {
        let nalus = splitAnnexBNALUs(data)
        if nalus.isEmpty { return }

        var newSPS: Data?
        var newPPS: Data?
        var slices: [Data] = []
        slices.reserveCapacity(nalus.count)

        for nalu in nalus {
            guard let first = nalu.first else { continue }
            let nalType = first & 0x1F
            if nalType == 7 {
                newSPS = nalu
            } else if nalType == 8 {
                newPPS = nalu
            } else if nalType == 1 || nalType == 5 {
                slices.append(nalu)
            }
        }

        if let sps = newSPS, let pps = newPPS {
            if sps != lastSPS || pps != lastPPS || session == nil {
                configureDecoder(sps: sps, pps: pps)
            }
        }
        guard !slices.isEmpty, let session, let formatDesc else { return }

        // Pack slice NALUs into 4-byte big-endian length-prefixed AVCC buffer.
        var totalLen = 0
        for s in slices { totalLen += 4 + s.count }
        var avcc = Data(capacity: totalLen)
        for s in slices {
            var beLen = UInt32(s.count).bigEndian
            withUnsafeBytes(of: &beLen) { avcc.append(contentsOf: $0) }
            avcc.append(s)
        }

        var blockBuf: CMBlockBuffer?
        let allocStatus = CMBlockBufferCreateWithMemoryBlock(
            allocator: kCFAllocatorDefault,
            memoryBlock: nil,
            blockLength: avcc.count,
            blockAllocator: kCFAllocatorDefault,
            customBlockSource: nil,
            offsetToData: 0,
            dataLength: avcc.count,
            flags: 0,
            blockBufferOut: &blockBuf
        )
        guard allocStatus == kCMBlockBufferNoErr, let block = blockBuf else { return }
        let replaceStatus = avcc.withUnsafeBytes { rawPtr -> OSStatus in
            guard let base = rawPtr.baseAddress else { return -1 }
            return CMBlockBufferReplaceDataBytes(
                with: base,
                blockBuffer: block,
                offsetIntoDestination: 0,
                dataLength: avcc.count
            )
        }
        guard replaceStatus == kCMBlockBufferNoErr else { return }

        var sampleSize = avcc.count
        var sbuf: CMSampleBuffer?
        let sbStatus = CMSampleBufferCreateReady(
            allocator: kCFAllocatorDefault,
            dataBuffer: block,
            formatDescription: formatDesc,
            sampleCount: 1,
            sampleTimingEntryCount: 0,
            sampleTimingArray: nil,
            sampleSizeEntryCount: 1,
            sampleSizeArray: &sampleSize,
            sampleBufferOut: &sbuf
        )
        guard sbStatus == noErr, let sample = sbuf else { return }

        var infoFlags = VTDecodeInfoFlags()
        let decodeStatus = VTDecompressionSessionDecodeFrame(
            session,
            sampleBuffer: sample,
            flags: [],
            infoFlagsOut: &infoFlags
        ) { [weak self] status, _, imageBuffer, _, _ in
            guard status == noErr, let pb = imageBuffer else { return }
            self?.onPixelBuffer(pb)
        }
        if decodeStatus != noErr {
            camLog.debug("VTDecompressionSessionDecodeFrame error: \(decodeStatus)")
        }
    }

    private func configureDecoder(sps: Data, pps: Data) {
        if let s = session {
            VTDecompressionSessionInvalidate(s)
            session = nil
        }
        formatDesc = nil

        var desc: CMVideoFormatDescription?
        let status: OSStatus = sps.withUnsafeBytes { spsBuf in
            pps.withUnsafeBytes { ppsBuf in
                guard let spsPtr = spsBuf.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let ppsPtr = ppsBuf.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                    return -1
                }
                let pointers: [UnsafePointer<UInt8>] = [spsPtr, ppsPtr]
                let sizes: [Int] = [sps.count, pps.count]
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                    allocator: kCFAllocatorDefault,
                    parameterSetCount: 2,
                    parameterSetPointers: pointers,
                    parameterSetSizes: sizes,
                    nalUnitHeaderLength: 4,
                    formatDescriptionOut: &desc
                )
            }
        }
        guard status == noErr, let validDesc = desc else {
            camLog.error("Failed to create H.264 format description: \(status)")
            return
        }

        let dstAttrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: ReflexCameraConstants.pixelFormat,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ]
        var decSession: VTDecompressionSession?
        let sStatus = VTDecompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            formatDescription: validDesc,
            decoderSpecification: nil,
            imageBufferAttributes: dstAttrs as CFDictionary,
            outputCallback: nil,
            decompressionSessionOut: &decSession
        )
        guard sStatus == noErr, let validSession = decSession else {
            camLog.error("Failed to create VTDecompressionSession: \(sStatus)")
            return
        }
        VTSessionSetProperty(validSession, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        formatDesc = validDesc
        session = validSession
        lastSPS = sps
        lastPPS = pps
    }

    private func splitAnnexBNALUs(_ data: Data) -> [Data] {
        let bytes = [UInt8](data)
        let n = bytes.count
        var offsets: [(start: Int, scLen: Int)] = []
        var i = 0
        while i + 3 <= n {
            if bytes[i] == 0 && bytes[i + 1] == 0 {
                if bytes[i + 2] == 1 {
                    offsets.append((i, 3))
                    i += 3
                    continue
                } else if i + 3 < n && bytes[i + 2] == 0 && bytes[i + 3] == 1 {
                    offsets.append((i, 4))
                    i += 4
                    continue
                }
            }
            i += 1
        }
        if offsets.isEmpty { return [] }
        var out: [Data] = []
        out.reserveCapacity(offsets.count)
        for idx in 0..<offsets.count {
            let start = offsets[idx].start + offsets[idx].scLen
            let end = (idx + 1 < offsets.count) ? offsets[idx + 1].start : n
            if end > start {
                out.append(Data(bytes[start..<end]))
            }
        }
        return out
    }
}

// MARK: - Loopback WebSocket Sink Bridge

@MainActor
final class CameraSinkBridge {
    static let shared = CameraSinkBridge()

    private let decodeQueue = DispatchQueue(label: "dev.reflex.app.camera.decode", qos: .userInteractive)
    private let feeder = CMIOSinkFeeder()
    private var decoder: CameraFrameDecoder?
    private var wsTask: URLSessionWebSocketTask?
    private var reconnectTask: Task<Void, Never>?
    private var keepaliveTimer: Timer?
    private var running = false

    private init() {
        let f = feeder
        decoder = CameraFrameDecoder(
            onPixelBuffer: { pb in f.enqueue(pixelBuffer: pb) },
            onCGImage: { img in f.enqueue(cgImage: img) }
        )
    }

    func start() {
        guard !running else { return }
        running = true
        connect()
        keepaliveTimer?.invalidate()
        keepaliveTimer = Timer.scheduledTimer(withTimeInterval: 15.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.reportStatus() }
        }
    }

    func stop() {
        running = false
        keepaliveTimer?.invalidate()
        keepaliveTimer = nil
        reconnectTask?.cancel()
        reconnectTask = nil
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
        decodeQueue.async { [feeder, decoder] in
            decoder?.reset()
            feeder.stop()
        }
    }

    func reportStatus() {
        guard let ws = wsTask else { return }
        let ready = CameraExtensionManager.shared.isDeviceReady()
        let json = #"{"type":"status","ready":\#(ready ? "true" : "false")}"#
        ws.send(.string(json)) { _ in }
    }

    private func connect() {
        guard running else { return }
        wsTask?.cancel(with: .goingAway, reason: nil)
        wsTask = nil

        let port = Settings.shared.port
        let token = Settings.daemonToken
        guard let url = URL(string: "ws://127.0.0.1:\(port)/ws/cam?role=sink") else { return }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

        let task = URLSession.shared.webSocketTask(with: req)
        wsTask = task
        task.resume()
        reportStatus()
        receiveNext(on: task)
    }

    private func receiveNext(on task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.wsTask === task else { return }
                switch result {
                case .success(let message):
                    switch message {
                    case .data(let data):
                        self.decodeQueue.async { [decoder = self.decoder] in
                            decoder?.decode(packet: data)
                        }
                    case .string(let text):
                        if text.contains(#""stop""#) {
                            self.decodeQueue.async { [feeder = self.feeder, decoder = self.decoder] in
                                decoder?.reset()
                                feeder.stop()
                            }
                        } else if text.contains(#""start""#) {
                            self.decodeQueue.async { [feeder = self.feeder] in
                                _ = feeder.ensureStarted()
                            }
                        }
                    @unknown default:
                        break
                    }
                    self.receiveNext(on: task)
                case .failure:
                    self.wsTask = nil
                    self.decodeQueue.async { [feeder = self.feeder, decoder = self.decoder] in
                        decoder?.reset()
                        feeder.stop()
                    }
                    self.scheduleReconnect()
                }
            }
        }
    }

    private func scheduleReconnect() {
        guard running else { return }
        reconnectTask?.cancel()
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            self?.connect()
        }
    }
}
