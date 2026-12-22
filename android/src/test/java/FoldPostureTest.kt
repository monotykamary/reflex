import dev.reflex.phone.ui.FoldPostureClassifier
import dev.reflex.phone.ui.ReflexPosture
import dev.reflex.phone.ui.VirtualDisplayPreset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FoldPostureTest {
    @Test
    fun detectsHardwareClamshellWithMinimum14dpHingeGutter() {
        val state = FoldPostureClassifier.classify(
            screenWidthDp = 720,
            screenHeightDp = 820,
            hasHorizontalHalfFold = true,
            hingeTopDp = 390f,
            hingeHeightDp = 4f, // narrow sensor crease must enforce >=14dp dead zone
            isFlatFoldable = false,
        )
        assertEquals(ReflexPosture.CLAMSHELL, state.posture)
        assertTrue(state.isHardwareFoldDetected)
        assertTrue(state.hingeHeightDp.value >= FoldPostureClassifier.MIN_HINGE_GUTTER_DP)
        assertTrue(state.posture.prefersFullKeyboard)
        assertFalse(state.posture.showsThreeCapsuleHotbar)
    }

    @Test
    fun detectsUnfoldedFlatAndShowsThreeCapsuleHotbar() {
        val state = FoldPostureClassifier.classify(
            screenWidthDp = 840,
            screenHeightDp = 720,
            hasHorizontalHalfFold = false,
            hingeTopDp = 0f,
            hingeHeightDp = 0f,
            isFlatFoldable = true,
        )
        assertEquals(ReflexPosture.UNFOLDED, state.posture)
        assertTrue(state.posture.showsThreeCapsuleHotbar)
        assertEquals(VirtualDisplayPreset.BALANCED, state.virtualDisplayPreset)
    }

    @Test
    fun detectsCoverAndPortraitAndSupportsDemoOverrides() {
        val cover = FoldPostureClassifier.classify(
            screenWidthDp = 320,
            screenHeightDp = 760,
            hasHorizontalHalfFold = false,
            hingeTopDp = 0f,
            hingeHeightDp = 0f,
            isFlatFoldable = false,
        )
        assertEquals(ReflexPosture.COVER, cover.posture)
        assertEquals(VirtualDisplayPreset.LARGER_TEXT, cover.virtualDisplayPreset)

        val portrait = FoldPostureClassifier.classify(
            screenWidthDp = 390,
            screenHeightDp = 844,
            hasHorizontalHalfFold = false,
            hingeTopDp = 0f,
            hingeHeightDp = 0f,
            isFlatFoldable = false,
        )
        assertEquals(ReflexPosture.PORTRAIT, portrait.posture)

        val forcedClamshell = FoldPostureClassifier.classify(
            screenWidthDp = 360,
            screenHeightDp = 640,
            hasHorizontalHalfFold = false,
            hingeTopDp = 0f,
            hingeHeightDp = 0f,
            isFlatFoldable = false,
            overridePosture = ReflexPosture.fromOverride("clamshell"),
        )
        assertEquals(ReflexPosture.CLAMSHELL, forcedClamshell.posture)
        assertTrue(forcedClamshell.isForcedOverride)
        assertEquals(14f, forcedClamshell.hingeHeightDp.value, 0.01f)
    }
}
