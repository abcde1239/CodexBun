package dev.codexbun.updates

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.URL
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import javax.net.ssl.HttpsURLConnection

class UpdateProvider : FileProvider()

// Serialize cache access across module instances without blocking Expo's shared queue.
private val apkLock = Mutex()

class UpdateModule : Module() {
  private val context: Context get() = requireNotNull(appContext.reactContext)
  private val releases = "https://github.com/abcde1239/CodexBun/releases"

  override fun definition() = ModuleDefinition {
    Name("CodexBunUpdates")
    AsyncFunction("feed") Coroutine { ->
      withContext(Dispatchers.IO) {
        val buffer = ByteArrayOutputStream()
        download("$releases/latest/download/signed-update.json", 16384, buffer, 20000L)
        buffer.toString("UTF-8")
      }
    }
    AsyncFunction("verify") { payload: String, signature: String, spki: String ->
      val key = KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(Base64.decode(spki, Base64.DEFAULT)))
      Signature.getInstance("Ed25519").run {
        initVerify(key)
        update(payload.toByteArray())
        verify(Base64.decode(signature, Base64.DEFAULT))
      }
    }
    AsyncFunction("prepare") Coroutine { tag: String, size: Int, digest: String, code: Int ->
      require(Regex("v?\\d{1,8}(\\.\\d{1,8}){2,3}").matches(tag) && size in 1..536870912)
      apkLock.withLock {
        withContext(Dispatchers.IO) {
          val folder = File(context.cacheDir, "codexbun-updates")
          val ready = File(folder, "ready")
          check(ready.mkdirs() || ready.isDirectory)
          // Reuse one private staging path after process death. Only ready/ is shared.
          val temp = File(folder, "pending.apk")
          try {
            temp.outputStream().use {
              download("$releases/download/$tag/CodexBun-Android.apk", size, it, 900000L)
            }
            validate(temp, size, digest, code)
            ensureActive()
            check(temp.renameTo(File(ready, "update.apk")))
          } finally { temp.delete() }
          true
        }
      }
    }
    AsyncFunction("install") Coroutine { size: Int, digest: String, code: Int ->
      apkLock.withLock {
        val file = withContext(Dispatchers.IO) {
          File(context.cacheDir, "codexbun-updates/ready/update.apk").also {
            validate(it, size, digest, code)
          }
        }
        withContext(Dispatchers.Main) { openInstaller(file) }
      }
    }
  }

  private fun openInstaller(file: File): Boolean {
    val activity = requireNotNull(appContext.currentActivity)
    check(!activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus())
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
      return false
    }
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", file)
    activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    return true
  }

  @Suppress("DEPRECATION")
  private fun validate(file: File, size: Int, digest: String, code: Int) {
    check(file.length() == size.toLong())
    val hash = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { source ->
      val buffer = ByteArray(65536)
      while (true) {
        val n = source.read(buffer)
        if (n < 0) break
        hash.update(buffer, 0, n)
      }
    }
    check(hash.digest().joinToString("") { "%02x".format(it) } == digest)
    val pm = context.packageManager
    val installed = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)
    val candidate = requireNotNull(pm.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNATURES))
    check(candidate.packageName == installed.packageName)
    check(PackageInfoCompat.getLongVersionCode(candidate) == code.toLong())
    check(code.toLong() > PackageInfoCompat.getLongVersionCode(installed))
    val signatures = requireNotNull(installed.signatures)
    check(signatures.isNotEmpty() && signatures.toSet() == candidate.signatures?.toSet())
    val abis = java.util.zip.ZipFile(file).use { zip ->
      zip.entries().asSequence().map { it.name }.filter { it.startsWith("lib/") && it.endsWith(".so") }
        .map { it.split('/')[1] }.toSet()
    }
    check(Build.SUPPORTED_ABIS.any { it in abis })
  }

  private suspend fun download(source: String, limit: Int, sink: OutputStream, timeoutMs: Long) {
    var url = URL(source)
    val deadline = SystemClock.elapsedRealtime() + timeoutMs
    val coroutine = currentCoroutineContext()
    fun remaining(): Long {
      coroutine.ensureActive()
      return (deadline - SystemClock.elapsedRealtime()).also { check(it > 0) }
    }
    repeat(4) {
      require(url.protocol == "https" && url.userInfo == null && url.port == -1 &&
        url.host in setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"))
      val connection = url.openConnection() as HttpsURLConnection
      try {
        connection.instanceFollowRedirects = false
        val budget = remaining()
        connection.connectTimeout = minOf(12000L, budget).toInt()
        connection.readTimeout = minOf(15000L, budget).toInt()
        connection.setRequestProperty("Accept-Encoding", "identity")
        val status = connection.responseCode
        remaining()
        if (status in listOf(301, 302, 303, 307, 308)) {
          url = URL(url, requireNotNull(connection.getHeaderField("Location")))
        } else {
          check(status == 200 && connection.contentLengthLong <= limit)
          connection.inputStream.use { input ->
            val buffer = ByteArray(65536)
            var total = 0
            while (true) {
              val n = input.read(buffer)
              remaining()
              if (n < 0) break
              total += n
              check(total <= limit)
              sink.write(buffer, 0, n)
            }
          }
          return
        }
      } finally { connection.disconnect() }
    }
    error("Too many redirects")
  }
}
