package com.zuno.desktop

import android.webkit.WebView
import androidx.activity.OnBackPressedCallback

class MainActivity : TauriActivity() {
    private var webView: WebView? = null

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        this.webView = webView
        // Songs start from a tap that the WebView may not count as one (next track, a queue).
        webView.settings.mediaPlaybackRequiresUserGesture = false
        ZunoMedia.attach(this, webView)

        // Back goes back inside Zuno; at the first page it puts Zuno away and keeps playing.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val view = this@MainActivity.webView
                if (view == null) {
                    moveTaskToBack(true)
                    return
                }
                view.evaluateJavascript("window.__zunoBack ? String(window.__zunoBack()) : 'false'") { handled ->
                    if (handled?.trim('"') != "true") moveTaskToBack(true)
                }
            }
        })
    }
}
