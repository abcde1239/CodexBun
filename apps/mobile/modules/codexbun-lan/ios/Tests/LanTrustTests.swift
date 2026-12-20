import CryptoKit
import Foundation
import Security
import XCTest
@testable import CodexBunLanTrust

final class LanTrustTests: XCTestCase {
  private let host = "192.168.0.42"

  func testPinnedLeafIsScopedToTheIPAndValidityInterval() throws {
    let leaf = try certificate(san: "IP:\(host)")
    XCTAssertTrue(try accepts(leaf))
    XCTAssertFalse(try accepts(leaf, pin: String(repeating: "0", count: 64)))
    XCTAssertFalse(try accepts(leaf, host: "192.168.0.43"))
    XCTAssertFalse(try accepts(leaf, date: Date().addingTimeInterval(2 * 86_400)))
  }

  func testMatchingDNSNameOrCommonNameIsNotAnIPSAN() throws {
    let leaf = try certificate(san: "DNS:\(host),IP:192.168.0.43")
    XCTAssertFalse(try accepts(leaf))
  }

  func testPinDoesNotReplaceTheSelfSignatureCheck() throws {
    var leaf = try certificate(san: "IP:\(host)")
    leaf[leaf.index(before: leaf.endIndex)] ^= 1
    // Hash the altered leaf to exercise signature verification, not the pin mismatch path.
    XCTAssertFalse(try accepts(leaf))
  }

  private func accepts(_ der: Data, host: String? = nil, pin: String? = nil, date: Date = Date()) throws -> Bool {
    let host = host ?? self.host
    let pin = pin ?? SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
    let target = try XCTUnwrap(LanTarget("https://\(host):443", pin: pin, scheme: "https"))
    let leaf = try XCTUnwrap(SecCertificateCreateWithData(nil, der as CFData))
    var trust: SecTrust?
    XCTAssertEqual(SecTrustCreateWithCertificates(leaf, SecPolicyCreateSSL(true, host as CFString), &trust), errSecSuccess)
    let evaluation = try XCTUnwrap(trust)
    XCTAssertEqual(SecTrustSetVerifyDate(evaluation, date as CFDate), errSecSuccess)
    return target.accepts(evaluation)
  }

  private func certificate(san: String) throws -> Data {
    let files = FileManager.default
    let directory = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try files.createDirectory(at: directory, withIntermediateDirectories: false,
                              attributes: [.posixPermissions: 0o700])
    defer { try? files.removeItem(at: directory) }
    let config = directory.appendingPathComponent("openssl.cnf")
    let output = directory.appendingPathComponent("leaf.der")
    try """
    [req]
    prompt = no
    distinguished_name = dn
    x509_extensions = extensions
    [dn]
    CN = \(host)
    [extensions]
    basicConstraints = critical,CA:FALSE
    keyUsage = critical,digitalSignature,keyEncipherment
    extendedKeyUsage = serverAuth
    subjectAltName = \(san)
    """.write(to: config, atomically: true, encoding: .utf8)

    let openssl = Process()
    openssl.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
    openssl.arguments = [
      "req", "-new", "-x509", "-sha256", "-days", "1", "-newkey", "rsa:2048", "-nodes",
      "-config", config.path, "-keyout", directory.appendingPathComponent("key.pem").path,
      "-outform", "DER", "-out", output.path,
    ]
    openssl.standardError = FileHandle.nullDevice
    try openssl.run()
    openssl.waitUntilExit()
    XCTAssertEqual(openssl.terminationStatus, 0, "OpenSSL could not generate the ephemeral test leaf")
    return try Data(contentsOf: output)
  }
}
