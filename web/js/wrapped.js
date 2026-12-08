// Streyn Wrapped: the yearly look back as a full-screen story in the style of this year's big
// streaming recaps: dark stories with glowing, moving sound waves, a wide display font, a "Next"
// button at the bottom left and "Share this story" on every story. Stories move on with Next, a tap
// on the right, a swipe up or the arrow keys; back with the chevron, a tap on the left or a swipe down.
import { conn, get, coverUrl } from './api.js';
import { extTrack } from './sources.js';
import { t, getLang } from './i18n.js';
import { icon } from './icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const tz = () => -new Date().getTimezoneOffset();
const loc = () => (getLang() === 'de' ? 'de-DE' : 'en-US');
const num = (n) => Number(n || 0).toLocaleString(loc());
// the colour of the words and of the glow, one per story, like the original
const ACCENTS = { lav: '#a99cff', coral: '#ff8c7a', lime: '#c4f26a', sky: '#8fc8ff' };
const FONT = "'Streyn Wide', 'Streyn Inter', system-ui, sans-serif";

let yearsLoad = null;
/** Years with enough plays for a Wrapped (cached a few minutes). */
export function wrappedYears() {
  if (!yearsLoad || Date.now() - yearsLoad.at > 5 * 60 * 1000) yearsLoad = { at: Date.now(), p: get('/api/wrapped/years?tz=' + tz()).catch(() => []) };
  return yearsLoad.p;
}
export function dropWrappedYears() {
  yearsLoad = null;
}
/** The Wrapped that fits right now: December = this year, January = last year, else none. */
export function seasonYear(now = new Date()) {
  if (now.getMonth() === 11) return now.getFullYear();
  if (now.getMonth() === 0) return now.getFullYear() - 1;
  return null;
}

const trackOf = (x) => (!x ? null : x.track ? x.track : x.ext ? extTrack(x.ext) : null);
// own files without a picture have none: the placeholder instead of a broken image
const art = (tr) => (!tr || (!tr.ext && !tr.has_cover) ? '' : coverUrl(tr.id) || '');
const fmtDate = (d) => {
  try {
    return new Date(d + 'T12:00:00').toLocaleDateString(loc(), { day: 'numeric', month: 'long' });
  } catch {
    return d;
  }
};
const fmtTime = (hm) => {
  const [h, m] = String(hm || '').split(':').map(Number);
  if (!Number.isFinite(h)) return '';
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(loc(), { hour: 'numeric', minute: '2-digit' });
};
const img = (url, cls = '') => (url ? `<img class="${cls}" alt="" src="${esc(url)}" onerror="this.classList.add('wr-ph');this.removeAttribute('src')">` : `<div class="${cls} wr-ph">${icon('note')}</div>`);
const fx = (kind) => `<div class="wr-fx ${kind}"><i></i><i></i><i></i><i></i></div>`;

/** Every story: { key, accent, fx, html, music (a song), card (what its share picture shows) }. */
function stories(w, name) {
  const out = [];
  const songs = (w.topSongs || []).map((x) => ({ tr: trackOf(x), plays: x.plays, first: x.first })).filter((x) => x.tr);
  const artists = (w.topArtists || []).map((a) => ({ ...a, tr: trackOf(a.song) }));
  const albums = (w.topAlbums || []).map((a) => ({ ...a, tr: trackOf(a.song) }));
  const genres = (w.genres || []).map((g) => ({ ...g, name: t('g_' + g.key), tr: trackOf(g.song) }));
  const add = (s) => out.push(s);

  add({
    key: 'intro', accent: 'lav', fx: 'arcs', music: songs[0]?.tr,
    html: `<div class="wr-mid"><div class="wr-k wr-in">${esc(t('wrHello', { name }))}</div><div class="wr-h1 wr-in d1">${esc(w.year)}<br>Wrapped</div><div class="wr-p wr-in d2">${esc(t('wrIntroSub'))}</div></div>`,
    card: { kicker: t('wrHello', { name }), big: `${w.year} Wrapped` }
  });
  const f = trackOf(w.firstSong);
  if (f) {
    add({
      key: 'first', accent: 'coral', fx: 'swirl', music: f,
      html: `<div class="wr-mid"><div class="wr-k wr-in">${esc(t('wrFirstK'))}</div>${img(art(f), 'wr-cover wr-pop d1')}<div class="wr-h2 wr-in d2">${esc(fmtDate(w.firstSong.date))}<br>${esc(fmtTime(w.firstSong.time))}</div><div class="wr-p wr-in d3">${esc(t('wrFirstSub', { title: f.title, artist: f.artist }))}</div></div>`,
      card: { kicker: t('wrFirstK'), big: `${fmtDate(w.firstSong.date)} ${fmtTime(w.firstSong.time)}`, sub: `${f.title} · ${f.artist}`, pic: art(f) }
    });
  }
  add({
    key: 'minutes', accent: 'lime', fx: 'arcs',
    html: `<div class="wr-mid"><div class="wr-k wr-in">${esc(t('wrMinIntro'))}</div><div class="wr-num wr-in d1" data-count="${w.minutes}">0</div><div class="wr-h3 wr-in d1">${esc(t('wrMinutes'))}</div><div class="wr-p wr-in d2">${esc(t('wrMinDays', { days: w.days }))}${w.topDay?.minutes ? ' ' + esc(t('wrTopDay', { date: fmtDate(w.topDay.date), min: num(w.topDay.minutes) })) : ''}</div></div>`,
    card: { kicker: t('wrMinIntro'), big: num(w.minutes), sub: t('wrMinutes') }
  });
  if (genres.length) {
    add({
      key: 'genres', accent: 'coral', fx: 'swirl',
      html: `<div class="wr-mid"><div class="wr-h2 wr-in">${esc(t(w.genreCount === 1 ? 'wrGenreJump1' : 'wrGenreJump', { n: w.genreCount }))}</div><div class="wr-p wr-in d1">${esc(t('wrGenreJoke'))}</div></div>`,
      card: { big: t(w.genreCount === 1 ? 'wrGenreJump1' : 'wrGenreJump', { n: w.genreCount }) }
    });
    add({
      key: 'genretop', accent: 'coral', fx: 'swirl', rows: genres.map((g) => g.tr), music: genres[0].tr,
      html: `<div class="wr-top"><div class="wr-k c wr-in">${esc(t('wrGenreTop'))}</div>${rows(genres.map((g) => ({ title: g.name, play: !!g.tr })))}</div>`,
      card: { kicker: t('wrGenreTop'), list: genres.map((g) => g.name) }
    });
  }
  if (albums.length) {
    add({
      key: 'crate', accent: 'sky', fx: 'blobs',
      html: `<div class="wr-mid"><div class="wr-crate wr-pop">${albums.slice().reverse().map((a, i) => `<div class="wr-rec" style="--i:${albums.length - 1 - i}">${img(art(a.tr), 'wr-rec-img')}</div>`).join('')}<div class="wr-rec wr-rec-year" style="--i:-1"><b>${esc(w.year)}</b></div></div><div class="wr-swipe wr-in d1">${icon('back')}${esc(t('wrSwipe'))}${icon('back', 'fwd')}</div><div class="wr-h3 wr-in d2">${t('wrAlbums', { n: `<b>${num(w.albums)}</b>` })}</div><div class="wr-p wr-in d3">${esc(t('wrAlbumsSub'))}</div></div>`,
      card: { kicker: t('wrTopAlbums'), big: num(w.albums), sub: t('wrAlbumsWord'), pic: art(albums[0].tr) }
    });
    add({
      key: 'albums', accent: 'lav', fx: 'blobs', music: albums[0].tr,
      html: `<div class="wr-top"><div class="wr-k c wr-in">${esc(t('wrTopAlbums'))}</div><div class="wr-collage">${albums.map((a, i) => img(art(a.tr), `wr-col c${i} wr-pop d${i + 1}`)).join('')}</div><ol class="wr-small">${albums.map((a, i) => `<li class="wr-in d${i + 1}"><span>${i + 1}</span><span><b>${esc(a.name)}</b><small>${esc(a.artist)}</small></span></li>`).join('')}</ol></div>`,
      card: { kicker: t('wrTopAlbums'), list: albums.map((a) => a.name), pic: art(albums[0].tr) }
    });
  }
  if (songs[0]) {
    const s = songs[0];
    add({
      key: 'topsong', accent: 'lime', fx: 'arcs', music: s.tr,
      html: `<div class="wr-mid"><div class="wr-k wr-in">${esc(t('wrTopSong', { year: w.year }))}</div>${img(art(s.tr), 'wr-cover glow wr-pop d1')}<div class="wr-h2 wr-in d2">${esc(s.tr.title)}</div><div class="wr-p wr-in d2">${esc(s.tr.artist)}</div><div class="wr-p dim wr-in d3">${esc(t('wrPlayed', { n: num(s.plays), date: fmtDate(s.first) }))}</div></div>`,
      card: { kicker: t('wrTopSong', { year: w.year }), big: s.tr.title, sub: `${s.tr.artist} · ${t('wrTimes', { n: num(s.plays) })}`, pic: art(s.tr) }
    });
    add({
      key: 'topsongs', accent: 'lime', fx: 'arcs', rows: songs.map((x) => x.tr), music: s.tr,
      html: `<div class="wr-top"><div class="wr-k c wr-in">${esc(t('wrTopSongs'))}</div>${rows(songs.map((x) => ({ title: x.tr.title, sub: x.tr.artist, pic: art(x.tr), play: true })))}</div>`,
      card: { kicker: t('wrTopSongs'), list: songs.map((x) => x.tr.title), pic: art(s.tr) }
    });
  }
  if (artists.length) {
    add({
      key: 'artists', accent: 'lav', fx: 'stars', music: artists[0].tr,
      html: `<div class="wr-mid"><div class="wr-deck">${artists.map((a, i) => tradingCard(a, i)).reverse().join('')}<div class="wr-tc wr-tc-title" style="--n:${artists.length}"><b>${esc(t('wrYour'))}</b><b>${esc(t('wrTop5', { n: artists.length }))}</b><b>${esc(t('wrArtistsWord'))}</b></div></div><div class="wr-p wr-in d2">${esc(t('wrDeckHint'))}</div></div>`,
      card: { kicker: t('wrTopArtists'), list: artists.map((a) => a.name), pic: art(artists[0].tr) }
    });
    const a = artists[0];
    add({
      key: 'topartist', accent: 'coral', fx: 'swirl', music: a.tr,
      html: `<div class="wr-mid"><div class="wr-k wr-in">${esc(t('wrTopArtist', { year: w.year }))}</div>${img(art(a.tr), 'wr-cover round glow wr-pop d1')}<div class="wr-h2 wr-in d2">${esc(a.name)}</div><div class="wr-p wr-in d3">${esc(t('wrArtistMin', { min: num(a.minutes), share: w.topShare }))}</div></div>`,
      card: { kicker: t('wrTopArtist', { year: w.year }), big: a.name, sub: t('wrMin', { min: num(a.minutes) }), pic: art(a.tr), round: true }
    });
  }
  if (w.status) {
    add({
      key: 'status', accent: 'lav', fx: 'glow', phased: true,
      html: `<div class="wr-mid"><div class="wr-ph1"><div class="wr-objs">${'<i></i>'.repeat(5)}</div><div class="wr-h3 wr-in">${esc(t('wrStatusIntro'))}</div><div class="wr-p wr-in d1">${esc(t('wrStatusAsk'))}</div></div><div class="wr-ph2"><div class="wr-k">${esc(t('wrStatusK'))}</div><div class="wr-h1 sm">${esc(t('wrSt_' + w.status))}</div><div class="wr-heart s-${esc(w.status)}"><i></i><i></i></div><div class="wr-p">${esc(t('wrStHint_' + w.status, { share: w.topShare }))}</div></div></div>`,
      card: { kicker: t('wrStatusK'), big: t('wrSt_' + w.status), sub: t('wrStHint_' + w.status, { share: w.topShare }) }
    });
  }
  if (w.listeningAge) {
    const prev = w.listeningAgePrev;
    const quiz = prev
      ? `<div class="wr-q1"><div class="wr-k">${esc(t('wrAgeLast'))}</div><div class="wr-num">${prev}</div><div class="wr-ask"><div class="wr-p">${esc(t('wrAgeThis'))}</div><button data-wrage="-1">${esc(t('wrYounger'))}</button><button data-wrage="0">${esc(t('wrSame'))}</button><button data-wrage="1">${esc(t('wrOlder'))}</button></div></div><div class="wr-q2"><div class="wr-h3" data-wrverdict></div></div>`
      : `<div class="wr-q1"><div class="wr-h3">${esc(t('wrAgeNew'))}</div><div class="wr-p">${esc(t('wrAgeFind'))}</div><div class="wr-ask"><button data-wrage="x">${esc(t('wrReveal'))}</button></div></div>`;
    const was = prev ? (w.listeningAge === prev ? t('wrAgeSameDay') : t(w.listeningAge < prev ? 'wrAgeYounger' : 'wrAgeOlder', { n: Math.abs(w.listeningAge - prev) })) : t('wrAgeIs');
    add({
      key: 'age', accent: 'lav', fx: 'arcs', quiz: true,
      truth: prev ? Math.sign(w.listeningAge - prev) : null,
      html: `<div class="wr-mid">${quiz}<div class="wr-q3"><div class="wr-k">${esc(was)}</div><div class="wr-num">${w.listeningAge}</div><div class="wr-p">${esc(t('wrAgeHint'))}</div></div></div>`,
      card: { kicker: t('wrAgeIntro'), big: String(w.listeningAge), sub: t('wrAgeHint') }
    });
  }
  add({
    key: 'summary', accent: 'lav', fx: 'arcs', summary: true,
    html: summaryHtml(w, songs, artists, genres),
    card: null
  });
  return out;
}

function rows(list) {
  return `<ol class="wr-rows">${list
    .map(
      (r, i) => `<li class="wr-in d${i + 1}" data-wrrow="${i}"><span class="wr-rn">${i + 1}</span>${r.pic !== undefined ? img(r.pic, 'wr-rpic') : ''}<span class="wr-rt"><b>${esc(r.title)}</b>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}<em>${esc(t('wrTapTracks'))}</em></span>${r.play ? `<span class="wr-rp">${icon('play')}</span><span class="wr-eq"><i></i><i></i><i></i></span>` : ''}</li>`
    )
    .join('')}</ol>`;
}

function tradingCard(a, i) {
  return `<div class="wr-tc" style="--i:${i}"><div class="wr-tc-in"><div class="wr-tc-top"><span>#${i + 1}</span><span>${esc(t('wrTopArtistShort'))}</span></div>${img(art(a.tr), 'wr-tc-pic')}<div class="wr-tc-name">${esc(a.name)}</div><div class="wr-tc-stats"><span><small>${esc(t('wrMinutes'))}</small><b>${num(a.minutes)}</b></span><span><small>${esc(t('wrPlays'))}</small><b>${num(a.plays)}</b></span></div><div class="wr-tc-foot">${esc(t('wrSince', { date: fmtDate(a.first) }))}</div></div></div>`;
}

function summaryHtml(w, songs, artists, genres) {
  const pic = art(artists[0]?.tr) || art(songs[0]?.tr);
  return `<div class="wr-mid"><div class="wr-card wr-pop">
    <div class="wr-card-head">${img(pic, 'wr-card-pic')}<div class="wr-card-year">${esc(w.year)}<br>Wrapped</div></div>
    <div class="wr-card-cols">
      <div><small>${esc(t('wrTopArtists'))}</small><ol>${artists.map((a) => `<li>${esc(a.name)}</li>`).join('')}</ol></div>
      <div><small>${esc(t('wrTopSongs'))}</small><ol>${songs.map((s) => `<li>${esc(s.tr.title)}</li>`).join('')}</ol></div>
    </div>
    <div class="wr-card-cols">
      <div><small>${esc(t('wrMinutes'))}</small><b>${num(w.minutes)}</b></div>
      <div><small>${esc(t('wrTopGenre'))}</small><b>${esc(genres[0]?.name || '–')}</b></div>
    </div>
    <div class="wr-card-foot"><img src="wordmark.svg" alt="Streyn"></div>
  </div><button class="wr-ghost wr-in d2" data-wrplay>${icon('play')}${esc(t('wrPlayTop'))}</button></div>`;
}

// ---------- share pictures (1080 × 1920, a story) ----------
function loadImg(url) {
  return new Promise((res) => {
    if (!url) return res(null);
    const i = new Image();
    i.crossOrigin = 'anonymous';
    i.onload = () => res(i);
    i.onerror = () => res(null);
    // pictures from other sites go through the own server, otherwise the canvas can't be saved
    const same = url.startsWith(conn.server || location.origin) || url.startsWith('data:') || url.startsWith(location.origin);
    i.src = same ? url : `${conn.server}/api/imgproxy?u=${encodeURIComponent(url)}&t=${encodeURIComponent(conn.token || '')}`;
  });
}
function fit(x, s, max) {
  s = String(s ?? '');
  if (x.measureText(s).width <= max) return s;
  while (s.length > 1 && x.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s + '…';
}
function wrapLines(x, s, max, maxLines) {
  const words = String(s ?? '').split(/\s+/);
  const lines = [];
  let line = '';
  for (const wd of words) {
    const test = line ? line + ' ' + wd : wd;
    if (x.measureText(test).width > max && line) {
      lines.push(line);
      line = wd;
    } else line = test;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) lines.length = maxLines;
  return lines.map((l) => fit(x, l, max));
}
/** Dark story background with the glowing waves in the story's colour. */
function paintBg(x, accent) {
  x.fillStyle = '#121212';
  x.fillRect(0, 0, 1080, 1920);
  x.save();
  x.filter = 'blur(26px)';
  const bands = [ACCENTS.lav, ACCENTS.lime, '#5b4bd8', accent];
  for (const [cy, dir] of [[-260, 1], [2180, -1]]) {
    for (let r = 1300, i = 0; r > 250; r -= 120, i++) {
      x.strokeStyle = bands[i % bands.length];
      x.globalAlpha = 0.55;
      x.lineWidth = 46;
      x.beginPath();
      x.ellipse(540, cy, r, r * 0.55, 0, dir > 0 ? 0 : Math.PI, dir > 0 ? Math.PI : Math.PI * 2);
      x.stroke();
    }
  }
  x.restore();
  // keep the middle calm for the text
  const g = x.createLinearGradient(0, 0, 0, 1920);
  g.addColorStop(0.18, 'rgba(18,18,18,0)');
  g.addColorStop(0.38, 'rgba(18,18,18,.9)');
  g.addColorStop(0.62, 'rgba(18,18,18,.9)');
  g.addColorStop(0.82, 'rgba(18,18,18,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 1080, 1920);
}
async function storyCard(s, w, name) {
  try {
    await document.fonts.load(`800 80px ${FONT}`);
  } catch {}
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1920;
  const x = c.getContext('2d');
  const accent = ACCENTS[s.accent] || ACCENTS.lav;
  paintBg(x, accent);
  x.textAlign = 'center';
  let y = 560;
  const pic = await loadImg(s.card.pic);
  if (pic) {
    const size = 520;
    x.save();
    x.shadowColor = accent;
    x.shadowBlur = 80;
    if (s.card.round) {
      x.beginPath();
      x.arc(540, 330 + size / 2, size / 2, 0, Math.PI * 2);
      x.clip();
    }
    x.drawImage(pic, 540 - size / 2, 330, size, size);
    x.restore();
    y = 330 + size + 110;
  }
  if (s.card.kicker) {
    x.fillStyle = accent;
    x.font = `700 46px ${FONT}`;
    x.fillText(fit(x, s.card.kicker, 900), 540, y);
    y += 60;
  }
  if (s.card.big) {
    x.fillStyle = accent;
    x.font = `800 ${pic ? 84 : 150}px ${FONT}`;
    for (const l of wrapLines(x, s.card.big, 940, 3)) {
      y += pic ? 100 : 170;
      x.fillText(l, 540, y);
    }
  }
  if (s.card.sub) {
    x.fillStyle = '#fff';
    x.font = `600 40px ${FONT}`;
    for (const l of wrapLines(x, s.card.sub, 900, 4)) {
      y += 64;
      x.fillText(l, 540, y);
    }
  }
  if (s.card.list) {
    x.textAlign = 'left';
    y += 50;
    s.card.list.slice(0, 5).forEach((l, i) => {
      y += 110;
      x.fillStyle = '#fff';
      x.font = `600 44px ${FONT}`;
      x.fillText(String(i + 1), 120, y);
      x.fillStyle = accent;
      x.font = `800 60px ${FONT}`;
      x.fillText(fit(x, l, 780), 190, y);
      x.fillStyle = accent;
      x.globalAlpha = 0.5;
      x.fillRect(120, y + 36, 840, 3);
      x.globalAlpha = 1;
    });
  }
  await footer(x, w);
  return c;
}
async function footer(x, w) {
  const logo = await loadImg(new URL('wordmark.svg', location.href).href);
  x.textAlign = 'center';
  if (logo) {
    x.save();
    x.filter = 'invert(1)';
    const lw = 230, lh = (230 * logo.height) / logo.width || 60;
    x.drawImage(logo, 540 - lw / 2, 1740, lw, lh);
    x.restore();
  }
  x.fillStyle = 'rgba(255,255,255,.7)';
  x.font = `600 30px ${FONT}`;
  x.fillText(`${w.year} Wrapped`, 540, 1850);
}
async function summaryCard(w, songs, artists, genres) {
  try {
    await document.fonts.load(`800 80px ${FONT}`);
  } catch {}
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1920;
  const x = c.getContext('2d');
  paintBg(x, ACCENTS.lav);
  const pic = await loadImg(art(artists[0]?.tr) || art(songs[0]?.tr));
  if (pic) {
    x.save();
    x.shadowColor = ACCENTS.lav;
    x.shadowBlur = 70;
    x.drawImage(pic, 90, 170, 520, 520);
    x.restore();
  }
  x.fillStyle = ACCENTS.lav;
  x.font = `800 96px ${FONT}`;
  x.fillText(String(w.year), 660, 560);
  x.fillText('Wrapped', 660, 670);
  const col = (title, items, left) => {
    x.fillStyle = 'rgba(255,255,255,.7)';
    x.font = `600 34px ${FONT}`;
    x.fillText(title, left, 820);
    x.fillStyle = '#fff';
    x.font = `800 42px ${FONT}`;
    items.slice(0, 5).forEach((s, i) => x.fillText(fit(x, `${i + 1} ${s}`, 430), left, 900 + i * 72));
  };
  col(t('wrTopArtists'), artists.map((a) => a.name), 90);
  col(t('wrTopSongs'), songs.map((s) => s.tr.title), 570);
  x.fillStyle = 'rgba(255,255,255,.7)';
  x.font = `600 34px ${FONT}`;
  x.fillText(t('wrMinutes'), 90, 1350);
  x.fillText(t('wrTopGenre'), 570, 1350);
  x.fillStyle = ACCENTS.lime;
  x.font = `800 84px ${FONT}`;
  x.fillText(num(w.minutes), 90, 1450);
  x.font = `800 54px ${FONT}`;
  x.fillText(fit(x, genres[0]?.name || '–', 430), 570, 1440);
  await footer(x, w);
  return c;
}

// ---------- the story ----------
/** Opens the story for a year. ctx: { player, toast, playList(tracks), onClose(), name, sound } */
export async function openWrapped(year, ctx) {
  closeWrapped();
  const box = document.createElement('div');
  box.className = 'wr loading';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Streyn Wrapped');
  box.innerHTML = `<div class="wr-load">${fx('arcs')}<i></i></div>`;
  document.body.appendChild(box);
  let w;
  try {
    w = await get(`/api/wrapped?year=${year}&tz=${tz()}${ctx.test ? '&test=1' : ''}`);
  } catch (e) {
    if (!box.isConnected) return;
    box.remove();
    // 404 without our code = a server from before Wrapped
    ctx.toast?.(t(e?.status === 404 ? (e.code === 'not_enough_plays' ? 'wrNone' : 'wrServerOld') : 'wrError'));
    ctx.onClose?.();
    return;
  }
  // closed (back button, other page) while it was loading
  if (!box.isConnected) return;
  const before = document.activeElement;
  const list = stories(w, ctx.name || '');
  const songs = (w.topSongs || []).map((s) => ({ tr: trackOf(s) })).filter((s) => s.tr);
  const artists = (w.topArtists || []).map((a) => ({ ...a, tr: trackOf(a.song) }));
  const genres = (w.genres || []).map((g) => ({ ...g, name: t('g_' + g.key) }));
  box.classList.remove('loading');
  box.innerHTML = `<div class="wr-back-fx">${fx('arcs')}</div><div class="wr-phone">
    <div class="wr-head"><button class="wr-ic" data-wrprev aria-label="${esc(t('back'))}">${icon('back')}</button><div class="wr-now"><img class="wr-logo" src="logo.svg" alt=""><span class="wr-pill" hidden><span class="wr-eq on"><i></i><i></i><i></i></span><b></b><span></span></span></div><button class="wr-ic" data-wrsound aria-label="${esc(t('wrSound'))}">${icon('volume')}</button><button class="wr-ic" data-wrclose aria-label="${esc(t('close'))}">${icon('close')}</button></div>
    <div class="wr-stage"></div>
    <button class="wr-tap prev" aria-label="${esc(t('back'))}"></button><button class="wr-tap next" aria-label="${esc(t('next'))}"></button>
    <div class="wr-foot"><div class="wr-next"><small>${esc(t('next'))}</small><button class="wr-ic round" data-wrnext aria-label="${esc(t('next'))}">${icon('down')}</button></div><button class="wr-share" data-wrshare>${esc(t('wrShareStory'))}</button></div>
  </div>`;
  const stage = box.querySelector('.wr-stage');
  const pill = box.querySelector('.wr-pill');
  let at = -1, sound = ctx.sound !== false, busy = false, phaseT = 0;
  const playSong = (tr) => {
    if (!sound || !tr) return;
    const cur = ctx.player?.current;
    if (cur && cur.id === tr.id && ctx.player.playing) return;
    try {
      ctx.playList?.([tr, ...songs.map((s) => s.tr).filter((s) => s.id !== tr.id)]);
    } catch {}
  };
  // the little "now playing" pill in the middle of the top bar, like the original
  const nowTimer = setInterval(() => {
    const cur = ctx.player?.current;
    const on = !!(cur && ctx.player.playing);
    pill.hidden = !on;
    box.querySelector('.wr-logo').hidden = on;
    if (on) {
      pill.querySelector('b').textContent = cur.title || '';
      pill.querySelector('span:last-child').textContent = cur.artist || '';
    }
  }, 600);
  const countUp = (el) => {
    const to = Number(el.dataset.count) || 0;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 1600);
      el.textContent = num(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  const show = (i, dir = 1) => {
    if (i < 0) return close();
    if (i >= list.length || busy || i === at) return;
    const s = list[i];
    at = i;
    clearTimeout(phaseT);
    box.style.setProperty('--wr-acc', ACCENTS[s.accent] || ACCENTS.lav);
    box.dataset.story = s.key;
    box.querySelector('.wr-back-fx').firstElementChild.className = 'wr-fx ' + s.fx;
    const el = document.createElement('div');
    el.className = `wr-story in${dir > 0 ? '' : ' rev'}`;
    el.innerHTML = fx(s.fx) + `<div class="wr-body">${s.html}</div>`;
    const old = stage.querySelector('.wr-story:not(.out)');
    if (old) {
      old.classList.add('out');
      if (dir < 0) old.classList.add('rev');
      busy = true;
      setTimeout(() => {
        old.remove();
        busy = false;
      }, 520);
    }
    stage.appendChild(el);
    el.querySelectorAll('[data-count]').forEach(countUp);
    box.querySelector('.wr-share').hidden = !s.card && !s.summary;
    box.querySelector('.wr-next').style.visibility = i === list.length - 1 ? 'hidden' : '';
    if (s.rows) el.querySelector('[data-wrrow="0"]')?.classList.add('on');
    if (s.phased) phaseT = setTimeout(() => el.classList.add('phase2'), 2600);
    if (s.key === 'artists') deck(el);
    if (s.key === 'crate') crate(el);
    playSong(s.music);
  };
  // the artist trading cards: they fan out one after another, a tap turns to the next
  const deck = (el) => {
    const cards = [...el.querySelectorAll('.wr-tc')];
    let k = 0;
    const turn = () => {
      if (!el.isConnected) return;
      const top = cards[cards.length - 1 - k];
      if (!top) return;
      top.classList.add('gone');
      k++;
      if (k < cards.length - 1) phaseT = setTimeout(turn, 1900);
    };
    phaseT = setTimeout(turn, 1400);
    el.querySelector('.wr-deck').addEventListener('click', (e) => {
      if (swiped) return;
      e.stopPropagation();
      clearTimeout(phaseT);
      if (k >= cards.length - 1) {
        cards.forEach((c) => c.classList.remove('gone'));
        k = 0;
      } else turn();
    });
  };
  // the record crate: flick through the albums
  const crate = (el) => {
    const c = el.querySelector('.wr-crate');
    let k = 0;
    const recs = () => [...c.querySelectorAll('.wr-rec')].sort((a, b) => Number(a.style.getPropertyValue('--i')) - Number(b.style.getPropertyValue('--i')));
    const flick = () => {
      const all = recs();
      const first = all[0];
      if (!first) return;
      first.classList.add('flick');
      setTimeout(() => {
        first.classList.remove('flick');
        all.forEach((r, n) => r.style.setProperty('--i', n === 0 ? all.length - 2 : n - 1));
      }, 380);
      k++;
    };
    c.addEventListener('click', (e) => {
      if (swiped) return;
      e.stopPropagation();
      flick();
    });
    let sx = 0;
    c.addEventListener('pointerdown', (e) => (sx = e.clientX));
    // a sideways swipe flicks once (the click after it is swallowed by the story)
    c.addEventListener('pointerup', (e) => Math.abs(e.clientX - sx) > 40 && flick());
    phaseT = setTimeout(function auto() {
      if (!c.isConnected || k > 5) return;
      flick();
      phaseT = setTimeout(auto, 1500);
    }, 1600);
  };
  let closed = false;
  // stops everything the story started; also used when the page under it changes
  const dispose = () => {
    clearTimeout(phaseT);
    clearInterval(nowTimer);
    removeEventListener('keydown', onKey, true);
    try {
      before?.focus?.();
    } catch {}
  };
  box._dispose = () => {
    if (closed) return;
    closed = true;
    dispose();
    box.remove();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    dispose();
    box.classList.add('out');
    setTimeout(() => box.remove(), 300);
    ctx.onClose?.();
  };
  const onKey = (e) => {
    // Tab stays inside the story
    if (e.key === 'Tab') {
      const f = [...box.querySelectorAll('button:not([disabled]):not([hidden])')].filter((b) => b.offsetParent);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      const n = f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length];
      n.focus();
    } else if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ') show(at + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') show(at - 1, -1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  addEventListener('keydown', onKey, true);
  // swipe up = next, swipe down = back, tap left/right
  let sy = 0, sxp = 0, swiped = false;
  box.addEventListener('pointerdown', (e) => {
    sy = e.clientY;
    sxp = e.clientX;
    swiped = false;
  });
  box.addEventListener('pointerup', (e) => {
    const dy = e.clientY - sy, dx = e.clientX - sxp;
    // a swipe is never also a tap: the click that follows it is ignored
    if (Math.abs(dy) > 40 || Math.abs(dx) > 40) swiped = true;
    if (Math.abs(dy) > 70 && Math.abs(dy) > Math.abs(dx)) show(dy < 0 ? at + 1 : at - 1, dy < 0 ? 1 : -1);
  });
  box.addEventListener('click', async (e) => {
    if (swiped) {
      swiped = false;
      return;
    }
    if (e.target.closest('[data-wrclose]')) return close();
    if (e.target.closest('[data-wrprev]')) return show(at - 1, -1);
    if (e.target.closest('[data-wrnext]')) return show(at + 1);
    if (e.target.closest('[data-wrsound]')) {
      sound = !sound;
      e.target.closest('[data-wrsound]').innerHTML = icon(sound ? 'volume' : 'mute');
      if (sound) playSong(list[at]?.music || songs[0]?.tr);
      else if (ctx.player?.playing) ctx.player.toggle?.();
      return;
    }
    const row = e.target.closest('[data-wrrow]');
    if (row) {
      const s = list[at];
      row.parentElement.querySelectorAll('.on').forEach((r) => r.classList.remove('on'));
      row.classList.add('on');
      // every row its own colour, like the original
      const acc = ['coral', 'lime', 'lav', 'sky', 'coral'][Number(row.dataset.wrrow) % 5];
      box.style.setProperty('--wr-acc', ACCENTS[acc]);
      const tr = s.rows?.[Number(row.dataset.wrrow)];
      if (tr) {
        if (!sound) {
          sound = true;
          box.querySelector('[data-wrsound]').innerHTML = icon('volume');
        }
        playSong(tr);
      }
      return;
    }
    const age = e.target.closest('[data-wrage]');
    if (age) {
      const s = list[at];
      const st = stage.querySelector('.wr-story:not(.out)');
      if (age.dataset.wrage === 'x') return st.classList.add('q3');
      const right = Number(age.dataset.wrage) === s.truth;
      st.querySelector('[data-wrverdict]').textContent = t(right ? 'wrRight' : 'wrNotQuite');
      st.classList.add('q2');
      phaseT = setTimeout(() => st.classList.add('q3'), 1500);
      return;
    }
    if (e.target.closest('[data-wrplay]')) return songs.length && ctx.playList?.(songs.map((s) => s.tr));
    const sh = e.target.closest('[data-wrshare]');
    if (sh) {
      sh.disabled = true;
      try {
        const s = list[at];
        const c = s.summary ? await summaryCard(w, songs, artists, genres) : await storyCard(s, w, ctx.name || '');
        await sharePicture(c, w.year, s.key, ctx);
      } catch {
        ctx.toast?.(t('wrError'));
      }
      sh.disabled = false;
      return;
    }
    const tap = e.target.closest('.wr-tap');
    if (tap) {
      if (list[at]?.quiz && !stage.querySelector('.wr-story:not(.out)')?.classList.contains('q3')) return;
      show(at + (tap.classList.contains('prev') ? -1 : 1), tap.classList.contains('prev') ? -1 : 1);
    }
  });
  show(0);
  box.querySelector('[data-wrnext]')?.focus({ preventScroll: true });
}

/** Closes an open story without going back in the history (the page under it changed). */
export function closeWrapped() {
  const b = document.querySelector('.wr');
  if (b?._dispose) b._dispose();
  else b?.remove();
}

async function sharePicture(canvas, year, key, ctx) {
  const name = `streyn-wrapped-${year}-${key}.png`;
  const title = `${year} Wrapped`;
  if (window.MusikAndroid?.shareImage) return window.MusikAndroid.shareImage(canvas.toDataURL('image/png').split(',')[1], title);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const file = new File([blob], name, { type: 'image/png' });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file], title });
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  // computers: save the picture
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  ctx.toast?.(t('wrSaved'));
}
