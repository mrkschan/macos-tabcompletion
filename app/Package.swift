// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "SpellCheckerDaemon",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(
            name: "SpellCheckerDaemon",
            targets: ["SpellCheckerDaemon"]
        )
    ],
    targets: [
        .executableTarget(
            name: "SpellCheckerDaemon",
            path: "Sources/SpellCheckerDaemon",
            linkerSettings: [
                .linkedFramework("AppKit")
            ]
        )
    ]
)
