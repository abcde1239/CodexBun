import Foundation
import Security

// Registry calls and delegates share one serial queue. Foundation's WebSocket
// completion handlers hop to that queue before touching operation state.
final class LanSession: NSObject, URLSessionDataDelegate, URLSessionWebSocketDelegate, @unchecked Sendable {
  let isSocket: Bool
  private let target: LanTarget
  private let queue: DispatchQueue
  private let emit: (LanSession, LanEvent) -> Void
  private var session: URLSession?
  private var task: URLSessionTask?
  private var deadline: DispatchWorkItem?
  private var authenticated = false
  private var open = false
  private var closing = false
  private var response: HTTPURLResponse?
  private var body = Data()
  private var pendingBytes = 0
  private var pendingMessages = 0

  init(target: LanTarget, socket: Bool, queue: DispatchQueue, emit: @escaping (LanSession, LanEvent) -> Void) {
    self.target = target
    self.isSocket = socket
    self.queue = queue
    self.emit = emit
  }

  func start(_ request: URLRequest) {
    // A session owns exactly one operation and never shares credentials, cookies,
    // connection state, or cached responses with the rest of the application.
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCredentialStorage = nil
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.waitsForConnectivity = false
    configuration.connectionProxyDictionary = [
      "HTTPEnable": 0, "HTTPSEnable": 0, "SOCKSEnable": 0,
      "ProxyAutoConfigEnable": 0, "ProxyAutoDiscoveryEnable": 0,
    ]
    configuration.tlsMinimumSupportedProtocolVersion = .TLSv12
    configuration.timeoutIntervalForRequest = TimeInterval(LanLimits.requestSeconds)
    if !isSocket { configuration.timeoutIntervalForResource = TimeInterval(LanLimits.requestSeconds) }

    let delegates = OperationQueue()
    delegates.maxConcurrentOperationCount = 1
    delegates.underlyingQueue = queue
    let session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegates)
    self.session = session
    if isSocket {
      let socket = session.webSocketTask(with: request)
      socket.maximumMessageSize = LanLimits.message + 1
      task = socket
    } else {
      task = session.dataTask(with: request)
    }
    setDeadline(LanLimits.connectSeconds, .error)
    task?.resume()
  }

  func stop() {
    deadline?.cancel()
    deadline = nil
    task = nil
    session?.invalidateAndCancel()
    session = nil
    response = nil
    body = Data()
  }

  private func finish(_ event: LanEvent) {
    guard task != nil else { return }
    stop()
    emit(self, event)
  }

  private func setDeadline(_ seconds: Int, _ event: LanEvent) {
    deadline?.cancel()
    let item = DispatchWorkItem { [weak self] in self?.finish(event) }
    deadline = item
    queue.asyncAfter(deadline: .now() + .seconds(seconds), execute: item)
  }

  private func authenticate(
    _ challenge: URLAuthenticationChallenge,
    _ complete: (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let peer = challenge.protectionSpace
    guard task != nil, !peer.isProxy(), peer.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      peer.host == target.host, peer.port == target.port,
      let trust = peer.serverTrust, target.accepts(trust) else {
      complete(.cancelAuthenticationChallenge, nil)
      finish(.error)
      return
    }
    authenticated = true
    if !isSocket {
      deadline?.cancel()
      deadline = nil
    }
    complete(.useCredential, URLCredential(trust: trust))
  }

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    authenticate(challenge, completionHandler)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard task === self.task else { completionHandler(.cancelAuthenticationChallenge, nil); return }
    authenticate(challenge, completionHandler)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
    completionHandler(nil)
    if task === self.task { finish(.error) }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  needNewBodyStream completionHandler: @escaping @Sendable (InputStream?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                  completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
    guard dataTask === task, !isSocket, authenticated, let http = response as? HTTPURLResponse,
      (200...599).contains(http.statusCode), !(300...399).contains(http.statusCode) || http.statusCode == 304,
      dataTask.originalRequest?.httpMethod == "HEAD" || [204, 205, 304].contains(http.statusCode) ||
        http.expectedContentLength <= Int64(LanLimits.download),
      http.value(forHTTPHeaderField: "Content-Encoding").map({ value in
        value.split(separator: ",", omittingEmptySubsequences: false).allSatisfy {
          $0.trimmingCharacters(in: .whitespaces).lowercased() == "identity"
        }
      }) ?? true else {
      completionHandler(.cancel)
      if dataTask === task { finish(.error) }
      return
    }
    self.response = http
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard dataTask === task, !isSocket, response != nil else { return }
    guard data.count <= LanLimits.download - body.count else { finish(.error); return }
    body.append(data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
    guard task === self.task else { return }
    if isSocket {
      finish(closing ? .close(1006) : .error)
    } else if error == nil, let response {
      // Foundation combines duplicate HTTP header fields. Preserve the received
      // values (including Retry-After) in the pair-array expected by the bridge.
      let headers = response.allHeaderFields.map { [String(describing: $0.key), String(describing: $0.value)] }
      finish(.response(response.statusCode, headers, String(decoding: body, as: UTF8.self)))
    } else {
      finish(.error)
    }
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocolName: String?) {
    guard webSocketTask === task, !open, !closing else { return }
    // No application subprotocol or extensions are configured. When Foundation
    // exposes the upgrade response, reject any negotiated extension as well.
    let upgrade = webSocketTask.response as? HTTPURLResponse
    guard authenticated, protocolName == nil, upgrade?.value(forHTTPHeaderField: "Sec-WebSocket-Extensions") == nil
    else { finish(.error); return }
    deadline?.cancel()
    deadline = nil
    open = true
    emit(self, .open)
    receive(webSocketTask)
  }

  private func receive(_ socket: URLSessionWebSocketTask) {
    socket.receive { [weak self] result in
      guard let self else { return }
      self.queue.async {
        guard self.task === socket else { return }
        switch result {
        case let .success(message):
          guard !self.closing else { return }
          switch message {
          case let .string(text):
            guard text.utf8.count <= LanLimits.message else { self.close(1009); return }
            self.emit(self, .message(text))
            self.receive(socket)
          case .data:
            self.close(1003)
          @unknown default:
            self.finish(.error)
          }
        case let .failure(error):
          guard !self.closing else { return }
          if (error as? URLError)?.code == .dataLengthExceedsMaximum {
            self.close(1009)
          } else {
            // A receive can fail as a peer close arrives. Let the delegate report
            // its code first, but bound the wait if there is no terminal callback.
            self.setDeadline(LanLimits.closeSeconds, .error)
          }
        }
      }
    }
  }

  func send(_ text: String) -> Bool {
    guard open, !closing, let socket = task as? URLSessionWebSocketTask,
      pendingMessages < LanLimits.pendingMessages else { return false }
    let size = text.utf8.count
    guard size <= LanLimits.outbound - pendingBytes else { return false }
    pendingBytes += size
    pendingMessages += 1
    socket.send(.string(text)) { [weak self] error in
      guard let self else { return }
      self.queue.async {
        guard self.task === socket else { return }
        self.pendingBytes -= size
        self.pendingMessages -= 1
        if error != nil && !self.closing { self.setDeadline(LanLimits.closeSeconds, .error) }
      }
    }
    return true
  }

  func close(_ code: Int) {
    guard let socket = task as? URLSessionWebSocketTask, !closing else { return }
    guard open, let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: code) else {
      finish(.close(1006))
      return
    }
    closing = true
    setDeadline(LanLimits.closeSeconds, .close(1006))
    socket.cancel(with: closeCode, reason: nil)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                  didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    guard webSocketTask === task, open else { return }
    let code = closeCode.rawValue
    finish((1000...4999).contains(code) ? .close(code == 1005 ? 1000 : code) : .error)
  }
}
