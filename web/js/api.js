// Server connection, login token and JSON helpers.
const KEY = 'musik.conn';

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

export const conn = load(); // { server, token, user }

export function saveConn() {
  try {
    localStorage.setItem(KEY, JSON.stringify(conn));
  } catch {}
}

export function normalizeServer(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    // a public domain name without a port is reached through a reverse proxy: use https so the token is not sent in clear text.
    // IPs, names without a dot, LAN suffixes (.local, .lan, …) and anything with an explicit port stay on http
    let lanOrPort = true;
    try {
      const h = new URL('http://' + s);
      // an explicit port counts even when it is the default one (h.port is empty for :80)
      const explicitPort = /:\d+$/.test(s.split(/[/?#]/)[0].split('@').pop());
      lanOrPort = !!h.port || explicitPort || !/\.[a-z]{2,}$/i.test(h.hostname) || /\.(local|lan|home|internal|localdomain|home\.arpa|fritz\.box)$/i.test(h.hostname);
    } catch {}
    s = (lanOrPort ? 'http://' : 'https://') + s;
  }
  try {
    const u = new URL(s);
    if (!u.port && u.protocol === 'http:' && !/\.[a-z]{2,}$/i.test(u.hostname)) u.port = '8484';
    return u.origin;
  } catch {
    return '';
  }
}

/** True when this page is served by a Streyn server itself (browser use). */
/** The answer of /api/info from the check below, so the start does not ask twice. */
export let sameInfo = null;
export async function detectSameOrigin() {
  if (!/^https?:$/.test(location.protocol) || location.hostname === 'appassets.androidplatform.net') return null;
  try {
    const r = await fetch(location.origin + '/api/info', { cache: 'no-store' });
    const j = await r.json();
    if (j.app === 'musik') sameInfo = j;
    return j.app === 'musik' ? location.origin : null;
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

export async function api(method, path, body, { server = conn.server, token = conn.token, timeout = 15000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  let data = null;
  try {
    try {
      res = await fetch(server + path, {
        method,
        signal: ctrl.signal,
        headers: {
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch {
      throw new ApiError(0, 'offline');
    }
    // the time limit covers the body too: an answer whose body never ends counts as offline, not as an empty success
    try {
      data = await res.json();
    } catch {
      if (ctrl.signal.aborted) throw new ApiError(0, 'offline');
    }
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    // only a refused answer for the session in use signs out: a late answer of an earlier session must not end the new one
    if (res.status === 401 && token && path !== '/api/login' && token === conn.token && server === conn.server) onUnauthorized();
    throw new ApiError(res.status, data?.error || 'error');
  }
  return data;
}

export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

/** Streaming quality from the settings (auto, low, normal, high, veryhigh), sent along with YouTube streams. */
export const audioPrefs = { q: 'auto' };
/** Like the Msik bot: the server finds the song on YouTube and streams its sound */
export function ytSongUrl(t) {
  const q = new URLSearchParams({ title: t.title || '', artist: t.artist || '', duration: String(Math.round(t.duration || 0)), t: conn.token, q: audioPrefs.q });
  return `${conn.server}/api/ytsong?${q}`;
}
export function ytAudioUrl(vid) {
  return `${conn.server}/api/ytaudio/${encodeURIComponent(vid)}?t=${conn.token}&q=${audioPrefs.q}`;
}
/** The sound of a podcast episode, passed on by the server (seeking, equalizer and the phone player work like with songs). */
export function podAudioUrl(show, ep) {
  return `${conn.server}/api/podcasts/audio/${encodeURIComponent(show)}/${encodeURIComponent(ep)}?t=${conn.token}`;
}
/** Pictures of podcast shows and episodes, kept on this device so a queue reloaded later still has them. */
const PODART_KEY = 'musik.podArt';
export const podArt = (() => {
  // a damaged entry (valid JSON of the wrong shape) must not stop the app from starting
  try {
    const l = JSON.parse(localStorage.getItem(PODART_KEY) || '[]');
    return new Map(Array.isArray(l) ? l.filter((x) => Array.isArray(x) && x.length === 2) : []);
  } catch {
    return new Map();
  }
})();
let podArtTimer = 0;
export function keepPodArt(id, url) {
  if (!url || podArt.get(id) === url) return;
  podArt.delete(id);
  podArt.set(id, url);
  clearTimeout(podArtTimer);
  podArtTimer = setTimeout(() => {
    try {
      localStorage.setItem(PODART_KEY, JSON.stringify([...podArt].slice(-600)));
    } catch {}
  }, 500);
}
export function streamUrl(id) {
  return `${conn.server}/api/stream/${id}?t=${conn.token}`;
}
/** Cover URLs of songs from other platforms, keyed by their string id (e.g. "yt:abc"). */
export const extCovers = new Map();
export function coverUrl(id) {
  if (typeof id === 'string') {
    const c = extCovers.get(id);
    if (c) return c;
    const pc = podArt.get(id);
    if (pc) return pc;
    // YouTube songs always have a picture under their video id, also when none was stored with them
    const yt = /^(youtube|ytmusic):([\w-]{11})$/.exec(id);
    return yt ? `https://i.ytimg.com/vi/${yt[2]}/hqdefault.jpg` : '';
  }
  return `${conn.server}/api/cover/${id}?t=${conn.token}`;
}

/** Upload one file with progress callback. */
export function upload(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${conn.server}/api/upload?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('Authorization', 'Bearer ' + conn.token);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let j = null;
      try {
        j = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(j);
      else reject(new ApiError(xhr.status, j?.error || 'error'));
    };
    xhr.onerror = () => reject(new ApiError(0, 'offline'));
    xhr.send(file);
  });
}

/** Where the sound goes (desktop and browser): every audio element and audio graph registers here. */
export const audioOut = {
  id: '',
  targets: new Set(),
  add(x) {
    this.targets.add(x);
    if (this.id) x.setSinkId?.(this.id).catch(() => {});
  },
  /** Switches every audio target; on a refused switch (device gone) all go back to the previous output and it throws. */
  async set(id) {
    const prev = this.id;
    const next = id || '';
    try {
      for (const x of this.targets) await x.setSinkId?.(next);
    } catch (e) {
      for (const x of this.targets) await x.setSinkId?.(prev).catch(() => {});
      throw e;
    }
    this.id = next;
  }
};
