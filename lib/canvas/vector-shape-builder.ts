/**
 * Pure TypeScript 2D planar arrangement & deterministic Shape Builder for Studio OS.
 *
 * Zero React or DOM dependencies. Computes exact atomic regions (faces) formed by
 * overlapping construction guides and vector paths, supports point hit-testing,
 * and unites selected faces by canceling shared interior half-edges, simplifying
 * contours, and fitting smooth cubic Bezier curves while preserving sharp corners.
 */

import type {
  ConstructionGuide,
  PenAnchor,
  PenPoint,
  VectorPath,
  VectorStyle,
} from "./vector-types";
import {
  distance,
  evalCubicBezier,
  expandCornerFillets,
  fitAutoCurveHandles,
  guideToSegments,
} from "./vector-geometry";

export type ShapeBuilderFace = {
  id: string;
  polygon: PenPoint[];
  /** Optional interior hole polygons (oriented opposite to `polygon`) for disjoint nested regions (e.g. rings). */
  holes?: PenPoint[][];
  area: number;
  centroid: PenPoint;
  pathD: string;
};

export type ShapeBuilderArrangement = {
  faces: ShapeBuilderFace[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
};

type RawSegment = {
  a: PenPoint;
  b: PenPoint;
};

const EPS = 1e-6;
const WELD_EPS = 0.05;
const MIN_FACE_AREA = 4;

// ─── Formatting & Polygon Primitives ─────────────────────────────────────────

function fmt(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return Number.isFinite(rounded) ? String(rounded) : "0";
}

function polygonToSubpathD(pts: readonly PenPoint[]): string {
  if (pts.length < 3) return "";
  const parts: string[] = [`M ${fmt(pts[0]!.x)} ${fmt(pts[0]!.y)}`];
  for (let i = 1; i < pts.length; i += 1) {
    parts.push(`L ${fmt(pts[i]!.x)} ${fmt(pts[i]!.y)}`);
  }
  parts.push("Z");
  return parts.join(" ");
}

function faceToPathD(polygon: readonly PenPoint[], holes?: readonly PenPoint[][]): string {
  const parts = [polygonToSubpathD(polygon)];
  if (holes) {
    for (const hole of holes) {
      const hd = polygonToSubpathD(hole);
      if (hd) parts.push(hd);
    }
  }
  return parts.filter(Boolean).join(" ");
}

/**
 * Signed shoelace area in screen coordinates (+x right, +y down).
 * Positive = visually clockwise, Negative = visually counter-clockwise.
 */
function signedPolygonArea(pts: readonly PenPoint[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

export function pointInPolygon(pt: PenPoint, polygon: readonly PenPoint[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    const intersects =
      a.y > pt.y !== b.y > pt.y &&
      pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y + 1e-18) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInFace(pt: PenPoint, polygon: readonly PenPoint[], holes?: readonly PenPoint[][]): boolean {
  if (!pointInPolygon(pt, polygon)) return false;
  if (holes) {
    for (const hole of holes) {
      if (pointInPolygon(pt, hole)) return false;
    }
  }
  return true;
}

function computePolygonCentroid(pts: readonly PenPoint[]): PenPoint {
  const n = pts.length;
  if (n === 0) return { x: 0, y: 0 };
  let areaSum = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const cross = a.x * b.y - b.x * a.y;
    areaSum += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(areaSum) < 1e-6) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  const inv = 1 / (3 * areaSum);
  return { x: cx * inv, y: cy * inv };
}

/**
 * Computes a point guaranteed to lie strictly inside `polygon` (and outside any `holes`).
 * Uses the geometric centroid when valid, falling back to the midpoint of the widest
 * interior horizontal scanline chord (handles concave shapes, crescents, and rings).
 */
function computeInteriorCentroid(
  polygon: readonly PenPoint[],
  holes?: readonly PenPoint[][],
): PenPoint {
  const raw = computePolygonCentroid(polygon);
  if (pointInFace(raw, polygon, holes)) {
    return raw;
  }

  let minY = Infinity;
  let maxY = -Infinity;
  const ySet: number[] = [];
  for (const p of polygon) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    ySet.push(p.y);
  }
  if (holes) {
    for (const h of holes) {
      for (const p of h) ySet.push(p.y);
    }
  }
  ySet.sort((a, b) => a - b);

  const scanYs: number[] = [];
  for (let i = 0; i < ySet.length - 1; i += 1) {
    if (ySet[i + 1]! - ySet[i]! > 0.5) {
      scanYs.push((ySet[i]! + ySet[i + 1]!) * 0.5);
    }
  }
  for (let k = 1; k <= 9; k += 1) {
    scanYs.push(minY + ((maxY - minY) * k) / 10);
  }

  const rings: Array<readonly PenPoint[]> = [polygon, ...(holes ?? [])];
  let bestPt = raw;
  let bestSpan = -1;

  for (const sy of scanYs) {
    const xs: number[] = [];
    for (const ring of rings) {
      const m = ring.length;
      for (let i = 0; i < m; i += 1) {
        const a = ring[i]!;
        const b = ring[(i + 1) % m]!;
        if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy)) {
          const t = (sy - a.y) / (b.y - a.y);
          xs.push(a.x + t * (b.x - a.x));
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const x0 = xs[i]!;
      const x1 = xs[i + 1]!;
      const span = x1 - x0;
      if (span > bestSpan) {
        const candidate = { x: (x0 + x1) * 0.5, y: sy };
        if (pointInFace(candidate, polygon, holes)) {
          bestSpan = span;
          bestPt = candidate;
        }
      }
    }
  }

  return bestPt;
}

// ─── Spatial Vertex Welder ───────────────────────────────────────────────────

class VertexWelder {
  private vertices: PenPoint[] = [];
  private buckets = new Map<string, number[]>();
  private readonly cellSize: number;
  private readonly tol: number;

  constructor(tol = WELD_EPS) {
    this.tol = tol;
    this.cellSize = Math.max(tol * 2, 0.1);
  }

  private cellKey(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  add(pt: PenPoint): number {
    const cx = Math.floor(pt.x / this.cellSize);
    const cy = Math.floor(pt.y / this.cellSize);

    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const list = this.buckets.get(this.cellKey(cx + dx, cy + dy));
        if (!list) continue;
        for (const id of list) {
          const existing = this.vertices[id]!;
          if (Math.hypot(existing.x - pt.x, existing.y - pt.y) <= this.tol) {
            return id;
          }
        }
      }
    }

    const id = this.vertices.length;
    this.vertices.push({ x: pt.x, y: pt.y });
    const key = this.cellKey(cx, cy);
    const bucket = this.buckets.get(key);
    if (bucket) {
      bucket.push(id);
    } else {
      this.buckets.set(key, [id]);
    }
    return id;
  }

  get all(): readonly PenPoint[] {
    return this.vertices;
  }
}

// ─── Guide & Path Segment Extraction ─────────────────────────────────────────

function clipInfiniteLineToBox(
  a: PenPoint,
  b: PenPoint,
  box: { minX: number; minY: number; maxX: number; maxY: number },
): RawSegment | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.hypot(dx, dy) < EPS) return null;

  const hits: PenPoint[] = [];
  const addIfInRange = (x: number, y: number) => {
    if (
      x >= box.minX - 1e-4 &&
      x <= box.maxX + 1e-4 &&
      y >= box.minY - 1e-4 &&
      y <= box.maxY + 1e-4
    ) {
      for (const h of hits) {
        if (Math.hypot(h.x - x, h.y - y) < 1e-3) return;
      }
      hits.push({ x, y });
    }
  };

  if (Math.abs(dx) > 1e-9) {
    const tL = (box.minX - a.x) / dx;
    addIfInRange(box.minX, a.y + tL * dy);
    const tR = (box.maxX - a.x) / dx;
    addIfInRange(box.maxX, a.y + tR * dy);
  }
  if (Math.abs(dy) > 1e-9) {
    const tT = (box.minY - a.y) / dy;
    addIfInRange(a.x + tT * dx, box.minY);
    const tB = (box.maxY - a.y) / dy;
    addIfInRange(a.x + tB * dx, box.maxY);
  }

  if (hits.length < 2) return null;
  return { a: hits[0]!, b: hits[1]! };
}

function samePointLocal(a: PenPoint, b: PenPoint): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
}

function extractArrangementSegments(
  guides: readonly ConstructionGuide[],
  paths: readonly VectorPath[],
  curveSteps: number,
): { segments: RawSegment[]; bounds: { minX: number; minY: number; maxX: number; maxY: number } | null } {
  const finiteSegments: RawSegment[] = [];
  const infiniteLines: Array<{ a: PenPoint; b: PenPoint }> = [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includePt = (p: PenPoint) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };

  const pushSegment = (a: PenPoint, b: PenPoint) => {
    if (distance(a, b) < 1e-3) return;
    includePt(a);
    includePt(b);
    finiteSegments.push({ a, b });
  };

  const circleSteps = Math.max(16, Math.round(curveSteps));
  const bezierSteps = Math.max(10, Math.round(curveSteps / 2));

  for (const guide of guides) {
    if (guide.kind === "circle") {
      if (!Number.isFinite(guide.r) || guide.r <= 0) continue;
      const step = (Math.PI * 2) / circleSteps;
      let prev: PenPoint = { x: guide.cx + guide.r, y: guide.cy };
      for (let i = 1; i <= circleSteps; i += 1) {
        const angle = i === circleSteps ? 0 : i * step;
        const next: PenPoint = {
          x: guide.cx + Math.cos(angle) * guide.r,
          y: guide.cy + Math.sin(angle) * guide.r,
        };
        pushSegment(prev, next);
        prev = next;
      }
    } else {
      const segs = guideToSegments(guide);
      for (const seg of segs) {
        if (seg.infinite) {
          infiniteLines.push({ a: seg.a, b: seg.b });
        } else {
          pushSegment(seg.a, seg.b);
        }
      }
    }
  }

  const addAnchorLoop = (anchors: readonly PenAnchor[], closed: boolean) => {
    if (anchors.length < 2) return;
    const expanded = expandCornerFillets(anchors, closed);
    const segCount = closed ? expanded.length : expanded.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = expanded[i]!;
      const b = expanded[(i + 1) % expanded.length]!;
      const hasOut = Boolean(a.handleOut && !samePointLocal(a.handleOut, a));
      const hasIn = Boolean(b.handleIn && !samePointLocal(b.handleIn, b));
      if (!hasOut && !hasIn) {
        pushSegment(a, b);
      } else {
        const c1 = hasOut ? a.handleOut! : a;
        const c2 = hasIn ? b.handleIn! : b;
        let prev: PenPoint = a;
        for (let s = 1; s <= bezierSteps; s += 1) {
          const next = evalCubicBezier(a, c1, c2, b, s / bezierSteps);
          pushSegment(prev, next);
          prev = next;
        }
      }
    }
  };

  for (const path of paths) {
    addAnchorLoop(path.anchors, path.closed);
    if (path.holes) {
      for (const hole of path.holes) {
        addAnchorLoop(hole, true);
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return { segments: [], bounds: null };
  }

  const bounds = { minX, minY, maxX, maxY };
  const span = Math.max(maxX - minX, maxY - minY, 100);
  const pad = span * 0.2;
  const clipBox = {
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
  };

  for (const inf of infiniteLines) {
    const clipped = clipInfiniteLineToBox(inf.a, inf.b, clipBox);
    if (clipped) {
      finiteSegments.push(clipped);
    }
  }

  return { segments: finiteSegments, bounds };
}

// ─── Planar Subdivision & Minimal Face Extraction ────────────────────────────

export function buildShapeArrangement(
  guides: readonly ConstructionGuide[],
  paths: readonly VectorPath[],
  curveSteps = 48,
): ShapeBuilderArrangement {
  const { segments, bounds } = extractArrangementSegments(guides, paths, curveSteps);
  if (segments.length < 3 || !bounds) {
    return { faces: [], bounds };
  }

  const segCount = segments.length;
  const splitParams: number[][] = Array.from({ length: segCount }, () => [0, 1]);

  // Precompute segment AABBs for fast pairwise culling
  const segMinX = new Float64Array(segCount);
  const segMinY = new Float64Array(segCount);
  const segMaxX = new Float64Array(segCount);
  const segMaxY = new Float64Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    const s = segments[i]!;
    segMinX[i] = Math.min(s.a.x, s.b.x) - 0.1;
    segMinY[i] = Math.min(s.a.y, s.b.y) - 0.1;
    segMaxX[i] = Math.max(s.a.x, s.b.x) + 0.1;
    segMaxY[i] = Math.max(s.a.y, s.b.y) + 0.1;
  }

  // Pairwise segment intersections (proper + collinear overlap)
  for (let i = 0; i < segCount; i += 1) {
    const s1 = segments[i]!;
    const d1x = s1.b.x - s1.a.x;
    const d1y = s1.b.y - s1.a.y;
    const len1Sq = d1x * d1x + d1y * d1y;
    if (len1Sq < 1e-9) continue;

    for (let j = i + 1; j < segCount; j += 1) {
      if (
        segMaxX[i]! < segMinX[j]! ||
        segMaxX[j]! < segMinX[i]! ||
        segMaxY[i]! < segMinY[j]! ||
        segMaxY[j]! < segMinY[i]!
      ) {
        continue;
      }

      const s2 = segments[j]!;
      const d2x = s2.b.x - s2.a.x;
      const d2y = s2.b.y - s2.a.y;
      const denom = d1x * d2y - d1y * d2x;
      const rx = s2.a.x - s1.a.x;
      const ry = s2.a.y - s1.a.y;

      if (Math.abs(denom) > 1e-9) {
        const t = (rx * d2y - ry * d2x) / denom;
        const u = (rx * d1y - ry * d1x) / denom;
        if (t >= -1e-5 && t <= 1 + 1e-5 && u >= -1e-5 && u <= 1 + 1e-5) {
          splitParams[i]!.push(Math.max(0, Math.min(1, t)));
          splitParams[j]!.push(Math.max(0, Math.min(1, u)));
        }
      } else {
        // Collinear check: distance from s2.a to line s1
        const len1 = Math.sqrt(len1Sq);
        const perpDist = Math.abs(rx * d1y - ry * d1x) / len1;
        if (perpDist <= WELD_EPS) {
          const tA = (rx * d1x + ry * d1y) / len1Sq;
          const tB = ((s2.b.x - s1.a.x) * d1x + (s2.b.y - s1.a.y) * d1y) / len1Sq;
          if (tA > 1e-5 && tA < 1 - 1e-5) splitParams[i]!.push(tA);
          if (tB > 1e-5 && tB < 1 - 1e-5) splitParams[i]!.push(tB);

          const len2Sq = d2x * d2x + d2y * d2y;
          if (len2Sq > 1e-9) {
            const uA = ((s1.a.x - s2.a.x) * d2x + (s1.a.y - s2.a.y) * d2y) / len2Sq;
            const uB = ((s1.b.x - s2.a.x) * d2x + (s1.b.y - s2.a.y) * d2y) / len2Sq;
            if (uA > 1e-5 && uA < 1 - 1e-5) splitParams[j]!.push(uA);
            if (uB > 1e-5 && uB < 1 - 1e-5) splitParams[j]!.push(uB);
          }
        }
      }
    }
  }

  // Split segments, weld vertices, and deduplicate undirected edges
  const welder = new VertexWelder(WELD_EPS);
  const edgeKeys = new Set<string>();
  const undirectedEdges: Array<[number, number]> = [];

  for (let i = 0; i < segCount; i += 1) {
    const s = segments[i]!;
    const params = splitParams[i]!;
    params.sort((a, b) => a - b);

    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    let prevT = params[0]!;
    let prevV = welder.add({ x: s.a.x + prevT * dx, y: s.a.y + prevT * dy });

    for (let k = 1; k < params.length; k += 1) {
      const t = params[k]!;
      if (t - prevT < 1e-6) continue;
      const pt = { x: s.a.x + t * dx, y: s.a.y + t * dy };
      const nextV = welder.add(pt);
      if (nextV !== prevV) {
        const a = Math.min(prevV, nextV);
        const b = Math.max(prevV, nextV);
        const key = `${a}:${b}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          undirectedEdges.push([a, b]);
        }
        prevV = nextV;
      }
      prevT = t;
    }
  }

  const verts = welder.all;
  const vertCount = verts.length;
  if (undirectedEdges.length < 3 || vertCount < 3) {
    return { faces: [], bounds };
  }

  // Iteratively prune dangling degree-1 vertices (e.g. tails of axis/line guides)
  const adj: Array<Set<number>> = Array.from({ length: vertCount }, () => new Set<number>());
  for (const [u, v] of undirectedEdges) {
    adj[u]!.add(v);
    adj[v]!.add(u);
  }
  const pruneQueue: number[] = [];
  for (let v = 0; v < vertCount; v += 1) {
    if (adj[v]!.size === 1) pruneQueue.push(v);
  }
  while (pruneQueue.length > 0) {
    const v = pruneQueue.pop()!;
    if (adj[v]!.size !== 1) continue;
    const [nbr] = adj[v]!;
    adj[v]!.clear();
    if (nbr !== undefined) {
      adj[nbr]!.delete(v);
      if (adj[nbr]!.size === 1) {
        pruneQueue.push(nbr);
      }
    }
  }

  // Build directed half-edges from remaining cyclic edges
  type HalfEdge = {
    id: number;
    from: number;
    to: number;
    twin: number;
    angle: number;
  };
  const halfEdges: HalfEdge[] = [];
  const outgoing: number[][] = Array.from({ length: vertCount }, () => []);

  for (const [u, v] of undirectedEdges) {
    if (!adj[u]!.has(v)) continue;
    const pu = verts[u]!;
    const pv = verts[v]!;
    const id1 = halfEdges.length;
    const id2 = id1 + 1;
    halfEdges.push(
      { id: id1, from: u, to: v, twin: id2, angle: Math.atan2(pv.y - pu.y, pv.x - pu.x) },
      { id: id2, from: v, to: u, twin: id1, angle: Math.atan2(pu.y - pv.y, pu.x - pv.x) },
    );
    outgoing[u]!.push(id1);
    outgoing[v]!.push(id2);
  }

  if (halfEdges.length === 0) {
    return { faces: [], bounds };
  }

  // Sort outgoing half-edges at each vertex by ascending angle (-PI, PI]
  const outIndexByEdge = new Int32Array(halfEdges.length);
  for (let v = 0; v < vertCount; v += 1) {
    const list = outgoing[v]!;
    list.sort((a, b) => halfEdges[a]!.angle - halfEdges[b]!.angle);
    for (let idx = 0; idx < list.length; idx += 1) {
      outIndexByEdge[list[idx]!] = idx;
    }
  }

  // Walk minimal CW faces (positive signed area in screen coords)
  const visited = new Uint8Array(halfEdges.length);
  const rawFaces: Array<{ polygon: PenPoint[]; area: number }> = [];

  for (let startId = 0; startId < halfEdges.length; startId += 1) {
    if (visited[startId]) continue;

    const poly: PenPoint[] = [];
    let currId = startId;
    let closedCycle = false;
    const maxSteps = halfEdges.length + 2;

    for (let step = 0; step < maxSteps; step += 1) {
      if (visited[currId]) break;
      visited[currId] = 1;
      const he = halfEdges[currId]!;
      poly.push(verts[he.from]!);

      const outAtDest = outgoing[he.to]!;
      const deg = outAtDest.length;
      if (deg === 0) break;

      const twinPos = outIndexByEdge[he.twin]!;
      const nextId = outAtDest[(twinPos - 1 + deg) % deg]!;
      if (nextId === startId) {
        closedCycle = true;
        break;
      }
      currId = nextId;
    }

    if (!closedCycle || poly.length < 3) continue;
    const area = signedPolygonArea(poly);
    if (area > MIN_FACE_AREA) {
      rawFaces.push({ polygon: poly, area });
    }
  }

  // Detect disjoint nested containment (e.g. concentric circles / rings) so atomic regions
  // punch out immediate interior faces as holes rather than overlapping them.
  rawFaces.sort((a, b) => a.area - b.area);
  const rawCentroids = rawFaces.map((f) => computeInteriorCentroid(f.polygon));
  const holeLists: PenPoint[][][] = rawFaces.map(() => []);
  const netAreas = rawFaces.map((f) => f.area);

  for (let i = 0; i < rawFaces.length; i += 1) {
    const inner = rawFaces[i]!;
    const innerProbe = rawCentroids[i]!;
    // Find smallest enclosing face j > i (sorted by area ascending)
    for (let j = i + 1; j < rawFaces.length; j += 1) {
      const outer = rawFaces[j]!;
      if (outer.area <= inner.area + 1) continue;
      if (pointInPolygon(innerProbe, outer.polygon)) {
        // Store hole in CCW orientation (reversed from CW inner polygon) so edge cancellation
        // works seamlessly when uniting ring + center!
        holeLists[j]!.push([...inner.polygon].reverse());
        netAreas[j] = Math.max(0, netAreas[j]! - inner.area);
        break;
      }
    }
  }

  const faces: ShapeBuilderFace[] = [];
  for (let i = 0; i < rawFaces.length; i += 1) {
    const netArea = netAreas[i]!;
    if (netArea <= MIN_FACE_AREA) continue;
    const polygon = rawFaces[i]!.polygon;
    const holes = holeLists[i]!.length > 0 ? holeLists[i]! : undefined;
    const centroid = computeInteriorCentroid(polygon, holes);
    faces.push({
      id: `face-${faces.length}`,
      polygon,
      ...(holes ? { holes } : {}),
      area: netArea,
      centroid,
      pathD: faceToPathD(polygon, holes),
    });
  }

  // Deterministic ordering by centroid (top-to-bottom, left-to-right) with stable IDs
  faces.sort((a, b) => {
    const dy = Math.round(a.centroid.y - b.centroid.y);
    if (Math.abs(dy) > 4) return dy;
    return a.centroid.x - b.centroid.x;
  });
  for (let i = 0; i < faces.length; i += 1) {
    faces[i]!.id = `face-${i}`;
  }

  return { faces, bounds };
}

export function hitTestArrangementFace(
  arrangement: ShapeBuilderArrangement,
  pt: PenPoint,
): ShapeBuilderFace | null {
  let best: ShapeBuilderFace | null = null;
  for (const face of arrangement.faces) {
    if (!pointInFace(pt, face.polygon, face.holes)) continue;
    if (!best || face.area < best.area) {
      best = face;
    }
  }
  return best;
}

// ─── Face Merging, Contour Simplification & Curve Fitting ────────────────────

function perpDistToSegment(pt: PenPoint, a: PenPoint, b: PenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return distance(pt, a);
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

function rdpOpen(pts: readonly PenPoint[], epsilon: number): PenPoint[] {
  if (pts.length <= 2) return [...pts];
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  let maxDist = -1;
  let splitIdx = 0;

  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = perpDistToSegment(pts[i]!, first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }

  if (maxDist > epsilon) {
    const left = rdpOpen(pts.slice(0, splitIdx + 1), epsilon);
    const right = rdpOpen(pts.slice(splitIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function vertexTurnAngleDeg(prev: PenPoint, curr: PenPoint, next: PenPoint): number {
  const v1x = curr.x - prev.x;
  const v1y = curr.y - prev.y;
  const v2x = next.x - curr.x;
  const v2y = next.y - curr.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < EPS || l2 < EPS) return 0;
  const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return Math.acos(dot) * (180 / Math.PI);
}

function simplifyClosedPolygon(raw: readonly PenPoint[], epsilon = 0.35): PenPoint[] {
  // Remove near-duplicate consecutive vertices first
  const deduped: PenPoint[] = [];
  for (const pt of raw) {
    const prev = deduped[deduped.length - 1];
    if (!prev || distance(prev, pt) > 0.1) {
      deduped.push(pt);
    }
  }
  if (deduped.length > 1 && distance(deduped[0]!, deduped[deduped.length - 1]!) <= 0.1) {
    deduped.pop();
  }
  if (deduped.length <= 3) return deduped;

  // Rotate loop to start at the sharpest corner so RDP preserves crisp intersections
  let sharpestIdx = 0;
  let sharpestAngle = -1;
  for (let i = 0; i < deduped.length; i += 1) {
    const prev = deduped[(i - 1 + deduped.length) % deduped.length]!;
    const curr = deduped[i]!;
    const next = deduped[(i + 1) % deduped.length]!;
    const turn = vertexTurnAngleDeg(prev, curr, next);
    if (turn > sharpestAngle) {
      sharpestAngle = turn;
      sharpestIdx = i;
    }
  }

  const rotated: PenPoint[] = [];
  for (let i = 0; i < deduped.length; i += 1) {
    rotated.push(deduped[(sharpestIdx + i) % deduped.length]!);
  }
  // Close by repeating start point for RDP, then drop trailing duplicate
  const simplified = rdpOpen([...rotated, rotated[0]!], epsilon);
  if (simplified.length > 1) {
    simplified.pop();
  }
  return simplified.length >= 3 ? simplified : deduped;
}

function polygonLoopToFittedAnchors(loop: readonly PenPoint[]): PenAnchor[] {
  const simplified = simplifyClosedPolygon(loop, 0.35);
  const n = simplified.length;
  if (n < 3) {
    return simplified.map((p) => ({ x: p.x, y: p.y, mode: "corner" as const }));
  }

  const classified: PenAnchor[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = simplified[(i - 1 + n) % n]!;
    const curr = simplified[i]!;
    const next = simplified[(i + 1) % n]!;
    const turnDeg = vertexTurnAngleDeg(prev, curr, next);
    const lenIn = distance(prev, curr);
    const lenOut = distance(curr, next);
    const ratio = Math.max(lenIn, lenOut) / Math.max(1e-3, Math.min(lenIn, lenOut));

    // Preserve sharp intersections (> 22°) and straight-to-curve tangent breaks
    const isSharpCorner = turnDeg > 22 || turnDeg < 0.4 || (ratio > 2.8 && Math.max(lenIn, lenOut) > 35);
    classified.push({
      x: curr.x,
      y: curr.y,
      mode: isSharpCorner ? "corner" : "smooth",
    });
  }

  return fitAutoCurveHandles(classified, true, 0.5);
}

export function mergeShapeBuilderFaces(
  faces: readonly ShapeBuilderFace[],
  style: VectorStyle,
): VectorPath[] {
  if (faces.length === 0) return [];

  const welder = new VertexWelder(WELD_EPS);
  // Track directed boundary edges with multiplicity, canceling opposite pairs `(u -> v)` and `(v -> u)`
  const edgeCounts = new Map<string, number>();

  const addDirectedRing = (pts: readonly PenPoint[]) => {
    const m = pts.length;
    if (m < 3) return;
    const ids = pts.map((p) => welder.add(p));
    for (let i = 0; i < m; i += 1) {
      const u = ids[i]!;
      const v = ids[(i + 1) % m]!;
      if (u === v) continue;
      const revKey = `${v}:${u}`;
      const revCount = edgeCounts.get(revKey) ?? 0;
      if (revCount > 0) {
        if (revCount === 1) edgeCounts.delete(revKey);
        else edgeCounts.set(revKey, revCount - 1);
      } else {
        const fwdKey = `${u}:${v}`;
        edgeCounts.set(fwdKey, (edgeCounts.get(fwdKey) ?? 0) + 1);
      }
    }
  };

  for (const face of faces) {
    addDirectedRing(face.polygon);
    if (face.holes) {
      for (const hole of face.holes) {
        addDirectedRing(hole);
      }
    }
  }

  // Build remaining directed boundary edges list
  type DirEdge = { id: number; from: number; to: number; angle: number };
  const verts = welder.all;
  const dirEdges: DirEdge[] = [];
  const outByVert = new Map<number, number[]>();

  for (const [key, count] of edgeCounts.entries()) {
    const sep = key.indexOf(":");
    const u = Number(key.slice(0, sep));
    const v = Number(key.slice(sep + 1));
    const pu = verts[u]!;
    const pv = verts[v]!;
    const angle = Math.atan2(pv.y - pu.y, pv.x - pu.x);
    for (let c = 0; c < count; c += 1) {
      const id = dirEdges.length;
      dirEdges.push({ id, from: u, to: v, angle });
      const list = outByVert.get(u);
      if (list) list.push(id);
      else outByVert.set(u, [id]);
    }
  }

  if (dirEdges.length === 0) return [];

  // Chain remaining boundary half-edges into closed loops
  const used = new Uint8Array(dirEdges.length);
  const loops: Array<{ pts: PenPoint[]; area: number }> = [];

  for (let startId = 0; startId < dirEdges.length; startId += 1) {
    if (used[startId]) continue;

    const pts: PenPoint[] = [];
    let currId = startId;
    const startVert = dirEdges[startId]!.from;
    const maxSteps = dirEdges.length + 2;

    for (let step = 0; step < maxSteps; step += 1) {
      if (used[currId]) break;
      used[currId] = 1;
      const edge = dirEdges[currId]!;
      pts.push(verts[edge.from]!);

      if (edge.to === startVert) {
        break;
      }

      const candidates = (outByVert.get(edge.to) ?? []).filter((eid) => !used[eid]);
      if (candidates.length === 0) break;

      if (candidates.length === 1) {
        currId = candidates[0]!;
      } else {
        // Pinch vertex: pick outgoing edge with sharpest clockwise turn relative to incoming reverse
        const backAngle = Math.atan2(
          verts[edge.from]!.y - verts[edge.to]!.y,
          verts[edge.from]!.x - verts[edge.to]!.x,
        );
        let bestCand = candidates[0]!;
        let bestDelta = Infinity;
        for (const cid of candidates) {
          const candAngle = dirEdges[cid]!.angle;
          // Clockwise delta from backAngle in (0, 2*PI]
          let delta = backAngle - candAngle;
          while (delta <= 0) delta += Math.PI * 2;
          while (delta > Math.PI * 2) delta -= Math.PI * 2;
          if (delta < bestDelta) {
            bestDelta = delta;
            bestCand = cid;
          }
        }
        currId = bestCand;
      }
    }

    if (pts.length >= 3) {
      const area = signedPolygonArea(pts);
      if (Math.abs(area) > MIN_FACE_AREA) {
        loops.push({ pts, area });
      }
    }
  }

  // Separate outer contours (positive area) from interior holes (negative area)
  const outerLoops = loops.filter((l) => l.area > 0).sort((a, b) => a.area - b.area);
  const holeLoops = loops.filter((l) => l.area < 0);

  const holesByOuter: PenPoint[][][] = outerLoops.map(() => []);
  for (const hole of holeLoops) {
    const probe = computeInteriorCentroid(hole.pts);
    for (let i = 0; i < outerLoops.length; i += 1) {
      if (outerLoops[i]!.area > Math.abs(hole.area) && pointInPolygon(probe, outerLoops[i]!.pts)) {
        holesByOuter[i]!.push(hole.pts);
        break;
      }
    }
  }

  const mergedPaths: VectorPath[] = [];
  for (let i = 0; i < outerLoops.length; i += 1) {
    const outerAnchors = polygonLoopToFittedAnchors(outerLoops[i]!.pts);
    if (outerAnchors.length < 3) continue;
    const holes = holesByOuter[i]!
      .map((hPts) => polygonLoopToFittedAnchors(hPts))
      .filter((hAnchors) => hAnchors.length >= 3);

    mergedPaths.push({
      id: `merged-path-${i}-${Math.random().toString(36).slice(2, 7)}`,
      anchors: outerAnchors,
      closed: true,
      ...(holes.length > 0 ? { holes } : {}),
      style: {
        ...style,
        fillRule: holes.length > 0 ? "evenodd" : (style.fillRule ?? "evenodd"),
      },
    });
  }

  return mergedPaths;
}
