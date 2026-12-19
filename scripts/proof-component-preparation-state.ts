/** Offline checks against the registered Convex handlers. Run with tsx. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();

const serviceSecret = "offline-component-preparation-proof";
const link = {
  source: "github",
  fullName: "sample/repo",
  rootPath: "app",
  lastSyncedRef: "a".repeat(40),
};
const ready = {
  status: "ready",
  lockSha256: "f".repeat(64),
  payload: new Uint8Array([5, 6]).buffer,
};
const pending = (phase: string) => ({ status: "pending", phase });
const blocked = (code: string, retryable = true) => ({
  status: "blocked",
  code,
  retryable,
});
const claimed = { status: "claimed" };

async function setup() {
  const { claim, update } = await import("../convex/componentPreparations");
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");
  for (const owner of [alice, bob]) {
    await db.ctx().db.patch(owner.projectId, { linkedRepo: link });
  }
  const attempt = (n: number, owner = alice) => ({
    serviceSecret,
    ownerId: owner.userId,
    projectId: owner.projectId,
    repoKey: link.fullName,
    baseSha: link.lastSyncedRef,
    rootPath: link.rootPath,
    key: n.toString(16).padStart(64, "0"),
    lease: randomUUID(),
  });
  type Job = ReturnType<typeof attempt>;
  return {
    db,
    alice,
    bob,
    attempt,
    start: (job: Job, retry = false) => db.run(claim, { ...job, retry }),
    write: (job: Job, result: object) => db.run(update, { ...job, result }),
    rows: () => db.rows("componentPreparations"),
  };
}

async function checkAuthorization() {
  const { db, alice, bob, attempt, start, write, rows } = await setup();
  const ownerJob = attempt(1);
  await assert.rejects(start({ ...ownerJob, serviceSecret: "wrong" }), /FORBIDDEN/);
  db.as(alice.userId);
  await assert.rejects(start(ownerJob), /FORBIDDEN/);
  db.as(null);
  await assert.rejects(start({ ...ownerJob, key: "not-a-digest" }), /INVALID_PREPARATION_ID/);
  for (const scope of [
    { ownerId: bob.userId },
    { projectId: bob.projectId },
    { repoKey: "other/repo" },
    { rootPath: "" },
    { baseSha: "HEAD" },
    { baseSha: "b".repeat(40) },
  ])
    assert.deepEqual(
      await start({ ...ownerJob, ...scope }),
      blocked("PREPARATION_LINK_CHANGED", false),
    );
  assert.equal(rows().length, 0);
  assert.deepEqual(await start(ownerJob), claimed);
  assert.equal("serviceSecret" in rows()[0]!, false);
  await assert.rejects(write({ ...ownerJob, serviceSecret: "wrong" }, ready), /FORBIDDEN/);
  await db.ctx().db.patch(alice.projectId, {
    linkedRepo: { ...link, lastSyncedRef: "b".repeat(40) },
  });
  assert.equal(await write(ownerJob, ready), false);
  assert.deepEqual(await start(ownerJob), blocked("PREPARATION_LINK_CHANGED", false));
  await db.ctx().db.patch(alice.projectId, { linkedRepo: link });
  assert.equal(await write(ownerJob, ready), true);
  assert.deepEqual(await start(attempt(1, bob)), claimed);
  await db.ctx().db.patch(alice.userId, { status: "disabled" });
  assert.deepEqual(await start(attempt(1)), blocked("PREPARATION_LINK_CHANGED", false));
}

async function checkInstallation() {
  const { db, alice, bob, attempt, start, write } = await setup();
  const installationId = 42;
  const job = { ...attempt(1), installationId };
  const unavailable = blocked("PREPARATION_LINK_CHANGED", false);
  await db.ctx().db.patch(alice.projectId, { linkedRepo: { ...link, installationId } });
  db.insertRaw("githubInstallations", { userId: bob.userId, installationId });
  assert.deepEqual(await start(job), unavailable);
  const grant = db.insertRaw("githubInstallations", { userId: alice.userId, installationId });
  assert.deepEqual(await start(attempt(1)), unavailable);
  assert.deepEqual(await start(job), claimed);
  await db.ctx().db.patch(grant, { suspendedAt: Date.now() });
  assert.equal(await write(job, ready), false);
  await db.ctx().db.patch(grant, { suspendedAt: undefined });
  assert.equal(await write(job, ready), true);
  assert.deepEqual(await start(job), ready);
  await db.ctx().db.delete(grant);
  assert.deepEqual(await start(job), unavailable);
  await db.ctx().db.patch(alice.projectId, { linkedRepo: link });
  assert.deepEqual(await start(job), unavailable);
  assert.deepEqual(await start(attempt(1)), claimed);
}

async function checkDecisionRevisions() {
  const { openOrResumeDecision, recentDecisions } = await import("../convex/componentDecisions");
  const { db, alice, bob } = await setup();
  db.as(alice.userId);
  const same = { projectId: alice.projectId, componentId: "button", exampleId: "demo" };
  const request = (baseSha: string) => ({
    ...same,
    repoKey: link.fullName,
    baseSha,
    modulePath: "app/Button.tsx",
    packageRoot: "app",
    exportName: "Button",
    inventoryHash: "inventory-" + baseSha,
    inventory: {
      componentId: same.componentId,
      exampleId: same.exampleId,
      commitSha: baseSha,
      inventoryHash: "inventory-" + baseSha,
      bindings: [],
    },
  });
  const open = (input: Record<string, unknown>) => db.run(openOrResumeDecision, input);
  const old = request(link.lastSyncedRef);
  const current = request("b".repeat(40));
  const first = await open(old);
  const explicit = { projectId: alice.projectId, decisionId: first.decisionId };
  await db
    .ctx()
    .db.patch(first.decisionId, {
      revision: 5,
      workingValues: { size: "large" },
      currentApprovalId: "prior-approval",
    });
  await db
    .ctx()
    .db.patch(alice.projectId, { linkedRepo: { ...link, lastSyncedRef: current.baseSha } });
  const second = await open(current);
  assert.notEqual(first.decisionId, second.decisionId);
  assert.equal(second.baseSha, current.baseSha);
  assert.equal(second.inventory.commitSha, current.baseSha);
  assert.equal(second.revision, 0);
  assert.equal((await open(current)).decisionId, second.decisionId);
  assert.equal((await open(same)).decisionId, second.decisionId);
  for (const conflict of [
    { baseSha: current.baseSha },
    { modulePath: "app/other.tsx" },
    { exportName: "Other" },
    { repoKey: "sample/other" },
    { packageRoot: "other" },
    { componentId: "other" },
    { exampleId: "other" },
    { inventory: current.inventory, inventoryHash: current.inventoryHash },
  ]) {
    await assert.rejects(open({ ...explicit, ...conflict }), /DECISION_IDENTITY_CONFLICT/);
  }
  const restored = await open(explicit);
  assert.equal(restored.baseSha, old.baseSha);
  assert.equal(restored.inventoryHash, old.inventoryHash);
  assert.equal(restored.revision, 5);
  assert.deepEqual(restored.workingValues, { size: "large" });
  assert.equal(restored.currentApprovalId, "prior-approval");
  for (const variant of [
    { repoKey: "sample/other" },
    { modulePath: "app/other.tsx" },
    { exportName: "Other" },
    { packageRoot: "sub" },
  ]) {
    const target = { ...current, ...variant };
    const opened = await open(target);
    assert.notEqual(opened.decisionId, second.decisionId);
    assert.equal((await open(target)).decisionId, opened.decisionId);
  }
  const repoRoot = await open({ ...current, packageRoot: "" });
  assert.equal((await open({ ...current, packageRoot: "." })).decisionId, repoRoot.decisionId);

  for (let i = 0; i < 10; i++) await open({ ...current, modulePath: `app/Button${i}.tsx` });
  // An old, just-edited decision must outrank the newest creation.
  await db.ctx().db.patch(first.decisionId, { updatedAt: Date.now() + 1000 });
  const recent = await db.run(recentDecisions, { projectId: alice.projectId });
  assert.equal(recent.hasMore, true);
  assert.equal(recent.decisions.length, 10);
  assert.equal(recent.decisions[0].decisionId, first.decisionId);
  assert.equal(recent.decisions[0].revision, 5);
  for (const key of ["inventory", "workingValues", "currentApprovalId", "jobs", "annotations"])
    assert.ok(!(key in recent.decisions[0]));
  db.as(bob.userId);
  await assert.rejects(db.run(recentDecisions, { projectId: alice.projectId }), /PROJECT_FORBIDDEN/);
  assert.deepEqual(await db.run(recentDecisions, { projectId: bob.projectId }), { decisions: [], hasMore: false });
}

async function checkProgressAndFencing() {
  const { db, start, attempt, write, rows } = await setup();
  const first = attempt(1);
  const poll = attempt(1);
  assert.deepEqual(await start(first), claimed);
  assert.deepEqual(await start(poll, true), pending("fetching"));
  assert.equal(await write(poll, ready), false);
  assert.equal(await write(first, pending("discovering")), true);
  assert.equal(await write(first, pending("fetching")), false);
  assert.deepEqual(await start(poll), pending("discovering"));
  assert.equal(await write(first, blocked("REGISTRY_BUSY")), true);
  assert.equal(await write(first, ready), false);
  assert.deepEqual(await start(poll), blocked("REGISTRY_BUSY"));
  await assert.rejects(start(first, true), /LEASE_REUSE/);
  assert.deepEqual(await start(poll, true), claimed);
  assert.equal(await write(first, ready), false);
  assert.equal(await write(poll, pending("building")), true);
  await assert.rejects(write(poll, { ...ready, lockSha256: "bad" }), /INVALID_PREPARATION_PAYLOAD/);
  await assert.rejects(
    write(poll, { ...ready, payload: new ArrayBuffer(850001) }),
    /INVALID_PREPARATION_PAYLOAD/,
  );
  await assert.rejects(
    write(poll, blocked("untrusted stack trace")),
    /INVALID_PREPARATION_FAILURE/,
  );
  assert.equal(await write(poll, ready), true);
  assert.deepEqual(await start(attempt(1), true), ready);
  assert.equal(await write(poll, blocked("LATE")), false);
  assert.equal(rows().length, 1);
  assert.equal(db.rows("rateLimitBuckets")[0]!.count, 2);
  const second = attempt(2);
  assert.deepEqual(await start(second), claimed);
  assert.equal(await write(second, blocked("UNSUPPORTED_LOCK", false)), true);
  assert.deepEqual(await start(attempt(2), true), blocked("UNSUPPORTED_LOCK", false));
}

async function checkExpiry(advance: (ms: number) => void) {
  const { db, start, attempt, write, rows } = await setup();
  const abandoned = attempt(1);
  const completed = attempt(2);
  assert.deepEqual(await start(abandoned), claimed);
  assert.deepEqual(await start(completed), claimed);
  assert.equal(await write(completed, ready), true);
  advance(240_000);
  assert.equal(await write(abandoned, ready), false);
  assert.deepEqual(await start(attempt(1)), blocked("PREPARATION_EXPIRED"));
  const replacement = attempt(1);
  assert.deepEqual(await start(replacement, true), claimed);
  assert.equal(await write(abandoned, ready), false);
  assert.equal(await write(replacement, ready), true);
  const orphan = attempt(3);
  assert.deepEqual(await start(orphan), claimed);

  // The original cleanup must leave the new attempt intact.
  advance(3_360_000);
  const { expire } = await import("../convex/componentPreparations");
  const originalJobs = db.scheduled.splice(0, 2);
  assert.equal(originalJobs.length, 2);
  for (const scheduled of originalJobs) await db.run(expire, scheduled.args);
  assert.equal(rows().length, 2);
  assert.deepEqual(await start(attempt(1)), ready);
  advance(240_000);
  await db.flushScheduled(3_600_000);
  assert.equal(rows().length, 0);
  assert.deepEqual(await start(attempt(1)), claimed);
}

async function checkLimitsAndPurge() {
  const { db, alice, bob, start, attempt, write, rows } = await setup();
  const first = attempt(1);
  const second = attempt(2);
  assert.deepEqual(await start(first), claimed);
  assert.deepEqual(await start(second), claimed);
  assert.deepEqual(await start(attempt(1)), pending("fetching"));
  assert.deepEqual(await start(attempt(3)), blocked("PREPARATION_BUSY"));
  assert.deepEqual(await start(attempt(1, bob)), claimed);
  assert.equal(await write(first, ready), true);
  assert.equal(await write(second, ready), true);
  for (let n = 3; n <= 20; n++) {
    const job = attempt(n);
    assert.deepEqual(await start(job), claimed);
    assert.equal(await write(job, ready), true);
  }
  assert.deepEqual(await start(attempt(21)), blocked("PREPARATION_LIMIT"));
  assert.deepEqual(await start(attempt(20)), ready);
  const { deleteProject } = await import("../convex/projects");
  db.as(alice.userId);
  assert.deepEqual(await db.run(deleteProject, { projectId: alice.projectId }), { deleted: true });
  assert.deepEqual(
    rows().map((r) => r.ownerId),
    [bob.userId],
  );
  db.as(null);
  assert.equal(await write(first, ready), false);
  assert.deepEqual(await start(first), blocked("PREPARATION_LINK_CHANGED", false));
}

async function main() {
  const originalClock = Date.now;
  const previous = process.env.CONVEX_INTERNAL_API_SECRET;
  process.env.CONVEX_INTERNAL_API_SECRET = serviceSecret;
  let time = 1_800_000_000_000;
  Date.now = () => time;
  try {
    await checkAuthorization();
    await checkInstallation();
    await checkDecisionRevisions();
    await checkProgressAndFencing();
    await checkExpiry((ms) => {
      time += ms;
    });
    await checkLimitsAndPurge();
    console.log(
      "Component preparation state passed offline. Checked authorization, GitHub disconnect, decision revisions, replay, retries, stale workers, expiry, limits and project purge.",
    );
  } finally {
    Date.now = originalClock;
    if (previous === undefined) delete process.env.CONVEX_INTERNAL_API_SECRET;
    else process.env.CONVEX_INTERNAL_API_SECRET = previous;
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
