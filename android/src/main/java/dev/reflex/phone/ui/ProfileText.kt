package dev.reflex.phone.ui


internal fun profileSpec(harness: String, profile: String?): String =
    if (profile.isNullOrBlank() || '[' in harness) harness else "$harness[$profile]"
