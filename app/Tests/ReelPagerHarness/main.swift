import AppKit
import SwiftUI

struct Entry: Identifiable { let id: Int }

@MainActor
final class Probe: ObservableObject {
    @Published var position: Int? = 0
    @Published var entries = (0..<40).map(Entry.init)
    @Published var shown = true
    @Published var readEnd = false
    var capsuleFrames: [CGRect] = []
    var footer: CGRect = .zero
    var lastLine: CGRect = .zero
    var replyFrames: [Int: CGRect] = [:]
    var frames: [Int: CGRect] = [:]
}

struct TestNavigation: View {
    @ObservedObject var probe: Probe
    var body: some View {
        HStack(spacing: 6) {
            Spacer()
            ReelNavigation(index: probe.position ?? 0, count: probe.shown ? 68 : 0, scrollToTop: {}, step: { _ in })
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("header")) } action: {
                    probe.capsuleFrames.append($0)
                }
            ForEach(0..<3) { _ in Circle().frame(width: 26, height: 26) }
        }
        .padding(.horizontal, 16)
        .coordinateSpace(name: "header")
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: probe.position != 0)
    }
}

struct TestFeed: View {
    @ObservedObject var probe: Probe
    var available: CGFloat = 740
    var body: some View {
        ScrollViewReader { proxy in
            ReelPager(items: probe.entries, width: 460, height: reelStageHeight(available), position: $probe.position, shown: probe.shown, proxy: proxy) { item, nearby in
                if nearby {
                    Color.blue
                        .overlay { Text("Card \(item.id)") }
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("viewport")) } action: { frame in
                            probe.frames[item.id] = frame
                        }
                        .overlay(alignment: .bottom) {
                            Color.white.frame(height: 35)
                                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("viewport")) } action: {
                                    probe.replyFrames[item.id] = $0
                                }
                                .padding(.bottom, 18.5)
                        }
                        .onDisappear { probe.frames[item.id] = nil }
                }
            }
        }
        .coordinateSpace(name: "viewport")
    }
}

struct LongPost: View {
    @ObservedObject var probe: Probe
    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 80)
            ScrollViewReader { proxy in
                ReelPostContent {
                    VStack {
                        Text(String(repeating: "Long report line\n", count: 100))
                        Text("Last line").id("end")
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("card")) } action: {
                                probe.lastLine = $0
                            }
                    }
                }
                .onChange(of: probe.readEnd) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
            }
            Text("Reply").frame(height: 40)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("card")) } action: {
                    probe.footer = $0
                }
        }
        .frame(width: 460, height: 560)
        .coordinateSpace(name: "card")
    }
}

@MainActor
func exercise() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    // Reuse one surface across appearance changes just like the live header.
    let surface = ReelHeaderStyle.background
    var environment = EnvironmentValues()
    for scheme in [ColorScheme.light, .dark, .light] {
        environment.colorScheme = scheme
        let bg = surface.resolve(in: environment).resolve(in: environment)
        let fg = Color.primary.resolve(in: environment)
        precondition(bg.opacity == 1 && abs(bg.green - fg.green) > 0.6,
                     "Feed header lost contrast in \(scheme)")
    }
    print("Feed header retains contrast across light/dark/light changes")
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
    var gesture = ReelGesture()
    precondition(!gesture.finished(.interacting))
    precondition(!gesture.finished(.decelerating))
    precondition(gesture.finished(.idle))
    precondition(!gesture.finished(.idle))
    precondition(!gesture.finished(.interacting))
    gesture.cancel() // panel closed before the scroll settled
    precondition(!gesture.finished(.decelerating))
    precondition(!gesture.finished(.idle))
    precondition(!gesture.finished(.interacting))
    precondition(!gesture.finished(.animating))
    precondition(!gesture.finished(.idle))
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
    precondition(probe.position == 4 && probe.entries.first?.id == 40)
    probe.position = 39
    check(39)

    // The inbox orders its window out without destroying the hosting view.
    // Reopen after new cards displace the playing reel, then after it is removed.
    probe.shown = false
    pump(0.2)
    window.orderOut(nil)
    probe.entries = [Entry(id: 39), Entry(id: 50), Entry(id: 51)]
    // The formerly playing card survives above the new unseen target.
    probe.position = 50
    pump(0.2)
    window.orderFrontRegardless()
    probe.shown = true
    pump(0.5)
    precondition(probe.position == 50 && abs(probe.frames[50]?.minY ?? .infinity) < 1,
                 "Reopened on wrong page: \(String(describing: probe.position)), \(probe.frames)")
    probe.shown = false
    pump(0.2)
    window.orderOut(nil)
    probe.entries = [Entry(id: 52), Entry(id: 51)]
    pump(0.2)
    window.orderFrontRegardless()
    probe.shown = true
    pump(0.5)
    precondition(probe.position == 52 && abs(probe.frames[52]?.minY ?? .infinity) < 1,
                 "Missing reel left pager stuck: \(String(describing: probe.position)), \(probe.frames)")
    probe.position = 51
    pump(0.5)
    precondition(abs(probe.frames[51]?.minY ?? .infinity) < 1)
    print("Reopened after reordering and removing the active reel")
    // Interrupt a moving pager before the panel's delayed orderOut. Reuse
    // the same cards, then prepend a post while the new selection settles.
    for n in 0..<12 {
        withAnimation(.spring(duration: 0.25)) { probe.position = 52 }
        pump(0.035)
        probe.shown = false
        probe.position = nil
        pump(0.025)
        probe.entries = [Entry(id: 52), Entry(id: 51)]
        probe.position = 51
        probe.shown = true
        pump(0.025)
        probe.entries.insert(Entry(id: 100 + n), at: 0)
        pump(0.18)
        precondition(probe.position == 51 && abs(probe.frames[51]?.minY ?? .infinity) < 1,
                     "Stale scroll after reopen #\(n): \(probe.frames)")
    }
    print("Rapid toggles during animated paging and incoming posts retained the requested page")
    let nav = Probe()
    nav.shown = false
    window.contentView = NSHostingView(rootView: ZStack(alignment: .top) {
        ReelPlaceholder().padding(.top, 56)
        TestNavigation(probe: nav)
    })
    pump(0.25)
    let loading = nav.capsuleFrames.last!
    precondition(loading.width > 0 && loading.height > 0)
    nav.shown = true
    pump(0.25)
    let initial = nav.capsuleFrames.last!
    precondition(abs(initial.maxX - loading.maxX) < 1 && abs(initial.minY - loading.minY) < 1)
    print("Feed header visible and aligned before the first post loads")
    nav.capsuleFrames.removeAll()
    nav.position = 1
    pump(0.32)
    let expanded = nav.capsuleFrames.last!
    precondition(abs(expanded.width - initial.width - 23) < 0.5)
    for page in [0, 1, 0, 1, 0] {
        nav.position = page
        pump(0.07)
    }
    pump(0.32)
    precondition(nav.capsuleFrames.allSatisfy { abs($0.maxX - initial.maxX) < 0.5 && $0.height == 26 },
                 "Navigation shifted during expansion: \(nav.capsuleFrames)")
    precondition(abs(nav.capsuleFrames.last!.width - initial.width) < 0.5)
    print("Navigation held its trailing edge through expansion and rapid reversals (\(nav.capsuleFrames.count) samples)")
    // A fractional screen-derived height used to shift the entire card by
    // more than the reply inset near the end of a long feed.
    for available in [783.2, 783.76] {
        let deep = Probe()
        deep.entries = (0..<65).map(Entry.init)
        window.setContentSize(NSSize(width: 460, height: available.rounded()))
        window.contentView = NSHostingView(rootView: TestFeed(probe: deep, available: available))
        pump(0.2)
        deep.position = 61
        pump(0.5)
        precondition(abs(deep.frames[61]!.minY) < 0.5)
        precondition(abs(available.rounded() - deep.replyFrames[61]!.maxY - 18.5) < 0.5)
    }
    print("Page 62 keeps its top alignment and 18.5pt reply inset at fractional heights")
    probe.position = 0
    let pager = ReelPager(items: [Entry(id: 0), Entry(id: 1)], width: 460, height: 560,
                          position: Binding(get: { probe.position }, set: { probe.position = $0 })) { item, _ in
        if item.id == 0 { LongPost(probe: probe) } else { Text("Next post") }
    }
    window.contentView = NSHostingView(rootView: pager)
    pump(0.25)
    let footer = probe.footer
    precondition(footer.maxY == 560 && probe.lastLine.minY > footer.maxY, "Unexpected layout: \(footer), \(probe.lastLine)")
    probe.readEnd = true
    pump(0.25)
    precondition(probe.position == 0 && probe.footer == footer && probe.lastLine.maxY <= footer.minY && probe.lastLine.minY >= 80,
                 "End of post inaccessible: \(probe.lastLine), \(probe.footer)")
    print("Long post scrolls above fixed reply composer")
    print("Reel pager passed initial layout, rapid reversals and last-page jump")
}
MainActor.assumeIsolated { exercise() }

func checkAnswerContinuity() throws {
    let data = Data(#"""
    {"ok":true,"post":{"id":"q","seq":1,"at":1,"updatedAt":2,"source":"agent","kind":"question",
      "status":"resolved","needsAnswer":false,"authorPane":"","authorName":"Demo","authorKind":"demo","cwd":"","project":"",
      "machine":"","title":"Choose","body":"","mentions":[],"tags":[],"userScore":0,"userUrgency":"","userReason":"",
      "media":[{"path":"a","displayPath":"a","kind":"image","machine":"","mime":"image/png"},
               {"path":"b","displayPath":"b","kind":"video","machine":"","mime":"video/mp4"}],
      "options":[{"key":"1","label":"A"},{"key":"2","label":"B"}],
      "replies":[{"id":"r","at":2,"author":"user","authorLabel":"You","body":"B","choiceKey":"2","via":"ui"},
                 {"id":"c","at":3,"author":"user","authorLabel":"You","body":"Comment","via":"ui"}]}}
    """#.utf8)
    let response = try JSONDecoder().decode(FeedReplyResponse.self, from: data)
    var question = response.post!
    question.status = "open"
    question.needsAnswer = true
    question.replies = []
    var first = question
    first.id = "first"
    var snapshot = FeedSnapshotResponse.empty
    snapshot.posts = [first, question]
    snapshot.confirm(nil, for: "q")
    precondition(snapshot.posts[1].needsAnswer == true)
    snapshot.confirm(response, for: "q")
    let confirmed = snapshot.posts[1]
    precondition(confirmed.needsAnswer == false && confirmed.selectedOption?.label == "B")
    precondition(confirmed.visualMedia == question.visualMedia)
    let order = snapshot.posts.map(\.id)
    precondition(order == ["first", "q"])
    snapshot.posts = [first, question]
    snapshot.confirm(response, for: "q")
    var next = FeedSnapshotResponse.empty
    next.overflow = ["q"]
    next.retainLoaded(from: snapshot)
    precondition(next.posts == [confirmed])
    precondition(stableReels(snapshot.posts, order: order) == [first, confirmed])
}
try checkAnswerContinuity()

// Unrelated agent wire types in Models.swift reference app-only services.
enum Profiles { static func spec(_ kind: String, _ profile: String?) -> String { kind } }
enum Machines { static func machine(of pane: String) -> String { "" } }

func checkFeedNotices() {
    var arrivals = ReelArrivals()
    arrivals.refresh(previous: ["a"], current: ["request", "a"], active: "a",
                     unseen: [], live: ["request"])
    precondition(arrivals.prompts == ["request"] && arrivals.posts.isEmpty)
    arrivals.refresh(previous: ["request", "a"], current: ["new", "request", "a", "old"],
                     active: "a", unseen: ["new", "old"], live: ["request"], overflow: ["old"])
    precondition(arrivals.prompts == ["request"] && arrivals.posts == ["new"])
    arrivals.visit("request", first: "new")
    precondition(arrivals.prompts.isEmpty && arrivals.posts == ["new"])
    arrivals.visit("new", first: "new")
    precondition(arrivals.posts.isEmpty)
    arrivals.refresh(previous: ["a"], current: ["b", "a"], active: "a", unseen: ["b"])
    precondition(arrivals.posts.isEmpty)
    arrivals.refresh(previous: ["b", "a"], current: ["request", "b", "a"], active: "a",
                     unseen: ["b"], live: ["request"])
    arrivals.refresh(previous: ["request", "b", "a"], current: ["b", "a"], active: "a", unseen: [])
    precondition(arrivals.prompts.isEmpty)
}
checkFeedNotices()
