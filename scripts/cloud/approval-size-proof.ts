/** Offline regression using the real Convex handlers. Both rendering and
 * publication are local stubs. No GitHub account or network is involved. */
import assert from "node:assert/strict";
import sharp from "sharp";
import { api } from "../../convex/_generated/api";
import { CloudError } from "../../lib/cloud/edits";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudAction, CloudOption, CloudResponse } from "../../lib/cloud/types";
import { testStore } from "./test-store";

async function exercise(oversized: boolean) {
  const sha = "a".repeat(40);
  const { projectId, auth, db, store } = await testStore(sha);
  const path = "art.css";
  const files = { [path]: Buffer.from("body{opacity:0.1}") };
  const png = await sharp({
    create: { width: 1280, height: 800, channels: 3, background: "#f7f7f7" },
  }).png().toBuffer();
  const image = "data:image/png;base64," + png.toString("base64");
  let published = 0;
  const owner: CloudServices = {
    role: "owner", projectId, origin: "https://studio.invalid", store: store(false),
    source: async () => files, head: async () => sha,
    plan: () => ({ digest: "b".repeat(64), command: "Fixture", install: "" }),
    runner: { render: async () => ({ width: 1280, height: 800, image, targets: [] }) },
    publish: async link => {
      published++;
      return "https://github.com/" + link.repoKey + "/pull/" + Number.MAX_SAFE_INTEGER;
    },
  };
  const agent: CloudServices = { ...owner, role: "agent", store: store(true), publish: undefined };
  let result = await cloudSession(owner, {
    projectId, action: "open", taskId: "size", intent: "Explore a lighter background", explicit: true,
  }) as CloudResponse;
  const { sessionId } = result.session;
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
  for (let i = 0; i < 20; i++) {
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
  } else {
    const reason = "青".repeat(2000);
    const approved = await send({ action: "approve", digest, reason });
    assert.equal(approved.session.status, "published");
    assert.equal(approved.session.revision, kept.session.revision + 2);
    assert.equal(approved.session.approval?.prUrl, "https://github.com/test/flora/pull/" + Number.MAX_SAFE_INTEGER);
    assert.deepEqual(approved.captures, saved.captures);
    await send({ action: "approve", digest });
    assert.equal(published, 1, "A retry must reuse the approved draft");
    const decisions = await list();
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].reason, reason);
    assert.equal(decisions[0].choice?.over.length, 20);
    assert.equal((await owner.store.read(sessionId)).record?.memory, undefined);
  }
}

async function proof() {
  await exercise(true);
  await exercise(false);
  console.log("PASS approval size before simulated publication, saved moments, retry and canonical choice.");
}
void proof().catch(error => { console.error(error); process.exitCode = 1; });
