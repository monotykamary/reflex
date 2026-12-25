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
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.VerticalAlignTop
import androidx.compose.material.icons.rounded.OpenInFull
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.draw.shadow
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
        "decision", "ask", "question" -> p.toneBlocked.copy(alpha = 0.16f) to p.toneWorking.copy(alpha = 0.10f)
        "blocker" -> p.toneDanger.copy(alpha = 0.17f) to p.toneBlocked.copy(alpha = 0.10f)
        "artifact", "review" -> p.toneRoute.copy(alpha = 0.16f) to p.toneWorking.copy(alpha = 0.10f)
        "handoff" -> p.toneDone.copy(alpha = 0.15f) to p.toneWorking.copy(alpha = 0.10f)
        else -> p.toneWorking.copy(alpha = 0.14f) to p.toneRoute.copy(alpha = 0.11f)
    }
    return this
        .background(base)
        .drawBehind {
            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(c1, Color.Transparent),
                    center = Offset(size.width * 0.18f, size.height * 0.18f),
                    radius = Offset(size.width, size.height).getDistance() * 0.82f * 0.54f,
                ),
            )
            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(c2, Color.Transparent),
                    center = Offset(size.width * 0.86f, size.height * 0.78f),
                    radius = Offset(size.width, size.height).getDistance() * 0.82f * 0.52f,
                ),
            )
        }
}

@Composable
private fun FeedNotice(label: String, action: () -> Unit) {
    Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
        maxLines = 1, modifier = Modifier.clip(CircleShape).background(Color(0xFF1765CE))
            .clickable(onClick = action).padding(horizontal = 10.dp, vertical = 8.dp))
}

internal data class FeedReading(
    val posts: List<FeedItemModel>,
    val arrivals: Set<String> = emptySet(),
) {
    fun refresh(snapshot: List<FeedItemModel>, page: Int): FeedReading {
        val pending = snapshot.associateBy { it.id }.toMutableMap()
        val retained = posts.mapNotNull { pending.remove(it.id) }
        val (fresh, history) = pending.values.partition { it.priority }
        val reading = posts.getOrNull(page)
        val notify = page > 0 && retained.any { it.id == reading?.id }
        val unseen = snapshot.filter { it.priority }.map { it.id }.toSet()
        val added = if (notify) fresh.map { it.id } else emptyList()
        return FeedReading(fresh + retained + history, (arrivals + added).intersect(unseen))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FeedScreen(
    snapshot: List<FeedItemModel>,
    prompts: List<PeekQuestion>,
    onBack: () -> Unit,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    onOpenAgentTerminal: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    val scope = rememberCoroutineScope()
    var hudHidden by remember { mutableStateOf(false) }
    var muted by remember { mutableStateOf(true) }
    var repliesSheetPostId by remember { mutableStateOf<String?>(null) }
    var lightboxMedia by remember { mutableStateOf<Pair<ImageBitmap, String>?>(null) }

    val slideIndexByPost = remember { mutableStateMapOf<String, Int>() }

    var reading by remember { mutableStateOf(FeedReading(snapshot)) }
    var showPrompts by remember { mutableStateOf(false) }
    val items = reading.posts
    val pagerState = rememberPagerState(pageCount = { reading.posts.size })
    LaunchedEffect(snapshot, pagerState.isScrollInProgress) {
        if (pagerState.isScrollInProgress) return@LaunchedEffect
        val page = pagerState.currentPage
        val anchor = reading.posts.getOrNull(page)?.id
        val next = reading.refresh(snapshot, page)
        val target = next.posts.indexOfFirst { it.id == anchor }
        reading = next
        if (target >= 0 && target != page) pagerState.requestScrollToPage(target)
    }
    val currentPost = items.getOrNull(pagerState.currentPage)

    LaunchedEffect(currentPost?.id) {
        currentPost?.let { post ->
            val remaining = if (pagerState.currentPage == 0) emptySet() else reading.arrivals - post.id
            if (remaining != reading.arrivals) reading = reading.copy(arrivals = remaining)
            if (post.unread) bridge.markFeedRead(post.id)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(if (currentPost?.visualMedia?.isNotEmpty() == true) Color(0xFF08090C) else p.canvasBg)
            .clipToBounds(),
    ) {
        if (items.isEmpty()) {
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
                    text = "No feed updates yet",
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
            }
        } else {
            VerticalPager(
                state = pagerState,
                key = { items[it].id },
                modifier = Modifier.fillMaxSize(),
            ) { pageIdx ->
                val post = items.getOrNull(pageIdx) ?: return@VerticalPager
                ReelSlidePage(
                    post = post,
                    bridge = bridge,
                    host = host,
                    hudHidden = hudHidden || repliesSheetPostId == post.id,
                    preview = repliesSheetPostId == post.id,
                    muted = muted,
                    onToggleMute = { muted = !muted },
                    onSlideIndexChanged = { idx -> slideIndexByPost[post.id] = idx },
                    active = pagerState.currentPage == pageIdx,
                    onOpenLightbox = { bmp, caption -> lightboxMedia = bmp to caption },
                    onOpenAuthor = {
                        bridge.openFeedAuthor(post.id) { pane -> onOpenAgentTerminal(pane) }
                    },
                    onOpenReplies = { repliesSheetPostId = post.id },
                    onDismissReplies = { repliesSheetPostId = null },
                )
            }
        }

        // Leave the preview unobstructed while the comments sheet is up.
        if (repliesSheetPostId != null && currentPost?.id == repliesSheetPostId) return@Box

        // Story segments track media within the current post.
        val cinemaChrome = currentPost?.let { it.visualMedia.getOrNull(slideIndexByPost[it.id] ?: 0)?.kind in listOf("image", "video") } == true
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

            val control = Modifier.clip(CircleShape).background(topGlassFill).border(1.dp, topGlassRim, CircleShape)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!hudHidden) {
                    Box(Modifier.size(36.dp).then(control).clickable(onClick = onBack), contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back", tint = topInk, modifier = Modifier.size(18.dp))
                    }
                }
                Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (!hudHidden && prompts.isNotEmpty()) {
                        FeedNotice("Needs you · ${prompts.size}") { showPrompts = true }
                    }
                    if (!hudHidden && reading.arrivals.isNotEmpty()) {
                        val count = reading.arrivals.size
                        FeedNotice(if (count == 1) "↑ New post" else "↑ $count new posts") {
                            scope.launch { pagerState.animateScrollToPage(0) }
                        }
                    }
                }
                if (!hudHidden && items.size > 1) {
                    Row(Modifier.height(36.dp).then(control)
                        .clickable(enabled = pagerState.currentPage > 0, onClickLabel = "Scroll to top") {
                            scope.launch { pagerState.animateScrollToPage(0) }
                        }.padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        if (pagerState.currentPage > 0) {
                            Icon(Icons.Rounded.VerticalAlignTop, null, tint = topInk, modifier = Modifier.size(16.dp))
                        }
                        Text("${pagerState.currentPage + 1}/${items.size}", color = topInk, fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold)
                    }
                }
                if (items.isNotEmpty()) {
                    Box(Modifier.size(36.dp).then(control).clickable { hudHidden = !hudHidden },
                        contentAlignment = Alignment.Center) {
                        Icon(if (hudHidden) Icons.Rounded.Visibility else Icons.Rounded.VisibilityOff,
                            if (hudHidden) "Show HUD" else "Hide HUD", tint = topInk, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }

    LaunchedEffect(prompts.isEmpty()) { if (prompts.isEmpty()) showPrompts = false }
    if (showPrompts && prompts.isNotEmpty()) {
        ModalBottomSheet(onDismissRequest = { showPrompts = false }, containerColor = p.surfaceCard) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                prompts.forEach { q ->
                    androidx.compose.runtime.key(q.id) {
                        NeedsInputCard(
                            question = q,
                            harness = q.agent.substringBefore(" · ").trim(),
                            onPickOption = { bridge.answerPrompt(q.id, q.pane, it.key) },
                            onOpenTerminal = {
                                showPrompts = false
                                if (q.pane.isNotBlank()) onOpenAgentTerminal(q.pane)
                            },
                            onDismiss = { bridge.dismissPrompt(q.id) },
                        )
                    }
                }
            }
        }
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
    active: Boolean,
    onOpenLightbox: (ImageBitmap, String) -> Unit,
    onOpenAuthor: () -> Unit,
    onOpenReplies: () -> Unit,
    onDismissReplies: () -> Unit,
) {
    val p = LocalMeniscus.current
    val scope = rememberCoroutineScope()
    val visuals = post.visualMedia
    val hasVisuals = visuals.isNotEmpty()

    val carouselState = rememberPagerState(pageCount = { visuals.size.coerceAtLeast(1) })
    val activeSlide = visuals.getOrNull(carouselState.currentPage)
    val cinemaMode = activeSlide?.kind == "image" || activeSlide?.kind == "video"
    val playback = if (active && activeSlide != null && activeSlide.kind in listOf("video", "audio")) {
        rememberReelPlayback(
            origin = host.pairedOrigin,
            media = activeSlide,
            muted = muted,
            onEnded = {
                if (visuals.size > 1 && !preview && !carouselState.isScrollInProgress) {
                    scope.launch { carouselState.animateScrollToPage((carouselState.currentPage + 1) % visuals.size) }
                }
            },
            loop = visuals.size == 1 || preview,
        )
    } else null
    val onPlayVideo = { playback?.fullscreen = true }
    val loadedBitmaps = remember(post.id) { mutableStateMapOf<String, ImageBitmap>() }

    var expandedCaption by remember(post.id) { mutableStateOf(false) }
    val reply = remember(post.id) { FeedDraft() }
    val attachImage: () -> Unit = {
        host.onPickImageForUpload { name, dataUrl, preview ->
            reply.uploading = true
            scope.launch {
                try {
                    bridge.uploadImage(name, dataUrl)?.let { path ->
                        reply.images += UploadedAttachment(path, name, preview)
                    }
                } finally {
                    reply.uploading = false
                }
            }
        }
    }

    if (preview) {
        FeedRepliesSheet(
            post = post,
            slideIndex = carouselState.currentPage,
            bridge = bridge,
            reply = reply,
            attachImage = attachImage,
            onDismiss = onDismissReplies,
        )
    }

    LaunchedEffect(carouselState.currentPage, post.id) {
        onSlideIndexChanged(carouselState.currentPage)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .then(
                if (cinemaMode) Modifier.background(Color(0xFF08090C))
                else Modifier.reelAdaptiveBackdrop(post.kind, p),
            ),
    ) {
        if (hasVisuals) {
            val shrink by androidx.compose.animation.core.animateFloatAsState(
                if (preview) 1f else 0f,
                animationSpec = androidx.compose.animation.core.tween(340),
                label = "Comment media preview",
            )
            val frame = RoundedCornerShape(16.dp * shrink)
            HorizontalPager(
                state = carouselState,
                modifier = Modifier.align(Alignment.TopCenter)
                    .fillMaxWidth(1f - 0.42f * shrink)
                    .fillMaxHeight(1f - 0.65f * shrink)
                    .padding(top = 12.dp * shrink, bottom = 4.dp * shrink)
                    .shadow(12.dp * shrink, frame)
                    .clip(frame)
                    .border(1.dp, Color.White.copy(alpha = 0.14f * shrink), frame),
            ) { slideIdx ->
                val slide = visuals[slideIdx]
                ReelVisualSlide(
                    slide = slide,
                    postTitle = post.title,
                    bridge = bridge,
                    onBitmapLoaded = { bmp -> loadedBitmaps[slide.path] = bmp },
                    playback = playback.takeIf { slideIdx == carouselState.currentPage },
                    muted = muted,
                    preview = preview,
                    onToggleMute = onToggleMute,
                    onOpenLightbox = { bmp ->
                        onOpenLightbox(bmp, slide.displayPath.ifBlank { slide.path.substringAfterLast('/') })
                    },
                )
            }
        }

        // Both formats share the bottom-aligned author, caption, choices and composer.
        if (!preview) {
            AnimatedVisibility(
                visible = !hudHidden,
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(top = 64.dp)
                    .fillMaxWidth(),
            ) {
                ReelBottomChrome(
                    post = post,
                    hasVisuals = hasVisuals,
                    cinemaMode = cinemaMode,
                    visuals = visuals,
                    activeSlide = activeSlide,
                    slideIndex = carouselState.currentPage,
                    loadedBitmaps = loadedBitmaps,
                    expandedCaption = expandedCaption,
                    onToggleExpandedCaption = { expandedCaption = !expandedCaption },
                    reply = reply,
                    muted = muted,
                    onToggleMute = onToggleMute,
                    bridge = bridge,
                    attachImage = attachImage,
                    onPlayVideo = onPlayVideo,
                    onOpenLightbox = onOpenLightbox,
                    onOpenAuthor = onOpenAuthor,
                    onOpenReplies = onOpenReplies,
                )
            }
        }
    }
}

private class FeedDraft {
    var text by mutableStateOf("")
    var images by mutableStateOf<List<UploadedAttachment>>(emptyList())
    var uploading by mutableStateOf(false)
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
    reply: FeedDraft,
    muted: Boolean,
    onToggleMute: () -> Unit,
    bridge: ReflexCoreBridge,
    attachImage: () -> Unit,
    onPlayVideo: () -> Unit,
    onOpenLightbox: (ImageBitmap, String) -> Unit,
    onOpenAuthor: () -> Unit,
    onOpenReplies: () -> Unit,
) {
    val p = LocalMeniscus.current
    val replyDraft = reply.text
    val attachedImages = reply.images
    val uploadingImage = reply.uploading
    val fgInk = if (cinemaMode) Color.White else p.ink
    val fgMuted = if (cinemaMode) Color.White.copy(alpha = 0.72f) else p.inkMuted
    val codeBg = if (cinemaMode) Color.White.copy(alpha = 0.14f) else p.surfaceElevated
    val codeFg = if (cinemaMode) Color(0xFFE6ECFF) else p.ink
    val kindTone = if (post.kind == "update") p.inkMuted else feedKindTone(post.kind, p)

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
            .padding(start = 16.dp, end = 16.dp, top = if (cinemaMode) 28.dp else 10.dp, bottom = 12.dp)
            .imePadding(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Row holding Bottom-Left Copy/Options AND Bottom-Right Floating Vertical Action Rail
        Row(
            modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = profileText("@${post.author}", cinemaMode || p.isDark),
                        color = fgInk,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Box(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(kindTone.copy(alpha = if (cinemaMode) 0.28f else 0.09f))
                            .border(0.6.dp, kindTone.copy(alpha = if (cinemaMode) 0.55f else 0.20f), CircleShape)
                            .padding(horizontal = 7.dp, vertical = 1.dp),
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
                        Text(post.timestamp.removeSuffix(" ago"), color = fgMuted, fontSize = 11.5.sp, maxLines = 1)
                    }
                }

                val subMeta = listOfNotNull(
                    post.project.takeIf { it.isNotBlank() },
                    post.machineName,
                ).joinToString(" · ")
                if (subMeta.isNotBlank()) {
                    Text(subMeta, color = fgMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }

                val fullCopy = !hasVisuals || expandedCaption
                if (post.title.isNotBlank()) {
                    Text(
                        text = post.title,
                        color = fgInk,
                        fontSize = 13.sp,
                        lineHeight = 18.7.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = if (fullCopy) Int.MAX_VALUE else 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (post.summary.isNotBlank()) {
                    ReflexMarkdownText(
                        markdown = post.summary,
                        textColor = fgInk.copy(alpha = 0.90f),
                        mutedColor = fgMuted,
                        codeBg = codeBg,
                        codeFg = codeFg,
                        linkColor = if (cinemaMode) Color(0xFF8AB4FF) else p.toneWorking,
                        fontSize = 13.sp,
                        lineHeight = 19.25.sp,
                        compact = !fullCopy,
                        maxCompactLines = 4,
                    )
                    if (hasVisuals && (post.summary.length > 90 || '\n' in post.summary)) {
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
                                    .height(24.dp)
                                    .clip(CircleShape)
                                    .background(chipBg)
                                    .border(0.6.dp, chipRim, CircleShape)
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
                                    fontFamily = FontFamily.Monospace,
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
                                    .height(24.dp)
                                    .clip(CircleShape)
                                    .background(chipBg)
                                    .border(0.6.dp, chipRim, CircleShape)
                                    .padding(horizontal = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(Icons.Rounded.Description, contentDescription = null, tint = fgMuted, modifier = Modifier.size(13.dp))
                                Text(
                                    text = doc.displayPath.ifBlank { doc.path.substringAfterLast('/') },
                                    color = fgInk,
                                    fontSize = 11.sp,
                                    fontFamily = FontFamily.Monospace,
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
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val railFill = if (cinemaMode) Color(0x99181A22) else p.surfaceCard.copy(alpha = 0.94f)
                val railRim = if (cinemaMode) Color.White.copy(alpha = 0.22f) else p.line

                if (activeSlide != null && (activeSlide.kind == "image" || activeSlide.kind == "video" || activeSlide.kind == "audio")) {
                    Column(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(railFill)
                            .border(0.75.dp, railRim, CircleShape)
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
                                    .background(if (muted) Color.Transparent else p.toneWorking)
                                    .clickable { onToggleMute() },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    imageVector = if (muted) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
                                    contentDescription = if (muted) "Unmute" else "Mute",
                                    tint = if (muted) fgInk else Color.White,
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
                    Box(modifier = Modifier.size(35.dp)) {
                        Box(
                            modifier = Modifier
                                .size(35.dp)
                                .clip(CircleShape)
                                .background(railFill)
                                .border(1.dp, railRim, CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            HarnessLogoTile(harness = post.authorKind.ifBlank { post.author }, size = 22.dp, cornerRadius = 11.dp)
                        }
                        Box(
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .size(15.dp)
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
                    Box(modifier = Modifier.size(35.dp)) {
                        Box(
                            modifier = Modifier
                                .size(35.dp)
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
                                .size(15.dp)
                                .clip(CircleShape)
                                .background(Color.Black.copy(alpha = 0.75f))
                                .clickable { reply.images = attachedImages.filterIndexed { i, _ -> i != idx } },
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
            if (uploadingImage || (replyDraft.isBlank() && attachedImages.isEmpty())) return
            bridge.replyFeed(
                id = post.id,
                text = replyDraft,
                images = attachedImages.map { it.path },
                mediaPath = activeSlide?.path,
                mediaDisplayPath = activeSlide?.displayPath,
                mediaIndex = if (activeSlide != null) slideIndex + 1 else null,
                mediaCount = if (activeSlide != null) visuals.size else null,
            )
            reply.text = ""
            reply.images = emptyList()
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(44.dp)
                .clip(CircleShape)
                .background(pillFill)
                .border(0.75.dp, pillRim, CircleShape)
                .padding(start = 6.dp, end = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .clickable(enabled = !uploadingImage, onClick = attachImage),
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
                    onValueChange = { reply.text = it },
                    singleLine = true,
                    textStyle = TextStyle(color = fgInk, fontSize = 13.5.sp),
                    cursorBrush = SolidColor(p.toneWorking),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { submitInlineReply() }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            val canSend = !uploadingImage && (replyDraft.isNotBlank() || attachedImages.isNotEmpty())
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .background(p.toneWorking)
                    .clickable(enabled = canSend) { submitInlineReply() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.ArrowUpward,
                    contentDescription = "Send reply",
                    tint = Color.White,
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
    playback: ReelPlayback?,
    muted: Boolean,
    preview: Boolean,
    onToggleMute: () -> Unit,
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

            "video", "audio" -> if (playback != null) {
                ReelPlayerSurface(playback, slide, muted, preview, onToggleMute)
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
    reply: FeedDraft,
    post: FeedItemModel,
    bridge: ReflexCoreBridge,
    attachImage: () -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalMeniscus.current
    val slide = post.visualMedia.getOrNull(slideIndex)
    val draft = reply.text
    val attached = reply.images
    val uploading = reply.uploading

    ModalBottomSheet(
        sheetMaxWidth = androidx.compose.ui.unit.Dp.Unspecified,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = p.surfaceCard,
        dragHandle = null,
        scrimColor = Color.Black.copy(alpha = if (slide == null) 0.12f else 0.08f),
        contentColor = p.ink,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(if (post.visualMedia.isEmpty()) 0.74f else 0.63f)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.align(Alignment.CenterHorizontally).width(36.dp).height(4.dp).background(p.inkDim.copy(alpha = 0.45f), CircleShape))
            Box(Modifier.fillMaxWidth().height(38.dp), contentAlignment = Alignment.Center) {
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
                verticalArrangement = Arrangement.spacedBy(8.dp, if (post.replies.isEmpty()) Alignment.CenterVertically else Alignment.Top),
            ) {
                if (post.replies.isEmpty()) {
                    Column(Modifier.fillMaxWidth().padding(vertical = 42.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("No comments yet", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        Text("Add a follow-up note or attach an image below.", color = p.inkMuted,
                            fontSize = 13.sp, textAlign = TextAlign.Center)
                    }
                } else {
                    post.replies.forEach { r ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            val user = r.author == "user"
                            val tint = if (user) p.toneWorking else p.inkMuted
                            Box(Modifier.size(32.dp).background(tint.copy(alpha = 0.16f), CircleShape),
                                contentAlignment = Alignment.Center) {
                                Text(if (user) "Y" else r.authorLabel.take(1).uppercase(),
                                    color = tint, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                            }
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(profileText(r.authorLabel, p.isDark), color = p.ink, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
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
                                r.images.forEach { path ->
                                    var bitmap by remember(path, post.machineName) { mutableStateOf<ImageBitmap?>(null) }
                                    LaunchedEffect(path, post.machineName) {
                                        bitmap = bridge.loadMediaBitmap(path, post.machineName)
                                    }
                                    bitmap?.let {
                                        Image(bitmap = it, contentDescription = "Comment attachment",
                                            modifier = Modifier.heightIn(max = 160.dp).clip(RoundedCornerShape(10.dp)))
                                    }
                                }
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
                                    .clickable { reply.images = attached.filterIndexed { i, _ -> i != idx } },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.Close, contentDescription = "Remove", tint = Color.White, modifier = Modifier.size(10.dp))
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.size(30.dp).background(p.toneWorking.copy(alpha = 0.18f), CircleShape),
                    contentAlignment = Alignment.Center) {
                    Text("Y", color = p.toneWorking, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
                Row(
                    modifier = Modifier.weight(1f).clip(CircleShape)
                        .background(p.surfaceElevated).border(1.dp, p.line, CircleShape)
                        .padding(start = 14.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Box(Modifier.weight(1f)) {
                        if (draft.isEmpty()) {
                            val hint = if (slide == null) "Add a comment for ${post.author}…" else
                                "Comment on ${slideIndex + 1}/${post.visualMedia.size} · ${slide.displayPath.ifBlank { slide.path.substringAfterLast('/') }}…"
                            Text(hint, color = p.inkMuted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        BasicTextField(value = draft, onValueChange = { reply.text = it }, maxLines = 4,
                            textStyle = TextStyle(color = p.ink, fontSize = 14.sp), cursorBrush = SolidColor(p.toneWorking),
                            modifier = Modifier.fillMaxWidth())
                    }
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(p.surfaceElevated)
                            .clickable(enabled = !uploading, onClick = attachImage),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (uploading) CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                        else Icon(Icons.Rounded.Image, contentDescription = "Attach image", tint = p.inkMuted, modifier = Modifier.size(19.dp))
                    }
                    val canSend = !uploading && (draft.isNotBlank() || attached.isNotEmpty())
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(p.toneWorking)
                            .clickable(enabled = canSend) {
                                bridge.replyFeed(post.id, draft, images = attached.map { it.path },
                                    mediaPath = slide?.path, mediaDisplayPath = slide?.displayPath,
                                    mediaIndex = slide?.let { slideIndex + 1 }, mediaCount = slide?.let { post.visualMedia.size })
                                reply.text = ""
                                reply.images = emptyList()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.ArrowUpward,
                            contentDescription = "Send",
                            tint = Color.White,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
        }
    }
}
