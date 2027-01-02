package br.com.plumahealth

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import androidx.core.view.WindowCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

internal fun isPlumaDarkTheme(context: Context): Boolean {
    val pref = context.getSharedPreferences("hub", Context.MODE_PRIVATE).getString("theme", "system")
    return when (pref) {
        "dark" -> true
        "light" -> false
        else -> (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
    }
}

@Suppress("DEPRECATION")
internal fun applyPlumaSystemBars(activity: Activity, dark: Boolean, backgroundColorHex: String? = null) {
    val window = activity.window ?: return
    val fallback = if (dark) "#0f1a15" else "#f6f3ea"
    val color = try {
        Color.parseColor(backgroundColorHex ?: fallback)
    } catch (_: IllegalArgumentException) {
        Color.parseColor(fallback)
    }
    window.decorView.setBackgroundColor(color)
    window.statusBarColor = color
    window.navigationBarColor = color
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        window.isNavigationBarContrastEnforced = false
    }
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !dark
    controller.isAppearanceLightNavigationBars = !dark
}

class MainActivity : ReactActivity() {
    override fun getMainComponentName() = "PlumaHealth"
    override fun createReactActivityDelegate(): ReactActivityDelegate =
        DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

    private fun receive(intent: Intent) {
        if (intent.action != Intent.ACTION_VIEW) return
        val link = intent.getStringExtra("plumaUrl") ?: return
        intent.removeExtra("plumaUrl")
        intent.data = null
        intent.action = Intent.ACTION_MAIN
        CaptureLinks.remember(link)
    }

    override fun onNewIntent(intent: Intent) {
        receive(intent)
        super.onNewIntent(intent)
        setIntent(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        receive(intent)
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        super.onCreate(null)
        applyPlumaSystemBars(this, isPlumaDarkTheme(this))
    }
}
