/**
 * Proof gate P4 — Convex canvas source of truth (debut track 1).
 *
 * Signed-in UI saves and agent writes must land on the same canvasDocuments
 * row, share persistCanvasState / revision, and never let localStorage beat
 * a newer remote revision.
 *
 * Run: npm run proof:convex-canvas-sync
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { Window } from "happy-dom";
import {
  CANVAS_SYNC_METADATA_SLOT_CHARS,
  CANVAS_V3_SYNC_PREFIX,
  decideSignedInCanvasSource,
  isValidRemoteCanvasState,
  loadCanvasSyncMetadata,
  normalizeRemoteCanvasState,
  reconcileCanvasSources,
  saveCanvasSyncMetadata,
  shouldPromptExternalReload,
  stripCanvasForPersistence,
} from "../lib/canvas/canvas-convex-sync";
import {
  CANVAS_SAVE_MAX_RETRIES,
  CANVAS_SAVE_RETRY_BASE_MS,
  CANVAS_SAVE_RETRY_MAX_MS,
  CanvasProvider,
  computeCanvasSaveRetryDelayMs,
  extractCanvasSaveErrorCode,
  isCanvasRevisionConflictError,
  isCanvasUserEditAction,
  isPermanentCanvasSaveError,
  resolveInitialReconcile,
  useCanvas,
} from "../lib/canvas/canvas-context";
import {
  hashCanvasPersistState,
  hashStoredCanvasState,
} from "../lib/canvas/canvas-content-hash";
import {
  canRestorePromptRun,
  CLOUD_SYNC_STATUS_WAIT_TIMEOUT_MS,
  MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES,
  MAX_CONVEX_CANVAS_APPLY_BYTES,
  measurePostReplaceCanvasBytes,
  preparePromptRunApplyWithBudget,
  PromptComposerV2,
  resolvePromptRunRestoreArtboards,
  shouldEmbedPromptRunSnapshot,
} from "../app/canvas-v1/components/PromptComposerV2";
import {
  resolveCanvasCloudSyncStatus,
  type CanvasCloudSyncStatus,
} from "../lib/canvas/use-project-design-state";
import { CONVEX_SAVE_DEBOUNCE_MS, LOCAL_CANVAS_SAVE_DEBOUNCE_MS } from "../lib/canvas/canvas-save-policy";
import { encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import {
  applyCanvasDocumentWrite,
  CANVAS_DOCUMENT_SCHEMA_VERSION,
  prepareCanvasDocumentSave,
} from "../lib/canvas/canvas-document";
import {
  clearLocalCanvasCache,
  createEmptyCanvas,
  getSavedUnifiedCanvasHash,
  loadSavedUnifiedCanvas,
  saveUnifiedCanvas,
  syncLocalCanvasCache,
  type ArtboardItem,
  type NoteItem,
  type PromptRun,
  type ReferenceItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import {
  canvasReducer,
  createInitialReducerState,
  type CanvasAction,
} from "../lib/canvas/canvas-reducer";
import {
  listProjectReferences,
  PROJECT_REFERENCES_UPDATED_EVENT,
  setProjectReferences,
} from "../lib/project-store";
import type { DesignNode } from "../lib/canvas/design-node";
import type { SavedEmbedOptionPick } from "../lib/embed/embed-bridge";
import { EmbedLocalOptionPickContext } from "../lib/embed/embed-bridge-context";
import { BrainstormOptionBadge } from "../app/canvas-v1/components/BrainstormOptionBadge";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string) {
  return readFileSync(join(root, relative), "utf8");
}

function makeRemoteDoc(revision: number, savedAt: number, state = createEmptyCanvas()) {
  return {
    revision,
    state,
    lastSavedAt: savedAt,
    updatedAt: savedAt,
  };
}

const sampleTree: DesignNode = {
  id: "proof-root",
  type: "frame",
  name: "Root",
  style: {
    display: "flex",
    flexDirection: "column",
    gap: 24,
    width: 1440,
    height: 900,
    background: "#FAFAF8",
    padding: { top: 48, right: 48, bottom: 48, left: 48 },
  },
  children: [
    {
      id: "proof-hero",
      type: "frame",
      name: "Hero",
      style: { display: "flex", flexDirection: "column", gap: 16 },
      children: [
        {
          id: "proof-title",
          type: "text",
          name: "Title",
          content: { text: "Canvas SoT" },
          style: { fontSize: 48, fontWeight: 600 },
        },
      ],
    },
  ],
};

function testStripCanvasForPersistence() {
  const state = createEmptyCanvas();
  state.prompt.isGenerating = true;
  state.prompt.agentSteps = ["Analyzing references"];

  const stripped = stripCanvasForPersistence(state);
  assert.equal(stripped.prompt.isGenerating, false);
  assert.deepEqual(stripped.prompt.agentSteps, []);
  assert.equal(stripped.aiPreview, null);
}

function testRemoteWinsWhenNewer() {
  const localState = createEmptyCanvas();
  localState.updatedAt = new Date(1_000).toISOString();

  const remoteState = createEmptyCanvas();
  remoteState.updatedAt = new Date(5_000).toISOString();

  const result = reconcileCanvasSources({
    localState,
    localMeta: { revision: 1, savedAt: 1_000, source: "local" },
    remoteDoc: makeRemoteDoc(4, 5_000, remoteState),
  });

  assert.equal(result.shouldReplaceLocal, true);
  assert.equal(result.pushLocalToRemote, false);
  assert.equal(result.appliedRevision, 4);
  assert.equal(result.state.updatedAt, remoteState.updatedAt);
  assert.equal(
    decideSignedInCanvasSource({
      localMeta: { revision: 1, savedAt: 1_000, source: "local" },
      remoteDoc: makeRemoteDoc(4, 5_000, remoteState),
    }),
    "adopt-remote",
  );
}

function testNewerRemoteRevisionWinsDespiteNewerLocalClock() {
  const localState = createEmptyCanvas();
  localState.updatedAt = new Date(9_000).toISOString();

  const remoteState = createEmptyCanvas();
  remoteState.updatedAt = new Date(5_000).toISOString();

  const result = reconcileCanvasSources({
    localState,
    localMeta: { revision: 2, savedAt: 9_000, source: "local" },
    remoteDoc: makeRemoteDoc(4, 5_000, remoteState),
  });

  assert.equal(result.shouldReplaceLocal, true);
  assert.equal(result.pushLocalToRemote, false);
  assert.equal(result.appliedRevision, 4);
  assert.equal(result.state.updatedAt, remoteState.updatedAt);
}

function testStaleLocalRevisionDoesNotOverrideRemote() {
  const localState = createEmptyCanvas();
  const remoteState = createEmptyCanvas();
  remoteState.updatedAt = new Date(1_000).toISOString();

  const result = reconcileCanvasSources({
    localState,
    localMeta: { revision: 9, savedAt: 9_000, source: "local" },
    remoteDoc: makeRemoteDoc(4, 1_000, remoteState),
  });

  assert.equal(result.shouldReplaceLocal, true);
  assert.equal(result.pushLocalToRemote, false);
  assert.equal(result.appliedRevision, 4);
}

function testSameRevisionUnsyncedLocalMayPush() {
  const localState = createEmptyCanvas();
  localState.updatedAt = new Date(9_000).toISOString();
  const remoteState = createEmptyCanvas();
  remoteState.updatedAt = new Date(5_000).toISOString();

  const result = reconcileCanvasSources({
    localState,
    localMeta: { revision: 4, savedAt: 9_000, source: "local" },
    remoteDoc: makeRemoteDoc(4, 5_000, remoteState),
  });

  assert.equal(result.shouldReplaceLocal, false);
  assert.equal(result.pushLocalToRemote, true);
  assert.equal(result.appliedRevision, 4);
  assert.equal(result.state.updatedAt, localState.updatedAt);
  assert.equal(
    decideSignedInCanvasSource({
      localMeta: { revision: 4, savedAt: 9_000, source: "local" },
      remoteDoc: makeRemoteDoc(4, 5_000, remoteState),
    }),
    "keep-local-push-unsynced",
  );
}

function testSameRevisionInSyncKeepsLocalWithoutPush() {
  const localState = createEmptyCanvas();
  const remoteState = createEmptyCanvas();

  const result = reconcileCanvasSources({
    localState,
    localMeta: { revision: 4, savedAt: 5_000, source: "remote" },
    remoteDoc: makeRemoteDoc(4, 5_000, remoteState),
  });

  assert.equal(result.shouldReplaceLocal, false);
  assert.equal(result.pushLocalToRemote, false);
  assert.equal(result.appliedRevision, 4);
}

function testOutstandingSaveMustMatch() {
  const sent = { ...createEmptyCanvas(), items: [makeNote("n", 10, 0, "Sent")] };
  const localState = { ...sent, items: [makeNote("n", 16, 0, "Later draft")] };
  const competitor = { ...sent, items: [makeNote("n", 10, 0, "Other edit at the same position")] };
  const localMeta = {
    cloudId: "original", revision: 2, savedAt: 400, source: "local" as const,
    pendingHash: hashCanvasPersistState(sent), contentHash: hashCanvasPersistState(localState),
  };
  const visit = { cloudId: "original", localMeta, localState, remoteDoc: makeRemoteDoc(3, 500, sent) };
  const recovered = reconcileCanvasSources(visit);
  assert.equal(recovered.pushLocalToRemote, true);
  assert.equal(recovered.appliedRevision, 3);
  assert.equal(recovered.meta.revision, 3);
  assert.equal(recovered.meta.pendingHash, undefined);
  for (const mismatch of [
    { cloudId: "another" },
    { cloudId: undefined },
    { localMeta: { ...localMeta, cloudId: undefined } },
    { localMeta: { ...localMeta, source: "remote" as const } },
    { localMeta: { ...localMeta, pendingHash: undefined } },
    { localMeta: { ...localMeta, contentHash: undefined } },
    { localState: competitor },
    { remoteDoc: makeRemoteDoc(3, 500, competitor) },
    { remoteDoc: makeRemoteDoc(4, 500, sent) },
  ]) {
    const result = reconcileCanvasSources({ ...visit, ...mismatch });
    assert.equal(result.shouldReplaceLocal, true);
    assert.equal(result.pushLocalToRemote, false, "A disputed copy must not overwrite the project");
  }
}

function testRemoteUsedWhenNoLocalMeta() {
  const localState = createEmptyCanvas();
  const remoteState = createEmptyCanvas();
  remoteState.updatedAt = new Date(2_000).toISOString();

  const result = reconcileCanvasSources({
    localState,
    localMeta: null,
    remoteDoc: makeRemoteDoc(1, 2_000, remoteState),
  });

  assert.equal(result.shouldReplaceLocal, true);
  assert.equal(result.pushLocalToRemote, false);
  assert.equal(result.appliedRevision, 1);
}

function testSeedWhenNoRemote() {
  const localState = createEmptyCanvas();
  const result = reconcileCanvasSources({
    localState,
    localMeta: { revision: 0, savedAt: 1_000, source: "local" },
    remoteDoc: null,
  });
  assert.equal(result.shouldReplaceLocal, false);
  assert.equal(result.pushLocalToRemote, true);
  assert.equal(
    decideSignedInCanvasSource({
      localMeta: { revision: 0, savedAt: 1_000, source: "local" },
      remoteDoc: null,
    }),
    "seed-local",
  );
}

function testExternalReloadPrompt() {
  assert.equal(shouldPromptExternalReload(2, 3), true);
  assert.equal(shouldPromptExternalReload(3, 3), false);
  assert.equal(shouldPromptExternalReload(null, 3), false);
}

function testNormalizeRemoteCanvasState() {
  const remote = {
    schemaVersion: 3,
    items: [],
    prompt: {
      isGenerating: true,
      agentSteps: ["Analyzing references"],
    },
  };

  assert.equal(isValidRemoteCanvasState(remote), true);
  const normalized = normalizeRemoteCanvasState(remote);
  assert.equal(normalized.schemaVersion, 4);
  assert.equal(normalized.prompt.isGenerating, false);
  assert.deepEqual(normalized.prompt.agentSteps, []);
}

function testSharedSavePayloadForUiAndAgent() {
  const empty = createEmptyCanvas();
  empty.prompt.isGenerating = true;

  const written = applyCanvasDocumentWrite(empty, [
    {
      type: "add_artboard",
      name: "SoT Screen",
      breakpoint: "desktop",
      tree: sampleTree,
    },
  ]);
  assert.equal(written.errors.length, 0);
  assert.equal(written.applied.length, 1);
  assert.equal(written.schemaVersion, CANVAS_DOCUMENT_SCHEMA_VERSION);
  assert.equal(written.state.prompt.isGenerating, false);

  const uiPayload = prepareCanvasDocumentSave(written.state);
  assert.equal(uiPayload.schemaVersion, written.schemaVersion);
  assert.equal(uiPayload.state.schemaVersion, written.state.schemaVersion);
  assert.deepEqual(uiPayload.state.prompt, written.state.prompt);
  assert.equal(uiPayload.state.items.length, written.state.items.length);
  assert.equal(uiPayload.state.items[0]?.kind, "artboard");
}

function testSharedConvexPersistPath() {
  const projects = read("convex/projects.ts");
  assert.equal(
    (projects.match(/return await persistCanvasState/g) ?? []).length,
    3,
    "saveCanvas, saveCanvasForAgent, and saveCanvasForUserAgent must all call persistCanvasState",
  );
  assert.match(projects, /export const saveCanvas = mutation\(/);
  assert.match(projects, /export const saveCanvasForAgent = mutation\(/);
  assert.match(projects, /export const saveCanvasForUserAgent = mutation\(/);
  assert.match(
    projects,
    /Single persist path for the project's canvas document/,
  );

  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /prepareCanvasDocumentSave/);
  assert.match(context, /hasInitialReconciledRef\.current/);
  assert.match(context, /remote is source of truth; not overwriting/);
  assert.doesNotMatch(context, /forceLastWriteWins/);
  assert.doesNotMatch(context, /retrying with last-write-wins/);

  const document = read("lib/canvas/canvas-document.ts");
  assert.match(document, /prepareCanvasDocumentSave/);
  assert.match(document, /applyCanvasDocumentWrite/);

  // Agent writes go through writeCanvasWithRebase, which applies operations with
  // applyCanvasDocumentWrite and saves with expectedRevision (rebasing on conflict).
  assert.match(read("lib/agent/canvas-write-rebase.ts"), /applyCanvasDocumentWrite/);
  assert.match(read("lib/agent/canvas-write-rebase.ts"), /expectedRevision/);
  assert.match(read("app/api/agent/canvas/route.ts"), /writeCanvasWithRebase\(/);
  // Generate routes delegate to the shared executor → engine pipeline; its persist
  // step owns the agent document write.
  assert.match(read("lib/engine/steps/persist.ts"), /writeCanvasWithRebase\(/);
  assert.match(read("lib/agent/agent-generation.ts"), /executePipeline\(/);
  assert.match(read("lib/agent/agent-generation.ts"), /saveCanvas/);
  assert.match(read("app/api/agent/generate-screen/route.ts"), /executeAgentGenerateScreen\(/);
  assert.match(read("app/api/agent/generate-screen-set/route.ts"), /executeAgentGenerateScreenSet\(/);

  const pkg = JSON.parse(read("package.json")) as { scripts?: Record<string, string> };
  assert.ok(pkg.scripts?.["proof:convex-canvas-sync"], "package.json must register proof:convex-canvas-sync");
}

function makeNote(id: string, x = 0, y = 0, text = "note"): NoteItem {
  return {
    id,
    kind: "note",
    x,
    y,
    width: 200,
    height: 120,
    zIndex: 1,
    locked: false,
    text,
    color: "#FFFFFF",
  };
}

function makeRedactedConvexError(data: unknown): Error {
  const err = new ConvexError(data as never);
  // Production Convex redacts Error.message to "Server Error" while preserving .data.
  err.message = "[CONVEX M(projects:saveCanvas)] [Request ID: req-123] Server Error";
  return err;
}

function testStructuredConvexErrorDetection() {
  // Structured ConvexError with redacted "Server Error" message — revision conflict.
  const conflictObjErr = makeRedactedConvexError({ code: "CANVAS_REVISION_CONFLICT", expectedRevision: 3, actualRevision: 4 });
  assert.equal(extractCanvasSaveErrorCode(conflictObjErr), "CANVAS_REVISION_CONFLICT");
  assert.equal(isCanvasRevisionConflictError(conflictObjErr), true);
  assert.equal(isPermanentCanvasSaveError(conflictObjErr), false);

  const conflictStrErr = makeRedactedConvexError("CANVAS_REVISION_CONFLICT");
  assert.equal(extractCanvasSaveErrorCode(conflictStrErr), "CANVAS_REVISION_CONFLICT");
  assert.equal(isCanvasRevisionConflictError(conflictStrErr), true);
  assert.equal(isPermanentCanvasSaveError(conflictStrErr), false);

  // Legacy unredacted Error.message fallback still works.
  assert.equal(
    isCanvasRevisionConflictError(new Error("[CONVEX M(projects:saveCanvas)] Uncaught Error: CANVAS_REVISION_CONFLICT")),
    true,
  );

  // Structured ConvexError permanent save errors (object .code and string .data).
  for (const code of [
    "UNAUTHENTICATED",
    "UNAUTHORIZED",
    "PROJECT_NOT_FOUND",
    "PROJECT_FORBIDDEN",
    "FORBIDDEN",
    "CANVAS_TOO_LARGE",
    "INVALID_CANVAS_STATE",
  ]) {
    const structuredObj = makeRedactedConvexError({ code });
    assert.equal(
      isPermanentCanvasSaveError(structuredObj),
      true,
      `expected permanent save error for structured code ${code}`,
    );
    assert.equal(isCanvasRevisionConflictError(structuredObj), false);

    const structuredStr = makeRedactedConvexError(code);
    assert.equal(
      isPermanentCanvasSaveError(structuredStr),
      true,
      `expected permanent save error for string data ${code}`,
    );
  }

  // Transient / redacted generic errors must NOT be misclassified.
  for (const transient of [
    new Error("Server Error"),
    new Error("Failed to fetch"),
    makeRedactedConvexError({ code: "TEMPORARY_UNAVAILABLE" }),
    "NetworkError when attempting to fetch resource.",
  ]) {
    assert.equal(isPermanentCanvasSaveError(transient), false);
    assert.equal(isCanvasRevisionConflictError(transient), false);
  }
}

function testBoundedRetryBackoffAndCleanupContracts() {
  assert.ok(CANVAS_SAVE_MAX_RETRIES >= 3 && CANVAS_SAVE_MAX_RETRIES <= 8);
  assert.equal(computeCanvasSaveRetryDelayMs(0), null);
  assert.equal(computeCanvasSaveRetryDelayMs(-1), null);
  assert.equal(computeCanvasSaveRetryDelayMs(1.5), null);

  let previous = 0;
  for (let attempt = 1; attempt <= CANVAS_SAVE_MAX_RETRIES; attempt += 1) {
    const delay = computeCanvasSaveRetryDelayMs(attempt);
    assert.ok(typeof delay === "number" && delay >= CANVAS_SAVE_RETRY_BASE_MS);
    assert.ok(delay <= CANVAS_SAVE_RETRY_MAX_MS);
    assert.ok(delay >= previous, "backoff delay must be monotonic");
    previous = delay;
  }
  assert.equal(
    computeCanvasSaveRetryDelayMs(CANVAS_SAVE_MAX_RETRIES + 1),
    null,
    "retries must stop once max attempts are exhausted",
  );

  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /isCanvasRevisionConflictError\(error\)/);
  assert.match(context, /isPermanentCanvasSaveError\(error\)/);
  assert.doesNotMatch(context, /message\.includes\("CANVAS_REVISION_CONFLICT"\)/);
  assert.match(context, /convexRetryTimerRef/);
  assert.match(context, /clearConvexRetryTimer/);
  assert.match(context, /computeCanvasSaveRetryDelayMs/);
  assert.match(context, /!convexRetryPendingRef\.current &&/);
  assert.match(context, /!convexRetryExhaustedRef\.current/);
  assert.doesNotMatch(context, /window\.setTimeout\([\s\S]*?1500\s*\)/);
}

function testPreReconcileEditsPreservedAndFlushed() {
  // 1. Same revision: pre-reconcile edit on top of cached state must NOT be dropped.
  const baseState = { ...createEmptyCanvas(), items: [makeNote("n1", 0, 0, "initial")] };
  const editedLiveState = { ...baseState, items: [makeNote("n1", 120, 40, "edited pre-reconcile")] };
  const sameRevRemote = makeRemoteDoc(4, 5_000, baseState);

  const sameRevResolved = resolveInitialReconcile({
    liveLocalState: editedLiveState,
    initialLocalState: baseState,
    localMeta: { revision: 4, savedAt: 5_000, source: "remote" },
    remoteDoc: sameRevRemote,
  });
  assert.equal(sameRevResolved.action, "keep-local-dirty");
  assert.equal(sameRevResolved.needsSave, true);
  assert.equal(sameRevResolved.appliedRevision, 4);
  assert.equal(sameRevResolved.syncedHash, hashCanvasPersistState(baseState));
  assert.equal(
    hashCanvasPersistState(sameRevResolved.nextState),
    hashCanvasPersistState(editedLiveState),
  );
  assert.notEqual(
    hashCanvasPersistState(sameRevResolved.nextState),
    sameRevResolved.syncedHash,
  );

  // 2. Same revision with NO pre-reconcile edit stays cleanly in-sync (no spurious write).
  const cleanSameRev = resolveInitialReconcile({
    liveLocalState: baseState,
    initialLocalState: baseState,
    localMeta: { revision: 4, savedAt: 5_000, source: "remote" },
    remoteDoc: sameRevRemote,
  });
  assert.equal(cleanSameRev.action, "in-sync");
  assert.equal(cleanSameRev.needsSave, false);

  // 3. Newer remote revision + pre-reconcile edit: merges liveLocalState against initialLocalState
  //    so BOTH the designer's pre-reconcile edit and the agent's newer revision survive.
  const initialMulti = {
    ...createEmptyCanvas(),
    items: [makeNote("n1", 0, 0, "orig-1"), makeNote("n2", 0, 0, "orig-2")],
  };
  const preReconcileMulti = {
    ...initialMulti,
    items: [makeNote("n1", 80, 90, "designer-pre-reconcile"), makeNote("n2", 0, 0, "orig-2")],
  };
  const newerRemoteMulti = {
    ...initialMulti,
    items: [
      makeNote("n1", 0, 0, "orig-1"),
      makeNote("n2", 300, 0, "agent-rev-5"),
      makeNote("n-agent", 500, 0, "added-by-agent"),
    ],
  };

  const mergedNewer = resolveInitialReconcile({
    liveLocalState: preReconcileMulti,
    initialLocalState: initialMulti,
    localMeta: { revision: 4, savedAt: 5_000, source: "remote" },
    remoteDoc: makeRemoteDoc(5, 8_000, newerRemoteMulti),
  });
  assert.equal(mergedNewer.action, "replace-local");
  assert.equal(mergedNewer.needsSave, true);
  assert.equal(mergedNewer.appliedRevision, 5);
  assert.deepEqual(mergedNewer.conflicts, []);
  assert.ok(mergedNewer.rebase, "merged pre-reconcile adopt must provide rebase metadata");
  assert.equal(
    (mergedNewer.nextState.items.find((i) => i.id === "n1") as NoteItem | undefined)?.text,
    "designer-pre-reconcile",
  );
  assert.equal(
    (mergedNewer.nextState.items.find((i) => i.id === "n2") as NoteItem | undefined)?.text,
    "agent-rev-5",
  );
  assert.ok(mergedNewer.nextState.items.find((i) => i.id === "n-agent"));

  // 4. Newer remote revision + conflicting pre-reconcile edit: remote wins property, conflict backed up.
  const conflictRemote = {
    ...initialMulti,
    items: [makeNote("n1", 0, 0, "agent-conflict-win"), makeNote("n2", 0, 0, "orig-2")],
  };
  const conflictResolved = resolveInitialReconcile({
    liveLocalState: preReconcileMulti,
    initialLocalState: initialMulti,
    localMeta: { revision: 4, savedAt: 5_000, source: "remote" },
    remoteDoc: makeRemoteDoc(5, 9_000, conflictRemote),
  });
  assert.equal(conflictResolved.action, "replace-local");
  assert.equal(conflictResolved.conflicts.length, 1);
  assert.equal(conflictResolved.conflicts[0]?.kind, "both-edited");
  assert.equal(conflictResolved.conflicts[0]?.itemId, "n1");
  // Designer's non-conflicting position change (x=80, y=90) is preserved while agent's text wins.
  const mergedN1 = conflictResolved.nextState.items.find((i) => i.id === "n1") as NoteItem;
  assert.equal(mergedN1.text, "agent-conflict-win");
  assert.equal(mergedN1.x, 80);
  assert.equal(mergedN1.y, 90);
  assert.equal(conflictResolved.needsSave, true);

  // 5. Newer remote revision with NO pre-reconcile edits: stale localStorage never overrides remote.
  const staleCacheAdopt = resolveInitialReconcile({
    liveLocalState: initialMulti,
    initialLocalState: initialMulti,
    localMeta: { revision: 4, savedAt: 5_000, source: "remote" },
    remoteDoc: makeRemoteDoc(5, 8_000, newerRemoteMulti),
  });
  assert.equal(staleCacheAdopt.action, "replace-local");
  assert.equal(staleCacheAdopt.needsSave, false);
  assert.equal(staleCacheAdopt.rebase, null);
  assert.equal(
    hashCanvasPersistState(staleCacheAdopt.nextState),
    hashCanvasPersistState(newerRemoteMulti),
  );

  // 6. No remote doc yet + pre-reconcile edit: seeds Convex with live edited state.
  const seedWithEdit = resolveInitialReconcile({
    liveLocalState: editedLiveState,
    initialLocalState: baseState,
    localMeta: null,
    remoteDoc: null,
  });
  assert.equal(seedWithEdit.action, "push-on-load");
  assert.equal(seedWithEdit.needsSave, true);
  assert.equal(seedWithEdit.appliedRevision, 0);
  assert.equal(
    hashCanvasPersistState(seedWithEdit.nextState),
    hashCanvasPersistState(editedLiveState),
  );

  // 7. Source wiring contracts in canvas-context.tsx.
  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /resolveInitialReconcile\(/);
  assert.match(context, /extractCanvasState\(latestStateRef\.current\)/);
  assert.match(
    context,
    /initialReconciledProjectId,\s*\n\s*isHydrated,\s*\n\s*persistSnapshot/,
    "Convex save effect must depend on initialReconciledProjectId so pre-reconcile edits flush",
  );
}

function testStaleCacheWithSyncedMetaDoesNotOverwriteRemote() {
  // Exact Codex P1 scenario: browser localStorage cache differs from Convex (e.g. failed
  // localStorage write), metadata says already synced at the same revision, ZERO user edits.
  const staleCacheState = {
    ...createEmptyCanvas(),
    items: [makeNote("n1", 0, 0, "stale-browser-cache")],
  };
  const authoritativeRemoteState = {
    ...createEmptyCanvas(),
    items: [makeNote("n1", 200, 100, "authoritative-convex-copy")],
  };
  const syncedMeta = { revision: 4, savedAt: 5_000, source: "remote" as const };
  const sameRevRemote = makeRemoteDoc(4, 5_000, authoritativeRemoteState);

  const resolved = resolveInitialReconcile({
    liveLocalState: staleCacheState,
    initialLocalState: staleCacheState,
    localMeta: syncedMeta,
    remoteDoc: sameRevRemote,
    hasPreReconcileUserEdit: false,
  });
  assert.equal(resolved.action, "replace-local", "drifted cache with synced meta must adopt remote");
  assert.equal(resolved.needsSave, false, "must NOT queue an upload over Convex with zero user edits");
  assert.equal(resolved.appliedRevision, 4);
  assert.equal(resolved.rebase, null);
  assert.equal(
    hashCanvasPersistState(resolved.nextState),
    hashCanvasPersistState(authoritativeRemoteState),
    "adopted state must match Convex, not stale localStorage cache",
  );
  assert.equal(
    (resolved.nextState.items.find((i) => i.id === "n1") as NoteItem | undefined)?.text,
    "authoritative-convex-copy",
  );

  // Even without explicit flag (defaulting to hash diff), zero edits still adopts remote without upload.
  const resolvedDefaultFlag = resolveInitialReconcile({
    liveLocalState: staleCacheState,
    initialLocalState: staleCacheState,
    localMeta: syncedMeta,
    remoteDoc: sameRevRemote,
  });
  assert.equal(resolvedDefaultFlag.action, "replace-local");
  assert.equal(resolvedDefaultFlag.needsSave, false);
  assert.equal(
    hashCanvasPersistState(resolvedDefaultFlag.nextState),
    hashCanvasPersistState(authoritativeRemoteState),
  );

  // Explicit hasPreReconcileUserEdit: false also prevents non-user drift from queuing an upload.
  const nonUserDrift = {
    ...staleCacheState,
    items: [makeNote("n1", 10, 10, "non-user-drift")],
  };
  const resolvedNonUser = resolveInitialReconcile({
    liveLocalState: nonUserDrift,
    initialLocalState: staleCacheState,
    localMeta: syncedMeta,
    remoteDoc: sameRevRemote,
    hasPreReconcileUserEdit: false,
  });
  assert.equal(resolvedNonUser.action, "replace-local");
  assert.equal(resolvedNonUser.needsSave, false);
  assert.equal(
    hashCanvasPersistState(resolvedNonUser.nextState),
    hashCanvasPersistState(authoritativeRemoteState),
  );

  // Real pre-reconcile user edit on top of a drifted cache merges cleanly so neither server
  // copy nor the user's pre-reconcile edit is lost.
  const driftedInitial = {
    ...createEmptyCanvas(),
    items: [makeNote("n1", 0, 0, "stale-n1"), makeNote("n2", 0, 0, "shared-n2")],
  };
  const userEditedBeforeReconcile = {
    ...driftedInitial,
    items: [makeNote("n1", 0, 0, "stale-n1"), makeNote("n2", 50, 60, "user-pre-reconcile-n2")],
  };
  const remoteWithUpdatedN1 = {
    ...driftedInitial,
    items: [makeNote("n1", 0, 0, "server-n1"), makeNote("n2", 0, 0, "shared-n2")],
  };
  const mergedDrifted = resolveInitialReconcile({
    liveLocalState: userEditedBeforeReconcile,
    initialLocalState: driftedInitial,
    localMeta: syncedMeta,
    remoteDoc: makeRemoteDoc(4, 5_000, remoteWithUpdatedN1),
    hasPreReconcileUserEdit: true,
  });
  assert.equal(mergedDrifted.action, "replace-local");
  assert.equal(mergedDrifted.needsSave, true);
  assert.equal(
    (mergedDrifted.nextState.items.find((i) => i.id === "n1") as NoteItem | undefined)?.text,
    "server-n1",
    "stale cache item must NOT overwrite server item",
  );
  assert.equal(
    (mergedDrifted.nextState.items.find((i) => i.id === "n2") as NoteItem | undefined)?.text,
    "user-pre-reconcile-n2",
    "genuine pre-reconcile user edit must survive",
  );

  // Genuine unsynced draft (localMeta.savedAt > remoteTimestamp) still pushes local.
  const unsyncedDraft = resolveInitialReconcile({
    liveLocalState: staleCacheState,
    initialLocalState: staleCacheState,
    localMeta: { revision: 4, savedAt: 9_000, source: "local" },
    remoteDoc: sameRevRemote,
    hasPreReconcileUserEdit: false,
  });
  assert.equal(unsyncedDraft.action, "push-on-load");
  assert.equal(unsyncedDraft.needsSave, true);

  // Action classification + provider wiring contracts.
  assert.equal(isCanvasUserEditAction({ type: "SELECT_ITEM", itemId: "n1" }), false);
  assert.equal(isCanvasUserEditAction({ type: "SET_VIEWPORT", pan: { x: 0, y: 0 }, zoom: 1 }), false);
  assert.equal(isCanvasUserEditAction({ type: "LOAD_STATE", state: staleCacheState }), false);
  assert.equal(isCanvasUserEditAction({ type: "APPLY_REMOTE_STATE", state: staleCacheState }), false);
  assert.equal(isCanvasUserEditAction({ type: "MOVE_ITEM", itemId: "n1", x: 10, y: 20 }), true);
  assert.equal(isCanvasUserEditAction({ type: "REMOVE_ITEM", itemId: "n1" }), true);

  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /hasPreReconcileUserEditRef\s*=\s*useRef\(false\)/);
  assert.match(context, /hasPreReconcileUserEditRef\.current\s*=\s*false/);
  assert.match(context, /isCanvasUserEditAction\(action\)/);
  assert.match(context, /hasPreReconcileUserEdit:\s*hasPreReconcileUserEditRef\.current/);
  assert.match(context, /pendingAdoptedHashRef\s*=\s*useRef<string \| null>\(null\)/);
}

async function testReactMountCachedSnapshotDoesNotUploadStaleCache() {
  // Real React mount repro for Codex P1:
  // Mount CanvasProvider while localStorage holds a stale copy (metadata says synced at rev 4,
  // zero user edits) and Convex returns a cached authoritative snapshot synchronously on mount.
  // The provider must adopt the server copy and call saveCanvas 0 times even after advancing
  // past the 8-second debounce window (and on unmount). A subsequent genuine user edit must still
  // schedule and save normally.
  const happyWindow = new Window({ url: "http://localhost:3000/canvas?project=proof-cached-repro" });
  const domKeys = [
    "window",
    "document",
    "localStorage",
    "Node",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "PointerEvent",
    "ResizeObserver",
    "MutationObserver",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "self",
    "navigator",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of domKeys) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const savedConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  type ScheduledTimer = { id: number; dueAt: number; fn: () => void; cleared: boolean };
  let virtualNow = 0;
  let nextTimerId = 100_000;
  const scheduledTimers = new Map<number, ScheduledTimer>();

  const fakeSetTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const ms = typeof delay === "number" && Number.isFinite(delay) ? delay : 0;
    if (ms < 200) {
      return realSetTimeout(handler as (...a: unknown[]) => void, ms, ...args);
    }
    const id = nextTimerId++;
    const fn =
      typeof handler === "function"
        ? () => (handler as (...a: unknown[]) => void)(...args)
        : () => {};
    scheduledTimers.set(id, { id, dueAt: virtualNow + ms, fn, cleared: false });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;

  const fakeClearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    const numericId = Number(id);
    const entry = scheduledTimers.get(numericId);
    if (entry) {
      entry.cleared = true;
      scheduledTimers.delete(numericId);
      return;
    }
    realClearTimeout(id);
  }) as typeof clearTimeout;

  const fakeSetInterval = (() => nextTimerId++) as unknown as typeof setInterval;
  const fakeClearInterval = (() => {}) as unknown as typeof clearInterval;

  const advanceVirtualTimers = async (deltaMs: number) => {
    const target = virtualNow + deltaMs;
    while (true) {
      let nextDue: ScheduledTimer | null = null;
      for (const timer of scheduledTimers.values()) {
        if (!timer.cleared && timer.dueAt <= target) {
          if (!nextDue || timer.dueAt < nextDue.dueAt) {
            nextDue = timer;
          }
        }
      }
      if (!nextDue) break;
      scheduledTimers.delete(nextDue.id);
      virtualNow = nextDue.dueAt;
      await act(async () => {
        nextDue!.fn();
        await Promise.resolve();
      });
    }
    virtualNow = target;
  };

  try {
    for (const key of domKeys) {
      const val =
        key === "window" || key === "self"
          ? happyWindow
          : key === "IS_REACT_ACT_ENVIRONMENT"
            ? true
            : (happyWindow as unknown as Record<string, unknown>)[key];
      if (val !== undefined) {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    }

    globalThis.setTimeout = fakeSetTimeout;
    globalThis.clearTimeout = fakeClearTimeout;
    globalThis.setInterval = fakeSetInterval;
    globalThis.clearInterval = fakeClearInterval;
    Object.defineProperty(happyWindow, "setTimeout", { value: fakeSetTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearTimeout", { value: fakeClearTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "setInterval", { value: fakeSetInterval, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearInterval", { value: fakeClearInterval, configurable: true, writable: true });

    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-canvas-sync.convex.cloud";

    const projectId = "proof-cached-repro";
    const staleLocalState: UnifiedCanvasState = {
      ...createEmptyCanvas(),
      items: [makeNote("n1", 0, 0, "stale-browser-cache")],
    };
    const authoritativeRemoteState: UnifiedCanvasState = {
      ...createEmptyCanvas(),
      items: [makeNote("n1", 240, 120, "authoritative-convex-copy")],
    };

    saveUnifiedCanvas(projectId, staleLocalState, { touchSyncMeta: false });
    saveCanvasSyncMetadata(projectId, {
      revision: 4,
      savedAt: 5_000,
      source: "remote",
    });

    const saveCanvasCalls: Array<Record<string, unknown>> = [];
    const cachedQueryResults: Record<string, unknown> = {
      "users:current": { _id: "user_proof_1", name: "Proof User" },
      "projects:getBySlug": { _id: "proj_proof_1", slug: projectId },
      "projects:loadCanvas": {
        revision: 4,
        state: encodeStoredCanvasState(authoritativeRemoteState),
        lastSavedAt: 5_000,
        updatedAt: 5_000,
      },
      "canvasPresence:getForProject": null,
    };

    const fakeConvexClient = {
      watchQuery(query: FunctionReference<"query">) {
        const name = getFunctionName(query);
        return {
          onUpdate: () => () => {},
          localQueryResult: () => cachedQueryResults[name],
          localQueryLogs: () => undefined,
        };
      },
      async mutation(mutationRef: FunctionReference<"mutation">, args: Record<string, unknown>) {
        const name = getFunctionName(mutationRef);
        if (name === "projects:saveCanvas") {
          saveCanvasCalls.push(args);
          return { revision: 4 + saveCanvasCalls.length };
        }
        return null;
      },
    } as unknown as ConvexReactClient;

    let latestObservedState: UnifiedCanvasState | null = null;
    let latestReconcileDone = false;
    let capturedDispatch: React.Dispatch<CanvasAction> | null = null;

    function CanvasProbe() {
      const { state, dispatch, initialReconcileDone } = useCanvas();
      latestObservedState = state;
      latestReconcileDone = Boolean(initialReconcileDone);
      capturedDispatch = dispatch;
      return null;
    }

    const container = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);

    // Mount #1: cached remote snapshot returns synchronously during hydration; zero user edits.
    await act(async () => {
      root.render(
        React.createElement(
          ConvexProvider,
          { client: fakeConvexClient },
          React.createElement(
            CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
            { projectId },
            React.createElement(CanvasProbe),
          ),
        ),
      );
    });

    assert.equal(latestReconcileDone, true, "initial reconcile must complete on mount");
    assert.ok(latestObservedState, "probe must observe hydrated canvas state");
    assert.equal(
      ((latestObservedState as UnifiedCanvasState).items.find((i) => i.id === "n1") as NoteItem | undefined)?.text,
      "authoritative-convex-copy",
      "editor must display the authoritative remote copy from Convex",
    );

    // Advance well past the 8-second Convex save debounce window.
    await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 2_000);
    assert.equal(
      saveCanvasCalls.length,
      0,
      "CanvasProvider must NOT upload stale browser copy after adopting cached remote snapshot",
    );

    // Unmounting with zero edits must also never trigger a saveCanvas call.
    await act(async () => {
      root.unmount();
    });
    assert.equal(
      saveCanvasCalls.length,
      0,
      "unmounting after adopting cached remote snapshot with zero edits must call saveCanvas 0 times",
    );

    // Mount #2: re-seed stale localStorage so adoption runs again, then dispatch a genuine user edit
    // right after adopting remote — verify the user edit IS saved once with the remote text intact.
    saveUnifiedCanvas(projectId, staleLocalState, { touchSyncMeta: false });
    saveCanvasSyncMetadata(projectId, {
      revision: 4,
      savedAt: 5_000,
      source: "remote",
    });

    const root2 = createRoot(container as unknown as HTMLElement);
    await act(async () => {
      root2.render(
        React.createElement(
          ConvexProvider,
          { client: fakeConvexClient },
          React.createElement(
            CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
            { projectId },
            React.createElement(CanvasProbe),
          ),
        ),
      );
    });

    assert.ok(capturedDispatch, "probe must capture dispatch");
    await act(async () => {
      capturedDispatch!({ type: "MOVE_ITEM", itemId: "n1", x: 400, y: 260 });
    });

    await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
    assert.equal(
      saveCanvasCalls.length,
      1,
      "a genuine user edit after adopting remote must still be saved once after debounce",
    );
    const savedNote = (
      (latestObservedState as UnifiedCanvasState).items.find((i) => i.id === "n1") as NoteItem | undefined
    );
    assert.equal(savedNote?.text, "authoritative-convex-copy");

    // A request for the agent is saved before the builder can switch to their agent. Other edits still batch.
    await act(async () => {
      capturedDispatch!({ type: "MOVE_ITEM", itemId: "n1", x: 420, y: 260 });
    });
    await advanceVirtualTimers(LOCAL_CANVAS_SAVE_DEBOUNCE_MS + 1);
    assert.equal(saveCanvasCalls.length, 1, "moving an item waits for the normal save window");
    const askedAt = new Date(0).toISOString();
    await act(async () => {
      capturedDispatch!({
        type: "ADD_AGENT_DIRECTION",
        direction: { id: "ask", kind: "brainstorm", prompt: "More ideas", status: "pending", createdAt: askedAt, updatedAt: askedAt },
      });
    });
    await advanceVirtualTimers(LOCAL_CANVAS_SAVE_DEBOUNCE_MS + 1);
    assert.equal(saveCanvasCalls.length, 2, "a request for the agent is saved right away");
    assert.equal(savedNote?.x, 400);
    assert.equal(savedNote?.y, 260);

    await act(async () => {
      root2.unmount();
    });
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    if (savedConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
    else process.env.NEXT_PUBLIC_CONVEX_URL = savedConvexUrl;
    for (const key of domKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    await happyWindow.close();
  }
}

function testQuotaExceededDoesNotTouchSyncMetaAndSkipsRedundantRefWrites() {
  const g = globalThis as Record<string, unknown>;
  const hadWindow = "window" in g;
  const prevWindow = g.window;
  const prevLocalStorage = g.localStorage;

  const store = new Map<string, string>();
  let quotaLimitBytes = Number.POSITIVE_INFINITY;
  let refWrites = 0;
  let refEvents = 0;

  const fakeStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      if (key.startsWith("studio-os:references:")) {
        refWrites += 1;
      }
      if (key.startsWith("studio-os:canvas-v3:") && value.length > quotaLimitBytes) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      store.set(key, value);
    },
  };

  const listeners = new Map<string, Set<() => void>>();
  const fakeWindow = {
    localStorage: fakeStorage,
    dispatchEvent(event: { type?: string }) {
      if (event?.type === PROJECT_REFERENCES_UPDATED_EVENT) {
        refEvents += 1;
      }
      for (const fn of listeners.get(String(event?.type ?? "")) ?? []) {
        fn();
      }
      return true;
    },
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
  };

  try {
    g.window = fakeWindow;
    g.localStorage = fakeStorage;

    const projectId = "proj-p1-bug13";
    const remoteSavedAt = 1_700_000_000_000;
    const baseState = createEmptyCanvas();
    const urlRef: ReferenceItem = {
      id: "ref-url-1",
      kind: "reference",
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      zIndex: 1,
      locked: false,
      imageUrl: "https://cdn.example.com/ref-1.png",
      source: "generated", // normalizes to "url" in project-store
      // intentionally omit title to verify undefined title doesn't cause diff thrash
    };
    const inlineDataRef: ReferenceItem = {
      id: "ref-data-1",
      kind: "reference",
      x: 320,
      y: 0,
      width: 300,
      height: 200,
      zIndex: 2,
      locked: false,
      imageUrl: `data:image/png;base64,${"A".repeat(4096)}`,
      source: "upload",
      title: "Inline Upload",
    };

    // Seed a legacy bloated data: URL reference to verify cleanup happens once
    setProjectReferences(projectId, [
      {
        id: "ref-legacy-inline",
        imageUrl: "data:image/png;base64,OLD",
        source: "upload",
        title: "Old Inline",
        addedAt: "2026-01-01T00:00:00.000Z",
        projectId,
      },
    ]);
    refWrites = 0;
    refEvents = 0;

    // 1. First save writes non-data URL ref once, omits inline data: URL from legacy mirror,
    //    while keeping BOTH references intact in the canvas document itself.
    const stateWithRefs: UnifiedCanvasState = {
      ...baseState,
      items: [urlRef, inlineDataRef],
    };
    saveUnifiedCanvas(projectId, stateWithRefs, { touchSyncMeta: false });
    assert.equal(refWrites, 1, "first save syncs changed non-inline references once");
    assert.equal(refEvents, 1, "first save emits PROJECT_REFERENCES_UPDATED_EVENT once");

    const mirroredRefs = listProjectReferences(projectId);
    assert.deepEqual(
      mirroredRefs.map((r) => ({ id: r.id, imageUrl: r.imageUrl, source: r.source, title: r.title })),
      [
        {
          id: "ref-url-1",
          imageUrl: "https://cdn.example.com/ref-1.png",
          source: "url",
          title: "Reference",
        },
      ],
      "legacy references mirror must omit inline data: URLs while preserving non-data URL refs",
    );
    const loadedCanvas = loadSavedUnifiedCanvas(projectId);
    assert.equal(
      loadedCanvas?.items.filter((i) => i.kind === "reference").length,
      2,
      "canvas document itself still preserves both URL and inline data: URL references",
    );
    const firstAddedAt = mirroredRefs[0]!.addedAt;

    // 2. Repeated saves without reference changes (e.g. every 500ms edit) must NOT rewrite
    //    studio-os:references or emit events.
    const movedNoteState: UnifiedCanvasState = {
      ...stateWithRefs,
      items: [
        ...stateWithRefs.items,
        {
          id: "note-1",
          kind: "note",
          x: 10,
          y: 20,
          width: 200,
          height: 120,
          zIndex: 3,
          locked: false,
          text: "edit 1",
          color: "#fff",
        },
      ],
    };
    saveUnifiedCanvas(projectId, movedNoteState, { touchSyncMeta: false });
    saveUnifiedCanvas(projectId, { ...movedNoteState, updatedAt: new Date(Date.now() + 1000).toISOString() }, { touchSyncMeta: false });
    assert.equal(refWrites, 1, "unchanged references must not trigger redundant setProjectReferences writes");
    assert.equal(refEvents, 1, "unchanged references must not re-emit PROJECT_REFERENCES_UPDATED_EVENT");
    assert.equal(listProjectReferences(projectId)[0]?.addedAt, firstAddedAt, "addedAt preserved for unchanged ref");

    // 3. When a non-data URL ref actually changes, mirror updates once.
    const updatedRefState: UnifiedCanvasState = {
      ...movedNoteState,
      items: movedNoteState.items.map((item) =>
        item.id === "ref-url-1" ? { ...item, title: "Renamed Ref" } : item,
      ),
    };
    saveUnifiedCanvas(projectId, updatedRefState, { touchSyncMeta: false });
    assert.equal(refWrites, 2, "changed non-inline reference updates mirror once");
    assert.equal(listProjectReferences(projectId)[0]?.title, "Renamed Ref");
    assert.equal(listProjectReferences(projectId)[0]?.addedAt, firstAddedAt, "addedAt preserved across title edit");

    // 4. QuotaExceededError: stamp clean remote sync metadata first, then fail BOTH
    //    localStorage.setItem attempts -> sync metadata MUST NOT be touched!
    saveCanvasSyncMetadata(projectId, {
      revision: 5,
      savedAt: remoteSavedAt,
      source: "remote",
    });
    const cachedRawBeforeQuota = fakeStorage.getItem(`studio-os:canvas-v3:${projectId}`);
    quotaLimitBytes = 100; // forces primary and exportArtifact-stripped fallback to both throw QuotaExceededError
    const oversizedState: UnifiedCanvasState = {
      ...updatedRefState,
      exportArtifact: {
        siteId: "s1",
        itemId: "ab1",
        name: "Big",
        code: "x".repeat(500),
        updatedAt: new Date().toISOString(),
      },
      items: [
        ...updatedRefState.items,
        {
          id: "ref-url-2",
          kind: "reference",
          x: 0,
          y: 300,
          width: 300,
          height: 200,
          zIndex: 4,
          locked: false,
          imageUrl: "https://cdn.example.com/ref-2.png",
          source: "url",
          title: "Unsaved Ref",
        },
      ],
    };

    assert.equal(
      saveUnifiedCanvas(projectId, oversizedState),
      false,
      "over-quota saveUnifiedCanvas must return false",
    ); // touchSyncMeta defaults to true!

    assert.equal(
      fakeStorage.getItem(`studio-os:canvas-v3:${projectId}`),
      cachedRawBeforeQuota,
      "over-quota save leaves previous cached canvas snapshot intact",
    );
    assert.equal(
      refWrites,
      2,
      "over-quota failed canvas save must not desync legacy project references",
    );
    const metaAfterQuota = loadCanvasSyncMetadata(projectId);
    assert.deepEqual(
      metaAfterQuota,
      { revision: 5, savedAt: remoteSavedAt, source: "remote" },
      "QuotaExceededError must NEVER touch sync metadata (savedAt/source) over stale cached snapshot",
    );
    assert.equal(
      decideSignedInCanvasSource({
        localMeta: metaAfterQuota,
        remoteDoc: makeRemoteDoc(5, remoteSavedAt),
      }),
      "keep-local-in-sync",
      "stale cache after QuotaExceededError must not be misclassified as keep-local-push-unsynced",
    );

    // 5. Defense-in-depth decision checks:
    //    (a) `source: "remote"` with client clock ahead of server must stay in-sync (never push).
    assert.equal(
      decideSignedInCanvasSource({
        localMeta: { revision: 5, savedAt: remoteSavedAt + 60_000, source: "remote" },
        remoteDoc: makeRemoteDoc(5, remoteSavedAt),
      }),
      "keep-local-in-sync",
      "remote-sourced sync metadata with skewed client clock must not queue a local push",
    );

    //    (b) Metadata `contentHash` mismatch against loaded local body forces adopt-remote.
    assert.equal(
      decideSignedInCanvasSource({
        localMeta: {
          revision: 5,
          savedAt: remoteSavedAt + 60_000,
          source: "local",
          contentHash: "hash-new-body",
        },
        remoteDoc: makeRemoteDoc(5, remoteSavedAt),
        localStateHash: "hash-stale-body",
      }),
      "adopt-remote",
      "contentHash mismatch between sync metadata and cached canvas body must adopt remote",
    );

    //    (c) syncLocalCanvasCache refuses to stamp rev 6 onto stale cache on quota failure
    //        and clears the stale cache + sync metadata so reload adopts Convex cleanly.
    const syncedOnQuota = syncLocalCanvasCache(
      projectId,
      oversizedState,
      { revision: 6, savedAt: remoteSavedAt + 5_000, source: "remote" },
      { clearOnFailure: true },
    );
    assert.equal(syncedOnQuota, false, "syncLocalCanvasCache must return false when body cannot be persisted");
    assert.equal(
      fakeStorage.getItem(`studio-os:canvas-v3:${projectId}`),
      null,
      "stale canvas body must be cleared after confirmed remote sync fails local quota",
    );
    assert.equal(
      loadCanvasSyncMetadata(projectId),
      null,
      "stale sync metadata must be cleared after confirmed remote sync fails local quota",
    );
    assert.equal(
      getSavedUnifiedCanvasHash(projectId),
      null,
      "cleared cache has null stored hash",
    );

    //    (d) When quota allows the body, syncLocalCanvasCache writes body + contentHash-matched meta.
    quotaLimitBytes = Number.POSITIVE_INFINITY;
    const syncedUnderQuota = syncLocalCanvasCache(
      projectId,
      updatedRefState,
      { revision: 6, savedAt: remoteSavedAt + 5_000, source: "remote" },
    );
    assert.equal(syncedUnderQuota, true);
    const metaUnderQuota = loadCanvasSyncMetadata(projectId);
    assert.equal(metaUnderQuota?.revision, 6);
    assert.equal(metaUnderQuota?.source, "remote");
    assert.equal(metaUnderQuota?.contentHash, hashCanvasPersistState(updatedRefState));
    clearLocalCanvasCache(projectId);
    assert.equal(loadSavedUnifiedCanvas(projectId), null);
    assert.equal(loadCanvasSyncMetadata(projectId), null);
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
  }
}

// Use a real badge and CanvasProvider with the virtual clock and mock server below.
async function testEmbedSaveAcknowledgment(
  advance: (ms: number) => Promise<void>,
  outcome: "retry" | "stale" | "forbidden" | "unmount" | "exhausted",
) {
  const projectId = "embed-save-" + outcome;
  const now = new Date().toISOString();
  const state = createEmptyCanvas();
  state.items = [makeNote("n1", 0, 0, "before")];
  state.agentDirections = [{
    id: "d", kind: "brainstorm", status: "options_ready", prompt: "Choose",
    createdAt: now, updatedAt: now,
    messages: ["old", "new"].map((id) => ({
      id, role: "agent", text: "Choose", createdAt: now,
      options: [{ id: "B", label: "B", title: id, summary: "Test", artifactItemId: id }],
    })),
  }];
  const doc = makeRemoteDoc(1, Date.now(), state);
  const notices: SavedEmbedOptionPick[] = [];
  const writes: Array<{
    state: string;
    revision: number;
    resolve: (result: { revision: number; unchanged?: boolean }) => void;
    reject: (error: Error) => void;
  }> = [];
  const client = {
    watchQuery(query: FunctionReference<"query">) {
      const name = getFunctionName(query);
      return {
        onUpdate: () => () => {},
        localQueryResult: () => {
          if (name === "users:current") return { _id: "user" };
          if (name === "projects:getBySlug") return { _id: "project", slug: projectId };
          if (name === "projects:loadCanvas") return doc;
          return null;
        },
        localQueryLogs: () => undefined,
      };
    },
    async mutation(ref: FunctionReference<"mutation">, args: { expectedRevision: number; state: string }) {
      if (getFunctionName(ref) !== "projects:saveCanvas") return null;
      return new Promise((resolve, reject) => writes.push({
        state: args.state, revision: args.expectedRevision, resolve, reject,
      }));
    },
  } as unknown as ConvexReactClient;

  let editNote!: () => void;
  function Probe() {
    const { state, dispatch, queueEmbedPick } = useCanvas();
    editNote = () => dispatch({ type: "UPDATE_ITEM", itemId: "n1", changes: { text: "concurrent edit" } });
    const dir = state.agentDirections?.[0];
    if (!dir || !queueEmbedPick) return null;
    return React.createElement(
      EmbedLocalOptionPickContext.Provider,
      { value: (pick) => queueEmbedPick(pick, (saved) => notices.push(saved)) },
      dir.messages?.filter((msg) => msg.options?.length).map((msg) => React.createElement(
        BrainstormOptionBadge,
        {
          key: msg.id, direction: dir, itemId: msg.id, option: msg.options![0]!,
          optionMessageId: msg.id, isPicked: dir.pickedOptionMessageId === msg.id,
        },
      )),
    );
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const click = async (round: number) => {
    await act(async () => container.querySelectorAll("button")[round]!.click());
  };
  try {
    await act(async () => {
      root.render(React.createElement(
        ConvexProvider,
        { client },
        React.createElement(
          CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
          { projectId },
          React.createElement(Probe),
        ),
      ));
    });
    await click(0);
    await advance(600);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]!.revision, 1);
    assert.equal(notices.length, 0, "dispatch alone cannot announce a pick");
    if (outcome === "forbidden" || outcome === "exhausted") {
      if (outcome === "forbidden") {
        await act(async () => writes[0]!.reject(new ConvexError({ code: "FORBIDDEN" })));
      } else {
        for (let attempt = 0; attempt <= CANVAS_SAVE_MAX_RETRIES; attempt++) {
          await act(async () => writes[attempt]!.reject(new Error("offline")));
          await advance(CANVAS_SAVE_RETRY_MAX_MS + 1);
        }
      }
      const button = container.querySelector("button")!;
      assert.match(button.textContent ?? "", /Save failed.*agent not notified.*retry/);
      assert.equal(button.getAttribute("aria-pressed"), "false");
      assert.equal(notices.length, 0);
      await act(async () => editNote());
      const beforeRetry = writes.length;
      await click(0);
      assert.equal(writes.length, beforeRetry + 1);
      const retry = writes[beforeRetry]!;
      assert.match(retry.state, /concurrent edit/, "retry keeps unrelated edits");
      assert.equal(notices.length, 0);
      await act(async () => retry.resolve({ revision: 2 }));
      assert.equal(notices.length, 1, "manual retry sends the saved pick once");
      assert.equal(button.textContent, "Picked");
      return;
    }
    if (outcome !== "retry") {
      if (outcome === "unmount") await act(async () => root.render(null));
      await act(async () => writes[0]!.resolve({ revision: outcome === "stale" ? 0 : 2 }));
      assert.equal(notices.length, 0, outcome + " must be silent");
      return;
    }
    await click(1);
    await click(0);
    await act(async () => writes[0]!.resolve({ revision: 2 }));
    assert.equal(notices.length, 0, "first old B was superseded even though the round matches again");
    await advance(600);
    assert.equal(writes[1]!.revision, 2);
    await act(async () => writes[1]!.reject(new Error("Failed to fetch")));
    assert.equal(notices.length, 0, "a failed write must be silent");
    await advance(CANVAS_SAVE_RETRY_BASE_MS + 1);
    assert.equal(writes[2]!.revision, 2);
    await act(async () => writes[2]!.resolve({ revision: 3, unchanged: true }));
    assert.deepEqual(notices, [{
      directionId: "d", pickedOptionMessageId: "old", optionId: "B",
      revision: 3, label: "B", title: "old",
    }], "confirmed retry posts the correct round once");
    await click(0);
    await advance(CONVEX_SAVE_DEBOUNCE_MS + 1);
    assert.equal(writes.length, 3, "repeated pick is a no-op");
    await click(1);
    await advance(600);
    await act(async () => writes[3]!.reject(new ConvexError({ code: "CANVAS_REVISION_CONFLICT" })));
    await advance(CONVEX_SAVE_DEBOUNCE_MS + 1);
    assert.equal(notices.length, 1, "conflict cannot trigger an announcement");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

async function testFullCacheAfterConvexSaveDoesNotOverwriteOnReload() {
  // End-to-end React mount repro for Codex P1 #1 on PR #144:
  // Scenario A (clean cache -> quota fail -> Convex save rev 2 -> reload):
  //   localStorage has rev 1, user edit hits QuotaExceededError, Convex save succeeds at rev 2
  //   with server lastSavedAt earlier than client Date.now(). Reload must adopt rev 2 from Convex
  //   and call saveCanvas 0 times.
  // Scenario B (dirty local draft T1 -> larger edit hits quota -> Convex save rev 2 -> reload):
  //   localStorage has a smaller unsynced draft saved at T1 > T_server_1 (`source: "local"`),
  //   then a larger edit hits QuotaExceededError, then Convex saves the larger edit at rev 2.
  //   Reload must adopt rev 2 from Convex and call saveCanvas 0 times (never upload T1 draft).
  const happyWindow = new Window({ url: "http://localhost:3000/canvas?project=proof-quota-reload" });
  const domKeys = [
    "window",
    "document",
    "localStorage",
    "Node",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "PointerEvent",
    "ResizeObserver",
    "MutationObserver",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "self",
    "navigator",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of domKeys) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const savedConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  type ScheduledTimer = { id: number; dueAt: number; fn: () => void; cleared: boolean };
  let virtualNow = 0;
  let nextTimerId = 200_000;
  const scheduledTimers = new Map<number, ScheduledTimer>();

  const fakeSetTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const ms = typeof delay === "number" && Number.isFinite(delay) ? delay : 0;
    if (ms < 200) {
      return realSetTimeout(handler as (...a: unknown[]) => void, ms, ...args);
    }
    const id = nextTimerId++;
    const fn =
      typeof handler === "function"
        ? () => (handler as (...a: unknown[]) => void)(...args)
        : () => {};
    scheduledTimers.set(id, { id, dueAt: virtualNow + ms, fn, cleared: false });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;

  const fakeClearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    const numericId = Number(id);
    const entry = scheduledTimers.get(numericId);
    if (entry) {
      entry.cleared = true;
      scheduledTimers.delete(numericId);
      return;
    }
    realClearTimeout(id);
  }) as typeof clearTimeout;

  const fakeSetInterval = (() => nextTimerId++) as unknown as typeof setInterval;
  const fakeClearInterval = (() => {}) as unknown as typeof clearInterval;

  const advanceVirtualTimers = async (deltaMs: number) => {
    const target = virtualNow + deltaMs;
    while (true) {
      let nextDue: ScheduledTimer | null = null;
      for (const timer of scheduledTimers.values()) {
        if (!timer.cleared && timer.dueAt <= target) {
          if (!nextDue || timer.dueAt < nextDue.dueAt) {
            nextDue = timer;
          }
        }
      }
      if (!nextDue) break;
      scheduledTimers.delete(nextDue.id);
      virtualNow = nextDue.dueAt;
      await act(async () => {
        nextDue!.fn();
        await Promise.resolve();
      });
    }
    virtualNow = target;
  };

  const backingStore = new Map<string, string>();
  let canvasQuotaLimitBytes = Number.POSITIVE_INFINITY;
  const quotaStorage: Storage = {
    get length() {
      return backingStore.size;
    },
    clear() {
      backingStore.clear();
    },
    getItem(key: string) {
      return backingStore.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(backingStore.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backingStore.delete(key);
    },
    setItem(key: string, value: string) {
      if (key.startsWith("studio-os:canvas-v3:") && value.length > canvasQuotaLimitBytes) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      backingStore.set(key, value);
    },
  };

  try {
    for (const key of domKeys) {
      const val =
        key === "window" || key === "self"
          ? happyWindow
          : key === "localStorage"
            ? quotaStorage
            : key === "IS_REACT_ACT_ENVIRONMENT"
              ? true
              : (happyWindow as unknown as Record<string, unknown>)[key];
      if (val !== undefined) {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    }
    Object.defineProperty(happyWindow, "localStorage", { value: quotaStorage, configurable: true, writable: true });

    globalThis.setTimeout = fakeSetTimeout;
    globalThis.clearTimeout = fakeClearTimeout;
    globalThis.setInterval = fakeSetInterval;
    globalThis.clearInterval = fakeClearInterval;
    Object.defineProperty(happyWindow, "setTimeout", { value: fakeSetTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearTimeout", { value: fakeClearTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "setInterval", { value: fakeSetInterval, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearInterval", { value: fakeClearInterval, configurable: true, writable: true });

    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-canvas-sync.convex.cloud";

    for (const outcome of ["retry", "stale", "forbidden", "unmount", "exhausted"] as const) {
      await testEmbedSaveAcknowledgment(advanceVirtualTimers, outcome);
    }

    const runScenario = async (projectId: string, includeDirtyDraftFirst: boolean) => {
      backingStore.clear();
      canvasQuotaLimitBytes = Number.POSITIVE_INFINITY;
      scheduledTimers.clear();

      const serverTimeRev1 = Date.now() - 60_000;
      const rev1State: UnifiedCanvasState = {
        ...createEmptyCanvas(),
        items: [makeNote("n1", 0, 0, "rev-1-initial")],
      };

      assert.equal(saveUnifiedCanvas(projectId, rev1State, { touchSyncMeta: false }), true);
      saveCanvasSyncMetadata(projectId, {
        revision: 1,
        savedAt: serverTimeRev1,
        source: "remote",
        contentHash: hashCanvasPersistState(rev1State),
      });

      let currentRemoteDoc: {
        revision: number;
        state: unknown;
        lastSavedAt: number;
        updatedAt: number;
      } = {
        revision: 1,
        state: encodeStoredCanvasState(rev1State),
        lastSavedAt: serverTimeRev1,
        updatedAt: serverTimeRev1,
      };
      const saveCanvasCalls: Array<Record<string, unknown>> = [];

      const fakeConvexClient = {
        watchQuery(query: FunctionReference<"query">) {
          const name = getFunctionName(query);
          return {
            onUpdate: () => () => {},
            localQueryResult: () => {
              if (name === "users:current") return { _id: "user_proof_1", name: "Proof User" };
              if (name === "projects:getBySlug") return { _id: `proj_${projectId}`, slug: projectId };
              if (name === "projects:loadCanvas") return currentRemoteDoc;
              return null;
            },
            localQueryLogs: () => undefined,
          };
        },
        async mutation(mutationRef: FunctionReference<"mutation">, args: Record<string, unknown>) {
          const name = getFunctionName(mutationRef);
          if (name === "projects:saveCanvas") {
            saveCanvasCalls.push(args);
            const nextRev = currentRemoteDoc.revision + 1;
            // Server timestamp is strictly earlier than client Date.now() (network RTT / clock skew),
            // which previously caused decideSignedInCanvasSource to think stale localStorage was newer!
            const serverSavedAt = Date.now() - 5_000;
            currentRemoteDoc = {
              revision: nextRev,
              state: args.state,
              lastSavedAt: serverSavedAt,
              updatedAt: serverSavedAt,
            };
            return { id: "doc_1", revision: nextRev, unchanged: false };
          }
          return null;
        },
      } as unknown as ConvexReactClient;

      let latestObservedState: UnifiedCanvasState | null = null;
      let capturedDispatch: React.Dispatch<CanvasAction> | null = null;

      function CanvasProbe() {
        const { state, dispatch } = useCanvas();
        latestObservedState = state;
        capturedDispatch = dispatch;
        return null;
      }

      const container = happyWindow.document.createElement("div");
      happyWindow.document.body.appendChild(container);
      const root1 = createRoot(container as unknown as HTMLElement);

      await act(async () => {
        root1.render(
          React.createElement(
            ConvexProvider,
            { client: fakeConvexClient },
            React.createElement(
              CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
              { projectId },
              React.createElement(CanvasProbe),
            ),
          ),
        );
      });

      assert.ok(capturedDispatch, "probe must capture dispatch");

      if (includeDirtyDraftFirst) {
        // Small edit that fits in localStorage and writes `source: "local"` with a newer savedAt.
        await act(async () => {
          capturedDispatch!({
            type: "UPDATE_ITEM",
            itemId: "n1",
            changes: { text: "t1-dirty-draft" },
          });
        });
        // Flush local debounce (500ms) while staying well inside the 8s Convex debounce.
        await advanceVirtualTimers(700);
        assert.equal(saveCanvasCalls.length, 0, "Convex save must not have fired yet");
        const midMeta = loadCanvasSyncMetadata(projectId);
        assert.equal(midMeta?.source, "local", "dirty T1 draft must be recorded in localStorage");
        assert.equal(midMeta?.revision, 1);
      }

      // Now fill localStorage quota so the next (larger) edit cannot be stored locally.
      const existingCachedLen = backingStore.get(`studio-os:canvas-v3:${projectId}`)?.length ?? 0;
      canvasQuotaLimitBytes = existingCachedLen + 20;

      const bigSavedText = `saved-rev-2-${"X".repeat(256)}`;
      await act(async () => {
        capturedDispatch!({
          type: "UPDATE_ITEM",
          itemId: "n1",
          changes: { text: bigSavedText },
        });
      });

      // Local debounce runs and hits QuotaExceededError; then Convex debounce runs and saves rev 2.
      await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
      assert.equal(saveCanvasCalls.length, 1, "Convex save must succeed at rev 2 despite local quota error");
      assert.equal(currentRemoteDoc.revision, 2);

      // The old cached body must NOT be stamped with revision 2, and stale cache must be cleared.
      assert.equal(
        loadCanvasSyncMetadata(projectId),
        null,
        "stale cache metadata must be cleared instead of stamping rev 2 over stale body",
      );
      assert.equal(
        loadSavedUnifiedCanvas(projectId),
        null,
        "stale cached body must be cleared once Convex durably saved rev 2",
      );

      await act(async () => {
        root1.unmount();
      });
      assert.equal(saveCanvasCalls.length, 1, "unmounting after successful rev 2 save must not save again");

      // Simulate full browser reload with Convex serving rev 2.
      const saveCallsBeforeReload = saveCanvasCalls.length;
      const root2 = createRoot(container as unknown as HTMLElement);
      await act(async () => {
        root2.render(
          React.createElement(
            ConvexProvider,
            { client: fakeConvexClient },
            React.createElement(
              CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
              { projectId },
              React.createElement(CanvasProbe),
            ),
          ),
        );
      });

      const reloadedNote = (
        (latestObservedState as UnifiedCanvasState | null)?.items.find((i) => i.id === "n1") as
          | NoteItem
          | undefined
      );
      assert.equal(
        reloadedNote?.text,
        bigSavedText,
        `reloaded canvas (${projectId}) must adopt saved rev 2 edit from Convex`,
      );

      await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 2_000);
      assert.equal(
        saveCanvasCalls.length,
        saveCallsBeforeReload,
        `reload (${projectId}) must NEVER upload stale browser cache over saved Convex rev 2`,
      );
      assert.equal(currentRemoteDoc.revision, 2, "Convex revision must remain at rev 2");

      await act(async () => {
        root2.unmount();
      });
      assert.equal(
        saveCanvasCalls.length,
        saveCallsBeforeReload,
        `unmount after reload (${projectId}) must call saveCanvas 0 times`,
      );
      container.remove();
    };

    // Scenario A: clean cache at rev 1 -> quota fail on edit -> Convex saves rev 2 -> reload.
    await runScenario("proof-quota-clean-then-save", false);
    // Scenario B: dirty local T1 draft -> quota fail on rev 2 edit -> Convex saves rev 2 -> reload.
    await runScenario("proof-quota-dirty-t1-then-save", true);

    // Codex P1 round-2 repro: 3-edit save-ack race!
    // Edit 1 is in-flight to Convex; Edit 2 is cached in localStorage; Edit 3 is pending the
    // 500ms local save timer. When Convex acknowledges Edit 1:
    //   - Normal storage: Edit 3 is persisted immediately (never replaced with Edit 1); abrupt
    //     reload preserves Edit 3 and pushes Edit 3 over rev 2.
    //   - Quota-fail on Edit 3: Edit 2 remains safely cached in localStorage (never replaced with
    //     Edit 1 and never cleared); abrupt reload preserves Edit 2 and pushes Edit 2 over rev 2.
    //   - Quota-fail on Edit 1, 2 & 3 (stale pre-Edit-1 cache): stale cache is cleared on Edit 1
    //     ack so abrupt reload adopts Convex rev 2 (Edit 1).
    const runThreeEditAckRace = async (
      projectId: string,
      mode: "normal" | "quota-on-edit3" | "quota-all-edits",
    ) => {
      backingStore.clear();
      canvasQuotaLimitBytes = Number.POSITIVE_INFINITY;
      scheduledTimers.clear();

      const serverTimeRev1 = Date.now() - 60_000;
      const rev1State: UnifiedCanvasState = {
        ...createEmptyCanvas(),
        items: [makeNote("n1", 0, 0, "rev-1-initial")],
      };

      assert.equal(saveUnifiedCanvas(projectId, rev1State, { touchSyncMeta: false }), true);
      saveCanvasSyncMetadata(projectId, {
        revision: 1,
        savedAt: serverTimeRev1,
        source: "remote",
        contentHash: hashCanvasPersistState(rev1State),
      });

      let currentRemoteDoc: {
        revision: number;
        state: unknown;
        lastSavedAt: number;
        updatedAt: number;
      } = {
        revision: 1,
        state: encodeStoredCanvasState(rev1State),
        lastSavedAt: serverTimeRev1,
        updatedAt: serverTimeRev1,
      };
      const saveCanvasCalls: Array<Record<string, unknown>> = [];
      let releaseFirstSave: (() => void) | null = null;
      let firstSaveInFlight = false;

      const fakeConvexClient = {
        watchQuery(query: FunctionReference<"query">) {
          const name = getFunctionName(query);
          return {
            onUpdate: () => () => {},
            localQueryResult: () => {
              if (name === "users:current") return { _id: "user_proof_1", name: "Proof User" };
              if (name === "projects:getBySlug") return { _id: `proj_${projectId}`, slug: projectId };
              if (name === "projects:loadCanvas") return currentRemoteDoc;
              return null;
            },
            localQueryLogs: () => undefined,
          };
        },
        async mutation(mutationRef: FunctionReference<"mutation">, args: Record<string, unknown>) {
          const name = getFunctionName(mutationRef);
          if (name === "projects:saveCanvas") {
            saveCanvasCalls.push(args);
            const callIndex = saveCanvasCalls.length;
            if (callIndex === 1) {
              firstSaveInFlight = true;
              await new Promise<void>((resolve) => {
                releaseFirstSave = resolve;
              });
              firstSaveInFlight = false;
            }
            const nextRev = currentRemoteDoc.revision + 1;
            const serverSavedAt = Date.now();
            currentRemoteDoc = {
              revision: nextRev,
              state: args.state,
              lastSavedAt: serverSavedAt,
              updatedAt: serverSavedAt,
            };
            return { id: "doc_1", revision: nextRev, unchanged: false };
          }
          return null;
        },
      } as unknown as ConvexReactClient;

      let latestObservedState: UnifiedCanvasState | null = null;
      let capturedDispatch: React.Dispatch<CanvasAction> | null = null;

      function CanvasProbe() {
        const { state, dispatch } = useCanvas();
        latestObservedState = state;
        capturedDispatch = dispatch;
        return null;
      }

      const container = happyWindow.document.createElement("div");
      happyWindow.document.body.appendChild(container);
      const root1 = createRoot(container as unknown as HTMLElement);

      await act(async () => {
        root1.render(
          React.createElement(
            ConvexProvider,
            { client: fakeConvexClient },
            React.createElement(
              CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
              { projectId },
              React.createElement(CanvasProbe),
            ),
          ),
        );
      });

      assert.ok(capturedDispatch, "probe must capture dispatch");

      if (mode === "quota-all-edits") {
        const existingLen = backingStore.get(`studio-os:canvas-v3:${projectId}`)?.length ?? 0;
        canvasQuotaLimitBytes = existingLen + 10;
      }

      // Edit 1: dispatch and advance past the 8s Convex debounce so Edit 1 is IN-FLIGHT to Convex.
      const edit1Text = mode === "quota-all-edits" ? `edit-1-${"A".repeat(120)}` : "edit-1-inflight";
      await act(async () => {
        capturedDispatch!({ type: "UPDATE_ITEM", itemId: "n1", changes: { text: edit1Text } });
      });
      await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 100);
      assert.equal(saveCanvasCalls.length, 1, `${mode}: Edit 1 Convex save must be in-flight`);
      assert.equal(firstSaveInFlight, true, `${mode}: Edit 1 save promise must still be pending`);

      // Edit 2: dispatch while Edit 1 is in-flight, and advance 600ms so localStorage caches Edit 2.
      const edit2Text = mode === "quota-all-edits" ? `edit-2-${"B".repeat(180)}` : "edit-2-cached-draft";
      await act(async () => {
        capturedDispatch!({ type: "UPDATE_ITEM", itemId: "n1", changes: { text: edit2Text } });
      });
      await advanceVirtualTimers(600);
      if (mode !== "quota-all-edits") {
        const cachedAfterEdit2 = loadSavedUnifiedCanvas(projectId);
        const noteAfterEdit2 = cachedAfterEdit2?.items.find((i) => i.id === "n1") as NoteItem | undefined;
        assert.equal(noteAfterEdit2?.text, edit2Text, `${mode}: Edit 2 must be cached in localStorage`);
      }

      if (mode === "quota-on-edit3") {
        // Fill quota right above Edit 2's size so larger Edit 3 fails QuotaExceededError.
        const edit2Len = backingStore.get(`studio-os:canvas-v3:${projectId}`)?.length ?? 0;
        canvasQuotaLimitBytes = edit2Len + 10;
      }

      // Edit 3: dispatch while Edit 1 is STILL in-flight, and do NOT flush the 500ms local timer yet!
      const edit3Text =
        mode === "normal" ? "edit-3-pending-timer" : `edit-3-oversized-${"C".repeat(300)}`;
      await act(async () => {
        capturedDispatch!({ type: "UPDATE_ITEM", itemId: "n1", changes: { text: edit3Text } });
      });

      // Now Convex acknowledges Edit 1 (rev 2) BEFORE Edit 3's 500ms local timer fires!
      assert.ok(releaseFirstSave, "first save resolver must be captured");
      await act(async () => {
        releaseFirstSave!();
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(currentRemoteDoc.revision, 2, `${mode}: Edit 1 acknowledged at rev 2`);

      // Snapshot localStorage & Convex doc IMMEDIATELY after Edit 1's ack (simulating an abrupt
      // reload/crash in that exact window BEFORE Edit 3's local timer or unmount flush can run!).
      const abruptReloadSnapshot = new Map(backingStore);
      const abruptRemoteDoc = { ...currentRemoteDoc };

      const cachedAfterAck = loadSavedUnifiedCanvas(projectId);
      const cachedNoteAfterAck = cachedAfterAck?.items.find((i) => i.id === "n1") as NoteItem | undefined;
      const metaAfterAck = loadCanvasSyncMetadata(projectId);

      if (mode === "normal") {
        assert.equal(
          cachedNoteAfterAck?.text,
          edit3Text,
          "normal: Edit 1 ack must persist Edit 3 immediately and NEVER overwrite cache with Edit 1",
        );
        assert.equal(metaAfterAck?.revision, 2);
        assert.equal(metaAfterAck?.source, "local");
        assert.equal(metaAfterAck?.contentHash, hashCanvasPersistState(cachedAfterAck!));
      } else if (mode === "quota-on-edit3") {
        assert.equal(
          cachedNoteAfterAck?.text,
          edit2Text,
          "quota-on-edit3: Edit 1 ack must PRESERVE cached Edit 2 (never replace with Edit 1 and never clear!)",
        );
        assert.equal(metaAfterAck?.revision, 2);
        assert.equal(metaAfterAck?.source, "local");
        assert.equal(metaAfterAck?.contentHash, hashCanvasPersistState(cachedAfterAck!));
      } else {
        assert.equal(
          cachedAfterAck,
          null,
          "quota-all-edits: stale pre-Edit-1 cache must be cleared so reload adopts Convex rev 2",
        );
        assert.equal(metaAfterAck, null);
      }

      // Tear down root1 cleanly, then restore the exact abrupt-reload snapshot of localStorage
      // and Convex (still at rev 2, before any unmount flush) for the fresh browser session.
      await act(async () => {
        root1.unmount();
      });
      scheduledTimers.clear();
      backingStore.clear();
      for (const [k, v] of abruptReloadSnapshot.entries()) {
        backingStore.set(k, v);
      }
      currentRemoteDoc = { ...abruptRemoteDoc };
      canvasQuotaLimitBytes = Number.POSITIVE_INFINITY;
      const callsBeforeReload = saveCanvasCalls.length;

      // Mount root2 to simulate abrupt browser reload against Convex rev 2 (Edit 1).
      const root2 = createRoot(container as unknown as HTMLElement);
      await act(async () => {
        root2.render(
          React.createElement(
            ConvexProvider,
            { client: fakeConvexClient },
            React.createElement(
              CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
              { projectId },
              React.createElement(CanvasProbe),
            ),
          ),
        );
      });

      const reloadedNote = (latestObservedState as UnifiedCanvasState | null)?.items.find(
        (i) => i.id === "n1",
      ) as NoteItem | undefined;

      if (mode === "normal") {
        assert.equal(reloadedNote?.text, edit3Text, "normal: abrupt reload must preserve Edit 3");
        assert.equal(
          saveCanvasCalls.length,
          callsBeforeReload + 1,
          "normal: reload must push preserved Edit 3 draft on top of rev 2",
        );
        assert.equal(currentRemoteDoc.revision, 3);
      } else if (mode === "quota-on-edit3") {
        assert.equal(reloadedNote?.text, edit2Text, "quota-on-edit3: abrupt reload must preserve Edit 2");
        assert.equal(
          saveCanvasCalls.length,
          callsBeforeReload + 1,
          "quota-on-edit3: reload must upload preserved Edit 2 draft over rev 2",
        );
        assert.equal(currentRemoteDoc.revision, 3);
      } else {
        assert.equal(reloadedNote?.text, edit1Text, "quota-all-edits: abrupt reload must adopt Edit 1 from Convex");
        await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
        assert.equal(
          saveCanvasCalls.length,
          callsBeforeReload,
          "quota-all-edits: reload must not upload stale pre-Edit-1 cache over rev 2",
        );
        assert.equal(currentRemoteDoc.revision, 2);
      }

      await act(async () => {
        root2.unmount();
      });
      container.remove();
    };

    await runThreeEditAckRace("proof-3edit-race-normal", "normal");
    await runThreeEditAckRace("proof-3edit-race-quota-edit3", "quota-on-edit3");
    await runThreeEditAckRace("proof-3edit-race-quota-all", "quota-all-edits");
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    if (savedConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
    else process.env.NEXT_PUBLIC_CONVEX_URL = savedConvexUrl;
    for (const key of domKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    await happyWindow.close();
  }
}

async function testRevisionNineToTenFullStoragePreservesDraftOnReload() {
  // Codex P1 round-3 repro:
  // When Convex revision advances from 9 -> 10 while localStorage is completely full:
  //   (a) Byte-exact origin quota (0 bytes free, padded slot): fixed-width metadata slot
  //       updates 9 -> 10 in-place with 0 additional bytes directly in localStorage; reload
  //       (even in a new tab without sessionStorage) preserves Edit 2 and pushes rev 11.
  //   (b) Legacy unpadded revision 9 slot + 0 bytes free: ultra-compact fallback shrinks
  //       the slot so 9 -> 10 still lands in localStorage without exceeding quota.
  //   (c) Hard-blocked localStorage (every setItem throws once full): sessionStorage fallback
  //       captures rev 10 metadata so same-tab reload preserves Edit 2 and pushes rev 11.
  //   (d) Multi-tab / agent rev 9 -> 10 (this browser never confirmed rev 10): reload STILL
  //       adopts remote rev 10 cleanly.
  const happyWindow = new Window({ url: "http://localhost:3000/canvas?project=proof-rev9-to-10" });
  const domKeys = [
    "window",
    "document",
    "localStorage",
    "sessionStorage",
    "Node",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "PointerEvent",
    "ResizeObserver",
    "MutationObserver",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "self",
    "navigator",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of domKeys) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const savedConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  type ScheduledTimer = { id: number; dueAt: number; fn: () => void; cleared: boolean };
  let virtualNow = 0;
  let nextTimerId = 300_000;
  const scheduledTimers = new Map<number, ScheduledTimer>();

  const fakeSetTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const ms = typeof delay === "number" && Number.isFinite(delay) ? delay : 0;
    if (ms < 200) {
      return realSetTimeout(handler as (...a: unknown[]) => void, ms, ...args);
    }
    const id = nextTimerId++;
    const fn =
      typeof handler === "function"
        ? () => (handler as (...a: unknown[]) => void)(...args)
        : () => {};
    scheduledTimers.set(id, { id, dueAt: virtualNow + ms, fn, cleared: false });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;

  const fakeClearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    const numericId = Number(id);
    const entry = scheduledTimers.get(numericId);
    if (entry) {
      entry.cleared = true;
      scheduledTimers.delete(numericId);
      return;
    }
    realClearTimeout(id);
  }) as typeof clearTimeout;

  const fakeSetInterval = (() => nextTimerId++) as unknown as typeof setInterval;
  const fakeClearInterval = (() => {}) as unknown as typeof clearInterval;

  const advanceVirtualTimers = async (deltaMs: number) => {
    const target = virtualNow + deltaMs;
    while (true) {
      let nextDue: ScheduledTimer | null = null;
      for (const timer of scheduledTimers.values()) {
        if (!timer.cleared && timer.dueAt <= target) {
          if (!nextDue || timer.dueAt < nextDue.dueAt) {
            nextDue = timer;
          }
        }
      }
      if (!nextDue) break;
      scheduledTimers.delete(nextDue.id);
      virtualNow = nextDue.dueAt;
      await act(async () => {
        nextDue!.fn();
        await Promise.resolve();
      });
    }
    virtualNow = target;
  };

  const localStore = new Map<string, string>();
  const sessionStore = new Map<string, string>();
  let originQuotaChars = Number.POSITIVE_INFINITY;
  let blockAllLocalWrites = false;

  const totalLocalChars = () => {
    let total = 0;
    for (const [k, v] of localStore.entries()) {
      total += k.length + v.length;
    }
    return total;
  };

  const originQuotaStorage: Storage = {
    get length() {
      return localStore.size;
    },
    clear() {
      localStore.clear();
    },
    getItem(key: string) {
      return localStore.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(localStore.keys())[index] ?? null;
    },
    removeItem(key: string) {
      localStore.delete(key);
    },
    setItem(key: string, value: string) {
      if (blockAllLocalWrites) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      const prev = localStore.get(key);
      const prevChars = prev !== undefined ? key.length + prev.length : 0;
      const nextChars = key.length + value.length;
      if (totalLocalChars() - prevChars + nextChars > originQuotaChars) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      localStore.set(key, value);
    },
  };

  const fakeSessionStorage: Storage = {
    get length() {
      return sessionStore.size;
    },
    clear() {
      sessionStore.clear();
    },
    getItem(key: string) {
      return sessionStore.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(sessionStore.keys())[index] ?? null;
    },
    removeItem(key: string) {
      sessionStore.delete(key);
    },
    setItem(key: string, value: string) {
      sessionStore.set(key, value);
    },
  };

  try {
    for (const key of domKeys) {
      const val =
        key === "window" || key === "self"
          ? happyWindow
          : key === "localStorage"
            ? originQuotaStorage
            : key === "sessionStorage"
              ? fakeSessionStorage
              : key === "IS_REACT_ACT_ENVIRONMENT"
                ? true
                : (happyWindow as unknown as Record<string, unknown>)[key];
      if (val !== undefined) {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    }
    Object.defineProperty(happyWindow, "localStorage", { value: originQuotaStorage, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "sessionStorage", { value: fakeSessionStorage, configurable: true, writable: true });

    globalThis.setTimeout = fakeSetTimeout;
    globalThis.clearTimeout = fakeClearTimeout;
    globalThis.setInterval = fakeSetInterval;
    globalThis.clearInterval = fakeClearInterval;
    Object.defineProperty(happyWindow, "setTimeout", { value: fakeSetTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearTimeout", { value: fakeClearTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "setInterval", { value: fakeSetInterval, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearInterval", { value: fakeClearInterval, configurable: true, writable: true });

    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-canvas-sync.convex.cloud";

    // (b) Unit check: legacy unpadded revision-9 slot with 0 free bytes still bumps 9 -> 10 in localStorage.
    {
      localStore.clear();
      sessionStore.clear();
      originQuotaChars = Number.POSITIVE_INFINITY;
      blockAllLocalWrites = false;
      const legacyProjectId = "proof-legacy-unpadded-9-to-10";
      const legacySyncKey = `${CANVAS_V3_SYNC_PREFIX}${legacyProjectId}`;
      const legacyRaw = JSON.stringify({
        revision: 9,
        savedAt: 1_700_000_000_000,
        source: "local",
        contentHash: "0123456789abcdef",
      });
      localStore.set(legacySyncKey, legacyRaw);
      originQuotaChars = totalLocalChars(); // literally 0 free bytes!

      const saved = saveCanvasSyncMetadata(legacyProjectId, {
        revision: 10,
        savedAt: 1_700_000_000_001,
        source: "local",
        contentHash: "0123456789abcdef",
      });
      assert.equal(saved, true, "legacy unpadded rev 9 -> 10 must succeed in localStorage at 0 free bytes");
      assert.equal(sessionStore.size, 0, "legacy unpadded fallback must land in localStorage, not sessionStorage");
      const loaded = loadCanvasSyncMetadata(legacyProjectId);
      assert.deepEqual(loaded, {
        revision: 10,
        savedAt: 1_700_000_000_001,
        source: "local",
        contentHash: "0123456789abcdef",
      });
    }

    const runRev9To10Scenario = async (
      projectId: string,
      quotaMode: "byte-exact-zero-free" | "hard-blocked-all-local-writes",
    ) => {
      localStore.clear();
      sessionStore.clear();
      originQuotaChars = Number.POSITIVE_INFINITY;
      blockAllLocalWrites = false;
      scheduledTimers.clear();

      const serverTimeRev9 = Date.now() - 60_000;
      const rev9State: UnifiedCanvasState = {
        ...createEmptyCanvas(),
        items: [makeNote("n1", 0, 0, "rev-9-initial")],
      };

      assert.equal(saveUnifiedCanvas(projectId, rev9State, { touchSyncMeta: false }), true);
      assert.equal(
        saveCanvasSyncMetadata(projectId, {
          revision: 9,
          savedAt: serverTimeRev9,
          source: "remote",
          contentHash: hashCanvasPersistState(rev9State),
        }),
        true,
      );
      const paddedRev9Len = localStore.get(`${CANVAS_V3_SYNC_PREFIX}${projectId}`)?.length ?? 0;
      assert.equal(
        paddedRev9Len,
        CANVAS_SYNC_METADATA_SLOT_CHARS,
        "initial rev 9 sync metadata must reserve fixed-width slot",
      );

      let currentRemoteDoc: {
        revision: number;
        state: unknown;
        lastSavedAt: number;
        updatedAt: number;
      } = {
        revision: 9,
        state: encodeStoredCanvasState(rev9State),
        lastSavedAt: serverTimeRev9,
        updatedAt: serverTimeRev9,
      };
      const saveCanvasCalls: Array<Record<string, unknown>> = [];
      let releaseFirstSave: (() => void) | null = null;

      const fakeConvexClient = {
        watchQuery(query: FunctionReference<"query">) {
          const name = getFunctionName(query);
          return {
            onUpdate: () => () => {},
            localQueryResult: () => {
              if (name === "users:current") return { _id: "user_proof_1", name: "Proof User" };
              if (name === "projects:getBySlug") return { _id: `proj_${projectId}`, slug: projectId };
              if (name === "projects:loadCanvas") return currentRemoteDoc;
              return null;
            },
            localQueryLogs: () => undefined,
          };
        },
        async mutation(mutationRef: FunctionReference<"mutation">, args: Record<string, unknown>) {
          const name = getFunctionName(mutationRef);
          if (name === "projects:saveCanvas") {
            saveCanvasCalls.push(args);
            if (saveCanvasCalls.length === 1) {
              await new Promise<void>((resolve) => {
                releaseFirstSave = resolve;
              });
            }
            const nextRev = currentRemoteDoc.revision + 1;
            const serverSavedAt = Date.now();
            currentRemoteDoc = {
              revision: nextRev,
              state: args.state,
              lastSavedAt: serverSavedAt,
              updatedAt: serverSavedAt,
            };
            return { id: "doc_1", revision: nextRev, unchanged: false };
          }
          return null;
        },
      } as unknown as ConvexReactClient;

      let latestObservedState: UnifiedCanvasState | null = null;
      let capturedDispatch: React.Dispatch<CanvasAction> | null = null;

      function CanvasProbe() {
        const { state, dispatch } = useCanvas();
        latestObservedState = state;
        capturedDispatch = dispatch;
        return null;
      }

      const container = happyWindow.document.createElement("div");
      happyWindow.document.body.appendChild(container);
      const root1 = createRoot(container as unknown as HTMLElement);

      await act(async () => {
        root1.render(
          React.createElement(
            ConvexProvider,
            { client: fakeConvexClient },
            React.createElement(
              CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
              { projectId },
              React.createElement(CanvasProbe),
            ),
          ),
        );
      });

      assert.ok(capturedDispatch, "probe must capture dispatch");

      // Edit 1 starts saving to Convex (expectedRevision = 9 -> will ack as revision 10).
      await act(async () => {
        capturedDispatch!({ type: "UPDATE_ITEM", itemId: "n1", changes: { text: "edit-1-rev-10" } });
      });
      await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 100);
      assert.equal(saveCanvasCalls.length, 1, `${quotaMode}: Edit 1 must be in-flight`);
      assert.equal(saveCanvasCalls[0]?.expectedRevision, 9);

      // Edit 2 is cached to localStorage while Edit 1 is in-flight.
      const edit2Text = "edit-2-newer-draft-must-survive";
      await act(async () => {
        capturedDispatch!({ type: "UPDATE_ITEM", itemId: "n1", changes: { text: edit2Text } });
      });
      await advanceVirtualTimers(600);
      assert.equal(
        (loadSavedUnifiedCanvas(projectId)?.items.find((i) => i.id === "n1") as NoteItem | undefined)?.text,
        edit2Text,
        `${quotaMode}: Edit 2 must be cached in localStorage`,
      );

      // Fill storage completely right before Edit 1 acknowledges revision 10!
      if (quotaMode === "byte-exact-zero-free") {
        originQuotaChars = totalLocalChars(); // literally 0 free bytes!
      } else {
        blockAllLocalWrites = true; // even 0-byte-delta writes throw QuotaExceededError!
      }

      // Now Edit 1 acks at revision 10 (9 -> 10 digit growth!).
      assert.ok(releaseFirstSave, "first save resolver must be captured");
      await act(async () => {
        releaseFirstSave!();
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(currentRemoteDoc.revision, 10, `${quotaMode}: Convex advanced 9 -> 10`);

      if (quotaMode === "byte-exact-zero-free") {
        const rawSyncAfter = localStore.get(`${CANVAS_V3_SYNC_PREFIX}${projectId}`) ?? "";
        assert.equal(
          rawSyncAfter.length,
          CANVAS_SYNC_METADATA_SLOT_CHARS,
          "byte-exact-zero-free: rev 9 -> 10 must keep exact fixed slot length (0 additional bytes)",
        );
        assert.equal(sessionStore.size, 0, "byte-exact-zero-free: must not need sessionStorage fallback");
      } else {
        assert.ok(
          sessionStore.get(`${CANVAS_V3_SYNC_PREFIX}${projectId}`),
          "hard-blocked: sessionStorage fallback must record rev 10 metadata",
        );
      }

      const metaAfterAck = loadCanvasSyncMetadata(projectId);
      assert.equal(metaAfterAck?.revision, 10, `${quotaMode}: sync metadata must advance to rev 10`);
      assert.equal(metaAfterAck?.source, "local");

      // Snapshot browser state immediately after ack (before unmount flush can run).
      const localSnapshot = new Map(localStore);
      const sessionSnapshot =
        quotaMode === "byte-exact-zero-free" ? new Map<string, string>() : new Map(sessionStore);
      const remoteSnapshot = { ...currentRemoteDoc };

      await act(async () => {
        root1.unmount();
      });

      scheduledTimers.clear();
      localStore.clear();
      sessionStore.clear();
      for (const [k, v] of localSnapshot.entries()) localStore.set(k, v);
      for (const [k, v] of sessionSnapshot.entries()) sessionStore.set(k, v);
      currentRemoteDoc = { ...remoteSnapshot };
      originQuotaChars = Number.POSITIVE_INFINITY;
      blockAllLocalWrites = false;
      const callsBeforeReload = saveCanvasCalls.length;

      // Simulate reload against Convex rev 10 (Edit 1).
      const root2 = createRoot(container as unknown as HTMLElement);
      await act(async () => {
        root2.render(
          React.createElement(
            ConvexProvider,
            { client: fakeConvexClient },
            React.createElement(
              CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
              { projectId },
              React.createElement(CanvasProbe),
            ),
          ),
        );
      });

      const reloadedNote = (latestObservedState as UnifiedCanvasState | null)?.items.find(
        (i) => i.id === "n1",
      ) as NoteItem | undefined;
      assert.equal(
        reloadedNote?.text,
        edit2Text,
        `${quotaMode}: reload after rev 9 -> 10 must preserve Edit 2 and NOT replace with Edit 1`,
      );
      assert.equal(
        saveCanvasCalls.length,
        callsBeforeReload + 1,
        `${quotaMode}: reload must push preserved Edit 2 over rev 10`,
      );
      assert.equal(currentRemoteDoc.revision, 11, `${quotaMode}: Edit 2 must land as rev 11`);

      await act(async () => {
        root2.unmount();
      });
      container.remove();
    };

    await runRev9To10Scenario("proof-rev9-to-10-byte-exact", "byte-exact-zero-free");
    await runRev9To10Scenario("proof-rev9-to-10-hard-blocked", "hard-blocked-all-local-writes");

    // (d) Multi-tab / agent safety invariant: a genuine rev 9 unsynced draft where THIS browser
    //     never confirmed rev 10 still adopts remote rev 10 on reload.
    const tabADraft: UnifiedCanvasState = {
      ...createEmptyCanvas(),
      items: [makeNote("n1", 0, 0, "tab-a-offline-rev9-draft")],
    };
    const agentRev10: UnifiedCanvasState = {
      ...createEmptyCanvas(),
      items: [makeNote("n1", 0, 0, "agent-rev10-edit")],
    };
    const multiTabDecision = decideSignedInCanvasSource({
      localMeta: {
        revision: 9,
        savedAt: Date.now() + 10_000,
        source: "local",
        contentHash: hashCanvasPersistState(tabADraft),
      },
      remoteDoc: makeRemoteDoc(10, Date.now(), agentRev10),
      localStateHash: hashCanvasPersistState(tabADraft),
    });
    assert.equal(
      multiTabDecision,
      "adopt-remote",
      "genuine rev 9 local draft must still adopt newer rev 10 from another tab/agent",
    );
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    if (savedConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
    else process.env.NEXT_PUBLIC_CONVEX_URL = savedConvexUrl;
    for (const key of domKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    await happyWindow.close();
  }
}

function makeSizedScreenTree(screenIndex: number, targetApproxBytes: number): DesignNode {
  const children: DesignNode[] = [];
  let rowIndex = 0;
  // Build realistic nested card rows until the single screen reaches targetApproxBytes.
  while (true) {
    children.push({
      id: `s${screenIndex}-row-${rowIndex}`,
      type: "frame",
      name: `Section ${rowIndex}`,
      style: {
        display: "flex",
        flexDirection: "row",
        gap: 16,
        padding: { top: 20, right: 24, bottom: 20, left: 24 },
        background: "#FFFFFF",
        borderRadius: 12,
      },
      children: [
        {
          id: `s${screenIndex}-title-${rowIndex}`,
          type: "text",
          name: `Heading ${rowIndex}`,
          content: { text: `Screen ${screenIndex} metric card ${rowIndex} — weekly activity summary and status details` },
          style: { fontSize: 16, fontWeight: 600 },
        },
        {
          id: `s${screenIndex}-desc-${rowIndex}`,
          type: "text",
          name: `Subtitle ${rowIndex}`,
          content: { text: `Operational notes for panel ${rowIndex} covering active workflows, latency targets, and recent checkpoints.` },
          style: { fontSize: 13, fontWeight: 400 },
        },
      ],
    });
    rowIndex += 1;
    if (rowIndex % 10 === 0) {
      const probe: DesignNode = {
        id: `s${screenIndex}-root`,
        type: "frame",
        name: `Screen ${screenIndex + 1}`,
        style: { display: "flex", flexDirection: "column", gap: 16, width: 1440, height: 960, background: "#F9FAFB" },
        children,
      };
      if (Buffer.byteLength(JSON.stringify(probe), "utf8") >= targetApproxBytes) {
        return probe;
      }
    }
  }
}

function testSixScreenGenerationDoesNotDuplicateTreesInPromptHistory() {
  // Codex P2 round-3 + P1 round-5 repro:
  // Applying a ~779 KiB six-screen generation to an empty canvas previously produced a ~1.43 MiB
  // Convex save payload (> 1 MiB limit) because PromptComposerV2 unconditionally duplicated all
  // screen trees inside `prompt.history[i].artboards`.
  // Verify `shouldEmbedPromptRunSnapshot` gates ONLY newly created PromptRuns against the 850 KiB
  // serialized post-REPLACE_SITE budget:
  // - Small normal runs embed `artboards` (restorable across reload).
  // - Oversized ~779 KiB 6-screen runs omit `artboards` on the new entry (keeping Convex payload
  //   < 900 KiB while preserving in-session Restore and clean post-reload Reuse).
  const screenCount = 6;
  const perScreenTargetBytes = Math.floor((779 * 1024) / screenCount);
  const siteId = "site-six-screen-proof";
  const artboards: ArtboardItem[] = Array.from({ length: screenCount }, (_, idx) => ({
    id: `ab-screen-${idx + 1}`,
    kind: "artboard",
    x: 1200 + idx * 1520,
    y: 100,
    width: 1440,
    height: 1780,
    zIndex: 1000 + idx,
    locked: false,
    siteId,
    breakpoint: "desktop",
    name: `Screen ${idx + 1}`,
    pageTree: makeSizedScreenTree(idx, perScreenTargetBytes),
    compiledCode: null,
    screenRole: `screen-${idx + 1}`,
    screenPurpose: `Screen ${idx + 1} primary workflow`,
  }));

  const rawArtboardsBytes = Buffer.byteLength(JSON.stringify(artboards), "utf8");
  assert.ok(
    rawArtboardsBytes >= 760 * 1024 && rawArtboardsBytes <= 820 * 1024,
    `6-screen artboards fixture must be ~779 KiB (got ${(rawArtboardsBytes / 1024).toFixed(1)} KiB)`,
  );

  // 1. Small normal run fits within MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES (850 KiB) -> embeds snapshot.
  const emptyCanvas = createEmptyCanvas();
  const smallArtboard: ArtboardItem = {
    id: "ab-small-1",
    kind: "artboard",
    x: 1200,
    y: 100,
    width: 1440,
    height: 1780,
    zIndex: 1000,
    locked: false,
    siteId: "site-small",
    breakpoint: "desktop",
    name: "Desktop 1440",
    pageTree: structuredClone(sampleTree),
    compiledCode: null,
  };
  const smallCandidateEntry: PromptRun = {
    id: "run-small-1",
    createdAt: "2026-12-08T00:00:00.000Z",
    prompt: "Design a minimalist studio portfolio",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-small",
    label: "Design a minimalist studio portfolio",
    artboards: [
      {
        breakpoint: "desktop",
        name: "Desktop 1440",
        pageTree: structuredClone(sampleTree),
        compiledCode: null,
      },
    ],
  };
  assert.equal(
    shouldEmbedPromptRunSnapshot({
      currentState: emptyCanvas,
      nextArtboards: [smallArtboard],
      candidatePromptEntry: smallCandidateEntry,
    }),
    true,
    "small normal run (<= 850 KiB) must embed promptEntry.artboards so it survives reload",
  );
  const reducedSmall = canvasReducer(createInitialReducerState(emptyCanvas), {
    type: "REPLACE_SITE",
    artboards: [smallArtboard],
    promptEntry: smallCandidateEntry,
  });
  const preparedSmall = prepareCanvasDocumentSave(reducedSmall);
  const reloadedSmall = normalizeRemoteCanvasState(
    JSON.parse(encodeStoredCanvasState(preparedSmall.state)),
  );
  assert.equal(reloadedSmall.prompt.history[0]?.artboards?.length, 1);
  assert.equal(
    canRestorePromptRun(reloadedSmall.prompt.history[0]!, undefined),
    true,
    "small new run with embedded snapshot must remain restorable after reload",
  );

  // 2. Large ~779 KiB 6-screen run exceeds MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES if duplicated -> omits artboards.
  const compactPromptEntry: PromptRun = {
    id: "run-six-screen",
    createdAt: "2026-12-08T00:00:00.000Z",
    prompt: "Design a 6-screen financial operations workspace",
    siteType: "auto",
    referenceItemIds: [],
    siteId,
    label: "6 screens — Design a 6-screen financial op",
  };
  const duplicatedPromptEntry: PromptRun = {
    ...compactPromptEntry,
    artboards: artboards.map((ab) => ({
      breakpoint: ab.breakpoint,
      name: ab.name,
      pageTree: structuredClone(ab.pageTree),
      compiledCode: null,
    })),
  };

  assert.equal(
    shouldEmbedPromptRunSnapshot({
      currentState: emptyCanvas,
      nextArtboards: artboards,
      candidatePromptEntry: duplicatedPromptEntry,
    }),
    false,
    "~779 KiB 6-screen run must NOT embed duplicate artboards in promptEntry (> 850 KiB budget)",
  );

  // Also verify budget accounts for existing canvas content + prior history (not just the new run in isolation).
  const stateNearBudget: UnifiedCanvasState = {
    ...emptyCanvas,
    prompt: {
      ...emptyCanvas.prompt,
      history: [
        {
          ...compactPromptEntry,
          id: "run-existing-heavy",
          artboards: artboards.slice(0, 5).map((ab) => ({
            breakpoint: ab.breakpoint,
            name: ab.name,
            pageTree: structuredClone(ab.pageTree),
            compiledCode: null,
          })),
        },
      ],
    },
  };
  const mediumScreen = artboards[0]!;
  const mediumCandidate: PromptRun = {
    id: "run-tips-over",
    createdAt: "2026-12-08T00:02:00.000Z",
    prompt: "Add another medium screen",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-medium",
    label: "Add another medium screen",
    artboards: [
      {
        breakpoint: mediumScreen.breakpoint,
        name: mediumScreen.name,
        pageTree: structuredClone(mediumScreen.pageTree),
        compiledCode: null,
      },
    ],
  };
  assert.equal(
    shouldEmbedPromptRunSnapshot({
      currentState: stateNearBudget,
      nextArtboards: [mediumScreen],
      candidatePromptEntry: mediumCandidate,
    }),
    false,
    "shouldEmbedPromptRunSnapshot must measure full post-REPLACE_SITE canvas including existing prompt.history",
  );

  // Applying the gated (metadata-only) PromptRun keeps Convex save payload well under 1 MiB (< 900 KiB).
  const reduced = canvasReducer(createInitialReducerState(emptyCanvas), {
    type: "REPLACE_SITE",
    artboards,
    promptEntry: compactPromptEntry,
  });

  const prepared = prepareCanvasDocumentSave(reduced);
  const wirePayload = encodeStoredCanvasState(prepared.state);
  const wireBytes = Buffer.byteLength(wirePayload, "utf8");
  assert.ok(
    wireBytes < 900 * 1024,
    `6-screen Convex save payload must stay well under 1 MiB (< 900 KiB), got ${(wireBytes / 1024).toFixed(1)} KiB`,
  );
  assert.equal(prepared.state.items.filter((i) => i.kind === "artboard").length, 6);
  assert.equal(prepared.state.prompt.history.length, 1);
  assert.equal(
    "artboards" in (prepared.state.prompt.history[0] as Record<string, unknown>),
    false,
    "oversized 6-screen prompt history entry must omit embedded artboard trees",
  );
  assert.equal(
    hashStoredCanvasState(wirePayload),
    prepared.contentHash,
    "Convex hashStoredCanvasState must match client prepareCanvasDocumentSave contentHash",
  );

  // Same-session Restore still works via sessionSnapshot; post-reload cleanly offers Reuse.
  assert.equal(
    canRestorePromptRun(prepared.state.prompt.history[0]!, artboards),
    true,
    "oversized 6-screen run must still offer in-session Restore via sessionRunSnapshots",
  );
  const restoredInSession = resolvePromptRunRestoreArtboards(
    prepared.state.prompt.history[0]!,
    artboards,
    [],
  );
  assert.equal(restoredInSession?.length, 6);
  assert.equal(
    canRestorePromptRun(prepared.state.prompt.history[0]!, undefined),
    false,
    "oversized 6-screen run without persisted snapshot must offer Reuse after reload",
  );
  assert.equal(
    resolvePromptRunRestoreArtboards(prepared.state.prompt.history[0]!, undefined, []),
    null,
  );

  // 3. PromptComposerV2 source contract: budget-gate snapshot embedding & final apply size in both generation paths.
  assert.equal(MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES, 850 * 1024);
  assert.equal(MAX_CONVEX_CANVAS_APPLY_BYTES, 950 * 1024);
  const composerSrc = read("app/canvas-v1/components/PromptComposerV2.tsx");
  assert.match(
    composerSrc,
    /preparePromptRunApplyWithBudget\(/,
    "PromptComposerV2 must gate post-REPLACE_SITE canvas budget via preparePromptRunApplyWithBudget",
  );
  const budgetCallMatches = composerSrc.match(/preparePromptRunApplyWithBudget\(/g) ?? [];
  assert.ok(
    budgetCallMatches.length >= 2,
    `PromptComposerV2 must apply pre-REPLACE_SITE budget gating in both screen-set and variant generation paths (found ${budgetCallMatches.length})`,
  );
  assert.match(
    composerSrc,
    /recordSessionRunSnapshot\(/,
    "PromptComposerV2 must keep restore snapshots in session-only component state",
  );
}

function testGenerationRejectsOversizedFinalCanvasBeforeReplaceSite() {
  // Codex P2 final repro:
  // Even when the newly generated PromptRun omits `artboards`, the final post-REPLACE_SITE
  // Convex document can still exceed Convex's 1 MiB limit:
  //   (a) a ~779 KiB 6-screen result applied onto a project with one older saved run (~350 KiB)
  //       produces a ~1.07 MiB canvas;
  //   (b) a ~1.17 MiB 6-screen result applied onto an empty project produces a ~1.10 MiB canvas.
  // Verify `preparePromptRunApplyWithBudget` checks the final serialized canvas document size
  // against MAX_CONVEX_CANVAS_APPLY_BYTES (950 KiB) BEFORE REPLACE_SITE so generation refuses to
  // replace the canvas or report success when cloud autosave would fail.
  const emptyCanvas = createEmptyCanvas();

  const makeScreenSet = (totalApproxBytes: number, siteId: string): ArtboardItem[] => {
    const screenCount = 6;
    const perScreenTargetBytes = Math.floor(totalApproxBytes / screenCount);
    return Array.from({ length: screenCount }, (_, idx) => ({
      id: `ab-${siteId}-${idx + 1}`,
      kind: "artboard",
      x: 1200 + idx * 1520,
      y: 100,
      width: 1440,
      height: 1780,
      zIndex: 1000 + idx,
      locked: false,
      siteId,
      breakpoint: "desktop",
      name: `Screen ${idx + 1}`,
      pageTree: makeSizedScreenTree(idx, perScreenTargetBytes),
      compiledCode: null,
      screenRole: `screen-${idx + 1}`,
      screenPurpose: `Screen ${idx + 1} workflow`,
    }));
  };

  // 1. Small run on empty canvas -> ok: true, embedSnapshot: true.
  const smallArtboard: ArtboardItem = {
    id: "ab-apply-small",
    kind: "artboard",
    x: 1200,
    y: 100,
    width: 1440,
    height: 1780,
    zIndex: 1000,
    locked: false,
    siteId: "site-apply-small",
    breakpoint: "desktop",
    name: "Desktop 1440",
    pageTree: structuredClone(sampleTree),
    compiledCode: null,
  };
  const smallBaseEntry: PromptRun = {
    id: "run-apply-small",
    createdAt: "2026-12-08T00:00:00.000Z",
    prompt: "Minimalist studio portfolio",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-apply-small",
    label: "Minimalist studio portfolio",
  };
  const smallBudget = preparePromptRunApplyWithBudget({
    currentState: emptyCanvas,
    artboards: [smallArtboard],
    artboardsWithBaselines: [smallArtboard],
    basePromptEntry: smallBaseEntry,
  });
  assert.equal(smallBudget.ok, true, "small run must be allowed to apply");
  if (smallBudget.ok) {
    assert.equal(smallBudget.embedSnapshot, true, "small run must embed promptEntry.artboards");
    assert.equal(smallBudget.promptEntry.artboards?.length, 1);
    assert.ok(smallBudget.bytes <= MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES);
  }

  // 2. ~779 KiB 6-screen result on empty canvas -> ok: true, embedSnapshot: false, bytes <= 950 KiB (~733 KiB).
  const sixScreenArtboards = makeScreenSet(779 * 1024, "site-apply-six");
  const sixScreenBaseEntry: PromptRun = {
    id: "run-apply-six",
    createdAt: "2026-12-08T00:01:00.000Z",
    prompt: "Six-screen financial operations workspace",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-apply-six",
    label: "6 screens — Six-screen financial operation",
  };
  const sixScreenEmptyBudget = preparePromptRunApplyWithBudget({
    currentState: emptyCanvas,
    artboards: sixScreenArtboards,
    artboardsWithBaselines: sixScreenArtboards,
    basePromptEntry: sixScreenBaseEntry,
  });
  assert.equal(sixScreenEmptyBudget.ok, true, "~779 KiB 6-screen result on empty canvas must fit <= 950 KiB");
  if (sixScreenEmptyBudget.ok) {
    assert.equal(sixScreenEmptyBudget.embedSnapshot, false, "~779 KiB 6-screen result must omit embedded snapshot");
    assert.equal("artboards" in (sixScreenEmptyBudget.promptEntry as Record<string, unknown>), false);
    assert.ok(
      sixScreenEmptyBudget.bytes <= MAX_CONVEX_CANVAS_APPLY_BYTES,
      `expected serialized bytes <= 950 KiB, got ${(sixScreenEmptyBudget.bytes / 1024).toFixed(1)} KiB`,
    );
  }

  // 3. ~779 KiB 6-screen result on a canvas with one older saved run (~350 KiB) pushing final canvas to ~1.07 MiB -> ok: false.
  const olderSavedRunArtboards = makeScreenSet(350 * 1024, "site-older-saved").slice(0, 3).map((ab, idx) => ({
    ...ab,
    pageTree: makeSizedScreenTree(idx + 20, Math.floor((350 * 1024) / 3)),
  }));
  const existingLiveArtboard: ArtboardItem = {
    ...smallArtboard,
    id: "ab-existing-live",
    name: "Existing Live Design",
  };
  const canvasWithOlderSavedRun: UnifiedCanvasState = {
    ...emptyCanvas,
    items: [existingLiveArtboard],
    prompt: {
      ...emptyCanvas.prompt,
      history: [
        {
          id: "run-older-saved",
          createdAt: "2026-12-07T00:00:00.000Z",
          prompt: "Older saved workspace",
          siteType: "auto",
          referenceItemIds: [],
          siteId: "site-older-saved",
          label: "Older saved workspace",
          artboards: olderSavedRunArtboards.map((ab) => ({
            breakpoint: ab.breakpoint,
            name: ab.name,
            pageTree: structuredClone(ab.pageTree),
            compiledCode: null,
          })),
        },
      ],
    },
  };
  const sixScreenWithHistoryBudget = preparePromptRunApplyWithBudget({
    currentState: canvasWithOlderSavedRun,
    artboards: sixScreenArtboards,
    artboardsWithBaselines: sixScreenArtboards,
    basePromptEntry: sixScreenBaseEntry,
  });
  assert.equal(
    sixScreenWithHistoryBudget.ok,
    false,
    "~779 KiB 6-screen result + ~350 KiB older saved run (~1.07 MiB) must be rejected before REPLACE_SITE",
  );
  if (!sixScreenWithHistoryBudget.ok) {
    assert.equal(sixScreenWithHistoryBudget.maxBytes, MAX_CONVEX_CANVAS_APPLY_BYTES);
    assert.ok(
      sixScreenWithHistoryBudget.bytes > 1024 * 1024,
      `expected final canvas > 1 MiB (~1.07 MiB), got ${(sixScreenWithHistoryBudget.bytes / (1024 * 1024)).toFixed(2)} MiB`,
    );
    assert.match(sixScreenWithHistoryBudget.error, /950 KiB/);
    assert.doesNotMatch(sixScreenWithHistoryBudget.error, /1 MiB|MiB/i);
    assert.doesNotMatch(sixScreenWithHistoryBudget.error, /credit|quota/i);
  }
  // Guarded apply helper mirroring PromptComposerV2: only dispatches REPLACE_SITE when budget.ok.
  const applyIfWithinBudget = (
    initialState: UnifiedCanvasState,
    artboards: ArtboardItem[],
    basePromptEntry: PromptRun,
    enforceCloudSaveLimit = true,
  ) => {
    const budget = preparePromptRunApplyWithBudget({
      currentState: initialState,
      artboards,
      artboardsWithBaselines: artboards,
      basePromptEntry,
      enforceCloudSaveLimit,
    });
    let nextState = createInitialReducerState(initialState);
    if (budget.ok) {
      nextState = canvasReducer(nextState, {
        type: "REPLACE_SITE",
        artboards,
        promptEntry: budget.promptEntry,
      });
    }
    return { budget, nextState };
  };

  // Guarded apply leaves current canvas untouched when rejected.
  const { nextState: stateAfterRejectedWithHistory } = applyIfWithinBudget(
    canvasWithOlderSavedRun,
    sixScreenArtboards,
    sixScreenBaseEntry,
  );
  assert.deepEqual(
    stateAfterRejectedWithHistory.items.map((item) => item.id),
    ["ab-existing-live"],
    "rejected oversized generation must preserve the current canvas artboards",
  );
  assert.deepEqual(
    stateAfterRejectedWithHistory.prompt.history.map((run) => run.id),
    ["run-older-saved"],
    "rejected oversized generation must preserve existing prompt.history without appending a failed run",
  );

  // 4. ~1.17 MiB 6-screen result on an empty canvas producing ~1.10 MiB:
  //    (a) Cloud-synced project (enforceCloudSaveLimit: true) -> ok: false.
  const oversizedSixScreenArtboards = makeScreenSet(Math.floor(1.17 * 1024 * 1024), "site-apply-oversized");
  const oversizedBaseEntry: PromptRun = {
    ...sixScreenBaseEntry,
    id: "run-apply-oversized",
    siteId: "site-apply-oversized",
  };
  const { budget: oversizedBudget, nextState: stateAfterOversizedOnEmpty } = applyIfWithinBudget(
    emptyCanvas,
    oversizedSixScreenArtboards,
    oversizedBaseEntry,
    true,
  );
  assert.equal(
    oversizedBudget.ok,
    false,
    "~1.17 MiB 6-screen result producing ~1.10 MiB canvas on cloud-synced project must be rejected before REPLACE_SITE",
  );
  assert.equal(oversizedBudget.maxBytes, MAX_CONVEX_CANVAS_APPLY_BYTES);
  assert.ok(
    oversizedBudget.bytes > 1024 * 1024,
    `expected final canvas > 1 MiB (~1.10 MiB), got ${(oversizedBudget.bytes / (1024 * 1024)).toFixed(2)} MiB`,
  );
  assert.match(oversizedBudget.error, /950 KiB/);
  assert.doesNotMatch(oversizedBudget.error, /1 MiB|MiB/i);
  assert.doesNotMatch(oversizedBudget.error, /credit|quota/i);
  assert.equal(
    stateAfterOversizedOnEmpty.items.length,
    0,
    "rejected oversized generation on empty project must leave canvas empty",
  );
  assert.equal(
    stateAfterOversizedOnEmpty.prompt.history.length,
    0,
    "rejected oversized generation on empty project must not append to prompt.history",
  );

  //    (b) Local-only project (enforceCloudSaveLimit: false) with the exact same ~1.10 MiB 6-screen canvas -> ok: true!
  const { budget: localOversizedBudget, nextState: stateAfterLocalOversized } = applyIfWithinBudget(
    emptyCanvas,
    oversizedSixScreenArtboards,
    oversizedBaseEntry,
    false,
  );
  assert.equal(
    localOversizedBudget.ok,
    true,
    "local-only project (enforceCloudSaveLimit: false) must NOT be blocked by the 950 KiB Convex cloud cap",
  );
  if (localOversizedBudget.ok) {
    assert.equal(
      localOversizedBudget.embedSnapshot,
      false,
      "oversized local-only run still omits embedded snapshot to keep localStorage lean",
    );
    assert.ok(
      localOversizedBudget.bytes > 1024 * 1024,
      `expected local-only ~1.10 MiB canvas to apply cleanly, got ${(localOversizedBudget.bytes / (1024 * 1024)).toFixed(2)} MiB`,
    );
  }
  assert.equal(
    stateAfterLocalOversized.items.filter((item) => item.kind === "artboard").length,
    6,
    "local-only project must apply all 6 screens cleanly",
  );
  assert.equal(stateAfterLocalOversized.prompt.history.length, 1);

  //    (c) Exact boundary test for cloud-synced project:
  //        - 950 KiB (972,800 bytes) exact -> ok: true
  //        - 950 KiB + 1 byte (972,801 bytes) -> ok: false, error reports "951 KiB" and "950 KiB" (never "1 MiB" or "0.94 MiB")
  //        - ~0.94 MiB (963 KiB) -> ok: false, error reports "963 KiB" and "950 KiB" (never "0.94 MiB" or "1 MiB")
  const makeExactByteArtboard = (targetBytes: number, promptEntry: PromptRun): ArtboardItem => {
    const buildArtboard = (padLen: number): ArtboardItem => ({
      id: "ab-boundary-test",
      kind: "artboard",
      x: 1200,
      y: 100,
      width: 1440,
      height: 1780,
      zIndex: 1000,
      locked: false,
      siteId: promptEntry.siteId,
      breakpoint: "desktop",
      name: "Boundary Desktop",
      pageTree: {
        id: "boundary-root",
        type: "frame",
        name: "Root",
        style: { display: "flex", flexDirection: "column", width: 1440, height: 900, background: "#FFFFFF" },
        children: [
          {
            id: "boundary-text",
            type: "text",
            name: "Payload",
            content: { text: "x".repeat(padLen) },
            style: { fontSize: 16 },
          },
        ],
      },
      compiledCode: null,
    });
    const baseBytes = measurePostReplaceCanvasBytes({
      currentState: emptyCanvas,
      nextArtboards: [buildArtboard(0)],
      promptEntry,
    });
    const exact = buildArtboard(targetBytes - baseBytes);
    assert.equal(
      measurePostReplaceCanvasBytes({
        currentState: emptyCanvas,
        nextArtboards: [exact],
        promptEntry,
      }),
      targetBytes,
      `expected exact serialized payload of ${targetBytes} bytes`,
    );
    return exact;
  };
  const boundaryEntry: PromptRun = {
    id: "run-boundary-exact",
    createdAt: "2026-12-08T00:02:00.000Z",
    prompt: "Exact cloud boundary check",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-boundary-exact",
    label: "Exact cloud boundary check",
  };

  const atLimitArtboard = makeExactByteArtboard(MAX_CONVEX_CANVAS_APPLY_BYTES, boundaryEntry);
  const atLimitBudget = preparePromptRunApplyWithBudget({
    currentState: emptyCanvas,
    artboards: [atLimitArtboard],
    artboardsWithBaselines: [atLimitArtboard],
    basePromptEntry: boundaryEntry,
    enforceCloudSaveLimit: true,
  });
  assert.equal(atLimitBudget.ok, true, "exact 950 KiB (972,800 bytes) payload must be accepted");

  const overByOneArtboard = makeExactByteArtboard(MAX_CONVEX_CANVAS_APPLY_BYTES + 1, boundaryEntry);
  const overByOneBudget = preparePromptRunApplyWithBudget({
    currentState: emptyCanvas,
    artboards: [overByOneArtboard],
    artboardsWithBaselines: [overByOneArtboard],
    basePromptEntry: boundaryEntry,
    enforceCloudSaveLimit: true,
  });
  assert.equal(overByOneBudget.ok, false, "950 KiB + 1 byte (972,801 bytes) payload must be rejected on cloud-synced project");
  if (!overByOneBudget.ok) {
    assert.equal(overByOneBudget.bytes, 972_801);
    assert.equal(overByOneBudget.maxBytes, 972_800);
    assert.match(overByOneBudget.error, /\b951 KiB\b/, `expected "951 KiB" in error, got: ${overByOneBudget.error}`);
    assert.match(overByOneBudget.error, /\b950 KiB\b/, `expected "950 KiB" in error, got: ${overByOneBudget.error}`);
    assert.doesNotMatch(overByOneBudget.error, /1 MiB|0\.94 MiB|MiB/i);
    assert.doesNotMatch(overByOneBudget.error, /credit|quota/i);
  }

  const nearLimitArtboard = makeExactByteArtboard(963 * 1024, boundaryEntry);
  const nearLimitBudget = preparePromptRunApplyWithBudget({
    currentState: emptyCanvas,
    artboards: [nearLimitArtboard],
    artboardsWithBaselines: [nearLimitArtboard],
    basePromptEntry: boundaryEntry,
    enforceCloudSaveLimit: true,
  });
  assert.equal(nearLimitBudget.ok, false, "963 KiB (~0.94 MiB) payload must be rejected on cloud-synced project");
  if (!nearLimitBudget.ok) {
    assert.match(nearLimitBudget.error, /\b963 KiB\b/, `expected "963 KiB" in error, got: ${nearLimitBudget.error}`);
    assert.match(nearLimitBudget.error, /\b950 KiB\b/, `expected "950 KiB" in error, got: ${nearLimitBudget.error}`);
    assert.doesNotMatch(nearLimitBudget.error, /1 MiB|0\.94 MiB|MiB/i);
  }

  // 5. Source contract: both screen-set and variant apply paths in PromptComposerV2 resolve the
  //    exhaustive 3-valued cloud sync status ("cloud" | "local" | "pending") via
  //    `resolveApplyCloudSaveLimit` (honoring `started.serverBacked` immediately and waiting for
  //    pending project lookup resolution before applying > 950 KiB results) and check
  //    applyBudget.ok BEFORE recordSessionRunSnapshot, REPLACE_SITE, and generationResult: "success".
  const composerSrc = read("app/canvas-v1/components/PromptComposerV2.tsx");
  assert.match(
    composerSrc,
    /cloudSyncStatus,[\s\S]*?useProjectDesignState\(projectId/,
    "PromptComposerV2 must read cloudSyncStatus from useProjectDesignState",
  );
  assert.match(
    composerSrc,
    /const latestCloudSyncStatusRef = React\.useRef<CanvasCloudSyncStatus>\(cloudSyncStatus\);[\s\S]*?latestCloudSyncStatusRef\.current = cloudSyncStatus;/,
    "PromptComposerV2 must keep latestCloudSyncStatusRef synced with cloudSyncStatus for async apply checks",
  );
  const designStateSrc = read("lib/canvas/use-project-design-state.ts");
  assert.match(
    designStateSrc,
    /const signedIn = configured && Boolean\(currentUser\);[\s\S]*?useConvexProjectIdStatus\(projectId \?\? "", projectLookupEnabled\)[\s\S]*?const serverBacked = signedIn && Boolean\(convexProjectId\);[\s\S]*?resolveCanvasCloudSyncStatus\(/,
    "useProjectDesignState must expose exhaustive cloudSyncStatus using useConvexProjectIdStatus and resolveCanvasCloudSyncStatus",
  );

  const screensIdx = composerSrc.indexOf('if (generationMode === "screens")');
  assert.ok(screensIdx !== -1, "PromptComposerV2 must contain screen-set apply branch");
  const screensBranch = composerSrc.slice(screensIdx, composerSrc.indexOf("const safeVariant =", screensIdx));
  const variantBranch = composerSrc.slice(composerSrc.indexOf("const safeVariant =", screensIdx), composerSrc.indexOf("} catch (err) {", screensIdx));

  for (const [label, segment] of [
    ["screen-set", screensBranch],
    ["variant", variantBranch],
  ] as const) {
    const resolveLimitIdx = segment.indexOf("resolveApplyCloudSaveLimit(");
    const serverBackedArgIdx = segment.indexOf("generationServerBacked: started.serverBacked");
    const abortedGuardIdx = segment.indexOf("if (cloudLimit.aborted)");
    const budgetIdx = segment.indexOf("preparePromptRunApplyWithBudget(");
    const enforceIdx = segment.indexOf("enforceCloudSaveLimit: cloudLimit.enforceCloudSaveLimit");
    const guardIdx = segment.indexOf("if (!applyBudget.ok)");
    const throwIdx = segment.indexOf("throw new Error(applyBudget.error)");
    const snapshotIdx = segment.indexOf("recordSessionRunSnapshot(");
    const replaceIdx = segment.indexOf('type: "REPLACE_SITE"');
    const successIdx = segment.indexOf('"success"');

    assert.ok(resolveLimitIdx !== -1, `${label} branch must call resolveApplyCloudSaveLimit before budget check`);
    assert.ok(
      serverBackedArgIdx > resolveLimitIdx && serverBackedArgIdx < abortedGuardIdx,
      `${label} branch must pass generationServerBacked: started.serverBacked to resolveApplyCloudSaveLimit`,
    );
    assert.ok(abortedGuardIdx > resolveLimitIdx && abortedGuardIdx < budgetIdx, `${label} branch must abort cleanly if unmounted or switched while waiting`);
    assert.ok(budgetIdx !== -1, `${label} branch must call preparePromptRunApplyWithBudget`);
    assert.ok(
      enforceIdx > budgetIdx && enforceIdx < guardIdx,
      `${label} branch must pass enforceCloudSaveLimit: cloudLimit.enforceCloudSaveLimit to preparePromptRunApplyWithBudget`,
    );
    assert.ok(guardIdx > budgetIdx, `${label} branch must check !applyBudget.ok after computing budget`);
    assert.ok(throwIdx > guardIdx, `${label} branch must throw applyBudget.error when over budget`);
    assert.ok(snapshotIdx > throwIdx, `${label} branch must check budget before recordSessionRunSnapshot`);
    assert.ok(replaceIdx > throwIdx, `${label} branch must check budget before REPLACE_SITE`);
    assert.ok(successIdx > replaceIdx, `${label} branch must only report success after REPLACE_SITE`);
  }
}

async function testPendingCloudLookupSyncStatusGuardInPromptComposer() {
  // Codex P2 repro (PR #144):
  // A pending Convex project lookup must NEVER be collapsed into local-only before
  // applying an oversized (> 950 KiB) generation result.
  //
  // 1. Unit tests for `resolveCanvasCloudSyncStatus` across all states.
  const unitCases: Array<{
    label: string;
    input: Parameters<typeof resolveCanvasCloudSyncStatus>[0];
    expected: CanvasCloudSyncStatus;
  }> = [
    {
      label: "generationServerBacked=true immediately returns cloud even while auth & project lookup are pending",
      input: {
        convexConfigured: true,
        currentUser: undefined,
        convexProjectId: undefined,
        generationServerBacked: true,
      },
      expected: "cloud",
    },
    {
      label: "generationServerBacked=true returns cloud even when project lookup is still undefined",
      input: {
        convexConfigured: true,
        currentUser: { _id: "user_1" },
        convexProjectId: undefined,
        generationServerBacked: true,
      },
      expected: "cloud",
    },
    {
      label: "unconfigured Convex returns local",
      input: {
        convexConfigured: false,
        currentUser: undefined,
        convexProjectId: undefined,
      },
      expected: "local",
    },
    {
      label: "configured Convex + explicitly signed-out user (null) returns local",
      input: {
        convexConfigured: true,
        currentUser: null,
        convexProjectId: undefined,
      },
      expected: "local",
    },
    {
      label: "configured Convex + currentUser loading (undefined) returns pending",
      input: {
        convexConfigured: true,
        currentUser: undefined,
        convexProjectId: undefined,
      },
      expected: "pending",
    },
    {
      label: "configured Convex + currentUser loading (undefined) with null projectId still returns pending",
      input: {
        convexConfigured: true,
        currentUser: undefined,
        convexProjectId: null,
      },
      expected: "pending",
    },
    {
      label: "configured Convex + signed-in user + project lookup loading (undefined) returns pending",
      input: {
        convexConfigured: true,
        currentUser: { _id: "user_1" },
        convexProjectId: undefined,
      },
      expected: "pending",
    },
    {
      label: "configured Convex + signed-in user + confirmed absent project (null) returns local",
      input: {
        convexConfigured: true,
        currentUser: { _id: "user_1" },
        convexProjectId: null,
      },
      expected: "local",
    },
    {
      label: "configured Convex + signed-in user + resolved Convex project ID returns cloud",
      input: {
        convexConfigured: true,
        currentUser: { _id: "user_1" },
        convexProjectId: "projects_abc123",
      },
      expected: "cloud",
    },
    {
      label: "configured Convex + signed-in user + empty string project ID returns local",
      input: {
        convexConfigured: true,
        currentUser: { _id: "user_1" },
        convexProjectId: "",
      },
      expected: "local",
    },
  ];
  for (const tc of unitCases) {
    assert.equal(resolveCanvasCloudSyncStatus(tc.input), tc.expected, tc.label);
  }

  // 2. React mount tests exercising the real `PromptComposerV2` + `CanvasProvider` + `useProjectDesignState`
  //    + `useConvexProjectIdStatus` pipeline with reactive Convex query resolution.
  const happyWindow = new Window({ url: "http://localhost:3000/canvas?project=proof-pending-sync" });
  const domKeys = [
    "window",
    "document",
    "localStorage",
    "sessionStorage",
    "Node",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "PointerEvent",
    "ResizeObserver",
    "MutationObserver",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "self",
    "navigator",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of domKeys) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const savedConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const realFetch = globalThis.fetch;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  type ScheduledTimer = { id: number; dueAt: number; fn: () => void; cleared: boolean };
  let virtualNow = 0;
  let nextTimerId = 500_000;
  const scheduledTimers = new Map<number, ScheduledTimer>();

  const fakeSetTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const ms = typeof delay === "number" && Number.isFinite(delay) ? delay : 0;
    if (ms < 200) {
      return realSetTimeout(handler as (...a: unknown[]) => void, ms, ...args);
    }
    const id = nextTimerId++;
    const fn =
      typeof handler === "function"
        ? () => (handler as (...a: unknown[]) => void)(...args)
        : () => {};
    scheduledTimers.set(id, { id, dueAt: virtualNow + ms, fn, cleared: false });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;

  const fakeClearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    const numericId = Number(id);
    const entry = scheduledTimers.get(numericId);
    if (entry) {
      entry.cleared = true;
      scheduledTimers.delete(numericId);
      return;
    }
    realClearTimeout(id);
  }) as typeof clearTimeout;

  const fakeSetInterval = (() => nextTimerId++) as unknown as typeof setInterval;
  const fakeClearInterval = (() => {}) as unknown as typeof clearInterval;

  const advanceVirtualTimers = async (deltaMs: number) => {
    const target = virtualNow + deltaMs;
    while (true) {
      let nextDue: ScheduledTimer | null = null;
      for (const timer of scheduledTimers.values()) {
        if (!timer.cleared && timer.dueAt <= target) {
          if (!nextDue || timer.dueAt < nextDue.dueAt) {
            nextDue = timer;
          }
        }
      }
      if (!nextDue) break;
      scheduledTimers.delete(nextDue.id);
      virtualNow = nextDue.dueAt;
      await act(async () => {
        nextDue!.fn();
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    virtualNow = target;
  };

  const flushMicrotasks = async (rounds = 8) => {
    await act(async () => {
      for (let i = 0; i < rounds; i += 1) {
        await Promise.resolve();
      }
    });
  };

  const makePayloadVariants = (totalBytes: number, screenCount: number) => {
    const perScreen = Math.floor(totalBytes / screenCount);
    const padChunk = "Design system architecture and layout hierarchy details. ";
    return Array.from({ length: screenCount }, (_, idx) => {
      const children: DesignNode[] = [];
      let remaining = perScreen;
      let blockIdx = 0;
      while (remaining > 0) {
        const textLen = Math.min(remaining, 2200);
        const text = `S${idx}B${blockIdx}: ${padChunk.repeat(Math.ceil(textLen / padChunk.length)).slice(0, textLen)}`;
        children.push({
          id: `pending-screen-${idx}-block-${blockIdx}`,
          type: "text",
          name: `Block ${blockIdx}`,
          content: { text },
          style: { fontSize: 15 },
        });
        remaining -= textLen;
        blockIdx += 1;
      }
      return {
        name: `Screen ${idx + 1}`,
        screenRole: idx === 0 ? "overview" : `detail-${idx}`,
        screenPurpose: `Screen ${idx + 1}`,
        pageTree: {
          id: `pending-screen-root-${idx}`,
          type: "frame" as const,
          name: `Screen ${idx + 1}`,
          style: { display: "flex", flexDirection: "column", width: 1440, height: 1780, background: "#FFFFFF" },
          children,
        },
      };
    });
  };

  const makeCompletedRunRecord = (variants: ReturnType<typeof makePayloadVariants>) => {
    const editorPayload = {
      kind: "screen-set" as const,
      siteName: "Pending Sync Proof",
      variants,
      tasteProfile: null,
      designTokens: {},
      sources: { tasteProfile: "none", designTokens: "default" },
      analyses: [],
      intent: { outputType: "web-app-ui", businessGoal: "workflow", confidence: 0.9, alternatives: [] },
      breakpoint: "desktop" as const,
      briefId: null,
      warnings: [],
    };
    return {
      _id: "run_pending_proof",
      status: "complete",
      updatedAt: Date.now(),
      progress: [],
      outputs: [],
      result: { target: "editor", json: JSON.stringify(editorPayload) },
    };
  };

  const oversizedVariants = makePayloadVariants(Math.floor(1.16 * 1024 * 1024), 6);
  const smallVariants = makePayloadVariants(4 * 1024, 2);

  try {
    for (const key of domKeys) {
      const val =
        key === "window" || key === "self"
          ? happyWindow
          : key === "IS_REACT_ACT_ENVIRONMENT"
            ? true
            : (happyWindow as unknown as Record<string, unknown>)[key];
      if (val !== undefined) {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    }
    globalThis.setTimeout = fakeSetTimeout;
    globalThis.clearTimeout = fakeClearTimeout;
    globalThis.setInterval = fakeSetInterval;
    globalThis.clearInterval = fakeClearInterval;
    Object.defineProperty(happyWindow, "setTimeout", { value: fakeSetTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearTimeout", { value: fakeClearTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "setInterval", { value: fakeSetInterval, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearInterval", { value: fakeClearInterval, configurable: true, writable: true });

    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-canvas-sync.convex.cloud";

    const mountComposerScenario = async (opts: {
      projectId: string;
      serverBacked: boolean;
      variants: ReturnType<typeof makePayloadVariants>;
      initialCurrentUser?: { _id: string; name: string } | null | undefined;
      initialGetBySlug: { _id: string; slug: string } | null | undefined;
      initialListMine?: Array<{ _id: string; slug?: string }> | undefined;
    }) => {
      happyWindow.localStorage.clear();
      happyWindow.sessionStorage.clear();
      scheduledTimers.clear();

      let currentUserVal: { _id: string; name: string } | null | undefined =
        "initialCurrentUser" in opts
          ? opts.initialCurrentUser
          : {
              _id: "user_proof_sync",
              name: "Sync User",
            };
      let getBySlugVal = opts.initialGetBySlug;
      let listMineVal = opts.initialListMine;
      const runRecord = makeCompletedRunRecord(opts.variants);
      const saveCanvasCalls: Array<Record<string, unknown>> = [];
      const listeners = new Set<() => void>();

      const notifyConvex = async () => {
        await act(async () => {
          for (const cb of Array.from(listeners)) cb();
          await Promise.resolve();
          await Promise.resolve();
        });
      };

      const fakeConvexClient = {
        watchQuery(query: FunctionReference<"query">) {
          const name = getFunctionName(query);
          return {
            onUpdate: (cb: () => void) => {
              listeners.add(cb);
              return () => {
                listeners.delete(cb);
              };
            },
            localQueryResult: () => {
              if (name === "users:current") return currentUserVal;
              if (name === "projects:getBySlug") return getBySlugVal;
              if (name === "projects:listMine") return listMineVal;
              if (name === "projects:loadCanvas") return null;
              if (name === "designState:get") return null;
              if (name === "canvasPresence:getForProject") return null;
              if (name === "generationRuns:get") return runRecord;
              return null;
            },
            localQueryLogs: () => undefined,
          };
        },
        async mutation(mutationRef: FunctionReference<"mutation">, args: Record<string, unknown>) {
          const name = getFunctionName(mutationRef);
          if (name === "projects:saveCanvas") {
            saveCanvasCalls.push(args);
            return { id: "doc_pending_proof", revision: saveCanvasCalls.length, unchanged: false };
          }
          return null;
        },
      } as unknown as ConvexReactClient;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/engine/runs") && init?.method === "POST") {
          return new Response(
            JSON.stringify({ runId: "run_pending_proof", serverBacked: opts.serverBacked }),
            { status: 202, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/engine/runs/run_pending_proof")) {
          return new Response(JSON.stringify(runRecord), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch;

      let latestState: UnifiedCanvasState | null = null;
      let capturedDispatch: React.Dispatch<CanvasAction> | null = null;
      const textareaRef = React.createRef<HTMLTextAreaElement>();
      const retryRef: React.MutableRefObject<(() => void) | null> = { current: null };

      function Probe() {
        const { state, dispatch } = useCanvas();
        latestState = state;
        capturedDispatch = dispatch;
        return null;
      }

      const container = happyWindow.document.createElement("div");
      happyWindow.document.body.appendChild(container);
      const root = createRoot(container as unknown as HTMLElement);

      await act(async () => {
        root.render(
          React.createElement(
            ConvexProvider,
            { client: fakeConvexClient },
            React.createElement(
              CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
              { projectId: opts.projectId },
              React.createElement(Probe),
              React.createElement(PromptComposerV2, {
                textareaRef,
                selectedNode: null,
                projectId: opts.projectId,
                varySignal: 0,
                retryRef,
                directionTarget: "engine",
                onDirectionTargetChange: () => {},
              }),
            ),
          ),
        );
      });

      assert.ok(capturedDispatch, "probe must capture dispatch");
      await act(async () => {
        capturedDispatch!({ type: "SET_PROMPT", value: "Build a 6-screen financial dashboard" });
      });

      const runButton = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Run"),
      );
      assert.ok(runButton, "PromptComposerV2 must render Run button");

      const triggerRun = async () => {
        await act(async () => {
          (runButton as unknown as HTMLButtonElement).click();
          await Promise.resolve();
        });
        await flushMicrotasks(12);
      };

      const cleanup = async () => {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      };

      return {
        triggerRun,
        cleanup,
        getState: () => latestState!,
        getContainerText: () => container.textContent ?? "",
        saveCanvasCalls,
        resolveUserSignedIn: async () => {
          currentUserVal = { _id: "user_proof_sync", name: "Sync User" };
          await notifyConvex();
          await flushMicrotasks(12);
        },
        resolveToCloud: async () => {
          getBySlugVal = { _id: `proj_${opts.projectId}`, slug: opts.projectId };
          await notifyConvex();
          await flushMicrotasks(12);
        },
        resolveToLocal: async () => {
          getBySlugVal = null;
          listMineVal = [];
          await notifyConvex();
          await flushMicrotasks(12);
        },
      };
    };

    // Scenario A: Pending auth + project lookup + oversized 1.10 MiB result ->
    // stays pending when currentUser resolves while getBySlug is still undefined ->
    // once getBySlug resolves to "cloud", REJECTS before REPLACE_SITE (0 artboards, 0 oversized autosaves).
    {
      const s = await mountComposerScenario({
        projectId: "pending-resolves-cloud",
        serverBacked: false,
        variants: oversizedVariants,
        initialCurrentUser: undefined,
        initialGetBySlug: undefined,
      });
      await s.triggerRun();
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        0,
        "Scenario A: oversized result must WAIT (0 artboards applied) while auth lookup is pending",
      );
      assert.equal(
        s.getState().prompt.isGenerating,
        true,
        "Scenario A: generation must remain pending until auth + project lookup settle",
      );
      assert.equal(s.saveCanvasCalls.length, 0);

      await s.resolveUserSignedIn();
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        0,
        "Scenario A: must stay pending (0 flicker to local) once currentUser resolves while getBySlug is still loading",
      );
      assert.equal(s.getState().prompt.isGenerating, true);

      await s.resolveToCloud();
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        0,
        "Scenario A: once lookup resolves to cloud, oversized result must be REJECTED before REPLACE_SITE",
      );
      assert.equal(s.getState().prompt.history.length, 0);
      assert.equal(s.getState().prompt.isGenerating, false);
      assert.equal(s.getState().prompt.generationResult, "error");
      assert.match(s.getContainerText(), /950 KiB/);

      await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
      const oversizedCallsA = s.saveCanvasCalls.filter((call) => {
        const encoded = typeof call.state === "string" ? call.state : JSON.stringify(call.state);
        return new TextEncoder().encode(encoded).length > MAX_CONVEX_CANVAS_APPLY_BYTES;
      });
      assert.equal(
        oversizedCallsA.length,
        0,
        "Scenario A: rejected oversized result must trigger 0 oversized Convex autosave calls",
      );
      for (const call of s.saveCanvasCalls) {
        const encoded = typeof call.state === "string" ? call.state : JSON.stringify(call.state);
        assert.ok(
          new TextEncoder().encode(encoded).length < 10 * 1024,
          "Scenario A: any incidental prompt-draft save must stay tiny with 0 generated artboards",
        );
      }
      await s.cleanup();
    }

    // Scenario B: Pending lookup (`getBySlug: null`, `listMine: undefined`) + oversized 1.10 MiB result
    // -> lookup resolves to "local" -> waits, then ALLOWS apply (all 6 screens applied cleanly).
    {
      const s = await mountComposerScenario({
        projectId: "pending-resolves-local",
        serverBacked: false,
        variants: oversizedVariants,
        initialGetBySlug: null,
        initialListMine: undefined,
      });
      await s.triggerRun();
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        0,
        "Scenario B: oversized result must WAIT while listMine fallback lookup is pending",
      );
      assert.equal(s.getState().prompt.isGenerating, true);

      await s.resolveToLocal();
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        6,
        "Scenario B: once lookup resolves to local, oversized 6-screen result must apply all 6 screens",
      );
      assert.equal(s.getState().prompt.history.length, 1);
      assert.equal(s.getState().prompt.isGenerating, false);
      assert.equal(s.getState().prompt.generationResult, "success");
      assert.equal(s.saveCanvasCalls.length, 0);
      await s.cleanup();
    }

    // Scenario C: Pending lookup + `started.serverBacked === true` + oversized 1.10 MiB result ->
    // IMMEDIATELY REJECTS as "cloud" even before lookup resolves!
    {
      const s = await mountComposerScenario({
        projectId: "pending-server-backed",
        serverBacked: true,
        variants: oversizedVariants,
        initialGetBySlug: undefined,
      });
      await s.triggerRun();
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        0,
        "Scenario C: serverBacked generation must immediately reject oversized result before REPLACE_SITE",
      );
      assert.equal(s.getState().prompt.history.length, 0);
      assert.equal(
        s.getState().prompt.isGenerating,
        false,
        "Scenario C: serverBacked generation must NOT wait on pending lookup before rejecting",
      );
      assert.equal(s.getState().prompt.generationResult, "error");
      assert.match(s.getContainerText(), /950 KiB/);

      await s.resolveToCloud();
      await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
      const oversizedCallsC = s.saveCanvasCalls.filter((call) => {
        const encoded = typeof call.state === "string" ? call.state : JSON.stringify(call.state);
        return new TextEncoder().encode(encoded).length > MAX_CONVEX_CANVAS_APPLY_BYTES;
      });
      assert.equal(
        oversizedCallsC.length,
        0,
        "Scenario C: 0 oversized Convex autosave attempts even after lookup resolves",
      );
      for (const call of s.saveCanvasCalls) {
        const encoded = typeof call.state === "string" ? call.state : JSON.stringify(call.state);
        assert.ok(
          new TextEncoder().encode(encoded).length < 10 * 1024,
          "Scenario C: any incidental prompt-draft save must stay tiny with 0 generated artboards",
        );
      }
      await s.cleanup();
    }

    // Scenario D: Pending lookup + normal < 950 KiB result -> applies IMMEDIATELY with 0 wait!
    {
      const s = await mountComposerScenario({
        projectId: "pending-small-fast-path",
        serverBacked: false,
        variants: smallVariants,
        initialGetBySlug: undefined,
      });
      await s.triggerRun();
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        2,
        "Scenario D: normal <= 950 KiB result must apply immediately without waiting on pending lookup",
      );
      assert.equal(s.getState().prompt.isGenerating, false);
      assert.equal(s.getState().prompt.generationResult, "success");
      await s.cleanup();
    }

    // Scenario E: Pending lookup never settles + oversized 1.10 MiB result ->
    // times out after CLOUD_SYNC_STATUS_WAIT_TIMEOUT_MS defaulting safely to "cloud" (rejects, never hangs).
    {
      const s = await mountComposerScenario({
        projectId: "pending-timeout-defaults-cloud",
        serverBacked: false,
        variants: oversizedVariants,
        initialGetBySlug: undefined,
      });
      await s.triggerRun();
      assert.equal(s.getState().prompt.isGenerating, true, "Scenario E: initially waiting while lookup is pending");

      await advanceVirtualTimers(CLOUD_SYNC_STATUS_WAIT_TIMEOUT_MS + 100);
      await flushMicrotasks(12);
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        0,
        "Scenario E: timeout must default to cloud and reject oversized result before REPLACE_SITE",
      );
      assert.equal(s.getState().prompt.isGenerating, false);
      assert.equal(s.getState().prompt.generationResult, "error");
      assert.match(s.getContainerText(), /950 KiB/);
      await s.cleanup();
    }

    // Scenario F: Unmount while waiting on pending lookup for oversized result ->
    // aborts cleanly with 0 REPLACE_SITE mutations and 0 errors.
    {
      const s = await mountComposerScenario({
        projectId: "pending-unmount-abort",
        serverBacked: false,
        variants: oversizedVariants,
        initialGetBySlug: undefined,
      });
      await s.triggerRun();
      assert.equal(s.getState().prompt.isGenerating, true);
      await s.cleanup();
      await advanceVirtualTimers(CLOUD_SYNC_STATUS_WAIT_TIMEOUT_MS + 100);
      assert.equal(
        s.getState().items.filter((i) => i.kind === "artboard").length,
        0,
        "Scenario F: unmounting while waiting must abort cleanly without dispatching REPLACE_SITE",
      );
    }
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    if (savedConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
    else process.env.NEXT_PUBLIC_CONVEX_URL = savedConvexUrl;
    for (const key of domKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    await happyWindow.close();
  }
}

async function testPreviouslySavedPromptRunSnapshotsPreservedAcrossLoadAndSave() {
  // Codex P1 round-5 repro:
  // Previously saved designs (from main or earlier normal runs) have `prompt.history[].artboards`.
  // Loading from browser localStorage (`loadSavedUnifiedCanvas`), loading from Convex
  // (`normalizeRemoteCanvasState`), and performing the next canvas save (`stripCanvasForPersistence`
  // / `prepareCanvasDocumentSave` / `saveUnifiedCanvas`) MUST preserve `run.artboards` 100% intact
  // so `canRestorePromptRun` remains `true` after reload and after subsequent saves.
  const projectId = "proj-preserve-saved-runs";
  const savedRun1Artboard: ArtboardItem = {
    id: "ab-saved-run-1",
    kind: "artboard",
    x: 1200,
    y: 100,
    width: 1440,
    height: 1780,
    zIndex: 1000,
    locked: false,
    siteId: "site-existing",
    breakpoint: "desktop",
    name: "Saved V1 Desktop",
    pageTree: structuredClone(sampleTree),
    compiledCode: null,
  };
  const liveRun2Artboard: ArtboardItem = {
    ...savedRun1Artboard,
    id: "ab-live-run-2",
    name: "Live V2 Desktop",
  };
  const savedRun1: PromptRun = {
    id: "run-saved-1",
    createdAt: "2026-12-07T12:00:00.000Z",
    prompt: "Original studio landing page",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-existing",
    label: "Original studio landing page",
    artboards: [
      {
        breakpoint: "desktop",
        name: "Saved V1 Desktop",
        pageTree: structuredClone(sampleTree),
        compiledCode: null,
      },
    ],
  };
  const savedState: UnifiedCanvasState = {
    ...createEmptyCanvas(),
    items: [liveRun2Artboard],
    prompt: {
      ...createEmptyCanvas().prompt,
      history: [savedRun1],
    },
  };

  // (a) Convex load path (`normalizeRemoteCanvasState`) preserves `run.artboards`.
  const normalizedRemote = normalizeRemoteCanvasState(structuredClone(savedState));
  assert.equal(normalizedRemote.prompt.history.length, 1);
  assert.equal(
    normalizedRemote.prompt.history[0]?.artboards?.length,
    1,
    "normalizeRemoteCanvasState must preserve previously saved prompt.history[].artboards",
  );
  assert.equal(normalizedRemote.prompt.history[0]?.artboards?.[0]?.name, "Saved V1 Desktop");
  assert.equal(
    canRestorePromptRun(normalizedRemote.prompt.history[0]!, undefined),
    true,
    "previously saved run loaded from Convex must stay restorable after reload",
  );
  const restoredFromConvex = resolvePromptRunRestoreArtboards(
    normalizedRemote.prompt.history[0]!,
    undefined,
    [],
  );
  assert.equal(restoredFromConvex?.length, 1);
  assert.equal(restoredFromConvex?.[0]?.name, "Saved V1 Desktop");

  // (b) Next canvas save (`stripCanvasForPersistence` + `prepareCanvasDocumentSave`) preserves `run.artboards`.
  const editedAfterLoad: UnifiedCanvasState = {
    ...normalizedRemote,
    items: [
      ...normalizedRemote.items,
      {
        id: "note-next-save",
        kind: "note",
        x: 200,
        y: 200,
        width: 240,
        height: 120,
        zIndex: 5,
        locked: false,
        text: "Next edit after reload",
        color: "#FEF3C7",
      },
    ],
  };
  const stripped = stripCanvasForPersistence(editedAfterLoad);
  assert.equal(
    stripped.prompt.history[0]?.artboards?.length,
    1,
    "stripCanvasForPersistence must NOT drop existing prompt.history[].artboards on next save",
  );
  const prepared = prepareCanvasDocumentSave(editedAfterLoad);
  assert.equal(
    prepared.state.prompt.history[0]?.artboards?.length,
    1,
    "prepareCanvasDocumentSave must keep existing prompt.history[].artboards in stored document",
  );
  const encodedWire = encodeStoredCanvasState(prepared.state);
  assert.equal(
    hashStoredCanvasState(encodedWire),
    prepared.contentHash,
    "Convex hashStoredCanvasState must match client contentHash when run.artboards is present",
  );

  // (c) Browser cache load + next save (`loadSavedUnifiedCanvas` + `saveUnifiedCanvas`) preserve `run.artboards`.
  const happyWindow = new Window({ url: "http://localhost:3000" });
  const domKeys = ["window", "localStorage", "sessionStorage"] as const;
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of domKeys) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  Object.defineProperty(globalThis, "window", { value: happyWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, "localStorage", { value: happyWindow.localStorage, configurable: true, writable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: happyWindow.sessionStorage, configurable: true, writable: true });

  try {
    // Seed browser localStorage directly as a previously-saved main document.
    happyWindow.localStorage.setItem(
      `studio-os:canvas-v3:${projectId}`,
      JSON.stringify(savedState),
    );
    const loadedLocal = loadSavedUnifiedCanvas(projectId);
    assert.ok(loadedLocal, "loadSavedUnifiedCanvas must load previously saved canvas");
    assert.equal(
      loadedLocal.prompt.history[0]?.artboards?.length,
      1,
      "loadSavedUnifiedCanvas must preserve previously saved prompt.history[].artboards",
    );
    assert.equal(
      canRestorePromptRun(loadedLocal.prompt.history[0]!, undefined),
      true,
      "previously saved run loaded from browser localStorage must stay restorable after reload",
    );

    // Next save to localStorage must also preserve `run.artboards`.
    assert.equal(saveUnifiedCanvas(projectId, editedAfterLoad), true);
    const reloadedAfterNextSave = loadSavedUnifiedCanvas(projectId);
    assert.ok(reloadedAfterNextSave);
    assert.equal(
      reloadedAfterNextSave.prompt.history[0]?.artboards?.length,
      1,
      "next localStorage save must keep previously saved prompt.history[].artboards intact",
    );
    assert.equal(
      canRestorePromptRun(reloadedAfterNextSave.prompt.history[0]!, undefined),
      true,
    );
  } finally {
    for (const key of domKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    await happyWindow.close();
  }
}

function testPostReloadPromptRunRestoreDoesNotFallbackToLiveSiteId() {
  // Codex P1 round-4 repro:
  // Run 1 and Run 2 share `siteId: "site-1"` (regenerations reuse `siteId`).
  // Canvas holds Run 2's artboard (`siteId: "site-1"`) plus an unrelated manual artboard.
  // When an oversized run omits `run.artboards` at creation time and `sessionRunSnapshots` is empty
  // after reload, Run 1 MUST NOT offer Restore or fall back to live `siteId === run.siteId` artboards
  // (which previously kept Run 2's design while wiping the unrelated manual artboard).
  const makeTree = (id: string, title: string): DesignNode => ({
    id,
    type: "frame",
    name: title,
    style: { display: "flex", flexDirection: "column", width: 1440, height: 900, background: "#FFFFFF" },
    children: [
      {
        id: `${id}-heading`,
        type: "text",
        name: "Heading",
        content: { text: title },
        style: { fontSize: 32, fontWeight: 700 },
      },
    ],
  });

  const run1Artboard: ArtboardItem = {
    id: "ab-run-1",
    kind: "artboard",
    x: 0,
    y: 100,
    width: 1440,
    height: 1780,
    zIndex: 1000,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Run 1 Desktop",
    pageTree: makeTree("tree-run-1", "Run 1 design"),
    compiledCode: null,
  };
  const run2Artboard: ArtboardItem = {
    id: "ab-run-2",
    kind: "artboard",
    x: 0,
    y: 100,
    width: 1440,
    height: 1780,
    zIndex: 1000,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Run 2 Desktop",
    pageTree: makeTree("tree-run-2", "Run 2 design"),
    compiledCode: null,
  };
  const manualArtboard: ArtboardItem = {
    id: "ab-manual",
    kind: "artboard",
    x: 1800,
    y: 100,
    width: 1440,
    height: 1780,
    zIndex: 1001,
    locked: false,
    siteId: "manual-site",
    breakpoint: "desktop",
    name: "Manual Artboard",
    pageTree: makeTree("tree-manual", "Manual exploration"),
    compiledCode: null,
  };
  const noteItem: NoteItem = {
    id: "note-keep",
    kind: "note",
    x: -400,
    y: 100,
    width: 240,
    height: 140,
    zIndex: 10,
    locked: false,
    text: "Keep me",
    color: "#FEF3C7",
  };

  const run1WithEmbeddedSnapshot: PromptRun = {
    id: "run-1-embedded",
    createdAt: "2026-12-08T00:00:00.000Z",
    prompt: "Design v1 landing page",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-1",
    label: "Design v1 landing page",
    artboards: [
      {
        breakpoint: "desktop",
        name: "Run 1 Desktop",
        pageTree: structuredClone(run1Artboard.pageTree),
        compiledCode: null,
      },
    ],
  };
  const run1WithoutSnapshot: PromptRun = {
    id: "run-1",
    createdAt: "2026-12-08T00:00:00.000Z",
    prompt: "Design v1 oversized screen set",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-1",
    label: "Design v1 oversized screen set",
  };
  const run2: PromptRun = {
    id: "run-2",
    createdAt: "2026-12-08T00:05:00.000Z",
    prompt: "Design v2 oversized screen set",
    siteType: "auto",
    referenceItemIds: [],
    siteId: "site-1",
    label: "Design v2 oversized screen set",
  };

  // 1. Simulate reload of oversized runs that omitted `artboards` (and empty session snapshots),
  //    while the live canvas contains Run 2's artboard (`siteId: "site-1"`) + an unrelated manual artboard.
  const reloadedRun1 = run1WithoutSnapshot;
  const reloadedRun2 = run2;
  assert.equal("artboards" in (reloadedRun1 as Record<string, unknown>), false);

  const liveCanvasState: UnifiedCanvasState = {
    ...createEmptyCanvas(),
    items: [noteItem, run2Artboard, manualArtboard],
    prompt: {
      ...createEmptyCanvas().prompt,
      history: [reloadedRun1, reloadedRun2],
    },
  };
  const nonArtboards = liveCanvasState.items.filter((item) => item.kind !== "artboard");

  assert.equal(
    canRestorePromptRun(reloadedRun1, undefined),
    false,
    "post-reload older run without snapshot must NOT offer Restore even when live canvas shares run.siteId",
  );
  assert.equal(
    canRestorePromptRun(reloadedRun1, []),
    false,
    "empty session snapshot must NOT offer Restore",
  );
  assert.equal(
    resolvePromptRunRestoreArtboards(reloadedRun1, undefined, nonArtboards),
    null,
    "post-reload older run without snapshot must resolve to null instead of filtering live siteId artboards",
  );
  assert.equal(
    canRestorePromptRun(reloadedRun2, undefined),
    false,
    "post-reload latest run without snapshot must also show Reuse instead of Restore",
  );
  assert.equal(
    resolvePromptRunRestoreArtboards(reloadedRun2, undefined, nonArtboards),
    null,
  );

  // Guarded restore dispatch is a no-op, leaving both Run 2's artboard and the unrelated manual artboard intact.
  let stateAfterReloadedRestoreAttempt = createInitialReducerState(liveCanvasState);
  const resolvedReloaded = resolvePromptRunRestoreArtboards(reloadedRun1, undefined, nonArtboards);
  if (resolvedReloaded) {
    stateAfterReloadedRestoreAttempt = canvasReducer(stateAfterReloadedRestoreAttempt, {
      type: "RESTORE_SITE",
      artboards: resolvedReloaded,
    });
  }
  assert.deepEqual(
    stateAfterReloadedRestoreAttempt.items.map((item) => item.id),
    ["note-keep", "ab-run-2", "ab-manual"],
    "attempting to restore a post-reload run without a snapshot must never remove unrelated manual artboards",
  );

  // 2. When a genuine in-session snapshot IS present for run1, Restore is enabled and restores run1's design.
  assert.equal(
    canRestorePromptRun(reloadedRun1, [run1Artboard]),
    true,
    "run with an in-session snapshot must offer Restore",
  );
  const restoredFromSession = resolvePromptRunRestoreArtboards(
    reloadedRun1,
    [run1Artboard],
    nonArtboards,
  );
  assert.ok(restoredFromSession && restoredFromSession.length === 1);
  assert.equal(restoredFromSession[0]!.name, "Run 1 Desktop");
  assert.equal(restoredFromSession[0]!.siteId, "site-1");
  assert.notEqual(restoredFromSession[0]!.id, run1Artboard.id, "restored artboard gets a fresh id");
  assert.notEqual(
    restoredFromSession[0]!.pageTree,
    run1Artboard.pageTree,
    "restored artboard pageTree is cloned, not aliased",
  );

  const stateAfterSessionRestore = canvasReducer(createInitialReducerState(liveCanvasState), {
    type: "RESTORE_SITE",
    artboards: restoredFromSession,
  });
  const restoredArtboards = stateAfterSessionRestore.items.filter(
    (item): item is ArtboardItem => item.kind === "artboard",
  );
  assert.equal(restoredArtboards.length, 1);
  assert.equal(restoredArtboards[0]!.name, "Run 1 Desktop");

  // 3. When a saved run with embedded `run.artboards` IS present (without sessionSnapshot), Restore works.
  assert.equal(
    canRestorePromptRun(run1WithEmbeddedSnapshot, undefined),
    true,
    "saved run with embedded run.artboards must offer Restore",
  );
  const restoredFromEmbedded = resolvePromptRunRestoreArtboards(
    run1WithEmbeddedSnapshot,
    undefined,
    nonArtboards,
  );
  assert.ok(restoredFromEmbedded && restoredFromEmbedded.length === 1);
  assert.equal(restoredFromEmbedded[0]!.name, "Run 1 Desktop");
  assert.equal(restoredFromEmbedded[0]!.siteId, "site-1");

  // 4. PromptComposerV2 source contract: no live siteId fallback in canRestore or handleRestore.
  const composerSrc = read("app/canvas-v1/components/PromptComposerV2.tsx");
  assert.match(
    composerSrc,
    /canRestorePromptRun\(/,
    "PromptComposerV2 must use canRestorePromptRun for UI and handler gating",
  );
  assert.match(
    composerSrc,
    /resolvePromptRunRestoreArtboards\(/,
    "PromptComposerV2 must use resolvePromptRunRestoreArtboards in handleRestore",
  );
  assert.doesNotMatch(
    composerSrc,
    /item\.siteId\s*===\s*run\.siteId/,
    "PromptComposerV2 must never fall back to live canvas artboards matching run.siteId",
  );
}

async function testZeroPerFrameSerializationDuringDragAndFlushCorrectness() {
  // Perf #3 regression proof:
  // 1. Source contract: CanvasProvider must NOT run hashCanvasPersistState inside a render useMemo.
  const contextSrc = read("lib/canvas/canvas-context.tsx");
  assert.doesNotMatch(
    contextSrc,
    /useMemo\s*\(\s*\(\)\s*=>\s*hashCanvasPersistState\(/,
    "CanvasProvider must not run synchronous hashCanvasPersistState inside render useMemo",
  );

  // 2. Real mounted CanvasProvider proof with an untouched probe item whose enumerable getter
  //    detects any full-canvas `stableSerialize` / `hashCanvasPersistState` traversal.
  const happyWindow = new Window({ url: "http://localhost:3000/canvas?project=proof-zero-render-hash" });
  const domKeys = [
    "window",
    "document",
    "localStorage",
    "sessionStorage",
    "Node",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "PointerEvent",
    "ResizeObserver",
    "MutationObserver",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "self",
    "navigator",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of domKeys) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const savedConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  type ScheduledTimer = { id: number; dueAt: number; fn: () => void; cleared: boolean };
  let virtualNow = 0;
  let nextTimerId = 300_000;
  const scheduledTimers = new Map<number, ScheduledTimer>();

  const fakeSetTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const ms = typeof delay === "number" && Number.isFinite(delay) ? delay : 0;
    if (ms < 200) {
      return realSetTimeout(handler as (...a: unknown[]) => void, ms, ...args);
    }
    const id = nextTimerId++;
    const fn =
      typeof handler === "function"
        ? () => (handler as (...a: unknown[]) => void)(...args)
        : () => {};
    scheduledTimers.set(id, { id, dueAt: virtualNow + ms, fn, cleared: false });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;

  const fakeClearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    const numericId = Number(id);
    const entry = scheduledTimers.get(numericId);
    if (entry) {
      entry.cleared = true;
      scheduledTimers.delete(numericId);
      return;
    }
    realClearTimeout(id);
  }) as typeof clearTimeout;

  const fakeSetInterval = (() => nextTimerId++) as unknown as typeof setInterval;
  const fakeClearInterval = (() => {}) as unknown as typeof clearInterval;

  const advanceVirtualTimers = async (deltaMs: number) => {
    const target = virtualNow + deltaMs;
    while (true) {
      let nextDue: ScheduledTimer | null = null;
      for (const timer of scheduledTimers.values()) {
        if (!timer.cleared && timer.dueAt <= target) {
          if (!nextDue || timer.dueAt < nextDue.dueAt) {
            nextDue = timer;
          }
        }
      }
      if (!nextDue) break;
      scheduledTimers.delete(nextDue.id);
      virtualNow = nextDue.dueAt;
      await act(async () => {
        nextDue!.fn();
        await Promise.resolve();
      });
    }
    virtualNow = target;
  };

  try {
    for (const key of domKeys) {
      const val =
        key === "window" || key === "self"
          ? happyWindow
          : key === "IS_REACT_ACT_ENVIRONMENT"
            ? true
            : (happyWindow as unknown as Record<string, unknown>)[key];
      if (val !== undefined) {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    }

    globalThis.setTimeout = fakeSetTimeout;
    globalThis.clearTimeout = fakeClearTimeout;
    globalThis.setInterval = fakeSetInterval;
    globalThis.clearInterval = fakeClearInterval;
    Object.defineProperty(happyWindow, "setTimeout", { value: fakeSetTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearTimeout", { value: fakeClearTimeout, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "setInterval", { value: fakeSetInterval, configurable: true, writable: true });
    Object.defineProperty(happyWindow, "clearInterval", { value: fakeClearInterval, configurable: true, writable: true });

    process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof-zero-render-hash.convex.cloud";

    const projectId = "proof-zero-render-hash";
    const initialState: UnifiedCanvasState = {
      ...createEmptyCanvas(),
      items: [makeNote("n1", 0, 0, "drag-target")],
    };
    saveUnifiedCanvas(projectId, initialState, { touchSyncMeta: false });
    saveCanvasSyncMetadata(projectId, {
      revision: 1,
      savedAt: 5_000,
      source: "remote",
      contentHash: hashCanvasPersistState(initialState),
    });

    let serverRevision = 1;
    const saveCanvasCalls: Array<Record<string, unknown>> = [];
    const cachedQueryResults: Record<string, unknown> = {
      "users:current": { _id: "user_perf_1", name: "Perf User" },
      "projects:getBySlug": { _id: "proj_perf_1", slug: projectId },
      "projects:loadCanvas": {
        revision: 1,
        state: encodeStoredCanvasState(initialState),
        lastSavedAt: 5_000,
        updatedAt: 5_000,
      },
      "canvasPresence:getForProject": null,
    };

    const fakeConvexClient = {
      watchQuery(query: FunctionReference<"query">) {
        const name = getFunctionName(query);
        return {
          onUpdate: () => () => {},
          localQueryResult: () => cachedQueryResults[name],
          localQueryLogs: () => undefined,
        };
      },
      async mutation(mutationRef: FunctionReference<"mutation">, args: Record<string, unknown>) {
        const name = getFunctionName(mutationRef);
        if (name === "projects:saveCanvas") {
          saveCanvasCalls.push(args);
          serverRevision += 1;
          cachedQueryResults["projects:loadCanvas"] = {
            revision: serverRevision,
            state: args.state,
            lastSavedAt: 6_000 + serverRevision,
            updatedAt: 6_000 + serverRevision,
          };
          return { revision: serverRevision, savedAt: 6_000 + serverRevision };
        }
        return null;
      },
    } as unknown as ConvexReactClient;

    let latestCtx: ReturnType<typeof useCanvas> | null = null;
    function Probe() {
      latestCtx = useCanvas();
      return null;
    }

    const container = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(container);
    const reactRoot = createRoot(container as unknown as HTMLElement);

    await act(async () => {
      reactRoot.render(
        React.createElement(
          ConvexProvider,
          { client: fakeConvexClient },
          React.createElement(
            CanvasProvider as React.FC<{ projectId: string; children?: React.ReactNode }>,
            { projectId },
            React.createElement(Probe),
          ),
        ),
      );
      await Promise.resolve();
    });

    assert.equal(saveCanvasCalls.length, 0, "clean mount must not upload");

    // Add an untouched artboard with a getter probe on a deep node style property.
    // Any full-canvas stableSerialize / hashCanvasPersistState call MUST read this getter;
    // normal renders/reducer updates to other items will NOT touch it.
    let probeReads = 0;
    const probeStyle: Record<string, unknown> = { width: 1440, height: 900 };
    Object.defineProperty(probeStyle, "opacity", {
      enumerable: true,
      configurable: true,
      get() {
        probeReads += 1;
        return 1;
      },
    });
    const probeArtboard: ArtboardItem = {
      id: "ab-probe",
      kind: "artboard",
      x: 500,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      siteId: "site-probe",
      breakpoint: "desktop",
      name: "Probe Artboard",
      pageTree: {
        id: "probe-root",
        type: "frame",
        name: "Root",
        style: probeStyle,
        children: [],
      },
    };

    await act(async () => {
      latestCtx!.dispatch({ type: "ADD_ITEM", item: probeArtboard });
      await Promise.resolve();
    });
    await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
    assert.equal(saveCanvasCalls.length, 1, "baseline probe artboard saved to Convex");

    // Reset counters before simulating a 120-frame burst of drag + typing + pan!
    probeReads = 0;
    saveCanvasCalls.length = 0;

    for (let frame = 1; frame <= 60; frame += 1) {
      await act(async () => {
        latestCtx!.dispatch({ type: "MOVE_ITEM", itemId: "n1", x: frame * 3, y: frame * 2 });
      });
    }
    for (let keystroke = 1; keystroke <= 30; keystroke += 1) {
      await act(async () => {
        latestCtx!.dispatch({ type: "SET_PROMPT", value: `Prompt frame ${keystroke}` });
      });
    }
    for (let pan = 1; pan <= 30; pan += 1) {
      await act(async () => {
        latestCtx!.dispatch({ type: "SET_VIEWPORT", pan: { x: pan * 10, y: -pan * 5 }, zoom: 1 });
      });
    }

    assert.equal(
      probeReads,
      0,
      `120 render/drag/typing/pan frames must run ZERO full-canvas stableSerialize/hash traversals (saw ${probeReads})`,
    );
    assert.equal(saveCanvasCalls.length, 0, "no Convex save should fire mid-drag");

    // Advance 500ms (localStorage debounce): hash runs lazily on the save boundary.
    await advanceVirtualTimers(600);
    assert.ok(probeReads > 0, "debounced localStorage boundary should lazily hash persisted state");
    const cachedAfterDebounce = loadSavedUnifiedCanvas(projectId);
    const cachedN1 = cachedAfterDebounce?.items.find((i) => i.id === "n1") as NoteItem | undefined;
    assert.equal(cachedN1?.x, 180, "debounced localStorage must persist final dragged x");
    assert.equal(cachedN1?.y, 120, "debounced localStorage must persist final dragged y");
    assert.equal(loadCanvasSyncMetadata(projectId)?.source, "local");

    // Advance past 8s Convex debounce: exactly ONE Convex save fires with the final state.
    await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
    assert.equal(saveCanvasCalls.length, 1, "120-frame burst must collapse to 1 Convex save");

    // Edit -> Undo back to lastSavedHash before debounce: 0 per-frame serializations AND 0 Convex saves.
    probeReads = 0;
    saveCanvasCalls.length = 0;
    await act(async () => {
      latestCtx!.dispatch({ type: "PUSH_HISTORY", description: "Temp move" });
    });
    for (let frame = 1; frame <= 20; frame += 1) {
      await act(async () => {
        latestCtx!.dispatch({ type: "MOVE_ITEM", itemId: "n1", x: 180 + frame, y: 120 + frame });
      });
    }
    await act(async () => {
      latestCtx!.dispatch({ type: "UNDO" });
    });
    assert.equal(probeReads, 0, "edit + undo frames must not serialize synchronously during render");
    await advanceVirtualTimers(CONVEX_SAVE_DEBOUNCE_MS + 1_000);
    assert.equal(
      saveCanvasCalls.length,
      0,
      "undoing back to lastSavedHash before debounce must NOT send a Convex save",
    );

    // Rapid edit followed IMMEDIATELY (0ms, before 500ms debounce) by unmount:
    // unmount flush must detect dirty state via lazy hash and flush BOTH localStorage and Convex.
    probeReads = 0;
    saveCanvasCalls.length = 0;
    await act(async () => {
      latestCtx!.dispatch({ type: "MOVE_ITEM", itemId: "n1", x: 999, y: 888 });
    });
    assert.equal(probeReads, 0, "rapid edit before unmount must not hash during render");

    await act(async () => {
      reactRoot.unmount();
      await Promise.resolve();
    });
    assert.equal(
      saveCanvasCalls.length,
      1,
      "unmount immediately after rapid edit must detect dirty state and flush to Convex",
    );
    const cachedAfterUnmount = loadSavedUnifiedCanvas(projectId);
    const unmountedN1 = cachedAfterUnmount?.items.find((i) => i.id === "n1") as NoteItem | undefined;
    assert.equal(unmountedN1?.x, 999);
    assert.equal(unmountedN1?.y, 888);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    if (savedConvexUrl === undefined) {
      delete process.env.NEXT_PUBLIC_CONVEX_URL;
    } else {
      process.env.NEXT_PUBLIC_CONVEX_URL = savedConvexUrl;
    }
    for (const key of domKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    happyWindow.close();
  }
}

async function main() {
  testStripCanvasForPersistence();
  testRemoteWinsWhenNewer();
  testNewerRemoteRevisionWinsDespiteNewerLocalClock();
  testStaleLocalRevisionDoesNotOverrideRemote();
  testSameRevisionUnsyncedLocalMayPush();
  testSameRevisionInSyncKeepsLocalWithoutPush();
  testOutstandingSaveMustMatch();
  testRemoteUsedWhenNoLocalMeta();
  testSeedWhenNoRemote();
  testExternalReloadPrompt();
  testNormalizeRemoteCanvasState();
  testSharedSavePayloadForUiAndAgent();
  testSharedConvexPersistPath();
  testStructuredConvexErrorDetection();
  testBoundedRetryBackoffAndCleanupContracts();
  testPreReconcileEditsPreservedAndFlushed();
  testStaleCacheWithSyncedMetaDoesNotOverwriteRemote();
  await testReactMountCachedSnapshotDoesNotUploadStaleCache();
  testQuotaExceededDoesNotTouchSyncMetaAndSkipsRedundantRefWrites();
  await testFullCacheAfterConvexSaveDoesNotOverwriteOnReload();
  await testRevisionNineToTenFullStoragePreservesDraftOnReload();
  testSixScreenGenerationDoesNotDuplicateTreesInPromptHistory();
  testGenerationRejectsOversizedFinalCanvasBeforeReplaceSite();
  await testPendingCloudLookupSyncStatusGuardInPromptComposer();
  await testPreviouslySavedPromptRunSnapshotsPreservedAcrossLoadAndSave();
  testPostReloadPromptRunRestoreDoesNotFallbackToLiveSiteId();
  await testZeroPerFrameSerializationDuringDragAndFlushCorrectness();
  console.log("proof:convex-canvas-sync passed (27/27)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
