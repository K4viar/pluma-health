package br.com.medsuite.peplocal

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.os.Process
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintJob
import android.print.PrintManager
import android.print.pdf.PrintedPdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager

class CapturePrintPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(CapturePrint(context), PatientFiles(context), ReviewAudio(context))

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

private class CapturePrint(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {
    private companion object {
        const val SAMPLE_RATE = 16000
        const val FRAME_BYTES = 8000
    }

    @Volatile private var recording: AudioRecord? = null
    private var printJob: PrintJob? = null

    init { context.addLifecycleEventListener(this) }

    override fun getName() = "PlumaCapturePrint"

    @SuppressLint("MissingPermission")
    @ReactMethod
    @Synchronized
    fun startCapture(promise: Promise) {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            promise.reject("permission", "Permita o uso do microfone.")
            return
        }
        if (recording != null) {
            promise.reject("busy", "A gravação já está ativa.")
            return
        }
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, format)
        if (minimum <= 0) {
            promise.reject("unsupported", "Não foi possível configurar o microfone.")
            return
        }
        val source = try {
            AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, channel, format, maxOf(minimum, FRAME_BYTES * 2))
        } catch (_: RuntimeException) {
            promise.reject("microphone", "Não foi possível acessar o microfone.")
            return
        }
        try {
            source.startRecording()
            check(source.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        } catch (_: RuntimeException) {
            source.release()
            promise.reject("microphone", "Não foi possível iniciar a gravação.")
            return
        }
        recording = source
        Thread({ readFrames(source) }, "pluma-pcm-capture").start()
        promise.resolve(null)
    }

    private fun readFrames(source: AudioRecord) {
        val frame = ByteArray(FRAME_BYTES)
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            val events = context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            var offset = 0
            while (recording === source) {
                val bytes = source.read(frame, offset, frame.size - offset)
                if (bytes < 0) {
                    if (recording === source) events.emit("pluma.capture.error", "A captura do microfone foi interrompida.")
                    break
                }
                offset += bytes
                if (offset == frame.size && recording === source) {
                    events.emit("pluma.capture.pcm", Base64.encodeToString(frame, Base64.NO_WRAP))
                    frame.fill(0)
                    offset = 0
                }
            }
        } finally {
            frame.fill(0)
            synchronized(this) {
                if (recording === source) recording = null
                source.release()
            }
        }
    }

    @ReactMethod
    @Synchronized
    fun stopCapture() {
        val source = recording ?: return
        recording = null
        try { source.stop() } catch (_: IllegalStateException) { }
    }

    @ReactMethod
    fun print(title: String, text: String, promise: Promise) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("activity", "Abra o aplicativo para imprimir.")
            return
        }
        activity.runOnUiThread {
            try {
                val manager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val attributes = PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build()
                printJob = manager.print(title, ClinicalPrintAdapter(activity, title, text), attributes)
                promise.resolve(null)
            } catch (_: RuntimeException) {
                promise.reject("print", "Não foi possível abrir a impressão.")
            }
        }
    }

    @ReactMethod
    fun cancelPrint() {
        context.runOnUiQueueThread {
            printJob?.takeIf { it.isQueued || it.isStarted || it.isBlocked }?.cancel()
            printJob = null
        }
    }

    override fun onHostResume() = Unit
    override fun onHostPause() = stopCapture()
    override fun onHostDestroy() = stopCapture()

    override fun invalidate() {
        stopCapture()
        cancelPrint()
        context.removeLifecycleEventListener(this)
        super.invalidate()
    }
}

private class ClinicalPrintAdapter(
    private val context: Context,
    private val title: String,
    private var text: String,
) : PrintDocumentAdapter() {
    private var attributes: PrintAttributes? = null
    private var layout: StaticLayout? = null
    private var pageStarts: List<Int> = emptyList()

    override fun onLayout(
        oldAttributes: PrintAttributes?, newAttributes: PrintAttributes,
        signal: CancellationSignal, callback: LayoutResultCallback, extras: Bundle?,
    ) {
        if (signal.isCanceled) { callback.onLayoutCancelled(); return }
        attributes = newAttributes
        val document = PrintedPdfDocument(context, newAttributes)
        try {
            val bounds = document.pageContentRect
            val formatted = StaticLayout.Builder.obtain(text, 0, text.length, TextPaint().apply { textSize = 11f }, bounds.width())
                .setAlignment(Layout.Alignment.ALIGN_NORMAL)
                .setLineSpacing(4f, 1f)
                .build()
            layout = formatted
            val breaks = mutableListOf(0)
            for (line in 1 until formatted.lineCount) {
                if (formatted.getLineBottom(line) - formatted.getLineTop(breaks.last()) > bounds.height()) breaks.add(line)
            }
            pageStarts = breaks
        } finally {
            document.close()
        }
        val info = PrintDocumentInfo.Builder("$title.pdf")
            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
            .setPageCount(pageStarts.size)
            .build()
        callback.onLayoutFinished(info, oldAttributes != newAttributes)
    }

    override fun onWrite(
        ranges: Array<PageRange>, destination: ParcelFileDescriptor,
        signal: CancellationSignal, callback: WriteResultCallback,
    ) {
        val settings = attributes
        val formatted = layout
        if (settings == null || formatted == null) { callback.onWriteFailed("Prévia indisponível."); return }
        val written = mutableListOf<PageRange>()
        val document = PrintedPdfDocument(context, settings)
        try {
                val bounds = document.pageContentRect
                for ((index, line) in pageStarts.withIndex()) {
                    if (signal.isCanceled) { callback.onWriteCancelled(); return }
                    if (ranges.none { index in it.start..it.end }) continue
                    val page = document.startPage(index)
                    val top = formatted.getLineTop(line)
                    val bottom = formatted.getLineTop(pageStarts.getOrElse(index + 1) { formatted.lineCount })
                    page.canvas.save()
                    page.canvas.clipRect(bounds.left, bounds.top, bounds.right, bounds.top + bottom - top)
                    page.canvas.translate(bounds.left.toFloat(), (bounds.top - top).toFloat())
                    formatted.draw(page.canvas)
                    page.canvas.restore()
                    document.finishPage(page)
                    written.add(PageRange(index, index))
                }
            ParcelFileDescriptor.AutoCloseOutputStream(destination).use(document::writeTo)
            callback.onWriteFinished(written.toTypedArray())
        } catch (_: Exception) {
            callback.onWriteFailed("Não foi possível preparar a impressão.")
        } finally {
            document.close()
        }
    }

    override fun onFinish() {
        layout = null
        text = ""
    }
}
