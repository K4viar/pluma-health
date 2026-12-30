package br.com.plumahealth

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException
import com.tom_roush.pdfbox.text.PDFTextStripper
import java.io.ByteArrayOutputStream
import java.io.Writer
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.concurrent.Executors
import java.security.MessageDigest

class PatientFiles(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private sealed interface Task {
        data class Read(val types: List<String>, val limit: Int, val textOnly: Boolean = false) : Task
        data class Write(val mime: String, val data: String, val base64: Boolean, val openWhenSaved: Boolean, val expected: OriginalDigest? = null) : Task
    }

    private data class OriginalDigest(val sha256: String, val size: Int)
    private data class Selection(val code: Int, val epoch: Long, val generation: Long, val deadline: Long, val task: Task, val promise: Promise)
    private class InputFailure(message: String) : IllegalArgumentException(message)
    private var nextCode = 20100
    private var generation = 0L
    private var pending: Selection? = null
    private val worker = Executors.newSingleThreadExecutor()
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            val selection = synchronized(this@PatientFiles) { pending?.takeIf { it.code == requestCode } } ?: return
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri?.scheme != "content") {
                finish(selection, null, null)
                return
            }
            worker.execute {
                try {
                    ensureCurrent(selection)
                    val result = when (val task = selection.task) {
                        is Task.Read -> read(selection, uri, task)
                        is Task.Write -> write(selection, activity, uri, task)
                    }
                    finish(selection, result, null)
                } catch (error: Exception) {
                    if (selection.task is Task.Write) {
                        try { DocumentsContract.deleteDocument(context.contentResolver, uri) } catch (_: Exception) { }
                    }
                    val message = when (error) {
                        is InputFailure -> error.message ?: "O arquivo selecionado é inválido."
                        is InvalidPasswordException -> "Este PDF está protegido por senha. Importe uma cópia sem senha obtida com autorização."
                        else -> "Não foi possível ler ou salvar o arquivo. Confira o formato, o tamanho e o acesso."
                    }
                    finish(selection, null, message)
                }
            }
        }
    }

    init { context.addActivityEventListener(listener) }
    override fun getName() = "PlumaPatientFiles"

    @ReactMethod
    fun chooseInput(mimeTypes: ReadableArray, maximumBytes: Int, deadline: Double, promise: Promise) {
        val types = (0 until mimeTypes.size()).mapNotNull(mimeTypes::getString)
        if (types.isEmpty() || maximumBytes !in 1..(10 * 1024 * 1024)) {
            promise.reject("file", "Formatos ou limite de arquivo inválidos.")
            return
        }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
        pick(intent, Task.Read(types, maximumBytes), deadline, promise)
    }

    @ReactMethod
    fun chooseKnowledgeInput(deadline: Double, promise: Promise) {
        val types = listOf("application/pdf", "text/plain", "text/markdown", "text/csv")
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
        pick(intent, Task.Read(types, 2_000_000, true), deadline, promise)
    }

    @ReactMethod
    fun saveOutput(fileName: String, mime: String, data: String, base64: Boolean, openWhenSaved: Boolean, deadline: Double, promise: Promise) {
        if (fileName.isBlank() || data.isBlank() || data.length > 64 * 1024 * 1024) {
            promise.reject("file", "Nome ou conteúdo inválido para exportação.")
            return
        }
        pick(Intent(Intent.ACTION_CREATE_DOCUMENT).setType(mime).putExtra(Intent.EXTRA_TITLE, fileName),
            Task.Write(mime, data, base64, openWhenSaved), deadline, promise)
    }

    private fun originalDigest(sha256: String, size: Int): OriginalDigest {
        if (!sha256.matches(Regex("[0-9a-f]{64}")) || size !in 1..(48 * 1024 * 1024))
            throw InputFailure("Integridade esperada inválida.")
        return OriginalDigest(sha256, size)
    }

    private fun verifyOriginalBytes(bytes: ByteArray, expected: OriginalDigest) {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val hex = digest.joinToString("") { "%02x".format(it.toInt() and 255) }
        if (bytes.size != expected.size || hex != expected.sha256)
            throw InputFailure("O arquivo não corresponde ao original arquivado.")
    }

    @ReactMethod
    fun verifyOutput(data: String, sha256: String, size: Int, deadline: Double, promise: Promise) {
        val epoch = HubCookies.generation()
        val ownGeneration = synchronized(this) { generation }
        worker.execute {
            var bytes: ByteArray? = null
            try {
                fun current() = synchronized(this) {
                    epoch == HubCookies.generation() && ownGeneration == generation &&
                    deadline.isFinite() && deadline >= 0 &&
                    (deadline == 0.0 || System.currentTimeMillis() < deadline)
                }
                check(current() && data.length <= 64 * 1024 * 1024)
                bytes = Base64.decode(data, Base64.NO_WRAP)
                verifyOriginalBytes(bytes, originalDigest(sha256, size))
                if (!current()) throw InputFailure("O contexto de acesso mudou.")
                promise.resolve(true)
            } catch (_: Exception) {
                promise.reject("file", "Não foi possível confirmar a integridade ou o acesso ao arquivo.")
            } finally { bytes?.fill(0) }
        }
    }

    @ReactMethod
    fun saveVerifiedOutput(fileName: String, mime: String, data: String, sha256: String, size: Int,
                           openWhenSaved: Boolean, deadline: Double, promise: Promise) {
        val expected = try { originalDigest(sha256, size) } catch (error: InputFailure) {
            promise.reject("file", error.message); return
        }
        if (fileName.isBlank() || data.isBlank() || data.length > 64 * 1024 * 1024 ||
            mime !in listOf("application/pdf", "application/pkcs7-signature")) {
            promise.reject("file", "Nome ou conteúdo inválido para exportação.")
            return
        }
        pick(Intent(Intent.ACTION_CREATE_DOCUMENT).setType(mime).putExtra(Intent.EXTRA_TITLE, fileName),
            Task.Write(mime, data, true, openWhenSaved, expected), deadline, promise)
    }

    private fun pick(intent: Intent, task: Task, deadline: Double, promise: Promise) {
        if (!deadline.isFinite() || deadline < 0 || (deadline > 0 && System.currentTimeMillis() >= deadline)) {
            promise.reject("file", "O acesso expirou. Entre novamente antes de transferir o arquivo.")
            return
        }
        val activity = context.currentActivity
        if (activity == null) { promise.reject("file", "Abra o aplicativo para selecionar um arquivo."); return }
        val selection = synchronized(this) {
            if (pending != null) null else {
                val code = nextCode
                nextCode = if (code == 20999) 20100 else code + 1
                Selection(code, HubCookies.generation(), generation, deadline.toLong(), task, promise).also { pending = it }
            }
        }
        if (selection == null) { promise.reject("file", "Conclua a transferência em andamento."); return }
        activity.runOnUiThread {
            try {
                ensureCurrent(selection)
                activity.startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE), selection.code)
            } catch (_: Exception) {
                finish(selection, null, "Não foi possível abrir o seletor de arquivos.")
            }
        }
    }

    @Synchronized private fun accessCurrent(selection: Selection): Boolean =
        selection.epoch == HubCookies.generation() && selection.generation == generation &&
        (selection.deadline == 0L || System.currentTimeMillis() < selection.deadline)

    @Synchronized private fun ensureCurrent(selection: Selection) {
        check(pending === selection && accessCurrent(selection))
    }

    @Synchronized private fun finish(selection: Selection, result: Any?, error: String?) {
        if (pending !== selection) return
        if (error == null && result != null) ensureCurrent(selection)
        pending = null
        if (error == null) selection.promise.resolve(result) else selection.promise.reject("file", error)
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    @Synchronized fun cancel(): Boolean {
        generation++
        pending?.let { finish(it, null, "O contexto de acesso mudou.") }
        return true
    }

    private fun read(selection: Selection, uri: Uri, task: Task.Read): Any {
        val resolver = context.contentResolver
        val mime = resolver.getType(uri)?.lowercase() ?: error("MIME inválido")
        check(mime in task.types)
        val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
            if (!it.moveToFirst()) null else {
                val sizeIndex = it.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIndex >= 0 && !it.isNull(sizeIndex)) check(it.getLong(sizeIndex) in 1..task.limit.toLong())
                val nameIndex = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIndex >= 0) it.getString(nameIndex) else null
            }
        } ?: error("Arquivo sem nome")
        check(name.isNotBlank() && name.length <= 240 && !name.contains('/') && !name.contains('\\'))
        val buffer = ByteArray(32768)
        val bytes = ByteArrayOutputStream()
        try {
            (resolver.openInputStream(uri) ?: error("Arquivo indisponível")).use { source ->
                while (true) {
                    ensureCurrent(selection)
                    val length = source.read(buffer)
                    if (length < 0) break
                    check(bytes.size() + length <= task.limit)
                    bytes.write(buffer, 0, length)
                }
            }
            ensureCurrent(selection)
            check(bytes.size() > 0)
            val content = bytes.toByteArray()
            try {
                val extracted = if (task.textOnly) knowledgeText(selection, name, mime, content) else null
                ensureCurrent(selection)
                return Arguments.createMap().apply {
                    putString("fileName", name)
                    putString("mimeType", mime)
                    putInt("sizeBytes", content.size)
                    if (extracted == null) putString("contentBase64", Base64.encodeToString(content, Base64.NO_WRAP))
                    else putString("contentText", extracted)
                }
            } finally { content.fill(0) }
        } finally { buffer.fill(0) }
    }

    private fun knowledgeText(selection: Selection, name: String, mime: String, bytes: ByteArray): String? {
        val extension = name.substringAfterLast('.', "").lowercase()
        val text = if (mime == "application/pdf" && extension == "pdf") {
            PDFBoxResourceLoader.init(context.applicationContext)
            PDDocument.load(bytes).use { document ->
                if (!document.currentAccessPermission.canExtractContent())
                    throw InputFailure("Este PDF não permite extração de texto. Importe uma cópia autorizada sem essa restrição.")
                if (document.numberOfPages > 200)
                    throw InputFailure("Este PDF tem mais de 200 páginas. Divida-o em arquivos menores antes de importar.")
                val text = StringBuilder()
                val output = object : Writer() {
                    override fun write(buffer: CharArray, offset: Int, length: Int) {
                        ensureCurrent(selection)
                        if (text.length + length > 500_000)
                            throw InputFailure("O texto extraído ultrapassa 500.000 caracteres. Divida o documento antes de importar.")
                        text.append(buffer, offset, length)
                    }
                    override fun flush() = Unit
                    override fun close() = Unit
                }
                PDFTextStripper().apply { sortByPosition = true }.writeText(document, output)
                text.toString()
            }
        } else {
            if (extension !in listOf("txt", "md", "csv") || mime == "application/pdf")
                throw InputFailure("Selecione um arquivo PDF, TXT, MD ou CSV de até 2 MB.")
            try {
                Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
            } catch (_: java.nio.charset.CharacterCodingException) {
                throw InputFailure("O arquivo de texto precisa estar em UTF-8. Salve uma cópia nessa codificação e tente novamente.")
            }
        }.trim()
        if (text.isBlank()) {
            if (mime == "application/pdf") return null
            throw InputFailure("O arquivo não contém texto para importar.")
        }
        if (text.length > 500_000 || text.contains('\u0000'))
            throw InputFailure("Importe texto válido com até 500.000 caracteres.")
        return text
    }

    private fun write(selection: Selection, activity: Activity, uri: Uri, task: Task.Write): Boolean {
        val bytes = if (task.base64) Base64.decode(task.data, Base64.NO_WRAP) else task.data.toByteArray(Charsets.UTF_8)
        try {
            task.expected?.let { verifyOriginalBytes(bytes, it) }
            ensureCurrent(selection)
            (context.contentResolver.openOutputStream(uri, "wt") ?: error("Destino indisponível")).use { output ->
                var offset = 0
                while (offset < bytes.size) {
                    ensureCurrent(selection)
                    val count = minOf(32768, bytes.size - offset)
                    output.write(bytes, offset, count)
                    offset += count
                }
            }
            ensureCurrent(selection)
        } finally { bytes.fill(0) }
        if (task.openWhenSaved) activity.runOnUiThread {
            if (accessCurrent(selection)) {
                val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, task.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                try { activity.startActivity(Intent.createChooser(view, "Abrir arquivo exportado")) } catch (_: RuntimeException) { }
            }
        }
        return true
    }

    override fun invalidate() {
        cancel()
        worker.shutdownNow()
        context.removeActivityEventListener(listener)
        super.invalidate()
    }
}
