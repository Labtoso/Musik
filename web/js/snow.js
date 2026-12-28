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
// while the page scrolls, the caps move with their surfaces by themselves; a re-check of what covers them at most this often
const CAP_SCROLL_MS = 200;
// floating layers that a cap's ridge (drawn a little above the edge) must never paint over
const CAP_OVER = '.menu, .msheet, .modal, .toast, .tip, [role="menu"], [role="dialog"]';
// each cap is its own small canvas element placed in the page next to its surface (in the surface's offset parent), so it
// scrolls, resizes and moves with the surface in the same frame: nothing trails behind. A ResizeObserver keeps it in place.
let capRO = null, viewMO = null, viewEl = null, viewRaf = 0, capGrow = -1, capScrollT = 0, resizeAt = 0;
// flakes stop at the snow on the mini player: they sink into it instead of falling over the player
let floorY = Infinity;
// the top of the mini player's snow, per 4 px column in screen coordinates: flakes vanish right where they touch it
let floorCap = null, capScale = 1;
const FLOOR_STEP = 4;
/** Height of the snow surface at screen x (or the plain floor where there is no snow). */
function floorAt(x) {
  const f = floorCap;
  if (!f) return floorY;
  const i = Math.round((x - f.x) / FLOOR_STEP);
  // while the layer still grows it is scaled up from the edge
  return i >= 0 && i < f.tops.length ? f.edge - (f.top - f.tops[i]) * capScale : floorY;
}
let caps = [], capAt = 0, capDirty = true, capTimer = 0;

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
  capGrow = -1;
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
    if (f.y + f.r * 0.8 > floorAt(x)) continue;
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
  paintCaps();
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
const capTop = (phone) => (phone ? 13 : 15); // room above the edge for the lumps

/** The snow on one surface, drawn once into its own small picture (at device pixels) and reused every frame.
 *  Built like real snow on a ledge: a base layer that thins out towards rounded corners, round pillows of
 *  different sizes on top, a soft lip that hangs a little over the front edge with gentle bulges, shaded from
 *  white on top to cool blue underneath, a light rim along the top and a soft shadow below. */
function capSprite(cw, radius, phone, light) {
  const rnd = seeded(Math.round(cw) * 31 + Math.round(radius));
  const peak = phone ? 5 : 6.5;
  const inset = Math.min(radius * 0.45, cw / 4);
  const x0 = inset, x1 = cw - inset, span = x1 - x0;
  const fade = Math.min(0.22, 60 / span);
  const env = (x) => {
    const t = Math.max(0, Math.min(1, (x - x0) / span));
    const e = Math.min(1, t / fade, (1 - t) / fade);
    return e * e * (3 - 2 * e);
  };
  const base = (x) => -(0.8 + peak * 0.4) * env(x);
  const path = new Path2D(), ridge = new Path2D();
  // rounded end over the corner
  path.moveTo(x0 - 2, 1);
  path.bezierCurveTo(x0 - 2.5, -0.6, x0 - 0.5, -1.4, x0 + 2, base(x0 + 2));
  ridge.moveTo(x0 + 2, base(x0 + 2));
  // pillows: cubic humps (rounder than a sine), mostly mid-sized with now and then a long drift or a small tuft
  let x = x0 + 2;
  while (x < x1 - 2.5) {
    const q = rnd();
    const wd = Math.min(x1 - 2 - x, (phone ? 12 : 14) + q * q * (phone ? 54 : 78) + rnd() * 10);
    const nx = x + wd;
    const hump = peak * (0.35 + rnd() * 0.65) * env(x + wd / 2) * Math.min(1, wd / 24);
    const cy = Math.min(base(x), base(nx)) - hump * 1.33;
    const k = wd * (0.12 + rnd() * 0.1);
    path.bezierCurveTo(x + k, cy, nx - k, cy, nx, base(nx));
    ridge.bezierCurveTo(x + k, cy, nx - k, cy, nx, base(nx));
    x = nx;
  }
  path.bezierCurveTo(x1 + 0.5, -1.4, x1 + 2.5, -0.6, x1 + 2, 1);
  // lip under the front: hangs a little over the edge, with soft round bulges of different width
  const lip = 2.6;
  let ux;
  path.lineTo(x1, lip * env(x1));
  ux = x1;
  while (ux > x0 + 1) {
    const wd = Math.min(ux - x0, 12 + rnd() * 30);
    const nx = ux - wd;
    const sag = (rnd() < 0.55 ? 1.2 + rnd() * 2.6 : 0.3) * env(ux - wd / 2);
    path.bezierCurveTo(ux - wd * 0.25, lip * env(ux) + sag * 1.33, nx + wd * 0.25, lip * env(nx) + sag * 1.33, nx, lip * env(nx));
    ux = nx;
  }
  path.lineTo(x0 - 2, 1);
  path.closePath();

  const top = capTop(phone), bottom = 14;
  const c = document.createElement('canvas');
  c.width = Math.ceil((cw + CAP_PAD * 2) * dpr);
  c.height = Math.ceil((top + bottom) * dpr);
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, CAP_PAD * dpr, top * dpr);
  const grad = g.createLinearGradient(0, -peak * 1.5, 0, lip + 4);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.5, light ? '#f3f6fb' : '#f1f5fa');
  grad.addColorStop(0.82, light ? '#dfe7f2' : '#dae3ef');
  grad.addColorStop(1, light ? '#c6d3e6' : '#b9c8dd');
  g.shadowColor = light ? 'rgba(45, 65, 100, 0.22)' : 'rgba(0, 0, 0, 0.3)';
  g.shadowBlur = 2.5 * dpr;
  g.shadowOffsetY = 0.6 * dpr;
  g.fillStyle = grad;
  g.fill(path);
  g.shadowColor = 'transparent';
  // light rim on the top (dark mode) or a fine cool outline (light mode, so it keeps its shape on white)
  g.save();
  g.translate(0, light ? 0 : 0.7);
  g.strokeStyle = light ? 'rgba(105, 130, 172, 0.45)' : 'rgba(255, 255, 255, 0.85)';
  g.lineWidth = light ? 0.7 : 1;
  g.stroke(ridge);
  g.restore();
  // where the snow's surface is in each 4 px column (css px from the picture's top), for the flakes to land on
  const tops = [];
  const data = g.getImageData(0, 0, c.width, c.height).data;
  for (let cx = 0; cx < cw + CAP_PAD * 2; cx += FLOOR_STEP) {
    const px = Math.min(c.width - 1, Math.round(cx * dpr));
    let y = c.height;
    for (let py = 0; py < c.height; py++) if (data[(py * c.width + px) * 4 + 3] > 140) { y = py; break; }
    tops.push(y < c.height ? y / dpr : top);
  }
  return { c, top, bottom, cw, tops };
}

/** Puts one cap where its surface is, relative to the offset parent it lives in. */
/** Where a cap goes, from the boxes as drawn (so a surface shifted with a transform, the phone player, still gets it
 *  right). Reads only: all caps are measured first and written after, so the page lays out once. */
function capSpot(c) {
  const el = c.el, par = c.node.parentNode;
  if (!par) return null;
  const r = el.getBoundingClientRect(), pr = par.getBoundingClientRect();
  return [r.left - pr.left - par.clientLeft + par.scrollLeft - CAP_PAD, r.top - pr.top - par.clientTop + par.scrollTop - c.pic.top, el.offsetWidth + CAP_PAD * 2];
}

function placeCaps(list) {
  const spots = list.map(capSpot);
  list.forEach((c, i) => {
    const p = spots[i];
    if (!p) return;
    c.node.style.left = `${p[0]}px`;
    c.node.style.top = `${p[1]}px`;
    c.node.style.width = `${p[2]}px`;
  });
}

/** Finds the surfaces that carry snow, gives each its cap element and hides caps whose edge is covered right now. */
function measureCaps() {
  capAt = performance.now();
  capDirty = false;
  // the view element can come later than the snow (or be replaced): watch the current one
  const view = document.getElementById('view');
  if (viewMO && view && view !== viewEl) {
    viewMO.disconnect();
    viewMO.observe(view, { childList: true });
    viewEl = view;
  }
  const phone = w < 720;
  const light = document.documentElement.dataset.mode === 'light';
  const out = [];
  let floor = Infinity, playerCap = null;
  for (const el of document.querySelectorAll(CAP_SEL)) {
    const par = el.offsetParent;
    if (!par || el.offsetWidth < CAP_MIN_W || el.offsetHeight < 40) continue;
    const r = el.getBoundingClientRect();
    // on screen the edge must be the top-most thing there (not under a sticky header, a sheet or a menu); off screen
    // it scrolls in with its snow
    let show = true;
    if (r.top > 4 && r.top < h - 4) {
      let seen = 0;
      for (const fx of [0.2, 0.5, 0.8]) {
        const hit = document.elementFromPoint(r.left + r.width * fx, r.top + 3);
        if (hit && (hit === el || el.contains(hit))) seen++;
      }
      const above = document.elementFromPoint(r.left + r.width / 2, r.top - 2);
      show = seen >= 2 && !(above?.closest?.(CAP_OVER) && !el.contains(above));
    }
    const rs = getComputedStyle(el);
    const radius = rs.borderTopLeftRadius.endsWith('%') ? (parseFloat(rs.borderTopLeftRadius) / 100) * el.offsetWidth : parseFloat(rs.borderTopLeftRadius) || 0;
    const key = `${el.offsetWidth}|${Math.round(radius)}|${phone}|${light}|${dpr}`;
    let c = caps.find((o) => o.el === el);
    // while the window is being resized a cap is only stretched; it is drawn again once the size settles
    if (c && c.key !== key && performance.now() - resizeAt < 250 && c.key.split('|').slice(1).join('|') === key.split('|').slice(1).join('|')) {
      c.node.style.width = `${el.offsetWidth + CAP_PAD * 2}px`;
    } else if (c && c.key !== key) {
      c.node.remove();
      c = null;
    }
    if (!c) {
      const pic = capSprite(el.offsetWidth, radius, phone, light);
      const node = pic.c;
      node.className = 'snowcap';
      node.setAttribute('aria-hidden', 'true');
      node.style.width = `${pic.cw + CAP_PAD * 2}px`;
      node.style.height = `${pic.top + pic.bottom}px`;
      node.style.transformOrigin = `0 ${pic.top}px`;
      const z = parseInt(rs.zIndex, 10);
      node.style.zIndex = String(Number.isFinite(z) ? z + 1 : 4);
      c = { el, key, pic, node };
      capGrow = -1;
    }
    c.show = show;
    c.par = par;
    out.push(c);
    if (el.id === 'player' && show) {
      floor = Math.min(floor, r.top + 1);
      playerCap = { x: r.left - CAP_PAD, edge: r.top, top: c.pic.top, tops: c.pic.tops };
    }
  }
  for (const c of caps) if (!out.includes(c)) {
    c.node.remove();
    capRO?.unobserve(c.el);
    if (c.par && !out.some((o) => o.par === c.par)) capRO?.unobserve(c.par);
  }
  // writes after all reads
  for (const c of out) {
    if (c.node.parentNode !== c.par) c.par.appendChild(c.node);
    c.node.hidden = !c.show;
    capRO?.observe(c.el);
    capRO?.observe(c.par);
  }
  caps = out;
  placeCaps(out);
  floorY = floor;
  floorCap = playerCap;
}

/** Keeps the caps up to date: a fresh check now and then, and the scale while the layer is still growing. */
function paintCaps() {
  if (capDirty || performance.now() - capAt > CAP_MS) measureCaps();
  const grow = reduced() ? 1 : Math.min(1, clock / CAP_GROW_S);
  if (Math.abs(grow - capGrow) < 0.01) return;
  capGrow = grow;
  // grows from a thin dusting to the full layer: scaled up from the edge
  capScale = grow >= 1 ? 1 : 0.25 + 0.75 * grow;
  const t = grow >= 1 ? '' : `scaleY(${capScale.toFixed(3)})`;
  for (const c of caps) c.node.style.transform = t;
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
    if (f.y + f.r * 0.8 > Math.min(h, floorAt(f.x + Math.sin(clock * f.freq + f.ph) * f.sway))) {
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
  // the caps keep their place while the window is resized (the flakes catch up after the debounce)
  resizeAt = performance.now();
  placeCaps(caps.filter((c) => c.el.isConnected));
  clearTimeout(resizeT);
  resizeT = setTimeout(size, 150);
}

/** Scrolling moves the caps by itself; only what covers them is checked again, a little later. */
function onScroll() {
  if (!cv || covered || capScrollT) return;
  capScrollT = setTimeout(() => {
    capScrollT = 0;
    if (!cv || covered) return;
    measureCaps();
    if (!raf && reduced()) still();
  }, CAP_SCROLL_MS);
}

/** The view changed (another page, a resized window): measure the surfaces again right away. */
function onMoved() {
  capDirty = true;
  if (cv && !covered) {
    measureCaps();
    if (!raf && reduced()) still();
  }
}

function onMotion() {
  flakes = [];
  size();
  loop();
}

export function start() {
  if (cv) return;
  clock = 0;
  cv = document.createElement('canvas');
  cv.id = 'snow';
  if (covered) cv.style.visibility = 'hidden';
  cv.setAttribute('aria-hidden', 'true');
  ctx = cv.getContext('2d');
  document.body.appendChild(cv);
  document.documentElement.classList.toggle('snowcapped-hidden', covered);
  // a surface or its parent changed size: the caps follow before the next paint
  capRO = new ResizeObserver(() => {
    placeCaps(caps.filter((c) => c.el.isConnected));
    capDirty = true;
  });
  // the page re-renders its view (innerHTML), which takes the caps in it along: put them back in the same frame
  const onlyCaps = (list) => [...list].every((n) => n.classList?.contains('snowcap'));
  viewMO = new MutationObserver((recs) => {
    if (recs.every((r) => onlyCaps(r.addedNodes) && onlyCaps(r.removedNodes))) return;
    if (!viewRaf) viewRaf = requestAnimationFrame(() => {
      viewRaf = 0;
      onMoved();
    });
  });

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
    if (reduced() && !covered && !document.hidden) onMoved();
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
  document.documentElement.classList.toggle('snowcapped-hidden', on);
  if (!on) {
    capDirty = true;
    if (reduced()) still();
  }
  loop();
}

export function stop() {
  if (!cv) return;
  cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(resizeT);
  clearInterval(capTimer);
  clearTimeout(capScrollT);
  capScrollT = 0;
  capRO?.disconnect();
  capRO = null;
  viewMO?.disconnect();
  viewMO = viewEl = null;
  cancelAnimationFrame(viewRaf);
  viewRaf = 0;
  for (const c of caps) c.node.remove();
  document.documentElement.classList.remove('snowcapped-hidden');
  floorY = Infinity;
  floorCap = null;
  window.removeEventListener('hashchange', onMoved);
  window.removeEventListener('resize', onResize);
  document.removeEventListener('scroll', onScroll, { capture: true });
  document.removeEventListener('visibilitychange', loop);
  reducedMq?.removeEventListener?.('change', onMotion);
  modeObs?.disconnect();
  cv.remove();
  cv = ctx = sprite = crystal = reducedMq = modeObs = null;
  capGrow = -1;
  flakes = [];
  caps = [];
}
