// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RealtimeToursNative",
  platforms: [.macOS("26.0")],
  products: [
    .executable(name: "apple-places", targets: ["apple-places"]),
    .executable(name: "apple-lookaround", targets: ["apple-lookaround"]),
    .executable(name: "apple-directions", targets: ["apple-directions"]),
  ],
  targets: [
    .target(name: "MapKitSupport"),
    .executableTarget(name: "apple-places", dependencies: ["MapKitSupport"]),
    .executableTarget(name: "apple-lookaround", dependencies: ["MapKitSupport"]),
    .executableTarget(name: "apple-directions", dependencies: ["MapKitSupport"]),
  ]
)
