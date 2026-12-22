/** Offline approval lifecycle against the real Convex handlers. Run npm run proof:approval. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { getFunctionName, type FunctionReference } from "convex/server";
import sharp from "sharp";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import { prepareCanvasDocumentSave } from "../lib/canvas/canvas-document";
import { encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { createCodeItem, createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import type { CaptureMetadata } from "../lib/verify/approval";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
const serviceSecret = "offline-approval-proof";
process.env.CONVEX_INTERNAL_API_SECRET = serviceSecret;

// Add action calls and private file bytes to the existing query/mutation fixture.
class ApprovalFixture extends FakeConvex {
  private files = new Map<string, Blob>();
  constructor(
    private captures: typeof import("../convex/captures"),
    private approvals: typeof import("../convex/approvals"),
  ) { super(); }

  override ctx() {
    const ctx = super.ctx();
    const run = (ref: FunctionReference<"query" | "mutation", "internal">, args: Record<string, unknown>) => {
      const [module, name] = getFunctionName(ref).split(":");
      if (module === "approvals") {
        if (name === "lookupTarget") return this.run(this.approvals.lookupTarget, args);
        assert.equal(name, "lookupReviewEvidence");
        return this.run(this.approvals.lookupReviewEvidence, args);
      }
      assert.equal(module, "captures");
      return this.run(this.captures[name as keyof typeof this.captures], args);
    };
    return {
      ...ctx,
      runQuery: run,
      runMutation: run,
      storage: {
        store: async (blob: Blob) => {
          const id = randomUUID();
          this.files.set(id, blob);
          this.storage.set(id, { contentType: blob.type, size: blob.size, url: "" });
          return id;
        },
        get: async (id: string) => this.files.get(id) ?? null,
        delete: async (id: string) => {
          assert.ok(this.files.delete(id), "must delete an existing private blob exactly once");
          this.storage.delete(id);
        },
        getUrl: () => assert.fail("private captures must never get public URLs"),
      },
    };
  }
}

const selection = { directionId: "billing", pickedOptionMessageId: "first", optionId: "B", itemId: "original" };

function canvas(edited = false) {
  const state = createEmptyCanvas();
  const createdAt = new Date().toISOString();
  const html = edited ? "<p>Edited after approval</p>" : "<p>Original billing</p>";
  state.items = [
    createCodeItem({ id: "original", language: "html", content: html }),
    createCodeItem({ id: "new", language: "html", content: "<p>Another B</p>" }),
  ];
  state.agentDirections = [{
    id: "billing", prompt: "Improve billing", kind: "brainstorm", createdAt, updatedAt: createdAt,
    status: "picked", pickedOptionId: "B", pickedOptionMessageId: edited ? "second" : "first",
    messages: (edited ? ["second"] : ["first", "second"]).map((id) => ({
      id, role: "agent", text: "Choose an option", createdAt,
      options: [{ id: "B", label: "B", title: id, summary: "Billing", artifactItemId: id === "first" ? "original" : "new" }],
    })),
  }];
  const doc = prepareCanvasDocumentSave(state);
  return { state: encodeStoredCanvasState(doc.state), schemaVersion: doc.schemaVersion };
}

async function main() {
  const captures = await import("../convex/captures");
  const approvals = await import("../convex/approvals");
  const assets = await import("../convex/assets");
  const projects = await import("../convex/projects");
  const db = new ApprovalFixture(captures, approvals);
  const { projectId, userId } = seedOwner(db, "builder");
  const other = seedOwner(db, "other");
  const agent = { projectId, actingUserId: userId, serviceSecret };
  const bytes = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#ddeeff" } }).png().toBuffer();
  const png = Uint8Array.from(bytes).buffer;
  const metadata: CaptureMetadata = {
    version: 1, sha256: createHash("sha256").update(bytes).digest("hex"), stateKey: randomUUID(),
    width: 640, height: 480, dpr: 1, scrollX: 0, scrollY: 0, scope: "viewport", pixelWidth: 640, pixelHeight: 480,
  };
  const target = { projectId, role: "target", metadata, png };
  db.as(userId);
  const { revision } = await db.run(projects.saveCanvas, { projectId, ...canvas(), expectedRevision: 0 });
  assert.equal(revision, 1);
  for (const tampered of [
    { ...metadata, sha256: "0".repeat(64) },
    { ...metadata, pixelWidth: 700, width: 700 },
    { ...metadata, dpr: 2 },
    { ...metadata, stateKey: "not-a-state-key" },
    { ...metadata, url: "private" },
  ]) assert.match(await db.fails(captures.save, { ...target, metadata: tampered }), /PNG|metadata/);
  assert.equal(db.storage.size, 0);
  const beforeCaptureId = await db.run(captures.save, { ...target, role: "current-screen" });
  const targetCaptureId = await db.run(captures.save, target);
  const readTarget = { projectId, captureId: targetCaptureId };
  const draft = {
    projectId, expectedRevision: revision, ...selection, targetCaptureId, beforeCaptureId,
    annotations: "Keep A's filters", reason: "Collections needs the dense table",
  };
  assert.deepEqual(await db.run(captures.read, readTarget), png);
  const { storageId } = db.table("captures").get(targetCaptureId)!;
  assert.match(await db.fails(assets.register, { projectId, storageId, contentHash: metadata.sha256 }), /FORBIDDEN/);
  assert.equal(db.rows("assets").length, 0);
  assert.match(await db.fails(captures.save, { ...target, role: "implementation" }), /Approval unavailable/);
  assert.equal(db.storage.size, 2, "commit failure must remove the uploaded blob");
  assert.match(await db.fails(approvals.approve, { ...draft, expectedRevision: 0 }), /CANVAS_REVISION_CONFLICT/);
  assert.match(await db.fails(approvals.approve, { ...draft, pickedOptionMessageId: "second" }), /INVALID_SELECTION/);
  assert.match(await db.fails(approvals.approve, { ...draft, itemId: "new" }), /INVALID_SELECTION/);
  assert.match(await db.fails(approvals.approve, { ...draft, targetCaptureId: beforeCaptureId }), /INVALID_CAPTURE/);
  db.as(other.userId);
  assert.match(await db.fails(approvals.approve, draft), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(captures.save, target), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(captures.read, readTarget), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(captures.read, { ...readTarget, projectId: other.projectId }), /Capture unavailable/);
  db.insertRaw("embedSessionScopes", { userId, projectId, sessionId: "embedded", expiresAt: Date.now() + 60_000 });
  db.as(userId, "embedded");
  assert.match(await db.fails(captures.read, readTarget), /Open Studio directly/);
  assert.match(await db.fails(approvals.approve, draft), /FORBIDDEN/);
  db.as(null);
  assert.match(await db.fails(approvals.approve, { ...draft, ...agent }), /UNAUTHENTICATED/);
  assert.equal(db.rows("approvals").length, 0);
  assert.equal(db.storage.size, 2);
  console.log("  ✓ Builder identity, project isolation, saved revision, exact selection and capture roles");

  db.as(userId);
  const approvalId = await db.run(approvals.approve, draft);
  const [approved] = await db.run(approvals.list, { projectId });
  assert.equal(approved.approvalId, approvalId);
  const choice = {
    asked: "Improve billing", picked: { label: "B", title: "first", summary: "Billing" }, over: [{ title: "second", summary: "Billing" }],
  };
  assert.deepEqual(approved.choice, choice, "the server reads the choice from the saved thread");
  const manifest = {
    version: 1, ...draft, choice, approvalId, approvedBy: userId, approvedAt: approved.approvedAt,
    metadata, beforeMetadata: metadata,
  };
  assert.equal(approved.approvalHash, createHash("sha256").update(stableSerialize(manifest)).digest("hex"));
  assert.equal(approved.targetCaptureId, targetCaptureId);
  assert.deepEqual(approved.metadata, metadata);
  assert.equal(approved.annotations, draft.annotations);
  assert.equal(approved.reason, draft.reason);
  assert.equal(approved.pickedOptionMessageId, selection.pickedOptionMessageId);
  assert.equal(approved.itemId, selection.itemId);
  assert.ok(!approved.verifiedAt && !approved.acknowledgedAt);
  assert.match(await db.fails(approvals.approve, draft), /STALE_APPROVAL/);
  const edited = await db.run(projects.saveCanvas, { projectId, ...canvas(true), expectedRevision: revision });
  assert.equal(edited.revision, 2);
  db.as(null);
  assert.match(await db.fails(approvals.list, { ...agent, actingUserId: other.userId }), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(approvals.list, { ...agent, serviceSecret: "wrong" }), /FORBIDDEN/);
  const [recovered] = await db.run(approvals.list, agent);
  assert.equal(recovered.approvalHash, approved.approvalHash);
  assert.equal(recovered.targetCaptureId, targetCaptureId);
  assert.deepEqual(recovered.metadata, metadata);
  assert.equal(recovered.annotations, draft.annotations);
  assert.equal(recovered.pickedOptionMessageId, "first");
  assert.deepEqual(recovered.choice, choice, "what was chosen outlives the round it came from");
  assert.doesNotMatch(JSON.stringify(recovered), /storageId|data:image|https?:\/\//);
  assert.match(await db.fails(captures.read, readTarget), /UNAUTHENTICATED/);
  db.as(userId);
  assert.deepEqual(await db.run(captures.read, readTarget), png);
  console.log("  ✓ A fresh agent recovers the frozen version after source edits and thread trimming");

  const version = { projectId, approvalId, approvalHash: approved.approvalHash };
  // Only the chosen connection can retrieve this version's reviewed target.
  const agentTokens = await import("../convex/agentTokens");
  const pat = await db.run(agentTokens.create, { name: "Claude", projectId });
  const secondPat = await db.run(agentTokens.create, { name: "Codex" });
  const hash = (token: string) => createHash("sha256").update(token).digest("hex");
  const oauthToken = hash("offline-oauth");
  const liveGrant = {
    userId, clientId: "client", clientName: "Cursor", accessTokenHash: oauthToken,
    accessExpiresAt: Date.now() + 60_000, refreshExpiresAt: Date.now() + 120_000,
    refreshTokenHash: hash("refresh"), createdAt: Date.now(),
  };
  const grantId = db.insertRaw("oauthGrants", liveGrant);
  const wrongProject = db.insertRaw("oauthGrants", { ...liveGrant, projectId: other.projectId });
  const foreign = db.insertRaw("oauthGrants", { ...liveGrant, userId: other.userId });
  const scope = { projectId, approvalId };
  const choices = await db.run(approvals.targetConnections, scope);
  assert.equal(choices.sharedWith, undefined);
  assert.deepEqual(choices.connections.map((c: { id: string }) => c.id).sort(), [pat.id, secondPat.id, grantId].sort());
  assert.doesNotMatch(JSON.stringify(choices), /tokenHash|refreshToken|[a-f0-9]{64}/);
  for (const token of [pat, secondPat]) {
    const label = choices.connections.find((c: { id: string }) => c.id === token.id)?.label;
    assert.ok(label.includes(token.prefix), "the builder can identify each PAT by its display prefix");
    assert.ok(!JSON.stringify(choices).includes(token.token));
  }
  const share = (connectionId?: string, expectedConnectionId?: string) =>
    db.as(userId).run(approvals.shareTarget, { ...version, connectionId, expectedConnectionId });
  const readArgs = { ...version, ...agent, tokenHash: hash(pat.token) };
  const denied = async (overrides: Record<string, unknown> = {}) => {
    assert.match(await db.as(null).fails(approvals.readTarget, { ...readArgs, ...overrides }), /FORBIDDEN/);
  };
  await denied();
  for (const connectionId of [foreign, wrongProject, "missing"]) {
    assert.match(await db.as(userId).fails(approvals.shareTarget, { ...version, connectionId }), /FORBIDDEN/);
  }
  assert.match(await db.as(other.userId).fails(approvals.targetConnections, scope), /PROJECT_FORBIDDEN/);
  assert.match(await db.as(userId, "embedded").fails(approvals.shareTarget, { ...version, connectionId: pat.id }), /FORBIDDEN/);
  assert.match(await db.as(null).fails(approvals.shareTarget, { ...version, ...agent }), /UNAUTHENTICATED/);
  await share(pat.id);
  assert.equal((await db.run(approvals.targetConnections, scope)).sharedWith, pat.id);
  assert.deepEqual(await db.as(null).run(approvals.readTarget, readArgs), { png, metadata });
  await denied({ serviceSecret: "wrong" });
  await denied({ actingUserId: other.userId });
  await denied({ tokenHash: hash(secondPat.token) });
  await denied({ tokenHash: oauthToken });
  assert.match(await db.fails(approvals.readTarget, { ...readArgs, approvalHash: "stale" }), /STALE_APPROVAL/);
  assert.match(await db.as(userId).fails(approvals.shareTarget, {
    ...version, connectionId: secondPat.id,
  }), /STALE_CONNECTION/, "a stale grant cannot replace another grant");
  assert.match(await db.fails(approvals.shareTarget, {
    ...version, expectedConnectionId: secondPat.id,
  }), /STALE_CONNECTION/, "a stale revoke cannot clear another grant");
  assert.equal((await db.run(approvals.targetConnections, scope)).sharedWith, pat.id);
  await share(undefined, pat.id);
  await denied();
  await share(pat.id);
  await db.run(agentTokens.revoke, { tokenId: pat.id });
  await denied();
  const unavailable = await db.as(userId).run(approvals.targetConnections, scope);
  assert.equal(unavailable.sharedWith, pat.id, "a revoked credential can still be unshared");
  assert.ok(!unavailable.connections.some((c: { id: string }) => c.id === pat.id));
  await share(undefined, unavailable.sharedWith);
  await share(grantId);
  await denied();
  assert.deepEqual(await db.run(approvals.readTarget, { ...readArgs, tokenHash: oauthToken }), { png, metadata });
  await db.ctx().db.patch(grantId, { accessExpiresAt: Date.now() - 1 });
  await denied({ tokenHash: oauthToken });
  const rotated = hash("rotated");
  await db.ctx().db.patch(grantId, { accessExpiresAt: Date.now() + 60_000, accessTokenHash: rotated });
  await denied({ tokenHash: oauthToken });
  assert.deepEqual(await db.run(approvals.readTarget, { ...readArgs, tokenHash: rotated }), { png, metadata });
  await db.ctx().db.patch(grantId, { revokedAt: Date.now() });
  await denied({ tokenHash: rotated });
  await share(secondPat.id, grantId);
  const shared = (await db.run(approvals.list, { projectId }))[0];
  assert.equal(shared.approvalHash, approved.approvalHash);
  assert.ok(!("targetConnectionId" in shared));
  console.log("  ✓ Private target access is opt-in, single-connection, rotation-aware and revocable");

  const upload = { ...target, role: "implementation", approvalId };
  const delayedId = await db.run(captures.save, upload);
  const implementationCaptureId = await db.run(captures.save, upload);
  const wrongState = await db.run(captures.save, { ...upload, metadata: { ...metadata, scrollY: 100 } });
  assert.notEqual(implementationCaptureId, targetCaptureId, "identical pixels still require separate evidence");
  const ack = { ...agent, ...version, directionId: selection.directionId, event: "acknowledged" };
  const implementation = { ...ack, event: "implemented", implementationCaptureId, codeRevision: "abc1234" };
  db.as(userId, "embedded");
  assert.match(await db.fails(approvals.list, { projectId }), /FORBIDDEN/);
  assert.match(await db.fails(approvals.progress, {
    ...version, directionId: selection.directionId, event: "acknowledged",
  }), /FORBIDDEN/);
  db.as(null);
  assert.match(await db.fails(approvals.progress, implementation), /ACKNOWLEDGMENT_REQUIRED/);
  assert.match(await db.fails(approvals.progress, { ...ack, approvalHash: "0".repeat(64) }), /STALE_APPROVAL/);
  await db.run(approvals.progress, ack);
  assert.match(await db.fails(approvals.progress, ack), /ALREADY_ACKNOWLEDGED/);
  assert.match(await db.fails(approvals.progress, { ...implementation, implementationCaptureId: targetCaptureId }), /INVALID_CAPTURE/);
  assert.match(await db.fails(approvals.progress, { ...implementation, implementationCaptureId: wrongState }), /CAPTURE_STATE_MISMATCH/);
  await db.run(approvals.progress, implementation);
  assert.match(await db.fails(approvals.progress, implementation), /CAPTURE_ALREADY_USED/);
  const [implemented] = await db.run(approvals.list, agent);
  assert.ok(implemented.acknowledgedAt && !implemented.verifiedAt);
  assert.equal(implemented.implementationCaptureId, implementationCaptureId);
  assert.equal(implemented.codeRevision, implementation.codeRevision);
  console.log("  ✓ Versioned acknowledgment and independent capture required for implementation");

  const review = {
    ...version, implementationCaptureId, codeRevision: implementation.codeRevision,
    verdict: "pass", reason: "Exact match",
  };
  assert.match(await db.fails(approvals.recordReview, { ...review, codeRevision: "changed" }), /STALE_IMPLEMENTATION/);
  assert.equal(db.rows("approvalReviews").length, 0);
  const accept = { ...version, implementationCaptureId, reason: "  The new shadow is fine  " };
  const evidence = { ...agent, ...version, implementationCaptureId, side: "target" };
  const commit = { ...agent, ...review };
  db.as(userId);
  for (const invalid of [undefined, "wrong"]) {
    assert.match(await db.fails(approvals.reviewEvidence, { ...evidence, serviceSecret: invalid }), /FORBIDDEN/);
    assert.match(await db.fails(approvals.commitReview, { ...commit, serviceSecret: invalid }), /FORBIDDEN/);
  }
  db.as(userId, "embedded");
  assert.match(await db.fails(approvals.reviewEvidence, evidence), /FORBIDDEN/);
  assert.match(await db.fails(approvals.commitReview, commit), /FORBIDDEN/);
  db.as(null);
  assert.match(await db.fails(approvals.reviewEvidence, { ...evidence, actingUserId: other.userId }), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(approvals.commitReview, { ...commit, actingUserId: other.userId }), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(approvals.reviewEvidence, {
    ...evidence, projectId: other.projectId, actingUserId: other.userId,
  }), /PROJECT_FORBIDDEN/);
  assert.equal(await db.run(approvals.reviewEvidence, { ...evidence, approvalHash: "stale" }), null);
  assert.equal(await db.run(approvals.reviewEvidence, { ...evidence, implementationCaptureId: delayedId }), null);
  assert.deepEqual(await db.run(approvals.reviewEvidence, evidence), {
    png, metadata, codeRevision: implementation.codeRevision,
  });
  assert.match(await db.fails(approvals.commitReview, { ...commit, codeRevision: "wrong" }), /STALE_IMPLEMENTATION/);
  assert.equal(db.rows("approvalReviews").length, 0);
  const handoff = {
    ...upload, expectedImplementationId: implementationCaptureId, handoffHash: approved.approvalHash,
  };
  const pending = await db.as(userId).run(captures.save, handoff);
  db.as(null);
  for (const side of ["target", "implementation"]) {
    assert.equal(await db.run(approvals.reviewEvidence, { ...evidence, side }), null);
  }
  assert.match(await db.fails(approvals.commitReview, commit), /STALE_IMPLEMENTATION/);
  assert.match(await db.fails(approvals.recordReview, review), /STALE_IMPLEMENTATION/);
  assert.equal(db.rows("approvalReviews").length, 0, "a late review cannot certify a pending replacement");
  await db.as(userId).run(captures.remove, { projectId, captureId: pending });
  assert.deepEqual(await db.as(null).run(approvals.reviewEvidence, evidence), {
    png, metadata, codeRevision: implementation.codeRevision,
  });
  await db.run(approvals.commitReview, commit);
  assert.doesNotMatch(JSON.stringify(db.rows("approvalReviews")), /serviceSecret|actingUserId|offline-approval-proof/);
  assert.match(await db.fails(approvals.commitReview, commit), /ALREADY_REVIEWED/);
  assert.ok((await db.run(approvals.list, agent))[0].verifiedAt);
  assert.match(await db.fails(approvals.recordReview, review), /ALREADY_REVIEWED/);
  assert.equal(db.rows("approvalReviews").length, 1);
  assert.match(await db.fails(approvals.progress, {
    ...implementation, implementationCaptureId: delayedId, codeRevision: "older",
  }), /STALE_IMPLEMENTATION/);
  const [preserved] = await db.run(approvals.list, agent);
  assert.equal(preserved.implementationCaptureId, implementationCaptureId);
  assert.equal(preserved.codeRevision, implementation.codeRevision);
  assert.ok(preserved.verifiedAt && preserved.latestReview.verdict === "pass");
  assert.match(await db.as(userId).fails(approvals.acceptDifferences, accept), /NOTHING_TO_ACCEPT/, "an exact match needs no acceptance");
  const staged = await db.as(userId).run(captures.save, handoff);
  const [builderView] = await db.run(approvals.history, { projectId });
  const [agentView] = await db.as(null).run(approvals.list, agent);
  for (const view of [builderView, agentView]) {
    assert.equal(view.pendingImplementationCaptureId, staged);
    assert.equal(view.verifiedAt, undefined);
    assert.equal(view.latestReview, undefined);
  }
  assert.equal((await db.as(userId).run(approvals.reviewHistory, scope))[0].verdict, "pass");
  await db.run(captures.remove, { projectId, captureId: staged });
  assert.deepEqual((await db.as(null).run(approvals.list, agent))[0], preserved);
  console.log("  ✓ Pending handoffs suspend prior verification and discard restores it");
  assert.match(await db.as(userId).fails(captures.save, upload), /STALE_IMPLEMENTATION/);
  let previous = implementationCaptureId;
  for (const verdict of ["fail", "inconclusive"]) {
    const capture = await db.as(userId).run(captures.save, { ...upload, expectedImplementationId: previous });
    previous = capture;
    db.as(null);
    await db.run(approvals.progress, { ...implementation, implementationCaptureId: capture });
    assert.ok(!(await db.run(approvals.list, agent))[0].verifiedAt, "a new implementation needs its own review");
    // Same code revision, different capture. An old review must not verify it.
    assert.match(await db.fails(approvals.recordReview, review), /STALE_IMPLEMENTATION/);
    await db.run(approvals.recordReview, { ...review, implementationCaptureId: capture, verdict, reason: "Needs review" });
    const [result] = await db.run(approvals.list, agent);
    assert.equal(result.latestReview.verdict, verdict);
    assert.ok(!result.verifiedAt);
    assert.equal(result.approvalHash, approved.approvalHash);
    assert.equal(result.latestReview.acceptance, undefined, "a new implementation needs its own acceptance");

    const answer = { ...accept, implementationCaptureId: capture };
    // The agent credentials that may write a verdict cannot answer it, with or without the service secret.
    assert.match(await db.fails(approvals.acceptDifferences, { ...agent, ...answer }), /UNAUTHENTICATED/);
    assert.match(await db.as(userId, "embedded").fails(approvals.acceptDifferences, answer), /FORBIDDEN/);
    assert.match(await db.as(other.userId).fails(approvals.acceptDifferences, answer), /PROJECT_FORBIDDEN/);
    db.as(userId);
    assert.match(await db.fails(approvals.acceptDifferences, { ...answer, approvalHash: "stale" }), /STALE_APPROVAL/);
    assert.match(await db.fails(approvals.acceptDifferences, accept), /STALE_IMPLEMENTATION/, "the owner looked at an older result");
    assert.match(await db.fails(approvals.acceptDifferences, { ...answer, reason: "x".repeat(2001) }), /REVIEW_TOO_LARGE/);
    const replacementUpload = await db.run(captures.save, { ...handoff, expectedImplementationId: capture });
    assert.match(await db.fails(approvals.acceptDifferences, answer), /STALE_IMPLEMENTATION/, "a newer result is waiting");
    await db.run(captures.remove, { projectId, captureId: replacementUpload });
    assert.equal(db.rows("approvalReviews").at(-1)!.acceptance, undefined, "a refused acceptance leaves no trace");

    await db.run(approvals.acceptDifferences, answer);
    const [accepted] = await db.as(null).run(approvals.list, agent);
    assert.equal(accepted.latestReview.verdict, verdict, "acceptance never rewrites the check");
    assert.equal(accepted.verifiedAt, undefined, "acceptance is not an exact match");
    const { acceptance } = accepted.latestReview;
    assert.deepEqual(acceptance, { acceptedBy: userId, acceptedAt: acceptance.acceptedAt, reason: "The new shadow is fine" });
    assert.equal(typeof acceptance.acceptedAt, "number");
    assert.match(await db.fails(approvals.commitReview, {
      ...commit, implementationCaptureId: capture,
    }), /ALREADY_REVIEWED/, "an agent cannot replace an accepted result");
    assert.match(await db.as(userId).fails(approvals.acceptDifferences, answer), /ALREADY_ACCEPTED/);
    const later = await db.run(captures.save, { ...handoff, expectedImplementationId: capture });
    assert.equal((await db.run(approvals.history, { projectId }))[0].latestReview, undefined, "a newer result suspends the acceptance");
    await db.run(captures.remove, { projectId, captureId: later });
    assert.deepEqual((await db.run(approvals.history, { projectId }))[0], accepted, "discarding it restores the acceptance");
    const recorded = (await db.run(approvals.reviewHistory, scope))
      .find((row: { implementationCaptureId: string }) => row.implementationCaptureId === capture);
    assert.equal(recorded.verdict, verdict);
    assert.deepEqual(recorded.acceptance, acceptance);
  }
  assert.deepEqual(db.rows("approvalReviews").map(row => [row.verdict, Boolean(row.acceptance)]),
    [["pass", false], ["fail", true], ["inconclusive", true]], "earlier acceptances stay in the history");
  console.log("  ✓ Only the owner accepts differences. The check, its history and exact verification stay unchanged");

  // The owner can answer while looking at the result, before the agent links its code and runs the check.
  const listed = async () => (await db.as(null).run(approvals.list, agent))[0];
  for (const verdict of ["fail", "pass"]) {
    const early = await db.as(userId).run(captures.save, { ...handoff, expectedImplementationId: previous });
    const answer = { ...accept, implementationCaptureId: early };
    const reviewsBefore = db.rows("approvalReviews").length;
    assert.match(await db.as(null).fails(approvals.acceptDifferences, { ...agent, ...answer }), /UNAUTHENTICATED/);
    assert.match(await db.as(userId, "embedded").fails(approvals.acceptDifferences, answer), /FORBIDDEN/);
    assert.match(await db.as(other.userId).fails(approvals.acceptDifferences, answer), /PROJECT_FORBIDDEN/);
    db.as(userId);
    assert.match(await db.fails(approvals.acceptDifferences, { ...answer, approvalHash: "stale" }), /STALE_APPROVAL/);
    assert.match(await db.fails(approvals.acceptDifferences, { ...answer, implementationCaptureId: previous }), /STALE_IMPLEMENTATION/);
    assert.match(await db.fails(approvals.acceptDifferences, { ...answer, reason: "x".repeat(2001) }), /REVIEW_TOO_LARGE/);
    assert.equal((await listed()).uncheckedAcceptance, undefined, "a refused answer leaves no trace");

    await db.as(userId).run(approvals.acceptDifferences, answer);
    assert.match(await db.fails(approvals.acceptDifferences, answer), /ALREADY_ACCEPTED/);
    const waiting = await listed();
    assert.equal(waiting.uncheckedAcceptance.acceptedBy, userId);
    assert.equal(waiting.uncheckedAcceptance.reason, "The new shadow is fine");
    assert.equal(waiting.latestReview, undefined, "an answer is not a check");
    assert.equal(waiting.verifiedAt, undefined, "an answer is not an exact match");
    assert.equal(db.rows("approvalReviews").length, reviewsBefore);

    await db.run(approvals.progress, { ...implementation, implementationCaptureId: early });
    assert.deepEqual((await listed()).uncheckedAcceptance, waiting.uncheckedAcceptance, "linking the code keeps the answer");
    await db.run(approvals.recordReview, { ...review, implementationCaptureId: early, verdict });
    const checked = await listed();
    assert.equal(checked.latestReview.verdict, verdict, "the answer never changes the check");
    assert.deepEqual(checked.latestReview.acceptance, verdict === "pass" ? undefined : waiting.uncheckedAcceptance);
    assert.equal(Boolean(checked.verifiedAt), verdict === "pass");
    assert.equal(checked.uncheckedAcceptance, undefined, "the check takes the answer over");
    assert.deepEqual(db.rows("approvalReviews").at(-1)!.acceptance, checked.latestReview.acceptance);
    previous = early;
  }
  const dropped = await db.as(userId).run(captures.save, { ...handoff, expectedImplementationId: previous });
  await db.run(approvals.acceptDifferences, { ...accept, implementationCaptureId: dropped });
  await db.run(captures.remove, { projectId, captureId: dropped });
  assert.equal((await listed()).uncheckedAcceptance, undefined, "discarding a result discards its answer");
  const linkedOnly = await db.as(userId).run(captures.save, { ...upload, expectedImplementationId: previous });
  await db.as(null).run(approvals.progress, { ...implementation, implementationCaptureId: linkedOnly });
  assert.equal((await listed()).uncheckedAcceptance, undefined, "an answer never moves to the next result");
  previous = linkedOnly;
  // The picture and the answer land together. Sending both again after a lost reply changes nothing.
  const answered = {
    ...handoff, expectedImplementationId: previous, answer: { reason: " Softer shadow " },
  };
  const captureRows = () => db.rows("captures").length;
  const rowsBefore = captureRows();
  for (const [args, error] of [
    [{ ...answered, answer: { reason: "x".repeat(2001) } }, /REVIEW_TOO_LARGE/],
    [{ ...answered, handoffHash: undefined }, /Unexpected answer/],
    [{ ...target, answer: {} }, /Unexpected answer/],
  ] as const) assert.match(await db.as(userId).fails(captures.save, args), error);
  assert.match(await db.as(null).fails(captures.save, answered), /UNAUTHENTICATED/);
  assert.match(await db.as(userId, "embedded").fails(captures.save, answered), /FORBIDDEN|Open Studio directly/);
  assert.match(await db.as(other.userId).fails(captures.save, answered), /PROJECT_FORBIDDEN/);
  assert.equal(captureRows(), rowsBefore, "a refused answer uploads nothing");
  const together = await db.as(userId).run(captures.save, answered);
  const first = (await listed()).uncheckedAcceptance;
  assert.deepEqual([first.acceptedBy, first.reason], [userId, "Softer shadow"]);
  assert.equal(await db.as(userId).run(captures.save, { ...answered, answer: { reason: "Again" } }), together);
  assert.deepEqual((await listed()).uncheckedAcceptance, first);
  assert.equal(captureRows(), rowsBefore + 1);
  assert.match(await db.as(userId).fails(captures.save, { ...answered, answer: undefined }), /UPLOAD_PENDING/);
  await db.as(userId).run(captures.remove, { projectId, captureId: together });
  assert.equal((await listed()).uncheckedAcceptance, undefined);
  const unanswered = await db.as(userId).run(captures.save, { ...answered, answer: undefined });
  assert.match(await db.fails(captures.save, answered), /UPLOAD_PENDING/, "an unanswered upload keeps its own question");
  await db.run(captures.remove, { projectId, captureId: unanswered });
  console.log("  ✓ The owner can answer as soon as they see the result. The answer joins the check and changes nothing in it");
  db.as(userId);
  const changedPng = Uint8Array.from(await sharp(png).negate().png().toBuffer()).buffer;
  const changedMetadata = { ...metadata, sha256: createHash("sha256").update(new Uint8Array(changedPng)).digest("hex") };
  const nextCaptureId = await db.run(captures.save, {
    ...upload, png: changedPng, metadata: changedMetadata, expectedImplementationId: previous,
  });
  const nextImplementation = { ...implementation, codeRevision: "def5678", implementationCaptureId: nextCaptureId };
  db.as(null);
  await db.run(approvals.progress, nextImplementation);
  const lateReview = { ...review, codeRevision: nextImplementation.codeRevision, implementationCaptureId: nextCaptureId };
  const nextEvidence = { ...evidence, implementationCaptureId: nextCaptureId };
  assert.equal(await db.run(approvals.reviewEvidence, evidence), null);
  assert.match(await db.fails(approvals.commitReview, commit), /STALE_IMPLEMENTATION/);
  assert.deepEqual(await db.run(approvals.reviewEvidence, nextEvidence), {
    png, metadata, codeRevision: nextImplementation.codeRevision,
  });
  assert.deepEqual(await db.run(approvals.reviewEvidence, { ...nextEvidence, side: "implementation" }), {
    png: changedPng, metadata: changedMetadata, codeRevision: nextImplementation.codeRevision,
  });
  console.log("  ✓ Private review evidence and verdict writes require the service secret and current pair");
  db.as(userId);
  const attempts = await db.run(approvals.reviewHistory, { projectId, approvalId });
  assert.deepEqual(attempts.map((r: { verdict: string }) => r.verdict).sort(), ["fail", "fail", "inconclusive", "pass", "pass"]);
  assert.ok(attempts.every((r: { codeRevision: string }) => r.codeRevision === "abc1234"));
  console.log("  ✓ Delayed links preserve verification and earlier reviews survive a new revision");
  const newTargetId = await db.run(captures.save, target);
  const replacement = {
    ...selection, projectId, annotations: "Keep the new summary", pickedOptionMessageId: "second", itemId: "new",
    expectedRevision: edited.revision, previousApprovalId: approvalId, targetCaptureId: newTargetId,
  };
  const newApprovalId = await db.run(approvals.approve, replacement);
  db.as(null);
  assert.match(await db.fails(approvals.recordReview, lateReview), /STALE_APPROVAL/);
  assert.match(await db.fails(approvals.commitReview, { ...agent, ...lateReview }), /STALE_APPROVAL/);
  assert.equal(await db.run(approvals.reviewEvidence, nextEvidence), null);
  assert.match(await db.fails(approvals.progress, ack), /STALE_APPROVAL/);
  const current = await db.run(approvals.list, agent);
  assert.equal(current.length, 1);
  assert.equal(current[0].approvalId, newApprovalId);
  assert.equal(current[0].previousApprovalId, approvalId);
  assert.equal(current[0].choice.picked.title, "second");
  assert.notEqual(current[0].approvalHash, approved.approvalHash);
  assert.ok(!current[0].verifiedAt);
  assert.match(await db.fails(approvals.history, agent), /UNAUTHENTICATED/);
  db.as(userId);
  const history = await db.run(approvals.history, { projectId });
  assert.equal(history.length, 2);
  const versions = new Map<string, boolean>(history.map((row: { approvalId: string; current: boolean }) =>
    [row.approvalId, row.current]));
  assert.equal(versions.get(approvalId), false);
  assert.equal(versions.get(newApprovalId), true);
  assert.match(await db.fails(approvals.shareTarget, { ...version, connectionId: secondPat.id }), /STALE_APPROVAL/);
  assert.match(await db.fails(approvals.readTarget, { ...readArgs, tokenHash: hash(secondPat.token) }), /STALE_APPROVAL/);
  await denied({ approvalId: newApprovalId, approvalHash: current[0].approvalHash, tokenHash: hash(secondPat.token) });
  db.as(userId);
  console.log("  ✓ Only a current review can verify. Superseded versions and duplicate reviews are rejected");

  await db.run(approvals.remove, { projectId, approvalId });
  assert.equal(db.rows("approvalReviews").length, 0);
  assert.equal(db.storage.size, 1);
  assert.deepEqual(db.rows("captures").map(c => c._id), [newTargetId]);
  assert.match(await db.fails(captures.read, readTarget), /Capture unavailable/);
  const orphan = await db.run(captures.save, target);
  await db.run(captures.remove, { projectId, captureId: orphan });
  assert.equal(db.storage.size, 1);
  await db.run(captures.save, target);
  await db.flushScheduled(24 * 60 * 60 * 1000);
  assert.deepEqual(db.rows("captures").map(c => c._id), [newTargetId], "only unclaimed drafts expire");
  assert.equal(db.storage.size, 1);
  await db.run(projects.deleteProject, { projectId });
  for (const table of ["captures", "approvals", "approvalReviews"]) assert.equal(db.rows(table).length, 0, table);
  assert.equal(db.storage.size, 0);
  console.log("  ✓ Approval, unclaimed capture and project removal delete private bytes and records");
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("SKIP approval preview (screenshots disabled)");
  } else {
    const { renderApprovalViewport } = await import("../lib/verify/approval-preview");
    const tree = { id: "page", type: "frame", name: "Tall", style: { width: 640, height: 960, background: "#ddeeff" } };
    const stored = JSON.stringify({ ...createEmptyCanvas(), items: [{ id: "a", kind: "artboard", pageTree: tree }] });
    const pixels = await renderApprovalViewport(stored, "a", 640, 480);
    assert.ok(pixels);
    const dimensions = await sharp(pixels).metadata();
    assert.deepEqual([dimensions.width, dimensions.height], [640, 480]);
    assert.equal(await renderApprovalViewport(canvas().state, "original", 640, 480), null);
    console.log("  ✓ Chromium crops a tall DesignNode to the exact viewport and refuses live source text");
  }
  console.log("proof:approval passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
