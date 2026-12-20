import ExpoModulesCore
import Foundation

public final class LanModule: Module {
  private let queue = DispatchQueue(label: "dev.codexbun.lan")
  private var operations: [Int: LanSession] = [:]
  private var destroyed = false

  public func definition() -> ModuleDefinition {
    Name("CodexBunLan")
    Events("lanEvent")

    Function("startRequest") { (id: Int, url: String, pin: String, method: String,
                                 headers: [String: String], body: String?) -> Bool in
      guard let target = LanTarget(url, pin: pin, scheme: "https"),
        var request = self.request(for: target, headers: headers) else { return false }
      switch method {
      case "GET", "HEAD":
        guard body == nil else { return false }
      case "POST", "PUT", "PATCH", "DELETE", "OPTIONS":
        if body != nil || ["POST", "PUT", "PATCH"].contains(method) {
          let text = body ?? ""
          guard text.utf8.count <= LanLimits.upload else { return false }
          request.httpBody = Data(text.utf8)
        }
      default: return false
      }
      request.httpMethod = method
      return self.start(id, target: target, request: request, socket: false)
    }

    Function("cancelRequest") { (id: Int) in
      self.queue.sync {
        guard let operation = self.operations[id], !operation.isSocket else { return }
        self.operations[id] = nil
        operation.stop()
      }
    }

    Function("startSocket") { (id: Int, url: String, pin: String, headers: [String: String]) -> Bool in
      guard let target = LanTarget(url, pin: pin, scheme: "wss"),
        let request = self.request(for: target, headers: headers) else { return false }
      return self.start(id, target: target, request: request, socket: true)
    }

    Function("sendText") { (id: Int, text: String) -> Bool in
      self.queue.sync { self.operations[id]?.send(text) ?? false }
    }

    Function("closeSocket") { (id: Int, code: Int) -> Void in
      self.queue.sync {
        guard let operation = self.operations[id] else { return }
        operation.close((3000...4999).contains(code) ? code : 1000)
      }
    }

    OnDestroy {
      self.queue.sync {
        self.destroyed = true
        let active = self.operations.values
        self.operations.removeAll()
        for operation in active { operation.stop() }
      }
    }
  }

  private func request(for target: LanTarget, headers: [String: String]) -> URLRequest? {
    guard let headers = lanHeaders(headers) else { return nil }
    var request = URLRequest(url: target.url, cachePolicy: .reloadIgnoringLocalCacheData)
    request.httpShouldHandleCookies = false
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    return request
  }

  private func start(_ id: Int, target: LanTarget, request: URLRequest, socket: Bool) -> Bool {
    queue.sync {
      guard !destroyed, id > 0, id <= Int(Int32.max), operations[id] == nil,
        operations.values.filter({ $0.isSocket == socket }).count < LanLimits.operationsPerKind else { return false }
      let operation = LanSession(target: target, socket: socket, queue: queue) { [weak self] operation, event in
        guard let self, self.operations[id] === operation else { return }
        if event.terminal { self.operations[id] = nil }
        self.sendEvent("lanEvent", event.payload(id: id))
      }
      operations[id] = operation
      operation.start(request)
      return true
    }
  }
}
