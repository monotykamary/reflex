import Foundation

// Cross-platform terminal themes (Ghostty format + curated built-ins).

public struct TermTheme: Equatable, Hashable, Codable, Identifiable, Sendable {
    public var name: String
    public var background: String
    public var foreground: String
    public var cursor: String
    public var selection: String
    public var palette: [String]

    public var id: String { name }

    public init(
        name: String,
        background: String,
        foreground: String,
        cursor: String,
        selection: String,
        palette: [String]
    ) {
        self.name = name
        self.background = background
        self.foreground = foreground
        self.cursor = cursor
        self.selection = selection
        self.palette = palette
    }

    public static func parse(name: String, text: String) -> TermTheme? {
        var t = TermTheme(
            name: name,
            background: "#1a1b26",
            foreground: "#c0caf5",
            cursor: "",
            selection: "#33467c",
            palette: TermTheme.tokyoNight.palette
        )
        var seen = false
        for raw in text.split(separator: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard !line.hasPrefix("#"), let eq = line.firstIndex(of: "=") else { continue }
            let key = line[..<eq].trimmingCharacters(in: .whitespaces)
            let value = line[line.index(after: eq)...].trimmingCharacters(in: .whitespaces)
            switch key {
            case "background": t.background = hex(value); seen = true
            case "foreground": t.foreground = hex(value)
            case "cursor-color": t.cursor = hex(value)
            case "selection-background": t.selection = hex(value)
            case "palette":
                let parts = value.split(separator: "=", maxSplits: 1)
                if parts.count == 2, let i = Int(parts[0].trimmingCharacters(in: .whitespaces)), (0..<16).contains(i) {
                    t.palette[i] = hex(String(parts[1]))
                }
            default: break
            }
        }
        if t.cursor.isEmpty { t.cursor = t.foreground }
        return seen ? t : nil
    }

    private static func hex(_ v: String) -> String {
        let s = v.trimmingCharacters(in: .whitespaces)
        return s.hasPrefix("#") ? s : "#" + s
    }

    public var isDark: Bool { MeniscusHex.luminance(background) < 0.5 }

    public static let tokyoNight = TermTheme(
        name: "TokyoNight", background: "#1a1b26", foreground: "#c0caf5", cursor: "#c0caf5", selection: "#33467c",
        palette: ["#15161e", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#a9b1d6",
                  "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5"])
    public static let tokyoNightStorm = TermTheme(
        name: "TokyoNight Storm", background: "#24283b", foreground: "#c0caf5", cursor: "#c0caf5", selection: "#364a82",
        palette: ["#1d202f", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#a9b1d6",
                  "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5"])
    public static let tokyoNightMoon = TermTheme(
        name: "TokyoNight Moon", background: "#222436", foreground: "#c8d3f5", cursor: "#c8d3f5", selection: "#2d3f76",
        palette: ["#1b1d2b", "#ff757f", "#c3e88d", "#ffc777", "#82aaff", "#c099ff", "#86e1fc", "#828bb8",
                  "#444a73", "#ff757f", "#c3e88d", "#ffc777", "#82aaff", "#c099ff", "#86e1fc", "#c8d3f5"])
    public static let tokyoNightDay = TermTheme(
        name: "TokyoNight Day", background: "#e1e2e7", foreground: "#3760bf", cursor: "#3760bf", selection: "#99a7df",
        palette: ["#e9e9ed", "#f52a65", "#587539", "#8c6c3e", "#2e7de9", "#9854f1", "#007197", "#6172b0",
                  "#a1a6c5", "#f52a65", "#587539", "#8c6c3e", "#2e7de9", "#9854f1", "#007197", "#3760bf"])
    public static let catppuccinMocha = TermTheme(
        name: "Catppuccin Mocha", background: "#1e1e2e", foreground: "#cdd6f4", cursor: "#f5e0dc", selection: "#585b70",
        palette: ["#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de",
                  "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8"])
    public static let catppuccinLatte = TermTheme(
        name: "Catppuccin Latte", background: "#eff1f5", foreground: "#4c4f69", cursor: "#dc8a78", selection: "#acb0be",
        palette: ["#5c5f77", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#acb0be",
                  "#6c6f85", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#bcc0cc"])
    public static let rosePine = TermTheme(
        name: "Rose Pine", background: "#191724", foreground: "#e0def4", cursor: "#524f67", selection: "#2a283e",
        palette: ["#26233a", "#eb6f92", "#31748f", "#f6c177", "#9ccfd8", "#c4a7e7", "#ebbcba", "#e0def4",
                  "#6e6a86", "#eb6f92", "#31748f", "#f6c177", "#9ccfd8", "#c4a7e7", "#ebbcba", "#e0def4"])
    public static let githubDark = TermTheme(
        name: "GitHub Dark Default", background: "#0d1117", foreground: "#e6edf3", cursor: "#58a6ff", selection: "#264f78",
        palette: ["#484f58", "#ff7b72", "#3fb950", "#d29922", "#58a6ff", "#bc8cff", "#39c5cf", "#b1bac4",
                  "#6e7681", "#ffa198", "#56d364", "#e3b341", "#79c0ff", "#d2a8ff", "#56d4dd", "#f0f6fc"])

    public static let builtIn: [TermTheme] = [
        tokyoNight, tokyoNightStorm, tokyoNightMoon, tokyoNightDay,
        catppuccinMocha, catppuccinLatte, rosePine, githubDark
    ]
}
