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

    fun isOn(ctx: Context): Boolean = ctx.getSharedPreferences("musik", Context.MODE_PRIVATE).getBoolean("local", false)

    private fun binary(ctx: Context) = File(ctx.applicationInfo.nativeLibraryDir, "libmusikserver.so")
    fun available(ctx: Context): Boolean = binary(ctx).exists()

    fun up(): Boolean = runCatching {
        val c = URL("$ORIGIN/api/info").openConnection() as HttpURLConnection
        c.connectTimeout = 400
        c.readTimeout = 800
        try { c.inputStream.bufferedReader().use { it.readText() }.contains("\"local\":true") } finally { c.disconnect() }
    }.getOrDefault(false)

    /** Starts the server unless it answers already; waits until it does (the first start creates the database). */
    @Synchronized fun ensure(ctx: Context): Boolean {
        if (up()) return true
        val bin = binary(ctx)
        if (!bin.exists()) return false
        val dir = File(ctx.filesDir, "local")
        val data = File(dir, "data").apply { mkdirs() }
        val music = File(dir, "music").apply { mkdirs() }
        proc?.let { runCatching { it.destroy() } }
        proc = null
        val p = runCatching {
            ProcessBuilder(bin.absolutePath).directory(dir).redirectErrorStream(true).redirectOutput(File(dir, "server.log")).apply {
                environment().remove("STREYN_OFFLINE")
                environment().putAll(mapOf(
                    "STREYN_LOCAL" to "1", "HOST" to "127.0.0.1", "PORT" to PORT.toString(), "PUBLIC_PORT" to "0",
                    "DATA_DIR" to data.absolutePath, "MUSIC_DIRS" to music.absolutePath,
                    "TMPDIR" to ctx.cacheDir.absolutePath, "SERVER_NAME" to "Streyn"
                ))
            }.start()
        }.getOrNull() ?: return false
        repeat(200) {
            if (up()) {
                proc = p
                return true
            }
            // ended right away (port taken, damaged file): no point in waiting
            if (runCatching { p.exitValue() }.isSuccess) return false
            Thread.sleep(150)
        }
        runCatching { p.destroy() }
        return false
    }

    @Synchronized fun stop() {
        proc?.let { runCatching { it.destroy() } }
        proc = null
    }
}
