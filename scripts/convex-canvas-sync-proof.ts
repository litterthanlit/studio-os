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
import { ConvexError } from "convex/values";
import {
  decideSignedInCanvasSource,
  isValidRemoteCanvasState,
  normalizeRemoteCanvasState,
  reconcileCanvasSources,
  shouldPromptExternalReload,
  stripCanvasForPersistence,
} from "../lib/canvas/canvas-convex-sync";
import {
  CANVAS_SAVE_MAX_RETRIES,
  CANVAS_SAVE_RETRY_BASE_MS,
  CANVAS_SAVE_RETRY_MAX_MS,
  computeCanvasSaveRetryDelayMs,
  extractCanvasSaveErrorCode,
  isCanvasRevisionConflictError,
  isCanvasUserEditAction,
  isPermanentCanvasSaveError,
  resolveInitialReconcile,
} from "../lib/canvas/canvas-context";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import {
  applyCanvasDocumentWrite,
  CANVAS_DOCUMENT_SCHEMA_VERSION,
  prepareCanvasDocumentSave,
} from "../lib/canvas/canvas-document";
import { createEmptyCanvas, type NoteItem } from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";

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
    /initialReconciledProjectId,\s*\n\s*isHydrated,\s*\n\s*persistHash/,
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
}

function main() {
  testStripCanvasForPersistence();
  testRemoteWinsWhenNewer();
  testNewerRemoteRevisionWinsDespiteNewerLocalClock();
  testStaleLocalRevisionDoesNotOverrideRemote();
  testSameRevisionUnsyncedLocalMayPush();
  testSameRevisionInSyncKeepsLocalWithoutPush();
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
  console.log("proof:convex-canvas-sync passed (16/16)");
}

main();
