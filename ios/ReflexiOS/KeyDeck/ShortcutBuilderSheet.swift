import ReflexShared
import SwiftUI

// Custom Shortcut Builder Sheet (docs/mobile-nimvo-ux-spec.md Section 3.6 — shortcut.webp spec).
// Includes Hold modifier keycaps, segmented ABC | 123 | Keys | F1-F19 | Numpad selector,
// multi-step chord steps (+ Add a step), live preview + "Try it", custom label, and reorder list.

public struct ShortcutBuilderSheet: View {
    @ObservedObject public var state: KeyDeckState
    public var mode: KeyDeckMode
    public var onTry: (CustomShortcut) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    private enum KeyCategory: String, CaseIterable, Identifiable {
        case abc = "ABC"
        case numbers = "123"
        case keys = "Keys"
        case fn = "F1–F19"
        case numpad = "Numpad"
        var id: String { rawValue }
    }

    @State private var category: KeyCategory = .abc
    @State private var activeMods: Set<ModifierKind> = []
    @State private var selectedKey: (key: String, code: String, display: String) = ("l", "KeyL", "L")
    @State private var priorSteps: [ShortcutStep] = []
    @State private var customLabel: String = ""
    @State private var triedPulse = false

    public init(state: KeyDeckState, mode: KeyDeckMode, onTry: @escaping (CustomShortcut) -> Void) {
        self.state = state
        self.mode = mode
        _activeMods = State(initialValue: mode == .terminal ? [] : [.command])
        self.onTry = onTry
    }

    private var currentStep: ShortcutStep {
        let order: [ModifierKind] = [.function, .control, .option, .shift, .command]
        return ShortcutStep(
            modifiers: order.filter { activeMods.contains($0) },
            key: selectedKey.key,
            code: selectedKey.code,
            displayKey: selectedKey.display
        )
    }

    private var draftShortcut: CustomShortcut {
        CustomShortcut(
            label: customLabel.trimmingCharacters(in: .whitespacesAndNewlines),
            steps: priorSteps + [currentStep]
        )
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    // Live Preview Pill + Try It
                    HStack(spacing: 12) {
                        HStack(spacing: 6) {
                            ForEach(draftShortcut.steps) { step in
                                Text(step.formattedChord)
                                    .font(.system(size: 16, weight: .bold, design: .rounded))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(Tone.keyPressedGlow, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                            }
                            if !customLabel.trimmingCharacters(in: .whitespaces).isEmpty {
                                Text("(\(customLabel))")
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Button {
                            MeniscusHaptics.shared.modifierToggle()
                            triedPulse.toggle()
                            onTry(draftShortcut)
                        } label: {
                            Label("Try it", systemImage: "play.fill")
                                .font(.system(size: 13, weight: .semibold))
                                .padding(.horizontal, 14)
                                .frame(height: 34)
                                .meniscusGlassCapsule(tint: Tone.working.opacity(0.25), interactive: true)
                        }
                        .buttonStyle(Pressable())
                    }
                    .padding(14)
                    .meniscusContentCard(radius: 16)

                    // Hold Modifier Row (5 tactile keycaps in recessed well)
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Hold")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(.secondary)

                        HStack(spacing: 6) {
                            ForEach([ModifierKind.function, .control, .option, .shift, .command], id: \.self) { mod in
                                let on = activeMods.contains(mod)
                                Button {
                                    MeniscusHaptics.shared.modifierToggle()
                                    if on { activeMods.remove(mod) } else { activeMods.insert(mod) }
                                } label: {
                                    VStack(spacing: 3) {
                                        Text(mod == .function ? "🌐" : mod.symbol)
                                            .font(.system(size: 15, weight: .semibold, design: .rounded))
                                        Text(mod.wordLabel)
                                            .font(.system(size: 9.5, weight: .medium, design: .rounded))
                                            .lineLimit(1)
                                    }
                                    .foregroundStyle(on ? .white : MeniscusPalette.keyLegendPrimary(scheme))
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 50)
                                    .background(
                                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                                            .fill(on ? Tone.keyPressedGlow : MeniscusPalette.keyModFill(scheme))
                                    )
                                    .shadow(color: on ? Tone.keyPressedGlow.opacity(0.5) : .clear, radius: 10)
                                }
                                .buttonStyle(Pressable())
                            }
                        }
                        .padding(6)
                        .meniscusKeywell(radius: 14)
                    }

                    // Then Press Segmented Picker + Miniature Mac Keycaps
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("Then press")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button {
                                MeniscusHaptics.shared.keyTap()
                                priorSteps.append(currentStep)
                                activeMods.removeAll()
                            } label: {
                                Label("Add a step", systemImage: "plus.circle.fill")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(Tone.working)
                            }
                        }

                        Picker("Category", selection: $category) {
                            ForEach(KeyCategory.allCases) { c in
                                Text(c.rawValue).tag(c)
                            }
                        }
                        .pickerStyle(.segmented)

                        keyPickerGrid
                            .padding(8)
                            .meniscusKeywell(radius: 14)

                        if !priorSteps.isEmpty {
                            HStack {
                                Text("Multi-step chord (\(priorSteps.count + 1) steps)")
                                    .font(.system(size: 12))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button("Clear steps", role: .destructive) {
                                    priorSteps.removeAll()
                                }
                                .font(.system(size: 12, weight: .medium))
                            }
                        }
                    }

                    // Optional Button Label
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Button label (optional)")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                        TextField("e.g. URL, Homerow, Right ½", text: $customLabel)
                            .textFieldStyle(.plain)
                            .padding(.horizontal, 12)
                            .frame(height: 40)
                            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    }

                    // Saved Toolbar Shortcuts (Reorderable & Deletable)
                    if !state.userShortcuts.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Saved toolbar shortcuts")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                            ForEach(state.userShortcuts) { sc in
                                HStack {
                                    Text(sc.displayLabel)
                                        .font(.system(size: 13.5, weight: .semibold))
                                    Spacer()
                                    Text(sc.steps.map(\.formattedChord).joined(separator: " → "))
                                        .font(Type.mono)
                                        .foregroundStyle(.secondary)
                                    Button(role: .destructive) {
                                        state.removeShortcut(id: sc.id)
                                    } label: {
                                        Image(systemName: "trash")
                                            .font(.system(size: 12))
                                            .foregroundStyle(.red.opacity(0.8))
                                    }
                                    .padding(.leading, 8)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 10)
                                .meniscusContentCard(radius: 12)
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
            .navigationTitle("New shortcut")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        state.addShortcut(draftShortcut)
                        MeniscusHaptics.shared.dictationCommit()
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDetents([.large])
    }

    private var categoryChoices: [(key: String, code: String, display: String)] {
        switch category {
        case .abc:
            return Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ").map { ch in
                (String(ch).lowercased(), "Key\(ch)", String(ch))
            }
        case .numbers:
            return [
                ("1", "Digit1", "1"), ("2", "Digit2", "2"), ("3", "Digit3", "3"), ("4", "Digit4", "4"), ("5", "Digit5", "5"),
                ("6", "Digit6", "6"), ("7", "Digit7", "7"), ("8", "Digit8", "8"), ("9", "Digit9", "9"), ("0", "Digit0", "0"),
                ("-", "Minus", "-"), ("=", "Equal", "="), ("[", "BracketLeft", "["), ("]", "BracketRight", "]"),
                ("\\", "Backslash", "\\"), (";", "Semicolon", ";"), ("'", "Quote", "'"), (",", "Comma", ","), (".", "Period", "."), ("/", "Slash", "/"),
            ]
        case .keys:
            return [
                ("Escape", "Escape", "esc"), ("Tab", "Tab", "tab"), (" ", "Space", "space"), ("Enter", "Enter", "return"),
                ("Backspace", "Backspace", "delete"), ("Delete", "Delete", "⌦"), ("Home", "Home", "↖ home"), ("End", "End", "↘ end"),
                ("PageUp", "PageUp", "⇞ pg up"), ("PageDown", "PageDown", "⇟ pg dn"),
                ("ArrowLeft", "ArrowLeft", "←"), ("ArrowUp", "ArrowUp", "↑"), ("ArrowDown", "ArrowDown", "↓"), ("ArrowRight", "ArrowRight", "→"),
            ]
        case .fn:
            return (1...19).map { ("F\($0)", "F\($0)", "F\($0)") }
        case .numpad:
            return [
                ("0", "Numpad0", "0"), ("1", "Numpad1", "1"), ("2", "Numpad2", "2"), ("3", "Numpad3", "3"),
                ("4", "Numpad4", "4"), ("5", "Numpad5", "5"), ("6", "Numpad6", "6"), ("7", "Numpad7", "7"),
                ("8", "Numpad8", "8"), ("9", "Numpad9", "9"), (".", "NumpadDecimal", "."), ("Enter", "NumpadEnter", "⌤"),
                ("+", "NumpadAdd", "+"), ("-", "NumpadSubtract", "-"), ("*", "NumpadMultiply", "*"), ("/", "NumpadDivide", "/"),
            ]
        }
    }

    private var keyPickerGrid: some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 5), count: category == .keys ? 4 : 6)
        return LazyVGrid(columns: cols, spacing: 5) {
            ForEach(categoryChoices, id: \.code) { choice in
                let on = selectedKey.code == choice.code
                Button {
                    MeniscusHaptics.shared.keyTap()
                    selectedKey = choice
                } label: {
                    Text(choice.display)
                        .font(.system(size: category == .keys ? 11.5 : 14, weight: .semibold, design: .rounded))
                        .foregroundStyle(on ? .white : MeniscusPalette.keyLegendPrimary(scheme))
                        .frame(maxWidth: .infinity)
                        .frame(height: 36)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(on ? Tone.keyPressedGlow : MeniscusPalette.keyFill(scheme))
                        )
                        .shadow(color: on ? Tone.keyPressedGlow.opacity(0.45) : .clear, radius: 8)
                }
                .buttonStyle(Pressable())
            }
        }
    }
}
