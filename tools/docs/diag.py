"""Theme-aware flow diagrams as inline SVG, a wide and a tall layout of the same graph."""
import html

_uid = [0]


def _esc(s):
    return html.escape(s, quote=True)


def _text(x, y, title, sub, anchor='middle', big=False, tall=False):
    ts = 13 if tall else 14
    out = f'<text class="tx" x="{x}" y="{y}" text-anchor="{anchor}" style="font-size:{ts + (2 if big else 0)}px">{_esc(title)}</text>'
    if sub:
        for i, line in enumerate(sub.split('|')):
            out += f'<text class="sx" x="{x}" y="{y + 17 + i * 15}" text-anchor="{anchor}">{_esc(line)}</text>'
    return out


def _node(x, y, w, h, n, tall):
    cls = 'nd acc' if n.get('acc') else 'nd'
    out = f'<rect class="{cls}" x="{x}" y="{y}" width="{w}" height="{h}" rx="10"/>'
    lines = 1 + (len(n['sub'].split('|')) if n.get('sub') else 0)
    ty = y + h / 2 - (lines - 1) * 8 + 5
    if n.get('tag'):
        out += f'<text class="tg" x="{x + w / 2}" y="{y + 16}" text-anchor="middle">{_esc(n["tag"])}</text>'
        ty += 6
    out += _text(x + w / 2, ty, n['t'], n.get('sub'), big=n.get('acc') and lines == 1, tall=tall)
    return out


def flow(cols, labels=None, pairs=None, wide_w=720, tall_w=360):
    """cols: list of columns, each a list of nodes {t, sub, acc, tag}.
    labels: text on the link after each column. pairs: {gap: [(a, b, 'dash'|'acc'|'')]} for explicit links."""
    labels = labels or [''] * (len(cols) - 1)
    pairs = pairs or {}
    _uid[0] += 1
    mid = f'ar{_uid[0]}'
    defs = (f'<defs><marker id="{mid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            f'<path d="M0 0L10 5L0 10z" class="ah"/></marker></defs>')

    def links(gap, a_pts, b_pts, horiz, label):
        out = ''
        st = lambda s: 'ln' + (' acc' if 'acc' in s else '') + (' dash' if 'dash' in s else '')
        if gap in pairs:
            for a, b, s in pairs[gap]:
                (x1, y1), (x2, y2) = a_pts[a], b_pts[b]
                if horiz:
                    xm = (x1 + x2) / 2
                    d = f'M{x1} {y1}H{xm}V{y2}H{x2 - 2}'
                else:
                    ym = (y1 + y2) / 2
                    d = f'M{x1} {y1}V{ym}H{x2}V{y2 - 2}'
                out += f'<path class="{st(s)}" d="{d}" marker-end="url(#{mid})"/>'
        else:
            if horiz:
                xm = (a_pts[0][0] + b_pts[0][0]) / 2
                ys = [p[1] for p in a_pts + b_pts]
                for x, y in a_pts:
                    out += f'<path class="ln" d="M{x} {y}H{xm}"/>'
                if len(set(ys)) > 1:
                    out += f'<path class="ln" d="M{xm} {min(ys)}V{max(ys)}"/>'
                for x, y in b_pts:
                    out += f'<path class="ln" d="M{xm} {y}H{x - 2}" marker-end="url(#{mid})"/>'
            else:
                ym = (a_pts[0][1] + b_pts[0][1]) / 2
                xs = [p[0] for p in a_pts + b_pts]
                for x, y in a_pts:
                    out += f'<path class="ln" d="M{x} {y}V{ym}"/>'
                if len(set(xs)) > 1:
                    out += f'<path class="ln" d="M{min(xs)} {ym}H{max(xs)}"/>'
                for x, y in b_pts:
                    out += f'<path class="ln" d="M{x} {ym}V{y - 2}" marker-end="url(#{mid})"/>'
        if label:
            if horiz:
                xm = (a_pts[0][0] + b_pts[0][0]) / 2
                out += f'<text class="lb" x="{xm}" y="{min(p[1] for p in a_pts + b_pts) - 8}" text-anchor="middle">{_esc(label)}</text>'
            else:
                ym = (a_pts[0][1] + b_pts[0][1]) / 2
                out += f'<text class="lb" x="{tall_w / 2 + 8}" y="{ym - 5}">{_esc(label)}</text>'
        return out

    # wide: columns side by side
    n = len(cols)
    gap = 56 if n <= 3 else 40
    cw = (wide_w - 2 * 4 - gap * (n - 1)) / n
    nh, sp = 62, 14
    rows = max(len(c) for c in cols)
    H = rows * nh + (rows - 1) * sp + 28
    body = ''
    ins, outs = [], []
    for i, col in enumerate(cols):
        x = 4 + i * (cw + gap)
        if len(col) == 1:
            h = max(nh, H - 28) if col[0].get('acc') or rows > 1 else nh
            y = (H - h) / 2
            body += _node(x, y, cw, h, col[0], False)
            ins.append([(x, y + h / 2)])
            outs.append([(x + cw, y + h / 2)])
        else:
            tot = len(col) * nh + (len(col) - 1) * sp
            y0 = (H - tot) / 2
            ins.append([]); outs.append([])
            for j, nd in enumerate(col):
                y = y0 + j * (nh + sp)
                body += _node(x, y, cw, nh, nd, False)
                ins[-1].append((x, y + nh / 2)); outs[-1].append((x + cw, y + nh / 2))
    for i in range(n - 1):
        body += links(i, outs[i], ins[i + 1], True, labels[i])
    wide = f'<svg class="wide" viewBox="0 0 {wide_w} {H}" role="img">{defs}{body}</svg>'

    # tall: columns become rows
    body = ''
    ins, outs = [], []
    nh2, rg = 66, 44
    y = 4
    for i, col in enumerate(cols):
        k = len(col)
        w = (tall_w - 8 - (k - 1) * 10) / k
        h = nh2 + (14 if k == 1 and col[0].get('sub') and '|' in col[0].get('sub', '') else 0)
        ins.append([]); outs.append([])
        for j, nd in enumerate(col):
            x = 4 + j * (w + 10)
            body += _node(x, y, w, h, nd, True)
            ins[-1].append((x + w / 2, y)); outs[-1].append((x + w / 2, y + h))
        y += h + rg
    Ht = y - rg + 6
    for i in range(n - 1):
        body += links(i, outs[i], ins[i + 1], False, labels[i])
    tall = f'<svg class="tall" viewBox="0 0 {tall_w} {Ht}" role="img">{defs.replace(mid, mid + "t")}{body.replace(mid, mid + "t")}</svg>'
    return f'<figure class="fig">{wide}{tall}</figure>'


def N(t, sub='', acc=False, tag=''):
    return {'t': t, 'sub': sub, 'acc': acc, 'tag': tag}
