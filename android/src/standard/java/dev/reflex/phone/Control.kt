package dev.reflex.phone

/** The standard package contains no AccessibilityService or input implementation. */
interface Control {
    companion object { val current: Control? = null }
    fun applyCommand(message: String)
}
