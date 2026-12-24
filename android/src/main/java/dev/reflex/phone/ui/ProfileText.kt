package dev.reflex.phone.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString

internal fun profileSpec(harness: String, profile: String?): String =
    if (profile.isNullOrBlank() || '[' in harness) harness else "$harness[$profile]"

internal fun profileTint(harness: String, dark: Boolean): Color = when (harness.substringBefore('[').lowercase()) {
    "claude" -> if (dark) Color(0xFFD97757) else Color(0xFFB55233)
    "codex" -> if (dark) Color(0xFFA49FFF) else Color(0xFF5A54D6)
    "pi", "pi-fabric" -> if (dark) Color(0xFF65C9AE) else Color(0xFF087961)
    else -> if (dark) Color(0xFF80B4FF) else Color(0xFF245FC5)
}

private val profilePattern = Regex("""\b([a-z][a-z0-9-]*)(\[[a-z0-9._-]+])""", RegexOption.IGNORE_CASE)

// Keep brackets in the same colored run as the profile, even in a longer label.
internal fun profileText(label: String, dark: Boolean): AnnotatedString = buildAnnotatedString {
    append(label)
    for (match in profilePattern.findAll(label)) {
        val tag = match.groups[2]!!.range
        addStyle(SpanStyle(color = profileTint(match.groupValues[1], dark)), tag.first, tag.last + 1)
    }
}
