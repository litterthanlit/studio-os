/**
 * Strict typed MessageChannel protocol between the Parent Editor and an
 * opaque-origin sandboxed preview iframe (`sandbox="allow-scripts allow-forms"`,
 * NO `allow-same-origin`, origin `"null"`).
 */

export const PREVIEW_BRIDGE_PROTOCOL_VERSION = 1 as const;
export const BRIDGE_HANDSHAKE_TYPE = "studio-preview-bridge-ready" as const;

export type PreviewMode = "interact" | "edit";
export type PreviewTheme = "light" | "dark";
export type EditScope = "all" | "only-this";

export interface BridgeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type RectSnapshot = BridgeRect;

export interface ComputedStyleSnapshot {
  padding: string;
  radius: string;
  backgroundColor: string;
  color: string;
  fontSize: string;
  fontWeight: string;
  height: string;
}

export interface AncestorSnapshot {
  tag: string;
  sourceAttr: string | null;
  instanceKey: string | null;
  interactive: boolean;
  hasDynamicHtml: boolean;
}

export interface SelectionPayload {
  targetRect: BridgeRect;
  twinRects: BridgeRect[];
  /** Raw source attribute on the exact clicked node (null if absent). */
  rawSourceAttr: string | null;
  /** Resolved source attribute (either on target or closest mapped element). */
  sourceAttr: string | null;
  /** Raw stable key attribute on the resolved element (null if absent). */
  instanceKey: string | null;
  /** Number of OTHER live twins sharing the same non-empty instanceKey. 0 when unique. */
  duplicateKeyCount: number;
  /** Total live elements matching `sourceAttr` in the document (0 if unmapped). */
  twinCount: number;
  /** True when the clicked node resides inside a ShadowRoot. */
  inShadowDom: boolean;
  /** True when the clicked node (or an unmapped wrapper) comes from dynamic raw HTML. */
  hasUnmappedInnerHtml: boolean;
  /** True when the clicked node itself is decorative/non-interactive (e.g. span/svg/path). */
  decorativeTarget: boolean;
  /** Lowercase HTML/SVG tag name of the exact clicked node. */
  tag: string;
  computedSnapshot: ComputedStyleSnapshot;
  /** Ancestors ordered closest-first (excluding document/window). */
  ancestors: AncestorSnapshot[];
}

export type ParentToSandboxMessage =
  | { type: "set-mode"; mode: PreviewMode }
  | { type: "set-theme"; theme: PreviewTheme }
  | { type: "apply-edits"; css: string; revision: number }
  | { type: "select-clear" }
  | {
      type: "highlight-scope";
      scope: EditScope;
      sourceId: string;
      instanceKey?: string | null;
    };

export type SandboxToParentMessage =
  | {
      type: "bridge-ready";
      protocolVersion: typeof PREVIEW_BRIDGE_PROTOCOL_VERSION;
      origin: string;
      mode: PreviewMode;
      theme: PreviewTheme;
    }
  | {
      type: "element-selected";
      selection: SelectionPayload;
    }
  | {
      type: "scroll-or-resize";
      targetRect: BridgeRect | null;
      twinRects: BridgeRect[];
    }
  | {
      type: "mode-ack";
      mode: PreviewMode;
      theme: PreviewTheme;
    };

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_SHORT_STR = 280;
const MAX_CSS_VALUE_STR = 256;
const MAX_TWIN_RECTS = 100;
const MAX_ANCESTORS = 32;
const MAX_COORD = 1_000_000;
const MAX_DEPTH = 6;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasPrototypePollutionKeys(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (hasPrototypePollutionKeys(value[i], depth + 1)) return true;
    }
    return false;
  }
  if (!isPlainRecord(value)) return true;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasPrototypePollutionKeys(value[key], depth + 1)) return true;
  }
  return false;
}

function parseBoundedString(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string" || value.length > maxLen) return null;
  return value;
}

function parseNullableString(
  value: unknown,
  maxLen: number,
): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string" && value.length <= maxLen) return value;
  return undefined;
}

function parseMode(value: unknown): PreviewMode | null {
  return value === "interact" || value === "edit" ? value : null;
}

function parseTheme(value: unknown): PreviewTheme | null {
  return value === "light" || value === "dark" ? value : null;
}

function parseNonNegInt(value: unknown, max: number): number | null {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > max
  ) {
    return null;
  }
  return value;
}

function parseRect(value: unknown): BridgeRect | null {
  if (!isPlainRecord(value)) return null;
  const { x, y, width, height } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number"
  ) {
    return null;
  }
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  if (
    Math.abs(x) > MAX_COORD ||
    Math.abs(y) > MAX_COORD ||
    width < 0 ||
    width > MAX_COORD ||
    height < 0 ||
    height > MAX_COORD
  ) {
    return null;
  }
  return { x, y, width, height };
}

function parseRectArray(value: unknown): BridgeRect[] | null {
  if (!Array.isArray(value) || value.length > MAX_TWIN_RECTS) return null;
  const out: BridgeRect[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const rect = parseRect(value[i]);
    if (!rect) return null;
    out.push(rect);
  }
  return out;
}

function parseComputedSnapshot(value: unknown): ComputedStyleSnapshot | null {
  if (!isPlainRecord(value)) return null;
  const padding = parseBoundedString(value.padding, MAX_CSS_VALUE_STR);
  const radius = parseBoundedString(value.radius, MAX_CSS_VALUE_STR);
  const backgroundColor = parseBoundedString(
    value.backgroundColor,
    MAX_CSS_VALUE_STR,
  );
  const color = parseBoundedString(value.color, MAX_CSS_VALUE_STR);
  const fontSize = parseBoundedString(value.fontSize, MAX_CSS_VALUE_STR);
  const fontWeight = parseBoundedString(value.fontWeight, MAX_CSS_VALUE_STR);
  const height = parseBoundedString(value.height, MAX_CSS_VALUE_STR);
  if (
    padding === null ||
    radius === null ||
    backgroundColor === null ||
    color === null ||
    fontSize === null ||
    fontWeight === null ||
    height === null
  ) {
    return null;
  }
  return {
    padding,
    radius,
    backgroundColor,
    color,
    fontSize,
    fontWeight,
    height,
  };
}

function parseAncestors(value: unknown): AncestorSnapshot[] | null {
  if (!Array.isArray(value) || value.length > MAX_ANCESTORS) return null;
  const out: AncestorSnapshot[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (!isPlainRecord(item)) return null;
    const tag = parseBoundedString(item.tag, 64);
    const sourceAttr = parseNullableString(item.sourceAttr, MAX_SHORT_STR);
    const instanceKey = parseNullableString(item.instanceKey, MAX_SHORT_STR);
    if (
      tag === null ||
      sourceAttr === undefined ||
      instanceKey === undefined ||
      typeof item.interactive !== "boolean" ||
      typeof item.hasDynamicHtml !== "boolean"
    ) {
      return null;
    }
    out.push({
      tag: tag.toLowerCase(),
      sourceAttr,
      instanceKey,
      interactive: item.interactive,
      hasDynamicHtml: item.hasDynamicHtml,
    });
  }
  return out;
}

function parseSelectionPayload(value: unknown): SelectionPayload | null {
  if (!isPlainRecord(value)) return null;
  const targetRect = parseRect(value.targetRect);
  const twinRects = parseRectArray(value.twinRects);
  const rawSourceAttr = parseNullableString(value.rawSourceAttr, MAX_SHORT_STR);
  const sourceAttr = parseNullableString(value.sourceAttr, MAX_SHORT_STR);
  const instanceKey = parseNullableString(value.instanceKey, MAX_SHORT_STR);
  const duplicateKeyCount = parseNonNegInt(value.duplicateKeyCount, 10_000);
  const twinCount = parseNonNegInt(value.twinCount, 10_000);
  const tag = parseBoundedString(value.tag, 64);
  const computedSnapshot = parseComputedSnapshot(value.computedSnapshot);
  const ancestors = parseAncestors(value.ancestors);

  if (
    !targetRect ||
    !twinRects ||
    rawSourceAttr === undefined ||
    sourceAttr === undefined ||
    instanceKey === undefined ||
    duplicateKeyCount === null ||
    twinCount === null ||
    typeof value.inShadowDom !== "boolean" ||
    typeof value.hasUnmappedInnerHtml !== "boolean" ||
    typeof value.decorativeTarget !== "boolean" ||
    tag === null ||
    !computedSnapshot ||
    !ancestors
  ) {
    return null;
  }

  return {
    targetRect,
    twinRects,
    rawSourceAttr,
    sourceAttr,
    instanceKey,
    duplicateKeyCount,
    twinCount,
    inShadowDom: value.inShadowDom,
    hasUnmappedInnerHtml: value.hasUnmappedInnerHtml,
    decorativeTarget: value.decorativeTarget,
    tag: tag.toLowerCase(),
    computedSnapshot,
    ancestors,
  };
}

/**
 * Strictly validates any message arriving from the sandboxed iframe over the
 * private MessageChannel port. Rejects malformed payloads, prototype-pollution
 * keys, oversized strings/arrays, and non-finite coordinates.
 */
export function parseSandboxMessage(
  raw: unknown,
): SandboxToParentMessage | null {
  if (!isPlainRecord(raw)) return null;
  if (hasPrototypePollutionKeys(raw)) return null;

  switch (raw.type) {
    case "bridge-ready": {
      if (raw.protocolVersion !== PREVIEW_BRIDGE_PROTOCOL_VERSION) return null;
      const origin = parseBoundedString(raw.origin, MAX_SHORT_STR);
      const mode = parseMode(raw.mode);
      const theme = parseTheme(raw.theme);
      if (origin === null || !mode || !theme) return null;
      return {
        type: "bridge-ready",
        protocolVersion: PREVIEW_BRIDGE_PROTOCOL_VERSION,
        origin,
        mode,
        theme,
      };
    }

    case "element-selected": {
      const selection = parseSelectionPayload(raw.selection);
      if (!selection) return null;
      return {
        type: "element-selected",
        selection,
      };
    }

    case "scroll-or-resize": {
      const targetRect =
        raw.targetRect === null ? null : parseRect(raw.targetRect);
      if (raw.targetRect !== null && !targetRect) return null;
      const twinRects = parseRectArray(raw.twinRects);
      if (!twinRects) return null;
      return {
        type: "scroll-or-resize",
        targetRect,
        twinRects,
      };
    }

    case "mode-ack": {
      const mode = parseMode(raw.mode);
      const theme = parseTheme(raw.theme);
      if (!mode || !theme) return null;
      return {
        type: "mode-ack",
        mode,
        theme,
      };
    }

    default:
      return null;
  }
}

export function isBridgeHandshakeEvent(
  event: MessageEvent,
  expectedWindow: Window | null,
): boolean {
  if (!expectedWindow || event.source !== expectedWindow) return false;
  if (event.origin !== "null") return false;
  if (event.ports.length !== 1) return false;
  const data = event.data;
  if (!isPlainRecord(data) || hasPrototypePollutionKeys(data)) return false;
  return (
    data.type === BRIDGE_HANDSHAKE_TYPE &&
    data.protocolVersion === PREVIEW_BRIDGE_PROTOCOL_VERSION
  );
}
