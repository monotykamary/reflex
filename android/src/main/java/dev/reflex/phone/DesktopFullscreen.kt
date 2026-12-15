package dev.reflex.phone

import android.graphics.Color
import android.view.*
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.WebChromeClient
import android.widget.FrameLayout

/** WebView enables the DOM Fullscreen API only when both callbacks are implemented. */
internal open class DesktopChrome(private val fullscreen: DesktopFullscreen) : WebChromeClient() {
    override fun onShowCustomView(view: View, callback: CustomViewCallback) = fullscreen.enter(view, callback)
    override fun onHideCustomView() { fullscreen.exit() }
}

/** Keep the streaming WebView mounted. Chromium owns the temporary presentation surface. */
internal class DesktopFullscreen(private val window: Window, private val root: FrameLayout) {
    private var surface: View? = null
    private var callback: WebChromeClient.CustomViewCallback? = null
    private var oldBehavior = 0
    private var visibleBars = 0
    private val bars = WindowInsets.Type.systemBars()

    fun enter(view: View, done: WebChromeClient.CustomViewCallback) {
        if (surface != null) {
            done.onCustomViewHidden()
            return
        }
        val controller = window.insetsController
        oldBehavior = controller?.systemBarsBehavior ?: 0
        visibleBars = 0
        for (bar in listOf(WindowInsets.Type.statusBars(), WindowInsets.Type.navigationBars())) {
            if (root.rootWindowInsets?.isVisible(bar) != false) visibleBars = visibleBars or bar
        }
        callback = done
        surface = view
        view.setBackgroundColor(Color.BLACK)
        view.keepScreenOn = true
        root.addView(view, MATCH_PARENT, MATCH_PARENT)
        view.requestFocus()
        restoreImmersive()
    }

    fun restoreImmersive() {
        if (surface == null) return
        window.insetsController?.apply {
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(bars)
        }
        root.requestApplyInsets()
    }

    fun exit(): Boolean {
        val view = surface ?: return false
        val done = callback
        // Back and Chromium's own exit may arrive together.
        surface = null
        callback = null
        root.removeView(view)
        window.insetsController?.apply {
            systemBarsBehavior = oldBehavior
            show(visibleBars)
        }
        root.requestApplyInsets()
        done?.onCustomViewHidden()
        root.getChildAt(0)?.requestFocus()
        return true
    }
}
