// Streyn Wrapped: the yearly look back as a full-screen story, like the big yearly recaps of the
// streaming apps. Slides move on by themselves, tap right/left to skip, hold to pause, arrows and
// Escape on a keyboard. The last slide is a summary card that can be shared as a picture.
import { conn, get, coverUrl } from './api.js';
import { extTrack } from './sources.js';
import { t, getLang } from './i18n.js';
import { icon } from './icons.js';

const SLIDE_MS = 7000;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const tz = () => -new Date().getTimezoneOffset();
const num = (n) => Number(n || 0).toLocaleString(getLang() === 'de' ? 'de-DE' : 'en-US');
// every slide its own loud colour pair, like the original
const PALETTE = [
  ['#ff4632', '#1e3264'], ['#c3f0c8', '#2d46b9'], ['#f573a0', '#1e3264'], ['#ffc864', '#af2896'],
  ['#9cf0e1', '#509bf5'], ['#cdf564', '#8c1932'], ['#f037a5', '#ffd2d7'], ['#4100f5', '#cdf564'],
  ['#ff6437', '#ffcdd2'], ['#1e3264', '#f59b23'], ['#b49bc8', '#148a08'], ['#27856a', '#f573a0'], ['#121212', '#cdf564']
];

/** Dark background → white text, like the original switches its ink. */
const dark = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 110;
};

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
function art(tr) {
  // own files without a picture have none to show: the placeholder instead of a broken image
  if (!tr || (!tr.ext && !tr.has_cover)) return '';
  return coverUrl(tr.id) || '';
}
const fmtDate = (d) => {
  try {
    return new Date(d + 'T12:00:00').toLocaleDateString(getLang() === 'de' ? 'de-DE' : 'en-US', { day: 'numeric', month: 'long' });
  } catch {
    return d;
  }
};
const monthName = (i) => new Date(2000, i, 15).toLocaleDateString(getLang() === 'de' ? 'de-DE' : 'en-US', { month: 'long' });
const img = (url, cls = '') => (url ? `<img class="${cls}" alt="" src="${esc(url)}" onerror="this.remove()">` : `<div class="${cls} wr-ph">${icon('note')}</div>`);
// the moving shapes behind the text: a few circles, rings and stripes in the slide colours
const shapes = (n) =>
  `<div class="wr-shapes s${n % 4}">${'<i></i>'.repeat(6)}</div>`;

function slides(w, name) {
  const out = [];
  const add = (key, html) => out.push({ key, html });
  const songs = (w.topSongs || []).map((x) => ({ tr: trackOf(x), plays: x.plays, minutes: x.minutes, first: x.first })).filter((x) => x.tr);
  const artists = w.topArtists || [];
  add('intro', `<div class="wr-big wr-in">${esc(t('wrIntro1', { name }))}</div><div class="wr-title wr-in d2">${esc(t('wrIntro2', { year: w.year }))}</div><div class="wr-logo wr-in d3"><img src="wordmark.svg" alt="Streyn"> <b>Wrapped</b></div>`);
  add('minutes', `<div class="wr-sub wr-in">${esc(t('wrMinIntro'))}</div><div class="wr-count wr-in d2" data-count="${w.minutes}">0</div><div class="wr-title wr-in d2">${esc(t('wrMinutes'))}</div><div class="wr-sub wr-in d3">${esc(t('wrMinDays', { days: w.days }))}</div>${w.topDay?.minutes ? `<div class="wr-note wr-in d4">${esc(t('wrTopDay', { date: fmtDate(w.topDay.date), min: num(w.topDay.minutes) }))}</div>` : ''}`);
  if (w.firstSong && trackOf(w.firstSong)) {
    const f = trackOf(w.firstSong);
    add('first', `<div class="wr-sub wr-in">${esc(t('wrFirst', { year: w.year, date: fmtDate(w.firstSong.date) }))}</div>${img(art(f), 'wr-cover wr-pop d2')}<div class="wr-title wr-in d3">${esc(f.title)}</div><div class="wr-sub wr-in d3">${esc(f.artist)}</div>`);
  }
  if (w.genres?.length) {
    add('genres', `<div class="wr-sub wr-in">${esc(t('wrGenresIntro'))}</div><div class="wr-count wr-in d2">${w.genreCount}</div><div class="wr-title wr-in d2">${esc(t(w.genreCount === 1 ? 'wrGenre1' : 'wrGenres'))}</div>`);
    add('genretop', `<div class="wr-sub wr-in">${esc(t('wrGenreTop'))}</div><ol class="wr-list">${w.genres.map((g, i) => `<li class="wr-in d${i + 1}"><span class="wr-n">${i + 1}</span><b>${esc(t('g_' + g.key))}</b><small>${g.share}%</small></li>`).join('')}</ol>`);
  }
  if (songs[0]) {
    const s = songs[0];
    add('topsong', `<div class="wr-sub wr-in">${esc(t('wrTopSong', { year: w.year }))}</div>${img(art(s.tr), 'wr-cover wr-pop d2')}<div class="wr-title wr-in d3">${esc(s.tr.title)}</div><div class="wr-sub wr-in d3">${esc(s.tr.artist)}</div><div class="wr-note wr-in d4">${esc(t('wrPlayed', { n: num(s.plays), date: fmtDate(s.first) }))}</div>`);
    add('topsongs', `<div class="wr-sub wr-in">${esc(t('wrTopSongs'))}</div><ol class="wr-list covers">${songs.map((x, i) => `<li class="wr-in d${i + 1}"><span class="wr-n">${i + 1}</span>${img(art(x.tr), 'wr-mini')}<span class="wr-li"><b>${esc(x.tr.title)}</b><small>${esc(x.tr.artist)}</small></span></li>`).join('')}</ol>`);
  }
  if (artists[0]) {
    const a = artists[0];
    add('topartist', `<div class="wr-sub wr-in">${esc(t('wrTopArtist', { year: w.year }))}</div>${img(art(trackOf(a.song)), 'wr-cover round wr-pop d2')}<div class="wr-title wr-in d3">${esc(a.name)}</div><div class="wr-note wr-in d4">${esc(t('wrArtistMin', { min: num(a.minutes), date: fmtDate(a.first) }))}</div>`);
    add('topartists', `<div class="wr-sub wr-in">${esc(t('wrTopArtists'))}</div><ol class="wr-list covers">${artists.map((x, i) => `<li class="wr-in d${i + 1}"><span class="wr-n">${i + 1}</span>${img(art(trackOf(x.song)), 'wr-mini round')}<span class="wr-li"><b>${esc(x.name)}</b><small>${esc(t('wrMin', { min: num(x.minutes) }))}</small></span></li>`).join('')}</ol>`);
  }
  if (w.newArtists > 0) add('new', `<div class="wr-sub wr-in">${esc(t('wrNewIntro'))}</div><div class="wr-count wr-in d2" data-count="${w.newArtists}">0</div><div class="wr-title wr-in d2">${esc(t('wrNewArtists'))}</div><div class="wr-sub wr-in d3">${esc(t('wrArtistsAll', { n: num(w.artists), songs: num(w.songs) }))}</div>`);
  const months = w.months || [];
  const peak = months.indexOf(Math.max(...months));
  if (peak >= 0 && months[peak] > 0) {
    const max = months[peak];
    add('months', `<div class="wr-sub wr-in">${esc(t('wrMonths'))}</div><div class="wr-title wr-in d2">${esc(monthName(peak))}</div><div class="wr-bars">${months.map((m, i) => `<i class="${i === peak ? 'on' : ''}" style="--h:${Math.max(3, Math.round((m / max) * 100))}%;--d:${i * 60}ms"><small>${monthName(i).slice(0, 1)}</small></i>`).join('')}</div><div class="wr-note wr-in d4">${esc(t('wrPeakMonth', { min: num(max) }))}</div>`);
  }
  if (w.listeningAge) add('age', `<div class="wr-sub wr-in">${esc(t('wrAgeIntro'))}</div><div class="wr-count wr-in d2">${w.listeningAge}</div><div class="wr-title wr-in d2">${esc(t('wrAge'))}</div><div class="wr-note wr-in d3">${esc(t('wrAgeHint'))}</div>`);
  if (w.club) add('club', `<div class="wr-sub wr-in">${esc(t('wrClubIntro'))}</div><div class="wr-badge wr-pop d2">${icon(w.club.startsWith('night') ? 'moon' : 'sparkle')}</div><div class="wr-title wr-in d3">${esc(t('wrClub_' + w.club))}</div><div class="wr-note wr-in d4">${esc(t('wrClubHint_' + w.club))}</div>`);
  add('summary', summaryHtml(w, songs, artists, name));
  return out;
}

function summaryHtml(w, songs, artists, name) {
  const pic = art(trackOf(artists[0]?.song)) || art(songs[0]?.tr);
  return `<div class="wr-card wr-pop">
    ${pic ? `<div class="wr-card-top">${img(pic, 'wr-card-pic')}</div>` : ''}
    <div class="wr-card-cols">
      <div><small>${esc(t('wrTopArtists'))}</small><ol>${artists.map((a) => `<li>${esc(a.name)}</li>`).join('')}</ol></div>
      <div><small>${esc(t('wrTopSongs'))}</small><ol>${songs.map((s) => `<li>${esc(s.tr.title)}</li>`).join('')}</ol></div>
    </div>
    <div class="wr-card-cols">
      <div><small>${esc(t('wrMinutes'))}</small><b>${num(w.minutes)}</b></div>
      <div><small>${esc(t('wrTopGenre'))}</small><b>${esc(w.genres?.[0] ? t('g_' + w.genres[0].key) : '–')}</b></div>
    </div>
    <div class="wr-card-foot"><img src="wordmark.svg" alt="Streyn"><span>${esc(t('wrCardFoot', { year: w.year }))}</span></div>
  </div>
  <div class="wr-actions"><button class="wr-btn" data-wrshare>${icon('share')}${esc(t('wrShare'))}</button><button class="wr-btn ghost" data-wrplay>${icon('play')}${esc(t('wrPlayTop'))}</button></div>`;
}

// ---------- the share picture (1080 × 1920, like a story) ----------
function loadImg(url) {
  return new Promise((res) => {
    if (!url) return res(null);
    const i = new Image();
    i.crossOrigin = 'anonymous';
    i.onload = () => res(i);
    i.onerror = () => res(null);
    // pictures from other sites go through the own server, otherwise the canvas can't be saved
    const same = url.startsWith(conn.server || location.origin) || url.startsWith('data:');
    i.src = same ? url : `${conn.server}/api/imgproxy?u=${encodeURIComponent(url)}&t=${encodeURIComponent(conn.token || '')}`;
  });
}
function fitText(ctx, s, max) {
  s = String(s || '');
  if (ctx.measureText(s).width <= max) return s;
  while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s + '…';
}
async function shareCard(w, songs, artists) {
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1920;
  const x = c.getContext('2d');
  const [bg, fg] = PALETTE[(w.year * 3) % PALETTE.length];
  x.fillStyle = bg;
  x.fillRect(0, 0, 1080, 1920);
  // a few big circles like on the slides
  x.globalAlpha = 0.35;
  x.fillStyle = fg;
  [[120, 260, 260], [980, 520, 200], [900, 1700, 320]].forEach(([cx, cy, r]) => {
    x.beginPath();
    x.arc(cx, cy, r, 0, Math.PI * 2);
    x.fill();
  });
  x.globalAlpha = 1;
  const pic = await loadImg(art(trackOf(artists[0]?.song)) || art(songs[0]?.tr));
  if (pic) {
    x.save();
    x.shadowColor = 'rgba(0,0,0,.35)';
    x.shadowBlur = 40;
    x.fillStyle = '#000';
    x.fillRect(240, 140, 600, 600);
    x.restore();
    x.drawImage(pic, 240, 140, 600, 600);
  }
  const ink = dark(bg) ? '#fff' : '#000';
  x.fillStyle = ink;
  const col = (title, items, left) => {
    x.font = '700 34px system-ui, sans-serif';
    x.globalAlpha = 0.75;
    x.fillText(title, left, 860);
    x.globalAlpha = 1;
    x.font = '800 44px system-ui, sans-serif';
    items.slice(0, 5).forEach((s, i) => x.fillText(fitText(x, `${i + 1} ${s}`, 440), left, 940 + i * 72));
  };
  col(t('wrTopArtists'), artists.map((a) => a.name), 90);
  col(t('wrTopSongs'), songs.map((s) => s.tr.title), 570);
  x.font = '700 34px system-ui, sans-serif';
  x.globalAlpha = 0.75;
  x.fillText(t('wrMinutes'), 90, 1390);
  x.fillText(t('wrTopGenre'), 570, 1390);
  x.globalAlpha = 1;
  x.font = '900 92px system-ui, sans-serif';
  x.fillText(num(w.minutes), 90, 1490);
  x.font = '900 64px system-ui, sans-serif';
  x.fillText(fitText(x, w.genres?.[0] ? t('g_' + w.genres[0].key) : '–', 440), 570, 1480);
  const logo = await loadImg(new URL('wordmark.svg', location.href).href);
  if (logo) {
    if (dark(bg)) x.filter = 'invert(1)';
    x.drawImage(logo, 90, 1700, 260, (260 * logo.height) / logo.width || 70);
    x.filter = 'none';
  }
  x.font = '700 38px system-ui, sans-serif';
  x.textAlign = 'right';
  x.fillText(t('wrCardFoot', { year: w.year }), 990, 1750);
  return c;
}

// ---------- the story ----------
/** Opens the story for a year. ctx: { player, toast, playList(tracks), onClose(), name } */
export async function openWrapped(year, ctx) {
  document.querySelector('.wr')?.remove();
  const box = document.createElement('div');
  box.className = 'wr loading';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Streyn Wrapped');
  box.innerHTML = `<div class="wr-load"><img src="wordmark.svg" alt=""><i></i></div>`;
  document.body.appendChild(box);
  let w;
  try {
    w = await get(`/api/wrapped?year=${year}&tz=${tz()}`);
  } catch (e) {
    box.remove();
    ctx.toast?.(t(e?.status === 404 ? 'wrNone' : 'wrError'));
    ctx.onClose?.();
    return;
  }
  const list = slides(w, ctx.name || '');
  const songs = (w.topSongs || []).map((s) => ({ tr: trackOf(s) })).filter((s) => s.tr);
  const artists = w.topArtists || [];
  box.classList.remove('loading');
  box.innerHTML = `<div class="wr-bars-top">${list.map(() => '<i><b></b></i>').join('')}</div>
    <div class="wr-head"><span class="wr-brand"><img src="wordmark.svg" alt="Streyn"></span><button class="wr-ic" data-wrpause aria-label="${esc(t('pause'))}">${icon('pause')}</button><button class="wr-ic" data-wrsound aria-label="${esc(t('wrSound'))}">${icon('volume')}</button><button class="wr-ic" data-wrclose aria-label="${esc(t('close'))}">${icon('close')}</button></div>
    <div class="wr-stage"></div>
    <button class="wr-tap prev" aria-label="${esc(t('back'))}"></button><button class="wr-tap next" aria-label="${esc(t('next'))}"></button>`;
  const stage = box.querySelector('.wr-stage');
  const bars = [...box.querySelectorAll('.wr-bars-top i')];
  let at = -1, paused = false, timer = 0, left = SLIDE_MS, started = 0, sound = ctx.sound !== false;
  // the music behind the story: the own top songs, like the original
  const startMusic = () => {
    if (!sound || !songs.length) return;
    try {
      ctx.playList?.(songs.map((s) => s.tr));
    } catch {}
  };
  const countUp = (el) => {
    const to = Number(el.dataset.count) || 0;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 1400);
      el.textContent = num(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  const arm = (ms) => {
    clearTimeout(timer);
    started = performance.now();
    left = ms;
    if (list[at].key !== 'summary') timer = setTimeout(() => show(at + 1), ms);
  };
  const show = (i) => {
    if (i < 0) i = 0;
    if (i >= list.length) return close();
    at = i;
    const [bg, fg] = PALETTE[i % PALETTE.length];
    box.style.setProperty('--wr-bg', bg);
    box.style.setProperty('--wr-fg', fg);
    box.classList.toggle('dark', dark(bg));
    box.dataset.slide = list[i].key;
    stage.innerHTML = `${shapes(i)}<div class="wr-slide">${list[i].html}</div>`;
    stage.querySelectorAll('[data-count]').forEach(countUp);
    bars.forEach((b, n) => {
      b.className = n < i ? 'done' : n === i ? 'on' : '';
      b.style.setProperty('--dur', SLIDE_MS + 'ms');
    });
    box.classList.toggle('paused', paused);
    arm(SLIDE_MS);
  };
  const pause = (on) => {
    if (on === paused) return;
    paused = on;
    box.classList.toggle('paused', on);
    box.querySelector('[data-wrpause]').innerHTML = icon(on ? 'play' : 'pause');
    if (on) {
      clearTimeout(timer);
      left -= performance.now() - started;
    } else arm(Math.max(300, left));
  };
  const close = () => {
    clearTimeout(timer);
    removeEventListener('keydown', onKey, true);
    box.classList.add('out');
    setTimeout(() => box.remove(), 250);
    ctx.onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') show(at + 1);
    else if (e.key === 'ArrowLeft') show(at - 1);
    else if (e.key === ' ') pause(!paused);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  addEventListener('keydown', onKey, true);
  // tap = next/back, hold = pause while held, swipe down = close
  let downAt = 0, downY = 0, held = false, holdT = 0;
  box.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.wr-tap')) return;
    downAt = performance.now();
    downY = e.clientY;
    held = false;
    holdT = setTimeout(() => {
      held = true;
      pause(true);
    }, 220);
  });
  box.addEventListener('pointerup', (e) => {
    clearTimeout(holdT);
    if (!downAt) return;
    downAt = 0;
    if (e.clientY - downY > 120) return close();
    if (held) return pause(false);
    const tap = e.target.closest('.wr-tap');
    if (tap) show(at + (tap.classList.contains('prev') ? -1 : 1));
  });
  box.addEventListener('click', async (e) => {
    if (e.target.closest('[data-wrclose]')) return close();
    if (e.target.closest('[data-wrpause]')) return pause(!paused);
    if (e.target.closest('[data-wrsound]')) {
      sound = !sound;
      e.target.closest('[data-wrsound]').innerHTML = icon(sound ? 'volume' : 'mute');
      if (sound) startMusic();
      else ctx.player?.playing && ctx.player.toggle?.();
      return;
    }
    if (e.target.closest('[data-wrplay]')) return songs.length && ctx.playList?.(songs.map((s) => s.tr));
    const sh = e.target.closest('[data-wrshare]');
    if (sh) {
      sh.disabled = true;
      try {
        await sharePicture(await shareCard(w, songs, artists), w.year, ctx);
      } catch {
        ctx.toast?.(t('wrError'));
      }
      sh.disabled = false;
    }
  });
  startMusic();
  show(0);
}

async function sharePicture(canvas, year, ctx) {
  const name = `streyn-wrapped-${year}.png`;
  const title = t('wrCardFoot', { year });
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
