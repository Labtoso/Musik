package de.labtoso.musik

import android.content.Context
import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * The music for Android Auto and voice assistants (Gemini, Google Assistant): browse lists and search,
 * read from the Streyn server with the account the app is signed in with. Works without the app's screen,
 * so the car and "Hey Google, play … on Streyn" also work while the app is closed.
 * Songs get the same addresses the app gives them (own files, YouTube sound, songs found by name).
 */
class StreynLibrary(private val ctx: Context) {
    private val prefs = ctx.getSharedPreferences("musik", Context.MODE_PRIVATE)
    /** The session lives in its own file, which is left out of backups and device transfers. */
    private val car = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    // kept as a field: the preferences only hold their listeners weakly
    private val authListener = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == "carToken" || key == "carServer") forget()
    }
    init {
        car.registerOnSharedPreferenceChangeListener(authListener)
    }
    fun close() = car.unregisterOnSharedPreferenceChangeListener(authListener)

    /** Server address and session read together, so a change in between never mixes two accounts. */
    private data class Auth(val origin: String, val token: String)
    private fun auth(): Auth? {
        // one snapshot: a change in between never pairs one server's address with another's session
        val all = car.all
        val o = (all["carServer"] as? String)?.trimEnd('/') ?: ""
        val t = all["carToken"] as? String ?: ""
        return if (o.isEmpty() || t.isEmpty()) null else Auth(o, t)
    }
    private val quality get() = car.getString("carQ", "auto")?.takeIf { it.matches(Regex("^[a-z]{1,8}$")) } ?: "auto"

    /** Signed in: the app has handed over its server and session. */
    fun ready(): Boolean = auth() != null

    /**
     * The address of the same server that answers from where the phone is now: the one the app used last, or
     * the address for on the go (Tailscale) the home server told the app about. Used for lists, sound and covers alike.
     */
    @Volatile private var live: Pair<String, String>? = null // (address the app gave, address that answered)
    /** The address the app used last first, then the other address of the same server (home or on the go). */
    private fun candidates(a: Auth): List<String> {
        val remote = prefs.getString("remote", null)?.trimEnd('/')?.takeIf { it.isNotEmpty() }
        val home = prefs.getString("server", null)?.trimEnd('/')?.takeIf { it.isNotEmpty() }
        // Streyn's own Tailscale connection serves the same server (refused at once while it is not running)
        val own = StreynNet.ORIGIN.takeIf { StreynNet.target(ctx) != null }
        val pair = listOfNotNull(home, remote, own)
        // the other address belongs to the home server only
        val all = if (a.origin in pair) (listOf(a.origin) + pair).distinct() else listOf(a.origin)
        // the sign-in never goes from an encrypted address to a plain one
        return if (a.origin.startsWith("https://", ignoreCase = true)) all.filter { it.startsWith("https://", ignoreCase = true) } else all
    }
    private fun originFor(a: Auth): String {
        // the server on the phone ("On this device"): the car or an assistant may start the app without its screen
        if (a.origin == DeviceServer.ORIGIN && DeviceServer.isOn(ctx)) {
            DeviceServer.ensure(ctx)
            return a.origin
        }
        live?.let { (given, ok) -> if (given == a.origin) return ok }
        val ok = candidates(a).firstOrNull { reachable(it) } ?: a.origin
        live = a.origin to ok
        return ok
    }
    private fun reachable(origin: String): Boolean = runCatching {
        val c = URL("$origin/api/info").openConnection() as HttpURLConnection
        c.connectTimeout = 2500
        c.readTimeout = 3000
        try { c.responseCode in 200..299 } finally { c.disconnect() }
    }.getOrDefault(false)

    /** The answer of the server as JSON; null when it can't be reached. On a failure the address is looked for
     *  again right away (home Wi-Fi left, on the go now) and the request tried once more there. */
    private fun get(path: String): Any? {
        val a = auth() ?: return null
        val origin = originFor(a)
        val first = fetch(origin, a.token, path)
        if (first !is Failed) return first
        // the server said no to this sign-in: no other address gets the token
        if (first.denied) return null
        // the same request at the other address of the server; it becomes the address only once it answered
        for (other in candidates(a)) {
            if (other == origin) continue
            val r = fetch(other, a.token, path)
            if (r !is Failed) {
                live = a.origin to other
                return r
            }
            if (r.denied) return null
        }
        live = null
        return null
    }
    /** A request that did not answer; [denied] when the server turned the sign-in down (401/403). */
    private class Failed(val denied: Boolean)
    private fun fetch(origin: String, token: String, path: String): Any? = runCatching<Any?> {
        val c = URL(origin + path).openConnection() as HttpURLConnection
        c.connectTimeout = 6000
        c.readTimeout = 15000
        c.setRequestProperty("Authorization", "Bearer $token")
        c.setRequestProperty("Accept", "application/json")
        try {
            val code = c.responseCode
            if (code == 401 || code == 403) return@runCatching Failed(true)
            if (code !in 200..299) return@runCatching Failed(false)
            val text = c.inputStream.bufferedReader().use { it.readText() }
            val t = text.trimStart()
            if (t.startsWith("[")) JSONArray(t) else JSONObject(t)
        } finally {
            c.disconnect()
        }
    }.getOrElse { Failed(false) }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    /** Whether the server streams sound from other platforms itself (yt-dlp); asked once per minute at most. */
    @Volatile private var streamsAt = 0L
    @Volatile private var streams = true
    private fun serverStreams(): Boolean {
        val now = System.currentTimeMillis()
        if (now - streamsAt > 60_000) {
            (get("/api/info") as? JSONObject)?.let { streams = it.optBoolean("ytdlp", true) }
            streamsAt = now
        }
        return streams
    }

    // ---- browse tree ----

    fun root(): MediaItem = folder(ROOT, ctx.getString(R.string.app_name))

    /** Folders of the start: recently played, liked songs, own playlists and imported playlists. */
    fun children(parent: String): List<MediaItem> {
        // not signed in yet: the car says what to do instead of showing an empty screen
        if (!ready()) return if (parent == ROOT) listOf(folder(SIGNIN, ctx.getString(R.string.car_signin))) else emptyList()
        val g = generation()
        return when {
            parent == ROOT -> listOf(
                folder(RECENT, ctx.getString(R.string.car_recent)),
                folder(LIKES, ctx.getString(R.string.car_likes)),
                folder(PLAYLISTS, ctx.getString(R.string.car_playlists)),
            )
            parent == RECENT -> remember(parent, g, recent())
            parent == LIKES -> remember(parent, g, likes())
            parent == PLAYLISTS -> playlists(g)
            parent.startsWith("pl:") -> remember(parent, g, playlist(parent.removePrefix("pl:")))
            parent.startsWith("im:") -> remember(parent, g, import(parent.removePrefix("im:")))
            else -> emptyList()
        }
    }

    /** Songs the voice assistant or the car asked for by name: own songs first, then the catalogue. */
    fun search(query: String): List<MediaItem> {
        if (!ready()) return emptyList()
        val g = generation()
        val q = query.trim()
        // each search keeps its own list: results shown in the car stay playable after a later voice search
        val key = SEARCH + ":" + q.lowercase()
        if (q.isEmpty()) return remember(key, g, recent().ifEmpty { likes() }.take(50))
        val own = (get("/api/tracks?limit=10&q=${enc(q)}") as? JSONObject)?.optJSONArray("items").objects()
        val cat = (get("/api/catalog/search?q=${enc(q)}") as? JSONObject)?.optJSONArray("tracks").objects().map(::extOf)
        // the catalogue knows best what was meant ("Song by Artist"); own files with the same title come first
        return remember(key, g, (own.take(3) + cat + own.drop(3)).mapNotNull(::itemOf).take(40))
    }

    /** A song tapped in the car: the whole list it was in plays from there on, like Spotify. */
    fun listFor(mediaId: String): Pair<List<MediaItem>, Int>? {
        val list = synchronized(lists) { lists.values.firstOrNull { l -> l.any { it.mediaId == mediaId } } } ?: return null
        val i = list.indexOfFirst { it.mediaId == mediaId }
        return if (i < 0) null else rebase(list) to i
    }

    /** Songs shown before the phone changed networks point at the address that answered last (sound and cover).
     *  Only the address already found is used: this runs on the main thread and never waits for the network. */
    private fun rebase(items: List<MediaItem>): List<MediaItem> {
        val a = auth() ?: return items
        val now = live?.takeIf { it.first == a.origin }?.second ?: return items
        fun fix(u: Uri?, from: String?): Uri? {
            val str = u?.toString() ?: return u
            if (from == null || from == now || !str.startsWith("$from/")) return u
            return Uri.parse(now + str.substring(from.length))
        }
        return items.map { it ->
            val from = it.requestMetadata.extras?.getString(EXTRA_ORIGIN)
            val uri = fix(it.localConfiguration?.uri, from)
            val art = fix(it.mediaMetadata.artworkUri, from)
            if (uri == it.localConfiguration?.uri && art == it.mediaMetadata.artworkUri) it
            else it.buildUpon()
                .setUri(uri)
                .setMediaMetadata(it.mediaMetadata.buildUpon().setArtworkUri(art).build())
                .setRequestMetadata(
                    it.requestMetadata.buildUpon().setMediaUri(uri)
                        .setExtras(android.os.Bundle().apply { putString(EXTRA_ORIGIN, now) })
                        .build()
                )
                .build()
        }
    }

    /** A folder by its id (the car asks for it before it subscribes to its songs); null when unknown. */
    fun folderItem(id: String): MediaItem? = when {
        id == ROOT -> root()
        id == RECENT -> folder(RECENT, ctx.getString(R.string.car_recent))
        id == LIKES -> folder(LIKES, ctx.getString(R.string.car_likes))
        id == PLAYLISTS -> folder(PLAYLISTS, ctx.getString(R.string.car_playlists))
        id == SIGNIN -> folder(SIGNIN, ctx.getString(R.string.car_signin))
        // only playlists this account was shown: no guessing of other ids
        else -> shown[id]?.let { (name, art) -> folder(id, name, art = art) }
    }

    /** Signed out or another account: nothing shown for the old one stays playable. */
    fun forget() {
        synchronized(lists) {
            gen++
            lists.clear()
            shown.clear()
        }
        live = null
    }

    fun item(mediaId: String): MediaItem? =
        synchronized(lists) { lists.values.firstNotNullOfOrNull { l -> l.firstOrNull { it.mediaId == mediaId } } }
            ?.let { rebase(listOf(it)).first() }

    /** Playlists shown in the car (id to name and cover), so the car can open one again by its id. */
    private val shown = java.util.concurrent.ConcurrentHashMap<String, Pair<String, String?>>()

    // the last lists shown, so a tapped song brings its list along (a few only, they hold no sound)
    private val lists = object : LinkedHashMap<String, List<MediaItem>>(8, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, List<MediaItem>>?) = size > 12
    }
    /** Counts sign-ins: a list loaded for an account that has signed out meanwhile is thrown away. */
    private var gen = 0
    fun generation(): Int = synchronized(lists) { gen }
    private fun remember(parent: String, g: Int, items: List<MediaItem>): List<MediaItem> {
        // the same song can be in a list twice: the place in the list makes each id unique
        val unique = items.mapIndexed { i, it -> it.buildUpon().setMediaId("$parent|$i|${it.mediaId}").build() }
        synchronized(lists) {
            if (g != gen) return emptyList()
            lists[parent] = unique
        }
        return unique
    }

    private fun recent(): List<MediaItem> {
        val seen = HashSet<String>()
        return (get("/api/history?limit=150") as? JSONArray).objects()
            .mapNotNull { it.optJSONObject("track") }
            .filter { seen.add(it.optString("id")) }
            .mapNotNull(::itemOf).take(60)
    }

    private fun likes(): List<MediaItem> {
        val ext = (get("/api/extlikes") as? JSONArray).objects().sortedByDescending { it.optLong("liked_at") }
        val own = (get("/api/likes") as? JSONArray).objects()
        return (ext + own).mapNotNull(::itemOf).take(300)
    }

    private fun playlists(g: Int): List<MediaItem> {
        val own = (get("/api/playlists") as? JSONArray).objects().map {
            folder("pl:" + it.optLong("id"), it.optString("name"), art = null)
        }
        val imp = (get("/api/imports") as? JSONArray).objects().map {
            val cover = it.optString("cover").takeIf { c -> c.startsWith("https://") }
            folder("im:" + it.optLong("id"), it.optString("name"), art = cover)
        }
        val all = own + imp
        synchronized(lists) {
            if (g != gen) return emptyList()
            all.forEach { shown[it.mediaId] = (it.mediaMetadata.title?.toString() ?: "") to it.mediaMetadata.artworkUri?.toString() }
        }
        return all
    }

    private fun playlist(id: String): List<MediaItem> {
        if (!id.matches(Regex("^\\d{1,12}$"))) return emptyList()
        return (get("/api/playlists/$id") as? JSONObject)?.optJSONArray("tracks").objects().mapNotNull(::itemOf).take(500)
    }

    private fun import(id: String): List<MediaItem> {
        if (!id.matches(Regex("^\\d{1,12}$"))) return emptyList()
        return (get("/api/imports/$id") as? JSONObject)?.optJSONArray("items").objects()
            .map { it.optJSONObject("local") ?: extOf(it) }
            .mapNotNull(::itemOf).take(500)
    }

    /** A catalogue or imported entry { source, ext_id, title, ... } in the app's own form of a song from another platform. */
    private fun extOf(it: JSONObject): JSONObject {
        val src = it.optString("source")
        val player = when (src) { "ytmusic" -> "youtube"; "spotify" -> "ytfind"; else -> src }
        return JSONObject()
            .put("id", "$src:${it.optString("ext_id")}")
            .put("title", it.optString("title"))
            .put("artist", it.optString("artist").replace(Regex("\\s*[-–]\\s*Topic\\b", RegexOption.IGNORE_CASE), "").trim())
            .put("album", it.optString("album"))
            .put("duration", it.optDouble("duration", 0.0))
            .put("cover", it.optString("cover"))
            .put("has_cover", it.optString("cover").isNotEmpty())
            .put("ext", JSONObject().put("source", src).put("player", player).put("id", it.optString("ext_id")).put("url", it.optString("url")))
    }

    /** A song of the app (own file or from another platform) as a playable item; null when it can't play without the app's screen. */
    fun itemOf(t: JSONObject): MediaItem? {
        val a = auth() ?: return null
        val origin = originFor(a)
        val token = a.token
        val title = t.optString("title")
        val artist = t.optString("artist")
        val ext = t.optJSONObject("ext")
        val url: String
        var art: String? = null
        if (ext == null) {
            val id = t.optLong("id", -1)
            if (id < 0 || t.has("pod")) return null
            url = "$origin/api/stream/$id?t=${enc(token)}"
            if (t.optBoolean("has_cover", true)) art = "$origin/api/cover/$id?t=${enc(token)}"
        } else {
            val src = ext.optString("source")
            val vid = ext.optString("id")
            val video = src == "youtube" || src == "ytmusic"
            val byName = ext.optString("player") == "ytfind" || src == "deezer" || src == "spotify"
            if (!serverStreams() || !(video || byName)) return null
            url = if (video) "$origin/api/ytaudio/${enc(vid)}?t=${enc(token)}&q=$quality"
            else "$origin/api/ytsong?title=${enc(title)}&artist=${enc(artist)}&duration=${Math.round(t.optDouble("duration", 0.0))}&t=${enc(token)}&q=$quality"
            art = t.optString("cover").takeIf { it.startsWith("https://") }
                ?: if (video && vid.matches(Regex("^[\\w-]{11}$"))) "https://i.ytimg.com/vi/$vid/hqdefault.jpg" else null
        }
        // the song as the app knows it: the app takes over the queue the car or the assistant started
        val extras = Bundle().apply { putString(EXTRA_TRACK, t.toString()) }
        val meta = MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(artist)
            .setAlbumTitle(t.optString("album"))
            .setIsPlayable(true)
            .setIsBrowsable(false)
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
            .setExtras(extras)
            .apply { if (art != null) setArtworkUri(Uri.parse(art)) }
            .build()
        val uri = Uri.parse(url)
        return MediaItem.Builder()
            .setMediaId(t.optString("id"))
            .setUri(uri)
            .setMediaMetadata(meta)
            .setRequestMetadata(
                MediaItem.RequestMetadata.Builder().setMediaUri(uri)
                    // the address the item was built with, so a later network change replaces exactly that one
                    .setExtras(android.os.Bundle().apply { putString(EXTRA_ORIGIN, origin) })
                    .build()
            )
            .build()
    }

    private fun folder(id: String, title: String, art: String? = null): MediaItem {
        val meta = MediaMetadata.Builder()
            .setTitle(title)
            .setIsBrowsable(true)
            .setIsPlayable(false)
            .setMediaType(if (id.startsWith("pl:") || id.startsWith("im:")) MediaMetadata.MEDIA_TYPE_PLAYLIST else MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
            .apply { if (art != null) setArtworkUri(Uri.parse(art)) }
            .build()
        return MediaItem.Builder().setMediaId(id).setMediaMetadata(meta).build()
    }

    companion object {
        const val ROOT = "root"
        const val RECENT = "recent"
        const val LIKES = "likes"
        const val PLAYLISTS = "playlists"
        const val SEARCH = "search"
        const val SIGNIN = "signin"
        /** Preferences file holding the server and session handed over by the page. */
        const val PREFS = "car"
        /** The song in the app's own form, carried in the item's metadata extras. */
        const val EXTRA_TRACK = "streyn.track"
        /** The server address an item's sound and cover addresses were built with. */
        const val EXTRA_ORIGIN = "streyn.origin"
    }
}

private fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
