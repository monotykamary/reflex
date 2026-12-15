package dev.reflex.phone

import android.app.Activity
import android.os.Bundle
import android.webkit.WebView
import android.widget.FrameLayout

/** Emulator fixture for voxl's document-level fullscreen request. No network or pairing. */
class FullscreenProbe : Activity() {
    private lateinit var fullscreen: DesktopFullscreen
    private lateinit var web: WebView

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val root = FrameLayout(this)
        edge(root)
        fullscreen = DesktopFullscreen(window, root)
        web = WebView(this)
        root.addView(web)
        web.settings.javaScriptEnabled = true
        web.webChromeClient = object : DesktopChrome(fullscreen) {
            override fun onReceivedTitle(view: WebView, title: String) {
                android.util.Log.i("FullscreenProbe", title)
            }
        }
        web.loadDataWithBaseURL(null, """
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <style>html,body{margin:0;height:100%;background:#224}button{width:100%;height:100%;font-size:22px}</style>
            <button>Unsupported</button>
            <script>
            const b = document.querySelector("button");
            if(document.fullscreenEnabled) document.title = b.textContent = "Enter desktop";
            b.onclick = () => document.fullscreenElement ? document.exitFullscreen() :
                document.documentElement.requestFullscreen({navigationUI:"hide"});
            let changes = 0;
            document.onfullscreenchange = () => {
                document.title = b.textContent = (document.fullscreenElement ? "Fullscreen " : "Returned ") + (++changes);
            };
            </script>
        """, "text/html", "utf-8", null)
    }

    @Deprecated("Exercise MainActivity Back behavior")
    override fun onBackPressed() { if (!fullscreen.exit()) finish() }
    override fun onDestroy() { fullscreen.exit(); web.destroy(); super.onDestroy() }
}
