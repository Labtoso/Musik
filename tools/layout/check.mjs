// Layout check: opens the real app in every theme on a phone and on a PC and fails when a page gets wider than the
// screen. That is what broke the Pixel start page in 2.14.2: a row of cards pushed the whole app (bars included) out
// to three times the phone width. Every page is checked twice: as it comes, and once more with its sideways card
// rows made very long, so a row that leaks its width shows up even when the test library is small.
// Run: node tools/layout/check.mjs [outdir]   (needs the server built in server/target/debug and playwright)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startServer, writeWav } from '../../server/tests/helpers.mjs';

const require = createRequire(path.join(process.cwd(), 'noop.js'));
const { chromium, devices } = require('playwright');

const OUT = path.resolve(process.argv[2] || 'layout-shots');
const WEB = path.resolve(import.meta.dirname, '../../web');
const THEMES = ['default', 'glass', 'mc', 'green'];
const MODES = ['dark', 'light'];
const SIZES = { phone: { ...devices['Pixel 7'] }, pc: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } };
const ROUTES = { home: '#/home', search: '#/search', library: '#/library', recent: '#/recent' };

fs.mkdirSync(OUT, { recursive: true });

// songs with tags, so the start page gets its album and artist rows; plain WAVs when ffmpeg is missing
const songs = [];
for (let i = 1; i <= 12; i++) songs.push({ file: `s${i}.mp3`, title: `Song ${i} with a rather long title to fill the row`, artist: `Artist ${(i % 5) + 1}`, album: `Album ${(i % 6) + 1}` });
const s = await startServer({ webDir: WEB });
let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
for (const [i, t] of songs.entries()) {
  if (hasFfmpeg) {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${200 + i * 40}:duration=8`, '-metadata', `title=${t.title}`, '-metadata', `artist=${t.artist}`, '-metadata', `album=${t.album}`, path.join(s.music, t.file)]);
  } else writeWav(path.join(s.music, t.file.replace('.mp3', '.wav')), 2);
}

const fails = [];
try {
  const r = await s.api('POST', '/api/setup', { name: 'Layout', password: 'layout-check-1', client: 'layout' });
  if (r.status !== 200) throw new Error('setup failed: ' + r.text);
  s.setToken(r.json.token);
  await s.api('POST', '/api/library/scan');
  await s.waitScan();
  await s.api('PUT', '/api/me/settings', { setupDone: true });
  const conn = { server: s.base, token: r.json.token, user: r.json.user };

  const browser = await chromium.launch();
  for (const [size, dev] of Object.entries(SIZES)) {
    for (const theme of THEMES) {
      for (const mode of MODES) {
        const ctx = await browser.newContext(dev);
        await ctx.addInitScript(([c, prefs]) => {
          if (location.protocol !== 'http:') return;
          localStorage.setItem('musik.conn', JSON.stringify(c));
          localStorage.setItem('musik.prefs', JSON.stringify(prefs));
        }, [conn, { theme, mode, themesPlus: true, lang: 'en' }]);
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const want = dev.viewport.width;
        for (const [name, hash] of Object.entries(ROUTES)) {
          const tag = `${size}-${theme}-${mode}-${name}`;
          // a fresh load for every page, so the wait below never sees the previous page's view
          await page.goto('about:blank');
          await page.goto(s.base + '/' + hash);
          // the page is ready once its view has content and no skeleton is left; Pixel's start page also waits for its sky
          await page.waitForFunction(() => {
            const v = document.querySelector('#view');
            const sky = document.documentElement.dataset.theme !== 'mc' || !document.documentElement.classList.contains('r-home') || document.documentElement.hasAttribute('data-pxsky');
            return v && v.children.length > 0 && !v.querySelector('.home-sk, .sk, .loading') && sky;
          }, null, { timeout: 10000 }).catch(() => fails.push(`${tag}: page did not finish loading in 10 s`));
          await page.waitForTimeout(600);
          const measure = () =>
            page.evaluate(() => {
              const vw = document.documentElement.clientWidth;
              const bars = [...document.querySelectorAll('.bottomnav, .player, .shell, #content')]
                .map((el) => [el.className || el.id, el.getBoundingClientRect()])
                .filter(([, b]) => b.width > 0 && b.right > vw + 1)
                .map(([n, b]) => `${n} ends at ${Math.round(b.right)}`);
              return { inner: innerWidth, scroll: document.documentElement.scrollWidth, bars };
            });
          const check = async (label) => {
            const m = await measure();
            const bad = [];
            if (m.inner !== want) bad.push(`window is ${m.inner} px wide instead of ${want}`);
            if (m.scroll > want + 1) bad.push(`page scrolls sideways (${m.scroll} px)`);
            if (m.bars.length) bad.push('outside the screen: ' + m.bars.join(', '));
            if (bad.length) fails.push(`${tag}${label}: ${bad.join('; ')}`);
            return bad.length === 0;
          };
          const ok = await check('');
          await page.screenshot({ path: path.join(OUT, tag + '.png') });
          // the same page with every sideways card row ten times as long
          await page.evaluate(() => {
            document.querySelectorAll('#view .cards, #view .ghchips, #view .chips').forEach((row) => {
              const kids = [...row.children];
              for (let i = 0; i < 9; i++) kids.forEach((k) => row.append(k.cloneNode(true)));
            });
          });
          await page.waitForTimeout(300);
          const okLong = await check(' (long rows)');
          if (ok && !okLong) await page.screenshot({ path: path.join(OUT, tag + '-long.png') });
        }
        if (errors.length) fails.push(`${size}-${theme}-${mode}: script errors: ${[...new Set(errors)].slice(0, 3).join(' | ')}`);
        await ctx.close();
      }
    }
  }
  await browser.close();
} finally {
  await s.close();
}

if (fails.length) {
  console.error(`Layout check failed (${fails.length}):\n- ` + fails.join('\n- '));
  process.exit(1);
}
console.log(`Layout check passed: ${THEMES.length} themes x ${MODES.length} modes x ${Object.keys(SIZES).length} sizes x ${Object.keys(ROUTES).length} pages. Screens in ${OUT}`);
