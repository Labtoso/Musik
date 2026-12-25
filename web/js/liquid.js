// Liquid Glass motion, after Apple's material: glass that flexes and lights up from the finger when pressed,
// menus that grow out of the button that opened them and melt back into it, panes that materialise by bending
// the light more and more until they settle.
// Everything here only runs while the Liquid Glass theme is on.

const root = document.documentElement;
const on = () => root.dataset.theme === 'glass';
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const SPRING = 'linear(0, 0.009, 0.035 2.1%, 0.141 4.4%, 0.723 12.9%, 0.938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)';
// a softer spring for big shapes (menus, sheets): one small overshoot
const SOFT = 'linear(0, 0.017, 0.067 3.6%, 0.264 7.6%, 0.588 13.5%, 0.825 19.4%, 0.962 25.1%, 1.03 30.7%, 1.054 36.2%, 1.052 42%, 1.035 48.3%, 1.013 58.8%, 1.002 70.2%, 0.998 82.9%, 1)';
const easing = (e) => (CSS.supports('transition-timing-function', 'linear(0, 1)') ? e : 'cubic-bezier(0.3, 1.4, 0.5, 1)');

// ---------- press: the glass grows a little under the finger, glows from the touch point and stretches after it ----------
// small round controls grow most, wide buttons a little, big cards give way instead
const GROW = '.icon-btn, .playpause, .swatch, .chip, .tab, .seg button, .btn, .fs-dev, .cp-chip';
const SINK = '.card, .qt, .themeopt, .srccard';
const GLOW_ONLY = '.menu button, .side-nav a, .set-row .select';
const PRESS = `${GROW}, ${SINK}, ${GLOW_ONLY}`;
let press = null;
function glowIn(el, x, y) {
  const r = el.getBoundingClientRect();
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  // own tag names, so no rule of the app (".switch span", ".btn i") ever styles the glow
  const g = document.createElement('lg-glow');
  const d = Math.max(r.width, r.height) * 2.2;
  const i = document.createElement('lg-dot');
  i.style.cssText = `left:${x - r.left}px;top:${y - r.top}px;width:${d}px;height:${d}px`;
  g.appendChild(i);
  el.appendChild(g);
  return g;
}
function glowOut(g) {
  if (!g) return;
  g.classList.add('out');
  setTimeout(() => g.remove(), 520);
}
function pressStart(e) {
  if (!on() || e.button > 0) return;
  const el = e.target.closest?.(PRESS);
  if (!el || el.disabled) return;
  if (press) pressEnd();
  const r = el.getBoundingClientRect();
  const grow = el.matches(GROW), sink = el.matches(SINK);
  // the smaller the control, the more it swells, like a drop of water under a fingertip
  const s = sink ? 0.97 : grow ? (r.width <= 64 ? 1.16 : r.width <= 180 ? 1.08 : 1.04) : 1;
  press = { el, id: e.pointerId, x0: e.clientX, y0: e.clientY, s, w: r.width, glow: reduced() ? null : glowIn(el, e.clientX, e.clientY), moved: false };
  el.classList.remove('lg-rel');
  el.classList.add('lg-p');
  if (s !== 1 && !reduced()) el.style.scale = String(s);
}
function pressMove(e) {
  if (!press || e.pointerId !== press.id || reduced() || press.s === 1) return;
  // the glass follows the finger a little and stretches towards it, then snaps back when let go
  const dx = e.clientX - press.x0, dy = e.clientY - press.y0;
  if (Math.hypot(dx, dy) > 70) return pressEnd(); // scrolling, not pressing
  const lim = Math.min(8, press.w * 0.12);
  const tx = Math.max(-lim, Math.min(lim, dx * 0.22)), ty = Math.max(-lim, Math.min(lim, dy * 0.22));
  const st = Math.min(0.09, Math.abs(dx) / 260), sy = Math.min(0.09, Math.abs(dy) / 260);
  press.el.style.translate = `${tx.toFixed(1)}px ${ty.toFixed(1)}px`;
  press.el.style.scale = `${(press.s + st - sy * 0.5).toFixed(3)} ${(press.s + sy - st * 0.5).toFixed(3)}`;
  const i = press.glow?.firstChild;
  if (i) {
    const r = press.el.getBoundingClientRect();
    i.style.left = (e.clientX - r.left) / (press.s || 1) + 'px';
    i.style.top = (e.clientY - r.top) / (press.s || 1) + 'px';
  }
}
function pressEnd() {
  if (!press) return;
  const { el, glow } = press;
  press = null;
  glowOut(glow);
  el.classList.remove('lg-p');
  el.classList.add('lg-rel');
  el.style.scale = '';
  el.style.translate = '';
  setTimeout(() => el.classList.remove('lg-rel'), 700);
}
addEventListener('pointerdown', pressStart, { capture: true, passive: true });
addEventListener('pointermove', pressMove, { capture: true, passive: true });
// only the finger that pressed ends the press (a second finger lifting elsewhere does not)
const pointerEnd = (e) => e.pointerId === press?.id && pressEnd();
addEventListener('pointerup', pointerEnd, { capture: true, passive: true });
addEventListener('pointercancel', pointerEnd, { capture: true, passive: true });
addEventListener('blur', pressEnd);

// ---------- materialise: a pane appears by bending the light ever less until it is clear glass ----------
/** Animates the bend of the SVG lens `id` from `from` times its strength back to normal. */
export function lensSettle(id, from = 3, ms = 620) {
  if (!on() || reduced()) return;
  const f = document.getElementById(id);
  const maps = f ? [...f.querySelectorAll('feDisplacementMap')] : [];
  if (!maps.length) return;
  const base = maps.map((m) => Number(m.dataset.base || m.getAttribute('scale')));
  maps.forEach((m, i) => (m.dataset.base = base[i]));
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / ms);
    const k = 1 + (from - 1) * Math.pow(1 - p, 3);
    maps.forEach((m, i) => m.setAttribute('scale', (base[i] * k).toFixed(1)));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- menus grow out of their button and shrink back into it ----------
function rectOf(anchor) {
  if (!anchor) return null;
  if (anchor instanceof Element) {
    const r = anchor.getBoundingClientRect();
    return r.width ? { x: r.left, y: r.top, w: r.width, h: r.height, r: parseFloat(getComputedStyle(anchor).borderTopLeftRadius) || r.height / 2 } : null;
  }
  if (anchor.clientX != null) return { x: anchor.clientX - 14, y: anchor.clientY - 14, w: 28, h: 28, r: 14 };
  return null;
}
function morphFrames(el, a) {
  const m = el.getBoundingClientRect();
  const sx = Math.max(0.08, a.w / m.width), sy = Math.max(0.08, a.h / m.height);
  const dx = a.x + a.w / 2 - (m.left + m.width / 2), dy = a.y + a.h / 2 - (m.top + m.height / 2);
  const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 18;
  // the radius is counter-scaled so the small shape is as round as the button it comes from
  const rad = `${Math.min(a.r, a.w / 2) / sx}px / ${Math.min(a.r, a.h / 2) / sy}px`;
  return [
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, borderRadius: rad, opacity: 0.35, filter: 'blur(4px) brightness(1.35)' },
    { transform: 'none', borderRadius: `${r}px`, opacity: 1, filter: 'blur(0) brightness(1)' },
  ];
}
export function morphIn(el, anchor) {
  if (!on() || reduced()) return;
  const a = rectOf(anchor);
  if (!a) return;
  el.classList.add('lg-morph');
  // calm, like iOS: the menu grows from its button in one short, smooth move, no wobble, no stretching
  const m = el.getBoundingClientRect();
  const ox = Math.max(0, Math.min(m.width, a.x + a.w / 2 - m.left)), oy = Math.max(0, Math.min(m.height, a.y + a.h / 2 - m.top));
  el.style.transformOrigin = `${ox}px ${oy}px`;
  // one soft spring: it opens a touch past its size and settles, the fade is done before that
  const anim = el.animate([{ opacity: 0, transform: 'scale(0.78)' }, { opacity: 1, offset: 0.3 }, { opacity: 1, transform: 'none' }], { duration: 440, easing: easing(SOFT) });
  anim.onfinish = () => (el.style.transformOrigin = '');
  requestAnimationFrame(() => lensSettle('lg-menu', 1.8, 360));
}
/** Melts the menu back into its button. Resolves when the shape is gone; the element is removed by the caller. */
export function morphOut(el, anchor) {
  if (!on() || reduced() || !el.isConnected) return Promise.resolve();
  el.style.pointerEvents = 'none';
  const a = rectOf(anchor), m = el.getBoundingClientRect();
  if (a) el.style.transformOrigin = `${Math.max(0, Math.min(m.width, a.x + a.w / 2 - m.left))}px ${Math.max(0, Math.min(m.height, a.y + a.h / 2 - m.top))}px`;
  return el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.86)' }], { duration: 180, easing: 'cubic-bezier(0.4, 0, 0.8, 0.6)', fill: 'forwards' }).finished.catch(() => {});
}

// The tab bar stays full while scrolling, like in the standard theme (Sebastian 2026-11-17).

// ---------- the big player grows out of the mini player and shrinks back into it, like an iOS 26 sheet from its control ----------
let fsAnim = null;
/** Opens or closes the full-screen player `el` as a glass shape that grows from (or melts into) the mini player `from`. */
export function fsMorph(el, open, from) {
  // whatever happens next, a morph that is still running gives its styles back first
  fsStop(el);
  if (!on() || reduced() || !el || !from || typeof el.animate !== 'function') return;
  const r = from.getBoundingClientRect();
  if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight) return;
  const W = innerWidth, H = innerHeight;
  const rad = Math.min(parseFloat(getComputedStyle(from).borderTopLeftRadius) || 28, r.height / 2);
  const small = `inset(${r.top.toFixed(1)}px ${(W - r.right).toFixed(1)}px ${(H - r.bottom).toFixed(1)}px ${r.left.toFixed(1)}px round ${rad}px)`;
  const big = 'inset(0px 0px 0px 0px round 0px)';
  const frames = open
    ? [{ clipPath: small, opacity: 0.5 }, { opacity: 1, offset: 0.35 }, { clipPath: big, opacity: 1 }]
    : [{ clipPath: big, opacity: 1 }, { clipPath: small, opacity: 0.2 }];
  // a morph that is still running hands over cleanly, so its styles never stay behind
  let anim;
  try {
    // closing keeps its last frame until the styles are back, so the full-size player never flashes up for a frame
    anim = el.animate(frames, open ? { duration: 480, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' } : { duration: 340, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' });
  } catch {
    fsReset(el);
    return;
  }
  fsAnim = anim;
  // only once the animation runs: the slide of the other themes is held while the shape morphs, visibility stays on until the shape is gone
  el.style.transition = 'none';
  // a swipe that is running owns the transform
  if (!swiping(el)) el.style.transform = 'none';
  el.style.visibility = 'visible';
  anim.finished.then(() => {
    // a newer morph owns the styles now
    if (fsAnim !== anim) return;
    fsReset(el);
    anim.cancel();
    fsAnim = null;
  }, () => {});
  // the content inside settles a moment later, as if the glass had to fill first
  // a content animation that cannot start only loses its fade, the cleanup above is already in place
  try {
    if (open) for (const c of el.children) c.animate([{ opacity: 0, transform: 'translateY(26px) scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: 70, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)', fill: 'backwards' });
  } catch { /* the glass morph still runs */ }
}

// back to the theme's own state while transitions are still off, so the closed player does not slide out a second time
const swiping = (el) => el.classList.contains('dragging') || el.classList.contains('settling');

/** Ends a big player morph that is still running and gives the theme its own styles back (also when the next change is not animated). */
export function fsStop(el) {
  if (!fsAnim || !el) return;
  const anim = fsAnim;
  fsAnim = null;
  fsReset(el);
  anim.cancel();
}

function fsReset(el) {
  // a swipe that is running owns the transform: the swipe clears it when it ends
  if (!swiping(el)) el.style.transform = '';
  el.style.visibility = '';
  void el.offsetWidth;
  el.style.transition = '';
}

// ---------- a newly picked chip, tab or segment lands like a drop: it squashes, overshoots and settles ----------
const DROP = '.chip, .sf, .tab, .seg button';
addEventListener('click', (e) => {
  if (!on() || reduced()) return;
  const el = e.target.closest?.(DROP);
  if (!el) return;
  // the row is often drawn again on a click (a new page for a tab link), so look for the picked one by what it points at
  const href = el.getAttribute('href');
  const dat = [...el.attributes].find((x) => x.name.startsWith('data-'));
  const key = href ? `[href="${CSS.escape(href)}"]` : dat ? `[${dat.name}="${CSS.escape(dat.value)}"]` : null;
  let n = 0;
  const look = () => {
    const t = el.isConnected && el.classList.contains('on') ? el : key ? document.querySelector(`:is(${DROP}).on${key}`) : null;
    if (!t) return void (++n < 45 && requestAnimationFrame(look));
    t.animate([
      { scale: '1.12 0.9' },
      { scale: '0.96 1.05', offset: 0.45 },
      { scale: '1.01 0.99', offset: 0.75 },
      { scale: '1 1' },
    ], { duration: 460, easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)' });
  };
  requestAnimationFrame(look);
}, true);

// ---------- adaptive glass: it reads what lies under it and turns light over bright content, dark over dark ----------
// A few points along the middle of each bar are probed: a picture is averaged once (tiny canvas, cached per address),
// anything else gives the first background colour that is not see-through. Light from 0.6, dark below 0.45, so a bar
// over mixed content does not flicker. Runs after scrolling settles and after page changes, never per frame.
const ADAPT = ['.bottomnav', '.navsearch', '.player', '.toast'];
const imgLum = new Map();
const lumOf = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
function parseRgb(s) {
  const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+%?))?/.exec(s || '');
  if (!m) return null;
  const a = m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return { l: lumOf(+m[1], +m[2], +m[3]), a };
}
// a 16 x 16 thumbnail per picture, so the glass reads the part of the picture that lies under it, not its average
const TH = 16;
function thumbOf(img) {
  const key = img.currentSrc || img.src;
  if (!key || !img.complete || !img.naturalWidth) return null;
  if (imgLum.has(key)) {
    const hit = imgLum.get(key);
    imgLum.delete(key); // the most used pictures stay longest
    imgLum.set(key, hit);
    return hit;
  }
  let t = null;
  try {
    // a fresh canvas per picture: one picture from another server taints its canvas for good
    const cv = document.createElement('canvas');
    cv.width = cv.height = TH;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, TH, TH);
    const d = cx.getImageData(0, 0, TH, TH).data;
    t = new Float32Array(TH * TH);
    for (let i = 0; i < t.length; i++) t[i] = lumOf(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  } catch {} // a picture from another server without permission cannot be read: it does not count
  if (imgLum.size > 400) imgLum.delete(imgLum.keys().next().value); // the oldest picture goes first
  imgLum.set(key, t);
  return t;
}
function lumOfImg(img, x, y) {
  const t = thumbOf(img);
  if (!t) return null;
  // where the point falls in the picture, also for pictures cut to fill their box (object-fit: cover)
  const r = img.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  // where the point falls in the picture: cover cuts it to fill its box, contain / none leave a margin around it
  const fit = getComputedStyle(img).objectFit;
  const nw = img.naturalWidth, nh = img.naturalHeight;
  const sc = fit === 'cover' ? Math.max(r.width / nw, r.height / nh) : fit === 'contain' ? Math.min(r.width / nw, r.height / nh) : fit === 'none' ? 1 : fit === 'scale-down' ? Math.min(1, r.width / nw, r.height / nh) : 0;
  const dw = sc ? nw * sc : r.width, dh = sc ? nh * sc : r.height;
  const u = (x - r.left - (r.width - dw) / 2) / dw, v = (y - r.top - (r.height - dh) / 2) / dh;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null; // in the margin: what lies behind the picture counts
  const ix = Math.min(TH - 1, Math.floor(u * TH)), iy = Math.min(TH - 1, Math.floor(v * TH));
  return t[iy * TH + ix];
}
function lumAt(x, y, skip) {
  for (const el of document.elementsFromPoint(x, y)) {
    if (skip.some((s) => s === el || s.contains(el))) continue;
    if (el.tagName === 'IMG') {
      const l = lumOfImg(el, x, y);
      if (l != null) return l;
      continue;
    }
    const c = parseRgb(getComputedStyle(el).backgroundColor);
    if (c && c.a > 0.5) return c.l;
  }
  return null;
}
let adaptT = 0;
function adapt() {
  adaptT = 0;
  if (!on()) return;
  const bars = ADAPT.map((s) => document.querySelector(s)).filter((b) => b && b.offsetWidth && (!b.matches('.toast') || b.matches('.show')) && getComputedStyle(b).display !== 'none');
  const skip = [...bars, ...document.querySelectorAll('.menu, .modal-wrap, .devsheet-wrap, lg-glow')];
  // the search button and the tab bar are one group of glass (like the original): measured together, turned together
  const nav = bars.find((b) => b.matches('.bottomnav')), ns = bars.find((b) => b.matches('.navsearch'));
  const sets = [];
  for (const b of bars) {
    if (b === ns && nav) continue;
    const parts = b === nav && ns ? [nav, ns] : [b];
    const ls = [];
    for (const p of parts) {
      const r = p.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) continue;
      for (const f of [0.12, 0.3, 0.5, 0.7, 0.88]) for (const g of [0.3, 0.7]) {
        const l = lumAt(r.left + r.width * f, r.top + r.height * g, skip);
        if (l != null) ls.push(l);
      }
    }
    if (!ls.length) continue;
    const l = ls.reduce((a, v) => a + v, 0) / ls.length;
    const was = b.dataset.under;
    const next = l > 0.6 ? 'light' : l < 0.45 ? 'dark' : was || (root.dataset.mode === 'light' ? 'light' : 'dark');
    for (const p of parts) sets.push([p, next]);
  }
  // all reads first, then the writes: one style pass instead of one per bar
  for (const [p, next] of sets) if (p.dataset.under !== next) p.dataset.under = next;
}
let adaptAt = 0, adaptAt2 = 0;
export function adaptSoon(ms = 120) {
  // the earliest wish wins, and a later one never pushes it back; after a run, waiting wishes still get their own run
  const at = performance.now() + ms;
  if (adaptT && at >= adaptAt) return void (adaptAt2 = Math.max(adaptAt2, at));
  clearTimeout(adaptT);
  adaptAt = at;
  adaptT = setTimeout(() => requestAnimationFrame(() => {
    adapt();
    if (adaptAt2 > performance.now()) { const w = adaptAt2 - performance.now(); adaptAt2 = 0; adaptSoon(w); } else adaptAt2 = 0;
  }), ms);
}
addEventListener('scroll', () => adaptSoon(), { capture: true, passive: true });
addEventListener('resize', () => adaptSoon(200), { passive: true });
addEventListener('hashchange', () => adaptSoon(450));
// pictures that arrive late (load does not bubble and never reaches window, so the document catches it on the way down)
document.addEventListener('load', (e) => e.target?.tagName === 'IMG' && on() && adaptSoon(400), true);
new MutationObserver(() => {
  if (!on()) for (const s of ADAPT) document.querySelector(s)?.removeAttribute('data-under');
  else adaptSoon(300);
}).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-mode'] });
// a message that pops up reads what lies under it right away
const toastEl = document.getElementById('toast');
// measured once its entrance has settled (the rect of a toast still flying in is moved and scaled)
if (toastEl) new MutationObserver(() => on() && toastEl.classList.contains('show') && !toastEl.classList.contains('out') && adaptSoon(380)).observe(toastEl, { attributes: true, attributeFilter: ['class'] });
