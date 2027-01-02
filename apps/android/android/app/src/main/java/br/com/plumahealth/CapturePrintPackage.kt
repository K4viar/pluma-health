package br.com.plumahealth

import android.content.Context
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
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
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.util.concurrent.atomic.AtomicBoolean

class CapturePrintPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(CapturePrint(context), PatientFiles(context), ReviewAudio(context))

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

private class CapturePrint(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {
    private var printJob: PrintJob? = null

    init { context.addLifecycleEventListener(this) }

    override fun getName() = "PlumaCapturePrint"

    private fun emit(event: String, payload: Any?): Boolean {
        if (!context.hasActiveReactInstance()) return false
        return try {
            context
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(event, payload)
            true
        } catch (_: RuntimeException) {
            // React instance torn down concurrently.
            false
        }
    }

    @ReactMethod
    @Synchronized
    fun startCapture(token: String, promise: Promise) {
        val settled = AtomicBoolean(false)
        MicrophoneCaptureService.start(
            context.applicationContext,
            token,
            object : MicrophoneCaptureService.CaptureListener {
                override fun onStarted() {
                    if (settled.compareAndSet(false, true)) promise.resolve(null)
                }

                override fun onStartFailed(code: String, message: String) {
                    if (settled.compareAndSet(false, true)) promise.reject(code, message)
                }

                override fun onPcmBase64(token: String, frame: String) {
                    val payload =
                        Arguments.createMap().apply {
                            putString("token", token)
                            putString("frame", frame)
                        }
                    emit("pluma.capture.pcm", payload)
                }

                override fun onError(token: String, message: String) {
                    val payload =
                        Arguments.createMap().apply {
                            putString("token", token)
                            putString("message", message)
                        }
                    emit("pluma.capture.error", payload)
                }

                override fun onStopRequested(token: String): Boolean {
                    val payload =
                        Arguments.createMap().apply {
                            putString("token", token)
                        }
                    return emit("pluma.capture.stopRequested", payload)
                }
            },
        )
    }

    @ReactMethod
    @Synchronized
    fun stopAudio(token: String) {
        MicrophoneCaptureService.stopAudio(context.applicationContext, token)
    }

    @ReactMethod
    @Synchronized
    fun stopCapture(token: String?) {
        MicrophoneCaptureService.stop(context.applicationContext, token)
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
    // Keep foreground-service microphone capture alive when switching apps, turning off
    // the screen, or when Android recreates/reclaims the backgrounded Activity while
    // ReactHost stays alive. Explicit swipe-away is handled by onTaskRemoved() and React
    // runtime teardown by invalidate().
    override fun onHostPause() = Unit
    override fun onHostDestroy() = Unit

    override fun invalidate() {
        stopCapture(null)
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
