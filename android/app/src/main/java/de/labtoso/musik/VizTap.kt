package de.labtoso.musik

import android.media.AudioFormat
import android.media.AudioTrack
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The visualizer's ears: a copy of the sound the player itself decodes (songs and podcasts), taken
 * inside the player before it reaches the speaker. Nothing is recorded and no permission is needed.
 * The spectrum is worked out like the browser's AnalyserNode does it, so the bars look the same on
 * every device, and it is read at the moment the sound is actually heard (the audio buffer runs ahead).
 */
@OptIn(UnstableApi::class)
object VizTap {
    /** Only copy sound while a visualizer is on screen (or the Glyph lights show it); switching on starts with fresh time marks. */
    @Volatile var wanted = false
        set(v) = synchronized(lock) {
            // check, reset and switch in one step: the audio thread never sees a half switched state
            if (v && !active()) restart()
            field = v
        }
    /** The Glyph lights on the back of Nothing phones want the sound too (see GlyphLights). */
    @Volatile var glyphWanted = false
        set(v) = synchronized(lock) {
            // check, reset and switch in one step: the audio thread never sees a half switched state
            if (v && !active()) restart()
            field = v
        }
    private fun active() = wanted || glyphWanted
    private fun restart() = synchronized(lock) {
        // the ring went stale while off: start over so no old sound reaches the first window
        marks.clear()
        written = 0
        mag.fill(0.0)
        lastOk = false
    }

    private const val FFT = 2048
    private const val RING = 1 shl 17 // about 2.7 s at 48 kHz
    private const val MASK = RING - 1
    const val BANDS = 64
    // same scale as the browser's analyser (minDecibels / maxDecibels / smoothingTimeConstant)
    private const val MIN_DB = -100.0
    private const val MAX_DB = -30.0
    private const val SMOOTH = 0.55

    private val lock = Any()
    private val ring = FloatArray(RING)
    private var written = 0L
    private var rate = 44100
    private var channels = 2
    private var encoding = C.ENCODING_PCM_16BIT
    /** When which amount of sound went into the audio buffer: [System.nanoTime, samples written]. */
    private val marks = ArrayDeque<LongArray>()
    /** Paused until the player says it plays (a queue can be prepared while paused). */
    private var pausedAt = System.nanoTime()
    private var bufferNs = 250_000_000L

    private val window = DoubleArray(FFT) { i ->
        // Blackman, like the analyser
        val a = 2 * PI * i / FFT
        0.42 - 0.5 * cos(a) + 0.08 * cos(2 * a)
    }
    private val re = DoubleArray(FFT)
    private val im = DoubleArray(FFT)
    private val mag = DoubleArray(FFT / 2)
    private val rev = IntArray(FFT).also { r ->
        val bits = Integer.numberOfTrailingZeros(FFT)
        for (i in 0 until FFT) r[i] = Integer.reverse(i) ushr (32 - bits)
    }
    private val cosT = DoubleArray(FFT / 2) { cos(2 * PI * it / FFT) }
    private val sinT = DoubleArray(FFT / 2) { -sin(2 * PI * it / FFT) }

    fun flush(sampleRateHz: Int, channelCount: Int, encoding: Int) {
        synchronized(lock) {
            // a gapless change to the next song with the same format flushes the processors too, while the
            // end of the old song still plays from the buffer: keep going (a seek clears via seeked())
            val r = if (sampleRateHz > 0) sampleRateHz else 44100
            if (written > 0 && r == rate && max(1, channelCount) == channels && encoding == this.encoding) return
            rate = if (sampleRateHz > 0) sampleRateHz else 44100
            channels = max(1, channelCount)
            this.encoding = encoding
            written = 0
            marks.clear()
            ring.fill(0f)
            mag.fill(0.0)
            lastOk = false
            bufferNs = trackBufferNs(rate, channels)
        }
    }

    fun handleBuffer(buffer: ByteBuffer) {
        if (!active()) return
        val b = buffer.duplicate().order(ByteOrder.nativeOrder())
        synchronized(lock) {
            // switched off meanwhile: a later switch on starts from a fresh ring (see restart)
            if (!active()) return
            val ch = channels
            when (encoding) {
                C.ENCODING_PCM_16BIT -> while (b.remaining() >= 2 * ch) {
                    var s = 0f
                    for (c in 0 until ch) s += b.short / 32768f
                    ring[(written and MASK.toLong()).toInt()] = s / ch
                    written++
                }
                C.ENCODING_PCM_FLOAT -> while (b.remaining() >= 4 * ch) {
                    var s = 0f
                    for (c in 0 until ch) s += b.float
                    ring[(written and MASK.toLong()).toInt()] = s / ch
                    written++
                }
                else -> return
            }
            // sound buffered while paused (seek, next song) starts playing at the resume: stamp it with the
            // pause time, playing(true) then moves it to the moment the sound really starts
            val clock = System.nanoTime()
            marks.addLast(longArrayOf(if (pausedAt != 0L) pausedAt else clock, written))
            while (marks.size > 2 && (marks.size > 400 || marks[1][0] < clock - 3_000_000_000L)) marks.removeFirst()
        }
    }

    /** A seek: the buffered sound is thrown away, so are the time marks and the ring. */
    fun seeked() {
        synchronized(lock) {
            marks.clear()
            written = 0 // the first window after a seek holds only new sound
            mag.fill(0.0)
            lastOk = false
        }
    }

    /** The player paused or went on: the buffered sound waits too, so the time marks move with it. */
    fun playing(on: Boolean) {
        synchronized(lock) {
            val now = System.nanoTime()
            if (!on) {
                if (pausedAt == 0L) pausedAt = now
            } else if (pausedAt != 0L) {
                val d = now - pausedAt
                for (m in marks) m[0] += d
                pausedAt = 0L
            }
        }
    }

    /**
     * 64 levels (0..255, comma separated) of the sound that is heard right now, from 40 Hz to 16 kHz on
     * a log scale. Empty while there is nothing to show yet (start, seek, pause, foreign sound).
     */
    fun bands(): String {
        val out = IntArray(BANDS)
        if (!bandsInto(out)) return ""
        val sb = StringBuilder(BANDS * 4)
        for (i in 0 until BANDS) {
            if (i > 0) sb.append(',')
            sb.append(out[i])
        }
        return sb.toString()
    }

    /**
     * The same levels as an array (Glyph lights and bands()). Whoever asks within 30 ms of the last
     * reckoning gets that result, so the screen and the lights together never run the FFT more often
     * and the smoothing keeps its pace whether one or both of them look.
     */
    fun bandsInto(out: IntArray): Boolean {
        synchronized(lock) {
            if (pausedAt != 0L) return false
            if (lastOk && System.nanoTime() - lastAt < 30_000_000L) {
                System.arraycopy(last, 0, out, 0, min(out.size, BANDS))
                return true
            }
            return compute(out)
        }
    }

    private val last = IntArray(BANDS)
    private var lastAt = 0L
    private var lastOk = false

    private fun compute(out: IntArray): Boolean {
        synchronized(lock) {
            lastOk = false
            if (pausedAt != 0L || marks.isEmpty()) return false
            // the sound written to the buffer `bufferNs` ago is what plays now
            val target = System.nanoTime() - bufferNs
            if (marks.first()[0] > target) return false
            var idx = written
            for (k in marks.indices.reversed()) {
                val m = marks[k]
                if (m[0] <= target) {
                    val next = if (k + 1 < marks.size) marks[k + 1][1] else written
                    idx = min(next, m[1] + ((target - m[0]) * rate / 1_000_000_000L))
                    break
                }
            }
            if (idx < FFT || written - idx > RING - FFT) return false
            // window the last FFT samples before the heard moment
            val start = idx - FFT
            for (i in 0 until FFT) {
                val j = rev[i]
                re[j] = ring[((start + i) and MASK.toLong()).toInt()] * window[i]
                im[j] = 0.0
            }
            fft()
            for (k in 0 until FFT / 2) {
                val m = sqrt(re[k] * re[k] + im[k] * im[k]) / FFT
                mag[k] = SMOOTH * mag[k] + (1 - SMOOTH) * m
            }
            val hzPerBin = rate / 2.0 / (FFT / 2)
            val lo = ln(40.0)
            val hi = ln(16000.0)
            val n = FFT / 2
            for (i in 0 until BANDS) {
                val f0 = exp(lo + (hi - lo) * i / BANDS)
                val f1 = exp(lo + (hi - lo) * (i + 1) / BANDS)
                val b0 = max(1, (f0 / hzPerBin).toInt())
                val b1 = min(n - 1, max(b0, Math.ceil(f1 / hzPerBin).toInt()))
                var peak = 0.0
                for (k in b0..b1) if (mag[k] > peak) peak = mag[k]
                val db = if (peak > 0) 20 * log10(peak) else MIN_DB
                val v = ((db - MIN_DB) / (MAX_DB - MIN_DB)).coerceIn(0.0, 1.0)
                last[i] = (v * 255).toInt()
            }
            System.arraycopy(last, 0, out, 0, min(out.size, BANDS))
            lastAt = System.nanoTime()
            lastOk = true
            return true
        }
    }

    /** In-place radix-2 FFT on re/im (input already in bit reversed order). */
    private fun fft() {
        var size = 2
        while (size <= FFT) {
            val half = size / 2
            val step = FFT / size
            var i = 0
            while (i < FFT) {
                var t = 0
                for (j in i until i + half) {
                    val wr = cosT[t]
                    val wi = sinT[t]
                    val xr = re[j + half] * wr - im[j + half] * wi
                    val xi = re[j + half] * wi + im[j + half] * wr
                    re[j + half] = re[j] - xr
                    im[j + half] = im[j] - xi
                    re[j] += xr
                    im[j] += xi
                    t += step
                }
                i += size
            }
            size *= 2
        }
    }

    /** How much sound the player keeps in its audio buffer (same rule as Media3's default sink). */
    private fun trackBufferNs(rate: Int, channels: Int): Long {
        val mask = if (channels >= 2) AudioFormat.CHANNEL_OUT_STEREO else AudioFormat.CHANNEL_OUT_MONO
        val frame = 2 * min(2, channels)
        val minBytes = runCatching { AudioTrack.getMinBufferSize(rate, mask, AudioFormat.ENCODING_PCM_16BIT) }.getOrDefault(0)
        val minUs = if (minBytes > 0) minBytes.toLong() / frame * 1_000_000L / rate else 0L
        val us = (minUs * 4).coerceIn(250_000L, 750_000L)
        return us * 1000L
    }
}

/**
 * Hands the decoded sound on unchanged and gives VizTap a copy. Only a real flush (seek, new format)
 * starts VizTap over; the end of a stream does not, so the bars keep going while the buffer plays out.
 */
@OptIn(UnstableApi::class)
class VizProcessor : BaseAudioProcessor() {
    override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat = inputAudioFormat

    override fun queueInput(inputBuffer: ByteBuffer) {
        val n = inputBuffer.remaining()
        if (n == 0) return
        VizTap.handleBuffer(inputBuffer)
        replaceOutputBuffer(n).put(inputBuffer).flip()
    }

    override fun onFlush() {
        VizTap.flush(inputAudioFormat.sampleRate, inputAudioFormat.channelCount, inputAudioFormat.encoding)
    }
}
