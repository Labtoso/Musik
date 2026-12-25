package de.labtoso.musik

import android.content.Context
import android.os.Build
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Streyn's own Tailscale connection (libstreynnet.so, a plain program like the offline server).
 * Used when neither the home address nor a Tailscale app on the phone reaches the server: it joins
 * the tailnet by itself (no VPN profile, no key icon, other VPNs keep working) and serves the
 * server on [ORIGIN]. A watchdog restarts it when it stops answering. It belongs to the app
 * process, not to a screen, so songs keep coming while the app plays in the background, and it
 * ends with the process (it quits when its standard input closes).
 */
object StreynNet {
    const val PORT = 8486
    const val ORIGIN = "http://127.0.0.1:$PORT"
    private const val PREFS = "musik"

    @Volatile private var proc: Process? = null
    @Volatile private var wanted = false
    @Volatile private var watchdog: Thread? = null
    @Volatile var lastError: String = ""
        private set

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun binary(ctx: Context) = File(ctx.applicationInfo.nativeLibraryDir, "libstreynnet.so")
    private fun dir(ctx: Context) = File(ctx.filesDir, "tailscale")

    /** The server's address in the tailnet, saved when the server handed out the key. */
    fun target(ctx: Context): String? = prefs(ctx).getString("tsTarget", null)?.takeIf { it.startsWith("http") }
    /** Logged in once (or a key is waiting): the connection can be started without asking anyone. */
    fun usable(ctx: Context): Boolean = binary(ctx).exists() && target(ctx) != null &&
        (prefs(ctx).getBoolean("tsReady", false) || prefs(ctx).getString("tsKey", null) != null)
    fun ready(ctx: Context): Boolean = prefs(ctx).getBoolean("tsReady", false)
    fun running(): Boolean = proc?.isAlive == true

    /** A key from the server: saved, then the first login runs in the background. */
    fun enroll(ctx: Context, key: String, target: String, auth: String) {
        val app = ctx.applicationContext
        prefs(app).edit().putString("tsKey", key).putString("tsTarget", target.trimEnd('/'))
            .apply { if (auth.matches(Regex("[0-9a-f]{64}"))) putString("tsAuth", auth) }.apply()
        thread(name = "streyn-net-enroll") {
            val ok = start(app)
            // only for the login: if the page does not use it now, it rests (battery)
            if (ok && !wanted) stop()
        }
    }

    /** Session of the page that set the connection up, handed to the page opened through it. */
    fun auth(ctx: Context): String? = prefs(ctx).getString("tsAuth", null)

    fun forget(ctx: Context) {
        stop()
        prefs(ctx).edit().remove("tsKey").remove("tsReady").remove("tsTarget").remove("tsAuth").apply()
        dir(ctx).deleteRecursively()
    }

    /** Starts the connection if needed and keeps it up. True once the server can be reached through it. */
    @Synchronized fun ensure(ctx: Context): Boolean {
        wanted = true
        val ok = up() || start(ctx.applicationContext)
        if (ok) startWatchdog(ctx.applicationContext)
        return ok
    }

    /** No longer needed (home address works again): ends it to save battery. */
    @Synchronized fun release() {
        wanted = false
        stop()
    }

    private fun stop() {
        proc?.let { p -> runCatching { p.outputStream.close() }; runCatching { p.destroy() } }
        proc = null
    }

    @Synchronized private fun start(ctx: Context): Boolean {
        if (up()) return true
        val bin = binary(ctx)
        val target = target(ctx) ?: return false
        if (!bin.exists()) return false
        stop()
        val d = dir(ctx).apply { mkdirs() }
        val key = prefs(ctx).getString("tsKey", null)
        val p = runCatching {
            ProcessBuilder(bin.absolutePath).directory(d).redirectErrorStream(true).redirectOutput(File(d, "net.log")).apply {
                environment().putAll(mapOf(
                    "STREYN_NET_DIR" to File(d, "state").absolutePath,
                    "STREYN_NET_TARGET" to target,
                    "STREYN_NET_LISTEN" to "127.0.0.1:$PORT",
                    "STREYN_NET_NAME" to deviceName(),
                    "HOME" to d.absolutePath
                ))
                if (key != null) environment()["TS_AUTHKEY"] = key
            }.start()
        }.getOrElse { lastError = "start"; return false }
        proc = p
        // the first login can take a while, later starts only a few seconds
        val deadline = System.currentTimeMillis() + if (key != null) 45_000 else 30_000
        while (System.currentTimeMillis() < deadline) {
            if (!p.isAlive) {
                if (p.exitValue() == 3) {
                    // the login is gone (device removed in Tailscale): the page asks the server again
                    prefs(ctx).edit().remove("tsReady").remove("tsKey").apply()
                    lastError = "login"
                } else lastError = "exit"
                proc = null
                return false
            }
            if (up()) {
                val e = prefs(ctx).edit().putBoolean("tsReady", true)
                if (key != null) e.remove("tsKey")
                e.apply()
                lastError = ""
                return true
            }
            Thread.sleep(250)
        }
        lastError = "timeout"
        return false
    }

    /** Running and logged in (asks the program itself, not the server). */
    fun up(): Boolean = runCatching {
        val c = URL("$ORIGIN/.streyn-net/status").openConnection() as HttpURLConnection
        c.connectTimeout = 400
        c.readTimeout = 800
        JSONObject(c.inputStream.bufferedReader().use { it.readText() }).optString("state") == "running"
    }.getOrDefault(false)

    /** Every 15 s while wanted: two misses in a row (or the program ended) start it again, with growing pauses. */
    private fun startWatchdog(ctx: Context) {
        if (watchdog?.isAlive == true) return
        watchdog = thread(name = "streyn-net-watchdog", isDaemon = true) {
            var misses = 0
            var pause = 2_000L
            while (wanted) {
                Thread.sleep(15_000)
                if (!wanted) break
                if (running() && up()) { misses = 0; pause = 2_000L; continue }
                if (++misses < 2 && running()) continue
                if (!ready(ctx) && prefs(ctx).getString("tsKey", null) == null) break // logged out: nothing to restart
                synchronized(this) { if (wanted) { stop(); start(ctx) } }
                if (!up()) { Thread.sleep(pause); pause = (pause * 2).coerceAtMost(60_000L) } else { misses = 0; pause = 2_000L }
            }
        }
    }

    private fun deviceName(): String {
        val m = (Build.MODEL ?: "phone").lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(40)
        return "streyn-" + m.ifEmpty { "phone" }
    }
}
