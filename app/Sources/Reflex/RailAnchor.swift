import AppKit

/// Keep the user's display preference even when a mirror temporarily removes it
/// from NSScreen.screens. The vertical coordinate is relative to the usable area.
struct RailAnchor {
    private let display: CGDirectDisplayID?
    private let fromTop: CGFloat

    init(display: CGDirectDisplayID? = nil, visibleFrame: CGRect = .zero, y: CGFloat = 0) {
        self.display = display
        fromTop = visibleFrame.height > 0 ? min(1, max(0, (visibleFrame.maxY - y) / visibleFrame.height)) : 0.5
    }

    func screenIndex(in displays: [CGDirectDisplayID?], mirror: (CGDirectDisplayID) -> CGDirectDisplayID) -> Int? {
        guard let display else { return nil }
        if let index = displays.firstIndex(of: display) { return index }
        let primary = mirror(display)
        return primary == kCGNullDirectDisplay ? nil : displays.firstIndex(of: primary)
    }

    @MainActor var screen: NSScreen? {
        let live = NSScreen.screens
        if let index = screenIndex(in: live.map(\.cgDirectDisplayID), mirror: CGDisplayMirrorsDisplay) {
            return live[index]
        }
        return NSScreen.main ?? live.first
    }

    func offset(in frame: CGRect) -> CGFloat { (frame.height * fromTop).rounded() }

    static func edgeWindow(in frame: CGRect, width: CGFloat, inset: CGFloat = 0) -> CGRect {
        CGRect(x: frame.maxX - width - inset, y: frame.minY, width: width, height: frame.height)
    }

    func card(in frame: CGRect, size: CGSize, gutter: CGFloat) -> CGRect {
        let height = min(size.height, frame.height)
        let y = frame.maxY - offset(in: frame) - height / 2
        return CGRect(x: (frame.maxX - gutter + 16 - size.width).rounded(),
                      y: min(max(y, frame.minY), frame.maxY - height).rounded(),
                      width: size.width, height: height)
    }
}
