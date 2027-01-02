package br.com.plumahealth

/**
 * Pure session-lifecycle coordinator for [MicrophoneCaptureService].
 * Keeps start/stop/error/destroy races deterministic and JVM-testable without
 * depending on Android framework classes.
 */
internal class MicrophoneCaptureCoordinator<L : Any> {
    data class ActiveSession<L>(
        val sessionId: Long,
        val token: String,
        val listener: L,
        val started: Boolean,
    )

    data class StartCommandDecision<L>(
        val shouldStartCapture: Boolean,
        val token: String? = null,
        val listener: L? = null,
    )

    data class StopDecision<L>(
        val unstartedListener: L? = null,
        val stopActiveService: Boolean = false,
        val stopServiceByContext: Boolean = false,
        val sessionId: Long = 0L,
    )

    data class ReadErrorDecision<L>(
        val token: String? = null,
        val listener: L? = null,
        val shouldStopService: Boolean = false,
    )

    private val lock = Any()
    private var nextSessionId = 0L
    private var activeSessionId = 0L
    private var activeToken: String? = null
    private var listener: L? = null
    private var started = false
    private var audioStopped = false
    private var inFlightStarts = 0
    private var serviceAttached = false

    fun beginStart(token: String, captureListener: L): Long? =
        synchronized(lock) {
            if (activeSessionId != 0L) return null
            val sessionId = ++nextSessionId
            activeSessionId = sessionId
            activeToken = token
            listener = captureListener
            started = false
            audioStopped = false
            inFlightStarts += 1
            sessionId
        }

    fun onStartServiceCallFailed(sessionId: Long): L? =
        synchronized(lock) {
            if (inFlightStarts > 0) inFlightStarts -= 1
            if (activeSessionId != sessionId) return null
            val failed = listener
            clearActiveLocked()
            failed
        }

    fun onStartCommand(sessionId: Long, foregroundReady: Boolean): StartCommandDecision<L> =
        synchronized(lock) {
            if (inFlightStarts > 0) inFlightStarts -= 1
            if (!foregroundReady) {
                val failed =
                    if (activeSessionId == sessionId) {
                        listener.also { clearActiveLocked() }
                    } else {
                        null
                    }
                return StartCommandDecision(shouldStartCapture = false, listener = failed)
            }
            if (sessionId != 0L && activeSessionId == sessionId && !audioStopped) {
                serviceAttached = true
                StartCommandDecision(
                    shouldStartCapture = true,
                    token = activeToken,
                    listener = listener,
                )
            } else {
                StartCommandDecision(shouldStartCapture = false)
            }
        }

    fun markAudioStarted(sessionId: Long): L? =
        synchronized(lock) {
            if (activeSessionId != sessionId || audioStopped) return null
            started = true
            listener
        }

    fun failBeforeStart(sessionId: Long): L? =
        synchronized(lock) {
            if (activeSessionId != sessionId) return null
            val failed = listener
            clearActiveLocked()
            failed
        }

    fun activeFrameSink(sessionId: Long): Pair<String, L>? =
        synchronized(lock) {
            if (activeSessionId != sessionId || audioStopped) return null
            val token = activeToken ?: return null
            val currentListener = listener ?: return null
            token to currentListener
        }

    fun onReadError(sessionId: Long): ReadErrorDecision<L> =
        synchronized(lock) {
            if (activeSessionId != sessionId || audioStopped) {
                return ReadErrorDecision(shouldStopService = activeSessionId == 0L)
            }
            val token = activeToken
            val currentListener = listener
            clearActiveLocked()
            ReadErrorDecision(token = token, listener = currentListener, shouldStopService = true)
        }

    fun onUserStopRequested(): ActiveSession<L>? =
        synchronized(lock) {
            if (activeSessionId == 0L) return null
            audioStopped = true
            val token = activeToken ?: return null
            val currentListener = listener ?: return null
            ActiveSession(activeSessionId, token, currentListener, started)
        }

    fun stopAudioOnly(expectedToken: String?): StopDecision<L> =
        synchronized(lock) {
            if (activeSessionId == 0L) return StopDecision()
            if (expectedToken != null && activeToken != expectedToken) return StopDecision()
            audioStopped = true
            val unstarted = if (!started) listener else null
            if (!started) {
                val sid = activeSessionId
                val shouldStopActive = serviceAttached
                val shouldStopContext = !serviceAttached && inFlightStarts == 0
                clearActiveLocked()
                return StopDecision(
                    unstartedListener = unstarted,
                    stopActiveService = shouldStopActive,
                    stopServiceByContext = shouldStopContext,
                    sessionId = sid,
                )
            }
            StopDecision(sessionId = activeSessionId)
        }

    fun stopSession(expectedToken: String?): StopDecision<L> =
        synchronized(lock) {
            if (activeSessionId == 0L) {
                return StopDecision(
                    stopActiveService = serviceAttached,
                    stopServiceByContext = !serviceAttached && inFlightStarts == 0 && expectedToken == null,
                )
            }
            if (expectedToken != null && activeToken != expectedToken) return StopDecision()
            val sid = activeSessionId
            val unstarted = if (!started) listener else null
            val shouldStopActive = serviceAttached
            // Never call context.stopService() while startForegroundService() is still in flight
            // before onStartCommand() promotes to foreground (API 26-30 RemoteServiceException).
            val shouldStopContext = !serviceAttached && inFlightStarts == 0
            clearActiveLocked()
            StopDecision(
                unstartedListener = unstarted,
                stopActiveService = shouldStopActive,
                stopServiceByContext = shouldStopContext,
                sessionId = sid,
            )
        }

    fun shouldStopServiceFor(expectedSessionId: Long): Boolean =
        synchronized(lock) {
            activeSessionId == 0L || activeSessionId == expectedSessionId
        }

    fun detachService(expectedSessionId: Long): Boolean =
        synchronized(lock) {
            if (activeSessionId != 0L && activeSessionId != expectedSessionId) return false
            serviceAttached = false
            true
        }

    fun onTaskRemoved(): ActiveSession<L>? =
        synchronized(lock) {
            val session = snapshotActiveLocked()
            clearActiveLocked()
            serviceAttached = false
            session
        }

    fun onServiceDestroyed(runningSessionId: Long): ActiveSession<L>? =
        synchronized(lock) {
            serviceAttached = false
            if (activeSessionId == 0L) return null
            if (runningSessionId != 0L && activeSessionId != runningSessionId) return null
            val session = snapshotActiveLocked()
            clearActiveLocked()
            session
        }

    private fun snapshotActiveLocked(): ActiveSession<L>? {
        if (activeSessionId == 0L) return null
        val token = activeToken ?: return null
        val currentListener = listener ?: return null
        return ActiveSession(activeSessionId, token, currentListener, started)
    }

    private fun clearActiveLocked() {
        activeSessionId = 0L
        activeToken = null
        listener = null
        started = false
        audioStopped = false
    }
}
