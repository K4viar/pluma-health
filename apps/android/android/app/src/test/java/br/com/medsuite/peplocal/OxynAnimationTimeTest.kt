package br.com.medsuite.peplocal

import org.junit.Assert.assertEquals
import org.junit.Test

class OxynAnimationTimeTest {
    @Test fun sameDurationAtDifferentRefreshRates() {
        for (hz in listOf(24, 30, 48, 60, 90, 120, 144, 165, 240)) {
            val clock = OxynAnimationTime()
            var elapsed = 0.0
            for (frame in 0..hz * 5) elapsed += clock.advance(frame * 1_000_000_000L / hz)
            assertEquals("$hz Hz", 5.0, elapsed, 1e-9)
        }
    }

    @Test fun variableRefreshDroppedFramesAndPause() {
        val clock = OxynAnimationTime()
        assertEquals(0.0, clock.advance(0L), 0.0)
        assertEquals(0.016, clock.advance(16_000_000L), 1e-12)
        assertEquals(0.008, clock.advance(24_000_000L), 1e-12)
        assertEquals(0.250, clock.advance(274_000_000L), 1e-12)
        assertEquals(0.0, clock.advance(273_000_000L), 0.0)
        assertEquals(0.006, clock.advance(280_000_000L), 1e-12)
        clock.pause()
        assertEquals(0.0, clock.advance(20_000_000_000L), 0.0)
        assertEquals(0.010, clock.advance(20_010_000_000L), 1e-12)
    }
}
