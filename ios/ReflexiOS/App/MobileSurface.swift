import Combine
import ReflexShared
import SwiftUI

// The payload deliberately excludes credentials, desktop URLs and terminal data.
struct MobileSurface: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.tabVisible) private var tabVisible
    @Environment(\.floatingMenuInset) private var menuInset
    let snapshot: [String: Any]
    var hidden = false
    var onEditing: ((UIView?) -> Void)? = nil
    let dispatch: ([String: String]) -> Void

    var body: some View {
        #if SWIFT_PACKAGE
        ContentUnavailableView("Requires the Reflex iOS workspace", systemImage: "iphone")
        #else
        let payload = menuInset > 0 ? snapshot.merging(["menuInset": menuInset]) { _, value in value } : snapshot
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: .sortedKeys) {
            ReactSurface(json: String(decoding: data, as: UTF8.self),
                         animate: snapshot["screen"] as? String != "navigation", hidden: hidden || !tabVisible,
                         onEditing: onEditing, dispatch: dispatch)
                .background(hidden || snapshot["floating"] as? Bool == true ? Color.clear : MeniscusPalette.canvasBg(scheme))
        }
        #endif
    }
}

#if !SWIFT_PACKAGE
private struct ReactSurface: UIViewRepresentable {
    let json: String
    let animate: Bool
    let hidden: Bool
    let onEditing: ((UIView?) -> Void)?
    let dispatch: ([String: String]) -> Void

    final class Coordinator {
        var editing: AnyCancellable?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> ReflexRootView {
        let root = ReflexRootView(snapshot: json, animate: animate)
        if let onEditing {
            // Only observe inputs in this surface, even with multiple windows.
            let center = NotificationCenter.default
            context.coordinator.editing = center.publisher(for: UITextView.textDidBeginEditingNotification)
                .merge(with: center.publisher(for: UITextView.textDidEndEditingNotification),
                       center.publisher(for: UITextField.textDidBeginEditingNotification),
                       center.publisher(for: UITextField.textDidEndEditingNotification))
                .sink { [weak root] event in
                    guard let root, let view = event.object as? UIView, view.isDescendant(of: root) else { return }
                    let began = event.name == UITextView.textDidBeginEditingNotification ||
                                event.name == UITextField.textDidBeginEditingNotification
                    onEditing(began ? view : nil)
                }
        }
        return root
    }

    func updateUIView(_ view: ReflexRootView, context: Context) {
        view.setContentHidden(hidden)
        view.onAction = { raw in
            if let action = try? JSONDecoder().decode([String: String].self, from: Data(raw.utf8)) {
                dispatch(action)
            }
        }
        view.updateSnapshot(json)
    }

    static func dismantleUIView(_ view: ReflexRootView, coordinator: Coordinator) {
        coordinator.editing?.cancel()
        view.onAction = nil
    }
}
#endif
