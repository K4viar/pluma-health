package br.com.medsuite.peplocal

import android.media.MediaDataSource
import android.media.MediaPlayer
import android.util.Base64
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class ReviewAudio(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {
    private var player: MediaPlayer? = null
    private var recording: Clip? = null
    private var completion: Promise? = null

    init { context.addLifecycleEventListener(this) }

    override fun getName() = "PlumaReviewAudio"

    private class Clip(private val bytes: ByteArray) : MediaDataSource() {
        override fun getSize() = bytes.size.toLong()

        @Synchronized
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (size == 0) return 0
            if (position < 0 || position >= bytes.size) return -1
            val length = minOf(size, bytes.size - position.toInt())
            bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + length)
            return length
        }

        @Synchronized
        override fun close() = bytes.fill(0)
    }

    private fun release(error: String? = null) {
        player?.release()
        player = null
        recording?.close()
        recording = null
        if (error == null) completion?.resolve(null) else completion?.reject("audio", error)
        completion = null
    }

    @ReactMethod
    fun play(wav: String, promise: Promise) {
        context.runOnUiQueueThread {
            release()
            completion = promise
            try {
                val clip = Clip(Base64.decode(wav, Base64.DEFAULT))
                recording = clip
                val current = MediaPlayer()
                player = current
                current.setDataSource(clip)
                current.setOnPreparedListener {
                    if (player === it) {
                        try { it.start() } catch (_: IllegalStateException) { release("Não foi possível iniciar o trecho.") }
                    }
                }
                current.setOnCompletionListener { if (player === it) release() }
                current.setOnErrorListener { failed, _, _ ->
                    if (player === failed) release("Não foi possível reproduzir o trecho.")
                    true
                }
                current.prepareAsync()
            } catch (_: Exception) {
                release("Não foi possível abrir o áudio.")
            }
        }
    }

    @ReactMethod
    fun stop() = context.runOnUiQueueThread { release() }

    override fun onHostResume() = Unit
    override fun onHostPause() = stop()
    override fun onHostDestroy() = stop()

    override fun invalidate() {
        context.removeLifecycleEventListener(this)
        stop()
        super.invalidate()
    }
}
