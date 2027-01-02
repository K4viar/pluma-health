package br.com.plumahealth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class MicrophoneCaptureCoordinatorTest {
    @Test
    fun cancelBeforeStartCommandSettlesUnstartedListenerWithoutStoppingForegroundServiceEarly() {
        val coordinator = MicrophoneCaptureCoordinator<String>()
        val s1 = coordinator.beginStart("tok-1", "listener-1")
        assertNotNull(s1)

        // User stops before Android delivers onStartCommand().
        val stop = coordinator.stopSession("tok-1")
        assertEquals("listener-1", stop.unstartedListener)
        assertFalse(stop.stopActiveService)
        // Must not call context.stopService() while startForegroundService() is in flight (API 26-30).
        assertFalse(stop.stopServiceByContext)

        // Late onStartCommand() promotes to foreground, sees stale session, and detaches cleanly.
        val cmd = coordinator.onStartCommand(s1!!, foregroundReady = true)
        assertFalse(cmd.shouldStartCapture)
        assertTrue(coordinator.detachService(s1))
    }

    @Test
    fun rapidRestartPreventsStaleSessionAndReadErrorFromKillingNewSession() {
        val coordinator = MicrophoneCaptureCoordinator<String>()
        val s1 = coordinator.beginStart("tok-1", "listener-1")!!
        val cmd1 = coordinator.onStartCommand(s1, foregroundReady = true)
        assertTrue(cmd1.shouldStartCapture)
        assertEquals("listener-1", coordinator.markAudioStarted(s1))

        // Session 1 stops and Session 2 starts immediately.
        val stop1 = coordinator.stopSession("tok-1")
        assertTrue(stop1.stopActiveService)
        val s2 = coordinator.beginStart("tok-2", "listener-2")!!
        val cmd2 = coordinator.onStartCommand(s2, foregroundReady = true)
        assertTrue(cmd2.shouldStartCapture)
        assertEquals("listener-2", coordinator.markAudioStarted(s2))

        // Stale frame sink and read error from Session 1 must never leak to or stop Session 2.
        assertNull(coordinator.activeFrameSink(s1))
        val err1 = coordinator.onReadError(s1)
        assertNull(err1.listener)
        assertFalse(err1.shouldStopService)
        assertFalse(coordinator.detachService(s1))

        // Session 2 remains intact.
        val sink2 = coordinator.activeFrameSink(s2)
        assertNotNull(sink2)
        assertEquals("tok-2", sink2!!.first)
        assertSame("listener-2", sink2.second)
    }

    @Test
    fun userStopRequestedStopsFramesImmediatelyWhileKeepingFinalizationWindowOpen() {
        val coordinator = MicrophoneCaptureCoordinator<String>()
        val s1 = coordinator.beginStart("tok-1", "listener-1")!!
        coordinator.onStartCommand(s1, foregroundReady = true)
        coordinator.markAudioStarted(s1)

        val active = coordinator.onUserStopRequested()
        assertNotNull(active)
        assertEquals("tok-1", active!!.token)
        assertTrue(active.started)

        // No further PCM frames may be emitted once user tapped Stop.
        assertNull(coordinator.activeFrameSink(s1))
        assertTrue(coordinator.shouldStopServiceFor(s1))

        // Wrong token cannot tear down this session; matching token does.
        assertFalse(coordinator.stopSession("other-token").stopActiveService)
        val finalStop = coordinator.stopSession("tok-1")
        assertTrue(finalStop.stopActiveService)
        assertNull(finalStop.unstartedListener)
    }

    @Test
    fun serviceDestructionNotifiesActiveListenerWhetherStartedOrStarting() {
        val coordinator = MicrophoneCaptureCoordinator<String>()
        val s1 = coordinator.beginStart("tok-1", "listener-1")!!
        coordinator.onStartCommand(s1, foregroundReady = true)

        val destroyedBeforeStart = coordinator.onServiceDestroyed(runningSessionId = 0L)
        assertNotNull(destroyedBeforeStart)
        assertEquals("listener-1", destroyedBeforeStart!!.listener)
        assertFalse(destroyedBeforeStart.started)

        val s2 = coordinator.beginStart("tok-2", "listener-2")!!
        coordinator.onStartCommand(s2, foregroundReady = true)
        coordinator.markAudioStarted(s2)

        val destroyedWhileRunning = coordinator.onServiceDestroyed(runningSessionId = s2)
        assertNotNull(destroyedWhileRunning)
        assertEquals("listener-2", destroyedWhileRunning!!.listener)
        assertTrue(destroyedWhileRunning.started)
        assertNull(coordinator.activeFrameSink(s2))
    }

    @Test
    fun stopAudioOnlyKeepsForegroundAliveAfterStartAndRejectsBeforeStart() {
        val coordinator = MicrophoneCaptureCoordinator<String>()
        val s1 = coordinator.beginStart("tok-1", "listener-1")!!
        val earlyStop = coordinator.stopAudioOnly("tok-1")
        assertEquals("listener-1", earlyStop.unstartedListener)
        assertFalse(earlyStop.stopServiceByContext)
        coordinator.onStartCommand(s1, foregroundReady = true)

        val s2 = coordinator.beginStart("tok-2", "listener-2")!!
        coordinator.onStartCommand(s2, foregroundReady = true)
        coordinator.markAudioStarted(s2)
        val audioOnlyStop = coordinator.stopAudioOnly("tok-2")
        assertNull(audioOnlyStop.unstartedListener)
        assertFalse(audioOnlyStop.stopActiveService)
        assertEquals(s2, audioOnlyStop.sessionId)
        assertNull(coordinator.activeFrameSink(s2))

        val release = coordinator.stopSession("tok-2")
        assertTrue(release.stopActiveService)
    }
}
