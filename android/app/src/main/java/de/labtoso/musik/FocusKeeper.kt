package de.labtoso.musik

import android.content.Context
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.media3.common.Player

/**
 * Audio focus like a music app should handle it, but without stopping for every game or app:
 *  - calls and recordings pause the music and it carries on afterwards
 *  - another music, video or podcast app that starts playing pauses it (as in Spotify)
 *  - games, short app sounds and apps that only grab focus keep the music running
 *    (lowered while a short sound plays, at full volume otherwise)
 *  - assistants and AI apps (Gemini, ChatGPT voice, ...), calls and recordings pause it only while they talk or
 *    listen: once it is quiet again the music carries on by itself, also when the other app took the focus for
 *    good and never gives it back (it used to stay paused until Streyn was opened)
 * With the setting "keep playing over other apps" off, it behaves like the standard player.
 */
class FocusKeeper(
    context: Context,
    private val player: Player,
    private val prefs: SharedPreferences,
    /** Volume factor for ducking (1 = normal). The service multiplies it into the player volume. */
    private val duck: (Float) -> Unit,
    /** The wait ended without the music playing again (given up, another music app, the user's pause). */
    private val onWaitGiveUp: () -> Unit = {},
) {
    private val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val main = Handler(Looper.getMainLooper())
    private val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()
    private val listener = AudioManager.OnAudioFocusChangeListener { onFocus(it) }
    private val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attrs)
        .setWillPauseWhenDucked(false)
        .setOnAudioFocusChangeListener(listener, main)
        .build()

    private var held = false
    /** Paused because of a call or a short sound from another app: play again once focus comes back. */
    private var resumeOnGain = false
    /** Lost focus but kept playing: watch for a media app starting late. */
    private var watching = false
    private var watchTransient = false
    private var base = Counts(0, 0, 0, 0)
    private val retakes = ArrayDeque<Long>()
    private var decide: Runnable? = null
    /** Whether the loss that [decide] waits on was a short one. */
    private var decideTransient = false
    private var stopped = false
    /**
     * Paused for a talking or listening app (assistant, AI app, call, recording): what played next to us before it.
     * While set, the music carries on by itself once nothing above this plays or records any more.
     */
    private var waitBase: Counts? = null
    private var waitStart = 0L
    /** The other app only borrowed the focus: it should hand it back, so give it more time before taking it. */
    private var waitExpectGain = false
    private var quietSince = 0L
    /** Since when another app's stream has been running without a break while waiting (0 = none). */
    private var talkSince = 0L
    /** Recent automatic resumes: an app that keeps taking the focus back gets longer and longer breaks. */
    private val resumes = ArrayDeque<Long>()
    private val waitTick = Runnable { checkResume() }
    /** Keeps the checks going with the screen off; only held while waiting, at most [MAX_WAIT]. */
    private val waitLock = (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "streyn:resume")
        .apply { setReferenceCounted(false) }
    /** Calls and voice chats of AI apps (communication mode) end without any audio event: watch the mode too. */
    private val modeListener: Any? = if (android.os.Build.VERSION.SDK_INT >= 31)
        AudioManager.OnModeChangedListener { if (waitBase != null) checkResume() else resumeIfBack() } else null
    /** Audio outputs our own player has open right now; they are taken out of every count. */
    private var ownTracks = 0
    /** Our player just opened or closed an output: the system's list may lag behind until then. */
    private var graceUntil = 0L
    /** Grace over: judge what changed meanwhile with the same rule. The base keeps foreign streams out. */
    private val recheck = Runnable {
        if (stopped || decide != null) return@Runnable
        val now = count(am.activePlaybackConfigurations)
        if (!watching) base = now
        else if (player.playWhenReady && act(now, watchTransient)) Unit
        else lowerBase(now)
    }

    /** A foreign music or video stream ended while we kept playing: the next one that starts must count as new. */
    private fun lowerBase(now: Counts) {
        if (now.media < base.media) base = base.copy(media = now.media)
        if (now.talk < base.talk) base = base.copy(talk = now.talk)
    }

    private val keepOn get() = prefs.getBoolean("play_keepWithApps", true)

    private val playbackCallback = object : AudioManager.AudioPlaybackCallback() {
        override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>) {
            if (stopped) return
            if (waitBase != null) return checkResume()
            if (!player.playWhenReady || System.currentTimeMillis() < graceUntil) return
            // the snapshot arrives later through a handler and may be older than [ownTracks]: count what plays now
            // still waiting after a focus loss: decide the moment the other app's sound shows up, so a game
            // does not leave the music muted (Android 12+) for the whole wait
            if (decide != null) {
                val now = count(am.activePlaybackConfigurations)
                if (now.media > base.media || now.talk > base.talk || now.game > base.game) {
                    cancelDecide()
                    judge(decideTransient)
                } else lowerBase(now)
                return
            }
            if (!watching) return
            // a music or video app, or an assistant that talks, started after all: give way to it
            val now = count(am.activePlaybackConfigurations)
            if (!act(now, watchTransient)) lowerBase(now)
        }
    }

    /** A recording that starts later (voice message, video) without asking for focus also pauses the music. */
    private val recordingCallback = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: MutableList<android.media.AudioRecordingConfiguration>) {
            if (stopped) return
            // waiting already: maybe the recording that held us is over now
            if (waitBase != null) return checkResume()
            // paused for a short loss (also with the setting off), focus is back and the recording that held
            // the music has ended now: carry on
            if (resumeIfBack()) return
            if (!player.playWhenReady || !keepOn || configs.none(::realRecording)) return
            // someone records (voice message, assistant listening): pause until it is over, then carry on by itself
            softPause(expectGain = !held && ((watching && watchTransient) || (decide != null && decideTransient)))
        }
    }

    init {
        am.registerAudioPlaybackCallback(playbackCallback, main)
        am.registerAudioRecordingCallback(recordingCallback, main)
        if (android.os.Build.VERSION.SDK_INT >= 31) {
            am.addOnModeChangedListener({ main.post(it) }, modeListener as AudioManager.OnModeChangedListener)
        }
    }

    /** Focus is back after a short loss and the call or recording that held the music is over: carry on. */
    private fun resumeIfBack(): Boolean {
        if (stopped || !held || !resumeOnGain || inCall()) return false
        resumeOnGain = false
        player.play()
        return true
    }

    /** Paused and waiting to carry on by itself after an assistant, a call or a recording. */
    val waiting get() = waitBase != null

    /**
     * Same rule as the decision after a focus loss, so a late start is judged the same way.
     * A music or video app pauses like in Spotify; an app that talks (assistant, AI app, podcast) or an unknown
     * stream after a lasting loss pauses only until it is quiet again. Returns whether it paused.
     */
    private fun act(now: Counts, transient: Boolean): Boolean {
        if (now.media > base.media) {
            pauseFor(transient)
            return true
        }
        if (now.talk > base.talk || (!transient && now.unknown > base.unknown && now.game <= base.game)) {
            softPause(expectGain = transient)
            return true
        }
        return false
    }

    /** Called when the player starts or stops wanting to play. */
    fun onPlayWhenReady(play: Boolean) {
        if (stopped) return
        if (play) {
            resumeOnGain = false
            endWait()
            if (!held) obtain()
        } else if (!resumeOnGain) {
            release()
        }
    }

    /**
     * The player opened (+1) or closed (-1) an audio output, for example for a song with another sample rate.
     * It belongs to us, so it must not look like another app starting to play.
     */
    fun ownTrackChanged(delta: Int) {
        ownTracks = (ownTracks + delta).coerceAtLeast(0)
        graceUntil = System.currentTimeMillis() + GRACE
        main.removeCallbacks(recheck)
        main.postDelayed(recheck, GRACE)
    }

    private fun obtain() {
        base = count(am.activePlaybackConfigurations)
        val r = am.requestAudioFocus(request)
        held = r == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        // refused (a call is running): stay paused, as any player would
        if (!held && r == AudioManager.AUDIOFOCUS_REQUEST_FAILED) {
            resumeOnGain = false
            player.pause()
        }
    }

    private fun release() {
        cancelDecide()
        endWait()
        watching = false
        duck(1f)
        // also after a short loss: the request must leave the system's focus stack
        am.abandonAudioFocusRequest(request)
        held = false
    }

    private fun onFocus(change: Int) {
        if (stopped) return
        when (change) {
            AudioManager.AUDIOFOCUS_GAIN -> {
                held = true
                cancelDecide()
                watching = false
                // what plays now next to us is the new starting point for the next loss
                base = count(am.activePlaybackConfigurations)
                duck(1f)
                if (resumeOnGain && !inCall()) {
                    resumeOnGain = false
                    endWait()
                    player.play()
                }
                // still a call or a recording: the wait goes on and plays once it is over
            }
            // the system lowers the music by itself (navigation, notifications)
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> Unit
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                held = false
                lost(transient = true)
            }
            AudioManager.AUDIOFOCUS_LOSS -> {
                held = false
                lost(transient = false)
            }
        }
    }

    private fun lost(transient: Boolean) {
        cancelDecide()
        if (!player.playWhenReady) return
        if (!keepOn) return pauseFor(transient)
        // a call, a voice chat or someone recording: pause until it is over, then carry on by itself
        // (after a lasting loss no focus comes back, so waiting for it alone would leave the music off)
        if (inCall()) return softPause(expectGain = transient)
        // lower the music right away for a short sound, then look at what the other app plays
        if (transient) duck(DUCK)
        lateinit var r: Runnable
        r = Runnable {
            // our own output changed meanwhile: wait until the system's list has caught up
            val left = graceUntil - System.currentTimeMillis()
            if (left > 0) {
                main.postDelayed(r, left)
            } else {
                decide = null
                judge(transient)
            }
        }
        decide = r
        decideTransient = transient
        // the other app usually opens its audio a moment after it asked for focus;
        // and if our own output just changed, wait until the system's list has caught up
        val wait = maxOf(if (transient) 350L else 900L, graceUntil - System.currentTimeMillis())
        main.postDelayed(r, wait)
    }

    private fun judge(transient: Boolean) {
        if (!player.playWhenReady) return
        if (inCall()) return softPause(expectGain = transient)
        val now = count(am.activePlaybackConfigurations)
        // video players without a content type look like an assistant too; a new game sound next to it means a game
        if (act(now, transient)) return
        lowerBase(now)
        // a game or an app sound: keep playing
        watching = true
        watchTransient = transient
        if (transient) return
        // Since Android 12 the system mutes a player that lost focus to another app until it asks again.
        // Ask once more so the music stays audible next to the game. If the other app keeps taking it back,
        // stop fighting and pause, and carry on once that app is quiet again (an AI app that grabs the focus
        // for every answer would otherwise leave the music off for good).
        val t = System.currentTimeMillis()
        while (retakes.isNotEmpty() && t - retakes.first() > 60_000) retakes.removeFirst()
        if (retakes.size >= 2) return softPause(expectGain = false)
        retakes.addLast(t)
        held = am.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun pauseFor(transient: Boolean) {
        cancelDecide()
        endWait()
        watching = false
        duck(1f)
        resumeOnGain = transient
        player.pause()
        if (!transient) release()
    }

    /**
     * Pause for an app that talks or listens and carry on by itself once it is quiet again.
     * [expectGain]: the other app only borrowed the focus and should give it back, so do not take it early.
     */
    private fun softPause(expectGain: Boolean) {
        // what played next to us before the other app started is the measure for "quiet again"
        val b = base
        cancelDecide()
        watching = false
        duck(1f)
        resumeOnGain = true
        player.pause()
        // own paused output may or may not stay in the system's list: compare all music outputs, ours included,
        // so a music app that starts meanwhile is always seen (taking ours out could hide it)
        // measured at the first check, once our pause has reached the player thread and the system's list
        waitBase = b.copy(rawMedia = UNSET)
        waitExpectGain = expectGain
        waitStart = SystemClock.elapsedRealtime()
        quietSince = waitStart
        talkSince = 0L
        waitLock.acquire(MAX_WAIT + 10_000)
        main.removeCallbacks(waitTick)
        main.postDelayed(waitTick, TICK)
    }

    private fun endWait() {
        if (waitBase == null) return
        waitBase = null
        main.removeCallbacks(waitTick)
        if (waitLock.isHeld) waitLock.release()
    }

    /**
     * Stop waiting and stay paused like any player, for example because the user paused or the headphones
     * went away meanwhile (a pause on a paused player sends no event of its own).
     */
    fun cancelWait() {
        if (waitBase == null) return
        resumeOnGain = false
        release()
        onWaitGiveUp()
    }

    /** The user pressed play/pause or stop while the music was paused for another app: no automatic resume. */
    fun userPaused() {
        if (waitBase != null) return cancelWait()
        if (!resumeOnGain || player.playWhenReady) return
        resumeOnGain = false
        release()
    }

    private fun recentResumes(t: Long): Int {
        while (resumes.isNotEmpty() && t - resumes.first() > 600_000) resumes.removeFirst()
        return resumes.size
    }

    /** How long it must stay quiet before the music carries on. */
    private fun quietNeeded(t: Long): Long {
        // the other app should hand the focus back by itself: only step in if it forgets to
        if (!held && waitExpectGain) return 20_000
        // an assistant is often silent for a few seconds between listening and answering: do not cut in there
        return when (recentResumes(t)) {
            0 -> 5_000
            1 -> 10_000
            2 -> 20_000
            else -> 45_000
        }
    }

    /** While waiting: carry on once nothing talks, listens or records any more. */
    private fun checkResume() {
        main.removeCallbacks(waitTick)
        val b = waitBase ?: return
        if (stopped || player.playWhenReady) return endWait()
        val t = SystemClock.elapsedRealtime()
        // a long break, or an app that keeps taking the focus back: stay paused like any player
        if (t - waitStart > MAX_WAIT || recentResumes(t) >= MAX_RESUMES) return cancelWait()
        val now = count(am.activePlaybackConfigurations)
        // a music or video app took over meanwhile: stay paused, as in Spotify
        if (b.rawMedia != UNSET && now.rawMedia > b.rawMedia) return cancelWait()
        // before that measure: compare with the other apps' music from before the pause; more than that plus all
        // our own outputs, or more after taking ours out, can only be another app
        if (b.rawMedia == UNSET && (now.media > b.media || now.rawMedia > b.media + ownTracks)) return cancelWait()
        // a spoken or unknown stream that runs on and on is a podcast, an audio book or a video, not an answer
        val busy = now.talk > b.talk || now.unknown > b.unknown
        // a voice chat or call is not a podcast: it may run as long as it likes
        if (!busy || inCall()) talkSince = 0L
        else if (talkSince == 0L) talkSince = t
        else if (t - talkSince > LONG_TALK && !inCall()) return cancelWait()
        // something that played before stopped meanwhile: a new start of the same kind counts as new
        waitBase = Counts(minOf(b.media, now.media), minOf(b.talk, now.talk), minOf(b.unknown, now.unknown), minOf(b.game, now.game), when {
            b.rawMedia != UNSET -> minOf(b.rawMedia, now.rawMedia)
            // give our own pause a moment to show up in the system's list before taking the measure
            t - waitStart >= TICK -> now.rawMedia
            else -> UNSET
        })
        val quiet = !inCall() && now.talk <= b.talk && now.unknown <= b.unknown && now.game <= b.game
        if (!quiet) quietSince = t
        else if (t - quietSince >= quietNeeded(t)) {
            if (held || am.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                held = true
                endWait()
                base = now
                resumeOnGain = false
                resumes.addLast(t)
                // a stream that broke off while paused needs loading again
                if (player.playbackState == Player.STATE_IDLE) player.prepare()
                player.play()
                return
            }
            quietSince = t
        }
        main.postDelayed(waitTick, TICK)
    }

    private fun inCall(): Boolean {
        val m = am.mode
        if (m == AudioManager.MODE_IN_CALL || m == AudioManager.MODE_IN_COMMUNICATION || m == AudioManager.MODE_RINGTONE) return true
        if (android.os.Build.VERSION.SDK_INT >= 30 && m == AudioManager.MODE_CALL_SCREENING) return true
        // someone records a voice message or a video: the music must not end up in it
        return am.activeRecordingConfigurations.any(::realRecording)
    }

    /** Hotword listening ("Hey Google") and silenced recordings are not someone recording. */
    private fun realRecording(c: android.media.AudioRecordingConfiguration): Boolean {
        if (c.clientAudioSource == HOTWORD_SOURCE) return false
        return !(android.os.Build.VERSION.SDK_INT >= 29 && c.isClientSilenced)
    }

    private fun cancelDecide() {
        decide?.let { main.removeCallbacks(it) }
        decide = null
    }

    fun stop() {
        stopped = true
        resumeOnGain = false
        main.removeCallbacks(recheck)
        release()
        if (android.os.Build.VERSION.SDK_INT >= 31) {
            runCatching { am.removeOnModeChangedListener(modeListener as AudioManager.OnModeChangedListener) }
        }
        runCatching { am.unregisterAudioPlaybackCallback(playbackCallback) }
        runCatching { am.unregisterAudioRecordingCallback(recordingCallback) }
    }

    /** media = music and video, talk = assistants, voice chats and spoken content, unknown = no content type. */
    /** rawMedia = music and video outputs including our own (only used while paused and waiting). */
    private data class Counts(val media: Int, val talk: Int, val unknown: Int, val game: Int, val rawMedia: Int = 0)

    private fun count(list: List<AudioPlaybackConfiguration>): Counts {
        var media = 0
        var talk = 0
        var unknown = 0
        var game = 0
        for (c in list) {
            val a = c.audioAttributes
            when (a.usage) {
                AudioAttributes.USAGE_MEDIA -> when (a.contentType) {
                    AudioAttributes.CONTENT_TYPE_MUSIC, AudioAttributes.CONTENT_TYPE_MOVIE -> media++
                    // read-aloud answers of AI apps, audio books, podcasts
                    AudioAttributes.CONTENT_TYPE_SPEECH -> talk++
                    AudioAttributes.CONTENT_TYPE_UNKNOWN -> unknown++
                }
                AudioAttributes.USAGE_ASSISTANT, AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY,
                AudioAttributes.USAGE_VOICE_COMMUNICATION -> talk++
                AudioAttributes.USAGE_GAME -> game++
            }
        }
        // our own player plays music: take its outputs out
        return Counts((media - ownTracks).coerceAtLeast(0), talk, unknown, game, media)
    }

    companion object {
        private const val DUCK = 0.25f
        private const val GRACE = 1500L
        /** How often the wait looks whether it is quiet again (events trigger a look in between). */
        private const val TICK = 2_000L
        /** rawMedia of the wait not measured yet. */
        private const val UNSET = -1
        /** A bit below the 10 minutes the player keeps its service in the foreground after a pause (Media3). */
        private const val MAX_WAIT = 9 * 60_000L
        /** Automatic resumes within 10 minutes before giving up on an app that keeps taking the focus. */
        private const val MAX_RESUMES = 4
        /** Another app talking this long without a break is a podcast or video, not an assistant's answer. */
        private const val LONG_TALK = 60_000L
        /** MediaRecorder.AudioSource.HOTWORD (hidden in the SDK). */
        private const val HOTWORD_SOURCE = 1999
    }
}
