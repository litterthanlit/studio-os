// lib/canvas/asset-export.ts
// Pure SVG serializer + browser-safe PNG/WebP rasterizer for canvas items and DesignNodes.
// Safe to import in Node/tsx for SVG serialization and filename helpers.

import type { Breakpoint, DesignNode, SvgPrimitiveElement } from "./design-node";
import { resolveVariableValue, type DesignVariableStore } from "./design-variables";
import type { CanvasItem } from "./unified-canvas-state";
import { resolveIcon } from "./icon-registry";
import { iconSizeOf, iconStrokeWidthOf } from "./node-content-style";
import { resolveBreakpointTree } from "./responsive-tree";
import {
  isEditableVectorFrame,
  readStoredVectorDocument,
  vectorDocumentToSvgElements,
} from "./pen-path";
import {
  parseSafeSvgMarkup,
  sanitizeSvgElements,
  sanitizeSvgViewBox,
  svgToHtml,
} from "./safe-svg";

export type AssetExportFormat = "png" | "webp" | "svg";
export type AssetExportScale = 1 | 2 | 3;

const DEFAULT_VECTOR_VIEWBOX = "0 0 100 100";
const DEFAULT_SVG_COLOR = "#111111";
const TRANSPARENT_PIXEL_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const EXCLUDED_EDITOR_ATTRS = [
  "data-editor-overlay",
  "data-resize-handle",
  "data-breakout-badge",
  "data-selection-outline",
  "data-direct-handle",
] as const;

/**
 * Builds a clean kebab-case download filename. Appends `@2x`/`@3x` only for raster exports when scale > 1.
 */
export function buildAssetFilename(
  name: string,
  format: AssetExportFormat,
  scale: AssetExportScale = 1,
): string {
  const slug =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "export";
  const scaleSuffix = format !== "svg" && scale > 1 ? `@${scale}x` : "";
  return `${slug}${scaleSuffix}.${format}`;
}

/**
 * Resolves the underlying exportable vector/icon DesignNode for raw SVG export, if any.
 */
export function resolveSvgExportTarget(
  node: DesignNode,
  item?: CanvasItem | null,
): DesignNode | null {
  if (node.type === "svg" || node.type === "icon") {
    return node;
  }
  if (item && isEditableVectorFrame(item)) {
    const svgChild = item.children[0];
    return svgChild ?? null;
  }
  if (node.type === "frame" && node.children?.length === 1) {
    const onlyChild = node.children[0];
    if (onlyChild && (onlyChild.type === "svg" || onlyChild.type === "icon")) {
      return onlyChild;
    }
  }
  return null;
}

/**
 * True when the given node (or item) can be exported directly as standalone raw SVG.
 */
export function canExportRawSvg(
  node: DesignNode | null | undefined,
  item?: CanvasItem | null,
): boolean {
  if (!node) return false;
  return resolveSvgExportTarget(node, item) !== null;
}

function parseViewBoxDimensions(viewBox: string): { width: number; height: number } {
  const parts = viewBox.trim().split(/\s+/).map(Number);
  if (
    parts.length === 4 &&
    Number.isFinite(parts[2]) &&
    parts[2]! > 0 &&
    Number.isFinite(parts[3]) &&
    parts[3]! > 0
  ) {
    return { width: parts[2]!, height: parts[3]! };
  }
  return { width: 100, height: 100 };
}

function positiveFiniteDimension(...candidates: Array<unknown>): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return undefined;
}

function extractCssVarParts(value: string): { cssVar: string; fallback?: string } | null {
  const trimmed = value.trim();
  if (!/^var\s*\(/i.test(trimmed) || !trimmed.endsWith(")")) return null;
  const openIdx = trimmed.indexOf("(");
  const inner = trimmed.slice(openIdx + 1, -1).trim();
  if (!inner.startsWith("--")) return null;

  let depth = 0;
  let commaIdx = -1;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      commaIdx = i;
      break;
    }
  }

  if (commaIdx === -1) {
    return { cssVar: inner.trim() };
  }
  return {
    cssVar: inner.slice(0, commaIdx).trim(),
    fallback: inner.slice(commaIdx + 1).trim(),
  };
}

function resolveStandaloneColor(
  raw: string | undefined,
  variableStore: DesignVariableStore | null | undefined,
  fallback: string,
  depth = 0,
): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (depth > 4) return fallback;

  const varParts = extractCssVarParts(trimmed);
  if (!varParts) {
    return /var\s*\(\s*--/i.test(trimmed) ? fallback : trimmed;
  }

  if (variableStore) {
    const match = variableStore.variables.find((v) => v.cssVar === varParts.cssVar);
    if (match) {
      const resolved = resolveVariableValue(variableStore, match.id);
      if (typeof resolved === "string" && resolved.trim()) {
        return resolveStandaloneColor(
          resolved,
          variableStore,
          varParts.fallback ?? fallback,
          depth + 1,
        );
      }
    }
  }

  if (varParts.fallback) {
    return resolveStandaloneColor(varParts.fallback, variableStore, fallback, depth + 1);
  }

  return fallback;
}

function resolveBoundForeground(
  style: DesignNode["style"],
  variableStore: DesignVariableStore | null | undefined,
): string | undefined {
  const boundVarId = style.tokenBindings?.foreground;
  if (boundVarId && variableStore) {
    const resolved = resolveVariableValue(variableStore, boundVarId);
    if (typeof resolved === "string" && resolved.trim()) {
      const clean = resolveStandaloneColor(resolved, variableStore, "");
      if (clean) return clean;
    }
  }
  if (typeof style.foreground === "string" && style.foreground.trim()) {
    const clean = resolveStandaloneColor(style.foreground, variableStore, "");
    if (clean) return clean;
  }
  return undefined;
}

function resolveSvgElementColors(
  elements: SvgPrimitiveElement[],
  resolvedColor: string,
  variableStore?: DesignVariableStore | null,
): SvgPrimitiveElement[] {
  return elements.map((el) => {
    const rawFill = el.attrs.fill;
    const rawStroke = el.attrs.stroke;
    const nextFill =
      rawFill === "currentColor"
        ? resolvedColor
        : typeof rawFill === "string" && /var\s*\(\s*--/i.test(rawFill)
          ? resolveStandaloneColor(rawFill, variableStore, resolvedColor)
          : undefined;
    const nextStroke =
      rawStroke === "currentColor"
        ? resolvedColor
        : typeof rawStroke === "string" && /var\s*\(\s*--/i.test(rawStroke)
          ? resolveStandaloneColor(rawStroke, variableStore, resolvedColor)
          : undefined;

    if (nextFill === undefined && nextStroke === undefined) return el;
    return {
      ...el,
      attrs: {
        ...el.attrs,
        ...(nextFill !== undefined ? { fill: nextFill } : {}),
        ...(nextStroke !== undefined ? { stroke: nextStroke } : {}),
      },
    };
  });
}

/**
 * Serializes a vector or icon DesignNode into a clean standalone `<svg xmlns="http://www.w3.org/2000/svg" ...>` string.
 * Resolves `tokenBindings.foreground` and CSS `var(--...)` references so exported SVGs never contain
 * unresolved CSS custom properties. Returns null if the target cannot be exported as SVG or has no renderable elements.
 */
export function serializeNodeToStandaloneSvg(
  node: DesignNode,
  item?: CanvasItem | null,
  variableStore?: DesignVariableStore | null,
  breakpoint?: Breakpoint,
): string | null {
  const effectiveNode =
    breakpoint && breakpoint !== "desktop" ? resolveBreakpointTree(node, breakpoint) : node;
  const rawTarget = resolveSvgExportTarget(effectiveNode, item);
  if (!rawTarget) return null;
  const target =
    breakpoint && breakpoint !== "desktop"
      ? resolveBreakpointTree(rawTarget, breakpoint)
      : rawTarget;

  const targetFg = resolveBoundForeground(target.style, variableStore);
  const nodeFg = resolveBoundForeground(effectiveNode.style, variableStore);
  const fallbackColor = targetFg || nodeFg || DEFAULT_SVG_COLOR;

  if (target.type === "icon") {
    const icon = resolveIcon(target.content?.iconName ?? target.content?.icon ?? "");
    const strokeWidth = iconStrokeWidthOf(target);
    const defaultSize = iconSizeOf(target);
    const width =
      positiveFiniteDimension(
        target.style.width,
        target.style.fontSize,
        target.style.height,
        effectiveNode.style.width,
        item?.width,
      ) ?? defaultSize;
    const height =
      positiveFiniteDimension(
        target.style.height,
        target.style.fontSize,
        target.style.width,
        effectiveNode.style.height,
        item?.height,
      ) ?? defaultSize;

    return svgToHtml("0 0 24 24", icon.elements, {
      width: String(width),
      height: String(height),
      fill: "none",
      stroke: fallbackColor,
      strokeWidth,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    });
  }

  if (target.type === "svg") {
    const storedDoc = readStoredVectorDocument(target.content);
    let elements: SvgPrimitiveElement[] = storedDoc ? vectorDocumentToSvgElements(storedDoc) : [];
    let viewBox = target.content?.svgViewBox
      ? sanitizeSvgViewBox(target.content.svgViewBox, DEFAULT_VECTOR_VIEWBOX)
      : DEFAULT_VECTOR_VIEWBOX;

    if (elements.length === 0) {
      elements = sanitizeSvgElements(target.content?.svgElements);
    }
    if (elements.length === 0 && typeof target.content?.svgMarkup === "string") {
      const parsed = parseSafeSvgMarkup(target.content.svgMarkup);
      elements = parsed.elements;
      viewBox = target.content?.svgViewBox
        ? sanitizeSvgViewBox(target.content.svgViewBox, parsed.viewBox)
        : parsed.viewBox;
    }
    if (elements.length === 0) return null;

    const resolvedElements = resolveSvgElementColors(elements, fallbackColor, variableStore);
    const vbDims = parseViewBoxDimensions(viewBox);
    const width =
      positiveFiniteDimension(target.style.width, effectiveNode.style.width, item?.width) ??
      vbDims.width;
    const height =
      positiveFiniteDimension(target.style.height, effectiveNode.style.height, item?.height) ??
      vbDims.height;

    const needsInheritedStroke =
      !storedDoc &&
      resolvedElements.some((el) => el.attrs.fill == null && el.attrs.stroke == null);
    const explicitStroke = targetFg || (needsInheritedStroke ? fallbackColor : undefined);

    return svgToHtml(viewBox, resolvedElements, {
      width: String(width),
      height: String(height),
      fill: "none",
      ...(explicitStroke ? { stroke: explicitStroke } : {}),
    });
  }

  return null;
}

function escapeAttrSelector(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function readAncestorCanvasZoom(el: HTMLElement): number {
  const zoomHost = el.closest<HTMLElement>("[data-canvas-zoom]");
  if (zoomHost) {
    const parsed = Number(zoomHost.getAttribute("data-canvas-zoom"));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const surface = el.closest<HTMLElement>('[data-canvas-surface="true"]');
  if (surface && typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const tf = window.getComputedStyle(surface).transform;
    const match = tf && tf.match(/^matrix\(([^,]+),/);
    if (match) {
      const scaleX = Number(match[1]);
      if (Number.isFinite(scaleX) && scaleX > 0) return scaleX;
    }
  }
  return 1;
}

/**
 * Finds the rendered DOM element for an artboard, frame, or individual DesignNode on the canvas.
 */
export function findExportTargetElement(
  itemId: string,
  nodeId?: string | null,
): HTMLElement | null {
  if (typeof document === "undefined") return null;

  const escapedItemId = escapeAttrSelector(itemId);
  const itemEl = document.querySelector<HTMLElement>(`[data-canvas-item-id="${escapedItemId}"]`);

  if (nodeId) {
    const escapedNodeId = escapeAttrSelector(nodeId);
    const scoped = itemEl?.querySelector<HTMLElement>(`[data-node-id="${escapedNodeId}"]`);
    if (scoped) return scoped;
    return document.querySelector<HTMLElement>(`[data-node-id="${escapedNodeId}"]`);
  }

  if (!itemEl) return null;
  return (
    itemEl.querySelector<HTMLElement>('[data-canvas-artboard-body="true"]') ??
    itemEl.querySelector<HTMLElement>("[data-node-id]") ??
    itemEl
  );
}

export type TransformMatrix2D = {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
};

export type TransformedExportBox = {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
};

function snapNearInteger(value: number): number {
  const rounded = Math.round(value);
  if (Math.abs(value - rounded) < 1e-6) {
    return rounded === 0 ? 0 : rounded;
  }
  return value === 0 ? 0 : value;
}

/**
 * Computes the exact axis-aligned bounding box and translation offset needed to fit
 * a `baseW × baseH` element transformed by `matrix2d` around `(originX, originY)`
 * inside `[0, width] × [0, height]` with zero clipping.
 */
export function computeTransformedExportBox(
  baseW: number,
  baseH: number,
  matrix2d: TransformMatrix2D,
  originX = baseW / 2,
  originY = baseH / 2,
): TransformedExportBox {
  const safeW = Number.isFinite(baseW) && baseW > 0 ? baseW : 1;
  const safeH = Number.isFinite(baseH) && baseH > 0 ? baseH : 1;
  const ox = Number.isFinite(originX) ? originX : safeW / 2;
  const oy = Number.isFinite(originY) ? originY : safeH / 2;

  const { a, b, c, d, e, f } = matrix2d;
  const corners: ReadonlyArray<[number, number]> = [
    [0, 0],
    [safeW, 0],
    [safeW, safeH],
    [0, safeH],
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const [x, y] of corners) {
    const px = x - ox;
    const py = y - oy;
    const tx = ox + a * px + c * py + e;
    const ty = oy + b * px + d * py + f;
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }

  const width = Math.max(1, Math.ceil(maxX - minX - 1e-6));
  const height = Math.max(1, Math.ceil(maxY - minY - 1e-6));
  const offsetX = snapNearInteger(-minX);
  const offsetY = snapNearInteger(-minY);

  return { width, height, offsetX, offsetY };
}

function parseCssTransformMatrix2D(
  transform: string | null | undefined,
): TransformMatrix2D | null {
  if (!transform) return null;
  const trimmed = transform.trim();
  if (!trimmed || trimmed === "none") return null;

  if (typeof DOMMatrix !== "undefined") {
    try {
      const dm = new DOMMatrix(trimmed);
      if (
        Number.isFinite(dm.a) &&
        Number.isFinite(dm.b) &&
        Number.isFinite(dm.c) &&
        Number.isFinite(dm.d) &&
        Number.isFinite(dm.e) &&
        Number.isFinite(dm.f)
      ) {
        return { a: dm.a, b: dm.b, c: dm.c, d: dm.d, e: dm.e, f: dm.f };
      }
    } catch {
      // Fall through to pure matrix(...) parser.
    }
  }

  const m2d = trimmed.match(/^matrix\(([^)]+)\)$/i);
  if (m2d) {
    const nums = m2d[1]!.split(",").map((part) => Number(part.trim()));
    if (nums.length === 6 && nums.every(Number.isFinite)) {
      return {
        a: nums[0]!,
        b: nums[1]!,
        c: nums[2]!,
        d: nums[3]!,
        e: nums[4]!,
        f: nums[5]!,
      };
    }
  }

  const m3d = trimmed.match(/^matrix3d\(([^)]+)\)$/i);
  if (m3d) {
    const nums = m3d[1]!.split(",").map((part) => Number(part.trim()));
    if (nums.length === 16 && nums.every(Number.isFinite)) {
      return {
        a: nums[0]!,
        b: nums[1]!,
        c: nums[4]!,
        d: nums[5]!,
        e: nums[12]!,
        f: nums[13]!,
      };
    }
  }

  return null;
}

function isIdentityMatrix2D(m: TransformMatrix2D): boolean {
  const eps = 1e-6;
  return (
    Math.abs(m.a - 1) <= eps &&
    Math.abs(m.b) <= eps &&
    Math.abs(m.c) <= eps &&
    Math.abs(m.d - 1) <= eps &&
    Math.abs(m.e) <= eps &&
    Math.abs(m.f) <= eps
  );
}

function parseTransformOriginPx(
  origin: string | null | undefined,
  baseW: number,
  baseH: number,
): { ox: number; oy: number } {
  if (!origin) return { ox: baseW / 2, oy: baseH / 2 };
  const parts = origin.trim().split(/\s+/);
  const rawX = parts[0] ? parseFloat(parts[0]) : NaN;
  const rawY = parts[1] ? parseFloat(parts[1]) : NaN;
  return {
    ox: Number.isFinite(rawX) ? rawX : baseW / 2,
    oy: Number.isFinite(rawY) ? rawY : baseH / 2,
  };
}

/**
 * Captures a DOM element as a PNG or WebP raster blob at 1x/2x/3x pixelRatio,
 * excluding editor-only overlays, selection rings, and resize handles.
 */
export async function exportElementAsRaster(
  el: HTMLElement,
  options: {
    format: "png" | "webp";
    scale: AssetExportScale;
    backgroundColor?: string;
  },
): Promise<{
  blob: Blob;
  mimeType: "image/png" | "image/webp";
  width: number;
  height: number;
}> {
  if (typeof document === "undefined") {
    throw new Error("Raster export is only available in a browser environment.");
  }

  try {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
  } catch {
    // Proceed even if a remote font failed to settle.
  }

  const { toCanvas } = await import("html-to-image");
  const rect = el.getBoundingClientRect();
  const hasOffsetBox = el.offsetWidth > 0 && el.offsetHeight > 0;
  const zoom = !hasOffsetBox ? readAncestorCanvasZoom(el) : 1;
  const baseW = Math.max(1, hasOffsetBox ? el.offsetWidth : rect.width / zoom);
  const baseH = Math.max(1, hasOffsetBox ? el.offsetHeight : rect.height / zoom);

  const computedStyle =
    typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(el)
      : null;
  const matrix2d = hasOffsetBox ? parseCssTransformMatrix2D(computedStyle?.transform) : null;
  const hasNonIdentityTransform = Boolean(matrix2d && !isIdentityMatrix2D(matrix2d));

  let outW = Math.max(1, Math.round(baseW));
  let outH = Math.max(1, Math.round(baseH));
  let transformedBox: TransformedExportBox | null = null;

  if (hasNonIdentityTransform && matrix2d) {
    const { ox, oy } = parseTransformOriginPx(computedStyle?.transformOrigin, baseW, baseH);
    transformedBox = computeTransformedExportBox(baseW, baseH, matrix2d, ox, oy);
    outW = transformedBox.width;
    outH = transformedBox.height;
  }

  const filter = (domNode: Node): boolean => {
    if (typeof Element !== "undefined" && domNode instanceof Element) {
      for (const attr of EXCLUDED_EDITOR_ATTRS) {
        if (domNode.hasAttribute(attr)) return false;
      }
    }
    return true;
  };

  // Temporarily suppress editor selection outlines and zoom>1 inset selection box-shadows
  // on `el` and any selected descendants without altering authored outlines/shadows.
  const exportStyleEl = document.createElement("style");
  exportStyleEl.setAttribute("data-studio-export-style", "true");
  exportStyleEl.textContent =
    '[data-studio-exporting="true"] [data-node-selected="true"] { outline: none !important; outline-offset: 0 !important; }';

  const shadowNodes: Array<{ node: HTMLElement; prevBoxShadow: string }> = [];
  const shadowCandidates: HTMLElement[] = [];
  if (el.hasAttribute("data-selection-shadow")) {
    shadowCandidates.push(el);
  }
  el.querySelectorAll<HTMLElement>("[data-selection-shadow]").forEach((child) => {
    shadowCandidates.push(child);
  });

  const stripRootOutline =
    el.getAttribute("data-node-selected") === "true" || !el.style.outline;

  const baseOptions = {
    width: outW,
    height: outH,
    pixelRatio: options.scale,
    cacheBust: true,
    backgroundColor: options.backgroundColor,
    imagePlaceholder: TRANSPARENT_PIXEL_DATA_URI,
    style: transformedBox
      ? {
          position: "relative",
          left: `${transformedBox.offsetX}px`,
          top: `${transformedBox.offsetY}px`,
          right: "auto",
          bottom: "auto",
          margin: "0",
          width: `${baseW}px`,
          height: `${baseH}px`,
          boxSizing: "border-box",
          ...(stripRootOutline ? { outline: "none" } : {}),
        }
      : {
          position: "static",
          left: "auto",
          top: "auto",
          right: "auto",
          bottom: "auto",
          margin: "0",
          ...(stripRootOutline ? { outline: "none" } : {}),
        },
    filter,
  };

  let canvas: HTMLCanvasElement;
  document.documentElement.setAttribute("data-studio-exporting", "true");
  document.head.appendChild(exportStyleEl);
  for (const node of shadowCandidates) {
    shadowNodes.push({ node, prevBoxShadow: node.style.boxShadow });
    node.style.boxShadow = node.getAttribute("data-selection-shadow") ?? "";
  }

  try {
    try {
      canvas = await toCanvas(el, baseOptions);
    } catch {
      // Retry gracefully when cross-origin stylesheets/fonts or external <img> elements reject fetch.
      canvas = await toCanvas(el, {
        ...baseOptions,
        skipFonts: true,
        imagePlaceholder: TRANSPARENT_PIXEL_DATA_URI,
      });
    }
  } finally {
    for (const { node, prevBoxShadow } of shadowNodes) {
      node.style.boxShadow = prevBoxShadow;
    }
    exportStyleEl.remove();
    document.documentElement.removeAttribute("data-studio-exporting");
  }

  const requestedMime: "image/png" | "image/webp" =
    options.format === "webp" ? "image/webp" : "image/png";

  const encode = (mime: "image/png" | "image/webp"): Promise<Blob | null> =>
    new Promise((resolve) => canvas.toBlob(resolve, mime, 0.92));

  let blob = await encode(requestedMime);
  let mimeType: "image/png" | "image/webp" = requestedMime;

  if (requestedMime === "image/webp" && (!blob || blob.type !== "image/webp")) {
    blob = await encode("image/png");
    mimeType = "image/png";
  }

  if (!blob) {
    throw new Error("Failed to encode exported asset.");
  }

  return {
    blob,
    mimeType,
    width: Math.round(outW * options.scale),
    height: Math.round(outH * options.scale),
  };
}

/**
 * Triggers a client-side file download for the given Blob.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Copies an exported PNG blob (via ClipboardItem) or SVG blob (as text) to the system clipboard.
 */
export async function copyBlobToClipboard(blob: Blob): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard) return false;
  try {
    if (blob.type === "image/svg+xml" || blob.type.startsWith("text/")) {
      const text = await blob.text();
      await navigator.clipboard.writeText(text);
      return true;
    }
    if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard.write === "function") {
      const mimeType = blob.type || "image/png";
      await navigator.clipboard.write([new ClipboardItem({ [mimeType]: blob })]);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
