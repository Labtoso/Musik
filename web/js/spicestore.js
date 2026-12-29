// Spicetify Marketplace for Green: extensions, themes, CSS snippets and custom apps from the same sources the original
// Marketplace reads (GitHub topics + manifest.json, the snippet list and the block list of the Marketplace project),
// installed into this device and started with Streyn's Spicetify API (spice.js).
import { icon } from './icons.js';
import { fileGet, fileSet, runExtension, addApp, addBuiltinApp, iconHtml } from './spice.js';

const INST_KEY = 'streyn.spice.inst';
const CSS_KEY = 'streyn.spice.css';
const RAW = 'https://raw.githubusercontent.com';
const SNIPPETS_URL = `${RAW}/spicetify/marketplace/main/resources/snippets.json`;
const BLACKLIST_URL = `${RAW}/spicetify/marketplace/main/resources/blacklist.json`;
const TOPICS = { ext: 'spicetify-extensions', theme: 'spicetify-themes', app: 'spicetify-apps' };
const MAX_FILE = 4 * 1024 * 1024;
let B = null;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// texts written by others for the original: the catalog's name is not shown in Streyn
// third-party texts never show the brand: "Spotify's" -> "the app's", "in Spotify" -> "in the app", a name part is dropped
const cleanRaw = (s) => String(s ?? '')
  // web addresses of the catalog: shown as a plain word, the link itself stays where there is one
  .replace(/\b(?:https?:\/\/)?((?:[\w-]+\.)*)spotify\.com(?:\/[^\s)\]]*[^\s)\].,!?:;])?/gi, (m, sub) => (/developer/i.test(sub) ? 'the developer site' : 'the web player'))
  .replace(/\bspotify['’]s\b/gi, "the app's")
  .replace(/\bspotify:(?=[a-z])/gi, '')
  .replace(/(^|[.!?:]\s+)(?:spotify|Spotify|SPOTIFY)(?=\s+[a-z])/gm, '$1The app')
  .replace(/\b(in|on|from|to|of|into|for|with|inside|within|by|than|like|using|use|open|opens|restart|restarts) spotify\b/gi, '$1 the app')
  .replace(/\bthe spotify\b/gi, 'the')
  // the word inside names: "SpotifyPlus", "spotify_lyrics", "lyrics-spotify-plus" (a separator stays between two parts)
  .replace(/([-_ ]?)spotify[™®]?([-_ ]?)/gi, (m, a, b, i, str) => (i > 0 && /\w/.test(str[i - 1]) && /\w/.test(str[i + m.length] || '') ? a || b || ' ' : ''))
  .replace(/^[\s:–-]+/, '')
  .replace(/ {2,}/g, ' ')
  .replace(/\(\s*\)/g, '')
  .trim();
const clean = (s) => cleanRaw(s) || (String(s ?? '').trim() ? '—' : '');
const T = (k, v) => B.t(k, v);

// ---------- what is installed (this device) ----------
function inst() {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(INST_KEY)); } catch {}
  v ||= {};
  v.ext ||= []; v.apps ||= []; v.snips ||= []; v.theme ||= null;
  return v;
}
function saveInst(v) { try { localStorage.setItem(INST_KEY, JSON.stringify(v)); } catch {} }
export const installed = inst;
/** Snippets and the theme's CSS, kept as one text app.js puts in the page at start (no flash of the plain look). */
async function writeCss(v = inst()) {
  const parts = [];
  if (v.theme?.on !== false && v.theme) { const css = await fileGet('theme:css'); if (css) parts.push(`/* theme: ${String(v.theme.name).replace(/\*\//g, '')} */\n${css}`); }
  for (const s of v.snips) if (s.on !== false) parts.push(`/* snippet: ${String(s.title).replace(/\*\//g, '')} */\n${s.code}`);
  try { localStorage.setItem(CSS_KEY, parts.join('\n\n')); } catch { localStorage.removeItem(CSS_KEY); B.toast(T('spiceCssFull'), 'err'); }
  B.applySpice();
}
let needReload = false;
const ran = new Set(); // extensions started in this session: a script cannot be taken out of a page, only not started again
function runExt(id, name, code) {
  if (ran.has(id)) return markReload();
  ran.add(id);
  return runExtension(name, code);
}
function markReload() { needReload = true; document.querySelectorAll('.mk-reload').forEach((n) => (n.hidden = false)); }

async function getText(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${r.status} ${url.split('/').slice(-2).join('/')}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > MAX_FILE) throw new Error('file too large');
  const s = await r.text();
  if (s.length > MAX_FILE) throw new Error('file too large');
  return s;
}
const okUrl = (u) => /^https:\/\//i.test(String(u || ''));
/** A file of this very repo on raw.githubusercontent.com, after the URL is normalised (no %2e%2e or backslash tricks). */
function inRepo(u, user, repo) {
  if (/%2e|%2f|%5c|\\/i.test(String(u))) return false;
  try {
    const x = new URL(u);
    return x.origin === RAW && x.pathname.toLowerCase().startsWith(`/${user}/${repo}/`.toLowerCase()) && !x.pathname.includes('/../');
  } catch { return false; }
}
// only https, and relative paths stay inside the repo
const abs = (u, user, repo, branch) => (!u ? '' : /^https:\/\//i.test(u) ? u : /^[a-z][a-z0-9+.-]*:|^\/\//i.test(u) ? '' : `${RAW}/${user}/${repo}/${branch}/${String(u).replace(/^\.?\//, '')}`);

// ---------- first install: say plainly what an extension can do ----------
function confirmOnce() {
  if (localStorage.getItem('streyn.spice.warned')) return Promise.resolve(true);
  return new Promise((res) => {
    const w = document.createElement('div');
    w.className = 'modal-wrap';
    w.innerHTML = `<div class="modal"><h3>${esc(T('spiceWarnTitle'))}</h3><p class="muted">${esc(T('spiceWarn'))}</p><div class="modal-actions"><button class="btn ghost" data-no>${esc(T('cancel'))}</button><button class="btn primary" data-yes>${esc(T('spiceWarnOk'))}</button></div></div>`;
    document.body.appendChild(w);
    const done = (v) => { w.remove(); if (v) localStorage.setItem('streyn.spice.warned', '1'); res(v); };
    w.querySelector('[data-yes]').onclick = () => done(true);
    w.querySelector('[data-no]').onclick = () => done(false);
    w.addEventListener('mousedown', (e) => e.target === w && done(false));
  });
}

// ---------- install / remove ----------
export async function installExtension({ id, name, url, code, src = 'market', theme = '' }) {
  if (!(await confirmOnce())) return false;
  code ??= await getText(url);
  const v = inst();
  id ||= url || 'file:' + name;
  await fileSet('ext:' + id, code);
  const was = v.ext.find((x) => x.id === id);
  v.ext = v.ext.filter((x) => x.id !== id);
  v.ext.push({ id, name: name || (url || '').split('/').pop() || 'extension.js', url: url || '', src, theme, on: true, at: Date.now() });
  saveInst(v);
  if (was) markReload();
  else await runExt(id, name || id, code);
  return true;
}
export async function removeExtension(id) {
  const v = inst();
  v.ext = v.ext.filter((x) => x.id !== id);
  saveInst(v);
  await fileSet('ext:' + id, null);
  markReload();
}
export function toggleExtension(id, on) {
  const v = inst();
  const x = v.ext.find((e) => e.id === id);
  if (!x) return;
  x.on = !!on;
  saveInst(v);
  if (on) fileGet('ext:' + id).then((c) => c && runExt(id, x.name, c));
  else markReload();
}
export async function installTheme(it) {
  // a theme's CSS and colours come from its own repo only (CSS can load from anywhere through url())
  if (!inRepo(it.cssURL, it.user, it.repo) || (it.schemesURL && !inRepo(it.schemesURL, it.user, it.repo))) throw new Error(T('spiceBadUrl'));
  const css = await getText(it.cssURL);
  const ini = it.schemesURL ? await getText(it.schemesURL).catch(() => '') : '';
  const old = inst().theme;
  if (old) for (const e of inst().ext.filter((x) => x.theme === old.id)) await removeExtension(e.id);
  await fileSet('theme:css', css);
  const v = inst();
  v.theme = { id: it.id, name: it.title, user: it.user, repo: it.repo, on: true, at: Date.now() };
  saveInst(v);
  const schemes = ini ? B.parseIni(ini) : [];
  B.setTheme(it.title, schemes);
  // a theme's extra files: only from its own repo, never from another host
  for (const inc of it.include || []) {
    const u = abs(inc, it.user, it.repo, it.branch);
    if (!inRepo(u, it.user, it.repo)) continue;
    if (/\.m?js(\?|$)/i.test(u) && okUrl(u)) await installExtension({ url: u, name: u.split('/').pop(), theme: it.id }).catch((e) => B.toast(e.message, 'err'));
    else if (/\.css(\?|$)/i.test(u) && okUrl(u)) { const more = await getText(u).catch(() => ''); if (more) await fileSet('theme:css', (await fileGet('theme:css')) + '\n' + more); }
  }
  await writeCss();
}
export async function removeTheme() {
  const v = inst();
  if (!v.theme) return;
  for (const e of v.ext.filter((x) => x.theme === v.theme.id)) await removeExtension(e.id);
  const w = inst();
  w.theme = null;
  saveInst(w);
  await fileSet('theme:css', null);
  B.setTheme('', []);
  await writeCss();
}
export async function addSnippet({ title, code, preview = '', src = 'market' }) {
  const v = inst();
  const id = (src === 'own' ? 'own:' : '') + String(title).trim().replace(/\s+/g, '-').toLowerCase();
  v.snips = v.snips.filter((s) => s.id !== id);
  v.snips.push({ id, title: String(title).trim().slice(0, 120), code: String(code).slice(0, 200000), preview, src, on: true });
  saveInst(v);
  await writeCss(v);
}
export async function removeSnippet(id) { const v = inst(); v.snips = v.snips.filter((s) => s.id !== id); saveInst(v); await writeCss(v); }
export async function toggleSnippet(id, on) { const v = inst(); const s = v.snips.find((x) => x.id === id); if (s) s.on = !!on; saveInst(v); await writeCss(v); }

/** A custom app: built files (index.js, manifest.json, extra files) in the repo, on its "dist" branch or in a dist folder. */
async function findAppBase(user, repo, branch, dir = '') {
  const r0 = `${RAW}/${user}/${repo}`;
  const d = /^[\w.-]+$/.test(dir) && dir !== '..' ? dir + '/' : '';
  const own = d ? [`${r0}/dist/${d}`, `${r0}/${branch}/${d}dist/`, `${r0}/${branch}/${d}`] : [];
  const bases = [...own, `${r0}/dist/`, `${r0}/${branch}/dist/`, `${r0}/${branch}/`, `${r0}/${branch}/build/`];
  for (const b of bases) {
    const r = await fetch(b + 'index.js', { method: 'GET', cache: 'no-cache' }).catch(() => null);
    if (r?.ok) {
      const code = await r.text();
      if (code.length > MAX_FILE) continue;
      // a source file (imports, JSX) cannot be started, only a built one
      if (/^\s*import\s.+from\s+['"]/m.test(code) || /<[A-Z][A-Za-z]*[\s/>]/.test(code.slice(0, 20000)) && !/createElement|jsx\(/.test(code)) continue;
      return { base: b, code, shared: d && !own.includes(b) };
    }
  }
  return null;
}
export async function installApp(it) {
  if (!(await confirmOnce())) return false;
  const found = await findAppBase(it.user, it.repo, it.branch, it.dir);
  if (!found) throw Object.assign(new Error(T('spiceAppNoBuild')), { link: `https://github.com/${it.user}/${it.repo}` });
  const man = await getText(found.base + 'manifest.json').then(JSON.parse).catch(() => ({}));
  // a repo with several apps: a build at the top of the repo belongs to one of them, only take it when it is this one
  const mname = typeof man.name === 'object' ? man.name.en || '' : man.name || '';
  if (found.shared && String(mname).trim().toLowerCase() !== String(it.title).trim().toLowerCase()) throw Object.assign(new Error(T('spiceAppNoBuild')), { link: `https://github.com/${it.user}/${it.repo}` });
  const subs = Array.isArray(man.subfiles) ? man.subfiles.filter((f) => typeof f === 'string' && /^[\w./-]+\.m?js$/.test(f) && !f.includes('..')) : [];
  const extras = Array.isArray(man.subfiles_extension) ? man.subfiles_extension.filter((f) => typeof f === 'string' && /^[\w./-]+\.m?js$/.test(f) && !f.includes('..')) : [];
  const parts = await Promise.all(subs.map((f) => getText(found.base + f)));
  // like spicetify apply: index.js first, then the extra files after it
  const code = [found.code, ...parts].join('\n;\n');
  const css = await getText(found.base + 'style.css').catch(() => '');
  const extCode = await Promise.all(extras.map((f) => getText(found.base + f).catch(() => '')));
  const title = typeof man.name === 'object' ? man.name[B.lang()] || man.name.en || it.title : man.name || it.title;
  const name = String(it.title || title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^spicetify-?/, '').slice(0, 40) || 'app';
  if (name === 'marketplace') throw new Error(T('spiceBadUrl'));
  const meta = { title: String(title).slice(0, 60), icon: typeof man.icon === 'string' ? man.icon : '', activeIcon: typeof man['active-icon'] === 'string' ? man['active-icon'] : '' };
  await fileSet('app:' + name, { code, css, meta, ext: extCode.filter(Boolean) });
  const v = inst();
  const was = v.apps.some((a) => a.name === name);
  v.apps = v.apps.filter((a) => a.name !== name);
  v.apps.push({ name, id: it.id, title: meta.title, user: it.user, repo: it.repo, on: true, at: Date.now() });
  saveInst(v);
  if (was) markReload();
  else { addApp(name, meta, code, css); for (const c of extCode.filter(Boolean)) await runExtension(name + '-extension.js', c); }
  return name;
}
export async function removeApp(name) {
  const v = inst();
  v.apps = v.apps.filter((a) => a.name !== name);
  saveInst(v);
  await fileSet('app:' + name, null);
  markReload();
}

// ---------- the sources ----------
let blacklist = null;
const getBlacklist = async () => (blacklist ||= fetch(BLACKLIST_URL).then((r) => r.json()).then((j) => (j.repos || []).map((x) => String(x).toLowerCase())).catch(() => []));
const ss = { get: (k) => { try { return JSON.parse(sessionStorage.getItem('spmk:' + k)); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem('spmk:' + k, JSON.stringify(v)); } catch {} } };
async function searchRepos(topic, page, sort) {
  const s = sort === 'updated' ? '&sort=updated&order=desc' : '&sort=stars&order=desc';
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent('topic:' + topic)}&per_page=100&page=${page}${s}`;
  const hit = ss.get(url);
  if (hit) return hit;
  const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
  if (r.status === 403 || r.status === 429) throw new Error(T('spiceRate'));
  if (!r.ok) throw new Error('GitHub ' + r.status);
  const j = await r.json();
  const out = { total: j.total_count || 0, items: (j.items || []).map((x) => ({ full: x.full_name, html: x.html_url, branch: x.default_branch, stars: x.stargazers_count, archived: x.archived, pushed: x.pushed_at, desc: x.description })) };
  ss.set(url, out);
  return out;
}
async function manifests(user, repo, branch) {
  const key = `man:${user}/${repo}`;
  const hit = ss.get(key);
  if (hit) return hit;
  const r = await fetch(`${RAW}/${user}/${repo}/${branch}/manifest.json`).catch(() => null);
  let j = null;
  if (r?.ok) j = await r.json().catch(() => null);
  const list = (Array.isArray(j) ? j : j ? [j] : []).filter((m) => m && typeof m.name === 'string' && m.name.trim() && typeof m.description === 'string');
  ss.set(key, list);
  return list;
}
function cardItems(kind, repo, list) {
  const [user, name] = repo.full.split('/');
  const out = [];
  for (const m of list) {
    const mb = typeof m.branch === 'string' ? m.branch.trim() : '';
    const branch = mb && /^[\w.\/-]+$/.test(mb) && !mb.includes('..') ? mb : repo.branch;
    const authors = Array.isArray(m.authors) ? m.authors.filter((a) => a?.name).map((a) => ({ name: String(a.name), url: okUrl(a.url) ? a.url : `https://github.com/${encodeURIComponent(a.name)}` })) : [];
    const base = { kind, user, repo: name, branch, title: m.name.trim(), desc: m.description.trim(), stars: repo.stars, pushed: repo.pushed, html: repo.html, authors: authors.length ? authors : [{ name: user, url: `https://github.com/${user}` }], tags: (Array.isArray(m.tags) ? m.tags : m.tags ? [m.tags] : []).map(String).slice(0, 4), img: m.preview ? abs(m.preview, user, name, branch) : '', readme: m.readme ? abs(m.readme, user, name, branch) : '' };
    if (kind === 'ext' && m.main && okUrl(abs(m.main, user, name, branch))) out.push({ ...base, id: `${user}/${name}/${m.main}`, url: abs(m.main, user, name, branch) });
    else if (kind === 'theme' && m.usercss) out.push({ ...base, id: `${user}/${name}/${m.usercss}`, cssURL: abs(m.usercss, user, name, branch), schemesURL: m.schemes ? abs(m.schemes, user, name, branch) : '', include: Array.isArray(m.include) ? m.include.filter((x) => typeof x === 'string') : [] });
    else if (kind === 'app' && !m.main && !m.usercss) {
      // several apps can share one repo: each lives in its own folder, the one its readme or preview sits in
      const dir = [m.readme, m.preview].map((x) => (typeof x === 'string' && !/^https?:/i.test(x) && x.includes('/') ? x.replace(/^\.?\//, '').split('/')[0] : '')).find(Boolean) || '';
      out.push({ ...base, id: `${user}/${name}/app/${m.name.trim()}`, dir });
    }
  }
  return out;
}
async function snippetList() {
  const hit = ss.get('snippets');
  if (hit) return hit;
  const j = await fetch(SNIPPETS_URL).then((r) => r.json()).catch(() => []);
  const out = (Array.isArray(j) ? j : []).filter((s) => s?.title && s?.code).map((s) => ({ kind: 'snip', id: String(s.title).trim().replace(/\s+/g, '-').toLowerCase(), title: s.title, desc: s.description || '', code: s.code, img: s.preview ? abs(s.preview, 'spicetify', 'marketplace', 'main') : '', authors: [], tags: [] }));
  ss.set('snippets', out);
  return out;
}

// ---------- tiny markdown for READMEs: pictures and links are cut out first and built as tags afterwards, everything else
// is escaped text, so nothing in a README can open or end an attribute ----------
function md(src, baseUrl) {
  const base = baseUrl.replace(/[^/]*$/, '');
  const url = (u) => {
    u = String(u).trim().replace(/^<|>$/g, '');
    if (/^https:\/\//i.test(u)) return u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('#') || u.startsWith('//')) return '';
    return base + u.replace(/^\.?\//, '');
  };
  const okU = (x) => /^https:\/\/[^\s"'<>`]+$/i.test(x);
  const inline = (s) => {
    const toks = [];
    const put = (html) => `\u0000${toks.push(html) - 1}\u0000`;
    const img = (u, alt) => { const x = url(u); return okU(x) ? put(`<img src="${esc(x)}" alt="${esc(clean(alt))}" loading="lazy" referrerpolicy="no-referrer">`) : ''; };
    const t = String(s).replace(/\u0000/g, '')
      .replace(/<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi, (_, u) => img(u, ''))
      .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, a, u) => img(u, a))
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, a, u) => { const x = url(u); const label = esc(clean(a)); return okU(x) ? put(`<a href="${esc(x)}" target="_blank" rel="noopener noreferrer" data-ext>${label}</a>`) : label; })
      .replace(/`[^`]*`|<\/?[a-z][^>]*>/gi, (m) => (m[0] === '`' ? m : ''));
    return esc(clean(t))
      .replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, '$1<i>$2</i>')
      .replace(/\u0000(\d+)\u0000/g, function fill(_, i) { return (toks[Number(i)] || '').replace(/\u0000(\d+)\u0000/g, fill); });
  };
  const out = [];
  let list = null, code = null, para = [];
  const flush = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; if (list) { out.push(`<${list.t}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.t}>`); list = null; } };
  for (const line of String(src).replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    if (code) { if (/^\s*```/.test(line)) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = null; } else code.push(line); continue; }
    if (/^\s*```/.test(line)) { flush(); code = []; continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { flush(); out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`); continue; }
    const li = /^\s*(?:[-*+]|(\d+)\.)\s+(.*)$/.exec(line);
    if (li) { if (para.length) { const p = para; para = []; out.push(`<p>${inline(p.join(' '))}</p>`); } const tt = li[1] ? 'ol' : 'ul'; if (!list || list.t !== tt) { flush(); list = { t: tt, items: [] }; } list.items.push(li[2]); continue; }
    if (!line.trim()) { flush(); continue; }
    if (list) flush();
    para.push(line.trim());
  }
  if (code) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flush();
  return out.join('');
}

// ---------- the Marketplace page ----------
const st = { tab: 'ext', q: '', sort: 'stars', items: [], page: 1, total: 0, busy: false, err: '', seq: 0 };
const isInst = (it) => {
  const v = inst();
  if (it.kind === 'ext') return v.ext.some((x) => x.id === it.id);
  if (it.kind === 'theme') return v.theme?.id === it.id;
  if (it.kind === 'snip') return v.snips.some((x) => x.id === it.id);
  if (it.kind === 'app') return v.apps.some((x) => x.id === it.id);
  return false;
};
function cardHtml(it, i) {
  const on = isInst(it);
  const by = it.authors?.length ? `<span class="mk-by">${esc(T('spiceBy'))} ${it.authors.map((a) => esc(clean(a.name))).join(', ')}</span>` : '';
  const tags = [...(it.tags || []).map((x) => `<span class="mk-tag">${esc(clean(x))}</span>`), on ? `<span class="mk-tag on">${esc(T('spiceInstalled'))}</span>` : ''].join('');
  return `<article class="mk-card${on ? ' inst' : ''}" data-mk="${i}" tabindex="0">
    <div class="mk-img">${it.img ? `<img src="${esc(it.img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}<span class="mk-ph">${icon(it.kind === 'theme' ? 'palette' : it.kind === 'snip' ? 'abc' : it.kind === 'app' ? 'columns' : 'sparkle')}</span></div>
    <div class="mk-body"><h3 class="mk-title">${esc(clean(it.title))}</h3>${by}<p class="mk-desc">${esc(clean(it.desc))}</p><div class="mk-foot"><div class="mk-tags">${tags}</div>${it.stars != null ? `<span class="mk-stars">★ ${Number(it.stars).toLocaleString()}</span>` : ''}</div></div>
    <button class="mk-inst${on ? ' on' : ''}" data-mkinst="${i}" title="${esc(on ? T('spiceRemove') : T('spiceInstall'))}" aria-label="${esc(on ? T('spiceRemove') : T('spiceInstall'))}">${icon(on ? 'trash' : 'download')}</button>
  </article>`;
}
function shown() {
  const q = st.q.trim().toLowerCase();
  let l = st.items.map((it, i) => [it, i]);
  if (q) l = l.filter(([it]) => [it.title, it.desc, ...(it.tags || []), ...(it.authors || []).map((a) => a.name)].join(' ').toLowerCase().includes(q));
  if (st.sort === 'az') l.sort((a, b) => a[0].title.localeCompare(b[0].title));
  return l;
}
function paint(box) {
  const grid = box.querySelector('.mk-grid');
  if (!grid) return;
  if (st.tab === 'installed') return paintInstalled(box);
  const l = shown();
  grid.innerHTML = l.map(([it, i]) => cardHtml(it, i)).join('') || (st.busy ? '' : `<p class="muted empty">${esc(st.err || T('noResults'))}</p>`);
  box.querySelector('.mk-more').hidden = !(st.tab !== 'snip' && !st.busy && st.items.length && st.page * 100 < st.total);
  box.querySelector('.mk-load').hidden = !st.busy;
}
function paintInstalled(box) {
  const v = inst();
  const grid = box.querySelector('.mk-grid');
  box.querySelector('.mk-more').hidden = true;
  box.querySelector('.mk-load').hidden = true;
  const row = (kind, id, title, sub, on, canToggle = true) => `<div class="mk-row"><div class="mk-rt"><b>${esc(clean(title))}</b><small class="muted">${esc(sub)}</small></div>${canToggle ? `<label class="switch"><input type="checkbox" data-mktog="${kind}:${esc(id)}" ${on ? 'checked' : ''}><span class="slider"></span></label>` : ''}<button class="icon-btn" data-mkdel="${kind}:${esc(id)}" title="${esc(T('spiceRemove'))}">${icon('trash')}</button></div>`;
  grid.innerHTML = `<div class="mk-inst-list">
    <section><h3>${esc(T('spiceExts'))}</h3>${v.ext.map((x) => row('ext', x.id, x.name, x.url ? clean(x.url.replace(/^https:\/\/raw\.githubusercontent\.com\//, '')) : T('spiceFromFile'), x.on !== false)).join('') || `<p class="muted small">${esc(T('spiceNone'))}</p>`}</section>
    <section><h3>${esc(T('spiceThemes'))}</h3>${v.theme ? row('theme', v.theme.id, v.theme.name, clean(`${v.theme.user}/${v.theme.repo}`), true, false) : `<p class="muted small">${esc(T('spiceNone'))}</p>`}</section>
    <section><h3>${esc(T('spiceSnips'))}</h3>${v.snips.map((x) => row('snip', x.id, x.title, x.src === 'own' ? T('spiceOwnSnip') : 'Marketplace', x.on !== false)).join('') || `<p class="muted small">${esc(T('spiceNone'))}</p>`}</section>
    <section><h3>${esc(T('spiceApps'))}</h3>${v.apps.map((x) => row('app', x.name, x.title, clean(`${x.user}/${x.repo}`), true, false)).join('') || `<p class="muted small">${esc(T('spiceNone'))}</p>`}</section>
    <section class="mk-add"><h3>${esc(T('spiceAddOwn'))}</h3>
      <div class="mk-addrow"><input id="mkurl" class="mk-in" type="url" placeholder="${esc(T('spiceUrlPh'))}" autocomplete="off" spellcheck="false"><button class="btn" data-mkurl>${icon('download')}${esc(T('spiceInstall'))}</button><button class="btn ghost" data-mkfile>${icon('upload')}${esc(T('spiceFile'))}</button></div>
      <div class="mk-addsnip"><input id="mksnt" class="mk-in" type="text" maxlength="120" placeholder="${esc(T('spiceSnipName'))}"><textarea id="mksnc" class="spice-css" rows="5" spellcheck="false" placeholder=".main-trackInfo-name { letter-spacing: .02em; }"></textarea><div class="spice-css-acts"><button class="btn primary" data-mksnip>${esc(T('spiceSnipAdd'))}</button></div></div>
    </section></div>`;
}
async function loadTab(box, more = false) {
  const seq = ++st.seq;
  if (!more) { st.items = []; st.page = 1; st.total = 0; st.err = ''; }
  if (st.tab === 'installed') return paint(box);
  st.busy = true;
  paint(box);
  try {
    if (st.tab === 'snip') {
      st.items = await snippetList();
      st.total = st.items.length;
    } else {
      const [bl, res] = await Promise.all([getBlacklist(), searchRepos(TOPICS[st.tab], st.page, st.sort)]);
      if (seq !== st.seq) return;
      st.total = res.total;
      const repos = res.items.filter((r) => !r.archived && !bl.includes(String(r.html).toLowerCase()));
      // six manifests at a time, like the original; the grid fills as they arrive
      let next = 0;
      const work = async () => {
        while (next < repos.length && seq === st.seq) {
          const r = repos[next++];
          const [u, n] = r.full.split('/');
          const list = await manifests(u, n, r.branch).catch(() => []);
          if (seq !== st.seq) return;
          const add = cardItems(st.tab, r, list).filter((x) => !st.items.some((y) => y.id === x.id));
          if (add.length) { st.items.push(...add); paintSoon(box); }
        }
      };
      await Promise.all(Array.from({ length: 6 }, work));
    }
  } catch (e) {
    st.err = e.message;
  } finally {
    if (seq === st.seq) { st.busy = false; paint(box); }
  }
}
let paintT = 0;
const paintSoon = (box) => { if (!paintT) paintT = setTimeout(() => { paintT = 0; paint(box); }, 120); };

function readme(it) {
  const w = document.createElement('div');
  w.className = 'modal-wrap mk-readme-wrap';
  const links = it.html ? `<a class="btn ghost" href="${esc(it.html)}" target="_blank" rel="noopener noreferrer" data-ext>${icon('link')}GitHub</a>` : '';
  w.innerHTML = `<div class="modal mk-readme" role="dialog" aria-modal="true"><div class="mk-rhead"><div><h2>${esc(clean(it.title))}</h2><p class="muted small">${esc(clean(it.desc))}</p></div><div class="mk-racts">${links}<button class="btn primary" data-rinst>${icon(isInst(it) ? 'trash' : 'download')}${esc(isInst(it) ? T('spiceRemove') : T('spiceInstall'))}</button><button class="icon-btn" data-rx aria-label="${esc(T('close'))}">${icon('close')}</button></div></div><div class="mk-md">${it.kind === 'snip' ? `${it.img ? `<img src="${esc(it.img)}" alt="">` : ''}<pre><code>${esc(it.code)}</code></pre>` : `<p class="muted">${esc(T('loadingPage'))}</p>`}</div></div>`;
  document.body.appendChild(w);
  const close = () => w.remove();
  w.addEventListener('mousedown', (e) => e.target === w && close());
  w.querySelector('[data-rx]').onclick = close;
  w.querySelector('[data-rinst]').onclick = async () => { close(); await toggleInstall(it); };
  if (it.kind !== 'snip' && it.readme) getText(it.readme).then((s) => { const m = w.querySelector('.mk-md'); if (m) m.innerHTML = md(s, it.readme) || `<p class="muted">${esc(T('noResults'))}</p>`; }).catch(() => { const m = w.querySelector('.mk-md'); if (m) m.innerHTML = `<p class="muted">${esc(T('spiceNoReadme'))}</p>`; });
  else if (it.kind !== 'snip') w.querySelector('.mk-md').innerHTML = `<p class="muted">${esc(T('spiceNoReadme'))}</p>`;
}
async function toggleInstall(it) {
  try {
    if (isInst(it)) {
      if (it.kind === 'ext') await removeExtension(it.id);
      else if (it.kind === 'theme') await removeTheme();
      else if (it.kind === 'snip') await removeSnippet(it.id);
      else if (it.kind === 'app') { const a = inst().apps.find((x) => x.id === it.id); if (a) await removeApp(a.name); }
      B.toast(T('spiceRemoved', { name: clean(it.title) }));
    } else {
      let ok = true;
      if (it.kind === 'ext') ok = await installExtension({ id: it.id, name: it.url.split('/').pop(), url: it.url });
      else if (it.kind === 'theme') await installTheme(it);
      else if (it.kind === 'snip') await addSnippet({ title: it.title, code: it.code, preview: it.img });
      else if (it.kind === 'app') ok = await installApp(it);
      if (ok) B.toast(T('spiceInstalledN', { name: clean(it.title) }));
    }
  } catch (e) {
    B.toast(e.message || String(e), 'err');
    if (e.link) B.openExt(e.link);
  }
  const box = document.querySelector('.mk');
  if (box) paint(box);
}
async function installFromUrl(raw) {
  const u = String(raw || '').trim();
  if (!okUrl(u)) throw new Error(T('spiceBadUrl'));
  const gh = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(\/.*)?)?\/?$/i.exec(u);
  if (gh && !/\.m?js$/i.test(u)) {
    const [, user, repo, br] = gh;
    const meta = await fetch(`https://api.github.com/repos/${user}/${repo}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const branch = br || meta?.default_branch || 'main';
    const list = await manifests(user, repo, branch);
    const repoObj = { full: `${user}/${repo}`, branch, stars: meta?.stargazers_count ?? null, html: `https://github.com/${user}/${repo}` };
    const it = cardItems('ext', repoObj, list)[0] || cardItems('theme', repoObj, list)[0] || cardItems('app', repoObj, list)[0] || { kind: 'app', id: `${user}/${repo}/app`, user, repo, branch, title: repo };
    if (isInst(it)) return it.title;
    await toggleInstall(it);
    return it.title;
  }
  const url = u.replace(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\//i, `${RAW}/$1/$2/`);
  if (!/\.m?js(\?|$)/i.test(url)) throw new Error(T('spiceBadUrl'));
  await installExtension({ url, name: url.split('?')[0].split('/').pop(), src: 'url' });
  return url.split('/').pop();
}

function marketplace(box) {
  box.innerHTML = `<div class="mk">
    <header class="mk-top"><nav class="mk-tabs" role="tablist">${[['ext', T('spiceExts')], ['theme', T('spiceThemes')], ['snip', T('spiceSnips')], ['app', T('spiceApps')], ['installed', T('spiceInstalled')]].map(([k, l]) => `<button class="chip${st.tab === k ? ' on' : ''}" role="tab" data-mktab="${k}">${esc(l)}</button>`).join('')}</nav>
      <div class="mk-tools"><label class="mk-q">${icon('search')}<input type="search" id="mkq" placeholder="${esc(T('spiceMkSearch'))}" value="${esc(st.q)}" autocomplete="off"></label><select id="mksort" class="mk-sort" aria-label="${esc(T('sort'))}"><option value="stars"${st.sort === 'stars' ? ' selected' : ''}>${esc(T('spiceSortStars'))}</option><option value="updated"${st.sort === 'updated' ? ' selected' : ''}>${esc(T('spiceSortNew'))}</option><option value="az"${st.sort === 'az' ? ' selected' : ''}>A–Z</option></select></div></header>
    <div class="mk-reload" ${needReload ? '' : 'hidden'}><span>${esc(T('spiceReload'))}</span><button class="btn sm primary" data-mkreload>${esc(T('spiceReloadNow'))}</button></div>
    <div class="mk-grid"></div><div class="mk-load">${icon('refresh')}</div><button class="btn mk-more" hidden>${esc(T('more'))}</button>
  </div>`;
  const root = box.querySelector('.mk');
  root.addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-mktab]');
    if (tab) { st.tab = tab.dataset.mktab; root.querySelectorAll('[data-mktab]').forEach((b) => b.classList.toggle('on', b === tab)); return loadTab(root); }
    const ib = e.target.closest('[data-mkinst]');
    if (ib) { e.stopPropagation(); ib.disabled = true; await toggleInstall(st.items[Number(ib.dataset.mkinst)]); return; }
    const card = e.target.closest('[data-mk]');
    if (card) return readme(st.items[Number(card.dataset.mk)]);
    if (e.target.closest('.mk-more')) { st.page++; return loadTab(root, true); }
    if (e.target.closest('[data-mkreload]')) return location.reload();
    const del = e.target.closest('[data-mkdel]');
    if (del) {
      const [k, ...rest] = del.dataset.mkdel.split(':'), id = rest.join(':');
      if (k === 'ext') await removeExtension(id); else if (k === 'theme') await removeTheme(); else if (k === 'snip') await removeSnippet(id); else if (k === 'app') await removeApp(id);
      return paint(root);
    }
    if (e.target.closest('[data-mkurl]')) {
      const inp = root.querySelector('#mkurl');
      try { const n = await installFromUrl(inp.value); inp.value = ''; B.toast(T('spiceInstalledN', { name: n })); } catch (err) { B.toast(err.message, 'err'); }
      return paint(root);
    }
    if (e.target.closest('[data-mkfile]')) {
      const f = Object.assign(document.createElement('input'), { type: 'file', accept: '.js,.mjs,text/javascript' });
      f.onchange = async () => { const file = f.files?.[0]; if (!file || file.size > MAX_FILE) return; try { if (await installExtension({ name: file.name, code: await file.text(), src: 'file' })) B.toast(T('spiceInstalledN', { name: file.name })); } catch (err) { B.toast(err.message, 'err'); } paint(root); };
      return f.click();
    }
    if (e.target.closest('[data-mksnip]')) {
      const tt = root.querySelector('#mksnt').value.trim(), code = root.querySelector('#mksnc').value;
      if (!tt || !code.trim()) return B.toast(T('spiceSnipNeed'), 'err');
      await addSnippet({ title: tt, code, src: 'own' });
      B.toast(T('saved'));
      return paint(root);
    }
  });
  root.addEventListener('change', async (e) => {
    if (e.target.id === 'mksort') { st.sort = e.target.value; if (st.sort !== 'az' && st.tab !== 'snip' && st.tab !== 'installed') return loadTab(root); return paint(root); }
    const tg = e.target.closest('[data-mktog]');
    if (tg) { const [k, ...rest] = tg.dataset.mktog.split(':'), id = rest.join(':'); if (k === 'ext') toggleExtension(id, tg.checked); else if (k === 'snip') await toggleSnippet(id, tg.checked); }
  });
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-mk]')) readme(st.items[Number(e.target.dataset.mk)]); });
  let qt = 0;
  root.querySelector('#mkq').addEventListener('input', (e) => { clearTimeout(qt); qt = setTimeout(() => { st.q = e.target.value; paint(root); }, 120); });
  if (st.items.length && st.tab !== 'installed') paint(root);
  else loadTab(root);
}

/** Starts what the person installed: extensions in the order they were added, then custom apps. */
export async function startStore(bridge) {
  B = bridge;
  addBuiltinApp('marketplace', { title: 'Marketplace', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-1.2 11.2a1.5 1.5 0 0 1-1.5 1.3H7.7a1.5 1.5 0 0 1-1.5-1.3z"/><path d="M9 10.5V7a3 3 0 0 1 6 0v3.5"/></svg>' }, marketplace);
  const v = inst();
  for (const a of v.apps) {
    const f = await fileGet('app:' + a.name);
    if (f?.code) { try { addApp(a.name, f.meta || { title: a.title }, f.code, f.css); for (const c of f.ext || []) await runExtension(a.name + '-extension.js', c); } catch (e) { console.error(e); } }
  }
  for (const x of v.ext) {
    if (x.on === false) continue;
    const code = await fileGet('ext:' + x.id);
    if (code) await runExt(x.id, x.name, code);
    else if (x.url) getText(x.url).then(async (c) => { await fileSet('ext:' + x.id, c); runExt(x.id, x.name, c); }).catch(() => {});
  }
  // the CSS text may be missing on a new start of the same device (storage was full or cleared): write it again
  if (!localStorage.getItem(CSS_KEY) && (v.theme || v.snips.length)) writeCss(v);
}
export { iconHtml };
