/**
 * Proof gate — Interactive Components & States (`Default | Hover | Pressed | Focus`).
 *
 * Verifies:
 * 1. Pure Engine & Security Sanitization (`lib/canvas/interaction-states.ts`, `lib/canvas/design-node.ts`):
 *    - `sanitizeInteractionStates` blocks CSS injection / XSS (`url(...)`, `expression(...)`,
 *      `javascript:`, `; color: red`, `}` in colors / `outlineColor` / gradient stops), strips
 *      non-visual structural keys (`width`, `display`, `gap`, `x`, `position`, `motion`, `states`),
 *      clamps `outlineWidth` (`0..16`) and `outlineOffset` (`-16..32`), and drops empty states
 *      (while preserving `{}` tombstones when `{ isOverride: true }`).
 *    - `resolveNodeStyleForState` merges `hover`/`active`/`focus`, handles complementary
 *      gradient <-> solid switching, and never mutates `baseStyle`.
 *    - `cloneDesignNodeWithIdMap` deep-clones `style.states` and `responsiveOverrides.mobile.states`.
 * 2. Component Master -> Instance Inheritance & Per-State Overrides (`lib/canvas/component-resolver.ts`):
 *    - Master button with `hover`, `active`, `focus` inherited cleanly via `resolveInstance`.
 *    - Instance overriding `hover.background` only preserves Master's `hover.shadow`, `active.transform`,
 *      and `focus.outlineColor`.
 *    - Instance clearing `hover` via `{}` tombstone removes `hover` while keeping `active` and `focus`,
 *      leaving Master untouched.
 *    - `filterAllowedOverrides` strips structural keys inside `override.style.states` while preserving
 *      valid visual state keys and `{}` tombstones.
 * 3. Reducer, Persistence, Undo/Redo & Copy/Paste Style:
 *    - `SET_INTERACTION_STATE` updates `activeInteractionState` without pushing history.
 *    - Changing selection (`SELECT_NODE`, `SELECT_ITEM`, `DESELECT_ALL`) resets `activeInteractionState`
 *      to `"default"`.
 *    - `stripCanvasForPersistence` strips `activeInteractionState`.
 *    - `UPDATE_NODE_STYLE` merges per-state on desktop and stores mobile state overrides + `{}` tombstones
 *      cleanly, with full Undo/Redo (`PUSH_HISTORY` before mutation).
 *    - `extractCopyableDesignStyle` (`app/canvas-v1/hooks/useCanvasKeyboard.ts`) deep-clones `states` + `outline*`.
 * 4. Live Design Variables in Interactive States (`lib/canvas/design-variables.ts`, exports):
 *    - Node whose ONLY token binding is inside `style.states.hover.tokenBindings.background` returns
 *      `true` from `treeUsesTokenBindings(node)`.
 *    - `collectTreeStateCss`, `designNodeToHTML`, and `designNodeToTSX` emit `var(--..., fallback)`
 *      for state-bound tokens and include `:root` variable definitions in HTML export.
 * 5. HTML Export, React + Tailwind TSX Export & MCP `patch_node` Parity:
 *    - Plain tree without `states`: HTML & TSX emit zero `data-state-id`, zero `hover:`/`active:`/
 *      `focus-visible:`, zero extra `<style>`.
 *    - Interactive tree (button + focus-styled frame + text with hover `textGradient` + divider with
 *      hover `borderColor` + mobile hover override + OKLCh hover gradient):
 *      HTML emits scoped `data-state-id`, `tabindex="0"` on focus-styled frame (not duplicated on button),
 *      `data-text-gradient="true"`, LVFHA order (`:hover` < `:focus-visible` < `:active`), `!important`
 *      declarations after mobile `@media`, and `prefers-reduced-motion`.
 *      TSX emits idiomatic `hover:`, `focus-visible:`, `active:` classes, `tabIndex={0}` on focus-styled
 *      frame, `transition-all` + `duration-150`, `cursor-pointer`, minimal scoped `<style>` fallback
 *      ONLY when needed, and passes strict `tsc --noEmit` compilation.
 *    - MCP `applyCanvasAgentOperations` `patch_node` merges desktop & mobile `states` without clobbering
 *      sibling states and clears via `{}` / `null` / `unsetStyleKeys`.
 * 6. Mounted `DesignNodeInspector` Interactive State Editing Contract:
 *    - Real `DesignNodeInspector` mounted on `fake-inspector-dom.ts` with `canvasReducer`.
 *    - `StateSwitcherBar` (`data-inspector-state-bar="true"`) renders `Default | Hover | Pressed | Focus`
 *      tabs while `Default` preserves exact section order (`Position, Size, Layout, Appearance, Fill,
 *      Border ... Selection colours`).
 *    - Clicking `Hover` -> editing Fill colour lands in `node.style.states.hover.background` without
 *      touching base `node.style.background`, and `Hover` tab shows defined-state indicator.
 *    - Clicking `Focus` -> clicking `Add focus ring` writes `outlineColor: "#4B57DB"`, `outlineWidth: 2`,
 *      `outlineOffset: 2` into `node.style.states.focus`.
 *    - Switching back to `Hover` -> clicking `Reset Hover state` clears `states.hover` in 1 undoable step
 *      while leaving `states.focus` intact.
 *
 * Run: npm run proof:interactive-states
 */
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile as compileTailwind } from "tailwindcss";

// Must be imported BEFORE React / react-dom/client so globalThis.window & document exist.
import {
  type FakeElement,
  all,
  byAttr,
  document as fakeDocument,
  first,
  noopEvent,
  reactProps,
} from "./lib/fake-inspector-dom";

import type {
  ComponentMaster,
  DesignNode,
  DesignNodeStyle,
  GradientValue,
  NodeOverride,
} from "../lib/canvas/design-node";
import { cloneDesignNodeWithIdMap, findDesignNodeById } from "../lib/canvas/design-node";
import {
  collectTreeStateCss,
  isNonEmptyStateOverride,
  nodeNeedsInteractiveTabIndex,
  patchInteractionStateStyle,
  resolveNodeStyleForState,
  sanitizeInteractionStates,
} from "../lib/canvas/interaction-states";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import {
  filterAllowedOverrides,
  resolveInstance,
  resolveTree,
} from "../lib/canvas/component-resolver";
import {
  canvasReducer,
  createInitialReducerState,
  type CanvasAction,
  type CanvasReducerState,
} from "../lib/canvas/canvas-reducer";
import { stripCanvasForPersistence } from "../lib/canvas/canvas-persistence";
import { createEmptyCanvas, type ArtboardItem } from "../lib/canvas/unified-canvas-state";
import {
  createDefaultVariableStore,
  treeUsesTokenBindings,
} from "../lib/canvas/design-variables";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { extractCopyableDesignStyle } from "../app/canvas-v1/hooks/useCanvasKeyboard";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requireFromHere = createRequire(import.meta.url);

function makeArtboard(
  id: string,
  breakpoint: "desktop" | "mobile",
  children: DesignNode[],
): ArtboardItem {
  return {
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: breakpoint === "mobile" ? 375 : 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: `site-${id}`,
    breakpoint,
    name: id,
    pageTree: {
      id: `${id}-root`,
      type: "frame",
      name: "Page",
      style: { width: "fill", direction: "column" },
      children,
    },
  };
}

function compileTsxStrict(tsx: string, label: string): void {
  const dir = mkdtempSync(join(tmpdir(), "studio-interactive-states-tsx-"));
  try {
    writeFileSync(
      join(dir, "Component.tsx"),
      `/// <reference types="react" />\n/// <reference types="react-dom" />\n${tsx}`,
    );
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            jsx: "react-jsx",
            strict: true,
            noEmit: true,
            esModuleInterop: true,
            skipLibCheck: true,
            module: "ESNext",
            moduleResolution: "bundler",
            target: "ES2020",
            typeRoots: [join(ROOT, "node_modules/@types")],
            types: ["react"],
          },
          include: ["Component.tsx"],
        },
        null,
        2,
      ),
    );
    try {
      execSync(`"${join(ROOT, "node_modules/.bin/tsc")}" --noEmit -p tsconfig.json`, {
        cwd: dir,
        stdio: "pipe",
      });
    } catch (err) {
      const execErr = err as { stdout?: Buffer; stderr?: Buffer };
      const detail = `${execErr.stdout?.toString("utf8") ?? ""}\n${execErr.stderr?.toString("utf8") ?? ""}`.trim();
      assert.fail(`${label} failed strict tsc --noEmit:\n${detail}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const results: string[] = [];

  // ── 1. Pure Engine & Security Sanitization ─────────────────────────────────
  const hostileStatesRaw = {
    hover: {
      // Malicious CSS injection / XSS payloads across colors & gradient stops
      background: "url(https://evil.test/leak.png)",
      foreground: "expression(alert(1))",
      borderColor: "javascript:alert(1)",
      accent: "#4B57DB; color: red",
      muted: "#4B57DB} body { display: none",
      outlineColor: "red; background: url(https://evil.test/x)",
      shadow: "0 4px 12px rgba(0,0,0,0.2); background: url(evil)",
      gradient: {
        type: "linear",
        angle: 90,
        stops: [
          { color: "red); background-image: url(https://evil.test/x", position: 0 },
          { color: "#4B57DB} </style><script>alert(1)</script>", position: 100 },
        ],
      },
      // Non-visual structural keys (must be stripped)
      width: 999,
      display: "grid",
      gap: 24,
      x: 50,
      position: "absolute",
      motion: { preset: "fadeUp" },
      states: { hover: { background: "#FF0000" } },
      // Valid visual + clamped outline properties
      opacity: 0.88,
      outlineWidth: 42,
      outlineOffset: 99,
    },
    active: {
      background: "#1E40AF",
      outlineWidth: -5,
      outlineOffset: -40,
      width: "fill",
      gap: 12,
    },
    focus: {
      outlineColor: "#4B57DB",
      outlineWidth: 2,
      outlineOffset: 2,
      position: "fixed",
      display: "none",
    },
    // Unknown state key should be ignored
    visited: { background: "#00FF00" },
  };

  const sanitized = sanitizeInteractionStates(hostileStatesRaw);
  assert.ok(sanitized, "sanitizeInteractionStates returns sanitized map");
  const leafStrings: string[] = [];
  const collectStrings = (val: unknown) => {
    if (typeof val === "string") leafStrings.push(val);
    else if (Array.isArray(val)) val.forEach(collectStrings);
    else if (val && typeof val === "object") Object.values(val).forEach(collectStrings);
  };
  collectStrings(sanitized);
  for (const leaf of leafStrings) {
    for (const forbidden of ["url(", "expression(", "javascript:", ";", "}", "{", "</style>", "<script>"]) {
      assert.ok(
        !leaf.toLowerCase().includes(forbidden),
        `sanitized leaf value "${leaf}" contains zero "${forbidden}"`,
      );
    }
  }
  assert.equal(sanitized.hover?.background, undefined, "url(...) background is stripped");
  assert.equal(sanitized.hover?.foreground, undefined, "expression(...) foreground is stripped");
  assert.equal(sanitized.hover?.borderColor, undefined, "javascript: borderColor is stripped");
  assert.equal(sanitized.hover?.accent, undefined, "semicolon injection in accent is stripped");
  assert.equal(sanitized.hover?.muted, undefined, "brace injection in muted is stripped");
  assert.equal(sanitized.hover?.outlineColor, undefined, "unsafe outlineColor is stripped");
  assert.equal(sanitized.hover?.shadow, undefined, "unsafe shadow with ; / url( is stripped");
  assert.deepEqual(
    sanitized.hover?.gradient?.stops,
    [
      { color: "#000000", position: 0 },
      { color: "#000000", position: 100 },
    ],
    "malicious gradient stop colors fall back to #000000",
  );

  // Structural keys stripped
  const hoverRec = sanitized.hover as Record<string, unknown>;
  for (const structuralKey of ["width", "display", "gap", "x", "position", "motion", "states"]) {
    assert.equal(
      hoverRec[structuralKey],
      undefined,
      `sanitizeInteractionStates strips non-visual structural key "${structuralKey}"`,
    );
  }
  assert.equal((sanitized as Record<string, unknown>).visited, undefined, "unknown state keys are dropped");

  // Clamping: outlineWidth [0..16], outlineOffset [-16..32]
  assert.equal(sanitized.hover?.outlineWidth, 16, "outlineWidth clamps upper bound 42 -> 16");
  assert.equal(sanitized.hover?.outlineOffset, 32, "outlineOffset clamps upper bound 99 -> 32");
  assert.equal(sanitized.active?.outlineWidth, 0, "outlineWidth clamps lower bound -5 -> 0");
  assert.equal(sanitized.active?.outlineOffset, -16, "outlineOffset clamps lower bound -40 -> -16");
  assert.equal(sanitized.focus?.outlineColor, "#4B57DB", "safe hex outlineColor survives");
  assert.equal(sanitized.focus?.outlineWidth, 2, "in-range outlineWidth survives");
  assert.equal(sanitized.focus?.outlineOffset, 2, "in-range outlineOffset survives");

  // Empty state dropping vs `{}` tombstones in override mode
  assert.equal(
    sanitizeInteractionStates({ hover: {}, active: { width: 100, display: "flex" } }),
    undefined,
    "sanitizeInteractionStates drops empty states when not in override mode",
  );
  assert.deepEqual(
    sanitizeInteractionStates({ hover: {}, focus: { outlineColor: "#4B57DB" } }, { isOverride: true }),
    { hover: {}, focus: { outlineColor: "#4B57DB" } },
    "sanitizeInteractionStates preserves per-state {} tombstone when { isOverride: true }",
  );
  assert.deepEqual(
    sanitizeInteractionStates({}, { isOverride: true }),
    {},
    "sanitizeInteractionStates preserves full {} tombstone when { isOverride: true }",
  );

  // resolveNodeStyleForState: merges hover/active/focus, complementary gradient <-> solid switching, zero mutation
  const hoverGrad: GradientValue = {
    type: "linear",
    angle: 135,
    stops: [
      { color: "#4B57DB", position: 0 },
      { color: "#0EA5E9", position: 100 },
    ],
  };
  const baseSolidStyle: DesignNodeStyle = {
    background: "#111827",
    foreground: "#FFFFFF",
    borderRadius: 8,
    states: {
      hover: { gradient: hoverGrad, opacity: 0.95 },
      active: { background: "#0F172A", transform: { scale: { x: 0.96, y: 0.96 } } },
      focus: { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
    },
  };
  const baseSolidSnapshot = JSON.stringify(baseSolidStyle);

  assert.equal(
    resolveNodeStyleForState(baseSolidStyle, "default"),
    baseSolidStyle,
    "resolveNodeStyleForState('default') returns baseStyle",
  );
  const resolvedSolidToGrad = resolveNodeStyleForState(baseSolidStyle, "hover");
  assert.deepEqual(resolvedSolidToGrad.gradient, hoverGrad, "hover gradient replaces solid background");
  assert.equal(resolvedSolidToGrad.background, undefined, "hover gradient clears base solid background");
  assert.equal(resolvedSolidToGrad.opacity, 0.95, "hover merges opacity");

  const resolvedActive = resolveNodeStyleForState(baseSolidStyle, "active");
  assert.equal(resolvedActive.background, "#0F172A", "active overrides background");
  assert.deepEqual(resolvedActive.transform, { scale: { x: 0.96, y: 0.96 } }, "active overrides transform");

  const resolvedFocus = resolveNodeStyleForState(baseSolidStyle, "focus");
  assert.equal(resolvedFocus.outlineColor, "#4B57DB", "focus merges outlineColor");
  assert.equal(resolvedFocus.outlineWidth, 2, "focus merges outlineWidth");
  assert.equal(resolvedFocus.outlineOffset, 2, "focus merges outlineOffset");

  assert.equal(
    JSON.stringify(baseSolidStyle),
    baseSolidSnapshot,
    "resolveNodeStyleForState never mutates baseStyle",
  );

  // Gradient base -> solid hover switching
  const baseGradStyle: DesignNodeStyle = {
    gradient: hoverGrad,
    foreground: "#FFFFFF",
    states: {
      hover: { background: "#312E81" },
    },
  };
  const baseGradSnapshot = JSON.stringify(baseGradStyle);
  const resolvedGradToSolid = resolveNodeStyleForState(baseGradStyle, "hover");
  assert.equal(resolvedGradToSolid.background, "#312E81", "solid hover background applies over gradient base");
  assert.equal(resolvedGradToSolid.gradient, undefined, "solid hover background clears base gradient");
  assert.equal(
    JSON.stringify(baseGradStyle),
    baseGradSnapshot,
    "resolveNodeStyleForState never mutates gradient baseStyle",
  );

  // cloneDesignNodeWithIdMap deep-clones style.states and responsiveOverrides.mobile.states
  const originalStatefulNode: DesignNode = {
    id: "btn-orig",
    type: "button",
    name: "CTA",
    content: { text: "Continue" },
    style: {
      background: "#4B57DB",
      foreground: "#FFFFFF",
      states: {
        hover: {
          background: "#3B47C8",
          gradient: {
            type: "linear",
            angle: 90,
            stops: [
              { color: "#4B57DB", position: 0 },
              { color: "#6366F1", position: 100 },
            ],
          },
          transform: { scale: { x: 1.02, y: 1.02 } },
          tokenBindings: { background: "color-accent" },
        },
        focus: { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
      },
    },
    responsiveOverrides: {
      mobile: {
        states: {
          hover: { background: "#1D4ED8" },
          focus: {},
        },
      },
    },
  };
  const originalSnapshot = JSON.stringify(originalStatefulNode);
  const { tree: clonedStatefulNode } = cloneDesignNodeWithIdMap(originalStatefulNode, (id) => `copy-${id}`);
  assert.notEqual(clonedStatefulNode.id, originalStatefulNode.id, "clone remaps node id");
  assert.deepEqual(
    clonedStatefulNode.style.states,
    originalStatefulNode.style.states,
    "clone preserves style.states deeply",
  );
  assert.deepEqual(
    clonedStatefulNode.responsiveOverrides?.mobile?.states,
    originalStatefulNode.responsiveOverrides?.mobile?.states,
    "clone preserves responsiveOverrides.mobile.states including {} tombstone",
  );

  // Mutate clone deeply and assert original is untouched
  clonedStatefulNode.style.states!.hover!.background = "#000000";
  clonedStatefulNode.style.states!.hover!.gradient!.stops[0]!.color = "#FF0000";
  clonedStatefulNode.style.states!.hover!.transform!.scale!.x = 2;
  clonedStatefulNode.style.states!.hover!.tokenBindings!.background = "color-text";
  clonedStatefulNode.responsiveOverrides!.mobile!.states!.hover!.background = "#222222";
  assert.equal(
    JSON.stringify(originalStatefulNode),
    originalSnapshot,
    "mutating cloned style.states and responsiveOverrides.mobile.states leaves original untouched",
  );

  results.push(
    "1. Pure engine & security sanitization (CSS/XSS guard, structural key stripping, outline clamping, {} tombstones, gradient<->solid switching, deep clone)",
  );

  // ── 2. Component Master -> Instance Inheritance & Per-State Overrides ──────
  const masterBtn: ComponentMaster = {
    id: "master-cta-btn",
    name: "Primary Button",
    category: "button",
    source: "user",
    version: 1,
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    tree: {
      id: "m-btn-root",
      type: "button",
      name: "Primary Button",
      content: { text: "Get started" },
      style: {
        background: "#4B57DB",
        foreground: "#FFFFFF",
        borderRadius: 6,
        states: {
          hover: {
            background: "#3B47C8",
            shadow: "0 8px 20px rgba(75, 87, 219, 0.28)",
          },
          active: {
            transform: { scale: { x: 0.97, y: 0.97 } },
          },
          focus: {
            outlineColor: "#4B57DB",
            outlineWidth: 2,
            outlineOffset: 2,
          },
        },
      },
    },
  };
  const masterSnapshot = JSON.stringify(masterBtn);

  // 2a. Instance inherits all 3 states cleanly
  const plainInstance: DesignNode = {
    id: "inst-plain",
    type: "button",
    name: "Primary Button Instance",
    style: {},
    componentRef: {
      masterId: masterBtn.id,
      masterVersion: 1,
      overrides: {},
    },
  };
  const resolvedPlain = resolveInstance(plainInstance, masterBtn);
  assert.deepEqual(
    resolvedPlain.style.states,
    masterBtn.tree.style.states,
    "instance inherits master hover, active, and focus states cleanly",
  );

  // 2b. Instance overrides hover.background only -> preserves Master's hover.shadow, active.transform, focus.outlineColor
  const partialOverrideInstance: DesignNode = {
    id: "inst-partial",
    type: "button",
    name: "Partial Override Instance",
    style: {},
    componentRef: {
      masterId: masterBtn.id,
      masterVersion: 1,
      overrides: {
        "m-btn-root": {
          style: {
            states: {
              hover: { background: "#1D4ED8" },
            },
          },
        },
      },
    },
  };
  const resolvedPartial = resolveInstance(partialOverrideInstance, masterBtn);
  assert.equal(
    resolvedPartial.style.states?.hover?.background,
    "#1D4ED8",
    "instance override replaces hover.background",
  );
  assert.equal(
    resolvedPartial.style.states?.hover?.shadow,
    "0 8px 20px rgba(75, 87, 219, 0.28)",
    "instance hover.background override preserves Master's hover.shadow",
  );
  assert.deepEqual(
    resolvedPartial.style.states?.active?.transform,
    { scale: { x: 0.97, y: 0.97 } },
    "instance hover override preserves Master's active.transform",
  );
  assert.equal(
    resolvedPartial.style.states?.focus?.outlineColor,
    "#4B57DB",
    "instance hover override preserves Master's focus.outlineColor",
  );

  // 2c. Instance clears hover with `{}` tombstone -> removes hover while keeping active & focus; Master untouched
  const clearedHoverInstance: DesignNode = {
    id: "inst-clear-hover",
    type: "button",
    name: "Cleared Hover Instance",
    style: {},
    componentRef: {
      masterId: masterBtn.id,
      masterVersion: 1,
      overrides: {
        "m-btn-root": {
          style: {
            states: {
              hover: {},
            },
          },
        },
      },
    },
  };
  const resolvedClearedHover = resolveInstance(clearedHoverInstance, masterBtn);
  assert.equal(
    resolvedClearedHover.style.states?.hover,
    undefined,
    "instance {} tombstone removes hover state",
  );
  assert.deepEqual(
    resolvedClearedHover.style.states?.active,
    masterBtn.tree.style.states?.active,
    "instance {} hover tombstone keeps Master's active state",
  );
  assert.deepEqual(
    resolvedClearedHover.style.states?.focus,
    masterBtn.tree.style.states?.focus,
    "instance {} hover tombstone keeps Master's focus state",
  );
  assert.equal(
    JSON.stringify(masterBtn),
    masterSnapshot,
    "Master component remains untouched after instance resolutions",
  );

  // 2d. filterAllowedOverrides strips structural keys inside override.style.states while keeping valid visual keys & {} tombstones
  const origWarn = console.warn;
  console.warn = () => {};
  let filteredOverride: NodeOverride;
  let filteredFullClear: NodeOverride;
  try {
    filteredOverride = filterAllowedOverrides({
      style: {
        states: {
          hover: {
            background: "#2563EB",
            shadow: "0 4px 10px rgba(0,0,0,0.2)",
            width: 240,
            display: "flex",
            gap: 16,
            x: 10,
            position: "absolute",
            motion: { preset: "fadeUp" },
            states: { hover: { background: "#000" } },
          } as unknown as Record<string, unknown>,
          active: {},
          focus: { outlineColor: "#4B57DB", outlineWidth: 2 },
        },
      } as unknown as NodeOverride["style"],
    });
    filteredFullClear = filterAllowedOverrides({
      style: { states: {} },
    });
  } finally {
    console.warn = origWarn;
  }

  assert.deepEqual(
    filteredOverride.style?.states,
    {
      hover: { background: "#2563EB", shadow: "0 4px 10px rgba(0,0,0,0.2)" },
      active: {},
      focus: { outlineColor: "#4B57DB", outlineWidth: 2 },
    },
    "filterAllowedOverrides strips structural keys in states while keeping visual keys and per-state {} tombstones",
  );
  assert.deepEqual(
    filteredFullClear.style?.states,
    {},
    "filterAllowedOverrides preserves full states {} clear tombstone",
  );

  results.push(
    "2. Component Master -> Instance inheritance & per-state overrides (inherit 3 states, partial hover merge, {} tombstone clear, filterAllowedOverrides)",
  );

  // ── 3. Reducer, Persistence, Undo/Redo & Copy/Paste Style ──────────────────
  const desktopAb = makeArtboard("ab-desk", "desktop", [
    {
      id: "btn-1",
      type: "button",
      name: "Primary CTA",
      content: { text: "Launch" },
      style: { background: "#4B57DB", foreground: "#FFFFFF", borderRadius: 6 },
    },
    {
      id: "btn-2",
      type: "button",
      name: "Secondary CTA",
      content: { text: "Docs" },
      style: { background: "#FFFFFF", foreground: "#111111", borderRadius: 6 },
    },
  ]);
  const mobileAb = makeArtboard("ab-mob", "mobile", [
    {
      id: "btn-1",
      type: "button",
      name: "Primary CTA",
      content: { text: "Launch" },
      style: {
        background: "#4B57DB",
        foreground: "#FFFFFF",
        borderRadius: 6,
        states: {
          hover: { background: "#3B47C8" },
          focus: { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
        },
      },
    },
  ]);

  let rState: CanvasReducerState = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [desktopAb, mobileAb],
    selection: {
      selectedItemIds: ["ab-desk"],
      activeItemId: "ab-desk",
      selectedNodeId: "btn-1",
      selectedNodeIds: ["btn-1"],
    },
  });

  // SET_INTERACTION_STATE updates activeInteractionState without pushing history
  const histLenBefore = rState.history.entries.length;
  rState = canvasReducer(rState, { type: "SET_INTERACTION_STATE", state: "hover" });
  assert.equal(rState.activeInteractionState, "hover", "SET_INTERACTION_STATE switches to hover");
  assert.equal(
    rState.history.entries.length,
    histLenBefore,
    "SET_INTERACTION_STATE pushes zero history entries",
  );

  // stripCanvasForPersistence strips activeInteractionState
  const persisted = stripCanvasForPersistence(rState);
  assert.equal(
    persisted.activeInteractionState,
    undefined,
    "stripCanvasForPersistence removes activeInteractionState",
  );
  assert.equal(
    "activeInteractionState" in persisted,
    false,
    "activeInteractionState key is absent from persisted canvas state",
  );

  // Changing selection resets activeInteractionState to "default"
  rState = canvasReducer(rState, {
    type: "SELECT_NODE",
    itemId: "ab-desk",
    nodeId: "btn-2",
  });
  assert.equal(
    rState.activeInteractionState,
    "default",
    "SELECT_NODE resets activeInteractionState to default",
  );

  rState = canvasReducer(rState, { type: "SET_INTERACTION_STATE", state: "active" });
  assert.equal(rState.activeInteractionState, "active", "activeInteractionState set to active");
  rState = canvasReducer(rState, { type: "SELECT_ITEM", itemId: "ab-mob" });
  assert.equal(
    rState.activeInteractionState,
    "default",
    "SELECT_ITEM resets activeInteractionState to default",
  );

  rState = canvasReducer(rState, { type: "SET_INTERACTION_STATE", state: "focus" });
  assert.equal(rState.activeInteractionState, "focus", "activeInteractionState set to focus");
  rState = canvasReducer(rState, { type: "DESELECT_ALL" });
  assert.equal(
    rState.activeInteractionState,
    "default",
    "DESELECT_ALL resets activeInteractionState to default",
  );

  // UPDATE_NODE_STYLE desktop per-state merge + Undo/Redo
  const getNode = (st: CanvasReducerState, itemId: string, nodeId: string): DesignNode => {
    const ab = st.items.find((i) => i.id === itemId) as ArtboardItem;
    const node = findDesignNodeById(ab.pageTree as DesignNode, nodeId);
    assert.ok(node, `node ${nodeId} exists in ${itemId}`);
    return node;
  };

  rState = canvasReducer(rState, { type: "PUSH_HISTORY", description: "Add hover fill" });
  rState = canvasReducer(rState, {
    type: "UPDATE_NODE_STYLE",
    itemId: "ab-desk",
    nodeId: "btn-1",
    style: { states: { hover: { background: "#3B47C8" } } },
  });
  assert.equal(
    getNode(rState, "ab-desk", "btn-1").style.states?.hover?.background,
    "#3B47C8",
    "desktop UPDATE_NODE_STYLE sets hover.background",
  );

  rState = canvasReducer(rState, { type: "PUSH_HISTORY", description: "Add focus ring" });
  rState = canvasReducer(rState, {
    type: "UPDATE_NODE_STYLE",
    itemId: "ab-desk",
    nodeId: "btn-1",
    style: {
      states: { focus: { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 } },
    },
  });
  assert.equal(
    getNode(rState, "ab-desk", "btn-1").style.states?.hover?.background,
    "#3B47C8",
    "desktop UPDATE_NODE_STYLE preserves sibling hover state when adding focus",
  );
  assert.equal(
    getNode(rState, "ab-desk", "btn-1").style.states?.focus?.outlineColor,
    "#4B57DB",
    "desktop UPDATE_NODE_STYLE writes focus state",
  );

  // Undo & Redo
  rState = canvasReducer(rState, { type: "UNDO" });
  assert.equal(
    getNode(rState, "ab-desk", "btn-1").style.states?.focus,
    undefined,
    "UNDO removes focus state",
  );
  assert.equal(
    getNode(rState, "ab-desk", "btn-1").style.states?.hover?.background,
    "#3B47C8",
    "UNDO keeps earlier hover state",
  );
  rState = canvasReducer(rState, { type: "REDO" });
  assert.equal(
    getNode(rState, "ab-desk", "btn-1").style.states?.focus?.outlineColor,
    "#4B57DB",
    "REDO restores focus state",
  );

  // Mobile UPDATE_NODE_STYLE stores responsiveOverrides.mobile.states & `{}` tombstones cleanly
  rState = canvasReducer(rState, { type: "PUSH_HISTORY", description: "Mobile hover override" });
  rState = canvasReducer(rState, {
    type: "UPDATE_NODE_STYLE",
    itemId: "ab-mob",
    nodeId: "btn-1",
    style: { states: { hover: { background: "#1E40AF" } } },
  });
  assert.equal(
    getNode(rState, "ab-mob", "btn-1").responsiveOverrides?.mobile?.states?.hover?.background,
    "#1E40AF",
    "mobile UPDATE_NODE_STYLE stores hover override in responsiveOverrides.mobile.states",
  );
  assert.equal(
    getNode(rState, "ab-mob", "btn-1").style.states?.hover?.background,
    "#3B47C8",
    "mobile UPDATE_NODE_STYLE leaves desktop style.states untouched",
  );

  rState = canvasReducer(rState, { type: "PUSH_HISTORY", description: "Clear mobile hover" });
  rState = canvasReducer(rState, {
    type: "UPDATE_NODE_STYLE",
    itemId: "ab-mob",
    nodeId: "btn-1",
    style: { states: { hover: {} } },
  });
  assert.deepEqual(
    getNode(rState, "ab-mob", "btn-1").responsiveOverrides?.mobile?.states?.hover,
    {},
    "mobile UPDATE_NODE_STYLE stores {} tombstone when clearing inherited desktop state",
  );
  rState = canvasReducer(rState, { type: "UNDO" });
  assert.equal(
    getNode(rState, "ab-mob", "btn-1").responsiveOverrides?.mobile?.states?.hover?.background,
    "#1E40AF",
    "UNDO restores mobile hover override before {} clear tombstone",
  );

  // extractCopyableDesignStyle deep-clones states + outline*
  const sourceCopyStyle: DesignNodeStyle = {
    background: "#4B57DB",
    outlineColor: "#4B57DB",
    outlineWidth: 2,
    outlineOffset: 3,
    states: {
      hover: { background: "#3B47C8", transform: { scale: { x: 1.03, y: 1.03 } } },
      focus: { outlineColor: "#0EA5E9", outlineWidth: 3, outlineOffset: 2 },
    },
  };
  const copiedStyle = extractCopyableDesignStyle(sourceCopyStyle);
  assert.ok(copiedStyle, "extractCopyableDesignStyle returns non-null copyable style");
  assert.equal(copiedStyle.outlineColor, "#4B57DB", "extractCopyableDesignStyle copies outlineColor");
  assert.equal(copiedStyle.outlineWidth, 2, "extractCopyableDesignStyle copies outlineWidth");
  assert.equal(copiedStyle.outlineOffset, 3, "extractCopyableDesignStyle copies outlineOffset");
  assert.deepEqual(copiedStyle.states, sourceCopyStyle.states, "extractCopyableDesignStyle copies states");
  copiedStyle.states!.hover!.background = "#000000";
  copiedStyle.states!.hover!.transform!.scale!.x = 5;
  assert.equal(
    sourceCopyStyle.states!.hover!.background,
    "#3B47C8",
    "extractCopyableDesignStyle deep-clones states (background isolated)",
  );
  assert.equal(
    sourceCopyStyle.states!.hover!.transform!.scale!.x,
    1.03,
    "extractCopyableDesignStyle deep-clones states (nested transform isolated)",
  );

  results.push(
    "3. Reducer, persistence, undo/redo & copy/paste style (SET_INTERACTION_STATE, selection reset, persistence strip, desktop+mobile merge/tombstone/undo/redo, deep-cloned copy)",
  );

  // ── 4. Live Design Variables in Interactive States ─────────────────────────
  const variableStore = createDefaultVariableStore();
  const stateOnlyBoundTree: DesignNode = {
    id: "var-root",
    type: "frame",
    name: "VarRoot",
    style: { width: "fill", direction: "column" },
    children: [
      {
        id: "var-hover-btn",
        type: "button",
        name: "TokenHoverButton",
        content: { text: "Subscribe" },
        style: {
          background: "#111827",
          foreground: "#FFFFFF",
          borderRadius: 6,
          // ZERO base tokenBindings — ONLY hover.tokenBindings.background!
          states: {
            hover: {
              tokenBindings: { background: "color-accent" },
            },
          },
        },
      },
    ],
  };

  assert.equal(
    treeUsesTokenBindings(stateOnlyBoundTree),
    true,
    "treeUsesTokenBindings returns true when the ONLY token binding is inside style.states.hover.tokenBindings",
  );

  const mobileStateOnlyBoundNode: DesignNode = {
    id: "var-mob-node",
    type: "frame",
    name: "MobileStateBound",
    style: { background: "#FFFFFF" },
    responsiveOverrides: {
      mobile: {
        states: {
          hover: { tokenBindings: { borderColor: "color-border" } },
        },
      },
    },
    children: [],
  };
  assert.equal(
    treeUsesTokenBindings(mobileStateOnlyBoundNode),
    true,
    "treeUsesTokenBindings returns true when the ONLY token binding is inside responsiveOverrides.mobile.states",
  );

  const collectedVarCss = collectTreeStateCss(stateOnlyBoundTree, { variableStore }).css;
  assert.ok(
    collectedVarCss.includes("var(--color-accent, #4B57DB)"),
    "collectTreeStateCss emits var(--color-accent, #4B57DB) for state-bound token",
  );

  const varHtmlDoc = designNodeToHTML(stateOnlyBoundTree, {
    outputMode: "document",
    variableStore,
  });
  assert.ok(
    varHtmlDoc.includes(":root {"),
    "HTML document export includes :root variable definitions when token is bound only in hover state",
  );
  assert.ok(
    varHtmlDoc.includes("--color-accent: #4B57DB;"),
    "HTML document export defines --color-accent inside :root",
  );
  assert.ok(
    varHtmlDoc.includes("var(--color-accent, #4B57DB)"),
    "HTML export emits var(--color-accent, #4B57DB) inside hover rule",
  );

  const varTsx = designNodeToTSX(stateOnlyBoundTree, { variableStore });
  assert.ok(
    varTsx.includes("hover:bg-[var(--color-accent,#4B57DB)]"),
    "TSX export emits hover:bg-[var(--color-accent,#4B57DB)] for state-bound token",
  );

  results.push(
    "4. Live Design Variables in interactive states (treeUsesTokenBindings, collectTreeStateCss, HTML :root + var(), TSX hover:bg-[var(...)])",
  );

  // ── 5. HTML Export, React + Tailwind TSX Export & MCP `patch_node` Parity ──
  // 5a. Plain tree without states -> zero state artifacts
  const plainTree: DesignNode = {
    id: "plain-root",
    type: "frame",
    name: "PlainPage",
    style: { display: "flex", flexDirection: "column", gap: 16, background: "#FAFAF8" },
    children: [
      {
        id: "plain-btn",
        type: "button",
        name: "PlainBtn",
        content: { text: "Static" },
        style: { background: "#111111", foreground: "#FFFFFF", borderRadius: 6 },
      },
    ],
  };
  const plainHtml = designNodeToHTML(plainTree);
  assert.ok(!plainHtml.includes("data-state-id"), "plain HTML emits zero data-state-id");
  assert.ok(!plainHtml.includes(":hover"), "plain HTML emits zero :hover rules");
  assert.ok(!plainHtml.includes(":focus-visible"), "plain HTML emits zero :focus-visible rules");
  assert.ok(!plainHtml.includes(":active"), "plain HTML emits zero :active rules");
  assert.ok(!plainHtml.includes("<style>"), "plain HTML emits zero extra <style>");

  const plainTsx = designNodeToTSX(plainTree, { componentName: "PlainComponent" });
  assert.ok(!plainTsx.includes("data-state-id"), "plain TSX emits zero data-state-id");
  assert.ok(!plainTsx.includes("hover:"), "plain TSX emits zero hover: classes");
  assert.ok(!plainTsx.includes("active:"), "plain TSX emits zero active: classes");
  assert.ok(!plainTsx.includes("focus-visible:"), "plain TSX emits zero focus-visible: classes");
  assert.ok(!plainTsx.includes("<style>"), "plain TSX emits zero extra <style>");

  // 5b. Simple interactive button (no textGradient, no OKLCh, no mobile override) -> TSX needs ZERO <style> fallback
  const simpleInteractiveTree: DesignNode = {
    id: "simple-root",
    type: "frame",
    name: "SimpleInteractive",
    style: { display: "flex", flexDirection: "column", gap: 12 },
    children: [
      {
        id: "simple-btn",
        type: "button",
        name: "SimpleBtn",
        content: { text: "Save" },
        style: {
          background: "#4B57DB",
          foreground: "#FFFFFF",
          borderRadius: 6,
          states: {
            hover: { background: "#3B47C8", shadow: "0 6px 16px rgba(75,87,219,0.25)" },
            active: { transform: { scale: { x: 0.97, y: 0.97 } } },
            focus: { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
          },
        },
      },
    ],
  };
  const simpleInteractiveTsx = designNodeToTSX(simpleInteractiveTree, {
    componentName: "SimpleInteractiveCard",
  });
  assert.ok(
    !simpleInteractiveTsx.includes("<style>"),
    "TSX emits zero <style> fallback when all interactive states compile cleanly to Tailwind classes",
  );
  assert.ok(simpleInteractiveTsx.includes("hover:"), "simple interactive TSX emits hover: utility");
  assert.ok(
    simpleInteractiveTsx.includes("focus-visible:"),
    "simple interactive TSX emits focus-visible: utility",
  );
  assert.ok(simpleInteractiveTsx.includes("active:"), "simple interactive TSX emits active: utility");
  assert.ok(
    simpleInteractiveTsx.includes("transition-all") && simpleInteractiveTsx.includes("duration-150"),
    "simple interactive TSX emits transition-all duration-150",
  );
  assert.ok(simpleInteractiveTsx.includes("cursor-pointer"), "simple interactive TSX emits cursor-pointer");

  // 5c. Full interactive tree: button + focus-styled frame + text with hover textGradient + divider + mobile hover override + OKLCh hover gradient
  const fullInteractiveTree: DesignNode = {
    id: "inter-root",
    type: "frame",
    name: "InteractiveShowcase",
    style: { display: "flex", flexDirection: "column", gap: 20, background: "#FAFAF8" },
    children: [
      {
        id: "inter-btn",
        type: "button",
        name: "PrimaryButton",
        content: { text: "Start Trial" },
        style: {
          background: "#4B57DB",
          foreground: "#FFFFFF",
          borderRadius: 8,
          states: {
            hover: {
              background: "#3B47C8",
              shadow: "0 8px 24px rgba(75, 87, 219, 0.3)",
            },
            active: {
              transform: { scale: { x: 0.96, y: 0.96 } },
            },
            focus: {
              outlineColor: "#4B57DB",
              outlineWidth: 2,
              outlineOffset: 2,
            },
          },
        },
        responsiveOverrides: {
          mobile: {
            states: {
              hover: { background: "#1E3A8A" },
            },
          },
        },
      },
      {
        id: "inter-card",
        type: "frame",
        name: "FocusableCard",
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 8,
          background: "#FFFFFF",
          borderColor: "#E5E5E0",
          borderWidth: 1,
          borderRadius: 10,
          states: {
            hover: {
              gradient: {
                type: "linear",
                angle: 135,
                interpolation: "oklch",
                stops: [
                  { color: "#EEF2FF", position: 0 },
                  { color: "#E0F2FE", position: 100 },
                ],
              },
            },
            focus: {
              outlineColor: "#4B57DB",
              outlineWidth: 2,
              outlineOffset: 3,
            },
          },
        },
        children: [
          {
            id: "inter-title",
            type: "text",
            name: "HoverGradientTitle",
            content: { text: "Interactive Design" },
            style: {
              fontSize: 28,
              fontWeight: 600,
              foreground: "#111111",
              states: {
                hover: {
                  textGradient: {
                    type: "linear",
                    angle: 90,
                    stops: [
                      { color: "#4B57DB", position: 0 },
                      { color: "#0EA5E9", position: 100 },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
      {
        id: "inter-divider",
        type: "divider",
        name: "AccentDivider",
        style: {
          borderColor: "#E5E5E0",
          borderWidth: 1,
          states: {
            hover: { borderColor: "#4B57DB" },
          },
        },
      },
    ],
  };

  // HTML checks
  const interHtml = designNodeToHTML(fullInteractiveTree);
  assert.ok(interHtml.includes('data-state-id="'), "HTML emits scoped data-state-id attributes");

  // tabindex="0" on focus-styled frame, NOT duplicated on <button>
  const buttonTagMatch = interHtml.match(/<button\b[^>]*>/);
  assert.ok(buttonTagMatch, "HTML renders <button> element");
  assert.ok(
    !buttonTagMatch[0].includes('tabindex="0"'),
    "HTML does not emit redundant tabindex=\"0\" on native <button>",
  );
  const tabIndexMatches = interHtml.match(/tabindex="0"/g) ?? [];
  assert.equal(
    tabIndexMatches.length,
    1,
    'HTML emits tabindex="0" exactly once (for the focus-styled frame)',
  );
  assert.ok(
    interHtml.includes('data-text-gradient="true"'),
    'HTML emits data-text-gradient="true" on text node with hover textGradient',
  );

  // Extract button's data-state-id and verify LVFHA order: :hover < :focus-visible < :active
  const btnStateIdMatch = buttonTagMatch[0].match(/data-state-id="([^"]+)"/);
  assert.ok(btnStateIdMatch, "HTML button carries data-state-id");
  const btnStateSelector = `[data-state-id="${btnStateIdMatch[1]}"]`;
  const styleBlockMatch = interHtml.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleBlockMatch, "HTML emits <style> block");
  const htmlCss = styleBlockMatch[1]!;

  const mobileMediaIdx = htmlCss.indexOf("@media (max-width: 767px)");
  assert.ok(mobileMediaIdx !== -1, "HTML emits mobile @media (max-width: 767px) state block");
  const desktopCssPart = htmlCss.slice(0, mobileMediaIdx);
  const mobileCssPart = htmlCss.slice(mobileMediaIdx);

  const hoverRuleIdx = desktopCssPart.indexOf(`${btnStateSelector}:hover`);
  const focusRuleIdx = desktopCssPart.indexOf(`${btnStateSelector}:focus-visible`);
  const activeRuleIdx = desktopCssPart.indexOf(`${btnStateSelector}:active`);
  assert.ok(
    hoverRuleIdx !== -1 && focusRuleIdx !== -1 && activeRuleIdx !== -1,
    "HTML emits :hover, :focus-visible, and :active rules for button",
  );
  assert.ok(
    hoverRuleIdx < focusRuleIdx && focusRuleIdx < activeRuleIdx,
    "HTML enforces LVFHA cascade order (:hover before :focus-visible before :active)",
  );
  assert.ok(
    mobileCssPart.includes(`${btnStateSelector}:hover`) &&
      mobileCssPart.includes("#1E3A8A !important;"),
    "HTML emits mobile hover override with !important inside @media after desktop rules",
  );
  assert.ok(
    htmlCss.includes("@media (prefers-reduced-motion: reduce)") &&
      htmlCss.includes("transition: none !important;"),
    "HTML emits prefers-reduced-motion: reduce guard",
  );

  // TSX checks
  const fullInteractiveTsx = designNodeToTSX(fullInteractiveTree, {
    componentName: "InteractiveShowcaseComponent",
  });
  assert.ok(fullInteractiveTsx.includes("hover:"), "TSX emits hover: classes");
  assert.ok(fullInteractiveTsx.includes("focus-visible:"), "TSX emits focus-visible: classes");
  assert.ok(fullInteractiveTsx.includes("active:"), "TSX emits active: classes");
  assert.ok(
    fullInteractiveTsx.includes("hover:![border-top-color:#4B57DB]"),
    "TSX emits divider hover:![border-top-color:#4B57DB] (important override over inline borderTop)",
  );
  assert.ok(
    fullInteractiveTsx.includes("transition-all") && fullInteractiveTsx.includes("duration-150"),
    "TSX emits transition-all and duration-150",
  );
  assert.ok(fullInteractiveTsx.includes("cursor-pointer"), "TSX emits cursor-pointer");
  const tsxTabIndexMatches = fullInteractiveTsx.match(/tabIndex=\{0\}/g) ?? [];
  assert.equal(
    tsxTabIndexMatches.length,
    1,
    "TSX emits tabIndex={0} exactly once (on focus-styled frame, not button)",
  );
  assert.ok(
    fullInteractiveTsx.includes('data-text-gradient="true"'),
    'TSX emits data-text-gradient="true" for hover textGradient text node',
  );
  assert.ok(
    fullInteractiveTsx.includes("<style>"),
    "TSX emits minimal scoped <style> fallback when hover textGradient / OKLCh / mobile state overrides exist",
  );
  assert.ok(
    fullInteractiveTsx.includes("in oklch") &&
      fullInteractiveTsx.includes('[data-text-gradient="true"]') &&
      fullInteractiveTsx.includes("@media (max-width: 767px)"),
    "TSX scoped <style> fallback includes OKLCh hover gradient, hover textGradient, and mobile @media override",
  );

  // Strict tsc --noEmit verification on BOTH simple & full interactive TSX outputs
  compileTsxStrict(simpleInteractiveTsx, "Simple interactive TSX");
  compileTsxStrict(fullInteractiveTsx, "Full interactive TSX (with scoped <style>)");

  // 5d. MCP applyCanvasAgentOperations patch_node parity
  const agentInitialState = {
    ...createEmptyCanvas(),
    items: [
      makeArtboard("ab-agent", "desktop", [
        {
          id: "agent-hero",
          type: "frame",
          name: "Hero",
          style: { width: "fill", direction: "column" },
          children: [
            {
              id: "agent-btn",
              type: "button",
              name: "AgentBtn",
              content: { text: "Deploy" },
              style: { background: "#111111", foreground: "#FFFFFF", borderRadius: 6 },
            },
          ],
        },
      ]),
    ],
  };

  // Merge desktop hover + focus without clobbering sibling state
  const op1 = applyCanvasAgentOperations(agentInitialState, [
    {
      type: "patch_node",
      itemId: "ab-agent",
      nodeId: "agent-btn",
      style: { states: { hover: { background: "#3B47C8" } } },
    },
    {
      type: "patch_node",
      itemId: "ab-agent",
      nodeId: "agent-btn",
      style: {
        states: {
          focus: { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
        },
      },
    },
  ]);
  assert.equal(op1.errors.length, 0, `patch_node desktop merge succeeds (errors: ${op1.errors.join("; ")})`);
  const agentNode1 = findDesignNodeById(
    (op1.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "agent-btn",
  )!;
  assert.equal(
    agentNode1.style.states?.hover?.background,
    "#3B47C8",
    "MCP patch_node keeps sibling hover state when patching focus",
  );
  assert.equal(
    agentNode1.style.states?.focus?.outlineColor,
    "#4B57DB",
    "MCP patch_node applies focus state",
  );

  // Patch mobile states without touching desktop, then clear mobile hover via null -> `{}` tombstone
  const op2 = applyCanvasAgentOperations(op1.state, [
    {
      type: "patch_node",
      itemId: "ab-agent",
      nodeId: "agent-btn",
      breakpoint: "mobile",
      style: { states: { hover: { background: "#1D4ED8" }, active: { opacity: 0.85 } } },
    },
  ]);
  assert.equal(op2.errors.length, 0, "patch_node mobile state merge succeeds");
  const agentNode2 = findDesignNodeById(
    (op2.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "agent-btn",
  )!;
  assert.equal(
    agentNode2.responsiveOverrides?.mobile?.states?.hover?.background,
    "#1D4ED8",
    "MCP patch_node writes mobile hover override",
  );
  assert.equal(
    agentNode2.responsiveOverrides?.mobile?.states?.active?.opacity,
    0.85,
    "MCP patch_node writes mobile active override",
  );
  assert.equal(
    agentNode2.style.states?.hover?.background,
    "#3B47C8",
    "MCP mobile patch_node leaves desktop hover untouched",
  );

  // Clear mobile hover via `null` -> preserves `{}` tombstone and keeps mobile active
  const op3 = applyCanvasAgentOperations(op2.state, [
    {
      type: "patch_node",
      itemId: "ab-agent",
      nodeId: "agent-btn",
      breakpoint: "mobile",
      style: { states: { hover: null } as unknown as Record<string, unknown> },
    },
  ]);
  assert.equal(op3.errors.length, 0, "patch_node mobile state null clear succeeds");
  const agentNode3 = findDesignNodeById(
    (op3.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "agent-btn",
  )!;
  assert.deepEqual(
    agentNode3.responsiveOverrides?.mobile?.states?.hover,
    {},
    "MCP patch_node clearing mobile hover with null stores {} tombstone over desktop hover",
  );
  assert.equal(
    agentNode3.responsiveOverrides?.mobile?.states?.active?.opacity,
    0.85,
    "MCP patch_node clearing mobile hover preserves sibling mobile active state",
  );

  // Clear desktop hover via `{}` (keeps focus), then clear all desktop states via `unsetStyleKeys: ["states"]` and via `states: null`
  const op4 = applyCanvasAgentOperations(op3.state, [
    {
      type: "patch_node",
      itemId: "ab-agent",
      nodeId: "agent-btn",
      style: { states: { hover: {} } },
    },
  ]);
  const agentNode4 = findDesignNodeById(
    (op4.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "agent-btn",
  )!;
  assert.equal(agentNode4.style.states?.hover, undefined, "MCP patch_node { hover: {} } clears desktop hover");
  assert.equal(
    agentNode4.style.states?.focus?.outlineColor,
    "#4B57DB",
    "MCP patch_node { hover: {} } preserves sibling desktop focus",
  );

  const op5a = applyCanvasAgentOperations(op4.state, [
    {
      type: "patch_node",
      itemId: "ab-agent",
      nodeId: "agent-btn",
      style: { states: null },
    },
  ]);
  const agentNode5a = findDesignNodeById(
    (op5a.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "agent-btn",
  )!;
  assert.equal(agentNode5a.style.states, undefined, "MCP patch_node { states: null } clears all desktop states");

  const op5b = applyCanvasAgentOperations(op4.state, [
    {
      type: "patch_node",
      itemId: "ab-agent",
      nodeId: "agent-btn",
      unsetStyleKeys: ["states"],
    },
  ]);
  const agentNode5b = findDesignNodeById(
    (op5b.state.items[0] as ArtboardItem).pageTree as DesignNode,
    "agent-btn",
  )!;
  assert.equal(
    agentNode5b.style.states,
    undefined,
    'MCP patch_node unsetStyleKeys: ["states"] clears all desktop states',
  );

  results.push(
    "5. HTML export, React + Tailwind TSX export (strict tsc --noEmit) & MCP patch_node parity",
  );

  // ── 6. Mounted DesignNodeInspector Interactive State Editing Contract ──────
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { CanvasContext } = await import("../lib/canvas/canvas-context");
  const { DesignNodeInspector } = await import(
    "../app/canvas-v1/components/inspector/DesignNodeInspector"
  );

  const inspectorArtboard = makeArtboard("insp-desk", "desktop", [
    {
      id: "insp-box",
      type: "frame",
      name: "Interactive Card",
      style: {
        width: 320,
        height: 160,
        background: "#FAFAF8",
        borderColor: "#E5E5E0",
        borderWidth: 1,
        borderRadius: 8,
      },
      children: [],
    },
  ]);

  let current: CanvasReducerState = createInitialReducerState({
    ...createEmptyCanvas(),
    viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
    items: [inspectorArtboard],
    selection: {
      selectedItemIds: ["insp-desk"],
      activeItemId: "insp-desk",
      selectedNodeId: "insp-box",
      selectedNodeIds: ["insp-box"],
    },
  });

  let historyPushes = 0;
  let dispatchRef: React.Dispatch<CanvasAction> = () => {};

  function InspectorHarness() {
    const [state, rawDispatch] = React.useReducer(
      canvasReducer as (s: CanvasReducerState, a: CanvasAction) => CanvasReducerState,
      current,
    );
    current = state;
    const dispatch = React.useCallback<React.Dispatch<CanvasAction>>(
      (action) => {
        if (action.type === "PUSH_HISTORY") historyPushes += 1;
        rawDispatch(action);
      },
      [rawDispatch],
    );
    dispatchRef = dispatch;

    const item = state.items.find((i) => i.id === "insp-desk") as ArtboardItem;
    const node = findDesignNodeById(item.pageTree as DesignNode, "insp-box")!;
    assert.ok(node, "inspected node exists");

    return React.createElement(
      CanvasContext.Provider,
      { value: { state, dispatch, canUndo: state.history.entries.length > 0, canRedo: false, agentPresence: null } },
      React.createElement(DesignNodeInspector, {
        artboard: item,
        nodes: [node],
        documentColors: [],
      }),
    );
  }

  const container = fakeDocument.createElement("div");
  fakeDocument.body.appendChild(container);
  const reactRoot = createRoot(container as unknown as globalThis.HTMLElement);
  await act(async () => reactRoot.render(React.createElement(InspectorHarness)));

  const fire = async (
    el: FakeElement,
    handler: "onChange" | "onClick" | "onBlur" | "onFocus",
    value = "",
  ) => {
    const targetObj = { value, checked: false, blur() {} };
    await act(async () => {
      (reactProps(el)[handler] as (e: unknown) => void)({
        ...noopEvent,
        target: targetObj,
        currentTarget: targetObj,
        nativeEvent: {},
      });
    });
  };

  const inspectedNode = () => {
    const ab = current.items.find((i) => i.id === "insp-desk") as ArtboardItem;
    return findDesignNodeById(ab.pageTree as DesignNode, "insp-box")!;
  };

  // 6a. StateSwitcherBar renders Default | Hover | Pressed | Focus tabs
  const stateBar = first(container, byAttr("data-inspector-state-bar", "true"));
  assert.ok(stateBar, 'StateSwitcherBar renders data-inspector-state-bar="true"');
  const tabs = all(stateBar, byAttr("data-state-tab"));
  assert.deepEqual(
    tabs.map((t) => ({ id: t.getAttribute("data-state-tab"), label: t.textContent })),
    [
      { id: "default", label: "Default" },
      { id: "hover", label: "Hover" },
      { id: "active", label: "Pressed" },
      { id: "focus", label: "Focus" },
    ],
    "StateSwitcherBar renders Default | Hover | Pressed | Focus tabs",
  );

  // 6b. In Default state, exact section order is preserved
  const defaultSectionOrder = all(container, byAttr("data-inspector-section")).map(
    (el) => el.getAttribute("data-inspector-section")!,
  );
  const expectedPrefix = ["Position", "Size", "Layout", "Appearance", "Fill", "Border"];
  assert.deepEqual(
    defaultSectionOrder.slice(0, expectedPrefix.length),
    expectedPrefix,
    `Default mode preserves exact frame section order (got ${defaultSectionOrder.join(", ")})`,
  );
  assert.equal(
    defaultSectionOrder.at(-1),
    "Selection colours",
    "Default mode keeps Selection colours last",
  );

  // 6c. Click Hover tab -> edit Fill colour -> writes node.style.states.hover.background only + defined indicator
  const hoverTab = first(container, byAttr("data-state-tab", "hover"));
  assert.ok(hoverTab, "Hover tab renders");
  await fire(hoverTab, "onClick");
  assert.equal(
    current.activeInteractionState,
    "hover",
    'clicking Hover tab sets activeInteractionState to "hover"',
  );
  assert.ok(
    first(container, byAttr("data-state-editing-strip", "hover")),
    "editing strip indicates Hover state",
  );

  const findByAriaLabel = (label: string, tag: string) =>
    first(
      container,
      (el) =>
        el.tagName === tag &&
        Object.keys(el).some((k) => k.startsWith("__reactProps$")) &&
        (el.getAttribute("aria-label") === label || reactProps(el)["aria-label"] === label),
    );

  const fillColorInput = findByAriaLabel("Fill colour", "INPUT");
  assert.ok(fillColorInput, "Fill colour input renders in Hover mode");
  await fire(fillColorInput, "onFocus", "3A46C7");
  await fire(findByAriaLabel("Fill colour", "INPUT")!, "onChange", "3A46C7");
  await fire(findByAriaLabel("Fill colour", "INPUT")!, "onBlur", "3A46C7");

  assert.equal(
    inspectedNode().style.states?.hover?.background,
    "#3A46C7",
    "editing Fill colour in Hover mode writes node.style.states.hover.background",
  );
  assert.equal(
    inspectedNode().style.background,
    "#FAFAF8",
    "editing Fill colour in Hover mode leaves base node.style.background untouched",
  );
  assert.ok(
    first(container, byAttr("data-state-defined", "hover")),
    "Hover tab displays defined-state indicator dot",
  );

  // 6d. Click Focus tab -> click "Add focus ring" -> writes outlineColor/Width/Offset to states.focus
  const focusTab = first(container, byAttr("data-state-tab", "focus"));
  assert.ok(focusTab, "Focus tab renders");
  await fire(focusTab, "onClick");
  assert.equal(
    current.activeInteractionState,
    "focus",
    'clicking Focus tab sets activeInteractionState to "focus"',
  );

  const addFocusRingBtn = first(
    container,
    (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Add focus ring",
  );
  assert.ok(addFocusRingBtn, '"Add focus ring" button renders in Focus state');
  await fire(addFocusRingBtn, "onClick");

  assert.deepEqual(
    inspectedNode().style.states?.focus,
    { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
    'clicking "Add focus ring" writes outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 into states.focus',
  );
  assert.ok(
    first(container, byAttr("data-state-defined", "focus")),
    "Focus tab displays defined-state indicator dot",
  );

  // 6e. Switch back to Hover -> click "Reset Hover state" -> clears states.hover in 1 undoable step, keeping states.focus
  await fire(first(container, byAttr("data-state-tab", "hover"))!, "onClick");
  assert.equal(current.activeInteractionState, "hover", "switched back to Hover tab");

  const resetHoverBtn = findByAriaLabel("Reset Hover state", "BUTTON");
  assert.ok(resetHoverBtn, '"Reset Hover state" button renders when Hover has overrides');
  const pushesBeforeReset = historyPushes;
  await fire(resetHoverBtn, "onClick");

  assert.equal(
    historyPushes - pushesBeforeReset,
    1,
    "Reset Hover state pushes exactly 1 undoable history entry",
  );
  assert.equal(
    inspectedNode().style.states?.hover,
    undefined,
    "Reset Hover state clears node.style.states.hover",
  );
  assert.deepEqual(
    inspectedNode().style.states?.focus,
    { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
    "Reset Hover state leaves node.style.states.focus intact",
  );
  assert.equal(
    first(container, byAttr("data-state-defined", "hover")),
    null,
    "Hover tab defined-state indicator clears after Reset Hover state",
  );

  // Verify 1 UNDO restores the Hover state cleanly
  await act(async () => {
    dispatchRef({ type: "UNDO" });
  });
  assert.equal(
    inspectedNode().style.states?.hover?.background,
    "#3A46C7",
    "1 UNDO after Reset Hover state restores states.hover.background",
  );

  await act(async () => reactRoot.unmount());

  results.push(
    "6. Mounted DesignNodeInspector interactive state editing (StateSwitcherBar, Default section order, Hover fill isolation, Add focus ring, 1-step undoable Reset Hover)",
  );

  // ── 7. Review Fix-Up Regression Guards ─────────────────────────────────────

  // 7a. UNSAFE_CSS_DECL_RE rejects unbalanced quotes in shadow, and designStyleToCSS rejects unsafe outlineColor & clamps outlineWidth/Offset
  const quoteSanitized = sanitizeInteractionStates({
    hover: {
      shadow: '0 4px 12px "unterminated',
      opacity: 0.9,
    },
  });
  assert.equal(
    quoteSanitized?.hover?.shadow,
    undefined,
    "UNSAFE_CSS_DECL_RE rejects unbalanced quotes in shadow",
  );
  assert.equal(quoteSanitized?.hover?.opacity, 0.9, "valid sibling key survives quote rejection");

  const unsafeCss = designStyleToCSS({
    outlineColor: "red; background: url(https://evil.test/x)",
    outlineWidth: 2,
  });
  assert.equal(
    unsafeCss.outline,
    undefined,
    "designStyleToCSS rejects unsafe outlineColor",
  );
  const clampedCss = designStyleToCSS({
    outlineColor: "#4B57DB",
    outlineWidth: 42,
    outlineOffset: 99,
  });
  assert.equal(
    clampedCss.outline,
    "16px solid #4B57DB",
    "designStyleToCSS clamps outlineWidth to 0..16",
  );
  assert.equal(
    clampedCss.outlineOffset,
    "32px",
    "designStyleToCSS clamps outlineOffset to -16..32",
  );

  // 7b. Base gradient + leftover background (and textGradient + leftover foreground): picking that solid color in a state keeps BOTH solid color and empty-stops sentinel
  const baseGradWithLeftoverBg: DesignNodeStyle = {
    background: "#111111",
    gradient: {
      type: "linear",
      angle: 90,
      stops: [
        { color: "#4B57DB", position: 0 },
        { color: "#0EA5E9", position: 100 },
      ],
    },
    foreground: "#222222",
    textGradient: {
      type: "linear",
      angle: 90,
      stops: [
        { color: "#4B57DB", position: 0 },
        { color: "#0EA5E9", position: 100 },
      ],
    },
  };
  const patchedGradBg = patchInteractionStateStyle(baseGradWithLeftoverBg, "hover", {
    background: "#111111",
  });
  assert.equal(
    patchedGradBg?.hover?.background,
    "#111111",
    "picking leftover base background over active base gradient retains hover.background",
  );
  assert.deepEqual(
    patchedGradBg?.hover?.gradient,
    { type: "linear", stops: [] },
    "picking leftover base background over active base gradient stores empty-stops gradient sentinel",
  );

  const patchedGradFg = patchInteractionStateStyle(baseGradWithLeftoverBg, "hover", {
    foreground: "#222222",
  });
  assert.equal(
    patchedGradFg?.hover?.foreground,
    "#222222",
    "picking leftover base foreground over active base textGradient retains hover.foreground",
  );
  assert.deepEqual(
    patchedGradFg?.hover?.textGradient,
    { type: "linear", stops: [] },
    "picking leftover base foreground over active base textGradient stores empty-stops textGradient sentinel",
  );

  // 7c. nodeNeedsInteractiveTabIndex for input, mobile-only focus, unsafe href; divider state CSS targets `${pseudoSelector} hr`
  const focusInputNode: DesignNode = {
    id: "focus-input",
    type: "input",
    name: "Toggle",
    content: { inputType: "toggle", checked: false },
    style: { states: { focus: { outlineColor: "#4B57DB", outlineWidth: 2 } } },
  };
  assert.equal(
    nodeNeedsInteractiveTabIndex(focusInputNode),
    true,
    "nodeNeedsInteractiveTabIndex returns true for input nodes (rendered as <div> in HTML export)",
  );

  const mobileOnlyFocusFrame: DesignNode = {
    id: "mob-focus-frame",
    type: "frame",
    name: "MobFocusCard",
    style: {},
    responsiveOverrides: {
      mobile: {
        states: { focus: { outlineColor: "#4B57DB", outlineWidth: 2 } },
      },
    },
  };
  assert.equal(
    nodeNeedsInteractiveTabIndex(mobileOnlyFocusFrame),
    true,
    "nodeNeedsInteractiveTabIndex returns true for mobile-only focus states",
  );

  const unsafeHrefText: DesignNode = {
    id: "unsafe-href-text",
    type: "text",
    name: "UnsafeLink",
    content: { text: "Click", href: "javascript:alert(1)" },
    style: { states: { focus: { outlineColor: "#4B57DB", outlineWidth: 2 } } },
  };
  assert.equal(
    nodeNeedsInteractiveTabIndex(unsafeHrefText),
    true,
    "nodeNeedsInteractiveTabIndex returns true for text nodes with unsafe href",
  );
  const safeHrefText: DesignNode = {
    ...unsafeHrefText,
    content: { text: "Click", href: "https://example.com" },
  };
  assert.equal(
    nodeNeedsInteractiveTabIndex(safeHrefText),
    false,
    "nodeNeedsInteractiveTabIndex returns false for text nodes with safe href",
  );

  const dividerStateTree: DesignNode = {
    id: "div-state-root",
    type: "divider",
    name: "Rule",
    style: {
      borderColor: "#E5E5E0",
      borderWidth: 1,
      states: {
        hover: { borderColor: "#4B57DB", borderWidth: 2, opacity: 0.85 },
      },
    },
  };
  const dividerStateCss = collectTreeStateCss(dividerStateTree).css;
  assert.ok(
    dividerStateCss.includes('[data-node-id="div-state-root"]:hover hr {') &&
      dividerStateCss.includes("border-top-color: #4B57DB !important;") &&
      dividerStateCss.includes("border-top-width: 2px !important;") &&
      dividerStateCss.includes("border-top-style: solid !important;"),
    "divider state CSS targets `${pseudoSelector} hr` with border-top-color / border-top-width / border-top-style",
  );
  assert.ok(
    dividerStateCss.includes('[data-node-id="div-state-root"]:hover { opacity: 0.85 !important; }'),
    "divider wrapper keeps non-border declarations (opacity) on `${pseudoSelector}`",
  );

  // 7d. isNonEmptyStateOverride({ tokenBindings: {} }) === true
  assert.equal(
    isNonEmptyStateOverride({ tokenBindings: {} }),
    true,
    "isNonEmptyStateOverride({ tokenBindings: {} }) returns true to preserve clear-all-bindings tombstone",
  );

  // 7e. Tailwind v4 transform clear emits BOTH `[transform:none]` and `scale-100`
  const transformClearTsx = designNodeToTSX(
    {
      id: "tf-btn",
      type: "button",
      name: "TfBtn",
      content: { text: "Press" },
      style: {
        background: "#111111",
        foreground: "#FFFFFF",
        states: {
          hover: { transform: { scale: { x: 1.05, y: 1.05 } } },
          active: { transform: {} },
        },
      },
    },
    { componentName: "TransformClearBtn" },
  );
  assert.ok(
    transformClearTsx.includes("active:[transform:none]") &&
      transformClearTsx.includes("active:scale-100"),
    "TSX transform clear in active state emits both active:[transform:none] and active:scale-100",
  );

  // 7f. Mounted DesignNodeInspector on Instance Child: editing Hover opacity does NOT snapshot Master's Hover background,
  // and resetting Hover opacity restores Master inheritance cleanly.
  const cardMaster: ComponentMaster = {
    id: "master-card-reg",
    name: "Card",
    category: "card",
    source: "user",
    version: 1,
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    tree: {
      id: "mc-root",
      type: "frame",
      name: "CardRoot",
      style: { display: "flex", flexDirection: "column", background: "#FFFFFF" },
      children: [
        {
          id: "mc-btn",
          type: "button",
          name: "Action",
          content: { text: "Go" },
          style: {
            background: "#4B57DB",
            foreground: "#FFFFFF",
            opacity: 1,
            states: {
              hover: { background: "#3B47C8" },
            },
          },
        },
      ],
    },
  };
  const instArtboard = makeArtboard("insp-inst", "desktop", [
    {
      id: "inst-1",
      type: "frame",
      name: "Card Instance",
      style: {},
      componentRef: {
        masterId: cardMaster.id,
        masterVersion: 1,
        overrides: {},
      },
    },
  ]);

  let instState: CanvasReducerState = createInitialReducerState({
    ...createEmptyCanvas(),
    viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
    components: [cardMaster],
    items: [instArtboard],
    selection: {
      selectedItemIds: ["insp-inst"],
      activeItemId: "insp-inst",
      selectedNodeId: "inst-1::mc-btn",
      selectedNodeIds: ["inst-1::mc-btn"],
    },
  });

  function InstanceInspectorHarness() {
    const [state, dispatch] = React.useReducer(
      canvasReducer as (s: CanvasReducerState, a: CanvasAction) => CanvasReducerState,
      instState,
    );
    instState = state;
    const item = state.items.find((i) => i.id === "insp-inst") as ArtboardItem;
    const resolvedTree = resolveTree(item.pageTree as DesignNode, state.components);
    const childNode = findDesignNodeById(resolvedTree, "inst-1::mc-btn")!;
    assert.ok(childNode, "resolved instance child exists");

    return React.createElement(
      CanvasContext.Provider,
      { value: { state, dispatch, canUndo: state.history.entries.length > 0, canRedo: false, agentPresence: null } },
      React.createElement(DesignNodeInspector, {
        artboard: item,
        nodes: [childNode],
        documentColors: [],
      }),
    );
  }

  const instContainer = fakeDocument.createElement("div");
  fakeDocument.body.appendChild(instContainer);
  const instRoot = createRoot(instContainer as unknown as globalThis.HTMLElement);
  await act(async () => instRoot.render(React.createElement(InstanceInspectorHarness)));

  const fireInst = async (
    el: FakeElement,
    handler: "onChange" | "onClick" | "onBlur" | "onFocus",
    value = "",
  ) => {
    const targetObj = { value, checked: false, blur() {} };
    await act(async () => {
      (reactProps(el)[handler] as (e: unknown) => void)({
        ...noopEvent,
        target: targetObj,
        currentTarget: targetObj,
        nativeEvent: {},
      });
    });
  };
  const findInstByAria = (label: string, tag: string) =>
    first(
      instContainer,
      (el) =>
        el.tagName === tag &&
        Object.keys(el).some((k) => k.startsWith("__reactProps$")) &&
        (el.getAttribute("aria-label") === label || reactProps(el)["aria-label"] === label),
    );
  const getStoredInstOverride = () => {
    const ab = instState.items.find((i) => i.id === "insp-inst") as ArtboardItem;
    const instNode = findDesignNodeById(ab.pageTree as DesignNode, "inst-1")!;
    return instNode.componentRef?.overrides["mc-btn"];
  };

  // Switch to Hover tab on instance child
  await fireInst(first(instContainer, byAttr("data-state-tab", "hover"))!, "onClick");
  assert.equal(instState.activeInteractionState, "hover", "instance inspector switched to hover");

  // Edit Opacity to 80% in Hover mode
  const opacityInput = findInstByAria("Opacity", "INPUT");
  assert.ok(opacityInput, "Opacity input renders in Hover mode for instance child");
  await fireInst(opacityInput, "onChange", "80");
  await fireInst(findInstByAria("Opacity", "INPUT")!, "onBlur", "80");

  assert.deepEqual(
    getStoredInstOverride()?.style?.states,
    { hover: { opacity: 0.8 } },
    "instance child editing Hover opacity stores ONLY { hover: { opacity: 0.8 } } without snapshotting Master's Hover background",
  );

  // Verify resolved instance child inherits BOTH Master's hover.background AND local hover.opacity
  const resolvedAfterEdit = findDesignNodeById(
    resolveTree(
      (instState.items.find((i) => i.id === "insp-inst") as ArtboardItem).pageTree as DesignNode,
      instState.components,
    ),
    "inst-1::mc-btn",
  )!;
  assert.equal(
    resolvedAfterEdit.style.states?.hover?.background,
    "#3B47C8",
    "resolved instance child still inherits Master hover.background",
  );
  assert.equal(
    resolvedAfterEdit.style.states?.hover?.opacity,
    0.8,
    "resolved instance child applies local hover.opacity",
  );

  // Master's Hover background is inherited, NOT locally overridden -> no Reset Fill override dot
  assert.equal(
    findInstByAria("Reset Fill override", "BUTTON"),
    null,
    "inherited Master Hover background does NOT show a local Reset Fill override dot",
  );

  // Click reset override dot for Opacity -> drops opacity override cleanly and restores full Master inheritance
  const resetOpacityBtn = findInstByAria("Reset Opacity override", "BUTTON");
  assert.ok(resetOpacityBtn, "Reset Opacity override dot renders for local Hover opacity override");
  await fireInst(resetOpacityBtn, "onClick");

  assert.equal(
    getStoredInstOverride(),
    undefined,
    "resetting Hover opacity drops the instance override entry cleanly instead of storing a {} tombstone",
  );
  const resolvedAfterReset = findDesignNodeById(
    resolveTree(
      (instState.items.find((i) => i.id === "insp-inst") as ArtboardItem).pageTree as DesignNode,
      instState.components,
    ),
    "inst-1::mc-btn",
  )!;
  assert.deepEqual(
    resolvedAfterReset.style.states?.hover,
    { background: "#3B47C8" },
    "after resetting Hover opacity, instance child cleanly inherits Master hover.background",
  );

  await act(async () => instRoot.unmount());

  results.push(
    "7. Review fix-up regression guards (quote/outline CSS sanitization, gradient+leftover solid retention, input/mobile/unsafe-href tabindex, divider hr CSS, tokenBindings {} tombstone, Tailwind v4 scale-100 clear, sparse instance child state inheritance & reset)",
  );

  // ── 8. PR #117 Review Regression Guards ──────────────────────────────────
  // 8a. [P1] Reducer must not crash on fixtures omitting `selection`
  const minimalFixtureState = {
    activeBreakpoint: "desktop",
    items: [],
  } as unknown as CanvasReducerState;
  const reducedMinimal = canvasReducer(minimalFixtureState, {
    type: "SET_ACTIVE_BREAKPOINT",
    breakpoint: "mobile",
  });
  assert.equal(
    reducedMinimal.activeBreakpoint,
    "mobile",
    "canvasReducer tolerates minimal state fixtures that omit selection",
  );
  assert.equal(
    "activeInteractionState" in reducedMinimal,
    false,
    "canvasReducer does not inject activeInteractionState when selection is absent/unchanged",
  );

  // 8b. [P2] Mobile Hover override (or cleared Hover revert) must NOT suppress inherited Pressed (:active)
  const mobileHoverInheritedActiveNode: DesignNode = {
    id: "f2-btn",
    type: "button",
    name: "MobileHoverPressedBtn",
    content: { text: "Press me" },
    style: {
      background: "#111827",
      foreground: "#FFFFFF",
      states: {
        active: { background: "#DC2626" },
      },
    },
    responsiveOverrides: {
      mobile: {
        states: {
          hover: { background: "#16A34A" },
        },
      },
    },
  };
  const f2Html = designNodeToHTML(mobileHoverInheritedActiveNode, { outputMode: "fragment" });
  const f2MediaIdx = f2Html.indexOf("@media (max-width: 767px)");
  assert.ok(f2MediaIdx !== -1, "HTML emits mobile @media block for mobile hover + inherited active");
  const f2MobileCss = f2Html.slice(f2MediaIdx);
  const f2HoverIdx = f2MobileCss.indexOf(":hover");
  const f2ActiveIdx = f2MobileCss.indexOf(":active");
  assert.ok(
    f2HoverIdx !== -1 &&
      f2ActiveIdx !== -1 &&
      f2HoverIdx < f2ActiveIdx &&
      f2MobileCss.includes("#16A34A !important;") &&
      f2MobileCss.includes("#DC2626 !important;"),
    "HTML mobile @media emits :hover (#16A34A) BEFORE inherited :active (#DC2626) so Pressed wins",
  );

  const f2Tsx = designNodeToTSX(mobileHoverInheritedActiveNode, {
    componentName: "MobileHoverPressedBtn",
  });
  const f2TsxMediaIdx = f2Tsx.indexOf("@media (max-width: 767px)");
  assert.ok(f2TsxMediaIdx !== -1, "TSX emits mobile @media block inside <style>");
  const f2TsxMobileCss = f2Tsx.slice(f2TsxMediaIdx);
  const f2TsxHoverIdx = f2TsxMobileCss.indexOf(":hover");
  const f2TsxActiveIdx = f2TsxMobileCss.indexOf(":active");
  assert.ok(
    f2TsxHoverIdx !== -1 &&
      f2TsxActiveIdx !== -1 &&
      f2TsxHoverIdx < f2TsxActiveIdx &&
      f2TsxMobileCss.includes("#16A34A !important;") &&
      f2TsxMobileCss.includes("#DC2626 !important;"),
    "TSX mobile @media emits both :hover and inherited :active in LVFHA order",
  );
  compileTsxStrict(f2Tsx, "Finding 2 TSX (mobile hover + inherited active)");

  const clearedHoverInheritedActiveNode: DesignNode = {
    id: "f2-clear-btn",
    type: "button",
    name: "ClearedHoverPressedBtn",
    content: { text: "Clear hover" },
    style: {
      background: "#111827",
      foreground: "#FFFFFF",
      states: {
        hover: { background: "#2563EB" },
        active: { background: "#DC2626" },
      },
    },
    responsiveOverrides: {
      mobile: {
        states: {
          hover: {},
        },
      },
    },
  };
  const f2ClearHtml = designNodeToHTML(clearedHoverInheritedActiveNode, { outputMode: "fragment" });
  const f2ClearMobileCss = f2ClearHtml.slice(f2ClearHtml.indexOf("@media (max-width: 767px)"));
  assert.ok(
    f2ClearMobileCss.indexOf(":hover") !== -1 &&
      f2ClearMobileCss.indexOf(":active") !== -1 &&
      f2ClearMobileCss.indexOf(":hover") < f2ClearMobileCss.indexOf(":active") &&
      f2ClearMobileCss.includes("#DC2626 !important;"),
    "HTML mobile @media also re-emits inherited :active after a cleared :hover revert",
  );

  // 8c. [P2] Tailwind layered `!important` utility must not beat TSX mobile state fallback
  const defaultGrad: GradientValue = {
    type: "linear",
    angle: 135,
    stops: [
      { color: "#EF4444", position: 0 },
      { color: "#3B82F6", position: 100 },
    ],
  };
  const f3Node: DesignNode = {
    id: "f3-btn",
    type: "button",
    name: "GradientMobileHoverBtn",
    content: { text: "Grad Hover" },
    style: {
      gradient: defaultGrad,
      foreground: "#FFFFFF",
      states: {
        hover: { background: "#2563EB" },
      },
    },
    responsiveOverrides: {
      mobile: {
        states: {
          hover: { background: "#16A34A" },
        },
      },
    },
  };
  const f3Tsx = designNodeToTSX(f3Node, { componentName: "GradientMobileHoverBtn" });
  assert.ok(
    f3Tsx.includes("hover:!bg-[#2563EB]"),
    "TSX emits Tailwind hover:!bg-[#2563EB] over inline gradient",
  );
  assert.ok(
    f3Tsx.includes("@layer utilities {") && f3Tsx.includes("@media (max-width: 767px)"),
    "TSX places mobile state fallback inside `@layer utilities` so it shares Tailwind's cascade layer",
  );
  const f3FallbackMatch = f3Tsx.match(/\.(sos-state-[a-z0-9-]+)\.\1:hover \{([^}]+)\}/);
  assert.ok(
    f3FallbackMatch &&
      f3FallbackMatch[2]!.includes("background-image: none !important;") &&
      f3FallbackMatch[2]!.includes("background-color: #16A34A !important;"),
    "TSX mobile fallback uses double-class (0,3,0) specificity inside @layer utilities to override desktop hover:!bg-[#2563EB] (0,2,0)",
  );
  const f3ClassMatch = f3Tsx.match(/className="([^"]+)"/);
  assert.ok(f3ClassMatch, "Finding 3 TSX emits className");
  const tailwindCompiler = await compileTailwind('@import "tailwindcss";', {
    loadStylesheet: async () => {
      const tailwindCssPath = requireFromHere.resolve("tailwindcss/index.css");
      return {
        path: tailwindCssPath,
        base: dirname(tailwindCssPath),
        content: readFileSync(tailwindCssPath, "utf8"),
      };
    },
  });
  const compiledF3TwCss = tailwindCompiler.build(f3ClassMatch[1]!.split(/\s+/));
  assert.ok(
    compiledF3TwCss.includes("@layer utilities") &&
      compiledF3TwCss.includes("background-color: #2563EB !important;"),
    "Verified with tailwindcss compiler: hover:!bg-[#2563EB] lives in @layer utilities at (0,2,0)",
  );
  compileTsxStrict(f3Tsx, "Finding 3 TSX (layered mobile override)");

  // 8d. [P2] Mobile Default gradient must NOT hide inherited solid Hover / Pressed states
  const f4Node: DesignNode = {
    id: "f4-btn",
    type: "button",
    name: "MobileDefaultGradSolidStateBtn",
    content: { text: "Mobile Grad" },
    style: {
      background: "#111111",
      foreground: "#FFFFFF",
      states: {
        hover: { background: "#2563EB" },
        active: { background: "#DC2626" },
      },
    },
    responsiveOverrides: {
      mobile: {
        gradient: defaultGrad,
      },
    },
  };
  const f4Html = designNodeToHTML(f4Node, { outputMode: "fragment" });
  const f4HtmlMediaIdx = f4Html.lastIndexOf("@media (max-width: 767px)");
  assert.ok(f4HtmlMediaIdx !== -1, "HTML emits @media block for inherited solid states over mobile Default gradient");
  const f4HtmlMobileCss = f4Html.slice(f4HtmlMediaIdx);
  const f4HoverRule = f4HtmlMobileCss.match(/\[data-state-id="[^"]+"\]:hover \{([^}]+)\}/);
  const f4ActiveRule = f4HtmlMobileCss.match(/\[data-state-id="[^"]+"\]:active \{([^}]+)\}/);
  assert.ok(
    f4HoverRule?.[1]?.includes("background-image: none !important;") &&
      f4HoverRule[1].includes("background-color: #2563EB !important;"),
    "HTML mobile @media :hover clears mobile Default gradient (`background-image: none !important;`)",
  );
  assert.ok(
    f4ActiveRule?.[1]?.includes("background-image: none !important;") &&
      f4ActiveRule[1].includes("background-color: #DC2626 !important;"),
    "HTML mobile @media :active clears mobile Default gradient (`background-image: none !important;`)",
  );

  const f4Tsx = designNodeToTSX(f4Node, { componentName: "MobileDefaultGradSolidStateBtn" });
  assert.ok(f4Tsx.includes("<style>"), "TSX emits <style> fallback when mobile Default adds gradient under inherited solid states");
  const f4TsxMobileCss = f4Tsx.slice(f4Tsx.indexOf("@media (max-width: 767px)"));
  const f4TsxHover = f4TsxMobileCss.match(/\.(sos-state-[a-z0-9-]+)\.\1:hover \{([^}]+)\}/);
  const f4TsxActive = f4TsxMobileCss.match(/\.(sos-state-[a-z0-9-]+)\.\1:active \{([^}]+)\}/);
  assert.ok(
    f4TsxHover?.[2]?.includes("background-image: none !important;") &&
      f4TsxHover[2].includes("background-color: #2563EB !important;") &&
      f4TsxActive?.[2]?.includes("background-image: none !important;") &&
      f4TsxActive[2].includes("background-color: #DC2626 !important;"),
    "TSX mobile @media clears mobile Default gradient during both inherited Hover and Pressed",
  );
  compileTsxStrict(f4Tsx, "Finding 4 TSX (mobile Default gradient + inherited solid states)");

  // 8e. [P2] Resetting Hover on mobile preserves Default gradient instead of emitting background-image: none
  const f5Node: DesignNode = {
    id: "f5-btn",
    type: "button",
    name: "ResetHoverPreservesDefaultGradBtn",
    content: { text: "Reset Hover" },
    style: {
      gradient: defaultGrad,
      foreground: "#FFFFFF",
      states: {
        hover: { background: "#2563EB" },
      },
    },
    responsiveOverrides: {
      mobile: {
        states: {
          hover: {},
        },
      },
    },
  };
  const f5Html = designNodeToHTML(f5Node, { outputMode: "fragment" });
  const f5MobileCss = f5Html.slice(f5Html.indexOf("@media (max-width: 767px)"));
  const f5HoverRule = f5MobileCss.match(/\[data-state-id="[^"]+"\]:hover \{([^}]+)\}/);
  assert.ok(f5HoverRule, "HTML emits mobile :hover revert rule");
  assert.ok(
    f5HoverRule[1]!.includes("background: linear-gradient(135deg, #EF4444 0%, #3B82F6 100%) !important;"),
    "HTML mobile :hover reset restores Default gradient",
  );
  assert.ok(
    !f5HoverRule[1]!.includes("background-image: none"),
    "HTML mobile :hover reset does NOT emit `background-image: none` that would wipe out Default gradient",
  );

  const f5Tsx = designNodeToTSX(f5Node, { componentName: "ResetHoverPreservesDefaultGradBtn" });
  const f5TsxMobileCss = f5Tsx.slice(f5Tsx.indexOf("@media (max-width: 767px)"));
  const f5TsxHoverRule = f5TsxMobileCss.match(/\.(sos-state-[a-z0-9-]+)\.\1:hover \{([^}]+)\}/);
  assert.ok(
    f5TsxHoverRule &&
      f5TsxHoverRule[2]!.includes("background: linear-gradient(135deg, #EF4444 0%, #3B82F6 100%) !important;") &&
      !f5TsxHoverRule[2]!.includes("background-image: none"),
    "TSX mobile :hover reset restores Default gradient inside @layer utilities without background-image: none",
  );
  compileTsxStrict(f5Tsx, "Finding 5 TSX (cleared mobile hover preserves Default gradient)");

  // Reverse check for 8e: Default solid, desktop Hover gradient, mobile Hover cleared -> restores solid color cleanly
  const f5SolidDefaultNode: DesignNode = {
    id: "f5-solid-btn",
    type: "button",
    name: "ResetGradHoverPreservesSolidBtn",
    content: { text: "Solid Reset" },
    style: {
      background: "#112233",
      foreground: "#FFFFFF",
      states: {
        hover: { gradient: defaultGrad },
      },
    },
    responsiveOverrides: {
      mobile: {
        states: {
          hover: {},
        },
      },
    },
  };
  const f5SolidHtml = designNodeToHTML(f5SolidDefaultNode, { outputMode: "fragment" });
  const f5SolidHover = f5SolidHtml
    .slice(f5SolidHtml.indexOf("@media (max-width: 767px)"))
    .match(/\[data-state-id="[^"]+"\]:hover \{([^}]+)\}/)?.[1];
  assert.ok(
    f5SolidHover &&
      f5SolidHover.includes("background: none !important;") &&
      f5SolidHover.includes("background-color: #112233 !important;") &&
      f5SolidHover.indexOf("background: none") < f5SolidHover.indexOf("background-color: #112233"),
    "Mobile reset of desktop gradient Hover emits `background: none !important;` BEFORE `background-color: #112233 !important;`",
  );

  results.push(
    "8. PR #117 review regression guards (optional selection in canvasReducer, mobile hover+active cascade, @layer utilities TSX specificity over hover:! utilities, mobile Default gradient vs inherited solid states, mobile Hover reset preserving Default gradient)",
  );

  console.log("Interactive states proof passed:");
  for (const line of results) {
    console.log(`  ✓ ${line}`);
  }
}

main().catch((err) => {
  console.error("Interactive states proof FAILED:", err);
  process.exit(1);
});
