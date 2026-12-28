// Music visualizer for the full screen player: a ring around the cover, soft lights around it (aura),
// or a horizon of dots the cover sits on.
// Data comes from player.spectrum(): the real sound that plays, read with WebAudio in the browser /
// desktop and from the player itself on Android (songs and podcasts). Without sound the visualizer rests.
export const VIZ_MODES = ['off', 'ring', 'aura', 'horizon'];
/** Styles of older versions (bars, wave) map to the nearest current one. */
export const vizMode = (m) => (m === 'bars' ? 'horizon' : m === 'wave' ? 'aura' : m);
export const MINI_MODES = ['off', 'bars', 'wave', 'glow'];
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

/** Small visualizer in the mini player: bars, a wave or a soft glow, behind the song name. */
export class MiniViz extends Visualizer {
  constructor(player, big) {
    super(player);
    this.shared = big ? (big.shared = big.shared || { at: 0, smooth: big.smooth, peaks: big.peaks, real: false }) : null;
    this.big = big;
    this.dim = { w: 0, h: 0, dpr: 1 };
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
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const w = Math.round(e.contentRect.width * dpr), h = Math.round(e.contentRect.height * dpr);
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      this.dim = { w, h, dpr };
      this.grad = null;
    });
    this.ro.observe(this.canvas);
    this.g = this.canvas.getContext('2d');
  }
  setMode(mode) {
    this.mode = MINI_MODES.includes(mode) ? mode : 'off';
    this.box?.setAttribute('data-miniviz', this.mode);
    if (this.mode === 'off') this.stop();
  }
  size() {
    return this.dim;
  }
  gradient(g, x0, y0, x1, y1) {
    // one gradient per size and colour, not a new one every frame
    const key = this.colors[0] + this.colors[1] + this.dim.w;
    if (this.colors[2] != null || !this.grad || this.gradKey !== key) { this.grad = super.gradient(g, x0, y0, x1, y1); this.gradKey = key; }
    return this.grad;
  }
  drawFrame() {
    // while the big player is open it does the reading; the mini player just copies it
    if (this.big?.running && this.shared) {
      this.smooth.set(this.big.smooth);
      this.colors = this.big.colors;
    } else {
      this.readFrame();
      // the time stamp is set by the reading itself (only when it really measured)
      if (this.shared) this.shared.smooth = this.smooth;
    }
    const { w, h, dpr } = this.dim;
    const g = this.g;
    if (!w || !h || !g) return;
    g.clearRect(0, 0, w, h);
    if (this.mode === 'bars') {
      const n = Math.max(24, Math.min(96, Math.round(w / (7 * dpr))));
      const gap = 2 * dpr;
      const bw = (w - gap * (n - 1)) / n;
      g.fillStyle = this.gradient(g, 0, 0, w, 0);
      for (let i = 0; i < n; i++) {
        // mirrored around the middle like an equalizer strip: lows in the centre
        const m = Math.abs(i - (n - 1) / 2) / (n / 2);
        const v = Math.sqrt(this.smooth[Math.min(59, Math.floor(m * 60))]);
        const bh = v * h;
        if (bh < 2.5 * dpr) continue; // silence draws nothing
        g.fillRect(i * (bw + gap), h - bh, bw, bh);
      }
    } else if (this.mode === 'wave') {
      const pts = 14;
      const ys = [];
      for (let p = 0; p <= pts; p++) {
        const v = Math.sqrt(this.smooth[Math.floor((p / pts) * 56)]);
        ys.push(h * (1 - (0.12 + v * 0.8)));
      }
      // only the curve: each caller sets its own start, so the fill stays one closed shape down to the bottom edge
      const path = () => {
        for (let p = 0; p < pts; p++) {
          const x0 = (p / pts) * w;
          const x1 = ((p + 1) / pts) * w;
          const xm = (x0 + x1) / 2;
          g.bezierCurveTo(xm, ys[p], xm, ys[p + 1], x1, ys[p + 1]);
        }
      };
      g.beginPath();
      g.moveTo(0, h);
      g.lineTo(0, ys[0]);
      path();
      g.lineTo(w, h);
      g.closePath();
      g.globalAlpha = 0.45;
      g.fillStyle = this.gradient(g, 0, 0, w, 0);
      g.fill();
      g.globalAlpha = 1;
      g.lineWidth = 2 * dpr;
      g.strokeStyle = this.gradient(g, 0, 0, w, 0);
      g.beginPath();
      g.moveTo(0, ys[0]);
      path();
      g.stroke();
    } else if (this.mode === 'glow') {
      // soft lights that swell with lows, mids and highs
      const parts = [[0, 12], [14, 34], [36, 60]];
      parts.forEach(([a, b], k) => {
        let v = 0;
        for (let i = a; i < b; i++) v += this.smooth[i];
        v = Math.sqrt(v / (b - a));
        const cx = w * (0.18 + k * 0.32);
        const r = h * (0.5 + v * 1.6);
        const col = this.colors[2] != null ? `hsl(${(this.colors[2] + k * 80) % 360} 90% 62%)` : this.colors[k % 2];
        const gr = g.createRadialGradient(cx, h, 0, cx, h, r);
        gr.addColorStop(0, col);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.globalAlpha = 0.25 + v * 0.6;
        g.fillStyle = gr;
        g.fillRect(0, 0, w, h);
      });
      g.globalAlpha = 1;
    }
  }
}
