package dev.reflex.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal sealed interface MarkdownBlock {
    data class Heading(val level: Int, val text: String) : MarkdownBlock
    data class Paragraph(val text: String) : MarkdownBlock
    data class BulletItem(val marker: String, val text: String) : MarkdownBlock
    data class BlockQuote(val text: String) : MarkdownBlock
    data class CodeBlock(val language: String, val code: String) : MarkdownBlock
}

internal object ReflexMarkdownParser {
    private val HEADING_RE = Regex("""^(#{1,3})\s+(.+)$""")
    private val BULLET_RE = Regex("""^\s*[-*•]\s+(.+)$""")
    private val NUMBERED_RE = Regex("""^\s*(\d+[.)])\s+(.+)$""")
    private val QUOTE_RE = Regex("""^\s*>\s?(.*)$""")

    fun parseBlocks(raw: String): List<MarkdownBlock> {
        val lines = raw.replace("\r\n", "\n").split("\n")
        val blocks = mutableListOf<MarkdownBlock>()
        var i = 0
        val paraBuf = mutableListOf<String>()

        fun flushParagraph() {
            if (paraBuf.isNotEmpty()) {
                blocks.add(MarkdownBlock.Paragraph(paraBuf.joinToString("\n").trim()))
                paraBuf.clear()
            }
        }

        while (i < lines.size) {
            val line = lines[i]
            val trimmed = line.trim()

            if (trimmed.startsWith("```")) {
                flushParagraph()
                val lang = trimmed.removePrefix("```").trim()
                val codeLines = mutableListOf<String>()
                i++
                while (i < lines.size && !lines[i].trim().startsWith("```")) {
                    codeLines.add(lines[i])
                    i++
                }
                if (i < lines.size) i++ // consume closing ```
                blocks.add(MarkdownBlock.CodeBlock(lang, codeLines.joinToString("\n").trimEnd()))
                continue
            }

            if (trimmed.isEmpty()) {
                flushParagraph()
                i++
                continue
            }

            val hMatch = HEADING_RE.matchEntire(trimmed)
            if (hMatch != null) {
                flushParagraph()
                blocks.add(MarkdownBlock.Heading(hMatch.groupValues[1].length, hMatch.groupValues[2].trim()))
                i++
                continue
            }

            val bMatch = BULLET_RE.matchEntire(line)
            if (bMatch != null) {
                flushParagraph()
                blocks.add(MarkdownBlock.BulletItem("•", bMatch.groupValues[1].trim()))
                i++
                continue
            }

            val nMatch = NUMBERED_RE.matchEntire(line)
            if (nMatch != null) {
                flushParagraph()
                blocks.add(MarkdownBlock.BulletItem(nMatch.groupValues[1], nMatch.groupValues[2].trim()))
                i++
                continue
            }

            val qMatch = QUOTE_RE.matchEntire(line)
            if (qMatch != null) {
                flushParagraph()
                val quoteLines = mutableListOf(qMatch.groupValues[1])
                i++
                while (i < lines.size) {
                    val nextQ = QUOTE_RE.matchEntire(lines[i]) ?: break
                    quoteLines.add(nextQ.groupValues[1])
                    i++
                }
                blocks.add(MarkdownBlock.BlockQuote(quoteLines.joinToString("\n").trim()))
                continue
            }

            paraBuf.add(line.trimEnd())
            i++
        }
        flushParagraph()
        return blocks
    }

    private val INLINE_TOKEN_RE = Regex(
        """`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|(?<!\*)\*([^*]+)\*(?!\*)|\[([^\]]+)]\((https?://[^)\s]+)\)|(https?://[^\s<>'"`)\]]+)""",
    )

    fun buildInlineAnnotated(
        text: String,
        codeBg: Color,
        codeFg: Color,
        linkColor: Color,
    ): AnnotatedString = buildAnnotatedString {
        var cursor = 0
        for (m in INLINE_TOKEN_RE.findAll(text)) {
            if (m.range.first > cursor) {
                append(text.substring(cursor, m.range.first))
            }
            val inlineCode = m.groups[1]?.value
            val boldStar = m.groups[2]?.value
            val boldUnder = m.groups[3]?.value
            val italic = m.groups[4]?.value
            val mdLinkLabel = m.groups[5]?.value
            val mdLinkUrl = m.groups[6]?.value
            val rawUrl = m.groups[7]?.value

            when {
                inlineCode != null -> {
                    val start = length
                    append(" $inlineCode ")
                    addStyle(
                        SpanStyle(
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.5.sp,
                            color = codeFg,
                            background = codeBg,
                        ),
                        start,
                        length,
                    )
                }
                boldStar != null || boldUnder != null -> {
                    val content = boldStar ?: boldUnder.orEmpty()
                    val start = length
                    append(content)
                    addStyle(SpanStyle(fontWeight = FontWeight.Bold), start, length)
                }
                italic != null -> {
                    val start = length
                    append(italic)
                    addStyle(SpanStyle(fontStyle = FontStyle.Italic), start, length)
                }
                mdLinkLabel != null && mdLinkUrl != null -> {
                    val start = length
                    append(mdLinkLabel)
                    addLink(
                        LinkAnnotation.Url(
                            url = mdLinkUrl,
                            styles = TextLinkStyles(
                                style = SpanStyle(
                                    color = linkColor,
                                    textDecoration = TextDecoration.Underline,
                                    fontWeight = FontWeight.Medium,
                                ),
                            ),
                        ),
                        start,
                        length,
                    )
                }
                rawUrl != null -> {
                    val clean = rawUrl.trimEnd('.', ',', ';', ':', '!', '?')
                    val trailing = rawUrl.substring(clean.length)
                    val start = length
                    append(clean)
                    addLink(
                        LinkAnnotation.Url(
                            url = clean,
                            styles = TextLinkStyles(
                                style = SpanStyle(
                                    color = linkColor,
                                    textDecoration = TextDecoration.Underline,
                                ),
                            ),
                        ),
                        start,
                        length,
                    )
                    if (trailing.isNotEmpty()) append(trailing)
                }
            }
            cursor = m.range.last + 1
        }
        if (cursor < text.length) {
            append(text.substring(cursor))
        }
    }
}

@Composable
fun ReflexMarkdownText(
    markdown: String,
    textColor: Color,
    mutedColor: Color,
    codeBg: Color,
    codeFg: Color,
    linkColor: Color,
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 14.5.sp,
    lineHeight: TextUnit = 21.sp,
    compact: Boolean = false,
    maxCompactLines: Int = 3,
) {
    if (compact) {
        val compactInline = remember(markdown, codeBg, codeFg, linkColor) {
            val single = markdown.replace(Regex("""```[\s\S]*?```"""), "[code]")
                .replace(Regex("""^#{1,3}\s+""", RegexOption.MULTILINE), "")
                .replace(Regex("""\n{2,}"""), "\n")
                .trim()
            ReflexMarkdownParser.buildInlineAnnotated(single, codeBg, codeFg, linkColor)
        }
        Text(
            text = compactInline,
            color = textColor,
            fontSize = fontSize,
            lineHeight = lineHeight,
            maxLines = maxCompactLines,
            overflow = TextOverflow.Ellipsis,
            modifier = modifier,
        )
        return
    }

    val blocks = remember(markdown) { ReflexMarkdownParser.parseBlocks(markdown) }
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.Heading -> {
                    val hSize = when (block.level) {
                        1 -> 19.sp
                        2 -> 17.sp
                        else -> 15.5.sp
                    }
                    val annotated = remember(block.text, codeBg, codeFg, linkColor) {
                        ReflexMarkdownParser.buildInlineAnnotated(block.text, codeBg, codeFg, linkColor)
                    }
                    Text(
                        text = annotated,
                        color = textColor,
                        fontSize = hSize,
                        fontWeight = FontWeight.Bold,
                        lineHeight = (hSize.value + 5f).sp,
                    )
                }

                is MarkdownBlock.Paragraph -> {
                    val annotated = remember(block.text, codeBg, codeFg, linkColor) {
                        ReflexMarkdownParser.buildInlineAnnotated(block.text, codeBg, codeFg, linkColor)
                    }
                    Text(
                        text = annotated,
                        color = textColor,
                        fontSize = fontSize,
                        lineHeight = lineHeight,
                    )
                }

                is MarkdownBlock.BulletItem -> {
                    val annotated = remember(block.text, codeBg, codeFg, linkColor) {
                        ReflexMarkdownParser.buildInlineAnnotated(block.text, codeBg, codeFg, linkColor)
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = block.marker,
                            color = linkColor,
                            fontSize = fontSize,
                            fontWeight = FontWeight.Bold,
                            lineHeight = lineHeight,
                        )
                        Text(
                            text = annotated,
                            color = textColor,
                            fontSize = fontSize,
                            lineHeight = lineHeight,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                is MarkdownBlock.BlockQuote -> {
                    val annotated = remember(block.text, codeBg, codeFg, linkColor) {
                        ReflexMarkdownParser.buildInlineAnnotated(block.text, codeBg, codeFg, linkColor)
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(codeBg.copy(alpha = codeBg.alpha * 0.65f))
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .padding(top = 2.dp)
                                .clip(RoundedCornerShape(2.dp))
                                .background(linkColor.copy(alpha = 0.75f))
                                .padding(horizontal = 1.5.dp, vertical = 10.dp),
                        )
                        Text(
                            text = annotated,
                            color = mutedColor,
                            fontSize = fontSize,
                            fontStyle = FontStyle.Italic,
                            lineHeight = lineHeight,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                is MarkdownBlock.CodeBlock -> {
                    val codeScroll = rememberScrollState()
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(codeBg)
                            .border(0.75.dp, mutedColor.copy(alpha = 0.2f), RoundedCornerShape(10.dp))
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (block.language.isNotBlank()) {
                            Text(
                                text = block.language,
                                color = mutedColor,
                                fontSize = 10.5.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalFadeEdges(codeScroll, edgeWidth = 18.dp)
                                .horizontalScroll(codeScroll),
                        ) {
                            Text(
                                text = block.code,
                                color = codeFg,
                                fontSize = 12.sp,
                                lineHeight = 17.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                        }
                    }
                }
            }
        }
    }
}
