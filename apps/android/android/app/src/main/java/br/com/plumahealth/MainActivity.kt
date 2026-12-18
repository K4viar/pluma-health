package br.com.plumahealth

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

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
        else window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        super.onCreate(null)
    }
}
