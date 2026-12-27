package dev.reflex.phone

import android.app.*
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.*
import android.graphics.drawable.*
import android.view.*
import android.view.ViewGroup.LayoutParams.*
import android.widget.*
import kotlin.math.roundToInt

internal val ink = Color.rgb(245, 246, 250)
internal val muted = Color.rgb(167, 171, 184)
internal val bg = Color.rgb(11, 11, 14)
internal val panel = Color.rgb(26, 27, 33)
internal val tint = Color.rgb(172, 193, 255)
internal val accent = Color.rgb(157, 182, 255)
internal fun Context.dp(v: Int) = (resources.displayMetrics.density * v).roundToInt()
internal fun Context.shape(color: Int, radius: Int) = GradientDrawable().apply {
    cornerRadius = dp(radius).toFloat()
    setColor(color)
}
internal fun Context.label(value: String, size: Int, color: Int = ink, bold: Boolean = false) =
    TextView(this).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        includeFontPadding = false
        setLineSpacing(dp(2).toFloat(), 1f)
    }
internal fun View.pad(x: Int, y: Int = x) = setPadding(context.dp(x),context.dp(y),context.dp(x),context.dp(y))
internal fun Context.action(value: String, primary: Boolean = false, small: Boolean = false,
                            danger: Boolean = false, click: () -> Unit): TextView {
    val fill = if (danger) 0xff44242a.toInt() else if (primary) accent else 0xff25262e.toInt()
    return label(value, if (small) 14 else 16,
        if (danger) 0xffffa4ab.toInt() else if (primary) bg else ink, true).apply {
        gravity = Gravity.CENTER
        minHeight = dp(if (small) 40 else 54)
        pad(if (small) 16 else 20, 9)
        background = RippleDrawable(ColorStateList.valueOf(0x40ffffff), shape(fill, if (small) 22 else 17), null)
        isFocusable = true
        setOnClickListener { click() }
        accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = Button::class.java.name
            }
        }
    }
}
internal fun Context.column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
internal fun LinearLayout.item(child: View, top: Int = 0, width: Int = MATCH_PARENT, height: Int = WRAP_CONTENT) {
    addView(child, LinearLayout.LayoutParams(width, height).apply { topMargin = context.dp(top) })
}

// A gesture handle overlays content. System buttons own a tappable region.
// Preserve the IME and cutout even when they overlap either type of bar.
internal object WorkspaceInsets {
    fun bottom(navigation: Int, tappable: Int, obstruction: Int): Int =
        maxOf(obstruction, if (tappable > 0) navigation else 0)
}

internal fun Activity.edge(root: View, behindGestureBar: Boolean = false) {
    window.setDecorFitsSystemWindows(false)
    window.setBackgroundDrawable(ColorDrawable(bg))
    window.isNavigationBarContrastEnforced = false
    if (behindGestureBar) window.navigationBarColor = Color.TRANSPARENT
    root.setBackgroundColor(bg)
    root.setOnApplyWindowInsetsListener { view, insets ->
        val obstacles = WindowInsets.Type.displayCutout() or WindowInsets.Type.ime() or WindowInsets.Type.captionBar()
        val i = insets.getInsets(WindowInsets.Type.systemBars() or obstacles)
        val bottom = if (behindGestureBar) WorkspaceInsets.bottom(
            navigation = insets.getInsets(WindowInsets.Type.navigationBars()).bottom,
            tappable = insets.getInsets(WindowInsets.Type.tappableElement()).bottom,
            obstruction = insets.getInsets(obstacles).bottom,
        ) else i.bottom
        view.setPadding(i.left, i.top, i.right, bottom)
        WindowInsets.CONSUMED
    }
    setContentView(root)
    window.insetsController?.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
}
internal fun Activity.sheet(title: String, detail: String, body: LinearLayout.(Dialog) -> Unit) {
    val dialog = Dialog(this)
    dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
    val content = column().apply {
        pad(24)
        gravity = Gravity.CENTER_HORIZONTAL
        item(View(context).apply { background = shape(0xff575860.toInt(), 3) }, 0, dp(38), dp(4))
        item(label(title, 24, ink, true), 24)
        item(label(detail, 15, muted).apply { setLineSpacing(dp(5).toFloat(),1f) }, 10)
        body(dialog)
    }
    dialog.setContentView(ScrollView(this).apply { addView(content) })
    dialog.window!!.apply {
        setBackgroundDrawable(shape(panel, 28).apply {
            val r = dp(28).toFloat()
            cornerRadii = floatArrayOf(r,r,r,r,0f,0f,0f,0f)
        })
        setGravity(Gravity.BOTTOM)
        setDimAmount(.65f)
        setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
    }
    dialog.setCanceledOnTouchOutside(true)
    dialog.show()
    dialog.window?.setLayout(minOf(resources.displayMetrics.widthPixels,dp(520)), WRAP_CONTENT)
}

/** Scanner brackets, shared by the pairing illustration and the live preview. */
internal class Finder(c: Context, private val art: Boolean = false) : View(c) {
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG)
    override fun onDraw(canvas: Canvas) {
        val x = width / 2f
        val y = height / 2f
        val s = minOf(x,y)
        if (art) {
            pen.shader = RadialGradient(x,y,s,0x403f6df6,0,Shader.TileMode.CLAMP)
            pen.style = Paint.Style.FILL
            canvas.drawCircle(x,y,s,pen)
            pen.shader = null
            pen.style = Paint.Style.STROKE
            pen.strokeWidth = 1.5f
            for (k in 0..2) {
                pen.color = (0x403364ed - k * 0x10000000)
                canvas.drawCircle(x,y,s*(.64f+.16f*k),pen)
            }
        }
        val d = if (art) s*.46f else s*.81f
        pen.style = Paint.Style.STROKE
        pen.color = if (art) accent else Color.WHITE
        pen.strokeWidth = context.dp(3).toFloat()
        pen.strokeCap = Paint.Cap.ROUND
        val r = d*.18f
        val bracket = Path().apply {
            moveTo(x-d,y-d+2*r)
            lineTo(x-d,y-d+r)
            quadTo(x-d,y-d,x-d+r,y-d)
            lineTo(x-d+2*r,y-d)
        }
        canvas.save()
        repeat(4) { canvas.drawPath(bracket,pen); canvas.rotate(90f,x,y) }
        canvas.restore()
    }
}
