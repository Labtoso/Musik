"""Builds site/docs/index.html from the pages in this folder: python3 tools/docs/build.py"""
import html
import importlib
import os
import re
import sys
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
OUT = os.path.join(HERE, '..', '..', 'site', 'docs', 'index.html')


def read(name):
    with open(os.path.join(HERE, name), encoding='utf-8') as f:
        return f.read()


out = ''
for lang in ('en', 'de'):
    pages = importlib.import_module(f'pages_{lang}').PAGES
    out += f'<!-- {"English" if lang == "en" else "Deutsch"} -->\n'
    for pid, group, gtag, title, h1, body in pages:
        a = f'data-l="{lang}" data-p="{pid}" data-g="{html.escape(group)}" data-t="{html.escape(title)}"'
        if gtag:
            a += f' data-gt="{html.escape(gtag)}"'
        if h1:
            a += f' data-h="{html.escape(h1, quote=True)}"'
        out += f'<template {a}>{body.strip()}\n</template>\n'

# every diagram gets its own marker ids and a spoken label
n = [0]


def fig(m):
    f = m.group(0)
    n[0] += 1
    for old in sorted(set(re.findall(r'id="(ar\d+t?)"', f)), key=len, reverse=True):
        new = old.replace('ar', f'dg{n[0]}-', 1)
        f = f.replace(f'id="{old}"', f'id="{new}"').replace(f'url(#{old})', f'url(#{new})')
    return f


out = re.sub(r'<figure class="fig">.*?</figure>', fig, out, flags=re.S)
cut = out.index('<template data-l="de"')


def label(m):
    svg = m.group(0)
    de = m.start() > cut
    parts = []
    for cls, txt in re.findall(r'<text class="(tx|sx)"[^>]*>([^<]*)</text>', svg):
        txt = html.unescape(txt)
        if cls == 'tx':
            parts.append([txt, []])
        elif parts:
            parts[-1][1].append(txt)
    text = ('Schaubild: ' if de else 'Diagram: ') + '; '.join(t + (' (' + ' '.join(s) + ')' if s else '') for t, s in parts)
    return svg.replace('role="img"', f'role="img" aria-label="{html.escape(text, quote=True)}"', 1)


out = re.sub(r'<svg class="(?:wide|tall)"[^>]*>.*?</svg>', label, out, flags=re.S)
ids = re.findall(r'id="(dg[^"]+)"', out)
assert len(ids) == len(set(ids)), 'diagram ids repeat'
en = re.findall(r'<template data-l="en" data-p="([^"]*)"', out)
de = re.findall(r'<template data-l="de" data-p="([^"]*)"', out)
assert en == de, f'pages differ between languages: {en} vs {de}'

page = read('shell.html').replace('/*CSS*/', read('style.css').strip()).replace('<!--PAGES-->', out.strip()).replace('/*JS*/', read('app.js').strip())
with open(OUT, 'w', encoding='utf-8') as f:
    f.write(page)
print('wrote', os.path.normpath(OUT), len(page), 'bytes,', len(en), 'pages,', n[0], 'diagrams')
