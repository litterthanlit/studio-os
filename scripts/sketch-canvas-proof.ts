/**
 * Proof gate — Phase 1A SketchItem data model, compact path geometry,
 * target-relative redlining, reducer actions, byte budget, persistence, and
 * true 3-way merge (Plan 035).
 *
 * 100% offline, deterministic, zero network.
 *
 * Run: npm run proof:sketch-canvas
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import { normalizeRemoteCanvasState } from "../lib/canvas/canvas-convex-sync";
import { mergeCanvasStates, mergeSketchItems, type MergeCounters } from "../lib/canvas/canvas-merge";
import { stripCanvasForPersistence } from "../lib/canvas/canvas-persistence";
import {
  canvasReducer,
  createInitialReducerState,
  responsiveSyncArtboardIds,
} from "../lib/canvas/canvas-reducer";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { BREAKPOINT_WIDTHS } from "../lib/canvas/compose";
import {
  MAX_CANVAS_SKETCH_BYTES,
  MAX_SKETCH_POINTS,
  MAX_SKETCH_STROKES,
  SKETCH_DEFAULT_INK_DARK,
  SKETCH_DEFAULT_INK_LIGHT,
  SKETCH_HIGHLIGHTER_OPACITY,
  SKETCH_INK_SWATCHES,
  SKETCH_STROKE_WIDTHS,
  appendStrokeToSketch,
  buildSmoothSketchPathD,
  computeWorldBoundsForPoints,
  createSketchItemFromStroke,
  dequantizeSketchPoints,
  detachSketchFromTarget,
  enforceCanvasSketchByteBudget,
  findTopmostSketchTarget,
  hitTestSketchStroke,
  isValidSketchTarget,
  measureSketchItemsBytes,
  quantizeSketchPoints,
  resolveSketchWorldRect,
  sanitizeSketchItem,
  sanitizeSketchStroke,
  simplifySketchPoints,
  type SketchStroke,
} from "../lib/canvas/sketch-path";
import {
  createEmptyCanvas,
  isSketchItem,
  type ArtboardItem,
  type CanvasItem,
  type NoteItem,
  type SketchItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";

function makeArtboard(
  id: string,
  x: number,
  y: number,
  breakpoint: "desktop" | "mobile" = "desktop",
  siteId = "site-sketch-proof",
  name = breakpoint === "desktop" ? "Desktop 1440" : "Mobile 390",
): ArtboardItem {
  const tree: DesignNode = {
    id: `root-${id}`,
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", width: breakpoint === "desktop" ? 1440 : 390, height: 900 },
    children: [],
  };
  return {
    id,
    kind: "artboard",
    x,
    y,
    width: breakpoint === "desktop" ? 1440 : 390,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId,
    breakpoint,
    name,
    pageTree: tree,
  };
}

function makeCanvas(items: CanvasItem[]): UnifiedCanvasState {
  return { ...createEmptyCanvas(), items };
}

const cases: Array<[string, () => void]> = [];
function proofCase(name: string, fn: () => void) {
  cases.push([name, fn]);
}

// ─── 1. RDP simplification & point cap ──────────────────────────────────────

proofCase("1. RDP simplification reduces 300-point noisy stroke and caps at MAX_SKETCH_POINTS", () => {
  // 300-point noisy line from (0, 0) to (300, 150) with +-0.4px jitter
  const noisyLine = Array.from({ length: 300 }, (_, i) => ({
    x: i,
    y: i * 0.5 + Math.sin(i * 1.7) * 0.4,
  }));
  const simplifiedLine = simplifySketchPoints(noisyLine, 1.5);
  assert.ok(simplifiedLine.length <= 4, `expected <= 4 points for noisy straight line, got ${simplifiedLine.length}`);
  assert.deepEqual(simplifiedLine[0], noisyLine[0]);
  assert.deepEqual(simplifiedLine[simplifiedLine.length - 1], noisyLine[noisyLine.length - 1]);

  // 500-point high-amplitude zigzag that RDP cannot collapse -> must be capped at MAX_SKETCH_POINTS
  const zigzag = Array.from({ length: 500 }, (_, i) => ({
    x: i * 4,
    y: i % 2 === 0 ? 0 : 40,
  }));
  const capped = simplifySketchPoints(zigzag, 1.5);
  assert.equal(capped.length, MAX_SKETCH_POINTS, `expected cap at ${MAX_SKETCH_POINTS}`);
  assert.deepEqual(capped[0], zigzag[0], "first endpoint preserved");
  assert.deepEqual(capped[capped.length - 1], zigzag[zigzag.length - 1], "last endpoint preserved");

  // Closed loop (start === end) should not collapse to a single point
  const circle = Array.from({ length: 65 }, (_, i) => {
    const theta = (i / 64) * Math.PI * 2;
    return { x: 100 + Math.cos(theta) * 50, y: 100 + Math.sin(theta) * 50 };
  });
  const simplifiedCircle = simplifySketchPoints(circle, 1.5);
  assert.ok(simplifiedCircle.length >= 8, `closed loop should retain curve points, got ${simplifiedCircle.length}`);
});

// ─── 2. Quantization accuracy & sanitization ────────────────────────────────

proofCase("2. Half-pixel quantization round-trip accuracy and strict sanitizer", () => {
  assert.equal(SKETCH_INK_SWATCHES.length, 5);
  assert.equal(SKETCH_HIGHLIGHTER_OPACITY, 0.35);
  assert.deepEqual(SKETCH_STROKE_WIDTHS, { pen: 2.5, marker: 5, highlighter: 16 });
  assert.ok(
    SKETCH_INK_SWATCHES.some((s) => s.color === "#DC2626"),
    "curated redline crimson #DC2626 must be present",
  );
  assert.ok(
    !SKETCH_INK_SWATCHES.some((s) => s.color.toUpperCase() === "#E11D48"),
    "must not collide with #E11D48 Alt-hover spacing guide color",
  );

  const origin = { x: 100, y: 200 };
  const pts = [
    { x: 112.3, y: 215.7 },
    { x: 145.82, y: 260.11 },
    { x: 199.99, y: 299.49 },
  ];
  const flat = quantizeSketchPoints(pts, origin);
  assert.equal(flat.length, pts.length * 2);
  for (const v of flat) {
    assert.equal(Number.isInteger(v), true, `expected integer, got ${v}`);
  }
  const roundTrip = dequantizeSketchPoints(flat);
  assert.equal(roundTrip.length, pts.length);
  for (let i = 0; i < pts.length; i++) {
    const errX = Math.abs(origin.x + roundTrip[i]!.x - pts[i]!.x);
    const errY = Math.abs(origin.y + roundTrip[i]!.y - pts[i]!.y);
    assert.ok(errX <= 0.5, `x round-trip error ${errX} > 0.5px`);
    assert.ok(errY <= 0.5, `y round-trip error ${errY} > 0.5px`);
  }

  // Sanitizer strips rogue pathD, unknown keys, NaNs, clamps strokeWidth, falls back bad color
  const sanitized = sanitizeSketchStroke({
    id: "s-evil",
    points: [0, 0, 10.4, 20.6, Number.NaN, 5, 30, 40, 99], // trailing odd + NaN pair
    color: "javascript:alert(1)",
    strokeWidth: 999,
    style: "highlighter",
    pathD: "M 0 0 L 999 999",
    injected: "<script>alert(1)</script>",
  });
  assert.ok(sanitized);
  assert.equal("pathD" in sanitized, false, "pathD must be stripped");
  assert.equal("injected" in sanitized, false, "unknown keys must be stripped");
  assert.equal(sanitized.color, SKETCH_DEFAULT_INK_LIGHT);
  assert.equal(sanitized.strokeWidth, 24);
  assert.equal(sanitized.style, "highlighter");
  assert.equal(sanitized.points.length % 2, 0);
  assert.deepEqual(sanitized.points, [0, 0, 10, 21, 30, 40]);

  // Adaptive dark-mode ink #F0F0F2 accepted
  const darkInk = sanitizeSketchStroke({
    id: "s-dark",
    points: [2, 4, 8, 10],
    color: SKETCH_DEFAULT_INK_DARK,
    strokeWidth: 0.2,
  });
  assert.ok(darkInk);
  assert.equal(darkInk.color, "#F0F0F2");
  assert.equal(darkInk.strokeWidth, 1, "min strokeWidth clamped to 1");

  // All-invalid points rejected
  assert.equal(sanitizeSketchStroke({ id: "bad", points: [Number.NaN, Number.POSITIVE_INFINITY], color: "#1A1A1A", strokeWidth: 2 }), null);

  // sanitizeSketchItem deduplicates stroke IDs and caps at MAX_SKETCH_STROKES
  const manyStrokes: SketchStroke[] = Array.from({ length: MAX_SKETCH_STROKES + 25 }, (_, i) => ({
    id: `st-${i}`,
    points: [0, 0, 10, 10],
    color: "#DC2626",
    strokeWidth: 3,
  }));
  const cleanItem = sanitizeSketchItem({
    id: "sk-cap",
    kind: "sketch",
    x: Number.NaN,
    y: 10,
    width: 4,
    height: 4,
    zIndex: 5,
    locked: false,
    name: "  ",
    strokes: [manyStrokes[0]!, ...manyStrokes], // duplicate st-0
  });
  assert.equal(cleanItem.x, 0);
  assert.equal(cleanItem.width, 24);
  assert.equal(cleanItem.height, 24);
  assert.equal(cleanItem.name, "Sketch");
  assert.equal(cleanItem.visible, true);
  assert.equal(cleanItem.strokes.length, MAX_SKETCH_STROKES);
  assert.equal(cleanItem.strokes[0]!.id, "st-25", "oldest strokes trimmed, newest kept");
});

// ─── 3. buildSmoothSketchPathD ──────────────────────────────────────────────

proofCase("3. buildSmoothSketchPathD produces valid SVG paths for 0, 1, 2, and N points", () => {
  assert.equal(buildSmoothSketchPathD([]), "");
  assert.equal(buildSmoothSketchPathD([20, 30]), "M 10 15 L 10 15");
  assert.equal(buildSmoothSketchPathD([0, 0, 40, 20]), "M 0 0 L 20 10");

  const multi = buildSmoothSketchPathD([0, 0, 20, 40, 60, 20, 100, 80]);
  assert.ok(multi.startsWith("M 0 0 Q "), `expected M ... Q ... curve, got: ${multi}`);
  assert.ok(multi.includes(" Q "), "should include Q commands");
  assert.ok(multi.endsWith("50 40"), `expected path to end at final point (50, 40), got: ${multi}`);
  // Deterministic
  assert.equal(multi, buildSmoothSketchPathD([0, 0, 20, 40, 60, 20, 100, 80]));
});

// ─── 4. Target-relative redlining, lockstep move, no double-move & detach ───

proofCase("4. Target-relative redlining, lockstep move, multi-select MOVE_ITEMS, detach, and hitTest", () => {
  const artboard = makeArtboard("ab-1", 1200, 100);
  const stroke1Pts = [
    { x: 1300, y: 200 },
    { x: 1400, y: 250 },
  ];
  const bounds1 = computeWorldBoundsForPoints(stroke1Pts, 12);
  const sketch = createSketchItemFromStroke({
    id: "sk-redline",
    strokeId: "s1",
    points: stroke1Pts,
    color: "#DC2626",
    strokeWidth: SKETCH_STROKE_WIDTHS.pen,
    style: "pen",
    targetItemId: artboard.id,
    existingItems: [artboard],
  });

  assert.equal(isSketchItem(sketch), true);
  assert.equal(sketch.targetItemId, artboard.id);
  assert.equal(sketch.name, "Markup · Desktop 1440");
  assert.ok(sketch.zIndex > artboard.zIndex);
  // Stored relative to artboard origin (1200, 100)
  assert.equal(sketch.x, bounds1.x - artboard.x);
  assert.equal(sketch.y, bounds1.y - artboard.y);
  assert.equal("pathD" in sketch.strokes[0]!, false);

  // Append a second stroke extending up and left -> rebases existing points cleanly
  const stroke2Pts = [
    { x: 1240, y: 150 },
    { x: 1280, y: 180 },
  ];
  const expanded = appendStrokeToSketch(
    sketch,
    stroke2Pts,
    { id: "s2", color: "#4B57DB", strokeWidth: SKETCH_STROKE_WIDTHS.marker, style: "marker" },
    [artboard, sketch],
  );
  assert.equal(expanded.strokes.length, 2);
  const expandedRect = resolveSketchWorldRect(expanded, [artboard, expanded]);
  assert.equal(expandedRect.attached, true);
  // Verify rebased stroke1 still maps back to original world coordinates within 0.5px
  const rebasedPts1 = dequantizeSketchPoints(expanded.strokes[0]!.points);
  assert.ok(Math.abs(expandedRect.x + rebasedPts1[0]!.x - 1300) <= 0.5);
  assert.ok(Math.abs(expandedRect.y + rebasedPts1[0]!.y - 200) <= 0.5);

  // Hit-testing in world space hits topmost stroke
  assert.equal(hitTestSketchStroke(expanded, { x: 1260, y: 165 }, [artboard, expanded], 10), "s2");
  assert.equal(hitTestSketchStroke(expanded, { x: 1350, y: 225 }, [artboard, expanded], 10), "s1");
  assert.equal(hitTestSketchStroke(expanded, { x: 1900, y: 900 }, [artboard, expanded], 10), null);

  // Moving the artboard moves resolveSketchWorldRect in lockstep
  let reducerState = createInitialReducerState(makeCanvas([artboard, expanded]));
  reducerState = canvasReducer(reducerState, {
    type: "MOVE_ITEM",
    itemId: artboard.id,
    x: 1500,
    y: 350,
  });
  const movedSketch = reducerState.items.find((i): i is SketchItem => i.id === expanded.id)!;
  const movedRect = resolveSketchWorldRect(movedSketch, reducerState.items);
  assert.equal(movedRect.x, expandedRect.x + 300);
  assert.equal(movedRect.y, expandedRect.y + 250);

  // Multi-select MOVE_ITEMS of BOTH artboard + attached sketch must NOT double-move the sketch!
  reducerState = canvasReducer(reducerState, {
    type: "MOVE_ITEMS",
    itemIds: [artboard.id, expanded.id],
    dx: 100,
    dy: -50,
  });
  const afterBatchSketch = reducerState.items.find((i): i is SketchItem => i.id === expanded.id)!;
  const afterBatchRect = resolveSketchWorldRect(afterBatchSketch, reducerState.items);
  assert.equal(afterBatchRect.x, movedRect.x + 100, "sketch world X must move once, not twice");
  assert.equal(afterBatchRect.y, movedRect.y - 50, "sketch world Y must move once, not twice");
  assert.equal(afterBatchSketch.x, expanded.x, "relative X unchanged when moving together with target");
  assert.equal(afterBatchSketch.y, expanded.y, "relative Y unchanged when moving together with target");

  // Deleting the artboard detaches the sketch preserving exact world (x, y)
  const detachedState = canvasReducer(reducerState, {
    type: "REMOVE_ITEM",
    itemId: artboard.id,
  });
  const detachedSketch = detachedState.items.find((i): i is SketchItem => i.id === expanded.id)!;
  assert.ok(detachedSketch, "sketch must survive target deletion");
  assert.equal(detachedSketch.targetItemId, null);
  assert.equal(detachedSketch.x, afterBatchRect.x);
  assert.equal(detachedSketch.y, afterBatchRect.y);
  const detachedRect = resolveSketchWorldRect(detachedSketch, detachedState.items);
  assert.equal(detachedRect.attached, false);
  assert.equal(detachedRect.x, afterBatchRect.x);
  assert.equal(detachedRect.y, afterBatchRect.y);

  // Direct detachSketchFromTarget helper is idempotent once detached
  const detachedAgain = detachSketchFromTarget(detachedSketch, { x: 999, y: 999 });
  assert.equal(detachedAgain.x, detachedSketch.x);
  assert.equal(detachedAgain.y, detachedSketch.y);

  // REMOVE_ITEMS deleting BOTH artboard and attached sketch removes both cleanly
  const bothDeleted = canvasReducer(reducerState, {
    type: "REMOVE_ITEMS",
    itemIds: [artboard.id, expanded.id],
  });
  assert.equal(bothDeleted.items.length, 0);
});

// ─── 5. Per-canvas 128 KB byte budget ───────────────────────────────────────

proofCase("5. enforceCanvasSketchByteBudget trims oversized sketches deterministically under 128 KB", () => {
  const artboard = makeArtboard("ab-keep", 100, 100);
  const heavyPoints: number[] = [];
  for (let i = 0; i < MAX_SKETCH_POINTS; i++) {
    heavyPoints.push(i * 4, (i % 5) * 20);
  }

  // Create 3 heavy sketches totaling well over 128 KB
  const heavySketches: SketchItem[] = [0, 1, 2].map((idx) => ({
    id: `sk-heavy-${idx}`,
    kind: "sketch",
    x: idx * 200,
    y: 0,
    width: 400,
    height: 300,
    zIndex: idx + 2,
    locked: false,
    name: `Heavy ${idx + 1}`,
    targetItemId: null,
    visible: true,
    strokes: Array.from({ length: 60 }, (_, s) => ({
      id: `sk-${idx}-s-${s}`,
      points: heavyPoints,
      color: "#1A1A1A",
      strokeWidth: 2.5,
      style: "pen" as const,
      createdAt: 1_700_000_000_000 + s,
    })),
  }));

  const inputItems: CanvasItem[] = [artboard, ...heavySketches];
  const beforeBytes = measureSketchItemsBytes(inputItems);
  assert.ok(beforeBytes > MAX_CANVAS_SKETCH_BYTES, `expected oversubscribed bytes > ${MAX_CANVAS_SKETCH_BYTES}, got ${beforeBytes}`);

  const trimmedA = enforceCanvasSketchByteBudget(inputItems);
  const trimmedB = enforceCanvasSketchByteBudget(inputItems);
  const afterBytes = measureSketchItemsBytes(trimmedA);

  assert.ok(afterBytes <= MAX_CANVAS_SKETCH_BYTES, `expected <= ${MAX_CANVAS_SKETCH_BYTES}, got ${afterBytes}`);
  assert.ok(afterBytes > 0, "should retain strokes that fit within budget");
  assert.deepEqual(trimmedA, trimmedB, "budget trimming must be 100% deterministic");
  assert.equal(trimmedA[0], artboard, "non-sketch items must pass through untouched");

  // Verify oldest strokes were trimmed (newest stroke id survives)
  const keptSketches = trimmedA.filter(isSketchItem);
  assert.ok(keptSketches.length > 0);
  for (const sk of keptSketches) {
    assert.equal(sk.strokes[sk.strokes.length - 1]!.id.endsWith("-s-59"), true, "newest strokes preserved");
  }
});

// ─── 6. True 3-way merge ────────────────────────────────────────────────────

proofCase("6. True 3-way merge preserves local erasures and independent stroke additions", () => {
  const s1: SketchStroke = { id: "s1", points: [0, 0, 20, 20], color: "#1A1A1A", strokeWidth: 2.5, style: "pen" };
  const s2: SketchStroke = { id: "s2", points: [10, 10, 30, 30], color: "#DC2626", strokeWidth: 5, style: "marker" };
  const s3: SketchStroke = { id: "s3", points: [40, 40, 60, 60], color: "#4B57DB", strokeWidth: 2.5, style: "pen" };
  const s4: SketchStroke = { id: "s4", points: [70, 70, 90, 90], color: "#059669", strokeWidth: 16, style: "highlighter" };

  const baseSketch: SketchItem = {
    id: "sk-merge",
    kind: "sketch",
    x: 100,
    y: 100,
    width: 200,
    height: 200,
    zIndex: 2,
    locked: false,
    name: "Sketch 1",
    targetItemId: null,
    visible: true,
    strokes: [s1],
  };

  // Scenario A: Local erases s1, remote adds s2 -> merged keeps s1 erased AND includes s2
  const baseA = makeCanvas([baseSketch]);
  const localA = makeCanvas([{ ...baseSketch, strokes: [] }]);
  const remoteA = makeCanvas([{ ...baseSketch, strokes: [s1, s2] }]);
  const mergedA = mergeCanvasStates({ base: baseA, local: localA, remote: remoteA });
  const resultSketchA = mergedA.state.items.find(isSketchItem)!;
  assert.deepEqual(
    resultSketchA.strokes.map((s) => s.id),
    ["s2"],
    "s1 must stay erased while remote s2 is kept",
  );
  assert.equal(mergedA.conflicts.length, 0, "erasing s1 + adding s2 is conflict-free");
  assert.ok(mergedA.localChangesKept >= 1);

  // Scenario B: Local adds s3, remote adds s4 -> merged keeps s1, s4, s3
  const localB = makeCanvas([{ ...baseSketch, name: "Renamed Locally", strokes: [s1, s3] }]);
  const remoteB = makeCanvas([{ ...baseSketch, visible: false, strokes: [s1, s4] }]);
  const mergedB = mergeCanvasStates({ base: baseA, local: localB, remote: remoteB });
  const resultSketchB = mergedB.state.items.find(isSketchItem)!;
  assert.deepEqual(
    new Set(resultSketchB.strokes.map((s) => s.id)),
    new Set(["s1", "s3", "s4"]),
    "both s3 and s4 preserved alongside s1",
  );
  assert.equal(resultSketchB.name, "Renamed Locally", "independent local metadata change kept");
  assert.equal(resultSketchB.visible, false, "independent remote metadata change kept");
  assert.equal(mergedB.conflicts.length, 0);

  // Scenario C: Both modify s1 differently -> remote wins + conflict counted
  const counters: MergeCounters = { conflicts: 0, localKept: 0 };
  const conflictSketch = mergeSketchItems(
    baseSketch,
    { ...baseSketch, strokes: [{ ...s1, color: "#D97706" }] },
    { ...baseSketch, strokes: [{ ...s1, color: "#059669" }] },
    counters,
  );
  assert.equal(conflictSketch.strokes[0]!.color, "#059669");
  assert.equal(counters.conflicts, 1);
});

// ─── 7. Reducer actions, undo/redo, and persistence round-trip ──────────────

proofCase("7. Reducer sketch actions, undo/redo, and persistence round-trip", () => {
  const artboard = makeArtboard("ab-r", 200, 150);
  let state = createInitialReducerState(makeCanvas([artboard]));

  // PUSH_HISTORY + ADD_SKETCH_STROKE (create)
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Add stroke 1" });
  state = canvasReducer(state, {
    type: "ADD_SKETCH_STROKE",
    sketchId: "sk-session",
    targetItemId: artboard.id,
    strokeId: "st-1",
    points: [
      { x: 250, y: 200 },
      { x: 320, y: 240 },
    ],
    color: "#DC2626",
    strokeWidth: 2.5,
    style: "pen",
  });
  assert.equal(state.items.filter(isSketchItem).length, 1);

  // Append second stroke to same sketch session & target
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Add stroke 2" });
  state = canvasReducer(state, {
    type: "ADD_SKETCH_STROKE",
    sketchId: "sk-session",
    targetItemId: artboard.id,
    strokeId: "st-2",
    points: [
      { x: 260, y: 260 },
      { x: 340, y: 290 },
    ],
    color: "#4B57DB",
    strokeWidth: 5,
    style: "marker",
  });
  let sk = state.items.find((i): i is SketchItem => i.id === "sk-session")!;
  assert.equal(sk.strokes.length, 2);

  // Starting a stroke with a DIFFERENT targetItemId creates a new SketchItem (does not overwrite ID)
  state = canvasReducer(state, {
    type: "ADD_SKETCH_STROKE",
    sketchId: "sk-session",
    targetItemId: null,
    strokeId: "st-free",
    points: [
      { x: 10, y: 10 },
      { x: 80, y: 80 },
    ],
    color: "#1A1A1A",
    strokeWidth: 2.5,
  });
  assert.equal(state.items.filter(isSketchItem).length, 2);

  // UPDATE_SKETCH: detach targetItemId: null preserves exact world position
  const worldBeforeDetach = resolveSketchWorldRect(sk, state.items);
  state = canvasReducer(state, {
    type: "UPDATE_SKETCH",
    sketchId: "sk-session",
    patch: { name: "Hero Notes", label: "Tighten spacing", visible: false, targetItemId: null },
  });
  sk = state.items.find((i): i is SketchItem => i.id === "sk-session")!;
  assert.equal(sk.name, "Hero Notes");
  assert.equal(sk.label, "Tighten spacing");
  assert.equal(sk.visible, false);
  assert.equal(sk.targetItemId, null);
  assert.equal(sk.x, worldBeforeDetach.x);
  assert.equal(sk.y, worldBeforeDetach.y);

  // Persistence round-trip + hash stability
  const rogueInjected: UnifiedCanvasState = {
    ...state,
    items: state.items.map((item) =>
      item.id === "sk-session"
        ? ({
            ...item,
            strokes: (item as SketchItem).strokes.map((s) => ({
              ...s,
              pathD: "M 0 0 L 1 1",
            })),
          } as SketchItem)
        : item,
    ),
  };
  const persisted = stripCanvasForPersistence(rogueInjected);
  const remoteNormalized = normalizeRemoteCanvasState(JSON.parse(JSON.stringify(persisted)));
  const roundTrippedSketch = remoteNormalized.items.find((i): i is SketchItem => i.id === "sk-session")!;
  assert.equal("pathD" in roundTrippedSketch.strokes[0]!, false, "rogue pathD stripped on save & normalize");
  assert.equal(
    hashCanvasPersistState(persisted),
    hashCanvasPersistState(remoteNormalized),
    "persist hash stable across save/normalize round-trip",
  );

  // ERASE_SKETCH_STROKE removes single stroke, then removing last stroke removes empty sketch & cleans selection
  state = canvasReducer(state, { type: "SELECT_ITEM", itemId: "sk-session" });
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Erase st-1" });
  state = canvasReducer(state, { type: "ERASE_SKETCH_STROKE", sketchId: "sk-session", strokeId: "st-1" });
  assert.equal(state.items.find((i): i is SketchItem => i.id === "sk-session")!.strokes.length, 1);

  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Erase last stroke" });
  state = canvasReducer(state, { type: "ERASE_SKETCH_STROKE", sketchId: "sk-session", strokeId: "st-2" });
  assert.equal(state.items.some((i) => i.id === "sk-session"), false, "empty sketch auto-removed");
  assert.equal(state.selection.selectedItemIds.includes("sk-session"), false, "selection cleaned");

  // UNDO restores erased sketch, REDO removes it again
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(state.items.some((i) => i.id === "sk-session"), true, "undo restores sketch");
  state = canvasReducer(state, { type: "REDO" });
  assert.equal(state.items.some((i) => i.id === "sk-session"), false, "redo removes sketch");

  // CLEAR_SKETCH removes remaining free-floating sketch
  const freeSketch = state.items.find(isSketchItem)!;
  state = canvasReducer(state, { type: "SELECT_ITEM", itemId: freeSketch.id });
  state = canvasReducer(state, { type: "CLEAR_SKETCH", sketchId: freeSketch.id });
  assert.equal(state.items.filter(isSketchItem).length, 0);
  assert.deepEqual(state.selection.selectedItemIds, []);
});

// ─── 8. Desktop/mobile responsive non-sync check ────────────────────────────

proofCase("8. SketchItem never syncs across desktop/mobile responsive artboard counterparts", () => {
  const desktop = makeArtboard("ab-desktop", 100, 100, "desktop", "site-resp");
  const mobile = makeArtboard("ab-mobile", 1620, 100, "mobile", "site-resp");
  const redline = createSketchItemFromStroke({
    id: "sk-desktop-only",
    strokeId: "s-d1",
    points: [
      { x: 200, y: 200 },
      { x: 400, y: 260 },
    ],
    color: "#DC2626",
    strokeWidth: 2.5,
    targetItemId: desktop.id,
    existingItems: [desktop, mobile],
  });

  const items: CanvasItem[] = [desktop, mobile, redline];
  const syncIds = responsiveSyncArtboardIds(items, desktop);
  assert.equal(syncIds.has(desktop.id), true);
  assert.equal(syncIds.has(mobile.id), true);
  assert.equal(syncIds.has(redline.id), false, "SketchItem must never be in responsiveSyncArtboardIds");

  // Running a structural synced edit on desktop syncs to mobile and leaves SketchItems untouched
  let state = createInitialReducerState(makeCanvas(items));
  state = canvasReducer(state, {
    type: "INSERT_SECTION",
    itemId: desktop.id,
    section: {
      id: "sec-new",
      type: "frame",
      name: "New Section",
      style: { display: "flex", width: "fill", height: 200 },
      children: [],
    },
  });
  const sketchesAfter = state.items.filter(isSketchItem);
  assert.equal(sketchesAfter.length, 1, "no mirrored sketch created for mobile");
  assert.equal(sketchesAfter[0]!.targetItemId, desktop.id);
});

// ─── 9. Concurrent 3-way merge with origin expansion & dangling target detach ─

proofCase("9. 3-way merge rebases stroke origins on expansion, keeps erasures, and detaches deleted targets", () => {
  const strokeWorldPoints = (sketch: SketchItem, strokeId: string, items: CanvasItem[]) => {
    const rect = resolveSketchWorldRect(sketch, items);
    const stroke = sketch.strokes.find((s) => s.id === strokeId);
    assert.ok(stroke, `expected stroke ${strokeId} to exist`);
    return dequantizeSketchPoints(stroke.points).map((pt) => ({
      x: rect.x + pt.x,
      y: rect.y + pt.y,
    }));
  };

  // Base sketch with s1 at world (200, 200) -> (260, 240)
  const baseSketch = createSketchItemFromStroke({
    id: "sk-exp",
    strokeId: "s1",
    points: [
      { x: 200, y: 200 },
      { x: 260, y: 240 },
    ],
    color: "#1A1A1A",
    strokeWidth: 2.5,
    style: "pen",
  });
  const baseS1World = strokeWorldPoints(baseSketch, "s1", [baseSketch]);

  // (a) Local expands left (adding sLeft), remote expands right (adding sRight)
  const localLeft = appendStrokeToSketch(
    baseSketch,
    [
      { x: 110, y: 210 },
      { x: 150, y: 230 },
    ],
    { id: "sLeft", color: "#DC2626", strokeWidth: 2.5, style: "pen" },
    [baseSketch],
  );
  const remoteRight = appendStrokeToSketch(
    baseSketch,
    [
      { x: 320, y: 210 },
      { x: 380, y: 250 },
    ],
    { id: "sRight", color: "#4B57DB", strokeWidth: 2.5, style: "pen" },
    [baseSketch],
  );
  const sLeftExpected = strokeWorldPoints(localLeft, "sLeft", [localLeft]);
  const sRightExpected = strokeWorldPoints(remoteRight, "sRight", [remoteRight]);

  const mergedLR = mergeCanvasStates({
    base: makeCanvas([baseSketch]),
    local: makeCanvas([localLeft]),
    remote: makeCanvas([remoteRight]),
  });
  assert.equal(mergedLR.conflicts.length, 0, "left + right expansion must have 0 conflicts");
  const skLR = mergedLR.state.items.find(isSketchItem)!;
  assert.deepEqual(new Set(skLR.strokes.map((s) => s.id)), new Set(["s1", "sLeft", "sRight"]));
  assert.deepEqual(strokeWorldPoints(skLR, "s1", mergedLR.state.items), baseS1World, "s1 world coords exact");
  assert.deepEqual(strokeWorldPoints(skLR, "sLeft", mergedLR.state.items), sLeftExpected, "sLeft world coords exact");
  assert.deepEqual(strokeWorldPoints(skLR, "sRight", mergedLR.state.items), sRightExpected, "sRight world coords exact");
  assert.ok(skLR.x <= localLeft.x, "merged origin covers left expansion");
  assert.ok(skLR.x + skLR.width >= remoteRight.x + remoteRight.width, "merged width covers union");

  // (b) Both expand up-left -> 0 false conflicts, all world positions exact
  const localUpLeft = appendStrokeToSketch(
    baseSketch,
    [
      { x: 90, y: 120 },
      { x: 130, y: 150 },
    ],
    { id: "sUL1", color: "#D97706", strokeWidth: 5, style: "marker" },
    [baseSketch],
  );
  const remoteUpLeft = appendStrokeToSketch(
    baseSketch,
    [
      { x: 120, y: 80 },
      { x: 160, y: 110 },
    ],
    { id: "sUL2", color: "#059669", strokeWidth: 5, style: "marker" },
    [baseSketch],
  );
  const ul1Expected = strokeWorldPoints(localUpLeft, "sUL1", [localUpLeft]);
  const ul2Expected = strokeWorldPoints(remoteUpLeft, "sUL2", [remoteUpLeft]);

  const mergedUL = mergeCanvasStates({
    base: makeCanvas([baseSketch]),
    local: makeCanvas([localUpLeft]),
    remote: makeCanvas([remoteUpLeft]),
  });
  assert.equal(mergedUL.conflicts.length, 0, "both expanding up-left must produce 0 false conflicts");
  const skUL = mergedUL.state.items.find(isSketchItem)!;
  assert.deepEqual(new Set(skUL.strokes.map((s) => s.id)), new Set(["s1", "sUL1", "sUL2"]));
  assert.deepEqual(strokeWorldPoints(skUL, "s1", mergedUL.state.items), baseS1World);
  assert.deepEqual(strokeWorldPoints(skUL, "sUL1", mergedUL.state.items), ul1Expected);
  assert.deepEqual(strokeWorldPoints(skUL, "sUL2", mergedUL.state.items), ul2Expected);

  // (c) Local erases s1 while remote expands left adding s3 (rebasing remote's s1) -> s1 MUST stay erased, 0 conflicts
  const localErased: SketchItem = { ...baseSketch, strokes: [] };
  const remoteExpandedLeft = appendStrokeToSketch(
    baseSketch,
    [
      { x: 80, y: 180 },
      { x: 140, y: 220 },
    ],
    { id: "s3", color: "#DC2626", strokeWidth: 2.5, style: "pen" },
    [baseSketch],
  );
  const s3Expected = strokeWorldPoints(remoteExpandedLeft, "s3", [remoteExpandedLeft]);

  const mergedErase = mergeCanvasStates({
    base: makeCanvas([baseSketch]),
    local: makeCanvas([localErased]),
    remote: makeCanvas([remoteExpandedLeft]),
  });
  assert.equal(mergedErase.conflicts.length, 0, "erasing s1 while remote expands left must have 0 conflicts");
  const skErase = mergedErase.state.items.find(isSketchItem)!;
  assert.deepEqual(skErase.strokes.map((s) => s.id), ["s3"], "s1 must NOT be resurrected by remote rebase");
  assert.deepEqual(strokeWorldPoints(skErase, "s3", mergedErase.state.items), s3Expected);

  // (d) Remote deletes target artboard while local edits attached sketch -> sketch detaches preserving exact world position
  const artboard = makeArtboard("ab-del-merge", 1200, 150);
  const attachedBase = createSketchItemFromStroke({
    id: "sk-attached-merge",
    strokeId: "sa1",
    points: [
      { x: 1280, y: 220 },
      { x: 1360, y: 280 },
    ],
    color: "#DC2626",
    strokeWidth: 2.5,
    targetItemId: artboard.id,
    existingItems: [artboard],
  });
  const attachedLocalEdited = appendStrokeToSketch(
    attachedBase,
    [
      { x: 1300, y: 310 },
      { x: 1380, y: 340 },
    ],
    { id: "sa2", color: "#4B57DB", strokeWidth: 2.5 },
    [artboard, attachedBase],
  );
  const expectedWorldBeforeMerge = resolveSketchWorldRect(attachedLocalEdited, [artboard, attachedLocalEdited]);

  const mergedDeletedTarget = mergeCanvasStates({
    base: makeCanvas([artboard, attachedBase]),
    local: makeCanvas([artboard, attachedLocalEdited]),
    remote: makeCanvas([attachedBase]), // remote deleted artboard, left sketch alone
  });
  assert.equal(mergedDeletedTarget.state.items.some((i) => i.id === artboard.id), false, "deleted artboard stays deleted");
  const survivingSketch = mergedDeletedTarget.state.items.find(isSketchItem)!;
  assert.ok(survivingSketch, "locally edited sketch survives");
  assert.equal(survivingSketch.targetItemId, null, "dangling targetItemId detached to null");
  assert.equal(survivingSketch.x, expectedWorldBeforeMerge.x, "world X preserved on detach");
  assert.equal(survivingSketch.y, expectedWorldBeforeMerge.y, "world Y preserved on detach");
});

// ─── 10. Zero half-pixel drift on fractional origin expansion ───────────────

proofCase("10. appendStrokeToSketch preserves exact stroke world coordinates on fractional origins (zero drift)", () => {
  const artboard = makeArtboard("ab-frac", 100.3, 200.7);
  const sketch: SketchItem = {
    id: "sk-frac",
    kind: "sketch",
    x: 50.1, // currentWorld.x = 150.4 (fractional!)
    y: 40.1, // currentWorld.y = 240.8 (fractional!)
    width: 100,
    height: 100,
    zIndex: 2,
    locked: false,
    name: "Fractional",
    targetItemId: artboard.id,
    visible: true,
    strokes: [
      { id: "st-orig", points: [20, 30, 80, 90], color: "#1A1A1A", strokeWidth: 2.5, style: "pen" },
    ],
  };

  const beforeRect = resolveSketchWorldRect(sketch, [artboard, sketch]);
  const beforeWorld = dequantizeSketchPoints(sketch.strokes[0]!.points).map((p) => ({
    x: beforeRect.x + p.x,
    y: beforeRect.y + p.y,
  }));

  // Expand both left and up with multiple sequential strokes
  let current = sketch;
  const expansions = [
    [{ x: 110.2, y: 205.6 }, { x: 130.8, y: 220.4 }],
    [{ x: 60.7, y: 150.3 }, { x: 90.1, y: 175.9 }],
    [{ x: 15.9, y: 100.2 }, { x: 40.3, y: 120.8 }],
  ];
  for (let i = 0; i < expansions.length; i++) {
    current = appendStrokeToSketch(
      current,
      expansions[i]!,
      { id: `st-exp-${i}`, color: "#DC2626", strokeWidth: 2.5 },
      [artboard, current],
    );
  }

  const afterRect = resolveSketchWorldRect(current, [artboard, current]);
  const afterWorld = dequantizeSketchPoints(current.strokes[0]!.points).map((p) => ({
    x: afterRect.x + p.x,
    y: afterRect.y + p.y,
  }));

  for (let i = 0; i < beforeWorld.length; i++) {
    assert.ok(
      Math.abs(afterWorld[i]!.x - beforeWorld[i]!.x) < 0.001,
      `x drifted: ${beforeWorld[i]!.x} -> ${afterWorld[i]!.x}`,
    );
    assert.ok(
      Math.abs(afterWorld[i]!.y - beforeWorld[i]!.y) < 0.001,
      `y drifted: ${beforeWorld[i]!.y} -> ${afterWorld[i]!.y}`,
    );
  }
});

// ─── 11. Invalid targets rejected/cleared ───────────────────────────────────

proofCase("11. Invalid sketch targets (sketch, note, arrow, self-id) are rejected/cleared", () => {
  const artboard = makeArtboard("ab-valid", 100, 100);
  const note: NoteItem = {
    id: "note-1",
    kind: "note",
    x: 400,
    y: 400,
    width: 200,
    height: 120,
    zIndex: 2,
    locked: false,
    text: "Sticky",
    color: "#FEF3C7",
  };
  const otherSketch = createSketchItemFromStroke({
    id: "sk-other",
    strokeId: "so1",
    points: [{ x: 10, y: 10 }, { x: 50, y: 50 }],
    color: "#1A1A1A",
    strokeWidth: 2.5,
  });

  assert.equal(isValidSketchTarget(artboard), true);
  assert.equal(isValidSketchTarget(note), false);
  assert.equal(isValidSketchTarget(otherSketch), false);

  // createSketchItemFromStroke ignores invalid targets (sketch or note)
  const overOtherSketch = createSketchItemFromStroke({
    id: "sk-child",
    strokeId: "sc1",
    points: [{ x: 20, y: 20 }, { x: 60, y: 60 }],
    color: "#DC2626",
    strokeWidth: 2.5,
    targetItemId: otherSketch.id,
    existingItems: [artboard, note, otherSketch],
  });
  assert.equal(overOtherSketch.targetItemId, null);

  const overNote = createSketchItemFromStroke({
    id: "sk-over-note",
    strokeId: "sn1",
    points: [{ x: 420, y: 420 }, { x: 460, y: 460 }],
    color: "#DC2626",
    strokeWidth: 2.5,
    targetItemId: note.id,
    existingItems: [artboard, note, otherSketch],
  });
  assert.equal(overNote.targetItemId, null);

  // sanitizeSketchItem clears self-targeting (targetItemId === id)
  const selfTarget = sanitizeSketchItem({ ...otherSketch, targetItemId: otherSketch.id });
  assert.equal(selfTarget.targetItemId, null);

  // resolveSketchWorldRect ignores invalid targets even if manually injected
  const rogueAttached: SketchItem = { ...overOtherSketch, targetItemId: note.id };
  const resolved = resolveSketchWorldRect(rogueAttached, [artboard, note, otherSketch, rogueAttached]);
  assert.equal(resolved.attached, false);
  assert.equal(resolved.x, rogueAttached.x);

  // UPDATE_SKETCH refuses attaching to another sketch or note or self
  let state = createInitialReducerState(makeCanvas([artboard, note, otherSketch, overOtherSketch]));
  state = canvasReducer(state, {
    type: "UPDATE_SKETCH",
    sketchId: overOtherSketch.id,
    patch: { targetItemId: otherSketch.id },
  });
  assert.equal(
    (state.items.find((i) => i.id === overOtherSketch.id) as SketchItem).targetItemId,
    null,
    "UPDATE_SKETCH must not attach to another sketch",
  );
  state = canvasReducer(state, {
    type: "UPDATE_SKETCH",
    sketchId: overOtherSketch.id,
    patch: { targetItemId: note.id },
  });
  assert.equal(
    (state.items.find((i) => i.id === overOtherSketch.id) as SketchItem).targetItemId,
    null,
    "UPDATE_SKETCH must not attach to a note",
  );
  state = canvasReducer(state, {
    type: "UPDATE_SKETCH",
    sketchId: overOtherSketch.id,
    patch: { targetItemId: artboard.id },
  });
  assert.equal(
    (state.items.find((i) => i.id === overOtherSketch.id) as SketchItem).targetItemId,
    artboard.id,
    "UPDATE_SKETCH allows attaching to a valid artboard",
  );
});

// ─── 12. ADD_ITEM & UPDATE_ITEM sanitize sketches and enforce caps ──────────

proofCase("12. ADD_ITEM and UPDATE_ITEM sanitize rogue pathD, oversized ids, and enforce byte budget", () => {
  const longId = `sk-${"a".repeat(250)}`;
  const longTargetId = `ab-${"b".repeat(250)}`;
  const rawRogueSketch = {
    id: longId,
    kind: "sketch",
    x: 10,
    y: 20,
    width: 100,
    height: 100,
    zIndex: 1,
    locked: false,
    name: "Rogue",
    targetItemId: longTargetId,
    strokes: [
      {
        id: "s-rogue",
        points: [0, 0, 20, 20],
        color: "not-a-hex",
        strokeWidth: 99,
        pathD: "M 0 0 L 999 999",
      },
    ],
  } as unknown as SketchItem;

  let state = createInitialReducerState(makeCanvas([]));
  state = canvasReducer(state, { type: "ADD_ITEM", item: rawRogueSketch });
  const added = state.items[0] as SketchItem;
  assert.equal(added.id.length, 120, "id capped to 120 chars");
  assert.equal(added.targetItemId!.length, 120, "targetItemId capped to 120 chars");
  assert.equal("pathD" in added.strokes[0]!, false, "ADD_ITEM strips rogue pathD");
  assert.equal(added.strokes[0]!.color, "#1A1A1A", "ADD_ITEM sanitizes invalid color");
  assert.equal(added.strokes[0]!.strokeWidth, 24, "ADD_ITEM clamps strokeWidth");

  // UPDATE_ITEM injecting rogue pathD and self-target is sanitized
  state = canvasReducer(state, {
    type: "UPDATE_ITEM",
    itemId: added.id,
    changes: {
      targetItemId: added.id,
      strokes: [
        {
          id: "s-updated",
          points: [4, 4, 16, 16],
          color: "#4B57DB",
          strokeWidth: 3,
          pathD: "M 1 2 L 3 4",
        } as unknown as SketchStroke,
      ],
    } as Partial<SketchItem>,
  });
  const updated = state.items[0] as SketchItem;
  assert.equal(updated.targetItemId, null, "UPDATE_ITEM clears self-target");
  assert.equal("pathD" in updated.strokes[0]!, false, "UPDATE_ITEM strips rogue pathD");
});

// ─── 13. Phase 1B UI structural checks ───────────────────────────────────────

proofCase("13. Phase 1B UI contracts: grouped highlighter <g>, dock Sketch (B), Sketch-only E eraser", () => {
  const canvasSketchSrc = readFileSync("app/canvas-v1/components/CanvasSketch.tsx", "utf8");
  const canvasSketchCode = canvasSketchSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const highlighterGroupMatches = canvasSketchCode.match(/<g\s+opacity=\{SKETCH_HIGHLIGHTER_OPACITY\}>/g) ?? [];
  assert.equal(
    highlighterGroupMatches.length,
    1,
    "CanvasSketch.tsx must group all highlighter strokes inside a single <g opacity={SKETCH_HIGHLIGHTER_OPACITY}>",
  );
  assert.ok(
    canvasSketchCode.indexOf("<g opacity={SKETCH_HIGHLIGHTER_OPACITY}>") <
      canvasSketchCode.indexOf("{inkStrokes.map("),
    "CanvasSketch.tsx must render highlighter group before ink strokes",
  );

  const transportBarSrc = readFileSync("app/canvas-v1/components/EditorTransportBar.tsx", "utf8");
  assert.match(
    transportBarSrc,
    /id:\s*"sketch"[\s\S]*?shortcut:\s*"B"[\s\S]*?icon:\s*IconSketchBrush/,
    'EditorTransportBar.tsx must register "sketch" (B) with IconSketchBrush',
  );
  const penIdx = transportBarSrc.indexOf('id: "pen"');
  const sketchIdx = transportBarSrc.indexOf('id: "sketch"');
  const rulerIdx = transportBarSrc.indexOf('id: "ruler"');
  assert.ok(
    penIdx !== -1 && sketchIdx > penIdx && sketchIdx < rulerIdx,
    'EditorTransportBar.tsx must place "sketch" right after "pen"',
  );

  const keyboardSrc = readFileSync("app/canvas-v1/hooks/useCanvasKeyboard.ts", "utf8");
  assert.match(
    keyboardSrc,
    /b:\s*"sketch",\s*B:\s*"sketch"/,
    'useCanvasKeyboard.ts must map bare B to "sketch"',
  );
  assert.match(
    keyboardSrc,
    /activeTool\s*===\s*"sketch"[\s\S]*?onToggleSketchEraser[\s\S]*?\(e\.key\s*===\s*"e"\s*\|\|\s*e\.key\s*===\s*"E"\)/,
    'useCanvasKeyboard.ts must strictly scope E eraser toggle to activeTool === "sketch"',
  );
  assert.ok(
    keyboardSrc.includes('type: "MOVE_ITEMS"') && keyboardSrc.includes('type: "REMOVE_ITEMS"'),
    "useCanvasKeyboard.ts must dispatch MOVE_ITEMS and REMOVE_ITEMS for multi-item operations",
  );

  // Design system hygiene across new Sketch UI files: no rounded-xl/rounded-lg or backdrop-blur
  const uiFiles = [
    "app/canvas-v1/components/CanvasSketch.tsx",
    "app/canvas-v1/components/CanvasSketchOverlay.tsx",
    "app/canvas-v1/components/SketchSubBar.tsx",
    "app/canvas-v1/components/inspector/SketchItemInspector.tsx",
  ];
  for (const file of uiFiles) {
    const src = readFileSync(file, "utf8");
    assert.equal(/\brounded-(?:xl|lg)\b/.test(src), false, `${file} must not use rounded-xl or rounded-lg`);
    assert.equal(/\bbackdrop-blur/.test(src), false, `${file} must not use backdrop-blur`);
  }
});

// ─── 14. Agent delete_item detach & Mobile-view hit-testing (PR #113) ───────

proofCase("14. Agent delete_item detaches redlines to world coords & Mobile view hit-test respects mobile width", () => {
  // Agent delete_item must detach target-relative redlines preserving world (x, y)
  const target = makeArtboard("ab-agent-del", 1200, 900);
  const redline: SketchItem = {
    id: "sk-agent-del",
    kind: "sketch",
    x: 28,
    y: 28,
    width: 120,
    height: 80,
    zIndex: 5,
    locked: false,
    name: "Redline 1",
    targetItemId: target.id,
    visible: true,
    strokes: [
      { id: "s1", points: [0, 0, 40, 40], color: "#DC2626", strokeWidth: 2.5, style: "pen" },
    ],
  };

  const beforeState = makeCanvas([target, redline]);
  const res = applyCanvasAgentOperations(beforeState, [
    { type: "delete_item", itemId: target.id },
  ]);
  assert.deepEqual(res.errors, []);
  const surviving = res.state.items.find((i): i is SketchItem => i.id === redline.id);
  assert.ok(surviving, "redline sketch survives agent delete_item");
  assert.equal(surviving.targetItemId, null, "redline detaches from deleted target");
  assert.equal(surviving.x, 1228, "detached redline preserves world X (1200 + 28)");
  assert.equal(surviving.y, 928, "detached redline preserves world Y (900 + 28)");

  // Mobile-view hit-testing must use rendered mobile width instead of desktop item.width
  const desktopBoard = makeArtboard("ab-mobile-hit", 100, 100, "desktop");
  assert.equal(desktopBoard.width, BREAKPOINT_WIDTHS.desktop);
  const insideMobilePt = { x: 100 + BREAKPOINT_WIDTHS.mobile - 20, y: 200 };
  const beyondMobilePt = { x: 100 + BREAKPOINT_WIDTHS.mobile + 90, y: 200 };

  assert.equal(
    findTopmostSketchTarget(insideMobilePt, [desktopBoard], "mobile")?.id,
    desktopBoard.id,
    "point inside visible Mobile artboard attaches",
  );
  assert.equal(
    findTopmostSketchTarget(beyondMobilePt, [desktopBoard], "mobile"),
    null,
    "point 90px past visible Mobile artboard stays free-floating",
  );
  assert.equal(
    findTopmostSketchTarget(beyondMobilePt, [desktopBoard], "desktop")?.id,
    desktopBoard.id,
    "same point attaches in Desktop view where artboard is 1440px wide",
  );

  const unifiedCanvasSrc = readFileSync("app/canvas-v1/components/UnifiedCanvasView.tsx", "utf8");
  assert.ok(
    unifiedCanvasSrc.includes("activeBreakpoint={state.activeBreakpoint}"),
    "UnifiedCanvasView passes activeBreakpoint to CanvasSketchOverlay",
  );
});

// ─── Runner ──────────────────────────────────────────────────────────────────

let passed = 0;
for (const [name, fn] of cases) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}
console.log(`\nproof:sketch-canvas passed (${passed}/${cases.length} cases)`);
