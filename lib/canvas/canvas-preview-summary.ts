import { screenRoute } from "../cloud/canvas";
import { getNodeTree } from "./canvas-item-conversion";
import { decodeStoredCanvasState } from "./canvas-state-codec";
import { isCapturedPageReference } from "./reference-selection";
import type { CanvasItem } from "./unified-canvas-state";

export type ProjectPreviewRectKind = "artboard" | "frame" | "reference" | "text" | "code";

export type ProjectPreviewRect = {
  kind: ProjectPreviewRectKind;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
  fill?: string;
  hasChildren?: boolean;
};

export type ProjectPreviewSummary = {
  /** Public HTTP(S) cover image URL derived from canvas items only (never private captures or data URLs). */
  coverImageUrl?: string;
  /** The app's pages with their pictures, the cover's first. Unset on one from before Studio noted them. */
  pages?: { route: string; image: string }[];
  screenCount: number;
  frameCount: number;
  refCount: number;
  codeCount?: number;
  palette?: string[];
  rects?: ProjectPreviewRect[];
  updatedAt: number;
};

const PREVIEW_VIEW_W = 320;
const PREVIEW_VIEW_H = 200;
const PREVIEW_PAD = 20;
const MAX_PREVIEW_RECTS = 24;
const MAX_PREVIEW_PAGES = 12;
const MAX_COVER_URL_LENGTH = 2048;
const MAX_PALETTE_COLORS = 6;
const MAX_COLOR_LENGTH = 64;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Only persist lightweight, public HTTP(S) URLs on `projects.preview`.
 * Rejects inline `data:` URLs (which bloat the project row) and non-HTTP schemes.
 */
export function sanitizePreviewImageUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_COVER_URL_LENGTH) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  return trimmed;
}

export function sanitizePreviewColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_COLOR_LENGTH) return undefined;
  if (trimmed.toLowerCase() === "transparent") return undefined;
  if (/[;{}]/.test(trimmed)) return undefined;
  return trimmed;
}

export function sanitizePreviewPalette(colors: readonly unknown[] | undefined): string[] | undefined {
  if (!Array.isArray(colors) || colors.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of colors) {
    const clean = sanitizePreviewColor(entry);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_PALETTE_COLORS) break;
  }
  return out.length > 0 ? out : undefined;
}

type LooseCanvasItem = {
  id?: unknown;
  kind?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
  zIndex?: unknown;
  title?: unknown;
  imageUrl?: unknown;
  referenceKind?: unknown;
  captureSourceRoute?: unknown;
  pageTree?: { style?: { background?: unknown }; children?: unknown[] };
  style?: { background?: unknown };
  children?: unknown[];
};

function isLooseCapturedPage(item: LooseCanvasItem): boolean {
  if (item.kind !== "reference") return false;
  return isCapturedPageReference({
    id: typeof item.id === "string" ? item.id : "",
    referenceKind:
      item.referenceKind === "current-screen" || item.referenceKind === "inspiration"
        ? item.referenceKind
        : undefined,
  });
}

function normalizeRouteLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

function pickPublicCoverImageUrl(items: LooseCanvasItem[]): string | undefined {
  const captured = items.filter(isLooseCapturedPage);
  for (const ref of captured) {
    if (normalizeRouteLabel(ref.title) === "/") {
      const url = sanitizePreviewImageUrl(ref.imageUrl);
      if (url) return url;
    }
  }
  for (const ref of captured) {
    const url = sanitizePreviewImageUrl(ref.imageUrl);
    if (url) return url;
  }
  for (const item of items) {
    if (item.kind !== "reference" || isLooseCapturedPage(item)) continue;
    const url = sanitizePreviewImageUrl(item.imageUrl);
    if (url) return url;
  }
  return undefined;
}

function pictureByPage(items: LooseCanvasItem[]) {
  const pages = new Map<string, string>();
  for (const item of items) {
    // Older canvases don't say what kind of picture this is.
    const route = isLooseCapturedPage(item) ? screenRoute({ ...item, referenceKind: "current-screen" } as CanvasItem) : undefined;
    const image = sanitizePreviewImageUrl(item.imageUrl);
    if (route && image && !pages.has(route)) pages.set(route, image);
  }
  return [...pages].map(([route, image]) => ({ route, image }))
    .sort((a, b) => Number(b.route === "/") - Number(a.route === "/")).slice(0, MAX_PREVIEW_PAGES);
}

function buildCompactPreviewRects(items: LooseCanvasItem[]): ProjectPreviewRect[] {
  const candidates: LooseCanvasItem[] = [];
  for (const item of items) {
    const kind = item.kind;
    if (
      (kind === "artboard" ||
        kind === "frame" ||
        kind === "reference" ||
        kind === "text" ||
        kind === "code") &&
      typeof item.x === "number" &&
      Number.isFinite(item.x) &&
      typeof item.y === "number" &&
      Number.isFinite(item.y)
    ) {
      candidates.push(item);
    }
  }
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    const az = typeof a.zIndex === "number" && Number.isFinite(a.zIndex) ? a.zIndex : 0;
    const bz = typeof b.zIndex === "number" && Number.isFinite(b.zIndex) ? b.zIndex : 0;
    return az - bz;
  });

  const limited = candidates.slice(0, MAX_PREVIEW_RECTS);
  const normalized = limited.map((item) => {
    const fallbackW = item.kind === "text" ? 180 : 320;
    const fallbackH = item.kind === "text" ? 36 : 200;
    const w =
      typeof item.width === "number" && Number.isFinite(item.width) && item.width > 0
        ? item.width
        : fallbackW;
    const h =
      typeof item.height === "number" && Number.isFinite(item.height) && item.height > 0
        ? item.height
        : fallbackH;
    return { item, x: item.x as number, y: item.y as number, w, h };
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of normalized) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }

  const bboxW = Math.max(maxX - minX, 1);
  const bboxH = Math.max(maxY - minY, 1);
  const availW = PREVIEW_VIEW_W - PREVIEW_PAD * 2;
  const availH = PREVIEW_VIEW_H - PREVIEW_PAD * 2;
  const scale = Math.min(availW / bboxW, availH / bboxH, 1);
  const offsetX = (PREVIEW_VIEW_W - bboxW * scale) / 2;
  const offsetY = (PREVIEW_VIEW_H - bboxH * scale) / 2;

  return normalized.map(({ item, x, y, w, h }) => {
    const kind = item.kind as ProjectPreviewRectKind;
    const leftPct = round1(((offsetX + (x - minX) * scale) / PREVIEW_VIEW_W) * 100);
    const topPct = round1(((offsetY + (y - minY) * scale) / PREVIEW_VIEW_H) * 100);
    const widthPct = round1(Math.max(((w * scale) / PREVIEW_VIEW_W) * 100, 1.5));
    const heightPct = round1(Math.max(((h * scale) / PREVIEW_VIEW_H) * 100, 1.5));

    if (kind === "artboard") {
      let tree: ReturnType<typeof getNodeTree> = null;
      try {
        tree = getNodeTree(item as CanvasItem);
      } catch {
        tree = null;
      }
      const fill = sanitizePreviewColor(tree?.style?.background);
      const hasChildren = Array.isArray(tree?.children) && tree.children.length > 0;
      return {
        kind,
        leftPct,
        topPct,
        widthPct,
        heightPct,
        ...(fill ? { fill } : {}),
        ...(hasChildren ? { hasChildren: true } : {}),
      };
    }

    if (kind === "frame") {
      const fill = sanitizePreviewColor(item.style?.background);
      const hasChildren = Array.isArray(item.children) && item.children.length > 0;
      return {
        kind,
        leftPct,
        topPct,
        widthPct,
        heightPct,
        ...(fill ? { fill } : {}),
        ...(hasChildren ? { hasChildren: true } : {}),
      };
    }

    return { kind, leftPct, topPct, widthPct, heightPct };
  });
}

function extractPaletteFromVariables(state: Record<string, unknown>): string[] | undefined {
  const store = state.variables;
  if (!store || typeof store !== "object" || Array.isArray(store)) return undefined;
  const vars = (store as { variables?: unknown }).variables;
  const activeModeId = (store as { activeModeId?: unknown }).activeModeId;
  if (!Array.isArray(vars) || vars.length === 0) return undefined;
  const preferred = new Set(["accent", "primary", "background", "surface", "foreground", "secondary"]);
  const colors: string[] = [];
  for (const v of vars) {
    if (!v || typeof v !== "object") continue;
    const rec = v as { type?: unknown; name?: unknown; values?: Record<string, unknown> };
    if (rec.type !== "color" || !rec.values || typeof rec.values !== "object") continue;
    const name = typeof rec.name === "string" ? rec.name.trim().toLowerCase() : "";
    if (!preferred.has(name) && colors.length >= 4) continue;
    const modeKey =
      typeof activeModeId === "string" && activeModeId in rec.values
        ? activeModeId
        : Object.keys(rec.values)[0];
    if (!modeKey) continue;
    const value = sanitizePreviewColor(rec.values[modeKey]);
    if (value) colors.push(value);
  }
  return sanitizePreviewPalette(colors);
}

/**
 * Builds a small, server-storable preview summary from a canvas state (decoded object or JSON string).
 * Intended to be denormalized onto `projects.preview` so `/home` renders covers, counts, and minimaps
 * in one cheap index query without downloading megabytes of `canvasDocuments`.
 */
export function buildProjectPreviewSummary(
  storedOrDecodedState: unknown,
  opts: { palette?: readonly unknown[]; now?: number } = {},
): ProjectPreviewSummary {
  const decoded = decodeStoredCanvasState(storedOrDecodedState);
  const record =
    decoded && typeof decoded === "object" && !Array.isArray(decoded)
      ? (decoded as Record<string, unknown>)
      : null;
  const items: LooseCanvasItem[] = Array.isArray(record?.items)
    ? (record.items as LooseCanvasItem[])
    : [];

  const capturedScreens = items.filter(isLooseCapturedPage);
  const capturedRoutes = new Set<string>();
  for (const screen of capturedScreens) {
    const route = normalizeRouteLabel(screen.title);
    if (route) capturedRoutes.add(route);
  }

  let uncapturedArtboards = 0;
  let frameCount = 0;
  let refCount = 0;
  let codeCount = 0;
  for (const item of items) {
    if (item.kind === "artboard") {
      const route = normalizeRouteLabel(item.captureSourceRoute);
      if (!route || !capturedRoutes.has(route)) {
        uncapturedArtboards += 1;
      }
    } else if (item.kind === "frame") {
      frameCount += 1;
    } else if (item.kind === "reference") {
      if (!isLooseCapturedPage(item)) {
        refCount += 1;
      }
    } else if (item.kind === "code") {
      codeCount += 1;
    }
  }

  const coverImageUrl = pickPublicCoverImageUrl(items);
  const pages = pictureByPage(items);
  const rects = buildCompactPreviewRects(items);
  const palette =
    sanitizePreviewPalette(opts.palette) ??
    (record ? extractPaletteFromVariables(record) : undefined);

  return {
    ...(coverImageUrl ? { coverImageUrl } : {}),
    ...(pages.length > 0 ? { pages } : {}),
    screenCount: capturedScreens.length + uncapturedArtboards,
    frameCount,
    refCount,
    ...(codeCount > 0 ? { codeCount } : {}),
    ...(palette ? { palette } : {}),
    ...(rects.length > 0 ? { rects } : {}),
    updatedAt: opts.now ?? Date.now(),
  };
}
