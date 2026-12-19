package dev.codexbun.lan

import okhttp3.ConnectionPool
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

internal const val MAX_UPLOAD = 8 * 1024 * 1024
internal const val MAX_DOWNLOAD = 16 * 1024 * 1024L
internal const val MAX_MESSAGE = 8 * 1024 * 1024

private val authority = Regex("\\A(https|wss)://([0-9]{1,3}(?:\\.[0-9]{1,3}){3}):([1-9][0-9]{0,4})(?=[/?]|\\z)")
private val pinPattern = Regex("[0-9a-f]{64}")

internal class LanTarget(raw: String, pin: String, val websocket: Boolean) {
  val url: HttpUrl
  val address: InetAddress
  val host: String
  val trust: X509TrustManager

  init {
    require(raw.length <= 8192 && raw.none { it <= ' ' || it == '\u007f' || it == '\\' || it == '#' })
    val match = requireNotNull(authority.find(raw))
    val (scheme, ip, port) = match.destructured
    require(scheme == if (websocket) "wss" else "https")
    val parts = ip.split('.').map { it.toInt() }
    require(parts.joinToString(".") == ip && parts.all { it in 0..255 })
    val (a, b) = parts
    require(a == 10 || a == 172 && b in 16..31 || a == 192 && b == 168)
    require(port.toInt() in 1..65535 && pinPattern.matches(pin))
    url = (if (websocket) "https" + raw.substring(3) else raw).toHttpUrl()
    require(url.host == ip && url.port == port.toInt() && url.username.isEmpty() && url.password.isEmpty())
    host = ip
    address = InetAddress.getByAddress(parts.map { it.toByte() }.toByteArray())
    trust = LeafTrust(ip, ByteArray(32) { pin.substring(2 * it, 2 * it + 2).toInt(16).toByte() })
  }
}

private class LeafTrust(private val ip: String, private val pin: ByteArray) : X509TrustManager {
  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
    throw CertificateException("LAN certificate rejected")
  }

  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    try {
      val leaf = chain.single()
      val actual = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
      if (!MessageDigest.isEqual(actual, pin) || leaf.issuerX500Principal != leaf.subjectX500Principal) {
        throw CertificateException()
      }
      leaf.checkValidity()
      leaf.verify(leaf.publicKey)
      if (leaf.subjectAlternativeNames?.any { it.getOrNull(0) == 7 && it.getOrNull(1) == ip } != true) {
        throw CertificateException()
      }
    } catch (_: Exception) {
      throw CertificateException("LAN certificate rejected")
    }
  }
}

internal fun dedicatedClient(): OkHttpClient = OkHttpClient.Builder()
  .proxy(Proxy.NO_PROXY)
  .followRedirects(false)
  .followSslRedirects(false)
  .retryOnConnectionFailure(false)
  .protocols(listOf(Protocol.HTTP_1_1))
  .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
  .connectTimeout(8, TimeUnit.SECONDS)
  .readTimeout(75, TimeUnit.SECONDS)
  .writeTimeout(75, TimeUnit.SECONDS)
  .build()

internal fun OkHttpClient.forTarget(target: LanTarget): OkHttpClient {
  val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(target.trust), null) }
  val builder = newBuilder()
    .sslSocketFactory(ssl.socketFactory, target.trust)
    // The per-target trust manager already verifies this exact literal IP SAN.
    .hostnameVerifier { hostname, _ -> hostname == target.host }
    .dns(object : Dns {
      override fun lookup(hostname: String): List<InetAddress> {
        if (hostname != target.host) throw UnknownHostException("LAN target rejected")
        return listOf(target.address)
      }
    })

  if (target.websocket) {
    builder.addInterceptor { chain ->
      // OkHttp offers permessage-deflate by default. Reject compression; the listener
      // enforces the text limit after OkHttp assembles each uncompressed message.
      val request = chain.request().newBuilder().removeHeader("Sec-WebSocket-Extensions").build()
      val response = chain.proceed(request)
      if (response.header("Sec-WebSocket-Extensions") != null || response.priorResponse != null) {
        chain.call().cancel()
        response.close()
        throw IOException("LAN upgrade rejected")
      }
      response
    }
  } else {
    val exchanged = AtomicBoolean()
    var retryAfter: List<String> = emptyList()
    builder.addNetworkInterceptor { chain ->
      if (!exchanged.compareAndSet(false, true)) throw IOException("LAN follow-up rejected")
      val response = chain.proceed(chain.request())
      // OkHttp can follow up 503 Retry-After: 0 even when retryOnConnectionFailure is off.
      // Hide the header only from that layer, not from the mobile receipt/retry policy.
      if (response.code == 503) {
        retryAfter = response.headers.values("Retry-After")
        response.newBuilder().removeHeader("Retry-After").build()
      } else response
    }
    builder.addInterceptor { chain ->
      val response = chain.proceed(chain.request())
      if (response.code in 300..399 && response.code != 304) {
        response.close()
        throw IOException("LAN redirect rejected")
      }
      if (retryAfter.isEmpty()) response else response.newBuilder().apply {
        retryAfter.forEach { addHeader("Retry-After", it) }
      }.build()
    }
  }
  return builder.build()
}
