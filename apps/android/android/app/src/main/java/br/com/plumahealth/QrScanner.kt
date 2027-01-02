package br.com.plumahealth

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.TypedValue
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.mlkit.vision.MlKitAnalyzer
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode

private const val scanRequest = 20500
private const val scanValue = "qrValue"
private const val scanError = "qrError"

class QrScanner(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private var pending: Promise? = null
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != scanRequest) return
            val promise = pending ?: return
            pending = null
            val error = data?.getStringExtra(scanError)
            if (error != null) promise.reject("scanner", error)
            else promise.resolve(if (resultCode == Activity.RESULT_OK) data?.getStringExtra(scanValue) else null)
        }
    }

    init { context.addActivityEventListener(listener) }
    override fun getName() = "PlumaQrScanner"

    @ReactMethod
    fun scan(promise: Promise) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("scanner", "Abra o Pluma Health para usar a câmera.")
            return
        }
        activity.runOnUiThread {
            if (pending != null) {
                promise.reject("scanner", "O leitor de QR Code já está aberto.")
                return@runOnUiThread
            }
            pending = promise
            try {
                activity.startActivityForResult(Intent(activity, QrScannerActivity::class.java), scanRequest)
            } catch (error: Exception) {
                pending = null
                promise.reject("scanner", "Não foi possível abrir a câmera.", error)
            }
        }
    }

    override fun invalidate() {
        context.removeActivityEventListener(listener)
        context.runOnUiQueueThread {
            pending?.resolve(null)
            pending = null
        }
        super.invalidate()
    }
}

class QrScannerActivity : AppCompatActivity() {
    private val recentsPrivacyCover by lazy { RecentsPrivacyCover(this) }
    private val scanner = BarcodeScanning.getClient(
        BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
    )
    private lateinit var camera: LifecycleCameraController

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        recentsPrivacyCover.configure()
        super.onCreate(savedInstanceState)
        val dark = isPlumaDarkTheme(this)
        val bgColor = Color.parseColor(if (dark) "#0f1a15" else "#f6f3ea")
        val surfaceColor = Color.parseColor(if (dark) "#16211b" else "#fffdf8")
        val borderColor = Color.parseColor(if (dark) "#26332c" else "#e0dacb")
        val textColor = Color.parseColor(if (dark) "#f0efe7" else "#17302a")
        val mutedColor = Color.parseColor(if (dark) "#9aa89e" else "#5a6761")
        applyPlumaSystemBars(this, dark)

        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            fail("Permita o uso da câmera para escanear um QR Code.")
            return
        }

        val preview = PreviewView(this)
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bgColor)
            setPadding(dp(20), dp(14), dp(20), dp(14))
            addView(TextView(context).apply {
                text = "Escanear QR Code"
                setTextColor(textColor)
                setTypeface(null, Typeface.BOLD)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            })
            addView(TextView(context).apply {
                text = "Aponte a câmera para o QR Code do Pluma Health"
                setTextColor(mutedColor)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                setPadding(0, dp(2), 0, 0)
            })
        }
        val footer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bgColor)
            setPadding(dp(20), dp(14), dp(20), dp(16))
            addView(Button(context).apply {
                text = "Cancelar"
                isAllCaps = false
                setTextColor(textColor)
                setTypeface(null, Typeface.BOLD)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                minHeight = dp(48)
                stateListAnimator = null
                background = GradientDrawable().apply {
                    setColor(surfaceColor)
                    cornerRadius = dp(12).toFloat()
                    setStroke(dp(1), borderColor)
                }
                setOnClickListener { finish() }
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bgColor)
            addView(header, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            addView(preview, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
            addView(footer, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        ViewCompat.setOnApplyWindowInsetsListener(layout) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(layout)

        val main = ContextCompat.getMainExecutor(this)
        camera = LifecycleCameraController(this)
        val ready = camera.initializationFuture
        ready.addListener({
            if (isFinishing || isDestroyed) return@addListener
            try {
                ready.get()
                if (!camera.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) {
                    camera.cameraSelector = CameraSelector.DEFAULT_FRONT_CAMERA
                }
                camera.setEnabledUseCases(CameraController.IMAGE_ANALYSIS)
                camera.setImageAnalysisAnalyzer(main, MlKitAnalyzer(
                    listOf(scanner), ImageAnalysis.COORDINATE_SYSTEM_ORIGINAL, main
                ) { result ->
                    val value = result.getValue(scanner)?.firstNotNullOfOrNull { it.rawValue }
                    if (!isFinishing && !isDestroyed && value != null) {
                        setResult(RESULT_OK, Intent().putExtra(scanValue, value))
                        finish()
                    }
                })
                preview.controller = camera
                camera.bindToLifecycle(this)
                camera.cameraInfo?.cameraState?.observe(this) { state ->
                    if (state.error != null) fail("A câmera está indisponível. Confira o acesso à câmera e tente novamente.")
                }
            } catch (_: Exception) {
                fail("Não foi possível iniciar a câmera deste aparelho.")
            }
        }, main)
    }

    private fun fail(message: String) {
        setResult(RESULT_CANCELED, Intent().putExtra(scanError, message))
        finish()
    }

    override fun onResume() {
        super.onResume()
        recentsPrivacyCover.hide()
    }

    override fun onUserLeaveHint() {
        recentsPrivacyCover.show()
        super.onUserLeaveHint()
    }

    override fun onPause() {
        recentsPrivacyCover.show()
        super.onPause()
    }

    override fun onDestroy() {
        if (::camera.isInitialized) {
            camera.clearImageAnalysisAnalyzer()
            camera.unbind()
        }
        scanner.close()
        super.onDestroy()
    }
}
