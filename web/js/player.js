// Queue + playback. Two engines with the same interface:
//  - HtmlEngine: <audio> element (browser, desktop)
//  - NativeEngine: Android bridge (ExoPlayer service, keeps playing in background)
import { api, streamUrl, coverUrl, post, get, ytSongUrl, ytAudioUrl, podAudioUrl, audioOut, extCovers, audioPrefs } from './api.js';
import { extTrack } from './sources.js';
import { YouTubeAdapter, SoundCloudAdapter, SpotifyAdapter, DeezerAdapter, showStage } from './engines.js';
import { toBands } from './viz.js';
import { findOnYouTube, spotify } from './sources.js';
const NQ_KEY = 'musik.nativeQueue';
// like Spotify: the last queue, song and position, kept on this device so a closed app starts where it was
const SESSION_KEY = 'musik.session';
const SPOT_KEY = 'musik.sessionSpot';
const SESSION_MAX = 500;
const spotifyReady = () => {
  try {
    return spotify.connected();
  } catch {
    return false;
  }
};

export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

/** A tenth of a second of silence (8 kHz, 8 bit mono), to let a browser play after one tap. */
const SILENT_WAV = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAAA' + 'gICA'.repeat(266) + 'gIA==';

class HtmlEngine extends EventTarget {
  constructor() {
    super();
    // two players: while one song fades out (crossfade) the next one already plays in the other
    this.els = [this.#makeAudio(), this.#makeAudio()];
    this.audio = this.els[0];
    this.tail = null; // { el, from, at, len }: the song that fades out under the next one
    this.spareUrl = ''; // what the other player already loads (the next song, shortly before the crossfade)
    this.adapters = {};
    this.active = null; // adapter of another platform, or null for <audio>
    this.volume = 1;
    this.items = [];
    this.index = -1;
    this.repeat = 'off';
  }
  /** An <audio> element whose events only count while it holds the current song. */
  #makeAudio() {
    const a = new Audio();
    audioOut.add(a);
    a.preload = 'auto';
    a.crossOrigin = 'anonymous';
    const on = (type, fn) => a.addEventListener(type, (ev) => a === this.audio && fn(ev));
    // the last place really played: at 'ended' some browsers report the full length as the position
    a.addEventListener('loadstart', () => (a.lastT = 0));
    // (not the last update that comes with the end itself, it already says the full length)
    a.addEventListener('timeupdate', () => !a.ended && Number.isFinite(a.currentTime) && (a.lastT = a.currentTime));
    on('timeupdate', () => this.#emit('time', { position: a.currentTime, duration: a.duration || 0 }));
    on('durationchange', () => this.#emit('time', { position: a.currentTime, duration: a.duration || 0 }));
    on('play', () => this.#emit('playing', { playing: true }));
    on('pause', () => this.#emit('playing', { playing: false }));
    on('waiting', () => this.#emit('buffering', { buffering: true }));
    on('playing', () => this.#emit('buffering', { buffering: false }));
    on('error', () => {
      if (this.index < 0 || !a.getAttribute('src')) return;
      const cur = this.items[this.index];
      // cut off in the middle (network, server stream): first carry on from the same place
      // (broken again before the place was reached: the place it was meant to start at)
      if (this.#resume(cur, this.pendingSeek ? this.pendingAt : a.currentTime)) return;
      if (cur?.streamed && cur.url) return this.#streamFailed(cur);
      this.#emit('error', { message: 'playback' });
      // skip broken files instead of stopping
      this.#skipAfterError(800);
    });
    on('playing', () => (this.fails = 0));
    // how long a start took (tap or skip until sound), in the console at the "verbose" level
    on('playing', () => {
      if (!this.startT) return;
      console.debug(`[start] ${Math.round(performance.now() - this.startT)} ms${this.startHow ? ' (' + this.startHow + ')' : ''}`);
      this.startT = 0;
    });
    a.addEventListener('playing', () => (a.blessed = true));
    on('timeupdate', () => this.#preloadNext());
    // the next song failed to load ahead: it gets its normal start (with its own error handling) instead
    a.addEventListener('error', () => {
      if (a === this.audio || !this.spareUrl || !a.getAttribute('src')) return;
      this.spareBad = this.spareUrl;
      this.spareUrl = '';
    });
    on('ended', () => {
      // a stream that stopped early is not the end of the song: carry on from there instead of skipping
      const cur = this.items[this.index];
      const full = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
      const known = full || Number(cur?.duration) || 0;
      const at = a.lastT || 0;
      const early = full ? at < full - 3 : known > 30 && at < known * 0.9 - 5;
      if (early && this.#resume(cur, at)) return;
      if (this.repeat === 'one') {
        // every round of the same song gets its own resumes again
        if (cur) cur._resumes = 0;
        // the same song again fades in too (crossfade)
        this.fadeIn = this.opts?.crossfade > 0;
        this.fadeK = this.fadeIn ? 0 : 1;
        this.fadeInLen = 0;
        this.#applyVol();
        a.currentTime = 0;
        a.play().catch(() => {});
        this.#emit('index', { index: this.index, reason: 'repeat' });
        return;
      }
      this.#advance('ended');
    });
    return a;
  }
  /** The <audio> element that does not hold the current song. */
  #spareEl() {
    return this.els[0] === this.audio ? this.els[1] : this.els[0];
  }
  /** Empties a player that is not needed any more. */
  #clear(el) {
    el.pause();
    if (!el.getAttribute('src')) return;
    el.removeAttribute('src');
    el.load();
  }
  /** Ends the fade-out of the previous song at once (the user skipped, paused or picked something). */
  #killTail() {
    const t = this.tail;
    if (!t) return;
    this.tail = null;
    this.#clear(t.el);
  }
  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
  /**
   * A song that already played a while and broke off: load it again at the same place, a few times per song
   * with a growing pause, before the usual error handling (other player, skip) takes over.
   */
  #resume(cur, at) {
    if (!cur?.url || cur.pod || !(at > 1) || (cur._resumes || 0) >= 3) return false;
    cur._resumes = (cur._resumes || 0) + 1;
    const load = this.loadId;
    // a seek made while it waits moves the place it carries on from
    this.resumeAt = at;
    // the broken stream reported a pause: the song still counts as playing unless the user pauses
    if (this.want !== false) this.#emit('playing', { playing: true });
    setTimeout(() => {
      // an old timer (another song or load meanwhile) leaves the newer place alone
      if (load !== this.loadId || this.items[this.index] !== cur) return;
      const pos = this.resumeAt;
      this.resumeAt = null;
      // a pause pressed while it waited stays a pause
      this.#load(this.index, pos, this.want !== false, 'retry');
    }, 500 * cur._resumes);
    return true;
  }
  /**
   * After an error: on to the next song, but stop when several in a row fail (server or network down).
   * Songs that are simply nowhere to be found (missing) are skipped further, so autoplay keeps going on its own.
   */
  #skipAfterError(ms, guard = () => true, missing = false) {
    this.fails = (this.fails || 0) + (missing ? 0.25 : 1);
    if (this.fails >= 3) {
      this.fails = 0;
      return this.#emit('playing', { playing: false });
    }
    // only for the song that failed: the user may have picked another one meanwhile
    const load = this.loadId;
    setTimeout(() => load === this.loadId && guard() && this.#advance('error'), ms);
  }
  /** The server could not stream a song: ask it why, then say so or use the YouTube player (hidden) as a last way out. */
  async #streamFailed(cur) {
    // bound to this very load: a jump away and back to the same song starts a new load the old answer must not touch
    const load = this.loadId;
    const mine = () => load === this.loadId && this.items[this.index] === cur;
    let code = 'offline';
    // no answer in time counts as offline
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(cur.url, { headers: { Range: 'bytes=0-0' }, signal: ac.signal });
      code = r.ok ? 'playback' : (await r.json().catch(() => ({}))).error || 'youtube_unreachable';
      if (ac.signal.aborted) code = 'offline';
      r.body?.cancel?.().catch?.(() => {});
    } catch {
      code = 'offline';
    } finally {
      clearTimeout(timer);
    }
    if (!mine()) return;
    if (code === 'notfound') {
      this.#emit('error', { message: 'song_not_on_ytm' });
      return this.#skipAfterError(900, mine, true);
    }
    if (code === 'offline' || code === 'unauthorized') {
      this.#emit('error', { message: code === 'offline' ? 'offline' : 'playback' });
      return this.#emit('playing', { playing: false });
    }
    // the song exists but its stream did not open: once through the official player, without showing it
    if (!cur._embedTried) {
      cur._embedTried = true;
      cur.url = '';
      cur.streamed = false;
      // a song loaded paused (e.g. by a remote command) is only made ready, not started
      return this.#load(this.index, 0, this.want !== false, 'retry');
    }
    this.#emit('error', { message: 'stream_failed' });
    this.#skipAfterError(900, mine);
  }
  #adapter(kind) {
    if (this.adapters[kind]) return this.adapters[kind];
    const Cls = { youtube: YouTubeAdapter, soundcloud: SoundCloudAdapter, spotify: SpotifyAdapter, deezer: DeezerAdapter }[kind];
    if (!Cls) return null;
    const ad = new Cls();
    const mine = (fn) => (ev) => ad === this.active && fn(ev.detail || {});
    ad.addEventListener('time', mine((d) => this.#emit('time', d)));
    ad.addEventListener('playing', mine((d) => (d.playing && (this.fails = 0), this.#emit('playing', d))));
    ad.addEventListener('buffering', mine((d) => this.#emit('buffering', d)));
    ad.addEventListener('error', mine((d) => {
      // the label switched off playing outside YouTube: quietly take the next best video for the same song
      const cur = this.items[this.index];
      const blockedId = this.ytVid || (cur?.ext?.source === 'ytmusic' ? cur.ext.id : '');
      if (d.message === 'youtube_blocked' && cur?.ext && blockedId && (cur.ext.player === 'ytfind' || cur.ext.source === 'deezer' || cur.ext.source === 'ytmusic')) {
        cur._ytSkip = [...new Set([...(cur._ytSkip || []), blockedId])];
        this.ytVid = '';
        if (cur._ytSkip.length <= 5) return this.#load(this.index, 0, true, 'retry');
      }
      this.#emit('error', { message: d.message || 'playback' });
      // a missing device would fail the same way for every song: stop instead of skipping the whole list
      if (d.message === 'spotify_no_device') return this.#emit('playing', { playing: false });
      // a video that cannot be played anywhere is like a missing song: skip it and keep autoplay going
      this.#skipAfterError(1200, () => ad === this.active, d.message === 'youtube_blocked');
    }));
    ad.addEventListener('ended', mine(() => {
      if (this.repeat === 'one') {
        // the same song again: through the normal loading (songs found on YouTube have another id than their own)
        return this.#load(this.index, 0, true, 'repeat');
      }
      this.#advance('ended');
    }));
    this.adapters[kind] = ad;
    return ad;
  }
  /** Inside a tap: browsers that want a tap for every sound (Echo Show, TVs) let this player play by itself from now on. */
  unlock() {
    const a = this.audio;
    if (this.#graph()) this.ctx.resume?.().catch(() => {});
    // a song of another platform plays through its adapter: the element still holds an older song, never start it
    if (this.active) return;
    // a song sent here before the tap was refused by the browser: it starts now, inside the tap
    if (a.src && a.paused && this.want && !a.src.startsWith('data:')) return void a.play().catch(() => {});
    if (a.src || !a.paused) return;
    a.muted = true;
    a.src = SILENT_WAV;
    // afterwards (also when the browser refused): the element is empty again, so the next tap tries anew;
    // a song set meanwhile stays untouched
    const done = () => {
      a.muted = false;
      if (a.getAttribute('src') !== SILENT_WAV) return;
      a.pause();
      a.removeAttribute('src');
      a.load();
    };
    a.play().then(done, done);
  }
  // ---------- equalizer (WebAudio, only for songs from the server) ----------
  /** WebAudio chain, built on first use: source -> preamp -> 10 filters -> analyser -> speakers. */
  #graph() {
    if (this.ctx) return true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      audioOut.add(this.ctx);
      this.pre = this.ctx.createGain();
      this.filters = EQ_FREQS.map((f, i) => {
        const b = this.ctx.createBiquadFilter();
        b.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
        b.frequency.value = f;
        b.Q.value = 1.1;
        b.gain.value = 0;
        return b;
      });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.55;
      this.fft = new Uint8Array(this.analyser.frequencyBinCount);
      this.comp = this.ctx.createDynamicsCompressor();
      this.makeup = this.ctx.createGain();
      [this.pre, ...this.filters, this.comp, this.makeup, this.analyser].reduce((a, b) => (a.connect(b), b)).connect(this.ctx.destination);
      // both players (crossfade) run through the same equalizer
      for (const el of this.els) {
        this.ctx.createMediaElementSource(el).connect(this.pre);
        el.addEventListener('play', () => this.ctx.state === 'suspended' && this.ctx.resume());
      }
      this.#normalize();
      return true;
    } catch {
      this.ctx = null;
      return false;
    }
  }
  /** Spectrum of the song playing in <audio>; false for platform players (no access to their sound). */
  bands(out) {
    if (this.active || this.audio.paused || !this.#graph()) return false;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.analyser.getByteFrequencyData(this.fft);
    toBands(this.fft, this.ctx.sampleRate, out);
    return true;
  }
  setEq(eq) {
    this.eq = eq;
    if (!eq?.on && !this.ctx) return;
    try {
      if (!this.#graph()) return;
      const on = !!eq?.on;
      this.filters.forEach((b, i) => (b.gain.value = on ? Number(eq.gains?.[i]) || 0 : 0));
      this.pre.gain.value = on ? Math.pow(10, (Number(eq.pre) || 0) / 20) : 1;
      if (this.ctx.state === 'suspended' && !this.audio.paused) this.ctx.resume();
    } catch {}
  }
  #advance(reason) {
    if (this.index + 1 < this.items.length) this.#load(this.index + 1, 0, true, reason);
    else if (this.repeat === 'all' && this.items.length) this.#load(0, 0, true, reason);
    else {
      this.#emit('index', { index: this.index, reason: 'end' });
      this.#emit('playing', { playing: false });
    }
  }
  /** Like the Msik bot: look up the next songs on YouTube already, so they start at once. */
  #prefetchYt(i) {
    clearTimeout(this.prefetchTimer);
    this.prefetchTimer = setTimeout(() => {
      for (const n of [1, 2, 3]) {
        const nx = this.items[i + n];
        if (nx?.ext && (nx.ext.player === 'ytfind' || nx.ext.source === 'deezer')) findOnYouTube(nx.ext.source + ':' + nx.ext.id, nx).catch(() => {});
      }
    }, 1500);
  }
  /** overlap: the song that played so far keeps going and fades out under this one (crossfade). */
  #load(i, pos, autoplay, reason, overlap = false) {
    const it = this.items[i];
    if (!it) return;
    // every new start of a song (also repeat all) gets its own resumes after a broken stream
    if (reason !== 'retry') it._resumes = 0;
    // any load ends a resume that was still waiting (its timer sees the new load and stops)
    this.resumeAt = null;
    if (!overlap) this.#killTail();
    // how loud the song that fades out is right now (the fade below already belongs to the new song)
    const tailFrom = this.audio.volume;
    this.index = i;
    this.loadId = (this.loadId || 0) + 1;
    this.#dropSeek();
    // fade in only when one song runs into the next, not when the user picks a song
    this.fadeIn = (reason === 'ended' || reason === 'repeat') && !pos && this.opts?.crossfade > 0;
    this.fadeK = this.fadeIn ? 0 : 1;
    // after a crossfade the new song comes up exactly as fast as the old one goes down
    this.fadeInLen = overlap ? this.overlapLen || 0 : 0;
    // (with an overlap the old song keeps its level: the volume is set once the new player holds the song)
    if (!overlap) this.#applyVol();
    // songs from Spotify and the Deezer catalog: names and covers from there, the whole song from YouTube
    const viaYt = it.ext && !it.url && (it.ext.player === 'ytfind' || it.ext.source === 'deezer' || !!it._ytSkip?.length);
    // a pause or play while the song is still being looked up wins over the autoplay asked for at the start
    this.want = autoplay;
    const kind = viaYt ? 'youtube' : it.ext?.player;
    const ad = it.ext && !it.url ? this.#adapter(kind) : null;
    // the same adapter is stopped too when the new song is still looked up: the old one must not play on (and end) meanwhile
    if (this.active && (this.active !== ad || viaYt)) this.active.stop();
    if (it.ext && !it.url) {
      this.ytVid = '';
      this.audio.pause();
      this.active = ad;
      if (!ad) {
        this.#emit('index', { index: i, reason });
        return setTimeout(() => this.#advance('error'), 300);
      }
      ad.setVolume?.(this.volume);
      if (viaYt) {
        // name and artist from Spotify, the sound from YouTube; only for this very load
        // (A, then B, then A again: the first lookup of A must not start A at its old position)
        const load = this.loadId;
        const mine = () => this.loadId === load && this.items[this.index] === it;
        this.ytVid = '';
        this.looking = load;
        findOnYouTube(it.ext.source + ':' + it.ext.id, it, it._ytSkip || [])
          .finally(() => this.looking === load && (this.looking = null))
          .then((vid) => {
            if (!mine()) return;
            if (!vid) throw Object.assign(new Error('notfound'), { code: 'notfound' });
            this.ytVid = vid;
            return ad.load(vid, pos, this.want, '');
          })
          .catch(async (e) => {
            if (!mine()) return;
            const code = e?.code || e?.message || 'playback';
            const setup = ['no_youtube_key', 'youtube_key_bad', 'youtube_quota', 'offline', 'youtube_unreachable'].includes(code);
            // the Deezer catalog still has its 30 second preview
            if (it.ext.source === 'deezer') {
              const dz = this.#adapter('deezer');
              this.active?.stop?.();
              this.active = dz;
              dz.setVolume?.(this.volume);
              return dz
                .load(it.ext.id, pos, this.want, it.ext.url)
                // paused while the preview was loading
                .then(() => mine() && !this.want && dz.pause())
                .catch((pe) => {
                  if (!mine()) return;
                  // the connection dropped while asking for the preview: stop and say so, like before
                  const stop = setup ? code : pe?.code === 'offline' ? 'offline' : '';
                  this.#emit('error', { message: stop || 'song_not_on_ytm' });
                  // the setup is broken for every song: stop; a single missing song: on to the next one by itself
                  if (stop) return this.#emit('playing', { playing: false });
                  // a pause pressed while it waits stays a pause
                  this.#skipAfterError(1200, () => mine() && this.want !== false, true);
                });
            }
            // no YouTube: play it on Spotify itself when that works (Spotify Premium, browser or Spotify app open)
            if (setup && it.ext.source === 'spotify' && spotifyReady()) {
              const sp = this.#adapter('spotify');
              this.active = sp;
              sp.setVolume?.(this.volume);
              return sp.load(it.ext.id, pos, this.want).then(() => mine() && !this.want && sp.pause());
            }
            this.#emit('error', { message: code });
            if (setup) {
              // the same thing would happen for every song: stop instead of skipping through the list
              this.#emit('playing', { playing: false });
              return;
            }
            // a song that is nowhere to be found counts only a little towards the errors in a row,
            // so autoplay skips it by itself and only a long run of them (search broken) stops
            this.#skipAfterError(1200, mine, code === 'notfound');
          });
      } else ad.load(it.ext.id, pos, autoplay, it.ext.url).catch(() => this.#emit('error', { message: 'playback' }));
      this.#emit('index', { index: i, reason });
      this.#prefetchYt(i);
      return;
    }
    this.active = null;
    showStage('');
    if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {});
    const spare = this.#spareEl();
    this.startT = autoplay ? performance.now() : 0;
    this.startHow = '';
    let fallback = null; // the player that played before, when the song starts in the one that loaded it ahead
    if (it.url && this.spareUrl === it.url && spare.getAttribute('src') && !spare.error && spare.readyState >= 3) {
      // the other player already loaded this song: it starts there at once, the old one fades out or stops
      this.startHow = 'preloaded';
      const old = this.audio;
      fallback = old;
      this.audio = spare;
      if (overlap) this.tail = { el: old, from: tailFrom, at: performance.now(), len: this.overlapLen || 1 };
      else this.#clear(old);
      if (spare.currentTime) spare.currentTime = 0;
    } else {
      if (spare.getAttribute('src')) this.#clear(spare);
      this.audio.src = it.url;
    }
    this.spareUrl = '';
    // the volume (and fade) now belongs to the player that holds this song
    this.#applyVol();
    // podcasts play at their own speed, songs always at normal speed
    const rate = it.pod ? this.rate || 1 : 1;
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
    const seekTo = () => {
      if (pos && this.audio.readyState >= 1) this.audio.currentTime = pos;
      else if (pos) {
        const seek = () => {
          this.#dropSeek();
          this.audio.currentTime = pos;
        };
        this.pendingSeek = seek;
        this.pendingAt = pos;
        this.audio.addEventListener('loadedmetadata', seek);
      }
    };
    seekTo();
    if (autoplay) {
      const load = this.loadId;
      const el = this.audio;
      const how = this.startHow;
      // the song really started (a hang check below needs this, also for a start at a saved place)
      // ('playing' alone is not enough: a player loaded ahead long ago says so at once and then hangs at its first second)
      let started = false;
      const from = el.currentTime || 0;
      const moved = () => el.currentTime > from + 0.05 && ((started = true), el.removeEventListener('timeupdate', moved));
      if (how === 'preloaded') el.addEventListener('timeupdate', moved);
      const failed = (e) => {
        this.failedLoad = load;
        if (load !== this.loadId) return;
        // the new song did not start: the old one must not go on fading out alone
        this.#killTail();
        this.#emit('playing', { playing: false });
      };
      this.audio.play().catch((e) => {
        // a player that never played before was refused by the browser: no more loading ahead into it
        const refused = e?.name === 'NotAllowedError' && !el.blessed && how === 'preloaded';
        if (refused) this.noPreload = true;
        // ...and this song starts the normal way in the player that has played before, so the music goes on by itself
        if (refused && load === this.loadId && el === this.audio && fallback?.blessed) {
          this.#killTail();
          this.#dropSeek();
          this.#clear(el);
          this.audio = fallback;
          this.startHow = 'fallback';
          fallback.src = it.url;
          this.#applyVol();
          fallback.defaultPlaybackRate = fallback.playbackRate = rate;
          seekTo();
          // paused while the first try was refused: the song waits in the player, it does not start against the wish
          if (this.want === false) return void this.#emit('playing', { playing: false });
          fallback.play().catch(failed);
          return;
        }
        failed(e);
      });
      // a song loaded ahead a while ago can hang without an error (its connection went quiet meanwhile):
      // no sound after a moment, then it starts once more the normal way, so a second tap is never needed
      if (how === 'preloaded') {
        setTimeout(() => {
          el.removeEventListener('timeupdate', moved);
          if (load !== this.loadId || el !== this.audio || this.want === false || started || el.error || this.failedLoad === load) return;
          this.spareUrl = '';
          this.#load(this.index, pos, true, 'retry');
        }, 2500);
      }
    }
    this.#emit('index', { index: i, reason });
  }
  /**
   * The next song already loads in the other player once this one has played a few seconds, so a skip
   * or the end starts it at once (the crossfade uses the same player). Only where that player may start
   * by itself: a computer with a mouse, or a player that has played before (phones and TVs want a tap).
   */
  #preloadNext() {
    const a = this.audio;
    if (this.noPreload || this.active || this.tail || a.paused || !(a.currentTime >= 8)) return;
    const ni = this.#nextIndex();
    const nx = this.items[ni];
    if (!nx?.url || nx.pod || ni === this.index || this.spareUrl === nx.url || this.spareBad === nx.url) return;
    const sp = this.#spareEl();
    if (!sp.blessed && !matchMedia('(pointer: fine)').matches) return;
    this.spareUrl = nx.url;
    sp.volume = 0;
    sp.defaultPlaybackRate = sp.playbackRate = 1;
    sp.src = nx.url;
    sp.load();
  }
  /** Forget the start position of a song that is being replaced. */
  #dropSeek() {
    if (!this.pendingSeek) return;
    this.audio.removeEventListener('loadedmetadata', this.pendingSeek);
    this.pendingSeek = null;
    this.pendingAt = 0;
  }
  /** Playback speed of podcast episodes (songs keep 1×). */
  setSpeed(r) {
    this.rate = r;
    if (this.items[this.index]?.pod && !this.active) {
      this.audio.defaultPlaybackRate = r;
      this.audio.playbackRate = r;
    }
  }
  setQueue(items, index, pos = 0, autoplay = true) {
    this.items = items.slice();
    if (index >= 0 && index < items.length) this.#load(index, pos, autoplay, 'user');
    else {
      this.index = -1;
      this.loadId = (this.loadId || 0) + 1;
      this.#dropSeek();
      this.#killTail();
      this.active?.stop();
      this.active = null;
      showStage('');
      this.audio.removeAttribute('src');
      this.audio.load();
      this.#clear(this.#spareEl());
      this.spareUrl = '';
    }
  }
  insert(at, items) {
    this.items.splice(at, 0, ...items);
    if (at <= this.index) this.index += items.length;
  }
  remove(i) {
    this.items.splice(i, 1);
    if (i < this.index) this.index--;
    else if (i === this.index) {
      if (this.index < this.items.length) this.#load(this.index, 0, this.playing, 'user');
      else {
        this.setQueue(this.items, -1);
        // the player has to know nothing is loaded any more
        this.#emit('index', { index: -1, reason: 'user' });
      }
    }
  }
  move(from, to) {
    const [it] = this.items.splice(from, 1);
    this.items.splice(to, 0, it);
    if (this.index === from) this.index = to;
    else if (from < this.index && to >= this.index) this.index--;
    else if (from > this.index && to <= this.index) this.index++;
  }
  jump(i) {
    this.#load(i, 0, true, 'user');
  }
  play() {
    if (this.index < 0 && this.items.length) return this.#load(0, 0, true, 'user');
    this.want = true;
    // a resume is waiting: it starts the song at its place, not from the start of the broken stream
    if (this.resumeAt != null) return this.#emit('playing', { playing: true });
    // the song is still being looked up: the wish is enough, the old song (stopped) must not start again
    if (this.active && this.looking === this.loadId) return this.#emit('playing', { playing: true });
    if (this.active) return this.active.play();
    if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {});
    this.audio.play().catch(() => {});
  }
  pause() {
    this.want = false;
    if (this.resumeAt != null) this.#emit('playing', { playing: false });
    this.#killTail();
    if (this.active) return this.active.pause();
    this.audio.pause();
  }
  seek(sec) {
    if (!Number.isFinite(sec)) return;
    if (this.resumeAt != null) this.resumeAt = Math.max(0, sec);
    this.#killTail();
    // a seek back before the fade out lets the end crossfade again (not one inside it: the song is quieter there already)
    const cf = this.opts?.crossfade || 0;
    let dur = this.active ? this.active.duration || 0 : this.audio.duration;
    // a stream without a known length: the catalog length, like the crossfade itself
    if (!Number.isFinite(dur) || dur <= 0) dur = Number(this.items[this.index]?.duration) || 0;
    if (dur > 0 && sec < dur - cf) this.mixLost = 0;
    if (this.active) return this.active.seek(sec);
    // a seek to the very end is a real end, not a stream that broke off at the old place
    this.audio.lastT = sec;
    // a start place still waiting for the song's data gives way to this newer one
    if (this.pendingSeek) {
      this.pendingAt = sec;
      const seek = () => {
        this.#dropSeek();
        this.audio.currentTime = sec;
      };
      this.audio.removeEventListener('loadedmetadata', this.pendingSeek);
      this.pendingSeek = seek;
      this.audio.addEventListener('loadedmetadata', seek);
      return;
    }
    this.audio.currentTime = sec;
  }
  next() {
    if (this.index + 1 < this.items.length) this.#load(this.index + 1, 0, true, 'user');
    else if (this.repeat === 'all' && this.items.length) this.#load(0, 0, true, 'user');
  }
  prev() {
    if (this.index > 0) this.#load(this.index - 1, 0, true, 'user');
    else this.seek(0);
  }
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    this.#applyVol();
  }
  /** Volume times the fade at the start and end of a song (crossfade setting). */
  #applyVol() {
    const f = this.fadeK ?? 1;
    this.audio.volume = Math.max(0, Math.min(1, this.volume * f));
    this.active?.setVolume?.(this.volume * f);
  }
  /** { crossfade: seconds, normalize: bool } */
  setOptions(o) {
    this.opts = o;
    // same loudness needs the audio graph; without one (refused) the crossfade still works
    if (!o.normalize || this.ctx || this.#graph()) this.#normalize();
    clearInterval(this.fadeTimer);
    this.fadeK = 1;
    this.#applyVol();
    if (!(o.crossfade > 0)) {
      this.#killTail();
      if (this.spareUrl) this.#clear(this.#spareEl());
      this.spareUrl = '';
      return;
    }
    this.fadeTimer = setInterval(() => this.#fadeTick(), 50);
  }
  /** Where the queue goes when this song ends (-1: nowhere). */
  #nextIndex() {
    if (this.repeat === 'one') return -1;
    if (this.index + 1 < this.items.length) return this.index + 1;
    return this.repeat === 'all' && this.items.length > 1 ? 0 : -1;
  }
  /**
   * Crossfade like Spotify: the last seconds of a song and the first ones of the next play at the same time,
   * one getting quieter, the other louder. The next song is loaded a little before, in the other player.
   * Songs from other platforms (their own players) and podcasts only fade out and in.
   */
  #fadeTick() {
    const cf = this.opts?.crossfade || 0;
    // the song that fades out under the next one
    const t = this.tail;
    if (t) {
      const k = 1 - (performance.now() - t.at) / 1000 / t.len;
      if (k <= 0 || t.el.ended || t.el.paused) this.#killTail();
      // equal power: together the two songs stay as loud as one
      else t.el.volume = Math.max(0, Math.min(1, Math.min(t.from, this.volume) * Math.sin((k * Math.PI) / 2)));
    }
    if (!cf) return;
    const cur = this.items[this.index];
    const pos = this.position;
    let dur = this.active ? this.active.duration || 0 : this.audio.duration;
    // a stream without a known length gets no fade out and no mix: the catalog length is often shorter
    // than the audio that really plays (another version, intro, outro), and mixing on it cut songs off mid-way
    if (!Number.isFinite(dur) || dur <= 0) dur = 0;
    const ep = (x) => Math.sin((Math.max(0, Math.min(1, x)) * Math.PI) / 2);
    // the fade in also for a short song (the old one may still be fading out above it)
    const kIn = this.fadeIn ? ep(pos / (this.fadeInLen || cf)) : 1;
    if (!dur || dur < cf * 3) {
      if (Math.abs(kIn - (this.fadeK ?? 1)) >= 0.01 || (kIn === 1 && this.fadeK !== 1)) {
        this.fadeK = kIn;
        this.#applyVol();
      }
      return;
    }
    const left = dur - pos;
    const ni = this.#nextIndex();
    const nx = this.items[ni];
    const mix = !this.active && cur?.url && !cur.pod && nx?.url && !nx.pod && ni !== this.index && !this.audio.paused;
    if (mix) {
      // load the next song a little ahead in the other player
      // (not while the other player still fades the previous song out)
      if (left <= cf + 10 && !this.tail && this.spareUrl !== nx.url && this.spareBad !== nx.url) {
        const sp = this.#spareEl();
        this.spareUrl = nx.url;
        sp.volume = 0;
        sp.defaultPlaybackRate = sp.playbackRate = 1;
        sp.src = nx.url;
        sp.load();
      }
      if (left <= cf && left > 0.3 && this.spareUrl === nx.url && !this.tail && this.mixLost !== this.loadId) {
        const sp = this.#spareEl();
        // only when the next song can start now; otherwise the old one fades out alone and 'ended' moves on
        // (decided once: a crossfade that starts late would begin with an already quieter song)
        if (sp.readyState < 3) this.mixLost = this.loadId;
        else {
          this.overlapLen = left;
          this.#load(ni, 0, true, 'ended', true);
          this.overlapLen = 0;
          return;
        }
      }
    }
    // fade in at the start (after a song ran into this one), fade out at the end when nothing overlaps
    const k = Math.min(ep(left / cf), kIn);
    if (Math.abs(k - (this.fadeK ?? 1)) < 0.01) return;
    this.fadeK = Math.max(0, k);
    this.#applyVol();
  }
  /** Same loudness for every song: a gentle compressor with make-up gain in the WebAudio chain. */
  #normalize() {
    if (!this.ctx || !this.comp) return;
    const on = !!this.opts?.normalize;
    const c = this.comp;
    c.threshold.value = on ? -24 : 0;
    c.knee.value = on ? 24 : 0;
    c.ratio.value = on ? 4 : 1;
    c.attack.value = 0.01;
    c.release.value = 0.4;
    this.makeup.gain.value = on ? 1.6 : 1;
  }
  setRepeat(mode) {
    this.repeat = mode;
  }
  get position() {
    return this.active ? this.active.position : this.audio.currentTime || 0;
  }
  get playing() {
    // while a resume waits the song still counts as playing unless the user paused
    if (this.resumeAt != null) return this.want !== false;
    return this.active ? this.active.playing : !this.audio.paused;
  }
  /** Another engine takes over (Android): a resume that still waits must not load here any more. */
  stop() {
    this.loadId = (this.loadId || 0) + 1;
    this.resumeAt = null;
    // the next song loaded ahead is not needed here any more
    if (this.spareUrl && !this.tail) {
      this.#clear(this.#spareEl());
      this.spareUrl = '';
    }
  }
}

class NativeEngine extends EventTarget {
  constructor(bridge) {
    super();
    this.b = bridge;
    this.items = [];
    this.index = -1;
    this.pos = 0;
    this.isPlaying = false;
    window.__musikNative = (json) => {
      const e = typeof json === 'string' ? JSON.parse(json) : json;
      if (e.type === 'index') this.index = e.index;
      if (e.type === 'time') this.pos = e.position;
      if (e.type === 'playing') this.isPlaying = e.playing;
      this.dispatchEvent(new CustomEvent(e.type, { detail: e }));
    };
  }
  setQueue(items, index, pos = 0, autoplay = true) {
    this.items = items.slice();
    this.index = index;
    this.b.setQueue(JSON.stringify(items), index, Math.round(pos * 1000), autoplay);
  }
  insert(at, items) {
    this.items.splice(at, 0, ...items);
    if (at <= this.index) this.index += items.length;
    this.b.insert(at, JSON.stringify(items));
  }
  remove(i) {
    this.items.splice(i, 1);
    if (i < this.index) this.index--;
    this.b.remove(i);
  }
  move(from, to) {
    const [it] = this.items.splice(from, 1);
    this.items.splice(to, 0, it);
    if (this.index === from) this.index = to;
    else if (from < this.index && to >= this.index) this.index--;
    else if (from > this.index && to <= this.index) this.index++;
    this.b.move(from, to);
  }
  jump(i) {
    this.b.jump(i);
  }
  play() {
    this.b.play();
  }
  pause() {
    this.b.pause();
  }
  seek(sec) {
    this.b.seek(Math.round(sec * 1000));
  }
  next() {
    this.b.next();
  }
  prev() {
    this.b.prev();
  }
  setVolume(v) {
    this.b.setVolume(v);
  }
  setRepeat(mode) {
    this.b.setRepeat(mode);
  }
  setSpeed(r) {
    try {
      this.b.setSpeed?.(r);
    } catch {}
  }
  get position() {
    return this.pos;
  }
  get playing() {
    return this.isPlaying;
  }
}

// The server streams YouTube sound itself (yt-dlp, like the Msik bot) when it can
let serverStreams = true;
get('/api/info')
  .then((i) => {
    serverStreams = i?.ytdlp !== false;
    // the server found better matches (its matching rules changed): forget what this device remembered.
    // Not on every update any more, so songs found once stay found and start at once.
    try {
      const rules = i?.match || i?.version;
      if (rules && localStorage.getItem('musik.ytver') !== rules) {
        Object.keys(localStorage).filter((k) => k.startsWith('musik.ytmap')).forEach((k) => localStorage.removeItem(k));
        localStorage.setItem('musik.ytver', rules);
      }
    } catch {}
  })
  .catch(() => {});
const viaSearch = (x) => x.player === 'ytfind' || x.source === 'deezer' || x.source === 'spotify';
const viaVideo = (x) => x.source === 'youtube' || x.source === 'ytmusic';
/** Songs whose sound the server streams like a song of its own */
export const streams = (t) => !!t?.ext && serverStreams && !t._noStream && (viaSearch(t.ext) || viaVideo(t.ext));
const needsHtml = (t) => !!t?.ext && !streams(t);
function streamOf(t) {
  return viaVideo(t.ext) ? ytAudioUrl(t.ext.id) : ytSongUrl(t);
}
/** What the server keeps of a song from another platform when it is played. */
function songOf(t) {
  if (!t?.ext) return null;
  return { id: t.id, title: t.title, artist: t.artist || '', album: t.album || '', duration: t.duration || 0, cover: extCovers.get(t.id) || '', source: t.ext.source, ext_id: String(t.ext.id), url: t.ext.url || '', ext: t.ext };
}
function toItem(t) {
  // a podcast episode: the server passes the show's own audio file on
  if (t.pod) return { id: t.id, url: podAudioUrl(t.pod.show, t.pod.ep), pod: true, title: t.title, artist: t.artist || '', album: t.album || '', artwork: coverUrl(t.id), duration: t.duration || 0 };
  if (streams(t)) return { id: t.id, ext: t.ext, url: streamOf(t), streamed: true, title: t.title, artist: t.artist || '', album: t.album || '', artwork: coverUrl(t.id), duration: t.duration || 0 };
  if (t.ext) return { id: t.id, ext: t.ext, url: '', title: t.title, artist: t.artist || '', album: t.album || '', artwork: coverUrl(t.id), duration: t.duration || 0 };
  return {
    id: t.id,
    url: streamUrl(t.id),
    title: t.title,
    artist: t.artist || '',
    album: t.album || '',
    artwork: t.has_cover !== false ? coverUrl(t.id) : '',
    duration: t.duration || 0
  };
}

/** Holds a restored queue without loading anything: nothing is fetched (and no Spotify device is woken)
 *  until the user presses play, skips or picks a song. */
class DormantEngine extends EventTarget {
  constructor(player, wake) {
    super();
    this.p = player;
    this.wake = wake;
    this.pos = 0;
  }
  setQueue() {}
  insert() {}
  remove(i, wasCurrent = false) {
    // the song that was waiting is gone: the next one (or the last one left) starts at its beginning
    if (!wasCurrent) return;
    const p = this.p;
    if (p.index >= p.queue.length) p.index = p.queue.length - 1;
    this.pos = 0;
    p.position = 0;
    p.duration = p.queue[p.index]?.duration || 0;
  }
  move() {}
  jump(i) {
    this.wake(i, 0);
  }
  play() {
    this.wake(this.p.index, this.pos);
  }
  pause() {}
  seek(sec) {
    this.pos = Math.max(0, sec);
  }
  next() {
    const { index, queue, repeat } = this.p;
    if (index + 1 < queue.length) this.wake(index + 1, 0);
    else if (repeat === 'all' && queue.length) this.wake(0, 0);
  }
  prev() {
    if (this.p.index > 0) this.wake(this.p.index - 1, 0);
    else this.seek(0);
  }
  setVolume() {}
  setRepeat() {}
  setSpeed() {}
  get position() {
    return this.pos;
  }
  get playing() {
    return false;
  }
}

const EVENTS_KEY = 'musik.pendingEvents';

const warmed = new Set();
/** Look songs up on YouTube before anybody taps them, so the first play starts at once. */
export function warmSongs(tracks) {
  const fresh = tracks.filter((t) => streams(t) && !warmed.has(String(t.id))).slice(0, 8);
  if (!fresh.length) return;
  fresh.forEach((t) => warmed.add(String(t.id)));
  if (warmed.size > 600) warmed.clear();
  // only their beginning: whole songs are fetched for the queue, not for everything on screen
  post('/api/ytprefetch', {
    warm: 'head',
    ids: fresh.filter((t) => viaVideo(t.ext)).map((t) => t.ext.id),
    songs: fresh.filter((t) => !viaVideo(t.ext)).map((t) => ({ title: t.title, artist: t.artist || '', duration: t.duration || 0 }))
  }).catch(() => fresh.forEach((t) => warmed.delete(String(t.id))));
}
/**
 * The "preload" button of a playlist: every song is looked up and its start fetched ahead, 8 at a time.
 * Returns how many songs were preloaded and the ones whose batch failed, so those are tried again later.
 */
export async function preloadSongs(tracks, progress = () => {}) {
  const all = tracks.filter((t) => streams(t));
  const list = all.slice(0, 300);
  // failed batches and streaming songs past the limit were not sent
  const failed = all.slice(300);
  let n = 0;
  let done = 0;
  progress(0, list.length);
  for (let i = 0; i < list.length; i += 8) {
    const part = list.slice(i, i + 8);
    const sent = await api('POST', '/api/ytprefetch', {
      wait: true,
      ids: part.filter((t) => viaVideo(t.ext)).map((t) => t.ext.id),
      songs: part.filter((t) => !viaVideo(t.ext)).map((t) => ({ title: t.title, artist: t.artist || '', duration: t.duration || 0 }))
    }, { timeout: 300000 }).then(() => true, () => false);
    if (sent) {
      part.forEach((t) => warmed.add(String(t.id)));
      n += part.length;
    } else failed.push(...part);
    done += part.length;
    progress(done, list.length);
  }
  return { n, failed };
}
export class Player extends EventTarget {
  constructor() {
    super();
    this.native = !!window.MusikAndroid;
    this.nativeEngine = this.native ? new NativeEngine(window.MusikAndroid) : null;
    this.htmlEngine = null;
    this.engine = this.native ? this.nativeEngine : this.#html();
    this.queue = [];
    this.original = null; // order before shuffle
    this.index = -1;
    this.position = 0;
    this.duration = 0;
    this.playing = false;
    this.buffering = false;
    this.repeat = 'off';
    this.shuffled = false;
    this.podSpeed = (() => {
      try {
        return Number(localStorage.getItem('musik.podSpeed')) || 1;
      } catch {
        return 1;
      }
    })();
    this.volume = 1;
    this.autoplay = true;
    this.listen = null; // { id, played, duration, last }
    this.fetchingMore = false;
    try {
      this.pending = JSON.parse(localStorage.getItem(EVENTS_KEY)) || [];
    } catch {
      this.pending = [];
    }
    if (this.nativeEngine) {
      this.#bind(this.nativeEngine);
      // keep the queue so a reloaded page finds the song the phone is still playing
      let saveT = 0;
      this.addEventListener('change', () => {
        clearTimeout(saveT);
        saveT = setTimeout(() => { try { localStorage.setItem(NQ_KEY, JSON.stringify(this.queue.slice(0, 1000))); } catch {} }, 400);
      });
    }
    // the queue is written down when it changes, the position every few seconds and when the app goes away
    this.meta = {};
    this.sessionReady = false;
    let qT = 0;
    let spotAt = 0;
    this.addEventListener('change', () => {
      clearTimeout(qT);
      qT = setTimeout(() => this.#saveSession(), 500);
    });
    this.addEventListener('state', () => this.#saveSpot());
    this.addEventListener('time', () => {
      const n = Date.now();
      if (n - spotAt < 4000) return;
      spotAt = n;
      this.#saveSpot();
    });
    const saveNow = () => {
      clearTimeout(qT);
      this.#saveSession();
    };
    addEventListener('pagehide', saveNow);
    document.addEventListener('visibilitychange', () => document.hidden && saveNow());
    setInterval(() => this.flushEvents(), 20000);
    addEventListener('pagehide', () => this.#finishListen('partial', true));
    this.#mediaSession();
  }

  // ---------- the last session, kept on this device ----------
  #saveSession() {
    if (!this.sessionReady) return;
    try {
      if (!this.current) {
        localStorage.removeItem(SESSION_KEY);
        localStorage.removeItem(SPOT_KEY);
        return;
      }
      // a very long queue keeps the part around the song that plays
      const start = Math.max(0, Math.min(this.index - 100, this.queue.length - SESSION_MAX));
      const s = {
        v: 1,
        scope: this.sessionScope || '',
        queue: this.queue.slice(start, start + SESSION_MAX),
        index: this.index - start,
        offset: start,
        shuffled: this.shuffled,
        original: this.shuffled && this.original ? this.original.slice(0, SESSION_MAX) : null,
        repeat: this.repeat,
        meta: (typeof this.sessionMeta === 'function' && this.sessionMeta()) || {},
        at: Date.now()
      };
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    } catch {}
    this.#saveSpot();
  }
  #saveSpot() {
    const cur = this.current;
    if (!this.sessionReady || !cur) return;
    try {
      localStorage.setItem(SPOT_KEY, JSON.stringify({ id: String(cur.id), pos: Math.max(0, Math.round((this.position || 0) * 10) / 10), at: Date.now() }));
    } catch {}
  }
  /** Forgets the kept session (logout), so another account never sees it. */
  forgetSession() {
    // nothing more is written down until the next login asks for the session again
    this.sessionReady = false;
    this.sessionAsked = false;
    // the queue of this account goes too, so the next account never finds or saves it
    this.#finishListen('partial', true);
    this.queueSeq = (this.queueSeq || 0) + 1;
    this.shuffleSeq = (this.shuffleSeq || 0) + 1;
    this.dormant = null;
    // the browser engine stops too (Android may have used it for a song), so nothing plays on after logout
    try {
      this.htmlEngine?.pause();
      this.htmlEngine?.setQueue([], -1, 0, false);
    } catch {}
    this.engine = this.native ? this.nativeEngine : this.#html();
    try {
      this.engine.pause();
      this.engine.setQueue([], -1, 0, false);
    } catch {}
    this.queue = [];
    this.index = -1;
    this.original = null;
    this.shuffled = false;
    this.position = 0;
    this.duration = 0;
    this.playing = false;
    this.listen = null;
    this.meta = {};
    try {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(SPOT_KEY);
      localStorage.removeItem(NQ_KEY);
    } catch {}
    this.#emit('change');
    this.#emit('state');
    this.#updateSession();
  }
  /**
   * Brings back the last queue, song and position, paused, like Spotify after the app was closed completely.
   * `scope` names the server, so a session from another server is not shown. Calls `done(restored)` once.
   */
  restoreSession(scope = '', done = () => {}) {
    if (this.sessionAsked) return;
    this.sessionAsked = true;
    this.sessionScope = scope;
    let finished = false;
    const finish = (nativeCount = 0) => {
      if (finished) return;
      finished = true;
      let ok = false;
      // the background player still has songs (it kept playing): that queue wins
      try {
        if (!nativeCount) ok = this.#restore(scope);
        else ok = this.#adoptSettings(scope);
      } catch {}
      this.sessionReady = true;
      done(ok);
    };
    if (!this.native) return finish();
    // Android: first ask the background player what it holds; older app versions do not answer
    const onReady = (ev) => {
      this.nativeEngine.removeEventListener('ready', onReady);
      finish(Number(ev.detail?.count) || 0);
    };
    this.nativeEngine.addEventListener('ready', onReady);
    try {
      if (window.MusikAndroid.resync) window.MusikAndroid.resync();
      else setTimeout(() => finish(this.queue.length), 3000);
    } catch {
      finish(this.queue.length);
    }
    setTimeout(() => finish(this.queue.length), 6000);
  }
  /** The background player kept its queue: still take back repeat, shuffle order and source of the kept session. */
  #adoptSettings(scope) {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!s || s.v !== 1 || (s.scope || '') !== scope || !Array.isArray(s.queue)) return false;
    if (['off', 'all', 'one'].includes(s.repeat)) {
      this.repeat = s.repeat;
      this.engine.setRepeat(this.repeat);
    }
    // shuffle order and source only when the kept queue is the one the background player holds
    const off = Math.max(0, Number(s.offset) || 0);
    const same = s.queue.length > 0 && s.queue.every((x, n) => x && this.queue[off + n] && String(this.queue[off + n].id) === String(x.id));
    if (!same) return false;
    this.shuffled = !!s.shuffled;
    this.original = this.shuffled && Array.isArray(s.original) ? s.original : null;
    if (s.meta && typeof s.meta === 'object') this.meta = s.meta;
    this.#emit('state');
    return true;
  }
  #restore(scope) {
    if (this.queue.length) return false;
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!s || s.v !== 1 || !Array.isArray(s.queue) || !s.queue.length) return false;
    if ((s.scope || '') !== scope) return false;
    const queue = s.queue.filter((x) => x && x.id != null);
    if (queue.length !== s.queue.length) return false;
    let index = Math.min(Math.max(0, Number(s.index) || 0), queue.length - 1);
    let pos = 0;
    const spots = [];
    try {
      spots.push(JSON.parse(localStorage.getItem(SPOT_KEY) || 'null'));
    } catch {}
    // Android writes down where its background player was (in milliseconds), also while the app view slept
    try {
      const n = this.native ? JSON.parse(window.MusikAndroid.lastSpot?.() || 'null') : null;
      if (n) spots.push({ id: n.id, pos: (Number(n.pos) || 0) / 1000, at: n.at, i: n.i });
    } catch {}
    const spot = spots.filter((x) => x && x.id != null).sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    if (spot) {
      const id = String(spot.id);
      // the same song, or the background player went on to later songs of the queue
      // Android's index counts in the whole queue; the kept queue starts at `offset` of it
      const mapped = Number.isInteger(spot.i) ? spot.i - Math.max(0, Number(s.offset) || 0) : -1;
      let i = mapped >= 0 && mapped < queue.length && String(queue[mapped].id) === id
        ? mapped
        : String(queue[index].id) === id ? index : queue.findIndex((x, n) => n > index && String(x.id) === id);
      if (i < 0) i = queue.findIndex((x) => String(x.id) === id);
      if (i >= 0) {
        index = i;
        pos = Math.max(0, Number(spot.pos) || 0);
      }
    }
    const cur = queue[index];
    const dur = Number(cur.duration) || 0;
    // almost at the end: start the song again instead of a second of it
    if (dur && pos > dur - 3) pos = 0;
    this.queue = queue;
    this.index = index;
    this.shuffled = !!s.shuffled;
    this.original = this.shuffled && Array.isArray(s.original) ? s.original : null;
    if (['off', 'all', 'one'].includes(s.repeat)) this.repeat = s.repeat;
    this.meta = s.meta && typeof s.meta === 'object' ? s.meta : {};
    this.position = pos;
    this.duration = dur;
    this.playing = false;
    this.listen = null;
    this.dormant = new DormantEngine(this, (i, p) => this.#wake(i, p));
    this.dormant.pos = pos;
    this.engine = this.dormant;
    this.#emit('change');
    this.#emit('time');
    this.#emit('state');
    this.#updateSession();
    return true;
  }
  /** The restored queue starts for real: the first press of play, a skip or a picked song. */
  #wake(i, pos) {
    if (this.engine !== this.dormant) return;
    this.dormant = null;
    this.engine = this.native ? this.nativeEngine : this.#html();
    this.#pickEngine(this.queue);
    this.engine.setVolume(this.volume);
    this.engine.setRepeat(this.repeat);
    this.#applySpeed(this.queue[i]);
    this.engine.setQueue(this.queue.map(toItem), i, pos || 0, true);
  }
  #leaveDormant() {
    if (!this.dormant) return;
    this.dormant = null;
    this.engine = this.native ? this.nativeEngine : this.#html();
    this.engine.setVolume(this.volume);
    this.engine.setRepeat(this.repeat);
  }

  #html() {
    if (!this.htmlEngine) {
      this.htmlEngine = new HtmlEngine();
      if (this.eq) this.htmlEngine.setEq(this.eq);
      if (this.opts) this.htmlEngine.setOptions(this.opts);
      this.#bind(this.htmlEngine);
    }
    return this.htmlEngine;
  }
  /** On Android, songs from other platforms can only play in the app view, so the queue moves there. */
  #pickEngine(list) {
    if (!this.native) return;
    const want = list.some(needsHtml) ? this.#html() : this.nativeEngine;
    if (want === this.engine) return;
    this.engine.pause();
    // a resume the browser player still waits for must not load there any more
    if (this.engine === this.htmlEngine) this.htmlEngine.stop();
    this.engine = want;
    // the other engine plays on with the chosen volume and repeat mode
    want.setVolume(this.volume);
    want.setRepeat(this.repeat);
  }

  #bind(e) {
    const mine = (fn) => (ev) => e === this.engine && fn(ev);
    e.addEventListener('time', mine((ev) => {
      const { position, duration } = ev.detail;
      if (this.listen && this.playing) {
        const d = position - this.listen.last;
        if (d > 0 && d < 3) this.listen.played += d;
      }
      if (this.listen) this.listen.last = position;
      this.position = position;
      if (duration) this.duration = duration;
      this.#emit('time');
    }));
    e.addEventListener('playing', mine((ev) => {
      this.playing = ev.detail.playing;
      // playing again (also from the lock screen): a later autoplay answer must not jump anywhere
      if (this.playing) this.queueEnded = false;
      this.#emit('state');
    }));
    e.addEventListener('buffering', mine((ev) => {
      this.buffering = ev.detail.buffering;
      this.#emit('state');
    }));
    e.addEventListener('error', mine((ev) => ((this.lastError = ev.detail?.message), this.#emit('error'))));
    // Android Auto or a voice assistant ("play … on Streyn") started a queue in the phone's player: the app takes it over
    if (e === this.nativeEngine) e.addEventListener('adopt', (ev) => this.#adopt(ev.detail));
    e.addEventListener('index', mine((ev) => {
      // the page was reloaded while the phone kept playing: take the queue back so the player bar stays
      if (ev.detail.reason === 'restore' && !this.queue.length) {
        try {
          const q = JSON.parse(localStorage.getItem(NQ_KEY) || '[]');
          if (q.length && (!ev.detail.count || q.length === ev.detail.count)) {
            this.queue = q;
            if (this.nativeEngine) this.nativeEngine.items = q.slice();
          }
        } catch {}
      }
      this.#onIndex(ev.detail.index, ev.detail.reason);
      if (ev.detail.reason === 'restore') this.#emit('change');
    }));
  }

  #adopt(d) {
    const list = (Array.isArray(d?.items) ? d.items : []).filter((t) => t && typeof t === 'object' && t.id != null && t.title != null);
    if (!list.length) return;
    for (const t of list) if (t.ext && typeof t.cover === 'string' && /^https:\/\//.test(t.cover)) extCovers.set(t.id, t.cover);
    this.#finishListen('skip');
    // answers (autoplay, smart shuffle) asked for the old queue are thrown away
    this.queueSeq = (this.queueSeq || 0) + 1;
    this.shuffleSeq = (this.shuffleSeq || 0) + 1;
    if (this.engine !== this.nativeEngine) {
      // a song from another platform in the app view stops for good (also a skip after an error that waits): the phone's player plays now
      if (this.engine === this.htmlEngine) this.htmlEngine.setQueue([], -1, 0, false);
      else if (this.engine !== this.dormant) this.engine.pause();
      this.dormant = null;
      this.engine = this.nativeEngine;
      // the phone's player gets the volume and repeat mode the controls show
      this.engine.setVolume(this.volume);
      this.engine.setRepeat(this.repeat);
    }
    this.original = null;
    this.shuffled = false;
    this.queue = list;
    this.nativeEngine.items = list.map(toItem);
    this.index = -1;
    this.listen = null;
    this.#onIndex(Math.min(list.length - 1, Math.max(0, Number(d.index) || 0)), 'user');
  }

  /** Crossfade, same loudness and quality from the settings, for the browser and the Android player. */
  setOptions(o) {
    this.opts = o;
    // automatic: less data on a slow or saving connection, like Spotify
    const c = navigator.connection;
    const slow = c && (c.saveData || /2g|3g/.test(c.effectiveType || ''));
    audioPrefs.q = o.streamQ === 'auto' || !o.streamQ ? (slow ? 'low' : 'auto') : o.streamQ;
    this.htmlEngine?.setOptions(o);
    if (this.native) {
      try {
        window.MusikAndroid.setPlayOptions?.(JSON.stringify(o));
      } catch {}
    }
  }
  /** Equalizer settings { on, pre, gains[10] } for the browser and the Android player. */
  setEq(eq) {
    this.eq = eq;
    this.htmlEngine?.setEq(eq);
    if (this.native) {
      try {
        window.MusikAndroid.setEq?.(JSON.stringify(eq));
      } catch {}
    }
  }

  #emit(type) {
    if (type === 'change') this.#warmNext();
    this.dispatchEvent(new Event(type));
  }

  /**
   * Like the Msik bot: the next songs are looked up on YouTube while this one plays, also after the
   * queue changed (added, moved, shuffled), so a skip or the end of a song starts the next one at once.
   * A restored queue that waits for play warms the song it would start with (only its beginning).
   */
  #warmNext() {
    clearTimeout(this.warmTimer);
    // after a short pause: the song that is starting gets the line first, fast skipping sends only once
    this.warmTimer = setTimeout(() => {
      const waiting = !!this.dormant && this.engine === this.dormant;
      const from = Math.max(0, waiting ? this.index : this.index + 1);
      const next = this.queue.slice(from, from + 3).filter(streams);
      const key = next.map((t) => String(t.id)).join('|');
      if (!next.length || key === this.warmKey) return;
      this.warmKey = key;
      post('/api/ytprefetch', {
        warm: waiting ? 'head' : undefined,
        ids: next.filter((t) => viaVideo(t.ext)).map((t) => t.ext.id),
        songs: next.filter((t) => !viaVideo(t.ext)).map((t) => ({ title: t.title, artist: t.artist || '', duration: t.duration || 0 }))
      }).catch(() => (this.warmKey = ''));
    }, 900);
  }

  get current() {
    return this.queue[this.index] || null;
  }

  /** How long (ms) the sound takes from the player to the ear: Bluetooth adds a lot. */
  outputLatency() {
    if (this.native) {
      const now = performance.now();
      if (!this._lat || now - this._lat.at > 3000) this._lat = { at: now, ms: Number(window.MusikAndroid.outLatency?.() || 0) };
      return this._lat.ms;
    }
    const c = this.htmlEngine?.ctx;
    return c ? ((c.outputLatency || 0) + (c.baseLatency || 0)) * 1000 : 0;
  }

  /** Fill `out` (0..1 per band) with the current spectrum. False when no real audio data is available. */
  spectrum(out) {
    if (this.engine === this.htmlEngine) return this.htmlEngine.bands(out);
    if (this.native && this.playing) {
      try {
        const raw = window.MusikAndroid.vizBands?.();
        if (!raw) return false;
        const v = raw.split(',');
        // Android sends 64 bands from 40 Hz to 16 kHz: fold them onto as many as asked (the room uses 32)
        const k = v.length / out.length;
        for (let i = 0; i < out.length; i++) {
          let m = 0;
          for (let j = Math.floor(i * k), e = Math.max(j + 1, Math.floor((i + 1) * k)); j < e && j < v.length; j++) m = Math.max(m, Number(v[j]) || 0);
          out[i] = m / 255;
        }
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
  /** Android: the player starts copying its sound for the visualizer (no permission); elsewhere nothing to do. */
  /** See HtmlEngine.unlock (not needed in the Android app, its player is native). */
  unlockAudio() {
    if (!this.native) this.#html().unlock();
  }
  startViz() {
    if (this.native) {
      try {
        window.MusikAndroid.vizStart?.();
      } catch {}
    }
  }
  stopViz() {
    if (this.native) {
      try {
        window.MusikAndroid.vizStop?.();
      } catch {}
    }
  }

  // ---------- listening events for the recommendation engine ----------
  #finishListen(kindHint, flush = false) {
    const l = this.listen;
    if (!l) return;
    this.listen = null;
    const dur = l.duration || this.duration || 0;
    let kind = kindHint;
    if (kind === 'auto') kind = dur && l.played >= dur * 0.9 ? 'complete' : 'partial';
    if (kind === 'skip' && dur && l.played >= dur * 0.9) kind = 'complete';
    if (kind === 'partial' && l.played < 10) return; // too short to mean anything
    const ev = { trackId: l.id, kind, played: Math.round(l.played), duration: Math.round(dur), ts: Date.now() };
    // songs from Spotify, Deezer, YouTube count too: the server learns from them like from own files
    if (typeof l.id !== 'number') {
      if (!l.song) return;
      ev.song = l.song;
    }
    this.pending.push(ev);
    this.#savePending();
    if (flush || this.pending.length >= 5) this.flushEvents();
  }
  #savePending() {
    try {
      localStorage.setItem(EVENTS_KEY, JSON.stringify(this.pending.slice(-500)));
    } catch {}
  }
  /** Forgets unsent listening events (logout), so they are never sent with another account's session. */
  dropEvents() {
    this.listen = null;
    this.pending = [];
    try {
      localStorage.removeItem(EVENTS_KEY);
    } catch {}
  }
  async flushEvents() {
    if (!this.pending.length || this.flushing) return;
    this.flushing = true;
    const queue = this.pending;
    const batch = queue.slice(0, 200);
    try {
      await post('/api/events', { events: batch });
      // dropEvents() (logout) replaced the list meanwhile: the new events were not part of this batch
      if (this.pending !== queue) return;
      queue.splice(0, batch.length);
      this.#savePending();
    } catch {
      /* retry later */
    } finally {
      this.flushing = false;
    }
  }

  #onIndex(index, reason) {
    const prev = this.listen;
    const same = prev && index === this.index && this.queue[index]?.id === prev.id;
    // the same song loaded again after a break in the stream: it carries on, it did not start over
    const cont = same && this.engineSwitch ? this.engineSwitch : same && reason === 'retry' ? { pos: this.position } : null;
    if (prev && (index !== this.index || reason === 'repeat' || reason === 'end')) {
      this.#finishListen(reason === 'ended' || reason === 'repeat' || reason === 'end' ? 'auto' : this.skipHint || 'skip');
    }
    this.skipHint = null;
    this.index = index;
    // the queue ran out: songs autoplay finds now start playing at once
    this.queueEnded = reason === 'end';
    // the next songs are looked up on YouTube while this one plays (#warmNext, with the 'change' below)
    this.position = cont ? cont.pos : 0;
    const cur = this.current;
    this.duration = cur?.duration || 0;
    if (this.native) this.#applySpeed(cur);
    if (cont) this.listen = { ...prev, last: cont.pos };
    else if (cur && reason !== 'end') this.listen = { id: cur.id, played: 0, duration: cur.duration || 0, last: 0, song: songOf(cur) };
    this.#emit('change');
    this.#updateSession();
    this.#maybeExtend();
  }

  async #maybeExtend() {
    if (this.current?.pod) return;
    if (!this.autoplay || this.repeat !== 'off' || this.fetchingMore || !this.current) return;
    // a few songs ahead, so the music goes on even if the phone holds this page back for a while
    if (this.queue.length - this.index - 1 >= 5) return;
    this.fetchingMore = true;
    const seq = this.queueSeq;
    try {
      let more;
      if (this.current.ext) {
        // like Spotify's autoplay: more songs in the mood of the last ones, none of the queue again
        const seeds = this.queue.slice(Math.max(0, this.index - 4), this.index + 1).filter((t) => t.artist).map((t) => ({ title: t.title, artist: t.artist }));
        const exclude = this.queue.slice(-300).map((t) => ({ title: t.title, artist: t.artist || '' }));
        // the playlist or album that was started (without what autoplay added): the radio keeps its style
        const context = this.queue.filter((t) => !t.viaAutoplay && t.artist).slice(0, 300).map((t) => ({ title: t.title, artist: t.artist, album: t.album || '' }));
        if (!seeds.length) return;
        more = (await post('/api/catalog/radio', { seeds, context, exclude, limit: 12 })).map(extTrack);
      } else {
        const exclude = this.queue.slice(-200).map((t) => t.id).filter((id) => typeof id === 'number').join(',');
        more = await get(`/api/recommend/radio/${this.current.id}?limit=10&exclude=${exclude}`);
      }
      // marked, so the playlist context sent next time only holds what was started
      more = (more || []).map((t) => t && { ...t, viaAutoplay: true });
      // the queue was replaced (or autoplay switched off) while the server was asked
      if (seq !== this.queueSeq || !this.autoplay || this.repeat !== 'off') return;
      // songs added by hand while the server was asked are not added a second time
      const songKey = (t) => (typeof t.id === 'number' ? 'id:' + t.id : 'n:' + String(t.title || '').toLowerCase() + '|' + String(t.artist || '').toLowerCase());
      const have = new Set(this.queue.map(songKey));
      more = (more || []).filter((t) => t && !have.has(songKey(t)) && have.add(songKey(t)));
      if (more.length) {
        this.add(more, false);
        // the next song after the one that ended: songs added by hand meanwhile come first
        if (this.queueEnded && !this.playing && this.repeat === 'off' && this.index + 1 < this.queue.length) {
          this.queueEnded = false;
          this.jump(this.index + 1);
        }
      }
    } catch {
    } finally {
      this.fetchingMore = false;
      // a new queue started while this answer was on its way: check that one now
      if (seq !== this.queueSeq) this.#maybeExtend();
    }
  }

  // ---------- queue control ----------
  playList(tracks, start = 0, { shuffle = false, at = 0, pin = false, autoplay = true } = {}) {
    if (!tracks.length) return;
    this.#finishListen('skip');
    // answers (autoplay, smart shuffle) asked for an earlier queue are thrown away
    this.queueSeq = (this.queueSeq || 0) + 1;
    this.shuffleSeq = (this.shuffleSeq || 0) + 1;
    this.#leaveDormant();
    let list = tracks.slice();
    let idx = start;
    this.original = null;
    this.shuffled = false;
    if (shuffle) {
      this.original = list.slice();
      // pin: a song picked by hand plays first, the rest is shuffled (Spotify with shuffle on)
      const first = pin ? list[start] : null;
      list = this.#localShuffle(first ? list.filter((_, i) => i !== start) : list);
      if (first) list.unshift(first);
      idx = 0;
      this.shuffled = true;
      if (!list.some((t) => t.ext)) this.#smartShuffle(list.map((t) => t.id), 0);
    }
    this.queue = list;
    this.index = -1;
    this.listen = null;
    this.#pickEngine(list);
    this.#applySpeed(list[idx]);
    this.engine.setQueue(list.map(toItem), idx, shuffle ? 0 : at || 0, autoplay);
    this.#emit('change');
  }
  /** Podcast speed (0.5× to 3×), kept on this device; songs always play at 1×. */
  get speed() {
    return this.podSpeed || 1;
  }
  setSpeed(r) {
    this.podSpeed = Math.min(3, Math.max(0.5, Number(r) || 1));
    try {
      localStorage.setItem('musik.podSpeed', String(this.podSpeed));
    } catch {}
    this.#applySpeed(this.current);
    this.#emit('state');
  }
  #applySpeed(cur) {
    const r = cur?.pod ? this.speed : 1;
    this.htmlEngine?.setSpeed(this.speed);
    if (this.native) this.nativeEngine.setSpeed(r);
  }
  /** Back or forward by some seconds (podcasts: 15). */
  skipBy(sec) {
    const d = this.duration || this.current?.duration || 0;
    this.seek(Math.max(0, Math.min(d ? d - 1 : Infinity, this.position + sec)));
  }

  #localShuffle(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /** Ask the server for a smarter order of the upcoming songs, then reorder in place. */
  async #smartShuffle(ids, fromIndex) {
    const seq = this.shuffleSeq;
    try {
      const { ids: order } = await post('/api/recommend/shuffle', { ids: ids.slice(fromIndex + 1) });
      // shuffle was switched off (or on again, or a new list started) meanwhile
      if (seq !== this.shuffleSeq || !this.shuffled) return;
      const upcoming = this.queue.slice(this.index + 1);
      if (upcoming.length !== order.length) return;
      const byId = new Map(upcoming.map((t) => [t.id, t]));
      const sorted = order.map((id) => byId.get(id)).filter(Boolean);
      if (sorted.length !== upcoming.length) return;
      this.#replaceUpcoming(sorted);
    } catch {}
  }

  #replaceUpcoming(list) {
    const keep = this.queue.slice(0, this.index + 1);
    for (let i = this.queue.length - 1; i > this.index; i--) this.engine.remove(i);
    this.queue = keep.concat(list);
    this.engine.insert(this.index + 1, list.map(toItem));
    this.#emit('change');
  }

  toggleShuffle() {
    this.shuffleSeq = (this.shuffleSeq || 0) + 1;
    if (!this.queue.length) {
      this.shuffled = !this.shuffled;
      return this.#emit('change');
    }
    if (!this.shuffled) {
      this.original = this.queue.slice();
      const upcoming = this.#localShuffle(this.queue.slice(this.index + 1));
      this.shuffled = true;
      this.#replaceUpcoming(upcoming);
      if (this.engine !== this.dormant && !this.queue.some((t) => t.ext)) this.#smartShuffle(this.queue.map((t) => t.id), this.index);
    } else {
      this.shuffled = false;
      if (this.original && this.current) {
        // the songs still to come go back to their old order; songs added while shuffled stay at the end
        // first every entry that is still the same object keeps its old place, only then the
        // rest is matched by id (a new copy of a song must not take the place of the original)
        const used = new Set();
        const same = new Map();
        for (const t of this.queue) {
          const i = this.original.findIndex((o, k) => !used.has(k) && o === t);
          if (i >= 0) { used.add(i); same.set(t, (same.get(t) || []).concat(i)); }
        }
        const rank = (t) => {
          const own = same.get(t);
          if (own?.length) return own.shift();
          const i = this.original.findIndex((o, k) => !used.has(k) && o.id === t.id);
          if (i < 0) return Infinity;
          used.add(i);
          return i;
        };
        this.queue.slice(0, this.index + 1).forEach(rank);
        const upcoming = this.queue.slice(this.index + 1).map((t) => [rank(t), t]);
        this.#replaceUpcoming(upcoming.sort((a, b) => a[0] - b[0]).map((x) => x[1]));
      }
      this.original = null;
      this.#emit('change');
    }
  }

  /** Android: a song from another platform joined a queue that runs in the background service. */
  #moveToHtml() {
    if (!this.native || this.engine === this.htmlEngine || this.engine === this.dormant) return false;
    const pos = this.position, playing = this.playing;
    this.engine.pause();
    this.engine = this.#html();
    this.engine.setVolume(this.volume);
    this.engine.setRepeat(this.repeat);
    // the same song goes on in the other engine: its listening session too
    this.engineSwitch = { pos };
    try {
      this.engine.setQueue(this.queue.map(toItem), this.index, pos, playing);
    } finally {
      this.engineSwitch = null;
    }
    return true;
  }

  add(tracks, toast = true) {
    if (!this.queue.length) return this.playList(tracks, 0);
    const at = this.queue.length;
    this.queue.push(...tracks);
    if (tracks.some(needsHtml) && this.#moveToHtml()) return (this.#emit('change'), toast);
    this.engine.insert(at, tracks.map(toItem));
    this.#emit('change');
    return toast;
  }

  playNext(tracks) {
    if (!this.queue.length) return this.playList(tracks, 0);
    const at = this.index + 1;
    this.queue.splice(at, 0, ...tracks);
    if (tracks.some(needsHtml) && this.#moveToHtml()) return this.#emit('change');
    this.engine.insert(at, tracks.map(toItem));
    this.#emit('change');
  }

  removeAt(i) {
    if (i < 0 || i >= this.queue.length) return;
    const wasCurrent = i === this.index;
    if (wasCurrent) this.#finishListen('skip');
    this.queue.splice(i, 1);
    if (i < this.index) this.index--;
    this.engine.remove(i, wasCurrent);
    if (!this.queue.length) this.index = -1;
    this.#emit('change');
  }

  move(from, to) {
    if (from === to) return;
    const [t] = this.queue.splice(from, 1);
    this.queue.splice(to, 0, t);
    if (this.index === from) this.index = to;
    else if (from < this.index && to >= this.index) this.index--;
    else if (from > this.index && to <= this.index) this.index++;
    this.engine.move(from, to);
    this.#emit('change');
  }

  clearUpcoming() {
    for (let i = this.queue.length - 1; i > this.index; i--) this.engine.remove(i);
    this.queue = this.queue.slice(0, this.index + 1);
    this.#emit('change');
  }

  jump(i) {
    this.skipHint = 'skip';
    this.engine.jump(i);
  }
  toggle() {
    this.queueEnded = false;
    if (this.playing) this.engine.pause();
    else this.engine.play();
  }
  play() {
    this.queueEnded = false;
    this.engine.play();
  }
  pause() {
    this.queueEnded = false;
    this.engine.pause();
  }
  next() {
    this.skipHint = 'skip';
    this.engine.next();
  }
  prev(always = false) {
    if (this.position > 3 && !always) return this.seek(0);
    this.skipHint = 'skip';
    this.engine.prev();
  }
  seek(sec) {
    this.seekedAt = performance.now(); // the visualizer settles gently after a jump
    if (this.listen) this.listen.last = sec;
    this.engine.seek(sec);
    this.position = sec;
    this.#emit('time');
  }
  setVolume(v) {
    this.seekedAt = performance.now(); // the visualizer does not jump with the volume
    this.volume = v;
    this.engine.setVolume(v);
    this.#emit('state');
  }
  cycleRepeat() {
    this.repeat = { off: 'all', all: 'one', one: 'off' }[this.repeat];
    this.engine.setRepeat(this.repeat);
    this.#emit('change');
  }

  /** Update track objects (e.g. liked flag) without touching playback. */
  patch(id, fields) {
    for (const t of this.queue) if (t.id === id) Object.assign(t, fields);
    this.#emit('change');
  }

  // ---------- OS media controls (browser / desktop) ----------
  #mediaSession() {
    if (this.native || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const h = {
      play: () => this.play(),
      pause: () => this.pause(),
      nexttrack: () => this.next(),
      previoustrack: () => this.prev(),
      seekto: (d) => this.seek(d.seekTime),
      seekbackward: (d) => this.skipBy(-(d?.seekOffset || 15)),
      seekforward: (d) => this.skipBy(d?.seekOffset || 15)
    };
    for (const [k, fn] of Object.entries(h)) {
      try {
        ms.setActionHandler(k, fn);
      } catch {}
    }
  }
  #updateSession() {
    if (this.native || !('mediaSession' in navigator)) return;
    const t = this.current;
    if (!t) {
      navigator.mediaSession.metadata = null;
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist || '',
      album: t.album || '',
      artwork: t.has_cover !== false ? [{ src: coverUrl(t.id), sizes: '512x512' }] : []
    });
  }
}
