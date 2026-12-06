// lib/repo/setup-steps.ts
// Pure reducers for the "Reading your repo" progress view: which step is running, what each found,
// and which deployed pages were captured. Safe for client components and proofs.

import type { DesignVariableStore } from "@/lib/canvas/design-variables";
import { isSafeVariableColor } from "@/lib/canvas/design-variables";
import { getMoodboardReferenceSize, type ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { capturablePaths, capturePageUrl } from "@/lib/repo/capture-paths";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";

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
  steps: Record<SetupStepId, { status: SetupStepStatus; count?: string }>;
  /** Set when the repo holds more than one app: the designer picks one before anything is read. */
  appRoots: string[] | null;
  previewUrl: string | null;
  pages: SetupPage[];
};

export const SETUP_STEP_IDS: readonly SetupStepId[] = ["read", "tokens", "pages", "components", "capture", "taste"];

const LABELS: Record<SetupStepId, string> = {
  read: "Reading your code",
  tokens: "Colors, type and spacing",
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

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The analysis answers the first four steps at once; capture starts with the pages it can reach. */
export function applyAnalysis(state: SetupState, analysis: RepoAnalysisResult): SetupState {
  return {
    ...state,
    appRoots: null,
    steps: {
      ...state.steps,
      read: { status: "done", count: plural(analysis.stats.scannedFileCount, "file", "files") },
      tokens: { status: "done", count: plural(analysis.variableStore.variables.length, "token", "tokens") },
      pages: { status: "done", count: plural(analysis.routes.length, "page", "pages") },
      components: { status: "done", count: String(analysis.components.length) },
      capture: { status: "active" },
    },
    pages: capturablePaths(analysis.routes).map((path) => ({ path, status: "pending" })),
  };
}

/** No deployed site: nothing to capture, and the row says so. */
export function applyPreviewUrl(state: SetupState, previewUrl: string | null): SetupState {
  if (previewUrl) return { ...state, previewUrl };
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
 */
export function applyCapture(state: SetupState, pages: CapturedPage[], total: number): SetupState {
  const byPath = new Map(pages.map((page) => [page.path, page]));
  const captured = pages.filter((page) => page.ok).length;
  return {
    ...state,
    steps: {
      ...state.steps,
      capture: total > 0 ? { status: captured > 0 ? "done" : "skipped", count: `${captured} of ${total}` } : { status: "skipped" },
    },
    pages: state.pages.map((page): SetupPage => {
      const result = byPath.get(page.path);
      if (!result) return { ...page, status: "skipped" };
      return result.ok
        ? { path: page.path, status: "captured", imageUrl: `data:image/jpeg;base64,${result.jpegBase64}` }
        : { path: page.path, status: "failed", reason: result.reason };
    }),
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
  return active ? stepLabel(active) : null;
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

/** Light and dark swatches from the variable store: color variables in the first mode and in a dark mode. */
export function storeSwatches(store: DesignVariableStore, max = 6): { light: string[]; dark: string[] } {
  const colors = store.variables.filter((variable) => variable.type === "color");
  const light = store.modes[0]?.id;
  const dark = store.modes.find((mode) => /dark/i.test(mode.name) || /dark/i.test(mode.id))?.id;
  const pick = (modeId: string | undefined) => {
    if (!modeId) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const variable of colors) {
      const value = variable.values[modeId];
      if (typeof value !== "string" || !isSafeVariableColor(value)) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
      if (out.length >= max) break;
    }
    return out;
  };
  return { light: pick(light), dark: dark && dark !== light ? pick(dark) : [] };
}

export type UploadedCapture = {
  path: string;
  imageUrl: string;
  storageId?: string;
  contentHash?: string;
  width: number;
  height: number;
};

/** Where the moodboard grid starts (unified-canvas-state's REFERENCE_START_X/Y). */
const ROW_X = 100;
const ROW_Y = 146;
const ROW_GAP = 20;

/**
 * One reference per captured page, in a row from the moodboard origin. The first artboard is placed
 * right of every reference (getArtboardStartX), so the row always sits left of it.
 */
export function buildCaptureReferences(uploads: UploadedCapture[], baseUrl: string): ReferenceItem[] {
  let x = ROW_X;
  // The page's URL under the site's base path (`https://u.github.io/repo/about`); a path that
  // would leave it was never captured, so it gets no reference.
  const onSite = uploads.flatMap((upload) => {
    const sourceUrl = capturePageUrl(baseUrl, upload.path);
    return sourceUrl ? [{ upload, sourceUrl }] : [];
  });
  return onSite.map(({ upload, sourceUrl }, index) => {
    const size = getMoodboardReferenceSize(upload.width, upload.height, "default");
    const item: ReferenceItem = {
      id: `ref-capture-${index + 1}-${(upload.contentHash ?? upload.path).replace(/[^a-z0-9]/gi, "").slice(0, 12)}`,
      kind: "reference",
      x,
      y: ROW_Y,
      width: size.width,
      height: size.height,
      zIndex: index + 1,
      locked: false,
      imageUrl: upload.imageUrl,
      title: upload.path,
      source: "url",
      sourceUrl,
      weight: "default",
      ...(upload.storageId ? { storageId: upload.storageId, contentHash: upload.contentHash } : {}),
    };
    x += size.width + ROW_GAP;
    return item;
  });
}
