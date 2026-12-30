import AppKit
import UniformTypeIdentifiers

import ImageIO

// Routing receives bounded previews. Agent delivery uses the original files.
struct Attachment: Identifiable, Equatable {
    let id = UUID()
    let url: URL
    let thumb: NSImage

    static func == (a: Attachment, b: Attachment) -> Bool { a.id == b.id }
}

enum Attachments {
    // Decode only the first frame, and re-encode without file metadata.
    static func previews(_ urls: [URL]) async -> [String] {
        await Task.detached(priority: .userInitiated) {
            urls.prefix(4).compactMap { url -> String? in
                let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                               kCGImageSourceCreateThumbnailWithTransform: true,
                               kCGImageSourceThumbnailMaxPixelSize: 1024] as CFDictionary
                guard url.isFileURL, let src = CGImageSourceCreateWithURL(url as CFURL, nil),
                      let image = CGImageSourceCreateThumbnailAtIndex(src, 0, options) else { return nil }
                let data = NSMutableData()
                guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
                CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary)
                guard CGImageDestinationFinalize(dest), data.length <= 384 * 1024 else { return nil }
                return (data as Data).base64EncodedString()
            }
        }.value
    }

    /// Per-user temporary folder (private to you; macOS clears it in time).
    static var folder: URL {
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("Reflex", isDirectory: true)
        try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
        return f
    }

    /// Images on the pasteboard: image files (copied in Finder) as they are (or
    /// staged into Reflex's temp folder when `stageFiles` is true), and image data
    /// (a screenshot or "Copy Image" from a browser/app) saved as PNG.
    /// Real prose text on the pasteboard wins, while a bare URL/filename copied
    /// alongside image data (e.g. Chrome/Safari "Copy Image") attaches the image.
    static func read(_ pb: NSPasteboard, stageFiles: Bool = false) -> [Attachment] {
        let files = (pb.readObjects(forClasses: [NSURL.self], options: [
            .urlReadingFileURLsOnly: true,
            .urlReadingContentsConformToTypes: [UTType.image.identifier],
        ]) as? [URL]) ?? []
        if !files.isEmpty {
            return files.compactMap { stageFiles ? stage($0) : file($0) }
        }
        guard hasDirectImageData(pb) else { return [] }
        if let text = pb.string(forType: .string), !isIgnorableImageCompanionText(text, pb: pb) {
            return []
        }
        guard let image = NSImage(pasteboard: pb) else { return [] }
        return save(image).map { [$0] } ?? []
    }

    private static func hasDirectImageData(_ pb: NSPasteboard) -> Bool {
        let directTypes: [NSPasteboard.PasteboardType] = [
            .png,
            .tiff,
            NSPasteboard.PasteboardType(UTType.jpeg.identifier),
            NSPasteboard.PasteboardType(UTType.heic.identifier),
            NSPasteboard.PasteboardType(UTType.gif.identifier),
            NSPasteboard.PasteboardType(UTType.webP.identifier),
        ]
        if let items = pb.pasteboardItems {
            for item in items {
                if directTypes.contains(where: { item.types.contains($0) }) {
                    return true
                }
            }
        }
        return pb.canReadItem(withDataConformingToTypes: [UTType.image.identifier])
    }

    /// Browsers and apps often attach a URL or filename as `.string` alongside
    /// copied image pixels. Treat that companion string as ignorable so ⌘V
    /// attaches the image instead of pasting a raw URL, while never hijacking
    /// normal copied text.
    private static func isIgnorableImageCompanionText(_ text: String, pb: NSPasteboard) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        if trimmed.contains("\n") || trimmed.contains("\r") { return false }
        let lower = trimmed.lowercased()
        if lower.hasPrefix("http://") || lower.hasPrefix("https://") || lower.hasPrefix("file://") || lower.hasPrefix("data:image/") {
            return !trimmed.contains(" ")
        }
        // Single image filename (e.g. copied from Quick Look / CleanShot / Preview)
        let imageExts = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".avif", ".bmp", ".tiff", ".tif"]
        if imageExts.contains(where: { lower.hasSuffix($0) }) && !pb.canReadItem(withDataConformingToTypes: [UTType.rtf.identifier]) {
            return true
        }
        return false
    }

    static func file(_ url: URL) -> Attachment? {
        guard let image = NSImage(contentsOf: url) else { return nil }
        return Attachment(url: url, thumb: image)
    }

    /// Stage an image file into Reflex's private temp folder so it works
    /// identically for local and remote Mac Feed replies (never failing
    /// "image outside workspace") and converts exotic/oversized formats cleanly.
    static func stage(_ url: URL) -> Attachment? {
        guard let image = NSImage(contentsOf: url) else { return nil }
        let resolvedFolder = folder.resolvingSymlinksInPath().path
        let resolvedFile = url.resolvingSymlinksInPath().path
        if resolvedFile.hasPrefix(resolvedFolder + "/") {
            return Attachment(url: url, thumb: image)
        }
        let ext = url.pathExtension.lowercased()
        let directExts: Set<String> = ["png", "jpg", "jpeg", "webp", "gif"]
        let fileSize = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? Int.max
        if directExts.contains(ext), fileSize > 0, fileSize <= 10 * 1024 * 1024 {
            let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "")
            let dest = folder.appendingPathComponent("image-\(stamp)-\(UUID().uuidString.prefix(4)).\(ext)")
            if (try? FileManager.default.copyItem(at: url, to: dest)) != nil {
                return Attachment(url: dest, thumb: image)
            }
        }
        return save(image)
    }

    /// Read dragged images from both the synchronous drag pasteboard (Finder,
    /// Desktop, CleanShot) and async `NSItemProvider`s (Chrome, Safari, Photos,
    /// Preview, Slack).
    @MainActor
    static func readProviders(
        _ providers: [NSItemProvider],
        stageFiles: Bool = true,
        completion: @escaping @MainActor ([Attachment]) -> Void
    ) {
        let sync = read(NSPasteboard(name: .drag), stageFiles: stageFiles)
        if !sync.isEmpty {
            completion(sync)
            return
        }
        guard !providers.isEmpty else {
            completion([])
            return
        }
        Task.detached(priority: .userInitiated) {
            var collected: [Attachment] = []
            for provider in providers {
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                    let loaded: URL? = await withCheckedContinuation { cont in
                        provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                            if let data = item as? Data, let u = URL(dataRepresentation: data, relativeTo: nil) {
                                cont.resume(returning: u)
                            } else if let u = item as? URL {
                                cont.resume(returning: u)
                            } else {
                                cont.resume(returning: nil)
                            }
                        }
                    }
                    if let url = loaded, let att = stageFiles ? stage(url) : file(url) {
                        collected.append(att)
                        continue
                    }
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    let loadedData: Data? = await withCheckedContinuation { cont in
                        provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                            cont.resume(returning: data)
                        }
                    }
                    if let data = loadedData, let img = NSImage(data: data), let att = save(img) {
                        collected.append(att)
                    }
                }
            }
            let result = collected
            await MainActor.run { completion(result) }
        }
    }

    /// As PNG, at most 2048 px on the long side (plenty to read, kinder on
    /// the agent's context).
    static func save(_ image: NSImage) -> Attachment? {
        guard let rep = image.representations.compactMap({ $0 as? NSBitmapImageRep }).first
                ?? image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)) else { return nil }
        var bitmap = rep
        let long = max(rep.pixelsWide, rep.pixelsHigh)
        if long > 2048 {
            let k = 2048 / CGFloat(long)
            let w = Int(CGFloat(rep.pixelsWide) * k), h = Int(CGFloat(rep.pixelsHigh) * k)
            if let scaled = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8,
                                             samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                             colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) {
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: scaled)
                rep.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
                NSGraphicsContext.restoreGraphicsState()
                bitmap = scaled
            }
        }
        guard let png = bitmap.representation(using: .png, properties: [:]) else { return nil }
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "")
        let url = folder.appendingPathComponent("image-\(stamp)-\(UUID().uuidString.prefix(4)).png")
        do { try png.write(to: url) } catch { return nil }
        return Attachment(url: url, thumb: image)
    }

    /// The prompt as the agent gets it: your words, then each image's path.
    static func prompt(_ text: String, _ images: [Attachment]) -> String {
        prompt(text, paths: images.map(\.url.path))
    }

    static func prompt(_ text: String, paths: [String]) -> String {
        guard !paths.isEmpty else { return text }
        return text + " " + paths.map { "[image: \($0)]" }.joined(separator: " ")
    }

    // MARK: Other Macs

    struct NotCopied: Error { let why: String }

    /// An agent on another Mac can't read this Mac's files, so its images go
    /// there first: over your ssh (as RemoteIndex reads that Mac), into its
    /// own temporary folder. Their paths there, in order.
    static func copy(_ files: [URL], to machine: String) async throws -> [String] {
        // A machine herdr-core added: through the core, no ssh of ours.
        if await CoreMachines.has(machine) {
            var paths: [String] = []
            for f in files { paths.append(try await coreUpload(f, on: machine)) }
            return paths
        }
        return try await Blocking.run {
            let (up, env) = Machines.shared.reachable()
            guard let m = up.first(where: { $0.key == machine }) else {
                throw NotCopied(why: "\(machine) isn't connected, so the image can't get there.")
            }
            return try files.map { try upload($0, to: m.target, env: env) }
        }
    }

    /// Images pasted into a herdr-core terminal on another Mac: the core puts
    /// each beside the terminal, on its machine (removed with the terminal).
    static func put(_ files: [URL], beside pane: String) async throws -> [String] {
        var paths: [String] = []
        for f in files {
            guard let data = try? Data(contentsOf: f) else { throw NotCopied(why: "Couldn't read \(f.lastPathComponent).") }
            do {
                let r = try await HerdrCore.call("terminal.put", ["terminal": pane, "name": f.lastPathComponent,
                                                                  "data": data.base64EncodedString()], timeout: 60)
                guard let path = r["path"] as? String else { throw NotCopied(why: "herdr-core didn't say where it put the image.") }
                paths.append(path)
            } catch let e as HerdrCore.Failure {
                throw NotCopied(why: "Couldn't put the image there: \(e.message)")
            }
        }
        return paths
    }

    /// The same temporary folder as over ssh, written there by the core.
    private static func coreUpload(_ file: URL, on machine: String) async throws -> String {
        guard let data = try? Data(contentsOf: file) else { throw NotCopied(why: "Couldn't read \(file.lastPathComponent).") }
        let name = uploadName(file)
        do {
            let r = try await HerdrCore.call("machine.exec", ["on": machine, "line": uploadCommand(name),
                                                               "input": data.base64EncodedString(), "timeout": 60], timeout: 70)
            let out = (r["stdout"] as? String).flatMap { Data(base64Encoded: $0) }.map { String(decoding: $0, as: UTF8.self) } ?? ""
            let path = out.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (r["code"] as? Int) == 0, path.hasPrefix("/") else { throw NotCopied(why: "Couldn't copy the image to \(machine).") }
            return path
        } catch let e as HerdrCore.Failure {
            throw NotCopied(why: "Couldn't copy the image to \(machine): \(e.message)")
        }
    }

    private static func uploadName(_ file: URL) -> String {
        let ext = file.pathExtension.lowercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        return "image-\(UUID().uuidString.prefix(8)).\(ext.isEmpty ? "png" : ext)"
    }

    /// Its per-user temporary folder: an ssh session may not set TMPDIR.
    /// Wrapped in `sh -c` so non-POSIX remote login shells (fish, csh) parse it.
    static func uploadCommand(_ name: String) -> String {
        let script = #"d="${TMPDIR:-$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)}"; d="${d:-/tmp/}"; d="${d%/}/Reflex"; "#
            + #"mkdir -p "$d" && cat > "$d/\#(name)" && printf "%s" "$d/\#(name)""#
        return "sh -c '\(script)'"
    }

    private static func upload(_ file: URL, to target: String, env: [String: String]) throws -> String {
        guard let input = FileHandle(forReadingAtPath: file.path) else {
            throw NotCopied(why: "Couldn't read \(file.lastPathComponent).")
        }
        defer { try? input.close() }
        let cmd = uploadCommand(uploadName(file))
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
        p.arguments = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
                       "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", target, cmd]
        p.environment = env
        let out = Pipe()
        p.standardInput = input
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { throw NotCopied(why: "ssh didn't start.") }
        let killer = DispatchWorkItem { if p.isRunning { p.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 60, execute: killer)
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        killer.cancel()
        let path = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard p.terminationStatus == 0, path.hasPrefix("/") else {
            NSLog("Reflex: copying an image to %@ failed (%d)", target, p.terminationStatus)
            throw NotCopied(why: "Couldn't copy the image there over ssh.")
        }
        return path
    }
}
