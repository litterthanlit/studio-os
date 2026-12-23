/**
 * Proof gate — P2 Convex Scaling & Guardrails:
 *  1. Bug #23: `persistCanvasState` enforces pre-write 950 KiB UTF-8 byte-size guard
 *     with structured `ConvexError({ code: "CANVAS_TOO_LARGE", bytes, maxBytes })`
 *     before touching `canvasDocuments` or `canvasSnapshots`, and integrates cleanly
 *     with non-retryable client/agent error handling.
 *  2. Inefficiency #7: `inspirationImages` queries (`listPublic`, `getDaily`) apply
 *     `scoreOverall >= minScore` inside the `by_status_score` index range, scan
 *     descending (`.order("desc")`), return highest-scoring images first, and avoid
 *     redundant `db.get` reads when updating `displayCount`.
 *  3. Inefficiency #8: `designMemory.ts`, `evals.ts`, and `inspiration.ts` use bounded
 *     `.take(...)` queries (zero unbounded `.collect()`) and `evals.agreementData`
 *     eliminates the 1,001-query N+1 fan-out in favor of a batched `by_pair` range read.
 *
 * Run: npm run proof:convex-scaling
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConvexError } from "convex/values";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { MAX_CANVAS_STATE_BYTES, measureCanvasStateBytes } from "../lib/canvas/canvas-save-policy";
import { getConvexErrorCode, isConvexErrorCode } from "../lib/convex/convex-error";
import { isPermanentCanvasSaveError } from "../lib/canvas/canvas-context";
import { writeCanvasWithRebase } from "../lib/agent/canvas-write-rebase";

installConvexAuthStub();
const SECRET = "proof-convex-scaling-secret";
process.env.CONVEX_INTERNAL_API_SECRET = SECRET;

const root = process.cwd();
function readSource(relPath: string): string {
  return readFileSync(join(root, relPath), "utf8");
}

function makeExactUtf8JsonString(targetBytes: number): string {
  const prefix = '{"schemaVersion":4,"items":[{"id":"n1","kind":"note","text":"';
  const suffix = '"}]}';
  const overhead = Buffer.byteLength(prefix + suffix, "utf8");
  assert.ok(targetBytes >= overhead);
  const payload = `${prefix}${"a".repeat(targetBytes - overhead)}${suffix}`;
  assert.equal(Buffer.byteLength(payload, "utf8"), targetBytes);
  return payload;
}

async function expectCanvasTooLarge(
  fn: () => Promise<unknown>,
  expectedMinBytes: number,
  label: string,
) {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof ConvexError, `${label}: must throw ConvexError`);
  const data = caught.data as { code?: unknown; bytes?: unknown; maxBytes?: unknown };
  assert.equal(data?.code, "CANVAS_TOO_LARGE", `${label}: code must be CANVAS_TOO_LARGE`);
  assert.equal(data?.maxBytes, MAX_CANVAS_STATE_BYTES, `${label}: maxBytes must be 950 KiB`);
  assert.ok(
    typeof data?.bytes === "number" && data.bytes >= expectedMinBytes,
    `${label}: bytes (${String(data?.bytes)}) must be >= ${expectedMinBytes}`,
  );
  // Simulate production Convex message redaction: structured data must still classify cleanly.
  caught.message = "[CONVEX M(projects:saveCanvas)] [Request ID: req-scaling] Server Error";
  assert.equal(getConvexErrorCode(caught), "CANVAS_TOO_LARGE", `${label}: getConvexErrorCode extracts code`);
  assert.equal(isConvexErrorCode(caught, "CANVAS_TOO_LARGE"), true, `${label}: isConvexErrorCode matches`);
  assert.equal(isPermanentCanvasSaveError(caught), true, `${label}: editor treats as permanent non-retryable error`);
  return caught;
}

async function proof1CanvasByteSizeGuard() {
  const projects = await import("../convex/projects");
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  db.as(alice.userId);

  assert.equal(MAX_CANVAS_STATE_BYTES, 950 * 1024);

  const oversizedInitial = makeExactUtf8JsonString(MAX_CANVAS_STATE_BYTES + 1);
  await expectCanvasTooLarge(
    () => db.run(projects.saveCanvas, { projectId: alice.projectId, state: oversizedInitial, schemaVersion: 4 }),
    MAX_CANVAS_STATE_BYTES + 1,
    "initial saveCanvas > 950 KiB",
  );
  assert.equal(db.rows("canvasDocuments").length, 0, "oversized initial write must not insert canvasDocuments");
  assert.equal(db.rows("canvasSnapshots").length, 0, "oversized initial write must not insert canvasSnapshots");

  // Exact 950 KiB (972,800 bytes) payload succeeds on insert
  const exactLimit = makeExactUtf8JsonString(MAX_CANVAS_STATE_BYTES);
  assert.equal(measureCanvasStateBytes(exactLimit), MAX_CANVAS_STATE_BYTES);
  const saved = await db.run(projects.saveCanvas, {
    projectId: alice.projectId,
    state: exactLimit,
    schemaVersion: 4,
  });
  assert.equal(saved.revision, 1);
  assert.equal(saved.unchanged, false);
  assert.equal(db.rows("canvasDocuments").length, 1);
  assert.equal(db.rows("canvasSnapshots").length, 1);

  // Oversized update on existing doc (user, user-agent, and service-agent paths) fails before mutating DB
  await expectCanvasTooLarge(
    () =>
      db.run(projects.saveCanvas, {
        projectId: alice.projectId,
        state: oversizedInitial,
        expectedRevision: 1,
        schemaVersion: 4,
      }),
    MAX_CANVAS_STATE_BYTES + 1,
    "update saveCanvas > 950 KiB",
  );
  await expectCanvasTooLarge(
    () =>
      db.run(projects.saveCanvasForUserAgent, {
        projectId: alice.projectId,
        actingUserId: alice.userId,
        serviceSecret: SECRET,
        state: oversizedInitial,
        expectedRevision: 1,
        schemaVersion: 4,
      }),
    MAX_CANVAS_STATE_BYTES + 1,
    "saveCanvasForUserAgent > 950 KiB",
  );

  process.env.ALLOW_SERVICE_AGENT_ACCESS = "true";
  try {
    await expectCanvasTooLarge(
      () =>
        db.run(projects.saveCanvasForAgent, {
          projectId: alice.projectId,
          serviceSecret: SECRET,
          state: oversizedInitial,
          expectedRevision: 1,
          schemaVersion: 4,
        }),
      MAX_CANVAS_STATE_BYTES + 1,
      "saveCanvasForAgent > 950 KiB",
    );
  } finally {
    delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  }

  // Multibyte UTF-8 string: 512k UTF-16 code units (< 972,800 chars) but 1,024,000 UTF-8 bytes (> 950 KiB)
  const multibyteOver = "é".repeat(500 * 1024);
  assert.ok(multibyteOver.length < MAX_CANVAS_STATE_BYTES);
  assert.equal(measureCanvasStateBytes(multibyteOver), 1000 * 1024);
  await expectCanvasTooLarge(
    () =>
      db.run(projects.saveCanvas, {
        projectId: alice.projectId,
        state: multibyteOver,
        expectedRevision: 1,
        schemaVersion: 4,
      }),
    1000 * 1024,
    "multibyte UTF-8 string > 950 KiB",
  );

  // Legacy unstringified object payload > 950 KiB serialized bytes
  await expectCanvasTooLarge(
    () =>
      db.run(projects.saveCanvas, {
        projectId: alice.projectId,
        state: { schemaVersion: 4, items: [{ id: "big", kind: "note", text: "x".repeat(960 * 1024) }] },
        expectedRevision: 1,
        schemaVersion: 4,
      }),
    960 * 1024,
    "unstringified legacy object > 950 KiB",
  );

  // Existing document & snapshots are completely untouched by all rejected oversized writes
  const docAfter = db.rows("canvasDocuments")[0]!;
  assert.equal(docAfter.revision, 1, "rejected oversized saves must not bump revision");
  assert.equal(docAfter.state, exactLimit, "rejected oversized saves must not alter stored state");
  assert.equal(db.rows("canvasSnapshots").length, 1, "rejected oversized saves must not insert snapshots");

  // writeCanvasWithRebase does NOT retry CANVAS_TOO_LARGE (exactly 1 save attempt)
  let saveAttempts = 0;
  let rebaseCaught: unknown;
  try {
    await writeCanvasWithRebase({
      load: async () => ({ revision: 1, state: null }),
      save: async () => {
        saveAttempts += 1;
        throw new ConvexError({ code: "CANVAS_TOO_LARGE", bytes: MAX_CANVAS_STATE_BYTES + 10, maxBytes: MAX_CANVAS_STATE_BYTES });
      },
      buildOperations: () => [{ type: "add_item", item: { kind: "note", text: "oversized test", x: 0, y: 0 } }],
    });
  } catch (err) {
    rebaseCaught = err;
  }
  assert.equal(saveAttempts, 1, "writeCanvasWithRebase must not retry CANVAS_TOO_LARGE");
  assert.equal(isConvexErrorCode(rebaseCaught, "CANVAS_TOO_LARGE"), true);

  console.log("[proof:convex-scaling] 1. persistCanvasState 950 KiB pre-write UTF-8 guard verified");
}

async function proof2InspirationDescendingIndexBounds() {
  const inspiration = await import("../convex/inspiration");
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  db.as(alice.userId);

  const seedImage = (
    sourceId: string,
    curationStatus: "pending" | "approved" | "rejected" | "featured",
    scoreOverall: number,
  ) =>
    db.insertRaw("inspirationImages", {
      source: "sample",
      sourceId,
      imageUrl: `https://example.com/${sourceId}.jpg`,
      title: sourceId,
      scoreComposition: scoreOverall,
      scoreColor: scoreOverall,
      scoreMood: scoreOverall,
      scoreUniqueness: scoreOverall,
      scoreOverall,
      tags: [],
      colors: [],
      curationStatus,
      displayCount: 0,
      createdAt: db.now(),
      updatedAt: db.now(),
    });

  // Seed ascending by score (so naive ascending scan would return 75, 76, 82...)
  seedImage("approved-low-20", "approved", 20);
  seedImage("approved-low-74", "approved", 74);
  seedImage("approved-75", "approved", 75);
  seedImage("approved-82", "approved", 82);
  seedImage("approved-91", "approved", 91);
  seedImage("approved-99", "approved", 99);
  seedImage("rejected-100", "rejected", 100);
  seedImage("featured-low-60", "featured", 60);
  seedImage("featured-88", "featured", 88);
  seedImage("featured-96", "featured", 96);

  // 1. listPublic returns highest-scoring featured first, then highest-scoring approved, all >= minScore
  db.resetTelemetry();
  const pub = await db.run(inspiration.listPublic, { limit: 4, minScore: 75 });
  assert.deepEqual(
    pub.map((img: any) => img.sourceId),
    ["featured-96", "featured-88", "approved-99", "approved-91"],
    "listPublic must return highest-scoring featured then highest-scoring approved images",
  );
  assert.ok(pub.every((img: any) => img.scores.overall >= 75));

  // Verify index usage: by_status_score with gte("scoreOverall", 75), descending, .take(), zero .filter()
  const imgQueries = db.queryLog.filter((q) => q.table === "inspirationImages");
  assert.equal(imgQueries.length, 2, "listPublic executes 2 bounded index queries (featured + approved)");
  for (const q of imgQueries) {
    assert.equal(q.index, "by_status_score", "must use by_status_score index");
    assert.equal(q.direction, "desc", "must scan descending");
    assert.equal(q.op, "take", "must use bounded take");
    assert.equal(q.filterCount, 0, "must not post-filter scoreOverall in .filter()");
    assert.ok(
      q.constraints.some((c) => c.field === "scoreOverall" && c.op === "gte" && c.value === 75),
      "must apply gte('scoreOverall', minScore) inside index range",
    );
  }

  // When minScore excludes featured images, returns top-scoring approved images strictly descending
  const pubHigh = await db.run(inspiration.listPublic, { limit: 2, minScore: 97 });
  assert.deepEqual(
    pubHigh.map((img: any) => img.sourceId),
    ["approved-99"],
    "minScore=97 returns only approved-99 (never rejected-100 or lower scores)",
  );

  // 2. getDaily uses descending index bounds AND patches displayCount with 0 redundant db.get reads
  db.resetTelemetry();
  const daily1 = await db.run(inspiration.getDaily, { limit: 3, minScore: 75 });
  assert.deepEqual(
    daily1.images.map((img: any) => img.sourceId),
    ["featured-96", "featured-88", "approved-99"],
    "getDaily returns highest-scoring curated images",
  );
  const dailyImgQueries = db.queryLog.filter((q) => q.table === "inspirationImages");
  assert.equal(dailyImgQueries.length, 2);
  assert.ok(dailyImgQueries.every((q) => q.direction === "desc" && q.filterCount === 0 && q.op === "take"));
  // Only 1 db.get total (for requireUser resolving users:<id>); 0 redundant db.get calls on inspirationImages!
  assert.equal(db.dbGetCount, 1, `getDaily uncached must not re-fetch inspirationImages via db.get (got ${db.dbGetCount})`);
  for (const img of daily1.images) {
    const stored = db.table("inspirationImages").get(img.id)!;
    assert.equal(stored.displayCount, 1, "displayCount incremented without redundant db.get");
  }

  // Cached getDaily deduplicates duplicate imageIds before db.get
  const dailyRow = db.rows("inspirationDaily")[0]!;
  await db.ctx().db.patch(dailyRow._id, {
    imageIds: [daily1.images[0].id, daily1.images[0].id, daily1.images[1].id],
  });
  db.resetTelemetry();
  const dailyCached = await db.run(inspiration.getDaily, { limit: 3, minScore: 75 });
  assert.equal(dailyCached.images.length, 3, "cached getDaily preserves cached imageIds order/length");
  // 1 db.get for requireUser + 2 unique imageIds (not 3)
  assert.equal(db.dbGetCount, 3, "cached getDaily deduplicates imageIds before db.get");

  console.log("[proof:convex-scaling] 2. inspirationImages descending index bounds & N+1 elimination verified");
}

async function proof3BoundedQueriesAndNoNPlusOne() {
  const dm = await import("../convex/designMemory");
  const evals = await import("../convex/evals");
  const inspiration = await import("../convex/inspiration");

  // Static check: ZERO unbounded .collect() calls in designMemory.ts, evals.ts, inspiration.ts
  for (const rel of ["convex/designMemory.ts", "convex/evals.ts", "convex/inspiration.ts"]) {
    assert.doesNotMatch(readSource(rel), /\.collect\(\)/, `${rel} must not contain unbounded .collect()`);
  }

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const aliceProj2 = db.insertRaw("projects", {
    ownerId: alice.userId,
    name: "Alice Second",
    slug: "alice-second",
    color: "#4B57DB",
    visibility: "private",
    status: "active",
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  db.as(alice.userId);

  // 3a. designMemory.ts bounded queries on >200 project preferences and >500 owner preferences
  for (let i = 0; i < 230; i += 1) {
    db.insertRaw("preferences", {
      ownerId: alice.userId,
      projectId: alice.projectId,
      dimension: `dim-${i}`,
      rule: `Rule ${i}`,
      value: i,
      scope: { level: "project" },
      evidence: { eventIds: [`e-${i}`], count: 1 },
      confidence: 0.8,
      status: "accepted",
      origin: "human-edit",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
  }
  for (let i = 0; i < 540; i += 1) {
    db.insertRaw("preferences", {
      ownerId: alice.userId,
      projectId: aliceProj2,
      dimension: `user-dim-${i}`,
      rule: `User Rule ${i}`,
      value: i,
      scope: { level: "user" },
      evidence: { eventIds: [`u-${i}`], count: 1 },
      confidence: 0.9,
      status: "accepted",
      origin: "human-edit",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
  }

  db.resetTelemetry();
  const snap = await db.run(dm.getSnapshot, { projectId: alice.projectId });
  assert.equal(snap.preferences.length, 200, "getSnapshot caps project preferences at 200");
  assert.equal(snap.preferences[0].dimension, "dim-229", "getSnapshot keeps newest project preferences first");
  assert.ok(snap.userPreferences.length <= 500 && snap.userPreferences.length > 0, "getSnapshot caps owner preferences at 500");
  assert.equal(snap.userPreferences[0].dimension, "user-dim-539", "getSnapshot keeps newest user preferences first");
  assert.equal(
    db.queryLog.filter((q) => q.op === "collect").length,
    0,
    "getSnapshot executes 0 unbounded .collect() queries",
  );

  db.resetTelemetry();
  const listed = await db.run(dm.listPreferences, {
    projectId: alice.projectId,
    status: "accepted",
    includeUserScope: true,
  });
  assert.equal(listed.filter((p: any) => p.projectId === alice.projectId).length, 200);
  assert.ok(listed.filter((p: any) => p.projectId === aliceProj2).length <= 500);
  assert.equal(
    db.queryLog.filter((q) => q.op === "collect").length,
    0,
    "listPreferences executes 0 unbounded .collect() queries",
  );

  // 3b. evals.ts agreementData eliminates 1,001-query N+1 fan-out
  const MAX_AGREEMENT_LABEL_BUDGET = 25_000;
  const totalEvalLabelRowsReturned = (targetDb: FakeConvex) =>
    targetDb.queryLog
      .filter((q) => q.table === "evalLabels")
      .reduce((sum, q) => sum + q.returnedCount, 0);
  const assertWithinLabelBudget = (targetDb: FakeConvex, label: string) => {
    const read = totalEvalLabelRowsReturned(targetDb);
    assert.ok(
      read <= MAX_AGREEMENT_LABEL_BUDGET,
      `${label}: cumulative evalLabels rows returned (${read}) must stay <= ${MAX_AGREEMENT_LABEL_BUDGET}`,
    );
  };

  const pairCount = 120;
  for (let i = 0; i < pairCount; i += 1) {
    const id = `set1:case-${String(i).padStart(4, "0")}`;
    db.insertRaw("evalPairs", {
      pairId: id,
      set: "set1",
      category: i % 2 === 0 ? "editorial" : "saas",
      prompt: `Prompt ${i}`,
      aSource: "harnessed",
      bSource: "raw",
      judge: { winner: "a", confidence: 0.9, model: "openai/gpt-5" },
      createdAt: db.now(),
    });
    db.insertRaw("evalLabels", {
      pairId: id,
      labelerId: alice.userId,
      choice: "a",
      reason: `Reason 1 for ${i}`,
      createdAt: db.now(),
    });
    db.insertRaw("evalLabels", {
      pairId: id,
      labelerId: "users:reviewer-2",
      choice: "tie",
      reason: `Reason 2 for ${i}`,
      createdAt: db.now(),
    });
  }
  // Unrelated sets outside/around set1 must not leak into set1 results
  db.insertRaw("evalPairs", {
    pairId: "set0:case-0001",
    set: "set0",
    category: "other",
    prompt: "Other",
    aSource: "a",
    bSource: "b",
    createdAt: db.now(),
  });
  db.insertRaw("evalLabels", {
    pairId: "set0:case-0001",
    labelerId: alice.userId,
    choice: "b",
    reason: "Other set",
    createdAt: db.now(),
  });
  db.insertRaw("evalLabels", {
    pairId: "set1:case-0050-unmatched",
    labelerId: alice.userId,
    choice: "b",
    reason: "Orphan label inside lexicographical range",
    createdAt: db.now(),
  });

  db.resetTelemetry();
  const agreement = await db.run(evals.agreementData, { serviceSecret: SECRET, set: "set1" });
  assert.equal(agreement.length, pairCount, "agreementData returns all 120 pairs in set1");
  assert.ok(
    agreement.every((entry: any) => entry.labels.length === 2),
    "every pair in set1 has its 2 labels attached",
  );
  assert.equal(
    db.queryLog.length,
    2,
    `agreementData must run 2 batched queries for ${pairCount} pairs, not ${pairCount + 1} (got ${db.queryLog.length})`,
  );
  assert.equal(
    db.queryLog.filter((q) => q.op === "collect").length,
    0,
    "agreementData executes 0 unbounded .collect() queries",
  );
  assertWithinLabelBudget(db, "set1");

  // Interleaved overflow edge case: 2 target pairs separated by 5,005 unrelated labels
  db.insertRaw("evalPairs", {
    pairId: "a-edge-first",
    set: "edge-set",
    category: "editorial",
    prompt: "First",
    aSource: "a",
    bSource: "b",
    createdAt: db.now(),
  });
  db.insertRaw("evalPairs", {
    pairId: "z-edge-last",
    set: "edge-set",
    category: "editorial",
    prompt: "Last",
    aSource: "a",
    bSource: "b",
    createdAt: db.now(),
  });
  db.insertRaw("evalLabels", {
    pairId: "a-edge-first",
    labelerId: alice.userId,
    choice: "a",
    reason: "First reason",
    createdAt: db.now(),
  });
  for (let i = 0; i < 5005; i += 1) {
    db.insertRaw("evalLabels", {
      pairId: `m-noise-${String(i).padStart(5, "0")}`,
      labelerId: alice.userId,
      choice: "b",
      reason: "Noise",
      createdAt: db.now(),
    });
  }
  db.insertRaw("evalLabels", {
    pairId: "z-edge-last",
    labelerId: alice.userId,
    choice: "tie",
    reason: "Last reason",
    createdAt: db.now(),
  });
  db.resetTelemetry();
  const edgeAgreement = await db.run(evals.agreementData, { serviceSecret: SECRET, set: "edge-set" });
  assert.equal(edgeAgreement.length, 2);
  assert.deepEqual(
    edgeAgreement.find((e: any) => e.pairId === "a-edge-first")?.labels,
    [{ choice: "a", reason: "First reason" }],
  );
  assert.deepEqual(
    edgeAgreement.find((e: any) => e.pairId === "z-edge-last")?.labels,
    [{ choice: "tie", reason: "Last reason" }],
    "overflow fallback recovers target pair labels beyond 5,000 interleaved rows",
  );
  assert.ok(db.queryLog.length <= 4, `overflow fallback stays tightly bounded (got ${db.queryLog.length} queries)`);
  assertWithinLabelBudget(db, "edge-set");

  // F1 regression: 1 pair before 5,000 interleaved unrelated labels + 51 labeled pairs after them
  db.insertRaw("evalPairs", {
    pairId: "f1-a-before",
    set: "f1-set",
    category: "editorial",
    prompt: "Before noise",
    aSource: "a",
    bSource: "b",
    createdAt: db.now(),
  });
  db.insertRaw("evalLabels", {
    pairId: "f1-a-before",
    labelerId: alice.userId,
    choice: "a",
    reason: "Before noise reason",
    createdAt: db.now(),
  });
  for (let i = 0; i < 5000; i += 1) {
    db.insertRaw("evalLabels", {
      pairId: `f1-m-noise-${String(i).padStart(5, "0")}`,
      labelerId: alice.userId,
      choice: "b",
      reason: "F1 noise",
      createdAt: db.now(),
    });
  }
  for (let i = 0; i < 51; i += 1) {
    const id = `f1-z-after-${String(i).padStart(3, "0")}`;
    db.insertRaw("evalPairs", {
      pairId: id,
      set: "f1-set",
      category: "saas",
      prompt: `After noise ${i}`,
      aSource: "a",
      bSource: "b",
      createdAt: db.now(),
    });
    db.insertRaw("evalLabels", {
      pairId: id,
      labelerId: alice.userId,
      choice: "b",
      reason: `After reason ${i}`,
      createdAt: db.now(),
    });
  }
  db.resetTelemetry();
  const f1Agreement = await db.run(evals.agreementData, { serviceSecret: SECRET, set: "f1-set" });
  assert.equal(f1Agreement.length, 52, "F1: all 52 selected pairs must be returned");
  assert.deepEqual(
    f1Agreement.find((e: any) => e.pairId === "f1-a-before")?.labels,
    [{ choice: "a", reason: "Before noise reason" }],
    "F1: pair before interleaved noise keeps its label",
  );
  for (let i = 0; i < 51; i += 1) {
    const id = `f1-z-after-${String(i).padStart(3, "0")}`;
    assert.deepEqual(
      f1Agreement.find((e: any) => e.pairId === id)?.labels,
      [{ choice: "b", reason: `After reason ${i}` }],
      `F1: pair ${id} after 5,000 interleaved noise labels must not return empty labels`,
    );
  }
  assert.equal(db.queryLog.length, 3, `F1: range-jumping recovers all 51 pairs in 3 queries (got ${db.queryLog.length})`);
  assertWithinLabelBudget(db, "f1-set");

  // F1b + F2 regression: multiple disjoint 5,000-row noise walls forcing per-pair fallback
  // with >50 remaining pairs AND >50 labels on one recovered pair
  const multiWallDb = new FakeConvex();
  const wallAlice = seedOwner(multiWallDb, "wall-alice");
  for (let wall = 0; wall < 4; wall += 1) {
    const pid = `w${wall}-pair`;
    multiWallDb.insertRaw("evalPairs", {
      pairId: pid,
      set: "multi-wall",
      category: "editorial",
      prompt: `Wall ${wall}`,
      aSource: "a",
      bSource: "b",
      createdAt: multiWallDb.now(),
    });
    multiWallDb.insertRaw("evalLabels", {
      pairId: pid,
      labelerId: wallAlice.userId,
      choice: "a",
      reason: `Wall ${wall} reason`,
      createdAt: multiWallDb.now(),
    });
    for (let j = 0; j < 5000; j += 1) {
      multiWallDb.insertRaw("evalLabels", {
        pairId: `w${wall}-znoise-${String(j).padStart(5, "0")}`,
        labelerId: wallAlice.userId,
        choice: "b",
        reason: "Wall noise",
        createdAt: multiWallDb.now(),
      });
    }
  }
  for (let i = 0; i < 51; i += 1) {
    const pid = `w9-after-${String(i).padStart(3, "0")}`;
    multiWallDb.insertRaw("evalPairs", {
      pairId: pid,
      set: "multi-wall",
      category: "saas",
      prompt: `Tail ${i}`,
      aSource: "a",
      bSource: "b",
      createdAt: multiWallDb.now(),
    });
    const labelCount = i === 0 ? 65 : 1;
    for (let k = 0; k < labelCount; k += 1) {
      multiWallDb.insertRaw("evalLabels", {
        pairId: pid,
        labelerId: `users:labeler-${k}`,
        choice: "tie",
        reason: `Tail ${i} label ${k}`,
        createdAt: multiWallDb.now(),
      });
    }
  }
  multiWallDb.resetTelemetry();
  const multiWallAgreement = await multiWallDb.run(evals.agreementData, { serviceSecret: SECRET, set: "multi-wall" });
  assert.equal(multiWallAgreement.length, 55, "multi-wall: all 55 pairs returned");
  assertWithinLabelBudget(multiWallDb, "multi-wall");
  assert.equal(
    multiWallAgreement.find((e: any) => e.pairId === "w9-after-000")?.labels.length,
    65,
    "multi-wall: per-pair overflow recovery must not truncate a 65-label pair to 50",
  );
  for (let i = 1; i < 51; i += 1) {
    const pid = `w9-after-${String(i).padStart(3, "0")}`;
    assert.equal(
      multiWallAgreement.find((e: any) => e.pairId === pid)?.labels.length,
      1,
      `multi-wall: recovered pair ${pid} must retain its label`,
    );
  }

  // F2 regression: single pair with exactly 5,000 human labels must return all 5,000 (not 50)
  const f2Db = new FakeConvex();
  f2Db.insertRaw("evalPairs", {
    pairId: "f2-exact-5000",
    set: "f2-set",
    category: "editorial",
    prompt: "Exact 5000 labels",
    aSource: "a",
    bSource: "b",
    createdAt: f2Db.now(),
  });
  for (let i = 0; i < 5000; i += 1) {
    f2Db.insertRaw("evalLabels", {
      pairId: "f2-exact-5000",
      labelerId: `users:human-${i}`,
      choice: "a",
      reason: `Human ${i}`,
      createdAt: f2Db.now(),
    });
  }
  f2Db.resetTelemetry();
  const f2Agreement = await f2Db.run(evals.agreementData, { serviceSecret: SECRET, set: "f2-set" });
  assert.equal(f2Agreement.length, 1);
  assert.equal(
    f2Agreement[0].labels.length,
    5000,
    `F2: single pair with exactly 5,000 labels must return all 5,000 (got ${f2Agreement[0].labels.length})`,
  );
  assert.equal(f2Db.queryLog.length, 2, "F2: exact 5,000-label single pair finishes in 2 queries without clobbering");
  assertWithinLabelBudget(f2Db, "f2-exact-5000");

  // F2b regression: single pair with 5,001 labels must fail loudly instead of silently truncating
  f2Db.insertRaw("evalLabels", {
    pairId: "f2-exact-5000",
    labelerId: "users:human-5000",
    choice: "b",
    reason: "Human 5000 overflow",
    createdAt: f2Db.now(),
  });
  f2Db.resetTelemetry();
  let f2OverflowErr: unknown;
  try {
    await f2Db.run(evals.agreementData, { serviceSecret: SECRET, set: "f2-set" });
  } catch (err) {
    f2OverflowErr = err;
  }
  assert.ok(f2OverflowErr, "F2b: >5,000 labels on a single pair must throw instead of silently truncating");
  assert.equal(
    isConvexErrorCode(f2OverflowErr, "EVAL_LABELS_LIMIT_EXCEEDED"),
    true,
    `F2b: expected EVAL_LABELS_LIMIT_EXCEEDED ConvexError, got ${String(f2OverflowErr)}`,
  );
  assertWithinLabelBudget(f2Db, "f2-5001-error");

  // F2c regression: pair straddling the 5,000-row cutoff with 80 labels (>50) must return all 80 with no duplicates
  const straddleDb = new FakeConvex();
  straddleDb.insertRaw("evalPairs", {
    pairId: "s-a-before",
    set: "straddle-set",
    category: "editorial",
    prompt: "Before straddle",
    aSource: "a",
    bSource: "b",
    createdAt: straddleDb.now(),
  });
  straddleDb.insertRaw("evalLabels", {
    pairId: "s-a-before",
    labelerId: "users:before",
    choice: "a",
    reason: "Before straddle",
    createdAt: straddleDb.now(),
  });
  for (let i = 0; i < 4960; i += 1) {
    straddleDb.insertRaw("evalLabels", {
      pairId: `s-m-noise-${String(i).padStart(5, "0")}`,
      labelerId: "users:noise",
      choice: "b",
      reason: "Noise",
      createdAt: straddleDb.now(),
    });
  }
  straddleDb.insertRaw("evalPairs", {
    pairId: "s-z-straddle",
    set: "straddle-set",
    category: "saas",
    prompt: "Straddle pair",
    aSource: "a",
    bSource: "b",
    createdAt: straddleDb.now(),
  });
  for (let i = 0; i < 80; i += 1) {
    straddleDb.insertRaw("evalLabels", {
      pairId: "s-z-straddle",
      labelerId: `users:straddle-${i}`,
      choice: "tie",
      reason: `Straddle ${i}`,
      createdAt: straddleDb.now(),
    });
  }
  straddleDb.resetTelemetry();
  const straddleAgreement = await straddleDb.run(evals.agreementData, { serviceSecret: SECRET, set: "straddle-set" });
  assert.equal(straddleAgreement.length, 2);
  assert.equal(
    straddleAgreement.find((e: any) => e.pairId === "s-z-straddle")?.labels.length,
    80,
    "F2c: pair straddling the 5,000-row cutoff must return all 80 labels without truncation or duplication",
  );
  assert.equal(straddleDb.queryLog.length, 3, "F2c: straddle recovery completes in 3 queries");
  assertWithinLabelBudget(straddleDb, "straddle-set");

  // Phase 2 cumulative budget regression: multi-wall fixture where each tail pair has 1,000 labels.
  // Three range scans read 15,003 rows; recovery must NEVER exceed the 25,000-row cumulative budget
  // (counting every returned row including detection rows and queries completed before throwing).
  const budgetOverflowDb = new FakeConvex();
  const budgetAlice = seedOwner(budgetOverflowDb, "budget-alice");
  for (let wall = 0; wall < 4; wall += 1) {
    const pid = `bw${wall}-pair`;
    budgetOverflowDb.insertRaw("evalPairs", {
      pairId: pid,
      set: "budget-overflow",
      category: "editorial",
      prompt: `Budget Wall ${wall}`,
      aSource: "a",
      bSource: "b",
      createdAt: budgetOverflowDb.now(),
    });
    budgetOverflowDb.insertRaw("evalLabels", {
      pairId: pid,
      labelerId: budgetAlice.userId,
      choice: "a",
      reason: `Budget Wall ${wall}`,
      createdAt: budgetOverflowDb.now(),
    });
    for (let j = 0; j < 5000; j += 1) {
      budgetOverflowDb.insertRaw("evalLabels", {
        pairId: `bw${wall}-znoise-${String(j).padStart(5, "0")}`,
        labelerId: budgetAlice.userId,
        choice: "b",
        reason: "Noise",
        createdAt: budgetOverflowDb.now(),
      });
    }
  }
  for (let i = 0; i < 20; i += 1) {
    const pid = `bw9-tail-${String(i).padStart(3, "0")}`;
    budgetOverflowDb.insertRaw("evalPairs", {
      pairId: pid,
      set: "budget-overflow",
      category: "saas",
      prompt: `Budget Tail ${i}`,
      aSource: "a",
      bSource: "b",
      createdAt: budgetOverflowDb.now(),
    });
    for (let k = 0; k < 1000; k += 1) {
      budgetOverflowDb.insertRaw("evalLabels", {
        pairId: pid,
        labelerId: `users:tail-${k}`,
        choice: "tie",
        reason: `Tail ${i} label ${k}`,
        createdAt: budgetOverflowDb.now(),
      });
    }
  }
  budgetOverflowDb.resetTelemetry();
  let budgetOverflowErr: unknown;
  try {
    await budgetOverflowDb.run(evals.agreementData, { serviceSecret: SECRET, set: "budget-overflow" });
  } catch (err) {
    budgetOverflowErr = err;
  }
  assert.ok(budgetOverflowErr, "budget-overflow: must throw when recovery exceeds 25,000 cumulative label reads");
  assert.equal(
    isConvexErrorCode(budgetOverflowErr, "EVAL_LABELS_LIMIT_EXCEEDED"),
    true,
    `budget-overflow: expected EVAL_LABELS_LIMIT_EXCEEDED, got ${String(budgetOverflowErr)}`,
  );
  assertWithinLabelBudget(budgetOverflowDb, "budget-overflow-error");

  // 3c. inspiration.ts listLikes is bounded (default 200, max 500, zero .collect())
  for (let i = 0; i < 240; i += 1) {
    db.insertRaw("inspirationLikes", {
      userId: alice.userId,
      imageId: `inspirationImages:${i}`,
      feedbackTags: [],
      likedAt: db.now(),
    });
  }
  db.resetTelemetry();
  const defaultLikes = await db.run(inspiration.listLikes, {});
  assert.equal(defaultLikes.length, 200, "listLikes defaults to bounded 200 rows");
  assert.equal(db.queryLog.filter((q) => q.op === "collect").length, 0);
  const customLikes = await db.run(inspiration.listLikes, { limit: 15 });
  assert.equal(customLikes.length, 15, "listLikes respects custom limit");
  const cappedLikes = await db.run(inspiration.listLikes, { limit: 9999 });
  assert.equal(cappedLikes.length, 240, "listLikes caps at 500 and returns all 240 rows when < 500");
  assert.equal(
    db.queryLog.at(-1)?.limit,
    500,
    "listLikes enforces hard max limit of 500 on .take()",
  );

  console.log("[proof:convex-scaling] 3. bounded .take() scans & N+1 elimination verified across designMemory, evals & inspiration");
}

async function main() {
  await proof1CanvasByteSizeGuard();
  await proof2InspirationDescendingIndexBounds();
  await proof3BoundedQueriesAndNoNPlusOne();
  console.log("proof:convex-scaling passed (3/3)");
}

main().catch((err) => {
  console.error("proof:convex-scaling FAILED", err);
  process.exit(1);
});
