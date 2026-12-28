// Pixel theme: a small pixel landscape at the top of the start page. Drawn once in code on a 2 px grid in the
// theme's own colours (ink and linen), no pictures and nothing taken from games. The sky follows the time of day,
// nights have stars and a moon, days a few clouds. It stands still on purpose (no cost while the page is open). Drawn again only when the time of day,
// the mode or the colours change. Tileable sideways, so it fills any width.

const W = 720; // logical pixels; every pixel is a 2 x 2 block on screen, one tile is 1440 px wide
const H = 70;
let drawnKey = '';

function phaseNow(light) {
  if (light) return 'day';
  const h = new Date().getHours();
  return h >= 21 || h < 5 ? 'night' : h < 8 ? 'dawn' : h < 18 ? 'day' : 'dusk';
}

// small seeded random, so the same landscape comes back every time
function rng(seed) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function mix(a, b, t) {
  const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

function hex(c, fallback) {
  c = (c || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map((v) => v + v).join('');
  return fallback;
}

/** hills that repeat every W pixels: a sum of waves with whole periods */
function ridge(base, amp, waves, seed) {
  const r = rng(seed);
  const ph = waves.map(() => r() * Math.PI * 2);
  const out = [];
  for (let x = 0; x < W; x++) {
    let y = 0;
    waves.forEach((k, i) => (y += Math.sin((x / W) * Math.PI * 2 * k + ph[i]) / (i + 1)));
    out.push(Math.round(base - y * amp));
  }
  return out;
}

/**
 * Draws the sky and sets --px-sky / --px-clouds on the root. Returns false when nothing had to change.
 * @param {{ on: boolean, light: boolean }} o
 */
export function pxSky(o) {
  const root = document.documentElement;
  if (!o.on) {
    if (drawnKey) {
      root.style.removeProperty('--px-sky');
      root.style.removeProperty('--px-clouds');
      root.style.removeProperty('--px-sky-top');
      delete root.dataset.pxsky;
      drawnKey = '';
    }
    return false;
  }
  const cs = getComputedStyle(root);
  const col = {
    bg: hex(cs.getPropertyValue('--bg'), o.light ? '#f2ede1' : '#12131c'),
    bg2: hex(cs.getPropertyValue('--bg2'), o.light ? '#e8e1d0' : '#191b27'),
    s1: hex(cs.getPropertyValue('--surface'), o.light ? '#ddd5c2' : '#232636'),
    s2: hex(cs.getPropertyValue('--surface2'), o.light ? '#cfc5ae' : '#31354b'),
    text: hex(cs.getPropertyValue('--text'), o.light ? '#1d1c26' : '#f3efe4'),
  };
  const phase = phaseNow(o.light);
  const key = [phase, o.light, ...Object.values(col)].join();
  if (key === drawnKey) return false;

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  if (!g) return false;
  const px = (x, y, w = 1, h = 1) => g.fillRect(x, y, w, h);

  // sky: four bands from the top down to the horizon, joined by a checker dither of two rows
  const warm = o.light ? '#e9d9c4' : '#3a2a3e';
  const top = o.light ? mix(col.bg, '#ffffff', 0.35) : phase === 'day' ? mix(col.bg, col.s2, 0.45) : col.bg;
  const horizon = phase === 'dawn' || phase === 'dusk' ? warm : o.light ? col.bg2 : mix(col.bg2, col.s1, phase === 'day' ? 0.8 : 0.3);
  const bands = [0, 1, 2, 3].map((i) => mix(top, horizon, i / 3));
  const bandH = 12;
  for (let i = 0; i < 4; i++) {
    g.fillStyle = bands[i];
    px(0, i * bandH, W, i === 3 ? H : bandH);
    if (i < 3) {
      g.fillStyle = bands[i + 1];
      const y = (i + 1) * bandH - 2;
      for (let x = 0; x < W; x++) {
        if (x % 2 === 0) px(x, y);
        if (x % 2 === 1) px(x, y + 1);
      }
    }
  }

  const r = rng(7);
  if (phase === 'night') {
    // stars: most dim, a few bright, some with a plus of light
    for (let i = 0; i < 130; i++) {
      const x = 1 + Math.floor(r() * (W - 2)); // never on the tile edge, where the plus would be cut
      const y = Math.floor(r() * 34);
      const b = r();
      g.fillStyle = mix(col.bg, col.text, b > 0.85 ? 0.95 : b > 0.5 ? 0.55 : 0.3);
      px(x, y);
      if (b > 0.93) {
        g.fillStyle = mix(col.bg, col.text, 0.35);
        px(x - 1, y);
        px(x + 1, y);
        px(x, y - 1);
        px(x, y + 1);
      }
    }
  }
  // sun or moon: a pixel disc, the moon with a bite taken out
  const disc = (cx, cy, rad, fill) => {
    g.fillStyle = fill;
    for (let y = -rad; y <= rad; y++) for (let x = -rad; x <= rad; x++) if (x * x + y * y <= rad * rad + rad * 0.6) px(cx + x, cy + y);
  };
  if (phase === 'night') {
    disc(150, 12, 5, mix(col.bg, col.text, 0.9));
    disc(153, 10, 4, bands[0]);
  } else if (phase === 'dawn' || phase === 'dusk') {
    disc(phase === 'dawn' ? 60 : 150, 22, 6, o.light ? '#f6c98d' : '#e3a07a');
  } else {
    disc(150, 12, 5, o.light ? mix(col.bg, '#f2b659', 0.75) : mix(col.s2, col.text, 0.45));
  }

  // far hills, near hills, and the ground that runs into the page colour
  const layers = [
    { y: ridge(44, 5, [2, 5, 11], 3), fill: o.light ? mix(col.s2, col.text, 0.12) : mix(horizon, col.s2, 0.75) },
    { y: ridge(52, 4, [3, 8, 17], 11), fill: o.light ? col.s2 : mix(col.s1, col.s2, 0.35) },
    { y: ridge(60, 2, [5, 13], 19), fill: col.bg, open: true },
  ];
  for (const l of layers) {
    g.fillStyle = l.fill;
    // the ground is left open: the page and its cover tint show through, so the sky has no bottom edge
    for (let x = 0; x < W; x++) (l.open ? g.clearRect(x, l.y[x], 1, H - l.y[x]) : px(x, l.y[x], 1, H - l.y[x]));
  }
  // a few small trees on the near hills: a trunk and a stepped crown
  const near = layers[1];
  g.fillStyle = mix(near.fill, col.bg, 0.45);
  for (const tx of [22, 61, 64, 118, 159, 205, 262, 330, 333, 401, 470, 524, 528, 611, 680]) {
    const ty = near.y[tx];
    px(tx, ty - 2, 1, 2);
    px(tx - 1, ty - 4, 3, 2);
    px(tx, ty - 6, 1, 2);
  }

  root.style.setProperty('--px-sky', `url(${c.toDataURL()})`);
  root.style.setProperty('--px-sky-top', bands[0]);

  // clouds: a strip of their own over the sky; none at night
  root.style.removeProperty('--px-clouds');
  if (phase !== 'night') {
    const k = document.createElement('canvas');
    k.width = W;
    k.height = 30;
    const q = k.getContext('2d');
    if (q) {
      q.fillStyle = o.light ? '#fbf8f1' : mix(col.s2, col.text, phase === 'day' ? 0.25 : 0.12);
      const cloud = (x, y, w) => {
        q.fillRect(x, y + 2, w, 3);
        q.fillRect(x + 2, y, w - 6, 2);
        q.fillRect(x + 4, y - 2, Math.max(4, w - 14), 2);
      };
      for (const [x, y, w] of [[14, 8, 26], [92, 16, 18], [196, 6, 32], [262, 14, 22], [340, 7, 28], [452, 17, 16], [520, 9, 30], [640, 15, 20]]) cloud(x, y, w);
      root.style.setProperty('--px-clouds', `url(${k.toDataURL()})`);
    }
  }
  root.dataset.pxsky = phase;
  drawnKey = key;
  return true;
}
