/**
 * Proof gate — canvas Convex save thrash + snapshot retention.
 *
 * Sep 2026 prod: saveCanvas ~720K and loadCanvas ~696K, almost 1:1, because
 * every reducer change scheduled a write and every write inserted a snapshot.
 *
 * This gate locks:
 * 1. Persist fingerprint ignores viewport / selection / prompt chrome.
 * 2. Local edits in one debounce window → one flush; pan-only → zero.
 * 3. Remote APPLY does not cascade a Convex save.
 * 4. Snapshots are not inserted on every user revision.
 *
 * Run: npm run proof:canvas-save-throttle
 */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import {
  CANVAS_SNAPSHOT_EVERY_N_REVISIONS,
  CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT,
  CANVAS_SNAPSHOT_MIN_INTERVAL_MS,
  CONVEX_SAVE_DEBOUNCE_MS,
  hashCanvasPersistState,
  shouldWriteCanvasSnapshot,
} from "../lib/canvas/canvas-save-policy";
import { prepareCanvasDocumentSave } from "../lib/canvas/canvas-document";
import { canReplaceCanvasCache } from "../lib/canvas/canvas-persistence";
import { CanvasSaveQueue } from "../lib/canvas/canvas-save-queue";
import { reconcileCanvasSources, type RemoteCanvasDocument } from "../lib/canvas/canvas-convex-sync";
import type { ArtboardItem, UnifiedCanvasState } from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string) {
  return readFileSync(join(root, relative), "utf8");
}

const sampleTree: DesignNode = {
  id: "proof-root",
  type: "frame",
  name: "Root",
  style: { display: "flex", width: 1440, height: 900 },
  children: [],
};

function withArtboard(state = createEmptyCanvas()) {
  const item: ArtboardItem = {
    id: "ab-1",
    kind: "artboard",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Desktop",
    pageTree: sampleTree,
    compiledCode: "/* regenerated */",
  };
  return { ...state, items: [...state.items, item] };
}

function testFingerprintIgnoresEphemeralChrome() {
  const base = withArtboard();
  const noisy = {
    ...base,
    updatedAt: new Date(9_999_999).toISOString(),
    viewport: { pan: { x: 480, y: -120 }, zoom: 1.75 },
    selection: {
      selectedItemIds: ["ab-1"],
      activeItemId: "ab-1",
      selectedNodeId: "proof-root",
      selectedNodeIds: ["proof-root"],
    },
    prompt: {
      ...base.prompt,
      isOpen: !base.prompt.isOpen,
      splitRatio: 0.4,
      isGenerating: true,
      agentSteps: ["Composing layout..."],
      generationResult: "success" as const,
    },
  };

  assert.equal(
    hashCanvasPersistState(base),
    hashCanvasPersistState(noisy),
    "viewport, selection, prompt chrome, and updatedAt must not dirty Convex",
  );

  const moved = {
    ...base,
    items: base.items.map((item) =>
      item.id === "ab-1" ? { ...item, x: item.x + 40 } : item,
    ),
  };
  assert.notEqual(
    hashCanvasPersistState(base),
    hashCanvasPersistState(moved),
    "item edits must dirty Convex",
  );

  const payload = prepareCanvasDocumentSave(noisy);
  assert.equal(payload.contentHash, hashCanvasPersistState(base));
  assert.equal(payload.state.prompt.isGenerating, false);
}

function remote(state: UnifiedCanvasState, revision = 4) {
  return { state, revision, lastSavedAt: 1000, updatedAt: 1000 };
}

type Save = ConstructorParameters<typeof CanvasSaveQueue>[2]["save"];

function createQueue(
  localState: UnifiedCanvasState,
  save: Save,
  remoteDoc: RemoteCanvasDocument | null = remote(localState),
  onConflict: () => void = () => assert.fail("unexpected conflict"),
) {
  const result = reconcileCanvasSources({
    localState,
    localMeta: { revision: 4, savedAt: 2000, source: "local" },
    remoteDoc,
  });
  return new CanvasSaveQueue(result, remoteDoc, { save, onConflict, onSaved: () => {} });
}

async function testReconcileAndDelete() {
  const base = withArtboard();
  const writes: [number, number][] = [];
  const save: Save = async (payload, expectedRevision) => {
    writes.push([expectedRevision, payload.state.items.length]);
    return { revision: expectedRevision + 1 };
  };
  await createQueue(base, save, null).flush();
  const queue = createQueue(base, save, remote(createEmptyCanvas()));
  await queue.flush();
  queue.update({ ...base, items: [] });
  await queue.flush();
  assert.deepEqual(writes, [[0, 1], [4, 1], [5, 0]], "seed, offline draft and final delete");
}

async function testDebounceAndUndo() {
  const base = withArtboard();
  const writes: string[] = [];
  const queue = createQueue(base, async ({ state }, revision) => {
    writes.push(state.prompt.value);
    return { revision: revision + 1 };
  });
  assert.ok(CONVEX_SAVE_DEBOUNCE_MS >= 8000, "debounce must stay raised");
  const edit = (value: string) => ({ ...base, prompt: { ...base.prompt, value } });
  for (let i = 0; i < 40; i++) {
    queue.update({ ...base, viewport: { ...base.viewport, zoom: i + 1 } });
    mock.timers.tick(500);
  }
  assert.equal(writes.length, 0, "pan only");
  for (let i = 0; i < 24; i++) {
    mock.timers.tick(80);
    queue.update(edit(String(i)));
  }
  mock.timers.tick(CONVEX_SAVE_DEBOUNCE_MS - 1);
  assert.equal(writes.length, 0);
  queue.update({ ...edit("23"), viewport: { ...base.viewport, zoom: 2 } });
  mock.timers.tick(1);
  await Promise.resolve();
  assert.deepEqual(writes, ["23"], "pan does not postpone the edit");
  queue.update(edit("unsaved"));
  queue.update(edit("23"));
  mock.timers.tick(CONVEX_SAVE_DEBOUNCE_MS);
  assert.equal(queue.pending, false, "undo to saved cancels the queued write");
  queue.update(edit("discarded"));
  queue.adopt(base, 6);
  queue.update({ ...base, updatedAt: new Date().toISOString() });
  mock.timers.tick(CONVEX_SAVE_DEBOUNCE_MS);
  assert.deepEqual(writes, ["23"], "remote APPLY cancels pending edits and never echoes");
}

async function testInFlightEdits() {
  const base = withArtboard();
  const edit = (value: string) => ({ ...base, prompt: { ...base.prompt, value } });
  for (const next of ["newer", "", "remote"]) {
    const writes: [number, string][] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const queue = createQueue(base, async ({ state }, revision) => {
      writes.push([revision, state.prompt.value]);
      await pending;
      return { revision: revision + 1 };
    });
    queue.update(edit("first"));
    const saving = queue.flush();
    const ack = { ...remote(edit("first"), 5), contentHash: hashCanvasPersistState(edit("first")) };
    assert.ok(queue.isAcknowledgement(ack), "subscription update may precede the mutation result");
    if (next === "remote") queue.adopt(edit(next), 6);
    else queue.update(edit(next));
    mock.timers.tick(CONVEX_SAVE_DEBOUNCE_MS);
    assert.deepEqual(writes, [[4, "first"]], "serialize writes");
    release();
    await saving;
    assert.equal(queue.revision, 6);
    assert.deepEqual(writes.slice(1), next === "remote" ? [] : [[5, next]], "retain edits and undo, respect reload");
  }
}

async function testConflictAndRetry() {
  let conflicts = 0;
  let attempts = 0;
  const queue = createQueue(withArtboard(), async () => {
    attempts++;
    throw new Error(attempts === 1 ? "offline" : "CANVAS_REVISION_CONFLICT");
  }, null, () => { conflicts++; });
  const warning = mock.method(console, "warn", () => {});
  try {
    await queue.flush();
    assert.equal(warning.mock.callCount(), 1);
  } finally {
    warning.mock.restore();
  }
  mock.timers.tick(1500);
  await Promise.resolve();
  assert.equal(conflicts, 1);
  mock.timers.tick(2 * CONVEX_SAVE_DEBOUNCE_MS);
  queue.close();
  assert.equal(attempts, 2, "one retry, then stop completely on a conflict");
}

function testStaleCacheAndOwnership() {
  const local = { revision: 3, savedAt: 3500, source: "local" as const, convexProjectId: "alice" };
  const advanced = { ...local, revision: 4, savedAt: 4000, source: "remote" as const };
  assert.ok(canReplaceCanvasCache(local, local, advanced));
  assert.ok(!canReplaceCanvasCache(local, advanced, local), "a stale tab cannot replace rev 4");
  assert.ok(!canReplaceCanvasCache(local, advanced, advanced), "a late ack cannot replace another tab's data");
  assert.ok(!canReplaceCanvasCache(local, { ...local, savedAt: 3550 }, local), "same revision, newer draft");
  assert.ok(!canReplaceCanvasCache(local, local, { ...advanced, convexProjectId: "bob" }), "shared slug");

  const remoteDoc = remote(createEmptyCanvas());
  const result = reconcileCanvasSources({
    localState: withArtboard(),
    localMeta: advanced,
    remoteDoc: { ...remoteDoc, contentHash: hashCanvasPersistState(remoteDoc.state) },
  });
  assert.equal(result.shouldReplaceLocal, true, "stale body paired with a newer revision");
  assert.equal(result.pushLocalToRemote, false);
}

function testSnapshotPolicy() {
  const now = 1_000_000;
  assert.equal(
    shouldWriteCanvasSnapshot({
      writer: "user",
      isInsert: true,
      nextRevision: 1,
      lastSnapshotAt: null,
      lastSnapshotRevision: null,
      now,
    }),
    true,
  );
  assert.equal(
    shouldWriteCanvasSnapshot({
      writer: "user",
      isInsert: false,
      nextRevision: 2,
      lastSnapshotAt: now,
      lastSnapshotRevision: 1,
      now: now + 1_000,
    }),
    false,
    "user revision 2 must not snapshot",
  );
  assert.equal(
    shouldWriteCanvasSnapshot({
      writer: "agent",
      isInsert: false,
      nextRevision: 2,
      lastSnapshotAt: now,
      lastSnapshotRevision: 1,
      now: now + 1_000,
    }),
    true,
    "agent writes always snapshot",
  );
  assert.equal(
    shouldWriteCanvasSnapshot({
      writer: "user",
      isInsert: false,
      nextRevision: 1 + CANVAS_SNAPSHOT_EVERY_N_REVISIONS,
      lastSnapshotAt: now,
      lastSnapshotRevision: 1,
      now: now + 1_000,
    }),
    true,
  );
  assert.equal(
    shouldWriteCanvasSnapshot({
      writer: "user",
      isInsert: false,
      nextRevision: 3,
      lastSnapshotAt: now,
      lastSnapshotRevision: 1,
      now: now + CANVAS_SNAPSHOT_MIN_INTERVAL_MS,
    }),
    true,
  );
  assert.ok(CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT >= 10);
}

function testSourceContracts() {
  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /new CanvasSaveQueue/);
  assert.match(context, /queue\.adopt\(/);
  assert.match(context, /queueRef\.current\?\.update\(state\)/);
  assert.doesNotMatch(context, /loadedItemCountRef|hashCanvasPersistState/);
  const queue = read("lib/canvas/canvas-save-queue.ts");
  assert.match(queue, /CONVEX_SAVE_DEBOUNCE_MS/);
  assert.match(queue, /this\.payload\.contentHash !== this\.savedHash/);
  assert.doesNotMatch(context, /CONVEX_SAVE_THROTTLE_MS\s*=\s*3500/);
  const projects = read("convex/projects.ts");
  assert.match(projects, /hashCanvasPersistState/);
  assert.match(projects, /shouldWriteCanvasSnapshot/);
  assert.match(projects, /unchanged: true/);
  assert.match(projects, /if \(writeSnapshot\)/);
  assert.match(projects, /pruneCanvasSnapshots/);
  assert.match(projects, /parseCanvasWriter\(args\.writer\) \?\? "user"/);
  assert.match(projects, /persistCanvasState\(ctx, project, args, writer\)/);
  assert.match(projects, /persistCanvasState\(ctx, project, args, "agent"\)/);
  assert.equal(
    (projects.match(/return await persistCanvasState/g) ?? []).length,
    3,
  );

  const schema = read("convex/schema.ts");
  assert.match(schema, /contentHash/);
  assert.match(schema, /lastSnapshotAt/);
  assert.match(schema, /Newest 20 per document are kept/);

  const verify = read("docs/VERIFY.md");
  assert.match(verify, /Canvas save throttle/);
  assert.match(verify, /npm run proof:canvas-save-throttle/);
}

// Optional microbenchmark of change detection alone. Neither path renders
// the canvas or performs storage or network I/O.
function benchmarkViewportUpdates() {
  const state = createEmptyCanvas();
  state.items = Array.from({ length: 2500 }, (_, i) => ({
    id: `note-${i}`, kind: "note", text: "Review design with team next week",
    x: i * 10, y: i * 7, width: 250, height: 150, zIndex: i, locked: false, color: "#BBBBBB",
  }));
  const updates = Array.from({ length: 100 }, (_, i) => ({
    ...state, viewport: { ...state.viewport, zoom: 1 + i / 100 },
  }));
  const baseline = hashCanvasPersistState(state);
  const queue = createQueue(state, async () => assert.fail("unexpected save"));
  function measure(label: string, update: (next: UnifiedCanvasState) => void) {
    updates.slice(0, 20).forEach(update);
    const samples = Array.from({ length: 3 }, () => {
      const start = performance.now();
      updates.forEach(update);
      return performance.now() - start;
    });
    console.log(`${label}, 100 viewport changes, median ${samples.sort((a, b) => a - b)[1].toFixed(3)} ms`);
  }
  measure("Full document hashing", (next) => assert.equal(hashCanvasPersistState(next), baseline));
  measure("Save queue", (next) => queue.update(next));
  assert.equal(queue.pending, false);
}

async function main() {
  testFingerprintIgnoresEphemeralChrome();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await testReconcileAndDelete();
    await testDebounceAndUndo();
    await testInFlightEdits();
    await testConflictAndRetry();
  } finally {
    mock.timers.reset();
  }
  testStaleCacheAndOwnership();
  testSnapshotPolicy();
  testSourceContracts();
  if (process.argv.includes("--benchmark")) benchmarkViewportUpdates();
  console.log("proof:canvas-save-throttle passed (8/8)");
}

void main();
