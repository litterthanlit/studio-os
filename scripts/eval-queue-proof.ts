/**
 * Proof gate (B-23): evalPairs stores lightweight metadata only while screenshots
 * live in evalPairImages, read only for the active unlabelled pair (with legacy
 * inline-image fallback).
 *
 * Run: npm run proof:eval-queue
 */
import assert from "node:assert/strict";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "eval-proof-secret";

async function main() {
  const evals = await import("../convex/evals");
  const db = new FakeConvex();
  const admin = seedOwner(db, "admin");
  // Grant admin role in the roles table
  db.insertRaw("roles", { userId: admin.userId, role: "admin", createdAt: db.now() });
  db.as(admin.userId);

  // 1. Import two pairs via importPairs: images go to evalPairImages, NOT evalPairs
  const res = await db.run(evals.importPairs, {
    serviceSecret: "eval-proof-secret",
    pairs: [
      {
        pairId: "set1:case-1",
        set: "set1",
        category: "editorial",
        prompt: "Editorial landing page",
        aImage: "data:image/jpeg;base64,AAAA",
        bImage: "data:image/jpeg;base64,BBBB",
        aSource: "harnessed",
        bSource: "raw",
        judge: { winner: "a", confidence: 0.9, model: "openai/gpt-5" },
      },
      {
        pairId: "set1:case-2",
        set: "set1",
        category: "saas",
        prompt: "SaaS dashboard",
        aImage: "data:image/jpeg;base64,CCCC",
        bImage: "data:image/jpeg;base64,DDDD",
        aSource: "harnessed",
        bSource: "raw",
      },
    ],
  });
  assert.equal(res.imported, 2);

  const rawPairs = db.rows("evalPairs");
  assert.equal(rawPairs.length, 2);
  for (const row of rawPairs) {
    assert.equal("aImage" in row, false, "evalPairs row must not store inline aImage blob");
    assert.equal("bImage" in row, false, "evalPairs row must not store inline bImage blob");
  }
  const rawImages = db.rows("evalPairImages");
  assert.equal(rawImages.length, 2, "images are stored in evalPairImages");

  // 2. nextPair returns the first unlabelled pair with its images resolved from evalPairImages
  const q1 = await db.run(evals.nextPair, { set: "set1" });
  assert.equal(q1.total, 2);
  assert.equal(q1.labelled, 0);
  assert.equal(q1.pair?.pairId, "set1:case-1");
  assert.equal(q1.pair?.aImage, "data:image/jpeg;base64,AAAA");
  assert.equal(q1.pair?.bImage, "data:image/jpeg;base64,BBBB");

  // 3. Re-importing updates evalPairImages without duplicating rows
  await db.run(evals.importPairs, {
    serviceSecret: "eval-proof-secret",
    pairs: [
      {
        pairId: "set1:case-1",
        set: "set1",
        category: "editorial",
        prompt: "Editorial landing page updated",
        aImage: "data:image/jpeg;base64,AAAA2",
        bImage: "data:image/jpeg;base64,BBBB2",
        aSource: "harnessed",
        bSource: "raw",
      },
    ],
  });
  assert.equal(db.rows("evalPairImages").length, 2, "re-import updates existing evalPairImages row in place");
  const q1Updated = await db.run(evals.nextPair, { set: "set1" });
  assert.equal(q1Updated.pair?.aImage, "data:image/jpeg;base64,AAAA2");

  // 4. Legacy inline evalPairs row (no evalPairImages row) still loads via fallback
  db.insertRaw("evalPairs", {
    pairId: "legacy:case-1",
    set: "legacy",
    category: "mobile",
    prompt: "Legacy pair",
    aImage: "data:image/jpeg;base64,LEGACY_A",
    bImage: "data:image/jpeg;base64,LEGACY_B",
    aSource: "harnessed",
    bSource: "raw",
    createdAt: db.now(),
  });
  const qLegacy = await db.run(evals.nextPair, { set: "legacy" });
  assert.equal(qLegacy.pair?.aImage, "data:image/jpeg;base64,LEGACY_A");
  assert.equal(qLegacy.pair?.bImage, "data:image/jpeg;base64,LEGACY_B");

  // 5. agreementData works without touching evalPairImages
  const agree = await db.run(evals.agreementData, { serviceSecret: "eval-proof-secret", set: "set1" });
  assert.equal(agree.length, 2);

  console.log("[proof:eval-queue] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
