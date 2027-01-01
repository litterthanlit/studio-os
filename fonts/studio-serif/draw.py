"""Pen tools for Studio Serif.

Every glyph is drawn twice, at weight 400 and weight 700, by the same code. The
two drawings always have the same points in the same order, so they interpolate.
"""
import math

ROUND = 0.60  # 0.552 draws an ellipse. Higher squares the shoulders.


def unit(deg):
    a = math.radians(deg)
    return math.cos(a), math.sin(a)


def join(p, dp, q, dq, k):
    """Bezier handles for a curve leaving p along dp and arriving at q along dq."""
    cross = dp[0] * dq[1] - dp[1] * dq[0]
    vx, vy = q[0] - p[0], q[1] - p[1]
    chord = math.hypot(vx, vy)
    if abs(cross) > 0.05:
        # A gentle turn needs longer handles than a quarter turn to stay round.
        turn = math.acos(max(-1, min(1, dp[0] * dq[0] + dp[1] * dq[1])))
        if turn < math.pi / 2:
            k *= 4 / 3 * math.tan(turn / 4) / math.tan(turn / 2) / 0.5523
        s = (vx * dq[1] - vy * dq[0]) / cross
        t = (vx * dp[1] - vy * dp[0]) / cross
        # s runs forward from p, t runs backward from q when the tangents meet between them.
        a = s * k if s > 0 else chord / 3
        b = -t * k if t < 0 else chord / 3
        a, b = min(a, chord), min(b, chord)
    else:
        a = b = chord / 3
    return (p[0] + dp[0] * a, p[1] + dp[1] * a), (q[0] - dq[0] * b, q[1] - dq[1] * b)


class Pen:
    """Contours are lists of segments: ("M", p), ("L", p) or ("C", a, b, p)."""

    def __init__(self, t):
        self.t = t
        self.contours = []

    def v(self, regular, bold):
        return regular + (bold - regular) * self.t

    def add(self, contour, hole=False):
        self.contours.append((contour, hole))

    def poly(self, *points, hole=False):
        """Points are (x, y), or (ax, ay, bx, by, x, y) for a curve."""
        out = [("M", points[0])]
        for p in points[1:]:
            out.append(("L", p) if len(p) == 2 else ("C", p[:2], p[2:4], p[4:]))
        self.add(out, hole)

    def rect(self, x0, y0, x1, y1):
        self.poly((x0, y0), (x1, y0), (x1, y1), (x0, y1))

    def diag(self, x0, y0, x1, y1, w):
        """A straight diagonal. x0 and x1 are left edges, w is measured flat."""
        self.poly((x0, y0), (x0 + w, y0), (x1 + w, y1), (x1, y1))

    def branch(self, start, end, thin, foot, width, slope, left, right, tip):
        """The arm and leg of K. The leg grows out of the arm's centre line."""
        (ax, ay), (bx, by) = start, end
        self.diag(ax, ay, bx, by, thin)
        rise = (bx - ax) / (by - ay)
        tops = []
        for x in (foot, foot + width):
            y = (x - ax - thin / 2 + rise * ay) / (rise + slope)
            tops.append((x - slope * y, y))
        self.poly((foot, 0), (foot + width, 0), tops[1], tops[0])
        self.serif(foot, foot + width, 0, 1, left, right, tip, tip + 16, slope=-slope)
        self.serif(bx, bx + thin, by, -1, left + 16, right + 2, tip, tip + 14, slope=rise)

    def ellipse(self, cx, cy, rx, ry, k=ROUND, hole=False):
        a, b = rx * k, ry * k
        self.poly(
            (cx + rx, cy),
            (cx + rx, cy + b, cx + a, cy + ry, cx, cy + ry),
            (cx - a, cy + ry, cx - rx, cy + b, cx - rx, cy),
            (cx - rx, cy - b, cx - a, cy - ry, cx, cy - ry),
            (cx + a, cy - ry, cx + rx, cy - b, cx + rx, cy),
            hole=hole,
        )

    def ring(self, cx, cy, rx, ry, side, cap):
        self.ellipse(cx, cy, rx, ry)
        self.ellipse(cx, cy, rx - side, ry - cap, hole=True)

    def stroke(self, *nodes, k=ROUND):
        """A swelling stroke. Each node is (x, y, heading, width[, cut]).

        Cut is the angle of the edge across the stroke. It defaults to square.
        """
        left, right = [], []
        for n in nodes:
            x, y, heading, w = n[:4]
            cx, cy = unit(n[4] if len(n) > 4 else heading + 90)
            hx, hy = unit(heading + 90)
            across = cx * hx + cy * hy
            if across < 0:
                cx, cy, across = -cx, -cy, -across
            half = w / 2 / max(0.35, across)
            left.append((x + cx * half, y + cy * half))
            right.append((x - cx * half, y - cy * half))
        heads = [unit(n[2]) for n in nodes]
        out = [("M", left[0])]
        for i in range(len(nodes) - 1):
            a, b = join(left[i], heads[i], left[i + 1], heads[i + 1], k)
            out.append(("C", a, b, left[i + 1]))
        out.append(("L", right[-1]))
        back = [(-x, -y) for x, y in heads]
        for i in range(len(nodes) - 1, 0, -1):
            a, b = join(right[i], back[i], right[i - 1], back[i - 1], k)
            out.append(("C", a, b, right[i - 1]))
        self.add(out)

    def serif(self, x0, x1, y, up, left, right, tip, rise, slope=0):
        """A wedge serif on a stem spanning x0 to x1 at y. up is 1 for feet, -1 for heads."""
        s = slope * up
        a, b = y + up * tip, y + up * rise
        self.poly(
            (x0 - left, y), (x1 + right, y), (x1 + right, a),
            (x1 + right * 0.42 + s * tip, a + up * 3, x1 + s * rise * 0.55, y + up * rise * 0.55, x1 + s * rise, b),
            (x0 + s * rise, b),
            (x0 + s * rise * 0.55, y + up * rise * 0.55, x0 - left * 0.42 + s * tip, a + up * 3, x0 - left, a),
        )

    def flag(self, x0, x1, y, length, tip, drop):
        """The slanted head on a lowercase stem."""
        low = y - drop
        self.poly(
            (x1, y + 6), (x1, low - tip - 80), (x0, low - tip - 80),
            (x0, low - tip - 26, x0 - length * 0.35, low - tip - 4, x0 - length, low - tip),
            (x0 - length, low),
        )

    def beak(self, x, y, up, reach, bar, width):
        """The vertical serif that finishes a horizontal arm. x is its outer edge."""
        lean = 10
        self.poly(
            (x, y), (x + lean, y + up * reach), (x + lean - width, y + up * reach),
            (x - width * 1.1, y + up * (bar + (reach - bar) * 0.35), x - width * 1.9, y + up * bar, x - width * 3.4, y + up * bar),
            (x - width * 3.4, y),
        )
