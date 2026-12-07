// Picks a colour from a cover image and turns it into accent colours that read well on the dark UI.

const cache = new Map();

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
const hsl = (h, s, l) => `hsl(${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;

/** Most vivid hue of an image, weighted by how much of the image it covers. Small but strong colour (red letters on a
 *  black and white photo) still wins over grey, white and black, which never become the accent. */
export function pickColor(img) {
  const N = 80;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, N, N);
  const px = g.getImageData(0, 0, N, N).data;
  const bins = new Array(36).fill(0).map(() => ({ w: 0, s: 0, l: 0, h: 0 }));
  for (let i = 0; i < px.length; i += 4) {
    const [h, s, l] = rgbToHsl(px[i], px[i + 1], px[i + 2]);
    if (s < 0.22 || l < 0.1 || l > 0.92) continue; // grey, black, white
    // vivid pixels count much more than dull ones
    const w = s * s * (1 - Math.abs(l - 0.5) * 1.3);
    if (w <= 0) continue;
    const b = bins[Math.floor(h * 36) % 36];
    b.w += w; b.s += s * w; b.l += l * w; b.h += h * w;
  }
  let best = null;
  for (let i = 0; i < 36; i++) {
    const w = bins[(i + 35) % 36].w * 0.5 + bins[i].w + bins[(i + 1) % 36].w * 0.5;
    // on a tie the bin that holds colour itself wins over an empty neighbour
    if (!best || w > best.w || (w === best.w && bins[i].w > bins[best.i].w)) best = { w, i };
  }
  const b = bins[best.i];
  if (!b.w || b.w < 2) return null; // no colour at all in the cover: the chosen accent stays
  return { h: b.h / b.w, s: b.s / b.w, l: b.l / b.w };
}

/** Accent set for the UI: accent, a second hue for gradients, dark ink for text on accent, a deep tint for backgrounds. */
export function palette(c) {
  const s = Math.min(0.85, Math.max(0.5, c.s));
  return {
    accent: hsl(c.h, s, 0.64),
    accent2: hsl((c.h + 0.08) % 1, Math.min(0.9, s + 0.05), 0.62),
    ink: hsl(c.h, 0.6, 0.09),
    bg: hsl(c.h, Math.min(0.55, s), 0.2),
  };
}

export function colorFromUrl(url) {
  if (cache.has(url)) return cache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try { const c = pickColor(img); resolve(c ? palette(c) : null); } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
  cache.set(url, p);
  return p;
}

// ---------- where the people are: a square artist photo shown as a wide banner keeps them in view ----------

const focusCache = new Map();

/** Interest per row of an image (0..1 from top to bottom): skin tones count most (faces), then detail
 *  (edges). Plain sky, walls and curtains count little, so a wide crop can sit where the people are. */
export function focusRows(img, N = 64) {
  const w = N, h = Math.max(8, Math.round((N * img.naturalHeight) / Math.max(1, img.naturalWidth)));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  return rowsFromPixels(g.getImageData(0, 0, w, h).data, w, h);
}

/** The same on raw RGBA pixels (kept apart so it can be tested without a browser). */
export function rowsFromPixels(px, w, h) {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  const rows = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const r = px[i * 4], gg = px[i * 4 + 1], b = px[i * 4 + 2];
      // skin in every tone: red over green over blue (purple and blue curtains have more blue than green)
      const cb = 128 - 0.168736 * r - 0.331264 * gg + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * gg - 0.081312 * b;
      const skin = r > 60 && gg > 30 && b > 15 && r > gg && gg >= b && r - gg > 10 && cb > 77 && cb < 127 && cr > 135 && cr < 175 ? 1 : 0;
      const dx = x + 1 < w ? Math.abs(lum[i + 1] - lum[i]) : 0;
      const dy = y + 1 < h ? Math.abs(lum[i + w] - lum[i]) : 0;
      const detail = Math.min(1, (dx + dy) / 60);
      sum += skin * (1 + detail) + detail * 0.25;
    }
    rows[y] = sum / w;
  }
  return rows;
}

/** object-position y in % for a window that shows `frac` of the image height (0..1), placed on the
 *  most interesting band, a bit above its middle (heads, not chests). 50 when it does not matter. */
export function bestY(rows, frac) {
  const h = rows?.length || 0;
  if (frac >= 0.98 || h < 4) return 50;
  const win = Math.max(1, Math.round(h * frac));
  const total = rows.reduce((a, b) => a + b, 0);
  if (total < 0.02 * h) return 25; // nothing stands out: the upper part, where faces usually are
  // the weighted middle of the band with the most interest
  let best = 0, bestAt = 0, run = 0;
  for (let y = 0; y < h; y++) {
    run += rows[y] - (y >= win ? rows[y - win] : 0);
    if (y >= win - 1 && run > best + 1e-9) (best = run), (bestAt = y - win + 1);
  }
  let m = 0, ws = 0;
  for (let y = bestAt; y < bestAt + win; y++) (m += rows[y] * (y + 0.5)), (ws += rows[y]);
  const centre = ws > 0 ? m / ws : bestAt + win / 2;
  // the focus sits at 45 % of the window, so there is room above the heads
  const top = Math.min(h - win, Math.max(0, centre - win * 0.45));
  return h - win > 0 ? Math.round((top / (h - win)) * 1000) / 10 : 50;
}

/** Rows of interest for an image URL (once per URL). */
export function focusFromUrl(url) {
  if (focusCache.has(url)) return focusCache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try { resolve(focusRows(img)); } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
  focusCache.set(url, p);
  if (focusCache.size > 200) focusCache.delete(focusCache.keys().next().value);
  return p;
}
