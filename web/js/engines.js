// Players for songs from other platforms, all through their official embeds / SDKs.
// Every adapter: load(id, pos, autoplay), play(), pause(), seek(sec), stop(), position, duration, playing
// and emits 'time' {position, duration}, 'playing' {playing}, 'buffering' {buffering}, 'ended', 'error'.
import { ytApi, scApi, spotify } from './sources.js';
import { get, audioOut } from './api.js';

/** The visible box the YouTube / SoundCloud players live in (their rules want the player on screen). */
export const stage = (() => {
  const el = document.createElement('div');
  el.id = 'ext-stage';
  el.className = 'ext-stage';
  el.innerHTML = '<div class="ext-yt"><div id="ext-yt"></div></div><div class="ext-sc"></div>';
  const add = () => document.body.appendChild(el);
  if (document.body) add();
  else addEventListener('DOMContentLoaded', add);
  return el;
})();
export function showStage(kind) {
  stage.dataset.kind = kind || '';
  placeStage();
}
/** Put the stage over the cover in the full screen player, or as a small box above the mini player. */
export function placeStage() {
  const fs = document.getElementById('fs');
  const cover = document.getElementById('fs-cover');
  const open = fs?.classList.contains('open');
  stage.classList.toggle('in-fs', !!open);
  if (open && cover) {
    const r = cover.getBoundingClientRect();
    const size = Math.min(r.width, r.height || r.width);
    Object.assign(stage.style, { left: r.left + (r.width - size) / 2 + 'px', top: r.top + 'px', width: size + 'px', height: size + 'px' });
  } else {
    stage.removeAttribute('style');
  }
}
addEventListener('resize', () => placeStage());

class Adapter extends EventTarget {
  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

// ---------- YouTube ----------
export class YouTubeAdapter extends Adapter {
  constructor() {
    super();
    this.p = null;
    this.ready = null;
    this.timer = null;
    this.playing = false;
  }
  async #player() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const YT = await ytApi();
      return new Promise((res, rej) => {
        // the player never getting ready must not hang every later load
        const t = setTimeout(() => rej(new Error('youtube_unreachable')), 20000);
        this.p = new YT.Player('ext-yt', {
          width: '100%',
          height: '100%',
          playerVars: { playsinline: 1, rel: 0, modestbranding: 1, autoplay: 1 },
          events: {
            onReady: () => {
              clearTimeout(t);
              // the volume asked for before the player existed (0 too)
              if (this.vol != null) this.p.setVolume?.(Math.round(this.vol * 100));
              res(this.p);
            },
            onStateChange: (e) => this.#state(e.data),
            onError: (e) => this.emit('error', { message: 'youtube_blocked', code: e?.data })
          }
        });
      });
    })();
    // a failed start (network gone for a moment) is tried again on the next load
    this.ready.catch(() => {
      try {
        this.p?.destroy?.();
      } catch {}
      // destroy() removes the iframe that took the place of #ext-yt: put the target back for the next start
      const box = document.querySelector('.ext-yt');
      if (box && !document.getElementById('ext-yt')) box.innerHTML = '<div id="ext-yt"></div>';
      this.p = null;
      this.ready = null;
    });
    return this.ready;
  }
  #state(s) {
    // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
    if (s === 1) {
      this.playing = true;
      this.emit('playing', { playing: true });
      this.emit('buffering', { buffering: false });
      this.#tick();
    } else if (s === 2) {
      this.playing = false;
      this.emit('playing', { playing: false });
    } else if (s === 3) this.emit('buffering', { buffering: true });
    else if (s === 0) {
      this.playing = false;
      this.emit('ended');
    }
  }
  #tick() {
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.p?.getCurrentTime) return;
      this.emit('time', { position: this.position, duration: this.duration });
    }, 500);
  }
  async load(id, pos = 0, autoplay = true) {
    const my = (this.loadSeq = (this.loadSeq || 0) + 1);
    this.auto = autoplay;
    showStage('yt');
    const p = await this.#player();
    // replaced by a newer load or stopped while the player was starting
    if (my !== this.loadSeq) return;
    // paused or started again while the player was starting
    if (this.auto) p.loadVideoById({ videoId: id, startSeconds: pos || 0 });
    else p.cueVideoById({ videoId: id, startSeconds: pos || 0 });
  }
  play() {
    this.auto = true;
    this.p?.playVideo();
  }
  pause() {
    this.auto = false;
    this.p?.pauseVideo();
  }
  seek(sec) {
    this.p?.seekTo(sec, true);
  }
  setVolume(v) {
    this.vol = v;
    this.p?.setVolume?.(Math.round(v * 100));
  }
  stop() {
    this.loadSeq = (this.loadSeq || 0) + 1;
    clearInterval(this.timer);
    try {
      this.p?.stopVideo();
    } catch {}
    this.playing = false;
  }
  get position() {
    return this.p?.getCurrentTime?.() || 0;
  }
  get duration() {
    return this.p?.getDuration?.() || 0;
  }
}

// ---------- SoundCloud ----------
export class SoundCloudAdapter extends Adapter {
  constructor() {
    super();
    this.w = null;
    this.pos = 0;
    this.dur = 0;
    this.playing = false;
  }
  #widget(url) {
    // every caller waits for the same READY, a failed start is tried again next time
    if (!this.wReady) {
      this.wReady = this.#makeWidget(url);
      this.wReady.catch(() => (this.wReady = null));
    }
    return this.wReady;
  }
  async #makeWidget(url) {
    const SC = await scApi();
    const box = stage.querySelector('.ext-sc');
    const fr = document.createElement('iframe');
    fr.allow = 'autoplay; encrypted-media';
    // started by load() once ready, only when that load still wants it
    fr.src = 'https://w.soundcloud.com/player/?visual=true&show_comments=false&auto_play=false&url=' + encodeURIComponent(url);
    box.appendChild(fr);
    this.w = SC.Widget(fr);
    const E = SC.Widget.Events;
    try {
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('soundcloud')), 20000);
        this.w.bind(E.READY, () => {
          clearTimeout(t);
          res();
        });
      });
    } catch (e) {
      fr.remove();
      this.w = null;
      throw e;
    }
    this.w.bind(E.PLAY, () => ((this.playing = true), this.emit('playing', { playing: true })));
    this.w.bind(E.PAUSE, () => ((this.playing = false), this.emit('playing', { playing: false })));
    this.w.bind(E.FINISH, () => ((this.playing = false), this.emit('ended')));
    this.w.bind(E.ERROR, () => this.emit('error', { message: 'soundcloud' }));
    this.w.bind(E.PLAY_PROGRESS, (e) => {
      this.pos = e.currentPosition / 1000;
      this.emit('time', { position: this.pos, duration: this.dur });
    });
    this.fresh = true;
    this.freshUrl = url;
    return this.w;
  }
  async load(id, pos = 0, autoplay = true, url = '') {
    showStage('sc');
    const my = (this.loadSeq = (this.loadSeq || 0) + 1);
    // the current wish to play: a pause while the widget loads must win over the autoplay asked for at the start
    this.want = autoplay;
    const target = url && /soundcloud\.com/.test(url) ? url : `https://api.soundcloud.com/tracks/${id}`;
    const w = await this.#widget(target);
    // replaced by a newer load or stopped while the widget was starting
    if (my !== this.loadSeq) {
      w.pause();
      return;
    }
    const after = () => {
      // a later load or stop() came in while this song was loading: leave the widget alone
      if (my !== this.loadSeq) return w.pause();
      if (this.vol != null) w.setVolume(Math.round(this.vol * 100));
      w.getDuration((d) => my === this.loadSeq && (this.dur = d / 1000));
      if (pos) w.seekTo(pos * 1000);
      if (this.want) w.play();
    };
    if (this.fresh && this.freshUrl === target) {
      this.fresh = false;
      after();
    } else {
      this.fresh = false;
      w.load(target, { auto_play: false, visual: true, show_comments: false, callback: after });
    }
  }
  play() {
    this.want = true;
    this.w?.play();
  }
  pause() {
    this.want = false;
    this.w?.pause();
  }
  seek(sec) {
    this.w?.seekTo(sec * 1000);
  }
  setVolume(v) {
    this.vol = v;
    this.w?.setVolume(Math.round(v * 100));
  }
  stop() {
    this.loadSeq = (this.loadSeq || 0) + 1;
    this.w?.pause();
    this.playing = false;
  }
  get position() {
    return this.pos;
  }
  get duration() {
    return this.dur;
  }
}

// ---------- Spotify: Web Playback SDK (Premium, browsers with DRM), else Spotify Connect ----------
export class SpotifyAdapter extends Adapter {
  constructor() {
    super();
    this.player = null;
    this.device = null;
    this.mode = null; // 'sdk' | 'connect'
    this.pos = 0;
    this.dur = 0;
    this.playing = false;
    this.cur = null;
    this.timer = null;
  }
  async #sdk() {
    if (this.mode) return this.mode;
    // the Web Playback SDK needs Widevine; app windows (WebView2, Android WebView) do not have it
    try {
      await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], audioCapabilities: [{ contentType: 'audio/mp4;codecs="mp4a.40.2"' }] }]);
    } catch {
      return (this.mode = 'connect');
    }
    try {
      await new Promise((res, rej) => {
        if (window.Spotify?.Player) return res();
        window.onSpotifyWebPlaybackSDKReady = res;
        const s = document.createElement('script');
        s.src = 'https://sdk.scdn.co/spotify-player.js';
        s.onerror = rej;
        document.head.appendChild(s);
        setTimeout(() => rej(new Error('timeout')), 12000);
      });
      this.player = new window.Spotify.Player({ name: 'Streyn', getOAuthToken: (cb) => spotify.token().then(cb).catch(() => {}), volume: 1 });
      const ok = await new Promise((res) => {
        this.player.addListener('ready', ({ device_id }) => ((this.device = device_id), res(true)));
        ['initialization_error', 'authentication_error', 'account_error'].forEach((e) => this.player.addListener(e, () => res(false)));
        this.player.addListener('player_state_changed', (s) => this.#onState(s));
        this.player.connect();
        setTimeout(() => res(false), 12000);
      });
      this.mode = ok ? 'sdk' : 'connect';
    } catch {
      this.mode = 'connect';
    }
    return this.mode;
  }
  #onState(s) {
    if (!s) return;
    const t = s.track_window?.current_track;
    this.pos = s.position / 1000;
    this.dur = s.duration / 1000;
    const was = this.playing;
    this.playing = !s.paused;
    if (was !== this.playing) this.emit('playing', { playing: this.playing });
    // finished: paused at 0 with our song now in the history
    if (s.paused && s.position === 0 && s.track_window?.previous_tracks?.some((p) => p.id === this.cur)) {
      if (!this.endedFor || this.endedFor !== this.cur) {
        this.endedFor = this.cur;
        this.emit('ended');
      }
    }
    if (t) this.emit('time', { position: this.pos, duration: this.dur });
  }
  #poll() {
    clearInterval(this.timer);
    const my = this.loadSeq;
    this.timer = setInterval(async () => {
      if (this.mode === 'sdk') {
        const s = await this.player.getCurrentState();
        if (s && my === this.loadSeq) this.#onState(s);
        return;
      }
      try {
        const s = await spotify.api('/me/player');
        // an answer for the song before: another song (or none) was chosen meanwhile
        if (!s || my !== this.loadSeq) return;
        this.pos = (s.progress_ms || 0) / 1000;
        this.dur = (s.item?.duration_ms || 0) / 1000;
        const was = this.playing;
        this.playing = !!s.is_playing;
        if (was !== this.playing) this.emit('playing', { playing: this.playing });
        this.emit('time', { position: this.pos, duration: this.dur });
        // a relinked song (other market) keeps its own id in linked_from; no item (ad, between songs) is no end
        const now = s.item?.linked_from?.id || s.item?.id;
        if ((now && now !== this.cur && s.item?.id !== this.cur) || (!s.is_playing && this.dur && this.pos >= this.dur - 2)) {
          if (this.endedFor !== this.cur && this.started) {
            this.endedFor = this.cur;
            this.emit('ended');
          }
        }
      } catch {}
    }, this.mode === 'sdk' ? 500 : 2000);
  }
  async load(id, pos = 0, autoplay = true) {
    showStage('');
    const my = (this.loadSeq = (this.loadSeq || 0) + 1);
    const mine = () => my === this.loadSeq;
    this.cur = id;
    this.endedFor = null;
    this.started = false;
    this.startedDev = null;
    const mode = await this.#sdk();
    if (!mine()) return;
    if (mode === 'sdk' && this.vol != null) this.player.setVolume(this.vol);
    try {
      let dev = '';
      if (mode === 'sdk') dev = '?device_id=' + this.device;
      else {
        const d = await spotify.api('/me/player/devices');
        if (!mine()) return;
        const pick = d?.devices?.find((x) => x.is_active) || d?.devices?.[0];
        if (!pick) throw new Error('spotify_no_device');
        dev = '?device_id=' + pick.id;
      }
      await spotify.api('/me/player/play' + dev, { method: 'PUT', body: JSON.stringify({ uris: ['spotify:track:' + id], position_ms: Math.round((pos || 0) * 1000) }) });
      // the start was already sent: a late pause only for this very load, so it never stops a song picked since
      if (!autoplay && mine()) await spotify.api('/me/player/pause' + dev, { method: 'PUT' }).catch(() => {});
      // stopped while the start was on its way (another engine plays now) and no Spotify song was asked for since:
      // the song that has just started must not play on
      if (!mine() && this.stoppedAt === this.loadSeq) await spotify.api('/me/player/pause' + dev, { method: 'PUT' }).catch(() => {});
      if (!mine()) return;
      // the device this load started on: stop() pauses it even before the first poll has seen it play
      if (autoplay) this.startedDev = dev;
      setTimeout(() => mine() && (this.started = true), 4000);
      this.#poll();
    } catch (e) {
      if (mine()) this.emit('error', { message: e.message || 'spotify' });
    }
  }
  play() {
    if (this.mode === 'sdk') this.player.resume();
    else spotify.api('/me/player/play', { method: 'PUT' }).catch(() => {});
  }
  pause() {
    if (this.mode === 'sdk') this.player.pause();
    else spotify.api('/me/player/pause', { method: 'PUT' }).catch(() => {});
  }
  seek(sec) {
    if (this.mode === 'sdk') this.player.seek(sec * 1000);
    else spotify.api('/me/player/seek?position_ms=' + Math.round(sec * 1000), { method: 'PUT' }).catch(() => {});
  }
  setVolume(v) {
    this.vol = v;
    if (this.mode === 'sdk') this.player.setVolume(v);
  }
  stop() {
    this.loadSeq = (this.loadSeq || 0) + 1;
    this.stoppedAt = this.loadSeq;
    clearInterval(this.timer);
    if (this.startedDev && this.mode !== 'sdk') spotify.api('/me/player/pause' + this.startedDev, { method: 'PUT' }).catch(() => {});
    else if (this.playing || this.startedDev) this.pause();
    this.startedDev = null;
    this.playing = false;
  }
  get position() {
    return this.pos;
  }
  get duration() {
    return this.dur;
  }
}

// ---------- Deezer catalog: the official 30 second preview ----------
export class DeezerAdapter extends Adapter {
  constructor() {
    super();
    this.a = new Audio();
    audioOut.add(this.a);
    this.a.preload = 'auto';
    this.a.addEventListener('timeupdate', () => this.emit('time', { position: this.a.currentTime, duration: this.a.duration || 30 }));
    this.a.addEventListener('playing', () => this.emit('playing', { playing: true }));
    this.a.addEventListener('pause', () => this.emit('playing', { playing: false }));
    this.a.addEventListener('waiting', () => this.emit('buffering', { buffering: true }));
    this.a.addEventListener('canplay', () => this.emit('buffering', { buffering: false }));
    this.a.addEventListener('ended', () => this.emit('ended'));
    this.a.addEventListener('error', () => this.emit('error', { message: 'deezer' }));
  }
  async load(id, pos = 0, autoplay = true) {
    showStage('');
    const my = (this.loadSeq = (this.loadSeq || 0) + 1);
    this.auto = autoplay;
    const r = await get('/api/catalog/preview/' + encodeURIComponent(id));
    // another song was chosen (or the player stopped) while the preview was asked for
    if (my !== this.loadSeq) return;
    this.a.src = r.preview;
    if (pos) this.a.currentTime = Math.min(pos, 29);
    // paused while the preview was being fetched: stay paused
    if (this.auto) await this.a.play().catch(() => this.emit('playing', { playing: false }));
  }
  play() {
    this.auto = true;
    this.a.play().catch(() => {});
  }
  pause() {
    this.auto = false;
    this.a.pause();
  }
  seek(sec) {
    this.a.currentTime = sec;
  }
  setVolume(v) {
    this.a.volume = v;
  }
  stop() {
    this.loadSeq = (this.loadSeq || 0) + 1;
    this.a.pause();
  }
  get position() {
    return this.a.currentTime;
  }
  get duration() {
    return this.a.duration || 30;
  }
  get playing() {
    return !this.a.paused;
  }
}
