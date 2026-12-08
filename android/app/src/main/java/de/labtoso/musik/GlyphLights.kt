package de.labtoso.musik

import android.content.ComponentName
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import com.nothing.ketchum.Common
import com.nothing.ketchum.Glyph
import com.nothing.ketchum.GlyphManager
import com.nothing.ketchum.GlyphMatrixManager
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * The lights on the back of Nothing phones (Glyph Interface), driven by what plays in Streyn.
 *
 * Modes (picked in the settings):
 *  - viz      the real spectrum of the song, spread over the light strips and zones (bass .. treble)
 *  - progress how far the song is, on the long light strip (on Phone (3) a ring)
 *  - pulse    every light breathes with the bass of the song
 *  - level    a level meter: the loudness fills the strips, with a short peak mark
 *  - combo    progress on the long strip, the spectrum on all other lights
 * plus an optional short flash when a new song starts.
 *
 * Only the official Glyph Developer Kit (com.nothing.ketchum) is used: it talks to Nothing's own
 * system service. On every other phone nothing here runs. The sound comes from VizTap (a copy of what
 * the player decodes), so the lights never move on their own.
 */
object GlyphLights {
    private const val MAX = 4000 // brightest value the SDK itself uses for a light
    private const val MATRIX_MAX = 4095
    private const val FRAME_MS = 40L

    /** One strip of lights, listed from its start (bottom) to its end, with the part of the spectrum it shows. */
    private class Strip(val ch: IntArray, val lo: Float, val hi: Float)

    /** Where the lights of one phone sit. dots = single lights and the part of the spectrum each shows. */
    private class Layout(val device: String, val name: String, val size: Int, val strips: List<Strip>, val dots: List<Pair<Int, Float>>)

    private fun range(a: Int, b: Int) = (a..b).toList().toIntArray()

    private fun layout(): Layout? = runCatching {
        when {
            Common.is20111() -> Layout(Glyph.DEVICE_20111, "Phone (1)", 15,
                listOf(Strip(range(7, 14), 0f, 1f)),
                listOf(2 to 0.02f, 3 to 0.06f, 4 to 0.10f, 5 to 0.14f, 0 to 0.55f, 1 to 0.75f, 6 to 0.95f))
            Common.is22111() -> Layout(Glyph.DEVICE_22111, "Phone (2)", 33,
                listOf(Strip(range(3, 18), 0f, 1f), Strip(range(25, 32), 0f, 0.6f)),
                listOf(19 to 0.02f, 20 to 0.06f, 21 to 0.10f, 22 to 0.14f, 23 to 0.18f, 0 to 0.55f, 1 to 0.65f, 2 to 0.78f, 24 to 0.92f))
            Common.is23111() || Common.is23113() -> Layout(if (Common.is23113()) Glyph.DEVICE_23113 else Glyph.DEVICE_23111,
                if (Common.is23113()) "Phone (2a) Plus" else "Phone (2a)", 26,
                listOf(Strip(range(0, 23), 0f, 1f)),
                listOf(25 to 0.03f, 24 to 0.6f))
            Common.is24111() -> Layout(Glyph.DEVICE_24111, "Phone (3a)", 36,
                // A runs from its top (20) to its bottom (30): listed bottom first
                listOf(Strip(range(0, 19), 0f, 1f), Strip(range(20, 30).reversedArray(), 0f, 0.45f), Strip(range(31, 35), 0.45f, 1f)),
                emptyList())
            Common.is25131() -> Layout(Glyph.DEVICE_25131, "Phone (4b)", 4, listOf(Strip(range(0, 3).reversedArray(), 0f, 1f)), emptyList())
            (Common.is25111() || (model.contains("069") && !model.contains("069P"))) && !is4aPro() -> Layout(Glyph.DEVICE_25111, "Phone (4a)", 6, listOf(Strip(range(0, 5).reversedArray(), 0f, 1f)), emptyList())
            else -> null
        }
    }.getOrNull()

    private val model get() = (Build.MODEL ?: "").uppercase()

    /**
     * Phone (4a) Pro has no app layer on its matrix: setAppMatrixFrame() (made for the Phone (3)) is ignored there,
     * so Streyn stayed dark. Working 4a Pro apps (GlyphWorks, Matrix Lab, Glyph Marquee) all draw with
     * setMatrixFrame(), also outside a toy, and so does Streyn now.
     */
    private val direct by lazy { is4aPro() }

    /** An all-dark matrix frame, sized for the matrix even before the first real frame. */
    private fun blank(): IntArray {
        val side = mat?.second ?: 0
        return IntArray(maxOf(out.size, levels.size, side * side))
    }

    /** Phone (4a) Pro: the SDK only knows the exact model "A069P"; regional variants (like the "IN" ones of older phones) carry more letters. */
    fun is4aPro() = runCatching { Common.is25111p() }.getOrDefault(false) || model.contains("069P")

    /** Phones with a dot matrix instead of strips: Phone (3) and Phone (4a) Pro. Side length of the square. */
    private fun matrix(): Pair<String, Int>? = runCatching {
        when {
            Common.is23112() -> Glyph.DEVICE_23112 to Glyph.DEVICE_23112_MATRIX_LENGTH
            is4aPro() -> Glyph.DEVICE_25111p to Glyph.DEVICE_25111p_MATRIX_LENGTH
            else -> null
        }
    }.getOrNull()

    /** Settings from the app (JSON in the "glyph" preference). */
    private class Opts(val on: Boolean, val mode: String, val bright: Float, val sens: Float, val flash: Boolean)

    private fun readOpts(p: SharedPreferences): Opts {
        val o = runCatching { JSONObject(p.getString("glyph", null) ?: "{}") }.getOrNull() ?: JSONObject()
        val mode = o.optString("mode", "viz").takeIf { it in MODES } ?: "viz"
        return Opts(
            // on by default on matrix phones (Phone (3), (4a) Pro): only Streyn uses the matrix while music plays.
            // Strip phones keep it off until switched on, so the phone's own notification lights stay untouched.
            o.optBoolean("on", layout() == null && matrix() != null),
            mode,
            o.optDouble("bright", 0.8).toFloat().takeIf { it.isFinite() }?.coerceIn(0.05f, 1f) ?: 0.8f,
            o.optDouble("sens", 1.0).toFloat().takeIf { it.isFinite() }?.coerceIn(0.3f, 2.5f) ?: 1f,
            o.optBoolean("flash", true)
        )
    }

    val MODES = setOf("viz", "progress", "pulse", "level", "combo")

    private var ctx: Context? = null
    private var prefs: SharedPreferences? = null
    private var thread: HandlerThread? = null
    @Volatile private var h: Handler? = null
    @Volatile private var gm: GlyphManager? = null
    @Volatile private var mm: GlyphMatrixManager? = null
    @Volatile private var lay: Layout? = null
    @Volatile private var mat: Pair<String, Int>? = null
    @Volatile private var connected = false
    @Volatile private var authorized = false
    @Volatile private var registered = false
    @Volatile private var opts = Opts(false, "viz", 0.8f, 1f, true)
    @Volatile private var lit = false
    /** Goes up whenever the lights are bound or unbound: a frame from before that may no longer touch them. */
    @Volatile private var gen = 0

    // what the player does, handed over from the main thread (the player may only be asked there)
    /** One handover from the player, published as a whole so a frame never mixes old and new values. */
    private class Snap(val playing: Boolean, val posMs: Long, val durMs: Long, val speed: Float, val at: Long)
    @Volatile private var snap = Snap(false, 0L, 0L, 1f, 0L)
    @Volatile private var flashAt = 0L

    // smoothed light values between frames
    private var levels = FloatArray(0)
    private var pulse = 0f
    private var lvl = 0f
    private var peak = 0f
    private var peakAt = 0L
    private val bandBuf = IntArray(VizTap.BANDS)

    /** A Nothing phone with Glyph lights and Android 14+ (what the SDK needs). */
    fun supported(): Boolean = Build.VERSION.SDK_INT >= 34 && nothing() && (layout() != null || matrix() != null)

    /** Nothing phones report "Nothing" as maker; some firmware adds more ("Nothing Technology"). */
    private fun nothing() = (Build.MANUFACTURER ?: "").contains("nothing", true) || (Build.BRAND ?: "").contains("nothing", true)

    /** For the settings: which phone, whether the lights answer, and the current choices. */
    fun info(): String {
        val o = JSONObject()
        val sup = supported()
        o.put("supported", sup)
        if (sup) {
            val l = layout()
            val m = matrix()
            o.put("name", l?.name ?: if (m?.first == Glyph.DEVICE_23112) "Phone (3)" else "Phone (4a) Pro")
            o.put("matrix", l == null)
            o.put("ready", connected)
            o.put("authorized", authorized)
            o.put("model", Build.MODEL ?: "")
            o.put("registered", registered)
            o.put("android", Build.VERSION.SDK_INT)
            o.put("toy", toy)
            o.put("direct", l == null && direct)
            o.put("seen", seen)
            val p = opts
            o.put("opts", JSONObject().put("on", p.on).put("mode", p.mode).put("bright", p.bright.toDouble()).put("sens", p.sens.toDouble()).put("flash", p.flash))
        }
        return o.toString()
    }

    private val prefListener = SharedPreferences.OnSharedPreferenceChangeListener { p, key ->
        if (key == "glyph") apply(p)
    }

    /** Called by PlaybackService (and the settings): binds Nothing's Glyph service once, if wanted. */
    @Synchronized fun start(c: Context) {
        if (!supported()) return
        stopWanted = false
        if (ctx == null) {
            ctx = c.applicationContext
            prefs = c.applicationContext.getSharedPreferences("musik", Context.MODE_PRIVATE).also {
                it.registerOnSharedPreferenceChangeListener(prefListener)
            }
        }
        apply(prefs!!)
    }

    @Synchronized private fun apply(p: SharedPreferences) {
        opts = readOpts(p)
        // the Glyph switch in Streyn decides, also for the toy: another app binding the toy service can not light anything
        if (opts.on) bind() else unbind()
        kick()
    }

    /**
     * Glyph Toy (Phone (3) and (4a) Pro): the phone itself shows Streyn on the matrix when the user picked it
     * as a toy (on the 4a Pro: Always-on Glyph Toy). Nothing lets apps draw on their own only while they are
     * on screen; a picked toy may draw also with the screen off, through setMatrixFrame instead.
     */
    @Volatile var toy = false
        private set

    @Synchronized fun toyBound(c: Context) {
        toy = true
        start(c)
        android.util.Log.i("StreynGlyph", "toy bound")
    }

    @Synchronized fun toyUnbound() {
        // the toy layer keeps its last frame on its own: clear it before drawing goes back to the app layer
        if (toy) mm?.let { m -> runCatching { m.setMatrixFrame(blank()) } }
        toy = false
        lit = false
        android.util.Log.i("StreynGlyph", "toy unbound")
        if (stopWanted) stop() else prefs?.let { apply(it) }
    }

    /** The phone asks the toy for a picture (always-on display, wake up): draw the current state again. */
    fun toyEvent() = kick()

    /** PlaybackService ended while the toy was still picked: the full stop waits until the phone lets go of the toy. */
    private var stopWanted = false

    /** Whether Streyn is on screen (MainActivity): Nothing only lets apps draw on their own while they are. */
    @Volatile var seen = false

    @Synchronized private fun bind() {
        val c = ctx ?: return
        if (thread == null) {
            thread = HandlerThread("streyn-glyph").also { it.start() }
            h = Handler(thread!!.looper)
        }
        if (gm != null || mm != null) return
        gen++
        lay = layout()
        mat = if (lay == null) matrix() else null
        if (lay != null) {
            val m = GlyphManager.getInstance(c)
            gm = m
            val ok = runCatching {
                m.init(object : GlyphManager.Callback {
                    override fun onServiceConnected(name: ComponentName) {
                        authorized = runCatching { m.register(lay!!.device) }.getOrDefault(false)
                        registered = authorized
                        android.util.Log.i("StreynGlyph", "strips ${lay?.device} connected, register=$authorized, model=${Build.MODEL}")
                        runCatching { m.openSession() }
                        connected = true
                        kick()
                    }
                    override fun onServiceDisconnected(name: ComponentName) {
                        connected = false
                        runCatching { m.closeSession() }
                    }
                })
            }.isSuccess
            if (!ok) {
                // the next start() tries again instead of waiting forever for a service that never binds
                runCatching { m.unInit() }
                gm = null
            }
        } else mat?.let { (device, _) ->
            val m = GlyphMatrixManager.getInstance(c)
            mm = m
            val ok = runCatching {
                m.init(object : GlyphMatrixManager.Callback {
                    override fun onServiceConnected(name: ComponentName) {
                        // The matrix SDK documents register() as a plain call: its answer is not a permission and
                        // setAppMatrixFrame() does not ask for it. Phone (4a) Pro answered false and the lights stayed
                        // dark, so the answer is only kept for the settings and the frames are sent anyway.
                        registered = runCatching { m.register(device) }.getOrDefault(false)
                        // the service may still be starting: ask once more a bit later, like working Glyph apps do
                        if (!registered) h?.postDelayed({
                            if (mm === m) {
                                // the service call runs outside the lock, so frames are not held up by it
                                val ok = runCatching { m.register(device) }.getOrDefault(false)
                                synchronized(this@GlyphLights) { if (mm === m) registered = ok }
                                android.util.Log.i("StreynGlyph", "register retry=$ok")
                            }
                        }, 2000L)
                        // keeps the matrix lit while the music plays instead of timing out
                        runCatching { m.setGlyphMatrixTimeout(false) }
                        android.util.Log.i("StreynGlyph", "matrix $device connected, register=$registered, model=${Build.MODEL}")
                        authorized = true
                        connected = true
                        kick()
                    }
                    override fun onServiceDisconnected(name: ComponentName) {
                        connected = false
                    }
                })
            }.isSuccess
            if (!ok) {
                runCatching { m.unInit() }
                mm = null
            }
        }
    }

    @Synchronized private fun unbind() {
        gen++
        h?.removeCallbacksAndMessages(null)
        VizTap.glyphWanted = false
        val g = gm
        val m = mm
        gm = null
        mm = null
        if (g != null) {
            runCatching { g.turnOff() }
            runCatching { g.closeSession() }
            runCatching { g.unInit() }
        }
        if (m != null) {
            // direct mode shares the matrix with the phone's own toys: only clear what Streyn drew itself
            if (toy || (direct && lit)) runCatching { m.setMatrixFrame(blank()) }
            else if (!direct) runCatching { m.closeAppMatrix() }
            runCatching { m.turnOff() }
            runCatching { m.unInit() }
        }
        connected = false
        authorized = false
        registered = false
        lit = false
    }

    /** PlaybackService is going away: lights off, service unbound, thread ended. */
    @Synchronized fun stop() {
        if (toy) {
            // the phone still shows Streyn as its toy: keep the binding, only the music is gone
            stopWanted = true
            snap = Snap(false, 0L, 0L, 1f, 0L)
            kick()
            return
        }
        stopWanted = false
        unbind()
        prefs?.unregisterOnSharedPreferenceChangeListener(prefListener)
        prefs = null
        ctx = null
        thread?.quitSafely()
        thread = null
        h = null
        snap = Snap(false, 0L, 0L, 1f, 0L)
        testUntil = 0L
        flashAt = 0L
    }

    /** From the main thread: playing or not, where in the song, how long it is. */
    fun player(isPlaying: Boolean, position: Long, duration: Long, rate: Float) {
        val was = snap.playing
        snap = Snap(isPlaying, position, if (duration > 0) duration else 0, if (rate > 0) rate else 1f, SystemClock.elapsedRealtime())
        if (was != isPlaying) kick()
    }

    /** A new song started: short flash, if switched on. */
    fun newSong() {
        if (!opts.flash) return
        flashAt = SystemClock.elapsedRealtime()
        kick()
    }

    /** Button in the settings: all lights flash once so you can see they answer. */
    fun test(c: Context) {
        start(c)
        flashAt = SystemClock.elapsedRealtime()
        // long enough to turn the phone around and look at the back
        testUntil = flashAt + TEST_MS
        kick()
    }
    @Volatile private var testUntil = 0L
    private const val TEST_MS = 4000L

    /** Starts the frame chain anew. The swap happens on the light thread itself, so two chains never run side by side. */
    private fun kick() {
        val hh = h ?: return
        hh.post {
            hh.removeCallbacks(frame)
            hh.post(frame)
        }
    }

    private val frame = object : Runnable {
        // the lights are a side show: nothing in a frame may ever take the app down with it
        override fun run() {
            try {
                draw()
            } catch (e: RuntimeException) {
                android.util.Log.w("StreynGlyph", "frame failed", e)
            }
        }

        private fun draw() {
            val g0 = gen
            val o = opts
            // one read of the player state per frame, so every part of the frame sees the same song position
            val sn = snap
            val now = SystemClock.elapsedRealtime()
            val flashing = now - flashAt < 600
            val testing = now < testUntil
            if (!connected || !authorized || (!o.on && !testing)) {
                VizTap.glyphWanted = false
                return
            }
            val audio = sn.playing && o.mode != "progress"
            // under the same lock as unbind(): a frame that runs while the lights are being switched off
            // can not switch the sound copy back on after unbind() stopped it
            synchronized(this@GlyphLights) {
                // a frame from before a restart leaves the sound copy to the frames of the new session
                if (gen != g0) return
                if (gm == null && mm == null) {
                    VizTap.glyphWanted = false
                    return
                }
                VizTap.glyphWanted = audio
            }
            if (!sn.playing && !flashing && !testing) {
                // fade out quickly, then switch the lights off for real
                if (lit) {
                    var any = false
                    for (i in levels.indices) {
                        levels[i] *= 0.6f
                        if (levels[i] > 0.01f) any = true
                    }
                    if (any) {
                        if (push(levels, o.bright, g0)) next(FRAME_MS, g0)
                        return
                    }
                    off(g0)
                }
                return
            }
            render(o, now, flashing || testing, sn)
            if (!push(levels, o.bright, g0)) return
            lit = true
            // the progress alone moves slowly: a few frames a second are enough there
            next(if (o.mode == "progress" && !flashing && !testing) 250L else FRAME_MS, g0)
        }

        /** One chain of frames only: a kick() that came in while this frame ran is replaced by the next one. */
        private fun next(delay: Long, g0: Int) {
            // under the same lock as unbind()/stop(): a frame of an old session never lands on a new handler
            synchronized(this@GlyphLights) {
                if (gen != g0) return
                val hh = h ?: return
                hh.removeCallbacks(this)
                hh.postDelayed(this, delay)
            }
        }
    }

    private fun off(g0: Int) {
        levels.fill(0f)
        pulse = 0f
        lvl = 0f
        peak = 0f
        cols.fill(0f)
        synchronized(this) {
            if (gen != g0) return
            runCatching { gm?.turnOff() }
            mm?.let { m ->
                // a toy owns the matrix: it goes dark by an empty frame, the app's own layer is closed
                if (toy || direct) runCatching { m.setMatrixFrame(blank()) }
                else runCatching { m.closeAppMatrix() }
            }
        }
        lit = false
    }

    /** Song position now, moved on from the last handover while it plays. */
    private fun progress(sn: Snap): Float {
        if (sn.durMs <= 0) return 0f
        val p = sn.posMs + if (sn.playing) ((SystemClock.elapsedRealtime() - sn.at) * sn.speed).toLong() else 0L
        return (p.toFloat() / sn.durMs).coerceIn(0f, 1f)
    }

    /** Fills bandBuf with the spectrum heard right now; false while there is none (start, seek, pause). */
    private fun spectrum(): Boolean = VizTap.bandsInto(bandBuf)

    /** Strength (0..1) of the spectrum around position x (0 = 40 Hz .. 1 = 16 kHz). */
    private fun band(x: Float, sens: Float): Float {
        val n = bandBuf.size
        val f = (x.coerceIn(0f, 1f) * (n - 1))
        val i = f.toInt()
        val j = min(n - 1, i + 1)
        val k = f - i
        val v = (bandBuf[i] * (1 - k) + bandBuf[j] * k) / 255f
        // a little more contrast than the bars on screen: quiet parts stay dark, the beat stands out
        return (v * sens).coerceIn(0f, 1f).pow(1.6f)
    }

    private fun bass(sens: Float): Float {
        var s = 0f
        for (i in 0 until 8) s += bandBuf[i]
        return ((s / 8f / 255f) * sens).coerceIn(0f, 1f).pow(2f)
    }

    private fun loud(sens: Float): Float {
        var s = 0f
        for (v in bandBuf) s += v
        return ((s / bandBuf.size / 255f) * 1.3f * sens).coerceIn(0f, 1f).pow(1.4f)
    }

    /** Attack fast, fall slow, like the bars in the app. */
    private fun ease(old: Float, new: Float): Float = if (new > old) old + (new - old) * 0.7f else old + (new - old) * 0.25f

    private fun render(o: Opts, now: Long, flashing: Boolean, sn: Snap) {
        val has = sn.playing && o.mode != "progress" && spectrum()
        if (!has) bandBuf.fill(0)
        // one read of the layout per frame (bind() on another thread may replace it)
        val l = lay
        val mx = mat
        if (l != null) renderStrips(l, o, now, has, sn) else if (mx != null) renderMatrix(mx.second, o, now, has, sn)
        if (now < testUntil) {
            // the test: every light breathes for a few seconds, so it can be seen after turning the phone
            val k = 0.55f + 0.45f * kotlin.math.cos((now - flashAt) / 250.0).toFloat()
            for (i in levels.indices) levels[i] = max(levels[i], k)
        } else if (flashing) {
            // the flash lies on top and fades out within 600 ms
            val k = (1f - (now - flashAt) / 600f).coerceIn(0f, 1f)
            for (i in levels.indices) levels[i] = max(levels[i], k)
        }
    }

    private fun fillStrip(s: Strip, v: Float, out: FloatArray) {
        val n = s.ch.size
        val x = v * n
        for (i in 0 until n) out[s.ch[i]] = (x - i).coerceIn(0f, 1f)
    }

    private var target = FloatArray(64)
    private var tmpBuf = FloatArray(64)
    private fun scratch(n: Int): FloatArray {
        if (tmpBuf.size < n) tmpBuf = FloatArray(n)
        tmpBuf.fill(0f)
        return tmpBuf
    }

    private fun renderStrips(l: Layout, o: Opts, now: Long, has: Boolean, sn: Snap) {
        // only this thread sizes the light values, so a rebind elsewhere can never hand it a wrong length
        if (levels.size != l.size) levels = FloatArray(l.size)
        if (target.size < l.size) target = FloatArray(l.size)
        val t = target
        t.fill(0f)
        when (o.mode) {
            "progress" -> {
                fillStrip(l.strips[0], progress(sn), t)
                for (i in 0 until l.size) levels[i] = t[i]
                return
            }
            "pulse" -> {
                pulse = ease(pulse, bass(o.sens))
                for (i in 0 until l.size) t[i] = pulse
            }
            "level" -> {
                val v = loud(o.sens)
                if (v >= peak) { peak = v; peakAt = now } else if (now - peakAt > 600) peak = max(v, peak - 0.02f)
                lvl = ease(lvl, v)
                val e = lvl
                for (s in l.strips) {
                    fillStrip(s, e, t)
                    val pi = ((peak * s.ch.size).roundToInt() - 1).coerceIn(0, s.ch.size - 1)
                    if (peak > 0.05f) t[s.ch[pi]] = max(t[s.ch[pi]], 0.9f)
                }
                for ((ch, _) in l.dots) t[ch] = e
                for (i in 0 until l.size) levels[i] = t[i]
                return
            }
            else -> { // viz and combo
                for ((si, s) in l.strips.withIndex()) {
                    if (si == 0 && o.mode == "combo") continue
                    val n = s.ch.size
                    for (i in 0 until n) t[s.ch[i]] = band(s.lo + (s.hi - s.lo) * (if (n > 1) i / (n - 1f) else 0.5f), o.sens)
                }
                for ((ch, x) in l.dots) t[ch] = band(x, o.sens)
                if (o.mode == "combo") {
                    val s = l.strips[0]
                    // only one strip (4a, 4b): progress, breathing with the bass
                    val k = if (l.strips.size == 1 && l.dots.isEmpty()) 0.45f + 0.55f * bass(o.sens) else 1f
                    val tmp = scratch(l.size)
                    fillStrip(s, progress(sn), tmp)
                    for (c in s.ch) t[c] = tmp[c] * k
                    for (c in s.ch) levels[c] = t[c]
                }
            }
        }
        for (i in 0 until l.size) {
            if (o.mode == "combo" && i in l.strips[0].ch) continue
            levels[i] = ease(levels[i], t[i])
        }
        if (!has && o.mode != "progress") for (i in 0 until l.size) if (o.mode != "combo" || i !in l.strips[0].ch) levels[i] *= 0.8f
    }

    // ---------- dot matrix (Phone (3)): one value per dot, row by row ----------
    private var cols = FloatArray(0)

    private fun renderMatrix(n: Int, o: Opts, now: Long, has: Boolean, sn: Snap) {
        if (levels.size != n * n) levels = FloatArray(n * n)
        if (cols.size != n) cols = FloatArray(n)
        val c = (n - 1) / 2f
        val r = n / 2f
        val px = FloatArray(n * n)
        fun inside(x: Int, y: Int): Float {
            val d = sqrt((x - c) * (x - c) + (y - c) * (y - c))
            return d / r
        }
        fun ring(p: Float) {
            if (p <= 0f) return
            // clockwise from 12 o'clock on the outer edge
            for (y in 0 until n) for (x in 0 until n) {
                val d = inside(x, y)
                if (d < 0.8f || d > 1.02f) continue
                var a = (atan2((x - c).toDouble(), (c - y).toDouble()) / (2 * PI)).toFloat()
                if (a < 0) a += 1f
                if (a <= p) px[y * n + x] = 1f
            }
        }
        fun bars(inner: Float) {
            // one bar per column, mirrored up and down from the middle, only inside the circle
            for (x in 0 until n) {
                val f = band(x / (n - 1f), o.sens)
                cols[x] = ease(cols[x], f)
                // below a sliver of a dot the bar is gone: the middle dot must not glow on in silence
                if (cols[x] * r * inner < 0.5f) cols[x] = 0f
                val half = cols[x] * r * inner
                if (half <= 0f) continue
                for (y in 0 until n) {
                    if (inside(x, y) > inner) continue
                    val dy = kotlin.math.abs(y - c)
                    if (dy <= half) px[y * n + x] = 1f - 0.5f * (dy / max(1f, r))
                }
            }
        }
        when (o.mode) {
            "progress" -> ring(progress(sn))
            "pulse" -> {
                pulse = ease(pulse, bass(o.sens))
                for (y in 0 until n) for (x in 0 until n) {
                    val d = inside(x, y)
                    if (d <= 1f) px[y * n + x] = ((pulse * 1.1f - d) * 4f).coerceIn(0f, 1f) * pulse.coerceAtLeast(0.15f)
                }
            }
            "level" -> {
                val v = loud(o.sens)
                if (v >= peak) { peak = v; peakAt = now } else if (now - peakAt > 600) peak = max(v, peak - 0.02f)
                pulse = ease(pulse, v)
                val top = n - 1 - pulse * (n - 1)
                val pk = (n - 1 - peak * (n - 1)).roundToInt()
                for (y in 0 until n) for (x in 0 until n) {
                    if (inside(x, y) > 1f) continue
                    if (pulse > 0f && y >= top) px[y * n + x] = 0.85f
                    if (y == pk && peak > 0.05f) px[y * n + x] = 1f
                }
            }
            "combo" -> {
                ring(progress(sn))
                bars(0.7f)
            }
            else -> bars(1f)
        }
        for (i in px.indices) levels[i] = if (o.mode == "progress" || o.mode == "level" || o.mode == "combo") px[i] else ease(levels[i], px[i])
        if (!has && o.mode != "progress") for (i in levels.indices) if (o.mode != "combo" || px[i] < 1f) levels[i] *= 0.8f
    }

    private var out = IntArray(0)

    /** Sends one frame; false when the lights were unbound or bound anew since the frame began. */
    private fun push(v: FloatArray, bright: Float, g0: Int): Boolean {
        val top = if (mm != null) MATRIX_MAX else MAX
        if (out.size != v.size) out = IntArray(v.size)
        for (i in v.indices) out[i] = (v[i].coerceIn(0f, 1f) * bright * top).toInt()
        // under the same lock as unbind(): a frame never writes to a manager that is being closed
        synchronized(this) {
            if (gen != g0) return false
            val g = gm
            val m = mm
            if (g == null && m == null) return false
            runCatching {
                if (g != null) g.setFrameColors(out)
                else if (toy || direct) m?.setMatrixFrame(out)
                else m?.setAppMatrixFrame(out)
            }
        }
        return true
    }
}
