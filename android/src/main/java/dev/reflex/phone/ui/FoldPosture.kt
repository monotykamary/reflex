package dev.reflex.phone.ui

import android.app.Activity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

/**
 * Five supported postures from docs/mobile-nimvo-ux-spec.md Section 6.1.
 */
enum class ReflexPosture(val wireName: String, val label: String) {
    COVER("cover", "Cover Screen"),
    PORTRAIT("portrait", "Portrait"),
    CLAMSHELL("clamshell", "90° Clamshell"),
    UNFOLDED("unfolded", "Unfolded Flat"),
    LANDSCAPE_SLAB("landscape", "Landscape"),
    ;

    val prefersFullKeyboard: Boolean
        get() = this == CLAMSHELL || this == UNFOLDED || this == LANDSCAPE_SLAB

    val showsThreeCapsuleHotbar: Boolean
        get() = this == UNFOLDED || this == LANDSCAPE_SLAB

    companion object {
        fun fromOverride(value: String?): ReflexPosture? = when (value?.trim()?.lowercase()) {
            "cover" -> COVER
            "portrait" -> PORTRAIT
            "clamshell", "tabletop", "half", "duo" -> CLAMSHELL
            "unfolded", "flat", "tablet" -> UNFOLDED
            "landscape", "slab" -> LANDSCAPE_SLAB
            else -> null
        }
    }
}

@Stable
data class FoldPostureState(
    val posture: ReflexPosture,
    val isForcedOverride: Boolean,
    val hingeTopDp: Dp,
    val hingeHeightDp: Dp,
    val screenWidthDp: Int,
    val screenHeightDp: Int,
    val virtualDisplayPreset: VirtualDisplayPreset,
    val isHardwareFoldDetected: Boolean,
)

enum class VirtualDisplayPreset(val label: String, val widthPx: Int, val heightPx: Int) {
    LARGER_TEXT("Larger text", 960, 600),
    LARGE_TEXT("Large text", 1120, 700),
    BALANCED("Balanced", 1280, 800),
    MORE_SPACE("More space", 1440, 900),
}

/** Pure, unit-testable foldable posture classifier (min 14dp crease dead zone in clamshell). */
object FoldPostureClassifier {
    const val MIN_HINGE_GUTTER_DP = 14f

    fun classify(
        screenWidthDp: Int,
        screenHeightDp: Int,
        hasHorizontalHalfFold: Boolean,
        hingeTopDp: Float,
        hingeHeightDp: Float,
        isFlatFoldable: Boolean,
        overridePosture: ReflexPosture? = null,
    ): FoldPostureState {
        val detectedPosture = when {
            hasHorizontalHalfFold -> ReflexPosture.CLAMSHELL
            isFlatFoldable && screenWidthDp >= 600 -> ReflexPosture.UNFOLDED
            screenWidthDp >= 680 -> ReflexPosture.UNFOLDED
            screenWidthDp > screenHeightDp -> ReflexPosture.LANDSCAPE_SLAB
            screenWidthDp < 350 -> ReflexPosture.COVER
            else -> ReflexPosture.PORTRAIT
        }
        val effective = overridePosture ?: detectedPosture
        val effectiveHingeHeight = when (effective) {
            ReflexPosture.CLAMSHELL -> maxOf(hingeHeightDp, MIN_HINGE_GUTTER_DP)
            else -> 0f
        }
        val effectiveHingeTop = when {
            effective != ReflexPosture.CLAMSHELL -> 0f
            hasHorizontalHalfFold && hingeTopDp > 0f -> hingeTopDp
            else -> (screenHeightDp * 0.45f) - (effectiveHingeHeight / 2f)
        }
        val defaultPreset = when (effective) {
            ReflexPosture.COVER -> VirtualDisplayPreset.LARGER_TEXT
            ReflexPosture.PORTRAIT, ReflexPosture.CLAMSHELL -> VirtualDisplayPreset.LARGE_TEXT
            ReflexPosture.UNFOLDED -> VirtualDisplayPreset.BALANCED
            ReflexPosture.LANDSCAPE_SLAB -> VirtualDisplayPreset.BALANCED
        }
        return FoldPostureState(
            posture = effective,
            isForcedOverride = overridePosture != null,
            hingeTopDp = effectiveHingeTop.dp,
            hingeHeightDp = effectiveHingeHeight.dp,
            screenWidthDp = screenWidthDp,
            screenHeightDp = screenHeightDp,
            virtualDisplayPreset = defaultPreset,
            isHardwareFoldDetected = hasHorizontalHalfFold || isFlatFoldable,
        )
    }
}

/**
 * Observes Jetpack WindowManager [WindowInfoTracker] FoldingFeature live on Android foldables,
 * supports debug/demo posture overrides, and debounces remote virtual-display aspect-ratio
 * updates by 250ms per docs/mobile-nimvo-ux-spec.md Section 6.2.
 */
@Composable
fun rememberFoldPostureState(
    activity: Activity,
    overridePosture: ReflexPosture?,
    matchDeviceShape: Boolean = true,
    onVirtualDisplayResize: ((ReflexPosture, VirtualDisplayPreset) -> Unit)? = null,
): FoldPostureState {
    val config = LocalConfiguration.current
    val density = LocalDensity.current
    var layoutInfo by remember { mutableStateOf<WindowLayoutInfo?>(null) }

    LaunchedEffect(activity) {
        runCatching {
            WindowInfoTracker.getOrCreate(activity)
                .windowLayoutInfo(activity)
                .collectLatest { info -> layoutInfo = info }
        }
    }

    val fold = layoutInfo?.displayFeatures?.filterIsInstance<FoldingFeature>()?.firstOrNull()
    val hasHorizontalHalfFold = fold != null &&
        fold.state == FoldingFeature.State.HALF_OPENED &&
        fold.orientation == FoldingFeature.Orientation.HORIZONTAL
    val isFlatFoldable = fold != null && fold.state == FoldingFeature.State.FLAT
    val hingeTopDp = if (hasHorizontalHalfFold) {
        with(density) { fold.bounds.top.toDp().value }
    } else 0f
    val hingeHeightDp = if (hasHorizontalHalfFold) {
        with(density) { fold.bounds.height().toDp().value }
    } else 0f

    val state = remember(
        config.screenWidthDp,
        config.screenHeightDp,
        hasHorizontalHalfFold,
        hingeTopDp,
        hingeHeightDp,
        isFlatFoldable,
        overridePosture,
    ) {
        FoldPostureClassifier.classify(
            screenWidthDp = config.screenWidthDp,
            screenHeightDp = config.screenHeightDp,
            hasHorizontalHalfFold = hasHorizontalHalfFold,
            hingeTopDp = hingeTopDp,
            hingeHeightDp = hingeHeightDp,
            isFlatFoldable = isFlatFoldable,
            overridePosture = overridePosture,
        )
    }

    // 250ms debounce before requesting a macOS virtual-display resolution change.
    LaunchedEffect(state.posture, state.screenWidthDp, state.screenHeightDp, matchDeviceShape) {
        if (!matchDeviceShape || onVirtualDisplayResize == null) return@LaunchedEffect
        delay(250L)
        onVirtualDisplayResize(state.posture, state.virtualDisplayPreset)
    }

    return state
}
