package de.labtoso.musik

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

private const val LOCAL_PORT = 8485
private const val LOCAL = "http://127.0.0.1:8485"

class MainActivity : ComponentActivity() {
    companion object {
        /** The server on the phone for offline mode, started once per app process. */
        @Volatile var proc: Process? = null
        /** Screens of the app that exist right now: the server on the phone stays while there is one. */
        @Volatile var alive = 0
    }
    private lateinit var web: WebView
    /** The page's renderer died (the system took its memory): the activity is rebuilt, this WebView is gone. */
    private var pageGone = false
    /** The address the page came from when its renderer died: the rebuilt page opens the same one again. */
    private var goneOrigin: String? = null
    /** The visualizer was on when the app went into the background: switch it back on when it comes back. */
    private var vizWasOn = false
    private lateinit var controllerFuture: ListenableFuture<MediaController>
    private var controller: MediaController? = null
    private val pending = ArrayList<(MediaController) -> Unit>()
    private val main = Handler(Looper.getMainLooper())
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val prefs by lazy { getSharedPreferences("musik", MODE_PRIVATE) }
    private lateinit var statusStrip: android.view.View
    private lateinit var navStrip: android.view.View
    private lateinit var rootView: android.widget.FrameLayout
    private var safeTop = 0f
    private var safeBottom = 0f

    /** Hands the heights of the status bar and the gesture bar to the page (CSS px), which draws behind them. */
    private fun pushSafeArea() {
        if (!::web.isInitialized) return
        web.evaluateJavascript("(function(s){s.setProperty('--safe-t','${safeTop}px');s.setProperty('--safe-b','${safeBottom}px');window.dispatchEvent(new Event('resize'));})(document.documentElement.style)", null)
    }

    private val pickFiles = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        fileCallback?.onReceiveValue(uris.toTypedArray())
        fileCallback = null
    }
    private val pickOne = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        fileCallback?.onReceiveValue(if (uri != null) arrayOf(uri) else arrayOf())
        fileCallback = null
    }
    private var photoUri: Uri? = null
    private val takePhoto = registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val u = photoUri
        fileCallback?.onReceiveValue(if (ok && u != null) arrayOf(u) else arrayOf())
        fileCallback = null
        photoUri = null
    }

    /** Text the page wants saved (algorithm export), written once the user picked where. */
    private var pendingSave: String? = null
    private fun fileSaved(ok: Boolean) {
        main.post { if (!pageGone) web.evaluateJavascript("window.musikFileSaved && window.musikFileSaved($ok)", null) }
    }
    private val saveDoc = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val text = pendingSave
        pendingSave = null
        if (uri == null || text == null) {
            fileSaved(false)
            return@registerForActivityResult
        }
        thread {
            val ok = runCatching {
                contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray(Charsets.UTF_8)) } ?: error("no stream")
            }.isSuccess
            fileSaved(ok)
        }
    }

    private val ticker = object : Runnable {
        override fun run() {
            if (pageGone) return
            controller?.let { if (it.isPlaying) emitTime(it) }
            main.postDelayed(this, 500)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private val notice: (String) -> Unit = { m -> emit(JSONObject().put("type", "error").put("message", m)) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        alive++
        // songs the player skipped because they are nowhere to be found: the page shows a short message
        PlaybackService.onNotice = notice
        // edge to edge like Spotify: the page runs behind the status bar and the gesture bar, no black strips.
        // The page keeps its text clear of them with --safe-t / --safe-b (set below from the real insets).
        androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)
        @Suppress("DEPRECATION")
        window.statusBarColor = Color.TRANSPARENT
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 29) {
            window.isNavigationBarContrastEnforced = false
            window.isStatusBarContrastEnforced = false
        }
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        }

        web = WebView(this)
        // the page runs the queue (autoplay adds the next songs): it must stay alive while the music plays
        // in the background or with the screen off, so the system may not take its renderer first
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        web.setBackgroundColor(Color.parseColor("#111214"))
        // a WebView ignores its own padding, so the frame around it keeps the page clear of the
        // status bar, the navigation bar and the keyboard
        val frame = android.widget.FrameLayout(this)
        frame.addView(web, android.widget.FrameLayout.LayoutParams(-1, -1))
        // the strip behind the status bar takes the colour of the top of the page (set from the page)
        val root = android.widget.FrameLayout(this)
        root.setBackgroundColor(Color.parseColor("#111214"))
        statusStrip = android.view.View(this)
        statusStrip.setBackgroundColor(Color.parseColor("#111214"))
        root.addView(frame, android.widget.FrameLayout.LayoutParams(-1, -1))
        root.addView(statusStrip, android.widget.FrameLayout.LayoutParams(-1, 0, android.view.Gravity.TOP))
        // and the strip behind the navigation bar (gesture handle) takes the colour of the bottom of the page
        navStrip = android.view.View(this)
        navStrip.setBackgroundColor(Color.parseColor("#111214"))
        root.addView(navStrip, android.widget.FrameLayout.LayoutParams(-1, 0, android.view.Gravity.BOTTOM))
        rootView = root
        setContentView(root)
        // the wide/phone choice needs the real width: ask for the insets again whenever it changes (rotation, split screen)
        root.addOnLayoutChangeListener { v, l, _, r, _, ol, _, or_, _ -> if (r - l != or_ - ol) ViewCompat.requestApplyInsets(v) }
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val d = resources.displayMetrics.density
            // the wide (desktop) layout from 900 CSS px has no room for the bars: there the frame keeps them clear as before
            val wide = root.width > 0 && (root.width - bars.left - bars.right) / d >= 900f
            if (wide) {
                frame.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
                safeTop = 0f
                safeBottom = 0f
            } else {
                // phone: only the keyboard pushes the page up; behind the system bars the page itself is drawn
                frame.setPadding(bars.left, 0, bars.right, ime.bottom)
                safeTop = bars.top / d
                safeBottom = if (ime.bottom > 0) 0f else bars.bottom / d
            }
            statusStrip.layoutParams = (statusStrip.layoutParams as android.widget.FrameLayout.LayoutParams).apply { height = if (wide) bars.top else 0 }
            navStrip.layoutParams = (navStrip.layoutParams as android.widget.FrameLayout.LayoutParams).apply { height = if (wide) bars.bottom else 0 }
            pushSafeArea()
            WindowInsetsCompat.CONSUMED
        }

        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            allowFileAccess = true
        }
        // the volume keys always change the music volume here, also between two songs (not the ringer)
        volumeControlStream = android.media.AudioManager.STREAM_MUSIC
        web.addJavascriptInterface(Bridge(), "MusikAndroid")
        audio.registerAudioDeviceCallback(deviceCallback, main)
        web.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String?) {
                // back from the app never leads to the "Starting local server" screen again
                if (clearAfterDevice && url != null && url.startsWith(DeviceServer.ORIGIN + "/")) {
                    clearAfterDevice = false
                    view.clearHistory()
                }
                pushSafeArea()
            }
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                pageUrl = url ?: ""
                // every page starts with light system icons (the pages are dark); the app page re-picks them from its colours
                androidx.core.view.WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = false
                    isAppearanceLightNavigationBars = false
                }
                // and dark strips under them (only visible in the wide layout) until the page reports its colours
                statusStrip.setBackgroundColor(Color.parseColor("#111214"))
                navStrip.setBackgroundColor(Color.parseColor("#111214"))
                trustedPage = url != null && isTrusted(Uri.parse(url))
                devicePage = trustedPage && url != null && url.startsWith(DeviceServer.ORIGIN + "/")
                // back to the connect page while the server starts: the start no longer opens it
                if (url != null && url.startsWith("file:///android_asset/connect.html")) selection.incrementAndGet()
                // a new page steers no other device yet: the volume keys are the phone's own again
                remoteVol = false
                // a new page never inherits "screen stays on" from the room of the page before
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (isTrusted(request.url)) return false
                // Spotify sign-in runs inside the app and comes back to the server address
                val host = request.url.host ?: ""
                // but a song, album or artist page of Spotify opens in the Spotify app, so this page (and the player) stays
                if ((host == "spotify.com" || host.endsWith(".spotify.com")) && host != "open.spotify.com") return false
                if (!request.isForMainFrame) return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && !request.url.toString().startsWith("file:")) openBest()
            }

            // the system took the page's renderer away: without this the whole app (and the music) would end.
            // The music plays on in the service; the page is built again and takes the queue back from it.
            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                if (view !== web || pageGone) return true
                pageGone = true
                goneOrigin = view.url?.let { Uri.parse(it) }?.takeIf { (it.scheme == "http" || it.scheme == "https") && isTrusted(it) }?.let { "${it.scheme}://${it.authority}" }
                main.removeCallbacks(ticker)
                (view.parent as? android.view.ViewGroup)?.removeView(view)
                view.destroy()
                main.post { if (!isFinishing && !isDestroyed) recreate() }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            // Spotify's player needs protected media (Widevine); nothing else is granted
            override fun onPermissionRequest(request: PermissionRequest) {
                val want = request.resources.filter { it == PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID }
                if (want.isNotEmpty()) request.grant(want.toTypedArray()) else request.deny()
            }

            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: WebChromeClient.FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(arrayOf())
                fileCallback = callback
                // the page says what it wants: a picture (cover, profile, background), a photo from the camera, or music
                // one MIME type is passed on as it is; file endings or several types open everything, the page checks the file
                val accept = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }
                val type = when {
                    accept.isEmpty() -> "*/*"
                    accept.size == 1 && accept[0].contains('/') -> accept[0]
                    else -> "*/*"
                }
                val many = params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
                val pick = { runCatching { if (many) pickFiles.launch(type) else pickOne.launch(type) }.onFailure { fileCallback?.onReceiveValue(arrayOf()); fileCallback = null } }
                if (params.isCaptureEnabled && type.startsWith("image")) {
                    val dir = java.io.File(cacheDir, "camera").apply { mkdirs() }
                    dir.listFiles()?.forEach { it.delete() }
                    val f = java.io.File(dir, "cover-${System.currentTimeMillis()}.jpg")
                    val u = runCatching { FileProvider.getUriForFile(this@MainActivity, "$packageName.files", f) }.getOrNull()
                    if (u != null) {
                        photoUri = u
                        // no camera app: the normal picture picker instead
                        runCatching { takePhoto.launch(u) }.onFailure { photoUri = null; pick() }
                        return true
                    }
                }
                pick()
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (pageGone) return
                web.evaluateJavascript("(window.musikBack ? window.musikBack() : false)") { r ->
                    if (r != "true" && !pageGone) {
                        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
                    }
                }
            }
        })

        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !prefs.getBoolean("askedNotif", false)
        ) {
            // asked once: a "no" stays a no until the user asks for it again in the settings
            prefs.edit().putBoolean("askedNotif", true).apply()
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }

        val server = prefs.getString("server", null)
        // after a lost renderer nothing was saved: the page loads fresh and takes the queue back
        val restored = savedInstanceState != null && web.restoreState(savedInstanceState) != null
        // after a lost renderer: the same address as before (the offline server too), not a new pick,
        // so the page matches the queue the service still plays
        // only while it is still one of our addresses (the settings may have changed meanwhile)
        val before = savedInstanceState?.getString("goneOrigin")?.takeIf { isTrusted(Uri.parse(it)) }
        if (!restored) {
            when {
                before == LOCAL -> openLocal()
                before == DeviceServer.ORIGIN -> openDevice()
                before != null -> web.loadUrl("$before/")
                DeviceServer.isOn(this) -> openDevice()
                server == null -> showConnect("")
                else -> openBest()
            }
        }

        connectController()
        main.post(ticker)
        // not again after the screen was rebuilt or the app was opened from the recent apps
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) playFromSearch(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        playFromSearch(intent)
    }

    /** "Hey Google, play … on Streyn" (Gemini, Google Assistant and other assistants): the player looks the music up
     *  on the server itself (see PlaybackService), so it also starts while the page is still loading. */
    private fun playFromSearch(i: Intent?) {
        if (i?.action != android.provider.MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH) return
        // handled once: turning the phone must not search again
        i.action = Intent.ACTION_MAIN
        val q = i.getStringExtra(android.app.SearchManager.QUERY)?.take(200) ?: ""
        val item = MediaItem.Builder()
            .setMediaId("voice")
            .setRequestMetadata(MediaItem.RequestMetadata.Builder().setSearchQuery(q).build())
            .build()
        withController { c ->
            c.setMediaItem(item)
            c.prepare()
            c.play()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!pageGone) web.saveState(outState)
        else goneOrigin?.let { outState.putString("goneOrigin", it) }
    }

    /** Address of the page in the main frame, for the bridge (web.url may only be read on the main thread). */
    @Volatile private var pageUrl = ""
    /** Whether the page shown in the main frame is one of ours; set when a page starts loading. */
    @Volatile private var trustedPage = false
    /** The page is the server on the phone (it may ask for the key to create the first account). */
    @Volatile private var devicePage = false
    private var clearAfterDevice = false

    /** The app's own pages, the server, the address for on the go and the server on the phone. Compared by exact origin, not by prefix. */
    private fun isTrusted(u: Uri): Boolean {
        if (u.scheme == "file") return u.path?.startsWith("/android_asset/") == true
        fun same(base: String?): Boolean {
            if (base == null) return false
            val b = Uri.parse(base)
            return b.scheme.equals(u.scheme, true) && b.host.equals(u.host, true) && portOf(b) == portOf(u)
        }
        return same(LOCAL) || (DeviceServer.isOn(this) && same(DeviceServer.ORIGIN)) || same(prefs.getString("server", null)) || same(prefs.getString("remote", null)) ||
            (StreynNet.target(this) != null && same(StreynNet.ORIGIN))
    }
    private fun portOf(u: Uri): Int = if (u.port != -1) u.port else if (u.scheme.equals("https", true)) 443 else 80

    /** Home address first, then the address for on the go (Tailscale) that the server told us about, then
     *  Streyn's own Tailscale connection when neither answers (no Tailscale app needed). */
    private var lastOpen = 0L
    /** Raised by every choice of a page (offline, connect page): a probe started before it does not navigate any more. */
    private val selection = java.util.concurrent.atomic.AtomicInteger()
    private fun openBest() {
        if (DeviceServer.isOn(this)) return openDevice()
        val now = System.currentTimeMillis()
        if (now - lastOpen < 8000) return showConnect("offline")
        val first = lastOpen == 0L
        lastOpen = now
        val server = prefs.getString("server", null) ?: return showConnect("")
        val remote = prefs.getString("remote", null)
        // fast start: open the address that worked last time right away; only if it fails, look again
        val last = prefs.getString("lastTarget", null)
        if (first && last != null && last != StreynNet.ORIGIN && (last == server || last == remote)) {
            lastOpen = now - 8000 // a failure right after this may look again at once
            return web.loadUrl("$last/")
        }
        if (web.url.isNullOrEmpty() || web.url == "about:blank") web.loadUrl("file:///android_asset/loading.html")
        val gen = selection.get()
        thread {
            // home and on-the-go address are asked at the same time, the first good answer wins
            val pool = java.util.concurrent.Executors.newFixedThreadPool(3)
            val done = java.util.concurrent.ExecutorCompletionService<String?>(pool)
            val tries = listOfNotNull(server, remote).distinct()
            // the own connection gets going a moment later: at home or with a Tailscale app it is never started
            val own = StreynNet.worthTrying(this)
            if (own) done.submit {
                val head = if (last == StreynNet.ORIGIN) 0L else 2500L
                Thread.sleep(head)
                if (StreynNet.ensure(this) && probe(StreynNet.ORIGIN, 8000).first == "ok") StreynNet.ORIGIN else null
            }
            tries.forEach { o ->
                done.submit {
                    val (state, rem) = probe(o, if (o == server) 3000 else 6000)
                    // only the home server tells the address for on the go. Saved on the main thread like connect(),
                    // and only while this check still counts and its server is still the chosen one
                    if (state == "ok" && o == server && rem != null && rem != server) main.post {
                        if (gen == selection.get() && prefs.getString("server", null) == server) prefs.edit().putString("remote", rem).apply()
                    }
                    if (state == "ok") o else null
                }
            }
            var target: String? = null
            repeat(tries.size + if (own) 1 else 0) {
                if (target == null) target = runCatching { done.take().get() }.getOrNull()
            }
            pool.shutdownNow()
            // home address or Tailscale app works: the own connection rests, unless songs still come through it
            if (target != null && target != StreynNet.ORIGIN) main.post { if (!playingThroughNet()) StreynNet.release() }
            // another page was chosen meanwhile (offline, connect page): that choice stays
            if (gen != selection.get()) return@thread
            target?.let { prefs.edit().putString("lastTarget", it).apply() }
            when {
                target == StreynNet.ORIGIN -> main.post {
                    // the page behind the own connection is a new address for the browser: it gets the session along
                    val a = StreynNet.takeAuth(this)
                    if (gen == selection.get() && !pageGone) web.loadUrl("$target/" + if (a != null) "#/?auth=$a" else "")
                }
                target != null -> main.post { if (gen == selection.get() && !pageGone) web.loadUrl("$target/") }
                // no server: the playlists kept on this phone, like Spotify's offline mode
                hasOffline() -> openLocal()
                else -> main.post { if (gen == selection.get()) showConnect("offline") }
            }
        }
    }

    // ---- offline mode: the Streyn server runs on the phone itself (libmusikserver.so) and keeps copies of playlists
    private val offKey by lazy {
        prefs.getString("offKey", null) ?: java.util.UUID.randomUUID().toString().replace("-", "").also { prefs.edit().putString("offKey", it).apply() }
    }
    private fun offBinary(): File = File(applicationInfo.nativeLibraryDir, "libmusikserver.so")
    private fun hasOffline(): Boolean = offBinary().exists() && (File(filesDir, "offline/data/streyn.db").exists() || File(filesDir, "offline/data/musik.db").exists())

    @Synchronized private fun ensureLocal(): Boolean {
        if (localUp()) return true
        val bin = offBinary()
        if (!bin.exists()) return false
        val dir = File(filesDir, "offline").apply { mkdirs() }
        runCatching { proc?.destroy() }
        proc = runCatching {
            ProcessBuilder(bin.absolutePath).directory(dir).redirectErrorStream(true).redirectOutput(File(dir, "server.log")).apply {
                environment().putAll(mapOf(
                    "STREYN_OFFLINE" to "1", "STREYN_KEY" to offKey, "HOST" to "127.0.0.1", "PORT" to LOCAL_PORT.toString(),
                    "DATA_DIR" to File(dir, "data").absolutePath, "MUSIC_DIRS" to File(dir, "music").absolutePath,
                    "SCAN_INTERVAL" to "0", "SERVER_NAME" to "Streyn"
                ))
            }.start()
        }.getOrNull() ?: return false
        repeat(40) {
            if (localUp()) return true
            Thread.sleep(150)
        }
        return false
    }
    private fun localUp(): Boolean = runCatching {
        val c = URL("$LOCAL/api/info").openConnection() as HttpURLConnection
        c.connectTimeout = 400
        c.readTimeout = 800
        c.inputStream.bufferedReader().use { it.readText() }.contains("\"offline\":true")
    }.getOrDefault(false)

    private fun openLocal() {
        val gen = selection.incrementAndGet()
        thread {
            val ok = ensureLocal()
            main.post {
                if (gen != selection.get() || pageGone) return@post
                if (ok) web.loadUrl("$LOCAL/") else showConnect("offline")
            }
        }
    }

    /** "On this device": starts the server on the phone (see DeviceServer) and opens it. If that takes a moment,
     *  the loading screen says "Starting local server". */
    private fun openDevice() {
        val gen = selection.incrementAndGet()
        var opened = false
        // the loading screen only when the start takes a moment
        main.postDelayed({
            if (!opened && gen == selection.get() && !pageGone) {
                clearAfterDevice = true
                web.loadUrl("file:///android_asset/loading.html?local=1")
            }
        }, 250)
        thread {
            val ok = DeviceServer.ensure(applicationContext)
            main.post {
                opened = true
                if (gen != selection.get() || pageGone) return@post
                if (ok) web.loadUrl("${DeviceServer.ORIGIN}/") else showConnect("local")
            }
        }
    }

    /** A call to the server on the phone; the app adds the key and looks up the server's address (the server has no DNS on Android). */
    private fun localCall(method: String, path: String, body: String): String {
        // only the offline API: no "." or ".." segments or backslashes that could lead to another endpoint
        val segs = runCatching { Uri.parse("$LOCAL$path").pathSegments }.getOrNull() ?: return ""
        if (!path.startsWith("/api/offline/") || path.contains('\\') || segs.any { it == "." || it == ".." }) return ""
        if (!ensureLocal()) return ""
        var data = body
        if (path == "/api/offline/add") runCatching {
            val o = JSONObject(body)
            val host = Uri.parse(o.optString("server")).host
            if (!host.isNullOrEmpty()) o.put("ip", java.net.InetAddress.getByName(host).hostAddress)
            data = o.toString()
        }
        return runCatching {
            val c = URL("$LOCAL$path").openConnection() as HttpURLConnection
            c.requestMethod = method
            c.connectTimeout = 3000
            c.readTimeout = 15000
            c.setRequestProperty("x-musik-key", offKey)
            if (data.isNotEmpty()) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(data.toByteArray()) }
            }
            (if (c.responseCode < 400) c.inputStream else c.errorStream).bufferedReader().use { it.readText() }
        }.getOrDefault("")
    }

    private fun showConnect(error: String) {
        if (pageGone) return
        val server = Uri.encode(if (DeviceServer.isOn(this)) "" else prefs.getString("server", "") ?: "")
        web.loadUrl("file:///android_asset/connect.html?server=$server&error=$error")
    }

    private fun connectController() {
        val token = SessionToken(this, ComponentName(this, PlaybackService::class.java))
        val future = MediaController.Builder(this, token)
            .setListener(object : MediaController.Listener {
                // the session went away (service stopped or released): connect again, so the buttons keep working
                override fun onDisconnected(c: MediaController) {
                    main.post {
                        if (controller !== c || isFinishing || isDestroyed) return@post
                        c.removeListener(playerListener)
                        controller = null
                        // edits sent to the old connection never come back
                        ownPending = 0
                        MediaController.releaseFuture(controllerFuture)
                        connectController()
                    }
                }
            })
            .buildAsync()
        controllerFuture = future
        future.addListener({
            if (isFinishing || isDestroyed) return@addListener
            val c = runCatching { future.get() }.getOrNull()
            if (c == null) {
                // the connection failed: try again shortly, the commands of the page wait meanwhile
                main.postDelayed({ if (!isFinishing && !isDestroyed && controllerFuture === future) connectController() }, 1000)
                return@addListener
            }
            controller = c
            ownPending = 0
            c.addListener(playerListener)
            pending.forEach { it(c) }
            pending.clear()
            announce(c)
        }, MoreExecutors.directExecutor())
    }

    /** Tells the page what the background player holds: a session that was already playing (app reopened),
     *  then "ready", after which the page may bring back the last song itself when the player was empty. */
    private fun announce(c: MediaController) {
        // a reloaded page: a queue from the car or an assistant is handed over again
        adoptExternal(c)
        if (c.mediaItemCount > 0) {
            emit(JSONObject().put("type", "index").put("index", c.currentMediaItemIndex).put("reason", "restore").put("count", c.mediaItemCount))
            emit(JSONObject().put("type", "playing").put("playing", c.isPlaying))
            // also when paused: the page shows where the song stands, not 0:00
            emitTime(c)
        }
        emit(JSONObject().put("type", "ready").put("count", c.mediaItemCount))
    }

    private fun withController(action: (MediaController) -> Unit) {
        main.post {
            val c = controller
            // a connection that is going away would drop the command: it waits for the new one instead
            if (c != null && c.isConnected) action(c) else pending.add(action)
        }
    }

    /** Queue changes the page made itself that the player has not reported back yet: their echoes are skipped,
     *  every other change (a start from the car or an assistant) is handed over. */
    private var ownPending = 0
    private var ownAt = 0L
    private fun ownChange() {
        ownPending++
        ownAt = android.os.SystemClock.uptimeMillis()
    }
    /** True when this change is the echo of the page's own edit. */
    private fun ownEcho(): Boolean {
        // an edit that never came back (nothing changed) must not swallow later changes
        if (ownPending > 0 && android.os.SystemClock.uptimeMillis() - ownAt > 5000) ownPending = 0
        if (ownPending == 0) return false
        ownPending--
        return true
    }
    /** A queue started by Android Auto or an assistant carries the songs in the app's own form: the page takes it over.
     *  Every new start from outside counts, also the same list again; the page's own edits (remove, move) do not. */
    private fun adoptExternal(c: MediaController) {
        val n = c.mediaItemCount
        if (n == 0) return
        val servers = pageServers() ?: return
        val tracks = JSONArray()
        for (k in 0 until n) {
            val item = c.getMediaItemAt(k)
            // a queue of the page itself (its songs carry no such data) is left alone
            val t = item.mediaMetadata.extras?.getString(StreynLibrary.EXTRA_TRACK)
                ?.let { raw -> runCatching { JSONObject(raw) }.getOrNull() } ?: return
            // songs of another server (the app was switched to a different one) are never shown to this page
            val from = item.requestMetadata.extras?.getString(StreynLibrary.EXTRA_ORIGIN)?.let { Uri.parse(it) } ?: return
            if (servers.none { sameServer(it, from) }) return
            tracks.put(t)
        }
        emit(JSONObject().put("type", "adopt").put("items", tracks).put("index", c.currentMediaItemIndex))
    }

    /** The server of the page shown now, with its other address (home / on the go) when it is the home server. */
    private fun pageServers(): List<Uri>? {
        val page = web.url?.let { Uri.parse(it) }?.takeIf { it.scheme == "http" || it.scheme == "https" } ?: return null
        val pair = listOfNotNull(prefs.getString("server", null), prefs.getString("remote", null),
            StreynNet.ORIGIN.takeIf { StreynNet.target(this) != null })
            .filter { it.isNotEmpty() }.map { Uri.parse(it) }
        return if (pair.any { sameServer(it, page) }) pair + page else listOf(page)
    }
    /** Songs are playing right now from the own connection's address. */
    private fun playingThroughNet(): Boolean {
        val c = controller ?: return false
        if (!c.isPlaying) return false
        val o = c.currentMediaItem?.requestMetadata?.extras?.getString(StreynLibrary.EXTRA_ORIGIN) ?: return web.url?.startsWith(StreynNet.ORIGIN) == true
        return o.startsWith(StreynNet.ORIGIN)
    }
    private fun sameServer(a: Uri, b: Uri) =
        a.scheme.equals(b.scheme, true) && a.host.equals(b.host, true) && portOf(a) == portOf(b)

    private val playerListener = object : Player.Listener {
        override fun onTimelineChanged(timeline: androidx.media3.common.Timeline, reason: Int) {
            if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED && !ownEcho()) controller?.let { adoptExternal(it) }
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            val c = controller ?: return
            // the crossfade's own switch to exactly this song (taken once): it ran into it, nobody skipped
            val xfade = reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK && PlaybackService.crossfadeTo == c.currentMediaItemIndex &&
                android.os.SystemClock.elapsedRealtime() - PlaybackService.crossfadeAt < 3_000
            PlaybackService.crossfadeTo = -1
            val r = when {
                reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO -> "ended"
                reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT -> "repeat"
                xfade -> "ended"
                else -> "user"
            }
            emit(JSONObject().put("type", "index").put("index", c.currentMediaItemIndex).put("reason", r))
            emitTime(c)
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            emit(JSONObject().put("type", "playing").put("playing", isPlaying))
        }

        override fun onPlaybackStateChanged(state: Int) {
            val c = controller ?: return
            emit(JSONObject().put("type", "buffering").put("buffering", state == Player.STATE_BUFFERING))
            if (state == Player.STATE_ENDED) {
                emit(JSONObject().put("type", "index").put("index", c.currentMediaItemIndex).put("reason", "end"))
                emit(JSONObject().put("type", "playing").put("playing", false))
            }
            if (state == Player.STATE_READY) emitTime(c)
        }

        override fun onPlayerError(error: PlaybackException) {
            // the service tries again or moves on by itself (also while this screen is gone); only tell the page
            // a missing song is reported by the service itself (onNotice), as the skip clears this error
            if (!PlaybackService.isMissing(error)) emit(JSONObject().put("type", "error").put("message", error.errorCodeName))
        }
    }

    private fun emitTime(c: MediaController) {
        val dur = if (c.duration > 0) c.duration / 1000.0 else 0.0
        emit(JSONObject().put("type", "time").put("position", c.currentPosition / 1000.0).put("duration", dur))
    }

    // ---- app update: download the latest APK from the release page and hand it to the installer
    private fun updState(s: String, pct: Int = 0) {
        main.post { if (!pageGone) web.evaluateJavascript("window.musikAppUpdate && window.musikAppUpdate(${JSONObject.quote(s)}, $pct)", null) }
    }

    private fun downloadAndInstall() {
        // one update at a time: a second tap must not write over the file the installer is about to read
        if (!updating.compareAndSet(false, true)) return
        try { downloadAndInstallOnce() } finally { updating.set(false) }
    }

    private fun downloadAndInstallOnce() {
        if (!packageManager.canRequestPackageInstalls()) {
            updState("permission")
            main.post { runCatching { startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName"))) } }
            return
        }
        try {
            val dir = File(cacheDir, "updates").apply { mkdirs() }
            // a file of its own for each download; older ones are not needed by any installer any more
            dir.listFiles()?.forEach { if (it.name.startsWith("Streyn") && it.name.endsWith(".apk")) it.delete() }
            val out = File(dir, "Streyn-${System.currentTimeMillis()}.apk")
            var url = URL("https://github.com/Labtoso/Musik/releases/latest/download/Streyn.apk")
            lateinit var conn: HttpURLConnection
            var hops = 0
            while (true) {
                conn = url.openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = false
                conn.connectTimeout = 15000
                conn.readTimeout = 30000
                conn.setRequestProperty("User-Agent", "Streyn-Android")
                val code = conn.responseCode
                if (code in 300..399 && hops < 8) {
                    url = URL(url, conn.getHeaderField("Location"))
                    conn.disconnect()
                    hops++
                    continue
                }
                if (code != 200) throw IllegalStateException("http $code")
                break
            }
            val total = conn.contentLengthLong
            updState("download", 0)
            conn.inputStream.use { inp ->
                out.outputStream().use { o ->
                    val buf = ByteArray(64 * 1024)
                    var done = 0L
                    var last = -1
                    while (true) {
                        val n = inp.read(buf)
                        if (n < 0) break
                        o.write(buf, 0, n)
                        done += n
                        if (total > 0) {
                            val p = (done * 100 / total).toInt()
                            if (p != last) { last = p; updState("download", p) }
                        }
                    }
                }
            }
            conn.disconnect()
            if (out.length() < 1_000_000 || (total > 0 && out.length() != total)) throw IllegalStateException("short download")
            // an app signed with another key can't be installed over this one: say so instead of a silent failure
            if (!sameSigner(out)) { updState("signature"); return }
            updState("install")
            val uri = FileProvider.getUriForFile(this, "$packageName.files", out)
            val i = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            main.post { runCatching { startActivity(i) }.onFailure { updState("error") } }
        } catch (e: Exception) {
            updState("error")
        }
    }

    private val updating = java.util.concurrent.atomic.AtomicBoolean(false)

    private fun signers(info: android.content.pm.PackageInfo?): Set<String> {
        val si = info?.signingInfo ?: return emptySet()
        val list = if (si.hasMultipleSigners()) si.apkContentsSigners else si.signingCertificateHistory
        return list?.map { java.util.Arrays.hashCode(it.toByteArray()).toString() }?.toSet() ?: emptySet()
    }

    @Suppress("DEPRECATION")
    private fun sameSigner(apk: File): Boolean = runCatching {
        if (Build.VERSION.SDK_INT < 28) return@runCatching true
        val flag = PackageManager.GET_SIGNING_CERTIFICATES
        val mine = signers(packageManager.getPackageInfo(packageName, flag))
        val theirs = signers(packageManager.getPackageArchiveInfo(apk.absolutePath, flag))
        mine.isEmpty() || theirs.isEmpty() || mine.intersect(theirs).isNotEmpty()
    }.getOrDefault(true)

    private fun emit(o: JSONObject) {
        val js = "window.__musikNative && window.__musikNative(${JSONObject.quote(o.toString())})"
        main.post { if (!pageGone) web.evaluateJavascript(js, null) }
    }

    /** The queue from the page; invalid JSON gives null. Every entry is kept, so indices stay the
     *  same as in the page's queue; an entry without an address simply fails to play and is skipped. */
    private fun toItems(json: String): List<MediaItem>? {
        val arr = runCatching { JSONArray(json) }.getOrElse {
            emit(JSONObject().put("type", "error").put("message", "BAD_QUEUE"))
            return null
        }
        return (0 until arr.length()).map { i ->
            val o = arr.optJSONObject(i) ?: JSONObject()
            val url = o.optString("url")
            val uri = if (url.isEmpty()) Uri.EMPTY else Uri.parse(url)
            val art = o.optString("artwork")
            val meta = MediaMetadata.Builder()
                .setTitle(o.optString("title"))
                .setArtist(o.optString("artist"))
                .setAlbumTitle(o.optString("album"))
                .setIsPlayable(true)
                .setIsBrowsable(false)
                .apply { if (art.isNotEmpty()) setArtworkUri(Uri.parse(art)) }
                // podcast episodes do not crossfade
                .apply { if (o.optBoolean("pod")) setExtras(android.os.Bundle().apply { putBoolean("pod", true) }) }
                .build()
            MediaItem.Builder()
                .setMediaId(o.optString("id", i.toString()))
                .setUri(uri)
                .setMediaMetadata(meta)
                .setRequestMetadata(MediaItem.RequestMetadata.Builder().setMediaUri(uri).build())
                .build()
        }
    }

    private fun normalize(input: String): String? {
        var s = input.trim()
        if (s.isEmpty()) return null
        if (!s.matches(Regex("^https?://.*", RegexOption.IGNORE_CASE))) s = "http://$s"
        return runCatching {
            val u = Uri.parse(s)
            val host = u.host ?: return null
            val scheme = u.scheme?.lowercase() ?: return null
            var port = u.port
            if (port == -1 && scheme == "http" && !host.matches(Regex(".*\\.[a-zA-Z]{2,}$"))) port = 8484
            "$scheme://$host" + (if (port != -1) ":$port" else "")
        }.getOrNull()
    }

    /** State of a server and the address for on the go it reports. Changes no settings. */
    private fun probe(origin: String, timeout: Int = 6000): Pair<String, String?> = runCatching {
        val conn = URL("$origin/api/info").openConnection() as HttpURLConnection
        conn.connectTimeout = timeout
        conn.readTimeout = timeout
        val text = conn.inputStream.bufferedReader().use { it.readText() }
        val info = JSONObject(text)
        if (info.optString("app") == "musik") {
            val remote = info.optString("remote", "").trimEnd('/')
            "ok" to remote.takeIf { it.startsWith("http") }
        } else "notmusik" to null
    }.getOrElse { "offline" to null }

    /** True while the page steers another device of the account (Streyn Connect): the volume keys go there. */
    @Volatile private var remoteVol = false

    /**
     * The volume keys, handled here before the page and the media session see them: one press is exactly one
     * step of the music volume, straight away (before, the key went through the window and the media session
     * routing of the system, which could lag and then apply two presses at once).
     * During a call or while it rings, the system keeps them (call and ringer volume).
     */
    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        val code = event.keyCode
        if (code != android.view.KeyEvent.KEYCODE_VOLUME_UP && code != android.view.KeyEvent.KEYCODE_VOLUME_DOWN) return super.dispatchKeyEvent(event)
        if (event.action == android.view.KeyEvent.ACTION_UP) {
            // only the release of a press handled here; one the system got goes back to it as a pair
            if (volKeyDown != code) return super.dispatchKeyEvent(event)
            volKeyDown = -1
            return true
        }
        if (event.action != android.view.KeyEvent.ACTION_DOWN || event.isCanceled) return super.dispatchKeyEvent(event)
        if (event.repeatCount == 0) volKeyDown = if (audio.mode == android.media.AudioManager.MODE_NORMAL) code else -1
        if (volKeyDown != code) return super.dispatchKeyEvent(event)
        val up = code == android.view.KeyEvent.KEYCODE_VOLUME_UP
        if (remoteVol && trustedPage && !pageGone) {
            // the page changes the steered device's volume without this key waiting for it (a held key: every other repeat,
            // so it does not race through); if the page steers nothing any more it hands the step back (phoneVolume)
            if (event.repeatCount % 2 == 0) web.evaluateJavascript("window.musikVolKey && window.musikVolKey(${if (up) 1 else -1})", null)
        } else phoneVolume(up)
        return true
    }
    /** The volume key whose press was handled here (its release belongs to it too), -1 = none. */
    private var volKeyDown = -1

    private fun phoneVolume(up: Boolean) = runCatching {
        audio.adjustStreamVolume(
            android.media.AudioManager.STREAM_MUSIC,
            if (up) android.media.AudioManager.ADJUST_RAISE else android.media.AudioManager.ADJUST_LOWER,
            android.media.AudioManager.FLAG_SHOW_UI
        )
    }

    inner class Bridge {
        @JavascriptInterface fun setRemoteVolume(on: Boolean) { if (trustedPage) remoteVol = on }
        /** A volume key step the page handed back (it steers no other device any more). */
        @JavascriptInterface fun phoneVolume(up: Boolean) { if (trustedPage) main.post { this@MainActivity.phoneVolume(up) } }
        @JavascriptInterface fun setQueue(json: String, index: Int, posMs: Long, autoplay: Boolean) {
            val items = toItems(json) ?: return
            withController { c ->
                ownChange()
                c.setMediaItems(items, index.coerceIn(0, maxOf(0, items.size - 1)), posMs)
                c.prepare()
                c.playWhenReady = autoplay
            }
        }
        @JavascriptInterface fun insert(at: Int, json: String) {
            val items = toItems(json) ?: return
            withController { c -> if (items.isNotEmpty()) { ownChange(); c.addMediaItems(at.coerceIn(0, c.mediaItemCount), items) } }
        }
        @JavascriptInterface fun remove(i: Int) = withController { c -> if (i in 0 until c.mediaItemCount) { ownChange(); c.removeMediaItem(i) } }
        @JavascriptInterface fun move(from: Int, to: Int) = withController { c ->
            if (from != to && from in 0 until c.mediaItemCount && to in 0 until c.mediaItemCount) { ownChange(); c.moveMediaItem(from, to) }
        }
        @JavascriptInterface fun jump(i: Int) = withController { c ->
            if (i in 0 until c.mediaItemCount) {
                c.seekToDefaultPosition(i)
                c.prepare()
                c.play()
            }
        }
        @JavascriptInterface fun play() = withController { c ->
            if (c.playbackState == Player.STATE_IDLE || c.playbackState == Player.STATE_ENDED) {
                if (c.playbackState == Player.STATE_ENDED) c.seekToDefaultPosition(0)
                c.prepare()
            }
            c.play()
        }
        @JavascriptInterface fun pause() = withController { c -> c.pause() }
        @JavascriptInterface fun seek(ms: Long) = withController { c -> c.seekTo(ms) }
        @JavascriptInterface fun next() = withController { c -> if (c.hasNextMediaItem()) c.seekToNextMediaItem() }
        @JavascriptInterface fun prev() = withController { c ->
            if (c.currentMediaItemIndex > 0) c.seekToDefaultPosition(c.currentMediaItemIndex - 1) else c.seekTo(0)
        }
        @JavascriptInterface fun setVolume(v: Double) {
            val vol = v.toFloat().coerceIn(0f, 1f)
            // the service keeps this as the user's volume, also while the music is lowered for another app
            prefs.edit().putFloat("userVol", vol).apply()
            withController { c -> c.volume = vol }
        }
        // podcasts: 0.5x to 3x, the pitch stays (songs always get 1x from the page)
        @JavascriptInterface fun setSpeed(v: Double) = withController { c -> c.setPlaybackSpeed(v.toFloat().coerceIn(0.5f, 3f)) }
        @JavascriptInterface fun setRepeat(mode: String) = withController { c ->
            c.repeatMode = when (mode) {
                "one" -> Player.REPEAT_MODE_ONE
                "all" -> Player.REPEAT_MODE_ALL
                else -> Player.REPEAT_MODE_OFF
            }
        }
        // Visualizer: the player hands a copy of the sound it decodes (VizTap), no permission needed
        @JavascriptInterface fun vizStart() { VizTap.wanted = true }
        /** Settings "ask again": forget every "no" so the app asks once more. */
        @JavascriptInterface fun resetAsks() = main.post {
            prefs.edit().remove("askedNotif").remove("askedBt").apply()
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                prefs.edit().putBoolean("askedNotif", true).apply()
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
            }
        }
        /** Rough time (ms) from the player to the ear, so the visualizer can wait for Bluetooth. */
        /** The page has loaded and asks again what the background player holds (the first answer may have come too early). */
        @JavascriptInterface fun resync() = withController { c -> announce(c) }
        /** The song and position the player was at last ({id, i, pos, at}), also after the app was closed completely. */
        /** The server and session for Android Auto and voice assistants (empty token = signed out). Only from Streyn's own pages. */
        @JavascriptInterface fun setCarAuth(server: String, token: String, q: String) {
            if (!trustedPage) return
            val origin = server.trim().trimEnd('/')
            val ok = token.isNotEmpty() && runCatching { isTrusted(Uri.parse(origin)) }.getOrDefault(false)
            // older versions kept the session in the main preferences, which are backed up
            prefs.edit().remove("carServer").remove("carToken").remove("carQ").apply()
            getSharedPreferences(StreynLibrary.PREFS, MODE_PRIVATE).edit().apply {
                if (ok) putString("carServer", origin).putString("carToken", token).putString("carQ", q.take(8))
                else remove("carServer").remove("carToken")
            }.apply()
        }
        @JavascriptInterface fun lastSpot(): String = prefs.getString("lastSpot", "") ?: ""
        @JavascriptInterface fun outLatency(): Int {
            val am = getSystemService(AUDIO_SERVICE) as android.media.AudioManager
            val outs = am.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS)
            val bt = outs.any { it.type == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || (Build.VERSION.SDK_INT >= 31 && it.type == android.media.AudioDeviceInfo.TYPE_BLE_HEADSET) }
            val wired = outs.any { it.type == android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES || it.type == android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET || it.type == android.media.AudioDeviceInfo.TYPE_USB_HEADSET }
            return if (bt && !wired) 220 else 0
        }
        @JavascriptInterface fun vizStop() { VizTap.wanted = false }
        @JavascriptInterface fun vizBands(): String = if (VizTap.wanted) VizTap.bands() else ""
        @JavascriptInterface fun setPlayOptions(json: String) {
            // crossfade and same song volume, picked up by the PlaybackService
            prefs.edit().putString("playopts", json).apply()
        }
        /** Nothing phones: which Glyph lights there are and whether they answer (supported=false elsewhere). */
        @JavascriptInterface fun glyphInfo(): String {
            if (!trustedPage) return "{}"
            GlyphLights.start(applicationContext)
            return GlyphLights.info()
        }
        /** Glyph settings from the app; GlyphLights listens for the key. Only known fields are kept. */
        @JavascriptInterface fun setGlyph(json: String) {
            if (!trustedPage) return
            val i = runCatching { org.json.JSONObject(json) }.getOrNull() ?: return
            val o = org.json.JSONObject()
                .put("on", i.optBoolean("on", true))
                .put("mode", i.optString("mode", "viz").takeIf { it in GlyphLights.MODES } ?: "viz")
                .put("bright", i.optDouble("bright", 0.8).takeIf { it.isFinite() }?.coerceIn(0.05, 1.0) ?: 0.8)
                .put("sens", i.optDouble("sens", 1.0).takeIf { it.isFinite() }?.coerceIn(0.3, 2.5) ?: 1.0)
                .put("flash", i.optBoolean("flash", true))
            prefs.edit().putString("glyph", o.toString()).apply()
            GlyphLights.start(applicationContext)
        }
        @JavascriptInterface fun glyphTest() { if (trustedPage) GlyphLights.test(applicationContext) }
        /** Opens Nothing's list of Glyph Toys, so Streyn can be picked there (Phone (3), (4a) Pro). */
        @JavascriptInterface fun glyphToys() {
            if (!trustedPage) return
            runOnUiThread {
                // Phone (4a) Pro only has the always-on toy picker (the full toy list opens and closes at once
                // there); Phone (3) has both. Older systems have neither: the phone's settings are the way there.
                val aod = "com.nothing.thirdparty.matrix.toys.manager.AodToySelectActivity"
                val list = "com.nothing.thirdparty.matrix.toys.manager.ToysManagerActivity"
                val pickers = if (GlyphLights.is4aPro()) listOf(aod, list) else listOf(list, aod)
                val opened = pickers.any { cls ->
                    val i = android.content.Intent().setComponent(android.content.ComponentName("com.nothing.thirdparty", cls))
                        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                    i.resolveActivity(packageManager) != null && runCatching { startActivity(i) }.isSuccess
                }
                if (!opened) runCatching { startActivity(android.content.Intent(android.provider.Settings.ACTION_SETTINGS).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
        }
        @JavascriptInterface fun setEq(json: String) {
            // PlaybackService listens for this key and applies it to the system equalizer
            prefs.edit().putString("eq", json).apply()
        }
        @JavascriptInterface fun share(title: String, url: String) = main.post {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, title)
                putExtra(Intent.EXTRA_TEXT, if (title.isBlank()) url else "$title\n$url")
            }
            runCatching { startActivity(Intent.createChooser(send, null)) }
        }
        /** Settings → algorithm export: the phone's own save dialog, then the text goes into the picked file. */
        @Suppress("UNUSED_PARAMETER")
        @JavascriptInterface fun saveFile(name: String, mime: String, text: String) {
            if (!trustedPage || text.length > 64 * 1024 * 1024 || pendingSave != null) {
                fileSaved(false)
                return
            }
            main.post {
                pendingSave = text
                val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80).ifEmpty { "streyn.json" }
                runCatching { saveDoc.launch(safe) }.onFailure { pendingSave = null; fileSaved(false) }
            }
        }
        /** Wrapped summary card: a PNG (base64) shared as a picture through the system share sheet. */
        @JavascriptInterface fun shareImage(b64: String, title: String) {
            if (!trustedPage || b64.length > 12_000_000) return
            thread {
                val uri = runCatching {
                    val dir = java.io.File(cacheDir, "share").apply { mkdirs() }
                    // every share its own file (a quick second share must not overwrite one still being read); old ones go
                    val now = System.currentTimeMillis()
                    dir.listFiles()?.filter { now - it.lastModified() > 10 * 60_000 }?.forEach { it.delete() }
                    val f = java.io.File(dir, "streyn-wrapped-$now.png")
                    val tmp = java.io.File(dir, "streyn-wrapped-$now.tmp")
                    tmp.writeBytes(android.util.Base64.decode(b64, android.util.Base64.DEFAULT))
                    if (!tmp.renameTo(f)) error("rename")
                    FileProvider.getUriForFile(this@MainActivity, "$packageName.files", f)
                }.getOrNull() ?: return@thread
                main.post {
                    val send = Intent(Intent.ACTION_SEND).apply {
                        type = "image/png"
                        putExtra(Intent.EXTRA_STREAM, uri)
                        putExtra(Intent.EXTRA_SUBJECT, title)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    runCatching { startActivity(Intent.createChooser(send, null)) }
                }
            }
        }
        /** Chillscreen room open: the screen stays on, only while this app is in front (no wake lock permission). */
        @JavascriptInterface fun keepAwake(on: Boolean) = main.post {
            if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        @JavascriptInterface fun openExternal(url: String) {
            val scheme = Uri.parse(url).scheme?.lowercase()
            if (scheme != "https" && scheme != "http") return
            main.post { runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
        }
        /** Settings → Offline → folder button: the downloaded songs in the system's Files app. */
        @JavascriptInterface fun openOfflineFolder(): Boolean {
            OfflineFiles.dir(filesDir).mkdirs()
            val auth = OfflineFiles.authority(packageName)
            val tries = listOf(
                Intent(Intent.ACTION_VIEW).setDataAndType(android.provider.DocumentsContract.buildRootUri(auth, OfflineFiles.ROOT), "vnd.android.document/root"),
                Intent(Intent.ACTION_VIEW).setDataAndType(android.provider.DocumentsContract.buildDocumentUri(auth, OfflineFiles.ROOT), android.provider.DocumentsContract.Document.MIME_TYPE_DIR),
                Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, android.provider.DocumentsContract.buildRootUri(auth, OfflineFiles.ROOT))
            ).map { it.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK) }
            for (i in tries) {
                if (runCatching { startActivity(i) }.isSuccess) return true
            }
            return false
        }
        @JavascriptInterface fun copy(text: String) {
            main.post {
                val cm = getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager
                cm.setPrimaryClip(android.content.ClipData.newPlainText("Streyn", text))
            }
        }
        @JavascriptInterface fun appVersion(): String =
            runCatching { packageManager.getPackageInfo(packageName, 0).versionName ?: "" }.getOrDefault("")
        @JavascriptInterface fun updateApp() { if (trustedPage) thread { downloadAndInstall() } }
        // only a language the person picked ("lang" of older versions was set without asking)
        @JavascriptInterface fun getLang(): String = prefs.getString("langChosen", "") ?: ""
        @JavascriptInterface fun setLang(lang: String) {
            if (lang == "de" || lang == "en") prefs.edit().putString("langChosen", lang).apply()
        }
        /** Colour of the top of the page (drawn behind the status bar): dark status icons on a light colour. */
        @JavascriptInterface fun setBars(color: String) = main.post {
            val c = runCatching { Color.parseColor(color) }.getOrNull() ?: return@post
            statusStrip.setBackgroundColor(c) // only seen in the wide layout, where the strip has a height
            val lum = (0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)) / 255
            androidx.core.view.WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = lum > 0.6
        }
        /** Colour of the bottom of the page (drawn behind the gesture bar): dark handle on a light colour. */
        @JavascriptInterface fun setNavBar(color: String) = main.post {
            val c = runCatching { Color.parseColor(color) }.getOrNull() ?: return@post
            navStrip.setBackgroundColor(c)
            rootView.setBackgroundColor(c)
            val lum = (0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)) / 255
            androidx.core.view.WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = lum > 0.6
        }
        @JavascriptInterface fun setAccent(name: String) {
            prefs.edit().putString("accent", name).apply()
        }
        /** Where the sound goes right now and what else is connected (headphones, Bluetooth, USB). */
        @JavascriptInterface fun audioDevices(): String = runCatching { outputs().toString() }.getOrDefault("[]")
        /** The system's output picker (Android 12 and newer), otherwise the Bluetooth settings. */
        @JavascriptInterface fun openOutput() = main.post {
            val ok = runCatching {
                if (Build.VERSION.SDK_INT >= 34) {
                    android.media.MediaRouter2.getInstance(this@MainActivity).showSystemOutputSwitcher()
                } else if (Build.VERSION.SDK_INT >= 31) {
                    sendBroadcast(
                        Intent("com.android.systemui.action.LAUNCH_MEDIA_OUTPUT_DIALOG")
                            .setPackage("com.android.systemui")
                            .putExtra("package_name", packageName)
                    )
                    true
                } else false
            }.getOrDefault(false)
            if (!ok) runCatching { startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS)) }
        }
        @JavascriptInterface fun setOutput(id: Int) = main.post { pickOutput(id) }
        @JavascriptInterface fun openBluetooth() = main.post { runCatching { startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS)) } }
        @JavascriptInterface fun getPlayPref(key: String): Boolean = prefs.getBoolean("play_$key", key == "pauseOnDisconnect" || key == "keepWithApps")
        @JavascriptInterface fun setPlayPref(key: String, on: Boolean) {
            if (key == "pauseOnDisconnect" || key == "resumeOnConnect" || key == "keepWithApps") prefs.edit().putBoolean("play_$key", on).apply()
        }
        @JavascriptInterface fun offlineCall(method: String, path: String, body: String): String = if (trustedPage) localCall(method, path, body) else ""
        @JavascriptInterface fun useOffline() { if (trustedPage) main.post { openLocal() } }
        /** Connect page → "Run on this device": from now on the app starts its own server. */
        @JavascriptInterface fun useLocal() {
            if (!trustedPage) return
            main.post {
                if (pageGone) return@post
                prefs.edit().putBoolean("local", true).putString("server", DeviceServer.ORIGIN).remove("remote").remove("lastTarget").apply()
                openDevice()
            }
        }
        @JavascriptInterface fun canLocal(): Boolean = DeviceServer.available(this@MainActivity)
        @JavascriptInterface fun localKey(): String = if (devicePage) DeviceServer.key else ""
        @JavascriptInterface fun goOnline() = main.post { lastOpen = 0; openBest() }
        /** The address for on the go was changed in the settings: use it from now on (not only after the next full check). */
        @JavascriptInterface fun setRemote(url: String) {
            if (!trustedPage) return
            val server = prefs.getString("server", null) ?: return
            thread {
                val (state, rem) = probe(server)
                if (state != "ok") return@thread
                // the address is taken from the server, which has just saved and checked it; on the main thread
                // like connect(), and only while that server is still the chosen one
                main.post {
                    if (prefs.getString("server", null) != server) return@post
                    if (rem != null && rem != server) prefs.edit().putString("remote", rem).apply()
                    else if (url.isBlank()) prefs.edit().remove("remote").apply()
                }
            }
        }
        /** Streyn's own Tailscale connection: whether this app has it and its state, for the settings. */
        @JavascriptInterface fun netInfo(): String = JSONObject()
            .put("supported", File(applicationInfo.nativeLibraryDir, "libstreynnet.so").exists())
            .put("ready", StreynNet.ready(this@MainActivity)).put("running", StreynNet.running())
            .put("active", pageUrl.startsWith(StreynNet.ORIGIN)).put("error", StreynNet.lastError).toString()
        /** A key the server handed out (asked by the page with its own session): log in once, keep the login. */
        @JavascriptInterface fun netEnroll(key: String, target: String, auth: String) {
            if (!trustedPage || !key.startsWith("tskey-") || !(target.startsWith("http://") || target.startsWith("https://"))) return
            StreynNet.enroll(this@MainActivity, key, target, auth)
        }
        @JavascriptInterface fun netForget() { if (trustedPage) thread { StreynNet.forget(this@MainActivity) } }
        // like the desktop app: only when something was downloaded, otherwise "offline" opens an empty app
        @JavascriptInterface fun canOffline(): Boolean = hasOffline()
        @JavascriptInterface fun getServer(): String = if (DeviceServer.isOn(this@MainActivity)) "" else prefs.getString("server", "") ?: ""
        @JavascriptInterface fun changeServer() = main.post { selection.incrementAndGet(); showConnect("") }
        @JavascriptInterface fun connect(input: String) {
            if (!trustedPage) return
            thread {
                val origin = normalize(input)
                // the server on the phone is started with "Run on this device", not typed in
                val device = origin?.let { Uri.parse(it) }?.let { it.port == 8486 && (it.host == "127.0.0.1" || it.host == "localhost" || it.host == "[::1]") } == true
                val (state, rem) = if (origin == null) "offline" to null else if (device) "notmusik" to null else probe(origin)
                main.post {
                    if (pageGone) return@post
                    if (state == "ok" && origin != null) {
                        // server and address for on the go change together, and only after a working connection
                        val e = prefs.edit().putString("server", origin).putBoolean("local", false)
                        if (rem != null && rem != origin) e.putString("remote", rem)
                        else if (origin != prefs.getString("server", null) || rem == origin) e.remove("remote")
                        e.apply()
                        selection.incrementAndGet()
                        // a server elsewhere was picked: the one on the phone is not needed any more
                        thread { DeviceServer.stop() }
                        web.loadUrl("$origin/")
                    } else {
                        web.evaluateJavascript("window.onConnectResult && window.onConnectResult(${JSONObject.quote(state)})", null)
                    }
                }
            }
        }
    }

    private val audio by lazy { getSystemService(AUDIO_SERVICE) as android.media.AudioManager }

    private fun kindOf(type: Int): String? = when (type) {
        android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, 26 /* BLE headset */, 27 /* BLE speaker */, 30 /* BLE broadcast */ -> "bluetooth"
        android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES, android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired"
        android.media.AudioDeviceInfo.TYPE_USB_DEVICE, android.media.AudioDeviceInfo.TYPE_USB_HEADSET, android.media.AudioDeviceInfo.TYPE_USB_ACCESSORY -> "usb"
        android.media.AudioDeviceInfo.TYPE_HDMI, android.media.AudioDeviceInfo.TYPE_HDMI_ARC -> "hdmi"
        android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "phone"
        else -> null
    }

    /** Where music plays right now: what the system routes media to (Android 13+), else the device picked in the app, else the one connected last. */
    private fun activeOutput(list: List<Pair<String, android.media.AudioDeviceInfo>>): Int {
        if (Build.VERSION.SDK_INT >= 33) {
            val attrs = android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA).setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC).build()
            val routed = runCatching { audio.getAudioDevicesForAttributes(attrs) }.getOrNull().orEmpty()
            routed.firstNotNullOfOrNull { r -> list.firstOrNull { it.second.id == r.id || (it.second.type == r.type && it.second.productName == r.productName) } }?.let { return it.second.id }
        }
        val picked = prefs.getInt("outputId", 0)
        if (picked != 0 && list.any { it.second.id == picked }) return picked
        return list.firstOrNull()?.second?.id ?: 0
    }

    /** Android cuts the name of a Bluetooth output short; the paired device itself knows the full name (and the name the user gave it). */
    @SuppressLint("MissingPermission")
    private fun btName(d: android.media.AudioDeviceInfo): String {
        val short = d.productName?.toString() ?: ""
        if (Build.VERSION.SDK_INT >= 31 && ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            if (!prefs.getBoolean("askedBt", false)) {
                prefs.edit().putBoolean("askedBt", true).apply()
                main.post { askBt.launch(Manifest.permission.BLUETOOTH_CONNECT) }
            }
            return short
        }
        val addr = if (Build.VERSION.SDK_INT >= 28) d.address else ""
        val adapter = (getSystemService(BLUETOOTH_SERVICE) as? android.bluetooth.BluetoothManager)?.adapter ?: return short
        val dev = runCatching {
            if (addr.isNotBlank() && android.bluetooth.BluetoothAdapter.checkBluetoothAddress(addr)) adapter.getRemoteDevice(addr)
            else adapter.bondedDevices?.firstOrNull { b -> b.name?.startsWith(short) == true }
        }.getOrNull() ?: return short
        val full = runCatching { if (Build.VERSION.SDK_INT >= 30) dev.alias else null }.getOrNull() ?: runCatching { dev.name }.getOrNull()
        return if (full.isNullOrBlank()) short else full
    }
    private val askBt = registerForActivityResult(ActivityResultContracts.RequestPermission()) { if (!pageGone) web.evaluateJavascript("window.musikDevices && window.musikDevices()", null) }

    /** Outputs for music with the one that plays now marked. Android sends music to the device connected last, the phone's own speaker comes last. */
    private fun outputs(): JSONArray {
        val all = audio.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS).mapNotNull { d -> kindOf(d.type)?.let { it to d } }
        val seen = HashSet<String>()
        val rank = mapOf("bluetooth" to 0, "usb" to 1, "wired" to 2, "hdmi" to 3, "phone" to 4)
        // one entry per device (Bluetooth devices show up once per profile)
        val list = all.sortedBy { rank[it.first] ?: 9 }.filter { seen.add(it.first + ":" + it.second.productName) }
        val active = activeOutput(list)
        val arr = JSONArray()
        list.forEach { (kind, d) ->
            val name = if (kind == "phone") "" else if (kind == "bluetooth") btName(d) else d.productName?.toString() ?: ""
            arr.put(JSONObject().put("id", d.id).put("kind", kind).put("name", name).put("active", d.id == active))
        }
        return arr
    }

    /** Sends the music to this device (0 = let Android decide again). */
    @androidx.annotation.OptIn(markerClass = [androidx.media3.common.util.UnstableApi::class])
    private fun pickOutput(id: Int) {
        val dev = if (id == 0) null else audio.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.id == id }
        if (id != 0 && dev == null) return
        // the phone's own speaker as a choice means "stay here", even when Bluetooth is connected
        prefs.edit().putInt("outputId", id).apply()
        PlaybackService.player?.setPreferredAudioDevice(dev)
        main.postDelayed({ if (!pageGone) web.evaluateJavascript("window.musikDevices && window.musikDevices()", null) }, 300)
    }

    private val deviceCallback = object : android.media.AudioDeviceCallback() {
        private fun tell() { if (!pageGone) web.evaluateJavascript("window.musikDevices && window.musikDevices()", null) }
        override fun onAudioDevicesAdded(added: Array<out android.media.AudioDeviceInfo>) = tell()
        override fun onAudioDevicesRemoved(removed: Array<out android.media.AudioDeviceInfo>) {
            val picked = prefs.getInt("outputId", 0)
            if (picked != 0 && removed.any { it.id == picked }) prefs.edit().putInt("outputId", 0).apply()
            tell()
        }
    }

    override fun onStart() {
        super.onStart()
        GlyphLights.seen = true
        if (vizWasOn) VizTap.wanted = true
        vizWasOn = false
    }

    override fun onStop() {
        GlyphLights.seen = false
        // nobody sees the bars now: the audio thread stops copying the sound for them
        vizWasOn = VizTap.wanted
        VizTap.wanted = false
        super.onStop()
    }

    override fun onDestroy() {
        alive--
        runCatching { audio.unregisterAudioDeviceCallback(deviceCallback) }
        VizTap.wanted = false
        main.removeCallbacks(ticker)
        controller?.removeListener(playerListener)
        controller = null
        // a newer screen may already have put its own in place
        if (PlaybackService.onNotice === notice) PlaybackService.onNotice = null
        MediaController.releaseFuture(controllerFuture)
        // the page's renderer and memory go with the screen; nothing may call the WebView after this
        if (!pageGone) {
            pageGone = true
            (web.parent as? android.view.ViewGroup)?.removeView(web)
            runCatching { web.destroy() }
        }
        super.onDestroy()
    }
}
