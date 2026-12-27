package dev.reflex.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class WorkspaceInsetsTest {
    @Test
    fun contentExtendsUnderGestureHandleButStopsBeforeSystemButtons() {
        assertEquals(0, WorkspaceInsets.bottom(navigation = 63, tappable = 0, obstruction = 0))
        assertEquals(126, WorkspaceInsets.bottom(navigation = 126, tappable = 126, obstruction = 0))
        assertEquals(0, WorkspaceInsets.bottom(navigation = 0, tappable = 0, obstruction = 0))
    }

    @Test
    fun keyboardAndCutoutInsetsDoNotStackWithNavigation() {
        assertEquals(830, WorkspaceInsets.bottom(navigation = 63, tappable = 0, obstruction = 830))
        assertEquals(830, WorkspaceInsets.bottom(navigation = 126, tappable = 126, obstruction = 830))
        assertEquals(24, WorkspaceInsets.bottom(navigation = 63, tappable = 0, obstruction = 24))
    }
}
