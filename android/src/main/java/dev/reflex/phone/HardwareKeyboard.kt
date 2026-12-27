package dev.reflex.phone

import android.hardware.input.InputManager
import android.os.Handler
import android.os.Looper
import android.view.InputDevice
import android.view.WindowInsets
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

// Bluetooth and USB keyboards are external input devices. Media buttons,
// remotes and game controllers can report SOURCE_KEYBOARD without a full layout.
internal fun isExternalKeyboard(
    external: Boolean,
    enabled: Boolean,
    virtual: Boolean,
    sources: Int,
    keyboardType: Int,
): Boolean = external && enabled && !virtual &&
    (sources and InputDevice.SOURCE_KEYBOARD) == InputDevice.SOURCE_KEYBOARD &&
    keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC

internal class HardwareKeyboard(private val input: InputManager) : InputManager.InputDeviceListener {
    private class Page(val origin: String, var script: ScriptHandler? = null)

    private val pages = mutableMapOf<WebView, Page>()
    var attached = false
        private set

    fun start() {
        input.registerInputDeviceListener(this, Handler(Looper.getMainLooper()))
        refresh()
    }

    fun stop() {
        input.unregisterInputDeviceListener(this)
        pages.keys.toList().forEach(::unbind)
    }

    override fun onInputDeviceAdded(deviceId: Int) = refresh()
    override fun onInputDeviceRemoved(deviceId: Int) = refresh()
    override fun onInputDeviceChanged(deviceId: Int) = refresh()

    fun refresh() {
        val present = input.inputDeviceIds.any { id ->
            val device = input.getInputDevice(id) ?: return@any false
            isExternalKeyboard(device.isExternal, device.isEnabled, device.isVirtual, device.sources, device.keyboardType)
        }
        if (present == attached) return
        attached = present
        for ((view, page) in pages) {
            install(view, page)
            pageReady(view)
        }
    }

    fun bind(view: WebView, origin: String) {
        unbind(view)
        val page = Page(origin)
        pages[view] = page
        install(view, page)
    }

    fun unbind(view: WebView) {
        val page = pages.remove(view) ?: return
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) page.script?.remove()
    }

    // Seed future documents, including same-origin desktop frames, before the
    // web client can open Code Keys. Updating a script never reloads the stream.
    private fun install(view: WebView, page: Page) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            page.script?.remove()
            page.script = WebViewCompat.addDocumentStartJavaScript(
                view, "window.reflexHardwareKeyboard = $attached;", setOf(page.origin),
            )
        }
    }

    // Also sync after navigation for older WebViews and a hotplug during load.
    fun pageReady(view: WebView) {
        val origin = pages[view]?.origin ?: return
        if (!view.url.orEmpty().startsWith("$origin/")) return
        if (attached && view.isShown) view.windowInsetsController?.hide(WindowInsets.Type.ime())
        view.evaluateJavascript(
            "window.reflexHardwareKeyboard = $attached; window.reflexSetHardwareKeyboard?.($attached);",
            null,
        )
    }
}
