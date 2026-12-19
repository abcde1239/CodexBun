package dev.codexbun.lan

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.io.IOException
import java.util.Locale
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

private const val EVENT = "lanEvent"
private const val MAX_REQUESTS = 8
private const val MAX_SOCKETS = 8
// Current phone relay accepts text WS input up to 16 KiB; attachments use HTTPS.
private const val MAX_OUTBOUND_MESSAGE = 16 * 1024
private val noRequestBody = setOf("GET", "HEAD")
private val requiresRequestBody = setOf("POST", "PUT", "PATCH")
private val allowedMethods = noRequestBody + requiresRequestBody + setOf("DELETE", "OPTIONS")
private val controlledHeaders = setOf(
  "host", "connection", "content-length", "transfer-encoding", "upgrade", "expect",
  "accept-encoding", "te", "trailer", "keep-alive",
)

class LanModule : Module() {
  private class LiveSocket {
    lateinit var socket: WebSocket
    var open = false
    var closing = false
    var closeTimer: ScheduledFuture<*>? = null
  }

  private val lock = Any()
  private val client = dedicatedClient()
  private val requests = mutableMapOf<Int, Call>()
  private val sockets = mutableMapOf<Int, LiveSocket>()
  private val closeTimers = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
  private var destroyed = false

  override fun definition() = ModuleDefinition {
    Name("CodexBunLan")
    Events(EVENT)
    Function("startRequest") { id: Int, url: String, pin: String, method: String, headers: Map<String, String>, body: String? ->
      safe { startRequest(id, LanTarget(url, pin, false), method, headers, body) }
    }
    Function("cancelRequest") { id: Int -> cancelRequest(id) }
    Function("startSocket") { id: Int, url: String, pin: String, headers: Map<String, String> ->
      safe { startSocket(id, LanTarget(url, pin, true), headers) }
    }
    Function("sendText") { id: Int, text: String -> safe { sendText(id, text) } }
    Function("closeSocket") { id: Int, code: Int ->
      val state = synchronized(lock) { sockets[id] }
      if (state != null) closeSocket(id, state, if (code in 3000..4999) code else 1000)
      Unit
    }
    OnDestroy { dispose() }
  }

  private fun safe(operation: () -> Boolean): Boolean = try { operation() } catch (_: Exception) { false }

  private fun newRequest(target: LanTarget, headers: Map<String, String>): Request.Builder {
    require(headers.size <= 32)
    val request = Request.Builder().url(target.url).header("Accept-Encoding", "identity")
    for ((name, value) in headers) {
      val lower = name.lowercase(Locale.ROOT)
      require(name.length <= 128 && value.length <= 8192 && lower !in controlledHeaders &&
        !lower.startsWith("proxy-") && !lower.startsWith("sec-websocket-"))
      request.addHeader(name, value)
    }
    return request
  }

  private fun startRequest(
    id: Int, target: LanTarget, method: String, headers: Map<String, String>, body: String?,
  ): Boolean = synchronized(lock) {
    if (!freeId(id) || requests.size >= MAX_REQUESTS) return false
    require(method in allowedMethods && !(body != null && method in noRequestBody))
    require(body == null || body.length <= MAX_UPLOAD)
    val bytes = (body ?: if (method in requiresRequestBody) "" else null)?.toByteArray(Charsets.UTF_8)
    require(bytes == null || bytes.size <= MAX_UPLOAD)
    val request = newRequest(target, headers).method(method, bytes?.toRequestBody()).build()
    val call = client.forTarget(target).newCall(request)
    // The JS caller's signal normally cancels first (history 36 s; attachments 60 s).
    call.timeout().timeout(75, TimeUnit.SECONDS)
    requests[id] = call
    try {
      call.enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = finishRequest(id, call, "error")
        override fun onResponse(call: Call, response: Response) {
          try {
            val fields = response.use { readResponse(it) }
            finishRequest(id, call, "response", fields)
          } catch (_: Exception) {
            finishRequest(id, call, "error")
          }
        }
      })
      true
    } catch (_: Exception) {
      requests.remove(id)
      call.cancel()
      false
    }
  }

  private fun readResponse(response: Response): Map<String, Any?> {
    require(response.code in 200..599)
    val encoding = response.headers.values("Content-Encoding")
    require(encoding.all { it.equals("identity", ignoreCase = true) })
    val text = response.body?.let { body ->
      require(body.contentLength() <= MAX_DOWNLOAD)
      val source = body.source()
      if (source.request(MAX_DOWNLOAD + 1)) throw IOException("LAN body exceeded limit")
      source.readString(Charsets.UTF_8)
    } ?: ""
    val headers = response.headers
    return mapOf(
      "status" to response.code, "body" to text,
      "headers" to (0 until headers.size).map { listOf(headers.name(it), headers.value(it)) },
    )
  }

  private fun finishRequest(id: Int, call: Call, type: String, fields: Map<String, Any?> = emptyMap()) {
    synchronized(lock) {
      if (requests[id] !== call) return
      requests.remove(id)
      emit(id, type, fields)
    }
  }

  private fun cancelRequest(id: Int) {
    synchronized(lock) { requests.remove(id) }?.cancel()
  }

  private fun startSocket(id: Int, target: LanTarget, headers: Map<String, String>): Boolean = synchronized(lock) {
    if (!freeId(id) || sockets.size >= MAX_SOCKETS) return false
    val request = newRequest(target, headers).get().build()
    val state = LiveSocket()
    sockets[id] = state
    try {
      state.socket = client.forTarget(target).newWebSocket(request, object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = synchronized(lock) {
          if (sockets[id] !== state) return@synchronized
          state.open = true
          emit(id, "open")
        }
        override fun onMessage(webSocket: WebSocket, text: String) {
          // OkHttp 4.9.2 delivers an already assembled message; this caps transfer to JS,
          // not allocations inside OkHttp. The desktop peer must also bound its writes.
          if (text.length > MAX_MESSAGE || text.toByteArray(Charsets.UTF_8).size > MAX_MESSAGE) {
            closeSocket(id, state, 1009)
          } else synchronized(lock) {
            if (sockets[id] === state && state.open && !state.closing) emit(id, "message", mapOf("text" to text))
          }
        }
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) = closeSocket(id, state, 1003)
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) =
          closeSocket(id, state, if (code == 1005) 1000 else code)
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String): Unit = synchronized(lock) {
          if (sockets[id] === state) finishSocketLocked(id, state, code)
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?): Unit = synchronized(lock) {
          if (sockets[id] === state) finishSocketLocked(id, state)
        }
      })
      true
    } catch (_: Exception) {
      sockets.remove(id)
      false
    }
  }

  private fun sendText(id: Int, text: String): Boolean {
    if (text.length > MAX_OUTBOUND_MESSAGE) return false
    val bytes = text.toByteArray(Charsets.UTF_8).size
    val socket = synchronized(lock) {
      val state = sockets[id] ?: return false
      if (!state.open || state.closing) return false
      state.socket
    }
    if (socket.queueSize() + bytes > MAX_OUTBOUND_MESSAGE) return false
    return socket.send(text)
  }

  // A WebSocket callback can run under OkHttp's lock. Never call socket methods
  // while holding the registry lock, to avoid a lock inversion on send or close.
  private fun closeSocket(id: Int, state: LiveSocket, code: Int) {
    val open = synchronized(lock) {
      if (sockets[id] !== state || state.closing) return
      state.closing = true
      state.open
    }
    if (!open || !state.socket.close(code, null)) {
      cancelSocket(id, state)
      return
    }
    synchronized(lock) {
      if (sockets[id] === state) {
        state.closeTimer = closeTimers.schedule({ cancelSocket(id, state) }, 3, TimeUnit.SECONDS)
      }
      Unit
    }
  }

  private fun cancelSocket(id: Int, state: LiveSocket) {
    synchronized(lock) {
      if (sockets[id] !== state) return
      finishSocketLocked(id, state, 1006)
    }
    state.socket.cancel()
  }

  private fun finishSocketLocked(id: Int, state: LiveSocket, code: Int? = null) {
    sockets.remove(id)
    state.closeTimer?.cancel(false)
    if (code == null) emit(id, "error") else emit(id, "close", mapOf("code" to code))
  }

  private fun freeId(id: Int) = !destroyed && id > 0 && id !in requests && id !in sockets

  private fun emit(id: Int, type: String, fields: Map<String, Any?> = emptyMap()) {
    if (destroyed) return
    try { sendEvent(EVENT, fields + mapOf("id" to id, "type" to type)) } catch (_: Exception) {
      // A disappearing JS runtime must not surface credentials or crash OkHttp's callback.
    }
  }

  private fun dispose() {
    val (pending, live) = synchronized(lock) {
      destroyed = true
      val active = requests.values.toList() to sockets.values.map { it.socket }
      requests.clear()
      sockets.clear()
      closeTimers.shutdownNow()
      active
    }
    pending.forEach { it.cancel() }
    live.forEach { it.cancel() }
    client.connectionPool.evictAll()
    client.dispatcher.executorService.shutdown()
  }
}
