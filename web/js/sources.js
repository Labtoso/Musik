// Other platforms: which ones are on, logins, reading playlists, and turning their songs into queue items.
import { get, put, post, api, conn, extCovers, ApiError } from './api.js';

export const SOURCES = ['local', 'youtube', 'ytmusic', 'spotify', 'soundcloud', 'deezer', 'files'];
/** Sources whose songs can be played inside the app (the rest only import and match). */
export const PLAYABLE = ['youtube', 'ytmusic', 'spotify', 'soundcloud'];

const settingsDefaults = () => ({ setupDone: false, sources: { local: true }, spotifyClientId: '', youtubeKey: '' });
export const settings = settingsDefaults();
// The server replaces the whole settings object on every save: until the account's settings were read,
// a save would wipe everything kept there. Changes made meanwhile wait here and are laid over the loaded ones.
let settingsLoaded = false;
let unsavedSettings = {};
// one load at a time: a second caller waits for the same one, so a late answer never wipes changes laid over an earlier one
let settingsLoading = null;
// raised on sign-out: a load or save still on its way belongs to the account before and is dropped
let settingsEpoch = 0;
// saves go out one after the other, each with the newest settings, so an older one never lands last
let settingsPuts = Promise.resolve();
/** Back to the defaults, for sign-out: nothing of this account carries over to the next one. */
export function resetSettings() {
  settingsEpoch++;
  settingsLoading = null;
  for (const k of Object.keys(settings)) delete settings[k];
  Object.assign(settings, settingsDefaults());
  unsavedSettings = {};
  settingsLoaded = false;
}
export function loadSettings() {
  if (settingsLoading) return settingsLoading;
  const epoch = settingsEpoch;
  const p = (async () => {
    settingsLoaded = false;
    try {
      const s = await get('/api/me/settings');
      if (epoch !== settingsEpoch) return settings;
      // a cut off or broken answer is no settings object: it must not count as loaded, or the next save
      // would write the defaults over the account's settings
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('bad_settings');
      // start from the defaults, so nothing of another account that was signed in before stays behind
      for (const k of Object.keys(settings)) delete settings[k];
      Object.assign(settings, settingsDefaults(), s, unsavedSettings);
      // platforms switched meanwhile are laid over the loaded ones one by one, not in place of them
      if (unsavedSettings.sources) settings.sources = { ...(s.sources || {}), ...unsavedSettings.sources };
      unsavedSettings = {};
      settingsLoaded = true;
    } catch {}
    settings.sources = { local: true, ...(settings.sources || {}) };
    return settings;
  })().finally(() => {
    if (settingsLoading === p) settingsLoading = null;
  });
  settingsLoading = p;
  return p;
}
/** True once the account's settings were read from the server (defaults are not the account's choices). */
export const settingsReady = () => settingsLoaded;
export async function saveSettings(patch = {}) {
  Object.assign(settings, patch);
  if (!settingsLoaded || settingsLoading) {
    Object.assign(unsavedSettings, patch);
    await loadSettings();
    if (!settingsLoaded) throw new ApiError(0, 'offline');
  }
  const epoch = settingsEpoch;
  const run = settingsPuts.then(() => (epoch === settingsEpoch ? put('/api/me/settings', settings) : undefined));
  settingsPuts = run.catch(() => {});
  await run;
}
export const enabled = (src) => src === 'local' || !!settings.sources?.[src];
/** Which player plays a source: YouTube Music songs are YouTube videos. */
// Spotify gives names and covers, the sound comes from YouTube (like the Msik bot)
export const playerOf = (src) => (src === 'ytmusic' ? 'youtube' : src === 'spotify' ? 'ytfind' : src);

// ---------- helpers ----------
// one promise per script: a second caller waits for the same load, a failed load can be tried again
const scriptLoads = new Map();
function loadScript(src) {
  if (scriptLoads.has(src)) return scriptLoads.get(src);
  const p = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    // a CDN that never answers fails after a while too, so the callers' own error handling runs and a new try can start
    const timer = setTimeout(() => s.onerror(), 20000);
    s.onload = () => {
      clearTimeout(timer);
      res();
    };
    s.onerror = () => {
      clearTimeout(timer);
      s.onload = s.onerror = null;
      s.remove();
      if (scriptLoads.get(src) === p) scriptLoads.delete(src);
      rej(new Error('script'));
    };
    document.head.appendChild(s);
  });
  scriptLoads.set(src, p);
  return p;
}
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JUNK = /\s*[([](official|video|audio|lyrics?|lyric video|visuali[sz]er|mv|hd|4k|hq|clip officiel|musikvideo)[^)\]]*[)\]]/gi;

/** "Artist - Title (Official Video)" + channel → { artist, title } */
export function splitYouTube(title, author = '') {
  let t = (title || '').replace(JUNK, '').trim();
  const topic = / - Topic$/i.test(author);
  let artist = topic ? author.replace(/ - Topic$/i, '') : author.replace(/VEVO$/i, '').trim();
  if (!topic) {
    const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (m) {
      artist = m[1].trim();
      t = m[2].trim();
    }
  }
  return { artist, title: t.replace(/["“”]/g, '').trim() };
}

// ---------- queue items for other platforms ----------
/** An import item (or search result) → track object the player understands. */
export function extTrack(it) {
  const src = it.source;
  const id = `${src}:${it.ext_id}`;
  if (it.cover) extCovers.set(id, it.cover);
  return {
    id,
    ext: { source: src, player: playerOf(src), id: it.ext_id, url: it.url || '' },
    title: it.title,
    // YouTube channel names like "Away - Topic" are not part of the artist
    artist: String(it.artist || '').replace(/\s*[-–]\s*Topic\b/gi, '').trim(),
    artists: it.artists ? it.artists.map((a) => (typeof a === 'string' ? a.replace(/\s*[-–]\s*Topic\b/gi, '').trim() : a?.name ? { ...a, name: a.name.replace(/\s*[-–]\s*Topic\b/gi, '').trim() } : a)) : undefined,
    album: it.album || '',
    album_id: it.album_id || undefined,
    duration: it.duration || 0,
    has_cover: !!it.cover,
    liked: false
  };
}
export const isExt = (t) => !!t?.ext;
/** Invite link of the Streyn Discord server. The Discord buttons in the apps only show while it is set. */
export const DISCORD_URL = 'https://discord.gg/bN2MTKwVaN';
/** Central legal notice of LabtosoStudios; only linked, there is no own copy in the app. */
export const IMPRESSUM_URL = 'https://labtoso.de/impressum';

/** Open a page in the system browser: Android and the desktop app hand it over, a browser opens a tab. */
export function openExternal(url) {
  try {
    if (window.MusikAndroid?.openExternal) return window.MusikAndroid.openExternal(url);
  } catch {}
  if (window.musikDesktop) {
    if (!/^https?:\/\//.test(url)) return;
    // the desktop app hands the page to the system browser; the app window itself never leaves Streyn
    if (window.musikDesktop.open) return window.musikDesktop.open(url);
    // older desktop apps catch this navigation and open the browser instead
    location.href = url;
    return;
  }
  window.open(url, '_blank', 'noopener');
}

/** Turn import items into playable tracks: local first, then the platform if it is on. */
export function playableItems(items) {
  return items.map((it) => {
    if (it.local) return { ...it.local, _pos: it.pos };
    // imported songs keep playing when their platform is switched off later: the sound comes from YouTube anyway,
    // name and artist stay from the import (YouTube songs keep their exact video, the rest is found by title)
    // Spotify songs play through YouTube when a YouTube key is there (name and artist come from Spotify)
    if (it.source === 'spotify' && it.title) {
      const tr = extTrack(it);
      tr.ext = { ...tr.ext, player: 'ytfind' };
      return { ...tr, _pos: it.pos };
    }
    const canPlay = PLAYABLE.includes(it.source) && (enabled(it.source) || it.source === 'youtube' || it.source === 'ytmusic') && it.ext_id && !(it.source === 'spotify' && !spotify.connected());
    if (canPlay) return { ...extTrack(it), _pos: it.pos };
    // every other song with a name (Deezer, Apple Music, Tidal, a source switched off ...) plays like on Home: found on YouTube by title and artist
    if (it.title) {
      const tr = extTrack({ ...it, ext_id: it.ext_id || 'pos' + it.pos });
      tr.ext = { ...tr.ext, player: 'ytfind' };
      return { ...tr, _pos: it.pos };
    }
    return null;
  });
}

// ---------- Spotify (PKCE login in the browser, or a pasted token) ----------
const SP_KEY = 'musik.spotify';
const SP_SCOPES = 'playlist-read-private playlist-read-collaborative user-library-read user-top-read user-read-recently-played user-follow-read streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state';
// a pasted token belongs to the Streyn account (and server) that pasted it: another account on this browser never gets it
const spOwner = () => `${conn.server || ''}|${conn.user?.id ?? ''}`;
function spLoad() {
  try {
    const v = JSON.parse(localStorage.getItem(SP_KEY)) || {};
    return v.owner === spOwner() && conn.user?.id != null ? v : {};
  } catch {
    return {};
  }
}
function spSave(v) {
  try {
    localStorage.setItem(SP_KEY, JSON.stringify({ ...v, owner: spOwner() }));
  } catch {}
}
// the token cached in memory is dropped when the account changes, and answers asked for before are thrown away
function spCheckOwner() {
  if (spState.owner === spOwner()) return;
  spState.owner = spOwner();
  spState.gen++;
  spState.access = '';
  spState.exp = 0;
}
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// The sign-in runs in the system browser; the server keeps the tokens (also the refresh token),
// so every app on every device stays connected. A pasted token still works as a fallback.
// gen counts disconnects: a token answer asked for before one is thrown away
const spState = { server: false, access: '', exp: 0, gen: 0, owner: null };
export const spotify = {
  redirectUri: () => 'https://musik.labtoso.de/spotify.html',
  canLogin: () => true,
  connected: () => {
    spCheckOwner();
    const s = spLoad();
    return spState.server || !!(s.access && s.exp > Date.now());
  },
  /** Ask the server once on start whether this account is connected. */
  async init() {
    spCheckOwner();
    try {
      spState.server = !!(await api('GET', '/api/spotify/status')).connected;
    } catch {
      spState.server = false;
    }
    return spState.server;
  },
  async login() {
    const id = settings.spotifyClientId;
    if (!id) throw new Error('spotify_no_client');
    const r = await api('POST', '/api/spotify/start', { client_id: id, origin: conn.server || location.origin });
    openExternal(r.url);
    // wait for the browser to finish
    for (let i = 0; i < 120; i++) {
      await new Promise((res) => setTimeout(res, 2500));
      if (await this.init()) return true;
    }
    return false;
  },
  async finishLogin() {
    return this.init();
  },
  setToken(token) {
    spSave({ access: token.trim(), refresh: '', exp: Date.now() + 55 * 60 * 1000 });
  },
  async logout() {
    localStorage.removeItem(SP_KEY);
    spState.gen++;
    spState.server = false;
    spState.access = '';
    spState.exp = 0;
    await api('POST', '/api/spotify/disconnect').catch(() => {});
  },
  async token() {
    spCheckOwner();
    if (spState.access && spState.exp > Date.now() + 30000) return spState.access;
    if (spState.server) {
      const gen = spState.gen;
      try {
        const r = await api('GET', '/api/spotify/token');
        if (gen !== spState.gen) throw new Error('spotify_login');
        spState.access = r.access;
        spState.exp = r.exp;
        return r.access;
      } catch (e) {
        if (gen !== spState.gen) throw e;
        if (e.status === 401 || e.status === 404) spState.server = false;
      }
    }
    const s = spLoad();
    if (s.access && s.exp > Date.now()) return s.access;
    throw new Error('spotify_login');
  },
  async api(path, opts = {}) {
    const r = await fetch('https://api.spotify.com/v1' + path, { ...opts, headers: { Authorization: 'Bearer ' + (await this.token()), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (r.status === 204) return null;
    if (r.status === 401) throw new Error('spotify_login');
    if (r.status === 403) throw new Error('spotify_forbidden');
    if (!r.ok) throw new Error('spotify_' + r.status);
    return r.json();
  },
  async all(path, pick = (j) => j, onProgress) {
    const out = [];
    let next = path;
    for (let n = 0; next && n < 200; n++) {
      const j = pick(await this.api(next.replace('https://api.spotify.com/v1', '')));
      out.push(...(j.items || []));
      onProgress?.(out.length, j.total || out.length);
      next = j.next;
    }
    return out;
  },
  async myPlaylists() {
    return (await this.all('/me/playlists?limit=50')).filter(Boolean).map((p) => ({ id: p.id, name: p.name, cover: p.images?.[0]?.url || '', total: p.items?.total ?? p.tracks?.total ?? 0 }));
  },
  item(t, album) {
    if (!t || t.type === 'episode' || !t.id) return null;
    const al = t.album || album || {};
    return {
      source: 'spotify',
      ext_id: t.id,
      title: t.name,
      artist: (t.artists || []).map((a) => a.name).join(', '),
      artists: (t.artists || []).filter((a) => a.id).map((a) => ({ id: a.id, name: a.name })),
      album: al.name || '',
      album_id: al.id || '',
      duration: (t.duration_ms || 0) / 1000,
      cover: al.images?.[1]?.url || al.images?.[0]?.url || '',
      url: t.external_urls?.spotify || ''
    };
  }
};

// ---------- YouTube (official IFrame player for lists, oEmbed via our server for titles) ----------
async function ytApi() {
  if (window.YT?.Player) return window.YT;
  const ready = new Promise((res) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      res();
    };
  });
  await loadScript('https://www.youtube.com/iframe_api');
  await Promise.race([ready, sleep(15000)]);
  if (!window.YT?.Player) throw new Error('youtube_unreachable');
  return window.YT;
}
export { ytApi };

async function ytPlaylistIds(list) {
  const YT = await ytApi();
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-400px;top:0;width:200px;height:200px;opacity:0;pointer-events:none';
  const el = document.createElement('div');
  box.appendChild(el);
  document.body.appendChild(box);
  try {
    const ids = await new Promise((res, rej) => {
      let done = false;
      const p = new YT.Player(el, {
        width: 200,
        height: 200,
        playerVars: { listType: 'playlist', list, autoplay: 0 },
        events: {
          onReady: async () => {
            for (let i = 0; i < 40 && !done; i++) {
              const l = p.getPlaylist?.();
              if (l?.length) {
                done = true;
                return res(l);
              }
              await sleep(250);
            }
            rej(new Error('youtube_empty'));
          },
          onError: () => rej(new Error('youtube_private'))
        }
      });
      setTimeout(() => !done && rej(new Error('youtube_unreachable')), 20000);
    });
    return ids;
  } finally {
    box.remove();
  }
}

async function ytWithKey(list, key, source) {
  const base = 'https://www.googleapis.com/youtube/v3/';
  const head = await (await fetch(`${base}playlists?part=snippet&id=${list}&key=${key}`)).json();
  if (head.error) throw new Error('youtube_key');
  const items = [];
  let page = '';
  for (let n = 0; n < 40; n++) {
    const j = await (await fetch(`${base}playlistItems?part=snippet&maxResults=50&playlistId=${list}&key=${key}${page ? '&pageToken=' + page : ''}`)).json();
    if (j.error) throw new Error('youtube_private');
    for (const it of j.items || []) {
      const sn = it.snippet;
      const vid = sn.resourceId?.videoId;
      if (!vid || sn.title === 'Private video' || sn.title === 'Deleted video') continue;
      const { artist, title } = splitYouTube(sn.title, sn.videoOwnerChannelTitle || '');
      items.push({ source, ext_id: vid, title, artist, album: '', duration: 0, cover: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`, url: `https://www.youtube.com/watch?v=${vid}` });
    }
    page = j.nextPageToken;
    if (!page) break;
  }
  const sn = head.items?.[0]?.snippet;
  return { name: sn?.title || 'YouTube', cover: sn?.thumbnails?.high?.url || '', items };
}

async function ytTitles(ids, source) {
  const items = [];
  for (let i = 0; i < ids.length; i += 60) {
    const chunk = ids.slice(i, i + 60);
    // a failed batch fails the import: a list missing a whole batch must not look complete and be saved like that
    const meta = await get('/api/fetch/oembed?ids=' + chunk.join(','));
    const by = new Map(meta.map((m) => [m.id, m]));
    for (const vid of chunk) {
      const m = by.get(vid);
      if (!m?.title) continue; // private or removed
      const { artist, title } = splitYouTube(m.title, m.author || '');
      items.push({ source, ext_id: vid, title, artist, album: '', duration: 0, cover: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`, url: `https://www.youtube.com/watch?v=${vid}` });
    }
  }
  return items;
}

// ---------- SoundCloud (official widget) ----------
async function scApi() {
  if (window.SC?.Widget) return window.SC;
  await loadScript('https://w.soundcloud.com/player/api.js');
  if (!window.SC?.Widget) throw new Error('script');
  return window.SC;
}
export { scApi };
async function soundcloudList(url) {
  const SC = await scApi();
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-500px;top:0;width:300px;height:300px;opacity:0;pointer-events:none';
  const fr = document.createElement('iframe');
  fr.allow = 'autoplay';
  fr.width = '300';
  fr.height = '300';
  fr.src = 'https://w.soundcloud.com/player/?visual=false&auto_play=false&url=' + encodeURIComponent(url);
  box.appendChild(fr);
  document.body.appendChild(box);
  try {
    const w = SC.Widget(fr);
    await new Promise((res, rej) => {
      w.bind(SC.Widget.Events.READY, res);
      w.bind(SC.Widget.Events.ERROR, () => rej(new Error('soundcloud_private')));
      setTimeout(() => rej(new Error('soundcloud_unreachable')), 20000);
    });
    // the widget loads details of long sets bit by bit, give it a moment
    await sleep(1500);
    const sounds = await new Promise((res, rej) => {
      const tm = setTimeout(() => rej(new Error('soundcloud_unreachable')), 20000);
      w.getSounds((l) => (clearTimeout(tm), res(l)));
    });
    const items = (sounds || []).map((s) => ({
      source: 'soundcloud',
      ext_id: String(s.id),
      title: s.title || `SoundCloud ${s.id}`,
      artist: s.user?.username || s.publisher_metadata?.artist || '',
      album: s.publisher_metadata?.album_title || '',
      duration: (s.duration || s.full_duration || 0) / 1000,
      cover: (s.artwork_url || s.user?.avatar_url || '').replace('-large', '-t300x300'),
      url: s.permalink_url || `https://api.soundcloud.com/tracks/${s.id}`
    }));
    return { name: safeDecode(url.split('/').filter(Boolean).pop() || 'SoundCloud').replace(/-/g, ' '), cover: items[0]?.cover || '', items };
  } finally {
    box.remove();
  }
}

// ---------- reading a link ----------
/** Detect what a pasted link is. */
export function parseLink(raw) {
  const s = String(raw || '').trim();
  let m;
  if ((m = s.match(/spotify\.com\/(?:intl-[a-z]+\/)?(playlist|album|track)\/([A-Za-z0-9]+)/) || s.match(/^spotify:(playlist|album|track):([A-Za-z0-9]+)/)))
    return { source: 'spotify', kind: m[1], id: m[2] };
  if ((m = s.match(/deezer\.com\/(?:[a-z]{2}\/)?(playlist|album)\/(\d+)/))) return { source: 'deezer', kind: m[1], id: m[2] };
  if (/soundcloud\.com\//.test(s)) return { source: 'soundcloud', kind: 'list', id: s.split('?')[0] };
  if (/youtube\.com|youtu\.be/.test(s)) {
    const music = /music\.youtube\.com/.test(s);
    const list = (s.match(/[?&]list=([A-Za-z0-9_-]+)/) || s.match(/browse\/VL([A-Za-z0-9_-]+)/) || [])[1];
    if (list) return { source: music ? 'ytmusic' : 'youtube', kind: 'playlist', id: list.replace(/^VL/, '') };
    const v = (s.match(/[?&]v=([A-Za-z0-9_-]{11})/) || s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/) || [])[1];
    if (v) return { source: music ? 'ytmusic' : 'youtube', kind: 'video', id: v };
  }
  return null;
}

/** Load a playlist / album from any platform → { source, name, url, cover, items } */
export async function fetchLink(raw, onProgress) {
  const L = parseLink(raw);
  if (!L) throw new Error('bad_link');
  const url = String(raw).trim();
  if (L.source === 'spotify') {
    if (L.kind === 'playlist') return spotifyPlaylist(L.id, url, onProgress);
    if (!spotify.connected()) {
      // without a Spotify login the public page still has names, artists, lengths and the cover
      const e = await get(`/api/spotify/embed?kind=${L.kind}&id=${encodeURIComponent(L.id)}`);
      const items = await spotifyEmbedItems(L.kind, L.id, onProgress, e);
      if (L.kind === 'album') items.forEach((x) => (x.album = x.album || e.name));
      return { source: 'spotify', name: e.name, url, cover: e.cover, items };
    }
    if (L.kind === 'album') {
      const a = await spotify.api(`/albums/${L.id}`);
      const items = (await spotify.all(`/albums/${L.id}/tracks?limit=50`)).map((t) => spotify.item(t, a)).filter(Boolean);
      return { source: 'spotify', name: a.name, url, cover: a.images?.[0]?.url || '', items };
    }
    const t = await spotify.api(`/tracks/${L.id}`);
    return { source: 'spotify', name: t.name, url, cover: t.album?.images?.[0]?.url || '', items: [spotify.item(t)] };
  }
  if (L.source === 'deezer') {
    const r = await get(`/api/fetch/deezer?type=${L.kind}&id=${L.id}`);
    return { source: 'deezer', url, ...r };
  }
  if (L.source === 'soundcloud') return { source: 'soundcloud', url, ...(await soundcloudList(L.id)) };
  // YouTube / YouTube Music
  if (L.kind === 'video') {
    const items = await ytTitles([L.id], L.source);
    return { source: L.source, name: items[0]?.title || 'YouTube', url, cover: items[0]?.cover || '', items };
  }
  if (settings.youtubeKey) return { source: L.source, url, ...(await ytWithKey(L.id, settings.youtubeKey, L.source)) };
  const ids = await ytPlaylistIds(L.id);
  const items = await ytTitles(ids, L.source);
  return { source: L.source, name: L.source === 'ytmusic' ? 'YouTube Music' : 'YouTube', url, cover: items[0]?.cover || '', items };
}

const unhtml = (h) => {
  const d = document.createElement('div');
  d.innerHTML = String(h || '').replace(/<[^>]*>/g, '');
  return d.textContent.trim();
};
/** Songs of a public Spotify page (embed), each with its own cover from the Web API where it answers. */
export async function spotifyEmbedItems(kind, id, onProgress, pre) {
  const e = pre || await get(`/api/spotify/embed?kind=${kind}&id=${encodeURIComponent(id)}`).catch(() => null);
  const list = (e?.tracks || []).filter((t) => t.id && !t.episode);
  const out = list.map((t) => ({ source: 'spotify', ext_id: t.id, title: t.title, artist: t.artist, album: '', duration: t.duration || 0, cover: t.cover || '', url: `https://open.spotify.com/track/${t.id}` }));
  // covers and albums one by one (Spotify dropped the batch call), a few at a time
  let i = 0;
  const work = async () => {
    while (i < out.length) {
      const it = out[i++];
      try {
        const t = await spotify.api(`/tracks/${it.ext_id}`);
        const full = spotify.item(t);
        if (full) Object.assign(it, { album: full.album, album_id: full.album_id, artists: full.artists, cover: full.cover || it.cover, duration: full.duration || it.duration });
      } catch (err) {
        if (err.message === 'spotify_login') i = out.length;
      }
      onProgress?.(i, out.length);
    }
  };
  if (spotify.connected()) await Promise.all([work(), work(), work(), work()]);
  // the songs' own album covers from Spotify's public pages (looked up and kept by the server), never the playlist's cover for every song
  const miss = out.filter((it) => !it.cover).map((it) => it.ext_id);
  for (let k = 0; k < miss.length && kind !== 'album'; k += 40) {
    const r = await get('/api/spotify/covers?ids=' + miss.slice(k, k + 40).join(',')).catch(() => null);
    if (r) for (const it of out) if (!it.cover && r[it.ext_id]) it.cover = r[it.ext_id];
  }
  // an album's songs all share its cover
  if (kind === 'album') for (const it of out) if (!it.cover) it.cover = e?.cover || '';
  return out;
}
/** A Spotify playlist with everything it shows there: cover, description, owner, followers, songs. */
export async function spotifyPlaylist(id, url = `https://open.spotify.com/playlist/${id}`, onProgress) {
  let p = null;
  let raw = [];
  if (spotify.connected()) {
    p = await spotify.api(`/playlists/${id}?fields=name,description,images,owner(display_name),followers(total),tracks(total),items(total)`).catch((e) => {
      if (e.message === 'spotify_login') throw e;
      return null;
    });
    if (p) raw = await spotify.all(`/playlists/${id}/items?limit=50`, undefined, onProgress).catch((e) => {
      if (e.message === 'spotify_login') throw e;
      return [];
    });
  }
  let items = raw.map((x) => spotify.item(x.item || x.track)).filter(Boolean);
  // playlists of others: Spotify only lists your own ones now, so read the public embed page like the Msik bot
  let em = null;
  if (!items.length) {
    em = await get(`/api/spotify/embed?kind=playlist&id=${encodeURIComponent(id)}`).catch(() => null);
    items = await spotifyEmbedItems('playlist', id, onProgress, em);
  }
  // podcast episodes in the playlist: played from the shows' own public feeds, no Spotify needed
  const want = raw.length
    ? raw.map((x) => x.item || x.track).filter((t) => t?.type === 'episode').map((t) => ({ show: t.show?.name || '', title: t.name || '', duration: (t.duration_ms || 0) / 1000, spid: t.id }))
    : (em?.tracks || []).filter((t) => t.episode).map((t) => ({ show: t.artist || '', title: t.title || '', duration: t.duration || 0, spid: t.id }));
  let episodes = [];
  if (want.length) {
    const reg = String(navigator.language || '').split('-')[1] || '';
    const cc = /^[a-z]{2}$/i.test(reg) ? reg.toLowerCase() : 'de';
    const found = await post(`/api/podcasts/match?cc=${cc}`, want.map(({ show, title, duration }) => ({ show, title, duration }))).catch(() => []);
    episodes = want.map((w, i) => found?.[i] || { missing: true, title: w.title, showTitle: w.show, duration: w.duration, url: `https://open.spotify.com/episode/${w.spid}` });
  }
  if (!items.length && !episodes.length) throw new Error('spotify_not_own');
  const meta = { description: unhtml(p?.description || em?.description || ''), owner: p?.owner?.display_name || em?.owner || '', followers: p?.followers?.total || 0, total: items.length, duration: items.reduce((n, x) => n + (x.duration || 0), 0) };
  meta.duration += episodes.reduce((n, x) => n + (x.duration || 0), 0);
  return { source: 'spotify', name: p?.name || em?.name || 'Spotify', url, cover: p?.images?.[0]?.url || em?.cover || '', meta, items, episodes };
}
export async function spotifyLiked(onProgress) {
  const items = (await spotify.all('/me/tracks?limit=50', undefined, onProgress)).map((x) => spotify.item(x.track)).filter(Boolean);
  const meta = { description: '', owner: '', followers: 0, total: items.length, duration: items.reduce((n, x) => n + (x.duration || 0), 0) };
  return { source: 'spotify', name: 'Spotify Lieblingssongs', url: 'spotify:liked', cover: '', meta, items };
}
/** YouTube video for a song (Spotify name + artist). The server looks it up with the YouTube key
 *  and remembers it for every device; this device keeps its own copy too. */
const YT_MAP = 'musik.ytmap2';
export async function findOnYouTube(key, it, skip = []) {
  let map = {};
  try {
    map = JSON.parse(localStorage.getItem(YT_MAP)) || {};
  } catch {}
  if (map[key] && !skip.includes(map[key])) return map[key];
  // skip: videos that turned out not to play outside YouTube, the server finds the next best one
  const r = await get(`/api/ytfind?title=${encodeURIComponent(it.title || '')}&artist=${encodeURIComponent(it.artist || '')}&duration=${Math.round(it.duration || 0)}${skip.length ? '&skip=' + skip.join(',') : ''}`);
  const id = r?.id || '';
  if (id) {
    map[key] = id;
    const keys = Object.keys(map);
    if (keys.length > 3000) delete map[keys[0]];
    try {
      localStorage.setItem(YT_MAP, JSON.stringify(map));
    } catch {}
  }
  return id;
}

// ---------- files: CSV (e.g. Exportify), M3U, plain text ----------
/** The one separator of a file: tab for .tsv, else whichever of , ; tab the header line uses most (outside quotes). */
function csvSep(text, tsv) {
  if (tsv) return '\t';
  const n = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (const c of text) {
    if (c === '"') q = !q;
    else if (!q && (c === '\n' || c === '\r')) break;
    else if (!q && c in n) n[c]++;
  }
  return Object.keys(n).reduce((a, b) => (n[b] > n[a] ? b : a), ',');
}
function csvRows(text, sep = ',') {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
export function parseFile(name, text) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const base = name.replace(/\.[^.]+$/, '');
  let items = [];
  if (ext === 'csv' || ext === 'tsv') {
    const rows = csvRows(text, csvSep(text, ext === 'tsv'));
    const head = (rows.shift() || []).map((h) => h.toLowerCase().trim());
    // exact header names first (in the order given), only then partial matches
    const col = (...names) => {
      for (const n of names) {
        const i = head.indexOf(n);
        if (i >= 0) return i;
      }
      for (const n of names) {
        const i = head.findIndex((h) => h.includes(n));
        if (i >= 0) return i;
      }
      return -1;
    };
    const ti = col('track name', 'title', 'titel', 'name', 'song'), ai = col('artist name', 'artist', 'künstler', 'interpret'), al = col('album name', 'album'), du = col('duration (ms)', 'duration', 'dauer'), uri = col('track uri', 'spotify uri', 'uri');
    // the header says the unit when it can ("Duration (ms)"); otherwise very large values can only be milliseconds
    const ms = du >= 0 && /\bms\b|milli/.test(head[du]);
    const sec = du >= 0 && /\b(s|sec|seconds|sekunden)\b/.test(head[du]);
    items = rows.map((r) => {
      let d = Number(r[du]) || 0;
      if (ms || (!sec && d > 10000)) d /= 1000;
      const u = r[uri] || '';
      const sp = u.match(/spotify:track:([A-Za-z0-9]+)/);
      return { source: sp ? 'spotify' : 'files', ext_id: sp ? sp[1] : '', title: r[ti] || '', artist: (r[ai] || '').replace(/;/g, ', '), album: r[al] || '', duration: d, cover: '', url: sp ? `https://open.spotify.com/track/${sp[1]}` : '' };
    });
  } else if (ext === 'm3u' || ext === 'm3u8') {
    let pend = null;
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim();
      if (!l) continue;
      if (l.startsWith('#EXTINF:')) {
        const m = l.match(/^#EXTINF:(-?\d+)[^,]*,(.*)$/);
        pend = m ? { d: Number(m[1]), t: m[2] } : null;
      } else if (!l.startsWith('#')) {
        const label = pend?.t || safeDecode(l.split(/[\\/]/).pop().replace(/\.[^.]+$/, ''));
        const [a, t] = label.includes(' - ') ? [label.slice(0, label.indexOf(' - ')), label.slice(label.indexOf(' - ') + 3)] : ['', label];
        items.push({ source: 'files', ext_id: '', title: t.trim(), artist: a.trim(), album: '', duration: pend?.d > 0 ? pend.d : 0, cover: '', url: '' });
        pend = null;
      }
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim();
      if (!l || l.startsWith('#')) continue;
      const i = l.search(/\s[-–—]\s/);
      items.push({ source: 'files', ext_id: '', title: (i > 0 ? l.slice(i + 3) : l).trim(), artist: i > 0 ? l.slice(0, i).trim() : '', album: '', duration: 0, cover: '', url: '' });
    }
  }
  return { source: 'files', name: base, url: '', cover: '', items: items.filter((x) => x.title) };
}

/** Save an import on the server. */
export async function saveImport(data) {
  return post('/api/imports', data);
}

// ---------- search on platforms ----------
export async function searchYouTube(q, source = 'youtube') {
  if (!settings.youtubeKey) return [];
  const j = await (await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=10&q=${encodeURIComponent(q)}&key=${settings.youtubeKey}`)).json();
  return (j.items || []).map((it) => {
    const { artist, title } = splitYouTube(it.snippet.title.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'), it.snippet.channelTitle);
    return extTrack({ source, ext_id: it.id.videoId, title, artist, album: '', duration: 0, cover: `https://i.ytimg.com/vi/${it.id.videoId}/mqdefault.jpg`, url: `https://www.youtube.com/watch?v=${it.id.videoId}` });
  });
}
const spImg = (images) => (images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || '';
/** Songs, artists, albums and playlists from Spotify, with current pictures. */
export async function searchSpotifyAll(q) {
  if (!spotify.connected()) return null;
  const j = await spotify.api(`/search?type=track,artist,album,playlist&limit=10&market=from_token&q=${encodeURIComponent(q)}`);
  return {
    tracks: (j.tracks?.items || []).map((x) => spotify.item(x)).filter(Boolean),
    artists: (j.artists?.items || []).filter(Boolean).map((a) => ({ id: a.id, name: a.name, picture: spImg(a.images), followers: a.followers?.total || 0, popularity: a.popularity || 0 })),
    albums: (j.albums?.items || []).filter(Boolean).map((a) => ({ id: a.id, title: a.name, artist: (a.artists || []).map((x) => x.name).join(', '), cover: spImg(a.images), year: (a.release_date || '').slice(0, 4) })),
    playlists: (j.playlists?.items || []).filter(Boolean).map((p) => ({ id: p.id, title: p.name, owner: p.owner?.display_name || '', cover: spImg(p.images), total: p.tracks?.total || p.items?.total || 0 }))
  };
}
/** One release as the artist page shows it. kind: album | single | ep | compilation | appears */
function spRelease(x, group) {
  const n = x.total_tracks || 0;
  const type = x.album_type || 'album';
  const kind = group === 'appears_on' ? 'appears' : type === 'compilation' ? 'compilation' : type === 'single' ? (n >= 4 ? 'ep' : 'single') : 'album';
  return { id: x.id, title: x.name, artist: (x.artists || []).map((y) => y.name).join(', '), cover: spImg(x.images), year: (x.release_date || '').slice(0, 4), date: x.release_date || '', tracks: n, kind };
}
/** Every release of one group. Asks for big pages first and falls back to small ones where Spotify only allows those. */
async function spReleases(id, group, maxPages) {
  const out = [];
  for (const limit of [50, 10]) {
    try {
      let next = `/artists/${id}/albums?include_groups=${group}&limit=${limit}`;
      for (let n = 0; next && n < (limit === 50 ? Math.ceil(maxPages / 5) : maxPages); n++) {
        const j = await spotify.api(next.replace('https://api.spotify.com/v1', ''));
        out.push(...(j.items || []).filter(Boolean).map((x) => spRelease(x, group)));
        next = j.next;
      }
      return out;
    } catch (e) {
      if (e.message === 'spotify_login') throw e;
      if (out.length) return out;
    }
  }
  return out;
}
export const sameSong = (s) => String(s || '').toLowerCase().replace(/\s*[-(\[].*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The songs Spotify shows as popular for an artist (its public artist page), else the artist's best search hits. */
async function spPopular(id, name) {
  let list = (await spotifyEmbedItems('artist', id).catch(() => [])).filter((x) => x.title);
  if (list.length < 5) {
    // "top tracks" is gone for apps like this one, and search gives 10 hits a page
    const pages = await Promise.all([0, 10].map((off) => spotify.api(`/search?type=track&limit=10&offset=${off}&market=from_token&q=${encodeURIComponent(`artist:"${name}"`)}`).catch(() => null)));
    const hits = pages.flatMap((j) => j?.tracks?.items || []).filter((x) => (x.artists || []).some((a) => a.id === id));
    list = [...list, ...hits.map((x) => spotify.item(x)).filter(Boolean)];
  }
  const seen = new Set();
  return list.filter((x) => {
    const k = sameSong(x.title);
    return !seen.has(x.ext_id) && !seen.has(k) && seen.add(x.ext_id) && seen.add(k);
  });
}
const spArtistCache = new Map();
/** An artist page like on Spotify: popular songs, albums, singles and EPs, compilations, appears on, similar artists. */
export function spotifyArtist(id) {
  if (!spArtistCache.has(id)) {
    const p = loadSpotifyArtist(id);
    spArtistCache.set(id, p);
    p.catch(() => spArtistCache.delete(id));
    if (spArtistCache.size > 30) spArtistCache.delete(spArtistCache.keys().next().value);
  }
  return spArtistCache.get(id);
}
async function loadSpotifyArtist(id) {
  const a = await spotify.api(`/artists/${id}`);
  const [tracks, albums, singles, comps, appears, rel] = await Promise.all([
    spPopular(id, a.name),
    spReleases(id, 'album', 20),
    spReleases(id, 'single', 30),
    spReleases(id, 'compilation', 5),
    spReleases(id, 'appears_on', 5),
    // similar artists come from the open catalog; the page does not wait long for them
    Promise.race([get('/api/catalog/related?name=' + encodeURIComponent(a.name)).catch(() => null), new Promise((r) => setTimeout(() => r(null), 4000))])
  ]);
  // the same record often exists several times (clean and explicit, regions): one of each
  const seen = new Set();
  const uniq = (l) => l.filter((x) => { const k = `${x.kind === 'appears' ? 'a' : ''}|${x.title.toLowerCase()}|${x.year}`; return !seen.has(k) && seen.add(k); });
  const byDate = (x, y) => y.date.localeCompare(x.date);
  return {
    artist: { id: a.id, name: a.name, picture: spImg(a.images), followers: a.followers?.total || 0, fans: rel?.fans || 0, genres: a.genres || [] },
    tracks,
    releases: uniq([...albums, ...singles, ...comps]).sort(byDate),
    appears: uniq(appears).sort(byDate),
    related: rel?.artists || []
  };
}
/** The artist with this name on Spotify: { id, name } or null. */
export async function spotifyFindArtist(name) {
  if (!spotify.connected() || !name) return null;
  const j = await spotify.api(`/search?type=artist&limit=5&q=${encodeURIComponent(name)}`);
  const list = (j.artists?.items || []).filter(Boolean);
  const want = name.trim().toLowerCase();
  const hit = list.find((a) => a.name.toLowerCase() === want) || list[0];
  return hit ? { id: hit.id, name: hit.name } : null;
}
export async function spotifyAlbum(id) {
  const a = await spotify.api(`/albums/${id}`);
  const items = (await spotify.all(`/albums/${id}/tracks?limit=50`)).map((x) => spotify.item(x, a)).filter(Boolean);
  return { name: a.name, artist: (a.artists || []).map((x) => x.name).join(', '), artistId: a.artists?.[0]?.id || '', cover: spImg(a.images), year: (a.release_date || '').slice(0, 4), label: a.label || '', items };
}
/** YouTube videos without a key (the server asks YouTube's own search). */
/** Songs on YouTube Music (the plain audio tracks with album covers, no videos) */
export async function searchYouTubeMusic(q) {
  const l = await get('/api/ytmsearch?q=' + encodeURIComponent(q));
  return l.map((v) => extTrack({ source: 'ytmusic', ext_id: v.id, title: v.title, artist: v.artist, album: v.album || '', duration: v.duration || 0, cover: v.cover, url: `https://music.youtube.com/watch?v=${v.id}` }));
}
export async function searchYouTubeFree(q, source = 'ytmusic') {
  const l = await get('/api/ytsearch?q=' + encodeURIComponent(q));
  return l.map((v) => {
    const { artist, title } = splitYouTube(v.title, v.channel);
    return extTrack({ source, ext_id: v.id, title, artist, album: '', duration: v.duration || 0, cover: v.cover, url: `https://www.youtube.com/watch?v=${v.id}` });
  });
}
export async function searchSpotify(q) {
  if (!spotify.connected()) return [];
  const j = await spotify.api(`/search?type=track&limit=10&market=from_token&q=${encodeURIComponent(q)}`);
  return (j.tracks?.items || []).map((t) => spotify.item(t)).filter(Boolean).map(extTrack);
}
