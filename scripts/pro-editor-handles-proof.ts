/**
 * Proof gate — Pro Editor Direct Handles, Per-Side Borders, Eyedropper & V6 Copy/Paste Style.
 *
 * Verifies:
 * 1. Per-side borders (`designStyleToCSS`, `designNodeToHTML`, `designNodeToTSX`,
 *    `validateAndNormalizeDesignTree`, and `overridePatch` mobile responsive zero-border override).
 * 2. Eyedropper (`parseCssColorToHex` color parsing and `ColorPickerPopover.tsx` button + hygiene).
 * 3. V6 Copy/Paste Style (`STYLE_COPY_KEYS` coverage and `extractCopyableDesignStyle` deep cloning).
 * 4. On-canvas direct handle math (`parseCornerRadii`, `formatCornerRadii`, `cornerHandlePosition`,
 *    `dragDeltaToCornerRadius`, `linearGradientEndpoints`, `endpointsToLinearAngle`,
 *    `pointToLinearStopPosition`, `pointToGradientCenterPct`, `conicAngleFromCenter`).
 * 5. Direct Manipulation & Layout Handles UI (`DirectManipulationHandles` SSR markup for linear,
 *    radial, and conic gradients, plus `ComposeDocumentViewV6` mount & design-system hygiene checks).
 *
 * Run: npm run proof:pro-editor-handles
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { DesignNode, DesignNodeStyle } from "../lib/canvas/design-node";
import { overridePatch, resolveEffectiveStyle } from "../lib/canvas/breakpoint-override";
import { formatGap, parseGap } from "../lib/canvas/alignment-grid";
import { applyNodeStylePatch } from "../lib/canvas/canvas-reducer";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { buttonReset, inputShellStyle, withoutBorder } from "../lib/canvas/node-content-style";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import { parseCssColorToHex, sampleCssGradientAtPoint } from "../lib/canvas/eyedropper";
import {
  conicAngleFromCenter,
  cornerHandlePosition,
  dragDeltaToCornerRadius,
  endpointsToLinearAngle,
  formatCornerRadii,
  linearGradientEndpoints,
  parseCornerRadii,
  pointToGradientCenterPct,
  pointToLinearStopPosition,
  type CornerKey,
} from "../lib/canvas/direct-handle-math";
import {
  extractCopyableDesignStyle,
  STYLE_COPY_KEYS,
} from "../app/canvas-v1/hooks/useCanvasKeyboard";
import { DirectManipulationHandles } from "../app/canvas-v1/components/DirectManipulationHandles";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function main() {
  const results: string[] = [];

  // ── 1. Per-Side Borders ───────────────────────────────────────────────────
  const bottomBorderCss = designStyleToCSS({
    borderColor: "#E5E7EB",
    borderSides: { bottom: 1 },
  });
  assert.equal(bottomBorderCss.borderStyle, "solid", "borderSides: { bottom: 1 } sets borderStyle: solid");
  assert.equal(bottomBorderCss.borderBottomWidth, 1, "borderSides: { bottom: 1 } sets borderBottomWidth: 1");
  assert.equal(bottomBorderCss.borderTopWidth, 0, "borderSides: { bottom: 1 } sets borderTopWidth: 0");
  assert.equal(bottomBorderCss.borderRightWidth, 0, "borderSides: { bottom: 1 } sets borderRightWidth: 0");
  assert.equal(bottomBorderCss.borderLeftWidth, 0, "borderSides: { bottom: 1 } sets borderLeftWidth: 0");
  assert.equal(bottomBorderCss.borderWidth, undefined, "per-side border omits shorthand borderWidth");

  const zeroBorderCss = designStyleToCSS({
    borderSides: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  assert.equal(zeroBorderCss.borderWidth, 0, "all-zero borderSides emits clean borderWidth: 0 override");
  assert.equal(zeroBorderCss.borderStyle, undefined, "all-zero borderSides omits borderStyle");
  assert.equal(zeroBorderCss.borderTopWidth, undefined, "all-zero borderSides omits borderTopWidth");
  assert.equal(zeroBorderCss.borderBottomWidth, undefined, "all-zero borderSides omits borderBottomWidth");

  const clearedBorderOverride = overridePatch(
    { borderSides: undefined },
    { borderSides: { bottom: 1 } },
  );
  assert.deepEqual(
    clearedBorderOverride.set.borderSides,
    { top: 0, right: 0, bottom: 0, left: 0 },
    "overridePatch clears desktop borderSides with explicit all-zero borderSides",
  );

  // Mobile switching from desktop per-side borderSides -> uniform borderWidth: 1
  const uniformFromSidesOverride = overridePatch(
    { borderWidth: 1, borderSides: undefined },
    { borderSides: { bottom: 2 } },
  );
  assert.equal(uniformFromSidesOverride.set.borderWidth, 1, "overridePatch sets mobile uniform borderWidth: 1");
  assert.deepEqual(
    uniformFromSidesOverride.set.borderSides,
    {},
    "overridePatch clears desktop borderSides to {} when replacing with positive uniform borderWidth",
  );
  const mobileUniformNode: DesignNode = {
    id: "mobile-uniform-from-sides",
    type: "frame",
    name: "Mobile Uniform From Sides",
    style: { borderColor: "#111111", borderSides: { bottom: 2 } },
    responsiveOverrides: { mobile: uniformFromSidesOverride.set },
    children: [],
  };
  const mobileUniformEffective = resolveEffectiveStyle(mobileUniformNode, "mobile");
  const mobileUniformCss = designStyleToCSS(mobileUniformEffective);
  assert.equal(mobileUniformCss.borderWidth, 1, "mobile uniform override over desktop borderSides renders borderWidth: 1");
  assert.equal(mobileUniformCss.borderStyle, "solid", "mobile uniform override renders borderStyle: solid");
  assert.equal(mobileUniformCss.borderBottomWidth, undefined, "mobile uniform override omits per-side borderBottomWidth");

  // Input / Button / Divider per-side border parity
  const underlineInputNode: DesignNode = {
    id: "underline-input",
    type: "input",
    name: "Underline Input",
    content: { inputType: "text", placeholder: "Email" },
    style: { borderColor: "#4B57DB", borderSides: { bottom: 2 } },
  };
  const underlineInputShell = inputShellStyle(designStyleToCSS(underlineInputNode.style), underlineInputNode);
  assert.equal(underlineInputShell.borderWidth, undefined, "inputShellStyle does not clobber per-side borderSides with default borderWidth: 1");
  assert.equal(underlineInputShell.borderBottomWidth, 2, "inputShellStyle preserves borderBottomWidth: 2");
  assert.equal(underlineInputShell.borderTopWidth, 0, "inputShellStyle preserves borderTopWidth: 0");

  const underlineInputTsx = designNodeToTSX(underlineInputNode);
  assert.ok(
    underlineInputTsx.includes("border-b-[2px]") && underlineInputTsx.includes("border-t-0"),
    "TSX export preserves per-side border classes on input node",
  );
  assert.ok(
    !/className="[^"]*\bborder\b(?!-)/.test(underlineInputTsx),
    "TSX export omits conflicting default Tailwind 'border' class on input node with borderSides",
  );

  const sideBorderButton: DesignNode = {
    id: "side-border-btn",
    type: "button",
    name: "Side Border Button",
    content: { label: "Save" },
    style: { borderColor: "#111111", borderSides: { bottom: 2 } },
  };
  assert.equal(buttonReset(sideBorderButton).border, undefined, "buttonReset omits border: none when borderSides is set");

  const strippedDividerCss = withoutBorder(designStyleToCSS({ borderColor: "#111111", borderSides: { bottom: 2 } }));
  assert.equal(strippedDividerCss.borderTopWidth, undefined, "withoutBorder strips borderTopWidth");
  assert.equal(strippedDividerCss.borderRightWidth, undefined, "withoutBorder strips borderRightWidth");
  assert.equal(strippedDividerCss.borderBottomWidth, undefined, "withoutBorder strips borderBottomWidth");
  assert.equal(strippedDividerCss.borderLeftWidth, undefined, "withoutBorder strips borderLeftWidth");

  const borderTree: DesignNode = {
    id: "border-root",
    type: "frame",
    name: "Border Root",
    style: { width: "fill", display: "flex", flexDirection: "column" },
    children: [
      {
        id: "bottom-rule-row",
        type: "frame",
        name: "Bottom Rule Row",
        style: {
          width: "fill",
          borderColor: "#E5E7EB",
          borderSides: { bottom: 1 },
        },
        responsiveOverrides: {
          mobile: {
            borderSides: { top: 0, right: 0, bottom: 0, left: 0 },
          },
        },
        children: [],
      },
      {
        id: "thick-side-row",
        type: "frame",
        name: "Thick Left Rule",
        style: {
          width: "fill",
          borderColor: "#4B57DB",
          borderSides: { left: 3 },
        },
        children: [],
      },
      {
        id: "uniform-cleared-mobile",
        type: "frame",
        name: "Uniform Cleared Mobile",
        style: {
          width: "fill",
          borderColor: "#111111",
          borderWidth: 2,
        },
        responsiveOverrides: {
          mobile: {
            borderSides: { top: 0, right: 0, bottom: 0, left: 0 },
          },
        },
        children: [],
      },
    ],
  };

  const validatedBorders = validateAndNormalizeDesignTree(borderTree);
  assert.equal(validatedBorders.ok, true, "validator accepts valid per-side borders and mobile zero-border override");
  assert.deepEqual(
    validatedBorders.tree.children?.[0]?.responsiveOverrides?.mobile?.borderSides,
    { top: 0, right: 0, bottom: 0, left: 0 },
    "validator preserves all-zero borderSides inside mobile responsiveOverrides",
  );

  const borderHtml = designNodeToHTML(validatedBorders.tree);
  assert.ok(borderHtml.includes("border-style: solid"), "HTML export emits border-style: solid for per-side border");
  assert.ok(borderHtml.includes("border-bottom-width: 1px"), "HTML export emits border-bottom-width: 1px");
  assert.ok(borderHtml.includes("border-top-width: 0px"), "HTML export emits border-top-width: 0px");
  assert.ok(borderHtml.includes("border-right-width: 0px"), "HTML export emits border-right-width: 0px");
  assert.ok(borderHtml.includes("border-left-width: 0px"), "HTML export emits border-left-width: 0px");
  assert.ok(
    borderHtml.includes("@media (max-width:") && borderHtml.includes("border-width: 0px !important"),
    "HTML export emits mobile responsive zero-border override inside @media block",
  );

  const borderTsx = designNodeToTSX(validatedBorders.tree);
  assert.ok(
    borderTsx.includes("border-solid") &&
      borderTsx.includes("border-b") &&
      borderTsx.includes("border-t-0") &&
      borderTsx.includes("border-r-0") &&
      borderTsx.includes("border-l-0"),
    "TSX export emits clean Tailwind per-side classes (border-solid, border-b, border-t-0, border-r-0, border-l-0)",
  );
  assert.ok(borderTsx.includes("border-l-[3px]"), "TSX export emits arbitrary px width for non-1px side border");
  assert.ok(
    borderTsx.includes("[@media(max-width:767px)]:border-b-0"),
    "TSX export clears desktop per-side border on mobile override",
  );
  assert.ok(
    borderTsx.includes("[@media(max-width:767px)]:border-0"),
    "TSX export clears desktop uniform border via mobile all-zero borderSides override",
  );

  const dirtyBorderTree = {
    id: "dirty-root",
    type: "frame",
    name: "Dirty Root",
    style: { width: "fill" },
    children: [
      {
        id: "dirty-sides",
        type: "frame",
        name: "Dirty Sides",
        style: {
          borderSides: {
            top: -5,
            bottom: 200,
            left: 2,
            right: "not-a-number",
            diagonal: 9,
          },
        },
        children: [],
      },
      {
        id: "invalid-sides",
        type: "frame",
        name: "Invalid Sides",
        style: {
          borderSides: {
            top: "bad",
            unknown: 4,
          },
        },
        children: [],
      },
    ],
  } as unknown as DesignNode;

  const normalizedDirty = validateAndNormalizeDesignTree(dirtyBorderTree);
  assert.equal(normalizedDirty.ok, true, "validator normalizes out-of-range and invalid borderSides");
  assert.deepEqual(
    normalizedDirty.tree.children?.[0]?.style.borderSides,
    { top: 0, bottom: 64, left: 2 },
    "validator clamps -5 -> 0, 200 -> 64, preserves valid left: 2, and drops non-numeric / unknown keys",
  );
  assert.equal(
    normalizedDirty.tree.children?.[1]?.style.borderSides,
    undefined,
    "validator strips base borderSides when no valid numeric sides remain",
  );
  results.push("1. Per-side borders (CSS, HTML, TSX, mobile zero & uniform override, input/button/divider parity, validator clamping)");

  // ── 2. Eyedropper ─────────────────────────────────────────────────────────
  assert.equal(parseCssColorToHex("rgb(75, 87, 219)"), "#4B57DB", "parseCssColorToHex converts rgb(75, 87, 219)");
  assert.equal(parseCssColorToHex("rgba(255, 0, 128, 0.5)"), "#FF0080", "parseCssColorToHex converts rgba(255, 0, 128, 0.5)");
  assert.equal(parseCssColorToHex("#abc"), "#AABBCC", "parseCssColorToHex expands 3-digit #abc -> #AABBCC");
  assert.equal(parseCssColorToHex("#4b57db"), "#4B57DB", "parseCssColorToHex uppercases 6-digit hex");
  assert.equal(parseCssColorToHex("rgb(75 87 219 / 0.8)"), "#4B57DB", "parseCssColorToHex handles CSS Color 4 space syntax");
  assert.equal(parseCssColorToHex("transparent"), null, "parseCssColorToHex returns null for transparent");
  assert.equal(parseCssColorToHex("rgba(0, 0, 0, 0)"), null, "parseCssColorToHex returns null for rgba(0, 0, 0, 0)");
  assert.equal(parseCssColorToHex("none"), null, "parseCssColorToHex returns null for none");
  assert.equal(parseCssColorToHex("#0000"), null, "parseCssColorToHex returns null for fully transparent #0000");
  assert.equal(parseCssColorToHex("#00000000"), null, "parseCssColorToHex returns null for fully transparent #00000000");

  const colorPickerSrc = read("app/canvas-v1/components/ColorPickerPopover.tsx");
  assert.ok(
    colorPickerSrc.includes('aria-label="Pick color from canvas"'),
    "ColorPickerPopover.tsx renders the Eyedropper button ('Pick color from canvas')",
  );
  assert.ok(
    colorPickerSrc.includes("pickColorWithEyeDropper"),
    "ColorPickerPopover.tsx wires the Eyedropper button to pickColorWithEyeDropper",
  );
  assert.ok(
    !/\brounded-(?:lg|xl)\b/.test(colorPickerSrc),
    "ColorPickerPopover.tsx uses zero rounded-lg / rounded-xl",
  );
  assert.ok(
    !/backdrop-blur/.test(colorPickerSrc),
    "ColorPickerPopover.tsx uses zero backdrop-blur",
  );
  results.push("2. Eyedropper (parseCssColorToHex + ColorPickerPopover button & design-system hygiene)");

  // ── 3. V6 Copy/Paste Style ────────────────────────────────────────────────
  const requiredV6CopyKeys: Array<keyof DesignNodeStyle> = [
    "gradient",
    "borderWidth",
    "borderSides",
    "effects",
    "clipPath",
    "blendMode",
    "padding",
    "gap",
  ];
  for (const key of requiredV6CopyKeys) {
    assert.ok(STYLE_COPY_KEYS.includes(key), `STYLE_COPY_KEYS includes V6 key "${key}"`);
  }

  const sourceStyle: DesignNodeStyle = {
    width: 400,
    height: 240,
    position: "absolute",
    x: 24,
    y: 48,
    display: "flex",
    flexDirection: "column",
    background: "#1A1A1A",
    gradient: {
      type: "linear",
      angle: 135,
      position: { x: 50, y: 50 },
      stops: [
        { color: "#4B57DB", position: 0 },
        { color: "#0EA5E9", position: 100 },
      ],
    },
    foreground: "#FFFFFF",
    borderColor: "#333333",
    borderWidth: 2,
    borderSides: { top: 1, right: 0, bottom: 2, left: 0 },
    borderRadius: "16px 8px 0px 4px",
    opacity: 0.9,
    effects: [
      { id: "fx-1", type: "dropShadow", enabled: true, x: 0, y: 8, blur: 24, spread: -4, color: "rgba(0,0,0,0.25)" },
      { id: "fx-2", type: "layerBlur", enabled: true, radius: 4 },
    ],
    clipPath: {
      type: "polygon",
      polygon: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 50, y: 100 },
      ],
    },
    blendMode: "multiply",
    fontFamily: "Inter",
    fontSize: 18,
    fontWeight: 600,
    lineHeight: 1.4,
    letterSpacing: -0.02,
    fontStyle: "italic",
    textDecoration: "underline",
    textAlign: "center",
    padding: { top: 16, right: 24, bottom: 16, left: 24 },
    gap: 12,
  };

  const copied = extractCopyableDesignStyle(sourceStyle);
  assert.equal(copied.background, "#1A1A1A", "extractCopyableDesignStyle copies background");
  assert.equal(copied.blendMode, "multiply", "extractCopyableDesignStyle copies blendMode");
  assert.equal(copied.borderWidth, 2, "extractCopyableDesignStyle copies borderWidth");
  assert.equal(copied.gap, 12, "extractCopyableDesignStyle copies gap");
  assert.equal(copied.fontFamily, "Inter", "extractCopyableDesignStyle copies typography fields");
  assert.equal(copied.fontSize, 18, "extractCopyableDesignStyle copies fontSize");
  assert.equal(copied.width, undefined, "extractCopyableDesignStyle omits structural width");
  assert.equal(copied.height, undefined, "extractCopyableDesignStyle omits structural height");
  assert.equal(copied.x, undefined, "extractCopyableDesignStyle omits positional x");
  assert.equal(copied.display, undefined, "extractCopyableDesignStyle omits display");

  // Mutate every nested object/array in the copied style and prove the source is untouched
  assert.ok(copied.gradient && copied.gradient.stops[0] && copied.gradient.position);
  copied.gradient.angle = 270;
  copied.gradient.stops[0].color = "#FF0000";
  copied.gradient.stops[0].position = 25;
  copied.gradient.stops.push({ color: "#00FF00", position: 50 });
  copied.gradient.position.x = 10;

  assert.ok(copied.effects && copied.effects[0] && copied.effects[0].type === "dropShadow");
  copied.effects[0].blur = 99;
  copied.effects.pop();

  assert.ok(copied.borderSides);
  copied.borderSides.bottom = 12;

  assert.ok(copied.padding);
  copied.padding.top = 99;

  assert.ok(copied.clipPath?.polygon?.[0]);
  copied.clipPath.polygon[0].x = 77;

  assert.equal(sourceStyle.gradient?.angle, 135, "mutating copied gradient.angle does not mutate source");
  assert.equal(sourceStyle.gradient?.stops.length, 2, "mutating copied gradient.stops array does not mutate source");
  assert.equal(sourceStyle.gradient?.stops[0]?.color, "#4B57DB", "mutating copied gradient stop object does not mutate source");
  assert.equal(sourceStyle.gradient?.position?.x, 50, "mutating copied gradient.position does not mutate source");
  assert.equal(sourceStyle.effects?.length, 2, "mutating copied effects array does not mutate source");
  assert.equal(
    sourceStyle.effects?.[0]?.type === "dropShadow" ? sourceStyle.effects[0].blur : -1,
    24,
    "mutating copied effect entry does not mutate source",
  );
  assert.equal(sourceStyle.borderSides?.bottom, 2, "mutating copied borderSides does not mutate source");
  assert.equal(sourceStyle.padding?.top, 16, "mutating copied padding does not mutate source");
  assert.equal(sourceStyle.clipPath?.polygon?.[0]?.x, 0, "mutating copied clipPath.polygon does not mutate source");

  const solidOnlyCopied = extractCopyableDesignStyle({ background: "#FFFFFF", borderWidth: 1 });
  assert.ok("gradient" in solidOnlyCopied && solidOnlyCopied.gradient === undefined, "copying solid background includes gradient: undefined clear");
  assert.ok("borderSides" in solidOnlyCopied && solidOnlyCopied.borderSides === undefined, "copying uniform borderWidth includes borderSides: undefined clear");
  results.push("3. V6 Copy/Paste Style (STYLE_COPY_KEYS, deep-cloned isolation & complementary clearing)");

  // ── 4. On-Canvas Direct Handle Math ───────────────────────────────────────
  assert.deepEqual(
    parseCornerRadii(12, 50),
    { tl: 12, tr: 12, br: 12, bl: 12 },
    "parseCornerRadii expands uniform number",
  );
  assert.deepEqual(
    parseCornerRadii("16px 8px 0px 4px", 50),
    { tl: 16, tr: 8, br: 0, bl: 4 },
    "parseCornerRadii parses 4-token CSS string",
  );
  assert.deepEqual(
    parseCornerRadii("80px 30px -4px 100px", 24),
    { tl: 24, tr: 24, br: 0, bl: 24 },
    "parseCornerRadii clamps tokens to [0, maxRadius]",
  );
  assert.deepEqual(
    parseCornerRadii(999, 32),
    { tl: 32, tr: 32, br: 32, bl: 32 },
    "parseCornerRadii clamps uniform number to maxRadius",
  );
  const formattedAsymmetric = formatCornerRadii({ tl: 16, tr: 8, br: 0, bl: 4 });
  assert.equal(
    formattedAsymmetric,
    "16 8 0 4",
    "formatCornerRadii formats asymmetric corners as canonical unitless 4-token string",
  );
  assert.equal(
    designStyleToCSS({ borderRadius: formattedAsymmetric }).borderRadius,
    "16px 8px 0px 4px",
    "designStyleToCSS formats canonical 4-token borderRadius cleanly without pxpx",
  );
  assert.equal(
    designStyleToCSS({ borderRadius: "16px 8px 0px 4px" }).borderRadius,
    "16px 8px 0px 4px",
    "designStyleToCSS preserves px-suffixed 4-token borderRadius without emitting pxpx",
  );
  assert.equal(
    formatCornerRadii({ tl: 16, tr: 16, br: 16, bl: 16 }),
    16,
    "formatCornerRadii collapses equal corners to a single integer",
  );

  // Monotonic inward diagonal drag for all 4 corners + clean clamping to [0, maxRadius]
  const inwardVectors: Record<CornerKey, [number, number]> = {
    tl: [1, 1],
    tr: [-1, 1],
    br: [-1, -1],
    bl: [1, -1],
  };
  const maxR = 40;
  for (const corner of ["tl", "tr", "br", "bl"] as const) {
    const [sx, sy] = inwardVectors[corner];
    const r0 = dragDeltaToCornerRadius(corner, 4, 0, 0, maxR);
    const r1 = dragDeltaToCornerRadius(corner, 4, sx * 10, sy * 10, maxR);
    const r2 = dragDeltaToCornerRadius(corner, 4, sx * 20, sy * 20, maxR);
    const rMax = dragDeltaToCornerRadius(corner, 4, sx * 200, sy * 200, maxR);
    const rMin = dragDeltaToCornerRadius(corner, 4, -sx * 200, -sy * 200, maxR);
    assert.ok(r0 < r1 && r1 < r2, `${corner}: inward diagonal drag increases radius monotonically (${r0} < ${r1} < ${r2})`);
    assert.equal(rMax, maxR, `${corner}: inward drag clamps cleanly at maxRadius`);
    assert.equal(rMin, 0, `${corner}: outward drag clamps cleanly at 0`);

    const handlePos = cornerHandlePosition(corner, 16, 200, 120);
    assert.ok(
      handlePos.x >= 0 && handlePos.x <= 200 && handlePos.y >= 0 && handlePos.y <= 120,
      `${corner}: cornerHandlePosition stays inside box bounds`,
    );
  }

  // linearGradientEndpoints + endpointsToLinearAngle round-trip & Shift 15° snap
  for (const [w, h] of [
    [200, 200],
    [320, 160],
  ] as const) {
    for (const deg of [0, 90, 180, 270] as const) {
      const { start, end } = linearGradientEndpoints(deg, w, h);
      assert.equal(
        endpointsToLinearAngle(start, end, false),
        deg,
        `linearGradientEndpoints <-> endpointsToLinearAngle round-trips ${deg}° on ${w}x${h}`,
      );
    }
  }
  const rad43 = (43 * Math.PI) / 180;
  const pt43 = { x: 100 + Math.sin(rad43) * 80, y: 100 - Math.cos(rad43) * 80 };
  assert.equal(
    endpointsToLinearAngle({ x: 100, y: 100 }, pt43, false),
    43,
    "endpointsToLinearAngle computes un-snapped 43° accurately",
  );
  assert.equal(
    endpointsToLinearAngle({ x: 100, y: 100 }, pt43, true),
    45,
    "endpointsToLinearAngle Shift-snaps 43° -> 45°",
  );
  assert.equal(
    endpointsToLinearAngle({ x: 100, y: 100 }, { x: 100 - Math.sin((6 * Math.PI) / 180) * 80, y: 100 - Math.cos((6 * Math.PI) / 180) * 80 }, true),
    0,
    "endpointsToLinearAngle Shift-snaps 354° -> 0°",
  );

  // pointToLinearStopPosition
  assert.equal(pointToLinearStopPosition({ x: 0, y: 50 }, { x: 0, y: 50 }, { x: 200, y: 50 }), 0, "stop at start -> 0%");
  assert.equal(pointToLinearStopPosition({ x: 100, y: 50 }, { x: 0, y: 50 }, { x: 200, y: 50 }), 50, "stop at midpoint -> 50%");
  assert.equal(pointToLinearStopPosition({ x: 200, y: 50 }, { x: 0, y: 50 }, { x: 200, y: 50 }), 100, "stop at end -> 100%");
  assert.equal(pointToLinearStopPosition({ x: -40, y: 50 }, { x: 0, y: 50 }, { x: 200, y: 50 }), 0, "stop before start clamps to 0%");
  assert.equal(pointToLinearStopPosition({ x: 260, y: 50 }, { x: 0, y: 50 }, { x: 200, y: 50 }), 100, "stop past end clamps to 100%");

  // pointToGradientCenterPct
  assert.deepEqual(
    pointToGradientCenterPct({ x: 50, y: 150 }, 200, 200),
    { x: 25, y: 75 },
    "pointToGradientCenterPct maps (50, 150) on 200x200 to { x: 25, y: 75 }",
  );
  assert.deepEqual(
    pointToGradientCenterPct({ x: -25, y: 400 }, 200, 200),
    { x: 0, y: 100 },
    "pointToGradientCenterPct clamps out-of-bounds coordinates to [0, 100]",
  );

  // conicAngleFromCenter (with 15° Shift snap)
  assert.equal(conicAngleFromCenter({ x: 100, y: 100 }, { x: 100, y: 20 }, false), 0, "conicAngleFromCenter up -> 0°");
  assert.equal(conicAngleFromCenter({ x: 100, y: 100 }, { x: 180, y: 100 }, false), 90, "conicAngleFromCenter right -> 90°");
  assert.equal(conicAngleFromCenter({ x: 100, y: 100 }, { x: 100, y: 180 }, false), 180, "conicAngleFromCenter down -> 180°");
  assert.equal(conicAngleFromCenter({ x: 100, y: 100 }, { x: 20, y: 100 }, false), 270, "conicAngleFromCenter left -> 270°");
  assert.equal(conicAngleFromCenter({ x: 100, y: 100 }, pt43, false), 43, "conicAngleFromCenter un-snapped 43°");
  assert.equal(conicAngleFromCenter({ x: 100, y: 100 }, pt43, true), 45, "conicAngleFromCenter Shift-snaps 43° -> 45°");
  results.push("4. On-canvas direct handle math (corner radii + CSS px parity, diagonal drag, linear/radial/conic vectors & 15° snap)");

  // ── 5. Direct Manipulation & Layout Handles UI ────────────────────────────
  const linearFrame: DesignNode = {
    id: "linear-frame",
    type: "frame",
    name: "Linear Frame",
    style: {
      width: 240,
      height: 160,
      borderRadius: 12,
      gradient: {
        type: "linear",
        angle: 135,
        stops: [
          { color: "#4B57DB", position: 0 },
          { color: "#0EA5E9", position: 50 },
          { color: "#111827", position: 100 },
        ],
      },
    },
    children: [],
  };

  const linearMarkup = renderToStaticMarkup(
    React.createElement(DirectManipulationHandles, {
      node: linearFrame,
      nodeRect: { width: 240, height: 160 },
      zoom: 1,
      onUpdateStyle: () => {},
    }),
  );
  for (const corner of ["tl", "tr", "br", "bl"] as const) {
    assert.ok(
      linearMarkup.includes(`data-corner-radius-handle="${corner}"`),
      `DirectManipulationHandles renders corner handle "${corner}"`,
    );
  }
  assert.ok(linearMarkup.includes('data-gradient-handle="start"'), "Linear gradient renders start handle");
  assert.ok(linearMarkup.includes('data-gradient-handle="end"'), "Linear gradient renders end handle");
  assert.ok(linearMarkup.includes('data-gradient-stop-handle="0"'), "Linear gradient renders stop handle 0");
  assert.ok(linearMarkup.includes('data-gradient-stop-handle="1"'), "Linear gradient renders stop handle 1");
  assert.ok(linearMarkup.includes('data-gradient-stop-handle="2"'), "Linear gradient renders stop handle 2");

  const radialFrame: DesignNode = {
    ...linearFrame,
    id: "radial-frame",
    style: {
      ...linearFrame.style,
      gradient: {
        type: "radial",
        position: { x: 40, y: 60 },
        stops: [
          { color: "#4B57DB", position: 0 },
          { color: "#111827", position: 100 },
        ],
      },
    },
  };
  const radialMarkup = renderToStaticMarkup(
    React.createElement(DirectManipulationHandles, {
      node: radialFrame,
      nodeRect: { width: 240, height: 160 },
      zoom: 1,
      onUpdateStyle: () => {},
    }),
  );
  assert.ok(radialMarkup.includes('data-gradient-handle="center"'), "Radial gradient renders center handle");
  assert.ok(!radialMarkup.includes('data-gradient-handle="conic-angle"'), "Radial gradient does not render conic-angle handle");
  assert.ok(!radialMarkup.includes('data-gradient-handle="start"'), "Radial gradient does not render linear start handle");

  const conicFrame: DesignNode = {
    ...linearFrame,
    id: "conic-frame",
    style: {
      ...linearFrame.style,
      gradient: {
        type: "conic",
        angle: 45,
        position: { x: 50, y: 50 },
        stops: [
          { color: "#4B57DB", position: 0 },
          { color: "#0EA5E9", position: 100 },
        ],
      },
    },
  };
  const conicMarkup = renderToStaticMarkup(
    React.createElement(DirectManipulationHandles, {
      node: conicFrame,
      nodeRect: { width: 240, height: 160 },
      zoom: 1,
      onUpdateStyle: () => {},
    }),
  );
  assert.ok(conicMarkup.includes('data-gradient-handle="center"'), "Conic gradient renders center handle");
  assert.ok(conicMarkup.includes('data-gradient-handle="conic-angle"'), "Conic gradient renders conic-angle handle");

  const composeViewSrc = read("app/canvas-v1/components/ComposeDocumentViewV6.tsx");
  const directHandlesSrc = read("app/canvas-v1/components/DirectManipulationHandles.tsx");
  const layoutHandlesSrc = read("app/canvas-v1/components/LayoutHandlesOverlay.tsx");

  assert.ok(
    composeViewSrc.includes("<DirectManipulationHandles"),
    "ComposeDocumentViewV6.tsx mounts DirectManipulationHandles",
  );
  assert.ok(
    composeViewSrc.includes("<LayoutHandlesOverlay"),
    "ComposeDocumentViewV6.tsx mounts LayoutHandlesOverlay",
  );
  assert.ok(
    /zIndex:\s*25\b/.test(layoutHandlesSrc),
    "LayoutHandlesOverlay.tsx uses zIndex: 25 (below ResizeOverlay at 30)",
  );
  assert.ok(
    /data-gradient-vector-overlay="true"[\s\S]*?zIndex:\s*12\b/.test(directHandlesSrc),
    "DirectManipulationHandles.tsx raises gradient vector overlay SVG to zIndex: 12 (above resize edge strips at 10)",
  );

  for (const [label, src] of [
    ["DirectManipulationHandles.tsx", directHandlesSrc],
    ["LayoutHandlesOverlay.tsx", layoutHandlesSrc],
  ] as const) {
    assert.ok(!/\brounded-(?:lg|xl)\b/.test(src), `${label} has zero rounded-lg / rounded-xl`);
    assert.ok(!/backdrop-blur/.test(src), `${label} has zero backdrop-blur`);
  }
  results.push("5. DirectManipulationHandles SSR markup (linear/radial/conic), zIndex: 12/25 layering, ComposeDocumentViewV6 mounts & hygiene");

  // ── 6. PR #111 Codex review regressions (all 7 P2 fixes) ──────────────────
  // 6a. Finding #2: Mobile solid fill over desktop gradient stores an empty-stops sentinel that survives JSON reload
  const desktopGradNode: DesignNode = {
    id: "hero-grad",
    type: "frame",
    name: "Hero Gradient",
    style: {
      width: 320,
      height: 180,
      gradient: {
        type: "linear",
        angle: 90,
        stops: [
          { color: "#FF0000", position: 0 },
          { color: "#0000FF", position: 100 },
        ],
      },
    },
    children: [],
  };
  const patchedMobileNode = applyNodeStylePatch(
    desktopGradNode,
    { background: "#22C55E", gradient: undefined },
    "mobile",
  );
  assert.deepEqual(
    patchedMobileNode.responsiveOverrides?.mobile?.gradient,
    { type: "linear", stops: [] },
    "mobile solid fill stores empty-stops gradient clear sentinel over desktop gradient",
  );
  const reloadedMobileTree = validateAndNormalizeDesignTree(
    JSON.parse(JSON.stringify({
      id: "root-mob-grad",
      type: "frame",
      name: "Root",
      style: { width: "fill" },
      children: [patchedMobileNode],
    })) as DesignNode,
  );
  assert.equal(reloadedMobileTree.ok, true, "reloaded mobile gradient-clear tree validates cleanly");
  const reloadedMobileChild = reloadedMobileTree.tree.children![0]!;
  assert.deepEqual(
    reloadedMobileChild.responsiveOverrides?.mobile?.gradient,
    { type: "linear", stops: [] },
    "empty-stops mobile gradient clear survives JSON save + validator reload",
  );
  const resolvedMobileCss = designStyleToCSS(resolveEffectiveStyle(reloadedMobileChild, "mobile"));
  assert.equal(resolvedMobileCss.backgroundColor, "#22C55E", "mobile effective CSS renders solid backgroundColor");
  assert.equal(resolvedMobileCss.background, undefined, "mobile effective CSS clears desktop gradient shorthand");
  const mobHtml = designNodeToHTML(reloadedMobileTree.tree);
  assert.ok(mobHtml.includes("background: revert !important"), "HTML export reverts desktop gradient on mobile");
  const mobTsx = designNodeToTSX(reloadedMobileTree.tree);
  assert.ok(mobTsx.includes("![background-image:none]"), "TSX export clears desktop gradient on mobile");

  // 6b. Finding #5: Eyedropper fallback samples painted CSS gradients and never samples through unsampleable images
  const gradRect = { left: 100, top: 50, width: 200, height: 100 };
  const linearSampleLeft = sampleCssGradientAtPoint(
    "linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)",
    gradRect,
    102,
    100,
  );
  const linearSampleRight = sampleCssGradientAtPoint(
    "linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)",
    gradRect,
    298,
    100,
  );
  assert.ok(linearSampleLeft?.hex?.startsWith("#F"), `linear gradient left end samples red (${linearSampleLeft?.hex})`);
  assert.ok(linearSampleRight?.hex?.endsWith("FA") || linearSampleRight?.hex?.endsWith("FC") || linearSampleRight?.hex?.endsWith("FF") || linearSampleRight?.hex?.endsWith("FD") || linearSampleRight?.hex?.endsWith("FB"), `linear gradient right end samples blue (${linearSampleRight?.hex})`);
  const oklchSampleMid = sampleCssGradientAtPoint(
    "linear-gradient(90deg in oklch shorter hue, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)",
    gradRect,
    200,
    100,
  );
  assert.equal(oklchSampleMid?.hex, "#BA00C2", "eyedropper samples OKLCh gradient midpoint accurately");
  const radialSampleCenter = sampleCssGradientAtPoint(
    "radial-gradient(circle at 50% 50%, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)",
    gradRect,
    200,
    100,
  );
  assert.equal(radialSampleCenter?.hex, "#FF0000", "eyedropper samples radial gradient center accurately");
  const conicSampleTop = sampleCssGradientAtPoint(
    "conic-gradient(from 0deg at 50% 50%, rgb(255, 0, 0) 0%, rgb(0, 255, 0) 50%, rgb(0, 0, 255) 100%)",
    gradRect,
    200,
    60,
  );
  assert.equal(conicSampleTop?.hex, "#FF0000", "eyedropper samples conic gradient top angle accurately");
  assert.equal(
    sampleCssGradientAtPoint('url("https://example.com/photo.jpg")', gradRect, 200, 100),
    null,
    "unsampleable url() background-image returns null so caller stops instead of sampling page background",
  );

  // 6c. Finding #7: Diagonal linear gradient handles follow the exact unclamped CSS gradient line
  const diag45 = linearGradientEndpoints(45, 400, 100);
  const diagLen = Math.hypot(diag45.end.x - diag45.start.x, diag45.end.y - diag45.start.y);
  const expectedCssLen = Math.abs(400 * Math.sin(Math.PI / 4)) + Math.abs(100 * Math.cos(Math.PI / 4));
  assert.ok(
    Math.abs(diagLen - expectedCssLen) < 1e-6,
    `45° on 400x100 uses exact CSS gradient line length (${diagLen.toFixed(3)} vs ${expectedCssLen.toFixed(3)})`,
  );
  const stop35Pt = {
    x: diag45.start.x + (diag45.end.x - diag45.start.x) * 0.35,
    y: diag45.start.y + (diag45.end.y - diag45.start.y) * 0.35,
  };
  assert.equal(
    pointToLinearStopPosition(stop35Pt, diag45.start, diag45.end),
    35,
    "35% handle on 400x100 45° diagonal maps back to exact 35% (not drifted 44%)",
  );

  // 6d. Finding #4: Split row/column gap preserves orthogonal axis
  const splitGap = parseGap("12 32");
  assert.deepEqual(splitGap, { row: 12, column: 32 }, "parseGap parses split row/column gap");
  assert.equal(
    formatGap({ ...splitGap, column: splitGap.column + 4 }),
    "12 36",
    "column gap scrub (+4px) preserves 12px row gap",
  );

  // 6e. Findings #1, #3, #4, #6 structural verification
  const inspectorSrc = read("app/canvas-v1/components/inspector/DesignNodeInspector.tsx");
  const keyboardSrc = read("app/canvas-v1/hooks/useCanvasKeyboard.ts");
  const eyedropperSrc = read("lib/canvas/eyedropper.ts");
  assert.ok(
    /function updateBorderSide[\s\S]*?applyDerived\(/m.test(inspectorSrc),
    "DesignNodeInspector.updateBorderSide derives borderSides per node in multi-select",
  );
  assert.ok(
    layoutHandlesSrc.includes("activeDragGapIndex") &&
      layoutHandlesSrc.includes("key={`gap-${gapRect.index}`}") &&
      layoutHandlesSrc.includes("formatGap("),
    "LayoutHandlesOverlay retains active dragged gap handle below 4px and formats split gap axes",
  );
  assert.ok(
    keyboardSrc.includes("resolveStyleTargets") &&
      /if \(e\.key === "I" \|\| e\.key === "i"\)[\s\S]*?resolveStyleTargets\(\)/.test(keyboardSrc),
    "useCanvasKeyboard Shift+I uses resolveStyleTargets to support standalone frames and text",
  );
  assert.ok(
    eyedropperSrc.includes("sampleCssGradientAtPoint") && eyedropperSrc.includes("computed.backgroundImage"),
    "eyedropper fallback samples computed.backgroundImage before backgroundColor",
  );
  results.push("6. PR #111 review regressions (multi-select borders, mobile gradient clear, 0px & split-axis gap drag, gradient eyedropper, standalone Shift+I, diagonal CSS gradient line)");

  for (const line of results) console.log(`PASS  ${line}`);
  console.log(`pro-editor-handles proof: ${results.length}/${results.length} checks passed`);
}

main();
