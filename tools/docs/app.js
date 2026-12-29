(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch {} return v; };
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const ico = {
    copy: '<svg class="i" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
    check: '<svg class="i" viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  };
  const T = {
    en: { search: 'Search the docs', none: 'Nothing found for', prev: 'Previous', next: 'Next', copy: 'Copy', copied: 'Copied', edit: 'Edit on GitHub', site: 'Website', download: 'Download', code: 'Code on', menu: 'Menu', find: 'Search', stuck: 'Still stuck?', stuckp: 'Ask on our Discord, we help you there.', term: 'Terminal' },
    de: { search: 'Docs durchsuchen', none: 'Nichts gefunden für', prev: 'Zurück', next: 'Weiter', copy: 'Kopieren', copied: 'Kopiert', edit: 'Auf GitHub bearbeiten', site: 'Website', download: 'Download', code: 'Code auf', menu: 'Menü', find: 'Suchen', stuck: 'Kommst du nicht weiter?', stuckp: 'Frag auf unserem Discord, wir helfen dir dort.', term: 'Terminal' },
  };
  let lang = store('musik.site.lang') === 'de' ? 'de' : 'en';
  const qlang = new URLSearchParams(location.search).get('lang');
  if (qlang === 'de' || qlang === 'en') lang = qlang;
  const pages = () => $$(`template[data-l="${lang}"]`).map((t) => ({ id: t.dataset.p, group: t.dataset.g, tag: t.dataset.gt || '', title: t.dataset.t, tpl: t }));
  let cur = '', index = null;
  // addresses from earlier docs
  const OLD = { start: '', sources: 'spotify', listen: '', player: '', look: '', share: 'public', help: 'connection', config: 'settings', offline: '', local: 'device' };

  const route0 = (h) => h.replace(/^#\/?/, '').split('/')[0];
  const route = () => {
    const [p, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
    const dec = (v) => { try { return decodeURIComponent(v); } catch { return ''; } };
    let id = dec(p || '');
    if (Object.prototype.hasOwnProperty.call(OLD, id) && !pages().some((x) => x.id === id)) id = OLD[id];
    return { p: id, a: dec(rest.join('/')) };
  };
  const groups = (list) => {
    const out = [];
    list.slice(1).forEach((p) => {
      let g = out.find((x) => x.name === p.group);
      if (!g) out.push((g = { name: p.group, tag: '', items: [] }));
      if (p.tag) g.tag = p.tag;
      g.items.push(p);
    });
    return out;
  };

  function sidebar() {
    const list = pages();
    let html = `<a class="home${cur === '' ? ' on' : ''}" href="#/">${esc(list[0].title)}</a>`;
    groups(list).forEach((g) => {
      html += `<div class="grp"><p>${esc(g.name)}${g.tag ? `<em>${esc(g.tag)}</em>` : ''}</p><ul>`;
      g.items.forEach((p) => (html += `<li><a href="#/${p.id}"${p.id === cur ? ' class="on" aria-current="page"' : ''}>${esc(p.title)}</a></li>`));
      html += '</ul></div>';
    });
    html += `<a class="help discord-link" href="https://discord.gg/bN2MTKwVaN" target="_blank" rel="noopener"><b>${T[lang].stuck}</b>${T[lang].stuckp}</a>`;
    $('#side').innerHTML = html;
  }

  /** Everything before the first h2 is the page head, every h2 opens a row with its heading on the left. */
  function layout(doc, frag) {
    const head = $('.head', doc);
    let sec = null, body = null;
    [...frag.childNodes].forEach((n) => {
      if (n.nodeType === 1 && n.tagName === 'H2') {
        sec = document.createElement('section');
        sec.className = 'sec' + (n.dataset.wide !== undefined ? ' wide' : '');
        const sh = document.createElement('div'); sh.className = 'sh'; sh.appendChild(n);
        body = document.createElement('div'); body.className = 'sb';
        sec.append(sh, body);
        doc.appendChild(sec);
      } else if (body) body.appendChild(n);
      else head.appendChild(n);
    });
  }

  function enhance(doc) {
    const seen = {};
    $$('[id]', doc).forEach((el) => (seen[el.id] = 1));
    $$('h2, h3', doc).forEach((h) => {
      if (!h.id) {
        let id = slug(h.textContent) || 'section';
        if (seen[id]) id += '-' + ++seen[id]; else seen[id] = 1;
        h.id = id;
      }
      if (h.tagName === 'H3') {
        const a = document.createElement('a');
        a.className = 'hash'; a.href = `#/${cur}/${h.id}`; a.textContent = '#'; a.setAttribute('aria-hidden', 'true'); a.tabIndex = -1;
        h.prepend(a);
      }
    });
    $$('table', doc).forEach((t) => { const w = document.createElement('div'); w.className = 'tw'; t.replaceWith(w); w.appendChild(t); });
    $$('pre', doc).forEach((pre) => {
      const box = document.createElement('div');
      box.className = 'term';
      box.innerHTML = `<div class="term-h"><span>${esc(pre.dataset.ctx || T[lang].term)}</span><button class="copy" type="button">${ico.copy}<span>${T[lang].copy}</span></button></div>`;
      pre.replaceWith(box); box.appendChild(pre);
      const b = $('.copy', box);
      b.addEventListener('click', async () => {
        const text = pre.textContent;
        let ok = false;
        try { await navigator.clipboard.writeText(text); ok = true; } catch {
          const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select(); try { ok = document.execCommand('copy'); } catch {} ta.remove();
        }
        if (!ok) return;
        b.classList.add('ok'); b.innerHTML = `${ico.check}<span>${T[lang].copied}</span>`;
        setTimeout(() => { b.classList.remove('ok'); b.innerHTML = `${ico.copy}<span>${T[lang].copy}</span>`; }, 1600);
      });
    });
    $$('.tabs', doc).forEach((box) => {
      const tabs = $$('[role=tab]', box), panels = $$('[role=tabpanel]', box);
      const key = 'musik.docs.tab.' + (box.dataset.key || 'sys');
      panels.forEach((p) => (p.tabIndex = 0));
      $('[role=tablist]', box)?.setAttribute('aria-label', 'System');
      const pick = (i) => { tabs.forEach((t, j) => { t.setAttribute('aria-selected', i === j); t.tabIndex = i === j ? 0 : -1; }); panels.forEach((p, j) => (p.hidden = i !== j)); };
      tabs.forEach((t, i) => t.addEventListener('click', () => { pick(i); store(key, i); }));
      tabs.forEach((t, i) => t.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        const k = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : d ? (i + d + tabs.length) % tabs.length : -1;
        if (k < 0) return;
        e.preventDefault();
        pick(k); store(key, k); tabs[k].focus();
      }));
      pick(Math.min(+store(key) || 0, tabs.length - 1));
    });
  }

  // calm reveals as rows scroll in
  const io = window.IntersectionObserver && !matchMedia('(prefers-reduced-motion: reduce)').matches
    ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' })
    : null;
  function reveal(doc) {
    if (!io) return;
    io.disconnect();
    $$('.sec, .way, .pn', doc).forEach((el) => {
      if (el.getBoundingClientRect().top < innerHeight) return;
      el.classList.add('rv'); io.observe(el);
    });
  }

  function render(scroll = true) {
    const list = pages();
    const r = route();
    let i = list.findIndex((p) => p.id === r.p);
    if (i < 0) { i = 0; if (location.hash && location.hash !== '#/') history.replaceState(null, '', '#/'); r.a = ''; }
    else if (r.p !== route0(location.hash)) history.replaceState(null, '', '#/' + r.p + (r.a ? '/' + encodeURIComponent(r.a) : ''));
    const page = list[i];
    cur = page.id;
    const doc = $('#doc');
    const eyebrow = page.id ? `${esc(page.group)}${page.tag ? `<em>${esc(page.tag)}</em>` : ''}` : 'Streyn Docs';
    doc.innerHTML = `<header class="head"><p class="eyebrow">${eyebrow}</p><h1>${page.tpl.dataset.h || esc(page.title)}</h1></header>`;
    layout(doc, page.tpl.content.cloneNode(true));
    const prev = list[i - 1], next = list[i + 1];
    doc.insertAdjacentHTML('beforeend', `
      <nav class="pn">${prev ? `<a class="prev" href="#/${prev.id}"><small>← ${T[lang].prev}</small><b>${esc(prev.title)}</b></a>` : ''}${next ? `<a class="next" href="#/${next.id}"><small>${T[lang].next} →</small><b>${esc(next.title)}</b></a>` : ''}</nav>
      <footer class="foot"><a class="word" href="../" aria-label="Streyn"><span class="disc" aria-hidden="true"></span><span class="wm" aria-hidden="true"></span></a><div class="fl"><a class="discord-link" href="https://discord.gg/bN2MTKwVaN" target="_blank" rel="noopener">Discord</a><a class="gh" href="https://github.com/Labtoso/Musik">${T[lang].code} <b>GitHub</b></a><a href="https://github.com/Labtoso/Musik/releases">Releases</a><a class="edit" href="https://github.com/Labtoso/Musik/tree/main/tools/docs">${T[lang].edit}</a><a href="https://labtoso.de/impressum" target="_blank" rel="noopener">Impressum</a><a href="https://labtoso.de/datenschutz" target="_blank" rel="noopener">Datenschutz</a><span>© LabtosoStudios</span></div></footer>`);
    enhance(doc);
    document.title = page.id ? `${page.title} · Streyn Docs` : 'Streyn Docs';
    sidebar();
    discordLinks();
    nav(false);
    if (r.a) {
      const el = document.getElementById(r.a);
      if (el) { if (el.tagName === 'DETAILS') el.open = true; el.scrollIntoView(); reveal(doc); return; }
    }
    if (scroll || r.a) scrollTo(0, 0);
    reveal(doc);
    if (document.activeElement === document.body && !$('#pal').classList.contains('open')) { const h = $('h1', doc); h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }

  // pictures open large on click
  const zoom = document.createElement('div');
  zoom.className = 'zoom';
  zoom.innerHTML = '<img alt="">';
  document.body.appendChild(zoom);
  const closeZoom = () => zoom.classList.remove('open');
  zoom.addEventListener('click', closeZoom);
  document.addEventListener('click', (e) => {
    const im = e.target.closest('#doc figure.shot button')?.querySelector('img');
    if (!im) return;
    $('img', zoom).src = im.currentSrc || im.src;
    $('img', zoom).alt = im.alt || '';
    zoom.classList.add('open');
  });

  // in-page anchors scroll without leaving the page
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#/"]');
    if (!a) return;
    const [, p, ...rest] = a.getAttribute('href').split('/');
    if ((p || '') === cur && rest.length) {
      e.preventDefault();
      history.replaceState(null, '', a.getAttribute('href'));
      const el = document.getElementById(rest.join('/'));
      if (el) {
        if (el.tagName === 'DETAILS') el.open = true;
        el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
      nav(false);
    }
  });
  addEventListener('hashchange', () => render());

  // search over every page of the current language
  function buildIndex() {
    index = [];
    pages().forEach((p) => {
      const div = document.createElement('div');
      div.appendChild(p.tpl.content.cloneNode(true));
      $$('td, th, li, p, summary, [role=tab], b, span, i', div).forEach((x) => x.append(' '));
      let head = '', id = '', text = '';
      const push = () => { if (text.trim() || head) index.push({ p: p.id, page: p.title, head, id, text: text.replace(/\s+/g, ' ').trim() }); };
      const seen = {};
      [...div.children].forEach((el) => {
        if (el.tagName === 'DETAILS' && el.id) {
          index.push({ p: p.id, page: p.title, head: (() => { const s = $('summary', el).cloneNode(true); s.querySelector('.tag')?.remove(); return s.textContent.trim(); })(), id: el.id, text: ($('summary + div', el)?.textContent || '').replace(/\s+/g, ' ').trim() });
          return;
        }
        if (el.tagName === 'H2' || el.tagName === 'H3') {
          push(); head = el.textContent.trim();
          id = el.id || slug(head);
          if (!el.id) { if (seen[id]) id += '-' + ++seen[id]; else seen[id] = 1; }
          text = '';
        } else text += ' ' + el.textContent;
      });
      push();
    });
  }
  let sel = -1;
  function search() {
    const q = $('#q').value.trim().toLowerCase();
    const box = $('#results');
    if (!q) { box.innerHTML = ''; $('#q').setAttribute('aria-expanded', 'false'); $('#q').removeAttribute('aria-activedescendant'); return; }
    if (!index) buildIndex();
    const words = q.split(/\s+/);
    const hits = index.map((e) => {
      const hay = (e.page + ' ' + e.head + ' ' + e.text).toLowerCase();
      if (!words.every((w) => hay.includes(w))) return null;
      let score = 0;
      words.forEach((w) => { if (e.page.toLowerCase().includes(w)) score += 3; if (e.head.toLowerCase().includes(w)) score += 2; });
      return { e, score };
    }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 12);
    sel = hits.length ? 0 : -1;
    const hl = (s) => {
      const low = s.toLowerCase(), on = new Array(s.length).fill(false);
      words.forEach((w) => { if (w.length > 1) for (let k = low.indexOf(w); k !== -1; k = low.indexOf(w, k + 1)) for (let j = k; j < k + w.length && j < s.length; j++) on[j] = true; });
      let out = '', open = false;
      for (let j = 0; j < s.length; j++) { if (on[j] !== open) { out += on[j] ? '<mark>' : '</mark>'; open = on[j]; } out += esc(s[j]); }
      return open ? out + '</mark>' : out;
    };
    const snip = (t) => { const k = t.toLowerCase().indexOf(words[0]); const s = Math.max(0, k - 50); return (s ? '…' : '') + t.slice(s, s + 150); };
    box.innerHTML = hits.length
      ? hits.map(({ e }, i) => `<a href="#/${e.p}${e.head ? '/' + e.id : ''}" id="hit${i}" class="${i === 0 ? 'sel' : ''}" role="option" aria-selected="${i === 0}"><b>${hl(e.page)}${e.head ? ` <span>› ${hl(e.head)}</span>` : ''}</b><small>${hl(snip(e.text))}</small></a>`).join('')
      : `<div class="none">${T[lang].none} „${esc(q)}“</div>`;
    $('#q').setAttribute('aria-expanded', hits.length > 0);
    if (hits.length) $('#q').setAttribute('aria-activedescendant', 'hit0'); else $('#q').removeAttribute('aria-activedescendant');
  }
  let back = null;
  const behind = () => [$('.bar'), $('#side'), $('main')];
  const openSearch = () => {
    if ($('#pal').classList.contains('open')) { $('#q').select(); return; }
    back = document.activeElement;
    $('#pal').classList.add('open');
    behind().forEach((el) => (el.inert = true));
    $('#q').focus(); $('#q').select();
  };
  const closeSearch = () => {
    $('#pal').classList.remove('open'); $('#q').value = ''; $('#results').innerHTML = '';
    $('#q').setAttribute('aria-expanded', 'false'); $('#q').removeAttribute('aria-activedescendant');
    behind().forEach((el) => (el.inert = false));
    nav(document.body.classList.contains('nav'));
    back?.focus?.();
  };
  $('#q').addEventListener('input', search);
  $('#q').addEventListener('keydown', (e) => {
    const items = $$('#results a');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((a, i) => { a.classList.toggle('sel', i === sel); a.setAttribute('aria-selected', i === sel); });
      $('#q').setAttribute('aria-activedescendant', items[sel].id);
      items[sel].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && items[sel]) {
      e.preventDefault(); items[sel].click();
    }
  });
  $('#results').addEventListener('click', (e) => { if (e.target.closest('a')) { back = null; closeSearch(); } });
  $('#pal').addEventListener('click', (e) => { if (e.target.id === 'pal') closeSearch(); });
  $('#find').addEventListener('click', openSearch);
  $('#sbtn').addEventListener('click', openSearch);
  addEventListener('keydown', (e) => {
    const typing = /input|textarea/i.test(document.activeElement?.tagName);
    if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); openSearch(); }
    if (e.key === 'Escape') { if ($('#pal').classList.contains('open')) closeSearch(); closeZoom(); nav(false); }
  });
  if (/Mac|iPhone|iPad/.test(navigator.platform)) $$('.kbd').forEach((k) => (k.textContent = '⌘ K'));

  // menu on small screens
  const small = matchMedia('(max-width: 960px)');
  function nav(open) {
    const was = document.body.classList.contains('nav');
    document.body.classList.toggle('nav', open);
    $('#burger').setAttribute('aria-expanded', open);
    $('#side').inert = small.matches && !open;
    $('main').inert = small.matches && open;
    if (open && !was) { const a = $('#side a.on') || $('#side a'); a?.focus({ preventScroll: true }); a?.scrollIntoView({ block: 'nearest' }); }
    else if (!open && was && $('#side').contains(document.activeElement)) $('#burger').focus();
  }
  small.addEventListener('change', () => nav(false));
  $('#burger').addEventListener('click', () => nav(!document.body.classList.contains('nav')));
  $('#scrim').addEventListener('click', () => nav(false));

  // language, shared with the website
  function setLang(l) {
    lang = l; index = null;
    document.documentElement.lang = l;
    $$('.lang button').forEach((b) => { b.classList.toggle('on', b.dataset.l === l); b.setAttribute('aria-pressed', b.dataset.l === l); });
    $$('[data-t]').forEach((el) => { if (el.tagName !== 'TEMPLATE') el.textContent = T[l][el.dataset.t]; });
    $('#q').placeholder = T[l].search + ' …';
    $('#q').setAttribute('aria-label', T[l].search);
    $('#pal').setAttribute('aria-label', T[l].find);
    $('#burger').setAttribute('aria-label', T[l].menu);
    $('#sbtn').setAttribute('aria-label', T[l].find);
    $('.bar .gh').setAttribute('aria-label', T[l].code + ' GitHub');
  }
  $$('.lang button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.l === lang) return;
    store('musik.site.lang', b.dataset.l); setLang(b.dataset.l);
    const u = new URL(location.href), r = route();
    if (u.searchParams.has('lang')) u.searchParams.set('lang', b.dataset.l);
    history.replaceState(history.state, '', u);
    render(!r.a);
  }));

  // Discord invite from links.json, the same file the website and the apps read
  let discordUrl = '';
  function discordLinks() {
    if (!discordUrl) return;
    $$('a.discord-link').forEach((a) => { a.href = discordUrl; });
  }
  fetch('../links.json?' + Date.now(), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
    const u = String(j?.discord || '').trim();
    if (/^https:\/\//.test(u)) { discordUrl = u; discordLinks(); }
  }).catch(() => {});


  setLang(lang);
  render(!location.hash.includes('/', 2));
})();
