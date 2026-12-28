// Music visualizer for the full screen player: a ring around the cover, soft lights around it (aura),
// or a horizon of dots the cover sits on.
// Data comes from player.spectrum(): the real sound that plays, read with WebAudio in the browser /
// desktop and from the player itself on Android (songs and podcasts). Without sound the visualizer rests.
export const VIZ_MODES = ['off', 'ring', 'aura', 'horizon'];
/** Styles of older versions (bars, wave) map to the nearest current one. */
export const vizMode = (m) => (m === 'bars' ? 'horizon' : m === 'wave' ? 'aura' : m);
export const MINI_MODES = ['off', 'pulse', 'shine', 'sparks', 'ripples', 'aurora'];
/** Mini player styles of older versions (bars, wave, glow) map to the nearest current one. */
export const miniVizMode = (m) => (m === 'bars' ? 'sparks' : m === 'wave' ? 'pulse' : m === 'glow' ? 'shine' : m);
const N = 64;
// cover size in the aura and horizon styles, and how far the horizon lifts it (share of the cover; the CSS uses the same)
const AURA_SCALE = 0.76;
const HORIZON_SCALE = 0.64;
const HORIZON_LIFT = 0.1;
// aura lights: [first band, last band, distance from the centre, size, growth with the sound, turn speed, colour, start angle];
// distance and size are shares of half the cover
const AURA = [
  [0, 6, 0.5, 1.25, 0.5, 0.05, 0, 0.4],
  [3, 10, 0.55, 1.15, 0.5, 0.05, 0, 3.5],
  [12, 22, 0.85, 0.8, 0.45, -0.08, 1, 1.2],
  [20, 30, 0.85, 0.75, 0.45, -0.08, 1, 3.3],
  [28, 38, 0.85, 0.75, 0.45, -0.08, 1, 5.4],
  [38, 48, 1.05, 0.45, 0.4, 0.13, 2, 0.2],
  [46, 56, 1.05, 0.42, 0.4, 0.13, 2, 2.3],
  [54, 63, 1.05, 0.4, 0.4, 0.13, 2, 4.4]
];
const sprites = new Map();
/** A soft round light in one colour, drawn once and then only scaled (no blur filter or shadow per frame). */
function lightSprite(col, hot) {
  const key = hot ? col + '*' : col;
  let s = sprites.get(key);
  if (s) {
    // most recently used last, so the oldest one goes first when the cache is full
    sprites.delete(key);
    sprites.set(key, s);
    return s;
  }
  if (sprites.size >= 256) sprites.delete(sprites.keys().next().value);
  s = document.createElement('canvas');
  s.width = s.height = 128;
  const g = s.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  // falls off close to a bell curve, so lights on top of each other show no edges
  for (const [o, a] of [[0, 1], [0.25, 0.78], [0.5, 0.4], [0.7, 0.15], [0.85, 0.05], [1, 0]]) gr.addColorStop(o, `rgba(255,255,255,${a})`);
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = col;
  g.fillRect(0, 0, 128, 128);
  if (hot) {
    // a small bright core for the highs
    g.globalCompositeOperation = 'source-over';
    const c = g.createRadialGradient(64, 64, 0, 64, 64, 20);
    c.addColorStop(0, 'rgba(255,255,255,0.7)');
    c.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = c;
    g.fillRect(0, 0, 128, 128);
  }
  sprites.set(key, s);
  return s;
}

/** Settings shared by both visualizers: how strong they react, which part of the sound counts most, colours. */
export const vizTune = { sens: 1, bass: 1, mid: 1, high: 1, color: 'accent', speed: 1, delay: 0 };
const weightAt = (i) => {
  // smooth blend: lows up to band 14, mids around 28, highs from 44
  const x = i / (N - 1);
  const wb = Math.max(0, 1 - x / 0.28);
  const wh = Math.max(0, (x - 0.55) / 0.45);
  const wm = Math.max(0, 1 - wb - wh);
  return wb * vizTune.bass + wm * vizTune.mid + wh * vizTune.high;
};
/** Rainbow or accent colours for this moment: [from, to] plus a hue offset for per bar colouring. */
function palette(base) {
  if (vizTune.color === 'flow') {
    // rainbow gradient: just two colour points that run through all hues together
    const h = ((performance.now() / 1000) * 40 * vizTune.speed) % 360;
    return [`hsl(${h} 90% 62%)`, `hsl(${(h + 110) % 360} 90% 62%)`];
  }
  if (vizTune.color !== 'rainbow') return base;
  const h = ((performance.now() / 1000) * 40 * vizTune.speed) % 360;
  return [`hsl(${h} 90% 62%)`, `hsl(${(h + 70) % 360} 90% 62%)`, h];
}

export class Visualizer {
  constructor(player) {
    this.player = player;
    this.mode = 'off';
    this.bands = new Float32Array(N);
    this.smooth = new Float32Array(N);
    this.peaks = new Float32Array(N);
    this.canvas = null;
    this.box = null;
    this.raf = 0;
    this.running = false;
    this.real = false;
    this.colors = ['#4c8dff', '#9b7bff'];
    this.frame = 0;
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.covSide = 0;
    this.covAt = 0;
  }

  attach(box) {
    if (this.box === box && this.canvas?.isConnected) return;
    this.box = box;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'viz';
    this.canvas.setAttribute('aria-hidden', 'true');
    box.prepend(this.canvas);
  }

  setMode(mode) {
    mode = vizMode(mode);
    this.mode = VIZ_MODES.includes(mode) ? mode : 'off';
    this.covSide = 0;
    this.box?.closest('.fs')?.setAttribute('data-viz', this.mode);
    if (this.mode === 'off') this.stop();
  }

  start() {
    if (this.running || this.mode === 'off' || !this.canvas) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.drawFrame();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    if (this.box) this.box.style.removeProperty('--pulse');
  }

  drawFrame() {
    this.#draw();
  }
  /** Read and smooth the sound for this frame; also refreshes the colours. */
  readFrame() {
    if (this.frame++ % 30 === 0) {
      const cs = getComputedStyle(document.documentElement);
      this.base = [cs.getPropertyValue('--accent').trim() || '#4c8dff', cs.getPropertyValue('--accent2').trim() || cs.getPropertyValue('--accent').trim() || '#9b7bff'];
    }
    this.colors = palette(this.base || this.colors);
    this.#read();
  }
  gradient(g, x0, y0, x1, y1) {
    return this.#grad(g, x0, y0, x1, y1);
  }
  size() {
    return this.#size();
  }

  #size(cap = 2) {
    const c = this.canvas;
    const r = c.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, cap);
    const w = Math.round(r.width * dpr);
    const h = Math.round(r.height * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    return { w, h, dpr };
  }

  #read() {
    // the mini player and the big player read the same sound once per frame
    const now = performance.now();
    // only a reading made by the other visualizer is reused, never one's own (that would freeze the bars)
    if (this.shared && this.shared.at > now - 8 && this.shared.by !== this) {
      this.smooth.set(this.shared.smooth);
      this.peaks.set(this.shared.peaks);
      this.real = this.shared.real;
      return;
    }
    if (this.shared) {
      this.shared.at = now;
      this.shared.by = this;
    }
    this.real = this.player.spectrum(this.bands);
    if (this.real) this.#delay(now);
    // no sound to read (song paused, still starting, or a platform player without access to its sound):
    // the bars sink and rest, nothing is made up
    if (!this.real) this.bands.fill(0);
    if (this.real) {
      // the real sound gets louder and quieter with the volume (and jumps after a seek): an automatic level
      // keeps the bars the same size whatever the volume is, and limits sudden jumps
      let lvl = 0;
      for (let i = 0; i < N; i++) lvl = Math.max(lvl, this.bands[i]);
      const now2 = performance.now();
      const gap = now2 - (this.lastReal || 0);
      this.lastReal = now2;
      if (!this.agc || gap > 1500) this.agc = Math.max(0.15, lvl);
      else this.agc = lvl > this.agc ? this.agc + (lvl - this.agc) * 0.05 : this.agc * 0.996 + lvl * 0.004;
      const g = 0.8 / Math.max(0.06, this.agc);
      for (let i = 0; i < N; i++) this.bands[i] = Math.min(1, this.bands[i] * g);
    }
    for (let i = 0; i < N; i++) this.bands[i] = Math.min(1, this.bands[i] * vizTune.sens * weightAt(i));
    const settling = performance.now() - (this.player.seekedAt || 0) < 700;
    const up = this.calm || settling ? 0.12 : 0.62;
    const down = this.calm ? 0.06 : 0.14;
    for (let i = 0; i < N; i++) {
      const v = this.bands[i];
      const s = this.smooth[i];
      this.smooth[i] = v > s ? s + (v - s) * up : s + (v - s) * down;
      this.peaks[i] = Math.max(this.smooth[i], this.peaks[i] - 0.008);
    }
  }

  /** Bluetooth and some sound cards play later than the screen: the bars wait for the sound to reach the ear. */
  #delay(now) {
    const ms = vizTune.delay > 0 ? vizTune.delay : this.player.outputLatency?.() || 0;
    if (ms < 15) {
      this.hist = null;
      return;
    }
    const h = (this.hist ||= []);
    h.push({ t: now, b: Float32Array.from(this.bands) });
    while (h.length > 2 && h[1].t <= now - ms) h.shift();
    if (h.length > 90) h.splice(0, h.length - 90);
    if (h[0].t <= now - ms + 20) this.bands.set(h[0].b);
    else this.bands.fill(0);
  }

  #draw() {
    if (this.frame++ % 30 === 0) {
      const cs = getComputedStyle(document.documentElement);
      this.base = [cs.getPropertyValue('--accent').trim() || '#4c8dff', cs.getPropertyValue('--accent2').trim() || cs.getPropertyValue('--accent').trim() || '#9b7bff'];
    }
    this.colors = palette(this.base || this.colors);
    this.#read();
    // the aura is only soft light: few pixels look the same once the browser scales it up; fine dots need no more than 1.5
    const { w, h, dpr } = this.#size(this.mode === 'aura' ? 0.5 : this.mode === 'horizon' ? 1.5 : 2);
    const g = this.canvas.getContext('2d');
    g.clearRect(0, 0, w, h);
    if (!w || !h) return;
    let bass = 0;
    for (let i = 0; i < 6; i++) bass += this.smooth[i];
    bass /= 6;
    // horizon keeps the cover still on its line
    if (this.mode === 'horizon') this.box.style.removeProperty('--pulse');
    else this.box.style.setProperty('--pulse', (1 + bass * (this.calm ? 0.02 : 0.06)).toFixed(4));
    if (this.mode === 'ring') this.#ring(g, w, h, dpr, bass);
    else if (this.mode === 'aura') this.#aura(g, w, h, dpr);
    else if (this.mode === 'horizon') this.#horizon(g, w, h, dpr, bass);
  }

  #grad(g, x0, y0, x1, y1) {
    const gr = g.createLinearGradient(x0, y0, x1, y1);
    if (this.colors[2] != null) {
      // rainbow: the whole spectrum of hues along the shape, slowly moving
      for (let k = 0; k <= 6; k++) gr.addColorStop(k / 6, `hsl(${(this.colors[2] + k * 60) % 360} 90% 62%)`);
      return gr;
    }
    gr.addColorStop(0, this.colors[0]);
    gr.addColorStop(1, this.colors[1]);
    return gr;
  }

  // spectrum radiating from a circle around the (shrunken) cover
  #ring(g, w, h, dpr, bass) {
    const cx = w / 2;
    const cy = h / 2;
    // the ring is measured on the cover itself, so cover, gap and bars keep the same proportions at every window size
    // (the box around the cover is not square when the window is large, and the gap would grow with it)
    const cov = this.box?.querySelector('.cover.huge');
    const cs = cov ? Math.min(cov.offsetWidth, cov.offsetHeight) * dpr : 0;
    const side = cs > 0 ? Math.min(cs, Math.min(w, h) / 1.36) : Math.min(w, h) / 1.36;
    const r0 = side * 0.33 * (1 + bass * 0.04);
    const len = side * 0.16;
    const n = 96;
    g.lineCap = 'round';
    g.lineWidth = Math.max(2 * dpr, ((2 * Math.PI * r0) / n) * 0.55);
    g.strokeStyle = this.#grad(g, cx - r0, cy - r0, cx + r0, cy + r0);
    g.shadowColor = this.colors[1];
    g.shadowBlur = 16 * dpr;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      // mirror left / right so bass sits at the bottom on both sides
      const half = i < n / 2 ? i : n - 1 - i;
      const v = this.smooth[Math.floor((half / (n / 2)) * (N - 8))];
      const a = Math.PI / 2 + (i / n) * Math.PI * 2;
      const l = 3 * dpr + Math.sqrt(v) * len;
      g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * (r0 + l), cy + Math.sin(a) * (r0 + l));
    }
    g.stroke();
    g.shadowBlur = 0;
    g.globalAlpha = 0.25 + bass * 0.5;
    g.lineWidth = 1.5 * dpr;
    // a tiny canvas has no room for the inner circle (a negative radius throws and would stop the loop)
    if (r0 - 6 * dpr > 0) {
      g.beginPath();
      g.arc(cx, cy, r0 - 6 * dpr, 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  /** Size of the cover in canvas pixels, measured now and then (not every frame: that would force a layout). */
  #cover(w, h, dpr) {
    if (!this.covSide || this.covAt++ % 30 === 0) {
      const cov = this.box?.querySelector('.cover.huge');
      this.covSide = cov ? Math.min(cov.offsetWidth, cov.offsetHeight) * dpr : 0;
      this.light = document.documentElement.dataset.mode === 'light';
    }
    return this.covSide || Math.min(w, h) / 1.36;
  }

  /** Colour for part k of the sound (0 lows, 1 mids, 2 highs). Moving hues (rainbow, gradient) are rounded to 6°, so the
   *  light sprites and the dot field come from a cache instead of being drawn again every frame. */
  #tone(k) {
    const c = vizTune.color;
    if (c !== 'rainbow' && c !== 'flow') return this.colors[k === 1 ? 1 : 0];
    const h0 = ((performance.now() / 1000) * 40 * vizTune.speed) % 360;
    const off = c === 'rainbow' ? k * 70 : k === 1 ? 110 : 0;
    return `hsl(${(Math.round((h0 + off) / 6) * 6) % 360} 90% 62%)`;
  }

  // soft lights drifting around the cover: large slow ones for the bass, smaller ones for the mids, small bright ones for the highs
  #aura(g, w, h, dpr) {
    const now = performance.now();
    const dt = Math.min(0.05, (now - (this.auraT || now)) / 1000);
    this.auraT = now;
    const hc = (this.#cover(w, h, dpr) * AURA_SCALE) / 2;
    const cx = w / 2;
    const cy = h / 2;
    const lim = Math.min(w, h) / 2;
    const ph = (this.auraPh ||= AURA.map((l) => l[7]));
    let energy = 0;
    for (let i = 0; i < N; i++) energy += this.smooth[i];
    energy /= N;
    g.globalCompositeOperation = this.light ? 'source-over' : 'lighter';
    for (let j = 0; j < AURA.length; j++) {
      const [a, b, dist, size, swell, speed, slot] = AURA[j];
      let v = 0;
      for (let i = a; i < b; i++) v += this.smooth[i];
      v = Math.sqrt(v / (b - a));
      // the lights move faster when the music is louder and stand still with reduced motion
      if (!this.calm) ph[j] += dt * speed * (0.4 + energy * 2.2);
      const d = hc * dist * (1 + v * 0.18);
      const x = cx + Math.cos(ph[j]) * d;
      const y = cy + Math.sin(ph[j]) * d;
      // never past the canvas edge, where the soft light would be cut off
      const r = Math.min(hc * (size + swell * v), lim - d);
      if (r <= 0) continue;
      g.globalAlpha = Math.min(1, (0.2 + v * 0.65) * (this.light ? 0.9 : 0.72));
      g.drawImage(lightSprite(this.#tone(slot), slot === 2), x - r, y - r, r * 2, r * 2);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  // a row of fine dots the cover sits on: the lows rise at the outer ends, the highs towards the middle, with a mirror below
  #horizon(g, w, h, dpr, bass) {
    const sp = Math.max(6, Math.round(9 * dpr));
    const cs = this.#cover(w, h, dpr);
    const hcv = (cs * HORIZON_SCALE) / 2;
    const hy = Math.round((h / 2 - cs * HORIZON_LIFT + hcv) / sp) * sp;
    const cols = Math.min(256, Math.floor(w / sp));
    const ox = Math.round((w - cols * sp) / 2);
    const maxRows = Math.max(1, Math.floor((hy / sp) * 0.8));
    const reflRows = Math.max(0, Math.floor((h - hy) / sp));
    this.#dotField(g, cols * sp, h, hy, sp);
    // a pool of light on the horizon under the cover, brighter with the bass (drawn first, so it lies behind the dots)
    g.globalAlpha = Math.min(1, (this.light ? 0.22 : 0.16) + bass * 0.5);
    const gw = Math.min(w, hcv * 4.2);
    const gh = Math.min(h - hy, hcv * 0.5) * 2;
    g.drawImage(lightSprite(this.#tone(0), false), w / 2 - gw / 2, hy - gh / 2, gw, gh);
    g.globalAlpha = 1;
    const half = (cols - 1) / 2 || 1;
    const lv = (this.hLv ||= new Float32Array(256));
    const field = this.hField;
    for (let i = 0; i < cols; i++) {
      const m = Math.min(i, cols - 1 - i) / half;
      const k = Math.min(N - 1, Math.floor(m * 56));
      const tilt = 0.85 + m * 0.45;
      const v = Math.min(1, this.smooth[k] ** 0.8 * tilt);
      lv[i] = Math.min(1, this.peaks[k] ** 0.8 * tilt);
      // the first row always stays: it draws the horizon itself, also in silence
      const rows = Math.max(1, Math.round(v * maxRows));
      const x = i * sp;
      // each column is copied from the coloured dot field: two image copies per column, no per-dot drawing
      g.drawImage(field, x, hy - rows * sp, sp, rows * sp, ox + x, hy - rows * sp, sp, rows * sp);
      const rr = Math.min(reflRows, Math.round(rows * 0.6));
      if (rr) g.drawImage(field, x, hy, sp, rr * sp, ox + x, hy, sp, rr * sp);
    }
    // the highest point of each column floats up with the sound and sinks back slowly
    g.globalAlpha = 0.9;
    g.fillStyle = this.colors[2] != null ? this.#grad(g, 0, 0, w, 0) : this.colors[1];
    g.beginPath();
    const pr = sp * 0.2;
    for (let i = 0; i < cols; i++) {
      const p = lv[i] * maxRows;
      if (p < 1.6) continue;
      const x = ox + i * sp + sp / 2;
      const y = hy - p * sp - sp / 2;
      g.moveTo(x + pr, y);
      g.arc(x, y, pr, 0, Math.PI * 2);
    }
    g.fill();
    g.globalAlpha = 1;
  }

  /** The full grid of dots, already coloured and faded, drawn off screen only when size or colours change. */
  #dotField(g, fw, h, hy, sp) {
    const geo = `${fw}|${h}|${hy}|${sp}`;
    const moving = vizTune.color === 'rainbow' || vizTune.color === 'flow';
    const col = moving ? this.#tone(0) + this.#tone(1) : this.colors.join('|');
    if (this.hGeo === geo && this.hCol === col) return;
    // moving colours follow about twice a second, not every frame
    if (this.hGeo === geo && moving && this.frame - (this.hAt || 0) < 30) return;
    this.hGeo = geo;
    this.hCol = col;
    this.hAt = this.frame;
    const c = (this.hField ||= document.createElement('canvas'));
    if (c.width !== fw || c.height !== h) {
      c.width = fw;
      c.height = h;
    }
    const f = c.getContext('2d');
    f.globalCompositeOperation = 'source-over';
    f.clearRect(0, 0, fw, h);
    if (this.hTileSp !== sp) {
      // one dot, repeated as a pattern: made once per dot size
      const tile = document.createElement('canvas');
      tile.width = tile.height = sp;
      const t = tile.getContext('2d');
      t.fillStyle = '#fff';
      t.beginPath();
      t.arc(sp / 2, sp / 2, sp * 0.16, 0, Math.PI * 2);
      t.fill();
      this.hPat = f.createPattern(tile, 'repeat');
      this.hTileSp = sp;
    }
    f.fillStyle = this.hPat;
    f.fillRect(0, 0, fw, h);
    const y0 = hy / h;
    f.globalCompositeOperation = 'source-in';
    if (this.colors[2] != null) f.fillStyle = this.#grad(f, 0, 0, fw, 0);
    else {
      const tint = f.createLinearGradient(0, 0, 0, h);
      const c0 = moving ? this.#tone(0) : this.colors[0];
      tint.addColorStop(0, moving ? this.#tone(1) : this.colors[1]);
      tint.addColorStop(y0, c0);
      tint.addColorStop(1, c0);
      f.fillStyle = tint;
    }
    f.fillRect(0, 0, fw, h);
    // fades: a little towards the top, the mirror below the horizon more and more
    f.globalCompositeOperation = 'destination-out';
    const fade = f.createLinearGradient(0, 0, 0, h);
    fade.addColorStop(0, 'rgba(0,0,0,0.8)');
    fade.addColorStop(y0 * 0.55, 'rgba(0,0,0,0.25)');
    fade.addColorStop(y0, 'rgba(0,0,0,0)');
    fade.addColorStop(Math.min(1, y0 + sp / h), 'rgba(0,0,0,0.5)');
    fade.addColorStop(1, 'rgba(0,0,0,1)');
    f.fillStyle = fade;
    f.fillRect(0, 0, fw, h);
    f.globalCompositeOperation = 'source-over';
  }
}

/** Turn a linear FFT (0..255 per bin, bin 0 = 0 Hz) into N log-spaced bands from 40 Hz to 16 kHz, 0..1. */
export function toBands(bins, sampleRate, out) {
  const hzPerBin = sampleRate / 2 / bins.length;
  const lo = Math.log(40);
  const hi = Math.log(16000);
  for (let i = 0; i < out.length; i++) {
    const f0 = Math.exp(lo + ((hi - lo) * i) / out.length);
    const f1 = Math.exp(lo + ((hi - lo) * (i + 1)) / out.length);
    const b0 = Math.max(1, Math.floor(f0 / hzPerBin));
    const b1 = Math.min(bins.length - 1, Math.max(b0, Math.ceil(f1 / hzPerBin)));
    let m = 0;
    for (let b = b0; b <= b1; b++) if (bins[b] > m) m = bins[b];
    out[i] = m / 255;
  }
  return out;
}


// ---------- mini player ----------
// canvas pixels per CSS pixel for each style: soft light needs few, the fine line and dots more
const MINI_DPR = { pulse: 2, shine: 0.5, sparks: 1.5, ripples: 1.5, aurora: 1 };
// moving hues (rainbow, gradient) in 6° steps: the colour strings are made once, never per frame
const HUES = Array.from({ length: 60 }, (_, i) => `hsl(${i * 6} 90% 62%)`);
const RING_MAX = 8;
const FRONT_MAX = 8;
// aurora: [share of the ribbon's thickness, opacity]; drawn on top of each other they add up to about 0.27 in the core
const AURORA_LAYERS = [
  [1, 0.08],
  [0.55, 0.1],
  [0.2, 0.12]
];
const glows = new Map();
/** A soft round light in one colour (bell curve, optionally a bright core), drawn once and then only scaled. */
function miniGlow(col, hot) {
  const key = hot ? col + '*' : col;
  let s = glows.get(key);
  if (s) {
    glows.delete(key);
    glows.set(key, s);
    return s;
  }
  // room for every 6° hue of all three parts of the sound, so moving colours never draw a new one per frame
  if (glows.size >= 240) glows.delete(glows.keys().next().value);
  s = document.createElement('canvas');
  s.width = s.height = 64;
  const g = s.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [o, a] of [[0, 1], [0.25, 0.78], [0.5, 0.4], [0.7, 0.15], [0.85, 0.05], [1, 0]]) gr.addColorStop(o, `rgba(255,255,255,${a})`);
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = col;
  g.fillRect(0, 0, 64, 64);
  if (hot) {
    g.globalCompositeOperation = 'source-over';
    const c = g.createRadialGradient(32, 32, 0, 32, 32, 10);
    c.addColorStop(0, 'rgba(255,255,255,0.7)');
    c.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = c;
    g.fillRect(0, 0, 64, 64);
  }
  glows.set(key, s);
  return s;
}
let probe = null;
/** A colour turned by dh degrees, its saturation scaled and its lightness capped (only when the colours change). */
function shade(col, dh, sMul, maxL) {
  probe ||= document.createElement('canvas').getContext('2d');
  probe.fillStyle = '#000';
  probe.fillStyle = col;
  const v = probe.fillStyle;
  let r, g, b;
  if (v[0] === '#') [r, g, b] = [1, 3, 5].map((k) => parseInt(v.slice(k, k + 2), 16) / 255);
  else [r, g, b] = (v.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map((x) => x / 255);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  let h = 0;
  const sa = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + dh + 720) % 360;
  return `hsl(${Math.round(h)} ${Math.round(Math.min(1, sa * sMul) * 100)}% ${Math.round(Math.min(l, maxL) * 100)}%)`;
}
/** White pulse head, facing right or left: bright at the front, a long fading trail, a soft glow under the line. */
function cometShape(left) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 32;
  const g = c.getContext('2d');
  const x = g.createLinearGradient(left ? 256 : 0, 0, left ? 0 : 256, 0);
  for (const [o, a] of [[0, 0], [0.45, 0.12], [0.8, 0.45], [0.96, 1], [1, 0]]) x.addColorStop(o, `rgba(255,255,255,${a})`);
  g.fillStyle = x;
  g.fillRect(0, 0, 256, 32);
  g.globalCompositeOperation = 'destination-in';
  const y = g.createLinearGradient(0, 0, 0, 32);
  for (const [o, a] of [[0, 1], [0.14, 1], [0.24, 0.32], [0.55, 0.1], [1, 0]]) y.addColorStop(o, `rgba(0,0,0,${a})`);
  g.fillStyle = y;
  g.fillRect(0, 0, 256, 32);
  return c;
}
let cometWhite = null;

/** Small visualizer in the mini player, drawn behind the song name and buttons:
 *  pulse (a line on the top edge that beats with the bass), shine (soft light in the cover colours),
 *  sparks (fine dots, a mirrored spectrum), ripples (rings from the cover on bass hits), aurora (a ribbon behind the seek bar). */
export class MiniViz extends Visualizer {
  constructor(player, big) {
    super(player);
    this.shared = big ? (big.shared = big.shared || { at: 0, smooth: big.smooth, peaks: big.peaks, real: false }) : null;
    this.big = big;
    this.css = { w: 0, h: 0 };
    this.dim = { w: 0, h: 0, dpr: 1 };
    this.vis = true;
    this.raf = 0;
    // pools, so a beat never allocates
    this.rings = Array.from({ length: RING_MAX }, () => ({ t: -1e9, s: 0, k: 0 }));
    this.fronts = Array.from({ length: FRONT_MAX }, () => ({ t: -1e9, s: 0 }));
    this.pk = new Float32Array(512);
    this.gl = new Float32Array(512);
    this.ys = new Float32Array(64);
    this.ts = new Float32Array(64);
    this.lv = new Float32Array(3);
    this.ph = new Float32Array(2);
    // colours of this moment and everything made from them (rebuilt only when they change)
    this.t0 = this.t1 = this.t2 = '';
    this.pv = 0;
    this.gc = [{}, {}];
    this.hi = 0;
    this.#reset();
  }
  #reset() {
    for (const r of this.rings) r.t = -1e9;
    for (const f of this.fronts) f.t = -1e9;
    this.pk.fill(0);
    this.gl.fill(0);
    this.lv.fill(0);
    this.env = 0;
    this.lvl = 0;
    this.bMin = 0;
    this.bTop = 0;
    this.bPrev = 0;
    this.armed = true;
    this.lastBeat = 0;
    this.t = 0;
    this.bt = 0;
    this.ph[0] = 0;
    this.ph[1] = 2.1;
    this.ringK = 0;
  }
  attach(box) {
    if (this.box === box && this.canvas?.isConnected) return;
    this.box = box;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'miniviz';
    this.canvas.setAttribute('aria-hidden', 'true');
    box.prepend(this.canvas);
    // the size is measured only when it changes, never per frame (no layout work while it runs)
    this.ro?.disconnect();
    this.ro = new ResizeObserver(([e]) => {
      this.css = { w: e.contentRect.width, h: e.contentRect.height };
      this.#fit();
    });
    this.ro.observe(this.canvas);
    // hidden (no song yet on the phone, or scrolled away): no frames at all
    this.io?.disconnect();
    this.io = new IntersectionObserver(([e]) => {
      this.vis = e.isIntersecting;
      this.#kick();
    });
    this.io.observe(this.canvas);
    // theme or light / dark changed: other dots, other blending, maybe another layout
    this.mo?.disconnect();
    this.mo = new MutationObserver(() => this.refresh());
    this.mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode'] });
    this.g = this.canvas.getContext('2d');
    this.refresh();
  }
  /** Read theme and light / dark again and measure the layout. */
  refresh() {
    const root = document.documentElement;
    this.light = root.dataset.mode === 'light';
    const px = root.dataset.theme === 'mc';
    if (px !== this.px) {
      this.px = px;
      this.sGeo = '';
    }
    this.#layout();
  }
  #fit() {
    const dpr = Math.min(devicePixelRatio || 1, MINI_DPR[this.mode] || 1);
    const w = Math.round(this.css.w * dpr);
    const h = Math.round(this.css.h * dpr);
    if (this.canvas && (this.canvas.width !== w || this.canvas.height !== h)) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dim = { w, h, dpr };
    this.pv++;
    this.fk = '';
    this.#layout();
  }
  /** Where the small cover and the seek bar sit, in canvas pixels (on resize, style or theme change, and at start). */
  #layout() {
    if (!this.canvas || !this.box) return;
    const r = this.canvas.getBoundingClientRect();
    const d = this.dim.dpr;
    const c = this.box.querySelector('#np-cover')?.getBoundingClientRect();
    this.cov = c && c.width ? { x: (c.left - r.left + c.width / 2) * d, y: (c.top - r.top + c.height / 2) * d, r: (c.width / 2) * d } : { x: 34 * d, y: this.dim.h / 2, r: 22 * d };
    const t = this.box.querySelector('.controls .timeline .seek')?.getBoundingClientRect();
    this.tl = t && t.width ? { x0: (t.left - r.left) * d, x1: (t.right - r.left) * d, y: (t.top - r.top + t.height / 2) * d } : null;
  }
  setMode(mode) {
    mode = miniVizMode(mode);
    mode = MINI_MODES.includes(mode) ? mode : 'off';
    // the attribute first: it sets the canvas size the new style is measured with
    this.box?.setAttribute('data-miniviz', mode);
    if (mode !== this.mode) {
      this.mode = mode;
      this.#reset();
      if (this.canvas) this.#fit();
    }
    if (mode === 'off') this.stop();
  }
  start() {
    if (this.running || this.mode === 'off' || !this.canvas) return;
    this.running = true;
    this.t = 0;
    this.bt = 0;
    // the cover may have appeared or moved while it was stopped
    this.#layout();
    this.#kick();
  }
  #kick() {
    if (this.raf || !this.running || !this.vis) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (!this.running || !this.vis) return;
      this.drawFrame();
      this.#kick();
    });
  }
  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const r of this.rings) r.t = -1e9;
    for (const f of this.fronts) f.t = -1e9;
    this.env = 0;
  }
  size() {
    return this.dim;
  }
  /** Colour for part k of the sound (0 lows, 1 mids, 2 highs); no new string per frame. */
  #tone(k) {
    const c = vizTune.color;
    if (c !== 'rainbow' && c !== 'flow') return this.colors[k === 1 ? 1 : 0];
    const off = c === 'rainbow' ? k * 70 : k === 1 ? 110 : 0;
    return HUES[(this.hi + Math.round(off / 6)) % 60];
  }
  /** Take the colours of this frame; whatever is made from them (shades, gradients, the pulse head) is rebuilt only on a change. */
  #colours() {
    const c = vizTune.color;
    this.hi = c === 'rainbow' || c === 'flow' ? Math.round((((performance.now() / 1000) * 40 * vizTune.speed) % 360) / 6) % 60 : 0;
    const t0 = this.#tone(0);
    const t1 = this.#tone(1);
    const t2 = this.#tone(2);
    if (t0 === this.t0 && t1 === this.t1 && t2 === this.t2 && this.light === this.cLight) return;
    this.t0 = t0;
    this.t1 = t1;
    this.t2 = t2;
    this.cLight = this.light;
    this.pv++;
    const rainbow = c === 'rainbow';
    // a gradient that runs from the middle out: lows in the middle, mids at the ends (rainbow: hues side by side)
    this.mainStops = rainbow ? [0, 1, 2, 3, 2, 1, 0].map((k) => HUES[(this.hi + k * 7) % 60]) : [t1, t0, t1];
    // shine: lightness capped, so even a white or yellow cover gives a tint, never a bright patch behind the text
    const maxL = this.light ? 0.6 : 0.55;
    this.shineCols = [shade(t0, 0, 1, maxL), shade(t1, 0, 1, maxL), shade(t2, 0, 1, maxL)];
    // aurora: hue turned and softer, so it never takes the colour of the seek bar it lies behind
    this.auroraStops = this.mainStops.map((x) => shade(x, 35, 0.75, this.light ? 0.5 : 0.6));
    // pulse head in the current colour: two fixed canvases painted again, no new canvas
    cometWhite ||= [cometShape(false), cometShape(true)];
    this.comets ||= [0, 1].map(() => {
      const k = document.createElement('canvas');
      k.width = 256;
      k.height = 32;
      return k;
    });
    for (let i = 0; i < 2; i++) {
      const g = this.comets[i].getContext('2d');
      g.globalCompositeOperation = 'copy';
      g.drawImage(cometWhite[i], 0, 0);
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = t0;
      g.fillRect(0, 0, 256, 32);
    }
  }
  /** Horizontal gradient from x0 to x1 through the given stops; slot 0 for the main colours, 1 for the aurora. */
  #grad(g, slot, stops, x0, x1) {
    const c = this.gc[slot];
    if (c.v === this.pv && c.x0 === x0 && c.x1 === x1) return c.gr;
    const gr = g.createLinearGradient(x0, 0, x1, 0);
    const n = stops.length - 1;
    for (let k = 0; k <= n; k++) gr.addColorStop(k / n, stops[k]);
    c.v = this.pv;
    c.x0 = x0;
    c.x1 = x1;
    c.gr = gr;
    return gr;
  }
  #avg(a, b) {
    let v = 0;
    for (let i = a; i < b; i++) v += this.smooth[i];
    return v / (b - a);
  }
  /** Bass hits from the real sound: the bass jumps clearly above its last low point, at most about four a second.
   *  Read from the unsmoothed bands, so kicks stand out even when the music is loud all the time. */
  #beat(now, raw) {
    // its own clock: with reduced motion the drawing skips frames, the reading does not
    const dt = this.bt ? Math.min(0.05, (now - this.bt) / 1000) : 1 / 60;
    this.bt = now;
    let b = 0;
    const src = raw ? this.bands : this.smooth;
    for (let i = 0; i < 6; i++) b += src[i];
    b /= 6;
    this.bMin = Math.min(b, this.bMin + dt * 0.6);
    let hit = 0;
    if (this.armed && this.real && b > 0.2 && b - this.bMin > 0.16 && b > this.bPrev && now - this.lastBeat > 230) {
      hit = Math.min(1, 0.45 + (b - this.bMin) * 1.2);
      this.armed = false;
      this.lastBeat = now;
      this.bTop = b;
    } else if (!this.armed) {
      this.bTop = Math.max(this.bTop, b);
      // ready again once the bass has fallen back a little
      if (b < this.bTop - 0.08) {
        this.armed = true;
        this.bMin = b;
      }
    }
    this.bPrev = b;
    const lo = this.#avg(0, 6);
    this.lvl += (lo - this.lvl) * Math.min(1, dt * (lo > this.lvl ? 9 : 3));
    return this.calm ? 0 : hit;
  }
  drawFrame() {
    // while the big player is open it does the reading; the mini player just copies it
    const copied = !!(this.big?.running && this.shared);
    if (copied) {
      this.smooth.set(this.big.smooth);
      this.peaks.set(this.big.peaks);
      this.real = this.big.real;
      this.colors = this.big.colors;
      this.frame++;
    } else {
      this.readFrame();
      // the time stamp is set by the reading itself (only when it really measured)
      if (this.shared) this.shared.smooth = this.smooth;
    }
    const now = performance.now();
    const hit = this.#beat(now, !copied);
    // reduced motion: a still picture that changes slowly, redrawn three times less often
    if (this.calm && this.frame % 3) return;
    const dt = this.t ? Math.min(0.05, (now - this.t) / 1000) : 1 / 60;
    this.t = now;
    const { w, h, dpr } = this.dim;
    const g = this.g;
    if (!w || !h || !g) return;
    this.#colours();
    g.clearRect(0, 0, w, h);
    this.env = Math.max(hit, this.env * Math.exp(-dt * 4.5));
    if (this.mode === 'pulse') this.#pulse(g, w, h, dpr, now, hit);
    else if (this.mode === 'shine') this.#shine(g, w, h, dt);
    else if (this.mode === 'sparks') this.#sparks(g, w, h, dpr, dt);
    else if (this.mode === 'ripples') this.#ripples(g, w, dpr, now, hit);
    else if (this.mode === 'aurora') this.#aurora(g, w, h, dpr, dt);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  // a fine line on the top edge: each bass hit starts in the middle and runs to both ends with a fading trail
  #pulse(g, w, h, dpr, now, hit) {
    const cx = w / 2;
    if (hit) {
      let f = this.fronts[0];
      for (const x of this.fronts) if (x.t < f.t) f = x;
      f.t = now;
      f.s = hit;
    }
    const lh = Math.max(1, Math.round(1.5 * dpr));
    // the line itself: faint in silence, brighter with the bass; it fades out towards both ends (and rounded corners)
    g.globalAlpha = Math.min(1, (this.light ? 0.3 : 0.22) + this.lvl * 0.55);
    g.fillStyle = this.#grad(g, 0, this.mainStops, 0, w);
    g.fillRect(0, 0, w, lh);
    g.globalCompositeOperation = 'destination-out';
    g.globalAlpha = 1;
    g.fillStyle = this.#edgeFade(g, w);
    g.fillRect(0, 0, w, lh);
    g.globalCompositeOperation = this.light ? 'source-over' : 'lighter';
    // the heart of the beat: a glow in the middle that swells and fades
    if (this.env > 0.02) {
      g.globalAlpha = this.env * (this.light ? 0.5 : 0.7);
      const gw = w * 0.22;
      g.drawImage(miniGlow(this.t0, false), cx - gw / 2, -h * 0.9, gw, h * 1.8);
    }
    const speed = cx / 0.95;
    const right = this.comets[0];
    const left = this.comets[1];
    for (const f of this.fronts) {
      const d = ((now - f.t) / 1000) * speed;
      if (d >= cx) continue;
      const p = d / cx;
      g.globalAlpha = f.s * (1 - p) ** 1.4;
      const len = Math.min(d, w * 0.26) + 6 * dpr;
      g.drawImage(right, cx + d - len, 0, len, h);
      g.drawImage(left, cx - d, 0, len, h);
    }
  }
  /** Mask that takes the line away at both ends: 6 % on each side, at least the width of a rounded corner. */
  #edgeFade(g, w) {
    if (this.fk === w) return this.fm;
    const e = Math.min(0.2, Math.max(0.06, (24 * this.dim.dpr) / w));
    const m = g.createLinearGradient(0, 0, w, 0);
    m.addColorStop(0, 'rgba(0,0,0,1)');
    m.addColorStop(e, 'rgba(0,0,0,0)');
    m.addColorStop(1 - e, 'rgba(0,0,0,0)');
    m.addColorStop(1, 'rgba(0,0,0,1)');
    this.fk = w;
    this.fm = m;
    return m;
  }

  // soft light from below: the lows glow around the cover, the mids in the middle, the highs at the right end
  #shine(g, w, h, dt) {
    const lv = this.lv;
    for (let k = 0; k < 3; k++) {
      const v = Math.sqrt(k === 0 ? this.#avg(0, 8) : k === 1 ? this.#avg(10, 30) : this.#avg(32, 56));
      // slow breath: up in about a quarter second, down in about a second
      lv[k] += (v - lv[k]) * Math.min(1, dt * (v > lv[k] ? (this.calm ? 1.5 : 4) : this.calm ? 0.8 : 1.4));
    }
    // the text stays readable: plain blending (no adding up), a capped opacity and colours no lighter than 55 %
    const max = this.light ? 0.24 : 0.3;
    const c = this.cov;
    const wide = w > h * 8;
    const y = h * 0.92;
    const sc = this.shineCols;
    for (let k = 0; k < 3; k++) {
      const v = lv[k];
      const x = k === 0 ? c.x : w * (k === 1 ? (wide ? 0.5 : 0.56) : wide ? 0.86 : 0.9);
      const rx = (k === 0 ? Math.max(h * 1.4, c.r * 4.2) : k === 1 ? w * (wide ? 0.2 : 0.3) : wide ? w * 0.12 : h * 1.5) * (1 + v * (k === 1 ? 0.3 : 0.4));
      const ry = h * ((k === 0 ? 0.85 : k === 1 ? 0.7 : 0.75) + v * 0.4);
      g.globalAlpha = Math.min(max, 0.06 + v * 0.4);
      g.drawImage(miniGlow(sc[k], false), x - rx, y - ry, rx * 2, ry * 2);
    }
  }

  // fine dots along the bottom edge: the lows rise in the middle, the highs towards both ends; new peaks glimmer
  #sparks(g, w, h, dpr, dt) {
    const sp = Math.max(4, Math.round(5 * dpr));
    const cols = Math.min(512, Math.floor(w / sp));
    const rowsMax = Math.max(1, Math.floor(h / sp));
    const fw = cols * sp;
    const ox = Math.round((w - fw) / 2);
    const fh = rowsMax * sp;
    const field = this.#sparkField(fw, fh, sp);
    // the resting row: a faint dotted line, also in silence
    g.globalAlpha = this.light ? 0.4 : 0.3;
    g.drawImage(field, 0, fh - sp, fw, sp, ox, h - sp, fw, sp);
    g.globalAlpha = 1;
    const half = (cols - 1) / 2 || 1;
    const decay = Math.exp(-dt * 6);
    const pk = this.pk;
    const gl = this.gl;
    let any = false;
    for (let i = 0; i < cols; i++) {
      const m = Math.abs(i - half) / half;
      const k = Math.min(N - 1, Math.floor(m ** 0.9 * 56));
      const v = Math.min(1, this.smooth[k] ** 0.8 * (0.85 + m * 0.5));
      const rows = Math.max(0, Math.ceil(v * rowsMax - 0.3));
      if (rows) g.drawImage(field, i * sp, fh - rows * sp, sp, rows * sp, ox + i * sp, h - rows * sp, sp, rows * sp);
      // a clear new high for this column makes its top dot flash
      if (!this.calm && rows >= 2 && v > pk[i] + 0.07) gl[i] = 1;
      pk[i] = Math.max(v, pk[i] - dt * 0.45);
      gl[i] *= decay;
      if (gl[i] >= 0.06) any = true;
    }
    if (this.calm || !any) return;
    g.globalCompositeOperation = this.light ? 'source-over' : 'lighter';
    const glint = miniGlow(this.t1, !this.light);
    const s = sp * 2.6;
    for (let i = 0; i < cols; i++) {
      if (gl[i] < 0.06) continue;
      const m = Math.abs(i - half) / half;
      const k = Math.min(N - 1, Math.floor(m ** 0.9 * 56));
      const rows = Math.max(1, Math.ceil(Math.min(1, this.smooth[k] ** 0.8 * (0.85 + m * 0.5)) * rowsMax - 0.3));
      g.globalAlpha = gl[i];
      g.drawImage(glint, ox + i * sp + sp / 2 - s / 2, h - Math.min(rows, rowsMax) * sp + sp / 2 - s / 2, s, s);
    }
  }
  /** All dots of the strip, coloured and faded at the ends, drawn off screen only when size or colours change. */
  #sparkField(fw, fh, sp) {
    const moving = vizTune.color === 'rainbow' || vizTune.color === 'flow';
    if (this.sGeo === fw * 1e6 + fh * 100 + sp && (this.sV === this.pv || (moving && this.frame - this.sAt < 30))) return this.sField;
    this.sGeo = fw * 1e6 + fh * 100 + sp;
    this.sV = this.pv;
    this.sAt = this.frame;
    const c = (this.sField ||= document.createElement('canvas'));
    if (c.width !== fw || c.height !== fh) {
      c.width = fw;
      c.height = fh;
    }
    const f = c.getContext('2d');
    f.globalCompositeOperation = 'source-over';
    f.clearRect(0, 0, fw, fh);
    if (this.tileSp !== sp || this.tilePx !== this.px) {
      // one dot, repeated as a pattern: made once per dot size and theme
      const tile = document.createElement('canvas');
      tile.width = tile.height = sp;
      const t = tile.getContext('2d');
      t.fillStyle = '#fff';
      if (this.px) {
        // Pixel: square dots on whole pixels
        const q = Math.max(2, Math.round(sp * 0.34));
        t.fillRect(Math.round((sp - q) / 2), Math.round((sp - q) / 2), q, q);
      } else {
        t.beginPath();
        t.arc(sp / 2, sp / 2, sp * 0.18, 0, Math.PI * 2);
        t.fill();
      }
      this.tile = f.createPattern(tile, 'repeat');
      this.tileSp = sp;
      this.tilePx = this.px;
    }
    f.fillStyle = this.tile;
    f.fillRect(0, 0, fw, fh);
    f.globalCompositeOperation = 'source-in';
    const gr = f.createLinearGradient(0, 0, fw, 0);
    const st = this.mainStops;
    for (let k = 0; k < st.length; k++) gr.addColorStop(k / (st.length - 1), st[k]);
    f.fillStyle = gr;
    f.fillRect(0, 0, fw, fh);
    // fades: the upper dots a little, both ends fully (no dots poking out of rounded corners)
    f.globalCompositeOperation = 'destination-out';
    const v = f.createLinearGradient(0, 0, 0, fh);
    v.addColorStop(0, 'rgba(0,0,0,0.35)');
    v.addColorStop(1, 'rgba(0,0,0,0)');
    f.fillStyle = v;
    f.fillRect(0, 0, fw, fh);
    const e = Math.min(0.2, Math.max(0.05, (26 * this.dim.dpr) / fw));
    const x = f.createLinearGradient(0, 0, fw, 0);
    x.addColorStop(0, 'rgba(0,0,0,1)');
    x.addColorStop(e, 'rgba(0,0,0,0)');
    x.addColorStop(1 - e, 'rgba(0,0,0,0)');
    x.addColorStop(1, 'rgba(0,0,0,1)');
    f.fillStyle = x;
    f.fillRect(0, 0, fw, fh);
    f.globalCompositeOperation = 'source-over';
    return c;
  }

  // calm rings: each bass hit sends one out from the small cover, it grows across the bar and fades
  #ripples(g, w, dpr, now, hit) {
    const c = this.cov;
    if (hit) {
      let r = this.rings[0];
      for (const x of this.rings) if (x.t < r.t) r = x;
      r.t = now;
      r.s = hit;
      r.k = this.ringK = (this.ringK + 1) % 2;
    }
    g.globalCompositeOperation = this.light ? 'source-over' : 'lighter';
    // a soft halo behind the cover, with the bass
    const hr = c.r * (1.7 + this.lvl * 0.5 + this.env * 0.5);
    g.globalAlpha = Math.min(0.6, 0.1 + this.lvl * 0.3 + this.env * 0.25);
    g.drawImage(miniGlow(this.t0, false), c.x - hr * 1.6, c.y - hr, hr * 3.2, hr * 2);
    const far = Math.max(c.x, w - c.x) * 0.8;
    const life = 2.4;
    for (const r of this.rings) {
      const p = (now - r.t) / 1000 / life;
      if (p < 0 || p >= 1) continue;
      // fast at first, then slower and slower
      const rad = c.r * 1.05 + (far - c.r) * (1 - (1 - p) ** 2.4);
      g.globalAlpha = r.s * (1 - p) ** 1.7 * (this.light ? 0.75 : 0.85);
      g.strokeStyle = r.k ? this.t1 : this.t0;
      g.lineWidth = Math.max(1, dpr * (1.8 - p));
      g.beginPath();
      g.arc(c.x, c.y, rad, 0, Math.PI * 2);
      g.stroke();
    }
  }

  // a flowing ribbon of colour behind the seek bar: it waves with the mids, ripples with the highs.
  // Kept soft (about a quarter opacity in the core) and in a turned hue, so the seek bar and the times stay clear.
  #aurora(g, w, h, dpr, dt) {
    const tl = this.tl;
    // desktop: only the length of the seek bar, the times beside it stay free; phone: above the progress line at the bottom
    const x0 = tl ? tl.x0 : 0;
    const x1 = tl ? tl.x1 : w;
    const floor = tl ? h : h - 4 * dpr;
    const yc = tl ? tl.y : h - 12 * dpr;
    const amp = (tl ? 7 : 4) * dpr;
    const thick = (tl ? 10 : 6) * dpr;
    const mid = Math.sqrt(this.#avg(12, 34));
    const hi = Math.sqrt(this.#avg(34, 58));
    const ph = this.ph;
    if (!this.calm) {
      ph[0] += dt * (0.5 + mid * 2.2);
      ph[1] += dt * (0.7 + hi * 3);
    }
    const n = 40;
    const ys = this.ys;
    const ts = this.ts;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = this.#grad(g, 1, this.auroraStops, x0, x1);
    for (let rb = 0; rb < 2; rb++) {
      const o = rb * 1.9;
      const sc = rb ? 0.6 : 1;
      for (let j = 0; j <= n; j++) {
        const u = j / n;
        const k = 12 + Math.round(u * 44);
        const v = Math.sqrt((this.smooth[k - 1] + this.smooth[k] + this.smooth[k + 1]) / 3);
        const taper = Math.sin(Math.PI * u) ** 0.7;
        ys[j] = yc + taper * (amp * (0.3 + mid) * Math.sin(u * 5.4 + ph[0] + o) + amp * 0.45 * hi * Math.sin(u * 13 - ph[1] - o));
        ts[j] = thick * sc * taper * (0.3 + v * 1.1);
      }
      // three layers from a wide faint veil to the core look soft without any blur; the second ribbon at half strength
      for (let L = 0; L < AURORA_LAYERS.length; L++) {
        const s = AURORA_LAYERS[L][0];
        g.globalAlpha = AURORA_LAYERS[L][1] * (rb ? 0.5 : 1);
        g.beginPath();
        for (let j = 0; j <= n; j++) {
          const x = x0 + ((x1 - x0) * j) / n;
          const y = Math.min(floor, ys[j] - ts[j] * s);
          if (j) g.lineTo(x, y);
          else g.moveTo(x, y);
        }
        for (let j = n; j >= 0; j--) g.lineTo(x0 + ((x1 - x0) * j) / n, Math.min(floor, ys[j] + ts[j] * s));
        g.closePath();
        g.fill();
      }
    }
  }
}
