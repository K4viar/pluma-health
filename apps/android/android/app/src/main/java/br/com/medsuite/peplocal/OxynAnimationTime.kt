package br.com.medsuite.peplocal

/** Monotonic active animation time. Dropped frames advance the full elapsed interval. */
internal class OxynAnimationTime {
    private var previous = -1L

    fun advance(frameTimeNanos: Long): Double {
        val last = previous
        if (frameTimeNanos <= last) return 0.0
        previous = frameTimeNanos
        return if (last < 0) 0.0 else (frameTimeNanos - last) / 1_000_000_000.0
    }

    fun pause() { previous = -1L }
}
