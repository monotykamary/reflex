package dev.reflex.phone.ui

import android.app.Activity
import android.os.Bundle
import android.view.View
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.layout
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.facebook.hermes.reactexecutor.HermesExecutorFactory
import com.facebook.react.ReactInstanceManager
import com.facebook.react.ReactPackage
import com.facebook.react.ReactRootView
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.common.LifecycleState
import com.facebook.react.shell.MainReactPackage
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.react.uimanager.ViewManager
import com.facebook.soloader.SoLoader
import org.json.JSONObject

// One runtime per paired workspace. Each mounted React root owns
// an action handler. Never expose session cookies or the native transport to JS.
internal class MobileHost(activity: Activity) : ReactPackage {
    private val handlers = mutableMapOf<String, (JSONObject) -> Unit>()

    init {
        SoLoader.init(activity.application, OpenSourceMergedSoMapping)
    }

    val manager = ReactInstanceManager.builder()
        .setApplication(activity.application)
        .setBundleAssetName("index.android.bundle")
        .setJavaScriptExecutorFactory(HermesExecutorFactory())
        .addPackage(MainReactPackage())
        .addPackage(this)
        .setUseDeveloperSupport(false)
        .setInitialLifecycleState(LifecycleState.BEFORE_CREATE)
        .build()

    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(object : ReactContextBaseJavaModule(context) {
            override fun getName() = "ReflexHost"

            @ReactMethod
            fun dispatch(json: String) {
                val action = runCatching { JSONObject(json) }.getOrNull() ?: return
                context.runOnUiQueueThread { handlers[action.optString("screen")]?.invoke(action) }
            }
        })

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()

    @Composable
    fun Screen(
        screen: String,
        snapshot: String,
        modifier: Modifier,
        visible: Boolean = true,
        dispatch: (JSONObject) -> Unit,
    ) {
        val palette = LocalMeniscus.current
        val backdrop = if (screen == "navigation") palette.surfaceCard else palette.canvasBg
        val props = remember(snapshot) { Bundle().apply { putString("snapshot", snapshot) } }
        // Compose can release the previous tab's view after creating the next.
        // Bind actions to the composition lifecycle, independent of view disposal.
        val latest = rememberUpdatedState(dispatch)
        val shown = rememberUpdatedState(visible)
        DisposableEffect(this, screen) {
            val active: (JSONObject) -> Unit = { if (shown.value) latest.value(it) }
            handlers[screen] = active
            onDispose { handlers.remove(screen, active) }
        }
        AndroidView(
            // Keep the React tree measured at its normal size, but never place
            // a hidden root in the Compose layout or pointer hit-test tree.
            modifier = if (visible) modifier else Modifier.layout { measurable, constraints ->
                measurable.measure(constraints)
                layout(0, 0) {}
            }.then(modifier),
            factory = { context ->
                ReactRootView(context).apply { startReactApplication(manager, "ReflexMobile", props) }
            },
            update = { root ->
                root.visibility = if (visible) View.VISIBLE else View.INVISIBLE
                // Match Workspace.tsx while Hermes mounts the new tab.
                root.setBackgroundColor(backdrop.toArgb())
                if (root.appProperties !== props) root.appProperties = props
            },
            onRelease = { root ->
                root.unmountReactApplication()
            },
        )
    }
}

@Composable
internal fun rememberMobileHost(activity: Activity): MobileHost {
    val host = remember(activity) { MobileHost(activity) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(host, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> host.manager.onHostResume(activity) { activity.onBackPressed() }
                Lifecycle.Event.ON_PAUSE -> host.manager.onHostPause(activity)
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            host.manager.onHostDestroy(activity)
            host.manager.destroy()
        }
    }
    return host
}
