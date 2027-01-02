package br.com.plumahealth

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.content.Intent
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.PersistableBundle
import android.view.ViewTreeObserver
import android.view.Window
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise
import com.facebook.react.interfaces.ExtraWindowEventListener
import com.facebook.react.uimanager.ViewManager
import android.util.Base64
import java.security.MessageDigest
import java.util.GregorianCalendar
import java.util.Locale
import java.util.UUID
import okhttp3.Cookie
import com.facebook.react.modules.network.CookieJarContainer
import okhttp3.CookieJar
import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException
import okhttp3.HttpUrl

object HubCookies : CookieJarContainer {
    override fun setCookieJar(cookieJar: CookieJar) = Unit
    override fun removeCookieJar() = Unit
    private var generation = 0L
    private val requestGeneration = ThreadLocal<Long>()
    @Synchronized fun generation() = generation

    fun guard(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val header = "X-Pluma-Android-Cookie-Epoch"
        val atStart = generation()
        val expected = request.header(header)
        if (expected != null && expected != atStart.toString()) throw IOException("Sessão encerrada.")
        val omitCookies = request.header("X-Pluma-Android-Omit-Cookies") == "1"
        val capture =
            omitCookies ||
                request.header("Sec-WebSocket-Protocol")?.startsWith("pluma-capture.") == true
        requestGeneration.set(if (capture) -1L else atStart)
        return try {
            chain.proceed(
                request
                    .newBuilder()
                    .removeHeader(header)
                    .removeHeader("X-Pluma-Android-Omit-Cookies")
                    .apply { if (capture) removeHeader("Cookie") }
                    .build(),
            )
        } finally {
            requestGeneration.remove()
        }
    }

    private val origins = mutableMapOf<Triple<String, String, Int>, MutableMap<Pair<String, String>, Cookie>>()
    private fun origin(url: HttpUrl) = Triple(url.scheme, url.host, url.port)

    @Synchronized override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (requestGeneration.get() != generation) return
        val jar = origins.getOrPut(origin(url)) { mutableMapOf() }
        for (cookie in cookies) {
            val key = Pair(cookie.name, cookie.path)
            if (cookie.expiresAt <= System.currentTimeMillis()) jar.remove(key)
            else jar[key] = cookie
        }
    }

    @Synchronized override fun loadForRequest(url: HttpUrl): List<Cookie> =
        if (requestGeneration.get() != generation) emptyList() else origins[origin(url)]?.values?.filter { it.expiresAt > System.currentTimeMillis() && it.matches(url) } ?: emptyList()

    @Synchronized fun clear() { generation++; origins.clear() }
}

object CaptureLinks {
    private var pending: String? = null
    @Synchronized fun remember(value: String) { if (value.length <= 4096) pending = value }
    @Synchronized fun take(): String? = pending.also { pending = null }
}

class HubPlatform(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener, ExtraWindowEventListener {
    private val extraWindows = LinkedHashMap<Window, ViewTreeObserver.OnPreDrawListener>()
    @Volatile private var systemBarsDark: Boolean? = null
    @Volatile private var systemBarsBackground: String? = null
    @Volatile private var systemBarsColor: Int? = null
    private val listener = object : BaseActivityEventListener() {
        override fun onNewIntent(intent: Intent) {
            if (context.hasActiveReactInstance()) context.emitDeviceEvent("plumaCaptureLink", null)
        }
    }
    private val networkLock = Any()
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private val networkTracker = NetworkChangeTracker<Network>()

    init {
        context.addActivityEventListener(listener)
        context.addLifecycleEventListener(this)
        context.addExtraWindowEventListener(this)
    }

    private fun transportsMask(caps: NetworkCapabilities): Int {
        var mask = 0
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) mask = mask or 1
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) mask = mask or 2
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) mask = mask or 4
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) mask = mask or 8
        return mask
    }

    private fun emitNetworkChanged() {
        if (context.hasActiveReactInstance()) {
            context.emitDeviceEvent("plumaNetworkChanged", null)
        }
    }

    private fun startNetworkObserver() {
        synchronized(networkLock) {
            if (networkCallback != null) return
            val manager = context.getSystemService(ConnectivityManager::class.java) ?: return
            val initialNetwork = manager.activeNetwork
            val initialTransports =
                initialNetwork?.let(manager::getNetworkCapabilities)?.let(::transportsMask) ?: 0
            networkTracker.reset(initialNetwork, initialTransports)
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                    val transports = transportsMask(capabilities)
                    val changed = synchronized(networkLock) {
                        networkCallback === this &&
                            networkTracker.onCapabilitiesChanged(network, transports)
                    }
                    if (changed) emitNetworkChanged()
                }

                override fun onLost(network: Network) {
                    val changed = synchronized(networkLock) {
                        networkCallback === this && networkTracker.onLost(network)
                    }
                    if (changed) emitNetworkChanged()
                }
            }
            try {
                manager.registerDefaultNetworkCallback(callback)
                networkCallback = callback
            } catch (_: Exception) {
                networkCallback = null
                networkTracker.reset()
            }
        }
    }

    private fun stopNetworkObserver() {
        val callback = synchronized(networkLock) {
            val current = networkCallback
            networkCallback = null
            networkTracker.reset()
            current
        } ?: return
        try {
            context.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback)
        } catch (_: Exception) {
            // Already unregistered or ConnectivityManager unavailable during teardown.
        }
    }

    override fun onHostResume() {
        startNetworkObserver()
    }

    override fun onHostPause() {
        stopNetworkObserver()
    }

    override fun onHostDestroy() {
        stopNetworkObserver()
    }

    override fun invalidate() {
        stopNetworkObserver()
        context.removeLifecycleEventListener(this)
        context.removeActivityEventListener(listener)
        context.removeExtraWindowEventListener(this)
        context.runOnUiQueueThread {
            for ((window, preDraw) in extraWindows) {
                val observer = window.decorView.viewTreeObserver
                if (observer.isAlive) observer.removeOnPreDrawListener(preDraw)
            }
            extraWindows.clear()
        }
        super.invalidate()
    }

    @Suppress("DEPRECATION")
    override fun onExtraWindowCreate(window: Window) {
        val existing = extraWindows.remove(window)
        if (existing != null) {
            val observer = window.decorView.viewTreeObserver
            if (observer.isAlive) observer.removeOnPreDrawListener(existing)
        }
        val darkNow = systemBarsDark ?: isPlumaDarkTheme(context)
        val parsedNow = systemBarsColor ?: parsePlumaBarColor(darkNow, systemBarsBackground)
        applyPlumaSystemBarsToWindow(
            window,
            darkNow,
            systemBarsBackground,
            paintDecor = false,
            parsedColor = parsedNow,
        )
        // ReactModalHostView.updateProperties() re-runs Window.enableEdgeToEdge() on
        // subsequent prop updates, resetting navigationBarColor to transparent with a
        // light contrast scrim when the OS is in Light Mode while Pluma is in Dark Mode.
        val preDraw = ViewTreeObserver.OnPreDrawListener {
            val dark = systemBarsDark ?: isPlumaDarkTheme(context)
            val parsedColor = systemBarsColor ?: parsePlumaBarColor(dark, systemBarsBackground)
            val expectedNavColor = expectedPlumaNavBarColor(dark, parsedColor)
            val colorMismatch =
                Build.VERSION.SDK_INT < 35 && window.navigationBarColor != expectedNavColor
            val contrastForced =
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && window.isNavigationBarContrastEnforced
            if (colorMismatch || contrastForced) {
                applyPlumaSystemBarsToWindow(
                    window,
                    dark,
                    systemBarsBackground,
                    paintDecor = false,
                    parsedColor = parsedColor,
                )
            }
            true
        }
        extraWindows[window] = preDraw
        val observer = window.decorView.viewTreeObserver
        if (observer.isAlive) observer.addOnPreDrawListener(preDraw)
    }

    override fun onExtraWindowDestroy(window: Window) {
        val preDraw = extraWindows.remove(window) ?: return
        val observer = window.decorView.viewTreeObserver
        if (observer.isAlive) observer.removeOnPreDrawListener(preDraw)
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun takeCaptureLink(): String? = CaptureLinks.take()

    private val preferences = context.getSharedPreferences("hub", Context.MODE_PRIVATE)
    override fun getName() = "PlumaHubPlatform"

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun getOrigin(): String = preferences.getString("origin", "") ?: ""

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun getEnvironmentId(): String = preferences.getString("environmentId", "") ?: ""

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun setConnection(origin: String, routesJson: String, environmentId: String): Boolean {
        preferences.edit()
            .putString("origin", origin)
            .putString("savedRoutes", routesJson)
            .putString("environmentId", environmentId)
            .apply()
        return true
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun getThemePreference(): String = preferences.getString("theme", "system") ?: "system"

    @ReactMethod
    fun setThemePreference(theme: String) {
        val value = if (theme == "light" || theme == "dark") theme else "system"
        preferences.edit().putString("theme", value).apply()
    }

    @ReactMethod
    fun setSystemBars(dark: Boolean, backgroundColor: String) {
        val parsedColor = parsePlumaBarColor(dark, backgroundColor)
        systemBarsDark = dark
        systemBarsBackground = backgroundColor
        systemBarsColor = parsedColor
        val activity = context.currentActivity ?: return
        activity.runOnUiThread {
            applyPlumaSystemBars(activity, dark, backgroundColor, parsedColor = parsedColor)
            for (window in extraWindows.keys) {
                applyPlumaSystemBarsToWindow(
                    window,
                    dark,
                    backgroundColor,
                    paintDecor = false,
                    parsedColor = parsedColor,
                )
            }
        }
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun getSavedRoutes(): String = preferences.getString("savedRoutes", "") ?: ""

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun getRoutePreference(): String = preferences.getString("routePreference", "auto") ?: "auto"

    @ReactMethod
    fun setRoutePreference(preference: String) {
        val value = if (preference == "lan-first" || preference == "tailscale-first") preference else "auto"
        preferences.edit().putString("routePreference", value).apply()
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun cookieEpoch(): Double = HubCookies.generation().toDouble()

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun clearCookies(): Boolean {
        HubCookies.clear()
        return true
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun newRequestId(): String = UUID.randomUUID().toString()

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun sha256Base64Url(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    // Native date/time pickers (UI guides audit F-38): platform dialogs keep
    // TalkBack and keyboard behaviour; resolve null on cancel so the JS
    // side never applies a partial edit.
    @ReactMethod
    fun pickDate(year: Double, month: Double, day: Double, promise: Promise) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("picker_unavailable", "Seletor de data indisponível.")
            return
        }
        var settled = false
        fun settle(value: String?) {
            if (!settled) {
                settled = true
                promise.resolve(value)
            }
        }
        activity.runOnUiThread {
            try {
                val initialYear = year.toInt()
                val initialMonth = (month.toInt() - 1).coerceIn(0, 11)
                val lastDay = GregorianCalendar(initialYear, initialMonth, 1)
                    .getActualMaximum(GregorianCalendar.DAY_OF_MONTH)
                val dialog = DatePickerDialog(
                    activity,
                    { _, pickedYear, pickedMonth, pickedDay ->
                        settle(
                            "%04d-%02d-%02d".format(Locale.US, pickedYear, pickedMonth + 1, pickedDay)
                        )
                    },
                    initialYear,
                    initialMonth,
                    day.toInt().coerceIn(1, lastDay),
                )
                dialog.setOnCancelListener { settle(null) }
                dialog.setOnDismissListener { settle(null) }
                dialog.show()
                dialog.window?.let {
                    applyPlumaSystemBarsToWindow(
                        it,
                        systemBarsDark ?: isPlumaDarkTheme(activity),
                        systemBarsBackground,
                        paintDecor = false,
                    )
                }
            } catch (error: Exception) {
                if (!settled) {
                    settled = true
                    promise.reject("picker_failed", "Não foi possível abrir o seletor de data.", error)
                }
            }
        }
    }

    @ReactMethod
    fun pickTime(hour: Double, minute: Double, promise: Promise) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("picker_unavailable", "Seletor de horário indisponível.")
            return
        }
        var settled = false
        fun settle(value: String?) {
            if (!settled) {
                settled = true
                promise.resolve(value)
            }
        }
        activity.runOnUiThread {
            try {
                val dialog = TimePickerDialog(
                    activity,
                    { _, pickedHour, pickedMinute ->
                        settle("%02d:%02d".format(Locale.US, pickedHour, pickedMinute))
                    },
                    hour.toInt().coerceIn(0, 23),
                    minute.toInt().coerceIn(0, 59),
                    true,
                )
                dialog.setOnCancelListener { settle(null) }
                dialog.setOnDismissListener { settle(null) }
                dialog.show()
                dialog.window?.let {
                    applyPlumaSystemBarsToWindow(
                        it,
                        systemBarsDark ?: isPlumaDarkTheme(activity),
                        systemBarsBackground,
                        paintDecor = false,
                    )
                }
            } catch (error: Exception) {
                if (!settled) {
                    settled = true
                    promise.reject("picker_failed", "Não foi possível abrir o seletor de horário.", error)
                }
            }
        }
    }

    @ReactMethod
    fun copyText(text: String, promise: Promise) {
        try {
            val clipboard = context.getSystemService(ClipboardManager::class.java)
                ?: throw IllegalStateException("Área de transferência indisponível.")
            val clip = ClipData.newPlainText("Pluma Health", text)
            clip.description.extras = PersistableBundle().apply {
                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
            }
            clipboard.setPrimaryClip(clip)
            promise.resolve(null)
        } catch (error: Exception) {
            promise.reject("clipboard_failed", "Não foi possível copiar o texto.", error)
        }
    }
}

class HubPlatformPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(HubPlatform(context), SnapshotFiles(context), QrScanner(context))
    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
