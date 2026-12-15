package dev.reflex.phone

import android.accessibilityservice.*
import android.app.KeyguardManager
import android.graphics.Path
import android.os.Bundle
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

class Control : AccessibilityService() {
    companion object { var current: Control? = null; private set }
    override fun onServiceConnected() { current = this }
    override fun onDestroy() { if (current === this) current = null; super.onDestroy() }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    // The service has no network listener. Only a control-enabled projection calls this.
    fun applyCommand(message: String) {
        if (getSystemService(KeyguardManager::class.java).isKeyguardLocked) return
        when (message) {
            "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "recent" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            else -> if (message.startsWith("g,")) {
                val values = message.drop(2).split(',').map { it.toFloatOrNull() ?: return }
                if (values.size != 5 || values.take(4).any { it !in 0f..1f } || values[4] !in 1f..2000f) return
                val bounds = getSystemService(WindowManager::class.java).maximumWindowMetrics.bounds
                val path = Path().apply {
                    moveTo(values[0] * (bounds.width()-1), values[1] * (bounds.height()-1))
                    lineTo(values[2] * (bounds.width()-1), values[3] * (bounds.height()-1))
                }
                val stroke = GestureDescription.StrokeDescription(path, 0, values[4].toLong())
                dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
            } else if (message.startsWith("text,") || message == "delete") {
                val node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return
                if (!node.isEditable || node.isPassword) return
                val text = node.text?.toString().orEmpty()
                val end = node.textSelectionEnd.takeIf { it in 0..text.length } ?: text.length
                var start = node.textSelectionStart.takeIf { it in 0..end } ?: end
                if (message == "delete" && start == end && start > 0) start = text.offsetByCodePoints(start, -1)
                val insert = message.removePrefix("text,").takeUnless { message == "delete" }.orEmpty()
                val result = text.replaceRange(start, end, insert)
                if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                    putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, result)
                })) node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start + insert.length)
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, start + insert.length)
                })
            }
        }
    }
}
