"""The drawings. Each function draws one character and returns its advance width."""
X, CAP, ASC, DESC, OVER = 530, 700, 756, -232, 12
GLYPHS = {}


def glyph(char):
    def keep(fn):
        GLYPHS[char] = fn
        return fn
    return keep


class Style:
    """Measurements shared by every glyph at one weight."""

    def __init__(self, pen):
        v = pen.v
        self.s, self.S = v(87, 142), v(97, 158)    # upright stems, lowercase and capital
        self.h, self.H = v(42, 54), v(44, 58)      # thin strokes
        self.t = v(46, 66)                         # the crown of a curve
        self.l, self.L = v(44, 38), v(52, 44)      # how far serifs reach
        self.tip, self.rise = v(27, 42), v(66, 88)
        self.b = v(30, 23)                         # side bearing beside a serif
        self.r = v(42, 32)                         # side bearing beside a curve


def foot(p, st, x, y=0, left=None, right=None, w=None, up=1):
    l = st.l
    p.serif(x, x + (w or st.s), y, up, l if left is None else left, l if right is None else right, st.tip, st.rise)


def lower_stem(p, st, x, top, y=0, left=None, right=None):
    """A lowercase stem with a slanted head and a foot."""
    p.rect(x, y, x + st.s, top - 30)
    p.flag(x, x + st.s, top, st.l + 8, st.tip, 30)
    foot(p, st, x, y, left, right)


def cap_stem(p, st, x, y0=0, y1=CAP, head=True, base=True, left=None, right=None, head_right=None):
    p.rect(x, y0, x + st.S, y1)
    l = st.L if left is None else left
    r = st.L if right is None else right
    if base:
        p.serif(x, x + st.S, y0, 1, l, r, st.tip, st.rise)
    if head:
        p.serif(x, x + st.S, y1, -1, l, r if head_right is None else head_right, st.tip, st.rise)


def arch(p, st, x, x2):
    """The shoulder of n, springing from the stem at x and landing on the stem at x2."""
    s = st.s
    p.stroke(
        (x + s * 0.72, X - 140, 74, st.h),
        (x + s + (x2 - x - s) * 0.60, X + OVER - st.t / 2, 0, st.t),
        (x2 + s / 2, X - 168, -90, s),
        (x2 + s / 2, 10, -90, s),
    )


# ── Lowercase ───────────────────────────────────────────────────────────────

@glyph("a")
def a(p, st, tail=True):
    v, s = p.v, st.s
    x = st.r
    r = x + v(356, 408)
    stem = [
        (x + v(56, 74), X - v(122, 128), 72, v(64, 104), 180),
        (x + v(184, 212), X + OVER - st.t / 2, 0, st.t),
        (r - s / 2, X - 172, -90, s),
    ]
    if tail:
        stem += [(r - s / 2, 104, -90, s), (r + v(52, 48), st.h / 2 + 2, 0, st.h)]
    else:
        stem.append((r - s * 0.28, 118, -88, s * 0.5))
    p.stroke(*stem)
    p.stroke(
        (r - s * 0.5, X * 0.585, 184, st.h),
        (x + s / 2 - 4, 142, -90, s),
        (x + v(142, 176), st.t / 2 - OVER, 0, st.t),
        (r - s * 0.5, 112, 58, st.h),
    )
    return r + v(66, 58)


@glyph("b")
def b(p, st):
    v, s = p.v, st.s
    x, r = st.b + st.l, st.b + st.l + v(456, 510)
    p.poly((x, ASC - 60), (x, 0), (x + s * 0.44, 0), (x + s, 74), (x + s, ASC - 60))
    p.flag(x, x + s, ASC, st.l + 8, st.tip, 30)
    bowl_right(p, st, x, r)
    return r + st.r


def bowl_right(p, st, x, r):
    s, mid = st.s, x + st.s + (r - x - st.s) * 0.37
    p.stroke(
        (x + s * 0.72, X - 122, 66, st.h),
        (mid, X + OVER - st.t / 2, 0, st.t),
        (r - s * 0.53, X / 2, -90, s * 1.06),
        (mid - 10, st.h / 2 - OVER, 180, st.h),
        (x + s * 0.72, 84, 118, st.h),
    )


def bowl_left(p, st, x, r):
    s, mid = st.s, r - st.s - (r - x - st.s) * 0.37
    p.stroke(
        (r - s * 0.72, X - 84, 118, st.h),
        (mid + 10, X + OVER - st.h / 2, 180, st.h),
        (x + s * 0.53, X / 2, -90, s * 1.06),
        (mid, st.t / 2 - OVER, 0, st.t),
        (r - s * 0.72, 122, 66, st.h),
    )


@glyph("c")
def c(p, st):
    v, s, x = p.v, st.s, st.r
    r = x + v(384, 420)
    p.stroke(
        (r - v(46, 62), X - v(132, 138), 108, v(66, 108), 0),
        (x + v(224, 246), X + OVER - st.t / 2, 180, st.t),
        (x + s * 0.53, X / 2, -90, s * 1.06),
        (x + v(236, 262), v(54, 74) / 2 - OVER, 0, v(54, 74)),
        (r + 2, 108, 46, st.h * 0.9),
    )
    return r + v(34, 26)


@glyph("d")
def d(p, st):
    v, s, x = p.v, st.s, st.r
    r = x + v(456, 510)
    p.rect(r - s, 0, r, ASC - 60)
    p.flag(r - s, r, ASC, st.l + 8, st.tip, 30)
    p.serif(r - s, r, 0, 1, 0, st.l + 8, st.tip, st.rise)
    bowl_left(p, st, x, r)
    return r + st.l + 8 + st.b


@glyph("e")
def e(p, st):
    v, s, x = p.v, st.s, st.r
    r = x + v(414, 458)
    y = X * 0.535
    p.rect(x + s * 0.7, y - st.h, r - s * 0.3, y)
    p.stroke(
        (r - s * 0.46, y - st.h, 90, s * 0.92),
        (r - s * 0.46, y + 20, 90, s * 0.92),
        (x + v(214, 236), X + OVER - st.h / 2 - 2, 180, st.h + 4),
        (x + s * 0.53, X / 2 - 6, -90, s * 1.06),
        (x + v(238, 262), v(54, 74) / 2 - OVER, 0, v(54, 74)),
        (r - 4, 110, 46, st.h * 0.9),
    )
    return r + v(38, 30)


@glyph("f")
def f(p, st):
    v, s, x = p.v, st.s, st.b + st.l
    p.rect(x - st.l - 6, X - st.h, x + s + v(120, 112), X)
    p.stroke(
        (x + s / 2, 10, 90, s),
        (x + s / 2, ASC - 166, 90, s),
        (x + s + v(92, 96), ASC + OVER - st.t / 2, 0, st.t),
        (x + s + v(166, 172), ASC - v(96, 110), -76, v(60, 96), 0),
    )
    foot(p, st, x, right=st.l + 14)
    return x + s + v(150, 146)


@glyph("g")
def g(p, st):
    v, s, x = p.v, st.s, st.r - 6
    r = x + v(420, 470)
    cx = x + v(196, 222)
    p.ring(cx, X - 164, v(180, 210), 164 + OVER, s * 0.96, st.h)
    p.stroke(
        (cx + v(112, 122), X - 58, 36, st.h),
        (cx + v(196, 222), X - 6, 8, v(50, 72)),
        (r + v(22, 24), X - 10, -8, v(66, 92), 90),
    )
    p.stroke(
        (cx - v(78, 92), X - 304, 212, st.h),
        (x + v(52, 58), 116, -90, v(52, 74)),
        (cx - v(20, 24), v(62, 70), 0, v(78, 100)),
        (r - v(34, 44), -78, -90, v(64, 98)),
        (cx + v(6, 10), DESC - OVER + st.h / 2, 180, st.h),
        (x + v(28, 36), -112, 90, v(56, 78)),
        (cx - v(56, 52), v(56, 60), 36, st.h),
    )
    return r + v(26, 20)


@glyph("h")
def h(p, st):
    x = st.b + st.l
    x2 = x + p.v(306, 340)
    lower_stem(p, st, x, ASC)
    arch(p, st, x, x2)
    foot(p, st, x2)
    return x2 + st.s + st.l + st.b


@glyph("ı")
def dotless_i(p, st):
    x = st.b + st.l + 4
    lower_stem(p, st, x, X)
    return x + st.s + st.l + st.b


def dot(p, st, cx, cy):
    size = p.v(54, 80)
    p.ellipse(cx, cy, size, size, k=0.72)


@glyph("i")
def i(p, st):
    dot(p, st, st.b + st.l + 4 + st.s / 2 - 4, X + p.v(160, 170))
    return dotless_i(p, st)


@glyph("ȷ")
def dotless_j(p, st):
    v, s = p.v, st.s
    x = v(96, 92)
    p.stroke(
        (x + s / 2, X - 40, -90, s),
        (x + s / 2, -70, -90, s),
        (x - v(74, 62), DESC - OVER + st.h / 2 + 4, 180, st.h),
        (x - v(142, 140), DESC + v(80, 90), 104, v(62, 98), 0),
    )
    p.flag(x, x + s, X, st.l + 8, st.tip, 30)
    return x + s + v(58, 44)


@glyph("j")
def j(p, st):
    dot(p, st, p.v(96, 92) + st.s / 2 - 4, X + p.v(160, 170))
    return dotless_j(p, st)


@glyph("k")
def k(p, st):
    v, s, x = p.v, st.s, st.b + st.l
    lower_stem(p, st, x, ASC)
    n = x + s
    thin, leg, e = v(52, 70), v(106, 176), n + v(212, 206)
    p.branch((n - thin - 4, v(166, 150)), (n + v(192, 190), X), thin, e, leg, 0.60, st.l - 6, st.l - 6, st.tip)
    return e + leg + st.l - 6 + v(16, 8)


@glyph("l")
def l(p, st):
    x = st.b + st.l + 4
    lower_stem(p, st, x, ASC)
    return x + st.s + st.l + st.b


@glyph("m")
def m(p, st):
    x = st.b + st.l
    gap = p.v(292, 324)
    lower_stem(p, st, x, X, right=st.l - 6)
    for n in (1, 2):
        arch(p, st, x + gap * (n - 1), x + gap * n)
    foot(p, st, x + gap, left=st.l - 6, right=st.l - 6)
    foot(p, st, x + gap * 2, left=st.l - 6)
    return x + gap * 2 + st.s + st.l + st.b


@glyph("n")
def n(p, st):
    x = st.b + st.l
    x2 = x + p.v(306, 340)
    lower_stem(p, st, x, X)
    arch(p, st, x, x2)
    foot(p, st, x2)
    return x2 + st.s + st.l + st.b


@glyph("o")
def o(p, st):
    rx = p.v(230, 258)
    p.ring(st.r + rx, X / 2, rx, X / 2 + OVER, st.s * 1.06, st.h)
    return (st.r + rx) * 2


@glyph("p")
def p_(p, st):
    x, r = st.b + st.l, st.b + st.l + p.v(456, 510)
    lower_stem(p, st, x, X, DESC, right=st.l + 10)
    bowl_right(p, st, x, r)
    return r + st.r


@glyph("q")
def q(p, st):
    x = st.r
    r = x + p.v(456, 510)
    p.poly((r - st.s, DESC), (r, DESC), (r, X + 8), (r - st.s * 0.3, X + 8), (r - st.s, X - 70))
    foot(p, st, r - st.s, DESC, left=st.l + 10)
    bowl_left(p, st, x, r)
    return r + st.l + st.b


@glyph("r")
def r(p, st):
    v, s, x = p.v, st.s, st.b + st.l
    lower_stem(p, st, x, X, right=st.l + 14)
    p.stroke(
        (x + s * 0.72, X - 164, 78, st.h),
        (x + s + v(116, 124), X + OVER - v(58, 88) / 2, 0, v(58, 88)),
        (x + s + v(176, 184), X - v(100, 122), -82, v(62, 100), 0),
    )
    return x + s + v(206, 226)


@glyph("s")
def s(p, st):
    v, x = p.v, st.r + 2
    r = x + v(346, 392)
    spine = v(88, 142)
    p.stroke(
        (r - v(34, 42), X - v(136, 142), 98, v(38, 56), 0),
        (x + v(176, 200), X + OVER - st.h / 2 - 2, 180, st.h + 4),
        (x + v(46, 66), X - v(130, 134), -90, v(76, 116)),
        (x + v(174, 196), X / 2 + 2, -24, spine * 0.98),
        (r - v(44, 64), v(136, 142), -90, v(80, 122)),
        (x + v(166, 188), st.h / 2 - OVER + 2, 180, st.h + 4),
        (x + v(16, 24), v(142, 150), 98, v(38, 56), 0),
    )
    return r + st.r - 2


@glyph("t")
def t(p, st):
    v, s, x = p.v, st.s, v_(p, 76, 66)
    p.poly((x, X - st.h), (x, 200), (x + s, 200), (x + s, X + v(132, 136)), (x + s - v(30, 44), X + v(132, 136)),
           (x + s - v(44, 58), X + 60, x + v(6, 10), X + 6, x - v(56, 52), X - 4), (x - v(56, 52), X - st.h))
    p.rect(x, X - st.h, x + s + v(134, 126), X)
    p.stroke(
        (x + s / 2, 210, -90, s),
        (x + s / 2, 130, -90, s),
        (x + s + v(62, 58), v(50, 70) / 2 - OVER, 0, v(50, 70)),
        (x + s + v(152, 150), 78, 50, st.h * 0.9),
    )
    return x + s + v(174, 164)


def v_(p, a, b):
    return p.v(a, b)


@glyph("u")
def u(p, st):
    v, s, x = p.v, st.s, st.b + st.l + 4
    x2 = x + v(302, 336)
    p.stroke(
        (x + s / 2, X - 60, -90, s),
        (x + s / 2, 168, -90, s),
        (x + s + (x2 - x - s) * 0.40, st.t / 2 - OVER, 0, st.t),
        (x2 + s * 0.28, 140, 74, st.h),
    )
    p.flag(x, x + s, X, st.l + 8, st.tip, 30)
    p.rect(x2, 0, x2 + s, X - 60)
    p.flag(x2, x2 + s, X, st.l + 8, st.tip, 30)
    p.serif(x2, x2 + s, 0, 1, 0, st.l + 8, st.tip, st.rise)
    return x2 + s + st.l + 8 + st.b


def vee(p, x, top, base, thick, thin, half, l, tip, over=OVER):
    """A V with its point at base. half is the distance from arm to point."""
    slope = half / (top - base + over)
    mid = x + half
    far = mid + thick - thin + half - thick * 0.56 + thin
    p.diag(mid, base - over, x, top, thick)
    p.diag(mid + thick - thin, base - over, far, top, thin)
    p.serif(x, x + thick, top, -1, l, l - 6, tip, tip + 16, slope=-slope)
    p.serif(far, far + thin, top, -1, l, l, tip, tip + 14, slope=(far - mid - thick + thin) / (top - base + over))
    return far + thin


@glyph("v")
def v(p, st):
    x = p.v(50, 42)
    end = vee(p, x, X, 0, p.v(94, 158), p.v(44, 62), p.v(186, 194), st.l - 4, st.tip)
    return end + p.v(50, 42)


@glyph("w")
def w(p, st):
    x = p.v(50, 42)
    thick, thin, half = p.v(92, 146), p.v(44, 60), p.v(172, 178)
    first = vee(p, x, X, 0, thick, thin, half, st.l - 4, st.tip)
    end = vee(p, first - thin - 6, X, 0, thick, thin, half, st.l - 4, st.tip)
    return end + p.v(50, 42)


@glyph("x")
def x_(p, st):
    x = p.v(52, 44)
    thick, thin, run = p.v(100, 164), p.v(48, 66), p.v(262, 270)
    slope = run / X
    p.diag(x + run, 0, x, X, thick)
    nudge = p.v(24, 46)
    p.diag(x + nudge - 10, 0, x + run + nudge + 8, X, thin)
    p.serif(x, x + thick, X, -1, st.l - 6, st.l - 12, st.tip, st.tip + 16, slope=-slope)
    p.serif(x + run, x + run + thick, 0, 1, st.l - 12, st.l - 6, st.tip, st.tip + 16, slope=-slope)
    a = x + run + nudge + 8
    p.serif(a, a + thin, X, -1, st.l - 4, st.l - 4, st.tip, st.tip + 14, slope=slope)
    a = x + nudge - 10
    p.serif(a, a + thin, 0, 1, st.l - 4, st.l - 4, st.tip, st.tip + 14, slope=slope)
    return x + run + thick + st.l - 6 + p.v(10, 6)


@glyph("y")
def y(p, st):
    v = p.v
    x, thick, thin, half = v(50, 42), v(94, 158), v(44, 62), v(186, 194)
    end = vee(p, x, X, 0, thick, thin, half, st.l - 4, st.tip)
    mid = x + half + thick - thin
    p.stroke(
        (mid + thin / 2 + 10, 20, -108, thin * 0.95),
        (mid + thin / 2 - 23, -84, -108, thin * 0.95),
        (mid - v(126, 124), DESC - OVER + v(46, 62) / 2, 180, v(46, 62)),
        (mid - v(208, 218), DESC + v(80, 90), 100, v(66, 100), 0),
    )
    return end + v(50, 42)


@glyph("z")
def z(p, st):
    v, x = p.v, v_(p, 42, 34)
    r = x + v(382, 420)
    p.diag(x, st.h - 2, r - v(116, 178), X - st.h + 2, v(110, 172))
    p.rect(x, 0, r, st.h)
    p.rect(x + 14, X - st.h, r - 6, X)
    p.beak(r, 0, 1, v(146, 156), st.h, v(32, 46))
    left_beak(p, x + 14, X, -1, v(138, 148), st.h, v(32, 46))
    return r + v(42, 34)


def left_beak(p, x, y, up, reach, bar, width):
    lean = 10
    p.poly(
        (x, y), (x - lean, y + up * reach), (x - lean + width, y + up * reach),
        (x + width * 1.1, y + up * (bar + (reach - bar) * 0.35), x + width * 1.9, y + up * bar, x + width * 3.4, y + up * bar),
        (x + width * 3.4, y),
    )


# ── Capitals ────────────────────────────────────────────────────────────────

@glyph("A")
def A(p, st):
    v = p.v
    x, thick, thin, half = v(58, 48), v(106, 176), v(46, 64), v(246, 256)
    peak = x + half
    top = CAP + OVER
    p.diag(x, 0, peak - v(18, 26), top, thin)
    p.diag(peak + half - v(8, 10), 0, peak - v(18, 26), top, thick)
    slope = half / top
    p.rect(x + v(92, 96), v(214, 206), peak + v(180, 210), v(214, 206) + st.H)
    p.serif(x, x + thin, 0, 1, st.L - 4, st.L, st.tip, st.tip + 16, slope=slope)
    e = peak + half - v(8, 10)
    p.serif(e, e + thick, 0, 1, st.L - 2, st.L - 6, st.tip, st.tip + 18, slope=-slope)
    return e + thick + st.L - 6 + v(6, 4)


def cap_bowl(p, st, x, r, y0, y1, side=None, top=None, base=None):
    """The right-hand bowl shared by B, D, P and R."""
    side = side or st.S * 1.04
    top, base = top or st.H, base or st.H
    flat = x + st.S + (r - x - st.S) * 0.28
    p.stroke(
        (x + st.S - 10, y1 - top / 2, 0, top),
        (flat, y1 - top / 2, 0, top),
        (r - side / 2, (y0 + y1) / 2, -90, side),
        (flat, y0 + base / 2, 180, base),
        (x + st.S - 10, y0 + base / 2, 180, base),
    )


@glyph("B")
def B(p, st):
    x = st.b + st.L
    cap_stem(p, st, x, right=10)
    mid = 366
    cap_bowl(p, st, x, x + p.v(416, 468), mid - st.H / 2, CAP, side=st.S * 0.96)
    cap_bowl(p, st, x, x + p.v(462, 516), 0, mid + st.H / 2)
    return x + p.v(462, 516) + p.v(44, 34)


@glyph("C")
def C(p, st):
    v, x = p.v, st.r + 4
    r = x + v(546, 594)
    top = v(50, 70)
    p.stroke(
        (r - v(36, 44), CAP - v(178, 184), 101, v(42, 60), 0),
        (x + v(326, 352), CAP + OVER - top / 2, 180, top),
        (x + st.S * 0.54, CAP / 2, -90, st.S * 1.08),
        (x + v(330, 358), top / 2 - OVER, 0, top),
        (r - v(8, 14), v(164, 170), 72, v(40, 56), 0),
    )
    barb(p, st, r - v(15, 14), CAP + 4)
    return r + v(40, 32)


def barb(p, st, x, top):
    """The upright spur at the top of C, G and S."""
    v = p.v
    p.poly((x, top), (x, top - v(182, 190)), (x - v(42, 60), top - v(182, 190)), (x - v(62, 86), top - v(98, 104)),
           (x - v(56, 70), top - v(64, 70), x - v(44, 52), top - v(40, 44), x - v(30, 40), top))


@glyph("D")
def D(p, st):
    x = st.b + st.L
    r = x + p.v(592, 650)
    cap_stem(p, st, x, right=10)
    cap_bowl(p, st, x, r, 0, CAP, side=st.S * 1.08)
    return r + st.r + 2


def cap_arms(p, st, x, base):
    v = p.v
    r = x + v(446, 494)
    cap_stem(p, st, x, right=10 if base else st.L, head_right=0)
    p.rect(x + st.S - 10, CAP - st.H, r - 20, CAP)
    p.beak(r - 8, CAP, -1, v(158, 168), st.H, v(34, 48))
    y, m = 366, x + v(330, 366)
    p.rect(x + st.S - 10, y - st.H / 2, m, y + st.H / 2)
    p.poly((m + 4, y - v(84, 94)), (m + 4, y + v(84, 94)), (m - v(26, 36), y + v(84, 94)),
           (m - v(34, 46), y + v(44, 50), m - v(54, 70), y + st.H / 2, m - v(100, 120), y + st.H / 2),
           (m - v(100, 120), y - st.H / 2),
           (m - v(54, 70), y - st.H / 2, m - v(34, 46), y - v(44, 50), m - v(26, 36), y - v(84, 94)))
    if base:
        p.rect(x + st.S - 10, 0, r, st.H)
        p.beak(r + 14, 0, 1, v(172, 182), st.H, v(34, 48))
    return r


@glyph("E")
def E(p, st):
    return cap_arms(p, st, st.b + st.L, True) + p.v(46, 38)


@glyph("F")
def F(p, st):
    return cap_arms(p, st, st.b + st.L, False) + p.v(26, 20)


@glyph("G")
def G(p, st):
    v, x = p.v, st.r + 4
    r = x + v(596, 654)
    top = v(50, 70)
    q = r - v(48, 40) - st.S
    p.stroke(
        (r - v(78, 96), CAP - v(178, 184), 101, v(42, 60), 0),
        (x + v(332, 358), CAP + OVER - top / 2, 180, top),
        (x + st.S * 0.54, CAP / 2, -90, st.S * 1.08),
        (x + v(330, 352), v(46, 64) / 2 - OVER, 0, v(46, 64)),
        (q + st.S * 0.6, 84, 34, v(46, 64)),
    )
    barb(p, st, r - v(57, 66), CAP + 4)
    p.rect(q, 40, q + st.S, 312)
    p.serif(q, q + st.S, 324, -1, st.L + 16, st.L - 4, st.tip, st.rise)
    return r + v(26, 20)


@glyph("H")
def H(p, st):
    x = st.b + st.L
    x2 = x + p.v(452, 488)
    cap_stem(p, st, x)
    cap_stem(p, st, x2)
    p.rect(x + st.S - 10, 366 - st.H / 2, x2 + 10, 366 + st.H / 2)
    return x2 + st.S + st.L + st.b


@glyph("I")
def I(p, st):
    x = st.b + st.L + 4
    cap_stem(p, st, x)
    return x + st.S + x


@glyph("J")
def J(p, st):
    v, x = p.v, v_(p, 206, 212)
    S = st.S
    p.stroke(
        (x + S / 2, CAP - 10, -90, S),
        (x + S / 2, 170, -90, S),
        (x - v(74, 66), st.H / 2 - OVER, 180, st.H + 4),
        (x - v(150, 152), v(100, 112), 100, v(66, 104), 0),
    )
    p.serif(x, x + S, CAP, -1, st.L + 12, st.L, st.tip, st.rise)
    return x + S + st.L + st.b


@glyph("K")
def K(p, st):
    v, S, x = p.v, st.S, st.b + st.L
    cap_stem(p, st, x)
    n = x + S
    thin, leg, e = v(54, 72), v(120, 198), n + v(284, 278)
    p.branch((n - thin - 4, v(226, 206)), (n + v(280, 282), CAP), thin, e, leg, 0.60, st.L - 8, st.L - 8, st.tip)
    return e + leg + st.L - 4 + v(12, 6)


@glyph("L")
def L(p, st):
    v, x = p.v, st.b + st.L
    r = x + v(438, 484)
    cap_stem(p, st, x)
    p.rect(x + st.S - 10, 0, r, st.H)
    p.beak(r + 8, 0, 1, v(178, 188), st.H, v(34, 48))
    return r + v(36, 28)


@glyph("M")
def M(p, st):
    v, S = p.v, st.S
    x, thin = st.b + st.L, v(48, 66)
    r = x + thin + v(622, 690)
    mid = (x + r - S + thin) / 2
    p.rect(x, 0, x + thin, CAP - 10)
    p.serif(x, x + thin, 0, 1, st.L, st.L, st.tip, st.rise)
    p.rect(r - S, 0, r, CAP)
    p.serif(r - S, r, 0, 1, st.L, st.L, st.tip, st.rise)
    p.serif(r - S, r, CAP, -1, 0, st.L, st.tip, st.rise)
    thick = v(112, 182)
    p.diag(mid - thick * 0.42, 0, x, CAP, thick)
    p.poly((x - st.L, CAP), (x - st.L, CAP - st.tip), (x - st.L * 0.42, CAP - st.tip - 3, x, CAP - st.rise * 0.55, x, CAP - st.rise), (x + 60, CAP - st.rise), (x + 60, CAP))
    p.diag(mid - thick * 0.42 + thick - v(48, 66), 0, r - v(54, 74), CAP, v(48, 66))
    return r + st.L + st.b


@glyph("N")
def N(p, st):
    v, S = p.v, st.S
    x, thin = st.b + st.L, v(48, 66)
    r = x + v(556, 604)
    thick = v(112, 184)
    p.rect(x, 0, x + thin, CAP - 10)
    p.serif(x, x + thin, 0, 1, st.L, st.L, st.tip, st.rise)
    p.rect(r - thin, 0, r, CAP)
    p.serif(r - thin, r, CAP, -1, st.L, st.L, st.tip, st.rise)
    p.diag(r - thick, 0, x, CAP, thick)
    p.poly((x - st.L, CAP), (x - st.L, CAP - st.tip), (x - st.L * 0.42, CAP - st.tip - 3, x, CAP - st.rise * 0.55, x, CAP - st.rise), (x + 60, CAP - st.rise), (x + 60, CAP))
    return r + st.L + st.b


@glyph("O")
def O(p, st):
    rx, x = p.v(324, 352), st.r + 4
    p.ring(x + rx, CAP / 2, rx, CAP / 2 + OVER, st.S * 1.08, st.H)
    return (x + rx) * 2


@glyph("P")
def P(p, st):
    x = st.b + st.L
    r = x + p.v(452, 506)
    cap_stem(p, st, x, right=st.L + 8, head_right=0)
    cap_bowl(p, st, x, r, 298, CAP)
    p.rect(x + st.S - 10, CAP - st.H, x + st.S + 60, CAP)
    return r + p.v(34, 26)


@glyph("Q")
def Q(p, st):
    v, x = p.v, st.r + 4
    rx = v(324, 352)
    p.stroke(
        (x + rx - v(34, 40), 22, -52, v(52, 74), 0),
        (x + rx + v(96, 104), -122, -26, v(84, 122)),
        (x + rx * 2 + v(26, 20), -v(140, 142), 12, st.H * 0.9),
    )
    return O(p, st)


@glyph("R")
def R(p, st):
    v, x = p.v, st.b + st.L
    r = x + v(440, 494)
    cap_stem(p, st, x, head_right=0)
    cap_bowl(p, st, x, r, 328, CAP, side=st.S * 1.0)
    leg = v(116, 194)
    e = x + v(396, 406)
    p.diag(e, 0, e - (328 + st.H - 6) * 0.5, 328 + st.H - 6, leg)
    p.serif(e, e + leg, 0, 1, st.L - 10, st.L - 4, st.tip, st.tip + 18, slope=-0.5)
    return e + leg + st.L + v(12, 6)


@glyph("S")
def S(p, st):
    v, x = p.v, st.r + 10
    r = x + v(424, 474)
    p.stroke(
        (r - v(44, 54), CAP - v(176, 182), 97, v(40, 58), 0),
        (x + v(212, 240), CAP + OVER - v(46, 64) / 2, 180, v(46, 64)),
        (x + v(52, 78), CAP - v(170, 174), -90, v(86, 136)),
        (x + v(212, 238), CAP / 2 + 4, -25, v(98, 162)),
        (r - v(50, 74), v(178, 184), -90, v(92, 144)),
        (x + v(204, 228), v(46, 64) / 2 - OVER, 180, v(46, 64)),
        (x + v(16, 26), v(184, 192), 97, v(40, 58), 0),
    )
    barb(p, st, r - v(23, 24), CAP + 4)
    return r + st.r + 2


@glyph("T")
def T(p, st):
    v, x = p.v, v_(p, 40, 32)
    r = x + v(566, 618)
    c = (x + r - st.S) / 2
    cap_stem(p, st, c, head=False, left=st.L + 14, right=st.L + 14)
    p.rect(x + 10, CAP - st.H, r - 10, CAP)
    p.beak(r - 10, CAP, -1, v(166, 176), st.H, v(34, 48))
    left_beak(p, x + 10, CAP, -1, v(166, 176), st.H, v(34, 48))
    return r + v(40, 32)


@glyph("U")
def U(p, st):
    v, S, x = p.v, st.S, st.b + st.L - 4
    thin = v(48, 66)
    r = x + v(548, 594)
    p.stroke(
        (x + S / 2, CAP - 10, -90, S),
        (x + S / 2, 226, -90, S),
        ((x + r) / 2 + 14, v(54, 76) / 2 - OVER, 0, v(54, 76)),
        (r - thin / 2, 232, 90, thin),
        (r - thin / 2, CAP - 10, 90, thin),
    )
    p.serif(x, x + S, CAP, -1, st.L, st.L, st.tip, st.rise)
    p.serif(r - thin, r, CAP, -1, st.L, st.L, st.tip, st.rise)
    return r + st.L + st.b - 4


@glyph("V")
def V(p, st):
    x = p.v(56, 46)
    end = vee(p, x, CAP, 0, p.v(106, 176), p.v(46, 64), p.v(240, 250), st.L - 4, st.tip)
    return end + p.v(56, 46)


@glyph("W")
def W(p, st):
    x = p.v(56, 46)
    thick, thin, half = p.v(104, 164), p.v(46, 62), p.v(214, 222)
    first = vee(p, x, CAP, 0, thick, thin, half, st.L - 4, st.tip)
    end = vee(p, first - thin - 8, CAP, 0, thick, thin, half, st.L - 4, st.tip)
    return end + p.v(56, 46)


@glyph("X")
def X_(p, st):
    v, x = p.v, v_(p, 58, 48)
    thick, thin, run = v(112, 184), v(50, 70), v(368, 382)
    slope = run / CAP
    p.diag(x + run, 0, x, CAP, thick)
    n = v(26, 50)
    p.diag(x + n - 12, 0, x + run + n + 4, CAP, thin)
    p.serif(x, x + thick, CAP, -1, st.L - 6, st.L - 10, st.tip, st.tip + 18, slope=-slope)
    p.serif(x + run, x + run + thick, 0, 1, st.L - 10, st.L - 6, st.tip, st.tip + 18, slope=-slope)
    for q, y, up in ((x + run + n + 4, CAP, -1), (x + n - 12, 0, 1)):
        p.serif(q, q + thin, y, up, st.L - 2, st.L - 2, st.tip, st.tip + 16, slope=slope)
    return x + run + thick + st.L + v(4, 2)


@glyph("Y")
def Y(p, st):
    v, S, x = p.v, st.S, v_(p, 54, 44)
    thick, thin, half = v(108, 178), v(48, 66), v(222, 230)
    fork = 318
    rise, q = CAP - fork, x + half
    far = q + S + half - v(76, 104)
    p.poly((q, fork), (q + S, fork), (x + thick, CAP), (x, CAP))
    p.poly((q + S - thin, fork), (q + S, fork), (far + thin, CAP), (far, CAP))
    p.serif(x, x + thick, CAP, -1, st.L - 4, st.L - 10, st.tip, st.tip + 18, slope=-half / rise)
    p.serif(far, far + thin, CAP, -1, st.L - 2, st.L - 2, st.tip, st.tip + 16, slope=(far + thin - q - S) / rise)
    cap_stem(p, st, q, y1=fork, head=False, left=st.L + 8, right=st.L + 8)
    return far + thin + v(54, 44)


@glyph("Z")
def Z(p, st):
    v, x = p.v, v_(p, 44, 36)
    r = x + v(504, 548)
    p.diag(x, st.H - 2, r - v(136, 204), CAP - st.H + 2, v(124, 192))
    p.rect(x, 0, r, st.H)
    p.rect(x + 16, CAP - st.H, r - 10, CAP)
    p.beak(r + 2, 0, 1, v(172, 182), st.H, v(34, 48))
    left_beak(p, x + 22, CAP, -1, v(164, 174), st.H, v(34, 48))
    return r + v(44, 36)


# ── Figures ─────────────────────────────────────────────────────────────────
# Every figure is the same width, so columns of numbers line up.

def fig(p):
    return p.v(560, 612)


@glyph("0")
def zero(p, st):
    w = fig(p)
    p.ring(w / 2, CAP / 2, p.v(230, 262), CAP / 2 + OVER, st.S * 0.98, st.H)
    return w


@glyph("1")
def one(p, st):
    v, w = p.v, fig(p)
    x = w / 2 - st.S / 2 + 12
    p.rect(x, 0, x + st.S, CAP - 180)
    p.poly((x + st.S, CAP + 6), (x + st.S, 500), (x, 500), (x, CAP - v(150, 170)), (x - v(110, 108), CAP - v(128, 146)), (x - v(110, 108), CAP - v(98, 104)),
           (x - 40, CAP - v(82, 86), x + 10, CAP - 50, x + v(44, 50), CAP + 6))
    p.serif(x, x + st.S, 0, 1, st.L + 46, st.L + 46, st.tip, st.rise)
    return w


@glyph("2")
def two(p, st):
    v, w = p.v, fig(p)
    x, r = v(58, 50), w - v(62, 52)
    p.stroke(
        (x + v(44, 62), CAP - v(178, 184), 76, v(64, 104), 0),
        (x + v(206, 238), CAP + OVER - st.t / 2, 0, st.t),
        (r - v(68, 88), CAP - v(192, 196), -90, v(96, 156)),
        (x + v(252, 290), v(236, 246), -128, v(82, 128)),
        (x + v(34, 50), v(50, 60), -136, v(50, 70)),
    )
    p.poly((x, 0), (r + 4, 0), (r + 16, v(170, 184)), (r - v(20, 34), v(170, 184)),
           (r - v(30, 46), v(104, 128), r - v(46, 62), v(84, 124), r - v(104, 116), v(84, 124)), (x + v(70, 90), v(84, 124)), (x, v(44, 62)))
    return w


@glyph("3")
def three(p, st):
    v, w = p.v, fig(p)
    x, r, m = v(64, 54), w - v(66, 54), 372
    p.stroke(
        (x + v(44, 62), CAP - v(158, 166), 76, v(64, 104), 0),
        (x + v(196, 224), CAP + OVER - st.t / 2, 0, st.t),
        (r - v(70, 92), CAP - v(168, 170), -90, v(90, 146)),
        (x + v(206, 224), m - 2, 180, st.H),
        (x + v(124, 134), m - 2, 180, st.H),
    )
    p.stroke(
        (x + v(160, 170), m - 2, 0, st.H),
        (x + v(214, 232), m - 2, 0, st.H),
        (r - v(48, 72), v(188, 192), -90, v(96, 156)),
        (x + v(192, 218), v(48, 66) / 2 - OVER, 180, v(48, 66)),
        (x + v(36, 54), v(148, 158), 104, v(66, 106), 0),
    )
    return w


@glyph("4")
def four(p, st):
    v, w = p.v, fig(p)
    x, s = v(34, 26), st.S
    q = w - v(144, 134) - s + v(30, 40)
    p.rect(q, 0, q + s, CAP + 6)
    p.serif(q, q + s, 0, 1, st.L + 14, st.L + 8, st.tip, st.rise)
    p.diag(x, v(180, 180), q - v(8, 8), CAP + 6, v(56, 78))
    p.rect(x, v(166, 158), w - v(30, 24), v(166, 158) + v(56, 78))
    return w


@glyph("5")
def five(p, st):
    v, w = p.v, fig(p)
    x, r = v(70, 60), w - v(62, 50)
    p.poly((x + 28, v(312, 316)), (x + v(66, 82), v(312, 316)), (x + v(84, 104), CAP - 20), (x + v(46, 48), CAP), (x + 46, CAP - 10))
    p.poly((x + 44, CAP), (x + 44, CAP - v(84, 124)), (r - v(66, 72), CAP - v(84, 124)), (r - v(34, 34), CAP + 10))
    p.stroke(
        (x + 34, v(339, 352), 34, st.H, 90),
        (x + v(200, 226), 446 - st.t / 2 + 4, 0, st.t),
        (r - v(50, 76), v(218, 222), -90, v(100, 162)),
        (x + v(184, 210), v(48, 66) / 2 - OVER, 180, v(48, 66)),
        (x + v(30, 48), v(146, 156), 104, v(66, 106), 0),
    )
    return w


def six_shape(p, st, flip):
    v, w = p.v, fig(p)
    def at(x, y, heading, width, cut=None):
        if not flip:
            return (x, y, heading, width) if cut is None else (x, y, heading, width, cut)
        return (w - x, CAP - y, heading + 180, width) if cut is None else (w - x, CAP - y, heading + 180, width, cut + 180)
    x, r = v(54, 46), w - v(52, 44)
    S = st.S
    p.stroke(
        at(r - v(54, 62), CAP - v(22, 36), 196, v(46, 66)),
        at(x + S * 0.54, v(286, 288), -90, S * 1.06),
        at(w / 2 + 2, st.H / 2 - OVER, 0, st.H + 4),
        at(r - S * 0.52, v(222, 224), 90, S * 1.02),
        at(w / 2 + 14, v(448, 456) - st.t / 2, 180, st.t),
        at(x + S * 0.8, v(310, 316), 232, st.H),
    )
    return w


@glyph("6")
def six(p, st):
    return six_shape(p, st, False)


@glyph("7")
def seven(p, st):
    v, w = p.v, fig(p)
    x, r = v(62, 52), w - v(48, 40)
    bar = v(84, 122)
    p.poly((x, CAP), (x - 10, CAP - v(196, 210)), (x + v(24, 38), CAP - v(196, 210)),
           (x + v(34, 50), CAP - v(116, 144), x + v(52, 70), CAP - bar, x + v(112, 130), CAP - bar), (r - 40, CAP - bar), (r, CAP - v(42, 60)), (r, CAP))
    p.stroke(
        (r - v(28, 40), CAP - v(46, 66), -122, v(54, 78)),
        (x + v(196, 218), v(226, 230), -106, v(94, 152)),
        (x + v(168, 186), -4, -90, v(112, 178)),
    )
    return w


@glyph("8")
def eight(p, st):
    v, w = p.v, fig(p)
    m = 380
    p.ring(w / 2 + 2, (m - 22 + CAP + OVER) / 2, v(194, 226), (CAP + OVER - m + 22) / 2, v(84, 138), st.H)
    p.ring(w / 2, (m + 18 - OVER) / 2, v(226, 260), (m + 18 + OVER) / 2, v(98, 158), st.H + 2)
    return w


@glyph("9")
def nine(p, st):
    return six_shape(p, st, True)


# ── Punctuation and symbols ─────────────────────────────────────────────────

def comma_at(p, st, x, y):
    v = p.v
    size = v(56, 82)
    p.poly((x + size * 2, y + size * 0.9),
           (x + size * 2, y + size * 1.62, x + size * 1.65, y + size * 2, x + size, y + size * 2),
           (x + size * 0.35, y + size * 2, x, y + size * 1.62, x, y + size),
           (x, y + size * 0.38, x + size * 0.36, y, x + size * 0.9, y),
           (x + size * 1.04, y - size * 0.7, x + size * 0.66, y - size * 1.2, x + size * 0.06, y - size * 1.56),
           (x + size * 0.36, y - size * 2.02),
           (x + size * 1.44, y - size * 1.48, x + size * 2, y - size * 0.5, x + size * 2, y + size * 0.9))


def turned_comma_at(p, st, x, y):
    size = p.v(56, 82)
    n = type(p)(p.t)
    comma_at(n, st, 0, 0)
    turn = lambda q: (x + size * 2 - q[0], y - q[1])
    for contour, hole in n.contours:
        p.add([(s[0], *[turn(q) for q in s[1:]]) for s in contour], hole)


@glyph(".")
def period(p, st):
    size = p.v(54, 80)
    dot(p, st, p.v(56, 46) + size, size - OVER)
    return 2 * (p.v(56, 46) + size)


@glyph(",")
def comma(p, st):
    comma_at(p, st, p.v(52, 42), 0)
    return 2 * p.v(52 + 56, 42 + 82)


@glyph(":")
def colon(p, st):
    size = p.v(54, 80)
    dot(p, st, p.v(62, 52) + size, X - size - 20)
    return semi_dot(p, st, size)


def semi_dot(p, st, size):
    dot(p, st, p.v(62, 52) + size, size - OVER)
    return 2 * (p.v(62, 52) + size)


@glyph(";")
def semicolon(p, st):
    size = p.v(54, 80)
    dot(p, st, p.v(62, 52) + size, X - size - 20)
    comma_at(p, st, p.v(60, 50), 0)
    return 2 * (p.v(62, 52) + size)


@glyph("…")
def ellipsis(p, st):
    size, gap = p.v(54, 80), p.v(236, 264)
    for n in range(3):
        dot(p, st, p.v(64, 52) + size + gap * n, size - OVER)
    return 2 * (p.v(64, 52) + size) + gap * 2


@glyph("·")
def middot(p, st):
    size = p.v(54, 80)
    dot(p, st, p.v(56, 46) + size, 300)
    return 2 * (p.v(56, 46) + size)


@glyph("•")
def bullet(p, st):
    size = p.v(98, 118)
    p.ellipse(p.v(70, 60) + size, 310, size, size, k=0.66)
    return 2 * (p.v(70, 60) + size)


def bang(p, st, cx, base, up):
    v = p.v
    a, b = v(50, 76), v(17, 26)
    p.poly((cx - b, base + up * 214), (cx + b, base + up * 214), (cx + a, base + up * 660),
           (cx + a, base + up * 700, cx + a * 0.6, base + up * 712, cx, base + up * 712),
           (cx - a * 0.6, base + up * 712, cx - a, base + up * 700, cx - a, base + up * 660))
    dot(p, st, cx, base + up * (v(54, 80) - OVER))


@glyph("!")
def exclam(p, st):
    c = p.v(122, 138)
    bang(p, st, c, 0, 1)
    return c * 2


@glyph("¡")
def exclamdown(p, st):
    c = p.v(122, 138)
    bang(p, st, c, X, -1)
    return c * 2


def query(p, st, turned):
    v = p.v
    w = v(454, 506)
    def at(x, y, heading, width, cut=None):
        q = (x, y, heading, width) if not turned else (w - x, X - y, heading + 180, width)
        return q if cut is None else (*q, cut + (180 if turned else 0))
    c = v(214, 236)
    p.stroke(
        at(v(88, 98), CAP - v(170, 176), 78, v(64, 104), 0),
        at(v(222, 246), CAP + OVER - st.t / 2, 0, st.t),
        at(w - v(94, 104), CAP - v(178, 180), -90, v(94, 150)),
        at(v(262, 286), v(330, 332), -128, v(62, 90)),
        at(c, v(208, 214), -90, v(38, 54)),
    )
    y = v(54, 80) - OVER
    dot(p, st, w - c if turned else c, X - y if turned else y)
    return w


@glyph("?")
def question(p, st):
    return query(p, st, False)


@glyph("¿")
def questiondown(p, st):
    return query(p, st, True)


@glyph("'")
def quotesingle(p, st):
    return ticks(p, 1)


@glyph('"')
def quotedbl(p, st):
    return ticks(p, 2)


def ticks(p, count):
    v = p.v
    a, b, gap = v(44, 66), v(20, 32), v(142, 178)
    for n in range(count):
        c = v(100, 106) + gap * n
        p.poly((c - b, 474), (c + b, 474), (c + a, ASC), (c - a, ASC))
    return v(200, 212) + gap * (count - 1)


def curly(p, st, count, opening, y):
    size, gap, x = p.v(56, 82), p.v(156, 206), p.v(48, 38)
    for n in range(count):
        (turned_comma_at if opening else comma_at)(p, st, x + gap * n, y)
    return x * 2 + size * 2 + gap * (count - 1)


@glyph("‘")
def quoteleft(p, st):
    return curly(p, st, 1, True, ASC - p.v(113, 166))


@glyph("’")
def quoteright(p, st):
    return curly(p, st, 1, False, ASC - p.v(112, 164))


@glyph("“")
def quotedblleft(p, st):
    return curly(p, st, 2, True, ASC - p.v(113, 166))


@glyph("”")
def quotedblright(p, st):
    return curly(p, st, 2, False, ASC - p.v(112, 164))


@glyph("‚")
def quotebase(p, st):
    return curly(p, st, 1, False, 0)


@glyph("„")
def quotedblbase(p, st):
    return curly(p, st, 2, False, 0)


def chevrons(p, count, left):
    v = p.v
    w, gap, x, d = v(150, 164), v(148, 178), v(48, 40), v(56, 88)
    total = x * 2 + w + d + gap * (count - 1)
    for n in range(count):
        a = x + gap * n
        pts = [(a, 262), (a + w, 262 + 186), (a + w + d, 262 + 186), (a + d, 262), (a + w + d, 262 - 186), (a + w, 262 - 186)]
        p.poly(*[q if left else (total - q[0], q[1]) for q in pts])
    return total


@glyph("‹")
def guilsinglleft(p, st):
    return chevrons(p, 1, True)


@glyph("›")
def guilsinglright(p, st):
    return chevrons(p, 1, False)


@glyph("«")
def guillemotleft(p, st):
    return chevrons(p, 2, True)


@glyph("»")
def guillemotright(p, st):
    return chevrons(p, 2, False)


def dash(p, length, side):
    t = p.v(48, 72)
    p.rect(side, 252 - t / 2, side + length, 252 + t / 2)
    return length + side * 2


@glyph("-")
def hyphen(p, st):
    return dash(p, p.v(246, 262), p.v(44, 38))


@glyph("–")
def endash(p, st):
    return dash(p, 500, 24)


@glyph("—")
def emdash(p, st):
    return dash(p, 900, 24)


@glyph("_")
def underscore(p, st):
    p.rect(0, -120, 500, -120 + p.v(44, 66))
    return 500


@glyph("/")
def slash(p, st):
    p.diag(20, -110, p.v(296, 296), ASC, p.v(52, 78))
    return p.v(368, 394)


@glyph("\\")
def backslash(p, st):
    p.diag(p.v(296, 296), -110, 20, ASC, p.v(52, 78))
    return p.v(368, 394)


@glyph("|")
def bar(p, st):
    p.rect(110, -200, 110 + p.v(48, 72), ASC + 20)
    return 220 + p.v(48, 72)


def paren(p, flip):
    v = p.v
    w = v(330, 360)
    m = (lambda x, h: (w - x, 180 - h)) if flip else (lambda x, h: (x, h))
    def at(x, y, h, wd):
        x, h = m(x, h)
        return (x, y, h, wd)
    p.stroke(at(v(272, 296), ASC + 10, 218, v(36, 52)), at(v(64, 60) + v(40, 64), 290, -90, v(84, 130)), at(v(272, 296), -176, -38, v(36, 52)))
    return w


@glyph("(")
def parenleft(p, st):
    return paren(p, False)


@glyph(")")
def parenright(p, st):
    return paren(p, True)


def bracket(p, flip):
    v = p.v
    w, x, t, h = v(322, 356), v(92, 78), v(58, 92), v(40, 58)
    r = w - v(48, 42)
    for a, b, c, d in ((x, -176, x + t, ASC + 10), (x, -176, r, -176 + h), (x, ASC + 10 - h, r, ASC + 10)):
        p.rect(*((w - c, b, w - a, d) if flip else (a, b, c, d)))
    return w


@glyph("[")
def bracketleft(p, st):
    return bracket(p, False)


@glyph("]")
def bracketright(p, st):
    return bracket(p, True)


def brace(p, flip):
    v = p.v
    w, t, h = v(364, 402), v(60, 96), v(38, 54)
    c = v(182, 198)
    def at(x, y, a, wd):
        return (w - x, y, 180 - a, wd) if flip else (x, y, a, wd)
    for s in (1, -1):
        p.stroke(at(w - v(52, 44), 290 + s * (476 - h / 2), 180, h), at(c, 290 + s * 350, -90 * s, t), at(c, 290 + s * 130, -90 * s, t), at(v(50, 44), 290, 180, h))
    return w


@glyph("{")
def braceleft(p, st):
    return brace(p, False)


@glyph("}")
def braceright(p, st):
    return brace(p, True)


MATH = 330


@glyph("+")
def plus(p, st):
    t, w = p.v(50, 76), fig(p)
    p.rect(60, MATH - t / 2, w - 60, MATH + t / 2)
    p.rect(w / 2 - t / 2, MATH - w / 2 + 60, w / 2 + t / 2, MATH + w / 2 - 60)
    return w


@glyph("−")
def minus(p, st):
    t, w = p.v(50, 76), fig(p)
    p.rect(60, MATH - t / 2, w - 60, MATH + t / 2)
    return w


@glyph("=")
def equal(p, st):
    t, w = p.v(50, 76), fig(p)
    for y in (MATH + 86, MATH - 86):
        p.rect(60, y - t / 2, w - 60, y + t / 2)
    return w


@glyph("×")
def multiply(p, st):
    t, w = p.v(72, 110), fig(p)
    a, b = 96, w - 96 - t
    reach = (b - a) / 2
    p.diag(a, MATH - reach, b, MATH + reach, t)
    p.diag(b, MATH - reach, a, MATH + reach, t)
    return w


@glyph("÷")
def divide(p, st):
    minus(p, st)
    for y in (MATH + 176, MATH - 176):
        dot(p, st, fig(p) / 2, y)
    return fig(p)


def angle(p, left):
    w, t = fig(p), p.v(56, 86)
    pts = [(64, MATH + t / 2), (64, MATH - t / 2), (w - 64, MATH - 210), (w - 64, MATH - 210 + t), (64 + t * 1.6, MATH), (w - 64, MATH + 210 - t), (w - 64, MATH + 210)]
    p.poly(*[q if left else (w - q[0], q[1]) for q in pts])
    return w


@glyph("<")
def less(p, st):
    return angle(p, True)


@glyph(">")
def greater(p, st):
    return angle(p, False)


@glyph("~")
def asciitilde(p, st):
    v, w = p.v, fig(p)
    p.stroke((74, MATH - 56, 74, v(44, 66)), (w * 0.32, MATH + 44, 0, v(56, 84)), (w * 0.5, MATH, -32, v(58, 88)), (w * 0.68, MATH - 44, 0, v(56, 84)), (w - 74, MATH + 56, 74, v(44, 66)))
    return w


@glyph("^")
def asciicircum(p, st):
    w, t = fig(p), p.v(64, 96)
    p.poly((96, 400), (96 + t, 400), (w / 2, 640 - p.v(20, 44)), (w - 96 - t, 400), (w - 96, 400), (w / 2 + t / 2, CAP), (w / 2 - t / 2, CAP))
    return w


@glyph("*")
def asterisk(p, st):
    import math
    v = p.v
    c, y, r = v(212, 226), 570, 176
    for n in range(5):
        a = math.radians(90 + 72 * n)
        ux, uy = math.cos(a), math.sin(a)
        o, i = v(36, 52), v(12, 18)
        p.poly((c - uy * -i, y - ux * i), (c + ux * r - uy * -o, y + uy * r - ux * o), (c + ux * r + uy * -o, y + uy * r + ux * o), (c + uy * -i, y + ux * i))
    return c * 2


@glyph("#")
def numbersign(p, st):
    t, w = p.v(46, 70), fig(p)
    for x in (w * 0.24, w * 0.56):
        p.diag(x - 30, 0, x + 60, CAP, t)
    for y in (CAP * 0.32, CAP * 0.64):
        p.rect(36, y - t / 2, w - 36, y + t / 2)
    return w


@glyph("%")
def percent(p, st):
    v = p.v
    w, rx = v(836, 936), v(158, 186)
    p.ring(v(52, 44) + rx, 520, rx, 192, v(60, 98), v(30, 44))
    p.ring(w - v(52, 44) - rx, 180, rx, 192, v(60, 98), v(30, 44))
    p.diag(v(220, 246), -20, v(570, 624), CAP + 20, v(46, 66))
    return w


@glyph("&")
def ampersand(p, st):
    v = p.v
    x = v(48, 38)
    # Bowl and arm in one stroke, then the long diagonal, then the small upper loop.
    p.stroke(
        (x + v(560, 612), v(352, 356), -96, st.H),
        (x + v(262, 292), v(50, 68) / 2 - OVER, 180, v(50, 68)),
        (x + st.S * 0.53, v(186, 190), 90, st.S * 1.06),
        (x + v(232, 262), v(400, 404), 32, st.H),
        (x + v(376, 422), v(566, 566), 90, v(66, 102)),
        (x + v(268, 300), CAP + OVER - st.H / 2, 180, st.H),
        (x + v(142, 160), v(560, 560), -90, v(88, 142)),
        (x + v(210, 240), v(400, 400), -58, v(98, 160)),
    )
    p.diag(x + v(508, 530), 8, x + v(162, 162), v(400, 402) + 10, v(116, 190))
    p.serif(x + v(510, 532), x + v(626, 722), 0, 1, st.L - 20, st.L - 10, st.tip, st.tip + 18, slope=-0.8)
    p.serif(x + v(530, 576), x + v(530, 576) + v(50, 70), v(384, 392), -1, st.L + 12, st.L + 12, st.tip, st.tip + 14)
    return x + v(626, 722) + v(50, 40)


@glyph("@")
def at_sign(p, st):
    v = p.v
    w = v(900, 960)
    c = w / 2
    p.ring(c - 14, 274, v(158, 176), v(196, 200), v(72, 110), v(34, 48))
    p.stroke(
        (c + v(150, 162), 462, -97, v(64, 98), 0),
        (c + v(134, 142), 190, -92, v(64, 98)),
        (c + v(206, 222), v(78, 80), 0, v(36, 50)),
        (w - v(74, 78), 300, 90, v(44, 64)),
        (c + 10, 700, 180, v(42, 58)),
        (v(74, 80), 270, -90, v(56, 84)),
        (c + 10, -158, 0, v(42, 58)),
        (c + v(256, 270), -96, 28, v(38, 52)),
    )
    return w


@glyph("$")
def dollar(p, st):
    w = S(p, st)
    t = p.v(40, 58)
    p.rect(w / 2 - t / 2, -96, w / 2 + t / 2, CAP + 96)
    return w


@glyph("€")
def euro(p, st):
    C(p, st)
    t = p.v(40, 56)
    for y in (404, 296):
        p.rect(4, y - t / 2, p.v(392, 412), y + t / 2)
    return p.v(626, 666)


@glyph("£")
def sterling(p, st):
    v, w = p.v, fig(p)
    p.stroke(
        (w - v(86, 88), CAP - v(150, 158), 102, v(62, 100), 0),
        (v(322, 350), CAP + OVER - st.t / 2, 180, st.t),
        (v(196, 214), CAP - 200, -90, st.S),
        (v(206, 224), 300, -88, st.S),
        (v(64, 70), v(40, 58), -142, v(40, 58)),
    )
    p.poly((v(44, 40), 0), (w - v(48, 40), 0), (w - v(32, 24), 176), (w - v(66, 74), 176), (w - v(78, 88), v(104, 128), w - v(96, 108), v(82, 118), w - v(150, 160), v(82, 118)), (v(120, 130), v(82, 118)), (v(44, 40), v(40, 58)))
    p.rect(v(60, 54), 330, v(402, 424), 330 + st.H)
    return w


@glyph("°")
def degree(p, st):
    r = p.v(120, 134)
    p.ring(r + 44, 590, r, r, p.v(44, 68), p.v(40, 60))
    return 2 * (r + 44)


@glyph("©")
def copyright(p, st):
    v, w = p.v, v_(p, 800, 820)
    p.ring(w / 2, 350, 356, 362, v(40, 56), v(38, 52))
    p.stroke((w / 2 + v(142, 140), 440, 108, v(48, 72), 0), (w / 2 + 16, 552, 180, v(38, 54)), (w / 2 - v(128, 122), 350, -90, v(68, 104)), (w / 2 + 18, 148, 0, v(40, 56)), (w / 2 + v(156, 162), 230, 60, v(34, 46)))
    return w


@glyph("→")
def arrowright(p, st):
    return arrow(p, False)


@glyph("←")
def arrowleft(p, st):
    return arrow(p, True)


def arrow(p, left):
    w, t, y = 820, p.v(48, 72), 300
    m = (lambda x: w - x) if left else (lambda x: x)
    p.poly((m(60), y - t / 2), (m(w - 100), y - t / 2), (m(w - 100), y + t / 2), (m(60), y + t / 2))
    d = t * 1.35
    p.poly((m(w - 60), y), (m(w - 60 - 214), y + 214), (m(w - 60 - 214 - d), y + 214), (m(w - 60 - d), y), (m(w - 60 - 214 - d), y - 214), (m(w - 60 - 214), y - 214))
    return w


# ── Letters beyond the basic alphabet ───────────────────────────────────────

@glyph("ß")
def germandbls(p, st):
    v, s, x = p.v, st.s, st.b + st.l
    r = x + v(456, 512)
    p.stroke(
        (x + s / 2, 10, 90, s),
        (x + s / 2, ASC - 190, 90, s),
        (x + v(214, 242), ASC + OVER - st.h / 2, 0, st.h),
        (r - v(82, 98), ASC - v(156, 160), -90, v(76, 118)),
        (x + v(240, 270), 420, 180, st.h),
        (x + v(196, 226), 420, 180, st.h),
    )
    p.stroke(
        (x + v(200, 226), 420, 0, st.h),
        (x + v(240, 262), 420, 0, st.h),
        (r - v(44, 74), 206, -90, v(88, 146)),
        (x + v(246, 280), st.h / 2 - OVER, 180, st.h),
        (x + v(168, 212), 86, 112, v(54, 82), 0),
    )
    foot(p, st, x, right=10)
    return r + st.r


@glyph("ø")
def oslash(p, st):
    w = o(p, st)
    p.diag(p.v(74, 74), -46, w - p.v(74, 74) - p.v(46, 66), X + 46, p.v(46, 66))
    return w


@glyph("Ø")
def Oslash(p, st):
    w = O(p, st)
    p.diag(p.v(118, 118), -50, w - p.v(118, 118) - p.v(50, 70), CAP + 50, p.v(50, 70))
    return w


@glyph("ł")
def lslash(p, st):
    w = l(p, st)
    cross_tick(p, w / 2 + 2, 390, p.v(118, 134))
    return w


@glyph("Ł")
def Lslash(p, st):
    w = L(p, st)
    cross_tick(p, st.b + st.L + st.S / 2 + 34, 350, p.v(170, 190))
    return w


def cross_tick(p, cx, cy, reach):
    t = p.v(56, 80)
    p.poly((cx - reach, cy - 70 - t / 2), (cx + reach, cy + 70 - t / 2), (cx + reach, cy + 70 + t / 2), (cx - reach, cy - 70 + t / 2))


@glyph("đ")
def dcroat(p, st):
    w = d(p, st)
    r = st.r + p.v(456, 510)
    p.rect(r - st.s - p.v(150, 160), 612, r + p.v(62, 54), 612 + st.h)
    return w


def cap_eth(p, st):
    w = D(p, st)
    p.rect(p.v(18, 10), 350 - st.H / 2, p.v(326, 356), 350 + st.H / 2)
    return w


GLYPHS["Đ"] = cap_eth
GLYPHS["Ð"] = cap_eth


@glyph("þ")
def thorn(p, st):
    x, r = st.b + st.l, st.b + st.l + p.v(456, 510)
    lower_stem(p, st, x, ASC, DESC, right=st.l + 10)
    bowl_right(p, st, x, r)
    return r + st.r


@glyph("Þ")
def Thorn(p, st):
    x = st.b + st.L
    r = x + p.v(446, 500)
    cap_stem(p, st, x)
    cap_bowl(p, st, x, r, 146, 554)
    return r + st.r


@glyph("æ")
def ae(p, st):
    a(p, st, tail=False)
    n = type(p)(p.t)
    width = e(n, st)
    shift = st.r + p.v(356, 408) - st.s - st.r
    shift_in(p, n, shift)
    return shift + width


@glyph("œ")
def oe(p, st):
    n = type(p)(p.t)
    o(p, st)
    width = e(n, st)
    shift = p.v(460, 516) - st.s * 1.06
    shift_in(p, n, shift)
    return shift + width


def shift_in(p, other, dx):
    for contour, hole in other.contours:
        p.add([(s[0], *[(q[0] + dx, q[1]) for q in s[1:]]) for s in contour], hole)


# ── Accents ─────────────────────────────────────────────────────────────────
# Drawn centred on x = 0, sitting above the lowercase. The builder lifts them for capitals.

ACCENTS = {}


def accent(char):
    def keep(fn):
        ACCENTS[char] = fn
        return fn
    return keep


@accent("\u0301")
def acute(p, st):
    v = p.v
    p.poly((-v(66, 72), 612), (-v(34, 32), 612), (v(94, 116), 742), (v(66, 72), 780), (v(10, -8), 780))


@accent("\u0300")
def grave(p, st):
    v = p.v
    p.poly((v(66, 72), 612), (v(34, 32), 612), (-v(94, 116), 742), (-v(66, 72), 780), (-v(10, -8), 780))


@accent("\u0302")
def circumflex(p, st):
    v = p.v
    p.poly((-v(142, 154), 612), (-v(104, 104), 612), (0, 704 - v(0, 12)), (v(104, 104), 612), (v(142, 154), 612), (v(42, 62), 772), (-v(42, 62), 772))


@accent("\u030c")
def caron(p, st):
    v = p.v
    p.poly((-v(142, 154), 772), (-v(104, 104), 772), (0, 680 + v(0, 12)), (v(104, 104), 772), (v(142, 154), 772), (v(42, 62), 612), (-v(42, 62), 612))


@accent("\u0308")
def dieresis(p, st):
    for side in (-1, 1):
        size = p.v(48, 68)
        p.ellipse(side * p.v(98, 108), 690, size, size, k=0.72)


@accent("\u0307")
def dotaccent(p, st):
    dot(p, st, 0, 690)


@accent("\u0303")
def tilde(p, st):
    v = p.v
    p.stroke((-v(138, 152), 640, 68, v(34, 48)), (-v(70, 76), 716, 0, v(50, 74)), (0, 692, -28, v(52, 76)), (v(70, 76), 668, 0, v(50, 74)), (v(138, 152), 744, 68, v(34, 48)))


@accent("\u0304")
def macron(p, st):
    v = p.v
    p.rect(-v(138, 150), 666, v(138, 150), 666 + v(46, 68))


@accent("\u0306")
def breve(p, st):
    v = p.v
    p.stroke((-v(122, 130), 766, -84, v(32, 46), 180), (0, 640, 0, v(56, 82)), (v(122, 130), 766, 84, v(32, 46), 180))


@accent("\u030a")
def ring_above(p, st):
    r = p.v(86, 98)
    p.ring(0, 706, r, r, p.v(34, 48), p.v(32, 44))


@accent("\u0327")
def cedilla(p, st):
    v = p.v
    p.poly((-v(22, 30), 10), (v(22, 30), 10), (v(12, 18), -70), (-v(40, 56), -70))
    p.stroke((-v(20, 30), -68, 6, v(28, 40)), (v(66, 72), -132, -90, v(54, 82)), (-v(20, 20), -210, 180, v(34, 48)), (-v(90, 100), -190, 156, v(34, 48)))


@accent("\u0328")
def ogonek(p, st):
    v = p.v
    p.stroke((v(30, 30), 14, -132, v(34, 50)), (-v(36, 40), -124, -90, v(56, 82)), (v(26, 30), -206, 0, v(44, 60)), (v(88, 98), -176, 38, v(28, 40)))


@accent("\u0326")
def comma_below(p, st):
    n = type(p)(p.t)
    comma_at(n, st, -p.v(56, 82), -p.v(178, 190))
    for contour, hole in n.contours:
        p.add([(s[0], *[(q[0] * 0.8, -170 + (q[1] + 170) * 0.8) for q in s[1:]]) for s in contour], hole)
