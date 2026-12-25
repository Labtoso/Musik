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

/** The snow line of one surface, relative to its top-left corner: a soft ridge above the edge with small bumps,
 *  thinning out towards rounded corners, and a thin band over the edge itself. */
function capPath(cw, radius, phone) {
  const rnd = seeded(Math.round(cw) * 31 + Math.round(radius));
  const p1 = rnd() * 6.3, p2 = rnd() * 6.3, p3 = rnd() * 6.3;
  const peak = phone ? 3.6 : 4.4;
  const inset = Math.min(radius * 0.55, cw / 4);
  const x0 = inset, x1 = cw - inset, span = x1 - x0;
  const fade = Math.min(0.2, 46 / span);
  const top = [], under = [];
  for (let x = x0; ; x = Math.min(x1, x + 3)) {
    const t = (x - x0) / span;
    const e = Math.min(1, t / fade, (1 - t) / fade);
    const env = e * e * (3 - 2 * e);
    // slow, uneven lumps (no regular scallops): three long waves of different length
    const bump = 0.8 + 0.32 * Math.sin(x / 41 + p1) + 0.2 * Math.sin(x / 17 + p2) + 0.08 * Math.sin(x / 7.3 + p3);
    top.push(x, -peak * bump * env);
    under.push(x, 3 * env);
    if (x >= x1) break;
  }
  const ridge = new Path2D(), fill = new Path2D();
  ridge.moveTo(top[0], top[1]);
  fill.moveTo(top[0], top[1]);
  for (let i = 2; i < top.length; i += 2) {
    ridge.lineTo(top[i], top[i + 1]);
    fill.lineTo(top[i], top[i + 1]);
  }
  for (let i = under.length - 2; i >= 0; i -= 2) fill.lineTo(under[i], under[i + 1]);
  fill.closePath();
  return { fill, ridge };
}

/** Finds the surfaces whose top edge is on screen and not hidden behind something else. */
function measureCaps() {
  capAt = performance.now();
  capDirty = false;
  const phone = w < 720;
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
    const key = `${Math.round(r.width)}|${Math.round(radius)}|${phone}`;
    const old = caps.find((c) => c.el === el && c.key === key);
    out.push({ el, key, x: r.left, y: r.top, path: old ? old.path : capPath(r.width, radius, phone) });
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
  const light = document.documentElement.dataset.mode === 'light';
  ctx.fillStyle = light ? '#dde7f4' : '#f4f7fb';
  ctx.strokeStyle = light ? 'rgba(95, 120, 165, 0.6)' : 'rgba(150, 170, 200, 0.5)';
  ctx.lineWidth = 0.8;
  for (const c of caps) {
    // grows from a thin dusting to the full layer: scaled up from the edge
    ctx.setTransform(dpr, 0, 0, dpr * (0.25 + 0.75 * grow), c.x * dpr, c.y * dpr);
    ctx.fill(c.path.fill);
    ctx.stroke(c.path.ridge);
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
