package dev.reflex.phone

import android.Manifest.permission.CAMERA
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.*
import android.view.ViewGroup.LayoutParams.*
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.*
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import com.google.zxing.PlanarYUVLuminanceSource
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class ScanActivity : ComponentActivity() {
    private val mirror by lazy { intent.getBooleanExtra("mirror", false) }
    private val analysis = Executors.newSingleThreadExecutor()
    private val found = AtomicBoolean(false)
    private lateinit var preview: PreviewView
    private lateinit var status: TextView
    private lateinit var settings: TextView
    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) openCamera() else {
            status.text = if (mirror) "Allow camera access in Settings or go back and choose Share with PIN."
                else "Camera access is off. Allow it in Settings, or go back to open a QR image."
            settings.visibility = View.VISIBLE
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        preview = PreviewView(this).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE }
        val size = minOf(resources.displayMetrics.widthPixels-dp(48),dp(420))
        val frame = FrameLayout(this).apply {
            background = shape(panel,26)
            clipToOutline = true
            addView(preview, MATCH_PARENT, MATCH_PARENT)
            addView(Finder(context),MATCH_PARENT,MATCH_PARENT)
        }
        status = label("Point your camera at the QR code in Desktops on your Mac.",16,muted).apply { gravity = Gravity.CENTER }
        settings = action("Camera settings",true) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:$packageName")))
        }.apply { visibility = View.GONE }
        val view = column().apply {
            pad(24)
            gravity = Gravity.CENTER
            item(label(if (mirror) "Scan viewer QR" else "Scan pairing code",26,ink,true).apply { gravity = Gravity.CENTER })
            item(frame,28,size,size)
            item(status,24)
            item(settings,24)
            item(action("Cancel") { finish() },16)
        }
        edge(ScrollView(this).apply { isFillViewport = true; addView(view) })
        if (checkSelfPermission(CAMERA) != PERMISSION_GRANTED) permission.launch(CAMERA)
        else openCamera()
    }

    override fun onResume() {
        super.onResume()
        if (settings.visibility == View.VISIBLE && checkSelfPermission(CAMERA) == PERMISSION_GRANTED) {
            settings.visibility = View.GONE
            openCamera()
        }
    }

    private fun openCamera() {
        status.text = if (mirror)
            "Open Desktops → Android on your paired Mac and scan the code on your own screen."
        else "Keep the whole code inside the frame."
        val provider = ProcessCameraProvider.getInstance(this)
        provider.addListener({
            if (isFinishing || isDestroyed) return@addListener
            try {
                val cameras = provider.get()
                val selector = if (cameras.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA))
                    CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA
                val live = Preview.Builder().build().apply { setSurfaceProvider(preview.surfaceProvider) }
                val frames = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                frames.setAnalyzer(analysis) { frame ->
                    try {
                        val plane = frame.planes[0]
                        val data = ByteArray(plane.buffer.remaining())
                        plane.buffer.get(data)
                        val src = PlanarYUVLuminanceSource(data,plane.rowStride,frame.height,0,0,frame.width,frame.height,false)
                        val value = Pairing.decode(src)
                        if (value != null && found.compareAndSet(false,true)) runOnUiThread {
                            if (!isDestroyed && !isFinishing) {
                                setResult(RESULT_OK, Intent().putExtra("link",value))
                                finish()
                            }
                        }
                    } finally { frame.close() }
                }
                val camera = cameras.bindToLifecycle(this,selector,live,frames)
                preview.setOnTouchListener { _, e ->
                    if (e.action == MotionEvent.ACTION_UP) {
                        val point = preview.meteringPointFactory.createPoint(e.x,e.y)
                        camera.cameraControl.startFocusAndMetering(FocusMeteringAction.Builder(point).build())
                        preview.performClick()
                    }
                    true
                }
            } catch (_: Exception) {
                status.text = if (mirror) "Camera unavailable. Go back and choose Share with PIN."
                    else "Camera unavailable. Go back and open a QR image or paste a link."
            }
        }, mainExecutor)
    }

    override fun onDestroy() { super.onDestroy(); analysis.shutdown() }
}
