/**
 * Pure TypeScript 2D geometric vector engine for Studio OS.
 *
 * Zero React or DOM dependencies. Provides:
 * - Analytical line/circle intersection solvers & guide intersection enumeration
 * - Tangent, perpendicular, and angle-constraint projections
 * - Priority-ordered geometric snapping with visual guide descriptors
 * - Auto-curve Catmull-Rom handle fitting & exact circular arc cubic Beziers
 * - Per-vertex geometric corner fillet expansion (non-overlapping circular arcs)
 * - Direct cubic Bezier segment hit-testing & curve bending
 * - Mirror symmetry reflection across arbitrary axes
 */

import type {
  ConstructionGuide,
  PenAnchor,
  PenPoint,
  VectorPath,
  VectorSymmetry,
} from "./vector-types";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EPS = 1e-6;
const MAX_INTERSECTION_POINTS = 500;
const MAX_PATH_SNAP_CHECKS = 500_000;

export type GuideSegment = {
  a: PenPoint;
  b: PenPoint;
  infinite?: boolean;
  guideId?: string;
};

export type SnapKind =
  | "close"
  | "intersection"
  | "anchor"
  | "center"
  | "quadrant"
  | "midpoint"
  | "tangent"
  | "perpendicular"
  | "alignment"
  | "angle"
  | "on-guide"
  | "grid"
  | "none";

export type SnapVisualGuide =
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; dashed?: boolean; label?: string }
  | { kind: "right-angle"; vertex: PenPoint; dirA: PenPoint; dirB: PenPoint }
  | { kind: "point"; point: PenPoint; style: "diamond" | "circle" | "square"; label?: string };

export type SnapOptions = {
  guides: readonly ConstructionGuide[];
  paths: readonly VectorPath[];
  guideIntersections?: readonly PenPoint[];
  activeAnchors?: readonly PenAnchor[];
  fromAnchor?: PenPoint | null;
  prevAnchor?: PenPoint | null;
  snapEnabled: boolean;
  shiftPressed?: boolean;
  gridStep?: number;
  snapRadius: number;
  closeRadius?: number;
  allowClose?: boolean;
};

export type SnapResult = {
  point: PenPoint;
  snapKind: SnapKind;
  label?: string;
  visualGuides: SnapVisualGuide[];
  angleDeg?: number;
  distance?: number;
};

// ─── Basic Geometric Helpers ─────────────────────────────────────────────────

export function distance(a: PenPoint, b: PenPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function lerpPoint(a: PenPoint, b: PenPoint, t: number): PenPoint {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

export function midpoint(a: PenPoint, b: PenPoint): PenPoint {
  return {
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
  };
}

export function angleDegBetween(from: PenPoint, to: PenPoint): number {
  const deg = Math.atan2(to.y - from.y, to.x - from.x) * RAD_TO_DEG;
  return ((deg % 360) + 360) % 360;
}

function samePoint(a: PenPoint, b: PenPoint, tol = 0.01): boolean {
  return Math.abs(a.x - b.x) < tol && Math.abs(a.y - b.y) < tol;
}

function unitVector(from: PenPoint, to: PenPoint): PenPoint | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < EPS) return null;
  return { x: dx / len, y: dy / len };
}

export function polygonVertices(
  cx: number,
  cy: number,
  r: number,
  sides: number,
  rotationDeg = -90,
): PenPoint[] {
  const count = Math.max(3, Math.round(sides));
  if (!Number.isFinite(r) || r <= 0) return [];
  const startRad = rotationDeg * DEG_TO_RAD;
  const step = (Math.PI * 2) / count;
  const pts: PenPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = startRad + i * step;
    pts.push({
      x: cx + Math.cos(angle) * r,
      y: cy + Math.sin(angle) * r,
    });
  }
  return pts;
}

export function guideToSegments(guide: ConstructionGuide): GuideSegment[] {
  switch (guide.kind) {
    case "line":
      return [
        {
          a: { x: guide.x1, y: guide.y1 },
          b: { x: guide.x2, y: guide.y2 },
          infinite: guide.infinite,
          guideId: guide.id,
        },
      ];
    case "axis": {
      const rad = guide.angleDeg * DEG_TO_RAD;
      return [
        {
          a: { x: guide.origin.x, y: guide.origin.y },
          b: {
            x: guide.origin.x + Math.cos(rad) * 100,
            y: guide.origin.y + Math.sin(rad) * 100,
          },
          infinite: true,
          guideId: guide.id,
        },
      ];
    }
    case "rect": {
      const { x, y, width, height } = guide;
      if (width <= 0 || height <= 0) return [];
      const tl = { x, y };
      const tr = { x: x + width, y };
      const br = { x: x + width, y: y + height };
      const bl = { x, y: y + height };
      return [
        { a: tl, b: tr, guideId: guide.id },
        { a: tr, b: br, guideId: guide.id },
        { a: br, b: bl, guideId: guide.id },
        { a: bl, b: tl, guideId: guide.id },
      ];
    }
    case "polygon": {
      const verts = polygonVertices(
        guide.cx,
        guide.cy,
        guide.r,
        guide.sides,
        guide.rotationDeg ?? -90,
      );
      if (verts.length < 3) return [];
      const segs: GuideSegment[] = [];
      for (let i = 0; i < verts.length; i += 1) {
        segs.push({
          a: verts[i]!,
          b: verts[(i + 1) % verts.length]!,
          guideId: guide.id,
        });
      }
      return segs;
    }
    case "circle":
      return [];
  }
}

// ─── Exact Analytical Intersection Solvers ───────────────────────────────────

export function intersectLineLine(
  a1: PenPoint,
  a2: PenPoint,
  b1: PenPoint,
  b2: PenPoint,
  infiniteA = false,
  infiniteB = false,
): PenPoint | null {
  const dax = a2.x - a1.x;
  const day = a2.y - a1.y;
  const dbx = b2.x - b1.x;
  const dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-9) return null;

  const dx = b1.x - a1.x;
  const dy = b1.y - a1.y;
  const t = (dx * dby - dy * dbx) / denom;
  const u = (dx * day - dy * dax) / denom;

  if (!infiniteA && (t < -EPS || t > 1 + EPS)) return null;
  if (!infiniteB && (u < -EPS || u > 1 + EPS)) return null;

  return {
    x: a1.x + t * dax,
    y: a1.y + t * day,
  };
}

export function intersectLineCircle(
  p1: PenPoint,
  p2: PenPoint,
  center: PenPoint,
  r: number,
  infinite = false,
): PenPoint[] {
  if (!Number.isFinite(r) || r <= 0) return [];
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const a = dx * dx + dy * dy;
  if (a < 1e-12) return [];

  const fx = p1.x - center.x;
  const fy = p1.y - center.y;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < -1e-5) return [];

  const sqrtDisc = disc <= 0 ? 0 : Math.sqrt(disc);
  const ts =
    sqrtDisc < 1e-7
      ? [-b / (2 * a)]
      : [(-b - sqrtDisc) / (2 * a), (-b + sqrtDisc) / (2 * a)];

  const hits: PenPoint[] = [];
  for (const t of ts) {
    if (!infinite && (t < -EPS || t > 1 + EPS)) continue;
    hits.push({
      x: p1.x + t * dx,
      y: p1.y + t * dy,
    });
  }
  return hits;
}

export function intersectCircleCircle(
  c1: PenPoint,
  r1: number,
  c2: PenPoint,
  r2: number,
): PenPoint[] {
  if (!Number.isFinite(r1) || !Number.isFinite(r2) || r1 <= 0 || r2 <= 0) return [];
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9) return [];
  if (d > r1 + r2 + 1e-5 || d < Math.abs(r1 - r2) - 1e-5) return [];

  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = r1 * r1 - a * a;
  const px = c1.x + (a * dx) / d;
  const py = c1.y + (a * dy) / d;

  if (hSq <= 1e-6) {
    return [{ x: px, y: py }];
  }

  const h = Math.sqrt(hSq);
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  return [
    { x: px + rx, y: py + ry },
    { x: px - rx, y: py - ry },
  ];
}

function pathToApproximationSegments(path: VectorPath, curveSteps = 12): GuideSegment[] {
  const segs: GuideSegment[] = [];
  const addLoop = (anchors: readonly PenAnchor[], closed: boolean) => {
    if (anchors.length < 2) return;
    const expanded = expandCornerFillets(anchors, closed);
    const segCount = closed ? expanded.length : expanded.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = expanded[i]!;
      const b = expanded[(i + 1) % expanded.length]!;
      const hasOut = Boolean(a.handleOut && !samePoint(a.handleOut, a));
      const hasIn = Boolean(b.handleIn && !samePoint(b.handleIn, b));
      if (!hasOut && !hasIn) {
        segs.push({ a, b, guideId: `path:${path.id}` });
      } else {
        const c1 = hasOut ? a.handleOut! : a;
        const c2 = hasIn ? b.handleIn! : b;
        let prev: PenPoint = a;
        for (let s = 1; s <= curveSteps; s += 1) {
          const next = evalCubicBezier(a, c1, c2, b, s / curveSteps);
          segs.push({ a: prev, b: next, guideId: `path:${path.id}` });
          prev = next;
        }
      }
    }
  };
  addLoop(path.anchors, path.closed);
  if (path.holes) {
    for (const hole of path.holes) {
      addLoop(hole, true);
    }
  }
  return segs;
}

export function computeGuideIntersections(
  guides: readonly ConstructionGuide[],
  paths?: readonly VectorPath[],
): PenPoint[] {
  if (guides.length === 0) return [];
  const circles: Array<{ center: PenPoint; r: number }> = [];
  const segments: GuideSegment[] = [];

  for (const guide of guides) {
    if (guide.kind === "circle") {
      if (guide.r > 0) {
        circles.push({ center: { x: guide.cx, y: guide.cy }, r: guide.r });
      }
    } else {
      segments.push(...guideToSegments(guide));
    }
  }

  const results: PenPoint[] = [];
  const addPoint = (pt: PenPoint) => {
    if (results.length >= MAX_INTERSECTION_POINTS) return;
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
    for (const existing of results) {
      if (distance(existing, pt) <= 0.25) return;
    }
    results.push(pt);
  };

  // Circle-circle intersections
  for (let i = 0; i < circles.length && results.length < MAX_INTERSECTION_POINTS; i += 1) {
    for (let j = i + 1; j < circles.length && results.length < MAX_INTERSECTION_POINTS; j += 1) {
      const hits = intersectCircleCircle(
        circles[i]!.center,
        circles[i]!.r,
        circles[j]!.center,
        circles[j]!.r,
      );
      for (const hit of hits) addPoint(hit);
    }
  }

  // Segment-circle intersections
  for (let i = 0; i < segments.length && results.length < MAX_INTERSECTION_POINTS; i += 1) {
    const seg = segments[i]!;
    for (let j = 0; j < circles.length && results.length < MAX_INTERSECTION_POINTS; j += 1) {
      const hits = intersectLineCircle(
        seg.a,
        seg.b,
        circles[j]!.center,
        circles[j]!.r,
        Boolean(seg.infinite),
      );
      for (const hit of hits) addPoint(hit);
    }
  }

  function addSegmentIntersection(a: GuideSegment, b: GuideSegment) {
    if (!a.infinite && !b.infinite && (
      Math.max(a.a.x, a.b.x) < Math.min(b.a.x, b.b.x) - EPS ||
      Math.max(b.a.x, b.b.x) < Math.min(a.a.x, a.b.x) - EPS ||
      Math.max(a.a.y, a.b.y) < Math.min(b.a.y, b.b.y) - EPS ||
      Math.max(b.a.y, b.b.y) < Math.min(a.a.y, a.b.y) - EPS
    )) return;
    const hit = intersectLineLine(a.a, a.b, b.a, b.b, a.infinite, b.infinite);
    if (hit) addPoint(hit);
  }

  // Guide edges intersect other guides and paths, but path-only crossings are not construction snaps.
  for (let i = 0; i < segments.length && results.length < MAX_INTERSECTION_POINTS; i += 1) {
    const sA = segments[i]!;
    for (let j = i + 1; j < segments.length && results.length < MAX_INTERSECTION_POINTS; j += 1) {
      const sB = segments[j]!;
      if (sA.guideId && sA.guideId === sB.guideId) continue;
      addSegmentIntersection(sA, sB);
    }
  }

  // Snapping remains responsive for documents with many sampled Bezier edges.
  let pathChecks = 0;
  for (const path of paths ?? []) {
    if (results.length >= MAX_INTERSECTION_POINTS) break;
    for (const edge of pathToApproximationSegments(path)) {
      for (const guide of segments) {
        if (++pathChecks > MAX_PATH_SNAP_CHECKS || results.length >= MAX_INTERSECTION_POINTS) return results;
        addSegmentIntersection(guide, edge);
      }
      for (const { center, r } of circles) {
        if (++pathChecks > MAX_PATH_SNAP_CHECKS || results.length >= MAX_INTERSECTION_POINTS) return results;
        if (
          Math.min(edge.a.x, edge.b.x) > center.x + r + EPS ||
          Math.max(edge.a.x, edge.b.x) < center.x - r - EPS ||
          Math.min(edge.a.y, edge.b.y) > center.y + r + EPS ||
          Math.max(edge.a.y, edge.b.y) < center.y - r - EPS
        ) continue;
        for (const hit of intersectLineCircle(edge.a, edge.b, center, r)) addPoint(hit);
      }
    }
  }

  return results;
}

// ─── Tangent, Perpendicular & Angle Constraint Math ──────────────────────────

export function computeCircleTangentsFromPoint(
  fromPt: PenPoint,
  center: PenPoint,
  r: number,
): PenPoint[] {
  if (!Number.isFinite(r) || r <= 0) return [];
  const dx = fromPt.x - center.x;
  const dy = fromPt.y - center.y;
  const d = Math.hypot(dx, dy);
  if (d <= r + 1e-5) return [];

  const baseAngle = Math.atan2(dy, dx);
  const alpha = Math.acos(Math.min(1, Math.max(-1, r / d)));
  return [
    {
      x: center.x + r * Math.cos(baseAngle + alpha),
      y: center.y + r * Math.sin(baseAngle + alpha),
    },
    {
      x: center.x + r * Math.cos(baseAngle - alpha),
      y: center.y + r * Math.sin(baseAngle - alpha),
    },
  ];
}

export function projectPointToLine(
  pt: PenPoint,
  a: PenPoint,
  b: PenPoint,
  clampToSegment = false,
): PenPoint {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { x: a.x, y: a.y };

  let t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq;
  if (clampToSegment) {
    t = Math.max(0, Math.min(1, t));
  }
  return {
    x: a.x + t * dx,
    y: a.y + t * dy,
  };
}

export function projectPointToCircle(pt: PenPoint, center: PenPoint, r: number): PenPoint {
  const dx = pt.x - center.x;
  const dy = pt.y - center.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9) {
    return { x: center.x + r, y: center.y };
  }
  return {
    x: center.x + (dx / d) * r,
    y: center.y + (dy / d) * r,
  };
}

export function snapAngleConstraint(
  fromPt: PenPoint,
  rawPt: PenPoint,
  stepDeg = 15,
): { point: PenPoint; angleDeg: number; distance: number } {
  const dist = distance(fromPt, rawPt);
  if (dist < EPS) {
    return { point: { x: fromPt.x, y: fromPt.y }, angleDeg: 0, distance: 0 };
  }
  const safeStep = stepDeg > 0 ? stepDeg : 15;
  const rawDeg = Math.atan2(rawPt.y - fromPt.y, rawPt.x - fromPt.x) * RAD_TO_DEG;
  const snappedDeg = Math.round(rawDeg / safeStep) * safeStep;
  const normDeg = ((snappedDeg % 360) + 360) % 360;
  const rad = snappedDeg * DEG_TO_RAD;
  return {
    point: {
      x: fromPt.x + Math.cos(rad) * dist,
      y: fromPt.y + Math.sin(rad) * dist,
    },
    angleDeg: normDeg,
    distance: dist,
  };
}

// ─── Priority Geometric Snapping Engine ──────────────────────────────────────

function withSegmentMetrics(
  base: Omit<SnapResult, "angleDeg" | "distance">,
  fromAnchor?: PenPoint | null,
): SnapResult {
  if (!fromAnchor) return base;
  return {
    ...base,
    angleDeg: angleDegBetween(fromAnchor, base.point),
    distance: distance(fromAnchor, base.point),
  };
}

export function snapPointWithGuides(rawPt: PenPoint, options: SnapOptions): SnapResult {
  const {
    guides,
    paths,
    activeAnchors = [],
    fromAnchor = null,
    prevAnchor = null,
    snapEnabled,
    shiftPressed = false,
    gridStep,
    snapRadius,
    closeRadius,
    allowClose = false,
  } = options;

  // Priority 1: Close first anchor when completing a path (always honored when allowClose is true)
  if (allowClose && activeAnchors.length >= 3) {
    const first = activeAnchors[0]!;
    const effectiveCloseRadius = closeRadius ?? snapRadius * 1.15;
    if (distance(rawPt, first) <= effectiveCloseRadius) {
      const pt = { x: first.x, y: first.y };
      return withSegmentMetrics(
        {
          point: pt,
          snapKind: "close",
          label: "Close",
          visualGuides: [{ kind: "point", point: pt, style: "circle", label: "Close" }],
        },
        fromAnchor,
      );
    }
  }

  // If general snapping is disabled, still honor Shift 15° constraint
  if (!snapEnabled) {
    if (shiftPressed && fromAnchor) {
      const locked = snapAngleConstraint(fromAnchor, rawPt, 15);
      const degLabel = `${Math.round(locked.angleDeg)}°`;
      return {
        point: locked.point,
        snapKind: "angle",
        label: degLabel,
        visualGuides: [
          {
            kind: "line",
            x1: fromAnchor.x,
            y1: fromAnchor.y,
            x2: locked.point.x,
            y2: locked.point.y,
            dashed: true,
            label: degLabel,
          },
        ],
        angleDeg: locked.angleDeg,
        distance: locked.distance,
      };
    }
    return withSegmentMetrics(
      { point: { x: rawPt.x, y: rawPt.y }, snapKind: "none", visualGuides: [] },
      fromAnchor,
    );
  }

  // Priority 2: Exact guide-guide & guide-path intersections
  if (guides.length > 0) {
    const intersections = options.guideIntersections ?? computeGuideIntersections(guides, paths);
    let bestInt: PenPoint | null = null;
    let bestDist = snapRadius;
    for (const pt of intersections) {
      const d = distance(rawPt, pt);
      if (d <= bestDist) {
        bestDist = d;
        bestInt = pt;
      }
    }
    if (bestInt) {
      return withSegmentMetrics(
        {
          point: bestInt,
          snapKind: "intersection",
          label: "Intersection",
          visualGuides: [
            { kind: "point", point: bestInt, style: "diamond", label: "Intersection" },
          ],
        },
        fromAnchor,
      );
    }
  }

  // Priority 3: Existing anchors, guide centers, circle quadrants, vertices, and midpoints
  {
    type PointCandidate = {
      point: PenPoint;
      snapKind: SnapKind;
      label: string;
      style: "diamond" | "circle" | "square";
      dist: number;
    };
    let best: PointCandidate | null = null;
    const consider = (
      point: PenPoint,
      snapKind: SnapKind,
      label: string,
      style: "diamond" | "circle" | "square",
    ) => {
      if (fromAnchor && samePoint(point, fromAnchor, 0.25)) return;
      const d = distance(rawPt, point);
      if (d <= snapRadius && (!best || d < best.dist)) {
        best = { point, snapKind, label, style, dist: d };
      }
    };

    for (const anchor of activeAnchors) {
      consider(anchor, "anchor", "Anchor", "square");
    }
    for (const path of paths) {
      for (const anchor of path.anchors) {
        consider(anchor, "anchor", "Anchor", "square");
      }
      const segCount = path.closed ? path.anchors.length : Math.max(0, path.anchors.length - 1);
      for (let i = 0; i < segCount; i += 1) {
        const a = path.anchors[i]!;
        const b = path.anchors[(i + 1) % path.anchors.length]!;
        if (!a.handleOut && !b.handleIn) {
          consider(midpoint(a, b), "midpoint", "Midpoint", "diamond");
        }
      }
    }

    for (const guide of guides) {
      if (guide.kind === "circle") {
        const c = { x: guide.cx, y: guide.cy };
        consider(c, "center", "Center", "circle");
        consider({ x: guide.cx, y: guide.cy - guide.r }, "quadrant", "Quadrant", "diamond");
        consider({ x: guide.cx + guide.r, y: guide.cy }, "quadrant", "Quadrant", "diamond");
        consider({ x: guide.cx, y: guide.cy + guide.r }, "quadrant", "Quadrant", "diamond");
        consider({ x: guide.cx - guide.r, y: guide.cy }, "quadrant", "Quadrant", "diamond");
      } else if (guide.kind === "rect") {
        consider(
          { x: guide.x + guide.width * 0.5, y: guide.y + guide.height * 0.5 },
          "center",
          "Center",
          "circle",
        );
        const segs = guideToSegments(guide);
        for (const seg of segs) {
          consider(seg.a, "anchor", "Vertex", "square");
          consider(midpoint(seg.a, seg.b), "midpoint", "Midpoint", "diamond");
        }
      } else if (guide.kind === "polygon") {
        consider({ x: guide.cx, y: guide.cy }, "center", "Center", "circle");
        const segs = guideToSegments(guide);
        for (const seg of segs) {
          consider(seg.a, "anchor", "Vertex", "square");
          consider(midpoint(seg.a, seg.b), "midpoint", "Midpoint", "diamond");
        }
      } else if (guide.kind === "line") {
        const a = { x: guide.x1, y: guide.y1 };
        const b = { x: guide.x2, y: guide.y2 };
        consider(a, "anchor", "Endpoint", "square");
        consider(b, "anchor", "Endpoint", "square");
        if (!guide.infinite) {
          consider(midpoint(a, b), "midpoint", "Midpoint", "diamond");
        }
      } else if (guide.kind === "axis") {
        consider(guide.origin, "center", "Origin", "circle");
      }
    }

    if (best) {
      const hit = best as PointCandidate;
      return withSegmentMetrics(
        {
          point: hit.point,
          snapKind: hit.snapKind,
          label: hit.label,
          visualGuides: [
            { kind: "point", point: hit.point, style: hit.style, label: hit.label },
          ],
        },
        fromAnchor,
      );
    }
  }

  // Priority 4: Tangent points from `fromAnchor` to construction circles
  if (fromAnchor) {
    let bestTangent: { point: PenPoint; center: PenPoint; dist: number } | null = null;
    for (const guide of guides) {
      if (guide.kind !== "circle") continue;
      const center = { x: guide.cx, y: guide.cy };
      const tangents = computeCircleTangentsFromPoint(fromAnchor, center, guide.r);
      for (const tp of tangents) {
        const d = distance(rawPt, tp);
        if (d <= snapRadius && (!bestTangent || d < bestTangent.dist)) {
          bestTangent = { point: tp, center, dist: d };
        }
      }
    }
    if (bestTangent) {
      const dirToCenter = unitVector(bestTangent.point, bestTangent.center);
      const dirToFrom = unitVector(bestTangent.point, fromAnchor);
      const visualGuides: SnapVisualGuide[] = [
        {
          kind: "line",
          x1: fromAnchor.x,
          y1: fromAnchor.y,
          x2: bestTangent.point.x,
          y2: bestTangent.point.y,
          dashed: true,
          label: "Tangent",
        },
        {
          kind: "line",
          x1: bestTangent.center.x,
          y1: bestTangent.center.y,
          x2: bestTangent.point.x,
          y2: bestTangent.point.y,
          dashed: true,
        },
        { kind: "point", point: bestTangent.point, style: "circle", label: "Tangent" },
      ];
      if (dirToCenter && dirToFrom) {
        visualGuides.push({
          kind: "right-angle",
          vertex: bestTangent.point,
          dirA: dirToCenter,
          dirB: dirToFrom,
        });
      }
      return withSegmentMetrics(
        {
          point: bestTangent.point,
          snapKind: "tangent",
          label: "Tangent",
          visualGuides,
        },
        fromAnchor,
      );
    }
  }

  // Priority 5: Perpendicular foot onto construction lines OR 90° to previous segment
  if (fromAnchor) {
    let bestPerp: {
      point: PenPoint;
      dist: number;
      visualGuides: SnapVisualGuide[];
    } | null = null;

    // 5a. Perpendicular foot from `fromAnchor` onto construction line/axis/rect/polygon edges
    for (const guide of guides) {
      if (guide.kind === "circle") continue;
      const segs = guideToSegments(guide);
      for (const seg of segs) {
        const foot = projectPointToLine(fromAnchor, seg.a, seg.b, !seg.infinite);
        if (distance(foot, fromAnchor) < 1) continue;
        // Verify foot is truly perpendicular when clamped to finite segment
        const segUnit = unitVector(seg.a, seg.b);
        const dropUnit = unitVector(foot, fromAnchor);
        if (!segUnit || !dropUnit) continue;
        if (Math.abs(segUnit.x * dropUnit.x + segUnit.y * dropUnit.y) > 1e-3) continue;

        const d = distance(rawPt, foot);
        if (d <= snapRadius && (!bestPerp || d < bestPerp.dist)) {
          bestPerp = {
            point: foot,
            dist: d,
            visualGuides: [
              {
                kind: "line",
                x1: fromAnchor.x,
                y1: fromAnchor.y,
                x2: foot.x,
                y2: foot.y,
                dashed: true,
                label: "90°",
              },
              {
                kind: "right-angle",
                vertex: foot,
                dirA: segUnit,
                dirB: dropUnit,
              },
              { kind: "point", point: foot, style: "square", label: "90°" },
            ],
          };
        }
      }
    }

    // 5b. Perpendicular ray from `fromAnchor` relative to previous segment (`prevAnchor -> fromAnchor`)
    if (prevAnchor) {
      const prevDir = unitVector(prevAnchor, fromAnchor);
      if (prevDir) {
        const perpDir = { x: -prevDir.y, y: prevDir.x };
        const perpEnd = { x: fromAnchor.x + perpDir.x * 100, y: fromAnchor.y + perpDir.y * 100 };
        const foot = projectPointToLine(rawPt, fromAnchor, perpEnd, false);
        const footDistFromRaw = distance(rawPt, foot);
        if (
          footDistFromRaw <= snapRadius &&
          distance(foot, fromAnchor) > 1 &&
          (!bestPerp || footDistFromRaw < bestPerp.dist)
        ) {
          const dirPrev = unitVector(fromAnchor, prevAnchor);
          const dirNext = unitVector(fromAnchor, foot);
          const visualGuides: SnapVisualGuide[] = [
            {
              kind: "line",
              x1: fromAnchor.x,
              y1: fromAnchor.y,
              x2: foot.x,
              y2: foot.y,
              dashed: true,
              label: "90°",
            },
          ];
          if (dirPrev && dirNext) {
            visualGuides.push({
              kind: "right-angle",
              vertex: fromAnchor,
              dirA: dirPrev,
              dirB: dirNext,
            });
          }
          bestPerp = { point: foot, dist: footDistFromRaw, visualGuides };
        }
      }
    }

    if (bestPerp) {
      return withSegmentMetrics(
        {
          point: bestPerp.point,
          snapKind: "perpendicular",
          label: "90°",
          visualGuides: bestPerp.visualGuides,
        },
        fromAnchor,
      );
    }
  }

  // Priority 6: Shift 15° angle constraint from `fromAnchor`
  if (shiftPressed && fromAnchor) {
    const locked = snapAngleConstraint(fromAnchor, rawPt, 15);
    const degLabel = `${Math.round(locked.angleDeg)}°`;
    return {
      point: locked.point,
      snapKind: "angle",
      label: degLabel,
      visualGuides: [
        {
          kind: "line",
          x1: fromAnchor.x,
          y1: fromAnchor.y,
          x2: locked.point.x,
          y2: locked.point.y,
          dashed: true,
          label: degLabel,
        },
      ],
      angleDeg: locked.angleDeg,
      distance: locked.distance,
    };
  }

  // Priority 7: Horizontal / vertical alignment to existing anchors & guide centers
  {
    const refPoints: PenPoint[] = [];
    for (const a of activeAnchors) refPoints.push(a);
    for (const path of paths) {
      for (const a of path.anchors) refPoints.push(a);
    }
    for (const guide of guides) {
      if (guide.kind === "circle" || guide.kind === "polygon") {
        refPoints.push({ x: guide.cx, y: guide.cy });
      } else if (guide.kind === "rect") {
        refPoints.push({ x: guide.x + guide.width * 0.5, y: guide.y + guide.height * 0.5 });
      } else if (guide.kind === "axis") {
        refPoints.push(guide.origin);
      }
    }

    let bestX: { ref: PenPoint; dx: number } | null = null;
    let bestY: { ref: PenPoint; dy: number } | null = null;
    for (const ref of refPoints) {
      const dx = Math.abs(rawPt.x - ref.x);
      if (dx <= snapRadius && (!bestX || dx < bestX.dx)) {
        bestX = { ref, dx };
      }
      const dy = Math.abs(rawPt.y - ref.y);
      if (dy <= snapRadius && (!bestY || dy < bestY.dy)) {
        bestY = { ref, dy };
      }
    }

    if (bestX || bestY) {
      const snapped: PenPoint = {
        x: bestX ? bestX.ref.x : rawPt.x,
        y: bestY ? bestY.ref.y : rawPt.y,
      };
      const visualGuides: SnapVisualGuide[] = [];
      if (bestX) {
        visualGuides.push({
          kind: "line",
          x1: bestX.ref.x,
          y1: bestX.ref.y,
          x2: snapped.x,
          y2: snapped.y,
          dashed: true,
        });
      }
      if (bestY) {
        visualGuides.push({
          kind: "line",
          x1: bestY.ref.x,
          y1: bestY.ref.y,
          x2: snapped.x,
          y2: snapped.y,
          dashed: true,
        });
      }
      const label = bestX && bestY ? "Align X/Y" : bestX ? "Align X" : "Align Y";
      return withSegmentMetrics(
        {
          point: snapped,
          snapKind: "alignment",
          label,
          visualGuides,
        },
        fromAnchor,
      );
    }
  }

  // Priority 8: Nearest point on construction guide perimeter or segment
  if (guides.length > 0) {
    let bestOnGuide: { point: PenPoint; dist: number; label: string } | null = null;
    for (const guide of guides) {
      if (guide.kind === "circle") {
        if (guide.r <= 0) continue;
        const proj = projectPointToCircle(rawPt, { x: guide.cx, y: guide.cy }, guide.r);
        const d = distance(rawPt, proj);
        if (d <= snapRadius && (!bestOnGuide || d < bestOnGuide.dist)) {
          bestOnGuide = { point: proj, dist: d, label: "On Circle" };
        }
      } else {
        const segs = guideToSegments(guide);
        for (const seg of segs) {
          const proj = projectPointToLine(rawPt, seg.a, seg.b, !seg.infinite);
          const d = distance(rawPt, proj);
          if (d <= snapRadius && (!bestOnGuide || d < bestOnGuide.dist)) {
            bestOnGuide = { point: proj, dist: d, label: "On Line" };
          }
        }
      }
    }
    if (bestOnGuide) {
      return withSegmentMetrics(
        {
          point: bestOnGuide.point,
          snapKind: "on-guide",
          label: bestOnGuide.label,
          visualGuides: [
            { kind: "point", point: bestOnGuide.point, style: "circle", label: bestOnGuide.label },
          ],
        },
        fromAnchor,
      );
    }
  }

  // Priority 9: Grid snap when enabled (`gridStep > 0`)
  if (gridStep && gridStep > 0) {
    const snapped: PenPoint = {
      x: Math.round(rawPt.x / gridStep) * gridStep,
      y: Math.round(rawPt.y / gridStep) * gridStep,
    };
    return withSegmentMetrics(
      {
        point: snapped,
        snapKind: "grid",
        label: "Grid",
        visualGuides: [{ kind: "point", point: snapped, style: "square", label: "Grid" }],
      },
      fromAnchor,
    );
  }

  return withSegmentMetrics(
    { point: { x: rawPt.x, y: rawPt.y }, snapKind: "none", visualGuides: [] },
    fromAnchor,
  );
}

// ─── Easy Curve & Circular Arc Construction ──────────────────────────────────

export function fitAutoCurveHandles(
  anchors: readonly PenAnchor[],
  closed: boolean,
  tension = 0.5,
): PenAnchor[] {
  const n = anchors.length;
  if (n < 2) return anchors.map((a) => ({ ...a }));

  const factor = Math.max(0, Math.min(1, tension)) * (2 / 3);
  const result: PenAnchor[] = [];

  for (let i = 0; i < n; i += 1) {
    const curr = anchors[i]!;
    if (curr.mode === "corner") {
      const next: PenAnchor = {
        x: curr.x,
        y: curr.y,
        mode: "corner",
      };
      if (curr.cornerRadius !== undefined) next.cornerRadius = curr.cornerRadius;
      result.push(next);
      continue;
    }

    if (curr.mode !== "auto" && curr.mode !== "smooth") {
      result.push({
        ...curr,
        handleIn: curr.handleIn ? { ...curr.handleIn } : undefined,
        handleOut: curr.handleOut ? { ...curr.handleOut } : undefined,
      });
      continue;
    }

    if (!closed && i === 0) {
      const nextPt = anchors[1]!;
      const out = lerpPoint(curr, nextPt, factor * 0.5);
      result.push({
        x: curr.x,
        y: curr.y,
        handleOut: out,
        mode: curr.mode,
        ...(curr.cornerRadius !== undefined ? { cornerRadius: curr.cornerRadius } : {}),
      });
      continue;
    }

    if (!closed && i === n - 1) {
      const prevPt = anchors[n - 2]!;
      const hIn = lerpPoint(curr, prevPt, factor * 0.5);
      result.push({
        x: curr.x,
        y: curr.y,
        handleIn: hIn,
        mode: curr.mode,
        ...(curr.cornerRadius !== undefined ? { cornerRadius: curr.cornerRadius } : {}),
      });
      continue;
    }

    const prev = anchors[(i - 1 + n) % n]!;
    const next = anchors[(i + 1) % n]!;
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const tLen = Math.hypot(tx, ty);
    if (tLen < EPS) {
      result.push({
        x: curr.x,
        y: curr.y,
        mode: curr.mode,
        ...(curr.cornerRadius !== undefined ? { cornerRadius: curr.cornerRadius } : {}),
      });
      continue;
    }

    const ux = tx / tLen;
    const uy = ty / tLen;
    const dPrev = distance(prev, curr);
    const dNext = distance(curr, next);
    const inLen = dPrev * factor;
    const outLen = dNext * factor;

    result.push({
      x: curr.x,
      y: curr.y,
      handleIn: { x: curr.x - ux * inLen, y: curr.y - uy * inLen },
      handleOut: { x: curr.x + ux * outLen, y: curr.y + uy * outLen },
      mode: curr.mode,
      ...(curr.cornerRadius !== undefined ? { cornerRadius: curr.cornerRadius } : {}),
    });
  }

  return result;
}

export function circularArcToCubicBeziers(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): PenAnchor[] {
  if (!Number.isFinite(r) || r <= 0) return [];
  const totalSweep = endAngle - startAngle;
  if (Math.abs(totalSweep) < 1e-9) {
    return [
      {
        x: cx + r * Math.cos(startAngle),
        y: cy + r * Math.sin(startAngle),
        mode: "smooth",
      },
    ];
  }

  const numSegments = Math.max(1, Math.ceil(Math.abs(totalSweep) / (Math.PI / 2)));
  const segSweep = totalSweep / numSegments;
  const k = (4 / 3) * Math.tan(segSweep / 4);

  const anchors: PenAnchor[] = [];
  for (let i = 0; i <= numSegments; i += 1) {
    const a = startAngle + i * segSweep;
    anchors.push({
      x: cx + r * Math.cos(a),
      y: cy + r * Math.sin(a),
      mode: i === 0 || i === numSegments ? "corner" : "smooth",
    });
  }

  for (let i = 0; i < numSegments; i += 1) {
    const a0 = startAngle + i * segSweep;
    const a1 = a0 + segSweep;
    const p0 = anchors[i]!;
    const p1 = anchors[i + 1]!;
    p0.handleOut = {
      x: p0.x - k * r * Math.sin(a0),
      y: p0.y + k * r * Math.cos(a0),
    };
    p1.handleIn = {
      x: p1.x + k * r * Math.sin(a1),
      y: p1.y - k * r * Math.cos(a1),
    };
  }

  return anchors;
}

export function arcThroughThreePoints(
  start: PenPoint,
  through: PenPoint,
  end: PenPoint,
): {
  cx: number;
  cy: number;
  r: number;
  startAngle: number;
  endAngle: number;
  sweepDeg: number;
  anchors: PenAnchor[];
} | null {
  // Solve in coordinates relative to the start so small arcs far from the canvas origin
  // are not computed by subtracting nearly equal squared world coordinates.
  const bx = through.x - start.x;
  const by = through.y - start.y;
  const cx = end.x - start.x;
  const cy = end.y - start.y;
  const denom = 2 * (bx * cy - by * cx);
  if (Math.abs(denom) < EPS) return null;

  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (b2 * cy - c2 * by) / denom;
  const uy = (bx * c2 - cx * b2) / denom;
  const r = Math.hypot(ux, uy);
  if (!Number.isFinite(r) || r < 1e-3 || r > 1e6) return null;

  const twoPi = Math.PI * 2;
  const aStart = Math.atan2(-uy, -ux);
  const aThrough = Math.atan2(by - uy, bx - ux);
  const aEnd = Math.atan2(cy - uy, cx - ux);

  const ccwThrough = (((aThrough - aStart) % twoPi) + twoPi) % twoPi;
  const ccwEnd = (((aEnd - aStart) % twoPi) + twoPi) % twoPi;

  const endAngle = ccwThrough < ccwEnd ? aStart + ccwEnd : aStart - (twoPi - ccwEnd);
  const center = { x: start.x + ux, y: start.y + uy };
  const anchors = circularArcToCubicBeziers(center.x, center.y, r, aStart, endAngle);
  if (anchors.length >= 2) {
    anchors[0]!.x = start.x;
    anchors[0]!.y = start.y;
    const last = anchors[anchors.length - 1]!;
    last.x = end.x;
    last.y = end.y;
  }

  return {
    cx: center.x,
    cy: center.y,
    r,
    startAngle: aStart,
    endAngle,
    sweepDeg: (endAngle - aStart) * RAD_TO_DEG,
    anchors,
  };
}

// ─── Geometric Corner Rounding / Fillets ─────────────────────────────────────

function hasHandle(anchor: PenAnchor, which: "handleIn" | "handleOut"): boolean {
  const h = anchor[which];
  return Boolean(h && !samePoint(h, anchor));
}

export function expandCornerFillets(
  anchors: readonly PenAnchor[],
  closed: boolean,
): PenAnchor[] {
  const n = anchors.length;
  if (n < 3) return anchors.map((a) => ({ ...a }));

  const out: PenAnchor[] = [];

  for (let i = 0; i < n; i += 1) {
    const curr = anchors[i]!;
    const canFillet =
      (closed || (i > 0 && i < n - 1)) &&
      typeof curr.cornerRadius === "number" &&
      Number.isFinite(curr.cornerRadius) &&
      curr.cornerRadius > 0 &&
      !hasHandle(curr, "handleIn") &&
      !hasHandle(curr, "handleOut");

    if (!canFillet) {
      out.push({ ...curr });
      continue;
    }

    const prev = anchors[(i - 1 + n) % n]!;
    const next = anchors[(i + 1) % n]!;

    // Both incoming and outgoing segments must be straight lines for an exact circular fillet
    if (hasHandle(prev, "handleOut") || hasHandle(next, "handleIn")) {
      out.push({ ...curr });
      continue;
    }

    const vInX = prev.x - curr.x;
    const vInY = prev.y - curr.y;
    const vOutX = next.x - curr.x;
    const vOutY = next.y - curr.y;
    const lenIn = Math.hypot(vInX, vInY);
    const lenOut = Math.hypot(vOutX, vOutY);
    if (lenIn < 1e-4 || lenOut < 1e-4) {
      out.push({ ...curr });
      continue;
    }

    const uInX = vInX / lenIn;
    const uInY = vInY / lenIn;
    const uOutX = vOutX / lenOut;
    const uOutY = vOutY / lenOut;

    const dot = Math.max(-1, Math.min(1, uInX * uOutX + uInY * uOutY));
    const interiorAngle = Math.acos(dot);
    if (interiorAngle < 1e-3 || Math.abs(Math.PI - interiorAngle) < 1e-3) {
      out.push({ ...curr });
      continue;
    }

    const tanHalf = Math.tan(interiorAngle * 0.5);
    if (tanHalf < 1e-6) {
      out.push({ ...curr });
      continue;
    }

    const rawOffset = curr.cornerRadius! / tanHalf;
    // Clamp offset to at most half of each adjacent edge so neighboring fillets can never overlap
    const offset = Math.min(rawOffset, lenIn * 0.5, lenOut * 0.5);
    const effR = offset * tanHalf;
    const turnAngle = Math.PI - interiorAngle;
    const handleLen = (4 / 3) * Math.tan(turnAngle / 4) * effR;

    const tIn: PenPoint = {
      x: curr.x + uInX * offset,
      y: curr.y + uInY * offset,
    };
    const tOut: PenPoint = {
      x: curr.x + uOutX * offset,
      y: curr.y + uOutY * offset,
    };

    const c1: PenPoint = {
      x: tIn.x - uInX * handleLen,
      y: tIn.y - uInY * handleLen,
    };
    const c2: PenPoint = {
      x: tOut.x - uOutX * handleLen,
      y: tOut.y - uOutY * handleLen,
    };

    out.push(
      { x: tIn.x, y: tIn.y, handleOut: c1, mode: "smooth" },
      { x: tOut.x, y: tOut.y, handleIn: c2, mode: "smooth" },
    );
  }

  return out;
}

// ─── Cubic Bezier Evaluation, Hit Testing & Direct Segment Bending ───────────

export function evalCubicBezier(
  p0: PenPoint,
  p1: PenPoint,
  p2: PenPoint,
  p3: PenPoint,
  t: number,
): PenPoint {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const b0 = mt2 * mt;
  const b1 = 3 * mt2 * t;
  const b2 = 3 * mt * t2;
  const b3 = t2 * t;
  return {
    x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
  };
}

export function sampleCubicBounds(
  p0: PenPoint,
  p1: PenPoint,
  p2: PenPoint,
  p3: PenPoint,
  steps = 16,
): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Math.min(p0.x, p3.x);
  let minY = Math.min(p0.y, p3.y);
  let maxX = Math.max(p0.x, p3.x);
  let maxY = Math.max(p0.y, p3.y);

  const count = Math.max(2, steps);
  for (let i = 1; i < count; i += 1) {
    const pt = evalCubicBezier(p0, p1, p2, p3, i / count);
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  return { minX, minY, maxX, maxY };
}

export function findNearestSegment(
  pt: PenPoint,
  anchors: readonly PenAnchor[],
  closed: boolean,
  maxDist: number,
): { segmentIndex: number; t: number; point: PenPoint; dist: number } | null {
  const n = anchors.length;
  if (n < 2) return null;

  const segCount = closed ? n : n - 1;
  let best: { segmentIndex: number; t: number; point: PenPoint; dist: number } | null = null;

  for (let i = 0; i < segCount; i += 1) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % n]!;
    const hasOut = hasHandle(a, "handleOut");
    const hasIn = hasHandle(b, "handleIn");

    if (!hasOut && !hasIn) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq < 1e-12 ? 0 : Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
      const proj = { x: a.x + t * dx, y: a.y + t * dy };
      const dist = distance(pt, proj);
      if (dist <= maxDist && (!best || dist < best.dist)) {
        best = { segmentIndex: i, t, point: proj, dist };
      }
      continue;
    }

    const c1 = hasOut ? a.handleOut! : a;
    const c2 = hasIn ? b.handleIn! : b;
    const samples = 24;
    let bestT = 0;
    let bestPt = a;
    let bestSegDist = Infinity;

    for (let s = 0; s <= samples; s += 1) {
      const t = s / samples;
      const samplePt = evalCubicBezier(a, c1, c2, b, t);
      const d = distance(pt, samplePt);
      if (d < bestSegDist) {
        bestSegDist = d;
        bestT = t;
        bestPt = samplePt;
      }
    }

    // Refine around bestT with binary-like narrowing
    let step = 0.5 / samples;
    for (let iter = 0; iter < 5; iter += 1) {
      const tL = Math.max(0, bestT - step);
      const tR = Math.min(1, bestT + step);
      const ptL = evalCubicBezier(a, c1, c2, b, tL);
      const ptR = evalCubicBezier(a, c1, c2, b, tR);
      const dL = distance(pt, ptL);
      const dR = distance(pt, ptR);
      if (dL < bestSegDist) {
        bestSegDist = dL;
        bestT = tL;
        bestPt = ptL;
      } else if (dR < bestSegDist) {
        bestSegDist = dR;
        bestT = tR;
        bestPt = ptR;
      }
      step *= 0.5;
    }

    if (bestSegDist <= maxDist && (!best || bestSegDist < best.dist)) {
      best = { segmentIndex: i, t: bestT, point: bestPt, dist: bestSegDist };
    }
  }

  return best;
}

export function bendBezierSegment(
  a: PenAnchor,
  b: PenAnchor,
  t: number,
  targetPt: PenPoint,
): { nextA: PenAnchor; nextB: PenAnchor } {
  if (t <= EPS || t >= 1 - EPS) return { nextA: { ...a }, nextB: { ...b } };
  const tc = t;
  const outHandle = hasHandle(a, "handleOut") ? a.handleOut : undefined;
  const inHandle = hasHandle(b, "handleIn") ? b.handleIn : undefined;
  // A straight segment is hit-tested linearly. An existing cubic with a handle on
  // only one endpoint uses the opposite anchor itself as its missing control point.
  const straight = !outHandle && !inHandle;
  const c1 = outHandle ?? (straight ? lerpPoint(a, b, 1 / 3) : a);
  const c2 = inHandle ?? (straight ? lerpPoint(a, b, 2 / 3) : b);

  const current = evalCubicBezier(a, c1, c2, b, tc);
  const dx = targetPt.x - current.x;
  const dy = targetPt.y - current.y;

  const mt = 1 - tc;
  const b1 = 3 * mt * mt * tc;
  const b2 = 3 * mt * tc * tc;
  const denom = b1 * b1 + b2 * b2;

  const scale1 = denom > 1e-12 ? b1 / denom : 0;
  const scale2 = denom > 1e-12 ? b2 / denom : 0;

  const nextC1: PenPoint = {
    x: c1.x + dx * scale1,
    y: c1.y + dy * scale1,
  };
  const nextC2: PenPoint = {
    x: c2.x + dx * scale2,
    y: c2.y + dy * scale2,
  };

  return {
    nextA: { ...a, handleOut: nextC1 },
    nextB: { ...b, handleIn: nextC2 },
  };
}

// ─── Mirror Symmetry ─────────────────────────────────────────────────────────

export function mirrorPointAcrossAxis(
  pt: PenPoint,
  origin: PenPoint,
  axisAngleDeg: number,
): PenPoint {
  const rad = axisAngleDeg * DEG_TO_RAD;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = pt.x - origin.x;
  const vy = pt.y - origin.y;
  const proj = vx * ux + vy * uy;
  return {
    x: origin.x + 2 * proj * ux - vx,
    y: origin.y + 2 * proj * uy - vy,
  };
}

function mirrorAnchorSequence(
  anchors: readonly PenAnchor[],
  origin: PenPoint,
  axisAngleDeg: number,
): PenAnchor[] {
  const reversed: PenAnchor[] = [];
  for (let i = anchors.length - 1; i >= 0; i -= 1) {
    const a = anchors[i]!;
    const mirroredPt = mirrorPointAcrossAxis(a, origin, axisAngleDeg);
    const nextAnchor: PenAnchor = {
      x: mirroredPt.x,
      y: mirroredPt.y,
    };
    // Reversing contour swaps incoming/outgoing handles so reflected winding stays consistent
    if (a.handleOut) {
      nextAnchor.handleIn = mirrorPointAcrossAxis(a.handleOut, origin, axisAngleDeg);
    }
    if (a.handleIn) {
      nextAnchor.handleOut = mirrorPointAcrossAxis(a.handleIn, origin, axisAngleDeg);
    }
    if (a.cornerRadius !== undefined) {
      nextAnchor.cornerRadius = a.cornerRadius;
    }
    if (a.mode !== undefined) {
      nextAnchor.mode = a.mode;
    }
    reversed.push(nextAnchor);
  }
  return reversed;
}

export function mirrorVectorPath(path: VectorPath, symmetry: VectorSymmetry): VectorPath {
  return {
    ...path,
    id: `${path.id}-mirror`,
    anchors: mirrorAnchorSequence(path.anchors, symmetry.origin, symmetry.axisAngleDeg),
    ...(path.holes
      ? {
          holes: path.holes.map((hole) =>
            mirrorAnchorSequence(hole, symmetry.origin, symmetry.axisAngleDeg),
          ),
        }
      : {}),
    style: { ...path.style },
  };
}
