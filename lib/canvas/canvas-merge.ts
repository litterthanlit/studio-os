/**
 * Three-way merge of canvas states at the level of canvas items.
 *
 * `base` is the state last known to be in Convex, `local` is the editor's
 * state with unsaved edits, `remote` is the newer revision an agent wrote.
 * Items only the designer changed are kept, items only the agent changed are
 * taken, and when both changed the same item the agent's version wins and the
 * designer's version is reported as a conflict so it can be backed up.
 *
 * Also holds the provider's remote-apply decisions (`syncedBaseFromRemote`,
 * `decideRemoteApply`) and the conflict backup format, so the proof can test them.
 *
 * Pure: no React, no DOM. `mergeCanvasStates` does not mutate its inputs.
 */

import { hashCanvasPersistState, stableSerialize } from "./canvas-content-hash";
import { isValidRemoteCanvasState, normalizeRemoteCanvasState } from "./canvas-convex-sync";
import { createEmptyCanvas, type CanvasItem, type UnifiedCanvasState } from "./unified-canvas-state";

export type CanvasMergeConflict = {
  itemId: string;
  kind: "both-edited" | "remote-deleted-local-edited";
  /** The designer's version of the item, kept so it can be backed up. */
  localItem: CanvasItem;
};

export type CanvasMergeResult = {
  state: UnifiedCanvasState;
  conflicts: CanvasMergeConflict[];
  /** Number of items whose local version was kept or added. */
  localChangesKept: number;
};

/** Serialise an item for comparison. `compiledCode` is ignored, as in the persist hash. */
function itemKey(item: CanvasItem | undefined): string {
  if (item === undefined) return "undefined";
  if (item.kind === "artboard" && "compiledCode" in item) {
    const rest: Record<string, unknown> = { ...item };
    delete rest.compiledCode;
    return stableSerialize(rest);
  }
  return stableSerialize(item);
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableSerialize(a) === stableSerialize(b);
}

function indexById(items: CanvasItem[]): Map<string, CanvasItem> {
  const map = new Map<string, CanvasItem>();
  for (const item of items) map.set(item.id, item);
  return map;
}

/** One row of the merge table for a single item id. */
function decideItem(
  id: string,
  B: CanvasItem | undefined,
  L: CanvasItem | undefined,
  R: CanvasItem | undefined,
): { decision: "remote" | "local" | "drop"; counted: boolean; conflict?: CanvasMergeConflict } {
  const b = itemKey(B);
  const l = itemKey(L);
  const r = itemKey(R);

  // Designer did not touch it: the agent's state wins (including deletion).
  if (l === b) {
    return { decision: R ? "remote" : "drop", counted: false };
  }

  if (B) {
    if (L) {
      if (r === b) return { decision: "local", counted: true };
      if (!R) {
        return {
          decision: "local",
          counted: true,
          conflict: { itemId: id, kind: "remote-deleted-local-edited", localItem: L },
        };
      }
      if (r === l) return { decision: "remote", counted: false };
      return {
        decision: "remote",
        counted: false,
        conflict: { itemId: id, kind: "both-edited", localItem: L },
      };
    }
    // Designer deleted it.
    if (r === b) return { decision: "drop", counted: true };
    // Agent edited it (keep the agent's version) or also deleted it (drop).
    return { decision: R ? "remote" : "drop", counted: false };
  }

  // Not in base, present locally: the designer added it.
  if (!L) return { decision: R ? "remote" : "drop", counted: false };
  if (!R) return { decision: "local", counted: true };
  if (r === l) return { decision: "remote", counted: false };
  return {
    decision: "remote",
    counted: false,
    conflict: { itemId: id, kind: "both-edited", localItem: L },
  };
}

export function mergeCanvasStates(args: {
  base: UnifiedCanvasState;
  local: UnifiedCanvasState;
  remote: UnifiedCanvasState;
}): CanvasMergeResult {
  const { base, local, remote } = args;

  const baseItems = indexById(base.items);
  const localItems = indexById(local.items);
  const remoteItems = indexById(remote.items);

  const conflicts: CanvasMergeConflict[] = [];
  let localChangesKept = 0;
  const chosen = new Map<string, CanvasItem>();

  const allIds: string[] = [];
  const seen = new Set<string>();
  for (const list of [remote.items, local.items, base.items]) {
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      allIds.push(item.id);
    }
  }

  for (const id of allIds) {
    const L = localItems.get(id);
    const R = remoteItems.get(id);
    const outcome = decideItem(id, baseItems.get(id), L, R);
    if (outcome.counted) localChangesKept += 1;
    if (outcome.conflict) conflicts.push(outcome.conflict);
    if (outcome.decision === "remote" && R) chosen.set(id, R);
    else if (outcome.decision === "local" && L) chosen.set(id, L);
  }

  // Remote order first, then local-only items in local order.
  const items: CanvasItem[] = [];
  for (const item of remote.items) {
    const picked = chosen.get(item.id);
    if (picked) items.push(picked);
  }
  for (const item of local.items) {
    if (remoteItems.has(item.id)) continue;
    const picked = chosen.get(item.id);
    if (picked) items.push(picked);
  }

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

  const mergedIds = new Set(items.map((item) => item.id));
  const localSelection = local.selection;
  const activeRemoved =
    localSelection.activeItemId != null && !mergedIds.has(localSelection.activeItemId);
  const selection: UnifiedCanvasState["selection"] = {
    ...localSelection,
    selectedItemIds: localSelection.selectedItemIds.filter((id) => mergedIds.has(id)),
    activeItemId: activeRemoved ? null : localSelection.activeItemId,
    selectedNodeId: activeRemoved ? null : localSelection.selectedNodeId,
    selectedNodeIds: activeRemoved ? [] : localSelection.selectedNodeIds,
  };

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
