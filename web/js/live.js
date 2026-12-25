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

// each body defines vec3 scene(vec2 p, vec2 uv, float t): p is centred, 1.0 = screen height, y up
const SCENES = {
  drift: { still: 23, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = vec3(0.03, 0.032, 0.045);
  c += uA * blob(p, vec2(sin(t * 0.11) * 0.55, cos(t * 0.13) * 0.32), 0.55) * 0.5;
  c += uB * blob(p, vec2(cos(t * 0.09 + 1.0) * 0.6, sin(t * 0.1 + 2.0) * 0.38), 0.5) * 0.42;
  c += mix(uA, vec3(0.48, 0.36, 1.0), 0.55) * blob(p, vec2(sin(t * 0.07 + 4.0) * 0.5, sin(t * 0.12 + 0.5) * 0.42), 0.45) * 0.32;
  c += mix(uB, vec3(0.07, 0.76, 0.69), 0.5) * blob(p, vec2(cos(t * 0.08 + 3.0) * 0.7, cos(t * 0.115 + 5.0) * 0.3), 0.42) * 0.28;
  return c;
}` },
  borealis: { still: 40, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = mix(vec3(0.008, 0.016, 0.04), vec3(0.02, 0.04, 0.085), uv.y);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float y0 = -0.18 + fi * 0.12 + 0.32 * (fbm(vec2(p.x * 0.8 + fi * 3.1, t * 0.035 + fi)) - 0.5);
    float d = p.y - y0;
    float curtain = smoothstep(-0.09, 0.03, d) * exp(-max(d, 0.0) * (3.2 + fi));
    float rays = 0.45 + 0.55 * fbm(vec2(p.x * 9.0 + fi * 5.0, t * 0.07 + fi));
    vec3 cc = mix(vec3(0.12, 0.95, 0.62), vec3(0.5, 0.32, 1.0), clamp(fi * 0.45 + 0.2 * sin(t * 0.05 + p.x), 0.0, 1.0));
    c += cc * curtain * rays * 0.26;
  }
  return c;
}` },
  tide: { still: 12, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = mix(vec3(0.015, 0.035, 0.075), vec3(0.008, 0.016, 0.035), uv.y);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float y = 0.1 - fi * 0.12 + 0.045 * sin(p.x * (1.5 + fi * 0.35) + t * (0.22 + fi * 0.04) + fi * 1.7) + 0.025 * sin(p.x * 3.3 - t * 0.17 + fi * 2.3);
    float d = p.y - y;
    vec3 wc = mix(vec3(0.05, 0.22, 0.45), vec3(0.08, 0.55, 0.6), fi / 4.0) * (0.42 + fi * 0.06);
    c = mix(c, wc * (0.55 + 0.45 * smoothstep(-0.35, 0.0, d)), smoothstep(0.012, -0.012, d) * 0.6);
    c += vec3(0.4, 0.8, 0.85) * exp(-abs(d) * 70.0) * 0.04;
  }
  return c;
}` },
  bloom: { still: 30, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = vec3(0.035, 0.022, 0.035);
  float r = length(p), a = atan(p.y, p.x);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float k = 5.0 + fi;
    float rot = t * (0.035 + fi * 0.012) * (fi == 1.0 ? -1.0 : 1.0) + fi;
    float R = (0.17 + 0.1 * fi) * (1.0 + 0.13 * cos(k * (a + rot))) * (1.0 + 0.05 * sin(t * 0.35 + fi * 2.0));
    vec3 pc = fi == 0.0 ? vec3(1.0, 0.45, 0.58) : fi == 1.0 ? vec3(1.0, 0.66, 0.46) : vec3(0.66, 0.42, 1.0);
    c += pc * exp(-max(r - R, 0.0) * 4.5) * smoothstep(R + 0.35, R - 0.15, r) * (0.17 - fi * 0.035);
  }
  c += vec3(1.0, 0.8, 0.75) * blob(p, vec2(0.0), 0.12) * 0.12;
  return c;
}` },
  silk: { still: 18, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec2 q = p * 1.25;
  vec2 w = vec2(fbm(q + vec2(0.0, t * 0.03)), fbm(q + vec2(5.2, 1.3) - t * 0.025));
  float f = fbm(q + 1.7 * w + vec2(t * 0.02, 0.0));
  float sheen = pow(0.5 + 0.5 * sin(f * 9.0 + t * 0.12), 3.0);
  vec3 c = uA * 0.07 + vec3(0.018, 0.018, 0.024);
  c += uA * smoothstep(0.25, 0.75, f) * 0.22;
  c += mix(uA, vec3(1.0), 0.4) * sheen * 0.22 * smoothstep(0.2, 0.6, f);
  c += uB * smoothstep(0.5, 0.9, w.x) * 0.14;
  return c;
}` },
  lagoon: { still: 9, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec2 w = p * 2.6;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    w += vec2(sin(w.y * 1.7 + t * 0.21 + fi), cos(w.x * 1.5 - t * 0.17 + fi * 2.0)) * 0.42;
  }
  float f = sin(w.x * 3.0) + sin(w.y * 3.0);
  float v = exp(-abs(f) * 4.0);
  vec3 c = mix(vec3(0.006, 0.04, 0.055), vec3(0.014, 0.085, 0.1), uv.y);
  return c + vec3(0.14, 0.66, 0.7) * v * 0.22;
}` },
  dusk: { still: 50, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  float s = 0.5 + 0.5 * sin(t * 0.03);
  vec3 c = mix(vec3(0.42, 0.18, 0.12), vec3(0.22, 0.07, 0.17), smoothstep(0.0, 0.45, uv.y + 0.05 * s));
  c = mix(c, vec3(0.035, 0.03, 0.09), smoothstep(0.35, 1.0, uv.y));
  vec2 sun = vec2(sin(t * 0.02) * 0.3, -0.3 + 0.04 * sin(t * 0.05));
  c += vec3(1.0, 0.58, 0.32) * exp(-length(p - sun) * 4.0) * 0.22;
  c *= 0.8 + 0.3 * fbm(vec2(p.x * 1.4 + t * 0.02, p.y * 4.0 - t * 0.01));
  return c * 0.75;
}` },
  orbit: { still: 14, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec3 c = vec3(0.028, 0.028, 0.042);
  float ct = cos(0.28), st = sin(0.28);
  vec2 rp = vec2(ct * p.x + st * p.y, -st * p.x + ct * p.y);
  c += mix(uA, vec3(1.0), 0.5) * exp(-abs(length(rp * vec2(1.0, 2.6)) - 0.48) * 80.0) * 0.045;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float a = t * (0.1 + fi * 0.03) + fi * 2.094;
    vec2 o = vec2(cos(a) * 0.48, sin(a) * 0.185);
    o = vec2(ct * o.x - st * o.y, st * o.x + ct * o.y);
    float depth = 0.5 + 0.5 * sin(a);
    vec3 oc = fi == 0.0 ? uA : fi == 1.0 ? uB : mix(uA, vec3(1.0), 0.45);
    c += oc * blob(p, o, 0.13 + 0.09 * depth) * (0.22 + 0.22 * depth);
  }
  return c;
}` },
  prism: { still: 33, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec2 d = normalize(vec2(1.0, 0.55));
  float u = dot(p, d) * 0.85 + 0.14 * fbm(p * 1.2 + t * 0.03) - t * 0.014;
  vec3 spec = mix(vec3(0.6), 0.5 + 0.5 * cos(6.2831 * (fract(u) + vec3(0.0, 0.33, 0.67))), 0.6);
  float band = pow(0.5 + 0.5 * sin(u * 12.566), 3.0);
  float fall = smoothstep(1.1, 0.0, abs(dot(p, vec2(-d.y, d.x)) + 0.15 * sin(t * 0.04)));
  return vec3(0.026, 0.026, 0.034) + spec * (band * 0.11 + 0.03) * fall;
}` },
  nebula: { still: 27, src: `
vec3 scene(vec2 p, vec2 uv, float t) {
  vec2 q = p * 1.6;
  float n = fbm(q + vec2(t * 0.01, -t * 0.007) + fbm(q * 1.5 - t * 0.01));
  vec3 c = vec3(0.012, 0.012, 0.03);
  c += mix(vec3(0.34, 0.14, 0.58), vec3(0.1, 0.32, 0.68), smoothstep(0.35, 0.75, n)) * smoothstep(0.25, 0.75, n) * 0.5;
  c += uA * smoothstep(0.62, 0.95, n) * 0.1;
  vec2 g = uv * uR / 3.0;
  float h = h21(mod(floor(g), 289.0));
  if (h > 0.982) {
    float tw = 0.5 + 0.5 * sin(t * (0.8 + h * 2.0) + h * 50.0);
    c += vec3(0.8, 0.85, 1.0) * smoothstep(0.5, 0.0, length(fract(g) - 0.5)) * tw * 0.55;
  }
  return c;
}` },
};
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
      else p.u = ['uR', 'uT', 'uA', 'uB', 'uL'].reduce((o, n) => ((o[n] = gl.getUniformLocation(p, n)), o), {});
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
  return { a, b: shift(a, 42), light: root.dataset.mode === 'light' };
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
 * Small still pictures of the scenes in the current colours, for the picker: one scene per frame so opening the
 * settings never stalls, one context for all of them, kept per colour. Calls show(id, dataURL) for each.
 */
let thumbKey = '', thumbUrls = {}, thumbRun = 0;
export function thumbs(show) {
  const p = palette();
  const key = p.a.map((v) => Math.round(v * 32)).join() + p.light;
  if (key === thumbKey) {
    for (const id of IDS) if (thumbUrls[id]) show(id, thumbUrls[id]);
    if (IDS.every((id) => id in thumbUrls)) return;
  } else (thumbKey = key), (thumbUrls = {});
  const run = ++thumbRun;
  const c = document.createElement('canvas');
  c.width = 192;
  c.height = 120;
  const rr = renderer(c);
  if (!rr) return;
  const todo = IDS.filter((id) => !(id in thumbUrls));
  // stops once the picker is closed or hidden
  const shown = () => [...document.querySelectorAll('[data-live-thumb]')].some((el) => el.offsetParent);
  const next = () => {
    const id = todo.shift();
    if (!id || run !== thumbRun || key !== thumbKey || !shown()) return void rr.gl.getExtension('WEBGL_lose_context')?.loseContext();
    if (rr.draw(id, SCENES[id].still, p)) show(id, (thumbUrls[id] = c.toDataURL('image/jpeg', 0.85)));
    else thumbUrls[id] = '';
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}
