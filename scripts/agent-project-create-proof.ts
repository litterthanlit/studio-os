/** Exercise project creation against real Convex handlers in an offline test database. */
import assert from "node:assert/strict";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
const serviceSecret = "proof-agent-project-create";
process.env.CONVEX_INTERNAL_API_SECRET = serviceSecret;
process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof.convex.cloud";
process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";

async function main() {
  const projects = await import("../convex/projects");
  const { dispatchStudioAgentRoute } = await import("../lib/agent/mcp-inprocess-dispatch");
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");
  const input = { name: "  Cloud dashboard  ", requestId: "cloud-01" };
  const secretAuth = { serviceSecret, actingUserId: alice.userId };

  db.as(null);
  assert.match(await db.fails(projects.createForAgent, input), /UNAUTHENTICATED/);
  assert.match(await db.fails(projects.createForAgent, { ...input, actingUserId: alice.userId }), /FORBIDDEN/);
  assert.match(await db.fails(projects.createForAgent, { ...input, ...secretAuth, serviceSecret: "wrong" }), /FORBIDDEN/);
  db.insertRaw("embedSessionScopes", {
    sessionId: "embedded", userId: alice.userId, projectId: alice.projectId, expiresAt: Date.now() + 60_000,
  });
  db.as(alice.userId, "embedded");
  assert.match(await db.fails(projects.createForAgent, input), /FORBIDDEN/);
  db.as(alice.userId);
  for (const invalid of [{ name: " " }, { name: "x".repeat(101) }, { name: "two\nlines" },
    { requestId: "short" }, { requestId: "not/safe" }, { requestId: "a".repeat(101) }]) {
    assert.match(await db.fails(projects.createForAgent, { ...input, ...invalid }), /INVALID_AGENT_PROJECT/);
  }
  assert.equal(db.rows("projects").length, 2);

  const created = await db.run(projects.createForAgent, input);
  assert.equal(created.name, "Cloud dashboard");
  assert.match(created.slug, /^cloud-dashboard-[a-f0-9]{16}$/);
  const stored = await db.ctx().db.get(created.projectId);
  assert.equal(stored.ownerId, alice.userId);
  assert.equal(stored.visibility, "private");
  assert.equal(stored.status, "active");
  const listed = await db.run(projects.listMine, {});
  const bySlug = await db.run(projects.getBySlug, { slug: created.slug });
  assert.equal(bySlug._id, created.projectId);
  assert.equal("agentCreationId" in bySlug, false);
  assert.deepEqual(listed.find((p: { _id: string }) => p._id === created.projectId), bySlug);
  db.as(null);
  assert.deepEqual(await db.run(projects.createForAgent, { ...input, ...secretAuth }), created);
  assert.equal(db.rows("auditLogs").length, 1, "one create, even across token types");
  assert.match(await db.fails(projects.createForAgent, { ...input, ...secretAuth, name: "Another" }), /PROJECT_REQUEST_CONFLICT/);
  const second = await db.run(projects.createForAgent, { ...input, ...secretAuth, requestId: "cloud-02" });
  assert.notEqual(created.slug, second.slug);
  assert.notEqual(created.projectId, second.projectId);
  const international = await db.run(projects.createForAgent, { ...input, ...secretAuth, requestId: "cloud-03", name: "项目" });
  assert.match(international.slug, /^canvas-[a-f0-9]{16}$/);
  const other = await db.run(projects.createForAgent, { ...input, serviceSecret, actingUserId: bob.userId });
  assert.notEqual(other.projectId, created.projectId);
  assert.equal((await db.ctx().db.get(other.projectId)).ownerId, bob.userId);
  await db.ctx().db.patch(created.projectId, { status: "deleted" });
  assert.match(await db.fails(projects.createForAgent, { ...input, ...secretAuth }), /PROJECT_REQUEST_CONFLICT/);
  assert.equal((await db.ctx().db.get(created.projectId)).status, "deleted");
  await db.ctx().db.patch(bob.userId, { status: "disabled" });
  assert.match(await db.fails(projects.createForAgent, { ...input, serviceSecret, actingUserId: bob.userId }), /UNAUTHORIZED/);

  // The stricter create limiter must run even for an authenticated MCP request.
  const mutation = ConvexHttpClient.prototype.mutation;
  let attempts = 0;
  try {
    Object.assign(ConvexHttpClient.prototype, {
      async mutation(ref: Parameters<typeof getFunctionName>[0], args: Record<string, unknown>) {
        assert.equal(getFunctionName(ref), "providerSecurity:consumeServerRoute");
        assert.equal(args.namespace, "agent-project-create");
        assert.equal(args.subjectKey, `user:${alice.userId}`);
        attempts++;
        return { allowed: false, retryAfterMs: 2000, remaining: 0 };
      },
    });
    const dispatch = (boundProjectId?: string) => dispatchStudioAgentRoute(
      "https://studio-os.io", "/api/agent/projects/create",
      { method: "POST", headers: { authorization: "Bearer mock" }, body: JSON.stringify(input) },
      undefined,
      {
        auth: { ok: true, userId: alice.userId, ...secretAuth, boundProjectId, bearerToken: "mock", devBypass: false },
        enforcedRateLimit: { subjectKey: `user:${alice.userId}`, limit: 1200, windowMs: 3_600_000 },
      },
    );
    assert.equal((await dispatch(alice.projectId)).status, 403);
    assert.equal((await dispatch()).status, 429);
    assert.equal(attempts, 1);
  } finally {
    ConvexHttpClient.prototype.mutation = mutation;
  }
  console.log("proof:agent-project-create passed (ownership, scope, isolation, replay, validation, limits)");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
