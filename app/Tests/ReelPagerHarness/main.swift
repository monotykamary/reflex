import AppKit
import SwiftUI

struct Entry: Identifiable { let id: Int }

@MainActor
final class Probe: ObservableObject {
    @Published var position: Int? = 0
    @Published var entries = (0..<40).map(Entry.init)
    var frames: [Int: CGRect] = [:]
}

struct TestFeed: View {
    @ObservedObject var probe: Probe
    var body: some View {
        ReelPager(items: probe.entries, width: 460, height: 740, position: $probe.position) { item, nearby in
            if nearby {
                Color.blue
                    .overlay { Text("Card \(item.id)") }
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("viewport")) } action: { frame in
                        probe.frames[item.id] = frame
                    }
                    .onDisappear { probe.frames[item.id] = nil }
            }
        }
        .coordinateSpace(name: "viewport")
    }
}

@MainActor
func exercise() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let probe = Probe()
    let window = NSWindow(contentRect: NSRect(x: -5000, y: 0, width: 460, height: 740),
                          styleMask: .borderless, backing: .buffered, defer: false)
    window.contentView = NSHostingView(rootView: TestFeed(probe: probe))
    window.orderFrontRegardless()
    defer { window.orderOut(nil) }
    func pump(_ duration: Double) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }
    func check(_ index: Int) {
        pump(0.65)
        let frames = probe.frames
        precondition(abs(frames[index]?.minY ?? .infinity) < 1, "Wrong page at \(index): \(frames)")
        precondition(frames.count <= 5)
        for (id, frame) in frames {
            precondition(abs(frame.minY - CGFloat(id - index) * 740) < 1)
        }
    }
    check(0)
    probe.position = 2
    check(2)
    var movingSamples = 0
    for id in [3, 4, 3, 4, 5, 4] {
        withAnimation(.spring(duration: 0.25)) { probe.position = id }
        for _ in 0..<5 {
            pump(0.015)
            let visible = probe.frames.filter { $0.value.maxY > 0 && $0.value.minY < 740 }
            precondition((1...2).contains(visible.count), "Missing or overlapping pages: \(visible)")
            if visible.count == 2 {
                let ids = visible.keys.sorted()
                let distance = visible[ids[1]]!.minY - visible[ids[0]]!.minY
                precondition(ids[1] == ids[0] + 1 && abs(distance - 740) < 1, "Page overlap: \(visible)")
                movingSamples += 1
            }
        }
    }
    precondition(movingSamples > 0, "No intermediate frames observed")
    check(4)
    let update = [Entry(id: 40)] + probe.entries.reversed()
    probe.entries = stableReels(update, order: probe.entries.map(\.id))
    check(4)
    precondition(probe.position == 4 && probe.entries.last?.id == 40)
    probe.position = 39
    check(39)
    print("Reel pager passed initial layout, rapid reversals and last-page jump")
}
MainActor.assumeIsolated { exercise() }
