// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "Reflex",
    platforms: [.macOS(.v26), .iOS(.v26)],
    products: [
        .library(name: "ReflexShared", targets: ["ReflexShared"]),
        .executable(name: "Reflex", targets: ["Reflex"]),
        .executable(name: "ReflexCamera", targets: ["ReflexCamera"]),
    ],
    dependencies: [
        .package(url: "https://github.com/migueldeicaza/SwiftTerm", exact: "1.20.0"),
        .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.10.0"),
    ],
    targets: [
        .target(
            name: "ReflexShared",
            path: "Sources/ReflexShared",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .executableTarget(
            name: "Reflex",
            dependencies: [
                "ReflexShared",
                .product(name: "SwiftTerm", package: "SwiftTerm"),
                .product(name: "Sparkle", package: "Sparkle", condition: .when(platforms: [.macOS])),
            ],
            path: "Sources/Reflex",
            swiftSettings: [.swiftLanguageMode(.v5)],
            // Sparkle.framework is embedded in Contents/Frameworks.
            linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"], .when(platforms: [.macOS]))]
        ),
        .executableTarget(
            name: "ReflexCamera",
            path: "Sources/ReflexCamera",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "TerminalLinkTests",
            dependencies: [.product(name: "SwiftTerm", package: "SwiftTerm")],
            path: "Tests/TerminalLinkTests",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "InlineEmulationTests",
            dependencies: [.product(name: "SwiftTerm", package: "SwiftTerm")],
            path: "Tests/InlineEmulationTests",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "VoiceLifecycleTests",
            dependencies: ["ReflexShared"],
            path: "Tests/VoiceLifecycleTests",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
