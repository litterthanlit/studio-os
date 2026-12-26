// lib/repo/setup-steps.ts
// Pure reducers for the "Reading your repo" progress view: which step is running, what each found,
// and which deployed pages were captured. Safe for client components and proofs.

import { isSafeVariableColor } from "@/lib/canvas/design-variables";
import { withUpdatedTree } from "@/lib/canvas/canvas-item-conversion";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import {
  MOODBOARD_X,
  MOODBOARD_WIDTH,
  type ArtboardItem,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { CAPTURE_REFERENCE_ID_PREFIX } from "@/lib/canvas/reference-selection";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { capturePageUrl, prioritizeCapturablePaths, siteRelativePath } from "@/lib/repo/capture-paths";
import { COLOR_ROLE_VARS, COLOR_ROLES } from "@/lib/repo/repo-found";
import { countComponentSources, type RepoAnalysisResult } from "@/lib/repo/repo-types";

export type SetupStepId = "read" | "tokens" | "pages" | "components" | "capture" | "taste";
export type SetupStepStatus = "todo" | "active" | "done" | "skipped";

/** A deployed page in the right column: waiting, its thumbnail, or why there is none. */
export type SetupPage = {
  path: string;
  status: "pending" | "captured" | "failed" | "skipped";
  imageUrl?: string;
  reason?: Extract<CapturedPage, { ok: false }>["reason"];
};

export type SetupState = {
  steps: Record<SetupStepId, { status: SetupStepStatus; count?: string; label?: string }>;
  /** Set when the repo holds more than one app: the designer picks one before anything is read. */
  appRoots: string[] | null;
  previewUrl: string | null;
  pages: SetupPage[];
  /** True when GitHub truncated the recursive git tree for the analyzed scope. */
  treeTruncated?: boolean;
  /** Non-fatal warnings from repository analysis (e.g. truncated git tree). */
  warnings?: string[];
};

export const SETUP_STEP_IDS: readonly SetupStepId[] = ["read", "tokens", "pages", "components", "capture", "taste"];

const LABELS: Record<SetupStepId, string> = {
  read: "Reading your code",
  tokens: "Colors and fonts",
  pages: "Finding your pages",
  components: "Indexing components",
  capture: "Capturing pages",
  taste: "Building your taste profile",
};

export function stepLabel(id: SetupStepId): string {
  return LABELS[id];
}

export function initialSetupState(): SetupState {
  return {
    steps: {
      read: { status: "active" },
      tokens: { status: "todo" },
      pages: { status: "todo" },
      components: { status: "todo" },
      capture: { status: "todo" },
      taste: { status: "todo" },
    },
    appRoots: null,
    previewUrl: null,
    pages: [],
  };
}

export function applyAppRoots(state: SetupState, appRoots: string[]): SetupState {
  return { ...state, appRoots };
}

export function applyWarnings(
  state: SetupState,
  warnings?: string[],
  treeTruncated?: boolean,
): SetupState {
  const cleanWarnings = (warnings ?? []).filter((w) => w.trim().length > 0);
  return {
    ...state,
    ...(treeTruncated ? { treeTruncated: true } : { treeTruncated: undefined }),
    ...(cleanWarnings.length > 0 ? { warnings: cleanWarnings } : { warnings: undefined }),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function foundCount({ stats, fonts }: RepoAnalysisResult): string {
  if (stats.cssVarCount === 0 && fonts.length === 0) return "None found";
  return `${plural(stats.cssVarCount, "color", "colors")}, ${plural(fonts.length, "font", "fonts")}`;
}

/** The analysis answers the first four steps at once; capture starts with the pages it can reach. */
export function applyAnalysis(state: SetupState, analysis: RepoAnalysisResult): SetupState {
  const { scannedFileCount, repoFileCount = scannedFileCount } = analysis.stats;
  const { read, inferred } = countComponentSources(analysis.components);
  return {
    ...state,
    appRoots: null,
    steps: {
      ...state.steps,
      read: {
        status: "done",
        count: repoFileCount > scannedFileCount
          ? `${scannedFileCount} of ${repoFileCount} files`
          : plural(scannedFileCount, "file", "files"),
      },
      tokens: { status: "done", count: foundCount(analysis) },
      pages: { status: "done", count: plural(analysis.routes.length, "page", "pages") },
      components: {
        status: "done",
        count: inferred > 0 ? `${read} read, ${inferred} guessed` : String(analysis.components.length),
      },
      capture: { status: "active" },
    },
    pages: prioritizeCapturablePaths(analysis.routes).map((path) => ({ path, status: "pending" })),
  };
}

/** A public deployment can serve a homepage even when the repo uses an unrecognized router. */
export function applyPreviewUrl(state: SetupState, previewUrl: string | null): SetupState {
  if (previewUrl) return {
    ...state,
    previewUrl,
    pages: state.pages.length ? state.pages : [{ path: "/", status: "pending" }],
  };
  return {
    ...state,
    previewUrl: null,
    steps: { ...state.steps, capture: { status: "skipped", count: "No deployed site found" } },
    pages: state.pages.map((page) => ({ ...page, status: "skipped" })),
  };
}

/**
 * The capture response: thumbnails for captured pages, failures for the rest it answered,
 * skipped for pages it left out. Done when at least one page landed, else skipped.
 * When live navigation discovery returns canonical redirected or newly discovered screens,
 * they replace skipped duplicates or append so the progress thumbnails reflect what was captured.
 */
export function applyCapture(state: SetupState, pages: CapturedPage[], total: number): SetupState {
  const byPath = new Map<string, CapturedPage>();
  const byRequestedPath = new Map<string, CapturedPage>();
  for (const page of pages) {
    if (!byPath.has(page.path)) byPath.set(page.path, page);
    if (page.ok && page.requestedPath && !byRequestedPath.has(page.requestedPath)) {
      byRequestedPath.set(page.requestedPath, page);
    }
  }
  const captured = pages.filter((page) => page.ok).length;
  const designed = pages.filter((page) => page.ok && Boolean(page.tree)).length;
  const effectiveTotal = total <= 0 && captured === 0 ? 0 : Math.max(total, captured);
  const captureStep =
    effectiveTotal <= 0
      ? { status: "skipped" as const }
      : designed > 0
        ? { status: "done" as const, label: "Turning pages into designs", count: `${designed} of ${effectiveTotal}` }
        : { status: captured > 0 ? ("done" as const) : ("skipped" as const), count: `${captured} of ${effectiveTotal}` };

  const consumed = new Set<CapturedPage>();
  const seenPaths = new Set<string>();
  const mapped: SetupPage[] = [];
  for (const page of state.pages) {
    const result = byPath.get(page.path) ?? byRequestedPath.get(page.path);
    if (!result) {
      mapped.push({ ...page, status: "skipped" });
      continue;
    }
    if (consumed.has(result)) continue;
    consumed.add(result);
    seenPaths.add(result.path);
    mapped.push(
      result.ok
        ? { path: result.path, status: "captured", imageUrl: `data:image/jpeg;base64,${result.jpegBase64}` }
        : { path: result.path, status: "failed", reason: result.reason },
    );
  }
  const extras = pages
    .filter((page): page is Extract<CapturedPage, { ok: true }> => page.ok && !consumed.has(page) && !seenPaths.has(page.path))
    .map((page): SetupPage => ({
      path: page.path,
      status: "captured",
      imageUrl: `data:image/jpeg;base64,${page.jpegBase64}`,
    }));
  const nextPages =
    extras.length > 0
      ? [...mapped.filter((page) => page.status !== "skipped"), ...extras]
      : mapped;

  return {
    ...state,
    steps: {
      ...state.steps,
      capture: captureStep,
    },
    pages: nextPages,
  };
}

/** Capture unavailable (503), rate limited (429), failed or past the wait: skipped, never an error. */
export function skipCapture(state: SetupState): SetupState {
  return {
    ...state,
    steps: { ...state.steps, capture: { status: "skipped", count: "Skipped" } },
    pages: state.pages.map((page) => (page.status === "pending" ? { ...page, status: "skipped" } : page)),
  };
}

/** Last step: the project, its taste profile and references are saved, then the canvas opens. */
export function applyCreating(state: SetupState): SetupState {
  const steps = { ...state.steps };
  for (const id of SETUP_STEP_IDS) {
    if (steps[id].status === "active" || steps[id].status === "todo") steps[id] = { ...steps[id], status: "skipped" };
  }
  steps.taste = { status: "active" };
  return { ...state, steps };
}

export function activeStepLabel(state: SetupState): string | null {
  const active = SETUP_STEP_IDS.find((id) => state.steps[id].status === "active");
  if (!active) return null;
  return state.steps[active].label ?? stepLabel(active);
}

/** Share of steps finished (done or skipped), 0 to 1. */
export function setupProgress(state: SetupState): number {
  const finished = SETUP_STEP_IDS.filter((id) => state.steps[id].status === "done" || state.steps[id].status === "skipped").length;
  return finished / SETUP_STEP_IDS.length;
}

/** Rough seconds left: reading takes about 10 s, capture waits at most `captureWaitMs`. */
export function estimateSecondsLeft(state: SetupState, msInActiveStep: number, captureWaitMs: number): number | null {
  const elapsed = Math.floor(msInActiveStep / 1000);
  const captureLeft = Math.ceil(captureWaitMs / 1000);
  if (state.steps.read.status === "active") return Math.max(2, 10 - elapsed) + (state.previewUrl === null ? captureLeft : 0);
  if (state.steps.capture.status === "active") return Math.max(2, captureLeft - elapsed);
  return null;
}

/** Light and dark swatches of the colors the repo sets, by role and then the rest. */
export function foundSwatches(analysis: Pick<RepoAnalysisResult, "found" | "extractedCssVars">, max = 6): { light: string[]; dark: string[] } {
  const { light, dark } = analysis.extractedCssVars;
  const pick = (values: Array<string | undefined>) => {
    const safe = values.filter((value): value is string => typeof value === "string" && isSafeVariableColor(value));
    return [...new Map(safe.map((value) => [value.toLowerCase(), value])).values()].slice(0, max);
  };
  return {
    light: pick([...COLOR_ROLES.map((role) => analysis.found.colors[role]?.value), ...Object.values(light)]),
    dark: pick([
      ...COLOR_ROLES.map((role) => dark[COLOR_ROLE_VARS[role].find((name) => dark[name]) ?? ""]),
      ...Object.values(dark),
    ]),
  };
}

export type UploadedCapture = {
  path: string;
  imageUrl: string;
  storageId?: string;
  contentHash?: string;
  width: number;
  height: number;
};

// Keep the inspiration board free, even if the first inspiration is added after import.
export const SCREEN_X = MOODBOARD_X + MOODBOARD_WIDTH + 120;
export const SCREEN_Y = 146;
export const SCREEN_GAP = 160;
export const SCREEN_WIDTH = BREAKPOINT_WIDTHS.desktop;
export const SCREEN_HEIGHT = 900;

/** A browser viewport per successful capture, including pages without editable layers. */
export function buildCaptureReferences(uploads: UploadedCapture[], baseUrl: string): ReferenceItem[] {
  // The page's URL under the site's base path (`https://u.github.io/repo/about`); a path that
  // would leave it was never captured, so it gets no reference.
  const onSite = uploads.flatMap((upload) => {
    const sourceUrl = capturePageUrl(baseUrl, upload.path);
    return sourceUrl ? [{ upload, sourceUrl }] : [];
  });
  const columns = onSite.length === 4 ? 2 : 3;
  return onSite.map(({ upload, sourceUrl }, index) => {
    const item: ReferenceItem = {
      id: `${CAPTURE_REFERENCE_ID_PREFIX}${index + 1}-${(upload.contentHash ?? upload.path).replace(/[^a-z0-9]/gi, "").slice(0, 12)}`,
      kind: "reference",
      x: SCREEN_X + (index % columns) * (SCREEN_WIDTH + SCREEN_GAP),
      y: SCREEN_Y + Math.floor(index / columns) * (SCREEN_HEIGHT + SCREEN_GAP),
      width: SCREEN_WIDTH,
      height: SCREEN_HEIGHT,
      zIndex: index + 1,
      locked: false,
      imageUrl: upload.imageUrl,
      title: upload.path,
      source: "url",
      sourceUrl,
      captureSourceRoute: siteRelativePath(baseUrl, sourceUrl) ?? undefined,
      weight: "default",
      referenceKind: "current-screen",
      ...(upload.storageId ? { storageId: upload.storageId, contentHash: upload.contentHash } : {}),
    };
    return item;
  });
}

/** Prefix for editable artboards created from deployed page captures. */
export const CAPTURE_ARTBOARD_ID_PREFIX = "artboard-capture-";
export const PAIR_GAP = 48;
export const PAIR_STRIDE_GAP = 160;

/** Total serialized JSON cap across all page artboards added during onboarding so Convex docs stay well under 1 MB. */
export const MAX_CANVAS_CAPTURE_TREES_BYTES = 600_000;
/** Final serialized canvas byte cap enforced on Re-sync and remote merge (headroom under Convex's 1 MiB doc limit). */
export const MAX_MERGED_CANVAS_BYTES = 850_000;

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Deterministic isomorphic 64-bit hex fingerprint of a DesignNode tree (no crypto dependency). */
export function hashDesignTree(tree: NonNullable<Extract<CapturedPage, { ok: true }>["tree"]>): string {
  const json = JSON.stringify(tree);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function normalizeCaptureRoute(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

function routeSlug(path: string): string {
  const cleaned = path.replace(/^\/+|\/+$/g, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
  return (cleaned || "root").slice(0, 32);
}

/**
 * Turns captured pages that carry a validated `DesignNode` tree into desktop `ArtboardItem`s
 * in a separate row to the right of the original screenshots. Trees may be tall or lossy.
 */
export function buildCaptureArtboards(
  captured: CapturedPage[],
  references: ReferenceItem[],
): { references: ReferenceItem[]; artboards: ArtboardItem[] } {
  const treeByPath = new Map<string, NonNullable<Extract<CapturedPage, { ok: true }>["tree"]>>();
  for (const page of captured) {
    if (page.ok && page.tree && !treeByPath.has(page.path)) {
      treeByPath.set(page.path, page.tree);
    }
  }
  if (treeByPath.size === 0) return { references, artboards: [] };

  const artboards: ArtboardItem[] = [];
  const usedIds = new Set<string>();
  let x = references.reduce((right, ref) => Math.max(right, ref.x + ref.width + SCREEN_WIDTH), SCREEN_X);
  let zIndex = references.length;
  let totalTreeBytes = 0;

  const makeArtboard = (path: string, tree: NonNullable<Extract<CapturedPage, { ok: true }>["tree"]>, ax: number): ArtboardItem | null => {
    const bytes = utf8ByteLength(JSON.stringify(tree));
    if (totalTreeBytes + bytes > MAX_CANVAS_CAPTURE_TREES_BYTES) return null;
    totalTreeBytes += bytes;
    const baseId = `${CAPTURE_ARTBOARD_ID_PREFIX}${routeSlug(path)}`;
    let id = baseId;
    for (let n = 2; usedIds.has(id); n++) id = `${baseId}-${n}`;
    usedIds.add(id);
    const height =
      typeof tree.style?.height === "number" && Number.isFinite(tree.style.height) && tree.style.height >= SCREEN_HEIGHT
        ? Math.min(Math.round(tree.style.height), 4000)
        : SCREEN_HEIGHT;
    const shell = {
      id,
      kind: "artboard" as const,
      siteId: "repo-pages",
      breakpoint: "desktop" as const,
      name: path,
      x: ax,
      y: SCREEN_Y,
      width: BREAKPOINT_WIDTHS.desktop,
      height,
      zIndex: ++zIndex,
      locked: false,
      screenPurpose: "Captured from deployed page",
      ...(captured.some((page) => page.ok && page.path === path && page.viewportOnly) ? { captureViewportOnly: true } : {}),
      captureSourceRoute: normalizeCaptureRoute(path),
      captureSourceTreeHash: hashDesignTree(tree),
    } as ArtboardItem;
    return withUpdatedTree(shell, tree) as ArtboardItem;
  };

  // A failed screenshot upload must not cost us a valid editable tree.
  for (const [path, tree] of treeByPath) {
    const artboard = makeArtboard(path, tree, x);
    if (artboard) {
      artboards.push(artboard);
      x += artboard.width + PAIR_STRIDE_GAP;
    }
  }

  return { references, artboards };
}
