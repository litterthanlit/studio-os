"""Draw Studio Serif and write the variable font the app loads.

    pip install -r fonts/studio-serif/requirements.txt
    python fonts/studio-serif/build.py [output.woff2]
"""
import pathlib
import sys
import unicodedata

from fontTools.cu2qu import curves_to_quadratic
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib.tables._g_l_y_f import flagOverlapSimple
from fontTools.ttLib.tables.TupleVariation import TupleVariation

from draw import Pen
from glyphs import ACCENTS, ASC, CAP, GLYPHS, X, Style
from kerning import features

HERE = pathlib.Path(__file__).parent
OUT = HERE.parent.parent / "app" / "fonts" / "StudioSerif.woff2"
FAMILY = "Studio Serif"
VERSION = "1.000"
BELOW = {"\u0327", "\u0328", "\u0326"}
# Unicode calls these cedillas. Latvian and Romanian readers expect a comma.
COMMA_BELOW = set("ĢģĶķĻļŅņŖŗ")
OFF_CENTRE = {"Ą": 250, "ą": 176, "Ę": 170, "ę": 60, "Į": 0, "į": 20, "Ų": 30, "ų": 190}


def draw(char, t):
    pen = Pen(t)
    style = Style(pen)
    if char in GLYPHS:
        return pen, GLYPHS[char](pen, style)
    base, mark = unicodedata.normalize("NFD", char)
    if char in COMMA_BELOW:
        mark = "\u0326"
    under = {"i": "ı", "j": "ȷ"}.get(base, base) if mark not in BELOW else base
    width = GLYPHS[under](pen, style)
    points = [q for contour, _ in pen.contours for seg in contour for q in seg[1:]]
    if mark in BELOW:
        x = (min(q[0] for q in points) + max(q[0] for q in points)) / 2 + OFF_CENTRE.get(char, 0)
        y = 0
    else:
        top = max(q[1] for q in points)
        crown = [q[0] for q in points if q[1] > top - 60]
        x = (min(crown) + max(crown)) / 2
        y = 0 if top < X + 60 else top - X - 28
        if char == "ģ":
            x, y = width / 2, 0
    if char in "ďťľĽ":
        # Czech and Slovak set the caron beside tall letters as an apostrophe.
        right = max(q[0] for q in points)
        size = pen.v(38, 58)
        pen.poly((right + 14, 560), (right + 14 + size * 0.7, 560), (right + 14 + size * 1.9, ASC), (right + 14, ASC))
        return pen, width + (size * 1.2 if char != "Ľ" else 0)
    accent = Pen(t)
    ACCENTS[mark](accent, style)
    if char == "ģ":
        accent.contours = [([(s[0], *[(-q[0], 480 - q[1]) for q in s[1:]]) for s in c], h) for c, h in accent.contours]
    for contour, hole in accent.contours:
        pen.add([(s[0], *[(q[0] + x, q[1] + y) for q in s[1:]]) for s in contour], hole)
    return pen, width


def area(contour):
    points, total, last = [], 0, None
    for seg in contour:
        points += seg[1:]
    for a, b in zip(points, points[1:] + points[:1]):
        total += a[0] * b[1] - b[0] * a[1]
    return total


def reverse(contour):
    out = [("M", contour[-1][-1])]
    for i in range(len(contour) - 1, 0, -1):
        seg, before = contour[i], contour[i - 1][-1]
        out.append(("L", before) if seg[0] == "L" else ("C", seg[2], seg[1], before))
    return out


def outline(char):
    """The regular and bold outlines as quadratic curves with matching points."""
    drawn = [draw(char, t) for t in (0, 1)]
    pens = [TTGlyphPen(None, outputImpliedClosingLine=True) for _ in drawn]
    for (light, hole), (bold, _) in zip(drawn[0][0].contours, drawn[1][0].contours, strict=True):
        assert [s[0] for s in light] == [s[0] for s in bold], char
        assert (area(light) > 0) == (area(bold) > 0), f"{char} turns inside out as it gets bolder"
        if (area(light) > 0) != hole:
            light, bold = reverse(light), reverse(bold)
        here = [light[0][1], bold[0][1]]
        for pen, at in zip(pens, here):
            pen.moveTo(at)
        for a, b in zip(light[1:], bold[1:]):
            if a[0] == "L":
                for pen, seg in zip(pens, (a, b)):
                    pen.lineTo(seg[1])
            else:
                curves = curves_to_quadratic([[at, *seg[1:]] for at, seg in zip(here, (a, b))], [0.6, 0.6])
                for pen, curve in zip(pens, curves):
                    pen.qCurveTo(*curve[1:])
            here = [a[-1], b[-1]]
        for pen in pens:
            pen.closePath()
    glyphs = [pen.glyph(dropImpliedOnCurves=False, round=round) for pen in pens]
    return glyphs, [round(width) for _, width in drawn]


def characters():
    chars = set(GLYPHS) | {" ", "\u00a0"}
    for code in (*range(0xC0, 0x180), *range(0x218, 0x21C)):
        parts = unicodedata.normalize("NFD", chr(code))
        if len(parts) == 2 and parts[0] in GLYPHS and parts[1] in ACCENTS:
            chars.add(chr(code))
    return sorted(chars)


def notdef():
    pen = TTGlyphPen(None)
    for box in ((60, 0, 440, CAP), (110, 50, 390, CAP - 50)):
        x0, y0, x1, y1 = box
        points = [(x0, y0), (x0, y1), (x1, y1), (x1, y0)]
        pen.moveTo(points[0])
        for q in points[1:] if box[0] == 60 else points[:0:-1]:
            pen.lineTo(q)
        pen.closePath()
    return pen.glyph()


def build(out):
    chars = characters()
    names = {c: f"uni{ord(c):04X}" for c in chars}
    empty = TTGlyphPen(None).glyph()
    glyf, widths, deltas = {".notdef": notdef()}, {".notdef": 500}, {}
    for char in chars:
        name = names[char]
        if char in " \u00a0":
            glyf[name], widths[name] = empty, 236
            continue
        (light, bold), (w0, w1) = outline(char)
        light.flags[0] |= flagOverlapSimple
        glyf[name], widths[name] = light, w0
        moves = [(b[0] - a[0], b[1] - a[1]) for a, b in zip(light.coordinates, bold.coordinates, strict=True)]
        deltas[name] = [TupleVariation({"wght": (0, 1, 1)}, moves + [(0, 0), (w1 - w0, 0), (0, 0), (0, 0)])]

    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder([".notdef", *names.values()])
    fb.setupCharacterMap({ord(c): n for c, n in names.items()})
    fb.setupGlyf(glyf)
    fb.setupHorizontalMetrics({n: (w, getattr(glyf[n], "xMin", 0)) for n, w in widths.items()})
    fb.setupHorizontalHeader(ascent=1000, descent=-280)
    fb.setupOS2(version=4, sTypoAscender=1000, sTypoDescender=-280, sTypoLineGap=0, usWinAscent=1040, usWinDescent=330,
                sxHeight=X, sCapHeight=CAP, usWeightClass=400, fsSelection=0x40 | 0x80, achVendID="STOS")
    fb.setupNameTable({
        "familyName": FAMILY, "styleName": "Regular", "uniqueFontIdentifier": f"{VERSION};{FAMILY}",
        "fullName": FAMILY, "psName": "StudioSerif-Regular", "version": f"Version {VERSION}",
        "description": "The Studio OS serif. Original drawings, inspired by the proportions of Noto Serif.",
    })
    fb.setupPost(underlinePosition=-110, underlineThickness=48)
    fb.setupFvar([("wght", 400, 400, 700, "Weight")],
                 [{"location": {"wght": w}, "stylename": n} for n, w in (("Regular", 400), ("Medium", 500), ("SemiBold", 600), ("Bold", 700))])
    fb.setupGvar(deltas)
    fb.setupStat([{"tag": "wght", "name": "Weight", "values": [
        {"value": 400, "name": "Regular", "flags": 2}, {"value": 500, "name": "Medium"},
        {"value": 600, "name": "SemiBold"}, {"value": 700, "name": "Bold"}]}])
    addOpenTypeFeaturesFromString(fb.font, features(names))
    # A fixed date keeps rebuilds identical, so a changed file means a changed drawing.
    fb.font.recalcTimestamp = False
    fb.updateHead(created=3_800_000_000, modified=3_800_000_000, fontRevision=float(VERSION))
    fb.font.flavor = "woff2" if out.suffix == ".woff2" else None
    out.parent.mkdir(parents=True, exist_ok=True)
    fb.save(out)
    print(f"{out}: {len(chars)} characters, {out.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    build(pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else OUT)
