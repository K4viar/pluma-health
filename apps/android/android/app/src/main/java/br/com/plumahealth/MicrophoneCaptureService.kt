package br.com.plumahealth

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Foreground service keeping 16 kHz mono PCM microphone capture alive while the
 * clinician switches apps or turns off the screen. Notification copy intentionally
 * omits all patient or clinical data (lock-screen privacy).
 */
class MicrophoneCaptureService : Service() {
    interface CaptureListener {
        fun onStarted()
        fun onStartFailed(code: String, message: String)
        fun onPcmBase64(token: String, frame: String)
        fun onError(token: String, message: String)
        fun onStopRequested(token: String): Boolean
    }

    companion object {
        private const val CHANNEL_ID = "pluma_microphone_capture"
        private const val NOTIFICATION_ID = 4102
        private const val INTERRUPTED_NOTIFICATION_ID = 4103
        private const val ACTION_START = "br.com.plumahealth.action.START_MICROPHONE_CAPTURE"
        private const val ACTION_STOP_REQUESTED =
            "br.com.plumahealth.action.USER_STOP_MICROPHONE_CAPTURE"
        private const val EXTRA_SESSION_ID = "sessionId"
        private const val SAMPLE_RATE = 16000
        private const val FRAME_BYTES = 8000
        private const val WAKE_LOCK_TIMEOUT_MS = 4L * 60L * 60L * 1000L
        private const val STOP_FINALIZATION_FALLBACK_MS = 30_000L

        private val coordinator = MicrophoneCaptureCoordinator<CaptureListener>()
        private val serviceLock = Any()

        @Volatile private var activeService: MicrophoneCaptureService? = null

        fun start(context: Context, token: String, captureListener: CaptureListener) {
            if (
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                    PackageManager.PERMISSION_GRANTED
            ) {
                captureListener.onStartFailed("permission", "Permita o uso do microfone.")
                return
            }
            val sessionId = coordinator.beginStart(token, captureListener)
            if (sessionId == null) {
                captureListener.onStartFailed("busy", "A gravação já está ativa.")
                return
            }
            val intent =
                Intent(context, MicrophoneCaptureService::class.java).apply {
                    action = ACTION_START
                    putExtra(EXTRA_SESSION_ID, sessionId)
                }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: RuntimeException) {
                coordinator.onStartServiceCallFailed(sessionId)?.onStartFailed(
                    "foreground_service",
                    "Volte ao Pluma Health para iniciar a gravação em segundo plano.",
                )
            }
        }

        /**
         * Immediately stops the microphone hardware while keeping the foreground service
         * and wake lock alive briefly so JS can flush queued PCM frames to the hub.
         */
        fun stopAudio(context: Context, token: String) {
            val decision = coordinator.stopAudioOnly(token)
            decision.unstartedListener?.onStartFailed(
                "cancelled",
                "A gravação foi cancelada antes de iniciar.",
            )
            val service = synchronized(serviceLock) { activeService }
            if (decision.stopActiveService) {
                service?.stopCaptureAndSelf(decision.sessionId)
            } else if (decision.sessionId != 0L) {
                service?.stopMicrophoneHardware(releaseLock = false)
                service?.scheduleFinalizationFallback(decision.sessionId)
            } else if (decision.stopServiceByContext) {
                stopServiceQuietly(context)
            }
        }

        fun stop(context: Context, token: String? = null) {
            val decision = coordinator.stopSession(token)
            decision.unstartedListener?.onStartFailed(
                "cancelled",
                "A gravação foi cancelada antes de iniciar.",
            )
            val service = synchronized(serviceLock) { activeService }
            if (decision.stopActiveService && service != null) {
                service.stopCaptureAndSelf(decision.sessionId)
            } else if (decision.stopServiceByContext) {
                stopServiceQuietly(context)
            }
        }

        private fun stopServiceQuietly(context: Context) {
            try {
                context.stopService(Intent(context, MicrophoneCaptureService::class.java))
            } catch (_: RuntimeException) {
                // Service is not running.
            }
        }
    }

    private val audioLock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var finalizationFallback: Runnable? = null

    @Volatile private var recording: AudioRecord? = null
    @Volatile private var runningSessionId: Long = 0L
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP_REQUESTED -> {
                // Guarantee the microphone hardware turns off the moment the user taps Stop.
                stopMicrophoneHardware(releaseLock = false)
                val active = coordinator.onUserStopRequested()
                if (active == null) {
                    stopCaptureAndSelf(expectedSessionId = 0L, startId = startId)
                    return START_NOT_STICKY
                }
                if (!active.started) {
                    coordinator.stopSession(active.token)
                    active.listener.onStartFailed(
                        "cancelled",
                        "A gravação foi cancelada antes de iniciar.",
                    )
                    stopCaptureAndSelf(expectedSessionId = active.sessionId, startId = startId)
                    return START_NOT_STICKY
                }
                val delivered = active.listener.onStopRequested(active.token)
                if (!delivered) {
                    coordinator.stopSession(active.token)
                    stopCaptureAndSelf(expectedSessionId = active.sessionId, startId = startId)
                } else {
                    scheduleFinalizationFallback(active.sessionId)
                }
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val sessionId = intent.getLongExtra(EXTRA_SESSION_ID, 0L)
                // Always promote to foreground before stopping to satisfy Android's
                // startForegroundService contract even when cancelled during startup.
                val foregroundReady = enterForeground()
                val decision = coordinator.onStartCommand(sessionId, foregroundReady)
                if (!foregroundReady) {
                    decision.listener?.onStartFailed(
                        "foreground_service",
                        "Não foi possível ativar o serviço de gravação em segundo plano.",
                    )
                    stopCaptureAndSelf(expectedSessionId = sessionId, startId = startId)
                    return START_NOT_STICKY
                }
                if (!decision.shouldStartCapture || decision.listener == null) {
                    stopCaptureAndSelf(expectedSessionId = sessionId, startId = startId)
                    return START_NOT_STICKY
                }
                clearInterruptedNotification()
                cancelFinalizationFallback()
                synchronized(serviceLock) { activeService = this }
                startAudioCapture(sessionId, startId)
                return START_NOT_STICKY
            }
            else -> {
                stopCaptureAndSelf(expectedSessionId = 0L, startId = startId)
                return START_NOT_STICKY
            }
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel =
            NotificationChannel(
                CHANNEL_ID,
                "Gravação de consulta",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description =
                    "Mantém o microfone ativo enquanto o celular está em segundo plano ou bloqueado."
                setShowBadge(false)
                setSound(null, null)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
        manager.createNotificationChannel(channel)
    }

    private fun openAppPendingIntent(requestCode: Int): PendingIntent {
        val openIntent =
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        return PendingIntent.getActivity(
            this,
            requestCode,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun buildNotification(): Notification {
        ensureNotificationChannel()
        val stopIntent =
            Intent(this, MicrophoneCaptureService::class.java).apply {
                action = ACTION_STOP_REQUESTED
            }
        val stopPending =
            PendingIntent.getService(
                this,
                2,
                stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mic)
            .setContentTitle("Pluma Health · Gravando consulta")
            .setContentText("Microfone ativo em segundo plano. Toque para voltar ou parar.")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openAppPendingIntent(1))
            .addAction(0, "Parar gravação", stopPending)
            .build()
    }

    private fun postInterruptedNotification() {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                    PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        ensureNotificationChannel()
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val notice =
            NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_mic)
                .setContentTitle("Pluma Health · Gravação interrompida")
                .setContentText("A gravação em segundo plano foi encerrada. Abra o app para conferir.")
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setContentIntent(openAppPendingIntent(3))
                .build()
        try {
            manager.notify(INTERRUPTED_NOTIFICATION_ID, notice)
        } catch (_: RuntimeException) {
            // Notification delivery is best-effort.
        }
    }

    private fun clearInterruptedNotification() {
        try {
            getSystemService(NotificationManager::class.java)?.cancel(INTERRUPTED_NOTIFICATION_ID)
        } catch (_: RuntimeException) {}
    }

    private fun enterForeground(): Boolean {
        val notification = buildNotification()
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAudioCapture(sessionId: Long, startId: Int) {
        if (
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                PackageManager.PERMISSION_GRANTED
        ) {
            coordinator.failBeforeStart(sessionId)?.onStartFailed(
                "permission",
                "Permita o uso do microfone.",
            )
            stopCaptureAndSelf(expectedSessionId = sessionId, startId = startId)
            return
        }
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, format)
        if (minimum <= 0) {
            coordinator.failBeforeStart(sessionId)?.onStartFailed(
                "unsupported",
                "Não foi possível configurar o microfone.",
            )
            stopCaptureAndSelf(expectedSessionId = sessionId, startId = startId)
            return
        }
        val source =
            try {
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    channel,
                    format,
                    maxOf(minimum, FRAME_BYTES * 2),
                )
            } catch (_: RuntimeException) {
                coordinator.failBeforeStart(sessionId)?.onStartFailed(
                    "microphone",
                    "Não foi possível acessar o microfone.",
                )
                stopCaptureAndSelf(expectedSessionId = sessionId, startId = startId)
                return
            }
        try {
            source.startRecording()
            check(source.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        } catch (_: RuntimeException) {
            source.release()
            coordinator.failBeforeStart(sessionId)?.onStartFailed(
                "microphone",
                "Não foi possível iniciar a gravação.",
            )
            stopCaptureAndSelf(expectedSessionId = sessionId, startId = startId)
            return
        }
        val startedListener = coordinator.markAudioStarted(sessionId)
        if (startedListener == null) {
            try {
                source.stop()
            } catch (_: IllegalStateException) {}
            source.release()
            stopCaptureAndSelf(expectedSessionId = sessionId, startId = startId)
            return
        }
        synchronized(audioLock) {
            recording = source
            runningSessionId = sessionId
        }
        acquireWakeLock()
        Thread({ readFrames(sessionId, source) }, "pluma-pcm-capture").start()
        startedListener.onStarted()
    }

    private fun readFrames(sessionId: Long, source: AudioRecord) {
        val frame = ByteArray(FRAME_BYTES)
        var readError: MicrophoneCaptureCoordinator.ReadErrorDecision<CaptureListener>? = null
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            var offset = 0
            while (recording === source && coordinator.activeFrameSink(sessionId) != null) {
                val bytes = source.read(frame, offset, frame.size - offset)
                if (bytes < 0) {
                    if (recording === source) {
                        readError = coordinator.onReadError(sessionId)
                    }
                    break
                }
                if (bytes == 0) {
                    Thread.sleep(10)
                    continue
                }
                offset += bytes
                if (offset == frame.size && recording === source) {
                    val encoded = Base64.encodeToString(frame, Base64.NO_WRAP)
                    frame.fill(0)
                    offset = 0
                    val sink = coordinator.activeFrameSink(sessionId) ?: break
                    sink.second.onPcmBase64(sink.first, encoded)
                }
            }
        } catch (_: InterruptedException) {
            // Capture stopped cleanly.
        } finally {
            frame.fill(0)
            synchronized(audioLock) {
                if (recording === source) recording = null
                if (runningSessionId == sessionId) runningSessionId = 0L
            }
            try {
                source.release()
            } catch (_: RuntimeException) {}
            val errorDecision = readError
            if (errorDecision != null) {
                if (errorDecision.shouldStopService) {
                    stopCaptureAndSelf(expectedSessionId = sessionId)
                }
                if (errorDecision.token != null && errorDecision.listener != null) {
                    postInterruptedNotification()
                    errorDecision.listener.onError(
                        errorDecision.token,
                        "A captura do microfone foi interrompida.",
                    )
                }
            }
        }
    }

    private fun scheduleFinalizationFallback(sessionId: Long) {
        cancelFinalizationFallback()
        val task = Runnable {
            if (coordinator.shouldStopServiceFor(sessionId)) {
                coordinator.stopSession(expectedToken = null)
                stopCaptureAndSelf(expectedSessionId = sessionId)
            }
        }
        synchronized(serviceLock) { finalizationFallback = task }
        mainHandler.postDelayed(task, STOP_FINALIZATION_FALLBACK_MS)
    }

    private fun cancelFinalizationFallback() {
        val task =
            synchronized(serviceLock) {
                finalizationFallback.also { finalizationFallback = null }
            }
        if (task != null) mainHandler.removeCallbacks(task)
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        synchronized(audioLock) {
            if (wakeLock?.isHeld == true) return
            val powerManager = getSystemService(PowerManager::class.java) ?: return
            wakeLock =
                powerManager
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PlumaHealth:MicrophoneCapture")
                    .apply {
                        setReferenceCounted(false)
                        acquire(WAKE_LOCK_TIMEOUT_MS)
                    }
        }
    }

    private fun releaseWakeLock() {
        synchronized(audioLock) {
            val held = wakeLock
            wakeLock = null
            if (held != null && held.isHeld) {
                try {
                    held.release()
                } catch (_: RuntimeException) {}
            }
        }
    }

    private fun stopMicrophoneHardware(releaseLock: Boolean) {
        val source = synchronized(audioLock) { recording.also { recording = null } }
        if (source != null) {
            try {
                source.stop()
            } catch (_: IllegalStateException) {}
        }
        if (releaseLock) releaseWakeLock()
    }

    private fun stopCaptureAndSelf(expectedSessionId: Long, startId: Int? = null) {
        if (!coordinator.detachService(expectedSessionId)) {
            if (startId != null) stopSelf(startId)
            return
        }
        cancelFinalizationFallback()
        stopMicrophoneHardware(releaseLock = true)
        synchronized(serviceLock) {
            if (activeService === this) activeService = null
        }
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: RuntimeException) {}
        if (startId != null) stopSelf(startId) else stopSelf()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Explicit user swipe-away from Recents terminates active capture cleanly.
        val active = coordinator.onTaskRemoved()
        cancelFinalizationFallback()
        stopMicrophoneHardware(releaseLock = true)
        synchronized(serviceLock) {
            if (activeService === this) activeService = null
        }
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: RuntimeException) {}
        stopSelf()
        if (active != null) {
            if (active.started) {
                active.listener.onError(
                    active.token,
                    "A gravação foi encerrada porque o aplicativo foi fechado.",
                )
            } else {
                active.listener.onStartFailed(
                    "cancelled",
                    "A gravação foi encerrada porque o aplicativo foi fechado.",
                )
            }
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        val active = coordinator.onServiceDestroyed(runningSessionId)
        cancelFinalizationFallback()
        synchronized(serviceLock) {
            if (activeService === this) activeService = null
        }
        stopMicrophoneHardware(releaseLock = true)
        if (active != null) {
            postInterruptedNotification()
            if (active.started) {
                active.listener.onError(
                    active.token,
                    "A gravação em segundo plano foi interrompida pelo sistema.",
                )
            } else {
                active.listener.onStartFailed(
                    "service_destroyed",
                    "A gravação em segundo plano foi interrompida pelo sistema.",
                )
            }
        }
        super.onDestroy()
    }
}
