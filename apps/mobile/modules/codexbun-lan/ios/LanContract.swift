import Foundation

// Keep these limits in sync with Android and the desktop relay.
enum LanLimits {
  static let operationsPerKind = 8
  static let upload = 8 * 1024 * 1024
  static let download = 16 * 1024 * 1024
  static let message = 8 * 1024 * 1024
  static let outbound = 16 * 1024
  static let pendingMessages = 16
  static let connectSeconds = 8
  static let requestSeconds = 75
  static let closeSeconds = 3
}

struct LanTarget: Sendable {
  let url: URL
  let host: String
  let port: Int
  let address: [UInt8]
  let pin: [UInt8]

  init?(_ raw: String, pin hex: String, scheme: String) {
    guard raw.utf16.count <= 8192, !raw.utf8.contains(where: {
      $0 <= 0x20 || $0 == 0x7f || $0 == 0x5c || $0 == 0x23
    }), raw.hasPrefix("\(scheme)://") else { return nil }

    let authority = raw.dropFirst(scheme.count + 3).prefix { $0 != "/" && $0 != "?" }
    let parts = authority.split(separator: ":", omittingEmptySubsequences: false)
    guard parts.count == 2, let port = Int(parts[1]), (1...65535).contains(port),
      String(port) == parts[1] else { return nil }
    let octets = parts[0].split(separator: ".", omittingEmptySubsequences: false)
    let address = octets.compactMap { UInt8($0) }
    guard octets.count == 4, address.count == 4,
      address.map({ String($0) }).joined(separator: ".") == parts[0],
      address[0] == 10 || (address[0] == 172 && (16...31).contains(address[1])) ||
        (address[0] == 192 && address[1] == 168),
      let url = URL(string: raw), url.scheme == scheme, url.host == String(parts[0]), url.port == port,
      url.user == nil, url.password == nil, url.fragment == nil else { return nil }

    let digits = Array(hex.utf8)
    guard digits.count == 64, digits.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { return nil }
    func nibble(_ digit: UInt8) -> UInt8 { digit <= 57 ? digit - 48 : digit - 87 }

    self.url = url
    self.host = String(parts[0])
    self.port = port
    self.address = address
    self.pin = stride(from: 0, to: digits.count, by: 2).map {
      (nibble(digits[$0]) << 4) | nibble(digits[$0 + 1])
    }
  }
}

private let controlledHeaders: Set<String> = [
  "host", "connection", "content-length", "transfer-encoding", "upgrade", "expect",
  "accept-encoding", "te", "trailer", "keep-alive",
]
private let tokenPunctuation = Set("!#$%&'*+-.^_`|~".utf8)

func lanHeaders(_ headers: [String: String]) -> [(name: String, value: String)]? {
  guard headers.count <= 32 else { return nil }
  var names: Set<String> = []
  var result = [(name: "Accept-Encoding", value: "identity")]
  for (name, value) in headers {
    let lower = name.lowercased()
    guard !name.isEmpty, name.utf8.count <= 128, value.utf8.count <= 8192,
      !controlledHeaders.contains(lower), !lower.hasPrefix("proxy-"), !lower.hasPrefix("sec-websocket-"),
      name.utf8.allSatisfy({
        (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || tokenPunctuation.contains($0)
      }), value.utf8.allSatisfy({ $0 == 9 || (32...126).contains($0) }),
      names.insert(lower).inserted else { return nil }
    result.append((name, value.trimmingCharacters(in: .whitespaces)))
  }
  return result
}

// Expo receives only these envelopes. Platform errors, URLs, and close reasons stay native.
enum LanEvent: Sendable {
  case response(Int, [[String]], String)
  case open
  case message(String)
  case close(Int)
  case error

  var terminal: Bool {
    switch self {
    case .open, .message: return false
    case .response, .close, .error: return true
    }
  }

  func payload(id: Int) -> [String: Any?] {
    switch self {
    case let .response(status, headers, body):
      return ["id": id, "type": "response", "status": status, "headers": headers, "body": body]
    case .open: return ["id": id, "type": "open"]
    case let .message(text): return ["id": id, "type": "message", "text": text]
    case let .close(code): return ["id": id, "type": "close", "code": code]
    case .error: return ["id": id, "type": "error"]
    }
  }
}
