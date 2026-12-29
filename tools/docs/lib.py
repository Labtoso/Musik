"""Small helpers that write the HTML of a docs page."""

RAW = 'https://raw.githubusercontent.com/Labtoso/Musik/main/deploy'
PX = f'bash -c "$(curl -fsSL {RAW}/proxmox.sh)"'
DEB = f'curl -fsSL {RAW}/install.sh | sudo bash'
ZIMA = f'curl -fsSL {RAW}/zimaos.sh | bash'
DOCK = 'git clone https://github.com/Labtoso/Musik.git && cd Musik && docker compose up -d --build'
WIN = ('try { Invoke-WebRequest https://github.com/Labtoso/Musik/releases/latest/download/streyn-server-windows-x64.exe '
       '-OutFile streyn-server.new.exe -ErrorAction Stop; Move-Item -Force streyn-server.new.exe streyn-server.exe -ErrorAction Stop; '
       '.\\streyn-server.exe } catch { Remove-Item streyn-server.new.exe -ErrorAction Ignore; throw }')
REL = 'https://github.com/Labtoso/Musik/releases/latest'
ISSUES = 'https://github.com/Labtoso/Musik/issues'
DISCORD = 'https://discord.gg/bN2MTKwVaN'


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def pre(code, ctx=''):
    c = f' data-ctx="{esc(ctx)}"' if ctx else ''
    return f'<pre{c}><code>{esc(code)}</code></pre>'


def note(title, *ps, warn=False):
    return f'<div class="note{" warn" if warn else ""}"><b>{title}</b><div>' + ''.join(f'<p>{p}</p>' for p in ps) + '</div></div>'


def step(title, text=''):
    return f'<b>{title}</b><div>{text}</div>' if text else f'<b>{title}</b>'


def steps(*items):
    return '<ol class="steps">' + ''.join(f'<li>{i}</li>' for i in items) + '</ol>'


def table(head, rows):
    h = ''.join(f'<th>{x}</th>' for x in head)
    b = ''.join('<tr>' + ''.join(f'<td>{c}</td>' for c in r) + '</tr>' for r in rows)
    return f'<table><thead><tr>{h}</tr></thead><tbody>{b}</tbody></table>'


def tabs(items, key):
    t = ''.join(f'<button type="button" role="tab" id="{key}-t{i}" aria-controls="{key}-p{i}">{n}</button>' for i, (n, _) in enumerate(items))
    p = ''.join(f'<div role="tabpanel" id="{key}-p{i}" aria-labelledby="{key}-t{i}">{c}</div>' for i, (_, c) in enumerate(items))
    return f'<div class="tabs" data-key="{key.split("-")[0]}"><div role="tablist">{t}</div>{p}</div>'


def fix(q, *body, tag='', id=''):
    t = f'<span class="tag">{tag}</span>' if tag else ''
    i = f' id="{id}"' if id else ''
    return f'<details class="fix"{i}><summary>{q}{t}</summary><div>' + ''.join(body) + '</div></details>'


def facts(*pairs):
    return '<ul class="facts">' + ''.join(f'<li><span>{k}</span>{v}</li>' for k, v in pairs) + '</ul>'


def way(name, tag, need, text, plats, href, label, pri=False):
    t = f'<em>{tag}</em>' if tag else ''
    t += f'<span class="need">{need}</span>' if need else ''
    arrow = '<svg class="i" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>'
    return (f'<div class="way"><div class="n">{name}{t}</div><div><p>{text}</p><small>{plats}</small></div>'
            f'<a class="go{" pri" if pri else ""}" href="#/{href}">{label}{arrow}</a></div>')


def lk(href, title, text):
    return f'<a class="lk" href="#/{href}"><b>{title}</b><span>{text}</span><i>→</i></a>'


def lks(*items):
    return '<nav class="lks">' + ''.join(items) + '</nav>'


def shot(src, alt, cap=''):
    c = f'<figcaption>{cap}</figcaption>' if cap else ''
    return f'<figure class="shot"><button type="button"><img src="../shots/v2/{src}" alt="{alt}" loading="lazy"></button>{c}</figure>'


def P(s):
    return f'<span class="path">{s}</span>'


def lead(s):
    return f'<p class="lead">{s}</p>'
