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
import android.os.IBinder
import android.os.PowerManager
import android.os.Process
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicLong

/**
 * Foreground service keeping 16 kHz mono PCM microphone capture alive while the
 * clinician switches apps or turns off the screen. Notification copy intentionally
 * omits all patient or clinical data (lock-screen privacy).
 */
class MicrophoneCaptureService : Service() {
    interface CaptureListener {
        fun onStarted()
        fun onStartFailed(code: String, message: String)
        fun onPcmBase64(frame: String)
        fun onError(message: String)
        fun onStopRequested()
    }

    companion object {
        private const val CHANNEL_ID = "pluma_microphone_capture"
        private const val NOTIFICATION_ID = 4102
        private const val ACTION_START = "br.com.plumahealth.action.START_MICROPHONE_CAPTURE"
        private const val ACTION_STOP = "br.com.plumahealth.action.STOP_MICROPHONE_CAPTURE"
        private const val ACTION_STOP_REQUESTED =
            "br.com.plumahealth.action.USER_STOP_MICROPHONE_CAPTURE"
        private const val EXTRA_SESSION_ID = "sessionId"
        private const val SAMPLE_RATE = 16000
        private const val FRAME_BYTES = 8000
        private const val WAKE_LOCK_TIMEOUT_MS = 4L * 60L * 60L * 1000L

        private val sessionCounter = AtomicLong(0L)
        private val lock = Any()

        @Volatile private var activeSessionId: Long = 0L
        @Volatile private var listener: CaptureListener? = null
        @Volatile private var activeService: MicrophoneCaptureService? = null

        fun start(context: Context, captureListener: CaptureListener) {
            if (
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                    PackageManager.PERMISSION_GRANTED
            ) {
                captureListener.onStartFailed("permission", "Permita o uso do microfone.")
                return
            }
            val sessionId: Long
            synchronized(lock) {
                if (activeSessionId != 0L) {
                    captureListener.onStartFailed("busy", "A gravação já está ativa.")
                    return
                }
                sessionId = sessionCounter.incrementAndGet()
                activeSessionId = sessionId
                listener = captureListener
            }
            val intent =
                Intent(context, MicrophoneCaptureService::class.java).apply {
                    action = ACTION_START
                    putExtra(EXTRA_SESSION_ID, sessionId)
                }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: RuntimeException) {
                synchronized(lock) {
                    if (activeSessionId == sessionId) {
                        activeSessionId = 0L
                        listener = null
                    }
                }
                captureListener.onStartFailed(
                    "foreground_service",
                    "Volte ao Pluma Health para iniciar a gravação em segundo plano.",
                )
            }
        }

        fun stop(context: Context) {
            val serviceToStop: MicrophoneCaptureService?
            synchronized(lock) {
                activeSessionId = 0L
                listener = null
                serviceToStop = activeService
            }
            if (serviceToStop != null) {
                serviceToStop.stopCaptureAndSelf()
            } else {
                try {
                    context.stopService(Intent(context, MicrophoneCaptureService::class.java))
                } catch (_: RuntimeException) {
                    // Service is not running.
                }
            }
        }
    }

    @Volatile private var recording: AudioRecord? = null
    @Volatile private var runningSessionId: Long = 0L
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopCaptureAndSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP_REQUESTED -> {
                val activeListener = synchronized(lock) { listener }
                if (activeListener != null) {
                    // Let JS finalize the PCM stream cleanly before stopping the service.
                    activeListener.onStopRequested()
                } else {
                    stopCaptureAndSelf()
                }
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val sessionId = intent.getLongExtra(EXTRA_SESSION_ID, 0L)
                // Always promote to foreground before stopping to satisfy Android's
                // startForegroundService contract even when cancelled during startup.
                if (!enterForeground()) {
                    val failedListener = clearIfCurrent(sessionId)
                    failedListener?.onStartFailed(
                        "foreground_service",
                        "Não foi possível ativar o serviço de gravação em segundo plano.",
                    )
                    stopCaptureAndSelf()
                    return START_NOT_STICKY
                }
                val currentListener =
                    synchronized(lock) {
                        if (sessionId != 0L && activeSessionId == sessionId) {
                            activeService = this
                            listener
                        } else {
                            null
                        }
                    }
                if (currentListener == null) {
                    stopCaptureAndSelf()
                    return START_NOT_STICKY
                }
                startAudioCapture(sessionId, currentListener)
                return START_NOT_STICKY
            }
            else -> {
                stopCaptureAndSelf()
                return START_NOT_STICKY
            }
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val existing = manager.getNotificationChannel(CHANNEL_ID)
        if (existing != null) return
        val channel =
            NotificationChannel(
                CHANNEL_ID,
                "Gravação de consulta",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Mantém o microfone ativo enquanto o celular está em segundo plano ou bloqueado."
                setShowBadge(false)
                setSound(null, null)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        ensureNotificationChannel()
        val openIntent =
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        val openPending =
            PendingIntent.getActivity(
                this,
                1,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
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
            .setContentIntent(openPending)
            .addAction(0, "Parar gravação", stopPending)
            .build()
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
    private fun startAudioCapture(sessionId: Long, captureListener: CaptureListener) {
        if (
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                PackageManager.PERMISSION_GRANTED
        ) {
            clearIfCurrent(sessionId)
            captureListener.onStartFailed("permission", "Permita o uso do microfone.")
            stopCaptureAndSelf()
            return
        }
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, format)
        if (minimum <= 0) {
            clearIfCurrent(sessionId)
            captureListener.onStartFailed("unsupported", "Não foi possível configurar o microfone.")
            stopCaptureAndSelf()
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
                clearIfCurrent(sessionId)
                captureListener.onStartFailed("microphone", "Não foi possível acessar o microfone.")
                stopCaptureAndSelf()
                return
            }
        try {
            source.startRecording()
            check(source.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        } catch (_: RuntimeException) {
            source.release()
            clearIfCurrent(sessionId)
            captureListener.onStartFailed("microphone", "Não foi possível iniciar a gravação.")
            stopCaptureAndSelf()
            return
        }
        synchronized(lock) {
            if (activeSessionId != sessionId) {
                try {
                    source.stop()
                } catch (_: IllegalStateException) {}
                source.release()
                stopCaptureAndSelf()
                return
            }
            recording = source
            runningSessionId = sessionId
        }
        acquireWakeLock()
        Thread({ readFrames(sessionId, source) }, "pluma-pcm-capture").start()
        captureListener.onStarted()
    }

    private fun readFrames(sessionId: Long, source: AudioRecord) {
        val frame = ByteArray(FRAME_BYTES)
        var failed = false
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            var offset = 0
            while (recording === source && activeSessionId == sessionId) {
                val bytes = source.read(frame, offset, frame.size - offset)
                if (bytes < 0) {
                    if (recording === source && activeSessionId == sessionId) {
                        failed = true
                        synchronized(lock) { listener }?.onError(
                            "A captura do microfone foi interrompida.",
                        )
                    }
                    break
                }
                offset += bytes
                if (offset == frame.size && recording === source && activeSessionId == sessionId) {
                    val encoded = Base64.encodeToString(frame, Base64.NO_WRAP)
                    frame.fill(0)
                    offset = 0
                    synchronized(lock) { listener }?.onPcmBase64(encoded)
                }
            }
        } finally {
            frame.fill(0)
            synchronized(lock) {
                if (recording === source) recording = null
                if (runningSessionId == sessionId) runningSessionId = 0L
                if (failed && activeSessionId == sessionId) {
                    activeSessionId = 0L
                    listener = null
                }
            }
            try {
                source.release()
            } catch (_: RuntimeException) {}
            if (failed) {
                stopCaptureAndSelf()
            }
        }
    }

    private fun clearIfCurrent(sessionId: Long): CaptureListener? =
        synchronized(lock) {
            if (activeSessionId == sessionId) {
                activeSessionId = 0L
                listener.also { listener = null }
            } else {
                null
            }
        }

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        synchronized(lock) {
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
        synchronized(lock) {
            val held = wakeLock
            wakeLock = null
            if (held != null && held.isHeld) {
                try {
                    held.release()
                } catch (_: RuntimeException) {}
            }
        }
    }

    private fun stopAudioOnly() {
        val source = synchronized(lock) { recording.also { recording = null } }
        if (source != null) {
            try {
                source.stop()
            } catch (_: IllegalStateException) {}
        }
        releaseWakeLock()
    }

    private fun stopCaptureAndSelf() {
        stopAudioOnly()
        synchronized(lock) {
            if (activeService === this) activeService = null
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: RuntimeException) {}
        stopSelf()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Explicit user swipe-away from Recents terminates active capture cleanly.
        val activeListener =
            synchronized(lock) {
                activeSessionId = 0L
                listener.also { listener = null }
            }
        activeListener?.onError("A gravação foi encerrada porque o aplicativo foi fechado.")
        stopCaptureAndSelf()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        synchronized(lock) {
            if (activeService === this) activeService = null
            if (runningSessionId != 0L && activeSessionId == runningSessionId) {
                activeSessionId = 0L
                listener = null
            }
        }
        stopAudioOnly()
        super.onDestroy()
    }
}
