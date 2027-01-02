/**
 * V3 Undo/Redo History Engine — snapshot-based, pure functions.
 *
 * Each history entry stores the full `items` array and selection state
 * from before a mutation. On undo, the current state is swapped with
 * the snapshot; on redo, it swaps back.
 *
 * No React, no side effects, no localStorage. The canvas reducer calls these.
 *
 * ─── Coalescing rules (enforced by the canvas reducer, not here) ───
 * - Drag: one pushHistory() on pointer-up with the pre-drag snapshot
 * - Text/style edits: one pushHistory() on blur, Enter, or 400ms idle debounce
 * - AI actions: one pushHistory() per completed AI action
 * - Generation: one pushHistory() replacing the active site
 * - Pan, zoom, hover, selection changes, in-progress drag: NEVER push to history
 */

import { stableSerialize } from "./canvas-content-hash";
import { mergeCanvasItems, mergeDesignVariables, sanitizeSelection } from "./canvas-merge";
import type { CanvasItem, UnifiedCanvasState } from "./unified-canvas-state";
import type { ComponentMaster } from "./design-node";
import type { DesignVariableStore } from "./design-variables";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface HistoryEntry {
  description: string;
  stateBefore: CanvasItem[];
  selectionBefore: UnifiedCanvasState["selection"];
  componentsBefore: ComponentMaster[];  // NEW — Track 3
  variablesBefore?: DesignVariableStore;
  coalesceKey?: symbol;
}

export interface HistoryStack {
  entries: HistoryEntry[];
  cursor: number; // Points to the current position (-1 = no history)
  maxEntries: number; // Cap at 50 to avoid memory bloat
}

function cloneVariables(
  store: DesignVariableStore | undefined,
): DesignVariableStore | undefined {
  if (!store) return undefined;
  return {
    modes: store.modes.map((m) => ({ ...m })),
    activeModeId: store.activeModeId,
    variables: store.variables.map((v) => ({
      ...v,
      values: { ...v.values },
      ...(v.repoValues ? { repoValues: { ...v.repoValues } } : {}),
    })),
    ...(store.repoVariableIds ? { repoVariableIds: [...store.repoVariableIds] } : {}),
  };
}

// ─── Factory ─────────────────────────────────────────────────────────────────

export function createHistoryStack(max: number = 50): HistoryStack {
  return {
    entries: [],
    cursor: -1,
    maxEntries: max,
  };
}

// ─── Push ────────────────────────────────────────────────────────────────────

/**
 * Record a new history entry. Call this BEFORE applying the mutation,
 * passing the current (pre-mutation) items and selection.
 *
 * If the cursor is not at the end, future entries are truncated
 * (standard undo behavior — branching discards the redo stack).
 *
 * If the stack exceeds maxEntries, the oldest entry is dropped.
 */
export function pushHistory(
  stack: HistoryStack,
  description: string,
  itemsBefore: CanvasItem[],
  selectionBefore: UnifiedCanvasState["selection"],
  componentsBefore: ComponentMaster[] = [],
  coalesceKey?: symbol,
  variablesBefore?: DesignVariableStore,
): HistoryStack {
  // Only the current entry can absorb another edit in the same group.
  if (coalesceKey && !canRedo(stack) && stack.entries[stack.cursor]?.coalesceKey === coalesceKey) {
    return stack;
  }

  // Truncate any future entries beyond the cursor
  const entries = stack.entries.slice(0, stack.cursor + 1);

  // Add new entry
  entries.push({
    description,
    stateBefore: itemsBefore,
    selectionBefore,
    componentsBefore,
    ...(variablesBefore !== undefined ? { variablesBefore: cloneVariables(variablesBefore) } : {}),
    ...(coalesceKey && { coalesceKey }),
  });

  // Drop oldest if over the cap
  const overflow = entries.length - stack.maxEntries;
  if (overflow > 0) {
    entries.splice(0, overflow);
  }

  return {
    ...stack,
    entries,
    cursor: entries.length - 1,
  };
}

// ─── Undo ────────────────────────────────────────────────────────────────────

/**
 * Undo: restore the items/selection/variables from the entry at `cursor`, then
 * store the current state into that entry so redo can restore it.
 *
 * Returns null if there's nothing to undo.
 */
export function undo(
  stack: HistoryStack,
  currentItems: CanvasItem[],
  currentSelection: UnifiedCanvasState["selection"],
  currentComponents: ComponentMaster[] = [],
  currentVariables?: DesignVariableStore,
): {
  stack: HistoryStack;
  items: CanvasItem[];
  selection: UnifiedCanvasState["selection"];
  components: ComponentMaster[];
  restoredVariables: DesignVariableStore | undefined;
} | null {
  if (!canUndo(stack)) return null;

  const entry = stack.entries[stack.cursor];
  const restoredItems = entry.stateBefore;
  const restoredSelection = entry.selectionBefore;
  const restoredComponents = entry.componentsBefore;
  const restoredVariables = cloneVariables(entry.variablesBefore);

  // Overwrite the entry with the current state so redo can get back to it
  const updatedEntries = [...stack.entries];
  const swapped: HistoryEntry = {
    ...entry,
    stateBefore: currentItems,
    selectionBefore: currentSelection,
    componentsBefore: currentComponents,
  };
  if (currentVariables !== undefined) {
    swapped.variablesBefore = cloneVariables(currentVariables);
  } else {
    delete swapped.variablesBefore;
  }
  // Undo ends the group, even if the user immediately redoes it.
  delete swapped.coalesceKey;
  updatedEntries[stack.cursor] = swapped;

  return {
    stack: {
      ...stack,
      entries: updatedEntries,
      cursor: stack.cursor - 1,
    },
    items: restoredItems,
    selection: restoredSelection,
    components: restoredComponents,
    restoredVariables,
  };
}

// ─── Redo ────────────────────────────────────────────────────────────────────

/**
 * Redo: move cursor forward and restore the state stored there (which
 * was swapped in by the last undo). Store the current state back so
 * a subsequent undo can return to it.
 *
 * Returns null if there's nothing to redo.
 */
export function redo(
  stack: HistoryStack,
  currentItems: CanvasItem[],
  currentSelection: UnifiedCanvasState["selection"],
  currentComponents: ComponentMaster[] = [],
  currentVariables?: DesignVariableStore,
): {
  stack: HistoryStack;
  items: CanvasItem[];
  selection: UnifiedCanvasState["selection"];
  components: ComponentMaster[];
  restoredVariables: DesignVariableStore | undefined;
} | null {
  if (!canRedo(stack)) return null;

  const nextCursor = stack.cursor + 1;
  const entry = stack.entries[nextCursor];
  const restoredItems = entry.stateBefore;
  const restoredSelection = entry.selectionBefore;
  const restoredComponents = entry.componentsBefore;
  const restoredVariables = cloneVariables(entry.variablesBefore);

  // Swap: store current state into the entry so undo can get back to it
  const updatedEntries = [...stack.entries];
  const swapped: HistoryEntry = {
    ...entry,
    stateBefore: currentItems,
    selectionBefore: currentSelection,
    componentsBefore: currentComponents,
  };
  if (currentVariables !== undefined) {
    swapped.variablesBefore = cloneVariables(currentVariables);
  } else {
    delete swapped.variablesBefore;
  }
  updatedEntries[nextCursor] = swapped;

  return {
    stack: {
      ...stack,
      entries: updatedEntries,
      cursor: nextCursor,
    },
    items: restoredItems,
    selection: restoredSelection,
    components: restoredComponents,
    restoredVariables,
  };
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export function canUndo(stack: HistoryStack): boolean {
  return stack.cursor >= 0;
}

export function canRedo(stack: HistoryStack): boolean {
  return stack.cursor < stack.entries.length - 1;
}

// ─── Remote Rebase (Plan 022) ────────────────────────────────────────────────

/** What changed remotely: the last saved canvas the editor knew, and the canvas that replaced it. */
export interface RemoteRebase {
  baseItems: CanvasItem[];
  remoteItems: CanvasItem[];
  baseComponents: ComponentMaster[];
  remoteComponents: ComponentMaster[];
  baseVariables?: DesignVariableStore;
  remoteVariables?: DesignVariableStore;
}

/** The remote change on top of an older canvas. Where they disagree, the remote side wins, including deletions. */
export function rebaseItems(local: CanvasItem[], { baseItems, remoteItems }: Pick<RemoteRebase, "baseItems" | "remoteItems">) {
  return mergeCanvasItems({ base: baseItems, local, remote: remoteItems, whenRemoteDeletedLocalEdited: "drop" }).items;
}

/**
 * Apply a remote change to every undo/redo snapshot. Afterwards each snapshot contains the
 * remote change, so undo and redo step through the designer's own edits and can never bring
 * back a canvas from before the remote write. Where a snapshot and the remote change disagree,
 * the remote side wins, including deletions.
 */
export function rebaseHistoryStack(stack: HistoryStack, rebase: RemoteRebase): HistoryStack {
  const remoteChangedComponents =
    stableSerialize(rebase.remoteComponents) !== stableSerialize(rebase.baseComponents);
  const hasVariableRebase =
    rebase.baseVariables !== undefined || rebase.remoteVariables !== undefined;
  return {
    ...stack,
    entries: stack.entries.map((entry) => {
      const items = rebaseItems(entry.stateBefore, rebase);
      const nextEntry: HistoryEntry = {
        ...entry,
        stateBefore: items,
        selectionBefore: sanitizeSelection(entry.selectionBefore, items),
        // Remote wins: when the remote change touched the components, every snapshot takes them.
        componentsBefore: remoteChangedComponents ? rebase.remoteComponents : entry.componentsBefore,
      };
      if (hasVariableRebase || entry.variablesBefore !== undefined) {
        const mergedVariables = mergeDesignVariables(
          rebase.baseVariables,
          entry.variablesBefore,
          rebase.remoteVariables,
        ).variables;
        if (mergedVariables !== undefined) {
          nextEntry.variablesBefore = cloneVariables(mergedVariables);
        } else {
          delete nextEntry.variablesBefore;
        }
      }
      return nextEntry;
    }),
  };
}
