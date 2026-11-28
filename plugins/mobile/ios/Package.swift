// swift-tools-version:5.9
// SPDX-License-Identifier: GPL-3.0-or-later
import PackageDescription

let package = Package(
    name: "tauri-plugin-termwire-mobile",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "tauri-plugin-termwire-mobile", type: .static, targets: ["TermwireMobile"])
    ],
    dependencies: [
        .package(name: "Tauri", path: "../.tauri/tauri-api")
    ],
    targets: [
        .target(
            name: "TermwireMobile",
            dependencies: [.byName(name: "Tauri")],
            path: "Sources"
        )
    ]
)
