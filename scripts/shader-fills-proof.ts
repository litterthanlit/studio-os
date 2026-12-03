/**
 * Proof gate — Native WebGL Shader Fills (Wave 3A).
 *
 * Verifies:
 * 1. Pure Shader Engine, GLSL ES 1.00 Presets & Security Sanitization (`lib/canvas/shader-utils.ts`):
 *    - Built-in presets (`mesh`, `aurora`, `warp`, `grain`, `dots`, `custom`) emit valid GLSL ES 1.00
 *      without WebGL2-only `out vec4`, `texelFetch`, or non-constant `u_colors[i]` indexing.
 *    - `parseColorToRgb01` parses hex, rgb/rgba, hsl, and oklch into normalized `[0..1, 0..1, 0..1]`.
 *    - `sanitizeShaderFillValue` clamps numeric ranges, drops unsafe CSS color injections and invalid
 *      `colorTokens`, neutralizes `</script>` in custom GLSL, and respects `isOverride` null tombstones.
 *    - `cloneDesignNodeWithIdMap` deep-clones desktop and mobile `shader` values cleanly.
 * 2. Live Design Variables Integration (`colorTokens`):
 *    - `treeUsesTokenBindings` detects shader-only token bindings on desktop and mobile overrides.
 *    - `resolveShaderColors` and `resolveShaderCssVarColors` resolve dynamically across Light/Dark modes.
 *    - `designStyleToCSS` emits CSS fallback gradient and skips `tokenBindings.background` while shader is active.
 * 3. Mobile Overrides, Component Master/Instance Inheritance, MCP `patch_node` & Copy/Paste Style:
 *    - Mobile `OVERRIDE_CLEARED_VALUE.shader` (`null`) survives JSON roundtrip, tree validation, and
 *      `resolveEffectiveStyle(..., "mobile")`.
 *    - Component Master shader inheritance and non-mutating instance overrides (`shader` and `null`).
 *    - MCP `applyCanvasAgentOperations` `patch_node` desktop/mobile set, mobile `null` tombstone vs drop,
 *      and `unsetStyleKeys: ["shader"]`.
 *    - `extractCopyableDesignStyle` deep-clone and complementary solid/gradient/shader clearing.
 * 4. HTML Export Parity & Zero-Diff (`lib/canvas/design-node-to-html.ts`):
 *    - Plain tree emits zero `data-studio-shader` and zero `<script>` tags.
 *    - Responsive/token-bound/custom shader tree emits `<canvas data-studio-shader="...">`, lifts children
 *      with `z-index: 1`, includes `position: relative` + `overflow: hidden`, emits ONLY used shader sources
 *      in ONE self-contained `<script>` with zero raw `</script>` breakout that parses via `new Function(...)`,
 *      and emits `:root` variable definitions when a shader binds a color token.
 * 5. React + Tailwind TSX Export Parity & Strict `tsc` Compilation (`lib/canvas/design-node-to-tsx.ts`):
 *    - Plain tree emits zero `StudioShaderCanvas`, `useEffect`, or `"use client"`.
 *    - Responsive shader tree emits `"use client"`, `useEffect`/`useRef`, `<StudioShaderCanvas ... />`,
 *      `STUDIO_SHADER_SOURCES` with ONLY used presets, `relative`/`overflow-hidden`, `relative z-[1]` children,
 *      responsive visibility classes, and compiles cleanly with strict `tsc --noEmit --strict --jsx react-jsx --noUnusedLocals --noUnusedParameters`.
 * 6. Mounted `DesignNodeInspector` & `ColorPickerPopover` Contract:
 *    - Real inspector mounted via `fake-inspector-dom.ts` + `canvasReducer`: 3-option frame Fill type vs
 *      2-option Text fill, history pushed before shader switch, `ShaderEditor` presets + sliders + Custom GLSL
 *      textarea, `ColorPickerPopover` 3 tabs (`Solid`, `Gradient`, `Shader`) + `SHADER_GALLERY_PRESETS`,
 *      solid switch clearing, and `Remove Fill` payload contract on shader vs solid frames.
 * 7. Design-System Hygiene Gate:
 *    - Zero `rounded-lg`, `rounded-xl`, `backdrop-blur`, or hardcoded `bg-white` in `ShaderFillLayer.tsx`,
 *      `ShaderEditor.tsx`, `ColorPickerPopover.tsx`, and `InspectorLayerRow.tsx`.
 *
 * Run: npm run proof:shader-fills
 */
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  FakeElement,
  all,
  byAttr,
  document as fakeDocument,
  first,
  noopEvent,
  reactProps,
} from "./lib/fake-inspector-dom";

import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import {
  OVERRIDE_CLEARED_VALUE,
  resolveEffectiveStyle,
} from "../lib/canvas/breakpoint-override";
import { resolveInstance } from "../lib/canvas/component-resolver";
import {
  cloneDesignNodeWithIdMap,
  findDesignNodeById,
  type ComponentMaster,
  type DesignNode,
  type DesignNodeStyle,
} from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { childWrapperStyle } from "../lib/canvas/node-content-style";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import {
  createDefaultVariableStore,
  treeUsesTokenBindings,
  type DesignVariableStore,
} from "../lib/canvas/design-variables";
import { MOBILE_MEDIA_MAX_WIDTH } from "../lib/canvas/compose";
import {
  DEFAULT_CUSTOM_GLSL,
  SHADER_GALLERY_PRESETS,
  SHADER_PRESET_IDS,
  getShaderFragmentSource,
  parseColorToRgb01,
  resolveShaderColors,
  resolveShaderCssVarColors,
  sanitizeShaderFillValue,
  shaderToFallbackCss,
  type ShaderFillValue,
} from "../lib/canvas/shader-utils";
import {
  createEmptyCanvas,
  type ArtboardItem,
} from "../lib/canvas/unified-canvas-state";
import { extractCopyableDesignStyle } from "../app/canvas-v1/hooks/useCanvasKeyboard";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function assertRgbClose(
  actual: [number, number, number],
  expected: [number, number, number],
  label: string,
  epsilon = 0.015,
) {
  for (let i = 0; i < 3; i += 1) {
    assert.ok(
      Math.abs(actual[i]! - expected[i]!) <= epsilon,
      `${label}: channel ${i} expected ~${expected[i]!.toFixed(3)}, got ${actual[i]!.toFixed(3)}`,
    );
  }
}

function makeShader(overrides: Partial<ShaderFillValue> = {}): ShaderFillValue {
  return {
    preset: "mesh",
    colors: ["#121324", "#4B57DB", "#38BDF8", "#818CF8"],
    speed: 0.55,
    scale: 1.0,
    distortion: 0.75,
    grain: 0.07,
    angle: 25,
    seed: 12,
    ...overrides,
  };
}

async function main() {
  const results: string[] = [];

  // ── 1. Pure Shader Engine, GLSL ES 1.00 Presets & Security Sanitization ──
  for (const preset of SHADER_PRESET_IDS) {
    const src = getShaderFragmentSource(
      makeShader({
        preset,
        ...(preset === "custom" ? { fragmentSource: DEFAULT_CUSTOM_GLSL } : {}),
      }),
    );
    assert.ok(
      src.includes("precision highp float"),
      `preset "${preset}" includes precision highp float`,
    );
    assert.ok(/\bvoid\s+main\s*\(/.test(src), `preset "${preset}" defines void main()`);
    assert.ok(src.includes("gl_FragColor"), `preset "${preset}" writes gl_FragColor`);
    assert.ok(!/\bout\s+vec4\b/.test(src), `preset "${preset}" has zero WebGL2 out vec4`);
    assert.ok(!/\btexelFetch\b/.test(src), `preset "${preset}" has zero WebGL2 texelFetch`);
    assert.ok(
      !/\bu_colors\s*\[\s*(?!\d+\s*\])[^\]]+\]/.test(src),
      `preset "${preset}" has zero non-constant u_colors[i] indexing`,
    );
    const mainBody = src.slice(src.indexOf("void main"));
    assert.ok(
      !/\bu_colors\s*\[\s*(?!(?:0|1|2|3)\s*\])[^\]]+\]/.test(mainBody),
      `preset "${preset}" only indexes u_colors with constant 0..3 inside main()`,
    );
  }

  // Color parser accuracy across hex, rgb/rgba, hsl, and oklch
  assertRgbClose(
    parseColorToRgb01("#4B57DB"),
    [75 / 255, 87 / 255, 219 / 255],
    "parseColorToRgb01(#4B57DB)",
    0.002,
  );
  assertRgbClose(parseColorToRgb01("#fff"), [1, 1, 1], "parseColorToRgb01(#fff)", 0.002);
  assertRgbClose(
    parseColorToRgb01("rgb(255, 128, 0)"),
    [1, 128 / 255, 0],
    "parseColorToRgb01(rgb)",
    0.002,
  );
  assertRgbClose(
    parseColorToRgb01("rgba(16, 185, 129, 0.5)"),
    [16 / 255, 185 / 255, 129 / 255],
    "parseColorToRgb01(rgba)",
    0.002,
  );
  assertRgbClose(
    parseColorToRgb01("hsl(120, 100%, 50%)"),
    [0, 1, 0],
    "parseColorToRgb01(hsl pure green)",
    0.005,
  );
  // Pure white & pure red in OKLCh
  assertRgbClose(
    parseColorToRgb01("oklch(1 0 0)"),
    [1, 1, 1],
    "parseColorToRgb01(oklch white)",
    0.005,
  );
  const oklchBlue = parseColorToRgb01("oklch(0.62 0.21 264)");
  assert.ok(
    oklchBlue.every((c) => c >= 0 && c <= 1) && oklchBlue[2] > oklchBlue[0] && oklchBlue[2] > oklchBlue[1],
    `parseColorToRgb01(oklch blue) returns valid blue-dominant RGB in [0..1]: [${oklchBlue.join(", ")}]`,
  );

  // sanitizeShaderFillValue clamping, injection rejection, </script> stripping, token pruning & null tombstone
  const clampedHigh = sanitizeShaderFillValue({
    preset: "warp",
    colors: ["#111111", "red; background: url(x)", "#4B57DB", "url(javascript:alert(1))"],
    colorTokens: {
      0: "color-background",
      1: "evil;alert(1)",
      2: "color-accent", // out-of-range after unsafe colors dropped (only 2 valid colors remain)
    },
    speed: 99,
    scale: 42,
    distortion: 12,
    grain: 5,
    angle: 999,
    seed: 5000,
  });
  assert.ok(clampedHigh && typeof clampedHigh === "object", "sanitizeShaderFillValue returns cleaned object");
  assert.deepEqual(
    clampedHigh.colors,
    ["#111111", "#4B57DB"],
    "sanitizeShaderFillValue drops unsafe color injection strings while keeping safe colors",
  );
  assert.deepEqual(
    clampedHigh.colorTokens,
    { 0: "color-background" },
    "sanitizeShaderFillValue drops invalid token IDs and out-of-range slots",
  );
  assert.equal(clampedHigh.speed, 3, "speed clamps upper bound to 3");
  assert.equal(clampedHigh.scale, 5, "scale clamps upper bound to 5");
  assert.equal(clampedHigh.distortion, 2.5, "distortion clamps upper bound to 2.5");
  assert.equal(clampedHigh.grain, 1, "grain clamps upper bound to 1");
  assert.equal(clampedHigh.angle, 360, "angle clamps upper bound to 360");
  assert.equal(clampedHigh.seed, 1000, "seed clamps upper bound to 1000");

  const clampedLow = sanitizeShaderFillValue({
    preset: "custom",
    colors: ["#000000", "#FFFFFF"],
    speed: -5,
    scale: 0.01,
    distortion: -3,
    grain: -1,
    angle: -999,
    seed: -50,
    fragmentSource: "precision highp float; void main() { /* </script><script>alert(1)</script> */ gl_FragColor = vec4(1.0); }",
  });
  assert.ok(clampedLow && typeof clampedLow === "object", "sanitizeShaderFillValue returns cleaned custom shader");
  assert.equal(clampedLow.speed, 0, "speed clamps lower bound to 0");
  assert.equal(clampedLow.scale, 0.2, "scale clamps lower bound to 0.2");
  assert.equal(clampedLow.distortion, 0, "distortion clamps lower bound to 0");
  assert.equal(clampedLow.grain, 0, "grain clamps lower bound to 0");
  assert.equal(clampedLow.angle, -360, "angle clamps lower bound to -360");
  assert.equal(clampedLow.seed, 0, "seed clamps lower bound to 0");
  assert.ok(
    clampedLow.fragmentSource && !/<\/script/i.test(clampedLow.fragmentSource),
    "sanitizeShaderFillValue strips/rejects </script> payload in fragmentSource",
  );

  assert.equal(
    sanitizeShaderFillValue({
      preset: "mesh",
      colors: ["red; background: url(x)", "expression(alert(1))"],
      speed: 1,
      scale: 1,
      distortion: 1,
    }),
    undefined,
    "sanitizeShaderFillValue rejects shader when all colors are unsafe",
  );
  assert.equal(
    sanitizeShaderFillValue(null, { isOverride: true }),
    null,
    "sanitizeShaderFillValue returns null tombstone when raw === null and isOverride === true",
  );
  assert.equal(
    sanitizeShaderFillValue(null, { isOverride: false }),
    undefined,
    "sanitizeShaderFillValue returns undefined when raw === null and isOverride === false",
  );

  // cloneDesignNodeWithIdMap deep-clone verification (desktop + mobile override)
  const originalShaderNode: DesignNode = {
    id: "orig-shader",
    type: "frame",
    name: "Shader Frame",
    style: {
      width: 400,
      height: 240,
      shader: makeShader({
        preset: "mesh",
        colors: ["#121324", "#4B57DB"],
        colorTokens: { 1: "color-accent" },
      }),
    },
    responsiveOverrides: {
      mobile: {
        shader: makeShader({
          preset: "aurora",
          colors: ["#070B14", "#2DD4BF"],
          colorTokens: { 0: "color-background" },
        }),
      },
    },
    children: [],
  };
  const { tree: clonedShaderNode } = cloneDesignNodeWithIdMap(
    originalShaderNode,
    (id) => `${id}-copy`,
  );
  assert.notEqual(clonedShaderNode.style.shader, originalShaderNode.style.shader, "desktop shader object is cloned");
  assert.notEqual(
    clonedShaderNode.responsiveOverrides?.mobile?.shader,
    originalShaderNode.responsiveOverrides?.mobile?.shader,
    "mobile override shader object is cloned",
  );
  clonedShaderNode.style.shader!.colors.push("#FF0000");
  clonedShaderNode.style.shader!.colorTokens![1] = "color-text";
  clonedShaderNode.style.shader!.speed = 2.9;
  clonedShaderNode.responsiveOverrides!.mobile!.shader!.colors[0] = "#ABCDEF";
  clonedShaderNode.responsiveOverrides!.mobile!.shader!.colorTokens![0] = "color-surface";

  assert.deepEqual(
    originalShaderNode.style.shader?.colors,
    ["#121324", "#4B57DB"],
    "mutating cloned desktop shader colors leaves original untouched",
  );
  assert.equal(
    originalShaderNode.style.shader?.colorTokens?.[1],
    "color-accent",
    "mutating cloned desktop shader colorTokens leaves original untouched",
  );
  assert.equal(originalShaderNode.style.shader?.speed, 0.55, "mutating cloned desktop shader speed leaves original untouched");
  assert.equal(
    originalShaderNode.responsiveOverrides?.mobile?.shader?.colors[0],
    "#070B14",
    "mutating cloned mobile shader colors leaves original untouched",
  );
  assert.equal(
    originalShaderNode.responsiveOverrides?.mobile?.shader?.colorTokens?.[0],
    "color-background",
    "mutating cloned mobile shader colorTokens leaves original untouched",
  );

  results.push(
    "1. Pure shader engine, GLSL ES 1.00 presets, color parser, security sanitization & deep-clone",
  );

  // ── 2. Live Design Variables Integration (`colorTokens`) ──────────────────
  const lightStore = createDefaultVariableStore();
  const darkStore: DesignVariableStore = { ...lightStore, activeModeId: "dark" };

  const desktopShaderOnlyTokenNode: DesignNode = {
    id: "tok-desk",
    type: "frame",
    name: "Desktop Token Shader",
    style: {
      width: 320,
      height: 200,
      shader: makeShader({
        colors: ["#121324", "#4B57DB", "#38BDF8"],
        colorTokens: { 1: "color-background" },
      }),
    },
    children: [],
  };
  assert.equal(
    treeUsesTokenBindings(desktopShaderOnlyTokenNode),
    true,
    "treeUsesTokenBindings returns true when ONLY style.shader.colorTokens[1] is bound",
  );

  const mobileShaderOnlyTokenNode: DesignNode = {
    id: "tok-mob",
    type: "frame",
    name: "Mobile Token Shader",
    style: { width: 320, height: 200 },
    responsiveOverrides: {
      mobile: {
        shader: makeShader({
          preset: "grain",
          colors: ["#16161C", "#4B57DB"],
          colorTokens: { 0: "color-accent" },
        }),
      },
    },
    children: [],
  };
  assert.equal(
    treeUsesTokenBindings(mobileShaderOnlyTokenNode),
    true,
    "treeUsesTokenBindings returns true when ONLY responsiveOverrides.mobile.shader.colorTokens is bound",
  );

  const unboundShaderNode: DesignNode = {
    id: "tok-none",
    type: "frame",
    name: "Unbound Shader",
    style: { shader: makeShader() },
    children: [],
  };
  assert.equal(
    treeUsesTokenBindings(unboundShaderNode),
    false,
    "treeUsesTokenBindings returns false for shader without colorTokens",
  );

  const tokenBoundShader = makeShader({
    colors: ["#0E0F18", "#999999", "#38BDF8"],
    colorTokens: { 0: "color-background", 1: "color-text" },
  });
  assert.deepEqual(
    resolveShaderColors(tokenBoundShader, lightStore),
    ["#FAFAF8", "#111111", "#38BDF8"],
    "resolveShaderColors resolves Light mode token colors and preserves unbound slots",
  );
  assert.deepEqual(
    resolveShaderColors(tokenBoundShader, darkStore),
    ["#111114", "#F4F4F6", "#38BDF8"],
    "resolveShaderColors switches dynamically to Dark mode token colors",
  );

  assert.deepEqual(
    resolveShaderCssVarColors(tokenBoundShader, lightStore),
    [
      { fallback: "#FAFAF8", cssVar: "--color-background" },
      { fallback: "#111111", cssVar: "--color-text" },
      { fallback: "#38BDF8" },
    ],
    "resolveShaderCssVarColors returns { fallback, cssVar } for bound slots and { fallback } for literal slots",
  );

  const shaderWithBgTokenStyle: DesignNodeStyle = {
    background: "#FFFFFF",
    shader: tokenBoundShader,
    tokenBindings: {
      background: "color-accent",
    },
  };
  const shaderCss = designStyleToCSS(shaderWithBgTokenStyle, { variableStore: lightStore });
  assert.equal(
    shaderCss.background,
    shaderToFallbackCss(tokenBoundShader, lightStore),
    "designStyleToCSS emits shader CSS gradient fallback on background",
  );
  assert.equal(
    shaderCss.backgroundColor,
    "#FFFFFF",
    "designStyleToCSS skips tokenBindings.background override while style.shader is active",
  );

  results.push(
    "2. Live Design Variables integration (treeUsesTokenBindings, Light/Dark colorTokens, CSS var slots, designStyleToCSS precedence)",
  );

  // ── 3. Mobile Overrides, Component Master/Instance, MCP patch_node & Copy/Paste ──
  assert.equal(
    OVERRIDE_CLEARED_VALUE.shader,
    null,
    "OVERRIDE_CLEARED_VALUE.shader is null tombstone",
  );

  const mobileClearedTree: DesignNode = {
    id: "mc-root",
    type: "frame",
    name: "Page",
    style: { width: "fill" },
    children: [
      {
        id: "mc-card",
        type: "frame",
        name: "Desktop Shader Card",
        style: {
          width: 400,
          height: 240,
          background: "#121324",
          shader: makeShader({ preset: "aurora" }),
        },
        responsiveOverrides: {
          mobile: {
            shader: OVERRIDE_CLEARED_VALUE.shader,
          },
        },
        children: [],
      },
    ],
  };
  const roundTripped = JSON.parse(JSON.stringify(mobileClearedTree)) as DesignNode;
  const validatedMc = validateAndNormalizeDesignTree(roundTripped);
  assert.equal(validatedMc.ok, true, "validateAndNormalizeDesignTree accepts mobile null shader tombstone");
  const validatedMcCard = validatedMc.tree.children![0]!;
  assert.equal(
    validatedMcCard.responsiveOverrides?.mobile?.shader,
    null,
    "mobile null shader tombstone survives JSON roundtrip + validateAndNormalizeDesignTree",
  );
  assert.equal(
    resolveEffectiveStyle(validatedMcCard, "desktop").shader?.preset,
    "aurora",
    "resolveEffectiveStyle(desktop) keeps desktop aurora shader",
  );
  assert.equal(
    resolveEffectiveStyle(validatedMcCard, "mobile").shader,
    null,
    "resolveEffectiveStyle(mobile) resolves cleared shader to null",
  );

  // Component Master / Instance inheritance & non-mutating overrides
  const masterShader = makeShader({ preset: "mesh", colors: ["#121324", "#4B57DB"] });
  const shaderMaster: ComponentMaster = {
    id: "master-shader",
    name: "Shader Card Master",
    category: "card",
    source: "user",
    version: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    tree: {
      id: "ms-root",
      type: "frame",
      name: "Card Root",
      style: { width: 360, height: 220, shader: masterShader },
      children: [
        {
          id: "ms-inner",
          type: "frame",
          name: "Inner",
          style: { width: "fill", height: 120, shader: makeShader({ preset: "grain" }) },
          children: [],
        },
      ],
    },
  };
  const masterSnapshot = JSON.stringify(shaderMaster);

  const plainInstance: DesignNode = {
    id: "inst-inherit",
    type: "frame",
    name: "Inherited Instance",
    style: {},
    componentRef: { masterId: "master-shader", masterVersion: 1, overrides: {} },
  };
  const resolvedInherit = resolveInstance(plainInstance, shaderMaster);
  assert.equal(
    resolvedInherit.style.shader?.preset,
    "mesh",
    "resolveInstance inherits master root shader",
  );
  assert.equal(
    resolvedInherit.children?.[0]?.style.shader?.preset,
    "grain",
    "resolveInstance inherits master child shader",
  );

  const overriddenInstance: DesignNode = {
    id: "inst-override",
    type: "frame",
    name: "Overridden Instance",
    style: {},
    componentRef: {
      masterId: "master-shader",
      masterVersion: 1,
      overrides: {
        "ms-root": { style: { shader: makeShader({ preset: "dots" }) } },
        "ms-inner": { style: { shader: null } },
      },
    },
  };
  const resolvedOverride = resolveInstance(overriddenInstance, shaderMaster);
  assert.equal(
    resolvedOverride.style.shader?.preset,
    "dots",
    "instance override replaces master shader with dots preset",
  );
  assert.equal(
    resolvedOverride.children?.[0]?.style.shader,
    null,
    "instance override with shader: null clears inherited master shader",
  );
  assert.equal(
    JSON.stringify(shaderMaster),
    masterSnapshot,
    "resolving shader overrides never mutates the ComponentMaster",
  );

  // MCP applyCanvasAgentOperations patch_node
  const agentCanvas = {
    ...createEmptyCanvas(),
    items: [
      {
        id: "ab-shader",
        kind: "artboard" as const,
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        zIndex: 1,
        locked: false,
        siteId: "site-shader",
        breakpoint: "desktop" as const,
        name: "Desktop",
        pageTree: {
          id: "ab-root",
          type: "frame" as const,
          name: "Root",
          style: { width: "fill" as const },
          children: [
            {
              id: "hero-box",
              type: "frame" as const,
              name: "Hero",
              style: { width: "fill" as const, height: 400, background: "#0F111A" },
              children: [],
            },
            {
              id: "plain-box",
              type: "frame" as const,
              name: "Plain",
              style: { width: "fill" as const, height: 200, background: "#FFFFFF" },
              children: [],
            },
          ],
        },
      },
    ],
  };

  // (a) Set desktop shader + mobile shader via patch_node
  const step1 = applyCanvasAgentOperations(agentCanvas, [
    {
      type: "patch_node",
      itemId: "ab-shader",
      nodeId: "hero-box",
      style: { shader: makeShader({ preset: "mesh", speed: 1.2 }) },
    },
    {
      type: "patch_node",
      itemId: "ab-shader",
      nodeId: "hero-box",
      breakpoint: "mobile",
      style: { shader: makeShader({ preset: "warp", speed: 0.4 }) },
    },
  ]);
  assert.equal(step1.errors.length, 0, "patch_node desktop + mobile shader succeeds with 0 errors");
  const heroAfterStep1 = findDesignNodeById(
    (step1.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "hero-box",
  )!;
  assert.equal(heroAfterStep1.style.shader?.preset, "mesh", "patch_node sets desktop shader");
  assert.equal(
    heroAfterStep1.responsiveOverrides?.mobile?.shader?.preset,
    "warp",
    "patch_node sets mobile shader override",
  );

  // (b) Store mobile null tombstone over desktop shader, and drop mobile null over no desktop shader
  const step2 = applyCanvasAgentOperations(step1.state, [
    {
      type: "patch_node",
      itemId: "ab-shader",
      nodeId: "hero-box",
      breakpoint: "mobile",
      style: { shader: null },
    },
    {
      type: "patch_node",
      itemId: "ab-shader",
      nodeId: "plain-box",
      breakpoint: "mobile",
      style: { shader: null },
    },
  ]);
  assert.equal(step2.errors.length, 0, "patch_node mobile null shader ops succeed with 0 errors");
  const heroAfterStep2 = findDesignNodeById(
    (step2.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "hero-box",
  )!;
  const plainAfterStep2 = findDesignNodeById(
    (step2.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "plain-box",
  )!;
  assert.equal(
    heroAfterStep2.responsiveOverrides?.mobile?.shader,
    null,
    "patch_node stores mobile null tombstone when desktop shader exists",
  );
  assert.equal(
    plainAfterStep2.responsiveOverrides?.mobile &&
      "shader" in plainAfterStep2.responsiveOverrides.mobile,
    undefined,
    "patch_node drops mobile null shader when desktop has no shader",
  );

  // (c) Clear desktop shader via unsetStyleKeys: ["shader"]
  const step3 = applyCanvasAgentOperations(step2.state, [
    {
      type: "patch_node",
      itemId: "ab-shader",
      nodeId: "hero-box",
      unsetStyleKeys: ["shader"],
    },
  ]);
  assert.equal(step3.errors.length, 0, "patch_node unsetStyleKeys: ['shader'] succeeds with 0 errors");
  const heroAfterStep3 = findDesignNodeById(
    (step3.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "hero-box",
  )!;
  assert.equal(heroAfterStep3.style.shader, undefined, "unsetStyleKeys: ['shader'] clears desktop shader");

  // Copy/Paste style (extractCopyableDesignStyle)
  const sourceShaderStyle: DesignNodeStyle = {
    shader: makeShader({
      preset: "aurora",
      colors: ["#070B14", "#4B57DB"],
      colorTokens: { 1: "color-accent" },
    }),
  };
  const copiedShaderStyle = extractCopyableDesignStyle(sourceShaderStyle);
  assert.ok(copiedShaderStyle, "extractCopyableDesignStyle returns non-null object for shader style");
  assert.ok(copiedShaderStyle.shader, "extractCopyableDesignStyle copies shader");
  assert.ok(
    "gradient" in copiedShaderStyle && copiedShaderStyle.gradient === undefined,
    "copying shader sets complementary gradient: undefined",
  );
  copiedShaderStyle.shader.colors.push("#FF00FF");
  copiedShaderStyle.shader.colorTokens![1] = "color-text";
  assert.deepEqual(
    sourceShaderStyle.shader?.colors,
    ["#070B14", "#4B57DB"],
    "extractCopyableDesignStyle deep-clones shader colors",
  );
  assert.equal(
    sourceShaderStyle.shader?.colorTokens?.[1],
    "color-accent",
    "extractCopyableDesignStyle deep-clones shader colorTokens",
  );

  const copiedSolidStyle = extractCopyableDesignStyle({ background: "#18181B" });
  assert.ok(copiedSolidStyle, "extractCopyableDesignStyle returns non-null object for solid style");
  assert.ok(
    "gradient" in copiedSolidStyle && copiedSolidStyle.gradient === undefined,
    "copying solid background clears gradient",
  );
  assert.ok(
    "shader" in copiedSolidStyle && copiedSolidStyle.shader === undefined,
    "copying solid background clears shader",
  );

  const copiedGradientStyle = extractCopyableDesignStyle({
    gradient: {
      type: "linear",
      angle: 135,
      stops: [
        { color: "#111111", position: 0 },
        { color: "#4B57DB", position: 100 },
      ],
    },
  });
  assert.ok(copiedGradientStyle, "extractCopyableDesignStyle returns non-null object for gradient style");
  assert.ok(copiedGradientStyle.gradient, "copying gradient preserves gradient");
  assert.ok(
    "shader" in copiedGradientStyle && copiedGradientStyle.shader === undefined,
    "copying gradient clears shader",
  );

  results.push(
    "3. Mobile overrides, Component Master/Instance inheritance, MCP patch_node & Copy/Paste Style",
  );

  // ── 4. HTML Export Parity & Zero-Diff ────────────────────────────────────
  const plainTree: DesignNode = {
    id: "plain-page",
    type: "frame",
    name: "PlainPage",
    style: { width: "fill", background: "#FAFAF8" },
    children: [
      {
        id: "plain-title",
        type: "text",
        name: "PlainTitle",
        content: { text: "No Shaders Here" },
        style: { fontSize: 28, foreground: "#111111" },
      },
    ],
  };
  const plainHtml = designNodeToHTML(plainTree, { variableStore: lightStore });
  assert.ok(!plainHtml.includes("data-studio-shader"), "plain HTML has zero data-studio-shader");
  assert.ok(!plainHtml.includes("<script"), "plain HTML has zero <script> tags");

  const hostileCustomGlsl = `precision highp float;
varying vec2 v_uv;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec3 u_colors[4];
uniform float u_colorCount;
// payload test: </script><script>alert(1)</script>
void main() {
  vec3 c = mix(u_colors[0], u_colors[1], clamp(v_uv.x + 0.1 * sin(u_time), 0.0, 1.0));
  gl_FragColor = vec4(c, 1.0);
}`;

  const shaderExportTree: DesignNode = {
    id: "shader-page",
    type: "frame",
    name: "ShaderShowcase",
    style: { display: "flex", flexDirection: "column", width: "fill" },
    children: [
      {
        id: "frame-mesh",
        type: "frame",
        name: "MeshHero",
        style: {
          width: "fill",
          height: 360,
          shader: makeShader({
            preset: "mesh",
            colors: ["#121324", "#4B57DB", "#38BDF8"],
            colorTokens: { 1: "color-accent" },
          }),
        },
        children: [
          {
            id: "hero-heading",
            type: "text",
            name: "HeroHeading",
            content: { text: "Native WebGL Shaders" },
            style: { fontSize: 40, foreground: "#FFFFFF" },
          },
        ],
      },
      {
        id: "frame-aurora-desk",
        type: "frame",
        name: "DesktopOnlyAurora",
        style: {
          width: "fill",
          height: 240,
          shader: makeShader({ preset: "aurora", colors: ["#070B14", "#2DD4BF"] }),
        },
        responsiveOverrides: {
          mobile: { shader: null },
        },
        children: [],
      },
      {
        id: "frame-custom-mob",
        type: "frame",
        name: "MobileOnlyCustom",
        style: { width: "fill", height: 200, background: "#111114" },
        responsiveOverrides: {
          mobile: {
            shader: makeShader({
              preset: "custom",
              colors: ["#0F111A", "#38BDF8"],
              fragmentSource: hostileCustomGlsl,
            }),
          },
        },
        children: [],
      },
    ],
  };

  const shaderHtmlDoc = designNodeToHTML(shaderExportTree, {
    outputMode: "document",
    variableStore: lightStore,
  });
  assert.ok(
    shaderHtmlDoc.includes('<canvas data-studio-shader="mesh"'),
    'HTML export emits <canvas data-studio-shader="mesh">',
  );
  assert.ok(
    shaderHtmlDoc.includes('<canvas data-studio-shader="aurora"'),
    'HTML export emits <canvas data-studio-shader="aurora">',
  );
  assert.ok(
    shaderHtmlDoc.includes('<canvas data-studio-shader="custom"'),
    'HTML export emits <canvas data-studio-shader="custom">',
  );
  assert.ok(
    shaderHtmlDoc.includes("position: relative") && shaderHtmlDoc.includes("overflow: hidden"),
    "HTML export includes position: relative and overflow: hidden on shader frames",
  );
  assert.ok(
    shaderHtmlDoc.includes("z-index: 1"),
    "HTML export lifts child wrapper to z-index: 1 above shader canvas",
  );
  assert.ok(
    shaderHtmlDoc.includes(":root {") && shaderHtmlDoc.includes("--color-accent: #4B57DB;"),
    "HTML document export emits :root variable definitions when a shader binds a color token",
  );

  const scriptOpenMatches = shaderHtmlDoc.match(/<script\b/g) ?? [];
  const scriptCloseMatches = shaderHtmlDoc.match(/<\/script>/g) ?? [];
  assert.equal(scriptOpenMatches.length, 1, "HTML export emits exactly ONE <script> opening tag");
  assert.equal(scriptCloseMatches.length, 1, "HTML export emits exactly ONE </script> closing tag");

  const scriptMatch = /<script>\n([\s\S]*?)\n<\/script>/.exec(shaderHtmlDoc);
  assert.ok(scriptMatch, "HTML export contains self-contained inline shader <script> block");
  const scriptBody = scriptMatch[1]!;
  assert.ok(
    !scriptBody.toLowerCase().includes("</script"),
    "HTML inline shader script contains zero raw </script> breakout",
  );
  assert.ok(
    scriptBody.includes("\\u003c/script\\u003e"),
    "HTML inline shader script safely escapes </script> inside JSON/JS payloads",
  );

  // Verify ONLY used shader sources are emitted in cfg.sources
  const cfgMatch = /var cfg = (\{[\s\S]*?\});\n/.exec(scriptBody);
  assert.ok(cfgMatch, "HTML inline shader script defines var cfg = {...}");
  const parsedCfg = JSON.parse(cfgMatch[1]!) as {
    vertex: string;
    sources: Record<string, string>;
    instances: Record<string, { sourceKey: string; colors: Array<{ fallback: string; cssVar?: string }> }>;
  };
  assert.deepEqual(
    Object.keys(parsedCfg.sources).sort(),
    ["aurora", "custom-1", "mesh"],
    "HTML shader runtime emits ONLY the used shader sources (no unused warp/grain/dots)",
  );
  assert.equal(
    Object.keys(parsedCfg.instances).length,
    3,
    "HTML shader runtime emits 3 shader instances (mesh, desktop-only aurora, mobile-only custom)",
  );

  // Parse extracted inline script cleanly with new Function(...)
  assert.doesNotThrow(
    () => new Function(scriptBody),
    "extracted HTML inline shader script parses cleanly with new Function(...)",
  );

  results.push(
    "4. HTML export parity & zero-diff (plain zero-script, responsive/custom canvas layers, z-index lift, :root vars, safe script parse)",
  );

  // ── 5. React + Tailwind TSX Export Parity & Strict `tsc` Compilation ─────
  const plainTsx = designNodeToTSX(plainTree, {
    componentName: "PlainPage",
    variableStore: lightStore,
  });
  assert.ok(!plainTsx.includes("StudioShaderCanvas"), "plain TSX has zero StudioShaderCanvas");
  assert.ok(!plainTsx.includes("useEffect"), "plain TSX has zero useEffect");
  assert.ok(!plainTsx.includes('"use client"'), 'plain TSX has zero "use client"');

  // Use sanitized custom shader for TSX compilation test
  const tsxShaderTree: DesignNode = {
    ...shaderExportTree,
    children: [
      shaderExportTree.children![0]!,
      shaderExportTree.children![1]!,
      {
        ...shaderExportTree.children![2]!,
        responsiveOverrides: {
          mobile: {
            shader: makeShader({
              preset: "custom",
              colors: ["#0F111A", "#38BDF8"],
              fragmentSource: DEFAULT_CUSTOM_GLSL,
            }),
          },
        },
      },
    ],
  };

  const shaderTsx = designNodeToTSX(tsxShaderTree, {
    componentName: "ShaderShowcase",
    variableStore: lightStore,
  });
  assert.ok(shaderTsx.startsWith('"use client";'), 'shader TSX starts with "use client";');
  assert.ok(
    shaderTsx.includes('import { useEffect, useRef } from "react";'),
    'shader TSX imports { useEffect, useRef } from "react"',
  );
  assert.ok(shaderTsx.includes("<StudioShaderCanvas "), "shader TSX renders <StudioShaderCanvas />");
  assert.ok(
    shaderTsx.includes("relative") && shaderTsx.includes("overflow-hidden"),
    "shader TSX adds relative and overflow-hidden to shader frames",
  );
  assert.ok(
    shaderTsx.includes("relative z-[1]"),
    "shader TSX lifts children above shader canvas with relative z-[1]",
  );
  assert.ok(
    shaderTsx.includes(`[@media(max-width:${MOBILE_MEDIA_MAX_WIDTH}px)]:hidden`),
    "shader TSX emits desktop-only visibility class for desktop shader cleared on mobile",
  );
  assert.ok(
    shaderTsx.includes(`hidden [@media(max-width:${MOBILE_MEDIA_MAX_WIDTH}px)]:block`),
    "shader TSX emits mobile-only visibility class for mobile-only shader",
  );

  const tsxSourcesMatch = /const STUDIO_SHADER_SOURCES: Record<string, string> = (\{[\s\S]*?\n\});/.exec(
    shaderTsx,
  );
  assert.ok(tsxSourcesMatch, "shader TSX defines STUDIO_SHADER_SOURCES");
  const parsedTsxSources = JSON.parse(tsxSourcesMatch[1]!) as Record<string, string>;
  assert.deepEqual(
    Object.keys(parsedTsxSources).sort(),
    ["aurora", "custom-1", "mesh"],
    "STUDIO_SHADER_SOURCES contains ONLY used presets (no unused warp/grain/dots)",
  );

  // Strict TypeScript compilation of exported TSX
  const tmpDir = mkdtempSync(join(tmpdir(), "studio-shader-tsx-proof-"));
  try {
    writeFileSync(join(tmpDir, "ShaderShowcase.tsx"), shaderTsx, "utf8");
    writeFileSync(
      join(tmpDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            jsx: "react-jsx",
            strict: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            noEmit: true,
            esModuleInterop: true,
            skipLibCheck: true,
            module: "ESNext",
            moduleResolution: "bundler",
            target: "ES2020",
            lib: ["ES2020", "DOM", "DOM.Iterable"],
            baseUrl: ".",
            paths: {
              react: [join(root, "node_modules/@types/react/index.d.ts")],
              "react/jsx-runtime": [join(root, "node_modules/@types/react/jsx-runtime.d.ts")],
            },
            typeRoots: [join(root, "node_modules/@types")],
            types: ["react"],
          },
          include: ["ShaderShowcase.tsx"],
        },
        null,
        2,
      ),
      "utf8",
    );
    execSync(`"${join(root, "node_modules/.bin/tsc")}" --noEmit -p tsconfig.json`, {
      cwd: tmpDir,
      stdio: "pipe",
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  results.push(
    "5. React + Tailwind TSX export parity & strict tsc compilation (0 errors under --strict --noUnusedLocals --noUnusedParameters)",
  );

  // ── 6. Mounted `DesignNodeInspector` & `ColorPickerPopover` Contract ─────
  (FakeElement.prototype as unknown as { getContext?: () => null }).getContext = () => null;
  (FakeElement.prototype as unknown as {
    getBoundingClientRect?: () => Record<string, number>;
  }).getBoundingClientRect = () => ({
    top: 220,
    bottom: 246,
    left: 760,
    right: 860,
    width: 100,
    height: 26,
  });
  Object.assign(window as unknown as Record<string, unknown>, {
    innerWidth: 1280,
    innerHeight: 800,
  });

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { canvasReducer, createInitialReducerState } = await import(
    "../lib/canvas/canvas-reducer"
  );
  const { CanvasContext } = await import("../lib/canvas/canvas-context");
  const { DesignNodeInspector } = await import(
    "../app/canvas-v1/components/inspector/DesignNodeInspector"
  );
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;

  const inspectorCanvas = {
    ...createEmptyCanvas(),
    viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
    variables: lightStore,
    items: [
      {
        id: "desk",
        kind: "artboard" as const,
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        zIndex: 1,
        locked: false,
        siteId: "site-desk",
        breakpoint: "desktop" as const,
        name: "Desktop",
        pageTree: {
          id: "desk-root",
          type: "frame" as const,
          name: "Page",
          style: { width: "fill" as const },
          children: [
            {
              id: "frame-box",
              type: "frame" as const,
              name: "Hero Card",
              style: { width: 480, height: 280, background: "#111827" },
              children: [],
            },
            {
              id: "solid-box",
              type: "frame" as const,
              name: "Solid Card",
              style: { width: 320, height: 180, background: "#FFFFFF" },
              children: [],
            },
            {
              id: "text-title",
              type: "text" as const,
              name: "Headline",
              content: { text: "Studio OS" },
              style: { fontSize: 32, foreground: "#111111" },
            },
          ],
        },
      },
    ],
  };

  let currentState: CanvasReducerState = createInitialReducerState(inspectorCanvas);
  const dispatchedActions: CanvasAction[] = [];
  let selectedNodeId = "frame-box";
  let rerenderInspector: () => void = () => {};

  function InspectorHarness() {
    const [state, rawDispatch] = React.useReducer(
      canvasReducer as (state: CanvasReducerState, action: CanvasAction) => CanvasReducerState,
      currentState,
    );
    currentState = state;
    const dispatch = React.useCallback((action: CanvasAction) => {
      dispatchedActions.push(action);
      rawDispatch(action);
    }, []);
    const [, force] = React.useState(0);
    rerenderInspector = () => force((n) => n + 1);
    const item = state.items.find((i) => i.id === "desk") as ArtboardItem;
    const node = findDesignNodeById(item.pageTree as DesignNode, selectedNodeId)!;
    assert.ok(node, `selected node "${selectedNodeId}" exists`);
    const ctxValue = { state, dispatch, canUndo: false, canRedo: false, agentPresence: null };
    return React.createElement(
      CanvasContext.Provider,
      { value: ctxValue },
      React.createElement(DesignNodeInspector, {
        key: `desk/${selectedNodeId}`,
        artboard: item,
        nodes: [node],
        documentColors: ["#111827", "#4B57DB"],
      }),
    );
  }

  const hostEl = fakeDocument.createElement("div");
  fakeDocument.body.appendChild(hostEl);
  const inspectorRoot = createRoot(hostEl as unknown as globalThis.HTMLElement);
  await act(async () => {
    inspectorRoot.render(React.createElement(InspectorHarness));
  });

  const selectNode = async (nodeId: string) => {
    selectedNodeId = nodeId;
    await act(async () => rerenderInspector());
  };
  const getNode = (nodeId: string): DesignNode => {
    const item = currentState.items.find((i) => i.id === "desk") as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, nodeId)!;
  };
  const fire = async (el: FakeElement, handler: "onChange" | "onClick", value = "") => {
    const targetObj = { value, checked: false };
    await act(async () => {
      (reactProps(el)[handler] as (e: unknown) => void)({
        ...noopEvent,
        target: targetObj,
        currentTarget: el,
        nativeEvent: {},
      });
    });
  };

  // (a) Frame Fill type offers 3 options: solid / gradient / shader
  const frameFillSelect = first(hostEl, byAttr("aria-label", "Fill type"));
  assert.ok(frameFillSelect, 'frame renders <select aria-label="Fill type">');
  assert.deepEqual(
    frameFillSelect.options.map((o) => o.value),
    ["solid", "gradient", "shader"],
    'frame Fill type offers ["solid", "gradient", "shader"]',
  );

  // (b) Text node Text fill stays 2-option solid / gradient
  await selectNode("text-title");
  const textFillSelect = first(hostEl, byAttr("aria-label", "Text fill type"));
  assert.ok(textFillSelect, 'text node renders <select aria-label="Text fill type">');
  assert.deepEqual(
    textFillSelect.options.map((o) => o.value),
    ["solid", "gradient"],
    'text node Text fill type stays 2-option ["solid", "gradient"]',
  );

  // (c) Switch frame Fill type to "shader" -> PUSH_HISTORY before UPDATE_DESIGN_NODE_STYLE + ShaderEditor UI
  await selectNode("frame-box");
  dispatchedActions.length = 0;
  const fillSelectOnFrame = first(hostEl, byAttr("aria-label", "Fill type"));
  assert.ok(fillSelectOnFrame, "frame Fill type select is mounted");
  await fire(fillSelectOnFrame, "onChange", "shader");

  const pushIdx = dispatchedActions.findIndex((a) => a.type === "PUSH_HISTORY");
  const styleIdx = dispatchedActions.findIndex((a) => a.type === "UPDATE_NODE_STYLE");
  assert.ok(
    pushIdx !== -1 && styleIdx !== -1 && pushIdx < styleIdx,
    "switching Fill type to shader pushes history BEFORE style mutation",
  );
  assert.equal(
    getNode("frame-box").style.shader?.preset,
    "mesh",
    "switching Fill type to shader writes style.shader with mesh preset",
  );

  const shaderEditorEl = first(hostEl, byAttr("data-shader-editor"));
  assert.ok(shaderEditorEl, "ShaderEditor mounts when frame has shader fill");
  const presetGroup = first(shaderEditorEl, byAttr("aria-label", "Shader preset"));
  assert.ok(presetGroup, "ShaderEditor renders preset button group");
  const presetButtons = all(presetGroup, (el) => el.tagName === "BUTTON");
  assert.deepEqual(
    presetButtons.map((b) => b.textContent.trim()),
    ["Mesh", "Aurora", "Liquid", "Grain", "Dots", "Custom"],
    "ShaderEditor renders Mesh, Aurora, Liquid, Grain, Dots, Custom preset buttons",
  );
  for (const sliderLabel of [
    "Shader speed",
    "Shader scale",
    "Shader warp",
    "Shader grain",
    "Shader angle",
  ]) {
    const slider = first(shaderEditorEl, byAttr("aria-label", sliderLabel));
    assert.ok(slider, `ShaderEditor renders "${sliderLabel}" uniform slider`);
  }

  // Switch preset to Custom -> renders GLSL textarea
  const customBtn = presetButtons.find((b) => b.textContent.trim() === "Custom")!;
  await fire(customBtn, "onClick");
  assert.equal(getNode("frame-box").style.shader?.preset, "custom", "clicking Custom switches preset to custom");
  const glslTextarea = first(shaderEditorEl, byAttr("aria-label", "Custom GLSL fragment shader"));
  assert.ok(
    glslTextarea && glslTextarea.tagName === "TEXTAREA",
    "switching to Custom preset shows Custom GLSL textarea",
  );

  // (d) Open ColorPickerPopover on shader row -> 3 tabs (Solid, Gradient, Shader) & curated gallery presets
  const editShaderBtn = first(hostEl, byAttr("aria-label", "Edit Fill shader"));
  assert.ok(editShaderBtn, 'shader row renders <button aria-label="Edit Fill shader">');
  await fire(editShaderBtn, "onClick");

  const tablist = first(fakeDocument.body, byAttr("aria-label", "Paint mode"));
  assert.ok(tablist, "ColorPickerPopover opens with Paint mode tablist");
  const modeTabs = all(tablist, byAttr("role", "tab"));
  assert.deepEqual(
    modeTabs.map((t) => t.textContent.trim()),
    ["Solid", "Gradient", "Shader"],
    "ColorPickerPopover renders 3 tabs: Solid, Gradient, Shader",
  );
  const shaderTab = modeTabs.find((t) => t.textContent.trim() === "Shader")!;
  assert.equal(shaderTab.getAttribute("aria-selected"), "true", "Shader tab is selected when opened on shader row");

  const shaderPickerView = first(fakeDocument.body, byAttr("data-shader-picker-view"));
  assert.ok(shaderPickerView, "ColorPickerPopover renders data-shader-picker-view");
  for (const entry of SHADER_GALLERY_PRESETS) {
    const galleryBtn = first(shaderPickerView, byAttr("aria-label", `Apply ${entry.name} shader`));
    assert.ok(galleryBtn, `ColorPickerPopover renders curated "${entry.name}" gallery preset button`);
  }
  const auroraGalleryBtn = first(shaderPickerView, byAttr("aria-label", "Apply Aurora Veil shader"))!;
  await fire(auroraGalleryBtn, "onClick");
  assert.equal(
    getNode("frame-box").style.shader?.preset,
    "aurora",
    "clicking Aurora Veil gallery preset updates frame shader to aurora",
  );

  // Close popover cleanly
  await fire(editShaderBtn, "onClick");

  // (e) Switch back to "solid" -> clears style.shader
  const fillSelectAfterShader = first(hostEl, byAttr("aria-label", "Fill type"))!;
  await fire(fillSelectAfterShader, "onChange", "solid");
  assert.equal(
    getNode("frame-box").style.shader,
    undefined,
    'switching Fill type back to "solid" clears style.shader',
  );

  // (f) Remove Fill on shader frame clears shader; Remove Fill on solid frame preserves exact { background: undefined, gradient: undefined }
  await fire(first(hostEl, byAttr("aria-label", "Fill type"))!, "onChange", "shader");
  assert.ok(getNode("frame-box").style.shader, "frame-box has shader before Remove Fill");
  dispatchedActions.length = 0;
  const removeShaderFillBtn = first(hostEl, byAttr("aria-label", "Remove Fill"));
  assert.ok(removeShaderFillBtn, "Remove Fill button renders on shader frame");
  await fire(removeShaderFillBtn, "onClick");
  assert.equal(getNode("frame-box").style.shader, undefined, "Remove Fill on shader frame clears style.shader");
  const removeShaderStyleAction = dispatchedActions.find(
    (a): a is Extract<CanvasAction, { type: "UPDATE_NODE_STYLE" }> =>
      a.type === "UPDATE_NODE_STYLE",
  );
  assert.ok(removeShaderStyleAction, "Remove Fill on shader frame dispatches UPDATE_NODE_STYLE");
  assert.ok(
    "shader" in removeShaderStyleAction.style &&
      removeShaderStyleAction.style.shader === undefined,
    "Remove Fill on shader frame explicitly clears shader in style patch",
  );

  await selectNode("solid-box");
  dispatchedActions.length = 0;
  const removeSolidFillBtn = first(hostEl, byAttr("aria-label", "Remove Fill"));
  assert.ok(removeSolidFillBtn, "Remove Fill button renders on solid frame");
  await fire(removeSolidFillBtn, "onClick");
  const removeSolidStyleAction = dispatchedActions.find(
    (a): a is Extract<CanvasAction, { type: "UPDATE_NODE_STYLE" }> =>
      a.type === "UPDATE_NODE_STYLE",
  );
  assert.ok(removeSolidStyleAction, "Remove Fill on solid frame dispatches UPDATE_NODE_STYLE");
  assert.deepEqual(
    Object.keys(removeSolidStyleAction.style).sort(),
    ["background", "gradient"],
    "Remove Fill on solid frame sends ONLY background and gradient keys (no spurious shader key)",
  );
  assert.deepEqual(
    removeSolidStyleAction.style,
    { background: undefined, gradient: undefined },
    "Remove Fill on solid frame preserves exact { background: undefined, gradient: undefined } payload",
  );

  await act(async () => {
    inspectorRoot.unmount();
  });
  hostEl.remove();

  results.push(
    "6. Mounted DesignNodeInspector & ColorPickerPopover contract (Fill type 3-way vs Text fill 2-way, history order, ShaderEditor, gallery tabs, Remove Fill payload parity)",
  );

  // ── 7. Design-System Hygiene Gate ────────────────────────────────────────
  const hygieneFiles = [
    "app/canvas-v1/components/ShaderFillLayer.tsx",
    "app/canvas-v1/components/inspector/ShaderEditor.tsx",
    "app/canvas-v1/components/ColorPickerPopover.tsx",
    "app/canvas-v1/components/inspector/InspectorLayerRow.tsx",
  ] as const;

  for (const relPath of hygieneFiles) {
    const src = read(relPath);
    assert.ok(!/\brounded-lg\b/.test(src), `${relPath} has zero rounded-lg`);
    assert.ok(!/\brounded-xl\b/.test(src), `${relPath} has zero rounded-xl`);
    assert.ok(!/backdrop-blur/.test(src), `${relPath} has zero backdrop-blur`);
    assert.ok(!/\bbg-white(?:\b|\/)/.test(src), `${relPath} has zero hardcoded bg-white`);
  }

  results.push(
    "7. Design-system hygiene gate (zero rounded-lg, rounded-xl, backdrop-blur, hardcoded bg-white across 4 shader UI files)",
  );

  // ── 8. PR #118 Review Regression Guards ──────────────────────────────────
  // 8a. [P2] childWrapperStyle must NOT position-wrap `position: "absolute"` children
  const absChild: DesignNode = {
    id: "abs-badge",
    type: "text",
    name: "Badge",
    content: { text: "NEW" },
    style: { position: "absolute", x: 20, y: 15, flexGrow: 1 },
  };
  const flowChild: DesignNode = {
    id: "flow-heading",
    type: "text",
    name: "Heading",
    content: { text: "Hero" },
    style: {},
  };
  const shaderParentFrame: DesignNode = {
    id: "shader-abs-frame",
    type: "frame",
    name: "ShaderParent",
    style: {
      display: "flex",
      flexDirection: "column",
      padding: { top: 50, right: 0, bottom: 0, left: 0 },
      shader: makeShader({ preset: "mesh" }),
    },
    children: [flowChild, absChild],
  };

  assert.deepEqual(
    childWrapperStyle(shaderParentFrame, absChild, true),
    {},
    "childWrapperStyle returns {} for position:absolute child even over shader/cover",
  );
  assert.deepEqual(
    childWrapperStyle(shaderParentFrame, flowChild, true),
    { position: "relative", zIndex: 1 },
    "childWrapperStyle still lifts flow child above shader/cover with position:relative zIndex:1",
  );

  const absHtml = designNodeToHTML(shaderParentFrame, { outputMode: "fragment" });
  assert.ok(
    /<div style="position: relative; z-index: 1">\s*<p\b/.test(absHtml),
    "HTML export lifts flow child wrapper above shader with position: relative; z-index: 1",
  );
  assert.ok(
    /<div>\s*<p style="[^"]*position: absolute;[^"]*top: 15px/.test(absHtml),
    "HTML export wraps position:absolute child in an unstyled static <div> (no position: relative containing block)",
  );

  // 8b. [P2] All 3 shared WebGL runtimes clear the shared buffer before every draw
  const customClearTree: DesignNode = {
    id: "discard-root",
    type: "frame",
    name: "DiscardRoot",
    style: { display: "flex", flexDirection: "row", gap: 16 },
    children: [
      {
        id: "solid-shader-frame",
        type: "frame",
        name: "SolidShaderFrame",
        style: {
          width: 120,
          height: 120,
          shader: makeShader({
            preset: "custom",
            fragmentSource: "void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }",
          }),
        },
      },
      {
        id: "half-discard-frame",
        type: "frame",
        name: "HalfDiscardFrame",
        style: {
          width: 120,
          height: 120,
          shader: makeShader({
            preset: "custom",
            fragmentSource:
              "void main() { if (v_uv.x < 0.5) discard; gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }",
          }),
        },
      },
    ],
  };
  const customClearHtml = designNodeToHTML(customClearTree, { outputMode: "fragment" });
  const customClearTsx = designNodeToTSX(customClearTree, { componentName: "CustomClearShowcase" });
  const editorShaderLayerSrc = read("app/canvas-v1/components/ShaderFillLayer.tsx");

  for (const [label, src] of [
    ["HTML runtime", customClearHtml],
    ["TSX runtime", customClearTsx],
    ["Editor ShaderFillLayer", editorShaderLayerSrc],
  ] as const) {
    const clearColorIdx = src.indexOf("gl.clearColor(0, 0, 0, 1)");
    const clearBitIdx = src.indexOf("gl.clear(gl.COLOR_BUFFER_BIT)");
    const drawIdx = src.indexOf("gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)");
    assert.ok(
      clearColorIdx !== -1 &&
        clearBitIdx !== -1 &&
        drawIdx !== -1 &&
        clearColorIdx < clearBitIdx &&
        clearBitIdx < drawIdx,
      `${label} clears shared WebGL buffer before gl.drawArrays`,
    );
  }

  // 8c. [P2] Preserve explicit overflow: "visible" on shader frames in editor + HTML + TSX exports
  const editorDocViewSrc = read("app/canvas-v1/components/ComposeDocumentViewV6.tsx");
  assert.ok(
    editorDocViewSrc.includes("overflow: cssStyle.overflow ?? \"hidden\""),
    'ComposeDocumentViewV6 preserves explicit cssStyle.overflow on shader/cover frames instead of forcing "hidden"',
  );

  const visibleOverflowShaderFrame: DesignNode = {
    id: "visible-overflow-shader",
    type: "frame",
    name: "VisibleOverflowShader",
    style: {
      width: 300,
      height: 180,
      overflow: "visible",
      shader: makeShader({ preset: "aurora" }),
      states: {
        hover: { opacity: 0.9 },
      },
    },
    children: [flowChild],
  };
  const visibleHtml = designNodeToHTML(visibleOverflowShaderFrame, { outputMode: "fragment" });
  assert.ok(
    visibleHtml.includes("overflow: visible") && !visibleHtml.includes("overflow: hidden"),
    "HTML export preserves overflow: visible on shader frame",
  );
  assert.ok(
    visibleHtml.includes("data-state-id=") && visibleHtml.includes("data-studio-shader="),
    "HTML export emits both interactive-state CSS and shader canvas on combined frame",
  );

  const visibleTsx = designNodeToTSX(visibleOverflowShaderFrame, {
    componentName: "VisibleShaderWithStates",
  });
  assert.ok(
    (visibleTsx.includes('overflow: "visible"') || visibleTsx.includes("overflow-visible")) &&
      !visibleTsx.includes("overflow-hidden"),
    "TSX export preserves overflow: visible on shader frame without adding overflow-hidden",
  );
  assert.ok(
    visibleTsx.startsWith('"use client";') &&
      visibleTsx.includes("hover:opacity-90") &&
      visibleTsx.includes("<StudioShaderCanvas "),
    "TSX export emits shader runtime and interactive hover class cleanly on combined frame",
  );

  // Strict tsc --noEmit check on combined custom-shader + visible-overflow TSX
  const pr118TmpDir = mkdtempSync(join(tmpdir(), "studio-shader-pr118-proof-"));
  try {
    writeFileSync(join(pr118TmpDir, "VisibleShaderWithStates.tsx"), visibleTsx, "utf8");
    writeFileSync(
      join(pr118TmpDir, "CustomClearShowcase.tsx"),
      customClearTsx,
      "utf8",
    );
    writeFileSync(
      join(pr118TmpDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            jsx: "react-jsx",
            strict: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            noEmit: true,
            esModuleInterop: true,
            skipLibCheck: true,
            module: "ESNext",
            moduleResolution: "bundler",
            target: "ES2020",
            lib: ["ES2020", "DOM", "DOM.Iterable"],
            baseUrl: ".",
            paths: {
              react: [join(root, "node_modules/@types/react/index.d.ts")],
              "react/jsx-runtime": [join(root, "node_modules/@types/react/jsx-runtime.d.ts")],
            },
            typeRoots: [join(root, "node_modules/@types")],
            types: ["react"],
          },
          include: ["VisibleShaderWithStates.tsx", "CustomClearShowcase.tsx"],
        },
        null,
        2,
      ),
      "utf8",
    );
    execSync(`"${join(root, "node_modules/.bin/tsc")}" --noEmit -p tsconfig.json`, {
      cwd: pr118TmpDir,
      stdio: "pipe",
    });
  } finally {
    rmSync(pr118TmpDir, { recursive: true, force: true });
  }

  results.push(
    "8. PR #118 review regression guards (static wrapper for absolute children, shared WebGL buffer clear before draw, overflow:visible parity + shader/state post-merge TSX compilation)",
  );

  console.log("Native WebGL Shader Fills proof PASSED:");
  for (const line of results) {
    console.log(`  ✓ ${line}`);
  }
}

main().catch((err) => {
  console.error("Native WebGL Shader Fills proof FAILED:");
  console.error(err);
  process.exit(1);
});
