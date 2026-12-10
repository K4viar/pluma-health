package br.com.medsuite.peplocal

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import org.json.JSONObject
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class SnapshotFiles(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private enum class TransferMode { SNAPSHOT_UPLOAD, SNAPSHOT_SAVE, DELTA_UPLOAD, DELTA_SAVE }
    private data class Transfer(
        val origin: String,
        val mode: TransferMode,
        val artifact: UUID?,
        val payloadJson: String?,
        val promise: Promise,
        val generation: Long,
        val requestCode: Int,
        val deadline: Long,
    )
    private var generation = 0L
    private var transfer: Transfer? = null
    private var call: Call? = null
    private val worker = Executors.newSingleThreadExecutor()
    private var nextRequestCode = 19000
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            val active = synchronized(this@SnapshotFiles) { transfer?.takeIf { it.requestCode == requestCode } } ?: return
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri?.scheme != "content") {
                finish(active, null, "Seleção de arquivo cancelada.")
                return
            }
            worker.execute {
                try {
                    val value = exchange(active, uri)
                    finish(active, value, null)
                } catch (_: Exception) {
                    if (active.mode == TransferMode.SNAPSHOT_SAVE || active.mode == TransferMode.DELTA_SAVE) {
                        try { DocumentsContract.deleteDocument(context.contentResolver, uri) } catch (_: Exception) {}
                    }
                    finish(active, null, "Não foi possível transferir a cópia. Confira o acesso ao hub e o arquivo selecionado.")
                }
            }
        }
    }

    init { context.addActivityEventListener(listener) }
    override fun getName() = "PlumaSnapshotFiles"

    @Synchronized private fun finish(active: Transfer, value: String?, error: String?) {
        if (transfer !== active) return
        transfer = null
        call = null
        if (error == null) active.promise.resolve(value) else active.promise.reject("snapshot", error)
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    @Synchronized fun cancelTransfers(): Boolean {
        generation++
        call?.cancel()
        call = null
        transfer?.let { finish(it, null, "O contexto de acesso mudou.") }
        return true
    }

    @Synchronized private fun assertCurrent(active: Transfer) {
        if (active.generation != generation || transfer !== active || (active.deadline > 0 && System.currentTimeMillis() >= active.deadline)) throw IOException("Acesso expirado.")
    }

    @ReactMethod
    fun choose(origin: String, artifactId: String?, deadline: Double, promise: Promise) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("snapshot", "Abra o aplicativo para selecionar o arquivo.")
            return
        }
        val active = try {
            val url = origin.toHttpUrl()
            require(url.isHttps && url.encodedPath == "/" && url.username.isEmpty() && url.password.isEmpty() && url.query == null && url.fragment == null)
            synchronized(this) {
                require(transfer == null)
                val requestCode = nextRequestCode
                nextRequestCode = if (requestCode == 19999) 19000 else requestCode + 1
                Transfer(
                    url.toString().trimEnd('/'),
                    if (artifactId == null) TransferMode.SNAPSHOT_UPLOAD else TransferMode.SNAPSHOT_SAVE,
                    artifactId?.let(UUID::fromString),
                    null,
                    promise,
                    generation,
                    requestCode,
                    deadline.toLong(),
                ).also { transfer = it }
            }
        } catch (_: Exception) {
            promise.reject("snapshot", "O hub ou a cópia selecionada é inválida, ou já existe uma transferência.")
            return
        }
        val intent = if (active.mode == TransferMode.SNAPSHOT_UPLOAD) {
            Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
        } else {
            Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/octet-stream")
                .putExtra(Intent.EXTRA_TITLE, "pluma-health-${active.artifact}.pepvault")
        }
        intent.addCategory(Intent.CATEGORY_OPENABLE)
        activity.runOnUiThread {
            try {
                assertCurrent(active)
                activity.startActivityForResult(intent, active.requestCode)
            } catch (_: Exception) {
                finish(active, null, "Não foi possível abrir o seletor de arquivos.")
            }
        }
    }

    @ReactMethod
    fun chooseDelta(origin: String, exportBodyJson: String?, deadline: Double, promise: Promise) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("snapshot", "Abra o aplicativo para selecionar o arquivo.")
            return
        }
        val active = try {
            val url = origin.toHttpUrl()
            require(url.isHttps && url.encodedPath == "/" && url.username.isEmpty() && url.password.isEmpty() && url.query == null && url.fragment == null)
            synchronized(this) {
                require(transfer == null)
                val requestCode = nextRequestCode
                nextRequestCode = if (requestCode == 19999) 19000 else requestCode + 1
                Transfer(
                    url.toString().trimEnd('/'),
                    if (exportBodyJson == null) TransferMode.DELTA_UPLOAD else TransferMode.DELTA_SAVE,
                    null,
                    exportBodyJson,
                    promise,
                    generation,
                    requestCode,
                    deadline.toLong(),
                ).also { transfer = it }
            }
        } catch (_: Exception) {
            promise.reject("snapshot", "O hub selecionado é inválido ou já existe uma transferência.")
            return
        }
        val intent = if (active.mode == TransferMode.DELTA_UPLOAD) {
            Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
        } else {
            Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/octet-stream")
                .putExtra(Intent.EXTRA_TITLE, "pluma-health-sync.pepdelta")
        }
        intent.addCategory(Intent.CATEGORY_OPENABLE)
        activity.runOnUiThread {
            try {
                assertCurrent(active)
                activity.startActivityForResult(intent, active.requestCode)
            } catch (_: Exception) {
                finish(active, null, "Não foi possível abrir o seletor de arquivos.")
            }
        }
    }

    private fun exchange(active: Transfer, uri: Uri): String? {
        assertCurrent(active)
        val hash = MessageDigest.getInstance("SHA-256")
        val request = Request.Builder().header("Origin", active.origin).header("Cache-Control", "no-store")
        val isUpload = active.mode == TransferMode.SNAPSHOT_UPLOAD || active.mode == TransferMode.DELTA_UPLOAD
        when (active.mode) {
            TransferMode.SNAPSHOT_UPLOAD, TransferMode.DELTA_UPLOAD -> {
                val path = if (active.mode == TransferMode.DELTA_UPLOAD) "/api/vault/deltas/uploads" else "/api/vault/restore/uploads"
                request.url(active.origin + path).post(object : RequestBody() {
                    override fun contentType() = "application/octet-stream".toMediaType()
                    override fun isOneShot() = true
                    override fun writeTo(sink: BufferedSink) {
                        val input = context.contentResolver.openInputStream(uri) ?: throw IOException()
                        input.use {
                            val buffer = ByteArray(32768)
                            var size = 0L
                            while (true) {
                                assertCurrent(active)
                                val count = it.read(buffer)
                                if (count < 0) break
                                size += count
                                if (size > 64L * 1024 * 1024) throw IOException()
                                hash.update(buffer, 0, count)
                                sink.write(buffer, 0, count)
                            }
                        }
                    }
                })
            }
            TransferMode.SNAPSHOT_SAVE -> request.url(active.origin + "/api/vault/snapshots/${active.artifact}/file")
            TransferMode.DELTA_SAVE -> {
                val jsonBytes = (active.payloadJson ?: "{}").toByteArray(Charsets.UTF_8)
                request.url(active.origin + "/api/vault/deltas/export").post(object : RequestBody() {
                    override fun contentType() = "application/json".toMediaType()
                    override fun contentLength() = jsonBytes.size.toLong()
                    override fun writeTo(sink: BufferedSink) {
                        sink.write(jsonBytes)
                    }
                })
            }
        }
        val httpCall = OkHttpClientProvider.getOkHttpClient().newCall(request.build())
        httpCall.timeout().timeout(120, TimeUnit.SECONDS)
        synchronized(this) { assertCurrent(active); call = httpCall }
        httpCall.execute().use { response ->
            if (!response.isSuccessful) throw IOException()
            val body = response.body ?: throw IOException()
            if (isUpload) {
                if (body.contentLength() > 4096) throw IOException()
                val source = body.source()
                if (source.request(4097)) throw IOException()
                val text = source.readUtf8()
                if (!digestMatches(hash, JSONObject(text).getString("sha256"))) throw IOException()
                assertCurrent(active)
                return text
            }
            val expected = response.header("X-Content-SHA256") ?: throw IOException()
            val output = context.contentResolver.openOutputStream(uri, "wt") ?: throw IOException()
            output.use { destination ->
                body.byteStream().use { source ->
                    val buffer = ByteArray(32768)
                    while (true) {
                        assertCurrent(active)
                        val count = source.read(buffer)
                        if (count < 0) break
                        hash.update(buffer, 0, count)
                        destination.write(buffer, 0, count)
                    }
                }
            }
            if (!digestMatches(hash, expected)) throw IOException()
            assertCurrent(active)
            return if (active.mode == TransferMode.DELTA_SAVE) expected else null
        }
    }

    private fun digestMatches(hash: MessageDigest, expected: String): Boolean =
        hash.digest().joinToString("") { "%02x".format(it) }.equals(expected, ignoreCase = true)

    override fun invalidate() {
        cancelTransfers()
        worker.shutdownNow()
        context.removeActivityEventListener(listener)
        super.invalidate()
    }
}
