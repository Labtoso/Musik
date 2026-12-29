// Bringing over what Spotify knows about a listener: from the account (Web API) or from the data
// download (the ZIP Spotify mails on request). Everything is turned into the parts of a Streyn
// algorithm file, so the server takes it the same way as an exported file: nothing is deleted,
// nothing counts twice.

/** Where the data download is asked for (the extended history holds every play since the account began). */
export const SP_PRIVACY_URL = 'https://www.spotify.com/account/privacy/';

const SP_ID = /^[A-Za-z0-9]{10,40}$/;
const idOfUri = (uri, kind = 'track') => {
  const m = new RegExp(`^spotify:${kind}:([A-Za-z0-9]{10,40})$`).exec(String(uri || ''));
  return m ? m[1] : '';
};
const lower = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const nameKey = (artist, title) => lower(String(artist || '').split(',')[0]) + '|' + lower(title);

/** An id for a song the download names without its Spotify id: never shaped like a real one. */
function looseId(artist, title) {
  let h = 2166136261;
  for (const c of nameKey(artist, title)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
  return 'x-' + h.toString(36);
}

/** A song in the shape the app keeps of songs from other platforms. */
export function spSong({ id, title, artist, album = '', duration = 0, cover = '' }) {
  const real = SP_ID.test(id || '');
  const ext_id = real ? id : looseId(artist, title);
  const url = real ? `https://open.spotify.com/track/${id}` : '';
  return {
    id: 'spotify:' + ext_id,
    title: String(title || '').slice(0, 300),
    artist: String(artist || '').slice(0, 300),
    album: String(album || '').slice(0, 300),
    duration: Math.max(0, Math.round(duration || 0)),
    cover: cover || '',
    source: 'spotify',
    ext_id,
    url,
    ext: { source: 'spotify', player: 'ytfind', id: ext_id, url }
  };
}
const fromApiTrack = (t) =>
  t && t.type !== 'episode' && t.id
    ? spSong({
        id: t.id,
        title: t.name,
        artist: (t.artists || []).map((a) => a.name).join(', '),
        album: t.album?.name || '',
        duration: (t.duration_ms || 0) / 1000,
        cover: t.album?.images?.[1]?.url || t.album?.images?.[0]?.url || ''
      })
    : null;
const bestImg = (images) => (images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || '';

// ---------- reading the download ----------

/** The files inside a ZIP, each read only when asked (the history can be large). */
async function zipEntries(file) {
  const size = file.size;
  const tail = new DataView(await file.slice(Math.max(0, size - 65_557), size).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('sp_bad_zip');
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true);
  const cdOff = tail.getUint32(eocd + 16, true);
  if (cdOff + cdSize > size) throw new Error('sp_bad_zip');
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const out = [];
  for (let p = 0, n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true);
    const csize = cd.getUint32(p + 20, true);
    const nlen = cd.getUint16(p + 28, true);
    const xlen = cd.getUint16(p + 30, true);
    const clen = cd.getUint16(p + 32, true);
    const local = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    out.push({
      name,
      async text() {
        const head = new DataView(await file.slice(local, local + 30).arrayBuffer());
        if (head.getUint32(0, true) !== 0x04034b50) throw new Error('sp_bad_zip');
        const start = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const raw = file.slice(start, start + csize);
        if (method === 0) return raw.text();
        if (method !== 8) throw new Error('sp_bad_zip');
        if (typeof DecompressionStream !== 'function') throw new Error('sp_no_unzip');
        return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      }
    });
  }
  return out;
}

/** What a file of the download is, by its name. */
function kindOf(name) {
  const base = String(name).split('/').pop();
  if (/^Streaming_History_Audio_.*\.json$/i.test(base) || /^endsong_\d+\.json$/i.test(base)) return 'extended';
  if (/^StreamingHistory_?music_?\d*\.json$/i.test(base) || /^StreamingHistory\d+\.json$/i.test(base)) return 'basic';
  if (/^YourLibrary\.json$/i.test(base)) return 'library';
  if (/^Playlist\d*\.json$/i.test(base)) return 'playlists';
  if (/^Marquee\.json$/i.test(base)) return 'marquee';
  return '';
}

/** The picked files (ZIPs and/or single JSON files) → the readable parts, as { kind, name, text() }. */
export async function downloadFiles(files) {
  const out = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name) || f.type === 'application/zip') {
      for (const e of await zipEntries(f)) if (kindOf(e.name)) out.push({ kind: kindOf(e.name), name: e.name, text: () => e.text() });
    } else if (kindOf(f.name)) {
      out.push({ kind: kindOf(f.name), name: f.name, text: () => f.text() });
    }
  }
  return out;
}

const parse = async (e) => {
  try {
    return JSON.parse(await e.text());
  } catch (err) {
    if (err.message === 'sp_no_unzip') throw err;
    return null;
  }
};

/** One play of the history → a play in the algorithm file, or null when it says nothing. */
function playOf({ ts, ms, title, artist, album, id, done, skipped, reason, length }) {
  if (!title || !artist || !Number.isFinite(ts) || ts <= 0) return null;
  const played = Math.max(0, ms / 1000);
  let kind;
  if (done || (length && played >= length * 0.9)) kind = 'complete';
  else if (skipped || played < 30) {
    // the player gave up on its own (error, app closed): no choice of the listener
    if (/error|unexpected|unknown/.test(reason || '')) return null;
    kind = 'skip';
  } else kind = length ? 'partial' : played >= 90 && reason == null ? 'complete' : 'partial';
  const len = Math.round(length || (kind === 'complete' ? played : 0));
  return { ts, kind, played: Math.round(kind === 'complete' && len ? Math.min(played, len) : played), length: len, song: spSong({ id, title, artist, album, duration: len }) };
}

/**
 * The data download → parts of an algorithm file.
 * Extended history: every play with skips and how it ended. The year history of the account data
 * is used only when the extended one is missing (it is a part of it, timed to the minute).
 */
export async function fromDownload(entries, { onStep } = {}) {
  const by = (k) => entries.filter((e) => e.kind === k);
  const ids = new Map(); // name key → Spotify id, for files that only name the songs
  const res = { plays: [], likes: [], follows: [], imported: [], artists: [], banned: [], skippedPods: 0, privatePlays: 0, files: entries.length };

  const lib = by('library').length ? await parse(by('library')[0]) : null;
  if (lib) {
    for (const x of lib.tracks || []) {
      const id = idOfUri(x.uri);
      if (id) ids.set(nameKey(x.artist, x.track), id);
    }
  }

  const ext = by('extended');
  for (let i = 0; i < ext.length; i++) {
    onStep?.('history', i + 1, ext.length);
    const list = await parse(ext[i]);
    if (!Array.isArray(list)) continue;
    for (const x of list) {
      if (!x.master_metadata_track_name) {
        if (x.episode_name || x.audiobook_title) res.skippedPods++;
        continue;
      }
      // Spotify itself learns nothing from a private session
      if (x.incognito_mode) {
        res.privatePlays++;
        continue;
      }
      const id = idOfUri(x.spotify_track_uri);
      if (id) ids.set(nameKey(x.master_metadata_album_artist_name, x.master_metadata_track_name), id);
      const p = playOf({
        ts: Date.parse(x.ts),
        ms: Number(x.ms_played) || 0,
        title: x.master_metadata_track_name,
        artist: x.master_metadata_album_artist_name,
        album: x.master_metadata_album_album_name,
        id,
        done: x.reason_end === 'trackdone',
        skipped: x.skipped === true,
        reason: x.reason_end || ''
      });
      if (p) res.plays.push(p);
    }
  }
  if (!ext.length) {
    const basic = by('basic');
    for (let i = 0; i < basic.length; i++) {
      onStep?.('history', i + 1, basic.length);
      const list = await parse(basic[i]);
      if (!Array.isArray(list)) continue;
      for (const x of list) {
        // "2024-03-01 18:22" in UTC
        const ts = Date.parse(String(x.endTime || '').replace(' ', 'T') + ':00Z');
        const p = playOf({ ts, ms: Number(x.msPlayed) || 0, title: x.trackName, artist: x.artistName, id: ids.get(nameKey(x.artistName, x.trackName)) || '', reason: null });
        if (p) res.plays.push(p);
      }
    }
  }

  if (lib) {
    // liked songs keep the order of the file, newest first like in the library
    const now = Date.now();
    (lib.tracks || []).forEach((x, i) => {
      if (!x.track || !x.artist) return;
      res.likes.push({ ts: now - i * 1000, song: spSong({ id: idOfUri(x.uri), title: x.track, artist: x.artist, album: x.album }) });
    });
    for (const a of lib.artists || []) {
      const id = idOfUri(a.uri, 'artist');
      if (id && a.name) res.follows.push({ kind: 'spotify', ref: id, name: a.name, cover: '' });
    }
    const albums = new Map();
    for (const a of lib.albums || []) if (a.artist) albums.set(a.artist, (albums.get(a.artist) || 0) + 1);
    for (const [name, n] of albums) res.artists.push({ name, albums: n });
    for (const x of lib.bannedTracks || []) if (x.track && x.artist) res.banned.push({ title: x.track, artist: x.artist });
  }

  for (const e of by('marquee')) {
    const list = await parse(e);
    for (const x of Array.isArray(list) ? list : []) if (x.artistName && x.segment) res.artists.push({ name: x.artistName, segment: x.segment });
  }

  for (const e of by('playlists')) {
    const j = await parse(e);
    for (const pl of j?.playlists || []) {
      const songs = (pl.items || [])
        .map((it) => it.track)
        .filter((t) => t?.trackName && t?.artistName)
        .map((t) => {
          const s = spSong({ id: idOfUri(t.trackUri) || ids.get(nameKey(t.artistName, t.trackName)) || '', title: t.trackName, artist: t.artistName, album: t.albumName });
          return { source: 'spotify', id: s.ext_id, title: s.title, artist: s.artist, album: s.album, duration: 0, cover: '', url: s.url };
        });
      if (!pl.name || !songs.length) continue;
      res.imported.push({ source: 'spotify', name: String(pl.name).slice(0, 200), url: '', cover: '', meta: { description: pl.description || '', owner: '', followers: 0, total: songs.length, duration: 0 }, songs });
    }
  }
  res.plays.sort((a, b) => b.ts - a.ts);
  return res;
}

// ---------- reading the account ----------

/** Spotify's own lists and the library of the signed in account → parts of an algorithm file. */
export async function fromAccount(sp, want, { onStep, playlistOf, skipUrls = new Set() } = {}) {
  const res = { plays: [], likes: [], follows: [], imported: [], artists: [], tracks: [] };
  const call = async (path) => {
    for (let n = 0; ; n++) {
      try {
        return await sp.api(path);
      } catch (e) {
        // too many calls: wait a moment and go on
        if (e.message === 'spotify_429' && n < 5) await new Promise((r) => setTimeout(r, 1500 * (n + 1)));
        else throw e;
      }
    }
  };
  const pages = async (path, pick = (j) => j) => {
    const out = [];
    let next = path;
    for (let n = 0; next && n < 400; n++) {
      const j = pick(await call(next.replace('https://api.spotify.com/v1', '')));
      out.push(...(j?.items || []));
      next = j?.next;
    }
    return out;
  };

  if (want.top) {
    onStep?.('top');
    const artists = new Map();
    const tracks = new Map();
    for (const range of ['short', 'medium', 'long']) {
      for (const off of [0, 49]) {
        const a = await call(`/me/top/artists?time_range=${range}_term&limit=50&offset=${off}`).catch((e) => {
          if (e.message === 'spotify_forbidden' || e.message === 'spotify_login') throw e;
          return null;
        });
        (a?.items || []).forEach((x, i) => {
          if (!x?.id) return;
          const cur = artists.get(x.id) || { name: x.name, id: x.id, cover: bestImg(x.images), genres: x.genres || [], top: {} };
          if (cur.top[range] == null) cur.top[range] = off + i;
          artists.set(x.id, cur);
        });
        const t = await call(`/me/top/tracks?time_range=${range}_term&limit=50&offset=${off}`).catch(() => null);
        (t?.items || []).forEach((x, i) => {
          const song = fromApiTrack(x);
          if (!song) return;
          const cur = tracks.get(song.id) || { song, top: {} };
          if (cur.top[range] == null) cur.top[range] = off + i;
          tracks.set(song.id, cur);
        });
        if ((a?.items || []).length < 50) break;
      }
    }
    res.artists.push(...artists.values());
    res.tracks.push(...tracks.values());
  }
  if (want.recent) {
    onStep?.('recent');
    const j = await call('/me/player/recently-played?limit=50').catch(() => null);
    for (const x of j?.items || []) {
      const song = fromApiTrack(x.track);
      const ts = Date.parse(x.played_at);
      // Spotify lists a song here once it played 30 seconds: counted like a play to the end
      if (song && Number.isFinite(ts)) res.plays.push({ ts, kind: 'complete', played: song.duration, length: song.duration, song });
    }
  }
  if (want.likes) {
    onStep?.('likes');
    for (const x of await pages('/me/tracks?limit=50')) {
      const song = fromApiTrack(x.track);
      const ts = Date.parse(x.added_at);
      if (song) res.likes.push({ ts: Number.isFinite(ts) ? ts : Date.now(), song });
    }
  }
  if (want.follows) {
    onStep?.('follows');
    for (const a of await pages('/me/following?type=artist&limit=50', (j) => j?.artists)) {
      if (a?.id && a.name) res.follows.push({ kind: 'spotify', ref: a.id, name: a.name, cover: bestImg(a.images) });
    }
    const albums = new Map();
    for (const x of await pages('/me/albums?limit=50')) {
      const a = x?.album?.artists?.[0];
      if (a?.name) albums.set(a.name, { name: a.name, id: a.id || '', albums: (albums.get(a.name)?.albums || 0) + 1 });
    }
    res.artists.push(...albums.values());
  }
  if (want.playlists && playlistOf) {
    const mine = (await pages('/me/playlists?limit=50')).filter((p) => p?.id);
    for (let i = 0; i < mine.length; i++) {
      onStep?.('playlists', i + 1, mine.length);
      const url = `https://open.spotify.com/playlist/${mine[i].id}`;
      if (skipUrls.has(url)) continue;
      const d = await playlistOf(mine[i].id, url).catch((e) => {
        if (e.message === 'spotify_login') throw e;
        return null;
      });
      if (!d?.items?.length) continue;
      res.imported.push({
        source: 'spotify',
        name: String(d.name || mine[i].name || 'Playlist').slice(0, 200),
        url,
        cover: d.cover || '',
        meta: d.meta || {},
        songs: d.items.map((it) => ({ source: 'spotify', id: it.ext_id, title: it.title, artist: it.artist, album: it.album || '', duration: it.duration || 0, cover: it.cover || '', url: it.url || '' }))
      });
    }
  }
  return res;
}

// ---------- sending ----------

/**
 * Sends what was read to the server in pieces small enough for one request each and adds up the
 * answers. `send(parts, body)` posts one piece.
 */
export async function sendToServer(r, send, { onStep } = {}) {
  const sum = {};
  const add = (o) => {
    for (const [k, v] of Object.entries(o || {})) if (typeof v === 'number') sum[k] = (sum[k] || 0) + v;
  };
  const head = { format: 'streyn-algo', version: 1 };
  const spotifyPart = r.artists?.length || r.tracks?.length ? { artists: r.artists || [], tracks: r.tracks || [] } : null;
  if (r.likes.length || r.follows.length || spotifyPart) {
    const body = { ...head };
    const parts = [];
    if (r.likes.length) (body.likes = { own: [], catalog: r.likes }), parts.push('likes');
    if (r.follows.length) (body.library = { playlists: [], imported: [], follows: r.follows }), parts.push('library');
    if (spotifyPart) (body.spotify = spotifyPart), parts.push('spotify');
    add(await send(parts, body));
  }
  for (let i = 0; i < r.imported.length; i += 25) {
    onStep?.('send', Math.min(i + 25, r.imported.length), r.imported.length);
    add(await send(['library'], { ...head, library: { playlists: [], imported: r.imported.slice(i, i + 25), follows: [] } }));
  }
  const N = 15000;
  for (let i = 0; i < r.plays.length; i += N) {
    onStep?.('send', Math.min(i + N, r.plays.length), r.plays.length);
    add(await send(['history'], { ...head, history: { plays: r.plays.slice(i, i + N) } }));
  }
  return sum;
}

/** Songs hidden on Spotify → entries of the taste exclusions (same shape the app writes). */
export function bannedToExclusions(banned, have = [], keyOf = (b) => nameKey(b.artist, b.title)) {
  const keys = new Set(have.map((x) => x.key));
  const add = [];
  for (const b of banned) {
    const key = keyOf(b);
    if (keys.has(key)) continue;
    keys.add(key);
    add.push({ id: null, key, title: b.title, artist: b.artist });
  }
  return add;
}

export const _test = { playOf, kindOf, looseId, zipEntries, nameKey };
