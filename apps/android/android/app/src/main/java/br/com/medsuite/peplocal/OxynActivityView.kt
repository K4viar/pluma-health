package br.com.medsuite.peplocal

// Android Canvas port of the Oxyn scenes (MIT; see licenses/Oxyn-MIT.txt).
// Keep the geometry and motion constants aligned with packages/ui/src/primitives/oxyn.
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver
import android.view.animation.PathInterpolator
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.uimanager.annotations.ReactProp
import kotlin.math.*

private const val TAU = 2 * PI
private val easeInOut = PathInterpolator(0.77f, 0f, 0.175f, 1f)
private val easeOut = PathInterpolator(0.23f, 1f, 0.32f, 1f)
private fun clamp(v: Double) = v.coerceIn(0.0, 1.0)
private fun frac(v: Double) = v - floor(v)
private fun ease(v: Double) = easeInOut.getInterpolation(clamp(v).toFloat()).toDouble()
private fun out(v: Double) = easeOut.getInterpolation(clamp(v).toFloat()).toDouble()
private fun cubic(v: Double) = if (v < .5) 4 * v * v * v else 1 - (-2 * v + 2).pow(3) / 2
private fun bump(v: Double) = if (abs(v) < 1) .5 + .5 * cos(PI * v) else 0.0
private fun beat(v: Double, width: Double): Double {
    val u = frac(v) / width
    return if (u < 1) .5 - .5 * cos(TAU * u) else 0.0
}
private fun pop(v: Double, rise: Double, fall: Double) = when {
    v < 0 || v >= rise + fall -> 0.0
    v < rise -> out(v / rise)
    else -> 1 - out((v - rise) / fall)
}

private object OxynNoise {
    private val perm = IntArray(512).also { result ->
        val p = IntArray(256) { it }
        var seed = 1337L
        for (i in 255 downTo 1) {
            seed = seed * 16807 % 2147483647
            val j = (seed % (i + 1)).toInt()
            val value = p[i]; p[i] = p[j]; p[j] = value
        }
        for (i in result.indices) result[i] = p[i and 255]
    }
    private fun fade(t: Double) = t * t * t * (t * (t * 6 - 15) + 10)
    private fun lerp(a: Double, b: Double, t: Double) = a + (b - a) * t
    private fun grad(hash: Int, x: Double, y: Double, z: Double): Double {
        val h = hash and 15
        val u = if (h < 8) x else y
        val v = if (h < 4) y else if (h == 12 || h == 14) x else z
        return (if (h and 1 == 0) u else -u) + (if (h and 2 == 0) v else -v)
    }
    fun sample(px: Double, py: Double, pz: Double): Double {
        val fx = floor(px); val fy = floor(py); val fz = floor(pz)
        val x = px - fx; val y = py - fy; val z = pz - fz
        val X = fx.toInt() and 255; val Y = fy.toInt() and 255; val Z = fz.toInt() and 255
        val u = fade(x); val v = fade(y); val w = fade(z)
        val a = perm[X] + Y; val b = perm[X + 1] + Y
        val aa = perm[a] + Z; val ab = perm[a + 1] + Z
        val ba = perm[b] + Z; val bb = perm[b + 1] + Z
        return lerp(
            lerp(lerp(grad(perm[aa], x, y, z), grad(perm[ba], x - 1, y, z), u),
                lerp(grad(perm[ab], x, y - 1, z), grad(perm[bb], x - 1, y - 1, z), u), v),
            lerp(lerp(grad(perm[aa + 1], x, y, z - 1), grad(perm[ba + 1], x - 1, y, z - 1), u),
                lerp(grad(perm[ab + 1], x, y - 1, z - 1), grad(perm[bb + 1], x - 1, y - 1, z - 1), u), v), w)
    }
}

// One callback for every display vsync, shared by all visible indicators.
// The system selects the actual refresh rate; no fixed timer or per-view callbacks.
private object OxynFrameClock {
    private val active = LinkedHashSet<OxynActivityView>()
    private val choreographer by lazy { Choreographer.getInstance() }
    private var scheduled = false
    private val frame = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            scheduled = false
            val iterator = active.iterator()
            while (iterator.hasNext()) {
                val view = iterator.next()
                if (view.canAnimate()) {
                    view.advanceFrame(frameTimeNanos)
                } else {
                    view.pauseFrameTime()
                    iterator.remove()
                }
            }
            schedule()
        }
    }
    private fun schedule() {
        if (!scheduled && active.isNotEmpty()) {
            scheduled = true
            choreographer.postFrameCallback(frame)
        }
    }
    fun register(view: OxynActivityView) {
        active.add(view)
        schedule()
    }
    fun unregister(view: OxynActivityView) {
        active.remove(view)
        view.pauseFrameTime()
        if (active.isEmpty() && scheduled) {
            choreographer.removeFrameCallback(frame)
            scheduled = false
        }
    }
}

class OxynActivityView(context: Context) : View(context) {
    private val brush = Paint(Paint.ANTI_ALIAS_FLAG)
    private val path = Path()
    private val bounds = RectF()
    private val visibleBounds = Rect()
    private val density = resources.displayMetrics.density
    private var tint = Color.rgb(20, 77, 70)
    private var kind = "load"
    private var paused = false
    private var level = .5
    private var shownLevel = .5
    private var elapsed = 0.0
    private val frameTime = OxynAnimationTime()
    private var scrollObserver: ViewTreeObserver? = null
    private val scrollListener = ViewTreeObserver.OnScrollChangedListener { if (canAnimate()) invalidate() }
    private var cosines = DoubleArray(0)
    private var sines = DoubleArray(0)
    private var xs = FloatArray(0)
    private var ys = FloatArray(0)

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS; isClickable = false }
    fun updateKind(value: String?) {
        val next = value ?: "load"
        if (kind != next) { kind = next; elapsed = 0.0; frameTime.pause(); invalidate() }
    }
    fun updateTint(value: String?) {
        val next = try { Color.parseColor(value ?: "#144d46") } catch (_: IllegalArgumentException) { Color.rgb(20, 77, 70) }
        if (tint != next) { tint = next; invalidate() }
    }
    fun updateLevel(value: Float) {
        val next = if (value.isFinite()) value.toDouble().coerceIn(0.0, 1.0) else 0.0
        level = next // The active render loop samples this; paused/offscreen meters do not repaint.
    }
    fun updatePaused(value: Boolean) {
        if (paused != value) {
            paused = value
            frameTime.pause()
            if (paused) OxynFrameClock.unregister(this)
            invalidate()
        }
    }
    private fun motionAllowed() = !paused && (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled())
    internal fun canAnimate() = motionAllowed() && isAttachedToWindow && isShown &&
        windowVisibility == VISIBLE && getGlobalVisibleRect(visibleBounds) && !visibleBounds.isEmpty
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        scrollObserver = viewTreeObserver.also { it.addOnScrollChangedListener(scrollListener) }
        frameTime.pause(); invalidate()
    }
    override fun onDetachedFromWindow() {
        scrollObserver?.let { if (it.isAlive) it.removeOnScrollChangedListener(scrollListener) }
        scrollObserver = null
        OxynFrameClock.unregister(this)
        super.onDetachedFromWindow()
    }
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility); frameTime.pause()
        if (visibility == VISIBLE) invalidate() else OxynFrameClock.unregister(this)
    }
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible); frameTime.pause()
        if (isVisible) invalidate() else OxynFrameClock.unregister(this)
    }
    internal fun pauseFrameTime() { frameTime.pause() }
    internal fun advanceFrame(frameTimeNanos: Long) {
        val dt = frameTime.advance(frameTimeNanos)
        elapsed += dt
        shownLevel += (level - shownLevel) * (1 - exp(-dt / .075))
        // A high-refresh preference is a vote, not a forced display mode. Android can
        // lower it for power, thermal or user settings; older releases use actual vsync.
        if (Build.VERSION.SDK_INT >= 35) setRequestedFrameRate(REQUESTED_FRAME_RATE_CATEGORY_HIGH)
        invalidate()
    }
    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val pixels = min(width, height).toFloat()
        if (pixels <= 0) return
        val active = canAnimate()
        val size = pixels / density.toDouble()
        val t = if (motionAllowed()) elapsed else .65
        canvas.save()
        canvas.translate((width - pixels) / 2f, (height - pixels) / 2f)
        canvas.scale(density, density)
        brush.color = tint
        when (kind) {
            "read", "edit" -> drawDots(canvas, size, t, true)
            "voice", "listen", "analyze", "respond", "sync", "download", "voice-transfer" -> drawNoise(canvas, size, t)
            "vault", "transfer", "assemble" -> drawArcs(canvas, size, t)
            "wave", "wave-ping", "wave-upload" -> drawWave(canvas, size, t)
            else -> drawDots(canvas, size, t, false)
        }
        canvas.restore()
        // Native vsync; no JS frame callbacks or bridge traffic.
        if (active) OxynFrameClock.register(this) else OxynFrameClock.unregister(this)
    }
    private fun alpha(value: Double) { brush.alpha = (Color.alpha(tint) * clamp(value)).roundToInt() }
    private fun dotSwell(t: Double, d: Double, u: Double, row: Int, col: Double, rows: Int): Double = when (kind) {
        "search" -> if (row == 0) .5 else {
            val age = frac(t / 2 - col)
            if (age < .04) out(age / .04) else bump((age - .04) / .3)
        }
        "ping" -> {
            val phase = t % 2.65
            when {
                phase < .9 -> bump((d - (-.3 + ease(phase / .9) * 1.6)) / .3)
                phase >= 1.25 && phase < 2.15 -> .7 * bump((d - (1.3 - ease((phase - 1.25) / .9) * 1.6)) / .3)
                else -> 0.0
            }
        }
        "process" -> { val phase = frac((t - (u + 1) / 2 * .9) / 2.8) * 2.8; if (phase < 1.6) .5 - .5 * cos(TAU * phase / 1.6) else 0.0 }
        "upload" -> {
            val phase = t % 1.97
            val send = pop(phase - 1.1, .12, .35)
            val gather = .6 * bump((-1.75 + phase / 1.1 * (rows - 1 + 1.75) - (rows - 1 - row)) / 1.75)
            if (row == 0) send else if (row == 1) max(gather, .6 * send) else gather
        }
        "await" -> {
            val phase = t % 3.0
            val local = phase - if (row == 1) .03 * 2.4 else 0.0
            val value = max(pop(local, .05 * 2.4, .14 * 2.4), .7 * pop(local - .14 * 2.4, .05 * 2.4, .14 * 2.4))
            if (row == 0) value else if (row == 1) .35 * value else 0.0
        }
        "read" -> { val phase = t % 3.9; val age = phase / 3.5 * (rows + 3) - (row + col); if (phase >= 3.5 || age < 0 || age >= 3) 0.0 else if (age < .2) out(age / .2) else bump((age - .2) / 2.8) }
        "edit" -> {
            val slot = floor(t / 1.9).toInt() % 4
            val count = min(if (slot == 0 || slot == 3) 3 else 2, rows)
            val at = when (slot) { 0 -> .25; 1 -> .75; 2 -> 0.0; else -> .55 }
            val start = (at * (rows - count)).roundToInt()
            val step = row - start + col; val local = t % 1.9
            if (local >= 1.6 || step < 0 || step >= count) 0.0 else {
                val write = 1.6 * .55; val hold = 1.6 * .82
                val typed = out((local - step / count * write) / .18)
                if (local >= hold) typed * (1 - out((local - hold) / (1.6 - hold)))
                else if (row == start + count - 1 && col >= (rows - 1.0) / rows - 1e-6 && local >= write) typed * (1 - bump((local - write) / (hold - write) * 2 - 1)) else typed
            }
        }
        else -> { val phase = t % 3.5; val emptying = phase >= 1.6; val local = if (emptying) phase - 1.6 else phase; if (local >= 1.6) 0.0 else { val passed = ease((-.35 + local / 1.6 * 1.7 - d) / .35 + .5); if (emptying) 1 - passed else passed } }
    }
    private fun drawDots(canvas: Canvas, size: Double, t: Double, square: Boolean) {
        val n = if (size <= 22) 5 else if (size <= 38) 7 else if (size <= 76) 9 else 11
        val dotSize = (size * .062).coerceIn(1.35, 2.6); val scale = if (size <= 40) 1.7 else 1.5
        val center = size / 2; val reach = center - dotSize * scale / 2
        brush.style = Paint.Style.FILL
        fun dot(u: Double, v: Double, d: Double, row: Int, col: Double, rows: Int) {
            val s = clamp(dotSwell(t, d, u, row, col, rows))
            alpha(.28 + .72 * s)
            canvas.drawCircle((center + u * reach).toFloat(), (center + v * reach).toFloat(), (dotSize / 2 * (1 + (scale - 1) * s)).toFloat(), brush)
        }
        if (square) {
            for (row in 0 until n) for (col in 0 until n) {
                val u = col.toDouble() / (n - 1) * 2 - 1; val v = row.toDouble() / (n - 1) * 2 - 1
                dot(u, v, max(abs(u), abs(v)), row, col.toDouble() / n, n)
            }
        } else {
            val rings = (n - 1) / 2
            dot(0.0, 0.0, 0.0, 0, 0.0, rings + 1)
            for (k in 1..rings) {
                val r = k.toDouble() / rings; val count = (TAU * k).roundToInt()
                for (j in 0 until count) { val col = j.toDouble() / count; val a = col * TAU - PI / 2; dot(cos(a) * r, sin(a) * r, r, k, col, rings + 1) }
            }
        }
    }
    private fun drawArcs(canvas: Canvas, size: Double, t: Double) {
        val turns = (t * .35) % 2; val center = size / 2
        val width = (size * .062).coerceIn(1.25, 2.2); val spacing = (size * .165).coerceIn(2.6, 8.0)
        val count = if (size <= 20) 2 else 3; val segment = TAU / 3
        brush.style = Paint.Style.STROKE; brush.strokeWidth = width.toFloat(); brush.strokeCap = Paint.Cap.ROUND
        for (j in 0 until count) {
            val r = center - width - j * spacing; if (r <= width / 2) break
            val cap = width / 2 / r; val full = max(0.0, segment - PI / 6 - 2 * cap); val closed = max(0.0, segment - 2 * cap)
            var len = full; var turn = turns * TAU; var glow = 0.0
            when (kind) {
                "vault" -> { val x = turns * 2 - j * .08; val u = frac(x); val minimum = full * .12; val run = full - minimum; val head = minimum + run * cubic(clamp(u / .5)); val back = run * cubic(clamp((u - .5) / .5)); len = head - back; turn = floor(x) * segment + (segment - run) * u + (head + back) / 2 - full / 2 }
                "assemble" -> { glow = beat(turns - j * .15, .5); turn = turns * TAU * .5; len = full + (closed - full) * glow }
                "transfer" -> turn = if (j > 0) turns * TAU * .5 else segment / 2
            }
            val pivot = round(turn / (segment / 2)) * segment / 2
            val rot = j * segment / 2 - PI / 2 + (if (j % 2 == 0) 1 else -1) * (turn - pivot) + pivot
            val rest = .38 + .62 * (1 - j.toDouble() / max(1, count - 1)); val opacity = rest + (1 - rest) * glow
            bounds.set((center - r).toFloat(), (center - r).toFloat(), (center + r).toFloat(), (center + r).toFloat())
            for (i in 0 until 3) {
                val start = rot - len / 2 + i * segment
                alpha(opacity)
                if (kind == "transfer" && j == 0) {
                    alpha(opacity * .22); canvas.drawArc(bounds, (start * 180 / PI).toFloat(), (len * 180 / PI).toFloat(), false, brush)
                    val from = ease((frac(turns) - .5) / .4) * TAU; val to = ease(frac(turns) / .4) * TAU
                    val relative = frac((start + PI / 2) / TAU) * TAU
                    for (offset in -1..0) { val a = relative + offset * TAU; val lo = max(a, from); val hi = min(a + len, to); if (hi > lo) { alpha(opacity); canvas.drawArc(bounds, ((lo - PI / 2) * 180 / PI).toFloat(), ((hi - lo) * 180 / PI).toFloat(), false, brush) } }
                } else if (len > 0) canvas.drawArc(bounds, (start * 180 / PI).toFloat(), (len * 180 / PI).toFloat(), false, brush)
            }
        }
    }
    private fun drawNoise(canvas: Canvas, size: Double, t: Double) {
        val center = size / 2; val large = size >= 100; val count = if (size <= 24) 3 else 4
        val line = if (large) 1.5 else if (size <= 28) 1.35 else if (size <= 64) 1.25 else 1.05
        val amplitude = if (large) 9.0 else (size * .095).coerceIn(1.8, 8.0)
        val spacing = if (large) 4.0 else (size * .065).coerceIn(1.5, 3.5)
        val outer = max(1.0, center - amplitude - line)
        val samples = max(64, ceil(TAU * center / 3).toInt())
        if (cosines.size != samples) { cosines = DoubleArray(samples) { cos(TAU * it / samples) }; sines = DoubleArray(samples) { sin(TAU * it / samples) }; xs = FloatArray(samples); ys = FloatArray(samples) }
        val duration = when (kind) { "listen" -> 2.7; "analyze" -> 7.6; "respond" -> 3.2; "sync", "download", "voice-transfer" -> 2.4; else -> 4.0 }
        val loop = t / duration; val time = t * if (kind == "voice") .7 else .35
        brush.style = Paint.Style.STROKE; brush.strokeWidth = line.toFloat(); brush.strokeJoin = Paint.Join.ROUND
        for (j in 0 until count) {
            val k = 1 - j.toDouble() / (count - 1); val base = max(1.0, outer - j * spacing); var z = time - j * .14
            var wobble = 1.0; var push = 0.0; var glow = 0.0; var rest = .32 + .68 * k; var opacity = 1.0
            when (kind) {
                "voice" -> wobble = max(.18, shownLevel)
                "listen" -> wobble = .08 + .92 * (.5 - .5 * cos(TAU * (loop - j * .05)))
                "respond" -> { val pushed = beat(loop - (count - 1 - j) * .12, .4); wobble = .35; push = amplitude * .65 * pushed; glow = pushed }
                "sync", "download", "voice-transfer" -> { val along = frac(loop + (count - 1 - j).toDouble() / count); val direction = if (kind == "download") 1 - along else along; push = outer * (.12 + .88 * direction) - base; wobble = direction; rest = .32 + .68 * direction; opacity = out(along / .2) * (1 - out((along - .65) / .35)) }
                "analyze" -> { val there = 1 - abs(1 - 2 * frac(loop)); val at = cubic(there) * (count - 1); val near = max(0.0, 1 - abs(count - 1 - j - at) / 2); val lens = .5 - .5 * cos(PI * near); val focused = count - 1 - at; val pull = lens * .6; push = (j - focused) * spacing * pull; z = time - (j + (focused - j) * pull) * .14; wobble = 1 - .75 * lens; glow = lens * .8 }
            }
            val amp = amplitude * base / outer * wobble
            for (i in 0 until samples) { val r = base + push + tanh(OxynNoise.sample(cosines[i] * .85, sines[i] * .85, z) * 2.2) * amp; xs[i] = (center + cosines[i] * r).toFloat(); ys[i] = (center + sines[i] * r).toFloat() }
            alpha(opacity * (rest + (1 - rest) * min(1.0, glow)))
            path.rewind(); path.moveTo((xs.last() + xs[0]) / 2, (ys.last() + ys[0]) / 2)
            for (i in 0 until samples) { val next = (i + 1) % samples; path.quadTo(xs[i], ys[i], (xs[i] + xs[next]) / 2, (ys[i] + ys[next]) / 2) }
            path.close(); canvas.drawPath(path, brush)
        }
    }
    private fun drawWave(canvas: Canvas, size: Double, t: Double) {
        val bars = if (size <= 20) 5 else if (size <= 36) 7 else 9
        val mid = size / 2; val usable = size - min(4.0, size * .12); val center = (bars - 1) / 2.0
        var width = (size * .095).coerceIn(1.6, 6.0); var gap = (size * .08).coerceIn(1.2, 6.0)
        val span = bars * width + (bars - 1) * gap
        if (span > usable) { width *= usable / span; gap *= usable / span }
        val left = mid - (bars * width + (bars - 1) * gap) / 2
        val rest = (size * .2).coerceIn(2.0, 15.0); val tall = min(usable, max(rest + 4, min(60.0, size * .78)))
        brush.style = Paint.Style.FILL
        for (i in 0 until bars) {
            val lift = when (kind) {
                "wave-ping" -> { val half = center * .07; val cycle = 2 * half + 1.8; val phase = t % cycle; val distance = abs(i - center) * .07; max(swell(phase - distance, .3), swell(phase - half - .9 - (half - distance), .3)) }
                "wave-upload" -> { val drain = .4 + (bars - 1) * .07; val phase = t % (2 * drain); out((phase - i * .07) / .2) * (1 - out((phase - drain - i * .07) / .2)) }
                else -> { val phase = frac(t / 2.4); val o = i * .3 / 2.4; val w1 = .5 + .5 * sin(TAU * (phase + o)); val w2 = .5 + .5 * sin(TAU * (2 * phase - 2.3 * o + .3)); val w3 = .5 + .5 * sin(TAU * (3 * phase + 3.7 * o + .7)); val taper = .55 + .45 * cos(PI / 2 * abs(i - center) / center); taper * (.1 + .9 * (.5 * w1 + .3 * w2 + .2 * w3).pow(1.6)) }
            }
            val h = rest + (tall - rest) * clamp(lift); val top = if (kind == "wave-upload") mid + tall / 2 - h else mid - h / 2
            val x = left + i * (width + gap); val corner = min(width / 2, h / 2).toFloat()
            alpha(.35 + .65 * lift); canvas.drawRoundRect(x.toFloat(), top.toFloat(), (x + width).toFloat(), (top + h).toFloat(), corner, corner, brush)
        }
    }
    private fun swell(t: Double, duration: Double) = if (t < 0 || t >= duration) 0.0 else .5 - .5 * cos(TAU * t / duration)
}

class OxynActivityManager : SimpleViewManager<OxynActivityView>() {
    override fun getName() = "PlumaOxynActivity"
    override fun createViewInstance(context: ThemedReactContext) = OxynActivityView(context)
    @ReactProp(name = "kind") fun kind(view: OxynActivityView, value: String?) = view.updateKind(value)
    @ReactProp(name = "tint") fun tint(view: OxynActivityView, value: String?) = view.updateTint(value)
    @ReactProp(name = "level", defaultFloat = .5f) fun level(view: OxynActivityView, value: Float) = view.updateLevel(value)
    @ReactProp(name = "paused", defaultBoolean = false) fun paused(view: OxynActivityView, value: Boolean) = view.updatePaused(value)
}

class OxynActivityPackage : ReactPackage {
    @Deprecated("Required by ReactPackage for view-only packages")
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = emptyList()
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = listOf(OxynActivityManager())
}
