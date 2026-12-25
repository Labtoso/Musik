package de.labtoso.musik

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.media.AudioManager
import android.media.audiofx.Equalizer
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import org.json.JSONObject
import kotlin.math.ln

/** Plays music in the background and shows the media notification / lock screen controls.
 *  Also the music library for Android Auto and voice assistants (see StreynLibrary). */
@OptIn(UnstableApi::class)
class PlaybackService : MediaLibraryService() {
    private var session: MediaLibrarySession? = null
    private val library by lazy { StreynLibrary(this) }
    /** Server calls for the car and the assistant run here, never on the main thread. */
    private val io = MoreExecutors.listeningDecorator(java.util.concurrent.Executors.newFixedThreadPool(2))
    private var eq: Equalizer? = null
    /** "Same song volume": a compressor and limiter on the player's audio session (Android 9+). */
    private var dyn: android.media.audiofx.DynamicsProcessing? = null
    private var crossfade = 0.0
    private var userVol = 1f
    private var lastK = 1f
    /** The volume this service last gave the player (fade and ducking); anything else came from the app. */
    private var lastSet = 1f
    private fun applyVol(p: ExoPlayer) {
        lastSet = (userVol * lastK * duckK).coerceIn(0f, 1f)
        p.volume = lastSet
    }
    private var fadeIn = false
    /** Lowered while another app plays a short sound (1 = normal). */
    private var duckK = 1f
    private var focus: FocusKeeper? = null
    private val ui = android.os.Handler(android.os.Looper.getMainLooper())
    /** The song that failed last and how often it was tried again (network hiccups). */
    private var errItem: MediaItem? = null
    private var errTries = 0
    /** All retries of this song together: a stream that keeps breaking is tried at most this often. */
    private var errTotal = 0
    /** Songs left to skip after errors in a row, fixed at the first error from the queue size, so a queue
     *  where nothing plays is not skipped through forever (repeat all). -1 = no error streak. */
    private var skipBudget = -1
    /** Keeps the CPU awake while a retry waits (the player lets go of its own lock after an error). */
    private val retryLock by lazy {
        (getSystemService(Context.POWER_SERVICE) as android.os.PowerManager)
            .newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "streyn:retry")
            .apply { setReferenceCounted(false) }
    }
    private fun cancelRetry() {
        ui.removeCallbacks(retry)
        if (retryLock.isHeld) retryLock.release()
    }
    /** Equal power curve: two songs that cross keep the loudness of one. */
    private fun ep(x: Double) = kotlin.math.sin(x.coerceIn(0.0, 1.0) * Math.PI / 2)

    /**
     * Crossfade like Spotify: the end of a song and the start of the next one play at the same time.
     * The main player (the one in the notification) goes on to the next song, while a second player
     * plays the end of the old one and fades it out. That second player starts muted a few seconds
     * earlier and runs a little faster or slower until it is exactly where the main player is,
     * so the switch is not heard.
     */
    private var tail: ExoPlayer? = null
    /** Index of the song the second player holds. */
    private var tailIndex = -1
    /** The second player is the one that is heard now and fades out. */
    private var tailRun = false
    private var tailAt = 0L
    private var tailLen = 1L
    private var tailFrom = 1f
    /** Same position as the main player (within a few ms), so it can take over. */
    private var tailAligned = false
    /** Audio outputs the second player has open (the focus keeper must not take them for another app). */
    private var tailTracks = 0
    /** The next song transition comes from the crossfade: it fades in like a song that ran into it. */
    private var xfading = false
    /** How long the fade in of the song that plays now lasts (ms): the overlap after a crossfade, else 0 = the setting. */
    private var fadeInLen = 0L
    /** The crossfade for this song was given up (second player not ready in time); reset with the next song. */
    private var mixLost = false
    /** When the crossfade tick ran last (elapsedRealtime). */
    private var lastTick = 0L

    private fun isPod(i: MediaItem?) = i?.mediaMetadata?.extras?.getBoolean("pod", false) == true
    private fun playable(i: MediaItem?) = i != null && !isPod(i) && (i.localConfiguration?.uri ?: android.net.Uri.EMPTY) != android.net.Uri.EMPTY

    private fun dropTail() {
        val t = tail ?: return
        tail = null
        tailRun = false
        tailAligned = false
        tailIndex = -1
        if (tailTracks > 0) focus?.ownTrackChanged(-tailTracks)
        tailTracks = 0
        runCatching { t.release() }
    }

    /** A muted second player with the song that plays now, a bit ahead of the main player. */
    private fun startTail(p: ExoPlayer) {
        val item = p.currentMediaItem ?: return
        val t = ExoPlayer.Builder(this)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
                false
            )
            .setWakeMode(C.WAKE_MODE_NETWORK)
            // headphones gone: the fading song stops at once, like the main player
            .setHandleAudioBecomingNoisy(prefs.getBoolean("play_pauseOnDisconnect", true))
            .build()
        // same audio session: the equalizer and "same song volume" work on it too
        if (audioSession > 0) t.setAudioSessionId(audioSession)
        pickOutput(t)
        t.addAnalyticsListener(object : androidx.media3.exoplayer.analytics.AnalyticsListener {
            override fun onAudioTrackInitialized(eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime, audioTrackConfig: androidx.media3.exoplayer.audio.AudioSink.AudioTrackConfig) {
                if (tail !== t) return
                tailTracks++
                focus?.ownTrackChanged(+1)
            }
            override fun onAudioTrackReleased(eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime, audioTrackConfig: androidx.media3.exoplayer.audio.AudioSink.AudioTrackConfig) {
                if (tail !== t || tailTracks == 0) return
                tailTracks--
                focus?.ownTrackChanged(-1)
            }
        })
        t.volume = 0f
        t.playWhenReady = false
        t.setMediaItem(item, p.currentPosition + 1_500)
        t.prepare()
        tail = t
        tailIndex = p.currentMediaItemIndex
        tailRun = false
        tailAligned = false
    }

    /** The output picked in the app (null = Android decides), also for the second player. */
    private fun pickOutput(t: ExoPlayer) {
        val pick = prefs.getInt("outputId", 0)
        val dev = if (pick == 0) null else (getSystemService(Context.AUDIO_SERVICE) as AudioManager).getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.id == pick }
        if (pick == 0 || dev != null) t.setPreferredAudioDevice(dev)
    }

    /** Brings the muted second player to the main player's position. */
    private fun alignTail(p: ExoPlayer, t: ExoPlayer) {
        if (t.playbackState != androidx.media3.common.Player.STATE_READY) {
            // buffering again: it has to catch up before it may take over
            tailAligned = false
            return
        }
        val d = p.currentPosition - t.currentPosition
        if (!t.playWhenReady) {
            // waits ahead until the main player gets there; fell behind while loading: further ahead again
            if (d < -40) return
            if (d > 200) {
                t.seekTo(p.currentPosition + 1_500)
                return
            }
            t.play()
            return
        }
        if (kotlin.math.abs(d) > 400) {
            t.pause()
            t.setPlaybackSpeed(1f)
            t.seekTo(p.currentPosition + 1_500)
            tailAligned = false
            return
        }
        tailAligned = kotlin.math.abs(d) <= 15
        // a little faster or slower until both are at the same place (muted, so nobody hears it)
        val speed = if (tailAligned) 1f else Math.round((1.0 + (d / 1000.0).coerceIn(-0.08, 0.08)) * 100).toFloat() / 100f
        if (t.playbackParameters.speed != speed) t.setPlaybackSpeed(speed)
    }

    /** Crossfade: called every 50 ms while it is switched on or a song still fades out. */
    private val fadeTick = object : Runnable {
        override fun run() {
            val p = PlaybackService.player ?: return
            val cf = (crossfade * 1000).toLong()
            val t = tail
            val now = android.os.SystemClock.elapsedRealtime()
            // while the next song still loads, the old one holds its level (its fade starts once the next one plays)
            if (tailRun && p.playbackState == androidx.media3.common.Player.STATE_BUFFERING) tailAt += now - lastTick
            lastTick = now
            if (t != null && tailRun) {
                // the old song in the second player fades out
                val k = 1.0 - (android.os.SystemClock.elapsedRealtime() - tailAt).toDouble() / tailLen
                if (k <= 0 || t.playbackState == androidx.media3.common.Player.STATE_ENDED || !p.playWhenReady) dropTail()
                else t.volume = (minOf(tailFrom, userVol * duckK) * ep(k)).toFloat()
            }
            val dur = p.duration
            val pos = p.currentPosition
            // fade in after a song ran into this one, also for a short song (the old one may still fade out above it)
            var k = if (cf > 0 && fadeIn) ep(pos.toDouble() / (if (fadeInLen > 0) fadeInLen else cf)).toFloat() else 1f
            if (cf > 0 && dur > 0 && dur != C.TIME_UNSET && dur > cf * 3) {
                val left = dur - pos
                val mix = p.isPlaying && p.repeatMode != androidx.media3.common.Player.REPEAT_MODE_ONE && p.hasNextMediaItem() &&
                    p.nextMediaItemIndex != p.currentMediaItemIndex &&
                    playable(p.currentMediaItem) && playable(p.getMediaItemAt(p.nextMediaItemIndex)) && !mixLost
                if (!tailRun) {
                    val held = tail
                    if (held != null && (!mix || tailIndex != p.currentMediaItemIndex || left <= 400)) dropTail()
                    else if (mix && held == null && left in (cf + 2_000)..(cf + 10_000)) startTail(p)
                    else if (mix && held != null) {
                        alignTail(p, held)
                        // the next song must already be loaded past its start, else the switch would leave a gap
                        val nextReady = p.totalBufferedDuration >= left + 2_000
                        if ((!tailAligned || !nextReady) && left <= cf) {
                            // not in step or next song not loaded in time: this song fades out alone, the next follows normally
                            mixLost = true
                            dropTail()
                        } else if (tailAligned && left <= cf) {
                            // the switch: the second player is heard from now on, the main one starts the next song
                            tailRun = true
                            tailAt = android.os.SystemClock.elapsedRealtime()
                            tailLen = left.coerceAtLeast(500)
                            tailFrom = lastSet
                            held.setPlaybackSpeed(1f)
                            held.volume = tailFrom
                            xfading = true
                            fadeInLen = tailLen
                            crossfadeAt = tailAt
                            crossfadeTo = p.nextMediaItemIndex
                            // the next song starts silent and fades in (not at full volume until the next tick)
                            lastK = 0f
                            applyVol(p)
                            p.seekToNextMediaItem()
                            ui.postDelayed(this, 50)
                            return
                        }
                    }
                }
                // fade out at the end when nothing crossed over
                k = minOf(k, ep(left.toDouble() / cf).toFloat())
            }
            if (kotlin.math.abs(k - lastK) > 0.01f || (k == 1f && lastK != 1f)) {
                lastK = k
                applyVol(p)
            }
            // paused or stopped: no 20 Hz wake-ups; the next start of playback starts the tick again (applyOpts)
            val active = p.playWhenReady && p.playbackState != androidx.media3.common.Player.STATE_IDLE &&
                p.playbackState != androidx.media3.common.Player.STATE_ENDED
            if ((cf > 0 && active) || tail != null) ui.postDelayed(this, 50)
        }
    }
    private val prefs by lazy { getSharedPreferences("musik", Context.MODE_PRIVATE) }
    /** Where the music is (song, place in the queue, position), kept so the app finds it again after it was closed completely. */
    private fun saveSpot() {
        val p = PlaybackService.player ?: return
        if (p.mediaItemCount == 0) return
        val id = p.currentMediaItem?.mediaId ?: return
        val spot = JSONObject().put("id", id).put("i", p.currentMediaItemIndex).put("pos", p.currentPosition.coerceAtLeast(0)).put("at", System.currentTimeMillis())
        prefs.edit().putString("lastSpot", spot.toString()).apply()
    }
    /** While music plays, the position is written down every ten seconds. */
    private val spotTick = object : Runnable {
        override fun run() {
            saveSpot()
            if (PlaybackService.player?.isPlaying == true) ui.postDelayed(this, 10_000)
        }
    }
    /** A new song came while paused: its Glyph flash waits for the moment it starts playing. */
    private var glyphFlashDue = false
    /** Hands the player's state to the Glyph lights (the player may only be asked on this thread). */
    private fun glyphSync() {
        val p = PlaybackService.player ?: return
        val d = p.duration
        GlyphLights.player(p.isPlaying, p.currentPosition, if (d == C.TIME_UNSET) 0L else d, p.playbackParameters.speed)
    }
    private val eqListener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == "eq") applyEq()
        if (key == "userVol") {
            userVol = prefs.getFloat(key, userVol).coerceIn(0f, 1f)
            PlaybackService.player?.let { applyVol(it) }
        }
        if (key == "playopts") applyOpts()
        // another output picked while a song fades out: the fading song moves along
        if (key == "outputId") tail?.let { pickOutput(it) }
        if (key == "play_pauseOnDisconnect") {
            (session?.player as? ExoPlayer)?.setHandleAudioBecomingNoisy(prefs.getBoolean(key, true))
            tail?.setHandleAudioBecomingNoisy(prefs.getBoolean(key, true))
        }
    }
    /** When headphones or a Bluetooth device went away while music was playing (0 = not the case). */
    private var lostAt = 0L
    private val deviceCallback = object : android.media.AudioDeviceCallback() {
        override fun onAudioDevicesRemoved(removed: Array<out android.media.AudioDeviceInfo>) {
            // headphones gone while paused for an assistant or a call: do not carry on out of the speaker
            val gone = removed.any { it.isSink && it.type in HEADPHONES }
            if (gone && focus?.waiting == true && prefs.getBoolean("play_pauseOnDisconnect", true)) focus?.cancelWait()
        }
        override fun onAudioDevicesAdded(added: Array<out android.media.AudioDeviceInfo>) {
            val p = session?.player ?: return
            val mine = added.any { it.isSink && it.type != android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER && it.type != android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE && it.type != android.media.AudioDeviceInfo.TYPE_TELEPHONY }
            // the device is back within ten minutes: carry on where the music stopped
            if (mine && lostAt > 0 && System.currentTimeMillis() - lostAt < 600_000 && prefs.getBoolean("play_resumeOnConnect", false) && !p.isPlaying && p.mediaItemCount > 0) {
                lostAt = 0
                p.play()
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        // the visualizer hears a copy of the decoded sound (songs and podcasts), see VizTap
        val renderers = object : androidx.media3.exoplayer.DefaultRenderersFactory(this) {
            override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): androidx.media3.exoplayer.audio.AudioSink? =
                androidx.media3.exoplayer.audio.DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(enableFloatOutput)
                    .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                    .setAudioProcessors(arrayOf(VizProcessor()))
                    .build()
        }
        val player = ExoPlayer.Builder(this, renderers)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                // focus is handled by FocusKeeper: games and app sounds must not stop the music
                false
            )
            .setHandleAudioBecomingNoisy(prefs.getBoolean("play_pauseOnDisconnect", true))
            .setWakeMode(C.WAKE_MODE_NETWORK)
            // a big buffer: most of a song is loaded ahead, so a slow or briefly lost connection
            // (screen off, another app busy) is not heard; a song starts after 1 s of sound is in, like Spotify
            .setLoadControl(
                androidx.media3.exoplayer.DefaultLoadControl.Builder()
                    .setBufferDurationsMs(60_000, 240_000, 1_000, 4_000)
                    .setPrioritizeTimeOverSizeThresholds(true)
                    .build()
            )
            // a failed piece is asked for again several times before playback counts as broken
            .setMediaSourceFactory(
                androidx.media3.exoplayer.source.DefaultMediaSourceFactory(this)
                    .setLoadErrorHandlingPolicy(object : androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy(8) {
                        // a song the server cannot find (404/410) is not asked for again: it is skipped at once
                        override fun getRetryDelayMsFor(info: androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy.LoadErrorInfo): Long {
                            val code = (info.exception as? androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException)?.responseCode
                            return if (code == 404 || code == 410) C.TIME_UNSET else super.getRetryDelayMsFor(info)
                        }
                    })
            )
            .build()
        PlaybackService.player = player
        // the volume set in the app, also after the process was restarted (not 100 % for the first song)
        userVol = prefs.getFloat("userVol", 1f).coerceIn(0f, 1f)
        applyVol(player)
        focus = FocusKeeper(this, player, prefs, duck = { k ->
            if (k != duckK) {
                duckK = k
                applyVol(player)
            }
        }, onWaitGiveUp = {
            // the app was swiped away while the music waited to carry on: nothing will start it again
            // (posted: a press on play gives up the wait first and starts the music right after)
            ui.post { if (taskGone && !player.playWhenReady) stopSelf() }
        })
        player.addAnalyticsListener(object : androidx.media3.exoplayer.analytics.AnalyticsListener {
            override fun onAudioTrackInitialized(eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime, audioTrackConfig: androidx.media3.exoplayer.audio.AudioSink.AudioTrackConfig) {
                focus?.ownTrackChanged(+1)
            }
            override fun onAudioTrackReleased(eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime, audioTrackConfig: androidx.media3.exoplayer.audio.AudioSink.AudioTrackConfig) {
                focus?.ownTrackChanged(-1)
            }
        })
        // the output picked in the app (Bluetooth, headphones or the phone itself) survives a restart
        val pick = prefs.getInt("outputId", 0)
        if (pick != 0) (getSystemService(Context.AUDIO_SERVICE) as AudioManager).getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.id == pick }?.let { player.setPreferredAudioDevice(it) }
        // own audio session so the system equalizer can be attached to it
        val audioSession = (getSystemService(Context.AUDIO_SERVICE) as AudioManager).generateAudioSessionId()
        if (audioSession > 0) {
            player.setAudioSessionId(audioSession)
            PlaybackService.audioSession = audioSession
            eq = runCatching { Equalizer(1000, audioSession) }.getOrNull()
        }
        // some devices only allow the equalizer once sound is playing: try again then
        player.addListener(object : androidx.media3.common.Player.Listener {
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                focus?.onPlayWhenReady(playWhenReady)
                lostAt = if (!playWhenReady && reason == androidx.media3.common.Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) System.currentTimeMillis() else 0
            }
            override fun onVolumeChanged(volume: Float) {
                // a change from the app, not from the fade or ducking: that is the volume the user wants
                if (kotlin.math.abs(volume - lastSet) <= 0.002f) return
                userVol = volume.coerceIn(0f, 1f)
                lastSet = volume
                if (lastK * duckK != 1f) PlaybackService.player?.let { applyVol(it) }
            }
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                // a song that runs into the next one, or into itself again (repeat one), fades in
                val fromXfade = xfading && reason == androidx.media3.common.Player.MEDIA_ITEM_TRANSITION_REASON_SEEK
                xfading = false
                mixLost = false
                if (!fromXfade) fadeInLen = 0
                fadeIn = fromXfade || reason == androidx.media3.common.Player.MEDIA_ITEM_TRANSITION_REASON_AUTO || reason == androidx.media3.common.Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT
                // the user picked another song while the old one still faded out: that one stops at once
                if (!fromXfade && tail != null) dropTail()
                // a new song gets its own retries (also when the same song comes round again later)
                errItem = null
                errTries = 0
                errTotal = 0
                // another song picked while the last one waited for its retry: load this one instead
                if (player.playerError != null) {
                    cancelRetry()
                    player.prepare()
                }
                saveSpot()
                // the Glyph flash follows the start of the new song: now if it already plays, else at the next play
                glyphFlashDue = mediaItem != null && !player.isPlaying
                if (mediaItem != null && player.isPlaying) GlyphLights.newSong()
                glyphSync()
            }
            override fun onPlaybackStateChanged(playbackState: Int) = glyphSync()
            // a stream whose length only becomes known later: the progress lights need the new duration
            override fun onTimelineChanged(timeline: androidx.media3.common.Timeline, reason: Int) = glyphSync()
            override fun onPlaybackParametersChanged(playbackParameters: androidx.media3.common.PlaybackParameters) = glyphSync()
            override fun onPositionDiscontinuity(oldPosition: androidx.media3.common.Player.PositionInfo, newPosition: androidx.media3.common.Player.PositionInfo, reason: Int) {
                if (reason == androidx.media3.common.Player.DISCONTINUITY_REASON_SEEK || reason == androidx.media3.common.Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) {
                    // a seek of the user (not the crossfade's own switch) ends a fade-out at once
                    // (the switch itself reports its jump before the song change, while xfading is still set)
                    if (!xfading) {
                        dropTail()
                        mixLost = false
                    }
                    VizTap.seeked()
                    saveSpot()
                }
                glyphSync()
            }
            override fun onPlayerError(error: androidx.media3.common.PlaybackException) = handleError(player, error)
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                // the song plays again after a break: a later break in the same song gets its retries anew
                if (isPlaying && errItem != null && player.currentMediaItem === errItem) errTries = 0
                VizTap.playing(isPlaying)
                glyphSync()
                if (isPlaying && glyphFlashDue) {
                    glyphFlashDue = false
                    GlyphLights.newSong()
                }
                ui.removeCallbacks(spotTick)
                if (!isPlaying) {
                    saveSpot()
                    return
                }
                skipBudget = -1
                ui.postDelayed(spotTick, 10_000)
                applyOpts()
                if (eq == null && audioSession > 0) eq = runCatching { Equalizer(1000, audioSession) }.getOrNull()
                applyEq()
            }
        })
        prefs.registerOnSharedPreferenceChangeListener(eqListener)
        (getSystemService(Context.AUDIO_SERVICE) as AudioManager).registerAudioDeviceCallback(deviceCallback, android.os.Handler(android.os.Looper.getMainLooper()))
        applyEq()
        applyOpts()
        // the lights on the back of Nothing phones (does nothing on other phones or when switched off)
        GlyphLights.start(this)
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        session = MediaLibrarySession.Builder(this, player, object : MediaLibrarySession.Callback {
                // The library holds addresses with the session of the account: only this app, the system (notification,
                // lock screen), Android Auto and the voice assistants may browse it. Other apps keep the plain play buttons.
                override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
                    if (trustedController(session, controller)) return super.onConnect(session, controller)
                    // other apps may pause or skip, but neither set songs nor read the queue or song details: its sound addresses
                    // carry the session of the account
                    val play = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
                        .removeAll(
                            androidx.media3.common.Player.COMMAND_CHANGE_MEDIA_ITEMS,
                            androidx.media3.common.Player.COMMAND_SET_MEDIA_ITEM,
                            androidx.media3.common.Player.COMMAND_GET_TIMELINE,
                            androidx.media3.common.Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
                            // the cover address in the metadata carries the session too
                            androidx.media3.common.Player.COMMAND_GET_METADATA,
                        )
                        .build()
                    return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                        .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS)
                        .setAvailablePlayerCommands(play)
                        .build()
                }

                override fun onGetLibraryRoot(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    params: LibraryParams?
                ): ListenableFuture<LibraryResult<MediaItem>> {
                    // the car may search by voice and by keyboard
                    val extras = android.os.Bundle().apply { putBoolean("android.media.browse.SEARCH_SUPPORTED", true) }
                    return Futures.immediateFuture(LibraryResult.ofItem(library.root(), LibraryParams.Builder().setExtras(extras).build()))
                }

                override fun onGetChildren(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    parentId: String,
                    page: Int,
                    pageSize: Int,
                    params: LibraryParams?
                ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = io.submit<LibraryResult<ImmutableList<MediaItem>>> {
                    val all = library.children(parentId)
                    val from = (page.toLong() * pageSize).coerceAtMost(all.size.toLong()).toInt()
                    val to = (from.toLong() + pageSize).coerceAtMost(all.size.toLong()).toInt()
                    LibraryResult.ofItemList(ImmutableList.copyOf(all.subList(from, to)), params)
                }

                override fun onGetItem(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    mediaId: String
                ): ListenableFuture<LibraryResult<MediaItem>> {
                    val it = library.folderItem(mediaId) ?: library.item(mediaId)
                        ?: return Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE))
                    return Futures.immediateFuture(LibraryResult.ofItem(it, null))
                }

                // search in the car: the results are kept until the car asks for them
                // kept with the sign-in it was made under: another account never sees them
                private var found: Triple<Int, String, List<MediaItem>>? = null
                override fun onSearch(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    query: String,
                    params: LibraryParams?
                ): ListenableFuture<LibraryResult<Void>> = io.submit<LibraryResult<Void>> {
                    val g = library.generation()
                    val list = library.search(query)
                    found = Triple(g, query, list)
                    session.notifySearchResultChanged(browser, query, list.size, params)
                    LibraryResult.ofVoid()
                }

                override fun onGetSearchResult(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    query: String,
                    page: Int,
                    pageSize: Int,
                    params: LibraryParams?
                ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = io.submit<LibraryResult<ImmutableList<MediaItem>>> {
                    val all = found?.takeIf { it.first == library.generation() && it.second == query }?.third ?: library.search(query)
                    val from = (page.toLong() * pageSize).coerceAtMost(all.size.toLong()).toInt()
                    val to = (from.toLong() + pageSize).coerceAtMost(all.size.toLong()).toInt()
                    LibraryResult.ofItemList(ImmutableList.copyOf(all.subList(from, to)), params)
                }

                // Items from the app arrive without their URI; restore it from the request metadata.
                // Items from the car or an assistant carry only an id or a spoken search: looked up on the server.
                override fun onAddMediaItems(
                    mediaSession: MediaSession,
                    controller: MediaSession.ControllerInfo,
                    mediaItems: MutableList<MediaItem>
                ): ListenableFuture<MutableList<MediaItem>> {
                    if (mediaItems.none { needsLookup(it) }) return Futures.immediateFuture(mediaItems.map(::withUri).toMutableList())
                    return io.submit<MutableList<MediaItem>> { mediaItems.flatMap { resolve(it) }.toMutableList() }
                }

                // a new queue starts a new error streak (adding songs does not)
                // a pause (or stop) while the music waits to carry on after an assistant or a call: the player is
                // paused already, so this sends no event of its own; the user wants it to stay paused
                @Deprecated("Media3 still calls it for every player command")
                override fun onPlayerCommandRequest(session: MediaSession, controller: MediaSession.ControllerInfo, playerCommand: Int): Int {
                    if (playerCommand == androidx.media3.common.Player.COMMAND_PLAY_PAUSE || playerCommand == androidx.media3.common.Player.COMMAND_STOP) {
                        focus?.userPaused()
                    }
                    @Suppress("DEPRECATION")
                    return super.onPlayerCommandRequest(session, controller, playerCommand)
                }

                override fun onSetMediaItems(
                    mediaSession: MediaSession,
                    controller: MediaSession.ControllerInfo,
                    mediaItems: MutableList<MediaItem>,
                    startIndex: Int,
                    startPositionMs: Long
                ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
                    skipBudget = -1
                    // one song tapped in the car: its whole list plays from there on, like Spotify (also when the car
                    // sends the song back with its address)
                    val tapped = mediaItems.singleOrNull()?.takeIf { it.requestMetadata.searchQuery == null }?.let { library.listFor(it.mediaId) }
                    if (tapped != null) return Futures.immediateFuture(MediaSession.MediaItemsWithStartPosition(tapped.first, tapped.second, startPositionMs))
                    if (mediaItems.none { needsLookup(it) }) {
                        return super.onSetMediaItems(mediaSession, controller, mediaItems, startIndex, startPositionMs)
                    }
                    return io.submit<MediaSession.MediaItemsWithStartPosition> {
                        val list = mediaItems.flatMap { resolve(it) }
                        // nothing found for a spoken search: the music that is playing keeps playing
                        if (list.isEmpty()) throw IllegalStateException("nothing found")
                        MediaSession.MediaItemsWithStartPosition(list, startIndex.coerceIn(0, list.size - 1), startPositionMs)
                    }
                }
            })
            .setSessionActivity(open)
            .build()
    }

    /** This app, the system UI, Android Auto, Google's assistant apps (Gemini, Google app) and Wear/Automotive hosts. */
    private fun trustedController(session: MediaSession, c: MediaSession.ControllerInfo): Boolean {
        if (c.uid == android.os.Process.myUid() || c.uid == android.os.Process.SYSTEM_UID) return true
        // the car and assistant roles are claims of the connecting app: they count only for a known package below
        if (c.packageName !in TRUSTED_PACKAGES) return false
        // the name must belong to the app that really connects (another app could claim it)
        val owns = runCatching { packageManager.getPackagesForUid(c.uid)?.contains(c.packageName) == true }.getOrDefault(false)
        if (!owns) return false
        // and it must come with the phone (Android Auto, Google app, system UI): a sideloaded app with the same name gets nothing
        return runCatching {
            (packageManager.getApplicationInfo(c.packageName, 0).flags and android.content.pm.ApplicationInfo.FLAG_SYSTEM) != 0
        }.getOrDefault(false)
    }

    /** An item from the car or an assistant: no address of its own (the app always sends one along). */
    private fun needsLookup(item: MediaItem): Boolean =
        item.requestMetadata.mediaUri == null && item.localConfiguration?.uri == null

    private fun withUri(item: MediaItem): MediaItem {
        val uri = item.requestMetadata.mediaUri ?: item.localConfiguration?.uri
        return if (uri == null) item else item.buildUpon().setUri(uri).build()
    }

    /** A spoken search ("play … on Streyn", empty = just play music) or a song picked in the car, as playable items. */
    private fun resolve(item: MediaItem): List<MediaItem> {
        if (!needsLookup(item)) return listOf(withUri(item))
        val q = item.requestMetadata.searchQuery
        if (q != null) return library.search(q)
        return listOfNotNull(library.item(item.mediaId))
    }

    /**
     * Runs here and not in the app's screen, so it also works with the screen off or the app closed:
     * a network error tries the same song again where it stopped, anything else moves on to the next song.
     */
    private fun handleError(p: ExoPlayer, error: androidx.media3.common.PlaybackException) {
        val item = p.currentMediaItem
        // only one retry waits at a time (also when the same song failed again meanwhile)
        cancelRetry()
        if (item !== errItem) {
            errItem = item
            errTries = 0
            errTotal = 0
        }
        // the server could not find the song anywhere (404/410): trying again changes nothing, so on to the next one at once
        val missing = isMissing(error)
        if (missing) onNotice?.invoke("song_not_on_ytm")
        val network = error.errorCode in 2000..2999 && !missing
        // a song that already played and broke off mid-way (cut or mixed-up stream data, audio output
        // switched): once more from the same place too, instead of jumping to the next song
        val midSong = !missing && p.currentPosition > 2_000 && errTries == 0
        if ((network && errTries < 3 || midSong) && errTotal < 8) {
            errTotal++
            errTries++
            val wait = 1_500L * errTries
            // with the screen off the wait would otherwise stop until the phone wakes up
            retryLock.acquire(wait + 10_000)
            ui.postDelayed(retry, wait)
            return
        }
        if (skipBudget < 0) skipBudget = p.mediaItemCount - 1
        if (skipBudget > 0 && p.hasNextMediaItem()) {
            skipBudget--
            // keeps playWhenReady: a pause the user made meanwhile stays a pause
            p.seekToNextMediaItem()
            p.prepare()
        }
    }

    /** Loads the current song again where it stopped (prepare keeps song and position, also a seek made meanwhile). */
    private val retry = Runnable {
        if (retryLock.isHeld) retryLock.release()
        val p = PlaybackService.player ?: return@Runnable
        if (p.playerError != null && p.currentMediaItem === errItem) p.prepare()
    }

    /** Crossfade and same song volume from the app's settings. */
    private fun applyOpts() {
        val o = runCatching { JSONObject(prefs.getString("playopts", null) ?: "{}") }.getOrNull() ?: JSONObject()
        crossfade = o.optDouble("crossfade", 0.0)
        ui.removeCallbacks(fadeTick)
        if (crossfade > 0) ui.post(fadeTick)
        else dropTail()
        if (crossfade <= 0 && lastK != 1f) {
            lastK = 1f
            PlaybackService.player?.let { applyVol(it) }
        }
        val norm = o.optBoolean("normalize", false)
        if (android.os.Build.VERSION.SDK_INT < 28 || audioSession <= 0) return
        runCatching {
            if (!norm) {
                dyn?.enabled = false
                return
            }
            val d = dyn ?: android.media.audiofx.DynamicsProcessing(
                0, audioSession,
                android.media.audiofx.DynamicsProcessing.Config.Builder(
                    android.media.audiofx.DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION, 2,
                    false, 0, true, 1, false, 0, true
                ).build()
            ).also { dyn = it }
            // quiet songs come up, loud ones get held back, a limiter keeps peaks clean
            d.setMbcBandAllChannelsTo(0, android.media.audiofx.DynamicsProcessing.MbcBand(true, 20000f, 10f, 400f, 4f, -24f, 12f, -90f, 1f, 0f, 5f))
            d.setLimiterAllChannelsTo(android.media.audiofx.DynamicsProcessing.Limiter(true, true, 0, 1f, 60f, 10f, -2f, 0f))
            d.enabled = true
        }
    }

    /** Maps the app's 10 bands (31 Hz to 16 kHz) plus preamp onto the bands this device offers. */
    private fun applyEq() {
        val e = eq ?: return
        runCatching {
            val raw = prefs.getString("eq", null)
            val cfg = if (raw.isNullOrEmpty()) null else JSONObject(raw)
            val on = cfg?.optBoolean("on", false) ?: false
            if (!on) {
                e.setEnabled(false)
                return
            }
            val gains = cfg!!.optJSONArray("gains")
            val g = DoubleArray(FREQS.size) { gains?.optDouble(it, 0.0) ?: 0.0 }
            val pre = cfg.optDouble("pre", 0.0)
            val range = e.bandLevelRange // millibel
            for (b in 0 until e.numberOfBands) {
                val hz = e.getCenterFreq(b.toShort()) / 1000.0
                val db = interpolate(hz, g) + pre
                val mb = (db * 100).toInt().coerceIn(range[0].toInt(), range[1].toInt())
                e.setBandLevel(b.toShort(), mb.toShort())
            }
            e.setEnabled(true)
        }
    }

    private fun interpolate(hz: Double, g: DoubleArray): Double {
        if (hz <= FREQS.first()) return g.first()
        if (hz >= FREQS.last()) return g.last()
        for (i in 0 until FREQS.size - 1) {
            if (hz <= FREQS[i + 1]) {
                val t = (ln(hz) - ln(FREQS[i])) / (ln(FREQS[i + 1]) - ln(FREQS[i]))
                return g[i] + (g[i + 1] - g[i]) * t
            }
        }
        return 0.0
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

    /** The app was swiped away from the recent apps. */
    private var taskGone = false

    override fun onTaskRemoved(rootIntent: Intent?) {
        taskGone = true
        saveSpot()
        val p = session?.player
        // paused for an assistant or a call and about to carry on by itself: the service must stay
        if (p == null || p.mediaItemCount == 0 || (!p.playWhenReady && focus?.waiting != true)) {
            stopSelf()
        }
    }

    companion object {
        /** Outputs that mean "headphones": when one goes away, the music must not carry on out of the speaker. */
        private val HEADPHONES = setOf(
            android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES, android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET,
            android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, android.media.AudioDeviceInfo.TYPE_USB_HEADSET,
            26 /* TYPE_BLE_HEADSET */,
        )
        /** The server answered that this song is nowhere to be found (404/410), so a retry cannot help. */
        /** Tells the open app screen about a song that was skipped (the player error itself is cleared by then). */
        @Volatile var onNotice: ((String) -> Unit)? = null
        fun isMissing(e: androidx.media3.common.PlaybackException): Boolean {
            if (e.errorCode != androidx.media3.common.PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS) return false
            val code = (e.cause as? androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException)?.responseCode
                ?: Regex("\\b(\\d{3})\\b").find(e.cause?.message ?: e.message ?: "")?.groupValues?.get(1)?.toIntOrNull()
            return code == 404 || code == 410
        }
        /** Audio session of the player, for the visualizer in the activity (same process). */
        @Volatile var audioSession = 0
        /** The player, so the activity can send the sound to the device picked in the app. */
        @Volatile var player: ExoPlayer? = null
        /** When the crossfade last moved the player on to the next song (elapsedRealtime), so the app counts it as "ended". */
        @Volatile var crossfadeAt = 0L
        /** The song the crossfade moved on to; taken once by the app (-1 = none). */
        @Volatile var crossfadeTo = -1
    }

    override fun onDestroy() {
        // the player is gone and no screen of the app is left: the server on the phone ("On this device") ends too
        if (MainActivity.alive <= 0) {
            DeviceServer.markDown()
            Thread { DeviceServer.stop() }.start()
        }
        saveSpot()
        ui.removeCallbacks(spotTick)
        GlyphLights.stop()
        audioSession = 0
        player = null
        prefs.unregisterOnSharedPreferenceChangeListener(eqListener)
        focus?.stop()
        focus = null
        runCatching { (getSystemService(Context.AUDIO_SERVICE) as AudioManager).unregisterAudioDeviceCallback(deviceCallback) }
        eq?.release()
        ui.removeCallbacks(fadeTick)
        dropTail()
        // nothing waiting may touch the player once it is released (a retry after an error)
        ui.removeCallbacksAndMessages(null)
        if (retryLock.isHeld) retryLock.release()
        runCatching { dyn?.release() }
        eq = null
        session?.run {
            player.release()
            release()
        }
        session = null
        io.shutdownNow()
        library.close()
        super.onDestroy()
    }
}

/** Android Auto, the Google app (Assistant), Gemini, Android's system UI and the Wear/Auto bridges. */
private val TRUSTED_PACKAGES = setOf(
    "com.google.android.projection.gearhead",
    "com.google.android.googlequicksearchbox",
    "com.google.android.apps.bard",
    "com.android.systemui",
    "com.google.android.carassistant",
    "com.google.android.wearable.app",
    "com.android.car.media",
)

private val FREQS = doubleArrayOf(31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0)
