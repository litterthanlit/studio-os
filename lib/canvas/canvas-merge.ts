/**
 * Three-way merge of canvas states: per canvas item, and inside each item per
 * field and (via `getNodeTree` / `withUpdatedTree` and `mergeNodeTrees`) per
 * design node and property.
 *
 * `base` is the state last known to be in Convex, `local` is the editor's
 * state with unsaved edits, `remote` is the newer revision an agent wrote.
 * Changes only the designer made are kept, changes only the agent made are
 * taken, and when both changed the same property the agent's value stays and
 * the designer's version of that item is reported as a conflict so it can be
 * backed up.
 *
 * Also holds the provider's remote-apply decisions (`syncedBaseFromRemote`,
 * `decideRemoteApply`) and the conflict backup format, so the proof can test them.
 *
 * Pure: no React, no DOM. `mergeCanvasStates` does not mutate its inputs.
 */

import { hashCanvasPersistState, stableSerialize } from "./canvas-content-hash";
import { isValidRemoteCanvasState, normalizeRemoteCanvasState } from "./canvas-convex-sync";
import { getNodeTree, withUpdatedTree } from "./canvas-item-conversion";
import { findDesignNodeById } from "./design-node";
import { createEmptyCanvas, type CanvasItem, type UnifiedCanvasState } from "./unified-canvas-state";
import { mergeNodeTrees, mergeValue, type MergeCounters } from "@/lib/sync/node-merge";

export type CanvasMergeConflict = {
  itemId: string;
  kind: "both-edited" | "remote-deleted-local-edited";
  /** The designer's version of the item, kept so it can be backed up. */
  localItem: CanvasItem;
  /** Set when the item was merged inside and this many of the designer's changes lost to the agent's. */
  propertyConflicts?: number;
};

export type CanvasMergeResult = {
  state: UnifiedCanvasState;
  conflicts: CanvasMergeConflict[];
  /** Number of items whose local version was kept or added. */
  localChangesKept: number;
};

/** Item fields that belong to the design tree. They are merged node by node, not as item fields. */
const TREE_OWNED_KEYS: Record<string, string[]> = {
  artboard: ["pageTree", "compiledCode"],
  frame: ["name", "style", "children", "isGroup", "responsiveOverrides", "hidden", "componentRef"],
  text: ["name", "style", "content", "responsiveOverrides", "hidden"],
};

type Fields = Record<string, unknown>;

function withoutCompiledCode(item: CanvasItem): unknown {
  if (item.kind !== "artboard" || !("compiledCode" in item)) return item;
  const copy: Record<string, unknown> = { ...item };
  delete copy.compiledCode;
  return copy;
}

function sameItem(a: CanvasItem, b: CanvasItem): boolean {
  return a === b || stableSerialize(withoutCompiledCode(a)) === stableSerialize(withoutCompiledCode(b));
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableSerialize(a) === stableSerialize(b);
}

/**
 * Merge two versions of one item that both changed since `base`. Fields of the item are merged
 * one by one. The design tree is merged node by node. Returns null when that is not possible
 * (the kind changed, a tree is in the legacy format, or the node merge gave up).
 */
export function mergeItemContents(
  base: CanvasItem,
  local: CanvasItem,
  remote: CanvasItem,
): { item: CanvasItem; conflicts: number } | null {
  if (base.kind !== local.kind || local.kind !== remote.kind) return null;
  const counters: MergeCounters = { conflicts: 0, localKept: 0 };
  const treeKeys = TREE_OWNED_KEYS[remote.kind] ?? [];
  const b = base as unknown as Fields;
  const l = local as unknown as Fields;
  const r = remote as unknown as Fields;
  const shell: Fields = {};
  for (const key of new Set([...Object.keys(r), ...Object.keys(l)])) {
    if (treeKeys.includes(key)) {
      if (r[key] !== undefined) shell[key] = r[key];
      continue;
    }
    const value = mergeValue(b[key], l[key], r[key], 0, counters);
    if (value !== undefined) shell[key] = value;
  }
  const shellItem = shell as unknown as CanvasItem;
  if (treeKeys.length === 0) return { item: shellItem, conflicts: counters.conflicts };

  const baseTree = getNodeTree(base);
  const localTree = getNodeTree(local);
  const remoteTree = getNodeTree(remote);
  if (!baseTree || !localTree || !remoteTree) return null;
  const merged = mergeNodeTrees({ base: baseTree, local: localTree, remote: remoteTree });
  if (!merged) return null;
  return { item: withUpdatedTree(shellItem, merged.tree), conflicts: counters.conflicts + merged.conflicts };
}

export function mergeCanvasItems(args: {
  base: CanvasItem[];
  local: CanvasItem[];
  remote: CanvasItem[];
  /** "drop" is for undo snapshots (plan 022): an item the agent deleted stays deleted. Default "keep-local". */
  whenRemoteDeletedLocalEdited?: "keep-local" | "drop";
}): { items: CanvasItem[]; conflicts: CanvasMergeConflict[]; localChangesKept: number } {
  const B = new Map(args.base.map((item) => [item.id, item]));
  const L = new Map(args.local.map((item) => [item.id, item]));
  const R = new Map(args.remote.map((item) => [item.id, item]));
  const taken = new Map<string, CanvasItem>();
  const conflicts: CanvasMergeConflict[] = [];
  let localChangesKept = 0;

  for (const id of new Set([...R.keys(), ...L.keys()])) {
    const b = B.get(id);
    const l = L.get(id);
    const r = R.get(id);
    if (!l) {
      if (!r) continue;
      if (!b) taken.set(id, r); // the agent added it
      else if (sameItem(r, b)) localChangesKept += 1; // the designer deleted it, the agent left it alone
      else taken.set(id, r); // the designer deleted it, the agent changed it
      continue;
    }
    if (b && sameItem(l, b)) {
      if (r) taken.set(id, r); // only the agent may have changed it, or deleted it
      continue;
    }
    if (!b) {
      if (!r) {
        taken.set(id, l); // the designer added it
        localChangesKept += 1;
      } else {
        taken.set(id, r);
        if (!sameItem(l, r)) conflicts.push({ itemId: id, kind: "both-edited", localItem: l });
      }
      continue;
    }
    // From here: the item is in base and the designer changed it.
    if (!r) {
      conflicts.push({ itemId: id, kind: "remote-deleted-local-edited", localItem: l });
      if (args.whenRemoteDeletedLocalEdited !== "drop") {
        taken.set(id, l);
        localChangesKept += 1;
      }
      continue;
    }
    if (sameItem(r, b)) {
      taken.set(id, l);
      localChangesKept += 1;
      continue;
    }
    if (sameItem(r, l)) {
      taken.set(id, r);
      continue;
    }
    // Both changed it, differently. Merge inside the item.
    const merged = mergeItemContents(b, l, r);
    if (!merged) {
      taken.set(id, r);
      conflicts.push({ itemId: id, kind: "both-edited", localItem: l });
      continue;
    }
    taken.set(id, merged.item);
    if (!sameItem(merged.item, r)) localChangesKept += 1;
    if (merged.conflicts > 0) {
      conflicts.push({ itemId: id, kind: "both-edited", localItem: l, propertyConflicts: merged.conflicts });
    }
  }

  // Remote's order first, then what only the designer has, in the designer's order.
  const items: CanvasItem[] = [];
  for (const item of args.remote) {
    const kept = taken.get(item.id);
    if (kept) items.push(kept);
  }
  for (const item of args.local) {
    if (!R.has(item.id) && taken.has(item.id)) items.push(taken.get(item.id)!);
  }
  return { items, conflicts, localChangesKept };
}

/** The sentence the toast shows after a merge that had conflicts. Empty when there were none. */
export function describeMergeConflicts(conflicts: CanvasMergeConflict[]): string {
  if (conflicts.length === 0) return "";
  const backup = "Your version is backed up in this browser.";
  if (conflicts.every((conflict) => typeof conflict.propertyConflicts === "number")) {
    const total = conflicts.reduce((sum, conflict) => sum + (conflict.propertyConflicts ?? 0), 0);
    return `Agent changes applied. ${total} of your changes ${total === 1 ? "was" : "were"} replaced by the agent's. ${backup}`;
  }
  const count = conflicts.length;
  return `Agent changes applied. ${count} item${count === 1 ? "" : "s"} you were editing ${count === 1 ? "was" : "were"} also changed by the agent. ${backup}`;
}

export function mergeCanvasStates(args: {
  base: UnifiedCanvasState;
  local: UnifiedCanvasState;
  remote: UnifiedCanvasState;
}): CanvasMergeResult {
  const { base, local, remote } = args;
  const { items, conflicts, localChangesKept } = mergeCanvasItems({
    base: base.items,
    local: local.items,
    remote: remote.items,
  });

  const pick = <T>(baseValue: T, localValue: T, remoteValue: T): T =>
    !sameValue(localValue, baseValue) && sameValue(remoteValue, baseValue)
      ? localValue
      : remoteValue;

  const prompt: UnifiedCanvasState["prompt"] = {
    ...remote.prompt,
    value: pick(base.prompt.value, local.prompt.value, remote.prompt.value),
    siteType: pick(base.prompt.siteType, local.prompt.siteType, remote.prompt.siteType),
    history: pick(base.prompt.history, local.prompt.history, remote.prompt.history),
  };

  const selection = sanitizeSelection(local.selection, items);

  const state: UnifiedCanvasState = {
    ...remote,
    items,
    // The components array is compared as a whole: when both sides changed any component
    // master, the agent's whole array is taken and no conflict is reported.
    components: pick(base.components, local.components, remote.components),
    activeBreakpoint: pick(base.activeBreakpoint, local.activeBreakpoint, remote.activeBreakpoint),
    exportArtifact: pick(base.exportArtifact, local.exportArtifact, remote.exportArtifact),
    prompt,
    viewport: local.viewport,
    selection,
  };

  return { state, conflicts, localChangesKept };
}

/** Drop selection that points at items or nodes that no longer exist. */
export function sanitizeSelection(
  selection: UnifiedCanvasState["selection"],
  items: CanvasItem[],
): UnifiedCanvasState["selection"] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const activeItem = selection.activeItemId ? byId.get(selection.activeItemId) : undefined;
  const lostActiveItem = selection.activeItemId !== null && !activeItem;
  const tree = activeItem ? getNodeTree(activeItem) : null;
  // A node inside a component instance has the id "<instance id>::<master node id>".
  // Only the instance is in the stored tree, so look that up. With no tree to check, keep the id.
  const nodeExists = (nodeId: string) =>
    !tree || findDesignNodeById(tree, nodeId.split("::")[0] ?? nodeId) !== null;
  const selectedNodeIds = lostActiveItem ? [] : (selection.selectedNodeIds ?? []).filter(nodeExists);
  const primary = lostActiveItem ? null : selection.selectedNodeId;
  return {
    ...selection,
    selectedItemIds: selection.selectedItemIds.filter((id) => byId.has(id)),
    activeItemId: activeItem ? selection.activeItemId : null,
    // When the primary node is gone and others survive, the first survivor becomes the primary,
    // so the primary is always inside the list, as every reducer path keeps it.
    selectedNodeId: primary !== null && !nodeExists(primary) ? (selectedNodeIds[0] ?? null) : primary,
    selectedNodeIds,
  };
}

/** Put the designer's own view (camera, selection, prompt panel) onto a state that came from elsewhere. */
export function keepLocalViewState(next: UnifiedCanvasState, local: UnifiedCanvasState): UnifiedCanvasState {
  return {
    ...next,
    viewport: local.viewport,
    selection: sanitizeSelection(local.selection, next.items),
    prompt: { ...next.prompt, isOpen: local.prompt.isOpen, splitRatio: local.prompt.splitRatio },
  };
}

// ─── Provider decisions (pure, so the proof can test them) ──────────────────

/** The part of a Convex `canvasDocuments` row these decisions read. */
export type RemoteCanvasDocLike = { revision: number; state: unknown };

/**
 * What Convex holds after the initial reconcile: the base for later merges and the hash a
 * save compares against. Always from the remote document, never from the local cache (an
 * unsynced draft in the cache must stay dirty). `null` when Convex has no usable document.
 */
export function syncedBaseFromRemote(remoteDoc: RemoteCanvasDocLike | null | undefined): {
  syncedState: UnifiedCanvasState | null;
  syncedHash: string | null;
} {
  if (!remoteDoc || !isValidRemoteCanvasState(remoteDoc.state)) {
    return { syncedState: null, syncedHash: null };
  }
  const syncedState = normalizeRemoteCanvasState(remoteDoc.state);
  return { syncedState, syncedHash: hashCanvasPersistState(syncedState) };
}

/**
 * Refs and the on-load push after the initial reconcile.
 *
 * - `appliedRevision`: the reconcile's, passed through. When it has none and Convex has no
 *   document, 0: the seed save then sends `expectedRevision: 0`, which the server's insert
 *   ignores, but which conflicts if an agent created the document first (documents start at
 *   revision 1), so the seed never overwrites it. With a document and no revision, null.
 * - `pushOnLoad`: push the local cache on load only for an unsynced draft of a readable
 *   document, or to seed when there is no document at all. A document this client cannot
 *   read (unknown schema, unparsable state) is not overwritten on load.
 */
export function initialSyncDecision(args: {
  remoteDoc: RemoteCanvasDocLike | null;
  reconcile: { appliedRevision: number | null; pushLocalToRemote: boolean };
}): { appliedRevision: number | null; pushOnLoad: boolean } {
  const { remoteDoc, reconcile } = args;
  const appliedRevision = reconcile.appliedRevision ?? (remoteDoc ? null : 0);
  const unreadableDocument = remoteDoc != null && !isValidRemoteCanvasState(remoteDoc.state);
  return { appliedRevision, pushOnLoad: reconcile.pushLocalToRemote && !unreadableDocument };
}

export type RemoteApplyDecision =
  | { apply: false; reason: "no-document" | "not-newer" | "save-in-flight" | "master-edit" }
  | {
      apply: true;
      nextState: UnifiedCanvasState;
      conflicts: CanvasMergeConflict[];
      /** True when `nextState` still holds local changes that must be saved on top of the remote. */
      needsSave: boolean;
      remoteState: UnifiedCanvasState;
      remoteHash: string;
    };

/**
 * Whether to apply a remote revision now, and what to apply.
 *
 * - No state on the document: nothing to apply.
 * - Not newer than the revision already applied: nothing to apply (after a server conflict the
 *   reactive query may not have delivered the newer document yet).
 * - A save is on the wire: its own result path decides.
 * - A master edit is open: the reducer ignores a remote apply then, so wait for it to end.
 * - Otherwise apply. With local changes since `base` (the state in Convex), merge per item.
 *   `base === null` means Convex had no document: every local item counts as the designer's.
 */
export function decideRemoteApply(args: {
  remoteDoc: RemoteCanvasDocLike | null | undefined;
  appliedRevision: number | null;
  saveInFlight: boolean;
  masterEditOpen: boolean;
  localState: UnifiedCanvasState;
  base: UnifiedCanvasState | null;
  lastSavedHash: string | null;
}): RemoteApplyDecision {
  const { remoteDoc, appliedRevision, localState, base, lastSavedHash } = args;
  if (!remoteDoc?.state) return { apply: false, reason: "no-document" };
  if (appliedRevision != null && remoteDoc.revision <= appliedRevision) {
    return { apply: false, reason: "not-newer" };
  }
  if (args.saveInFlight) return { apply: false, reason: "save-in-flight" };
  if (args.masterEditOpen) return { apply: false, reason: "master-edit" };

  const remoteState = normalizeRemoteCanvasState(remoteDoc.state);
  const localDirty =
    lastSavedHash == null || hashCanvasPersistState(localState) !== lastSavedHash;

  let nextState = remoteState;
  let conflicts: CanvasMergeConflict[] = [];
  if (localDirty) {
    const merged = mergeCanvasStates({
      base: base ?? createEmptyCanvas(),
      local: localState,
      remote: remoteState,
    });
    nextState = merged.state;
    conflicts = merged.conflicts;
  }
  const remoteHash = hashCanvasPersistState(remoteState);
  const needsSave = hashCanvasPersistState(nextState) !== remoteHash;
  return { apply: true, nextState, conflicts, needsSave, remoteState, remoteHash };
}

// ─── Conflict backup ─────────────────────────────────────────────────────────

export const CONFLICT_BACKUP_KEEP = 20;

export type ConflictBackupEntry = {
  savedAt: number;
  remoteRevision: number;
  items: CanvasItem[];
};

/** A backup entry for the designer's versions of conflicting items, without `compiledCode`. */
export function conflictBackupEntry(
  remoteRevision: number,
  conflicts: CanvasMergeConflict[],
  savedAt: number,
): ConflictBackupEntry {
  const items = conflicts.map((conflict) => {
    const copy: Record<string, unknown> = { ...conflict.localItem };
    delete copy.compiledCode;
    return copy as CanvasItem;
  });
  return { savedAt, remoteRevision, items };
}

/**
 * The next stored backup value: previous entries plus `entry`, newest `keep` kept.
 * `previous` is the raw stored string. An unreadable value starts a new list; a single
 * entry object (the first format) becomes the first entry.
 */
export function nextConflictBackupValue(
  previous: string | null,
  entry: ConflictBackupEntry,
  keep = CONFLICT_BACKUP_KEEP,
): ConflictBackupEntry[] {
  let entries: ConflictBackupEntry[] = [];
  if (previous) {
    try {
      const parsed: unknown = JSON.parse(previous);
      const isEntry = (value: unknown): value is ConflictBackupEntry =>
        !!value &&
        typeof value === "object" &&
        Array.isArray((value as ConflictBackupEntry).items) &&
        typeof (value as ConflictBackupEntry).savedAt === "number";
      if (Array.isArray(parsed)) entries = parsed.filter(isEntry);
      else if (isEntry(parsed)) entries = [parsed];
    } catch {
      entries = [];
    }
  }
  return [...entries, entry].slice(-Math.max(1, keep));
}
