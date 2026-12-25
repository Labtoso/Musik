#!/usr/bin/env python3
"""Builds Streyn Craft, the pixel fonts of the Pixel theme.

Source: Monocraft 4.2 by Idrees Hassan (SIL Open Font License 1.1, src/Monocraft.LICENSE), a font drawn after the
block game's own lettering. Monocraft is monospaced; the game's lettering is not. This script reads Monocraft's pixel
grid back out of the outlines, cuts every glyph to its own width plus one pixel of space (the way the game sets text),
and puts the narrow letters back that Monocraft had widened with extra feet to fill its fixed cells (i, l, !, ...).

Three faces, all from the same pixels:
  Streyn Craft       regular
  Streyn Craft Bold  every pixel drawn twice, one pixel apart, one pixel wider (how the game makes bold)
  Streyn Craft Ten   heavy display cut for big titles: grid doubled, thickened by half a pixel right and down

8 design pixels per em, so 16px text is exactly 2 screen pixels per design pixel.
Usage: pip install fonttools skia-pathops brotli && python3 tools/pixelfont/build.py
Writes web/vendor/streyn-craft{,-bold,-ten}.woff2 and web/vendor/streyn-craft.LICENSE.
"""
import os

import pathops
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.pointInsidePen import PointInsidePen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'src', 'Monocraft.ttf')
VENDOR = os.path.join(HERE, '..', '..', 'web', 'vendor')

SP = 120  # one pixel in Monocraft units
PX = 125  # one pixel in our units
EM = 1000  # 8 pixels per em

# Glyphs that Monocraft widened to fill a fixed cell, drawn back narrow. Rows top to bottom, '#' = pixel; the last
# row sits on the baseline unless a descent is given.
NARROW = {
    'i': ('# . # # # # #', 0),
    'l': ('#. #. #. #. #. #. .#', 0),
}


def rows_to_px(rows, descent=0):
    rows = rows.split()
    n = len(rows)
    return {(x, n - 1 - i - descent) for i, r in enumerate(rows) for x, c in enumerate(r) if c == '#'}


def read_pixels(font):
    """codepoint -> set of (x, y) pixels with y up from the baseline, x from the glyph's own left edge"""
    gs = font.getGlyphSet()
    glyf = font['glyf']
    out = {}
    for cp, name in font.getBestCmap().items():
        if 0xE000 <= cp <= 0xF8FF or cp >= 0xF0000 or cp in (0x20, 0xA0):
            continue
        g = glyf[name]
        if not hasattr(g, 'xMin') or g.numberOfContours == 0 and not g.isComposite():
            continue
        g.recalcBounds(glyf)
        offx, offy = g.xMin % SP, g.yMin % SP
        px = set()
        for y in range(g.yMin // SP - 1, g.yMax // SP + 1):
            for x in range(g.xMin // SP - 1, g.xMax // SP + 1):
                pen = PointInsidePen(gs, ((x + 0.5) * SP + offx, (y + 0.5) * SP + offy))
                gs[name].draw(pen)
                if pen.getResult():
                    px.add((x, y))
        if px:
            out[cp] = px
    return out


def trim(px):
    x0 = min(x for x, _ in px)
    return {(x - x0, y) for x, y in px}


def narrow_accents(pixels):
    """i and l with accents (í, ï, ľ, į, ...) follow the narrow base: keep Monocraft's mark, swap the letter under it"""
    import unicodedata
    for cp in list(pixels):
        d = unicodedata.normalize('NFD', chr(cp))
        if len(d) != 2 or d[0] not in NARROW:
            continue
        below = d[1] in '\u0327\u0328'
        body = rows_to_px(*NARROW[d[0]])
        if d[0] == 'i' and not below:
            body = {(x, y) for x, y in body if y < 5}  # the dot gives way to the mark
        top = 4 if d[0] == 'i' else 6
        mark = {(x, y) for x, y in pixels[cp] if (y < 0 if below else y > top)}
        if not mark:
            continue
        mark = trim(mark)
        mw = max(x for x, _ in mark) + 1
        bw = max(x for x, _ in body) + 1
        shift = (mw - bw) // 2
        if shift >= 0:
            pixels[cp] = {(x + shift, y) for x, y in body} | mark
        else:
            pixels[cp] = body | {(x - shift, y) for x, y in mark}


def variant(px, kind):
    """returns (pixel set, unit size in our units, extra advance in units)"""
    if kind == 'regular':
        return px, PX, 0
    if kind == 'bold':
        return px | {(x + 1, y) for x, y in px}, PX, 1
    s = {(2 * x + dx, 2 * y + dy) for x, y in px for dx in (0, 1) for dy in (0, 1)}
    s = s | {(x + 1, y) for x, y in s}
    s = s | {(x, y - 1) for x, y in s}
    return s, PX // 2, 1


def outline(pxset, unit):
    pen = TTGlyphPen(None)
    if not pxset:
        return pen.glyph()
    builder = pathops.OpBuilder(fix_winding=True)
    for x, y in pxset:
        p = pathops.Path()
        p.moveTo(x * unit, y * unit)
        p.lineTo(x * unit, (y + 1) * unit)
        p.lineTo((x + 1) * unit, (y + 1) * unit)
        p.lineTo((x + 1) * unit, y * unit)
        p.close()
        builder.add(p, pathops.PathOp.UNION)
    builder.resolve().draw(pen)
    return pen.glyph()


def build(pixels, kind, family, out):
    names = ['.notdef', 'space', 'nbsp']
    cmap = {0x20: 'space', 0xA0: 'nbsp'}
    glyphs, metrics = {}, {}
    box = {(x, y) for x in range(5) for y in range(7) if x in (0, 4) or y in (0, 6)}
    pxs, unit, extra = variant(box, kind)
    glyphs['.notdef'] = outline(pxs, unit)
    metrics['.notdef'] = ((6 + extra) * PX, 0)
    for n in ('space', 'nbsp'):
        glyphs[n] = TTGlyphPen(None).glyph()
        metrics[n] = ((4 + extra) * PX, 0)
    for cp in sorted(pixels):
        name = 'uni%04X' % cp if cp <= 0xFFFF else 'u%05X' % cp
        names.append(name)
        cmap[cp] = name
        pxs, unit, extra = variant(pixels[cp], kind)
        gl = outline(pxs, unit)
        glyphs[name] = gl
        w = (max(x for x, _ in pxs) + 1) * unit
        metrics[name] = (w + PX * (1 + extra), 0)
    fb = FontBuilder(EM, isTTF=True)
    fb.setupGlyphOrder(names)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    for n, (adv, _) in list(metrics.items()):
        g = fb.font['glyf'][n]
        g.recalcBounds(fb.font['glyf'])
        metrics[n] = (adv, getattr(g, 'xMin', 0))
    fb.setupHorizontalMetrics(metrics)
    # 7 pixel capitals, 1-2 pixel descenders; the line box is 9 pixels like the game's
    fb.setupHorizontalHeader(ascent=8 * PX, descent=-2 * PX, lineGap=0)
    style = 'Regular'  # each face is a family of its own, picked by name in CSS
    copyright_ = 'Copyright (c) 2022, Idrees Hassan (Monocraft). Proportional cut and Bold/Ten faces (c) Streyn.'
    fb.setupNameTable({
        'familyName': family, 'styleName': style, 'copyright': copyright_, 'uniqueFontIdentifier': family + ' ' + style + ' 2.0', 'fullName': family, 'psName': family.replace(' ', '') + '-' + style,
        'version': 'Version 2.0', 'licenseDescription': 'SIL Open Font License 1.1', 'licenseInfoURL': 'https://openfontlicense.org',
    })
    fb.setupOS2(sTypoAscender=8 * PX, sTypoDescender=-2 * PX, sTypoLineGap=0, usWinAscent=8 * PX, usWinDescent=2 * PX,
                sxHeight=5 * PX, sCapHeight=7 * PX, usWeightClass=700 if kind == 'bold' else 400, fsType=0)
    fb.setupPost(underlinePosition=-PX, underlineThickness=PX)
    fb.font.flavor = 'woff2'
    fb.save(out)
    return len(names)


LICENSE_HEAD = """Streyn Craft (streyn-craft.woff2, streyn-craft-bold.woff2, streyn-craft-ten.woff2)
is a Modified Version of Monocraft 4.2 (https://github.com/IdreesInc/Monocraft):
glyphs cut to proportional widths, narrow letters redrawn, Bold and Ten faces derived. Built by tools/pixelfont/build.py.

"""


def main():
    pixels = {cp: trim(px) for cp, px in read_pixels(TTFont(SRC)).items()}
    for ch, spec in NARROW.items():
        pixels[ord(ch)] = rows_to_px(*spec)
    narrow_accents(pixels)
    pixels[ord('ľ')] = rows_to_px('#.# #.# #.. #.. #.. #.. .#.')  # the caron of l is a small stroke at its side
    for kind, fam, fn in (('regular', 'Streyn Craft', 'streyn-craft.woff2'), ('bold', 'Streyn Craft Bold', 'streyn-craft-bold.woff2'),
                          ('ten', 'Streyn Craft Ten', 'streyn-craft-ten.woff2')):
        path = os.path.join(VENDOR, fn)
        n = build(pixels, kind, fam, path)
        print(fn, n, 'glyphs', os.path.getsize(path), 'bytes')
    with open(os.path.join(HERE, 'src', 'Monocraft.LICENSE'), encoding='utf-8') as f:
        lic = f.read()
    with open(os.path.join(VENDOR, 'streyn-craft.LICENSE'), 'w', encoding='utf-8') as f:
        f.write(LICENSE_HEAD + lic)


if __name__ == '__main__':
    main()
