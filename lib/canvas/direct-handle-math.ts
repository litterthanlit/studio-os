// lib/canvas/direct-handle-math.ts
// Pure geometry math for on-canvas direct manipulation handles
// (corner radius handles + linear/radial/conic gradient vector handles).
// Zero React or DOM dependencies.

export type CornerKey = "tl" | "tr" | "br" | "bl";

export type CornerRadii = {
  tl: number;
  tr: number;
  br: number;
  bl: number;
};

export type Point2D = {
  x: number;
  y: number;
};

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function normalizeAngleDeg(deg: number, shiftSnap: boolean): number {
  const normalized = ((deg % 360) + 360) % 360;
  const rounded = shiftSnap
    ? Math.round(normalized / 15) * 15
    : Math.round(normalized);
  return normalizeZero(((rounded % 360) + 360) % 360);
}

// ── Corner Radius Math ──────────────────────────────────────────────────────

function parseCornerToken(token: string, safeMax: number): number {
  const trimmed = token.trim();
  if (!trimmed) return 0;
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed);
    if (!Number.isFinite(pct)) return 0;
    // 50% corresponds to maxRadius (= min(w, h) / 2)
    return clamp((pct / 50) * safeMax, 0, safeMax);
  }
  const num = parseFloat(trimmed);
  if (!Number.isFinite(num)) return 0;
  return clamp(num, 0, safeMax);
}

/**
 * Parses a numeric `borderRadius` (uniform) or CSS 1–4 token string
 * (e.g. `"12px 12px 0px 0px"` or `"12 4 12 4"`) into per-corner radii
 * clamped to `[0, maxRadius]`.
 */
export function parseCornerRadii(
  value: number | string | undefined,
  maxRadius: number,
): CornerRadii {
  const safeMax = Math.max(0, Number.isFinite(maxRadius) ? maxRadius : 0);

  if (typeof value === "number") {
    const r = Number.isFinite(value) ? clamp(value, 0, safeMax) : 0;
    return { tl: r, tr: r, br: r, bl: r };
  }

  if (typeof value === "string") {
    // Strip optional elliptical `/ ...` suffix, keep horizontal radii tokens.
    const primary = value.split("/")[0]?.trim() ?? "";
    const tokens = primary.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      return { tl: 0, tr: 0, br: 0, bl: 0 };
    }
    const vals = tokens.map((tok) => parseCornerToken(tok, safeMax));
    if (vals.length === 1) {
      const a = vals[0]!;
      return { tl: a, tr: a, br: a, bl: a };
    }
    if (vals.length === 2) {
      const [a, b] = vals as [number, number];
      return { tl: a, tr: b, br: a, bl: b };
    }
    if (vals.length === 3) {
      const [a, b, c] = vals as [number, number, number];
      return { tl: a, tr: b, br: c, bl: b };
    }
    const [tl, tr, br, bl] = vals as [number, number, number, number];
    return { tl, tr, br, bl };
  }

  return { tl: 0, tr: 0, br: 0, bl: 0 };
}

/**
 * Formats per-corner radii back into a `DesignNodeStyle.borderRadius` value:
 * a single integer `number` when all 4 corners are equal, otherwise
 * canonical unitless `"${tl} ${tr} ${br} ${bl}"` matching `DesignNodeInspector`.
 */
export function formatCornerRadii(radii: CornerRadii): number | string {
  const tl = Math.max(0, Math.round(Number.isFinite(radii.tl) ? radii.tl : 0));
  const tr = Math.max(0, Math.round(Number.isFinite(radii.tr) ? radii.tr : 0));
  const br = Math.max(0, Math.round(Number.isFinite(radii.br) ? radii.br : 0));
  const bl = Math.max(0, Math.round(Number.isFinite(radii.bl) ? radii.bl : 0));

  if (tl === tr && tr === br && br === bl) {
    return normalizeZero(tl);
  }
  return `${tl} ${tr} ${br} ${bl}`;
}

/**
 * Computes the inset position of a corner-radius drag handle along the 45°
 * inward diagonal from that corner, clamped cleanly inside the element so the
 * 4 handles stay in their own quadrants and never collide on small elements.
 */
export function cornerHandlePosition(
  corner: CornerKey,
  radius: number,
  width: number,
  height: number,
  minInset = 12,
): Point2D {
  const safeW = Math.max(0, Number.isFinite(width) ? width : 0);
  const safeH = Math.max(0, Number.isFinite(height) ? height : 0);
  const safeRadius = Math.max(0, Number.isFinite(radius) ? radius : 0);
  const safeMinInset = Math.max(0, Number.isFinite(minInset) ? minInset : 12);

  const halfMin = Math.min(safeW, safeH) / 2;
  // Reserve padding from the box centerlines so opposite handles never collide.
  const collisionPad = Math.min(8, halfMin * 0.35);
  const maxInset = Math.max(0, halfMin - collisionPad);
  const effectiveMin = Math.min(safeMinInset, maxInset);
  const inset = clamp(Math.max(effectiveMin, safeRadius), effectiveMin, maxInset);

  switch (corner) {
    case "tl":
      return { x: inset, y: inset };
    case "tr":
      return { x: safeW - inset, y: inset };
    case "br":
      return { x: safeW - inset, y: safeH - inset };
    case "bl":
      return { x: inset, y: safeH - inset };
  }
}

/**
 * Projects a pointer delta `(dx, dy)` in element-local px onto the inward 45°
 * diagonal unit vector for `corner`, returning the next integer radius clamped
 * to `[0, Math.floor(maxRadius)]`.
 */
export function dragDeltaToCornerRadius(
  corner: CornerKey,
  startRadius: number,
  dx: number,
  dy: number,
  maxRadius: number,
): number {
  const safeMax = Math.max(0, Math.floor(Number.isFinite(maxRadius) ? maxRadius : 0));
  const safeStart = Number.isFinite(startRadius) ? startRadius : 0;

  let proj: number;
  switch (corner) {
    case "tl":
      proj = (dx + dy) * Math.SQRT1_2;
      break;
    case "tr":
      proj = (-dx + dy) * Math.SQRT1_2;
      break;
    case "br":
      proj = (-dx - dy) * Math.SQRT1_2;
      break;
    case "bl":
      proj = (dx - dy) * Math.SQRT1_2;
      break;
  }

  return normalizeZero(clamp(Math.round(safeStart + proj), 0, safeMax));
}

// ── On-Canvas Gradient Vector Math ──────────────────────────────────────────

/**
 * Maps a CSS linear-gradient angle (`0°` = bottom→top, `90°` = left→right,
 * `180°` = top→bottom) into `start` (`0%`) and `end` (`100%`) coordinates
 * inside the element's `(0..width, 0..height)` box.
 *
 * Uses the standard CSS gradient line length `|w*sin(θ)| + |h*cos(θ)|`
 * centered at `(w/2, h/2)`, scaled along the exact direction vector when
 * needed so both endpoints stay inside the box without distorting the angle.
 */
export function linearGradientEndpoints(
  angleDeg: number,
  width: number,
  height: number,
): { start: Point2D; end: Point2D } {
  const safeW = Math.max(0, Number.isFinite(width) ? width : 0);
  const safeH = Math.max(0, Number.isFinite(height) ? height : 0);
  const cx = safeW / 2;
  const cy = safeH / 2;

  if (safeW === 0 && safeH === 0) {
    return { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } };
  }

  const rad = ((Number.isFinite(angleDeg) ? angleDeg : 180) * Math.PI) / 180;
  // CSS angle unit vector: 0° = (0, -1), 90° = (1, 0), 180° = (0, 1)
  const ux = Math.sin(rad);
  const uy = -Math.cos(rad);

  // Standard CSS gradient line length
  const cssLineLen = Math.abs(safeW * Math.sin(rad)) + Math.abs(safeH * Math.cos(rad));
  const rawHalfLen = cssLineLen / 2;

  // Ray-box clamp from center so start/end stay inside [0..safeW, 0..safeH]
  // while preserving the exact CSS gradient angle.
  const maxHalfX = Math.abs(ux) > 1e-6 ? cx / Math.abs(ux) : Infinity;
  const maxHalfY = Math.abs(uy) > 1e-6 ? cy / Math.abs(uy) : Infinity;
  const halfLen = Math.min(rawHalfLen, maxHalfX, maxHalfY);

  return {
    start: {
      x: normalizeZero(clamp(cx - ux * halfLen, 0, safeW)),
      y: normalizeZero(clamp(cy - uy * halfLen, 0, safeH)),
    },
    end: {
      x: normalizeZero(clamp(cx + ux * halfLen, 0, safeW)),
      y: normalizeZero(clamp(cy + uy * halfLen, 0, safeH)),
    },
  };
}

/**
 * Converts a dragged `start → end` vector into a CSS linear-gradient angle in
 * `[0, 360)`, snapping to 15° increments when `shiftSnap` is true.
 */
export function endpointsToLinearAngle(
  start: Point2D,
  end: Point2D,
  shiftSnap = false,
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
    return 180;
  }
  const rad = Math.atan2(dx, -dy);
  return normalizeAngleDeg((rad * 180) / Math.PI, shiftSnap);
}

/**
 * Projects a dragged stop point onto the `start → end` gradient segment,
 * returning a clamped integer percentage in `[0, 100]`.
 */
export function pointToLinearStopPosition(
  pt: Point2D,
  start: Point2D,
  end: Point2D,
): number {
  const vx = end.x - start.x;
  const vy = end.y - start.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return 0;

  const t = ((pt.x - start.x) * vx + (pt.y - start.y) * vy) / lenSq;
  return normalizeZero(Math.round(clamp(t, 0, 1) * 100));
}

/**
 * Maps an element-local point `(pt.x, pt.y)` into clamped integer `{ x, y }`
 * percentages in `[0, 100]` for Radial and Conic gradient centers.
 */
export function pointToGradientCenterPct(
  pt: Point2D,
  width: number,
  height: number,
): Point2D {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { x: 50, y: 50 };
  }
  const x = Math.round(clamp((pt.x / width) * 100, 0, 100));
  const y = Math.round(clamp((pt.y / height) * 100, 0, 100));
  return { x: normalizeZero(x), y: normalizeZero(y) };
}

/**
 * Computes CSS `conic-gradient(from Ndeg ...)` angle in `[0, 360)` where `0°`
 * points straight up and increases clockwise, snapping to 15° when `shiftSnap`
 * is true.
 */
export function conicAngleFromCenter(
  center: Point2D,
  handle: Point2D,
  shiftSnap = false,
): number {
  const dx = handle.x - center.x;
  const dy = handle.y - center.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
    return 0;
  }
  const rad = Math.atan2(dx, -dy);
  return normalizeAngleDeg((rad * 180) / Math.PI, shiftSnap);
}
