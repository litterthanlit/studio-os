// lib/repo/on-demand-capture.ts
// On-demand single-page capture (Pages browser) and opt-in Screen -> editable Design conversion.
// Pure placement & URL resolution helpers stay testable without React or a browser.

import type { ConvexReactClient } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ArtboardItem, CanvasItem, ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { captureBasePath, capturePageUrl, siteRelativePath } from "@/lib/repo/capture-paths";
import { isCaptureArtboard, isCaptureReference } from "@/lib/repo/resync-project";
import { requestCapture, uploadCaptures } from "@/lib/repo/setup-requests";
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

const SINGLE_PAGE_CONVERSION_DEADLINE_MS = 30_000;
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

/** Normalizes a user-entered or indexed route path so it starts with a single `/` and has no hash. */
export function normalizeUserCapturePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutHash = trimmed.split("#")[0]?.trim() ?? "";
  if (!withoutHash) return null;
  if (/^https?:\/\//i.test(withoutHash) || withoutHash.startsWith("//")) return null;
  const prefixed = withoutHash.startsWith("/") ? withoutHash : `/${withoutHash}`;
  const cleaned = prefixed.replace(/\/{2,}/g, "/");
  return cleaned.length > 1 ? cleaned.replace(/\/+$/, "") || "/" : "/";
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
 * Places an opt-in converted editable Design artboard next to its source Screen when space is
 * clear, otherwise cleanly to the right of all existing items without overlap. Checks the
 * Convex document size budget so dense conversions cannot break cloud persistence.
 */
export function placeConvertedEditableArtboard(
  existingItems: readonly CanvasItem[],
  sourceScreen: ReferenceItem,
  rawArtboard: ArtboardItem,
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

  const fitsBudget = utf8ByteLength(JSON.stringify([...existingItems, artboard])) <= MAX_MERGED_CANVAS_BYTES;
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

export type OnDemandPageCaptureResult =
  | { ok: true; placement: SingleScreenPlacement; canonicalPath: string }
  | { ok: false; error: string };

/** Captures a single route on demand as a faithful 1440×900 Screen (screenshot-first). */
export async function capturePageOnDemand(input: {
  baseUrl: string;
  path: string;
  convex: ConvexReactClient | null;
  convexProjectId: Id<"projects"> | null;
  existingItems: readonly CanvasItem[];
  signal: AbortSignal;
  requestCaptureImpl?: typeof requestCapture;
  uploadCapturesImpl?: typeof uploadCaptures;
}): Promise<OnDemandPageCaptureResult> {
  const cleanPath = normalizeUserCapturePath(input.path);
  if (!cleanPath || !capturePageUrl(input.baseUrl, cleanPath)) {
    return { ok: false, error: "Enter a site path starting with / (for example /pricing)." };
  }
  const doCapture = input.requestCaptureImpl ?? requestCapture;
  const doUpload = input.uploadCapturesImpl ?? uploadCaptures;
  const pages = await doCapture(input.baseUrl, [cleanPath], input.signal, { mode: "image" });
  if (input.signal.aborted) return { ok: false, error: "Capture cancelled." };
  if (!pages || pages.length === 0) return { ok: false, error: captureFailureMessage(null) };
  const page = pages[0]!;
  if (!page.ok) return { ok: false, error: captureFailureMessage(page.reason) };

  const refs = await doUpload([page], input.baseUrl, input.convex, input.convexProjectId, input.signal);
  if (input.signal.aborted) return { ok: false, error: "Capture cancelled." };
  const ref = refs[0];
  if (!ref) {
    return { ok: false, error: "Screenshot captured, but uploading it failed. Try again." };
  }
  const placement = placeSingleCapturedScreen(input.existingItems, ref, input.baseUrl);
  return { ok: true, placement, canonicalPath: page.path };
}

export type ConvertScreenResult =
  | { ok: true; artboard: ArtboardItem }
  | { ok: false; error: string };

/**
 * Opt-in conversion of a captured Screen into an editable DesignNode artboard using the live
 * page capture engine (`mode: "image+design"`). Runs for a single page so it gets the full
 * extraction budget instead of competing with 5 other pages during initial onboarding.
 */
export async function convertScreenToEditableOnDemand(input: {
  screen: ReferenceItem;
  fallbackBaseUrl?: string | null;
  existingItems: readonly CanvasItem[];
  signal: AbortSignal;
  requestCaptureImpl?: typeof requestCapture;
}): Promise<ConvertScreenResult> {
  const target = resolveCaptureTargetFromScreen(input.screen, input.fallbackBaseUrl);
  if (!target) {
    return { ok: false, error: "This screen does not have a public HTTPS URL to convert." };
  }
  const doCapture = input.requestCaptureImpl ?? requestCapture;
  const pages = await doCapture(target.baseUrl, [target.path], input.signal, {
    mode: "image+design",
    deadlineMs: SINGLE_PAGE_CONVERSION_DEADLINE_MS,
  });
  if (input.signal.aborted) return { ok: false, error: "Conversion cancelled." };
  if (!pages || pages.length === 0) return { ok: false, error: captureFailureMessage(null) };
  const page = pages[0]!;
  if (!page.ok) return { ok: false, error: captureFailureMessage(page.reason) };
  if (!page.tree) {
    return {
      ok: false,
      error: "Couldn't extract editable layers for this page (it may be too dense or canvas-rendered). Keep annotating the screen or ask your agent to redesign it.",
    };
  }

  const built = buildCaptureArtboards([page], [input.screen]);
  const rawArtboard = built.artboards[0];
  if (!rawArtboard) {
    return {
      ok: false,
      error: "This page's layer tree exceeded the canvas size limit. Keep using the screenshot or ask your agent to rebuild a section.",
    };
  }

  const { artboard, fitsBudget } = placeConvertedEditableArtboard(
    input.existingItems,
    input.screen,
    rawArtboard,
  );
  if (!fitsBudget) {
    return {
      ok: false,
      error: "Adding this editable copy would exceed the project canvas size limit. Remove unused designs or ask your agent to redesign a single section.",
    };
  }
  return { ok: true, artboard };
}
