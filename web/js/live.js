// Animated backgrounds for the Standard and Liquid Glass themes: ten calm scenes, each one small fragment shader.
// Drawn at a third of the screen size (it is only soft light, so it scales up without a visible step), at most
// 30 frames a second, 15 without a GPU. Nothing is drawn while the page is hidden or the chill room / big player covers
// it; with reduced motion one still frame stays. Without WebGL the caller keeps a plain gradient instead.

const root = document.documentElement;
const noGpu = () => window.musikDesktop?.gpu === false;
const FPS = 30, FPS_CPU = 15;
const SCALE = 3, SCALE_CPU = 5; // css px per drawn px
const MAX_W = 640;

const HEAD = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uR;
uniform float uT;
uniform vec3 uA;
uniform vec3 uB;
uniform float uL;
uniform vec3 uP0;
uniform vec3 uP1;
uniform vec3 uP2;
uniform vec3 uP3;
varying vec2 vUv;
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vn(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s;
}
float blob(vec2 p, vec2 c, float r) { vec2 d = p - c; return exp(-dot(d, d) / (r * r)); }
vec3 lay(vec3 c, vec3 col, float d, float sh) {
  c *= 1.0 - sh * exp(-max(d, 0.0) * 30.0) * step(0.0, d);
  return mix(c, col, 1.0 - smoothstep(-0.008, 0.008, d));
}
`;

const TAIL = `
vec3 finish(vec3 c) {
  c = max(c, 0.0);
  if (uL > 0.5) {
    // light mode: the same light as a pastel tint on a pale ground
    float m = max(max(c.r, c.g), c.b);
    vec3 tint = mix(c / max(m, 0.001), vec3(1.0), 0.3);
    c = mix(vec3(0.955, 0.957, 0.968), tint, clamp(m * 0.9, 0.0, 0.5));
  }
  return c + (h21(mod(gl_FragCoord.xy, 289.0) + fract(uT) * 61.0) - 0.5) / 255.0;
}
void main() {
  vec2 p = (vUv - 0.5) * vec2(uR.x / uR.y, 1.0);
  gl_FragColor = vec4(finish(scene(p, vUv, uT)), 1.0);
}
`;

// each body defines vec3 scene(vec2 p, vec2 uv, float t): p is centred, 1.0 = screen height, y up.
// Most are layered like cut paper: lay() puts one soft-edged layer over what is behind it (d < 0 is inside),
// with a faint shadow along its edge.
const SCENES = {
  tide: { still: 12, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = mix(uP1, uP0, uv.y);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float y = 0.1 - fi * 0.12 + 0.045 * sin(p.x * (1.5 + fi * 0.35) + t * (0.22 + fi * 0.04) + fi * 1.7) + 0.025 * sin(p.x * 3.3 - t * 0.17 + fi * 2.3);
    float d = p.y - y;
    vec3 wc = mix(uP2, uP3, fi / 4.0);
    c = mix(c, wc * (0.55 + 0.45 * smoothstep(-0.35, 0.0, d)), (1.0 - smoothstep(-0.012, 0.012, d)) * 0.6);
    c += mix(uP3, vec3(1.0), 0.5) * exp(-abs(d) * 70.0) * 0.045;
  }
  return c;
}` },
  dunes: { still: 30, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = mix(vec3(0.2, 0.1, 0.09), vec3(0.05, 0.035, 0.08), smoothstep(-0.1, 0.5, p.y));
  c += vec3(1.0, 0.6, 0.35) * blob(p, vec2(0.38, 0.14), 0.28) * 0.18;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float x = p.x * (1.1 + fi * 0.35) + t * (0.012 + fi * 0.008) + fi * 3.0;
    float y = 0.06 - fi * 0.13 + 0.06 * sin(x) + 0.03 * sin(x * 2.3 + 1.0) + 0.03 * abs(sin(x * 0.7 + fi));
    vec3 col = mix(vec3(0.17, 0.08, 0.07), vec3(0.42, 0.22, 0.13), fi / 3.0);
    col *= 0.85 + 0.25 * clamp(cos(x) * 1.5, -1.0, 1.0);
    c = lay(c, col, p.y - y, 0.35);
  }
  return c;
}` },
  ridge: { still: 20, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = mix(vec3(0.09, 0.1, 0.17), vec3(0.02, 0.025, 0.06), uv.y);
  for (int i = 0; i < 5; i++) {
    float fi = float(i), k = fi / 4.0;
    float y = 0.26 - fi * 0.14 + (fbm(vec2(p.x * (1.3 + fi * 0.4) + fi * 7.0 + t * 0.008 * (fi + 1.0), fi)) - 0.5) * 0.34;
    float d = p.y - y;
    c = lay(c, mix(vec3(0.15, 0.18, 0.3), vec3(0.025, 0.03, 0.06), k), d, 0.0);
    c += vec3(0.5, 0.55, 0.7) * exp(-max(d, 0.0) * 12.0) * step(0.0, d) * 0.05 * (1.0 - k) * (0.6 + 0.4 * sin(t * 0.1 + fi + p.x * 2.0));
  }
  return c;
}` },
  ribbons: { still: 16, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec2 q = vec2(p.x * 0.85 + p.y * 0.45, p.y - p.x * 0.3);
  vec3 c = vec3(0.025, 0.025, 0.035);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float y = 0.62 - fi * 0.2 + 0.08 * sin(q.x * 2.0 + t * 0.15 + fi * 1.3) + 0.04 * sin(q.x * 3.7 - t * 0.1 + fi);
    vec3 col = mix(uA * 0.22, mix(uB, uA, 0.4) * 0.5, fi / 5.0) + 0.012;
    c = lay(c, col, q.y - y, 0.4);
  }
  return c;
}` },
  sunrise: { still: 10, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec2 o = vec2(0.0, -0.78);
  float r = length(p - o), a = atan(p.y - o.y, p.x - o.x);
  vec3 c = mix(vec3(0.05, 0.025, 0.07), vec3(0.018, 0.016, 0.045), uv.y);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float R = 1.3 - fi * 0.18 + 0.02 * sin(t * 0.2 + fi * 1.1) + 0.012 * sin(a * 6.0 + t * 0.1 + fi);
    vec3 col = mix(vec3(0.14, 0.05, 0.12), vec3(0.62, 0.3, 0.18), fi / 5.0) * (0.6 + fi * 0.04);
    c = lay(c, col, r - R, 0.3);
  }
  return c;
}` },
  contour: { still: 24, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  float h = fbm(p * 1.2 + vec2(t * 0.012, -t * 0.008)) * 7.0;
  float lv = (floor(h) - 1.0 + smoothstep(0.0, 0.08, fract(h))) / 7.0;
  vec3 c = mix(vec3(0.018, 0.02, 0.03), uA * 0.42 + vec3(0.03), clamp(lv * 1.7, 0.0, 1.0));
  return c * (0.78 + 0.22 * smoothstep(0.0, 0.25, fract(h)));
}` },
  stratus: { still: 18, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = mix(vec3(0.12, 0.11, 0.2), vec3(0.03, 0.03, 0.07), uv.y);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float x = p.x * (2.0 + fi * 0.6) + t * (0.02 + fi * 0.012) + fi * 5.0;
    float y = 0.3 - fi * 0.17 + 0.05 * sin(x * 0.5) + 0.04 * sqrt(abs(sin(x * 1.7))) + 0.02 * sqrt(abs(sin(x * 3.1 + 1.0)));
    c = lay(c, mix(vec3(0.15, 0.15, 0.25), vec3(0.32, 0.3, 0.42), fi / 4.0), p.y - y, 0.25);
  }
  return c;
}` },
  current: { still: 14, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = vec3(0.01, 0.03, 0.04);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float x = 0.95 - fi * 0.32 + 0.06 * sin(p.y * 2.2 + t * 0.18 + fi * 1.4) + 0.03 * sin(p.y * 4.1 - t * 0.12 + fi);
    c = lay(c, mix(vec3(0.02, 0.09, 0.1), vec3(0.07, 0.28, 0.27), fi / 5.0), p.x - x, 0.3);
  }
  return c;
}` },
  glimmer: { still: 40, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = mix(vec3(0.02, 0.02, 0.035), vec3(0.035, 0.03, 0.05), uv.y);
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float h1 = h21(vec2(fi, 1.0)), h2 = h21(vec2(fi, 2.0)), h3 = h21(vec2(fi, 3.0));
    vec2 o = vec2((h1 - 0.5) * 1.9 + 0.05 * sin(t * 0.1 + fi), mod(h2 * 1.4 + t * (0.008 + 0.01 * h3), 1.4) - 0.7);
    float r = 0.05 + 0.09 * h3;
    c += mix(uA, uB, h1) * (1.0 - smoothstep(r * 0.7, r, length(p - o))) * 0.12 * (0.6 + 0.4 * sin(t * 0.3 + fi * 2.0));
  }
  return c;
}` },
  hush: { still: 8, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  float a = 0.5 + 0.5 * sin(t * 0.07);
  vec3 c = vec3(0.03, 0.03, 0.04);
  c += uA * blob(p, vec2(-0.4 + 0.15 * sin(t * 0.05), 0.2), 0.9) * 0.26 * (0.8 + 0.2 * a);
  c += uB * blob(p, vec2(0.45, -0.25 + 0.1 * cos(t * 0.06)), 0.8) * 0.2 * (1.0 - 0.2 * a);
  return c;
}` },
};
// Tide comes in five colours: ground top, ground bottom, back wave, front wave
export const TIDE = [
  [[0.008, 0.016, 0.035], [0.015, 0.035, 0.075], [0.021, 0.092, 0.189], [0.053, 0.363, 0.396]],
  [[0.03, 0.012, 0.03], [0.07, 0.025, 0.05], [0.16, 0.05, 0.12], [0.55, 0.22, 0.2]],
  [[0.01, 0.025, 0.018], [0.02, 0.05, 0.035], [0.04, 0.13, 0.09], [0.22, 0.42, 0.26]],
  [[0.02, 0.015, 0.04], [0.045, 0.03, 0.08], [0.12, 0.08, 0.26], [0.42, 0.32, 0.62]],
  [[0.025, 0.02, 0.01], [0.055, 0.04, 0.02], [0.16, 0.1, 0.04], [0.58, 0.4, 0.16]],
];
let tideIx = 0;
/** Picks the colour of Tide (0–4). */
export function setTide(i) {
  tideIx = TIDE[i] ? i : 0;
  pal = palette();
  paint();
  if (pv) pv.pal = palette();
}
export const IDS = Object.keys(SCENES);

const VERT = 'attribute vec2 a;varying vec2 vUv;void main(){vUv=a*0.5+0.5;gl_Position=vec4(a,0.0,1.0);}';

/** A small renderer on one canvas: compiles scenes on first use and draws one frame on request. */
function renderer(canvas) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const progs = {};
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : (gl.deleteShader(s), null);
  };
  const vs = sh(gl.VERTEX_SHADER, VERT);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  function prog(id) {
    if (id in progs) return progs[id];
    const fs = vs && sh(gl.FRAGMENT_SHADER, HEAD + SCENES[id].src + TAIL);
    let p = null;
    if (fs) {
      p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.bindAttribLocation(p, 0, 'a');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) (gl.deleteProgram(p), (p = null));
      else p.u = ['uR', 'uT', 'uA', 'uB', 'uL', 'uP0', 'uP1', 'uP2', 'uP3'].reduce((o, n) => ((o[n] = gl.getUniformLocation(p, n)), o), {});
    }
    return (progs[id] = p);
  }
  return {
    gl,
    ok: (id) => !!prog(id),
    draw(id, t, pal) {
      const p = prog(id);
      if (!p) return false;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(p.u.uR, canvas.width, canvas.height);
      gl.uniform1f(p.u.uT, t % 3600);
      gl.uniform3fv(p.u.uA, pal.a);
      gl.uniform3fv(p.u.uB, pal.b);
      gl.uniform1f(p.u.uL, pal.light ? 1 : 0);
      pal.tide.forEach((v, i) => gl.uniform3fv(p.u['uP' + i], v));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    },
  };
}

// ---------- colours: the accent and a neighbour of it, read from the page ----------
let probe = null;
function rgb(v) {
  probe ||= document.createElement('canvas').getContext('2d');
  probe.fillStyle = '#4c8dff';
  probe.fillStyle = v || '#4c8dff';
  const s = probe.fillStyle;
  let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s);
  if (m) return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
  m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(s);
  return m ? [m[1] / 255, m[2] / 255, m[3] / 255] : [0.3, 0.55, 1];
}
/** Turns a colour around the hue circle by `deg` (keeps its lightness, a little calmer). */
function shift([r, g, b], deg) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0, s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  }
  h = (h * 60 + deg + 360) % 360;
  s *= 0.85;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m0 = l - c / 2;
  const [a, bb, cc] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [a + m0, bb + m0, cc + m0];
}
function palette() {
  const a = rgb(getComputedStyle(root).getPropertyValue('--accent').trim());
  return { a, b: shift(a, 42), light: root.dataset.mode === 'light', tide: TIDE[tideIx] };
}

// ---------- the live background ----------
let cv = null, r = null, cur = '', speed = 1, pal = null, onFail = null;
let slow = false, pace = null; // pace: frame gaps measured while animating; slow = this device cannot keep up
let raf = 0, last = 0, acc = 0, clock = 0, covered = false;
let reducedMq = null, obs = null, resizeT = 0, palT = 0;
const reduced = () => !!reducedMq?.matches;

function size() {
  if (!cv) return;
  const sc = noGpu() ? SCALE_CPU : SCALE;
  const w = Math.max(64, Math.min(MAX_W, Math.round((innerWidth * Math.min(devicePixelRatio || 1, 2)) / sc)));
  const h = Math.max(48, Math.round((w * innerHeight) / Math.max(1, innerWidth)));
  if (cv.width !== w || cv.height !== h) (cv.width = w), (cv.height = h);
  paint();
}
function paint() {
  if (!r || !cur) return;
  r.draw(cur, reduced() ? SCENES[cur].still : clock, pal || (pal = palette()));
}
function frame(now) {
  raf = requestAnimationFrame(frame);
  const gap = now - last;
  acc += Math.min(gap, 100);
  last = now;
  if (pace && gap < 1000) checkPace(gap);
  if (acc < 1000 / (noGpu() ? FPS_CPU : FPS)) return;
  clock += (acc / 1000) * speed;
  acc = 0;
  paint();
}
// A device that draws the page without a fast GPU path (WebKitGTK on Linux without acceleration, weak phones) repaints
// every glass pane over the moving picture. If the page plainly cannot keep up, the scene stands still as one frame,
// like the Liquid Glass lights in wall.js. Measured a few seconds after start, once per page load.
function checkPace(gap) {
  if (pace.wait > 0) return void (pace.wait -= gap);
  pace.gaps.push(gap);
  if (pace.gaps.length < 150) return;
  const g = pace.gaps.sort((a, b) => a - b);
  pace = null;
  // well under 30 frames a second, so a 30 Hz screen or a battery saver that caps frames does not count as slow
  if (g[g.length >> 1] > 45) {
    slow = true;
    loop();
  }
}
function loop() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (!cv || document.hidden || covered || reduced() || slow) return paint();
  last = performance.now();
  acc = 0;
  raf = requestAnimationFrame(frame);
}
const onResize = () => (clearTimeout(resizeT), (resizeT = setTimeout(size, 150)));
function onLost(e) {
  e.preventDefault();
  cancelAnimationFrame(raf);
  raf = 0;
  // a lost canvas is black; many WebViews never give it back, so the caller shows its still picture instead
  const f = onFail, id = cur;
  stop();
  f?.(id, true);
}

/**
 * Shows scene `id` behind the app (or switches to it). Returns false when this device cannot draw it,
 * so the caller can keep a still picture instead.
 */
export function start(id, opts = {}) {
  if (!SCENES[id]) return false;
  speed = Number(opts.speed) > 0 ? Number(opts.speed) : 1;
  onFail = opts.onFail || null;
  if (!cv) {
    const c = document.createElement('canvas');
    c.id = 'wall-live';
    c.setAttribute('aria-hidden', 'true');
    const rr = renderer(c);
    if (!rr || !rr.ok(id)) {
      rr?.gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }
    cv = c;
    r = rr;
    if (!clock) clock = 40 + Math.random() * 200;
    document.body.prepend(cv);
    cv.addEventListener('webglcontextlost', onLost);
    reducedMq = matchMedia('(prefers-reduced-motion: reduce)');
    reducedMq.addEventListener?.('change', loop);
    obs = new MutationObserver(() => (clearTimeout(palT), (palT = setTimeout(() => ((pal = palette()), paint()), 60))));
    obs.observe(root, { attributes: true, attributeFilter: ['style', 'data-mode', 'data-accent', 'data-theme'] });
    addEventListener('resize', onResize, { passive: true });
    document.addEventListener('visibilitychange', loop);
    requestAnimationFrame(() => cv?.classList.add('in'));
    cv.addEventListener('transitionend', () => cv?.classList.add('ready'), { once: true });
    if (!slow) pace = { wait: 5000, gaps: [] };
  } else if (!r.ok(id)) return false;
  if (id !== cur && slow) (slow = false), (pace = { wait: 2000, gaps: [] });
  cur = id;
  pal = palette();
  size();
  loop();
  return true;
}
export function setSpeed(v) {
  speed = Number(v) > 0 ? Number(v) : 1;
}
/** The chill room or the big player covers the screen (on) or not any more. */
export function cover(on) {
  on = !!on;
  if (on === covered) return;
  covered = on;
  loop();
}
export function stop() {
  if (!cv) return;
  cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(resizeT);
  clearTimeout(palT);
  removeEventListener('resize', onResize);
  document.removeEventListener('visibilitychange', loop);
  reducedMq?.removeEventListener?.('change', loop);
  obs?.disconnect();
  cv.removeEventListener('webglcontextlost', onLost);
  r?.gl.getExtension('WEBGL_lose_context')?.loseContext();
  cv.remove();
  cv = r = reducedMq = obs = pal = onFail = pace = null;
  cur = '';
}

/**
 * Live previews for the picker: every tile with [data-live-thumb] gets a small canvas, all drawn from one WebGL
 * context at 15 frames a second while the picker is on screen. With reduced motion, a slow device or no GPU they
 * stay still frames. Stops by itself once the picker is closed or hidden.
 */
let pv = null;
export function previews() {
  if (pv) return;
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 100;
  const rr = renderer(c);
  if (!rr) return;
  pv = { rr, c, raf: 0, last: 0, clock: 20, pal: palette(), list: [], seen: 0 };
  // the settings page only fades out when closed, so it has to be open too; looked up about once a second
  const tiles = (now = 0) => {
    if (now && now - pv.seen < 1000) return pv.list;
    pv.seen = now;
    const open = !!document.querySelector('#settings.open');
    return (pv.list = open ? [...document.querySelectorAll('[data-live-thumb]')].filter((el) => el.offsetParent) : []);
  };
  const draw = (still, now) => {
    const p = pv.pal;
    for (const el of tiles(now)) {
      const id = el.dataset.liveThumb;
      let cv2 = el.querySelector('canvas');
      if (!cv2) {
        cv2 = document.createElement('canvas');
        cv2.width = c.width;
        cv2.height = c.height;
        el.appendChild(cv2);
      }
      if (rr.draw(id, still ? SCENES[id].still : pv.clock + SCENES[id].still, p)) cv2.getContext('2d').drawImage(c, 0, 0);
    }
  };
  const end = () => {
    cancelAnimationFrame(pv.raf);
    rr.gl.getExtension('WEBGL_lose_context')?.loseContext();
    pv = null;
  };
  const still = () => reduced2() || slow || noGpu();
  const step = (now) => {
    if (!pv) return;
    if (!tiles(now).length) return end();
    pv.raf = requestAnimationFrame(step);
    if (document.hidden || now - pv.last < 66) return;
    pv.clock += (Math.min(now - pv.last, 100) / 1000) * speed;
    pv.last = now;
    draw(false, now);
  };
  if (still()) {
    draw(true);
    return end();
  }
  pv.raf = requestAnimationFrame(step);
}
const reduced2 = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
