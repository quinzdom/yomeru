// swift-tools-version: 6.2
import PackageDescription

// The engine of Yomeru: no UIKit, tested on the Mac with `swift test`.
let package = Package(
    name: "Engine",
    platforms: [.iOS(.v26), .macOS(.v15)],
    products: [.library(name: "Engine", targets: ["Engine"])],
    targets: [
        // Optimised in debug builds too: the numeric loops run over 50,000 words.
        .target(name: "Engine", swiftSettings: [.unsafeFlags(["-O"], .when(configuration: .debug))]),
        .testTarget(name: "EngineTests", dependencies: ["Engine"], exclude: ["golden.json"]),
    ]
)
