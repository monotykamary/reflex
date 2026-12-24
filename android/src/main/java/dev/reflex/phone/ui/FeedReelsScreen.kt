package dev.reflex.phone.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.CallMade
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.AddPhotoAlternate
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Audiotrack
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.HideImage
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.OpenInFull
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch

private enum class FeedFilter(val label: String) {
    ALL("All"),
    ASKING("Needs you"),
    UNREAD("Unread"),
}

private fun feedKindLabel(kind: String): String = when (kind.lowercase()) {
    "decision", "ask" -> "Decision"
    "blocker" -> "Blocker"
    "review" -> "Review"
    "discovery" -> "Discovery"
    "handoff" -> "Handoff"
    else -> "Update"
}

private fun feedKindTone(kind: String, p: MeniscusPalette): Color = when (kind.lowercase()) {
    "decision", "ask" -> p.toneBlocked
    "blocker" -> p.toneDanger
    "discovery", "review" -> p.toneRoute
    "handoff" -> p.toneDone
    else -> p.toneWorking
}

private fun Modifier.reelAdaptiveBackdrop(kind: String, p: MeniscusPalette): Modifier {
    val base = p.canvasBg
    val (c1, c2) = when (kind.lowercase()) {
        "decision", "ask" -> p.toneBlocked.copy(alpha = if (p.isDark) 0.24f else 0.18f) to p.toneWorking.copy(alpha = if (p.isDark) 0.14f else 0.11f)
        "blocker" -> p.toneDanger.copy(alpha = if (p.isDark) 0.26f else 0.18f) to p.toneBlocked.copy(alpha = if (p.isDark) 0.14f else 0.11f)
        "discovery", "review" -> p.toneRoute.copy(alpha = if (p.isDark) 0.24f else 0.17f) to p.toneWorking.copy(alpha = if (p.isDark) 0.14f else 0.11f)
        "handoff" -> p.toneDone.copy(alpha = if (p.isDark) 0.22f else 0.16f) to p.toneWorking.copy(alpha = if (p.isDark) 0.14f else 0.11f)
        else -> p.toneWorking.copy(alpha = if (p.isDark) 0.22f else 0.15f) to p.toneRoute.copy(alpha = if (p.isDark) 0.14f else 0.11f)
    }
    return this
        .background(base)
        .drawBehind {
            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(c1, Color.Transparent),
                    center = Offset(size.width * 0.18f, size.height * 0.18f),
                    radius = size.maxDimension * 0.62f,
                ),
            )
            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(c2, Color.Transparent),
                    center = Offset(size.width * 0.85f, size.height * 0.78f),
                    radius = size.maxDimension * 0.60f,
                ),
            )
        }
}

/**
 * Full-Bleed Instagram Reels Feed Screen matching Mac & Web (`renderReelChromeHtml` + `web/styles.css`) 1:1.
 * - Visual media posts sit edge-to-edge on `#08090C` cinema stage with multi-slide HorizontalPager & story bars.
 * - Text / decision / blocker / update posts fill the ENTIRE viewport with rich adaptive radial gradients + formatted Markdown.
 * - Top compact filter dropdown + top-right glass `[↑] [1/N] [↓] | [↻] | [Hide HUD]` capsule — zero collisions.
 * - Right-side vertical floating action rail (Media tools, Author Logo + Open pip, Comments + badge).
 * - Bottom gradient scrim with author line, kind pill, Markdown excerpt (`Read more`), fade-masked file/media chips,
 *   numbered `[1][2]` decision buttons, and inline `📎` image-attach + reply composer!
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FeedScreen(
    items: List<FeedItemModel>,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    onPlayNativeVideo: (FeedItemModel) -> Unit,
    onOpenAgentTerminal: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    val scope = rememberCoroutineScope()
    var filter by remember { mutableStateOf(FeedFilter.ALL) }
    var showFilterMenu by remember { mutableStateOf(false) }
    var hudHidden by remember { mutableStateOf(false) }
    var muted by remember { mutableStateOf(true) }
    var repliesSheetPostId by remember { mutableStateOf<String?>(null) }
    var lightboxMedia by remember { mutableStateOf<Pair<ImageBitmap, String>?>(null) }

    val slideIndexByPost = remember { mutableStateMapOf<String, Int>() }

    val filtered = remember(items, filter) {
        when (filter) {
            FeedFilter.ALL -> items
            FeedFilter.ASKING -> items.filter { it.isActionableAsk }
            FeedFilter.UNREAD -> items.filter { it.unread }
        }
    }

    val pagerState = rememberPagerState(pageCount = { filtered.size.coerceAtLeast(1) })
    val currentPost = filtered.getOrNull(pagerState.currentPage)

    LaunchedEffect(currentPost?.id) {
        currentPost?.let { post ->
            if (post.unread) bridge.markFeedRead(post.id)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(if (currentPost?.visualMedia?.isNotEmpty() == true) Color(0xFF08090C) else p.canvasBg)
            .clipToBounds(),
    ) {
        if (filtered.isEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .reelAdaptiveBackdrop("update", p)
                    .padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Icon(Icons.Rounded.SmartDisplay, contentDescription = null, tint = p.inkDim, modifier = Modifier.size(44.dp))
                Spacer(Modifier.height(12.dp))
                Text(
                    text = if (items.isEmpty()) "No feed updates yet" else "No matching feed posts",
                    color = p.ink,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "Agent discoveries, decisions, screenshots, and reels stream here live.",
                    color = p.inkMuted,
                    fontSize = 13.5.sp,
                    textAlign = TextAlign.Center,
                )
                if (filter != FeedFilter.ALL) {
                    Spacer(Modifier.height(14.dp))
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.toneWorking)
                            .clickable { filter = FeedFilter.ALL }
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                    ) {
                        Text("Show all posts", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        } else {
            VerticalPager(
                state = pagerState,
                modifier = Modifier.fillMaxSize(),
            ) { pageIdx ->
                val post = filtered.getOrNull(pageIdx) ?: return@VerticalPager
                ReelSlidePage(
                    post = post,
                    bridge = bridge,
                    host = host,
                    hudHidden = hudHidden || repliesSheetPostId == post.id,
                    preview = repliesSheetPostId == post.id,
                    muted = muted,
                    onToggleMute = { muted = !muted },
                    onSlideIndexChanged = { idx -> slideIndexByPost[post.id] = idx },
                    onPlayVideo = { onPlayNativeVideo(post) },
                    onOpenLightbox = { bmp, caption -> lightboxMedia = bmp to caption },
                    onOpenAuthor = {
                        bridge.openFeedAuthor(post.id) { pane -> onOpenAgentTerminal(pane) }
                    },
                    onOpenReplies = { repliesSheetPostId = post.id },
                )
            }
        }

        // Leave the preview unobstructed while the comments sheet is up.
        if (repliesSheetPostId != null && currentPost?.id == repliesSheetPostId) return@Box

        // Top overlay chrome (story progress bar + filter dropdown + compact glass nav/HUD pill)
        val cinemaChrome = currentPost?.visualMedia?.isNotEmpty() == true
        val topInk = if (cinemaChrome) Color.White else p.ink
        val topGlassFill = if (cinemaChrome) Color(0xD9222328) else if (p.isDark) Color(0xEA222328) else Color(0xF5FFFFFF)
        val topGlassRim = if (cinemaChrome) Color.White.copy(alpha = 0.12f) else p.line

        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // The pager counter tracks posts. Segments only track slides within this post.
            val barCount = currentPost?.visualMedia?.size ?: 0
            if (barCount > 1 && !hudHidden) {
                val activeBar = (slideIndexByPost[currentPost?.id] ?: 0).coerceIn(0, barCount - 1)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    repeat(barCount) { idx ->
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(2.5.dp)
                                .clip(CircleShape)
                                .background(
                                    when {
                                        idx == activeBar -> topInk
                                        idx < activeBar -> topInk.copy(alpha = 0.50f)
                                        else -> topInk.copy(alpha = 0.22f)
                                    },
                                ),
                        )
                    }
                }
            }

            // Top action bar: Filter dropdown (left) + Compact Nav/Refresh/HideHUD glass capsule (right)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                // Left: compact filter dropdown pill (hidden when HUD is hidden)
                AnimatedVisibility(visible = !hudHidden, enter = fadeIn(), exit = fadeOut()) {
                    Box {
                        Row(
                            modifier = Modifier
                                .height(32.dp)
                                .clip(CircleShape).background(topGlassFill).border(1.dp, topGlassRim, CircleShape)
                                .clickable { showFilterMenu = true }
                                .padding(horizontal = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = filter.label,
                                color = topInk,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Icon(
                                imageVector = Icons.Rounded.KeyboardArrowDown,
                                contentDescription = "Filter feed",
                                tint = topInk.copy(alpha = 0.8f),
                                modifier = Modifier.size(15.dp),
                            )
                        }
                        DropdownMenu(
                            expanded = showFilterMenu,
                            onDismissRequest = { showFilterMenu = false },
                        ) {
                            val askCount = items.count { it.isActionableAsk }
                            val unreadCount = items.count { it.unread }
                            FeedFilter.entries.forEach { f ->
                                val count = when (f) {
                                    FeedFilter.ALL -> items.size
                                    FeedFilter.ASKING -> askCount
                                    FeedFilter.UNREAD -> unreadCount
                                }
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = "${f.label} ($count)",
                                            fontWeight = if (filter == f) FontWeight.Bold else FontWeight.Medium,
                                            color = if (filter == f) p.toneWorking else p.ink,
                                        )
                                    },
                                    onClick = {
                                        showFilterMenu = false
                                        filter = f
                                        scope.launch { pagerState.scrollToPage(0) }
                                    },
                                )
                            }
                        }
                    }
                }

                if (hudHidden) {
                    Spacer(Modifier.width(1.dp))
                }

                // Right: compact glass capsule [↑] [1/N] [↓] | [↻] | [Hide/Show HUD]
                Row(
                    modifier = Modifier
                        .height(32.dp)
                        .clip(CircleShape).background(topGlassFill).border(1.dp, topGlassRim, CircleShape)
                        .padding(horizontal = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    if (!hudHidden) {
                        if (filtered.size > 1) {
                            Box(
                                modifier = Modifier
                                    .size(26.dp)
                                    .clip(CircleShape)
                                    .clickable(enabled = pagerState.currentPage > 0) {
                                        scope.launch {
                                            pagerState.animateScrollToPage((pagerState.currentPage - 1).coerceAtLeast(0))
                                        }
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    Icons.Rounded.KeyboardArrowUp,
                                    contentDescription = "Previous post",
                                    tint = topInk.copy(alpha = if (pagerState.currentPage > 0) 0.95f else 0.35f),
                                    modifier = Modifier.size(17.dp),
                                )
                            }
                        }
                        Text(
                            text = if (filtered.isEmpty()) "Feed" else "Post ${pagerState.currentPage + 1}/${filtered.size}",
                            color = topInk,
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 4.dp),
                        )
                        if (filtered.size > 1) {
                            Box(
                                modifier = Modifier
                                    .size(26.dp)
                                    .clip(CircleShape)
                                    .clickable(enabled = pagerState.currentPage < filtered.lastIndex) {
                                        scope.launch {
                                            pagerState.animateScrollToPage((pagerState.currentPage + 1).coerceAtMost(filtered.lastIndex))
                                        }
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    Icons.Rounded.KeyboardArrowDown,
                                    contentDescription = "Next post",
                                    tint = topInk.copy(alpha = if (pagerState.currentPage < filtered.lastIndex) 0.95f else 0.35f),
                                    modifier = Modifier.size(17.dp),
                                )
                            }
                        }
                        Box(
                            modifier = Modifier
                                .size(26.dp)
                                .clip(CircleShape)
                                .clickable { bridge.refreshNow() },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Refresh, contentDescription = "Refresh feed", tint = topInk.copy(alpha = 0.85f), modifier = Modifier.size(14.5.dp))
                        }
                    }
                    Box(
                        modifier = Modifier
                            .size(26.dp)
                            .clip(CircleShape)
                            .clickable { hudHidden = !hudHidden },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = if (hudHidden) Icons.Rounded.Visibility else Icons.Rounded.VisibilityOff,
                            contentDescription = if (hudHidden) "Show HUD" else "Hide HUD",
                            tint = topInk.copy(alpha = 0.9f),
                            modifier = Modifier.size(15.dp),
                        )
                    }
                }
            }
        }
    }

    // Replies ModalBottomSheet
    val sheetPost = remember(items, repliesSheetPostId) {
        repliesSheetPostId?.let { id -> items.firstOrNull { it.id == id } }
    }
    if (sheetPost != null) {
        FeedRepliesSheet(
            post = sheetPost,
            slideIndex = slideIndexByPost[sheetPost.id] ?: 0,
            bridge = bridge,
            host = host,
            onDismiss = { repliesSheetPostId = null },
        )
    }

    // Fullscreen pinch-to-zoom Media Lightbox
    lightboxMedia?.let { (bitmap, caption) ->
        FullscreenImageLightbox(
            bitmap = bitmap,
            caption = caption,
            onDismiss = { lightboxMedia = null },
        )
    }
}

@Composable
private fun ReelSlidePage(
    post: FeedItemModel,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    hudHidden: Boolean,
    preview: Boolean,
    muted: Boolean,
    onToggleMute: () -> Unit,
    onSlideIndexChanged: (Int) -> Unit,
    onPlayVideo: () -> Unit,
    onOpenLightbox: (ImageBitmap, String) -> Unit,
    onOpenAuthor: () -> Unit,
    onOpenReplies: () -> Unit,
) {
    val p = LocalMeniscus.current
    val scope = rememberCoroutineScope()
    val visuals = post.visualMedia
    val hasVisuals = visuals.isNotEmpty()
    val cinemaMode = hasVisuals && visuals.any { it.kind == "image" || it.kind == "video" }

    val carouselState = rememberPagerState(pageCount = { visuals.size.coerceAtLeast(1) })
    val activeSlide = visuals.getOrNull(carouselState.currentPage)
    val loadedBitmaps = remember(post.id) { mutableStateMapOf<String, ImageBitmap>() }

    var expandedCaption by remember(post.id) { mutableStateOf(false) }
    var replyDraft by remember(post.id) { mutableStateOf("") }
    var attachedImages by remember(post.id) { mutableStateOf<List<UploadedAttachment>>(emptyList()) }
    var uploadingImage by remember(post.id) { mutableStateOf(false) }

    LaunchedEffect(carouselState.currentPage, post.id) {
        onSlideIndexChanged(carouselState.currentPage)
    }

    val fgInk = if (cinemaMode) Color.White else p.ink
    val fgMuted = if (cinemaMode) Color.White.copy(alpha = 0.72f) else p.inkMuted
    val codeBg = if (cinemaMode) Color.White.copy(alpha = 0.14f) else p.surfaceElevated
    val codeFg = if (cinemaMode) Color(0xFFE6ECFF) else p.ink
    val kindTone = feedKindTone(post.kind, p)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .then(
                if (cinemaMode) Modifier.background(Color(0xFF08090C))
                else Modifier.reelAdaptiveBackdrop(post.kind, p),
            ),
    ) {
        // STAGE LAYER + CHROME:
        // - Visual media posts: full-bleed cinema stage behind bottom gradient scrim + right rail
        // - Text-only posts: strict non-overlapping Column over full-bleed adaptive gradient backdrop
        //   so Markdown article NEVER collides with @author / choices / composer!
        if (hasVisuals) {
            val previewHeight by androidx.compose.animation.core.animateFloatAsState(
                if (preview) 0.37f else 1f,
                animationSpec = androidx.compose.animation.core.tween(340),
                label = "Comment media preview",
            )
            HorizontalPager(
                state = carouselState,
                modifier = Modifier.fillMaxWidth().fillMaxHeight(previewHeight),
            ) { slideIdx ->
                val slide = visuals[slideIdx]
                ReelVisualSlide(
                    slide = slide,
                    postTitle = post.title,
                    bridge = bridge,
                    onBitmapLoaded = { bmp -> loadedBitmaps[slide.path] = bmp },
                    onPlayVideo = onPlayVideo,
                    onOpenLightbox = { bmp ->
                        onOpenLightbox(bmp, slide.displayPath.ifBlank { slide.path.substringAfterLast('/') })
                    },
                )
            }
        }

        // For text-only posts, lay out Markdown + bottom controls in a strict Column (ZERO overlap!)
        if (!hasVisuals) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(top = if (hudHidden) 16.dp else 56.dp),
            ) {
                // Scrollable Markdown article occupying all remaining vertical space cleanly above footer
                val mdScroll = rememberScrollState()
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .clipToBounds()
                        .verticalFadeEdges(mdScroll, edgeHeight = 24.dp)
                        .verticalScroll(mdScroll)
                        .padding(horizontal = 18.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (post.title.isNotBlank()) {
                        Text(
                            text = post.title,
                            color = p.ink,
                            fontSize = 21.sp,
                            fontWeight = FontWeight.Bold,
                            lineHeight = 27.sp,
                            letterSpacing = (-0.3).sp,
                        )
                    }
                    if (post.summary.isNotBlank()) {
                        ReflexMarkdownText(
                            markdown = post.summary,
                            textColor = p.ink.copy(alpha = 0.92f),
                            mutedColor = p.inkMuted,
                            codeBg = if (p.isDark) Color(0xFF1A1D26) else Color(0xFFE7E9F1),
                            codeFg = p.ink,
                            linkColor = p.toneWorking,
                            fontSize = 14.5.sp,
                            lineHeight = 21.5.sp,
                        )
                    }
                }

                // Bottom footer cleanly below the Markdown scroll area (zero text collision!)
                AnimatedVisibility(
                    visible = !hudHidden,
                    enter = fadeIn(),
                    exit = fadeOut(),
                ) {
                    ReelBottomChrome(
                        post = post,
                        hasVisuals = false,
                        cinemaMode = false,
                        visuals = visuals,
                        activeSlide = activeSlide,
                        slideIndex = carouselState.currentPage,
                        loadedBitmaps = loadedBitmaps,
                        expandedCaption = expandedCaption,
                        onToggleExpandedCaption = { expandedCaption = !expandedCaption },
                        replyDraft = replyDraft,
                        onReplyDraftChange = { replyDraft = it },
                        attachedImages = attachedImages,
                        onAttachedImagesChange = { attachedImages = it },
                        uploadingImage = uploadingImage,
                        onUploadingImageChange = { uploadingImage = it },
                        muted = muted,
                        onToggleMute = onToggleMute,
                        bridge = bridge,
                        host = host,
                        onPlayVideo = onPlayVideo,
                        onOpenLightbox = onOpenLightbox,
                        onOpenAuthor = onOpenAuthor,
                        onOpenReplies = onOpenReplies,
                    )
                }
            }
        } else {
            // Visual media posts: overlay bottom gradient scrim + right rail cleanly over full-bleed stage
            AnimatedVisibility(
                visible = !hudHidden,
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth(),
            ) {
                ReelBottomChrome(
                    post = post,
                    hasVisuals = true,
                    cinemaMode = cinemaMode,
                    visuals = visuals,
                    activeSlide = activeSlide,
                    slideIndex = carouselState.currentPage,
                    loadedBitmaps = loadedBitmaps,
                    expandedCaption = expandedCaption,
                    onToggleExpandedCaption = { expandedCaption = !expandedCaption },
                    replyDraft = replyDraft,
                    onReplyDraftChange = { replyDraft = it },
                    attachedImages = attachedImages,
                    onAttachedImagesChange = { attachedImages = it },
                    uploadingImage = uploadingImage,
                    onUploadingImageChange = { uploadingImage = it },
                    muted = muted,
                    onToggleMute = onToggleMute,
                    bridge = bridge,
                    host = host,
                    onPlayVideo = onPlayVideo,
                    onOpenLightbox = onOpenLightbox,
                    onOpenAuthor = onOpenAuthor,
                    onOpenReplies = onOpenReplies,
                )
            }
        }
    }
}

@Composable
private fun ReelBottomChrome(
    post: FeedItemModel,
    hasVisuals: Boolean,
    cinemaMode: Boolean,
    visuals: List<FeedMediaModel>,
    activeSlide: FeedMediaModel?,
    slideIndex: Int,
    loadedBitmaps: Map<String, ImageBitmap>,
    expandedCaption: Boolean,
    onToggleExpandedCaption: () -> Unit,
    replyDraft: String,
    onReplyDraftChange: (String) -> Unit,
    attachedImages: List<UploadedAttachment>,
    onAttachedImagesChange: (List<UploadedAttachment>) -> Unit,
    uploadingImage: Boolean,
    onUploadingImageChange: (Boolean) -> Unit,
    muted: Boolean,
    onToggleMute: () -> Unit,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    onPlayVideo: () -> Unit,
    onOpenLightbox: (ImageBitmap, String) -> Unit,
    onOpenAuthor: () -> Unit,
    onOpenReplies: () -> Unit,
) {
    val p = LocalMeniscus.current
    val scope = rememberCoroutineScope()
    val fgInk = if (cinemaMode) Color.White else p.ink
    val fgMuted = if (cinemaMode) Color.White.copy(alpha = 0.72f) else p.inkMuted
    val codeBg = if (cinemaMode) Color.White.copy(alpha = 0.14f) else p.surfaceElevated
    val codeFg = if (cinemaMode) Color(0xFFE6ECFF) else p.ink
    val kindTone = feedKindTone(post.kind, p)

    val scrimBrush = if (cinemaMode) {
        Brush.verticalGradient(
            colorStops = arrayOf(
                0.0f to Color.Transparent,
                0.24f to Color(0xB308090C),
                0.66f to Color(0xE608090C),
                1.0f to Color(0xF808090C),
            ),
        )
    } else {
        Brush.verticalGradient(
            colorStops = arrayOf(
                0.0f to p.canvasBg.copy(alpha = 0.0f),
                0.15f to p.canvasBg.copy(alpha = 0.84f),
                1.0f to p.canvasBg.copy(alpha = 0.96f),
            ),
        )
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(scrimBrush)
            .padding(start = 14.dp, end = 12.dp, top = if (cinemaMode) 28.dp else 10.dp, bottom = 10.dp)
            .imePadding(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Row holding Bottom-Left Copy/Options AND Bottom-Right Floating Vertical Action Rail
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = "@${post.author}",
                        color = fgInk,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(kindTone.copy(alpha = if (cinemaMode) 0.28f else 0.16f))
                            .border(0.6.dp, kindTone.copy(alpha = 0.55f), RoundedCornerShape(999.dp))
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = feedKindLabel(post.kind),
                            color = if (cinemaMode) Color.White else kindTone,
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                    if ((post.priority || post.isActionableAsk) && post.status == "open") {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(p.toneBlocked),
                        )
                    }
                    if (post.timestamp.isNotBlank()) {
                        Text(post.timestamp, color = fgMuted, fontSize = 11.5.sp, maxLines = 1)
                    }
                }

                val subMeta = listOfNotNull(
                    post.project.takeIf { it.isNotBlank() },
                    post.machineName,
                ).joinToString(" · ")
                if (subMeta.isNotBlank()) {
                    Text(subMeta, color = fgMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }

                if (hasVisuals) {
                    if (post.title.isNotBlank()) {
                        Text(
                            text = post.title,
                            color = fgInk,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = if (expandedCaption) 6 else 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (post.summary.isNotBlank()) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(
                                    if (expandedCaption) Modifier.heightIn(max = 180.dp).verticalScroll(rememberScrollState())
                                    else Modifier,
                                ),
                        ) {
                            ReflexMarkdownText(
                                markdown = post.summary,
                                textColor = fgInk.copy(alpha = 0.90f),
                                mutedColor = fgMuted,
                                codeBg = codeBg,
                                codeFg = codeFg,
                                linkColor = if (cinemaMode) Color(0xFF8AB4FF) else p.toneWorking,
                                fontSize = 13.sp,
                                lineHeight = 18.5.sp,
                                compact = !expandedCaption,
                                maxCompactLines = 3,
                            )
                        }
                        if (post.summary.length > 90 || '\n' in post.summary) {
                            Text(
                                text = if (expandedCaption) "Show less" else "Read more",
                                color = fgMuted,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clickable { onToggleExpandedCaption() }
                                    .padding(vertical = 2.dp),
                            )
                        }
                    }
                }

                // Horizontal fade-masked file / media chip strip
                if (activeSlide != null || post.docFiles.isNotEmpty()) {
                    val chipsScroll = rememberScrollState()
                    val chipBg = if (cinemaMode) Color.White.copy(alpha = 0.14f) else p.surfaceCard
                    val chipRim = if (cinemaMode) Color.White.copy(alpha = 0.22f) else p.line
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalFadeEdges(chipsScroll, edgeWidth = 22.dp)
                            .horizontalScroll(chipsScroll),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        activeSlide?.let { slide ->
                            val slideName = slide.displayPath.ifBlank { slide.path.substringAfterLast('/') }
                            val slideIcon = when (slide.kind) {
                                "video" -> Icons.Rounded.Videocam
                                "audio" -> Icons.Rounded.Audiotrack
                                else -> Icons.Rounded.Image
                            }
                            Row(
                                modifier = Modifier
                                    .height(26.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(chipBg)
                                    .border(0.6.dp, chipRim, RoundedCornerShape(8.dp))
                                    .clickable {
                                        if (slide.kind == "video") onPlayVideo()
                                        else loadedBitmaps[slide.path]?.let { onOpenLightbox(it, slideName) }
                                    }
                                    .padding(horizontal = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Icon(slideIcon, contentDescription = null, tint = fgMuted, modifier = Modifier.size(13.dp))
                                Text(
                                    text = slideName,
                                    color = fgInk,
                                    fontSize = 11.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 165.dp),
                                )
                                if (visuals.size > 1) {
                                    Text(
                                        text = "${slideIndex + 1}/${visuals.size}",
                                        color = fgMuted,
                                        fontSize = 10.5.sp,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                        post.docFiles.forEach { doc ->
                            Row(
                                modifier = Modifier
                                    .height(26.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(chipBg)
                                    .border(0.6.dp, chipRim, RoundedCornerShape(8.dp))
                                    .padding(horizontal = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(Icons.Rounded.Description, contentDescription = null, tint = fgMuted, modifier = Modifier.size(13.dp))
                                Text(
                                    text = doc.displayPath.ifBlank { doc.path.substringAfterLast('/') },
                                    color = fgInk,
                                    fontSize = 11.sp,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }

                // Numbered Decision Choices OR "✓ You chose …"
                val chosenReply = if (post.status == "resolved" && post.options.isNotEmpty()) {
                    post.replies.lastOrNull { it.author == "user" && !it.choiceKey.isNullOrBlank() }
                } else null
                val chosenOpt = chosenReply?.let { r -> post.options.firstOrNull { it.key == r.choiceKey } }

                if (post.status == "open" && post.options.isNotEmpty()) {
                    Column(
                        modifier = Modifier.padding(top = 4.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        post.options.forEach { opt ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(11.dp))
                                    .background(if (cinemaMode) Color.White.copy(alpha = 0.14f) else p.surfaceCard)
                                    .border(0.75.dp, if (cinemaMode) Color.White.copy(alpha = 0.25f) else p.line, RoundedCornerShape(11.dp))
                                    .clickable { bridge.replyFeed(post.id, opt.label, opt.key) }
                                    .padding(horizontal = 10.dp, vertical = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(9.dp),
                            ) {
                                MeniscusKeyCapBadge(key = opt.key, tint = kindTone)
                                Text(opt.label, color = fgInk, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                } else if (chosenOpt != null) {
                    Row(
                        modifier = Modifier
                            .padding(top = 3.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.toneDone.copy(alpha = 0.18f))
                            .border(0.75.dp, p.toneDone.copy(alpha = 0.45f), RoundedCornerShape(10.dp))
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(Icons.Rounded.CheckCircle, contentDescription = null, tint = p.toneDone, modifier = Modifier.size(15.dp))
                        Text("You chose ${chosenOpt.label}", color = fgInk, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            // Right-side vertical floating action rail
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                val railFill = if (cinemaMode) Color(0x99181A22) else p.surfaceCard.copy(alpha = 0.94f)
                val railRim = if (cinemaMode) Color.White.copy(alpha = 0.22f) else p.line

                if (activeSlide != null && (activeSlide.kind == "image" || activeSlide.kind == "video" || activeSlide.kind == "audio")) {
                    Column(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(railFill)
                            .border(0.75.dp, railRim, RoundedCornerShape(999.dp))
                            .padding(4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (activeSlide.kind == "image" || activeSlide.kind == "video") {
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .clickable {
                                        if (activeSlide.kind == "video") onPlayVideo()
                                        else loadedBitmaps[activeSlide.path]?.let {
                                            onOpenLightbox(it, activeSlide.displayPath.ifBlank { activeSlide.path.substringAfterLast('/') })
                                        }
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.OpenInFull, contentDescription = "Fullscreen media", tint = fgInk, modifier = Modifier.size(16.dp))
                            }
                        }
                        if (activeSlide.kind == "video" || activeSlide.kind == "audio") {
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .clickable { onToggleMute() },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    imageVector = if (muted) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
                                    contentDescription = if (muted) "Unmute" else "Mute",
                                    tint = fgInk,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                        }
                    }
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier.clickable { onOpenAuthor() },
                ) {
                    Box(modifier = Modifier.size(44.dp)) {
                        Box(
                            modifier = Modifier
                                .size(42.dp)
                                .clip(CircleShape)
                                .background(railFill)
                                .border(1.dp, railRim, CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            HarnessLogoTile(harness = post.authorKind.ifBlank { post.author }, size = 28.dp, cornerRadius = 14.dp)
                        }
                        Box(
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .size(18.dp)
                                .clip(CircleShape)
                                .background(p.toneWorking)
                                .border(1.5.dp, if (cinemaMode) Color(0xFF08090C) else p.canvasBg, CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.CallMade, contentDescription = "Open terminal", tint = Color.White, modifier = Modifier.size(11.dp))
                        }
                    }
                    Text("Open", color = fgInk, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold)
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier.clickable { onOpenReplies() },
                ) {
                    Box(modifier = Modifier.size(44.dp)) {
                        Box(
                            modifier = Modifier
                                .size(42.dp)
                                .clip(CircleShape)
                                .background(railFill)
                                .border(1.dp, railRim, CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.ChatBubbleOutline, contentDescription = "Comments", tint = fgInk, modifier = Modifier.size(20.dp))
                        }
                        if (post.replies.isNotEmpty()) {
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .height(17.dp)
                                    .widthIn(min = 17.dp)
                                    .clip(CircleShape)
                                    .background(p.toneWorking)
                                    .padding(horizontal = 4.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text("${post.replies.size}", color = Color.White, fontSize = 9.5.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    Text(
                        text = if (post.replies.isNotEmpty()) "${post.replies.size}" else "Reply",
                        color = fgInk,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        // Attached reply image preview tray
        if (attachedImages.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                attachedImages.forEachIndexed { idx, att ->
                    Box(modifier = Modifier.size(54.dp)) {
                        if (att.preview != null) {
                            Image(
                                bitmap = att.preview,
                                contentDescription = att.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(RoundedCornerShape(10.dp))
                                    .border(1.dp, Color.White.copy(alpha = 0.35f), RoundedCornerShape(10.dp)),
                            )
                        } else {
                            Box(
                                modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)).background(p.surfaceElevated),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.Image, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(20.dp))
                            }
                        }
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .size(18.dp)
                                .clip(CircleShape)
                                .background(Color.Black.copy(alpha = 0.75f))
                                .clickable { onAttachedImagesChange(attachedImages.filterIndexed { i, _ -> i != idx }) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Close, contentDescription = "Remove", tint = Color.White, modifier = Modifier.size(11.dp))
                        }
                    }
                }
            }
        }

        // Full-width inline reply pill
        val placeholder = if (activeSlide != null) {
            val leaf = activeSlide.displayPath.ifBlank { activeSlide.path.substringAfterLast('/') }
            if (visuals.size > 1) "Reply on ${slideIndex + 1}/${visuals.size} · $leaf…"
            else "Reply on $leaf…"
        } else {
            "Reply to ${post.author}…"
        }
        val pillFill = if (cinemaMode) Color(0xCC181B24) else p.surfaceCard
        val pillRim = if (cinemaMode) Color.White.copy(alpha = 0.22f) else p.line

        fun submitInlineReply() {
            if (replyDraft.isBlank() && attachedImages.isEmpty()) return
            bridge.replyFeed(
                id = post.id,
                text = replyDraft,
                images = attachedImages.map { it.path },
                mediaPath = activeSlide?.path,
                mediaDisplayPath = activeSlide?.displayPath,
                mediaIndex = if (activeSlide != null) slideIndex + 1 else null,
                mediaCount = if (activeSlide != null) visuals.size else null,
            )
            onReplyDraftChange("")
            onAttachedImagesChange(emptyList())
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(44.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(pillFill)
                .border(0.75.dp, pillRim, RoundedCornerShape(999.dp))
                .padding(start = 6.dp, end = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .clickable(enabled = !uploadingImage) {
                        host.onPickImageForUpload { name, dataUrl, preview ->
                            onUploadingImageChange(true)
                            scope.launch {
                                val uploaded = bridge.uploadImage(name, dataUrl)
                                onUploadingImageChange(false)
                                if (uploaded != null) {
                                    onAttachedImagesChange(attachedImages + UploadedAttachment(uploaded, name, preview))
                                }
                            }
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                if (uploadingImage) {
                    CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                } else {
                    Icon(Icons.Rounded.AddPhotoAlternate, contentDescription = "Attach image", tint = fgMuted, modifier = Modifier.size(19.dp))
                }
            }

            Box(modifier = Modifier.weight(1f)) {
                if (replyDraft.isEmpty()) {
                    Text(placeholder, color = fgMuted, fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                BasicTextField(
                    value = replyDraft,
                    onValueChange = onReplyDraftChange,
                    singleLine = true,
                    textStyle = TextStyle(color = fgInk, fontSize = 13.5.sp),
                    cursorBrush = SolidColor(p.toneWorking),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { submitInlineReply() }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            val canSend = replyDraft.isNotBlank() || attachedImages.isNotEmpty()
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(if (canSend) p.toneWorking else if (cinemaMode) Color.White.copy(alpha = 0.14f) else p.surfaceElevated)
                    .clickable(enabled = canSend) { submitInlineReply() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.ArrowUpward,
                    contentDescription = "Send reply",
                    tint = if (canSend) Color.White else fgMuted,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }
}

@Composable
private fun ReelVisualSlide(
    slide: FeedMediaModel,
    postTitle: String,
    bridge: ReflexCoreBridge,
    onBitmapLoaded: (ImageBitmap) -> Unit,
    onPlayVideo: () -> Unit,
    onOpenLightbox: (ImageBitmap) -> Unit,
) {
    val p = LocalMeniscus.current
    var bitmap by remember(slide.path, slide.machine) { mutableStateOf<ImageBitmap?>(null) }
    var loading by remember(slide.path, slide.machine) { mutableStateOf(slide.kind == "image") }

    LaunchedEffect(slide.path, slide.machine, slide.kind) {
        if (slide.kind != "image") {
            bitmap = null
            loading = false
            return@LaunchedEffect
        }
        loading = true
        val loaded = bridge.loadMediaBitmap(slide.path, slide.machine)
        bitmap = loaded
        loading = false
        if (loaded != null) onBitmapLoaded(loaded)
    }

    val shortName = slide.displayPath.ifBlank { slide.path.substringAfterLast('/') }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF08090C)),
        contentAlignment = Alignment.Center,
    ) {
        when (slide.kind) {
            "image" -> when {
                bitmap != null -> {
                    Image(
                        bitmap = bitmap!!,
                        contentDescription = shortName.ifBlank { postTitle },
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxSize()
                            .clickable { onOpenLightbox(bitmap!!) },
                    )
                }
                loading -> {
                    CircularProgressIndicator(
                        color = p.toneWorking,
                        strokeWidth = 2.5.dp,
                        modifier = Modifier.size(30.dp),
                    )
                }
                else -> {
                    // Clean missing-media placeholder card positioned safely ABOVE bottom overlay scrim!
                    Column(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 86.dp, start = 28.dp, end = 28.dp)
                            .clip(RoundedCornerShape(20.dp))
                            .background(Color(0xD9161820))
                            .border(0.75.dp, Color.White.copy(alpha = 0.16f), RoundedCornerShape(20.dp))
                            .padding(horizontal = 24.dp, vertical = 20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.HideImage,
                            contentDescription = null,
                            tint = Color.White.copy(alpha = 0.6f),
                            modifier = Modifier.size(32.dp),
                        )
                        Text(
                            text = "Preview unavailable",
                            color = Color.White.copy(alpha = 0.94f),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        if (shortName.isNotBlank()) {
                            Text(
                                text = shortName,
                                color = Color.White.copy(alpha = 0.58f),
                                fontSize = 12.sp,
                                fontFamily = FontFamily.Monospace,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }

            "video" -> {
                Column(
                    modifier = Modifier
                        .clip(RoundedCornerShape(22.dp))
                        .background(Color(0xCC161820))
                        .border(0.75.dp, Color.White.copy(alpha = 0.16f), RoundedCornerShape(22.dp))
                        .clickable { onPlayVideo() }
                        .padding(horizontal = 28.dp, vertical = 22.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(58.dp)
                            .clip(CircleShape)
                            .background(p.toneWorking),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.PlayArrow, contentDescription = "Play HDR video", tint = Color.White, modifier = Modifier.size(34.dp))
                    }
                    Text("Play HDR video reel", color = Color.White, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                    if (shortName.isNotBlank()) {
                        Text(shortName, color = Color.White.copy(alpha = 0.6f), fontSize = 11.5.sp, fontFamily = FontFamily.Monospace, maxLines = 1)
                    }
                }
            }

            else -> {
                Column(
                    modifier = Modifier
                        .clip(RoundedCornerShape(22.dp))
                        .background(Color(0xCC161820))
                        .border(0.75.dp, Color.White.copy(alpha = 0.16f), RoundedCornerShape(22.dp))
                        .padding(horizontal = 28.dp, vertical = 22.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Rounded.Audiotrack, contentDescription = null, tint = p.toneWorking, modifier = Modifier.size(36.dp))
                    Text(shortName.ifBlank { "Audio clip" }, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
private fun FullscreenImageLightbox(
    bitmap: ImageBitmap,
    caption: String,
    onDismiss: () -> Unit,
) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offsetX by remember { mutableFloatStateOf(0f) }
    var offsetY by remember { mutableFloatStateOf(0f) }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black)
                .pointerInput(Unit) {
                    detectTransformGestures { _, pan, zoom, _ ->
                        val nextScale = (scale * zoom).coerceIn(1f, 4.5f)
                        scale = nextScale
                        if (nextScale <= 1.01f) {
                            offsetX = 0f
                            offsetY = 0f
                        } else {
                            offsetX += pan.x
                            offsetY += pan.y
                        }
                    }
                },
        ) {
            Image(
                bitmap = bitmap,
                contentDescription = caption,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        scaleX = scale
                        scaleY = scale
                        translationX = offsetX
                        translationY = offsetY
                    },
            )
            Row(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .padding(14.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = caption,
                    color = Color.White.copy(alpha = 0.9f),
                    fontSize = 13.sp,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(12.dp))
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(Color(0xEA222328))
                        .border(0.75.dp, Color.White.copy(alpha = 0.25f), CircleShape)
                        .clickable { onDismiss() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Close, contentDescription = "Close preview", tint = Color.White, modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FeedRepliesSheet(
    slideIndex: Int,
    post: FeedItemModel,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    onDismiss: () -> Unit,
) {
    val p = LocalMeniscus.current
    val slide = post.visualMedia.getOrNull(slideIndex)
    val scope = rememberCoroutineScope()
    var draft by remember { mutableStateOf("") }
    var attached by remember { mutableStateOf<List<UploadedAttachment>>(emptyList()) }
    var uploading by remember { mutableStateOf(false) }

    ModalBottomSheet(
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = if (p.isDark) Color(0xFF191A1E) else Color.White,
        dragHandle = null,
        scrimColor = Color.Black.copy(alpha = if (slide == null) 0.36f else 0.08f),
        contentColor = p.ink,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(if (post.visualMedia.isEmpty()) 0.72f else 0.60f)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.align(Alignment.CenterHorizontally).width(36.dp).height(4.dp).background(p.inkDim.copy(alpha = 0.45f), CircleShape))
            Box(Modifier.fillMaxWidth().height(38.dp), contentAlignment = Alignment.Center) {
                Text("Comments", color = p.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Box(Modifier.align(Alignment.CenterEnd).size(38.dp).clip(CircleShape).clickable(onClick = onDismiss),
                    contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.Close, "Close comments", tint = p.inkMuted,
                        modifier = Modifier.size(28.dp).background(p.surfaceElevated, CircleShape).padding(5.dp))
                }
            }
            Spacer(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (post.replies.isEmpty()) {
                    Column(Modifier.fillMaxWidth().padding(vertical = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(Icons.Rounded.ChatBubbleOutline, null, tint = p.inkDim, modifier = Modifier.size(32.dp))
                        Text("No comments yet", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        Text("Add a note, follow-up, or reference image below.", color = p.inkMuted,
                            fontSize = 13.sp, textAlign = TextAlign.Center)
                    }
                } else {
                    post.replies.forEach { r ->
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.surfaceElevated)
                                .padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(r.authorLabel, color = p.ink, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                                Text(r.timeAgo, color = p.inkMuted, fontSize = 11.sp)
                            }
                            if (r.text.isNotBlank()) {
                                ReflexMarkdownText(
                                    markdown = r.text,
                                    textColor = p.ink.copy(alpha = 0.92f),
                                    mutedColor = p.inkMuted,
                                    codeBg = p.surfaceCard,
                                    codeFg = p.ink,
                                    linkColor = p.toneWorking,
                                    fontSize = 13.5.sp,
                                    lineHeight = 19.sp,
                                )
                            }
                        }
                    }
                }
            }

            if (attached.isNotEmpty()) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    attached.forEachIndexed { idx, att ->
                        Box(modifier = Modifier.size(48.dp)) {
                            att.preview?.let { bmp ->
                                Image(
                                    bitmap = bmp,
                                    contentDescription = att.name,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)),
                                )
                            }
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .size(16.dp)
                                    .clip(CircleShape)
                                    .background(Color.Black.copy(alpha = 0.75f))
                                    .clickable { attached = attached.filterIndexed { i, _ -> i != idx } },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.Close, contentDescription = "Remove", tint = Color.White, modifier = Modifier.size(10.dp))
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Row(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp))
                    .background(p.surfaceElevated).border(1.dp, p.line, RoundedCornerShape(24.dp))
                    .padding(start = 14.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Box(Modifier.weight(1f)) {
                    if (draft.isEmpty()) {
                        val hint = if (slide == null) "Add a comment…" else
                            "Comment on ${slideIndex + 1}/${post.visualMedia.size} · ${slide.displayPath.ifBlank { slide.path.substringAfterLast('/') }}…"
                        Text(hint, color = p.inkMuted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    BasicTextField(value = draft, onValueChange = { draft = it }, maxLines = 4,
                        textStyle = TextStyle(color = p.ink, fontSize = 14.sp), cursorBrush = SolidColor(p.toneWorking),
                        modifier = Modifier.fillMaxWidth())
                }
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(CircleShape)
                        .background(p.surfaceElevated)
                        .clickable(enabled = !uploading) {
                            host.onPickImageForUpload { name, dataUrl, preview ->
                                uploading = true
                                scope.launch {
                                    val path = bridge.uploadImage(name, dataUrl)
                                    uploading = false
                                    if (path != null) attached = attached + UploadedAttachment(path, name, preview)
                                }
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (uploading) CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                    else Icon(Icons.Rounded.AddPhotoAlternate, contentDescription = "Attach image", tint = p.inkMuted, modifier = Modifier.size(19.dp))
                }
                val canSend = !uploading && (draft.isNotBlank() || attached.isNotEmpty())
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(if (canSend) p.toneWorking else p.surfaceElevated)
                        .clickable(enabled = canSend) {
                            bridge.replyFeed(post.id, draft, images = attached.map { it.path },
                                mediaPath = slide?.path, mediaDisplayPath = slide?.displayPath,
                                mediaIndex = slide?.let { slideIndex + 1 }, mediaCount = slide?.let { post.visualMedia.size })
                            draft = ""
                            attached = emptyList()
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ArrowUpward,
                        contentDescription = "Send",
                        tint = if (canSend) Color.White else p.inkDim,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}
