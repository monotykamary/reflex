import ReflexShared
import SwiftUI

// The payload deliberately excludes credentials, desktop URLs and terminal data.
struct MobileSurface: View {
    @Environment(\.colorScheme) private var scheme
    let snapshot: [String: Any]
    let dispatch: ([String: String]) -> Void

    var body: some View {
        #if SWIFT_PACKAGE
        ContentUnavailableView("Requires the Reflex iOS workspace", systemImage: "iphone")
        #else
        if let data = try? JSONSerialization.data(withJSONObject: snapshot, options: .sortedKeys) {
            ReactSurface(json: String(decoding: data, as: UTF8.self), dispatch: dispatch)
                .background(MeniscusPalette.canvasBg(scheme))
        }
        #endif
    }
}

#if !SWIFT_PACKAGE
private struct ReactSurface: UIViewRepresentable {
    let json: String
    let dispatch: ([String: String]) -> Void

    func makeUIView(context: Context) -> ReflexRootView {
        ReflexRootView(snapshot: json)
    }

    func updateUIView(_ view: ReflexRootView, context: Context) {
        view.onAction = { raw in
            if let action = try? JSONDecoder().decode([String: String].self, from: Data(raw.utf8)) {
                dispatch(action)
            }
        }
        view.updateSnapshot(json)
    }

    static func dismantleUIView(_ view: ReflexRootView, coordinator: ()) {
        view.onAction = nil
    }
}
#endif
