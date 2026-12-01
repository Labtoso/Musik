// The Liquid Glass wallpaper (the drifting light behind the glass) as one small picture.
// The look stays the one from style.css (four soft lights in the colours of the cover and the accent, blurred and
// saturated), but it is worked out once per colour change instead of by a live CSS blur filter: a 50px blur over a
// layer of one and a half screens was redone on every frame, which made the glass theme stutter wherever the
// engine has no fast GPU path for filters (WebKitGTK on Linux, where it was the main reason for the lag).
// If anything here is missing, html keeps no .lg-wall class and style.css draws the wallpaper as before.

const root = document.documentElement;
// [x radius, y radius, x, y] in % of the layer, colour, strength: the same four lights as body::before in style.css
const LIGHTS = [
  [38, 34, 22, 20, ['--dyn-bg', '--accent'], 0.85],
  [42, 38, 80, 28, ['--accent'], 0.46],
  [46, 42, 62, 84, ['--accent2', '--accent'], 0.38],
  [40, 36, 12, 88, ['--dyn-bg', '#7b5cff'], 0.4],
];
const FADE = 0.72; // each light is gone at 72% of its radius
const W = 240; // width of the picture; it is only ever soft light, so it scales up without a visible step

let probe = null;
/** '#4c8dff' / 'rgb(…)' / named colour -> [r, g, b], or null if the engine cannot read it. */
function rgb(value) {
  if (!value) return null;
  probe ||= document.createElement('canvas').getContext('2d');
  if (!probe) return null;
  probe.fillStyle = '#010203';
  probe.fillStyle = value;
  const s = probe.fillStyle;
  if (s === '#010203' && value.trim().toLowerCase() !== '#010203') return null;
  let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s);
  if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(s);
  return m ? [+m[1], +m[2], +m[3]] : null;
}
function colour(css, names) {
  for (const n of names) {
    const v = n.startsWith('--') ? css.getPropertyValue(n).trim() : n;
    if (v) return rgb(v);
  }
  return null;
}

/** One pass of a box blur along a line of premultiplied RGBA values (edges fade into transparency, like a CSS blur). */
function boxLine(src, dst, start, step, n, r) {
  const inv = 1 / (2 * r + 1);
  for (let c = 0; c < 4; c++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) if (i >= 0 && i < n) acc += src[start + i * step + c];
    for (let i = 0; i < n; i++) {
      dst[start + i * step + c] = acc * inv;
      const add = i + r + 1, sub = i - r;
      if (add < n) acc += src[start + add * step + c];
      if (sub >= 0) acc -= src[start + sub * step + c];
    }
  }
}
/** Gaussian blur with standard deviation `sigma` (px), as three box blurs, on premultiplied float RGBA. */
function blur(px, w, h, sigma) {
  if (sigma < 0.5) return px;
  // box sizes for three passes that together match the Gaussian (W3C filter effects, feGaussianBlur)
  const d = Math.max(1, Math.floor(sigma * 3 * Math.sqrt(2 * Math.PI) / 4 + 0.5));
  const r = Math.max(1, Math.round((d - 1) / 2));
  let a = px, b = new Float32Array(px.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) boxLine(a, b, y * w * 4, 4, w, r);
    [a, b] = [b, a];
    for (let x = 0; x < w; x++) boxLine(a, b, x * 4, w * 4, h, r);
    [a, b] = [b, a];
  }
  return a;
}

let url = '', key = '', timer = 0, gen = 0;
function paint() {
  timer = 0;
  // every call counts (also the ones that stop early): only the picture of the newest call may be put up
  const my = ++gen;
  if (root.dataset.theme !== 'glass') return;
  const css = getComputedStyle(root);
  const light = root.dataset.mode === 'light';
  const cols = LIGHTS.map((l) => colour(css, l[4]));
  if (cols.some((c) => !c)) return void root.classList.remove('lg-wall');
  // the layer is one and a half screens (inset: -25%), the picture keeps its shape
  const vw = Math.max(1, innerWidth), vh = Math.max(1, innerHeight);
  const H = Math.max(24, Math.round((W * vh) / vw));
  // the blur radius in picture pixels depends on the window width, so it belongs in the key as well
  const sigma = ((light ? 60 : 50) * W) / (vw * 1.5);
  const k = [cols.join(), light, H, sigma.toFixed(2)].join('|');
  if (k === key && root.classList.contains('lg-wall')) return;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  if (!ctx) return void root.classList.remove('lg-wall');
  // the lights, bottom one first (the first CSS background lies on top)
  for (let i = LIGHTS.length - 1; i >= 0; i--) {
    const [rx, ry, x, y, , a] = LIGHTS[i];
    const [r, g, b] = cols[i];
    ctx.setTransform((rx / 100) * W, 0, 0, (ry / 100) * H, (x / 100) * W, (y / 100) * H);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, `rgba(${r},${g},${b},${a})`);
    grad.addColorStop(FADE, `rgba(${r},${g},${b},0)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    // a CSS gradient fills the whole box: cover it in the light's own (scaled) coordinates
    ctx.fillRect(-x / rx - 1, -y / ry - 1, 100 / rx + 2, 100 / ry + 2);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  // premultiplied floats, so the blur fades colours into transparency the way the browser does
  let px = new Float32Array(d.length);
  for (let i = 0; i < d.length; i += 4) {
    const al = d[i + 3] / 255;
    px[i] = d[i] * al; px[i + 1] = d[i + 1] * al; px[i + 2] = d[i + 2] * al; px[i + 3] = d[i + 3];
  }
  // blur(50px) saturate(1.35), light mode blur(60px) saturate(1.5) — in the picture's own pixels (sigma above)
  px = blur(px, W, H, sigma);
  const s = light ? 1.5 : 1.35;
  // CSS saturate() matrix (Filter Effects spec), on un-premultiplied colour
  const m = [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
  ];
  for (let i = 0; i < d.length; i += 4) {
    const al = px[i + 3];
    if (al < 0.5) { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; continue; }
    const f = 255 / al;
    const r = px[i] * f, g = px[i + 1] * f, b = px[i + 2] * f;
    d[i] = m[0] * r + m[1] * g + m[2] * b;
    d[i + 1] = m[3] * r + m[4] * g + m[5] * b;
    d[i + 2] = m[6] * r + m[7] * g + m[8] * b;
    d[i + 3] = al;
  }
  ctx.putImageData(img, 0, 0);
  cv.toBlob((blob) => {
    if (my !== gen) return;
    if (!blob) return void root.classList.remove('lg-wall');
    const next = URL.createObjectURL(blob);
    const old = url;
    url = next;
    key = k;
    // one rule in its own sheet, so nothing on <html> changes for every element on the page
    let st = document.getElementById('lg-wall-pic');
    if (!st) {
      st = document.createElement('style');
      st.id = 'lg-wall-pic';
      document.head.appendChild(st);
    }
    st.textContent = `html.lg-wall[data-theme='glass'] body::before { background: url("${next}") center / 100% 100% no-repeat; }`;
    root.classList.add('lg-wall');
    if (old) setTimeout(() => URL.revokeObjectURL(old), 2000);
  });
}
/** Repaint soon (colours, theme, light/dark mode or window shape changed). */
export function wallSoon(ms = 120) {
  if (!timer) timer = setTimeout(paint, ms);
}

new MutationObserver(() => wallSoon()).observe(root, { attributes: true, attributeFilter: ['style', 'data-theme', 'data-mode', 'data-accent'] });
addEventListener('resize', () => wallSoon(300), { passive: true });
wallSoon(0);

// A computer that draws the page without graphics acceleration (it happens on Linux with some drivers) repaints the
// whole screen for every step of the slow drift. If the page plainly cannot keep up while nothing else happens,
// the lights stand still there (html.lg-still); they keep their place and colours, only the drift stops.
function checkPace() {
  if (root.dataset.theme !== 'glass' || document.hidden) return void setTimeout(checkPace, 5000);
  const gaps = [];
  let last = 0;
  const step = (now) => {
    if (last) gaps.push(now - last);
    last = now;
    if (gaps.length < 90) return void requestAnimationFrame(step);
    if (document.hidden) return void setTimeout(checkPace, 5000);
    gaps.sort((a, b) => a - b);
    // the median frame: slower than ~30 per second means every frame is a struggle, not one busy moment
    if (gaps[gaps.length >> 1] > 33) root.classList.add('lg-still');
  };
  requestAnimationFrame(step);
}
setTimeout(checkPace, 4000);
