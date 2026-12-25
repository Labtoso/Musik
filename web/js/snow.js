// Snow: one canvas over the app, loaded only while Settings → Snow is on.
// Calm on purpose: few soft flakes, capped frame rate, nothing while the page is hidden.
// The desktop app without GPU compositing (Settings → Hardware acceleration off, or no GPU) paints every frame on the
// CPU: there the snow runs at 14 fps with fewer flakes.
// Snow caps: a thin layer of snow lies on the top edge of the mini player and of a few large surfaces (the home hero,
// big covers on album/playlist pages). It builds up during the first half minute and is drawn on the same canvas.
const noGpu = () => window.musikDesktop?.gpu === false;
const FPS = 34, FPS_CPU = 14;
const step_ms = () => 1000 / (noGpu() ? FPS_CPU : FPS);
const DPR_MAX = 1.5;
const AREA_PER_FLAKE = 17000; // css px² per flake: about 75 on 1440×900, 20 on a phone
const MIN_FLAKES = 16;
const MAX_FLAKES = 90, MAX_FLAKES_CPU = 36;

let cv = null, ctx = null, sprite = null;
let flakes = [];
let w = 0, h = 0, dpr = 1;
let raf = 0, last = 0, acc = 0, clock = 0;
let reducedMq = null, modeObs = null, resizeT = 0;
// paused while something covers the whole screen (the chill room, the big player): see cover()
let covered = false;
let crystal = null;
// snow caps: surfaces whose top edge carries snow, re-measured on scroll/resize and every CAP_MS
const CAP_SEL = '#player, #view .hero, #view .detail-head > :first-child';
const CAP_MIN_W = 150, CAP_MS = 400, CAP_GROW_S = 30;
// while the page scrolls the caps hide (the flakes run at a capped frame rate and the caps would trail) and come back after this
const CAP_QUIET_MS = 160;
// floating layers that a cap's ridge (drawn a little above the edge) must never paint over
const CAP_OVER = '.menu, .msheet, .modal, .toast, .tip, [role="menu"], [role="dialog"]';
let caps = [], capAt = 0, capDirty = true, capTimer = 0, capSig = '', scrollAt = 0, quietT = 0, stillRaf = 0;

const rand = (a, b) => a + Math.random() * (b - a);

/** One flake: smaller ones are farther away, so they fall slower and are fainter. */
function flake(top) {
  const z = Math.random();
  const r = 0.7 + z * z * 2.3; // most flakes small, a few larger
  return {
    x: rand(0, w),
    y: top ? rand(-h, 0) : rand(0, h),
    r,
    vy: 10 + r * 9 + rand(0, 6),
    sway: rand(6, 18) * (0.5 + z * 0.5),
    freq: rand(0.25, 0.7),
    ph: rand(0, Math.PI * 2),
    a: 0.32 + z * 0.55,
    // the nearer, larger flakes are small six-armed crystals that turn slowly; the rest stay round dots
    star: r > 2.05,
    rot: rand(0, Math.PI * 2),
    vr: rand(-0.6, 0.6)
  };
}

const flakeRgb = () => (document.documentElement.dataset.mode === 'light' ? '130, 152, 188' : '255, 255, 255');

/** The two flake shapes are drawn once and reused: drawImage is cheaper than paths or gradients per flake. */
function makeSprite() {
  const rgb = flakeRgb();
  // round dot: a solid core with a short soft rim, so it reads crisp instead of blurry
  const s = 32;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grad.addColorStop(0, `rgba(${rgb}, 1)`);
  grad.addColorStop(0.42, `rgba(${rgb}, 0.95)`);
  grad.addColorStop(0.62, `rgba(${rgb}, 0.35)`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  sprite = c;
  // crystal: six arms with one pair of short side branches each
  const k = 48, m = k / 2, arm = k * 0.42;
  const cc = document.createElement('canvas');
  cc.width = cc.height = k;
  const x = cc.getContext('2d');
  x.strokeStyle = `rgba(${rgb}, 1)`;
  x.lineCap = 'round';
  x.lineWidth = 3.2;
  x.translate(m, m);
  for (let i = 0; i < 6; i++) {
    x.rotate(Math.PI / 3);
    x.beginPath();
    x.moveTo(0, 0);
    x.lineTo(0, -arm);
    x.moveTo(0, -arm * 0.55);
    x.lineTo(-arm * 0.24, -arm * 0.75);
    x.moveTo(0, -arm * 0.55);
    x.lineTo(arm * 0.24, -arm * 0.75);
    x.stroke();
  }
  x.fillStyle = `rgba(${rgb}, 1)`;
  x.beginPath();
  x.arc(0, 0, 3.4, 0, Math.PI * 2);
  x.fill();
  crystal = cc;
  capDirty = true;
}

function wanted() {
  const cpu = noGpu();
  return Math.max(MIN_FLAKES, Math.min(cpu ? MAX_FLAKES_CPU : MAX_FLAKES, Math.round((w * h) / (AREA_PER_FLAKE * (cpu ? 2 : 1)))));
}

function size() {
  if (!cv) return;
  capDirty = true;
  w = window.innerWidth;
  h = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const n = wanted();
  if (flakes.length > n) flakes.length = n;
  while (flakes.length < n) flakes.push(flake(false));
  for (const f of flakes) if (f.x > w) f.x = rand(0, w);
  if (reduced()) still();
}

const reduced = () => !!reducedMq?.matches;

function draw(n = flakes.length, k = 1) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    const f = flakes[i];
    const x = f.x + Math.sin(clock * f.freq + f.ph) * f.sway;
    ctx.globalAlpha = f.a * k;
    if (f.star) {
      const d = f.r * 5.2;
      const c = Math.cos(f.rot) * dpr, s = Math.sin(f.rot) * dpr;
      ctx.setTransform(c, s, -s, c, x * dpr, f.y * dpr);
      ctx.drawImage(crystal, -d / 2, -d / 2, d, d);
    } else {
      const d = f.r * 3.2; // the soft rim makes the visible dot about two thirds of this
      ctx.drawImage(sprite, x - d / 2, f.y - d / 2, d, d);
    }
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  drawCaps(reduced() ? 1 : Math.min(1, clock / CAP_GROW_S));
}

/** Small seeded random, so a surface keeps the same snow line between frames and re-measures. */
function seeded(n) {
  let t = n >>> 0 || 1;
  return () => {
    t = (t * 1664525 + 1013904223) >>> 0;
    return t / 4294967296;
  };
}

const CAP_PAD = 6; // room around a cap's picture for its soft shadow
const capTop = (phone) => (phone ? 11 : 13); // room above the edge for the lumps

/** The snow on one surface, drawn once into its own small picture (at device pixels) and reused every frame:
 *  rounded pillows of different widths sitting on a thin base layer, thinning out towards rounded corners,
 *  the end pillows curling a little over the corner, a few short drops hanging over the edge, a soft
 *  shade from white on top to cool blue below and a faint shadow under it. */
function capSprite(cw, radius, phone, light) {
  const rnd = seeded(Math.round(cw) * 31 + Math.round(radius));
  const peak = phone ? 4.2 : 5.2;
  const inset = Math.min(radius * 0.45, cw / 4);
  const x0 = inset, x1 = cw - inset, span = x1 - x0;
  const fade = Math.min(0.22, 54 / span);
  const env = (x) => {
    const t = Math.max(0, Math.min(1, (x - x0) / span));
    const e = Math.min(1, t / fade, (1 - t) / fade);
    return e * e * (3 - 2 * e);
  };
  const base = (x) => -(0.9 + peak * 0.35) * env(x);
  const path = new Path2D();
  const ridge = new Path2D();
  path.moveTo(x0 - 1.5, 0.6);
  path.quadraticCurveTo(x0 - 1.5, -1.2, x0 + 1.5, base(x0 + 1.5));
  ridge.moveTo(x0 + 1.5, base(x0 + 1.5));
  // pillows: uneven widths and heights, each a soft round hump between two dips
  let x = x0 + 1.5;
  while (x < x1 - 2) {
    const q = rnd();
    // mostly mid-sized pillows, now and then a long low drift or a small tuft
    const wd = Math.min(x1 - 1.5 - x, (phone ? 10 : 12) + q * q * (phone ? 60 : 84) + rnd() * 10);
    const nx = x + wd;
    const mid = x + wd * (0.4 + rnd() * 0.2);
    const hump = peak * (0.3 + rnd() * 0.7) * env(mid) * Math.min(1, wd / 26);
    const cy = Math.min(base(x), base(nx)) - hump * 2;
    path.quadraticCurveTo(mid, cy, nx, base(nx));
    ridge.quadraticCurveTo(mid, cy, nx, base(nx));
    x = nx;
  }
  path.quadraticCurveTo(x1 + 1.5, -1.2, x1 + 1.5, 0.6);
  // underside: a thin band over the edge with a few short rounded drops
  const drops = [];
  const nDrops = Math.round((span / 260) * rnd() + rnd() * 1.4);
  for (let i = 0; i < nDrops; i++) {
    const d = x0 + span * (0.15 + rnd() * 0.7);
    if (drops.every((o) => Math.abs(o - d) > 12)) drops.push(d); // drops too close would overlap
  }
  drops.sort((p, q) => q - p);
  const band = 3.4;
  path.lineTo(x1, band * env(x1));
  for (const d of drops) {
    const b = band * env(d), len = 2.2 + rnd() * 2.8, half = 1.6 + rnd() * 0.8;
    path.lineTo(d + half * 1.8, b);
    path.bezierCurveTo(d + half, b + len * 0.3, d + half, b + len, d, b + len);
    path.bezierCurveTo(d - half, b + len, d - half, b + len * 0.3, d - half * 1.8, b);
  }
  path.lineTo(x0, band * env(x0));
  path.closePath();

  const top = capTop(phone), bottom = 15;
  const c = document.createElement('canvas');
  c.width = Math.ceil((cw + CAP_PAD * 2) * dpr);
  c.height = Math.ceil((top + bottom) * dpr);
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, CAP_PAD * dpr, top * dpr);
  const grad = g.createLinearGradient(0, -peak * 1.6, 0, band + 4);
  if (light) {
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, '#f1f5fb');
    grad.addColorStop(1, '#d3deee');
  } else {
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, '#eef3f9');
    grad.addColorStop(1, '#c9d5e6');
  }
  g.shadowColor = light ? 'rgba(50, 70, 105, 0.28)' : 'rgba(0, 0, 0, 0.45)';
  g.shadowBlur = 3 * dpr;
  g.shadowOffsetY = 1 * dpr;
  g.fillStyle = grad;
  g.fill(path);
  g.shadowColor = 'transparent';
  // a fine cool line along the top, so the snow keeps its shape on white surfaces
  g.strokeStyle = light ? 'rgba(110, 135, 175, 0.42)' : 'rgba(255, 255, 255, 0.6)';
  g.lineWidth = 0.7;
  g.stroke(ridge);
  return { c, top, bottom, cw };
}

/** Finds the surfaces whose top edge is on screen and not hidden behind something else. */
function measureCaps() {
  capAt = performance.now();
  capDirty = false;
  const phone = w < 720;
  const light = document.documentElement.dataset.mode === 'light';
  const out = [];
  for (const el of document.querySelectorAll(CAP_SEL)) {
    const r = el.getBoundingClientRect();
    if (r.width < CAP_MIN_W || r.height < 40 || r.top < 8 || r.top > h - 4) continue;
    // the edge must be the top-most thing there (not under a sticky header, a sheet or a menu)
    let seen = 0;
    for (const fx of [0.2, 0.5, 0.8]) {
      const hit = document.elementFromPoint(r.left + r.width * fx, r.top + 3);
      if (hit && (hit === el || el.contains(hit))) seen++;
    }
    if (seen < 2) continue;
    // nothing floating (menu, sheet, tooltip) may sit right above the edge, where the ridge is drawn
    const above = document.elementFromPoint(r.left + r.width / 2, r.top - 2);
    if (above?.closest?.(CAP_OVER) && !el.contains(above)) continue;
    const rs = getComputedStyle(el).borderTopLeftRadius || '0';
    const radius = rs.endsWith('%') ? (parseFloat(rs) / 100) * r.width : parseFloat(rs) || 0;
    const key = `${Math.round(r.width)}|${Math.round(radius)}|${phone}|${light}|${dpr}`;
    const old = caps.find((c) => c.el === el && c.key === key);
    out.push({ el, key, x: r.left, y: r.top, pic: old ? old.pic : capSprite(Math.round(r.width), radius, phone, light) });
  }
  caps = out;
  const sig = out.map((c) => `${c.key}@${Math.round(c.x)},${Math.round(c.y)}`).join(';');
  const changed = sig !== capSig;
  capSig = sig;
  return changed;
}

function drawCaps(grow) {
  const now = performance.now();
  if (now - scrollAt < CAP_QUIET_MS) return;
  if (capDirty || now - capAt > CAP_MS) measureCaps();
  if (!caps.length || grow <= 0) return;
  for (const c of caps) {
    // grows from a thin dusting to the full layer: scaled up from the edge
    const p = c.pic;
    ctx.setTransform(1, 0, 0, 0.25 + 0.75 * grow, Math.round((c.x - CAP_PAD) * dpr), Math.round(c.y * dpr));
    ctx.drawImage(p.c, 0, -Math.round(p.top * dpr));
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/** Reduced motion: a few faint flakes that stay where they are. */
function still() {
  clock = 0;
  draw(Math.round(flakes.length / 2), 0.6);
}

function step(dt) {
  clock += dt;
  const wind = Math.sin(clock * 0.07) * 7 + Math.sin(clock * 0.023) * 4;
  for (const f of flakes) {
    f.y += f.vy * dt;
    f.rot += f.vr * dt;
    f.x += wind * dt * (0.4 + f.r * 0.25);
    if (f.y - f.r * 2 > h) {
      Object.assign(f, flake(true));
      f.y = -f.r * 4;
    }
    if (f.x < -20) f.x += w + 40;
    else if (f.x > w + 20) f.x -= w + 40;
  }
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  const el = now - last;
  last = now;
  acc += Math.min(el, 100);
  if (acc < step_ms()) return;
  const dt = acc / 1000;
  acc = 0;
  step(dt);
  draw();
}

function loop() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (!cv || document.hidden || reduced() || covered) return;
  last = performance.now();
  acc = 0;
  raf = requestAnimationFrame(frame);
}

function onResize() {
  capDirty = true;
  clearTimeout(resizeT);
  resizeT = setTimeout(size, 150);
}

/** Scrolling moves the surfaces: measure again with the next frame (or redraw right away when nothing moves). */
function onScroll() {
  capDirty = true;
  scrollAt = performance.now();
  if (!cv || raf || covered || !reduced()) return;
  // reduced motion: nothing redraws by itself, so hide the caps once and bring them back when the scrolling stops
  if (!stillRaf) stillRaf = requestAnimationFrame(() => {
    stillRaf = 0;
    still();
  });
  clearTimeout(quietT);
  quietT = setTimeout(still, CAP_QUIET_MS + 20);
}

/** The view changed (another page, a resized window): measure the surfaces again right away. */
function onMoved() {
  capDirty = true;
  if (cv && !raf && reduced() && !covered) still();
}

function onMotion() {
  flakes = [];
  size();
  loop();
}

export function start() {
  if (cv) return;
  clock = 0;
  capSig = '';
  cv = document.createElement('canvas');
  cv.id = 'snow';
  if (covered) cv.style.visibility = 'hidden';
  cv.setAttribute('aria-hidden', 'true');
  ctx = cv.getContext('2d');
  document.body.appendChild(cv);
  reducedMq = matchMedia('(prefers-reduced-motion: reduce)');
  reducedMq.addEventListener?.('change', onMotion);
  makeSprite();
  modeObs = new MutationObserver(() => {
    makeSprite();
    if (reduced()) still();
  });
  modeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
  window.addEventListener('resize', onResize);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('visibilitychange', loop);
  // with reduced motion nothing redraws by itself: surfaces that appear or slide in still get their snow
  capTimer = setInterval(() => {
    if (reduced() && !covered && !document.hidden && measureCaps()) still();
  }, 1000);
  window.addEventListener('hashchange', onMoved);
  size();
  loop();
}

/** Something covers the whole screen (on) or not any more: the flakes stop and hide meanwhile, nothing is drawn. */
export function cover(on) {
  on = !!on;
  if (on === covered) return;
  covered = on;
  if (!cv) return;
  cv.style.visibility = on ? 'hidden' : '';
  if (!on && reduced()) still();
  loop();
}

export function stop() {
  if (!cv) return;
  cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(resizeT);
  clearInterval(capTimer);
  clearTimeout(quietT);
  cancelAnimationFrame(stillRaf);
  stillRaf = 0;
  window.removeEventListener('hashchange', onMoved);
  window.removeEventListener('resize', onResize);
  document.removeEventListener('scroll', onScroll, { capture: true });
  document.removeEventListener('visibilitychange', loop);
  reducedMq?.removeEventListener?.('change', onMotion);
  modeObs?.disconnect();
  cv.remove();
  cv = ctx = sprite = crystal = reducedMq = modeObs = null;
  flakes = [];
  caps = [];
}
