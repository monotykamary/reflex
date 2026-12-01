import CoreGraphics
import CoreImage
import CoreMedia
import CoreMediaIO
import CoreText
import CoreVideo
import Foundation
import IOKit.audio
import os.log

// Reflex Camera — macOS CoreMediaIO Camera System Extension (CMIOExtension).
//
// Exposes a virtual webcam named "Reflex Camera" (1280x720 @ 30fps NV12 / 420v) with:
//   - Source stream (read by Zoom, Meet, Chrome, Ardia, FaceTime, Photo Booth, etc.)
//   - Sink stream (fed live decoded phone / remote Mac frames by Reflex.app)
//
// Uses kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ("420v" / NV12), which is
// accepted natively by Chromium's FourCCToChromiumPixelFormat (zero-copy GPU fast path)
// as well as Zoom, FaceTime, Safari, and all AVFoundation capture clients.

private let log = Logger(subsystem: "dev.reflex.app.camera", category: "extension")

private let kFrameWidth = 1280
private let kFrameHeight = 720
private let kFrameRate: Int32 = 30
private let kDeviceUUID = UUID(uuidString: "A6E4F1C0-5B32-4C7A-9F1E-7A2D0B4F3E10")!
private let kSourceStreamUUID = UUID(uuidString: "A6E4F1C0-5B32-4C7A-9F1E-7A2D0B4F3E11")!
private let kSinkStreamUUID = UUID(uuidString: "A6E4F1C0-5B32-4C7A-9F1E-7A2D0B4F3E12")!
private let kLegacyDeviceUID = "dev.reflex.app.camera.device"

private func nowHostTime() -> (cmTime: CMTime, nanos: UInt64) {
    let t = CMClockGetTime(CMClockGetHostTimeClock())
    let ns = UInt64(max(0.0, CMTimeGetSeconds(t) * 1_000_000_000.0))
    return (t, ns)
}

// MARK: - Provider Source

final class ReflexCameraProviderSource: NSObject, CMIOExtensionProviderSource {
    private(set) var provider: CMIOExtensionProvider!
    private var deviceSource: ReflexCameraDeviceSource!

    init(clientQueue: DispatchQueue?) {
        super.init()
        provider = CMIOExtensionProvider(source: self, clientQueue: clientQueue)
        deviceSource = ReflexCameraDeviceSource(localizedName: "Reflex Camera")
        do {
            try provider.addDevice(deviceSource.device)
            log.info("Registered Reflex Camera device")
        } catch {
            fatalError("Failed to add Reflex Camera device: \(error.localizedDescription)")
        }
    }

    func connect(to client: CMIOExtensionClient) throws {
        // Accept all clients (browser, Zoom, FaceTime, and Reflex.app sink).
    }

    func disconnect(from client: CMIOExtensionClient) {
        deviceSource.clientDisconnected(client)
    }

    var availableProperties: Set<CMIOExtensionProperty> {
        [.providerName, .providerManufacturer]
    }

    func providerProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionProviderProperties {
        let props = CMIOExtensionProviderProperties(dictionary: [:])
        if properties.contains(.providerName) {
            props.name = "Reflex Camera"
        }
        if properties.contains(.providerManufacturer) {
            props.manufacturer = "Reflex"
        }
        return props
    }

    func setProviderProperties(_ providerProperties: CMIOExtensionProviderProperties) throws {}
}

// MARK: - Device Source

final class ReflexCameraDeviceSource: NSObject, CMIOExtensionDeviceSource {
    private(set) var device: CMIOExtensionDevice!
    private var sourceStreamSource: ReflexSourceStreamSource!
    private var sinkStreamSource: ReflexSinkStreamSource!

    private let streamQueue = DispatchQueue(label: "dev.reflex.app.camera.stream", qos: .userInteractive)
    private var timer: DispatchSourceTimer?
    private var standbyBuffer: CVPixelBuffer?
    private var formatDescription: CMFormatDescription!
    private var lastLiveFrameNanos: UInt64 = 0
    private var sourceActiveClients: Int = 0
    private let stateLock = NSLock()

    init(localizedName: String) {
        super.init()

        self.standbyBuffer = Self.makeStandbyPixelBuffer(width: kFrameWidth, height: kFrameHeight)
        var desc: CMFormatDescription?
        let status: OSStatus
        if let pb = self.standbyBuffer {
            status = CMVideoFormatDescriptionCreateForImageBuffer(
                allocator: kCFAllocatorDefault,
                imageBuffer: pb,
                formatDescriptionOut: &desc
            )
        } else {
            status = CMVideoFormatDescriptionCreate(
                allocator: kCFAllocatorDefault,
                codecType: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                width: Int32(kFrameWidth),
                height: Int32(kFrameHeight),
                extensions: nil,
                formatDescriptionOut: &desc
            )
        }
        guard status == noErr, let validDesc = desc else {
            fatalError("Failed to create CMVideoFormatDescription: \(status)")
        }
        self.formatDescription = validDesc

        device = CMIOExtensionDevice(
            localizedName: localizedName,
            deviceID: kDeviceUUID,
            legacyDeviceID: kLegacyDeviceUID,
            source: self
        )

        let streamFormat = CMIOExtensionStreamFormat(
            formatDescription: validDesc,
            maxFrameDuration: CMTime(value: 1, timescale: kFrameRate),
            minFrameDuration: CMTime(value: 1, timescale: kFrameRate),
            validFrameDurations: nil
        )

        sourceStreamSource = ReflexSourceStreamSource(
            localizedName: "Reflex Camera",
            streamID: kSourceStreamUUID,
            streamFormat: streamFormat,
            deviceSource: self
        )
        sinkStreamSource = ReflexSinkStreamSource(
            localizedName: "Reflex Camera Sink",
            streamID: kSinkStreamUUID,
            streamFormat: streamFormat,
            deviceSource: self
        )

        do {
            try device.addStream(sourceStreamSource.stream)
            try device.addStream(sinkStreamSource.stream)
        } catch {
            fatalError("Failed to add streams: \(error.localizedDescription)")
        }
    }

    var availableProperties: Set<CMIOExtensionProperty> {
        [.deviceTransportType, .deviceModel]
    }

    func deviceProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionDeviceProperties {
        let props = CMIOExtensionDeviceProperties(dictionary: [:])
        if properties.contains(.deviceTransportType) {
            props.transportType = Int(kIOAudioDeviceTransportTypeVirtual)
        }
        if properties.contains(.deviceModel) {
            props.model = "Reflex Virtual Camera"
        }
        return props
    }

    func setDeviceProperties(_ deviceProperties: CMIOExtensionDeviceProperties) throws {}

    func clientDisconnected(_ client: CMIOExtensionClient) {
        sinkStreamSource.handleClientDisconnect(client)
    }

    // Called by source stream when an app starts/stops reading video.
    func startSourceStreaming() {
        stateLock.lock()
        sourceActiveClients += 1
        let shouldStartTimer = (sourceActiveClients == 1)
        stateLock.unlock()

        if shouldStartTimer {
            startStandbyTimer()
        }
    }

    func stopSourceStreaming() {
        stateLock.lock()
        sourceActiveClients = max(0, sourceActiveClients - 1)
        let shouldStopTimer = (sourceActiveClients == 0)
        stateLock.unlock()

        if shouldStopTimer {
            stopStandbyTimer()
        }
    }

    // Forward a live frame received from Reflex.app via the sink stream straight to viewers.
    func forwardLiveSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
        let (cmTime, nanos) = nowHostTime()

        stateLock.lock()
        lastLiveFrameNanos = nanos
        let active = sourceActiveClients > 0
        stateLock.unlock()

        guard active else { return }

        // Retime incoming buffer to the current host clock so downstream apps
        // never drop frames due to clock skew.
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: kFrameRate),
            presentationTimeStamp: cmTime,
            decodeTimeStamp: .invalid
        )
        var retimed: CMSampleBuffer?
        let err = CMSampleBufferCreateCopyWithNewTiming(
            allocator: kCFAllocatorDefault,
            sampleBuffer: sampleBuffer,
            sampleTimingEntryCount: 1,
            sampleTimingArray: &timing,
            sampleBufferOut: &retimed
        )
        if err == noErr, let out = retimed {
            sourceStreamSource.stream.send(out, discontinuity: [], hostTimeInNanoseconds: nanos)
        } else {
            sourceStreamSource.stream.send(sampleBuffer, discontinuity: [], hostTimeInNanoseconds: nanos)
        }
    }

    func clearLiveSignal() {
        stateLock.lock()
        lastLiveFrameNanos = 0
        stateLock.unlock()
    }

    private func startStandbyTimer() {
        streamQueue.async { [weak self] in
            guard let self else { return }
            self.timer?.cancel()
            let t = DispatchSource.makeTimerSource(flags: .strict, queue: self.streamQueue)
            t.schedule(deadline: .now(), repeating: 1.0 / Double(kFrameRate), leeway: .milliseconds(2))
            t.setEventHandler { [weak self] in
                self?.emitStandbyIfIdle()
            }
            self.timer = t
            t.resume()
        }
    }

    private func stopStandbyTimer() {
        streamQueue.async { [weak self] in
            self?.timer?.cancel()
            self?.timer = nil
        }
    }

    private func emitStandbyIfIdle() {
        let (cmTime, nanos) = nowHostTime()
        stateLock.lock()
        let active = sourceActiveClients > 0
        let lastLive = lastLiveFrameNanos
        stateLock.unlock()

        guard active else { return }
        // Only emit standby frame if no live frame arrived within the past 1.5s.
        if lastLive > 0 && nanos >= lastLive && (nanos - lastLive) < 1_500_000_000 {
            return
        }
        guard let pb = standbyBuffer else { return }

        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: kFrameRate),
            presentationTimeStamp: cmTime,
            decodeTimeStamp: .invalid
        )
        var sbuf: CMSampleBuffer?
        let err = CMSampleBufferCreateForImageBuffer(
            allocator: kCFAllocatorDefault,
            imageBuffer: pb,
            dataReady: true,
            makeDataReadyCallback: nil,
            refcon: nil,
            formatDescription: formatDescription,
            sampleTiming: &timing,
            sampleBufferOut: &sbuf
        )
        if err == noErr, let sbuf {
            sourceStreamSource.stream.send(sbuf, discontinuity: [], hostTimeInNanoseconds: nanos)
        }
    }

    private static func makeStandbyPixelBuffer(width: Int, height: Int) -> CVPixelBuffer? {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else {
            return nil
        }

        // Matte Reflex surface (#141418)
        ctx.setFillColor(red: 20.0 / 255.0, green: 20.0 / 255.0, blue: 24.0 / 255.0, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

        // Subtle matte card frame
        let cardW: CGFloat = 480
        let cardH: CGFloat = 152
        let cardRect = CGRect(
            x: (CGFloat(width) - cardW) / 2,
            y: (CGFloat(height) - cardH) / 2,
            width: cardW,
            height: cardH
        )
        let cardPath = CGPath(roundedRect: cardRect, cornerWidth: 22, cornerHeight: 22, transform: nil)
        ctx.setFillColor(red: 30.0 / 255.0, green: 30.0 / 255.0, blue: 36.0 / 255.0, alpha: 1.0)
        ctx.addPath(cardPath)
        ctx.fillPath()
        ctx.setStrokeColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.10)
        ctx.setLineWidth(1.5)
        ctx.addPath(cardPath)
        ctx.strokePath()

        drawCenteredText(
            ctx: ctx,
            text: "Reflex Camera",
            fontSize: 30,
            weight: .semibold,
            color: CGColor(red: 0.94, green: 0.94, blue: 0.96, alpha: 1.0),
            centerX: CGFloat(width) / 2,
            baselineY: CGFloat(height) / 2 + 12
        )
        drawCenteredText(
            ctx: ctx,
            text: "Waiting for remote camera — tap Cam in Reflex",
            fontSize: 16,
            weight: .regular,
            color: CGColor(red: 0.62, green: 0.62, blue: 0.68, alpha: 1.0),
            centerX: CGFloat(width) / 2,
            baselineY: CGFloat(height) / 2 - 28
        )

        guard let cgImage = ctx.makeImage() else { return nil }

        let attrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferWidthKey: width,
            kCVPixelBufferHeightKey: height,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ]
        var pixelBuffer: CVPixelBuffer?
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            width,
            height,
            kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            attrs as CFDictionary,
            &pixelBuffer
        )
        guard status == kCVReturnSuccess, let pb = pixelBuffer else { return nil }
        CVBufferSetAttachment(pb, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(pb, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(pb, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)

        let ciContext = CIContext(options: nil)
        ciContext.render(
            CIImage(cgImage: cgImage),
            to: pb,
            bounds: CGRect(x: 0, y: 0, width: width, height: height),
            colorSpace: colorSpace
        )
        return pb
    }

    private static func drawCenteredText(
        ctx: CGContext,
        text: String,
        fontSize: CGFloat,
        weight: CTFontUIFontType,
        color: CGColor,
        centerX: CGFloat,
        baselineY: CGFloat
    ) {
        let font = CTFontCreateUIFontForLanguage(weight, fontSize, nil)
            ?? CTFontCreateWithName("HelveticaNeue" as CFString, fontSize, nil)
        let attrs: [CFString: Any] = [
            kCTFontAttributeName: font,
            kCTForegroundColorAttributeName: color,
        ]
        let attrStr = CFAttributedStringCreate(kCFAllocatorDefault, text as CFString, attrs as CFDictionary)!
        let line = CTLineCreateWithAttributedString(attrStr)
        let bounds = CTLineGetBoundsWithOptions(line, [])
        ctx.saveGState()
        ctx.textMatrix = .identity
        ctx.textPosition = CGPoint(x: centerX - bounds.width / 2, y: baselineY)
        CTLineDraw(line, ctx)
        ctx.restoreGState()
    }
}

private extension CTFontUIFontType {
    static let semibold = CTFontUIFontType.emphasizedSystem
    static let regular = CTFontUIFontType.system
}

// MARK: - Source Stream (Video Output to Apps)

final class ReflexSourceStreamSource: NSObject, CMIOExtensionStreamSource {
    private(set) var stream: CMIOExtensionStream!
    private let _streamFormat: CMIOExtensionStreamFormat
    private weak var deviceSource: ReflexCameraDeviceSource?
    private var activeFormatIndex: Int = 0

    init(
        localizedName: String,
        streamID: UUID,
        streamFormat: CMIOExtensionStreamFormat,
        deviceSource: ReflexCameraDeviceSource
    ) {
        self._streamFormat = streamFormat
        self.deviceSource = deviceSource
        super.init()
        self.stream = CMIOExtensionStream(
            localizedName: localizedName,
            streamID: streamID,
            direction: .source,
            clockType: .hostTime,
            source: self
        )
    }

    var formats: [CMIOExtensionStreamFormat] { [_streamFormat] }

    var availableProperties: Set<CMIOExtensionProperty> {
        [.streamActiveFormatIndex, .streamFrameDuration]
    }

    func streamProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionStreamProperties {
        let props = CMIOExtensionStreamProperties(dictionary: [:])
        if properties.contains(.streamActiveFormatIndex) {
            props.activeFormatIndex = activeFormatIndex
        }
        if properties.contains(.streamFrameDuration) {
            props.frameDuration = CMTime(value: 1, timescale: kFrameRate)
        }
        return props
    }

    func setStreamProperties(_ streamProperties: CMIOExtensionStreamProperties) throws {
        if let idx = streamProperties.activeFormatIndex {
            activeFormatIndex = idx
        }
    }

    func authorizedToStartStream(for client: CMIOExtensionClient) -> Bool {
        true
    }

    func startStream() throws {
        deviceSource?.startSourceStreaming()
    }

    func stopStream() throws {
        deviceSource?.stopSourceStreaming()
    }
}

// MARK: - Sink Stream (Live Frames Fed by Reflex.app)

final class ReflexSinkStreamSource: NSObject, CMIOExtensionStreamSource {
    private(set) var stream: CMIOExtensionStream!
    private let _streamFormat: CMIOExtensionStreamFormat
    private weak var deviceSource: ReflexCameraDeviceSource?
    private var activeFormatIndex: Int = 0

    private let sinkQueue = DispatchQueue(label: "dev.reflex.app.camera.sink", qos: .userInteractive)
    private var sinkClient: CMIOExtensionClient?
    private var consumeTimer: DispatchSourceTimer?
    private var consumeInFlight = false
    private var started = false

    init(
        localizedName: String,
        streamID: UUID,
        streamFormat: CMIOExtensionStreamFormat,
        deviceSource: ReflexCameraDeviceSource
    ) {
        self._streamFormat = streamFormat
        self.deviceSource = deviceSource
        super.init()
        self.stream = CMIOExtensionStream(
            localizedName: localizedName,
            streamID: streamID,
            direction: .sink,
            clockType: .hostTime,
            source: self
        )
    }

    var formats: [CMIOExtensionStreamFormat] { [_streamFormat] }

    var availableProperties: Set<CMIOExtensionProperty> {
        [
            .streamActiveFormatIndex,
            .streamFrameDuration,
            .streamSinkBufferQueueSize,
            .streamSinkBuffersRequiredForStartup,
        ]
    }

    func streamProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionStreamProperties {
        let props = CMIOExtensionStreamProperties(dictionary: [:])
        if properties.contains(.streamActiveFormatIndex) {
            props.activeFormatIndex = activeFormatIndex
        }
        if properties.contains(.streamFrameDuration) {
            props.frameDuration = CMTime(value: 1, timescale: kFrameRate)
        }
        if properties.contains(.streamSinkBufferQueueSize) {
            props.sinkBufferQueueSize = 2
        }
        if properties.contains(.streamSinkBuffersRequiredForStartup) {
            props.sinkBuffersRequiredForStartup = 1
        }
        return props
    }

    func setStreamProperties(_ streamProperties: CMIOExtensionStreamProperties) throws {
        if let idx = streamProperties.activeFormatIndex {
            activeFormatIndex = idx
        }
    }

    func authorizedToStartStream(for client: CMIOExtensionClient) -> Bool {
        sinkQueue.sync {
            sinkClient = client
        }
        return true
    }

    func startStream() throws {
        sinkQueue.async { [weak self] in
            guard let self else { return }
            self.started = true
            self.consumeTimer?.cancel()
            let t = DispatchSource.makeTimerSource(flags: .strict, queue: self.sinkQueue)
            // Poll sink queue at 60Hz when Reflex.app has the sink stream open;
            // drains immediately when hasMoreSampleBuffers is true for minimal latency.
            t.schedule(deadline: .now(), repeating: .milliseconds(16), leeway: .milliseconds(2))
            t.setEventHandler { [weak self] in
                self?.consumeNext()
            }
            self.consumeTimer = t
            t.resume()
        }
    }

    func stopStream() throws {
        sinkQueue.async { [weak self] in
            guard let self else { return }
            self.started = false
            self.consumeTimer?.cancel()
            self.consumeTimer = nil
            self.consumeInFlight = false
            self.sinkClient = nil
            self.deviceSource?.clearLiveSignal()
        }
    }

    func handleClientDisconnect(_ client: CMIOExtensionClient) {
        sinkQueue.async { [weak self] in
            guard let self else { return }
            if self.sinkClient == client {
                self.started = false
                self.consumeTimer?.cancel()
                self.consumeTimer = nil
                self.consumeInFlight = false
                self.sinkClient = nil
                self.deviceSource?.clearLiveSignal()
            }
        }
    }

    private func consumeNext() {
        guard started, !consumeInFlight, let client = sinkClient else { return }
        consumeInFlight = true
        stream.consumeSampleBuffer(from: client) { [weak self] sampleBuffer, seq, _, hasMore, error in
            guard let self else { return }
            self.sinkQueue.async {
                self.consumeInFlight = false
                if let error {
                    log.debug("consumeSampleBuffer error: \(error.localizedDescription)")
                    return
                }
                if let sampleBuffer {
                    let (_, nanos) = nowHostTime()
                    self.deviceSource?.forwardLiveSampleBuffer(sampleBuffer)
                    let scheduled = CMIOExtensionScheduledOutput(
                        sequenceNumber: seq,
                        hostTimeInNanoseconds: nanos
                    )
                    self.stream.notifyScheduledOutputChanged(scheduled)
                }
                if hasMore && self.started {
                    self.consumeNext()
                }
            }
        }
    }
}

// MARK: - Entry Point

let providerSource = ReflexCameraProviderSource(clientQueue: nil)
CMIOExtensionProvider.startService(provider: providerSource.provider)
CFRunLoopRun()
