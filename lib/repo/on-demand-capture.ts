// lib/repo/on-demand-capture.ts
// On-demand single-page capture (Pages browser) and opt-in Screen -> editable copy creation.
// Pure placement, validation, full-canvas size guard, and prompt insertion helpers stay testable without React.

import type { ConvexReactClient } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import type {
  ArtboardItem,
  CanvasItem,
  ReferenceItem,
  UnifiedCanvasState,
} from "@/lib/canvas/unified-canvas-state";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { captureBasePath, capturePageUrl, hasRouteParameters, siteRelativePath } from "@/lib/repo/capture-paths";
import { isCaptureArtboard, isCaptureReference } from "@/lib/repo/resync-project";
import { CAPTURE_SERVER_DEADLINE_MS, requestCapture, uploadCaptures } from "@/lib/repo/setup-requests";
import {
  buildCaptureArtboards,
  MAX_MERGED_CANVAS_BYTES,
  normalizeCaptureRoute,
  PAIR_GAP,
  PAIR_STRIDE_GAP,
  SCREEN_GAP,
  SCREEN_X,
  SCREEN_Y,
  utf8ByteLength,
} from "@/lib/repo/setup-steps";

/**
 * Single-page conversion request deadline: fits within the route's 60 s limit while matching the
 * server's 15 s per-page capture ceiling plus browser launch overhead.
 */
export const SINGLE_PAGE_CONVERSION_DEADLINE_MS = CAPTURE_SERVER_DEADLINE_MS;
const COLLISION_BUFFER = 120;

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function allocUniqueId(baseId: string, existingItems: readonly CanvasItem[]): string {
  const used = new Set(existingItems.map((item) => item.id));
  let id = baseId;
  for (let n = 2; used.has(id); n++) id = `${baseId}-${n}`;
  return id;
}

function maxZIndex(items: readonly CanvasItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.zIndex ?? 0), 0);
}

/**
 * Validates a user-entered route path for on-demand capture.
 * Rejects query parameters (`?`) and hash fragments (`#`) explicitly before capture or storage
 * so URL variants cannot silently overwrite a baseline screen or carry sensitive params.
 */
export function validateUserCapturePath(
  raw: string,
): { ok: true; path: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a site path starting with / (for example /pricing)." };
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("//")) {
    return { ok: false, error: "Enter a route path starting with / instead of a full URL." };
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    return {
      ok: false,
      error: "Query parameters and hash fragments aren't supported yet. Enter a plain route path like /pricing.",
    };
  }
  if (/[\\\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: "Route paths cannot contain spaces or backslashes." };
  }
  const prefixed = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const cleaned = prefixed.replace(/\/{2,}/g, "/");
  const normalized = cleaned.length > 1 ? cleaned.replace(/\/+$/, "") || "/" : "/";
  if (hasRouteParameters(normalized)) {
    return { ok: false, error: "Replace route parameters with real values, for example /posts/welcome." };
  }
  return { ok: true, path: normalized };
}

/** Normalizes a valid plain route path or returns null when invalid/unsupported. */
export function normalizeUserCapturePath(raw: string): string | null {
  const result = validateUserCapturePath(raw);
  return result.ok ? result.path : null;
}

/**
 * Checks whether the FULL serialized canvas state (including variables, agent directions, and all
 * items) stays within `MAX_MERGED_CANVAS_BYTES` (Convex 1 MiB document headroom).
 */
export function fitsFullCanvasBudget(
  canvasState: UnifiedCanvasState | null | undefined,
  nextItems: readonly CanvasItem[],
): boolean {
  const payload = canvasState ? { ...canvasState, items: nextItems } : { items: nextItems };
  return utf8ByteLength(JSON.stringify(payload)) <= MAX_MERGED_CANVAS_BYTES;
}

/**
 * Inserts a component/reference snippet into an existing prompt draft without discarding work in
 * progress. Inserts at `selection` when focused inside the textarea, or appends with a single
 * space when unfocused.
 */
export function insertIntoPromptDraft(
  draft: string,
  snippet: string,
  selection?: { start: number; end: number } | null,
): { value: string; cursor: number } {
  const cleanSnippet = snippet.trim();
  if (!cleanSnippet) return { value: draft, cursor: draft.length };
  if (!draft.trim()) {
    const value = `${cleanSnippet} `;
    return { value, cursor: value.length };
  }
  if (
    selection &&
    Number.isFinite(selection.start) &&
    Number.isFinite(selection.end) &&
    selection.start >= 0 &&
    selection.end >= selection.start &&
    selection.end <= draft.length
  ) {
    const before = draft.slice(0, selection.start);
    const after = draft.slice(selection.end);
    const needLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const needTrailingSpace = after.length > 0 ? !/^\s/.test(after) : true;
    const inserted = `${needLeadingSpace ? " " : ""}${cleanSnippet}${needTrailingSpace ? " " : ""}`;
    const value = `${before}${inserted}${after}`;
    return { value, cursor: before.length + inserted.length };
  }
  const sep = /\s$/.test(draft) ? "" : " ";
  const value = `${draft}${sep}${cleanSnippet} `;
  return { value, cursor: value.length };
}

function isHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Resolves the deployed site's base URL from a persisted `previewUrl` or, for older projects,
 * by stripping a captured Screen's route suffix from its `sourceUrl` (preserving any basePath
 * such as `https://user.github.io/repo`).
 */
export function inferSiteBaseUrl(
  previewUrl: string | null | undefined,
  items: readonly CanvasItem[],
): string | null {
  if (typeof previewUrl === "string" && previewUrl.trim() && isHttpsUrl(previewUrl.trim())) {
    return previewUrl.trim();
  }
  for (const item of items) {
    if (!isCaptureReference(item) || !item.sourceUrl || !isHttpsUrl(item.sourceUrl)) continue;
    const target = resolveCaptureTargetFromScreen(item, null);
    if (target?.baseUrl) return target.baseUrl;
  }
  return null;
}

/**
 * Derives `(baseUrl, path)` for a captured Screen so on-demand conversion and refresh hit the
 * exact deployed URL (including GitHub Pages subpaths like `/repo/`).
 */
export function resolveCaptureTargetFromScreen(
  screen: Pick<ReferenceItem, "sourceUrl" | "title">,
  fallbackBaseUrl?: string | null,
): { baseUrl: string; path: string } | null {
  const sourceUrl = screen.sourceUrl?.trim();
  if (!sourceUrl || !isHttpsUrl(sourceUrl)) return null;

  if (fallbackBaseUrl && isHttpsUrl(fallbackBaseUrl)) {
    const rel = siteRelativePath(fallbackBaseUrl, sourceUrl);
    if (rel && capturePageUrl(fallbackBaseUrl, rel)) {
      return { baseUrl: fallbackBaseUrl, path: rel };
    }
  }

  try {
    const parsed = new URL(sourceUrl);
    const fullPathname = parsed.pathname.replace(/\/{2,}/g, "/");
    const normFull = fullPathname.length > 1 ? fullPathname.replace(/\/+$/, "") || "/" : "/";
    const rawTitle = screen.title?.trim();
    if (rawTitle && rawTitle.startsWith("/")) {
      const normTitle = normalizeCaptureRoute(rawTitle);
      if (normTitle === "/") {
        const base = `${parsed.origin}${normFull === "/" ? "" : normFull}`;
        if (capturePageUrl(base, "/")) return { baseUrl: base, path: "/" };
      } else if (normFull === normTitle) {
        if (capturePageUrl(parsed.origin, normTitle)) return { baseUrl: parsed.origin, path: normTitle };
      } else if (normFull.endsWith(normTitle)) {
        const prefix = normFull.slice(0, normFull.length - normTitle.length).replace(/\/+$/, "");
        const base = `${parsed.origin}${prefix}`;
        if (capturePageUrl(base, normTitle)) return { baseUrl: base, path: normTitle };
      }
    }
    if (capturePageUrl(parsed.origin, normFull)) {
      return { baseUrl: parsed.origin, path: normFull };
    }
    return null;
  } catch {
    return null;
  }
}

/** Returns the normalized route path for a captured Screen on the canvas. */
export function screenRoutePath(
  screen: Pick<ReferenceItem, "sourceUrl" | "title">,
  baseUrl?: string | null,
): string | null {
  if (screen.sourceUrl && baseUrl) {
    const rel = siteRelativePath(baseUrl, screen.sourceUrl);
    if (rel) return normalizeCaptureRoute(rel);
  }
  if (screen.title?.trim().startsWith("/")) {
    return normalizeCaptureRoute(screen.title);
  }
  if (screen.sourceUrl) {
    try {
      const parsed = new URL(screen.sourceUrl);
      const basePath = baseUrl ? captureBasePath(baseUrl) : "/";
      let p = parsed.pathname;
      if (basePath && basePath !== "/" && p.startsWith(basePath)) {
        p = `/${p.slice(basePath.length)}`;
      }
      return normalizeCaptureRoute(p);
    } catch {
      return null;
    }
  }
  return null;
}

/** Finds an existing captured Screen on the canvas matching `routePath`. */
export function findCapturedScreenForRoute(
  items: readonly CanvasItem[],
  routePath: string,
  baseUrl?: string | null,
): ReferenceItem | null {
  const target = normalizeCaptureRoute(routePath);
  for (const item of items) {
    if (!isCaptureReference(item)) continue;
    if (screenRoutePath(item, baseUrl) === target) return item;
  }
  return null;
}

/** Finds an existing editable capture artboard on the canvas corresponding to `screen`. */
export function findConvertedArtboardForScreen(
  items: readonly CanvasItem[],
  screen: Pick<ReferenceItem, "sourceUrl" | "title">,
  baseUrl?: string | null,
): ArtboardItem | null {
  const target = screenRoutePath(screen, baseUrl);
  if (!target) return null;
  for (const item of items) {
    if (!isCaptureArtboard(item)) continue;
    const route = normalizeCaptureRoute(item.captureSourceRoute ?? item.name);
    if (route === target) return item;
  }
  return null;
}

export type SingleScreenPlacement =
  | { action: "update"; itemId: string; changes: Partial<ReferenceItem> }
  | { action: "add"; item: ReferenceItem };

/**
 * Places a single on-demand captured Screen cleanly: refreshes an existing Screen for the same
 * route in place, or adds a new full-size Screen clear of the Moodboard and existing items.
 */
export function placeSingleCapturedScreen(
  existingItems: readonly CanvasItem[],
  incoming: ReferenceItem,
  baseUrl?: string | null,
): SingleScreenPlacement {
  const route = screenRoutePath(incoming, baseUrl);
  const existing = route ? findCapturedScreenForRoute(existingItems, route, baseUrl) : null;
  if (existing) {
    return {
      action: "update",
      itemId: existing.id,
      changes: {
        imageUrl: incoming.imageUrl,
        sourceUrl: incoming.sourceUrl,
        storageId: incoming.storageId,
        contentHash: incoming.contentHash,
        title: incoming.title,
        referenceKind: existing.referenceKind ?? "current-screen",
        extracted: undefined,
        compositionAnalysis: undefined,
        perception: undefined,
      },
    };
  }

  const screens = existingItems.filter(isCaptureReference);
  let x = SCREEN_X;
  let y = SCREEN_Y;
  if (screens.length > 0) {
    const rightmost = screens.reduce((best, cur) => (cur.x + cur.width > best.x + best.width ? cur : best));
    x = rightmost.x + rightmost.width + SCREEN_GAP;
    y = rightmost.y;
  }

  const candidate = { x, y, width: incoming.width, height: incoming.height };
  if (existingItems.some((item) => rectsOverlap(item, candidate))) {
    x = Math.max(SCREEN_X, ...existingItems.map((item) => item.x + item.width + COLLISION_BUFFER));
  }

  return {
    action: "add",
    item: {
      ...incoming,
      id: allocUniqueId(incoming.id, existingItems),
      x,
      y,
      zIndex: maxZIndex(existingItems) + 1,
    },
  };
}

/**
 * Places an opt-in editable copy artboard next to its source Screen when space is clear,
 * otherwise cleanly to the right of all existing items without overlap. Checks the FULL
 * serialized canvas size budget (including variables and metadata) so cloud saves never break.
 */
export function placeConvertedEditableArtboard(
  existingItems: readonly CanvasItem[],
  sourceScreen: ReferenceItem,
  rawArtboard: ArtboardItem,
  canvasState?: UnifiedCanvasState | null,
): { artboard: ArtboardItem; fitsBudget: boolean } {
  const beside = {
    x: sourceScreen.x + sourceScreen.width + PAIR_GAP,
    y: sourceScreen.y,
    width: rawArtboard.width,
    height: rawArtboard.height,
  };
  const x = existingItems.some((item) => rectsOverlap(item, beside))
    ? Math.max(SCREEN_X, ...existingItems.map((item) => item.x + item.width + PAIR_STRIDE_GAP))
    : beside.x;

  const artboard: ArtboardItem = {
    ...rawArtboard,
    id: allocUniqueId(rawArtboard.id, existingItems),
    x,
    y: sourceScreen.y,
    zIndex: maxZIndex(existingItems) + 1,
  };

  const fitsBudget = fitsFullCanvasBudget(canvasState, [...existingItems, artboard]);
  return { artboard, fitsBudget };
}

function captureFailureMessage(reason: Extract<CapturedPage, { ok: false }>["reason"] | null): string {
  if (reason === "login_wall") {
    return "This page requires sign-in. Paste a screenshot of the signed-in view instead.";
  }
  if (reason === "timeout") {
    return "This page took too long to finish loading. Try again in a moment.";
  }
  if (reason === "http_error") {
    return "Could not load this page from the deployed site (it may return 404 or be private).";
  }
  return "Page capture is temporarily unavailable. Try again in a moment.";
}

function sameScreenRevision(
  started: Pick<ReferenceItem, "id" | "sourceUrl" | "contentHash" | "imageUrl">,
  current: CanvasItem | undefined | null,
): current is ReferenceItem {
  if (!current || !isCaptureReference(current) || current.id !== started.id) return false;
  if (started.sourceUrl !== current.sourceUrl) return false;
  if (started.contentHash !== current.contentHash) return false;
  if (started.imageUrl !== current.imageUrl) return false;
  return true;
}

export type OnDemandPageCaptureResult =
  | { ok: true; placement: SingleScreenPlacement; canonicalPath: string; requestedPath?: string }
  | { ok: false; error: string; stale?: boolean };

/** Captures a single route on demand as a faithful 1440×900 Screen (screenshot-first). */
export async function capturePageOnDemand(input: {
  baseUrl: string;
  path: string;
  convex: ConvexReactClient | null;
  convexProjectId: Id<"projects"> | null;
  existingItems: readonly CanvasItem[];
  /** Optional live canvas getter checked AFTER network completion to avoid stale placement/size checks. */
  getLatestState?: () => UnifiedCanvasState;
  /** Optional current-project guard checked AFTER network completion. */
  isStillCurrent?: () => boolean;
  /** When recapturing a specific existing Screen, discard late results if that Screen was removed or replaced. */
  expectedScreen?: Pick<ReferenceItem, "id" | "sourceUrl" | "contentHash" | "imageUrl"> | null;
  signal: AbortSignal;
  requestCaptureImpl?: typeof requestCapture;
  uploadCapturesImpl?: typeof uploadCaptures;
}): Promise<OnDemandPageCaptureResult> {
  const validated = validateUserCapturePath(input.path);
  if (!validated.ok) return { ok: false, error: validated.error };
  const cleanPath = validated.path;
  if (!capturePageUrl(input.baseUrl, cleanPath)) {
    return { ok: false, error: "Enter a site path starting with / (for example /pricing)." };
  }
  const doCapture = input.requestCaptureImpl ?? requestCapture;
  const doUpload = input.uploadCapturesImpl ?? uploadCaptures;
  const pages = await doCapture(input.baseUrl, [cleanPath], input.signal, { mode: "image" });
  if (input.signal.aborted || (input.isStillCurrent && !input.isStillCurrent())) {
    return { ok: false, error: "Capture cancelled.", stale: true };
  }
  if (!pages || pages.length === 0) return { ok: false, error: captureFailureMessage(null) };
  const page = pages[0]!;
  if (!page.ok) return { ok: false, error: captureFailureMessage(page.reason) };

  // The destination may only become known after a redirect. A custom path,
  // dynamic route or alias can refresh the same screen as a static row.
  const original = findCapturedScreenForRoute(input.existingItems, page.path, input.baseUrl);
  const stillCurrent = (items: readonly CanvasItem[]) => {
    const expected = input.expectedScreen;
    if (expected && !sameScreenRevision(expected, items.find((item) => item.id === expected.id))) return false;
    const current = findCapturedScreenForRoute(items, page.path, input.baseUrl);
    return original ? sameScreenRevision(original, current) : !current;
  };
  const changed = { ok: false, error: "This screen changed while capturing. Review it and try again.", stale: true } as const;
  if (!stillCurrent(input.getLatestState?.().items ?? input.existingItems)) return changed;
  const refs = await doUpload([page], input.baseUrl, input.convex, input.convexProjectId, input.signal);
  if (input.signal.aborted || (input.isStillCurrent && !input.isStillCurrent())) {
    return { ok: false, error: "Capture cancelled.", stale: true };
  }
  const ref = refs[0];
  if (!ref) {
    return { ok: false, error: "Screenshot captured, but uploading it failed. Try again." };
  }

  const latestState = input.getLatestState ? input.getLatestState() : null;
  const latestItems = latestState ? latestState.items : input.existingItems;
  if (!stillCurrent(latestItems)) return changed;

  const placement = placeSingleCapturedScreen(latestItems, ref, input.baseUrl);
  const nextItems =
    placement.action === "update"
      ? latestItems.map((item) =>
          item.id === placement.itemId && item.kind === "reference"
            ? { ...item, ...placement.changes }
            : item,
        )
      : [...latestItems, placement.item];

  if (!fitsFullCanvasBudget(latestState, nextItems)) {
    return {
      ok: false,
      error: "Adding this screen would exceed the project canvas size limit. Remove unused items before capturing more.",
    };
  }

  return {
    ok: true,
    placement,
    canonicalPath: page.path,
    ...(page.requestedPath ? { requestedPath: page.requestedPath } : {}),
  };
}

export type ConvertScreenResult =
  | { ok: true; artboard: ArtboardItem }
  | { ok: false; error: string; stale?: boolean };

/**
 * Opt-in creation of an editable DesignNode copy from a captured Screen (`mode: "image+design"`).
 * Re-validates active project, source screen identity/revision, non-overlapping placement, and
 * full serialized canvas size against the latest committed state before returning.
 */
export async function convertScreenToEditableOnDemand(input: {
  screen: ReferenceItem;
  fallbackBaseUrl?: string | null;
  existingItems: readonly CanvasItem[];
  /** Optional live canvas getter checked AFTER capture completes so removed/replaced screens never commit. */
  getLatestState?: () => UnifiedCanvasState;
  /** Optional current-project guard checked AFTER capture completes. */
  isStillCurrent?: () => boolean;
  signal: AbortSignal;
  requestCaptureImpl?: typeof requestCapture;
}): Promise<ConvertScreenResult> {
  const target = resolveCaptureTargetFromScreen(input.screen, input.fallbackBaseUrl);
  if (!target) {
    return { ok: false, error: "This screen does not have a public HTTPS URL to convert." };
  }
  const sourceSnapshot = {
    id: input.screen.id,
    sourceUrl: input.screen.sourceUrl,
    contentHash: input.screen.contentHash,
    imageUrl: input.screen.imageUrl,
  };
  const doCapture = input.requestCaptureImpl ?? requestCapture;
  const pages = await doCapture(target.baseUrl, [target.path], input.signal, {
    mode: "image+design",
    deadlineMs: SINGLE_PAGE_CONVERSION_DEADLINE_MS,
  });
  if (input.signal.aborted || (input.isStillCurrent && !input.isStillCurrent())) {
    return { ok: false, error: "Conversion cancelled.", stale: true };
  }
  if (!pages || pages.length === 0) return { ok: false, error: captureFailureMessage(null) };
  const page = pages[0]!;
  if (!page.ok) return { ok: false, error: captureFailureMessage(page.reason) };
  if (!page.tree) {
    return {
      ok: false,
      error: "Couldn't extract editable layers for this page (it may be too dense or canvas-rendered). Keep annotating the screen or ask your agent to redesign it.",
    };
  }

  const latestState = input.getLatestState ? input.getLatestState() : null;
  const latestItems = latestState ? latestState.items : input.existingItems;
  let currentSource = input.screen;
  if (latestState) {
    const found = latestItems.find((item) => item.id === sourceSnapshot.id);
    if (!sameScreenRevision(sourceSnapshot, found)) {
      return { ok: false, error: "Source screen was removed or changed during conversion.", stale: true };
    }
    currentSource = found;
  }

  const built = buildCaptureArtboards([page], [currentSource]);
  const rawArtboard = built.artboards[0];
  if (!rawArtboard) {
    return {
      ok: false,
      error: "This page's layer tree exceeded the canvas size limit. Keep using the screenshot or ask your agent to rebuild a section.",
    };
  }

  const { artboard, fitsBudget } = placeConvertedEditableArtboard(
    latestItems,
    currentSource,
    rawArtboard,
    latestState,
  );
  if (!fitsBudget) {
    return {
      ok: false,
      error: "Creating this editable copy would exceed the project canvas size limit. Remove unused designs or ask your agent to redesign a single section.",
    };
  }
  return { ok: true, artboard };
}
