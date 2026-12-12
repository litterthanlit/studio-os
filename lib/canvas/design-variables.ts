// lib/canvas/design-variables.ts
// Pure isomorphic Live Design Variables model, sanitization, CSS resolution & export helpers.
// ZERO React / DOM / Node dependencies — safe for Convex, server routes, and client components.

import type { DesignNode } from "./design-node";
import type { DesignSystemTokens } from "./generate-system";
import type { TasteProfile } from "../../types/taste-profile";

// ─── Types ───────────────────────────────────────────────────────────────────

export type DesignVariableType = "color" | "number";
export type DesignVariableScope = "color" | "spacing" | "radius";
export type BindableStyleKey =
  | "background"
  | "foreground"
  | "borderColor"
  | "borderRadius"
  | "gap"
  | "padding";

export type TokenBindings = Partial<Record<BindableStyleKey, string>>;

export type DesignVariableMode = {
  id: string;
  name: string;
};

export type DesignVariable = {
  id: string;
  name: string;
  cssVar: string;
  type: DesignVariableType;
  scope: DesignVariableScope;
  values: Record<string, string | number>;
  /**
   * What the linked repo said for this token at the last create or Re-sync, per mode. A value still
   * equal to it is not a designer edit, so the next Re-sync may update it. Absent: designer-owned.
   */
  repoValues?: Record<string, string | number>;
};

export type DesignVariableStore = {
  modes: DesignVariableMode[];
  activeModeId: string;
  variables: DesignVariable[];
  /** Ids the linked repo supplied at the last create or Re-sync: one missing here was deleted by the designer. */
  repoVariableIds?: string[];
};

// ─── Constants ───────────────────────────────────────────────────────────────

export const BINDABLE_STYLE_KEYS: readonly BindableStyleKey[] = [
  "background",
  "foreground",
  "borderColor",
  "borderRadius",
  "gap",
  "padding",
] as const;

const BINDABLE_STYLE_KEY_SET = new Set<string>(BINDABLE_STYLE_KEYS);

export const SCOPE_FOR_STYLE_KEY: Record<BindableStyleKey, DesignVariableScope> = {
  background: "color",
  foreground: "color",
  borderColor: "color",
  borderRadius: "radius",
  gap: "spacing",
  padding: "spacing",
};

export const MAX_DESIGN_VARIABLES = 100;
export const MAX_DESIGN_VARIABLE_MODES = 8;
export const MIN_NUMBER_VARIABLE_VALUE = 0;
export const MAX_NUMBER_VARIABLE_VALUE = 512;

const SAFE_CSS_VAR_REGEX = /^--[a-z0-9][a-z0-9-]{0,62}$/;
const SAFE_VAR_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_MODE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const UNSAFE_COLOR_VALUE_REGEX =
  /(?:[\x00-\x1f\x7f"';{}<>\\]|\/\*|url\(|expression\(|javascript:|data:|<\/style)/i;

function hasBalancedParens(value: string): boolean {
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function isSafeCssVarName(raw: string): boolean {
  return typeof raw === "string" && SAFE_CSS_VAR_REGEX.test(raw.trim());
}

/**
 * Validates a CSS variable color/value string against CSS injection and XSS payloads,
 * including unmatched parentheses that could break out of `var(--x, ...)`.
 */
export function isSafeVariableColor(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 120) return false;
  if (UNSAFE_COLOR_VALUE_REGEX.test(trimmed)) return false;
  return hasBalancedParens(trimmed);
}

// ─── Naming Helpers ──────────────────────────────────────────────────────────

function scopePrefix(scope: DesignVariableScope): string {
  return scope === "spacing" ? "space" : scope;
}

/**
 * Produces a safe CSS custom property name matching `--[a-z0-9-]+`.
 * Example: `normalizeCssVarName("Brand Surface", "color")` -> `"--color-brand-surface"`.
 */
export function normalizeCssVarName(raw: string, scope: DesignVariableScope): string {
  const prefix = scopePrefix(scope);
  const stripped = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^--+/, "");

  const cleaned = stripped
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!cleaned) {
    return `--${prefix}-token`;
  }

  const withPrefix =
    cleaned === prefix || cleaned.startsWith(`${prefix}-`)
      ? cleaned
      : `${prefix}-${cleaned}`;

  const bounded = withPrefix.slice(0, 63).replace(/-+$/g, "");
  const candidate = `--${bounded || `${prefix}-token`}`;
  return SAFE_CSS_VAR_REGEX.test(candidate) ? candidate : `--${prefix}-token`;
}

/**
 * Produces a safe lowercase variable ID (e.g. `"Brand Surface"` + `"color"` -> `"color-brand-surface"`).
 */
export function slugifyVariableId(raw: string, scope: DesignVariableScope): string {
  return normalizeCssVarName(raw, scope).slice(2);
}

// ─── Default Store & Taste Sync ──────────────────────────────────────────────

function parsePxToken(raw: string | undefined, fallback: number): number {
  if (typeof raw !== "string") return fallback;
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(px|rem)?$/i);
  if (!match) return fallback;
  const parsed = parseFloat(match[1]!);
  if (!Number.isFinite(parsed)) return fallback;
  const px = match[2]?.toLowerCase() === "rem" ? parsed * 16 : parsed;
  return clampNumberValue(Math.round(px * 100) / 100);
}

function clampNumberValue(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(MIN_NUMBER_VARIABLE_VALUE, Math.min(MAX_NUMBER_VARIABLE_VALUE, value));
}

function isSafeColorString(value: unknown): value is string {
  return typeof value === "string" && isSafeVariableColor(value);
}

function pickSafeColor(candidates: Array<string | undefined>, fallback: string): string {
  for (const candidate of candidates) {
    if (isSafeColorString(candidate)) return candidate.trim();
  }
  return fallback;
}

/**
 * Creates the default Light + Dark variable store seeded from DesignSystemTokens and/or TasteProfile.
 */
export function createDefaultVariableStore(
  tokens?: DesignSystemTokens | null,
  tasteProfile?: TasteProfile | null,
): DesignVariableStore {
  const suggested = tasteProfile?.colorBehavior?.suggestedColors;
  const colors = tokens?.colors;

  const lightBackground = pickSafeColor([suggested?.background, colors?.background], "#FAFAF8");
  const lightSurface = pickSafeColor([suggested?.surface, colors?.surface], "#FFFFFF");
  const lightText = pickSafeColor([suggested?.text, colors?.text], "#111111");
  const lightTextMuted = pickSafeColor([colors?.textMuted], "#6B6B6B");
  const lightAccent = pickSafeColor([suggested?.accent, colors?.accent], "#4B57DB");
  const lightPrimary = pickSafeColor([colors?.primary], "#111111");
  const lightSecondary = pickSafeColor([suggested?.secondary, colors?.secondary], "#2A2A2A");
  const lightBorder = pickSafeColor([colors?.border], "#E5E5E0");

  const unit =
    typeof tokens?.spacing?.unit === "number" &&
    Number.isFinite(tokens.spacing.unit) &&
    tokens.spacing.unit > 0
      ? Math.max(1, Math.min(64, Math.round(tokens.spacing.unit)))
      : 8;

  const spaceSm = clampNumberValue(unit);
  const spaceMd = clampNumberValue(unit * 2);
  const spaceLg = clampNumberValue(unit * 3);
  const spaceXl = clampNumberValue(unit * 5);

  const radiusSm = parsePxToken(tokens?.radii?.sm, 4);
  const radiusMd = parsePxToken(tokens?.radii?.md, 10);
  const radiusLg = parsePxToken(tokens?.radii?.lg, 20);

  const modes: DesignVariableMode[] = [
    { id: "light", name: "Light" },
    { id: "dark", name: "Dark" },
  ];

  const variables: DesignVariable[] = [
    // 8 Core Color Variables
    {
      id: "color-background",
      name: "Background",
      cssVar: "--color-background",
      type: "color",
      scope: "color",
      values: { light: lightBackground, dark: "#111114" },
    },
    {
      id: "color-surface",
      name: "Surface",
      cssVar: "--color-surface",
      type: "color",
      scope: "color",
      values: { light: lightSurface, dark: "#1B1B20" },
    },
    {
      id: "color-text",
      name: "Text",
      cssVar: "--color-text",
      type: "color",
      scope: "color",
      values: { light: lightText, dark: "#F4F4F6" },
    },
    {
      id: "color-text-muted",
      name: "Text Muted",
      cssVar: "--color-text-muted",
      type: "color",
      scope: "color",
      values: { light: lightTextMuted, dark: "#9A9AA6" },
    },
    {
      id: "color-accent",
      name: "Accent",
      cssVar: "--color-accent",
      type: "color",
      scope: "color",
      values: { light: lightAccent, dark: lightAccent },
    },
    {
      id: "color-primary",
      name: "Primary",
      cssVar: "--color-primary",
      type: "color",
      scope: "color",
      values: { light: lightPrimary, dark: "#FFFFFF" },
    },
    {
      id: "color-secondary",
      name: "Secondary",
      cssVar: "--color-secondary",
      type: "color",
      scope: "color",
      values: { light: lightSecondary, dark: "#26262E" },
    },
    {
      id: "color-border",
      name: "Border",
      cssVar: "--color-border",
      type: "color",
      scope: "color",
      values: { light: lightBorder, dark: "#2E2E38" },
    },

    // 4 Core Spacing Variables
    {
      id: "space-sm",
      name: "Space SM",
      cssVar: "--space-sm",
      type: "number",
      scope: "spacing",
      values: { light: spaceSm, dark: spaceSm },
    },
    {
      id: "space-md",
      name: "Space MD",
      cssVar: "--space-md",
      type: "number",
      scope: "spacing",
      values: { light: spaceMd, dark: spaceMd },
    },
    {
      id: "space-lg",
      name: "Space LG",
      cssVar: "--space-lg",
      type: "number",
      scope: "spacing",
      values: { light: spaceLg, dark: spaceLg },
    },
    {
      id: "space-xl",
      name: "Space XL",
      cssVar: "--space-xl",
      type: "number",
      scope: "spacing",
      values: { light: spaceXl, dark: spaceXl },
    },

    // 3 Core Radius Variables
    {
      id: "radius-sm",
      name: "Radius SM",
      cssVar: "--radius-sm",
      type: "number",
      scope: "radius",
      values: { light: radiusSm, dark: radiusSm },
    },
    {
      id: "radius-md",
      name: "Radius MD",
      cssVar: "--radius-md",
      type: "number",
      scope: "radius",
      values: { light: radiusMd, dark: radiusMd },
    },
    {
      id: "radius-lg",
      name: "Radius LG",
      cssVar: "--radius-lg",
      type: "number",
      scope: "radius",
      values: { light: radiusLg, dark: radiusLg },
    },
  ];

  return {
    modes,
    activeModeId: "light",
    variables,
  };
}

/**
 * Updates core color, spacing, and radius variables in the active mode from updated tokens/taste
 * while preserving all user-created custom variables and other modes.
 */
export function syncVariableStoreFromTaste(
  existing: DesignVariableStore | undefined,
  tokens?: DesignSystemTokens | null,
  tasteProfile?: TasteProfile | null,
): DesignVariableStore {
  const seeded = createDefaultVariableStore(tokens, tasteProfile);
  if (!existing || existing.modes.length === 0) {
    return seeded;
  }

  const activeModeId = existing.modes.some((m) => m.id === existing.activeModeId)
    ? existing.activeModeId
    : existing.modes[0]!.id;

  const seededById = new Map(seeded.variables.map((v) => [v.id, v]));
  const existingIds = new Set<string>();

  const nextVariables: DesignVariable[] = existing.variables.map((variable) => {
    existingIds.add(variable.id);
    const core = seededById.get(variable.id);
    if (!core) return variable;
    const syncedValue = core.values.light;
    if (syncedValue === undefined) return variable;
    return {
      ...variable,
      values: {
        ...variable.values,
        [activeModeId]: syncedValue,
      },
    };
  });

  // Backfill any missing core variables without exceeding the cap
  for (const core of seeded.variables) {
    if (existingIds.has(core.id)) continue;
    if (nextVariables.length >= MAX_DESIGN_VARIABLES) break;
    const values: Record<string, string | number> = {};
    for (const mode of existing.modes) {
      values[mode.id] =
        mode.id === activeModeId
          ? core.values.light!
          : (core.values[mode.id] ?? core.values.light!);
    }
    nextVariables.push({
      ...core,
      values,
    });
  }

  return {
    modes: existing.modes.map((m) => ({ ...m })),
    activeModeId,
    variables: nextVariables,
  };
}

// ─── Lookup & CSS Resolution ─────────────────────────────────────────────────

export function findVariableById(
  store: DesignVariableStore | null | undefined,
  variableId: string | undefined,
): DesignVariable | undefined {
  if (!store || !variableId) return undefined;
  return store.variables.find((v) => v.id === variableId);
}

export function resolveVariableValue(
  store: DesignVariableStore | null | undefined,
  variableId: string | undefined,
  modeId?: string,
): string | number | undefined {
  if (!store || !variableId) return undefined;
  const variable = findVariableById(store, variableId);
  if (!variable) return undefined;

  const requestedMode = modeId ?? store.activeModeId;
  if (
    requestedMode &&
    Object.prototype.hasOwnProperty.call(variable.values, requestedMode) &&
    variable.values[requestedMode] !== undefined
  ) {
    return variable.values[requestedMode];
  }

  const firstModeId = store.modes[0]?.id;
  if (
    firstModeId &&
    Object.prototype.hasOwnProperty.call(variable.values, firstModeId) &&
    variable.values[firstModeId] !== undefined
  ) {
    return variable.values[firstModeId];
  }

  for (const val of Object.values(variable.values)) {
    if (val !== undefined) return val;
  }
  return undefined;
}

function formatCssPropertyValue(type: DesignVariableType, value: string | number): string {
  if (type === "number" || typeof value === "number") {
    return `${value}px`;
  }
  return String(value);
}

function variablesToCssVarsFromSanitized(
  clean: DesignVariableStore,
  modeId?: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const variable of clean.variables) {
    const value = resolveVariableValue(clean, variable.id, modeId);
    if (value === undefined) continue;
    out[variable.cssVar] = formatCssPropertyValue(variable.type, value);
  }
  return out;
}

/**
 * Converts a variable store for the given (or active) mode into a CSS custom property map
 * ready to spread onto a React container's `style`.
 */
export function variablesToCssVars(
  store: DesignVariableStore | null | undefined,
  modeId?: string,
): Record<string, string> {
  const clean = sanitizeDesignVariableStore(store);
  if (!clean) return {};
  return variablesToCssVarsFromSanitized(clean, modeId);
}

/**
 * Formats a CSS `var(--..., fallback)` reference for a variable.
 * Validates `variable.cssVar` and sanitizes `fallback` to prevent CSS injection.
 */
export function formatVariableCssRef(
  variable: DesignVariable,
  fallback?: string | number,
): string {
  const cssVar = typeof variable.cssVar === "string" ? variable.cssVar.trim() : "";
  if (!SAFE_CSS_VAR_REGEX.test(cssVar)) {
    return "";
  }
  if (fallback === undefined || fallback === "") {
    return `var(${cssVar})`;
  }
  let fallbackStr: string | undefined;
  if (typeof fallback === "number") {
    if (Number.isFinite(fallback)) {
      fallbackStr = `${fallback}px`;
    }
  } else if (typeof fallback === "string") {
    const trimmed = fallback.trim();
    if (trimmed && isSafeVariableColor(trimmed)) {
      fallbackStr =
        variable.type === "number" && /^\d+(?:\.\d+)?$/.test(trimmed)
          ? `${trimmed}px`
          : trimmed;
    }
  }
  return fallbackStr ? `var(${cssVar}, ${fallbackStr})` : `var(${cssVar})`;
}

export type BuildVariableCssBlocksOptions = {
  /** Optional selector for the active mode block (defaults to `:root`). */
  rootSelector?: string;
};

/**
 * Builds `:root { ... }` (or `options.rootSelector`) for the active mode (falling back to `"light"` or first mode)
 * and `[data-theme="dark"]` / `[data-theme="light"]` / `[data-mode="<id>"]` blocks for secondary modes.
 */
export function buildVariableCssBlocks(
  store: DesignVariableStore,
  options?: BuildVariableCssBlocksOptions,
): string {
  const clean = sanitizeDesignVariableStore(store);
  if (!clean || clean.modes.length === 0 || clean.variables.length === 0) {
    return "";
  }

  const rawRoot = options?.rootSelector?.trim();
  const activeSelector =
    rawRoot && !/[{};<>\r\n]/.test(rawRoot) && !rawRoot.includes("/*") ? rawRoot : ":root";

  const rootMode =
    clean.modes.find((m) => m.id === clean.activeModeId) ??
    clean.modes.find((m) => m.id === "light") ??
    clean.modes[0]!;

  const formatBlock = (selector: string, modeId: string): string => {
    const vars = variablesToCssVarsFromSanitized(clean, modeId);
    const entries = Object.entries(vars);
    if (entries.length === 0) return "";
    const lines = [
      `${selector} {`,
      ...entries.map(([prop, val]) => `  ${prop}: ${val};`),
      "}",
    ];
    return lines.join("\n");
  };

  const blocks: string[] = [];
  const rootBlock = formatBlock(activeSelector, rootMode.id);
  if (rootBlock) blocks.push(rootBlock);

  for (const mode of clean.modes) {
    if (mode.id === rootMode.id) continue;
    const modeAttr =
      mode.id === "dark" || mode.id === "light"
        ? `[data-theme="${mode.id}"]`
        : `[data-mode="${mode.id}"]`;
    const selector =
      activeSelector === ":root"
        ? modeAttr
        : `${activeSelector}${modeAttr}, ${modeAttr} ${activeSelector}`;
    const block = formatBlock(selector, mode.id);
    if (block) blocks.push(block);
  }

  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

// ─── Defensive Sanitizers ────────────────────────────────────────────────────

export function sanitizeTokenBindings(
  raw: unknown,
  options?: { isOverride?: boolean },
): TokenBindings | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const out: TokenBindings = {};
  let count = 0;

  for (const [key, value] of Object.entries(record)) {
    if (!BINDABLE_STYLE_KEY_SET.has(key)) continue;
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed === "") {
      if (options?.isOverride) {
        out[key as BindableStyleKey] = "";
        count++;
      }
      continue;
    }
    if (!SAFE_VAR_ID_REGEX.test(trimmed)) continue;
    out[key as BindableStyleKey] = trimmed;
    count++;
  }

  return count > 0 ? out : undefined;
}

export function sanitizeDesignVariableStore(raw: unknown): DesignVariableStore | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;

  if (!Array.isArray(record.modes) || !Array.isArray(record.variables)) {
    return undefined;
  }

  const modes: DesignVariableMode[] = [];
  const seenModeIds = new Set<string>();
  for (const entry of record.modes) {
    if (modes.length >= MAX_DESIGN_VARIABLE_MODES) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const m = entry as Record<string, unknown>;
    if (typeof m.id !== "string" || typeof m.name !== "string") continue;
    const id = m.id.trim().toLowerCase();
    const name = m.name.trim().slice(0, 40);
    if (!SAFE_MODE_ID_REGEX.test(id) || name.length === 0 || seenModeIds.has(id)) continue;
    seenModeIds.add(id);
    modes.push({ id, name });
  }

  if (modes.length === 0) return undefined;

  const rawActive =
    typeof record.activeModeId === "string" ? record.activeModeId.trim().toLowerCase() : "";
  const activeModeId = seenModeIds.has(rawActive) ? rawActive : modes[0]!.id;

  const variables: DesignVariable[] = [];
  const seenVarIds = new Set<string>();
  const seenCssVars = new Set<string>();

  for (const entry of record.variables) {
    if (variables.length >= MAX_DESIGN_VARIABLES) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const v = entry as Record<string, unknown>;

    const id = typeof v.id === "string" ? v.id.trim() : "";
    if (!SAFE_VAR_ID_REGEX.test(id) || seenVarIds.has(id)) continue;

    const name = typeof v.name === "string" ? v.name.trim().slice(0, 64) : "";
    if (!name) continue;

    const scope: DesignVariableScope | null =
      v.scope === "color" || v.scope === "spacing" || v.scope === "radius" ? v.scope : null;
    if (!scope) continue;

    const type: DesignVariableType | null =
      v.type === "color" || v.type === "number" ? v.type : null;
    if (!type) continue;
    // Enforce type/scope compatibility
    if (scope === "color" && type !== "color") continue;
    if ((scope === "spacing" || scope === "radius") && type !== "number") continue;

    const cssVar = typeof v.cssVar === "string" ? v.cssVar.trim() : "";
    if (!SAFE_CSS_VAR_REGEX.test(cssVar) || seenCssVars.has(cssVar)) continue;

    const cleanValues = sanitizeVariableValues(v.values, type, seenModeIds);
    if (!cleanValues) continue;
    const repoValues = sanitizeVariableValues(v.repoValues, type, seenModeIds);

    seenVarIds.add(id);
    seenCssVars.add(cssVar);
    variables.push({
      id,
      name,
      cssVar,
      type,
      scope,
      values: cleanValues,
      ...(repoValues ? { repoValues } : {}),
    });
  }

  const repoVariableIds = Array.isArray(record.repoVariableIds)
    ? Array.from(
        new Set(
          record.repoVariableIds.filter(
            (id): id is string => typeof id === "string" && SAFE_VAR_ID_REGEX.test(id),
          ),
        ),
      ).slice(0, MAX_DESIGN_VARIABLES * 2)
    : undefined;

  return {
    modes,
    activeModeId,
    variables,
    ...(repoVariableIds ? { repoVariableIds } : {}),
  };
}

/** Per-mode values for a known mode, validated for the variable's type; undefined when none survive. */
function sanitizeVariableValues(
  raw: unknown,
  type: DesignVariableType,
  modeIds: Set<string>,
): Record<string, string | number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const clean: Record<string, string | number> = {};
  let count = 0;
  for (const [modeKey, rawVal] of Object.entries(raw as Record<string, unknown>)) {
    const normalizedModeKey = modeKey.trim().toLowerCase();
    if (!modeIds.has(normalizedModeKey)) continue;
    if (type === "number") {
      if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) continue;
      clean[normalizedModeKey] = clampNumberValue(rawVal);
    } else {
      if (!isSafeColorString(rawVal)) continue;
      clean[normalizedModeKey] = rawVal.trim();
    }
    count++;
  }
  return count > 0 ? clean : undefined;
}

// ─── Tree Inspection ─────────────────────────────────────────────────────────

function hasNonEmptyBindings(bindings: TokenBindings | undefined): boolean {
  if (!bindings) return false;
  for (const val of Object.values(bindings)) {
    if (typeof val === "string" && val.length > 0) return true;
  }
  return false;
}

function hasNonEmptyShaderColorTokens(
  colorTokens: Partial<Record<number, string>> | undefined,
): boolean {
  if (!colorTokens) return false;
  for (const val of Object.values(colorTokens)) {
    if (typeof val === "string" && val.length > 0) return true;
  }
  return false;
}

function statesHaveNonEmptyBindings(
  states: Record<string, { tokenBindings?: TokenBindings } | undefined> | undefined,
): boolean {
  if (!states) return false;
  for (const stateOv of Object.values(states)) {
    if (hasNonEmptyBindings(stateOv?.tokenBindings)) return true;
  }
  return false;
}

/**
 * Walks a DesignNode tree and returns true if any node (or its breakpoint / interaction state
 * overrides) carries at least one token binding (including shader color slot bindings).
 */
export function treeUsesTokenBindings(node: DesignNode): boolean {
  if (
    hasNonEmptyBindings(node.style?.tokenBindings) ||
    hasNonEmptyShaderColorTokens(node.style?.shader?.colorTokens)
  ) {
    return true;
  }
  if (statesHaveNonEmptyBindings(node.style?.states)) {
    return true;
  }
  if (node.responsiveOverrides) {
    for (const override of Object.values(node.responsiveOverrides)) {
      if (
        hasNonEmptyBindings(override?.tokenBindings) ||
        hasNonEmptyShaderColorTokens(override?.shader?.colorTokens)
      ) {
        return true;
      }
      if (statesHaveNonEmptyBindings(override?.states)) {
        return true;
      }
    }
  }
  if (node.children) {
    for (const child of node.children) {
      if (treeUsesTokenBindings(child)) return true;
    }
  }
  return false;
}
