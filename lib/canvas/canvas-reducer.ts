/**
 * V3 Canvas Reducer — useReducer-style state engine for the unified canvas.
 *
 * Handles all mutations, selection, viewport, history, prompt, and generation actions.
 * History is managed via the snapshot-based history engine (history.ts).
 */

import { artboardBreakpoint } from "./responsive-tree";
import { overridePatch, resolveEffectiveStyle } from "./breakpoint-override";
import { applyConstraintsToDirectChildren } from "./constraints";
import { BREAKPOINT_WIDTHS, type PageNode, type Breakpoint } from "./compose";
import type { DesignNode, DesignNodeContent, DesignNodeStyle } from "./design-node";
import {
  BINDABLE_STYLE_KEYS,
  createDefaultVariableStore,
  sanitizeDesignVariableStore,
  type BindableStyleKey,
  type DesignVariable,
  type DesignVariableStore,
  type TokenBindings,
} from "./design-variables";

const BINDABLE_STYLE_KEY_SET = new Set<string>(BINDABLE_STYLE_KEYS);
import {
  findDesignNodeById,
  findDesignNodeParent,
  walkDesignTree,
} from "./design-node";
import {
  findMaster,
  getInstanceBaseTree,
  bakeInstance,
  filterAllowedOverrides,
  isInstanceChild,
  resolveTree as resolveComponentTree,
  makeCompositeId,
} from "./component-resolver";
import {
  mergeInteractionStates,
  mergeInteractionStatesOverride,
  type EditorInteractionState,
} from "./interaction-states";
import {
  getInstanceRootSourceId,
  isResolvedInstanceSubtreeRoot,
} from "./component-override-utils";
import { cloneDesignNodeWithIdMap } from "./design-node";
import { spansToPlainText } from "./rich-text";
import { buildGenerationBaseline } from "./taste-edit-tracker";
import { isVectorFrameItem, stripVectorBreakoutStyle, unwrapVectorFrameToSvgNode } from "./pen-path";
import { screenIdForArtboard, type DesignSignal } from "@/lib/taste/preferences";

/** A design signal before the reducer stamps its id and time. */
export type DesignSignalInput = DesignSignal extends infer S ? (S extends DesignSignal ? Omit<S, "id" | "at"> : never) : never;

const MAX_QUEUED_SIGNALS = 50;

function queueSignal(state: CanvasReducerState, signal: DesignSignalInput): DesignSignal[] {
  const stamped = { ...signal, id: uid("signal"), at: Date.now() } as DesignSignal;
  return [...(state.designSignals ?? []), stamped].slice(-MAX_QUEUED_SIGNALS);
}
import { isBuiltinMasterId } from "./component-builtins";
import type {
  ComponentMaster, ComponentInstanceRef, NodeOverride,
} from "./design-node";
import {
  canQueueAgentDirection,
  isOpenAgentDirection,
  isValidAgentDirectionStatus,
  MAX_DIRECTION_LINKED_IDS,
  MAX_DIRECTION_MESSAGES,
  resolvePickedBrainstormOption,
  sanitizeAgentDirections,
  sanitizeDirectionMessage,
  trimAgentDirectionHistory,
} from "./agent-direction";
import type {
  AgentDirection,
  AgentDirectionStatus,
  DirectionMessage,
  UnifiedCanvasState,
  CanvasItem,
  ArtboardItem,
  FrameItem,
  TextItem,
  CodeItem,
  SketchItem,
  SketchToolStyle,
  PromptRun,
  MasterEditSession,
  MasterEditReturnTarget,
  VariantPreviewVariant,
} from "./unified-canvas-state";
import { createCodeItem } from "./unified-canvas-state";
import {
  appendStrokeToSketch,
  createSketchItemFromStroke,
  detachSketchFromTarget,
  detachSketchesTargetingRemovedItems,
  enforceCanvasSketchByteBudget,
  isValidSketchTarget,
  resolveSketchWorldRect,
  sanitizeSketchItem,
} from "./sketch-path";
import { stableSerialize } from "./canvas-content-hash";
import { keepLocalViewState } from "./canvas-merge";
import {
  createHistoryStack,
  pushHistory,
  undo,
  redo,
  canUndo as historyCanUndo,
  canRedo as historyCanRedo,
  rebaseHistoryStack,
  type HistoryStack,
  type RemoteRebase,
} from "./history";
import {
  normalizeSelection,
  allAbsolute,
  allSameParent,
  getSelectionBounds,
  computeRectAlignment,
  computeRectDistribution,
  computeTidyUp,
  computeSwapPositions,
  getCanvasItemDisplayBounds,
  resolveNodeLayoutRects,
  findLCA,
  getNodeDepth,
  type AlignDirection,
  type DistributeAxis,
  type LayoutRect,
  type MeasuredNodeSizes,
} from "./multi-select-helpers";
import { getNodeTree, withUpdatedTree, canvasItemToDesignNode, designNodeToCanvasItem } from "./canvas-item-conversion";

// ─── Action Types ────────────────────────────────────────────────────────────

export type CanvasAction =
  // Items
  | { type: "ADD_ITEM"; item: CanvasItem }
  | { type: "REMOVE_ITEM"; itemId: string }
  | { type: "REMOVE_ITEMS"; itemIds: string[] }
  | { type: "DUPLICATE_ITEM"; itemId: string }
  | { type: "UPDATE_ITEM"; itemId: string; changes: Partial<CanvasItem> }
  | { type: "MOVE_ITEM"; itemId: string; x: number; y: number }
  | { type: "MOVE_ITEMS"; itemIds: string[]; dx: number; dy: number }
  | {
      type: "SET_ITEM_POSITIONS";
      positions: Array<{ itemId: string; x: number; y: number }>;
    }
  | {
      type: "COMMIT_ITEM_DRAG";
      description?: string;
      /** Pre-drag coordinates recorded at drag start (before any movement). */
      startPositions: Array<{ itemId: string; x: number; y: number }>;
      /** Final coordinates on pointer-up. */
      finalPositions: Array<{ itemId: string; x: number; y: number }>;
    }
  | { type: "REORDER_ITEM"; itemId: string; newZIndex: number }

  // Artboard node editing
  | {
      type: "UPDATE_NODE";
      itemId: string;
      nodeId: string;
      changes: Partial<PageNode> | Partial<DesignNode>;
      /** Content fields to merge into the same node on same-siteId artboards (only these fields). */
      siteContentPatch?: Partial<DesignNodeContent>;
    }
  | { type: "UPDATE_NODE_STYLE"; itemId: string; nodeId: string; style: Partial<DesignNodeStyle>; source?: "user" | "generated" }
  | {
      type: "UPDATE_NODE_STYLE_BATCH";
      itemId: string;
      nodeIds: string[];
      style: Partial<DesignNodeStyle>;
      /** Optional per-node style patches; overrides `style` for matching nodeIds so multi-node drags apply in one reducer pass. */
      nodeStyles?: Record<string, Partial<DesignNodeStyle>>;
      source?: "user" | "generated";
      /** The caller already pushed history before this write (the inspector does, once per edit burst). */
      historyPushed?: boolean;
    }
  | { type: "UPDATE_TEXT_CONTENT_SITE"; itemId: string; nodeId: string; text: string }
  | { type: "UPDATE_TEXT_STYLE_SITE"; itemId: string; nodeId: string; style: Partial<DesignNodeStyle> }
  | { type: "REORDER_NODE"; itemId: string; nodeId: string; newIndex: number; parentNodeId?: string; skipHistory?: boolean }
  | { type: "REPARENT_NODE"; itemId: string; nodeId: string; sourceParentId: string | undefined; targetParentId: string | undefined; targetIndex: number }
  | {
      type: "INSERT_SECTION";
      itemId: string;
      index?: number;
      section: PageNode | DesignNode;
      /** When set, insert under this frame/group; omit = page root children (legacy) */
      parentNodeId?: string | null;
    }
  | {
      type: "PASTE_DESIGN_NODES";
      itemId: string;
      nodes: DesignNode[];
      /** Insert after this id among siblings under parentNodeId (or root if parent omitted) */
      insertAfterId?: string | null;
      /** When set, paste into this frame/group's children; omit = page root children */
      parentNodeId?: string | null;
    }
  | { type: "DUPLICATE_SECTION"; itemId: string; nodeId: string }
  | { type: "DELETE_SECTION"; itemId: string; nodeId: string }
  | { type: "REPLACE_SECTION"; itemId: string; nodeId: string; replacement: DesignNode }
  | {
      type: "RESET_NODE_STYLE_OVERRIDE";
      itemId: string;
      nodeId: string;
      property: keyof DesignNodeStyle;
      breakpoint: Breakpoint;
      /** The caller already pushed history (one undo step for several resets or writes). */
      skipHistory?: boolean;
    }
  | { type: "TOGGLE_NODE_HIDDEN"; itemId: string; nodeId: string; breakpoint: Breakpoint }

  // Selection
  | { type: "SELECT_ITEM"; itemId: string; addToSelection?: boolean }
  | { type: "SELECT_NODE"; itemId: string; nodeId: string }
  | { type: "DESELECT_ALL" }
  | { type: "ESCAPE" }

  // Multi-select
  | { type: "TOGGLE_NODE_SELECTION"; itemId: string; nodeId: string }
  | { type: "SET_SELECTED_NODES"; itemId: string; nodeIds: string[] }
  | { type: "CLEAR_MULTI_SELECTION" }
  | { type: "ALIGN_NODES"; itemId: string; direction: AlignDirection; measuredSizes?: MeasuredNodeSizes }
  | { type: "DISTRIBUTE_NODES"; itemId: string; axis: DistributeAxis; measuredSizes?: MeasuredNodeSizes }
  | { type: "TIDY_UP_NODES"; itemId: string; nodeIds: string[]; gap?: number; measuredSizes?: MeasuredNodeSizes }
  | { type: "SWAP_NODES"; itemId: string; nodeIds: [string, string]; measuredSizes?: MeasuredNodeSizes }
  | { type: "ALIGN_ITEMS"; itemIds: string[]; direction: AlignDirection }
  | { type: "DISTRIBUTE_ITEMS"; itemIds: string[]; axis: DistributeAxis }
  | { type: "TIDY_UP_ITEMS"; itemIds: string[]; gap?: number }
  | { type: "SWAP_ITEMS"; itemIds: [string, string] }
  | { type: "GROUP_NODES"; itemId: string }
  | { type: "UNGROUP_NODES"; itemId: string; nodeId: string }

  // Viewport
  | { type: "SET_VIEWPORT"; pan: { x: number; y: number }; zoom: number }

  // History
  | { type: "UNDO" }
  | { type: "REDO" }
  | { type: "PUSH_HISTORY"; description: string; coalesceKey?: symbol }
  /**
   * Drops the newest history entry when it records no change: the items and components it holds
   * equal the current ones (an edit reverted inside its own burst, e.g. Escape in a hex field).
   * Anything else leaves history alone.
   */
  | { type: "DROP_NOOP_HISTORY" }
  | { type: "REVERT_HISTORY_SESSION"; coalesceKey: symbol }

  // Prompt
  | { type: "SET_PROMPT"; value: string }
  | { type: "SET_SITE_TYPE"; siteType: import("./templates").SiteType }
  | { type: "TOGGLE_PROMPT_PANEL" }
  | { type: "SET_SPLIT_RATIO"; ratio: number }
  | { type: "ADD_PROMPT_HISTORY"; entry: PromptRun }
  | { type: "SET_PROMPT_STATUS"; isGenerating?: boolean; agentSteps?: string[]; generationResult?: import("./unified-canvas-state").GenerationResult; liveSections?: DesignNode[] }

  // Generation
  | { type: "REPLACE_SITE"; artboards: ArtboardItem[]; promptEntry: PromptRun }
  | { type: "RESTORE_SITE"; artboards: ArtboardItem[] }

  // AI Preview
  | { type: "START_AI_PREVIEW"; prompt: string; nodeId: string }
  | { type: "ACCEPT_AI_PREVIEW" }
  | { type: "RESTORE_AI_PREVIEW" }

  // Component system (Track 3)
  | { type: "CREATE_MASTER"; itemId: string; nodeId: string; name: string; category: string }
  | { type: "INSERT_INSTANCE"; itemId: string; masterId: string; index?: number; presetId?: string | null }
  | { type: "SET_INSTANCE_PRESET"; itemId: string; instanceNodeId: string; presetId: string | null }
  | { type: "DETACH_INSTANCE"; itemId: string; nodeId: string }
  | { type: "UPDATE_INSTANCE_OVERRIDE"; itemId: string; instanceId: string; masterNodeId: string; override: NodeOverride }
  | { type: "UPDATE_INSTANCE_OVERRIDE_BATCH"; itemId: string; instanceIds: string[]; masterNodeIds: string[]; override: NodeOverride }
  | { type: "RESET_INSTANCE_OVERRIDE_FIELD"; itemId: string; instanceId: string; masterNodeId: string; category: "style" | "content" | "hidden" | "all"; field: string }
  /**
   * Sets and removes style keys on one instance child's override entry, read from the current
   * state and filtered by filterAllowedOverrides. A removed key shows the master value again.
   * Pushes history unless `skipHistory`; a write that changes nothing pushes nothing.
   */
  | {
      type: "SET_INSTANCE_OVERRIDE_KEYS";
      itemId: string;
      instanceId: string;
      masterNodeId: string;
      set?: Partial<DesignNodeStyle>;
      remove?: Array<keyof DesignNodeStyle>;
      skipHistory?: boolean;
      description?: string;
    }
  | { type: "RESET_ALL_OVERRIDES"; itemId: string; nodeId: string }
  | { type: "DELETE_MASTER"; masterId: string }
  | { type: "RENAME_MASTER"; masterId: string; name: string }

  // Built-in promotion (Track 3)
  | { type: "PROMOTE_BUILTIN_TO_USER"; itemId: string; instanceNodeId: string }

  // Master edit mode (Track 3)
  | { type: "ENTER_MASTER_EDIT"; masterId: string; returnTo?: MasterEditReturnTarget | null }
  | { type: "UPDATE_MASTER_NODE"; masterId: string; nodeId: string; changes: Partial<DesignNode> }
  | { type: "UPDATE_MASTER_NODE_STYLE"; masterId: string; nodeId: string; style: Partial<import("./design-node").DesignNodeStyle> }
  | { type: "COMMIT_MASTER_EDIT" }
  | { type: "CANCEL_MASTER_EDIT" }

  // Canvas-level creation tools
  | { type: "ADD_FRAME"; x: number; y: number; width: number; height: number }
  | { type: "ADD_TEXT"; x: number; y: number; width: number; height: number; mode: "click" | "drag"; foreground?: string }
  | {
      type: "ADD_CODE";
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      name?: string;
      language?: string;
      content?: string;
      viewMode?: import("./unified-canvas-state").CodeViewMode;
      previewUrl?: string;
    }
  | { type: "ADD_ARTBOARD"; x: number; y: number; breakpoint: Breakpoint; name?: string; siteId?: string }
  | { type: "CONVERT_TO_ARTBOARD"; itemId: string; breakpoint: Breakpoint }
  | {
      type: "REPARENT_TO_ARTBOARD";
      itemId: string;
      artboardId: string;
      parentNodeId: string;
      index: number;
      skipHistory?: boolean;
      /** Pre-drag canvas position of `itemId` so the Undo snapshot restores it to where the drag began. */
      historyOrigin?: { x: number; y: number };
      /** Final canvas-world drop coordinates for `itemId`. */
      dropPos?: { x: number; y: number };
    }
  | { type: "REPARENT_TO_CANVAS"; artboardId: string; nodeId: string }

  // Persistence
  | { type: "LOAD_STATE"; state: UnifiedCanvasState }
  | { type: "APPLY_REMOTE_STATE"; state: UnifiedCanvasState; rebase?: RemoteRebase }

  // Taste feedback loop
  | { type: "SET_GENERATED_SNAPSHOT"; snapshots: Record<string, import("./design-node").DesignNode> }
  | { type: "SET_PENDING_TASTE_EDITS"; edits: import("./taste-edit-tracker").TasteEdit[] }
  /** Preference learning (1.6): queue a design action; the editor's learning hook drains the queue. */
  | { type: "RECORD_DESIGN_SIGNAL"; signal: DesignSignalInput }
  | { type: "CLEAR_DESIGN_SIGNALS"; ids: string[] }

  // Variant comparison (1+1 derivation)
  | { type: "SET_VARIANT_PREVIEW"; itemId: string; variants: VariantPreviewVariant[] }
  | { type: "SET_ACTIVE_VARIANT"; index: number }
  | { type: "PICK_VARIANT"; variantIndex: number }

  // Responsive editing
  | { type: "SET_ACTIVE_BREAKPOINT"; breakpoint: Breakpoint }

  // Interactive states editing (transient, non-history)
  | { type: "SET_INTERACTION_STATE"; state: EditorInteractionState }

  // Agent direction queue (MCP handoff & visual brainstorm)
  | { type: "ADD_AGENT_DIRECTION"; direction: AgentDirection; clearPrompt?: boolean }
  | {
      type: "UPDATE_AGENT_DIRECTION";
      directionId: string;
      changes: Partial<
        Pick<
          AgentDirection,
          "status" | "agentNote" | "actorLabel" | "prompt" | "pickedOptionId" | "pickedOptionMessageId"
        >
      >;
    }
  | { type: "REMOVE_AGENT_DIRECTION"; directionId: string }
  | { type: "CLEAR_RESOLVED_AGENT_DIRECTIONS" }
  | {
      type: "APPEND_DIRECTION_MESSAGE";
      directionId: string;
      message: DirectionMessage;
      status?: AgentDirectionStatus;
      sketchItemIds?: string[];
      referenceItemIds?: string[];
    }
  | {
      type: "PICK_BRAINSTORM_OPTION";
      directionId: string;
      optionId: string;
      /** Owning round message ID containing `optionId`, disambiguating reused IDs across rounds. */
      optionMessageId?: string;
      /** Optional idempotency ID for the appended user confirmation message. */
      messageId?: string;
      note?: string;
    }
  | {
      type: "CLEANUP_UNPICKED_OPTIONS";
      directionId: string;
    }

  // Freehand sketch & redline layers (Plan 035)
  | {
      type: "ADD_SKETCH_STROKE";
      sketchId?: string | null;
      targetItemId?: string | null;
      strokeId?: string;
      points: Array<{ x: number; y: number }>;
      color: string;
      strokeWidth: number;
      style?: SketchToolStyle;
      name?: string;
    }
  | { type: "ERASE_SKETCH_STROKE"; sketchId: string; strokeId: string }
  | {
      type: "UPDATE_SKETCH";
      sketchId: string;
      patch: Partial<Pick<SketchItem, "name" | "label" | "visible" | "locked" | "targetItemId">>;
    }
  | { type: "CLEAR_SKETCH"; sketchId: string }

  // Live design variables
  | { type: "SET_VARIABLE_STORE"; store: DesignVariableStore }
  | { type: "SET_ACTIVE_VARIABLE_MODE"; modeId: string }
  | { type: "UPSERT_DESIGN_VARIABLE"; variable: DesignVariable }
  | { type: "DELETE_DESIGN_VARIABLE"; variableId: string };

// ─── Reducer State (extends UnifiedCanvasState with in-memory history) ───────

export type CanvasHistoryStack = HistoryStack & {
  /**
   * Full pre-session history saved while editing a component master so canceling
   * or committing with no net changes restores the outer undo/redo stack intact.
   * Stored inside `history` so `extractCanvasState` automatically excludes it from persistence.
   */
  masterEditSavedHistory?: HistoryStack | null;
};

export type CanvasReducerState = UnifiedCanvasState & {
  history: CanvasHistoryStack;
};

function snapshotHistoryForMasterEdit(history: CanvasHistoryStack): {
  savedHistory: HistoryStack;
  inSessionHistory: CanvasHistoryStack;
} {
  const { masterEditSavedHistory: _ignored, ...preSession } = history;
  void _ignored;
  const savedHistory: HistoryStack = {
    ...preSession,
    entries: [...preSession.entries],
  };
  const boundaryEnd = Math.max(0, preSession.cursor + 1);
  const inSessionHistory: CanvasHistoryStack = {
    ...preSession,
    entries: preSession.entries.slice(0, boundaryEnd),
    masterEditSavedHistory: savedHistory,
  };
  return { savedHistory, inSessionHistory };
}

function restoreHistoryFromMasterEdit(
  history: CanvasHistoryStack,
  boundaryIndex: number,
): HistoryStack {
  if (history.masterEditSavedHistory) {
    return {
      ...history.masterEditSavedHistory,
      entries: [...history.masterEditSavedHistory.entries],
    };
  }
  const { masterEditSavedHistory: _ignored, ...clean } = history;
  void _ignored;
  const boundaryEnd = Math.max(0, boundaryIndex + 1);
  return {
    ...clean,
    entries: clean.entries.slice(0, boundaryEnd),
    cursor: Math.min(clean.cursor, boundaryIndex),
  };
}

export function createInitialReducerState(canvas: UnifiedCanvasState): CanvasReducerState {
  return {
    ...canvas,
    activeInteractionState: "default",
    history: createHistoryStack(50),
    masterEditSession: null,
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

// Tree node union — both PageNode and DesignNode share .id, .children, .type, .name
type TreeNode = PageNode | DesignNode;

function now(): string {
  return new Date().toISOString();
}

function isTextNodeType(type: PageNode["type"]): boolean {
  return type === "heading" || type === "paragraph" || type === "button";
}

/**
 * Recursively update a node within a PageNode tree by nodeId.
 */
function updateNodeInTree<T extends TreeNode>(
  node: T,
  nodeId: string,
  updater: (n: T) => T
): T {
  if (node.id === nodeId) return updater(node);
  if (!node.children) return node;

  const updatedChildren = node.children.map((child) =>
    updateNodeInTree(child as T, nodeId, updater)
  );

  // Only create a new object if a child actually changed
  if (updatedChildren.every((child, i) => child === node.children![i])) {
    return node;
  }

  return { ...node, children: updatedChildren } as T;
}

function updateNodesInTree<T extends TreeNode>(
  node: T,
  updaters: ReadonlyMap<string, (n: T) => T>
): T {
  const updater = updaters.get(node.id);
  const nextNode = updater ? updater(node) : node;
  if (!nextNode.children || nextNode.children.length === 0) return nextNode;

  let changed = false;
  const updatedChildren = nextNode.children.map((child) => {
    const nextChild = updateNodesInTree(child as T, updaters);
    if (nextChild !== child) changed = true;
    return nextChild;
  });

  if (!changed) return nextNode;
  return { ...nextNode, children: updatedChildren } as T;
}

/**
 * The style patch the inspector sends for a padding edit: only the sides that changed.
 * applyNodeStylePatch merges them per node, so spreading the primary node's padding in here
 * would copy its other sides onto every selected node.
 */
export function buildPaddingStylePatch(
  patch: Partial<NonNullable<DesignNodeStyle["padding"]>>,
): Partial<DesignNodeStyle> {
  return { padding: { ...patch } };
}

type StylableNode = {
  style?: Partial<DesignNodeStyle>;
  responsiveOverrides?: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>;
};

/**
 * The node with `responsiveOverrides[breakpoint]` replaced by `override`. An empty override drops
 * the breakpoint entry, and no entries left drops `responsiveOverrides`.
 */
function withBreakpointOverride<T extends TreeNode>(node: T, breakpoint: Breakpoint, override: Partial<DesignNodeStyle>): T {
  const current = node as unknown as StylableNode;
  const nextOverrides: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>> = { ...current.responsiveOverrides };
  if (Object.keys(override).length > 0) nextOverrides[breakpoint] = override;
  else delete nextOverrides[breakpoint];
  if (Object.keys(nextOverrides).length > 0) return { ...node, responsiveOverrides: nextOverrides } as T;
  const { responsiveOverrides: _dropped, ...rest } = node as T & StylableNode;
  void _dropped;
  return rest as unknown as T;
}

/** Copies an object without its `undefined` values. */
function withoutUndefined<V extends object>(value: V): V {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as V;
}

/**
 * Looks up a master node's base style for a component instance child so override merges
 * know whether to preserve `{}` tombstones for cleared interaction states.
 */
function findMasterNodeBaseStyle(
  components: ComponentMaster[],
  instanceNode: DesignNode,
  masterNodeId: string,
): DesignNodeStyle | undefined {
  const ref = instanceNode.componentRef;
  if (!ref) return undefined;
  const master = findMaster(components, ref.masterId);
  if (!master) return undefined;
  const baseTree = getInstanceBaseTree(master, ref.presetId);
  return findDesignNodeById(baseTree, masterNodeId)?.style;
}

/**
 * Merges incoming instance style overrides onto existing instance style overrides,
 * deep-merging `states` per interaction state (`hover` | `active` | `focus`) so editing
 * one state on an instance child preserves sibling state overrides and clear tombstones.
 */
function mergeInstanceOverrideStyle(
  existingStyle: NodeOverride["style"] | undefined,
  incomingStyle: NodeOverride["style"] | undefined,
  masterBaseStyle?: DesignNodeStyle,
): NodeOverride["style"] | undefined {
  if (!incomingStyle) return existingStyle;
  const nextStyle: Record<string, unknown> = { ...(existingStyle ?? {}), ...incomingStyle };
  if (Object.prototype.hasOwnProperty.call(incomingStyle, "states")) {
    const mergedStates = mergeInteractionStatesOverride(
      existingStyle?.states,
      incomingStyle.states,
      masterBaseStyle?.states,
    );
    if (mergedStates !== undefined) {
      nextStyle.states = mergedStates;
    } else {
      delete nextStyle.states;
    }
  }
  return Object.keys(nextStyle).length > 0 ? (nextStyle as NodeOverride["style"]) : undefined;
}

/**
 * Applies a style patch to one node at a breakpoint (UPDATE_NODE_STYLE and its batch form).
 * Desktop edits write `style`; other breakpoints write `responsiveOverrides[breakpoint]`.
 * Every key replaces, except `padding`, which merges per side with that node's own padding, so
 * a single-side or multi-select edit never copies another node's sides. A side set to
 * `undefined` in the patch is cleared. The renderer merges an override over style shallowly
 * (resolveBreakpointTree), so an override `padding` replaces the base padding whole: the first
 * padding override on a node starts from its base padding so untouched sides keep rendering.
 *
 * Because JSON drops `undefined`, both incoming and existing clears follow overridePatch.
 * When the base style has a value and the key has an OVERRIDE_CLEARED_VALUE (0, 1, "", ...),
 * the override stores that value to preserve the clear. Other cleared keys inherit desktop.
 * A cleared padding side is omitted, and an empty override is removed.
 */
function applyChildConstraintsAfterResize<T extends TreeNode>(
  prevNode: T,
  nextNode: T,
  patch: Partial<DesignNodeStyle>,
  breakpoint: Breakpoint,
): T {
  if (!("width" in patch) && !("height" in patch)) return nextNode;
  if ((prevNode as { type?: string }).type === "page") return nextNode;
  const designNext = nextNode as unknown as DesignNode;
  if (!designNext.children || designNext.children.length === 0) return nextNode;
  const oldEff = resolveEffectiveStyle(prevNode as unknown as DesignNode, breakpoint);
  const newEff = resolveEffectiveStyle(designNext, breakpoint);
  const updated = applyConstraintsToDirectChildren(
    designNext,
    {
      width: typeof oldEff.width === "number" ? oldEff.width : undefined,
      height: typeof oldEff.height === "number" ? oldEff.height : undefined,
    },
    {
      width: typeof newEff.width === "number" ? newEff.width : undefined,
      height: typeof newEff.height === "number" ? newEff.height : undefined,
    },
    breakpoint,
  );
  return updated === designNext ? nextNode : (updated as unknown as T);
}

export function applyNodeStylePatch<T extends TreeNode>(node: T, patch: Partial<DesignNodeStyle>, breakpoint: Breakpoint): T {
  const current = node as unknown as StylableNode;
  const paddingPatch = patch.padding;
  const hasTokenBindingsPatch = "tokenBindings" in patch;
  const hasStatesPatch = "states" in patch;
  if (breakpoint === "desktop") {
    const style: Partial<DesignNodeStyle> = { ...current.style, ...patch };
    if (paddingPatch) style.padding = { ...current.style?.padding, ...paddingPatch };
    if (hasTokenBindingsPatch) {
      const rawBindings = patch.tokenBindings;
      if (!rawBindings || typeof rawBindings !== "object") {
        delete style.tokenBindings;
      } else {
        const cleaned: TokenBindings = {};
        for (const [rawKey, rawVal] of Object.entries(rawBindings)) {
          if (BINDABLE_STYLE_KEY_SET.has(rawKey) && typeof rawVal === "string" && rawVal.length > 0) {
            cleaned[rawKey as BindableStyleKey] = rawVal;
          }
        }
        if (Object.keys(cleaned).length > 0) style.tokenBindings = cleaned;
        else delete style.tokenBindings;
      }
    }
    if (hasStatesPatch) {
      if (patch.states === undefined) {
        delete style.states;
      } else {
        const mergedStates = mergeInteractionStates(current.style?.states, patch.states);
        if (mergedStates) style.states = mergedStates;
        else delete style.states;
      }
    }
    return applyChildConstraintsAfterResize(node, { ...node, style } as T, patch, breakpoint);
  }
  const existing = current.responsiveOverrides?.[breakpoint];
  const existingClears = Object.fromEntries(Object.entries(existing ?? {}).filter(([, value]) => value === undefined));
  const { set, drop } = overridePatch({ ...existingClears, ...patch }, current.style);
  const override = { ...existing, ...set };
  for (const key of drop) delete override[key];
  if (paddingPatch) override.padding = withoutUndefined({ ...(existing?.padding ?? current.style?.padding), ...paddingPatch });
  if (hasTokenBindingsPatch) {
    const baseBindings = current.style?.tokenBindings;
    const rawBindings = patch.tokenBindings;
    if (rawBindings === undefined) {
      const tombstones: TokenBindings = {};
      for (const [k, v] of Object.entries(baseBindings ?? {})) {
        if (BINDABLE_STYLE_KEY_SET.has(k) && typeof v === "string" && v.length > 0) {
          tombstones[k as BindableStyleKey] = "";
        }
      }
      if (Object.keys(tombstones).length > 0) override.tokenBindings = tombstones;
      else delete override.tokenBindings;
    } else if (rawBindings && typeof rawBindings === "object") {
      const entries = Object.entries(rawBindings);
      if (entries.length === 0) {
        const hasBase = Object.values(baseBindings ?? {}).some((v) => typeof v === "string" && v.length > 0);
        if (hasBase) override.tokenBindings = {};
        else delete override.tokenBindings;
      } else {
        const nextBindings: TokenBindings = { ...(existing?.tokenBindings ?? {}) };
        for (const [rawKey, rawVal] of entries) {
          if (!BINDABLE_STYLE_KEY_SET.has(rawKey)) continue;
          const k = rawKey as BindableStyleKey;
          if (typeof rawVal === "string" && rawVal.length > 0) {
            nextBindings[k] = rawVal;
          } else if (baseBindings?.[k]) {
            nextBindings[k] = "";
          } else {
            delete nextBindings[k];
          }
        }
        if (Object.keys(nextBindings).length > 0) override.tokenBindings = nextBindings;
        else delete override.tokenBindings;
      }
    } else {
      delete override.tokenBindings;
    }
  }
  if (hasStatesPatch) {
    const mergedStates = mergeInteractionStatesOverride(
      existing?.states,
      patch.states,
      current.style?.states,
    );
    if (mergedStates !== undefined) override.states = mergedStates;
    else delete override.states;
  }
  return applyChildConstraintsAfterResize(
    node,
    withBreakpointOverride(node, breakpoint, override),
    patch,
    breakpoint,
  );
}

function reorderTopLevelSections(
  pageTree: TreeNode,
  nodeId: string,
  newIndex: number
): TreeNode | null {
  const children = pageTree.children ?? [];
  // PageNode trees: only reorder "section" type children
  // DesignNode trees: all top-level children are sections (frames)
  const isDesignTree = pageTree.type !== "page";
  const topLevelSections = isDesignTree ? children : children.filter((child) => child.type === "section");
  const currentIndex = topLevelSections.findIndex((child) => child.id === nodeId);

  if (
    currentIndex === -1 ||
    newIndex < 0 ||
    newIndex >= topLevelSections.length ||
    currentIndex === newIndex
  ) {
    return null;
  }

  const reorderedSections = [...topLevelSections];
  const [movedSection] = reorderedSections.splice(currentIndex, 1);
  reorderedSections.splice(newIndex, 0, movedSection);

  let sectionCursor = 0;
  const nextChildren = isDesignTree
    ? reorderedSections
    : children.map((child) =>
        child.type === "section" ? reorderedSections[sectionCursor++] : child
      );

  return {
    ...pageTree,
    children: nextChildren,
  };
}

function deepCloneWithNewIds<T extends TreeNode>(node: T): T {
  return {
    ...node,
    id: uid(node.type),
    children: node.children?.map((child) => deepCloneWithNewIds(child as T)),
  } as T;
}

function deepCloneWithIdMap<T extends TreeNode>(
  node: T,
  idMap: Map<string, string>
): T {
  const cloned = JSON.parse(JSON.stringify(node)) as T;
  const assignNewIds = (target: TreeNode): TreeNode => {
    const newId = uid(target.type);
    idMap.set(target.id, newId);
    return {
      ...target,
      id: newId,
      children: target.children?.map((child) => assignNewIds(child)),
    };
  };
  return assignNewIds(cloned) as T;
}

function deepCloneApplyingIdMap<T extends TreeNode>(
  node: T,
  idMap: Map<string, string>
): T {
  const cloned = JSON.parse(JSON.stringify(node)) as T;
  const assignIds = (target: TreeNode): TreeNode => ({
    ...target,
    id: idMap.get(target.id) ?? uid(target.type),
    children: target.children?.map((child) => assignIds(child)),
  });
  return assignIds(cloned) as T;
}

/**
 * Ids of the artboards a structural edit on `sourceArtboard` applies to: the source
 * itself plus its responsive counterparts (the desktop/mobile pair of one page).
 *
 * App screen sets also share one siteId across several artboards (multi-screen
 * generation), but each screen is a different page, so nothing syncs between them.
 * Same rule as `migrateToSingleArtboard`: a site group with a repeated breakpoint or
 * any screen role/purpose is a screen set.
 */
export function responsiveSyncArtboardIds(
  items: CanvasItem[],
  sourceArtboard: ArtboardItem
): Set<string> {
  const ids = new Set<string>([sourceArtboard.id]);
  if (!sourceArtboard.siteId) return ids;
  const group = items.filter(
    (item): item is ArtboardItem =>
      item.kind === "artboard" && item.siteId === sourceArtboard.siteId
  );
  const breakpoints = new Set(group.map((a) => a.breakpoint));
  const isScreenSet =
    breakpoints.size < group.length || group.some((a) => a.screenRole || a.screenPurpose);
  if (isScreenSet) return ids;
  for (const artboard of group) ids.add(artboard.id);
  return ids;
}

function isResponsiveSyncTarget(
  items: CanvasItem[],
  sourceArtboard: ArtboardItem,
  item: CanvasItem
): boolean {
  if (item.id === sourceArtboard.id) return true;
  if (item.kind !== "artboard" || item.siteId !== sourceArtboard.siteId) return false;
  return responsiveSyncArtboardIds(items, sourceArtboard).has(item.id);
}

/**
 * Sync a structural pageTree transform across the target artboard and its responsive
 * counterparts (see `responsiveSyncArtboardIds`). Siblings where `transform` returns
 * null are kept as-is.
 */
function syncSiteArtboardTrees(
  items: CanvasItem[],
  sourceArtboard: ArtboardItem,
  transform: (pageTree: TreeNode, item: ArtboardItem) => TreeNode | null
): CanvasItem[] {
  const syncIds = responsiveSyncArtboardIds(items, sourceArtboard);
  return items.map((item) => {
    if (item.kind !== "artboard" || !syncIds.has(item.id)) return item;
    const nextTree = transform(item.pageTree, item);
    return nextTree ? { ...item, pageTree: nextTree } : item;
  });
}

function allAbsoluteAtBreakpoint(
  nodeIds: string[],
  tree: DesignNode,
  breakpoint: Breakpoint,
): boolean {
  if (nodeIds.length === 0) return false;
  for (const id of nodeIds) {
    const node = findDesignNodeById(tree, id);
    if (!node) return false;
    if (resolveEffectiveStyle(node, breakpoint).position !== "absolute") return false;
  }
  return true;
}

function getNodeLayoutRects(
  nodeIds: string[],
  tree: DesignNode,
  breakpoint: Breakpoint,
  measuredSizes?: MeasuredNodeSizes,
  targetItem?: ArtboardItem | FrameItem,
): LayoutRect[] {
  const containerSize = targetItem
    ? getCanvasItemDisplayBounds(targetItem, breakpoint)
    : undefined;
  return resolveNodeLayoutRects(
    nodeIds,
    tree,
    breakpoint,
    measuredSizes,
    containerSize ? { width: containerSize.width, height: containerSize.height } : undefined,
  );
}

function hasPositionChanges(
  rects: LayoutRect[],
  updates: Map<string, { x?: number; y?: number }>,
): boolean {
  for (const r of rects) {
    const patch = updates.get(r.id);
    if (!patch) continue;
    if (patch.x !== undefined && Math.abs(patch.x - r.x) > 0.01) return true;
    if (patch.y !== undefined && Math.abs(patch.y - r.y) > 0.01) return true;
  }
  return false;
}

function applyNodePositionUpdates(
  tree: DesignNode,
  updates: Map<string, { x?: number; y?: number }>,
  breakpoint: Breakpoint,
): DesignNode {
  let result = tree;
  for (const [nodeId, pos] of updates) {
    const patch: Partial<DesignNodeStyle> = {};
    if (pos.x !== undefined) patch.x = pos.x;
    if (pos.y !== undefined) patch.y = pos.y;
    if (Object.keys(patch).length === 0) continue;
    result = updateNodeInTree(result, nodeId, (node) =>
      applyNodeStylePatch(node, patch, breakpoint),
    );
  }
  return result;
}

function applyTreeTransformToItemOrSyncedArtboards(
  items: CanvasItem[],
  targetItem: ArtboardItem | FrameItem,
  transform: (tree: DesignNode) => DesignNode,
): CanvasItem[] {
  if (targetItem.kind === "artboard") {
    const syncIds = responsiveSyncArtboardIds(items, targetItem);
    return items.map((item) => {
      if (item.kind !== "artboard" || !syncIds.has(item.id)) return item;
      const tree = getNodeTree(item);
      if (!tree) return item;
      const nextTree = transform(tree);
      return nextTree === tree ? item : withUpdatedTree(item, nextTree);
    });
  }
  return items.map((item) => {
    if (item.id !== targetItem.id) return item;
    const tree = getNodeTree(item);
    if (!tree) return item;
    const nextTree = transform(tree);
    return nextTree === tree ? item : withUpdatedTree(item, nextTree);
  });
}

function reorderWithinParent(
  pageTree: TreeNode,
  parentNodeId: string,
  nodeId: string,
  newIndex: number
): TreeNode | null {
  if (pageTree.id === parentNodeId) {
    const children = pageTree.children ?? [];
    const currentIndex = children.findIndex((c) => c.id === nodeId);
    if (currentIndex === -1 || newIndex < 0 || newIndex >= children.length || currentIndex === newIndex) {
      return null;
    }
    const reordered = [...children];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(newIndex, 0, moved);
    return { ...pageTree, children: reordered } as TreeNode;
  }

  if (!pageTree.children) return null;

  for (let i = 0; i < pageTree.children.length; i++) {
    const result = reorderWithinParent(pageTree.children[i], parentNodeId, nodeId, newIndex);
    if (result) {
      const newChildren = [...pageTree.children];
      newChildren[i] = result;
      return { ...pageTree, children: newChildren } as TreeNode;
    }
  }
  return null;
}

/**
 * Check if a node is a descendant of another node in the tree.
 * Used for cycle detection during reparenting.
 */
function isDescendantOf(tree: TreeNode, potentialDescendantId: string, ancestorId: string): boolean {
  if (tree.id === ancestorId) {
    // Check if potentialDescendantId exists in this subtree
    if (tree.id === potentialDescendantId) return true;
    const children = tree.children ?? [];
    for (const child of children) {
      if (child.id === potentialDescendantId || isDescendantOf(child, potentialDescendantId, child.id)) {
        return true;
      }
    }
    return false;
  }

  if (!tree.children) return false;
  for (const child of tree.children) {
    if (isDescendantOf(child, potentialDescendantId, ancestorId)) {
      return true;
    }
  }
  return false;
}

/**
 * Check if a target node is a valid parent for reparenting operations.
 * Valid parents are frames or groups.
 */
function isValidParent(node: TreeNode): boolean {
  return node.type === "frame" || (node as DesignNode).isGroup === true;
}

/** Insert one section/node as a child of parentNodeId, or at page root when parentNodeId is omitted. */
function insertSectionInTree(
  pageTree: TreeNode,
  parentNodeId: string | undefined,
  index: number | undefined,
  section: TreeNode
): TreeNode | null {
  if (parentNodeId === undefined) {
    const children = pageTree.children ?? [];
    const insertIndex =
      typeof index === "number" ? Math.max(0, Math.min(index, children.length)) : children.length;
    const next = [...children];
    next.splice(insertIndex, 0, section);
    return { ...pageTree, children: next };
  }

  const parent = findDesignNodeById(pageTree as DesignNode, parentNodeId);
  if (!parent || !isValidParent(parent)) return null;

  const insertIn = (node: TreeNode): TreeNode => {
    if (node.id === parentNodeId) {
      const children = node.children ?? [];
      const insertIndex =
        typeof index === "number" ? Math.max(0, Math.min(index, children.length)) : children.length;
      const next = [...children];
      next.splice(insertIndex, 0, section);
      return { ...node, children: next } as TreeNode;
    }
    if (!node.children?.length) return node;
    return { ...node, children: node.children.map(insertIn) } as TreeNode;
  };

  return insertIn(pageTree);
}

/** Paste nodes as children of parentNodeId, or at page root when parentNodeId is omitted. */
function pasteDesignNodesInTree(
  pageTree: TreeNode,
  parentNodeId: string | undefined,
  insertAfterId: string | null | undefined,
  nodes: TreeNode[]
): TreeNode | null {
  if (nodes.length === 0) return pageTree;

  if (parentNodeId === undefined) {
    const children = pageTree.children ?? [];
    let insertIndex = children.length;
    if (insertAfterId) {
      const idx = children.findIndex((c) => c.id === insertAfterId);
      if (idx !== -1) insertIndex = idx + 1;
    }
    const next = [...children];
    for (let i = 0; i < nodes.length; i++) {
      next.splice(insertIndex + i, 0, nodes[i]);
    }
    return { ...pageTree, children: next };
  }

  const parent = findDesignNodeById(pageTree as DesignNode, parentNodeId);
  if (!parent || !isValidParent(parent)) return null;

  const pasteUnder = (node: TreeNode): TreeNode => {
    if (node.id === parentNodeId) {
      const children = node.children ?? [];
      let insertIndex = children.length;
      if (insertAfterId) {
        const idx = children.findIndex((c) => c.id === insertAfterId);
        if (idx !== -1) insertIndex = idx + 1;
      }
      const next = [...children];
      for (let i = 0; i < nodes.length; i++) {
        next.splice(insertIndex + i, 0, nodes[i]);
      }
      return { ...node, children: next } as TreeNode;
    }
    if (!node.children?.length) return node;
    return { ...node, children: node.children.map(pasteUnder) } as TreeNode;
  };

  return pasteUnder(pageTree);
}

/**
 * Reparent a node in a tree: remove from source and insert at target.
 * Returns null if the operation is invalid.
 */
export function reparentNodeInTree(
  tree: TreeNode,
  nodeId: string,
  sourceParentId: string | undefined,
  targetParentId: string | undefined,
  targetIndex: number
): TreeNode | null {
  // Find the node being moved
  let nodeToMove: TreeNode | null = null;

  // Helper to extract a node from a parent
  function extractNode(parent: TreeNode, id: string): TreeNode | null {
    const children = parent.children ?? [];
    const found = children.find((c) => c.id === id);
    if (found) return found;
    for (const child of children) {
      const result = extractNode(child, id);
      if (result) return result;
    }
    return null;
  }

  // If sourceParentId is undefined, node is at root level
  if (sourceParentId === undefined) {
    const rootChildren = tree.children ?? [];
    const sourceIndex = rootChildren.findIndex((c) => c.id === nodeId);
    if (sourceIndex === -1) return null;
    nodeToMove = rootChildren[sourceIndex];
  } else {
    const sourceParent = findDesignNodeById(tree as DesignNode, sourceParentId);
    if (!sourceParent) return null;
    const children = sourceParent.children ?? [];
    const sourceIndex = children.findIndex((c) => c.id === nodeId);
    if (sourceIndex === -1) return null;
    nodeToMove = children[sourceIndex];
  }

  if (!nodeToMove) return null;

  // Cycle detection: cannot reparent into own descendant
  if (targetParentId !== undefined) {
    if (isDescendantOf(tree, targetParentId, nodeId)) {
      return null;
    }
  }

  // Build the new tree with node removed from source and inserted at target
  function rebuildTree(currentNode: TreeNode): TreeNode {
    // Case 1: This is the source parent - remove the node
    if (sourceParentId !== undefined && currentNode.id === sourceParentId) {
      const children = currentNode.children ?? [];
      const filtered = children.filter((c) => c.id !== nodeId);
      if (filtered.length === children.length) return currentNode; // No change
      return { ...currentNode, children: filtered } as TreeNode;
    }

    // Case 2: This is the target parent - insert the node
    if (targetParentId !== undefined && currentNode.id === targetParentId) {
      const children = currentNode.children ?? [];
      // Check for valid parent type
      if (!isValidParent(currentNode)) {
        return currentNode;
      }
      // If same parent, account for removal
      const adjustedIndex = sourceParentId === targetParentId
        ? (sourceParentId === undefined ? (tree.children ?? []).findIndex((c) => c.id === nodeId) : 0)
        : 0;
      const effectiveIndex = sourceParentId === targetParentId
        ? (targetIndex > adjustedIndex ? targetIndex - 1 : targetIndex)
        : targetIndex;

      const clampedIndex = Math.max(0, Math.min(effectiveIndex, children.length));
      const newChildren = [...children];
      newChildren.splice(clampedIndex, 0, nodeToMove!);
      return { ...currentNode, children: newChildren } as TreeNode;
    }

    // Case 3: This is the root (when source or target is undefined)
    if (currentNode === tree || (currentNode.id === tree.id)) {
      let result = currentNode;

      // Handle root-level source removal
      if (sourceParentId === undefined) {
        const rootChildren = result.children ?? [];
        const filtered = rootChildren.filter((c) => c.id !== nodeId);
        if (filtered.length !== rootChildren.length) {
          result = { ...result, children: filtered } as TreeNode;
        }
      }

      // Handle root-level target insertion
      if (targetParentId === undefined) {
        const rootChildren = result.children ?? [];
        // If same parent, account for removal
        const adjustedIndex = sourceParentId === undefined
          ? (rootChildren.findIndex((c) => c.id === nodeId))
          : -1;
        const effectiveIndex = sourceParentId === undefined && adjustedIndex !== -1
          ? (targetIndex > adjustedIndex ? targetIndex - 1 : targetIndex)
          : targetIndex;
        const clampedIndex = Math.max(0, Math.min(effectiveIndex, rootChildren.length));
        const newChildren = [...rootChildren];
        newChildren.splice(clampedIndex, 0, nodeToMove!);
        result = { ...result, children: newChildren } as TreeNode;
        return result;
      }

      // Recurse into children if no root-level operation handled it
      if (result.children) {
        const newChildren = result.children.map((child) => rebuildTree(child));
        if (newChildren.some((c, i) => c !== result.children![i])) {
          result = { ...result, children: newChildren } as TreeNode;
        }
      }

      return result;
    }

    // Case 4: Recurse into children
    if (!currentNode.children) return currentNode;
    const newChildren = currentNode.children.map((child) => rebuildTree(child));
    if (newChildren.every((c, i) => c === currentNode.children![i])) {
      return currentNode;
    }
    return { ...currentNode, children: newChildren } as TreeNode;
  }

  return rebuildTree(tree);
}


/**
 * Determine the active breakpoint from the currently active artboard.
 * Falls back to "desktop" when no artboard is active.
 */
function getActiveBreakpoint(state: UnifiedCanvasState): Breakpoint {
  return state.activeBreakpoint ?? "desktop";
}

/**
 * Replace a node in a DesignNode tree by ID, returning the replacement in its place.
 */
function replaceNodeInTree(tree: DesignNode, targetId: string, replacement: DesignNode): DesignNode {
  if (tree.id === targetId) return replacement;
  if (!tree.children) return tree;
  const newChildren = tree.children.map((child) => replaceNodeInTree(child, targetId, replacement));
  if (newChildren.every((c, i) => c === tree.children![i])) return tree;
  return { ...tree, children: newChildren };
}

function pushStateHistory(
  state: CanvasReducerState,
  description: string,
  coalesceKey?: symbol,
): HistoryStack {
  return pushHistory(
    state.history,
    description,
    state.items,
    state.selection,
    state.components,
    coalesceKey,
    state.variables,
  );
}

function pushHistoryHelper(state: CanvasReducerState, description: string): CanvasReducerState {
  return {
    ...state,
    history: pushStateHistory(state, description),
  };
}

/** Restore selection on the page artboard after exiting master edit (Track 9 Phase B). */
function selectionAfterMasterEdit(
  state: CanvasReducerState,
  returnTo: MasterEditReturnTarget
): UnifiedCanvasState["selection"] {
  const base = state.selection;
  const artboard = state.items.find(
    (i): i is ArtboardItem => i.kind === "artboard" && i.id === returnTo.itemId
  );
  if (!artboard) {
    return { ...base, activeItemId: returnTo.itemId };
  }
  const source = artboard.pageTree as DesignNode;
  const inst = findDesignNodeById(source, returnTo.instanceRootSourceId);
  if (!inst?.componentRef) {
    return {
      ...base,
      activeItemId: returnTo.itemId,
      selectedNodeId: null,
      selectedNodeIds: [],
    };
  }
  const master = findMaster(state.components, inst.componentRef.masterId);
  if (!master) {
    return { ...base, activeItemId: returnTo.itemId };
  }
  const resolved = resolveComponentTree(source, state.components);
  const pref = returnTo.preferredNodeId;
  const inResolved = (id: string | null) => Boolean(id && findDesignNodeById(resolved, id));

  if (pref && inResolved(pref)) {
    return {
      ...base,
      activeItemId: returnTo.itemId,
      selectedNodeId: pref,
      selectedNodeIds: [pref],
    };
  }

  const rootComposite = makeCompositeId(returnTo.instanceRootSourceId, master.tree.id);
  if (inResolved(rootComposite)) {
    return {
      ...base,
      activeItemId: returnTo.itemId,
      selectedNodeId: rootComposite,
      selectedNodeIds: [rootComposite],
    };
  }

  if (findDesignNodeById(source, returnTo.instanceRootSourceId)) {
    return {
      ...base,
      activeItemId: returnTo.itemId,
      selectedNodeId: returnTo.instanceRootSourceId,
      selectedNodeIds: [returnTo.instanceRootSourceId],
    };
  }

  return {
    ...base,
    activeItemId: returnTo.itemId,
    selectedNodeId: null,
    selectedNodeIds: [],
  };
}

/** Remap selection from a detached instance id to the baked subtree root (Track 9 Phase C). */
function selectionAfterDetach(
  sel: UnifiedCanvasState["selection"],
  itemId: string,
  oldInstanceId: string,
  bakedRootId: string
): UnifiedCanvasState["selection"] {
  if (sel.activeItemId !== itemId) return sel;

  const under = (id: string | null) =>
    Boolean(id && (id === oldInstanceId || id.startsWith(`${oldInstanceId}::`)));

  if (!under(sel.selectedNodeId) && !sel.selectedNodeIds.some((id) => under(id))) {
    return sel;
  }

  return {
    ...sel,
    selectedNodeId: bakedRootId,
    selectedNodeIds: [bakedRootId],
  };
}

/**
 * Apply an updater to the DesignNode tree of any editable item (artboard, frame, text).
 * Skips items that don't match itemId or have no tree. Returns null from the updater
 * to leave the item unchanged.
 */
function updateItemTree(
  state: CanvasReducerState,
  itemId: string,
  updater: (tree: DesignNode, item: CanvasItem) => DesignNode | null,
): CanvasReducerState {
  return {
    ...state,
    items: state.items.map((item) => {
      if (item.id !== itemId) return item;
      const tree = getNodeTree(item);
      if (!tree) return item;
      const updated = updater(tree, item);
      if (!updated) return item;
      return withUpdatedTree(item, updated);
    }),
    updatedAt: now(),
  };
}

// ─── Reducer ─────────────────────────────────────────────────────────────────

// Actions that should NOT auto-accept an active AI preview
const AI_PREVIEW_SAFE_ACTIONS = new Set([
  "START_AI_PREVIEW", "ACCEPT_AI_PREVIEW", "RESTORE_AI_PREVIEW",
  "SET_VIEWPORT", "SET_INTERACTION_STATE", "LOAD_STATE", "APPLY_REMOTE_STATE", "UNDO", "REDO", "PUSH_HISTORY",
  "SET_PROMPT", "SET_SITE_TYPE", "TOGGLE_PROMPT_PANEL", "SET_SPLIT_RATIO",
  "SET_PROMPT_STATUS", "ADD_PROMPT_HISTORY", "REPLACE_SITE", "RESTORE_SITE",
  "ADD_AGENT_DIRECTION", "UPDATE_AGENT_DIRECTION", "REMOVE_AGENT_DIRECTION", "CLEAR_RESOLVED_AGENT_DIRECTIONS",
  "APPEND_DIRECTION_MESSAGE", "PICK_BRAINSTORM_OPTION",
]);

export function canvasReducer(
  state: CanvasReducerState,
  action: CanvasAction
): CanvasReducerState {
  const next = canvasReducerInner(state, action);
  if (
    next !== state &&
    action.type !== "SET_INTERACTION_STATE" &&
    (next.selection?.selectedNodeId !== state.selection?.selectedNodeId ||
      next.selection?.activeItemId !== state.selection?.activeItemId)
  ) {
    return (next.activeInteractionState ?? "default") === "default"
      ? next
      : { ...next, activeInteractionState: "default" };
  }
  return next;
}

function canvasReducerInner(
  state: CanvasReducerState,
  action: CanvasAction
): CanvasReducerState {
  // Auto-accept AI preview on user-initiated mutations or selection changes.
  // Preview-related, viewport, prompt, history, and generation actions are excluded.
  if (state.aiPreview && !AI_PREVIEW_SAFE_ACTIONS.has(action.type)) {
    state = { ...state, aiPreview: null };
  }

  // Master edit mode guard — block most actions while editing a component master.
  // Only viewport, selection, undo/redo, and master-edit-specific actions pass through.
  if (state.masterEditSession) {
    const ALLOWED_DURING_MASTER_EDIT = new Set([
      "SET_VIEWPORT", "SET_INTERACTION_STATE", "UNDO", "REDO", "PUSH_HISTORY",
      "SELECT_NODE", "DESELECT_ALL", "ESCAPE",
      "UPDATE_MASTER_NODE", "UPDATE_MASTER_NODE_STYLE",
      "COMMIT_MASTER_EDIT", "CANCEL_MASTER_EDIT",
      "ENTER_MASTER_EDIT",
    ]);
    if (!ALLOWED_DURING_MASTER_EDIT.has(action.type)) {
      return state;
    }
  }

  // Structural action guard: reject structural mutations on instance children
  const STRUCTURAL_ACTIONS = new Set([
    "DELETE_SECTION", "REORDER_NODE", "INSERT_SECTION", "PASTE_DESIGN_NODES",
    "GROUP_NODES", "UNGROUP_NODES", "DUPLICATE_SECTION",
    "REPARENT_NODE",
  ]);

  if (STRUCTURAL_ACTIONS.has(action.type)) {
    const nodeId = (action as { nodeId?: string }).nodeId;
    if (nodeId && isInstanceChild(nodeId)) {
      const itemId = (action as { itemId?: string }).itemId;
      const sourceItem = itemId ? state.items.find((i) => i.id === itemId) : undefined;
      const sourceTree = sourceItem ? getNodeTree(sourceItem) : null;
      const isAllowedInstanceRootDup =
        action.type === "DUPLICATE_SECTION" &&
        Boolean(sourceTree && isResolvedInstanceSubtreeRoot(nodeId, sourceTree, state.components));
      if (!isAllowedInstanceRootDup) {
        // CEO flag: Delete key on instance children must be a no-op.
        // The keyboard handler dispatches DELETE_SECTION with selectedNodeId.
        // If selectedNodeId is a composite ID (contains "::"), reject here.
        return state;
      }
    }
  }

  switch (action.type) {
    // ── Items ──────────────────────────────────────────────────────────────

    case "ADD_ITEM": {
      if (action.item.kind === "sketch") {
        let sanitized = sanitizeSketchItem(action.item);
        if (sanitized.targetItemId) {
          const target = state.items.find((item) => item.id === sanitized.targetItemId);
          if (target && !isValidSketchTarget(target)) {
            sanitized = { ...sanitized, targetItemId: null };
          }
        }
        return {
          ...state,
          items: enforceCanvasSketchByteBudget([...state.items, sanitized]),
          updatedAt: now(),
        };
      }
      return {
        ...state,
        items: [...state.items, action.item],
        updatedAt: now(),
      };
    }

    case "REMOVE_ITEM": {
      const removed = state.items.find((item) => item.id === action.itemId);
      if (!removed) return state;
      const clearNodes = state.selection.activeItemId === action.itemId;
      const remaining = state.items.filter((item) => item.id !== action.itemId);
      return {
        ...state,
        items: detachSketchesTargetingRemovedItems(remaining, [removed]),
        selection: {
          ...state.selection,
          selectedItemIds: state.selection.selectedItemIds.filter(
            (id) => id !== action.itemId
          ),
          activeItemId: clearNodes ? null : state.selection.activeItemId,
          selectedNodeId: clearNodes ? null : state.selection.selectedNodeId,
          selectedNodeIds: clearNodes ? [] : state.selection.selectedNodeIds,
        },
        updatedAt: now(),
      };
    }

    case "REMOVE_ITEMS": {
      const removeSet = new Set(action.itemIds);
      if (removeSet.size === 0) return state;
      const removed = state.items.filter((item) => removeSet.has(item.id));
      if (removed.length === 0) return state;
      const remaining = state.items.filter((item) => !removeSet.has(item.id));
      const clearNodes =
        state.selection.activeItemId !== null && removeSet.has(state.selection.activeItemId);
      return {
        ...state,
        items: detachSketchesTargetingRemovedItems(remaining, removed),
        selection: {
          ...state.selection,
          selectedItemIds: state.selection.selectedItemIds.filter((id) => !removeSet.has(id)),
          activeItemId: clearNodes ? null : state.selection.activeItemId,
          selectedNodeId: clearNodes ? null : state.selection.selectedNodeId,
          selectedNodeIds: clearNodes ? [] : state.selection.selectedNodeIds,
        },
        updatedAt: now(),
      };
    }

    case "DUPLICATE_ITEM": {
      const original = state.items.find((item) => item.id === action.itemId);
      if (!original) return state;

      const maxZ = Math.max(0, ...state.items.map((item) => item.zIndex));
      let nextNamePatch: { name: string } | undefined;
      if ("name" in original && typeof original.name === "string" && original.name.trim()) {
        const trimmed = original.name.trim();
        const match = /^(.*?)\s+(\d+)$/.exec(trimmed);
        const baseName = match && match[1]?.trim() ? match[1].trim() : trimmed;
        let nextNum = match ? Number.parseInt(match[2]!, 10) + 1 : 2;
        const usedNames = new Set(
          state.items
            .filter((item): item is typeof item & { name: string } => "name" in item && typeof item.name === "string")
            .map((item) => item.name.trim().toLowerCase())
        );
        while (usedNames.has(`${baseName} ${nextNum}`.toLowerCase())) {
          nextNum += 1;
        }
        nextNamePatch = { name: `${baseName} ${nextNum}` };
      }

      const clonedOriginal = structuredClone(original);
      if (clonedOriginal.kind === "frame" && isVectorFrameItem(clonedOriginal) && clonedOriginal.children[0]) {
        clonedOriginal.children[0] = {
          ...clonedOriginal.children[0],
          id: uid("vec-svg"),
        };
      }

      const duplicate: CanvasItem = {
        ...clonedOriginal,
        id: uid(original.kind),
        x: original.x + 20,
        y: original.y + 20,
        zIndex: maxZ + 1,
        ...nextNamePatch,
        // A copied artboard is a standalone page. Keeping the siteId would add a
        // repeated breakpoint to the original's group, which turns a desktop/mobile
        // pair into a screen set and stops it syncing.
        ...(original.kind === "artboard" ? { siteId: uid("site") } : {}),
      } as CanvasItem;

      const nextItems =
        duplicate.kind === "sketch"
          ? enforceCanvasSketchByteBudget([...state.items, duplicate])
          : [...state.items, duplicate];

      return {
        ...state,
        items: nextItems,
        selection: {
          ...state.selection,
          selectedItemIds: nextItems.some((i) => i.id === duplicate.id) ? [duplicate.id] : [],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        updatedAt: now(),
      };
    }

    case "UPDATE_ITEM": {
      let touchedSketch = false;
      const activeBp = getActiveBreakpoint(state);
      const mapped = state.items.map((item) => {
        if (item.id !== action.itemId) return item;
        const merged = { ...item, ...action.changes, id: item.id, kind: item.kind } as CanvasItem;
        if (merged.kind === "sketch") {
          touchedSketch = true;
          let sanitized = sanitizeSketchItem(merged);
          if (sanitized.targetItemId) {
            const target = state.items.find((t) => t.id === sanitized.targetItemId);
            if (target && !isValidSketchTarget(target)) {
              sanitized = { ...sanitized, targetItemId: null };
            }
          }
          return sanitized;
        }
        if (merged.kind === "artboard") {
          const widthChanged = typeof merged.width === "number" && merged.width !== item.width;
          const heightChanged = typeof merged.height === "number" && merged.height !== item.height;
          if (widthChanged || heightChanged) {
            const tree = getNodeTree(merged);
            if (tree) {
              const bp: Breakpoint = artboardBreakpoint(
                merged as { breakpoint?: string },
                activeBp,
              );
              const constrainedTree = applyConstraintsToDirectChildren(
                tree,
                { width: item.width, height: item.height },
                { width: merged.width, height: merged.height },
                bp,
              );
              if (constrainedTree !== tree) {
                return withUpdatedTree(merged, constrainedTree);
              }
            }
          }
        } else if (merged.kind === "frame") {
          const hasWidthInput = "width" in action.changes && typeof merged.width === "number";
          const hasHeightInput = "height" in action.changes && typeof merged.height === "number";
          if (hasWidthInput || hasHeightInput) {
            const prevTree = getNodeTree(item);
            const tree = getNodeTree(merged);
            if (prevTree && tree) {
              const oldEff = resolveEffectiveStyle(prevTree, activeBp);
              const oldW = typeof oldEff.width === "number" ? oldEff.width : item.width;
              const oldH = typeof oldEff.height === "number" ? oldEff.height : item.height;
              const nextW = hasWidthInput ? merged.width : oldW;
              const nextH = hasHeightInput ? merged.height : oldH;
              const widthChanged = nextW !== oldW;
              const heightChanged = nextH !== oldH;
              if (widthChanged || heightChanged) {
                const constrainedTree = applyConstraintsToDirectChildren(
                  tree,
                  { width: oldW, height: oldH },
                  { width: nextW, height: nextH },
                  activeBp,
                );
                const syncedTree: DesignNode =
                  activeBp === "desktop"
                    ? {
                        ...constrainedTree,
                        style: {
                          ...constrainedTree.style,
                          ...(widthChanged ? { width: nextW } : {}),
                          ...(heightChanged ? { height: nextH } : {}),
                        },
                      }
                    : {
                        ...constrainedTree,
                        responsiveOverrides: {
                          ...constrainedTree.responsiveOverrides,
                          [activeBp]: {
                            ...(constrainedTree.responsiveOverrides?.[activeBp] ?? {}),
                            ...(widthChanged ? { width: nextW } : {}),
                            ...(heightChanged ? { height: nextH } : {}),
                          },
                        },
                      };
                return {
                  ...withUpdatedTree(merged, syncedTree),
                  width: merged.width,
                  height: merged.height,
                } as CanvasItem;
              }
            }
          }
        }
        return merged;
      });
      return {
        ...state,
        items: touchedSketch ? enforceCanvasSketchByteBudget(mapped) : mapped,
        updatedAt: now(),
      };
    }

    case "MOVE_ITEM": {
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.itemId
            ? { ...item, x: action.x, y: action.y }
            : item
        ),
        updatedAt: now(),
      };
    }

    case "MOVE_ITEMS": {
      if (action.itemIds.length === 0 || (action.dx === 0 && action.dy === 0)) return state;
      const requested = new Set(action.itemIds);
      const movedIds = new Set(
        state.items
          .filter((item) => requested.has(item.id) && !item.locked)
          .map((item) => item.id),
      );
      if (movedIds.size === 0) return state;
      return {
        ...state,
        items: state.items.map((item) => {
          if (!movedIds.has(item.id)) return item;
          // Do not double-move an attached sketch when its target item is also moving in this batch.
          if (item.kind === "sketch" && item.targetItemId && movedIds.has(item.targetItemId)) {
            return item;
          }
          return { ...item, x: item.x + action.dx, y: item.y + action.dy };
        }),
        updatedAt: now(),
      };
    }

    case "SET_ITEM_POSITIONS": {
      if (action.positions.length === 0) return state;
      const posById = new Map<string, { x: number; y: number }>();
      for (const pos of action.positions) {
        posById.set(pos.itemId, { x: pos.x, y: pos.y });
      }
      let changed = false;
      const nextItems = state.items.map((item) => {
        const pos = posById.get(item.id);
        if (!pos) return item;
        if (item.x === pos.x && item.y === pos.y) return item;
        changed = true;
        return { ...item, x: pos.x, y: pos.y };
      });
      if (!changed) return state;
      return {
        ...state,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "COMMIT_ITEM_DRAG": {
      if (action.startPositions.length === 0 && action.finalPositions.length === 0) {
        return state;
      }
      const startById = new Map<string, { x: number; y: number }>();
      for (const pos of action.startPositions) {
        startById.set(pos.itemId, { x: pos.x, y: pos.y });
      }
      const finalById = new Map<string, { x: number; y: number }>();
      for (const pos of action.finalPositions) {
        finalById.set(pos.itemId, { x: pos.x, y: pos.y });
      }

      let hasNetChange = false;
      let needsPositionUpdate = false;
      for (const item of state.items) {
        const start = startById.get(item.id);
        const finalPos = finalById.get(item.id);
        if (finalPos && (item.x !== finalPos.x || item.y !== finalPos.y)) {
          needsPositionUpdate = true;
        }
        if (start) {
          const targetX = finalPos ? finalPos.x : item.x;
          const targetY = finalPos ? finalPos.y : item.y;
          if (targetX !== start.x || targetY !== start.y) {
            hasNetChange = true;
          }
        }
      }

      if (!hasNetChange) {
        // Drag ended back at the starting position: snap coordinates without mutating history
        // so any pending Redo entries remain intact.
        if (!needsPositionUpdate) return state;
        return {
          ...state,
          items: state.items.map((item) => {
            const finalPos = finalById.get(item.id);
            if (!finalPos || (item.x === finalPos.x && item.y === finalPos.y)) return item;
            return { ...item, x: finalPos.x, y: finalPos.y };
          }),
          updatedAt: now(),
        };
      }

      // Build the pre-drag snapshot from CURRENT state.items (preserving unrelated concurrent
      // updates such as arriving reference tags) with ONLY the dragged items at their start coords.
      const itemsBefore = state.items.map((item) => {
        const start = startById.get(item.id);
        if (!start || (item.x === start.x && item.y === start.y)) return item;
        return { ...item, x: start.x, y: start.y };
      });
      const itemsAfter = needsPositionUpdate
        ? state.items.map((item) => {
            const finalPos = finalById.get(item.id);
            if (!finalPos || (item.x === finalPos.x && item.y === finalPos.y)) return item;
            return { ...item, x: finalPos.x, y: finalPos.y };
          })
        : state.items;

      const historyAfterDrag = pushHistory(
        state.history,
        action.description ?? "Moved item",
        itemsBefore,
        state.selection,
        state.components,
        undefined,
        state.variables,
      );

      return {
        ...state,
        items: itemsAfter,
        history: historyAfterDrag,
        updatedAt: now(),
      };
    }

    case "REORDER_ITEM": {
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.itemId
            ? { ...item, zIndex: action.newZIndex }
            : item
        ),
        updatedAt: now(),
      };
    }

    // ── Canvas-Level Creation Tools ───────────────────────────────────────

    case "ADD_FRAME": {
      const { x, y, width, height } = action;
      const id = uid("frame");
      const maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
      let maxFrameNum = 0;
      for (const existing of state.items) {
        if (existing.kind !== "frame") continue;
        const match = /^Frame\s+(\d+)$/i.exec(existing.name.trim());
        if (match) {
          maxFrameNum = Math.max(maxFrameNum, Number.parseInt(match[1]!, 10));
        }
      }
      const newFrame: FrameItem = {
        id,
        kind: "frame",
        x,
        y,
        width,
        height,
        zIndex: maxZ + 1,
        locked: false,
        name: `Frame ${maxFrameNum + 1}`,
        style: {
          width,
          height,
          display: "flex",
          flexDirection: "column",
          background: "#FFFFFF",
          padding: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        children: [],
      };
      return {
        ...state,
        items: [...state.items, newFrame],
        selection: {
          ...state.selection,
          selectedItemIds: [id],
          activeItemId: id,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        updatedAt: now(),
      };
    }

    case "ADD_TEXT": {
      const { x, y, width, height, mode, foreground } = action;
      const id = uid("text");
      const maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
      const isClick = mode === "click";
      const newText: TextItem = {
        id,
        kind: "text",
        x,
        y,
        width: isClick ? 24 : Math.max(24, width),
        height: isClick ? 28 : height,
        zIndex: maxZ + 1,
        locked: false,
        name: "Text",
        style: {
          width: isClick ? "hug" : width,
          height: isClick ? "hug" : height,
          fontSize: 16,
          lineHeight: 1.4,
          foreground: foreground ?? "#161618",
        },
        content: { text: "" },
      };
      return {
        ...state,
        items: [...state.items, newText],
        selection: {
          ...state.selection,
          selectedItemIds: [id],
          activeItemId: id,
          selectedNodeId: id,
          selectedNodeIds: [id],
        },
        updatedAt: now(),
      };
    }

    case "ADD_CODE": {
      const newCode: CodeItem = createCodeItem({
        x: action.x,
        y: action.y,
        width: action.width,
        height: action.height,
        name: action.name,
        language: action.language,
        content: action.content,
        viewMode: action.viewMode,
        previewUrl: action.previewUrl,
        existingItems: state.items,
      });
      return {
        ...state,
        items: [...state.items, newCode],
        selection: {
          ...state.selection,
          selectedItemIds: [newCode.id],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        updatedAt: now(),
      };
    }

    case "ADD_ARTBOARD": {
      const { x, y, breakpoint, name, siteId } = action;
      const id = uid("artboard");
      const artboardSiteId = siteId || uid("site");
      const widths: Record<string, number> = {
        desktop: BREAKPOINT_WIDTHS.desktop,
        tablet: 768,
        mobile: BREAKPOINT_WIDTHS.mobile,
      };
      const maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);

      const newArtboard: ArtboardItem = {
        id,
        kind: "artboard",
        x,
        y,
        width: widths[breakpoint] || 1440,
        height: 900,
        zIndex: maxZ + 1,
        locked: false,
        siteId: artboardSiteId,
        breakpoint,
        name: name || `${breakpoint.charAt(0).toUpperCase() + breakpoint.slice(1)} Artboard`,
        pageTree: {
          id: `root-${uid("frame")}`,
          type: "frame" as const,
          name: "Root",
          style: {
            width: widths[breakpoint] || 1440,
            height: 900,
            display: "flex" as const,
            flexDirection: "column" as const,
            background: "#FFFFFF",
          },
          children: [],
        },
      };

      return {
        ...state,
        items: [...state.items, newArtboard],
        selection: {
          ...state.selection,
          selectedItemIds: [id],
          activeItemId: id,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        updatedAt: now(),
      };
    }

    case "CONVERT_TO_ARTBOARD": {
      const { itemId, breakpoint } = action;
      const item = state.items.find((i) => i.id === itemId);
      if (!item || item.kind !== "frame") return state;

      const frameItem = item as FrameItem;
      const artboardSiteId = uid("site");
      const tree = canvasItemToDesignNode(frameItem);

      const newArtboard: ArtboardItem = {
        id: uid("artboard"),
        kind: "artboard",
        x: frameItem.x,
        y: frameItem.y,
        width: frameItem.width,
        height: frameItem.height,
        zIndex: frameItem.zIndex,
        locked: frameItem.locked,
        siteId: artboardSiteId,
        breakpoint,
        name: frameItem.name || "Artboard",
        pageTree: tree,
      };

      return {
        ...state,
        items: detachSketchesTargetingRemovedItems(
          state.items.filter((i) => i.id !== itemId),
          [frameItem],
        ).concat(newArtboard),
        selection: {
          ...state.selection,
          selectedItemIds: [newArtboard.id],
          activeItemId: newArtboard.id,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        updatedAt: now(),
      };
    }

    case "REPARENT_TO_ARTBOARD": {
      const { itemId, artboardId, parentNodeId, index, skipHistory, historyOrigin, dropPos } = action;
      if (itemId === artboardId) return state;

      const sourceItem = state.items.find((i) => i.id === itemId);
      if (!sourceItem || (sourceItem.kind !== "frame" && sourceItem.kind !== "text")) return state;

      const target = state.items.find((i) => i.id === artboardId);
      if (!target || (target.kind !== "artboard" && target.kind !== "frame") || isVectorFrameItem(target)) return state;

      // Insert node into target tree (validate tree before recording history)
      const tree = getNodeTree(target);
      if (!tree) return state;

      const itemsBeforeReparent = historyOrigin
        ? state.items.map((item) =>
            item.id === itemId ? { ...item, x: historyOrigin.x, y: historyOrigin.y } : item,
          )
        : state.items;

      const historyAfterReparent = skipHistory
        ? state.history
        : pushHistory(
            state.history,
            `Moved ${sourceItem.name} into ${target.name}`,
            itemsBeforeReparent,
            state.selection,
            state.components,
            undefined,
            state.variables,
          );

      const effectiveX = dropPos ? dropPos.x : sourceItem.x;
      const effectiveY = dropPos ? dropPos.y : sourceItem.y;
      const node: DesignNode = sourceItem.kind === "frame" && isVectorFrameItem(sourceItem)
        ? unwrapVectorFrameToSvgNode(sourceItem)
        : canvasItemToDesignNode(sourceItem as FrameItem | TextItem);

      if (target.kind === "artboard") {
        // Recalculate position: canvas-world → artboard-local
        node.style = {
          ...node.style,
          position: "absolute",
          x: Math.round(effectiveX - target.x),
          y: Math.round(effectiveY - target.y),
        };
      } else {
        // Frame target: preserve stack placement unless absolute layout is used
        const isStackLayout = target.style.display === "flex" || target.style.display === "grid";
        if (!isStackLayout || node.style.position === "absolute") {
          node.style = {
            ...node.style,
            position: "absolute",
            x: Math.round(effectiveX - target.x),
            y: Math.round(effectiveY - target.y),
          };
        } else {
          const nextStyle = { ...node.style };
          delete nextStyle.x;
          delete nextStyle.y;
          node.style = nextStyle;
        }
      }

      const resolvedParentId = parentNodeId || tree.id;
      const insertIntoTree = (root: DesignNode, targetId: string, child: DesignNode, idx: number): DesignNode => {
        if (root.id === targetId) {
          const children = [...(root.children || [])];
          if (idx < 0 || idx >= children.length) {
            children.push(child);
          } else {
            children.splice(idx, 0, child);
          }
          return { ...root, children };
        }
        if (!root.children) return root;
        return {
          ...root,
          children: root.children.map((c) => insertIntoTree(c, targetId, child, idx)),
        };
      };

      const updatedTree = insertIntoTree(tree, resolvedParentId, node, index);

      return {
        ...state,
        items: detachSketchesTargetingRemovedItems(
          state.items
            .filter((i) => i.id !== itemId)
            .map((i) => (i.id === artboardId ? withUpdatedTree(i, updatedTree) : i)),
          [sourceItem],
        ),
        selection: {
          ...state.selection,
          selectedItemIds: [target.id],
          activeItemId: target.id,
          selectedNodeId: node.id,
          selectedNodeIds: [node.id],
        },
        history: historyAfterReparent,
        updatedAt: now(),
      };
    }

    case "REPARENT_TO_CANVAS": {
      const { artboardId, nodeId } = action;
      const artboard = state.items.find((i) => i.id === artboardId);
      if (!artboard || artboard.kind !== "artboard") return state;

      const tree = getNodeTree(artboard);
      if (!tree) return state;

      // Find the node to extract
      const node = findDesignNodeById(tree, nodeId);
      if (!node) return state;

      // Calculate canvas-world position
      const localX = typeof node.style.x === "number" ? node.style.x : 0;
      const localY = typeof node.style.y === "number" ? node.style.y : 0;
      const canvasX = artboard.x + localX;
      const canvasY = artboard.y + localY;

      // Remove node from artboard tree
      const removeFromTree = (root: DesignNode, targetId: string): DesignNode => {
        if (!root.children) return root;
        return {
          ...root,
          children: root.children
            .filter((c) => c.id !== targetId)
            .map((c) => removeFromTree(c, targetId)),
        };
      };

      const updatedTree = removeFromTree(tree, nodeId);
      const maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
      const canvasItem = designNodeToCanvasItem(node, canvasX, canvasY, maxZ + 1);

      return {
        ...state,
        items: [
          ...state.items.map((i) => (i.id === artboardId ? withUpdatedTree(i, updatedTree) : i)),
          canvasItem,
        ],
        selection: {
          ...state.selection,
          selectedItemIds: [canvasItem.id],
          activeItemId: canvasItem.id,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        updatedAt: now(),
      };
    }

    // ── Artboard Node Editing ─────────────────────────────────────────────

    case "UPDATE_NODE": {
      const updated = updateItemTree(state, action.itemId, (tree) =>
        updateNodeInTree(tree, action.nodeId, (node) => ({
          ...node,
          ...action.changes,
          id: node.id,
          type: node.type,
        }) as typeof node)
      );
      const sitePatch = action.siteContentPatch;
      if (!sitePatch) return updated;
      const source = state.items.find((item) => item.id === action.itemId);
      if (source?.kind !== "artboard" || !source.siteId) return updated;
      return {
        ...updated,
        items: updated.items.map((item) => {
          if (item.kind !== "artboard" || item.id === source.id || !isResponsiveSyncTarget(state.items, source, item)) {
            return item;
          }
          const tree = getNodeTree(item);
          if (!tree) return item;
          const nextTree = updateNodeInTree(tree, action.nodeId, (node) => {
            const nextContent: Record<string, unknown> = { ...node.content, ...sitePatch };
            if ("richText" in sitePatch && (!sitePatch.richText || sitePatch.richText.length === 0)) {
              delete nextContent.richText;
            }
            return {
              ...node,
              content: nextContent as typeof node.content,
            };
          });
          return nextTree === tree ? item : withUpdatedTree(item, nextTree);
        }),
      };
    }

    case "UPDATE_NODE_STYLE": {
      const breakpoint = artboardBreakpoint(state.items.find((i) => i.id === action.itemId && i.kind === "artboard") as { breakpoint?: string } | undefined, getActiveBreakpoint(state));
      const targetItem = state.items.find((i) => i.id === action.itemId);
      let effectiveStyle = action.style;
      if (targetItem && isVectorFrameItem(targetItem) && action.nodeId !== targetItem.id) {
        const restStyle = stripVectorBreakoutStyle(action.style);
        if (Object.keys(restStyle).length === 0) return state;
        effectiveStyle = restStyle;
      }
      const treeUpdater = <T extends TreeNode>(tree: T): T =>
        updateNodeInTree(tree, action.nodeId, (node) => applyNodeStylePatch(node, effectiveStyle, breakpoint));

      // Artboards: update only the active artboard (one artboard per site)
      if (targetItem?.kind === "artboard") {
        const nextItems = state.items.map((item) => {
          if (item.id !== action.itemId || item.kind !== "artboard") return item;
          const nextPageTree = treeUpdater(item.pageTree);
          if (nextPageTree === item.pageTree) return item;
          return { ...item, pageTree: nextPageTree };
        });
        return {
          ...state,
          items: nextItems,
          updatedAt: now(),
        };
      }

      // Frame / text items: single-item update via updateItemTree
      return updateItemTree(state, action.itemId, treeUpdater);
    }

    case "UPDATE_NODE_STYLE_BATCH": {
      const targetItem = state.items.find((i) => i.id === action.itemId);
      const breakpoint = artboardBreakpoint(targetItem?.kind === "artboard" ? targetItem : undefined, getActiveBreakpoint(state));
      const { nodeIds } = action;
      const vectorFrame = Boolean(targetItem && isVectorFrameItem(targetItem));

      const patchesById = new Map<string, Partial<DesignNodeStyle>>();
      for (const nodeId of nodeIds) {
        let effectiveStyle = action.nodeStyles?.[nodeId] ?? action.style;
        if (vectorFrame && targetItem && nodeId !== targetItem.id) {
          const restStyle = stripVectorBreakoutStyle(effectiveStyle);
          if (Object.keys(restStyle).length === 0) continue;
          effectiveStyle = restStyle;
        }
        patchesById.set(nodeId, effectiveStyle);
      }
      if (patchesById.size === 0) return state;

      const treeUpdater = <T extends TreeNode>(pageTree: T): T => {
        const updaters = new Map<string, (n: T) => T>();
        for (const [nodeId, patch] of patchesById) {
          updaters.set(nodeId, (node) => applyNodeStylePatch(node, patch, breakpoint));
        }
        return updateNodesInTree(pageTree, updaters);
      };

      const historyAfterBatch = action.historyPushed ? state.history : pushStateHistory(state, `Styled ${nodeIds.length} element${nodeIds.length === 1 ? "" : "s"}`);

      // Artboards: update only the active artboard (one artboard per site)
      if (targetItem?.kind === "artboard") {
        let anyChanged = false;
        const nextItems = state.items.map((item) => {
          if (item.id !== action.itemId || item.kind !== "artboard") return item;
          const nextPageTree = treeUpdater(item.pageTree);
          if (nextPageTree === item.pageTree) return item;
          anyChanged = true;
          return { ...item, pageTree: nextPageTree };
        });
        if (!anyChanged) return state;
        return {
          ...state,
          items: nextItems,
          history: historyAfterBatch,
          updatedAt: now(),
        };
      }

      // Frame / text items: single-item update
      const stateAfterUpdate = updateItemTree(state, action.itemId, treeUpdater);
      if (stateAfterUpdate === state) return state;
      return { ...stateAfterUpdate, history: historyAfterBatch };
    }

    case "UPDATE_TEXT_CONTENT_SITE": {
      const nextItems = state.items.map((item) => {
        if (item.id !== action.itemId || item.kind !== "artboard") return item;
        const nextPageTree = updateNodeInTree(item.pageTree, action.nodeId, (node) => {
          if (!isTextNodeType(node.type)) return node;
          const nextContent: Record<string, unknown> = {
            ...node.content,
            text: action.text,
          };
          const existingRich = (node.content as DesignNodeContent | undefined)?.richText;
          if (existingRich && spansToPlainText(existingRich) !== action.text) {
            delete nextContent.richText;
          }
          return {
            ...node,
            content: nextContent as typeof node.content,
          };
        });
        if (nextPageTree === item.pageTree) return item;
        return { ...item, pageTree: nextPageTree };
      });

      const changed = nextItems !== state.items && nextItems.some((item, i) => item !== state.items[i]);
      if (!changed) return state;

      return {
        ...state,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "UPDATE_TEXT_STYLE_SITE": {
      const breakpoint = getActiveBreakpoint(state);
      const nextItems = state.items.map((item) => {
        if (item.id !== action.itemId || item.kind !== "artboard") return item;
        const nextPageTree = updateNodeInTree(item.pageTree, action.nodeId, (node) => {
          if (!isTextNodeType(node.type)) return node;
          if (breakpoint === "desktop") {
            return {
              ...node,
              style: { ...node.style, ...action.style },
            };
          }
          return {
            ...node,
            responsiveOverrides: {
              ...node.responsiveOverrides,
              [breakpoint]: {
                ...node.responsiveOverrides?.[breakpoint],
                ...action.style,
              },
            },
          };
        });
        if (nextPageTree === item.pageTree) return item;
        return { ...item, pageTree: nextPageTree };
      });

      const changed = nextItems.some((item, i) => item !== state.items[i]);
      if (!changed) return state;

      return {
        ...state,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "REORDER_NODE": {
      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === action.itemId
      );

      if (!artboard) return state;

      const reorderedPageTree = action.parentNodeId
        ? reorderWithinParent(artboard.pageTree, action.parentNodeId, action.nodeId, action.newIndex)
        : reorderTopLevelSections(artboard.pageTree, action.nodeId, action.newIndex);

      if (!reorderedPageTree) return state;

      const historyAfterPush = action.skipHistory
        ? state.history
        : pushStateHistory(state, "Reordered element");

      return {
        ...state,
        items: state.items.map((item) => {
          if (item.kind !== "artboard" || !isResponsiveSyncTarget(state.items, artboard, item)) {
            return item;
          }

          if (item.id === artboard.id) {
            return {
              ...item,
              pageTree: reorderedPageTree,
            };
          }

          const synced = action.parentNodeId
            ? reorderWithinParent(item.pageTree, action.parentNodeId, action.nodeId, action.newIndex)
            : reorderTopLevelSections(item.pageTree, action.nodeId, action.newIndex);

          return synced ? { ...item, pageTree: synced } : item;
        }),
        history: historyAfterPush,
        updatedAt: now(),
      };
    }

    case "REPARENT_NODE": {
      const { itemId, nodeId, sourceParentId, targetParentId, targetIndex } = action;

      // Reject structural mutations on instance children
      if (isInstanceChild(nodeId)) {
        return state;
      }

      const historyAfterReparent = pushStateHistory(state, "Moved element to new container");

      const targetItem = state.items.find((i) => i.id === itemId);

      // Frame / text items: single-item reparent
      if (targetItem && targetItem.kind !== "artboard") {
        const tree = getNodeTree(targetItem);
        if (!tree) return state;

        if (targetParentId !== undefined) {
          const targetParent = findDesignNodeById(tree, targetParentId);
          if (!targetParent || !isValidParent(targetParent)) return state;
        }

        const reparentedTree = reparentNodeInTree(tree, nodeId, sourceParentId, targetParentId, targetIndex);
        if (!reparentedTree) return state;

        return {
          ...state,
          items: state.items.map((item) =>
            item.id === itemId ? withUpdatedTree(item, reparentedTree as DesignNode) : item
          ),
          selection: {
            ...state.selection,
            selectedNodeId: nodeId,
            selectedNodeIds: [nodeId],
          },
          history: historyAfterReparent,
          updatedAt: now(),
        };
      }

      // Artboards: validate and sync across site
      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );

      if (!artboard) return state;

      // Validate target parent type if specified
      if (targetParentId !== undefined) {
        const targetParent = findDesignNodeById(artboard.pageTree as DesignNode, targetParentId);
        if (!targetParent) return state;
        // Target must be a valid parent: frame or group
        if (!isValidParent(targetParent)) {
          return state;
        }
      }

      // Apply reparenting
      const reparentedTree = reparentNodeInTree(
        artboard.pageTree,
        nodeId,
        sourceParentId,
        targetParentId,
        targetIndex
      );

      if (!reparentedTree) return state;

      // Sync across all artboards in the same site
      return {
        ...state,
        items: state.items.map((item) => {
          if (item.kind !== "artboard" || !isResponsiveSyncTarget(state.items, artboard, item)) {
            return item;
          }

          if (item.id === artboard.id) {
            return {
              ...item,
              pageTree: reparentedTree,
            };
          }

          // Apply same reparenting to other artboards in same site
          const synced = reparentNodeInTree(
            item.pageTree,
            nodeId,
            sourceParentId,
            targetParentId,
            targetIndex
          );

          return synced ? { ...item, pageTree: synced } : item;
        }),
        selection: {
          ...state.selection,
          selectedNodeId: nodeId,
          selectedNodeIds: [nodeId],
        },
        history: historyAfterReparent,
        updatedAt: now(),
      };
    }

    case "INSERT_SECTION": {
      const parentKey =
        action.parentNodeId === null || action.parentNodeId === undefined
          ? undefined
          : action.parentNodeId;

      const tryInsert = (pageTree: TreeNode): TreeNode | null =>
        insertSectionInTree(pageTree, parentKey, action.index, action.section);

      const historyAfterInsert = pushStateHistory(state, `Added ${action.section.name} section`);

      const selectionAfterInsert = {
        ...state.selection,
        selectedNodeId: action.section.id,
        selectedNodeIds: [action.section.id],
      };

      const targetItem = state.items.find((i) => i.id === action.itemId);
      if (isVectorFrameItem(targetItem)) return state;

      // Frame / text items: single-item insert
      if (targetItem && targetItem.kind !== "artboard") {
        const tree = getNodeTree(targetItem);
        if (!tree) return state;
        const nextTree = tryInsert(tree);
        if (!nextTree) return state;
        return {
          ...state,
          items: state.items.map((item) =>
            item.id === action.itemId ? withUpdatedTree(item, nextTree as DesignNode) : item
          ),
          selection: selectionAfterInsert,
          history: historyAfterInsert,
          updatedAt: now(),
        };
      }

      // Artboards: validate on source then sync across site
      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === action.itemId
      );
      if (!artboard) return state;

      const sourceInsertedTree = tryInsert(artboard.pageTree);
      if (!sourceInsertedTree) return state;

      return {
        ...state,
        items: syncSiteArtboardTrees(state.items, artboard, (pageTree, item) =>
          item.id === artboard.id ? sourceInsertedTree : tryInsert(pageTree)
        ),
        selection: selectionAfterInsert,
        history: historyAfterInsert,
        updatedAt: now(),
      };
    }

    case "PASTE_DESIGN_NODES": {
      if (action.nodes.length === 0) return state;

      const parentKey =
        action.parentNodeId === null || action.parentNodeId === undefined
          ? undefined
          : action.parentNodeId;

      const tryPaste = (pageTree: TreeNode): TreeNode | null =>
        pasteDesignNodesInTree(
          pageTree,
          parentKey,
          action.insertAfterId,
          action.nodes as TreeNode[]
        );

      const historyAfterPaste = pushStateHistory(state, action.nodes.length === 1 ? "Pasted layer" : `Pasted ${action.nodes.length} layers`);

      const pastedIds = action.nodes.map((n) => n.id);
      const selectionAfterPaste = {
        ...state.selection,
        selectedNodeId: pastedIds[0],
        selectedNodeIds: pastedIds,
      };

      const targetItem = state.items.find((i) => i.id === action.itemId);
      if (targetItem && isVectorFrameItem(targetItem)) return state;

      // Frame / text items: single-item paste
      if (targetItem && targetItem.kind !== "artboard") {
        const tree = getNodeTree(targetItem);
        if (!tree) return state;
        const nextTree = tryPaste(tree);
        if (!nextTree) return state;
        return {
          ...state,
          items: state.items.map((item) =>
            item.id === action.itemId ? withUpdatedTree(item, nextTree as DesignNode) : item
          ),
          selection: selectionAfterPaste,
          history: historyAfterPaste,
          updatedAt: now(),
        };
      }

      // Artboards: validate on source then sync across same-siteId artboards (U-05)
      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === action.itemId
      );
      if (!artboard) return state;
      const sourcePastedTree = tryPaste(artboard.pageTree);
      if (!sourcePastedTree) return state;

      return {
        ...state,
        items: syncSiteArtboardTrees(state.items, artboard, (pageTree, item) => {
          if (item.id === artboard.id) return sourcePastedTree;
          // Skip a counterpart whose paste anchor is missing instead of appending at the end.
          if (action.insertAfterId) {
            const anchorParent =
              parentKey === undefined ? pageTree : findDesignNodeById(pageTree as DesignNode, parentKey);
            if (!anchorParent?.children?.some((c) => c.id === action.insertAfterId)) return null;
          }
          const siblingNodes = JSON.parse(JSON.stringify(action.nodes)) as TreeNode[];
          return pasteDesignNodesInTree(
            pageTree,
            parentKey,
            action.insertAfterId,
            siblingNodes
          );
        }),
        selection: selectionAfterPaste,
        history: historyAfterPaste,
        updatedAt: now(),
      };
    }

    case "DUPLICATE_SECTION": {
      // Resolve the source tree (works for artboards, frames, and text items)
      const dupSourceItem = state.items.find((i) => i.id === action.itemId);
      if (!dupSourceItem || isVectorFrameItem(dupSourceItem)) return state;
      const dupSourceTree = getNodeTree(dupSourceItem);
      if (!dupSourceTree) return state;

      const toDupSourceId = (id: string): string =>
        isResolvedInstanceSubtreeRoot(id, dupSourceTree as DesignNode, state.components)
          ? getInstanceRootSourceId(id)
          : id;

      const targetSourceId = toDupSourceId(action.nodeId);
      const mappedSelectedIds = state.selection.selectedNodeIds.map(toDupSourceId);
      const useMultiSelect =
        state.selection.selectedNodeIds.length > 1 &&
        (state.selection.selectedNodeIds.includes(action.nodeId) ||
          (!isInstanceChild(targetSourceId) && mappedSelectedIds.includes(targetSourceId)));

      // When multi-select is active and includes action.nodeId, duplicate all normalized selected nodes
      const idsToDuplicate = useMultiSelect
        ? normalizeSelection(Array.from(new Set(mappedSelectedIds)), dupSourceTree as DesignNode)
        : [targetSourceId];

      const cloneBySourceId = new Map<
        string,
        { sourceId: string; clone: TreeNode; idMap: Map<string, string> }
      >();

      for (const id of idsToDuplicate) {
        if (!id || id === dupSourceTree.id || isInstanceChild(id)) continue;
        const found = findDesignNodeById(dupSourceTree as DesignNode, id);
        if (!found) continue;
        const idMap = new Map<string, string>();
        if (found.componentRef) {
          // Duplicate an instance root → fresh instance with empty overrides
          const srcRef = found.componentRef;
          const newRef: ComponentInstanceRef = {
            masterId: srcRef.masterId,
            masterVersion: srcRef.masterVersion,
            overrides: {},
          };
          if (srcRef.presetId) newRef.presetId = srcRef.presetId;
          const newId = uid(found.type);
          idMap.set(found.id, newId);
          const newInstance: TreeNode = {
            ...(JSON.parse(JSON.stringify(found)) as TreeNode),
            id: newId,
            componentRef: newRef,
            children: undefined, // resolved tree will be rebuilt by resolveTree
          };
          cloneBySourceId.set(id, { sourceId: id, clone: newInstance, idMap });
        } else {
          cloneBySourceId.set(id, {
            sourceId: id,
            clone: deepCloneWithIdMap(found as unknown as TreeNode, idMap),
            idMap,
          });
        }
      }

      if (cloneBySourceId.size === 0) return state;

      const insertClones = (node: TreeNode, preserveSiblingOverrides = false): TreeNode => {
        const ch = node.children;
        if (!ch || ch.length === 0) return node;
        let mutated = false;
        const next: TreeNode[] = [];
        for (const child of ch) {
          const updatedChild = insertClones(child, preserveSiblingOverrides);
          if (updatedChild !== child) mutated = true;
          next.push(updatedChild);
          const cloneEntry = cloneBySourceId.get(child.id);
          if (cloneEntry) {
            mutated = true;
            if (!preserveSiblingOverrides) {
              next.push(cloneEntry.clone);
            } else {
              const siblingNode = child as DesignNode;
              if (siblingNode.componentRef) {
                const srcRef = siblingNode.componentRef;
                const newRef: ComponentInstanceRef = {
                  masterId: srcRef.masterId,
                  masterVersion: srcRef.masterVersion,
                  overrides: {},
                };
                if (srcRef.presetId) newRef.presetId = srcRef.presetId;
                next.push({
                  ...(JSON.parse(JSON.stringify(siblingNode)) as TreeNode),
                  id: cloneEntry.clone.id,
                  componentRef: newRef,
                  children: undefined,
                });
              } else {
                next.push(deepCloneApplyingIdMap(child, cloneEntry.idMap));
              }
            }
          }
        }
        return mutated ? ({ ...node, children: next } as TreeNode) : node;
      };

      const historyAfterDup = pushStateHistory(state, "Duplicated section");

      const cloneIds = Array.from(cloneBySourceId.values()).map((c) => {
        const cloneDesign = c.clone as DesignNode;
        if (cloneDesign.componentRef) {
          const master = findMaster(state.components, cloneDesign.componentRef.masterId);
          if (master) return makeCompositeId(cloneDesign.id, master.tree.id);
        }
        return c.clone.id;
      });

      // Frame / text items: single-item duplicate
      if (dupSourceItem.kind !== "artboard") {
        return {
          ...state,
          items: state.items.map((item) =>
            item.id === action.itemId
              ? withUpdatedTree(item, insertClones(dupSourceTree) as DesignNode)
              : item
          ),
          selection: {
            ...state.selection,
            selectedNodeId: cloneIds[0],
            selectedNodeIds: cloneIds,
          },
          history: historyAfterDup,
          updatedAt: now(),
        };
      }

      // Artboards: sync across same-siteId artboards preserving responsive overrides (U-05)
      const dupArtboard = dupSourceItem as ArtboardItem;
      return {
        ...state,
        items: syncSiteArtboardTrees(state.items, dupArtboard, (pageTree, item) =>
          insertClones(pageTree, item.id !== dupArtboard.id)
        ),
        selection: {
          ...state.selection,
          selectedNodeId: cloneIds[0],
          selectedNodeIds: cloneIds,
        },
        history: historyAfterDup,
        updatedAt: now(),
      };
    }

    case "DELETE_SECTION": {
      const delSourceItem = state.items.find((i) => i.id === action.itemId);
      if (!delSourceItem) return state;
      if (isVectorFrameItem(delSourceItem)) {
        const historyAfterDel = pushStateHistory(state, "Deleted vector");
        return {
          ...state,
          items: state.items.filter((item) => item.id !== delSourceItem.id),
          selection: {
            selectedItemIds: state.selection.selectedItemIds.filter((id) => id !== delSourceItem.id),
            activeItemId: state.selection.activeItemId === delSourceItem.id ? null : state.selection.activeItemId,
            selectedNodeId: null,
            selectedNodeIds: [],
          },
          history: historyAfterDel,
          updatedAt: now(),
        };
      }
      const delSourceTree = getNodeTree(delSourceItem);
      if (!delSourceTree) return state;

      // When multi-select is active, delete all normalized selected nodes
      const idsToDelete = state.selection.selectedNodeIds.length > 1
        ? normalizeSelection(state.selection.selectedNodeIds, delSourceTree)
        : [action.nodeId];

      const deleteSet = new Set(idsToDelete);

      const removeSections = (pageTree: TreeNode): TreeNode => {
        const ch = pageTree.children ?? [];
        const filtered = ch.filter((c) => !deleteSet.has(c.id));
        if (filtered.length === ch.length) return pageTree;
        return { ...pageTree, children: filtered };
      };

      const historyAfterDel = pushStateHistory(state, "Removed section");

      const selectionAfterDel = {
        ...state.selection,
        selectedNodeId: null,
        selectedNodeIds: [],
      };

      // Frame / text items: single-item delete
      if (delSourceItem.kind !== "artboard") {
        return {
          ...state,
          items: state.items.map((item) =>
            item.id === action.itemId
              ? withUpdatedTree(item, removeSections(delSourceTree) as DesignNode)
              : item
          ),
          selection: selectionAfterDel,
          history: historyAfterDel,
          updatedAt: now(),
        };
      }

      // Artboards: sync across site
      const artboard = delSourceItem as ArtboardItem;
      return {
        ...state,
        items: state.items.map((item) => {
          if (item.kind !== "artboard" || !isResponsiveSyncTarget(state.items, artboard, item)) return item;
          return { ...item, pageTree: removeSections(item.pageTree) };
        }),
        selection: selectionAfterDel,
        history: historyAfterDel,
        updatedAt: now(),
      };
    }

    case "REPLACE_SECTION": {
      const { itemId, nodeId, replacement } = action;
      return updateItemTree(state, itemId, (tree) => {
        const replaceInTree = (node: DesignNode): DesignNode => {
          if (node.id === nodeId) {
            return { ...replacement, id: nodeId };
          }
          if (!node.children) return node;
          return {
            ...node,
            children: node.children.map(replaceInTree),
          };
        };
        return replaceInTree(tree);
      });
    }

    // ── Responsive Overrides ───────────────────────────────────────────────

    case "RESET_NODE_STYLE_OVERRIDE": {
      const { nodeId, property, breakpoint: bp } = action;

      const dropOverride = <T extends TreeNode>(node: T): T => {
        const current = node as unknown as StylableNode;
        const overridesForBp = current.responsiveOverrides?.[bp];
        if (!overridesForBp) return node;

        const hasProp = property in overridesForBp;
        const hasBindingOverride =
          BINDABLE_STYLE_KEY_SET.has(property) &&
          overridesForBp.tokenBindings !== undefined &&
          property in overridesForBp.tokenBindings;

        if (!hasProp && !hasBindingOverride) return node;

        const updated = { ...overridesForBp };
        if (hasProp) delete updated[property];
        if (hasBindingOverride && updated.tokenBindings) {
          const nextBindings = { ...updated.tokenBindings };
          delete nextBindings[property as BindableStyleKey];
          if (Object.keys(nextBindings).length > 0) {
            updated.tokenBindings = nextBindings;
          } else {
            delete updated.tokenBindings;
          }
        }
        return withBreakpointOverride(node, bp, updated);
      };

      // Artboards update their page tree; canvas-level frame and text items (whose node fields
      // are inlined) go through updateItemTree, as UPDATE_NODE_STYLE does.
      const targetItem = state.items.find((i) => i.id === action.itemId);
      let nextItems: CanvasItem[];
      if (targetItem?.kind === "artboard") {
        nextItems = state.items.map((item) => {
          if (item.id !== action.itemId || item.kind !== "artboard") return item;
          const nextPageTree = updateNodeInTree(item.pageTree, nodeId, dropOverride);
          if (nextPageTree === item.pageTree) return item;
          return { ...item, pageTree: nextPageTree };
        });
      } else if (targetItem?.kind === "frame" || targetItem?.kind === "text") {
        nextItems = updateItemTree(state, action.itemId, (tree) => {
          const next = updateNodeInTree(tree, nodeId, dropOverride);
          return next === tree ? null : next;
        }).items;
      } else {
        return state;
      }

      const changed = nextItems.some((item, i) => item !== state.items[i]);
      if (!changed) return state;

      const historyAfterReset = action.skipHistory
        ? state.history
        : pushStateHistory(state, "Reset responsive override");

      return {
        ...state,
        items: nextItems,
        history: historyAfterReset,
        updatedAt: now(),
      };
    }

    case "TOGGLE_NODE_HIDDEN": {
      const { nodeId, breakpoint: bp } = action;
      const targetItem = state.items.find((i) => i.id === action.itemId);
      if (!targetItem) return state;
      const sourceTree = getNodeTree(targetItem);
      if (!sourceTree) return state;

      let currentHidden: boolean | null = null;
      const probe = updateNodeInTree(sourceTree, nodeId, (node) => {
        currentHidden = Boolean(node.hidden?.[bp]);
        return node;
      });
      void probe;
      if (currentHidden === null) return state;
      const nextHiddenVal = !currentHidden;

      const applyHidden = (tree: TreeNode): TreeNode | null => {
        const nextTree = updateNodeInTree(tree, nodeId, (node) => ({
          ...node,
          hidden: {
            ...node.hidden,
            [bp]: nextHiddenVal,
          },
        }));
        return nextTree === tree ? null : nextTree;
      };

      const nextItems =
        targetItem.kind === "artboard"
          ? syncSiteArtboardTrees(state.items, targetItem, (pageTree) => applyHidden(pageTree))
          : state.items.map((item) => {
              if (item.id !== action.itemId) return item;
              const itemTree = getNodeTree(item);
              if (!itemTree) return item;
              const updated = applyHidden(itemTree);
              return updated ? withUpdatedTree(item, updated as DesignNode) : item;
            });

      const changed = nextItems.some((item, i) => item !== state.items[i]);
      if (!changed) return state;

      const historyAfterToggle = pushStateHistory(state, "Toggle element visibility");

      return {
        ...state,
        items: nextItems,
        history: historyAfterToggle,
        updatedAt: now(),
      };
    }

    // ── Selection ─────────────────────────────────────────────────────────

    case "SELECT_ITEM": {
      const ids = action.addToSelection
        ? state.selection.selectedItemIds.includes(action.itemId)
          ? state.selection.selectedItemIds.filter((id) => id !== action.itemId)
          : [...state.selection.selectedItemIds, action.itemId]
        : [action.itemId];

      const singleItem =
        ids.length === 1 ? state.items.find((item) => item.id === ids[0]) : undefined;
      const singleDesignItemId =
        singleItem && (singleItem.kind === "frame" || singleItem.kind === "text")
          ? singleItem.id
          : null;

      return {
        ...state,
        selection: {
          selectedItemIds: ids,
          activeItemId: singleDesignItemId,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
      };
    }

    case "SELECT_NODE": {
      const targetItem = state.items.find((item) => item.id === action.itemId);
      if (targetItem && isVectorFrameItem(targetItem)) {
        return {
          ...state,
          selection: {
            selectedItemIds: [targetItem.id],
            activeItemId: targetItem.id,
            selectedNodeId: null,
            selectedNodeIds: [],
          },
        };
      }

      return {
        ...state,
        selection: {
          selectedItemIds: [action.itemId],
          activeItemId: action.itemId,
          selectedNodeId: action.nodeId,
          selectedNodeIds: [action.nodeId],
        },
      };
    }

    case "DESELECT_ALL": {
      return {
        ...state,
        activeInteractionState: "default",
        selection: {
          selectedItemIds: [],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
      };
    }

    case "ESCAPE": {
      // If multi-select is active, collapse to primary only first
      if (state.selection.selectedNodeIds.length > 1) {
        return {
          ...state,
          selection: {
            ...state.selection,
            selectedNodeIds: state.selection.selectedNodeId
              ? [state.selection.selectedNodeId]
              : [],
          },
        };
      }
      // Hierarchical: clear selectedNodeId first, then clear top-level selection
      if (state.selection.selectedNodeId) {
        return {
          ...state,
          selection: {
            ...state.selection,
            selectedNodeId: null,
            selectedNodeIds: [],
          },
        };
      }
      return {
        ...state,
        selection: {
          selectedItemIds: [],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
      };
    }

    // ── Multi-Select ────────────────────────────────────────────────────

    case "TOGGLE_NODE_SELECTION": {
      const targetItem = state.items.find((item) => item.id === action.itemId);
      if (targetItem && isVectorFrameItem(targetItem)) {
        const alreadySelected = state.selection.selectedItemIds.includes(targetItem.id);
        const ids = alreadySelected
          ? state.selection.selectedItemIds.filter((id) => id !== targetItem.id)
          : [...state.selection.selectedItemIds, targetItem.id];
        return {
          ...state,
          selection: {
            selectedItemIds: ids,
            activeItemId: ids.length === 1 ? ids[0]! : null,
            selectedNodeId: null,
            selectedNodeIds: [],
          },
        };
      }
      const currentIds = state.selection.selectedNodeIds;
      const nodeId = action.nodeId;
      const isInSet = currentIds.includes(nodeId);

      if (isInSet) {
        // Remove from set
        const remaining = currentIds.filter((id) => id !== nodeId);
        if (remaining.length === 0) {
          // Last node removed → deselect all
          return {
            ...state,
            selection: {
              selectedItemIds: [],
              activeItemId: null,
              selectedNodeId: null,
              selectedNodeIds: [],
            },
          };
        }
        // If primary was removed, promote last remaining node
        const newPrimary =
          state.selection.selectedNodeId === nodeId
            ? remaining[remaining.length - 1]
            : state.selection.selectedNodeId;
        return {
          ...state,
          selection: {
            ...state.selection,
            activeItemId: action.itemId,
            selectedNodeId: newPrimary,
            selectedNodeIds: remaining,
          },
        };
      } else {
        // Add to set and make primary
        return {
          ...state,
          selection: {
            ...state.selection,
            selectedItemIds: [action.itemId],
            activeItemId: action.itemId,
            selectedNodeId: nodeId,
            selectedNodeIds: [...currentIds, nodeId],
          },
        };
      }
    }

    case "SET_SELECTED_NODES": {
      if (action.nodeIds.length === 0) {
        return {
          ...state,
          selection: {
            selectedItemIds: [],
            activeItemId: null,
            selectedNodeId: null,
            selectedNodeIds: [],
          },
        };
      }
      const targetItem = state.items.find((item) => item.id === action.itemId);
      if (targetItem && isVectorFrameItem(targetItem)) {
        return {
          ...state,
          selection: {
            selectedItemIds: [targetItem.id],
            activeItemId: targetItem.id,
            selectedNodeId: null,
            selectedNodeIds: [],
          },
        };
      }
      return {
        ...state,
        selection: {
          selectedItemIds: [action.itemId],
          activeItemId: action.itemId,
          selectedNodeId: action.nodeIds[0],
          selectedNodeIds: action.nodeIds,
        },
      };
    }

    case "CLEAR_MULTI_SELECTION": {
      return {
        ...state,
        selection: {
          ...state.selection,
          selectedNodeIds: state.selection.selectedNodeId
            ? [state.selection.selectedNodeId]
            : [],
        },
      };
    }

    case "ALIGN_NODES": {
      const targetItem = state.items.find(
        (item): item is ArtboardItem | FrameItem =>
          (item.kind === "artboard" || item.kind === "frame") && item.id === action.itemId,
      );
      if (!targetItem) return state;

      const tree = getNodeTree(targetItem);
      if (!tree) return state;

      const breakpoint: Breakpoint =
        targetItem.kind === "artboard"
          ? artboardBreakpoint(targetItem as { breakpoint?: string }, getActiveBreakpoint(state))
          : getActiveBreakpoint(state);

      const normalized = normalizeSelection(state.selection.selectedNodeIds, tree);
      if (normalized.length < 2) return state;
      if (!allAbsoluteAtBreakpoint(normalized, tree, breakpoint)) return state;

      const rects = getNodeLayoutRects(normalized, tree, breakpoint, action.measuredSizes, targetItem);
      const positions = computeRectAlignment(rects, action.direction);
      if (positions.size === 0 || !hasPositionChanges(rects, positions)) return state;

      const historyAfterAlign = pushStateHistory(state, `Aligned nodes ${action.direction}`);

      return {
        ...state,
        items: applyTreeTransformToItemOrSyncedArtboards(state.items, targetItem, (targetTree) =>
          applyNodePositionUpdates(targetTree, positions, breakpoint),
        ),
        history: historyAfterAlign,
        updatedAt: now(),
      };
    }

    case "DISTRIBUTE_NODES": {
      const targetItem = state.items.find(
        (item): item is ArtboardItem | FrameItem =>
          (item.kind === "artboard" || item.kind === "frame") && item.id === action.itemId,
      );
      if (!targetItem) return state;

      const distTree = getNodeTree(targetItem);
      if (!distTree) return state;

      const breakpoint: Breakpoint =
        targetItem.kind === "artboard"
          ? artboardBreakpoint(targetItem as { breakpoint?: string }, getActiveBreakpoint(state))
          : getActiveBreakpoint(state);

      const distNormalized = normalizeSelection(state.selection.selectedNodeIds, distTree);
      if (distNormalized.length < 3) return state;
      if (!allAbsoluteAtBreakpoint(distNormalized, distTree, breakpoint)) return state;

      const distRects = getNodeLayoutRects(
        distNormalized,
        distTree,
        breakpoint,
        action.measuredSizes,
        targetItem,
      );
      const distPositions = computeRectDistribution(distRects, action.axis);
      if (distPositions.size === 0 || !hasPositionChanges(distRects, distPositions)) return state;

      const historyAfterDist = pushStateHistory(state, `Distributed nodes ${action.axis}`);

      return {
        ...state,
        items: applyTreeTransformToItemOrSyncedArtboards(state.items, targetItem, (targetTree) =>
          applyNodePositionUpdates(targetTree, distPositions, breakpoint),
        ),
        history: historyAfterDist,
        updatedAt: now(),
      };
    }

    case "TIDY_UP_NODES": {
      const targetItem = state.items.find(
        (item): item is ArtboardItem | FrameItem =>
          (item.kind === "artboard" || item.kind === "frame") && item.id === action.itemId,
      );
      if (!targetItem) return state;

      const tree = getNodeTree(targetItem);
      if (!tree) return state;

      const breakpoint: Breakpoint =
        targetItem.kind === "artboard"
          ? artboardBreakpoint(targetItem as { breakpoint?: string }, getActiveBreakpoint(state))
          : getActiveBreakpoint(state);

      const normalized = normalizeSelection(action.nodeIds, tree);
      if (normalized.length < 2) return state;
      if (!allAbsoluteAtBreakpoint(normalized, tree, breakpoint)) return state;
      if (!allSameParent(normalized, tree)) return state;

      const rects = getNodeLayoutRects(normalized, tree, breakpoint, action.measuredSizes, targetItem);
      const { updates } = computeTidyUp(rects, action.gap);
      if (updates.size === 0 || !hasPositionChanges(rects, updates)) return state;

      const historyAfterTidy = pushStateHistory(state, "Tidied up nodes");

      return {
        ...state,
        items: applyTreeTransformToItemOrSyncedArtboards(state.items, targetItem, (targetTree) =>
          applyNodePositionUpdates(targetTree, updates, breakpoint),
        ),
        history: historyAfterTidy,
        updatedAt: now(),
      };
    }

    case "SWAP_NODES": {
      const [nodeAId, nodeBId] = action.nodeIds;
      if (!nodeAId || !nodeBId || nodeAId === nodeBId) return state;

      const targetItem = state.items.find(
        (item): item is ArtboardItem | FrameItem =>
          (item.kind === "artboard" || item.kind === "frame") && item.id === action.itemId,
      );
      if (!targetItem) return state;

      const tree = getNodeTree(targetItem);
      if (!tree) return state;

      const parent = allSameParent([nodeAId, nodeBId], tree);
      if (!parent) return state;

      const nodeA = findDesignNodeById(tree, nodeAId);
      const nodeB = findDesignNodeById(tree, nodeBId);
      if (!nodeA || !nodeB) return state;

      const breakpoint: Breakpoint =
        targetItem.kind === "artboard"
          ? artboardBreakpoint(targetItem as { breakpoint?: string }, getActiveBreakpoint(state))
          : getActiveBreakpoint(state);

      const effA = resolveEffectiveStyle(nodeA, breakpoint);
      const effB = resolveEffectiveStyle(nodeB, breakpoint);
      const bothAbsolute = effA.position === "absolute" && effB.position === "absolute";
      const bothFlow = effA.position !== "absolute" && effB.position !== "absolute";
      if (!bothAbsolute && !bothFlow) return state;

      if (bothAbsolute) {
        const rects = getNodeLayoutRects(
          [nodeAId, nodeBId],
          tree,
          breakpoint,
          action.measuredSizes,
          targetItem,
        );
        if (rects.length !== 2) return state;
        const swapUpdates = computeSwapPositions(rects[0]!, rects[1]!);
        if (!hasPositionChanges(rects, swapUpdates)) return state;

        const historyAfterSwap = pushStateHistory(state, "Swapped nodes");

        return {
          ...state,
          items: applyTreeTransformToItemOrSyncedArtboards(state.items, targetItem, (targetTree) =>
            applyNodePositionUpdates(targetTree, swapUpdates, breakpoint),
          ),
          history: historyAfterSwap,
          updatedAt: now(),
        };
      }

      if (!parent.children || parent.children.length < 2) return state;
      const parentIdxA = parent.children.findIndex((c) => c.id === nodeAId);
      const parentIdxB = parent.children.findIndex((c) => c.id === nodeBId);
      if (parentIdxA === -1 || parentIdxB === -1 || parentIdxA === parentIdxB) return state;

      const historyAfterSwap = pushStateHistory(state, "Swapped nodes");
      const parentId = parent.id;
      return {
        ...state,
        items: applyTreeTransformToItemOrSyncedArtboards(state.items, targetItem, (targetTree) =>
          updateNodeInTree(targetTree, parentId, (p) => {
            if (!p.children || p.children.length < 2) return p;
            const idxA = p.children.findIndex((c) => c.id === nodeAId);
            const idxB = p.children.findIndex((c) => c.id === nodeBId);
            if (idxA === -1 || idxB === -1 || idxA === idxB) return p;
            const nextChildren = [...p.children];
            const tmp = nextChildren[idxA]!;
            nextChildren[idxA] = nextChildren[idxB]!;
            nextChildren[idxB] = tmp;
            return { ...p, children: nextChildren };
          }),
        ),
        history: historyAfterSwap,
        updatedAt: now(),
      };
    }

    case "ALIGN_ITEMS": {
      const requested = new Set(action.itemIds);
      const targets = state.items.filter((item) => requested.has(item.id) && !item.locked);
      if (targets.length < 2) return state;

      const activeBreakpoint = getActiveBreakpoint(state);
      const rects: LayoutRect[] = targets.map((item) =>
        getCanvasItemDisplayBounds(item, activeBreakpoint),
      );
      const updates = computeRectAlignment(rects, action.direction);
      if (updates.size === 0 || !hasPositionChanges(rects, updates)) return state;

      const historyAfterAlign = pushStateHistory(state, `Aligned items ${action.direction}`);

      return {
        ...state,
        items: state.items.map((item) => {
          const patch = updates.get(item.id);
          if (!patch) return item;
          return {
            ...item,
            ...(patch.x !== undefined ? { x: patch.x } : {}),
            ...(patch.y !== undefined ? { y: patch.y } : {}),
          };
        }),
        history: historyAfterAlign,
        updatedAt: now(),
      };
    }

    case "DISTRIBUTE_ITEMS": {
      const requested = new Set(action.itemIds);
      const targets = state.items.filter((item) => requested.has(item.id) && !item.locked);
      if (targets.length < 3) return state;

      const activeBreakpoint = getActiveBreakpoint(state);
      const rects: LayoutRect[] = targets.map((item) =>
        getCanvasItemDisplayBounds(item, activeBreakpoint),
      );
      const updates = computeRectDistribution(rects, action.axis);
      if (updates.size === 0 || !hasPositionChanges(rects, updates)) return state;

      const historyAfterDist = pushStateHistory(state, `Distributed items ${action.axis}`);

      return {
        ...state,
        items: state.items.map((item) => {
          const patch = updates.get(item.id);
          if (!patch) return item;
          return {
            ...item,
            ...(patch.x !== undefined ? { x: patch.x } : {}),
            ...(patch.y !== undefined ? { y: patch.y } : {}),
          };
        }),
        history: historyAfterDist,
        updatedAt: now(),
      };
    }

    case "TIDY_UP_ITEMS": {
      const requested = new Set(action.itemIds);
      const targets = state.items.filter((item) => requested.has(item.id) && !item.locked);
      if (targets.length < 2) return state;

      const activeBreakpoint = getActiveBreakpoint(state);
      const rects: LayoutRect[] = targets.map((item) =>
        getCanvasItemDisplayBounds(item, activeBreakpoint),
      );
      const { updates } = computeTidyUp(rects, action.gap);
      if (updates.size === 0 || !hasPositionChanges(rects, updates)) return state;

      const historyAfterTidy = pushStateHistory(state, "Tidied up items");

      return {
        ...state,
        items: state.items.map((item) => {
          const patch = updates.get(item.id);
          if (!patch) return item;
          return { ...item, x: patch.x, y: patch.y };
        }),
        history: historyAfterTidy,
        updatedAt: now(),
      };
    }

    case "SWAP_ITEMS": {
      const [idA, idB] = action.itemIds;
      if (!idA || !idB || idA === idB) return state;

      const itemA = state.items.find((item) => item.id === idA && !item.locked);
      const itemB = state.items.find((item) => item.id === idB && !item.locked);
      if (!itemA || !itemB) return state;

      const activeBreakpoint = getActiveBreakpoint(state);
      const rectA: LayoutRect = getCanvasItemDisplayBounds(itemA, activeBreakpoint);
      const rectB: LayoutRect = getCanvasItemDisplayBounds(itemB, activeBreakpoint);
      const swapUpdates = computeSwapPositions(rectA, rectB);
      if (!hasPositionChanges([rectA, rectB], swapUpdates)) return state;

      const historyAfterSwap = pushStateHistory(state, "Swapped items");

      return {
        ...state,
        items: state.items.map((item) => {
          const patch = swapUpdates.get(item.id);
          if (!patch) return item;
          return { ...item, x: patch.x, y: patch.y };
        }),
        history: historyAfterSwap,
        updatedAt: now(),
      };
    }

    case "GROUP_NODES": {
      const groupArtboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === action.itemId
      );
      if (!groupArtboard) return state;

      const groupTree = groupArtboard.pageTree as DesignNode;
      const groupNormalized = normalizeSelection(state.selection.selectedNodeIds, groupTree);
      if (groupNormalized.length < 2) return state;
      if (!allAbsolute(groupNormalized, groupTree)) return state;

      // Compute bounding box on the active artboard to validate
      const bounds = getSelectionBounds(groupNormalized, groupTree);
      if (!bounds) return state;

      // Determine parent — prefer same-parent, fall back to LCA
      let parent = allSameParent(groupNormalized, groupTree);
      if (!parent) {
        parent = findLCA(groupNormalized, groupTree);
        if (!parent) return state;

        // Bail out if LCA is more than 2 levels above any selected node
        for (const nodeId of groupNormalized) {
          const nodeDepth = getNodeDepth(nodeId, groupTree);
          const parentDepth = getNodeDepth(parent.id, groupTree);
          if (nodeDepth === -1 || parentDepth === -1) return state;
          if (nodeDepth - parentDepth > 2) return state;
        }
      }

      // Shared group ID across all artboards of the same site so later edits stay in sync
      const groupId = uid("frame");
      const selectedSet = new Set(groupNormalized);
      const targetParentId = parent.id;

      // Build group for a given artboard's pageTree using that artboard's own nodes/bounds
      // so desktop/mobile responsive overrides and positions are preserved (U-05).
      const applyGroup = (pageTree: TreeNode, isSource: boolean): TreeNode | null => {
        const tree = pageTree as DesignNode;
        const treeParent = findDesignNodeById(tree, targetParentId);
        if (!treeParent) return null;

        // A counterpart is grouped only when the selection is valid there too: every node
        // absolute, a direct child of the same parent, and with measurable bounds. Otherwise
        // the group would take the source's bounds or duplicate nested ids.
        let treeBounds = bounds;
        if (!isSource) {
          const parentChildIds = new Set((treeParent.children ?? []).map((c) => c.id));
          if (!groupNormalized.every((id) => parentChildIds.has(id))) return null;
          if (!allAbsolute(groupNormalized, tree)) return null;
          const siblingBounds = getSelectionBounds(groupNormalized, tree);
          if (!siblingBounds) return null;
          treeBounds = siblingBounds;
        }
        const treeChildren: DesignNode[] = [];
        for (const nodeId of groupNormalized) {
          const node = findDesignNodeById(tree, nodeId);
          if (!node) continue;
          treeChildren.push({
            ...node,
            style: {
              ...node.style,
              x: (node.style.x ?? 0) - treeBounds.x,
              y: (node.style.y ?? 0) - treeBounds.y,
            },
          });
        }
        if (treeChildren.length === 0) return null;

        const treeGroupNode: DesignNode = {
          id: groupId,
          type: "frame",
          name: "Group",
          isGroup: true,
          style: {
            position: "absolute",
            x: treeBounds.x,
            y: treeBounds.y,
            width: treeBounds.width,
            height: treeBounds.height,
            background: "transparent",
          },
          children: treeChildren,
        };

        return updateNodeInTree(pageTree, targetParentId, (parentNode) => {
          const ch = parentNode.children ?? [];
          const withoutSelected = ch.filter((c) => !selectedSet.has(c.id));
          // Find the first selected child's original index, then count
          // how many non-selected children precede it — that count is the
          // correct insertion index in the filtered (withoutSelected) array.
          let insertIdx = withoutSelected.length; // fallback: append
          const firstSelectedOrigIdx = ch.findIndex((c) => selectedSet.has(c.id));
          if (firstSelectedOrigIdx !== -1) {
            let nonSelectedBefore = 0;
            for (let i = 0; i < firstSelectedOrigIdx; i++) {
              if (!selectedSet.has(ch[i].id)) nonSelectedBefore++;
            }
            insertIdx = nonSelectedBefore;
          }
          const next = [...withoutSelected];
          next.splice(insertIdx, 0, treeGroupNode as unknown as typeof ch[0]);
          return { ...parentNode, children: next };
        });
      };

      const sourceGroupedTree = applyGroup(groupArtboard.pageTree, true);
      if (!sourceGroupedTree) return state;

      const historyAfterGroup = pushStateHistory(state, "Grouped nodes");

      return {
        ...state,
        items: syncSiteArtboardTrees(state.items, groupArtboard, (pageTree, item) =>
          item.id === groupArtboard.id ? sourceGroupedTree : applyGroup(pageTree, false)
        ),
        selection: {
          ...state.selection,
          selectedNodeId: groupId,
          selectedNodeIds: [groupId],
        },
        history: historyAfterGroup,
        updatedAt: now(),
      };
    }

    case "UNGROUP_NODES": {
      const ungroupArtboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === action.itemId
      );
      if (!ungroupArtboard) return state;

      const ungroupTree = ungroupArtboard.pageTree as DesignNode;
      const groupToUngroup = findDesignNodeById(ungroupTree, action.nodeId);
      if (!groupToUngroup) return state;
      if (groupToUngroup.isGroup !== true) return state;

      const groupParent = findDesignNodeParent(ungroupTree, action.nodeId);
      if (!groupParent) return state;

      const promotedChildIds = (groupToUngroup.children ?? []).map((c) => c.id);

      // Promote children from each artboard's own group instance so desktop/mobile
      // responsive overrides and coordinates are preserved (U-05).
      const applyUngroup = (pageTree: TreeNode): TreeNode | null => {
        const tree = pageTree as DesignNode;
        const treeGroup = findDesignNodeById(tree, action.nodeId);
        if (!treeGroup || treeGroup.isGroup !== true) return null;
        const treeParent = findDesignNodeParent(tree, action.nodeId);
        if (!treeParent) return null;

        const gx = treeGroup.style.x ?? 0;
        const gy = treeGroup.style.y ?? 0;
        const treePromotedChildren: DesignNode[] = (treeGroup.children ?? []).map(
          (child) => ({
            ...child,
            style: {
              ...child.style,
              x: (child.style.x ?? 0) + gx,
              y: (child.style.y ?? 0) + gy,
            },
          })
        );

        return updateNodeInTree(pageTree, treeParent.id, (parentNode) => {
          const ch = parentNode.children ?? [];
          const groupIndex = ch.findIndex((c) => c.id === action.nodeId);
          if (groupIndex === -1) return parentNode;
          const next = [...ch];
          // Replace group with its children at the same position
          next.splice(groupIndex, 1, ...(treePromotedChildren as unknown as typeof ch));
          return { ...parentNode, children: next };
        });
      };

      const historyAfterUngroup = pushStateHistory(state, "Ungrouped nodes");

      return {
        ...state,
        items: syncSiteArtboardTrees(state.items, ungroupArtboard, (pageTree) =>
          applyUngroup(pageTree)
        ),
        selection: {
          ...state.selection,
          selectedNodeId: promotedChildIds[0] ?? null,
          selectedNodeIds: promotedChildIds,
        },
        history: historyAfterUngroup,
        updatedAt: now(),
      };
    }

    // ── Viewport ──────────────────────────────────────────────────────────

    case "SET_VIEWPORT": {
      return {
        ...state,
        viewport: { pan: action.pan, zoom: action.zoom },
      };
    }

    // ── History ───────────────────────────────────────────────────────────

    case "DROP_NOOP_HISTORY": {
      const { entries, cursor } = state.history;
      if (cursor < 0 || cursor !== entries.length - 1) return state;
      const entry = entries[cursor];
      const same =
        stableSerialize(entry.stateBefore) === stableSerialize(state.items) &&
        stableSerialize(entry.componentsBefore ?? []) === stableSerialize(state.components ?? []) &&
        stableSerialize(entry.variablesBefore) === stableSerialize(state.variables);
      if (!same) return state;
      return {
        ...state,
        history: { ...state.history, entries: entries.slice(0, cursor), cursor: cursor - 1 },
      };
    }

    case "REVERT_HISTORY_SESSION": {
      const { entries, cursor } = state.history;
      if (cursor < 0 || cursor !== entries.length - 1) return state;
      const entry = entries[cursor];
      if (!entry || entry.coalesceKey !== action.coalesceKey) return state;
      const nextState: CanvasReducerState = {
        ...state,
        items: entry.stateBefore,
        components: entry.componentsBefore ?? state.components,
        history: {
          ...state.history,
          entries: entries.slice(0, cursor),
          cursor: cursor - 1,
        },
        updatedAt: now(),
      };
      if (entry.variablesBefore !== undefined) {
        nextState.variables = entry.variablesBefore;
      } else {
        delete nextState.variables;
      }
      return nextState;
    }

    case "PUSH_HISTORY": {
      const history = pushStateHistory(state, action.description, action.coalesceKey);
      if (history === state.history) return state;
      if (!state.masterEditSession) {
        return { ...state, history };
      }
      // Keep masterEditSession.historyBoundaryIndex aligned if pushing evicted oldest entries.
      const truncatedLen = state.history.cursor + 1;
      const overflow = Math.max(0, truncatedLen + 1 - state.history.maxEntries);
      if (overflow === 0) {
        return { ...state, history };
      }
      return {
        ...state,
        history,
        masterEditSession: {
          ...state.masterEditSession,
          historyBoundaryIndex: Math.max(-1, state.masterEditSession.historyBoundaryIndex - overflow),
        },
      };
    }

    case "UNDO": {
      // Cmd+Z while AI preview is active → reject (restore pre-edit snapshot)
      if (state.aiPreview) {
        const restoredSel = state.aiPreview.beforeSelection;
        return {
          ...state,
          items: state.aiPreview.beforeItems,
          selection: {
            ...restoredSel,
            selectedNodeIds: restoredSel.selectedNodeIds ?? [],
          },
          aiPreview: null,
          updatedAt: now(),
        };
      }
      const result = undo(
        state.history,
        state.items,
        state.selection,
        state.components,
        state.variables,
      );
      if (!result) return state;

      // Master edit mode boundary check — cannot undo past session start
      if (state.masterEditSession) {
        const boundary = state.masterEditSession.historyBoundaryIndex;
        if (result.stack.cursor < boundary) return state;
      }

      const nextState: CanvasReducerState = {
        ...state,
        items: result.items,
        selection: {
          ...result.selection,
          selectedNodeIds: result.selection.selectedNodeIds ?? [],
        },
        history: result.stack,
        components: result.components,
        updatedAt: now(),
      };
      if (result.restoredVariables !== undefined) {
        nextState.variables = result.restoredVariables;
      } else {
        delete nextState.variables;
      }
      return nextState;
    }

    case "REDO": {
      const result = redo(
        state.history,
        state.items,
        state.selection,
        state.components,
        state.variables,
      );
      if (!result) return state;
      const nextState: CanvasReducerState = {
        ...state,
        items: result.items,
        selection: {
          ...result.selection,
          selectedNodeIds: result.selection.selectedNodeIds ?? [],
        },
        history: result.stack,
        components: result.components,
        updatedAt: now(),
      };
      if (result.restoredVariables !== undefined) {
        nextState.variables = result.restoredVariables;
      } else {
        delete nextState.variables;
      }
      return nextState;
    }

    // ── Prompt ────────────────────────────────────────────────────────────

    case "SET_PROMPT": {
      return {
        ...state,
        prompt: { ...state.prompt, value: action.value },
      };
    }

    case "SET_SITE_TYPE": {
      return {
        ...state,
        prompt: { ...state.prompt, siteType: action.siteType },
      };
    }

    case "TOGGLE_PROMPT_PANEL": {
      return {
        ...state,
        prompt: { ...state.prompt, isOpen: !state.prompt.isOpen },
      };
    }

    case "SET_SPLIT_RATIO": {
      return {
        ...state,
        prompt: { ...state.prompt, splitRatio: action.ratio },
      };
    }

    case "ADD_PROMPT_HISTORY": {
      return {
        ...state,
        prompt: {
          ...state.prompt,
          history: [...state.prompt.history, action.entry],
        },
      };
    }

    case "SET_PROMPT_STATUS": {
      return {
        ...state,
        prompt: {
          ...state.prompt,
          ...(typeof action.isGenerating === "boolean"
            ? { isGenerating: action.isGenerating }
            : {}),
          ...(action.agentSteps ? { agentSteps: action.agentSteps } : {}),
          ...(action.generationResult !== undefined
            ? { generationResult: action.generationResult }
            : {}),
          ...(action.liveSections ? { liveSections: action.liveSections } : {}),
          // A generation that starts or stops clears the previous Live Build.
          ...(typeof action.isGenerating === "boolean" && !action.liveSections ? { liveSections: undefined } : {}),
        },
      };
    }

    // ── Generation ────────────────────────────────────────────────────────

    case "REPLACE_SITE": {
      // Push history before replacing
      const historyAfterPush = pushStateHistory(state, "Generated site");

      // Remove all existing artboard items, keep everything else (detaching redlines on removed artboards)
      const removedArtboards = state.items.filter((item) => item.kind === "artboard");
      const nonArtboards = detachSketchesTargetingRemovedItems(
        state.items.filter((item) => item.kind !== "artboard"),
        removedArtboards,
      );

      return {
        ...state,
        activeInteractionState: "default",
        items: [...nonArtboards, ...action.artboards],
        prompt: {
          ...state.prompt,
          history: [...state.prompt.history, action.promptEntry],
        },
        selection: {
          selectedItemIds: [],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        history: historyAfterPush,
        updatedAt: now(),
      };
    }

    case "RESTORE_SITE": {
      const historyAfterPush = pushStateHistory(state, "Restored site");

      const removedArtboards = state.items.filter((item) => item.kind === "artboard");
      const nonArtboards = detachSketchesTargetingRemovedItems(
        state.items.filter((item) => item.kind !== "artboard"),
        removedArtboards,
      );

      return {
        ...state,
        activeInteractionState: "default",
        items: [...nonArtboards, ...action.artboards],
        selection: {
          selectedItemIds: [],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        history: historyAfterPush,
        updatedAt: now(),
      };
    }

    // ── Taste Feedback Loop ───────────────────────────────────────────

    case "SET_GENERATED_SNAPSHOT": {
      return {
        ...state,
        generatedTreeSnapshot: action.snapshots,
        pendingTasteEdits: [], // Clear pending edits on new generation
        updatedAt: now(),
      };
    }

    case "SET_PENDING_TASTE_EDITS": {
      return { ...state, pendingTasteEdits: action.edits };
    }

    case "RECORD_DESIGN_SIGNAL": {
      return { ...state, designSignals: queueSignal(state, action.signal) };
    }

    case "CLEAR_DESIGN_SIGNALS": {
      const drained = new Set(action.ids);
      return { ...state, designSignals: (state.designSignals ?? []).filter((signal) => !drained.has(signal.id)) };
    }

    // ── Component System (Track 3) ─────────────────────────────────────

    case "CREATE_MASTER": {
      const { itemId, nodeId, name, category } = action;
      const stateH = pushHistoryHelper(state, "Create component");

      const artboard = stateH.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return stateH;
      const tree = artboard.pageTree as DesignNode;
      const sourceNode = findDesignNodeById(tree, nodeId);
      if (!sourceNode) return stateH;

      const master: ComponentMaster = {
        id: `comp-${Math.random().toString(36).slice(2, 10)}`,
        name,
        category,
        source: "user",
        tree: JSON.parse(JSON.stringify(sourceNode)),
        version: 1,
        createdAt: now(),
        updatedAt: now(),
      };

      const instanceRef: ComponentInstanceRef = {
        masterId: master.id,
        masterVersion: 1,
        overrides: {},
      };

      const newTree = updateNodeInTree(tree, nodeId, (n) => ({
        ...n,
        componentRef: instanceRef,
        children: undefined,
      }));

      return {
        ...stateH,
        items: stateH.items.map((item) => {
          if (item.kind !== "artboard" || !isResponsiveSyncTarget(stateH.items, artboard, item)) return item;
          if (item.id === itemId) return { ...item, pageTree: newTree };
          return {
            ...item,
            pageTree: updateNodeInTree(item.pageTree as DesignNode, nodeId, (n) => ({
              ...n,
              componentRef: instanceRef,
              children: undefined,
            })),
          };
        }),
        components: [...stateH.components, master],
        updatedAt: now(),
      };
    }

    case "INSERT_INSTANCE": {
      const { itemId, masterId, index, presetId: insertPresetId } = action;
      const stateH = pushHistoryHelper(state, "Insert component");

      const master = findMaster(stateH.components, masterId);
      if (!master) return stateH;

      const artboard = stateH.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return stateH;

      const instanceRef: ComponentInstanceRef = {
        masterId,
        masterVersion: master.version,
        overrides: {},
      };
      if (insertPresetId) instanceRef.presetId = insertPresetId;

      const instanceNode: DesignNode = {
        id: uid("frame"),
        type: "frame",
        name: master.name,
        style: { width: "fill" as const },
        componentRef: instanceRef,
      };

      const insertIndex = index ?? ((artboard.pageTree as DesignNode).children?.length ?? 0);

      return {
        ...stateH,
        items: stateH.items.map((item) => {
          if (item.kind !== "artboard" || !isResponsiveSyncTarget(stateH.items, artboard, item)) return item;
          const tree = item.pageTree as DesignNode;
          const children = [...(tree.children ?? [])];
          const inst: DesignNode = item.id === itemId
            ? instanceNode
            : { ...instanceNode, id: uid("frame") };
          children.splice(insertIndex, 0, inst);
          return { ...item, pageTree: { ...tree, children } };
        }),
        updatedAt: now(),
      };
    }

    case "SET_INSTANCE_PRESET": {
      const { itemId, instanceNodeId, presetId } = action;
      const stateH = pushHistoryHelper(state, "Set component preset");

      const artboard = stateH.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return stateH;

      const tree = artboard.pageTree as DesignNode;
      const instanceNode = findDesignNodeById(tree, instanceNodeId);
      if (!instanceNode?.componentRef) return stateH;

      const master = findMaster(stateH.components, instanceNode.componentRef.masterId);
      if (!master) return stateH;
      if (presetId !== null && !master.presets?.some((p) => p.id === presetId)) {
        return stateH;
      }

      const newTree = updateNodeInTree(tree, instanceNodeId, (n) => {
        const ref = { ...n.componentRef! };
        if (presetId === null) {
          delete ref.presetId;
        } else {
          ref.presetId = presetId;
        }
        return { ...n, componentRef: ref };
      });

      const nextItems = stateH.items.map((item) => {
        if (item.id !== itemId) return item;
        return { ...item, pageTree: newTree };
      });

      return {
        ...stateH,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "DETACH_INSTANCE": {
      const { itemId, nodeId } = action;
      const stateH = pushHistoryHelper(state, "Detach component");

      const artboard = stateH.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return stateH;
      const tree = artboard.pageTree as DesignNode;
      const instanceNode = findDesignNodeById(tree, nodeId);
      if (!instanceNode?.componentRef) return stateH;

      const master = findMaster(stateH.components, instanceNode.componentRef.masterId);
      if (!master) return stateH;

      const baked = bakeInstance(instanceNode, master);
      const newTree = replaceNodeInTree(tree, nodeId, baked);
      const nextSelection = selectionAfterDetach(stateH.selection, itemId, nodeId, baked.id);

      return {
        ...stateH,
        items: stateH.items.map((item) => {
          if (item.kind !== "artboard" || !isResponsiveSyncTarget(stateH.items, artboard, item)) return item;
          if (item.id === itemId) return { ...item, pageTree: newTree };
          // For other artboards in same site, detach same-master instances
          const otherTree = item.pageTree as DesignNode;
          let otherInstance: DesignNode | null = null;
          walkDesignTree(otherTree, (n) => {
            if (n.componentRef?.masterId === instanceNode.componentRef!.masterId) otherInstance = n;
          });
          if (otherInstance) {
            const otherBaked = bakeInstance(otherInstance, master);
            return { ...item, pageTree: replaceNodeInTree(otherTree, (otherInstance as DesignNode).id, otherBaked) };
          }
          return item;
        }),
        selection: nextSelection,
        updatedAt: now(),
      };
    }

    case "UPDATE_INSTANCE_OVERRIDE": {
      const { itemId, instanceId, masterNodeId, override } = action;
      const filtered = filterAllowedOverrides(override);
      if (!filtered.style && !filtered.content && !filtered.hidden) return state;

      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return state;
      const tree = artboard.pageTree as DesignNode;
      const instanceNode = findDesignNodeById(tree, instanceId);
      if (!instanceNode?.componentRef) return state;

      const existing = instanceNode.componentRef.overrides[masterNodeId] ?? {};
      const masterBaseStyle = findMasterNodeBaseStyle(state.components, instanceNode, masterNodeId);
      const merged: NodeOverride = {
        style: mergeInstanceOverrideStyle(existing.style, filtered.style, masterBaseStyle),
        content: filtered.content ? { ...existing.content, ...filtered.content } : existing.content,
        hidden: filtered.hidden ? { ...existing.hidden, ...filtered.hidden } : existing.hidden,
      };

      if (merged.style && Object.keys(merged.style).length === 0) delete merged.style;
      if (merged.content && Object.keys(merged.content).length === 0) delete merged.content;
      if (merged.hidden && Object.keys(merged.hidden).length === 0) delete merged.hidden;

      const newOverrides = { ...instanceNode.componentRef.overrides };
      if (!merged.style && !merged.content && !merged.hidden) {
        delete newOverrides[masterNodeId];
      } else {
        newOverrides[masterNodeId] = merged;
      }

      const newTree = updateNodeInTree(tree, instanceId, (n) => ({
        ...n,
        componentRef: { ...n.componentRef!, overrides: newOverrides },
      }));

      const nextItems = state.items.map((item) => {
        if (item.id !== itemId) return item;
        return { ...item, pageTree: newTree };
      });

      return {
        ...state,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "UPDATE_INSTANCE_OVERRIDE_BATCH": {
      const { itemId, instanceIds, masterNodeIds, override } = action;
      if (instanceIds.length !== masterNodeIds.length) return state;

      const filtered = filterAllowedOverrides(override);
      if (!filtered.style && !filtered.content && !filtered.hidden) return state;

      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return state;

      let tree = artboard.pageTree as DesignNode;

      for (let i = 0; i < instanceIds.length; i++) {
        const instanceId = instanceIds[i];
        const masterNodeId = masterNodeIds[i];

        const instanceNode = findDesignNodeById(tree, instanceId);
        if (!instanceNode?.componentRef) continue;

        const existing = instanceNode.componentRef.overrides[masterNodeId] ?? {};
        const masterBaseStyle = findMasterNodeBaseStyle(state.components, instanceNode, masterNodeId);
        const merged: NodeOverride = {
          style: mergeInstanceOverrideStyle(existing.style, filtered.style, masterBaseStyle),
          content: filtered.content ? { ...existing.content, ...filtered.content } : existing.content,
          hidden: filtered.hidden ? { ...existing.hidden, ...filtered.hidden } : existing.hidden,
        };

        if (merged.style && Object.keys(merged.style).length === 0) delete merged.style;
        if (merged.content && Object.keys(merged.content).length === 0) delete merged.content;
        if (merged.hidden && Object.keys(merged.hidden).length === 0) delete merged.hidden;

        const newOverrides = { ...instanceNode.componentRef.overrides };
        if (!merged.style && !merged.content && !merged.hidden) {
          delete newOverrides[masterNodeId];
        } else {
          newOverrides[masterNodeId] = merged;
        }

        tree = updateNodeInTree(tree, instanceId, (n) => ({
          ...n,
          componentRef: { ...n.componentRef!, overrides: newOverrides },
        })) as DesignNode;
      }

      const nextItems = state.items.map((item) => {
        if (item.id !== itemId) return item;
        return { ...item, pageTree: tree };
      });

      const historyAfterBatch = pushStateHistory(state, `Styled ${instanceIds.length} instance element${instanceIds.length === 1 ? "" : "s"}`);

      return {
        ...state,
        items: nextItems,
        history: historyAfterBatch,
        updatedAt: now(),
      };
    }

    case "RESET_INSTANCE_OVERRIDE_FIELD": {
      const { itemId, instanceId, masterNodeId, category, field } = action;
      // Nothing to reset leaves state (and history) untouched.
      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return state;
      const tree = artboard.pageTree as DesignNode;
      const instanceNode = findDesignNodeById(tree, instanceId);
      if (!instanceNode?.componentRef) return state;

      const newOverrides = { ...instanceNode.componentRef.overrides };

      if (category === "all") {
        delete newOverrides[masterNodeId];
      } else {
        const entry = newOverrides[masterNodeId];
        if (!entry) return state;
        const newEntry = { ...entry };

        if (category === "style" && newEntry.style) {
          const s = { ...newEntry.style } as Record<string, unknown>;
          delete s[field];
          newEntry.style = Object.keys(s).length > 0 ? s as NodeOverride["style"] : undefined;
        } else if (category === "content" && newEntry.content) {
          const c = { ...newEntry.content } as Record<string, unknown>;
          delete c[field];
          newEntry.content = Object.keys(c).length > 0 ? c as NodeOverride["content"] : undefined;
        } else if (category === "hidden" && newEntry.hidden) {
          const h = { ...newEntry.hidden } as Record<string, unknown>;
          delete h[field];
          newEntry.hidden = Object.keys(h).length > 0 ? h as NodeOverride["hidden"] : undefined;
        }

        if (!newEntry.style && !newEntry.content && !newEntry.hidden) {
          delete newOverrides[masterNodeId];
        } else {
          newOverrides[masterNodeId] = newEntry;
        }
      }

      if (JSON.stringify(newOverrides) === JSON.stringify(instanceNode.componentRef.overrides)) return state;
      const stateH = pushHistoryHelper(state, "Reset override");

      const newTree = updateNodeInTree(tree, instanceId, (n) => ({
        ...n,
        componentRef: { ...n.componentRef!, overrides: newOverrides },
      }));

      const nextItems = stateH.items.map((item) => {
        if (item.id !== itemId) return item;
        return { ...item, pageTree: newTree };
      });

      return {
        ...stateH,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "SET_INSTANCE_OVERRIDE_KEYS": {
      const { itemId, instanceId, masterNodeId } = action;
      const artboard = state.items.find(
        (item): item is ArtboardItem => item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return state;
      const tree = artboard.pageTree as DesignNode;
      const instanceNode = findDesignNodeById(tree, instanceId);
      if (!instanceNode?.componentRef) return state;

      const filteredSet = action.set
        ? filterAllowedOverrides({ style: action.set } as NodeOverride).style
        : undefined;
      const existing = instanceNode.componentRef.overrides[masterNodeId] ?? {};
      const masterBaseStyle = findMasterNodeBaseStyle(state.components, instanceNode, masterNodeId);
      const mergedStyle = mergeInstanceOverrideStyle(existing.style, filteredSet, masterBaseStyle);
      const nextStyle: Record<string, unknown> = { ...(mergedStyle ?? {}) };
      for (const key of action.remove ?? []) delete nextStyle[key];
      const nextEntry: NodeOverride = { ...existing };
      if (Object.keys(nextStyle).length > 0) nextEntry.style = nextStyle as NodeOverride["style"];
      else delete nextEntry.style;

      const newOverrides = { ...instanceNode.componentRef.overrides };
      if (!nextEntry.style && !nextEntry.content && !nextEntry.hidden) delete newOverrides[masterNodeId];
      else newOverrides[masterNodeId] = nextEntry;
      if (JSON.stringify(newOverrides) === JSON.stringify(instanceNode.componentRef.overrides)) return state;

      const base = action.skipHistory ? state : pushHistoryHelper(state, action.description ?? "Styled instance override");
      const newTree = updateNodeInTree(tree, instanceId, (n) => ({
        ...n,
        componentRef: { ...n.componentRef!, overrides: newOverrides },
      }));
      return {
        ...base,
        items: base.items.map((item) => (item.id === itemId ? { ...item, pageTree: newTree } : item)),
        updatedAt: now(),
      };
    }

    case "RESET_ALL_OVERRIDES": {
      const { itemId, nodeId } = action;
      const stateH = pushHistoryHelper(state, "Reset all overrides");

      const nextItems = stateH.items.map((item) => {
        if (item.id !== itemId || item.kind !== "artboard") return item;
        const nextPageTree = updateNodeInTree(item.pageTree as DesignNode, nodeId, (n) => ({
          ...n,
          componentRef: n.componentRef ? { ...n.componentRef, overrides: {} } : n.componentRef,
        }));
        if (nextPageTree === item.pageTree) return item;
        return { ...item, pageTree: nextPageTree };
      });

      return {
        ...stateH,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "DELETE_MASTER": {
      const { masterId } = action;
      const master = findMaster(state.components, masterId);
      if (!master || master.source === "builtin") return state;

      const stateH = pushHistoryHelper(state, "Delete component");

      const updatedItems = stateH.items.map((item) => {
        if (item.kind !== "artboard") return item;
        const tree = item.pageTree as DesignNode;
        let modified = false;
        let newTree = tree;

        walkDesignTree(tree, (node) => {
          if (node.componentRef?.masterId === masterId) {
            const baked = bakeInstance(node, master);
            newTree = replaceNodeInTree(newTree, node.id, baked);
            modified = true;
          }
        });

        if (modified) return { ...item, pageTree: newTree };
        return item;
      });

      return {
        ...stateH,
        items: updatedItems,
        components: stateH.components.filter((c) => c.id !== masterId),
        updatedAt: now(),
      };
    }

    case "RENAME_MASTER": {
      const { masterId, name } = action;
      const stateH = pushHistoryHelper(state, "Rename component");
      return {
        ...stateH,
        components: stateH.components.map((c) =>
          c.id === masterId ? { ...c, name, updatedAt: now() } : c
        ),
        updatedAt: now(),
      };
    }

    // ── Built-in Promotion (Track 3) ────────────────────────────────────

    case "PROMOTE_BUILTIN_TO_USER": {
      const { itemId, instanceNodeId } = action;

      // Validate targets before pushing history so invalid calls never leave a no-op entry
      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === itemId
      );
      if (!artboard) return state;

      const instanceNode = findDesignNodeById(
        artboard.pageTree as DesignNode,
        instanceNodeId
      );
      if (!instanceNode?.componentRef) return state;

      const builtinMaster = findMaster(state.components, instanceNode.componentRef.masterId);
      if (!builtinMaster) return state;

      const stateWithHistory = pushHistoryHelper(state, "Create editable copy");

      // Clone the built-in master tree with new IDs
      const { tree: userTree, idMap } = cloneDesignNodeWithIdMap(
        builtinMaster.tree,
        (originalId) => uid(originalId.split("-")[0] || "node")
      );

      const userMasterId = uid("comp");
      const timestamp = now();
      const userPresets = (builtinMaster.presets ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        tree: cloneDesignNodeWithIdMap(p.tree, (oldId) => {
          const mapped = idMap[oldId];
          if (!mapped) {
            return uid("node");
          }
          return mapped;
        }).tree,
      }));

      const userMaster: ComponentMaster = {
        id: userMasterId,
        name: `${builtinMaster.name} (Custom)`,
        category: builtinMaster.category,
        source: "user",
        tree: userTree,
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
        ...(userPresets.length > 0 ? { presets: userPresets } : {}),
      };

      // Re-key overrides using idMap
      const remappedOverrides: Record<string, import("./design-node").NodeOverride> = {};
      for (const [oldId, override] of Object.entries(instanceNode.componentRef.overrides)) {
        const newId = idMap[oldId];
        if (newId) remappedOverrides[newId] = override;
      }

      // Update instance node's componentRef to point to new user master
      const updatedItems = stateWithHistory.items.map((item) => {
        if (item.kind !== "artboard" || item.id !== itemId) return item;
        return {
          ...item,
          pageTree: updateNodeInTree(item.pageTree as DesignNode, instanceNodeId, (n) => {
            const prev = n.componentRef!;
            const nextRef: ComponentInstanceRef = {
              masterId: userMasterId,
              masterVersion: 1,
              overrides: remappedOverrides,
            };
            if (
              prev.presetId &&
              userMaster.presets?.some((p) => p.id === prev.presetId)
            ) {
              nextRef.presetId = prev.presetId;
            }
            return { ...n, componentRef: nextRef };
          }),
        };
      }) as CanvasItem[];

      // Add user master to components and enter master edit mode
      const updatedComponents = [...stateWithHistory.components, userMaster];
      const { inSessionHistory } = snapshotHistoryForMasterEdit(stateWithHistory.history);

      return {
        ...stateWithHistory,
        items: updatedItems,
        components: updatedComponents,
        history: inSessionHistory,
        masterEditSession: {
          masterId: userMasterId,
          snapshotTree: JSON.parse(JSON.stringify(userTree)),
          historyBoundaryIndex: stateWithHistory.history.cursor,
          dirty: false,
          returnTo: {
            itemId,
            instanceRootSourceId: instanceNodeId,
            preferredNodeId: stateWithHistory.selection.selectedNodeId,
          },
        },
        updatedAt: timestamp,
      };
    }

    // ── Master Edit Mode (Track 3) ──────────────────────────────────────

    case "ENTER_MASTER_EDIT": {
      const { masterId, returnTo: returnToArg } = action;
      if (state.masterEditSession) return state; // already editing

      const master = state.components.find((c) => c.id === masterId);
      if (!master) return state;

      // Save the full pre-session history (including any pending Redo tail) and isolate
      // in-session undo/redo so opening & closing master edit without changes preserves Redo.
      const { inSessionHistory } = snapshotHistoryForMasterEdit(state.history);

      return {
        ...state,
        history: inSessionHistory,
        masterEditSession: {
          masterId,
          snapshotTree: JSON.parse(JSON.stringify(master.tree)),
          historyBoundaryIndex: state.history.cursor,
          dirty: false,
          returnTo: returnToArg ?? null,
        },
      };
    }

    case "UPDATE_MASTER_NODE": {
      if (!state.masterEditSession || state.masterEditSession.masterId !== action.masterId) return state;

      const updatedComponents = state.components.map((c) => {
        if (c.id !== action.masterId) return c;
        const updatedTree = updateNodeInTree(c.tree, action.nodeId, (n) => ({
          ...n,
          ...action.changes,
        }));
        return { ...c, tree: updatedTree };
      });

      return {
        ...state,
        components: updatedComponents,
        masterEditSession: { ...state.masterEditSession, dirty: true },
      };
    }

    case "UPDATE_MASTER_NODE_STYLE": {
      if (!state.masterEditSession || state.masterEditSession.masterId !== action.masterId) return state;

      const updatedComponents = state.components.map((c) => {
        if (c.id !== action.masterId) return c;
        const updatedTree = updateNodeInTree(c.tree, action.nodeId, (n) =>
          applyNodeStylePatch(n, action.style, "desktop")
        );
        return { ...c, tree: updatedTree };
      });

      return {
        ...state,
        components: updatedComponents,
        masterEditSession: { ...state.masterEditSession, dirty: true },
      };
    }

    case "COMMIT_MASTER_EDIT": {
      if (!state.masterEditSession) return state;
      const session = state.masterEditSession;
      const savedHistory = restoreHistoryFromMasterEdit(state.history, session.historyBoundaryIndex);

      const currentMaster = state.components.find((c) => c.id === session.masterId);
      const hasTreeChange = Boolean(
        currentMaster &&
          stableSerialize(currentMaster.tree) !== stableSerialize(session.snapshotTree),
      );
      const committedSelection = session.returnTo
        ? selectionAfterMasterEdit(state, session.returnTo)
        : state.selection;

      if (!hasTreeChange) {
        return {
          ...state,
          activeInteractionState: "default",
          history: savedHistory,
          masterEditSession: null,
          selection: committedSelection,
        };
      }

      // Snapshot the pre-edit master tree onto the saved pre-session history stack so a single Undo
      // cleanly reverts the committed master edit, and pending outer Redo is cleared only now that
      // a real edit committed.
      const componentsBeforeCommit = state.components.map((c) =>
        c.id === session.masterId ? { ...c, tree: session.snapshotTree } : c
      );
      const historyAfterCommit = pushHistory(
        savedHistory,
        "Commit master edit",
        state.items,
        committedSelection,
        componentsBeforeCommit,
        undefined,
        state.variables,
      );

      const timestamp = now();
      const updatedComponents = state.components.map((c) => {
        if (c.id !== session.masterId) return c;
        return {
          ...c,
          version: c.version + 1,
          updatedAt: timestamp,
        };
      });

      return {
        ...state,
        activeInteractionState: "default",
        components: updatedComponents,
        history: historyAfterCommit,
        masterEditSession: null,
        selection: committedSelection,
        updatedAt: timestamp,
      };
    }

    case "CANCEL_MASTER_EDIT": {
      if (!state.masterEditSession) return state;
      const { masterId, snapshotTree, historyBoundaryIndex, returnTo } = state.masterEditSession;

      const restoredComponents = state.components.map((c) => {
        if (c.id !== masterId) return c;
        return { ...c, tree: snapshotTree };
      });

      // Restore the exact pre-session history stack (including any pending outer Redo entries)
      // while discarding all intermediate in-session master edits.
      const restoredHistory = restoreHistoryFromMasterEdit(state.history, historyBoundaryIndex);

      const nextState: CanvasReducerState = {
        ...state,
        activeInteractionState: "default",
        components: restoredComponents,
        history: restoredHistory,
        masterEditSession: null,
      };

      return {
        ...nextState,
        selection: returnTo ? selectionAfterMasterEdit(nextState, returnTo) : nextState.selection,
      };
    }

    // ── AI Preview ──────────────────────────────────────────────────────

    case "START_AI_PREVIEW": {
      return {
        ...state,
        aiPreview: {
          active: true,
          beforeItems: structuredClone(state.items),
          beforeSelection: { ...state.selection },
          prompt: action.prompt,
          targetNodeId: action.nodeId,
          timestamp: Date.now(),
        },
      };
    }

    case "ACCEPT_AI_PREVIEW": {
      return { ...state, aiPreview: null };
    }

    case "RESTORE_AI_PREVIEW": {
      if (!state.aiPreview) return state;
      return {
        ...state,
        items: state.aiPreview.beforeItems,
        selection: {
          ...state.aiPreview.beforeSelection,
          selectedNodeIds: state.aiPreview.beforeSelection.selectedNodeIds ?? [],
        },
        aiPreview: null,
        updatedAt: now(),
      };
    }

    // ── Persistence ───────────────────────────────────────────────────────

    case "LOAD_STATE": {
      return {
        ...action.state,
        activeInteractionState: "default",
        selection: {
          ...action.state.selection,
          selectedNodeIds: action.state.selection.selectedNodeIds ?? [],
        },
        aiPreview: null, // Never restore transient AI preview state
        history: createHistoryStack(50), // Reset history on load so Undo cannot revert to pre-load/pre-remote state
        masterEditSession: null, // Never restore transient master edit state
        variantPreview: null, // Never restore transient variant preview state
      };
    }

    case "APPLY_REMOTE_STATE": {
      // Remote SoT snapshot (agent or other tab).
      // With `rebase`, the remote change is applied to every undo snapshot, so Cmd+Z steps through
      // the designer's own edits and cannot restore pre-remote items over the new revision.
      // Without it there is nothing to rebase against, so undo is reset, as before.
      // An open variant comparison shows trees made before this remote change. Keep it open only
      // when the remote change left that artboard alone. Otherwise picking a variant would erase it.
      const variantItemId = state.variantPreview?.itemId;
      const untouchedByRemote = (itemId: string) => {
        const before = action.rebase?.baseItems.find((item) => item.id === itemId);
        const after = action.rebase?.remoteItems.find((item) => item.id === itemId);
        return !!before && !!after && stableSerialize(before) === stableSerialize(after);
      };
      const keepVariantPreview =
        variantItemId != null &&
        untouchedByRemote(variantItemId) &&
        action.state.items.some((item) => item.id === variantItemId);
      const nextState = action.rebase ? keepLocalViewState(action.state, state) : action.state;
      const nextHistory: CanvasHistoryStack = action.rebase
        ? rebaseHistoryStack(state.history, action.rebase)
        : createHistoryStack(50);
      if ("masterEditSavedHistory" in nextHistory) {
        delete nextHistory.masterEditSavedHistory;
      }
      return {
        ...nextState,
        activeInteractionState: action.rebase
          ? (state.activeInteractionState ?? "default")
          : "default",
        selection: {
          ...nextState.selection,
          selectedNodeIds: nextState.selection.selectedNodeIds ?? [],
        },
        aiPreview: null,
        history: nextHistory,
        masterEditSession: null,
        variantPreview: keepVariantPreview ? state.variantPreview : null,
      };
    }

    // ── Variant Comparison ──────────────────────────────────────────────────

    case "SET_VARIANT_PREVIEW": {
      return {
        ...state,
        variantPreview: {
          itemId: action.itemId,
          variants: action.variants,
          activeIndex: 0,
        },
        updatedAt: now(),
      };
    }

    case "SET_ACTIVE_VARIANT": {
      if (!state.variantPreview) return state;
      return {
        ...state,
        variantPreview: {
          ...state.variantPreview,
          activeIndex: action.index,
        },
      };
    }

    case "PICK_VARIANT": {
      if (!state.variantPreview) return state;
      const { itemId, variants } = state.variantPreview;
      const chosen = variants[action.variantIndex];
      if (!chosen) return state;
      const pickedArtboard = state.items.find((item) => item.id === itemId && item.kind === "artboard");
      const designSignals = pickedArtboard && pickedArtboard.kind === "artboard"
        ? queueSignal(state, {
            kind: "variant-pick",
            screenId: screenIdForArtboard(pickedArtboard, state.items),
            picked: chosen.label,
            rejected: variants.filter((_, index) => index !== action.variantIndex).map((variant) => variant.label),
          })
        : state.designSignals;

      return {
        ...state,
        designSignals,
        items: state.items.map((item) => {
          if (item.id !== itemId || item.kind !== "artboard") return item;
          // The picked variant is now what generation produced for this artboard.
          return item.generationBaseline
            ? { ...item, pageTree: chosen.tree, generationBaseline: buildGenerationBaseline(chosen.tree) }
            : { ...item, pageTree: chosen.tree };
        }),
        variantPreview: null,
        updatedAt: now(),
      };
    }

    case "SET_ACTIVE_BREAKPOINT": {
      return {
        ...state,
        activeBreakpoint: action.breakpoint,
        updatedAt: now(),
      };
    }

    case "SET_INTERACTION_STATE": {
      if ((state.activeInteractionState ?? "default") === action.state) return state;
      return {
        ...state,
        activeInteractionState: action.state,
      };
    }

    // ── Agent Direction Queue (MCP Handoff) ─────────────────────────────────

    case "ADD_AGENT_DIRECTION": {
      const existing = state.agentDirections ?? [];
      const deduped = existing.filter((entry) => entry.id !== action.direction.id);
      if (deduped.length === existing.length && !canQueueAgentDirection(existing)) return state;
      return {
        ...state,
        agentDirections: trimAgentDirectionHistory([action.direction, ...deduped]),
        prompt: action.clearPrompt ? { ...state.prompt, value: "" } : state.prompt,
        updatedAt: now(),
      };
    }

    case "UPDATE_AGENT_DIRECTION": {
      const existing = state.agentDirections ?? [];
      const idx = existing.findIndex((entry) => entry.id === action.directionId);
      if (idx === -1) return state;
      const timestamp = now();
      const updated = existing.map((entry) =>
        entry.id === action.directionId
          ? {
              ...entry,
              ...action.changes,
              updatedAt: timestamp,
            }
          : entry
      );
      return {
        ...state,
        agentDirections: trimAgentDirectionHistory(updated),
        updatedAt: timestamp,
      };
    }

    case "REMOVE_AGENT_DIRECTION": {
      const existing = state.agentDirections ?? [];
      const next = existing.filter((entry) => entry.id !== action.directionId);
      if (next.length === existing.length) return state;
      const { agentDirections: _prev, ...rest } = state;
      return {
        ...rest,
        ...(next.length > 0 ? { agentDirections: next } : {}),
        updatedAt: now(),
      };
    }

    case "CLEAR_RESOLVED_AGENT_DIRECTIONS": {
      const existing = state.agentDirections ?? [];
      const next = existing.filter((entry) => isOpenAgentDirection(entry));
      if (next.length === existing.length) return state;
      const { agentDirections: _prev, ...rest } = state;
      return {
        ...rest,
        ...(next.length > 0 ? { agentDirections: next } : {}),
        updatedAt: now(),
      };
    }

    case "APPEND_DIRECTION_MESSAGE": {
      const existing = state.agentDirections ?? [];
      const target = existing.find((entry) => entry.id === action.directionId);
      if (!target) return state;

      const sanitizedMsg = sanitizeDirectionMessage(action.message);
      if (!sanitizedMsg) return state;

      const existingMessages = target.messages ?? [];
      const alreadyExists = existingMessages.some((msg) => msg.id === sanitizedMsg.id);
      const nextMessages = alreadyExists
        ? existingMessages
        : [...existingMessages, sanitizedMsg].slice(-MAX_DIRECTION_MESSAGES);

      const mergeIdLists = (current: string[] | undefined, incoming: string[] | undefined) => {
        if (!incoming || incoming.length === 0) return current;
        const merged = Array.from(
          new Set([
            ...(current ?? []),
            ...incoming.map((id) => id.trim()).filter(Boolean),
          ]),
        ).slice(0, MAX_DIRECTION_LINKED_IDS);
        return merged.length > 0 ? merged : current;
      };

      const nextSketchIds = mergeIdLists(target.sketchItemIds, action.sketchItemIds);
      const nextRefIds = mergeIdLists(target.referenceItemIds, action.referenceItemIds);
      const nextStatus =
        action.status !== undefined && isValidAgentDirectionStatus(action.status)
          ? action.status
          : target.status;

      const unchanged =
        alreadyExists &&
        nextStatus === target.status &&
        stableSerialize(nextSketchIds ?? []) === stableSerialize(target.sketchItemIds ?? []) &&
        stableSerialize(nextRefIds ?? []) === stableSerialize(target.referenceItemIds ?? []);
      if (unchanged) return state;

      const timestamp = now();
      const updatedList = existing.map((entry) =>
        entry.id === action.directionId
          ? {
              ...entry,
              status: nextStatus,
              messages: nextMessages,
              ...(nextSketchIds && nextSketchIds.length > 0 ? { sketchItemIds: nextSketchIds } : {}),
              ...(nextRefIds && nextRefIds.length > 0 ? { referenceItemIds: nextRefIds } : {}),
              updatedAt: timestamp,
            }
          : entry,
      );
      const sanitizedList = sanitizeAgentDirections(updatedList);
      return {
        ...state,
        ...(sanitizedList ? { agentDirections: sanitizedList } : {}),
        updatedAt: timestamp,
      };
    }

    case "PICK_BRAINSTORM_OPTION": {
      const existing = state.agentDirections ?? [];
      const target = existing.find((entry) => entry.id === action.directionId);
      if (!target) return state;

      const messages = target.messages ?? [];
      const explicitOptionMessageId = action.optionMessageId?.trim();
      let pickedOption: NonNullable<DirectionMessage["options"]>[number] | undefined;
      let pickedOptionMessageId: string | undefined;

      if (explicitOptionMessageId) {
        const roundMessage = messages.find((msg) => msg.id === explicitOptionMessageId);
        const match = roundMessage?.options?.find((opt) => opt.id === action.optionId);
        if (roundMessage && match) {
          pickedOption = match;
          pickedOptionMessageId = roundMessage.id;
        }
      } else {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const msg = messages[i];
          const match = msg?.options?.find((opt) => opt.id === action.optionId);
          if (msg && match) {
            pickedOption = match;
            pickedOptionMessageId = msg.id;
            break;
          }
        }
      }
      if (!pickedOption || !pickedOptionMessageId) return state;

      const trimmedNote = action.note?.trim();
      const explicitMessageId = action.messageId?.trim();
      const alreadyLogged = Boolean(
        explicitMessageId && messages.some((msg) => msg.id === explicitMessageId),
      );
      const currentResolvedPick = resolvePickedBrainstormOption(target);
      if (
        target.status === "picked" &&
        currentResolvedPick?.option.id === pickedOption.id &&
        currentResolvedPick?.messageId === pickedOptionMessageId &&
        (!trimmedNote || alreadyLogged)
      ) {
        return state;
      }

      const timestamp = now();
      const confirmText = trimmedNote
        ? `Picked ${pickedOption.label} — ${pickedOption.title}. ${trimmedNote}`
        : `Picked ${pickedOption.label} — ${pickedOption.title}`;
      const confirmMsgId = explicitMessageId || uid("dmsg");
      const confirmMsg = sanitizeDirectionMessage({
        id: confirmMsgId,
        role: "user",
        text: confirmText,
        createdAt: timestamp,
      });
      const nextMessages =
        alreadyLogged || !confirmMsg
          ? messages
          : [...messages, confirmMsg].slice(-MAX_DIRECTION_MESSAGES);

      const updatedList = existing.map((entry) =>
        entry.id === action.directionId
          ? {
              ...entry,
              status: "picked" as const,
              pickedOptionId: pickedOption.id,
              pickedOptionMessageId,
              messages: nextMessages,
              updatedAt: timestamp,
            }
          : entry,
      );
      const sanitizedList = sanitizeAgentDirections(updatedList);
      return {
        ...state,
        ...(sanitizedList ? { agentDirections: sanitizedList } : {}),
        updatedAt: timestamp,
      };
    }

    case "CLEANUP_UNPICKED_OPTIONS": {
      const existing = state.agentDirections ?? [];
      const target = existing.find((entry) => entry.id === action.directionId);
      if (!target || !target.pickedOptionId) return state;

      const resolvedPick = resolvePickedBrainstormOption(target);
      if (!resolvedPick) return state;
      const { option: pickedOpt, options: roundOptions } = resolvedPick;

      const keptItemId = pickedOpt.artifactItemId ?? null;
      const removeSet = new Set<string>();
      for (const opt of roundOptions) {
        if (opt.id === pickedOpt.id) continue;
        if (opt.artifactItemId && opt.artifactItemId !== keptItemId) {
          removeSet.add(opt.artifactItemId);
        }
      }
      if (removeSet.size === 0) return state;

      const removed = state.items.filter((item) => removeSet.has(item.id));
      if (removed.length === 0) return state;

      const remaining = state.items.filter((item) => !removeSet.has(item.id));
      const nextItems = detachSketchesTargetingRemovedItems(remaining, removed);
      const clearNodes =
        state.selection.activeItemId !== null && removeSet.has(state.selection.activeItemId);

      return {
        ...state,
        items: nextItems,
        selection: {
          ...state.selection,
          selectedItemIds: state.selection.selectedItemIds.filter((id) => !removeSet.has(id)),
          activeItemId: clearNodes ? null : state.selection.activeItemId,
          selectedNodeId: clearNodes ? null : state.selection.selectedNodeId,
          selectedNodeIds: clearNodes ? [] : state.selection.selectedNodeIds,
        },
        updatedAt: now(),
      };
    }

    // ── Freehand Sketch & Redline Layers (Plan 035) ─────────────────────────

    case "ADD_SKETCH_STROKE": {
      const normalizedTargetId = action.targetItemId ?? null;
      const existingSketch = action.sketchId
        ? state.items.find(
            (item): item is SketchItem => item.kind === "sketch" && item.id === action.sketchId,
          )
        : undefined;

      let nextItems: CanvasItem[];
      if (existingSketch && (existingSketch.targetItemId ?? null) === normalizedTargetId) {
        const updated = appendStrokeToSketch(
          existingSketch,
          action.points,
          {
            id: action.strokeId,
            color: action.color,
            strokeWidth: action.strokeWidth,
            style: action.style,
            createdAt: Date.now(),
          },
          state.items,
        );
        if (updated === existingSketch) return state;
        nextItems = enforceCanvasSketchByteBudget(
          state.items.map((item) => (item.id === existingSketch.id ? updated : item)),
        );
      } else {
        const idTaken = Boolean(
          action.sketchId && state.items.some((item) => item.id === action.sketchId),
        );
        const created = createSketchItemFromStroke({
          id: !idTaken && action.sketchId ? action.sketchId : undefined,
          strokeId: action.strokeId,
          points: action.points,
          color: action.color,
          strokeWidth: action.strokeWidth,
          style: action.style,
          targetItemId: normalizedTargetId,
          name: action.name,
          createdAt: Date.now(),
          existingItems: state.items,
        });
        if (created.strokes.length === 0) return state;
        nextItems = enforceCanvasSketchByteBudget([...state.items, created]);
      }

      return {
        ...state,
        items: nextItems,
        updatedAt: now(),
      };
    }

    case "ERASE_SKETCH_STROKE": {
      const existing = state.items.find(
        (item): item is SketchItem => item.kind === "sketch" && item.id === action.sketchId,
      );
      if (!existing) return state;

      const nextStrokes = existing.strokes.filter((stroke) => stroke.id !== action.strokeId);
      if (nextStrokes.length === existing.strokes.length) return state;

      if (nextStrokes.length === 0) {
        const clearNodes = state.selection.activeItemId === action.sketchId;
        return {
          ...state,
          items: state.items.filter((item) => item.id !== action.sketchId),
          selection: {
            ...state.selection,
            selectedItemIds: state.selection.selectedItemIds.filter(
              (id) => id !== action.sketchId,
            ),
            activeItemId: clearNodes ? null : state.selection.activeItemId,
            selectedNodeId: clearNodes ? null : state.selection.selectedNodeId,
            selectedNodeIds: clearNodes ? [] : state.selection.selectedNodeIds,
          },
          updatedAt: now(),
        };
      }

      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.sketchId ? { ...existing, strokes: nextStrokes } : item,
        ),
        updatedAt: now(),
      };
    }

    case "UPDATE_SKETCH": {
      const existing = state.items.find(
        (item): item is SketchItem => item.kind === "sketch" && item.id === action.sketchId,
      );
      if (!existing) return state;

      let next: SketchItem = existing;
      if ("targetItemId" in action.patch) {
        const nextTargetId = action.patch.targetItemId ?? null;
        if (nextTargetId === null) {
          if (next.targetItemId) {
            const currentTarget = state.items.find(
              (item) => item.id === next.targetItemId && isValidSketchTarget(item),
            );
            next = currentTarget
              ? detachSketchFromTarget(next, currentTarget)
              : { ...next, targetItemId: null };
          }
        } else if (nextTargetId !== next.targetItemId) {
          const newTarget = state.items.find(
            (item) =>
              item.id === nextTargetId &&
              item.id !== next.id &&
              isValidSketchTarget(item),
          );
          if (newTarget) {
            const world = resolveSketchWorldRect(next, state.items);
            next = {
              ...next,
              x: world.x - newTarget.x,
              y: world.y - newTarget.y,
              targetItemId: newTarget.id,
            };
          }
        }
      }

      const { targetItemId: _handledTarget, ...restPatch } = action.patch;
      void _handledTarget;
      const updated = sanitizeSketchItem({
        ...next,
        ...restPatch,
      });

      return {
        ...state,
        items: state.items.map((item) => (item.id === action.sketchId ? updated : item)),
        updatedAt: now(),
      };
    }

    case "CLEAR_SKETCH": {
      const exists = state.items.some(
        (item) => item.kind === "sketch" && item.id === action.sketchId,
      );
      if (!exists) return state;

      const clearNodes = state.selection.activeItemId === action.sketchId;
      return {
        ...state,
        items: state.items.filter((item) => item.id !== action.sketchId),
        selection: {
          ...state.selection,
          selectedItemIds: state.selection.selectedItemIds.filter(
            (id) => id !== action.sketchId,
          ),
          activeItemId: clearNodes ? null : state.selection.activeItemId,
          selectedNodeId: clearNodes ? null : state.selection.selectedNodeId,
          selectedNodeIds: clearNodes ? [] : state.selection.selectedNodeIds,
        },
        updatedAt: now(),
      };
    }

    // ── Live Design Variables ───────────────────────────────────────────────

    case "SET_VARIABLE_STORE": {
      const sanitized = sanitizeDesignVariableStore(action.store);
      if (!sanitized) return state;
      return {
        ...state,
        variables: sanitized,
        updatedAt: now(),
      };
    }

    case "SET_ACTIVE_VARIABLE_MODE": {
      if (!state.variables) return state;
      const modeExists = state.variables.modes.some((m) => m.id === action.modeId);
      if (!modeExists || state.variables.activeModeId === action.modeId) return state;
      return {
        ...state,
        variables: {
          ...state.variables,
          activeModeId: action.modeId,
        },
        updatedAt: now(),
      };
    }

    case "UPSERT_DESIGN_VARIABLE": {
      const baseStore = state.variables ?? createDefaultVariableStore();
      const exists = baseStore.variables.some((v) => v.id === action.variable.id);
      const nextVariables = exists
        ? baseStore.variables.map((v) => (v.id === action.variable.id ? action.variable : v))
        : [...baseStore.variables, action.variable];
      const sanitized = sanitizeDesignVariableStore({
        ...baseStore,
        variables: nextVariables,
      });
      if (!sanitized) return state;
      return {
        ...state,
        variables: sanitized,
        updatedAt: now(),
      };
    }

    case "DELETE_DESIGN_VARIABLE": {
      if (!state.variables) return state;
      const nextVariables = state.variables.variables.filter((v) => v.id !== action.variableId);
      if (nextVariables.length === state.variables.variables.length) return state;
      return {
        ...state,
        variables: {
          ...state.variables,
          variables: nextVariables,
        },
        updatedAt: now(),
      };
    }

    default:
      return state;
  }
}

// ─── Derived Queries ─────────────────────────────────────────────────────────

export function canUndoState(state: CanvasReducerState): boolean {
  if (state.masterEditSession) {
    return state.history.cursor > state.masterEditSession.historyBoundaryIndex;
  }
  return historyCanUndo(state.history);
}

export function canRedoState(state: CanvasReducerState): boolean {
  return historyCanRedo(state.history);
}
