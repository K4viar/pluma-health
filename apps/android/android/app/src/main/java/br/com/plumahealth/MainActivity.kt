package br.com.plumahealth

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.Window
import androidx.core.view.WindowCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

private const val plumaDarkBarHex = "#0f1a15"
private const val plumaLightBarHex = "#f6f3ea"
private const val recentsPrivacyCoverTag = "pluma-recents-privacy-cover"

internal fun isPlumaDarkTheme(context: Context): Boolean {
    val pref = context.getSharedPreferences("hub", Context.MODE_PRIVATE).getString("theme", "system")
    return when (pref) {
        "dark" -> true
        "light" -> false
        else -> (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
    }
}

internal fun parsePlumaBarColor(dark: Boolean, backgroundColorHex: String? = null): Int {
    val fallback = if (dark) plumaDarkBarHex else plumaLightBarHex
    return try {
        Color.parseColor(backgroundColorHex ?: fallback)
    } catch (_: IllegalArgumentException) {
        Color.parseColor(fallback)
    }
}

internal fun expectedPlumaNavBarColor(dark: Boolean, barColor: Int): Int =
    if (!dark && Build.VERSION.SDK_INT < Build.VERSION_CODES.O) Color.parseColor(plumaDarkBarHex)
    else barColor

@Suppress("DEPRECATION")
internal fun applyPlumaSystemBarsToWindow(
    window: Window,
    dark: Boolean,
    backgroundColorHex: String? = null,
    paintDecor: Boolean = true,
    parsedColor: Int? = null,
) {
    val color = parsedColor ?: parsePlumaBarColor(dark, backgroundColorHex)
    val navColor = expectedPlumaNavBarColor(dark, color)
    if (paintDecor) {
        window.decorView.setBackgroundColor(color)
        window.statusBarColor = color
    }
    window.navigationBarColor = navColor
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        window.isNavigationBarContrastEnforced = false
    }
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !dark
    controller.isAppearanceLightNavigationBars = !dark
}

internal fun applyPlumaSystemBars(
    activity: Activity,
    dark: Boolean,
    backgroundColorHex: String? = null,
    parsedColor: Int? = null,
) {
    val window = activity.window ?: return
    applyPlumaSystemBarsToWindow(
        window,
        dark,
        backgroundColorHex,
        paintDecor = true,
        parsedColor = parsedColor,
    )
}

/**
 * Protects Android <= 12 Recents snapshots without setting FLAG_SECURE (which would also
 * block intentional foreground screenshots). On Android 13+, setRecentsScreenshotEnabled(false)
 * handles Recents directly at the OS level.
 */
internal class RecentsPrivacyCover(private val activity: Activity) {
    fun configure() {
        if (Build.VERSION.SDK_INT >= 33) {
            activity.setRecentsScreenshotEnabled(false)
        }
    }

    fun show() {
        if (Build.VERSION.SDK_INT >= 33) return
        val decor = activity.window?.decorView as? ViewGroup ?: return
        val color = parsePlumaBarColor(isPlumaDarkTheme(activity))
        val existing = decor.findViewWithTag<View>(recentsPrivacyCoverTag)
        if (existing != null) {
            existing.setBackgroundColor(color)
            existing.bringToFront()
            return
        }
        val cover = View(activity).apply {
            tag = recentsPrivacyCoverTag
            setBackgroundColor(color)
            isClickable = false
            isFocusable = false
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        decor.addView(
            cover,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
    }

    fun hide() {
        if (Build.VERSION.SDK_INT >= 33) return
        val decor = activity.window?.decorView as? ViewGroup ?: return
        val existing = decor.findViewWithTag<View>(recentsPrivacyCoverTag) ?: return
        decor.removeView(existing)
    }
}

class MainActivity : ReactActivity() {
    private val recentsPrivacyCover by lazy { RecentsPrivacyCover(this) }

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
        recentsPrivacyCover.configure()
        super.onCreate(null)
        applyPlumaSystemBars(this, isPlumaDarkTheme(this))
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

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyPlumaSystemBars(this, isPlumaDarkTheme(this))
    }
}
