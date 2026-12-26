/** Offline regression using the real Convex handlers. Both rendering and
 * publication are local stubs. No GitHub account or network is involved. */
import assert from "node:assert/strict";
import sharp from "sharp";
import { api } from "../../convex/_generated/api";
import { CloudError } from "../../lib/cloud/edits";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudAction, CloudOption, CloudResponse } from "../../lib/cloud/types";
import { testStore } from "./test-store";

async function exercise(scenario: "oversized" | "slow" | "expired" | "retry" | "receipt" | "forgotten" |
  "lostApproval" | "lostReceipt" | "wrongLease" | "stopExpired") {
  const oversized = scenario === "oversized";
  const sha = "a".repeat(40);
  const { projectId, auth, db, store } = await testStore(sha);
  const path = "art.css";
  const files = { [path]: Buffer.from("body{opacity:0.1}") };
  const png = await sharp({
    create: { width: 1280, height: 800, channels: 3, background: "#f7f7f7" },
  }).png().toBuffer();
  const image = "data:image/png;base64," + png.toString("base64");
  let published = 0;
  const seen: { digest: string; approvals: number; source: string }[] = [];
  const clock = Date.now;
  const owner: CloudServices = {
    role: "owner", projectId, origin: "https://studio.invalid", store: store(false),
    source: async () => files, head: async () => sha,
    plan: () => ({ digest: "b".repeat(64), command: "Fixture", install: "" }),
    runner: { render: async () => ({ width: 1280, height: 800, image, targets: [] }) },
    publish: async (link, draft, source) => {
      published++;
      const decisions = await auth.query(api.approvals.list, { projectId });
      seen.push({
        digest: draft.digest, approvals: decisions.filter(d => d.pickedOptionMessageId === draft.digest).length,
        source: Buffer.from(source[path]).toString(),
      });
      if (scenario === "slow") Date.now = () => clock() + 240001;
      if ((scenario === "retry" || scenario === "forgotten") && published === 1) throw new Error("Lost GitHub response");
      return "https://github.com/" + link.repoKey + "/pull/" + Number.MAX_SAFE_INTEGER;
    },
  };
  const agent: CloudServices = { ...owner, role: "agent", store: store(true), publish: undefined };
  let result = await cloudSession(owner, {
    projectId, action: "open", taskId: "size", intent: "Explore a lighter background", explicit: true,
  }) as CloudResponse;
  const { sessionId } = result.session;
  if (scenario === "oversized") {
    let reads = 0;
    const status = await cloudSession({ ...owner, publish: undefined,
      store: { ...owner.store, read: (...args) => { reads++; return owner.store.read(...args); } },
      publisherFor: link => {
        assert.equal(link.baseSha, sha);
        return owner.publish;
      },
    }, { projectId, sessionId, action: "status" }) as CloudResponse;
    assert.equal(status.session.sessionId, sessionId);
    assert.equal(reads, 1, "publishing must use the existing authorized session read");
  }
  async function send(action: CloudAction, actor = owner) {
    result = await cloudSession(actor, { ...action, sessionId, projectId, revision: result.session.revision }) as CloudResponse;
    return result;
  }
  await send({ action: "plan" });
  await send({ action: "consent", digest: result.session.plan!.digest });
  await send({ action: "select", selector: ":screen", scope: "screen", paths: [path] });
  // Every option and three-option request fits its own limit. The final
  // decision also carries the losing summaries in the ledger write.
  const options: CloudOption[] = [{
    id: "pick", title: "Lighter", summary: "More contrast", controls: [],
    edits: [{ path, find: "0.1", replace: "0.9" }],
  }];
  const padding = "x".repeat(oversized ? 11200 : 10400);
  const alternatives = oversized || scenario === "slow" ? 20 : 2;
  for (let i = 0; i < alternatives; i++) {
    options.push({
      id: "alt-" + i, title: "Alternative " + i, summary: "s".repeat(2000), controls: [],
      edits: ["body", "opacity", "0.1"].map(find => ({ path, find, replace: find + "/*" + i + padding + "*/" })),
    });
  }
  for (let i = 0; i < options.length; i += 3) {
    const batch = options.slice(i, i + 3);
    assert(Buffer.byteLength(JSON.stringify(batch)) < 128 * 1024);
    await send({ action: "submit", options: batch }, agent);
  }
  await send({ action: "switch", optionId: "pick" });
  const saved = await send({ action: "capture", name: "Before approval" });
  const kept = await send({ action: "keep" });
  const digest = kept.session.draft!.digest;
  const list = () => auth.query(api.approvals.list, { projectId });
  if (oversized) {
    await assert.rejects(send({ action: "approve", digest }), e => e instanceof CloudError && e.status === 413);
    assert.equal(published, 0, "An unsavable approval must never create a branch or pull request");
    const latest = await send({ action: "resume" });
    assert.equal(latest.session.status, "kept");
    assert.equal(latest.session.approval, undefined);
    assert.deepEqual(latest.session.draft, kept.session.draft);
    assert.deepEqual(latest.captures, saved.captures);
    assert.equal((await list()).length, 0);
    assert.equal(await db.run(async ctx => (await ctx.db.query("captures").collect()).length), 0);
    return;
  }
  const reason = "青".repeat(2000);
  const approve = { action: "approve", digest, reason } as const;
  const write = owner.store.write;
  if (scenario === "stopExpired") {
    const record = (await owner.store.read(sessionId)).record!;
    const expected = record.session.revision++;
    record.session.status = "rendering";
    record.job = { kind: "approve", id: "interrupted", expiresAt: clock() + 240000 };
    await write({ expected, record });
    await send({ action: "resume" });
    await assert.rejects(send({ action: "cancel" }), /Verification is in progress/);
    try {
      Date.now = () => clock() + 240001;
      await assert.rejects(send({ action: "cancel" }, agent), /Only the owner/);
      assert.equal((await send({ action: "cancel" })).session.status, "cancelled");
      assert.equal((await owner.store.read(sessionId)).record?.job, undefined);
      assert.equal((await list()).length, 0);
    } finally { Date.now = clock; }
    return;
  }
  let dropped = false;
  owner.store.write = async args => {
    if (scenario === "expired" && args.record.memory) Date.now = () => clock() + 240001;
    if (scenario === "receipt" && args.record.session.approval?.prUrl && published === 1)
      throw new Error("Connection lost before saving the PR URL");
    if (scenario === "wrongLease" && args.record.job?.kind === "publish") {
      const other = structuredClone(args);
      other.record.job!.id = "another-tab";
      await write(other);
      throw new Error("Another owner tab committed first");
    }
    await write(args);
    if ((scenario === "lostApproval" && args.record.job?.kind === "publish") ||
        (scenario === "lostReceipt" && args.record.session.approval?.prUrl)) {
      dropped = true;
      throw new Error("Reply lost after commit");
    }
  };
  try {
    if (scenario === "wrongLease") {
      await assert.rejects(send(approve), /Refresh to check/);
      assert.equal(published, 0, "Never publish under another request's reservation");
      assert.equal((await owner.store.read(sessionId)).record?.job?.id, "another-tab");
      return;
    }
    if (scenario === "expired") {
      await assert.rejects(send(approve), /approval/i);
      assert.equal(published, 0);
      assert.equal((await list()).length, 0);
      assert.equal((await send({action: "resume"})).session.status, "kept");
      return;
    }
    if (scenario === "receipt") {
      await assert.rejects(send(approve), /approval.*saved/i);
      Date.now = () => clock() + 240001;
    } else {
      await send(approve);
      if (scenario === "lostApproval" || scenario === "lostReceipt") assert(dropped);
    }
    assert.deepEqual(seen, [{ digest, approvals: 1, source: "body{opacity:0.9}" }]);
    if (scenario === "forgotten") {
      const [decision] = await list();
      await auth.mutation(api.approvals.remove, { projectId, approvalId: decision.approvalId });
      await assert.rejects(send(approve), /APPROVAL_UNAVAILABLE/);
      assert.equal(published, 1, "A removed decision can no longer publish");
      assert.equal((await list()).length, 0);
      return;
    }
    if (scenario === "retry" || scenario === "receipt") {
      const pending = await send({ action: "resume" });
      assert.equal(pending.session.status, "verified");
      assert.equal(pending.session.approval?.reason, reason);
      assert.equal(pending.session.approval?.prUrl, undefined);
      assert.deepEqual(pending.session.draft, kept.session.draft);
      await assert.rejects(send(approve, agent), /Owner access/);
      await assert.rejects(send(approve, { ...owner, publish: undefined }), /publishing mode/);
      await assert.rejects(send(approve, { ...owner, source: async () => ({ [path]: Buffer.from("p{opacity:0.1}") }) }), /code changed/);
      const pendingRecord = (await owner.store.read(sessionId)).record!;
      const expected = pendingRecord.session.revision++;
      pendingRecord.session.approval!.prUrl = "https://github.com/test/other/pull/42";
      pendingRecord.session.status = "published";
      delete pendingRecord.job;
      await assert.rejects(write({ expected, record: pendingRecord }), /FORBIDDEN/);
      await assert.rejects(agent.store.write({ expected, record: pendingRecord }), /FORBIDDEN/);
      const retries = await Promise.allSettled([send(approve), send({ ...approve, reason: "Changed" })]);
      assert.equal(retries.filter(r => r.status === "fulfilled").length, 1);
      assert.equal(published, 2, "Only one tab can retry the same draft");
      assert.deepEqual(seen[1], seen[0]);
    } else {
      assert.equal(result.session.revision, kept.session.revision + 3);
    }
  } finally { Date.now = clock; }
  assert.equal(result.session.status, "published");
  assert.equal(result.session.approval?.prUrl, "https://github.com/test/flora/pull/" + Number.MAX_SAFE_INTEGER);
  assert.deepEqual(result.captures, saved.captures);
  const count = published;
  await send({ action: "approve", digest });
  assert.equal(published, count, "A retry must reuse the approved draft");
  const decisions = await list();
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].reason, reason);
  assert.equal(decisions[0].choice?.over.length, alternatives);
  assert.equal((await owner.store.read(sessionId)).record?.memory, undefined);
  assert.equal(await db.run(async ctx => (await ctx.db.query("captures").collect()).length), 1);
}

async function proof() {
  for (const scenario of ["oversized", "slow", "expired", "retry", "receipt", "forgotten",
    "lostApproval", "lostReceipt", "wrongLease", "stopExpired"] as const) await exercise(scenario);
  console.log("PASS canonical approval before publication, size, expiry, lost responses and concurrent retries.");
}
void proof().catch(error => { console.error(error); process.exitCode = 1; });
