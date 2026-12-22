// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "ReflexiOSPackage",
    platforms: [.iOS(.v26)],
    products: [
        .library(name: "ReflexiOSKit", targets: ["ReflexiOSKit"]),
    ],
    dependencies: [
        .package(path: "../app"),
        .package(url: "https://github.com/migueldeicaza/SwiftTerm", exact: "1.20.0"),
    ],
    targets: [
        .target(
            name: "ReflexiOSKit",
            dependencies: [
                .product(name: "ReflexShared", package: "app"),
                .product(name: "SwiftTerm", package: "SwiftTerm"),
            ],
            path: "ReflexiOS",
            exclude: [
                "App/ReflexiOSApp.swift",
                "Generated",
                "Resources",
            ],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
