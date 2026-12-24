// Snow: one canvas over the app, loaded only while Settings → Snow is on.
// Calm on purpose: few soft flakes, capped frame rate, nothing while the page is hidden.
// The desktop app without GPU compositing (Settings → Hardware acceleration off, or no GPU) paints every frame on the
// CPU: there the snow runs at 14 fps with fewer flakes.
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
    a: 0.28 + z * 0.5
  };
}

/** A soft round flake drawn once and reused: drawImage is cheaper than a gradient per flake. */
function makeSprite() {
  const light = document.documentElement.dataset.mode === 'light';
  const s = 32;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  const rgb = light ? '150, 170, 200' : '255, 255, 255';
  const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grad.addColorStop(0, `rgba(${rgb}, 1)`);
  grad.addColorStop(0.45, `rgba(${rgb}, 0.55)`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  sprite = c;
}

function wanted() {
  const cpu = noGpu();
  return Math.max(MIN_FLAKES, Math.min(cpu ? MAX_FLAKES_CPU : MAX_FLAKES, Math.round((w * h) / (AREA_PER_FLAKE * (cpu ? 2 : 1)))));
}

function size() {
  if (!cv) return;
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
  ctx.clearRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    const f = flakes[i];
    const d = f.r * 4; // the sprite's soft edge makes the visible flake about half of this
    ctx.globalAlpha = f.a * k;
    ctx.drawImage(sprite, f.x + Math.sin(clock * f.freq + f.ph) * f.sway - d / 2, f.y - d / 2, d, d);
  }
  ctx.globalAlpha = 1;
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
  clearTimeout(resizeT);
  resizeT = setTimeout(size, 150);
}

function onMotion() {
  flakes = [];
  size();
  loop();
}

export function start() {
  if (cv) return;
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
  document.addEventListener('visibilitychange', loop);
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
  window.removeEventListener('resize', onResize);
  document.removeEventListener('visibilitychange', loop);
  reducedMq?.removeEventListener?.('change', onMotion);
  modeObs?.disconnect();
  cv.remove();
  cv = ctx = sprite = reducedMq = modeObs = null;
  flakes = [];
}
