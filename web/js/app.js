import { audioOut, audioPrefs, conn, saveConn, normalizeServer, detectSameOrigin, sameInfo, api, get, post, put, del, coverUrl, upload, setUnauthorizedHandler, ApiError, extCovers, keepPodArt } from './api.js';
import { LOGOS } from './logos.js';
import { Player, EQ_FREQS, warmSongs, streams } from './player.js';
import { settings, loadSettings, saveSettings, resetSettings, settingsReady, enabled, SOURCES, spotify, fetchLink, parseFile, saveImport, spotifyPlaylist, spotifyLiked, playableItems, searchYouTube, searchSpotify, searchSpotifyAll, searchYouTubeFree, searchYouTubeMusic, spotifyArtist, spotifyFindArtist, spotifyAlbum, extTrack, sameSong, DISCORD_URL, IMPRESSUM_URL, openExternal as openExt } from './sources.js';
import { placeStage } from './engines.js';
import { Visualizer, MiniViz, VIZ_MODES, MINI_MODES, vizTune, vizMode, miniVizMode } from './viz.js';
import { t, setLang, getLang } from './i18n.js';
import { icon } from './icons.js';
import { colorFromUrl, focusFromUrl, bestY } from './dyncolor.js';
import { lensSettle, morphIn, morphOut, fsMorph, fsStop } from './liquid.js';
import './wall.js';
import { initNet, netDeviceRow, netAdminRow, fillNet, maybeEnroll } from './net.js';
import { openWrapped, closeWrapped, wrappedYears, seasonYear, dropWrappedYears } from './wrapped.js';
import { pxSky } from './pxsky.js';
import { SP_PRIVACY_URL, downloadFiles, fromDownload, fromAccount, sendToServer, sendDownloadPlays, bannedToExclusions } from './spalgo.js';

// The phone layout belongs to touch screens only. A mouse window stays the desktop layout at any width.
const PHONE_MQ = '(max-width: 599px), (max-width: 899px) and (pointer: coarse)';
const phoneLayout = () => matchMedia(PHONE_MQ).matches;

initNet((m, k) => toast(m, k));
const RELEASES = 'https://github.com/Labtoso/Musik/releases/latest';
const GUIDE = 'https://github.com/Labtoso/Musik/blob/main/docs/tailscale.md';
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- settings ----------
const PREFS_KEY = 'musik.prefs';
/** Fill of a slider: --p for the plain fill, --pn (0 to 1) so Liquid Glass can end the colour just before its glass knob. */
const setP = (el, v) => {
  el.style.setProperty('--p', v);
  el.style.setProperty('--pn', String(Math.max(0, Math.min(1, parseFloat(v) / 100 || 0))));
};
// English unless the person picked a language (kept on this device, in the Android app and on the server)
const nativeLang = (() => {
  try {
    return window.MusikAndroid?.getLang?.() || '';
  } catch {
    return '';
  }
})();
const prefs = Object.assign({ lang: nativeLang || 'en', accent: 'cover', volume: 1, autoplay: true, dynamic: true }, (() => {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
  } catch {
    return {};
  }
})());
// older versions stored the browser language without being asked: only a real choice counts
if (!prefs.langChosen && !nativeLang) prefs.lang = 'en';
if (nativeLang) prefs.lang = nativeLang;
// the bars and wave visualizers were replaced: a stored choice moves to the nearest new style
for (const k of ['viz', 'vizLast', 'dispViz']) if (prefs[k] && vizMode(prefs[k]) !== prefs[k]) prefs[k] = vizMode(prefs[k]);
// 2.12.2: the mini player styles bars, wave and glow were replaced by sparks, pulse and shine
if (prefs.miniViz && miniVizMode(prefs.miniViz) !== prefs.miniViz) prefs.miniViz = miniVizMode(prefs.miniViz);
// 2.0.1: the chillscreen is on by default; switch it on once for everyone, a later "off" stays
if (!prefs.chillOn201) { prefs.chill = true; prefs.chillOn201 = 1; try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch {} }
// 2.12.0: the preload buttons and the mix slider are gone, so is what they kept
if ('preloadAll' in prefs || 'mixStream' in prefs) { delete prefs.preloadAll; delete prefs.mixStream; try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch {} }
try { localStorage.removeItem('musik.preloaded'); } catch {}
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}
/** Remember a language choice everywhere it can be read again: this browser, the Android app, the account. */
function rememberLang(lang) {
  prefs.lang = lang;
  prefs.langChosen = true;
  savePrefs();
  roomStale();
  try {
    window.MusikAndroid?.setLang?.(lang);
  } catch {}
  if (conn.token) saveSettings({ lang, langChosen: true }).catch(() => {});
}
// the Android app keeps the page clear of the status and navigation bars itself
if (window.MusikAndroid) {
  document.documentElement.style.setProperty('--safe-t', '0px');
  document.documentElement.style.setProperty('--safe-b', '0px');
}
if (prefs.sink) audioOut.id = prefs.sink;
// ---------- own background: a picture or one of ten made ones, with its own opacity and blur (every theme, every device) ----------
const WALL_KEY = 'streyn.wall';
const LOGO_RING = 'M256 8a248 248 0 1 0 0 496 248 248 0 1 0 0-496Zm0 13a235 235 0 1 1 0 470 235 235 0 1 1 0-470Z';
const LOGO_NOTE = 'M149 151 404 78q6-2 7 4l24 214q3 32-24 52-30 22-74 18-34-3-52-24-14-18-4-38 14-26 52-32 30-5 54 8l-16-138-151 36 18 154q4 32-24 52-30 22-74 18-34-3-52-24-14-18-4-38 14-26 52-32 30-5 54 8L142 158q-1-6 7-7Z';
const logoUri = (fill, ring = true) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'>${ring ? `<path fill='${fill}' fill-rule='evenodd' d='${LOGO_RING}'/>` : ''}<path fill='${fill}' transform='translate(-4 16)' d='${LOGO_NOTE}'/></svg>`)}")`;
const WALLS = [
  { id: 'aurora', de: 'Polarlicht', en: 'Aurora', css: 'radial-gradient(60% 55% at 18% 22%, #7b5cff 0%, transparent 70%), radial-gradient(55% 50% at 84% 26%, #12c2b0 0%, transparent 72%), radial-gradient(75% 60% at 55% 100%, #2b4dff 0%, transparent 70%), #0a0b1a' },
  { id: 'sunset', de: 'Abendrot', en: 'Sunset', css: 'radial-gradient(70% 60% at 80% 100%, #ff8a3d 0%, transparent 70%), radial-gradient(60% 55% at 20% 70%, #ff3d7f 0%, transparent 70%), radial-gradient(70% 60% at 40% 0%, #5b2a86 0%, transparent 72%), #160912' },
  { id: 'ocean', de: 'Ozean', en: 'Ocean', css: 'radial-gradient(70% 60% at 10% 90%, #00b3a4 0%, transparent 70%), radial-gradient(65% 55% at 90% 15%, #2c6cff 0%, transparent 70%), linear-gradient(160deg, #04131c, #061a2c)' },
  { id: 'forest', de: 'Wald', en: 'Forest', css: 'radial-gradient(65% 55% at 75% 80%, #2fbf71 0%, transparent 70%), radial-gradient(50% 45% at 20% 20%, #a6d95055 0%, transparent 70%), linear-gradient(200deg, #06140c, #0b1f14)' },
  { id: 'ember', de: 'Glut', en: 'Ember', css: 'radial-gradient(80% 55% at 50% 110%, #ff3b30 0%, transparent 68%), radial-gradient(45% 40% at 85% 70%, #ff9f0a99 0%, transparent 70%), linear-gradient(180deg, #0b0505, #170707)' },
  { id: 'night', de: 'Sternennacht', en: 'Starry night', css: 'radial-gradient(1.2px 1.2px at 20px 30px, #fff9, transparent 60%) 0 0 / 140px 140px, radial-gradient(1px 1px at 90px 80px, #fff7, transparent 60%) 0 0 / 140px 140px, radial-gradient(1.4px 1.4px at 60px 120px, #fffa, transparent 60%) 0 0 / 200px 200px, radial-gradient(80% 60% at 50% 110%, #283a8a 0%, transparent 70%), linear-gradient(180deg, #05060f, #0b1030)' },
  { id: 'graphite', de: 'Graphit', en: 'Graphite', css: 'repeating-linear-gradient(135deg, #ffffff06 0 2px, transparent 2px 14px), radial-gradient(70% 60% at 30% 20%, #3a3d46 0%, transparent 70%), linear-gradient(180deg, #16171b, #0c0d10)' },
  { id: 'streyn', de: 'Streyn Glühen', en: 'Streyn glow', css: `${logoUri('rgba(255,255,255,0.10)')} 50% 46% / min(46vmin, 420px) no-repeat, radial-gradient(45% 45% at 50% 46%, color-mix(in srgb, var(--accent) 55%, transparent) 0%, transparent 72%), #08080c` },
  { id: 'streynpattern', de: 'Streyn Muster', en: 'Streyn pattern', css: `${logoUri('rgba(255,255,255,0.05)', false)} 0 0 / 74px 74px, radial-gradient(70% 60% at 20% 10%, color-mix(in srgb, var(--accent) 40%, transparent) 0%, transparent 70%), radial-gradient(70% 60% at 90% 100%, #ff5ca855 0%, transparent 70%), #0b0b10` },
  { id: 'streyncorner', de: 'Streyn Ecke', en: 'Streyn corner', css: `${logoUri('rgba(255,255,255,0.08)')} right -12vmin bottom -14vmin / 70vmin no-repeat, linear-gradient(135deg, color-mix(in srgb, var(--accent) 34%, #0a0a0f) 0%, #0a0a0f 65%)` }
];
// animated backgrounds (Standard and Liquid Glass): the scenes live in live.js; `fb` is a still stand-in for the picker
// and for devices without WebGL
const LIVE = [
  { id: 'tide', de: 'Gezeiten', en: 'Tide', fb: 'linear-gradient(175deg, #02040a 0%, #04101f 45%, #0a2a45 70%, #0d4a55 100%)' },
  { id: 'dunes', de: 'Dünen', en: 'Dunes', fb: 'linear-gradient(180deg, #0d0914 0%, #331a17 55%, #6b3a22 100%)' },
  { id: 'ridge', de: 'Bergkamm', en: 'Ridge', fb: 'linear-gradient(180deg, #05060f 0%, #1c2236 50%, #06070e 100%)' },
  { id: 'ribbons', de: 'Bänder', en: 'Ribbons', fb: 'linear-gradient(150deg, #060609 30%, color-mix(in srgb, var(--accent) 30%, #060609) 60%, #060609 90%)' },
  { id: 'sunrise', de: 'Morgenrot', en: 'Sunrise', fb: 'radial-gradient(60% 55% at 50% 110%, #9e4d2d, #3a1424 55%, #07050d 100%)' },
  { id: 'contour', de: 'Höhenlinien', en: 'Contour', fb: 'radial-gradient(60% 60% at 40% 50%, color-mix(in srgb, var(--accent) 30%, #050608), #050608 75%)' },
  { id: 'stratus', de: 'Wolkenmeer', en: 'Stratus', fb: 'linear-gradient(180deg, #08081a 0%, #2a2840 55%, #4e4a66 100%)' },
  { id: 'current', de: 'Strömung', en: 'Current', fb: 'linear-gradient(90deg, #0f3836 0%, #08262a 50%, #02080a 100%)' },
  { id: 'glimmer', de: 'Glimmer', en: 'Glimmer', fb: 'radial-gradient(12% 18% at 30% 40%, color-mix(in srgb, var(--accent) 30%, transparent), transparent), radial-gradient(10% 15% at 70% 65%, color-mix(in srgb, var(--accent) 22%, transparent), transparent), #07070c' },
  { id: 'hush', de: 'Stille', en: 'Hush', fb: 'radial-gradient(80% 90% at 25% 35%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 70%), #08080b' }
];
// the five colours of Tide, picked with the dots on its tile
const TIDE_COLS = [
  { de: 'Ozean', en: 'Ocean', dot: '#1c8f98' },
  { de: 'Abendrot', en: 'Sunset', dot: '#d0634f' },
  { de: 'Moos', en: 'Moss', dot: '#5f9e66' },
  { de: 'Lavendel', en: 'Lavender', dot: '#9a80d6' },
  { de: 'Gold', en: 'Gold', dot: '#d8a040' }
];
// scenes of 2.3.0 that are gone: a chosen one becomes Tide
if (prefs.wallLive && !LIVE.some((x) => x.id === prefs.wallLive)) prefs.wallLive = 'tide';
const tideNow = () => (TIDE_COLS[prefs.tideCol] ? prefs.tideCol : 0);
const LIVE_THEMES = ['default', 'glass'];
/** The animated background shown now, or '' (only Standard and Liquid Glass have them). */
const liveNow = () => (LIVE_THEMES.includes(curTheme()) && LIVE.some((x) => x.id === prefs.wallLive) ? prefs.wallLive : '');
let liveMod = null;
// scenes this device could not draw (no WebGL, a shader that does not compile, a lost context): their still stand-in instead
const liveFail = new Set();
function wallBg(id = prefs.wall) {
  if (id === 'custom') {
    let d = '';
    try {
      d = localStorage.getItem(WALL_KEY) || '';
    } catch {}
    return d ? `center / cover no-repeat url("${d}"), #000` : '';
  }
  return WALLS.find((w) => w.id === id)?.css || '';
}
function applyWall() {
  const root = document.documentElement;
  const live = liveNow();
  // the animated background leaves the bars (player, tab bar, side) exactly as they are without a background
  root.classList.toggle('live-wall', !!live && !liveFail.has(live));
  if (live && !liveFail.has(live)) {
    root.classList.add('has-wall');
    document.getElementById('wall')?.remove();
    root.style.setProperty('--wall-op', String(prefs.wallOp ?? 0.7));
    import('./live.js').then((m) => {
      liveMod = m;
      if (liveNow() !== live) return;
      const fail = (id, lost) => {
        liveFail.add(id);
        // a lost GPU context is often only for a while (app sent to the background, GPU reset): try again on return
        if (lost) {
          const back = () => {
            if (document.hidden) return;
            document.removeEventListener('visibilitychange', back);
            if (liveFail.delete(id)) applyWall();
          };
          document.addEventListener('visibilitychange', back);
        }
        applyWall();
        wallRefresh();
      };
      m.setTide(tideNow());
      if (m.start(live, { speed: prefs.liveSpeed ?? 1, onFail: fail })) return liveCover();
      fail(live);
    });
    return;
  }
  liveMod?.stop();
  const bg = gPure() ? '' : live ? LIVE.find((x) => x.id === live).fb : wallBg();
  root.classList.toggle('has-wall', !!bg);
  let el = document.getElementById('wall');
  if (!bg) return el?.remove();
  if (!el) {
    el = document.createElement('div');
    el.id = 'wall';
    el.setAttribute('aria-hidden', 'true');
    el.appendChild(document.createElement('i'));
    document.body.prepend(el);
  }
  const key = (live || prefs.wall) + ':' + bg.length;
  if (el.dataset.k !== key) {
    el.dataset.k = key;
    el.firstChild.style.background = bg;
  }
  root.style.setProperty('--wall-op', String(prefs.wallOp ?? 0.7));
  root.style.setProperty('--wall-blur', Number(prefs.wallBlur ?? 0) + 'px');
}
function applyPrefs() {
  setLang(prefs.lang);
  document.documentElement.dataset.accent = isHex(accentNow()) ? 'custom' : accentNow();
  document.documentElement.dataset.theme = curTheme();
  // the marked row is a Green thing only
  if (curTheme() !== 'green') document.querySelectorAll('.tracks .row.sel').forEach((r) => r.classList.remove('sel'));
  document.documentElement.classList.toggle('gpure', gPure());
  document.documentElement.dataset.mcfont = MC_FONTS.includes(prefs.mcFont) ? prefs.mcFont : 'regular';
  // Green is dark only
  const light = prefs.mode === 'light' && curTheme() !== 'green';
  document.documentElement.dataset.mode = light ? 'light' : 'dark';
  // OLED: a setting of dark mode, not a theme of its own. Every theme turns pure black
  const oled = !!prefs.oled && !light;
  if (oled) document.documentElement.dataset.oled = '1';
  else delete document.documentElement.dataset.oled;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f5f5f7' : oled ? '#000000' : '#111214');
  customAccent();
  applySpice();
  window.MusikAndroid?.setMode?.(light ? 'light' : 'dark');
  window.MusikAndroid?.setAccent?.(accentNow());
  if (document.getElementById('gpanel')) gSync();
  applyWall();
  applyRound();
  applySky();
}
/** Pixel theme: the little pixel landscape on top of the start page (pxsky.js), on unless switched off */
function applySky() {
  pxSky({ on: curTheme() === 'mc' && prefs.pxSky !== false, light: document.documentElement.dataset.mode === 'light' });
}
// the time of day moves on while the app stays open; drawing again only happens when the phase changed
setInterval(() => curTheme() === 'mc' && !document.hidden && applySky(), 10 * 60 * 1000);
document.addEventListener('visibilitychange', () => !document.hidden && curTheme() === 'mc' && applySky());
/** Corner rounding of the Standard and Pixel themes: 0 = sharp, 1 = normal, 2 = very round. Pixel draws it as 2 px steps (pixelCorners). */
function applyRound() {
  const raw = prefs.round;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : 1;
  const v = Number.isFinite(n) ? Math.min(2, Math.max(0, n)) : 1;
  const root = document.documentElement.style;
  root.setProperty('--round', String(v));
  // pills (chips, pill buttons, search field) are fully round from 100 % up and get sharper below, like everything else
  root.setProperty('--round-pill', v >= 1 ? '999px' : Math.round(18 * v * 10) / 10 + 'px');
  const px = pixelCorners(v);
  for (const [k, c] of [['', px.full], ['-m', px.m], ['-r', px.r], ['-s', px.s]]) {
    root.setProperty('--px-clip' + k, c.clip);
    root.setProperty('--px-ring' + k, c.ring + 'px');
  }
  root.setProperty('--px-clip-t', px.full.top);
}
/** Pixel theme corners: every step stays one 2 px block, the slider only changes how many blocks the corner has.
 *  A corner is the quarter circle of Standard's radius drawn on a 2 px grid: a block is cut when its middle lies
 *  outside the circle, so the shape is symmetric and about as deep as the round corner it stands for.
 *  Every coordinate is also capped at 50 % as a last guard for things smaller than their corner. */
const PX_STEP = 2;
function pixelCut(r) {
  const cut = [];
  for (let j = 0; (j + 0.5) * PX_STEP < r; j++) {
    const y = r - (j + 0.5) * PX_STEP;
    const w = r - Math.sqrt(r * r - y * y);
    const n = Math.ceil(w / PX_STEP - 0.5);
    if (n <= 0) break;
    cut.push(n);
  }
  return cut;
}
function pixelCorners(v) {
  // radii at 100 % like Standard: surfaces 12 px, pill controls 12 px (at most 16), rows and small covers 7 px
  // (at most 12), small marks 4 px (at most 6)
  return {
    full: pixelCorner(pixelCut(12 * v)),
    m: pixelCorner(pixelCut(Math.min(12 * v, 16))),
    r: pixelCorner(pixelCut(Math.min(7 * v, 12))),
    s: pixelCorner(pixelCut(Math.min(4 * v, 6))),
  };
}
function pixelCorner(cut) {
  if (!cut.length) return { clip: 'none', top: 'none', ring: 0 };
  // top-left corner from the left edge up to the top edge, in px: one point per change of direction
  const tl = [[0, cut.length * PX_STEP]];
  for (let j = cut.length - 1; j >= 0; j--) {
    const x = cut[j] * PX_STEP;
    if (x !== tl[tl.length - 1][0]) tl.push([x, (j + 1) * PX_STEP]);
    tl.push([x, j * PX_STEP]);
  }
  // a run of rows with the same cut leaves points on one vertical line: keep only its ends
  const corner = tl.filter((pt, i) => !(i > 0 && i < tl.length - 1 && tl[i - 1][0] === pt[0] && tl[i + 1][0] === pt[0]));
  const near = (q) => (q ? `min(${q}px, 50%)` : '0');
  const far = (q) => (q ? `calc(100% - min(${q}px, 50%))` : '100%');
  const rev = [...corner].reverse();
  const pts = [
    ...corner.map(([x, y]) => `${near(x)} ${near(y)}`),
    ...rev.map(([x, y]) => `${far(x)} ${near(y)}`),
    ...corner.map(([x, y]) => `${far(x)} ${far(y)}`),
    ...rev.map(([x, y]) => `${near(x)} ${far(y)}`),
  ];
  // where the diagonal meets the steps: a focus ring that far inside keeps its corners on the shape
  let d = 0;
  while (d < cut.length && cut[d] >= d + 1) d++;
  // sheets that rise from the bottom edge only round their top corners
  const top = [...corner.map(([x, y]) => `${near(x)} ${near(y)}`), ...rev.map(([x, y]) => `${far(x)} ${near(y)}`), '100% 100%', '0 100%'];
  return { clip: `polygon(${pts.join(', ')})`, top: `polygon(${top.join(', ')})`, ring: d * PX_STEP };
}
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-savepublic]')) return;
  const url = ($('#publicurl')?.value || '').trim();
  try {
    const r = await put('/api/public-url', { url: url || '-' });
    toast(t(r.public ? 'saved' : 'publicOffSaved'));
  } catch (err) {
    toast(t(err.code === 'bad_url' ? 'remoteBad' : 'error'), 'err');
  }
});
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-saveremote]')) return;
  const url = ($('#remoteurl')?.value || '').trim();
  try {
    await put('/api/remote', { url });
    window.MusikAndroid?.setRemote?.(url);
    toast(t('saved'));
  } catch (err) {
    toast(t(err.code === 'bad_url' ? 'remoteBad' : 'error'), 'err');
  }
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode-pick]');
  if (!b) return;
  prefs.mode = b.dataset.modePick;
  savePrefs();
  applyPrefs();
  applyDyn(player?.current, true);
  b.parentElement.querySelectorAll('button').forEach((x) => {
    x.classList.toggle('on', x === b);
    if (x.hasAttribute('aria-pressed')) x.setAttribute('aria-pressed', String(x === b));
  });
});
// eye button next to a hidden field (client id, keys): show or hide what is typed
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-eye]');
  if (!b) return;
  e.preventDefault();
  const inp = b.parentElement.querySelector('input');
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  b.innerHTML = icon(show ? 'eyeOff' : 'eye');
});
// ---------- themes ----------
const THEMES_ALL = ['default', 'glass', 'green', 'mc'];
// extra themes only show once "Themes +" is switched on
const themeList = () => (prefs.themesPlus ? THEMES_ALL : THEMES_ALL.filter((k) => k !== 'green'));
const curTheme = () => (themeList().includes(prefs.theme) ? prefs.theme : 'default');
/** Green is plain Spotify: Streyn's extras (wallpaper, visualizers, room, Discord, source logos) stay away unless switched back on. Green only. */
const gPure = () => curTheme() === 'green' && !prefs.greenExtras;
// one accent for every theme, Green included; Green shows Spotify green while it is left on "From cover" (the default)
const accentNow = () => (curTheme() === 'green' && (!prefs.accent || prefs.accent === 'cover') ? 'green' : prefs.accent);
/** Themes whose corners follow the rounding slider (Pixel: as pixel steps). */
const roundTheme = () => ['default', 'mc'].includes(curTheme());
const MC_FONTS = ['regular', 'bold', 'ten'];
// the second accent only colours the marks of liked songs (heart, tick); left alone it is Spotify green like before
const ACCENT2 = ['same', 'green', 'blue', 'purple', 'orange', 'pink', 'red', 'teal'];
const ACC2_HEX = { green: ['#1ed760', '#1db954'], blue: ['#4c8dff', '#2f6fe0'], purple: ['#9b7bff', '#7a55f0'], orange: ['#ff9a3d', '#e07a16'], pink: ['#ff6fb1', '#e0468f'], red: ['#ff5d5d', '#dc3c3c'], teal: ['#2ec5c0', '#14a09b'] };
const accent2Now = () => (ACCENT2.includes(prefs.accent2) || isHex(prefs.accent2) ? prefs.accent2 : 'green');
/** Accent 1 (everything) or accent 2 (liked marks) of a picker. */
const accOf = (slot) => (slot === 2 ? accent2Now() : accentNow());
const ownKey = (slot) => (slot === 2 ? 'customAccent2' : 'customAccent');
const ownOf = (slot) => (isHex(accOf(slot)) ? accOf(slot) : prefs[ownKey(slot)] || '');
const slotOf = (el) => Number(el?.closest?.('.accentpick')?.dataset.slot) || 1;
// ---------- own accent colour: any colour, from the picker or typed as hex ----------
const isHex = (v) => /^#[0-9a-f]{6}$/i.test(v || '');
function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgbToHex = (r, g, b) => '#' + [r, g, b].map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');
function rgbToHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [((h * 60) + 360) % 360, mx ? d / mx : 0, mx];
}
function hsvToHex(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return rgbToHex(f(5) * 255, f(3) * 255, f(1) * 255);
}
const lum = (hex) => {
  const c = hexToRgb(hex).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Typed hex: "#abc", "abc", "aabbcc" and "#AABBCC" all work. */
function parseHex(v) {
  v = String(v || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(v)) v = v.split('').map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(v) ? '#' + v.toLowerCase() : null;
}
/** The accent set for an own colour: stays readable on the background (darker in light mode, lighter on black) and gets dark or white text. */
function accentSet(hex, light) {
  let [h, s, v] = rgbToHsv(hexToRgb(hex));
  let a = hex;
  const bg = light ? '#f5f5f7' : '#111214';
  for (let i = 0; i < 24 && contrast(a, bg) < 2.6; i++) {
    if (light) v = Math.max(0, v - 0.04);
    else { v = Math.min(1, v + 0.04); s = Math.max(0, s - 0.02); }
    a = hsvToHex(h, s, v);
  }
  const ink = contrast(a, '#ffffff') >= contrast(a, '#0b0c10') ? '#ffffff' : hsvToHex(h, Math.min(1, s * 0.8), 0.09);
  return { accent: a, accent2: hsvToHex((h + 28) % 360, Math.min(1, s * 1.05), Math.min(1, v * 0.97)), ink };
}
/** Puts an own colour on the page (or takes it off again when a named colour is picked). */
function customAccent() {
  likeAccent();
  const a = accentNow(), r = document.documentElement;
  if (!isHex(a)) return ['--accent', '--accent-ink', '--accent2'].forEach((k) => r.style.removeProperty(k));
  const c = accentSet(a, r.dataset.mode === 'light');
  r.style.setProperty('--accent', c.accent);
  r.style.setProperty('--accent2', c.accent2);
  r.style.setProperty('--accent-ink', c.ink);
}
/** The colour of liked marks (heart, tick): the second accent, readable on the background like the first one. */
function likeAccent() {
  const r = document.documentElement, a = accent2Now(), light = r.dataset.mode === 'light';
  r.style.setProperty('--like', a === 'same' ? 'var(--accent)' : isHex(a) ? accentSet(a, light).accent : (ACC2_HEX[a] || ACC2_HEX.green)[light ? 1 : 0]);
}
/** Picks an accent (a name, "cover" or a hex colour); `keep` false while dragging so only the end of the drag is stored. Slot 2 is the second accent. */
function setAccentPref(v, keep = true, slot = 1) {
  if (slot === 2) prefs.accent2 = v;
  else prefs.accent = v;
  if (isHex(v)) prefs[ownKey(slot)] = v;
  if (keep) {
    if (isHex(v)) prefs.recentAccents = [v, ...(prefs.recentAccents || []).filter((x) => x !== v)].slice(0, 8);
    savePrefs();
  }
  applyPrefs();
  if (typeof player !== 'undefined' && player) applyDyn(player.current, true);
  syncAccentUi();
  if (typeof gMiniPaint === 'function') gMiniPaint();
}
function syncAccentUi() {
  document.querySelectorAll('.accentpick').forEach((pk) => {
    const slot = slotOf(pk), a = accOf(slot), own = ownOf(slot);
    pk.querySelectorAll('.swatch[data-accent]').forEach((s) => s.classList.toggle('on', s.dataset.accent === a));
    pk.querySelectorAll('.swatch.custom').forEach((s) => {
      s.classList.toggle('on', isHex(a));
      s.style.setProperty('--c', own);
      s.classList.toggle('has', isHex(own));
    });
    pk.querySelectorAll('.cpick').forEach((p) => cpickSync(p, isHex(a) ? a : null));
  });
}
const ACCENT_IDEAS = ['#ff2d55', '#ff9f0a', '#ffd60a', '#30d158', '#64d2ff', '#0a84ff', '#5e5ce6', '#bf5af2', '#ac8e68', '#e8e8ed'];
/** The swatches plus the "own colour" swatch and its picker: a field for saturation and brightness, a hue strip, hex input and recent colours. */
function accentPicker(list, slot = 1) {
  const a = accOf(slot);
  const own = ownOf(slot);
  const recent = (prefs.recentAccents || []).filter(isHex);
  return `<div class="accentpick" data-slot="${slot}"><div class="swatches">${list.map((x) => `<button class="swatch ${x} ${a === x ? 'on' : ''}" data-accent="${x}" title="${t(x)}" aria-label="${t(x)}"></button>`).join('')}<button class="swatch custom ${isHex(a) ? 'on' : ''} ${own ? 'has' : ''}" data-cpick style="--c:${own}" title="${t('customColor')}" aria-label="${t('customColor')}" aria-expanded="false">${icon('plus')}</button></div>
  <div class="cpick" hidden><div class="cp-in">
    <div class="cp-sv" data-cpdrag="sv" role="slider" aria-label="${t('cpShade')}" tabindex="0"><i class="cp-thumb"></i></div>
    <div class="cp-hue" data-cpdrag="hue" role="slider" aria-label="${t('cpHue')}" tabindex="0"><i class="cp-thumb"></i></div>
    <div class="cp-row"><span class="cp-prev"></span><label class="cp-hex"><span>#</span><input data-cphex maxlength="7" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="Hex"></label>${'EyeDropper' in window ? `<button type="button" class="icon-btn cp-eye" data-cpeye title="${t('cpEye')}" aria-label="${t('cpEye')}">${icon('pipette')}</button>` : ''}</div>
    <div class="cp-list"><small>${t(recent.length ? 'cpRecent' : 'cpIdeas')}</small><div>${(recent.length ? recent : ACCENT_IDEAS).map((c) => `<button type="button" class="cp-chip" data-cphexset="${c}" style="--c:${c}" title="${c}" aria-label="${c}"></button>`).join('')}</div></div>
  </div></div></div>`;
}
function cpickSync(p, hex) {
  if (!hex) return;
  const st = p._hsv && hsvToHex(...p._hsv) === hex ? p._hsv : rgbToHsv(hexToRgb(hex));
  // grey has no hue: keep the hue the picker had, so the strip does not jump to red
  if (p._hsv && (st[1] === 0 || st[2] === 0)) st[0] = p._hsv[0];
  p._hsv = st;
  const [h, sv, v] = st;
  p.style.setProperty('--h', h.toFixed(1));
  p.style.setProperty('--cur', hex);
  p.querySelector('.cp-sv .cp-thumb').style.cssText = `left:${(sv * 100).toFixed(2)}%;top:${((1 - v) * 100).toFixed(2)}%`;
  p.querySelector('.cp-hue .cp-thumb').style.left = ((h / 360) * 100).toFixed(2) + '%';
  const inp = p.querySelector('[data-cphex]');
  if (document.activeElement !== inp) inp.value = hex.slice(1).toUpperCase();
  inp.classList.remove('bad');
}
function cpickOpen(p, open) {
  p.hidden = false;
  const a = accOf(slotOf(p));
  if (open && isHex(a)) cpickSync(p, a);
  p.closest('.accentpick')?.querySelector('[data-cpick]')?.setAttribute('aria-expanded', String(open));
  p.classList.toggle('open', open);
  if (!open) setTimeout(() => !p.classList.contains('open') && (p.hidden = true), 420);
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cpick]');
  if (b) {
    const p = b.closest('.accentpick').querySelector('.cpick');
    const slot = slotOf(b), a = accOf(slot);
    if (!isHex(a)) {
      // first time: start from the colour the app shows right now, so nothing jumps
      const css = getComputedStyle(document.documentElement);
      const now = prefs[ownKey(slot)] || parseHex(css.getPropertyValue(slot === 2 ? '--like' : '--accent')) || parseHex(css.getPropertyValue('--accent')) || '#4c8dff';
      setAccentPref(now, true, slot);
      return cpickOpen(p, true);
    }
    return cpickOpen(p, !p.classList.contains('open'));
  }
  const c = e.target.closest('[data-cphexset]');
  if (c) return setAccentPref(c.dataset.cphexset, true, slotOf(c));
  const eye = e.target.closest('[data-cpeye]');
  if (eye) {
    new window.EyeDropper().open().then((r) => { const h = parseHex(r.sRGBHex); if (h) setAccentPref(h, true, slotOf(eye)); }).catch(() => {});
  }
});
// dragging in the field or on the hue strip: the whole app takes the colour live, it is stored when let go
document.addEventListener('pointerdown', (e) => {
  const area = e.target.closest('[data-cpdrag]');
  if (!area) return;
  e.preventDefault();
  const p = area.closest('.cpick');
  const kind = area.dataset.cpdrag;
  let raf = 0, last = null;
  const at = (ev) => {
    const r = area.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), y = Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
    const [h, s, v] = p._hsv || [220, 0.7, 1];
    p._hsv = kind === 'sv' ? [h, x, 1 - y] : [x * 359.9, s, v];
    last = hsvToHex(...p._hsv);
    cpickSync(p, last);
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; setAccentPref(last, false, slotOf(p)); });
  };
  area.classList.add('drag');
  try { area.setPointerCapture(e.pointerId); } catch {}
  at(e);
  const mv = (ev) => ev.pointerId === e.pointerId && at(ev);
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    area.classList.remove('drag');
    area.removeEventListener('pointermove', mv);
    area.removeEventListener('pointerup', up);
    area.removeEventListener('pointercancel', up);
    cancelAnimationFrame(raf);
    if (last) setAccentPref(last, true, slotOf(p));
  };
  area.addEventListener('pointermove', mv);
  area.addEventListener('pointerup', up);
  area.addEventListener('pointercancel', up);
});
// arrow keys on the field and the strip
document.addEventListener('keydown', (e) => {
  const area = e.target.closest?.('[data-cpdrag]');
  if (!area || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const p = area.closest('.cpick');
  let [h, s, v] = p._hsv || [220, 0.7, 1];
  const st = e.shiftKey ? 0.1 : 0.02;
  if (area.dataset.cpdrag === 'hue') h = (h + (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1) * st * 360 + 360) % 360;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') s = Math.max(0, Math.min(1, s + (e.key === 'ArrowLeft' ? -st : st)));
  else v = Math.max(0, Math.min(1, v + (e.key === 'ArrowDown' ? -st : st)));
  p._hsv = [h, s, v];
  setAccentPref(hsvToHex(h, s, v), true, slotOf(p));
});
// typing a hex colour: applied as soon as it is complete, marked red while it is not
document.addEventListener('input', (e) => {
  if (!e.target.matches?.('[data-cphex]')) return;
  const h = parseHex(e.target.value);
  e.target.classList.toggle('bad', !h && e.target.value.replace('#', '').length >= 3);
  if (h && e.target.value.replace('#', '').length !== 3) setAccentPref(h, true, slotOf(e.target));
});
document.addEventListener('change', (e) => {
  if (!e.target.matches?.('[data-cphex]')) return;
  const h = parseHex(e.target.value);
  const slot = slotOf(e.target);
  if (h) setAccentPref(h, true, slot);
  e.target.value = ownOf(slot).slice(1).toUpperCase();
  e.target.classList.remove('bad');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches?.('[data-cphex]')) e.target.blur();
});
function themePicker() {
  const cur = curTheme();
  return `<div class="themesplus"><div><b>${t('themesPlus')}</b><small>${t('themesPlusHint')}</small></div>${sw('themesplus', !!prefs.themesPlus, t('themesPlus'))}</div><div class="themes">${themeList().map(
    (k) => `<button type="button" class="themeopt ${k === cur ? 'on' : ''}" data-theme-pick="${k}"><span class="themeprev ${k}"><i></i><i></i><i></i><b></b></span><span class="themename">${t('theme_' + k)}</span></button>`
  ).join('')}</div>`;
}
document.addEventListener('change', (e) => {
  if (e.target.id !== 'themesplus') return;
  prefs.themesPlus = e.target.checked;
  if (!prefs.themesPlus && prefs.theme === 'green') prefs.theme = 'default';
  savePrefs();
  applyPrefs();
  gPureSync();
  document.querySelectorAll('.themes').forEach((x) => (x.parentElement.innerHTML = themePicker()));
  requestAnimationFrame(() => {
    navBlob.place(false);
    glassPanes.scan();
  });
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-theme-pick]');
  if (!b) return;
  prefs.theme = b.dataset.themePick;
  savePrefs();
  applyPrefs();
  gPureSync();
  if (typeof player !== 'undefined' && player) applyDyn(player.current, true);
  syncAccentUi();
  document.querySelectorAll('.themeopt').forEach((x) => x.classList.toggle('on', x.dataset.themePick === prefs.theme));
  requestAnimationFrame(() => {
    navBlob.place(false);
    glassPanes.scan();
    if (prefs.theme === 'glass') glassPanes.materialize();
  });
});

/** After Green or its extras switch changes: the extras follow, and the switch shows only while Green is on. */
let lastPure = gPure();
function gPureSync() {
  document.querySelectorAll('.green-only').forEach((x) => (x.hidden = curTheme() !== 'green'));
  document.querySelectorAll('.std-only').forEach((x) => (x.hidden = !roundTheme()));
  document.querySelectorAll('.mc-only').forEach((x) => (x.hidden = curTheme() !== 'mc'));
  document.querySelectorAll('.pnl-only').forEach((x) => (x.hidden = curTheme() === 'green'));
  wallRefresh();
  chillSync();
  vizSync();
  miniVizSync();
  snowSync();
  // the default song columns depend on plain Green: when that flips, refresh the column chips, the kept start page and the page shown
  const pure = gPure();
  if (pure !== lastPure && !Array.isArray(prefs.cols)) {
    const c = cols();
    document.querySelectorAll('[data-col]').forEach((b) => b.classList.toggle('on', c.has(b.dataset.col)));
    dropHome();
    render();
  }
  lastPure = pure;
  // rows of the theme switched to (or away from) join or leave an open settings search
  if ($('#settings-body')) filterSettings($('#setq')?.value || '');
}

// ---------- Liquid Glass: light bends at the rim of a pane ----------
// backdrop-filter with an SVG filter exists in Chromium only (Android app, Windows app, Chrome, Edge); elsewhere the glass is frosted without the bend
const LENS_OK = /Chrome\//.test(navigator.userAgent);
document.documentElement.classList.toggle('lg-lens', LENS_OK);
/** Builds (or rebuilds) the SVG filter `id` for a pane of w x h with corner radius r: a displacement map that pushes
 *  what lies under the rim towards the middle, the way thick glass does, optionally split by colour. */
function lensFilter(id, w, h, r, bezel, scale, split = 0, mag = 1) {
  const k = mag > 1 ? 1 - 1 / mag : 0; // the middle of a lens that is thicker than its rim magnifies what lies under it
  const W = Math.max(2, Math.round(w)), H = Math.max(2, Math.round(h));
  r = Math.min(r, W / 2, H / 2);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(W, H);
  const d8 = img.data;
  for (let py = 0; py < H; py++)
    for (let px = 0; px < W; px++) {
      const cx = px + 0.5 - W / 2, cy = py + 0.5 - H / 2;
      const qx = Math.abs(cx) - (W / 2 - r), qy = Math.abs(cy) - (H / 2 - r);
      let d, nx = 0, ny = 0;
      if (qx > 0 && qy > 0) {
        const len = Math.hypot(qx, qy) || 1;
        d = r - len; nx = (qx / len) * Math.sign(cx); ny = (qy / len) * Math.sign(cy);
      } else if (qx > qy) {
        d = r - qx; nx = Math.sign(cx);
      } else {
        d = r - qy; ny = Math.sign(cy);
      }
      let m = 0;
      if (d >= 0 && d < bezel) {
        const tt = 1 - d / bezel;
        m = 1 - Math.sqrt(1 - tt * tt); // convex (circular) rim: flat inside, bends hard right at the edge
        m = Math.min(1, m * 1.15);
      }
      const i = (py * W + px) * 4;
      const zx = k ? (cx * k) / scale : 0, zy = k ? (cy * k) / scale : 0;
      d8[i] = Math.max(0, Math.min(255, 128 - nx * m * 127 - zx * 255));
      d8[i + 1] = Math.max(0, Math.min(255, 128 - ny * m * 127 - zy * 255));
      d8[i + 2] = 128;
      d8[i + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  let svg = document.getElementById('lg-defs');
  if (!svg) {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'lg-defs';
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none';
    document.body.appendChild(svg);
  }
  const pass = (ch, k, row) => `<feDisplacementMap in="SourceGraphic" in2="map" scale="${(scale * k).toFixed(1)}" xChannelSelector="R" yChannelSelector="G" result="d${ch}"/><feColorMatrix in="d${ch}" type="matrix" values="${row}" result="${ch}"/>`;
  const body = split
    ? pass('r', 1 + split, '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0') + pass('g', 1, '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0') + pass('b', 1 - split, '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0') + '<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen"/>'
    : `<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G"/>`;
  const html = `<feImage href="${cv.toDataURL()}" x="0" y="0" width="${W}" height="${H}" result="map"/>${body}`;
  let f = document.getElementById(id);
  if (!f) {
    f = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
    f.id = id;
    f.setAttribute('filterUnits', 'userSpaceOnUse');
    f.setAttribute('primitiveUnits', 'userSpaceOnUse');
    f.setAttribute('color-interpolation-filters', 'sRGB');
    svg.appendChild(f);
  }
  f.setAttribute('x', '0'); f.setAttribute('y', '0'); f.setAttribute('width', W); f.setAttribute('height', H);
  f.innerHTML = html;
}
/** In the glass theme the floating panes (tab bar, player, toast, menus) get their own lens, sized to them. */
const glassPanes = (() => {
  // every floating layer is real glass: it bends what lies under its rim (Chromium: Windows app, Android, browsers)
  // [selector, key, frost blur]: bars stay almost clear so the bend at the rim is plainly visible, big sheets frost more for reading
  // bars are glass like Apple Music's tab bar: what lies under them shows as soft colour, bent at the rim. Enough frost that text
  // and hard edges under a bar never read as a second layer on top of it (1.40.5), still clear glass, never just blur
  // 2.1.1: frost measured against Apple's regular glass (HIG materials) side by side: bars 11px, sheets and menus deeper
  const PANES = [['.bottomnav', 'nav', 11], ['.navsearch', 'nsearch', 11], ['.player', 'player', 11], ['.toast', 'toast', 11], ['.updbar', 'updbar', 11], ['.menu', 'menu', 12], ['.msheet', 'msheet', 16], ['.side', 'side', 11], ['#gpanel', 'gpanel', 11], ['.modal', 'modal', 14], ['.profile', 'profile', 14], ['.devsheet:not(.gdev)', 'devsheet', 14]];
  const sizes = new Map();
  const seen = new WeakSet();
  let ro = null;
  const fit = (el, key, frost) => {
    if (document.documentElement.dataset.theme !== 'glass' || !LENS_OK) return void (el.style.backdropFilter = '');
    const w = el.offsetWidth, h = el.offsetHeight;
    if (!w || !h) return;
    const sig = `${w}x${h}`;
    // the menu sheet changes height while it grows to full: its lens is drawn once it stands still, not on every frame
    // the side panel likewise while it slides open or is dragged wider
    if ((key === 'msheet' || key === 'gpanel') && sizes.get(key) !== sig && seen.has(el) && !el._lensNow) {
      clearTimeout(el._lensT);
      // meanwhile plain frost, so the strip the sheet grew by is not cut off by the old lens size
      el.style.backdropFilter = `blur(${frost}px) saturate(1.15) brightness(1.03)`;
      el._lensT = setTimeout(() => {
        if (!el.isConnected) return;
        el._lensNow = true;
        try { fit(el, key, frost); } finally { el._lensNow = false; }
      }, 340);
      return;
    }
    if (sizes.get(key) !== sig) {
      sizes.set(key, sig);
      // a convex rim like Apple's: the bend sits in a narrow band at the edge and pulls what lies under it in by a few
      // pixels, so the content stays recognisable (a stronger bend smeared covers across a whole capsule end)
      const bezel = Math.max(10, Math.min(22, Math.min(w, h) * 0.28));
      const rr = getComputedStyle(el).borderTopLeftRadius;
      const rad = rr.endsWith('%') ? (parseFloat(rr) / 100) * Math.min(w, h) : parseFloat(rr) || 0;
      lensFilter('lg-' + key, w, h, rad, bezel, bezel * 1.6, 0.035);
    }
    // frost first, then the lens: the rim bends the softened colours, so the bend stays sharp instead of being blurred away
    el.style.backdropFilter = `blur(${frost}px) saturate(1.15) url(#lg-${key}) brightness(1.03)`;
    // a pane that just appeared materialises: its rim bends the light strongly at first and settles into clear glass
    if (!seen.has(el)) {
      seen.add(el);
      if (['modal', 'devsheet', 'msheet', 'profile', 'toast'].includes(key)) lensSettle('lg-' + key, 3, 640);
    }
  };
  const scan = () => {
    ro ||= new ResizeObserver(scan);
    for (const [sel, key, frost] of PANES) {
      const el = document.querySelector(sel === '.menu' ? '.menu:not(.lg-ghost):not(.msheet)' : sel === '.msheet' ? '.menu.msheet:not(.lg-ghost)' : sel);
      if (!el) continue;
      ro.observe(el);
      fit(el, key, frost);
    }
  };
  new MutationObserver((list) => {
    if (list.some((m) => [...m.addedNodes].some((n) => ['menu', 'msheet-wrap', 'shell', 'modal-wrap', 'profile-wrap', 'sheet-wrap', 'updbar'].some((c) => n.classList?.contains(c))))) requestAnimationFrame(scan);
  }).observe(document.body, { childList: true, subtree: true });
  /** Switching to Liquid Glass: every bar materialises at once. */
  const materialize = () => requestAnimationFrame(() => ['nav', 'player', 'side', 'gpanel', 'lens'].forEach((k) => lensSettle('lg-' + k, 3.4, 760)));
  return { scan, materialize };
})();
// the light on the glass rims turns with the pointer (PC) or with the tilt of the phone, like real glass catching a lamp
(() => {
  // Only the glass panes carry the angle: set on <html> it made the engine restyle every element of the page on every
  // mouse move (WebKitGTK on Linux dropped to a few frames per second). Whole degrees, and nothing when it did not change.
  const RIMS = '.player, .bottomnav, .navsearch, .menu, .modal, .toast, .side, #gpanel, .navblob';
  let raf = 0, ang = 135, shown = '';
  const apply = () => {
    raf = 0;
    const v = Math.round(ang) + 'deg';
    if (v === shown) return;
    shown = v;
    for (const el of document.querySelectorAll(RIMS)) el.style.setProperty('--lg-a', v);
  };
  // WebKit (the Linux app, Safari) repaints a whole pane with its glass for every new angle, so there the light
  // turns once the pointer rests instead of on every frame of the movement
  let rest = 0;
  const set = (a) => {
    ang = a;
    if (!LENS_OK) return void (clearTimeout(rest), (rest = setTimeout(() => { if (!raf) raf = requestAnimationFrame(apply); }, 140)));
    if (!raf) raf = requestAnimationFrame(apply);
  };
  // panes that open later (menus, dialogs, toasts) take the current angle right away
  new MutationObserver(() => { if (shown) { const v = shown; shown = ''; ang = parseFloat(v); if (!raf) raf = requestAnimationFrame(apply); } }).observe(document.body, { childList: true });
  const on = () => document.documentElement.dataset.theme === 'glass';
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && on()) set(135 + ((e.clientX / innerWidth) - 0.5) * 70 + ((e.clientY / innerHeight) - 0.5) * 30); }, { passive: true });
  addEventListener('deviceorientation', (e) => { if (on() && e.gamma != null) set(135 + Math.max(-40, Math.min(40, e.gamma)) * 1.2 + Math.max(-30, Math.min(30, (e.beta || 45) - 45)) * 0.6); }, { passive: true });
})();
// ---------- tab bar with a glass blob that can be dragged from tab to tab ----------
const navBlob = (() => {
  let watched = null, nav = null, blob = null, x = 0, v = 0, target = 0, w = 0, raf = 0, last = 0, drag = null, hover = -1;
  // only the tabs the bar shows (Liquid Glass on the phone moves the search out into its own round button)
  const items = () => [...nav.querySelectorAll('a[data-nav]')].filter((a) => a.offsetWidth);
  const slot = (i) => {
    const a = items()[i];
    return a ? a.offsetLeft + a.offsetWidth / 2 : 0;
  };
  const activeIndex = () => Math.max(0, items().findIndex((a) => a.classList.contains('on')));
  const draw = () => {
    // stretched in the direction of travel, flatter the faster it moves, like a drop of liquid
    const sp = Math.min(Math.abs(v) / 2600, 0.42);
    // tapped to another tab, the drop lifts off as a lens while it travels and settles back when it lands (iOS 26)
    const far = Math.min(1, Math.abs(target - x) / 40);
    nav.classList.toggle('moving', !drag?.moved && far > 0.15);
    const lift = drag?.moved ? 1.14 : 1 + 0.1 * far;
    blob.style.transform = `translate3d(${x - w / 2}px, -50%, 0) scale(${(1 + sp) * lift}, ${(1 - sp * 0.42) * lift})`;
  };
  const tick = (now) => {
    const dt = Math.min(0.032, (now - last) / 1000 || 0.016);
    last = now;
    const k = drag?.moved ? 420 : 260, c = drag?.moved ? 30 : 21;
    v += (-k * (x - target) - c * v) * dt;
    x += v * dt;
    draw();
    if (drag?.moved || Math.abs(v) > 4 || Math.abs(x - target) > 0.3) raf = requestAnimationFrame(tick);
    else {
      x = target; v = 0; raf = 0;
      draw();
    }
  };
  const run = () => {
    if (raf) return;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  };
  const lens = () => {
    const h = blob.offsetHeight;
    if (!w || !h || !LENS_OK) return document.documentElement.classList.remove('lg-refract');
    lensFilter('lg-lens', w, h, h / 2, h * 0.3, h * 0.42, 0.03);
    // held and dragged, the drop becomes a thicker lens that magnifies the icons under it, like the original
    lensFilter('lg-lens-drag', w, h, h / 2, h * 0.3, h * 0.42, 0.02, 1.12);
    document.documentElement.classList.add('lg-refract');
  };
  const place = (animate = true) => {
    nav = document.querySelector('.bottomnav');
    blob = nav?.querySelector('.navblob');
    if (nav && nav !== watched && window.ResizeObserver) {
      watched = nav;
      new ResizeObserver(() => { if (nav.offsetWidth) remeasure(); }).observe(nav);
    }
    if (!blob || !nav.offsetWidth) return;
    const list = items();
    if (!list.length) return;
    const nw = list[0].offsetWidth; // the marker fills its tab, so the gap to the bar is the same on every side
    if (nw !== w) {
      w = nw;
      blob.style.width = w + 'px';
      lens();
    }
    // no tab of the bar open: the pill hides, and when a tab opens again it appears right there instead of sliding in
    const none = !list.some((a) => a.classList.contains('on'));
    if (none || nav.classList.contains('noblob')) animate = false;
    nav.classList.toggle('noblob', none);
    target = slot(activeIndex());
    if (!animate || !x) {
      x = target; v = 0;
      draw();
    } else run();
  };
  const preview = (i) => {
    if (i === hover) return;
    hover = i;
    items().forEach((a, n) => a.classList.toggle('peek', n === i));
    if (i >= 0) navigator.vibrate?.(6);
  };
  document.addEventListener('pointerdown', (e) => {
    const n = e.target.closest?.('.bottomnav');
    if (!n || !n.querySelector('.navblob')) return;
    nav = n; blob = n.querySelector('.navblob');
    drag = { id: e.pointerId, x0: e.clientX, moved: false, left: n.getBoundingClientRect().left };
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.x0) < 8) return;
      drag.moved = true;
      nav.classList.add('dragging');
      try { nav.setPointerCapture(drag.id); } catch {}
    }
    const list = items();
    target = Math.max(slot(0), Math.min(slot(list.length - 1), e.clientX - drag.left));
    let best = 0;
    list.forEach((a, i) => { if (Math.abs(slot(i) - target) < Math.abs(slot(best) - target)) best = i; });
    preview(best);
    run();
  });
  const up = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.moved) return;
    nav.classList.remove('dragging');
    const list = items();
    const i = hover >= 0 ? hover : activeIndex();
    preview(-1);
    target = slot(i);
    run();
    nav.dataset.dragged = '1';
    setTimeout(() => delete nav.dataset.dragged, 300);
    if (e.type === 'pointerup' && !list[i].classList.contains('on')) location.hash = list[i].getAttribute('href');
    else place();
  };
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
  // the tap that ends a drag must not count as a tap on the tab under the finger
  document.addEventListener('click', (e) => {
    const n = e.target.closest?.('.bottomnav');
    if (n?.dataset.dragged) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  // back from the background (phone app, other tab), a resize or a late layout: measure again so the pill is always there.
  // A slide that is running keeps going to the new spot: these events often come together with the tap (the app gets
  // focus, the bars around it change), and jumping there would swallow the slide
  function remeasure() {
    if (drag) return;
    w = 0;
    place(!!raf);
  }
  addEventListener('resize', remeasure);
  document.addEventListener('visibilitychange', () => document.hidden || remeasure());
  addEventListener('pageshow', remeasure);
  addEventListener('focus', remeasure);
  return { place };
})();
// Colours from the current cover: the accent when "From cover" is picked, the background tint when dynamic colours are on
let dynFor = null;
const ACCENT_VARS = ['--accent', '--accent-ink', '--accent2'];
function applyDyn(tr, force = false) {
  const root = document.documentElement;
  // Green keeps its green; it only takes the cover's colour for the player background
  const green = curTheme() === 'green';
  const wantAccent = accentNow() === 'cover';
  const clear = () => {
    root.classList.remove('dyn');
    [...ACCENT_VARS, '--dyn-bg'].forEach((k) => root.style.removeProperty(k));
    customAccent();
  };
  const id = (prefs.dynamic || wantAccent || green) && tr ? tr.id : null;
  if (id === dynFor && !force) return;
  dynFor = id;
  if (!id) return clear();
  const url = coverUrl(id);
  if (!url) return clear();
  colorFromUrl(url).then((p) => {
    if (dynFor !== id) return;
    if (!p) return clear();
    if (wantAccent) {
      root.style.setProperty('--accent', p.accent);
      root.style.setProperty('--accent2', p.accent2);
      root.style.setProperty('--accent-ink', p.ink);
    } else customAccent();
    if (prefs.dynamic || green) {
      root.style.setProperty('--dyn-bg', p.bg);
      root.classList.toggle('dyn', !!prefs.dynamic);
    } else {
      root.style.removeProperty('--dyn-bg');
      root.classList.remove('dyn');
    }
    // the mini player (maybe in its own window) takes the colours of the cover too
    if (typeof gMiniPaint === 'function') gMiniPaint();
    paintBars?.();
  });
}
applyPrefs();
// Settings → Snow: the overlay module is fetched only once it is switched on; not in plain Green (an extra there)
let snowMod = null;
function snowSync() {
  if (!prefs.snow || gPure()) return snowMod?.stop();
  import('./snow.js').then((m) => {
    snowMod = m;
    if (!prefs.snow || gPure()) return;
    snowCover();
    m.start();
  }).catch(() => {});
}
/** The snow pauses while the chill room or the big player covers the screen. Called after either opens or closes. */
function snowCover() {
  snowMod?.cover?.(!!chill || !!$('#fs')?.classList.contains('open'));
  liveCover();
}
/** The animated background rests while the chill room or the big player covers the screen. */
function liveCover() {
  liveMod?.cover?.(!!chill || !!$('#fs')?.classList.contains('open'));
}
snowSync();

/* Android: the strip behind the status bar takes the colour of what is at the top of the page right now
   (big player, a tinted album or artist header, or the plain background), nothing moves. */
const paintBars = (() => {
  if (!window.MusikAndroid?.setBars) return () => {};
  const probe = document.createElement('i');
  probe.style.cssText = 'position:fixed;width:0;height:0;visibility:hidden;pointer-events:none';
  const hex = (css) => {
    if (!probe.isConnected) document.body.appendChild(probe);
    probe.style.backgroundColor = '';
    probe.style.backgroundColor = css;
    const v = getComputedStyle(probe).backgroundColor;
    const m = v.match(/[\d.]+/g);
    if (!m) return null;
    let [r, g, b] = m.map(Number);
    if (/color\(srgb/.test(v)) [r, g, b] = [r, g, b].map((x) => x * 255);
    return '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
  };
  let last = '', lastB = '', raf = 0;
  const now = () => {
    raf = 0;
    const root = getComputedStyle(document.documentElement);
    const bg = root.getPropertyValue('--bg').trim() || '#111214';
    let c = bg;
    const fs = document.getElementById('fs');
    if (fs?.classList.contains('open')) {
      const full = document.querySelector('.fs-queue.full');
      if (full) c = getComputedStyle(full).backgroundColor !== 'rgba(0, 0, 0, 0)' ? getComputedStyle(full).backgroundColor : bg;
      else if (document.documentElement.classList.contains('dyn') || curTheme() === 'green') c = root.getPropertyValue('--dyn-bg').trim() || bg;
    } else {
      const head = document.querySelector('#view .detail-head.tinted');
      const sc = document.getElementById('content')?.scrollTop || 0;
      const tint = head && getComputedStyle(head).getPropertyValue('--tint').trim();
      if (tint && head.getBoundingClientRect().top > -200) c = `color-mix(in srgb, ${tint} ${Math.max(0, 100 - sc / 3).toFixed(0)}%, ${bg})`;
    }
    // the navigation bar at the bottom takes the colour of the bottom of the page (plain background, or the open sheet)
    let cb = bg;
    const fullSheet = fs?.classList.contains('open') && document.querySelector('.fs-queue.full');
    if (fullSheet && getComputedStyle(fullSheet).backgroundColor !== 'rgba(0, 0, 0, 0)') cb = getComputedStyle(fullSheet).backgroundColor;
    const h = hex(c) || hex(bg);
    const hb = hex(cb) || hex(bg);
    if (h && h !== last) { last = h; window.MusikAndroid.setBars(h); }
    if (hb && hb !== lastB && window.MusikAndroid.setNavBar) { lastB = hb; window.MusikAndroid.setNavBar(hb); }
  };
  const later = () => { if (!raf) raf = requestAnimationFrame(now); };
  document.addEventListener('scroll', later, { capture: true, passive: true });
  new MutationObserver(later).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-mode', 'data-oled'] });
  return later;
})();

let player = null;
let spiceMod = null; // Spicetify (web/js/spice.js), loaded only in Green with the Spicetify switch on
let viz = null;
let miniViz = null;
// visualizer tuning from the settings: sensitivity, lows / mids / highs, accent or rainbow colours
function applyVizTune() {
  Object.assign(vizTune, {
    sens: Number(prefs.vizSens ?? 1),
    bass: Number(prefs.vizBass ?? 1),
    mid: Number(prefs.vizMid ?? 1),
    high: Number(prefs.vizHigh ?? 1),
    color: ['rainbow', 'flow'].includes(prefs.vizColor) ? prefs.vizColor : 'accent',
    speed: Number(prefs.vizSpeed ?? 1),
    delay: Number(prefs.vizDelay || 0)
  });
}
applyVizTune();
/** Platform logos (Spotify, YouTube ...) next to songs and lists can be switched off in the settings. */
function applyLogos() {
  document.documentElement.classList.toggle('nologos', prefs.logos === false);
}
/** The Discord button next to the profile picture can be hidden in the settings. */
function applyDiscordBtn() {
  document.documentElement.classList.toggle('nodiscord', prefs.discordBtn === false);
}
applyDiscordBtn();
applyLogos();
let sameOrigin = null;
// ---------- offline: the apps run a small server on the device that keeps copies of playlists ----------
let offlineMode = false; // this page comes from that server on the device
const OFFCB = {};
let offN = 0;
const offline = {
  ok: () => !!(window.MusikAndroid?.offlineCall || window.musikDesktop?.offlineCall),
  call(method, path, body) {
    const A = window.MusikAndroid;
    const b = body === undefined ? '' : JSON.stringify(body);
    if (A?.offlineCall)
      return new Promise((res) => setTimeout(() => {
        let r = null;
        try { r = JSON.parse(A.offlineCall(method, path, b) || 'null'); } catch {}
        res(r);
      }, 0));
    return new Promise((res) => {
      const id = ++offN;
      OFFCB[id] = res;
      window.musikDesktop.offlineCall(method, path, b, id);
      setTimeout(() => OFFCB[id] && (delete OFFCB[id], res(null)), 20000);
    });
  },
  status: () => offline.call('GET', '/api/offline/status').then((r) => r?.sets || []),
  add: (key, name, tracks) =>
    offline.call('POST', '/api/offline/add', {
      server: conn.server,
      token: conn.token,
      id: Number(String(key).replace(/^pl/, '')) || 0,
      key,
      name,
      user: conn.user?.name || '',
      // every song of the list: own files by id, streaming songs by name (the server finds them on YouTube)
      items: tracks.filter((x) => x && !x._off).map((x) => (x.ext ? { ext: true, title: x.title, artist: x.artist || '', album: x.album || '', duration: x.duration || 0, cover: extCovers.get(x.id) || '' } : { id: x.id, title: x.title, artist: x.artist || '', has_cover: x.has_cover !== false }))
    }),
  remove: (key) => offline.call('POST', '/api/offline/remove', { key })
};
window.__musikOff = (id, txt) => {
  const f = OFFCB[id];
  delete OFFCB[id];
  let r = null;
  try { r = JSON.parse(txt); } catch {}
  f?.(r);
};
const goOnline = () => (window.MusikAndroid?.goOnline ? window.MusikAndroid.goOnline() : window.musikDesktop?.goOnline?.());
let state = { route: '', cache: {} };

// ---------- helpers ----------
function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
// every artist name leads straight to that artist's page
const findArtistHref = (name, src = '') => `#/findartist?name=${encodeURIComponent(name)}${src ? '&src=' + encodeURIComponent(src) : ''}`;
function artistRefs(tr) {
  if (!tr) return [];
  // a podcast episode: the show stands where the artist would
  if (tr.pod) return tr.pod.showTitle ? [{ name: tr.pod.showTitle, href: `#/podcast/${tr.pod.show}` }] : [];
  if (!tr.ext) {
    const n = tr.artist || tr.album_artist;
    return n ? [{ name: n, href: `#/artist?name=${encodeURIComponent(n)}` }] : [];
  }
  const src = tr.ext.source;
  if (tr.artists?.length) return tr.artists.map((a) => ({ name: a.name, href: src === 'spotify' && a.id ? `#/spartist?id=${encodeURIComponent(a.id)}` : findArtistHref(a.name, src) }));
  return String(tr.artist || '').replace(/\s*[-–]\s*Topic\b/gi, '').split(/,\s+/).map((n) => n.trim()).filter(Boolean).map((n) => ({ name: n, href: findArtistHref(n, src) }));
}
function artistLinks(tr) {
  const refs = artistRefs(tr);
  return refs.length ? refs.map((a) => `<a class="alink" href="${esc(a.href)}">${esc(a.name)}</a>`).join(', ') : esc(artistName(tr));
}
function artistText(tr) {
  const refs = artistRefs(tr);
  return refs.length ? refs.map((a) => esc(a.name)).join(', ') : esc(artistName(tr));
}
function albumLink(tr) {
  if (!tr.album) return '';
  const href = !tr.ext ? albumHref(tr.album, tr.album_artist || tr.artist) : tr.ext.source === 'spotify' && tr.album_id ? `#/spalbum?id=${encodeURIComponent(tr.album_id)}` : '';
  return href ? `<a class="alink" href="${href}">${esc(tr.album)}</a>` : esc(tr.album);
}
function artistName(tr) {
  return String(tr.artist || tr.album_artist || '').replace(/\s*[-–]\s*Topic\b/gi, '').trim() || t('unknownArtist');
}
/** The sharpest version a platform offers of a cover, for the places where it is shown large. */
function sharpCover(u) {
  if (!u) return u;
  if (/dzcdn\.net|deezer/.test(u)) return u.replace(/\/\d+x\d+-/, '/1000x1000-');
  if (/i\.scdn\.co\/image\//.test(u)) return u.replace(/ab67616d0000(1e02|4851)/, 'ab67616d0000b273').replace(/ab676161000(05174|0f178)/, 'ab6761610000e5eb').replace(/ab67706c0000(da84|d72c)/, 'ab67706c0000bebb');
  if (/i\.ytimg\.com\/vi\//.test(u)) return u.replace(/\/(mq|hq|sd)?default\.jpg/, '/maxresdefault.jpg');
  if (/googleusercontent\.com|ggpht\.com/.test(u)) return u.replace(/=w\d+-h\d+[^?]*/, '=w1000-h1000-l90-rj').replace(/=s\d+[^?]*/, '=s1000');
  return u;
}
/* Spotify songs that came without a cover (or with only their playlist's cover): the server looks the real
   album cover up once (like the Msik bot, from Spotify's public page) and keeps it for every device. */
const healAlias = new Map(); // ids of rows that show a Spotify song under another id (rows of imported playlists)
const healAsked = new Set();
let healQ = new Set();
let healT = 0;
function spotifyIdOf(id) {
  const m = /^spotify:([A-Za-z0-9]{10,40})$/.exec(String(id || ''));
  return m ? m[1] : healAlias.get(String(id)) || '';
}
function healCover(sp) {
  if (!sp || healAsked.has(sp)) return;
  healAsked.add(sp);
  healQ.add(sp);
  clearTimeout(healT);
  healT = setTimeout(healRun, 80);
}
async function healRun() {
  const ids = [...healQ];
  healQ = new Set();
  for (let i = 0; i < ids.length; i += 40) {
    const r = await get('/api/spotify/covers?ids=' + ids.slice(i, i + 40).join(',')).catch(() => null);
    if (r) for (const [sp, url] of Object.entries(r)) url && healed(sp, url);
  }
}
function healed(sp, url) {
  const key = 'spotify:' + sp;
  extCovers.set(key, url);
  for (const [cid, s] of healAlias) if (s === sp) extCovers.set(cid, url);
  document.querySelectorAll(`[data-heal="${sp}"]`).forEach((el) => {
    const tmp = document.createElement('div');
    tmp.innerHTML = coverImg(el.dataset.hid, el.dataset.hcls || '');
    el.replaceWith(tmp.firstChild);
  });
  focusBanners();
  // the songs played lately keep it too
  const h = extHistory();
  if (h.some((x) => x.id === key && x.cover !== url)) {
    h.forEach((x) => x.id === key && (x.cover = url));
    try {
      localStorage.setItem(histKey(), JSON.stringify(h));
    } catch {}
  }
  if (typeof player !== 'undefined' && player?.current?.id === key) applyDyn(player.current, true);
}
/** Imported Spotify playlists read without a sign-in used to give every song the playlist's cover: drop those so the real one is looked up. */
function fixImportCovers(r) {
  if (!r?.items) return r;
  const album = /\/album\//.test(r.url || '');
  for (const it of r.items) {
    if (it.local || it.source !== 'spotify' || !it.ext_id) continue;
    if (!album && it.cover && r.cover && it.cover === r.cover && r.items.length > 1) it.cover = '';
    healAlias.set('off:' + it.pos, it.ext_id);
    healAlias.set('ro:' + it.pos, it.ext_id);
  }
  return r;
}
const getImport = (id) => get('/api/imports/' + id).then(fixImportCovers);
function coverImg(id, cls = '') {
  if (typeof id === 'string' && genCovers.has(id)) return genCoverHtml(id, cls);
  if (!id) return `<div class="cover ${cls} ph">${icon('note')}</div>`;
  const ph = `this.parentNode.classList.add('ph');this.parentNode.innerHTML='${icon('note').replace(/"/g, '&quot;')}'`;
  const url = coverUrl(id);
  if (!url && typeof id === 'string') {
    const sp = spotifyIdOf(id);
    if (sp) {
      healCover(sp);
      return `<div class="cover ${cls} ph" data-heal="${esc(sp)}" data-hid="${esc(id)}" data-hcls="${esc(cls)}">${icon('note')}</div>`;
    }
  }
  const sharp = /\b(huge|xl)\b/.test(cls) ? sharpCover(url) : url;
  // the url ends up inside a JS string in an HTML attribute: escape everything but plain url chars as \uXXXX
  const jsUrl = "'" + String(url).replace(/[^\w.:/-]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + "'";
  // the sharp one may be missing (YouTube has no large picture for every video): fall back to the normal one first
  const onerr = sharp !== url ? `if(!this.dataset.fb){this.dataset.fb=1;this.src=${jsUrl}}else{${ph}}` : ph;
  // YouTube answers a missing large picture with a grey 120px placeholder instead of an error
  const onload = sharp !== url && /ytimg/.test(url) ? ` onload="if(this.naturalWidth<=120&&!this.dataset.fb){this.dataset.fb=1;this.src=${jsUrl}}"` : '';
  return `<div class="cover ${cls}"><img loading="lazy" alt="" src="${esc(sharp)}"${onload} onerror="${onerr}"></div>`;
}
function songCount(n) {
  return n === 1 ? t('song') : t('songs', { n });
}

// ---------- in-app messages: four presets, each with its own place, shape, entrance and exit (settings → General) ----------
const TOAST_STYLES = ['pop', 'strip', 'note', 'edge'];
// the two presets before 2.4.6 carry on as their closest new one
const TOAST_OLD = { slide: 'edge', island: 'note' };
const toastPref = () => {
  const v = TOAST_OLD[prefs.toastStyle] || prefs.toastStyle;
  return TOAST_STYLES.includes(v) ? v : 'pop';
};
// Green stays plain (a short fade and rise, like the big streaming app); Liquid Glass turns Pop into a calm glass rise
const toastStyle = () => {
  const theme = curTheme();
  const st = toastPref();
  return theme === 'green' ? 'plain' : theme === 'glass' && st === 'pop' ? 'glass' : st;
};
/** Settings: every preset as a small screen that keeps playing its message, so they can be compared before one is picked. */
function toastPicker() {
  const cur = toastPref();
  const tile = (v) =>
    `<button type="button" class="wall-t tp-t ${cur === v ? 'on' : ''}" data-prefseg="toastStyle" data-v="${v}" aria-pressed="${cur === v}"><i class="tp" data-tp="${v}" aria-hidden="true"><b class="tp-nav"></b><em class="tp-msg"><s></s><u></u></em></i><span>${esc(t('toast_' + v))}</span></button>`;
  return `<div class="wall-grid toast-grid" role="group" aria-label="${esc(t('toastStyle'))}">${TOAST_STYLES.map(tile).join('')}</div>`;
}
const TOAST_ICON = { ok: 'check', err: 'alert', info: 'info', pod: 'mic' };
let toastTimer, toastOutTimer, lastErrText = '';
/** The toast on screen leaves as a copy that fades out right where it is, while the new message comes in: no jump, no pop. */
function toastGhost(el) {
  const ghost = el.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.removeAttribute('role');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.classList.add('ghost');
  // a toast already on its way out carries on from where it was instead of starting its exit again
  const left = el.classList.contains('out') ? el.getAnimations().find((a) => a.effect?.target === el && !a.effect.pseudoElement)?.currentTime : 0;
  ghost.classList.add('out');
  el.after(ghost);
  if (left) for (const a of ghost.getAnimations()) if (a.effect?.target === ghost) a.currentTime = left;
  const drop = () => ghost.remove();
  ghost.addEventListener('animationend', (e) => e.target === ghost && drop());
  setTimeout(drop, 400);
}
/** Show a short message. kind: ok (default), err, info or pod; errors from errorText() are found on their own. */
function toast(msg, kind, tag) {
  const el = $('#toast');
  if (!el) return;
  if (!kind) kind = msg && (msg === lastErrText || msg === t('error')) ? 'err' : 'ok';
  lastErrText = '';
  const ms = kind === 'err' ? 3600 : kind === 'pod' ? 3200 : 2400;
  clearTimeout(toastTimer);
  clearTimeout(toastOutTimer);
  // the same kind of message again while it shows (volume keys held): only its text changes and it stays longer
  const same = tag && el.dataset.tag === tag && el.classList.contains('show') && !el.classList.contains('out');
  if (same) {
    el.querySelector('.t-msg').textContent = msg;
    const bar = el.querySelector('.t-bar');
    if (bar) {
      bar.style.animation = 'none';
      void bar.offsetWidth;
      bar.style.animation = '';
    }
  } else {
    if (el.classList.contains('show')) toastGhost(el);
    if (tag) el.dataset.tag = tag;
    else delete el.dataset.tag;
    el.dataset.kind = TOAST_ICON[kind] ? kind : 'ok';
    el.dataset.style = toastStyle();
    el.style.setProperty('--toast-ms', ms + 'ms');
    el.innerHTML = `<span class="t-ic">${icon(TOAST_ICON[el.dataset.kind])}</span><span class="t-txt"><span class="t-head">${esc(t('toastK_' + el.dataset.kind))}</span><span class="t-msg">${esc(msg)}</span></span><i class="t-bar"></i>`;
    el.classList.remove('show', 'out');
    void el.offsetWidth; // restart the entrance when a second message follows right away
    el.classList.add('show');
  }
  toastTimer = setTimeout(() => {
    el.classList.add('out');
    // hidden once its exit has played (the timer only in case no animation runs, e.g. a hidden window)
    const done = () => {
      clearTimeout(toastOutTimer);
      el.removeEventListener('animationend', onEnd);
      if (el.classList.contains('out')) el.classList.remove('show', 'out');
    };
    const onEnd = (e) => e.target === el && done();
    el.addEventListener('animationend', onEnd);
    toastOutTimer = setTimeout(done, 400);
  }, ms);
}

function errorText(e) {
  return (lastErrText = errorTextOf(e));
}
function errorTextOf(e) {
  if (e instanceof ApiError) {
    if (e.code === 'offline') return t('serverUnreachable');
    const k = t(e.code);
    return k === e.code ? t('error') : k;
  }
  const m = e?.message && t(e.message);
  return m && m !== e.message ? m : t('error');
}

// Simple modal dialog. fields: [{name, label, type, value}]
function dialog({ title, text = '', fields = [], ok = t('save'), danger = false }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<form class="modal" novalidate>
      <h3>${esc(title)}</h3>${text ? `<p class="muted">${esc(text)}</p>` : ''}
      ${fields
        .map((f) =>
          f.type === 'checkbox'
            ? `<label class="check"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}><span>${esc(f.label)}</span></label>`
            : `<label class="field"><span>${esc(f.label)}</span><input name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value || '')}" autocomplete="off"></label>`
        )
        .join('')}
      <div class="modal-actions"><button type="button" class="btn ghost" data-x>${t('cancel')}</button><button class="btn ${danger ? 'danger' : 'primary'}">${esc(ok)}</button></div>
    </form>`;
    document.body.appendChild(wrap);
    const form = wrap.querySelector('form');
    const close = (v) => {
      wrap.remove();
      resolve(v);
    };
    wrap.addEventListener('mousedown', (e) => e.target === wrap && close(null));
    wrap.querySelector('[data-x]').onclick = () => close(null);
    form.onsubmit = (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) out[f.name] = f.type === 'checkbox' ? form.elements[f.name].checked : form.elements[f.name].value;
      close(out);
    };
    setTimeout(() => (form.querySelector('input') || form.querySelector('.btn.primary,.btn.danger'))?.focus(), 30);
  });
}

// ---------- context menu ----------
let menuClosed = { el: null, at: 0 };
// on a phone every menu is a sheet that slides up from the bottom, like in the original phone app
const sheetMode = () => matchMedia(PHONE_MQ).matches;
/** opts.head = { cover: html, title, sub } shows what the menu is about above the list (phone sheet only). */
function menu(anchor, items, opts = {}) {
  if (sheetMode()) return sheetMenu(items, opts);
  // a second press on the button of an open menu just closes it
  const el = anchor instanceof Element ? anchor : null;
  if (el && menuClosed.el === el && Date.now() - menuClosed.at < 500) return (menuClosed = { el: null, at: 0 });
  closeMenu();
  const m = document.createElement('div');
  m._anchor = el;
  m.className = 'menu';
  // no separator at the start, the end or twice in a row
  items = items.filter(Boolean).filter((it, i, a) => it !== '-' || (i > 0 && i < a.length - 1 && a[i - 1] !== '-'));
  m.innerHTML = items
    .map((it, i) => (it === '-' ? '<hr>' : `<button data-i="${i}" class="${it.danger ? 'danger' : ''}">${it.svg || (it.icon ? icon(it.icon) : '')}<span>${esc(it.label)}</span></button>`))
    .join('');
  document.body.appendChild(m);
  const list = items.filter(Boolean);
  m.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    closeMenu();
    Promise.resolve(list[Number(b.dataset.i)]?.run?.()).catch((err) => toast(errorText(err)));
  });
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth;
  const mh = m.offsetHeight;
  // at the pointer for right click and long press, under the button otherwise
  const atPoint = anchor.clientX != null;
  let x = atPoint ? Math.min(anchor.clientX, innerWidth - mw - 8) : Math.min(r.right - mw, innerWidth - mw - 8);
  let y = atPoint ? anchor.clientY : r.bottom + 4;
  if (y + mh > innerHeight - 8) y = Math.max(8, (atPoint ? anchor.clientY : r.top) - mh - 4);
  m.style.left = Math.max(8, x) + 'px';
  m.style.top = y + 'px';
  m._from = anchor;
  morphIn(m, anchor);
  setTimeout(() => addEventListener('mousedown', outside), 0);
  function outside(e) {
    if (m.contains(e.target)) return;
    if (m._anchor && m._anchor.contains(e.target)) menuClosed = { el: m._anchor, at: Date.now() };
    closeMenu();
  }
  m._outside = outside;
}
/** The phone menu: grip, a head with cover, title and artist, then big rows; pulled down or tapped beside, it goes away. */
let sheetAt = 0;
function sheetMenu(items, opts) {
  // a long press sends its own timer and the system's context menu event: the second one finds the fresh sheet and stays out
  if ($('.menu.msheet:not(.lg-ghost)') && performance.now() - sheetAt < 700) return;
  sheetAt = performance.now();
  closeMenu();
  // the sheet has no separators, rows follow each other like in the original
  const list = items.filter((it) => it && it !== '-');
  const h = opts.head;
  const wrap = document.createElement('div');
  wrap.className = 'msheet-wrap';
  const head = h
    ? `<div class="msh-head${h.cover ? '' : ' plain'}">${h.cover || ''}<div class="msh-text"><div class="msh-title">${esc(h.title || '')}</div>${h.sub ? `<div class="msh-sub">${esc(h.sub)}</div>` : ''}</div></div>`
    : '';
  wrap.innerHTML = `<div class="menu msheet" role="menu"${h?.title ? ` aria-label="${esc(h.title)}"` : ''}><i class="msh-grip"></i>${head}<div class="msh-list">${list
    .map((it, i) => `<button role="menuitem" data-i="${i}" class="${it.danger ? 'danger' : ''}">${it.icon ? icon(it.icon) : '<i class="ic"></i>'}<span>${esc(it.label)}</span></button>`)
    .join('')}</div></div>`;
  document.body.appendChild(wrap);
  const m = wrap.firstElementChild;
  const box = m.querySelector('.msh-list');
  // the cover copied for the head has no inline fallback: a picture that fails becomes the note placeholder
  const img = m.querySelector('.msh-head img');
  const noPic = () => img.parentNode && (img.parentNode.classList.add('ph'), (img.parentNode.innerHTML = icon('note')));
  if (img) img.complete && !img.naturalWidth ? noPic() : img.addEventListener('error', noPic, { once: true });
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let closing = false;
  m._close = () => {
    if (closing) return;
    closing = true;
    clearTimeout(m._lensT);
    m.classList.add('lg-ghost');
    wrap.classList.add('closing');
    if (reduce()) return wrap.remove();
    // from where the finger left it (or from its place) down out of the screen
    m.style.transition = 'transform 0.22s cubic-bezier(0.4, 0, 1, 1)';
    m.style.transform = 'translateY(100%)';
    setTimeout(() => wrap.remove(), 230);
  };
  let moved = false;
  wrap.addEventListener('click', (e) => {
    if (closing) return;
    if (e.target === wrap) return closeMenu();
    const b = e.target.closest('button[data-i]');
    if (!b || moved) return;
    closeMenu();
    Promise.resolve().then(() => list[Number(b.dataset.i)]?.run?.()).catch((err) => toast(errorText(err)));
  });
  // dragging: up makes a long sheet tall, down follows the finger and lets it go past a quarter of its height or with a flick
  let d = null;
  m.addEventListener('touchstart', (e) => {
    if (closing || e.touches.length > 1) return;
    const y = e.touches[0].clientY;
    d = { y0: y, y, t: performance.now(), v: 0, dy: 0, on: false, fromList: box.contains(e.target) };
    moved = false;
  }, { passive: true });
  m.addEventListener('touchmove', (e) => {
    if (!d) return;
    const y = e.touches[0].clientY;
    const now = performance.now();
    d.v = (y - d.y) / Math.max(1, now - d.t);
    d.y = y;
    d.t = now;
    const dy = y - d.y0;
    if (Math.abs(dy) > 8) moved = true;
    const tall = m.classList.contains('full') || box.scrollHeight <= box.clientHeight + 1;
    if (!d.on) {
      // decided on the first move: a list that can still scroll up, or a tall list scrolled by an upward finger, keeps the finger
      if (d.fromList && (box.scrollTop > 0 || (dy < 0 && tall))) return void (d = null);
      if (dy < 0 && !tall) {
        if (e.cancelable) e.preventDefault();
        if (dy < -8) {
          m.classList.add('full');
          d = null;
        }
        return;
      }
      if (dy <= 0) return;
      // the sheet takes the finger before the page can start its own stretch; a touch in the list only once it is clearly a pull down
      if (!d.fromList && e.cancelable) e.preventDefault();
      if (dy < 8) return;
      d.on = true;
      m.style.transition = 'none';
    }
    if (e.cancelable) e.preventDefault();
    d.dy = Math.max(0, dy);
    m.style.transform = `translateY(${d.dy}px)`;
  }, { passive: false });
  const end = () => {
    if (!d) return;
    const x = d;
    d = null;
    if (!x.on) return;
    // a finger that stood still before letting go throws nothing
    const v = performance.now() - x.t > 80 ? 0 : x.v;
    if (x.dy > m.offsetHeight * 0.25 || v > 0.6) return closeMenu();
    m.style.transition = reduce() ? 'none' : 'transform 0.28s cubic-bezier(0.2, 0.9, 0.25, 1)';
    m.style.transform = '';
  };
  m.addEventListener('touchend', end);
  m.addEventListener('touchcancel', end);
}
function closeMenu() {
  $('.menu.msheet:not(.lg-ghost)')?._close();
  const m = $('.menu:not(.lg-ghost):not(.msheet)');
  if (m) {
    removeEventListener('mousedown', m._outside);
    // Liquid Glass: the menu melts back into its button, the rest of the app already sees it closed
    m.classList.add('lg-ghost');
    morphOut(m, m._from instanceof Element && m._from.isConnected ? m._from : null).then(() => m.remove());
  }
}

// a song as an entry of an imported playlist (works for own files and songs from other platforms)
function itemOf(tr) {
  if (tr.ext) return { source: tr.ext.source, ext_id: String(tr.ext.id || ''), title: tr.title, artist: artistName(tr), album: tr.album || '', duration: tr.duration || 0, cover: extCovers.get(tr.id) || '', url: tr.ext.url || '' };
  return { source: 'files', ext_id: '', title: tr.title, artist: tr.artist || '', album: tr.album || '', duration: tr.duration || 0, cover: '', url: '' };
}
/** "Add to playlist": every own playlist and imported playlist, newest order like the sidebar, plus a new one. */
async function pickPlaylist(tracks) {
  tracks = tracks.filter((x) => x && !x._off);
  const [lists, imps] = await Promise.all([get('/api/playlists').catch(() => []), get('/api/imports').catch(() => [])]);
  const local = tracks.every((x) => !x.ext && typeof x.id === 'number');
  const done = (name) => {
    toast(t('addedTo', { name }));
    state.cache.playlists = null;
    renderSidebarPlaylists();
  };
  const all = [
    // own playlists hold songs from this server; songs from other platforms go into the imported ones
    ...(local ? lists.filter((p) => p.canEdit !== false) : []).map((p) => ['playlist:' + p.id, {
      label: p.name,
      icon: 'queue',
      run: async () => {
        await post(`/api/playlists/${p.id}/tracks`, { trackIds: tracks.map((x) => x.id) });
        done(p.name);
      }
    }]),
    ...imps.map((im) => ['import:' + im.id, {
      label: im.name,
      icon: 'queue',
      run: async () => {
        await post(`/api/imports/${im.id}/items`, { items: tracks.map(itemOf) });
        done(im.name);
      }
    }])
  ];
  const items = [];
  if (tracks.length === 1 && !tracks[0]._off) {
    const tr = tracks[0];
    items.push({ label: isLiked(tr) ? t('unlike') : t('likes'), icon: isLiked(tr) ? 'heartFill' : 'heart', run: () => toggleLike(tr) }, '-');
  }
  items.push(...byPlOrder(all, (x) => x[0]).map((x) => x[1]));
  if (all.length) items.push('-');
  items.push({
    label: t('newPlaylist'),
    icon: 'plus',
    run: async () => {
      const r = await dialog({ title: t('newPlaylist'), fields: [{ name: 'name', label: t('playlistName') }], ok: t('create') });
      const name = r?.name?.trim();
      if (!name) return;
      if (local) await post('/api/playlists', { name, trackIds: tracks.map((x) => x.id) });
      else {
        const im = await post('/api/imports', { source: tracks.find((x) => x.ext)?.ext.source || 'files', name, items: tracks.map(itemOf) });
        await post(`/api/imports/${im.id}/playlist`, {});
      }
      done(name);
    }
  });
  return items;
}

/** The menu entry "Remove from this playlist" (own and shared playlists you may change, imported playlists). */
function removeItem(tr, ctx) {
  const pid = ctx.playlistId, iid = ctx.importId;
  if (!pid && !iid) return null;
  return {
    label: t('removeFromPl'),
    icon: 'minusCircle',
    run: async () => {
      const name = $('#view .detail-head h1')?.textContent || '';
      try {
        // the server takes the song at its shown place, or the same song nearest to it if the list changed meanwhile
        if (pid) await post(`/api/playlists/${pid}/tracks/remove`, { items: [{ pos: ctx.plPos ?? ctx.position, id: tr.id }] });
        else await post(`/api/imports/${iid}/items/remove`, { items: [{ pos: ctx.item?.pos ?? -1, source: ctx.item?.source || '', ext_id: ctx.item?.ext_id || '', title: ctx.item?.title || tr.title, artist: ctx.item?.artist || '' }] });
      } catch (err) {
        toast(errorText(err));
        // the list may have changed anyway (answer lost on the way): show what the server holds now
        return render();
      }
      // the row folds away, then the page is drawn again with the new count and length
      const row = ctx.row;
      if (row?.isConnected && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        row.style.height = row.offsetHeight + 'px';
        row.classList.add('rm-out');
        requestAnimationFrame(() => (row.style.height = '0px'));
        await new Promise((r) => setTimeout(r, 220));
      }
      toast(name ? t('removedFromPl', { name }) : t('removedFromPlShort'));
      state.cache.playlists = null;
      renderSidebarPlaylists();
      // the search text in the playlist stays and filters the new list again
      const q = $('[data-plfilter]')?.value || '';
      const hash = location.hash;
      await render();
      const inp = location.hash === hash && q && $('[data-plfilter]');
      if (inp) { inp.value = q; inp.dispatchEvent(new Event('input', { bubbles: true })); }
    }
  };
}
/** What the song menu needs to know about the list a row belongs to. */
function rowCtx(listEl, row, i) {
  const tracks = state.lists?.[listEl.dataset.list];
  return {
    queueIndex: listEl.dataset.queue ? Number(row.dataset.q) : null,
    playlistId: listEl.dataset.playlist ? Number(listEl.dataset.playlist) : null,
    importId: listEl.dataset.import ? Number(listEl.dataset.import) : null,
    likes: listEl.dataset.likes != null,
    recent: RECENT_LISTS.has(listEl.dataset.list) || (state.route === 'recent' && !listEl.dataset.queue && !!listEl.closest('#view')),
    position: i,
    // a sorted playlist shows songs in another order than they are stored: the stored place
    plPos: tracks?.plPos?.[i],
    item: tracks?.items?.[i],
    row
  };
}

/** The head of a song's phone sheet: cover, title, artists. */
const trackHead = (tr) => ({ cover: coverImg(tr.id, 'msh-cover'), title: tr.title || '', sub: artistName(tr) });
// order of a song's phone sheet, taken from the original phone app (share first, then playlist, taste, queue, radio, album, artist)
const SHEET_ORDER = ['share', 'addpl', 'rmpl', 'taste', 'queue', 'next', 'like', 'radio', 'album', 'artist', 'open', 'rmqueue', 'rmrecent', 'delete'];
function trackMenu(anchor, tr, ctx = {}) {
  const rm = removeItem(tr, ctx);
  if (rm) rm.k = 'rmpl';
  const head = { head: trackHead(tr) };
  // a song the app cannot play (imported, not found anywhere): only taking it out of the playlist makes sense
  if (tr._off) return rm ? menu(anchor, [rm], head) : toast(t('notAvailable', { src: t('src_' + tr._src) }), 'info');
  let items = [
    { k: 'next', label: t('playNext'), icon: 'next', run: () => (player.playNext([tr]), toast(t('playsNext'))) },
    !tr._off && { k: 'like', label: isLiked(tr) ? (ctx.likes ? t('removeLikes') : t('unlike')) : t('like'), icon: isLiked(tr) ? 'heartFill' : 'heart', run: () => toggleLike(tr) },
    { k: 'queue', label: t('addQueue'), icon: 'queue', run: () => (player.add([tr]), toast(t('addedQueue'))) },
    {
      k: 'addpl',
      label: t('addPlaylist'),
      icon: 'plus',
      run: async () => menu(anchor, await pickPlaylist([tr]), { head: { title: t('addPlaylist') } })
    },
    // like Spotify: right under "Add to playlist"
    rm,
    !tr.ext && { k: 'radio', label: t('startRadio'), icon: 'radio', run: () => startRadio(tr) },
    { k: 'share', label: t('share'), icon: 'share', run: () => shareTrack(tr) },
    tr.ext?.url && { k: 'open', label: tr.ext.source === 'spotify' ? t('openInCatalog') : t('openOn', { src: t('src_' + tr.ext.source) }), icon: 'link', run: () => openExt(tr.ext.url) },
    '-',
    ...artistRefs(tr).slice(0, 4).map((a, i, l) => ({ k: 'artist', label: l.length > 1 ? `${t('goArtist')}: ${a.name}` : t('goArtist'), icon: 'user', run: () => go(a.href) })),
    tr.album && !tr.ext && {
      k: 'album',
      label: t('goAlbum'),
      icon: 'album',
      run: () => go(`#/album?album=${encodeURIComponent(tr.album)}&artist=${encodeURIComponent(tr.album_artist || tr.artist)}`)
    },
    tr.album && tr.album_id && tr.ext?.source === 'spotify' && { k: 'album', label: t('goAlbum'), icon: 'album', run: () => go(`#/spalbum?id=${encodeURIComponent(tr.album_id)}`) },
    ctx.queueIndex != null && { k: 'rmqueue', label: t('removeQueue'), icon: 'close', run: () => player.removeAt(ctx.queueIndex) },
    ctx.recent && { k: 'rmrecent', label: t('clearRecent'), icon: 'close', run: () => hideRecent(tr, ctx.row) },
    !tr._off && { k: 'taste', label: tasteExcluded(tr) ? t('tasteInclude') : t('tasteExclude'), icon: 'eyeOff', run: () => setTasteExcluded(tr, !tasteExcluded(tr)) },
    !tr.ext && !tr._off && Number.isInteger(Number(tr.id)) && conn.user?.admin && {
      k: 'delete',
      label: t('deleteSong'),
      icon: 'trash',
      danger: true,
      run: async () => {
        // only files on your own server, and only after a second yes
        if (!(await dialog({ title: t('deleteSongQ', { name: tr.title }), text: t('deleteSongText'), ok: t('delete'), danger: true }))) return;
        try {
          await api('DELETE', '/api/tracks/' + tr.id);
          toast(t('deletedSong', { name: tr.title }));
          render();
        } catch (err) {
          toast(errorText(err));
        }
      }
    }
  ];
  if (sheetMode()) items = items.filter((it) => it && it !== '-' && !(gPure() && (it.k === 'next' || it.k === 'like'))).sort((a, b) => SHEET_ORDER.indexOf(a.k) - SHEET_ORDER.indexOf(b.k));
  // Spicetify extensions add their own entries at the end, like in the original
  const sx = spiceMod ? spiceMod.ctxMenuItems([spiceMod.uriOf(tr)], anchor, spiceCtxUri()) : [];
  if (sx.length) items.push('-', ...sx);
  menu(anchor, items, head);
}

// ---------- taste profile: songs left out of it (like Spotify's "exclude from your taste profile") ----------
const tasteKey = (tr) => norm(`${artistName(tr).split(',')[0]}|${tr.title}`);
const tasteList = () => (Array.isArray(settings.tasteExclude) ? settings.tasteExclude : []);
const tasteExcluded = (tr) => tasteList().some((x) => (x.id != null && !tr.ext && x.id === tr.id) || x.key === tasteKey(tr));
async function setTasteExcluded(tr, on) {
  const key = tasteKey(tr);
  const rest = tasteList().filter((x) => x.key !== key && !(x.id != null && !tr.ext && x.id === tr.id));
  const list = on ? [{ id: tr.ext ? null : tr.id, key, title: tr.title, artist: artistName(tr) }, ...rest].slice(0, 500) : rest;
  try {
    await saveSettings({ tasteExclude: list });
    toast(on ? t('tasteExcluded') : t('tasteIncluded'));
    tasteChanged();
  } catch (err) {
    toast(errorText(err));
  }
  const box = $('#tastelist');
  if (box) box.innerHTML = tasteListHtml();
  document.querySelectorAll('[data-tastecount]').forEach((b) => (b.textContent = tasteCount()));
}
/** Left-out songs are gone from the start page, the library lists and the search tiles: their kept copies go, and a library or search page on screen is drawn again. */
function tasteChanged() {
  dropHome();
  delete state.cache.albums;
  delete state.cache.artists;
  if (state.route === 'library' || (state.route === 'search' && !$('#q')?.value.trim())) render();
}
// whole playlists (own, shared, imported, liked songs): every song in them stops counting (settings: tastePlaylists)
const tastePls = () => (Array.isArray(settings.tastePlaylists) ? settings.tastePlaylists.filter((x) => x && typeof x.ref === 'string') : []);
const tastePlRef = (ref) => (ref.startsWith('likes') ? 'likes' : ref);
const tastePlExcluded = (ref) => tastePls().some((x) => x.ref === tastePlRef(ref));
const tasteCount = () => tasteList().length + tastePls().length;
async function setTastePlExcluded(ref, name, on) {
  ref = tastePlRef(ref);
  const rest = tastePls().filter((x) => x.ref !== ref);
  const list = on ? [{ ref, name: String(name || '').slice(0, 80) }, ...rest].slice(0, 100) : rest;
  try {
    await saveSettings({ tastePlaylists: list });
    toast(on ? t('tastePlExcluded') : t('tastePlIncluded'));
    tasteChanged();
  } catch (err) {
    toast(errorText(err));
  }
  const box = $('#tastelist');
  if (box) box.innerHTML = tasteListHtml();
  document.querySelectorAll('[data-tastecount]').forEach((b) => (b.textContent = tasteCount()));
}
// the songs of those playlists as taste keys, for the app's own artist count; kept a minute per
// account and list, so a new like or a changed shared playlist is picked up on the next start page
let tastePlCache = { sig: null, at: 0, keys: new Set() };
async function tastePlKeys() {
  const refs = tastePls().map((x) => x.ref);
  if (!refs.length) return new Set();
  const sig = JSON.stringify([conn.server, conn.token, refs]);
  if (tastePlCache.sig !== sig || Date.now() - tastePlCache.at > 60000) {
    const r = await get('/api/taste/excluded').catch(() => null);
    // an answer for another account, or for a list that changed while it was on its way, is dropped
    const now = JSON.stringify([conn.server, conn.token, tastePls().map((x) => x.ref)]);
    if (r && now !== sig) return tastePlKeys();
    if (!r) return tastePlCache.sig === sig ? tastePlCache.keys : new Set();
    tastePlCache = { sig, at: Date.now(), keys: new Set((r.songs || []).map((x) => tasteKey(x))) };
  }
  return tastePlCache.keys;
}
async function tasteSkip() {
  const pl = await tastePlKeys();
  // read after the wait, so a song left out meanwhile is in it too
  const skip = new Set(tasteList().map((x) => x.key));
  for (const k of pl) skip.add(k);
  return skip;
}
const tasteListHtml = () => {
  const l = tasteList();
  const pls = tastePls();
  const plHtml = pls.length
    ? `<h4 class="tl-head">${t('tastePlList')}</h4>` +
      pls.map((x) => `<div class="tl-row"><div><b>${esc(x.ref === 'likes' ? settings.likesName || t('likes') : x.name || t('playlist'))}</b><small>${t('playlist')}</small></div><button class="btn small" data-tasteplinc="${esc(x.ref)}">${t('tasteInclude')}</button></div>`).join('')
    : '';
  const songHtml = l.length
    ? (pls.length ? `<h4 class="tl-head">${t('tasteSongList')}</h4>` : '') +
      l.map((x) => `<div class="tl-row"><div><b>${esc(x.title)}</b><small>${esc(x.artist || '')}</small></div><button class="btn small" data-tasteinc="${esc(x.key)}">${t('tasteInclude')}</button></div>`).join('')
    : '';
  return plHtml + songHtml || `<p class="muted small">${t('tasteNone')}</p>`;
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tasteplinc]');
  if (!b) return;
  const x = tastePls().find((y) => y.ref === b.dataset.tasteplinc);
  if (x) setTastePlExcluded(x.ref, x.name, false);
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tasteinc]');
  if (!b) return;
  const x = tasteList().find((y) => y.key === b.dataset.tasteinc);
  if (x) setTasteExcluded({ id: x.id, ext: x.id == null ? {} : null, title: x.title, artist: x.artist }, false);
});
// ---------- Discord: "Listening to Streyn" with the song and a button to the download page (desktop app) ----------
// Streyn's own app on Discord's developer portal; links.json on the website can set or change it without an app update
const DISCORD_APP_ID = '1586059268753457203';
const discordIdOk = (v) => /^\d{17,20}$/.test(String(v || '').trim());
let discordApp = DISCORD_APP_ID;
let discordT = 0, discordLast = '', discordStart = 0;
const discordClient = () => (discordIdOk(discordApp) ? discordApp : discordIdOk(prefs.discordId) ? String(prefs.discordId).trim() : '');
/** true on the desktop app once Streyn's Discord app is known; settings and the setup tour only offer the switch then */
function discordReady() {
  return typeof window.musikDesktop?.discord === 'function' && !!discordClient();
}
window.streynDiscordReady = discordReady;
function discordSync() {
  clearTimeout(discordT);
  discordT = setTimeout(() => {
    const D = window.musikDesktop;
    if (typeof D?.discord !== 'function') return;
    const client = discordClient();
    const tr = player?.current;
    let msg;
    if (!prefs.discord || !client || !tr || !player.playing) msg = { client, clear: true };
    else {
      const cover = tr.ext ? extCovers.get(tr.id) || '' : '';
      const dur = player.duration || tr.duration || 0;
      // Discord's bar runs in real time: a podcast at 1.5x ends sooner (songs always play at 1x), so both ends are scaled
      const rate = tr.pod && player.speed > 0 ? player.speed : 1;
      const start = Date.now() - Math.round(((player.position || 0) * 1000) / rate);
      // Discord refuses the whole status for picture links over 256 characters
      const pic = /^https:\/\//.test(cover) && cover.length <= 256 ? cover : 'https://musik.labtoso.de/icon-512.png';
      msg = { client, title: tr.title, artist: artistName(tr), album: tr.album || 'Streyn', cover: prefs.discordCover !== false ? pic : 'https://musik.labtoso.de/icon-512.png' };
      if (prefs.discordTime !== false) Object.assign(msg, { start, end: dur ? start + Math.round((dur * 1000) / rate) : undefined });
      if (prefs.discordLink !== false) Object.assign(msg, { url: 'https://musik.labtoso.de', label: t('discordBtn') });
    }
    // the clock moves on by itself: only a new song, pause, seek, speed or a changed length is sent again
    const key = JSON.stringify({ ...msg, start: msg.start && Math.round(msg.start / 3000), end: msg.end && Math.round((msg.end - msg.start) / 1000) });
    discordStart = msg.start || 0;
    if (key === discordLast) return;
    discordLast = key;
    D.discord(JSON.stringify(msg));
  }, 800);
}
// a seek moves the start of the progress bar in Discord; checked on the player's time ticks without delaying the debounce
function discordSeekCheck() {
  if (!discordStart || !prefs.discord || !player?.playing) return;
  const rate = player.current?.pod && player.speed > 0 ? player.speed : 1;
  if (Math.abs(Date.now() - ((player.position || 0) * 1000) / rate - discordStart) > 3000) {
    discordStart = 0;
    discordSync();
  }
}
async function startRadio(tr) {
  try {
    const list = await get(`/api/recommend/radio/${tr.id}?limit=40`);
    player.playList([tr, ...list], 0);
    toast(t('radioStarted'));
  } catch (e) {
    toast(errorText(e));
  }
}

// songs from Spotify, Deezer and YouTube can be liked too: kept on the server with their names and cover
const extLikes = new Map();
async function loadExtLikes() {
  const list = await get('/api/extlikes').catch(() => null);
  if (!list) return;
  extLikes.clear();
  for (const x of list) if (x?.id) extLikes.set(x.id, x);
}
const isLiked = (tr) => !!tr && (tr.ext ? extLikes.has(tr.id) : !!tr.liked);
async function toggleLike(tr) {
  if (!tr || tr._off) return;
  const liked = !isLiked(tr);
  try {
    if (tr.ext) {
      if (liked) {
        const data = { id: tr.id, title: tr.title, artist: tr.artist || '', album: tr.album || '', duration: tr.duration || 0, cover: extCovers.get(tr.id) || '', ext: tr.ext };
        await put('/api/extlikes', { key: tr.id, data });
        extLikes.set(tr.id, data);
      } else {
        await del('/api/extlikes?key=' + encodeURIComponent(tr.id));
        extLikes.delete(tr.id);
      }
    } else {
      if (liked) await put(`/api/likes/${tr.id}`);
      else await del(`/api/likes/${tr.id}`);
    }
    tr.liked = liked;
    player.patch(tr.id, { liked });
    document.querySelectorAll(`[data-like="${CSS.escape(String(tr.id))}"]`).forEach((b) => {
      b.classList.toggle('on', liked);
      b.innerHTML = icon(liked ? 'heartFill' : 'heart');
      b.title = liked ? t('unlike') : t('like');
    });
    // Liked songs follow at once: an unliked song slides out, a liked one appears, no reload needed
    if (state.route === 'likes') {
      const rows = [...document.querySelectorAll(`#view .tracks .row[data-id="${CSS.escape(String(tr.id))}"]`)];
      if (!liked && rows.length) {
        rows.forEach((r) => r.classList.add('gone'));
        setTimeout(() => {
          for (const r of rows) {
            const box = r.closest('.tracks');
            const list = box && state.lists?.[box.dataset.list];
            if (list) list.splice(Number(r.dataset.i), 1);
            r.remove();
            box?.querySelectorAll('.row:not(.thead)').forEach((x, i) => (x.dataset.i = i));
          }
          if (state.detail?.likes) state.detail.likes = state.detail.likes.filter((x) => String(x.id) !== String(tr.id));
          const sub = document.querySelector('#view .detail-head .dh-text > .muted:not(.kind)');
          if (sub && state.detail?.likes) sub.textContent = songCount(state.detail.likes.length);
        }, 240);
      } else if (liked) render();
    }
  } catch (e) {
    toast(errorText(e));
  }
}

// ---------- track list ----------
/** Columns in song lists, picked in Settings → Look. */
const COLS = ['cover', 'artist', 'album', 'source', 'duration', 'year', 'genre', 'added'];
const COLS_DEFAULT = ['cover', 'artist', 'album', 'source', 'duration'];
const COLS_GREEN = ['cover', 'artist', 'album', 'added', 'duration'];
function cols() {
  // plain Green: album and date added like the original, no source column
  const c = Array.isArray(prefs.cols) ? prefs.cols.filter((x) => COLS.includes(x)) : gPure() ? COLS_GREEN : COLS_DEFAULT;
  return new Set(c);
}
function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(ms > 1e11 ? ms : ms * 1000);
  return d.toLocaleDateString(getLang() === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
// track and episode lists of every render get a random key; the ones no page shows any more are let go now and then
const listBorn = new Map(); // key -> [store name, time]
function keepList(store, key) {
  listBorn.set(key, [store, Date.now()]);
  if (listBorn.size < 300) return;
  const old = Date.now() - 60000;
  for (const [k, [st, at]] of listBorn) {
    if (at > old) continue;
    const attr = st === 'eps' ? 'data-eplist' : 'data-list';
    if (document.querySelector(`[${attr}="${k}"]`) || homeKept?.html.includes(`"${k}"`)) continue;
    if (state[st]) delete state[st][k];
    listBorn.delete(k);
  }
}
function trackList(tracks, { numbers = false, album = true, reasons = false, playlistId = null, importId = null, likes = false, reorder = false, playlist = false, albumPage = false } = {}) {
  if (!tracks.length) return `<p class="muted empty">${t('empty')}</p>`;
  const id = 'tl' + Math.random().toString(36).slice(2, 8);
  state.lists = state.lists || {};
  state.lists[id] = tracks;
  keepList('lists', id);
  const cur = player.current?.id;
  const c = cols();
  // plain Green shows the date added only in playlists, like the original
  if (!Array.isArray(prefs.cols) && gPure() && !playlist) c.delete('added');
  const showAlb = album && c.has('album');
  const extra = ['year', 'genre', 'added'].filter((k) => c.has(k));
  // grid: lead, title, [album], [extras], side, [duration], more
  const w = { year: '52px', genre: 'minmax(0, 1fr)', added: '104px' };
  const full = ['40px', 'minmax(0, 3fr)', showAlb && 'minmax(0, 2fr)', ...extra.map((k) => w[k]), c.has('source') ? '108px' : '72px', c.has('duration') && '52px', '36px'].filter(Boolean).join(' ');
  const mid = ['40px', 'minmax(0, 1fr)', c.has('source') ? '108px' : '72px', c.has('duration') && '52px', '36px'].filter(Boolean).join(' ');
  // Green on the desktop: Spotify's table, with a number column and a header line
  const gt = gOn();
  // Spotify's album pages list the songs without their covers
  const nolead = numbers || !c.has('cover') || albumPage;
  const gcols = ['16px', !nolead && '40px', 'minmax(0, 6fr)', showAlb && 'minmax(0, 4fr)', ...extra.map(() => 'minmax(0, 3fr)'), '32px', c.has('duration') && '48px', '32px'].filter(Boolean).join(' ');
  const head = gt ? `<div class="row thead" aria-hidden="true"><span class="gix">#</span><div class="lead"></div><div class="main">${t('gTitle')}</div>${showAlb ? `<div class="alb">${t('col_album')}</div>` : ''}${extra.map((k) => `<div class="alb xcol">${t('col_' + k)}</div>`).join('')}<div class="acts"></div>${c.has('duration') ? `<div class="dur">${icon('clock')}</div>` : ''}<span></span></div>` : '';
  return `<div class="tracks ${c.has('cover') ? '' : 'nocover'}${gt ? ' gtable' + (nolead ? ' nolead' : '') : ''}" style="--cols:${full};--cols-mid:${mid};--gcols:${gcols}" data-list="${id}" ${playlistId ? `data-playlist="${playlistId}"` : ''} ${importId ? `data-import="${importId}"` : ''} ${likes ? 'data-likes' : ''} ${reorder ? 'data-reorder' : ''}>${head}${tracks
    .map((tr, i) => {
      const reason = reasons && tr.reason ? `<span class="reason">${esc(t('reason_' + tr.reason, { artist: artistName(tr) }))}</span>` : '';
      const src = tr.ext?.source || tr._src;
      // every song gets the heart next to the +, also songs from Spotify & co. (they go to the liked songs as well)
      const on = tr.ext ? extLikes.has(tr.id) : !!tr.liked;
      const badge = src && c.has('source') ? `<span class="like-slot">${srcBadge(src)}</span>` : '';
      const side = tr._off
        ? `<span class="like-slot">${c.has('source') ? srcBadge(src) : ''}</span>`
        : `<button class="icon-btn like ${on ? 'on' : ''}" data-like="${esc(String(tr.id))}" title="${on ? t('unlike') : t('like')}">${icon(on ? 'heartFill' : 'heart')}</button>`;
      const add = tr._off ? '' : `<button class="icon-btn addpl" title="${t('addPlaylist')}">${icon('plusCircle')}</button>`;
      const lead = numbers || !c.has('cover') ? `<span class="num">${(numbers && tr.track_no) || i + 1}</span>` : coverImg(tr.id, 'sm');
      // in lists the artist is only text (tapping the row plays it); the big player and the PC mini player link to the artist
      const sub = [c.has('artist') ? artistText(tr) : '', reason].filter(Boolean).join(' · ');
      const xc = { year: tr.year || '', genre: esc(tr.genre || ''), added: tr.added ? fmtDate(tr.added) : '' };
      return `<div class="row ${tr.id === cur ? 'current' : ''} ${tr._off ? 'off' : ''}" data-i="${i}" data-id="${esc(String(tr.id))}" ${reorder ? 'draggable="true"' : ''}>
        ${gt ? `<span class="gix"><b>${(numbers && tr.track_no) || i + 1}</b><span class="eqi" aria-hidden="true"><i></i><i></i><i></i><i></i></span><button class="playbtn" title="${t('play')}">${icon('play')}</button></span>` : ''}<div class="lead">${lead}<span class="eqi" aria-hidden="true"><i></i><i></i><i></i><i></i></span><button class="playbtn" title="${t('play')}">${icon('play')}</button></div>
        <div class="main"><div class="title">${esc(tr.title)}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
        ${showAlb ? `<div class="alb">${albumLink(tr)}</div>` : ''}
        ${extra.map((k) => `<div class="alb xcol">${xc[k]}</div>`).join('')}
        <div class="acts">${tr._off ? '' : badge}${add}${side}</div>
        ${c.has('duration') ? `<div class="dur">${fmtTime(tr.duration)}</div>` : ''}
        <button class="icon-btn more" title="…">${icon('more')}</button>
      </div>`;
    })
    .join('')}</div>`;
}

document.addEventListener('click', (e) => {
  const row = e.target.closest('.tracks .row');
  if (!row || row.classList.contains('thead') || e.target.closest('a.alink')) return;
  const listEl = row.closest('.tracks');
  const tracks = state.lists?.[listEl.dataset.list];
  if (!tracks) return;
  const i = Number(row.dataset.i);
  const tr = tracks[i];
  const isTouch = touchLike(e);
  const green = document.documentElement.dataset.theme === 'green';
  // Green marks the row on every mouse click (also on its buttons), like the original
  if (green && !isTouch) markRow(row);
  if (tr._off && e.target.closest('.more')) return trackMenu(e.target.closest('.more'), tr, rowCtx(listEl, row, i));
  if (tr._off) return toast(t('notAvailable', { src: t('src_' + tr._src) }), 'info');
  if (e.target.closest('.like')) return toggleLike(tr);
  if (e.target.closest('.addpl')) {
    const b = e.target.closest('.addpl');
    return pickPlaylist([tr]).then((items) => menu(b, items, { head: { title: t('addPlaylist') } }));
  }
  if (e.target.closest('.more')) {
    return trackMenu(e.target.closest('.more'), tr, rowCtx(listEl, row, i));
  }
  if (listEl.dataset.queue) return player.jump(Number(row.dataset.q));
  const onBtn = !!e.target.closest('.playbtn');
  // Green is the original: one click marks the row, a double click plays it; every other theme plays on one click
  if (!isTouch && !onBtn && green) {
    if (e.detail < 2) return;
  } else if (!isTouch && e.detail >= 2) return; // the first click of a double click already started it
  {
    const ok = tracks.filter((x) => !x._off);
    player.playList(ok, ok.indexOf(tr), { shuffle: player.shuffled, pin: true });
    gCtx = { queue: player.queue, name: listEl.closest('#view') ? $('#view .detail-head h1')?.textContent || '' : '' };
    // a song started from the page's own list (album, playlist, mix, ...): its big play button turns to pause, like Spotify
    const key = listEl.closest('#view') && pageListKey(tracks, ok);
    if (key) markSource(location.hash + '|' + key);
  }
});
// a finger or pen on a PC with a touch screen counts as touch too (the pointer of the press: older WebKit has no pointerType on click)
let lastPointer = '';
addEventListener('pointerdown', (e) => (lastPointer = e.pointerType || ''), true);
const touchLike = (e) => matchMedia('(hover: none)').matches || ['touch', 'pen'].includes(e.pointerType || lastPointer);
/** Green: the row clicked once is marked (like the original), until another row or anything else is clicked. */
function markRow(row) {
  document.querySelectorAll('.tracks .row.sel').forEach((r) => r !== row && r.classList.remove('sel'));
  row.classList.add('sel');
}
document.addEventListener('click', (e) => {
  // a menu opened from the marked row keeps the mark
  if (!e.target.closest?.('.tracks .row, .menu, .msheet-wrap')) document.querySelectorAll('.tracks .row.sel').forEach((r) => r.classList.remove('sel'));
});
/**
 * The key of the page list (the one its big play button plays) that the clicked rows are: the same list, or the same
 * songs in another order (a sorted playlist). A part of it, like "Popular" on an artist page, is not that list.
 */
function pageListKey(tracks, ok) {
  const same = (x, y) => x === y || (x.id != null && x.id === y.id);
  for (const b of document.querySelectorAll('#view [data-playkey]')) {
    const l = state.detail?.[b.dataset.playkey];
    if (!l?.length) continue;
    if (l === tracks) return b.dataset.playkey;
    const lok = l.filter((x) => !x._off);
    if (lok.length === ok.length && ok.every((x) => lok.some((y) => same(x, y)))) return b.dataset.playkey;
  }
  return '';
}

const SRC_SHORT = { youtube: 'YT', ytmusic: 'YTM', spotify: 'SP', soundcloud: 'SC', deezer: 'DZ', files: 'TXT', local: 'LOK' };
/** Owner names: the platform account "Spotify" is shown as Streyn. */
function ownerName(o) { return /^spotify$/i.test(String(o || '').trim()) ? 'Streyn' : o; }
function srcBadge(src) {
  if (src === 'spotify') return `<span class="src logo src-spotify" title="Streyn">${STREYN_MARK}</span>`;
  const d = LOGOS[src];
  if (d) return `<span class="src logo src-${esc(src)}" title="${esc(t('src_' + src))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg></span>`;
  return `<span class="src logo src-${esc(src || '')}" title="${esc(t('src_' + src))}">${icon(src === 'files' ? 'download' : 'note')}</span>`;
}

// ---------- share ----------
/** Share one song: a song on the server by its id, a platform song (Spotify, YouTube, ...) by its details. */
function shareTrack(tr) {
  if (!tr) return;
  const title = tr.title + (artistName(tr) ? ' · ' + artistName(tr) : '');
  if (tr.ext) return shareThing('song', itemOf(tr), title);
  if (Number.isInteger(Number(tr.id))) return shareThing('track', Number(tr.id), title);
  copyText(title).then((ok) => toast(ok ? t('copied') : title));
}
async function shareThing(kind, ref, title) {
  try {
    const r = await post('/api/shares', { kind, ref: typeof ref === 'object' ? JSON.stringify(ref) : String(ref) });
    // a public link (musik.labtoso.de) when the server has one, otherwise the home address
    const url = r.url || (conn.server || location.origin) + r.path;
    if (window.MusikAndroid?.share) return window.MusikAndroid.share(title, url);
    // on a computer the link goes straight to the clipboard, like "Copy link" in Spotify
    const computer = window.musikDesktop || !matchMedia('(pointer: coarse)').matches;
    if (navigator.share && !computer) {
      try {
        return await navigator.share({ title, text: t('shareText', { title }), url });
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    if (await copyText(url)) toast(t(r.url ? 'linkCopiedPublic' : 'linkHomeOnly'));
    else {
      dialog({ title: t('share'), fields: [{ name: 'url', label: 'Link', value: url }], ok: 'OK' });
    }
  } catch (e) {
    toast(errorText(e));
  }
}
/** Copy text everywhere: the clipboard API only exists on https, so the apps and plain http need other ways. */
async function copyText(text) {
  try {
    if (window.MusikAndroid?.copy) {
      window.MusikAndroid.copy(text);
      return true;
    }
  } catch {}
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {}
  ta.remove();
  return ok;
}
function shareBtn(kind, ref, title) {
  return `<button class="btn" data-share="${esc(JSON.stringify({ kind, ref, title }))}" title="${t('share')}">${icon('share')}${t('share')}</button>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-share]');
  if (!b) return;
  const d = JSON.parse(b.dataset.share);
  shareThing(d.kind, d.ref, d.title);
});

// ---------- views ----------
const views = {};

// ---------- desktop title bar (the window has no system frame, like Spotify) ----------
document.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !e.target.closest('[data-drag]') || e.target.closest('button, a, input')) return;
  if (e.detail === 2) return window.musikDesktop?.win?.('max');
  window.musikDesktop?.win?.('drag');
});
document.addEventListener('click', (e) => {
  const w = e.target.closest('[data-win]');
  if (w) return window.musikDesktop?.win?.(w.dataset.win);
  const h = e.target.closest('[data-hist]');
  if (h) return history.go(Number(h.dataset.hist));
});
// back and forward turn grey when there is nowhere to go, like in Spotify's title bar
function histButtons() {
  const nav = window.navigation;
  if (!nav || typeof nav.canGoBack !== 'boolean') return;
  document.querySelector('.tb-btn[data-hist="-1"]')?.classList.toggle('off', !nav.canGoBack);
  document.querySelector('.tb-btn[data-hist="1"]')?.classList.toggle('off', !nav.canGoForward);
}
addEventListener('hashchange', () => setTimeout(histButtons));
addEventListener('popstate', () => setTimeout(histButtons));
setTimeout(histButtons, 1000);
// desktop title bar: type right there, like Spotify; the search page follows without taking the focus
document.addEventListener('input', (e) => {
  if (e.target.id !== 'tbq') return;
  const v = e.target.value;
  const feed = () => {
    const q = $('#q');
    if (!q) return false;
    q.value = v;
    q.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };
  if (state.route === 'search' && feed()) return;
  go('#/search?q=' + encodeURIComponent(v));
  let n = 0;
  const wait = setInterval(() => (feed() || ++n > 40) && clearInterval(wait), 50);
});
document.addEventListener('keydown', (e) => {
  if (e.target.id === 'tbq' && e.key === 'Enter') $('#q')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});

// ---------- profile panel (tap the picture) ----------
/** The own picture, or the first letter of the name when there is none. */
function avatarInner() {
  const u = conn.user || {};
  return u.avatar ? `<img alt="" src="${esc(conn.server)}/api/art/user/${u.id}?t=${conn.token}&v=${u.avatar}">` : esc((u.name || '?').trim().charAt(0).toUpperCase() || '?');
}
function paintAvatars() {
  document.querySelectorAll('[data-profile], .pf-head .avatar').forEach((el) => (el.innerHTML = avatarInner()));
}
/** Change the own name and picture. The name is also the one for signing in. */
function profileDialog() {
  return new Promise((res) => {
    let blob = null, removeArt = false, preview = '';
    const u = conn.user || {};
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<form class="modal pld pfd" novalidate><div class="modal-head"><h2>${t('editProfile')}</h2><button type="button" class="icon-btn" data-x>${icon('close')}</button></div>
      <div class="pld-grid">
        <button type="button" class="pld-cover round" data-up title="${t('uploadPicture')}"><span class="pfd-pic">${avatarInner()}</span><span class="pld-over">${icon('image')}${t('uploadPicture')}</span></button>
        <div class="pld-fields">
          <label class="field"><span>${t('name')}</span><input name="name" maxlength="32" value="${esc(u.name || '')}" autocomplete="off"></label>
          <p class="muted small">${t('profileNameHint')}</p>
          <label class="field"><span>${t('bio')}</span><textarea name="bio" maxlength="160" rows="3" placeholder="${t('bioHint')}">${esc(settings.bio || '')}</textarea></label>
        </div>
      </div>
      <div class="pld-art"><button type="button" class="btn" data-up>${icon('image')}${t('uploadPicture')}</button><button type="button" class="btn ghost ${u.avatar ? '' : 'hide'}" data-rm>${t('removePicture')}</button></div>
      <div class="modal-actions"><button type="button" class="btn ghost" data-x>${t('cancel')}</button><button class="btn primary">${t('save')}</button></div></form>`;
    document.body.appendChild(wrap);
    const form = wrap.querySelector('form');
    const pic = wrap.querySelector('.pfd-pic');
    wrap.addEventListener('click', async (e) => {
      if (e.target.closest('[data-up]')) {
        const f = await pickImage();
        const b = f && (await cropImage(f));
        if (!b) return;
        blob = b;
        removeArt = false;
        if (preview) URL.revokeObjectURL(preview);
        preview = URL.createObjectURL(b);
        pic.innerHTML = `<img alt="" src="${preview}">`;
        wrap.querySelector('[data-rm]').classList.remove('hide');
      } else if (e.target.closest('[data-rm]')) {
        blob = null;
        removeArt = true;
        pic.textContent = (form.elements.name.value || '?').trim().charAt(0).toUpperCase() || '?';
        wrap.querySelector('[data-rm]').classList.add('hide');
      }
    });
    const close = (v) => (wrap.remove(), preview && URL.revokeObjectURL(preview), res(v));
    wrap.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => close(null)));
    wrap.addEventListener('mousedown', (e) => e.target === wrap && close(null));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = form.elements.name.value.trim();
      if (!name) return form.elements.name.focus();
      const btn = form.querySelector('.btn.primary');
      btn.disabled = true;
      try {
        if (name !== u.name) await put('/api/me', { name });
        const bio = form.elements.bio.value.trim().slice(0, 160);
        if (bio !== (settings.bio || '')) await saveSettings({ bio });
        if (blob) {
          const r = await fetch(`${conn.server}/api/art/user/${u.id}`, { method: 'PUT', headers: { Authorization: 'Bearer ' + conn.token, 'Content-Type': 'image/jpeg' }, body: blob });
          if (!r.ok) throw new Error('error');
        } else if (removeArt) await del(`/api/art/user/${u.id}`).catch(() => {});
        conn.user = await get('/api/me');
        saveConn();
        paintAvatars();
        toast(t('profileSaved'));
        close(true);
      } catch (err) {
        btn.disabled = false;
        toast(errorText(err));
      }
    };
  });
}
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-editprofile]') && (await profileDialog())) renderSettings();
});
function openProfile() {
  // a second tap on the picture closes the panel instead of stacking another one
  if (document.querySelector('.profile-wrap:not(.closing)')) return closeProfile();
  closeProfile();
  const name = (conn.user && conn.user.name) || '';
  const initial = avatarInner();
  const wrap = document.createElement('div');
  wrap.className = 'profile-wrap';
  const item = (attr, ic, label) => `<button ${attr}>${icon(ic)}<span>${label}</span></button>`;
  // entries Spicetify extensions put into the profile menu (Spicetify.Menu)
  const pfSpice = spiceMod && spiceOn() ? spiceMod.profileMenuItems($('[data-profile]') || document.body) : [];
  wrap.innerHTML = `<aside class="profile" role="dialog" aria-label="${t('profile')}">
    <div class="pf-head"><span class="avatar big">${initial}</span><div><b>${esc(name)}</b>${settings.bio ? `<p class="pf-bio">${esc(settings.bio)}</p>` : ''}<button class="pf-edit muted small" data-pfedit>${t('editProfile')}</button></div></div>
    <nav class="pf-nav">
      ${item('data-pfgo="#/add"', 'plus', t('importAdd'))}
      ${item('data-pfgo="#/sources"', 'link', t('manageSources'))}
      ${item('data-pfgo="#/likes"', 'heart', t('likes'))}
      ${item('data-pfgo="#/queue"', 'queue', t('queue'))}
      ${item('data-pfupd', 'download', t('updates'))}
      ${spiceMod && spiceOn() && spiceMod.appNames().some((x) => x.name === 'marketplace') ? item('data-pfgo="#/spice/marketplace"', 'sparkle', 'Marketplace') : ''}
      ${pfSpice.map((it, i) => `<button data-pfsx="${i}" class="${it.on ? 'on' : ''}">${it.svg || icon('sparkle')}<span>${esc(it.label)}</span></button>`).join('')}
    </nav>
    <div class="pf-foot">${item('data-pfset', 'gear', t('settings'))}</div>
  </aside>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) return closeProfile();
    const b = e.target.closest('button, a');
    if (!b) return;
    closeProfile();
    if (b.dataset.pfsx) return Promise.resolve(pfSpice[Number(b.dataset.pfsx)]?.run?.()).catch(() => {});
    if (b.dataset.pfgo) go(b.dataset.pfgo);
    else if (b.hasAttribute('data-pfset')) openSettingsPage();
    else if (b.hasAttribute('data-pfupd')) openSettingsPage('updates');
    else if (b.hasAttribute('data-pfedit')) profileDialog();
  });
}
function closeProfile() {
  document.querySelectorAll('.profile-wrap:not(.closing)').forEach((w) => {
    w.classList.add('closing');
    w.classList.remove('open');
    setTimeout(() => w.remove(), 200);
  });
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-profile]')) openProfile();
});

/** Home in Green opens like the original: no greeting, the profile picture (phone) and the filter chips All / Music / Podcasts. */
function homeHead() {
  const f = state.homeFilter || 'all';
  const chip = (k, label) => `<button type="button" class="chip ${f === k ? 'on' : ''}" data-ghf="${k}">${label}</button>`;
  return `<div class="mhead ghome-head"><button class="avatar" data-profile title="${t('profile')}">${avatarInner()}</button><div class="ghchips">${chip('all', t('gAll'))}${chip('music', t('gMusic'))}<a class="chip" href="#/podcasts">${t('podcasts')}</a></div>${homeReloadBtn()}${discordBtn('m-only')}</div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-ghf]');
  if (!b) return;
  state.homeFilter = b.dataset.ghf;
  // the start page holds music only, so Music shows the same page; the chip just stays chosen like in the original
  b.parentElement.querySelectorAll('[data-ghf]').forEach((x) => x.classList.toggle('on', x === b));
});
function pageHead(title, extra = '') {
  const initial = avatarInner();
  return `<div class="mhead"><button class="avatar" data-profile title="${t('profile')}">${initial}</button><h1>${title}</h1>${extra}${discordBtn('m-only')}</div>`;
}
// Discord: a button next to the profile picture, always visible
// the link comes from links.json on the website, so it can change without an app update
let discordUrl = DISCORD_URL;
function discordBtn(cls = '') {
  return `<button type="button" class="discord-btn ${cls}" data-discord title="Discord" aria-label="Discord">${icon('discord')}<span>Discord</span></button>`;
}
fetch('https://musik.labtoso.de/links.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
  const a = String(j?.discordApp || '').trim();
  if (discordIdOk(a) && a !== discordApp) {
    discordApp = a;
    discordLast = '';
    discordSync();
  }
  const u = String(j?.discord || '').trim();
  if (/^https:\/\//.test(u)) discordUrl = u;
}).catch(() => {});
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-discord]') && discordUrl) openExt(discordUrl);
});
// Outside links in the apps (Impressum, guides, downloads, podcast pages) open in the system browser,
// so the app window never turns into a web page without a way back.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href]');
  if (!a || e.defaultPrevented || e.button !== 0) return;
  const inApp = !!window.musikDesktop || !!window.MusikAndroid;
  if (!a.hasAttribute('data-ext') && !(inApp && a.target === '_blank')) return;
  let u;
  try { u = new URL(a.getAttribute('href'), location.href); } catch { return; }
  if (!/^https?:$/.test(u.protocol) || u.origin === location.origin) return;
  e.preventDefault();
  openExt(u.href);
});
function greeting() {
  const h = new Date().getHours();
  return t(h < 5 ? 'greetNight' : h < 11 ? 'greetMorning' : h < 18 ? 'greetDay' : 'greetEvening');
}
const albumHref = (album, artist) => `#/album?album=${encodeURIComponent(album)}&artist=${encodeURIComponent(artist || '')}`;
// tint elements with the colour of their cover
function tintAll(root = document) {
  focusBanners(root);
  root.querySelectorAll('[data-tint]').forEach((el) => {
    const url = el.dataset.tint;
    el.removeAttribute('data-tint');
    colorFromUrl(url).then((c) => { if (c) { el.style.setProperty('--tint', c.bg); el.style.setProperty('--tint2', c.accent); el.classList.add('tinted'); paintBars(); } });
  });
}

// an artist photo shown as a wide banner (desktop Green): the crop follows the people in it instead of
// a fixed line, so faces are not cut off; it is worked out again when the banner changes its shape
const focusRO = typeof ResizeObserver === 'function' ? new ResizeObserver((es) => es.forEach((e) => placeFocus(e.target))) : null;
function placeFocus(box) {
  if (!box.isConnected) return focusRO?.unobserve(box);
  const img = box.querySelector('img');
  if (!img?._rows || !img.naturalWidth || !box.clientWidth) return;
  // the share of the picture's height that is visible with object-fit: cover
  const frac = (box.clientHeight / box.clientWidth) * (img.naturalWidth / img.naturalHeight);
  img.style.objectPosition = `50% ${bestY(img._rows, frac)}%`;
}
function focusBanners(root = document) {
  root.querySelectorAll('.detail-head > .cover.xl.round:not([data-focus]) img').forEach((img) => {
    const box = img.parentElement;
    box.dataset.focus = '1';
    const go = () => focusFromUrl(img.currentSrc || img.src).then((rows) => {
      if (!rows || !box.isConnected) return;
      img._rows = rows;
      placeFocus(box);
      focusRO?.observe(box);
    });
    img.complete && img.naturalWidth ? go() : img.addEventListener('load', go, { once: true });
  });
}

function section(title, body, extra = '') {
  return `<section class="sec"><div class="sec-head"><h2>${esc(title)}</h2>${extra}</div>${body}</section>`;
}

function albumCards(albums) {
  return `<div class="cards">${albums
    .map(
      (a) => `<a class="card" href="#/album?album=${encodeURIComponent(a.album)}&artist=${encodeURIComponent(a.artist)}">
      ${coverImg(a.cover_id, 'lg')}<div class="c-title">${esc(a.album)}</div><div class="c-sub">${esc(a.artist || t('unknownArtist'))}${a.year ? ' · ' + a.year : ''}</div></a>`
    )
    .join('')}</div>`;
}

function trackCards(tracks, key) {
  state.lists = state.lists || {};
  state.lists[key] = tracks;
  return `<div class="cards" data-cards="${key}">${tracks
    .map(
      (tr, i) => `<button class="card" data-i="${i}">${coverImg(tr.id, 'lg')}<div class="c-title">${esc(tr.title)}</div><div class="c-sub">${esc(
        artistName(tr)
      )}</div></button>`
    )
    .join('')}</div>`;
}
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-cards] .card');
  if (!c) return;
  const list = state.lists?.[c.parentNode.dataset.cards];
  if (list) player.playList(list, Number(c.dataset.i), { shuffle: player.shuffled, pin: true });
});

// ---------- what was played from platforms, kept on this device for suggestions ----------
// kept per server and account, so another account on the same browser never sees it
const HIST_OLD = 'musik.exthist';
let histOwner = null;
function histKey() {
  const owner = `${conn.server || ''}|${conn.user?.id ?? ''}`;
  if (owner !== histOwner) {
    histOwner = owner;
    lastRemembered = null;
  }
  return `${HIST_OLD}:${owner}`;
}
function extHistory() {
  if (!conn.user?.id) return [];
  try {
    const key = histKey();
    // the old shared list goes once to the account signed in when it is first read, then it is gone
    const old = localStorage.getItem(HIST_OLD);
    if (old != null) {
      if (localStorage.getItem(key) == null) localStorage.setItem(key, old);
      localStorage.removeItem(HIST_OLD);
    }
    return JSON.parse(localStorage.getItem(key)) || [];
  } catch {
    return [];
  }
}
let lastRemembered = null;
function rememberPlay(tr) {
  if (!tr?.ext || !conn.user?.id) return;
  const key = histKey();
  if (tr.id === lastRemembered) return;
  lastRemembered = tr.id;
  const h = extHistory().filter((x) => x.id !== tr.id);
  const before = extHistory().find((x) => x.id === tr.id);
  h.unshift({ id: tr.id, title: tr.title, artist: tr.artist, album: tr.album, duration: tr.duration, cover: extCovers.get(tr.id) || tr.cover || before?.cover || '', ext: tr.ext, at: Date.now() });
  try {
    localStorage.setItem(key, JSON.stringify(h.slice(0, 200)));
  } catch {}
}
function histTrack(x) {
  if (x.cover) extCovers.set(x.id, x.cover);
  return { id: x.id, title: x.title, artist: x.artist, album: x.album || '', duration: x.duration || 0, has_cover: !!x.cover, ext: x.ext, liked: false };
}
// ---------- taking a song out of "Recently played": platform songs leave the list on this device, own songs are hidden
// account-wide until they are played again (the plays stay, so Wrapped and suggestions don't change) ----------
const RECENT_LISTS = new Set(['recent', 'recentext', 'gnewrecent', 'grecent']);
const recentHidden = () => (settings.recentHide && typeof settings.recentHide === 'object' && !Array.isArray(settings.recentHide) ? settings.recentHide : {});
// own songs: hidden when the key is there; with a play time (full list), only plays from before the hiding stay away
const recentShown = (tr, at = 0) => {
  if (!tr || tr.ext) return true;
  const h = recentHidden()['l:' + tr.id];
  return h == null || (at > 0 && at > h);
};
async function hideRecent(tr, card) {
  try {
    if (tr.ext) {
      const key = histKey();
      localStorage.setItem(key, JSON.stringify(extHistory().filter((x) => x.id !== tr.id)));
    } else {
      // the newest 100 are kept (the settings blob has a size limit), older ones have long left the list anyway
      const all = Object.entries({ ...recentHidden(), ['l:' + tr.id]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, 100);
      await saveSettings({ recentHide: Object.fromEntries(all) });
    }
  } catch (err) {
    return toast(errorText(err));
  }
  dropHome();
  if (card?.isConnected && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    card.classList.add('rm-fade');
    await new Promise((r) => setTimeout(r, 180));
  }
  toast(t('clearedRecent'));
  const gp = $('#gpanel');
  if (gp?.querySelector('[data-list="grecent"]')) gRenderQueue(gp);
  render();
}
// Delete or Backspace on the song under the mouse takes it out of "Recently played", like the menu entry
document.addEventListener('keydown', (e) => {
  if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]') || $('.menu, .modal-wrap')) return;
  const el = [...document.querySelectorAll(':hover')].pop();
  const card = el?.closest('[data-cards] > .card');
  const row = !card && el?.closest('.tracks .row');
  let tr = null;
  if (card && RECENT_LISTS.has(card.parentElement.dataset.cards)) tr = state.lists?.[card.parentElement.dataset.cards]?.[Number(card.dataset.i)];
  else if (row) {
    const listEl = row.closest('.tracks');
    if (RECENT_LISTS.has(listEl.dataset.list) || (state.route === 'recent' && !listEl.dataset.queue && listEl.closest('#view'))) tr = state.lists?.[listEl.dataset.list]?.[Number(row.dataset.i)];
  }
  if (!tr) return;
  e.preventDefault();
  hideRecent(tr, card || row);
});
/** An own song played again comes back into "Recently played". */
function unhideRecent(tr) {
  if (!tr || tr.ext || !recentHidden()['l:' + tr.id]) return;
  const h = { ...recentHidden() };
  delete h['l:' + tr.id];
  saveSettings({ recentHide: h }).catch(() => {});
}
/** Songs played lately for the start page, without the ones left out of the taste profile (the full list at #/recent keeps them). */
async function recentForHome() {
  const skip = await tasteSkip().catch(() => new Set());
  return extHistory()
    .filter((x) => !skip.has(tasteKey(x)))
    .slice(0, 12)
    .map(histTrack);
}
/** Artists someone listens to most: local plays, platform plays, imported playlists. */
async function favouriteArtists(h) {
  const score = new Map();
  const add = (name, n) => {
    for (const a of String(name || '').split(/,|&| feat\.? | x /i).map((x) => x.trim()).filter(Boolean).slice(0, 1)) score.set(a, (score.get(a) || 0) + n);
  };
  (h?.topArtists || []).forEach((a, i) => add(a, 12 - i));
  (follows || []).forEach((f, i) => add(f.name, Math.max(2, 8 - i)));
  const skip = await tasteSkip();
  extHistory().forEach((x, i) => !skip.has(tasteKey(x)) && add(x.artist, Math.max(1, 6 - i / 10)));
  if (score.size < 3) {
    const imps = await get('/api/imports').catch(() => []);
    for (const im of imps.filter((im) => !tastePlExcluded('import:' + im.id)).slice(0, 3)) {
      const r = await get('/api/imports/' + im.id).catch(() => null);
      r?.items?.slice(0, 40).forEach((x) => !skip.has(tasteKey(x)) && add(x.artist, 1));
    }
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]).slice(0, 4);
}
// suggestions from the catalog, worked out on the server from plays, skips, likes, followed artists and the setup assistant
const fyLists = new Map();
let fyLoad = null;
function loadForYou(h) {
  if (!fyLoad || fyLoad.h !== h) fyLoad = { h, p: favouriteArtists(h).then((names) => get('/api/catalog/foryou?tz=' + -new Date().getTimezoneOffset() + '&artists=' + encodeURIComponent(names.join('|')))).catch(() => null) };
  return fyLoad.p;
}
/** "Mix für dich" on the start page: the first ten songs, the rest behind "See more" (phone and desktop). */
function mixList(tracks, opts) {
  const long = tracks.length > 10;
  return `<div class="mixlist${long ? ' short' : ''}">${trackList(tracks, opts)}${long ? `<button class="link morebtn" data-mixmore>${t('seeMore')}</button>` : ''}</div>`;
}
document.addEventListener('click', (e) => {
  const more = e.target.closest('[data-mixmore]');
  if (!more) return;
  const short = more.parentElement.classList.toggle('short');
  more.textContent = t(short ? 'seeMore' : 'seeLess');
});
/** "Mix für dich" from the catalog when the own files give too little: the Daily Mixes woven together. */
/** ctx: the start page build this mix belongs to; its result stays with that build and only reaches the play button when that page is shown */
async function catalogMixSection(h, ctx = null) {
  const r = await loadForYou(h);
  const lists = [...(r?.mixes || []).map((m) => m.tracks), r?.discover || [], r?.onRepeat || []].filter((l) => l.length);
  const out = [];
  const seen = new Set();
  for (let i = 0; out.length < 50 && lists.some((l) => l[i]); i++)
    for (const l of lists) {
      const x = l[i];
      const k = x && `${x.artist}|${x.title}`.toLowerCase();
      if (x && !seen.has(k)) seen.add(k), out.push(extTrack(x));
    }
  if (!ctx) state.homeMixExt = out;
  else {
    ctx.mixExt = out;
    if (shownHome?.ctx === ctx) state.homeMixExt = out;
  }
  if (!out.length) return '';
  return `<section class="sec home-mix"><div class="sec-head"><h2>${t('mixForYou')}</h2><button class="playcircle" data-playmix title="${t('playAll')}">${icon('play')}</button></div>${mixList(out.slice(0, 30))}</section>`;
}
async function forYouSections(h) {
  const r = await loadForYou(h);
  if (!r) return '';
  let html = '';
  const rows = (r.rows || []).map((row) => ({ ...row, tracks: row.tracks.map(extTrack) }));
  // mixes like on Spotify: one Daily Mix per corner of the taste, new music each week, the songs on repeat
  const cards = [];
  if (r.discover?.length >= 8) cards.push({ title: t('discoverMix'), sub: t('discoverHint'), picture: r.discover[0].cover, tracks: r.discover.map(extTrack) });
  if (r.onRepeat?.length >= 5) cards.push({ title: t('onRepeat'), sub: t('onRepeatHint'), picture: r.onRepeat[0].cover, tracks: r.onRepeat.map(extTrack) });
  // Streyn Mixes: Daily Mixes, genre and artist mixes, each with its own cover, name and description
  const smix = streynMixList(r);
  const tops = await loadTopSongs();
  if (smix.length || cards.length) {
    html += section(t('streynMixes'), `<div class="cards srow">${smix.map(mixCard).join('')}${cards
      .map((c) => {
        const id = 'fymix:' + Math.random().toString(36).slice(2, 9);
        fyLists.set(id, c.tracks);
        if (fyLists.size > 60) fyLists.delete(fyLists.keys().next().value);
        if (c.picture) extCovers.set(id, c.picture);
        return `<button class="card" data-fymix="${id}">${coverImg(c.picture ? id : c.tracks[0]?.id, 'lg')}<div class="c-title">${esc(c.title)}</div><div class="c-sub">${esc(c.sub)}</div></button>`;
      })
      .join('')}</div>`);
  }
  if (tops.length) html += section(t('yourTopSongs'), `<div class="cards srow">${tops.map(topCard).join('')}</div>`);
  const songs = (r.discover || []).slice(0, 8).map(extTrack);
  if (songs.length) html += section(t('songsForYou'), trackList(songs));
  if (r.playlists?.length) html += section(t('playlistsForYou'), plainAlbumCards(r.playlists.map(catPlaylist), true));
  if (r.artists?.length) html += section(t('suggestedArtists'), artistCards(r.artists.map(catArtist), true));
  for (const row of rows) html += section(t('becauseYouListen', { name: row.because }), trackCards(row.tracks, 'fy' + Math.random().toString(36).slice(2, 7)));
  return html;
}
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-fymix]');
  const list = c && fyLists.get(c.dataset.fymix);
  if (list?.length) player.playList(list, 0);
});

// ---------- Streyn Mixes and "Your Top Songs <year>" ----------
// Made by the server from what someone plays. Each one gets a cover, a name and a description of its own,
// like the mixes on Spotify. Both can be switched off in the settings (account settings, so on every device).
// Covers: a flat colour field like a printed sleeve. Mixes carry the artist photo as a record label with its grooves,
// the monthly mixes a small calendar of the days someone listened, the years one big number. No gradients, no glow.
// Field colours: Ember, Harbor, Moss, Plum, Saffron, Tidewater, Rosewood, Slate, Sandstone, Lagoon, Fig, Copper.
const MIX_COLORS = ['#b4532f', '#2d5873', '#56683a', '#6a4567', '#b9862c', '#2c6a66', '#8a3646', '#3a4150', '#9c7f5c', '#2f7488', '#5a3d5c', '#a0602f'];
const MIX_INK_DARK = new Set(['#b9862c', '#9c7f5c']);
const mixInk = (c) => (MIX_INK_DARK.has(c) ? '#1d1a16' : '#f6efe4');
const STREYN_MARK = '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M256 8a248 248 0 1 0 0 496 248 248 0 1 0 0-496Zm0 13a235 235 0 1 1 0 470 235 235 0 1 1 0-470Z"/><path fill="currentColor" transform="translate(-4 16)" d="M149 151 404 78q6-2 7 4l24 214q3 32-24 52-30 22-74 18-34-3-52-24-14-18-4-38 14-26 52-32 30-5 54 8l-16-138-151 36 18 154q4 32-24 52-30 22-74 18-34-3-52-24-14-18-4-38 14-26 52-32 30-5 54 8L142 158q-1-6 7-7Z"/></svg>';
const GROOVES = '<svg class="gen-grooves" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="49"/><circle cx="50" cy="50" r="43"/><circle cx="50" cy="50" r="38.5"/><circle cx="50" cy="50" r="34.5"/></svg>';
const YEAR_DIAL = '<svg class="gen-dial" viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true"><circle cx="50" cy="50" r="48"/><path d="M50.00 7.00L50.00 2.00"/><path d="M71.50 12.76L74.00 8.43"/><path d="M87.24 28.50L91.57 26.00"/><path d="M93.00 50.00L98.00 50.00"/><path d="M87.24 71.50L91.57 74.00"/><path d="M71.50 87.24L74.00 91.57"/><path d="M50.00 93.00L50.00 98.00"/><path d="M28.50 87.24L26.00 91.57"/><path d="M12.76 71.50L8.43 74.00"/><path d="M7.00 50.00L2.00 50.00"/><path d="M12.76 28.50L8.43 26.00"/><path d="M28.50 12.76L26.00 8.43"/></svg>';
/** id → { kind, label, picture, color, … } for the covers drawn here instead of loaded */
const genCovers = new Map();
function mixColor(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return MIX_COLORS[h % MIX_COLORS.length];
}
const monthName = (m, form = 'long') => new Intl.DateTimeFormat(getLang() === 'de' ? 'de-DE' : 'en-GB', { month: form, timeZone: 'UTC' }).format(new Date(Date.UTC(2020, m - 1, 1)));
function genCoverHtml(id, cls) {
  const g = genCovers.get(id);
  const style = `--gc:${g.color};--gi:${mixInk(g.color)}`;
  const mark = `<span class="gen-mark">${STREYN_MARK}</span>`;
  if (g.year && !g.kind) {
    // the year inside a dial of twelve months, set as two stacked halves so it reads at every size
    const y = esc(String(g.year));
    return `<div class="cover ${cls} gen year" style="${style}">${YEAR_DIAL}<span class="gen-yr" aria-hidden="true"><b>${y.slice(0, 2)}</b><b>${y.slice(2)}</b></span><div class="gen-ov">${mark}<small>${esc(t('topSongsShort'))}</small></div></div>`;
  }
  if (g.kind === 'month') {
    // the month as a small calendar: a filled dot for each day with listening
    const first = (new Date(Date.UTC(g.year, g.month - 1, 1)).getUTCDay() + 6) % 7;
    const len = new Date(Date.UTC(g.year, g.month, 0)).getUTCDate();
    const on = new Set(g.days || []);
    let cells = '<i></i>'.repeat(first);
    for (let d = 1; d <= len; d++) cells += `<i class="${on.has(d) ? 'on' : 'd'}"></i>`;
    return `<div class="cover ${cls} gen month" style="${style}"><div class="gen-ov">${mark}<div class="gen-cal" aria-hidden="true">${cells}</div><div class="gen-foot"><b>${esc(monthName(g.month, 'short').replace('.', ''))}</b><small>${g.year}</small></div></div></div>`;
  }
  // mixes: the photo as the label of a record, its grooves around it, the name set small and calm
  const label = g.picture ? `<span class="gen-rec">${GROOVES}<img loading="lazy" alt="" src="${esc(g.picture)}" onerror="this.remove()"></span>` : `<span class="gen-rec">${GROOVES}</span>`;
  const big = g.kind === 'daily' ? `<b class="gen-num">${g.n || ''}</b>` : '';
  return `<div class="cover ${cls} gen ${g.kind || 'mix'}" style="${style}">${label}<div class="gen-ov">${mark}<div class="gen-foot">${big}<span class="gen-name">${esc(g.label)}</span></div></div></div>`;
}
const userName = () => conn.user?.name || '';
// Own name, description and cover for a generated list (kept in the account settings, so on every device).
// key: 'mix~<id>' or 'top~<year>'. The cover is stored like other covers under kind "gen".
const genEdit = (key) => settings.genEdits?.[key] || {};
function genRef(key) {
  let h = 0x811c9dc5;
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return (conn.user?.id || 0) * 4294967296 + h;
}
/** The list with its own name/description/cover laid over the made one. */
function withGenEdit(x, key) {
  const e = genEdit(key);
  const own = e.art ? artKey('gen', genRef(key), e.art) : null;
  return { ...x, key, madeTitle: x.title, madeDesc: x.desc, title: e.name || x.title, desc: e.desc ?? x.desc, cover: own || x.cover, madeCover: x.cover };
}
const namesText = (names) => (names.length ? t('mixAndMore', { names: names.slice(0, 3).join(', ') }) : '');
/** One mix from the server as the app shows it: name, description, cover, songs. */
function mixInfo(m) {
  const names = m.artists || [];
  let title, desc, label;
  if (m.kind === 'genre') {
    const genre = t('g_' + m.genre);
    title = label = t('mixGenre', { genre });
    desc = t('mixDescGenre', { genre, names: names.slice(0, 3).join(', ') });
  } else if (m.kind === 'artist') {
    title = label = t('mixArtist', { name: m.artist });
    desc = t('mixDescArtist', { name: m.artist, names: names.filter((n) => n !== m.artist).slice(0, 3).join(', ') || m.artist });
  } else if (m.kind === 'month') {
    const month = monthName(m.month);
    title = label = m.current ? t('mixMonth', { month }) : t('mixMonthBack', { month, year: m.year });
    desc = m.current && names.length ? t('mixDescMonth', { month, names: names.slice(0, 3).join(', ') }) : t('mixDescMonthBack', { month });
  } else {
    title = m.title;
    label = t('dailyMix');
    desc = namesText(names);
  }
  const cover = 'gen:mix:' + m.id;
  const picture = m.picture || m.tracks?.[0]?.cover || '';
  genCovers.set(cover, { kind: m.kind, label, picture, color: mixColor(m.id), n: m.n, year: m.year, month: m.month, days: m.days });
  if (m.kind === 'month' && !m.current) staticGen.add('mix~' + m.id);
  else staticGen.delete('mix~' + m.id);
  if (picture) extCovers.set(cover, picture);
  return withGenEdit({ slug: m.id, title, desc, cover, tracks: (m.tracks || []).map(extTrack) }, 'mix~' + m.id);
}
function streynMixList(r) {
  if (!r || settings.streynMixes === false) return [];
  // this month's mix first (it is new), then the Daily Mixes, last month, the genres and the artists
  const months = r.monthMixes || [];
  return [...months.filter((m) => m.current), ...(r.mixes || []), ...months.filter((m) => !m.current), ...(r.genreMixes || []), ...(r.artistMixes || [])].filter((m) => m.id && m.tracks?.length).map(mixInfo);
}
const mixIndex = new Map();
function mixCard(m) {
  mixIndex.set(m.slug, m);
  const kept = !!genSavedAt(m.key);
  // a span, not a button: a button may not sit inside the card's link; Enter and Space work through the key handler
  const save = `<span class="card-save${kept ? ' on' : ''}" role="button" tabindex="0" data-cardsave="${esc(m.slug)}" title="${t(kept ? 'saved' : 'saveAsPlaylist')}" aria-label="${t(kept ? 'saved' : 'saveAsPlaylist')}">${icon(kept ? 'check' : 'plus')}</span>`;
  return `<a class="card mixcard" href="#/mix/${encodeURIComponent(m.slug)}"><span class="mc-cv">${coverImg(m.cover, 'lg')}${save}</span><div class="c-title">${esc(m.title)}</div><div class="c-sub">${esc(m.desc)}</div></a>`;
}

let topLoad = null;
/** The yearly top song lists, newest year first. Fetched again after a few minutes. */
function loadTopSongs() {
  if (settings.topSongs === false) return Promise.resolve([]);
  if (!topLoad || Date.now() - topLoad.at > 5 * 60 * 1000)
    topLoad = { at: Date.now(), p: get('/api/topsongs?tz=' + -new Date().getTimezoneOffset()).then((l) => l.map(topInfo)).catch(() => []) };
  return topLoad.p;
}
function topInfo(y) {
  const cover = 'gen:top:' + y.year;
  // every year its own colours, always the same ones
  const color = MIX_COLORS[(y.year * 7) % MIX_COLORS.length];
  genCovers.set(cover, { year: y.year, color });
  extCovers.set(cover, `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${color}"/></svg>`)}`);
  return withGenEdit({
    year: y.year,
    title: t('topSongsTitle', { year: y.year }),
    desc: t('topSongsDesc', { year: y.year }),
    cover,
    plays: y.plays,
    tracks: y.tracks.map((x) => (x.track ? x.track : extTrack(x.ext))).filter(Boolean)
  }, 'top~' + y.year);
}
const topCard = (y) => `<a class="card" href="#/topsongs/${y.year}">${coverImg(y.cover, 'lg')}<div class="c-title">${esc(y.title)}</div><div class="c-sub">${esc(t('playlist'))} · ${esc(t('forUser', { name: userName() }))}</div></a>`;

// a mix kept as a playlist is remembered per day (the mix changes daily): the button then opens the kept copy
// daily mixes change at UTC midnight on the server; lists that no longer change (a past year, last month) need no day
const savedDay = () => new Date().toISOString().slice(0, 10);
// last month's mix is static as the server says (current: false); a past year of top songs too
const staticGen = new Set();
const genStatic = (gkey) => staticGen.has(gkey) || (/^top~\d+$/.test(gkey) && Number(gkey.slice(4)) < new Date().getFullYear());
const genSavedKey = (gkey) => (genStatic(gkey) ? gkey : `${gkey}@${savedDay()}`);
const KEPT_ROUTE = /^#\/(playlist|imported)\/\d+$/;
/** Where the kept copy of a list lives, or '' (only routes the app made itself count: the settings can be imported). */
function genSavedAt(gkey) {
  const r = settings.genSaved?.[genSavedKey(gkey)];
  return typeof r === 'string' && KEPT_ROUTE.test(r) ? r : '';
}
function genListActions(key, name, gkey) {
  const kept = genSavedAt(gkey);
  return `<button class="btn primary" data-playkey="${key}">${icon('play')}${t('playAll')}</button>` +
    `<button class="icon-btn lg" data-shufflekey="${key}" title="${t('shuffle')}">${icon('shuffle')}</button>` +
    offBtn(key + ':' + location.hash, key, name) +
    (kept
      ? `<a class="btn saved" href="${esc(kept)}" title="${t('savedOpen')}">${icon('check')}${t('saved')}</a>`
      : `<button class="btn" data-savegen="${key}" data-gkey="${esc(gkey)}" title="${t('saveMixHint')}">${icon('plus')}${t('save')}</button>`);
}
/** Keeps a mix or a year as an own playlist; returns the route of the kept copy. */
async function saveGen(list, name, gkey) {
  let route;
  // same as "Add to playlist → New playlist": own files only = a normal playlist, else a kept import
  if (list.every((x) => !x.ext && typeof x.id === 'number')) route = '#/playlist/' + (await post('/api/playlists', { name, trackIds: list.map((x) => x.id) })).id;
  else {
    const im = await post('/api/imports', { source: list.find((x) => x.ext)?.ext.source || 'files', name, items: list.map(itemOf) });
    await post(`/api/imports/${im.id}/playlist`, {});
    route = '#/imported/' + im.id;
  }
  if (gkey) {
    // only the last few weeks are worth remembering
    const keep = Object.entries(settings.genSaved || {}).slice(-80);
    saveSettings({ genSaved: Object.fromEntries([...keep.filter(([, r]) => typeof r === 'string' && KEPT_ROUTE.test(r)), [genSavedKey(gkey), route]]) }).catch(() => {});
  }
  state.cache.playlists = null;
  renderSidebarPlaylists();
  toast(t('savedAsPlaylist', { name }));
  return route;
}
views.mix = async (params, id) => {
  const r = await (fyLoad?.p || loadForYou(null));
  const m = streynMixList(r).find((x) => x.slug === decodeURIComponent(id || ''));
  if (!m) return `<button class="mback" data-back title="${t('back')}">${icon('back')}</button><p class="muted empty">${t(settings.streynMixes === false ? 'streynMixesOff' : 'mixGone')}</p>`;
  state.detail = { mix: m.tracks };
  state.genName = m.title;
  return detailHeader({
    coverId: m.cover,
    kind: t('streynMix'),
    title: m.title,
    edit: 'gen:' + m.key,
    sub: `<span class="pl-desc">${esc(m.desc)}</span>${esc(t('forUser', { name: userName() }))} · ${songCount(m.tracks.length)} · ${fmtTime(m.tracks.reduce((s, x) => s + (x.duration || 0), 0))}`,
    actions: genListActions('mix', m.title, m.key) + `<button class="icon-btn lg" data-edit="gen:${m.key}" title="${t('editDetails')}">${icon('edit')}</button>`
  }) + trackList(m.tracks);
};
views.topsongs = async (params, id) => {
  const y = (await loadTopSongs()).find((x) => String(x.year) === id);
  if (!y) return `<button class="mback" data-back title="${t('back')}">${icon('back')}</button><p class="muted empty">${t(settings.topSongs === false ? 'topSongsOff' : 'topSongsNone')}</p>`;
  state.detail = { top: y.tracks };
  state.genName = y.title;
  return detailHeader({
    coverId: y.cover,
    kind: t('playlist'),
    title: y.title,
    edit: 'gen:' + y.key,
    sub: `<span class="pl-desc">${esc(y.desc)}</span>${esc(t('forUser', { name: userName() }))} · ${songCount(y.tracks.length)} · ${fmtTime(y.tracks.reduce((s, x) => s + (x.duration || 0), 0))}`,
    actions: genListActions('top', y.title, y.key) + `<button class="icon-btn lg" data-edit="gen:${y.key}" title="${t('editDetails')}">${icon('edit')}</button>` +
      (settings.wrapped !== false ? `<a class="btn wr-btn-open" href="#/wrapped/${y.year}">${icon('sparkle')}Wrapped</a>` : '')
  }) + trackList(y.tracks);
};
// ---------- Streyn Wrapped: the yearly story (web/js/wrapped.js) ----------
/** The December banner on the start page (January: last year's), only when that year has a Wrapped. */
async function wrappedBanner() {
  const y = seasonYear();
  if (!y || settings.wrapped === false) return '';
  if (!(await wrappedYears()).includes(y)) return '';
  return `<a class="wr-banner" href="#/wrapped/${y}"><span class="wr-banner-shapes"><i></i><i></i><i></i></span><span class="wr-banner-t"><small>Streyn Wrapped</small><b>${esc(t('wrBanner', { year: y }))}</b><span>${esc(t('wrBannerSub'))}</span></span><span class="wr-banner-go">${esc(t('wrOpen'))}</span></a>`;
}
views.wrapped = async (params, id) => {
  // #/wrapped/test (Settings → Experimental): this year's story with whatever plays there are
  const test = id === 'test';
  const year = (!test && Number(id)) || seasonYear() || new Date().getFullYear();
  const hash = location.hash;
  setTimeout(() => {
    if (location.hash !== hash) return;
    openWrapped(year, {
      test,
      name: userName(),
      player,
      toast,
      sound: prefs.wrappedSound !== false,
      playList: (list) => player.playList(list, 0),
      // closing the story goes back to where it was opened from
      onClose: () => location.hash === hash && (history.length > 1 ? history.back() : (location.hash = '#/home'))
    });
  }, 0);
  return `<div class="wr-landing"><button class="mback" data-back title="${t('back')}">${icon('back')}</button><a class="wr-banner" href="${esc(hash)}" data-wragain><span class="wr-banner-shapes"><i></i><i></i><i></i></span><span class="wr-banner-t"><small>Streyn Wrapped</small><b>${esc(t('wrIntro2', { year }))}</b></span><span class="wr-banner-go">${esc(t('wrOpen'))}</span></a></div>`;
};
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-wragain]');
  if (!a) return;
  e.preventDefault();
  render();
});
// keep a mix or a year as an own playlist (it then stays as it is, the mix itself goes on changing)
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-savegen]');
  const list = b && state.detail?.[b.dataset.savegen];
  if (!list?.length || b.disabled) return;
  b.disabled = true;
  try {
    const route = await saveGen(list, state.genName || t('streynMix'), b.dataset.gkey);
    b.outerHTML = `<a class="btn saved" href="${esc(route)}" title="${t('savedOpen')}">${icon('check')}${t('saved')}</a>`;
  } catch (err) {
    b.disabled = false;
    toast(errorText(err));
  }
});
// the small save key on a mix card (PC: shows on hover, phone: always there)
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-cardsave]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  const m = mixIndex.get(b.dataset.cardsave);
  if (!m?.tracks.length || b.dataset.busy) return;
  const kept = genSavedAt(m.key);
  if (kept) return go(kept);
  if (b.classList.contains('on')) return;
  b.dataset.busy = '1';
  try {
    await saveGen(m.tracks, m.title, m.key);
    b.classList.add('on');
    b.innerHTML = icon('check');
    b.title = t('saved');
    b.setAttribute('aria-label', t('saved'));
  } catch (err) {
    toast(errorText(err));
  } finally {
    delete b.dataset.busy;
  }
}, true);
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-cardsave]')) {
    e.preventDefault();
    e.stopPropagation();
    e.target.click();
  }
}, true);
// the switches in the settings
document.addEventListener('change', (e) => {
  const k = e.target.dataset?.aset;
  if (!k) return;
  saveSettings({ [k]: e.target.checked }).catch(() => {});
  fyLoad = null;
  topLoad = null;
  dropWrappedYears();
  dropHome();
  renderSidebarPlaylists();
});
const asw = (k, d) => `<label class="switch"><input type="checkbox" data-aset="${k}" ${(settings[k] ?? d) ? 'checked' : ''}><span></span></label>`;

// The start page is kept in memory once it has been built: coming back to it is instant until the app is closed.
// A fresh copy is fetched quietly in the background when the kept one is older than a few minutes.
let homeKept = null;
// something lies over the start page (menu, sheet, full player, settings): it is not swapped underneath
const HOME_BUSY = '.modal-wrap, .menu, .profile-wrap.open, .fs.open, .settings.open';
const HOME_FRESH = 4 * 60 * 1000;
const homeReloadBtn = () => `<button class="icon-btn desktop-only" data-homereload title="${t('reload')}">${icon('refresh')}</button>`;
async function reloadHome() {
  dropHome();
  laterDone.clear();
  const v = $('#view');
  if (state.route !== 'home' || !v) return render();
  // like a web page that loads again: the old page stays, dims while the new one is fetched, then the new one fades in
  v.classList.add('reloading');
  try {
    const kept = keepHome(await buildHome());
    if (!kept) return;
    const html = state.route === 'home' ? showHome(kept) : useHome(kept);
    if (state.route === 'home') {
      v.innerHTML = html;
      tintAll(v);
      warmSoon(200);
    }
  } finally {
    v.classList.remove('reloading');
    v.classList.remove('reloaded');
    void v.offsetWidth;
    v.classList.add('reloaded');
    setTimeout(() => v.classList.remove('reloaded'), 450);
  }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-homereload]');
  if (!b) return;
  b.classList.add('spinning');
  await Promise.all([reloadHome().catch(() => {}), new Promise((r) => setTimeout(r, 600))]);
  document.querySelector('[data-homereload]')?.classList.remove('spinning');
});
// phone: pull the start page down to load it again, with the round arrow a browser shows
(() => {
  const NEED = 70, MAX = 118;
  let g = null, busy = false, ind = null;
  const make = () => {
    if (!ind) {
      ind = document.createElement('div');
      ind.className = 'ptr';
      ind.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle class="ptr-arc" cx="12" cy="12" r="7.5" pathLength="100"/><path class="ptr-head" d="M12 1.6 15.4 4.5 12 7.4Z"/></svg>';
      document.body.appendChild(ind);
    }
    return ind;
  };
  const set = (px, anim) => {
    const i = make();
    const p = Math.min(1, px / NEED);
    i.style.transition = anim ? 'transform .32s cubic-bezier(.2,.9,.3,1), opacity .22s' : 'none';
    i.style.transform = `translate(-50%, ${px}px) scale(${0.55 + 0.45 * p})`;
    i.style.opacity = px > 6 ? String(Math.min(1, 0.25 + p)) : '0';
    i.style.setProperty('--arc', String(Math.round(8 + p * 72)));
    i.style.setProperty('--rot', `${Math.round(px * 2.6)}deg`);
    i.classList.toggle('ready', px >= NEED);
  };
  const blocked = () => state.route !== 'home' || document.querySelector(HOME_BUSY);
  document.addEventListener('touchstart', (e) => {
    g = null;
    if (busy || e.touches.length !== 1 || !e.target.closest?.('#content') || e.target.closest('input') || blocked()) return;
    const tc = e.touches[0];
    g = { x0: tc.clientX, y0: null, sy: tc.clientY, pull: 0, dir: null };
    if ($('#content').scrollTop <= 0) g.y0 = tc.clientY;
    const c = $('#content').getBoundingClientRect();
    make().style.top = `${Math.max(0, c.top) - 44}px`;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!g) return;
    const tc = e.touches[0];
    if (!g.dir) {
      const dx = Math.abs(tc.clientX - g.x0), dy = Math.abs(tc.clientY - g.sy);
      if (dx < 8 && dy < 8) return;
      g.dir = dx > dy ? 'x' : 'y';
    }
    if (g.dir === 'x') return void (g = null);
    // scrolled back up to the top during the same swipe: from here on it pulls, like in a browser
    if (g.y0 == null) {
      if ($('#content').scrollTop > 0) return;
      g.y0 = tc.clientY;
    }
    const d = tc.clientY - g.y0;
    if (d <= 0 || $('#content').scrollTop > 0) {
      if (g.pull) set(0, true);
      g.pull = 0;
      if (d < -4) g.y0 = null;
      return;
    }
    g.pull = MAX * (1 - Math.exp(-d / (MAX * 1.25)));
    set(g.pull, false);
  }, { passive: true });
  const end = async () => {
    if (!g) return;
    const pull = g.pull;
    g = null;
    if (pull < NEED) return pull && set(0, true);
    busy = true;
    set(NEED, true);
    ind.classList.add('spinning');
    navigator.vibrate?.(8);
    await Promise.all([reloadHome().catch(() => {}), new Promise((r) => setTimeout(r, 650))]);
    ind.classList.remove('spinning');
    ind.style.transition = 'transform .25s ease-in, opacity .25s';
    ind.style.transform = 'translate(-50%, 34px) scale(0.3)';
    ind.style.opacity = '0';
    setTimeout(() => (busy = false), 260);
  };
  document.addEventListener('touchend', end);
  document.addEventListener('touchcancel', end);
})();
/** grey stand-in of the start page while it is built, so it appears in one piece instead of bit by bit */
function homeSkeleton() {
  const card = (round) => `<div class="sk-card"><div class="sk sk-cover${round ? ' round' : ''}"></div><div class="sk sk-line"></div><div class="sk sk-line short"></div></div>`;
  const row = (n, round) => `<div class="sk-row">${card(round).repeat(n)}</div>`;
  return `<div class="home-sk" aria-busy="true"><div class="sk sk-title"></div><div class="quick">${'<div class="qt sk-qt"><div class="sk sk-qcover"></div><div class="sk sk-line"></div></div>'.repeat(6)}</div><div class="sk sk-h"></div>${row(6)}<div class="sk sk-h"></div>${row(6, true)}</div>`;
}
function dropHome() {
  // builds still running belong to the old state (e.g. a setting changed): they are not kept any more
  homeGen++;
  homeKept = null;
}
views.home = async () => {
  if (homeKept && homeKept.lang === getLang() && homeKept.user === conn.user?.id) {
    const k = homeKept;
    if (Date.now() - homeKept.at > HOME_FRESH && !homeKept.busy) {
      homeKept.busy = true;
      buildHome()
        .then((r) => {
          const kept = keepHome(r);
          if (!kept) return homeKept && (homeKept.busy = false);
          // still on the start page and nothing scrolled yet: the fresh page fades in right away instead of on the next visit
          const v = $('#view');
          if (state.route === 'home' && v && ($('#content')?.scrollTop ?? 0) < 8 && !document.querySelector(HOME_BUSY)) {
            v.innerHTML = showHome(kept);
            tintAll(v);
            warmSoon(200);
            v.classList.remove('reloaded');
            void v.offsetWidth;
            v.classList.add('reloaded');
            setTimeout(() => v.classList.remove('reloaded'), 450);
          }
        })
        .catch(() => homeKept && (homeKept.busy = false));
    }
    return { html: k.html, apply: () => showHome(k) };
  }
  const r = await buildHome();
  // a newer build (pull to refresh) finished first: show that one instead of this outdated page
  const k = keepHome(r) || (homeKept?.user === conn.user?.id && homeKept?.lang === getLang() ? homeKept : r);
  // its songs and mix are taken over only together with its html, once render() knows this page is still wanted
  return { html: k.html, apply: () => showHome(k) };
};
// the app comes back from the background (phone, minimised window) with the start page open: refresh it once it is old,
// so the suggestions follow what was played since instead of staying the same until the app is closed
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || state.route !== 'home' || !homeKept || homeKept.busy || document.querySelector(HOME_BUSY)) return;
  if (Date.now() - homeKept.at > HOME_FRESH && ($('#content')?.scrollTop ?? 0) < 8) reloadHome().catch(() => {});
});
const laterDone = new Map();
// every build gets a number and remembers whose page it is: an older build or one for another account is never kept
let homeGen = 0;
function keepHome({ html, gen, user, lang, lists, mix, ctx }) {
  if (gen !== homeGen || user !== conn.user?.id || lang !== getLang()) return null;
  for (const [id, part] of laterDone) html = html.replace(`<div id="${id}"></div>`, part);
  return (homeKept = { html, lists, mix, ctx, at: Date.now(), lang, user });
}
/** puts the songs that belong to a built page back in place and gives its html */
// the start page actually on screen (the kept one can be newer after a quiet refresh in the background)
let shownHome = null;
function showHome(k) {
  shownHome = k;
  return useHome(k);
}
function useHome(k) {
  state.lists = Object.assign(state.lists || {}, k.lists);
  state.homeMix = k.mix;
  state.homeMixExt = k.ctx?.mixExt ?? null;
  return k.html;
}
// only used when the outside catalog takes longer than HOME_WAIT: the page shows without it and it slides in when ready
function laterSection(make) {
  const id = 'later' + Math.random().toString(36).slice(2, 8);
  make()
    .then((html) => {
      laterDone.set(id, html);
      if (laterDone.size > 6) laterDone.delete(laterDone.keys().next().value);
      if (homeKept?.html.includes(id)) homeKept.html = homeKept.html.replace(`<div id="${id}"></div>`, html);
      const slot = document.getElementById(id);
      if (slot) {
        slot.outerHTML = html;
        tintAll($('#view'));
      }
      return html;
    })
    .catch(() => {});
  return `<div id="${id}"></div>`;
}
/** Playlists pinned to the start page from their … menu: they come right after the liked songs, newest pin first. */
async function toggleHomePin(ref) {
  const pins = (settings.homePins || []).filter((r) => r !== ref);
  const on = pins.length === (settings.homePins || []).length;
  if (on) pins.unshift(ref);
  await saveSettings({ homePins: pins.slice(0, 8) }).catch(() => {});
  homeKept = null;
  toast(t(on ? 'pinnedHome' : 'unpinnedHome'));
  if (state.route === 'home') render();
}
async function pinnedTiles() {
  const pins = settings.homePins || [];
  if (!pins.length) return '';
  const [lists, imps] = await Promise.all([get('/api/playlists').catch(() => []), get('/api/imports').catch(() => [])]);
  return pins
    .map((ref) => {
      const [kind, id] = ref.split(':');
      if (kind === 'playlist') {
        const p = lists.find((x) => String(x.id) === id);
        return p && `<a class="qt pinned" href="#/playlist/${p.id}">${coverImg(artKey('playlist', p.id, p.art) || p.cover_id)}<span>${esc(p.name)}</span></a>`;
      }
      const im = imps.find((x) => String(x.id) === id);
      if (im?.cover && !im.art) extCovers.set('impc:' + im.id, im.cover);
      return im && `<a class="qt pinned" href="#/imported/${im.id}">${coverImg(artKey('import', im.id, im.art) || (im.cover ? 'impc:' + im.id : im.cover_id))}<span>${esc(im.name)}</span></a>`;
    })
    .filter(Boolean)
    .join('');
}
// always first on the start page, like Spotify: the liked songs
const likedTile = () => `<a class="qt" href="#/likes"><div class="cover liked">${icon('heartFill')}</div><span>${t('likes')}</span></a>`;
// The start page is built in one go: everything is fetched at the same time and the page only appears once all of it
// is there (plus the pictures of the first screen), so nothing pops in afterwards. Only when the outside catalog is
// unusually slow does the page show without it after HOME_WAIT, and the suggestions then slide in when they arrive.
const HOME_WAIT = 8000;
const HOME_LATE = Symbol('late');
async function allOrLate(makers) {
  const ps = makers.map((make) => make().catch(() => ''));
  let timer = 0;
  const late = new Promise((r) => (timer = setTimeout(() => r(HOME_LATE), HOME_WAIT)));
  const got = await Promise.race([Promise.all(ps), late]);
  clearTimeout(timer);
  if (got !== HOME_LATE) return got;
  const out = ps.map((p) => laterSection(() => p));
  out.all = Promise.all(ps);
  return out;
}
/** waits until the first pictures of the page are loaded (at most ms), so the page appears with its covers */
function preloadCovers(html, max = 18, ms = 1600) {
  const urls = [...new Set([...html.matchAll(/<img [^>]*?src="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')))].slice(0, max);
  if (!urls.length) return Promise.resolve();
  const one = (u) =>
    new Promise((r) => {
      const im = new Image();
      im.onload = im.onerror = () => r();
      im.src = u;
    });
  return Promise.race([Promise.all(urls.map(one)), new Promise((r) => setTimeout(r, ms))]);
}
async function buildHome() {
  const gen = ++homeGen, user = conn.user?.id, lang = getLang();
  const ctx = { mixExt: null };
  const html = await buildHomeHtml(ctx);
  // the song lists and the mix behind this page, taken right when it was built, so a later or older build can't swap them
  const lists = {};
  for (const m of html.matchAll(/data-(?:list|cards)="([^"]+)"/g)) if (state.lists?.[m[1]]) lists[m[1]] = state.lists[m[1]];
  const mix = state.homeMix;
  // the page on screen keeps its own songs: put its lists straight back until this build is the one shown
  if (shownHome && shownHome.user === conn.user?.id) useHome(shownHome);
  await preloadCovers(html);
  return { html, gen, user, lang, lists, mix, ctx };
}
async function buildHomeHtml(ctx) {
  fyLoad = null;
  topLoad = null;
  // everything that does not need the answer of /api/home starts right away, side by side
  loadTopSongs();
  const pinsP = pinnedTiles().catch(() => '');
  const wrapP = wrappedBanner().catch(() => '');
  const artistsP = cached('artists', () => get('/api/artists')).catch(() => []);
  const [h, lib, fol, recentExt] = await Promise.all([get('/api/home'), get('/api/library'), loadFollows(true), recentForHome()]);
  if (!lib.tracks) {
    // no own files yet: suggestions from Spotify / YouTube listening instead of an empty page
    const [pins, parts] = await Promise.all([pinsP, allOrLate([() => catalogMixSection(null, ctx), () => forYouSections(null)])]);
    const [mixPart, fy] = parts;
    let html = homeHead() + (await wrapP);
    html += `<div class="quick">${likedTile()}${pins}</div>`;
    html += mixPart;
    if (recentExt.length) html += section(t('recent'), trackCards(recentExt, 'recentext'), `<a class="link" href="#/recent">${t('showAll')}</a>`);
    if (fol.length) html += section(t('followedArtists'), artistCards(fol.map(followCard), true));
    const empty = `<div class="emptystate">${icon('note', 'big')}<p>${t('emptyStart')}</p><div class="stack"><a class="btn primary" href="#/search">${icon('search')}${t('search')}</a><a class="btn" href="#/add">${icon('download')}${t('importAdd')}</a><button class="btn" data-upload>${icon('upload')}${t('upload')}</button></div></div>`;
    // catalog too slow: its slots fill in later, and the empty state follows only if both stay empty
    if (parts.all) return html + fy + laterSection(() => parts.all.then(([m, f]) => (m || f ? '' : empty)));
    if (mixPart && !fy) return html;
    return html + (fy || empty);
  }
  state.homeMix = h.mix;
  // too few own songs for a real mix (e.g. mostly Spotify listening): the mix comes from the catalog instead, never an empty list
  const ownMix = h.mix.length >= 8;
  // own server (fast) and the outside catalog (slower) are waited for together
  const [[pinHtml, all], [mixPart, fyPart]] = await Promise.all([
    Promise.all([pinsP, h.topArtists.length ? artistsP : []]),
    allOrLate([() => (ownMix ? Promise.resolve('') : catalogMixSection(h, ctx)), () => forYouSections(h)])
  ]);
  // quick tiles: the mix plus albums played lately and new ones
  const quick = [];
  const seenAlb = new Set();
  for (const x of [...h.recent.map((tr) => ({ album: tr.album, artist: tr.album_artist || tr.artist, cover_id: tr.id })), ...h.newAlbums]) {
    const k = (x.album || '').toLowerCase();
    if (!x.album || seenAlb.has(k)) continue;
    seenAlb.add(k);
    quick.push(x);
  }
  let html = homeHead() + (await wrapP);
  const nPins = (pinHtml.match(/class="qt pinned"/g) || []).length;
  html += `<div class="quick">${likedTile()}${pinHtml}<button class="qt" data-playmix><div class="cover accent">${icon('mix')}</div><span>${t('mixForYou')}</span></button>${quick
    .slice(0, Math.max(0, 6 - nPins))
    .map((a) => `<a class="qt" href="${albumHref(a.album, a.artist)}">${coverImg(a.cover_id)}<span>${esc(a.album)}</span></a>`)
    .join('')}</div>`;
  if (ownMix) html += `<div class="hero">
    <div class="hero-text"><h1>${t('mixForYou')}</h1><p class="muted">${h.cold ? t('coldHint') : esc(h.mix.slice(0, 4).map(artistName).filter((v, i, a) => a.indexOf(v) === i).join(', '))}</p></div>
    <button class="btn primary" data-playmix>${icon('play')}${t('playAll')}</button></div>`;
  html += ownMix
    ? `<section class="sec home-mix"><div class="sec-head m-only"><h2>${t('mixForYou')}</h2><button class="playcircle" data-playmix title="${t('playAll')}">${icon('play')}</button></div>${mixList(h.mix, { reasons: true })}</section>`
    : mixPart;
  const recentAll = [...h.recent.filter((tr) => recentShown(tr)), ...recentExt].slice(0, 14);
  if (recentAll.length) html += section(t('recent'), trackCards(recentAll, 'recent'), `<a class="link" href="#/recent">${t('showAll')}</a>`);
  if (fol.length) html += section(t('followedArtists'), artistCards(fol.map(followCard), true));
  html += fyPart;
  if (h.rediscover.length) html += section(t('rediscover'), trackCards(h.rediscover, 'rediscover'));
  if (h.newAlbums.length) html += section(t('newAlbums'), albumCards(h.newAlbums));
  if (h.topArtists.length) {
    const cov = Object.fromEntries((Array.isArray(all) ? all : []).map((a) => [a.name, a.cover_id]));
    html += section(
      t('yourArtists'),
      `<div class="cards">${h.topArtists
        .map((a) => `<a class="card artist" href="#/artist?name=${encodeURIComponent(a)}">${coverImg(cov[a], 'lg round')}<div class="c-title">${esc(a)}</div><div class="c-sub">${t('artist')}</div></a>`)
        .join('')}</div>`
    );
  }
  return html;
}

document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-playmix]')) {
    if (sourceActive('mix')) return player.toggle();
    try {
      // the mix belongs to the page on screen: a late answer only counts while that page is still the one shown
      const ctx = shownHome?.ctx ?? null;
      if (!state.homeMixExt && state.homeMix && state.homeMix.length < 8) {
        await catalogMixSection(fyLoad?.h ?? null, ctx);
        if (ctx && shownHome?.ctx !== ctx) return;
      }
      const mix = state.homeMixExt?.length ? state.homeMixExt : await blendedMix();
      if (!mix.length) return toast(t('coldHint'), 'info');
      player.playList(mix, 0);
      markSource('mix');
    } catch (err) {
      toast(errorText(err));
    }
  }
  if (e.target.closest('[data-upload]')) pickUpload();
});

/** Your mix: own songs and streaming songs. The share follows what there is: a big own library
 * carries most of the mix, a few own files only season it with the catalog. */
async function blendedMix() {
  const streaming = navigator.onLine !== false;
  const [own, ext] = await Promise.all([
    get('/api/recommend/mix?limit=60').catch(() => []),
    streaming
      ? favouriteArtists(null).then((names) => (names.length ? get('/api/catalog/foryou?artists=' + encodeURIComponent(names.join('|'))) : null)).then((r) => {
          const rows = (r?.rows || []).map((row) => row.tracks.map(extTrack));
          const out = [];
          for (let k = 0; k < 20; k++) for (const row of rows) if (row[k]) out.push(row[k]);
          return tasteSkip().then((skip) => out.filter((x) => !skip.has(tasteKey(x))));
        }).catch(() => [])
      : []
  ]);
  if (!ext.length) return own;
  if (!own.length) return ext.slice(0, 60);
  const share = own.length >= 50 ? 0.3 : own.length >= 20 ? 0.5 : 0.7;
  const out = [];
  let a = 0, b = 0;
  while (out.length < 60 && (a < own.length || b < ext.length)) {
    const wantExt = b < ext.length && (a >= own.length || (b + 1) / (out.length + 1) <= share + 1e-9);
    out.push(wantExt ? ext[b++] : own[a++]);
  }
  return out;
}

// ---------- search, laid out like Spotify: top result, songs, artists, albums, playlists, catalog ----------
const RECENT_KEY = 'musik.recent';
function recentSearches() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY)) || [];
  } catch {
    return [];
  }
}
function rememberSearch(q) {
  q = q.trim();
  if (q.length < 2) return;
  const l = [q, ...recentSearches().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 10);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(l));
  } catch {}
}
const SFILTERS = ['all', 'songs', 'artists', 'albums', 'playlists', 'podcasts', 'episodes'];
views.search = async (params) => {
  const q = params.get('q') || '';
  state.sfilter = 'all';
  const mode = searchMode();
  return `${pageHead(t('search'))}<div class="searchbar">${icon('search')}<input id="q" type="search" placeholder="${t('searchPlaceholder_' + mode)}" value="${esc(q)}" autocomplete="off"></div>
    <div class="smode" role="tablist">${SMODES.map((m) => `<button class="${m === mode ? 'on' : ''}" data-smode="${m}">${t('smode_' + m)}</button>`).join('')}</div><div id="results"></div>`;
};
/** Where search looks: everything, only Spotify, or only YouTube Music. */
const SMODES = ['all', 'spotify', 'ytmusic'];
function searchMode() {
  return SMODES.includes(prefs.searchIn) ? prefs.searchIn : 'all';
}
function setSearchMode(m) {
  prefs.searchIn = m;
  savePrefs();
  if (conn.token) saveSettings({ searchIn: m }).catch(() => {});
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-col]');
  if (!b) return;
  const c = cols();
  c.has(b.dataset.col) ? c.delete(b.dataset.col) : c.add(b.dataset.col);
  prefs.cols = COLS.filter((k) => c.has(k));
  savePrefs();
  if (conn.token) saveSettings({ cols: prefs.cols }).catch(() => {});
  b.classList.toggle('on', c.has(b.dataset.col));
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-smode]');
  if (!b) return;
  setSearchMode(b.dataset.smode);
  document.querySelectorAll('[data-smode]').forEach((x) => x.classList.toggle('on', x === b));
  const q = $('#q');
  if (q) {
    q.placeholder = t('searchPlaceholder_' + b.dataset.smode);
    runSearch(q.value).catch(() => {});
  }
});
function spArtist(a) {
  const id = 'spartist:' + a.id;
  if (a.picture) extCovers.set(id, a.picture);
  return { name: a.name, cover: id, href: `#/spartist?id=${a.id}`, sub: t('artist') };
}
function spAlbum(a) {
  const id = 'spalbum:' + a.id;
  if (a.cover) extCovers.set(id, a.cover);
  return { title: a.title, artist: a.year ? `${a.year} · ${a.artist}` : a.artist, cover: id, href: `#/spalbum?id=${a.id}` };
}
function spPlaylist(p) {
  const id = 'sppl:' + p.id;
  if (p.cover) extCovers.set(id, p.cover);
  return { title: p.title, artist: ownerName(p.owner), cover: id, href: `#/spplaylist?id=${p.id}` };
}
/** Catalog entries (artists, albums) get string ids so their pictures go through extCovers. */
function catArtist(a) {
  const id = 'dzartist:' + a.id;
  if (a.picture) extCovers.set(id, a.picture);
  return { name: a.name, cover: id, href: `#/cartist?id=${a.id}`, sub: t('artist') };
}
function catPlaylist(p) {
  const id = 'dzpl:' + p.id;
  if (p.cover) extCovers.set(id, p.cover);
  return { title: p.title, artist: [ownerName(p.owner), p.count ? songCount(p.count) : ''].filter(Boolean).join(' · '), cover: id, href: `#/cplaylist?id=${p.id}` };
}
function catAlbum(a) {
  const id = 'dzalbum:' + a.id;
  if (a.cover) extCovers.set(id, a.cover);
  return { title: a.title, artist: a.artist, cover: id, href: `#/calbum?id=${a.id}` };
}
// ---------- followed artists ----------
let follows = null;
async function loadFollows(force = false) {
  if (!follows || force) follows = await get('/api/follows').catch(() => follows || []);
  return follows;
}
const isFollowed = (kind, ref) => !!follows?.some((f) => f.kind === kind && f.ref === String(ref));
function followBtn(kind, ref, name, cover = '') {
  const on = isFollowed(kind, ref);
  return `<button class="btn follow${on ? ' on' : ''}" data-follow="${esc(kind)}" data-fref="${esc(String(ref))}" data-fname="${esc(name)}" data-fcover="${esc(String(cover || ''))}">${icon(on ? 'check' : 'plus')}<span>${t(on ? 'following' : 'follow')}</span></button>`;
}
function followCard(f) {
  if (f.kind === 'local') return { name: f.name, cover: Number(f.cover) || null, href: `#/artist?name=${encodeURIComponent(f.ref)}`, sub: t('artist') };
  const id = `fol:${f.kind}:${f.ref}`;
  if (f.cover) extCovers.set(id, f.cover);
  return { name: f.name, cover: id, href: `#/${f.kind === 'spotify' ? 'spartist' : 'cartist'}?id=${encodeURIComponent(f.ref)}`, sub: t('artist') };
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-follow]');
  if (!b) return;
  const { follow: kind, fref: ref, fname: name, fcover: cover } = b.dataset;
  const on = !b.classList.contains('on');
  b.classList.toggle('on', on);
  b.innerHTML = `${icon(on ? 'check' : 'plus')}<span>${t(on ? 'following' : 'follow')}</span>`;
  try {
    if (on) await put('/api/follows', { kind, ref, name, cover });
    else await del(`/api/follows?kind=${encodeURIComponent(kind)}&ref=${encodeURIComponent(ref)}`);
    await loadFollows(true);
    dropHome();
    toast(t(on ? 'followed' : 'unfollowed', { name }));
  } catch {
    b.classList.toggle('on', !on);
    b.innerHTML = `${icon(!on ? 'check' : 'plus')}<span>${t(!on ? 'following' : 'follow')}</span>`;
    toast(t('error'));
  }
});
function artistCards(list, row = false) {
  return `<div class="cards${row ? ' srow' : ''}">${list.map((a) => `<a class="card" href="${a.href}">${coverImg(a.cover, 'lg round')}<div class="c-title">${esc(a.name)}</div><div class="c-sub">${esc(a.sub || t('artist'))}</div></a>`).join('')}</div>`;
}
function plainAlbumCards(list, row = false) {
  return `<div class="cards${row ? ' srow' : ''}">${list.map((a) => `<a class="card" href="${a.href}">${coverImg(a.cover, 'lg')}<div class="c-title">${esc(a.title)}</div><div class="c-sub">${esc(a.artist || '')}</div></a>`).join('')}</div>`;
}
let searchSeq = 0;
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)|\[.*?\]|feat\..*$/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
async function runSearch(q) {
  const box = $('#results');
  if (!box) return;
  const seq = ++searchSeq;
  if (!q.trim()) {
    srDone('searching');
    return browseView(box);
  }
  const mode = searchMode();
  const lq = q.trim().toLowerCase();
  const data = { q, mode, tracks: [], artists: [], albums: [], playlists: [], cat: null, ytm: [], note: '', pods: { shows: [], episodes: [] } };
  if (mode === 'all') {
    const [tr, albums, artists, pls] = await Promise.all([
      get('/api/tracks?limit=50&q=' + encodeURIComponent(q)).catch(() => ({ items: [] })),
      // a typed search still finds songs left out of the taste profile: the full lists
      cached('albumsAll', () => get('/api/albums?all=1')).catch(() => []),
      cached('artistsAll', () => get('/api/artists?all=1')).catch(() => []),
      get('/api/playlists').catch(() => [])
    ]);
    if (seq !== searchSeq) return;
    data.tracks = tr.items || [];
    data.artists = artists.filter((a) => a.name.toLowerCase().includes(lq)).slice(0, 12).map((a) => ({ name: a.name, cover: a.cover_id, href: `#/artist?name=${encodeURIComponent(a.name)}`, sub: songCount(a.tracks) }));
    data.albums = albums.filter((a) => a.album.toLowerCase().includes(lq) || (a.artist || '').toLowerCase().includes(lq)).slice(0, 12).map((a) => ({ title: a.album, artist: a.artist, cover: a.cover_id, href: albumHref(a.album, a.artist) }));
    data.playlists = pls.filter((p) => p.name.toLowerCase().includes(lq)).map((p) => ({ title: p.name, artist: songCount(p.tracks), cover: p.cover_id, href: `#/playlist/${p.id}` }));
  }
  state.search = data;
  drawSearch(box, true);
  // the platforms follow as they arrive
  const later = [];
  const useSpotify = (mode === 'all' || mode === 'spotify') && spotify.connected();
  const deezer = () =>
    get('/api/catalog/search?top=1&q=' + encodeURIComponent(q)).then((c) => {
      data.cat = { tracks: (c.tracks || []).map(extTrack), artists: (c.artists || []).map(catArtist), albums: (c.albums || []).map(catAlbum), playlists: [], src: 'deezer' };
    });
  // like the Msik bot: names, covers and everything else from Spotify, the sound later from YouTube Music
  if (useSpotify)
    later.push(
      searchSpotifyAll(q)
        .then((r) => {
          if (!r) throw new Error('none');
          data.cat = { tracks: r.tracks.map(extTrack), artists: r.artists.map(spArtist), albums: r.albums.map(spAlbum), playlists: r.playlists.map(spPlaylist), src: 'spotify' };
        })
        .catch(() => deezer())
        .catch(() => {})
    );
  // without Spotify the public Deezer catalog fills in names and covers (also in the Catalog tab)
  else if (mode !== 'ytmusic') later.push(deezer().catch(() => {}));
  // YouTube Music: only songs (the audio tracks), never videos
  if (mode === 'all' || mode === 'ytmusic') later.push(searchYouTubeMusic(q).then((l) => { data.ytm = l; }).catch(() => {}));
  // podcasts and episodes, like Spotify's search shows them below the music
  later.push(searchPodcasts(q).then((p) => { data.pods = p; }).catch(() => {}));
  for (const p of later) p.then(() => seq === searchSeq && state.search === data && drawSearch(box, false));
  await Promise.all(later);
  if (seq === searchSeq) drawSearch(box, false, true);
}
/** How well a name fits the search words, 0 to 1, forgiving accents and case ("edeltalk" = "EDELTALK"). */
function searchFit(q, name) {
  const a = podFold(q), b = podFold(name);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (b.startsWith(a + ' ') || a.startsWith(b + ' ')) return 0.86;
  if (b.replace(/ /g, '') === a.replace(/ /g, '')) return 0.97;
  const words = a.split(' ');
  if (words.every((w) => b.split(' ').some((x) => x.startsWith(w)))) return 0.8;
  const tri = (x) => { const p = `  ${x} `; const o = []; for (let i = 0; i < p.length - 2; i++) o.push(p.slice(i, i + 3)); return o; };
  const ta = tri(a), rest = tri(b);
  let common = 0;
  for (const g of ta) { const i = rest.indexOf(g); if (i >= 0) { rest.splice(i, 1); common++; } }
  return (2 * common) / (ta.length + tri(b).length);
}
/** The one thing the words mean most, like Spotify's top result. The order each source gave counts too
 *  (its first hits are the popular ones), and on a tie an artist beats a show, a show an album, an album a song. */
function topPick(q, { songs, artists, albums, playlists, shows }) {
  // every kind comes as its sources (own library, catalog, YouTube Music …): each source counts its own first hits
  const kinds = [
    ['artist', artists, (x) => x.name, 0.05],
    ['show', shows, (x) => x.title, 0.04],
    ['album', albums, (x) => x.title, 0.02],
    ['song', songs, (x) => x.title, 0.03],
    ['playlist', playlists, (x) => x.title, -0.04]
  ];
  let best = null;
  for (const [kind, sources, name, bonus] of kinds) {
    for (const list of sources) {
      (list || []).slice(0, 12).forEach((item, i) => {
        const fit = searchFit(q, name(item));
        // a song named like the words but sung by the artist of the same name: the artist stays on top
        const score = fit + bonus - i * 0.01;
        if (fit >= 0.6 && (!best || score > best.score)) best = { kind, item, score };
      });
    }
  }
  if (best) return best;
  // nothing fits the words well: the first song, else the first artist or show, like before
  const first = (sources) => sources.flat().find(Boolean);
  for (const [kind, sources] of [['song', songs], ['artist', artists], ['show', shows]]) {
    const item = first(sources);
    if (item) return { kind, item };
  }
  return null;
}
/** the loader of the app start; screen readers hear its text through the live region #srlive that is always in the page */
function loaderHtml(key, small = false) {
  srSay(t(key), key);
  return `<div class="loading${small ? ' sm' : ''}" aria-hidden="true"></div>`;
}
let srTimer = 0;
let srKey = ''; // which kind of loading the spoken text belongs to (kept by key, so a language switch does not matter)
function srSay(text, key = '') {
  const el = document.getElementById('srlive');
  if (!el) return;
  // emptied first and filled a moment later, so the same text is read again; a newer call cancels the pending one
  clearTimeout(srTimer);
  el.textContent = '';
  srKey = text ? key : '';
  if (text) srTimer = setTimeout(() => (el.textContent = text), 50);
}
/** clears the spoken text only while it still belongs to this kind of loading (a page load running at the same time keeps its own) */
function srDone(key) {
  if (srKey === key) srSay('');
}
function drawSearch(box, loading, done = false) {
  const d = state.search;
  if (!d || !$('#results')) return;
  srDone('searching');
  const cat = d.cat || { tracks: [], artists: [], albums: [], playlists: [] };
  // Spotify / catalog songs first (names and covers like on Spotify), YouTube Music songs after (same song only once)
  const key = (x) => norm(`${artistName(x).split(',')[0]} ${x.title}`);
  const seenSongs = new Set([...d.tracks, ...cat.tracks].map(key));
  const ytm = (d.ytm || []).filter((x) => !seenSongs.has(key(x)) && seenSongs.add(key(x)));
  const songs = [...d.tracks, ...cat.tracks, ...ytm];
  const artists = [...d.artists, ...cat.artists.filter((a) => !d.artists.some((x) => x.name.toLowerCase() === a.name.toLowerCase()))];
  const albums = [...d.albums, ...cat.albums];
  const playlists = [...d.playlists, ...(cat.playlists || [])];
  const pods = d.pods || { shows: [], episodes: [] };
  const has = { songs: songs.length, artists: artists.length, albums: albums.length, playlists: playlists.length, podcasts: pods.shows.length, episodes: pods.episodes.length };
  const f = has[state.sfilter] || ['podcasts', 'episodes'].includes(state.sfilter) ? state.sfilter : 'all';
  const chips = `<div class="sfilters">${SFILTERS.filter((k) => k === 'all' || k === f || has[k]).map((k) => `<button class="sf ${f === k ? 'on' : ''}" data-sfilter="${k}">${t('sf_' + k)}</button>`).join('')}</div>`;
  if (!songs.length && !artists.length && !albums.length && !playlists.length && !pods.shows.length && !pods.episodes.length) {
    box.innerHTML = d.note
      ? `<div class="noresult"><h3>${t(d.note)}</h3><div class="stack"><a class="btn primary" href="#/sources">${t('spotifyConnect')}</a></div></div>`
      : loading || !done
        ? loaderHtml('searching', true)
        : `<div class="noresult"><h3>${t('noResultsFor', { q: esc(d.q) })}</h3><p class="muted">${t('noResultsHint')}</p><div class="stack"><a class="btn" href="#/add">${icon('download')}${t('importAdd')}</a><a class="btn" href="#/sources">${t('manageSources')}</a>${spSearchLink(d.q)}</div></div>`;
    return;
  }
  let html = chips;
  if (f === 'all') {
    // top result like Spotify: whatever the words name best (a podcast, artist, song, album or playlist), big at the top
    const catArtists = cat.artists.filter((a) => !d.artists.some((x) => x.name.toLowerCase() === a.name.toLowerCase()));
    const best = topPick(d.q, { songs: [d.tracks, cat.tracks, ytm], artists: [d.artists, catArtists], albums: [d.albums, cat.albums], playlists: [d.playlists, cat.playlists || []], shows: [pods.shows] });
    const topShow = best?.kind === 'show' ? best.item : null;
    const topArtist = best?.kind === 'artist' ? best.item : null;
    const topCard = best && (best.kind === 'album' || best.kind === 'playlist') ? best.item : null;
    const topSong = best?.kind === 'song' ? best.item : null;
    const top = topShow
      ? `<a class="topres" href="${topShow.href}">${coverImg(topShow.cover)}<div class="tr-text"><div class="tr-title">${esc(topShow.title)}</div><div class="tr-sub">${esc(topShow.artist)} <span class="pill">${t('podcast')}</span></div></div></a>`
      : topArtist
      ? `<a class="topres" href="${topArtist.href}">${coverImg(topArtist.cover, 'round')}<div class="tr-text"><div class="tr-title">${esc(topArtist.name)}</div><div class="tr-sub"><span class="pill">${t('artist')}</span></div></div><span class="tr-play">${icon('play')}</span></a>`
      : topCard
      ? `<a class="topres" href="${topCard.href}">${coverImg(topCard.cover)}<div class="tr-text"><div class="tr-title">${esc(topCard.title)}</div><div class="tr-sub">${esc(topCard.artist || '')} <span class="pill">${t(best.kind === 'album' ? 'album' : 'playlist')}</span></div></div></a>`
      : !topSong ? '' : `<button class="topres" data-topsong>${coverImg(topSong.id)}<div class="tr-text"><div class="tr-title">${esc(topSong.title)}</div><div class="tr-sub">${esc(artistName(topSong))} <span class="pill">${topSong.ext ? srcBadge(topSong.ext.source) : t('song')}</span></div></div><span class="tr-play">${icon('play')}</span></button>`;
    state.topSong = topSong;
    const first = [...d.tracks, ...cat.tracks].length ? [...d.tracks, ...cat.tracks] : songs;
    html += `<div class="sgrid">${top ? `<section class="sec"><div class="sec-head"><h2>${t('topResult')}</h2></div>${top}</section>` : ''}${first.length ? `<section class="sec"><div class="sec-head"><h2>${t('tracks')}</h2>${songs.length > 4 ? `<button class="link" data-sfilter="songs">${t('showAll')}</button>` : ''}</div>${trackList(first.slice(0, 4), { album: false })}</section>` : ''}</div>`;
    // sorted like the found things fit the words: shows first when a show was meant, playlists last
    const byFit = (list, name) => [...list].map((x, i) => [x, i]).sort((a, b) => searchFit(d.q, name(b[0])) - searchFit(d.q, name(a[0])) || a[1] - b[1]).map((x) => x[0]);
    const secs = {
      artist: () => (artists.length ? section(t('artists'), artistCards(byFit(artists, (a) => a.name).slice(0, 10), true), artists.length > 10 ? `<button class="link" data-sfilter="artists">${t('showAll')}</button>` : '') : ''),
      album: () => (albums.length ? section(t('albums'), plainAlbumCards(byFit(albums, (a) => a.title).slice(0, 10), true), albums.length > 10 ? `<button class="link" data-sfilter="albums">${t('showAll')}</button>` : '') : ''),
      show: () => (pods.shows.length ? section(t('sf_podcasts'), plainAlbumCards(byFit(pods.shows, (a) => a.title).slice(0, 10), true), pods.shows.length > 10 ? `<button class="link" data-sfilter="podcasts">${t('showAll')}</button>` : '') : ''),
      episode: () => (pods.episodes.length ? section(t('episodes'), episodeList(pods.episodes.slice(0, 4), { showName: true }), pods.episodes.length > 4 ? `<button class="link" data-sfilter="episodes">${t('showAll')}</button>` : '') : ''),
      playlist: () => (playlists.length ? section(t('playlists'), plainAlbumCards(byFit(playlists, (a) => a.title).slice(0, 10), true)) : '')
    };
    const order = best?.kind === 'show' ? ['show', 'episode', 'artist', 'album', 'playlist'] : best?.kind === 'playlist' ? ['playlist', 'artist', 'album', 'show', 'episode'] : best?.kind === 'album' ? ['album', 'artist', 'show', 'playlist', 'episode'] : ['artist', 'album', 'show', 'playlist', 'episode'];
    for (const k of order) html += secs[k]();
  } else if (f === 'songs') html += trackList(songs);
  else if (f === 'podcasts') html += pods.shows.length ? plainAlbumCards(pods.shows) : done ? `<p class="muted empty">${t('noResultsFor', { q: esc(d.q) })}</p>` : '';
  else if (f === 'episodes') html += pods.episodes.length ? episodeList(pods.episodes, { showName: true }) : done ? `<p class="muted empty">${t('noResultsFor', { q: esc(d.q) })}</p>` : '';
  else if (f === 'artists') html += artistCards(artists);
  else if (f === 'albums') html += plainAlbumCards(albums);
  else html += plainAlbumCards(playlists);
  // a show that only Spotify has: a link to Spotify's own search, no Spotify login in Streyn needed
  if (done && f === 'podcasts' && !spotify.connected()) html += `<div class="sp-hint"><span class="muted small">${t('podNotFoundHint')}</span>${spSearchLink(d.q)}</div>`;
  if (!done) html += `<p class="muted small">${t('searchingMore')}</p>`;
  box.innerHTML = html;
  paintEpisodes();
}
async function browseView(box) {
  const recent = recentSearches();
  const albums = await cached('albums', () => get('/api/albums')).catch(() => []);
  if ($('#q')?.value.trim()) return;
  const hues = [12, 340, 262, 205, 160, 32, 290, 190];
  const tiles = [
    ['#/likes', t('likes'), 340],
    ['#/home', t('yourMix'), 262],
    ['#/library?tab=albums', t('albums'), 205],
    ['#/library?tab=artists', t('artists'), 160],
    ['#/library?tab=playlists', t('playlists'), 32],
    ['#/podcasts', t('podcasts'), 120],
    ['#/add', t('importAdd'), 12]
  ];
  let html = '';
  if (recent.length) html += section(t('recentSearches'), `<div class="chips">${recent.map((r) => `<span class="chip recent"><button data-recent="${esc(r)}">${esc(r)}</button><button class="x" data-unrecent="${esc(r)}" title="${t('remove')}">×</button></span>`).join('')}</div>`);
  html += section(t('browseAll'), `<div class="browse">${tiles.map(([h, l, hue]) => `<a class="bt hue" href="${h}" style="--h:${hue}"><span>${esc(l)}</span></a>`).join('')}${albums
    .slice(0, 18)
    .map((a, i) => `<a class="bt" href="${albumHref(a.album, a.artist)}" data-tint="${a.cover_id ? coverUrl(a.cover_id) : ''}" style="--h:${hues[i % hues.length]}"><span>${esc(a.album)}</span>${coverImg(a.cover_id)}</a>`)
    .join('')}</div>`);
  // Spotify's own world of playlists: every category (charts, genres, moods …) opens its playlists
  const cats = await spCategories();
  if ($('#q')?.value.trim()) return;
  html += section(t('spBrowse'), `<div class="browse">${cats.map((c, i) => `<a class="bt hue spcat" href="#/spcat?id=${encodeURIComponent(c.id)}&name=${encodeURIComponent(c.name)}" style="--h:${(i * 47 + 8) % 360}"><span>${esc(c.name)}</span>${c.icon ? `<div class="cover"><img loading="lazy" alt="" src="${esc(c.icon)}"></div>` : ''}</a>`).join('')}</div>`);
  box.innerHTML = html;
  tintAll(box);
}

// ---------- every playlist Spotify has: categories (charts, genres, moods) and their playlists ----------
// With Spotify connected: Spotify's own categories and playlists (its editorial ones first), names, covers and
// descriptions from Spotify like the Msik bot, the sound from YouTube. Without: the same categories from the catalog.
const SP_CATS = [
  ['toplists', 'Charts', 'Charts'], ['pop', 'Pop', 'Pop'], ['hiphop', 'Hip-Hop', 'Hip-Hop'], ['deutschrap', 'German rap', 'Deutschrap'], ['rock', 'Rock', 'Rock'],
  ['dance', 'Dance/Electronic', 'Dance/Electronic'], ['indie', 'Indie', 'Indie'], ['rnb', 'R&B', 'R&B'], ['chill', 'Chill', 'Chill'], ['mood', 'Mood', 'Stimmung'],
  ['party', 'Party', 'Party'], ['workout', 'Workout', 'Workout'], ['focus', 'Focus', 'Fokus'], ['sleep', 'Sleep', 'Schlafen'], ['romance', 'Love', 'Liebe'],
  ['decades', 'Decades', 'Jahrzehnte'], ['metal', 'Metal', 'Metal'], ['punk', 'Punk', 'Punk'], ['jazz', 'Jazz', 'Jazz'], ['classical', 'Classical', 'Klassik'],
  ['latin', 'Latin', 'Latin'], ['country', 'Country', 'Country'], ['soul', 'Soul', 'Soul'], ['blues', 'Blues', 'Blues'], ['reggae', 'Reggae', 'Reggae'],
  ['folk', 'Folk & Acoustic', 'Folk & Akustik'], ['kpop', 'K-Pop', 'K-Pop'], ['anime', 'Anime', 'Anime'], ['gaming', 'Gaming', 'Gaming'], ['instrumental', 'Instrumental', 'Instrumental'],
  ['lofi', 'Lo-fi', 'Lo-fi'], ['summer', 'Summer', 'Sommer'], ['travel', 'Travel', 'Unterwegs'], ['wellness', 'Wellness', 'Wellness'], ['kids', 'Kids & Family', 'Kinder & Familie'],
  ['christmas', 'Christmas', 'Weihnachten']
];
let spCatCache = null;
async function spCategories() {
  const builtin = SP_CATS.map(([id, en, de]) => ({ id: 'q:' + id, name: getLang() === 'de' ? de : en, icon: '' }));
  if (!spotify.connected()) return builtin;
  if (spCatCache?.lang === getLang()) return spCatCache.list;
  const list = [];
  try {
    const loc = getLang() === 'de' ? 'de_DE' : 'en_US';
    for (let off = 0; off < 200; off += 50) {
      const j = await spotify.api(`/browse/categories?limit=50&offset=${off}&locale=${loc}`);
      const items = (j?.categories?.items || []).filter(Boolean);
      list.push(...items.map((c) => ({ id: c.id, name: c.name, icon: c.icons?.[0]?.url || '' })));
      if (items.length < 50) break;
    }
  } catch {}
  // Spotify's own list when it gives one, the built-in names fill what is missing
  const have = new Set(list.map((c) => c.name.toLowerCase()));
  const out = [...list, ...builtin.filter((c) => !have.has(c.name.toLowerCase()))];
  spCatCache = { lang: getLang(), list: out };
  return out;
}
const spPl = (p) => ({ id: p.id, title: p.name, owner: p.owner?.display_name || '', cover: spImg(p.images), total: p.tracks?.total || p.items?.total || 0, desc: unhtml(p.description || '') });
function spImg(images) {
  return (images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || '';
}
function unhtml(s) {
  const d = document.createElement('div');
  d.innerHTML = String(s || '');
  return d.textContent || '';
}
/** The playlists of one category: Spotify's own ones first, then the most followed of everyone else. */
async function spCategoryPlaylists(id, name) {
  if (spotify.connected()) {
    const seen = new Set();
    const out = [];
    const add = (l) => l.filter(Boolean).forEach((p) => p.id && !seen.has(p.id) && (seen.add(p.id), out.push(spPl(p))));
    if (!id.startsWith('q:')) {
      try {
        const j = await spotify.api(`/browse/categories/${encodeURIComponent(id)}/playlists?limit=50`);
        add(j?.playlists?.items || []);
      } catch {}
    }
    // categories Spotify no longer hands out to apps: its search finds the same playlists by name
    for (const q of [name, name + ' spotify']) {
      if (out.length >= 60) break;
      // Spotify's search gives at most 10 hits a page to apps like this one (a larger limit fails as a whole)
      for (const off of [0, 10, 20, 30, 40, 50]) {
        if (out.length >= 60) break;
        try {
          const j = await spotify.api(`/search?type=playlist&limit=10&offset=${off}&market=from_token&q=${encodeURIComponent(q)}`);
          add(j?.playlists?.items || []);
        } catch {
          break;
        }
      }
    }
    const isSp = (p) => /^spotify$/i.test(p.owner);
    if (out.length) return { src: 'spotify', list: [...out.filter(isSp), ...out.filter((p) => !isSp(p))] };
    // nothing usable from Spotify: the public catalog fills the category instead of an empty page
  }
  const r = await get('/api/catalog/playlists?q=' + encodeURIComponent(name)).catch(() => []);
  return { src: 'deezer', list: r };
}
views.spcat = async (params) => {
  const id = params.get('id') || '';
  const name = params.get('name') || '';
  const r = await spCategoryPlaylists(id, name);
  const cards = r.src === 'spotify'
    ? r.list.map((p) => ({ ...spPlaylist(p), artist: [ownerName(p.owner), p.total ? songCount(p.total) : ''].filter(Boolean).join(' · ') }))
    : r.list.map(catPlaylist);
  const note = r.src === 'spotify' ? '' : `<p class="muted small">${t('spBrowseConnect')}</p>`;
  return `<button class="mback" data-back title="${t('back')}">${icon('back')}</button>${pageHead(esc(name))}${note}${cards.length ? plainAlbumCards(cards).replace('class="cards"', 'class="cards libgrid"') : `<p class="muted empty">${t('empty')}</p>`}`;
};
// Settings → Updates → playback check: asks the server to find and open one known song
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-playcheck]')) return;
  const box = $('#playcheck');
  if (!box) return;
  box.innerHTML = loaderHtml('searching', true);
  const line = (ok, text) => `<div class="pc-line ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✕'} ${esc(text)}</div>`;
  try {
    const r = await get('/api/ytcheck');
    const st = r.stream || {};
    box.innerHTML =
      line(r.search && !!r.pick, r.search ? (r.pick ? t('pcFound', { title: r.title || '', ms: r.search_ms }) : t('pcNoPick')) : t('pcNoSearch', { e: r.search_error || '' })) +
      (r.pick ? line(!!st.direct && st.opens !== false, st.direct ? (st.opens === false ? t('pcNoOpen') : t('pcStream', { ms: st.direct_ms })) : t('pcNoStream', { e: st.direct_error || '' })) : '') +
      (r.pick && !(st.direct && st.opens !== false) ? line(!!st.ytdlp, st.ytdlp ? t('pcYtdlp') : t('pcNoYtdlp')) : '') +
      `<div class="muted small">Server ${esc(r.version || '')}</div>`;
  } catch (err) {
    box.innerHTML = line(false, errorText(err));
  }
});
document.addEventListener('click', (e) => {
  const fb = e.target.closest('[data-sfilter]');
  if (fb) {
    state.sfilter = fb.dataset.sfilter;
    drawSearch($('#results'), false, true);
    $('#content').scrollTop = 0;
    return;
  }
  if (e.target.closest('[data-topsong]') && state.topSong) return player.playList([state.topSong], 0);
  const un = e.target.closest('[data-unrecent]');
  if (un) {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(recentSearches().filter((x) => x !== un.dataset.unrecent)));
    } catch {}
    return browseView($('#results'));
  }
  const rc = e.target.closest('[data-recent]');
  if (rc) {
    const inp = $('#q');
    inp.value = rc.dataset.recent;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  // a click on any result counts as a finished search
  if (state.route === 'search' && e.target.closest('#results .row, #results .card, #results .topres')) rememberSearch($('#q')?.value || '');
});

// catalog artist and album pages
// the same song often comes several times (album, single, deluxe, remaster): keep the first one
const songKey = (x) => {
  const n = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[([{].*?[)\]}]/g, '').replace(/\s+-\s+.*$/, '').replace(/\b(feat|ft|with)\b.*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return n(String(x.artist || '').split(/,|&| x /)[0]) + '|' + n(x.title);
};
function uniqSongs(list) {
  const seen = new Set();
  return (list || []).filter((x) => {
    const k = songKey(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
// ---------- artist pages, laid out like Spotify: popular songs, discography with filters, appears on, similar artists ----------
const REL_FILTERS = ['all', 'album', 'single', 'compilation'];
const relMatch = (r, f) => f === 'all' || (f === 'single' ? r.kind === 'single' || r.kind === 'ep' : r.kind === f);
function relList(list, f) {
  const out = list.filter((r) => relMatch(r, f));
  // "popular releases" where the platform says how many fans a record has, else the newest first
  return f === 'all' && out.some((r) => r.fans) ? out.slice().sort((a, b) => (b.fans || 0) - (a.fans || 0)) : out;
}
function releaseCards(list, grid = false) {
  return `<div class="cards ${grid ? 'libgrid relgrid' : 'srow'}">${list
    .map((a) => `<a class="card" href="${a.href}">${coverImg(a.cover, 'lg')}<div class="c-title">${esc(a.title)}</div><div class="c-sub">${esc([a.latest ? t('latestRelease') : a.year, a.kind === 'appears' ? a.artist : t('rel_' + a.kind)].filter(Boolean).join(' · '))}</div></a>`)
    .join('')}</div>`;
}
function relChips(list, f) {
  const pop = list.some((r) => r.fans);
  return `<div class="chips relchips">${REL_FILTERS.filter((k) => k === 'all' || list.some((r) => relMatch(r, k)))
    .map((k) => `<button class="chip ${k === f ? 'on' : ''}" data-relf="${k}">${t(k === 'all' ? (pop ? 'rel_popular' : 'rel_latest') : 'relf_' + k)}</button>`)
    .join('')}</div>`;
}
/** p: { base, name, header, tracks, releases, appears, related, tail } */
function artistPage(p, params) {
  const show = params.get('show');
  const f = REL_FILTERS.includes(params.get('f')) ? params.get('f') : 'all';
  if (p.releases[0]?.date) p.releases[0].latest = true;
  state.artistPage = { ...p, f, grid: show === 'discography' };
  const sub = (title) => `<button class="mback" data-back title="${t('back')}">${icon('back')}</button><div class="subhead"><a class="muted" href="${p.base}">${esc(p.name)}</a><h1>${esc(title)}</h1></div>`;
  if (show === 'discography') return sub(t('discography')) + relChips(p.releases, f) + `<div id="disco-cards">${releaseCards(relList(p.releases, f), true)}</div>`;
  if (show === 'appears') return sub(t('appearsOn')) + releaseCards(p.appears, true);
  if (show === 'related') return sub(t('fansAlsoLike')) + artistCards(p.related).replace('class="cards"', 'class="cards libgrid"');
  let html = p.header;
  // the same song from several records (album, deluxe, remaster) shows once
  const heard = new Set();
  const pop = p.tracks.filter((x) => { const k = sameSong(x.title); return !heard.has(k) && heard.add(k); }).slice(0, 10);
  if (pop.length) html += `<section class="sec"><div class="sec-head"><h2>${t('popular')}</h2></div><div class="pop${pop.length > 5 ? ' short' : ''}">${trackList(pop, gOn() ? { album: false } : {})}${pop.length > 5 ? `<button class="link morebtn" data-popmore>${t('seeMore')}</button>` : ''}</div></section>`;
  const all = (what, n) => (n > 6 ? `<a class="link" data-showall href="${p.base}&show=${what}">${t('showAll')}</a>` : '');
  if (p.releases.length) html += `<section class="sec"><div class="sec-head"><h2>${t('discography')}</h2>${all('discography', p.releases.length)}</div>${relChips(p.releases, f)}<div id="disco-cards">${releaseCards(relList(p.releases, f).slice(0, 14))}</div></section>`;
  if (p.related?.length) html += section(t('fansAlsoLike'), artistCards(p.related.slice(0, 12), true), all('related', p.related.length));
  if (p.appears?.length) html += section(t('appearsOn'), releaseCards(p.appears.slice(0, 14)), all('appears', p.appears.length));
  return html + (p.tail || '');
}
document.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-relf]');
  const ap = state.artistPage;
  if (chip && ap) {
    ap.f = chip.dataset.relf;
    chip.parentElement.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === chip));
    const list = relList(ap.releases, ap.f);
    $('#disco-cards').innerHTML = releaseCards(ap.grid ? list : list.slice(0, 14), ap.grid);
    const more = chip.closest('.sec')?.querySelector('[data-showall]');
    if (more) more.href = `${ap.base}&show=discography&f=${ap.f}`;
    if (ap.grid) history.replaceState(history.state, '', `${ap.base}&show=discography&f=${ap.f}`);
    return;
  }
  const more = e.target.closest('[data-popmore]');
  if (more) {
    const short = more.parentElement.classList.toggle('short');
    more.textContent = t(short ? 'seeMore' : 'seeLess');
  }
});
// a name without a page of its own (imported songs, YouTube): find the artist and go there, without a stop at the search
views.findartist = async (params) => {
  const name = (params.get('name') || '').trim();
  const same = (x) => String(x || '').trim().toLowerCase() === name.toLowerCase();
  let to = '';
  if (name) {
    const sp = await spotifyFindArtist(name).catch(() => null);
    if (sp) to = `#/spartist?id=${encodeURIComponent(sp.id)}`;
    if (!to) {
      const mine = await cached('artistsAll', () => get('/api/artists?all=1')).catch(() => []);
      const hit = mine.find((a) => same(a.name));
      if (hit) to = `#/artist?name=${encodeURIComponent(hit.name)}`;
    }
    if (!to) {
      const c = await get('/api/catalog/search?q=' + encodeURIComponent(name)).catch(() => null);
      const hit = c?.artists?.find((a) => same(a.name)) || c?.artists?.[0];
      if (hit) to = `#/cartist?id=${encodeURIComponent(hit.id)}`;
    }
  }
  // the lookup takes the place of this stop in the history, so "back" returns to where the name was clicked
  // applied by render() only while this page is still the one asked for
  return { redirect: to || `#/search?q=${encodeURIComponent(name)}` };
};
const relatedCards = (list) => (list || []).map((a) => {
  const id = 'dzartist:' + a.id;
  if (a.picture) extCovers.set(id, a.picture);
  return { name: a.name, cover: id, sub: t('artist') };
});
/** Monthly listeners like Spotify shows them (read by the server; exact when a source has the full count). */
const listenersCache = new Map(); // id -> { at, p }, kept 10 minutes so an open page always shows a fresh count
function showListeners(spId, name) {
  const run = async () => {
    try {
      let id = spId;
      if (!id && name) id = (await spotifyFindArtist(name))?.id;
      if (!id) return;
      const hit = listenersCache.get(id);
      if (!hit || Date.now() - hit.at > 600000) listenersCache.set(id, { at: Date.now(), p: get('/api/catalog/sp-listeners/' + id).catch(() => null) });
      const r = await listenersCache.get(id).p;
      const n = r?.listeners;
      if (!n) listenersCache.delete(id); // ask again next time instead of keeping a miss
      const el = document.querySelector('[data-listeners]');
      if (!n || !el) return;
      const loc = getLang() === 'de' ? 'de-DE' : 'en-US';
      // exact: the full number ("94,117,336 monthly listeners"); rounded source: short like Spotify's header ("4 Mio.")
      const fmt = r.exact === false
        ? new Intl.NumberFormat(loc, { notation: 'compact', compactDisplay: 'short', maximumFractionDigits: 1 }).format(n)
        : new Intl.NumberFormat(loc).format(n);
      el.textContent = t('monthlyListeners', { n: fmt });
    } catch {}
  };
  setTimeout(run, 30);
}
views.cartist = async (params) => {
  const id = params.get('id') || '';
  const r = await cached('cartist:' + id, () => get('/api/catalog/artist/' + encodeURIComponent(id)));
  const a = catArtist(r.artist);
  await loadFollows();
  const tracks = uniqSongs((r.tracks || []).map(extTrack));
  state.detail = { cartist: tracks };
  const rel = (r.albums || []).map((x) => ({ ...catAlbum(x), year: x.year || '', date: x.date || '', fans: x.fans || 0, kind: x.kind || 'album' }));
  showListeners('', a.name);
  return artistPage({
    base: `#/cartist?id=${encodeURIComponent(id)}`,
    name: a.name,
    header: detailHeader({ coverId: a.cover, round: true, kind: t('artist'), title: a.name, sub: `<span data-listeners>${r.artist.fans ? t('fans', { n: r.artist.fans.toLocaleString() }) : ''}</span>`, actions: (tracks.length ? listActions('cartist') : '') + followBtn('deezer', id, a.name, r.artist.picture) }),
    tracks,
    releases: rel.filter((x) => x.kind !== 'appears'),
    appears: rel.filter((x) => x.kind === 'appears'),
    related: relatedCards(r.related).map((c, i) => ({ ...c, href: `#/cartist?id=${encodeURIComponent(r.related[i].id)}` }))
  }, params);
};
/** Save an album of an artist into the library, like on Spotify; once saved it leads to the saved copy. */
async function albumSaveBtn(url) {
  const imps = await get('/api/imports').catch(() => []);
  const have = imps.find((im) => im.url === url);
  return have
    ? `<a class="btn saved" href="#/imported/${have.id}" title="${t('inLibrary')}">${icon('check')}${t('albumInLibrary')}</a>`
    : `<button class="btn" data-spsave>${icon('plusCircle')}${t('saveAlbum')}</button>`;
}
views.calbum = async (params) => {
  const r = await get('/api/fetch/deezer?type=album&id=' + encodeURIComponent(params.get('id') || ''));
  const tracks = (r.items || []).map(extTrack);
  const cid = 'dzalbum:' + params.get('id');
  if (r.cover) extCovers.set(cid, r.cover);
  const url = 'https://www.deezer.com/album/' + params.get('id');
  // asked before the songs are published: a page's songs and save data are set together, right before it is shown
  const saveBtn = tracks.length ? await albumSaveBtn(url) : '';
  state.detail = { calbum: tracks };
  state.spPending = { source: 'deezer', name: r.name, cover: r.cover || '', items: r.items || [], url, album: true, meta: { kind: 'album', artist: tracks[0]?.artist || '' } };
  let html = detailHeader({ coverId: cid, kind: t('album'), title: r.name, sub: `${esc(tracks[0]?.artist || '')} · ${songCount(tracks.length)}`, actions: tracks.length ? listActions('calbum') + saveBtn : '' });
  html += section(t('tracks'), trackList(tracks));
  return html;
};
views.cplaylist = async (params) => {
  const r = await get('/api/fetch/deezer?type=playlist&id=' + encodeURIComponent(params.get('id') || ''));
  const tracks = (r.items || []).map(extTrack);
  const cid = 'dzpl:' + params.get('id');
  if (r.cover) extCovers.set(cid, r.cover);
  state.detail = { cplaylist: tracks };
  state.spPending = { source: 'deezer', name: r.name, cover: r.cover || '', items: r.items || [], url: 'https://www.deezer.com/playlist/' + params.get('id') };
  const total = tracks.reduce((n, x) => n + (x.duration || 0), 0);
  return detailHeader({ coverId: cid, kind: t('playlist'), title: r.name, sub: `${songCount(tracks.length)}${total ? ', ' + fmtLong(total) : ''}`, actions: tracks.length ? listActions('cplaylist') + offBtn('cp' + String(params.get('id') || '').replace(/\W/g, ''), 'cplaylist', r.name || '') + `<button class="btn" data-spsave>${icon('plus')}${t('saveToLibrary')}</button>` : '' }) + trackList(tracks, { playlist: true });
};
views.spartist = async (params) => {
  const id = params.get('id') || '';
  const r = await spotifyArtist(id);
  const a = spArtist(r.artist);
  await loadFollows();
  const tracks = uniqSongs(r.tracks.map(extTrack));
  state.detail = { spartist: tracks };
  const count = r.artist.followers ? t('followersN', { n: r.artist.followers.toLocaleString() }) : r.artist.fans ? t('fans', { n: r.artist.fans.toLocaleString() }) : '';
  const sub = [count, r.artist.genres.slice(0, 3).join(', ')].filter(Boolean).join(' · ');
  showListeners(id, '');
  const rel = (x) => ({ ...spAlbum(x), artist: x.artist, year: x.year, date: x.date, kind: x.kind });
  return artistPage({
    base: `#/spartist?id=${encodeURIComponent(id)}`,
    name: a.name,
    header: detailHeader({ coverId: a.cover, round: true, kind: t('artist'), title: a.name, badge: srcBadge('spotify'), sub: `<span data-listeners>${esc(sub)}</span>`, actions: (tracks.length ? listActions('spartist') : '') + followBtn('spotify', id, a.name, r.artist.picture) }),
    tracks,
    releases: r.releases.map(rel),
    appears: r.appears.map(rel),
    related: relatedCards(r.related).map((c) => ({ ...c, href: findArtistHref(c.name, 'spotify') }))
  }, params);
};
views.spalbum = async (params) => {
  const id = params.get('id') || '';
  const r = await spotifyAlbum(id);
  const tracks = r.items.map(extTrack);
  const cid = 'spalbum:' + id;
  if (r.cover) extCovers.set(cid, r.cover);
  const url = 'https://open.spotify.com/album/' + id;
  // asked before the songs are published: a page's songs and save data are set together, right before it is shown
  const saveBtn = tracks.length ? await albumSaveBtn(url) : '';
  state.detail = { spalbum: tracks };
  state.spPending = { source: 'spotify', name: r.name, cover: r.cover || '', items: r.items || [], url, album: true, meta: { kind: 'album', artist: r.artist || '' } };
  const total = tracks.reduce((n, x) => n + (x.duration || 0), 0);
  const who = r.artistId ? `<a href="#/spartist?id=${r.artistId}"><b>${esc(r.artist)}</b></a>` : `<b>${esc(r.artist)}</b>`;
  let html = detailHeader({ coverId: cid, kind: t('album'), title: r.name, sub: `${srcBadge('spotify')} ${who}${r.year ? ' · ' + r.year : ''} · ${songCount(tracks.length)}, ${fmtLong(total)}`, actions: tracks.length ? listActions('spalbum') + offBtn('spa_' + id, 'spalbum', r.name || '') + saveBtn : '' });
  html += trackList(tracks);
  if (r.label) html += `<p class="muted small credits">${esc(r.label)}</p>`;
  return html;
};
views.spplaylist = async (params) => {
  const id = params.get('id') || '';
  const r = await spotifyPlaylist(id, 'https://open.spotify.com/playlist/' + id, (n, tot) => importStatus(t('importLoading', { n, total: tot }), (n / tot) * 100)).finally(() => importStatus(null));
  const tracks = r.items.map(extTrack);
  const cid = 'sppl:' + id;
  if (r.cover) extCovers.set(cid, r.cover);
  state.detail = { sppl: tracks };
  state.spPending = { ...r, url: 'https://open.spotify.com/playlist/' + id };
  const m = r.meta || {};
  const eps = (r.episodes || []).filter((e) => !e.missing);
  const gone = (r.episodes || []).filter((e) => e.missing);
  const total = tracks.reduce((n, x) => n + (x.duration || 0), 0) + (r.episodes || []).reduce((n, x) => n + (x.duration || 0), 0);
  const count = tracks.length && !r.episodes?.length ? songCount(tracks.length) : t('podEpCount', { n: tracks.length + (r.episodes?.length || 0) });
  // a playlist of podcast episodes looks like Spotify's: episode rows, played from the shows' own feeds
  if (r.episodes?.length) {
    state.detail = { sppl: tracks };
    return detailHeader({
      coverId: cid,
      kind: t('playlist'),
      title: r.name,
      sub: `${m.description ? `<span class="dh-desc">${esc(m.description)}</span>` : ''}${srcBadge('spotify')} ${ownerName(m.owner) ? `<b>${esc(ownerName(m.owner))}</b> · ` : ''}${count}, ${fmtLong(total)}`,
      actions: eps.length ? `<button class="playround podplay" data-epplay="${'pl' + id}:0" title="${t('play')}">${icon('play')}</button>` : ''
    }) + (eps.length ? episodeList(eps, { showName: true, key: 'pl' + id }) : '') + (tracks.length ? trackList(tracks, { playlist: true }) : '') +
      (gone.length ? `<div class="sp-gone"><p class="muted small">${t('podOnlySpotify', { n: gone.length })}</p>${gone.map((g) => `<a class="sp-hint" href="${esc(g.url)}" target="_blank" rel="noopener">${esc(g.title)} <span class="muted">· ${esc(g.showTitle)}</span></a>`).join('')}</div>` : '');
  }
  return detailHeader({
    coverId: cid,
    kind: t('playlist'),
    title: r.name,
    sub: `${m.description ? `<span class="dh-desc">${esc(m.description)}</span>` : ''}${srcBadge('spotify')} ${ownerName(m.owner) ? `<b>${esc(ownerName(m.owner))}</b> · ` : ''}${m.followers ? t('likesN', { n: m.followers.toLocaleString() }) + ' · ' : ''}${songCount(tracks.length)}, ${fmtLong(total)}`,
    actions: listActions('sppl') + offBtn('sp_' + id, 'sppl', r.name || '') + `<button class="btn" data-spsave>${icon('plus')}${t('saveToLibrary')}</button>`
  }) + trackList(tracks, { playlist: true });
};
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-spsave]') || !state.spPending) return;
  const r = state.spPending;
  try {
    importStatus(t('importMatching', { n: r.items.length }));
    const res = await saveImport({ source: r.source || 'spotify', name: r.name, url: r.url, cover: r.cover || '', meta: r.meta || {}, items: r.items });
    importStatus(null);
    renderSidebarPlaylists();
    // a saved album stays open, its button turns into "Saved"
    if (r.album) {
      toast(t('albumSaved', { name: r.name }));
      return render();
    }
    toast(t('importDone', { name: r.name }));
    go('#/imported/' + res.id);
  } catch (err) {
    importStatus(null);
    toast(errorText(err));
  }
});

let searchTimer;
document.addEventListener('input', (e) => {
  if (e.target.id !== 'q') return;
  clearTimeout(searchTimer);
  const q = e.target.value;
  history.replaceState(history.state, '', '#/search' + (q ? '?q=' + encodeURIComponent(q) : ''));
  searchTimer = setTimeout(() => runSearch(q).catch(() => {}), 180);
});
document.addEventListener('keydown', (e) => {
  if (e.target.id === 'q' && e.key === 'Enter') {
    rememberSearch(e.target.value);
    e.target.blur();
  }
});

async function cached(key, fn) {
  if (!state.cache[key]) state.cache[key] = await fn();
  return state.cache[key];
}

const LIB_TABS = ['overview', 'tracks', 'albums', 'artists', 'playlists', 'podcasts', 'imported'];
const plCard = (p) => `<a class="card" data-ref="playlist:${p.id}" href="#/playlist/${p.id}">${coverImg(artKey('playlist', p.id, p.art) || p.cover_id, 'lg')}<div class="c-title">${esc(p.name)}</div><div class="c-sub">${songCount(p.tracks)}</div></a>`;
const keptCard = (im) => `<a class="card" data-ref="import:${im.id}" href="#/imported/${im.id}">${coverImg(artKey('import', im.id, im.art) || (im.cover ? 'impc:' + im.id : im.cover_id), 'lg')}<div class="c-title">${esc(im.name)}</div><div class="c-sub">${songCount(im.total)}</div></a>`;
const importCard = (im) => `<a class="card" data-ref="import:${im.id}" href="#/imported/${im.id}">${im.art ? coverImg(artKey('import', im.id, im.art), 'lg') : im.cover ? `<div class="cover lg"><img loading="lazy" alt="" src="${esc(im.cover)}"></div>` : coverImg(im.cover_id, 'lg')}<div class="c-title">${esc(im.name)}</div><div class="c-sub">${srcBadge(im.source)} ${t('importedOf', { local: im.matched, total: im.total })}</div></a>`;
/** Songs downloaded from imported playlists stay out of "Recently added" when the setting says so. */
const dlRecentQ = () => (settings.dlRecent === false ? '&stored=0' : '');
const showAllLink = (tab, extra = '') => `<a class="link" href="#/library?tab=${tab}${extra}">${t('showAll')}</a>`;
/** The first page of the library: everything at a glance, each kind in its own row with a link to the full list, like Spotify's start page. */
async function libOverview() {
  const none = () => [];
  const [songs, albums, artists, fol, lists, imps, subs, cont, tops, , wrYears] = await Promise.all([
    get('/api/tracks?limit=6&sort=added' + dlRecentQ()).catch(() => ({ items: [], total: 0 })),
    get('/api/albums').catch(none),
    get('/api/artists').catch(none),
    loadFollows(true).catch(none),
    get('/api/playlists').catch(none),
    get('/api/imports').catch(none),
    loadPodSubs(true).catch(none),
    get('/api/podcasts/continue').catch(none),
    loadTopSongs(),
    loadExtLikes().catch(() => {}),
    settings.wrapped !== false ? wrappedYears().catch(() => []) : []
  ]);
  const kept = imps.filter((im) => im.kept);
  const open = imps.filter((im) => !im.kept);
  for (const im of kept) if (im.cover && !im.art) extCovers.set('impc:' + im.id, im.cover);
  // own playlists and saved ones in the user's order
  const pls = byPlOrder([...lists.map((p) => ['playlist:' + p.id, p, plCard]), ...kept.map((im) => ['import:' + im.id, im, keptCard])], (x) => x[0]);
  const n = songs.total || 0;
  // quick tiles at the top: liked songs, the newest yearly top songs and the first playlists
  const tile = (href, cover, name) => `<a class="qt" href="${href}">${cover}<span>${esc(name)}</span></a>`;
  const tiles = [
    likedTile(),
    ...(settings.wrapped !== false ? wrYears.slice(0, 1).map((y) => `<a class="qt wr-qt" href="#/wrapped/${y}"><div class="cover wr-qt-c"><b>${y}</b></div><span>${esc(y)} Wrapped</span></a>`) : []),
    ...tops.slice(0, 1).map((y) => tile(`#/topsongs/${y.year}`, coverImg(y.cover), y.title)),
    ...pls.map(([ref, x]) => (ref.startsWith('playlist:') ? tile(`#/playlist/${x.id}`, coverImg(artKey('playlist', x.id, x.art) || x.cover_id), x.name) : tile(`#/imported/${x.id}`, coverImg(artKey('import', x.id, x.art) || (x.cover ? 'impc:' + x.id : x.cover_id)), x.name)))
  ].slice(0, 8);
  // counts under the title, each one jumps to its list
  const stat = (tab, label) => `<a class="libstat" href="#/library?tab=${tab}">${label}</a>`;
  const stats = [
    n && stat('tracks', songCount(n)),
    pls.length && stat('playlists', t('nPlaylists', { n: pls.length })),
    albums.length && stat('albums', t('nAlbums', { n: albums.length })),
    artists.length + fol.length && stat('artists', t('nArtists', { n: new Set([...artists.map((a) => a.name.toLowerCase()), ...fol.map((f) => String(f.name || '').toLowerCase())]).size })),
    subs.length && stat('podcasts', t('nPodcasts', { n: subs.length }))
  ].filter(Boolean);
  let html = stats.length ? `<div class="libstats">${stats.join('')}</div>` : '';
  html += `<div class="quick libquick">${tiles.join('')}</div>`;
  if (n) html += `<section class="sec libsongs"><div class="sec-head"><h2>${t('recentlyAdded')}</h2><button class="playround sm" data-playlibnew title="${t('playAll')}">${icon('play')}</button>${showAllLink('tracks', '&sort=added')}</div>${trackList(songs.items.slice(0, 5))}</section>`;
  if (tops.length || pls.length) html += section(t('playlists'), `<div class="cards srow">${[...tops.map(topCard), ...pls.slice(0, 16).map(([, x, card]) => card(x))].join('')}</div>`, showAllLink('playlists'));
  if (cont.length) html += section(t('podContinue'), episodeList(cont.slice(0, 3), { showName: true }), showAllLink('podcasts'));
  if (subs.length) html += section(t('podcasts'), plainAlbumCards(subs.slice(0, 16).map(podCard), true), showAllLink('podcasts'));
  if (albums.length) {
    const newest = albums.slice().sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 16);
    html += section(t('albums'), albumCards(newest).replace('class="cards"', 'class="cards srow"'), showAllLink('albums'));
  }
  // artists you follow first, then the ones in the library, never twice
  const seenA = new Set();
  const arts = [
    ...fol.map(followCard),
    ...artists.slice().sort((a, b) => (b.tracks || 0) - (a.tracks || 0)).map((a) => ({ name: a.name, cover: a.cover_id, href: `#/artist?name=${encodeURIComponent(a.name)}`, sub: t('artist') }))
  ].filter((a) => {
    const k = String(a.name || '').toLowerCase();
    if (!k || seenA.has(k)) return false;
    seenA.add(k);
    return true;
  });
  if (arts.length) html += section(t('artists'), artistCards(arts.slice(0, 16), true), showAllLink('artists'));
  if (open.length) html += section(t('imported'), `<div class="cards srow">${open.slice(0, 16).map(importCard).join('')}</div>`, showAllLink('imported'));
  if (!n && !extLikes.size && !pls.length && !albums.length && !arts.length && !subs.length && !open.length && !tops.length)
    html += `<div class="emptystate">${icon('library', 'big')}<p>${t('libOverviewEmpty')}</p><div class="stack"><a class="btn primary" href="#/search">${icon('search')}${t('search')}</a><a class="btn" href="#/add">${icon('download')}${t('importAdd')}</a><a class="btn" href="#/podcasts">${icon('mic')}${t('podBrowse')}</a></div></div>`;
  return html;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-playlibnew]');
  // plays the song list of its own section, so button and list always come from the same render
  const list = b && state.lists?.[b.closest('.libsongs')?.querySelector('[data-list]')?.dataset.list];
  if (list?.length) player.playList(list, 0);
});
views.library = async (params) => {
  const tab = LIB_TABS.includes(params.get('tab')) ? params.get('tab') : 'overview';
  let body = '';
  if (tab === 'overview') {
    body = await libOverview();
  } else if (tab === 'tracks') {
    const SORTS = { artist: t('artist'), title: t('sortTitle'), album: t('album'), added: t('added') };
    // only known sort keys reach the request and the markup
    const sort = Object.hasOwn(SORTS, params.get('sort') || '') ? params.get('sort') : 'artist';
    const r = await get(`/api/tracks?limit=1000&sort=${encodeURIComponent(sort)}`);
    state.libTracks = r.items;
    // one quiet row like Spotify: sort on the left, count, shuffle and a round play button on the right
    body = `<div class="libbar"><button class="sortbtn" data-libsort="${sort}">${icon('sort')}<span>${SORTS[sort] || SORTS.artist}</span></button><span class="muted small">${songCount(r.total)}</span><span class="grow"></span><button class="icon-btn lg" data-shufflelib title="${t('shuffle')}">${icon('shuffle')}</button><button class="playround" data-playlib title="${t('playAll')}">${icon('play')}</button></div>
      ${trackList(r.items)}`;
  } else if (tab === 'albums') {
    state.cache.albums = await get('/api/albums');
    body = albumCards(state.cache.albums).replace('class="cards"', 'class="cards libgrid"');
  } else if (tab === 'artists') {
    state.cache.artists = await get('/api/artists');
    const fol = await loadFollows(true);
    body = `${fol.length ? section(t('following'), artistCards(fol.map(followCard)).replace('class="cards"', 'class="cards libgrid"')) + (state.cache.artists.length ? `<div class="sec-head"><h2>${t('inLibrary')}</h2></div>` : '') : state.cache.artists.length ? '' : `<p class="muted empty">${t('followNone')}</p>`}<div class="cards libgrid">${state.cache.artists
      .map(
        (a) => `<a class="card artist" href="#/artist?name=${encodeURIComponent(a.name)}">${coverImg(a.cover_id, 'lg round')}<div class="c-title">${esc(a.name)}</div><div class="c-sub">${songCount(a.tracks)}</div></a>`
      )
      .join('')}</div>`;
  } else if (tab === 'podcasts') {
    body = await libPodcasts();
  } else if (tab === 'imported') {
    const list = (await get('/api/imports')).filter((im) => !im.kept);
    body = `<div class="libbar"><a class="sortbtn" href="#/add">${icon('download')}<span>${t('importAdd')}</span></a></div>
      ${list.length ? `<div class="cards libgrid">${list.map(importCard).join('')}</div>` : `<p class="muted empty">${t('importNone')}</p>`}`;
  } else {
    const [lists, imps] = await Promise.all([get('/api/playlists'), get('/api/imports').catch(() => [])]);
    const kept = imps.filter((im) => im.kept);
    for (const im of kept) if (im.cover && !im.art) extCovers.set('impc:' + im.id, im.cover);
    body = `<div class="cards libgrid" data-sortpl><a class="card" href="#/likes"><div class="cover lg liked">${icon('heartFill')}</div><div class="c-title">${t('likes')}</div></a>${(await loadTopSongs()).map(topCard).join('')}
      ${byPlOrder([
        ...lists.map((p) => ['playlist:' + p.id, plCard(p)]),
        ...kept.map((im) => ['import:' + im.id, keptCard(im)])
      ], (x) => x[0]).map((x) => x[1]).join('')}</div>
      ${lists.length + kept.length > 1 ? `<p class="muted small sorthint">${t('dragToSort')}</p>` : ''}`;
  }
  // the Imported tab only while something is still being imported, the rest lives under Playlists
  const openImports = await get('/api/imports').then((l) => l.filter((im) => !im.kept).length).catch(() => 0);
  const tabs = LIB_TABS.filter((x) => x !== 'imported' || x === tab || openImports);
  return `${pageHead(t('yourLibrary'), `<button class="icon-btn" data-newpl title="${t('plusTitle')}" aria-haspopup="menu">${icon('plus')}</button>`)}<div class="tabs">${tabs.map((x) => `<a class="tab ${x === tab ? 'on' : ''}" href="#/library?tab=${x}">${t(x)}</a>`).join('')}</div>${body}`;
};
document.addEventListener('change', (e) => {
  if (e.target.id === 'sort') go(`#/library?tab=tracks&sort=${e.target.value}`);
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-libsort]');
  if (!b) return;
  const SORTS = { artist: t('artist'), title: t('sortTitle'), album: t('album'), added: t('added') };
  menu(b, Object.entries(SORTS).map(([k, label]) => ({ label: (k === b.dataset.libsort ? '✓ ' : '') + label, icon: 'sort', run: () => go(`#/library?tab=tracks&sort=${k}`) })));
});
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-playlib]') && state.libTracks) player.playList(state.libTracks, 0);
  if (e.target.closest('[data-shufflelib]') && state.libTracks) player.playList(state.libTracks, 0, { shuffle: true });
  const np = e.target.closest('[data-newpl]');
  if (np) plusMenu(np);
});

function detailHeader({ coverId, kind, title, sub, round = false, actions = '', edit = '', badge = '' }) {
  const cover = coverImg(coverId, 'xl' + (round ? ' round' : ''));
  return `<button class="mback" data-back title="${t('back')}">${icon('back')}</button><div class="detail-head" ${coverId ? `data-tint="${esc(coverUrl(coverId))}"` : ''}>${edit ? `<button class="dh-cover" data-edit="${edit}" title="${t('editDetails')}">${cover}<span class="dh-over">${icon('edit')}${t('choosePhoto')}</span></button>` : cover}<div class="dh-text"><div class="muted kind">${esc(kind)}</div><h1${edit ? ` class="editable" data-edit="${edit}" title="${t('editDetails')}"` : ''}>${badge}${esc(title)}</h1><div class="muted">${sub}</div>
    <div class="toolbar">${actions}</div></div></div>`;
}

/** "Make available offline" for any list in the phone and computer apps. */
function offBtn(key, list, name) {
  return offline.ok() && !offlineMode ? `<button class="icon-btn lg offbtn" data-offpl="${esc(key)}" data-offlist="${esc(list)}" data-offname="${esc(name)}" title="${t('offDownload')}">${icon('download')}<span class="sr"></span></button>` : '';
}
function listActions(key) {
  return `<button class="btn primary" data-playkey="${key}">${icon('play')}${t('playAll')}</button><button class="btn" data-shufflekey="${key}">${icon('shuffle')}${t('shuffle')}</button>`;
}
document.addEventListener('click', (e) => {
  const p = e.target.closest('[data-playkey]');
  const s = e.target.closest('[data-shufflekey]');
  const key = p?.dataset.playkey || s?.dataset.shufflekey;
  if (!key) return;
  // the list that is already playing: the big play button pauses and goes on, like Spotify
  if (p && sourcePlaying(location.hash + '|' + key)) return player.toggle();
  const list = state.detail?.[key];
  if (list?.length) {
    player.playList(list, 0, { shuffle: !!s || player.shuffled });
    markSource(location.hash + '|' + key);
  }
});
// which list the queue was started from, so its play button can show pause and pause it
let playSrc = { key: '', queue: null };
const markSource = (key) => {
  // the name of the page it was started on, for the head of the panel on the right in Green
  playSrc = { key, queue: player.queue, name: key === 'mix' ? t('mixForYou') : document.querySelector('#view .detail-head h1')?.textContent || '' };
  paintPlayButtons();
};
const sourceActive = (key) => playSrc.key === key && player.queue === playSrc.queue && !!player.current;
const sourcePlaying = (key) => sourceActive(key);
function paintPlayButtons() {
  document.querySelectorAll('[data-playkey]').forEach((b) => {
    const on = sourceActive(location.hash + '|' + b.dataset.playkey) && player.playing;
    if (b.dataset.on === String(on)) return;
    b.dataset.on = String(on);
    b.innerHTML = `${icon(on ? 'pause' : 'play')}${t(on ? 'pause' : 'playAll')}`;
  });
  document.querySelectorAll('[data-playmix]').forEach((b) => {
    const big = b.classList.contains('btn');
    if (!b.classList.contains('playcircle') && !big) return;
    const on = sourceActive('mix') && player.playing;
    if (b.dataset.on === String(on)) return;
    b.dataset.on = String(on);
    b.innerHTML = icon(on ? 'pause' : 'play') + (big ? t(on ? 'pause' : 'playAll') : '');
    b.title = t(on ? 'pause' : 'playAll');
  });
}

views.album = async (params) => {
  const r = await get(`/api/album?album=${encodeURIComponent(params.get('album') || '')}&artist=${encodeURIComponent(params.get('artist') || '')}`);
  state.detail = { album: r.tracks };
  const total = r.tracks.reduce((s, x) => s + x.duration, 0);
  const year = r.tracks.find((x) => x.year)?.year;
  return (
    detailHeader({
      coverId: r.tracks[0]?.id,
      kind: t('album'),
      title: r.album || t('unknownAlbum'),
      sub: gOn()
        ? `${gAvatar(r.tracks.find((x) => x.artist === r.artist)?.id)}<a href="#/artist?name=${encodeURIComponent(r.artist)}">${esc(r.artist)}</a>${year ? ' • ' + year : ''} • ${songCount(r.tracks.length)}, ${gDur(total)}`
        : `<a href="#/artist?name=${encodeURIComponent(r.artist)}">${esc(r.artist)}</a>${year ? ' · ' + year : ''} · ${songCount(r.tracks.length)} · ${fmtTime(total)}`,
      // Green: like the original, sharing sits in the "…" menu next to play and shuffle
      actions: listActions('album') + (curTheme() === 'green'
        ? `<button class="icon-btn" data-cmenu="${esc('album:' + (r.album || '') + '\u0001' + (r.artist || ''))}" title="${t('more')}" aria-label="${t('more')}">${icon('more')}</button>`
        : shareBtn('album', { album: r.album, artist: r.artist }, r.album))
    }) + trackList(r.tracks, { album: false, albumPage: true })
  );
};

views.artist = async (params) => {
  const name = params.get('name') || '';
  const r = await get(`/api/artist?name=${encodeURIComponent(name)}`);
  r.top = uniqSongs(r.top);
  r.tracks = uniqSongs(r.tracks);
  await loadFollows();
  state.detail = { artist: r.tracks };
  if (enabled('spotify')) showListeners('', name);
  const albums = [];
  const seen = new Set();
  for (const x of r.tracks) {
    if (!x.album || seen.has(x.album.toLowerCase())) continue;
    seen.add(x.album.toLowerCase());
    albums.push({ title: x.album, year: x.year || '', date: '', kind: 'album', cover: x.id, href: albumHref(x.album, x.album_artist || x.artist) });
  }
  albums.sort((a, b) => (b.year || 0) - (a.year || 0));
  return artistPage({
    base: `#/artist?name=${encodeURIComponent(name)}`,
    name: r.name,
    header: detailHeader({
      coverId: r.tracks[0]?.id,
      round: true,
      kind: t('artist'),
      title: r.name,
      sub: `${songCount(r.tracks.length)}<span class="dh-lst"> · <span data-listeners></span></span>`,
      actions: listActions('artist') + `<button class="btn" data-radioartist>${icon('radio')}${t('startRadio')}</button>` + followBtn('local', r.name, r.name, r.tracks[0]?.id || '')
    }),
    tracks: r.top,
    releases: albums,
    tail: section(t('tracks'), trackList(r.tracks))
  }, params);
};
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-radioartist]') && state.detail?.artist?.length) {
    const list = state.detail.artist;
    startRadio(list[Math.floor(Math.random() * list.length)]);
  }
});

// ---------- recently played: everything heard lately, own files and other platforms, like Spotify's Recents ----------
views.recent = async () => {
  const own = await get('/api/history?limit=500').catch(() => []);
  const seen = new Set();
  const tracks = [...(Array.isArray(own) ? own : []).filter((x) => recentShown(x.track, Number(x.ts) || 0)).map((x) => ({ at: Number(x.ts) || 0, tr: x.track })), ...extHistory().map((x) => ({ at: Number(x.at) || 0, tr: histTrack(x) }))]
    .sort((a, b) => b.at - a.at)
    .filter((x) => x.tr && x.tr.id != null && !seen.has(String(x.tr.id)) && seen.add(String(x.tr.id)))
    .slice(0, 300)
    .map((x) => x.tr);
  return pageHead(t('recent')) + (tracks.length ? trackList(tracks) : `<div class="emptystate">${icon('note', 'big')}<p>${t('recentEmpty')}</p></div>`);
};

views.likes = async () => {
  const [local] = await Promise.all([get('/api/likes'), loadExtLikes()]);
  const tracks = [...[...extLikes.values()].map((x) => ({ ...histTrack(x), added: x.liked_at })), ...local];
  state.detail = { likes: tracks };
  return (
    detailHeader({ coverId: likesArtKey(), kind: t('playlist'), title: settings.likesName || t('likes'), edit: `likes:${conn.user?.id || 0}`, sub: (settings.likesDesc ? `<span class="dh-desc">${esc(settings.likesDesc)}</span>` : '') + songCount(tracks.length), actions: listActions('likes') + offBtn('likes', 'likes', t('likes')) }).replace(
      `<div class="cover xl ph">${icon('note')}</div>`,
      `<div class="cover xl liked">${icon('heartFill')}</div>`
    ) + trackList(tracks, { playlist: true, likes: true })
  );
};

// sort of the open playlist (desktop Green, like the original): custom order or by a column, kept for the session
var plSort = 'custom'; // var: gSync may run before this line during start
var plOpenId = null;
const PL_SORTS = ['custom', 'title', 'artist', 'album', 'added', 'duration'];
const plSortLabel = (k) => (k === 'custom' ? t('plCustom') : k === 'title' ? t('sortTitle') : k === 'duration' ? t('col_duration') : t(k));
function plSorted(tracks) {
  if (plSort === 'custom') return tracks;
  const by = {
    title: (x) => String(x.title || '').toLowerCase(),
    artist: (x) => String(x.artist || '').toLowerCase(),
    album: (x) => String(x.album || '').toLowerCase(),
    added: (x) => -(x.added || 0),
    duration: (x) => x.duration || 0
  }[plSort];
  return tracks.slice().sort((a, b) => { const A = by(a), B = by(b); return A < B ? -1 : A > B ? 1 : 0; });
}
views.playlist = async (params, id) => {
  const pl = await get(`/api/playlists/${id}`);
  if (!gOn()) plSort = 'custom';
  plOpenId = id;
  const shown = plSorted(pl.tracks);
  // the stored place of each shown song (sorting changes only what is shown): "Remove from this playlist" needs it
  const at = new Map();
  pl.tracks.forEach((x, i) => at.set(x, i));
  const plPos = shown.map((x) => at.get(x));
  const custom = plSort === 'custom';
  state.detail = { pl: shown };
  const who = pl.mine === false ? `${esc(t('sharedBy', { name: ownerName(pl.owner) }))} · ` : '';
  const edit = pl.canEdit !== false;
  // people in the playlist: contributors can change it, listeners only listen. The owner switches roles on a tap.
  const members = pl.members?.length
    ? `<div class="pl-members">${icon('user')}<span>${esc(t('members'))}:</span>${pl.members.map((m) => `<span class="pill ${m.role === 'listen' ? 'listen' : ''}">${pl.mine !== false ? `<button class="role" data-memberrole="${pl.id}:${m.id}:${m.role || 'edit'}" title="${t('changeRole')}">` : '<span class="role">'}${icon(m.role === 'listen' ? 'headphones' : 'edit')}${esc(m.name)}<span class="rl">${t(m.role === 'listen' ? 'roleListen' : 'roleEdit')}</span>${pl.mine !== false ? '</button>' : '</span>'}${pl.mine !== false ? `<button class="x" data-rmmember="${pl.id}:${m.id}" title="${t('remove')}">×</button>` : ''}</span>`).join('')}</div>`
    : '';
  const readOnly = edit ? '' : `<p class="muted small pl-ro">${icon('headphones')}${esc(t('listenOnlyHint', { name: ownerName(pl.owner) }))}</p>`;
  return (
    detailHeader({
      coverId: artKey('playlist', pl.id, pl.art) || pl.tracks[0]?.id,
      kind: t('playlist'),
      title: pl.name,
      sub: gOn()
        ? `${pl.description ? `<span class="pl-desc">${esc(pl.description)}</span>` : ''}${gAvatar(null, ownerName(pl.owner))}<b>${esc(ownerName(pl.owner) || '')}</b> • ${songCount(pl.tracks.length)}${pl.tracks.length ? ', ' + gDur(pl.tracks.reduce((s, x) => s + x.duration, 0)) : ''}`
        : `${pl.description ? `<span class="pl-desc">${esc(pl.description)}</span>` : ''}${who}${songCount(pl.tracks.length)} · ${fmtTime(pl.tracks.reduce((s, x) => s + x.duration, 0))}`,
      edit: pl.mine !== false ? `playlist:${pl.id}` : '',
      // like Spotify: one big play button, the rest as quiet icons
      actions: `<button class="btn primary" data-playkey="pl">${icon('play')}${t('playAll')}</button>` +
        `<button class="icon-btn lg" data-shufflekey="pl" title="${t('shuffle')}">${icon('shuffle')}</button>` +
        (edit ? `<button class="icon-btn lg" data-pladd="${pl.id}" title="${t('addSongs')}">${icon('plus')}</button>` : '') +
        offBtn('pl' + pl.id, 'pl', pl.name) +
        `<button class="icon-btn lg" data-plshare="${pl.id}" title="${t('share')}">${icon(gOn() ? 'userPlus' : 'share')}</button>` +
        (pl.mine !== false ? `<button class="icon-btn lg" data-edit="playlist:${pl.id}" title="${t('editDetails')}">${icon('edit')}</button>` : '') +
        `<button class="icon-btn lg" data-cmenu="playlist:${pl.id}" title="…">${icon('more')}</button>` +
        // desktop Green: Add and Name and details as chips under the toolbar, like the original
        // desktop Green: search in the playlist and the sort on the right, like the original
        (gOn() && pl.tracks.length ? `<div class="g-plfind"><label class="g-plsearch">${icon('search')}<input type="search" data-plfilter placeholder="${t('plSearch')}" aria-label="${t('plSearch')}"></label><button class="g-plsort" data-plsort title="${t('plSortBy')}">${esc(plSortLabel(plSort))}${icon('sort')}</button></div>` : '') +
        (gOn() && edit && pl.mine !== false ? `<div class="g-chips"><button class="chip" data-pladd="${pl.id}">${icon('plus')}${t('add')}</button><button class="chip" data-edit="playlist:${pl.id}">${icon('edit')}${t('editDetails')}</button></div>` : '')
    }) + members + readOnly + trackList(Object.assign(shown, { plPos }), { playlist: true, playlistId: edit ? pl.id : null, reorder: custom && pl.mine !== false }) + (gOn() ? `<p class="muted g-plnone" hidden>${t('plNoMatch')}</p>` : '')
  );
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-plsort]');
  if (!b) return;
  menu(b, PL_SORTS.map((k) => ({ label: plSortLabel(k), icon: k === plSort ? 'check' : undefined, run: async () => {
    // the search text stays and filters the newly sorted list again
    const q = $('[data-plfilter]')?.value || '';
    const hash = location.hash;
    plSort = k;
    await render();
    if (location.hash !== hash) return; // the user moved on while it rendered
    const inp = $('[data-plfilter]');
    if (inp && q) { inp.value = q; inp.dispatchEvent(new Event('input', { bubbles: true })); }
  } })));
});
// the search box hides the rows that do not match; the list itself (and play order) stays as it is
document.addEventListener('input', (e) => {
  const inp = e.target.closest('[data-plfilter]');
  if (!inp) return;
  const q = inp.value.trim().toLowerCase();
  const list = $('#view .tracks[data-list]');
  if (!list) return;
  let shown = 0;
  list.querySelectorAll('.row:not(.thead)').forEach((r) => {
    const hit = !q || r.textContent.toLowerCase().includes(q);
    r.hidden = !hit;
    if (hit) shown++;
  });
  const none = $('#view .g-plnone');
  if (none) none.hidden = shown > 0;
});
// ---------- playlist tools: add songs, drag to reorder (PC) and an edit mode (phone) ----------
document.addEventListener('click', async (e) => {
  const add = e.target.closest('[data-pladd]');
  if (add) return addSongsDialog(Number(add.dataset.pladd));
  const ed = e.target.closest('[data-pledit]');
  if (ed) return reorderDialog(ed.dataset.pledit);
});
/** Search and add songs right inside the playlist, like Spotify's "Let's find something for your playlist". */
function addSongsDialog(id) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal addsongs" data-pl="${Number(id) || 0}"><div class="modal-head"><h2>${t('addSongs')}</h2><button class="icon-btn" data-x>${icon('close')}</button></div>
    <div class="as-top"><div class="searchbar">${icon('search')}<input type="search" placeholder="${t('addSongsPh')}" autocomplete="off"></div><button class="btn" data-asup title="${t('addOwnMusicHint')}">${icon('upload')}${t('fromDevice')}</button></div><div class="as-list"><p class="muted small">${t('addSongsHint')}</p></div></div>`;
  document.body.appendChild(wrap);
  const input = wrap.querySelector('input');
  const box = wrap.querySelector('.as-list');
  let found = [];
  let seq = 0;
  let timer = 0;
  const close = () => {
    // a search still running must not touch the page behind the closed dialog
    seq++;
    clearTimeout(timer);
    srDone('searching');
    wrap.remove();
    render();
  };
  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap || e.target.closest('[data-x]')) return close();
    if (e.target.closest('[data-asup]')) return pickUpload({ playlistId: id });
    const b = e.target.closest('[data-asadd]');
    if (!b || b.disabled) return;
    const tr = found[Number(b.dataset.asadd)];
    b.disabled = true;
    try {
      await post(`/api/playlists/${id}/tracks`, { trackIds: [tr.id] });
      b.innerHTML = icon('check');
      b.classList.add('on');
    } catch (err) {
      b.disabled = false;
      toast(errorText(err));
    }
  });
  const search = async (q) => {
    const my = ++seq;
    if (!q.trim()) {
      srDone('searching');
      return (box.innerHTML = `<p class="muted small">${t('addSongsHint')}</p>`);
    }
    box.innerHTML = loaderHtml('searching', true);
    const [mine, cat] = await Promise.all([
      get('/api/tracks?limit=20&q=' + encodeURIComponent(q)).then((r) => r.items || []).catch(() => []),
      (spotify.connected() ? searchSpotifyAll(q).then((r) => (r?.tracks || []).map(extTrack)) : Promise.reject())
        .catch(() => get('/api/catalog/search?q=' + encodeURIComponent(q)).then((c) => (c.tracks || []).map(extTrack)))
        .catch(() => [])
    ]);
    if (my !== seq) return;
    srDone('searching');
    const seen = new Set();
    found = [...mine, ...cat].filter((x) => {
      const k = norm(`${artistName(x)} ${x.title}`);
      return !seen.has(k) && seen.add(k);
    }).slice(0, 30);
    box.innerHTML = found.length
      ? found.map((x, i) => `<div class="as-row">${coverImg(x.id, 'sm')}<div class="main"><div class="title">${esc(x.title)}</div><div class="sub">${esc(artistName(x))}</div></div><button class="btn sm" data-asadd="${i}">${t('add')}</button></div>`).join('')
      : `<p class="muted small">${t('noResults')}</p>`;
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => search(input.value), 300);
  });
  setTimeout(() => input.focus(), 50);
}
/** Phone: an edit list with handles to drag songs into a new order, like Spotify's "Edit playlist". */
async function reorderDialog(ref) {
  // own playlists and imported playlists (songs from Spotify & co.) both have an edit mode
  const [kind, sid] = String(ref).includes(':') ? String(ref).split(':') : ['playlist', ref];
  const id = Number(sid);
  let order, save, title = '', info, desc = '';
  if (kind === 'import') {
    const r = (info = await getImport(id));
    if (r.mine === false) return;
    title = r.name;
    desc = r.meta?.description || '';
    order = r.items.map((it) => {
      const cid = it.local ? it.local.id : 'ro:' + it.pos;
      if (!it.local && it.cover) extCovers.set(cid, it.cover);
      return { cid, title: it.local?.title || it.title, artist: it.local ? artistName(it.local) : it.artist, item: it };
    });
    // the songs are only sent when they were moved or removed: a name change keeps the stored list and its matches
    save = (name, description, songs) => put('/api/imports/' + id, { name, meta: { ...(r.meta || {}), description }, items: !songs ? [] : order.map(({ item: it }) => ({ source: it.source, ext_id: it.ext_id, title: it.title, artist: it.artist, album: it.album, duration: it.duration, cover: it.cover, url: it.url })) });
  } else {
    const pl = (info = await get(`/api/playlists/${id}`));
    if (pl.mine === false) return;
    title = pl.name;
    desc = pl.description || '';
    order = pl.tracks.map((x) => ({ cid: x.id, title: x.title, artist: artistName(x), id: x.id }));
    save = (name, description, songs) => put(`/api/playlists/${id}`, { name, description, ...(songs ? { trackIds: order.map((x) => x.id) } : {}) });
  }
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  let shown = order; // the order the rows on screen were drawn in
  let folding = 0; // rows still folding away: dragging waits for them
  const rows = () => (shown = order.slice()).map((x, i) => `<div class="ro-row" data-ri="${i}"><button class="icon-btn sm ro-rm" data-rorm="${i}" title="${t('remove')}">${icon('minusCircle')}</button>${coverImg(x.cid, 'sm')}<div class="main"><div class="title">${esc(x.title)}</div><div class="sub">${esc(x.artist || '')}</div></div><span class="ro-grip" data-grip="${i}">${icon('drag')}</span></div>`).join('');
  // like Spotify: picture, name and description on top (changed right here), the songs below with minus and handle
  const cover = $('.detail-head .cover')?.cloneNode(true);
  const start = order.slice();
  let blob = null, removeArt = false, preview = '', own = !!info.art;
  wrap.innerHTML = `<div class="modal reorder"><div class="modal-head"><button class="icon-btn" data-x title="${t('close')}">${icon('close')}</button><h2>${t('editPlaylist')}</h2><button class="btn primary sm" data-ok>${t('save')}</button></div><div class="ro-list"><div class="ro-head"><button type="button" class="ro-cover" data-rophoto aria-label="${t('changeImage')}"></button><button type="button" class="ro-change" data-rophoto>${t('changeImage')}</button><input class="ro-name" maxlength="80" value="${esc(title)}" aria-label="${t('playlistName')}" autocomplete="off" enterkeyhint="next"><textarea class="ro-desc" maxlength="300" rows="1" placeholder="${t('addDescription')}" aria-label="${t('description')}">${esc(desc)}</textarea></div>${rows()}</div></div>`;
  const coverEl = wrap.querySelector('.ro-cover');
  if (cover) coverEl.appendChild(cover);
  document.body.appendChild(wrap);
  const list = wrap.querySelector('.ro-list');
  const nameIn = wrap.querySelector('.ro-name'), descIn = wrap.querySelector('.ro-desc');
  const showArt = (src) => coverEl.replaceChildren(Object.assign(document.createElement('img'), { alt: '', src }));
  // the picture menu of "Edit details": choose a photo, make a cover, remove it
  const photoMenu = (anchor) =>
    menu(anchor, [
      { label: t(own ? 'changePhoto' : 'choosePhoto'), icon: 'image', run: async () => { const f = await pickImage(); const b = f && (await cropImage(f)); if (b) setArt(b); } },
      touchCam() && { label: t('takePhoto'), icon: 'camera', run: async () => { const f = await pickImage(true); const b = f && (await cropImage(f)); if (b) setArt(b); } },
      { label: t('makeCover'), icon: 'edit', run: async () => { const b = await makeCover(nameIn.value, coverChoices(info, kind)); if (b) setArt(b); } },
      own && {
        label: t('removePhoto'),
        icon: 'trash',
        run: () => {
          blob = null;
          removeArt = true;
          own = false;
          const std = kind === 'import' ? info.cover || coverUrl(info.items?.find((x) => x.local)?.local.id || '') || info.items?.find((x) => x.cover)?.cover || '' : coverUrl(info.tracks?.[0]?.id || info.cover_id || '');
          std ? showArt(std) : coverEl.replaceChildren(document.createRange().createContextualFragment(icon('note')));
        }
      }
    ]);
  const setArt = (b) => {
    blob = b;
    removeArt = false;
    own = true;
    if (preview) URL.revokeObjectURL(preview);
    showArt((preview = URL.createObjectURL(b)));
  };
  const moved = () => order.length !== start.length || order.some((x, i) => x !== start[i]);
  const dirty = () => blob || removeArt || nameIn.value.trim() !== title.trim() || descIn.value.trim() !== desc.trim() || moved();
  // the description grows with its lines
  const fit = () => ((descIn.style.height = 'auto'), (descIn.style.height = descIn.scrollHeight + 'px'));
  descIn.addEventListener('input', fit);
  requestAnimationFrame(fit);
  const close = () => (closeMenu(), wrap.remove(), preview && URL.revokeObjectURL(preview));
  nameIn.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), descIn.focus()));
  const redraw = () => {
    list.querySelectorAll('.ro-row').forEach((r) => r.remove());
    list.insertAdjacentHTML('beforeend', rows());
  };
  wrap.addEventListener('click', async (e) => {
    // like Spotify: leaving with changes asks first
    if (e.target.closest('[data-x]')) return (!dirty() || (await dialog({ title: t('discardQ'), ok: t('discard'), danger: true }))) && close();
    if (e.target.closest('[data-rophoto]')) return (e.stopPropagation(), photoMenu(coverEl));
    const rm = e.target.closest('[data-rorm]');
    if (rm) {
      // no removing while a row is dragged or still settling: the move uses the indices from its start
      if (list.classList.contains('sorting')) return;
      // the row folds away, the ones below slide up
      const row = rm.closest('.ro-row');
      if (row.classList.contains('gone')) return;
      row.classList.add('gone');
      // the song leaves the order at once (a quick save keeps it out), only the row waits for its animation
      const at = order.indexOf(shown[Number(rm.dataset.rorm)]);
      if (at >= 0) order.splice(at, 1);
      folding++;
      setTimeout(() => {
        folding--;
        if (!folding) redraw();
      }, 200);
      return;
    }
    const ok = e.target.closest('[data-ok]');
    if (ok) {
      const name = nameIn.value.trim();
      if (!name) return nameIn.focus();
      if (ok.disabled) return;
      ok.disabled = true;
      try {
        await save(name, descIn.value.trim(), moved());
        if (blob) {
          const r = await fetch(`${conn.server}/api/art/${kind}/${id}`, { method: 'PUT', headers: { Authorization: 'Bearer ' + conn.token, 'Content-Type': 'image/jpeg' }, body: blob });
          if (!r.ok) throw new Error('error');
        } else if (removeArt) await del(`/api/art/${kind}/${id}`).catch(() => {});
      } catch (err) {
        ok.disabled = false;
        // keep the dialog and the edits, so saving can be tried again
        return toast(errorText(err));
      }
      close();
      renderSidebarPlaylists();
      render();
    }
  });
  // drag by the handle: the row follows the finger, the others make room
  list.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('[data-grip]');
    if (!g || folding || list.classList.contains('sorting')) return;
    e.preventDefault();
    const row = g.closest('.ro-row');
    const from = Number(row.dataset.ri);
    const h = row.offsetHeight + 4;
    const y0 = e.clientY;
    const s0 = list.scrollTop;
    let to = from, lastY = e.clientY, raf = 0;
    row.classList.add('lifted');
    list.classList.add('sorting');
    g.setPointerCapture(e.pointerId);
    navigator.vibrate?.(8);
    const place = () => {
      const dy = lastY - y0 + (list.scrollTop - s0);
      row.style.transform = `translateY(${dy}px) scale(1.02)`;
      const nt = Math.max(0, Math.min(order.length - 1, from + Math.round(dy / h)));
      if (nt !== to) navigator.vibrate?.(4);
      to = nt;
      list.querySelectorAll('.ro-row').forEach((r) => {
        const i = Number(r.dataset.ri);
        if (r === row) return;
        const shift = from < to && i > from && i <= to ? -h : from > to && i < from && i >= to ? h : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    // near the top or bottom edge the list scrolls along by itself
    const edge = () => {
      const r = list.getBoundingClientRect();
      const v = lastY < r.top + 60 ? -(r.top + 60 - lastY) / 4 : lastY > r.bottom - 60 ? (lastY - (r.bottom - 60)) / 4 : 0;
      if (v) {
        list.scrollTop += v;
        place();
      }
      raf = requestAnimationFrame(edge);
    };
    raf = requestAnimationFrame(edge);
    const move = (ev) => {
      lastY = ev.clientY;
      place();
    };
    const up = () => {
      cancelAnimationFrame(raf);
      g.removeEventListener('pointermove', move);
      g.removeEventListener('pointerup', up);
      g.removeEventListener('pointercancel', up);
      // the row glides into its new place, then the list is drawn in the new order
      row.classList.remove('lifted');
      row.classList.add('settle');
      row.style.transform = `translateY(${(to - from) * h}px)`;
      setTimeout(() => {
        const [x] = order.splice(from, 1);
        order.splice(to, 0, x);
        list.classList.remove('sorting');
        redraw();
      }, 190);
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', up);
  });
}
// PC: drag a song in a playlist to a new place
let plDrag = null;
document.addEventListener('dragstart', (e) => {
  const row = e.target.closest?.('.tracks[data-reorder] .row');
  if (!row) return;
  plDrag = { list: row.parentElement, from: Number(row.dataset.i) };
  row.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', row.dataset.id);
});
document.addEventListener('dragover', (e) => {
  if (!plDrag) return;
  const row = e.target.closest?.('.row');
  if (!row || row.parentElement !== plDrag.list) return;
  e.preventDefault();
  const r = row.getBoundingClientRect();
  plDrag.list.querySelectorAll('.row').forEach((x) => x.classList.remove('drop-above', 'drop-below'));
  const below = e.clientY > r.top + r.height / 2;
  row.classList.add(below ? 'drop-below' : 'drop-above');
  plDrag.to = Number(row.dataset.i) + (below ? 1 : 0);
});
document.addEventListener('dragend', async () => {
  if (!plDrag) return;
  const { list, from, to } = plDrag;
  plDrag = null;
  list.querySelectorAll('.row').forEach((x) => x.classList.remove('drop-above', 'drop-below', 'dragging'));
  if (to == null || to === from || to === from + 1) return;
  const id = Number(list.dataset.playlist);
  const tracks = state.lists?.[list.dataset.list] || [];
  const ids = tracks.map((x) => x.id);
  const [x] = ids.splice(from, 1);
  ids.splice(to > from ? to - 1 : to, 0, x);
  await put(`/api/playlists/${id}`, { trackIds: ids }).catch((err) => toast(errorText(err)));
  render();
});
// download switch on a playlist: on = copy kept on this device, off = copy removed
let offTimer = 0;
async function paintOffline() {
  const b = $('[data-offpl]');
  if (!b) return;
  const sets = await offline.status();
  const set = sets.find((x) => x.key === b.dataset.offpl);
  const loading = set?.state === 'loading';
  b.classList.toggle('on', !!set && !loading && set.state === 'ready');
  b.classList.toggle('busy', loading);
  b.dataset.key = set?.key || '';
  b.dataset.state = set?.state || '';
  const label = loading ? t('offLoading', { n: set.done, total: set.total || '…' }) : set?.state === 'ready' ? t('offOn') : set ? t('offRetry') : t('offDownload');
  b.querySelector('span').textContent = label;
  b.title = label;
  // songs done plus how far the song coming in right now is, so the bar grows steadily from 0 to the end
  setP(b, loading && set.total ? Math.min(100, ((set.done + (set.part || 0)) / set.total) * 100).toFixed(2) + '%' : '0%');
  clearTimeout(offTimer);
  // a kept playlist follows changes on the server: copied again quietly when it is older than ten minutes
  if (set?.state === 'ready' && Date.now() - set.updated > 600000 && state.detail?.[b.dataset.offlist]?.length) {
    offline.add(set.key, b.dataset.offname, state.detail[b.dataset.offlist]);
    offTimer = setTimeout(paintOffline, 1200);
    return;
  }
  if (loading) offTimer = setTimeout(paintOffline, 700);
  else if (set && set.state !== 'ready' && b.dataset.was === 'loading') toast(t('offError'), 'err');
  b.dataset.was = set?.state || '';
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-offpl]');
  if (b) {
    if (b.dataset.state === 'loading') return;
    if (b.dataset.state === 'ready') {
      const ok = await dialog({ title: t('offRemoveQ'), text: t('offRemoveText'), ok: t('offRemove'), danger: true });
      if (!ok) return;
      await offline.remove(b.dataset.key);
    } else {
      const r = await offline.add(b.dataset.offpl, b.dataset.offname, state.detail?.[b.dataset.offlist] || []);
      if (!r) return toast(t('offError'), 'err');
    }
    return paintOffline();
  }
  if (e.target.closest('[data-goonline]')) return goOnline();
  if (e.target.closest('[data-offfolder]')) {
    const f = offFolderFn();
    let ok = false;
    try {
      ok = f ? f() !== false : false;
    } catch {}
    if (!ok) toast(t('offFolderFail'));
    return;
  }
  const rm = e.target.closest('[data-offrm]');
  if (rm) {
    await offline.remove(rm.dataset.offrm);
    return redrawOffline();
  }
});
// ---------- download to the server: the songs that only stream are stored on the server, then they count as local ----------
const srvDl = new Map();
async function serverDownload(id, total) {
  if (srvDl.has(id)) return;
  try {
    await post(`/api/imports/${id}/store`);
  } catch (err) {
    return toast(errorText(err));
  }
  watchServerDl(id, total);
}
async function watchServerDl(id, total, quiet) {
  if (srvDl.has(id)) return;
  let last = -1;
  srvDl.set(id, true);
  const stop = () => (srvDl.delete(id), importStatus(null));
  for (;;) {
    let s;
    try {
      s = await get(`/api/imports/${id}/store`);
    } catch {
      return stop();
    }
    if (s.state !== 'loading') {
      stop();
      if (!quiet || last >= 0) {
        if (s.state === 'ready' || s.state === 'error') {
          const got = (s.done || 0) - (s.failed || 0);
          toast(s.failed ? t('srvDlSome', { n: got, failed: s.failed }) : t('srvDlDone', { n: got }));
          if (location.hash.includes('/imported/' + id)) render();
        }
      }
      return;
    }
    const n = s.done || 0;
    const pct = s.total ? ((n + (s.part || 0)) / s.total) * 100 : 0;
    importStatus(t('srvDlLoading', { n, total: s.total || '…' }), pct);
    // the "X of Y local" line counts along
    if (n !== last) {
      last = n;
      const el = $(`[data-implocal="${id}"]`);
      if (el) {
        const r = await get('/api/imports/' + id).catch(() => null);
        if (r) el.textContent = t('importedOf', { local: r.items.filter((x) => x.local).length, total: r.items.length || total });
      }
    }
    await new Promise((r) => setTimeout(r, 700));
  }
}
/** The apps can show where the downloads lie: Explorer / the file manager on the computer, the Files app on Android. */
function offFolderFn() {
  if (window.MusikAndroid?.openOfflineFolder) return () => window.MusikAndroid.openOfflineFolder();
  if (window.musikDesktop?.openFolder) return () => window.musikDesktop.openFolder();
  return null;
}
async function offlineHtml() {
  const sets = await offline.status();
  const size = (n) => (n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB');
  const rows = sets.map((x) => `<div class="offrow">${icon(x.state === 'loading' ? 'refresh' : 'download')}<span><b>${esc(x.name || '…')}</b><small>${x.state === 'loading' ? t('offLoading', { n: x.done, total: x.total }) : x.state === 'ready' ? `${songCount(x.total)} · ${size(x.bytes)}` : t('offError')}</small></span><button class="btn sm" data-offrm="${esc(x.key)}">${t('offRemove')}</button></div>`).join('');
  return (
    setRow(t('offTitle'), offlineMode ? `<button class="btn primary" data-goonline>${t('goOnline')}</button>` : '', { hint: t('offHint'), keys: 'offline download herunterladen ohne internet' }) +
    setRow(t('offSaved'), '', { aside: offFolderFn() ? `<button class="off-folder" data-offfolder>${icon('folder')}<span>${t('offFolder')}</span></button>` : '', wide: true, hint: rows ? `<div class="offlist">${rows}</div>` : t('offNone'), keys: 'offline download' })
  );
}
async function redrawOffline() {
  const c = $('#set-offline');
  if (c) c.outerHTML = setCard('offline', 'download', t('offTitle'), await offlineHtml());
  if (c) filterSettings($('#setq')?.value || '');
}
// an invitation link lands here once the user is signed in
views.join = async (params, token) => {
  state.joined = true; // the invitation wins over the first-start assistant
  const j = await post(`/api/public/${encodeURIComponent(token)}/join`, {});
  toast(t(j.role === 'listen' ? 'joinedListen' : 'joinedPlaylist', { name: j.name }));
  renderSidebarPlaylists();
  setTimeout(() => go(`#/playlist/${j.id}`), 0);
  return '';
};
// share a playlist: a link to listen without signing in, or an invitation to add songs
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-plshare]');
  if (b) {
    const id = Number(b.dataset.plshare);
    const pl = await get(`/api/playlists/${id}`).catch(() => null);
    if (!pl) return;
    const items = [{ label: t('shareListen'), icon: 'share', run: () => shareThing('playlist', id, pl.name) }];
    if (pl.mine !== false) items.push('-', { label: t('shareCollab'), icon: 'edit', run: () => shareThing('collab', id, pl.name) }, { label: t('shareListener'), icon: 'headphones', run: () => shareThing('listener', id, pl.name) });
    return menu(b, items);
  }
  const rb = e.target.closest('[data-memberrole]');
  if (rb) {
    const [pid, uid, role] = rb.dataset.memberrole.split(':');
    const set = (r) => async () => {
      await put(`/api/playlists/${pid}/members/${uid}`, { role: r }).catch((err) => toast(errorText(err)));
      render();
    };
    return menu(rb, [
      { label: t('makeContributor') + (role !== 'listen' ? ' ✓' : ''), icon: 'edit', run: set('edit') },
      { label: t('makeListener') + (role === 'listen' ? ' ✓' : ''), icon: 'headphones', run: set('listen') }
    ]);
  }
  const rm = e.target.closest('[data-rmmember]');
  if (rm) {
    const [pid, uid] = rm.dataset.rmmember.split(':');
    await del(`/api/playlists/${pid}/members/${uid}`).catch(() => {});
    render();
  }
});
// ---------- sources (first start + settings) ----------
function sourcesBody() {
  const on = settings.sources || {};
  const cards = SOURCES.map(
    (s) => `<label class="srccard ${s === 'local' || on[s] ? 'on' : ''}"><input type="checkbox" data-src="${s}" ${s === 'local' || on[s] ? 'checked' : ''} ${s === 'local' ? 'disabled' : ''}>
      ${srcBadge(s)}<span class="srctext"><b>${t('src_' + s)}</b><span class="muted small">${t('srcd_' + s)}</span></span></label>`
  ).join('');
  const spOn = on.spotify, ytOn = on.youtube || on.ytmusic;
  const access = `
    <div class="access ${spOn ? '' : 'hide'}" data-for="spotify"><h3>Spotify</h3>
      <label class="field"><span>${t('spotifyClient')}</span><span class="secret"><input id="spclient" type="password" value="${esc(settings.spotifyClientId || '')}" autocomplete="off" spellcheck="false"><button type="button" class="icon-btn" data-eye title="${t('showHide')}">${icon('eye')}</button></span></label>
      <p class="muted small">${esc(t('spotifyClientHelp', { uri: spotify.redirectUri() }))}</p>
      <div class="stack">${spotify.connected() ? `<span class="pill ok">${icon('check')}${t('spotifyConnected')}</span><button type="button" class="btn" data-splogout>${t('spotifyDisconnect')}</button>` : `<button type="button" class="btn primary" data-splogin>${t('spotifyConnect')}</button>`}<button type="button" class="btn ghost" data-sptoken>${t('spotifyToken')}</button></div></div>
    <div class="access ${ytOn ? '' : 'hide'}" data-for="youtube"><h3>YouTube</h3>
      <label class="field"><span>${t('youtubeKey')}</span><span class="secret"><input id="ytkey" type="password" value="${esc(settings.youtubeKey || '')}" autocomplete="off" spellcheck="false"><button type="button" class="icon-btn" data-eye title="${t('showHide')}">${icon('eye')}</button></span></label>
      <p class="muted small">${t('youtubeKeyHelp')}</p></div>`;
  return `<div class="srcgrid">${cards}</div><div class="accesses">${access}</div>`;
}
function sourcesForm() {
  return `${pageHead(t('sources'))}
    <p class="muted lead">${t('sourcesHint')}</p>
    ${sourcesBody()}
    <div class="stack wizard-actions"><a class="btn primary" href="#/add">${icon('download')}${t('importAdd')}</a></div>`;
}
// ---------- first start: the setup tour, one topic per step; Settings > General runs it again ----------
// Steps with `when` only show where they apply. `where` (server, this device or download) gets its content with the install options.
const WIZ_STEPS = [
  { id: 'hello' },
  // only the apps can switch between a server and the one on the device
  { id: 'where', when: () => !!(window.musikDesktop || window.MusikAndroid) },
  { id: 'look' },
  { id: 'genres' },
  { id: 'artists' },
  { id: 'play' },
  { id: 'sound' },
  // desktop app only; the choice waits in prefs.discord until Streyn's Discord app is known
  { id: 'discord', when: () => typeof window.musikDesktop?.discord === 'function' },
  { id: 'done' }
];
// fixed when the tour starts, so the count does not jump while it runs
const wizSteps = () => (wiz.steps ||= WIZ_STEPS.filter((s) => !s.when || s.when()).map((s) => s.id));
// genres of the public catalog, so the picked ones give real artists right away
const GENRES = { pop: 132, rap: 116, rock: 152, alt: 85, dance: 113, electro: 106, rnb: 165, soul: 169, metal: 464, jazz: 129, classic: 98, latin: 197, reggae: 144, folk: 466, country: 84, blues: 153, film: 173, asia: 16, africa: 2, kids: 95 };
const WIZ_SEARCH_DEFAULT = 'ytmusic';
const ACCENTS = ['cover', 'blue', 'green', 'purple', 'orange', 'pink', 'red', 'teal'];
const wiz = { list: null, listFor: '', again: false, at: -1, dir: 1, steps: null, focus: false };
/** The step in the address: its name (#/welcome?s=look), an old step number still works. */
function wizIndex(params) {
  const ids = wizSteps();
  const s = params?.get('s') || '';
  const n = ids.indexOf(s);
  if (n >= 0) return n;
  return Math.max(0, Math.min(ids.length - 1, Number(s) || 0));
}
const wizHash = (id) => `#/welcome?s=${id}${wiz.again ? '&again=1' : ''}`;
function wizFrame(i, head, body, { next = true, skip = false } = {}) {
  const ids = wizSteps();
  // done steps can be opened again; in a tour started again every step can
  const rail = ids.map((id, n) => {
    const link = n !== i && (n < i || wiz.again);
    return `<li class="${n < i ? 'done' : n === i ? 'on' : ''}"${n === i ? ' aria-current="step"' : ''}>${link ? `<button type="button" data-wizgo="${id}">` : '<span>'}<em>${n < i ? icon('check') : n + 1}</em><span>${t('wzN_' + id)}</span>${link ? '</button>' : '</span>'}</li>`;
  }).join('');
  const bar = ids.map((_, n) => `<i class="${n < i ? 'done' : n === i ? 'on' : ''}"></i>`).join('');
  const out = wiz.again ? `<button type="button" class="wz-out" data-wizquit title="${t('close')}" aria-label="${t('close')}">${icon('close')}</button>` : ids[i] !== 'done' ? `<button type="button" class="wz-skipall" data-wizquit>${t('wzSkipAll')}</button>` : '';
  const prev = ids[i - 1];
  const nextId = ids[i + 1];
  return `<div class="wiz wz2 ${wiz.dir < 0 ? 'back' : ''}" data-wiz="${ids[i]}">
    <aside class="wz-rail"><div class="wz-brand"><span class="brandmark" aria-hidden="true"></span><span class="wordmark" role="img" aria-label="Streyn"></span>${wiz.again ? out : ''}</div><nav aria-label="${esc(t('wzSteps'))}"><ol>${rail}</ol></nav>${wiz.again ? '' : out}</aside>
    <div class="wz-main">
      <div class="wz-top"><div class="wz-bar">${bar}</div><span class="wz-count">${t('wizStep', { n: i + 1, total: ids.length })}</span>${out}</div>
      <div class="wz-body" role="region" aria-label="${esc(t('wzN_' + ids[i]))}"><header class="wz-head">${head}</header>${body}</div>
      <div class="wiz-nav">${prev ? `<button class="btn ghost" data-wizgo="${prev}">${icon('back')}${t('wizBack')}</button>` : '<span></span>'}
        <div class="stack">${skip && nextId ? `<button class="btn ghost" data-wizgo="${nextId}" data-wizskip>${t('wizSkipStep')}</button>` : ''}${next && nextId ? `<button class="btn primary" data-wizgo="${nextId}" data-wiznext${skip ? ' hidden' : ''}>${t('wizNext')}</button>` : ''}</div></div>
    </div>
  </div>`;
}
const wizHead = (title, text) => `<h1 tabindex="-1">${title}</h1>${text ? `<p class="lead">${text}</p>` : ''}`;
const wizCard = (rows) => `<div class="set-card wz-card">${rows}</div>`;
function wizArtistCards(list) {
  if (!list?.length) return `<p class="muted small">${t('wizArtistNone')}</p>`;
  return list
    .map((a) => {
      const id = 'dzartist:' + a.id;
      if (a.picture) extCovers.set(id, a.picture);
      const on = isFollowed('deezer', a.id);
      return `<button type="button" class="wiz-artist ${on ? 'on' : ''}" data-wart="${esc(String(a.id))}" data-wname="${esc(a.name)}" data-wpic="${esc(a.picture || '')}" aria-pressed="${on}">${coverImg(id, 'lg round')}<span class="wa-check">${icon('check')}</span><span class="c-title">${esc(a.name)}</span></button>`;
    })
    .join('');
}
async function wizArtists() {
  const picked = (settings.genres || []).filter((g) => GENRES[g]);
  const key = picked.join(',');
  if (!wiz.list || wiz.listFor !== key) {
    wiz.list = await get('/api/catalog/genre-artists?ids=' + picked.map((g) => GENRES[g]).join(',')).catch(() => []);
    wiz.listFor = key;
  }
  return wiz.list;
}
const wizSeg = (attr, opts, cur, label) => `<div class="seg wrap">${opts.map((o) => `<button type="button" data-${attr}="${o}" class="${cur === o ? 'on' : ''}">${label(o)}</button>`).join('')}</div>`;
/** What the Discord status looks like with the song that plays now (or an example). */
function wizDiscordPreview() {
  const tr = typeof player !== 'undefined' ? player?.current : null;
  const title = tr ? esc(tr.title) : t('wzDcSong');
  const artist = tr ? esc(artistName(tr)) : t('wzDcArtist');
  return `<span class="wz-dc" aria-hidden="true"><span class="wz-dc-k">${t('wzDcListening')}</span><span class="wz-dc-row"><span class="wz-dc-art"><span class="brandmark"></span></span><span class="wz-dc-txt"><b>${title}</b><span>${artist}</span><span class="wz-dc-bar"><i></i></span></span></span></span>`;
}
views.welcome = async (params) => {
  // the tour on screen goes on; coming from another page (or a rebuilt shell) starts it fresh
  const fresh = !document.querySelector('#view .wz2');
  wiz.again = params.get('again') === '1' && !!settings.setupDone;
  if (fresh) {
    wiz.steps = null;
    wiz.at = -1;
  }
  const ids = wizSteps();
  const i = wizIndex(params);
  wiz.dir = wiz.at < 0 || i >= wiz.at ? 1 : -1;
  wiz.at = i;
  const step = ids[i];
  const html = await wizStep(ids, i, step);
  // the new step's heading takes the focus, so keyboard and screen reader users start there
  const focus = wiz.focus;
  wiz.focus = false;
  return { html, apply: () => focus && setTimeout(() => $('.wz-head h1')?.focus({ preventScroll: true })) };
};
async function wizStep(ids, i, step) {
  if (step === 'hello') {
    return wizFrame(i, `<span class="brandmark wz-mark" aria-hidden="true"></span>${wizHead(t(wiz.again ? 'wzAgainTitle' : 'wizHello'), t(wiz.again ? 'wzAgainText' : 'wizHelloText'))}`,
      wizCard(
        setRow(t('wizLangAsk'), `<div class="seg">${['en', 'de'].map((l) => `<button type="button" data-wlang="${l}" class="${getLang() === l ? 'on' : ''}">${l === 'de' ? 'Deutsch' : 'English'}</button>`).join('')}</div>`) +
        setRow(t('wizNameAsk'), `<input id="wizname" class="textin" maxlength="40" value="${esc(conn.user?.name || '')}" autocomplete="nickname" aria-label="${esc(t('wizNameAsk'))}">`, { hint: t('wzNameHint'), wide: true })));
  }
  if (step === 'where') {
    const info = await api('GET', '/api/info', undefined, { token: null, timeout: 6000 }).catch(() => null);
    const now = info?.local ? 'local' : conn.user?.admin ? 'server' : 'app';
    const opt = (k, ic) => `<div class="wz-opt wz-way ${now === k ? 'on' : ''}"><span class="wz-opt-h">${icon(ic)}<b>${t('wzW_' + k)}</b>${k === 'server' ? `<span class="defbadge">${t('wzWRec')}</span>` : ''}${now === k ? `<span class="wz-now">${t('wzWNow')}</span>` : ''}</span><span class="muted small">${t('wzWd_' + k)}</span></div>`;
    return wizFrame(i, wizHead(t('wzWhereTitle'), t('wzWhereText')),
      `<div class="wz-opts wz-ways">${opt('server', 'speaker')}${opt('local', 'computer')}${opt('app', 'devices')}</div>
      <div class="wz-where-now"><span class="muted small">${info?.local ? t('onDevice') : esc(conn.server)}</span><button type="button" class="btn" data-chserver>${t('changeServer')}</button></div>
      <p class="muted small wz-later">${t('wzWhereLater')}</p>`);
  }
  if (step === 'look') {
    return wizFrame(i, wizHead(t('wizLookTitle'), t('wizLookText')),
      wizCard(
        setRow(t('themeAsk'), themePicker(), { hint: t('themeHint'), wide: true }) +
        `<div class="std-only" ${roundTheme() ? '' : 'hidden'}>${setRow(t('round'), prng('round', 0, 2, 0.05, 1, pct), { hint: t('roundHint') })}</div>` +
        setRow(t('mode'), `<div class="seg">${['dark', 'light'].map((m) => `<button type="button" data-mode-pick="${m}" class="${(prefs.mode === 'light' ? 'light' : 'dark') === m ? 'on' : ''}">${icon(m === 'light' ? 'sun' : 'moon')}${t('mode_' + m)}</button>`).join('')}</div>`) +
        setRow(t('oled'), sw('oledsw', !!prefs.oled, t('oled')), { hint: t('oledHint'), cls: 'oledrow' }) +
        setRow(t('wizAccentAsk'), accentPicker(ACCENTS), { hint: t('accentHint'), wide: true }) +
        setRow(t('dynColor'), sw('dyncolor', prefs.dynamic, t('dynColor')), { hint: t('wizDynAsk') })));
  }
  if (step === 'genres') {
    const on = new Set(settings.genres || []);
    return wizFrame(i, wizHead(t('wizGenreTitle'), t('wizGenreText')),
      `<div class="wiz-genres">${Object.keys(GENRES).map((g) => `<button type="button" class="chip ${on.has(g) ? 'on' : ''}" data-wgenre="${g}" aria-pressed="${on.has(g)}">${t('g_' + g)}</button>`).join('')}</div>`, { skip: !on.size });
  }
  if (step === 'artists') {
    await loadFollows(true);
    const list = await wizArtists();
    const n = (follows || []).filter((f) => f.kind === 'deezer').length;
    return wizFrame(i, wizHead(t('wizArtistTitle'), t('wizArtistText')),
      `<div class="searchbar wiz-search">${icon('search')}<input id="wizq" type="search" placeholder="${t('wizArtistSearch')}" autocomplete="off" aria-label="${esc(t('wizArtistSearch'))}"></div>
      <p class="muted small wiz-count" aria-live="polite">${t('wizArtistPicked', { n })}</p>
      <div class="wiz-artists" id="wizartists">${wizArtistCards(list)}</div>`, { skip: !n });
  }
  if (step === 'play') {
    // YouTube Music is the suggested search; it is picked unless the user already chose something.
    // Kept on this device only: a failed settings load must never overwrite a choice saved on the server.
    if (!SMODES.includes(prefs.searchIn)) {
      prefs.searchIn = WIZ_SEARCH_DEFAULT;
      savePrefs();
    }
    return wizFrame(i, wizHead(t('wizHowTitle'), t('wizHowText')),
      wizCard(
        setRow(t('autoplayShort'), sw('autoplay', prefs.autoplay, t('autoplayShort')), { hint: t('wizAutoplayAsk') }) +
        setRow(t('wizSearchAsk'), `<div class="seg wrap">${SMODES.map((m) => `<button type="button" data-smode="${m}" class="${searchMode() === m ? 'on' : ''}">${t('smode_' + m)}${m === WIZ_SEARCH_DEFAULT ? `<span class="defbadge">${t('defaultBadge')}</span>` : ''}</button>`).join('')}</div>`, { hint: t('searchInHint'), wide: true }) +
        setRow(t('crossfade'), prng('crossfade', 0, 12, 1, 0, PREF_FMT.crossfade), { hint: t('crossfadeHint') }) +
        setRow(t('normalize'), psw('normalize', false), { hint: t('normalizeHint') })));
  }
  if (step === 'sound') {
    const eq = prefs.eq?.on ? prefs.eq.preset : 'flat';
    return wizFrame(i, gPure() ? wizHead(t('equalizer'), t('wzSoundTextG')) : wizHead(t('wzSoundTitle'), t('wzSoundText')),
      wizCard(
        setRow(t('wizEqAsk'), wizSeg('weq', ['flat', 'bass', 'treble', 'vocal', 'night'], eq, (k) => t('eq_' + k)), { hint: t('eqHint'), wide: true }) +
        setRow(t('wizVizAsk'), wizSeg('wviz', VIZ_MODES, prefs.viz || 'off', (m) => t('viz_' + m)), { wide: true, cls: 'gx' }) +
        setRow(t('wizMiniVizAsk'), wizSeg('wminiviz', MINI_MODES, miniVizMode(prefs.miniViz || 'off'), (m) => t('mviz_' + m)), { hint: t('miniVizHint'), wide: true, cls: 'gx' }) +
        setRow(t('chill'), psw('chill', false), { hint: t('chillHint'), cls: 'gx' })));
  }
  if (step === 'discord') {
    const on = !!prefs.discord;
    return wizFrame(i, wizHead(t('wzDcTitle'), t('wzDcText')),
      `<div class="wz-opts" role="radiogroup" aria-label="${esc(t('wzDcTitle'))}">
        <button type="button" class="wz-opt ${on ? 'on' : ''}" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" data-wdiscord="1"><span class="wz-opt-h">${icon('discord')}<b>${t('wzDcOn')}</b></span><span class="muted small">${t('wzDcOnHint')}</span>${wizDiscordPreview()}</button>
        <button type="button" class="wz-opt ${on ? '' : 'on'}" role="radio" aria-checked="${!on}" tabindex="${on ? -1 : 0}" data-wdiscord="0"><span class="wz-opt-h">${icon('eyeoff')}<b>${t('wzDcOff')}</b></span><span class="muted small">${t('wzDcOffHint')}</span><span class="wz-dc off" aria-hidden="true"><span class="wz-dc-k">${t('wzDcProfile')}</span><span class="wz-dc-row"><span class="wz-dc-art">${icon('user')}</span><span class="wz-dc-txt"><b>${esc(conn.user?.name || '')}</b><span>${t('wzDcNothing')}</span></span></span></span></button>
      </div><p class="muted small wz-later">${t('wzDcLater')}</p>`);
  }
  // done: what was chosen, then where to start
  await loadFollows(true).catch(() => {});
  const theme = t('theme_' + curTheme());
  const nGenres = (settings.genres || []).length;
  const nArtists = (follows || []).filter((f) => f.kind === 'deezer').length;
  const facts = [
    [t('wzN_look'), `${theme} · ${t('mode_' + (prefs.mode === 'light' ? 'light' : 'dark'))}`],
    [t('wzN_genres'), nGenres ? t('wzPicked', { n: nGenres }) : t('wzNone')],
    [t('wzN_artists'), nArtists ? t('wzPicked', { n: nArtists }) : t('wzNone')],
    [t('wizSearchAsk'), t('smode_' + searchMode())]
  ];
  if (ids.includes('discord')) facts.push(['Discord', prefs.discord ? t('wzOn') : t('off')]);
  const any = Object.entries(settings.sources || {}).some(([k, v]) => v && k !== 'local');
  const ends = wiz.again
    ? `<button class="wiz-end primary" data-wizend="settings">${icon('gear')}<span>${t('wzBackSettings')}</span></button>
       <button class="wiz-end" data-wizend="home">${icon('home')}<span>${t('home')}</span></button>`
    : `<button class="wiz-end primary" data-wizend="home">${icon('play')}<span>${t('wizStartListen')}</span></button>
       ${any ? `<button class="wiz-end" data-wizend="add">${icon('download')}<span>${t('wizStartImport')}</span></button>` : ''}
       <button class="wiz-end" data-wizend="search">${icon('search')}<span>${t('wizStartSearch')}</span></button>
       <button class="wiz-end" data-wizend="upload">${icon('upload')}<span>${t('wizStartUpload')}</span></button>`;
  return wizFrame(i, `<span class="wz-tick" aria-hidden="true">${icon('check')}</span>${wizHead(t(wiz.again ? 'wzSaved' : 'wizDoneTitle'), t(wiz.again ? 'wzSavedText' : 'wizDoneText'))}`,
    `<dl class="wz-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    <div class="wiz-ends">${ends}</div>
    <p class="muted small wz-later">${t('wzRunAgainHint')}</p>`, { next: false });
}
async function wizLeave(from) {
  // what was typed on a step is kept when it is left
  if (from === 'hello') {
    const name = $('#wizname')?.value.trim();
    if (name && conn.user && name !== conn.user.name) {
      await put('/api/me', { name }).catch(() => {});
      conn.user = await get('/api/me').catch(() => conn.user);
      saveConn();
      paintAvatars();
    }
  }
}
async function wizFinish(where) {
  await wizLeave(wizSteps()[wiz.at]);
  if (!settings.setupDone) {
    // skipping the tour still gets the suggested search
    if (!SMODES.includes(prefs.searchIn)) {
      prefs.searchIn = WIZ_SEARCH_DEFAULT;
      savePrefs();
    }
    await saveSettings({ setupDone: true }).catch(() => {});
  }
  const again = wiz.again;
  wiz.again = false;
  wiz.at = -1;
  wiz.steps = null;
  dropHome();
  if (where === 'settings' || (where === 'quit' && again)) {
    // the page change closes the settings, so they open once it has happened
    addEventListener('hashchange', () => setTimeout(() => openSettings('general')), { once: true });
    if (location.hash === '#/home') dispatchEvent(new HashChangeEvent('hashchange'));
    else location.hash = '#/home';
    return;
  }
  if (where === 'upload') {
    go('#/home');
    return pickUpload();
  }
  go('#/' + (where === 'quit' ? 'home' : where));
}
function wizNextAllowed(n) {
  // a step that offers skipping shows "Skip" while nothing is picked, "Next" once something is
  document.querySelectorAll('.wiz-nav [data-wizskip]').forEach((b) => b.toggleAttribute('hidden', n > 0));
  document.querySelectorAll('.wiz-nav [data-wiznext]').forEach((b) => b.toggleAttribute('hidden', n === 0 && !!$('.wiz-nav [data-wizskip]')));
}
document.addEventListener('click', async (e) => {
  const go_ = e.target.closest('[data-wizgo]');
  if (go_) {
    await wizLeave(wizSteps()[wiz.at]);
    wiz.focus = true;
    return go(wizHash(go_.dataset.wizgo));
  }
  if (e.target.closest('[data-wizquit]')) return wizFinish('quit');
  const wl = e.target.closest('[data-wlang]');
  if (wl) {
    const name = $('#wizname')?.value;
    rememberLang(wl.dataset.wlang);
    applyPrefs();
    buildShell();
    await render();
    if (name != null && $('#wizname')) $('#wizname').value = name;
    return;
  }
  const g = e.target.closest('[data-wgenre]');
  if (g) {
    const set = new Set(settings.genres || []);
    set.has(g.dataset.wgenre) ? set.delete(g.dataset.wgenre) : set.add(g.dataset.wgenre);
    g.classList.toggle('on', set.has(g.dataset.wgenre));
    g.setAttribute('aria-pressed', set.has(g.dataset.wgenre));
    saveSettings({ genres: [...set] }).catch(() => {});
    wizNextAllowed(set.size);
    return;
  }
  const a = e.target.closest('[data-wart]');
  if (a) {
    const on = !a.classList.contains('on');
    a.classList.toggle('on', on);
    a.setAttribute('aria-pressed', on);
    navigator.vibrate?.(6);
    const body = { kind: 'deezer', ref: a.dataset.wart, name: a.dataset.wname, cover: a.dataset.wpic };
    try {
      if (on) await put('/api/follows', body);
      else await del(`/api/follows?kind=deezer&ref=${encodeURIComponent(body.ref)}`);
      await loadFollows(true);
      dropHome();
    } catch {
      a.classList.toggle('on', !on);
      a.setAttribute('aria-pressed', !on);
    }
    const n = (follows || []).filter((f) => f.kind === 'deezer').length;
    const c = $('.wiz-count');
    if (c) c.textContent = t('wizArtistPicked', { n });
    wizNextAllowed(n);
    return;
  }
  const dc = e.target.closest('[data-wdiscord]');
  if (dc) {
    prefs.discord = dc.dataset.wdiscord === '1';
    savePrefs();
    prefChanged('discord');
    dc.parentElement.querySelectorAll('[data-wdiscord]').forEach((x) => {
      x.classList.toggle('on', x === dc);
      x.setAttribute('aria-checked', x === dc);
      x.tabIndex = x === dc ? 0 : -1;
    });
    return;
  }
  const mv = e.target.closest('[data-wminiviz]');
  if (mv) {
    prefs.miniViz = mv.dataset.wminiviz;
    savePrefs();
    miniVizSync();
    mv.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === mv));
    return;
  }
  const v = e.target.closest('[data-wviz]');
  if (v) {
    if (v.dataset.wviz !== 'off') prefs.vizLast = v.dataset.wviz;
    setViz(v.dataset.wviz);
    v.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === v));
    return;
  }
  const q = e.target.closest('[data-weq]');
  if (q) {
    const k = q.dataset.weq;
    eqChanged({ on: k !== 'flat', preset: k, gains: EQ_PRESETS[k].slice() });
    q.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === q));
    return;
  }
  const end = e.target.closest('[data-wizend]');
  if (end) wizFinish(end.dataset.wizend);
});
// the two Discord answers behave like radio buttons: arrows move the choice
document.addEventListener('keydown', (e) => {
  const cur = e.target.closest?.('[data-wdiscord]');
  if (!cur || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const other = [...cur.parentElement.querySelectorAll('[data-wdiscord]')].find((x) => x !== cur);
  other?.focus();
  other?.click();
});
// Enter moves on (not while typing a search or picking in a list), Escape leaves a tour that was started again
document.addEventListener('keydown', (e) => {
  if (state.route !== 'welcome' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'Escape' && wiz.again && !document.querySelector('.menu, .msheet-wrap, .modal-wrap, .profile-wrap, #fs.open, #settings.open')) {
    e.preventDefault();
    return wizFinish('quit');
  }
  if (e.key !== 'Enter' || e.isComposing) return;
  const el = e.target;
  if (el.closest?.('button, a, select, textarea') || (el.tagName === 'INPUT' && el.id !== 'wizname')) return;
  const next = $('.wiz-nav [data-wiznext]:not([hidden])') || $('.wiz-nav [data-wizskip]:not([hidden])');
  if (next) {
    e.preventDefault();
    next.click();
  }
});
// artist search on the "which artists" step
{
  let timer = 0, seq = 0;
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'wizq') return;
    clearTimeout(timer);
    const q = e.target.value.trim();
    timer = setTimeout(async () => {
      const my = ++seq;
      const list = q ? (await get('/api/catalog/search?q=' + encodeURIComponent(q)).catch(() => ({ artists: [] }))).artists : await wizArtists();
      if (my !== seq) return;
      const box = $('#wizartists');
      if (box) {
        box.innerHTML = wizArtistCards(list);
        tintAll(box);
      }
    }, 280);
  });
}
views.sources = async () => sourcesForm();
document.addEventListener('change', async (e) => {
  const c = e.target.closest('[data-src]');
  if (c) {
    const sources = { ...settings.sources, [c.dataset.src]: c.checked };
    c.closest('.srccard').classList.toggle('on', c.checked);
    await saveSettings({ sources }).catch(() => toast(t('error')));
    document.querySelector('.access[data-for="spotify"]')?.classList.toggle('hide', !sources.spotify);
    document.querySelector('.access[data-for="youtube"]')?.classList.toggle('hide', !(sources.youtube || sources.ytmusic));
  }
  if (e.target.id === 'spclient') saveSettings({ spotifyClientId: e.target.value.trim() }).catch(() => {});
  if (e.target.id === 'ytkey') saveSettings({ youtubeKey: e.target.value.trim() }).catch(() => {});
});
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-splogin]')) {
    const id = $('#spclient')?.value.trim();
    if (id && id !== settings.spotifyClientId) await saveSettings({ spotifyClientId: id }).catch(() => {});
    const btn = e.target.closest('[data-splogin]');
    btn.disabled = true;
    btn.textContent = t('spotifyWaiting');
    spotify
      .login()
      .then((ok) => {
        toast(ok ? t('spotifyConnected') : t('spotify_login'));
        render();
      })
      .catch((err) => {
        btn.disabled = false;
        btn.textContent = t('spotifyConnect');
        toast(errorText(err));
      });
  }
  if (e.target.closest('[data-splogout]')) {
    await spotify.logout();
    render();
  }
  if (e.target.closest('[data-sptoken]')) {
    const r = await dialog({ title: t('spotifyToken'), text: t('spotifyTokenHint'), fields: [{ name: 'token', label: 'Token' }], ok: t('save') });
    if (r?.token?.trim()) {
      spotify.setToken(r.token);
      render();
    }
  }
});

// ---------- import ----------
views.add = async (params) => {
  let mine = '';
  if (enabled('spotify') && spotify.connected()) {
    try {
      const pls = await spotify.myPlaylists();
      mine = section(
        t('importMine'),
        `<div class="cards libgrid"><button class="card" data-spimport="liked"><div class="cover lg ph accent">${icon('heartFill')}</div><div class="c-title">${t('importLiked')}</div><div class="c-sub">Spotify</div></button>${pls
          .map((p) => `<button class="card" data-spimport="${esc(p.id)}">${p.cover ? `<div class="cover lg"><img loading="lazy" alt="" src="${esc(p.cover)}"></div>` : coverImg(null, 'lg')}<div class="c-title">${esc(p.name)}</div><div class="c-sub">${songCount(p.total)}</div></button>`)
          .join('')}</div>`
      );
    } catch (err) {
      mine = `<p class="muted small">${esc(errorText(err))}</p>`;
    }
  }
  return `${pageHead(t('importTitle'))}
    <form class="importform" id="importform" autocomplete="off">
      <label class="field"><span>${t('importLink')}</span><input name="link" placeholder="${esc(t('importLinkPh'))}" value="${esc(params.get('link') || '')}" inputmode="url" autocapitalize="off" spellcheck="false"></label>
      <div class="stack"><button class="btn primary">${icon('download')}${t('importLoad')}</button>
      <label class="btn">${icon('upload')}${t('importFile')}<input type="file" id="importfile" accept=".csv,.tsv,.m3u,.m3u8,.txt" hidden></label></div>
    </form>
    <div id="importprev"></div>
    ${mine}
    <p class="muted small srcnote">${t('sourcesHint')} <a href="#/sources">${t('manageSources')}</a></p>`;
};
/** A small status pill that stays on screen while an import runs, also when you go elsewhere. */
function importStatus(text, pct) {
  let el = $('#impstatus');
  if (text == null) {
    el?.classList.remove('show');
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'impstatus';
    el.className = 'impstatus';
    el.innerHTML = '<span class="spin"></span><span class="txt"></span><span class="bar"><i></i></span>';
    document.body.appendChild(el);
  }
  el.querySelector('.txt').textContent = text;
  el.querySelector('.bar').hidden = pct == null;
  el.querySelector('.bar i').style.width = Math.max(3, Math.min(100, pct || 0)) + '%';
  el.classList.add('show');
}
let importSeq = 0;
async function previewImport(job) {
  const box = $('#importprev');
  if (!box) return;
  // only the import started last may show its progress and its preview (a slow link must not replace a file picked later)
  const my = ++importSeq;
  const mine = () => my === importSeq;
  state.pendingImport = null;
  const progress = (n, total) => {
    if (!mine()) return;
    const pct = total ? (n / total) * 100 : null;
    importStatus(t('importLoading', { n, total: total || '…' }), pct);
    const b = $('#importprev');
    if (b) b.innerHTML = `<div class="impprog"><b>${t('importLoading', { n, total: total || '…' })}</b><span class="bar"><i style="width:${Math.max(3, pct || 3)}%"></i></span></div>`;
  };
  box.innerHTML = `<div class="impprog"><b>${t('importing')}</b><span class="bar indet"><i></i></span></div>`;
  importStatus(t('importing'));
  try {
    const data = await job(progress);
    if (!mine()) return;
    if (!data.items?.length) throw new Error('empty_import');
    importStatus(null);
    state.pendingImport = data;
    const m = data.meta || {};
    const box2 = $('#importprev') || box;
    box2.innerHTML = `<div class="impprev">
      <div class="imphead">${data.cover ? `<div class="cover lg"><img alt="" src="${esc(data.cover)}"></div>` : ''}<div>
        <label class="field"><span>${t('playlistName')}</span><input id="impname" value="${esc(data.name || '')}"></label>
        ${m.description ? `<p class="muted small impdesc">${esc(m.description)}</p>` : ''}
        <p class="muted">${srcBadge(data.source)} ${ownerName(m.owner) ? esc(ownerName(m.owner)) + ' · ' : ''}${t('importFound', { n: data.items.length })}${m.duration ? ' · ' + fmtLong(m.duration) : ''}</p></div></div>
      <div class="stack"><button class="btn primary" data-impsave>${icon('check')}${t('importSave')}</button></div>
      <ol class="implist">${data.items.slice(0, 30).map((x) => `<li><b>${esc(x.title)}</b> <span class="muted">${esc(x.artist || '')}</span></li>`).join('')}${data.items.length > 30 ? '<li class="muted">…</li>' : ''}</ol></div>`;
  } catch (err) {
    if (!mine()) return;
    importStatus(null);
    const b = $('#importprev') || box;
    b.innerHTML = `<p class="err">${esc(errorText(err))}</p>`;
  }
}
/** Spotify's length of a record: "49 Min. 15 Sek." under an hour, "2 Std. 55 Min." above. */
function gDur(sec) {
  sec = Math.round(sec || 0);
  if (sec >= 3600) return fmtLong(sec);
  return sec % 60 ? t('minSec', { m: Math.floor(sec / 60), s: sec % 60 }) : t('minutes', { m: sec / 60 });
}
/** The small round picture before the name of the artist or owner in a Green page head. */
function gAvatar(coverId, name) {
  if (coverId) return `<span class="gav">${coverImg(coverId, 'xs round')}</span>`;
  if (name) return `<span class="gav gav-l">${esc(String(name).slice(0, 1).toUpperCase())}</span>`;
  return '';
}
function fmtLong(sec) {
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? t('hoursMin', { h, m }) : t('minutes', { m });
}
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'importform') return;
  e.preventDefault();
  const link = e.target.elements.link.value.trim();
  if (link) previewImport((p) => fetchLink(link, p));
});
document.addEventListener('change', (e) => {
  if (e.target.id !== 'importfile' || !e.target.files[0]) return;
  const f = e.target.files[0];
  previewImport(async () => parseFile(f.name, await f.text()));
});
document.addEventListener('click', async (e) => {
  const sp = e.target.closest('[data-spimport]');
  if (sp) previewImport((p) => (sp.dataset.spimport === 'liked' ? spotifyLiked(p) : spotifyPlaylist(sp.dataset.spimport, undefined, p)));
  if (e.target.closest('[data-impsave]') && state.pendingImport) {
    const d = state.pendingImport;
    const name = $('#impname')?.value.trim() || d.name || t('imported');
    const btn = e.target.closest('[data-impsave]');
    btn.disabled = true;
    importStatus(t('importMatching', { n: d.items.length }));
    try {
      const r = await saveImport({ source: d.source, name, url: d.url || '', cover: d.cover || '', meta: d.meta || {}, items: d.items });
      state.pendingImport = null;
      importStatus(null);
      toast(t('importDone', { name }));
      go('#/imported/' + r.id);
    } catch (err) {
      btn.disabled = false;
      importStatus(null);
      toast(errorText(err));
    }
  }
});

views.imported = async (params, id) => {
  const r = await getImport(id);
  const list = playableItems(r.items);
  const tracks = r.items.map((it, i) => list[i] || { id: 'off:' + it.pos, title: it.title, artist: it.artist, album: it.album, duration: it.duration, _off: true, _src: it.source });
  for (const it of r.items) if (!it.local && it.cover) extCovers.set('off:' + it.pos, it.cover);
  state.detail = { imp: tracks.filter((x) => !x._off) };
  state.importInfo = r;
  setTimeout(() => watchServerDl(r.id, r.items.length, true), 0);
  const local = r.items.filter((x) => x.local).length;
  let coverId = r.items.find((x) => x.local)?.local.id || null;
  if (r.cover) {
    extCovers.set('imp:' + id, r.cover);
    coverId = 'imp:' + id;
  }
  coverId = artKey('import', r.id, r.art) || coverId;
  const m = r.meta || {};
  const dur = r.items.reduce((n, x) => n + (x.duration || 0), 0);
  return (
    detailHeader({
      coverId,
      kind: t('playlist'),
      title: r.name,
      sub: `${m.description ? `<span class="dh-desc">${esc(m.description)}</span>` : ''}${srcBadge(r.source)} ${ownerName(m.owner) ? `<b>${esc(ownerName(m.owner))}</b> · ` : ''}${m.followers ? t('likesN', { n: m.followers.toLocaleString() }) + ' · ' : ''}${songCount(r.items.length)}${dur ? ', ' + fmtLong(dur) : ''} · <span data-implocal="${r.id}">${t('importedOf', { local, total: r.items.length })}</span>`,
      edit: `import:${r.id}`,
      actions: listActions('imp') + offBtn('imp' + r.id, 'imp', r.name) + (r.kept ? '' : `<button class="btn" data-saveimp="${r.id}" title="${t('saveAsPlaylist')}">${icon('plus')}${t('saveAsPlaylist')}</button>`) + shareBtn('import', r.id, r.name) + `<button class="icon-btn lg" data-edit="import:${r.id}" title="${t('editDetails')}">${icon('edit')}</button>` + `<button class="icon-btn" data-cmenu="import:${r.id}" title="…">${icon('more')}</button>`
    }) + trackList(Object.assign(tracks, { items: r.items }), { playlist: true, importId: r.id })
  );
};
// ---------- lyrics ----------
const lyr = { id: null, lines: [], synced: false, at: -1 };
async function loadLyrics(tr) {
  if (!tr) return { lines: [], synced: false, source: '' };
  const r = tr.ext || tr._off
    ? await get(`/api/lyrics?title=${encodeURIComponent(tr.title)}&artist=${encodeURIComponent(tr.artist || '')}&duration=${Math.round(tr.duration || 0)}`)
    : await get(`/api/lyrics/${tr.id}`);
  if (r.synced) {
    const lines = [];
    for (const l of r.synced.split(/\r?\n/)) {
      const ts = [...l.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
      const text = l.replace(/\[[^\]]*\]/g, '').trim();
      for (const m of ts) lines.push({ t: Number(m[1]) * 60 + Number(m[2].replace(':', '.')), text });
    }
    lines.sort((a, b) => a.t - b.t);
    if (lines.length) return { lines, synced: true, source: r.source };
  }
  return { lines: (r.plain || '').split(/\r?\n/).map((text) => ({ t: -1, text: text.trim() })), synced: false, source: r.source };
}
async function renderLyrics(box) {
  const tr = player.current;
  if (!box) return;
  if (!tr) return (box.innerHTML = `<p class="muted empty">${t('nothingPlaying')}</p>`);
  if (lyr.id === tr.id && box.dataset.id === String(tr.id)) return;
  box.dataset.id = String(tr.id);
  lyr.id = tr.id;
  lyr.at = -1;
  box.innerHTML = loaderHtml('lyricsLoading', true);
  try {
    const r = await loadLyrics(tr);
    if (lyr.id !== tr.id) return;
    lyr.lines = r.lines;
    lyr.synced = r.synced;
    if (!r.lines.some((l) => l.text)) throw new Error('none');
    box.innerHTML = `<div class="lyrics ${r.synced ? 'synced' : ''}">${r.lines.map((l, i) => `<p data-li="${i}">${esc(l.text) || '♪'}</p>`).join('')}</div><p class="muted small lyrsrc">${t('lyricsFrom', { src: r.source === 'file' ? t('src_files') : 'LRCLIB' })}</p>`;
    syncLyrics();
  } catch {
    box.innerHTML = `<p class="muted empty">${t('noLyrics')}</p>`;
  }
}
function lyricsBox() {
  return document.querySelector('#fs-lyrics.open .lyrbody') || (state.route === 'lyrics' ? $('#view .lyrbody') : null);
}
function syncLyrics() {
  if (!lyr.synced) return;
  const box = lyricsBox();
  if (!box) return;
  const pos = player.position + 0.25;
  let i = -1;
  for (let k = 0; k < lyr.lines.length; k++) if (lyr.lines[k].t <= pos) i = k;
  if (i === lyr.at) return;
  lyr.at = i;
  box.querySelectorAll('.lyrics p.on').forEach((p) => p.classList.remove('on'));
  const p = box.querySelector(`[data-li="${i}"]`);
  if (p) {
    p.classList.add('on');
    p.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}
document.addEventListener('click', (e) => {
  const p = e.target.closest('.lyrics.synced [data-li]');
  if (!p) return;
  const l = lyr.lines[Number(p.dataset.li)];
  if (l && l.t >= 0) player.seek(l.t);
});
views.lyrics = async () => {
  setTimeout(() => renderLyrics($('#view .lyrbody')), 0);
  return `<h1>${t('lyrics')}</h1><div class="lyrbody big"></div>`;
};
function toggleFsLyrics() {
  const l = $('#fs-lyrics');
  $('#fs-queue').classList.remove('open', 'full');
  l.classList.toggle('open');
  if (!l.classList.contains('open')) l.classList.remove('full');
  if (l.classList.contains('open')) renderLyrics(l.querySelector('.lyrbody'));
  fsButtons();
}
// the three buttons under the big player show what is open
function fsButtons() {
  if (!$('#fs')) return;
  const on = (act, yes) => document.querySelector(`.fs-bottom [data-act="${act}"]`)?.classList.toggle('on', yes);
  on('viz', (prefs.viz || 'off') !== 'off');
  on('lyrics', $('#fs-lyrics')?.classList.contains('open'));
  on('queue', $('#fs-queue')?.classList.contains('open'));
  // the bar along the bottom too: what is open lights up in the accent colour, like Spotify
  const fsOpen = $('#fs')?.classList.contains('open');
  const bar = (act, yes) => document.querySelectorAll(`#player [data-act="${act}"]`).forEach((b) => b.classList.toggle('on', yes));
  bar('queue', state.route === 'queue' || gPanelMode() === 'queue' || (fsOpen && $('#fs-queue')?.classList.contains('open')));
  bar('lyrics', state.route === 'lyrics' || (fsOpen && $('#fs-lyrics')?.classList.contains('open')));
  bar('viz', fsOpen && (prefs.viz || 'off') !== 'off');
  // what used to be asked with body:has(...) in the CSS: a :has() on the body made the browser restyle the whole page on
  // every change anywhere in it, so these two states sit on <html> as classes
  document.documentElement.classList.toggle('fs-on', !!fsOpen);
  document.documentElement.classList.toggle('fsq-on', !!(fsOpen && document.querySelector('#fs .fs-queue.open')));
}
// swipe left for the next song, right for the previous one (big cover and small player)
function bindSwipe(sel, moving) {
  let el = null, x0 = 0, y0 = 0, dx = 0, active = false, locked = false, id = null;
  const target = () => el.querySelector(moving) || el;
  const settle = (m, cls) => setTimeout(() => m.classList.remove(cls), 240);
  const reset = (dir) => {
    const box = el;
    const m = target();
    m.classList.remove('swiping');
    m.classList.add('swipe-back');
    if (!dir) {
      m.style.transform = '';
      m.style.opacity = '';
      return settle(m, 'swipe-back');
    }
    m.style.transform = `translateX(${dir * -110}%)`;
    m.style.opacity = '0';
    setTimeout(() => {
      // the cover may have been replaced by the new song in the meantime
      m.classList.remove('swipe-back');
      m.style.transform = '';
      m.style.opacity = '';
      const n = box.querySelector(moving) || box;
      n.classList.add('swiping');
      n.style.transform = `translateX(${dir * 60}%)`;
      n.style.opacity = '0';
      requestAnimationFrame(() => requestAnimationFrame(() => {
        n.classList.remove('swiping');
        n.classList.add('swipe-back');
        n.style.transform = '';
        n.style.opacity = '';
        settle(n, 'swipe-back');
      }));
    }, 170);
  };
  document.addEventListener('pointerdown', (e) => {
    const hit = e.target.closest?.(sel);
    if (!hit || e.pointerType === 'mouse' || !player?.current || e.target.closest('button, input')) return;
    el = hit; x0 = e.clientX; y0 = e.clientY; dx = 0; active = true; locked = false; id = e.pointerId;
  });
  document.addEventListener('pointermove', (e) => {
    if (!active || e.pointerId !== id) return;
    dx = e.clientX - x0;
    const dy = e.clientY - y0;
    if (!locked) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) > Math.abs(dx)) return void (active = false);
      locked = true;
      target().classList.add('swiping');
    }
    const m = target();
    m.style.transform = `translateX(${dx}px)`;
    m.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / (el.clientWidth * 0.9)));
  });
  const end = (e) => {
    if (!active || e.pointerId !== id) return;
    active = false;
    if (!locked) return;
    const box = el;
    box.dataset.swiped = '1';
    setTimeout(() => delete box.dataset.swiped, 350);
    const far = Math.abs(dx) > Math.min(90, el.clientWidth * 0.22);
    if (far && e.type === 'pointerup') {
      const dir = dx < 0 ? 1 : -1;
      reset(dir);
      dir > 0 ? player.next() : player.prev(true);
    } else reset(0);
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
}

// ---------- equalizer ----------
const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  treble: [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  acoustic: [3, 3, 2, 1, 1, 1, 2, 2, 2, 1],
  electronic: [5, 4, 1, 0, -2, 1, 1, 2, 4, 5],
  night: [-4, -3, -1, 0, 1, 2, 2, 1, -1, -3]
};
function eqHtml() {
  const eq = prefs.eq || { on: false, preset: 'flat', pre: 0, gains: EQ_PRESETS.flat.slice() };
  const fl = (f) => (f >= 1000 ? f / 1000 + 'k' : f);
  return `<label class="check"><input type="checkbox" id="eqon" ${eq.on ? 'checked' : ''}><span>${t('eqOn')}</span></label>
    <div class="eq ${eq.on ? '' : 'dim'}">
      <select class="select" id="eqpreset">${[...Object.keys(EQ_PRESETS), 'custom'].map((k) => `<option value="${k}" ${eq.preset === k ? 'selected' : ''}>${t('eq_' + k)}</option>`).join('')}</select>
      <div class="eqbands">${EQ_FREQS.map((f, i) => `<label class="band"><input type="range" min="-12" max="12" step="1" value="${eq.gains[i] || 0}" data-band="${i}" orient="vertical"><span>${fl(f)}</span></label>`).join('')}</div>
      <label class="field eqpre"><span>${t('eqPre')} <b id="eqprev">${eq.pre || 0} dB</b></span><input type="range" min="-12" max="6" step="1" value="${eq.pre || 0}" id="eqpre"></label>
      <p class="muted small">${t('eqHint')}</p>
    </div>`;
}
function eqChanged(patch) {
  prefs.eq = { on: false, preset: 'flat', pre: 0, gains: EQ_PRESETS.flat.slice(), ...(prefs.eq || {}), ...patch };
  savePrefs();
  player.setEq(prefs.eq);
}
document.addEventListener('input', (e) => {
  const b = e.target.closest('[data-band]');
  if (b) {
    const gains = (prefs.eq?.gains || EQ_PRESETS.flat).slice();
    gains[Number(b.dataset.band)] = Number(b.value);
    eqChanged({ gains, preset: 'custom' });
    const sel = $('#eqpreset');
    if (sel) sel.value = 'custom';
  }
  if (e.target.id === 'eqpre') {
    eqChanged({ pre: Number(e.target.value) });
    $('#eqprev').textContent = e.target.value + ' dB';
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'eqon') {
    eqChanged({ on: e.target.checked });
    document.querySelector('.eq')?.classList.toggle('dim', !e.target.checked);
  }
  if (e.target.id === 'eqpreset' && EQ_PRESETS[e.target.value]) {
    eqChanged({ preset: e.target.value, gains: EQ_PRESETS[e.target.value].slice() });
    document.querySelectorAll('[data-band]').forEach((r) => (r.value = prefs.eq.gains[Number(r.dataset.band)]));
  }
});

views.queue = async () => {
  const q = player.queue;
  if (!q.length) return `<h1>${t('queue')}</h1><p class="muted empty">${t('empty')}</p>`;
  return `<h1>${t('queue')}</h1>${queueHtml()}`;
};
function queueHtml() {
  const q = player.queue;
  const cur = player.index;
  const now = q[cur] ? [q[cur]] : [];
  const up = q.slice(cur + 1);
  const id = 'queue';
  state.lists = state.lists || {};
  state.lists.qnow = now;
  state.lists.qup = up;
  const rows = (list, key, offset) =>
    `<div class="tracks" data-list="${key}" data-queue="1">${list
      .map(
        (tr, i) => `<div class="row ${offset + i === cur ? 'current' : ''}" data-i="${i}" data-q="${offset + i}" data-id="${esc(String(tr.id))}" draggable="${!ctl && offset + i > cur}">
        <div class="lead">${coverImg(tr.id, 'sm')}<span class="eqi" aria-hidden="true"><i></i><i></i><i></i><i></i></span><button class="playbtn">${icon('play')}</button></div>
        <div class="main"><div class="title">${esc(tr.title)}</div><div class="sub">${esc(artistName(tr))}</div></div>
        <button class="icon-btn like ${tr.liked ? 'on' : ''}" data-like="${esc(String(tr.id))}">${icon(tr.liked ? 'heartFill' : 'heart')}</button>
        <div class="dur">${fmtTime(tr.duration)}</div><button class="icon-btn more">${icon('more')}</button></div>`
      )
      .join('')}</div>`;
  return `<div class="queue-view" id="${id}">
    ${now.length ? section(t('nowPlaying'), rows(now, 'qnow', cur)) : ''}
    ${section(t('upNext'), up.length ? rows(up, 'qup', cur + 1) : `<p class="muted empty">${t('empty')}</p>`, up.length ? `<button class="btn ghost sm" data-clearq>${t('clearQueue')}</button>` : '')}
  </div>`;
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-clearq]')) player.clearUpcoming();
});
// drag & drop in queue
let dragFrom = null;
// a file let go where nothing takes it must not replace the app with that file
document.addEventListener('dragover', (e) => [...(e.dataTransfer?.types || [])].includes('Files') && e.preventDefault());
document.addEventListener('drop', (e) => [...(e.dataTransfer?.types || [])].includes('Files') && e.preventDefault());
document.addEventListener('dragstart', (e) => {
  const row = e.target.closest?.('.queue-view .row');
  if (!row) return;
  dragFrom = Number(row.dataset.q);
  e.dataTransfer.effectAllowed = 'move';
});
document.addEventListener('dragover', (e) => {
  if (dragFrom != null && e.target.closest?.('.queue-view .row')) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  const row = e.target.closest?.('.queue-view .row');
  if (dragFrom == null || !row) return;
  e.preventDefault();
  // the queue of another device cannot be reordered from here
  if (ctl) return void (dragFrom = null);
  const to = Number(row.dataset.q);
  if (to > player.index) player.move(dragFrom, to);
  dragFrom = null;
});

// ---------- podcasts, like on Spotify ----------
// Shows, charts and categories from the public Apple Podcasts directory, the episodes from each
// show's own RSS feed, the sound through the server. Followed shows and where an episode was left
// off are kept in the account, so every device goes on at the same second.
/** Country for the charts and the search: from the device language (de-AT → at), else de or us. */
function podCC() {
  const reg = String(navigator.language || '').split('-')[1] || '';
  return /^[a-z]{2}$/i.test(reg) ? reg.toLowerCase() : getLang() === 'de' ? 'de' : 'us';
}
const POD_GENRES = [
  [1303, 'Comedy', 'Comedy'], [1324, 'Society & Culture', 'Gesellschaft & Kultur'], [1488, 'True Crime', 'True Crime'], [1311, 'News', 'Nachrichten'],
  [1489, 'News', 'Nachrichten'], [1321, 'Business', 'Wirtschaft'], [1304, 'Education', 'Bildung'], [1533, 'Science', 'Wissenschaft'],
  [1487, 'History', 'Geschichte'], [1512, 'Health & Fitness', 'Gesundheit & Fitness'], [1545, 'Sports', 'Sport'], [1318, 'Technology', 'Technologie'],
  [1309, 'TV & Film', 'TV & Film'], [1310, 'Music', 'Musik'], [1305, 'Kids & Family', 'Kinder & Familie'], [1483, 'Fiction', 'Fiktion'],
  [1502, 'Leisure', 'Freizeit'], [1314, 'Religion & Spirituality', 'Religion & Spiritualität'], [1301, 'Arts', 'Kunst']
].filter((g, i, a) => a.findIndex((x) => x[1] === g[1]) === i);
const podGenreName = (g) => (getLang() === 'de' ? g[2] : g[1]);

let podSubs = null;
async function loadPodSubs(force = false) {
  if (!podSubs || force) podSubs = await get('/api/podcasts/subs').catch(() => podSubs || []);
  return podSubs;
}
const isPodFollowed = (id) => !!podSubs?.some((s) => s.id === Number(id));

/** A show as a card (cover through extCovers like the other platforms). */
function podCard(s) {
  const id = 'pod:' + s.id;
  if (s.cover) {
    extCovers.set(id, s.cover);
    keepPodArt(id, s.cover);
  }
  return { title: s.title, artist: s.author || t('podcast'), cover: id, href: `#/podcast/${s.id}` };
}
/** An episode as something the player can hold. */
function epTrack(e, show = {}) {
  const id = `ep:${e.show}:${e.id}`;
  const cover = e.cover || show.cover || '';
  if (cover) {
    extCovers.set(id, cover);
    keepPodArt(id, cover);
  }
  const showTitle = e.showTitle || show.title || '';
  return {
    id,
    title: e.title,
    artist: showTitle,
    album: showTitle,
    duration: e.duration || 0,
    pod: { show: Number(e.show), ep: e.id, showTitle, author: e.author || show.author || '', date: e.date || 0, cover, desc: e.desc || '', pos: e.pos || 0, done: !!e.done }
  };
}
const podPct = (e) => (e.duration ? Math.min(100, Math.round(((e.pos || 0) / e.duration) * 100)) : 0);
function podLeft(e) {
  const left = Math.max(0, (e.duration || 0) - (e.pos || 0));
  return left >= 3600 ? t('podLeftH', { h: Math.floor(left / 3600), m: Math.round((left % 3600) / 60) }) : t('podLeft', { m: Math.max(1, Math.round(left / 60)) });
}
/** Live state of an episode: what the player knows beats what the page was drawn with. */
// episodes marked as played by hand while they play: that stays true until they are marked unplayed or started again
const podMarked = new Set();
function epNow(e) {
  const cur = player?.current;
  if (cur?.pod && cur.pod.ep === e.id && Number(cur.pod.show) === Number(e.show)) return { ...e, pos: player.position || e.pos, duration: player.duration || e.duration, done: podMarked.has(`${Number(e.show)}:${e.id}`) };
  const m = podMemo.get(`${e.show}:${e.id}`);
  return m ? { ...e, ...m } : e;
}
// what was saved on this device since the page was drawn
const podMemo = new Map();
function epMeta(e) {
  const x = epNow(e);
  const date = x.date ? fmtDate(x.date) : '';
  const bits = [];
  if (x.explicit) bits.push('<span class="ep-e" title="Explicit">E</span>');
  if (date) bits.push(`<span>${esc(date)}</span>`);
  if (x.done) bits.push(`<span class="ep-done">${icon('check')}${t('podPlayed')}</span>`);
  else if (x.pos > 5 && x.duration) bits.push(`<span>${podLeft(x)}</span><span class="ep-bar"><i style="width:${podPct(x)}%"></i></span>`);
  else if (x.duration) bits.push(`<span>${fmtLong(x.duration)}</span>`);
  return bits.join('<span class="dot">·</span>');
}
/** A list of episode rows like Spotify's: cover, title, two lines of text, date and length, play button. */
function episodeList(eps, { show = null, showName = false, key = '' } = {}) {
  if (!eps.length) return `<p class="muted empty">${t('podNoEps')}</p>`;
  const random = !key;
  key = key || 'eps' + Math.random().toString(36).slice(2, 8);
  state.eps = state.eps || {};
  state.eps[key] = { eps, show };
  if (random) keepList('eps', key);
  return `<div class="eplist" data-eplist="${key}">${eps.map((e, i) => epRow(e, i, key, show, showName)).join('')}</div>`;
}
function epRow(e, i, key, show, showName) {
  const tr = epTrack(e, show || {});
  const href = `#/episode/${e.show}/${encodeURIComponent(e.id)}`;
  return `<div class="ep-row" data-i="${i}" data-epid="${esc(e.show + ':' + e.id)}">
    <a class="ep-cover" href="${href}">${coverImg(tr.id, 'lg')}</a>
    <div class="ep-body">
      <a class="ep-title" href="${href}">${esc(e.title)}</a>
      ${showName ? `<a class="ep-show" href="#/podcast/${e.show}">${esc(e.showTitle || '')}</a>` : ''}
      ${e.desc ? `<div class="ep-desc">${esc(e.desc)}</div>` : ''}
      <div class="ep-foot"><button class="ep-play" data-epplay="${key}:${i}" title="${t('play')}">${icon('play')}</button><span class="ep-meta">${epMeta(e)}</span><span class="grow"></span><button class="icon-btn ep-more" data-epmore="${key}:${i}" title="${t('more')}">${icon('more')}</button></div>
    </div>
  </div>`;
}
function epFrom(ref) {
  const [key, i] = String(ref).split(':');
  const box = state.eps?.[key];
  return box ? { list: box.eps, i: Number(i), e: box.eps[Number(i)], show: box.show } : null;
}
const isCurrentEp = (e) => {
  const c = player?.current;
  return !!c?.pod && c.pod.ep === e.id && Number(c.pod.show) === Number(e.show);
};
/** Play an episode where it was left off; the newer ones of the same show follow, like Spotify's autoplay. */
function playEpisode(list, i, show) {
  const e = list[i];
  if (!e) return;
  if (isCurrentEp(e)) return player.toggle();
  podMarked.delete(`${Number(e.show)}:${e.id}`);
  const x = epNow(e);
  const sameShow = list.filter((y) => Number(y.show) === Number(e.show));
  const after = show ? sameShow.filter((y) => y.date > e.date && !epNow(y).done).sort((a, b) => a.date - b.date).slice(0, 10) : [];
  const tracks = [e, ...after].map((y) => epTrack(y, show || {}));
  player.playList(tracks, 0, { at: !x.done && x.pos > 5 && x.pos < (x.duration || Infinity) - 10 ? x.pos : 0 });
}
function paintEpisodes() {
  document.querySelectorAll('[data-epplay]').forEach((b) => {
    const r = epFrom(b.dataset.epplay);
    if (!r?.e) return;
    const on = isCurrentEp(r.e) && player.playing;
    if (b.dataset.on !== String(on)) {
      b.dataset.on = String(on);
      b.innerHTML = icon(on ? 'pause' : 'play');
      b.title = t(on ? 'pause' : 'play');
    }
    b.closest('.ep-row')?.classList.toggle('current', isCurrentEp(r.e));
    const meta = b.parentElement.querySelector('.ep-meta');
    if (meta) {
      const html = epMeta(r.e);
      if (meta.innerHTML !== html) meta.innerHTML = html;
    }
  });
  document.querySelectorAll('[data-podplay]').forEach((b) => {
    const e = state.podPage?.episodes?.find((x) => isCurrentEp(x));
    const on = !!e && player.playing;
    if (b.dataset.on === String(on)) return;
    b.dataset.on = String(on);
    b.innerHTML = icon(on ? 'pause' : 'play');
  });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-epplay]');
  if (b) {
    const r = epFrom(b.dataset.epplay);
    if (r?.e) playEpisode(r.list, r.i, r.show);
    return;
  }
  const m = e.target.closest('[data-epmore]');
  if (m) {
    const r = epFrom(m.dataset.epmore);
    if (r?.e) epMenu(m, r.e, r.show);
  }
});
function epMenu(anchor, e, show) {
  const x = epNow(e);
  const tr = epTrack(e, show || {});
  menu(anchor, [
    { label: t('playNext'), icon: 'queue', run: () => player.playNext([tr]) },
    { label: t('addQueue'), icon: 'plus', run: () => player.add([tr]) },
    '-',
    { label: t(x.done ? 'podMarkUnplayed' : 'podMarkPlayed'), icon: 'check', run: () => markEpisode(e, !x.done) },
    { label: t('podGoShow'), icon: 'mic', run: () => go(`#/podcast/${e.show}`) },
    { label: t('podGoEpisode'), icon: 'note', run: () => go(`#/episode/${e.show}/${encodeURIComponent(e.id)}`) }
  ]);
}
async function markEpisode(e, done) {
  podMemo.set(`${e.show}:${e.id}`, { done, pos: 0 });
  if (done) podMarked.add(`${Number(e.show)}:${e.id}`);
  else podMarked.delete(`${Number(e.show)}:${e.id}`);
  paintEpisodes();
  await put('/api/podcasts/progress', { show: Number(e.show), ep: e.id, pos: 0, dur: e.duration || 0, done, meta: epMetaFor(e) });
  toast(t(done ? 'podMarkedPlayed' : 'podMarkedUnplayed'));
  if (state.route === 'episode') render();
}
const epMetaFor = (e) => ({ title: e.title, showTitle: e.showTitle || '', author: e.author || '', cover: e.cover || '', date: e.date || 0, desc: String(e.desc || '').slice(0, 300) });

// ---------- following a show ----------
function podFollowBtn(s) {
  const on = isPodFollowed(s.id);
  return `<button class="btn follow podfollow${on ? ' on' : ''}" data-podfollow="${s.id}">${icon(on ? 'check' : 'plus')}<span>${t(on ? 'following' : 'follow')}</span></button>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-podfollow]');
  if (!b) return;
  const id = Number(b.dataset.podfollow);
  const s = state.podPage?.id === id ? state.podPage : podSubs?.find((x) => x.id === id) || { id };
  const on = !isPodFollowed(id);
  try {
    if (on) await put(`/api/podcasts/subs/${id}`, { title: s.title || '', author: s.author || '', cover: s.cover || '' });
    else await del(`/api/podcasts/subs/${id}`);
    await loadPodSubs(true);
    document.querySelectorAll(`[data-podfollow="${id}"]`).forEach((x) => {
      x.classList.toggle('on', on);
      x.innerHTML = `${icon(on ? 'check' : 'plus')}<span>${t(on ? 'following' : 'follow')}</span>`;
    });
    renderSidebarPlaylists();
    toast(t(on ? 'followed' : 'unfollowed', { name: s.title || t('podcast') }));
  } catch (err) {
    toast(errorText(err));
  }
});

// ---------- pages ----------
/** Podcasts: go on listening, your shows, new episodes, the charts and the categories. */
views.podcasts = async (params) => {
  const genre = Number(params.get('genre')) || 0;
  const cc = podCC();
  if (genre) {
    const g = POD_GENRES.find((x) => x[0] === genre);
    const top = await get(`/api/podcasts/top?cc=${cc}&genre=${genre}`).catch(() => []);
    return `${pageHead(esc(g ? podGenreName(g) : t('podcasts')))}<button class="mback" data-back title="${t('back')}">${icon('back')}</button>${top.length ? plainAlbumCards(top.map(podCard)).replace('class="cards"', 'class="cards libgrid"') : `<p class="muted empty">${t('podUnreachable')}</p>`}`;
  }
  const [subs, cont, fresh, top] = await Promise.all([loadPodSubs(true), get('/api/podcasts/continue').catch(() => []), get('/api/podcasts/new?limit=12').catch(() => []), get(`/api/podcasts/top?cc=${cc}`).catch(() => [])]);
  let html = pageHead(t('podcasts'));
  if (cont.length) html += section(t('podContinue'), episodeList(cont, { showName: true }));
  if (subs.length) html += section(t('podYourShows'), plainAlbumCards(subs.map(podCard), true));
  if (fresh.length) html += section(t('podNew'), episodeList(fresh.slice(0, 6), { showName: true }));
  if (top.length) html += section(t('podTop'), plainAlbumCards(top.slice(0, 30).map(podCard), true));
  html += section(t('podCategories'), `<div class="browse">${POD_GENRES.map((g, i) => `<a class="bt hue" href="#/podcasts?genre=${g[0]}" style="--h:${(i * 53 + 18) % 360}"><span>${esc(podGenreName(g))}</span></a>`).join('')}</div>`);
  if (!cont.length && !subs.length && !top.length) html += `<p class="muted empty">${t('podFollowNone')}</p>`;
  return html;
};

/** A show like on Spotify: cover, name, who makes it, Follow, About, all episodes. */
views.podcast = async (params, id) => {
  const sid = Number(id);
  const sort = params.get('sort') === 'old' ? 'old' : 'new';
  const [s] = await Promise.all([get(`/api/podcasts/show/${sid}`), loadPodSubs()]);
  state.podPage = s;
  const cid = 'pod:' + sid;
  if (s.cover) {
    extCovers.set(cid, s.cover);
    keepPodArt(cid, s.cover);
  }
  const eps = sort === 'old' ? s.episodes.slice().reverse() : s.episodes;
  const shown = Number(params.get('n')) || 50;
  const more = eps.length > shown ? `<button class="btn ghost podmore" data-podmore="${shown + 50}">${t('podShowMore')}</button>` : '';
  const about = s.desc ? `<section class="sec podabout"><div class="sec-head"><h2>${t('podAbout')}</h2></div><div class="pod-desc clamp" data-clamp>${esc(s.desc)}</div><button class="link" data-unclamp>${t('podShowMore')}</button>${s.genre ? `<div class="chips"><span class="chip">${esc(s.genre)}</span></div>` : ''}</section>` : '';
  return (
    detailHeader({
      coverId: cid,
      kind: t('podcast'),
      title: s.title,
      sub: `<b>${esc(s.author || '')}</b>${s.total ? ` · ${t('podEpisodesN', { n: s.total })}` : ''}`,
      actions: `<button class="playround podplay" data-podplay title="${t('play')}">${icon('play')}</button>${podFollowBtn(s)}<button class="icon-btn lg" data-podshowmore title="${t('more')}">${icon('more')}</button>`
    }) +
    `<div class="podcols"><aside class="podside">${about}</aside><div class="podmain"><div class="sec-head"><h2>${t('podAllEpisodes')}</h2><button class="sortbtn" data-podsort="${sort === 'old' ? 'new' : 'old'}">${icon('sort')}<span>${t(sort === 'old' ? 'podOldest' : 'podNewest')}</span></button></div>${episodeList(eps.slice(0, shown), { show: s })}${more}</div></div>`
  );
};
document.addEventListener('click', (e) => {
  const sortB = e.target.closest('[data-podsort]');
  if (sortB && state.podPage) return go(`#/podcast/${state.podPage.id}?sort=${sortB.dataset.podsort}`);
  const moreB = e.target.closest('[data-podmore]');
  if (moreB && state.podPage) {
    const sort = /sort=old/.test(location.hash) ? 'old' : 'new';
    const n = Number(moreB.dataset.podmore);
    const eps = sort === 'old' ? state.podPage.episodes.slice().reverse() : state.podPage.episodes;
    const list = moreB.parentElement.querySelector('.eplist');
    const box = state.eps?.[list?.dataset.eplist];
    if (!list || !box) return;
    const from = box.eps.length;
    const add = eps.slice(from, n);
    box.eps.push(...add);
    list.insertAdjacentHTML('beforeend', add.map((x, k) => epRow(x, from + k, list.dataset.eplist, state.podPage, false)).join(''));
    if (eps.length > n) moreB.dataset.podmore = String(n + 50);
    else moreB.remove();
    history.replaceState(history.state, '', `#/podcast/${state.podPage.id}?sort=${sort}&n=${n}`);
    paintEpisodes();
    return;
  }
  const un = e.target.closest('[data-unclamp]');
  if (un) {
    const d = un.parentElement.querySelector('[data-clamp]');
    const open = d?.classList.toggle('clamp') === false;
    un.textContent = t(open ? 'podShowLess' : 'podShowMore');
    return;
  }
  const pp = e.target.closest('[data-podplay]');
  if (pp && state.podPage) {
    const s = state.podPage;
    const cur = s.episodes.find((x) => isCurrentEp(x));
    if (cur) return player.toggle();
    // like Spotify: the newest episode not heard yet, else the newest one
    const pick = s.episodes.findIndex((x) => !epNow(x).done);
    return playEpisode(s.episodes, Math.max(0, pick), s);
  }
  const sm = e.target.closest('[data-podshowmore]');
  if (sm && state.podPage) {
    const s = state.podPage;
    menu(sm, [
      { label: t(isPodFollowed(s.id) ? 'podUnfollow' : 'follow'), icon: isPodFollowed(s.id) ? 'minusCircle' : 'plus', run: () => document.querySelector(`[data-podfollow="${s.id}"]`)?.click() },
      s.link ? { label: t('podWebsite'), icon: 'link', run: () => openExt(s.link) } : null,
      { label: t('podRefresh'), icon: 'refresh', run: async () => { await get(`/api/podcasts/show/${s.id}?fresh=1`); render(); } }
    ]);
  }
});

/** One episode: big cover, the show, play, date and length, the whole description. */
views.episode = async (params, sid) => {
  const ep = location.hash.split('?')[0].split('/')[3] || '';
  const e = await get(`/api/podcasts/episode/${Number(sid)}/${ep}`);
  const show = { id: Number(sid), title: e.showTitle, author: e.author, cover: e.showCover };
  state.podPage = { ...show, episodes: [e] };
  const tr = epTrack(e, show);
  const list = episodeList([e], { show });
  const key = list.match(/data-eplist="([^"]+)"/)[1];
  const x = epNow(e);
  return `${detailHeader({
    coverId: tr.id,
    kind: t('podEpisode'),
    title: e.title,
    sub: `<a class="alink" href="#/podcast/${e.show}"><b>${esc(e.showTitle)}</b></a>`,
    actions: `<button class="playround" data-epplay="${key}:0" title="${t('play')}">${icon('play')}</button><button class="btn ${x.done ? 'on' : ''}" data-epdone>${icon('check')}<span>${t(x.done ? 'podPlayed' : 'podMarkPlayed')}</span></button><button class="icon-btn lg" data-epmore="${key}:0" title="${t('more')}">${icon('more')}</button>`
  })}<div class="ep-page"><div class="ep-foot solo"><span class="ep-meta">${epMeta(e)}</span></div>${list.replace('class="eplist"', 'class="eplist hidden"')}<section class="sec"><div class="sec-head"><h2>${t('podEpDesc')}</h2></div><div class="pod-desc">${esc(e.desc || '')}</div></section><a class="btn ghost" href="#/podcast/${e.show}">${t('podSeeAll')}</a></div>`;
};
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('[data-epdone]')) return;
  const e = state.podPage?.episodes?.[0];
  if (e) markEpisode(e, !epNow(e).done);
});

// ---------- in search, the library and the sidebar ----------
const spSearchLink = (q) => `<button class="btn" data-openext="https://open.spotify.com/search/${encodeURIComponent(q)}/podcasts">${srcBadge('spotify')}${t('podSearchSpotify')}</button>`;
/** Lower case without accents, like the server compares names ("Kâffchen" → "kaffchen"). */
const podFold = (x) => String(x || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
async function searchPodcasts(q) {
  const [r, sp] = await Promise.all([get(`/api/podcasts/search?cc=${podCC()}&q=${encodeURIComponent(q)}`), spotifyShows(q)]);
  const shows = (r.shows || []).map(podCard);
  // shows that only Spotify has: shown too, they open in Spotify (no public feed to play them here)
  const have = new Set((r.shows || []).map((x) => podFold(x.title)));
  for (const x of sp) if (!have.has(podFold(x.title))) shows.push(x);
  return { shows, episodes: r.episodes || [] };
}
async function spotifyShows(q) {
  if (!spotify.connected()) return [];
  try {
    const j = await spotify.api(`/search?type=show&limit=10&market=from_token&q=${encodeURIComponent(q)}`);
    return (j?.shows?.items || []).filter(Boolean).map((x) => {
      const id = 'spshow:' + x.id;
      const cover = spImg(x.images);
      if (cover) extCovers.set(id, cover);
      return { title: x.name, artist: x.publisher || t('podcast'), cover: id, href: `#/spshow?id=${encodeURIComponent(x.id)}` };
    });
  } catch {
    return [];
  }
}
/** A show found on Spotify: when it has a public feed it opens as a normal show, else it is a Spotify-only show. */
views.spshow = async (params) => {
  const id = params.get('id') || '';
  const x = await spotify.api(`/shows/${encodeURIComponent(id)}?market=from_token`);
  const name = x?.name || '';
  const r = await get(`/api/podcasts/search?cc=${podCC()}&q=${encodeURIComponent(name)}`).catch(() => ({ shows: [] }));
  const same = (r.shows || []).find((s) => podFold(s.title) === podFold(name));
  if (same) return { redirect: `#/podcast/${same.id}` };
  const cid = 'spshow:' + id;
  const cover = spImg(x?.images);
  if (cover) extCovers.set(cid, cover);
  const url = x?.external_urls?.spotify || `https://open.spotify.com/show/${id}`;
  return `${detailHeader({
    coverId: cid,
    kind: t('podcast'),
    title: name,
    sub: `<b>${esc(x?.publisher || '')}</b>`,
    actions: `<button class="btn primary" data-openext="${esc(url)}">${srcBadge('spotify')}${t('podOpenSpotify')}</button>`
  })}<div class="ep-page"><p class="muted">${t('podSpotifyOnly')}</p>${x?.description ? `<section class="sec"><div class="sec-head"><h2>${t('podAbout')}</h2></div><div class="pod-desc">${esc(unhtml(x.description))}</div></section>` : ''}</div>`;
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-openext]');
  if (b) openExt(b.dataset.openext);
});
async function libPodcasts() {
  const [subs, cont] = await Promise.all([loadPodSubs(true), get('/api/podcasts/continue').catch(() => [])]);
  let html = `<div class="libbar"><a class="sortbtn" href="#/podcasts">${icon('mic')}<span>${t('podBrowse')}</span></a></div>`;
  if (cont.length) html += section(t('podContinue'), episodeList(cont, { showName: true }));
  if (cont.length && subs.length) html += `<div class="sec-head"><h2>${t('podYourShows')}</h2></div>`;
  html += subs.length ? `<div class="cards libgrid">${subs.map(podCard).map((a) => `<a class="card" href="${a.href}">${coverImg(a.cover, 'lg')}<div class="c-title">${esc(a.title)}</div><div class="c-sub">${esc(a.artist)}</div></a>`).join('')}</div>` : `<p class="muted empty">${t('podFollowNone')}</p>`;
  return html;
}
async function sidePodcasts() {
  const subs = await loadPodSubs().catch(() => []);
  return (subs || [])
    .map((s) => {
      const c = podCard(s);
      return `<a href="${c.href}" class="side-pl gpod${s.fresh ? ' fresh' : ''}" data-kind="podcast">${coverImg(c.cover, 'xs')}<span class="spl-t"><b>${esc(s.title || t('podcast'))}</b><small>${t('podcast')} · ${esc(s.author || '')}</small></span></a>`;
    })
    .join('');
}

// ---------- player: speed, 15 seconds back and forward, sleep timer, where it was left off ----------
const POD_SPEEDS = [0.5, 0.8, 1, 1.2, 1.5, 1.8, 2, 2.5, 3];
const speedLabel = (r) => `${String(r).replace('.', getLang() === 'de' ? ',' : '.')}×`;
let podLast = null;
let podSavedAt = 0;
let sleepTimer = { id: 0, end: false, at: 0 };
function savePodPos(tr, pos, dur, keepalive = false) {
  if (!tr?.pod || !conn.token) return;
  // marked as played by hand: the regular saves while it plays must not undo that
  const done = podMarked.has(`${Number(tr.pod.show)}:${tr.pod.ep}`) || (dur > 0 && pos >= dur - Math.min(30, dur * 0.1)); // short episodes: the last tenth
  podMemo.set(`${tr.pod.show}:${tr.pod.ep}`, { pos: done ? 0 : pos, duration: dur, done });
  const body = { show: tr.pod.show, ep: tr.pod.ep, pos, dur, done, meta: { title: tr.title, showTitle: tr.pod.showTitle, author: tr.pod.author, cover: tr.pod.cover, date: tr.pod.date, desc: String(tr.pod.desc || '').slice(0, 300) } };
  if (keepalive) {
    try {
      fetch(`${conn.server}/api/podcasts/progress`, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + conn.token }, body: JSON.stringify(body) });
    } catch {}
    return;
  }
  put('/api/podcasts/progress', body).catch(() => {});
}
function podBar() {
  const cur = player.current;
  const pod = !!cur?.pod;
  document.body.classList.toggle('pod-playing', pod);
  document.querySelectorAll('[data-act="speed"]').forEach((b) => {
    b.textContent = speedLabel(player.speed);
    b.classList.toggle('on', player.speed !== 1);
  });
  document.querySelectorAll('[data-act="sleep"]').forEach((b) => b.classList.toggle('on', !!(sleepTimer.id || sleepTimer.end)));
}
function setSleep(min) {
  clearTimeout(sleepTimer.id);
  sleepTimer = { id: 0, end: false, at: 0 };
  if (min === 'end') sleepTimer.end = true;
  else if (min > 0) sleepTimer = { id: setTimeout(() => { player.pause(); sleepTimer = { id: 0, end: false, at: 0 }; podBar(); }, min * 60000), end: false, at: Date.now() + min * 60000 };
  podBar();
  toast(min ? t('podSleepSet', { n: min === 'end' ? t('podSleepEnd') : t('podMinutesN', { n: min }) }) : t('podSleepOffDone'));
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('#player [data-act], #fs [data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'back15') player.skipBy(-15);
  else if (act === 'fwd15') player.skipBy(15);
  else if (act === 'speed') menu(b, POD_SPEEDS.map((r) => ({ label: (r === player.speed ? '✓ ' : '') + speedLabel(r), icon: 'clock', run: () => player.setSpeed(r) })));
  else if (act === 'sleep') {
    const left = sleepTimer.id ? Math.max(1, Math.round((sleepTimer.at - Date.now()) / 60000)) : 0;
    menu(b, [
      ...[5, 10, 15, 30, 45, 60].map((n) => ({ label: t('podMinutesN', { n }), icon: 'moon', run: () => setSleep(n) })),
      { label: t('podSleepEnd'), icon: 'moon', run: () => setSleep('end') },
      sleepTimer.id || sleepTimer.end ? '-' : null,
      sleepTimer.id || sleepTimer.end ? { label: sleepTimer.id ? t('podSleepOffLeft', { n: left }) : t('podSleepOff'), icon: 'close', run: () => setSleep(0) } : null
    ]);
  }
});
// New episodes arrive by themselves: the server looks at every followed feed every few minutes,
// the app asks it once a minute and redraws what shows podcasts, like Spotify does.
let podPulseLast = (() => {
  try {
    return Number(localStorage.getItem('musik.podPulse')) || 0;
  } catch {
    return 0;
  }
})();
async function podPulse() {
  if (document.hidden || !conn.token || offlineMode) return;
  const p = await get('/api/podcasts/pulse').catch(() => null);
  if (!p?.date || p.date <= podPulseLast) return;
  const first = !podPulseLast;
  podPulseLast = p.date;
  try {
    localStorage.setItem('musik.podPulse', String(p.date));
  } catch {}
  if (first) return;
  toast(t('podNewEp', { show: p.showTitle || t('podcast'), title: p.title || '' }), 'pod');
  await loadPodSubs(true);
  renderSidebarPlaylists();
  if (['podcasts', 'podcast'].includes(state.route) || (state.route === 'library' && /tab=podcasts/.test(location.hash))) render();
}
setInterval(podPulse, 60000);
document.addEventListener('visibilitychange', () => !document.hidden && podPulse());
setTimeout(podPulse, 4000);
function podBindPlayer() {
  player.addEventListener('change', () => {
    const cur = player.current;
    // the episode before: where it stopped (or that it ran to the end)
    if (podLast && podLast.tr.id !== cur?.id) {
      const ended = podLast.dur && podLast.pos >= podLast.dur - Math.min(30, podLast.dur * 0.1);
      savePodPos(podLast.tr, ended ? podLast.dur : podLast.pos, podLast.dur);
      if (sleepTimer.end) {
        sleepTimer.end = false;
        setTimeout(() => player.pause(), 50);
      }
    }
    podLast = cur?.pod ? { tr: cur, pos: player.position || 0, dur: cur.duration || 0 } : null;
    podBar();
    paintEpisodes();
  });
  player.addEventListener('state', () => {
    podBar();
    paintEpisodes();
    const cur = player.current;
    if (cur?.pod && !player.playing && podLast?.tr === cur && podLast.pos > 1) savePodPos(cur, podLast.pos, podLast.dur);
  });
  player.addEventListener('time', () => {
    const cur = player.current;
    if (!cur?.pod) return;
    podLast = { tr: cur, pos: player.position || 0, dur: player.duration || cur.duration || 0 };
    const now = Date.now();
    if (player.playing && now - podSavedAt > 10000) {
      podSavedAt = now;
      savePodPos(cur, podLast.pos, podLast.dur);
      paintEpisodes();
    }
  });
  addEventListener('pagehide', () => podLast && savePodPos(podLast.tr, podLast.pos, podLast.dur, true));
  document.addEventListener('visibilitychange', () => document.hidden && podLast && savePodPos(podLast.tr, podLast.pos, podLast.dur, true));
  podBar();
}

// ---------- router ----------
function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}
const TABS = ['home', 'search', 'library'];
// which way a new page comes in (style.css, block "motion"): a new page or the next tab from the right ('next'), browser or
// system back and the tab before from the left ('prev'). Every history entry carries a running number in its state, so back
// and forward are read from the history itself. Search words, filters and sort don't make a new page
const VIEW_PARAMS = new Set(['q', 'tab', 's', 'again', 'genre', 'sort', 'n', 'f']);
function pageKey(pathPart, params) {
  const keep = [...params].filter(([k]) => !VIEW_PARAMS.has(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return pathPart + (keep.length ? '?' + new URLSearchParams(keep) : '');
}
let navTop = 0, navAt = 0;
function navNumber() {
  let n = history.state?.pgi;
  if (!Number.isFinite(n)) {
    n = ++navTop;
    try { history.replaceState({ ...(history.state || {}), pgi: n }, ''); } catch {}
  }
  navTop = Math.max(navTop, n);
  return n;
}
function navDir(n, route, prevRoute, prevTab, tab) {
  const was = navAt;
  navAt = n;
  if (!was) return 'fade';
  if (n < was) return 'prev';
  // a tab tapped: the way the tab bar moves; the tab it is on again (from a page deeper in it) comes back from the left
  if (TABS.includes(route)) {
    if (tab !== prevTab) return TABS.indexOf(tab) > TABS.indexOf(prevTab) ? 'next' : 'prev';
    return TABS.includes(prevRoute) ? 'fade' : 'prev';
  }
  return 'next';
}
/** The setup tour fills the window and hides the app around it (style.css html.wz-on): a class instead of body:has(.wz2). */
const wzFlag = (main) => {
  document.documentElement.classList.toggle('wz-on', !!main.querySelector(':scope > .wz2'));
  // the start page gets the pixel sky in the Pixel theme (a class instead of :has, see the perf rules)
  document.documentElement.classList.toggle('r-home', state.route === 'home');
};
let renderSeq = 0;
let shownRender = { seq: 0, detail: undefined, spPending: undefined }; // the render on screen and the song lists (and save data) its buttons use
async function render() {
  closeMenu();
  const hash = location.hash || '#/home';
  const [pathPart, query = ''] = hash.slice(2).split('?');
  const [name, id] = pathPart.split('/');
  const params = new URLSearchParams(query);
  const view = views[name] || views.home;
  const seq = ++renderSeq;
  state.route = name || 'home';
  // pages without their own tab (album, artist, playlist …) keep the tab they were opened from, so the blob never vanishes
  if (TABS.includes(state.route)) state.tab = state.route;
  else if (state.route === 'likes' || state.route === 'imported' || state.route === 'playlist' || state.route === 'topsongs') state.tab = 'library';
  else if (state.route === 'podcasts' && !state.tab) state.tab = 'search';
  const tab = state.tab || 'home';
  document.querySelectorAll('.side-nav [data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === state.route));
  fsButtons();
  document.querySelectorAll('.bottomnav [data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === tab));
  document.querySelectorAll('[data-navs]').forEach((a) => a.classList.toggle('on', tab === 'search'));
  navBlob.place();
  glassPanes.scan();
  const main = $('#view');
  // leaving the search: a search still on its way must not keep its spoken text behind
  if (state.prevRoute === 'search' && state.route !== 'search') {
    searchSeq++;
    clearTimeout(searchTimer);
    srDone('searching');
  }
  const fresh = state.route !== state.prevRoute;
  // another page (not the same one drawn again, nor only a changed search or filter) moves in from its side (style.css)
  const key = pageKey(pathPart, params);
  const moved = key !== state.prevKey;
  // every history entry gets its number, also one that shows the same page (filter, tab of the library)
  const navN = navNumber();
  if (!moved) navAt = navN;
  if (moved) {
    main.dataset.dir = navDir(navN, state.route, state.prevRoute, state.prevTab, tab);
    main.style.removeProperty('--pg-skip');
  }
  state.prevTab = tab;
  // the home skeleton already is the page's shape, so it starts the move and the page takes over; a loader does not move
  const skel = moved && fresh && state.route === 'home';
  main.classList.toggle('pg-in', skel);
  state.prevKey = key;
  if (fresh) main.innerHTML = state.route === 'home' ? homeSkeleton() : loaderHtml('loadingPage');
  if (fresh) wzFlag(main);
  const placeholderAt = performance.now();
  state.prevRoute = state.route;
  if (state.route !== 'wrapped') closeWrapped();
  try {
    let html = await view(params, id);
    if (seq !== renderSeq) {
      // a slow page that lost the race must not leave its songs (or its save data) behind the buttons of the page on screen.
      // Views set them only after their last wait, right before they return, so a newer render still on its way has not set its own yet
      state.detail = shownRender.detail;
      state.spPending = shownRender.spPending;
      return;
    }
    // views may hand back a forward or their state with the html: both only count for the render that wins
    if (html && typeof html === 'object') {
      if (html.redirect) return main.classList.remove('pg-in'), location.replace(html.redirect);
      html.apply?.();
      html = html.html;
    }
    shownRender = { seq, detail: state.detail, spPending: state.spPending };
    srDone('loadingPage');
    // the page takes over the skeleton's move where it is: from the start if it came at once, from that point if it came
    // during the move, standing still if it came after
    const late = skel ? performance.now() - placeholderAt : 0;
    spiceMod?.unmountApp();
    main.innerHTML = html;
    wzFlag(main);
    if (state.route === 'spice' && spiceMod) spiceMod.mountApp(main.querySelector('.spice-app'), main.querySelector('.spice-app')?.dataset.app || '');
    if (moved) {
      if (!skel) main.classList.add('pg-in');
      else if (late >= 440) main.classList.remove('pg-in');
      else if (late >= 60) main.style.setProperty('--pg-skip', `${-Math.round(late)}ms`);
      // played in: what the page draws after the move (search results, rows added, a late shelf) must not move again
      setTimeout(() => seq === renderSeq && main.classList.remove('pg-in'), 520 - Math.min(late, 440));
    }
    main.classList.toggle('detail', !!main.querySelector('.detail-head'));
    tintAll(main);
    fitSoon();
    warmSoon(200);
    if (main.querySelector('[data-offpl]')) paintOffline();
    paintPlayButtons();
    paintEpisodes();
    main.scrollTop = 0;
    $('#content').scrollTop = 0;
    paintBars();
    if (state.route === 'search') {
      const q = $('#q');
      if (q) {
        if (!matchMedia('(hover: none)').matches && document.activeElement?.id !== 'tbq') q.focus();
        runSearch(q.value).catch(() => {});
      }
    }
  } catch (e) {
    if (seq !== renderSeq) return;
    main.classList.remove('pg-in');
    srDone('loadingPage');
    main.innerHTML = `<p class="muted empty">${esc(errorText(e))}</p>`;
    wzFlag(main);
  }
}
// songs that come from YouTube are looked up as soon as they are on screen, and again the moment a finger or the mouse reaches one
function warmVisible() {
  const main = $('#view');
  if (!main) return;
  for (const el of main.querySelectorAll('[data-list], [data-cards]')) {
    const list = state.lists?.[el.dataset.list || el.dataset.cards];
    if (!list) continue;
    const vh = innerHeight;
    const idx = [...el.children].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < innerWidth; }).map((c) => Number(c.dataset.i)).filter((i) => i >= 0);
    warmSongs(idx.map((i) => list[i]).filter(Boolean));
  }
}
let warmTimer = 0;
const warmSoon = (ms = 350) => { clearTimeout(warmTimer); warmTimer = setTimeout(warmVisible, ms); };
document.addEventListener('scroll', () => warmSoon(450), true);
const warmUnder = (e) => {
  const row = e.target.closest?.('[data-list] > .row, [data-cards] > .card');
  if (!row) return;
  const box = row.parentElement;
  const tr = state.lists?.[box.dataset.list || box.dataset.cards]?.[Number(row.dataset.i)];
  if (tr) warmSongs([tr]);
};
document.addEventListener('pointerdown', warmUnder, true);
document.addEventListener('pointerover', (e) => e.pointerType === 'mouse' && warmUnder(e), true);
addEventListener('hashchange', () => {
  if ($('#settings')?.classList.contains('open')) closeSettings();
  // a page opened from the big player (its menu: artist, album) must not open hidden behind it
  if ($('#fs')?.classList.contains('open')) openFs(false, true);
  closeProfile();
  render();
});
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-back]')) history.length > 1 ? history.back() : go('#/home');
});

// ---------- player UI ----------
function renderPlayer() {
  const tr = player.current;
  const bar = $('#player');
  bar.classList.toggle('idle', !tr);
  const coverBox = $('#np-cover');
  const big = $('#fs-cover');
  if (tr) {
    if (coverBox.dataset.id !== String(tr.id)) {
      coverBox.dataset.id = tr.id;
      coverBox.innerHTML = coverImg(tr.id, 'md');
      big.innerHTML = coverImg(tr.id, 'huge');
      // Liquid Glass: the big player lies on the blurred artwork, like Apple Music
      const art = coverUrl(tr.id);
      $('#fs').style.setProperty('--art', art ? `url("${art.replace(/"/g, '%22')}")` : 'none');
      viz?.attach(big);
    }
    // like Spotify: once the sound plays on another device the artist moves up next to the song, after a dot
    $('#np-title').innerHTML = `<span class="np-t">${esc(tr.title)}</span><span class="np-inl"> • ${artistText(tr)}</span>`;
    $('#np-artist').innerHTML = artistLinks(tr);
    $('#fs-title').textContent = tr.title;
    $('#fs-artist').innerHTML = artistLinks(tr);
    playerMarquees();
    requestAnimationFrame(paintBand);
    document.title = `${tr.title} · ${artistName(tr)}`;
    applyDyn(tr);
  } else {
    coverBox.dataset.id = '';
    coverBox.innerHTML = coverImg(null, 'md');
    big.innerHTML = coverImg(null, 'huge');
    viz?.attach(big);
    $('#np-title').textContent = t('nothingPlaying');
    $('#np-artist').textContent = '';
    $('#fs-title').textContent = t('nothingPlaying');
    $('#fs-artist').textContent = '';
    playerMarquees();
    requestAnimationFrame(paintBand);
    document.title = 'Streyn';
    applyDyn(null);
  }
  const liked = isLiked(tr);
  document.querySelectorAll('[data-act="like"]').forEach((b) => {
    b.dataset.like = tr?.id ?? '';
    b.classList.toggle('on', liked);
    b.innerHTML = icon(liked ? 'heartFill' : 'heart');
    b.title = liked ? t('unlike') : t('like');
  });
  document.querySelectorAll('[data-act="shuffle"]').forEach((b) => b.classList.toggle('on', player.shuffled));
  document.querySelectorAll('[data-act="repeat"]').forEach((b) => {
    b.classList.toggle('on', player.repeat !== 'off');
    b.innerHTML = icon(player.repeat === 'one' ? 'repeatOne' : 'repeat');
  });
  renderState();
  renderTime();
  document.querySelectorAll('.tracks .row').forEach((r) => {
    if (!r.closest('[data-queue]')) r.classList.toggle('current', r.dataset.id === String(tr?.id));
  });
  document.body.classList.toggle('ext-playing', !!tr?.ext);
  placeStage();
  const lb = lyricsBox();
  if (lb) renderLyrics(lb);
  if (state.route === 'queue') {
    const v = $('#view');
    v.innerHTML = `<h1>${t('queue')}</h1>${player.queue.length ? queueHtml() : `<p class="muted empty">${t('empty')}</p>`}`;
  }
  if ($('#fs').classList.contains('open') && $('#fs-queue').classList.contains('open')) $('#fs-queue').innerHTML = queueHtml();
  gOnChange();
}
function renderState() {
  document.documentElement.classList.toggle('is-playing', !!player.playing);
  document.querySelectorAll('[data-act="toggle"]').forEach((b) => {
    b.innerHTML = icon(player.playing ? 'pause' : 'play');
    b.title = player.playing ? t('pause') : t('play');
    b.classList.toggle('busy', player.buffering && player.playing);
  });
  document.querySelectorAll('input.vol').forEach((v) => {
    if (document.activeElement !== v) v.value = player.volume;
    setP(v, Number(v.value) * 100 + '%');
  });
  document.querySelectorAll('[data-act="mute"]').forEach((b) => (b.innerHTML = icon(player.volume === 0 ? 'mute' : 'volume')));
}
let seeking = false;
function renderTime() {
  const d = player.duration || player.current?.duration || 0;
  const p = Math.min(player.position, d || player.position);
  // The clock fires several times a second. Every write repaints the player bar, and with glass under it (WebKitGTK on
  // Linux) one repaint is expensive, so only what really changes on screen is written: the bar when it moves by a
  // pixel, the times when the shown second changes, and nothing at all in the big player while it is closed.
  const fsShut = !$('#fs')?.classList.contains('open');
  document.querySelectorAll('.seek').forEach((s) => {
    if (seeking && document.activeElement === s) return;
    if (fsShut && s.closest('.fs')) return;
    // right after keyboard steps the slider holds the asked-for spot; an outside player may still report the old one
    const max = d || 1;
    // a new song (other length) always shows its own position, even right after a key step
    if (Date.now() - (s._kat || 0) < 2500 && s._max === max) return;
    if (s._max !== max) s._kat = 0;
    // WebKit (the Linux app) repaints the whole glass bar for it: there the bar moves with the shown second
    const px = LENS_OK ? Math.round((Math.min(p, max) / max) * Math.max(1, s.clientWidth || 1)) : Math.floor(p);
    if (s._px === px && s._max === max) return;
    s._px = px;
    s._max = max;
    s.max = max;
    s.value = p;
    setP(s, d ? (p / d) * 100 + '%' : '0%');
  });
  const pt = fmtTime(p), dt = fmtTime(d);
  document.querySelectorAll('.t-pos').forEach((e) => { if (e.textContent !== pt && !(fsShut && e.closest('.fs'))) e.textContent = pt; });
  document.querySelectorAll('.t-dur').forEach((e) => { if (e.textContent !== dt && !(fsShut && e.closest('.fs'))) e.textContent = dt; });
  const mp = $('#mini-progress i');
  if (mp) mp.style.transform = `scaleX(${d ? Math.min(1, p / d) : 0})`;
}

/** Queue or lyrics button on a computer: the page shows from wherever you are (settings, profile and the big player
 *  close first, so it is never hidden behind them); pressed again on that page it goes back to the page before. */
let prevPage = ''; // the in-app page before this one, so pressing again returns there and never leaves the app
addEventListener('hashchange', (e) => { prevPage = new URL(e.oldURL).hash || ''; });
function pageToggle(name) {
  const covered = !!($('#settings')?.classList.contains('open') || $('#fs')?.classList.contains('open') || document.querySelector('.profile-wrap'));
  if ($('#settings')?.classList.contains('open')) closeSettings();
  closeProfile();
  const nav = () => {
    if (state.route === name && !covered) return go(prevPage && !prevPage.startsWith('#/' + name) ? prevPage : '#/home');
    go('#/' + name);
  };
  if ($('#fs')?.classList.contains('open')) {
    // closing goes back in the history first; the page opens once that step is done (like the artist link)
    const back = !!history.state?.fs;
    if (back) addEventListener('popstate', () => setTimeout(nav, 0), { once: true });
    openFs(false);
    if (!back) nav();
    return;
  }
  nav();
}
function bindPlayer() {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const a = b.dataset.act;
    if (a === 'toggle') player.toggle();
    else if (a === 'next') player.next();
    else if (a === 'prev') player.prev();
    else if (a === 'shuffle') player.toggleShuffle();
    else if (a === 'repeat') player.cycleRepeat();
    else if (a === 'like' && player.current) toggleLike(player.current);
    else if (a === 'queue') {
      if (phoneLayout()) {
        $('#fs').classList.contains('open') ? toggleFsQueue() : go('#/queue');
      } else pageToggle('queue');
    } else if (a === 'mute') {
      if (player.volume > 0) {
        prefs.prevVolume = player.volume;
        player.setVolume(0);
      } else player.setVolume(prefs.prevVolume || 1);
      if (!ctl) {
        prefs.volume = player.volume;
        savePrefs();
      }
    } else if (a === 'lyrics') {
      if ($('#fs').classList.contains('open')) toggleFsLyrics();
      else pageToggle('lyrics');
    } else if (a === 'viz') {
      const fsOpen = $('#fs').classList.contains('open');
      const cur = prefs.viz || 'off';
      if (!fsOpen) {
        if (cur === 'off') prefs.viz = prefs.vizLast || 'horizon';
        openFs(true);
        setViz(prefs.viz);
      } else {
        const next = VIZ_MODES[(VIZ_MODES.indexOf(cur) + 1) % VIZ_MODES.length];
        if (next !== 'off') prefs.vizLast = next;
        setViz(next);
        toast(t('viz_' + next) + (next !== 'off' && player.current?.ext && !streams(player.current) ? ' · ' + t('vizPlatform') : ''));
      }
    } else if (a === 'open-fs') openFs(true);
    else if (a === 'close-fs') openFs(false);
    else if (a === 'chill') openChill();
    else if (a === 'menu' && player.current) trackMenu(b, player.current, {});
    else if (a === 'share' && player.current) shareTrack(player.current);
    e.stopPropagation();
  });
  document.addEventListener('input', (e) => {
    if (e.target.classList.contains('seek')) {
      seeking = true;
      const s = e.target;
      s._px = undefined; // drawn by hand now: the next clock tick draws it again
      setP(s, (s.value / s.max) * 100 + '%');
      document.querySelectorAll('.t-pos').forEach((x) => (x.textContent = fmtTime(Number(s.value))));
    }
    if (e.target.classList.contains('vol')) {
      setP(e.target, Number(e.target.value) * 100 + '%');
      player.setVolume(Number(e.target.value));
      if (!ctl) {
        prefs.volume = player.volume;
        savePrefs();
      }
    }
  });
  // the bar is only redrawn when it moves on screen, so its stored value can lag behind the song: before the
  // keyboard steps it (focus, arrow keys), it takes the real position
  const seekSync = (e) => {
    const s = e.target;
    if (!s.classList?.contains('seek') || seeking) return;
    // quick key presses in a row step on from the slider itself: a late clock report from an outside player
    // (YouTube, Spotify Connect) must not pull the next step back to the old spot
    if (e.type === 'keydown') {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) return;
      const recent = Date.now() - (s._kat || 0) < 2500;
      s._kat = Date.now();
      if (recent) return;
    }
    const d = player.duration || player.current?.duration || 0;
    s.max = d || 1;
    s.value = Math.min(player.position, d || player.position);
  };
  document.addEventListener('focusin', seekSync);
  document.addEventListener('keydown', seekSync, true);
  document.addEventListener('change', (e) => {
    if (e.target.classList.contains('seek')) {
      player.seek(Number(e.target.value));
      seeking = false;
    }
  });
  bindSwipe('#fs-cover', '.cover');
  bindSwipe('#mini', '.np-text');
  // an artist name in the big player: put the player away and open the artist
  document.addEventListener('click', (e) => {
    const l = e.target.closest('#fs a.alink');
    if (!l) return;
    e.preventDefault();
    const href = l.getAttribute('href');
    // closing goes back in the history first; the artist page opens once that step is done
    if (history.state?.fs) addEventListener('popstate', () => setTimeout(() => (location.hash = href), 0), { once: true });
    else setTimeout(() => (location.hash = href), 0);
    openFs(false);
  });
  document.addEventListener('click', (e) => {
    const mini = e.target.closest('#mini');
    if (!mini || !player.current || e.target.closest('button, [data-devsheet]') || mini.dataset.swiped) return;
    // phone: a tap anywhere on the small player opens the big one (the artist too, it is tiny there)
    if (phoneLayout()) return void (e.preventDefault(), openFs(true));
    // desktop: the cover or the song name open the big player, the artist name opens the artist
    if (e.target.closest('a.alink')) return;
    if (e.target.closest('#np-cover, #np-title, .np-text')) openFs(true);
  });
  player.addEventListener('change', renderPlayer);
  podBindPlayer();
  // a song that only came back paused after a restart is not played yet: it counts once it starts
  player.addEventListener('change', () => !remoteEmitting && !ctl && !player.dormant && rememberPlay(player.current));
  player.addEventListener('change', () => !remoteEmitting && !ctl && !player.dormant && unhideRecent(player.current));
  player.addEventListener('state', renderState);
  player.addEventListener('state', paintPlayButtons);
  player.addEventListener('change', paintPlayButtons);
  player.addEventListener('state', miniVizSync);
  player.addEventListener('change', () => chill && chillMeta());
  player.addEventListener('state', roomIdle);
  // a speaker display follows its own player: big player or room while a song is there, standby without
  player.addEventListener('change', () => !remoteEmitting && dispSync());
  player.addEventListener('change', () => !remoteEmitting && setTimeout(presenceTick, 800));
  player.addEventListener('change', discordSync);
  player.addEventListener('state', discordSync);
  player.addEventListener('time', discordSeekCheck);
  player.addEventListener('state', () => { if (remoteEmitting) return; clearTimeout(window.__presT); window.__presT = setTimeout(presenceTick, 600); });
  player.addEventListener('state', () => {
    if (!chill) return;
    // the new song waits silently until its record is down: an engine that starts on its own is stopped again
    if (chill.hold != null && player.playing) player.pause();
    chillMeta();
  });
  player.addEventListener('change', miniVizSync);
  document.addEventListener('visibilitychange', miniVizSync);
  player.addEventListener('time', renderTime);
  player.addEventListener('time', syncLyrics);
  player.addEventListener('error', () => toast(player.lastError && t(player.lastError) !== player.lastError ? t(player.lastError) : t('error'), 'err'));
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
    // in the setup tour Space presses the focused button (the Discord choice, Next …)
    if (e.code === 'Space' && state.route === 'welcome' && e.target.closest('button, a, [role="radio"]')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      player.toggle();
    } else if (e.code === 'ArrowRight' && e.altKey) player.next();
    else if (e.code === 'ArrowLeft' && e.altKey) player.prev();
    else if (e.key === 'Escape') {
      closeMenu();
      openFs(false);
      if (!closeSetSub(true)) closeSettings();
    }
  });
}
/** The small visualizer in the mini player: runs while a song plays and the big player is closed. */
function miniVizSync() {
  if (!player) return;
  if (!viz) viz = new Visualizer(player);
  if (!miniViz) miniViz = new MiniViz(player, viz);
  const box = $('#player');
  if (!box) return;
  miniViz.attach(box);
  const mode = gPure() ? 'off' : miniVizMode(prefs.miniViz || 'off'); // off until chosen (setup or settings)
  miniViz.setMode(mode);
  const run = mode !== 'off' && player.playing && !document.hidden && !$('#fs').classList.contains('open');
  if (run) {
    // Android: the player starts handing over a copy of its sound (no permission needed)
    if (!miniViz.running && !viz.running) player.startViz();
    miniViz.start();
  } else {
    miniViz.stop();
    // the chillscreen keeps reading the sound for its dots, beat and speakers
    if (!viz.running && !chill) player.stopViz();
    // let the bars fall instead of freezing
    if (mode !== 'off' && miniViz.canvas) miniViz.canvas.getContext('2d').clearRect(0, 0, miniViz.canvas.width, miniViz.canvas.height);
  }
}
function vizSync() {
  if (!player) return;
  if (!viz) viz = new Visualizer(player);
  viz.attach($('#fs-cover'));
  const on = (!gPure() || isDisplay()) && $('#fs').classList.contains('open') && (prefs.viz || 'off') !== 'off';
  viz.setMode(on ? prefs.viz : 'off');
  if (on) {
    if (!viz.running) player.startViz();
    viz.start();
  } else {
    viz.stop();
    // the small one takes over first, so the sound reading is not switched off and on again in between
    miniVizSync();
    if (!miniViz?.running && !chill) player.stopViz();
  }
  miniVizSync();
}
function setViz(mode) {
  prefs.viz = mode;
  savePrefs();
  vizSync();
  fsButtons();
  const sel = $('#vizmode');
  if (sel) sel.value = mode;
}
document.addEventListener('change', (e) => {
  if (e.target.id !== 'vizmode') return;
  if (e.target.value !== 'off') prefs.vizLast = e.target.value;
  setViz(e.target.value);
});
// Big player: the cover takes the free space between the top bar and the title, never more, and on wide
// screens the title, line and buttons are exactly as wide as the cover, so everything lines up in every theme.
let fsFit = null;
function fitFsCover() {
  const box = $('#fs-cover');
  const fs = $('#fs');
  if (!box || !fs) return;
  const r = box.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const cap = !phoneLayout() ? innerHeight * 0.52 : Infinity;
  fs.style.setProperty('--cov', Math.max(140, Math.floor(Math.min(r.width, r.height, cap))) + 'px');
}
function watchFsCover() {
  fsFit?.disconnect();
  const box = $('#fs-cover');
  if (!box || !window.ResizeObserver) return;
  fsFit = new ResizeObserver(() => fitFsCover());
  fsFit.observe(box);
}
function openFs(open, fromHistory = false, animate = true) {
  const was = $('#fs').classList.contains('open');
  $('#fs').classList.toggle('open', open);
  // Liquid Glass: the big player grows out of the mini player and melts back into it
  // a failed morph must never stop the history bookkeeping below
  if (open !== was) {
    try {
      if (animate) fsMorph($('#fs'), open, $('.player'));
      else fsStop($('#fs'));
    } catch (e) { console.warn('fsMorph', e); }
  }
  // the big player's bar and times are not kept up to date while it is closed (see renderTime)
  if (open) renderTime();
  if (open) fitFsCover();
  if (open) playerMarquees();
  snowCover();
  vizSync();
  if (!open) $('#fs-queue').classList.remove('open', 'full');
  if (!open) $('#fs-lyrics').classList.remove('open', 'full');
  fsButtons();
  paintBars();
  placeStage();
  setTimeout(placeStage, 350);
  if (open && !was) history.pushState({ ...(history.state || {}), fs: 1 }, '');
  // closed by a button, a swipe or a key: take back its history entry too, so the next back press is not a dead one
  if (!open && was && !fromHistory && history.state?.fs) history.back();
}
// ---------- chillscreen: the room from the website, with its camera moves, around the song that plays ----------
let chill = null;
// on unless switched off in the settings (an old false only comes from the switch); Pure Green hides it
const CHILL_SCENES = ['auto', 'golden', 'rain', 'blue', 'fire', 'snow'];
const SCENE_ICON = { auto: 'clock', golden: 'sun', rain: 'rain', blue: 'dusk', fire: 'flame', snow: 'snow' };
function chillOn() { return (prefs.chill ?? true) && !gPure(); }
function chillSync() {
  const b = $('#fs-chill');
  const on = chillOn();
  if (b) b.hidden = !on;
  if (!on && chill) closeChill();
  if (!on) roomDrop();
  else roomIdle();
}
const chillCover = () => $('#fs-cover img')?.src || $('#np-cover img')?.src || '';
// once the room is likely to open (pointer, focus or touch on the room button): its modules (room.js → Babylon.js →
// Babylon's chunks) are fetched side by side ahead of time instead of one after the other on the click; not on data saver
let roomPreloaded = false;
// a room built ahead of time but not on screen gives its graphics memory back after ten minutes (built again on use)
let roomParkT = 0;
function roomPreload() {
  if (roomPreloaded || navigator.connection?.saveData || !chillOn()) return;
  roomPreloaded = true;
  const add = (u) => { const l = document.createElement('link'); l.rel = 'modulepreload'; l.href = new URL(u, import.meta.url).href; document.head.appendChild(l); };
  add('./room.js');
  add('../vendor/babylon/babylon.js');
  // the chunks Babylon imports right away (written next to the build; missing after a rebuild, then they load on the click)
  fetch(new URL('../vendor/babylon/preload.json', import.meta.url)).then((r) => (r.ok ? r.json() : [])).then((l) => l.forEach((c) => add('../vendor/babylon/' + c))).catch(() => {});
}
// pointer, focus or touch on the room button: its modules come in. The room itself is only built when the pointer rests on
// the button for a moment or it is pressed (a mouse passing on its way to the menu next to it builds nothing); on a tap the
// chill screen builds it anyway
const ROOM_PARK_MS = 10 * 60 * 1000;
let roomHoverT = 0;
const roomHintBuild = () => {
  roomHoverT = 0;
  const btn = $('#fs-chill');
  // the button went away under a resting mouse (big player closed, shell rebuilt): nothing to build for
  if (!btn || btn.hidden || !$('#fs')?.classList.contains('open') || !btn.matches(':hover')) return;
  if (chill || !player?.current || !roomKeepOk()) return;
  if (roomKept) {
    // pointed at again while parked: it stays for another while
    if (!roomKept.owner) { const k = roomKept; clearTimeout(roomParkT); roomParkT = setTimeout(() => { if (roomKept === k && !k.owner) roomDrop(); }, ROOM_PARK_MS); }
    return;
  }
  const k = roomPrep();
  // pointed at but never opened: freed again after a while
  clearTimeout(roomParkT);
  roomParkT = setTimeout(() => { if (roomKept === k && !k.owner) roomDrop(); }, ROOM_PARK_MS);
};
const roomHint = (e) => {
  if (!e.target.closest?.('#fs-chill')) return;
  roomPreload();
  if (e.type === 'pointerdown' && e.pointerType === 'mouse' && e.button === 0) return void (clearTimeout(roomHoverT), roomHintBuild());
  if (e.type === 'pointerover' && e.pointerType === 'mouse' && !roomHoverT) roomHoverT = setTimeout(roomHintBuild, 220);
};
document.addEventListener('pointerover', roomHint, { passive: true });
document.addEventListener('pointerdown', roomHint, { passive: true });
document.addEventListener('pointerout', (e) => {
  if (roomHoverT && e.target.closest?.('#fs-chill') && !e.relatedTarget?.closest?.('#fs-chill')) { clearTimeout(roomHoverT); roomHoverT = 0; }
}, { passive: true });
document.addEventListener('touchstart', roomHint, { passive: true });
document.addEventListener('focusin', roomHint);
function chillShow(m) {
  if (!chill || !m) return;
  chill.last = m;
  const ti = chill.el.querySelector('.ch-title'), ar = chill.el.querySelector('.ch-artist');
  ti.textContent = m.title;
  // phone like Spotify: every artist on its own link, long lines run in a loop; desktop stays as it is
  if (matchMedia(PHONE_MQ).matches && m.links) ar.innerHTML = m.links; else ar.textContent = m.artist;
  chill.el.querySelector('.ch-cover').innerHTML = m.src ? `<img src="${esc(m.src)}" alt="">` : '';
  chill.room?.setSong?.({ title: m.title, artist: m.artist, cover: m.src });
  requestAnimationFrame(() => { spotMarquee(ti); spotMarquee(ar); });
}
addEventListener('resize', () => chill?.last && chillShow(chill.last));
// the room is decorated with what plays next: crate, CDs, shelf and the wall show the upcoming covers
function chillDecor() {
  const q = player.queue || [], i = player.index;
  const up = [...q.slice(i + 1), ...q.slice(0, Math.max(0, i))].filter((x) => x && x.id != null && x.has_cover !== false).slice(0, 16);
  // covers for the room, and the artist + title of each for the CD spines (same order)
  const seen = new Set(), urls = [], names = [];
  for (const x of up) { const u = sharpCover(coverUrl(x.id)); if (seen.has(u)) continue; seen.add(u); urls.push(u); names.push({ artist: artistName(x), title: x.title || '' }); }
  const cur = player.current;
  chill?.room?.setDecor(urls.length ? urls : [chillCover()], urls.length ? names : cur ? [{ artist: artistName(cur), title: cur.title || '' }] : null);
}
const chillNow = (tr) => ({ id: tr.id, title: tr.title || '', artist: artistName(tr), links: artistLinks(tr), src: chillCover() });
function chillMeta() {
  if (!chill) return;
  const tr = player.current;
  chill.el.querySelector('[data-chill="toggle"]').innerHTML = icon(player.playing || chill.hold != null ? 'pause' : 'play');
  if (!tr) return;
  const m = chillNow(tr);
  if (!chill.room) { chill.first = m; chill.id = m.id; chillShow(m); return; }
  chillDecor();
  // a new song: the record change runs completely, the title switches once the new record spins
  if (m.id !== chill.id && m.src) {
    chill.id = m.id; chill.meta[chill.room.next(m.src)] = m;
    // and the song itself only starts when the needle is down
    // (not while the screen is off or the app is in the background: no frames run there, so the song would wait forever)
    if (!document.hidden) { chill.hold = m.id; if (player.playing) player.pause(); }
  }
}
// the record of the held song is down: now it plays, from the start
// screen locked or app in the background while a song waits for its record: let it play right away
document.addEventListener('visibilitychange', () => { if (document.hidden && chill?.hold != null) chillRelease(); });
function chillRelease(m) {
  if (!chill || chill.hold == null || (m && m.id !== chill.hold)) return;
  chill.hold = null;
  if (player.position > 1) player.seek(0);
  player.play();
}
async function openChill() {
  if (chill || !player.current) return;
  const el = document.createElement('div');
  el.className = 'chill';
  el.innerHTML = `<canvas></canvas><div class="ch-ui"><button class="icon-btn ch-close" data-chill="close" title="${t('close')}">${icon('close')}</button><button class="icon-btn ch-pin" data-chill="pin" title="${t('chillPin')}" aria-label="${t('chillPin')}"></button><button class="icon-btn ch-scene" data-chill="scene" title="${t('chillScene')}" aria-label="${t('chillScene')}"></button><span class="ch-scene-name" aria-live="polite"></span>
    <div class="ch-np"><div class="ch-cover"></div><div class="ch-meta"><b class="ch-title"></b><span class="ch-artist"></span></div>
    <div class="ch-ctl"><button class="icon-btn" data-chill="prev">${icon('prev')}</button><button class="icon-btn ch-play" data-chill="toggle"></button><button class="icon-btn" data-chill="next">${icon('next')}</button></div></div></div>`;
  document.body.appendChild(el);
  chill = { el, room: null, hide: 0, lock: null, meta: [], id: player.current.id };
  snowCover();
  const room = chill; // this room, taken before any await
  const pinSync = () => { const on = !!prefs.chillPin; el.classList.toggle('pinned', on); const b = el.querySelector('.ch-pin'); b.innerHTML = icon('pin'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); };
  pinSync();
  // light scene: the button shows the current choice, a tap moves on to the next one and names it for a moment
  const sceneBtn = () => { const b = el.querySelector('.ch-scene'); b.innerHTML = icon(SCENE_ICON[prefs.chillScene] || 'clock'); b.title = `${t('chillScene')}: ${t('scene_' + (prefs.chillScene || 'auto'))}`; b.setAttribute('aria-label', b.title); };
  sceneBtn();
  chillMeta();
  const wake = () => { el.classList.remove('calm'); clearTimeout(chill?.hide); if (chill) chill.hide = setTimeout(() => el.classList.add('calm'), 3500); };
  el.addEventListener('pointermove', wake);
  el.addEventListener('pointerdown', wake);
  el.addEventListener('click', (e) => {
    // an artist link: leave the room, then open the artist
    const al = e.target.closest('a.alink');
    if (al) { e.preventDefault(); const href = al.getAttribute('href'); closeChill(); setTimeout(() => { location.hash = href.replace(/^#/, ''); }, 150); return; }
    const b = e.target.closest('[data-chill]');
    if (!b) return;
    const k = b.dataset.chill;
    if (k === 'close') closeChill();
    else if (k === 'pin') { prefs.chillPin = !prefs.chillPin; savePrefs(); pinSync(); }
    else if (k === 'scene') {
      const i = CHILL_SCENES.indexOf(prefs.chillScene || 'auto');
      prefs.chillScene = CHILL_SCENES[(i + 1) % CHILL_SCENES.length]; savePrefs(); sceneBtn();
      chill.room?.setScene?.(prefs.chillScene);
      const n = el.querySelector('.ch-scene-name'); n.textContent = t('scene_' + prefs.chillScene); n.classList.add('show');
      clearTimeout(n._t); n._t = setTimeout(() => n.classList.remove('show'), 2200);
    }
    else if (k === 'toggle') { if (chill.hold != null) { chill.hold = null; chillMeta(); } else player.toggle(); }
    else if (k === 'next') player.next();
    else if (k === 'prev') player.prev();
  });
  wake();
  requestAnimationFrame(() => el.classList.add('open'));
  history.pushState({ ...(history.state || {}), chill: 1 }, '');
  // full screen comes on by itself; the room does not wait for it (the canvas follows its size)
  try { el.requestFullscreen?.({ navigationUI: 'hide' })?.catch?.(() => {}); } catch {}
  if (chill === room) chillAwake(true);
  // the real sound drives the dots, the beat, the speakers and the needles (Android: copied from the player)
  if (chill === room) player.startViz();
  if (chill === room) room.tick = setInterval(() => {
    const r = chill?.room;
    if (!r || document.hidden) return;
    r.setAccent(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#4c8dff');
    r.setPlaying?.(player.playing || player.buffering || chill.hold != null);
    r.setProgress?.(player.position, player.duration || player.current?.duration || 0);
  }, 100);
  await chillBuild(room);
}
// ---------- the room ahead of time: one room is kept off the page. It is built when the pointer rests on the room button
// (chillscreen on, not on data saver, enough memory) and parked when the chillscreen closes, so opening again is instant;
// unused for ten minutes it is freed.
let roomKept = null; // { canvas, ac, ready: Promise<room|null>, room, owner: the open chill screen or null, lang, reduced, lost, failed }
const roomReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const roomFine = () => matchMedia('(pointer: fine)').matches && !matchMedia('(pointer: coarse)').matches;
// parked after closing: not on data saver or with little memory (unknown memory counts as little on phones)
const roomKeepOk = () => chillOn() && !navigator.connection?.saveData && !matchMedia('(prefers-reduced-data: reduce)').matches
  && (navigator.deviceMemory || (roomFine() ? 8 : 0)) >= 4;
// a kept room made for another language or motion setting is built again
function roomStale() {
  const k = roomKept;
  if (k && !k.owner && (k.lang !== prefs.lang || k.reduced !== roomReduced())) roomDrop();
}
matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', roomStale);
const chillAccent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#4c8dff';
/** The kept room, started now if there is none. */
function roomPrep() {
  if (roomKept) return roomKept;
  const k = { canvas: document.createElement('canvas'), ac: new AbortController(), room: null, owner: null, lang: prefs.lang, reduced: roomReduced() };
  roomKept = k;
  k.ready = (async () => {
    const { createTurntable } = await import('./room.js');
    if (k.ac.signal.aborted) return null;
    const r = await createTurntable(k.canvas, {
      accent: chillAccent(), tracks: [{ cover: chillCover() }], center: true, follow: false, manual: true, beatSync: prefs.chillSync || 'beat', scene: prefs.chillScene || 'auto', labels: { nowPlaying: t('nowPlaying') },
      bands: (o) => player.spectrum(o), reduced: k.reduced, signal: k.ac.signal, onLost: (restored) => roomLost(k, restored),
      onTrack: (i) => { if (k.owner && k.owner === chill) { chillShow(chill.meta[i]); chillRelease(chill.meta[i]); } },
    });
    if (!r || k.ac.signal.aborted) {
      r?.dispose();
      if (roomKept === k) roomKept = null;
      return null;
    }
    k.room = r;
    // built ahead of time: its shaders are compiled now, off the page, instead of on the first frame
    if (!k.owner) await r.warm();
    return r;
  })().catch((err) => {
    console.warn('chill', err);
    k.failed = true;
    if (roomKept === k) roomKept = null;
    return null;
  });
  return k;
}
function roomDrop() {
  const k = roomKept;
  if (!k || k.owner) return;
  roomKept = null;
  k.ac.abort();
  k.room?.dispose();
  k.canvas.remove();
}
/** The kept room lost its graphics context and has freed itself; an open chill screen builds a new one or closes. */
function roomLost(k, restored) {
  k.lost = true;
  k.room = null;
  if (roomKept === k) roomKept = null;
  if (k.owner && k.owner === chill) chillLost(k.owner, restored);
}
// The room is no longer built in the background after a song starts: compiling its shaders (above all through ANGLE on
// Windows) held up the graphics process for a second or more, and the whole app stuttered meanwhile. It is built when the
// room button is pointed at or pressed (roomHint, chillBuild). Only a stale kept room is thrown away here.
function roomIdle() {
  roomStale();
}
// a parked room gives its graphics memory back after a while in the background
let roomHiddenT = 0;
document.addEventListener('visibilitychange', () => {
  clearTimeout(roomHiddenT);
  if (document.hidden) roomHiddenT = setTimeout(roomDrop, 10 * 60 * 1000);
  else roomIdle();
});

/** Puts the kept room into the open chill screen `room` (built now if there is none yet, or again after a lost
 *  graphics context). The loader stays until the room has drawn; closing meanwhile leaves it to finish off the page. */
async function chillBuild(room) {
  const el = room.el;
  roomStale();
  const k = roomPrep();
  k.owner = room;
  room.kept = k;
  el.querySelector('canvas').replaceWith(k.canvas);
  const r = await k.ready;
  if (chill !== room || k.owner !== room) return;
  if (!r) {
    // a lost context is handled by roomLost; anything else means the room cannot be shown here
    if (k.lost) return;
    toast(t('error'));
    closeChill();
    return;
  }
  room.room = r;
  r.setAccent(chillAccent());
  r.setBeatSync?.(prefs.chillSync || 'beat');
  r.setScene?.(prefs.chillScene || 'auto');
  // the song that plays now goes on the record right away (it may have changed since the room was built or parked;
  // the same cover again changes nothing)
  const now = player.current;
  const m = now ? chillNow(now) : room.last || room.first;
  if (m) {
    if (m.src) r.setCover(m.src);
    room.meta = [];
    room.meta[r.track] = m;
    r.setSong?.({ title: m.title, artist: m.artist, cover: m.src });
    room.id = m.id;
  }
  chillMeta();
  chillDecor();
  el.classList.add('ready');
}
/** The graphics context of the room was lost (the room has freed itself): back → build it again, else close. */
function chillLost(room, restored) {
  if (chill !== room) return;
  room.room = null;
  chillRelease(); // a song waiting for its record plays now
  if (!restored) { toast(t('chillLost')); closeChill(); return; }
  room.el.classList.remove('ready');
  chillBuild(room);
}
function closeChill(fromHistory) {
  const c = chill;
  if (!c) return;
  chillRelease();
  if (!viz?.running && !miniViz?.running) player.stopViz();
  chill = null;
  snowCover();
  clearInterval(c.tick); clearTimeout(c.hide);
  chillAwake(false, c);
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  c.el.classList.remove('open');
  setTimeout(() => { roomPark(c); c.el.remove(); }, 380);
  if (!fromHistory && history.state?.chill) history.back();
}
/** After the chill screen `c` closed: its room waits off the page for the next time (or is freed when that is not wanted). */
function roomPark(c) {
  const k = c.kept;
  if (!k || k.owner !== c) return;
  k.owner = null;
  k.canvas.remove();
  if (roomKept !== k) { k.ac.abort(); k.room?.dispose(); return; }
  if (!roomKeepOk()) return void roomDrop();
  clearTimeout(roomParkT);
  roomParkT = setTimeout(() => { if (roomKept === k && !k.owner) roomDrop(); }, ROOM_PARK_MS);
}
/** The screen stays on while the room is open: Android and the desktop app natively (the page is plain
 *  http there, where the browser's wake lock does not exist), a browser through its wake lock. */
function chillAwake(on, c = chill) {
  try { window.MusikAndroid?.keepAwake?.(on); } catch {}
  try { window.musikDesktop?.awake?.(on); } catch {}
  if (!on) { try { c?.lock?.release(); } catch {} if (c) c.lock = null; return; }
  const room = c;
  navigator.wakeLock?.request('screen').then((lock) => {
    // the room was closed while the lock was asked for: give it back at once
    if (room && chill === room && !room.lock) {
      room.lock = lock;
      // the browser lets go of it when the tab is hidden: forget it, so coming back asks again
      lock.addEventListener?.('release', () => { if (room.lock === lock) room.lock = null; });
    } else lock.release().catch(() => {});
  }).catch(() => {});
}
// the browser drops its wake lock when the tab is hidden: ask again when the room is back in view
document.addEventListener('visibilitychange', () => { if (!document.hidden && chill && !chill.lock) chillAwake(true); });
addEventListener('popstate', () => chill && closeChill(true));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && chill) closeChill(); });
// phone: drag the big player down to put it away, drag the small player up to open it. The player follows the finger.
(() => {
  let d = null;
  const fs = () => $('#fs');
  document.addEventListener('pointerdown', (e) => {
    d = null;
    if (e.pointerType === 'mouse' || !phoneLayout() || !player?.current) return;
    const f = fs();
    if (!f) return;
    const open = f.classList.contains('open');
    if (open ? !e.target.closest('#fs') || e.target.closest('input, .fs-queue, .fs-lyrics, .menu') : !e.target.closest('#player') || e.target.closest('input')) return;
    d = { id: e.pointerId, y0: e.clientY, x0: e.clientX, open, on: false, y: 0, t: performance.now(), ly: e.clientY, v: 0 };
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    const dy = e.clientY - d.y0, dx = e.clientX - d.x0;
    if (!d.on) {
      if (Math.abs(dy) < 12 && Math.abs(dx) < 12) return;
      if (Math.abs(dx) > Math.abs(dy) || (d.open ? dy < 0 : dy > 0)) return void (d = null);
      d.on = true;
      const f = fs();
      f.classList.add('dragging');
      if (!d.open) placeStage();
    }
    const now = performance.now();
    d.v = (e.clientY - d.ly) / Math.max(1, now - d.t);
    d.ly = e.clientY; d.t = now;
    d.y = d.open ? Math.max(0, dy) : Math.max(0, innerHeight + dy);
    fs().style.transform = `translateY(${d.y}px)`;
  }, true);
  const up = (e) => {
    if (!d || e.pointerId !== d.id) return;
    const g = d;
    d = null;
    if (!g.on) return;
    const f = fs();
    const moved = g.open ? g.y : innerHeight - g.y;
    const go = g.open ? (moved > 130 || g.v > 0.5) && g.v > -0.3 : (moved > 90 || g.v < -0.5) && g.v < 0.3;
    const want = g.open ? !go : go; // open afterwards?
    f.classList.remove('dragging');
    f.classList.add('settling');
    f.style.transform = want ? 'translateY(0)' : 'translateY(100%)';
    // the tap that ends the drag must not press what is under the finger
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    document.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', stop, true), 350);
    setTimeout(() => {
      f.classList.remove('settling');
      f.style.transform = '';
      // the swipe already moved the player there, so no Liquid Glass morph on top of it
      if (want !== f.classList.contains('open')) openFs(want, false, false);
    }, 260);
  };
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', up, true);
})();
function toggleFsQueue() {
  const q = $('#fs-queue');
  $('#fs-lyrics').classList.remove('open', 'full');
  q.classList.toggle('open');
  if (!q.classList.contains('open')) q.classList.remove('full');
  if (q.classList.contains('open')) q.innerHTML = queueHtml();
  fsButtons();
}
/* Queue and lyrics are a sheet like on Spotify: a grip on top, pulled up it fills the screen, pulled down it gets small again.
   Small, the sheet does not scroll; trying to scroll it makes it big, and big it scrolls. */
(() => {
  const sheet = (el) => el?.closest?.('#fs-queue, #fs-lyrics');
  const setFull = (el, on) => {
    if (el.classList.contains('full') === on) return;
    el.classList.toggle('full', on);
    if (!on) el.scrollTop = 0;
    setTimeout(paintBars, 320);
    navigator.vibrate?.(8);
  };
  const close = (el) => {
    el.classList.remove('open', 'full');
    fsButtons();
  };
  // the sheet follows the finger: top edge while growing or shrinking, a slide down while closing; on release it springs to its place
  let t = null;
  const drag = (el, top, slide) => {
    el.style.transition = 'none';
    el.style.top = top == null ? '' : top + 'px';
    el.style.transform = slide ? `translateY(${slide}px)` : '';
  };
  const release = (el) => {
    el.style.transition = el.style.top = el.style.transform = '';
  };
  document.addEventListener('touchstart', (e) => {
    const el = sheet(e.target);
    if (!el || !el.classList.contains('open')) return (t = null);
    const r = el.getBoundingClientRect();
    const host = el.offsetParent?.getBoundingClientRect().top || 0;
    t = { el, y: e.touches[0].clientY, top0: r.top - host, grip: e.touches[0].clientY - r.top < 34, top: el.scrollTop <= 0, full: el.classList.contains('full'), moved: false, dy: 0 };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!t) return;
    const dy = e.touches[0].clientY - t.y;
    const minTop = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-t')) || 0;
    if (!t.full) {
      // small: never scrolls, the finger moves the sheet (up = bigger, down = away)
      if (e.cancelable) e.preventDefault();
      t.moved = true; t.dy = dy;
      if (dy < 0) drag(t.el, Math.max(minTop, t.top0 + dy * 1.15), 0);
      else drag(t.el, null, dy);
    } else if ((t.grip || t.top) && (t.moved || dy > 6)) {
      // big and at the top: pulling down brings it back down with the finger
      if (e.cancelable) e.preventDefault();
      t.moved = true; t.dy = dy;
      t.el.style.transition = 'none';
      t.el.style.setProperty('top', Math.max(minTop, t.top0 + Math.max(0, dy)) + 'px', 'important');
    }
  }, { passive: false });
  const end = () => {
    if (!t) return;
    const { el, dy, moved, full } = t;
    t = null;
    if (!moved) return;
    // one frame with the release transition set, then the class change animates from where the finger left the sheet
    if (!full) {
      if (dy < -40) { release(el); setFull(el, true); }
      else if (dy > 90) { release(el); close(el); }
      else release(el);
    } else if (dy > 90) { release(el); setFull(el, false); }
    else release(el);
  };
  document.addEventListener('touchend', end, { passive: true });
  document.addEventListener('touchcancel', end, { passive: true });
  // mouse: the wheel on a small sheet makes it big, the grip switches between small and big
  document.addEventListener('wheel', (e) => {
    const el = sheet(e.target);
    if (!el || !el.classList.contains('open')) return;
    if (!el.classList.contains('full')) {
      e.preventDefault();
      if (e.deltaY > 0) setFull(el, true);
    } else if (e.deltaY < -30 && el.scrollTop <= 0) { e.preventDefault(); setFull(el, false); }
  }, { passive: false });
  document.addEventListener('click', (e) => {
    const el = sheet(e.target);
    if (!el || !el.classList.contains('open') || e.target.closest('button, a, input, .row, .lyrics p')) return;
    if (e.clientY - el.getBoundingClientRect().top < 34) setFull(el, !el.classList.contains('full'));
  });
})();
addEventListener('popstate', () => {
  // back from a layer above the big player (chillscreen) lands on its entry again: it stays open then
  if ($('#fs')?.classList.contains('open') && !history.state?.fs) openFs(false, true);
});

// Android back button
window.musikBack = () => {
  // a menu sheet lies above everything, also above a dialog it was opened from
  if ($('.menu.msheet:not(.lg-ghost)')) return closeMenu(), true;
  // the dialog on top closes the way its own close button does (the crop dialog still answers and frees its picture)
  const wraps = document.querySelectorAll('.modal-wrap');
  const top = wraps[wraps.length - 1];
  if (top) {
    const x = top.querySelector('[data-x]');
    if (x) x.click();
    else top.remove();
    return true;
  }
  if ($('.menu:not(.lg-ghost)')) return closeMenu(), true;
  if ($('#settings').classList.contains('open')) return (closeSetSub(true) || closeSettings()), true;
  if ($('#fs').classList.contains('open')) return openFs(false), true;
  if (location.hash && location.hash !== '#/home') return history.back(), true;
  return false;
};

// ---------- sidebar ----------
async function renderSidebarPlaylists() {
  const box = $('#side-playlists');
  if (!box) return;
  try {
    // playlists and imported playlists, pinned unless taken off the sidebar
    const [lists, imps] = await Promise.all([get('/api/playlists'), get('/api/imports').catch(() => [])]);
    const hidden = new Set(settings.unpinned || []);
    const item = (ref, href, cov, name, sub) =>
      hidden.has(ref) ? '' : `<a href="${href}" class="side-pl" data-ref="${ref}">${coverImg(cov, 'xs')}<span class="spl-t"><b>${esc(name)}</b><small>${sub}</small></span></a>`;
    for (const im of imps) if (im.cover && !im.art) extCovers.set('impc:' + im.id, im.cover);
    // Green writes it like Spotify: "Playlist • owner"
    const g = gOn(), dot = g ? ' • ' : ' · ';
    const all = [
      ...lists.map((p) => ['playlist:' + p.id, () => item('playlist:' + p.id, '#/playlist/' + p.id, artKey('playlist', p.id, p.art) || p.cover_id, p.name, `${t('playlist')}${dot}${g ? esc(ownerName(p.owner) || userName()) : songCount(p.tracks)}`)]),
      ...imps.map((im) => ['import:' + im.id, () => item('import:' + im.id, '#/imported/' + im.id, artKey('import', im.id, im.art) || (im.cover ? 'impc:' + im.id : im.cover_id), im.name, `${im.kept || t('src_' + im.source) === 'src_' + im.source ? t('playlist') : im.source === 'spotify' ? 'Streyn' : t('src_' + im.source)}${dot}${songCount(im.total)}`)])
    ];
    // the yearly top songs below, like Spotify keeps them in the library (no drag, no menu: they are made, not owned)
    const tops = (await loadTopSongs()).map((y) => `<a href="#/topsongs/${y.year}" class="side-pl gen">${coverImg(y.cover, 'xs')}<span class="spl-t"><b>${esc(y.title)}</b><small>${t('playlist')}${dot}${esc(t('forUser', { name: userName() }))}</small></span></a>`);
    box.innerHTML = byPlOrder(all, (x) => x[0]).map((x) => x[1]()).join('') + tops.join('') + (await sidePodcasts());
    box.dataset.sortpl = '';
  } catch {
    box.innerHTML = '';
  }
}

// ---------- own order of playlists: drag them in the sidebar or in the library ----------
// The order is kept in the account settings, so it is the same on every device.
// Playlists without a place yet (new ones) come first, like a new playlist at the top.
function byPlOrder(items, refOf) {
  const pos = new Map((settings.plOrder || []).map((r, i) => [r, i]));
  return items
    .map((x, i) => [x, i])
    .sort((a, b) => {
      const pa = pos.has(refOf(a[0])) ? pos.get(refOf(a[0])) : -1;
      const pb = pos.has(refOf(b[0])) ? pos.get(refOf(b[0])) : -1;
      return pa === pb ? a[1] - b[1] : pa - pb;
    })
    .map((x) => x[0]);
}
function savePlOrder(box) {
  const now = [...box.children].map((c) => c.dataset.ref).filter(Boolean);
  const seen = new Set(now);
  // playlists that are not in this list (hidden ones, imports) keep their places,
  // the slots of the ones in this list are filled in the new order
  const prev = (settings.plOrder || []).filter((r) => r);
  const order = [];
  let k = 0;
  for (const r of prev) order.push(seen.has(r) ? now[k++] : r);
  while (k < now.length) order.push(now[k++]);
  saveSettings({ plOrder: order.filter((r, i) => r && order.indexOf(r) === i) }).catch(() => {});
  if (box.id !== 'side-playlists') renderSidebarPlaylists();
  else if (state.route === 'library' && /tab=playlists/.test(location.hash)) render();
}
{
  let d = null; // { box, el, id, x0, y0, on, touch, armed, timer }
  const items = (box) => [...box.children].filter((c) => c.dataset.ref);
  const flip = (box, move) => {
    const els = items(box);
    const before = new Map(els.map((e) => [e, e.getBoundingClientRect()]));
    move();
    for (const e of els) {
      if (e === d?.el) continue;
      const a = before.get(e), b = e.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (!dx && !dy) continue;
      e.style.transition = 'none';
      e.style.transform = `translate(${dx}px, ${dy}px)`;
      requestAnimationFrame(() => {
        e.style.transition = 'transform 0.18s ease';
        e.style.transform = '';
      });
    }
  };
  const start = () => {
    d.on = true;
    d.el.classList.add('pl-dragging');
    d.box.classList.add('pl-sorting');
    document.body.classList.add('pl-sorting-body');
    navigator.vibrate?.(10);
  };
  const moveTo = (x, y) => {
    const el = d.el;
    el.style.pointerEvents = 'none';
    const under = document.elementFromPoint(x, y)?.closest('[data-ref]');
    el.style.pointerEvents = '';
    // keep the list scrolling when the finger is at its edge
    const sc = d.box.closest('.side, #content, .side-pls') || d.box;
    const r = sc.getBoundingClientRect();
    if (y < r.top + 40) sc.scrollTop -= 10;
    else if (y > r.bottom - 40) sc.scrollTop += 10;
    if (!under || under === el || under.parentElement !== d.box) return;
    const ur = under.getBoundingClientRect();
    const grid = d.box.classList.contains('libgrid') && getComputedStyle(d.box).display === 'grid';
    const after = grid && ur.height < r.height / 2 && Math.abs(ur.top - el.getBoundingClientRect().top) < 4 ? x > ur.left + ur.width / 2 : y > ur.top + ur.height / 2;
    // already right there
    if ((after && under.nextSibling === el) || (!after && under.previousSibling === el)) return;
    flip(d.box, () => d.box.insertBefore(el, after ? under.nextSibling : under));
  };
  const end = (drop) => {
    if (!d) return;
    clearTimeout(d.timer);
    const x = d;
    d = null;
    if (!x.on) return;
    x.el.classList.remove('pl-dragging');
    x.box.classList.remove('pl-sorting');
    document.body.classList.remove('pl-sorting-body');
    // the click that ends a drag does not open the playlist
    const stop = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    document.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', stop, { capture: true }), 400);
    if (drop) savePlOrder(x.box);
  };
  document.addEventListener('pointerdown', (e) => {
    if (d || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const el = e.target.closest('[data-sortpl] > [data-ref]');
    if (!el) return;
    const touch = e.pointerType !== 'mouse';
    d = { box: el.parentElement, el, id: e.pointerId, x0: e.clientX, y0: e.clientY, on: false, touch, armed: !touch, timer: 0 };
    // finger: hold a moment, then drag. Mouse: just drag.
    if (touch) d.timer = setTimeout(() => d && !d.on && ((d.armed = true), d.el.classList.add('pl-armed')), 380);
  });
  document.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    const far = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
    if (!d.on) {
      if (!d.armed) {
        if (far > 10) end(false); // a scroll, not a drag
        return;
      }
      // past the 10 px at which a held finger no longer counts as a long press for the menu
      if (far < 12) return;
      d.el.classList.remove('pl-armed');
      start();
    }
    if (document.querySelector('.menu:not(.lg-ghost)')) closeMenu();
    e.preventDefault();
    moveTo(e.clientX, e.clientY);
  });
  // while a finger drags, the page must not scroll
  document.addEventListener('touchmove', (e) => {
    if (d && (d.on || d.armed)) e.preventDefault();
  }, { passive: false });
  document.addEventListener('pointerup', (e) => {
    if (!d || e.pointerId !== d.id) return;
    d.el.classList.remove('pl-armed');
    end(true);
  });
  document.addEventListener('pointercancel', () => {
    if (!d) return;
    d.el.classList.remove('pl-armed');
    end(true);
  });
  // no browser drag image for links and pictures while sorting
  document.addEventListener('dragstart', (e) => {
    if (e.target.closest?.('[data-sortpl]')) e.preventDefault();
  });
}

async function saveImportAsPlaylist(id) {
  const r = await post(`/api/imports/${id}/playlist`);
  renderSidebarPlaylists();
  toast(t('savedImportAsPlaylist', { name: r.name, n: r.tracks }));
  if (state.route === 'imported' || state.route === 'library') render();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-saveimp]');
  if (b) saveImportAsPlaylist(Number(b.dataset.saveimp)).catch((err) => toast(errorText(err)));
});
// ---------- own covers (zoom and crop in the app, stored on the server) ----------
function artKey(kind, id, v) {
  if (!v) return null;
  const k = `art:${kind}:${id}`;
  extCovers.set(k, `${conn.server}/api/art/${kind}/${id}?t=${conn.token}&v=${v}`);
  return k;
}
/** Phones and tablets can take the cover with the camera right away. */
const touchCam = () => matchMedia('(pointer: coarse)').matches;
function pickImage(camera = false) {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    if (camera) inp.capture = 'environment';
    inp.onchange = () => res(inp.files[0] || null);
    inp.addEventListener('cancel', () => res(null));
    inp.click();
  });
}
/** Crop step: the whole photo with a square cut-out, the rest dimmed. Drag to move, wheel / slider / pinch to zoom.
 *  Resolves with a 640×640 JPEG blob or null. */
function cropImage(file) {
  return new Promise((res) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => (URL.revokeObjectURL(url), toast(t('badImage'), 'err'), res(null));
    img.onload = () => {
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      wrap.innerHTML = `<div class="modal crop"><div class="modal-head"><h2>${t('cropTitle')}</h2><button class="icon-btn" data-x title="${t('close')}">${icon('close')}</button></div>
        <div class="crop-box wide"><canvas role="img" aria-label="${t('cropHint')}"></canvas></div>
        <label class="crop-zoom">${icon('minus')}<input type="range" min="1" max="4" step="0.01" value="1" aria-label="${t('zoom')}">${icon('plus')}</label>
        <p class="muted small">${t('cropHint')}</p>
        <div class="modal-actions"><button class="btn" data-x>${t('cancel')}</button><button class="btn primary" data-ok>${t('usePhoto')}</button></div></div>`;
      document.body.appendChild(wrap);
      const cv = wrap.querySelector('canvas');
      const g = cv.getContext('2d');
      const zoomEl = wrap.querySelector('input');
      // the stage has the photo's shape, so at zoom 1 all of it is in view; the square spans its short side
      const L = 760, ar = Math.min(2, Math.max(0.5, img.width / img.height));
      const W = Math.round(ar >= 1 ? L : L * ar), H = Math.round(ar >= 1 ? L / ar : L);
      const S = Math.min(W, H), OUT = 640;
      cv.width = W;
      cv.height = H;
      cv.parentElement.style.aspectRatio = `${W} / ${H}`;
      // never taller than the screen leaves room for: the buttons stay reachable on a landscape phone
      cv.parentElement.style.width = `min(100%, calc((100dvh - 290px) * ${W / H}))`;
      const base = S / Math.min(img.width, img.height); // the photo fills the square at zoom 1
      let z = 1, cx = img.width / 2, cy = img.height / 2, dragging = false; // centre of the square in photo pixels
      const clamp = () => {
        const half = S / (base * z) / 2;
        cx = Math.min(Math.max(cx, half), img.width - half);
        cy = Math.min(Math.max(cy, half), img.height - half);
      };
      const paint = (ctx, ox, oy, k = 1) => {
        const sc = base * z * k;
        ctx.drawImage(img, ox + (S * k) / 2 - cx * sc, oy + (S * k) / 2 - cy * sc, img.width * sc, img.height * sc);
      };
      const draw = () => {
        clamp();
        g.fillStyle = '#000';
        g.fillRect(0, 0, W, H);
        // the photo stays put while it fits the stage and the square moves over it; zoomed in past the stage
        // the photo follows so the square stays in view
        const sc = base * z, pw = img.width * sc, ph = img.height * sc;
        const px = pw <= W ? (W - pw) / 2 : Math.min(0, Math.max(W - pw, W / 2 - cx * sc));
        const py = ph <= H ? (H - ph) / 2 : Math.min(0, Math.max(H - ph, H / 2 - cy * sc));
        g.drawImage(img, px, py, pw, ph);
        const MX = Math.round(px + cx * sc - S / 2), MY = Math.round(py + cy * sc - S / 2);
        // outside the square: dimmed, the square itself bright with a thin frame
        g.fillStyle = 'rgba(0,0,0,0.6)';
        g.beginPath();
        g.rect(0, 0, W, H);
        g.rect(MX, MY + S, S, -S);
        g.fill('evenodd');
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.lineWidth = 2;
        g.strokeRect(MX + 1, MY + 1, S - 2, S - 2);
        if (dragging) {
          g.strokeStyle = 'rgba(255,255,255,0.35)';
          g.lineWidth = 1;
          g.beginPath();
          for (const f of [1 / 3, 2 / 3]) {
            g.moveTo(MX + S * f, MY);
            g.lineTo(MX + S * f, MY + S);
            g.moveTo(MX, MY + S * f);
            g.lineTo(MX + S, MY + S * f);
          }
          g.stroke();
        }
      };
      const setZoom = (nz) => {
        z = Math.min(4, Math.max(1, nz));
        zoomEl.value = z;
        zoomEl.style.setProperty('--p', ((z - 1) / 3) * 100 + '%');
        draw();
      };
      zoomEl.oninput = () => setZoom(Number(zoomEl.value));
      cv.addEventListener('wheel', (e) => (e.preventDefault(), setZoom(z * (e.deltaY < 0 ? 1.08 : 1 / 1.08))), { passive: false });
      const pts = new Map();
      let pinch = 0;
      cv.addEventListener('pointerdown', (e) => (cv.setPointerCapture(e.pointerId), pts.set(e.pointerId, [e.clientX, e.clientY]), (dragging = true), draw()));
      cv.addEventListener('pointermove', (e) => {
        if (!pts.has(e.pointerId)) return;
        const [px, py] = pts.get(e.pointerId);
        pts.set(e.pointerId, [e.clientX, e.clientY]);
        if (pts.size === 2) {
          const [a, b] = [...pts.values()];
          const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          if (pinch) setZoom((z * d) / pinch);
          pinch = d;
          return;
        }
        // the square follows the finger
        const k = W / cv.clientWidth / (base * z);
        cx += (e.clientX - px) * k;
        cy += (e.clientY - py) * k;
        draw();
      });
      const up = (e) => {
        pts.delete(e.pointerId);
        pinch = 0;
        if (!pts.size) (dragging = false), draw();
      };
      cv.addEventListener('pointerup', up);
      cv.addEventListener('pointercancel', up);
      // arrow keys move the square, + and - zoom
      cv.tabIndex = 0;
      cv.addEventListener('keydown', (e) => {
        const step = 24 / (base * z);
        const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (mv) return (e.preventDefault(), (cx += mv[0]), (cy += mv[1]), draw());
        if (e.key === '+' || e.key === '=') return (e.preventDefault(), setZoom(z * 1.1));
        if (e.key === '-') return (e.preventDefault(), setZoom(z / 1.1));
      });
      const close = (v) => (wrap.remove(), URL.revokeObjectURL(url), res(v));
      wrap.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => close(null)));
      wrap.addEventListener('mousedown', (e) => e.target === wrap && close(null));
      wrap.querySelector('[data-ok]').onclick = () => {
        const out = document.createElement('canvas');
        out.width = out.height = OUT;
        const o = out.getContext('2d');
        o.fillStyle = '#000';
        o.fillRect(0, 0, OUT, OUT);
        paint(o, 0, 0, OUT / S);
        out.toBlob((b) => close(b), 'image/jpeg', 0.88);
      };
      setZoom(1);
    };
    img.src = url;
  });
}
/** Second way to a cover: make one from a colour and a symbol or a few letters. Resolves with a JPEG blob or null. */
/** "Create cover" like the original: the cover is a little layout of its own. Background colour or gradient
 *  (the first ones taken from the playlist's covers), a photo in a frame shape, the name as text, stickers and a lens.
 *  Every piece on the cover is grabbed right there: drag to move, mouse wheel or two fingers to resize.
 *  On the desktop the preview sits large on the left and the tools on the right. */
function makeCover(name = '', covers = []) {
  return new Promise((res) => {
    const S = 640;
    const SOLIDS = ['#e9e4da', '#121212', '#f4f4f4', '#e8115b', '#ff6437', '#f59b23', '#ffc862', '#27856a', '#3fbf7f', '#509bf5', '#1e3264', '#8d67ab', '#477d95', '#b49bc8'];
    const GRADS = [['#7a5cff', '#2ec5c0'], ['#ff6fb1', '#ff9a3d'], ['#4c8dff', '#9b7bff'], ['#5fd38d', '#0e5a40'], ['#ff5d5d', '#7a1f4f'], ['#f5d547', '#ff7a3d'], ['#20232b', '#5b6072'], ['#0fa3b1', '#1b2a6b'], ['#e0c3fc', '#8ec5fc'], ['#f093fb', '#f5576c']];
    const FONTS = [
      ['bold', '900', 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', 1],
      ['serif', '700', 'Georgia, "Times New Roman", serif', 1],
      ['mono', '700', 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', 0.82],
      ['narrow', '800', '"Arial Narrow", "Roboto Condensed", "Helvetica Neue", sans-serif', 1.1],
      ['script', '700', '"Brush Script MT", "Segoe Script", "Snell Roundhand", cursive', 1.15],
      ['light', '300', 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', 1]
    ];
    const TCOLORS = ['#ffffff', '#121212', '#e9e4da', '#3fbf7f', '#ffc862', '#ff6437', '#e8115b', '#509bf5', '#8d67ab'];
    // shapes and stickers are drawn from paths in a 0..100 box
    const SHAPES = {
      full: null,
      square: 'M0 0H100V100H0Z',
      circle: 'M50 0A50 50 0 1 1 50 100A50 50 0 1 1 50 0Z',
      rounded: 'M22 0H78Q100 0 100 22V78Q100 100 78 100H22Q0 100 0 78V22Q0 0 22 0Z',
      arch: 'M0 100V50A50 50 0 0 1 100 50V100Z',
      heart: 'M50 92C18 70 0 52 0 30C0 13 13 2 27 2C37 2 45 8 50 16C55 8 63 2 73 2C87 2 100 13 100 30C100 52 82 70 50 92Z',
      star: 'M50 0L62 35L100 38L71 61L80 98L50 77L20 98L29 61L0 38L38 35Z',
      diamond: 'M50 0L100 50L50 100L0 50Z',
      flower: 'M50 0C62 0 68 12 68 22C78 14 92 18 96 30C100 42 90 50 82 54C90 58 100 66 96 78C92 90 78 94 68 86C68 96 62 100 50 100C38 100 32 96 32 86C22 94 8 90 4 78C0 66 10 58 18 54C10 50 0 42 4 30C8 18 22 14 32 22C32 12 38 0 50 0Z'
    };
    const STICKERS = [
      ['heart', SHAPES.heart, '#e8115b'],
      ['star', SHAPES.star, '#ffc862'],
      ['spark', 'M50 0C54 30 70 46 100 50C70 54 54 70 50 100C46 70 30 54 0 50C30 46 46 30 50 0Z', '#ffffff'],
      ['bolt', 'M58 0L14 58H46L38 100L86 38H54Z', '#f59b23'],
      ['moon', 'M62 4A48 48 0 1 0 96 64A38 38 0 1 1 62 4Z', '#e9e4da'],
      ['sun', 'M50 22A28 28 0 1 1 50 78A28 28 0 1 1 50 22ZM46 0H54V14H46ZM46 86H54V100H46ZM0 46H14V54H0ZM86 46H100V54H86ZM13 19L19 13L29 23L23 29ZM71 77L77 71L87 81L81 87ZM13 81L23 71L29 77L19 87ZM71 23L81 13L87 19L77 29Z', '#ff9a3d'],
      ['flower', SHAPES.flower, '#b49bc8'],
      ['note', 'M38 8L92 0V66A14 14 0 1 1 80 52V24L50 28V76A14 14 0 1 1 38 62Z', '#3fbf7f'],
      ['disc', 'M50 0A50 50 0 1 1 50 100A50 50 0 1 1 50 0ZM50 40A10 10 0 1 0 50 60A10 10 0 1 0 50 40Z', '#20232b'],
      ['smile', 'M50 0A50 50 0 1 1 50 100A50 50 0 1 1 50 0ZM33 30A7 9 0 1 0 33 48A7 9 0 1 0 33 30ZM67 30A7 9 0 1 0 67 48A7 9 0 1 0 67 30ZM24 60Q50 90 76 60Q50 74 24 60Z', '#ffc862'],
      ['flame', 'M50 0C58 22 86 38 86 66C86 86 70 100 50 100C30 100 14 86 14 66C14 50 24 40 32 34C32 48 38 56 46 58C40 36 44 16 50 0Z', '#ff6437'],
      ['cloud', 'M26 86A24 24 0 0 1 22 38A30 30 0 0 1 78 30A26 26 0 0 1 80 86Z', '#f4f4f4'],
      ['crown', 'M4 28L28 52L50 12L72 52L96 28L86 84H14Z', '#ffc862'],
      ['drop', 'M50 0C68 30 86 48 86 66A36 36 0 1 1 14 66C14 48 32 30 50 0Z', '#509bf5'],
      ['wave', 'M0 40Q12 24 25 40T50 40T75 40T100 40V62Q88 46 75 62T50 62T25 62T0 62Z', '#2ec5c0'],
      ['arrow', 'M0 38H58V14L100 50L58 86V62H0Z', '#ffffff'],
      ['eye', 'M50 20C78 20 96 50 96 50C96 50 78 80 50 80C22 80 4 50 4 50C4 50 22 20 50 20ZM50 34A16 16 0 1 0 50 66A16 16 0 1 0 50 34Z', '#ffffff'],
      ['peace', 'M50 0A50 50 0 1 1 50 100A50 50 0 1 1 50 0ZM46 10A40 40 0 0 0 14 72L46 50ZM54 10V50L86 72A40 40 0 0 0 54 10ZM46 60L19 79A40 40 0 0 0 46 90ZM54 60V90A40 40 0 0 0 81 79Z', '#8d67ab']
    ];
    const FX = ['none', 'fisheye', 'radial', 'grain', 'vignette', 'bw', 'duotone', 'blur'];
    const paths = new Map();
    const path = (d) => paths.get(d) || (paths.set(d, new Path2D(d)), paths.get(d));
    const st = {
      bg: { a: GRADS[0][0], b: GRADS[0][1] },
      img: null, // { im, src, shape, x, y, s, z } x/y = centre, s = size of the frame, z = zoom of the photo inside it
      text: { v: name.trim(), font: 0, size: 1, color: '#ffffff', x: 44, y: S - 44, align: 'left', stack: false, slant: 0, style: 'shadow' },
      stickers: [],
      fx: 'none'
    };
    let tab = 'bg', sel = null; // sel: 'text' | 'img' | sticker index
    const palette = []; // colours of the playlist's covers
    const wide = () => matchMedia('(min-width: 900px), (min-width: 760px) and (pointer: fine)').matches;
    let Z = 1; // scale of the canvas being drawn (shadows do not follow the transform)
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    const TABS = [['bg', 'palette'], ['img', 'image'], ['text', 'abc'], ['stk', 'sparkle'], ['fx', 'eq']];
    wrap.innerHTML = `<div class="modal ce" role="dialog" aria-label="${t('makeCover')}"><div class="ce-top"><button class="btn ghost" data-x>${t('cancel')}</button><h2>${t('makeCover')}</h2><button class="btn primary" data-ok>${t('done')}</button></div>
      <div class="ce-body"><div class="ce-stage"><canvas width="${S}" height="${S}" tabindex="0" aria-label="${t('ce_hint')}"></canvas><p class="ce-hint muted small">${t('ce_hint')}</p></div>
      <div class="ce-side"><div class="ce-tabs" role="tablist">${TABS.map(([k, ic]) => `<button type="button" role="tab" data-tab="${k}">${icon(ic)}<span>${t('ce_' + k)}</span></button>`).join('')}</div>
      <div class="ce-panel"></div></div></div></div>`;
    document.body.appendChild(wrap);
    const cv = wrap.querySelector('canvas');
    const ctx = cv.getContext('2d');
    const panel = wrap.querySelector('.ce-panel');
    const loadImg = (src) => new Promise((ok) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => ok(im); im.onerror = () => ok(null); im.src = src; });
    const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

    // ---- drawing
    const background = (g) => {
      const gr = g.createLinearGradient(0, 0, S, S);
      gr.addColorStop(0, st.bg.a);
      gr.addColorStop(1, st.bg.b);
      g.fillStyle = gr;
      g.fillRect(0, 0, S, S);
    };
    const photo = (g) => {
      const p = st.img;
      if (!p) return;
      const im = p.im;
      if (p.shape === 'full') {
        const base = Math.max(S / im.width, S / im.height) * p.z;
        const w = im.width * base, h = im.height * base;
        // the photo always covers the whole square
        p.x = Math.min(w / 2, Math.max(S - w / 2, p.x));
        p.y = Math.min(h / 2, Math.max(S - h / 2, p.y));
        g.drawImage(im, p.x - w / 2, p.y - h / 2, w, h);
        return;
      }
      const s = p.s, x0 = p.x - s / 2, y0 = p.y - s / 2;
      g.save();
      g.translate(x0, y0);
      g.scale(s / 100, s / 100);
      const shape = path(SHAPES[p.shape]);
      g.save();
      g.shadowColor = 'rgba(0,0,0,.28)';
      g.shadowBlur = 12 * Z;
      g.shadowOffsetY = 4 * Z;
      g.fillStyle = '#000';
      g.fill(shape);
      g.restore();
      g.clip(shape);
      const base = Math.max(100 / im.width, 100 / im.height) * p.z;
      const w = im.width * base, h = im.height * base;
      g.drawImage(im, 50 - w / 2, 50 - h / 2, w, h);
      g.restore();
    };
    const sticker = (g, k, i) => {
      const [, d, color] = STICKERS.find((x) => x[0] === k.k) || STICKERS[0];
      const p = path(d);
      g.save();
      g.translate(k.x, k.y);
      g.rotate(k.r || 0);
      g.scale(k.s / 100, k.s / 100);
      g.translate(-50, -50);
      // a cut-out sticker: white edge and a soft drop shadow
      g.lineJoin = 'round';
      g.shadowColor = 'rgba(0,0,0,.3)';
      g.shadowBlur = 10 * Z;
      g.shadowOffsetY = 3 * Z;
      g.strokeStyle = '#fff';
      g.lineWidth = 9;
      g.stroke(p);
      g.shadowColor = 'transparent';
      g.fillStyle = color;
      g.fill(p, 'evenodd');
      g.restore();
      return i;
    };
    let textBox = null; // where the text sits, for grabbing it
    const lay = (g) => {
      const T = st.text;
      const txt = T.v.trim();
      if (!txt) return null;
      const [, weight, family, k] = FONTS[T.font];
      let px = Math.round(92 * T.size * k);
      const maxW = S - 88;
      g.font = `${weight} ${px}px ${family}`;
      const words = txt.split(/\s+/);
      let lines;
      for (;;) {
        if (T.stack) lines = words.slice();
        else {
          lines = [];
          let cur = '';
          for (const w of words) {
            const tryL = cur ? cur + ' ' + w : w;
            if (g.measureText(tryL).width > maxW && cur) { lines.push(cur); cur = w; } else cur = tryL;
          }
          lines.push(cur);
        }
        const widest = Math.max(...lines.map((l) => g.measureText(l).width));
        if ((widest <= maxW && lines.length * px * 1.02 <= S - 60) || px < 22) break;
        px = Math.round(px * 0.92);
        g.font = `${weight} ${px}px ${family}`;
      }
      const lh = px * 1.02, h = lines.length * lh, w = Math.max(...lines.map((l) => g.measureText(l).width));
      // x/y is the anchor: left/centre/right edge and the bottom of the block
      // the whole block stays on the cover
      const off = T.align === 'left' ? 0 : T.align === 'center' ? w / 2 : w;
      const m = 16;
      T.x = Math.min(S - m - w + off, Math.max(m + off, T.x));
      T.y = Math.min(S - m, Math.max(m + h, T.y));
      const left = T.x - off;
      return { lines, px, lh, w, h, left, top: T.y - h, font: g.font };
    };
    const text = (g) => {
      const L = lay(g);
      textBox = L;
      if (!L) return;
      const T = st.text;
      g.save();
      g.font = L.font;
      g.textBaseline = 'alphabetic';
      g.textAlign = T.align;
      // slant leans the letters like the original's shaping
      g.translate(T.x, T.y);
      g.transform(1, 0, -T.slant, 1, 0, 0);
      g.translate(-T.x, -T.y);
      if (T.style === 'box') {
        g.fillStyle = T.color === '#121212' ? '#ffffff' : '#121212';
        L.lines.forEach((l, i) => {
          const lw = g.measureText(l).width, ly = L.top + i * L.lh;
          const lx = T.align === 'left' ? T.x : T.align === 'center' ? T.x - lw / 2 : T.x - lw;
          g.fillRect(lx - L.px * 0.14, ly + L.lh * 0.08, lw + L.px * 0.28, L.lh * 0.96);
        });
      }
      g.fillStyle = T.color;
      if (T.style === 'shadow') {
        g.shadowColor = 'rgba(0,0,0,.45)';
        g.shadowBlur = 18 * Z;
        g.shadowOffsetY = 3 * Z;
      }
      L.lines.forEach((l, i) => {
        const y = L.top + (i + 1) * L.lh - L.lh * 0.2;
        if (T.style === 'outline') {
          g.lineWidth = Math.max(2, L.px * 0.045);
          g.strokeStyle = T.color;
          g.strokeText(l, T.x, y);
        } else g.fillText(l, T.x, y);
      });
      g.restore();
    };
    // soft copy without ctx.filter (WebKitGTK and Safari ignore it): down and up again
    const soften = (src, N, k) => {
      const n = Math.max(4, Math.min(N, Math.round(S / k))); // same softness at every size
      // halving steps so engines without high quality smoothing do not shimmer
      let cur = src, w = src.width;
      do {
        w = Math.max(n, Math.round(w / 2));
        const a = document.createElement('canvas');
        a.width = a.height = w;
        const ga = a.getContext('2d');
        ga.imageSmoothingQuality = 'high';
        ga.drawImage(cur, 0, 0, w, w);
        cur = a;
      } while (w > n);
      return cur;
    };
    const lens = (g) => {
      const f = st.fx, N = g.canvas.width;
      if (f === 'none') return;
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (f === 'vignette') {
        const gr = g.createRadialGradient(N / 2, N / 2, N * 0.25, N / 2, N / 2, N * 0.75);
        gr.addColorStop(0, 'rgba(0,0,0,0)');
        gr.addColorStop(1, 'rgba(0,0,0,.7)');
        g.fillStyle = gr;
        g.fillRect(0, 0, N, N);
      } else if (f === 'blur') {
        const a = soften(soften(g.canvas, N, 6), N, 12);
        g.imageSmoothingQuality = 'high';
        g.drawImage(a, 0, 0, N, N);
      } else if (f === 'radial') {
        // a zoom blur out of the middle
        const copy = document.createElement('canvas');
        copy.width = copy.height = N;
        copy.getContext('2d').drawImage(g.canvas, 0, 0);
        const passes = busy ? 4 : 9;
        for (let i = 1; i <= passes; i++) {
          const k = 1 + i * (0.162 / passes);
          g.globalAlpha = busy ? 0.4 : 0.22;
          g.drawImage(copy, (N - N * k) / 2, (N - N * k) / 2, N * k, N * k);
        }
      } else {
        const d = g.getImageData(0, 0, N, N), p = d.data;
        if (f === 'fisheye') {
          const src = new Uint8ClampedArray(p), c = N / 2;
          for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
              const nx = (x - c) / c, ny = (y - c) / c, r = Math.hypot(nx, ny);
              if (r >= 1) continue;
              // bulges the middle out like a fish-eye lens
              const k = Math.pow(r, 1.6) / (r || 1);
              const sx = Math.round(c + nx * k * c), sy = Math.round(c + ny * k * c);
              const di = (y * N + x) * 4, si = (sy * N + sx) * 4;
              p[di] = src[si]; p[di + 1] = src[si + 1]; p[di + 2] = src[si + 2];
            }
          }
        } else if (f === 'bw' || f === 'duotone') {
          const A = rgb(st.bg.a), B = rgb(st.bg.b === st.bg.a ? '#121212' : st.bg.b);
          for (let i = 0; i < p.length; i += 4) {
            const l = (p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114) / 255;
            if (f === 'bw') p[i] = p[i + 1] = p[i + 2] = l * 255;
            else for (let ch = 0; ch < 3; ch++) p[i + ch] = B[ch] + (A[ch] - B[ch]) * l;
          }
        } else if (f === 'grain') {
          let seed = 7;
          const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
          const amp = 46 * Math.min(1, N / S + 0.3);
          for (let i = 0; i < p.length; i += 4) { const n = (rnd() - 0.5) * amp; p[i] += n; p[i + 1] += n; p[i + 2] += n; }
        }
        g.putImageData(d, 0, 0);
      }
      g.restore();
    };
    // draws the cover into a canvas of any size, in the 0..S coordinates
    const render = (g, fx = true) => {
      const N = g.canvas.width;
      Z = N / S;
      g.setTransform(Z, 0, 0, Z, 0, 0);
      g.clearRect(0, 0, S, S);
      background(g);
      photo(g);
      text(g);
      st.stickers.forEach((k, i) => sticker(g, k, i));
      if (fx) lens(g);
      g.setTransform(1, 0, 0, 1, 0, 0);
      Z = 1;
    };
    // while something is dragged, pixel effects run on a half size copy so moving stays smooth
    const PIXEL_FX = ['fisheye', 'radial', 'grain', 'bw', 'duotone', 'blur'];
    const lo = document.createElement('canvas');
    lo.width = lo.height = S / 2;
    let busy = false, busyT = 0;
    const settle = () => { clearTimeout(busyT); busyT = setTimeout(() => { busy = false; draw(); }, 140); };
    // the frame of what is grabbed, only on screen
    const bounds = (who) => {
      if (who === 'text' && textBox) {
        const sl = st.text.slant * textBox.h;
        return [textBox.left - 10 + Math.min(0, sl), textBox.top - 6, textBox.w + 20 + Math.abs(sl), textBox.h + 14];
      }
      if (who === 'img' && st.img && st.img.shape !== 'full') return [st.img.x - st.img.s / 2, st.img.y - st.img.s / 2, st.img.s, st.img.s];
      if (typeof who === 'number' && st.stickers[who]) { const k = st.stickers[who]; return [k.x - k.s / 2, k.y - k.s / 2, k.s, k.s]; }
      return null;
    };
    let raf = 0;
    const draw = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (busy && PIXEL_FX.includes(st.fx)) {
          render(lo.getContext('2d'));
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(lo, 0, 0, S, S);
        } else render(ctx);
        const b = bounds(sel);
        if (b) {
          ctx.save();
          ctx.setLineDash([10, 8]);
          ctx.lineWidth = 2;
          ctx.strokeStyle = 'rgba(255,255,255,.9)';
          ctx.shadowColor = 'rgba(0,0,0,.6)';
          ctx.shadowBlur = 4;
          ctx.strokeRect(...b);
          ctx.restore();
        }
      });
    };

    // ---- panels
    const on = (v) => (v ? 'on' : '');
    const slider = (key, label, min, max, step, val) => `<label class="ce-sec ce-zoom"><small>${label}</small><input type="range" min="${min}" max="${max}" step="${step}" value="${val}" data-${key}></label>`;
    const panels = {
      bg: () => `${palette.length ? `<div class="ce-sec"><small>${t('ce_fromPlaylist')}</small><div class="ce-sw">${palette.map((c) => `<button type="button" class="ce-dot ${on(st.bg.a === c && st.bg.b === c)}" data-solid="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}${palette.length > 1 ? `<button type="button" class="ce-dot ${on(st.bg.a === palette[0] && st.bg.b === palette[1])}" data-grad="${palette[0]},${palette[1]}" style="background:linear-gradient(135deg,${palette[0]},${palette[1]})" aria-label="${t('ce_gradients')}"></button>` : ''}</div></div>` : ''}
        <div class="ce-sec"><small>${t('ce_colors')}</small><div class="ce-sw">${SOLIDS.map((c) => `<button type="button" class="ce-dot ${on(st.bg.a === c && st.bg.b === c)}" data-solid="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}</div></div>
        <div class="ce-sec"><small>${t('ce_gradients')}</small><div class="ce-sw">${GRADS.map((c) => `<button type="button" class="ce-dot ${on(st.bg.a === c[0] && st.bg.b === c[1])}" data-grad="${c[0]},${c[1]}" style="background:linear-gradient(135deg,${c[0]},${c[1]})" aria-label="${t('ce_gradients')}"></button>`).join('')}</div></div>`,
      img: () => `<div class="ce-sec"><div class="ce-thumbs"><button type="button" class="ce-up" data-upload-ce>${icon('upload')}<span>${t('choosePhoto')}</span></button>${touchCam() ? `<button type="button" class="ce-up" data-camera-ce>${icon('camera')}<span>${t('takePhoto')}</span></button>` : ''}${covers.slice(0, 12).map((u, i) => `<button type="button" class="ce-th ${on(st.img?.src === u)}" data-pick="${i}"><img alt="" src="${esc(u)}"></button>`).join('')}</div></div>
        ${st.img ? `<div class="ce-sec"><small>${t('ce_shape')}</small><div class="ce-shapes">${Object.keys(SHAPES).map((k) => `<button type="button" class="ce-shape ${on(st.img.shape === k)}" data-shape="${k}" title="${t('ce_shape_' + k)}" aria-label="${t('ce_shape_' + k)}">${k === 'full' ? '<svg viewBox="0 0 100 100"><rect x="4" y="4" width="92" height="92" fill="none" stroke="currentColor" stroke-width="8" stroke-dasharray="14 10"/></svg>' : `<svg viewBox="-6 -6 112 112"><path d="${SHAPES[k]}" fill="currentColor"/></svg>`}</button>`).join('')}</div></div>
        ${st.img.shape !== 'full' ? slider('isize', t('ce_size'), 120, 640, 1, st.img.s) : ''}${slider('zoom', t('zoom'), 1, 3, 0.01, st.img.z)}
        <div class="ce-sec"><button type="button" class="ce-chip" data-noimg>${icon('trash')}${t('removePicture')}</button></div>` : `<p class="muted small">${t('ce_imgHint')}</p>`}`,
      text: () => `<div class="ce-sec"><input class="textin" data-ctext maxlength="60" value="${esc(st.text.v)}" placeholder="${t('playlistName')}" aria-label="${t('playlistName')}"></div>
        <div class="ce-sec"><div class="ce-fonts">${FONTS.map((f, i) => `<button type="button" class="ce-font ${on(st.text.font === i)}" data-font="${i}" style="font-family:${esc(f[2])};font-weight:${f[1]}">Aa</button>`).join('')}</div></div>
        <div class="ce-sec ce-row"><div class="seg">${['left', 'center', 'right'].map((k) => `<button type="button" class="${on(st.text.align === k)}" data-align="${k}" aria-label="${k}">${icon('align_' + k)}</button>`).join('')}</div><button type="button" class="ce-chip ${on(st.text.stack)}" data-stack>${t('ce_stack')}</button></div>
        <div class="ce-sec"><div class="ce-fx">${['plain', 'shadow', 'outline', 'box'].map((k) => `<button type="button" class="ce-chip ${on(st.text.style === k)}" data-tstyle="${k}">${t('ce_style_' + k)}</button>`).join('')}</div></div>
        ${slider('size', t('ce_size'), 0.4, 1.8, 0.01, st.text.size)}${slider('slant', t('ce_slant'), -0.4, 0.4, 0.01, st.text.slant)}
        <div class="ce-sec"><div class="ce-sw">${TCOLORS.map((c) => `<button type="button" class="ce-dot ${on(st.text.color === c)}" data-tcolor="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}</div></div>`,
      stk: () => `<div class="ce-sec"><div class="ce-stickers">${STICKERS.map(([k, d, c]) => `<button type="button" class="ce-stk" data-stk="${k}" aria-label="${k}"><svg viewBox="-8 -8 116 116"><path d="${d}" fill="${c}" fill-rule="evenodd" stroke="#fff" stroke-width="7" stroke-linejoin="round"/></svg></button>`).join('')}</div></div>
        ${typeof sel === 'number' ? `<div class="ce-sec ce-row">${slider('ssize', t('ce_size'), 60, 420, 1, st.stickers[sel].s)}${slider('srot', t('ce_rotate'), -180, 180, 1, Math.round(((st.stickers[sel].r || 0) * 180) / Math.PI))}<button type="button" class="ce-chip" data-delstk>${icon('trash')}${t('remove')}</button></div>` : `<p class="muted small">${t('ce_stkHint')}</p>`}`,
      fx: () => `<div class="ce-sec"><div class="ce-fxgrid">${FX.map((k) => `<button type="button" class="ce-fxbtn ${on(st.fx === k)}" data-fx="${k}"><canvas width="96" height="96" data-fxprev="${k}"></canvas><span>${t('ce_fx_' + k)}</span></button>`).join('')}</div></div>`
    };
    // the effect buttons show the cover with that effect
    const fxPreviews = () => {
      const cvs = panel.querySelectorAll('[data-fxprev]');
      if (!cvs.length) return;
      const keep = st.fx;
      const base = document.createElement('canvas');
      base.width = base.height = 192;
      render(base.getContext('2d'), false);
      cvs.forEach((c) => {
        const g = c.getContext('2d');
        g.drawImage(base, 0, 0, c.width, c.height);
        st.fx = c.dataset.fxprev;
        lens(g);
      });
      st.fx = keep;
    };
    const paint = () => {
      panel.innerHTML = panels[tab]();
      wrap.querySelectorAll('.ce-tabs button').forEach((b) => { b.classList.toggle('on', b.dataset.tab === tab); b.setAttribute('aria-selected', b.dataset.tab === tab); });
      panel.querySelectorAll('input[type=range]').forEach((r) => r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min)) * 100 + '%'));
      if (tab === 'fx') fxPreviews();
    };
    const setImg = async (src, keepShape) => {
      const im = await loadImg(src);
      if (!wrap.isConnected) return;
      if (!im) return toast(t('badImage'), 'err');
      const shape = keepShape || st.img?.shape || 'full';
      st.img = { im, src, shape, x: S / 2, y: S / 2, s: S * 0.62, z: 1 };
      sel = shape === 'full' ? null : 'img';
      tab = 'img';
      draw();
      paint();
    };
    const urls = []; // photos picked here, freed on close
    const pickFile = async (camera) => {
      const f = await pickImage(camera);
      if (!f || !wrap.isConnected) return;
      const u = URL.createObjectURL(f);
      urls.push(u);
      setImg(u);
    };
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !wrap.contains(b)) return;
      const d = b.dataset;
      if (d.tab) { tab = d.tab; return paint(); }
      if (d.solid) st.bg = { a: d.solid, b: d.solid };
      else if (d.grad) { const [a, c] = d.grad.split(','); st.bg = { a, b: c }; }
      else if (d.pick) return setImg(covers[+d.pick]);
      else if ('uploadCe' in d) return pickFile(false);
      else if ('cameraCe' in d) return pickFile(true);
      else if (d.shape) { st.img.shape = d.shape; st.img.x = st.img.y = S / 2; sel = d.shape === 'full' ? null : 'img'; }
      else if ('noimg' in d) { st.img = null; sel = null; }
      else if (d.font) st.text.font = +d.font;
      else if (d.align) {
        // keep the block where it is when the alignment changes
        if (textBox) st.text.x = d.align === 'left' ? textBox.left : d.align === 'center' ? textBox.left + textBox.w / 2 : textBox.left + textBox.w;
        st.text.align = d.align;
      } else if ('stack' in d) st.text.stack = !st.text.stack;
      else if (d.tstyle) st.text.style = d.tstyle;
      else if (d.tcolor) st.text.color = d.tcolor;
      else if (d.stk) { st.stickers.push({ k: d.stk, x: S / 2 + (Math.random() - 0.5) * 120, y: S / 2 + (Math.random() - 0.5) * 120, s: 150, r: (Math.random() - 0.5) * 0.5 }); sel = st.stickers.length - 1; }
      else if ('delstk' in d) { st.stickers.splice(sel, 1); sel = null; }
      else if (d.fx) st.fx = d.fx;
      else return;
      draw();
      paint();
    });
    wrap.addEventListener('input', (e) => {
      const el = e.target, d = el.dataset, v = +el.value;
      if (el.type === 'range') el.style.setProperty('--p', ((el.value - el.min) / (el.max - el.min)) * 100 + '%');
      if ('zoom' in d) st.img.z = v;
      else if ('isize' in d) st.img.s = v;
      else if ('size' in d) st.text.size = v;
      else if ('slant' in d) st.text.slant = v;
      else if ('ctext' in d) st.text.v = el.value;
      else if ('ssize' in d) st.stickers[sel].s = v;
      else if ('srot' in d) st.stickers[sel].r = (v * Math.PI) / 180;
      else return;
      if (el.type === 'range') { busy = true; settle(); }
      draw();
    });

    // ---- grabbing pieces on the cover
    const at = (e) => { const r = cv.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * S, ((e.clientY - r.top) / r.height) * S]; };
    const inBox = (b, x, y) => b && x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3];
    const hit = (x, y) => {
      for (let i = st.stickers.length - 1; i >= 0; i--) if (inBox(bounds(i), x, y)) return i;
      if (inBox(bounds('text'), x, y)) return 'text';
      if (inBox(bounds('img'), x, y)) return 'img';
      if (st.img?.shape === 'full') return 'photo';
      return null;
    };
    const tabOf = (who) => (who === 'text' ? 'text' : who === 'img' || who === 'photo' ? 'img' : typeof who === 'number' ? 'stk' : tab);
    const move = (who, dx, dy) => {
      if (who === 'text') { st.text.x += dx; st.text.y += dy; }
      else if (who === 'img' || who === 'photo') { st.img.x += dx; st.img.y += dy; }
      else if (typeof who === 'number') { st.stickers[who].x += dx; st.stickers[who].y += dy; }
      // pieces stay grabbable: their middle never leaves the cover
      const keep = (o) => { o.x = Math.min(S, Math.max(0, o.x)); o.y = Math.min(S, Math.max(0, o.y)); };
      if (who === 'img') keep(st.img);
      else if (typeof who === 'number') keep(st.stickers[who]);
    };
    const grow = (who, k) => {
      if (who === 'text') st.text.size = Math.min(1.8, Math.max(0.4, st.text.size * k));
      else if (who === 'img') st.img.s = Math.min(640, Math.max(120, st.img.s * k));
      else if (who === 'photo') st.img.z = Math.min(3, Math.max(1, st.img.z * k));
      else if (typeof who === 'number') st.stickers[who].s = Math.min(420, Math.max(60, st.stickers[who].s * k));
    };
    const pts = new Map();
    let grab = null, last = null, pinch = 0, moved = false;
    // after a finger lifts or lands the drag goes on from where the remaining finger is
    const regrip = () => { const q = [...pts.values()][0]; last = q ? at({ clientX: q[0], clientY: q[1] }) : null; };
    cv.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      cv.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      pinch = 0;
      if (pts.size > 1) regrip();
      if (pts.size === 1) {
        const [x, y] = at(e);
        grab = hit(x, y);
        last = [x, y];
        const was = sel;
        sel = grab === 'photo' ? null : grab;
        if (grab !== null && tabOf(grab) !== tab) { tab = tabOf(grab); paint(); }
        else if (was !== sel && tab === 'stk') paint();
        cv.classList.toggle('grabbing', grab !== null);
        moved = false;
        draw();
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) {
        // the pointer shows what can be grabbed
        const [x, y] = at(e);
        cv.style.cursor = hit(x, y) !== null ? 'move' : 'default';
        return;
      }
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      // only the first finger drags, two pinch, more are ignored
      if (pts.size > 2 || (pts.size === 1 && e.pointerId !== [...pts.keys()][0])) return;
      if (grab !== null && !moved) { moved = true; busy = true; }
      if (pts.size === 2 && grab !== null) {
        const [a, b] = [...pts.values()];
        const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch) grow(grab, dist / pinch);
        pinch = dist;
      } else if (grab !== null && last) {
        const [x, y] = at(e);
        move(grab, x - last[0], y - last[1]);
        last = [x, y];
      }
      draw();
    });
    const up = (e) => {
      if (!pts.delete(e.pointerId)) return;
      pinch = 0;
      regrip();
      if (!pts.size) {
        const changed = moved || grab !== null && tab === 'stk';
        grab = null;
        moved = false;
        cv.classList.remove('grabbing');
        busy = false;
        draw();
        if (changed) paint();
      }
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', (e) => {
      const [x, y] = at(e);
      const under = hit(x, y);
      const who = under !== null && under !== 'photo' ? under : sel ?? under;
      if (who === null || !e.deltaY) return;
      e.preventDefault();
      grow(who, e.deltaY < 0 ? 1.06 : 1 / 1.06);
      if (who !== 'photo' && who !== sel) { sel = who; if (tabOf(who) !== tab) tab = tabOf(who); paint(); }
      if (grab === null) { busy = true; settle(); }
      draw();
    }, { passive: false });
    // keyboard: arrows move what is selected, + and - resize, Delete removes a sticker
    cv.addEventListener('keydown', (e) => {
      const who = sel ?? (st.img?.shape === 'full' ? 'photo' : null);
      if (who === null) return;
      const mv = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[e.key];
      if (mv) move(who, ...mv);
      else if (e.key === '+' || e.key === '=') grow(who, 1.08);
      else if (e.key === '-') grow(who, 1 / 1.08);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && typeof sel === 'number') { st.stickers.splice(sel, 1); sel = null; paint(); }
      else if (e.key === 'Tab' || e.key === 'Escape') return;
      else return;
      e.preventDefault();
      e.stopPropagation();
      busy = true;
      settle();
      draw();
    });

    const close = (v) => {
      cancelAnimationFrame(raf);
      clearTimeout(busyT);
      document.removeEventListener('keydown', onEsc, true);
      wrap.remove();
      // the cover is already a blob of its own, the picked photos can go
      setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 0);
      res(v);
    };
    // Escape closes only this editor, not the dialog under it
    const onEsc = (e) => {
      if (!wrap.isConnected) return document.removeEventListener('keydown', onEsc, true);
      if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); close(null); }
    };
    document.addEventListener('keydown', onEsc, true);
    wrap.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => close(null)));
    wrap.addEventListener('mousedown', (e) => e.target === wrap && close(null));
    wrap.querySelector('[data-ok]').onclick = () => {
      // the finished cover without the selection frame
      const out = document.createElement('canvas');
      out.width = out.height = S;
      render(out.getContext('2d'));
      try { out.toBlob((b) => (b ? close(b) : toast(t('error'), 'err')), 'image/jpeg', 0.92); } catch { toast(t('error'), 'err'); }
    };
    // like the original: the name is already there and the background takes the colours of the playlist's covers
    (async () => {
      const ims = (await Promise.all(covers.slice(0, 6).map(loadImg))).filter(Boolean);
      const c = document.createElement('canvas');
      c.width = c.height = 24;
      const g = c.getContext('2d', { willReadFrequently: true });
      for (const im of ims) {
        try {
          g.drawImage(im, 0, 0, 24, 24);
          const p = g.getImageData(0, 0, 24, 24).data;
          // the most colourful mid-bright pixel group stands for the cover
          let best = null, score = -1;
          for (let i = 0; i < p.length; i += 4) {
            const [r, gg, b] = [p[i], p[i + 1], p[i + 2]];
            const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), sat = mx ? (mx - mn) / mx : 0, l = (mx + mn) / 510;
            const sc = sat * (1 - Math.abs(l - 0.5) * 1.4);
            if (sc > score) { score = sc; best = [r, gg, b]; }
          }
          const h = hex(...best);
          if (!palette.some((x) => rgb(x).every((v, ch) => Math.abs(v - best[ch]) < 24))) palette.push(h);
        } catch {
          // a cover from another site without permission to read it: skipped
        }
      }
      if (!wrap.isConnected) return;
      if (palette.length) st.bg = palette.length > 1 ? { a: palette[0], b: palette[1] } : { a: palette[0], b: palette[0] };
      draw();
      if (tab === 'bg') paint();
    })();
    paint();
    draw();
    setTimeout(() => (wide() && matchMedia('(pointer: fine)').matches ? cv : wrap.querySelector('[data-ok]')).focus({ preventScroll: true }), 30);
  });
}
/** Covers of the songs in a playlist, offered as pictures in the cover editor (each album once). */
function coverChoices(pl, kind) {
  if (!pl) return [];
  const urls = kind === 'import'
    ? (pl.items || []).map((x) => (x.local ? coverUrl(x.local.id) : x.cover)).filter(Boolean)
    : (pl.tracks || []).map((x) => coverUrl(x.id)).filter(Boolean);
  return [...new Set(urls)].slice(0, 12);
}
/** Playlist details like on Spotify: picture on the left (upload and place it, or make one), name and description on the right. */
function playlistDialog(pl = null, kind = 'playlist') {
  return new Promise((res) => {
    let blob = null, removeArt = false, preview = '';
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    const imp = kind === 'import';
    // without an own picture: what the page shows (first song, or the platform's cover)
    const std = pl?.gen ? coverUrl(pl.made.madeCover || '') || '' : !pl || pl.likes ? '' : imp ? pl.cover || coverUrl(pl.items?.find((x) => x.local)?.local.id || '') || pl.items?.find((x) => x.cover)?.cover || '' : coverUrl(pl.tracks?.[0]?.id || pl.cover_id || '');
    const cur = pl?.art ? coverUrl(artKey(kind, pl.id, pl.art)) : std;
    let own = !!pl?.art;
    const desc = imp ? pl?.meta?.description || '' : pl?.description || '';
    const field = (n, max, val, ph, ta) =>
      `<div class="pld-f${ta ? ' ta' : ''}"><label for="pld-${n}">${t(n === 'name' ? 'playlistName' : 'description')}</label>${ta ? `<textarea id="pld-${n}" name="${n}" maxlength="${max}" placeholder="${ph}">${esc(val)}</textarea>` : `<input id="pld-${n}" name="${n}" maxlength="${max}" value="${esc(val)}" placeholder="${ph}" autocomplete="off">`}<span class="pld-count" aria-hidden="true"><b>0</b>/${max}</span></div>`;
    wrap.innerHTML = `<form class="modal pld ped" novalidate><div class="modal-head"><h2>${t(pl ? 'editDetails' : 'newPlaylist')}</h2><button type="button" class="icon-btn" data-x title="${t('close')}">${icon('close')}</button></div>
      <p class="pld-err" id="pld-err" role="alert" hidden>${icon('info')}<span>${t('nameRequired')}</span></p>
      <div class="pld-grid">
        <div class="pld-cover"><div class="pld-img">${cur ? `<img alt="" src="${esc(cur)}">` : icon('note')}</div><button type="button" class="pld-over" data-photo>${icon('edit')}<span>${t('choosePhoto')}</span></button><button type="button" class="pld-more" data-more title="${t('editPhoto')}" aria-label="${t('editPhoto')}">${icon('more')}</button></div>
        <div class="pld-fields">${field('name', 80, pl?.name || '', t('addName'))}${field('description', 300, desc, t('addOptDescription'), true)}</div>
      </div>
      <div class="pld-foot"><button class="btn primary pld-save">${t(pl ? 'save' : 'create')}</button></div>
      <p class="pld-note">${t('imageRights')}</p></form>`;
    document.body.appendChild(wrap);
    const form = wrap.querySelector('form');
    const cover = wrap.querySelector('.pld-cover');
    const imgBox = cover.querySelector('.pld-img');
    const err = wrap.querySelector('.pld-err');
    const setImg = (src) => (imgBox.innerHTML = src ? `<img alt="" src="${esc(src)}">` : icon('note'));
    const show = (b) => {
      blob = b;
      removeArt = false;
      if (preview) URL.revokeObjectURL(preview);
      preview = URL.createObjectURL(b);
      setImg(preview);
      own = true;
      cover.classList.add('own');
    };
    cover.classList.toggle('own', own);
    // the floating label sits on the border: its patch takes the dialog's colour (solid, also on see-through glass)
    const mbg = getComputedStyle(form).backgroundColor.match(/[\d.]+/g) || [];
    form.style.setProperty('--ped-bg', mbg.length >= 3 && (mbg[3] === undefined || Number(mbg[3]) > 0.9) ? `rgb(${mbg[0]}, ${mbg[1]}, ${mbg[2]})` : '#1e2029');
    const choose = async (f) => { if (f === undefined) f = await pickImage(); const b = f && (await cropImage(f)); if (b) show(b); };
    // like the original: the picture itself chooses a photo, the "…" on it holds change and remove
    const photoMenu = (anchor) =>
      menu(anchor, [
        { label: t(own ? 'changePhoto' : 'choosePhoto'), icon: 'image', run: () => choose() },
        touchCam() && { label: t('takePhoto'), icon: 'camera', run: async () => choose(await pickImage(true)) },
        { label: t('makeCover'), icon: 'edit', run: async () => { const b = await makeCover(form.elements.name.value, coverChoices(pl, kind)); if (b) show(b); } },
        own && {
          label: t('removePhoto'),
          icon: 'trash',
          run: () => {
            blob = null;
            removeArt = true;
            own = false;
            cover.classList.remove('own');
            setImg(std);
          }
        }
      ]);
    cover.querySelector('[data-photo]').addEventListener('click', (e) => (e.stopPropagation(), choose()));
    cover.querySelector('[data-more]').addEventListener('click', (e) => (e.stopPropagation(), photoMenu(e.currentTarget)));
    // a picture dropped on the cover is taken like a chosen one
    const isFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    // a file let go anywhere else on the dialog must not open in the window
    wrap.addEventListener('dragover', (e) => isFile(e) && e.preventDefault());
    wrap.addEventListener('drop', (e) => isFile(e) && e.preventDefault());
    cover.addEventListener('dragover', (e) => isFile(e) && (e.preventDefault(), cover.classList.add('drop')));
    cover.addEventListener('dragleave', (e) => !cover.contains(e.relatedTarget) && cover.classList.remove('drop'));
    cover.addEventListener('drop', (e) => {
      if (!isFile(e)) return;
      e.preventDefault();
      cover.classList.remove('drop');
      const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/'));
      f ? choose(f) : toast(t('badImage'), 'err');
    });
    // counters show up near the limit, the label floats while a field is in use
    form.querySelectorAll('.pld-f').forEach((box) => {
      const el = box.querySelector('input, textarea');
      const n = box.querySelector('.pld-count b');
      const upd = () => {
        n.textContent = el.value.length;
        box.classList.toggle('near', el.value.length >= el.maxLength * 0.8);
        if (el.name === 'name' && el.value.trim()) (err.hidden = true), el.removeAttribute('aria-invalid'), el.removeAttribute('aria-describedby');
      };
      el.addEventListener('input', upd);
      upd();
    });
    const close = (v) => (closeMenu(), wrap.remove(), preview && URL.revokeObjectURL(preview), res(v));
    wrap.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => close(null)));
    wrap.addEventListener('mousedown', (e) => e.target === wrap && close(null));
    let createdId = null; // a new playlist made in an earlier try whose picture upload failed
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = form.elements.name.value.trim();
      const description = form.elements.description.value.trim();
      if (!name) {
        err.hidden = true;
        requestAnimationFrame(() => (err.hidden = false));
        form.elements.name.setAttribute('aria-invalid', 'true');
        form.elements.name.setAttribute('aria-describedby', 'pld-err');
        return form.elements.name.focus();
      }
      const btn = form.querySelector('.pld-save');
      btn.disabled = true;
      try {
        let id = pl?.id ?? createdId;
        if (kind === 'likes') {
          await saveSettings({ likesName: name === t('likes') ? '' : name, likesDesc: description, ...(blob ? { likesArt: Date.now() } : removeArt ? { likesArt: 0 } : {}) });
        } else if (kind === 'gen') {
          // the made name/description stay the default: only what was changed is kept
          const prev = genEdit(pl.gen);
          const e = { name: name === pl.made.madeTitle ? '' : name, desc: description === pl.made.madeDesc ? undefined : description, art: blob ? Date.now() : removeArt ? 0 : prev.art || 0 };
          const all = { ...(settings.genEdits || {}) };
          if (!e.name && e.desc === undefined && !e.art) delete all[pl.gen];
          else all[pl.gen] = e;
          await saveSettings({ genEdits: all });
        } else if (imp) await put(`/api/imports/${id}`, { name, meta: { ...(pl.meta || {}), description } });
        else if (id) await put(`/api/playlists/${id}`, { name, description });
        else id = createdId = (await post('/api/playlists', { name, description })).id;
        if (blob) {
          const r = await fetch(`${conn.server}/api/art/${kind}/${id}`, { method: 'PUT', headers: { Authorization: 'Bearer ' + conn.token, 'Content-Type': 'image/jpeg' }, body: blob });
          if (!r.ok) throw new Error('error');
        } else if (removeArt) await del(`/api/art/${kind}/${id}`).catch(() => {});
        close({ id, name });
      } catch (err) {
        btn.disabled = false;
        toast(errorText(err));
      }
    };
    setTimeout(() => !pl && form.elements.name.focus(), 30);
  });
}
/** Own picture of Liked songs (set in "Edit details"), otherwise the heart. */
function likesArtKey() {
  return artKey('likes', conn.user?.id || 0, settings.likesArt || 0);
}
/** Picture, name and description of a playlist (own or imported) are changed in one dialog. */
async function editDetails(kind, id, info) {
  // phone: one edit screen for picture, name, description and the songs (pencil and the "…" menu alike)
  if ((kind === 'playlist' || kind === 'import') && matchMedia(PHONE_MQ).matches) return reorderDialog(`${kind}:${id}`);
  if (kind === 'gen') {
    // Streyn Mixes and Your Top Songs: the list as it is shown now
    const list = id.startsWith('top~') ? (await loadTopSongs()).find((x) => x.key === id) : streynMixList(await (fyLoad?.p || loadForYou(null))).find((x) => x.key === id);
    if (!list) return;
    const e = genEdit(id);
    const r = await playlistDialog({ id: genRef(id), name: list.title, description: list.desc, art: e.art || 0, likes: true, gen: id, made: list, tracks: list.tracks }, 'gen');
    if (r) {
      topLoad = null;
      dropHome();
      renderSidebarPlaylists();
      render();
    }
    return;
  }
  if (kind === 'likes') {
    const r = await playlistDialog({ id: Number(id), name: settings.likesName || t('likes'), description: settings.likesDesc || '', art: settings.likesArt || 0, likes: true }, 'likes');
    if (r) render();
    return;
  }
  info = info || (await get(kind === 'playlist' ? `/api/playlists/${id}` : `/api/imports/${id}`).catch(() => null));
  if (!info || info.mine === false) return;
  if (await playlistDialog(info, kind)) {
    renderSidebarPlaylists();
    render();
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-edit]');
  if (!b) return;
  const [kind, id] = b.dataset.edit.split(':');
  editDetails(kind, id);
});
// ---------- one menu for playlists, imports, albums and artists: "…" button, right click, long press ----------
async function togglePin(ref) {
  const set = new Set(settings.unpinned || []);
  set.has(ref) ? set.delete(ref) : set.add(ref);
  await saveSettings({ unpinned: [...set] }).catch(() => {});
  renderSidebarPlaylists();
  toast(t(set.has(ref) ? 'unpinned' : 'pinned'));
}
async function refTracks(kind, id) {
  // the open playlist keeps the order it is shown in (desktop Green sort), others their saved order
  if (kind === 'playlist') { const tr = (await get(`/api/playlists/${id}`)).tracks; return String(id) === String(plOpenId) && decodeURIComponent(location.hash.split('?')[0]) === '#/playlist/' + id ? plSorted(tr) : tr; }
  if (kind === 'import') return playableItems((await getImport(id)).items).filter(Boolean);
  if (kind === 'album') {
    const [album, artist] = id.split('\u0001');
    return (await get(`/api/album?album=${encodeURIComponent(album)}&artist=${encodeURIComponent(artist)}`)).tracks;
  }
  if (kind === 'artist') return (await get(`/api/artist?name=${encodeURIComponent(id)}`)).tracks || [];
  return [];
}
async function collectionMenu(anchor, ref) {
  const i = ref.indexOf(':');
  const kind = ref.slice(0, i);
  const id = ref.slice(i + 1);
  // the cover and name shown where the menu was opened, taken now: the page may change while the list's details load
  const host = sheetMode() ? headHost(anchor) : null;
  const playWith = (fn) => async () => {
    try {
      const list = await refTracks(kind, id);
      if (!list.length) return toast(t('nothingToPlay'));
      fn(list);
    } catch (e) {
      toast(errorText(e));
    }
  };
  const common = [
    { label: t('playAll'), icon: 'play', run: playWith((l) => player.playList(l, 0)) },
    { label: t('shuffle'), icon: 'shuffle', run: playWith((l) => player.playList(l, 0, { shuffle: true })) },
    { label: t('playNext'), icon: 'next', run: playWith((l) => (player.playNext(l), toast(t('playsNext')))) },
    { label: t('addQueue'), icon: 'queue', run: playWith((l) => (player.add(l), toast(t('addedQueue')))) }
  ];
  let items = [];
  let headName = '';
  if (kind === 'playlist' || kind === 'import') {
    const info = kind === 'playlist' ? await get(`/api/playlists/${id}`).catch(() => ({})) : await get('/api/imports/' + id).catch(() => ({}));
    const name = info.name || '';
    headName = name;
    const pinned = !(settings.unpinned || []).includes(ref);
    items = [
      ...common,
      '-',
      info.mine !== false && {
        label: t('editDetails'),
        icon: 'edit',
        run: () => editDetails(kind, id, info)
      },
      // the phone has no sidebar to pin to
      !phoneLayout() && { label: t(pinned ? 'unpin' : 'pin'), icon: 'pin', run: () => togglePin(ref) },
      { label: t((settings.homePins || []).includes(ref) ? 'unpinHome' : 'pinHome'), icon: 'home', run: () => toggleHomePin(ref) },
      { label: tastePlExcluded(ref) ? t('tasteInclude') : t('tasteExclude'), icon: 'eyeOff', run: () => setTastePlExcluded(ref, name, !tastePlExcluded(ref)) },
      { label: t(kind === 'playlist' ? 'shareListen' : 'share'), icon: 'share', run: () => shareThing(kind, Number(id), name) },
      kind === 'playlist' && info.mine !== false && { label: t('shareCollab'), icon: 'edit', run: () => shareThing('collab', Number(id), name) },
      kind === 'playlist' && info.mine !== false && { label: t('shareListener'), icon: 'headphones', run: () => shareThing('listener', Number(id), name) },
      kind === 'playlist' && info.mine === false && {
        label: t('leavePlaylist'),
        icon: 'close',
        run: async () => {
          await del(`/api/playlists/${id}/members/${conn.user.id}`);
          renderSidebarPlaylists();
          go('#/library?tab=playlists');
        }
      }
    ];
    if (kind === 'import') {
      items.push(
        !info.kept && {
          label: t('saveAsPlaylist'),
          icon: 'plus',
          run: () => saveImportAsPlaylist(id)
        },
        (info.items || []).some((x) => !x.local) && {
          label: t(srvDl.has(Number(id)) ? 'srvDlBusy' : 'srvDl'),
          icon: 'server',
          run: () => serverDownload(Number(id), (info.items || []).length)
        },
        {
          label: t('rematch'),
          icon: 'refresh',
          run: async () => {
            const r = await post(`/api/imports/${id}/rematch`);
            toast(t('matchedN', { n: r.matched }));
            render();
          }
        },
        info.url && {
          label: t('refreshImport'),
          icon: 'download',
          run: async () => {
            try {
              const prog = (n, tot) => importStatus(t('importLoading', { n, total: tot }), (n / tot) * 100);
              const d = info.url === 'spotify:liked' ? await spotifyLiked(prog) : await fetchLink(info.url, prog);
              importStatus(t('importMatching', { n: d.items.length }));
              await put(`/api/imports/${id}`, { items: d.items, meta: d.meta || undefined, cover: d.cover || '' });
              importStatus(null);
              render();
            } catch (err) {
              importStatus(null);
              toast(errorText(err));
            }
          }
        }
      );
    }
    if (!(kind === 'playlist' && info.mine === false)) items.push('-', {
      label: t('delete'),
      icon: 'trash',
      danger: true,
      run: async () => {
        if (!(await dialog({ title: t(kind === 'playlist' ? 'deletePlaylistQ' : 'deleteImportQ', { name }), ok: t('delete'), danger: true }))) return;
        await del(kind === 'playlist' ? `/api/playlists/${id}` : `/api/imports/${id}`);
        renderSidebarPlaylists();
        if (location.hash.includes(kind === 'playlist' ? '/playlist/' + id : '/imported/' + id)) go('#/library?tab=' + (kind === 'playlist' ? 'playlists' : 'imported'));
        else render();
      }
    });
  } else if (kind === 'album') {
    const [album, artist] = id.split('\u0001');
    items = [
      ...common,
      '-',
      { label: t('goAlbum'), icon: 'album', run: () => go(`#/album?album=${encodeURIComponent(album)}&artist=${encodeURIComponent(artist)}`) },
      artist && { label: t('goArtist'), icon: 'user', run: () => go(`#/artist?name=${encodeURIComponent(artist)}`) },
      { label: t('addPlaylist'), icon: 'plus', run: async () => menu(anchor, await pickPlaylist(await refTracks(kind, id)), { head: { title: t('addPlaylist') } }) },
      curTheme() === 'green' && { label: t('share'), icon: 'share', run: () => shareThing('album', { album, artist }, album) }
    ];
  } else if (kind === 'artist') {
    items = [
      ...common,
      '-',
      { label: t('goArtist'), icon: 'user', run: () => go(`#/artist?name=${encodeURIComponent(id)}`) },
      { label: t('artistRadio'), icon: 'radio', run: playWith((l) => startRadio(l[Math.floor(Math.random() * l.length)])) }
    ];
  } else if (kind === 'likes')
    items = [...common, '-', { label: tastePlExcluded('likes') ? t('tasteInclude') : t('tasteExclude'), icon: 'eyeOff', run: () => setTastePlExcluded('likes', '', !tastePlExcluded('likes')) }];
  // Spicetify extensions: their entries for playlists and the liked songs
  if (spiceMod) {
    const uri = kind === 'playlist' ? 'spotify:playlist:streyn-' + id : kind === 'likes' ? 'spotify:collection:tracks' : kind === 'spplaylist' ? 'spotify:playlist:' + id : '';
    const sx = uri ? spiceMod.ctxMenuItems([uri], anchor, uri) : [];
    if (sx.length) items = [...items, '-', ...sx];
  }
  menu(anchor, items, sheetMode() ? { head: collectionHead(host, kind, id, headName) } : {});
}
/** Where a playlist/album/artist menu was opened: the card or row, or the page head for the page's own "…" button. */
function headHost(anchor) {
  const at = anchor instanceof Element ? anchor : anchor?.clientX != null ? document.elementFromPoint(anchor.clientX, anchor.clientY) : null;
  if (!at) return null;
  const el = at.closest('.card, [data-ref], .side-pl, a.qt, .row') || ((at.closest('.detail-head') || at.matches('#view [data-cmenu]')) && $('#view .detail-head'));
  if (!el) return null;
  const cv = el.querySelector('.cover');
  let cover = '';
  if (cv) {
    // a copy for 48 px: no ids, no inline handlers, no healing marks, the size classes swapped for the sheet's own
    const c = cv.cloneNode(true);
    for (const n of [c, ...c.querySelectorAll('*')]) for (const at2 of [...n.attributes]) if (at2.name === 'id' || at2.name.startsWith('on') || at2.name.startsWith('data-')) n.removeAttribute(at2.name);
    c.classList.remove('xs', 'sm', 'md', 'lg', 'xl', 'huge');
    c.classList.add('msh-cover');
    cover = c.outerHTML;
  }
  const name = (el.querySelector('.c-title, h1, .title, .name')?.textContent || '').trim();
  return { cover, name };
}
/** The head of a playlist/album/artist phone sheet: cover, name and kind. */
function collectionHead(host, kind, id, name) {
  const [album, artist] = kind === 'album' ? id.split('\u0001') : [];
  const title = kind === 'album' ? album : kind === 'artist' ? id : kind === 'likes' ? settings.likesName || t('likes') : name || host?.name || '';
  const sub = kind === 'album' ? [t('album'), artist].filter(Boolean).join(' • ') : kind === 'artist' ? t('artist') : t('playlist');
  return { cover: host?.cover || '', title, sub };
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmenu]');
  if (b) collectionMenu(b, b.dataset.cmenu);
});

/** Right click (and long press on phones) opens the same menu as the "…" button. */
function contextTarget(el) {
  const row = el.closest('.tracks .row');
  if (row) return () => {
    const listEl = row.closest('.tracks');
    const tracks = state.lists?.[listEl.dataset.list];
    const i = Number(row.dataset.i);
    const tr = tracks?.[i];
    if (!tr || (tr._off && !listEl.dataset.import)) return null;
    return (pt) => trackMenu(pt, tr, rowCtx(listEl, row, i));
  };
  const tcard = el.closest('[data-cards] > .card');
  if (tcard) return () => {
    const key = tcard.parentElement.dataset.cards;
    const tr = state.lists?.[key]?.[Number(tcard.dataset.i)];
    return tr ? (pt) => trackMenu(pt, tr, { recent: RECENT_LISTS.has(key), row: tcard }) : null;
  };
  if (el.closest('#mini, #fs-cover, .fs-meta') && player?.current) return () => (pt) => trackMenu(pt, player.current, {});
  const ref = el.closest('[data-ref]');
  if (ref) return () => (pt) => collectionMenu(pt, ref.dataset.ref);
  const qt = el.closest('a.qt[href^="#/album"]');
  if (qt) {
    const q = new URLSearchParams(qt.getAttribute('href').split('?')[1] || '');
    return () => (pt) => collectionMenu(pt, 'album:' + (q.get('album') || '') + '\u0001' + (q.get('artist') || ''));
  }
  const card = el.closest('a.card[href]');
  if (card) {
    const h = card.getAttribute('href');
    const q = new URLSearchParams(h.split('?')[1] || '');
    if (h.startsWith('#/album')) return () => (pt) => collectionMenu(pt, 'album:' + (q.get('album') || '') + '\u0001' + (q.get('artist') || ''));
    if (h.startsWith('#/artist')) return () => (pt) => collectionMenu(pt, 'artist:' + (q.get('name') || ''));
    if (h === '#/likes') return () => (pt) => collectionMenu(pt, 'likes:0');
  }
  const head = el.closest('.detail-head');
  const more = head?.querySelector('[data-cmenu]');
  if (more) return () => (pt) => collectionMenu(pt, more.dataset.cmenu);
  return null;
}
function openContext(el, x, y) {
  const mk = contextTarget(el)?.();
  if (!mk) return false;
  mk({ clientX: x, clientY: y, getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) });
  return true;
}
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  const row = e.target.closest('.tracks .row:not(.thead)');
  if (row && document.documentElement.dataset.theme === 'green') markRow(row);
  if (openContext(e.target, e.clientX, e.clientY)) e.preventDefault();
});
{
  // long press: 500 ms without moving
  let timer = 0, sx = 0, sy = 0, fired = false;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const tch = e.touches[0];
    sx = tch.clientX;
    sy = tch.clientY;
    fired = false;
    clearTimeout(timer);
    const target = e.target;
    timer = setTimeout(() => {
      if (contextTarget(target)) {
        fired = true;
        navigator.vibrate?.(12);
        openContext(target, sx, sy);
      }
    }, 500);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    const tch = e.touches[0];
    if (Math.hypot(tch.clientX - sx, tch.clientY - sy) > 10) clearTimeout(timer);
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    clearTimeout(timer);
    if (fired) e.preventDefault();
  });
  // the click that follows a long press must not open or play what was pressed
  document.addEventListener('click', (e) => {
    if (fired) {
      fired = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
}

// ---------- settings panel ----------
/** Words typed in the search, lower case and without accents, so "schnee" and "Schnée" match the same. */
const setFold = (x) => String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Folded text (setFold) with, for every folded character, where it came from in the original, so a match found in
 *  the folded text ("uber") can be marked in the original ("über"). */
function setFoldMap(s) {
  let f = '';
  const at = [];
  for (let i = 0; i < s.length; ) {
    const ch = String.fromCodePoint(s.codePointAt(i));
    const x = setFold(ch);
    for (let k = 0; k < x.length; k++) at.push(i);
    f += x;
    i += ch.length;
  }
  return { f, at };
}
/** Mark every typed word (folded, see setFold) in the visible text of a row (label, hint, group and card titles). */
function setMark(el, words) {
  if (!el || !words.length) return;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest('button, a, select, input, mark, .sr-ctl') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  const hits = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const s = n.nodeValue, { f, at } = setFoldMap(s);
    // every match of every word, as ranges of the original text, overlapping ones merged
    const rs = [];
    for (const w of words) for (let i = f.indexOf(w); i >= 0; i = f.indexOf(w, i + 1)) {
      const last = at[i + w.length - 1];
      rs.push([at[i], last + String.fromCodePoint(s.codePointAt(last)).length]);
    }
    if (!rs.length) continue;
    rs.sort((x, y) => x[0] - y[0]);
    const merged = [rs[0]];
    for (const r of rs.slice(1)) { const m = merged[merged.length - 1]; if (r[0] <= m[1]) m[1] = Math.max(m[1], r[1]); else merged.push(r); }
    hits.push([n, merged]);
  }
  for (const [n, rs] of hits) {
    const s = n.nodeValue, f = document.createDocumentFragment();
    let pos = 0;
    for (const [a, b] of rs) {
      if (a > pos) f.appendChild(document.createTextNode(s.slice(pos, a)));
      const m = document.createElement('mark');
      m.className = 'set-hl';
      m.textContent = s.slice(a, b);
      f.appendChild(m);
      pos = b;
    }
    if (pos < s.length) f.appendChild(document.createTextNode(s.slice(pos)));
    n.replaceWith(f);
  }
}
function setUnmark(box) {
  box.querySelectorAll('mark.set-hl').forEach((m) => m.replaceWith(m.textContent));
  box.normalize();
}
// a settings row that is not shown whatever the search: another theme's block, or one of Streyn's extras in plain Green
// Green always shows its own plain message, so the message styles have nothing to pick there
const rowOff = (r) => !!(r.parentElement.closest('[hidden]:not(.set-card):not(.set-group)') || (gPure() && r.closest('.gx')) || (curTheme() === 'green' && r.querySelector('.toast-grid')));
/** Search: every word has to appear in the row, its hint, its keywords or its category title. */
function filterSettings(q) {
  q = q.trim();
  const box = $('#settings-body');
  if (!box) return;
  setUnmark(box);
  const words = setFold(q).split(/\s+/).filter(Boolean);
  let any = false;
  box.querySelectorAll('.set-card').forEach((c) => {
    const title = setFold(c.dataset.k);
    let n = 0, shown = 0;
    const rows = c.querySelectorAll('.set-row');
    rows.forEach((r) => {
      // rows of another theme (std-only, green-only, mc-only, wall-only …) stay out even when they match,
      // and so do Streyn's extras in plain Green (hidden there by .gpure .gx)
      const off = rowOff(r);
      if (!off) shown++;
      const hay = title + ' ' + setFold(r.dataset.k + ' ' + r.querySelector('.sr-text')?.textContent);
      const hit = !off && (!words.length || words.every((w) => hay.includes(w)));
      r.hidden = !!words.length && !hit;
      if (hit) n++;
    });
    // a block or a card without a row to show goes too (search, or plain Green without the extras)
    c.querySelectorAll('.set-group').forEach((g) => (g.hidden = ![...g.querySelectorAll('.set-row')].some((r) => !r.hidden && !rowOff(r))));
    c.hidden = words.length ? !n : rows.length > 0 && !shown;
    if (n) any = true;
    if (words.length && n) setMark(c, words);
    // no divider above the first row of the card or of a block, counting only what is shown
    let prev = null;
    c.querySelectorAll('.set-gh, .set-row').forEach((el) => {
      el.classList.remove('sr-first');
      if (el.closest('[hidden]')) return;
      if (!prev || prev.classList.contains('set-gh')) el.classList.add('sr-first');
      prev = el;
    });
  });
  const none = box.querySelector('.set-none');
  if (none) none.hidden = any || !words.length;
  // while searching the chip row lists only the categories with hits
  document.querySelectorAll('#setnav [data-setjump]').forEach((b) => (b.hidden = !!document.getElementById(b.dataset.setjump)?.hidden));
  $('#setnav')?.classList.toggle('searching', !!words.length);
  if (words.length) box.scrollTop = 0;
}
document.addEventListener('input', (e) => {
  if (e.target.id === 'setq') filterSettings(e.target.value);
});
document.addEventListener('keydown', (e) => {
  if (e.target.id !== 'setq' || e.key !== 'Escape' || !e.target.value) return;
  e.preventDefault();
  e.stopPropagation();
  e.target.value = '';
  filterSettings('');
});
/** Where a category starts inside the scrolling settings body (independent of offsetParent, which themes change). */
const setTopOf = (c, body) => c.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
const setSmooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
/** Bring a category to the top of the settings and mark its chip. */
function setJump(id, behavior = setSmooth()) {
  const c = document.getElementById(id);
  const body = $('#settings-body');
  if (!c || !body) return;
  setSpyHold = Date.now() + (behavior === 'smooth' ? 700 : 0);
  body.scrollTo({ top: setTopOf(c, body) - 12, behavior });
  setNavOn(id);
}
function setNavOn(id) {
  let on = null;
  document.querySelectorAll('#setnav [data-setjump]').forEach((b) => {
    b.classList.toggle('on', b.dataset.setjump === id);
    if (b.dataset.setjump === id) on = b;
  });
  if (on) {
    // measured against the row itself (offsetLeft counts from the panel, which pushed the chip half out at the left edge)
    const nav = on.parentElement;
    const r = on.getBoundingClientRect(), n = nav.getBoundingClientRect();
    const x = nav.scrollLeft + (r.left - n.left) - (nav.clientWidth - r.width) / 2;
    nav.scrollTo({ left: Math.min(Math.max(0, x), nav.scrollWidth - nav.clientWidth), behavior: setSmooth() });
  }
  if (id) setCatKeep(id);
}
/** The category shown last is remembered for this session only (a new start opens Settings at the top). */
const SET_CAT_KEY = 'musik.setCat';
function setCatKeep(id) {
  try { sessionStorage.setItem(SET_CAT_KEY, id); } catch {}
}
function setCatLast() {
  try { return sessionStorage.getItem(SET_CAT_KEY) || ''; } catch { return ''; }
}
// while scrolling: the chip of the category at the top lights up and is remembered for this session
let setSpyHold = 0, setSpyRaf = 0;
function setSpy() {
  setSpyRaf = 0;
  const body = $('#settings-body');
  if (!body || Date.now() < setSpyHold || $('#setq')?.value.trim()) return;
  const top = body.getBoundingClientRect().top + 40;
  let cur = null;
  for (const c of body.querySelectorAll('.set-card:not([hidden])')) {
    if (c.getBoundingClientRect().top <= top) cur = c;
    else break;
  }
  // at the very end the last short categories cannot reach the top: the last one wins
  if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4) cur = [...body.querySelectorAll('.set-card:not([hidden])')].pop() || cur;
  if (cur && !document.querySelector(`#setnav [data-setjump="${cur.id}"].on`)) setNavOn(cur.id);
}
document.addEventListener('scroll', (e) => {
  if (e.target.id === 'settings-body' && !setSpyRaf) setSpyRaf = requestAnimationFrame(setSpy);
}, true);
document.addEventListener('click', (e) => {
  const j = e.target.closest('[data-setjump]');
  if (j) setJump(j.dataset.setjump);
});
let settingsOpener = null;
function openSettings(section = '') {
  closeSetSub();
  const q = $('#setq');
  if (q) q.value = '';
  const done = renderSettings();
  settingsOpener = document.activeElement;
  $('#settings').classList.add('open');
  $('#settings').inert = false;
  $('#scrim').classList.add('show');
  // a named section wins; otherwise the category from last time
  const id = section ? 'set-' + section : setCatLast();
  // older versions kept it in the prefs for good
  if ('setCat' in prefs) { delete prefs.setCat; savePrefs(); }
  Promise.resolve(done).then(() => requestAnimationFrame(() => {
    if (id && document.getElementById(id)) setJump(id, 'auto');
    else setNavOn($('#settings-body .set-card')?.id);
  }));
}
const openSettingsPage = openSettings;
// ---------- Spicetify in Green: colour schemes (color.ini) and own CSS, as if Spicetify were installed ----------
// The schemes of the official Spicetify themes ship with the app (web/vendor/spicetify, MIT). A scheme fills the same
// slots Spicetify fills in the original (main, sidebar, player, card, text, subtext, button …); the picked colours are
// kept in prefs.spice.c, so the look is there at once on the next start without loading the list.
// applyPrefs runs before this part of the file is reached: everything applySpice needs is a function declaration (hoisted)
function spiceKeys() { return ['text', 'subtext', 'main', 'main-elevated', 'main-secondary', 'highlight', 'highlight-elevated', 'sidebar', 'player', 'card', 'shadow', 'selected-row', 'button', 'button-active', 'button-secondary', 'button-disabled', 'tab-active', 'notification', 'notification-error', 'misc']; }
let spiceList = null;
const spiceSchemes = () => (spiceList ||= fetch('vendor/spicetify/schemes.json').then((r) => (r.ok ? r.json() : [])).catch(() => []));
function hexOk(v) { return /^[0-9a-f]{6}$/i.test(String(v || '')); }
function hexRgb(h) { return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); }
function hexLum(h) { const [r, g, b] = hexRgb(h); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; }
/** Reads a Spicetify color.ini: [Scheme] sections with key = hex lines, ; comments. Returns [{ s, c }]. */
function parseColorIni(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, '').replace(/^\s*#.*$/, '').trim();
    if (!line) continue;
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) { cur = { s: sec[1].trim().slice(0, 40), c: {} }; out.push(cur); continue; }
    const kv = /^([a-z-]+)\s*=\s*#?([0-9a-f]{6})\b/i.exec(line);
    if (cur && kv && spiceKeys().includes(kv[1].toLowerCase())) cur.c[kv[1].toLowerCase()] = kv[2].toLowerCase();
  }
  return out.filter((x) => x.c.main && x.c.text);
}
function applySpice() {
  let st = document.getElementById('spice-vars');
  const sp = prefs.spice || {};
  const on = curTheme() === 'green' && sp.on && sp.c && hexOk(sp.c.main) && hexOk(sp.c.text);
  document.documentElement.toggleAttribute('data-spice', !!on);
  const userCss = curTheme() === 'green' && sp.on && sp.css ? String(sp.css) : '';
  let us = document.getElementById('spice-user');
  if (userCss || us) {
    us ||= Object.assign(document.createElement('style'), { id: 'spice-user' });
    // own CSS comes last, so it wins like Spicetify's user.css; a closing tag inside it cannot break out of the style element
    us.textContent = spiceIds(userCss.replace(/<\/style/gi, '<\\/style'));
    document.head.appendChild(us);
  }
  // Spicetify on (Green + switch): theme CSS and snippets from the Marketplace, kept as one text so they are there at start
  const spOn = curTheme() === 'green' && !!sp.on;
  document.documentElement.toggleAttribute('data-spice-on', spOn);
  let mk = document.getElementById('spice-mk');
  const mkCss = spOn ? (() => { try { return localStorage.getItem('streyn.spice.css') || ''; } catch { return ''; } })() : '';
  if (mkCss || mk) {
    mk ||= Object.assign(document.createElement('style'), { id: 'spice-mk' });
    // ids of the original's boxes point at Green's (same list as spice.js)
    mk.textContent = spiceIds(mkCss.replace(/<\/style/gi, '<\\/style'));
    document.head.appendChild(mk);
    if (us) document.head.appendChild(us);
  }
  // later, not now: applyPrefs runs before the player exists (and before this file has defined it)
  setTimeout(() => (spOn ? spiceBoot().then((m) => m?.refreshActive()) : spiceMod?.refreshActive()));
  if (!on) { if (st) st.textContent = ''; return; }
  const c = sp.c;
  const h = (...ks) => { for (const k of ks) if (hexOk(c[k])) return '#' + c[k]; return null; };
  const text = h('text'), main = h('main');
  const rgba = (hex, a) => { const [r, g, b] = hexRgb(hex.slice(1)); return `rgba(${r}, ${g}, ${b}, ${a})`; };
  const button = h('button', 'text');
  const vars = {
    '--g-frame': h('sidebar', 'main'), '--g-base': main, '--g-player': h('player', 'sidebar', 'main'),
    '--g-highlight': h('highlight', 'card', 'main-elevated') || main, '--g-elevated': h('main-elevated', 'card') || main,
    '--g-elevated-hi': h('highlight-elevated', 'highlight', 'card') || main, '--g-menu': h('main-elevated', 'card') || main,
    '--g-tint': rgba(text, 0.07), '--g-tint-hi': rgba(text, 0.1), '--g-tint-press': rgba(text, 0.04),
    '--g-text': text, '--g-sub': h('subtext') || text, '--g-ess': h('subtext') || text, '--g-deco': h('card', 'main-elevated') || main,
    '--g-track': h('button-disabled', 'card') || main, '--g-green': button, '--g-green-hi': h('button-active', 'button') || button, '--g-green-press': button,
    '--g-ink': main, '--accent': button, '--accent2': h('button-active', 'button') || button, '--accent-ink': hexLum(button.slice(1)) > 0.55 ? '#000' : '#fff',
    '--bg': h('sidebar', 'main'), '--bg2': h('sidebar', 'main'), '--surface': h('card', 'main-elevated') || main, '--surface2': h('highlight', 'card') || main,
    '--line': h('card', 'main-elevated') || main, '--text': text, '--muted': h('subtext') || text
  };
  // the variables of the original too, so CSS written for Spicetify (var(--spice-main) …) works in own CSS
  for (const k of spiceKeys()) if (hexOk(c[k])) { vars['--spice-' + k] = '#' + c[k]; vars['--spice-rgb-' + k] = hexRgb(c[k]).join(','); }
  const body = Object.entries(vars).filter(([, v]) => v).map(([k, v]) => `${k}: ${v} !important;`).join(' ');
  st ||= Object.assign(document.createElement('style'), { id: 'spice-vars' });
  st.textContent = `:root[data-theme='green'][data-spice] { ${body} color-scheme: ${hexLum(main.slice(1)) > 0.5 ? 'light' : 'dark'}; }`;
  if (st.parentNode !== document.head || st.nextElementSibling?.tagName === 'LINK') document.head.appendChild(st);
  if (mk) document.head.appendChild(mk);
  if (us) document.head.appendChild(us);
}
/** Colour schemes of the Marketplace theme that is installed (its color.ini), shown with the theme's name. */
function themeSchemes() {
  const sp = prefs.spice || {};
  return (sp.tsch || []).map((x) => ({ ...x, t: (sp.tname || '') + ' · Marketplace' }));
}
function spiceOn() { return curTheme() === 'green' && !!prefs.spice?.on; }
let spiceBootP = null;
/** Loads Spicetify (API, then the installed extensions and apps) the first time it is on in this session. */
function spiceBoot() {
  if (!spiceOn() || !player) return Promise.resolve(spiceMod);
  return (spiceBootP ||= (async () => {
    try {
      const [core, store] = await Promise.all([import('./spice.js'), import('./spicestore.js')]);
      const bridge = spiceBridge();
      await core.bootSpice(bridge, spiceOn);
      spiceMod = core;
      // a store that cannot start (storage blocked) leaves the API running; booting again would start extensions twice
      await store.startStore(bridge).catch((e) => console.error('[Spicetify] store', e));
      core.reattach();
    } catch (e) {
      console.error('[Spicetify]', e);
      if (!spiceMod) spiceBootP = null;
    }
    return spiceMod;
  })());
}
/** The page a song is played from, as the original names it (the context of Spicetify.Player.data). */
function spiceCtxUri() {
  const k = String(playSrc.queue === player?.queue ? playSrc.key || '' : '');
  const m = /^playlist:?(\d+)$/.exec(k) || /^pl(\d+)$/.exec(k);
  if (m) return 'spotify:playlist:streyn-' + m[1];
  if (k === 'likes') return 'spotify:collection:tracks';
  return '';
}
async function spicePlayUri(uri, { skipTo } = {}) {
  const u = String(uri || '');
  const m = /^spotify:(track|album|playlist|artist|episode|show)[:/]([\w-]+)/.exec(u) || /open\.spotify\.com\/(track|album|playlist|artist|episode|show)\/([\w-]+)/.exec(u);
  if (/^spotify:(collection|user:[^:]+:collection)/.test(u)) { const l = await spiceBridge().likes(); return l.length && player.playList(l, 0); }
  if (!m) throw new Error('Unknown uri ' + u);
  const [, kind, id] = m;
  let tracks = [];
  if (kind === 'playlist' && id.startsWith('streyn-')) tracks = (await get(`/api/playlists/${id.slice(7)}`)).tracks || [];
  else if (kind === 'album') tracks = (await spotifyAlbum(id)).items.map(extTrack);
  else if (kind === 'artist') tracks = (await spotifyArtist(id)).tracks.map(extTrack);
  else tracks = ((await fetchLink(`https://open.spotify.com/${kind}/${id}`))?.items || []).map(extTrack);
  if (!tracks.length) throw new Error('Nothing to play');
  let start = 0;
  if (skipTo?.uri) start = Math.max(0, tracks.findIndex((x) => spiceMod?.uriOf(x) === skipTo.uri));
  else if (Number.isInteger(skipTo?.index)) start = Math.min(tracks.length - 1, Math.max(0, skipTo.index));
  player.playList(tracks, start);
}
/** Ids of the original's boxes in theme CSS point at Green's (same list as spice.js). */
function spiceIds(css) {
  return css.replace(/#main(?![\w-])/g, '#app').replace(/#main-view(?![\w-])/g, '#content').replace(/#Desktop_PanelContainer_Id(?![\w-])/g, '#gpanel').replace(/#Desktop_LeftSidebar_Id(?![\w-])/g, 'aside.side').replace(/#global-nav-bar(?![\w-])/g, '.titlebar');
}
function spiceBridge() {
  return {
    player, t, toast, menu, go, isLiked, toggleLike, applySpice, openExt, lyrics: loadLyrics,
    lang: () => prefs.lang || 'en',
    user: () => conn.user,
    cover: (tr) => (tr ? coverUrl(tr.id) : '') || '',
    setVolume: (v) => { player.setVolume(v); prefs.volume = v; savePrefs(); renderState(); },
    mute: () => document.querySelector('#player [data-act="mute"]')?.click(),
    colorOf: async (url) => {
      const p = url ? await colorFromUrl(url) : null;
      if (!p?.accent) return '';
      const c = document.createElement('canvas').getContext('2d');
      c.fillStyle = p.accent;
      return c.fillStyle;
    },
    contextUri: spiceCtxUri,
    themeName: () => prefs.spice?.tname || 'Green',
    schemeName: () => String(prefs.spice?.key || '').split('/').pop(),
    likes: async () => {
      const [local] = await Promise.all([get('/api/likes'), loadExtLikes()]);
      return [...[...extLikes.values()].map((x) => ({ ...histTrack(x), added: x.liked_at })), ...(local || [])];
    },
    playlists: async () => ((await get('/api/playlists').catch(() => [])) || []).map((p) => ({ id: p.id, name: p.name || '', canEdit: p.canEdit !== false, count: p.count ?? p.trackCount ?? 0, description: p.description || '', cover: '' })),
    playlistTracks: async (id) => (await get(`/api/playlists/${encodeURIComponent(id)}`)).tracks || [],
    addToPlaylist: async (id, tracks) => {
      const ids = tracks.filter((x) => !x.ext && typeof x.id === 'number').map((x) => x.id);
      if (!ids.length) throw new Error(t('error'));
      await post(`/api/playlists/${encodeURIComponent(id)}/tracks`, { trackIds: ids });
      state.cache.playlists = null;
      renderSidebarPlaylists();
    },
    spotifyTrack: async (id) => { const it = (await fetchLink('https://open.spotify.com/track/' + id).catch(() => null))?.items?.[0]; return it ? extTrack(it) : null; },
    playUri: spicePlayUri,
    parseIni: parseColorIni,
    setTheme: (name, schemes) => {
      const sp = prefs.spice || {};
      const wasTheme = String(sp.key || '').startsWith((sp.tname || '\u0000') + ' · Marketplace/');
      const patch = { tname: name, tsch: schemes.slice(0, 40) };
      if (schemes.length) Object.assign(patch, { on: true, key: name + ' · Marketplace/' + schemes[0].s, c: schemes[0].c });
      else if (wasTheme) Object.assign(patch, { key: '', c: null });
      saveSpice(patch);
    }
  };
}
function saveSpice(patch) {
  prefs.spice = { ...(prefs.spice || {}), ...patch };
  savePrefs();
  applySpice();
}
const spiceKey = (x) => (x.t || '') + '/' + x.s;
function spiceCard(x, curKey) {
  const c = x.c, col = (k, f) => '#' + (hexOk(c[k]) ? c[k] : hexOk(c[f]) ? c[f] : hexOk(c.main) ? c.main : '121212');
  const k = spiceKey(x);
  return `<button type="button" class="spice-card ${k === curKey ? 'on' : ''}" data-spice-pick="${esc(k)}" style="--sp-main:${col('main')};--sp-side:${col('sidebar', 'main')};--sp-text:${col('text')};--sp-sub:${col('subtext', 'text')};--sp-btn:${col('button', 'text')};--sp-card:${col('card', 'main')}">
    <span class="spice-prev"><i class="sp-side"></i><i class="sp-main"><b></b><b></b><s></s></i></span><span class="spice-name"><b>${esc(x.s)}</b><small>${esc(x.t || t('spiceOwn'))}</small></span></button>`;
}
async function spiceBody(q = '') {
  const list = await spiceSchemes();
  const sp = prefs.spice || {};
  const cur = sp.on ? sp.key || '' : '';
  const own = (sp.own || []).map((x) => ({ ...x, t: '' }));
  const ql = q.trim().toLowerCase();
  const all = [...own, ...themeSchemes(), ...list].filter((x) => !ql || (x.t + ' ' + x.s).toLowerCase().includes(ql));
  return `<div class="spice-grid">${all.map((x) => spiceCard(x, cur)).join('') || `<p class="muted">${t('noResults')}</p>`}</div>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-spice-pick]');
  if (b) {
    const k = b.dataset.spicePick;
    const sp = prefs.spice || {};
    const x = [...(sp.own || []).map((o) => ({ ...o, t: '' })), ...themeSchemes(), ...(await spiceSchemes())].find((y) => spiceKey(y) === k);
    if (!x) return;
    saveSpice({ on: true, key: k, c: x.c });
    document.querySelectorAll('.spice-card').forEach((n) => n.classList.toggle('on', n === b));
    const swc = document.getElementById('spicesw');
    if (swc) swc.checked = true;
    return;
  }
  if (e.target.closest('[data-spice-import]')) {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.ini,.txt,text/plain' });
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f || f.size > 200000) return;
      const found = parseColorIni(await f.text());
      if (!found.length) return toast(t('spiceBadIni'));
      const own = [...(prefs.spice?.own || []).filter((o) => !found.some((n) => n.s === o.s)), ...found].slice(-40);
      saveSpice({ own, on: true, key: '/' + found[0].s, c: found[0].c });
      toast(t('spiceImported', { n: found.length }));
      const g = document.querySelector('.spice-grid');
      if (g) g.outerHTML = await spiceBody(document.getElementById('spiceq')?.value || '');
    };
    inp.click();
    return;
  }
  if (e.target.closest('[data-spice-css]')) {
    const ta = document.getElementById('spicecss');
    if (ta) { saveSpice({ css: ta.value.slice(0, 100000) }); toast(t('saved')); }
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'spicesw') {
    const on = e.target.checked;
    if (!on && spiceMod) toast(t('spiceReload'), 'info');
    if (on && !prefs.spice?.c) return spiceSchemes().then((l) => { const x = l.find((y) => y.s === 'Original') || l[0]; if (!x) { e.target.checked = false; return; } saveSpice({ on: true, key: spiceKey(x), c: x.c }); document.querySelector(`[data-spice-pick="${CSS.escape(spiceKey(x))}"]`)?.classList.add('on'); });
    saveSpice({ on });
    if (!on) document.querySelectorAll('.spice-card.on').forEach((n) => n.classList.remove('on'));
  }
});
let spiceQT = 0;
document.addEventListener('input', (e) => {
  if (e.target.id !== 'spiceq') return;
  clearTimeout(spiceQT);
  spiceQT = setTimeout(async () => { const g = document.querySelector('.spice-grid'); if (g) g.outerHTML = await spiceBody(e.target.value); }, 150);
});

// ---------- settings submenus: a page inside settings with its own back arrow (excluded songs) ----------
const SET_SUBS = {
  spice: () => ({
    title: 'Spicetify',
    hint: t('spiceHint'),
    body: `<section class="set-card spice-top">${setRow('Spicetify', sw('spicesw', !!prefs.spice?.on, 'Spicetify'), { hint: t('spiceOnHint') })}
      <div class="spice-tools"><div class="searchbar">${icon('search')}<input id="spiceq" type="search" placeholder="${t('spiceSearch')}" autocomplete="off"></div><button class="btn" data-spice-import>${icon('upload')}${t('spiceImport')}</button></div></section>
      <section class="set-card"><h3 class="spice-h">Marketplace</h3><p class="muted small">${t('spiceMkHint')}</p><div class="spice-css-acts start"><button class="btn primary" data-spmk>${icon('sparkle')}Marketplace</button><span class="muted small">${spiceCounts()}</span></div></section>
      <section class="set-card"><h3 class="spice-h">${t('spiceThemes')}</h3><div class="spice-slot">${'<div class="spice-grid"></div>'}</div></section>
      <section class="set-card"><h3 class="spice-h">${t('spiceCss')}</h3><p class="muted small">${t('spiceCssHint')}</p><textarea id="spicecss" class="spice-css" spellcheck="false" rows="8" placeholder=":root { --spice-button: #ff5c8a; }">${esc(prefs.spice?.css || '')}</textarea><div class="spice-css-acts"><button class="btn primary" data-spice-css>${t('save')}</button></div></section>`,
    after: async (box) => { const g = box.querySelector('.spice-grid'); if (g) g.outerHTML = await spiceBody(); }
  }),
  taste: () => ({ title: t('tasteExcludedList'), hint: t('tasteExcludedHint'), body: `<div id="tastelist" class="tastelist">${tasteListHtml()}</div>` })
};
/** "3 extensions · 1 theme …": what the Marketplace installed on this device. */
function spiceCounts() {
  let v = {};
  try { v = JSON.parse(localStorage.getItem('streyn.spice.inst')) || {}; } catch {}
  const n = [[v.ext?.length, 'spiceExts'], [v.theme ? 1 : 0, 'spiceThemes'], [v.snips?.length, 'spiceSnips'], [v.apps?.length, 'spiceApps']].filter(([c]) => c);
  return n.length ? esc(n.map(([c, k]) => `${c} ${t(k)}`).join(' · ')) : t('spiceNone');
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-spmk]')) return;
  if (!prefs.spice?.on) return toast(t('spiceTurnOn'), 'info');
  go('#/spice/marketplace');
});
function openSetSub(id) {
  const box = $('#setsub'), sub = SET_SUBS[id]?.();
  if (!box || !sub) return;
  box.innerHTML = `<div class="set-top"><div class="set-head"><button class="icon-btn" data-setsubback title="${t('back')}">${icon('back')}</button><h2>${esc(sub.title)}</h2></div><p class="muted small set-sub-hint">${sub.hint}</p></div><div class="set-sub-body"><div class="set-cards">${sub.body}</div></div>`;
  box.hidden = false;
  $('#settings').classList.remove('sub-back');
  $('#settings').classList.add('sub');
  sub.after?.(box);
  box.querySelector('[data-setsubback]')?.focus();
}
function closeSetSub(back = false) {
  const box = $('#setsub');
  if (!box || box.hidden) return false;
  box.hidden = true;
  box.innerHTML = '';
  const set = $('#settings');
  // back to the list inside the panel: it comes in from the left (style.css); showing it again starts the move
  set.classList.toggle('sub-back', back);
  set.classList.remove('sub');
  $('[data-setsub]')?.focus();
  return true;
}
document.addEventListener('click', (e) => {
  const o = e.target.closest('[data-setsub]');
  if (o) return openSetSub(o.dataset.setsub);
  if (e.target.closest('[data-setsubback]')) closeSetSub(true);
});
function closeSettings() {
  // hidden by opacity only: inert keeps its buttons out of the Tab order while closed
  const box = $('#settings');
  closeSetSub();
  box.classList.remove('open');
  box.inert = true;
  $('#scrim').classList.remove('show');
  clearInterval(state.scanTimer);
  clearTimeout(glyphPollT);
  if (box.contains(document.activeElement) || document.activeElement === document.body) settingsOpener?.focus?.();
  settingsOpener = null;
}
// ---------- settings: a full page with search, categories as cards, one row per setting ----------
/** One setting: label and hint on the left, the control on the right (or below when wide). */
function setRow(label, control, { hint = '', keys = '', wide = false, cls = '', aside = '' } = {}) {
  return `<div class="set-row ${wide ? 'wide' : ''} ${cls}" data-k="${esc((label + ' ' + hint + ' ' + keys).toLowerCase())}"><div class="sr-text"><div class="sr-label">${aside ? `<span class="sr-head"><span>${label}</span>${aside}</span>` : label}</div>${hint ? `<div class="sr-hint">${hint}</div>` : ''}</div><div class="sr-ctl">${control}</div></div>`;
}
// ---------- devices: where the sound goes, headphones and Bluetooth ----------
const DEV_ICON = { bluetooth: 'bluetooth', wired: 'headphones', usb: 'headphones', hdmi: 'speaker', phone: 'phone', out: 'speaker', acc_phone: 'phone', acc_computer: 'computer', acc_web: 'devices', acc_display: 'speaker' };
let outDevices = null; // desktop and browser: the audio outputs the system offers
async function loadOutputs(ask) {
  if (!navigator.mediaDevices?.enumerateDevices || !('setSinkId' in HTMLMediaElement.prototype)) return (outDevices = []);
  let list = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'audiooutput');
  // browsers only name the outputs after the microphone question was answered once
  if (ask && list.length && !list.some((d) => d.label)) {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
    s?.getTracks().forEach((x) => x.stop());
    list = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'audiooutput');
  }
  return (outDevices = list);
}
/** This device can get its own name: other devices of the account and the device picker show it. */
function devicesHtml() {
  return setRow(t('devNameRow'), `<div class="remoteedit"><input id="devname" class="textin" maxlength="40" value="${esc(prefs.devName || '')}" placeholder="${esc(autoDeviceName())}" autocomplete="off" spellcheck="false"><button class="btn primary" data-savedevname>${t('save')}</button></div>`, { hint: t('devNameHint'), keys: 'name umbenennen rename gerät device', wide: true }) +
    setRow(t('dispRow'), `<label class="switch"><input type="checkbox" id="dispmode" ${isDisplay() ? 'checked' : ''}><span></span></label>`, { hint: t('dispHint'), keys: 'display echo show alexa tv fernseher tablet lautsprecher speaker visualizer' }) +
    devicesHtmlInner();
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-savedevname]')) return;
  prefs.devName = ($('#devname')?.value || '').trim().slice(0, 40);
  savePrefs();
  toast(t('devNameSaved', { name: myDeviceName() }));
  presenceTick?.().catch?.(() => {});
  redrawDevices();
});
document.addEventListener('keydown', (e) => { if (e.target.id === 'devname' && e.key === 'Enter') $('[data-savedevname]')?.click(); });
function devicesHtmlInner() {
  const A = window.MusikAndroid;
  const line = (ic, name, on, attr = '') => `<${attr ? 'button' : 'div'} class="dev ${on ? 'on' : ''}" ${attr}>${icon(ic)}<span>${esc(name)}</span>${on ? `<small>${t('devPlaying')}</small>` : ''}</${attr ? 'button' : 'div'}>`;
  if (A?.audioDevices) {
    let list = [];
    try { list = JSON.parse(A.audioDevices()); } catch {}
    return (
      setRow(t('devOutput'), `<div class="devlist">${list.map((d) => line(DEV_ICON[d.kind] || 'speaker', d.name || t('dev_' + d.kind), d.active, A.setOutput ? `data-pickdev="${esc(String(d.id ?? ''))}"` : '')).join('') || line('phone', t('dev_phone'), true)}</div>`, { hint: t('devOutputHint'), wide: true, keys: 'bluetooth kopfhörer headphones lautsprecher speaker ausgabe output gerät device' }) +
      setRow(t('devSwitch'), `<div class="stack"><button class="btn" data-devout>${icon('speaker')}${t('devSwitchBtn')}</button>${A.openBluetooth ? `<button class="btn" data-devbt>${icon('bluetooth')}${t('devBtSettings')}</button>` : ''}</div>`, { hint: t('devSwitchHint'), keys: 'bluetooth verbinden connect koppeln pair' }) +
      setRow(t('devPause'), sw('devpause', A.getPlayPref('pauseOnDisconnect'), t('devPause')), { hint: t('devPauseHint'), keys: 'bluetooth pause trennen disconnect' }) +
      setRow(t('devResume'), sw('devresume', A.getPlayPref('resumeOnConnect'), t('devResume')), { hint: t('devResumeHint'), keys: 'bluetooth weiter resume verbinden auto' }) +
      setRow(t('devKeepApps'), sw('devkeepapps', A.getPlayPref('keepWithApps'), t('devKeepApps')), { hint: t('devKeepAppsHint'), keys: 'spiel game app pause stopp stop fokus focus weiter keep hintergrund background' }) +
      (A.resetAsks ? setRow(t('askAgain'), `<button class="btn" data-resetasks>${t('askAgainBtn')}</button>`, { hint: t('askAgainHint'), keys: 'erlaubnis permission fragen ask nein no mikrofon benachrichtigung notification' }) : '')
    );
  }
  if (outDevices === null) {
    loadOutputs(false).then(() => {
      if (!$('#set-devices')) return;
      $('#set-devices').outerHTML = setCard('devices', 'bluetooth', t('devices'), devicesHtml());
      filterSettings($('#setq')?.value || '');
    });
    return setRow(t('devOutput'), `<span class="muted small">…</span>`, { hint: t('devOutputHint') });
  }
  if (!outDevices.length) return setRow(t('devOutput'), `<span class="muted small">${t('devSystem')}</span>`, { hint: t('devNoPick'), keys: 'bluetooth ausgabe output' });
  const named = outDevices.some((d) => d.label);
  const cur = prefs.sink && outDevices.some((d) => d.deviceId === prefs.sink) ? prefs.sink : 'default';
  const kind = (l) => (/bluetooth|airpods|buds|wh-|wf-/i.test(l) ? 'bluetooth' : /head|kopf/i.test(l) ? 'wired' : 'out');
  return (
    setRow(t('devOutput'), named ? `<div class="devlist">${outDevices.map((d, i) => line(DEV_ICON[kind(d.label)], d.deviceId === 'default' ? t('devSystem') : d.label || t('devOutput') + ' ' + (i + 1), d.deviceId === cur || (cur === 'default' && i === 0 && !outDevices.some((x) => x.deviceId === 'default')), `data-sink="${esc(d.deviceId)}"`)).join('')}</div>` : `<button class="btn" data-devask>${icon('speaker')}${t('devShow')}</button>`, { hint: named ? t('devPickHint') : t('devAskHint'), wide: named, keys: 'bluetooth kopfhörer headphones lautsprecher speaker ausgabe output gerät device' })
  );
}
const redrawDevices = () => {
  if ($('#set-devices')) {
    $('#set-devices').outerHTML = setCard('devices', 'bluetooth', t('devices'), devicesHtml());
    filterSettings($('#setq')?.value || '');
  }
  paintDevice();
  if ($('.devsheet')) fillDevSheet();
};
window.musikDevices = () => setTimeout(redrawDevices, 250);

// ---------- device picker like Spotify's: current device on top, the others below ----------
function deviceList() {
  const A = window.MusikAndroid;
  if (A?.audioDevices) {
    let l = [];
    try { l = JSON.parse(A.audioDevices()); } catch {}
    if (!l.length) l = [{ id: 0, kind: 'phone', name: '', active: true }];
    return l.map((d) => ({ id: String(d.id ?? ''), kind: d.kind, name: (d.kind === 'phone' && prefs.devName) || d.name || t('dev_' + d.kind), active: !!d.active, android: true }));
  }
  if (!outDevices?.length) return [{ id: 'default', kind: 'out', name: prefs.devName || (window.musikDesktop ? t('devThisComputer') : t('devThisBrowser')), active: true }];
  const kind = (l) => (/bluetooth|airpods|buds|wh-|wf-|jbl|bose|sony/i.test(l) ? 'bluetooth' : /head|kopf|hörer|phone/i.test(l) ? 'wired' : 'out');
  const cur = prefs.sink && outDevices.some((d) => d.deviceId === prefs.sink) ? prefs.sink : 'default';
  const l = outDevices.filter((d) => d.deviceId !== 'communications').map((d, i) => ({ id: d.deviceId, kind: kind(d.label), name: d.deviceId === 'default' ? prefs.devName || (window.musikDesktop ? t('devThisComputer') : t('devSystem')) : d.label || t('devOutput') + ' ' + (i + 1), active: d.deviceId === cur }));
  if (!l.some((d) => d.active) && l[0]) l[0].active = true;
  return l;
}
/** Spotify shows the device in accent colour under the song once the sound leaves the phone. */
function paintDevice() {
  const rd = ctlDev();
  const cur = rd ? { kind: 'acc_' + rd.kind, name: rd.name } : deviceList().find((d) => d.active);
  const away = !!rd || (cur && !['phone', 'out'].includes(cur.kind) && !(cur.id === 'default'));
  const line = $('.np-dev');
  if ($('#mini') && $('#mini').classList.contains('devaway') !== !!away) { $('#mini').classList.toggle('devaway', !!away); playerMarquees(); }
  if (line) {
    line.hidden = !away;
    line.innerHTML = away ? `${icon(DEV_ICON[cur.kind] || 'speaker')}<span><em>${esc(cur.name)}</em></span>` : '';
    requestAnimationFrame(() => marquee(line.querySelector('span')));
  }
  const fd = $('.fs-dev');
  if (fd) {
    fd.classList.toggle('away', !!away);
    fd.querySelector('span').textContent = cur ? cur.name : '';
    fd.querySelector('svg')?.replaceWith(document.createRange().createContextualFragment(icon(away ? DEV_ICON[cur.kind] || 'speaker' : 'devices')));
  }
  document.querySelectorAll('.devbtn').forEach((b) => b.classList.toggle('away', !!away));
  const gc = $('.gconnect');
  if (gc) {
    gc.hidden = !away;
    gc.querySelector('span').textContent = away ? t('gPlayingOn', { name: cur.name }) : '';
    document.documentElement.classList.toggle('gaway', !!away);
  }
}
/** A name that does not fit glides slowly to its end and back, so it can be read in full. */
function marquee(box) {
  if (!box) return;
  box.classList.remove('mq');
  const over = box.scrollWidth - box.clientWidth;
  if (over > 3) {
    box.style.setProperty('--mq', `${-over - 6}px`);
    box.style.setProperty('--mqt', `${Math.max(5, over / 14 + 3)}s`);
    box.classList.add('mq');
  }
}
addEventListener('resize', () => marquee($('.np-dev span')));
/** Phone, like Spotify: a song name or artist line that does not fit waits a moment, then runs to the left in a loop
   (the text follows itself after a gap) and rests again at the start. Desktop keeps the cut-off with dots. */
function spotMarquee(el) {
  if (!el) return;
  const old = el.querySelector(':scope > .smq');
  if (old) el.innerHTML = old.firstElementChild.innerHTML;
  el.classList.remove('smq-on');
  if (!matchMedia(PHONE_MQ).matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (el.scrollWidth - el.clientWidth <= 2) return;
  const html = el.innerHTML;
  el.innerHTML = `<span class="smq"><span>${html}</span><span aria-hidden="true" inert>${html}</span></span>`;
  const w = el.querySelector('.smq > span').offsetWidth + 40;
  el.style.setProperty('--smq-w', `-${w}px`);
  // about 30 px a second plus the rest at the start, like Spotify
  el.style.setProperty('--smq-t', `${(w / 30 + 2.5).toFixed(1)}s`);
  el.classList.add('smq-on');
}
function playerMarquees() {
  // after layout, so the widths are real (the big player may only just be opening)
  requestAnimationFrame(() => ['#np-title', '#np-artist', '#fs-title', '#fs-artist'].forEach((s) => spotMarquee($(s))));
}
addEventListener('resize', () => playerMarquees());
matchMedia(PHONE_MQ).addEventListener?.('change', () => playerMarquees());
function fillDevSheet() {
  const box = $('.devsheet .ds-body');
  if (!box) return;
  const l = deviceList();
  const here = l.find((d) => d.active) || l[0];
  const rd = ctlDev();
  // steering another device: that one is the current one, this device comes first in the list (tap = music back here)
  const cur = rd ? { kind: 'acc_' + rd.kind, name: rd.name, sub: rd._q[0] ? `${rd._q[0].title} · ${rd._q[0].artist || ''}` : '' } : here;
  const others = rd ? [] : l.filter((d) => d !== cur);
  const A = window.MusikAndroid;
  const row = (d) => `<button class="ds-row" data-pickdev="${esc(d.id)}">${icon(DEV_ICON[d.kind] || 'speaker')}<span><b>${esc(d.name)}</b><small>${t('dev_' + d.kind) !== 'dev_' + d.kind && d.name !== t('dev_' + d.kind) ? t('dev_' + d.kind) : ''}</small></span></button>`;
  const named = !outDevices || outDevices.some((d) => d.label) || A;
  box.innerHTML = `
    <div class="ds-cur${rd ? ' remote' : ''}">${icon(DEV_ICON[cur.kind] || 'speaker')}<div><small>${t('devCurrent')}</small><b>${esc(cur.name)}</b>${cur.sub ? `<small class="ds-sub">${esc(cur.sub)}</small>` : ''}</div><i class="ds-eq"><i></i><i></i><i></i></i></div>
    ${rd ? dispVizHtml(rd) : ''}
    <h4>${t('devSelect')}</h4>
    ${rd ? `<button class="ds-row" data-bringhere>${icon(KIND_ICON[myKind()] || 'devices')}<span><b>${esc(myDeviceName())}</b><small>${t('devThisOne')}</small></span></button>` : ''}
    ${accountDevicesHtml(false)}
    ${others.length ? others.map(row).join('') : rd || remoteDevs.length ? '' : `<p class="muted small ds-none">${t(A ? 'devNoneAndroid' : named ? 'devNone' : 'devAskHint')}</p>`}
    ${!A && !named && !rd ? `<button class="btn" data-devask>${icon('speaker')}${t('devShow')}</button>` : ''}
    <div class="ds-more">
      ${A?.openBluetooth ? `<button class="btn" data-devbt>${icon('bluetooth')}${t('devPair')}</button>` : ''}
      ${A?.openOutput ? `<button class="btn" data-devout>${icon('speaker')}${t('devSystemPicker')}</button>` : ''}
    </div>
    ${A || rd ? '' : `<p class="muted small">${t('devPickHint')}</p>`}`;
}
// ---------- other devices of the same account, like Spotify Connect ----------
// Every open app reports what it plays. Another device can be picked in the device menu: the music moves there and
// this app becomes its remote (play, pause, skip, seek, volume, queue). When nothing plays here but on another
// device, this app shows and steers that one by itself, as Spotify does. Commands arrive at once through a long poll.
const DEV_ID = (() => {
  try {
    let id = localStorage.getItem('musik.devid');
    if (!id) localStorage.setItem('musik.devid', (id = Math.random().toString(36).slice(2, 12)));
    return id;
  } catch {
    return 'x' + Math.random().toString(36).slice(2, 10);
  }
})();
function myDeviceName() {
  return (prefs.devName || '').trim() || autoDeviceName();
}
function autoDeviceName() {
  const ua = navigator.userAgent;
  if (ECHO_SHOW) return 'Echo Show';
  if (window.MusikAndroid?.isIOS) return window.MusikAndroid.model?.() || 'iPhone';
  if (window.MusikAndroid) {
    const m = ua.match(/Android [\d.]+; ([^;)]+?)(?: Build|\))/);
    return m && !/^K$/.test(m[1]) ? m[1].trim() : 'Android';
  }
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : 'Linux';
  if (window.musikDesktop) return t('devPc', { os });
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${br} (${os})`;
}
const myKind = () => (isDisplay() ? 'display' : window.MusikAndroid || /Android|iPhone/.test(navigator.userAgent) ? 'phone' : window.musikDesktop ? 'computer' : 'web');
const KIND_ICON = { phone: 'phone', computer: 'computer', web: 'devices', display: 'speaker' };
let remoteDevs = []; // the other devices of the account, also the ones that play nothing
let elsewhereHidden = '';
let localPlayer = null; // the player of this device; `player` is the same one seen through the remote control
let ctl = null; // the device of the account this app steers right now
let ctlOff = ''; // a device the person took the music back from: not steered again by itself while it plays
let presV = 0; // newest change of the other devices this app knows
let presSeq = 0; // sequence of the newest server answer applied
let cmdChain = Promise.resolve(); // commands from other devices, one after another
let devListSig = '';
let remoteEmitting = false; // the player events below come from another device, not from this one
const packTrack = (x) => (x ? (x.pod ? { ...x, pod: { ...x.pod, desc: '' }, cover: extCovers.get(x.id) || x.cover || '' } : x.ext ? { ...x, cover: extCovers.get(x.id) || x.cover || '' } : { id: x.id, title: x.title, artist: x.artist, album: x.album, album_artist: x.album_artist, duration: x.duration, has_cover: x.has_cover }) : null);
const ctlDev = () => (ctl && remoteDevs.find((d) => d.device === ctl)) || null;
const ctlOn = () => !!ctlDev();
/** A song as it came from another device: without the list of the songs after it, its cover known to this app. */
const SAFE_ID = /^[^<>"'&`\s]{1,300}$/;
function remoteTrack(x) {
  if (!x || typeof x !== 'object') return null;
  // ids land in attributes and URLs: only plain numbers or plain text ids from another device
  if (!(Number.isSafeInteger(x.id) || (typeof x.id === 'string' && SAFE_ID.test(x.id)))) return null;
  const { next, ...rest } = x;
  rest.title = String(rest.title ?? '');
  rest.artist = String(rest.artist ?? '');
  rest.duration = Number(rest.duration) || 0;
  if (rest.pod) {
    // an episode: only the fields the app uses, in their own types (show is a number, it lands in links)
    const p = rest.pod;
    if (typeof p !== 'object' || !Number.isSafeInteger(Number(p.show)) || !(typeof p.ep === 'string' || Number.isSafeInteger(p.ep))) return null;
    rest.pod = { show: Number(p.show), ep: p.ep, showTitle: String(p.showTitle ?? ''), author: String(p.author ?? ''), date: Number(p.date) || 0, cover: typeof p.cover === 'string' && /^https:\/\//.test(p.cover) ? p.cover : '', desc: '', pos: Number(p.pos) || 0, done: !!p.done };
  }
  if ((rest.ext || rest.pod) && typeof rest.cover === 'string' && /^https:\/\//.test(rest.cover)) extCovers.set(rest.id, rest.cover);
  return rest;
}
/** Where the song on another device is now: its last report plus the time since, while it plays. */
function remotePos(d) {
  if (!d) return 0;
  const p = d.position + (d.playing ? (Date.now() - d.recv + d.lag) / 1000 : 0);
  const dur = d.duration || d.track?.duration || 0;
  return Math.max(0, dur ? Math.min(p, dur) : p);
}
function remoteEmit(...types) {
  if (!localPlayer) return;
  remoteEmitting = true;
  try {
    types.forEach((ty) => localPlayer.dispatchEvent(new Event(ty)));
  } finally {
    remoteEmitting = false;
  }
}
function remoteCmd(id, cmd, extra = {}) {
  return post(`/api/presence/${encodeURIComponent(id)}/cmd`, { cmd, ...extra }).catch(() => ({ ok: false }));
}
/** A command for the device this app steers; the screen shows the result right away, the device's report confirms it. */
function ctlCmd(cmd, extra = {}, local) {
  const d = ctlDev();
  if (!d) return;
  remoteCmd(d.device, cmd, extra);
  if (local) {
    local(d);
    // shuffle and repeat are drawn with the song (change), the rest with the play state
    remoteEmit(...(cmd === 'shuffle' || cmd === 'repeat' ? ['change'] : []), 'state', 'time');
  }
}
/** Songs sent along by another device, made playable here (own songs fetched in full, outside ones as they are). */
async function resolveAligned(items) {
  const own = (x) => x && !x.ext && !x.pod && Number.isSafeInteger(x.id);
  const localIds = items.filter(own).map((x) => x.id);
  let byId = new Map();
  if (localIds.length) byId = new Map((await post('/api/tracks/batch', { ids: localIds }).catch(() => [])).map((x) => [x.id, x]));
  // outside songs and podcast episodes come as they are, own songs in full from this server; null where one is missing
  return items.map((x) => (x?.ext || x?.pod ? remoteTrack(x) : own(x) ? byId.get(x.id) || null : null));
}
async function resolveItems(items) {
  return (await resolveAligned(items)).filter(Boolean);
}
/** Where a moved song starts: its spot, unless that is at the very start or end. */
const startAt = (song, pos) => (pos > 2 && (!song.duration || pos < song.duration - 2) ? pos : 0);
/** Sends songs to another device and has it play them from `start` on (also at a spot in the song). */
function sendLoad(id, tracks, start = 0, { pos = 0, playing = true, shuffle = false, repeat = 'off' } = {}) {
  let list = tracks.slice();
  let idx = Math.min(Math.max(0, start), list.length - 1);
  if (shuffle) {
    const first = list.splice(idx, 1);
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    list = [...first, ...list];
    idx = 0;
  }
  // a few songs before the one that starts (for "back"), then up to 100 in all
  const from = Math.max(0, idx - 15);
  const items = list.slice(from, from + 100).map(packTrack);
  const sent = remoteCmd(id, 'load', { items, index: idx - from, pos, playing, shuffle, repeat });
  const d = remoteDevs.find((x) => x.device === id);
  if (d) {
    const up = items.slice(idx - from);
    d.track = { ...up[0], next: up.slice(1, 31) };
    d._q = [remoteTrack(up[0]), ...up.slice(1, 31).map(remoteTrack)];
    Object.assign(d, { position: pos, playing, recv: Date.now(), lag: 0, shuffle, repeat });
    if (d.device === ctl) remoteEmit('change', 'state', 'time');
  }
  return sent;
}
// what the player shows and does while another device is steered
const REMOTE_GET = {
  current: (d) => d._q[0] || null,
  playing: (d) => !!d.playing,
  position: remotePos,
  duration: (d) => d.duration || d.track?.duration || 0,
  volume: (d) => d.volume ?? 1,
  shuffled: (d) => !!d.shuffle,
  repeat: (d) => d.repeat || 'off',
  queue: (d) => d._q,
  index: (d) => (d._q.length ? 0 : -1),
  buffering: () => false,
  dormant: () => false,
  queueEnded: () => false
};
/** Volume of the steered device: the screen follows at once, the device gets at most one command every 150 ms (the
 *  last value wins), and its own reports keep the new value for a moment, so a late report of the old level does not
 *  make the slider jump back and forth (a slider drag used to send one request per pixel, which arrived late). */
let volOut = null;
let volHold = null;
function remoteVolume(d, v) {
  v = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  d.volume = v;
  volHold = { dev: d.device, v, until: Date.now() + 2000 };
  remoteEmit('state');
  if (volOut && volOut.dev === d.device) return void (volOut.v = v);
  // another device: the last value for the old one still goes out, the new one gets its own loop
  if (volOut && volOut.sent !== volOut.v) remoteCmd(volOut.dev, 'volume', { vol: volOut.v });
  const o = (volOut = { dev: d.device, v });
  const send = () => {
    if (volOut !== o) return;
    if (o.sent === o.v) return void (volOut = null);
    o.sent = o.v;
    setTimeout(send, 150);
    // the hold runs from the last command that left, so the device's report of it has time to come back
    if (volHold?.dev === o.dev) volHold.until = Date.now() + 2000;
    remoteCmd(o.dev, 'volume', { vol: o.v });
  };
  send();
}
/** The phone's volume keys while this app steers another device: they change that device's volume, like Spotify.
 *  With no device to steer any more the phone's own volume changes. */
window.musikVolKey = (dir) => {
  const d = ctlDev();
  if (!d) {
    try {
      window.MusikAndroid?.phoneVolume?.(dir > 0);
    } catch {}
    return false;
  }
  const v = Math.round(Math.min(1, Math.max(0, (d.volume ?? 1) + (dir > 0 ? 0.05 : -0.05))) * 100) / 100;
  remoteVolume(d, v);
  toast(`${t('volume')} ${Math.round(v * 100)} %${d.name ? ' · ' + d.name : ''}`, 'info', 'vol');
  return true;
};
const REMOTE_DO = {
  toggle: (d) => ctlCmd(d.playing ? 'pause' : 'play', {}, (x) => (x.position = remotePos(x), x.recv = Date.now(), x.lag = 0, x.playing = !x.playing)),
  play: () => ctlCmd('play', {}, (x) => (x.recv = Date.now(), x.lag = 0, x.playing = true)),
  pause: () => ctlCmd('pause', {}, (x) => (x.position = remotePos(x), x.playing = false)),
  next: () => ctlCmd('next'),
  prev: () => ctlCmd('prev'),
  seek: (d, s) => ctlCmd('seek', { pos: s }, (x) => (x.position = s, x.recv = Date.now(), x.lag = 0)),
  skipBy: (d, s) => REMOTE_DO.seek(d, Math.max(0, remotePos(d) + s)),
  setVolume: (d, v) => remoteVolume(d, v),
  jump: (d, i) => i > 0 && ctlCmd('jump', { ahead: i }),
  removeAt: (d, i) => i > 0 && ctlCmd('qremove', { ahead: i }),
  clearUpcoming: () => ctlCmd('clearq'),
  move: () => {},
  toggleShuffle: (d) => ctlCmd('shuffle', { on: !d.shuffle }, (x) => (x.shuffle = !x.shuffle)),
  cycleRepeat: (d) => ctlCmd('repeat', { mode: { off: 'all', all: 'one', one: 'off' }[d.repeat || 'off'] }, (x) => (x.repeat = { off: 'all', all: 'one', one: 'off' }[x.repeat || 'off'])),
  playList: (d, tracks, start = 0, { shuffle = false, at = 0 } = {}) => tracks?.length && sendLoad(d.device, tracks, start, { shuffle, pos: at || 0, repeat: d.repeat || 'off' }),
  add: (d, tracks, toast = true) => (tracks?.length && ctlCmd('queue', { items: tracks.slice(0, 100).map(packTrack) }), toast),
  playNext: (d, tracks) => tracks?.length && ctlCmd('queue', { items: tracks.slice(0, 100).map(packTrack), next: true })
};
/** The player as the rest of the app sees it: this device's own one, or the steered device while one is picked. */
function remoteWrap(real) {
  localPlayer = real;
  return new Proxy(real, {
    get(tgt, k) {
      const d = ctlDev();
      if (d && typeof k === 'string') {
        if (Object.hasOwn(REMOTE_GET, k)) return REMOTE_GET[k](d);
        if (Object.hasOwn(REMOTE_DO, k)) return (...a) => REMOTE_DO[k](d, ...a);
      }
      const v = Reflect.get(tgt, k, tgt);
      return typeof v === 'function' ? v.bind(tgt) : v;
    },
    set(tgt, k, v) {
      tgt[k] = v;
      return true;
    }
  });
}
let ctlTimer = 0;
function setCtl(id) {
  if ((ctl || null) === (id || null)) return;
  ctl = id || null;
  // Android: the volume keys steer that device now (and the phone itself again afterwards)
  try {
    window.MusikAndroid?.setRemoteVolume?.(!!ctl);
  } catch {}
  clearInterval(ctlTimer);
  // the clock of the steered device runs here between its reports
  if (ctl) ctlTimer = setInterval(() => ctlDev()?.playing && remoteEmit('time'), 500);
  remoteEmit('change', 'state', 'time');
  paintDevice();
  paintElsewhere();
  if ($('.devsheet')) fillDevSheet();
}
/** Commands from another device of the account for this one. */
async function runCmd(c, tok = conn.token) {
  const p = localPlayer;
  if (!p) return;
  const at = (n) => p.index + n;
  switch (c.cmd) {
    case 'pause': return p.pause();
    case 'play': return p.current && p.play();
    case 'next': return p.next();
    case 'prev': return p.prev();
    case 'seek': return p.current && p.seek(Number(c.pos) || 0);
    case 'volume':
      p.setVolume(Math.min(1, Math.max(0, Number(c.vol))));
      prefs.volume = p.volume;
      return savePrefs();
    case 'shuffle': return !!c.on !== !!p.shuffled && p.toggleShuffle();
    case 'repeat':
      for (let i = 0; i < 3 && p.repeat !== c.mode; i++) p.cycleRepeat();
      return;
    case 'jump': return at(c.ahead) < p.queue.length && p.jump(at(c.ahead));
    case 'qremove': return at(c.ahead) < p.queue.length && p.removeAt(at(c.ahead));
    case 'clearq': return p.clearUpcoming();
    case 'viz': return isDisplay() && setDispViz(c.mode);
    case 'queue': {
      const list = await resolveItems(c.items || []);
      if (!list.length || conn.token !== tok) return;
      return c.next ? p.playNext(list) : p.add(list, false);
    }
    case 'load': {
      const items = c.items || [];
      const res = await resolveAligned(items);
      const list = res.filter(Boolean);
      if (!list.length) return;
      // songs this server no longer has drop out: start at the one that was asked for, or the nearest after it
      const at = Math.min(Math.max(0, Number(c.index) || 0), items.length - 1);
      const start = Math.min(res.slice(0, at).filter(Boolean).length, list.length - 1);
      const exact = !!res[at];
      if (conn.token !== tok) return;
      setCtl(null);
      // starts right at the spot, and paused when it was paused there (nothing plays for a moment first)
      p.playList(list, start, { at: startAt(list[start], exact ? Number(c.pos) || 0 : 0), autoplay: c.playing !== false });
      for (let i = 0; i < 3 && p.repeat !== (c.repeat || 'off'); i++) p.cycleRepeat();
      return;
    }
  }
}
/** The answer of the server (heartbeat or long poll): the other devices and the commands for this one. */
function applyPresence(r) {
  const now = Date.now();
  const before = ctlDev();
  const sig = (d) => (d ? [d.playing, d.volume, d.shuffle, d.repeat, d._q.map((x) => x.id).join(',')].join('|') : '');
  const was = sig(before);
  const wasSong = before?._q[0]?.id;
  // commands always run (the server handed them out once), one after another: a load finishes before the next one
  // bound to the session they came with: after signing out nothing of the old account runs here
  const tok = conn.token;
  for (const c of r.commands || []) cmdChain = cmdChain.then(() => conn.token === tok && runCmd(c, tok)).catch(() => {});
  // a heartbeat answer that arrives after a newer long poll answer must not bring the old state back
  if (r.seq && r.seq <= presSeq) return;
  presSeq = r.seq || presSeq;
  presV = r.v || 0;
  remoteDevs = (r.devices || []).map((d) => {
    d.recv = now;
    d.lag = Math.max(0, (r.now || d.at) - d.at);
    d._q = d.track ? [remoteTrack(d.track), ...(Array.isArray(d.track.next) ? d.track.next : []).map(remoteTrack)].filter(Boolean) : [];
    // a report sent before the last volume change arrived there: the new level stays on screen
    if (volHold && volHold.dev === d.device) {
      // the device reports the new level: from now on its reports count again
      if (Math.abs((d.volume ?? 1) - volHold.v) <= 0.005 || now >= volHold.until) volHold = null;
      else d.volume = volHold.v;
    }
    return d;
  });
  // the device this app steered went away, or this one plays again: it is the active one again
  if (ctl && (!ctlDev() || localPlayer?.playing)) setCtl(null);
  if (ctlOff && !remoteDevs.some((d) => d.device === ctlOff && d.playing)) ctlOff = '';
  // nothing plays here but on another device: show and steer that one, like Spotify
  if (!ctl && localPlayer && !localPlayer.playing && !isDisplay()) {
    const d = remoteDevs.find((x) => x.playing && x._q.length && x.device !== ctlOff);
    if (d) setCtl(d.device);
  }
  const cur = ctlDev();
  if (cur && cur.device === before?.device) {
    if (cur._q[0]?.id !== wasSong || sig(cur) !== was) remoteEmit('change', 'state', 'time');
    else remoteEmit('time');
  }
  paintElsewhere();
  paintDevice();
  const listSig = remoteDevs.map((d) => [d.device, d.name, d.kind, d.playing, d._q[0]?.id, d.display, d.viz].join('|')).join(',') + '#' + ctl;
  if (listSig !== devListSig) {
    devListSig = listSig;
    const sheet = $('.devsheet');
    if (sheet) keepFocus(sheet, fillDevSheet);
  }
  const fr = $('#gpanel[data-mode="friends"] .gp-friends');
  if (fr) {
    // rebuilt only when something shows differently, so a row reached with Tab keeps its focus
    const html = accountDevicesHtml();
    if (fr.dataset.sig !== html) keepFocus(fr, () => ((fr.innerHTML = html), (fr.dataset.sig = html)));
  }
}
/** Redraws a list of device rows and puts the focus back on the same action, or on the first one left. */
function keepFocus(box, redraw) {
  const a = document.activeElement;
  const inside = a && box.contains(a);
  const key = inside && ['connect', 'bringhere', 'takeover', 'remcmd'].find((k) => a.closest(`[data-${k}]`));
  const val = key && a.closest(`[data-${key}]`).dataset[key];
  redraw();
  if (!inside) return;
  const back = key && box.querySelector(`[data-${key}="${CSS.escape(val)}"]`);
  (back || box.querySelector('[data-connect],[data-bringhere],[data-takeover],[data-remcmd],button'))?.focus();
}
async function presenceTick() {
  const p = localPlayer;
  if (!conn.token || offlineMode || !p) return;
  const tok = conn.token;
  const tr = p.current;
  const body = { device: DEV_ID, name: myDeviceName(), kind: myKind(), playing: !!p.playing, position: p.position || 0, duration: p.duration || tr?.duration || 0, volume: p.volume ?? 1, shuffle: !!p.shuffled, repeat: p.repeat || 'off', display: isDisplay(), viz: isDisplay() ? dispViz() : 'off' };
  if (tr) body.track = { ...packTrack(tr), next: p.queue.slice(p.index + 1, p.index + 31).map(packTrack) };
  try {
    const r = await post('/api/presence', body);
    // signed out or another account meanwhile: the answer belongs to the old session
    if (conn.token !== tok) return;
    applyPresence(r);
  } catch {
    remoteDevs = [];
    if (ctl) setCtl(null);
    paintElsewhere();
  }
  presenceWait();
}
/** Signed out or another account: nothing of the old one stays on screen or steers anything. */
function resetPresence() {
  remoteDevs = [];
  presSeq = 0;
  presV = 0;
  devListSig = '';
  ctlOff = '';
  elsewhereHidden = '';
  cmdChain = Promise.resolve();
  if (ctl) setCtl(null);
  paintElsewhere();
}
/** Long poll: the server answers as soon as another device changes or a command for this one waits. */
let presWaiting = false;
async function presenceWait() {
  if (presWaiting) return;
  presWaiting = true;
  try {
    while (conn.token && !offlineMode && localPlayer && (!document.hidden || localPlayer.playing || ctl)) {
      const tok = conn.token;
      try {
        const r = await api('POST', '/api/presence/wait', { device: DEV_ID, v: presV, n: remoteDevs.length }, { timeout: 35000 });
        if (conn.token !== tok) {
          resetPresence();
          continue;
        }
        applyPresence(r);
      } catch (e) {
        // an older server without the long poll: the heartbeat alone keeps the devices up to date
        if (e?.status === 404 || e?.status === 405) return;
        await new Promise((ok) => setTimeout(ok, 4000));
      }
    }
  } finally {
    presWaiting = false;
  }
}
document.addEventListener('visibilitychange', () => !document.hidden && presenceTick());
function presenceLoop() {
  const busy = localPlayer?.playing || remoteDevs.some((d) => d.playing) || $('.devsheet');
  if (!document.hidden || localPlayer?.playing || ctl) presenceTick();
  setTimeout(presenceLoop, busy ? 8000 : 20000);
}
setTimeout(presenceLoop, 2500);
/** The devices of the account in the device menu: tap one and the music moves there. */
function accountDevicesHtml(head = true) {
  const list = remoteDevs.filter((d) => d.device !== ctl);
  if (!list.length) return '<div class="ds-acc"></div>';
  return `<div class="ds-acc">${head ? `<h4>${t('devAccount')}</h4>` : ''}${list
    .map((d) => `<div class="ds-row acc" data-connect="${esc(d.device)}" role="button" tabindex="0" title="${esc(t('devMoveTo', { name: d.name }))}">${icon(KIND_ICON[d.kind] || 'devices')}<span><b>${esc(d.name)}</b><small>${d._q[0] ? `${d.playing ? `${icon('play')} ` : ''}${esc(d._q[0].title)} · ${esc(d._q[0].artist || '')}` : esc(t('devReady'))}</small>${dispVizHtml(d)}</span>
      ${d._q[0] ? `<button class="icon-btn" data-remcmd="${esc(d.device)}:${d.playing ? 'pause' : 'play'}" title="${t(d.playing ? 'pause' : 'play')}">${icon(d.playing ? 'pause' : 'play')}</button>
      <button class="btn small" data-takeover="${esc(d.device)}">${t('devPlayHere')}</button>` : ''}</div>`)
    .join('')}</div>`;
}
/** Phone: how far the floating bars (banner, mini player, tab bar) reach up from the bottom; the plain strip behind them follows it. */
function paintBand() {
  if (!matchMedia(PHONE_MQ).matches) return;
  let top = innerHeight;
  ['#elsewhere', '#mini', '.bottomnav'].forEach((sel) => {
    const e = document.querySelector(sel);
    if (!e) return;
    const r = e.getBoundingClientRect();
    if (r.height > 0 && r.top > innerHeight * 0.5) top = Math.min(top, r.top);
  });
  const h = Math.ceil(innerHeight - top + 8);
  if (h > 8) document.documentElement.style.setProperty('--band-h', h + 'px');
}
addEventListener('resize', () => requestAnimationFrame(paintBand));
/** A small bar "Playing on …" with "Play here" while another device plays and this app neither plays nor steers it
   (the person took the music back from it). */
function paintElsewhere() {
  const d = remoteDevs.find((x) => x.playing && x._q.length);
  let el = $('#elsewhere');
  const show = d && !ctl && !localPlayer?.playing && elsewhereHidden !== d.device + d._q[0].title;
  requestAnimationFrame(paintBand);
  if (!show) return el?.remove();
  if (!el) {
    el = document.createElement('div');
    el.id = 'elsewhere';
    document.body.appendChild(el);
  }
  el.classList.toggle('above-player', !!localPlayer?.current);
  el.innerHTML = `${icon(KIND_ICON[d.kind] || 'devices')}<span><small>${t('devPlayingOn', { name: esc(d.name) })}</small><b>${esc(d._q[0].title)} · ${esc(d._q[0].artist || '')}</b></span>
    <button class="btn small primary" data-takeover="${esc(d.device)}">${t('devPlayHere')}</button><button class="icon-btn" data-elsewhereoff="${esc(d.device + d._q[0].title)}" title="${t('close')}">${icon('close')}</button>`;
}
/** The music of another device plays on here from the same spot; that device stops. */
async function takeOver(id, again = true) {
  const d = remoteDevs.find((x) => x.device === id);
  if (!d?._q.length) return;
  const song = d._q[0].id;
  const found = await resolveAligned([d.track, ...(d.track.next || [])]);
  // the position belongs to the current song only: without it nothing is taken over
  const list = found[0] ? found.filter(Boolean) : [];
  // the other device moved on to another song meanwhile: take that one
  const now = remoteDevs.find((x) => x.device === id);
  if (now?._q[0] && now._q[0].id !== song) {
    // it moved on once more while looking up: rather nothing than pausing one song and starting another
    if (!again) return toast(t('devFailed', { name: d.name }), 'err');
    return takeOver(id, false);
  }
  if (!list.length) return toast(t('error'), 'err');
  const playing = d.playing;
  if (playing) {
    const r = await remoteCmd(id, 'pause');
    // both devices must not play at once: without the pause this device stays as it is
    if (!r?.ok) return toast(t('devFailed', { name: d.name }), 'err');
  }
  const pos = remotePos(now || d);
  d.playing = false;
  ctlOff = id;
  setCtl(null);
  localPlayer.playList(list, 0, { at: startAt(list[0], pos), autoplay: playing });
  for (let i = 0; i < 3 && localPlayer.repeat !== (d.repeat || 'off'); i++) localPlayer.cycleRepeat();
  paintElsewhere();
  $('.devsheet') && fillDevSheet();
  toast(t('devTookOver', { name: d.name }));
}
/** The music moves to another device of the account (from here, or from the device steered so far). */
async function moveTo(id) {
  const d = remoteDevs.find((x) => x.device === id);
  if (!d) return;
  const p = localPlayer;
  const src = ctlDev();
  let r = { ok: true };
  if (src && src.device !== id && src._q.length) {
    r = await sendLoad(id, src._q, 0, { pos: remotePos(src), playing: src.playing, repeat: src.repeat || 'off' });
    // the other device keeps playing when it does not take the pause: say so instead of claiming the move
    if (r?.ok && src.playing && !(await remoteCmd(src.device, 'pause'))?.ok) toast(t('devFailed', { name: src.name }), 'err');
  } else if (!src && p.current) {
    r = await sendLoad(id, p.queue.slice(Math.max(0, p.index - 15)), Math.min(15, p.index), { pos: p.position || 0, playing: p.playing || !p.dormant, repeat: p.repeat || 'off' });
    if (r?.ok) p.pause();
  }
  // the target is gone or refused the songs: the music keeps playing where it was
  if (!r?.ok) return toast(t('devFailed', { name: d.name }), 'err');
  ctlOff = '';
  setCtl(id);
  toast(t('devMoved', { name: d.name }));
}

// ---------- speaker display: an Echo Show, a TV or a tablet as a device of the account ----------
// Opened in the device's browser (on an Echo Show: Silk, with the address of the Streyn server), it shows the cover
// and the visualizer in big and waits to be picked under Devices on the phone or computer, like a Connect speaker.
// The phone or computer also picks what it shows: one of the app's visualizers, the room, or just the cover.
const ECHO_SHOW = /Silk\//.test(navigator.userAgent) && /\bAEO[A-Z0-9]{2,4}\b/.test(navigator.userAgent);
const DISP_URL = /[?&]display\b/.test(location.search) || /^#\/?display\b/.test(location.hash);
const DISP_MODES = ['off', 'ring', 'aura', 'horizon', 'room'];
// opened with ?display: switched on once (leaving it later stays off until the next such link)
if (DISP_URL && prefs.display !== true) {
  prefs.display = true;
  savePrefs();
}
/** Display mode: switched on in the settings, opened with ?display, or an Echo Show (until switched off there). */
function isDisplay() {
  return prefs.display ?? ECHO_SHOW;
}
const dispViz = () => (DISP_MODES.includes(prefs.dispViz) ? prefs.dispViz : 'horizon');
let dispArmed = false; // tapped once: the browser lets this page play sound from now on
let dispLock = null; // the screen wake lock taken with that tap
/** The screen of a display stays on (the browser drops the lock when the page is hidden: asked again when back). */
function dispWake() {
  navigator.wakeLock?.request('screen').then((l) => {
    if (dispArmed && !dispLock) {
      dispLock = l;
      l.addEventListener?.('release', () => { if (dispLock === l) dispLock = null; });
    } else l.release().catch(() => {});
  }).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && dispArmed && !dispLock) dispWake(); });
/** Display mode ends (switched off, left, signed out): screen may sleep again, full screen and the room close. */
function dispRelease() {
  if (!dispArmed && !dispLock) return;
  dispArmed = false;
  try { window.MusikAndroid?.keepAwake?.(false); } catch {}
  try { window.musikDesktop?.awake?.(false); } catch {}
  try { dispLock?.release(); } catch {}
  dispLock = null;
  if (chill) closeChill();
  if ($('#fs')?.classList.contains('open')) openFs(false);
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}
let dispSig = '';
let dispClockT = 0;
function dispVizHtml(d) {
  if (!d?.display) return '';
  const cur = DISP_MODES.includes(vizMode(d.viz)) ? vizMode(d.viz) : 'off';
  return `<span class="ds-viz" role="group" aria-label="${esc(t('dispShows'))}">${DISP_MODES.map((m) => `<button class="${cur === m ? 'on' : ''}" data-dispviz="${esc(d.device)}|${m}" aria-pressed="${cur === m}">${esc(m === 'off' ? t('dispCover') : t('viz_' + m))}</button>`).join('')}</span>`;
}
function setDispViz(mode) {
  mode = vizMode(mode);
  if (!DISP_MODES.includes(mode)) return;
  prefs.dispViz = mode;
  savePrefs();
  dispSig = '';
  dispSync();
  presenceTick?.().catch?.(() => {});
}
/** Standby screen while nothing plays, the big player (or the room) with the chosen visualizer while a song is there. */
function dispSync() {
  const on = !!conn.token && !!localPlayer && isDisplay();
  document.body.classList.toggle('display-mode', on);
  let el = $('#dispstand');
  if (!on) {
    clearInterval(dispClockT);
    dispClockT = 0;
    dispSig = '';
    dispRelease();
    return el?.remove();
  }
  const cur = localPlayer.current;
  const stand = !dispArmed || !cur;
  const sig = [stand, dispArmed, myDeviceName(), stand ? '' : dispViz(), cur?.id].join('|');
  if (sig === dispSig) return;
  dispSig = sig;
  if (!el) {
    el = document.createElement('div');
    el.id = 'dispstand';
    document.body.appendChild(el);
  }
  el.hidden = !stand;
  if (stand) {
    const name = esc(myDeviceName());
    el.innerHTML = `<div class="dsp-in"><img class="dsp-logo" src="logo.svg" alt="">${
      dispArmed
        ? `<b class="dsp-clock"></b><h2>${esc(t('dispReady'))}</h2><p>${t('dispPick', { name })}</p>`
        : `<button class="btn primary dsp-go" data-dispgo>${icon('play')}${esc(t('dispTap'))}</button><p>${t('dispTapHint', { name })}</p>`
    }<button class="btn small dsp-leave" data-displeave>${esc(t('dispLeave'))}</button></div>`;
    const tick = () => { const c = el.querySelector('.dsp-clock'); if (c) c.textContent = new Date().toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' }); };
    tick();
    clearInterval(dispClockT);
    dispClockT = setInterval(tick, 10000);
    if (chill) closeChill();
    return;
  }
  clearInterval(dispClockT);
  dispClockT = 0;
  const mode = dispViz();
  if (mode === 'room') {
    if (!chill) openChill();
    return;
  }
  if (chill) {
    closeChill();
    // closing the room let the screen sleep again: the display stays awake while it is in use
    try { window.MusikAndroid?.keepAwake?.(true); } catch {}
    try { window.musikDesktop?.awake?.(true); } catch {}
  }
  if (!$('#fs').classList.contains('open')) openFs(true, false, false);
  if ((prefs.viz || 'off') !== mode) setViz(mode);
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-dispgo]')) {
    dispArmed = true;
    // inside the tap: the browser allows sound and the visualizer's audio reading from now on
    try { localPlayer?.unlockAudio?.(); } catch {}
    try { localPlayer?.startViz?.(); } catch {}
    document.documentElement.requestFullscreen?.().catch(() => {});
    try { window.MusikAndroid?.keepAwake?.(true); } catch {}
    try { window.musikDesktop?.awake?.(true); } catch {}
    dispWake();
    dispSig = '';
    dispSync();
    presenceTick?.().catch?.(() => {});
    return;
  }
  if (e.target.closest('[data-displeave]')) {
    prefs.display = false;
    savePrefs();
    dispSync();
    presenceTick?.().catch?.(() => {});
    redrawDevices?.();
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id !== 'dispmode') return;
  prefs.display = e.target.checked;
  savePrefs();
  // a display shows and plays its own music: steering another device ends here
  if (prefs.display) setCtl(null);
  dispSig = '';
  dispSync();
  presenceTick?.().catch?.(() => {});
});
/** Back to this device: what the steered device plays continues here; with nothing there this app just lets go. */
function bringHere() {
  const d = ctlDev();
  if (!d) return;
  if (d._q.length) return takeOver(d.device);
  ctlOff = d.device;
  setCtl(null);
}
document.addEventListener('click', (e) => {
  const dv = e.target.closest('[data-dispviz]');
  if (dv) {
    const v = dv.dataset.dispviz;
    const id = v.slice(0, v.lastIndexOf('|'));
    const mode = v.slice(v.lastIndexOf('|') + 1);
    remoteCmd(id, 'viz', { mode });
    const d = remoteDevs.find((x) => x.device === id);
    if (d) d.viz = mode;
    $('.devsheet') && fillDevSheet();
    const fr = $('#gpanel[data-mode="friends"] .gp-friends');
    if (fr) fr.innerHTML = accountDevicesHtml();
    return;
  }
  const tk = e.target.closest('[data-takeover]');
  if (tk) return void takeOver(tk.dataset.takeover);
  const rc = e.target.closest('[data-remcmd]');
  if (rc) {
    const [id, cmd] = rc.dataset.remcmd.split(':');
    remoteCmd(id, cmd);
    const d = remoteDevs.find((x) => x.device === id);
    if (d) Object.assign(d, { position: remotePos(d), recv: Date.now(), lag: 0, playing: cmd === 'play' });
    $('.devsheet') && fillDevSheet();
    paintElsewhere();
    if (id === ctl) remoteEmit('state', 'time');
    return;
  }
  const cn = e.target.closest('[data-connect]');
  if (cn) return void moveTo(cn.dataset.connect);
  if (e.target.closest('[data-bringhere]')) return void bringHere();
  const off = e.target.closest('[data-elsewhereoff]');
  if (off) {
    elsewhereHidden = off.dataset.elsewhereoff;
    paintElsewhere();
  }
});
document.addEventListener(
  'keydown',
  (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-connect]')) {
      // not also play/pause on this device (the space key does that everywhere else)
      e.preventDefault();
      e.stopImmediatePropagation();
      moveTo(e.target.dataset.connect);
    }
  },
  true
);
async function devSheet() {
  if ($('.devsheet')) return;
  if (!window.MusikAndroid && outDevices === null) await loadOutputs(false);
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap devsheet-wrap';
  wrap.innerHTML = `<div class="modal devsheet" role="dialog"><i class="ds-grip"></i><div class="modal-head"><h2>${t('devConnect')}</h2><button class="icon-btn" data-x title="${t('close')}">${icon('close')}</button></div><div class="ds-body"></div></div>`;
  document.body.appendChild(wrap);
  const close = () => {
    wrap.classList.add('closing');
    setTimeout(() => wrap.remove(), 220);
  };
  wrap.addEventListener('mousedown', (e) => e.target === wrap && close());
  wrap.addEventListener('touchstart', (e) => e.target === wrap && close(), { passive: true });
  wrap.querySelector('[data-x]').onclick = close;
  wrap._close = close;
  fillDevSheet();
}
async function pickDevice(id) {
  const A = window.MusikAndroid;
  if (A?.setOutput) A.setOutput(Number(id) || 0);
  else await setSink(id);
  redrawDevices();
}
/** The browser output: kept only once every player really switched (a device that just went away refuses). */
async function setSink(id) {
  const sink = id === 'default' ? '' : id;
  try {
    await audioOut.set(sink);
    prefs.sink = sink;
    savePrefs();
  } catch {
    toast(t('error'), 'err');
  }
}
/** Settings → Taste & mix: opens the newest year that has enough plays, or says there is none. */
async function openNewestWrapped() {
  const years = await wrappedYears().catch(() => []);
  if (!years.length) return toast(t('wrNone'));
  location.hash = '#/wrapped/' + years[0];
}
// ---------- taking the algorithm along: one readable JSON file with everything the suggestions learn from ----------
// the server's parts in its order, then the songs this device played lately (kept only here)
const ALGO_PARTS = ['history', 'wrapped', 'likes', 'library', 'podcasts', 'settings', 'spotify', 'recent'];
/** How many entries a part of a file holds, for the choice list. */
function algoCount(f, p) {
  const n = (v) => (Array.isArray(v) ? v.length : 0);
  if (p === 'history' || p === 'wrapped') return n(f[p]?.plays);
  if (p === 'likes') return n(f.likes?.own) + n(f.likes?.catalog);
  if (p === 'library') return n(f.library?.playlists) + n(f.library?.imported) + n(f.library?.follows);
  if (p === 'podcasts') return n(f.podcasts?.shows);
  if (p === 'recent') return n(f.recent?.songs);
  if (p === 'spotify') return n(f.spotify?.artists) + n(f.spotify?.tracks);
  return f.settings?.data ? 1 : 0;
}
const algoLabel = (p, n) => t('algo_' + p) + (n == null || p === 'settings' ? '' : ` (${n.toLocaleString(getLang())})`);
/** Saves a text file: through the phone's own save dialog in the Android app, else as a download. */
function saveTextFile(name, text, mime = 'application/json') {
  const and = window.MusikAndroid;
  if (and?.saveFile) {
    // a save dialog still open answers "not saved" before the next one starts
    window.musikFileSaved?.(false);
    return new Promise((resolve) => {
      window.musikFileSaved = (ok) => {
        window.musikFileSaved = null;
        resolve(!!ok);
      };
      and.saveFile(name, mime, text);
    });
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return Promise.resolve(true);
}
/** The file as text: indented, but every play, like and song on one line, so it stays readable and small. */
function algoText(file) {
  const rows = [];
  const flat = (list) => (Array.isArray(list) ? list.map((x) => '\u0000' + (rows.push(JSON.stringify(x)) - 1)) : list);
  const f = structuredClone(file);
  for (const p of ['history', 'wrapped']) if (f[p]) f[p].plays = flat(f[p].plays);
  if (f.likes) ['own', 'catalog'].forEach((k) => (f.likes[k] = flat(f.likes[k])));
  if (f.library) {
    f.library.follows = flat(f.library.follows);
    for (const pl of [...(f.library.playlists || []), ...(f.library.imported || [])]) pl.songs = flat(pl.songs);
  }
  if (f.podcasts) ['shows', 'progress'].forEach((k) => (f.podcasts[k] = flat(f.podcasts[k])));
  if (f.recent) f.recent.songs = flat(f.recent.songs);
  if (f.spotify) ['artists', 'tracks'].forEach((k) => (f.spotify[k] = flat(f.spotify[k])));
  return JSON.stringify(f, null, 2).replace(/"\\u0000(\d+)"/g, (_, i) => rows[i]);
}
/** Settings → Taste & mix: pick what goes along, then save it as one file. */
async function exportAlgo() {
  const fields = ALGO_PARTS.map((p) => ({ name: p, type: 'checkbox', label: t('algo_' + p), value: true }));
  const pick = await dialog({ title: t('algoExportQ'), text: t('algoExportText'), fields, ok: t('algoExportBtn') });
  if (!pick) return;
  const parts = ALGO_PARTS.filter((p) => pick[p]);
  if (!parts.length) return toast(t('algoNone'), 'err');
  toast(t('algoWorking'));
  let file;
  try {
    const srv = parts.filter((p) => p !== 'recent');
    file = await api('GET', '/api/algo/export?parts=' + (srv.join(',') || 'none'), undefined, { timeout: 120000 });
  } catch (err) {
    return toast(errorText(err), 'err');
  }
  if (parts.includes('recent')) {
    file.recent = { about: 'Songs from other platforms this device played lately (shown under Recently played).', songs: extHistory() };
    file.parts = [...(file.parts || []), 'recent'];
    file.counts = { ...(file.counts || {}), recent: file.recent.songs.length };
  }
  // the head first, then the parts in their order, so the file reads from the top
  const ordered = {};
  for (const k of ['format', 'version', 'app', 'exported', 'account', 'parts', 'counts', ...ALGO_PARTS]) if (file[k] !== undefined) ordered[k] = file[k];
  file = ordered;
  const day = new Date().toISOString().slice(0, 10);
  const ok = await saveTextFile(`streyn-algo-${day}.json`, algoText(file));
  if (ok) toast(t(window.musikDesktop ? 'algoSavedDl' : 'algoSaved'));
}
/** Settings → Taste & mix: open a file made by the export, pick its parts and lay them over this account. */
function importAlgo() {
  if (spBusy) return;
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.json,application/json';
  inp.onchange = async () => {
    if (spBusy || !inp.files?.[0]) return;
    setSpBusy(true);
    try {
      await importAlgoFile(inp.files[0]);
    } finally {
      setSpBusy(false);
    }
  };
  inp.click();
}
async function importAlgoFile(f) {
  let file;
  try {
    file = JSON.parse(await f.text());
  } catch {
    file = null;
  }
  if (!file || file.format !== 'streyn-algo') return toast(t('algo_bad_file'), 'err');
  if ((file.version || 0) > 1) return toast(t('algo_newer_file'), 'err');
  const have = ALGO_PARTS.filter((p) => file[p] && algoCount(file, p) > 0);
  if (!have.length) return toast(t('algoEmpty'), 'err');
  const when = Date.parse(file.exported);
  const from = t('algoFrom', { name: file.account || '?', date: Number.isFinite(when) ? new Date(when).toLocaleDateString(getLang()) : '?' });
  const fields = have.map((p) => ({ name: p, type: 'checkbox', label: algoLabel(p, algoCount(file, p)), value: true }));
  const pick = await dialog({ title: t('algoImportQ'), text: `${from} ${t('algoImportText')}`, fields, ok: t('algoImportBtn') });
  if (!pick) return;
  const parts = have.filter((p) => pick[p]);
  if (!parts.length) return toast(t('algoNone'), 'err');
  toast(t('algoWorking'));
  let r = {};
  const srv = parts.filter((p) => p !== 'recent');
  if (srv.length) {
    try {
      // only the picked parts go to the server; long play lists in pieces, so no request gets too big
      const head = { format: file.format, version: file.version };
      const rest = srv.filter((p) => p !== 'history' && p !== 'wrapped');
      const add = (o) => {
        for (const [k, v] of Object.entries(o || {})) r[k] = typeof v === 'number' ? (r[k] || 0) + v : v;
      };
      if (rest.length) {
        const send = { ...head };
        for (const p of rest) send[p] = file[p];
        add(await algoSend(rest, send));
      }
      for (const p of srv.filter((x) => x === 'history' || x === 'wrapped')) {
        const plays = Array.isArray(file[p].plays) ? file[p].plays : [];
        for (let i = 0; i < plays.length; i += 5000) {
          toast(t('spStep_send', { i: Math.min(i + 5000, plays.length).toLocaleString(getLang()), n: plays.length.toLocaleString(getLang()) }), 'info');
          add(await algoSend([p], { ...head, [p]: { plays: plays.slice(i, i + 5000) } }));
        }
      }
    } catch (err) {
      // what came in before the failing piece stays and shows
      await algoRefresh(srv);
      render();
      return toast(errorText(err), 'err');
    }
  }
  let recent = 0;
  if (parts.includes('recent') && Array.isArray(file.recent?.songs)) {
    const mine = extHistory();
    const ids = new Set(mine.map((x) => x.id));
    const add = file.recent.songs.filter((x) => x && x.id && x.title && x.ext && !ids.has(x.id));
    recent = add.length;
    const all = [...mine, ...add].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 200);
    try {
      localStorage.setItem(histKey(), JSON.stringify(all));
    } catch {}
  }
  await algoRefresh(srv);
  const n = (r.plays || 0) + (r.wrappedPlays || 0);
  const lists = (r.playlists || 0) + (r.imported || 0);
  const any = n + (r.likes || 0) + lists + (r.follows || 0) + (r.podcasts || 0) + (r.spotify || 0) + recent > 0 || r.settings;
  let msg = any ? t('algoImported', { plays: n.toLocaleString(getLang()), likes: r.likes || 0, lists, recent }) : t('algoNothingNew');
  if (r.missing) msg += ' ' + t('algoMissing', { n: r.missing });
  toast(msg);
  render();
  renderSidebarPlaylists();
}
/** Everything built from the old state is made again after an import. */
async function algoRefresh(srv) {
  fyLoad = null;
  topLoad = null;
  dropWrappedYears();
  dropHome();
  if (srv.includes('settings')) await loadSettings().catch(() => {});
  if (srv.includes('library')) await loadFollows(true).catch(() => {});
  if (srv.includes('podcasts')) await loadPodSubs(true).catch(() => {});
  if (srv.includes('likes')) await loadExtLikes().catch(() => {});
}

// ---------- bringing over what Spotify learned: from the account or from its data download ----------
let spBusy = false;
function setSpBusy(on) {
  spBusy = on;
  document.querySelectorAll('[data-spacc],[data-spdl],[data-algoimp]').forEach((b) => {
    b.disabled = on;
    b.setAttribute('aria-busy', String(on));
  });
}
/** One piece of an import to the server; waits while another import on the server runs. */
async function algoSend(parts, body) {
  for (let n = 0; ; n++) {
    try {
      return await api('POST', '/api/algo/import?parts=' + parts.join(','), body, { timeout: 300000 });
    } catch (err) {
      if (err?.status !== 429 || n >= 60) throw err;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
function spStep(kind, i, n) {
  toast(n ? t('spStep_' + kind, { i: i.toLocaleString(getLang()), n: n.toLocaleString(getLang()) }) : t('spStep_' + kind), 'info');
}
/** Sends what was read, takes over the songs hidden there and says what came in. */
async function spFinish(r, { download } = {}) {
  const sum = await sendToServer(r, algoSend, { onStep: spStep });
  if (download) sum.plays = (sum.plays || 0) + ((await sendDownloadPlays(download, algoSend, { onStep: spStep })).plays || 0);
  let hidden = 0;
  let full = false;
  if (r.banned?.length) {
    // the exclusions made here stay first; the hidden songs fill what room is left
    const have = tasteList();
    const add = bannedToExclusions(r.banned, have, (b) => tasteKey({ title: b.title, artist: b.artist }));
    const room = Math.max(0, 500 - have.length);
    full = add.length > room;
    if (room && add.length) {
      try {
        await saveSettings({ tasteExclude: [...have, ...add.slice(0, room)] });
        hidden = Math.min(room, add.length);
      } catch (err) {
        toast(errorText(err), 'err');
      }
    }
  }
  await algoRefresh(['library', 'likes', 'settings']);
  if (hidden) tasteChanged();
  const n = (v) => (v || 0).toLocaleString(getLang());
  const any = (sum.plays || 0) + (sum.likes || 0) + (sum.follows || 0) + (sum.imported || 0) + (sum.spotify || 0) + hidden > 0;
  let msg = any ? t('spDone', { plays: n(sum.plays), likes: n(sum.likes), artists: n(sum.follows), lists: n(sum.imported), top: n(sum.spotify), hidden: n(hidden) }) : t('algoNothingNew');
  if (r.failed?.length) {
    const names = r.failed.map((p) => t('spPart_' + p)).join(', ');
    msg += ' ' + (r.scope ? t('spScopes', { parts: ` (${names})` }) : t('spSomeFailed', { parts: names }));
  }
  if (r.cut) msg += ' ' + t('spCut');
  if (download?.bad?.n) msg += ' ' + t('spBadFiles', { n: download.bad.n });
  if (full) msg += ' ' + t('spHiddenFull');
  toast(msg, r.failed?.length || download?.bad?.n ? 'info' : 'ok');
  render();
  renderSidebarPlaylists();
}
const spError = (err) => toast(err?.message === 'spotify_forbidden' ? t('spScopes', { parts: '' }) : err?.message === 'sp_no_unzip' ? t('sp_no_unzip') : err?.message === 'sp_bad_zip' ? t('sp_bad_zip') : errorText(err), 'err');
/** Settings → Taste & mix: Spotify's top lists, likes, followed artists, playlists and last plays from the account. */
async function importSpotifyAccount() {
  if (spBusy) return;
  if (!spotify.connected()) return toast(t('spNeedConnect'), 'err');
  const parts = ['top', 'likes', 'follows', 'playlists', 'recent'];
  const pick = await dialog({ title: t('spAccQ'), text: t('spAccText'), fields: parts.map((p) => ({ name: p, type: 'checkbox', label: t('spPart_' + p), value: true })), ok: t('algoImportBtn') });
  if (!pick) return;
  if (!parts.some((p) => pick[p])) return toast(t('algoNone'), 'err');
  setSpBusy(true);
  try {
    const have = await get('/api/imports').catch(() => []);
    const skipUrls = new Set((have || []).filter((im) => im.source === 'spotify' && im.url).map((im) => im.url));
    const r = await fromAccount(spotify, pick, { onStep: spStep, skipUrls, playlistOf: (id, url) => spotifyPlaylist(id, url) });
    await spFinish(r);
  } catch (err) {
    spError(err);
  } finally {
    setSpBusy(false);
  }
}
/** Settings → Taste & mix: the data download (ZIP or its JSON files) with every play since the account began. */
function importSpotifyDownload() {
  if (spBusy) return;
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.accept = '.zip,.json,application/zip,application/json';
  inp.onchange = async () => {
    const files = [...(inp.files || [])];
    if (!files.length) return;
    setSpBusy(true);
    try {
      toast(t('algoWorking'), 'info');
      const entries = await downloadFiles(files);
      if (!entries.length) return toast(t('spNoData'), 'err');
      // liked songs from the download go below the ones liked here
      let likedBefore = Date.now();
      for (const x of extLikes.values()) if (x.liked_at && x.liked_at < likedBefore) likedBefore = x.liked_at;
      const r = await fromDownload(entries, { onStep: spStep, likedBefore });
      const have = await get('/api/imports').catch(() => []);
      const names = new Set((have || []).filter((im) => im.source === 'spotify').map((im) => im.name));
      r.imported = r.imported.filter((p) => !names.has(p.name));
      const artistNames = new Set([...r.follows, ...r.artists].map((a) => a.name.toLowerCase()));
      const parts = [
        ['history', r.playCount],
        ['likes', r.likes.length],
        ['follows', artistNames.size],
        ['playlists', r.imported.length],
        ['hidden', r.banned.length]
      ].filter(([, n]) => n > 0);
      if (!parts.length) return toast(r.bad.n ? t('spBadFiles', { n: r.bad.n }) : t('spNoData'), 'err');
      const oldest = r.oldest ? new Date(r.oldest).toLocaleDateString(getLang()) : '';
      const pick = await dialog({
        title: t('spDlQ'),
        text: oldest ? t('spDlText', { date: oldest }) : t('spDlTextNoPlays'),
        fields: parts.map(([p, n]) => ({ name: p, type: 'checkbox', label: `${t('spDl_' + p)} (${n.toLocaleString(getLang())})`, value: true })),
        ok: t('algoImportBtn')
      });
      if (!pick) return;
      if (!parts.some(([p]) => pick[p])) return toast(t('algoNone'), 'err');
      if (!pick.likes) r.likes = [];
      if (!pick.follows) (r.follows = []), (r.artists = []);
      if (!pick.playlists) r.imported = [];
      if (!pick.hidden) r.banned = [];
      toast(t('algoWorking'), 'info');
      await spFinish(r, { download: pick.history ? r : null });
    } catch (err) {
      spError(err);
    } finally {
      setSpBusy(false);
    }
  };
  inp.click();
}
/** Settings → Taste & mix: deletes every play for good, also the ones Wrapped and the top songs keep. */
async function deleteHistory() {
  const ok = await dialog({ title: t('histDelQ'), text: t('histDelText'), ok: t('histDelBtn'), danger: true });
  if (!ok) return;
  try {
    await post('/api/taste/history/delete');
  } catch (err) {
    return toast(errorText(err), 'err');
  }
  try {
    localStorage.removeItem(histKey());
  } catch {}
  lastRemembered = null;
  fyLoad = null;
  topLoad = null;
  dropWrappedYears();
  dropHome();
  toast(t('histDelDone'));
  render();
}
/** Settings → Taste & mix: forget the listening history the suggestions learn from, after an extra question. */
async function resetTaste() {
  const ok = await dialog({ title: t('tasteResetQ'), text: t('tasteResetText'), ok: t('tasteResetBtn'), danger: true });
  if (!ok) return;
  try {
    await post('/api/taste/reset');
  } catch (err) {
    return toast(errorText(err), 'err');
  }
  // the streaming songs this device remembers belong to the history too
  try {
    localStorage.removeItem(histKey());
  } catch {}
  lastRemembered = null;
  fyLoad = null;
  topLoad = null;
  dropHome();
  toast(t('tasteResetDone'));
  // the page behind the settings and the sidebar (top songs) show the fresh state
  render();
  renderSidebarPlaylists();
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => loadOutputs(false).then(redrawDevices));
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-devout]')) return window.MusikAndroid?.openOutput?.();
  if (e.target.closest('[data-devbt]')) return window.MusikAndroid?.openBluetooth?.();
  if (e.target.closest('[data-tastereset]')) return resetTaste();
  if (e.target.closest('[data-histdel]')) return deleteHistory();
  if (e.target.closest('[data-algoexp]')) return exportAlgo();
  if (e.target.closest('[data-algoimp]')) return importAlgo();
  if (e.target.closest('[data-spacc]')) return importSpotifyAccount();
  if (e.target.closest('[data-spdl]')) return importSpotifyDownload();
  if (e.target.closest('[data-sphow]')) return openExt(SP_PRIVACY_URL);
  if (e.target.closest('[data-wropen]')) return openNewestWrapped();
  if (e.target.closest('[data-resetasks]')) { window.MusikAndroid?.resetAsks?.(); return toast(t('askAgainDone')); }
  if (e.target.closest('[data-devask]')) return loadOutputs(true).then(redrawDevices);
  if (e.target.closest('[data-devsheet]')) {
    e.stopPropagation();
    return devSheet();
  }
  const pk = e.target.closest('[data-pickdev]');
  if (pk) {
    if (ctl) bringHere();
    return pickDevice(pk.dataset.pickdev);
  }
  const s = e.target.closest('[data-sink]');
  if (s) {
    await setSink(s.dataset.sink);
    redrawDevices();
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'devpause') window.MusikAndroid?.setPlayPref?.('pauseOnDisconnect', e.target.checked);
  if (e.target.id === 'devresume') window.MusikAndroid?.setPlayPref?.('resumeOnConnect', e.target.checked);
  if (e.target.id === 'devkeepapps') window.MusikAndroid?.setPlayPref?.('keepWithApps', e.target.checked);
});
// ---------- Nothing Glyph: the lights on the back of Nothing phones (Android app only) ----------
const GLYPH_MODES = ['viz', 'progress', 'pulse', 'level', 'combo'];
const glyphOpts = () => ({ on: prefs.glyphOn ?? true, mode: GLYPH_MODES.includes(prefs.glyphMode) ? prefs.glyphMode : 'viz', bright: Number(prefs.glyphBright ?? 0.8), sens: Number(prefs.glyphSens ?? 1), flash: prefs.glyphFlash ?? true });
function glyphSync() {
  window.MusikAndroid?.setGlyph?.(JSON.stringify(glyphOpts()));
}
function glyphInfo() {
  try {
    return JSON.parse(window.MusikAndroid?.glyphInfo?.() || '{}');
  } catch {
    return {};
  }
}
/** Name of the phone and whether its lights answer, shown above the switches. */
function glyphStatus(g = glyphInfo(), gaveUp = false) {
  const st = !(prefs.glyphOn ?? true) ? 'off' : !g.ready ? (gaveUp ? 'none' : 'wait') : g.authorized ? 'ready' : 'locked';
  const hint = st === 'locked' ? t('glyphLockedHint') : st === 'none' ? t('glyphNoneHint') : st === 'ready' && g.matrix && !g.direct ? t('glyphFgHint') : '';
  // model, Android version and whether a toy is active: what it takes to tell why the lights stay dark
  const diag = [g.model, g.android ? 'Android API ' + g.android : '', g.toy ? 'Toy' : ''].filter(Boolean).join(' · ');
  return `<span class="glyph-st ${st}"><b>${esc(g.name || 'Nothing')}</b> · ${t('glyphSt_' + st)}</span>${hint ? `<span class="sr-hint">${hint}</span>` : ''}${diag ? `<span class="sr-hint glyph-diag">${esc(diag)}</span>` : ''}`;
}
/** Settings → Experimental: things that are new and still being tried out. Always there (Wrapped test); Glyph only on Nothing phones. */
function experimentalCard() {
  return setCard('experimental', 'flask', t('experimental'),
    glyphRows() +
    setRow(t('wrTest'), `<button class="btn" data-wrtest>${icon('sparkle')}${t('wrTestBtn')}</button>`, { hint: t('wrTestHint'), keys: 'wrapped test testen rückblick jahresrückblick experimentell experimental' }));
}
function glyphRows() {
  const g = glyphInfo();
  if (!g.supported) return '';
  // the phone keeps the Glyph settings (the same for every server address); the card shows what it uses
  const o = g.opts || {};
  prefs.glyphOn = !!o.on;
  prefs.glyphMode = GLYPH_MODES.includes(o.mode) ? o.mode : 'viz';
  prefs.glyphBright = Number(o.bright ?? 0.8);
  prefs.glyphSens = Number(o.sens ?? 1);
  prefs.glyphFlash = o.flash ?? true;
  if ((prefs.glyphOn ?? true) && !(g.ready && g.authorized)) setTimeout(glyphPoll, 800);
  return `<h4 class="set-subh">${icon('bolt')}${t('glyph')}</h4>` + (
    setRow(t('glyphOn'), psw('glyphOn', true), { hint: `${t('glyphOnHint')}<br><span id="glyphst">${glyphStatus(g)}</span>`, keys: 'nothing glyph licht lights led rückseite back phone' }) +
    `<div class="glyph-only" ${(prefs.glyphOn ?? true) ? '' : 'hidden'}>` +
    setRow(t('glyphMode'), pseg('glyphMode', GLYPH_MODES, 'viz', (m) => t('gmode_' + m)), { hint: t('glyphModeHint'), keys: 'nothing glyph visualizer fortschritt progress bass puls pulse pegel level vu', wide: true }) +
    setRow(t('glyphBright'), prng('glyphBright', 0.1, 1, 0.05, 0.8, pct), { keys: 'nothing glyph helligkeit brightness' }) +
    setRow(t('glyphSens'), prng('glyphSens', 0.3, 2.5, 0.05, 1, pct), { hint: t('glyphSensHint'), keys: 'nothing glyph empfindlichkeit sensitivity' }) +
    setRow(t('glyphFlash'), psw('glyphFlash', true), { hint: t('glyphFlashHint'), keys: 'nothing glyph blitz flash neuer song new' }) +
    setRow(t('glyphTest'), `<button class="btn" data-glyphtest>${icon('bolt')}${t('glyphTestBtn')}</button>`, { hint: t('glyphTestHint'), keys: 'nothing glyph test' }) +
    (g.matrix && window.MusikAndroid?.glyphToys ? setRow(t('glyphToy'), `<button class="btn" data-glyphtoys>${icon('sparkle')}${t('glyphToyBtn')}</button>`, { hint: t('glyphToyHint'), keys: 'nothing glyph toy aod always on bildschirm aus screen off matrix' }) : '') +
    `</div>`);
}
/** After switching on, the phone's Glyph service answers within a moment: show the new state then. */
function glyphUi() {
  const box = $('.glyph-only');
  if (box) box.hidden = !(prefs.glyphOn ?? true);
  const paint = () => {
    const el = $('#glyphst');
    if (el) el.innerHTML = glyphStatus();
  };
  paint();
  glyphPoll();
}
/** While the lights are on but the phone's Glyph service has not answered yet: look again each second for up to 15 s. */
let glyphPollT = 0;
function glyphPoll(tries = 15) {
  clearTimeout(glyphPollT);
  const el = $('#glyphst');
  if (!el || !(prefs.glyphOn ?? true)) return;
  const g = glyphInfo();
  // after 15 s without an answer: say so instead of "connecting" forever
  el.innerHTML = glyphStatus(g, tries <= 0);
  if ((g.ready && g.authorized) || tries <= 0) return;
  glyphPollT = setTimeout(() => glyphPoll(tries - 1), 1000);
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-glyphtoys]')) return window.MusikAndroid?.glyphToys?.();
  if (e.target.closest('[data-wrtest]')) return (location.hash = '#/wrapped/test');
  if (!e.target.closest('[data-glyphtest]')) return;
  window.MusikAndroid?.glyphTest?.();
  setTimeout(() => glyphPoll(3), 900);
});
/** A category: title, one line on what it holds (setd_<id> when there is one), then its rows. */
function setCard(id, ic, title, rows) {
  const d = t('setd_' + id);
  const desc = d && d !== 'setd_' + id ? `<p class="set-desc">${d}</p>` : '';
  return `<section class="set-card" id="set-${id}" data-k="${esc(title.toLowerCase())}"><header class="set-ch"><h3>${icon(ic)}<span>${title}</span></h3>${desc}</header>${rows}</section>`;
}
/** A titled block of rows inside a category; search hides it when none of its rows match. */
const setGroup = (title, rows) => `<div class="set-group"><h4 class="set-gh">${title}</h4>${rows}</div>`;
const sw = (id, on, label = '') => `<label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}${label ? ` aria-label="${esc(label)}"` : ''}><span></span></label>`;
// settings kept in prefs: a switch, a slider with its value, a row of choices
const pct = (v) => Math.round(Number(v) * 100) + ' %';
const pv = (k, d) => (prefs[k] ?? d);
const psw = (k, d) => `<label class="switch"><input type="checkbox" data-pref="${k}" ${pv(k, d) ? 'checked' : ''}><span></span></label>`;
const rngP = (v, min, max) => `${(((Number(v) - min) / (max - min)) * 100).toFixed(1)}%`;
const prng = (k, min, max, step, d, fmt = (v) => v) => `<div class="prng"><input type="range" data-pref="${k}" data-d="${d}" min="${min}" max="${max}" step="${step}" value="${pv(k, d)}" style="--p:${rngP(pv(k, d), min, max)};--pn:${parseFloat(rngP(pv(k, d), min, max)) / 100}"><b data-prefval="${k}">${fmt(pv(k, d))}</b><button type="button" class="prst" data-prefreset="${k}" title="${esc(t('setReset'))}" aria-label="${esc(t('setReset'))}" ${Number(pv(k, d)) === d ? 'hidden' : ''}>${icon('refresh')}</button></div>`;
/** Slider moved or reset: value label, fill and the reset button follow. */
function prngShow(inp) {
  const k = inp.dataset.pref;
  setP(inp, rngP(inp.value, Number(inp.min), Number(inp.max)));
  const b = $(`[data-prefval="${k}"]`);
  if (b) b.textContent = (PREF_FMT[k] || ((v) => v))(prefs[k]);
  const r = inp.parentElement.querySelector('[data-prefreset]');
  if (r) r.hidden = Number(inp.value) === Number(inp.dataset.d);
}
const PREF_FMT = { liveSpeed: (v) => +Number(v).toFixed(2) + '×', round: pct, glyphBright: pct, glyphSens: pct, wallOp: pct, wallBlur: (v) => (Number(v) ? v + ' px' : t('off')), crossfade: (v) => (Number(v) ? v + ' s' : t('off')), vizSpeed: (v) => Number(v).toFixed(1) + '×', vizSens: pct, vizBass: pct, vizMid: pct, vizHigh: pct };
const pseg = (k, opts, d, label) => `<div class="seg wrap">${opts.map((o) => `<button data-prefseg="${k}" data-v="${o}" class="${pv(k, d) === o ? 'on' : ''}">${label(o)}</button>`).join('')}</div>`;
/** What has to follow a changed setting. */
function prefChanged(k) {
  if (k.startsWith('viz') || k === 'miniViz') {
    applyVizTune();
    miniVizSync();
    const r = $('.rainbow-only');
    if (r) r.hidden = !['rainbow', 'flow'].includes(prefs.vizColor);
  }
  if (['crossfade', 'normalize', 'streamQ'].includes(k)) {
    player?.setOptions?.(playOptions());
    carAuth();
  }
  if (k === 'logos') applyLogos();
  if (k === 'snow') snowSync();
  if (k === 'chill') chillSync();
  if (k === 'greenExtras') {
    applyPrefs();
    gPureSync();
  }
  if (k === 'chillSync') chill?.room?.setBeatSync?.(prefs.chillSync || 'beat');
  if (k === 'chillScene') chill?.room?.setScene?.(prefs.chillScene || 'auto');
  if (k === 'discord' || k === 'discordTime' || k === 'discordCover' || k === 'discordLink') discordSync();
  if (k === 'discordBtn') applyDiscordBtn();
  if (k === 'wallOp' || k === 'wallBlur') applyWall();
  if (k === 'liveSpeed') liveMod?.setSpeed?.(prefs.liveSpeed);
  if (k === 'round') applyRound();
  if (k === 'pxSky') applySky();
  if (k === 'sidePanel') {
    // switched on again: it opens with what is playing, not closed as it was left
    if (prefs.sidePanel !== false && prefs.sPanel === 'off') prefs.sPanel = 'np';
    savePrefs();
    gSync();
  }
  if (k === 'mcFont') document.documentElement.dataset.mcfont = MC_FONTS.includes(prefs.mcFont) ? prefs.mcFont : 'regular';
  if (k === 'toastStyle') toast(t('toastPreview'), 'info');
  if (k.startsWith('glyph')) {
    glyphSync();
    if (k === 'glyphOn') glyphUi();
  }
}
const playOptions = () => ({ crossfade: Number(prefs.crossfade || 0), normalize: !!prefs.normalize, streamQ: prefs.streamQ || 'auto' });
document.addEventListener('input', (e) => {
  const k = e.target.dataset?.pref;
  if (!k || e.target.type !== 'range') return;
  prefs[k] = Number(e.target.value);
  prngShow(e.target);
  savePrefs();
  prefChanged(k);
});
document.addEventListener('click', (e) => {
  const r = e.target.closest('[data-prefreset]');
  const inp = r?.parentElement.querySelector('input[type="range"]');
  if (!inp) return;
  const k = r.dataset.prefreset;
  inp.value = inp.dataset.d;
  prefs[k] = Number(inp.dataset.d);
  prngShow(inp);
  savePrefs();
  prefChanged(k);
  inp.focus();
});
document.addEventListener('change', (e) => {
  const k = e.target.dataset?.pref;
  if (!k || e.target.type !== 'checkbox') return;
  prefs[k] = e.target.checked;
  savePrefs();
  prefChanged(k);
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-prefseg]');
  if (!b) return;
  const k = b.dataset.prefseg;
  prefs[k] = b.dataset.v;
  savePrefs();
  b.parentElement.querySelectorAll('button').forEach((x) => {
    x.classList.toggle('on', x === b);
    if (x.hasAttribute('aria-pressed')) x.setAttribute('aria-pressed', String(x === b));
  });
  prefChanged(k);
});
function wallPicker() {
  const cur = prefs.wall || '';
  let own = '';
  try {
    own = localStorage.getItem(WALL_KEY) || '';
  } catch {}
  const tile = (id, label, style, inner = '') =>
    `<button type="button" class="wall-t ${cur === id ? 'on' : ''}" data-wall="${id}" title="${esc(label)}"><i style="${esc(style)}">${inner}</i><span>${esc(label)}</span></button>`;
  return `<div class="wall-grid">${tile('', t('wallNone'), '', icon('close'))}${tile('custom', t('wallOwn'), own ? `background:center/cover no-repeat url("${own}")` : '', own ? `<em class="wall-edit" data-wallpick title="${t('wallPick')}">${icon('upload')}</em>` : icon('upload'))}${WALLS.map((w) => tile(w.id, w[getLang()] || w.en, `background:${w.css.replace(/min\(46vmin, 420px\)|70vmin/g, '62%').replace(/-12vmin|-14vmin/g, '-14%')}`)).join('')}</div>`;
}
/** Picture or animated (Standard and Liquid Glass only). */
const wallKind = () => `<div class="seg">${['still', 'live'].map((k) => `<button type="button" data-wallkind="${k}" class="${(liveNow() ? 'live' : 'still') === k ? 'on' : ''}">${t('wallKind_' + k)}</button>`).join('')}</div>`;
function livePicker() {
  const cur = liveNow();
  const name = (w) => esc(w[getLang()] || w.en);
  const dots = () => `<em class="tide-cols">${TIDE_COLS.map((c, i) => `<b data-tidecol="${i}" class="${tideNow() === i ? 'on' : ''}" style="--c:${c.dot}" title="${name(c)}"></b>`).join('')}</em>`;
  const tile = (w) =>
    `<button type="button" class="wall-t ${cur === w.id ? 'on' : ''}" data-wall-live="${w.id}" title="${name(w)}"><i data-live-thumb="${w.id}" style="${esc('background:' + w.fb)}">${w.id === 'tide' ? dots() : ''}</i><span>${name(w)}</span></button>`;
  return `<div class="wall-grid live-grid">${LIVE.map(tile).join('')}</div>`;
}
/** The pickers' tiles get real still frames of the scenes, in the current colours, once live.js is here. */
function liveThumbs() {
  if (!liveNow() || !document.querySelector('.wall-anim:not([hidden]) [data-live-thumb]')) return;
  import('./live.js').then((m) => {
    liveMod = m;
    m.setTide(tideNow());
    m.previews();
  });
}
function wallRefresh() {
  const live = !!liveNow();
  document.querySelectorAll('.wall-grid:not(.live-grid)').forEach((g) => (g.outerHTML = wallPicker()));
  document.querySelectorAll('.live-grid').forEach((g) => (g.outerHTML = livePicker()));
  document.querySelectorAll('[data-wallkind]').forEach((b) => b.classList.toggle('on', (b.dataset.wallkind === 'live') === live));
  document.querySelectorAll('.wall-kind').forEach((x) => (x.hidden = !LIVE_THEMES.includes(curTheme())));
  document.querySelectorAll('.wall-still').forEach((x) => (x.hidden = live));
  document.querySelectorAll('.wall-anim').forEach((x) => (x.hidden = !live));
  document.querySelectorAll('.wall-only').forEach((x) => (x.hidden = !prefs.wall && !live));
  document.querySelectorAll('.wall-blur').forEach((x) => (x.hidden = live && !liveFail.has(liveNow())));
  liveThumbs();
}
/** A picture of one's own: made smaller (at most 2560 px) and kept on this device. */
function wallChoose() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.onchange = () => {
    const f = inp.files?.[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let max = 2560, q = 0.86, data = '';
      for (let k = 0; k < 4; k++) {
        const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * sc));
        c.height = Math.max(1, Math.round(img.naturalHeight * sc));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        data = c.toDataURL('image/jpeg', q);
        if (data.length < 2_400_000) break;
        max = Math.round(max * 0.75);
        q -= 0.06;
      }
      try {
        localStorage.setItem(WALL_KEY, data);
      } catch {
        return toast(t('wallTooBig'));
      }
      prefs.wall = 'custom';
      savePrefs();
      applyWall();
      wallRefresh();
    };
    img.onerror = () => (URL.revokeObjectURL(url), toast(t('badImage'), 'err'));
    img.src = url;
  };
  inp.click();
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-wallpick]')) {
    e.stopPropagation();
    return wallChoose();
  }
  const k = e.target.closest('[data-wallkind]');
  if (k) {
    const on = k.dataset.wallkind === 'live';
    if (on === !!liveNow()) return;
    if (on) prefs.wallLive = LIVE.some((x) => x.id === prefs.wallLiveLast) ? prefs.wallLiveLast : LIVE[0].id;
    else (prefs.wallLiveLast = prefs.wallLive), (prefs.wallLive = '');
    savePrefs();
    applyWall();
    return wallRefresh();
  }
  const tc = e.target.closest('[data-tidecol]');
  if (tc) {
    // a colour of Tide: picks Tide too
    prefs.tideCol = Number(tc.dataset.tidecol);
    document.querySelectorAll('[data-tidecol]').forEach((x) => x.classList.toggle('on', x === tc));
    liveMod?.setTide?.(prefs.tideCol);
    liveThumbs();
  }
  const lv = e.target.closest('[data-wall-live]');
  if (lv) {
    prefs.wallLive = prefs.wallLiveLast = lv.dataset.wallLive;
    liveFail.delete(prefs.wallLive); // a fresh try
    savePrefs();
    applyWall();
    // only the mark moves: the tiles keep their pictures
    document.querySelectorAll('[data-wall-live]').forEach((x) => x.classList.toggle('on', x.dataset.wallLive === prefs.wallLive));
    document.querySelectorAll('.wall-blur').forEach((x) => (x.hidden = !liveFail.has(prefs.wallLive)));
    return;
  }
  const b = e.target.closest('[data-wall]');
  if (!b) return;
  const id = b.dataset.wall;
  if (id === 'custom' && !wallBg('custom')) return wallChoose();
  prefs.wall = id;
  savePrefs();
  applyWall();
  wallRefresh();
});
async function renderSettings() {
  const s = $('#settings-body');
  const user = conn.user || {};
  let lib = null, info = null;
  try {
    [lib, info] = await Promise.all([get('/api/library'), api('GET', '/api/info', undefined, { token: null, timeout: 6000 }).catch(() => null)]);
  } catch {}
  const accents = ['cover', 'blue', 'green', 'purple', 'orange', 'pink', 'red', 'teal'];
  const cards = [
    setCard('look', 'palette', t('look'),
      setRow(t('theme'), themePicker(), { hint: t('themeRowHint'), keys: 'theme design liquid glass glas pixel retro aussehen look', wide: true }) +
      `<div class="std-only" ${roundTheme() ? '' : 'hidden'}>${setRow(t('round'), prng('round', 0, 2, 0.05, 1, pct), { hint: t('roundHint'), keys: 'rundung runde ecken eckig abrunden round rounded corners radius sharp' })}</div>` +
      `<div class="mc-only" ${curTheme() === 'mc' ? '' : 'hidden'}>${setRow(t('mcFont'), pseg('mcFont', MC_FONTS, 'regular', (v) => t('mcFont_' + v)), { hint: t('mcFontHint'), keys: 'pixel minecraft schrift font bold fett 10 ten schriftart retro' })}${setRow(t('pxSky'), psw('pxSky', true), { hint: t('pxSkyHint'), keys: 'pixel himmel sky landschaft landscape sterne stars wolken clouds tageszeit startseite home' })}</div>` +
      `<div class="pnl-only desktop-only" ${curTheme() === 'green' ? 'hidden' : ''}>${setRow(t('sidePanel'), psw('sidePanel', true), { hint: t('sidePanelHint'), keys: 'seitenleiste rechts sidebar side panel right now playing läuft gerade warteschlange queue geräte devices songtext lyrics' })}</div>` +
      `<div class="green-only" ${curTheme() === 'green' ? '' : 'hidden'}>${setRow(t('greenExtras'), psw('greenExtras', false), { hint: t('greenExtrasHint'), keys: 'green spotify extras original pur pure discord visualizer raum chill hintergrund wallpaper logos schnee snow' })}${setRow('Spicetify', `<button class="btn sub-open" data-setsub="spice" aria-label="Spicetify"><b>${prefs.spice?.on ? esc((prefs.spice.key || '').split('/').pop()) : t('off')}</b>${icon('back', 'fwd')}</button>`, { hint: t('spiceRowHint'), keys: 'spicetify spicetify themes marketplace farben colors color.ini scheme schema css theme', cls: 'sub-row' })}</div>` +
      setGroup(t('sg_colors'),
        setRow(t('mode'), `<div class="seg">${['dark', 'light'].map((m) => `<button data-mode-pick="${m}" class="${(prefs.mode === 'light' ? 'light' : 'dark') === m ? 'on' : ''}">${icon(m === 'light' ? 'sun' : 'moon')}${t('mode_' + m)}</button>`).join('')}</div>`, { hint: t('modeHint'), keys: 'hell dunkel light dark mode darkmode lightmode' }) +
        setRow(t('oled'), sw('oledsw', !!prefs.oled, t('oled')), { hint: t('oledHint'), keys: 'oled amoled schwarz black pure dark dunkel akku battery', cls: 'oledrow' }) +
        setRow(t('accent'), accentPicker(accents), { hint: t('accentHint'), keys: 'farbe color theme cover akzent accent hex eigene custom farbwähler picker green grün', wide: true }) +
        setRow(t('accent2'), accentPicker(ACCENT2, 2), { hint: t('accent2Hint'), keys: 'zweite second akzent accent farbe color herz heart like gefällt liked haken tick hex eigene custom', wide: true }) +
        setRow(t('dynColor'), sw('dyncolor', prefs.dynamic, t('dynColor')), { hint: t('dynColorHint'), keys: 'dynamisch dynamic cover farbe color hintergrund background automatisch auto' })) +
      setGroup(t('sg_bg'),
        `<div class="wall-kind" ${LIVE_THEMES.includes(curTheme()) ? '' : 'hidden'}>${setRow(t('wallKind'), wallKind(), { hint: t('wallKindHint'), keys: 'hintergrund background animiert animated bewegt live bewegung motion wallpaper' })}</div>` +
        `<div class="wall-still" ${liveNow() ? 'hidden' : ''}>${setRow(t('wall'), wallPicker(), { hint: t('wallHint'), keys: 'hintergrund background wallpaper bild picture eigenes custom blur unschärfe deckkraft opacity streyn logo', wide: true, cls: 'gx' })}</div>` +
        `<div class="wall-anim" ${liveNow() ? '' : 'hidden'}>${setRow(t('wallLive'), livePicker(), { hint: t('wallLiveHint'), keys: 'hintergrund background animiert animated live bewegt tide gezeiten dunes dünen ridge bergkamm ribbons bänder sunrise morgenrot contour höhenlinien stratus wolkenmeer current strömung glimmer hush stille farbe color', wide: true })}${setRow(t('liveSpeed'), prng('liveSpeed', 0.25, 2, 0.05, 1, PREF_FMT.liveSpeed), { keys: 'hintergrund background animiert animated tempo speed geschwindigkeit langsam schnell' })}</div>` +
        `<div class="wall-only gx" ${prefs.wall || liveNow() ? '' : 'hidden'}>${setRow(t('wallOp'), prng('wallOp', 0.1, 1, 0.05, 0.7, pct), { keys: 'hintergrund background deckkraft opacity transparenz' })}<div class="wall-blur" ${liveNow() && !liveFail.has(liveNow()) ? 'hidden' : ''}>${setRow(t('wallBlur'), prng('wallBlur', 0, 40, 1, 0, PREF_FMT.wallBlur), { keys: 'hintergrund background blur unschärfe weich' })}</div></div>` +
        setRow(t('snow'), psw('snow', false), { hint: t('snowHint'), cls: 'gx', keys: 'snow schnee winter weihnachten christmas flocken snowflakes xmas effekt effect' }))),
    setCard('playback', 'play', t('playback'),
      setRow(t('autoplayShort'), sw('autoplay', prefs.autoplay, t('autoplayShort')), { hint: t('autoplay'), keys: 'autoplay radio' }) +
      setRow(t('crossfade'), prng('crossfade', 0, 12, 1, 0, (v) => (Number(v) ? v + ' s' : t('off'))), { hint: t('crossfadeHint'), keys: 'crossfade überblendung übergang fade gapless' }) +
      setRow(t('normalize'), psw('normalize', false), { hint: t('normalizeHint'), keys: 'lautstärke normalisieren normalize volume loudness gleiche' }) +
      setRow(t('streamQ'), pseg('streamQ', ['auto', 'low', 'normal', 'high', 'veryhigh'], 'auto', (v) => t('q_' + v)), { hint: t('streamQHint'), keys: 'qualität quality streaming bitrate', wide: true }) +
      setGroup(t('sg_chill'),
        setRow(t('chill'), psw('chill', true), { hint: t('chillHint'), cls: 'gx', keys: 'chillscreen raum room zimmer vollbild fullscreen kamera camera plattenspieler' }) +
        setRow(t('chillBeat'), pseg('chillSync', ['off', 'beat', 'bar'], 'beat', (o) => t('chillSync_' + o)), { hint: t('chillBeatHint'), cls: 'gx', keys: 'chillscreen beat takt bar übergänge transitions rhythmus' }) +
        setRow(t('chillScene'), pseg('chillScene', CHILL_SCENES, 'auto', (o) => t('scene_' + o)), { hint: t('chillSceneHint'), cls: 'gx', wide: true, keys: 'chillscreen licht light szene scene kamin fire schnee snow regen rain goldene stunde golden hour blaue stunde blue hour' }))),
    setCard('sound', 'eq', t('equalizer'), setRow('', eqHtml(), { wide: true, keys: 'equalizer eq bass treble klang sound preset' })),
    setCard('viz', 'viz', t('viz'),
      setRow(t('viz'), `<select class="select" id="vizmode">${VIZ_MODES.map((m) => `<option value="${m}" ${(prefs.viz || 'off') === m ? 'selected' : ''}>${t('viz_' + m)}</option>`).join('')}</select>`, { hint: t('vizHint'), cls: 'gx', keys: 'visualizer ring kreis aura horizon horizont bars balken wave welle' }) +
      setRow(t('miniViz'), pseg('miniViz', MINI_MODES, 'off', (v) => t('mviz_' + v)), { hint: t('miniVizHint'), cls: 'gx', keys: 'mini player visualizer klein puls pulse schein shine funken sparks ringe ripples polarlicht aurora balken bars welle wave leuchten glow', wide: true }) +
      setRow(t('vizColor'), pseg('vizColor', ['accent', 'flow', 'rainbow'], 'accent', (v) => t('vcol_' + v)), { cls: 'gx', keys: 'farbe color regenbogen rainbow akzent' }) +
      `<div class="rainbow-only gx" ${['rainbow', 'flow'].includes(prefs.vizColor) ? '' : 'hidden'}>${setRow(t('vizSpeed'), prng('vizSpeed', 0.2, 3, 0.1, 1, (v) => Number(v).toFixed(1) + '×'), { cls: 'gx', keys: 'regenbogen rainbow speed tempo' })}</div>` +
      setRow(t('vizDelay'), prng('vizDelay', 0, 500, 10, 0, (v) => (Number(v) ? v + ' ms' : t('q_auto'))), { hint: t('vizDelayHint'), cls: 'gx', keys: 'verzögerung delay sync synchron bluetooth latenz latency' }) +
      setGroup(t('sg_tune'),
        setRow(t('vizSens'), prng('vizSens', 0.3, 2.5, 0.05, 1, pct), { hint: t('vizSensHint'), cls: 'gx', keys: 'empfindlichkeit sensitivity' }) +
        setRow(t('vizBass'), prng('vizBass', 0, 2, 0.05, 1, pct), { cls: 'gx', keys: 'bass tiefen lows' }) +
        setRow(t('vizMid'), prng('vizMid', 0, 2, 0.05, 1, pct), { cls: 'gx', keys: 'mitten mids' }) +
        setRow(t('vizHigh'), prng('vizHigh', 0, 2, 0.05, 1, pct), { cls: 'gx', keys: 'höhen highs treble' }))),
    setCard('devices', 'bluetooth', t('devices'), devicesHtml()),
    setCard('general', 'gear', t('set_general'),
      setRow(t('language'), `<div class="seg">${['de', 'en'].map((l) => `<button data-lang="${l}" class="${getLang() === l ? 'on' : ''}">${l === 'de' ? 'Deutsch' : 'English'}</button>`).join('')}</div>`, { keys: 'deutsch english sprache language' }) +
      setRow(t('searchIn'), `<div class="seg">${SMODES.map((m) => `<button data-smode="${m}" class="${searchMode() === m ? 'on' : ''}">${t('smode_' + m)}</button>`).join('')}</div>`, { hint: t('searchInHint'), keys: 'search suche spotify youtube everything' }) +
      setRow(t('columns'), `<div class="colpick">${COLS.map((k) => `<button data-col="${k}" class="chip ${cols().has(k) ? 'on' : ''}">${t('col_' + k)}</button>`).join('')}</div>`, { hint: t('columnsHint'), keys: 'spalten columns artist album länge duration quelle source jahr genre', wide: true }) +
      setRow(t('logosShow'), psw('logos', true), { hint: t('logosShowHint'), cls: 'gx', keys: 'logo logos plattform platform spotify youtube quelle source' }) +
      setRow(t('toastStyle'), toastPicker(), { hint: t('toastStyleHint'), wide: true, cls: 'gx', keys: 'meldung meldungen nachricht benachrichtigung toast notification message popup animation preset stil style fehler error podcast leiste strip notiz note kante edge vorschau preview' }) +
      setRow(t('wzRunAgain'), `<a class="btn" href="#/welcome?again=1" data-closesettings>${icon('refresh')}${t('wzRunAgainBtn')}</a>`, { hint: t('wzRunAgainRow'), keys: 'einrichtung setup tour assistent wizard erster start first start onboarding neu again wiederholen' }) +
      (typeof window.musikDesktop?.gpu === 'boolean' ? setRow(t('hwAccel'), sw('hwaccel', window.musikDesktop.gpu, t('hwAccel')), { hint: t('hwAccelHint'), keys: 'hardware acceleration beschleunigung hardwarebeschleunigung gpu grafik grafikkarte ruckeln stottern lag langsam slow stutter linux' }) : '')),
    setCard('discord', 'radio', 'Discord',
      setRow(t('discordBtnShow'), psw('discordBtn', true), { hint: t('discordBtnShowHint'), cls: 'gx', keys: 'discord knopf button oben top leiste bar server community einladung invite ausblenden hide' }) +
      (discordReady() ? setRow(t('discordShow'), psw('discord', false), { hint: t('discordHint'), keys: 'discord rich presence status aktivität activity spielt hört listening' }) +
        setRow(t('discordCover'), psw('discordCover', true), { hint: t('discordCoverHint'), keys: 'discord status cover bild album picture' }) +
        setRow(t('discordTime'), psw('discordTime', true), { hint: t('discordTimeHint'), keys: 'discord status zeit fortschritt restzeit time progress elapsed' }) +
        setRow(t('discordLink'), psw('discordLink', true), { hint: t('discordLinkHint'), keys: 'discord status knopf button download link herunterladen' }) : '')) +
    setCard('taste', 'mix', t('taste'),
      setRow(t('streynMixes'), asw('streynMixes', true), { hint: t('streynMixesHint'), keys: 'streyn mix mixes daily genre künstler artist cover generieren generate monat month monatlich monthly' }) +
      setRow(t('wrappedSet'), `<button class="btn" data-wropen>${t('wrOpen')}</button>` + asw('wrapped', true), { hint: t('wrappedSetHint'), keys: 'wrapped rückblick jahresrückblick year review story teilen share' }) +
      setRow(t('topSongsSet'), asw('topSongs', true), { hint: t('topSongsSetHint'), keys: 'top songs jahr year wrapped rückblick playlist generieren generate' }) +
      setRow(t('tasteExcludedList'), `<button class="btn sub-open" data-setsub="taste" aria-label="${esc(t('tasteExcludedList'))}"><b data-tastecount>${tasteCount()}</b>${icon('back', 'fwd')}</button>`, { hint: t('tasteExcludedHint'), keys: 'geschmack taste ausschließen exclude profil profile ausgeschlossen excluded songs playlists', cls: 'sub-row' }) +
      setRow(t('tasteReset'), `<button class="btn danger" data-tastereset>${t('tasteResetBtn')}</button>`, { hint: t('tasteResetHint'), keys: 'algorithmus algorithm algo zurücksetzen reset neu anfangen start over verlauf history geschmack taste' }) +
      setRow(t('histDel'), `<button class="btn danger" data-histdel>${t('histDelBtn')}</button>`, { hint: t('histDelHint'), keys: 'hörverlauf listening history löschen delete datenschutz privacy wrapped' }) +
      setGroup(t('algoMove'),
        setRow(t('algoExport'), `<button class="btn" data-algoexp>${icon('upload')}${t('algoExportBtn')}</button>`, { hint: t('algoExportHint'), keys: 'algorithmus algorithm algo exportieren export sichern backup datei file json wrapped verlauf history bibliothek library' }) +
        setRow(t('algoImport'), `<button class="btn" data-algoimp>${icon('download')}${t('algoImportBtn')}</button>`, { hint: t('algoImportHint'), keys: 'algorithmus algorithm algo importieren import wiederherstellen restore datei file json wrapped verlauf history bibliothek library umziehen move' })) +
      setGroup(t('spGroup'),
        setRow(t('spAcc'), `<button class="btn" data-spacc>${icon('download')}${t('algoImportBtn')}</button>`, { hint: t('spAccHint'), keys: 'spotify algorithmus algorithm import top künstler artists songs lieblingssongs liked konto account geschmack taste' }) +
        setRow(t('spDl'), `<button class="btn ghost" data-sphow>${t('spDlHow')}</button><button class="btn" data-spdl>${icon('download')}${t('spDlBtn')}</button>`, { hint: t('spDlHint'), keys: 'spotify datenexport data download zip hörverlauf streaming history extended komplett complete algorithmus algorithm' }))) +
    (offline.ok() ? setCard('offline', 'download', t('offTitle'), `<span class="muted small">…</span>`) : '') +
    setCard('sources', 'link', t('sources'),
      setRow(t('sourcesOn'), `<a class="btn" href="#/sources" data-closesettings>${t('manageSources')}</a>`, { hint: SOURCES.filter((x) => enabled(x)).map((x) => t('src_' + x)).join(', '), keys: 'youtube spotify soundcloud deezer quellen' }) +
      setRow(t('importAdd'), `<a class="btn" href="#/add" data-closesettings>${icon('download')}${t('importAdd')}</a>`, { hint: t('importHint'), keys: 'import playlist csv m3u' })),
    setCard('library', 'library', t('library'),
      setRow(t('libraryNow'), user.admin ? `<button class="btn" data-scan>${icon('refresh')}${t('scan')}</button>` : '', { hint: (lib ? t('stats', { tracks: lib.tracks, artists: lib.artists, albums: lib.albums }) : '') + '<span id="scaninfo"></span>', keys: 'scan einlesen' }) +
      setRow(t('upload'), `<button class="btn" data-upload>${icon('upload')}${t('upload')}</button>`, { hint: `${t('uploadHint')} <span id="upload-progress"></span>`, keys: 'hochladen dateien files' }) +
      setRow(t('dlRecent'), asw('dlRecent', true), { hint: t('dlRecentHint'), keys: 'herunterladen download playlist zuletzt hinzugefügt recently added bibliothek library server speichern store' }) +
      (user.admin && lib ? setRow(t('folders'), '', { hint: lib.dirs.map(esc).join(', '), keys: 'ordner folder' }) : '')),
    setCard('account', 'user', t('account'),
      setRow(esc(user.name || ''), `<button class="btn" data-logout>${t('logout')}</button>`, { hint: user.admin ? t('admin') : t('account'), keys: 'name abmelden logout' }) +
      setRow(t('editProfile'), `<button class="btn" data-editprofile>${t('change')}</button>`, { hint: t('profileNameHint'), keys: 'profil profile name bild picture avatar' }) +
      setRow(t('changePassword'), `<button class="btn" data-chpw>${t('change')}</button>`, { keys: 'passwort password' }) +
      setRow(t('server'), sameOrigin && !window.musikDesktop && !window.MusikAndroid ? '' : `<button class="btn" data-chserver>${t('changeServer')}</button>`, { hint: info?.local ? t('onDevice') : esc(conn.server), keys: 'adresse address lokal local gerät device' })),
    // the server on this device: no address for on the go, no public links, no other accounts
    info?.local ? '' : setCard('remote', 'radio', t('onTheGo'),
      (conn.user?.admin
        ? setRow(t('remoteAddr'), `<div class="remoteedit"><input id="remoteurl" class="textin" value="${esc(info?.remote || '')}" placeholder="http://100.x.x.x:8484" autocomplete="off" spellcheck="false" inputmode="url"><button class="btn primary" data-saveremote>${t('save')}</button>${info?.remote ? `<button class="btn" data-copyremote="${esc(info.remote)}">${t('copy')}</button>` : ''}</div>`, { hint: `${info?.remote ? t('remoteOn') : t('remoteOff')} <a href="${GUIDE}" target="_blank" rel="noopener">${t('guide')}</a>`, keys: 'tailscale unterwegs remote', wide: true })
        : info?.remote
          ? setRow(t('remoteAddr'), `<button class="btn" data-copyremote="${esc(info.remote)}">${t('copy')}</button>`, { hint: `<code class="addr">${esc(info.remote)}</code><br>${t('remoteOn')}`, keys: 'tailscale unterwegs remote' })
          : setRow(t('remoteAddr'), `<a class="btn" href="${GUIDE}" target="_blank" rel="noopener">${t('guide')}</a>`, { hint: t('remoteOff'), keys: 'tailscale unterwegs remote' })) +
      netDeviceRow(setRow) +
      netAdminRow(setRow, !!conn.user?.admin && !info?.publicSide) +
      (conn.user?.admin
        ? setRow(t('publicLinks'), `<div class="remoteedit"><input id="publicurl" class="textin" value="${esc(info?.public || '')}" placeholder="https://streyn.tail1234.ts.net:8443" autocomplete="off" spellcheck="false" inputmode="url"><button class="btn primary" data-savepublic>${t('save')}</button></div>`, { hint: `${info?.public ? t('publicOn') : t('publicOff')} <a href="${GUIDE}#public" target="_blank" rel="noopener">${t('guide')}</a>`, keys: 'öffentlich public teilen share funnel link', wide: true })
        : '')),
    user.admin && !info?.local ? setCard('users', 'user', t('users'), setRow('', `<button class="btn" data-invite>${icon('share')}${t('inviteLink')}</button><button class="btn" data-adduser>${icon('plus')}${t('addUser')}</button>`, { hint: '<span id="userlist">…</span>', keys: 'nutzer users admin konto' })) : '',
    experimentalCard(),
    setCard('updates', 'download', t('updates'),
      setRow('', `<button class="btn" data-updcheck>${icon('refresh')}${t('checkUpdates')}</button>`, { wide: true, hint: '<div id="updinfo" class="upd"></div>', keys: 'updates update version neu' }) +
      setRow(t('playCheck'), `<button class="btn" data-playcheck>${icon('play')}${t('playCheckRun')}</button>`, { wide: true, hint: `${t('playCheckHint')}<div id="playcheck" class="upd"></div>`, keys: 'test check youtube stream wiedergabe playback prüfen' }) +
      setRow(t('allDownloads'), `<a class="btn" href="${RELEASES}" target="_blank" rel="noopener">${icon('download')}${t('allDownloads')}</a>`, { hint: 'LabtosoStudios', keys: 'apk exe appimage download' }))
  ].join('');
  const q = $('#setq')?.value || '';
  s.innerHTML = `<div class="set-cards">${cards}<p class="muted empty set-none" hidden>${t('noSettings')}</p><p class="set-legal"><a href="${IMPRESSUM_URL}" target="_blank" rel="noopener" data-ext>Impressum</a></p></div>`;
  liveThumbs();
  fillNet(!!conn.user?.admin && !info?.publicSide);
  if (offline.ok()) redrawOffline();
  $('#setnav').innerHTML = [...s.querySelectorAll('.set-card')].map((c) => `<button data-setjump="${c.id}">${esc(c.querySelector('h3 span').textContent)}</button>`).join('');
  filterSettings(q);
  renderUpdates(false);
  if (lib) showScan(lib);
  if (user.admin) renderUsers();
}
// ---------- updates: server, Android app and desktop app ----------
/** Version of the app this page runs in (Android or desktop), empty in a plain browser. */
function appVersion() {
  try {
    if (window.MusikAndroid?.appVersion) return { kind: 'android', v: window.MusikAndroid.appVersion() };
  } catch {}
  if (window.musikDesktop?.version) return { kind: 'desktop', v: window.musikDesktop.version };
  return null;
}
/** Name of this app in the update list: the iPhone app speaks through the same bridge as the Android app. */
const appLabel = (app) => t(app.kind !== 'android' ? 'updDesktop' : window.MusikAndroid?.isIOS ? 'updIos' : 'updAndroid');
/** Newest version for this app: desktop, phone and server share the release number. */
const appLatestOf = (u, app) => (app?.kind === 'desktop' && u?.desktop ? u.desktop : u?.latest);
const vNewer = (a, b) => {
  const p = (x) => String(x || '0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const A = p(a), B = p(b);
  for (let i = 0; i < Math.max(A.length, B.length); i++) if ((A[i] || 0) !== (B[i] || 0)) return (A[i] || 0) > (B[i] || 0);
  return false;
};
async function updateStatus(force) {
  try {
    return await api('GET', '/api/update' + (force ? '?force=1' : ''), undefined, { timeout: 20000 });
  } catch (e) {
    // older servers: ask GitHub directly
    const info = await api('GET', '/api/info', undefined, { token: null, timeout: 6000 }).catch(() => ({}));
    const r = await fetch('https://api.github.com/repos/Labtoso/Musik/releases/latest').then((x) => x.json()).catch(() => null);
    const latest = r?.tag_name?.replace(/^v/, '') || null;
    return { current: info.version, latest, available: !!latest && vNewer(latest, info.version), how: 'readonly', admin: !!conn.user?.admin };
  }
}
async function renderUpdates(force) {
  const box = $('#updinfo');
  if (!box) return;
  box.innerHTML = `<p class="muted small">${t('updChecking')}</p>`;
  const u = await updateStatus(force);
  if (!$('#updinfo')) return;
  const app = appVersion();
  const latest = u.latest;
  const row = (label, cur, avail, action, to = latest) => `<div class="upd-row"><div><b>${label}</b><span class="muted small">${cur ? 'v' + esc(cur) : '–'}${to ? avail ? ` → <span class="upd-new">v${esc(to)}</span>` : ` · ${t('upToDate')}` : ''}</span></div>${action || ''}</div>`;
  let srvAction = '';
  if (u.available) {
    if (!u.admin) srvAction = `<span class="muted small">${t('updAdminOnly')}</span>`;
    else if (u.how === 'self') srvAction = `<button class="btn primary" data-updserver>${t('updNow')}</button>`;
    else srvAction = `<span class="muted small">${t('upd_' + u.how)}</span>`;
  }
  const appLatest = appLatestOf(u, app);
  const appAvail = app && appLatest && vNewer(appLatest, app.v);
  // the app first, then the server: a new server can expect things an old app does not have yet
  if (appAvail && u.available && srvAction.includes('data-updserver')) srvAction = `<span class="muted small">${t('updAfterApp')}</span>`;
  const both = appAvail && u.available && u.admin && u.how === 'self' && !window.MusikAndroid?.isIOS;
  box.innerHTML =
    (both ? `<div class="upd-row upd-all"><div><b>${t('updAll')}</b><span class="muted small">${t('updAllHint')}</span></div><button class="btn primary" data-updall>${t('updAllBtn')}</button></div>` : '') +
    (app ? row(appLabel(app), app.v, appAvail, appAvail ? `<button class="btn ${both ? '' : 'primary'}" data-updapp>${t('updNow')}</button>` : '', appLatest) : '') +
    row(t('updServer'), u.current, u.available, srvAction) +
    (!latest ? `<p class="muted small">${t('updOffline')}</p>` : '') + '<div id="updprog" class="muted small"></div>';
}
/** Full screen while the app or the server updates: the logo, whose circle fills with the progress. */
const US_FULL = 389.56;
const US_NOTE = 'M149 151 404 78q6-2 7 4l24 214q3 32-24 52-30 22-74 18-34-3-52-24-14-18-4-38 14-26 52-32 30-5 54 8l-16-138-151 36 18 154q4 32-24 52-30 22-74 18-34-3-52-24-14-18-4-38 14-26 52-32 30-5 54 8L142 158q-1-6 7-7Z';
let appUpd = null;
let usTimer = 0;
function updScreen(title, steps, withLog = false) {
  clearTimeout(usTimer);
  let el = $('#updscr');
  if (!el) {
    el = document.createElement('div');
    el.id = 'updscr';
    document.body.append(el);
  }
  const back = document.activeElement;
  // everything behind the screen is out of reach for keyboard and screen reader while it is up
  for (const n of document.body.children) if (n !== el && !n.inert && n.id !== 'srlive') { n.inert = true; n.dataset.usInert = ''; }
  el.className = 'updscr wait';
  el.tabIndex = -1;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', title);
  el.innerHTML = `<div><div class="us-mark" aria-hidden="true"><svg class="r" viewBox="0 0 132 132"><circle class="tr" cx="66" cy="66" r="62"/><circle class="pr" cx="66" cy="66" r="62"/></svg><svg viewBox="0 0 512 512"><path class="note" transform="translate(-4 16)" d="${US_NOTE}"/></svg></div><h2>${esc(title)}</h2><p class="us-st"></p><span class="vh" role="status"></span>${withLog ? `<button type="button" class="btn sm us-logbtn" aria-expanded="false" aria-controls="uslog">${esc(t('usLog'))}</button><pre class="updlog us-log" id="uslog" hidden></pre>` : ''}<div class="us-acts"></div></div>`;
  const ring = el.querySelector('.pr');
  const st = el.querySelector('.us-st');
  const acts = el.querySelector('.us-acts');
  const logBtn = el.querySelector('.us-logbtn');
  if (logBtn) logBtn.onclick = () => { const l = el.querySelector('.us-log'); l.hidden = !l.hidden; logBtn.setAttribute('aria-expanded', String(!l.hidden)); };
  let at = -1;
  const live = el.querySelector('[role="status"]');
  const say = (text) => { live.textContent = ''; setTimeout(() => (live.textContent = text), 60); };
  const ctl = {
    el,
    step(n) {
      // read out once per step, not on every percent
      if (n !== at) { at = n; say(steps[n] ? `${title}: ${steps[n]}` : title); }
      return ctl;
    },
    pct(p) { el.classList.remove('wait'); ring.style.strokeDashoffset = String(US_FULL * (1 - Math.max(0, Math.min(100, p)) / 100)); return ctl; },
    status(text) { st.textContent = text; return ctl; },
    log(text) { const l = el.querySelector('.us-log'); if (l) { l.textContent = text; l.scrollTop = l.scrollHeight; } return ctl; },
    /** Stops the spinner and says something that needs the person, with the way back; not an error. */
    note(msg, primary = true) {
      el.classList.remove('wait');
      st.textContent = msg;
      say(msg);
      return ctl.closable(primary);
    },
    fail(msg) {
      el.className = 'updscr fail';
      ring.style.strokeDashoffset = '0';
      el.querySelector('h2').textContent = t('usFail');
      st.textContent = msg;
      say(msg);
      return ctl.closable();
    },
    button(label, fn, primary = false) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn${primary ? ' primary' : ''}`;
      b.textContent = label;
      b.onclick = fn;
      acts.append(b);
      return b;
    },
    closable(primary = true) {
      if (!el.querySelector('[data-usback]')) {
        const b = ctl.button(t('usBack'), () => ctl.close(), primary);
        b.dataset.usback = '';
        if (primary) b.focus();
      }
      return ctl;
    },
    close() {
      el.classList.add('out');
      clearTimeout(usTimer);
      usTimer = setTimeout(() => { if (el.classList.contains('out')) el.remove(); }, 300);
      document.querySelectorAll('[data-us-inert]').forEach((n) => { n.inert = false; delete n.dataset.usInert; });
      if (back?.isConnected) back.focus?.();
    },
  };
  el.onkeydown = (e) => { if (e.key === 'Escape' && el.querySelector('[data-usback]')) ctl.close(); };
  ctl.step(0);
  el.focus();
  return ctl;
}
/** Server update with the server's own output mirrored in a small terminal. */
async function updateServer() {
  const prog = $('#updprog');
  const before = (await api('GET', '/api/info', undefined, { token: null }).catch(() => ({}))).version;
  document.querySelectorAll('[data-updserver],[data-updall]').forEach((b) => (b.disabled = true));
  if (prog) prog.innerHTML = `<span>${t('updServerRunning')}</span><pre class="updlog" aria-live="polite"></pre>`;
  const scr = updScreen(t('usSrv'), [t('usS1'), t('usS3'), t('usS3s')], true).status(t('updServerRunning'));
  const term = () => $('#updprog .updlog');
  let lines = [];
  const show = (extra = []) => {
    const el = term();
    if (!el) return scr.log([...lines, ...extra].join('\n'));
    el.textContent = [...lines, ...extra].join('\n');
    el.scrollTop = el.scrollHeight;
    scr.log(el.textContent);
  };
  const lastLine = () => String(lines[lines.length - 1] || t('updServerRunning')).slice(0, 140);
  let polling = true;
  (async () => {
    while (polling) {
      const r = await api('GET', '/api/update/log', undefined, { timeout: 3000 }).catch(() => null);
      if (r?.lines?.length) { lines = r.lines; show(); if (polling) scr.status(lastLine()); }
      await new Promise((res) => setTimeout(res, 600));
    }
  })();
  let r;
  try {
    r = await post('/api/update');
  } catch (e) {
    scr.fail(errorText(e));
    throw e;
  } finally {
    polling = false;
  }
  const r2 = await api('GET', '/api/update/log', undefined, { timeout: 3000 }).catch(() => null);
  if (r2?.lines?.length) lines = r2.lines;
  show([t('updWaitStart')]);
  scr.step(1).status(t('updWaitStart'));
  // the server restarts; wait until it answers with the new version
  for (let i = 0; i < 60; i++) {
    await new Promise((res) => setTimeout(res, 2000));
    const v = (await api('GET', '/api/info', undefined, { token: null, timeout: 3000 }).catch(() => ({}))).version;
    if (v && v !== before) {
      show([t('updWaitStart'), t('updRunning', { v })]);
      scr.step(2).pct(100).status(t('updDone', { v }));
      toast(t('updDone', { v }));
      setTimeout(() => location.reload(), 1800);
      return;
    }
    show([t('updWaitStart') + ' ' + '.'.repeat((i % 20) + 1)]);
  }
  if (prog) prog.insertAdjacentHTML('beforeend', `<span>${t('updSlow', { v: r?.to || '' })}</span>`);
  scr.note(t('updSlow', { v: r?.to || '' }), false);
  scr.button(t('usReload'), () => location.reload(), true).focus();
}
function updateApp(thenServer = false) {
  const app = appVersion();
  if (!app) return;
  try {
    if (thenServer) localStorage.setItem('musik.updnext', 'server');
  } catch {}
  const prog = $('#updprog');
  if (prog) prog.textContent = t('updDownloading', { p: 0 });
  if (app.kind === 'android') {
    appUpd = updScreen(t('usApp'), [t('usS1'), t('usS2'), t('usS3')]).status(t('usWait'));
    window.MusikAndroid.updateApp();
  } else window.musikDesktop.update();
}
// progress from the Android app while it downloads and installs
window.musikAppUpdate = (stateName, pct) => {
  const prog = $('#updprog');
  const msg = stateName === 'download' ? t('updDownloading', { p: pct || 0 }) : t('updApp_' + stateName);
  if (prog) prog.textContent = msg;
  else if (stateName !== 'download') toast(msg);
  const scr = appUpd?.el.isConnected ? appUpd : null;
  if (!scr) return;
  if (stateName === 'download') {
    scr.step(0);
    if (pct > 0) scr.pct(pct).status(t('updDownloading', { p: pct | 0 }));
  } else if (stateName === 'install') {
    // the system installer can be cancelled: the way back stays on screen
    scr.pct(100).step(1).status(t('usInst')).closable();
  } else if (stateName === 'permission') {
    // a normal first step on a new phone, not an error
    scr.note(msg);
  } else {
    // error, signature: said on the screen with the way back
    scr.fail(msg);
  }
};
/** Once a day after start: a short hint when something is out of date. */
/** After the app updated itself as step one, the server follows on its own. An app older than its server is pointed to the update. */
async function updateFlow() {
  const app = appVersion();
  if (!app) return;
  let next = '';
  try { next = localStorage.getItem('musik.updnext') || ''; } catch {}
  const info = await api('GET', '/api/info', undefined, { token: null, timeout: 6000 }).catch(() => null);
  if (!info?.version || info.offline) return;
  if (next === 'server') {
    const u = await updateStatus(true).catch(() => null);
    // still the old app (the install was cancelled): ask again later
    if (appLatestOf(u, app) && vNewer(appLatestOf(u, app), app.v)) return;
    try { localStorage.removeItem('musik.updnext'); } catch {}
    if (u?.available && u.admin && u.how === 'self') {
      toast(t('updServerNext'));
      openSettings('updates');
      return updateServer().catch(() => toast(t('error')));
    }
    return;
  }
  // the phone app is pointed to the update when the server is newer; the desktop app installs only published
  // releases, so the release-aware bar below (autoUpdateCheck) covers it and a server ahead of the release never offers a reinstall
  if (app.kind !== 'desktop' && vNewer(info.version, app.v)) {
    const bar = document.createElement('div');
    bar.className = 'updbar';
    bar.innerHTML = `${icon('download')}<span><b>${t('updAppOld')}</b> ${t('updAppOldHint', { app: app.v, server: info.version })}</span><button class="btn sm primary" data-updapp>${t('updNow')}</button><button class="icon-btn sm" data-x title="${t('close')}">${icon('close')}</button>`;
    bar.querySelector('[data-x]').onclick = () => bar.remove();
    // the settings' own [data-updapp] handler must not start the same update a second time
    bar.querySelector('[data-updapp]').onclick = (e) => { e.stopPropagation(); bar.remove(); openSettings('updates'); updateApp(); };
    $('#content')?.prepend(bar);
  }
}
/** A bar at the top when the app or the server is behind the latest release. Closing it hides it until the next release. */
async function autoUpdateCheck() {
  if (offlineMode || $('.updbar')) return;
  const u = await updateStatus(false).catch(() => null);
  if (!u?.latest) return;
  const app = appVersion();
  const appOld = !!app && !!appLatestOf(u, app) && vNewer(appLatestOf(u, app), app.v);
  if (!u.available && !appOld) return;
  let gone = '';
  try { gone = localStorage.getItem('musik.upddismiss') || ''; } catch {}
  if (gone === u.latest || $('.updbar')) return;
  const parts = [];
  if (appOld) parts.push(appLabel(app) + ' v' + esc(app.v));
  if (u.available) parts.push(t('updServer') + ' v' + esc(u.current));
  const srvBtn = u.available && u.admin && u.how === 'self';
  const btn = appOld
    ? `<button class="btn sm primary" data-barapp>${t('updNow')}</button>`
    : srvBtn ? `<button class="btn sm primary" data-barsrv>${t('updNow')}</button>` : '';
  const bar = document.createElement('div');
  bar.className = 'updbar';
  bar.innerHTML = `${icon('download')}<span><b>${t('updBar', { v: esc(u.latest) })}</b> ${parts.join(' · ')}${u.available && !u.admin ? ' · ' + t('updAdminOnly') : ''}</span>${btn}<button class="icon-btn sm" data-x title="${t('close')}">${icon('close')}</button>`;
  bar.querySelector('[data-x]').onclick = () => {
    try { localStorage.setItem('musik.upddismiss', u.latest); } catch {}
    bar.remove();
  };
  bar.querySelector('[data-barapp]')?.addEventListener('click', () => { bar.remove(); openSettings('updates'); updateApp(u.available && u.admin && u.how === 'self'); });
  bar.querySelector('[data-barsrv]')?.addEventListener('click', () => { bar.remove(); openSettings('updates'); setTimeout(() => updateServer().catch((e) => toast(errorText(e))), 300); });
  $('#content')?.prepend(bar);
}

function showScan(lib) {
  const el = $('#scaninfo');
  if (!el) return;
  if (lib.scanning) {
    el.textContent = t('scanning', { n: lib.progress.found });
    clearInterval(state.scanTimer);
    // settings closed meanwhile: no new poller
    if (!$('#settings')?.classList.contains('open')) return;
    const timer = (state.scanTimer = setInterval(async () => {
      try {
        const l = await get('/api/library');
        // settings closed (or another poller took over) while the answer was on its way
        if (timer !== state.scanTimer || !$('#settings').classList.contains('open')) return clearInterval(timer);
        if (!l.scanning) {
          clearInterval(state.scanTimer);
          state.cache = {};
          renderSettings();
        } else showScan(l);
      } catch {}
    }, 1500));
  } else if (lib.lastScan) el.textContent = t('lastScan', { date: new Date(lib.lastScan.at).toLocaleString(getLang()) });
}
async function renderUsers() {
  try {
    const users = await get('/api/users');
    $('#userlist').innerHTML = users
      .map(
        (u) => `<div class="userrow"><span>${esc(u.name)}${u.admin ? ` <span class="muted">· ${t('admin')}</span>` : ''}</span>${
          u.id !== conn.user.id ? `<button class="icon-btn" data-deluser="${u.id}" data-name="${esc(u.name)}" title="${t('delete')}">${icon('trash')}</button>` : ''
        }</div>`
      )
      .join('');
  } catch {}
}
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-updcheck],[data-updserver],[data-updapp],[data-updall],[data-lang],.swatch[data-accent],[data-scan],[data-logout],[data-chserver],[data-chpw],[data-adduser],[data-invite],[data-deluser],[data-settings],#scrim,[data-closesettings],[data-copyremote]');
  if (!el) return;
  if (el.dataset.copyremote) {
    copyText(el.dataset.copyremote).then((ok) => (ok ? toast(t('copied')) : dialog({ title: t('onTheGo'), fields: [{ name: 'url', label: t('remoteAddr'), value: el.dataset.copyremote }], ok: 'OK' })));
    return;
  }
  if (el.matches('[data-settings]')) return openSettings();
  if (el.matches('#scrim,[data-closesettings]')) return closeSettings();
  if (el.dataset.lang) {
    rememberLang(el.dataset.lang);
    applyPrefs();
    buildShell();
    $('#settings').classList.add('open');
    $('#settings').inert = false;
    $('#scrim').classList.add('show');
    renderSettings();
    render();
    return;
  }
  if (el.dataset.accent) {
    setAccentPref(el.dataset.accent, true, slotOf(el));
    el.closest('.accentpick')?.querySelectorAll('.cpick.open').forEach((p) => cpickOpen(p, false));
    return;
  }
  try {
    if (el.matches('[data-updcheck]')) return renderUpdates(true);
    if (el.matches('[data-updapp]')) return updateApp();
    if (el.matches('[data-updall]')) {
      el.disabled = true;
      return updateApp(true);
    }
    if (el.matches('[data-updserver]')) {
      el.disabled = true;
      return await updateServer().catch((err) => {
        el.disabled = false;
        const p = $('#updprog');
        if (p) p.textContent = errorText(err);
      });
    }
    if (el.matches('[data-scan]')) {
      await post('/api/library/scan');
      showScan({ scanning: true, progress: { found: 0 } });
    } else if (el.matches('[data-logout]')) {
      await post('/api/logout').catch(() => {});
      logout();
    } else if (el.matches('[data-chserver]')) {
      if (window.musikDesktop) return window.musikDesktop.changeServer();
      if (window.MusikAndroid) return window.MusikAndroid.changeServer();
      conn.server = '';
      logout();
    } else if (el.matches('[data-chpw]')) {
      const r = await dialog({
        title: t('changePassword'),
        fields: [
          { name: 'old', label: t('oldPassword'), type: 'password' },
          { name: 'password', label: t('newPassword'), type: 'password' }
        ]
      });
      if (r) {
        const res = await put('/api/me/password', { old: r.old, password: r.password, client: clientName() });
        conn.token = res.token;
        saveConn();
        // the old session no longer works: the car and the assistant get the new one
        carAuth();
        toast(t('saved'));
      }
    } else if (el.matches('[data-invite]')) {
      const r = await post('/api/invites');
      const base = (sameOrigin || conn.server || location.origin).replace(/\/$/, '');
      const link = `${base}/#/invite/${r.token}`;
      const ok = await copyText(link);
      if (ok) toast(t('inviteCopied'));
      await dialog({ title: t('inviteLink'), text: t('inviteHint'), fields: [{ name: 'url', label: t('link'), value: link }], ok: 'OK' });
    } else if (el.matches('[data-adduser]')) {
      const r = await dialog({
        title: t('addUser'),
        fields: [
          { name: 'name', label: t('name') },
          { name: 'password', label: t('password'), type: 'password' },
          { name: 'admin', label: t('isAdmin'), type: 'checkbox' }
        ],
        ok: t('create')
      });
      if (r) {
        await post('/api/users', r);
        renderUsers();
      }
    } else if (el.dataset.deluser) {
      const r = await dialog({ title: t('deleteUserQ', { name: el.dataset.name }), ok: t('delete'), danger: true });
      if (r) {
        await del('/api/users/' + el.dataset.deluser);
        renderUsers();
      }
    }
  } catch (err) {
    toast(errorText(err));
  }
});
document.addEventListener('change', (e) => {
  // Linux app: drawing with or without the graphics card; the app restarts to switch (like Spotify's setting)
  if (e.target.id === 'hwaccel') window.musikDesktop?.setGpu?.(e.target.checked);
});
// the Linux app could not switch (settings not writable, or a WEBKIT_DISABLE_COMPOSITING_MODE of the user's own wins)
addEventListener('musik-gpu', (e) => {
  document.querySelectorAll('#hwaccel').forEach((x) => (x.checked = !!window.musikDesktop?.gpu));
  toast(t(e.detail === 'env' ? 'hwAccelEnv' : 'hwAccelFail'));
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'oledsw') {
    prefs.oled = e.target.checked;
    savePrefs();
    applyPrefs();
    document.querySelectorAll('#oledsw').forEach((x) => (x.checked = prefs.oled));
  }
  if (e.target.id === 'dyncolor') {
    prefs.dynamic = e.target.checked;
    savePrefs();
    applyDyn(player.current, true);
  }
  if (e.target.id === 'autoplay') {
    prefs.autoplay = e.target.checked;
    player.autoplay = prefs.autoplay;
    savePrefs();
  }
});

const AUDIO_ACCEPT = '.mp3,.flac,.m4a,.mp4,.aac,.ogg,.oga,.opus,.wav,.webm';
// the same list as the server's (library.rs AUDIO_TYPES): anything else it refuses
const AUDIO_EXT = /\.(mp3|flac|m4a|mp4|aac|ogg|oga|opus|wav|webm)$/i;
/** Opens the file picker for own music. `playlistId`: the new songs also go into that playlist. */
function pickUpload(opts = {}) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.accept = AUDIO_ACCEPT;
  inp.onchange = () => uploadFiles([...inp.files], opts);
  inp.click();
}
/** Puts own music files on the server; returns the ids of the songs that made it. */
async function uploadFiles(files, { playlistId = 0 } = {}) {
  const all = files.length;
  files = files.filter((f) => AUDIO_EXT.test(f.name));
  if (files.length < all) toast(t('skippedFiles', { n: all - files.length }), 'info');
  if (!files.length) return [];
  const ids = [];
  const box = () => $('#upload-progress');
  for (const [i, f] of files.entries()) {
    const show = (p) => {
      const msg = files.length > 1 ? t('uploadingN', { n: i + 1, total: files.length, p: Math.round(p * 100) }) : `${t('uploading', { name: f.name })} ${Math.round(p * 100)} %`;
      if (box()) box().textContent = msg;
      else toast(msg, 'info', 'upload');
    };
    try {
      const r = await upload(f, show);
      if (r?.id) ids.push(r.id);
    } catch (err) {
      toast(err?.message === 'no_upload_dir' ? t('uploadNoDir') : t('uploadFailed', { name: f.name }), 'err');
    }
  }
  if (box()) box().textContent = '';
  let inPl = !!playlistId;
  if (playlistId && ids.length) await post(`/api/playlists/${playlistId}/tracks`, { trackIds: ids }).catch((err) => ((inPl = false), toast(`${t('uploaded', { n: ids.length })} ${errorText(err)}`, 'err')));
  if (ids.length && (inPl || !playlistId)) toast(inPl ? t(ids.length === 1 ? 'uploadedToPl1' : 'uploadedToPl', { n: ids.length }) : t('uploaded', { n: ids.length }), 'ok');
  state.cache = {};
  if ($('#settings').classList.contains('open')) renderSettings();
  // the page behind stays where it was scrolled; an open "Add songs" dialog redraws the playlist when it closes
  if (!document.querySelector('.addsongs')) {
    const sc = $('#view')?.scrollTop || 0;
    await render();
    const v = $('#view');
    if (v) v.scrollTop = sc;
  }
  return ids;
}
/** The plus next to "Playlists": a new playlist, own music or a playlist from elsewhere, in one place. */
function plusMenu(anchor) {
  menu(anchor, [
    { label: t('newPlaylist'), icon: 'plus', run: async () => {
      const p = await playlistDialog();
      if (p) {
        renderSidebarPlaylists();
        go('#/playlist/' + p.id);
      }
    } },
    { label: t('addOwnMusic'), icon: 'upload', run: () => pickUpload() },
    { label: t('importPlaylist'), icon: 'download', run: () => go('#/add') }
  ]);
}
// own music can also simply be dropped onto the window (onto "Add songs" it goes into that playlist)
let dropDepth = 0;
const dragHasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
function dropOk(e) {
  if (!dragHasFiles(e) || !conn.token || offlineMode || e.target.closest?.('.ce, [data-nodrop]')) return false;
  const modal = e.target.closest?.('.modal-wrap');
  return !modal || !!modal.querySelector('.addsongs');
}
const dropOff = () => {
  dropDepth = 0;
  document.body.classList.remove('drop-music');
};
// every enter and leave of a file drag counts, so the frame never stays on or goes off over the wrong place
document.addEventListener('dragenter', (e) => {
  if (!dragHasFiles(e)) return;
  dropDepth++;
  const ok = dropOk(e);
  if (ok) document.body.dataset.drop = t(document.querySelector('.addsongs') ? 'dropHerePl' : 'dropHere');
  document.body.classList.toggle('drop-music', !!ok);
});
document.addEventListener('dragleave', (e) => {
  if (!dragHasFiles(e)) return;
  dropDepth = Math.max(0, dropDepth - 1);
  if (!dropDepth) dropOff();
});
addEventListener('dragend', dropOff);
document.addEventListener('drop', (e) => {
  dropOff();
  if (!dropOk(e)) return;
  const files = [...(e.dataTransfer?.files || [])];
  if (files.some((f) => AUDIO_EXT.test(f.name))) uploadFiles(files, { playlistId: Number(document.querySelector('.addsongs')?.dataset.pl) || 0 });
  else toast(t('dropOnlyMusic'), 'info');
});

// ---------- login / connect ----------
function clientName() {
  if (window.MusikAndroid) return window.MusikAndroid.isIOS ? 'iPhone' : 'Android';
  if (window.musikDesktop) return 'Desktop';
  return 'Browser';
}

/** Android Auto and voice assistants read the music with this account, also while the app is closed (empty = signed out). */
function carAuth() {
  try {
    const A = window.MusikAndroid;
    if (!A?.setCarAuth) return;
    if (conn.token && !offlineMode) A.setCarAuth(conn.server || location.origin, conn.token, audioPrefs.q || 'auto');
    else A.setCarAuth('', '', '');
  } catch {}
}
function logout() {
  roomDrop();
  conn.token = null;
  carAuth();
  dispSync();
  conn.user = null;
  saveConn();
  state.cache = {};
  // first let go of a steered device: the pause below is for this device
  resetPresence();
  // the next account starts from the defaults, nothing unsaved of this one goes into it
  resetSettings();
  if (player) {
    player.pause();
    player.dropEvents();
    player.forgetSession();
  }
  showLogin();
}

async function showLogin(errorMsg = '') {
  document.body.classList.add('auth');
  document.documentElement.classList.remove('in-app', 'wz-on', 'fs-on', 'fsq-on');
  const app = $('#app');
  if (!conn.server && sameOrigin) conn.server = sameOrigin;
  let info = null;
  let err = errorMsg;
  if (conn.server) {
    try {
      info = await api('GET', '/api/info', undefined, { token: null, timeout: 6000 });
      if (info?.app !== 'musik') {
        info = null;
        err = t('notMusik');
      }
    } catch {
      err = err || t('serverUnreachable');
    }
  }
  const serverField = !sameOrigin
    ? `<label class="field"><span>${t('serverAddress')}</span><input name="server" value="${esc(conn.server || '')}" placeholder="http://192.168.1.50:8484" inputmode="url" autocapitalize="off" autocorrect="off"></label>
       <p class="muted small">${t('serverHelp')}</p>`
    : '';
  const invite = (location.hash.match(/^#\/invite\/([0-9a-f]{16,64})/) || [])[1] || '';
  let inviteErr = '';
  if (info && invite && !info.setup) {
    await api('GET', '/api/invite/' + invite, undefined, { token: null, timeout: 6000 }).catch((e) => (inviteErr = errorText(e)));
  }
  const mode = !info ? 'server' : info.setup ? 'setup' : invite && !inviteErr ? 'invite' : 'login';
  if (inviteErr && !err) err = inviteErr;
  app.innerHTML = `<div class="auth-wrap"><form class="auth-card" novalidate>
    <div class="brand"><span class="brandmark" aria-hidden="true"></span><span class="wordmark" role="img" aria-label="Streyn"></span></div>
    <h2>${mode === 'setup' ? t('firstAccount') : mode === 'invite' ? t('inviteTitle') : mode === 'login' ? t('login') : t('connect')}</h2>
    ${mode === 'setup' ? `<p class="muted small">${t('firstAccountHelp')}</p>` : mode === 'invite' ? `<p class="muted small">${t('inviteHelp', { name: esc(info.name || 'Streyn') })}</p>` : ''}
    ${mode === 'server' ? serverField : `${sameOrigin ? '' : `<p class="muted small srv">${esc(conn.server)} · <a href="#" data-editserver>${t('changeServer')}</a></p>`}
      <label class="field"><span>${t('name')}</span><input name="name" autocomplete="username" autocapitalize="off"></label>
      <label class="field"><span>${t('password')}</span><input name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}"></label>`}
    <p class="err">${esc(err)}</p>
    <button class="btn primary wide">${mode === 'setup' || mode === 'invite' ? t('create') : mode === 'login' ? t('login') : t('connect')}</button>
    <div class="auth-foot"><button type="button" class="linkbtn" data-authlang>${getLang() === 'de' ? 'English' : 'Deutsch'}</button></div>
  </form></div>`;
  const form = $('.auth-card');
  form.querySelector('input')?.focus();
  form.querySelector('[data-editserver]')?.addEventListener('click', (e) => {
    e.preventDefault();
    conn.server = '';
    saveConn();
    showLogin();
  });
  form.querySelector('[data-authlang]').onclick = () => {
    rememberLang(getLang() === 'de' ? 'en' : 'de');
    applyPrefs();
    showLogin(err);
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('.btn.primary');
    btn.disabled = true;
    try {
      if (mode === 'server') {
        const s = normalizeServer(form.elements.server.value);
        if (!s) throw new ApiError(0, 'offline');
        conn.server = s;
        saveConn();
        return showLogin();
      }
      const body = { name: form.elements.name.value, password: form.elements.password.value, client: clientName() };
      // server on this device: only the app that started it may create the first account
      if (mode === 'setup') { let k = ''; try { k = window.musikDesktop?.localKey || window.MusikAndroid?.localKey?.() || ''; } catch {} if (k) body.key = k; }
      const r = await api('POST', mode === 'setup' ? '/api/setup' : mode === 'invite' ? `/api/invite/${invite}/signup` : '/api/login', body, { token: null });
      if (mode === 'invite') history.replaceState(history.state, '', location.pathname + '#/home');
      conn.token = r.token;
      conn.user = r.user;
      saveConn();
      startApp();
    } catch (e2) {
      form.querySelector('.err').textContent = errorText(e2);
      btn.disabled = false;
    }
  };
}

// ---------- shell ----------
// ---------- Green theme on the desktop: Spotify's layout ----------
// Library on the left (folds to a strip of covers), the page in the middle, a panel on the right
// (now playing, queue, devices, other devices), the player row below. Only while Green is on and
// the window is wide; phones keep their own layout.
var gCtx = { queue: null, name: '' }; // the page a song list was started from
function gOn() {
  return curTheme() === 'green' && !phoneLayout();
}
// a narrow window folds the library to its covers by itself, like the original; opening it by hand wins
var gAutoMin = innerWidth < 800 && !prefs.gLibOpenNarrow;
const gLibFolded = () => !!prefs.gLibMin || gAutoMin;
// the panel on the right (now playing, queue, devices): Green always has it like the original; Standard, Liquid Glass
// and Pixel get it too on a PC, in their own look, unless it is switched off in the settings (prefs.sidePanel)
function panelOn() {
  return !phoneLayout() && (curTheme() === 'green' || prefs.sidePanel !== false);
}
// below 1100 px the layout has no room for it (green.css, look.css): then nothing is drawn or fetched for it
function panelFits() {
  return matchMedia('(min-width: 1100px)').matches;
}
// Green keeps its own panel state and width, the other themes share theirs
function panelKey() {
  return curTheme() === 'green' ? 'gPanel' : 'sPanel';
}
function panelWKey() {
  return curTheme() === 'green' ? 'gPanelW' : 'sPanelW';
}
function gPanelMode() {
  if (!panelOn() || !panelFits()) return null;
  const v = prefs[panelKey()];
  const m = v === undefined ? 'np' : v;
  // other devices of the account have their button in Green's title bar only
  if (m === 'friends' && curTheme() !== 'green') return 'np';
  return ['np', 'queue', 'devices', 'friends'].includes(m) ? m : null;
}
function gSync() {
  const root = document.documentElement;
  const on = gOn();
  const was = root.classList.contains('gdesk');
  root.classList.toggle('gdesk', on);
  // the playlist sort belongs to desktop Green: leaving it brings back the custom order
  if (!on) plSort = 'custom';
  gApplyZoom();
  root.classList.toggle('glib-min', on && gLibFolded());
  root.classList.toggle('spanel', panelOn());
  if (typeof rszApply === 'function') requestAnimationFrame(rszApply);
  const box = document.getElementById('gpanel');
  if (!box) return;
  gBind();
  gStickyBind();
  const mode = gPanelMode();
  root.classList.toggle('gpanel-open', !!mode);
  if (!mode) {
    box.innerHTML = '';
    box.dataset.mode = '';
  } else if (box.dataset.mode !== mode || box.dataset.th !== curTheme()) gRenderPanel();
  document.querySelectorAll('[data-gpanel]').forEach((b) => b.classList.toggle('on', b.dataset.gpanel === mode));
  fsButtons();
  $('#player .extra .devbtn')?.classList.toggle('on', mode === 'devices');
  const tog = $('[data-glibmin]');
  if (tog) tog.title = t(gLibFolded() ? 'gShowLib' : 'gHideLib');
  gChipFilter();
  // song lists get (or lose) the table head with the number column
  if (was !== on && $('#view')?.children.length) render();
  // the library writes its lines in Spotify's way while Green is on
  if (was !== on && $('#side-playlists')?.children.length) renderSidebarPlaylists();
}
let gWasNarrow = innerWidth < 800;
function gLayoutCheck() {
  const narrow = innerWidth < 800;
  const crossed = narrow !== gWasNarrow;
  if (crossed) gAutoMin = narrow && !prefs.gLibMin && !prefs.gLibOpenNarrow;
  gWasNarrow = narrow;
  const root = document.documentElement;
  if (crossed || gOn() !== root.classList.contains('gdesk') || panelOn() !== root.classList.contains('spanel')) gSync();
}
let rszFrame = 0;
addEventListener('resize', () => {
  gLayoutCheck();
  // saved side bar widths shrink with the window so the page keeps its room
  if (!rszFrame && (prefs.sideW || prefs.gSideW || prefs.gPanelW || prefs.sPanelW)) rszFrame = requestAnimationFrame(() => { rszFrame = 0; if (typeof rszApply === 'function') rszApply(); });
});
// a convertible switching to tablet mode or a mouse plugged in changes the layout without a resize
matchMedia(PHONE_MQ).addEventListener?.('change', () => {
  gLayoutCheck();
  if (typeof rszPlace === 'function') rszPlace();
  if (typeof paintBand === 'function') paintBand();
});
matchMedia('(min-width: 1100px)').addEventListener?.('change', () => gSync());
function gSetPanel(mode) {
  prefs[panelKey()] = gPanelMode() === mode ? 'off' : mode;
  savePrefs();
  gSync();
}
// the track changed: the panel follows
function gOnChange() {
  const box = document.getElementById('gpanel');
  const mode = gPanelMode();
  if (box && mode === 'np' && box.dataset.id !== String(player.current?.id ?? '')) gRenderPanel();
  else if (box && mode === 'queue') gRenderPanel();
  else if (box && mode === 'np') gPaintNext();
  gMiniPaint();
}

function gRenderPanel() {
  const box = document.getElementById('gpanel');
  const mode = gPanelMode();
  if (!box || !mode) return;
  box.dataset.mode = mode;
  // the header differs per theme (the X outside Green): a theme switch draws it again
  box.dataset.th = curTheme();
  if (mode === 'np') return gRenderNp(box);
  if (mode === 'queue') return gRenderQueue(box);
  if (mode === 'devices') {
    box.dataset.id = '';
    box.innerHTML = `${gHead(t('devConnect'))}<div class="gp-scroll"><div class="devsheet gdev"><div class="ds-body"></div></div></div>`;
    if (!window.MusikAndroid && outDevices === null) loadOutputs(false).then(() => fillDevSheet());
    return fillDevSheet();
  }
  box.dataset.id = '';
  box.innerHTML = `${gHead(t('gFriends'))}<div class="gp-scroll"><p class="gp-intro">${t('gFriendsText')}</p><div class="gp-friends">${accountDevicesHtml() || `<p class="muted small">${t('devNone')}</p>`}</div></div>`;
}
const gHead = (title, extra = '', big = false) =>
  `<div class="gp-head"><div class="gp-ht">${title}</div>${extra}${big ? `<button class="icon-btn" data-act="open-fs" title="${t('gFull')}">${icon('gexpand')}</button>` : ''}${!big || !gOn() ? `<button class="icon-btn" data-gclose title="${t('close')}">${icon('close')}</button>` : ''}</div>`;

// what is playing: the list or album the song came from, else the artist
function gContext(tr) {
  if (playSrc.name && player.queue === playSrc.queue) return playSrc.name;
  if (gCtx.name && player.queue === gCtx.queue) return gCtx.name;
  return tr.album || artistName(tr);
}

const gArtistInfo = new Map(); // name -> Promise<{ picture, fans, id }>
function gArtistLookup(name) {
  if (!gArtistInfo.has(name)) {
    gArtistInfo.set(
      name,
      get('/api/catalog/search?q=' + encodeURIComponent(name))
        .then((c) => {
          const same = (a) => a.name.toLowerCase() === name.toLowerCase();
          return c?.artists?.find(same) || null;
        })
        .catch(() => null)
    );
  }
  return gArtistInfo.get(name);
}

async function gRenderNp(box) {
  const tr = player.current;
  box.dataset.id = String(tr?.id ?? '');
  const more = `<button class="icon-btn" data-gpmore title="…">${icon('more')}</button>`;
  if (!tr) {
    box.innerHTML = `${gHead(t('gNowPl'), more)}<div class="gp-scroll"><p class="gp-intro">${t('nothingPlaying')}</p></div>`;
    return;
  }
  // a podcast episode: like Spotify, the episode description and the show with its Follow button
  if (tr.pod) {
    await loadPodSubs().catch(() => null);
    if (box.dataset.id !== String(tr.id)) return;
    const sc = podCard({ id: tr.pod.show, title: tr.pod.showTitle, author: tr.pod.author, cover: podSubs?.find((x) => x.id === tr.pod.show)?.cover || tr.pod.cover });
    box.innerHTML = `${gHead(`<a href="${sc.href}" class="gp-ctx">${esc(tr.pod.showTitle || t('podcast'))}</a>`, more, true)}
    <div class="gp-scroll">
      <div class="gp-cover" data-act="open-fs">${coverImg(tr.id, 'xl')}</div>
      <div class="gp-meta"><div class="gp-mt"><div class="gp-title"><a href="#/episode/${tr.pod.show}/${encodeURIComponent(tr.pod.ep)}">${esc(tr.title)}</a></div><div class="gp-artists">${artistLinks(tr)}</div></div></div>
      ${tr.pod.desc ? `<div class="gp-card"><div class="gp-ch"><b>${t('podEpDesc')}</b></div><div class="gp-pdesc">${esc(tr.pod.desc)}</div><a class="gp-pmore" href="#/episode/${tr.pod.show}/${encodeURIComponent(tr.pod.ep)}">${t('podShowMore')}</a></div>` : ''}
      <div class="gp-card"><div class="gp-ch"><b>${t('podAboutShow')}</b></div><div class="gp-cr"><a class="gp-pshow" href="${sc.href}">${coverImg(sc.cover, 'sm')}<div><b>${esc(sc.title || '')}</b><small>${esc(sc.artist || '')}</small></div></a>${podFollowBtn({ id: tr.pod.show })}</div></div>
      <div class="gp-card gp-next" hidden></div>
    </div>`;
    gPaintNext();
    return;
  }
  await loadFollows().catch(() => null);
  if (box.dataset.id !== String(tr.id)) return;
  const refs = artistRefs(tr);
  const main = refs[0] || { name: artistName(tr), href: findArtistHref(artistName(tr), tr.ext?.source) };
  const spId = tr.ext?.source === 'spotify' ? tr.artists?.[0]?.id : null;
  const fol = (a, i) => {
    if (!tr.ext) return followBtn('local', a.name, a.name, tr.id);
    const id = tr.ext.source === 'spotify' ? tr.artists?.[i]?.id : null;
    return id ? followBtn('spotify', id, a.name, '') : '';
  };
  box.innerHTML = `${gHead(`<a href="#/queue" class="gp-ctx" data-gpanel="queue">${esc(gContext(tr))}</a>`, more, true)}
    <div class="gp-scroll">
      <div class="gp-cover" data-act="open-fs">${coverImg(tr.id, 'xl')}</div>
      <div class="gp-meta"><div class="gp-mt"><div class="gp-title">${esc(tr.title)}</div><div class="gp-artists">${artistLinks(tr)}</div></div>
        <button class="icon-btn" data-gpshare title="${t('share')}">${icon('share2')}</button>
        <button class="icon-btn like ${tr.liked || extLikes.has(tr.id) ? 'on' : ''}" data-act="like" title="${t('like')}">${icon('heart')}</button></div>
      <div class="gp-card gp-lyr" data-glyr hidden><div class="gp-ch"><b>${t('gLyricsPreview')}</b></div><div class="gp-lines"></div></div>
      <div class="gp-card gp-about"><a class="gp-apic" href="${main.href}"><div class="gp-ch gp-onpic"><b>${t('gAboutArtist')}</b></div></a>
        <div class="gp-ab"><a class="gp-an" href="${main.href}">${esc(main.name)}</a>
        <div class="gp-arow"><span class="gp-al" data-glisteners></span>${fol(main, 0)}</div></div></div>
      <div class="gp-card gp-credits"><div class="gp-ch"><b>${t('gCredits')}</b></div>
        ${refs.map((a, i) => `<div class="gp-cr"><div><a href="${a.href}">${esc(a.name)}</a><small>${t(i ? 'gArtistRole' : 'gMainArtist')}</small></div>${fol(a, i)}</div>`).join('')}
        ${tr.album ? `<div class="gp-cr"><div>${albumLink(tr)}<small>${t('gAlbumRole')}</small></div></div>` : ''}</div>
      <div class="gp-card gp-next" hidden></div>
    </div>`;
  gPaintNext();
  // the artist's picture and how many listen to them
  gArtistLookup(main.name).then((a) => {
    if (box.dataset.id !== String(tr.id)) return;
    const pic = box.querySelector('.gp-apic');
    if (a?.picture && pic) {
      const url = String(a.picture).replace('/250x250-', '/1000x1000-');
      pic.style.backgroundImage = `url("${url}")`;
      pic.classList.add('has');
      // the square photo in a wide card: the crop goes where the people are
      focusFromUrl(url).then((rows) => {
        if (rows && pic.isConnected && pic.clientWidth) pic.style.backgroundPosition = `50% ${bestY(rows, pic.clientHeight / pic.clientWidth)}%`;
      });
    }
    const el = box.querySelector('[data-glisteners]');
    if (el && a?.fans) el.textContent = t('gFollowers', { n: a.fans.toLocaleString(getLang() === 'de' ? 'de-DE' : 'en-US') });
  });
  (async () => {
    let id = spId;
    if (!id) id = (await spotifyFindArtist(main.name).catch(() => null))?.id;
    if (!id) return;
    const r = await get('/api/catalog/sp-listeners/' + id).catch(() => null);
    const el = box.querySelector('[data-glisteners]');
    if (!r?.listeners || !el || box.dataset.id !== String(tr.id)) return;
    const loc = getLang() === 'de' ? 'de-DE' : 'en-US';
    const n = r.exact === false ? new Intl.NumberFormat(loc, { notation: 'compact', maximumFractionDigits: 1 }).format(r.listeners) : new Intl.NumberFormat(loc).format(r.listeners);
    el.textContent = t('monthlyListeners', { n });
  })();
  // a few lines of the lyrics on the colour of the cover, they move with the song
  loadLyrics(tr)
    .then((r) => {
      if (box.dataset.id !== String(tr.id) || !r.lines.some((l) => l.text)) return;
      const card = box.querySelector('[data-glyr]');
      card.hidden = false;
      card._lines = r.lines;
      card._synced = r.synced;
      card._at = -2;
      card.querySelector('.gp-lines').innerHTML = r.lines.filter((l) => l.text || r.synced).map((l, i) => `<p data-gl="${i}">${esc(l.text) || '♪'}</p>`).join('');
      gLyrSync();
    })
    .catch(() => {});
}
function gPaintNext() {
  const card = $('#gpanel .gp-next');
  if (!card) return;
  const i = player.index + 1;
  const up = player.queue[i];
  card.hidden = !up;
  if (!up) return;
  card.innerHTML = `<div class="gp-ch"><b>${t('gNextQ')}</b><button class="gp-link" data-gpanel="queue">${t('gOpenQ')}</button></div>
    <button class="gp-nrow" data-gjump="${i}">${coverImg(up.id, 'sm')}<span class="gp-play">${icon('play')}</span><span><b>${esc(up.title)}</b><small>${esc(artistName(up))}</small></span></button>`;
}
function gLyrSync() {
  const card = $('#gpanel [data-glyr]');
  if (!card || card.hidden || !card._lines) return;
  const lines = card._lines;
  let i = -1;
  if (card._synced) {
    const pos = player.position + 0.25;
    for (let k = 0; k < lines.length; k++) if (lines[k].t <= pos) i = k;
  }
  if (i === card._at) return;
  card._at = i;
  card.querySelectorAll('p').forEach((p) => {
    const k = Number(p.dataset.gl);
    p.classList.toggle('past', card._synced && k < i);
    p.classList.toggle('on', k === i);
  });
  const p = card.querySelector(`[data-gl="${i}"]`);
  const box = card.querySelector('.gp-lines');
  if (p) box.scrollTo({ top: Math.max(0, p.offsetTop - box.offsetTop - 34), behavior: 'smooth' });
}

function gRenderQueue(box) {
  box.dataset.id = '';
  const tab = box._tab || 'queue';
  const q = player.queue;
  const cur = player.index;
  const row = (tr, i, isNow = false) => `<div class="row gq ${isNow ? 'current' : ''}" data-i="${i}" data-q="${i}" data-id="${esc(String(tr.id))}">
      <div class="lead">${coverImg(tr.id, 'sm')}<span class="eqi" aria-hidden="true"><i></i><i></i><i></i><i></i></span><button class="playbtn">${icon('play')}</button></div>
      <div class="main"><div class="title">${esc(tr.title)}</div><div class="sub">${esc(artistName(tr))}</div></div>
      <button class="icon-btn more" title="…">${icon('more')}</button></div>`;
  let body = '';
  if (tab === 'queue') {
    state.lists = state.lists || {};
    state.lists.gq = q;
    const now = q[cur];
    const up = q.slice(cur + 1, cur + 81);
    body = now
      ? `<h4 class="gp-sh">${t('gNowPl')}</h4><div class="tracks" data-list="gq" data-queue="1">${row(now, cur, true)}</div>
        ${up.length ? `<div class="gp-sh2"><h4 class="gp-sh">${t('gNextFrom', { name: esc(gContext(now)) })}</h4><button class="gp-link" data-clearq>${t('gClearQ')}</button></div><div class="tracks" data-list="gq" data-queue="1">${up.map((tr, k) => row(tr, cur + 1 + k)).join('')}</div>` : ''}`
      : `<div class="gp-empty">${icon('queue', 'big')}<b>${t('queue')}</b><p>${t('gQueueEmpty')}</p><a class="btn" href="#/search">${t('search')}</a></div>`;
  } else {
    const list = extHistory().slice(0, 50).map(histTrack);
    state.lists = state.lists || {};
    state.lists.grecent = list;
    body = list.length ? `<div class="tracks" data-list="grecent">${list.map((tr, i) => row(tr, i).replace(' data-q="' + i + '"', '')).join('')}</div>` : `<p class="gp-intro">${t('empty')}</p>`;
  }
  const scroll = box.querySelector('.gp-scroll')?.scrollTop || 0;
  box.innerHTML = `${gHead(`<span class="gp-tabs"><button class="${tab === 'queue' ? 'on' : ''}" data-gqtab="queue">${t('queue')}</button><button class="${tab === 'recent' ? 'on' : ''}" data-gqtab="recent">${t('gRecent')}</button></span>`)}<div class="gp-scroll">${body}</div>`;
  box.querySelector('.gp-scroll').scrollTop = scroll;
}

// ---------- clicks ----------
document.addEventListener(
  'click',
  (e) => {
    if (!panelOn()) return;
    const el = e.target;
    // the player's queue and device buttons open the panel instead of a page or a sheet
    // below 1100px green.css hides the panel: then the normal queue page and device sheet open
    const fits = panelFits();
    const qb = fits && el.closest('#player [data-act="queue"]');
    if (qb) {
      e.stopPropagation();
      gSetPanel('queue');
      // a panel that cannot show (hidden by the layout) must not swallow the click: then the queue page opens
      const box = document.getElementById('gpanel');
      // (and pressed again there, the page closes again)
      if ((!box || !box.offsetWidth) && (gPanelMode() === 'queue' || state.route === 'queue')) pageToggle('queue');
      return;
    }
    if (fits && (el.closest('.gconnect') || el.closest('#player .extra [data-devsheet]'))) {
      e.stopPropagation();
      return gSetPanel('devices');
    }
    if (el.closest('#player [data-act="lyrics"]') && gPanelMode() === 'np' && state.route === 'lyrics') {
      e.stopPropagation();
      return history.back();
    }
  },
  true
);
document.addEventListener('click', (e) => {
  const el = e.target;
  const gp = el.closest('[data-gpanel]');
  if (gp) {
    e.preventDefault();
    return gSetPanel(gp.dataset.gpanel);
  }
  if (el.closest('[data-gclose]')) {
    prefs[panelKey()] = 'off';
    savePrefs();
    return gSync();
  }
  const qt = el.closest('[data-gqtab]');
  if (qt) {
    const box = $('#gpanel');
    box._tab = qt.dataset.gqtab;
    return gRenderQueue(box);
  }
  const j = el.closest('[data-gjump]');
  if (j) return player.jump(Number(j.dataset.gjump));
  if (el.closest('[data-glyr]')) return go('#/lyrics');
  // the same share as everywhere else (a link, copied on a computer): the clipboard API alone does nothing on plain http, so the button looked dead
  if (el.closest('[data-gpshare]') && player.current) return shareTrack(player.current);
  const pm = el.closest('[data-gpmore]');
  if (pm && player.current) return trackMenu(pm, player.current, {});
  if (el.closest('[data-gfull]')) {
    if (document.fullscreenElement) return document.exitFullscreen?.();
    return document.documentElement.requestFullscreen?.().catch(() => openFs(true));
  }
  if (el.closest('[data-gmini]')) return gMiniOpen();
  const tog = el.closest('[data-glibmin]');
  if (tog) {
    const fold = !gLibFolded();
    if (innerWidth < 800) {
      // in a narrow window the choice belongs to narrow windows; the wide layout keeps its own
      prefs.gLibOpenNarrow = !fold;
      if (fold && !prefs.gLibMin) gAutoMin = true;
      else {
        prefs.gLibMin = false;
        gAutoMin = false;
      }
    } else {
      prefs.gLibMin = fold;
      gAutoMin = false;
    }
    savePrefs();
    const side = $('.side');
    side?.classList.add('gmoving');
    setTimeout(() => side?.classList.remove('gmoving'), 320);
    return gSync();
  }
  const chip = el.closest('[data-glibchip]');
  if (chip) {
    prefs.gLibChip = prefs.gLibChip === chip.dataset.glibchip ? '' : chip.dataset.glibchip;
    savePrefs();
    return gChipFilter();
  }
  const cr = el.closest('[data-gcreate]');
  if (cr) return gCreateMenu(cr);
  const am = el.closest('[data-appmenu]');
  if (am) return gAppMenu(am);
});
addEventListener('fullscreenchange', () => $('[data-gfull]')?.classList.toggle('on', !!document.fullscreenElement));

// the lyrics card and the mini player move with the song
let gTick = 0;
function gTime() {
  const now = performance.now();
  if (now - gTick < 200) return;
  gTick = now;
  if (gPanelMode() === 'np') gLyrSync();
  gMiniTime();
}

// ---------- library on the left: filter chips, artists you follow, fold to covers ----------
function gChipFilter() {
  const box = $('#side-playlists');
  if (!box) return;
  const want = gOn() ? prefs.gLibChip || '' : '';
  box.querySelectorAll('.side-pl').forEach((a) => (a.hidden = !!want && a.dataset.kind !== want));
  // a chip only shows when there is something behind it
  document.querySelectorAll('[data-glibchip]').forEach((c) => {
    c.classList.toggle('on', c.dataset.glibchip === want);
    c.hidden = c.dataset.glibchip !== want && !box.querySelector(`.side-pl[data-kind="${c.dataset.glibchip}"]`);
  });
  $('.glib-chips')?.classList.toggle('picked', !!want);
}
async function gSideExtras() {
  const box = $('#side-playlists');
  if (!box) return;
  box.querySelectorAll('.side-pl').forEach((a) => {
    if (!a.dataset.kind) a.dataset.kind = /^import:/.test(a.dataset.ref || '') && /album/i.test(a.querySelector('small')?.textContent || '') ? 'album' : 'playlist';
    if (!a.querySelector('.gside-play')) a.querySelector('.cover')?.insertAdjacentHTML('afterend', `<span class="gside-play" aria-hidden="true">${icon('play')}</span>`);
  });
  if (!gOn()) return gChipFilter();
  if (!box.querySelector('.gliked')) {
    const n = await get('/api/likes').then((l) => (Array.isArray(l) ? l.length : 0) + (extLikes?.size || 0)).catch(() => 0);
    box.insertAdjacentHTML('afterbegin', `<a href="#/likes" class="side-pl gliked" data-kind="playlist" data-ref=""><div class="cover xs liked">${icon('heartFill')}</div><span class="gside-play" aria-hidden="true">${icon('play')}</span><span class="spl-t"><b>${esc(settings.likesName || t('likes'))}</b><small>${t('playlist')} • ${songCount(n)}</small></span></a>`);
  }
  const fol = await loadFollows().catch(() => []);
  if (box.querySelector('.side-pl[data-kind="artist"]')) box.querySelectorAll('.side-pl[data-kind="artist"]').forEach((x) => x.remove());
  box.insertAdjacentHTML(
    'beforeend',
    (fol || [])
      .map((f) => {
        const c = followCard(f);
        return `<a href="${c.href}" class="side-pl gart" data-kind="artist">${coverImg(c.cover, 'xs round')}<span class="gside-play" aria-hidden="true">${icon('play')}</span><span class="spl-t"><b>${esc(c.name)}</b><small>${t('artist')}</small></span></a>`;
      })
      .join('')
  );
  // titles for the folded strip, where only the covers show
  box.querySelectorAll('.side-pl').forEach((a) => (a.title = a.querySelector('.spl-t b')?.textContent || ''));
  gChipFilter();
}
{
  // run after the sidebar list was (re)built
  const orig = renderSidebarPlaylists;
  // eslint-disable-next-line no-func-assign
  renderSidebarPlaylists = async function () {
    await orig();
    await gSideExtras();
  };
}

// ---------- the "Create" button and the "…" menu at the top left ----------
function gCreateMenu(btn) {
  if (document.querySelector('.gcreate-pop')) return closeGPop();
  const items = [
    ['noteplus', 'gCreatePl', 'gCreatePlHint', async () => {
      const p = await playlistDialog();
      if (p) {
        renderSidebarPlaylists();
        go('#/playlist/' + p.id);
      }
    }],
    ['download', 'gCreateImp', 'gCreateImpHint', () => go('#/add')],
    ['upload', 'gCreateUp', 'gCreateUpHint', () => pickUpload()],
    ['mix', 'gCreateMix', 'gCreateMixHint', () => gFire('playmix')]
  ];
  const pop = document.createElement('div');
  pop.className = 'gcreate-pop';
  pop.innerHTML = items.map(([ic, l, h], i) => `<button data-i="${i}"><span class="gc-ic">${icon(ic)}</span><span><b>${t(l)}</b><small>${t(h)}</small></span></button>`).join('');
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect();
  pop.style.left = Math.min(r.left, innerWidth - pop.offsetWidth - 8) + 'px';
  pop.style.top = r.bottom + 8 + 'px';
  btn.classList.add('open');
  pop._btn = btn;
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    closeGPop();
    Promise.resolve(items[Number(b.dataset.i)][3]()).catch((err) => toast(errorText(err)));
  });
  setTimeout(() => addEventListener('mousedown', gPopOutside), 0);
}
function gPopOutside(e) {
  const pop = document.querySelector('.gcreate-pop, .gmenu');
  if (!pop || pop.contains(e.target) || pop._btn?.contains(e.target)) return;
  closeGPop();
}
function closeGPop() {
  document.querySelectorAll('.gcreate-pop, .gmenu').forEach((p) => {
    p._btn?.classList.remove('open');
    p.remove();
  });
  removeEventListener('mousedown', gPopOutside);
}
addEventListener('keydown', (e) => e.key === 'Escape' && closeGPop());
// press a button that lives somewhere else in the app (one place for each action)
function gFire(attr) {
  const b = document.createElement('button');
  b.setAttribute('data-' + attr, '');
  b.hidden = true;
  document.body.appendChild(b);
  b.click();
  b.remove();
}
function gZoom(step) {
  prefs.gZoom = step === 0 ? 1 : Math.min(2, Math.max(0.5, Math.round(((prefs.gZoom || 1) + step) * 10) / 10));
  savePrefs();
  gApplyZoom();
}
function gApplyZoom() {
  const z = curTheme() === 'green' && prefs.gZoom && prefs.gZoom !== 1 ? prefs.gZoom : '';
  document.body.style.zoom = z;
}
addEventListener('keydown', (e) => {
  if (!gOn() || !(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key === '+' || e.key === '=') gZoom(0.1);
  else if (e.key === '-') gZoom(-0.1);
  else if (e.key === '0') gZoom(0);
  else return;
  e.preventDefault();
});
function gAppMenu(btn) {
  if (document.querySelector('.gmenu')) return closeGPop();
  const vol = (d) => {
    player.setVolume(Math.min(1, Math.max(0, player.volume + d)));
    if (!ctl) {
      prefs.volume = player.volume;
      savePrefs();
    }
  };
  const groups = [
    ['gFile', [
      [t('gNewPlaylist'), () => gFire('newpl')],
      [t('gCreateImp'), () => go('#/add')],
      [t('gCreateUp'), () => pickUpload()],
      '-',
      [t('gPrefs'), () => openSettings()],
      [t('logout'), () => logout()]
    ]],
    ['gEdit', [
      [t('gFind'), () => ($('#tbq') ? $('#tbq').focus() : go('#/search')), 'Ctrl+K'],
      [t('gPrefs'), () => openSettings(), 'Ctrl+,']
    ]],
    ['gView', [
      [t('gZoomIn'), () => gZoom(0.1), 'Ctrl++'],
      [t('gZoomOut'), () => gZoom(-0.1), 'Ctrl+−'],
      [t('gZoomReset'), () => gZoom(0), 'Ctrl+0'],
      '-',
      [t(gLibFolded() ? 'gShowLib' : 'gHideLib'), () => gFire('glibmin')],
      [t('gNpv'), () => gSetPanel('np')],
      [t('queue'), () => gSetPanel('queue')],
      [t('gFull'), () => gFire('gfull'), 'F11']
    ]],
    ['gPlayback', [
      [t(player.playing ? 'pause' : 'play'), () => player.toggle(), 'Space'],
      [t('next'), () => player.next(), 'Ctrl+→'],
      [t('prev'), () => player.prev(), 'Ctrl+←'],
      [t('shuffle'), () => player.toggleShuffle(), 'Ctrl+S'],
      [t('repeat'), () => player.cycleRepeat(), 'Ctrl+R'],
      '-',
      [t('gVolUp'), () => vol(0.1), 'Ctrl+↑'],
      [t('gVolDown'), () => vol(-0.1), 'Ctrl+↓']
    ]],
    ['gHelp', [
      [t('gDocs'), () => openExt('https://musik.labtoso.de/docs/')],
      ...(gPure() ? [] : [['Discord', () => openExt(DISCORD_URL)]]),
      [t('gAbout'), () => openSettings('updates')]
    ]]
  ];
  const m = document.createElement('div');
  m.className = 'gmenu';
  const acts = [];
  m.innerHTML = groups
    .map(([g, list]) => `<div class="gam-item"><button class="gam-top">${t(g)}${icon('back', 'gam-arrow')}</button><div class="gam-sub">${list
      .map((it) => {
        if (it === '-') return '<hr>';
        acts.push(it[1]);
        return `<button data-a="${acts.length - 1}"><span>${esc(it[0])}</span>${it[2] ? `<kbd>${it[2]}</kbd>` : ''}</button>`;
      })
      .join('')}</div></div>`)
    .join('');
  document.body.appendChild(m);
  const r = btn.getBoundingClientRect();
  m.style.left = r.left + 'px';
  m.style.top = r.bottom + 4 + 'px';
  m._btn = btn;
  btn.classList.add('open');
  m.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    closeGPop();
    Promise.resolve(acts[Number(b.dataset.a)]()).catch((err) => toast(errorText(err)));
  });
  setTimeout(() => addEventListener('mousedown', gPopOutside), 0);
}

// ---------- the bar that sticks to the top of a page with its play button ----------
function gStickyBind() {
  const c = $('#content');
  if (!c || c._gsticky) return;
  c._gsticky = true;
  // at most once per frame: a scroll event can come several times per frame, and each one measured the page again
  let q = 0;
  c.addEventListener('scroll', () => { if (!q) q = requestAnimationFrame(() => { q = 0; gSticky(); }); }, { passive: true });
  // a new page: the bar starts hidden again
  new MutationObserver(() => setTimeout(() => (gSticky(), gFitTitle()), 30)).observe($('#view'), { childList: true });
}
// the big title of a page gets the largest of Spotify's sizes that fits on one line
function gFitTitle() {
  const h = gOn() ? $('#view .detail-head .dh-text > h1') : null;
  if (!h || !h.clientWidth) return;
  h.classList.add('gfit');
  h.classList.remove('wrap');
  for (const px of [96, 72, 48, 32]) {
    h.style.fontSize = px + 'px';
    if (h.scrollWidth <= h.clientWidth + 1) return;
  }
  h.classList.add('wrap');
}
addEventListener('resize', () => gFitTitle());
function gSticky() {
  const c = $('#content');
  if (!c) return;
  let bar = $('#gsticky');
  const head = gOn() ? $('#view .detail-head') : null;
  if (!head) return bar?.remove();
  if (!bar) {
    c.insertAdjacentHTML('afterbegin', `<div id="gsticky" class="gsticky"><button class="gs-play" data-gsplay>${icon('play')}</button><span class="gs-t"></span></div>`);
    bar = $('#gsticky');
  }
  const h1 = head.querySelector('h1');
  const edge = head.offsetTop + head.offsetHeight - 104 - 64 - 64;
  const show = c.scrollTop > edge;
  // only what changed is written: every write restyles the bar, and this runs on every scrolled frame
  const set = (k, v) => { if (bar._s?.[k] !== v) { (bar._s ||= {})[k] = v; bar.style.setProperty(k, v); } };
  // the page's tint is read once per page (and again when the colour came in later), not on every scrolled frame
  const tinted = head.classList.contains('tinted');
  if (bar._head !== head || bar._tinted !== tinted) {
    bar._head = head;
    bar._tinted = tinted;
    bar._tint = getComputedStyle(head).getPropertyValue('--tint').trim();
  }
  set('--gs', bar._tint || 'var(--dyn-bg, #404040)');
  const title = h1?.textContent || '';
  const tt = bar.querySelector('.gs-t');
  if (tt.textContent !== title) tt.textContent = title;
  bar.classList.toggle('on', show);
  // a little later it fades in, like the bar in Spotify that rises with the scroll
  set('--gso', String(Math.round(Math.min(1, Math.max(0, (c.scrollTop - edge) / 64)) * 100) / 100));
  const pb = head.querySelector('.toolbar [data-playkey]');
  const on = !!(pb && player.playing && sourceActive(location.hash + '|' + pb.dataset.playkey));
  if (bar._on !== on) {
    bar._on = on;
    bar.querySelector('.gs-play').innerHTML = icon(on ? 'pause' : 'play');
  }
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-gsplay]')) return;
  $('#view .detail-head .toolbar .btn.primary, #view .detail-head .toolbar .playcircle')?.click();
});

// ---------- tooltips like Spotify's: a small dark box under or over the control ----------
{
  let tip = null;
  let timer = 0;
  const hide = () => {
    clearTimeout(timer);
    tip?.remove();
    tip = null;
  };
  document.addEventListener('mouseover', (e) => {
    if (!gOn() || matchMedia('(hover: none)').matches) return;
    const el = e.target.closest?.('.titlebar [title], .player [title], .gpanel [title], .glib-head [title], .side-pl[title], .detail-head .toolbar [title]');
    if (!el) return;
    if (el._gt === undefined) {
      el._gt = el.getAttribute('title');
      el.removeAttribute('title');
      el.setAttribute('aria-label', el._gt);
    }
    hide();
    if (!el._gt) return;
    timer = setTimeout(() => {
      tip = document.createElement('div');
      tip.className = 'gtip';
      tip.textContent = el._gt;
      document.body.appendChild(tip);
      const r = el.getBoundingClientRect();
      const side = el.closest('.side-pl') && document.documentElement.classList.contains('glib-min');
      let x = side ? r.right + 8 : r.left + r.width / 2 - tip.offsetWidth / 2;
      let y = side ? r.top + r.height / 2 - tip.offsetHeight / 2 : el.closest('.player') ? r.top - tip.offsetHeight - 8 : r.bottom + 8;
      tip.style.left = Math.max(8, Math.min(x, innerWidth - tip.offsetWidth - 8)) + 'px';
      tip.style.top = Math.max(8, y) + 'px';
    }, 450);
    el.addEventListener('mouseleave', hide, { once: true });
  });
  document.addEventListener('mousedown', hide, true);
}

// ---------- "What's New": the bell at the top ----------
// a custom app of Spicetify (Marketplace included): its own page, drawn by the app after the page is on screen
views.spice = async (params, id) => {
  if (!spiceOn()) return { redirect: '#/home' };
  await spiceBoot();
  if (!spiceMod) return { redirect: '#/home' };
  let name = '';
  try { name = decodeURIComponent(id || ''); } catch {}
  return `<section class="spice-app" data-app="${esc(name)}"></section>`;
};
views.gnew = async () => {
  const [lib, fol] = await Promise.all([get('/api/library').catch(() => ({})), loadFollows().catch(() => [])]);
  const albums = (lib.albums || []).slice().sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 24);
  let html = `<h1 class="gnew-h">${t('gWhatsNew')}</h1><p class="muted gnew-p">${t('gWhatsNewHint')}</p>`;
  const recent = await recentForHome();
  if (albums.length) html += section(t('newAlbums') !== 'newAlbums' ? t('newAlbums') : t('albums'), `<div class="cards">${albums.map((a) => `<a class="card" href="${albumHref(a.album || a.name, a.artist)}">${coverImg(a.cover_id, 'lg')}<div class="c-title">${esc(a.album || a.name || '')}</div><div class="c-sub">${esc(a.artist || '')}</div></a>`).join('')}</div>`);
  if (fol?.length) html += section(t('followedArtists'), artistCards(fol.map(followCard), true));
  if (recent.length) html += section(t('recent'), trackCards(recent, 'gnewrecent'), `<a class="link" href="#/recent">${t('showAll')}</a>`);
  if (!albums.length && !fol?.length && !recent.length) html += `<div class="emptystate">${icon('bell', 'big')}<p>${t('empty')}</p></div>`;
  return html;
};

// ---------- Miniplayer: a small window with the cover, it stays on top ----------
let gMini = null; // { win, el }
async function gMiniOpen() {
  if (gMini) return gMiniClose();
  const el = document.createElement('div');
  el.className = 'gmini';
  el.innerHTML = `<div class="gm-bg"></div><div class="gm-cover"></div>
    <div class="gam-top"><button class="gm-b" data-gm="set" title="${t('gMiniSettings')}">${icon('more')}</button><button class="gm-b" data-gm="close" title="${t('gMiniClose')}">${icon('close')}</button></div>
    <div class="gm-ctl"><button class="gm-b" data-gm="prev">${icon('prev')}</button><button class="gm-b gm-pp" data-gm="toggle">${icon('play')}</button><button class="gm-b" data-gm="next">${icon('next')}</button></div>
    <div class="gm-foot"><div class="gm-txt"><b></b><small></small></div><button class="gm-b gm-like like" data-gm="like">${icon('heart')}</button></div>
    <div class="gm-q"></div>
    <div class="gm-bar"><i></i></div>`;
  let win = null;
  if (window.documentPictureInPicture?.requestWindow) {
    try {
      win = await documentPictureInPicture.requestWindow({ width: 320, height: 320 });
      for (const s of document.querySelectorAll('link[rel="stylesheet"], style')) win.document.head.appendChild(s.cloneNode(true));
      win.document.documentElement.dataset.theme = 'green';
      win.document.body.className = 'gmini-win';
      win.document.body.appendChild(el);
      win.addEventListener('pagehide', () => {
        gMini = null;
        $('[data-gmini]')?.classList.remove('on');
      });
    } catch {
      win = null;
    }
  }
  if (!win) {
    el.classList.add('float');
    document.body.appendChild(el);
    // drag it anywhere in the window
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, .gm-bar, .gm-set')) return;
      const r = el.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      const mv = (ev) => {
        el.style.left = Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx)) + 'px';
        el.style.top = Math.max(0, Math.min(innerHeight - r.height, ev.clientY - dy)) + 'px';
        el.style.right = el.style.bottom = 'auto';
      };
      const up = () => removeEventListener('pointermove', mv);
      addEventListener('pointermove', mv);
      addEventListener('pointerup', up, { once: true });
    });
  }
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-gm]');
    if (!b) return;
    const a = b.dataset.gm;
    if (a === 'close') return gMiniClose();
    if (a === 'set') return gMiniSettings(el);
    if (a === 'toggle') player.toggle();
    else if (a === 'next') player.next();
    else if (a === 'prev') player.prev();
    else if (a === 'like' && player.current) toggleLike(player.current);
  });
  el.querySelector('.gm-bar').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const d = player.current?.duration || 0;
    if (d) player.seek(((e.clientX - r.left) / r.width) * d);
  });
  gMini = { win, el };
  $('[data-gmini]')?.classList.add('on');
  gMiniPaint();
}
function gMiniClose() {
  if (!gMini) return;
  if (gMini.win) gMini.win.close();
  else gMini.el.remove();
  gMini = null;
  $('[data-gmini]')?.classList.remove('on');
}
function gMiniSettings(el) {
  if (el.querySelector('.gm-set')) return;
  const sw = (k, on) => `<label class="switch"><input type="checkbox" data-gms="${k}" ${on ? 'checked' : ''}><span></span></label>`;
  el.insertAdjacentHTML('beforeend', `<div class="gm-set"><div class="gm-card"><h3>${t('gMiniSet')}</h3>
    <div class="gm-row"><span>${t('gMiniBg')}</span>${sw('bg', prefs.gMiniBg !== false)}</div>
    <div class="gm-row"><span>${t('gMiniQueue')}</span>${sw('queue', !!prefs.gMiniQueue)}</div>
    <button class="gm-done" data-gmdone>${t('done')}</button></div></div>`);
  const set = el.querySelector('.gm-set');
  set.addEventListener('change', (e) => {
    const k = e.target.dataset.gms;
    if (k === 'bg') prefs.gMiniBg = e.target.checked;
    if (k === 'queue') prefs.gMiniQueue = e.target.checked;
    savePrefs();
    gMiniPaint();
  });
  set.addEventListener('click', (e) => {
    if (e.target.closest('[data-gmdone]') || e.target === set) set.remove();
  });
}
function gMiniPaint() {
  if (!gMini) return;
  const el = gMini.el;
  const tr = player.current;
  el.querySelector('.gm-cover').innerHTML = tr ? coverImg(tr.id, 'xl') : '';
  el.querySelector('.gm-txt b').textContent = tr?.title || t('nothingPlaying');
  el.querySelector('.gm-txt small').textContent = tr ? artistName(tr) : '';
  el.querySelector('.gm-pp').innerHTML = icon(player.playing ? 'pause' : 'play');
  el.querySelector('.gm-like').classList.toggle('on', !!(tr && (tr.liked || extLikes.has(tr.id))));
  el.classList.toggle('nobg', prefs.gMiniBg === false);
  const rs = getComputedStyle(document.documentElement);
  el.style.setProperty('--gm-bg', rs.getPropertyValue('--dyn-bg') || '#333');
  // the mini player can live in its own window (picture in picture): it takes both accents along
  for (const k of ['--accent', '--accent-ink', '--like']) el.style.setProperty(k, rs.getPropertyValue(k));
  const q = el.querySelector('.gm-q');
  el.classList.toggle('withq', !!prefs.gMiniQueue);
  q.innerHTML = prefs.gMiniQueue
    ? player.queue.slice(player.index + 1, player.index + 6).map((x, i) => `<button class="gm-qr" data-gmj="${player.index + 1 + i}">${coverImg(x.id, 'xs')}<span><b>${esc(x.title)}</b><small>${esc(artistName(x))}</small></span></button>`).join('')
    : '';
  q.onclick = (e) => {
    const b = e.target.closest('[data-gmj]');
    if (b) player.jump(Number(b.dataset.gmj));
  };
  gMiniTime(true);
}
function gMiniTime() {
  if (!gMini) return;
  const d = player.current?.duration || 0;
  gMini.el.querySelector('.gm-bar i').style.width = d ? Math.min(100, (player.position / d) * 100) + '%' : '0';
}

// ---------- wire it up once the player exists ----------
function gBind() {
  if (gBind.done || typeof player === 'undefined') return;
  gBind.done = true;
  player.addEventListener('time', gTime);
  player.addEventListener('playing', () => {
    gMiniPaint();
    gSticky();
  });
}

function buildShell() {
  const nav = (key, ic, label) => `<a href="#/${key}" data-nav="${key}">${icon(ic)}<span>${label}</span></a>`;
  const frameless = !!window.musikDesktop?.frameless;
  document.documentElement.classList.toggle('frameless', frameless);
  // macOS: the system's own window buttons sit in the bar on the left, the app draws none
  const macWin = frameless && !!window.musikDesktop?.mac;
  document.documentElement.classList.toggle('macwin', macWin);
  // Linux app drawing without a graphics card: Liquid Glass leaves out what costs most there (style.css, html.nogpu)
  document.documentElement.classList.toggle('nogpu', window.musikDesktop?.gpu === false);
  $('#app').innerHTML = `
  ${`<div class="titlebar${frameless ? '' : ' tb-web'}" data-drag>
    <div class="tb-left"><button class="tb-more gonly" data-appmenu title="${t('gAppMenu')}">${icon('more')}</button><a class="tb-logo home-logo" href="#/home" title="${t('home')}" aria-label="${t('home')}"><span class="brandmark" aria-hidden="true"></span></a><button class="tb-btn" data-hist="-1" title="${t('back')}">${icon('back')}</button><button class="tb-btn fwd" data-hist="1" title="${t('forward')}">${icon('back')}</button></div>
    <div class="tb-mid"><a class="tb-home" href="#/home" title="${t('home')}">${icon('home')}</a><label class="tb-search">${icon('search')}<input id="tbq" type="search" placeholder="${t('tbSearch')}" autocomplete="off" spellcheck="false"><a class="tb-browse gonly" href="#/search" title="${t('gBrowse')}">${icon('browse')}</a></label></div>
    <div class="tb-right">${discordBtn('tb-discord')}<a class="tb-icon gonly" href="#/gnew" title="${t('gWhatsNew')}">${icon('bell')}</a><button class="tb-icon gonly" data-gpanel="friends" title="${t('gFriends')}">${icon('friends')}</button><button class="tb-avatar" data-profile title="${t('profile')}">${avatarInner()}</button>
      ${frameless && !macWin ? `<button class="tb-win" data-win="min" title="${t('minimize')}"><svg viewBox="0 0 10 10"><path d="M1 5h8"/></svg></button>
      <button class="tb-win" data-win="max" title="${t('maximize')}"><svg viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7"/></svg></button>
      <button class="tb-win close" data-win="close" title="${t('close')}"><svg viewBox="0 0 10 10"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/></svg></button>` : ''}</div>
  </div>`}
  <div class="shell">
    <aside class="side">
      <div class="side-top"><button class="icon-btn" data-settings title="${t('settings')}">${icon('gear')}</button><a class="logo home-logo" href="#/home" title="${t('home')}"><span class="brandmark" aria-hidden="true"></span><span class="wordmark" role="img" aria-label="Streyn"></span></a>${discordBtn('side-discord')}</div>
      <nav class="side-nav">${nav('home', 'home', t('home'))}${nav('search', 'search', t('search'))}${nav('library', 'library', t('library'))}${nav('likes', 'heart', t('likes'))}${nav('queue', 'queue', t('queue'))}</nav>
      <div class="side-head">${t('playlists')}<button class="icon-btn sm" data-newpl title="${t('plusTitle')}" aria-haspopup="menu">${icon('plus')}</button></div>
      <div class="glib-head gonly"><button class="glib-tog" data-glibmin title="${t(gLibFolded() ? 'gShowLib' : 'gHideLib')}">${icon('libside', 'gl-min')}${icon('libopen', 'gl-max')}<span>${t('gLibrary')}</span></button><button class="glib-create" data-gcreate title="${t('gCreate')}">${icon('plus')}<span>${t('gCreate')}</span></button><a class="icon-btn glib-open" href="#/library" title="${t('gOpenLib')}">${icon('gexpand')}</a></div>
      <div class="glib-chips gonly"><button class="chip" data-glibchip="playlist">${t('gChipPl')}</button><button class="chip" data-glibchip="album">${t('gChipAl')}</button><button class="chip" data-glibchip="artist">${t('gChipAr')}</button><button class="chip" data-glibchip="podcast">${t('gChipPod')}</button></div>
      <div id="side-playlists" class="side-pls"></div>
    </aside>
    <header class="topbar"><button class="icon-btn" data-settings title="${t('settings')}">${icon('gear')}</button><a class="logo home-logo" href="#/home" title="${t('home')}"><span class="brandmark" aria-hidden="true"></span><span class="wordmark" role="img" aria-label="Streyn"></span></a><a class="icon-btn" href="#/queue" title="${t('queue')}">${icon('queue')}</a></header>
    <main id="content">${offlineMode ? `<div class="offbar">${icon('download')}<span id="offbar-text"><b>${t('offMode')}</b> ${t('offModeHint')}</span><button class="btn sm" data-goonline>${t('goOnline')}</button></div>` : ''}<div id="view"></div></main>
    <aside id="gpanel" class="gpanel" aria-label="${t('gNpv')}"></aside>
    <footer id="player" class="player idle">
      <div id="mini-progress"><i></i></div>
      <div class="np" id="mini">
        <div id="np-cover"></div>
        <div class="np-text"><div id="np-title" class="title"></div><div id="np-artist" class="sub"></div><div class="np-dev" data-devsheet hidden></div></div>
        <button class="icon-btn mobile-only devbtn" data-devsheet title="${t('devConnect')}">${icon('devices')}</button>
        <button class="icon-btn like" data-act="like" title="${t('like')}">${icon('heart')}</button>
        <button class="icon-btn mobile-only" data-act="toggle">${icon('play')}</button>
        <button class="icon-btn mobile-only music-only" data-act="next">${icon('next')}</button>
        <button class="icon-btn mobile-only pod-only" data-act="fwd15" title="${t('podFwd')}">${icon('fwd15')}</button>
      </div>
      <div class="controls desktop-only">
        <div class="buttons">
          <button class="icon-btn music-only" data-act="shuffle" title="${t('shuffle')}">${icon('shuffle')}</button>
          <button class="icon-btn pod-only speedbtn" data-act="speed" title="${t('podSpeed')}">1×</button>
          <button class="icon-btn music-only" data-act="prev" title="${t('prev')}">${icon('prev')}</button>
          <button class="icon-btn pod-only" data-act="back15" title="${t('podBack')}">${icon('back15')}</button>
          <button class="playpause" data-act="toggle">${icon('play')}</button>
          <button class="icon-btn music-only" data-act="next" title="${t('next')}">${icon('next')}</button>
          <button class="icon-btn pod-only" data-act="fwd15" title="${t('podFwd')}">${icon('fwd15')}</button>
          <button class="icon-btn music-only" data-act="repeat" title="${t('repeat')}">${icon('repeat')}</button>
          <button class="icon-btn pod-only" data-act="sleep" title="${t('podSleep')}">${icon('moon')}</button>
        </div>
        <div class="timeline"><span class="t-pos">0:00</span><input class="seek" type="range" min="0" max="1" step="0.1" value="0"><span class="t-dur">0:00</span></div>
      </div>
      <div class="extra desktop-only">
        <button class="icon-btn" data-act="viz" title="${t('viz')}">${icon('viz')}</button>
        <button class="icon-btn ponly" data-gpanel="np" title="${t('gNpv')}">${icon('npv')}</button>
        <button class="icon-btn" data-act="lyrics" title="${t('lyrics')}">${icon('lyrics')}</button>
        <button class="icon-btn" data-act="queue" title="${t('queue')}">${icon('queue')}</button>
        <button class="icon-btn devbtn" data-devsheet title="${t('devConnect')}">${icon('devices')}</button>
        <button class="icon-btn" data-act="mute" title="${t('volume')}">${icon('volume')}</button>
        <input id="vol" class="vol" type="range" min="0" max="1" step="0.01" value="1">
        <button class="icon-btn gonly" data-gmini title="${t('gMini')}">${icon('pip')}</button>
        <button class="icon-btn gonly" data-gfull title="${t('gFull')}">${icon('fullscreen')}</button>
      </div>
    </footer>
    <div class="gconnect gonly" hidden>${icon('speaker')}<span></span></div>
    <nav class="bottomnav"><i class="navblob"></i>${nav('home', 'home', t('home'))}${nav('search', 'search', t('search'))}${nav('library', 'library', t('library'))}</nav>
    <a class="navsearch" href="#/search" data-navs aria-label="${t('search')}" title="${t('search')}">${icon('search')}</a>
  </div>
  <div id="fs" class="fs">
    <div class="fs-top"><button class="icon-btn" data-act="close-fs">${icon('down')}</button><span class="muted small">${t('nowPlaying')}</span><span class="fs-topr"><button class="icon-btn" data-act="chill" id="fs-chill" title="${t('chill')}" ${chillOn() ? '' : 'hidden'}>${icon('expand')}</button><button class="icon-btn" data-act="menu">${icon('more')}</button></span></div>
    <div id="fs-cover" class="fs-cover"></div>
    <div class="fs-meta"><div><div id="fs-title" class="title"></div><div id="fs-artist" class="sub"></div></div><span class="fs-acts"><button class="icon-btn" data-act="share" title="${t('share')}" aria-label="${t('share')}">${icon('share')}</button><button class="icon-btn like" data-act="like">${icon('heart')}</button></span></div>
    <div class="timeline"><input class="seek" type="range" min="0" max="1" step="0.1" value="0"><div class="times"><span class="t-pos">0:00</span><span class="t-dur">0:00</span></div></div>
    <div class="fs-buttons">
      <button class="icon-btn music-only" data-act="shuffle">${icon('shuffle')}</button>
      <button class="icon-btn pod-only speedbtn" data-act="speed" title="${t('podSpeed')}">1×</button>
      <button class="icon-btn lg music-only" data-act="prev">${icon('prev')}</button>
      <button class="icon-btn lg pod-only" data-act="back15" title="${t('podBack')}">${icon('back15')}</button>
      <button class="playpause xl" data-act="toggle">${icon('play')}</button>
      <button class="icon-btn lg music-only" data-act="next">${icon('next')}</button>
      <button class="icon-btn lg pod-only" data-act="fwd15" title="${t('podFwd')}">${icon('fwd15')}</button>
      <button class="icon-btn music-only" data-act="repeat">${icon('repeat')}</button>
      <button class="icon-btn pod-only" data-act="sleep" title="${t('podSleep')}">${icon('moon')}</button>
    </div>
    <button class="fs-dev" data-devsheet>${icon('devices')}<span></span></button>
    <div class="fs-bottom"><button class="btn ghost" data-act="viz">${icon('viz')}${t('viz')}</button><button class="btn ghost" data-act="lyrics">${icon('lyrics')}${t('lyrics')}</button><button class="btn ghost" data-act="queue">${icon('queue')}${t('queue')}</button></div>
    <div id="fs-queue" class="fs-queue"></div>
    <div id="fs-lyrics" class="fs-queue fs-lyrics"><div class="lyrbody"></div></div>
  </div>
  <div id="scrim" class="scrim"></div>
  <aside id="settings" class="settings" role="dialog" aria-label="${t('settings')}" inert><div class="set-top"><div class="set-head"><button class="icon-btn" data-closesettings title="${t('close')}">${icon('back')}</button><h2>${t('settings')}</h2></div><div class="searchbar set-search">${icon('search')}<input id="setq" type="search" placeholder="${t('settingsSearch')}" autocomplete="off"></div><nav id="setnav" class="setnav"></nav></div><div id="settings-body"></div><div id="setsub" class="set-sub" hidden></div></aside>`;
  if (player) {
    renderPlayer();
    renderState();
  }
  renderSidebarPlaylists();
  paintDevice();
  watchFsCover();
  gSync();
  // Spicetify: buttons of extensions and the links of custom apps go back into the new shell
  spiceMod?.reattach();
  // the full player was built anew (e.g. other language): the display opens it again
  if (player && isDisplay()) {
    dispSig = '';
    dispSync();
  }
  // a new #fs: the classes on <html> that stand for it follow at once (the setup tour class stays until render puts the
  // page back, or the app around the tour would flash up meanwhile)
  fsButtons();
}

// offline with nothing downloaded: keep the normal app, but say so in the bar
async function offlineEmptyNote() {
  const pls = await api('GET', '/api/playlists').catch(() => null);
  const el = document.getElementById('offbar-text');
  if (!el || !Array.isArray(pls) || pls.length) return;
  el.innerHTML = `<b>${t('offMode')}</b> ${t('offEmpty')}`;
  el.closest('.offbar')?.classList.add('empty');
}

/** The last session came back after a start: its page name for the play buttons and the queue panel. */
function restoredSession(ok) {
  if (!ok) return;
  const m = player.meta || {};
  if (m.src?.key) playSrc = { key: m.src.key, queue: player.queue, name: m.src.name || '' };
  if (m.g) gCtx = { queue: player.queue, name: m.g };
  renderPlayer();
  paintPlayButtons();
}

function startApp() {
  document.body.classList.remove('auth');
  document.documentElement.classList.add('in-app');
  // the apps' own Tailscale connection: set up once in the background while the server is reachable
  if (!offlineMode) setTimeout(() => api('GET', '/api/info', undefined, { token: null, timeout: 6000 }).then(maybeEnroll).catch(() => {}), 6000);
  if (!player) {
    // seen through the remote control: while another device of the account is steered, the player shows and steers that one
    player = remoteWrap(new Player());
    player.autoplay = prefs.autoplay;
    player.setVolume(prefs.volume ?? 1);
    if (prefs.eq) player.setEq(prefs.eq);
    player.setOptions(playOptions());
    buildShell();
    bindPlayer();
    // like Spotify: after the app was closed completely it still knows the song, the position and the queue
    player.sessionMeta = () => ({
      src: playSrc.queue === player.queue && playSrc.key ? { key: playSrc.key, name: playSrc.name || '' } : null,
      g: gCtx.queue === player.queue ? gCtx.name || '' : ''
    });
    player.restoreSession(conn.server || location.origin, restoredSession);
  } else {
    buildShell();
    player.restoreSession(conn.server || location.origin, restoredSession);
  }
  renderPlayer();
  carAuth();
  dispSync();
  spiceBoot();
  if (offlineMode) offlineEmptyNote();
  loadSettings()
    .then(async () => {
      // the playlists in the sidebar in the order kept in the account
      if (settings.plOrder?.length) renderSidebarPlaylists();
      if (SMODES.includes(settings.searchIn)) prefs.searchIn = settings.searchIn;
      if (Array.isArray(settings.cols)) prefs.cols = settings.cols;
      // the account's language wins, so it survives reinstalls and other addresses (home / on the go)
      if (settings.langChosen && (settings.lang === 'de' || settings.lang === 'en') && settings.lang !== prefs.lang && !nativeLang) {
        prefs.lang = settings.lang;
        prefs.langChosen = true;
        savePrefs();
        try {
          window.MusikAndroid?.setLang?.(prefs.lang);
        } catch {}
        applyPrefs();
        buildShell();
      } else if (!settings.langChosen && prefs.langChosen) saveSettings({ lang: prefs.lang, langChosen: true }).catch(() => {});
      await spotify.finishLogin().catch(() => false);
      loadExtLikes().then(() => renderPlayer());
      setTimeout(() => autoUpdateCheck(), 4000);
      setTimeout(() => updateFlow().catch(() => {}), 1500);
      // only an account whose settings were read can be new: a failed load must not start the setup again
      if (settingsReady() && !settings.setupDone && !state.joined && !/^#\/(welcome|join)\b/.test(location.hash) && !['welcome', 'join'].includes(state.route)) go('#/welcome');
      else render();
    })
    .catch(() => render());
  get('/api/me')
    .then((u) => {
      conn.user = u;
      saveConn();
      paintAvatars();
    })
    .catch(() => {});
}

setUnauthorizedHandler(() => {
  if (conn.token) logout();
});

async function boot() {
  // an invitation from a public link hands over the new session: #/join/<token>?auth=<session>
  const handoff = location.hash.match(/[?&]auth=([0-9a-f]{64})/);
  if (handoff) {
    conn.token = handoff[1];
    conn.server = location.origin;
    conn.user = null;
    saveConn();
    history.replaceState(null, '', location.pathname + location.hash.replace(/[?&]auth=[0-9a-f]{64}/, ''));
  }
  // fast start: who am I is asked at the same time as the check of the server
  const meEarly = conn.server && conn.token && conn.server === location.origin ? api('GET', '/api/me', undefined, { timeout: 8000 }) : null;
  meEarly?.catch(() => {});
  sameOrigin = await detectSameOrigin();
  if (sameOrigin) conn.server = sameOrigin;
  if (sameOrigin) {
    const info = sameInfo || (await api('GET', '/api/info', undefined, { token: null, timeout: 4000 }).catch(() => null));
    if (info?.offline) {
      offlineMode = true;
      document.documentElement.classList.add('offline-mode');
      if (!conn.token) {
        const s = await api('POST', '/api/offline/session', {}, { token: null }).catch(() => null);
        if (s?.token) Object.assign(conn, { token: s.token, user: s.user });
        saveConn();
      }
    }
  }
  if (conn.server && conn.token) {
    try {
      conn.user = await (meEarly && !offlineMode ? meEarly : api('GET', '/api/me', undefined, { timeout: 8000 }));
      saveConn();
      return startApp();
    } catch (e) {
      if (e.status !== 401) return showLogin(t('serverUnreachable'));
      conn.token = null;
      saveConn();
      carAuth();
    }
  }
  showLogin();
}

// the loading animation of index.html fades once the app (or the sign-in) stands
boot().finally(() => {
  window.__streynUp = true;
  const b = document.getElementById('boot');
  if (!b) return;
  b.classList.add('out');
  setTimeout(() => b.remove(), 400);
});

// ---------- side bars that can be dragged wider or narrower with the mouse (PC and browser, every theme), like Spotify ----------
const RSZ = { side: [180, 420], gside: [280, 560], gpanel: [280, 560] };
function rszApply() {
  const root = document.documentElement.style;
  const set = (k, v) => (v ? root.setProperty(k, v + 'px') : root.removeProperty(k));
  // a width saved in a wide window never takes more than its share of a narrow one
  const cap = (v, lo, share) => v && Math.round(Math.max(lo, Math.min(v, innerWidth * share)));
  set('--side', cap(prefs.sideW, RSZ.side[0], 0.3));
  // Green: the folded library keeps its 72 px strip
  set('--gside', gLibFolded() ? 0 : cap(prefs.gSideW, RSZ.gside[0], 0.4));
  set('--gpw', cap(prefs[panelWKey()], RSZ.gpanel[0], 0.4));
  rszPlace();
}
function rszHandles() {
  const shell = $('.shell');
  if (!shell) return null;
  let a = shell.querySelector(':scope > .rsz[data-rsz="side"]');
  if (!a) {
    for (const k of ['side', 'panel']) {
      const h = document.createElement('div');
      h.className = 'rsz';
      h.dataset.rsz = k;
      h.setAttribute('role', 'separator');
      h.setAttribute('aria-orientation', 'vertical');
      shell.appendChild(h);
    }
    a = shell.querySelector(':scope > .rsz[data-rsz="side"]');
    rszWatch(shell);
  }
  return { shell, side: a, panel: shell.querySelector(':scope > .rsz[data-rsz="panel"]') };
}
let rszRO = null;
function rszWatch(shell) {
  rszRO?.disconnect();
  if (!('ResizeObserver' in window)) return;
  rszRO = new ResizeObserver(() => rszPlace());
  [shell, $('.side'), $('#content'), $('#gpanel')].filter(Boolean).forEach((el) => rszRO.observe(el));
}
function rszPlace() {
  const h = rszHandles();
  if (!h) return;
  const wide = !phoneLayout();
  const s = h.shell.getBoundingClientRect();
  const side = $('.side')?.getBoundingClientRect();
  const main = $('#content')?.getBoundingClientRect();
  const pan = $('#gpanel')?.getBoundingClientRect();
  const put = (el, x, show, r) => {
    el.hidden = !show;
    if (!show) return;
    el.style.left = Math.round(x - s.left - 6) + 'px';
    el.style.top = Math.round(r.top - s.top) + 'px';
    el.style.height = Math.round(r.height) + 'px';
  };
  put(h.side, side && main ? (side.right + main.left) / 2 : 0, wide && side?.width > 0 && main, side);
  const panOpen = document.documentElement.classList.contains('gpanel-open') && pan?.width > 0;
  put(h.panel, pan && main ? (main.right + pan.left) / 2 : 0, wide && panOpen && main, pan);
}
document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest?.('.rsz');
  if (!h || e.button !== 0) return;
  e.preventDefault();
  const root = document.documentElement;
  const green = root.classList.contains('gdesk');
  const kind = h.dataset.rsz;
  const side = $('.side')?.getBoundingClientRect();
  const pan = $('#gpanel')?.getBoundingClientRect();
  root.classList.add('rsz-on');
  h.classList.add('on');
  h.setPointerCapture?.(e.pointerId);
  const move = (ev) => {
    if (kind === 'side') {
      const w = ev.clientX - side.left;
      if (green) {
        // narrower than the smallest size folds the library to its covers, pulling it out opens it again
        const min = w < RSZ.gside[0] - 80;
        if (min !== gLibFolded()) {
          prefs.gLibMin = min;
          gAutoMin = false;
          gSync();
        }
        if (!min) prefs.gSideW = Math.round(Math.min(Math.max(w, RSZ.gside[0]), Math.min(RSZ.gside[1], innerWidth * 0.4)));
      } else prefs.sideW = Math.round(Math.min(Math.max(w, RSZ.side[0]), RSZ.side[1]));
    } else {
      const w = pan.right - ev.clientX;
      prefs[panelWKey()] = Math.round(Math.min(Math.max(w, RSZ.gpanel[0]), Math.min(RSZ.gpanel[1], innerWidth * 0.4)));
    }
    rszApply();
  };
  const up = () => {
    root.classList.remove('rsz-on');
    h.classList.remove('on');
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
    savePrefs();
    rszPlace();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
});
// double click on the edge: back to the normal width
document.addEventListener('dblclick', (e) => {
  const h = e.target.closest?.('.rsz');
  if (!h) return;
  if (h.dataset.rsz === 'side') {
    delete prefs.sideW;
    delete prefs.gSideW;
    if (prefs.gLibMin) {
      prefs.gLibMin = false;
      gSync();
    }
  } else delete prefs[panelWKey()];
  savePrefs();
  rszApply();
});
addEventListener('resize', () => rszPlace());
new MutationObserver(() => requestAnimationFrame(rszApply)).observe($('#app'), { childList: true });
requestAnimationFrame(rszApply);

// ---------- card rows on a PC: one line that fits, "Show more" opens the rest in place ----------
// On a phone the rows stay a finger swipe. Wider screens show as many cards as fit, without sideways scrolling.
var openRows = new Set();
function rowKey(sec) {
  return `${state.route}|${sec.querySelector('.sec-head h2')?.textContent || ''}`;
}
// the same conditions as the CSS: a mouse screen wider than a phone, not Green
const FOLD_MQ = matchMedia('(min-width: 761px) and (hover: hover)');
const foldable = () => FOLD_MQ.matches && document.documentElement.dataset.theme !== 'green';
function fitRows(root = $('#view')) {
  for (const row of root?.querySelectorAll('.sec .cards.srow') || []) {
    const sec = row.closest('.sec');
    // one foldable row per section; nested sections fold on their own
    if (sec.querySelector('.cards.srow') !== row) continue;
    const cs = getComputedStyle(row);
    // the phone layout flows the cards in one swiping line: nothing to fold there
    const cols = !foldable() || cs.gridAutoFlow.startsWith('column') || cs.display !== 'grid' ? 0 : cs.gridTemplateColumns.split(' ').filter(Boolean).length;
    let over = 0, shown = 0;
    for (const c of row.children) {
      // cards a filter took out do not take a place in the line
      const out = c.hidden || c.classList.contains('gone');
      const hide = !out && cols > 0 && shown >= cols;
      if (!out) shown++;
      over += hide;
      if (c.classList.contains('over') !== hide) c.classList.toggle('over', hide);
    }
    const head = sec.querySelector('.sec-head');
    let btn = head?.querySelector('[data-secmore]');
    if (!over) {
      btn?.remove();
      sec.classList.remove('open');
      row.classList.remove('folded');
      continue;
    }
    const open = openRows.has(rowKey(sec));
    if (sec.classList.contains('open') !== open) sec.classList.toggle('open', open);
    if (row.classList.contains('folded') === open) row.classList.toggle('folded', !open);
    if (!btn && head) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'link sec-more';
      btn.dataset.secmore = '';
      // right after the title: a "Show all" link the head already has stays at the end, next to it
      const h2 = head.querySelector('h2');
      if (h2) h2.after(btn);
      else head.appendChild(btn);
    }
    const label = open ? t('showLess') : t('showMore');
    if (btn && btn.textContent !== label) btn.textContent = label;
    btn?.setAttribute('aria-expanded', String(open));
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-secmore]');
  if (!b) return;
  const sec = b.closest('.sec');
  const k = rowKey(sec);
  if (openRows.has(k)) openRows.delete(k);
  else openRows.add(k);
  fitRows(sec.parentElement);
});
// var: render() may call this before the module has run this far
var fitQ = 0, fitView = null, fitMO = null, fitRO = null;
/** Folds the rows of the page in the next frame; pages fill in late shelves after the first paint, those fold too. */
function fitSoon() {
  const view = $('#view');
  if (view && view !== fitView) {
    fitMO ||= new MutationObserver(() => fitSoon());
    fitMO.disconnect();
    fitMO.observe((fitView = view), { childList: true, subtree: true });
    // the sidebar, the queue or a side panel change the page's width without a window resize
    fitRO ||= typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitSoon()) : null;
    fitRO?.disconnect();
    fitRO?.observe(view);
  }
  if (!fitQ) fitQ = requestAnimationFrame(() => ((fitQ = 0), fitRows()));
}
addEventListener('resize', fitSoon);

// ---------- focus rings only for the keyboard: a click or tap never leaves a frame ----------
addEventListener('keydown', (e) => { if (e.key === 'Tab') document.documentElement.classList.add('kbd'); }, true);
addEventListener('pointerdown', () => document.documentElement.classList.remove('kbd'), true);

// ---------- sideways rows (settings categories, chips, filters, card rows) on a PC ----------
// Their scrollbar is hidden, so a mouse could not reach the end: the wheel and a mouse drag scroll them sideways.
{
  const hRow = (el) => {
    for (; el && el.nodeType === 1 && el !== document.body; el = el.parentElement) {
      if (el.scrollWidth - el.clientWidth < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') continue;
      // a page that really scrolls up and down keeps its normal wheel (a few px of glow overflow do not count)
      if (el.scrollHeight - el.clientHeight > 8 && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) return null;
      // rows with a visible scrollbar can already be used with the mouse
      if (el.offsetHeight - el.clientHeight - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth) > 1) return null;
      return el;
    }
    return null;
  };
  const maxX = (el) => el.scrollWidth - el.clientWidth;
  // only a mouse wheel (lines, 120 notches, or a big straight step); a touchpad keeps scrolling the page as before
  const mouseWheel = (e) => e.deltaMode !== 0 || (e.wheelDeltaY && Math.abs(e.wheelDeltaY) % 120 === 0) || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50);
  // the browser's own smooth scroll glides to one target; quick wheel turns add up instead of stuttering
  let glide = null;
  addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.defaultPrevented || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || !mouseWheel(e)) return;
    const el = hRow(e.target);
    if (!el) return;
    const d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1);
    const now = performance.now();
    if (!glide || glide.el !== el || now - glide.t > 700) glide = { el, to: el.scrollLeft }; // a smooth scroll is long over by then
    const to = Math.max(0, Math.min(maxX(el), glide.to + d));
    if (Math.abs(to - glide.to) < 1 && Math.abs(to - el.scrollLeft) < 1) return; // at the end: the page scrolls on
    e.preventDefault();
    glide.to = to;
    glide.t = now;
    el.scrollTo({ left: to, behavior: 'smooth' });
  }, { passive: false });
  // drag with the mouse like a finger; a real drag never counts as a click
  let drag = null, eatClick = false;
  const end = (wasDrag) => {
    if (!drag) return;
    if (drag.on) {
      if (wasDrag) {
        eatClick = true;
        setTimeout(() => (eatClick = false), 0);
      }
      document.documentElement.classList.remove('hdrag');
      drag.el.style.scrollSnapType = drag.snap;
    }
    drag = null;
  };
  addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest?.('input, textarea, select, [contenteditable], [draggable="true"]')) return;
    const el = hRow(e.target);
    if (el) drag = { el, x: e.clientX, left: el.scrollLeft, on: false };
  }, true);
  addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) return end(false); // released outside the window
    const dx = e.clientX - drag.x;
    if (!drag.on) {
      if (Math.abs(dx) < 6) return;
      drag.on = true;
      glide = null;
      drag.snap = drag.el.style.scrollSnapType;
      drag.el.style.scrollSnapType = 'none';
      document.documentElement.classList.add('hdrag');
      getSelection()?.removeAllRanges();
    }
    drag.el.scrollLeft = drag.left - dx;
  });
  addEventListener('pointerup', () => end(true));
  addEventListener('pointercancel', () => end(false));
  addEventListener('blur', () => end(false));
  addEventListener('click', (e) => {
    if (!eatClick) return;
    eatClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // pictures and links inside a row must not start the browser's own drag instead
  addEventListener('dragstart', (e) => {
    if (e.target.closest?.('[draggable="true"]')) return;
    if (hRow(e.target)) e.preventDefault();
  }, true);
  // chip rows fade out at the edge that still has more, instead of a hard cut through a button
  const FADE = '.setnav, .tabs, .smode, .sfilters, .sortrow, .relchips, .chips';
  const fade = (el) => {
    const m = maxX(el);
    const fl = el.scrollLeft > 1 ? '36px' : '0px', fr = m - el.scrollLeft > 1 ? '36px' : '0px';
    el.classList.toggle('hfade', m > 1);
    // the same value again is not written: it would restyle the row (this runs after every change on the page)
    if (el._fl !== fl) el.style.setProperty('--fl', (el._fl = fl));
    if (el._fr !== fr) el.style.setProperty('--fr', (el._fr = fr));
  };
  addEventListener('scroll', (e) => e.target.nodeType === 1 && e.target.matches?.(FADE) && fade(e.target), { capture: true, passive: true });
  let fq = 0;
  const fadeAll = () => { if (!fq) fq = requestAnimationFrame(() => { fq = 0; document.querySelectorAll(FADE).forEach(fade); }); };
  new MutationObserver(fadeAll).observe(document.body, { childList: true, subtree: true });
  addEventListener('resize', fadeAll);
  addEventListener('pointerover', (e) => { const r = e.target.closest?.(FADE); if (r) fade(r); }, { passive: true });
  fadeAll();
}
