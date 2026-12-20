import CryptoKit
import Foundation
import Security

extension LanTarget {
  func accepts(_ trust: SecTrust) -> Bool {
    // Never fetch intermediates or consult the system store for the acceptance decision.
    guard SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
      let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], chain.count == 1,
      let leaf = chain.first else { return false }
    let der = SecCertificateCopyData(leaf) as Data
    guard der.count <= 16 * 1024,
      zip(SHA256.hash(data: der), pin).reduce(UInt8(0), { $0 | ($1.0 ^ $1.1) }) == 0,
      let issuer = SecCertificateCopyNormalizedIssuerSequence(leaf),
      let subject = SecCertificateCopyNormalizedSubjectSequence(leaf), CFEqual(issuer, subject),
      verifyLanLeaf(der, certificate: leaf, address: address),
      SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString)) == errSecSuccess,
      SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
      SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess else { return false }
    // The SSL policy still checks certificate validity and server usage. The sole
    // trust anchor is this operation's verified leaf, not a device-wide exception.
    return SecTrustEvaluateWithError(trust, nil)
  }
}

// An explicit anchor doesn't prove its own signature. The platform hostname policy
// can also match a dNSName, so check the raw iPAddress SAN independently. Use Security
// for signature verification; parse only the fields needed for those two checks.
private func verifyLanLeaf(_ der: Data, certificate: SecCertificate, address: [UInt8]) -> Bool {
  var root = DER(der[...])
  guard let cert = root.take(0x30), root.done else { return false }
  var fields = DER(cert.body)
  guard let tbs = fields.take(0x30), let algorithm = fields.take(0x30),
    let signature = fields.take(0x03), signature.body.first == 0, fields.done,
    let key = SecCertificateCopyKey(certificate) else { return false }

  var signed = DER(tbs.body)
  guard signed.take(0xa0) != nil, signed.take(0x02) != nil,
    signed.take(0x30)?.body == algorithm.body,
    // issuer, validity, subject, SubjectPublicKeyInfo
    (0..<4).allSatisfy({ _ in signed.take(0x30) != nil }) else { return false }
  _ = signed.take(0x81) // optional issuerUniqueID
  _ = signed.take(0x82) // optional subjectUniqueID
  guard let extensions = signed.take(0xa3), signed.done, hasIPSAN(extensions.body, address) else {
    return false
  }

  var identifier = DER(algorithm.body)
  // The desktop relay emits sha256WithRSAEncryption (PKCS#1 v1.5).
  guard let oid = identifier.take(0x06), oid.body.elementsEqual([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    identifier.done || (identifier.take(0x05)?.body.isEmpty == true && identifier.done) else { return false }
  return SecKeyVerifySignature(key, .rsaSignatureMessagePKCS1v15SHA256,
    Data(tbs.encoded) as CFData, Data(signature.body.dropFirst()) as CFData, nil)
}

private func hasIPSAN(_ wrapper: Data.SubSequence, _ address: [UInt8]) -> Bool {
  var wrapped = DER(wrapper)
  guard let sequence = wrapped.take(0x30), wrapped.done else { return false }
  var extensions = DER(sequence.body)
  var matched: Bool? = nil
  while !extensions.done {
    guard let next = extensions.take(0x30) else { return false }
    var field = DER(next.body)
    guard let oid = field.take(0x06) else { return false }
    _ = field.take(0x01) // optional critical flag
    guard let value = field.take(0x04), field.done else { return false }
    guard oid.body.elementsEqual([0x55, 0x1d, 0x11]) else { continue }
    guard matched == nil else { return false }
    var san = DER(value.body)
    guard let list = san.take(0x30), san.done else { return false }
    var names = DER(list.body)
    matched = false
    while !names.done {
      guard let name = names.take() else { return false }
      if name.tag == 0x87 && name.body.elementsEqual(address) { matched = true }
    }
  }
  return matched == true
}

private struct DER {
  private var bytes: Data.SubSequence
  var done: Bool { bytes.isEmpty }

  init(_ bytes: Data.SubSequence) { self.bytes = bytes }

  mutating func take(_ expected: UInt8? = nil) -> (tag: UInt8, body: Data.SubSequence, encoded: Data.SubSequence)? {
    guard bytes.count >= 2, let tag = bytes.first, tag & 0x1f != 0x1f,
      expected == nil || tag == expected else { return nil }
    let start = bytes.startIndex
    var cursor = start + 2
    var length = Int(bytes[start + 1])
    if length >= 0x80 {
      let count = length & 0x7f
      guard (1...2).contains(count), count <= bytes.endIndex - cursor, bytes[cursor] != 0 else { return nil }
      length = 0
      for _ in 0..<count {
        length = (length << 8) | Int(bytes[cursor])
        cursor += 1
      }
      guard length >= 0x80 else { return nil }
    }
    guard length <= bytes.endIndex - cursor else { return nil }
    let end = cursor + length
    let result = (tag, bytes[cursor..<end], bytes[start..<end])
    bytes = bytes[end...]
    return result
  }
}
