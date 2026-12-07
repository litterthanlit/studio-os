/**
 * Proof gate — Layout Precision & Asset Export (Wave 3A).
 *
 * Verifies:
 * 1. `maxHeight` End-to-End:
 *    - Validator accepts numeric `maxHeight` and safe CSS strings (`"60vh"`, `"none"`),
 *      rejects unsafe CSS injection strings (`"100px; background: url(evil)"`).
 *    - Mobile clear `OVERRIDE_CLEARED_VALUE.maxHeight = "none"` survives JSON round-trip,
 *      `validateAndNormalizeDesignTree`, and `resolveEffectiveStyle(..., "mobile")`.
 *    - `designStyleToCSS`, `designNodeToHTML`, `designNodeToTSX` (`max-h-[320px]` / `max-h-none`),
 *      and `childWrapperStyle` (flex-column cap) emit `maxHeight` accurately.
 *    - Mounted `DesignNodeInspector` renders `Max height` (`leading="H"`), writes `style.maxHeight`,
 *      shows mobile override dot, and resets cleanly.
 * 2. Absolute Breakout Constraints Math, Reducer Resize & Mounted `ConstraintsControl`:
 *    - Pure `applyConstraintsToRect` covers all 5 horizontal × 5 vertical modes, `>= 1px` clamp,
 *      and `oldParent <= 0` safety.
 *    - Reducer `UPDATE_NODE_STYLE` (parent frame resize on desktop and mobile) and `UPDATE_ITEM`
 *      (top-level `ArtboardItem` / `FrameItem` resize) move/stretch/scale pinned direct absolute
 *      children while leaving default `"left"`/`"top"` untouched, with full Undo/Redo.
 *    - `cloneDesignNodeWithIdMap` deep-clones `constraints`, and `validateAndNormalizeDesignTree`
 *      strips invalid enum values.
 *    - Mounted `DesignNodeInspector` on a Breakout frame renders `ConstraintsControl`
 *      (`Pin right`, `Pin bottom`, `Center constraints`, `Horizontal constraint`, `Vertical constraint`),
 *      clicking `Pin right` toggles `"left-right"`, switching back to `Flow` clears `constraints`,
 *      and component instances disable all constraint controls with `"Controlled by master component"`.
 * 3. Multi-Select Smart Distribute, Tidy Up, Smart Spacing & Swap:
 *    - Pure `computeRectAlignment` (all 6 directions), `computeRectDistribution` (`horizontal`/`vertical`),
 *      `computeTidyUp` (row, column, 2D 2×2 grid detection, median gap, explicit `gap`),
 *      `computeSwapPositions`, `getCommonSelectionGap`.
 *    - Reducer `ALIGN_NODES`, `DISTRIBUTE_NODES`, `TIDY_UP_NODES` (explicit `gap`), and `SWAP_NODES`
 *      on both `ArtboardItem` (with `responsiveSyncArtboardIds` desktop↔mobile sync) and `FrameItem`,
 *      testing both absolute `(x, y)` swap and flow sibling child-order swap + 1-step `UNDO`.
 *    - Reducer `ALIGN_ITEMS`, `DISTRIBUTE_ITEMS`, `TIDY_UP_ITEMS` (explicit `gap`), and `SWAP_ITEMS`
 *      on canvas items (confirming locked items are never moved + 1-step `UNDO`).
 * 4. Raw `.svg` & Asset Export Helpers (`lib/canvas/asset-export.ts`):
 *    - `buildAssetFilename` (`hero-card.png`, `hero-card@2x.png`, `hero-card@3x.webp`,
 *      `logo-mark.svg`, special-char slug fallback).
 *    - `canExportRawSvg` (`true` for `svg`, `icon`, editable vector frames, single-svg wrapper frames;
 *      `false` for plain text or multi-child frames).
 *    - `serializeNodeToStandaloneSvg` for editable vector frame (`vectorData` with compound `holes`
 *      and non-printing construction guides), Lucide `icon` node resolving `currentColor` to `#4B57DB`,
 *      and raw `svg` node (`svgElements` and `svgMarkup` fallback).
 * 5. Repo & Design-System Hygiene Gate:
 *    - `ConstraintsControl.tsx`, `MultiSelectActionBar.tsx`, `InspectorPanelV3.tsx`, `ExportPopover.tsx`
 *      have zero `rounded-lg`/`rounded-xl`/`backdrop-blur`/`text-[#A0A0A0]`.
 *    - `ExportPopover.tsx` has zero `transition-colors`/`bg-white`/`#4B57DB`.
 *
 * Run: npm run proof:layout-precision-export
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Install minimal DOM before React / react-dom/client are loaded.
import {
  type FakeElement,
  all,
  byAttr,
  document as fakeDocument,
  first,
  noopEvent,
  reactProps,
} from "./lib/fake-inspector-dom";

import {
  buildAssetFilename,
  canExportRawSvg,
  computeTransformedExportBox,
  serializeNodeToStandaloneSvg,
} from "../lib/canvas/asset-export";
import {
  OVERRIDE_CLEARED_VALUE,
  resolveEffectiveStyle,
} from "../lib/canvas/breakpoint-override";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import {
  applyNodeStylePatch,
  canvasReducer,
  createInitialReducerState,
  responsiveSyncArtboardIds,
  type CanvasAction,
  type CanvasReducerState,
} from "../lib/canvas/canvas-reducer";
import {
  HORIZONTAL_CONSTRAINTS,
  VERTICAL_CONSTRAINTS,
  applyConstraintsToRect,
  type HorizontalConstraint,
  type VerticalConstraint,
} from "../lib/canvas/constraints";
import {
  cloneDesignNodeWithIdMap,
  findDesignNodeById,
  type ComponentMaster,
  type DesignNode,
} from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import {
  sanitizeUserStyle,
  validateAndNormalizeDesignTree,
} from "../lib/canvas/design-tree-validator";
import {
  computeRectAlignment,
  computeRectDistribution,
  computeSwapPositions,
  computeTidyUp,
  getCanvasItemDisplayBounds,
  getCommonSelectionGap,
  resolveNodeLayoutRects,
  type LayoutRect,
} from "../lib/canvas/multi-select-helpers";
import { childWrapperStyle } from "../lib/canvas/node-content-style";
import {
  DEFAULT_VECTOR_STYLE,
  vectorDocumentToFrameItem,
  type VectorDocumentData,
} from "../lib/canvas/pen-path";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type CanvasItem,
  type FrameItem,
} from "../lib/canvas/unified-canvas-state";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRel = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function makeArtboard(
  id: string,
  breakpoint: "desktop" | "mobile",
  children: DesignNode[],
  opts?: { siteId?: string; width?: number; height?: number; x?: number; y?: number },
): ArtboardItem {
  const width = opts?.width ?? (breakpoint === "mobile" ? 375 : 1440);
  const height = opts?.height ?? 900;
  return {
    id,
    kind: "artboard",
    x: opts?.x ?? 0,
    y: opts?.y ?? 0,
    width,
    height,
    zIndex: 1,
    locked: false,
    siteId: opts?.siteId ?? `site-${id}`,
    breakpoint,
    name: id,
    pageTree: {
      id: `${id}-root`,
      type: "frame",
      name: "Page",
      style: { width: "fill" },
      children,
    },
  };
}

function makeFrameItem(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  children: DesignNode[] = [],
  opts?: { locked?: boolean; zIndex?: number },
): FrameItem {
  return {
    id,
    kind: "frame",
    name: id,
    x,
    y,
    width,
    height,
    zIndex: opts?.zIndex ?? 1,
    locked: opts?.locked ?? false,
    style: { width, height },
    children,
  };
}

function getItem(state: CanvasReducerState, itemId: string): CanvasItem {
  const item = state.items.find((i) => i.id === itemId);
  assert.ok(item, `canvas item "${itemId}" exists`);
  return item;
}

function getNode(state: CanvasReducerState, itemId: string, nodeId: string): DesignNode {
  const tree = getNodeTree(getItem(state, itemId));
  assert.ok(tree, `item "${itemId}" exposes a DesignNode tree via getNodeTree()`);
  const node = findDesignNodeById(tree, nodeId);
  assert.ok(node, `node "${nodeId}" exists in "${itemId}"`);
  return node;
}

function dispatchAll(state: CanvasReducerState, actions: CanvasAction[]): CanvasReducerState {
  return actions.reduce((acc, action) => canvasReducer(acc, action), state);
}

async function main() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { CanvasContext } = await import("../lib/canvas/canvas-context");
  const { DesignNodeInspector } = await import(
    "../app/canvas-v1/components/inspector/DesignNodeInspector"
  );

  const summary: string[] = [];

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. `maxHeight` End-to-End
  // ═══════════════════════════════════════════════════════════════════════════
  {
    // 1a. Validator accepts numeric + safe CSS strings, rejects unsafe CSS injection strings
    const rawTree = {
      id: "page-root",
      type: "frame",
      name: "Page",
      style: { width: "fill" },
      children: [
        {
          id: "mh-num",
          type: "frame",
          name: "Numeric MaxH",
          style: { maxHeight: 320 },
          children: [],
        },
        {
          id: "mh-vh",
          type: "frame",
          name: "VH MaxH",
          style: { maxHeight: " 60vh " },
          children: [],
        },
        {
          id: "mh-none",
          type: "frame",
          name: "None MaxH",
          style: { maxHeight: "none" },
          children: [],
        },
        {
          id: "mh-evil",
          type: "frame",
          name: "Evil MaxH",
          style: { maxHeight: "100px; background: url(evil)" },
          children: [],
        },
        {
          id: "mh-neg",
          type: "frame",
          name: "Neg MaxH",
          style: { maxHeight: -20 },
          children: [],
        },
      ],
    };

    const validated = validateAndNormalizeDesignTree(rawTree);
    assert.equal(validated.ok, true, "tree with maxHeight variants validates");
    if (!validated.ok) throw new Error("unreachable");

    assert.equal(findDesignNodeById(validated.tree, "mh-num")?.style.maxHeight, 320);
    assert.equal(findDesignNodeById(validated.tree, "mh-vh")?.style.maxHeight, "60vh");
    assert.equal(findDesignNodeById(validated.tree, "mh-none")?.style.maxHeight, "none");
    assert.equal(
      findDesignNodeById(validated.tree, "mh-evil")?.style.maxHeight,
      undefined,
      "validator strips unsafe CSS string from maxHeight",
    );
    assert.equal(
      findDesignNodeById(validated.tree, "mh-neg")?.style.maxHeight,
      undefined,
      "validator strips negative numeric maxHeight",
    );

    // sanitizeUserStyle parity
    const cleanedUser = sanitizeUserStyle({
      maxHeight: "100px; background: url(evil)",
      maxWidth: "480px",
    });
    assert.equal(cleanedUser.maxHeight, undefined, "sanitizeUserStyle strips unsafe maxHeight");
    assert.equal(cleanedUser.maxWidth, "480px", "sanitizeUserStyle keeps safe maxWidth");
    assert.equal(sanitizeUserStyle({ maxHeight: 320 }).maxHeight, 320);
    assert.equal(sanitizeUserStyle({ maxHeight: "60vh" }).maxHeight, "60vh");
    assert.equal(sanitizeUserStyle({ maxHeight: "none" }).maxHeight, "none");

    // 1b. Mobile clear OVERRIDE_CLEARED_VALUE.maxHeight = "none" survives JSON round-trip + validator + resolveEffectiveStyle
    assert.equal(
      OVERRIDE_CLEARED_VALUE.maxHeight,
      "none",
      'OVERRIDE_CLEARED_VALUE.maxHeight is "none"',
    );
    const baseNode: DesignNode = {
      id: "hero-cap",
      type: "frame",
      name: "Hero Cap",
      style: { width: "fill", maxHeight: 320 },
      children: [],
    };
    const clearedMobileNode = applyNodeStylePatch(baseNode, { maxHeight: undefined }, "mobile");
    assert.equal(
      clearedMobileNode.responsiveOverrides?.mobile?.maxHeight,
      "none",
      'clearing maxHeight on mobile stores sentinel "none"',
    );
    const roundTrippedRaw = JSON.parse(
      JSON.stringify({
        id: "rt-root",
        type: "frame",
        name: "Page",
        style: { width: "fill" },
        children: [clearedMobileNode],
      }),
    );
    const rtValidated = validateAndNormalizeDesignTree(roundTrippedRaw);
    assert.equal(rtValidated.ok, true, "round-tripped mobile maxHeight clear tree validates");
    if (!rtValidated.ok) throw new Error("unreachable");
    const rtNode = findDesignNodeById(rtValidated.tree, "hero-cap")!;
    assert.equal(resolveEffectiveStyle(rtNode, "desktop").maxHeight, 320);
    assert.equal(
      resolveEffectiveStyle(rtNode, "mobile").maxHeight,
      "none",
      'mobile effective maxHeight stays "none" after JSON round-trip + validation',
    );

    // 1c. designStyleToCSS, designNodeToHTML, designNodeToTSX, childWrapperStyle
    assert.equal(designStyleToCSS({ maxHeight: 320 }).maxHeight, 320);
    assert.equal(designStyleToCSS({ maxHeight: "60vh" }).maxHeight, "60vh");
    assert.equal(designStyleToCSS({ maxHeight: "none" }).maxHeight, "none");

    const exportTree: DesignNode = {
      id: "exp-root",
      type: "frame",
      name: "Root",
      style: { display: "flex", flexDirection: "column", width: 800 },
      children: [
        {
          id: "exp-px",
          type: "frame",
          name: "PxBox",
          style: { width: "fill", height: "fill", maxHeight: 320 },
          children: [],
        },
        {
          id: "exp-none",
          type: "frame",
          name: "NoneBox",
          style: { width: "fill", maxHeight: "none" },
          children: [],
        },
        {
          id: "exp-vh",
          type: "frame",
          name: "VhBox",
          style: { width: "fill", maxHeight: "60vh" },
          children: [],
        },
      ],
    };

    const html = designNodeToHTML(exportTree);
    assert.match(html, /max-height:\s*320px/i, "HTML export emits max-height: 320px");
    assert.match(html, /max-height:\s*none/i, "HTML export emits max-height: none");
    assert.match(html, /max-height:\s*60vh/i, "HTML export emits max-height: 60vh");

    const tsx = designNodeToTSX(exportTree, { componentName: "MaxHProof" });
    assert.ok(tsx.includes("max-h-[320px]"), "TSX export emits max-h-[320px]");
    assert.ok(tsx.includes("max-h-none"), "TSX export emits max-h-none");
    assert.match(tsx, /maxHeight:\s*"60vh"/, 'TSX export emits inline maxHeight: "60vh"');

    // childWrapperStyle: caps wrapper maxHeight in flex-column, leaves flex-row wrapper uncapped on height
    const colParent: DesignNode = {
      id: "col-p",
      type: "frame",
      name: "ColParent",
      style: { display: "flex", flexDirection: "column", height: 600 },
      children: [],
    };
    const rowParent: DesignNode = {
      id: "row-p",
      type: "frame",
      name: "RowParent",
      style: { display: "flex", flexDirection: "row", width: 600 },
      children: [],
    };
    const cappedChild: DesignNode = {
      id: "cap-c",
      type: "frame",
      name: "CappedChild",
      style: { flexGrow: 1, maxWidth: 420, maxHeight: 240 },
      children: [],
    };
    const colWrapper = childWrapperStyle(colParent, cappedChild, false);
    assert.equal(colWrapper.maxHeight, 240, "childWrapperStyle propagates numeric maxHeight in flex-column");
    assert.equal(colWrapper.maxWidth, undefined, "childWrapperStyle does not copy maxWidth in flex-column");
    const rowWrapper = childWrapperStyle(rowParent, cappedChild, false);
    assert.equal(rowWrapper.maxWidth, 420, "childWrapperStyle propagates numeric maxWidth in flex-row");
    assert.equal(rowWrapper.maxHeight, undefined, "childWrapperStyle does not copy maxHeight in flex-row");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. Absolute Breakout Constraints Math, Reducer Resize & Clone/Validation
  // ═══════════════════════════════════════════════════════════════════════════
  {
    // 2a. Pure applyConstraintsToRect — all 5 horizontal × 5 vertical modes
    const rect = { x: 40, y: 30, width: 100, height: 60 };
    const oldP = { width: 400, height: 300 };
    const newP = { width: 600, height: 450 }; // dw = +200, dh = +150, rx = 1.5, ry = 1.5

    const expectedH: Record<HorizontalConstraint, { x: number; width: number }> = {
      left: { x: 40, width: 100 },
      right: { x: 240, width: 100 },
      "left-right": { x: 40, width: 300 },
      center: { x: 140, width: 100 },
      scale: { x: 60, width: 150 },
    };
    const expectedV: Record<VerticalConstraint, { y: number; height: number }> = {
      top: { y: 30, height: 60 },
      bottom: { y: 180, height: 60 },
      "top-bottom": { y: 30, height: 210 },
      center: { y: 105, height: 60 },
      scale: { y: 45, height: 90 },
    };

    let comboCount = 0;
    for (const h of HORIZONTAL_CONSTRAINTS) {
      for (const v of VERTICAL_CONSTRAINTS) {
        const res = applyConstraintsToRect(rect, oldP, newP, { horizontal: h, vertical: v });
        assert.deepEqual(
          res,
          {
            x: expectedH[h].x,
            y: expectedV[v].y,
            width: expectedH[h].width,
            height: expectedV[v].height,
          },
          `applyConstraintsToRect(${h} × ${v})`,
        );
        comboCount += 1;
      }
    }
    assert.equal(comboCount, 25, "verified all 25 H × V constraint combinations");

    // >= 1px clamp under aggressive shrinking
    const clampedStretch = applyConstraintsToRect(
      { x: 20, y: 20, width: 100, height: 80 },
      { width: 400, height: 300 },
      { width: 50, height: 40 },
      { horizontal: "left-right", vertical: "top-bottom" },
    );
    assert.equal(clampedStretch.width, 1, "left-right clamps shrunk width to >= 1px");
    assert.equal(clampedStretch.height, 1, "top-bottom clamps shrunk height to >= 1px");

    const clampedScale = applyConstraintsToRect(
      { x: 10, y: 10, width: 4, height: 4 },
      { width: 1000, height: 1000 },
      { width: 1, height: 1 },
      { horizontal: "scale", vertical: "scale" },
    );
    assert.equal(clampedScale.width, 1, "scale clamps shrunk width to >= 1px");
    assert.equal(clampedScale.height, 1, "scale clamps shrunk height to >= 1px");

    // oldParent <= 0 safety (no NaN / Infinity)
    for (const degenerate of [
      { width: 0, height: 0 },
      { width: -100, height: -50 },
    ]) {
      const safe = applyConstraintsToRect(rect, degenerate, newP, {
        horizontal: "scale",
        vertical: "scale",
      });
      assert.deepEqual(
        safe,
        rect,
        `scale with oldParent (${degenerate.width}×${degenerate.height}) keeps original finite rect`,
      );
      assert.ok(
        Number.isFinite(safe.x) &&
          Number.isFinite(safe.y) &&
          Number.isFinite(safe.width) &&
          Number.isFinite(safe.height),
        "degenerate oldParent never produces NaN/Infinity",
      );
    }

    // 2b. cloneDesignNodeWithIdMap deep-clones constraints & validator strips invalid enums
    const origConstraintNode: DesignNode = {
      id: "orig-c",
      type: "frame",
      name: "Pinned",
      style: {
        position: "absolute",
        x: 10,
        y: 20,
        width: 100,
        height: 50,
        constraints: { horizontal: "right", vertical: "bottom" },
      },
      responsiveOverrides: {
        mobile: {
          constraints: { horizontal: "center", vertical: "scale" },
        },
      },
      children: [],
    };
    const { tree: cloned } = cloneDesignNodeWithIdMap(
      origConstraintNode,
      (id) => `${id}-copy`,
    );
    assert.deepEqual(cloned.style.constraints, { horizontal: "right", vertical: "bottom" });
    assert.deepEqual(cloned.responsiveOverrides?.mobile?.constraints, {
      horizontal: "center",
      vertical: "scale",
    });
    assert.notEqual(
      cloned.style.constraints,
      origConstraintNode.style.constraints,
      "desktop constraints object is deep-cloned",
    );
    assert.notEqual(
      cloned.responsiveOverrides?.mobile?.constraints,
      origConstraintNode.responsiveOverrides?.mobile?.constraints,
      "mobile constraints object is deep-cloned",
    );
    cloned.style.constraints!.horizontal = "left";
    cloned.responsiveOverrides!.mobile!.constraints!.vertical = "top";
    assert.equal(
      origConstraintNode.style.constraints!.horizontal,
      "right",
      "mutating cloned desktop constraints does not mutate original",
    );
    assert.equal(
      origConstraintNode.responsiveOverrides!.mobile!.constraints!.vertical,
      "scale",
      "mutating cloned mobile constraints does not mutate original",
    );

    const validatedConstraints = validateAndNormalizeDesignTree({
      id: "vc-root",
      type: "frame",
      name: "Page",
      style: { width: "fill" },
      children: [
        {
          id: "vc-valid",
          type: "frame",
          name: "Valid",
          style: {
            position: "absolute",
            x: 0,
            y: 0,
            width: 50,
            height: 50,
            constraints: { horizontal: "left-right", vertical: "bottom" },
          },
          children: [],
        },
        {
          id: "vc-bad-h",
          type: "frame",
          name: "BadH",
          style: {
            position: "absolute",
            constraints: { horizontal: "invalid-h", vertical: "top" },
          },
          children: [],
        },
        {
          id: "vc-bad-v",
          type: "frame",
          name: "BadV",
          style: {
            position: "absolute",
            constraints: { horizontal: "left", vertical: 123 },
          },
          children: [],
        },
        {
          id: "vc-bad-shape",
          type: "frame",
          name: "BadShape",
          style: {
            position: "absolute",
            constraints: "left",
          },
          children: [],
        },
      ],
    });
    assert.equal(validatedConstraints.ok, true);
    if (!validatedConstraints.ok) throw new Error("unreachable");
    assert.deepEqual(findDesignNodeById(validatedConstraints.tree, "vc-valid")?.style.constraints, {
      horizontal: "left-right",
      vertical: "bottom",
    });
    assert.equal(findDesignNodeById(validatedConstraints.tree, "vc-bad-h")?.style.constraints, undefined);
    assert.equal(findDesignNodeById(validatedConstraints.tree, "vc-bad-v")?.style.constraints, undefined);
    assert.equal(findDesignNodeById(validatedConstraints.tree, "vc-bad-shape")?.style.constraints, undefined);

    // 2c. Reducer UPDATE_NODE_STYLE (desktop + mobile parent frame resize) & UPDATE_ITEM (ArtboardItem + FrameItem) + Undo/Redo
    const makePinnedChildren = (prefix: string): DesignNode[] => [
      {
        id: `${prefix}-default`,
        type: "frame",
        name: "Default",
        style: { position: "absolute", x: 10, y: 15, width: 80, height: 40 },
        children: [],
      },
      {
        id: `${prefix}-explicit-default`,
        type: "frame",
        name: "ExplicitDefault",
        style: {
          position: "absolute",
          x: 20,
          y: 25,
          width: 60,
          height: 30,
          constraints: { horizontal: "left", vertical: "top" },
        },
        children: [],
      },
      {
        id: `${prefix}-rb`,
        type: "frame",
        name: "RightBottom",
        style: {
          position: "absolute",
          x: 40,
          y: 30,
          width: 100,
          height: 60,
          constraints: { horizontal: "right", vertical: "bottom" },
        },
        children: [
          // Nested grandchild must NOT be affected by grandparent resize
          {
            id: `${prefix}-grandchild`,
            type: "frame",
            name: "Grandchild",
            style: {
              position: "absolute",
              x: 5,
              y: 5,
              width: 20,
              height: 20,
              constraints: { horizontal: "right", vertical: "bottom" },
            },
            children: [],
          },
        ],
      },
      {
        id: `${prefix}-stretch`,
        type: "frame",
        name: "Stretch",
        style: {
          position: "absolute",
          x: 40,
          y: 30,
          width: 100,
          height: 60,
          constraints: { horizontal: "left-right", vertical: "top-bottom" },
        },
        children: [],
      },
      {
        id: `${prefix}-scale`,
        type: "frame",
        name: "Scale",
        style: {
          position: "absolute",
          x: 40,
          y: 30,
          width: 100,
          height: 60,
          constraints: { horizontal: "scale", vertical: "center" },
        },
        children: [],
      },
    ];

    const resizeInitial = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [
        makeArtboard(
          "ab-desk",
          "desktop",
          [
            {
              id: "parent-frame",
              type: "frame",
              name: "Parent",
              style: { width: 400, height: 300 },
              children: makePinnedChildren("d"),
            },
          ],
          { siteId: "site-resize-desk", width: 800, height: 600 },
        ),
        makeArtboard(
          "ab-mob",
          "mobile",
          [
            {
              id: "mob-parent",
              type: "frame",
              name: "MobParent",
              style: { width: 400, height: 300 },
              responsiveOverrides: { mobile: { width: 300, height: 200 } },
              children: makePinnedChildren("m"),
            },
          ],
          { siteId: "site-resize-mob", width: 375, height: 700 },
        ),
        makeArtboard("ab-top", "desktop", makePinnedChildren("top"), {
          siteId: "site-top-ab",
          width: 400,
          height: 300,
        }),
        makeFrameItem("frame-top", 0, 0, 400, 300, makePinnedChildren("ft")),
      ],
    });

    // Desktop UPDATE_NODE_STYLE: resize parent-frame 400×300 -> 600×450
    let st = dispatchAll(resizeInitial, [
      { type: "PUSH_HISTORY", description: "Resize desktop parent" },
      {
        type: "UPDATE_NODE_STYLE",
        itemId: "ab-desk",
        nodeId: "parent-frame",
        style: { width: 600, height: 450 },
      },
    ]);
    assert.equal(getNode(st, "ab-desk", "d-default").style.x, 10);
    assert.equal(getNode(st, "ab-desk", "d-default").style.y, 15);
    assert.equal(getNode(st, "ab-desk", "d-explicit-default").style.x, 20);
    assert.equal(getNode(st, "ab-desk", "d-explicit-default").style.y, 25);
    assert.equal(getNode(st, "ab-desk", "d-rb").style.x, 240);
    assert.equal(getNode(st, "ab-desk", "d-rb").style.y, 180);
    assert.equal(
      getNode(st, "ab-desk", "d-grandchild").style.x,
      5,
      "nested grandchild is untouched when grandparent resizes",
    );
    assert.equal(getNode(st, "ab-desk", "d-stretch").style.width, 300);
    assert.equal(getNode(st, "ab-desk", "d-stretch").style.height, 210);
    assert.equal(getNode(st, "ab-desk", "d-scale").style.x, 60);
    assert.equal(getNode(st, "ab-desk", "d-scale").style.width, 150);
    assert.equal(getNode(st, "ab-desk", "d-scale").style.y, 105);

    // Undo / Redo desktop parent resize
    st = canvasReducer(st, { type: "UNDO" });
    assert.equal(getNode(st, "ab-desk", "parent-frame").style.width, 400);
    assert.equal(getNode(st, "ab-desk", "d-rb").style.x, 40);
    assert.equal(getNode(st, "ab-desk", "d-stretch").style.width, 100);
    st = canvasReducer(st, { type: "REDO" });
    assert.equal(getNode(st, "ab-desk", "parent-frame").style.width, 600);
    assert.equal(getNode(st, "ab-desk", "d-rb").style.x, 240);
    assert.equal(getNode(st, "ab-desk", "d-stretch").style.width, 300);

    // Mobile UPDATE_NODE_STYLE: resize mob-parent 300×200 -> 450×300 (dw=+150, dh=+100, rx=1.5)
    st = dispatchAll(st, [
      { type: "PUSH_HISTORY", description: "Resize mobile parent" },
      {
        type: "UPDATE_NODE_STYLE",
        itemId: "ab-mob",
        nodeId: "mob-parent",
        style: { width: 450, height: 300 },
      },
    ]);
    const mobRb = getNode(st, "ab-mob", "m-rb");
    assert.equal(mobRb.style.x, 40, "mobile resize leaves desktop base x untouched");
    assert.equal(mobRb.responsiveOverrides?.mobile?.x, 190, "mobile resize updates mobile override x");
    assert.equal(mobRb.responsiveOverrides?.mobile?.y, 130, "mobile resize updates mobile override y");
    const mobStretch = getNode(st, "ab-mob", "m-stretch");
    assert.equal(mobStretch.style.width, 100, "mobile resize leaves desktop base width untouched");
    assert.equal(mobStretch.responsiveOverrides?.mobile?.width, 250);
    assert.equal(mobStretch.responsiveOverrides?.mobile?.height, 160);
    const mobDefault = getNode(st, "ab-mob", "m-default");
    assert.equal(mobDefault.responsiveOverrides?.mobile, undefined, "mobile default left/top stays untouched");

    st = canvasReducer(st, { type: "UNDO" });
    assert.equal(getNode(st, "ab-mob", "m-rb").responsiveOverrides?.mobile, undefined);
    st = canvasReducer(st, { type: "REDO" });
    assert.equal(getNode(st, "ab-mob", "m-rb").responsiveOverrides?.mobile?.x, 190);

    // Top-level UPDATE_ITEM on ArtboardItem: 400×300 -> 600×450
    st = dispatchAll(st, [
      { type: "PUSH_HISTORY", description: "Resize top-level artboard" },
      { type: "UPDATE_ITEM", itemId: "ab-top", changes: { width: 600, height: 450 } },
    ]);
    assert.equal(getItem(st, "ab-top").width, 600);
    assert.equal(getNode(st, "ab-top", "top-default").style.x, 10);
    assert.equal(getNode(st, "ab-top", "top-rb").style.x, 240);
    assert.equal(getNode(st, "ab-top", "top-rb").style.y, 180);
    assert.equal(getNode(st, "ab-top", "top-stretch").style.width, 300);
    assert.equal(getNode(st, "ab-top", "top-stretch").style.height, 210);
    assert.equal(getNode(st, "ab-top", "top-scale").style.x, 60);
    assert.equal(getNode(st, "ab-top", "top-scale").style.width, 150);

    st = canvasReducer(st, { type: "UNDO" });
    assert.equal(getItem(st, "ab-top").width, 400);
    assert.equal(getNode(st, "ab-top", "top-rb").style.x, 40);
    st = canvasReducer(st, { type: "REDO" });
    assert.equal(getItem(st, "ab-top").width, 600);
    assert.equal(getNode(st, "ab-top", "top-rb").style.x, 240);

    // Top-level UPDATE_ITEM on FrameItem: 400×300 -> 600×450
    st = dispatchAll(st, [
      { type: "PUSH_HISTORY", description: "Resize top-level frame" },
      { type: "UPDATE_ITEM", itemId: "frame-top", changes: { width: 600, height: 450 } },
    ]);
    assert.equal(getItem(st, "frame-top").width, 600);
    assert.equal(getItem(st, "frame-top").height, 450);
    assert.equal(getNode(st, "frame-top", "ft-default").style.x, 10);
    assert.equal(getNode(st, "frame-top", "ft-rb").style.x, 240);
    assert.equal(getNode(st, "frame-top", "ft-rb").style.y, 180);
    assert.equal(getNode(st, "frame-top", "ft-stretch").style.width, 300);
    assert.equal(getNode(st, "frame-top", "ft-stretch").style.height, 210);
    assert.equal(getNode(st, "frame-top", "ft-scale").style.x, 60);
    assert.equal(getNode(st, "frame-top", "ft-scale").style.width, 150);

    st = canvasReducer(st, { type: "UNDO" });
    assert.equal(getItem(st, "frame-top").width, 400);
    assert.equal(getNode(st, "frame-top", "ft-rb").style.x, 40);
    st = canvasReducer(st, { type: "REDO" });
    assert.equal(getItem(st, "frame-top").width, 600);
    assert.equal(getNode(st, "frame-top", "ft-rb").style.x, 240);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Mounted DesignNodeInspector checks (Sections 1 & 2)
  // ═══════════════════════════════════════════════════════════════════════════
  {
    const master: ComponentMaster = {
      id: "master-card",
      name: "Card",
      category: "card",
      source: "user",
      tree: {
        id: "master-root",
        type: "frame",
        name: "Card",
        style: { width: 280, height: 180 },
        children: [],
      },
      version: 1,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
    };

    const inspectorInitial = createInitialReducerState({
      ...createEmptyCanvas(),
      viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
      components: [master],
      items: [
        makeArtboard(
          "insp-desk",
          "desktop",
          [
            {
              id: "breakout-box",
              type: "frame",
              name: "BreakoutBox",
              style: {
                position: "absolute",
                x: 24,
                y: 32,
                width: 240,
                height: 160,
                minWidth: 40, // keeps Size min/max/ratio section open
              },
              children: [],
            },
            {
              id: "inst-breakout",
              type: "frame",
              name: "InstanceBox",
              style: {
                position: "absolute",
                x: 10,
                y: 10,
                width: 280,
                height: 180,
                constraints: { horizontal: "right", vertical: "bottom" },
              },
              componentRef: { masterId: "master-card", masterVersion: 1, overrides: {} },
              children: [],
            },
          ],
          { siteId: "site-insp-desk" },
        ),
        makeArtboard(
          "insp-mob",
          "mobile",
          [
            {
              id: "mob-maxh",
              type: "frame",
              name: "MobMaxH",
              style: { width: "fill", maxHeight: 320 },
              responsiveOverrides: { mobile: { maxHeight: 200 } },
              children: [],
            },
          ],
          { siteId: "site-insp-mob" },
        ),
      ],
    });

    let current: CanvasReducerState = inspectorInitial;
    let target = { itemId: "insp-desk", nodeId: "breakout-box" };
    let rerender = () => {};

    function InspectorHarness() {
      const [state, dispatch] = React.useReducer(
        canvasReducer as (s: CanvasReducerState, a: CanvasAction) => CanvasReducerState,
        current,
      );
      current = state;
      const [, bump] = React.useState(0);
      rerender = () => bump((n) => n + 1);
      const artboard = getItem(state, target.itemId) as ArtboardItem;
      const tree = getNodeTree(artboard);
      assert.ok(tree, "inspector harness resolves artboard tree via getNodeTree()");
      const node = findDesignNodeById(tree, target.nodeId);
      assert.ok(node, `inspector target node "${target.nodeId}" exists`);
      const ctxValue = {
        state,
        dispatch,
        canUndo: false,
        canRedo: false,
        agentPresence: null,
      };
      return React.createElement(
        CanvasContext.Provider,
        { value: ctxValue },
        React.createElement(DesignNodeInspector, {
          key: `${target.itemId}/${target.nodeId}`,
          artboard,
          nodes: [node],
          documentColors: [],
        }),
      );
    }

    const container = fakeDocument.createElement("div");
    fakeDocument.body.appendChild(container);
    const root = createRoot(container as unknown as globalThis.HTMLElement);
    await act(async () => root.render(React.createElement(InspectorHarness)));

    const show = async (itemId: string, nodeId: string) => {
      target = { itemId, nodeId };
      await act(async () => rerender());
    };
    const fire = async (el: FakeElement, handler: "onChange" | "onBlur" | "onClick", value = "") => {
      const evTarget = { value, checked: false };
      await act(async () => {
        const fn = reactProps(el)[handler] as ((e: unknown) => void) | undefined;
        assert.ok(typeof fn === "function", `element ${el.tagName} has ${handler} handler`);
        fn({
          ...noopEvent,
          target: evTarget,
          currentTarget: evTarget,
          nativeEvent: {},
        });
      });
    };

    // (1d) Mounted DesignNodeInspector: Max height field (leading="H"), desktop write, mobile override dot & reset
    await show("insp-desk", "breakout-box");
    const maxHeightField = first(container, byAttr("data-inspector-field", "Max height"));
    assert.ok(maxHeightField, 'DesignNodeInspector renders "Max height" field');
    const maxHeightLeading = first(maxHeightField, byAttr("data-field-leading"));
    assert.ok(maxHeightLeading, '"Max height" renders leading slot');
    assert.equal(maxHeightLeading.textContent.trim(), "H", '"Max height" leading slot is "H"');
    const maxHeightInput = first(maxHeightField, (el) => el.tagName === "INPUT");
    assert.ok(maxHeightInput, '"Max height" renders text input');

    await fire(maxHeightInput, "onChange", "320");
    await fire(maxHeightInput, "onBlur", "320");
    assert.equal(
      getNode(current, "insp-desk", "breakout-box").style.maxHeight,
      320,
      'editing "Max height" writes numeric style.maxHeight = 320',
    );

    await fire(maxHeightInput, "onChange", "60vh");
    await fire(maxHeightInput, "onBlur", "60vh");
    assert.equal(
      getNode(current, "insp-desk", "breakout-box").style.maxHeight,
      "60vh",
      'editing "Max height" writes CSS string style.maxHeight = "60vh"',
    );

    // Mobile override dot & reset on Max height
    await show("insp-mob", "mob-maxh");
    const mobMaxHeightField = first(container, byAttr("data-inspector-field", "Max height"));
    assert.ok(mobMaxHeightField, 'mobile DesignNodeInspector renders "Max height" field');
    const mobResetBtn = first(mobMaxHeightField, byAttr("data-override-reset"));
    assert.ok(mobResetBtn, 'mobile "Max height" shows override reset dot');
    await fire(mobResetBtn, "onClick");
    assert.equal(
      getNode(current, "insp-mob", "mob-maxh").responsiveOverrides?.mobile?.maxHeight,
      undefined,
      'clicking "Max height" override reset clears mobile override cleanly',
    );
    assert.equal(
      getNode(current, "insp-mob", "mob-maxh").style.maxHeight,
      320,
      'resetting mobile "Max height" preserves desktop base style.maxHeight',
    );
    const mobFieldAfter = first(container, byAttr("data-inspector-field", "Max height"));
    assert.equal(
      mobFieldAfter ? first(mobFieldAfter, byAttr("data-override-reset")) : null,
      null,
      "override dot disappears after reset",
    );

    // (2d) Mounted ConstraintsControl on Breakout frame, Pin right toggle, Flow clear, and Component Instance lock
    await show("insp-desk", "breakout-box");
    const constraintsRoot = first(container, byAttr("data-constraints-control"));
    assert.ok(constraintsRoot, "Breakout frame mounts ConstraintsControl");

    const pinRightBtn = first(
      constraintsRoot,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Pin right",
    );
    const pinBottomBtn = first(
      constraintsRoot,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Pin bottom",
    );
    const centerBtn = first(
      constraintsRoot,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Center constraints",
    );
    const hSelect = first(
      constraintsRoot,
      (el) => el.tagName === "SELECT" && el.getAttribute("aria-label") === "Horizontal constraint",
    );
    const vSelect = first(
      constraintsRoot,
      (el) => el.tagName === "SELECT" && el.getAttribute("aria-label") === "Vertical constraint",
    );
    assert.ok(pinRightBtn, 'ConstraintsControl renders "Pin right"');
    assert.ok(pinBottomBtn, 'ConstraintsControl renders "Pin bottom"');
    assert.ok(centerBtn, 'ConstraintsControl renders "Center constraints"');
    assert.ok(hSelect, 'ConstraintsControl renders "Horizontal constraint" select');
    assert.ok(vSelect, 'ConstraintsControl renders "Vertical constraint" select');

    // Click Pin right from default left/top -> toggles to left-right/top
    await fire(pinRightBtn, "onClick");
    assert.deepEqual(
      getNode(current, "insp-desk", "breakout-box").style.constraints,
      { horizontal: "left-right", vertical: "top" },
      'clicking "Pin right" from default toggles horizontal constraint to "left-right"',
    );

    // Click Pin bottom -> toggles vertical to top-bottom
    await fire(pinBottomBtn, "onClick");
    assert.deepEqual(
      getNode(current, "insp-desk", "breakout-box").style.constraints,
      { horizontal: "left-right", vertical: "top-bottom" },
      'clicking "Pin bottom" toggles vertical constraint to "top-bottom"',
    );

    // Switch position mode back to Flow -> clears constraints
    const posModeSeg = first(container, byAttr("data-inspector-segmented", "Position mode"));
    assert.ok(posModeSeg, "Position mode segmented control renders");
    const flowBtn = first(
      posModeSeg,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Flow",
    );
    assert.ok(flowBtn, '"Flow" button renders in Position mode segmented control');
    await fire(flowBtn, "onClick");
    assert.equal(getNode(current, "insp-desk", "breakout-box").style.position, "relative");
    assert.equal(
      getNode(current, "insp-desk", "breakout-box").style.constraints,
      undefined,
      "switching back to Flow clears constraints",
    );
    assert.equal(
      first(container, byAttr("data-constraints-control")),
      null,
      "ConstraintsControl unmounts when node returns to Flow",
    );

    // Component instance disables ALL constraint controls with "Controlled by master component"
    await show("insp-desk", "inst-breakout");
    const instConstraints = first(container, byAttr("data-constraints-control"));
    assert.ok(instConstraints, "Breakout component instance renders ConstraintsControl");
    const instButtons = all(instConstraints, (el) => el.tagName === "BUTTON");
    assert.equal(instButtons.length, 5, "instance ConstraintsControl has all 5 pin/center buttons");
    for (const btn of instButtons) {
      assert.equal(
        reactProps(btn).disabled,
        true,
        `instance button "${btn.getAttribute("aria-label")}" is disabled`,
      );
      assert.equal(
        btn.getAttribute("title"),
        "Controlled by master component",
        `instance button "${btn.getAttribute("aria-label")}" shows master-component title`,
      );
    }
    const instSelects = all(instConstraints, (el) => el.tagName === "SELECT");
    assert.equal(instSelects.length, 2, "instance ConstraintsControl has H and V selects");
    for (const sel of instSelects) {
      assert.equal(
        reactProps(sel).disabled,
        true,
        `instance select "${sel.getAttribute("aria-label")}" is disabled`,
      );
      const fieldShell = first(
        instConstraints,
        byAttr("data-inspector-field", sel.getAttribute("aria-label") ?? ""),
      );
      assert.equal(
        fieldShell?.getAttribute("title"),
        "Controlled by master component",
        `instance select "${sel.getAttribute("aria-label")}" shell shows master-component title`,
      );
    }

    await act(async () => root.unmount());
    container.remove();

    summary.push(
      "1. maxHeight end-to-end (validator, mobile clear round-trip, CSS/HTML/TSX/childWrapperStyle, mounted Inspector)",
    );
    summary.push(
      "2. Constraints (all 25 H×V modes, clamp/degenerate safety, UPDATE_NODE_STYLE/UPDATE_ITEM + Undo/Redo, clone/validator, mounted ConstraintsControl)",
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. Multi-Select Smart Distribute, Tidy Up, Smart Spacing & Swap
  // ═══════════════════════════════════════════════════════════════════════════
  {
    // 3a. Pure multi-select-helpers
    const alignRects: LayoutRect[] = [
      { id: "a", x: 20, y: 10, width: 100, height: 40 },
      { id: "b", x: 160, y: 80, width: 60, height: 100 },
      { id: "c", x: 80, y: 200, width: 120, height: 40 },
    ];
    // Bounds: minX=20, maxRight=220 (centerX=120); minY=10, maxBottom=240 (centerY=125)
    assert.deepEqual(
      Object.fromEntries(computeRectAlignment(alignRects, "left")),
      { a: { x: 20 }, b: { x: 20 }, c: { x: 20 } },
      "computeRectAlignment(left)",
    );
    assert.deepEqual(
      Object.fromEntries(computeRectAlignment(alignRects, "centerH")),
      { a: { x: 70 }, b: { x: 90 }, c: { x: 60 } },
      "computeRectAlignment(centerH)",
    );
    assert.deepEqual(
      Object.fromEntries(computeRectAlignment(alignRects, "right")),
      { a: { x: 120 }, b: { x: 160 }, c: { x: 100 } },
      "computeRectAlignment(right)",
    );
    assert.deepEqual(
      Object.fromEntries(computeRectAlignment(alignRects, "top")),
      { a: { y: 10 }, b: { y: 10 }, c: { y: 10 } },
      "computeRectAlignment(top)",
    );
    assert.deepEqual(
      Object.fromEntries(computeRectAlignment(alignRects, "centerV")),
      { a: { y: 105 }, b: { y: 75 }, c: { y: 105 } },
      "computeRectAlignment(centerV)",
    );
    assert.deepEqual(
      Object.fromEntries(computeRectAlignment(alignRects, "bottom")),
      { a: { y: 200 }, b: { y: 140 }, c: { y: 200 } },
      "computeRectAlignment(bottom)",
    );

    // computeRectDistribution horizontal & vertical
    const distH = computeRectDistribution(
      [
        { id: "d1", x: 0, y: 10, width: 40, height: 30 },
        { id: "d2", x: 50, y: 10, width: 60, height: 30 },
        { id: "d3", x: 200, y: 10, width: 40, height: 30 },
      ],
      "horizontal",
    );
    // span = 240 - 0 = 240; totalW = 140; gap = 50 -> d1:0, d2:90, d3:200
    assert.deepEqual(Object.fromEntries(distH), { d1: { x: 0 }, d2: { x: 90 }, d3: { x: 200 } });

    const distV = computeRectDistribution(
      [
        { id: "v1", x: 10, y: 10, width: 40, height: 20 },
        { id: "v2", x: 10, y: 150, width: 40, height: 40 },
        { id: "v3", x: 10, y: 210, width: 40, height: 20 },
      ],
      "vertical",
    );
    // span = 230 - 10 = 220; totalH = 80; gap = 70 -> v1:10, v2:100, v3:210
    assert.deepEqual(Object.fromEntries(distV), { v1: { y: 10 }, v2: { y: 100 }, v3: { y: 210 } });
    assert.equal(computeRectDistribution(alignRects.slice(0, 2), "horizontal").size, 0);

    // computeTidyUp: row (median gap + explicit gap), column, 2D 2×2 grid
    const rowTidy = computeTidyUp([
      { id: "r1", x: 10, y: 14, width: 50, height: 40 },
      { id: "r2", x: 70, y: 22, width: 50, height: 40 }, // gap 10
      { id: "r3", x: 144, y: 10, width: 50, height: 40 }, // gap 24
      { id: "r4", x: 244, y: 18, width: 50, height: 40 }, // gap 50 -> median of [10,24,50] = 24
    ]);
    assert.equal(rowTidy.detectedLayout, "row");
    assert.equal(rowTidy.gap, 24);
    assert.deepEqual(Object.fromEntries(rowTidy.updates), {
      r1: { x: 10, y: 10 },
      r2: { x: 84, y: 10 },
      r3: { x: 158, y: 10 },
      r4: { x: 232, y: 10 },
    });

    const rowExplicit = computeTidyUp(
      [
        { id: "r1", x: 10, y: 14, width: 50, height: 40 },
        { id: "r2", x: 90, y: 22, width: 50, height: 40 },
        { id: "r3", x: 200, y: 10, width: 50, height: 40 },
      ],
      32,
    );
    assert.equal(rowExplicit.detectedLayout, "row");
    assert.equal(rowExplicit.gap, 32);
    assert.deepEqual(Object.fromEntries(rowExplicit.updates), {
      r1: { x: 10, y: 10 },
      r2: { x: 92, y: 10 },
      r3: { x: 174, y: 10 },
    });

    const colTidy = computeTidyUp([
      { id: "c1", x: 30, y: 10, width: 80, height: 40 },
      { id: "c2", x: 45, y: 62, width: 80, height: 40 }, // gap 12
      { id: "c3", x: 20, y: 130, width: 80, height: 40 }, // gap 28 -> median of [12,28] = 20
    ]);
    assert.equal(colTidy.detectedLayout, "column");
    assert.equal(colTidy.gap, 20);
    assert.deepEqual(Object.fromEntries(colTidy.updates), {
      c1: { x: 20, y: 10 },
      c2: { x: 20, y: 70 },
      c3: { x: 20, y: 130 },
    });

    const gridTidy = computeTidyUp([
      { id: "g00", x: 10, y: 20, width: 100, height: 50 },
      { id: "g01", x: 130, y: 24, width: 120, height: 50 }, // h-gap 20
      { id: "g10", x: 15, y: 90, width: 100, height: 60 }, // v-gap 16 (90 - 74)
      { id: "g11", x: 135, y: 94, width: 100, height: 60 }, // h-gap 20 -> gaps [16, 20, 20], median 20
    ]);
    assert.equal(gridTidy.detectedLayout, "grid");
    assert.equal(gridTidy.gap, 20);
    // col0 width=100, col1 starts at 10+100+20=130; row0 height=50, row1 starts at 20+50+20=90
    assert.deepEqual(Object.fromEntries(gridTidy.updates), {
      g00: { x: 10, y: 20 },
      g01: { x: 130, y: 20 },
      g10: { x: 10, y: 90 },
      g11: { x: 130, y: 90 },
    });

    // computeSwapPositions
    assert.deepEqual(
      Object.fromEntries(
        computeSwapPositions(
          { id: "s1", x: 15, y: 25, width: 100, height: 40 },
          { id: "s2", x: 215, y: 95, width: 60, height: 80 },
        ),
      ),
      { s1: { x: 215, y: 95 }, s2: { x: 15, y: 25 } },
    );

    // getCommonSelectionGap
    assert.equal(
      getCommonSelectionGap([
        { id: "u1", x: 0, y: 0, width: 50, height: 30 },
        { id: "u2", x: 66, y: 0, width: 50, height: 30 }, // gap 16
        { id: "u3", x: 133, y: 0, width: 50, height: 30 }, // gap 17 (within ±1px)
      ]),
      17,
    );
    assert.equal(
      getCommonSelectionGap([
        { id: "u1", x: 0, y: 0, width: 50, height: 30 },
        { id: "u2", x: 60, y: 0, width: 50, height: 30 }, // gap 10
        { id: "u3", x: 140, y: 0, width: 50, height: 30 }, // gap 30 (>1px difference)
      ]),
      null,
    );
    assert.equal(
      getCommonSelectionGap([{ id: "solo", x: 0, y: 0, width: 50, height: 30 }]),
      null,
    );

    // 3b. Reducer node actions on ArtboardItem (with responsiveSyncArtboardIds desktop↔mobile sync) AND FrameItem
    const makeAbsAndFlowChildren = (): DesignNode[] => [
      {
        id: "abs-1",
        type: "frame",
        name: "Abs1",
        style: { position: "absolute", x: 10, y: 20, width: 60, height: 40 },
        children: [],
      },
      {
        id: "abs-2",
        type: "frame",
        name: "Abs2",
        style: { position: "absolute", x: 100, y: 60, width: 60, height: 40 },
        children: [],
      },
      {
        id: "abs-3",
        type: "frame",
        name: "Abs3",
        style: { position: "absolute", x: 250, y: 10, width: 60, height: 40 },
        children: [],
      },
      {
        id: "flow-wrap",
        type: "frame",
        name: "FlowWrap",
        style: { display: "flex", flexDirection: "row", width: "fill" },
        children: [
          { id: "flow-a", type: "text", name: "FlowA", content: { text: "A" }, style: {} },
          { id: "flow-b", type: "text", name: "FlowB", content: { text: "B" }, style: {} },
          { id: "flow-c", type: "text", name: "FlowC", content: { text: "C" }, style: {} },
        ],
      },
    ];

    const deskSynced = makeArtboard("sync-desk", "desktop", makeAbsAndFlowChildren(), {
      siteId: "shared-site",
    });
    const mobSynced = makeArtboard("sync-mob", "mobile", makeAbsAndFlowChildren(), {
      siteId: "shared-site",
    });
    const frameTarget = makeFrameItem("frame-multi", 0, 0, 500, 300, makeAbsAndFlowChildren());

    let nodeState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [deskSynced, mobSynced, frameTarget],
      selection: {
        selectedItemIds: ["sync-desk"],
        selectedNodeId: "abs-1",
        selectedNodeIds: ["abs-1", "abs-2", "abs-3"],
        activeItemId: "sync-desk",
      },
    });

    // Verify responsiveSyncArtboardIds pairs sync-desk & sync-mob
    const syncSet = responsiveSyncArtboardIds(nodeState.items, deskSynced);
    assert.deepEqual([...syncSet].sort(), ["sync-desk", "sync-mob"]);

    // ALIGN_NODES on ArtboardItem + desktop↔mobile sync + 1-step UNDO
    nodeState = canvasReducer(nodeState, {
      type: "ALIGN_NODES",
      itemId: "sync-desk",
      direction: "top",
    });
    for (const abId of ["sync-desk", "sync-mob"]) {
      assert.equal(getNode(nodeState, abId, "abs-1").style.y, 10, `ALIGN_NODES synced to ${abId}`);
      assert.equal(getNode(nodeState, abId, "abs-2").style.y, 10, `ALIGN_NODES synced to ${abId}`);
      assert.equal(getNode(nodeState, abId, "abs-3").style.y, 10, `ALIGN_NODES synced to ${abId}`);
    }
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    for (const abId of ["sync-desk", "sync-mob"]) {
      assert.equal(getNode(nodeState, abId, "abs-1").style.y, 20, `1-step UNDO restores ${abId}`);
      assert.equal(getNode(nodeState, abId, "abs-2").style.y, 60, `1-step UNDO restores ${abId}`);
    }

    // DISTRIBUTE_NODES on ArtboardItem + sync + 1-step UNDO
    // abs-1 x=10(w=60), abs-2 x=100(w=60), abs-3 x=250(w=60) -> span 300, totalW 180, gap 60 -> 10, 130, 250
    nodeState = canvasReducer(nodeState, {
      type: "DISTRIBUTE_NODES",
      itemId: "sync-desk",
      axis: "horizontal",
    });
    for (const abId of ["sync-desk", "sync-mob"]) {
      assert.equal(getNode(nodeState, abId, "abs-1").style.x, 10);
      assert.equal(getNode(nodeState, abId, "abs-2").style.x, 130);
      assert.equal(getNode(nodeState, abId, "abs-3").style.x, 250);
    }
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.equal(getNode(nodeState, "sync-desk", "abs-2").style.x, 100);
    assert.equal(getNode(nodeState, "sync-mob", "abs-2").style.x, 100);

    // TIDY_UP_NODES with explicit gap=24 on ArtboardItem + sync + 1-step UNDO
    nodeState = canvasReducer(nodeState, {
      type: "TIDY_UP_NODES",
      itemId: "sync-desk",
      nodeIds: ["abs-1", "abs-2", "abs-3"],
      gap: 24,
    });
    for (const abId of ["sync-desk", "sync-mob"]) {
      assert.equal(getNode(nodeState, abId, "abs-1").style.x, 10);
      assert.equal(getNode(nodeState, abId, "abs-2").style.x, 94);
      assert.equal(getNode(nodeState, abId, "abs-3").style.x, 178);
      assert.equal(getNode(nodeState, abId, "abs-2").style.y, 10);
    }
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.equal(getNode(nodeState, "sync-desk", "abs-2").style.x, 100);
    assert.equal(getNode(nodeState, "sync-mob", "abs-3").style.x, 250);

    // SWAP_NODES absolute (x, y) swap on ArtboardItem + sync + 1-step UNDO
    nodeState = canvasReducer(nodeState, {
      type: "SWAP_NODES",
      itemId: "sync-desk",
      nodeIds: ["abs-1", "abs-3"],
    });
    for (const abId of ["sync-desk", "sync-mob"]) {
      assert.equal(getNode(nodeState, abId, "abs-1").style.x, 250);
      assert.equal(getNode(nodeState, abId, "abs-1").style.y, 10);
      assert.equal(getNode(nodeState, abId, "abs-3").style.x, 10);
      assert.equal(getNode(nodeState, abId, "abs-3").style.y, 20);
    }
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.equal(getNode(nodeState, "sync-desk", "abs-1").style.x, 10);
    assert.equal(getNode(nodeState, "sync-mob", "abs-3").style.x, 250);

    // SWAP_NODES flow sibling child-order swap on ArtboardItem + sync + 1-step UNDO
    nodeState = canvasReducer(nodeState, {
      type: "SWAP_NODES",
      itemId: "sync-desk",
      nodeIds: ["flow-a", "flow-c"],
    });
    for (const abId of ["sync-desk", "sync-mob"]) {
      const order = getNode(nodeState, abId, "flow-wrap").children?.map((c) => c.id);
      assert.deepEqual(
        order,
        ["flow-c", "flow-b", "flow-a"],
        `flow SWAP_NODES reorders children on ${abId}`,
      );
    }
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    for (const abId of ["sync-desk", "sync-mob"]) {
      const order = getNode(nodeState, abId, "flow-wrap").children?.map((c) => c.id);
      assert.deepEqual(
        order,
        ["flow-a", "flow-b", "flow-c"],
        `1-step UNDO restores flow child order on ${abId}`,
      );
    }

    // Same 4 actions on FrameItem (ALIGN_NODES, DISTRIBUTE_NODES, TIDY_UP_NODES, SWAP_NODES absolute + flow) + 1-step UNDO
    nodeState = {
      ...nodeState,
      selection: {
        selectedItemIds: ["frame-multi"],
        selectedNodeId: "abs-1",
        selectedNodeIds: ["abs-1", "abs-2", "abs-3"],
        activeItemId: "frame-multi",
      },
    };
    nodeState = canvasReducer(nodeState, {
      type: "ALIGN_NODES",
      itemId: "frame-multi",
      direction: "bottom",
    });
    // maxBottom = max(20+40, 60+40, 10+40) = 100 -> y = 60 for all
    assert.equal(getNode(nodeState, "frame-multi", "abs-1").style.y, 60);
    assert.equal(getNode(nodeState, "frame-multi", "abs-3").style.y, 60);
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.equal(getNode(nodeState, "frame-multi", "abs-1").style.y, 20);

    nodeState = canvasReducer(nodeState, {
      type: "DISTRIBUTE_NODES",
      itemId: "frame-multi",
      axis: "horizontal",
    });
    assert.equal(getNode(nodeState, "frame-multi", "abs-2").style.x, 130);
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.equal(getNode(nodeState, "frame-multi", "abs-2").style.x, 100);

    nodeState = canvasReducer(nodeState, {
      type: "TIDY_UP_NODES",
      itemId: "frame-multi",
      nodeIds: ["abs-1", "abs-2", "abs-3"],
      gap: 20,
    });
    assert.equal(getNode(nodeState, "frame-multi", "abs-1").style.x, 10);
    assert.equal(getNode(nodeState, "frame-multi", "abs-2").style.x, 90);
    assert.equal(getNode(nodeState, "frame-multi", "abs-3").style.x, 170);
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.equal(getNode(nodeState, "frame-multi", "abs-2").style.x, 100);

    nodeState = canvasReducer(nodeState, {
      type: "SWAP_NODES",
      itemId: "frame-multi",
      nodeIds: ["abs-1", "abs-2"],
    });
    assert.equal(getNode(nodeState, "frame-multi", "abs-1").style.x, 100);
    assert.equal(getNode(nodeState, "frame-multi", "abs-2").style.x, 10);
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.equal(getNode(nodeState, "frame-multi", "abs-1").style.x, 10);

    nodeState = canvasReducer(nodeState, {
      type: "SWAP_NODES",
      itemId: "frame-multi",
      nodeIds: ["flow-a", "flow-b"],
    });
    assert.deepEqual(
      getNode(nodeState, "frame-multi", "flow-wrap").children?.map((c) => c.id),
      ["flow-b", "flow-a", "flow-c"],
    );
    nodeState = canvasReducer(nodeState, { type: "UNDO" });
    assert.deepEqual(
      getNode(nodeState, "frame-multi", "flow-wrap").children?.map((c) => c.id),
      ["flow-a", "flow-b", "flow-c"],
    );

    // 3c. Reducer canvas item actions (ALIGN_ITEMS, DISTRIBUTE_ITEMS, TIDY_UP_ITEMS, SWAP_ITEMS)
    //     + locked item immunity + 1-step UNDO
    let itemState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [
        makeFrameItem("it-1", 0, 50, 100, 80),
        makeFrameItem("it-2", 140, 120, 100, 80),
        makeFrameItem("it-3", 400, 20, 100, 80),
        makeFrameItem("it-locked", 260, 300, 100, 80, [], { locked: true }),
      ],
    });

    // ALIGN_ITEMS
    itemState = canvasReducer(itemState, {
      type: "ALIGN_ITEMS",
      itemIds: ["it-1", "it-2", "it-3", "it-locked"],
      direction: "top",
    });
    assert.equal(getItem(itemState, "it-1").y, 20);
    assert.equal(getItem(itemState, "it-2").y, 20);
    assert.equal(getItem(itemState, "it-3").y, 20);
    assert.equal(getItem(itemState, "it-locked").y, 300, "ALIGN_ITEMS never moves locked items");
    itemState = canvasReducer(itemState, { type: "UNDO" });
    assert.equal(getItem(itemState, "it-1").y, 50);
    assert.equal(getItem(itemState, "it-2").y, 120);

    // DISTRIBUTE_ITEMS: span 0..500 (500), totalW 300 -> gap 100 -> x = 0, 200, 400
    itemState = canvasReducer(itemState, {
      type: "DISTRIBUTE_ITEMS",
      itemIds: ["it-1", "it-2", "it-3", "it-locked"],
      axis: "horizontal",
    });
    assert.equal(getItem(itemState, "it-1").x, 0);
    assert.equal(getItem(itemState, "it-2").x, 200);
    assert.equal(getItem(itemState, "it-3").x, 400);
    assert.equal(getItem(itemState, "it-locked").x, 260, "DISTRIBUTE_ITEMS never moves locked items");
    itemState = canvasReducer(itemState, { type: "UNDO" });
    assert.equal(getItem(itemState, "it-2").x, 140);

    // TIDY_UP_ITEMS with explicit gap=40 -> x = 0, 140, 280; y = 20
    itemState = canvasReducer(itemState, {
      type: "TIDY_UP_ITEMS",
      itemIds: ["it-1", "it-2", "it-3", "it-locked"],
      gap: 40,
    });
    assert.equal(getItem(itemState, "it-1").x, 0);
    assert.equal(getItem(itemState, "it-2").x, 140);
    assert.equal(getItem(itemState, "it-3").x, 280);
    assert.equal(getItem(itemState, "it-1").y, 20);
    assert.equal(getItem(itemState, "it-locked").x, 260, "TIDY_UP_ITEMS never moves locked items");
    assert.equal(getItem(itemState, "it-locked").y, 300, "TIDY_UP_ITEMS never moves locked items");
    itemState = canvasReducer(itemState, { type: "UNDO" });
    assert.equal(getItem(itemState, "it-3").x, 400);
    assert.equal(getItem(itemState, "it-1").y, 50);

    // SWAP_ITEMS on unlocked pair + 1-step UNDO
    itemState = canvasReducer(itemState, {
      type: "SWAP_ITEMS",
      itemIds: ["it-1", "it-3"],
    });
    assert.equal(getItem(itemState, "it-1").x, 400);
    assert.equal(getItem(itemState, "it-1").y, 20);
    assert.equal(getItem(itemState, "it-3").x, 0);
    assert.equal(getItem(itemState, "it-3").y, 50);
    itemState = canvasReducer(itemState, { type: "UNDO" });
    assert.equal(getItem(itemState, "it-1").x, 0);
    assert.equal(getItem(itemState, "it-3").x, 400);

    // SWAP_ITEMS involving a locked item is a no-op
    const beforeLockedSwap = itemState;
    const afterLockedSwap = canvasReducer(itemState, {
      type: "SWAP_ITEMS",
      itemIds: ["it-1", "it-locked"],
    });
    assert.equal(afterLockedSwap, beforeLockedSwap, "SWAP_ITEMS with a locked item is a no-op");

    summary.push(
      "3. Multi-select align/distribute/tidy-up/swap (pure helpers + ArtboardItem/FrameItem/canvas-item reducers, responsive sync, lock immunity, 1-step UNDO)",
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. Raw `.svg` & Asset Export Helpers (`lib/canvas/asset-export.ts`)
  // ═══════════════════════════════════════════════════════════════════════════
  {
    // 4a. buildAssetFilename
    assert.equal(buildAssetFilename("Hero Card", "png", 1), "hero-card.png");
    assert.equal(buildAssetFilename("Hero Card", "png", 2), "hero-card@2x.png");
    assert.equal(buildAssetFilename("Hero Card", "webp", 3), "hero-card@3x.webp");
    assert.equal(buildAssetFilename("Logo Mark", "svg", 2), "logo-mark.svg");
    assert.equal(buildAssetFilename("Logo Mark", "svg", 3), "logo-mark.svg");
    assert.equal(buildAssetFilename("  !!! $$$  ", "png", 2), "export@2x.png");
    assert.equal(buildAssetFilename("   ", "svg", 1), "export.svg");

    // 4b. Editable vector frame with compound shape `holes` + non-printing construction guides
    const vectorDoc: VectorDocumentData = {
      version: 1,
      paths: [
        {
          id: "ring-path",
          closed: true,
          anchors: [
            { x: 0, y: 0, mode: "corner" },
            { x: 100, y: 0, mode: "corner" },
            { x: 100, y: 100, mode: "corner" },
            { x: 0, y: 100, mode: "corner" },
          ],
          holes: [
            [
              { x: 30, y: 30, mode: "corner" },
              { x: 70, y: 30, mode: "corner" },
              { x: 70, y: 70, mode: "corner" },
              { x: 30, y: 70, mode: "corner" },
            ],
          ],
          style: {
            ...DEFAULT_VECTOR_STYLE,
            fill: "#111827",
            stroke: "#4B57DB",
            strokeWidth: 2,
            fillRule: "evenodd",
          },
        },
      ],
      guides: [
        {
          id: "guide-line-1",
          kind: "line",
          x1: -50,
          y1: 50,
          x2: 150,
          y2: 50,
        },
        {
          id: "guide-circle-1",
          kind: "circle",
          cx: 50,
          cy: 50,
          r: 60,
        },
      ],
    };
    const vectorFrame = vectorDocumentToFrameItem(vectorDoc, [], "Logo Ring");
    assert.ok(vectorFrame, "vectorDocumentToFrameItem produces an editable vector FrameItem");
    const vectorNode = getNodeTree(vectorFrame);
    assert.ok(vectorNode, "vector frame exposes DesignNode tree via getNodeTree()");

    const rawSvgNode: DesignNode = {
      id: "raw-svg",
      type: "svg",
      name: "Badge",
      style: { width: 48, height: 48, foreground: "#0F766E" },
      content: {
        svgViewBox: "0 0 48 48",
        svgElements: [
          {
            tag: "circle",
            attrs: { cx: "24", cy: "24", r: "18", stroke: "currentColor", "stroke-width": "3", fill: "none" },
          },
        ],
      },
    };
    const markupSvgNode: DesignNode = {
      id: "markup-svg",
      type: "svg",
      name: "LegacyMarkup",
      style: { width: 40, height: 40, foreground: "#1D4ED8" },
      content: {
        svgMarkup:
          '<svg viewBox="0 0 40 40"><rect x="4" y="4" width="32" height="32" fill="currentColor" /></svg>',
      },
    };
    const iconNode: DesignNode = {
      id: "lucide-icon",
      type: "icon",
      name: "Sparkles",
      style: { foreground: "#4B57DB", width: 28, height: 28 },
      content: { iconName: "sparkles" },
    };
    const singleSvgWrapper: DesignNode = {
      id: "svg-wrap",
      type: "frame",
      name: "SvgWrapper",
      style: { width: 48, height: 48 },
      children: [rawSvgNode],
    };
    const plainTextNode: DesignNode = {
      id: "plain-text",
      type: "text",
      name: "Headline",
      style: { fontSize: 24 },
      content: { text: "Hello" },
    };
    const multiChildFrame: DesignNode = {
      id: "multi-frame",
      type: "frame",
      name: "MultiChild",
      style: { width: 200, height: 100 },
      children: [rawSvgNode, plainTextNode],
    };

    // 4c. canExportRawSvg
    assert.equal(canExportRawSvg(rawSvgNode), true, "canExportRawSvg true for svg node");
    assert.equal(canExportRawSvg(iconNode), true, "canExportRawSvg true for icon node");
    assert.equal(
      canExportRawSvg(vectorNode, vectorFrame),
      true,
      "canExportRawSvg true for editable vector frame",
    );
    assert.equal(
      canExportRawSvg(singleSvgWrapper),
      true,
      "canExportRawSvg true for single-svg wrapper frame",
    );
    assert.equal(canExportRawSvg(plainTextNode), false, "canExportRawSvg false for plain text");
    assert.equal(
      canExportRawSvg(multiChildFrame),
      false,
      "canExportRawSvg false for multi-child frame",
    );
    assert.equal(canExportRawSvg(null), false, "canExportRawSvg false for null");

    // 4d. serializeNodeToStandaloneSvg
    const vectorSvg = serializeNodeToStandaloneSvg(vectorNode, vectorFrame);
    assert.ok(vectorSvg, "editable vector frame serializes to standalone SVG");
    assert.ok(
      vectorSvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'),
      "vector SVG has standalone xmlns",
    );
    assert.ok(
      vectorSvg.includes('fill-rule="evenodd"'),
      "vector SVG emits evenodd compound shape path",
    );
    assert.ok(
      (vectorSvg.match(/M\s+[-0-9.]+\s+[-0-9.]+/g) ?? []).length >= 2,
      "vector SVG compound path includes both outer contour and interior hole subpath",
    );
    assert.ok(
      !vectorSvg.includes("<line") &&
        !vectorSvg.includes("<circle") &&
        !vectorSvg.includes("guide-line-1") &&
        !vectorSvg.includes("guide-circle-1"),
      "vector SVG emits ZERO construction-guide markup",
    );

    const iconSvg = serializeNodeToStandaloneSvg(iconNode);
    assert.ok(iconSvg, "Lucide icon node serializes to standalone SVG");
    assert.ok(
      iconSvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'),
      "icon SVG has standalone xmlns",
    );
    assert.ok(iconSvg.includes('width="28"') && iconSvg.includes('height="28"'));
    assert.ok(iconSvg.includes('stroke="#4B57DB"'), "icon SVG resolves foreground color #4B57DB");
    assert.ok(!iconSvg.includes("currentColor"), "icon SVG resolves currentColor completely");

    const elementsSvg = serializeNodeToStandaloneSvg(rawSvgNode);
    assert.ok(elementsSvg, "svgElements node serializes to standalone SVG");
    assert.ok(elementsSvg.includes("<circle"), "svgElements SVG contains circle element");
    assert.ok(
      elementsSvg.includes('stroke="#0F766E"'),
      "svgElements resolves currentColor to foreground",
    );
    assert.ok(!elementsSvg.includes("currentColor"), "svgElements leaves zero currentColor");

    const markupSvg = serializeNodeToStandaloneSvg(markupSvgNode);
    assert.ok(markupSvg, "svgMarkup fallback node serializes to standalone SVG");
    assert.ok(markupSvg.includes("<rect"), "svgMarkup fallback preserves parsed rect element");
    assert.ok(
      markupSvg.includes('fill="#1D4ED8"'),
      "svgMarkup fallback resolves currentColor to foreground",
    );
    assert.ok(!markupSvg.includes("currentColor"), "svgMarkup fallback leaves zero currentColor");

    assert.equal(serializeNodeToStandaloneSvg(plainTextNode), null);

    summary.push(
      "4. Asset export helpers (buildAssetFilename, canExportRawSvg, standalone SVG for compound vector/icon/svgElements/svgMarkup)",
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. Repo & Design-System Hygiene Gate
  // ═══════════════════════════════════════════════════════════════════════════
  {
    const uiFiles = [
      "app/canvas-v1/components/inspector/ConstraintsControl.tsx",
      "app/canvas-v1/components/MultiSelectActionBar.tsx",
      "app/canvas-v1/components/InspectorPanelV3.tsx",
      "app/canvas-v1/components/ExportPopover.tsx",
    ];
    const bannedAll: Array<{ label: string; pattern: RegExp }> = [
      { label: "rounded-lg", pattern: /\brounded-lg\b/ },
      { label: "rounded-xl", pattern: /\brounded-xl\b/ },
      { label: "backdrop-blur", pattern: /\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b/ },
      { label: "text-[#A0A0A0]", pattern: /text-\[#A0A0A0\]/i },
    ];

    for (const rel of uiFiles) {
      const src = readRel(rel);
      for (const { label, pattern } of bannedAll) {
        assert.equal(pattern.test(src), false, `${rel} must not contain banned class "${label}"`);
      }
    }

    const exportPopoverSrc = readRel("app/canvas-v1/components/ExportPopover.tsx");
    const bannedExportPopover: Array<{ label: string; pattern: RegExp }> = [
      { label: "transition-colors", pattern: /\btransition-colors\b/ },
      { label: "bg-white", pattern: /\bbg-white\b/ },
      { label: "#4B57DB", pattern: /#4B57DB/i },
    ];
    for (const { label, pattern } of bannedExportPopover) {
      assert.equal(
        pattern.test(exportPopoverSrc),
        false,
        `ExportPopover.tsx must not contain banned token "${label}"`,
      );
    }

    summary.push("5. Repo & design-system hygiene gate (4 UI surfaces verified clean)");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. PR #137 P2 Review Findings Regressions (6/6 pinned)
  // ═══════════════════════════════════════════════════════════════════════════
  {
    // 6.1 [P2] Raster export transformed AABB math (90°, 45°, 180°, scale)
    const rot90 = computeTransformedExportBox(
      100,
      40,
      { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 },
      50,
      20,
    );
    assert.deepEqual(
      rot90,
      { width: 40, height: 100, offsetX: -30, offsetY: 30 },
      "90° rotation of 100×40 around center produces exact 40×100 box with (-30, 30) offset",
    );

    const cos45 = Math.cos(Math.PI / 4);
    const sin45 = Math.sin(Math.PI / 4);
    const rot45 = computeTransformedExportBox(
      100,
      40,
      { a: cos45, b: sin45, c: -sin45, d: cos45, e: 0, f: 0 },
      50,
      20,
    );
    assert.equal(rot45.width, 99, "45° rotation of 100×40 expands width to ceil(70√2) = 99");
    assert.equal(rot45.height, 99, "45° rotation of 100×40 expands height to ceil(70√2) = 99");
    // Verify all 4 transformed corners land within [0, rot45.width] × [0, rot45.height]
    for (const [cx, cy] of [
      [0, 0],
      [100, 0],
      [100, 40],
      [0, 40],
    ] as const) {
      const tx = 50 + cos45 * (cx - 50) - sin45 * (cy - 20) + rot45.offsetX;
      const ty = 20 + sin45 * (cx - 50) + cos45 * (cy - 20) + rot45.offsetY;
      assert.ok(
        tx >= -1e-6 && tx <= rot45.width + 1e-6 && ty >= -1e-6 && ty <= rot45.height + 1e-6,
        `45° rotated corner (${cx},${cy}) maps inside output box (${tx.toFixed(2)}, ${ty.toFixed(2)})`,
      );
    }

    const rot180 = computeTransformedExportBox(
      100,
      40,
      { a: -1, b: 0, c: 0, d: -1, e: 0, f: 0 },
      50,
      20,
    );
    assert.deepEqual(
      rot180,
      { width: 100, height: 40, offsetX: 0, offsetY: 0 },
      "180° rotation preserves 100×40 box with zero offset",
    );

    const scaled2x = computeTransformedExportBox(
      100,
      40,
      { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
      50,
      20,
    );
    assert.deepEqual(
      scaled2x,
      { width: 200, height: 80, offsetX: 50, offsetY: 20 },
      "2x center scale expands box to 200×80 with (+50, +20) offset",
    );

    // 6.2 [P2] Hug / Fill layers use measuredSizes (no overlap on TIDY_UP_NODES + gap)
    const hugFillAb = makeArtboard(
      "ab-hug-fill",
      "desktop",
      [
        {
          id: "hf-n1",
          type: "frame",
          name: "HugLayer",
          style: { position: "absolute", x: 20, y: 30, width: "hug", height: "hug" },
          children: [],
        },
        {
          id: "hf-n2",
          type: "frame",
          name: "FillLayer",
          style: { position: "absolute", x: 50, y: 30, width: "fill", height: 40 },
          children: [],
        },
      ],
      { siteId: "site-hf", width: 800, height: 600 },
    );
    const hfInit = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [hugFillAb],
    });
    const measuredSizes = {
      "hf-n1": { width: 140, height: 40 },
      "hf-n2": { width: 100, height: 40 },
    };
    const hfAfterTidy = canvasReducer(hfInit, {
      type: "TIDY_UP_NODES",
      itemId: "ab-hug-fill",
      nodeIds: ["hf-n1", "hf-n2"],
      gap: 16,
      measuredSizes,
    });
    const n1After = getNode(hfAfterTidy, "ab-hug-fill", "hf-n1");
    const n2After = getNode(hfAfterTidy, "ab-hug-fill", "hf-n2");
    assert.equal(n1After.style.x, 20, "hug layer keeps anchor x=20");
    assert.equal(
      n2After.style.x,
      20 + 140 + 16,
      "TIDY_UP_NODES with measuredSizes places fill layer at n1.x + 140 + 16 = 176 (zero overlap)",
    );
    const resolvedHfRects = resolveNodeLayoutRects(
      ["hf-n1", "hf-n2"],
      getNodeTree(getItem(hfAfterTidy, "ab-hug-fill"))!,
      "desktop",
      measuredSizes,
    );
    assert.equal(
      getCommonSelectionGap(resolvedHfRects),
      16,
      "getCommonSelectionGap reads exact 16px gap for Hug/Fill layers using measuredSizes",
    );

    // 6.3 [P2] Nested pins propagate recursively when a parent stretches
    const nestedPinAb = makeArtboard(
      "ab-nested-pins",
      "desktop",
      [
        {
          id: "gp-frame",
          type: "frame",
          name: "Grandparent",
          style: { width: 100, height: 100 },
          children: [
            {
              id: "p-stretch",
              type: "frame",
              name: "StretchedParent",
              style: {
                position: "absolute",
                x: 0,
                y: 0,
                width: 100,
                height: 100,
                constraints: { horizontal: "left-right", vertical: "top" },
              },
              children: [
                {
                  id: "gc-right-pin",
                  type: "frame",
                  name: "RightPinnedGrandchild",
                  style: {
                    position: "absolute",
                    x: 70,
                    y: 10,
                    width: 20,
                    height: 20,
                    constraints: { horizontal: "right", vertical: "top" },
                  },
                  children: [],
                },
              ],
            },
          ],
        },
      ],
      { siteId: "site-nested-pins", width: 800, height: 600 },
    );
    let nestedState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [nestedPinAb],
    });
    nestedState = canvasReducer(nestedState, {
      type: "UPDATE_NODE_STYLE",
      itemId: "ab-nested-pins",
      nodeId: "gp-frame",
      style: { width: 200 },
    });
    assert.equal(
      getNode(nestedState, "ab-nested-pins", "p-stretch").style.width,
      200,
      "direct child with left-right stretches from 100 to 200",
    );
    assert.equal(
      getNode(nestedState, "ab-nested-pins", "gc-right-pin").style.x,
      170,
      "right-pinned grandchild updates x from 70 -> 170 (preserving 10px right inset)",
    );

    // 6.4 [P2] ALIGN_ITEMS right aligns visible 390px Mobile right edges
    const mobileAlignInit = createInitialReducerState({
      ...createEmptyCanvas(),
      activeBreakpoint: "mobile",
      items: [
        makeArtboard("ab-mob-a", "desktop", [], {
          siteId: "site-mob-a",
          width: 1440,
          height: 900,
          x: 100,
          y: 0,
        }),
        makeArtboard("ab-mob-b", "desktop", [], {
          siteId: "site-mob-b",
          width: 1200,
          height: 900,
          x: 600,
          y: 1000,
        }),
      ],
    });
    const boundsBeforeA = getCanvasItemDisplayBounds(getItem(mobileAlignInit, "ab-mob-a"), "mobile");
    const boundsBeforeB = getCanvasItemDisplayBounds(getItem(mobileAlignInit, "ab-mob-b"), "mobile");
    assert.equal(boundsBeforeA.width, 390, "desktop artboard A renders at 390px in mobile view");
    assert.equal(boundsBeforeB.width, 390, "desktop artboard B renders at 390px in mobile view");

    const mobileAligned = canvasReducer(mobileAlignInit, {
      type: "ALIGN_ITEMS",
      itemIds: ["ab-mob-a", "ab-mob-b"],
      direction: "right",
    });
    const mobA = getItem(mobileAligned, "ab-mob-a");
    const mobB = getItem(mobileAligned, "ab-mob-b");
    const mobRightA = mobA.x + getCanvasItemDisplayBounds(mobA, "mobile").width;
    const mobRightB = mobB.x + getCanvasItemDisplayBounds(mobB, "mobile").width;
    assert.equal(
      mobRightA,
      mobRightB,
      "ALIGN_ITEMS right in mobile view aligns visible 390px right edges to exact same x (0px apart)",
    );
    assert.equal(mobA.x, 600, "artboard A moves to x=600 to match artboard B's mobile right edge");

    // 6.5 [P2] Raw SVG export respects mobile responsiveOverrides (size + foreground)
    const responsiveIcon: DesignNode = {
      id: "resp-icon",
      type: "icon",
      name: "ResponsiveSparkles",
      style: { width: 24, height: 24, foreground: "#111111" },
      responsiveOverrides: {
        mobile: { width: 48, height: 48, foreground: "#FF0000" },
      },
      content: { iconName: "sparkles" },
    };
    const desktopIconSvg = serializeNodeToStandaloneSvg(responsiveIcon, null, null, "desktop");
    const mobileIconSvg = serializeNodeToStandaloneSvg(responsiveIcon, null, null, "mobile");
    assert.ok(desktopIconSvg, "desktop icon serializes to SVG");
    assert.ok(
      desktopIconSvg.includes('width="24"') &&
        desktopIconSvg.includes('height="24"') &&
        desktopIconSvg.includes('stroke="#111111"'),
      "desktop SVG export uses 24px #111111",
    );
    assert.ok(mobileIconSvg, "mobile icon serializes to SVG");
    assert.ok(
      mobileIconSvg.includes('width="48"') &&
        mobileIconSvg.includes('height="48"') &&
        mobileIconSvg.includes('stroke="#FF0000"'),
      "mobile SVG export uses responsiveOverrides.mobile 48px #FF0000",
    );

    const fontSizeResponsiveIcon: DesignNode = {
      id: "resp-fs-icon",
      type: "icon",
      name: "FontSizedIcon",
      style: { fontSize: 24, foreground: "#111111" },
      responsiveOverrides: {
        mobile: { fontSize: 48, foreground: "#FF0000" },
      },
      content: { iconName: "sparkles" },
    };
    const mobileFsIconSvg = serializeNodeToStandaloneSvg(
      fontSizeResponsiveIcon,
      null,
      null,
      "mobile",
    );
    assert.ok(
      mobileFsIconSvg &&
        mobileFsIconSvg.includes('width="48"') &&
        mobileFsIconSvg.includes('height="48"') &&
        mobileFsIconSvg.includes('stroke="#FF0000"'),
      "mobile SVG export respects fontSize-driven icon sizing overrides",
    );

    // 6.6 [P2] childWrapperStyle treats numeric and string maxHeight/maxWidth caps identically (and omits "none")
    const flexColParent: DesignNode = {
      id: "p2-col",
      type: "frame",
      name: "Col600",
      style: { display: "flex", flexDirection: "column", height: 600 },
      children: [],
    };
    const flexRowParent: DesignNode = {
      id: "p2-row",
      type: "frame",
      name: "Row600",
      style: { display: "flex", flexDirection: "row", width: 600 },
      children: [],
    };
    const numMaxH = childWrapperStyle(
      flexColParent,
      { id: "c1", type: "frame", name: "C1", style: { flexGrow: 1, maxHeight: 100 }, children: [] },
      false,
    );
    const strMaxH = childWrapperStyle(
      flexColParent,
      { id: "c2", type: "frame", name: "C2", style: { flexGrow: 1, maxHeight: "100px" }, children: [] },
      false,
    );
    const noneMaxH = childWrapperStyle(
      flexColParent,
      { id: "c3", type: "frame", name: "C3", style: { flexGrow: 1, maxHeight: "none" }, children: [] },
      false,
    );
    const strMaxW = childWrapperStyle(
      flexRowParent,
      { id: "c4", type: "frame", name: "C4", style: { flexGrow: 1, maxWidth: "400px" }, children: [] },
      false,
    );
    const pctMaxW = childWrapperStyle(
      flexRowParent,
      { id: "c5", type: "frame", name: "C5", style: { flexGrow: 1, maxWidth: "70%" }, children: [] },
      false,
    );
    assert.equal(numMaxH.maxHeight, 100, "numeric maxHeight: 100 forwarded to flex-column wrapper");
    assert.equal(strMaxH.maxHeight, "100px", 'string maxHeight: "100px" forwarded identically to flex-column wrapper');
    assert.equal("maxHeight" in noneMaxH, false, 'maxHeight: "none" omitted from flex-column wrapper');
    assert.equal(strMaxW.maxWidth, "400px", 'string maxWidth: "400px" forwarded to flex-row wrapper');
    assert.equal("maxWidth" in pctMaxW, false, 'percentage maxWidth: "70%" omitted from flex-row wrapper');

    summary.push(
      "6. PR #137 P2 review regressions (rotated raster AABB, Hug/Fill measuredSizes gap, recursive nested pins, mobile ALIGN_ITEMS right, mobile SVG export, string maxHeight flex wrapper)",
    );
  }

  for (const line of summary) {
    console.log(`  PASS  ${line}`);
  }
  console.log(`layout-precision-export proof passed (${summary.length}/6 sections).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
