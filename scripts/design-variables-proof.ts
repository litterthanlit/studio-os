/**
 * Proof gate — Live Design Variables (Tokens, Modes, Sanitization, CSS/HTML/TSX Export, Merge & UI).
 *
 * Verifies:
 * 1. Variable Store, Modes & Taste Sync (`lib/canvas/design-variables.ts`):
 *    - `createDefaultVariableStore` creates Light + Dark modes and all 15 default tokens
 *      (8 colors, 4 spacing, 3 radius).
 *    - `resolveVariableValue` switches cleanly between Light and Dark mode values.
 *    - `variablesToCssVars` emits `--color-*`, `--space-*` (`px`), `--radius-*` (`px`) for active mode.
 *    - `syncVariableStoreFromTaste` updates core color/spacing values while preserving custom tokens.
 *    - `buildVariableCssBlocks` emits `:root { ... }` and `[data-theme="dark"] { ... }`.
 * 2. Defense-in-Depth Sanitization:
 *    - `sanitizeDesignVariableStore` strips malicious CSS var names, rejects unsafe color strings,
 *      and clamps out-of-range numeric values (`-10 -> 0`, `9999 -> 512`).
 *    - `sanitizeTokenBindings` drops unknown keys and unsafe variable IDs.
 *    - `validateAndNormalizeDesignTree` preserves valid `tokenBindings` and strips malformed ones.
 * 3. CSS Resolution & Backwards Compatibility (`designStyleToCSS`):
 *    - Bound `background`, `foreground`, `borderColor`, `borderRadius`, `gap`, `padding` emit
 *      `var(--..., fallback)`.
 *    - When `background` is bound AND `gradient` is active, `gradient` wins cleanly.
 *    - Without `tokenBindings` (or without `variableStore`), output is 100% identical to before.
 * 4. State, Reducer, Content Hash & 3-Way Merge:
 *    - `meaningfulCanvasPersistPayload` / `hashCanvasPersistState` stays identical when `variables`
 *      is absent and changes when `variables` is added, edited, or switched to another mode.
 *    - `canvasReducer` handles `SET_VARIABLE_STORE`, `SET_ACTIVE_VARIABLE_MODE`,
 *      `UPSERT_DESIGN_VARIABLE` (create + update), and `DELETE_DESIGN_VARIABLE`.
 *    - `mergeCanvasStates` keeps both a concurrent local custom token and a remote color edit.
 * 5. HTML, TSX & `tokens.css` Export Parity:
 *    - `designNodeToHTML` with `variableStore` injects `:root` + `[data-theme="dark"]` blocks on
 *      bound trees and emits zero variable blocks on unbound trees.
 *    - `designNodeToTSX` with `variableStore` emits `bg-[var(--color-accent)]`,
 *      `text-[var(--color-text)]`, `border-[var(--color-border)]`, `rounded-[var(--radius-md)]`,
 *      `gap-[var(--space-md)]`, `p-[var(--space-lg)]`; without `variableStore` stays byte-identical.
 *    - `buildTokensCss` and `buildTailwindTokensJs` emit custom tokens and Dark mode overrides.
 * 6. UI Surface & Design System Hygiene:
 *    - `renderToStaticMarkup` checks for `InspectorLayerRow` (bound token chip + Detach + leading
 *      swatch) and `TokenBindPopover` (`Bind Radius token` trigger).
 *    - Source checks for `EditorLeftPanel.tsx`, `VariablesPanel.tsx`, `ComposeDocumentViewV6.tsx`,
 *      and zero `rounded-lg` / `rounded-xl` / `backdrop-blur` in `VariablesPanel.tsx` and
 *      `TokenBindPopover.tsx`.
 *
 * Run: npm run proof:design-variables
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile as compileTailwind } from "tailwindcss";

import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import { resolveEffectiveStyle } from "../lib/canvas/breakpoint-override";
import {
  hashCanvasPersistState,
  meaningfulCanvasPersistPayload,
} from "../lib/canvas/canvas-content-hash";
import { computeMemoizedPersistInputs } from "../lib/canvas/canvas-context";
import { prepareCanvasDocumentSave } from "../lib/canvas/canvas-document";
import { mergeCanvasStates } from "../lib/canvas/canvas-merge";
import {
  canvasReducer,
  createInitialReducerState,
} from "../lib/canvas/canvas-reducer";
import { decideConvexSaveAfterStateChange } from "../lib/canvas/canvas-save-policy";
import type { DesignNode, DesignNodeStyle } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import {
  buildTailwindTokensJs,
  buildTokensCss,
} from "../lib/canvas/design-tokens-export";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import {
  buildVariableCssBlocks,
  createDefaultVariableStore,
  formatVariableCssRef,
  isSafeVariableColor,
  resolveVariableValue,
  sanitizeDesignVariableStore,
  sanitizeTokenBindings,
  syncVariableStoreFromTaste,
  variablesToCssVars,
  type DesignVariable,
  type DesignVariableStore,
} from "../lib/canvas/design-variables";
import { rebaseHistoryStack } from "../lib/canvas/history";
import { inputShellStyle, toggleTrackStyle } from "../lib/canvas/node-content-style";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import { createEmptyCanvas, type ArtboardItem } from "../lib/canvas/unified-canvas-state";
import type { TasteProfile } from "../types/taste-profile";
import { InspectorLayerRow } from "../app/canvas-v1/components/inspector/InspectorLayerRow";
import { TokenBindPopover } from "../app/canvas-v1/components/inspector/TokenBindPopover";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const requireFromHere = createRequire(import.meta.url);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function main() {
  const results: string[] = [];

  // ── 1. Variable Store, Modes & Taste Sync ──────────────────────────────────
  const defaultStore = createDefaultVariableStore();
  assert.deepEqual(
    defaultStore.modes.map((m) => ({ id: m.id, name: m.name })),
    [
      { id: "light", name: "Light" },
      { id: "dark", name: "Dark" },
    ],
    "createDefaultVariableStore creates Light and Dark modes",
  );
  assert.equal(defaultStore.activeModeId, "light", "default activeModeId is light");
  assert.equal(defaultStore.variables.length, 15, "default store contains all 15 core tokens");

  const colorCount = defaultStore.variables.filter((v) => v.scope === "color").length;
  const spacingCount = defaultStore.variables.filter((v) => v.scope === "spacing").length;
  const radiusCount = defaultStore.variables.filter((v) => v.scope === "radius").length;
  assert.equal(colorCount, 8, "default store has 8 color tokens");
  assert.equal(spacingCount, 4, "default store has 4 spacing tokens");
  assert.equal(radiusCount, 3, "default store has 3 radius tokens");

  assert.equal(
    resolveVariableValue(defaultStore, "color-background"),
    "#FAFAF8",
    "resolveVariableValue resolves Light mode color-background to #FAFAF8",
  );
  assert.equal(
    resolveVariableValue(defaultStore, "color-background", "dark"),
    "#111114",
    "resolveVariableValue resolves Dark mode color-background to #111114",
  );

  const darkActiveStore: DesignVariableStore = {
    ...defaultStore,
    activeModeId: "dark",
  };
  assert.equal(
    resolveVariableValue(darkActiveStore, "color-background"),
    "#111114",
    "resolveVariableValue respects store.activeModeId when modeId is omitted",
  );

  const lightCssVars = variablesToCssVars(defaultStore);
  assert.equal(lightCssVars["--color-background"], "#FAFAF8", "variablesToCssVars emits --color-background in light mode");
  assert.equal(lightCssVars["--color-accent"], "#4B57DB", "variablesToCssVars emits --color-accent");
  assert.equal(lightCssVars["--space-md"], "16px", "variablesToCssVars emits --space-md with px unit");
  assert.equal(lightCssVars["--radius-md"], "10px", "variablesToCssVars emits --radius-md with px unit");

  const darkCssVars = variablesToCssVars(darkActiveStore);
  assert.equal(darkCssVars["--color-background"], "#111114", "variablesToCssVars switches to dark mode values");
  assert.equal(darkCssVars["--color-text"], "#F4F4F6", "variablesToCssVars emits dark text color");

  const customToken: DesignVariable = {
    id: "color-brand-ink",
    name: "Brand Ink",
    cssVar: "--color-brand-ink",
    type: "color",
    scope: "color",
    values: { light: "#1C2434", dark: "#D7E1F5" },
  };
  const storeWithCustom: DesignVariableStore = {
    ...defaultStore,
    variables: [...defaultStore.variables, customToken],
  };

  const updatedTokens = defaultDesignTokens();
  updatedTokens.colors.accent = "#D946EF";
  updatedTokens.spacing.unit = 10;

  const tasteStub = {
    colorBehavior: {
      mode: "light",
      palette: "neutral-plus-accent",
      accentStrategy: "single-pop",
      saturation: "moderate",
      temperature: "warm",
      suggestedColors: {
        background: "#F7F4EF",
        surface: "#FFFDF9",
        text: "#18181B",
        accent: "#E11D48",
      },
    },
  } as unknown as TasteProfile;

  const syncedStore = syncVariableStoreFromTaste(storeWithCustom, updatedTokens, tasteStub);
  assert.equal(
    resolveVariableValue(syncedStore, "color-background", "light"),
    "#F7F4EF",
    "syncVariableStoreFromTaste updates core background from taste",
  );
  assert.equal(
    resolveVariableValue(syncedStore, "color-accent", "light"),
    "#E11D48",
    "syncVariableStoreFromTaste updates core accent from taste",
  );
  assert.equal(
    resolveVariableValue(syncedStore, "space-md", "light"),
    20,
    "syncVariableStoreFromTaste updates core spacing from tokens unit (10 * 2 = 20)",
  );
  assert.equal(
    resolveVariableValue(syncedStore, "color-background", "dark"),
    "#111114",
    "syncVariableStoreFromTaste preserves non-active dark mode value",
  );
  const preservedCustom = syncedStore.variables.find((v) => v.id === "color-brand-ink");
  assert.deepEqual(
    preservedCustom,
    customToken,
    "syncVariableStoreFromTaste preserves user-created custom variables untouched",
  );

  const cssBlocks = buildVariableCssBlocks(defaultStore);
  assert.ok(cssBlocks.includes(":root {\n"), "buildVariableCssBlocks emits :root block");
  assert.ok(
    cssBlocks.includes("  --color-background: #FAFAF8;"),
    "buildVariableCssBlocks writes light values in :root",
  );
  assert.ok(
    cssBlocks.includes('[data-theme="dark"] {\n'),
    'buildVariableCssBlocks emits [data-theme="dark"] block',
  );
  assert.ok(
    cssBlocks.includes("  --color-background: #111114;"),
    'buildVariableCssBlocks writes dark values in [data-theme="dark"]',
  );

  results.push("1. Variable Store, Modes & Taste Sync (15 defaults, Light/Dark switching, custom token preservation, CSS blocks)");

  // ── 2. Defense-in-Depth Sanitization ───────────────────────────────────────
  const hostileStoreInput = {
    modes: [
      { id: "light", name: "Light" },
      { id: "dark", name: "Dark" },
      { id: "bad;mode", name: "Injected Mode" },
    ],
    activeModeId: "nonexistent",
    variables: [
      {
        id: "bad-css-var",
        name: "Evil Var",
        cssVar: "--x; background:url(evil)",
        type: "color",
        scope: "color",
        values: { light: "#111111" },
      },
      {
        id: "unsafe-url-color",
        name: "Evil URL Color",
        cssVar: "--color-evil-url",
        type: "color",
        scope: "color",
        values: { light: "url(javascript:alert(1))", dark: "expression(alert(1))" },
      },
      {
        id: "mixed-color",
        name: "Mixed Color",
        cssVar: "--color-mixed",
        type: "color",
        scope: "color",
        values: { light: "#224466", dark: "expression(alert(2))" },
      },
      {
        id: "clamped-space",
        name: "Clamped Space",
        cssVar: "--space-clamped",
        type: "number",
        scope: "spacing",
        values: { light: -10, dark: 9999 },
      },
    ],
  };

  const sanitizedStore = sanitizeDesignVariableStore(hostileStoreInput);
  assert.ok(sanitizedStore, "sanitizeDesignVariableStore returns a valid cleaned store");
  assert.deepEqual(
    sanitizedStore.modes.map((m) => m.id),
    ["light", "dark"],
    "sanitizeDesignVariableStore strips invalid mode IDs",
  );
  assert.equal(sanitizedStore.activeModeId, "light", "sanitizeDesignVariableStore falls back activeModeId to first valid mode");
  assert.equal(
    sanitizedStore.variables.find((v) => v.id === "bad-css-var"),
    undefined,
    "sanitizeDesignVariableStore rejects malicious cssVar names",
  );
  assert.equal(
    sanitizedStore.variables.find((v) => v.id === "unsafe-url-color"),
    undefined,
    "sanitizeDesignVariableStore rejects variables with only unsafe color values (url/expression)",
  );
  const mixedColorVar = sanitizedStore.variables.find((v) => v.id === "mixed-color");
  assert.ok(mixedColorVar, "sanitizeDesignVariableStore keeps variable with at least one safe color");
  assert.equal(mixedColorVar.values.light, "#224466", "safe light color survives");
  assert.equal(mixedColorVar.values.dark, undefined, "unsafe expression() dark color is stripped");

  const clampedSpaceVar = sanitizedStore.variables.find((v) => v.id === "clamped-space");
  assert.ok(clampedSpaceVar, "clamped numeric variable survives sanitization");
  assert.equal(clampedSpaceVar.values.light, 0, "negative numeric token clamps -10 -> 0");
  assert.equal(clampedSpaceVar.values.dark, 512, "oversized numeric token clamps 9999 -> 512");

  const cleanedBindings = sanitizeTokenBindings({
    background: "color-accent",
    borderRadius: "radius-md",
    unknownKey: "color-text",
    fontSize: "space-sm",
    foreground: "evil; background:url(x)",
    gap: "../bad/id",
    padding: 42,
  });
  assert.deepEqual(
    cleanedBindings,
    { background: "color-accent", borderRadius: "radius-md" },
    "sanitizeTokenBindings keeps valid bindable keys/IDs and drops unknown keys and unsafe IDs",
  );
  assert.equal(
    sanitizeTokenBindings({ unknownKey: "x", background: "bad;id" }),
    undefined,
    "sanitizeTokenBindings returns undefined when nothing valid remains",
  );

  const treeWithBindings: DesignNode = {
    id: "root",
    type: "frame",
    name: "Root",
    style: { width: "fill" },
    children: [
      {
        id: "valid-bound",
        type: "frame",
        name: "Valid Card",
        style: {
          width: 300,
          background: "#4B57DB",
          tokenBindings: {
            background: "color-accent",
            borderRadius: "radius-md",
            ...({
              bogusKey: "color-text",
              foreground: "evil;alert(1)",
            } as Record<string, string>),
          },
        },
        children: [],
      },
      {
        id: "all-bad-bound",
        type: "frame",
        name: "Malformed Card",
        style: {
          width: 300,
          tokenBindings: {
            ...({
              unknownProp: "color-text",
              background: "bad;id()",
            } as Record<string, string>),
          },
        },
        children: [],
      },
    ],
  };

  const validated = validateAndNormalizeDesignTree(treeWithBindings);
  assert.equal(validated.ok, true, "validateAndNormalizeDesignTree accepts tree with tokenBindings");
  assert.deepEqual(
    validated.tree.children?.[0]?.style.tokenBindings,
    { background: "color-accent", borderRadius: "radius-md" },
    "validateAndNormalizeDesignTree preserves valid tokenBindings and strips malformed keys/values",
  );
  assert.equal(
    validated.tree.children?.[1]?.style.tokenBindings,
    undefined,
    "validateAndNormalizeDesignTree deletes tokenBindings when all entries are malformed",
  );

  results.push("2. Defense-in-Depth Sanitization (store sanitizer, number clamping, tokenBindings sanitizer, tree validator)");

  // ── 3. CSS Resolution & Backwards Compatibility (`designStyleToCSS`) ───────
  const allBoundStyle: DesignNodeStyle = {
    display: "flex",
    flexDirection: "column",
    background: "#FFFFFF",
    foreground: "#111111",
    borderColor: "#E5E5E0",
    borderWidth: 1,
    borderRadius: 10,
    gap: 16,
    padding: { top: 24, right: 24, bottom: 24, left: 24 },
    tokenBindings: {
      background: "color-accent",
      foreground: "color-text",
      borderColor: "color-border",
      borderRadius: "radius-md",
      gap: "space-md",
      padding: "space-lg",
    },
  };

  const boundCss = designStyleToCSS(allBoundStyle, { variableStore: defaultStore });
  assert.equal(boundCss.backgroundColor, "var(--color-accent, #4B57DB)", "bound background emits var(--color-accent, fallback)");
  assert.equal(boundCss.color, "var(--color-text, #111111)", "bound foreground emits var(--color-text, fallback)");
  assert.equal(boundCss.borderColor, "var(--color-border, #E5E5E0)", "bound borderColor emits var(--color-border, fallback)");
  assert.equal(boundCss.borderRadius, "var(--radius-md, 10px)", "bound borderRadius emits var(--radius-md, fallback)");
  assert.equal(boundCss.gap, "var(--space-md, 16px)", "bound gap emits var(--space-md, fallback)");
  assert.equal(boundCss.padding, "var(--space-lg, 24px)", "bound padding emits var(--space-lg, fallback)");
  assert.equal(boundCss.paddingTop, undefined, "bound padding clears longhand paddingTop");
  assert.equal(boundCss.paddingLeft, undefined, "bound padding clears longhand paddingLeft");

  const gradientAndBoundBgStyle: DesignNodeStyle = {
    background: "#FFFFFF",
    gradient: {
      type: "linear",
      angle: 135,
      stops: [
        { color: "#4B57DB", position: 0 },
        { color: "#0EA5E9", position: 100 },
      ],
    },
    tokenBindings: {
      background: "color-accent",
    },
  };
  const gradientBoundCss = designStyleToCSS(gradientAndBoundBgStyle, { variableStore: defaultStore });
  assert.equal(
    gradientBoundCss.background,
    "linear-gradient(135deg, #4B57DB 0%, #0EA5E9 100%)",
    "active gradient wins cleanly on background",
  );
  assert.equal(
    gradientBoundCss.backgroundColor,
    "#FFFFFF",
    "bound background token does not overwrite backgroundColor while gradient is active",
  );

  const unboundStyle: DesignNodeStyle = {
    display: "flex",
    flexDirection: "column",
    background: "#FFFFFF",
    foreground: "#111111",
    borderColor: "#E5E5E0",
    borderWidth: 1,
    borderRadius: 10,
    gap: 16,
    padding: { top: 24, right: 24, bottom: 24, left: 24 },
  };
  assert.deepEqual(
    designStyleToCSS(unboundStyle, { variableStore: defaultStore }),
    designStyleToCSS(unboundStyle),
    "designStyleToCSS without tokenBindings is 100% identical with or without variableStore",
  );
  assert.deepEqual(
    designStyleToCSS(allBoundStyle),
    designStyleToCSS(unboundStyle),
    "designStyleToCSS without variableStore is 100% identical even when tokenBindings exist",
  );

  results.push("3. CSS Resolution & Backwards Compatibility (all 6 bindable props, gradient precedence, zero-drift fallback)");

  // ── 4. State, Reducer, Content Hash & 3-Way Merge ──────────────────────────
  const canvasWithoutVars = createEmptyCanvas();
  const canvasExplicitUndefinedVars = { ...createEmptyCanvas(), variables: undefined };
  assert.deepEqual(
    meaningfulCanvasPersistPayload(canvasWithoutVars),
    meaningfulCanvasPersistPayload(canvasExplicitUndefinedVars),
    "meaningfulCanvasPersistPayload is identical when variables is omitted vs undefined",
  );
  assert.equal(
    hashCanvasPersistState(canvasWithoutVars),
    hashCanvasPersistState(canvasExplicitUndefinedVars),
    "hashCanvasPersistState is 100% identical when variables is absent",
  );

  const canvasWithVars = { ...createEmptyCanvas(), variables: clone(defaultStore) };
  const hashNoVars = hashCanvasPersistState(canvasWithoutVars);
  const hashWithVars = hashCanvasPersistState(canvasWithVars);
  assert.notEqual(hashWithVars, hashNoVars, "hash changes when variables store is added");

  const canvasWithEditedToken = clone(canvasWithVars);
  const accentToEdit = canvasWithEditedToken.variables!.variables.find((v) => v.id === "color-accent")!;
  accentToEdit.values.light = "#FF3366";
  const hashEditedToken = hashCanvasPersistState(canvasWithEditedToken);
  assert.notEqual(hashEditedToken, hashWithVars, "hash changes when a token value changes");

  const canvasWithDarkMode = clone(canvasWithVars);
  canvasWithDarkMode.variables!.activeModeId = "dark";
  const hashDarkMode = hashCanvasPersistState(canvasWithDarkMode);
  assert.notEqual(hashDarkMode, hashWithVars, "hash changes when activeModeId changes");

  // Reducer actions
  let reducerState = createInitialReducerState(createEmptyCanvas());
  reducerState = canvasReducer(reducerState, {
    type: "SET_VARIABLE_STORE",
    store: defaultStore,
  });
  assert.equal(reducerState.variables?.variables.length, 15, "SET_VARIABLE_STORE installs sanitized variable store");

  reducerState = canvasReducer(reducerState, {
    type: "SET_ACTIVE_VARIABLE_MODE",
    modeId: "dark",
  });
  assert.equal(reducerState.variables?.activeModeId, "dark", "SET_ACTIVE_VARIABLE_MODE switches activeModeId to dark");

  const createdVar: DesignVariable = {
    id: "color-brand-gold",
    name: "Brand Gold",
    cssVar: "--color-brand-gold",
    type: "color",
    scope: "color",
    values: { light: "#D97706", dark: "#F59E0B" },
  };
  reducerState = canvasReducer(reducerState, {
    type: "UPSERT_DESIGN_VARIABLE",
    variable: createdVar,
  });
  assert.equal(reducerState.variables?.variables.length, 16, "UPSERT_DESIGN_VARIABLE creates a new custom token");
  assert.equal(
    resolveVariableValue(reducerState.variables, "color-brand-gold", "light"),
    "#D97706",
    "UPSERT_DESIGN_VARIABLE stores new token value",
  );

  const updatedVar: DesignVariable = {
    ...createdVar,
    name: "Brand Amber",
    values: { light: "#B45309", dark: "#FBBF24" },
  };
  reducerState = canvasReducer(reducerState, {
    type: "UPSERT_DESIGN_VARIABLE",
    variable: updatedVar,
  });
  assert.equal(reducerState.variables?.variables.length, 16, "UPSERT_DESIGN_VARIABLE updates existing token without duplicating");
  assert.equal(
    reducerState.variables?.variables.find((v) => v.id === "color-brand-gold")?.name,
    "Brand Amber",
    "UPSERT_DESIGN_VARIABLE updates token name",
  );
  assert.equal(
    resolveVariableValue(reducerState.variables, "color-brand-gold", "light"),
    "#B45309",
    "UPSERT_DESIGN_VARIABLE updates token value",
  );

  reducerState = canvasReducer(reducerState, {
    type: "DELETE_DESIGN_VARIABLE",
    variableId: "color-brand-gold",
  });
  assert.equal(reducerState.variables?.variables.length, 15, "DELETE_DESIGN_VARIABLE removes token by id");
  assert.equal(
    reducerState.variables?.variables.find((v) => v.id === "color-brand-gold"),
    undefined,
    "deleted variable is no longer present",
  );

  // 3-way merge: concurrent local custom token + remote core color edit
  const baseCanvas = { ...createEmptyCanvas(), variables: clone(defaultStore) };
  const localCanvas = clone(baseCanvas);
  localCanvas.variables!.variables.push(customToken);

  const remoteCanvas = clone(baseCanvas);
  const remoteAccent = remoteCanvas.variables!.variables.find((v) => v.id === "color-accent")!;
  remoteAccent.values.light = "#0EA5E9";

  const merged = mergeCanvasStates({
    base: baseCanvas,
    local: localCanvas,
    remote: remoteCanvas,
  });
  assert.equal(merged.conflicts.length, 0, "concurrent variable edits produce zero conflicts");
  assert.ok(merged.localChangesKept >= 1, "mergeCanvasStates counts preserved local variable addition");
  assert.equal(
    resolveVariableValue(merged.state.variables, "color-accent", "light"),
    "#0EA5E9",
    "3-way merge takes remote color edit",
  );
  assert.deepEqual(
    merged.state.variables?.variables.find((v) => v.id === "color-brand-ink"),
    customToken,
    "3-way merge preserves local custom token concurrently",
  );

  results.push("4. State, Reducer, Content Hash & 3-Way Merge (hash parity, 4 reducer actions, concurrent token merge)");

  // ── 5. HTML, TSX & `tokens.css` Export Parity ──────────────────────────────
  const boundExportTree: DesignNode = {
    id: "export-root",
    type: "frame",
    name: "Card",
    style: {
      display: "flex",
      flexDirection: "column",
      background: "#4B57DB",
      foreground: "#111111",
      borderColor: "#E5E5E0",
      borderWidth: 1,
      borderRadius: 10,
      gap: 16,
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
      tokenBindings: {
        background: "color-accent",
        foreground: "color-text",
        borderColor: "color-border",
        borderRadius: "radius-md",
        gap: "space-md",
        padding: "space-lg",
      },
    },
    children: [
      {
        id: "export-title",
        type: "text",
        name: "Title",
        content: { text: "Live Tokens" },
        style: {
          foreground: "#111111",
          fontSize: 24,
          tokenBindings: { foreground: "color-text" },
        },
      },
    ],
  };

  const unboundExportTree: DesignNode = {
    id: "unbound-root",
    type: "frame",
    name: "Plain Card",
    style: {
      display: "flex",
      flexDirection: "column",
      background: "#4B57DB",
      foreground: "#111111",
      borderColor: "#E5E5E0",
      borderWidth: 1,
      borderRadius: 10,
      gap: 16,
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
    },
    children: [
      {
        id: "unbound-title",
        type: "text",
        name: "Title",
        content: { text: "Static Tokens" },
        style: { foreground: "#111111", fontSize: 24 },
      },
    ],
  };

  const boundHtml = designNodeToHTML(boundExportTree, { variableStore: defaultStore });
  const boundScopeMatch = boundHtml.match(/data-vars="([^"]+)"/);
  assert.ok(boundScopeMatch, "HTML fragment export stamps data-vars scope attribute on root");
  const boundScope = boundScopeMatch[1]!;
  assert.ok(!boundHtml.includes(":root {"), "HTML fragment export does not emit global :root block");
  assert.ok(
    boundHtml.includes(`[data-vars="${boundScope}"] {`),
    "HTML fragment export scopes active mode block to fragment root",
  );
  assert.ok(
    boundHtml.includes(`[data-vars="${boundScope}"][data-theme="dark"], [data-theme="dark"] [data-vars="${boundScope}"] {`),
    "HTML fragment export scopes secondary Dark mode block to fragment root",
  );
  assert.ok(
    boundHtml.includes("var(--color-accent, #4B57DB)"),
    "HTML export emits var(--color-accent, #4B57DB)",
  );
  assert.ok(
    boundHtml.includes("var(--radius-md, 10px)"),
    "HTML export emits var(--radius-md, 10px)",
  );

  const boundHtmlDoc = designNodeToHTML(boundExportTree, {
    outputMode: "document",
    variableStore: defaultStore,
  });
  assert.ok(boundHtmlDoc.includes(":root {"), "HTML document export emits :root block for bound tree");
  assert.ok(
    boundHtmlDoc.includes('[data-theme="dark"] {'),
    'HTML document export emits [data-theme="dark"] block for bound tree',
  );
  assert.ok(!boundHtmlDoc.includes("data-vars="), "HTML document export does not emit data-vars attribute");

  const unboundHtml = designNodeToHTML(unboundExportTree, { variableStore: defaultStore });
  assert.ok(!unboundHtml.includes(":root {"), "HTML export emits zero :root variable blocks for unbound tree");
  assert.ok(!unboundHtml.includes("data-vars="), "HTML export emits zero data-vars attributes for unbound tree");
  assert.ok(!unboundHtml.includes('[data-theme="dark"]'), "HTML export emits zero dark theme blocks for unbound tree");
  assert.ok(!unboundHtml.includes("var(--"), "HTML export emits zero var(--) refs for unbound tree");

  const boundTsx = designNodeToTSX(boundExportTree, { variableStore: defaultStore });
  assert.ok(
    boundTsx.includes("bg-[var(--color-accent,#4B57DB)]"),
    "TSX export emits bg-[var(--color-accent,#4B57DB)]",
  );
  assert.ok(
    boundTsx.includes("text-[var(--color-text,#111111)]"),
    "TSX export emits text-[var(--color-text,#111111)]",
  );
  assert.ok(
    boundTsx.includes("border-[var(--color-border,#E5E5E0)]"),
    "TSX export emits border-[var(--color-border,#E5E5E0)]",
  );
  assert.ok(
    boundTsx.includes("rounded-[var(--radius-md,10px)]"),
    "TSX export emits rounded-[var(--radius-md,10px)]",
  );
  assert.ok(
    boundTsx.includes("gap-[var(--space-md,16px)]"),
    "TSX export emits gap-[var(--space-md,16px)]",
  );
  assert.ok(
    boundTsx.includes("p-[var(--space-lg,24px)]"),
    "TSX export emits p-[var(--space-lg,24px)]",
  );

  const tsxBoundWithoutStore = designNodeToTSX(boundExportTree);
  const tsxUnboundWithoutStore = designNodeToTSX({
    ...boundExportTree,
    style: { ...boundExportTree.style, tokenBindings: undefined },
    children: [
      {
        ...boundExportTree.children![0]!,
        style: { ...boundExportTree.children![0]!.style, tokenBindings: undefined },
      },
    ],
  });
  assert.equal(
    tsxBoundWithoutStore,
    tsxUnboundWithoutStore,
    "designNodeToTSX without variableStore is byte-identical to unbound output",
  );
  assert.equal(
    designNodeToTSX(unboundExportTree, { variableStore: defaultStore }),
    designNodeToTSX(unboundExportTree),
    "designNodeToTSX on unbound tree is byte-identical with or without variableStore",
  );

  const tokensCss = buildTokensCss({ variableStore: storeWithCustom });
  assert.ok(tokensCss.includes("--color-brand-ink: #1C2434;"), "buildTokensCss emits custom token in :root");
  assert.ok(tokensCss.includes('[data-theme="dark"] {'), 'buildTokensCss emits [data-theme="dark"] block');
  assert.ok(tokensCss.includes("--color-brand-ink: #D7E1F5;"), "buildTokensCss emits Dark mode override for custom token");
  assert.ok(tokensCss.includes("--color-background: #111114;"), "buildTokensCss emits Dark mode override for core token");

  const tailwindJs = buildTailwindTokensJs({ variableStore: storeWithCustom });
  assert.ok(tailwindJs.includes('"brand-ink": "var(--color-brand-ink)"'), "buildTailwindTokensJs emits custom color token var()");
  assert.ok(tailwindJs.includes('"accent": "var(--color-accent)"'), "buildTailwindTokensJs emits core color token var()");
  assert.ok(tailwindJs.includes('"md": "var(--radius-md)"'), "buildTailwindTokensJs emits radius token var()");
  assert.ok(tailwindJs.includes('"lg": "var(--space-lg)"'), "buildTailwindTokensJs emits spacing token var()");

  results.push("5. HTML, TSX & tokens.css Export Parity (HTML blocks, TSX arbitrary var utilities, tokens.css + tailwind.tokens.js)");

  // ── 6. UI Surface & Design System Hygiene ──────────────────────────────────
  const layerRowHtml = renderToStaticMarkup(
    React.createElement(InspectorLayerRow, {
      label: "Fill",
      color: "#4B57DB",
      boundToken: {
        id: "color-accent",
        name: "Accent",
        cssVar: "--color-accent",
        resolvedValue: "#4B57DB",
      },
      onBindToken: () => {},
      onChange: () => {},
      onHexRevert: () => {},
      onHexStart: () => {},
      onCommit: () => {},
    }),
  );
  assert.ok(layerRowHtml.includes('data-bound-token="color-accent"'), "InspectorLayerRow renders data-bound-token attribute");
  assert.ok(layerRowHtml.includes(">Accent<"), "InspectorLayerRow renders bound token name");
  assert.ok(layerRowHtml.includes('aria-label="Detach Fill token"'), 'InspectorLayerRow renders aria-label="Detach Fill token"');
  assert.ok(layerRowHtml.includes("data-field-leading"), "InspectorLayerRow preserves data-field-leading swatch");

  const tokenBindHtml = renderToStaticMarkup(
    React.createElement(TokenBindPopover, {
      label: "Radius",
      tokens: [
        { id: "radius-sm", name: "Radius SM", cssVar: "--radius-sm", resolvedValue: 4 },
        { id: "radius-md", name: "Radius MD", cssVar: "--radius-md", resolvedValue: 10 },
      ],
      boundTokenId: "radius-md",
      onBind: () => {},
    }),
  );
  assert.ok(tokenBindHtml.includes('aria-label="Bind Radius token"'), 'TokenBindPopover renders aria-label="Bind Radius token" trigger');
  assert.ok(tokenBindHtml.includes('data-bound-token="radius-md"'), "TokenBindPopover marks active bound token on trigger");

  const editorLeftPanelSrc = read("app/canvas-v1/components/EditorLeftPanel.tsx");
  const variablesPanelSrc = read("app/canvas-v1/components/VariablesPanel.tsx");
  const tokenBindPopoverSrc = read("app/canvas-v1/components/inspector/TokenBindPopover.tsx");
  const composeViewSrc = read("app/canvas-v1/components/ComposeDocumentViewV6.tsx");

  assert.ok(
    editorLeftPanelSrc.includes('"tokens"') &&
      editorLeftPanelSrc.includes('label: "Layers"') &&
      editorLeftPanelSrc.includes('label: "Sources"') &&
      editorLeftPanelSrc.includes('label: "Tokens"') &&
      editorLeftPanelSrc.includes("<VariablesPanel"),
    'EditorLeftPanel.tsx exposes "tokens" tab (Layers | Sources | Tokens) and renders VariablesPanel',
  );
  assert.ok(
    variablesPanelSrc.includes("SET_ACTIVE_VARIABLE_MODE") &&
      variablesPanelSrc.includes("syncVariableStoreFromTaste"),
    "VariablesPanel.tsx dispatches SET_ACTIVE_VARIABLE_MODE and uses syncVariableStoreFromTaste",
  );
  assert.ok(
    composeViewSrc.includes("variablesToCssVars"),
    "ComposeDocumentViewV6.tsx injects variablesToCssVars",
  );

  for (const [label, src] of [
    ["VariablesPanel.tsx", variablesPanelSrc],
    ["TokenBindPopover.tsx", tokenBindPopoverSrc],
  ] as const) {
    assert.ok(!/\brounded-(?:lg|xl)\b/.test(src), `${label} has zero rounded-lg / rounded-xl`);
    assert.ok(!/backdrop-blur/.test(src), `${label} has zero backdrop-blur`);
  }

  results.push("6. UI Surface & Design System Hygiene (renderToStaticMarkup + source & token-hygiene checks)");

  // ── 7. Review Fix-Up Regression Gates ──────────────────────────────────────

  // 7a. Undo / Redo + Remote Rebase on state.variables
  let historyState = createInitialReducerState({
    ...createEmptyCanvas(),
    variables: clone(defaultStore),
  });
  assert.equal(historyState.variables?.activeModeId, "light", "initial variable mode is light");
  historyState = canvasReducer(historyState, {
    type: "PUSH_HISTORY",
    description: "Switched token mode",
  });
  historyState = canvasReducer(historyState, {
    type: "SET_ACTIVE_VARIABLE_MODE",
    modeId: "dark",
  });
  assert.equal(historyState.variables?.activeModeId, "dark", "mode switched to dark");

  const rebasedStack = rebaseHistoryStack(historyState.history, {
    baseItems: historyState.items,
    remoteItems: historyState.items,
    baseComponents: historyState.components,
    remoteComponents: historyState.components,
    baseVariables: clone(defaultStore),
    remoteVariables: (() => {
      const remoteVars = clone(defaultStore);
      remoteVars.variables.find((v) => v.id === "color-accent")!.values.light = "#06B6D4";
      return remoteVars;
    })(),
  });
  assert.equal(
    resolveVariableValue(rebasedStack.entries[0]?.variablesBefore, "color-accent", "light"),
    "#06B6D4",
    "rebaseHistoryStack rebases entry.variablesBefore with remote variable edits",
  );

  historyState = canvasReducer(historyState, { type: "UNDO" });
  assert.equal(historyState.variables?.activeModeId, "light", "UNDO restores activeModeId === light");
  historyState = canvasReducer(historyState, { type: "REDO" });
  assert.equal(historyState.variables?.activeModeId, "dark", "REDO restores activeModeId === dark");

  // 7b. CSS Injection / XSS Hardening & [data-theme="light"] consistency
  assert.equal(isSafeVariableColor("rgba(75, 87, 219, 0.5)"), true, "isSafeVariableColor accepts balanced rgba()");
  assert.equal(isSafeVariableColor("red); background:url(evil)"), false, "isSafeVariableColor rejects unmatched closing paren");
  assert.equal(isSafeVariableColor("data:text/html,<script>alert(1)</script>"), false, "isSafeVariableColor rejects data: URI");
  assert.equal(isSafeVariableColor("#fff\n; background: red"), false, "isSafeVariableColor rejects newline injection");

  const unsanitizedHostileStore = {
    modes: [
      { id: "light", name: "Light" },
      { id: 'dark"] { } </style><script>alert(1)</script>', name: "Evil Mode" },
    ],
    activeModeId: "light",
    variables: [
      {
        id: "color-injected",
        name: "Injected",
        cssVar: "--color-injected",
        type: "color",
        scope: "color",
        values: {
          light: "red); background:url(evil)",
          'dark"] { } </style><script>alert(1)</script>': "#000000",
        },
      },
      {
        id: "color-safe",
        name: "Safe",
        cssVar: "--color-safe",
        type: "color",
        scope: "color",
        values: { light: "#112233" },
      },
    ],
  } as unknown as DesignVariableStore;

  const hostileBlocks = buildVariableCssBlocks(unsanitizedHostileStore);
  assert.ok(!hostileBlocks.includes("</style>"), "buildVariableCssBlocks emits ZERO </style>");
  assert.ok(!hostileBlocks.includes("<script>"), "buildVariableCssBlocks emits ZERO <script>");
  assert.ok(!hostileBlocks.includes("url("), "buildVariableCssBlocks emits ZERO url(");
  assert.ok(hostileBlocks.includes("--color-safe: #112233;"), "buildVariableCssBlocks preserves safe variables");

  const hostileCssVars = variablesToCssVars(unsanitizedHostileStore);
  assert.equal(hostileCssVars["--color-injected"], undefined, "variablesToCssVars drops unsanitized hostile color");
  assert.equal(hostileCssVars["--color-safe"], "#112233", "variablesToCssVars retains safe color");

  const safeVar = defaultStore.variables.find((v) => v.id === "color-accent")!;
  assert.equal(
    formatVariableCssRef(safeVar, "red); background:url(evil)"),
    "var(--color-accent)",
    "formatVariableCssRef strips hostile fallback with unmatched paren",
  );
  assert.equal(
    formatVariableCssRef({ ...safeVar, cssVar: "--bad;color:red" }, "#fff"),
    "",
    "formatVariableCssRef rejects invalid cssVar",
  );

  const darkActiveBlocks = buildVariableCssBlocks(darkActiveStore);
  assert.ok(
    darkActiveBlocks.includes('[data-theme="light"] {\n'),
    'buildVariableCssBlocks emits [data-theme="light"] when Dark is active',
  );
  assert.ok(
    !darkActiveBlocks.includes('[data-mode="light"]'),
    'buildVariableCssBlocks never emits [data-mode="light"]',
  );

  // 7c. TSX rgba(...) fallback, divider borderColor in TSX & HTML, focus/error & padding-bound inputs
  const rgbaStore = clone(defaultStore);
  rgbaStore.variables.find((v) => v.id === "color-accent")!.values.light = "rgba(75, 87, 219, 0.5)";

  const rgbaAndDividerTree: DesignNode = {
    id: "rgba-root",
    type: "frame",
    name: "Root",
    style: {
      background: "rgba(75, 87, 219, 0.5)",
      tokenBindings: { background: "color-accent" },
    },
    children: [
      {
        id: "bound-divider",
        type: "divider",
        name: "Rule",
        style: {
          borderWidth: 1,
          borderColor: "#E5E5E0",
          tokenBindings: { borderColor: "color-border" },
        },
      },
      {
        id: "focus-bound-input",
        type: "input",
        name: "Email",
        content: { inputType: "email", inputState: "error", placeholder: "you@site.com" },
        style: {
          borderColor: "#E5E5E0",
          background: "#FFFFFF",
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
          tokenBindings: {
            borderColor: "color-border",
            background: "color-surface",
            padding: "space-md",
          },
        },
      },
    ],
  };

  const rgbaTsx = designNodeToTSX(rgbaAndDividerTree, { variableStore: rgbaStore });
  assert.ok(
    rgbaTsx.includes("bg-[var(--color-accent,rgba(75,87,219,0.5))]"),
    "TSX export with rgba(...) token fallback emits bg-[var(--color-accent,rgba(75,87,219,0.5))]",
  );
  assert.ok(
    !rgbaTsx.includes("bg-[var(--color-accent,_rgba"),
    "TSX export does not emit malformed space-underscore fallback class for rgba(...) tokens",
  );
  const hrMatch = rgbaTsx.match(/<hr[^>]*>/);
  assert.ok(hrMatch, "TSX export renders <hr> for divider");
  assert.ok(
    !hrMatch[0].includes("border-[var(--"),
    "TSX divider emits ZERO conflicting border-[var(--...)] class on <hr>",
  );
  assert.ok(
    hrMatch[0].includes('borderTop: "1px solid var(--color-border, #E5E5E0)"'),
    "TSX divider preserves var(--color-border, #E5E5E0) in borderTop inline style",
  );
  const inputMatch = rgbaTsx.match(/<input[^>]*>/);
  assert.ok(inputMatch, "TSX export renders <input>");
  assert.ok(
    !inputMatch[0].includes("border-[var(--"),
    "TSX error input strips conflicting bound border-[var(--...)] class",
  );
  assert.ok(
    inputMatch[0].includes("p-[var(--space-md,16px)]") &&
      !inputMatch[0].includes("px-3") &&
      !inputMatch[0].includes("py-2"),
    "TSX input omits default px-3 py-2 when padding token is bound",
  );

  const dividerHtml = designNodeToHTML(rgbaAndDividerTree, { variableStore: rgbaStore });
  assert.ok(
    /<hr[^>]*border-top:\s*1px solid var\(--color-border/.test(dividerHtml),
    "HTML export emits var(--color-border) inside <hr> border-top",
  );

  // 7d. inputShellStyle & toggleTrackStyle preserve bound CSS vars without clobbering
  const boundInputNode: DesignNode = {
    id: "shell-input",
    type: "input",
    name: "Field",
    content: { inputType: "text", placeholder: "Name" },
    style: {
      background: "#FFFFFF",
      padding: { top: 16, right: 16, bottom: 16, left: 16 },
      tokenBindings: { background: "color-surface", padding: "space-md" },
    },
  };
  const boundInputCss = designStyleToCSS(boundInputNode.style, { variableStore: defaultStore });
  const resolvedInputShell = inputShellStyle(boundInputCss, boundInputNode);
  assert.equal(
    resolvedInputShell.backgroundColor,
    "var(--color-surface, #FFFFFF)",
    "inputShellStyle preserves bound backgroundColor var(--color-surface, ...)",
  );
  assert.equal(
    resolvedInputShell.background,
    undefined,
    "inputShellStyle does not clobber backgroundColor with shorthand background",
  );
  assert.equal(
    resolvedInputShell.padding,
    "var(--space-md, 16px)",
    "inputShellStyle preserves bound padding var(--space-md, ...)",
  );
  assert.equal(
    resolvedInputShell.paddingTop,
    undefined,
    "inputShellStyle does not inject default paddingTop over bound padding",
  );

  const boundToggleNode: DesignNode = {
    id: "shell-toggle",
    type: "input",
    name: "Switch",
    content: { inputType: "toggle", checked: false },
    style: {
      background: "#FFFFFF",
      tokenBindings: { background: "color-surface" },
    },
  };
  const boundToggleCss = designStyleToCSS(boundToggleNode.style, { variableStore: defaultStore });
  const resolvedToggleTrack = toggleTrackStyle(boundToggleCss, boundToggleNode);
  assert.equal(
    resolvedToggleTrack.background,
    "var(--color-surface, #FFFFFF)",
    "unchecked toggleTrackStyle uses bound var(--color-surface, ...) for live mode switching",
  );

  // 7e. Mobile breakpoint per-key tokenBindings merge, tombstone detach & RESET_NODE_STYLE_OVERRIDE
  const mobileOverrideNode: DesignNode = {
    id: "mobile-card",
    type: "frame",
    name: "Card",
    style: {
      background: "#FFFFFF",
      foreground: "#111111",
      tokenBindings: { background: "color-surface", foreground: "color-text" },
    },
    responsiveOverrides: {
      mobile: {
        foreground: "#4B57DB",
        tokenBindings: { foreground: "color-accent" },
      },
    },
    children: [],
  };

  const mergedMobileStyle = resolveEffectiveStyle(mobileOverrideNode, "mobile");
  assert.deepEqual(
    mergedMobileStyle.tokenBindings,
    { background: "color-surface", foreground: "color-accent" },
    "resolveEffectiveStyle deep-merges mobile tokenBindings per key while keeping desktop background binding",
  );
  const resolvedMobileTree = resolveBreakpointTree(mobileOverrideNode, "mobile");
  assert.deepEqual(
    resolvedMobileTree.style.tokenBindings,
    { background: "color-surface", foreground: "color-accent" },
    "resolveBreakpointTree deep-merges mobile tokenBindings per key",
  );

  const tombstoneNode: DesignNode = {
    ...mobileOverrideNode,
    responsiveOverrides: {
      mobile: {
        foreground: "#222222",
        tokenBindings: { foreground: "" },
      },
    },
  };
  const tombstoneTree: DesignNode = {
    id: "tombstone-root",
    type: "frame",
    name: "Root",
    style: { width: "fill" },
    children: [tombstoneNode],
  };
  const validatedTombstone = validateAndNormalizeDesignTree(tombstoneTree);
  assert.equal(validatedTombstone.ok, true, "validator accepts mobile tombstone tokenBindings");
  const validatedTombstoneChild = validatedTombstone.tree.children![0]!;
  assert.deepEqual(
    validatedTombstoneChild.responsiveOverrides?.mobile?.tokenBindings,
    { foreground: "" },
    "validator preserves mobile empty-string tombstone in responsiveOverrides.mobile.tokenBindings",
  );
  assert.deepEqual(
    resolveEffectiveStyle(validatedTombstoneChild, "mobile").tokenBindings,
    { background: "color-surface" },
    "mobile tombstone detaches only foreground while keeping desktop background binding",
  );

  const mobileArtboard: ArtboardItem = {
    kind: "artboard",
    id: "ab-mobile-test",
    siteId: "site-mobile-test",
    breakpoint: "desktop",
    name: "Page",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    pageTree: clone(mobileOverrideNode),
  };
  let mobileReducerState = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [mobileArtboard],
    activeBreakpoint: "mobile",
    variables: clone(defaultStore),
  });
  mobileReducerState = canvasReducer(mobileReducerState, {
    type: "RESET_NODE_STYLE_OVERRIDE",
    itemId: mobileArtboard.id,
    nodeId: mobileOverrideNode.id,
    breakpoint: "mobile",
    property: "foreground",
  });
  const resetArtboard = mobileReducerState.items[0] as ArtboardItem;
  const resetNode = resetArtboard.pageTree as DesignNode;
  assert.equal(
    resetNode.responsiveOverrides?.mobile?.tokenBindings,
    undefined,
    "RESET_NODE_STYLE_OVERRIDE cleans mobile.tokenBindings[key] and removes empty tokenBindings",
  );
  assert.deepEqual(
    resolveEffectiveStyle(resetNode, "mobile").tokenBindings,
    { background: "color-surface", foreground: "color-text" },
    "after RESET_NODE_STYLE_OVERRIDE, mobile inherits desktop foreground token binding again",
  );

  results.push("7. Review Fix-Up Regression Gates (Undo/Redo+Rebase, CSS injection, rgba/divider/input parity, mobile tokenBindings merge+reset)");

  // ── 8. PR #114 Review Findings Regression Gates ─────────────────────────────

  // 8a. [P1] Editor autosave fingerprint includes variables (token edits & Light/Dark switch)
  const autosaveBaseState = {
    ...createEmptyCanvas(),
    variables: clone(defaultStore),
  };
  const autosaveBaseHash = hashCanvasPersistState(computeMemoizedPersistInputs(autosaveBaseState));
  assert.equal(
    autosaveBaseHash,
    prepareCanvasDocumentSave(autosaveBaseState).contentHash,
    "computeMemoizedPersistInputs hash matches prepareCanvasDocumentSave.contentHash",
  );
  const emptyVarsState = createEmptyCanvas();
  assert.equal(
    hashCanvasPersistState(computeMemoizedPersistInputs(emptyVarsState)),
    prepareCanvasDocumentSave(emptyVarsState).contentHash,
    "computeMemoizedPersistInputs hash matches prepareCanvasDocumentSave.contentHash when variables is undefined",
  );

  const tokenEditedReducer = canvasReducer(createInitialReducerState(autosaveBaseState), {
    type: "UPSERT_DESIGN_VARIABLE",
    variable: {
      ...defaultStore.variables.find((v) => v.id === "color-accent")!,
      values: { light: "#0EA5E9", dark: "#38BDF8" },
    },
  });
  const tokenEditedHash = hashCanvasPersistState(computeMemoizedPersistInputs(tokenEditedReducer));
  assert.notEqual(
    tokenEditedHash,
    autosaveBaseHash,
    "editing a token value changes computeMemoizedPersistInputs persistHash",
  );
  assert.equal(
    decideConvexSaveAfterStateChange({
      source: "local",
      persistHash: tokenEditedHash,
      lastSavedHash: autosaveBaseHash,
    }).schedule,
    true,
    "token-only edit schedules Convex autosave",
  );

  const modeSwitchedReducer = canvasReducer(createInitialReducerState(autosaveBaseState), {
    type: "SET_ACTIVE_VARIABLE_MODE",
    modeId: "dark",
  });
  const modeSwitchedHash = hashCanvasPersistState(computeMemoizedPersistInputs(modeSwitchedReducer));
  assert.notEqual(
    modeSwitchedHash,
    autosaveBaseHash,
    "switching Light/Dark mode changes computeMemoizedPersistInputs persistHash",
  );
  assert.equal(
    decideConvexSaveAfterStateChange({
      source: "local",
      persistHash: modeSwitchedHash,
      lastSavedHash: autosaveBaseHash,
    }).schedule,
    true,
    "Light/Dark mode switch schedules Convex autosave",
  );

  const canvasContextSrc = read("lib/canvas/canvas-context.tsx");
  assert.match(
    canvasContextSrc,
    /const persistSnapshot = useMemo<MemoizedPersistInputs>\(\s*\(\) => \(\{[\s\S]*?variables:\s*reducerState\.variables,[\s\S]*?\}\)/,
    "canvas-context.tsx includes reducerState.variables in persistSnapshot",
  );
  assert.match(
    canvasContextSrc,
    /hashCanvasPersistState\(computeMemoizedPersistInputs\(snapshot\)\)/,
    "canvas-context.tsx passes persistSnapshot through computeMemoizedPersistInputs before hashing",
  );
  assert.match(
    canvasContextSrc,
    /reducerState\.agentDirections,\s*reducerState\.variables,/,
    "canvas-context.tsx includes reducerState.variables in persistSnapshot useMemo deps",
  );

  // 8b. [P2] Agent screen-design route passes variableStore to HTML and TSX exporters
  const screenDesignRouteSrc = read("app/api/agent/screen-design/route.ts");
  assert.match(
    screenDesignRouteSrc,
    /designNodeToHTML\(resolvedTree,[\s\S]*?variableStore:\s*canvasState\.variables\s*\?\?\s*null/,
    "screen-design route passes variableStore to designNodeToHTML",
  );
  assert.match(
    screenDesignRouteSrc,
    /designNodeToTSX\([\s\S]*?resolvedTree,[\s\S]*?variableStore:\s*canvasState\.variables\s*\?\?\s*null/,
    "screen-design route passes variableStore to designNodeToTSX",
  );

  const darkBoundFrame: DesignNode = {
    id: "bg-frame",
    type: "frame",
    name: "Hero",
    style: {
      background: "#FAFAF8",
      foreground: "#111111",
      tokenBindings: {
        background: "color-background",
        foreground: "color-text",
      },
    },
    children: [],
  };
  const darkAgentHtml = designNodeToHTML(darkBoundFrame, { variableStore: darkActiveStore });
  assert.ok(
    darkAgentHtml.includes("var(--color-background, #111114)") &&
      darkAgentHtml.includes("--color-background: #111114;"),
    "Dark-mode HTML export emits Dark #111114 fallback and variable declaration for light-fill Background-bound frame",
  );
  const darkAgentTsx = designNodeToTSX(darkBoundFrame, { variableStore: darkActiveStore });
  assert.ok(
    darkAgentTsx.includes("bg-[var(--color-background,#111114)]"),
    "Dark-mode TSX export emits Dark #111114 fallback for light-fill Background-bound frame",
  );

  // 8c. [P2] Copied TSX preserves CSS variable fallbacks and compiles in Tailwind without tokens.css
  const spaceSeparatedColorStore = clone(defaultStore);
  spaceSeparatedColorStore.variables.find((v) => v.id === "color-background")!.values.light =
    "rgb(245 245 240 / 0.95)";
  const spaceColorTsx = designNodeToTSX(darkBoundFrame, { variableStore: spaceSeparatedColorStore });
  assert.ok(
    spaceColorTsx.includes("bg-[var(--color-background,rgb(245_245_240/0.95))]"),
    "TSX export normalizes space-separated rgb(... / ...) fallback cleanly for Tailwind",
  );

  const darkTsxClassMatch = darkAgentTsx.match(/className="([^"]+)"/);
  assert.ok(darkTsxClassMatch, "Dark-mode TSX export emits className attribute");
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
  const compiledDarkCss = tailwindCompiler.build(darkTsxClassMatch[1]!.split(/\s+/));
  assert.ok(
    compiledDarkCss.includes("background-color: var(--color-background,#111114)"),
    "Tailwind compiles bg-[var(--color-background,#111114)] with fallback intact when tokens.css is absent",
  );

  // 8d. [P2] Copied HTML fragments scope tokens to each fragment root (Light + Dark side-by-side)
  const lightFrag = designNodeToHTML(darkBoundFrame, {
    outputMode: "fragment",
    variableStore: defaultStore,
  });
  const darkFrag = designNodeToHTML(darkBoundFrame, {
    outputMode: "fragment",
    variableStore: darkActiveStore,
  });
  const lightFragRepeat = designNodeToHTML(darkBoundFrame, {
    outputMode: "fragment",
    variableStore: defaultStore,
  });
  assert.equal(lightFrag, lightFragRepeat, "Scoped HTML fragment export is deterministic");

  const lightScope = lightFrag.match(/data-vars="([^"]+)"/)?.[1];
  const darkScope = darkFrag.match(/data-vars="([^"]+)"/)?.[1];
  assert.ok(lightScope && darkScope, "Both Light and Dark HTML fragments emit data-vars root scope");
  assert.notEqual(
    lightScope,
    darkScope,
    "Light and Dark HTML fragments of the same tree use distinct data-vars scope tokens",
  );
  assert.ok(!lightFrag.includes(":root {") && !darkFrag.includes(":root {"), "Fragments emit zero global :root rules");
  assert.ok(
    lightFrag.includes(`[data-vars="${lightScope}"] {`) &&
      lightFrag.includes("--color-background: #FAFAF8;"),
    "Light fragment scopes #FAFAF8 to its own data-vars token",
  );
  assert.ok(
    darkFrag.includes(`[data-vars="${darkScope}"] {`) &&
      darkFrag.includes("--color-background: #111114;"),
    "Dark fragment scopes #111114 to its own data-vars token",
  );

  results.push("8. PR #114 Review Regression Gates (Autosave variables hash, Agent exports, TSX var fallbacks + Tailwind compile, Scoped HTML fragments)");

  for (const line of results) {
    console.log(`PASS  ${line}`);
  }
  console.log(`\nLive Design Variables proof passed (${results.length}/${results.length}).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
