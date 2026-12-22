import type { DesignNode, DesignNodeContent, DesignNodeStyle } from "@/lib/canvas/design-node";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import { hasRichFormatting, sanitizeTextSpans, spansToPlainText } from "@/lib/canvas/rich-text";
import { overridePatch } from "@/lib/canvas/breakpoint-override";
import {
  INTERACTION_STATES,
  mergeInteractionStates,
  mergeInteractionStatesOverride,
  sanitizeInteractionStates,
} from "@/lib/canvas/interaction-states";
import { BREAKPOINT_WIDTHS, isDesignNodeTree } from "@/lib/canvas/compose";
import { exceedsMaxTreeDepth } from "@/lib/canvas/tree-depth";
import {
  sanitizeTreeStyles,
  sanitizeUserStyle,
  validateAndNormalizeDesignSectionTree,
  validateAndNormalizeDesignTree,
} from "@/lib/canvas/design-tree-validator";
import { getNodeTree, withUpdatedTree } from "@/lib/canvas/canvas-item-conversion";
import {
  trimDirectionMessages,
  canQueueAgentDirection,
  getRequestedVariation,
  isOpenAgentDirection,
  isValidAgentDirectionKind,
  isValidAgentDirectionStatus,
  MAX_AGENT_DIRECTIONS,
  MAX_AGENT_DIRECTION_LABEL_CHARS,
  MAX_AGENT_DIRECTION_NOTE_CHARS,
  MAX_AGENT_DIRECTION_PROMPT_CHARS,
  MAX_BRAINSTORM_OPTIONS,
  MAX_DIRECTION_LINKED_IDS,
  MAX_OPTION_SUMMARY_CHARS,
  MAX_OPTION_TITLE_CHARS,
  resolveBrainstormOptionRef,
  resolveBrainstormPickChange,
  resolvePickedBrainstormOption,
  sanitizeAgentDirections,
  sanitizeBrainstormOptionRef,
  sanitizeDirectionMessage,
} from "@/lib/canvas/agent-direction";
import { IDEA_COLUMN_GAP, placeRowUnder } from "@/lib/canvas/idea-tree";
import { getReferenceKind, sortReferencesByPriority } from "@/lib/canvas/reference-selection";
import {
  clampCodeContent,
  createCodeItem,
  createEmptyCanvas,
  getEffectiveReferenceWeight,
  isCodeItem,
  normalizeCodeLanguage,
  sanitizePreviewUrl,
  type AgentDirection,
  type AgentDirectionKind,
  type AgentDirectionStatus,
  type ArtboardItem,
  type BrainstormOption,
  type BrainstormOptionRef,
  type Breakpoint,
  type CanvasItem,
  type CodeItem,
  type CodeViewMode,
  type DirectionArtifactRef,
  type FrameItem,
  type NoteItem,
  type ReferenceItem,
  type SketchItem,
  type UnifiedCanvasState,
} from "@/lib/canvas/unified-canvas-state";
import {
  createSketchItemFromStroke,
  detachSketchesTargetingRemovedItems,
  enforceCanvasSketchByteBudget,
  isValidSketchTarget,
  resolveSketchWorldRect,
  sanitizeSketchItem,
} from "@/lib/canvas/sketch-path";
import { stripCanvasForPersistence } from "@/lib/canvas/canvas-convex-sync";

/**
 * Agent canvas operations. Apply through `applyCanvasDocumentWrite` in
 * `lib/canvas/canvas-document.ts` when the result will be saved — that
 * serializer is shared with the editor. Interactive UI edits use the reducer
 * and join the same persist path at `prepareCanvasDocumentSave`.
 */

export type AgentPaddingPatch =
  | {
      top?: number | null;
      right?: number | null;
      bottom?: number | null;
      left?: number | null;
    }
  | number
  | string
  | null;

export type AgentStylePatch = {
  [K in keyof DesignNodeStyle]?: K extends "padding"
    ? AgentPaddingPatch
    : DesignNodeStyle[K] | null;
} & Record<string, unknown>;

export type PresentVisualOptionInput = {
  id?: string;
  label?: string;
  title: string;
  summary: string;
  tradeoffs?: string;
  targetOutput?: "designnode" | "code-preview" | "both";
  tree?: unknown;
  breakpoint?: Breakpoint;
  code?: {
    language?: string;
    content: string;
    width?: number;
    height?: number;
    previewUrl?: string;
  };
};

export type PresentVisualOptionsResult = {
  directionId: string;
  optionMessageId: string;
  status: "options_ready";
  optionItems: Array<{
    optionId: string;
    label: string;
    title: string;
    itemId: string;
    kind: "artboard" | "code";
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
};

export type CanvasAgentOperation =
  | {
      type: "add_artboard";
      name: string;
      breakpoint: Breakpoint;
      tree: unknown;
      x?: number;
      y?: number;
      siteId?: string;
      screenRole?: string;
      screenPurpose?: string;
    }
  | {
      type: "replace_artboard_tree";
      artboardId: string;
      tree: unknown;
    }
  | {
      type: "add_reference";
      imageUrl: string;
      title?: string;
      source?: ReferenceItem["source"];
      referenceKind?: ReferenceItem["referenceKind"];
    }
  | {
      type: "add_code_item";
      name?: string;
      language?: string;
      content?: string;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      viewMode?: CodeViewMode;
      previewUrl?: string;
    }
  | {
      type: "patch_code";
      itemId: string;
      content?: string;
      language?: string;
      name?: string;
      viewMode?: CodeViewMode;
      previewUrl?: string | null;
      width?: number;
      height?: number;
    }
  | {
      type: "patch_node";
      itemId: string;
      nodeId: string;
      breakpoint?: Breakpoint;
      style?: AgentStylePatch;
      unsetStyleKeys?: string[];
      content?: Partial<DesignNodeContent>;
      name?: string;
      hidden?: { desktop?: boolean; mobile?: boolean } | null;
    }
  | {
      type: "insert_node";
      itemId: string;
      parentId: string;
      index?: number;
      node: unknown;
    }
  | {
      type: "delete_node";
      itemId: string;
      nodeId: string;
    }
  | {
      type: "move_node";
      itemId: string;
      nodeId: string;
      newParentId: string;
      index?: number;
    }
  | {
      type: "move_item";
      itemId: string;
      x: number;
      y: number;
    }
  | {
      type: "set_selection";
      activeItemId?: string | null;
      selectedNodeId?: string | null;
      selectedNodeIds?: string[];
    }
  | {
      type: "delete_item";
      itemId: string;
    }
  | {
      type: "rename_item";
      itemId: string;
      name: string;
    }
  | {
      type: "update_direction";
      directionId: string;
      status: AgentDirectionStatus;
      agentNote?: string | null;
      actorLabel?: string | null;
      pickedOptionId?: string | null;
      pickedOptionMessageId?: string | null;
      resolveComments?: boolean;
      reply?: {
        id?: string;
        text: string;
        understanding?: string | null;
        questions?: string[];
        artifacts?: DirectionArtifactRef[];
      };
    }
  | {
      type: "add_item";
      item:
        | {
            kind: "note";
            variant?: "sticky" | "comment";
            text: string;
            x: number;
            y: number;
            color?: string;
            author?: string;
            targetItemId?: string;
            targetNodeId?: string;
          }
        | {
            kind: "sketch";
            name?: string;
            label?: string;
            x?: number;
            y?: number;
            width?: number;
            height?: number;
            targetItemId?: string | null;
            stroke?: unknown;
            strokes?: unknown[];
            points?: Array<{ x: number; y: number }>;
            color?: string;
            strokeWidth?: number;
            style?: "pen" | "marker" | "highlighter";
          };
    }
  | {
      type: "present_visual_options";
      directionId?: string;
      prompt?: string;
      title?: string;
      understanding?: string;
      summary?: string;
      questions?: string[];
      actorLabel?: string;
      sketchItemIds?: string[];
      referenceItemIds?: string[];
      basedOn?: BrainstormOptionRef;
      options: PresentVisualOptionInput[];
    };

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function itemName(item: CanvasItem): string | null {
  if (
    item.kind === "artboard" ||
    item.kind === "frame" ||
    item.kind === "text" ||
    item.kind === "code" ||
    item.kind === "sketch"
  ) {
    return item.name;
  }
  if (item.kind === "note") return item.text.slice(0, 40) || null;
  if (item.kind === "reference") return item.title ?? null;
  return null;
}

function updateDesignNodeInTree(
  node: DesignNode,
  targetId: string,
  updater: (current: DesignNode) => DesignNode,
): DesignNode {
  if (node.id === targetId) return updater(node);
  if (!node.children?.length) return node;
  return {
    ...node,
    children: node.children.map((child) => updateDesignNodeInTree(child, targetId, updater)),
  };
}

function removeDesignNodeFromTree(
  node: DesignNode,
  targetId: string,
): { tree: DesignNode; removed: DesignNode | null } {
  if (!node.children?.length) return { tree: node, removed: null };
  const directIdx = node.children.findIndex((child) => child.id === targetId);
  if (directIdx !== -1) {
    const removed = node.children[directIdx]!;
    const nextChildren = [
      ...node.children.slice(0, directIdx),
      ...node.children.slice(directIdx + 1),
    ];
    return {
      tree: { ...node, children: nextChildren },
      removed,
    };
  }
  let removedNode: DesignNode | null = null;
  const nextChildren = node.children.map((child) => {
    if (removedNode) return child;
    const sub = removeDesignNodeFromTree(child, targetId);
    if (sub.removed) {
      removedNode = sub.removed;
      return sub.tree;
    }
    return child;
  });
  return removedNode
    ? { tree: { ...node, children: nextChildren }, removed: removedNode }
    : { tree: node, removed: null };
}

function collectDesignNodeIds(node: DesignNode, into = new Set<string>()): Set<string> {
  into.add(node.id);
  for (const child of node.children ?? []) {
    collectDesignNodeIds(child, into);
  }
  return into;
}

function deduplicateInsertedIds(
  node: DesignNode,
  existingIds: Set<string>,
  warnings: string[],
): DesignNode {
  let id = node.id;
  if (existingIds.has(id)) {
    const oldId = id;
    do {
      id = uid(node.type);
    } while (existingIds.has(id));
    warnings.push(`Renamed colliding node id "${oldId}" to "${id}"`);
  }
  existingIds.add(id);
  const children = node.children?.map((child) =>
    deduplicateInsertedIds(child, existingIds, warnings),
  );
  return {
    ...node,
    id,
    ...(children ? { children } : {}),
  };
}

const PADDING_SIDES = ["top", "right", "bottom", "left"] as const;

function applyAgentStylePatchToNode(
  current: DesignNode,
  rawStyle: Record<string, unknown> | undefined,
  unsetStyleKeys: string[] | undefined,
  breakpoint: Breakpoint,
): DesignNode {
  const hasPaddingKey =
    rawStyle !== undefined && Object.prototype.hasOwnProperty.call(rawStyle, "padding");
  const rawPadding = hasPaddingKey ? rawStyle.padding : undefined;
  const hasStatesKey =
    rawStyle !== undefined && Object.prototype.hasOwnProperty.call(rawStyle, "states");
  const rawStates = hasStatesKey ? rawStyle.states : undefined;

  const nonNullEntries: Record<string, unknown> = {};
  const nullKeys: string[] = [];
  if (rawStyle) {
    for (const [key, value] of Object.entries(rawStyle)) {
      if (key === "padding") continue;
      if (key === "states") {
        if (value === null) {
          nullKeys.push("states");
        }
        continue;
      }
      if (value === null) {
        nullKeys.push(key);
      } else if (value !== undefined) {
        nonNullEntries[key] = value;
      }
    }
  }
  const sanitizedNonNull = sanitizeUserStyle(
    nonNullEntries as Partial<DesignNodeStyle>,
  ) as Record<string, unknown>;

  let sanitizedStates: ReturnType<typeof sanitizeInteractionStates> = undefined;
  if (hasStatesKey && rawStates !== null && rawStates !== undefined) {
    if (rawStates && typeof rawStates === "object" && !Array.isArray(rawStates)) {
      const normalizedRawStates: Record<string, unknown> = {
        ...(rawStates as Record<string, unknown>),
      };
      for (const state of INTERACTION_STATES) {
        if (
          Object.prototype.hasOwnProperty.call(normalizedRawStates, state) &&
          normalizedRawStates[state] === null
        ) {
          normalizedRawStates[state] = {};
        }
      }
      sanitizedStates = sanitizeInteractionStates(normalizedRawStates, { isOverride: true });
    }
  }

  if (breakpoint === "desktop") {
    const nextStyle: Record<string, unknown> = {
      ...(current.style ?? {}),
      ...sanitizedNonNull,
    };
    for (const key of nullKeys) {
      delete nextStyle[key];
    }
    for (const key of unsetStyleKeys ?? []) {
      if (typeof key === "string") delete nextStyle[key];
    }
    if (
      hasStatesKey &&
      rawStates !== null &&
      !(unsetStyleKeys ?? []).includes("states") &&
      sanitizedStates !== undefined
    ) {
      const mergedStates = mergeInteractionStates(current.style?.states, sanitizedStates);
      if (mergedStates) {
        nextStyle.states = mergedStates;
      } else {
        delete nextStyle.states;
      }
    }
    if (hasPaddingKey && !(unsetStyleKeys ?? []).includes("padding")) {
      if (rawPadding === null) {
        delete nextStyle.padding;
      } else if (typeof rawPadding === "number" || typeof rawPadding === "string") {
        nextStyle.padding = rawPadding;
      } else if (rawPadding && typeof rawPadding === "object" && !Array.isArray(rawPadding)) {
        const padRecord = rawPadding as Record<string, unknown>;
        const existingDesktopPad = current.style?.padding as unknown;
        const mergedPad: Record<string, unknown> =
          typeof existingDesktopPad === "number"
            ? { top: existingDesktopPad, right: existingDesktopPad, bottom: existingDesktopPad, left: existingDesktopPad }
            : existingDesktopPad && typeof existingDesktopPad === "object" && !Array.isArray(existingDesktopPad)
              ? { ...(existingDesktopPad as Record<string, unknown>) }
              : {};
        for (const side of PADDING_SIDES) {
          if (Object.prototype.hasOwnProperty.call(padRecord, side)) {
            if (padRecord[side] === null || padRecord[side] === undefined) {
              delete mergedPad[side];
            } else {
              mergedPad[side] = padRecord[side];
            }
          }
        }
        if (Object.keys(mergedPad).length > 0) {
          nextStyle.padding = mergedPad;
        } else {
          delete nextStyle.padding;
        }
      }
    }
    return {
      ...current,
      style: nextStyle as DesignNodeStyle,
    };
  }

  // Mobile breakpoint: merge into responsiveOverrides.mobile using overridePatch for null clears
  const existingMobile: Record<string, unknown> = {
    ...(current.responsiveOverrides?.mobile ?? {}),
  };
  const patchForOverride: Record<string, unknown> = { ...sanitizedNonNull };
  for (const key of nullKeys) {
    patchForOverride[key] = undefined;
  }
  const { set, drop } = overridePatch(
    patchForOverride as Partial<DesignNodeStyle>,
    current.style,
  );
  Object.assign(existingMobile, set);
  for (const key of drop) {
    delete existingMobile[key];
  }

  if (
    hasStatesKey &&
    rawStates !== null &&
    !(unsetStyleKeys ?? []).includes("states") &&
    sanitizedStates !== undefined
  ) {
    const mergedMobileStates = mergeInteractionStatesOverride(
      current.responsiveOverrides?.mobile?.states,
      sanitizedStates,
      current.style?.states,
    );
    if (mergedMobileStates) {
      existingMobile.states = mergedMobileStates;
    } else {
      delete existingMobile.states;
    }
  }

  // Clear an inherited desktop gradient on mobile using the empty-stops sentinel
  // supported by designStyleToCSS, HTML export, and TSX export (`background-image: none`).
  if (nullKeys.includes("gradient")) {
    const desktopHasGradient =
      Boolean(current.style?.gradient) &&
      Array.isArray(current.style?.gradient?.stops) &&
      current.style.gradient.stops.length >= 2;
    if (desktopHasGradient) {
      existingMobile.gradient = { type: "linear", stops: [] };
    } else {
      delete existingMobile.gradient;
    }
  }

  // Clear an inherited desktop shader on mobile using a `null` tombstone
  // (matching OVERRIDE_CLEARED_VALUE.shader) and drop cleanly when desktop has no shader.
  if (nullKeys.includes("shader")) {
    if (current.style?.shader) {
      existingMobile.shader = null;
    } else {
      delete existingMobile.shader;
    }
  }

  if (hasPaddingKey) {
    const toPadObject = (val: unknown): Record<string, unknown> => {
      if (typeof val === "number" && Number.isFinite(val)) {
        return { top: val, right: val, bottom: val, left: val };
      }
      if (val && typeof val === "object" && !Array.isArray(val)) {
        return { ...(val as Record<string, unknown>) };
      }
      return {};
    };
    const desktopPadObj = toPadObject(current.style?.padding);
    if (rawPadding === null) {
      if (Object.keys(desktopPadObj).length > 0 || typeof current.style?.padding === "string") {
        existingMobile.padding = { top: 0, right: 0, bottom: 0, left: 0 };
      } else {
        delete existingMobile.padding;
      }
    } else if (typeof rawPadding === "number" || typeof rawPadding === "string") {
      existingMobile.padding = rawPadding;
    } else if (rawPadding && typeof rawPadding === "object" && !Array.isArray(rawPadding)) {
      const padRecord = rawPadding as Record<string, unknown>;
      const mergedPad =
        existingMobile.padding !== undefined
          ? toPadObject(existingMobile.padding)
          : { ...desktopPadObj };
      for (const side of PADDING_SIDES) {
        if (Object.prototype.hasOwnProperty.call(padRecord, side)) {
          if (padRecord[side] === null || padRecord[side] === undefined) {
            if (desktopPadObj[side] !== undefined) mergedPad[side] = 0;
            else delete mergedPad[side];
          } else {
            mergedPad[side] = padRecord[side];
          }
        }
      }
      if (Object.keys(mergedPad).length > 0) {
        existingMobile.padding = mergedPad;
      } else {
        delete existingMobile.padding;
      }
    }
  }

  for (const key of unsetStyleKeys ?? []) {
    if (typeof key === "string") {
      delete existingMobile[key];
    }
  }

  const nextOverrides: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>> = {
    ...(current.responsiveOverrides ?? {}),
  };
  if (Object.keys(existingMobile).length > 0) {
    nextOverrides.mobile = existingMobile as Partial<DesignNodeStyle>;
  } else {
    delete nextOverrides.mobile;
  }

  if (Object.keys(nextOverrides).length > 0) {
    return { ...current, responsiveOverrides: nextOverrides };
  }
  const { responsiveOverrides: _dropped, ...rest } = current;
  void _dropped;
  return rest;
}

function applyAgentHiddenPatch(
  current: DesignNode,
  hiddenPatch: { desktop?: boolean; mobile?: boolean } | null | undefined,
): DesignNode {
  if (hiddenPatch === undefined) return current;
  if (hiddenPatch === null) {
    const { hidden: _h, ...rest } = current;
    void _h;
    return rest;
  }
  const nextHidden: { desktop?: boolean; mobile?: boolean } = {
    ...(current.hidden ?? {}),
  };
  for (const bp of ["desktop", "mobile"] as const) {
    if (typeof hiddenPatch[bp] === "boolean") {
      if (hiddenPatch[bp]) nextHidden[bp] = true;
      else delete nextHidden[bp];
    }
  }
  if (Object.keys(nextHidden).length > 0) {
    return { ...current, hidden: nextHidden };
  }
  const { hidden: _h, ...rest } = current;
  void _h;
  return rest;
}

function validateItemTree(
  item: CanvasItem,
  tree: DesignNode,
): { ok: true; tree: DesignNode; warnings: string[] } | { ok: false; reason: string } {
  if (item.kind === "artboard") {
    const res = validateAndNormalizeDesignTree(tree);
    return res.ok ? { ok: true, tree: sanitizeTreeStyles(res.tree), warnings: res.warnings } : res;
  }
  if (item.kind === "frame") {
    const res = validateAndNormalizeDesignSectionTree(tree, { unwrapSingleChild: false });
    return res.ok ? { ok: true, tree: sanitizeTreeStyles(res.tree), warnings: res.warnings } : res;
  }
  if (item.kind === "text") {
    if (tree.type !== "text") {
      return { ok: false, reason: "text item must remain type text" };
    }
    const rootWrapId =
      tree.id === "__text_item_root__" ? "__text_item_root_alt__" : "__text_item_root__";
    const sectionWrapId =
      tree.id === "__text_item_section__" ? "__text_item_section_alt__" : "__text_item_section__";
    const wrapper = {
      id: rootWrapId,
      type: "frame",
      name: "TextItemRoot",
      style: { display: "flex", flexDirection: "column" },
      children: [
        {
          id: sectionWrapId,
          type: "frame",
          name: "TextItemSection",
          style: { display: "flex", flexDirection: "column" },
          children: [tree],
        },
      ],
    };
    const res = validateAndNormalizeDesignTree(wrapper);
    if (!res.ok) return res;
    const normalizedText = res.tree.children?.[0]?.children?.[0];
    if (!normalizedText || normalizedText.type !== "text") {
      return { ok: false, reason: res.warnings[0] ?? "text item failed validation" };
    }
    const prefixPattern = new RegExp(
      `${rootWrapId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.children\\[0\\]\\.children\\[0\\]`,
      "g",
    );
    const warnings = res.warnings.map((w) => w.replace(prefixPattern, tree.id));
    return { ok: true, tree: sanitizeTreeStyles(normalizedText), warnings };
  }
  return { ok: false, reason: `item kind ${item.kind} has no DesignNode tree` };
}

export function resolveInsertedNodeIds(
  writeResult: { applied: string[]; insertedNodeIds?: string[] },
  operations?: CanvasAgentOperation[],
): string[] {
  if (Array.isArray(writeResult.insertedNodeIds)) {
    return writeResult.insertedNodeIds;
  }
  const insertOps = (operations ?? []).filter(
    (op): op is Extract<CanvasAgentOperation, { type: "insert_node" }> => op.type === "insert_node",
  );
  let insertOpIdx = 0;
  return writeResult.applied
    .filter((entry) => entry.startsWith("insert_node:"))
    .map((entry) => {
      const op = insertOps[insertOpIdx++];
      if (op) {
        const prefix = `insert_node:${op.itemId}:`;
        if (entry.startsWith(prefix)) {
          return entry.slice(prefix.length);
        }
      }
      return entry.split(":").slice(2).join(":");
    })
    .filter(Boolean);
}

export function extractWriteFocusTarget(
  operations: CanvasAgentOperation[],
  applied: string[],
  insertedNodeIds?: string[],
): { itemId?: string | null; nodeId?: string | null; directionId?: string | null } {
  if (operations.length !== 1 || applied.length !== 1) return {};
  const op = operations[0];
  if (op.type === "patch_node" || op.type === "move_node") {
    return { itemId: op.itemId, nodeId: op.nodeId };
  }
  if (op.type === "delete_node") {
    return { itemId: op.itemId };
  }
  if (op.type === "set_selection") {
    return { itemId: op.activeItemId ?? null, nodeId: op.selectedNodeId ?? null };
  }
  if (op.type === "replace_artboard_tree") {
    return { itemId: op.artboardId };
  }
  if (op.type === "move_item" || op.type === "rename_item" || op.type === "patch_code") {
    return { itemId: op.itemId };
  }
  if (op.type === "update_direction") {
    return { directionId: op.directionId };
  }
  const appliedEntry = applied[0] ?? "";
  if (op.type === "present_visual_options" && appliedEntry.startsWith("present_visual_options:")) {
    const rest = appliedEntry.slice("present_visual_options:".length);
    const lastColon = rest.lastIndexOf(":");
    const directionId = lastColon > 0 ? rest.slice(0, lastColon) : rest;
    return directionId ? { directionId } : {};
  }
  if (op.type === "insert_node" && appliedEntry.startsWith("insert_node:")) {
    const prefix = `insert_node:${op.itemId}:`;
    const fallbackId = appliedEntry.startsWith(prefix)
      ? appliedEntry.slice(prefix.length)
      : appliedEntry.split(":").slice(2).join(":");
    const insertedNodeId = insertedNodeIds?.[0] ?? fallbackId;
    return { itemId: op.itemId, ...(insertedNodeId ? { nodeId: insertedNodeId } : {}) };
  }
  if (op.type === "add_artboard" && appliedEntry.startsWith("add_artboard:")) {
    return { itemId: appliedEntry.slice("add_artboard:".length) };
  }
  if (op.type === "add_code_item" && appliedEntry.startsWith("add_code_item:")) {
    return { itemId: appliedEntry.slice("add_code_item:".length) };
  }
  if (op.type === "add_item" && appliedEntry.startsWith("add_item:")) {
    return { itemId: appliedEntry.slice("add_item:".length) };
  }
  return {};
}

export function buildCanvasSummary(state: UnifiedCanvasState) {
  const artboards = state.items
    .filter((item): item is ArtboardItem => item.kind === "artboard")
    .map((artboard) => ({
      id: artboard.id,
      name: artboard.name,
      breakpoint: artboard.breakpoint,
      siteId: artboard.siteId,
      screenRole: artboard.screenRole ?? null,
      screenPurpose: artboard.screenPurpose ?? null,
      sectionNames: isDesignNodeTree(artboard.pageTree)
        ? (artboard.pageTree.children ?? []).map((child) => child.name || child.id)
        : [],
    }));

  const references = state.items
    .filter((item): item is ReferenceItem => item.kind === "reference")
    .map((reference) => ({
      id: reference.id,
      title: reference.title ?? null,
      imageUrl: reference.imageUrl.startsWith("data:") ? "[inline-image]" : reference.imageUrl,
      weight: reference.weight ?? "default",
      referenceKind: getReferenceKind(reference),
      ...(reference.annotation?.trim() ? { annotation: reference.annotation.trim() } : {}),
      ...(reference.roles && reference.roles.length > 0 ? { roles: reference.roles } : {}),
      ...(reference.regions && reference.regions.length > 0 ? { regionCount: reference.regions.length } : {}),
    }));

  const codeItems = state.items.filter(isCodeItem).map((item) => ({
    id: item.id,
    name: item.name,
    language: item.language,
    contentLength: item.content.length,
    ...(item.viewMode ? { viewMode: item.viewMode } : {}),
    ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}),
  }));

  const comments = state.items
    .filter(
      (item): item is NoteItem =>
        item.kind === "note" &&
        item.variant === "comment" &&
        !item.resolved &&
        item.text.trim().length > 0,
    )
    .map((comment) => ({
      id: comment.id,
      text: comment.text.trim(),
      x: comment.x,
      y: comment.y,
      ...(comment.author ? { author: comment.author } : {}),
      ...(comment.targetItemId ? { targetItemId: comment.targetItemId } : {}),
      ...(comment.replies && comment.replies.length > 0
        ? {
            replies: comment.replies.map((r) => ({
              author: r.author,
              text: r.text,
            })),
          }
        : {}),
    }));

  const items = state.items.map((item) => ({
    id: item.id,
    kind: item.kind,
    name: itemName(item),
    x: item.x,
    y: item.y,
  }));

  const pendingDirections = (state.agentDirections ?? [])
    .filter(isOpenAgentDirection)
    .map((direction) => {
      const lastMsg = direction.messages?.[direction.messages.length - 1];
      return {
        id: direction.id,
        prompt: direction.prompt,
        status: direction.status,
        createdAt: direction.createdAt,
        ...(direction.kind ? { kind: direction.kind } : {}),
        ...(direction.targetItemId ? { targetItemId: direction.targetItemId } : {}),
        ...(direction.targetNodeId ? { targetNodeId: direction.targetNodeId } : {}),
        ...(direction.targetName ? { targetName: direction.targetName } : {}),
        ...(direction.commentIds && direction.commentIds.length > 0
          ? { commentIds: direction.commentIds }
          : {}),
        ...(direction.sketchItemIds && direction.sketchItemIds.length > 0
          ? { sketchItemIds: direction.sketchItemIds }
          : {}),
        ...(direction.referenceItemIds && direction.referenceItemIds.length > 0
          ? { referenceItemIds: direction.referenceItemIds }
          : {}),
        ...(direction.pickedOptionId ? { pickedOptionId: direction.pickedOptionId } : {}),
        ...(direction.pickedOptionMessageId
          ? { pickedOptionMessageId: direction.pickedOptionMessageId }
          : {}),
        ...(direction.messages && direction.messages.length > 0
          ? {
              messageCount: direction.messages.length,
              latestMessage: lastMsg
                ? {
                    id: lastMsg.id,
                    role: lastMsg.role,
                    text: (lastMsg.text || lastMsg.understanding || "").slice(0, 240),
                    createdAt: lastMsg.createdAt,
                  }
                : null,
            }
          : {}),
        ...(direction.agentNote ? { agentNote: direction.agentNote } : {}),
      };
    });

  const sketches = state.items
    .filter((item): item is SketchItem => item.kind === "sketch")
    .map((sketch) => {
      const world = resolveSketchWorldRect(sketch, state.items);
      return {
        id: sketch.id,
        name: sketch.name,
        strokeCount: sketch.strokes.length,
        targetItemId: sketch.targetItemId ?? null,
        label: sketch.label?.trim() || null,
        visible: sketch.visible !== false,
        worldBounds: {
          x: world.x,
          y: world.y,
          width: world.width,
          height: world.height,
        },
      };
    });

  return {
    artboardCount: artboards.length,
    referenceCount: references.length,
    itemCount: items.length,
    items,
    artboards,
    references,
    codeItems,
    codeCount: codeItems.length,
    sketches,
    sketchCount: sketches.length,
    comments,
    openCommentCount: comments.length,
    pendingDirections,
    pendingDirectionCount: pendingDirections.length,
    selection: {
      activeItemId: state.selection.activeItemId,
      selectedNodeId: state.selection.selectedNodeId,
      selectedNodeIds: state.selection.selectedNodeIds ?? [],
      selectedItemIds: state.selection.selectedItemIds ?? [],
    },
    activeBreakpoint: state.activeBreakpoint,
    updatedAt: state.updatedAt,
  };
}

export function getCanvasDirections(
  state: UnifiedCanvasState,
  options?: { status?: AgentDirectionStatus | "open" | "all"; kind?: AgentDirectionKind },
) {
  const allDirections = state.agentDirections ?? [];
  const filterStatus = options?.status ?? "open";
  const filterKind =
    options?.kind && isValidAgentDirectionKind(options.kind) ? options.kind : undefined;
  const commentById = new Map(
    state.items
      .filter((item): item is NoteItem => item.kind === "note" && item.variant === "comment")
      .map((item) => [item.id, item]),
  );

  const counts = {
    pending: 0,
    inProgress: 0,
    optionsReady: 0,
    picked: 0,
    done: 0,
    dismissed: 0,
    open: 0,
    total: allDirections.length,
  };

  for (const d of allDirections) {
    if (d.status === "pending") {
      counts.pending += 1;
      counts.open += 1;
    } else if (d.status === "in_progress") {
      counts.inProgress += 1;
      counts.open += 1;
    } else if (d.status === "options_ready") {
      counts.optionsReady += 1;
      counts.open += 1;
    } else if (d.status === "picked") {
      counts.picked += 1;
      counts.open += 1;
    } else if (d.status === "done") {
      counts.done += 1;
    } else if (d.status === "dismissed") {
      counts.dismissed += 1;
    }
  }

  const filtered = allDirections.filter((d) => {
    if (filterKind) {
      const effectiveKind: AgentDirectionKind = d.kind ?? "direction";
      if (effectiveKind !== filterKind) return false;
    }
    if (filterStatus === "all") return true;
    if (filterStatus === "open") return isOpenAgentDirection(d);
    return d.status === filterStatus;
  });

  const directions = filtered.map((d) => {
    const linkedComments = (d.commentIds ?? [])
      .map((cid) => commentById.get(cid))
      .filter((c): c is NoteItem => Boolean(c))
      .map((c) => ({
        id: c.id,
        text: c.text.trim(),
        resolved: Boolean(c.resolved),
        ...(c.author ? { author: c.author } : {}),
        ...(c.targetItemId ? { targetItemId: c.targetItemId } : {}),
        ...(c.targetNodeId ? { targetNodeId: c.targetNodeId } : {}),
        ...(c.replies && c.replies.length > 0
          ? { replies: c.replies.map((r) => ({ author: r.author, text: r.text })) }
          : {}),
      }));

    const wanted = getRequestedVariation(d);
    return {
      ...d,
      ...(wanted
        ? {
            requestedVariation: {
              optionMessageId: wanted.messageId,
              optionId: wanted.option.id,
              label: wanted.option.label,
              title: wanted.option.title,
              itemId: wanted.option.artifactItemId ?? null,
            },
          }
        : {}),
      comments: linkedComments,
    };
  });

  return {
    filter: filterStatus,
    ...(filterKind ? { kind: filterKind } : {}),
    counts,
    directions,
  };
}

export function getCanvasCode(
  state: UnifiedCanvasState,
  itemId: string,
): CodeItem | null {
  const item = state.items.find((entry) => entry.id === itemId);
  if (!item || !isCodeItem(item)) return null;
  return item;
}

export const MAX_BATCH_NODE_READS = 32;

export type PrunedDesignNodeChild = {
  id: string;
  type: DesignNode["type"];
  name: string;
  childCount: number;
};

export type PrunedDesignNode = Omit<DesignNode, "children"> & {
  children?: Array<PrunedDesignNode | PrunedDesignNodeChild>;
  childCount?: number;
};

/**
 * Trim a DesignNode subtree to `maxDepth` levels (0 = node only with childCount,
 * 1 = node + shallow child stubs, etc.) to keep agent inspection payloads compact.
 */
export function pruneDesignNodeDepth(node: DesignNode, maxDepth: number): PrunedDesignNode {
  const depth = Math.max(0, Math.floor(maxDepth));
  const rawChildren = node.children ?? [];
  if (depth === 0) {
    const copy: PrunedDesignNode = { ...node };
    delete copy.children;
    return rawChildren.length > 0 ? { ...copy, childCount: rawChildren.length } : copy;
  }
  if (rawChildren.length === 0) return node;
  if (depth === 1) {
    return {
      ...node,
      children: rawChildren.map((child) => ({
        id: child.id,
        type: child.type,
        name: child.name,
        childCount: child.children?.length ?? 0,
      })),
    };
  }
  return {
    ...node,
    children: rawChildren.map((child) => pruneDesignNodeDepth(child, depth - 1)),
  };
}

export function getCanvasNode(
  state: UnifiedCanvasState,
  itemId: string,
  nodeId: string,
  maxDepth?: number,
): { item: { id: string; kind: CanvasItem["kind"]; name: string | null }; node: DesignNode | PrunedDesignNode } | null {
  const item = state.items.find((entry) => entry.id === itemId);
  if (!item) return null;
  const tree = getNodeTree(item);
  if (!tree) return null;
  const node = nodeId === item.id ? tree : findDesignNodeById(tree, nodeId);
  if (!node) return null;
  return {
    item: { id: item.id, kind: item.kind, name: itemName(item) },
    node: typeof maxDepth === "number" ? pruneDesignNodeDepth(node, maxDepth) : node,
  };
}

/**
 * Read up to 32 nodes from one canvas item in a single canvas load, optionally
 * pruned to `maxDepth`. Returns item-level or node-level recovery hints when missing.
 */
export function getCanvasNodes(
  state: UnifiedCanvasState,
  itemId: string,
  nodeIds: string[],
  maxDepth?: number,
):
  | {
      ok: true;
      item: { id: string; kind: CanvasItem["kind"]; name: string | null };
      nodes: Array<DesignNode | PrunedDesignNode>;
      missingNodeIds: string[];
    }
  | {
      ok: false;
      reason: "item_not_found" | "no_node_tree";
      availableItemIds: Array<{ id: string; kind: CanvasItem["kind"]; name: string | null }>;
    } {
  const item = state.items.find((entry) => entry.id === itemId);
  const availableItems = () =>
    state.items
      .filter((entry) => getNodeTree(entry) !== null)
      .slice(0, 20)
      .map((entry) => ({ id: entry.id, kind: entry.kind, name: itemName(entry) }));

  if (!item) {
    return { ok: false, reason: "item_not_found", availableItemIds: availableItems() };
  }
  const tree = getNodeTree(item);
  if (!tree) {
    return { ok: false, reason: "no_node_tree", availableItemIds: availableItems() };
  }

  const seen = new Set<string>();
  const nodes: Array<DesignNode | PrunedDesignNode> = [];
  const missingNodeIds: string[] = [];
  for (const rawId of nodeIds.slice(0, MAX_BATCH_NODE_READS)) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const found = id === item.id ? tree : findDesignNodeById(tree, id);
    if (!found) {
      missingNodeIds.push(id);
      continue;
    }
    nodes.push(typeof maxDepth === "number" ? pruneDesignNodeDepth(found, maxDepth) : found);
  }

  return {
    ok: true,
    item: { id: item.id, kind: item.kind, name: itemName(item) },
    nodes,
    missingNodeIds,
  };
}

/** Return top-level candidate node IDs for an item so agents can self-correct after a 404. */
export function listTopLevelNodeHints(
  state: UnifiedCanvasState,
  itemId: string,
  limit = 20,
): Array<{ id: string; type: DesignNode["type"]; name: string }> {
  const item = state.items.find((entry) => entry.id === itemId);
  const tree = item ? getNodeTree(item) : null;
  if (!tree) return [];
  return [
    { id: tree.id, type: tree.type, name: tree.name },
    ...(tree.children ?? []).slice(0, Math.max(0, limit - 1)).map((child) => ({
      id: child.id,
      type: child.type,
      name: child.name,
    })),
  ];
}

/** Match a single pick against the document accepted by the save, including unchanged retries. */
export function getSavedBrainstormPick(state: UnifiedCanvasState, operations: CanvasAgentOperation[]) {
  const [op] = operations;
  if (operations.length !== 1 || op?.type !== "update_direction" || op.status !== "picked" || !op.pickedOptionId) return null;
  const dir = state.agentDirections?.find((entry) => entry.id === op.directionId.trim());
  if (dir?.status !== "picked" || !dir.pickedOptionMessageId) return null;
  const match = resolvePickedBrainstormOption({
    messages: dir.messages,
    pickedOptionId: op.pickedOptionId.trim(),
    pickedOptionMessageId: op.pickedOptionMessageId,
  });
  if (!match || match.option.id !== dir.pickedOptionId || match.messageId !== dir.pickedOptionMessageId) return null;
  return { directionId: dir.id, pickedOptionMessageId: match.messageId, optionId: match.option.id };
}

export function applyCanvasAgentOperations(
  inputState: UnifiedCanvasState | null,
  operations: CanvasAgentOperation[],
): {
  state: UnifiedCanvasState;
  applied: string[];
  errors: string[];
  warnings: string[];
  insertedNodeId?: string;
  insertedNodeIds: string[];
  presentVisualOptionsResult?: PresentVisualOptionsResult;
} {
  const state = inputState ? structuredClone(inputState) : createEmptyCanvas();
  const applied: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const insertedNodeIds: string[] = [];
  let presentVisualOptionsResult: PresentVisualOptionsResult | undefined;

  for (const operation of operations) {
    if (operation.type === "add_artboard") {
      const validated = validateAndNormalizeDesignTree(operation.tree);
      if (!validated.ok) {
        errors.push(`add_artboard: ${validated.reason}`);
        continue;
      }
      if (validated.warnings.length > 0) {
        warnings.push(...validated.warnings);
      }
      const tree = sanitizeTreeStyles(validated.tree);

      const id = uid("artboard");
      const siteId = operation.siteId ?? uid("site");
      const breakpoint = operation.breakpoint;
      const width = BREAKPOINT_WIDTHS[breakpoint] ?? 1440;
      const maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
      const x = operation.x ?? 120 + state.items.filter((item) => item.kind === "artboard").length * 80;
      const y = operation.y ?? 120;

      const artboard: ArtboardItem = {
        id,
        kind: "artboard",
        x,
        y,
        width,
        height: 900,
        zIndex: maxZ + 1,
        locked: false,
        siteId,
        breakpoint,
        name: operation.name,
        pageTree: tree,
        ...(operation.screenRole ? { screenRole: operation.screenRole } : {}),
        ...(operation.screenPurpose ? { screenPurpose: operation.screenPurpose } : {}),
      };

      state.items.push(artboard);
      applied.push(`add_artboard:${id}`);
      continue;
    }

    if (operation.type === "replace_artboard_tree") {
      const artboard = state.items.find(
        (item): item is ArtboardItem =>
          item.kind === "artboard" && item.id === operation.artboardId,
      );
      if (!artboard) {
        errors.push(`replace_artboard_tree: artboard ${operation.artboardId} not found`);
        continue;
      }

      const validated = validateAndNormalizeDesignTree(operation.tree);
      if (!validated.ok) {
        errors.push(`replace_artboard_tree: ${validated.reason}`);
        continue;
      }
      if (validated.warnings.length > 0) {
        warnings.push(...validated.warnings);
      }
      const tree = sanitizeTreeStyles(validated.tree);

      artboard.pageTree = tree;
      applied.push(`replace_artboard_tree:${operation.artboardId}`);
      continue;
    }

    if (operation.type === "add_reference") {
      const { referenceKind } = operation;
      if (referenceKind !== undefined && referenceKind !== "inspiration" && referenceKind !== "current-screen") {
        errors.push("add_reference: referenceKind must be inspiration or current-screen");
        continue;
      }
      const maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
      const reference: ReferenceItem = {
        id: uid("reference"),
        kind: "reference",
        x: 40,
        y: 40 + state.items.filter((item) => item.kind === "reference").length * 24,
        width: 240,
        height: 160,
        zIndex: maxZ + 1,
        locked: false,
        imageUrl: operation.imageUrl,
        title: operation.title,
        source: operation.source ?? "url",
        ...(referenceKind ? { referenceKind } : {}),
      };
      state.items.push(reference);
      applied.push(`add_reference:${reference.id}`);
      continue;
    }

    if (operation.type === "add_code_item") {
      if (operation.x !== undefined && !Number.isFinite(operation.x)) {
        errors.push("add_code_item: x must be a finite number");
        continue;
      }
      if (operation.y !== undefined && !Number.isFinite(operation.y)) {
        errors.push("add_code_item: y must be a finite number");
        continue;
      }
      if (operation.width !== undefined && !Number.isFinite(operation.width)) {
        errors.push("add_code_item: width must be a finite number");
        continue;
      }
      if (operation.height !== undefined && !Number.isFinite(operation.height)) {
        errors.push("add_code_item: height must be a finite number");
        continue;
      }
      if (
        operation.previewUrl !== undefined &&
        operation.previewUrl.trim() !== "" &&
        !sanitizePreviewUrl(operation.previewUrl)
      ) {
        errors.push("add_code_item: previewUrl must be https:// or http://localhost");
        continue;
      }
      if (
        operation.viewMode !== undefined &&
        operation.viewMode !== "preview" &&
        operation.viewMode !== "code"
      ) {
        errors.push('add_code_item: viewMode must be "preview" or "code"');
        continue;
      }
      const code = createCodeItem({
        name: operation.name,
        language: operation.language,
        content: operation.content,
        x: operation.x,
        y: operation.y,
        width: operation.width,
        height: operation.height,
        viewMode: operation.viewMode,
        previewUrl: operation.previewUrl,
        existingItems: state.items,
      });
      state.items.push(code);
      applied.push(`add_code_item:${code.id}`);
      continue;
    }

    if (operation.type === "patch_code") {
      const item = state.items.find((entry) => entry.id === operation.itemId);
      if (!item) {
        errors.push(`patch_code: item ${operation.itemId} not found`);
        continue;
      }
      if (!isCodeItem(item)) {
        errors.push(`patch_code: item ${operation.itemId} is ${item.kind}, not code`);
        continue;
      }
      const hasContent = operation.content !== undefined;
      const hasLanguage = typeof operation.language === "string";
      const name = typeof operation.name === "string" ? operation.name.trim() : undefined;
      const hasViewMode = operation.viewMode !== undefined;
      const hasPreviewUrl = operation.previewUrl !== undefined;
      const hasWidth = operation.width !== undefined;
      const hasHeight = operation.height !== undefined;
      if (
        !hasContent &&
        !hasLanguage &&
        !name &&
        !hasViewMode &&
        !hasPreviewUrl &&
        !hasWidth &&
        !hasHeight
      ) {
        errors.push("patch_code: at least one field is required");
        continue;
      }
      if (hasWidth && !Number.isFinite(operation.width)) {
        errors.push("patch_code: width must be a finite number");
        continue;
      }
      if (hasHeight && !Number.isFinite(operation.height)) {
        errors.push("patch_code: height must be a finite number");
        continue;
      }
      if (
        hasViewMode &&
        operation.viewMode !== "preview" &&
        operation.viewMode !== "code"
      ) {
        errors.push('patch_code: viewMode must be "preview" or "code"');
        continue;
      }
      let nextPreviewUrl: string | undefined;
      if (operation.previewUrl !== undefined) {
        if (operation.previewUrl === null || operation.previewUrl.trim() === "") {
          nextPreviewUrl = undefined;
        } else {
          const sanitized = sanitizePreviewUrl(operation.previewUrl);
          if (!sanitized) {
            errors.push("patch_code: previewUrl must be https:// or http://localhost");
            continue;
          }
          nextPreviewUrl = sanitized;
        }
      }
      const next: CodeItem = { ...item };
      if (hasContent) next.content = clampCodeContent(operation.content);
      if (hasLanguage) next.language = normalizeCodeLanguage(operation.language);
      if (name) next.name = name;
      if (hasViewMode) next.viewMode = operation.viewMode;
      if (hasPreviewUrl) {
        if (nextPreviewUrl) next.previewUrl = nextPreviewUrl;
        else delete next.previewUrl;
      }
      if (hasWidth) next.width = Math.max(120, Math.round(operation.width!));
      if (hasHeight) next.height = Math.max(80, Math.round(operation.height!));
      const index = state.items.findIndex((entry) => entry.id === operation.itemId);
      state.items[index] = next;
      applied.push(`patch_code:${operation.itemId}`);
      continue;
    }

    if (operation.type === "patch_node") {
      if (
        operation.breakpoint !== undefined &&
        operation.breakpoint !== "desktop" &&
        operation.breakpoint !== "mobile"
      ) {
        errors.push('patch_node: breakpoint must be "desktop" or "mobile"');
        continue;
      }
      const breakpoint: Breakpoint = operation.breakpoint === "mobile" ? "mobile" : "desktop";

      const itemIndex = state.items.findIndex((item) => item.id === operation.itemId);
      if (itemIndex < 0) {
        errors.push(`patch_node: item ${operation.itemId} not found`);
        continue;
      }
      const item = state.items[itemIndex]!;
      const tree = getNodeTree(item);
      if (!tree) {
        errors.push(`patch_node: item ${operation.itemId} has no DesignNode tree`);
        continue;
      }
      const target = operation.nodeId === item.id ? tree : findDesignNodeById(tree, operation.nodeId);
      if (!target) {
        errors.push(`patch_node: node ${operation.nodeId} not found`);
        continue;
      }
      const hasStyle = Boolean(
        operation.style &&
          typeof operation.style === "object" &&
          !Array.isArray(operation.style) &&
          Object.keys(operation.style).length > 0,
      );
      const hasUnsetKeys = Boolean(
        Array.isArray(operation.unsetStyleKeys) && operation.unsetStyleKeys.length > 0,
      );
      const hasContent = Boolean(
        operation.content &&
          typeof operation.content === "object" &&
          !Array.isArray(operation.content) &&
          Object.keys(operation.content).length > 0,
      );
      const hasHidden =
        operation.hidden === null ||
        Boolean(
          operation.hidden &&
            typeof operation.hidden === "object" &&
            !Array.isArray(operation.hidden) &&
            ("desktop" in operation.hidden || "mobile" in operation.hidden),
        );
      const name = typeof operation.name === "string" ? operation.name.trim() : undefined;
      if (!hasStyle && !hasUnsetKeys && !hasContent && !hasHidden && !name) {
        errors.push("patch_node: style, unsetStyleKeys, content, hidden, or name is required");
        continue;
      }

      const nextTree = updateDesignNodeInTree(tree, target.id, (current) => {
        let nextContent: DesignNode["content"] | undefined = current.content;
        if (hasContent) {
          const merged: Record<string, unknown> = {
            ...(current.content ?? {}),
            ...operation.content,
          };
          const opContent = operation.content as Record<string, unknown>;
          if (current.type === "text") {
            if ("text" in opContent && !("richText" in opContent)) {
              if (
                typeof opContent.text === "string" &&
                current.content?.richText &&
                spansToPlainText(current.content.richText) !== opContent.text
              ) {
                delete merged.richText;
              }
            } else if ("richText" in opContent && !("text" in opContent)) {
              const sanitized = sanitizeTextSpans(opContent.richText);
              if (sanitized && hasRichFormatting(sanitized)) {
                merged.richText = sanitized;
                merged.text = spansToPlainText(sanitized);
              } else {
                delete merged.richText;
              }
            }
          }
          nextContent = merged as DesignNode["content"];
        }

        let updated: DesignNode = {
          ...current,
          ...(name ? { name } : {}),
          ...(hasContent ? { content: nextContent } : {}),
        };
        if (hasStyle || hasUnsetKeys) {
          updated = applyAgentStylePatchToNode(
            updated,
            hasStyle ? (operation.style as Record<string, unknown>) : undefined,
            hasUnsetKeys ? operation.unsetStyleKeys : undefined,
            breakpoint,
          );
        }
        if (hasHidden) {
          updated = applyAgentHiddenPatch(updated, operation.hidden);
        }
        return updated;
      });

      const validated = validateItemTree(item, nextTree);
      if (!validated.ok) {
        errors.push(`patch_node: ${validated.reason}`);
        continue;
      }
      if (validated.warnings.length > 0) {
        warnings.push(...validated.warnings);
      }

      state.items[itemIndex] = withUpdatedTree(item, validated.tree);
      applied.push(`patch_node:${operation.itemId}:${operation.nodeId}`);
      continue;
    }

    if (operation.type === "insert_node") {
      if (!operation.node || typeof operation.node !== "object" || Array.isArray(operation.node)) {
        errors.push("insert_node: node must be a DesignNode object");
        continue;
      }
      if (exceedsMaxTreeDepth(operation.node)) {
        errors.push("insert_node: node exceeds maximum nesting depth");
        continue;
      }
      if (
        operation.index !== undefined &&
        (!Number.isInteger(operation.index) || operation.index < 0)
      ) {
        errors.push("insert_node: index must be a non-negative integer");
        continue;
      }

      const itemIndex = state.items.findIndex((entry) => entry.id === operation.itemId);
      if (itemIndex < 0) {
        errors.push(`insert_node: item ${operation.itemId} not found`);
        continue;
      }
      const item = state.items[itemIndex]!;
      const tree = getNodeTree(item);
      if (!tree) {
        errors.push(`insert_node: item ${operation.itemId} has no DesignNode tree`);
        continue;
      }
      if (item.kind === "text") {
        errors.push(`insert_node: text item ${operation.itemId} cannot contain child nodes`);
        continue;
      }

      const parent = operation.parentId === item.id ? tree : findDesignNodeById(tree, operation.parentId);
      if (!parent) {
        errors.push(`insert_node: parent ${operation.parentId} not found`);
        continue;
      }
      if (parent.type !== "frame") {
        errors.push(
          `insert_node: parent ${operation.parentId} is type ${parent.type}; only frame nodes can have children`,
        );
        continue;
      }
      if (parent.componentRef) {
        errors.push(
          `insert_node: cannot insert children into component instance ${operation.parentId}`,
        );
        continue;
      }

      const insertIndex = Math.min(
        operation.index ?? (parent.children?.length ?? 0),
        parent.children?.length ?? 0,
      );
      const wrapper = {
        id: "__insert_root__",
        type: "frame",
        name: "InsertRoot",
        style: { display: "flex", flexDirection: "column" },
        children: [
          {
            id: "__insert_container__",
            type: "frame",
            name: "InsertContainer",
            style: { display: "flex", flexDirection: "column" },
            children: [structuredClone(operation.node)],
          },
        ],
      };
      const wrapperValidated = validateAndNormalizeDesignTree(wrapper);
      if (!wrapperValidated.ok) {
        errors.push(`insert_node: ${wrapperValidated.reason}`);
        continue;
      }
      const normalizedChild = wrapperValidated.tree.children?.[0]?.children?.[0];
      if (!normalizedChild) {
        const dropDetail = wrapperValidated.warnings[0] ?? "node failed validation";
        errors.push(`insert_node: ${dropDetail}`);
        continue;
      }

      const opWarnings = wrapperValidated.warnings.map((w) =>
        w.replace(
          /__insert_root__\.children\[0\]\.children\[0\]/g,
          `${parent.id}.children[${insertIndex}]`,
        ),
      );

      const existingIds = collectDesignNodeIds(tree);
      existingIds.add(item.id);
      const dedupedSubtree = sanitizeTreeStyles(
        deduplicateInsertedIds(normalizedChild, existingIds, opWarnings),
      );

      const nextTree = updateDesignNodeInTree(tree, parent.id, (current) => {
        const children = [...(current.children ?? [])];
        children.splice(insertIndex, 0, dedupedSubtree);
        return { ...current, children };
      });

      if (exceedsMaxTreeDepth(nextTree)) {
        errors.push("insert_node: resulting tree exceeds maximum nesting depth");
        continue;
      }

      const validated = validateItemTree(item, nextTree);
      if (!validated.ok) {
        errors.push(`insert_node: ${validated.reason}`);
        continue;
      }

      for (const w of [...opWarnings, ...validated.warnings]) {
        if (!warnings.includes(w)) warnings.push(w);
      }

      state.items[itemIndex] = withUpdatedTree(item, validated.tree);
      insertedNodeIds.push(dedupedSubtree.id);
      applied.push(`insert_node:${operation.itemId}:${dedupedSubtree.id}`);
      continue;
    }

    if (operation.type === "delete_node") {
      const itemIndex = state.items.findIndex((entry) => entry.id === operation.itemId);
      if (itemIndex < 0) {
        errors.push(`delete_node: item ${operation.itemId} not found`);
        continue;
      }
      const item = state.items[itemIndex]!;
      const tree = getNodeTree(item);
      if (!tree) {
        errors.push(`delete_node: item ${operation.itemId} has no DesignNode tree`);
        continue;
      }
      if (operation.nodeId === tree.id || operation.nodeId === item.id) {
        errors.push(
          `delete_node: cannot delete root node ${operation.nodeId} (use delete_item to remove the entire item)`,
        );
        continue;
      }

      const removal = removeDesignNodeFromTree(tree, operation.nodeId);
      if (!removal.removed) {
        errors.push(`delete_node: node ${operation.nodeId} not found`);
        continue;
      }

      const validated = validateItemTree(item, removal.tree);
      if (!validated.ok) {
        errors.push(`delete_node: ${validated.reason}`);
        continue;
      }
      if (validated.warnings.length > 0) {
        warnings.push(...validated.warnings);
      }

      const deletedIds = collectDesignNodeIds(removal.removed);
      if (state.selection.activeItemId === operation.itemId) {
        const nextSelectedIds = (state.selection.selectedNodeIds ?? []).filter(
          (id) => !deletedIds.has(id),
        );
        const nextSelectedId =
          state.selection.selectedNodeId && deletedIds.has(state.selection.selectedNodeId)
            ? (nextSelectedIds[0] ?? null)
            : state.selection.selectedNodeId;
        state.selection = {
          ...state.selection,
          selectedNodeId: nextSelectedId,
          selectedNodeIds: nextSelectedIds,
        };
      }

      state.items[itemIndex] = withUpdatedTree(item, validated.tree);
      applied.push(`delete_node:${operation.itemId}:${operation.nodeId}`);
      continue;
    }

    if (operation.type === "move_node") {
      if (
        operation.index !== undefined &&
        (!Number.isInteger(operation.index) || operation.index < 0)
      ) {
        errors.push("move_node: index must be a non-negative integer");
        continue;
      }
      const itemIndex = state.items.findIndex((entry) => entry.id === operation.itemId);
      if (itemIndex < 0) {
        errors.push(`move_node: item ${operation.itemId} not found`);
        continue;
      }
      const item = state.items[itemIndex]!;
      const tree = getNodeTree(item);
      if (!tree) {
        errors.push(`move_node: item ${operation.itemId} has no DesignNode tree`);
        continue;
      }
      if (operation.nodeId === tree.id || operation.nodeId === item.id) {
        errors.push(`move_node: cannot move root node ${operation.nodeId}`);
        continue;
      }

      const nodeToMove = findDesignNodeById(tree, operation.nodeId);
      if (!nodeToMove) {
        errors.push(`move_node: node ${operation.nodeId} not found`);
        continue;
      }

      const targetParent =
        operation.newParentId === item.id ? tree : findDesignNodeById(tree, operation.newParentId);
      if (!targetParent) {
        errors.push(`move_node: target parent ${operation.newParentId} not found`);
        continue;
      }
      if (targetParent.type !== "frame") {
        errors.push(
          `move_node: target parent ${operation.newParentId} is type ${targetParent.type}; only frame nodes can have children`,
        );
        continue;
      }
      if (targetParent.componentRef) {
        errors.push(
          `move_node: cannot move nodes into component instance ${operation.newParentId}`,
        );
        continue;
      }
      if (
        targetParent.id === nodeToMove.id ||
        findDesignNodeById(nodeToMove, targetParent.id) !== null
      ) {
        errors.push(
          `move_node: cannot move node ${operation.nodeId} into itself or its own descendant ${operation.newParentId}`,
        );
        continue;
      }

      const removal = removeDesignNodeFromTree(tree, nodeToMove.id);
      if (!removal.removed) {
        errors.push(`move_node: node ${operation.nodeId} not found`);
        continue;
      }

      const nextTree = updateDesignNodeInTree(removal.tree, targetParent.id, (current) => {
        const children = [...(current.children ?? [])];
        const insertIndex = Math.min(operation.index ?? children.length, children.length);
        children.splice(insertIndex, 0, removal.removed!);
        return { ...current, children };
      });

      if (exceedsMaxTreeDepth(nextTree)) {
        errors.push("move_node: resulting tree exceeds maximum nesting depth");
        continue;
      }

      const validated = validateItemTree(item, nextTree);
      if (!validated.ok) {
        errors.push(`move_node: ${validated.reason}`);
        continue;
      }
      if (validated.warnings.length > 0) {
        warnings.push(...validated.warnings);
      }

      state.items[itemIndex] = withUpdatedTree(item, validated.tree);
      applied.push(`move_node:${operation.itemId}:${operation.nodeId}`);
      continue;
    }

    if (operation.type === "move_item") {
      const item = state.items.find((entry) => entry.id === operation.itemId);
      if (!item) {
        errors.push(`move_item: item ${operation.itemId} not found`);
        continue;
      }
      if (!Number.isFinite(operation.x) || !Number.isFinite(operation.y)) {
        errors.push("move_item: x and y must be finite numbers");
        continue;
      }
      item.x = operation.x;
      item.y = operation.y;
      applied.push(`move_item:${operation.itemId}`);
      continue;
    }

    if (operation.type === "set_selection") {
      const activeItemId =
        operation.activeItemId === undefined
          ? state.selection.activeItemId
          : operation.activeItemId;
      if (activeItemId) {
        const item = state.items.find((entry) => entry.id === activeItemId);
        if (!item) {
          errors.push(`set_selection: item ${activeItemId} not found`);
          continue;
        }
        const selectedNodeId =
          operation.selectedNodeId === undefined
            ? state.selection.selectedNodeId
            : operation.selectedNodeId;
        if (selectedNodeId) {
          const tree = getNodeTree(item);
          const node =
            tree && (selectedNodeId === item.id ? tree : findDesignNodeById(tree, selectedNodeId));
          if (!node) {
            errors.push(`set_selection: node ${selectedNodeId} not found`);
            continue;
          }
        }
      }

      const selectedNodeId =
        operation.selectedNodeId === undefined
          ? state.selection.selectedNodeId
          : operation.selectedNodeId;
      const selectedNodeIds =
        operation.selectedNodeIds ??
        (selectedNodeId ? [selectedNodeId] : []);

      state.selection = {
        selectedItemIds: activeItemId ? [activeItemId] : [],
        activeItemId,
        selectedNodeId,
        selectedNodeIds,
      };
      applied.push("set_selection");
      continue;
    }

    if (operation.type === "delete_item") {
      const removed = state.items.find((item) => item.id === operation.itemId);
      if (!removed) {
        errors.push(`delete_item: item ${operation.itemId} not found`);
        continue;
      }
      const remaining = state.items.filter((item) => item.id !== operation.itemId);
      state.items = detachSketchesTargetingRemovedItems(remaining, [removed]);
      if (state.selection.activeItemId === operation.itemId) {
        state.selection = {
          selectedItemIds: [],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        };
      } else {
        state.selection = {
          ...state.selection,
          selectedItemIds: state.selection.selectedItemIds.filter((id) => id !== operation.itemId),
        };
      }
      applied.push(`delete_item:${operation.itemId}`);
      continue;
    }

    if (operation.type === "rename_item") {
      const name = operation.name.trim();
      if (!name) {
        errors.push("rename_item: name is required");
        continue;
      }
      const item = state.items.find((entry) => entry.id === operation.itemId);
      if (!item) {
        errors.push(`rename_item: item ${operation.itemId} not found`);
        continue;
      }
      if (item.kind === "artboard" || item.kind === "frame") {
        (item as ArtboardItem | FrameItem).name = name;
        applied.push(`rename_item:${operation.itemId}`);
        continue;
      }
      if (item.kind === "note") {
        (item as NoteItem).text = name;
        applied.push(`rename_item:${operation.itemId}`);
        continue;
      }
      if (item.kind === "code") {
        (item as CodeItem).name = name;
        applied.push(`rename_item:${operation.itemId}`);
        continue;
      }
      errors.push(`rename_item: cannot rename ${item.kind} items`);
      continue;
    }

    if (operation.type === "update_direction") {
      const directionId = typeof operation.directionId === "string" ? operation.directionId.trim() : "";
      if (!directionId) {
        errors.push("update_direction: directionId is required");
        continue;
      }
      if (!isValidAgentDirectionStatus(operation.status)) {
        errors.push(
          'update_direction: status must be "pending", "in_progress", "options_ready", "picked", "done", or "dismissed"',
        );
        continue;
      }
      const { agentNote, actorLabel, pickedOptionId, pickedOptionMessageId, resolveComments, reply } =
        operation;
      if (
        agentNote != null &&
        (typeof agentNote !== "string" || agentNote.trim().length > MAX_AGENT_DIRECTION_NOTE_CHARS)
      ) {
        errors.push(`update_direction: agentNote must be null or at most ${MAX_AGENT_DIRECTION_NOTE_CHARS} characters`);
        continue;
      }
      if (
        actorLabel != null &&
        (typeof actorLabel !== "string" || actorLabel.trim().length > MAX_AGENT_DIRECTION_LABEL_CHARS)
      ) {
        errors.push(`update_direction: actorLabel must be null or at most ${MAX_AGENT_DIRECTION_LABEL_CHARS} characters`);
        continue;
      }
      if (
        pickedOptionId !== undefined &&
        pickedOptionId !== null &&
        (typeof pickedOptionId !== "string" ||
          pickedOptionId.trim().length === 0 ||
          pickedOptionId.trim().length > MAX_AGENT_DIRECTION_LABEL_CHARS)
      ) {
        errors.push(
          `update_direction: pickedOptionId must be null or a non-empty string up to ${MAX_AGENT_DIRECTION_LABEL_CHARS} characters`,
        );
        continue;
      }
      if (
        pickedOptionMessageId !== undefined &&
        pickedOptionMessageId !== null &&
        (typeof pickedOptionMessageId !== "string" ||
          pickedOptionMessageId.trim().length === 0 ||
          pickedOptionMessageId.trim().length > MAX_AGENT_DIRECTION_LABEL_CHARS)
      ) {
        errors.push(
          `update_direction: pickedOptionMessageId must be null or a non-empty string up to ${MAX_AGENT_DIRECTION_LABEL_CHARS} characters`,
        );
        continue;
      }
      if (resolveComments !== undefined && typeof resolveComments !== "boolean") {
        errors.push("update_direction: resolveComments must be a boolean");
        continue;
      }
      if (reply !== undefined) {
        if (!reply || typeof reply !== "object" || Array.isArray(reply)) {
          errors.push("update_direction: reply must be an object");
          continue;
        }
        if (typeof reply.text !== "string" || reply.text.trim().length === 0) {
          errors.push("update_direction: reply.text must be a non-empty string");
          continue;
        }
        if (reply.id !== undefined && (typeof reply.id !== "string" || reply.id.trim().length === 0)) {
          errors.push("update_direction: reply.id must be a non-empty string when provided");
          continue;
        }
        if (
          reply.understanding !== undefined &&
          reply.understanding !== null &&
          typeof reply.understanding !== "string"
        ) {
          errors.push("update_direction: reply.understanding must be a string or null");
          continue;
        }
        if (reply.questions !== undefined && !Array.isArray(reply.questions)) {
          errors.push("update_direction: reply.questions must be an array");
          continue;
        }
        if (reply.artifacts !== undefined && !Array.isArray(reply.artifacts)) {
          errors.push("update_direction: reply.artifacts must be an array");
          continue;
        }
      }
      const list = state.agentDirections ?? [];
      const dirIdx = list.findIndex((entry) => entry.id === directionId);
      if (dirIdx < 0) {
        errors.push(`update_direction: direction ${directionId} not found`);
        continue;
      }

      const existing = list[dirIdx]!;
      const nextNote = agentNote === undefined ? existing.agentNote : agentNote?.trim() || null;
      const nextActor = actorLabel === undefined ? existing.actorLabel : actorLabel?.trim() || null;

      const pickChange = resolveBrainstormPickChange(existing, operation);
      if (!pickChange) {
        errors.push("update_direction: missing, invalid or ambiguous option. Supply pickedOptionId and its pickedOptionMessageId.");
        continue;
      }
      const { pickedOptionId: nextPickedOptionId, pickedOptionMessageId: nextPickedOptionMessageId } = {
        ...existing,
        ...pickChange,
      };

      let nextMessages = existing.messages;
      let appendedReply = false;
      if (reply !== undefined) {
        const replyId = reply.id?.trim() || uid("dmsg");
        const alreadyPresent = (existing.messages ?? []).some((msg) => msg.id === replyId);
        if (!alreadyPresent) {
          const sanitizedReply = sanitizeDirectionMessage({
            id: replyId,
            role: "agent",
            authorLabel: nextActor ?? existing.actorLabel ?? null,
            text: reply.text,
            ...(reply.understanding !== undefined ? { understanding: reply.understanding } : {}),
            ...(reply.questions !== undefined ? { questions: reply.questions } : {}),
            ...(reply.artifacts !== undefined ? { artifacts: reply.artifacts } : {}),
            createdAt: new Date().toISOString(),
          });
          if (!sanitizedReply) {
            errors.push("update_direction: reply payload failed sanitization");
            continue;
          }
          nextMessages = trimDirectionMessages([...(existing.messages ?? []), sanitizedReply], nextPickedOptionMessageId);
          appendedReply = true;
        }
      }

      if (operation.status === "picked" && !resolvePickedBrainstormOption({
        messages: nextMessages,
        pickedOptionId: nextPickedOptionId,
        pickedOptionMessageId: nextPickedOptionMessageId,
      })) {
        errors.push("update_direction: picked status requires a resolvable option and round");
        continue;
      }

      // The direction timestamp participates in the canvas hash.
      if (
        operation.status !== existing.status ||
        (nextNote ?? null) !== (existing.agentNote ?? null) ||
        (nextActor ?? null) !== (existing.actorLabel ?? null) ||
        (nextPickedOptionId ?? null) !== (existing.pickedOptionId ?? null) ||
        (nextPickedOptionMessageId ?? null) !== (existing.pickedOptionMessageId ?? null) ||
        appendedReply
      ) {
        list[dirIdx] = {
          ...existing,
          status: operation.status,
          updatedAt: new Date().toISOString(),
          ...(nextNote !== undefined ? { agentNote: nextNote } : {}),
          ...(nextActor !== undefined ? { actorLabel: nextActor } : {}),
          ...(nextPickedOptionId !== undefined ? { pickedOptionId: nextPickedOptionId } : {}),
          ...(nextPickedOptionMessageId !== undefined
            ? { pickedOptionMessageId: nextPickedOptionMessageId }
            : {}),
          ...(nextMessages && nextMessages.length > 0 ? { messages: nextMessages } : {}),
        };
      }

      if (resolveComments && existing.commentIds?.length) {
        const commentSet = new Set(existing.commentIds);
        state.items = state.items.map((entry) =>
          entry.kind === "note" && entry.variant === "comment" && !entry.resolved && commentSet.has(entry.id)
            ? { ...entry, resolved: true }
            : entry,
        );
      }

      applied.push(`update_direction:${directionId}:${operation.status}`);
      continue;
    }

    if (operation.type === "add_item") {
      const rawItem = operation.item;
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        errors.push("add_item: item object is required");
        continue;
      }
      if (rawItem.kind === "note") {
        const text = typeof rawItem.text === "string" ? rawItem.text.trim().slice(0, 2000) : "";
        if (!text) {
          errors.push("add_item: note text must be a non-empty string");
          continue;
        }
        if (!Number.isFinite(rawItem.x) || !Number.isFinite(rawItem.y)) {
          errors.push("add_item: note x and y must be finite numbers");
          continue;
        }
        const variant = rawItem.variant === "sticky" ? "sticky" : "comment";
        const isComment = variant === "comment";
        const maxZ = state.items.reduce((max, entry) => Math.max(max, entry.zIndex), 0);
        const color =
          typeof rawItem.color === "string" && /^#[0-9a-fA-F]{6}$/.test(rawItem.color.trim())
            ? rawItem.color.trim()
            : isComment
              ? "#4B57DB"
              : "#FDE68A";
        const targetItemId =
          typeof rawItem.targetItemId === "string" &&
          rawItem.targetItemId.trim() &&
          state.items.some((entry) => entry.id === rawItem.targetItemId!.trim())
            ? rawItem.targetItemId.trim()
            : undefined;
        const targetNodeId =
          targetItemId && typeof rawItem.targetNodeId === "string" && rawItem.targetNodeId.trim()
            ? rawItem.targetNodeId.trim().slice(0, 120)
            : undefined;
        const author =
          typeof rawItem.author === "string" && rawItem.author.trim()
            ? rawItem.author.trim().slice(0, 80)
            : "Designer";
        const noteId = uid(isComment ? "comment" : "note");
        const noteItem: NoteItem = {
          id: noteId,
          kind: "note",
          x: Math.round(rawItem.x),
          y: Math.round(rawItem.y),
          width: isComment ? 28 : 220,
          height: isComment ? 28 : 140,
          zIndex: maxZ + 1,
          locked: false,
          text,
          color,
          variant,
          ...(isComment
            ? {
                author,
                createdAt: Date.now(),
                replies: [],
              }
            : {}),
          ...(targetItemId ? { targetItemId } : {}),
          ...(targetNodeId ? { targetNodeId } : {}),
        };
        state.items.push(noteItem);
        applied.push(`add_item:${noteId}`);
        continue;
      }

      if (rawItem.kind === "sketch") {
        const targetIdCandidate =
          typeof rawItem.targetItemId === "string" && rawItem.targetItemId.trim()
            ? rawItem.targetItemId.trim()
            : null;
        const validTarget = targetIdCandidate
          ? state.items.find((entry) => entry.id === targetIdCandidate && isValidSketchTarget(entry))
          : undefined;
        const resolvedTargetId = validTarget ? validTarget.id : null;

        if (Array.isArray(rawItem.points) && rawItem.points.length > 0 && !rawItem.stroke && !rawItem.strokes) {
          const validPoints = rawItem.points.filter(
            (pt): pt is { x: number; y: number } =>
              Boolean(pt) &&
              typeof pt === "object" &&
              Number.isFinite(pt.x) &&
              Number.isFinite(pt.y),
          );
          if (validPoints.length === 0) {
            errors.push("add_item: sketch points must contain at least one finite { x, y } point");
            continue;
          }
          const created = createSketchItemFromStroke({
            points: validPoints,
            color: rawItem.color ?? "#DC2626",
            strokeWidth: rawItem.strokeWidth ?? 2.5,
            style: rawItem.style ?? "pen",
            targetItemId: resolvedTargetId,
            name: rawItem.name,
            label: rawItem.label,
            existingItems: state.items,
          });
          if (created.strokes.length === 0) {
            errors.push("add_item: sketch produced zero valid strokes");
            continue;
          }
          state.items = enforceCanvasSketchByteBudget([...state.items, created]);
          if (!state.items.some((entry) => entry.id === created.id)) {
            errors.push("add_item: sketch exceeded canvas sketch byte budget");
            continue;
          }
          applied.push(`add_item:${created.id}`);
          continue;
        }

        const rawStrokes = Array.isArray(rawItem.strokes)
          ? rawItem.strokes
          : rawItem.stroke !== undefined
            ? [rawItem.stroke]
            : [];
        if (rawStrokes.length === 0) {
          errors.push("add_item: sketch requires stroke, strokes, or points");
          continue;
        }
        const x = rawItem.x;
        const y = rawItem.y;
        if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
          errors.push("add_item: sketch x and y must be finite numbers");
          continue;
        }
        const width =
          typeof rawItem.width === "number" && Number.isFinite(rawItem.width)
            ? Math.max(24, rawItem.width)
            : 120;
        const height =
          typeof rawItem.height === "number" && Number.isFinite(rawItem.height)
            ? Math.max(24, rawItem.height)
            : 120;
        const maxZ = state.items.reduce((max, entry) => Math.max(max, entry.zIndex), 0);
        const sketchId = uid("sketch");
        const sanitized = sanitizeSketchItem({
          id: sketchId,
          kind: "sketch",
          x,
          y,
          width,
          height,
          zIndex: Math.max(maxZ, validTarget?.zIndex ?? 0) + 1,
          locked: false,
          name: typeof rawItem.name === "string" && rawItem.name.trim() ? rawItem.name.trim() : "Redline",
          ...(typeof rawItem.label === "string" && rawItem.label.trim() ? { label: rawItem.label.trim() } : {}),
          targetItemId: resolvedTargetId,
          visible: true,
          strokes: rawStrokes as SketchItem["strokes"],
        });
        if (sanitized.strokes.length === 0) {
          errors.push("add_item: sketch contained no valid strokes");
          continue;
        }
        state.items = enforceCanvasSketchByteBudget([...state.items, sanitized]);
        if (!state.items.some((entry) => entry.id === sanitized.id)) {
          errors.push("add_item: sketch exceeded canvas sketch byte budget");
          continue;
        }
        applied.push(`add_item:${sanitized.id}`);
        continue;
      }

      errors.push(`add_item: unsupported item kind "${String((rawItem as { kind?: unknown }).kind ?? "")}"`);
      continue;
    }

    if (operation.type === "present_visual_options") {
      // Validate everything upfront before mutating state so invalid payloads leave zero partial items.
      if (!Array.isArray(operation.options) || operation.options.length < 1 || operation.options.length > MAX_BRAINSTORM_OPTIONS) {
        errors.push(`present_visual_options: options must be an array of 1 to ${MAX_BRAINSTORM_OPTIONS} items`);
        continue;
      }

      const rawDirectionId = typeof operation.directionId === "string" ? operation.directionId.trim() : "";
      const existingList = state.agentDirections ?? [];
      let existingDirIdx = -1;
      let existingDir: AgentDirection | undefined;
      if (rawDirectionId) {
        existingDirIdx = existingList.findIndex((entry) => entry.id === rawDirectionId);
        if (existingDirIdx < 0) {
          errors.push(`present_visual_options: direction ${rawDirectionId} not found`);
          continue;
        }
        existingDir = existingList[existingDirIdx];
        if (existingDir && !isOpenAgentDirection(existingDir) && !canQueueAgentDirection(existingList)) {
          errors.push(
            `present_visual_options: maximum open directions (${MAX_AGENT_DIRECTIONS}) reached; resolve or dismiss an existing direction first`,
          );
          continue;
        }
      } else {
        const promptCandidate =
          (typeof operation.prompt === "string" ? operation.prompt.trim() : "") ||
          (typeof operation.title === "string" ? operation.title.trim() : "");
        if (!promptCandidate) {
          errors.push("present_visual_options: directionId or prompt/title is required");
          continue;
        }
        if (!canQueueAgentDirection(existingList)) {
          errors.push(
            `present_visual_options: maximum open directions (${MAX_AGENT_DIRECTIONS}) reached; resolve or dismiss an existing direction first`,
          );
          continue;
        }
      }

      if (
        operation.actorLabel !== undefined &&
        (typeof operation.actorLabel !== "string" || operation.actorLabel.trim().length > MAX_AGENT_DIRECTION_LABEL_CHARS)
      ) {
        errors.push(`present_visual_options: actorLabel must be at most ${MAX_AGENT_DIRECTION_LABEL_CHARS} characters`);
        continue;
      }
      if (operation.questions !== undefined && !Array.isArray(operation.questions)) {
        errors.push("present_visual_options: questions must be an array");
        continue;
      }
      if (operation.sketchItemIds !== undefined && !Array.isArray(operation.sketchItemIds)) {
        errors.push("present_visual_options: sketchItemIds must be an array");
        continue;
      }
      if (operation.referenceItemIds !== undefined && !Array.isArray(operation.referenceItemIds)) {
        errors.push("present_visual_options: referenceItemIds must be an array");
        continue;
      }

      const namedBasis = sanitizeBrainstormOptionRef(operation.basedOn);
      let basis: ReturnType<typeof getRequestedVariation> = null;
      if (existingDir && namedBasis) basis = resolveBrainstormOptionRef(existingDir, namedBasis);
      else if (existingDir && operation.basedOn === undefined) basis = getRequestedVariation(existingDir);
      if (operation.basedOn !== undefined && !basis) {
        errors.push("present_visual_options: basedOn must name an option in this direction by optionMessageId and optionId");
        continue;
      }

      type PreparedOption =
        | {
            kind: "artboard";
            optionId: string;
            label: string;
            title: string;
            summary: string;
            tradeoffs?: string;
            targetOutput: NonNullable<BrainstormOption["targetOutput"]>;
            breakpoint: Breakpoint;
            width: number;
            height: number;
            tree: DesignNode;
          }
        | {
            kind: "code";
            optionId: string;
            label: string;
            title: string;
            summary: string;
            tradeoffs?: string;
            targetOutput: NonNullable<BrainstormOption["targetOutput"]>;
            language: string;
            content: string;
            previewUrl?: string;
            width: number;
            height: number;
          };

      const prepared: PreparedOption[] = [];
      const batchWarnings: string[] = [];
      const seenOptionIds = new Set<string>();
      let validationError: string | null = null;

      for (let i = 0; i < operation.options.length; i += 1) {
        const rawOpt = operation.options[i];
        if (!rawOpt || typeof rawOpt !== "object" || Array.isArray(rawOpt)) {
          validationError = `present_visual_options: option[${i}] must be an object`;
          break;
        }
        const title =
          typeof rawOpt.title === "string"
            ? rawOpt.title.trim().slice(0, MAX_OPTION_TITLE_CHARS)
            : "";
        const summary =
          typeof rawOpt.summary === "string"
            ? rawOpt.summary.trim().slice(0, MAX_OPTION_SUMMARY_CHARS)
            : "";
        if (!title || !summary) {
          validationError = `present_visual_options: option[${i}] requires non-empty title and summary`;
          break;
        }

        const defaultLetter = String.fromCharCode(65 + i);
        const label =
          typeof rawOpt.label === "string" && rawOpt.label.trim()
            ? rawOpt.label.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
            : `Option ${defaultLetter}`;
        const optionId =
          typeof rawOpt.id === "string" && rawOpt.id.trim()
            ? rawOpt.id.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
            : uid(`opt-${defaultLetter.toLowerCase()}`);
        if (seenOptionIds.has(optionId)) {
          validationError = `present_visual_options: duplicate option id "${optionId}"`;
          break;
        }
        seenOptionIds.add(optionId);

        const tradeoffs =
          typeof rawOpt.tradeoffs === "string" && rawOpt.tradeoffs.trim()
            ? rawOpt.tradeoffs.trim().slice(0, MAX_OPTION_SUMMARY_CHARS)
            : undefined;
        const explicitTargetOutput =
          rawOpt.targetOutput === "designnode" ||
          rawOpt.targetOutput === "code-preview" ||
          rawOpt.targetOutput === "both"
            ? rawOpt.targetOutput
            : undefined;

        const hasTree = rawOpt.tree !== undefined;
        const hasCode = rawOpt.code !== undefined;
        if (!hasTree && !hasCode) {
          validationError = `present_visual_options: option[${i}] ("${title}") requires either tree or code`;
          break;
        }

        if (hasTree) {
          if (
            rawOpt.breakpoint !== undefined &&
            rawOpt.breakpoint !== "desktop" &&
            rawOpt.breakpoint !== "mobile"
          ) {
            validationError = `present_visual_options: option[${i}] breakpoint must be "desktop" or "mobile"`;
            break;
          }
          const validated = validateAndNormalizeDesignTree(rawOpt.tree);
          if (!validated.ok) {
            validationError = `present_visual_options: option[${i}] invalid tree: ${validated.reason}`;
            break;
          }
          if (validated.warnings.length > 0) {
            batchWarnings.push(...validated.warnings);
          }
          const breakpoint: Breakpoint = rawOpt.breakpoint === "mobile" ? "mobile" : "desktop";
          const width = breakpoint === "mobile" ? 390 : 1440;
          const height = 900;
          prepared.push({
            kind: "artboard",
            optionId,
            label,
            title,
            summary,
            ...(tradeoffs ? { tradeoffs } : {}),
            targetOutput: explicitTargetOutput ?? "designnode",
            breakpoint,
            width,
            height,
            tree: sanitizeTreeStyles(validated.tree),
          });
        } else {
          const code = rawOpt.code;
          if (!code || typeof code !== "object" || Array.isArray(code)) {
            validationError = `present_visual_options: option[${i}].code must be an object`;
            break;
          }
          const rawContent = typeof code.content === "string" ? code.content : "";
          const rawPreviewUrl = typeof code.previewUrl === "string" ? code.previewUrl.trim() : "";
          let cleanPreviewUrl: string | undefined;
          if (rawPreviewUrl) {
            cleanPreviewUrl = sanitizePreviewUrl(rawPreviewUrl);
            if (!cleanPreviewUrl) {
              validationError = `present_visual_options: option[${i}].code.previewUrl must be https:// or http://localhost`;
              break;
            }
          }
          if (!rawContent.trim() && !cleanPreviewUrl) {
            validationError = `present_visual_options: option[${i}].code requires non-empty content or a valid previewUrl`;
            break;
          }
          if (code.width !== undefined && !Number.isFinite(code.width)) {
            validationError = `present_visual_options: option[${i}].code.width must be a finite number`;
            break;
          }
          if (code.height !== undefined && !Number.isFinite(code.height)) {
            validationError = `present_visual_options: option[${i}].code.height must be a finite number`;
            break;
          }
          const width = Math.max(280, Math.min(1600, Math.round(code.width ?? 640)));
          const height = Math.max(220, Math.min(1200, Math.round(code.height ?? 460)));
          prepared.push({
            kind: "code",
            optionId,
            label,
            title,
            summary,
            ...(tradeoffs ? { tradeoffs } : {}),
            targetOutput: explicitTargetOutput ?? "code-preview",
            language: normalizeCodeLanguage(code.language ?? "html"),
            content: clampCodeContent(rawContent),
            ...(cleanPreviewUrl ? { previewUrl: cleanPreviewUrl } : {}),
            width,
            height,
          });
        }
      }

      if (validationError) {
        errors.push(validationError);
        continue;
      }

      // Compute clean side-by-side row anchor with zero overlap.
      const totalRowWidth =
        prepared.reduce((sum, opt) => sum + opt.width, 0) +
        IDEA_COLUMN_GAP * Math.max(0, prepared.length - 1);
      const maxRowHeight = prepared.reduce((max, opt) => Math.max(max, opt.height), 0);

      const mergedSketchIds = Array.from(
        new Set([
          ...(existingDir?.sketchItemIds ?? []),
          ...(operation.sketchItemIds ?? [])
            .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
            .map((id) => id.trim()),
        ]),
      ).slice(0, MAX_DIRECTION_LINKED_IDS);

      const mergedRefIds = Array.from(
        new Set([
          ...(existingDir?.referenceItemIds ?? []),
          ...(operation.referenceItemIds ?? [])
            .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
            .map((id) => id.trim()),
        ]),
      ).slice(0, MAX_DIRECTION_LINKED_IDS);

      const anchorSketch = mergedSketchIds[0]
        ? state.items.find(
            (item): item is SketchItem => item.kind === "sketch" && item.id === mergedSketchIds[0],
          )
        : undefined;

      const parentItemId = basis ? basis.option.artifactItemId : anchorSketch ? null : existingDir?.targetItemId;
      const parentItem = parentItemId ? state.items.find((item) => item.id === parentItemId) : undefined;

      let startX = 120;
      let startY = 120;
      if (parentItem) {
        const row = { width: totalRowWidth, height: maxRowHeight };
        ({ x: startX, y: startY } = placeRowUnder(parentItem, row, state.items, existingDir?.nextRowY));
      } else if (anchorSketch) {
        const sketchRect = resolveSketchWorldRect(anchorSketch, state.items);
        startX = Math.round(sketchRect.x + sketchRect.width + 120);
        startY = Math.round(sketchRect.y);
        const overlapsExisting = state.items.some((item) => {
          if (item.kind === "sketch") return false;
          return (
            startX < item.x + item.width &&
            startX + totalRowWidth > item.x &&
            startY < item.y + item.height &&
            startY + maxRowHeight > item.y
          );
        });
        if (overlapsExisting) {
          const maxNonSketchRight = state.items.reduce(
            (max, item) => (item.kind === "sketch" ? max : Math.max(max, item.x + item.width)),
            startX - 120,
          );
          startX = Math.round(maxNonSketchRight + 120);
        }
      } else if (state.items.length > 0) {
        let maxRight = 0;
        for (const item of state.items) {
          const right =
            item.kind === "sketch"
              ? (() => {
                  const rect = resolveSketchWorldRect(item, state.items);
                  return rect.x + rect.width;
                })()
              : item.x + item.width;
          if (right > maxRight) maxRight = right;
        }
        startX = Math.round(maxRight + 120);
        startY = 120;
      }

      // Stage the items until their owning message is valid.
      const stagedItems: CanvasItem[] = [];
      if (batchWarnings.length > 0) {
        warnings.push(...batchWarnings);
      }
      let maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
      let cursorX = startX;
      const optionItems: PresentVisualOptionsResult["optionItems"] = [];
      const brainstormOptions: BrainstormOption[] = [];
      const artifactRefs: DirectionArtifactRef[] = [];

      for (const opt of prepared) {
        const itemNameLabel = `${opt.label} · ${opt.title}`;
        maxZ += 1;
        let createdItemId: string;
        if (opt.kind === "artboard") {
          createdItemId = uid("artboard");
          const artboard: ArtboardItem = {
            id: createdItemId,
            kind: "artboard",
            x: cursorX,
            y: startY,
            width: opt.width,
            height: opt.height,
            zIndex: maxZ,
            locked: false,
            siteId: uid("site"),
            breakpoint: opt.breakpoint,
            name: itemNameLabel,
            pageTree: opt.tree,
          };
          stagedItems.push(artboard);
        } else {
          const codeItem = createCodeItem({
            name: itemNameLabel,
            language: opt.language,
            content: opt.content,
            x: cursorX,
            y: startY,
            width: opt.width,
            height: opt.height,
            zIndex: maxZ,
            viewMode: "preview",
            previewUrl: opt.previewUrl,
          });
          createdItemId = codeItem.id;
          stagedItems.push(codeItem);
        }

        optionItems.push({
          optionId: opt.optionId,
          label: opt.label,
          title: opt.title,
          itemId: createdItemId,
          kind: opt.kind,
          x: cursorX,
          y: startY,
          width: opt.width,
          height: opt.height,
        });
        brainstormOptions.push({
          id: opt.optionId,
          label: opt.label,
          title: opt.title,
          summary: opt.summary,
          ...(opt.tradeoffs ? { tradeoffs: opt.tradeoffs } : {}),
          targetOutput: opt.targetOutput,
          artifactItemId: createdItemId,
        });
        artifactRefs.push({
          itemId: createdItemId,
          kind: opt.kind,
          label: itemNameLabel,
        });

        cursorX += opt.width + IDEA_COLUMN_GAP;
      }

      const nowIso = new Date().toISOString();
      const actor =
        typeof operation.actorLabel === "string" && operation.actorLabel.trim()
          ? operation.actorLabel.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
          : existingDir?.actorLabel ?? null;
      const summaryText =
        (typeof operation.summary === "string" && operation.summary.trim()) ||
        `Presented ${brainstormOptions.length} visual option${brainstormOptions.length === 1 ? "" : "s"} on the canvas.`;
      const understandingText =
        typeof operation.understanding === "string" && operation.understanding.trim()
          ? operation.understanding.trim()
          : null;

      const agentMessage = sanitizeDirectionMessage({
        id: uid("dmsg"),
        role: "agent",
        authorLabel: actor,
        text: summaryText,
        ...(understandingText ? { understanding: understandingText } : {}),
        ...(operation.questions && operation.questions.length > 0 ? { questions: operation.questions } : {}),
        options: brainstormOptions,
        ...(basis ? { basedOn: { optionMessageId: basis.messageId, optionId: basis.option.id } } : {}),
        artifacts: artifactRefs,
        createdAt: nowIso,
      });

      if (agentMessage?.options?.length !== optionItems.length) {
        errors.push("present_visual_options: failed to construct the option round");
        continue;
      }
      state.items.push(...stagedItems);
      const resolvedDirectionId = existingDir ? existingDir.id : uid("dir");
      if (existingDir && existingDirIdx >= 0) {
        const nextMessages = trimDirectionMessages([...(existingDir.messages ?? []), agentMessage]);
        existingList[existingDirIdx] = {
          ...existingDir,
          kind: "brainstorm",
          status: "options_ready",
          pickedOptionId: null,
          pickedOptionMessageId: null,
          updatedAt: nowIso,
          ...(actor !== null ? { actorLabel: actor } : {}),
          ...(mergedSketchIds.length > 0 ? { sketchItemIds: mergedSketchIds } : {}),
          ...(mergedRefIds.length > 0 ? { referenceItemIds: mergedRefIds } : {}),
          messages: nextMessages,
        };
        state.agentDirections = sanitizeAgentDirections(existingList);
      } else {
        const promptText = (
          (typeof operation.prompt === "string" && operation.prompt.trim()) ||
          (typeof operation.title === "string" && operation.title.trim()) ||
          "Visual brainstorm"
        ).slice(0, MAX_AGENT_DIRECTION_PROMPT_CHARS);
        const newDirection: AgentDirection = {
          id: resolvedDirectionId,
          prompt: promptText,
          kind: "brainstorm",
          status: "options_ready",
          pickedOptionId: null,
          pickedOptionMessageId: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          ...(actor !== null ? { actorLabel: actor } : {}),
          ...(mergedSketchIds.length > 0 ? { sketchItemIds: mergedSketchIds } : {}),
          ...(mergedRefIds.length > 0 ? { referenceItemIds: mergedRefIds } : {}),
          messages: [agentMessage],
        };
        state.agentDirections = sanitizeAgentDirections([newDirection, ...existingList]);
      }

      presentVisualOptionsResult = {
        directionId: resolvedDirectionId,
        optionMessageId: agentMessage.id,
        status: "options_ready",
        optionItems,
      };
      applied.push(`present_visual_options:${resolvedDirectionId}:${optionItems.length}`);
      continue;
    }

    errors.push(`unknown operation: ${(operation as { type?: string }).type ?? "missing type"}`);
  }

  if (applied.length > 0) state.updatedAt = new Date().toISOString();
  return {
    state: stripCanvasForPersistence(state),
    applied,
    errors,
    warnings,
    ...(insertedNodeIds.length === 1 ? { insertedNodeId: insertedNodeIds[0] } : {}),
    insertedNodeIds,
    ...(presentVisualOptionsResult ? { presentVisualOptionsResult } : {}),
  };
}

export function getArtboardTree(state: UnifiedCanvasState, artboardId: string): DesignNode | null {
  const artboard = state.items.find(
    (item): item is ArtboardItem => item.kind === "artboard" && item.id === artboardId,
  );
  if (!artboard || !isDesignNodeTree(artboard.pageTree)) return null;
  return artboard.pageTree;
}

export function extractReferenceUrls(state: UnifiedCanvasState): string[] {
  const activeRefs = sortReferencesByPriority(
    state.items.filter(
      (item): item is ReferenceItem =>
        item.kind === "reference" &&
        Boolean(item.imageUrl?.trim()) &&
        getEffectiveReferenceWeight(item) !== "muted" &&
        !item.roles?.includes("ignore"),
    ),
    (ref) => ref,
    (ref) => getEffectiveReferenceWeight(ref),
  );
  return activeRefs.map((item) => item.imageUrl);
}
