package de.labtoso.musik

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread

/**
 * Streyn's own Tailscale connection (libstreynnet.so, a plain program like the offline server).
 * Used when neither the home address nor a Tailscale app on the phone reaches the server: it joins
 * the tailnet by itself (no VPN profile, no key icon, other VPNs keep working) and serves the
 * server on [ORIGIN]. A watchdog restarts it when it stops answering. It belongs to the app
 * process, not to a screen, so songs keep coming while the app plays in the background, and it
 * ends with the process (it quits when its standard input closes).
 *
 * Its state lives in its own preferences file and folder, both left out of backups and device
 * transfers: the Tailscale login of this phone must never turn up on another one.
 */
object StreynNet {
    const val PORT = 8486
    const val ORIGIN = "http://127.0.0.1:$PORT"
    private const val PREFS = "streynnet"

    @Volatile private var proc: Process? = null
    @Volatile private var wanted = false
    @Volatile private var watchdog: Thread? = null
    /** Random per start: the program echoes it, so a different program on the same port is never trusted. */
    @Volatile private var secret = ""
    @Volatile private var failedAt = 0L
    @Volatile var lastError: String = ""
        private set
    /** Only one start at a time. Stopping never waits for it (it is called from the main thread). */
    private val starting = ReentrantLock()
    /** Raised by every release: a start that began before it does not leave the program running. */
    private val generation = java.util.concurrent.atomic.AtomicInteger()
    private val procLock = Any()

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun binary(ctx: Context) = File(ctx.applicationInfo.nativeLibraryDir, "libstreynnet.so")
    private fun dir(ctx: Context) = File(ctx.filesDir, "tailscale")

    /** The server's address in the tailnet, saved when the server handed out the key. */
    fun target(ctx: Context): String? = prefs(ctx).getString("target", null)?.takeIf { it.startsWith("http") }
    /** Logged in once (or a key is waiting): the connection can be started without asking anyone. */
    fun usable(ctx: Context): Boolean = binary(ctx).exists() && target(ctx) != null &&
        (prefs(ctx).getBoolean("ready", false) || prefs(ctx).getString("key", null) != null)
    /** Worth starting now: usable, a network is there and it did not just fail (so offline mode is not held up). */
    fun worthTrying(ctx: Context): Boolean {
        if (!usable(ctx)) return false
        if (System.currentTimeMillis() - failedAt < 120_000) return false
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return true
        return cm.activeNetwork != null
    }
    fun ready(ctx: Context): Boolean = prefs(ctx).getBoolean("ready", false)
    fun running(): Boolean = proc?.isAlive == true

    /** A key from the server: saved, then the first login runs in the background. */
    fun enroll(ctx: Context, key: String, target: String, auth: String) {
        val app = ctx.applicationContext
        prefs(app).edit().putString("key", key).putString("target", target.trimEnd('/'))
            .apply { if (auth.matches(Regex("[0-9a-f]{64}"))) putString("auth", auth) }.apply()
        failedAt = 0L
        thread(name = "streyn-net-enroll") {
            // a running helper still has the old target or login: start it again with the new one
            stop()
            val ok = start(app, forLogin = true)
            // only for the login: if the page does not use it now, it rests (battery)
            if (ok && !wanted) stop()
            failedAt = 0L
        }
    }

    /** Session of the page that set the connection up, handed once to the page opened through it. */
    fun takeAuth(ctx: Context): String? {
        val a = prefs(ctx).getString("auth", null)
        if (a != null) prefs(ctx).edit().remove("auth").apply()
        return a
    }

    fun forget(ctx: Context) {
        release()
        prefs(ctx).edit().clear().apply()
        dir(ctx).deleteRecursively()
    }

    /** Starts the connection if needed and keeps it up. True once the server can be reached through it. Blocks. */
    fun ensure(ctx: Context): Boolean {
        wanted = true
        val ok = up() || start(ctx.applicationContext)
        if (ok) startWatchdog(ctx.applicationContext) else if (lastError != "cancelled") failedAt = System.currentTimeMillis()
        return ok
    }

    /** No longer needed (home address works again): ends it to save battery. Never blocks. */
    fun release() {
        wanted = false
        generation.incrementAndGet()
        stop()
    }

    private fun stop() {
        val p = synchronized(procLock) { proc.also { proc = null } } ?: return
        runCatching { p.outputStream.close() }
        runCatching { p.destroy() }
    }

    private fun start(ctx: Context, forLogin: Boolean = false): Boolean {
        starting.lock()
        val gen = generation.get()
        /** Released meanwhile (and not the login run): the program must not stay. */
        fun cancelled() = !forLogin && generation.get() != gen
        try {
            if (up()) return true
            val bin = binary(ctx)
            val target = target(ctx) ?: return false
            if (!bin.exists()) return false
            stop()
            val d = dir(ctx).apply { mkdirs() }
            val key = prefs(ctx).getString("key", null)
            val s = java.util.UUID.randomUUID().toString().replace("-", "")
            val p = runCatching {
                ProcessBuilder(bin.absolutePath).directory(d).redirectErrorStream(true).redirectOutput(File(d, "net.log")).apply {
                    environment().putAll(mapOf(
                        "STREYN_NET_DIR" to File(d, "state").absolutePath,
                        "STREYN_NET_TARGET" to target,
                        "STREYN_NET_LISTEN" to "127.0.0.1:$PORT",
                        "STREYN_NET_NAME" to deviceName(),
                        "STREYN_NET_SECRET" to s,
                        "HOME" to d.absolutePath
                    ))
                    if (key != null) environment()["TS_AUTHKEY"] = key
                }.start()
            }.getOrElse { lastError = "start"; return false }
            secret = s
            synchronized(procLock) { proc = p }
            if (cancelled()) { stop(); lastError = "cancelled"; return false }
            // the first login can take a while, later starts only a few seconds
            // longer than the program's own 45 s, so a refused key ends with its answer (exit 3), not with a kill here
            val deadline = System.currentTimeMillis() + if (key != null) 55_000 else 25_000
            while (System.currentTimeMillis() < deadline) {
                if (!p.isAlive) {
                    if (p.exitValue() == 3) {
                        // no login, or the key was refused: the page asks the server for a new one
                        prefs(ctx).edit().remove("ready").remove("key").apply()
                        lastError = "login"
                    } else lastError = "exit"
                    synchronized(procLock) { if (proc === p) proc = null }
                    return false
                }
                // stopped meanwhile (home address works again): no need to wait any longer
                if (synchronized(procLock) { proc !== p }) { lastError = "cancelled"; return false }
                if (cancelled()) { stop(); lastError = "cancelled"; return false }
                if (up()) {
                    val e = prefs(ctx).edit().putBoolean("ready", true)
                    if (key != null) e.remove("key")
                    e.apply()
                    lastError = ""
                    return true
                }
                Thread.sleep(250)
            }
            lastError = "timeout"
            stop()
            return false
        } finally {
            starting.unlock()
        }
    }

    /** Our own program is running and logged in (asks it, not the server). */
    fun up(): Boolean {
        val s = secret
        if (s.isEmpty() || proc?.isAlive != true) return false
        return runCatching {
            val c = URL("$ORIGIN/.streyn-net/status").openConnection() as HttpURLConnection
            c.connectTimeout = 400
            c.readTimeout = 800
            val j = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            j.optString("state") == "running" && j.optString("secret") == s
        }.getOrDefault(false)
    }

    /** Every 15 s while wanted: two misses in a row (or the program ended) start it again, with growing pauses. */
    private fun startWatchdog(ctx: Context) {
        if (watchdog?.isAlive == true) return
        watchdog = thread(name = "streyn-net-watchdog", isDaemon = true) {
            var misses = 0
            var pause = 2_000L
            while (wanted) {
                Thread.sleep(15_000)
                if (!wanted) break
                if (up()) { misses = 0; pause = 2_000L; continue }
                if (++misses < 2 && running()) continue
                if (!usable(ctx)) break // logged out: nothing to restart
                if (wanted && start(ctx)) { misses = 0; pause = 2_000L }
                else { Thread.sleep(pause); pause = (pause * 2).coerceAtMost(60_000L) }
            }
        }
    }

    private fun deviceName(): String {
        val m = (Build.MODEL ?: "phone").lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(40)
        return "streyn-" + m.ifEmpty { "phone" }
    }
}
