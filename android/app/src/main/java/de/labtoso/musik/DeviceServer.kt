package de.labtoso.musik

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * "On this device": the whole Streyn server runs on the phone while the app is open, no home server needed.
 * Same program as the offline server (libmusikserver.so, shipped inside the app), started in its own mode: only on
 * 127.0.0.1, it never downloads or runs other programs, it is updated together with the app, and it ends with the app.
 * The app holds the other end of the server's standard input: when the app process is gone, the server stops by itself.
 */
object DeviceServer {
    const val ORIGIN = "http://127.0.0.1:8486"
    private const val PORT = 8486
    @Volatile private var proc: Process? = null
    /** When the server last answered: lists for the car ask for every song, they need no new check each time. */
    @Volatile private var upAt = 0L

    /** Key of this app process: only with it can the first account be created, and the server proves with it that it
     *  is the one this app started, not another app that took the same port. */
    val key: String by lazy {
        val b = ByteArray(24)
        java.security.SecureRandom().nextBytes(b)
        b.joinToString("") { "%02x".format(it) }
    }
    private val proof: String by lazy {
        java.security.MessageDigest.getInstance("SHA-256").digest("streyn-local:$key".toByteArray())
            .joinToString("") { "%02x".format(it) }
    }

    fun isOn(ctx: Context): Boolean = ctx.getSharedPreferences("musik", Context.MODE_PRIVATE).getBoolean("local", false)

    private fun binary(ctx: Context) = File(ctx.applicationInfo.nativeLibraryDir, "libmusikserver.so")
    fun available(ctx: Context): Boolean = binary(ctx).exists()

    fun up(): Boolean = runCatching {
        val c = URL("$ORIGIN/api/info").openConnection() as HttpURLConnection
        c.connectTimeout = 500
        c.readTimeout = 1500
        try {
            val o = org.json.JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            o.optBoolean("local") && o.optString("proof") == proof
        } finally { c.disconnect() }
    }.getOrDefault(false).also { if (it) upAt = android.os.SystemClock.elapsedRealtime() }

    private fun alive(): Boolean = proc?.let { p -> runCatching { p.exitValue() }.isFailure } ?: false

    /** Starts the server unless it answers already; waits until it does (the first start creates the database).
     *  A server of ours that is only busy is waited for, never started twice. */
    fun ensure(ctx: Context): Boolean {
        if (alive() && android.os.SystemClock.elapsedRealtime() - upAt < 5000) return true
        if (up()) return true
        synchronized(this) {
            if (!alive()) {
                val bin = binary(ctx)
                if (!bin.exists()) return false
                val dir = File(ctx.filesDir, "local")
                val data = File(dir, "data").apply { mkdirs() }
                val music = File(dir, "music").apply { mkdirs() }
                // the song cache where the system may free space when the phone runs full
                val cache = File(ctx.cacheDir, "local-audio").apply { mkdirs() }
                proc = runCatching {
                    ProcessBuilder(bin.absolutePath).directory(dir).redirectErrorStream(true).redirectOutput(File(dir, "server.log")).apply {
                        environment().remove("STREYN_OFFLINE")
                        environment().putAll(mapOf(
                            "STREYN_LOCAL" to "1", "STREYN_KEY" to key, "HOST" to "127.0.0.1", "PORT" to PORT.toString(), "PUBLIC_PORT" to "0",
                            "DATA_DIR" to data.absolutePath, "MUSIC_DIRS" to music.absolutePath, "AUDIO_CACHE_DIR" to cache.absolutePath,
                            "SCAN_INTERVAL" to "0", "TMPDIR" to ctx.cacheDir.absolutePath, "SERVER_NAME" to "Streyn"
                        ))
                    }.start()
                }.getOrNull() ?: return false
            }
        }
        val until = android.os.SystemClock.elapsedRealtime() + 30_000
        while (android.os.SystemClock.elapsedRealtime() < until) {
            if (up()) return true
            // ended (port taken, damaged file) or stopped meanwhile: no point in waiting
            if (!alive()) return false
            Thread.sleep(150)
        }
        stop()
        return false
    }

    /** The server is about to stop: no start may count on the last answer any more. */
    fun markDown() { upAt = 0 }

    fun stop() {
        // at once, so a start right now does not take the server that is going away for a running one
        upAt = 0
        stopNow()
    }
    @Synchronized private fun stopNow() {
        val p = proc ?: return
        proc = null
        upAt = 0
        runCatching {
            p.destroy()
            // the port is free again before a new start
            if (!p.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)) p.destroyForcibly()
        }
    }
}
