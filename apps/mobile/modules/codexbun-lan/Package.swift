// swift-tools-version: 6.0
import PackageDescription

// Apple-runner trust tests only. CocoaPods does not use this manifest.
let package = Package(
  name: "CodexBunLanTrust",
  platforms: [.macOS(.v13)],
  targets: [
    .target(
      name: "CodexBunLanTrust",
      path: "ios",
      exclude: ["CodexBunLan.podspec", "LanModule.swift", "LanSession.swift", "Tests"],
      sources: ["LanContract.swift", "LanTrust.swift"]
    ),
    .testTarget(name: "CodexBunLanTrustTests", dependencies: ["CodexBunLanTrust"], path: "ios/Tests"),
  ]
)
