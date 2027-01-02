/**
 * V3 Unified Canvas State — canonical data model for the unified canvas.
 *
 * All canvas items (references, artboards, notes, arrows, code) live in a single
 * flat `items` array. This replaces the separate `references`, `generatedVariants`,
 * `composeDocument`, and `canvasSession` legacy stores.
 */

import { isCapturedPageReference } from "./reference-selection";
import type { GenerationBaseline } from "./taste-edit-tracker";
import type { PageNode } from "./compose";
import type { DesignNode, ComponentMaster, DesignNodeStyle, DesignNodeContent, ComponentInstanceRef } from "./design-node";
import type { EditorInteractionState } from "./interaction-states";
import type { TasteEdit } from "./taste-edit-tracker";
import type { DesignSignal } from "@/lib/taste/preferences";
import type { CompositionAnalysis } from "@/types/composition-analysis";

// ─── Variant Preview ─────────────────────────────────────────────────────────

export type VariantPreviewVariant = {
  tree: DesignNode;
  label: string;
  changesSummary: string;
};

export type VariantPreviewState = {
  itemId: string;
  variants: VariantPreviewVariant[];
  activeIndex: number;
};
import type { SiteType } from "./templates";
import {
  listProjectReferences,
  setProjectReferences,
  getProjectState,
  type StoredReference,
  type ProjectCanvasState,
} from "@/lib/project-store";
import type { ComposeDocument, ComposeOverlay, GeneratedVariant } from "./compose";
import { BREAKPOINT_WIDTHS } from "./compose";
import { runAutoToHugMigration } from "./design-node-migration";
import {
  clearCanvasSyncMetadata,
  saveCanvasSyncMetadata,
  serializeGuestCanvas,
  stripCanvasForPersistence,
  touchLocalCanvasSyncMetadata,
  type CanvasDraftBase,
  type CanvasSyncMetadata,
} from "./canvas-persistence";
import { hashCanvasPersistState } from "./canvas-content-hash";
import { sanitizeAgentDirections } from "./agent-direction";
import {
  sanitizeDesignVariableStore,
  type DesignVariableStore,
} from "./design-variables";
import {
  enforceCanvasSketchByteBudget,
  type SketchStroke,
} from "./sketch-path";

export { MAX_AGENT_DIRECTIONS } from "./agent-direction";
export type { SketchStroke, SketchToolStyle } from "./sketch-path";

// ─── Core Types ──────────────────────────────────────────────────────────────

export type Breakpoint = "desktop" | "mobile";

export type AIPreviewSession = {
  active: boolean;
  beforeItems: CanvasItem[];
  beforeSelection: UnifiedCanvasState["selection"];
  prompt: string;
  targetNodeId: string;
  timestamp: number;
};

/** Where to restore canvas selection after commit/cancel master edit (Track 9). */
export type MasterEditReturnTarget = {
  itemId: string;
  instanceRootSourceId: string;
  preferredNodeId: string | null;
};

export type MasterEditSession = {
  masterId: string;
  snapshotTree: DesignNode;
  historyBoundaryIndex: number;
  dirty: boolean;
  /** Null when master edit was entered without an instance context (e.g. gallery-only). */
  returnTo: MasterEditReturnTarget | null;
};

export type AgentDirectionKind = "direction" | "brainstorm";

export type AgentDirectionStatus =
  | "pending"
  | "in_progress"
  | "options_ready"
  | "picked"
  | "done"
  | "dismissed";

export type DirectionMessageRole = "user" | "agent" | "assistant";

export type BrainstormOption = {
  id: string;
  label: string;
  title: string;
  summary: string;
  tradeoffs?: string;
  targetOutput?: "designnode" | "code-preview" | "both";
  artifactItemId?: string | null;
};

/** Names one idea: an option inside the exact round that offered it. */
export type BrainstormOptionRef = {
  optionMessageId: string;
  optionId: string;
};

export type DirectionArtifactRef = {
  itemId: string;
  kind: "artboard" | "frame" | "code" | "sketch" | "reference";
  label: string;
};

export type DirectionMessage = {
  id: string;
  role: DirectionMessageRole;
  authorLabel?: string | null;
  text: string;
  understanding?: string | null;
  questions?: string[];
  options?: BrainstormOption[];
  /** The idea this grows from. Set on a "more like this" request and on the round that answers it. */
  basedOn?: BrainstormOptionRef;
  artifacts?: DirectionArtifactRef[];
  createdAt: string;
};

export type AgentDirection = {
  id: string;
  prompt: string;
  status: AgentDirectionStatus;
  createdAt: string;
  updatedAt: string;
  kind?: AgentDirectionKind;
  targetItemId?: string | null;
  targetNodeId?: string | null;
  targetName?: string | null;
  commentIds?: string[];
  sketchItemIds?: string[];
  referenceItemIds?: string[];
  pickedOptionId?: string | null;
  pickedOptionMessageId?: string | null;
  /** Free space for the next round, measured where the designs are drawn. */
  nextRowY?: number;
  messages?: DirectionMessage[];
  agentNote?: string | null;
  actorLabel?: string | null;
};

export type UnifiedCanvasState = {
  schemaVersion: 4;
  viewport: { pan: { x: number; y: number }; zoom: number };
  items: CanvasItem[];
  components: ComponentMaster[];  // NEW — Track 3
  activeBreakpoint: Breakpoint;
  /** Active editor interaction state ("default" | "hover" | "active" | "focus"). Session-transient — NOT persisted. */
  activeInteractionState?: EditorInteractionState;
  selection: {
    selectedItemIds: string[];
    activeItemId: string | null;
    selectedNodeId: string | null;
    selectedNodeIds: string[];
  };
  prompt: {
    value: string;
    siteType: SiteType;
    isOpen: boolean;
    history: PromptRun[];
    splitRatio?: number;
    isGenerating: boolean;
    agentSteps: string[];
    generationResult: GenerationResult;
    /** Live Build (1.9): top-level sections that have streamed in for the running generation. Transient — NOT persisted. */
    liveSections?: DesignNode[];
  };
  /** Queued designer instructions for connected MCP agents (synced via Convex). */
  agentDirections?: AgentDirection[];
  /** Project-scoped live design variables and theme modes (synced via Convex). */
  variables?: DesignVariableStore;
  aiPreview: AIPreviewSession | null;
  masterEditSession: MasterEditSession | null;  // Track 3 — isolated master editing
  exportArtifact: ExportArtifact | null;
  variantPreview: VariantPreviewState | null;
  /** Snapshot of the generated DesignNode trees keyed by artboard/item ID. Session-transient — NOT persisted. */
  generatedTreeSnapshot?: Record<string, DesignNode>;
  /** Taste edits detected at generation boundary, pending user confirmation. Session-transient — NOT persisted. */
  pendingTasteEdits?: TasteEdit[];
  /** Design actions queued for preference learning (1.6). Session-transient — NOT persisted. */
  designSignals?: DesignSignal[];
  updatedAt: string;
};

export type BaseCanvasItem = {
  id: string;
  kind: "reference" | "artboard" | "note" | "arrow" | "frame" | "text" | "code" | "sketch";
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  locked: boolean;
};

export type ReferenceItem = BaseCanvasItem & {
  kind: "reference";
  imageUrl: string;
  title?: string;
  source?: "upload" | "arena" | "pinterest" | "url" | "generated";
  sourceUrl?: string;
  /** Path inside the app, independent of the deployment prefix and editable title. */
  captureSourceRoute?: string;
  /** The commit that Studio built the page from, when it took this picture itself. */
  captureCommit?: string;
  annotation?: string;
  extracted?: { colors: string[]; fonts: string[]; tags: string[] };
  isStyleRef?: boolean;
  weight?: "primary" | "default" | "muted";
  compositionAnalysis?: CompositionAnalysis;  // cached composition data
  /** Convex file-storage id when `imageUrl` is an uploaded asset (not a data URL). */
  storageId?: string;
  /** SHA-256 of the uploaded (downscaled) bytes. */
  contentHash?: string;
  /** Roles the designer assigned with role chips (1.8); win over annotation and inference. */
  roles?: import("@/lib/design-memory/types").ReferenceRole[];
  /** Lasso regions with their own role, normalized [x, y, w, h] image coordinates (1.8). */
  regions?: import("@/lib/intent/reference-actions").ReferenceRegion[];
  /** Compact measured + perceived facts from the last run, for the X-ray overlay (1.8). */
  perception?: import("@/lib/intent/reference-actions").PerceptionSummary;
  /** Semantic origin: inspiration image vs captured current screen context. */
  referenceKind?: import("@/lib/canvas/reference-selection").ReferenceKind;
};

export type ArtboardItem = BaseCanvasItem & {
  kind: "artboard";
  siteId: string;
  breakpoint: Breakpoint;
  name: string;
  pageTree: PageNode | DesignNode;
  compiledCode?: string | null;
  /** Authored screen role from multi-screen app generation (Phase 6). */
  screenRole?: string;
  /** Screen purpose summary from screen-set plan (Phase 6). */
  screenPurpose?: string;
  /** Compact record of what generation produced — persisted so taste-edit detection survives reloads. */
  generationBaseline?: GenerationBaseline;
  /** Normalized route path this artboard was captured from (preserved when the designer renames `name`). */
  captureSourceRoute?: string;
  /** Only layers in the captured browser viewport were imported. */
  captureViewportOnly?: boolean;
  /** Deterministic hash of the last imported DesignNode tree so Re-sync never overwrites designer edits. */
  captureSourceTreeHash?: string;
};

export type CommentReply = {
  id: string;
  author: string;
  text: string;
  createdAt: number;
};

export type NoteItem = BaseCanvasItem & {
  kind: "note";
  text: string;
  color: string;
  /** "sticky" (default legacy yellow card) or "comment" (numbered canvas pin thread). */
  variant?: "sticky" | "comment";
  author?: string;
  createdAt?: number;
  resolved?: boolean;
  replies?: CommentReply[];
  targetItemId?: string;
  targetNodeId?: string;
};

export type ArrowItem = BaseCanvasItem & {
  kind: "arrow";
  color: string;
};

export type FrameItem = BaseCanvasItem & {
  kind: "frame";
  name: string;
  style: DesignNodeStyle;
  children: DesignNode[];
  isGroup?: boolean;
  responsiveOverrides?: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>;
  hidden?: Partial<Record<Breakpoint, boolean>>;
  componentRef?: ComponentInstanceRef;
};

export type TextItem = BaseCanvasItem & {
  kind: "text";
  name: string;
  style: DesignNodeStyle;
  content?: DesignNodeContent;
  responsiveOverrides?: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>;
  hidden?: Partial<Record<Breakpoint, boolean>>;
};

export type CodeViewMode = "code" | "preview";

/** Code/spec or live preview surface on the canvas. Sibling of notes — no DesignNode tree. */
export type CodeItem = BaseCanvasItem & {
  kind: "code";
  name: string;
  language: string;
  content: string;
  viewMode?: CodeViewMode;
  previewUrl?: string;
};

/** Freehand thinking/redline layer on canvas. Never enters DesignNode trees or exports. */
export type SketchItem = BaseCanvasItem & {
  kind: "sketch";
  name: string;
  strokes: SketchStroke[];
  /** When set, x and y are stored relative to the target item's (x, y). */
  targetItemId?: string | null;
  label?: string;
  visible?: boolean;
};

export type CanvasItem =
  | ReferenceItem
  | ArtboardItem
  | NoteItem
  | ArrowItem
  | FrameItem
  | TextItem
  | CodeItem
  | SketchItem;

export function isSketchItem(item: CanvasItem): item is SketchItem {
  return item.kind === "sketch";
}

export const CODE_ITEM_DEFAULT_X = 340;
export const CODE_ITEM_DEFAULT_Y = 120;
export const CODE_ITEM_DEFAULT_WIDTH = 480;
export const CODE_ITEM_DEFAULT_HEIGHT = 280;
export const CODE_PREVIEW_DEFAULT_WIDTH = 640;
export const CODE_PREVIEW_DEFAULT_HEIGHT = 420;
export const CODE_CONTENT_MAX_CHARS = 100_000;
export const CODE_LANGUAGES = [
  "html",
  "tsx",
  "jsx",
  "svg",
  "css",
  "javascript",
  "typescript",
  "json",
  "markdown",
  "spec",
  "python",
  "plaintext",
] as const;

const PREVIEWABLE_CODE_LANGUAGES = new Set([
  "html",
  "tsx",
  "jsx",
  "svg",
  "javascript",
  "typescript",
  "css",
]);

const DEFAULT_PREVIEW_LANGUAGES = new Set(["html", "tsx", "jsx", "svg"]);

export function isPreviewableCodeLanguage(language: string | undefined): boolean {
  return PREVIEWABLE_CODE_LANGUAGES.has(normalizeCodeLanguage(language));
}

export function sanitizePreviewUrl(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.username || parsed.password) return undefined;
  if (parsed.protocol === "https:") {
    return parsed.toString();
  }
  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") {
      return parsed.toString();
    }
  }
  return undefined;
}

export function defaultCodeViewMode(
  language: string | undefined,
  previewUrl?: string
): CodeViewMode {
  if (sanitizePreviewUrl(previewUrl)) return "preview";
  if (DEFAULT_PREVIEW_LANGUAGES.has(normalizeCodeLanguage(language))) return "preview";
  return "code";
}

export function normalizeCodeLanguage(raw: string | undefined): string {
  const value = (raw ?? "typescript").trim().toLowerCase().slice(0, 32);
  if (!value) return "typescript";
  if (!/^[a-z0-9][a-z0-9.+-]*$/.test(value)) return "plaintext";
  return value;
}

export function clampCodeContent(raw: string | undefined): string {
  const value = raw ?? "";
  if (value.length <= CODE_CONTENT_MAX_CHARS) return value;
  return value.slice(0, CODE_CONTENT_MAX_CHARS);
}

export function isCodeItem(item: CanvasItem): item is CodeItem {
  return item.kind === "code";
}

export function createCodeItem(input: {
  id?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  name?: string;
  language?: string;
  content?: string;
  viewMode?: CodeViewMode;
  previewUrl?: string;
  existingItems?: CanvasItem[];
}): CodeItem {
  const existing = input.existingItems ?? [];
  const codes = existing.filter(isCodeItem);
  const maxZ = existing.reduce((max, item) => Math.max(max, item.zIndex), 0);
  const last = codes[codes.length - 1];
  const name = input.name?.trim() || "Code";
  const language = normalizeCodeLanguage(input.language);
  const previewUrl = sanitizePreviewUrl(input.previewUrl);
  const effectiveViewMode = input.viewMode ?? defaultCodeViewMode(language, previewUrl);
  const defaultWidth =
    effectiveViewMode === "preview" ? CODE_PREVIEW_DEFAULT_WIDTH : CODE_ITEM_DEFAULT_WIDTH;
  const defaultHeight =
    effectiveViewMode === "preview" ? CODE_PREVIEW_DEFAULT_HEIGHT : CODE_ITEM_DEFAULT_HEIGHT;
  return {
    id: input.id ?? uid("code"),
    kind: "code",
    x: input.x ?? (last ? last.x + 32 : CODE_ITEM_DEFAULT_X),
    y: input.y ?? (last ? last.y + 32 : CODE_ITEM_DEFAULT_Y),
    width: Math.max(120, input.width ?? defaultWidth),
    height: Math.max(80, input.height ?? defaultHeight),
    zIndex: input.zIndex ?? maxZ + 1,
    locked: false,
    name,
    language,
    content: clampCodeContent(input.content),
    ...(input.viewMode !== undefined || effectiveViewMode === "preview"
      ? { viewMode: effectiveViewMode }
      : {}),
    ...(previewUrl ? { previewUrl } : {}),
  };
}

export type PromptRun = {
  id: string;
  createdAt: string;
  prompt: string;
  siteType: SiteType;
  referenceItemIds: string[];
  siteId: string;
  label: string;
  /** Artboard snapshots embedded when the resulting canvas fits the Convex size budget; preserved on load/save. */
  artboards?: PromptRunArtboard[];
  /** What the run understood, so the Intent Card survives a reload. */
  brief?: import("@/lib/intent/reference-actions").IntentCardBrief;
};

export type PromptRunArtboard = Pick<
  ArtboardItem,
  "breakpoint" | "name" | "pageTree" | "compiledCode"
>;

export type ExportArtifact = {
  siteId: string;
  itemId: string;
  name: string;
  code: string;
  updatedAt: string;
};

// ─── Generation Stage Derivation ────────────────────────────────────────────

/**
 * Animation stage for the generation visualization.
 * Derived from `agentSteps` — no new state needed.
 */
export type GenerationStage = "analyzing" | "composing" | "creating" | "building" | "idle";
export type GenerationResult = "success" | "error" | "credit-exhaustion" | "template-fallback" | null;

/**
 * Maps the current `agentSteps` array to a single animation stage.
 * The last step in the array determines the stage.
 */
export function getGenerationStage(agentSteps: string[]): GenerationStage {
  if (agentSteps.length === 0) return "idle";
  const last = agentSteps[agentSteps.length - 1];
  if (last === "Building artboards...") return "building";
  if (last === "Creating variations...") return "creating";
  if (last === "Composing layout...") return "composing";
  // Engine run labels (lib/engine/client.ts STEP_LABELS).
  if (last === "Generating design...") return "composing";
  if (last === "Building sections..." || last === "Planning screens..." || last === "Building screens...") return "building";
  if (last === "Checking the output..." || last === "Writing to canvas..." || last === "Merging with your latest edits...") return "building";
  // "Preparing generation...", "Analyzing references...", "Extracting design tokens...",
  // "Extracting taste profile...", "Using local design defaults..."
  return "analyzing";
}

/**
 * Human-readable label for each generation stage.
 */
export function getGenerationStageLabel(stage: GenerationStage): string {
  switch (stage) {
    case "analyzing": return "Analyzing references\u2026";
    case "composing": return "Composing layout\u2026";
    case "creating": return "Creating variations\u2026";
    case "building": return "Building artboards\u2026";
    case "idle": return "";
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

const REFERENCE_CARD_WIDTH = 180;
const REFERENCE_CARD_HEIGHT = 220;
const REFERENCE_GRID_COLUMNS = 3;
const REFERENCE_GRID_GAP = 20;
const REFERENCE_START_X = 100;
const REFERENCE_START_Y = 146;
export const MOODBOARD_X = 72;
export const MOODBOARD_Y = 88;
export const MOODBOARD_WIDTH = 660;
export const MOODBOARD_HEADER_HEIGHT = 38;

const ARTBOARD_START_X = 1200;
const ARTBOARD_START_Y = 100;
const ARTBOARD_GAP = 80;

/**
 * Calculate the artboard start X dynamically based on the rightmost edge
 * of all reference items on the canvas. This prevents artboards from
 * overlapping references when many or large references are present.
 */
export function getArtboardStartX(items: CanvasItem[]): number {
  const MIN_START_X = 1200; // minimum, even with no references
  const BUFFER = 120; // gap between reference cluster and first artboard

  let maxRefRight = 0;
  for (const item of items) {
    if (item.kind === "reference") {
      const right = item.x + (item.width || 200);
      if (right > maxRefRight) maxRefRight = right;
    }
  }

  return Math.max(MIN_START_X, maxRefRight + BUFFER);
}

export function getEffectiveReferenceWeight(ref: ReferenceItem): "primary" | "default" | "muted" {
  if (ref.weight) return ref.weight;
  if (ref.compositionAnalysis?.referenceConfidence === "high") return "primary";
  if (ref.compositionAnalysis?.referenceConfidence === "low") return "muted";
  return "default";
}

/** Clear a redundant default, but explicitly override an automatic primary or muted weight. */
export function referenceWeightForSelection(
  ref: ReferenceItem,
  selection: NonNullable<ReferenceItem["weight"]>,
): ReferenceItem["weight"] {
  if (selection !== "default") return selection;
  return getEffectiveReferenceWeight({ ...ref, weight: undefined }) === "default" ? undefined : "default";
}

export function getMoodboardReferenceSize(
  width: number,
  height: number,
  weight: "primary" | "default" | "muted" = "default"
): { width: number; height: number } {
  const targetWidth = weight === "primary" ? 260 : weight === "muted" ? 140 : REFERENCE_CARD_WIDTH;
  const aspect = width > 0 && height > 0 ? height / width : 1;
  return {
    width: targetWidth,
    height: Math.max(120, Math.min(weight === "primary" ? 360 : 280, Math.round(targetWidth * aspect))),
  };
}

export function getNextMoodboardPosition(
  existingItems: CanvasItem[],
  width: number
): { x: number; y: number } {
  const references = existingItems.filter((item): item is ReferenceItem => item.kind === "reference" && !isCapturedPageReference(item));
  const colWidth = REFERENCE_CARD_WIDTH + REFERENCE_GRID_GAP;
  const colHeights = Array.from({ length: REFERENCE_GRID_COLUMNS }, () => REFERENCE_START_Y);

  for (const ref of references) {
    const nearestCol = Math.max(
      0,
      Math.min(
        REFERENCE_GRID_COLUMNS - 1,
        Math.round((ref.x - REFERENCE_START_X) / colWidth)
      )
    );
    colHeights[nearestCol] = Math.max(
      colHeights[nearestCol],
      ref.y + ref.height + REFERENCE_GRID_GAP
    );
  }

  const span = width > REFERENCE_CARD_WIDTH ? 2 : 1;
  let bestCol = 0;
  let bestY = Number.POSITIVE_INFINITY;
  for (let col = 0; col <= REFERENCE_GRID_COLUMNS - span; col++) {
    const y = Math.max(...colHeights.slice(col, col + span));
    if (y < bestY) {
      bestY = y;
      bestCol = col;
    }
  }

  return {
    x: REFERENCE_START_X + bestCol * colWidth,
    y: bestY,
  };
}

export function getMoodboardBounds(items: CanvasItem[]): { x: number; y: number; width: number; height: number } | null {
  const references = items.filter((item): item is ReferenceItem => item.kind === "reference" && !isCapturedPageReference(item));
  if (references.length === 0) return null;
  const bottom = references.reduce((max, item) => Math.max(max, item.y + item.height), REFERENCE_START_Y);
  return {
    x: MOODBOARD_X,
    y: MOODBOARD_Y,
    width: MOODBOARD_WIDTH,
    height: Math.max(420, bottom - MOODBOARD_Y + 42),
  };
}

export function createMoodboardReferenceItem(args: {
  id: string;
  imageUrl: string;
  title?: string;
  source?: ReferenceItem["source"];
  sourceUrl?: string;
  naturalWidth: number;
  naturalHeight: number;
  existingItems: CanvasItem[];
  zIndex: number;
  weight?: ReferenceItem["weight"];
}): ReferenceItem {
  const size = getMoodboardReferenceSize(args.naturalWidth, args.naturalHeight, args.weight ?? "default");
  const position = getNextMoodboardPosition(args.existingItems, size.width);
  return {
    id: args.id,
    kind: "reference",
    x: position.x,
    y: position.y,
    width: size.width,
    height: size.height,
    zIndex: args.zIndex,
    locked: false,
    imageUrl: args.imageUrl,
    title: args.title,
    source: args.source,
    sourceUrl: args.sourceUrl,
    weight: args.weight,
  };
}

function artboardHeight(breakpoint: Breakpoint): number {
  if (breakpoint === "mobile") return 1320;
  return 1780;
}

// ─── Empty Canvas Factory ────────────────────────────────────────────────────

export function createEmptyCanvas(): UnifiedCanvasState {
  return {
    schemaVersion: 4,
    viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
    items: [],
    components: [],
    activeBreakpoint: "desktop",
    activeInteractionState: "default",
    selection: { selectedItemIds: [], activeItemId: null, selectedNodeId: null, selectedNodeIds: [] },
    prompt: {
      value: "",
      siteType: "auto",
      history: [],
      isOpen: true,
      isGenerating: false,
      agentSteps: [],
      generationResult: null,
    },
    aiPreview: null,
    masterEditSession: null,
    exportArtifact: null,
    variantPreview: null,
    generatedTreeSnapshot: undefined,
    pendingTasteEdits: undefined,
    designSignals: undefined,
    updatedAt: new Date().toISOString(),
  };
}

// ─── Migration: Legacy → V3 ─────────────────────────────────────────────────

/**
 * Converts a StoredReference into a ReferenceItem at a grid position.
 */
function storedRefToCanvasItem(
  ref: StoredReference,
  index: number,
  zIndexBase: number
): ReferenceItem {
  return createMoodboardReferenceItem({
    id: ref.id || uid("ref"),
    imageUrl: ref.imageUrl,
    title: ref.title,
    source: ref.source,
    sourceUrl: ref.sourceUrl,
    naturalWidth: REFERENCE_CARD_WIDTH,
    naturalHeight: REFERENCE_CARD_HEIGHT,
    existingItems: Array.from({ length: index }, (_, i) => ({
      id: `slot-${i}`,
      kind: "reference" as const,
      x: REFERENCE_START_X + (i % REFERENCE_GRID_COLUMNS) * (REFERENCE_CARD_WIDTH + REFERENCE_GRID_GAP),
      y: REFERENCE_START_Y + Math.floor(i / REFERENCE_GRID_COLUMNS) * (REFERENCE_CARD_HEIGHT + REFERENCE_GRID_GAP),
      width: REFERENCE_CARD_WIDTH,
      height: REFERENCE_CARD_HEIGHT,
      zIndex: zIndexBase + i,
      locked: false,
      imageUrl: "",
    })),
    zIndex: zIndexBase + index,
  });
}

/**
 * Compute artboard x-positions for V3 layout based on a given start X.
 * desktop at startX, mobile at startX+1440+80
 */
function computeArtboardX(startX: number): Record<Breakpoint, number> {
  return {
    desktop: startX,
    mobile: startX + BREAKPOINT_WIDTHS.desktop + ARTBOARD_GAP,
  };
}

/**
 * Fixed artboard x-positions for V3 layout (used during migration when no
 * dynamic reference context is available).
 */
const V3_ARTBOARD_X: Record<Breakpoint, number> = computeArtboardX(ARTBOARD_START_X);

/**
 * Converts ComposeDocument artboards to ArtboardItems at V3 positions.
 * Positions are computed dynamically to avoid overlapping reference items.
 */
function composeArtboardsToItems(
  doc: ComposeDocument,
  zIndexBase: number,
  existingItems: CanvasItem[] = []
): ArtboardItem[] {
  const startX = getArtboardStartX(existingItems);
  const artboardPositions = computeArtboardX(startX);
  const siteId = uid("site");
  // Filter out legacy tablet artboards (saved data may contain breakpoints no longer in the type)
  const filteredArtboards = doc.artboards.filter((a) => (a.breakpoint as string) !== "tablet");
  return filteredArtboards.map((artboard, i) => {
    const bp = (artboard.breakpoint === "mobile" ? "mobile" : "desktop") as Breakpoint;
    return {
      id: artboard.id || uid("artboard"),
      kind: "artboard" as const,
      x: artboardPositions[bp],
      y: ARTBOARD_START_Y,
      width: BREAKPOINT_WIDTHS[bp],
      height: artboardHeight(bp),
      zIndex: zIndexBase + i,
      locked: false,
      siteId,
      breakpoint: bp,
      name: artboard.name || `${bp.charAt(0).toUpperCase() + bp.slice(1)} ${BREAKPOINT_WIDTHS[bp]}`,
      pageTree: artboard.pageTree,
      compiledCode: artboard.compiledCode ?? null,
    };
  });
}

/**
 * Converts ComposeDocument overlays to NoteItem / ArrowItem / ReferenceItem.
 */
function overlaysToItems(
  overlays: ComposeOverlay[],
  zIndexBase: number
): CanvasItem[] {
  return overlays.map((overlay, i): CanvasItem => {
    const base = {
      x: overlay.x,
      y: overlay.y,
      width: overlay.width,
      height: overlay.height,
      zIndex: zIndexBase + i,
      locked: false,
    };

    switch (overlay.type) {
      case "note":
        return {
          ...base,
          id: overlay.id || uid("note"),
          kind: "note",
          text: overlay.text,
          color: overlay.color || "#FEF3C7",
        };
      case "arrow":
        return {
          ...base,
          id: overlay.id || uid("arrow"),
          kind: "arrow",
          color: overlay.color || "#A0A0A0",
        };
      case "reference":
        return {
          ...base,
          id: overlay.id || uid("ref"),
          kind: "reference",
          imageUrl: overlay.imageUrl,
          title: overlay.label,
        };
    }
  });
}

/**
 * Creates two artboard items from a single GeneratedVariant.
 * Positions are computed dynamically to avoid overlapping reference items.
 */
function variantToArtboards(
  variant: GeneratedVariant,
  zIndexBase: number,
  existingItems: CanvasItem[] = []
): ArtboardItem[] {
  const startX = getArtboardStartX(existingItems);
  const artboardPositions = computeArtboardX(startX);
  const siteId = uid("site");
  const layouts: Array<{ breakpoint: Breakpoint; label: string }> = [
    { breakpoint: "desktop", label: "Desktop" },
    { breakpoint: "mobile", label: "Mobile" },
  ];

  return layouts.map(({ breakpoint, label }, i) => ({
    id: uid("artboard"),
    kind: "artboard" as const,
    x: artboardPositions[breakpoint],
    y: ARTBOARD_START_Y,
    width: BREAKPOINT_WIDTHS[breakpoint],
    height: artboardHeight(breakpoint),
    zIndex: zIndexBase + i,
    locked: false,
    siteId,
    breakpoint,
    name: `${label} ${BREAKPOINT_WIDTHS[breakpoint]}`,
    pageTree: structuredClone(variant.pageTree),
    compiledCode: variant.compiledCode ?? null,
  }));
}

/**
 * Read the legacy canvas session from localStorage.
 */
function readLegacyCanvasSession(projectId: string): Record<string, unknown> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`studio-os:canvas-session:${projectId}`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Read the legacy compose workspace from localStorage.
 */
function readLegacyComposeWorkspace(projectId: string): ComposeDocument | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`studio-os:compose-workspace:${projectId}`);
    if (!raw) return null;
    return JSON.parse(raw) as ComposeDocument;
  } catch {
    return null;
  }
}

/**
 * Pure migration function. Converts all existing persisted state into
 * UnifiedCanvasState without breaking existing projects.
 *
 * Migration order (from codex-v3-architecture.md):
 * 1. If projectState.unifiedCanvas exists and schemaVersion === 3 → use it
 * 2. Read legacy references → ReferenceItems clustered on the left
 * 3. Read legacy composeDocument.artboards → ArtboardItems on the right
 * 4. Read legacy composeDocument.overlays → Note/Arrow/Reference items
 * 5. If no compose doc but a generated/selected variant → normalize to artboards
 * 6. Set defaults
 *
 * Each step is wrapped in try/catch for error tolerance.
 */
export function migrateToV3(projectId: string): UnifiedCanvasState {
  const state = createEmptyCanvas();
  let zIndex = 0;

  // Step 1: Check for existing V3/V4 state in localStorage
  try {
    const raw = typeof window !== "undefined"
      ? window.localStorage.getItem(`studio-os:canvas-v3:${projectId}`)
      : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.schemaVersion === 3 || parsed.schemaVersion === 4) && Array.isArray(parsed.items)) {
        delete parsed.browserGuest;
        const migrated = parsed as UnifiedCanvasState;
        migrated.activeBreakpoint ??= "desktop";
        const { variables, ...migratedWithoutVariables } = migrated;
        const normalizedVariables = sanitizeDesignVariableStore(variables);
        return {
          ...migratedWithoutVariables,
          ...(normalizedVariables ? { variables: normalizedVariables } : {}),
          schemaVersion: 4,
        };
      }
    }
  } catch {
    // Malformed V3/V4 data — fall through to legacy migration
  }

  const projectState = getProjectState(projectId);
  const canvas: ProjectCanvasState = projectState.canvas || {};
  const legacySession = readLegacyCanvasSession(projectId);
  const legacyComposeWorkspace = readLegacyComposeWorkspace(projectId);

  // Step 2: Migrate project references → ReferenceItems on the left
  try {
    const refs = listProjectReferences(projectId);
    if (refs.length > 0) {
      const refItems = refs.map((ref, i) => storedRefToCanvasItem(ref, i, zIndex));
      state.items.push(...refItems);
      zIndex += refs.length;
    }
  } catch {
    // Drop references subsection on error
  }

  // Resolve compose document from multiple sources
  const composeDoc: ComposeDocument | null =
    (canvas.composeDocument as ComposeDocument | null | undefined) ??
    (legacySession?.composeDocument as ComposeDocument | null | undefined) ??
    legacyComposeWorkspace ??
    null;

  // Step 3: Migrate composeDocument.artboards → ArtboardItems on the right
  let hasArtboards = false;
  try {
    if (composeDoc && Array.isArray(composeDoc.artboards) && composeDoc.artboards.length > 0) {
      const artboardItems = composeArtboardsToItems(composeDoc, zIndex, state.items);
      state.items.push(...artboardItems);
      zIndex += artboardItems.length;
      hasArtboards = true;
    }
  } catch {
    // Drop artboards subsection on error
  }

  // Step 4: Migrate composeDocument.overlays → Note/Arrow/Reference items
  try {
    if (composeDoc && Array.isArray(composeDoc.overlays) && composeDoc.overlays.length > 0) {
      const overlayItems = overlaysToItems(composeDoc.overlays, zIndex);
      state.items.push(...overlayItems);
      zIndex += overlayItems.length;
    }
  } catch {
    // Drop overlays subsection on error
  }

  // Step 5: If no compose doc artboards but a generated/selected variant exists → build artboards
  try {
    if (!hasArtboards) {
      const variants: GeneratedVariant[] =
        (canvas.generatedVariants as GeneratedVariant[] | undefined) ??
        (legacySession?.variants as GeneratedVariant[] | undefined) ??
        [];
      const selectedId =
        (canvas.selectedVariantId as string | null | undefined) ??
        (legacySession?.selectedVariantId as string | null | undefined) ??
        null;

      const targetVariant = selectedId
        ? (variants.find((v) => v.id === selectedId) ?? variants[0])
        : variants[0];

      if (targetVariant && targetVariant.pageTree) {
        const artboardItems = variantToArtboards(targetVariant, zIndex, state.items);
        state.items.push(...artboardItems);
        zIndex += artboardItems.length;
      }
    }
  } catch {
    // Drop variant normalization on error
  }

  // Step 6: Migrate viewport from compose document or legacy session
  try {
    if (composeDoc) {
      state.viewport = {
        pan: composeDoc.pan || { x: 0, y: 0 },
        zoom: composeDoc.zoom || 1,
      };
    } else {
      state.viewport = { pan: { x: 0, y: 0 }, zoom: 1 };
    }
  } catch {
    state.viewport = { pan: { x: 0, y: 0 }, zoom: 1 };
  }

  // Migrate prompt state
  try {
    state.prompt.value =
      (canvas.componentPrompt as string | undefined) ??
      (legacySession?.componentPrompt as string | undefined) ??
      "";
    state.prompt.siteType =
      (canvas.siteType as SiteType | undefined) ??
      (legacySession?.siteType as SiteType | undefined) ??
      "auto";
  } catch {
    // Keep defaults
  }

  // Migrate export artifact
  try {
    const legacyExport = composeDoc?.exportArtifact;
    if (legacyExport && legacyExport.code && legacyExport.name) {
      const artboard = state.items.find((item): item is ArtboardItem => item.kind === "artboard");
      state.exportArtifact = {
        siteId: artboard?.siteId ?? "",
        itemId: artboard?.id ?? "",
        name: legacyExport.name,
        code: legacyExport.code,
        updatedAt: legacyExport.updatedAt || new Date().toISOString(),
      };
    }
  } catch {
    // Keep null
  }

  // FIX: Only auto-open prompt panel on truly empty canvases.
  // createEmptyCanvas() defaults isOpen=true, but migrated projects with items
  // should not auto-open the prompt panel.
  if (state.items.length > 0) {
    state.prompt.isOpen = false;
  }

  state.updatedAt = new Date().toISOString();
  return state;
}

// ─── Persistence ─────────────────────────────────────────────────────────────

const CANVAS_V3_PREFIX = "studio-os:canvas-v3:";

/**
 * Persist unified canvas state to localStorage (cache / offline draft).
 *
 * When the user is signed in with a Convex project id, this is not the
 * source of truth — Convex `canvasDocuments` is. A later remote revision
 * always wins over this cache. See `decideSignedInCanvasSource`.
 *
 * Rules (from codex-v3-architecture.md):
 * - Strip compiledCode from artboard items (regenerated on demand)
 * - Save exportArtifact.code only if already present
 * - Sync reference items back to legacy reference list for project cards/counts
 */
function isInlineDataUrl(value: unknown): boolean {
  return typeof value === "string" && /^data:/i.test(value.trim());
}

function normalizeLegacyReferenceSource(
  source: ReferenceItem["source"],
): StoredReference["source"] {
  if (
    source === "upload" ||
    source === "arena" ||
    source === "pinterest" ||
    source === "url"
  ) {
    return source;
  }
  return "url";
}

function syncLegacyProjectReferencesIfChanged(
  projectId: string,
  items: UnifiedCanvasState["items"],
): void {
  const existingRefs = listProjectReferences(projectId);
  const existingById = new Map(existingRefs.map((ref) => [ref.id, ref]));
  const nextRefs: StoredReference[] = [];

  for (const item of items) {
    if (item.kind !== "reference") continue;
    if (typeof item.imageUrl !== "string" || item.imageUrl.length === 0) continue;
    // Never duplicate inline base64 data: URLs into the legacy references mirror;
    // the canvas document itself holds them and home-client counts canvas items too.
    if (isInlineDataUrl(item.imageUrl)) continue;
    if (typeof item.id !== "string" || item.id.length === 0) continue;

    const prev = existingById.get(item.id);
    nextRefs.push({
      id: item.id,
      imageUrl: item.imageUrl,
      source: normalizeLegacyReferenceSource(item.source),
      sourceUrl: item.sourceUrl,
      title: typeof item.title === "string" ? item.title : "Reference",
      addedAt: prev?.addedAt ?? new Date().toISOString(),
      projectId,
    });
  }

  const changed =
    existingRefs.length !== nextRefs.length ||
    nextRefs.some((next, index) => {
      const prev = existingRefs[index];
      return (
        !prev ||
        prev.id !== next.id ||
        prev.imageUrl !== next.imageUrl ||
        prev.source !== next.source ||
        (prev.sourceUrl ?? undefined) !== (next.sourceUrl ?? undefined) ||
        prev.title !== next.title ||
        prev.projectId !== next.projectId
      );
    });

  if (changed) {
    setProjectReferences(projectId, nextRefs);
  }
}

export function saveUnifiedCanvas(
  projectId: string,
  state: UnifiedCanvasState,
  options?: { touchSyncMeta?: boolean; draftBase?: CanvasDraftBase },
): boolean {
  if (typeof window === "undefined") return false;

  const toSave = stripCanvasForPersistence(state);
  const serialize = options?.draftBase?.guest ? serializeGuestCanvas : JSON.stringify;

  let savedPayload: UnifiedCanvasState | null = null;
  try {
    window.localStorage.setItem(
      `${CANVAS_V3_PREFIX}${projectId}`,
      serialize(toSave)
    );
    savedPayload = toSave;
  } catch {
    // Quota exceeded — try without export artifact code
    try {
      const fallback = {
        ...toSave,
        exportArtifact: toSave.exportArtifact
          ? { ...toSave.exportArtifact, code: "" }
          : null,
      };
      window.localStorage.setItem(
        `${CANVAS_V3_PREFIX}${projectId}`,
        serialize(fallback)
      );
      savedPayload = fallback;
    } catch {
      // Nothing more we can do; leave sync metadata untouched so stale cache
      // is never stamped as newer than Convex.
    }
  }

  if (!savedPayload) return false;

  // Sync non-inline reference items back to legacy storage only when they actually change
  try {
    syncLegacyProjectReferencesIfChanged(projectId, state.items);
  } catch {
    // Non-critical — legacy sync failure shouldn't block save
  }

  if (options?.touchSyncMeta !== false) {
    touchLocalCanvasSyncMetadata(projectId, hashCanvasPersistState(savedPayload), options?.draftBase);
  }
  return true;
}

/**
 * Remove the cached canvas body and sync metadata for `projectId` from localStorage.
 * Used after a confirmed Convex save/adoption when localStorage cannot fit the
 * authoritative canvas body, so a stale cached copy cannot remain and overwrite Convex.
 */
export function clearLocalCanvasCache(projectId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${CANVAS_V3_PREFIX}${projectId}`);
  } catch {
    // Non-critical cache cleanup failure.
  }
  clearCanvasSyncMetadata(projectId);
}

/**
 * Return the persist hash of the canvas body currently stored in localStorage
 * for `projectId`, or `null` if no valid canvas body is cached.
 */
export function getSavedUnifiedCanvasHash(projectId: string): string | null {
  const saved = loadSavedUnifiedCanvas(projectId);
  return saved ? hashCanvasPersistState(saved) : null;
}

/**
 * Persist `state` to localStorage and stamp `meta` ONLY when the matching canvas body
 * (`expectedHash`) is actually stored in localStorage.
 *
 * When localStorage cannot store the matching body (e.g. `QuotaExceededError` or an
 * export-artifact fallback mismatch), avoids stamping the new revision onto a stale
 * cached body and (by default) clears the stale local cache + sync metadata so reload
 * adopts the authoritative Convex document cleanly.
 */
export function syncLocalCanvasCache(
  projectId: string,
  state: UnifiedCanvasState,
  meta: Omit<CanvasSyncMetadata, "contentHash">,
  options?: { expectedHash?: string; clearOnFailure?: boolean },
): boolean {
  const expectedHash =
    options?.expectedHash ?? hashCanvasPersistState(stripCanvasForPersistence(state));
  let storedHash = getSavedUnifiedCanvasHash(projectId);

  if (storedHash !== expectedHash) {
    const saved = saveUnifiedCanvas(projectId, state, { touchSyncMeta: false, draftBase: meta.guest ? meta : undefined });
    storedHash = saved ? getSavedUnifiedCanvasHash(projectId) : null;
  }

  if (storedHash !== expectedHash) {
    if (options?.clearOnFailure !== false) {
      clearLocalCanvasCache(projectId);
    }
    return false;
  }

  const metaSaved = saveCanvasSyncMetadata(
    projectId,
    {
      ...meta,
      contentHash: expectedHash,
    },
    { allowSessionFallback: meta.source === "local" && options?.clearOnFailure === false },
  );
  if (!metaSaved) {
    // Guest writes already carry their ownership inside the matching body.
    // Keep that copy while the editor retries the separate sync record.
    if (!meta.guest && options?.clearOnFailure !== false) {
      clearLocalCanvasCache(projectId);
    }
    return false;
  }
  return true;
}

/** Read a saved canvas, including an intentionally empty one. */
export function loadSavedUnifiedCanvas(projectId: string): UnifiedCanvasState | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(`${CANVAS_V3_PREFIX}${projectId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.schemaVersion === 3 || parsed.schemaVersion === 4) && Array.isArray(parsed.items)) {
        delete parsed.browserGuest;
        const loadedState = parsed as UnifiedCanvasState;
        loadedState.components ??= [];
        const { agentDirections, variables, ...loadedWithoutDirections } = loadedState;
        const normalizedDirections = sanitizeAgentDirections(agentDirections);
        const normalizedVariables = sanitizeDesignVariableStore(variables);
        const normalizedItems = enforceCanvasSketchByteBudget(loadedState.items);
        return {
          ...loadedWithoutDirections,
          items: normalizedItems,
          schemaVersion: 4,
          activeBreakpoint: loadedState.activeBreakpoint ?? "desktop",
          ...(normalizedDirections ? { agentDirections: normalizedDirections } : {}),
          ...(normalizedVariables ? { variables: normalizedVariables } : {}),
          selection: {
            ...loadedState.selection,
            selectedNodeIds: loadedState.selection.selectedNodeIds ?? [],
          },
          prompt: {
            ...createEmptyCanvas().prompt,
            ...loadedState.prompt,
            isGenerating: false,
            agentSteps: [],
            generationResult: null,
          },
          aiPreview: null,
          masterEditSession: null,
          variantPreview: null,
          generatedTreeSnapshot: undefined,
          pendingTasteEdits: undefined,
          designSignals: undefined,
        };
      }
    }
  } catch {
    // Malformed data — let the caller fall back to migration or a fresh canvas.
  }
  return null;
}

/**
 * Load unified canvas state from localStorage.
 * Falls back to migrateToV3() if no V3 data exists or it's malformed.
 */
export function loadUnifiedCanvas(projectId: string): UnifiedCanvasState {
  runAutoToHugMigration();
  if (typeof window === "undefined") return createEmptyCanvas();
  const saved = loadSavedUnifiedCanvas(projectId);
  if (saved) return saved;

  // No valid V3 state — run migration from legacy data
  try {
    return migrateToV3(projectId);
  } catch {
    // Total migration failure — return empty canvas
    return createEmptyCanvas();
  }
}
