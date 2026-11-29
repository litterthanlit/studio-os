/**
 * Proof gate — Unified Solid | Gradient Color Picker & Conic Gradients.
 *
 * Verifies:
 * 1. `gradientToCss` emits valid CSS for linear, radial (custom X/Y), conic (angle + X/Y),
 *    OKLCh interpolation, and unsorted stop ordering.
 * 2. `interpolateStopColorAt` computes exact RGB and alpha midpoints (and clamps boundaries).
 * 3. `flipGradientStops`, `rotateGradientAngle` (mod 360 wrap), `createDefaultGradientFromColor`,
 *    and curated `GRADIENT_PRESETS` behave cleanly.
 * 4. `designStyleToCSS` and `validateAndNormalizeDesignTree` accept conic gradients and
 *    sanitize/clamp radial & conic center coordinates and angles.
 * 5. `designNodeToHTML` and `designNodeToTSX` emit valid CSS for linear, radial, and conic gradients.
 * 6. `ColorPickerPopover`, `InspectorLayerRow`, and `GradientEditor` implement Solid/Gradient tabs,
 *    Linear/Radial/Conic, draggable stop ramp, and pass design-system hygiene (zero rounded-xl,
 *    rounded-lg, backdrop-blur, or hardcoded bg-white).
 *
 * Run: npm run proof:color-picker-gradients
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { DesignNode, GradientValue } from "../lib/canvas/design-node";
import {
  createDefaultGradientFromColor,
  flipGradientStops,
  formatGradientSummary,
  GRADIENT_PRESETS,
  gradientRampCss,
  gradientToCss,
  interpolateStopColorAt,
  rotateGradientAngle,
} from "../lib/canvas/gradient-utils";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function main() {
  const results: string[] = [];

  // ── 1. gradientToCss: linear, radial, conic, oklch, unsorted stops ────────
  const linearGrad: GradientValue = {
    type: "linear",
    angle: 135,
    stops: [
      { color: "#FFFFFF", position: 100 },
      { color: "#000000", position: 0 },
    ],
  };
  assert.equal(
    gradientToCss(linearGrad),
    "linear-gradient(135deg, #000000 0%, #FFFFFF 100%)",
    "linear gradient sorts unsorted stops by position"
  );

  const linearOklchGrad: GradientValue = {
    type: "linear",
    angle: 135,
    interpolation: "oklch",
    stops: [
      { color: "#312E81", position: 0 },
      { color: "#7C3AED", position: 100 },
    ],
  };
  assert.equal(
    gradientToCss(linearOklchGrad),
    "linear-gradient(135deg in oklch shorter hue, #312E81 0%, #7C3AED 100%)",
    "linear OKLCh gradient uses valid CSS Images 4 syntax without a comma between angle and interpolation"
  );

  const radialGrad: GradientValue = {
    type: "radial",
    position: { x: 25, y: 75 },
    interpolation: "oklch",
    stops: [
      { color: "#6366F1", position: 0 },
      { color: "#1E1B4B", position: 100 },
    ],
  };
  assert.equal(
    gradientToCss(radialGrad),
    "radial-gradient(circle at 25% 75% in oklch shorter hue, #6366F1 0%, #1E1B4B 100%)",
    "radial gradient includes custom center X/Y and valid CSS Images 4 OKLCh interpolation"
  );

  const conicGrad: GradientValue = {
    type: "conic",
    angle: 45,
    position: { x: 30, y: 60 },
    interpolation: "oklch",
    stops: [
      { color: "#4B57DB", position: 0 },
      { color: "#0EA5E9", position: 50 },
      { color: "#4B57DB", position: 100 },
    ],
  };
  assert.equal(
    gradientToCss(conicGrad),
    "conic-gradient(from 45deg at 30% 60% in oklch shorter hue, #4B57DB 0%, #0EA5E9 50%, #4B57DB 100%)",
    "conic gradient emits from angle, center X/Y, and OKLCh interpolation"
  );

  const conicSrgb: GradientValue = {
    type: "conic",
    stops: [
      { color: "#111111", position: 0 },
      { color: "#EEEEEE", position: 100 },
    ],
  };
  assert.equal(
    gradientToCss(conicSrgb),
    "conic-gradient(from 0deg at 50% 50%, #111111 0%, #EEEEEE 100%)",
    "conic gradient defaults to 0deg at 50% 50% in sRGB"
  );

  assert.equal(
    gradientRampCss(linearGrad.stops, "oklch"),
    "linear-gradient(90deg in oklch shorter hue, #000000 0%, #FFFFFF 100%)",
    "gradientRampCss emits valid CSS Images 4 left-to-right 90deg OKLCh ramp"
  );
  assert.equal(
    gradientRampCss(linearGrad.stops, "srgb"),
    "linear-gradient(90deg, #000000 0%, #FFFFFF 100%)",
    "gradientRampCss emits left-to-right 90deg sRGB ramp"
  );
  assert.equal(formatGradientSummary(conicGrad), "Conic 45°", "summary formats conic angle");
  assert.equal(formatGradientSummary(radialGrad), "Radial", "summary formats radial");
  assert.equal(formatGradientSummary(linearGrad), "Linear 135°", "summary formats linear angle");
  results.push("1. gradientToCss + gradientRampCss + formatGradientSummary (linear, radial, conic, OKLCh, unsorted stops)");

  // ── 2. interpolateStopColorAt: RGB + alpha midpoints ──────────────────────
  const bwStops = [
    { color: "#000000", position: 0 },
    { color: "#FFFFFF", position: 100 },
  ];
  assert.equal(
    interpolateStopColorAt(bwStops, 50),
    "#808080",
    "midpoint of #000000 (0%) -> #FFFFFF (100%) is #808080"
  );
  assert.equal(interpolateStopColorAt(bwStops, 0), "#000000", "lower bound returns first stop");
  assert.equal(interpolateStopColorAt(bwStops, 100), "#FFFFFF", "upper bound returns last stop");

  const alphaStops = [
    { color: "rgba(0, 0, 255, 0)", position: 0 },
    { color: "rgba(0, 0, 255, 1)", position: 100 },
  ];
  assert.equal(
    interpolateStopColorAt(alphaStops, 50),
    "rgba(0, 0, 255, 0.5)",
    "alpha midpoint interpolates cleanly to 0.5"
  );
  results.push("2. interpolateStopColorAt RGB and alpha midpoint interpolation");

  // ── 3. flipGradientStops, rotateGradientAngle, defaults, presets ──────────
  const flipped = flipGradientStops({
    type: "linear",
    angle: 90,
    stops: [
      { color: "#111111", position: 15 },
      { color: "#999999", position: 70 },
    ],
  });
  assert.deepEqual(
    flipped.stops,
    [
      { color: "#999999", position: 30 },
      { color: "#111111", position: 85 },
    ],
    "flipGradientStops reverses order and mirrors positions (100 - pos)"
  );

  const rotated = rotateGradientAngle({ type: "linear", angle: 315, stops: bwStops }, 90);
  assert.equal(rotated.angle, 45, "rotateGradientAngle wraps 315 + 90 -> 45");
  const rotatedConic = rotateGradientAngle({ type: "conic", angle: 270, stops: bwStops }, 90);
  assert.equal(rotatedConic.angle, 0, "rotateGradientAngle wraps conic 270 + 90 -> 0");

  const fromBase = createDefaultGradientFromColor("#4B57DB");
  assert.equal(fromBase.stops[0].color, "#4B57DB", "createDefaultGradientFromColor preserves base color as stop 0");
  assert.equal(fromBase.stops.length, 2, "createDefaultGradientFromColor produces 2 stops");
  const fromNamed = createDefaultGradientFromColor("white");
  assert.equal(fromNamed.stops[0].color, "white", "createDefaultGradientFromColor preserves named CSS color");

  assert.equal(GRADIENT_PRESETS.length, 6, "curated GRADIENT_PRESETS provides 6 presets");
  const presetTypes = new Set(GRADIENT_PRESETS.map((p) => p.gradient.type));
  assert.ok(
    presetTypes.has("linear") && presetTypes.has("radial") && presetTypes.has("conic"),
    "GRADIENT_PRESETS covers linear, radial, and conic types"
  );
  results.push("3. flipGradientStops, rotateGradientAngle wrap, defaults, and 6 curated presets");

  // ── 4. designStyleToCSS + validateAndNormalizeDesignTree for conic ────────
  const conicCss = designStyleToCSS({ gradient: conicGrad });
  assert.equal(
    conicCss.background,
    "conic-gradient(from 45deg at 30% 60% in oklch shorter hue, #4B57DB 0%, #0EA5E9 50%, #4B57DB 100%)",
    "designStyleToCSS emits conic-gradient"
  );

  const rawTree: DesignNode = {
    id: "root",
    type: "frame",
    name: "Page",
    style: { width: "fill" },
    children: [
      {
        id: "conic-card",
        type: "frame",
        name: "Conic Card",
        style: {
          width: 320,
          height: 200,
          gradient: {
            type: "conic",
            angle: 405,
            position: { x: 140, y: -20 },
            interpolation: "oklch",
            stops: [
              { color: "#4B57DB", position: 0 },
              { color: "#0EA5E9", position: 100 },
            ],
          },
        },
        children: [],
      },
      {
        id: "radial-card",
        type: "frame",
        name: "Radial Card",
        style: {
          width: 320,
          height: 200,
          gradient: radialGrad,
        },
        children: [],
      },
      {
        id: "linear-card",
        type: "frame",
        name: "Linear Card",
        style: {
          width: 320,
          height: 200,
          gradient: linearGrad,
        },
        children: [],
      },
    ],
  };

  const validatedResult = validateAndNormalizeDesignTree(rawTree);
  assert.equal(validatedResult.ok, true, "validator accepts tree with linear, radial, and conic gradients");
  const validated = validatedResult.tree;
  const validatedConic = validated.children?.[0]?.style.gradient;
  assert.ok(validatedConic, "validator preserves conic gradient");
  assert.equal(validatedConic.type, "conic", "validator keeps conic type");
  assert.equal(validatedConic.angle, 45, "validator wraps conic angle 405 -> 45");
  assert.deepEqual(
    validatedConic.position,
    { x: 100, y: 0 },
    "validator clamps conic center position to 0..100"
  );
  results.push("4. designStyleToCSS + validateAndNormalizeDesignTree preserve and clamp conic/radial gradients");

  // ── 5. designNodeToHTML + designNodeToTSX export linear, radial, conic ────
  const html = designNodeToHTML(validated);
  assert.ok(html.includes("linear-gradient(135deg"), "HTML export emits linear-gradient");
  assert.ok(html.includes("radial-gradient(circle at 25% 75% in oklch shorter hue,"), "HTML export emits valid CSS Images 4 radial-gradient");
  assert.ok(html.includes("conic-gradient(from 45deg at 100% 0% in oklch shorter hue,"), "HTML export emits valid CSS Images 4 conic-gradient");

  const tsx = designNodeToTSX(validated);
  assert.ok(tsx.includes("linear-gradient(135deg"), "TSX export emits linear-gradient");
  assert.ok(tsx.includes("radial-gradient(circle at 25% 75% in oklch shorter hue,"), "TSX export emits valid CSS Images 4 radial-gradient");
  assert.ok(tsx.includes("conic-gradient(from 45deg at 100% 0% in oklch shorter hue,"), "TSX export emits valid CSS Images 4 conic-gradient");

  for (const preset of GRADIENT_PRESETS) {
    const css = gradientToCss(preset.gradient);
    assert.ok(
      !/in oklch shorter hue,\s*(?:\d|circle|from)/.test(css),
      `preset "${preset.name}" must not place a comma between in oklch shorter hue and geometry: ${css}`
    );
  }
  results.push("5. designNodeToHTML and designNodeToTSX emit linear, radial, and conic gradients");

  // ── 6. Component markup & design-system hygiene checks ────────────────────
  const pickerSrc = read("app/canvas-v1/components/ColorPickerPopover.tsx");
  const layerRowSrc = read("app/canvas-v1/components/inspector/InspectorLayerRow.tsx");
  const gradEditorSrc = read("app/canvas-v1/components/inspector/GradientEditor.tsx");

  assert.ok(pickerSrc.includes('role="tablist"') && pickerSrc.includes('role="tab"'), "ColorPickerPopover renders Solid/Gradient tablist");
  assert.ok(pickerSrc.includes("Solid") && pickerSrc.includes("Gradient"), "ColorPickerPopover includes Solid and Gradient tabs");
  assert.ok(
    pickerSrc.includes('"linear"') && pickerSrc.includes('"radial"') && pickerSrc.includes('"conic"'),
    "ColorPickerPopover supports Linear, Radial, and Conic"
  );
  assert.ok(pickerSrc.includes("data-gradient-ramp") && pickerSrc.includes("draggingStopRef"), "ColorPickerPopover implements interactive draggable gradient stop ramp");
  assert.ok(pickerSrc.includes("STUDIO_INSPECTOR_ROOT_PROPS"), "ColorPickerPopover preserves inspector keyboard scope marker");
  assert.ok(layerRowSrc.includes("gradientSupport") && layerRowSrc.includes("data-field-leading"), "InspectorLayerRow wires gradientSupport with clickable leading swatch");
  assert.ok(gradEditorSrc.includes('"conic"') && gradEditorSrc.includes("Pick color for stop"), "GradientEditor supports conic and preserves stop swatch labels");

  for (const [label, src] of [
    ["ColorPickerPopover.tsx", pickerSrc],
    ["InspectorLayerRow.tsx", layerRowSrc],
    ["GradientEditor.tsx", gradEditorSrc],
  ] as const) {
    assert.ok(!/\brounded-(?:lg|xl)\b/.test(src), `${label} has zero rounded-lg / rounded-xl`);
    assert.ok(!/backdrop-blur/.test(src), `${label} has zero backdrop-blur`);
    assert.ok(!/\bbg-white(?:\b|\/)/.test(src), `${label} has zero hardcoded bg-white`);
  }
  results.push("6. ColorPickerPopover, InspectorLayerRow, and GradientEditor markup & design-system hygiene checks");

  for (const line of results) console.log(`PASS  ${line}`);
  console.log(`color-picker-gradients proof: ${results.length}/${results.length} checks passed`);
}

main();
