#!/usr/bin/env python3
"""Builds Streyn's own pixel fonts for the Minecraft theme from the bitmaps below (own drawing, no third-party font).

Three faces: Pixel (regular), Pixel Bold (drawn twice, one pixel apart, like block games do it) and Pixel 10
(a heavy display cut: every pixel doubled and thickened by half a pixel to the right and up).

Usage: pip install fonttools skia-pathops brotli && python3 tools/pixelfont/build.py
Writes web/vendor/streyn-pixel{,-bold,-10}.woff2.
"""
import os
import unicodedata

import pathops
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

PX = 100  # one design pixel in font units, 10 pixels per em
EM = 1000

# glyph -> (rows top to bottom, y of the bottom row; 0 = sits on the baseline, -2 = two-row descender)
G = {}


def g(ch, rows, base=0):
    G[ch] = ([r for r in rows.split()], base)


# capitals, 5 x 7
g('A', '.###. #...# #...# ##### #...# #...# #...#')
g('B', '####. #...# ####. #...# #...# #...# ####.')
g('C', '.###. #...# #.... #.... #.... #...# .###.')
g('D', '####. #...# #...# #...# #...# #...# ####.')
g('E', '##### #.... ###.. #.... #.... #.... #####')
g('F', '##### #.... ###.. #.... #.... #.... #....')
g('G', '.#### #.... #..## #...# #...# #...# .###.')
g('H', '#...# #...# ##### #...# #...# #...# #...#')
g('I', '### .#. .#. .#. .#. .#. ###')
g('J', '....# ....# ....# ....# ....# #...# .###.')
g('K', '#...# #..#. ###.. #..#. #...# #...# #...#')
g('L', '#.... #.... #.... #.... #.... #.... #####')
g('M', '#...# ##.## #.#.# #...# #...# #...# #...#')
g('N', '#...# ##..# #.#.# #..## #...# #...# #...#')
g('O', '.###. #...# #...# #...# #...# #...# .###.')
g('P', '####. #...# ####. #.... #.... #.... #....')
g('Q', '.###. #...# #...# #...# #...# #..#. .##.#')
g('R', '####. #...# ####. #...# #...# #...# #...#')
g('S', '.#### #.... .###. ....# ....# #...# .###.')
g('T', '##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..')
g('U', '#...# #...# #...# #...# #...# #...# .###.')
g('V', '#...# #...# #...# #...# #...# .#.#. ..#..')
g('W', '#...# #...# #...# #...# #.#.# ##.## #...#')
g('X', '#...# .#.#. ..#.. .#.#. #...# #...# #...#')
g('Y', '#...# .#.#. ..#.. ..#.. ..#.. ..#.. ..#..')
g('Z', '##### ....# ...#. ..#.. .#... #.... #####')
# small letters, x-height 5, ascenders 7, descenders 2
g('a', '.###. ....# .#### #...# .####')
g('b', '#.... #.... #.##. ##..# #...# #...# ####.')
g('c', '.###. #...# #.... #...# .###.')
g('d', '....# ....# .##.# #..## #...# #...# .####')
g('e', '.###. #...# ##### #.... .####')
g('f', '..## .#.. #### .#.. .#.. .#.. .#..')
g('g', '.#### #...# #...# #...# .#### ....# ####.', -2)
g('h', '#.... #.... #.##. ##..# #...# #...# #...#')
g('i', '# . # # # # #')
g('j', '...# .... ...# ...# ...# ...# ...# #..# .##.', -2)
g('k', '#... #... #..# #.#. ##.. #.#. #..#')
g('l', '#. #. #. #. #. #. .#')
g('m', '##.#. #.#.# #.#.# #...# #...#')
g('n', '####. #...# #...# #...# #...#')
g('o', '.###. #...# #...# #...# .###.')
g('p', '#.##. ##..# #...# #...# ####. #.... #....', -2)
g('q', '.##.# #..## #...# #...# .#### ....# ....#', -2)
g('r', '#.##. ##..# #.... #.... #....')
g('s', '.#### #.... .###. ....# ####.')
g('t', '.#. ### .#. .#. .#. ..#')
g('u', '#...# #...# #...# #...# .####')
g('v', '#...# #...# #...# .#.#. ..#..')
g('w', '#...# #...# #.#.# #.#.# .####')
g('x', '#...# .#.#. ..#.. .#.#. #...#')
g('y', '#...# #...# #...# #...# .#### ....# ####.', -2)
g('z', '##### ...#. ..#.. .#... #####')
g('ß', '.###. #...# #..#. #.##. #...# #...# #.##.')
# digits
g('0', '.###. #...# #..## #.#.# ##..# #...# .###.')
g('1', '..#.. .##.. ..#.. ..#.. ..#.. ..#.. #####')
g('2', '.###. #...# ....# ..##. .#... #.... #####')
g('3', '.###. #...# ....# ..##. ....# #...# .###.')
g('4', '...## ..#.# .#..# #...# ##### ....# ....#')
g('5', '##### #.... ####. ....# ....# #...# .###.')
g('6', '..##. .#... #.... ####. #...# #...# .###.')
g('7', '##### #...# ....# ...#. ..#.. ..#.. ..#..')
g('8', '.###. #...# #...# .###. #...# #...# .###.')
g('9', '.###. #...# #...# .#### ....# ...#. .##..')
# punctuation and signs
g('!', '# # # # # . #')
g('"', '#.# #.#', 5)
g('#', '.#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.')
g('$', '..#.. .#### #.#.. .###. ..#.# ####. ..#..')
g('%', '#...# #..#. ...#. ..#.. .#... .#..# #...#')
g('&', '..#.. .#.#. ..#.. .##.# #..#. #..#. .##.#')
g("'", '# #', 5)
g('(', '..# .#. #.. #.. #.. .#. ..#')
g(')', '#.. .#. ..# ..# ..# .#. #..')
g('*', '#..# .##. #..#', 3)
g('+', '..#.. ..#.. ##### ..#.. ..#..', 1)
g(',', '# #', -1)
g('-', '#####', 3)
g('.', '#')
g('/', '....# ...#. ...#. ..#.. .#... .#... #....')
g(':', '# . . . #')
g(';', '# . . . # #', -1)
g('<', '...# ..#. .#.. #... .#.. ..#. ...#')
g('=', '##### ..... #####', 2)
g('>', '#... .#.. ..#. ...# ..#. .#.. #...')
g('?', '.###. #...# ....# ...#. ..#.. ..... ..#..')
g('@', '.####. #....# #.##.# #.#.## #.#### #..... .####.')
g('[', '### #.. #.. #.. #.. #.. ###')
g('\\', '#.... .#... .#... ..#.. ...#. ...#. ....#')
g(']', '### ..# ..# ..# ..# ..# ###')
g('^', '..#.. .#.#. #...#', 4)
g('_', '#####', -1)
g('`', '#. .#', 5)
g('{', '..## .#.. .#.. #... .#.. .#.. ..##')
g('|', '# # # # # # # # #', -2)
g('}', '##.. ..#. ..#. ...# ..#. ..#. ##..')
g('~', '.##..# #..##.', 3)
g('–', '#####', 3)
g('—', '#######', 3)
g('‘', '.# #.', 5)
g('’', '.# #.', 5)
g('‚', '.# #.', -1)
g('“', '.#.# #.#.', 5)
g('”', '.#.# #.#.', 5)
g('„', '.#.# #.#.', -1)
g('…', '#.#.#')
g('•', '## ##', 2)
g('·', '#', 2)
g('°', '.#. #.# .#.', 4)
g('×', '#.# .#. #.#', 1)
g('«', '..#..# .#..#. #..#.. .#..#. ..#..#', 0)
g('»', '#..#.. .#..#. ..#..# .#..#. #..#..', 0)
g('¡', '# . # # # # #', -2)
g('¿', '..#.. ..... ..#.. .#... #.... #...# .###.', -2)
g('€', '..### .#... ####. .#... ####. .#... ..###')
g('£', '..##. .#..# .#... ###.. .#... .#... #####')
g('♥', '.#.#. ##### ##### .###. ..#..', 0)
g('♪', '..### ..#.# ..#.. ..#.. ###.. ###..', 0)
g('Æ', '.#### #.#.. #.#.. ##### #.#.. #.#.. #.###')
g('æ', '.#.#. ..#.# .#### #.#.. .#.##')
g('Ø', '.###. #..## #.#.# #.#.# #.#.# ##..# .###.')
g('ø', '.###. #..## #.#.# ##..# .###.')
g('Œ', '.#### #.#.. #.#.. #.### #.#.. #.#.. .####')
g('œ', '.#.#. #.#.# #.### #.#.. .#.##')
g('Ł', '.#... .#... .#.#. .##.. ##... .#... .####')
g('ł', '.#. .#. .## ##. .#. .#. ..#')
g('ı', '# # # # #')

# accents: rows, and whether they hang below (cedilla, ogonek)
ACC = {
    '́': ('.# #.', False), '̀': ('#. .#', False), '̂': ('.#. #.#', False), '̈': ('#.#', False),
    '̃': ('.#.# #.#.', False), '̊': ('.#. #.# .#.', False), '̌': ('#.# .#.', False),
    '̇': ('#', False), '̆': ('#..# .##.', False), '̄': ('###', False), '̋': ('.#.# #.#.', False),
    '̧': ('.#. ##.', True), '̨': ('#. .#', True),
}


def compose():
    """Latin letters with accents (é, ü, ñ, å, č, ç, ...) from base letter + mark, so song titles stay in one font."""
    for cp in list(range(0xC0, 0x250)) + list(range(0x1E00, 0x1F00)):
        ch = chr(cp)
        if ch in G:
            continue
        d = unicodedata.normalize('NFD', ch)
        if len(d) != 2 or d[1] not in ACC:
            continue
        base = d[0]
        if base == 'i':
            base = 'ı'
        if base == 'j':
            continue
        if base not in G:
            continue
        rows, b = G[base]
        arows, below = ACC[d[1]][0].split(), ACC[d[1]][1]
        w, aw = len(rows[0]), len(arows[0])
        width = max(w, aw)
        off, aoff = (width - w) // 2, (width - aw) // 2
        if below:
            # sits under the last row; for a letter with a descender we skip it
            if b < 0:
                continue
            new = [('.' * off + r).ljust(width, '.') for r in rows] + [('.' * aoff + r).ljust(width, '.') for r in arows]
            G[ch] = (new, b - len(arows))
        else:
            top = b + len(rows) - 1
            new = [('.' * aoff + r).ljust(width, '.') for r in arows] + ['.' * width] + [('.' * off + r).ljust(width, '.') for r in rows]
            if top >= 6:  # capitals: no gap row, the mark sits right above the letter
                new.pop(len(arows))
            G[ch] = (new, b)


def pixels(rows, base):
    """set of (x, y) pixels, y up from the baseline"""
    out = set()
    n = len(rows)
    for i, r in enumerate(rows):
        y = base + (n - 1 - i)
        for x, c in enumerate(r):
            if c == '#':
                out.add((x, y))
    return out


def variant(px, kind):
    """returns (pixels in units of `unit`, unit, extra advance in units)"""
    if kind == 'regular':
        return px, PX, 0
    if kind == 'bold':
        return px | {(x + 1, y) for x, y in px}, PX, 1
    # '10': doubled grid, thickened right and up by one half pixel
    s = {(2 * x + dx, 2 * y + dy) for x, y in px for dx in (0, 1) for dy in (0, 1)}
    s = s | {(x + 1, y) for x, y in s}
    s = s | {(x, y + 1) for x, y in s}
    return s, PX // 2, 1


def glyph(pxset, unit):
    if not pxset:
        return TTGlyphPen(None).glyph()
    paths = []
    for x, y in pxset:
        p = pathops.Path()
        p.moveTo(x * unit, y * unit)
        p.lineTo(x * unit, (y + 1) * unit)
        p.lineTo((x + 1) * unit, (y + 1) * unit)
        p.lineTo((x + 1) * unit, y * unit)
        p.close()
        paths.append(p)
    res = pathops.Path()
    builder = pathops.OpBuilder(fix_winding=True)
    for p in paths:
        builder.add(p, pathops.PathOp.UNION)
    res = builder.resolve()
    pen = TTGlyphPen(None)
    res.draw(pen)
    return pen.glyph()


def build(kind, family, out):
    names = ['.notdef', 'space', 'nbsp']
    cmap = {32: 'space', 0xA0: 'nbsp'}
    glyphs, metrics = {}, {}
    glyphs['.notdef'] = glyph({(x, y) for x in range(5) for y in range(7) if x in (0, 4) or y in (0, 6)}, PX)
    metrics['.notdef'] = (6 * PX, 0)
    space = 4 * PX if kind != '10' else 5 * PX
    for n in ('space', 'nbsp'):
        glyphs[n] = TTGlyphPen(None).glyph()
        metrics[n] = (space, 0)
    for i, (ch, (rows, base)) in enumerate(sorted(G.items())):
        name = 'g%04x' % ord(ch)
        names.append(name)
        cmap[ord(ch)] = name
        pxs, unit, extra = variant(pixels(rows, base), kind)
        gl = glyph(pxs, unit)
        glyphs[name] = gl
        w = max((x for x, _ in pxs), default=-1) + 1
        adv = (w + extra + (1 if unit == PX else 2)) * unit
        gl.recalcBounds(None)
        metrics[name] = (adv, getattr(gl, 'xMin', 0))
    fb = FontBuilder(EM, isTTF=True)
    fb.setupGlyphOrder(names)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=900, descent=-300)
    style = {'regular': 'Regular', 'bold': 'Bold', '10': 'Regular'}[kind]
    fb.setupNameTable({'familyName': family, 'styleName': style, 'copyright': 'Streyn', 'uniqueFontIdentifier': family + ' ' + style})
    fb.setupOS2(sTypoAscender=900, sTypoDescender=-300, sTypoLineGap=0, usWinAscent=1000, usWinDescent=300,
                sxHeight=500, sCapHeight=700, usWeightClass=700 if kind == 'bold' else 400)
    fb.setupPost()
    fb.font.flavor = 'woff2'
    fb.save(out)
    return len(names)


if __name__ == '__main__':
    compose()
    here = os.path.dirname(os.path.abspath(__file__))
    vend = os.path.join(here, '..', '..', 'web', 'vendor')
    for kind, fam, fn in (('regular', 'Streyn Pixel', 'streyn-pixel.woff2'), ('bold', 'Streyn Pixel Bold', 'streyn-pixel-bold.woff2'), ('10', 'Streyn Pixel 10', 'streyn-pixel-10.woff2')):
        n = build(kind, fam, os.path.join(vend, fn))
        print(fn, n, 'glyphs', os.path.getsize(os.path.join(vend, fn)), 'bytes')
