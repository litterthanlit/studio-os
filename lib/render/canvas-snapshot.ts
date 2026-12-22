// lib/render/canvas-snapshot.ts
// Pure, offline-testable spatial canvas composite document & Eyes context builder
// for `POST /api/agent/render` (MCP `get_render`). Renders z-ordered artboards,
// frames, text, SSRF-safe references (with X-ray lasso boxes & roles), static
// CodeItem wireframe cards, sticky notes/comments, arrows, and SketchItem SVG
// overlays through Studio OS's existing hardened Chromium pipeline.

import { isIgnoredOrMutedReference, type ReferenceWeight } from "@/lib/agent/agent-references";
import { isDefaultDesignTokens } from "@/lib/agent/default-design-tokens";
import type { EffectiveAgentDesignState } from "@/lib/agent/effective-design-state";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { resolveTree } from "@/lib/canvas/component-resolver";
import type { ComponentMaster, DesignNode } from "@/lib/canvas/design-node";
import { designNodeToHTML } from "@/lib/canvas/design-node-to-html";
import {
  buildVariableCssBlocks,
  sanitizeDesignVariableStore,
  type DesignVariableStore,
} from "@/lib/canvas/design-variables";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import { compileTasteToDirectives } from "@/lib/canvas/directive-compiler";
import {
  SYMBOL_FALLBACK_FAMILIES,
  collectDesignFontFamilies,
  designFontLinkTags,
  treeUsesUnicodeSymbols,
} from "@/lib/canvas/font-links";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import {
  SKETCH_HIGHLIGHTER_OPACITY,
  buildSmoothSketchPathD,
  isValidSketchTarget,
  resolveSketchWorldRect,
} from "@/lib/canvas/sketch-path";
import {
  getEffectiveReferenceWeight,
  type ArrowItem,
  type Breakpoint,
  type CanvasItem,
  type CodeItem,
  type NoteItem,
  type ReferenceItem,
  type SketchItem,
} from "@/lib/canvas/unified-canvas-state";
import { referenceSelectionRank } from "@/lib/canvas/reference-selection";
import { knownColorMode } from "@/lib/repo/repo-found";
import { compileLayeredDirectives } from "@/lib/taste/compile";
import { tasteTargets } from "@/lib/taste-check/targets";
import { BASE_FONT_FAMILY, DETERMINISM_CSS, renderCspMetaTag } from "./render";

// ─── Constants & Types ───────────────────────────────────────────────────────

export type CanvasRenderRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export const MAX_STAGE_WIDTH = 2560;
export const MAX_STAGE_HEIGHT = 4000;
/** Matches server render route MAX_SOURCE_HEIGHT for tall artboards rendered with sketch overlays. */
export const MAX_ITEM_OVERLAY_STAGE_HEIGHT = 6000;
export const MIN_REGION_SIZE = 32;
export const DEFAULT_SKETCH_PAD = 48;

const MAX_ITEM_SKETCH_EXPANSION = 400;
const MAX_ACTIVE_REFERENCES = 6;
const MAX_HARD_DIRECTIVES = 10;
const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

export type StageBoundsResult = {
  bounds: CanvasRenderRegion;
  anchorItemId: string | null;
  intersectingItems: CanvasItem[];
};

export type SpatialIncludedItem = {
  id: string;
  kind: CanvasItem["kind"];
  name: string | null;
  bounds: CanvasRenderRegion;
  targetItemId?: string | null;
  strokeCount?: number;
  label?: string | null;
};

export type SpatialOpenComment = {
  id: string;
  text: string;
  author?: string;
  targetItemId?: string;
  targetNodeId?: string;
  replies?: Array<{ author: string; text: string }>;
};

export type SpatialActiveReference = {
  id: string;
  title: string | null;
  weight: ReferenceWeight;
  roles: string[];
  annotation: string | null;
  regionCount: number;
  overlapping: boolean;
};

export type SpatialTasteSummary = {
  hasTasteProfile: boolean;
  palette: string[];
  fonts: {
    heading: string | null;
    body: string | null;
  };
  density: string | null;
  colorMode: string | null;
  hardDirectives: Array<{
    dimension: string;
    rule: string;
    value: string | number | string[];
  }>;
};

export type SpatialEyesContext = {
  includedItems: SpatialIncludedItem[];
  openComments: SpatialOpenComment[];
  activeReferences: SpatialActiveReference[];
  tasteSummary: SpatialTasteSummary | null;
};

export type BuildCanvasCompositeArgs = {
  /** Full canvas item list (used for target-relative sketch coordinates and z-order resolution). */
  items: readonly CanvasItem[];
  /** Optional explicit subset of items to draw on stage (defaults to all visible items in `items`). */
  stageItems?: readonly CanvasItem[];
  components?: ComponentMaster[];
  /** Project-scoped live design variables & active theme mode (Light/Dark/custom). */
  variableStore?: DesignVariableStore | null;
  bounds: CanvasRenderRegion;
  resolvedReferenceDataUrls?: ReadonlyMap<string, string>;
  annotateLabels?: boolean;
  breakpoint?: Breakpoint;
  /** Optional width override for a specific item (used when `get_render` passes custom `width`). */
  itemWidthOverride?: { itemId: string; width: number };
  /** When true, let a single anchor artboard expand stage height naturally (for standard artboard + sketch render). */
  allowNaturalStageHeight?: boolean;
  /** Item ID rendered in flow when `allowNaturalStageHeight` is true. */
  naturalFlowItemId?: string;
};

// ─── Geometry Helpers ────────────────────────────────────────────────────────

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isResolvedComment(item: CanvasItem): boolean {
  return item.kind === "note" && item.variant === "comment" && item.resolved === true;
}

function isFiniteRect(rect: CanvasRenderRegion | null | undefined): rect is CanvasRenderRegion {
  return Boolean(
    rect &&
      Number.isFinite(rect.x) &&
      Number.isFinite(rect.y) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height) &&
      rect.width > 0 &&
      rect.height > 0,
  );
}

/**
 * Resolve any `CanvasItem`'s absolute world-space bounding rectangle.
 * `SketchItem`s attached to a valid target resolve relative to that target's `(x, y)`.
 */
export function resolveItemWorldRect(
  item: CanvasItem,
  items: readonly CanvasItem[],
): CanvasRenderRegion {
  if (item.kind === "sketch") {
    const resolved = resolveSketchWorldRect(item, items);
    return {
      x: resolved.x,
      y: resolved.y,
      width: Math.max(1, resolved.width),
      height: Math.max(1, resolved.height),
    };
  }
  return {
    x: Number.isFinite(item.x) ? item.x : 0,
    y: Number.isFinite(item.y) ? item.y : 0,
    width: Number.isFinite(item.width) && item.width > 0 ? item.width : 1,
    height: Number.isFinite(item.height) && item.height > 0 ? item.height : 1,
  };
}

/** True when two non-empty axis-aligned rectangles overlap. */
export function rectsIntersect(a: CanvasRenderRegion, b: CanvasRenderRegion): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function unionRects(a: CanvasRenderRegion, b: CanvasRenderRegion): CanvasRenderRegion {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function clampStageBoundsAroundFocus(
  raw: CanvasRenderRegion,
  focus: CanvasRenderRegion,
): CanvasRenderRegion {
  const width = clamp(Math.ceil(raw.width), MIN_REGION_SIZE, MAX_STAGE_WIDTH);
  const height = clamp(Math.ceil(raw.height), MIN_REGION_SIZE, MAX_STAGE_HEIGHT);

  let x = Math.floor(raw.x);
  let y = Math.floor(raw.y);

  // If width was clamped down below raw.width, bias the window so `focus` stays in view.
  if (raw.width > width) {
    const focusCenterX = focus.x + focus.width / 2;
    const desiredX = Math.floor(focusCenterX - width / 2);
    const minAllowedX = Math.floor(raw.x);
    const maxAllowedX = Math.ceil(raw.x + raw.width) - width;
    x = clamp(desiredX, minAllowedX, Math.max(minAllowedX, maxAllowedX));
  }
  if (raw.height > height) {
    const focusCenterY = focus.y + focus.height / 2;
    const desiredY = Math.floor(focusCenterY - height / 2);
    const minAllowedY = Math.floor(raw.y);
    const maxAllowedY = Math.ceil(raw.y + raw.height) - height;
    y = clamp(desiredY, minAllowedY, Math.max(minAllowedY, maxAllowedY));
  }

  return { x, y, width, height };
}

/**
 * Compute stage bounds for rendering a single artboard/frame together with its
 * visible overlapping sketches at an explicit `renderWidth`:
 * - Starts from `{ x: targetRect.x, y: targetRect.y, width: renderWidth, height: Math.max(1, targetRect.height) }`
 *   so narrow overrides (e.g. `width: 390` on a desktop artboard) stay tight-fitted.
 * - Unions sketches intersecting the capped expansion window (`MAX_ITEM_SKETCH_EXPANSION`) without
 *   pulling distant sketches into bounds.
 * - Pins `x <= targetRect.x` and `y <= targetRect.y` (never recenters `y` below the artboard top)
 *   and allows tall artboards up to `maxStageHeight` (default `MAX_ITEM_OVERLAY_STAGE_HEIGHT = 6000`).
 */
export function computeItemOverlayStageBounds(
  items: readonly CanvasItem[],
  targetItem: CanvasItem,
  sketches: readonly SketchItem[],
  opts: {
    renderWidth: number;
    maxStageHeight?: number;
  },
): CanvasRenderRegion {
  const targetRect = resolveItemWorldRect(targetItem, items);
  const effectiveWidth = clamp(
    Math.round(Number.isFinite(opts.renderWidth) && opts.renderWidth > 0 ? opts.renderWidth : targetRect.width),
    MIN_REGION_SIZE,
    MAX_STAGE_WIDTH,
  );
  const effectiveTarget: CanvasRenderRegion = {
    x: targetRect.x,
    y: targetRect.y,
    width: effectiveWidth,
    height: Math.max(1, targetRect.height),
  };

  let minX = effectiveTarget.x;
  let minY = effectiveTarget.y;
  let maxX = effectiveTarget.x + effectiveTarget.width;
  let maxY = effectiveTarget.y + effectiveTarget.height;

  const capMinX = effectiveTarget.x - MAX_ITEM_SKETCH_EXPANSION;
  const capMinY = effectiveTarget.y - MAX_ITEM_SKETCH_EXPANSION;
  const capMaxX = effectiveTarget.x + effectiveTarget.width + MAX_ITEM_SKETCH_EXPANSION;
  const capMaxY = effectiveTarget.y + effectiveTarget.height + MAX_ITEM_SKETCH_EXPANSION;
  const expansionWindow: CanvasRenderRegion = {
    x: capMinX,
    y: capMinY,
    width: capMaxX - capMinX,
    height: capMaxY - capMinY,
  };

  for (const sketch of sketches) {
    const sr = resolveItemWorldRect(sketch, items);
    if (!rectsIntersect(sr, expansionWindow)) continue;
    minX = Math.min(minX, Math.max(capMinX, sr.x));
    minY = Math.min(minY, Math.max(capMinY, sr.y));
    maxX = Math.max(maxX, Math.min(capMaxX, sr.x + sr.width));
    maxY = Math.max(maxY, Math.min(capMaxY, sr.y + sr.height));
  }

  const maxStageHeight =
    typeof opts.maxStageHeight === "number" && Number.isFinite(opts.maxStageHeight) && opts.maxStageHeight >= MIN_REGION_SIZE
      ? Math.round(opts.maxStageHeight)
      : MAX_ITEM_OVERLAY_STAGE_HEIGHT;

  // Pin origin at or above/left of effectiveTarget (never shift y downward on tall artboards).
  const x = Math.floor(minX);
  const y = Math.floor(minY);
  const width = clamp(Math.ceil(maxX) - x, MIN_REGION_SIZE, MAX_STAGE_WIDTH);
  const height = clamp(Math.ceil(maxY) - y, MIN_REGION_SIZE, maxStageHeight);

  return { x, y, width, height };
}

/**
 * Find all visible `SketchItem`s (`visible !== false`) that either target `targetItemId`
 * directly OR whose resolved world rect intersects that item's world rect.
 */
export function findVisibleSketchesForItem(
  items: readonly CanvasItem[],
  targetItemId: string,
): SketchItem[] {
  const target = items.find((item) => item.id === targetItemId);
  if (!target) return [];
  const targetRect = resolveItemWorldRect(target, items);

  return items.filter((item): item is SketchItem => {
    if (item.kind !== "sketch") return false;
    if (item.visible === false) return false;
    if (item.id === targetItemId) return false;
    if (item.targetItemId === targetItemId) return true;
    return rectsIntersect(resolveItemWorldRect(item, items), targetRect);
  });
}

/**
 * Compute stage bounds and intersecting canvas items for:
 * - `sketchId`: unions the sketch with its valid `targetItemId` (if any), pads, and clamps.
 * - `region`: validates and clamps an explicit world-space rectangle.
 * - `itemId`: unions an item with its visible attached/overlapping sketches (expansion capped).
 */
export function computeRenderStageBounds(
  items: readonly CanvasItem[],
  opts: {
    sketchId?: string;
    region?: CanvasRenderRegion;
    itemId?: string;
    pad?: number;
  },
): StageBoundsResult | null {
  if (opts.sketchId) {
    const sketch = items.find(
      (item): item is SketchItem => item.kind === "sketch" && item.id === opts.sketchId,
    );
    if (!sketch) return null;

    const sketchRect = resolveItemWorldRect(sketch, items);
    const target = sketch.targetItemId
      ? items.find(
          (candidate) =>
            candidate.id === sketch.targetItemId &&
            candidate.id !== sketch.id &&
            isValidSketchTarget(candidate),
        ) ?? null
      : null;

    const combined = target
      ? unionRects(sketchRect, resolveItemWorldRect(target, items))
      : sketchRect;
    const pad =
      typeof opts.pad === "number" && Number.isFinite(opts.pad) && opts.pad >= 0
        ? opts.pad
        : DEFAULT_SKETCH_PAD;

    const padded: CanvasRenderRegion = {
      x: combined.x - pad,
      y: combined.y - pad,
      width: combined.width + pad * 2,
      height: combined.height + pad * 2,
    };
    const bounds = clampStageBoundsAroundFocus(padded, sketchRect);

    const intersectingItems = items.filter((item) => {
      if (isResolvedComment(item)) return false;
      if (item.kind === "sketch") {
        if (item.id === sketch.id) return true;
        if (item.visible === false) return false;
      }
      return rectsIntersect(resolveItemWorldRect(item, items), bounds);
    });

    return {
      bounds,
      anchorItemId: target ? target.id : sketch.id,
      intersectingItems,
    };
  }

  if (opts.region) {
    if (!isFiniteRect(opts.region)) return null;
    const bounds: CanvasRenderRegion = {
      x: Math.floor(opts.region.x),
      y: Math.floor(opts.region.y),
      width: clamp(Math.ceil(opts.region.width), MIN_REGION_SIZE, MAX_STAGE_WIDTH),
      height: clamp(Math.ceil(opts.region.height), MIN_REGION_SIZE, MAX_STAGE_HEIGHT),
    };

    const intersectingItems = items.filter((item) => {
      if (isResolvedComment(item)) return false;
      if (item.kind === "sketch" && item.visible === false) return false;
      return rectsIntersect(resolveItemWorldRect(item, items), bounds);
    });

    const anchor =
      intersectingItems.find(
        (item) =>
          item.kind === "artboard" ||
          item.kind === "frame" ||
          item.kind === "code" ||
          item.kind === "reference" ||
          item.kind === "sketch",
      ) ?? intersectingItems[0] ?? null;

    return {
      bounds,
      anchorItemId: anchor ? anchor.id : null,
      intersectingItems,
    };
  }

  if (opts.itemId) {
    const target = items.find((item) => item.id === opts.itemId);
    if (!target) return null;

    const targetRect = resolveItemWorldRect(target, items);
    const visibleSketches = findVisibleSketchesForItem(items, target.id);

    let minX = targetRect.x;
    let minY = targetRect.y;
    let maxX = targetRect.x + targetRect.width;
    let maxY = targetRect.y + targetRect.height;

    // Cap sketch expansion so a faraway or oversized sketch doesn't explode item bounds.
    const capMinX = targetRect.x - MAX_ITEM_SKETCH_EXPANSION;
    const capMinY = targetRect.y - MAX_ITEM_SKETCH_EXPANSION;
    const capMaxX = targetRect.x + targetRect.width + MAX_ITEM_SKETCH_EXPANSION;
    const capMaxY = targetRect.y + targetRect.height + MAX_ITEM_SKETCH_EXPANSION;
    const expansionWindow: CanvasRenderRegion = {
      x: capMinX,
      y: capMinY,
      width: capMaxX - capMinX,
      height: capMaxY - capMinY,
    };

    for (const sketch of visibleSketches) {
      const sr = resolveItemWorldRect(sketch, items);
      if (!rectsIntersect(sr, expansionWindow)) continue;
      minX = Math.min(minX, Math.max(capMinX, sr.x));
      minY = Math.min(minY, Math.max(capMinY, sr.y));
      maxX = Math.max(maxX, Math.min(capMaxX, sr.x + sr.width));
      maxY = Math.max(maxY, Math.min(capMaxY, sr.y + sr.height));
    }

    const pad =
      typeof opts.pad === "number" && Number.isFinite(opts.pad) && opts.pad >= 0
        ? opts.pad
        : 0;
    const padded: CanvasRenderRegion = {
      x: minX - pad,
      y: minY - pad,
      width: maxX - minX + pad * 2,
      height: maxY - minY + pad * 2,
    };
    const bounds = clampStageBoundsAroundFocus(padded, targetRect);

    const includedById = new Map<string, CanvasItem>();
    includedById.set(target.id, target);
    for (const sketch of visibleSketches) {
      includedById.set(sketch.id, sketch);
    }
    for (const item of items) {
      if (includedById.has(item.id)) continue;
      if (isResolvedComment(item)) continue;
      if (item.kind === "note" && item.targetItemId === target.id) {
        includedById.set(item.id, item);
      } else if (item.kind === "arrow" && rectsIntersect(resolveItemWorldRect(item, items), bounds)) {
        includedById.set(item.id, item);
      }
    }

    return {
      bounds,
      anchorItemId: target.id,
      intersectingItems: [...includedById.values()],
    };
  }

  return null;
}

// ─── Escaping & Presentation Helpers ─────────────────────────────────────────

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeColor(raw: unknown, fallback: string): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (SAFE_HEX_COLOR_RE.test(trimmed)) return trimmed;
  }
  return fallback;
}

function safeDataImageUrl(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
}

function isDarkHex(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : clean.slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return false;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 135;
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1))}…`;
}

function getDisplayName(item: CanvasItem): string | null {
  if (
    item.kind === "artboard" ||
    item.kind === "frame" ||
    item.kind === "text" ||
    item.kind === "code" ||
    item.kind === "sketch"
  ) {
    return item.name?.trim() || null;
  }
  if (item.kind === "reference") return item.title?.trim() || null;
  if (item.kind === "note") return item.text.trim().slice(0, 40) || null;
  return null;
}

function computeEffectiveZIndex(item: CanvasItem, allItems: readonly CanvasItem[]): number {
  const baseZ = Number.isFinite(item.zIndex) ? item.zIndex : 0;
  if (item.kind === "sketch" && item.targetItemId) {
    const target = allItems.find(
      (candidate) =>
        candidate.id === item.targetItemId &&
        candidate.id !== item.id &&
        isValidSketchTarget(candidate),
    );
    if (target) {
      const targetZ = Number.isFinite(target.zIndex) ? target.zIndex : 0;
      return Math.max(baseZ, targetZ + 1);
    }
  }
  return baseZ;
}

function renderCornerBadge(label: string): string {
  return `<div data-stage-label="true" style="position:absolute;top:4px;left:4px;z-index:9999;background:rgba(26,26,26,0.84);color:#FAFAF8;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;line-height:1.25;padding:2px 6px;border-radius:2px;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;pointer-events:none;">${escapeHtml(label)}</div>`;
}

function renderReferenceHtml(
  item: ReferenceItem,
  rect: CanvasRenderRegion,
  bounds: CanvasRenderRegion,
  zIndex: number,
  dataUrl: string | null,
  annotateLabels: boolean,
): string {
  const left = Math.round((rect.x - bounds.x) * 100) / 100;
  const top = Math.round((rect.y - bounds.y) * 100) / 100;
  const weight = getEffectiveReferenceWeight(item);
  const title = item.title?.trim() || item.id;
  const activeRoles = (item.roles ?? []).filter((r) => r !== "ignore");
  const annotation = item.annotation?.trim() ? truncateText(item.annotation, 90) : null;

  const mediaHtml = dataUrl
    ? `<img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(title)}" style="display:block;width:100%;height:100%;object-fit:cover;">`
    : `<div style="width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:16px;box-sizing:border-box;background:#EFEFEC;color:#6B6B6B;font-family:'${BASE_FONT_FAMILY}',system-ui,sans-serif;text-align:center;">
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.8px;color:#1A1A1A;">Reference Surface</div>
        <div style="font-size:12px;color:#6B6B6B;max-width:100%;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(truncateText(title, 60))}</div>
      </div>`;

  const regionsHtml = (item.regions ?? [])
    .map((region, idx) => {
      if (!region || !Array.isArray(region.bbox) || region.bbox.length !== 4) return "";
      const [rx, ry, rw, rh] = region.bbox;
      if (![rx, ry, rw, rh].every((n) => Number.isFinite(n))) return "";
      if (rw <= 0 || rh <= 0) return "";
      const nx = clamp(rx, 0, 1);
      const ny = clamp(ry, 0, 1);
      const nw = clamp(rw, 0, 1 - nx);
      const nh = clamp(rh, 0, 1 - ny);
      if (nw <= 0 || nh <= 0) return "";
      const roleLabel = typeof region.role === "string" ? region.role : "";
      return `<div data-xray-region-index="${idx}" data-xray-region-role="${escapeHtml(roleLabel)}" style="position:absolute;left:${(nx * 100).toFixed(2)}%;top:${(ny * 100).toFixed(2)}%;width:${(nw * 100).toFixed(2)}%;height:${(nh * 100).toFixed(2)}%;border:2px dashed #4B57DB;background:rgba(75,87,219,0.1);box-sizing:border-box;pointer-events:none;">
        <span style="position:absolute;top:2px;left:2px;background:#4B57DB;color:#FFFFFF;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;font-weight:600;line-height:1.25;padding:1px 5px;border-radius:2px;text-transform:uppercase;letter-spacing:0.4px;">${escapeHtml(roleLabel)}</span>
      </div>`;
    })
    .filter(Boolean)
    .join("");

  const pillParts: string[] = [truncateText(title, 36), weight];
  if (activeRoles.length > 0) {
    pillParts.push(`roles: ${activeRoles.join(", ")}`);
  }
  if (annotation) {
    pillParts.push(`"${annotation}"`);
  }

  const bottomPill = `<div style="position:absolute;left:6px;right:6px;bottom:6px;background:rgba(255,255,255,0.92);border:1px solid #E5E5E0;border-radius:3px;padding:4px 7px;font-family:'${BASE_FONT_FAMILY}',system-ui,sans-serif;font-size:10.5px;line-height:1.35;color:#1A1A1A;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none;">${escapeHtml(pillParts.join(" · "))}</div>`;

  return `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="reference" style="position:absolute;left:${left}px;top:${top}px;width:${rect.width}px;height:${rect.height}px;z-index:${zIndex};overflow:hidden;border:1px solid #E5E5E0;border-radius:4px;background:#F5F5F0;box-sizing:border-box;">
    ${mediaHtml}
    ${regionsHtml}
    ${bottomPill}
    ${annotateLabels ? renderCornerBadge(`[Ref: ${truncateText(title, 32)}]`) : ""}
  </div>`;
}

function renderCodeWireframeHtml(
  item: CodeItem,
  rect: CanvasRenderRegion,
  bounds: CanvasRenderRegion,
  zIndex: number,
  annotateLabels: boolean,
): string {
  const left = Math.round((rect.x - bounds.x) * 100) / 100;
  const top = Math.round((rect.y - bounds.y) * 100) / 100;
  const name = item.name?.trim() || "Code";
  const language = item.language?.trim() || "plaintext";
  const viewMode = item.viewMode ?? "code";

  let previewHost: string | null = null;
  if (item.previewUrl?.trim()) {
    try {
      const parsed = new URL(item.previewUrl.trim());
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        previewHost = parsed.host;
      }
    } catch {
      previewHost = null;
    }
  }

  // SECURITY: Never emit raw CodeItem HTML/scripts. Render escaped static text preview only.
  const previewLines = (item.content ?? "")
    .split(/\r?\n/)
    .slice(0, 8)
    .join("\n")
    .slice(0, 800);

  const metaLine = [
    language,
    viewMode,
    `${Math.round(rect.width)}×${Math.round(rect.height)}`,
    ...(previewHost ? [previewHost] : []),
  ].join(" · ");

  return `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="code" style="position:absolute;left:${left}px;top:${top}px;width:${rect.width}px;height:${rect.height}px;z-index:${zIndex};overflow:hidden;border:1px solid #E5E5E0;border-radius:4px;background:#FFFFFF;box-sizing:border-box;display:flex;flex-direction:column;">
    <div style="background:#F5F5F0;border-bottom:1px solid #EFEFEC;padding:${annotateLabels ? "24px 10px 8px" : "8px 10px"};display:flex;flex-direction:column;gap:2px;">
      <div style="font-family:'${BASE_FONT_FAMILY}',system-ui,sans-serif;font-size:12px;font-weight:600;color:#1A1A1A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(name)}</div>
      <div style="font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;color:#6B6B6B;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(metaLine)}</div>
    </div>
    <pre style="margin:0;padding:10px;flex:1;overflow:hidden;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:11px;line-height:1.45;color:#1A1A1A;background:#FAFAF8;white-space:pre-wrap;word-break:break-word;">${escapeHtml(previewLines || "// (empty code surface)")}</pre>
    ${annotateLabels ? renderCornerBadge(`[Code: ${truncateText(name, 32)}]`) : ""}
  </div>`;
}

function renderNoteHtml(
  item: NoteItem,
  rect: CanvasRenderRegion,
  bounds: CanvasRenderRegion,
  zIndex: number,
  commentNumber: number | null,
): string {
  // Skip resolved comment clutter.
  if (item.variant === "comment" && item.resolved === true) return "";

  const left = Math.round((rect.x - bounds.x) * 100) / 100;
  const top = Math.round((rect.y - bounds.y) * 100) / 100;

  if (item.variant === "comment") {
    const badgeNum = commentNumber ?? 1;
    const author = item.author?.trim() || "Comment";
    const repliesHtml = (item.replies ?? [])
      .slice(0, 3)
      .map(
        (reply) =>
          `<div style="margin-top:4px;padding-top:4px;border-top:1px solid #EFEFEC;font-size:11px;color:#6B6B6B;"><strong style="color:#1A1A1A;">${escapeHtml(reply.author || "Reply")}:</strong> ${escapeHtml(truncateText(reply.text || "", 120))}</div>`,
      )
      .join("");

    return `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="note" data-note-variant="comment" style="position:absolute;left:${left}px;top:${top}px;min-width:180px;max-width:260px;z-index:${zIndex};background:#FFFFFF;border:1.5px solid #4B57DB;border-radius:4px;padding:8px 10px;box-sizing:border-box;font-family:'${BASE_FONT_FAMILY}',system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
        <span style="display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 4px;border-radius:2px;background:#4B57DB;color:#FFFFFF;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;font-weight:600;">#${badgeNum}</span>
        <span style="font-size:11px;font-weight:600;color:#1A1A1A;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(author)}</span>
      </div>
      <div style="font-size:12px;line-height:1.45;color:#1A1A1A;word-break:break-word;">${escapeHtml(truncateText(item.text || "", 240))}</div>
      ${repliesHtml}
    </div>`;
  }

  const paper = safeColor(item.color, "#FAF3D8");
  const fg = isDarkHex(paper) ? "#F4F4F5" : "#1F1D1A";
  const border = isDarkHex(paper) ? "rgba(255,255,255,0.15)" : "rgba(0,0,0,0.12)";
  const authorHtml = item.author?.trim()
    ? `<div style="font-size:10px;font-weight:600;opacity:0.7;margin-bottom:4px;">${escapeHtml(item.author.trim())}</div>`
    : "";

  return `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="note" data-note-variant="sticky" style="position:absolute;left:${left}px;top:${top}px;width:${rect.width}px;height:${rect.height}px;z-index:${zIndex};overflow:hidden;background:${paper};color:${fg};border:1px solid ${border};border-radius:4px;padding:12px;box-sizing:border-box;font-family:'${BASE_FONT_FAMILY}',system-ui,sans-serif;font-size:12.5px;line-height:1.5;word-break:break-word;">
    ${authorHtml}
    <div>${escapeHtml(item.text || "")}</div>
  </div>`;
}

function renderArrowHtml(
  item: ArrowItem,
  rect: CanvasRenderRegion,
  bounds: CanvasRenderRegion,
  zIndex: number,
  markerIndex: number,
): string {
  const left = Math.round((rect.x - bounds.x) * 100) / 100;
  const top = Math.round((rect.y - bounds.y) * 100) / 100;
  const stroke = safeColor(item.color, "#6B6B6B");
  const markerId = `stage-arrow-${markerIndex}`;
  const midY = rect.height / 2;

  return `<svg data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="arrow" xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}" viewBox="0 0 ${rect.width} ${rect.height}" style="position:absolute;left:${left}px;top:${top}px;width:${rect.width}px;height:${rect.height}px;z-index:${zIndex};overflow:visible;pointer-events:none;">
    <defs>
      <marker id="${markerId}" markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto">
        <polygon points="0 0, 8 3, 0 6" fill="${stroke}" />
      </marker>
    </defs>
    <line x1="0" y1="${midY}" x2="${rect.width}" y2="${midY}" stroke="${stroke}" stroke-width="2" marker-end="url(#${markerId})" />
  </svg>`;
}

function renderSketchHtml(
  item: SketchItem,
  rect: CanvasRenderRegion,
  bounds: CanvasRenderRegion,
  zIndex: number,
  annotateLabels: boolean,
): string {
  const left = Math.round((rect.x - bounds.x) * 100) / 100;
  const top = Math.round((rect.y - bounds.y) * 100) / 100;

  const highlighterPaths: string[] = [];
  const inkPaths: string[] = [];

  for (const stroke of item.strokes) {
    // SECURITY & INVARIANT: Always derive `d` strictly from quantized `points` — never trust any `pathD`.
    const d = buildSmoothSketchPathD(stroke.points);
    if (!d) continue;
    const strokeColor = safeColor(stroke.color, "#1A1A1A");
    const strokeWidth = clamp(
      Number.isFinite(stroke.strokeWidth) ? stroke.strokeWidth : 2.5,
      1,
      24,
    );
    const pathEl = `<path d="${d}" fill="none" stroke="${strokeColor}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
    if (stroke.style === "highlighter") {
      highlighterPaths.push(pathEl);
    } else {
      inkPaths.push(pathEl);
    }
  }

  const highlighterGroup =
    highlighterPaths.length > 0
      ? `<g opacity="${SKETCH_HIGHLIGHTER_OPACITY}">${highlighterPaths.join("")}</g>`
      : "";
  const inkGroup = inkPaths.length > 0 ? `<g>${inkPaths.join("")}</g>` : "";

  const labelPill = item.label?.trim()
    ? `<div style="position:absolute;bottom:4px;left:4px;background:rgba(255,255,255,0.92);border:1px solid #E5E5E0;border-radius:3px;padding:2px 6px;font-family:'${BASE_FONT_FAMILY}',system-ui,sans-serif;font-size:11px;color:#1A1A1A;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(truncateText(item.label, 80))}</div>`
    : "";

  return `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="sketch" style="position:absolute;left:${left}px;top:${top}px;width:${rect.width}px;height:${rect.height}px;z-index:${zIndex};pointer-events:none;">
    <svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}" viewBox="0 0 ${rect.width} ${rect.height}" style="display:block;width:${rect.width}px;height:${rect.height}px;overflow:visible;">
      ${highlighterGroup}
      ${inkGroup}
    </svg>
    ${labelPill}
    ${annotateLabels ? renderCornerBadge(`[Sketch: ${truncateText(item.name || item.id, 32)}]`) : ""}
  </div>`;
}

// ─── Composite Document Builder ──────────────────────────────────────────────

/**
 * Build a locked-down static HTML document (plus its collected font family list)
 * compositing the requested canvas items into one Chromium render stage.
 */
export function buildCanvasComposite(args: BuildCanvasCompositeArgs): {
  html: string;
  fontFamilies: string[];
} {
  const allItems = args.items;
  const stageItems =
    args.stageItems ??
    allItems.filter((item) => !(item.kind === "sketch" && item.visible === false));
  const components = args.components ?? [];
  const variableStore = args.variableStore
    ? sanitizeDesignVariableStore(args.variableStore)
    : undefined;
  const bounds = args.bounds;
  const annotateLabels = args.annotateLabels !== false;

  // Sort by effective z-order ascending; non-sketches before sketches on tie, then original order.
  const ordered = stageItems
    .map((item, originalIndex) => ({
      item,
      originalIndex,
      effectiveZ: computeEffectiveZIndex(item, allItems),
    }))
    .sort((a, b) => {
      if (a.effectiveZ !== b.effectiveZ) return a.effectiveZ - b.effectiveZ;
      const aSketch = a.item.kind === "sketch" ? 1 : 0;
      const bSketch = b.item.kind === "sketch" ? 1 : 0;
      if (aSketch !== bSketch) return aSketch - bSketch;
      return a.originalIndex - b.originalIndex;
    });

  const resolvedTrees: DesignNode[] = [];
  const fragments: string[] = [];
  let commentCounter = 0;
  let arrowCounter = 0;

  for (const entry of ordered) {
    const { item, effectiveZ } = entry;
    const rect = resolveItemWorldRect(item, allItems);

    if (item.kind === "artboard" || item.kind === "frame" || item.kind === "text") {
      const rawTree = getNodeTree(item);
      if (!rawTree) continue;

      const bp: Breakpoint =
        args.breakpoint ?? (item.kind === "artboard" ? item.breakpoint : "desktop");
      const resolved = resolveBreakpointTree(resolveTree(rawTree, components), bp);
      const sanitized = sanitizeTreeStyles(resolved);
      resolvedTrees.push(sanitized);

      const nodeFragment = designNodeToHTML(sanitized, {
        outputMode: "fragment",
        nodeIdAttributes: true,
        ...(variableStore ? { variableStore } : {}),
      });

      const left = Math.round((rect.x - bounds.x) * 100) / 100;
      const top = Math.round((rect.y - bounds.y) * 100) / 100;
      const renderWidth =
        args.itemWidthOverride && args.itemWidthOverride.itemId === item.id
          ? args.itemWidthOverride.width
          : rect.width;

      const badgePrefix =
        item.kind === "artboard" ? "Artboard" : item.kind === "frame" ? "Frame" : "Text";
      const badge = annotateLabels
        ? renderCornerBadge(`[${badgePrefix}: ${truncateText(item.name || item.id, 32)}]`)
        : "";

      const isFlowAnchor =
        args.allowNaturalStageHeight === true && args.naturalFlowItemId === item.id;

      if (isFlowAnchor) {
        fragments.push(
          `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="${item.kind}" style="position:relative;margin-left:${left}px;margin-top:${top}px;width:${renderWidth}px;min-height:${rect.height}px;z-index:${effectiveZ};background:${item.kind === "artboard" ? "#FFFFFF" : "transparent"};">${nodeFragment}${badge}</div>`,
        );
      } else if (item.kind === "artboard") {
        fragments.push(
          `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="artboard" style="position:absolute;left:${left}px;top:${top}px;width:${renderWidth}px;min-height:${rect.height}px;z-index:${effectiveZ};background:#FFFFFF;">${nodeFragment}${badge}</div>`,
        );
      } else {
        fragments.push(
          `<div data-canvas-item-id="${escapeHtml(item.id)}" data-item-kind="${item.kind}" style="position:absolute;left:${left}px;top:${top}px;width:${renderWidth}px;height:${rect.height}px;z-index:${effectiveZ};overflow:hidden;">${nodeFragment}${badge}</div>`,
        );
      }
      continue;
    }

    if (item.kind === "reference") {
      const dataUrl = safeDataImageUrl(args.resolvedReferenceDataUrls?.get(item.id));
      fragments.push(
        renderReferenceHtml(item, rect, bounds, effectiveZ, dataUrl, annotateLabels),
      );
      continue;
    }

    if (item.kind === "code") {
      fragments.push(renderCodeWireframeHtml(item, rect, bounds, effectiveZ, annotateLabels));
      continue;
    }

    if (item.kind === "note") {
      if (item.variant === "comment" && !item.resolved) {
        commentCounter += 1;
      }
      const html = renderNoteHtml(
        item,
        rect,
        bounds,
        effectiveZ,
        item.variant === "comment" ? commentCounter : null,
      );
      if (html) fragments.push(html);
      continue;
    }

    if (item.kind === "arrow") {
      arrowCounter += 1;
      fragments.push(renderArrowHtml(item, rect, bounds, effectiveZ, arrowCounter));
      continue;
    }

    if (item.kind === "sketch") {
      fragments.push(renderSketchHtml(item, rect, bounds, effectiveZ, annotateLabels));
    }
  }

  // Synthesize a container node to collect font links & Unicode symbol fallbacks across all included DesignNode trees.
  const syntheticRoot: DesignNode = {
    id: "__composite_stage_root__",
    type: "frame",
    name: "CompositeStageRoot",
    style: {},
    children: resolvedTrees,
  };
  const extraFamilies = [BASE_FONT_FAMILY, "IBM Plex Mono"];
  const fontLinkHtml = designFontLinkTags(syntheticRoot, extraFamilies);
  const usesSymbols = treeUsesUnicodeSymbols(syntheticRoot);
  const symbolStack = usesSymbols
    ? `, ${SYMBOL_FALLBACK_FAMILIES.map((f) => `"${f}"`).join(", ")}`
    : "";

  const fontFamilies = Array.from(
    new Set([
      ...collectDesignFontFamilies(syntheticRoot),
      ...extraFamilies,
      ...(usesSymbols ? [...SYMBOL_FALLBACK_FAMILIES] : []),
    ]),
  );

  const stageStyle = args.allowNaturalStageHeight
    ? `position: relative; width: ${bounds.width}px; min-height: ${bounds.height}px; overflow-x: hidden; background: #FAFAF8; display: flow-root;`
    : `position: relative; width: ${bounds.width}px; height: ${bounds.height}px; overflow: hidden; background: #FAFAF8;`;

  const variableCss = variableStore ? buildVariableCssBlocks(variableStore).trim() : "";
  const indentedVariableCss = variableCss
    ? `\n${variableCss
        .split("\n")
        .map((line) => (line ? `  ${line}` : ""))
        .join("\n")}`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
${renderCspMetaTag("design")}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${fontLinkHtml}
<style>
  html, body { margin: 0; padding: 0; background: #FAFAF8; }
  body { font-family: "${BASE_FONT_FAMILY}"${symbolStack}, system-ui, sans-serif; }${indentedVariableCss}
  ${DETERMINISM_CSS}
</style>
</head>
<body>
<div data-canvas-stage="true" style="${stageStyle}">
${fragments.join("\n")}
</div>
</body>
</html>`;

  return { html, fontFamilies };
}

/**
 * Pure composite HTML document builder for server Chromium rendering.
 */
export function buildCanvasCompositeDocument(args: BuildCanvasCompositeArgs): string {
  return buildCanvasComposite(args).html;
}

// ─── Spatial & Eyes Context Builder ──────────────────────────────────────────

function buildTasteSummary(
  effectiveDesignState: EffectiveAgentDesignState | null | undefined,
): SpatialTasteSummary | null {
  if (!effectiveDesignState) return null;

  const taste = effectiveDesignState.effectiveTaste;
  const layered = effectiveDesignState.layeredTaste;
  const tokens = effectiveDesignState.effectiveTokens;

  const compiled = layered
    ? compileLayeredDirectives(layered, "balanced")
    : compileTasteToDirectives(taste, "balanced");
  const targets = taste
    ? tasteTargets(taste, { layered, fidelityMode: "balanced" }).targets
    : null;

  const repoFound = taste?.origin === "repo-seed" ? taste.repoFound : undefined;
  const tokenPalette = repoFound
    ? Object.values(repoFound.colors).map(({ value }) => value.toLowerCase())
    : isDefaultDesignTokens(tokens) ? [] : [
    tokens.colors?.background,
    tokens.colors?.surface,
    tokens.colors?.text,
    tokens.colors?.accent,
    tokens.colors?.secondary,
    tokens.colors?.border,
  ]
    .filter((hex): hex is string => typeof hex === "string" && hex.trim().length > 0)
    .map((hex) => hex.trim().toLowerCase());

  const palette = Array.from(
    new Set((targets?.palette && targets.palette.length > 0 ? targets.palette : tokenPalette)),
  );

  const headingFont =
    targets?.headingFont ??
    taste?.userOverrides?.headingFont ??
    taste?.typographyTraits?.recommendedPairings?.[0] ??
    tokens.typography?.fontFamily ??
    null;

  const bodyFont =
    targets?.bodyFont ??
    taste?.userOverrides?.bodyFont ??
    taste?.typographyTraits?.recommendedPairings?.[1] ??
    taste?.typographyTraits?.recommendedPairings?.[0] ??
    tokens.typography?.fontFamily ??
    null;

  return {
    hasTasteProfile: Boolean(taste),
    palette,
    fonts: {
      heading: headingFont,
      body: bodyFont,
    },
    density: taste?.userOverrides?.density ?? (repoFound ? null : taste?.layoutBias?.density) ?? null,
    colorMode: taste ? knownColorMode(taste) : null,
    hardDirectives: compiled.hard.slice(0, MAX_HARD_DIRECTIVES).map((d) => ({
      dimension: d.dimension,
      rule: d.rule,
      value: d.value,
    })),
  };
}

/**
 * Build compact structured Eyes context alongside a rendered PNG:
 * - `includedItems`: intersecting items with resolved world bounds and sketch metadata
 * - `openComments`: unresolved comment threads intersecting bounds or targeting included items
 * - `activeReferences`: non-muted references (overlapping first, then primary/default, max 6)
 * - `tasteSummary`: palette, fonts, density, color mode, and top hard directives
 */
export function buildSpatialEyesContext(args: {
  items: readonly CanvasItem[];
  bounds: CanvasRenderRegion;
  effectiveDesignState?: EffectiveAgentDesignState | null;
  /** Optional explicit included items (e.g. from `computeRenderStageBounds`). */
  includedItems?: readonly CanvasItem[];
}): SpatialEyesContext {
  const { items, bounds } = args;

  const rawIncluded = (
    args.includedItems ??
    items.filter((item) => {
      if (item.kind === "sketch" && item.visible === false) return false;
      return rectsIntersect(resolveItemWorldRect(item, items), bounds);
    })
  ).filter((item) => !isResolvedComment(item));

  const includedItemIds = new Set(rawIncluded.map((item) => item.id));

  const includedItems: SpatialIncludedItem[] = rawIncluded.map((item) => {
    const rect = resolveItemWorldRect(item, items);
    const base: SpatialIncludedItem = {
      id: item.id,
      kind: item.kind,
      name: getDisplayName(item),
      bounds: rect,
    };
    if (item.kind === "sketch") {
      base.targetItemId = item.targetItemId ?? null;
      base.strokeCount = item.strokes.length;
      if (item.label?.trim()) {
        base.label = item.label.trim();
      }
    }
    return base;
  });

  const openComments: SpatialOpenComment[] = items
    .filter((item): item is NoteItem => {
      if (item.kind !== "note" || item.variant !== "comment" || item.resolved) {
        return false;
      }
      if (!item.text.trim()) return false;
      if (item.targetItemId && includedItemIds.has(item.targetItemId)) return true;
      return rectsIntersect(resolveItemWorldRect(item, items), bounds);
    })
    .map((comment) => ({
      id: comment.id,
      text: comment.text.trim(),
      ...(comment.author?.trim() ? { author: comment.author.trim() } : {}),
      ...(comment.targetItemId ? { targetItemId: comment.targetItemId } : {}),
      ...(comment.targetNodeId ? { targetNodeId: comment.targetNodeId } : {}),
      ...(comment.replies && comment.replies.length > 0
        ? {
            replies: comment.replies.map((reply) => ({
              author: reply.author,
              text: reply.text,
            })),
          }
        : {}),
    }));

  const weightRank = (ref: ReferenceItem): number =>
    referenceSelectionRank(ref, getEffectiveReferenceWeight(ref));

  const activeReferences: SpatialActiveReference[] = items
    .filter(
      (item): item is ReferenceItem =>
        item.kind === "reference" && !isIgnoredOrMutedReference(item),
    )
    .map((ref, originalIndex) => ({
      ref,
      originalIndex,
      overlapping: rectsIntersect(resolveItemWorldRect(ref, items), bounds),
    }))
    .sort((a, b) => {
      if (a.overlapping !== b.overlapping) return a.overlapping ? -1 : 1;
      const wDiff = weightRank(a.ref) - weightRank(b.ref);
      if (wDiff !== 0) return wDiff;
      return a.originalIndex - b.originalIndex;
    })
    .slice(0, MAX_ACTIVE_REFERENCES)
    .map(({ ref, overlapping }) => ({
      id: ref.id,
      title: ref.title?.trim() || null,
      weight: getEffectiveReferenceWeight(ref),
      roles: (ref.roles ?? []).filter((r) => r !== "ignore"),
      annotation: ref.annotation?.trim() || null,
      regionCount: ref.regions?.length ?? 0,
      overlapping,
    }));

  const tasteSummary = buildTasteSummary(args.effectiveDesignState);

  return {
    includedItems,
    openComments,
    activeReferences,
    tasteSummary,
  };
}
