/**
 * Proof gate — the server hashes the decoded canvas, not the stored JSON string.
 *
 * `canvasDocuments.state` is stored as a JSON string (canvas-state-codec.ts).
 * The browser hashes the decoded object. If the server hashed the string
 * whole, viewport / selection / timestamps would leak into the hash and the
 * `unchanged: true` early return in persistCanvasState would never fire.
 *
 * This gate locks:
 * 1. A stored JSON string hashes equal to the decoded object.
 * 2. A legacy stored object hashes equal to the object.
 * 3. Viewport, selection and updatedAt are ignored in string form.
 * 4. Content changes are not ignored in string form.
 * 5. A malformed string does not throw.
 * 6. convex/projects.ts uses hashStoredCanvasState for the write.
 * 7. The real saveCanvas / saveCanvasForAgent handlers (on FakeConvex) no-op
 *    on viewport / selection / updatedAt changes, bump on real changes, and
 *    migrate legacy rows (raw-string contentHash, object state) correctly.
 *
 * Run: npm run proof:canvas-hash-stored
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashCanvasPersistState, hashStoredCanvasState } from "../lib/canvas/canvas-content-hash";
import { encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { prepareCanvasDocumentSave } from "../lib/canvas/canvas-document";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import type { ArtboardItem } from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";
import { installConvexAuthStub, FakeConvex, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret";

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

function artboard(id: string): ArtboardItem {
  return {
    id,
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
}

const empty = createEmptyCanvas();
const base = { ...empty, items: [...empty.items, artboard("ab-1")] };

function testStringEqualsObject() {
  assert.equal(
    hashStoredCanvasState(encodeStoredCanvasState(base)),
    hashCanvasPersistState(base),
    "stored JSON string must hash like the decoded object",
  );
}

function testLegacyObject() {
  assert.equal(
    hashStoredCanvasState(base),
    hashCanvasPersistState(base),
    "legacy stored object must hash like the object",
  );
}

function testNoiseIgnoredInStringForm() {
  const noisy = {
    ...base,
    viewport: { ...base.viewport, pan: { x: 480, y: -120 } },
    selection: { ...base.selection, selectedItemIds: ["ab-1"] },
    updatedAt: 123,
  };
  assert.equal(
    hashStoredCanvasState(encodeStoredCanvasState(noisy)),
    hashStoredCanvasState(encodeStoredCanvasState(base)),
    "viewport / selection / updatedAt must not change the stored hash",
  );
}

function testContentNotIgnored() {
  const more = { ...base, items: [...base.items, artboard("ab-2")] };
  assert.notEqual(
    hashStoredCanvasState(encodeStoredCanvasState(more)),
    hashStoredCanvasState(encodeStoredCanvasState(base)),
    "an added item must change the stored hash",
  );
}

function testBadInputDoesNotThrow() {
  assert.equal(typeof hashStoredCanvasState("{not json"), "string");
  // A malformed string must not collide with another one or with a real
  // canvas, or a real change could be dropped as a no-op.
  assert.notEqual(hashStoredCanvasState("{not json"), hashStoredCanvasState("{not json either"));
  assert.notEqual(hashStoredCanvasState("{not json"), hashStoredCanvasState(encodeStoredCanvasState(base)));
}

function testWiring() {
  const projects = read("convex/projects.ts");
  assert.match(projects, /hashStoredCanvasState\(args\.state\)/);
  assert.doesNotMatch(projects, /hashCanvasPersistState\(/);
}

/** Encode a state exactly as the browser and the agent client send it. */
function wire(state: unknown) {
  const prepared = prepareCanvasDocumentSave(state as any);
  return { state: encodeStoredCanvasState(prepared.state), schemaVersion: prepared.schemaVersion };
}

async function testRealMutation() {
  const projects = await import("../convex/projects");
  const db = new FakeConvex();
  const ana = seedOwner(db, "ana");
  db.as(ana.userId);

  const docFor = (projectId: string) =>
    db.rows("canvasDocuments").find((row) => row.projectId === projectId)!;
  const snapshots = () => db.rows("canvasSnapshots").length;
  const save = (projectId: string, state: unknown, expectedRevision?: number) =>
    db.run(projects.saveCanvas, { projectId, ...wire(state), expectedRevision });

  const noisy = {
    ...base,
    viewport: { pan: { x: 400, y: -20 }, zoom: 1 },
    selection: { ...base.selection, selectedItemIds: ["ab-1"] },
    updatedAt: "2031-01-01T00:00:00.000Z",
  };
  const moved = { ...base, items: [{ ...artboard("ab-1"), x: 200 }] };

  // First save: revision 1, stored hash is the browser's hash.
  const first = await save(ana.projectId, base);
  assert.equal(first.revision, 1);
  assert.equal(docFor(ana.projectId).contentHash, prepareCanvasDocumentSave(base).contentHash);

  // Viewport / selection / updatedAt only: no-op, no snapshot.
  const snapshotsBefore = snapshots();
  const noop = await save(ana.projectId, noisy, 1);
  assert.equal(noop.unchanged, true, "viewport / selection / updatedAt only must be unchanged");
  assert.equal(noop.revision, 1);
  assert.equal(docFor(ana.projectId).revision, 1);
  assert.equal(snapshots(), snapshotsBefore, "a no-op save must not write a snapshot");

  // Real change: revision 2.
  const change = await save(ana.projectId, moved, 1);
  assert.equal(change.unchanged, false);
  assert.equal(change.revision, 2);

  // Agent save that differs only in selection: no-op.
  process.env.ALLOW_SERVICE_AGENT_ACCESS = "true";
  const agent = await db.run(projects.saveCanvasForAgent, {
    projectId: ana.projectId,
    ...wire({ ...moved, selection: { ...moved.selection, activeItemId: "ab-1", selectedItemIds: ["ab-1"] } }),
    expectedRevision: 2,
    serviceSecret: "proof-secret",
  });
  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  assert.equal(agent.unchanged, true, "agent selection-only write must be unchanged");
  assert.equal(agent.revision, 2);

  // Legacy row whose contentHash is the hash of the raw string (pre-fix server).
  const legacy = docFor(ana.projectId);
  await db.ctx().db.patch(legacy._id, { contentHash: hashCanvasPersistState(legacy.state) });
  const migrate = await save(ana.projectId, moved, 2);
  assert.equal(migrate.unchanged, false, "first save after deploy proceeds once");
  assert.equal(migrate.revision, 3);
  assert.equal(docFor(ana.projectId).contentHash, prepareCanvasDocumentSave(moved).contentHash);
  const afterMigrate = await save(ana.projectId, moved, 3);
  assert.equal(afterMigrate.unchanged, true, "next identical save is unchanged");
  assert.equal(afterMigrate.revision, 3);

  // Legacy row whose state is an object and which has no contentHash.
  const bo = seedOwner(db, "bo");
  db.as(bo.userId);
  db.insertRaw("canvasDocuments", {
    ownerId: bo.userId,
    projectId: bo.projectId,
    schemaVersion: 4,
    documentVersion: 1,
    revision: 1,
    state: prepareCanvasDocumentSave(base).state,
    status: "active",
    lastSavedAt: db.now(),
    createdAt: db.now(),
    updatedAt: db.now(),
    lastSnapshotAt: db.now(),
    lastSnapshotRevision: 1,
  });
  assert.equal(docFor(bo.projectId).contentHash, undefined);
  const objectSame = await save(bo.projectId, base, 1);
  assert.equal(objectSame.unchanged, true, "identical save over a legacy object row is unchanged");
  assert.equal(objectSame.revision, 1);
  const objectChange = await save(bo.projectId, moved, 1);
  assert.equal(objectChange.unchanged, false);
  assert.equal(objectChange.revision, 2);
}

async function main() {
  testStringEqualsObject();
  testLegacyObject();
  testNoiseIgnoredInStringForm();
  testContentNotIgnored();
  testBadInputDoesNotThrow();
  testWiring();
  await testRealMutation();
  console.log("[proof:canvas-hash-stored] ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
