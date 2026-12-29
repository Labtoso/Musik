// Spicetify in the Green theme: the window.Spicetify API of the original, built on Streyn's player, library and pages,
// so extensions, custom apps, snippets and themes written for Spicetify run here as they are.
// What the original reaches through the servers of the catalog (GraphQL, the web API, Cosmos endpoints) has no
// counterpart here: those calls are refused with a clear error, everything else maps onto Streyn.
import { icon } from './icons.js';

let B = null; // the bridge into app.js (player, likes, pages, menus, toasts)
const log = (...a) => console.info('[Spicetify]', ...a);
const NA = (what) => {
  const e = new Error(`Spicetify in Streyn: ${what} is not available`);
  e.name = 'NotAvailable';
  return e;
};
const refuse = (what) => {
  const p = Promise.reject(NA(what));
  p.catch(() => {});
  return p;
};
const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const brandless = (s) => String(s ?? '').replace(/\bspotify\b/gi, 'Streyn');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- files of installed extensions and apps: IndexedDB (also works on plain http addresses, unlike the Cache API) ----------
let dbP = null;
function db() {
  return (dbP ||= new Promise((res, rej) => {
    const r = indexedDB.open('streyn-spice', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
export async function fileGet(key) {
  const d = await db();
  return new Promise((res) => {
    const q = d.transaction('files').objectStore('files').get(key);
    q.onsuccess = () => res(q.result ?? null);
    q.onerror = () => res(null);
  });
}
export async function fileSet(key, val) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction('files', 'readwrite');
    if (val == null) tx.objectStore('files').delete(key);
    else tx.objectStore('files').put(val, key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

// ---------- small helpers ----------
class Emitter {
  constructor() { this._l = new Map(); }
  addListener(type, cb) { if (typeof cb !== 'function') return this; (this._l.get(type) || this._l.set(type, new Set()).get(type)).add(cb); return this; }
  removeListener(type, cb) { this._l.get(type)?.delete(cb); return this; }
  on(type, cb) { return this.addListener(type, cb); }
  off(type, cb) { return this.removeListener(type, cb); }
  emit(type, data) { for (const cb of [...(this._l.get(type) || [])]) { try { cb({ type, data }); } catch (e) { console.error(e); } } }
  emitSync(type, data) { this.emit(type, data); }
  subscribe(type, cb) { this.addListener(type, cb); return () => this.removeListener(type, cb); }
}
const safe = (fn, ...a) => { try { return fn?.(...a); } catch (e) { console.error('[Spicetify] extension error', e); } };

// ---------- URI: the identifiers extensions pass around (spotify:track:…) ----------
const TYPES = { AD: 'ad', ALBUM: 'album', GENRE: 'genre', QUEUE: 'queue', APPLICATION: 'application', ARTIST: 'artist', ARTIST_TOPLIST: 'artist-toplist', ARTIST_CONCERTS: 'artist-concerts', AUDIO_FILE: 'audiofile', COLLECTION: 'collection', COLLECTION_ALBUM: 'collection-album', COLLECTION_ARTIST: 'collection-artist', COLLECTION_MISSING_ALBUM: 'collection-missing-album', COLLECTION_TRACK_LIST: 'collectiontracklist', CONCERT: 'concert', CONTEXT_GROUP: 'context-group', DAILY_MIX: 'dailymix', EMPTY: 'empty', EPISODE: 'episode', FACEBOOK: 'facebook', FOLDER: 'folder', FOLLOWERS: 'followers', FOLLOWING: 'following', IMAGE: 'image', INBOX: 'inbox', INTERRUPTION: 'interruption', LIBRARY: 'library', LIVE: 'live', ROOM: 'room', EXPRESSION: 'expression', LOCAL: 'local', LOCAL_TRACK: 'local', LOCAL_ALBUM: 'local-album', LOCAL_ARTIST: 'local-artist', MERCH: 'merch', MOSAIC: 'mosaic', PLAYLIST: 'playlist', PLAYLIST_V2: 'playlist-v2', PRERELEASE: 'prerelease', PROFILE: 'profile', PUBLISHED_ROOTLIST: 'published-rootlist', RADIO: 'radio', ROOTLIST: 'rootlist', SEARCH: 'search', SHOW: 'show', SOCIAL_SESSION: 'socialsession', SPECIAL: 'special', STARRED: 'starred', STATION: 'station', TEMP_PLAYLIST: 'temp-playlist', TOPLIST: 'toplist', TRACK: 'track', TRACKSET: 'trackset', USER_TOPLIST: 'user-toplist', USER_TOP_TRACKS: 'user-top-tracks', UNKNOWN: 'unknown', MEDIA: 'media', QUESTION: 'question', POLL: 'poll' };
const B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
class URI {
  constructor(type, props = {}) {
    this.type = type;
    Object.assign(this, props);
    this.hasBase62Id = typeof this.id === 'string' && /^[0-9a-zA-Z]{22}$/.test(this.id);
  }
  static Type = TYPES;
  static from(v) {
    if (v instanceof URI) return v;
    if (typeof v === 'object' && v && v.type) return new URI(v.type, v);
    try { return URI.fromString(String(v)); } catch { return null; }
  }
  static fromString(s) {
    s = String(s || '').trim();
    const web = /^https?:\/\/(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?([^?#]+)/i.exec(s);
    const parts = (web ? web[1].split('/') : s.replace(/^spotify:/i, '').split(':')).filter((x) => x !== '');
    if (!web && !/^spotify:/i.test(s)) throw new TypeError('Invalid URI: ' + s);
    const dec = (x) => decodeURIComponent(String(x || '').replace(/\+/g, ' '));
    const [a, b, c, d] = parts;
    if (a === 'local') return new URI(TYPES.LOCAL, { artist: dec(b), album: dec(c), track: dec(d), duration: Number(parts[4]) || 0 });
    if (a === 'user' && c === 'playlist') return new URI(TYPES.PLAYLIST, { username: dec(b), id: d });
    if (a === 'user' && c === 'collection') return new URI(TYPES.COLLECTION, { username: dec(b), category: d });
    if (a === 'user' && !c) return new URI(TYPES.PROFILE, { username: dec(b) });
    if (a === 'playlist') return new URI(TYPES.PLAYLIST_V2, { id: b });
    if (a === 'collection') return new URI(b === 'tracks' ? TYPES.COLLECTION : TYPES.COLLECTION, { category: b });
    if (a === 'app') return new URI(TYPES.APPLICATION, { id: b, args: parts.slice(2) });
    if (a === 'search') return new URI(TYPES.SEARCH, { query: dec(parts.slice(1).join(':')) });
    if (a === 'artist' && c === 'top') return new URI(TYPES.ARTIST_TOPLIST, { id: b });
    const known = Object.values(TYPES).includes(a);
    return new URI(known ? a : TYPES.UNKNOWN, { id: b, ...(known ? {} : { raw: s }) });
  }
  static isSameIdentity(x, y) { const a = URI.from(x), b = URI.from(y); return !!a && !!b && a.toString() === b.toString(); }
  static idToHex(id) { let n = 0n; for (const ch of String(id)) n = n * 62n + BigInt(B62.indexOf(ch)); return n.toString(16).padStart(32, '0'); }
  static hexToId(hex) { let n = BigInt('0x' + hex), s = ''; while (n > 0n) { s = B62[Number(n % 62n)] + s; n /= 62n; } return s.padStart(22, '0'); }
  static urlEncode(s) { return encodeURIComponent(s).replace(/%20/g, '+'); }
  static urlDecode(s) { return decodeURIComponent(String(s).replace(/\+/g, ' ')); }
  static albumURI(id) { return new URI(TYPES.ALBUM, { id }); }
  static artistURI(id) { return new URI(TYPES.ARTIST, { id }); }
  static trackURI(id) { return new URI(TYPES.TRACK, { id }); }
  static playlistV2URI(id) { return new URI(TYPES.PLAYLIST_V2, { id }); }
  static episodeURI(id) { return new URI(TYPES.EPISODE, { id }); }
  static showURI(id) { return new URI(TYPES.SHOW, { id }); }
  static localURI(artist, album, track, duration) { return new URI(TYPES.LOCAL, { artist, album, track, duration }); }
  static searchURI(query) { return new URI(TYPES.SEARCH, { query }); }
  static isPlaylistV1OrV2(u) { const x = URI.from(u); return !!x && (x.type === TYPES.PLAYLIST || x.type === TYPES.PLAYLIST_V2); }
  static isLocalTrack(u) { return URI.from(u)?.type === TYPES.LOCAL; }
  toString() { return this.toURI(); }
  toURI() {
    const e = URI.urlEncode;
    switch (this.type) {
      case TYPES.LOCAL: return `spotify:local:${e(this.artist || '')}:${e(this.album || '')}:${e(this.track || '')}:${this.duration || 0}`;
      case TYPES.PLAYLIST: return `spotify:user:${e(this.username || '')}:playlist:${this.id}`;
      case TYPES.PLAYLIST_V2: return `spotify:playlist:${this.id}`;
      case TYPES.COLLECTION: return this.username ? `spotify:user:${e(this.username)}:collection${this.category ? ':' + this.category : ''}` : `spotify:collection${this.category ? ':' + this.category : ''}`;
      case TYPES.PROFILE: return `spotify:user:${e(this.username || '')}`;
      case TYPES.SEARCH: return `spotify:search:${e(this.query || '')}`;
      case TYPES.ARTIST_TOPLIST: return `spotify:artist:${this.id}:top:tracks`;
      case TYPES.UNKNOWN: return this.raw || 'spotify:unknown';
      default: return `spotify:${this.type}:${this.id ?? ''}`;
    }
  }
  toURLPath(lead = true) {
    const p = this.toURI().replace(/^spotify:/, '').replace('playlist-v2', 'playlist').split(':').join('/');
    return (lead ? '/' : '') + p;
  }
  getPath() { return this.toURLPath(true); }
  toURL() { return 'https://open.spotify.com' + this.toURLPath(true); }
  toOpenURL() { return this.toURL(); }
  toPlayURL() { return this.toURL(); }
  toSecureURL() { return this.toURL(); }
  toSecureOpenURL() { return this.toURL(); }
  toSecurePlayURL() { return this.toURL(); }
  toId() { return this.id; }
  getBase62Id() { return this.id; }
}
// URI.isTrack, URI.isAlbum … for every type, like the original
for (const [k, v] of Object.entries(TYPES)) {
  const name = 'is' + k.toLowerCase().replace(/(^|_)([a-z0-9])/g, (_, __, c) => c.toUpperCase());
  if (!URI[name]) URI[name] = (u) => URI.from(u)?.type === v;
}

// ---------- songs as the original describes them ----------
const seen = new Map(); // uri -> Streyn song, so a uri handed back by an extension finds its song again
function remember(uri, tr) {
  if (!uri || !tr) return;
  seen.delete(uri);
  seen.set(uri, tr);
  if (seen.size > 5000) seen.delete(seen.keys().next().value);
}
export function uriOf(tr) {
  if (!tr) return '';
  const e = tr.ext;
  let uri;
  if (e?.source === 'spotify' && e.id) uri = (tr.episode || tr.kind === 'episode' ? 'spotify:episode:' : 'spotify:track:') + e.id;
  else uri = new URI(TYPES.LOCAL, { artist: tr.artist || '', album: tr.album || '', track: tr.title || '', duration: Math.round(tr.duration || 0) }).toURI();
  remember(uri, tr);
  return uri;
}
const plUri = (id) => `spotify:playlist:streyn-${id}`;
function artistsOf(tr) {
  const list = tr.artists?.length ? tr.artists : String(tr.artist || '').split(/\s*,\s*/);
  return list.map((a) => (typeof a === 'string' ? { name: a } : a)).filter((a) => a?.name).map((a) => ({ type: 'artist', name: a.name, uri: a.id ? 'spotify:artist:' + a.id : '' }));
}
function images(url) {
  return url ? [{ url, label: 'standard' }, { url, label: 'small' }, { url, label: 'large' }, { url, label: 'xlarge' }] : [];
}
function trackObj(tr, provider = 'context') {
  const uri = uriOf(tr);
  const img = B.cover(tr) || '';
  const artists = artistsOf(tr);
  const ms = Math.round((tr.duration || 0) * 1000);
  const albumUri = tr.album_id ? 'spotify:album:' + tr.album_id : '';
  const liked = B.isLiked(tr);
  return {
    type: tr.episode ? 'episode' : 'track', uri, uid: 'streyn-' + tr.id, name: tr.title || '', mediaType: 'audio', provider,
    duration: { milliseconds: ms }, isLocal: uri.startsWith('spotify:local:'), isExplicit: !!tr.explicit, is19PlusOnly: false,
    album: { type: 'album', name: tr.album || '', uri: albumUri, images: images(img) }, artists, images: images(img),
    metadata: {
      title: tr.title || '', artist_name: artists[0]?.name || '', artist_uri: artists[0]?.uri || '', album_title: tr.album || '', album_uri: albumUri,
      album_artist_name: tr.album_artist || artists[0]?.name || '', image_url: img, image_small_url: img, image_large_url: img, image_xlarge_url: img,
      duration: String(ms), is_local: String(uri.startsWith('spotify:local:')), is_explicit: String(!!tr.explicit), 'collection.in_collection': String(liked),
      'collection.can_add': 'true', entity_uri: uri, context_uri: '', iteration: '0', track_player: 'audio', title_streyn: tr.title || '',
      ...Object.fromEntries(artists.slice(1).map((a, i) => [[`artist_name:${i + 1}`, a.name], [`artist_uri:${i + 1}`, a.uri]]).flat())
    }
  };
}
async function trackOf(uri) {
  uri = String(uri?.uri || uri || '');
  if (seen.has(uri)) return seen.get(uri);
  const u = URI.from(uri);
  if (u?.type === TYPES.TRACK && u.id) return B.spotifyTrack(u.id);
  return null;
}

// ---------- the player ----------
const listeners = {};
let data = null;
let lastUri = '', lastPaused = true, progT = 0, appPath = '';
function stateObj() {
  const p = B.player, cur = p.current;
  if (!cur) return null;
  const q = p.queue || [], i = p.index;
  const ms = (s) => Math.round((s || 0) * 1000);
  return {
    item: trackObj(cur), context: { uri: B.contextUri() || '', url: '', metadata: {} }, index: { pageIndex: 0, itemIndex: i }, shuffle: !!p.shuffled, smartShuffle: false,
    repeat: p.repeat === 'one' ? 2 : p.repeat === 'all' ? 1 : 0, isPaused: !p.playing, isBuffering: !!p.buffering, hasContext: true,
    duration: ms(p.duration || cur.duration), position: ms(p.position), positionAsOfTimestamp: ms(p.position), timestamp: Date.now(),
    playbackId: 'streyn-' + cur.id, sessionId: 'streyn', speed: p.speed || 1, volume: p.volume ?? 1, format: {}, signals: [], pageMetadata: {},
    restrictions: { canPause: true, canResume: true, canSeek: true, canSkipNext: true, canSkipPrevious: true, canToggleRepeatContext: true, canToggleRepeatTrack: true, canToggleShuffle: true },
    nextItems: q.slice(i + 1, i + 51).map((x) => trackObj(x)), previousItems: q.slice(Math.max(0, i - 20), Math.max(0, i)).map((x) => trackObj(x)), playbackQuality: {}
  };
}
function fire(type, payload) {
  if (!active()) return;
  const ev = new Event(type);
  ev.data = payload;
  for (const cb of [...(listeners[type] || [])]) safe(cb, ev);
}
/** The state with the clock fields of this moment (extensions read it every frame to follow the song). */
function liveState() {
  const base = data || stateObj();
  if (!base) return {};
  const p = B.player, pos = Math.round((p.position || 0) * 1000);
  // a fresh object each time: extensions compare an earlier state with a later one
  const out = { ...base, isPaused: !p.playing, isBuffering: !!p.buffering, position: pos, positionAsOfTimestamp: pos, timestamp: Date.now(), speed: p.speed || 1 };
  Object.defineProperty(out, 'track', { value: out.item, enumerable: false, configurable: true });
  return out;
}
let syncT = 0;
function sync() {
  if (!active()) return;
  data = stateObj();
  // older extensions read data.track (the name before item)
  if (data) Object.defineProperty(data, 'track', { value: data.item, enumerable: false, configurable: true });
  Player.data = data;
  PlayerAPI._events.emit('update', data);
  const uri = data?.item?.uri || '';
  if (uri !== lastUri) { lastUri = uri; fire('songchange', data); }
  const paused = data ? data.isPaused : true;
  if (paused !== lastPaused) { lastPaused = paused; fire('onplaypause', data); }
  Queue.track = data ? { contextTrack: data.item, provider: 'context' } : null;
  Queue.nextTracks = (data?.nextItems || []).map((x) => ({ contextTrack: x, provider: x.provider, removed: [], blocked: [] }));
  Queue.prevTracks = (data?.previousItems || []).map((x) => ({ contextTrack: x, provider: x.provider, removed: [], blocked: [] }));
  Queue.queueRevision = String(Date.now());
}
const syncSoon = () => { clearTimeout(syncT); syncT = setTimeout(sync, 0); };
const repeatOf = () => ({ off: 0, all: 1, one: 2 })[B.player.repeat] ?? 0;
async function playUri(uri, context = {}, opts = {}) {
  uri = String(uri?.uri || uri || '');
  const tr = seen.get(uri);
  if (tr) return void B.player.playList([tr], 0);
  return B.playUri(uri, { context, skipTo: opts?.skipTo });
}
async function addToQueue(list) {
  const tracks = (await Promise.all((Array.isArray(list) ? list : [list]).map((x) => trackOf(x)))).filter(Boolean);
  if (tracks.length) B.player.add(tracks, false);
}
async function removeFromQueue(list) {
  const uris = new Set((Array.isArray(list) ? list : [list]).map((x) => String(x?.uri || x)));
  const p = B.player;
  for (let i = p.queue.length - 1; i > p.index; i--) if (uris.has(uriOf(p.queue[i]))) p.removeAt(i);
}
const Player = {
  data: null,
  eventListeners: listeners,
  addEventListener(type, cb) { if (typeof cb === 'function') (listeners[type] ||= []).push(cb); },
  removeEventListener(type, cb) { const l = listeners[type]; if (l) listeners[type] = l.filter((x) => x !== cb); },
  dispatchEvent(ev) { for (const cb of [...(listeners[ev?.type] || [])]) safe(cb, ev); },
  play: () => B.player.play(), pause: () => B.player.pause(), togglePlay: () => B.player.toggle(), isPlaying: () => !!B.player.playing,
  next: () => B.player.next(), back: () => B.player.prev(),
  seek(pos) { const d = B.player.duration || 0; const sec = pos <= 1 && pos >= 0 && !Number.isInteger(pos) ? pos * d : pos / 1000; B.player.seek(Math.max(0, Math.min(d || sec, sec))); },
  getProgress: () => Math.round((B.player.position || 0) * 1000),
  getProgressPercent: () => (B.player.duration ? (B.player.position || 0) / B.player.duration : 0),
  getDuration: () => Math.round((B.player.duration || B.player.current?.duration || 0) * 1000),
  getVolume: () => B.player.volume ?? 1, setVolume: (v) => B.setVolume(Math.max(0, Math.min(1, Number(v) || 0))),
  increaseVolume() { Player.setVolume((B.player.volume ?? 1) + 0.1); }, decreaseVolume() { Player.setVolume((B.player.volume ?? 1) - 0.1); },
  getMute: () => (B.player.volume ?? 1) === 0, setMute(m) { if (!!m !== Player.getMute()) B.mute(); }, toggleMute: () => B.mute(),
  getRepeat: repeatOf,
  setRepeat(mode) { mode = Number(mode) || 0; for (let i = 0; i < 3 && repeatOf() !== mode; i++) B.player.cycleRepeat(); },
  toggleRepeat: () => B.player.cycleRepeat(),
  getShuffle: () => !!B.player.shuffled, setShuffle(s) { if (!!s !== !!B.player.shuffled) B.player.toggleShuffle(); }, toggleShuffle: () => B.player.toggleShuffle(),
  getHeart: () => B.isLiked(B.player.current), toggleHeart: () => B.player.current && B.toggleLike(B.player.current),
  skipBack: (ms = 15000) => B.player.skipBy(-(ms / 1000)), skipForward: (ms = 15000) => B.player.skipBy(ms / 1000),
  formatTime(ms) { const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; },
  playUri,
  origin: null
};
const Queue = { track: null, nextTracks: [], prevTracks: [], queueRevision: '0', nextUp: [] };

// ---------- Platform: the services the original's pages use, here those Streyn has ----------
const listeners2 = new Set();
function hashToPath(h = location.hash) {
  const [name, q = ''] = String(h || '').replace(/^#\/?/, '').split('?');
  const [n, id] = name.split('/');
  const p = new URLSearchParams(q);
  switch (n) {
    case '': case 'home': return '/';
    case 'spalbum': return '/album/' + (p.get('id') || '');
    case 'spartist': return '/artist/' + (p.get('id') || '');
    case 'spplaylist': return '/playlist/' + (p.get('id') || '');
    case 'spshow': return '/show/' + (p.get('id') || '');
    case 'playlist': return '/playlist/streyn-' + (id || '');
    case 'likes': return '/collection/tracks';
    case 'library': return '/collection';
    case 'search': return '/search' + (p.get('q') ? '/' + encodeURIComponent(p.get('q')) : '');
    case 'queue': return '/queue';
    case 'lyrics': return '/lyrics';
    case 'spice': return '/' + (id || '');
    default: return '/streyn/' + name + (q ? '?' + q : '');
  }
}
function pathToHash(path) {
  const s = String(path || '/');
  if (s.startsWith('#')) return s;
  if (s.startsWith('/streyn/')) return '#/' + s.slice(8);
  if (/^spotify:/.test(s)) return pathToHash(URI.from(s)?.toURLPath() || '/');
  const [pth, query = ''] = s.split('?');
  const parts = pth.split('/').filter(Boolean);
  const [a, b] = parts;
  const enc = encodeURIComponent;
  if (!a) return '#/home';
  if (a === 'album' && b) return '#/spalbum?id=' + enc(b);
  if (a === 'artist' && b) return '#/spartist?id=' + enc(b);
  if (a === 'playlist' && b) return b.startsWith('streyn-') ? '#/playlist/' + enc(b.slice(7)) : '#/spplaylist?id=' + enc(b);
  if (a === 'show' && b) return '#/spshow?id=' + enc(b);
  if (a === 'collection') return b === 'tracks' ? '#/likes' : '#/library';
  if (a === 'search') return '#/search' + (b ? '?q=' + enc(decodeURIComponent(b)) : '');
  if (a === 'queue') return '#/queue';
  if (a === 'lyrics') return '#/lyrics';
  if (a === 'track' && b) { trackOf('spotify:track:' + b).then((tr) => tr && B.player.playList([tr], 0)); return null; }
  if (a === 'marketplace' || apps.has(a)) return '#/spice/' + enc(a) + (parts.length > 1 || query ? '?p=' + enc(parts.slice(1).join('/') + (query ? '?' + query : '')) : '');
  return '#/home';
}
function locNow() {
  const path = hashToPath();
  const l = { pathname: path.split('?')[0], search: path.includes('?') ? '?' + path.split('?')[1] : '', hash: '', state: history.state?.spice || null, key: String(history.length) };
  l.location = l; // history 4 hands the location over, history 5 an object holding it: both read the same
  return l;
}
// a page change an extension asks for keeps its own panels open
let extNavUntil = 0;
function noteExtNav() { if (fromExt()) extNavUntil = Date.now() + 1000; }
const History = {
  get location() { return locNow(); },
  get length() { return history.length; },
  get action() { return 'PUSH'; },
  entries: [],
  push(to, state) { noteExtNav(); const path = typeof to === 'string' ? to : (to?.pathname || '/') + (to?.search || ''); const h = pathToHash(path); if (h) B.go(h); void state; },
  replace(to) { noteExtNav(); const path = typeof to === 'string' ? to : (to?.pathname || '/') + (to?.search || ''); const h = pathToHash(path); if (h) location.replace(h); },
  goBack: () => history.back(), back: () => history.back(), goForward: () => history.forward(), forward: () => history.forward(), go: (n) => history.go(n),
  canGo: () => true,
  listen(cb) { if (typeof cb !== 'function') return () => {}; listeners2.add(cb); return () => listeners2.delete(cb); },
  block: () => () => {},
  createHref: (l) => pathToHash(typeof l === 'string' ? l : l?.pathname || '/') || '#/home'
};
function routeChanged() {
  const l = locNow();
  // what covered the page before the change goes; panels extensions open for the new page stay
  const was = active() && Date.now() > extNavUntil ? coverers() : [];
  if (active()) for (const cb of [...listeners2]) safe(cb, l, 'PUSH');
  if (was.length) setTimeout(() => closeOverlays(false, was), 60);
  if (l.pathname !== appPath) { appPath = l.pathname; fire('appchange', { path: l.pathname, container: document.getElementById('view'), isEmbeddedApp: false }); }
}
const PlayerAPI = {
  _events: new Emitter(),
  get _state() { return liveState(); },
  getState: () => liveState(),
  play: (ctx, origins, opts) => playUri(ctx?.uri || ctx, ctx, opts),
  pause: async () => B.player.pause(), resume: async () => B.player.play(),
  skipToNext: async () => B.player.next(), skipToPrevious: async () => B.player.prev(),
  seekTo: async (ms) => B.player.seek((Number(ms) || 0) / 1000), seekBy: async (ms) => B.player.skipBy((Number(ms) || 0) / 1000),
  seekForward: async (ms = 15000) => B.player.skipBy(ms / 1000), seekBackward: async (ms = 15000) => B.player.skipBy(-ms / 1000),
  setShuffle: async (s) => Player.setShuffle(s), setRepeat: async (r) => Player.setRepeat(r), setSpeed: async (r) => B.player.setSpeed?.(r),
  addToQueue, removeFromQueue, clearQueue: async () => B.player.clearUpcoming(),
  getQueue: async () => ({ current: data?.item || null, nextUp: data?.nextItems || [], queued: [], prevTracks: data?.previousItems || [] }),
  getCapabilities: () => ({ canPlayMultipleContextPages: true, maxCrossfadeDuration: 12000 }),
  getVolume: async () => B.player.volume ?? 1,
  setVolume: async (v) => Player.setVolume(v),
  refreshCurrentContext: async () => {},
  updateContext: async () => {}
};
PlayerAPI._queue = { get _queueState() { return { current: data?.item || null, nextUp: data?.nextItems || [], queued: [] }; }, addToQueue, removeFromQueue, getQueue: PlayerAPI.getQueue, clearQueue: PlayerAPI.clearQueue };
Player.origin = { get _state() { return data; }, _events: PlayerAPI._events, _queue: PlayerAPI._queue, seekTo: PlayerAPI.seekTo, getState: PlayerAPI.getState, play: PlayerAPI.play };

async function likedList() { return (await B.likes().catch(() => [])) || []; }
const LibraryAPI = {
  _events: new Emitter(),
  async contains(...uris) {
    uris = uris.flat();
    const liked = await likedList();
    const set = new Set(liked.map((x) => uriOf(x)));
    return uris.map((u) => set.has(String(u)) || (seen.has(String(u)) && B.isLiked(seen.get(String(u)))));
  },
  async add({ uris = [] } = {}) { for (const u of [].concat(uris)) { const tr = await trackOf(u); if (tr && !B.isLiked(tr)) await B.toggleLike(tr); } LibraryAPI._events.emit('update', { uris }); },
  async remove({ uris = [] } = {}) { for (const u of [].concat(uris)) { const tr = await trackOf(u); if (tr && B.isLiked(tr)) await B.toggleLike(tr); } LibraryAPI._events.emit('update', { uris }); },
  async getTracks({ offset = 0, limit = 50 } = {}) { const l = await likedList(); return { items: l.slice(offset, offset + limit).map((x) => ({ ...trackObj(x), addedAt: x.added ? new Date(x.added) : null })), totalLength: l.length, offset, limit }; },
  async getContents() { const pls = await B.playlists().catch(() => []); return { items: pls.map(plItem), totalLength: pls.length, offset: 0, limit: pls.length }; },
  getFilters: async () => [], getSortOrders: async () => []
};
function plItem(p) { return { type: 'playlist', uri: plUri(p.id), name: p.name || '', images: images(p.cover || ''), owner: { name: B.user()?.name || '' }, canAdd: p.canEdit !== false, isOwnedBySelf: p.canEdit !== false, totalLength: p.count || 0 }; }
function plIdOf(uri) { const id = URI.from(uri)?.id || ''; return /^streyn-\d+$/.test(id) ? id.slice(7) : null; }
const PlaylistAPI = {
  _events: new Emitter(),
  async getPlaylist(uri, opts = {}) {
    const id = plIdOf(uri);
    if (!id) return refuse('PlaylistAPI.getPlaylist for playlists of the catalog');
    const [meta, tracks] = await Promise.all([B.playlists().then((l) => l.find((p) => String(p.id) === id)), B.playlistTracks(id)]);
    const off = opts.offset || 0, lim = opts.limit ?? tracks.length;
    return { metadata: { ...(meta ? plItem(meta) : { uri, name: '' }), description: meta?.description || '', totalLength: tracks.length }, contents: { items: tracks.slice(off, off + lim).map((x) => trackObj(x)), totalLength: tracks.length, offset: off, limit: lim } };
  },
  async getContents(uri, opts) { return (await PlaylistAPI.getPlaylist(uri, opts)).contents; },
  async getMetadata(uri) { return (await PlaylistAPI.getPlaylist(uri, { limit: 0 })).metadata; },
  async add(uri, uris = []) {
    const id = plIdOf(uri);
    if (!id) return refuse('PlaylistAPI.add for playlists of the catalog');
    const tracks = (await Promise.all([].concat(uris).map(trackOf))).filter(Boolean);
    await B.addToPlaylist(id, tracks);
    PlaylistAPI._events.emit('update', { uri });
  },
  remove: () => refuse('PlaylistAPI.remove'), move: () => refuse('PlaylistAPI.move')
};
const RootlistAPI = {
  _events: new Emitter(),
  async getContents() { const pls = await B.playlists().catch(() => []); return { items: pls.map(plItem), totalLength: pls.length, offset: 0, limit: pls.length, type: 'folder', name: '' }; },
  add: () => refuse('RootlistAPI.add'), remove: () => refuse('RootlistAPI.remove'), createFolder: () => refuse('RootlistAPI.createFolder')
};
const UserAPI = { getUser: async () => { const u = B.user() || {}; const name = u.name || 'streyn'; return { type: 'user', username: name, displayName: name, uri: 'spotify:user:' + encodeURIComponent(name), images: [] }; }, _product_state_service: { getValues: async () => ({ type: 'premium', catalogue: 'premium', ads: '0' }), putOverridesValues: async () => {}, putValues: async () => {}, delOverridesValues: async () => {}, subValues: () => ({ cancel() {} }) } };
const LocalStorageAPI = {
  namespace: 'streyn',
  items: new Proxy({}, { get: (_, k) => { try { return JSON.parse(localStorage.getItem('streyn:' + String(k))); } catch { return undefined; } } }),
  getItem(k) { try { return JSON.parse(localStorage.getItem('streyn:' + k)); } catch { return null; } },
  setItem(k, v) { try { localStorage.setItem('streyn:' + k, JSON.stringify(v)); } catch {} },
  clearItem(k) { localStorage.removeItem('streyn:' + k); },
  toggleItem(k) { LocalStorageAPI.setItem(k, !LocalStorageAPI.getItem(k)); }
};
const ClipboardAPI = { copy: async (s) => { try { await navigator.clipboard.writeText(typeof s === 'string' ? s : JSON.stringify(s)); } catch { const ta = Object.assign(document.createElement('textarea'), { value: String(s) }); document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); } }, paste: async () => navigator.clipboard.readText() };
const PlaybackAPI = { _events: new Emitter(), getVolume: async () => B.player.volume ?? 1, setVolume: async (v) => Player.setVolume(v), lowerVolume: async () => Player.decreaseVolume(), raiseVolume: async () => Player.increaseVolume() };
const osName = /Mac/.test(navigator.platform) ? 'osx' : /Win/.test(navigator.platform) ? 'windows' : 'linux';
/** An object whose every method resolves and does nothing (ad managers, product-state overrides …). */
const AD_KEYS = ['audio', 'billboard', 'leaderboard', 'sponsoredPlaylist', 'inStreamApi', 'vto', 'embeddedAd', 'hpto'];
function quiet(name = '', keys = null) {
  const kids = new Map();
  const kid = (k) => (kids.has(k) ? kids.get(k) : kids.set(k, quiet(String(k))).get(k));
  const target = () => {}; // an arrow: no own keys the proxy has to keep listing
  return new Proxy(target, {
    get: (f, k) => {
      if (k === 'then' || typeof k === 'symbol') return undefined;
      if (k === 'toString') return () => '';
      // state reads ("is there an ad?") are empty; the same names called as methods still work
      if (/^(inStreamAd|ad|slot|current)$/.test(k)) return undefined;
      return kid(k);
    },
    has: (f, k) => (keys ? keys.includes(k) : true),
    ownKeys: () => [...(keys || [])],
    getOwnPropertyDescriptor: (f, k) => (keys?.includes(k) ? { value: kid(k), enumerable: true, configurable: true, writable: true } : undefined),
    // subscriptions hand back their unsubscribe function, getters a further service, flags "no", the rest resolves
    apply: () => (/^(subscribe|on|add\w*Listener|listen)/.test(name) ? () => {} : /^(get|create)/.test(name) && !/^get\w*(State|Value|Slot)s?$/.test(name) ? quiet(name.replace(/^(get|create)/, '')) : /^(is|has|can)[A-Z]|^(enabled|active)$/.test(name) ? false : Promise.resolve())
  });
}
const PlatformBase = {
  History, PlayerAPI, LibraryAPI, PlaylistAPI, RootlistAPI, UserAPI, LocalStorageAPI, ClipboardAPI, PlaybackAPI,
  Translations: {}, Registry: { resolve: () => null }, RemoteConfiguration: { getValue: () => undefined, values: new Map() },
  PlatformData: { os_name: osName, app_platform: osName === 'osx' ? 'OSX' : osName === 'windows' ? 'Win32' : 'Linux', client_version_triple: '1.2.60', client_version_quadruple: '1.2.60.0', event_sender_context_information: {} },
  Session: { accessToken: '', accessTokenExpirationTimestampMs: 0, get locale() { return B?.lang() || 'en'; } },
  ConnectAPI: { state: { connectionStatus: 'not_connected', devices: [], activeDevice: null }, getDevices: async () => [], events: new Emitter() },
  ProductStateAPI: { productStateApi: UserAPI._product_state_service, ...UserAPI._product_state_service },
  ShuffleAPI: { getShuffle: async () => Player.getShuffle(), setShuffle: async (s) => Player.setShuffle(s) },
  EqualizerAPI: { isSupported: () => false },
  // Streyn plays no ads: every ad manager exists and does nothing
  AdManagers: quiet('AdManagers', AD_KEYS),
  version: '1.2.60.0',
  getAdManagers: () => PlatformBase.AdManagers
};
// every service of the original hands out its event emitter
for (const api of [History, PlayerAPI, LibraryAPI, PlaylistAPI, RootlistAPI, UserAPI, LocalStorageAPI, PlaybackAPI, PlatformBase.ConnectAPI]) {
  if (api && typeof api.getEvents !== 'function') { const ev = api._events instanceof Emitter ? api._events : new Emitter(); if (!api._events) api._events = ev; api.getEvents = () => ev; }
}
// what is not here answers like the original would without a connection: the service exists, its calls fail
const missed = new Set();
function stub(path) {
  const fn = function () {};
  return new Proxy(fn, {
    get(_, k) {
      if (k === 'then' || typeof k === 'symbol') return k === Symbol.toPrimitive ? () => '' : undefined;
      if (k === 'toString' || k === 'toJSON') return () => '';
      if (k === 'length') return 0;
      return stub(path + '.' + String(k));
    },
    apply() {
      if (!missed.has(path)) { missed.add(path); log('not available here:', path); }
      return refuse(path);
    }
  });
}
const Platform = new Proxy(PlatformBase, { get: (o, k) => (k in o || typeof k === 'symbol' ? o[k] : stub('Platform.' + String(k))) });

// ---------- lyrics: the original's lyrics endpoint answered with Streyn's own lyrics (files, LRCLIB) ----------
function trackByIdPart(id) {
  try { id = decodeURIComponent(String(id || '')); } catch { return null; }
  const part = (u) => { try { return decodeURIComponent(u.split(':')[2] || ''); } catch { return ''; } };
  const cur = B.player.current;
  if (cur && part(uriOf(cur)) === id) return cur;
  for (const [u, tr] of [...seen].reverse()) if (part(u) === id || u === id) return tr;
  return null;
}
const LYR_RE = /^https:\/\/spclient\.wg\.spotify\.com\/color-lyrics\/v2\/track\/([^/?#]+)/;
async function colorLyrics(id) {
  const tr = trackByIdPart(id);
  if (!tr || !B.lyrics) return null;
  const r = await B.lyrics(tr).catch(() => null);
  if (!r || !r.lines.some((l) => l.text)) return null;
  const lines = r.lines.map((l, i) => ({ startTimeMs: String(r.synced ? Math.round(l.t * 1000) : 0), words: l.text || '♪', syllables: [], endTimeMs: String(r.synced && r.lines[i + 1] ? Math.round(r.lines[i + 1].t * 1000) : 0) }));
  return {
    lyrics: { syncType: r.synced ? 'LINE_SYNCED' : 'UNSYNCED', lines, provider: 'Streyn', providerLyricsId: String(tr.id ?? ''), providerDisplayName: r.source === 'file' ? B.t('src_files') : 'LRCLIB', syncLyricsUri: '', isDenseTypeface: false, alternatives: [], language: '', isRtlLanguage: false, capStatus: 'NONE', previewLines: lines.slice(0, 5) },
    colors: { background: -15132391, text: -16777216, highlightText: -1 }, hasVocalRemoval: false
  };
}
let fetchPatched = false;
/** Extensions ask the original's servers for lyrics with plain fetch: those few requests are answered here. */
function patchFetch() {
  if (fetchPatched) return;
  fetchPatched = true;
  const orig = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || String(input || '');
    const m = wasActive && LYR_RE.exec(url);
    if (!m) return orig.call(this, input, init);
    return colorLyrics(m[1]).then((body) => (body ? new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }) : new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })));
  };
}

// ---------- Cosmos: the few local endpoints Streyn can answer ----------
async function cosmos(method, url, body, headers) {
  url = String(url || '');
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' && /^sp:\/\/player\/v2\/main/.test(url)) return data || {};
  if (m === 'GET' && /^sp:\/\/oauth\/v2\/token/.test(url)) return { accessToken: '', accessTokenExpirationTimestampMs: 0, isAnonymous: true };
  const ly = m === 'GET' && LYR_RE.exec(url);
  if (ly) { const b = await colorLyrics(ly[1]); if (b) return b; const e = new Error('lyrics not found'); e.status = 404; e.code = 404; throw e; }
  if (m === 'GET' && /^sp:\/\/core-playlist\/v1\/rootlist/.test(url)) { const pls = await B.playlists().catch(() => []); return { rows: pls.map((p) => ({ type: 'playlist', link: plUri(p.id), name: p.name, ownedBySelf: p.canEdit !== false, totalLength: p.count || 0 })), totalLength: pls.length }; }
  const pr = /^sp:\/\/core-playlist\/v1\/playlist\/([^/?]+)\/rows/.exec(url);
  if (m === 'GET' && pr) { const id = plIdOf(decodeURIComponent(pr[1])); if (id) { const l = await B.playlistTracks(id); return { rows: l.map((x) => ({ ...trackObj(x), link: uriOf(x) })) }; } }
  if (m === 'GET' && /^sp:\/\/core-collection\/unstable\/@\/list\/tracks\/all/.test(url)) { const l = await likedList(); return { items: l.map((x) => ({ ...trackObj(x), link: uriOf(x) })) }; }
  if (m === 'POST' && /^sp:\/\/player\/v2\/main\/(skip_next|skip_prev|pause|resume)/.test(url)) { const a = /(skip_next|skip_prev|pause|resume)/.exec(url)[1]; ({ skip_next: Player.next, skip_prev: Player.back, pause: Player.pause, resume: Player.play })[a](); return {}; }
  // any other web address: the original fetches it for the extension (here the site has to allow it, CORS)
  if (/^https:\/\//i.test(url) && !/^https:\/\/([\w-]+\.)*(spotify\.com|spotify\.net|scdn\.co|spotifycdn\.com)(\/|:|$)/i.test(url)) {
    let hd = {};
    try { hd = headers ? Object.fromEntries(new Headers(headers)) : {}; } catch {}
    const init = { method: m, headers: hd };
    if (body != null && m !== 'GET' && m !== 'HEAD') {
      if (typeof body === 'string' || body instanceof Blob || body instanceof FormData || body instanceof URLSearchParams) init.body = body;
      else { init.body = JSON.stringify(body); init.headers['Content-Type'] ||= 'application/json'; }
    }
    const r = await fetch(url, init);
    const txt = await r.text();
    let out = txt;
    try { out = txt ? JSON.parse(txt) : null; } catch {}
    if (!r.ok) { const e = new Error(`${r.status} ${url.split('?')[0]}`); e.status = r.status; e.body = out; throw e; }
    return out;
  }
  throw NA(`CosmosAsync ${m} ${url.split('?')[0]}`);
}
const CosmosAsync = {
  get: (u, b, h) => cosmos('GET', u, b, h), post: (u, b, h) => cosmos('POST', u, b, h), put: (u, b, h) => cosmos('PUT', u, b, h), del: (u, b, h) => cosmos('DELETE', u, b, h),
  patch: (u, b, h) => cosmos('PATCH', u, b, h), head: () => refuse('CosmosAsync.head'),
  request: async (m, u, b, h) => ({ body: await cosmos(m, u, b, h), status: 200, headers: {}, uri: u }), resolve: async (m, u, b, h) => ({ body: await cosmos(m, u, b, h), status: 200, headers: {}, uri: u }),
  sub: () => ({ cancel() {} }), postSub: () => ({ cancel() {} })
};

// ---------- icons: Spicetify's names drawn with Streyn's icons (16 grid, like the original's) ----------
const ICON_MAP = { album: 'album', artist: 'user', block: 'eyeOff', brightness: 'sun', car: 'devices', 'chart-down': 'down', check: 'check', 'check-alt-fill': 'check', 'chromecast-disconnected': 'devices', clock: 'clock', collaborative: 'friends', computer: 'computer', copy: 'link', download: 'download', downloaded: 'download', edit: 'edit', enhance: 'sparkle', 'exclamation-circle': 'alert', 'external-link': 'link', follow: 'userPlus', fullscreen: 'fullscreen', gamepad: 'devices', 'grid-view': 'columns', heart: 'heart', 'heart-active': 'heartFill', laptop: 'computer', library: 'library', 'list-view': 'queue', location: 'pin', locked: 'eyeOff', 'locked-active': 'eyeOff', lyrics: 'lyrics', menu: 'more', minimize: 'minus', minus: 'minus', more: 'more', 'new-spotify-connect': 'devices', offline: 'download', pause: 'pause', phone: 'phone', play: 'play', playlist: 'queue', 'playlist-folder': 'folder', plus2px: 'plus', 'plus-alt': 'plusCircle', podcasts: 'mic', projector: 'viz', queue: 'queue', repeat: 'repeat', 'repeat-once': 'repeatOne', search: 'search', 'search-active': 'search', shuffle: 'shuffle', 'skip-back': 'prev', 'skip-back15': 'back15', 'skip-forward': 'next', 'skip-forward15': 'fwd15', soundbetter: 'sparkle', speaker: 'speaker', spotify: 'note', subtitles: 'lyrics', tablet: 'phone', ticket: 'note', visualizer: 'viz', voice: 'mic', volume: 'volume', 'volume-off': 'mute', 'volume-one-wave': 'volume', 'volume-two-wave': 'volume', watch: 'clock', x: 'close', home: 'home', 'home-active': 'home', gears: 'gear', settings: 'gear', star: 'sparkle', 'star-alt': 'sparkle', share: 'share', sort: 'sort', trash: 'trash', palette: 'palette', refresh: 'refresh', info: 'info', eye: 'eye', radio: 'radio', microphone: 'mic', 'arrow-down': 'down', bolt: 'bolt', upload: 'upload', 'add-to-queue': 'queue', 'skip-forward-15': 'fwd15' };
const inner = (name) => (/>([\s\S]*)<\/svg>$/.exec(icon(name)) || [])[1] || '';
const svg16 = (name) => `<g transform="scale(0.6667)" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner(name)}</g>`;
const SVGIcons = new Proxy({}, {
  get: (_, k) => (typeof k !== 'string' ? undefined : ICON_MAP[k] ? svg16(ICON_MAP[k]) : '<circle cx="8" cy="8" r="3" fill="currentColor"/>'),
  has: () => true,
  ownKeys: () => Object.keys(ICON_MAP),
  getOwnPropertyDescriptor: (_, k) => (ICON_MAP[k] ? { enumerable: true, configurable: true, value: svg16(ICON_MAP[k]) } : undefined)
});
/** An icon argument of an extension: one of Spicetify's names, or its own SVG markup. */
function iconHtml(v, size = 16) {
  if (!v) return '';
  if (typeof v === 'string' && ICON_MAP[v]) return `<svg role="img" height="${size}" width="${size}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${svg16(ICON_MAP[v])}</svg>`;
  if (typeof v === 'string' && /^\s*<svg/i.test(v)) return v;
  if (typeof v === 'string' && /^\s*</.test(v)) return `<svg role="img" height="${size}" width="${size}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${v}</svg>`;
  if (v instanceof Element) return v.outerHTML;
  return '';
}

// ---------- menus: song menus (ContextMenu) and the profile menu (Menu) ----------
const ctxItems = new Set(), profItems = new Set();
class CtxItem {
  constructor(name, onClick, shouldAdd = () => true, icon, trailingIcon, disabled = false) { Object.assign(this, { name, onClick, shouldAdd, icon, trailingIcon, disabled }); }
  static iconList = Object.keys(ICON_MAP);
  register() { ctxItems.add(this); }
  deregister() { ctxItems.delete(this); }
}
class CtxSubMenu {
  constructor(name, items = [], shouldAdd = () => true, disabled = false, icon) { Object.assign(this, { name, items, shouldAdd, disabled, icon }); }
  static iconList = Object.keys(ICON_MAP);
  addItem(i) { this.items.push(i); }
  removeItem(i) { this.items = this.items.filter((x) => x !== i); }
  register() { ctxItems.add(this); }
  deregister() { ctxItems.delete(this); }
}
class MenuItem {
  constructor(name, isEnabled, onClick, icon) { Object.assign(this, { name, onClick, icon }); this.isEnabled = !!isEnabled; }
  setState(s) { this.isEnabled = !!s; }
  register() { profItems.add(this); }
  deregister() { profItems.delete(this); }
}
class MenuSubMenu {
  constructor(name, items = [], icon) { Object.assign(this, { name, items, icon }); }
  addItem(i) { this.items.push(i); }
  removeItem(i) { this.items = this.items.filter((x) => x !== i); }
  register() { profItems.add(this); }
  deregister() { profItems.delete(this); }
}
const textOf = (v) => (typeof v === 'string' ? v : v == null ? '' : window.ReactDOMServer?.renderToStaticMarkup ? window.ReactDOMServer.renderToStaticMarkup(v).replace(/<[^>]*>/g, '') : String(v));
function toItems(list, uris, uids, ctxUri, anchor) {
  const out = [];
  for (const it of list) {
    if (it.disabled) continue;
    let ok = false;
    try { ok = it.shouldAdd ? !!it.shouldAdd(uris, uids, ctxUri) : true; } catch (e) { console.error(e); }
    if (!ok) continue;
    if (it instanceof CtxSubMenu) {
      const subs = () => toItems(it.items, uris, uids, ctxUri, anchor);
      out.push({ label: textOf(it.name), svg: iconHtml(it.icon, 24), run: () => B.menu(anchor, subs()) });
    } else out.push({ label: textOf(it.name), svg: iconHtml(it.icon, 24), run: () => safe(it.onClick, uris, uids, ctxUri) });
  }
  return out;
}
/** Entries extensions added to a song, album or playlist menu, as Streyn menu items. */
export function ctxMenuItems(uris, anchor, ctxUri = '') {
  if (!active() || !ctxItems.size) return [];
  const uids = uris.map((u) => 'streyn-' + u);
  return toItems([...ctxItems], uris, uids, ctxUri, anchor);
}
export function profileMenuItems(anchor) {
  if (!active() || !profItems.size) return [];
  const one = (it) =>
    it instanceof MenuSubMenu
      ? { label: textOf(it.name), svg: iconHtml(it.icon, 24), run: () => B.menu(anchor, it.items.map(one)) }
      : { label: textOf(it.name), svg: it.isEnabled ? iconHtml('check', 24) : iconHtml(it.icon, 24), on: it.isEnabled, run: () => safe(it.onClick, it) };
  return [...profItems].map(one);
}

// ---------- buttons in the top bar and the player bar ----------
const topBtns = new Set(), barBtns = new Set(), widgets = new Set();
function hostTop(right) {
  const tb = document.querySelector('.titlebar');
  if (tb && tb.offsetParent !== null) return document.querySelector(right ? '.tb-right' : '.tb-left');
  return document.querySelector('header.topbar');
}
class TopbarButton {
  constructor(label, icon, onClick, disabled = false, isRight = false) {
    this.element = document.createElement('div');
    this.element.className = 'spicetify-topbar-button spice-x';
    this.button = document.createElement('button');
    this.button.className = 'tb-icon main-topBar-button';
    this.element.appendChild(this.button);
    this.isRight = !!isRight;
    this.label = label;
    this.icon = icon;
    this.onClick = onClick;
    this.disabled = disabled;
    topBtns.add(this);
    placeTop(this);
  }
  get label() { return this._label; }
  set label(v) { this._label = textOf(v); this.button.title = this._label; this.button.setAttribute('aria-label', this._label); }
  get icon() { return this._icon; }
  set icon(v) { this._icon = v; this.button.innerHTML = iconHtml(v); }
  get onClick() { return this._onClick; }
  set onClick(f) { this._onClick = f; this.button.onclick = () => safe(this._onClick, this); }
  get disabled() { return this._disabled; }
  set disabled(b) { this._disabled = !!b; this.button.disabled = !!b; this.button.classList.toggle('disabled', !!b); }
  // the original's buttons carry a Tippy instance; here the tooltip is the button's own title
  get tippy() { const me = this; return (this._tip ||= { props: {}, setProps(p) { Object.assign(this.props, p); if (p && p.content != null) me.label = p.content; }, setContent(c) { me.label = c; }, show() {}, hide() {}, enable() {}, disable() {}, destroy() {}, reference: this.button, popper: null }); }
  register() { topBtns.add(this); placeTop(this); }
  deregister() { topBtns.delete(this); this.element.remove(); }
}
function placeTop(b) {
  const host = hostTop(b.isRight);
  if (!host) return;
  if (host.matches('.tb-right')) host.prepend(b.element);
  else if (host.matches('.tb-left')) host.append(b.element);
  else host.insertBefore(b.element, host.lastElementChild);
}
class PlaybarButton {
  constructor(label, icon, onClick = () => {}, disabled = false, active = false, registerOnCreate = true) {
    this.element = document.createElement('button');
    this.element.className = 'icon-btn main-genericButton-button spice-x';
    this.label = label; this.icon = icon; this.onClick = onClick; this.disabled = disabled; this.active = active;
    if (registerOnCreate) this.register();
  }
  get label() { return this._label; }
  set label(v) { this._label = textOf(v); this.element.title = this._label; this.element.setAttribute('aria-label', this._label); }
  get icon() { return this._icon; }
  set icon(v) { this._icon = v; this.element.innerHTML = iconHtml(v); }
  get onClick() { return this._onClick; }
  set onClick(f) { this._onClick = f; this.element.onclick = () => safe(this._onClick, this); }
  get disabled() { return this._disabled; }
  set disabled(b) { this._disabled = !!b; this.element.disabled = !!b; this.element.classList.toggle('disabled', !!b); }
  get active() { return this._active; }
  set active(b) { this._active = !!b; this.element.classList.toggle('on', !!b); this.element.classList.toggle('main-genericButton-buttonActive', !!b); }
  // the original's buttons carry a Tippy instance; here the tooltip is the button's own title
  get tippy() { const me = this; return (this._tip ||= { props: {}, setProps(p) { Object.assign(this.props, p); if (p && p.content != null) me.label = p.content; }, setContent(c) { me.label = c; }, show() {}, hide() {}, enable() {}, disable() {}, destroy() {}, reference: this.element, popper: null }); }
  register() { barBtns.add(this); document.querySelector('#player .extra')?.prepend(this.element); }
  deregister() { barBtns.delete(this); this.element.remove(); }
}
class PlaybarWidget extends PlaybarButton {
  constructor(...a) { super(a[0], a[1], a[2], a[3], a[4], false); this.element.className = 'icon-btn main-addButton-button control-button-heart spice-x'; if (a[5] !== false) this.register(); }
  set active(b) { this._active = !!b; this.element?.classList.toggle('on', !!b); this.element?.classList.toggle('main-addButton-active', !!b); }
  get active() { return this._active; }
  register() { widgets.add(this); const like = document.querySelector('#mini .like'); like ? like.after(this.element) : document.querySelector('#mini')?.append(this.element); }
  deregister() { widgets.delete(this); this.element.remove(); }
}
/** After the shell was drawn anew (language, theme), extension buttons go back into it. */
export function reattach() {
  for (const b of topBtns) placeTop(b);
  for (const b of barBtns) document.querySelector('#player .extra')?.prepend(b.element);
  for (const w of widgets) w.register();
  if (active()) aliasAll(document.getElementById('app'));
  if (ovlObs) { ovlOff(); ovlOn(); }
  navLinks();
}

// ---------- notification, popup ----------
function showNotification(msg, isError = false, ms = 3000) {
  void ms;
  if (msg == null) return;
  const s = typeof msg === 'string' ? msg : textOf(msg);
  if (s) B.toast(s, isError ? 'err' : 'info');
}
let popRoot = null;
const PopupModal = {
  display({ title = '', content = '', isLarge = false } = {}) {
    PopupModal.hide();
    const wrap = document.createElement('generic-modal');
    wrap.className = 'spice-modal';
    wrap.innerHTML = `<div class="GenericModal__overlay"><div class="GenericModal spicetify-popup" role="dialog" aria-modal="true" tabindex="-1"><div class="spicetify-popup-container main-trackCreditsModal-container${isLarge ? ' spicetify-popup-container-large main-embedWidgetGenerator-container' : ''}"><div class="spicetify-popup-header main-trackCreditsModal-header"><h1 class="spicetify-popup-title main-type-alto"></h1><button class="spicetify-popup-closeBtn main-trackCreditsModal-closeBtn icon-btn" aria-label="Close">${icon('close')}</button></div><div class="spicetify-popup-content main-trackCreditsModal-mainSection"><main class="main-trackCreditsModal-originalCredits"></main></div></div></div></div>`;
    wrap.querySelector('h1').textContent = textOf(title);
    wrap.querySelector('.GenericModal').setAttribute('aria-label', textOf(title));
    const main = wrap.querySelector('main');
    document.body.appendChild(wrap);
    if (window.React?.isValidElement?.(content)) { popRoot = window.ReactDOM.createRoot(main); popRoot.render(content); }
    else if (content instanceof Node) main.appendChild(content);
    else main.innerHTML = String(content ?? '');
    wrap.querySelector('.spicetify-popup-closeBtn').setAttribute('aria-label', B.t('close'));
    wrap.querySelector('.spicetify-popup-closeBtn').onclick = PopupModal.hide;
    wrap.querySelector('.GenericModal__overlay').addEventListener('mousedown', (e) => { if (!e.target.closest('.GenericModal')) PopupModal.hide(); });
    wrap.querySelector('.GenericModal').focus();
  },
  hide() {
    if (popRoot) { try { popRoot.unmount(); } catch {} popRoot = null; }
    document.querySelectorAll('generic-modal.spice-modal').forEach((n) => n.remove());
  }
};
addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.querySelector('generic-modal.spice-modal')) PopupModal.hide(); });

// ---------- keyboard: Spicetify.Keyboard and Mousetrap ----------
const KEYS = { BACKSPACE: 'backspace', TAB: 'tab', ENTER: 'enter', SHIFT: 'shift', CTRL: 'ctrl', ALT: 'alt', CAPS: 'capslock', ESCAPE: 'esc', SPACE: 'space', PAGE_UP: 'pageup', PAGE_DOWN: 'pagedown', END: 'end', HOME: 'home', ARROW_LEFT: 'left', ARROW_UP: 'up', ARROW_RIGHT: 'right', ARROW_DOWN: 'down', INSERT: 'ins', DELETE: 'del', ...Object.fromEntries('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c) => [c, c.toLowerCase()])), ...Object.fromEntries('0123456789'.split('').map((c) => [c, c])), ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['F' + (i + 1), 'f' + (i + 1)])), WINDOW_LEFT: 'meta', WINDOW_RIGHT: 'meta', SELECT: 'select', NUMPAD_0: '0', MULTIPLY: '*', ADD: '+', SUBTRACT: '-', DECIMAL_POINT: '.', DIVIDE: '/', SEMICOLON: ';', EQUAL: '=', COMMA: ',', DASH: '-', PERIOD: '.', FORWARD_SLASH: '/', GRAVE_ACCENT: '`', OPEN_BRACKET: '[', BACK_SLASH: '\\', CLOSE_BRACKET: ']', SINGLE_QUOTE: "'" };
const NAMES = { ' ': 'space', escape: 'esc', arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down', delete: 'del', insert: 'ins' };
const binds = []; // { seq: [combo], cb, scope, el }
let seqBuf = [], seqT = 0;
const norm = (combo) => {
  const parts = String(combo).toLowerCase().split('+').map((x) => x.trim()).filter(Boolean);
  const mods = new Set(parts.filter((x) => ['ctrl', 'shift', 'alt', 'meta', 'mod', 'command', 'option'].includes(x)).map((x) => (x === 'mod' ? (osName === 'osx' ? 'meta' : 'ctrl') : x === 'command' ? 'meta' : x === 'option' ? 'alt' : x)));
  const key = parts.filter((x) => !['ctrl', 'shift', 'alt', 'meta', 'mod', 'command', 'option'].includes(x)).pop() || '';
  return [...['ctrl', 'alt', 'shift', 'meta'].filter((m) => mods.has(m)), NAMES[key] || key].join('+');
};
const comboOf = (e) => {
  let k = String(e.key || '').toLowerCase();
  k = NAMES[k] || k;
  return [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && k.length !== 1 && 'shift', e.metaKey && 'meta', k].filter(Boolean).join('+');
};
function keyHandler(e) {
  if (!active() || !binds.length || e.repeat && false) return;
  const tgt = e.target;
  const typing = tgt instanceof HTMLElement && (tgt.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName));
  const c = comboOf(e), c2 = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'meta', NAMES[String(e.key).toLowerCase()] || String(e.key).toLowerCase()].filter(Boolean).join('+');
  clearTimeout(seqT);
  seqBuf.push(c);
  seqT = setTimeout(() => (seqBuf = []), 1000);
  for (const b of [...binds]) {
    if (typing && !b.important) continue;
    if (b.el && !b.el.contains(tgt)) continue;
    const n = b.seq.length;
    const tail = seqBuf.slice(-n);
    const hit = n === 1 ? b.seq[0] === c || b.seq[0] === c2 : tail.length === n && tail.every((x, i) => x === b.seq[i]);
    if (hit) { seqBuf = []; if (safe(b.cb, e, b.combo) === false) { e.preventDefault(); e.stopPropagation(); } }
  }
}
addEventListener('keydown', keyHandler, true);
function bindKeys(keys, cb, el, important = false) {
  for (const k of [].concat(keys)) binds.push({ combo: k, seq: String(k).trim().split(/\s+/).map(norm), cb, el, important });
}
function unbindKeys(keys, el) {
  for (const k of [].concat(keys)) { const s = String(k).trim().split(/\s+/).map(norm).join(' '); for (let i = binds.length - 1; i >= 0; i--) if (binds[i].seq.join(' ') === s && binds[i].el === el) binds.splice(i, 1); }
}
function Mousetrap(el) {
  if (!(this instanceof Mousetrap)) return new Mousetrap(el);
  this.el = el instanceof Element ? el : null;
}
Mousetrap.prototype.bind = function (k, cb) { bindKeys(k, cb, this.el); return this; };
Mousetrap.prototype.unbind = function (k) { unbindKeys(k, this.el); return this; };
Mousetrap.prototype.trigger = function (k) { binds.filter((b) => b.combo === k).forEach((b) => safe(b.cb, new KeyboardEvent('keydown'), k)); return this; };
Mousetrap.prototype.reset = function () { for (let i = binds.length - 1; i >= 0; i--) if (binds[i].el === this.el) binds.splice(i, 1); return this; };
Mousetrap.prototype.stopCallback = () => false;
Mousetrap.bind = (k, cb) => (bindKeys(k, cb, null), Mousetrap);
Mousetrap.unbind = (k) => (unbindKeys(k, null), Mousetrap);
Mousetrap.trigger = (k) => Mousetrap.prototype.trigger.call({}, k);
Mousetrap.reset = () => (binds.length = 0, Mousetrap);
const keyStr = (keys) => (typeof keys === 'string' ? keys : [keys.ctrl && 'ctrl', keys.alt && 'alt', keys.shift && 'shift', keys.meta && 'meta', String(keys.key || '').toLowerCase()].filter(Boolean).join('+'));
const Keyboard = {
  KEYS, ValidKey: KEYS,
  registerShortcut: (keys, cb) => bindKeys(keyStr(keys), (e) => cb(e), null),
  registerIsolatedShortcut: (keys, cb) => bindKeys(keyStr(keys), (e) => cb(e), null),
  registerImportantShortcut: (keys, cb) => bindKeys(keyStr(keys), (e) => cb(e), null, true),
  _deregisterShortcut: (keys) => unbindKeys(keyStr(keys), null), deregisterImportantShortcut: (keys) => unbindKeys(keyStr(keys), null),
  changeShortcut(keys, nk) { const b = binds.find((x) => x.combo === keyStr(keys)); if (b) { unbindKeys(keyStr(keys), null); bindKeys(keyStr(nk), b.cb, null, b.important); } }
};

// ---------- colours ----------
class Color {
  constructor(r = 0, g = 0, b = 0, a = 1) { Object.assign(this, { r, g, b, a }); }
  static BLACK = new Color(0, 0, 0);
  static WHITE = new Color(255, 255, 255);
  static CSSFormat = { HEX: 0, HEXA: 1, RGB: 2, RGBA: 3, HSL: 4, HSLA: 5, BASE: 6 };
  static fromHex(hex, a = 1) { const h = String(hex).replace('#', ''); const f = h.length === 3 ? h.split('').map((x) => x + x).join('') : h.slice(0, 6); const n = parseInt(f, 16) || 0; return new Color((n >> 16) & 255, (n >> 8) & 255, n & 255, h.length === 8 ? parseInt(h.slice(6), 16) / 255 : a); }
  static fromRGB(r, g, b, a = 1) { return typeof r === 'object' ? new Color(r.r, r.g, r.b, r.a ?? 1) : new Color(r, g, b, a); }
  static fromCSS(css, a = 1) { const s = String(css).trim(); if (s.startsWith('#')) return Color.fromHex(s, a); const m = /rgba?\(([^)]+)\)/.exec(s); if (m) { const [r, g, b, al] = m[1].split(/[\s,/]+/).map(Number); return new Color(r, g, b, al ?? a); } return new Color(0, 0, 0, a); }
  static fromHSL(h, s, l, a = 1) { if (typeof h === 'object') ({ h, s, l, a = 1 } = h); s /= s > 1 ? 100 : 1; l /= l > 1 ? 100 : 1; const k = (n) => (n + h / 30) % 12, f = (n) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return new Color(Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255), a); }
  get rgb() { return { r: this.r, g: this.g, b: this.b }; }
  get hsl() { const r = this.r / 255, g = this.g / 255, b = this.b / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0; if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; } return { h, s, l }; }
  contrastAdjust(bg) { void bg; return this; }
  stringify() { return this.toCSS(Color.CSSFormat.HEX); }
  toString() { return this.toCSS(Color.CSSFormat.HEX); }
  toCSS(fmt = 0) {
    const hx = (n) => Math.round(n).toString(16).padStart(2, '0');
    if (fmt === 0 || fmt === 6) return '#' + hx(this.r) + hx(this.g) + hx(this.b);
    if (fmt === 1) return '#' + hx(this.r) + hx(this.g) + hx(this.b) + hx(this.a * 255);
    if (fmt === 2) return `rgb(${this.r},${this.g},${this.b})`;
    if (fmt === 3) return `rgba(${this.r},${this.g},${this.b},${this.a})`;
    const { h, s, l } = this.hsl;
    return fmt === 4 ? `hsl(${Math.round(h)},${Math.round(s * 100)}%,${Math.round(l * 100)}%)` : `hsla(${Math.round(h)},${Math.round(s * 100)}%,${Math.round(l * 100)}%,${this.a})`;
  }
}
async function colorExtractor(uri) {
  const tr = await trackOf(uri);
  const url = tr ? B.cover(tr) : '';
  const hex = (url && (await B.colorOf(url).catch(() => ''))) || '#535353';
  const c = Color.fromCSS(hex);
  const { h, s } = c.hsl;
  const light = Color.fromHSL(h, s, 0.72).toCSS(), dark = Color.fromHSL(h, s, 0.28).toCSS(), desat = Color.fromHSL(h, s * 0.3, 0.4).toCSS();
  return { DARK_VIBRANT: dark, DESATURATED: desat, LIGHT_VIBRANT: light, PROMINENT: c.toCSS(), VIBRANT: c.toCSS(), VIBRANT_NON_ALARMING: c.toCSS(), undefined: c.toCSS() };
}

// ---------- React parts of the original, as small own components ----------
let RC = {};
function buildComponents() {
  const R = window.React, RD = window.ReactDOM;
  if (!R) return {};
  const h = R.createElement;
  const cx = (...a) => a.filter(Boolean).join(' ');
  const Button = (base) => R.forwardRef(function SpiceButton({ children, iconLeading, iconTrailing, buttonSize, iconOnly, semanticColor, colorSet, className, fullWidth, as, ...rest }, ref) {
    void buttonSize; void semanticColor; void colorSet; void fullWidth;
    const ic = (v) => (typeof v === 'function' ? h(v, { iconSize: 16 }) : typeof v === 'string' ? h('span', { className: 'spice-ic', dangerouslySetInnerHTML: { __html: iconHtml(v) } }) : v || null);
    return h(as || 'button', { ref, className: cx(base, iconOnly && 'iconly', className), ...rest }, ic(iconLeading), children, ic(iconTrailing));
  });
  const Tooltip = ({ label, children, placement }) => {
    void placement;
    const only = R.Children.count(children) === 1 && R.isValidElement(children) ? children : null;
    return only ? R.cloneElement(only, { title: typeof label === 'string' ? label : textOf(label) }) : h('span', { title: textOf(label) }, children);
  };
  const MenuC = ({ children, onClose, getInitialFocusElement, ...rest }) => { void onClose; void getInitialFocusElement; return h('ul', { className: 'main-contextMenu-menu spice-rmenu', role: 'menu', ...rest }, children); };
  const MenuItemC = ({ children, onClick, leadingIcon, trailingIcon, icon: ic, disabled, divider, ...rest }) =>
    h('li', { role: 'presentation', className: divider ? 'spice-div-' + divider : '' }, h('button', { className: 'main-contextMenu-menuItemButton', role: 'menuitem', disabled, onClick, ...rest },
      leadingIcon ? h('span', { className: 'spice-ic', dangerouslySetInnerHTML: typeof leadingIcon === 'string' ? { __html: iconHtml(leadingIcon) } : undefined }, typeof leadingIcon === 'string' ? undefined : leadingIcon) : null,
      h('span', { className: 'main-contextMenu-menuItemLabel' }, children),
      (trailingIcon || ic) ? h('span', { className: 'spice-ic trail', dangerouslySetInnerHTML: typeof (trailingIcon || ic) === 'string' ? { __html: iconHtml(trailingIcon || ic) } : undefined }, typeof (trailingIcon || ic) === 'string' ? undefined : trailingIcon || ic) : null));
  function ContextMenuC({ menu, trigger = 'click', children, placement, ...rest }) {
    void placement; void rest;
    const [pos, setPos] = R.useState(null);
    const box = R.useRef(null);
    R.useEffect(() => {
      if (!pos) return;
      const out = (e) => { if (!box.current?.contains(e.target)) setPos(null); };
      const esc = (e) => e.key === 'Escape' && setPos(null);
      const tm = setTimeout(() => addEventListener('mousedown', out));
      addEventListener('keydown', esc);
      return () => { clearTimeout(tm); removeEventListener('mousedown', out); removeEventListener('keydown', esc); };
    }, [pos]);
    const open = (e) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setPos(e.type === 'contextmenu' ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.bottom + 4 }); };
    const child = typeof children === 'function' ? children(!!pos, (e) => open(e), box) : children;
    const kid = R.isValidElement(child) ? R.cloneElement(child, trigger === 'right-click' ? { onContextMenu: open } : { onClick: open }) : child;
    const content = typeof menu === 'function' ? h(menu) : menu;
    return h(R.Fragment, null, kid, pos && RD.createPortal(h('div', { ref: box, className: 'spice-rmenu-wrap menu', style: { left: Math.min(pos.x, innerWidth - 240) + 'px', top: Math.min(pos.y, innerHeight - 40) + 'px' }, onClick: () => setTimeout(() => setPos(null)) }, content), document.body));
  }
  const Slider = ({ value = 0, min = 0, max = 1, step = 0.01, onDragStart, onDragMove, onDragEnd, onStepForward, onStepBackward, labelText, ...rest }) => {
    void onStepForward; void onStepBackward; void rest;
    return h('input', { type: 'range', className: 'spice-slider x-progressBar-progressBarBg', min, max, step, value, 'aria-label': labelText, onPointerDown: () => onDragStart?.(), onInput: (e) => onDragMove?.(Number(e.target.value)), onChange: (e) => onDragMove?.(Number(e.target.value)), onPointerUp: (e) => onDragEnd?.(Number(e.target.value)) });
  };
  const Text = ({ as = 'span', children, semanticColor, variant, className, paddingBottom, weight, ...rest }) => { void semanticColor; void paddingBottom; void weight; return h(as, { className: cx('encore-text', variant && 'encore-text-' + variant, className), ...rest }, children); };
  const IconC = ({ iconSize = 16, semanticColor, children, className, viewBox = '0 0 16 16', ...rest }) => { void semanticColor; return h('svg', { role: 'img', width: iconSize, height: iconSize, viewBox, fill: 'currentColor', className: cx('Svg-sc', className), ...rest }, children); };
  function ConfirmDialog({ isOpen = true, titleText, descriptionText, confirmText = B.t('ok'), cancelText = B.t('cancel'), onConfirm, onClose, onOutside, allowHTML, confirmLabel, ...rest }) {
    void confirmLabel; void rest;
    if (!isOpen) return null;
    return RD.createPortal(h('div', { className: 'modal-wrap spice-confirm', onMouseDown: (e) => e.target === e.currentTarget && (onOutside || onClose)?.(e) },
      h('div', { className: 'modal' }, h('h3', null, titleText), allowHTML ? h('p', { dangerouslySetInnerHTML: { __html: descriptionText } }) : h('p', { className: 'muted' }, descriptionText),
        h('div', { className: 'modal-actions' }, h('button', { className: 'btn ghost', onClick: onClose }, cancelText), h('button', { className: 'btn primary', onClick: onConfirm }, confirmText)))), document.body);
  }
  const Toggle = ({ value, onSelected, disabled, id, className }) => h('label', { className: cx('switch', className) }, h('input', { type: 'checkbox', id, checked: !!value, disabled, onChange: (e) => onSelected?.(e.target.checked) }), h('span', { className: 'slider' }));
  const Pass = (tag = 'div', cls = '') => function SpicePass({ children, className, ...rest }) { const p = {}; for (const [k, v] of Object.entries(rest)) if (/^(on[A-Z]|aria-|data-|style$|id$|role$|title$)/.test(k)) p[k] = v; return h(tag, { className: cx(cls, className), ...p }, children); };
  const base = {
    TooltipWrapper: Tooltip, Tooltip,
    ButtonPrimary: Button('btn primary encore-bright-accent-set'), ButtonSecondary: Button('btn'), ButtonTertiary: Button('icon-btn btn-tertiary'),
    Menu: MenuC, MenuItem: MenuItemC, MenuSubMenuItem: MenuItemC, ContextMenu: ContextMenuC,
    RightClickMenu: (p) => h(ContextMenuC, { ...p, trigger: 'right-click' }),
    Slider, TextComponent: Text, IconComponent: IconC, ConfirmDialog, Toggle,
    ScrollableContainer: Pass('div', 'spice-scroll'), Navigation: Pass('nav'), NavigationItem: Pass('div'), PanelSkeleton: Pass('section', 'spice-panel'), PanelContent: Pass('div'), PanelHeader: Pass('header'),
    Snackbar: { useSnackbar: () => ({ enqueueSnackbar: (m) => showNotification(m) }) }, Chip: Button('chip'), Dropdown: Pass('div'), Cards: new Proxy({}, { get: () => Pass('div', 'main-card-card card') })
  };
  return new Proxy(base, { get: (o, k) => (k in o || typeof k === 'symbol' ? o[k] : Pass('div')) });
}

// ---------- a small React Query, the part apps use (useQuery, a client to refetch) ----------
function reactQuery(R) {
  const cache = new Map(); // key -> { data, error, at, p, subs:Set }
  const keyOf = (k) => JSON.stringify([].concat(k ?? []));
  const entry = (k) => cache.get(k) || cache.set(k, { data: undefined, error: null, at: 0, p: null, subs: new Set() }).get(k);
  const run = (k, fn) => {
    const e = entry(k);
    if (e.p) return e.p;
    e.p = Promise.resolve().then(() => fn({ queryKey: JSON.parse(k), signal: undefined })).then((d) => { e.data = d; e.error = null; }, (err) => { e.error = err; }).finally(() => { e.p = null; e.at = Date.now(); e.subs.forEach((f) => f()); });
    return e.p;
  };
  class QueryClient {
    invalidateQueries(f) { const pre = f?.queryKey ? keyOf(f.queryKey).slice(0, -1) : '['; for (const [k, e] of cache) if (k.startsWith(pre)) { e.at = 0; e.subs.forEach((s) => s()); } return Promise.resolve(); }
    refetchQueries(f) { return this.invalidateQueries(f); }
    getQueryData(k) { return cache.get(keyOf(k))?.data; }
    setQueryData(k, d) { const e = entry(keyOf(k)); e.data = typeof d === 'function' ? d(e.data) : d; e.at = Date.now(); e.subs.forEach((s) => s()); }
    fetchQuery({ queryKey, queryFn }) { const k = keyOf(queryKey); return run(k, queryFn).then(() => entry(k).data); }
    clear() { cache.clear(); }
  }
  const client = new QueryClient();
  function useQuery(opts, fnArg) {
    const o = Array.isArray(opts) || typeof opts === 'string' ? { queryKey: opts, queryFn: fnArg } : opts || {};
    const k = keyOf(o.queryKey);
    const [, tick] = R.useReducer((x) => x + 1, 0);
    const e = entry(k);
    R.useEffect(() => { e.subs.add(tick); return () => e.subs.delete(tick); }, [k]);
    R.useEffect(() => { if (o.enabled !== false && o.queryFn && (!e.at || Date.now() - e.at > (o.staleTime ?? 0))) run(k, o.queryFn); }, [k, o.enabled, e.at]);
    const loading = !e.at && o.enabled !== false;
    return { data: e.data ?? o.initialData, error: e.error, isError: !!e.error, isLoading: loading, isPending: loading, isFetching: !!e.p, isSuccess: !!e.at && !e.error, status: e.error ? 'error' : e.at ? 'success' : 'pending', refetch: () => run(k, o.queryFn).then(() => ({ data: entry(k).data })) };
  }
  function useMutation(o = {}) {
    const [st, set] = R.useState({ isPending: false, data: undefined, error: null });
    const mutateAsync = async (v) => { set({ ...st, isPending: true }); try { const d = await o.mutationFn?.(v); set({ isPending: false, data: d, error: null }); o.onSuccess?.(d, v); return d; } catch (err) { set({ isPending: false, data: undefined, error: err }); o.onError?.(err, v); throw err; } };
    return { ...st, isLoading: st.isPending, mutateAsync, mutate: (v) => { mutateAsync(v).catch(() => {}); } };
  }
  return { QueryClient, QueryClientProvider: ({ children }) => children, useQueryClient: () => client, useQuery, useMutation, useInfiniteQuery: (o) => { const q = useQuery(o); return { ...q, data: q.data === undefined ? undefined : { pages: [q.data], pageParams: [0] }, hasNextPage: false, fetchNextPage: async () => {} }; } };
}

// ---------- the Spicetify object ----------
let started = false, isOn = () => false;
const active = () => started && isOn();
function makeSpicetify() {
  const R = window.React;
  const Locale = {
    getLocale: () => B.lang(), getUrlLocale: () => B.lang(), getSmartlingLocale: () => B.lang(), _locale: B.lang(), _urlLocale: B.lang(), _supportedLocales: { en: 'English', de: 'Deutsch' }, _dictionary: {},
    get: (k) => k, getDictionary: () => ({}), setLocale() {}, setUrlLocale() {}, setDictionary() {},
    formatDate: (d, o) => new Intl.DateTimeFormat(B.lang(), o).format(d ? new Date(d) : new Date()),
    formatRelativeTime: (d) => { const s = Math.round((new Date(d) - Date.now()) / 1000), rt = new Intl.RelativeTimeFormat(B.lang(), { numeric: 'auto' }); const a = Math.abs(s); return a < 60 ? rt.format(s, 'second') : a < 3600 ? rt.format(Math.round(s / 60), 'minute') : a < 86400 ? rt.format(Math.round(s / 3600), 'hour') : rt.format(Math.round(s / 86400), 'day'); },
    formatNumber: (n, o) => new Intl.NumberFormat(B.lang(), o).format(n), formatNumberCompact: (n) => new Intl.NumberFormat(B.lang(), { notation: 'compact' }).format(n),
    getDateTimeFormat: (o) => new Intl.DateTimeFormat(B.lang(), o), getRelativeTimeFormat: () => new Intl.RelativeTimeFormat(B.lang()), getSeparator: () => ', ',
    toLocaleLowerCase: (s) => String(s).toLocaleLowerCase(B.lang()), toLocaleUpperCase: (s) => String(s).toLocaleUpperCase(B.lang())
  };
  const S = {
    Player, Queue, URI, Platform, CosmosAsync, SVGIcons, Keyboard, Mousetrap, Color, Locale, PopupModal, showNotification,
    addToQueue, removeFromQueue, colorExtractor, getAblumArtColors: () => colorExtractor(data?.item?.uri), getAudioData: () => refuse('getAudioData'),
    LocalStorage: { get: (k) => localStorage.getItem(k), set: (k, v) => { try { localStorage.setItem(k, String(v)); } catch {} }, remove: (k) => localStorage.removeItem(k), clear: () => localStorage.clear() },
    Menu: { Item: MenuItem, SubMenu: MenuSubMenu },
    ContextMenu: { Item: CtxItem, SubMenu: CtxSubMenu },
    ContextMenuV2: { Item: CtxItem, ItemSubMenu: CtxSubMenu, registerItem: (i) => ctxItems.add(i), unregisterItem: (i) => ctxItems.delete(i), parseProps: (p) => [p?.uris || [], p?.uids || [], p?.contextUri || ''] },
    Topbar: { Button: TopbarButton },
    Playbar: { Button: PlaybarButton, Widget: PlaybarWidget },
    Config: { version: '2.40.0', current_theme: B.themeName() || 'Green', color_scheme: B.schemeName() || '', extensions: [], custom_apps: [] },
    AppTitle: { set: async (s) => { document.title = String(s); return { cancel: () => (document.title = 'Streyn') }; }, reset: async () => { document.title = 'Streyn'; }, get: async () => document.title, sub: (cb) => { const o = new MutationObserver(() => cb(document.title)); const t = document.querySelector('title'); if (t) o.observe(t, { childList: true }); return { clear: () => o.disconnect() }; } },
    GraphQL: { Definitions: new Proxy({}, { get: (_, k) => (typeof k === 'string' ? { name: k, operation: 'query', sha256Hash: '' } : undefined) }), Request: (def) => refuse('GraphQL ' + (def?.name || 'request')), Handler: () => () => refuse('GraphQL'), Context: {} },
    Events: { webpackLoaded: { on: (cb) => setTimeout(() => safe(cb)) }, platformLoaded: { on: (cb) => setTimeout(() => safe(cb)) } },
    React: R, ReactDOM: window.ReactDOM, ReactDOMServer: window.ReactDOMServer,
    ReactJSX: R ? { jsx: (t, p, k) => R.createElement(t, k === undefined ? p : { ...p, key: k }), jsxs: (t, p, k) => R.createElement(t, k === undefined ? p : { ...p, key: k }), Fragment: R.Fragment } : undefined,
    ReactComponent: RC,
    ReactQuery: R ? reactQuery(R) : undefined,
    ReactHook: { useExtractedColor: (u, fb) => fb, DragHandler: () => () => {}, useContextMenuState: () => [false, () => {}], usePanelState: () => [null, () => {}] },
    ReactFlipToolkit: { Flipper: RC.ScrollableContainer, Flipped: ({ children }) => children, spring: () => {} },
    Tippy: (el, props) => tippy(el, props),
    TippyProps: { delay: [200, 0], animation: true },
    classnames: (...a) => a.flatMap((x) => (typeof x === 'object' && x && !Array.isArray(x) ? Object.entries(x).filter(([, v]) => v).map(([k]) => k) : [x])).flat().filter(Boolean).join(' '),
    extractColorPreset: async (img) => { const hex = await B.colorOf([].concat(img)[0]).catch(() => '#535353'); return [{ colorRaw: Color.fromCSS(hex), colorLight: Color.fromCSS(hex), colorDark: Color.fromCSS(hex), isFallback: false }]; },
    _platform: null, _reservedPanelIds: [], Panel: { reservedPanelIds: {}, registerPanel: () => refuse('Panel.registerPanel') },
    SnackBar: { enqueueSnackbar: (m, o) => showNotification(m, o?.variant === 'error') },
    streyn: true
  };
  S._platform = Platform;
  return S;
}

// ---------- Tippy: small popovers extensions hang on buttons (with the original's inner box to put things in) ----------
function tippy(target, props) {
  // like the real one: a selector, a list or one element; the caller's props object is never changed
  if (typeof target === 'string') target = document.querySelectorAll(target);
  if (target && typeof target.length === 'number' && !(target instanceof Element)) return [...target].map((el) => tippy(el, props));
  return tippyOne(target, { ...(props || {}) });
}
function tippyOne(el, props) {
  const popper = document.createElement('div');
  popper.className = 'spice-tippy';
  popper.setAttribute('role', 'tooltip');
  const box = document.createElement('div');
  box.className = 'main-contextMenu-tippy';
  popper.append(box);
  const setContent = (c) => {
    if (typeof c === 'function') c = c(el);
    if (c == null) box.textContent = '';
    else if (c instanceof Node) box.replaceChildren(c);
    else if (props.allowHTML) box.innerHTML = String(c);
    else box.textContent = textOf(c);
  };
  setContent(props.content);
  let shown = false, hideT = 0, showT = 0, watch = 0;
  const place = () => {
    const r = el.getBoundingClientRect(), p = popper.getBoundingClientRect();
    const pl = String(props.placement || 'top');
    let x, y;
    if (pl.startsWith('left') || pl.startsWith('right')) {
      x = pl.startsWith('left') ? r.left - p.width - 8 : r.right + 8;
      y = r.top + r.height / 2 - p.height / 2;
    } else {
      const below = pl.startsWith('bottom') || r.top < p.height + 12;
      x = r.left + r.width / 2 - p.width / 2;
      y = below ? r.bottom + 8 : r.top - p.height - 8;
    }
    popper.style.left = Math.max(8, Math.min(innerWidth - p.width - 8, x)) + 'px';
    popper.style.top = Math.max(8, Math.min(innerHeight - p.height - 8, y)) + 'px';
  };
  // a shown popover follows its button and goes when the button goes (re-rendered, removed)
  const follow = () => { if (!el.isConnected) inst.hide(); else place(); };
  const inst = {
    popper, reference: el, props, state: { isShown: false, isEnabled: true },
    setContent, setProps: (p) => { Object.assign(props, p); if (p && 'content' in p) setContent(p.content); },
    show() {
      clearTimeout(hideT);
      if (shown || !el?.isConnected || !inst.state.isEnabled || props.onShow?.(inst) === false) return;
      shown = inst.state.isShown = true; document.body.append(popper); place();
      watch = setInterval(follow, 250); addEventListener('scroll', follow, true); addEventListener('resize', follow);
      if (trig.includes('click')) document.addEventListener('mousedown', outside);
    },
    hide() {
      clearTimeout(showT); if (!shown) return; shown = inst.state.isShown = false;
      clearInterval(watch); removeEventListener('scroll', follow, true); removeEventListener('resize', follow); document.removeEventListener('mousedown', outside);
      popper.remove(); props.onHide?.(inst);
    },
    destroy() { inst.hide(); off(); if (el) delete el._tippy; },
    enable() { inst.state.isEnabled = true; }, disable() { inst.hide(); inst.state.isEnabled = false; }
  };
  const delay = [].concat(props.delay ?? [200, 0]);
  const enter = () => { clearTimeout(hideT); clearTimeout(showT); showT = setTimeout(inst.show, delay[0] || 0); };
  const leave = () => { clearTimeout(showT); hideT = setTimeout(inst.hide, props.interactive ? 150 : delay[1] || 0); };
  const click = () => (shown ? inst.hide() : inst.show());
  const outside = (e) => { if (shown && !popper.contains(e.target) && !el.contains(e.target)) inst.hide(); };
  const trig = String(props.trigger || 'mouseenter focus');
  const on = [];
  const add = (t, ev, fn) => { t.addEventListener(ev, fn); on.push([t, ev, fn]); };
  const off = () => { for (const [t, ev, fn] of on.splice(0)) t.removeEventListener(ev, fn); };
  if (el && trig !== 'manual') {
    if (trig.includes('click')) add(el, 'click', click);
    if (trig.includes('mouseenter')) { add(el, 'mouseenter', enter); add(el, 'mouseleave', leave); }
    if (trig.includes('focus')) { add(el, 'focus', enter); add(el, 'blur', leave); }
    if (props.interactive && !trig.includes('click')) { add(popper, 'mouseenter', enter); add(popper, 'mouseleave', leave); }
  }
  if (el) el._tippy = inst;
  return inst;
}

// ---------- Spotify-like class names on Green's own elements: CSS snippets, themes and extensions find what they look for ----------
const ALIAS = [
  ['.shell', 'Root Root__top-container'], ['.titlebar', 'Root__globalNav main-globalNav-container main-topBar-container'], ['.tb-left', 'main-globalNav-historyButtonsContainer main-topBar-historyButtons'],
  ['[data-hist="-1"]', 'main-topBar-back', 'top-bar-back-button'], ['[data-hist="1"]', 'main-topBar-forward', 'top-bar-forward-button'], ['.tb-mid', 'main-globalNav-searchSection'],
  ['.tb-search', 'main-globalNav-searchInputContainer'], ['#tbq', 'main-globalNav-searchInput'], ['.tb-right', 'main-topBar-topbarContentRight main-actionButtons'],
  ['.tb-avatar', 'main-userWidget-box', 'user-widget-link'], ['aside.side', 'Root__nav-bar main-yourLibraryX-library'], ['#side-playlists', 'main-yourLibraryX-libraryRootlist'],
  ['#content', 'Root__main-view main-view-container__scroll-node'], ['#view', 'main-view-container'], ['#gpanel', 'Root__right-sidebar'],
  ['#player', 'Root__now-playing-bar main-nowPlayingBar-container', 'now-playing-bar'], ['#mini', 'main-nowPlayingBar-left main-nowPlayingWidget-nowPlaying', 'now-playing-widget'],
  ['#np-cover', 'main-nowPlayingWidget-coverArt main-coverSlotCollapsed-container cover-art'], ['.np-text', 'main-nowPlayingWidget-trackInfo main-trackInfo-container'], ['#np-title', 'main-trackInfo-name', 'context-item-info-title'],
  ['#np-artist', 'main-trackInfo-artists', 'context-item-info-subtitles'], ['#mini .like', 'control-button-heart main-addButton-button', 'add-button'],
  ['#player .controls', 'main-nowPlayingBar-center player-controls'], ['#player .buttons', 'player-controls__buttons'], ['#player .playpause', 'main-playPauseButton-button', 'control-button-playpause'],
  ['#player [data-act="shuffle"]', '', 'control-button-shuffle'], ['#player [data-act="prev"]', '', 'control-button-skip-back'], ['#player [data-act="next"]', '', 'control-button-skip-forward'],
  ['#player [data-act="repeat"]', '', 'control-button-repeat'], ['#player .timeline', 'playback-bar'], ['#player .seek', 'x-progressBar-progressBarBg'],
  ['#player .t-pos', 'playback-bar__progress-time-elapsed', 'playback-position'], ['#player .t-dur', 'playback-bar__progress-time-remaining', 'playback-duration'],
  ['#player .extra', 'main-nowPlayingBar-right main-nowPlayingBar-extraControls'], ['#vol', 'volume-bar', 'volume-bar'], ['#player [data-act="mute"]', 'volume-bar__icon-button', 'volume-bar-toggle-mute-button'],
  ['#player [data-act="queue"]', '', 'control-button-queue'], ['#player [data-act="lyrics"]', '', 'lyrics-button'], ['.tracks', 'main-trackList-trackList main-trackList-indexable', 'track-list'],
  ['.tracks .row:not(.thead)', 'main-trackList-trackListRow main-trackList-trackListRowGrid', 'tracklist-row'], ['.tracks .row .title', 'main-trackList-rowTitle'], ['.tracks .row .sub', 'main-trackList-rowSubTitle'],
  ['.tracks .row .dur', 'main-trackList-rowDuration'], ['.tracks .thead', 'main-trackList-trackListHeaderRow', 'tracklist-header'], ['.card', 'main-card-card'], ['.card .c-title', 'main-cardHeader-text'],
  ['.card .c-sub', 'main-cardSubHeader'], ['.cards', 'main-gridContainer-gridContainer'], ['.detail-head', 'main-entityHeader-container'], ['.detail-head h1', 'main-entityHeader-title'],
  ['.menu', 'main-contextMenu-menu', 'context-menu'], ['.menu > button', 'main-contextMenu-menuItemButton'], ['.bottomnav', 'main-globalNav-navLinks']
];
let aliasObs = null;
/** The original's progress bar is a box holding the range input and a drawn bar; extensions put marks into that bar. */
function seekWrap() {
  const s = document.querySelector('#player .timeline > .seek');
  if (!s) return;
  const w = document.createElement('div');
  w.className = 'spice-seek playback-progressbar playback-progressbar-container';
  w.dataset.testid = 'playback-progressbar';
  s.before(w);
  w.append(s);
  const bar = document.createElement('div');
  bar.className = 'spice-pbar progress-bar';
  bar.dataset.testid = 'progress-bar';
  w.append(bar);
}
/** Boxes the original's main view has and apps measure or draw into (OverlayScrollbars' size box, the top bar of the page). */
function viewBoxes() {
  const c = document.getElementById('content');
  if (!c || c.querySelector(':scope > .os-size-observer')) return;
  const size = document.createElement('div');
  size.className = 'os-size-observer os-resize-observer-host spice-size';
  const top = document.createElement('div');
  top.className = 'main-topBar-topbarContentWrapper spice-topwrap';
  c.prepend(size, top);
}
function aliasAll(root) {
  if (!root) return;
  seekWrap();
  viewBoxes();
  for (const [sel, cls, tid] of ALIAS) {
    const els = root.matches?.(sel) ? [root, ...root.querySelectorAll(sel)] : root.querySelectorAll(sel);
    for (const el of els) {
      if (cls) el.classList.add(...cls.split(' '));
      if (tid && !el.hasAttribute('data-testid')) el.setAttribute('data-testid', tid);
    }
  }
}
function aliasOn() {
  document.body.classList.add('encore-dark-theme', 'spotify__container--is-desktop', 'spotify__os--is-' + osName);
  aliasAll(document.getElementById('app'));
  if (aliasObs) return;
  let pend = new Set(), t = 0;
  aliasObs = new MutationObserver((ms) => {
    for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) pend.add(n);
    if (t) return;
    t = requestAnimationFrame(() => { t = 0; const l = pend; pend = new Set(); for (const n of l) if (n.isConnected) aliasAll(n); });
  });
  aliasObs.observe(document.body, { childList: true, subtree: true });
}

function aliasOff() {
  aliasObs?.disconnect();
  aliasObs = null;
  document.body.classList.remove('encore-dark-theme', 'spotify__container--is-desktop', 'spotify__os--is-' + osName);
  const w = document.querySelector('#player .spice-seek');
  if (w) { const sk = w.querySelector('.seek'); if (sk) w.before(sk); w.remove(); }
  document.querySelectorAll('#content > .spice-size, #content > .spice-topwrap').forEach((n) => n.remove());
}
// ---------- ids of the original that Green's elements stand in for (#main-view …): selectors are rewritten while Spicetify is on ----------
const IDS = [[/#main(?![\w\\-])/g, '#app'], [/#main-view(?![\w\\-])/g, '#content'], [/#Desktop_PanelContainer_Id(?![\w\\-])/g, '#gpanel'], [/#Desktop_LeftSidebar_Id(?![\w\\-])/g, 'aside.side'], [/#global-nav-bar(?![\w\\-])/g, '.titlebar']];
const ID_EL = { main: '#app', 'main-view': '#content', Desktop_PanelContainer_Id: '#gpanel', Desktop_LeftSidebar_Id: 'aside.side', 'global-nav-bar': '.titlebar' };
export function rewriteSel(sel) {
  if (typeof sel !== 'string' || sel.indexOf('#') < 0) return sel;
  // only #id tokens outside quotes and [attr…]; backslash escapes are kept as they are
  let out = '', plain = '', q = '', br = 0;
  const flush = () => { for (const [re, to] of IDS) { re.lastIndex = 0; plain = plain.replace(re, to); } out += plain; plain = ''; };
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === '\\') { (q || br ? (out += ch + (sel[i + 1] || '')) : (plain += ch + (sel[i + 1] || ''))); i++; continue; }
    if (q) { out += ch; if (ch === q) q = ''; continue; }
    if (br) { out += ch; if (ch === '"' || ch === "'") q = ch; else if (ch === ']') br = 0; continue; }
    if (ch === '[') { flush(); br = 1; out += ch; continue; }
    if (ch === '"' || ch === "'") { flush(); q = ch; out += ch; continue; }
    plain += ch;
  }
  flush();
  return out;
}
let idsPatched = false;
function patchIds() {
  if (idsPatched) return;
  idsPatched = true;
  const wrap = (proto, name) => {
    const orig = proto[name];
    proto[name] = function (sel, ...a) { return orig.call(this, wasActive ? rewriteSel(sel) : sel, ...a); };
  };
  for (const proto of [Document.prototype, Element.prototype, DocumentFragment.prototype]) { wrap(proto, 'querySelector'); wrap(proto, 'querySelectorAll'); }
  for (const name of ['appendChild', 'insertBefore']) { const o = Node.prototype[name]; Node.prototype[name] = function (n, ...a) { markIns(this, [n]); return o.call(this, n, ...a); }; }
  for (const name of ['append', 'prepend']) { const o = Element.prototype[name]; Element.prototype[name] = function (...n) { markIns(this, n); return o.apply(this, n); }; }
  wrap(Element.prototype, 'closest');
  wrap(Element.prototype, 'matches');
  const gid = Document.prototype.getElementById;
  Document.prototype.getElementById = function (id) { return gid.call(this, id) || (wasActive && Object.prototype.hasOwnProperty.call(ID_EL, id) ? this.querySelector(ID_EL[id]) : null); };
}

// ---------- big panels extensions put into the main view (lyrics pages, stats …): they fill the page box, never the window ----------
// an element counts as an extension's when an extension's own code put it there (its script name is in the call stack)
const OWN = (n) => n.dataset?.spiceExt == null;
const fromExt = () => {
  if (!realS || (!realS.Config.extensions.length && !apps.size)) return false;
  const lim = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  try { return /spicetify-(?:ext|app)\/|blob:/.test(new Error().stack || ''); } finally { Error.stackTraceLimit = lim; }
};
function markIns(parent, nodes) {
  if (!wasActive || (parent !== document.body && parent.id !== 'content') || !fromExt()) return;
  for (const n of nodes) if (n && n.nodeType === 1) { n.dataset.spiceExt = '1'; if (n.classList.contains('spice-closed')) openClosed(n); }
}
let ovlObs = null, ovlT = 0, ovlPoll = 0;
function ovlShown(n) { if (!n.isConnected) return false; const cs = getComputedStyle(n); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.01; }
const OVL_ATTR = { attributes: true, attributeFilter: ['class', 'style', 'hidden'] };
/** Is this extension box a page-sized panel (and not a small button or banner)? Measured without our layout. */
function bigPanel(n, c) {
  const had = n.classList.contains('spice-ovl');
  if (had) n.classList.remove('spice-ovl');
  const r = n.getBoundingClientRect(), cr = c.getBoundingClientRect();
  if (had) n.classList.add('spice-ovl');
  return r.width * r.height > cr.width * cr.height * 0.35;
}
function ovlCheck() {
  ovlT = 0;
  const c = document.getElementById('content');
  if (!c) return;
  let any = false;
  for (const n of c.children) {
    if (OWN(n)) continue;
    ovlObs?.observe(n, OVL_ATTR);
    const shown = ovlShown(n);
    // decided once, the first time it is on screen
    // measured while on screen until it is page-sized once (panels often start empty and grow)
    if (shown && n.dataset.spiceBig !== '1' && bigPanel(n, c)) n.dataset.spiceBig = '1';
    n.classList.toggle('spice-ovl', n.dataset.spiceBig === '1');
    if (shown && n.dataset.spiceBig === '1') any = true;
  }
  if (any && !c.classList.contains('spice-ovl-on')) { c.style.setProperty('--spice-st', c.scrollTop + 'px'); c.classList.add('spice-ovl-on'); }
  else if (!any && c.classList.contains('spice-ovl-on')) { c.classList.remove('spice-ovl-on'); c.style.removeProperty('--spice-st'); }
}
const ovlQueue = () => { if (!ovlT) ovlT = requestAnimationFrame(ovlCheck); };
function ovlOn() {
  if (ovlObs) return;
  ovlObs = new MutationObserver(ovlQueue);
  const c = document.getElementById('content');
  if (c) ovlObs.observe(c, { childList: true });
  // visibility can also come from body classes, variables or animations: a light re-check covers those
  ovlPoll = setInterval(() => { const cc = document.getElementById('content'); if (cc && (cc.classList.contains('spice-ovl-on') || [...cc.children].some((n) => !OWN(n)))) ovlQueue(); }, 500);
  ovlQueue();
}
function ovlOff() {
  ovlObs?.disconnect(); ovlObs = null;
  clearInterval(ovlPoll);
  const c = document.getElementById('content');
  c?.classList.remove('spice-ovl-on'); c?.style.removeProperty('--spice-st');
}
/** Panels of extensions that hide the page: what is on top and covers most of the window or the page box. */
function coverers() {
  const out = [];
  const vw = innerWidth, vh = innerHeight;
  const big = (n) => { const r = n.getBoundingClientRect(); return r.width * r.height > vw * vh * 0.35; };
  const c = document.getElementById('content');
  for (const n of c ? c.children : []) if (!OWN(n) && n.classList.contains('spice-ovl') && ovlShown(n)) out.push(n);
  for (const n of document.body.children) {
    if (OWN(n) || !ovlShown(n)) continue;
    const cs = getComputedStyle(n);
    if ((cs.position === 'fixed' || cs.position === 'absolute' || n === document.fullscreenElement) && big(n)) out.push(n);
  }
  return out;
}
/** Streyn's way out: Escape or a page change closes what an extension laid over the app, and gives the page back. */
// what Streyn closed stays closed only until the extension shows it again its own way: a class or hidden change, or putting it back in
const showKey = (n) => [...n.classList].filter((c) => !c.startsWith('spice-')).sort().join(' ') + '|' + n.hidden;
const closedObs = new MutationObserver((ms) => {
  for (const m of ms) { const n = m.target; if (n.classList?.contains('spice-closed') && showKey(n) !== n._spiceKey) openClosed(n); }
});
function openClosed(n) { n.classList.remove('spice-closed'); delete n.dataset.spiceClosed; }
function hideClosed(n) { n.classList.add('spice-closed'); n.dataset.spiceClosed = '1'; n._spiceKey = showKey(n); closedObs.observe(n, { attributes: true, attributeFilter: ['class', 'hidden'] }); }
export function closeOverlays(onlyTop = false, only = null, force = false) {
  if (!wasActive && !force) return false;
  let list = coverers();
  if (only) list = list.filter((n) => only.includes(n));
  if (!list.length) return false;
  if (onlyTop) list = list.slice(-1);
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  for (const n of list) {
    // most panels toggle on a class; take them away the way they came, then make sure they are gone
    n.classList.remove('visible', 'open', 'active', 'show', 'shown', 'is-open', 'll-fullscreen-mode', 'll-native-fullscreen');
    if (ovlShown(n) && coverers().includes(n)) hideClosed(n);
  }
  // the page an extension faded out comes back once nothing covers it any more
  if (!coverers().length) {
    const v = document.getElementById('view');
    if (v) for (const k of ['opacity', 'pointer-events', 'content-visibility', 'visibility']) v.style.removeProperty(k);
  }
  ovlQueue();
  return true;
}
const STREYN_LAYERS = '.modal-wrap, .menu, .spice-modal, .msheet-wrap, .profile-wrap, #fs.open, #settings.open, .gpop.open, .chill.open';
function onEsc(e) {
  if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector(STREYN_LAYERS)) return;
  const top = coverers().pop();
  if (!top) return;
  // typing outside the panel, or clearing a filled field inside it, is not "leave"
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && (!top.contains(t) || t.value)) return;
  // the extension gets the first go (its own Escape handling); if it changed its panel, that was its answer
  const before = showKey(top);
  setTimeout(() => { if (coverers().pop() === top && showKey(top) === before) closeOverlays(true, [top]); });
}
let wasActive = false;
/** Spicetify switched on or off (theme, switch): page changes, styles and timers follow; extensions sleep while off. */
export function refreshActive() {
  const on = active();
  navLinks();
  if (on === wasActive) return;
  wasActive = on;
  document.querySelectorAll('style.spice-app-css').forEach((n) => (n.disabled = !on));
  clearInterval(progT);
  if (on) {
    document.querySelectorAll('.spice-closed').forEach(openClosed);
    patchIds();
    patchFetch();
    // the original has Mousetrap as a page global too
    if (!window.Mousetrap) window.Mousetrap = Mousetrap;
    aliasOn();
    ovlOn();
    document.addEventListener('keydown', onEsc);
    progT = setInterval(() => { const p = B.player; if (p.playing && listeners.onprogress?.length) fire('onprogress', Math.round((p.position || 0) * 1000)); }, 100);
    sync();
    routeChanged();
  } else {
    closeOverlays(false, null, true);
    ovlOff();
    if (window.Mousetrap === Mousetrap) delete window.Mousetrap;
    document.removeEventListener('keydown', onEsc);
    aliasOff();
    unmountApp();
    if (/^#\/spice\//.test(location.hash)) B.go('#/home');
  }
}

// ---------- custom apps ----------
const apps = new Map(); // name -> { name, title, icon, activeIcon, render }
let appRoot = null;
function navLinks() {
  const mid = document.querySelector('.tb-mid');
  document.querySelectorAll('.spice-navlink').forEach((n) => n.remove());
  if (!mid || !active() || !apps.size) return;
  const cur = (location.hash.match(/^#\/spice\/([^?/]+)/) || [])[1];
  const home = mid.querySelector('.tb-home');
  for (const a of apps.values()) {
    const el = document.createElement('a');
    el.className = 'tb-home spice-navlink custom-navlink' + (cur === a.name ? ' on' : '');
    el.href = '#/spice/' + encodeURIComponent(a.name);
    el.title = a.title;
    el.setAttribute('aria-label', a.title);
    el.innerHTML = cur === a.name && a.activeIcon ? iconHtml(a.activeIcon, 24) : a.icon ? iconHtml(a.icon, 24) : icon('sparkle');
    (home ? home.after(el) : mid.prepend(el));
  }
}
/** Registers a custom app: its code is run once, its render() is kept for its page. */
export function addApp(name, meta, code, css) {
  const fn = runApp(name, code);
  if (css) { const st = document.createElement('style'); st.className = 'spice-app-css'; st.dataset.app = name; st.textContent = css; document.head.appendChild(st); }
  apps.set(name, { name, title: brandless(meta.title || name), icon: meta.icon || '', activeIcon: meta.activeIcon || meta.icon || '', render: fn });
  S().Config.custom_apps.push(name);
  navLinks();
}
export function addBuiltinApp(name, meta, render) {
  apps.set(name, { name, title: meta.title || name, icon: meta.icon || '', activeIcon: meta.activeIcon || meta.icon || '', render, builtin: true });
  navLinks();
}
function runApp(name, code) {
  // inside a function the app's own names (const react …) cannot clash with another app's
  const key = '__spiceApp_' + Math.random().toString(36).slice(2);
  let out = null;
  window[key] = (f) => { out = f; };
  try {
    const s = document.createElement('script');
    s.textContent = `window[${JSON.stringify(key)}](function(){\n${code}\n;return typeof render==="function"?render:(typeof window.render==="function"?window.render:undefined);});\n//# sourceURL=spicetify-app/${encodeURIComponent(name)}/index.js`;
    document.head.appendChild(s);
    s.remove();
  } finally { delete window[key]; }
  if (!out) return null;
  try { return out(); } catch (e) { console.error('[Spicetify] app failed to start', name, e); return null; }
}
export function appNames() { return [...apps.values()]; }
/** The page of a custom app: called by app.js after the page's element is on screen. */
export function mountApp(box, name) {
  unmountApp();
  const a = apps.get(name);
  if (!a) { box.innerHTML = `<p class="muted empty">${escH(B.t('spiceAppMissing'))}</p>`; return; }
  box.classList.add('spice-approot');
  if (a.builtin) { a.render(box); appRoot = { unmount: () => (box.innerHTML = '') }; return; }
  if (!a.render || !window.ReactDOM) { box.innerHTML = `<p class="muted empty">${escH(B.t('spiceAppFail'))}</p>`; return; }
  try {
    appRoot = window.ReactDOM.createRoot(box);
    appRoot.render(window.React.createElement(Boundary, { name }, window.React.createElement(a.render)));
  } catch (e) {
    console.error(e);
    box.textContent = B.t('spiceAppFail') + ' ' + e.message;
  }
}
export function unmountApp() { if (appRoot) { try { appRoot.unmount(); } catch {} appRoot = null; } }
let Boundary = null;

// ---------- extensions ----------
function loadScript(src, mod = false, el = null) {
  return new Promise((res, rej) => {
    const s = el || document.createElement('script');
    s.src = src;
    if (mod) s.type = 'module';
    s.onload = () => res();
    s.onerror = () => rej(new Error('script ' + src));
    document.head.appendChild(s);
  });
}
/** Runs the code of an installed extension the way Spicetify does: as a script of its own in the page. */
let realS = null; // the full Spicetify object; window.Spicetify is only swapped for the shell while a script's first pass runs
let extChain = Promise.resolve();
export function runExtension(name, code) {
  const job = extChain.then(() => runOne(name, code));
  extChain = job.catch(() => {});
  return job;
}
async function runOne(name, code) {
  // module files (import/export, top-level await) are not always named .mjs: a classic parse tells
  let mod = /\.mjs$/i.test(name);
  if (!mod && /\b(?:import|export|await)\b/.test(code)) { try { new Function(code); } catch (e) { mod = e instanceof SyntaxError; } }
  // the first pass ends with the script's last line: promise callbacks right after it already see the full object
  const end = mod ? '' : '\n;window.__spiceFirstEnd&&window.__spiceFirstEnd();';
  const url = URL.createObjectURL(new Blob([code + end + `\n//# sourceURL=spicetify-ext/${encodeURIComponent(name)}`], { type: 'text/javascript' }));
  realS.Config.extensions.push(name);
  // In the original an extension's first lines run while Spicetify is still starting: only the player object and a few
  // empty namespaces exist, so extensions wait (setTimeout) and declare their classes first. Only this script, and only
  // during its first pass (document.currentScript is it), sees that shell; everything else always sees the full object.
  const el = document.createElement('script');
  firstPass = { el, shell: early(realS) };
  try {
    await loadScript(url, mod, el);
  } catch (e) {
    console.error('[Spicetify] extension failed', name, e);
  } finally {
    firstPass = null;
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
let firstPass = null;
function exposeSpicetify() {
  Object.defineProperty(window, '__spiceFirstEnd', { configurable: true, value: () => { if (firstPass) firstPass.done = true; } });
  Object.defineProperty(window, 'Spicetify', {
    configurable: true,
    get: () => (firstPass && !firstPass.done && document.currentScript === firstPass.el ? firstPass.shell : realS),
    set: () => {}
  });
}
function early(r) {
  // In the original the extensions load once React and the platform are up, but Cosmos comes a moment later:
  // extensions that wait for it ("if (!Spicetify.CosmosAsync) retry") declare their classes first, everything else runs at once
  return new Proxy(r, { get: (o, k) => (k === 'CosmosAsync' ? undefined : o[k]), has: (o, k) => k !== 'CosmosAsync' && k in o });
}
const S = () => window.Spicetify;

let reactP = null;
function loadReact() {
  return (reactP ||= (async () => {
    if (!window.React) await loadScript('vendor/react/react.production.min.js');
    if (!window.ReactDOM) await loadScript('vendor/react/react-dom.production.min.js');
    if (!window.ReactDOMServer) await loadScript('vendor/react/react-dom-server-legacy.browser.production.min.js').catch(() => {});
  })());
}

/**
 * Starts Spicetify: the API object first (extensions look for it), then the files the person installed.
 * bridge: what Streyn lends the API. on: whether Spicetify is on right now (Green + switch).
 */
export async function bootSpice(bridge, on, needReact = true) {
  if (started) return window.Spicetify;
  B = bridge;
  isOn = on;
  if (needReact) await loadReact();
  RC = buildComponents();
  if (window.React) {
    const R = window.React;
    Boundary = class extends R.Component {
      constructor(p) { super(p); this.state = { err: null }; }
      static getDerivedStateFromError(err) { return { err }; }
      componentDidCatch(e) { console.error('[Spicetify] app crashed', this.props.name, e); }
      render() { return this.state.err ? R.createElement('p', { className: 'muted empty' }, B.t('spiceAppCrash') + ' ' + (this.state.err?.message || '')) : this.props.children; }
    };
  }
  realS = makeSpicetify();
  exposeSpicetify();
  // apps that look into the original's webpack modules find an empty module list instead of crashing on a missing one
  if (!window.webpackChunkclient_web) {
    const req = () => ({});
    req.m = {};
    req.e = () => Promise.resolve();
    window.webpackChunkclient_web = { push: (chunk) => (typeof chunk?.[2] === 'function' ? chunk[2](req) : undefined) };
  }
  started = true;
  const p = B.player;
  ['change', 'state'].forEach((ev) => p.addEventListener(ev, syncSoon));
  p.addEventListener('time', () => { if (data) { data.position = Math.round((p.position || 0) * 1000); data.timestamp = Date.now(); } });
  addEventListener('hashchange', () => setTimeout(() => { if (active()) { routeChanged(); navLinks(); } }));
  appPath = locNow().pathname;
  refreshActive();
  return window.Spicetify;
}
export const spiceStarted = () => started;
export { iconHtml, URI, sleep };
