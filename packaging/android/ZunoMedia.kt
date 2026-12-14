package com.zuno.desktop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.net.URL
import kotlin.concurrent.thread

/**
 * Background playback and lock-screen controls for the Android build.
 *
 * The page reports what is playing through `window.ZunoAndroid.update(json)`. While something
 * plays, a foreground "media playback" service keeps the app alive with the screen off, and a
 * MediaSession puts the song with play/pause/next/previous on the lock screen and in the
 * notification shade. Button presses go back to the page as `window.__zunoMediaAction(name)`.
 */
object ZunoMedia {
    private const val CHANNEL = "zuno-playback"
    const val NOTIFICATION_ID = 42

    private val main = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private var appContext: Context? = null
    var session: MediaSession? = null
        private set
    private var wakeLock: PowerManager.WakeLock? = null
    private var artworkUrl: String? = null
    private var artwork: Bitmap? = null
    private var title = ""
    private var artist = ""
    private var playing = false
    private var serviceRunning = false

    fun attach(context: Context, view: WebView) {
        appContext = context.applicationContext
        webView = view
        view.addJavascriptInterface(Bridge(), "ZunoAndroid")
        if (session == null) {
            session = MediaSession(context.applicationContext, "Zuno").apply {
                setCallback(object : MediaSession.Callback() {
                    override fun onPlay() = action("play")
                    override fun onPause() = action("pause")
                    override fun onSkipToNext() = action("next")
                    override fun onSkipToPrevious() = action("previous")
                    override fun onStop() = action("pause")
                    override fun onSeekTo(pos: Long) = action("seek:${pos / 1000.0}")
                })
                isActive = true
            }
        }
    }

    fun action(name: String) {
        main.post {
            webView?.evaluateJavascript(
                "window.__zunoMediaAction && window.__zunoMediaAction(${JSONObject.quote(name)})", null)
        }
    }

    private class Bridge {
        @JavascriptInterface
        fun update(json: String) {
            val data = try { JSONObject(json) } catch (_: Exception) { return }
            main.post { applyState(data) }
        }
    }

    private fun applyState(data: JSONObject) {
        val context = appContext ?: return
        val session = session ?: return
        title = data.optString("title")
        artist = data.optString("artist")
        playing = data.optBoolean("playing")
        val position = (data.optDouble("position", 0.0) * 1000).toLong()
        val duration = (data.optDouble("duration", 0.0) * 1000).toLong()
        val url = data.optString("artwork").takeIf { it.startsWith("https://") }

        session.setMetadata(MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, duration)
            .apply { artwork?.let { putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) } }
            .build())
        session.setPlaybackState(PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT or
                PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO)
            .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
                position, if (playing) 1f else 0f)
            .build())

        if (url != null && url != artworkUrl) {
            artworkUrl = url
            thread {
                val bitmap = try {
                    URL(url).openStream().use { BitmapFactory.decodeStream(it) }
                } catch (_: Exception) { null }
                main.post {
                    if (artworkUrl == url) {
                        artwork = bitmap
                        refreshNotification()
                    }
                }
            }
        }

        if (playing) {
            if (wakeLock == null) {
                wakeLock = (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zuno:playback")
                    .apply { setReferenceCounted(false) }
            }
            wakeLock?.acquire(6 * 60 * 60 * 1000L)
            if (!serviceRunning) {
                serviceRunning = true
                val intent = Intent(context, ZunoMediaService::class.java)
                try {
                    if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
                    else context.startService(intent)
                } catch (_: Exception) {
                    serviceRunning = false
                }
            }
        } else {
            wakeLock?.takeIf { it.isHeld }?.release()
        }
        refreshNotification()
    }

    private fun refreshNotification() {
        val context = appContext ?: return
        if (!serviceRunning) return
        (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .notify(NOTIFICATION_ID, buildNotification(context))
    }

    fun buildNotification(context: Context): Notification {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW))
        }
        val open = PendingIntent.getActivity(context, 0,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE)
        fun button(icon: Int, label: String, name: String): Notification.Action {
            val intent = Intent(context, ZunoMediaService::class.java).setAction(name)
            val pending = PendingIntent.getService(context, name.hashCode(), intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            @Suppress("DEPRECATION")
            return Notification.Action.Builder(icon, label, pending).build()
        }
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL)
            else @Suppress("DEPRECATION") Notification.Builder(context)
        return builder
            .setSmallIcon(context.applicationInfo.icon)
            .setContentTitle(title.ifEmpty { "Zuno" })
            .setContentText(artist)
            .setLargeIcon(artwork)
            .setContentIntent(open)
            .setOngoing(playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(button(android.R.drawable.ic_media_previous, "Previous", "previous"))
            .addAction(if (playing) button(android.R.drawable.ic_media_pause, "Pause", "pause")
                else button(android.R.drawable.ic_media_play, "Play", "play"))
            .addAction(button(android.R.drawable.ic_media_next, "Next", "next"))
            .setStyle(Notification.MediaStyle()
                .setMediaSession(session?.sessionToken)
                .setShowActionsInCompactView(0, 1, 2))
            .build()
    }

    fun serviceStopped() {
        serviceRunning = false
    }
}

/** Keeps the app alive while music plays with the screen off or another app open. */
class ZunoMediaService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.action?.let { ZunoMedia.action(it) }
        val notification = ZunoMedia.buildNotification(this)
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(ZunoMedia.NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(ZunoMedia.NOTIFICATION_ID, notification)
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ZunoMedia.serviceStopped()
        super.onDestroy()
    }
}
