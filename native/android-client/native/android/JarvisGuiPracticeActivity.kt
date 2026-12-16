package dev.jarvis.os

import android.app.Activity
import android.os.Bundle
import android.os.Build
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.util.Base64
import android.view.MotionEvent
import android.view.View
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlin.math.min

/** A disposable two-step note task. Its foreground receiver can only press its own button. */
class JarvisGuiPracticeActivity : Activity() {
    private var session = UUID.randomUUID().toString()
    private var revision = 0
    private var stage = "notes"
    private lateinit var screen: PracticeScreen
    private val buttonBounds = Rect(40, 245, 440, 343)
    private val action = "dev.jarvis.os.GUI_PRACTICE"
    private fun active() = hasWindowFocus() && !isFinishing && !isDestroyed
    private fun press(x: Int, y: Int): Boolean {
        if (!active() || stage == "pinned" || !buttonBounds.contains(x,y)) return false
        stage = if (stage == "notes") "opened" else "pinned"
        revision++
        screen.invalidate()
        return true
    }
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            if (!isOrderedBroadcast || !active() || intent.action != action) return
            when (intent.getStringExtra("operation")) {
                "observe" -> Unit
                "click" -> {
                    if (session != intent.getStringExtra("session") || revision != intent.getIntExtra("revision",-1)) return
                    val x = intent.getIntExtra("x",-1)
                    val y = intent.getIntExtra("y",-1)
                    if (x !in 0..1000 || y !in 0..1000 || !press(x*479/1000,y*599/1000)) return
                }
                else -> return
            }
            val bitmap = Bitmap.createBitmap(480,600,Bitmap.Config.ARGB_8888)
            screen.paintScene(Canvas(bitmap))
            val bytes = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG,100,bytes)
            bitmap.recycle()
            val state = JSONObject().put("session",session).put("revision",revision).put("stage",stage)
                .put("png",Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP))
            resultCode = 1
            resultData = Base64.encodeToString(state.toString().toByteArray(Charsets.UTF_8),Base64.NO_WRAP)
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "JARVIS Android practice"
        screen = PracticeScreen(this)
        setContentView(screen)
    }
    override fun onResume() {
        super.onResume()
        session = UUID.randomUUID().toString()
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(receiver,IntentFilter(action),"android.permission.DUMP",null,Context.RECEIVER_EXPORTED)
        else {
            @Suppress("DEPRECATION")
            registerReceiver(receiver,IntentFilter(action),"android.permission.DUMP",null)
        }
    }
    override fun onPause() { unregisterReceiver(receiver); super.onPause() }
    private inner class PracticeScreen(context: Context): View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val target = RectF()
        fun paintScene(c: Canvas) {
            c.drawColor(0xff11171b.toInt())
            paint.color = 0xfff3f7f7.toInt()
            paint.textSize = 32f
            c.drawText(if (stage == "notes") "Notes" else "Release checklist",40f,100f,paint)
            paint.textSize = 22f
            c.drawText(if (stage == "notes") "Choose a note" else "Status: "+(if(stage=="pinned") "Pinned" else "Unpinned"),40f,175f,paint)
            if (stage == "pinned") return
            paint.color = 0xff256652.toInt()
            c.drawRoundRect(RectF(buttonBounds),14f,14f,paint)
            paint.color = 0xffffffff.toInt()
            paint.textSize = 26f
            c.drawText(if(stage=="notes") "Release checklist" else "Pin note",65f,306f,paint)
        }
        override fun onDraw(canvas: Canvas) {
            val scale = min(width/480f,height/600f)
            val x = (width-480f*scale)/2
            val y = (height-600f*scale)/2
            target.set(x,y,x+480*scale,y+600*scale)
            canvas.save()
            canvas.translate(x,y)
            canvas.scale(scale,scale)
            paintScene(canvas)
            canvas.restore()
        }
        override fun onTouchEvent(e: MotionEvent): Boolean {
            if (e.action==MotionEvent.ACTION_UP && target.contains(e.x,e.y)) {
                performClick()
                press(((e.x-target.left)*480/target.width()).toInt(),((e.y-target.top)*600/target.height()).toInt())
            }
            return true
        }
        override fun performClick(): Boolean {super.performClick(); return true}
    }
}
