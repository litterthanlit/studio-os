/**
 * Proof gate — Geometric Vector Pen, Construction Guides, Shape Builder & Round-Trip SVG.
 *
 * Verifies:
 * 1. Analytical geometric intersections & tangents (`lib/canvas/vector-geometry.ts`).
 * 2. Priority-ordered geometric snapping (`snapPointWithGuides`).
 * 3. Auto-curve handle fitting, 3-point circular arcs, clamped corner fillets, and direct segment bending.
 * 4. Shape Builder planar arrangement, face hit-testing, boolean union, and concentric ring holes (`lib/canvas/vector-shape-builder.ts`).
 * 5. Round-trip persistence, non-printing construction guide isolation, HTML/TSX export purity,
 *    defensive `validateAndNormalizeDesignTree` handling, post-resize extraction, and legacy SVG fallback.
 * 6. UI surface rendering (`PenModeBar`, `VectorInspectorSection`) and design-token purity
 *    (zero `rounded-xl`, `rounded-lg`, or `backdrop-blur`).
 *
 * Run: npm run proof:vector-pen
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PenModeBar } from "../app/canvas-v1/components/PenModeBar";
import { VectorInspectorSection } from "../app/canvas-v1/components/inspector/VectorInspectorSection";
import type { DesignNode } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import {
  DEFAULT_VECTOR_STYLE,
  extractVectorDocumentFromFrame,
  isEditableVectorFrame,
  isVectorFrameItem,
  sanitizeVectorColor,
  updateVectorFrameItem,
  vectorDocumentToFrameItem,
  vectorDocumentToSvgElements,
} from "../lib/canvas/pen-path";
import { canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import { designNodeToCanvasItem } from "../lib/canvas/canvas-item-conversion";
import { sanitizeSvgElements } from "../lib/canvas/safe-svg";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type FrameItem,
} from "../lib/canvas/unified-canvas-state";
import {
  arcThroughThreePoints,
  bendBezierSegment,
  computeCircleTangentsFromPoint,
  computeGuideIntersections,
  distance,
  evalCubicBezier,
  expandCornerFillets,
  fitAutoCurveHandles,
  intersectCircleCircle,
  intersectLineCircle,
  intersectLineLine,
  snapPointWithGuides,
} from "../lib/canvas/vector-geometry";
import {
  buildShapeArrangement,
  createShapeBuilderPathHitTest,
  hitTestArrangementFace,
  mergeShapeBuilderFaces,
} from "../lib/canvas/vector-shape-builder";
import type {
  ConstructionGuide,
  PenAnchor,
  PenPoint,
  VectorDocumentData,
  VectorPath,
} from "../lib/canvas/vector-types";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function assertNear(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} (±${tol}), got ${actual}`,
  );
}

function assertPointNear(actual: PenPoint, expected: PenPoint, tol: number, label: string) {
  const d = distance(actual, expected);
  assert.ok(
    d <= tol,
    `${label}: expected (${expected.x}, ${expected.y}) ±${tol}, got (${actual.x}, ${actual.y}) [dist=${d}]`,
  );
}

function sampleClosedVectorPathArea(path: VectorPath, stepsPerSeg = 16): number {
  const expanded = expandCornerFillets(path.anchors, path.closed);
  const n = expanded.length;
  if (n < 3) return 0;

  const poly: PenPoint[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = expanded[i]!;
    const b = expanded[(i + 1) % n]!;
    const hasOut = Boolean(a.handleOut && distance(a.handleOut, a) > 0.01);
    const hasIn = Boolean(b.handleIn && distance(b.handleIn, b) > 0.01);
    if (!hasOut && !hasIn) {
      poly.push({ x: a.x, y: a.y });
    } else {
      const c1 = hasOut ? a.handleOut! : a;
      const c2 = hasIn ? b.handleIn! : b;
      for (let s = 0; s < stepsPerSeg; s += 1) {
        poly.push(evalCubicBezier(a, c1, c2, b, s / stepsPerSeg));
      }
    }
  }

  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const p0 = poly[i]!;
    const p1 = poly[(i + 1) % poly.length]!;
    sum += p0.x * p1.y - p1.x * p0.y;
  }
  return Math.abs(sum) * 0.5;
}

async function main() {
  // 1. Analytical Geometric Intersections & Tangents
  {
    const cross = intersectLineLine(
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    );
    assert.ok(cross, "crossing diagonals must intersect");
    assertPointNear(cross, { x: 50, y: 50 }, 1e-4, "diagonal intersection");

    const parallel = intersectLineLine(
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 40 },
      { x: 100, y: 40 },
    );
    assert.equal(parallel, null, "parallel lines must return null");

    const lcHits = intersectLineCircle(
      { x: 0, y: 100 },
      { x: 200, y: 100 },
      { x: 100, y: 100 },
      50,
    ).sort((a, b) => a.x - b.x);
    assert.equal(lcHits.length, 2, "horizontal diameter must hit circle twice");
    assertPointNear(lcHits[0]!, { x: 50, y: 100 }, 1e-4, "left diameter intersection");
    assertPointNear(lcHits[1]!, { x: 150, y: 100 }, 1e-4, "right diameter intersection");

    const ccHits = intersectCircleCircle(
      { x: 100, y: 100 },
      60,
      { x: 160, y: 100 },
      60,
    ).sort((a, b) => a.y - b.y);
    const expectedH = Math.sqrt(60 * 60 - 30 * 30);
    assert.equal(ccHits.length, 2, "overlapping circles must intersect at two points");
    assertPointNear(ccHits[0]!, { x: 130, y: 100 - expectedH }, 1e-4, "top circle-circle hit");
    assertPointNear(ccHits[1]!, { x: 130, y: 100 + expectedH }, 1e-4, "bottom circle-circle hit");

    const extPt = { x: 200, y: 100 };
    const circleCenter = { x: 100, y: 100 };
    const tangents = computeCircleTangentsFromPoint(extPt, circleCenter, 50);
    assert.equal(tangents.length, 2, "external point must produce 2 exact tangent points");
    for (const tp of tangents) {
      assertNear(distance(tp, circleCenter), 50, 1e-4, "tangent lies on circle perimeter");
      const dot =
        (tp.x - circleCenter.x) * (tp.x - extPt.x) +
        (tp.y - circleCenter.y) * (tp.y - extPt.y);
      assertNear(dot, 0, 1e-3, "radius orthogonal to tangent ray");
    }

    const guides: ConstructionGuide[] = [
      { id: "g-c", kind: "circle", cx: 100, cy: 100, r: 50 },
      { id: "g-axis", kind: "axis", origin: { x: 100, y: 100 }, angleDeg: 90 },
      { id: "g-line", kind: "line", x1: 0, y1: 100, x2: 200, y2: 100 },
    ];
    const allIntersections = computeGuideIntersections(guides);
    assert.equal(
      allIntersections.length,
      5,
      "circle + vertical axis + horizontal diameter yield 5 deduplicated intersections",
    );
    const expectedPts: PenPoint[] = [
      { x: 100, y: 100 },
      { x: 100, y: 50 },
      { x: 100, y: 150 },
      { x: 50, y: 100 },
      { x: 150, y: 100 },
    ];
    for (const exp of expectedPts) {
      assert.ok(
        allIntersections.some((p) => distance(p, exp) < 1e-3),
        `missing expected guide intersection (${exp.x}, ${exp.y})`,
      );
    }

    const crossingPaths: VectorPath[] = [
      { id: "horizontal", anchors: [{ x: -20, y: 0 }, { x: 20, y: 0 }], closed: false, style: DEFAULT_VECTOR_STYLE },
      { id: "vertical", anchors: [{ x: 0, y: -20 }, { x: 0, y: 20 }], closed: false, style: DEFAULT_VECTOR_STYLE },
    ];
    const constructionHits = computeGuideIntersections(
      [{ id: "offset-guide", kind: "line", x1: 5, y1: -20, x2: 5, y2: 20 }],
      crossingPaths,
    );
    assert.equal(constructionHits.length, 1, "ordinary path crossings are not construction intersections");
    assertPointNear(constructionHits[0]!, { x: 5, y: 0 }, 1e-4, "guide intersects the drawn path");
    for (let i = 0; i < allIntersections.length; i += 1) {
      for (let j = i + 1; j < allIntersections.length; j += 1) {
        assert.ok(
          distance(allIntersections[i]!, allIntersections[j]!) > 0.25,
          "guide intersections must be deduplicated",
        );
      }
    }

    console.log(
      "[PASS] 1-analytical-intersections: Line/circle intersections, tangents, and deduplicated guide intersections verified",
    );
  }

  // 2. Smart Geometric Snapping (`snapPointWithGuides`)
  {
    const diagGuides: ConstructionGuide[] = [
      { id: "g-circle", kind: "circle", cx: 100, cy: 100, r: 50 },
      { id: "g-diag", kind: "line", x1: 0, y1: 0, x2: 200, y2: 200 },
    ];
    const exactInt: PenPoint = {
      x: 100 + 50 / Math.SQRT2,
      y: 100 + 50 / Math.SQRT2,
    };
    const intSnap = snapPointWithGuides(
      { x: exactInt.x + 2, y: exactInt.y - 2 },
      {
        guides: diagGuides,
        paths: [],
        snapEnabled: true,
        snapRadius: 10,
      },
    );
    assert.equal(
      intSnap.snapKind,
      "intersection",
      "guide-guide intersection must take priority over on-guide perimeter",
    );
    assertPointNear(intSnap.point, exactInt, 1e-3, "intersection snap coordinates");

    const shiftSnap = snapPointWithGuides(
      { x: 100, y: 92 },
      {
        guides: [],
        paths: [],
        fromAnchor: { x: 0, y: 0 },
        snapEnabled: true,
        shiftPressed: true,
        snapRadius: 10,
      },
    );
    assert.equal(shiftSnap.snapKind, "angle", "shiftPressed locks to 15-degree angle constraint");
    assertNear(shiftSnap.angleDeg ?? -1, 45, 1e-3, "45-degree angle lock");
    assertNear(shiftSnap.point.x, shiftSnap.point.y, 1e-3, "45-degree locked point has x === y");

    const tangentGuide: ConstructionGuide[] = [
      { id: "g-tan-c", kind: "circle", cx: 100, cy: 100, r: 50 },
    ];
    const tanFrom: PenPoint = { x: 200, y: 100 };
    const [expectedTan] = computeCircleTangentsFromPoint(tanFrom, { x: 100, y: 100 }, 50);
    assert.ok(expectedTan, "expected tangent point exists");
    const tanSnap = snapPointWithGuides(
      { x: expectedTan.x + 2, y: expectedTan.y - 1 },
      {
        guides: tangentGuide,
        paths: [],
        fromAnchor: tanFrom,
        snapEnabled: true,
        snapRadius: 10,
      },
    );
    assert.equal(tanSnap.snapKind, "tangent", "tangent snap triggers near circle tangent point");
    assertPointNear(tanSnap.point, expectedTan, 1e-3, "tangent snap coordinates");
    assert.ok(
      tanSnap.visualGuides.some((vg) => vg.kind === "right-angle"),
      "tangent snap emits right-angle visual indicator",
    );

    const gridSnap = snapPointWithGuides(
      { x: 37, y: 59 },
      {
        guides: [],
        paths: [],
        snapEnabled: true,
        gridStep: 16,
        snapRadius: 8,
      },
    );
    assert.equal(gridSnap.snapKind, "grid", "grid snap activates when no higher-priority target is nearby");
    assertPointNear(gridSnap.point, { x: 32, y: 64 }, 1e-4, "16px grid snap point");

    console.log(
      "[PASS] 2-smart-snapping: Intersection priority, Shift 15deg lock, tangent snap, and 16px grid snap verified",
    );
  }

  // 3. Easy Curves, 3-Point Arcs, Corner Fillets & Direct Segment Bending
  {
    const mixedAnchors: PenAnchor[] = [
      { x: 0, y: 0, mode: "corner" },
      { x: 100, y: 0, mode: "auto" },
      { x: 150, y: 80, mode: "auto" },
      { x: 50, y: 120, mode: "corner" },
    ];
    const fitted = fitAutoCurveHandles(mixedAnchors, true, 0.5);
    assert.equal(fitted.length, 4);
    assert.equal(fitted[0]!.handleIn, undefined, "corner anchor keeps zero handleIn");
    assert.equal(fitted[0]!.handleOut, undefined, "corner anchor keeps zero handleOut");
    assert.equal(fitted[3]!.handleIn, undefined, "second corner anchor keeps zero handleIn");
    assert.equal(fitted[3]!.handleOut, undefined, "second corner anchor keeps zero handleOut");

    for (const idx of [1, 2]) {
      const a = fitted[idx]!;
      assert.ok(a.handleIn && a.handleOut, `auto anchor ${idx} generates both handles`);
      const vIn = { x: a.handleIn.x - a.x, y: a.handleIn.y - a.y };
      const vOut = { x: a.handleOut.x - a.x, y: a.handleOut.y - a.y };
      assert.ok(Math.hypot(vIn.x, vIn.y) > 5, `auto anchor ${idx} handleIn is non-zero`);
      assert.ok(Math.hypot(vOut.x, vOut.y) > 5, `auto anchor ${idx} handleOut is non-zero`);
      const cross = vIn.x * vOut.y - vIn.y * vOut.x;
      const dot = vIn.x * vOut.x + vIn.y * vOut.y;
      assertNear(cross, 0, 1e-3, `auto anchor ${idx} handles are collinear`);
      assert.ok(dot < 0, `auto anchor ${idx} handles point in opposite directions`);
    }

    const arc = arcThroughThreePoints({ x: 0, y: 0 }, { x: 50, y: -50 }, { x: 100, y: 0 });
    assert.ok(arc, "3-point semicircle arc must resolve");
    assertNear(arc.cx, 50, 1e-3, "semicircle center x");
    assertNear(arc.cy, 0, 1e-3, "semicircle center y");
    assertNear(arc.r, 50, 1e-3, "semicircle radius");
    assertNear(Math.abs(arc.sweepDeg), 180, 1e-3, "semicircle sweepDeg");
    assert.ok(arc.anchors.length >= 3, "semicircle splits into >= 2 cubic segments");
    for (let i = 0; i < arc.anchors.length - 1; i += 1) {
      const a = arc.anchors[i]!;
      const b = arc.anchors[i + 1]!;
      const c1 = a.handleOut ?? a;
      const c2 = b.handleIn ?? b;
      for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        const pt = evalCubicBezier(a, c1, c2, b, t);
        assertNear(
          distance(pt, { x: arc.cx, y: arc.cy }),
          50,
          0.5,
          `arc cubic sample (seg=${i}, t=${t}) stays within 0.5px of radius`,
        );
      }
    }

    const offset = 100_000_000;
    const distantArc = arcThroughThreePoints(
      { x: offset, y: offset },
      { x: offset + 1, y: offset - 1 },
      { x: offset + 2, y: offset },
    );
    assert.ok(distantArc, "a small arc far from the canvas origin must resolve");
    assertPointNear({ x: distantArc.cx, y: distantArc.cy }, { x: offset + 1, y: offset }, 1e-6, "translated arc center");
    assertNear(distantArc.r, 1, 1e-6, "translated arc radius");

    const square20: PenAnchor[] = [
      { x: 0, y: 0, mode: "corner", cornerRadius: 20 },
      { x: 100, y: 0, mode: "corner", cornerRadius: 20 },
      { x: 100, y: 100, mode: "corner", cornerRadius: 20 },
      { x: 0, y: 100, mode: "corner", cornerRadius: 20 },
    ];
    const filleted20 = expandCornerFillets(square20, true);
    assert.equal(filleted20.length, 8, "4 filleted corners expand into 8 tangent anchors");
    assertPointNear(filleted20[0]!, { x: 0, y: 20 }, 1e-4, "corner 0 tangent-in");
    assertPointNear(filleted20[1]!, { x: 20, y: 0 }, 1e-4, "corner 0 tangent-out");
    assert.ok(filleted20[0]!.handleOut && filleted20[1]!.handleIn, "fillet emits smooth Bezier handles");

    const squareClamped: PenAnchor[] = square20.map((a) => ({ ...a, cornerRadius: 999 }));
    const filletedClamped = expandCornerFillets(squareClamped, true);
    assert.equal(filletedClamped.length, 8, "clamped fillet preserves 8 tangent anchors");
    for (const pt of filletedClamped) {
      assert.ok(
        pt.x >= -1e-4 && pt.x <= 100 + 1e-4 && pt.y >= -1e-4 && pt.y <= 100 + 1e-4,
        "clamped fillet never leaves square bounds",
      );
    }
    // Corner 0 tangent-out and Corner 1 tangent-in meet cleanly at (50, 0) without crossing
    assertPointNear(filletedClamped[1]!, { x: 50, y: 0 }, 1e-4, "clamped corner 0 tangent-out");
    assertPointNear(filletedClamped[2]!, { x: 50, y: 0 }, 1e-4, "clamped corner 1 tangent-in");
    assert.ok(
      filletedClamped[1]!.x <= filletedClamped[2]!.x + 1e-4,
      "clamped adjacent fillets never self-intersect or exceed half-segment length",
    );

    const bent = bendBezierSegment(
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      0.5,
      { x: 50, y: 40 },
    );
    assert.ok(bent.nextA.handleOut && bent.nextB.handleIn, "segment bend populates cubic handles");
    const bentMid = evalCubicBezier(
      bent.nextA,
      bent.nextA.handleOut,
      bent.nextB.handleIn,
      bent.nextB,
      0.5,
    );
    assertPointNear(bentMid, { x: 50, y: 40 }, 0.5, "bent Bezier passes through drag target at t=0.5");

    const singleHandle: PenAnchor = { x: 0, y: 0, handleOut: { x: 40, y: 20 } };
    const singleHandleEnd = { x: 110, y: 45 };
    const nearStart = 0.08;
    const dragTarget = { x: 10, y: 25 };
    const bentNearStart = bendBezierSegment(singleHandle, singleHandleEnd, nearStart, dragTarget);
    assert.ok(bentNearStart.nextA.handleOut && bentNearStart.nextB.handleIn);
    assertPointNear(
      evalCubicBezier(bentNearStart.nextA, bentNearStart.nextA.handleOut, bentNearStart.nextB.handleIn, bentNearStart.nextB, nearStart),
      dragTarget,
      1e-6,
      "one-sided cubic bend follows the actual drag point near an endpoint",
    );

    console.log(
      "[PASS] 3-curves-arcs-fillets-bend: Auto-curves, 3-point semicircle arc, clamped fillets, and segment bending verified",
    );
  }

  // 4. Shape Builder Planar Arrangement & Boolean Merge
  {
    const overlappingCircles: ConstructionGuide[] = [
      { id: "c-left", kind: "circle", cx: 100, cy: 100, r: 50 },
      { id: "c-right", kind: "circle", cx: 150, cy: 100, r: 50 },
    ];
    const arrangement = buildShapeArrangement(overlappingCircles, []);
    assert.equal(arrangement.faces.length, 3, "two overlapping circles yield 3 atomic faces");

    const leftFace = hitTestArrangementFace(arrangement, { x: 70, y: 100 });
    const lensFace = hitTestArrangementFace(arrangement, { x: 125, y: 100 });
    const rightFace = hitTestArrangementFace(arrangement, { x: 180, y: 100 });
    const outsideHit = hitTestArrangementFace(arrangement, { x: 0, y: 0 });

    assert.ok(leftFace, "hitTestArrangementFace hits left crescent at (70, 100)");
    assert.ok(lensFace, "hitTestArrangementFace hits center lens at (125, 100)");
    assert.ok(rightFace, "hitTestArrangementFace hits right crescent at (180, 100)");
    assert.equal(outsideHit, null, "hitTestArrangementFace returns null outside at (0, 0)");
    assert.equal(
      new Set([leftFace.id, lensFace.id, rightFace.id]).size,
      3,
      "left crescent, lens, and right crescent are 3 distinct faces",
    );

    const mergedUnion = mergeShapeBuilderFaces(
      [leftFace, lensFace, rightFace],
      DEFAULT_VECTOR_STYLE,
    );
    assert.equal(mergedUnion.length, 1, "uniting all 3 faces produces 1 closed outer VectorPath");
    assert.equal(mergedUnion[0]!.closed, true, "merged union path is closed");
    assert.equal(mergedUnion[0]!.holes?.length ?? 0, 0, "merged union cancels interior shared arcs");

    const expectedUnionArea = leftFace.area + lensFace.area + rightFace.area;
    const mergedArea = sampleClosedVectorPathArea(mergedUnion[0]!);
    const relError = Math.abs(mergedArea - expectedUnionArea) / expectedUnionArea;
    assert.ok(
      relError < 0.02,
      `merged union area (${mergedArea.toFixed(1)}) matches sum of 3 faces (${expectedUnionArea.toFixed(1)}) within 2% [err=${(relError * 100).toFixed(2)}%]`,
    );

    const concentricCircles: ConstructionGuide[] = [
      { id: "c-outer", kind: "circle", cx: 100, cy: 100, r: 60 },
      { id: "c-inner", kind: "circle", cx: 100, cy: 100, r: 30 },
    ];
    const ringArr = buildShapeArrangement(concentricCircles, []);
    assert.equal(ringArr.faces.length, 2, "concentric circles produce outer ring + inner disk");

    const ringFace = hitTestArrangementFace(ringArr, { x: 145, y: 100 });
    const diskFace = hitTestArrangementFace(ringArr, { x: 100, y: 100 });
    assert.ok(ringFace, "outer ring face hit at (145, 100)");
    assert.ok(diskFace, "inner disk face hit at (100, 100)");
    assert.notEqual(ringFace.id, diskFace.id, "ring and inner disk are distinct faces");
    assert.equal(ringFace.holes?.length, 1, "outer ring face carries 1 interior hole");
    assert.equal(diskFace.holes?.length ?? 0, 0, "inner disk face has no holes");

    const mergedRing = mergeShapeBuilderFaces([ringFace], {
      ...DEFAULT_VECTOR_STYLE,
      fill: "#4B57DB",
      fillRule: "nonzero",
    });
    assert.equal(mergedRing.length, 1, "merging outer ring yields 1 VectorPath");
    assert.equal(mergedRing[0]!.holes?.length, 1, "merged outer ring preserves interior hole");
    assert.equal(mergedRing[0]!.style.fillRule, "evenodd", "merged ring forces fillRule='evenodd'");

    const ringContains = createShapeBuilderPathHitTest(mergedRing[0]!);
    assert.equal(ringContains({ x: 145, y: 100 }), true, "subtraction locates the painted ring");
    assert.equal(ringContains({ x: 100, y: 100 }), false, "subtraction excludes the hole");

    const axes: ConstructionGuide[] = [
      { id: "horizontal", kind: "axis", origin: { x: 0, y: 0 }, angleDeg: 0 },
      { id: "vertical", kind: "axis", origin: { x: 0, y: 0 }, angleDeg: 90 },
      { id: "diagonal", kind: "axis", origin: { x: 0, y: 10 }, angleDeg: -45 },
    ];
    const axisTriangle = buildShapeArrangement(axes, []);
    assert.equal(axisTriangle.faces.length, 1, "an enclosed region needs no finite guide");
    assertNear(axisTriangle.faces[0]!.area, 50, 1e-6, "triangle formed by infinite construction lines");
    const mixedGuides = buildShapeArrangement([
      ...axes,
      { id: "distant", kind: "rect", x: 100, y: 100, width: 10, height: 10 },
    ], []);
    assert.equal(mixedGuides.faces.length, 2, "a distant finite guide does not clip the axis triangle");

    const distant = 100_000_000;
    const tiny = buildShapeArrangement([{ id: "tiny", kind: "rect", x: distant, y: distant, width: 1, height: 1 }], []);
    const tinyFace = hitTestArrangementFace(tiny, { x: distant + 0.5, y: distant + 0.5 });
    assert.ok(tinyFace, "small regions remain selectable far from the origin");
    assertNear(tinyFace.area, 1, 1e-6, "translated region area");

    const denseGuides: ConstructionGuide[] = Array.from({ length: 120 }, (_, index) => ({
      id: `dense-${index}`,
      kind: "circle",
      cx: 0,
      cy: 0,
      r: 60,
    }));
    const overBudget = buildShapeArrangement(denseGuides, []);
    assert.equal(overBudget.tooComplex, true, "dense arrangements stop at a calculation limit");
    assert.deepEqual(overBudget.faces, [], "no partial regions remain available for editing");

    console.log(
      "[PASS] 4-shape-builder: Overlapping circles, hit-testing, 3-face union, and concentric ring holes verified",
    );
  }

  // 5. Round-Trip Persistence, Non-Printing Guides & Export Purity
  let sharedVectorFrame: FrameItem;
  let sharedSvgNode: DesignNode;
  {
    const doc: VectorDocumentData = {
      version: 1,
      paths: [
        {
          id: "p-main",
          closed: true,
          anchors: [
            { x: 20, y: 40, mode: "corner", cornerRadius: 12 },
            { x: 100, y: 40, mode: "corner", cornerRadius: 12 },
            { x: 100, y: 100, mode: "corner", cornerRadius: 12 },
            { x: 20, y: 100, mode: "corner", cornerRadius: 12 },
          ],
          style: {
            ...DEFAULT_VECTOR_STYLE,
            fill: "#4B57DB",
            fillOpacity: 0.2,
            stroke: "#111827",
            strokeWidth: 2,
            strokeDasharray: "3 5",
          },
        },
      ],
      guides: [
        { id: "g-circle", kind: "circle", cx: 120, cy: 70, r: 90 },
        { id: "g-line", kind: "line", x1: 0, y1: 70, x2: 240, y2: 70 },
      ],
      symmetry: {
        enabled: true,
        origin: { x: 120, y: 70 },
        axisAngleDeg: 90,
      },
    };

    const frame = vectorDocumentToFrameItem(doc, []);
    assert.ok(frame, "a valid document produces a frame");
    sharedVectorFrame = frame;
    assert.equal(isEditableVectorFrame(frame), true, "vectorDocumentToFrameItem creates editable vector frame");

    const svgNode = frame.children[0]!;
    sharedSvgNode = svgNode;
    assert.equal(svgNode.type, "svg");
    const sanitized = sanitizeSvgElements(svgNode.content?.svgElements);
    assert.equal(sanitized.length, 2, "mirror symmetry emits exactly 2 rendered path elements");
    assert.ok(
      sanitized.every((el) => el.tag === "path"),
      "non-printing construction guides (circle/line) never leak into svgElements",
    );

    const html = designNodeToHTML(svgNode);
    assert.ok(html.includes("<svg"), "designNodeToHTML renders <svg>");
    assert.equal((html.match(/<path\b/g) ?? []).length, 2, "HTML export contains both mirrored paths");
    assert.ok(!html.includes("<circle") && !html.includes("<line"), "HTML export has zero guide leaks");

    const tsx = designNodeToTSX(svgNode, { componentName: "VectorMark" });
    assert.ok(tsx.includes("<svg"), "designNodeToTSX renders <svg>");
    assert.equal((tsx.match(/<path\b/g) ?? []).length, 2, "TSX export contains both mirrored paths");
    assert.ok(!tsx.includes("<circle") && !tsx.includes("<line"), "TSX export has zero guide leaks");

    // Validator preservation & defensive stripping
    const validTreeRaw = {
      id: "page-root",
      type: "frame",
      name: "Page",
      style: { width: "1280px" },
      children: [
        {
          id: "sec-1",
          type: "frame",
          name: "Hero",
          style: { width: "fill" },
          children: [structuredClone(svgNode)],
        },
      ],
    };
    const validRes = validateAndNormalizeDesignTree(validTreeRaw);
    assert.equal(validRes.ok, true, "valid vector tree passes validateAndNormalizeDesignTree");
    if (validRes.ok) {
      const normalizedSvg = validRes.tree.children?.[0]?.children?.[0];
      assert.ok(normalizedSvg?.content?.vectorData, "valid vectorData is preserved by validator");
      assert.equal(normalizedSvg.content.vectorData.paths.length, 1);
      assert.equal(normalizedSvg.content.vectorData.guides.length, 2);
      assert.equal(normalizedSvg.content.vectorData.symmetry?.enabled, true);
    }

    const malformedTreeRaw = structuredClone(validTreeRaw);
    (malformedTreeRaw.children[0]!.children[0]!.content as Record<string, unknown>).vectorData = {
      version: 99,
      paths: "corrupt",
    };
    const malformedRes = validateAndNormalizeDesignTree(malformedTreeRaw);
    assert.equal(malformedRes.ok, true, "malformed vectorData does not crash tree validation");
    if (malformedRes.ok) {
      const normalizedSvg = malformedRes.tree.children?.[0]?.children?.[0];
      assert.equal(
        normalizedSvg?.content?.vectorData,
        undefined,
        "malformed vectorData is stripped defensively",
      );
    }

    // Canvas-space round-trip extraction
    const extracted = extractVectorDocumentFromFrame(frame);
    assert.equal(extracted.paths.length, 1, "round-trip preserves authored path count");
    assert.equal(extracted.guides.length, 2, "round-trip preserves 2 construction guides");
    assert.equal(extracted.symmetry?.enabled, true, "round-trip preserves enabled symmetry");
    assertPointNear(extracted.symmetry!.origin, { x: 120, y: 70 }, 0.05, "round-trip symmetry origin");
    assertPointNear(extracted.paths[0]!.anchors[0]!, { x: 20, y: 40 }, 0.05, "round-trip anchor 0");
    assertNear(extracted.paths[0]!.anchors[0]!.cornerRadius ?? 0, 12, 0.05, "round-trip cornerRadius");
    const circleGuide = extracted.guides.find((g) => g.kind === "circle");
    assert.ok(circleGuide && circleGuide.kind === "circle");
    assertPointNear({ x: circleGuide.cx, y: circleGuide.cy }, { x: 120, y: 70 }, 0.05, "round-trip guide circle center");
    assertNear(circleGuide.r, 90, 0.05, "round-trip guide circle radius");

    // Simulated post-creation frame move + 2x resize
    const resizedFrame: FrameItem = {
      ...frame,
      x: frame.x + 30,
      y: frame.y + 20,
      width: frame.width * 2,
      height: frame.height * 2,
    };
    const resizedDoc = extractVectorDocumentFromFrame(resizedFrame);
    assert.equal(resizedDoc.paths[0]!.style.strokeWidth, 4, "resizing scales stroke width");
    assert.equal(resizedDoc.paths[0]!.style.strokeDasharray, "6 10", "resizing scales stroke dashes");
    const expectedResizedAnchor0: PenPoint = {
      x: resizedFrame.x + (20 - frame.x) * 2,
      y: resizedFrame.y + (40 - frame.y) * 2,
    };
    assertPointNear(
      resizedDoc.paths[0]!.anchors[0]!,
      expectedResizedAnchor0,
      0.05,
      "resized frame scales anchors into canvas space",
    );
    assertNear(
      resizedDoc.paths[0]!.anchors[0]!.cornerRadius ?? 0,
      24,
      0.05,
      "resized frame scales cornerRadius proportionally",
    );
    const resizedCircleGuide = resizedDoc.guides.find((g) => g.kind === "circle");
    assert.ok(resizedCircleGuide && resizedCircleGuide.kind === "circle");
    assertNear(resizedCircleGuide.r, 180, 0.05, "resized frame scales guide circle radius");
    assertPointNear(
      resizedDoc.symmetry!.origin,
      {
        x: resizedFrame.x + (120 - frame.x) * 2,
        y: resizedFrame.y + (70 - frame.y) * 2,
      },
      0.05,
      "resized frame transforms symmetry origin",
    );

    // Simulated post-creation non-uniform frame resize (2x width, 1x height):
    // Must match <svg preserveAspectRatio="xMidYMid meet"> uniform scale=1 + horizontal centering
    const nonUniformFrame: FrameItem = {
      ...frame,
      x: frame.x + 10,
      y: frame.y + 15,
      width: frame.width * 2,
      height: frame.height,
    };
    const nonUniformDoc = extractVectorDocumentFromFrame(nonUniformFrame);
    const expectedPadX = (nonUniformFrame.width - frame.width) * 0.5;
    const expectedNonUniformAnchor0: PenPoint = {
      x: nonUniformFrame.x + expectedPadX + (20 - frame.x),
      y: nonUniformFrame.y + (40 - frame.y),
    };
    const expectedNonUniformAnchor1: PenPoint = {
      x: nonUniformFrame.x + expectedPadX + (100 - frame.x),
      y: nonUniformFrame.y + (40 - frame.y),
    };
    const expectedNonUniformAnchor2: PenPoint = {
      x: nonUniformFrame.x + expectedPadX + (100 - frame.x),
      y: nonUniformFrame.y + (100 - frame.y),
    };
    assertPointNear(
      nonUniformDoc.paths[0]!.anchors[0]!,
      expectedNonUniformAnchor0,
      0.05,
      "non-uniform resize centers anchor 0 via xMidYMid meet",
    );
    assertNear(
      nonUniformDoc.paths[0]!.anchors[1]!.x - nonUniformDoc.paths[0]!.anchors[0]!.x,
      80,
      0.05,
      "non-uniform resize preserves path width without horizontal stretching",
    );
    assertNear(
      nonUniformDoc.paths[0]!.anchors[2]!.y - nonUniformDoc.paths[0]!.anchors[1]!.y,
      60,
      0.05,
      "non-uniform resize preserves path height and exact aspect ratio",
    );
    assertPointNear(
      nonUniformDoc.paths[0]!.anchors[1]!,
      expectedNonUniformAnchor1,
      0.05,
      "non-uniform resize preserves anchor 1 centered position",
    );
    assertPointNear(
      nonUniformDoc.paths[0]!.anchors[2]!,
      expectedNonUniformAnchor2,
      0.05,
      "non-uniform resize preserves anchor 2 centered position",
    );
    const nonUniformCircleGuide = nonUniformDoc.guides.find((g) => g.kind === "circle");
    assert.ok(nonUniformCircleGuide && nonUniformCircleGuide.kind === "circle");
    assertNear(
      nonUniformCircleGuide.r,
      90,
      0.05,
      "non-uniform resize preserves circle guide radius under uniform xMidYMid meet",
    );
    assertPointNear(
      { x: nonUniformCircleGuide.cx, y: nonUniformCircleGuide.cy },
      {
        x: nonUniformFrame.x + expectedPadX + (120 - frame.x),
        y: nonUniformFrame.y + (70 - frame.y),
      },
      0.05,
      "non-uniform resize centers circle guide origin",
    );

    // Vector color sanitizer allowlist (matches safe-svg.ts)
    assert.equal(sanitizeVectorColor("#4B57DB"), "#4B57DB", "accepts 6-digit hex");
    assert.equal(sanitizeVectorColor("#fff"), "#fff", "accepts 3-digit hex");
    assert.equal(sanitizeVectorColor("#11223344"), "#11223344", "accepts 8-digit hex");
    assert.equal(
      sanitizeVectorColor("rgba(75, 87, 219, 0.14)"),
      "rgba(75, 87, 219, 0.14)",
      "accepts rgba()",
    );
    assert.equal(sanitizeVectorColor("none"), "none", "accepts none");
    assert.equal(sanitizeVectorColor("currentColor"), "currentColor", "accepts currentColor");
    assert.equal(sanitizeVectorColor("transparent"), "transparent", "accepts transparent");
    assert.equal(sanitizeVectorColor("url(#evil)"), null, "rejects url(...)");
    assert.equal(sanitizeVectorColor("javascript:alert(1)"), null, "rejects javascript:");
    assert.equal(sanitizeVectorColor("var(--x)"), null, "rejects CSS var(...)");
    assert.equal(sanitizeVectorColor("<script>"), null, "rejects angle brackets");

    // Legacy fallback: FrameItem with svgElements (M/L/C/Z) and NO vectorData
    const legacyFrame: FrameItem = {
      id: "legacy-vec-frame",
      kind: "frame",
      x: 50,
      y: 80,
      width: 120,
      height: 100,
      zIndex: 5,
      locked: false,
      name: "Legacy Vector",
      style: {
        background: "transparent",
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
      children: [
        {
          id: "legacy-svg",
          type: "svg",
          name: "Path",
          style: { width: "fill", height: "fill" },
          content: {
            svgViewBox: "0 0 120 100",
            svgElements: [
              {
                tag: "path",
                attrs: {
                  d: "M 10 10 L 90 10 C 110 10 110 80 90 80 L 10 80 Z",
                  stroke: "#111827",
                  "stroke-width": 2,
                  fill: "#4B57DB",
                },
              },
            ],
          },
        },
      ],
    };
    assert.equal(isEditableVectorFrame(legacyFrame), true, "legacy SVG frame is editable");
    const legacyDoc = extractVectorDocumentFromFrame(legacyFrame);
    assert.equal(legacyDoc.paths.length, 1, "legacy fallback extracts 1 editable VectorPath");
    assert.equal(legacyDoc.paths[0]!.closed, true, "legacy Z path marked closed");
    assert.equal(legacyDoc.paths[0]!.anchors.length, 4, "legacy M/L/C/L/Z extracts 4 anchors");
    assertPointNear(legacyDoc.paths[0]!.anchors[0]!, { x: 60, y: 90 }, 0.05, "legacy anchor 0 in canvas space");
    assertPointNear(
      legacyDoc.paths[0]!.anchors[1]!.handleOut!,
      { x: 160, y: 90 },
      0.05,
      "legacy cubic handleOut extracted in canvas space",
    );
    assertPointNear(
      legacyDoc.paths[0]!.anchors[2]!.handleIn!,
      { x: 160, y: 160 },
      0.05,
      "legacy cubic handleIn extracted in canvas space",
    );

    const unsupportedLegacy = structuredClone(legacyFrame);
    const unsupportedAttrs = unsupportedLegacy.children[0]!.content!.svgElements![0]!.attrs;
    unsupportedAttrs.d = "M 10 10 L 30 10 Q 40 50 80 30 L 10 80 Z";
    assert.equal(isEditableVectorFrame(unsupportedLegacy), false, "quadratic outlines are not partially parsed");
    unsupportedAttrs.d = "M 10 10 L 30 10 Z 50 60";
    assert.equal(isEditableVectorFrame(unsupportedLegacy), false, "numbers after closepath do not restart the command");
    unsupportedAttrs.d = legacyFrame.children[0]!.content!.svgElements![0]!.attrs.d!;
    unsupportedAttrs.opacity = 0.5;
    assert.equal(isEditableVectorFrame(unsupportedLegacy), false, "paint opacity must survive round-trip conversion");

    const staleNative = structuredClone(frame);
    const staleContent = staleNative.children[0]!.content!;
    staleContent.svgElements![0]!.attrs.stroke = "#123456";
    assert.equal(isEditableVectorFrame(staleNative), false, "external SVG edits cannot overwrite native guides on reopening");
    assert.equal(staleContent.vectorData?.guides.length, 2, "checking a stale vector preserves its guides");

    const tooLong = structuredClone(doc);
    tooLong.symmetry = undefined;
    tooLong.paths[0]!.anchors = Array.from({ length: 300 }, (_, index) => ({
      x: index * 1000,
      y: index % 2 * 1000,
      handleIn: { x: index * 1000 - 300, y: 2000 },
      handleOut: { x: index * 1000 + 300, y: 3000 },
    }));
    assert.equal(vectorDocumentToFrameItem(tooLong, []), null, "an SVG too large to serialize cannot become an invisible frame");

    const tooManyBytes: VectorDocumentData = {
      version: 1,
      guides: [],
      symmetry: { enabled: true, origin: { x: 400_000_000, y: 0 }, axisAngleDeg: 90 },
      paths: Array.from({ length: 40 }, (_, pathIndex) => ({
        id: `large-${pathIndex}`,
        closed: false,
        style: DEFAULT_VECTOR_STYLE,
        anchors: Array.from({ length: 102 }, (_, index) => {
          const x = 780_000_000 - index * 123.456789 - pathIndex * 432.123456;
          const y = 780_000_000 - index * 351.123456 - pathIndex * 915.123459;
          return {
            x, y,
            handleIn: { x: x - 19.55172, y: y + 59.7831 },
            handleOut: { x: x + 39.1637, y: y - 26.1432 },
          };
        }),
      })),
    };
    tooManyBytes.paths[0]!.anchors[0] = { x: 0, y: 0 };
    assert.equal(vectorDocumentToSvgElements(tooManyBytes).length, 80, "each mirrored outline fits the SVG limits");
    assert.equal(vectorDocumentToFrameItem(tooManyBytes, []), null, "a vector alone cannot exceed the Convex canvas document byte limit");

    console.log(
      "[PASS] 5-roundtrip-export-purity: Frame conversion, guide isolation, HTML/TSX purity, validator, uniform/non-uniform resize, color sanitizer, and legacy fallback verified",
    );
  }

  // 6. UI Surface & Design Token Proof (`PenModeBar`, `VectorInspectorSection`)
  {
    const noop = () => {};
    const constructBarHtml = renderToStaticMarkup(
      React.createElement(PenModeBar, {
        mode: "construct",
        onModeChange: noop,
        constructKind: "polygon",
        onConstructKindChange: noop,
        polygonSides: 6,
        onPolygonSidesChange: noop,
        guideCount: 2,
        onClearGuides: noop,
        snapEnabled: true,
        onToggleSnap: noop,
        gridSnap: false,
        onToggleGridSnap: noop,
        mirrorEnabled: true,
        onToggleMirror: noop,
        selectedAnchorInfo: null,
        onCornerRadiusChange: noop,
        onToggleAnchorSmooth: noop,
        onDeleteSelection: noop,
        hasSelectedGuide: false,
        canDone: true,
        onDone: noop,
      }),
    );

    for (const label of [
      "Pen",
      "Curve",
      "Arc",
      "Construct",
      "Build",
      "Edit",
      "Snap",
      "Grid",
      "Mirror",
      "Done",
      "Decrease polygon sides",
      "Increase polygon sides",
      "Clear guides (2)",
    ]) {
      assert.ok(
        constructBarHtml.includes(label),
        `PenModeBar (construct/polygon) missing "${label}"`,
      );
    }
    assert.ok(constructBarHtml.includes(">6<"), "PenModeBar renders polygon side count 6");

    const editBarHtml = renderToStaticMarkup(
      React.createElement(PenModeBar, {
        mode: "edit",
        onModeChange: noop,
        constructKind: "circle",
        onConstructKindChange: noop,
        polygonSides: 6,
        onPolygonSidesChange: noop,
        guideCount: 0,
        onClearGuides: noop,
        snapEnabled: true,
        onToggleSnap: noop,
        gridSnap: false,
        onToggleGridSnap: noop,
        mirrorEnabled: false,
        onToggleMirror: noop,
        selectedAnchorInfo: {
          isSharpCorner: true,
          canFillet: true,
          cornerRadius: 16,
          isSmooth: false,
        },
        onCornerRadiusChange: noop,
        onToggleAnchorSmooth: noop,
        onDeleteSelection: noop,
        hasSelectedGuide: false,
        canDone: true,
        onDone: noop,
      }),
    );
    for (const label of ["Corner R", 'aria-label="Corner radius"', 'value="16"', "Convert to Smooth"]) {
      assert.ok(editBarHtml.includes(label), `PenModeBar (edit) missing "${label}"`);
    }

    const inspectorHtml = renderToStaticMarkup(
      React.createElement(VectorInspectorSection, {
        svgNode: sharedSvgNode,
        vectorFrame: sharedVectorFrame,
        onUpdateSvgContent: noop,
        onUpdateVectorFrame: noop,
        onEditVector: noop,
      }),
    );
    for (const label of [
      "Edit vector path",
      "Fill",
      "Stroke",
      "Width",
      "Cap",
      "Join",
      "Corner",
      "Guides",
      "2 construction guides",
      "ViewBox",
    ]) {
      assert.ok(
        inspectorHtml.includes(label),
        `VectorInspectorSection missing "${label}"`,
      );
    }

    const uiFiles = [
      "app/canvas-v1/components/PenModeBar.tsx",
      "app/canvas-v1/components/CanvasPenOverlay.tsx",
      "app/canvas-v1/components/inspector/VectorInspectorSection.tsx",
    ];
    for (const relPath of uiFiles) {
      const src = readFileSync(join(root, relPath), "utf8");
      for (const forbidden of ["rounded-xl", "rounded-lg", "backdrop-blur"]) {
        assert.ok(
          !src.includes(forbidden),
          `${relPath} must not contain forbidden design token "${forbidden}"`,
        );
      }
    }

    console.log(
      "[PASS] 6-ui-surface-design-tokens: PenModeBar, VectorInspectorSection, and zero forbidden utility classes verified",
    );
  }

  // ── 7. Atomic vector frame protection (no child selection, breakout, or frame corruption) ──
  {
    const vecFrame = structuredClone(sharedVectorFrame);
    const svgChildId = vecFrame.children[0]!.id;
    assert.equal(isVectorFrameItem(vecFrame), true, "unlocked vector frame satisfies isVectorFrameItem");
    assert.equal(isVectorFrameItem({ ...vecFrame, locked: true }), true, "locked vector frame stays atomic");
    assert.equal(isEditableVectorFrame({ ...vecFrame, locked: true }), false, "locked vector frame is not editable");

    const otherFrame: FrameItem = {
      id: "frame-other",
      kind: "frame",
      x: 500,
      y: 500,
      width: 120,
      height: 80,
      zIndex: 2,
      locked: false,
      name: "Box",
      style: { background: "#ffffff" },
      children: [],
    };
    const artboard: ArtboardItem = {
      id: "ab-1",
      kind: "artboard",
      siteId: "site-1",
      x: 0,
      y: 0,
      width: 1200,
      height: 800,
      zIndex: 0,
      locked: false,
      name: "Home",
      breakpoint: "desktop",
      pageTree: {
        id: "root-ab",
        type: "frame",
        name: "Page",
        style: { width: 1200, height: 800, background: "#ffffff" },
        children: [],
      },
    };

    let state = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [artboard, vecFrame, otherFrame],
    });

    // 7a. Selecting the internal SVG child normalizes to selecting the vector frame item root
    state = canvasReducer(state, { type: "SELECT_NODE", itemId: vecFrame.id, nodeId: svgChildId });
    assert.deepEqual(state.selection.selectedItemIds, [vecFrame.id]);
    assert.equal(state.selection.activeItemId, vecFrame.id);
    assert.equal(state.selection.selectedNodeId, null, "internal SVG child must never become selectedNodeId");
    assert.deepEqual(state.selection.selectedNodeIds, []);

    // 7b. UPDATE_NODE_STYLE cannot break out the internal SVG child into position: absolute
    state = canvasReducer(state, {
      type: "UPDATE_NODE_STYLE",
      itemId: vecFrame.id,
      nodeId: svgChildId,
      style: { position: "absolute", x: 90, y: 60, zIndex: 1 },
    });
    const afterStyleVec = state.items.find((i) => i.id === vecFrame.id) as FrameItem;
    assert.equal(afterStyleVec.children[0]!.style.position, undefined, "vector child SVG must never become breakout");
    assert.equal(afterStyleVec.children[0]!.style.x, undefined);
    assert.equal(afterStyleVec.children[0]!.style.y, undefined);

    // 7c. DUPLICATE_SECTION cannot duplicate the internal SVG child inside the vector frame
    state = canvasReducer(state, { type: "DUPLICATE_SECTION", itemId: vecFrame.id, nodeId: svgChildId });
    const afterDupSecVec = state.items.find((i) => i.id === vecFrame.id) as FrameItem;
    assert.equal(afterDupSecVec.children.length, 1, "DUPLICATE_SECTION must not add a second child to vector frame");
    assert.equal(isEditableVectorFrame(afterDupSecVec), true, "vector remains editable after blocked DUPLICATE_SECTION");

    // 7d. INSERT_SECTION cannot insert children into a vector frame
    state = canvasReducer(state, {
      type: "INSERT_SECTION",
      itemId: vecFrame.id,
      index: 0,
      section: { id: "intruder", type: "text", name: "Intruder", style: {}, content: { text: "Nope" } },
    });
    assert.equal(
      (state.items.find((i) => i.id === vecFrame.id) as FrameItem).children.length,
      1,
      "INSERT_SECTION must not insert into a vector frame",
    );

    // 7e. REPARENT_TO_ARTBOARD refuses dropping another frame into a vector frame
    state = canvasReducer(state, {
      type: "REPARENT_TO_ARTBOARD",
      itemId: otherFrame.id,
      artboardId: vecFrame.id,
      parentNodeId: vecFrame.id,
      index: -1,
    });
    assert.ok(state.items.some((i) => i.id === otherFrame.id), "dropping into vector frame is rejected");
    assert.equal((state.items.find((i) => i.id === vecFrame.id) as FrameItem).children.length, 1);

    // 7f. Dropping a vector frame into an artboard unwraps it into a clean svg DesignNode
    const reparentedState = canvasReducer(state, {
      type: "REPARENT_TO_ARTBOARD",
      itemId: vecFrame.id,
      artboardId: artboard.id,
      parentNodeId: "root-ab",
      index: -1,
      dropPos: { x: 100, y: 120 },
    });
    const updatedAb = reparentedState.items.find((i) => i.id === artboard.id) as ArtboardItem;
    const dropped = (updatedAb.pageTree as DesignNode).children?.[0];
    assert.equal(dropped?.type, "svg", "vector dropped into artboard unwraps to svg DesignNode");
    assert.equal(dropped?.style.width, vecFrame.width, "unwrapped svg preserves width");
    assert.equal(dropped?.style.height, vecFrame.height, "unwrapped svg preserves height");

    // 7g. DELETE_SECTION on a vector frame removes the vector item rather than leaving an empty ghost frame
    const deletedState = canvasReducer(state, { type: "DELETE_SECTION", itemId: vecFrame.id, nodeId: svgChildId });
    assert.equal(deletedState.items.some((i) => i.id === vecFrame.id), false, "DELETE_SECTION deletes atomic vector item");

    // 7h. Legacy broken-out vector frame is still recognized as editable and healed by updateVectorFrameItem
    const corruptedFrame: FrameItem = structuredClone(vecFrame);
    corruptedFrame.children[0]!.style = { position: "absolute", x: 75, y: 40, width: 200, height: 150, zIndex: 1 };
    assert.equal(isVectorFrameItem(corruptedFrame), true, "legacy broken-out pen vector is still recognized as atomic vector");
    assert.equal(isEditableVectorFrame(corruptedFrame), true, "legacy broken-out pen vector can be reopened with the pen");
    const healed = updateVectorFrameItem(corruptedFrame, extractVectorDocumentFromFrame(corruptedFrame));
    assert.ok(healed, "updateVectorFrameItem succeeds on legacy broken-out vector frame");
    assert.equal(healed.children?.[0]?.style.position, undefined, "healed vector child strips position: absolute");
    assert.equal(healed.children?.[0]?.style.x, undefined, "healed vector child strips breakout x");
    assert.equal(healed.children?.[0]?.style.width, "fill");
    assert.equal(healed.children?.[0]?.style.height, "fill");

    // 7i. CanvasFrame omits frame label & enables atomicRoot for vectors; BreakoutBadge has explicit lineHeight
    const canvasFrameSrc = readFileSync(join(root, "app/canvas-v1/components/CanvasFrame.tsx"), "utf8");
    assert.ok(canvasFrameSrc.includes("atomicRoot={isVectorFrame}"), "CanvasFrame passes atomicRoot for vector frames");
    assert.ok(canvasFrameSrc.includes("{!isVectorFrame && ("), "CanvasFrame omits frame header label on vector frames");
    const composeSrc = readFileSync(join(root, "app/canvas-v1/components/ComposeDocumentViewV6.tsx"), "utf8");
    assert.ok(composeSrc.includes("lineHeight: 1.2"), "BreakoutBadge defines explicit lineHeight");

    // 7j. PASTE_DESIGN_NODES targeting an atomic vector frame is rejected by the reducer
    const afterPasteIntoVec = canvasReducer(state, {
      type: "PASTE_DESIGN_NODES",
      itemId: vecFrame.id,
      nodes: [{ id: "pasted-text", type: "text", name: "Pasted", style: {}, content: { text: "Hello" } }],
    });
    const vecAfterBlockedPaste = afterPasteIntoVec.items.find((i) => i.id === vecFrame.id) as FrameItem;
    assert.equal(vecAfterBlockedPaste.children.length, 1, "PASTE_DESIGN_NODES must not add a second child to a vector frame");
    assert.equal(isEditableVectorFrame(vecAfterBlockedPaste), true, "vector remains editable after blocked PASTE_DESIGN_NODES");

    // 7k. Dropping a vector into an empty frame (transparent OR styled OR flex) keeps destination as a container frame
    const emptyTransparentFrame: FrameItem = {
      id: "frame-empty-transparent",
      kind: "frame",
      x: 300,
      y: 200,
      width: 400,
      height: 300,
      zIndex: 1,
      locked: false,
      name: "Empty Transparent",
      style: { background: "transparent", padding: { top: 0, right: 0, bottom: 0, left: 0 } },
      children: [],
    };
    const emptyFlexFrame: FrameItem = {
      id: "frame-empty-flex",
      kind: "frame",
      x: 800,
      y: 200,
      width: 400,
      height: 300,
      zIndex: 1,
      locked: false,
      name: "Empty Flex",
      style: { display: "flex", background: "transparent" },
      children: [],
    };
    const dropState1 = canvasReducer(
      createInitialReducerState({
        ...createEmptyCanvas(),
        items: [structuredClone(vecFrame), emptyTransparentFrame],
      }),
      {
        type: "REPARENT_TO_ARTBOARD",
        itemId: vecFrame.id,
        artboardId: emptyTransparentFrame.id,
        parentNodeId: emptyTransparentFrame.id,
        index: -1,
        dropPos: { x: 345, y: 260 },
      },
    );
    const destTransparent = dropState1.items.find((i) => i.id === emptyTransparentFrame.id) as FrameItem;
    assert.equal(destTransparent.children.length, 1, "dropped vector is inserted into empty transparent frame");
    assert.equal(destTransparent.children[0]!.type, "svg");
    assert.equal(destTransparent.children[0]!.style.x, 45, "dropped svg preserves local x");
    assert.equal(destTransparent.children[0]!.style.y, 60, "dropped svg preserves local y");
    assert.equal(destTransparent.children[0]!.style.width, vecFrame.width, "dropped svg preserves width");
    assert.equal(destTransparent.children[0]!.style.height, vecFrame.height, "dropped svg preserves height");
    assert.equal(isVectorFrameItem(destTransparent), false, "empty transparent frame receiving a dropped vector stays a container frame");
    assert.equal(isEditableVectorFrame(destTransparent), false, "destination frame is not misclassified as an editable vector");

    const dropState2 = canvasReducer(
      createInitialReducerState({
        ...createEmptyCanvas(),
        items: [structuredClone(vecFrame), emptyFlexFrame],
      }),
      {
        type: "REPARENT_TO_ARTBOARD",
        itemId: vecFrame.id,
        artboardId: emptyFlexFrame.id,
        parentNodeId: emptyFlexFrame.id,
        index: -1,
        dropPos: { x: 820, y: 220 },
      },
    );
    const destFlex = dropState2.items.find((i) => i.id === emptyFlexFrame.id) as FrameItem;
    assert.equal(isVectorFrameItem(destFlex), false, "empty flex frame receiving a dropped vector stays a container frame");

    // 7l. designNodeToCanvasItem wraps an svg DesignNode back into a valid editable vector FrameItem without duplicating overrides
    const svgWithMobileOverride: DesignNode = {
      ...structuredClone(dropped!),
      responsiveOverrides: { mobile: { opacity: 0.5 } },
      hidden: { mobile: true },
    };
    const convertedBack = designNodeToCanvasItem(svgWithMobileOverride, 220, 180, 9);
    assert.equal(convertedBack.kind, "frame");
    assert.equal(convertedBack.width, vecFrame.width, "converted vector frame preserves width");
    assert.equal(convertedBack.height, vecFrame.height, "converted vector frame preserves height");
    assert.equal(convertedBack.children.length, 1, "converted vector frame is not empty");
    assert.equal(convertedBack.children[0]!.type, "svg");
    assert.equal(convertedBack.responsiveOverrides?.mobile?.opacity, 0.5, "wrapper frame keeps mobile opacity override");
    assert.equal(convertedBack.children[0]!.responsiveOverrides, undefined, "svg child does not duplicate responsiveOverrides");
    assert.equal(convertedBack.children[0]!.hidden, undefined, "svg child does not duplicate hidden flags");
    assert.equal(isVectorFrameItem(convertedBack), true, "converted svg node is recognized as atomic vector");
    assert.equal(isEditableVectorFrame(convertedBack), true, "converted svg node is editable");

    // 7m. End-to-end keyboard harness (real useCanvasKeyboard + canvasReducer) for Cmd+C/X/V on vectors
    {
      const { Window } = await import("happy-dom");
      const happyWindow = new Window({ url: "http://localhost:3000/canvas-v1" });
      const domKeys = [
        "window",
        "document",
        "Node",
        "Element",
        "HTMLElement",
        "HTMLInputElement",
        "HTMLSelectElement",
        "HTMLTextAreaElement",
        "HTMLButtonElement",
        "Event",
        "CustomEvent",
        "KeyboardEvent",
        "MouseEvent",
        "PointerEvent",
        "EventTarget",
      ] as const;
      for (const k of domKeys) {
        const val = k === "window" ? happyWindow : (happyWindow as unknown as Record<string, unknown>)[k];
        if (val !== undefined) Object.defineProperty(globalThis, k, { value: val, configurable: true, writable: true });
      }
      Object.defineProperty(globalThis, "navigator", { value: happyWindow.navigator, configurable: true, writable: true });
      Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true, writable: true });

      const { act } = await import("react");
      const { createRoot } = await import("react-dom/client");
      const { useCanvasKeyboard } = await import("../app/canvas-v1/hooks/useCanvasKeyboard");
      type ClipboardEntry = import("../app/canvas-v1/hooks/useCanvasKeyboard").ClipboardEntry;

      let liveState = createInitialReducerState({
        ...createEmptyCanvas(),
        items: [structuredClone(artboard), structuredClone(vecFrame)],
      });
      const clipboardRef: { current: ClipboardEntry | null } = { current: null };
      const dispatchLive = (action: Parameters<typeof canvasReducer>[1]) => {
        liveState = canvasReducer(liveState, action);
        renderHarness();
      };

      const mount = happyWindow.document.createElement("div");
      happyWindow.document.body.appendChild(mount);
      const reactRoot = createRoot(mount as unknown as Element);

      function Harness({
        st,
        clip,
      }: {
        st: typeof liveState;
        clip: ClipboardEntry | null;
      }) {
        useCanvasKeyboard({
          state: st,
          dispatch: dispatchLive,
          onToggleLayers: () => {},
          onToggleInspector: () => {},
          onFocusPrompt: () => {},
          clipboard: clip,
          setClipboard: (entry) => {
            clipboardRef.current = entry;
            renderHarness();
          },
        });
        return null;
      }

      const renderHarness = () => {
        reactRoot.render(React.createElement(Harness, { st: liveState, clip: clipboardRef.current }));
      };

      const pressMeta = (key: string) => {
        act(() => {
          happyWindow.window.dispatchEvent(
            new happyWindow.KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true }),
          );
        });
      };

      act(() => renderHarness());

      // (i) Click standalone vector (SELECT_ITEM sets activeItemId = vec.id, selectedNodeId = null) -> Cmd+C -> Cmd+V
      act(() => dispatchLive({ type: "SELECT_ITEM", itemId: vecFrame.id }));
      assert.equal(liveState.selection.activeItemId, vecFrame.id);
      assert.equal(liveState.selection.selectedNodeId, null);
      pressMeta("c");
      assert.ok(clipboardRef.current !== null, "Cmd+C on standalone vector writes clipboard");
      assert.equal(clipboardRef.current.node.type, "svg", "copied standalone vector unwraps to svg node");

      // Pasting while vector is selected must paste onto canvas, NOT add a second child to the vector wrapper
      pressMeta("v");
      assert.equal(liveState.items.length, 3, "Cmd+V while vector is selected adds a new canvas item");
      const origVecAfterPaste = liveState.items.find((i) => i.id === vecFrame.id) as FrameItem;
      assert.equal(origVecAfterPaste.children.length, 1, "original vector frame still has 1 child");
      assert.equal(isEditableVectorFrame(origVecAfterPaste), true, "original vector remains editable");
      const pastedVec = liveState.items[2] as FrameItem;
      assert.equal(isEditableVectorFrame(pastedVec), true, "pasted vector on canvas is editable");

      // (ii) Cmd+X on standalone vector cuts and removes it
      act(() => dispatchLive({ type: "SELECT_ITEM", itemId: pastedVec.id }));
      pressMeta("x");
      assert.equal(liveState.items.some((i) => i.id === pastedVec.id), false, "Cmd+X removes standalone vector");
      assert.ok(clipboardRef.current !== null && clipboardRef.current.node.type === "svg");

      // (iii) Drop vector into artboard -> select svg node -> Cmd+X -> deselect -> Cmd+V onto canvas
      act(() =>
        dispatchLive({
          type: "REPARENT_TO_ARTBOARD",
          itemId: vecFrame.id,
          artboardId: artboard.id,
          parentNodeId: "root-ab",
          index: -1,
          dropPos: { x: 80, y: 90 },
        }),
      );
      const abAfterDrop = liveState.items.find((i) => i.id === artboard.id) as ArtboardItem;
      const artboardSvg = (abAfterDrop.pageTree as DesignNode).children![0]!;
      assert.equal(artboardSvg.type, "svg");
      act(() => dispatchLive({ type: "SELECT_NODE", itemId: artboard.id, nodeId: artboardSvg.id }));
      pressMeta("x");
      const abAfterCut = liveState.items.find((i) => i.id === artboard.id) as ArtboardItem;
      assert.equal((abAfterCut.pageTree as DesignNode).children?.length ?? 0, 0, "Cmd+X removes svg from artboard");
      act(() => dispatchLive({ type: "DESELECT_ALL" }));
      pressMeta("v");
      const pastedFromArtboard = liveState.items.find((i) => i.kind === "frame") as FrameItem | undefined;
      assert.ok(pastedFromArtboard, "Cmd+V onto canvas creates vector item from cut artboard svg");
      assert.equal(pastedFromArtboard!.children.length, 1, "pasted vector is not an empty frame");
      assert.equal(isEditableVectorFrame(pastedFromArtboard), true, "cut artboard vector pasted onto canvas is editable");

      // (iv) Copy two text layers from artboard -> select standalone vector -> Cmd+V pastes BOTH layers onto canvas
      act(() => {
        dispatchLive({
          type: "INSERT_SECTION",
          itemId: artboard.id,
          index: 0,
          section: { id: "txt-a", type: "text", name: "Text A", style: {}, content: { text: "Alpha" } },
        });
        dispatchLive({
          type: "INSERT_SECTION",
          itemId: artboard.id,
          index: 1,
          section: { id: "txt-b", type: "text", name: "Text B", style: {}, content: { text: "Beta" } },
        });
        dispatchLive({
          type: "SET_SELECTED_NODES",
          itemId: artboard.id,
          nodeIds: ["txt-a", "txt-b"],
        });
      });
      pressMeta("c");
      const itemCountBeforeMultiPaste = liveState.items.length;
      act(() => dispatchLive({ type: "SELECT_ITEM", itemId: pastedFromArtboard!.id }));
      pressMeta("v");
      assert.equal(
        liveState.items.length,
        itemCountBeforeMultiPaste + 2,
        "Cmd+V while vector is selected pastes all copied layers (not just the first)",
      );
      const vectorAfterMultiPaste = liveState.items.find((i) => i.id === pastedFromArtboard!.id) as FrameItem;
      assert.equal(vectorAfterMultiPaste.children.length, 1, "selected vector wrapper remains untouched");
      assert.equal(isEditableVectorFrame(vectorAfterMultiPaste), true, "selected vector remains editable");

      // (v) Duplicate a vector, drop both copies into the same artboard, delete one -> the other survives
      const dupVecSrc = structuredClone(vecFrame);
      let dupState = createInitialReducerState({
        ...createEmptyCanvas(),
        items: [structuredClone(artboard), dupVecSrc],
      });
      dupState = canvasReducer(dupState, { type: "DUPLICATE_ITEM", itemId: dupVecSrc.id });
      const dupVecCopy = dupState.items.find((i) => i.kind === "frame" && i.id !== dupVecSrc.id) as FrameItem;
      assert.ok(dupVecCopy, "DUPLICATE_ITEM creates second vector frame");
      assert.notEqual(
        dupVecCopy.children[0]!.id,
        dupVecSrc.children[0]!.id,
        "duplicated vector frame gets a distinct internal child id",
      );
      dupState = canvasReducer(dupState, {
        type: "REPARENT_TO_ARTBOARD",
        itemId: dupVecSrc.id,
        artboardId: artboard.id,
        parentNodeId: "root-ab",
        index: -1,
        dropPos: { x: 40, y: 40 },
      });
      dupState = canvasReducer(dupState, {
        type: "REPARENT_TO_ARTBOARD",
        itemId: dupVecCopy.id,
        artboardId: artboard.id,
        parentNodeId: "root-ab",
        index: -1,
        dropPos: { x: 180, y: 40 },
      });
      const abWithBoth = dupState.items.find((i) => i.id === artboard.id) as ArtboardItem;
      const bothChildren = (abWithBoth.pageTree as DesignNode).children ?? [];
      assert.equal(bothChildren.length, 2, "both reparented vectors exist on the artboard");
      assert.notEqual(bothChildren[0]!.id, bothChildren[1]!.id, "reparented vectors have distinct layer IDs");
      dupState = canvasReducer(dupState, {
        type: "DELETE_SECTION",
        itemId: artboard.id,
        nodeId: bothChildren[0]!.id,
      });
      const abAfterOneDelete = dupState.items.find((i) => i.id === artboard.id) as ArtboardItem;
      const remaining = (abAfterOneDelete.pageTree as DesignNode).children ?? [];
      assert.equal(remaining.length, 1, "deleting one reparented vector keeps its duplicate");
      assert.equal(remaining[0]!.id, bothChildren[1]!.id);

      // (vi) Pasted 200x100 SVG with 100x50 mobile override renders at 100x50 on mobile breakpoint
      const mobileSvgFrame = designNodeToCanvasItem(
        {
          ...structuredClone(dropped!),
          style: { width: 200, height: 100 },
          responsiveOverrides: { mobile: { width: 100, height: 50 } },
        },
        40,
        40,
        1,
      ) as FrameItem;
      const { CanvasStoreProvider } = await import("../lib/canvas/canvas-store");
      const { CanvasFrame } = await import("../app/canvas-v1/components/CanvasFrame");
      const mobileState = createInitialReducerState({
        ...createEmptyCanvas(),
        activeBreakpoint: "mobile",
        items: [mobileSvgFrame],
      });
      const mobileMount = happyWindow.document.createElement("div");
      happyWindow.document.body.appendChild(mobileMount);
      const mobileRoot = createRoot(mobileMount as unknown as Element);
      act(() => {
        mobileRoot.render(
          React.createElement(
            CanvasStoreProvider,
            { state: mobileState, dispatch: () => {} },
            React.createElement(CanvasFrame, { item: mobileSvgFrame, zoom: 1 }),
          ),
        );
      });
      const renderedWrapper = mobileMount.querySelector(`[data-canvas-item-id="${mobileSvgFrame.id}"]`) as unknown as HTMLElement | null;
      const renderedSvgEl = mobileMount.querySelector('[data-node-type="svg"]') as unknown as HTMLElement | null;
      assert.ok(renderedWrapper && renderedSvgEl, "mobile CanvasFrame and child SVG mounted");
      assert.equal(renderedWrapper.style.width, "100px", "vector wrapper uses mobile override width");
      assert.equal(renderedSvgEl.style.width, "100px", "vector child SVG uses mobile override width");
      assert.equal(renderedSvgEl.style.height, "50px", "vector child SVG uses mobile override height");
      act(() => mobileRoot.unmount());

      // (vii) Pen editor extracts mobile-overridden vector at displayed 100x50 scale (not 200x100 desktop scale)
      const desktopExtracted = extractVectorDocumentFromFrame(mobileSvgFrame, "desktop");
      const mobileExtracted = extractVectorDocumentFromFrame(mobileSvgFrame, "mobile");
      const spanX = (d: VectorDocumentData) => {
        const xs = d.paths.flatMap((p) => p.anchors.map((a) => a.x));
        return Math.max(...xs) - Math.min(...xs);
      };
      const spanY = (d: VectorDocumentData) => {
        const ys = d.paths.flatMap((p) => p.anchors.map((a) => a.y));
        return Math.max(...ys) - Math.min(...ys);
      };
      assertNear(spanX(mobileExtracted), spanX(desktopExtracted) * 0.5, 0.05, "mobile pen extraction halves X span (100 vs 200)");
      assertNear(spanY(mobileExtracted), spanY(desktopExtracted) * 0.5, 0.05, "mobile pen extraction halves Y span (50 vs 100)");

      const mobileWithOpacity: FrameItem = {
        ...mobileSvgFrame,
        style: { ...mobileSvgFrame.style, width: 200, height: 100 },
        responsiveOverrides: { mobile: { width: 100, height: 50, opacity: 0.5 } },
      };
      const mobileSaved = updateVectorFrameItem(mobileWithOpacity, mobileExtracted, "mobile");
      assert.ok(mobileSaved, "updateVectorFrameItem succeeds on mobile breakpoint");
      assert.equal(mobileSaved.style?.width, undefined, "updateVectorFrameItem clears stale desktop style.width");
      assert.equal(mobileSaved.style?.height, undefined, "updateVectorFrameItem clears stale desktop style.height");
      assert.equal(mobileSaved.responsiveOverrides?.mobile?.width, undefined, "saving mobile pen edit clears stale mobile width");
      assert.equal(mobileSaved.responsiveOverrides?.mobile?.height, undefined, "saving mobile pen edit clears stale mobile height");
      assert.equal(mobileSaved.responsiveOverrides?.mobile?.opacity, 0.5, "saving mobile pen edit preserves non-size mobile overrides");

      // (viii) Pasting an SVG with visual styles (e.g. opacity) lifts them to the wrapper frame so they don't compound
      const styledSvgConverted = designNodeToCanvasItem(
        {
          ...structuredClone(dropped!),
          style: { width: 200, height: 100, opacity: 0.6 },
        },
        40,
        40,
        1,
      ) as FrameItem;
      assert.equal(styledSvgConverted.style.opacity, 0.6, "wrapper frame inherits SVG opacity");
      assert.equal(styledSvgConverted.children[0]!.style.opacity, undefined, "internal SVG child does not duplicate opacity");

      const unifiedSrc = readFileSync(join(root, "app/canvas-v1/components/UnifiedCanvasView.tsx"), "utf8");
      assert.ok(unifiedSrc.includes("activeBreakpoint={state.activeBreakpoint}"), "UnifiedCanvasView passes activeBreakpoint to CanvasPenOverlay");

      act(() => reactRoot.unmount());
      await happyWindow.close();
    }

    console.log(
      "[PASS] 7-atomic-vector-canvas-interactions: atomic vector selection, drag/breakout immunity, clipboard round-trips, healing, and reparenting verified",
    );
  }

  console.log("[proof:vector-pen] ok (7/7 checks passed)");
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
