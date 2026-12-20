/**
 * Proof gate — Embed Ticket Auth Foundation (Task 1.1).
 *
 * Verifies offline against FakeConvex + real Convex/Next handlers:
 *  1. Pure helpers (`generateEmbedTicket`, `hashEmbedTicket`, `isValidEmbedHostKind`, `buildEmbedCanvasUrl`)
 *  2. `convex/embedSessions` (`mintTicket` auth/ownership/TTL clamp/audit, single-use `consumeTicket`, 60s expiry, disabled user, `purgeExpiredTickets`)
 *  3. `POST /api/embed/session` wiring (`authorizeAgentBearerToken`, `readGuardedJson` rate limit, `authorizeAgentProjectAccess`, `Cache-Control: no-store`, zero ticket in `embedUrl`)
 *  4. Static security & auth wiring invariants (`convex/embedSessions.ts`, `convex/auth.ts`, `convex/crons.ts`)
 *
 * Run: npx tsx scripts/embed-auth-proof.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import {
  EMBED_HOST_KINDS,
  EMBED_TICKET_PREFIX,
  EMBED_TICKET_TTL_MS,
  buildEmbedCanvasUrl,
  generateEmbedTicket,
  hashEmbedTicket,
  isValidEmbedHostKind,
} from "../lib/embed/embed-ticket";
import { hashAgentAccessToken } from "../lib/agent/agent-token";
import { resolveConvexProjectIdFromQueries } from "../lib/canvas/use-convex-project-id";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-embed-secret";
process.env.NEXT_PUBLIC_CONVEX_URL = "https://embed-auth-proof-123.convex.cloud";
process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";

const SECRET = "proof-embed-secret";
const ORIGIN = "http://localhost:3000";
const root = process.cwd();

function readSource(relPath: string): string {
  return readFileSync(join(root, relPath), "utf8");
}

type Modules = Record<string, Record<string, unknown>>;

const rateLimitCalls: Array<{ namespace: string; route: string; subjectKey: string; limit: number }> = [];
let forceRateLimited = false;

function bridgeConvexHttpClient(db: FakeConvex, modules: Modules) {
  const proto = ConvexHttpClient.prototype as any;
  const call = async function (this: any, ref: unknown, args: Record<string, unknown> = {}) {
    const [moduleName, fnName] = getFunctionName(ref as any).split(":");
    if (moduleName === "providerSecurity") {
      rateLimitCalls.push({
        namespace: String(args.namespace),
        route: String(args.route),
        subjectKey: String(args.subjectKey),
        limit: Number(args.limit),
      });
      if (forceRateLimited) {
        return { allowed: false, retryAfterMs: 5_000, remaining: 0 };
      }
      return { allowed: true, retryAfterMs: 0, remaining: 59 };
    }
    const fn = modules[moduleName]?.[fnName];
    if (!fn) throw new Error(`proof bridge: no handler for ${moduleName}:${fnName}`);
    const previous = db.identity;
    const rawToken = this.__proofUser as string | null | undefined;
    if (rawToken && rawToken.includes("|")) {
      const [userId, sessionId] = rawToken.split("|");
      db.as(userId || null, sessionId || "session");
    } else {
      db.as(rawToken ?? null);
    }
    try {
      return await db.run(fn, args);
    } finally {
      db.identity = previous;
    }
  };
  proto.query = call;
  proto.mutation = call;
  proto.setAuth = function (this: any, token: string) {
    this.__proofUser = token;
  };
  proto.clearAuth = function (this: any) {
    this.__proofUser = null;
  };
}

function sessionRequest(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}/api/embed/session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.10",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function testPureHelpers() {
  assert.equal(EMBED_TICKET_PREFIX, "sos_et_");
  assert.equal(EMBED_TICKET_TTL_MS, 60_000);

  for (const kind of EMBED_HOST_KINDS) {
    assert.equal(isValidEmbedHostKind(kind), true);
  }
  for (const bad of ["web", "", null, undefined, 42, "vscode-evil"]) {
    assert.equal(isValidEmbedHostKind(bad), false);
  }

  const t1 = generateEmbedTicket();
  const t2 = generateEmbedTicket();
  assert.ok(t1.startsWith(EMBED_TICKET_PREFIX));
  assert.match(t1.slice(EMBED_TICKET_PREFIX.length), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(t1, t2, "tickets must be unique CSPRNG values");

  const h1 = await hashEmbedTicket(t1);
  const h1Again = await hashEmbedTicket(t1);
  const h2 = await hashEmbedTicket(t2);
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.equal(h1, h1Again);
  assert.notEqual(h1, h2);

  const url = buildEmbedCanvasUrl("https://studio-os.io/some/path", {
    projectId: "proj_123",
    hostKind: "cursor",
    itemId: "item-1",
    nodeId: "node-2",
    directionId: "dir-3",
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://studio-os.io");
  assert.equal(parsed.pathname, "/embed/canvas");
  assert.equal(parsed.searchParams.get("project"), "proj_123");
  assert.equal(parsed.searchParams.get("host"), "cursor");
  assert.equal(parsed.searchParams.get("item"), "item-1");
  assert.equal(parsed.searchParams.get("node"), "node-2");
  assert.equal(parsed.searchParams.get("direction"), "dir-3");
  assert.equal(parsed.searchParams.get("ticket"), null);
  assert.ok(!url.includes(t1), "ticket must never appear in embedUrl");
  assert.ok(!url.includes("sos_et_"), "ticket prefix must never appear in embedUrl");

  // nodeId without itemId is dropped
  const noItem = new URL(
    buildEmbedCanvasUrl(ORIGIN, {
      projectId: "proj_123",
      hostKind: "vscode",
      nodeId: "node-2",
    }),
  );
  assert.equal(noItem.searchParams.get("item"), null);
  assert.equal(noItem.searchParams.get("node"), null);

  console.log("[proof:embed-auth] 1. pure embed ticket & URL helpers verified");
}

async function testConvexEmbedSessions() {
  const embedSessions = await import("../convex/embedSessions");
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  // Service secret required
  assert.match(
    await db.fails(embedSessions.mintTicket, {
      serviceSecret: "wrong-secret",
      userId: alice.userId,
      projectId: alice.projectId,
      ticketHash: await hashEmbedTicket(generateEmbedTicket()),
      hostKind: "vscode",
    }),
    /FORBIDDEN/,
  );

  // Wrong project owner rejected
  assert.match(
    await db.fails(embedSessions.mintTicket, {
      serviceSecret: SECRET,
      userId: alice.userId,
      projectId: bob.projectId,
      ticketHash: await hashEmbedTicket(generateEmbedTicket()),
      hostKind: "cursor",
    }),
    /PROJECT_FORBIDDEN/,
  );

  // Deleted project rejected
  const deletedProjectId = db.insertRaw("projects", {
    ownerId: alice.userId,
    name: "Deleted",
    slug: "deleted",
    color: "#4B57DB",
    visibility: "private",
    status: "deleted",
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  assert.match(
    await db.fails(embedSessions.mintTicket, {
      serviceSecret: SECRET,
      userId: alice.userId,
      projectId: deletedProjectId,
      ticketHash: await hashEmbedTicket(generateEmbedTicket()),
      hostKind: "vscode",
    }),
    /PROJECT_NOT_FOUND/,
  );

  // Disabled user rejected at mint
  await db.ctx().db.patch(bob.userId, { status: "disabled" });
  assert.match(
    await db.fails(embedSessions.mintTicket, {
      serviceSecret: SECRET,
      userId: bob.userId,
      projectId: bob.projectId,
      ticketHash: await hashEmbedTicket(generateEmbedTicket()),
      hostKind: "vscode",
    }),
    /USER_NOT_ACTIVE/,
  );
  await db.ctx().db.patch(bob.userId, { status: "active" });

  // TTL clamping (min 1_000, max 60_000, default 60_000)
  const beforeLow = Date.now();
  const lowTtl = await db.run<{ expiresAt: number }>(embedSessions.mintTicket, {
    serviceSecret: SECRET,
    userId: alice.userId,
    projectId: alice.projectId,
    ticketHash: await hashEmbedTicket(generateEmbedTicket()),
    hostKind: "antigravity",
    ttlMs: 10,
  });
  assert.ok(lowTtl.expiresAt >= beforeLow + 1_000 && lowTtl.expiresAt <= Date.now() + 2_000);

  const highTtl = await db.run<{ expiresAt: number }>(embedSessions.mintTicket, {
    serviceSecret: SECRET,
    userId: alice.userId,
    projectId: alice.projectId,
    ticketHash: await hashEmbedTicket(generateEmbedTicket()),
    hostKind: "mcp-app",
    ttlMs: 999_999,
  });
  assert.ok(highTtl.expiresAt <= Date.now() + 60_000 + 500);

  // Single-use enforcement + audit log
  const singleTicket = generateEmbedTicket();
  const singleHash = await hashEmbedTicket(singleTicket);
  const minted = await db.run<{ expiresAt: number }>(embedSessions.mintTicket, {
    serviceSecret: SECRET,
    userId: alice.userId,
    projectId: alice.projectId,
    ticketHash: singleHash,
    hostKind: "cursor",
  });
  assert.ok(minted.expiresAt > Date.now());
  assert.ok(
    db.rows("auditLogs").some((log) => log.action === "embed.ticket.mint" && log.actorId === alice.userId),
    "mintTicket writes embed.ticket.mint audit log",
  );

  const firstConsume = await db.run<{ userId: string; projectId: string; sessionId: string } | null>(
    embedSessions.consumeTicket,
    { ticketHash: singleHash },
  );
  assert.ok(firstConsume && firstConsume.sessionId.startsWith("authSessions:"), "consumeTicket creates and returns authSessions id");
  assert.deepEqual(
    { userId: firstConsume.userId, projectId: firstConsume.projectId },
    { userId: alice.userId, projectId: alice.projectId },
  );
  const authSessionRow = db.rows("authSessions").find((r) => r._id === firstConsume.sessionId);
  assert.ok(authSessionRow && authSessionRow.userId === alice.userId, "authSessions row created");
  const scopeRow = db.rows("embedSessionScopes").find((r) => r.sessionId === firstConsume.sessionId);
  assert.ok(
    scopeRow &&
      scopeRow.userId === alice.userId &&
      scopeRow.projectId === alice.projectId &&
      scopeRow.hostKind === "cursor" &&
      scopeRow.expiresAt > Date.now(),
    "embedSessionScopes row created with projectId and hostKind",
  );
  const ticketRow = db.rows("embedTickets").find((r) => r.ticketHash === singleHash);
  assert.equal(ticketRow?.sessionId, firstConsume.sessionId, "embedTickets row records consumed sessionId");
  const secondConsume = await db.run(embedSessions.consumeTicket, { ticketHash: singleHash });
  assert.equal(secondConsume, null, "2nd consumeTicket must return null (single-use)");

  // 60s TTL expiry
  const expiredTicket = generateEmbedTicket();
  const expiredHash = await hashEmbedTicket(expiredTicket);
  await db.run(embedSessions.mintTicket, {
    serviceSecret: SECRET,
    userId: alice.userId,
    projectId: alice.projectId,
    ticketHash: expiredHash,
    hostKind: "vscode",
  });
  const expiredRow = db.rows("embedTickets").find((r) => r.ticketHash === expiredHash)!;
  await db.ctx().db.patch(expiredRow._id, { expiresAt: Date.now() - 1 });
  assert.equal(
    await db.run(embedSessions.consumeTicket, { ticketHash: expiredHash }),
    null,
    "expired ticket must return null",
  );

  // Disabled user rejection at consume time
  const disabledTicket = generateEmbedTicket();
  const disabledHash = await hashEmbedTicket(disabledTicket);
  await db.run(embedSessions.mintTicket, {
    serviceSecret: SECRET,
    userId: alice.userId,
    projectId: alice.projectId,
    ticketHash: disabledHash,
    hostKind: "vscode",
  });
  await db.ctx().db.patch(alice.userId, { status: "disabled" });
  assert.equal(
    await db.run(embedSessions.consumeTicket, { ticketHash: disabledHash }),
    null,
    "disabled user must be rejected by consumeTicket",
  );
  await db.ctx().db.patch(alice.userId, { status: "active" });

  // purgeExpiredTickets deletes rows older than now() - 60_000 (capped at 200)
  const nowMs = Date.now();
  for (let i = 0; i < 205; i++) {
    db.insertRaw("embedTickets", {
      ticketHash: `stale-purge-${i}`,
      userId: alice.userId,
      projectId: alice.projectId,
      hostKind: "vscode",
      createdAt: nowMs - 180_000,
      expiresAt: nowMs - 120_000,
    });
  }
  for (let i = 0; i < 205; i++) {
    db.insertRaw("embedSessionScopes", {
      sessionId: `authSessions:stale-${i}`,
      userId: alice.userId,
      projectId: alice.projectId,
      hostKind: "vscode",
      createdAt: nowMs - 3_780_000,
      expiresAt: nowMs - 3_720_000,
    });
  }
  const purge1 = await db.run<{ deletedTickets: number; deletedScopes: number }>(
    embedSessions.purgeExpiredTickets,
    {},
  );
  assert.equal(purge1.deletedTickets, 200, "purgeExpiredTickets caps ticket batch at 200");
  assert.equal(purge1.deletedScopes, 200, "purgeExpiredTickets caps scope batch at 200");
  const purge2 = await db.run<{ deletedTickets: number; deletedScopes: number }>(
    embedSessions.purgeExpiredTickets,
    {},
  );
  assert.ok(purge2.deletedTickets >= 5, "second purge tick removes remaining stale tickets");
  assert.ok(purge2.deletedScopes >= 5, "second purge tick removes remaining stale scopes");

  console.log("[proof:embed-auth] 2. convex/embedSessions single-use, TTL expiry, disabled-user, project-ownership, audit & purge verified");
}

async function testSessionApiRoute() {
  const db = new FakeConvex();
  const embedSessions = await import("../convex/embedSessions");
  const projects = await import("../convex/projects");
  const agentTokens = await import("../convex/agentTokens");
  const oauth = await import("../convex/oauth");

  bridgeConvexHttpClient(db, {
    embedSessions,
    projects,
    agentTokens,
    oauth,
  });

  const { POST } = await import("../app/api/embed/session/route");

  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  // Create PAT for Alice
  db.as(alice.userId);
  const pat = await db.run<{ token: string }>(agentTokens.create, { name: "ide-embed" });
  db.as(null);

  // Unauthenticated request rejected with 401
  const unauthRes = await POST(sessionRequest({ projectId: alice.projectId, hostKind: "vscode" }));
  assert.equal(unauthRes.status, 401);

  // Userless service secret rejected with 401
  const serviceRes = await POST(
    sessionRequest(
      { projectId: alice.projectId, hostKind: "vscode" },
      { "x-studio-os-service-secret": SECRET },
    ),
  );
  assert.equal(serviceRes.status, 401);

  // Wrong project rejected with 403 via authorizeAgentProjectAccess
  const wrongProjRes = await POST(
    sessionRequest(
      { projectId: bob.projectId, hostKind: "cursor" },
      { Authorization: `Bearer ${pat.token}` },
    ),
  );
  assert.equal(wrongProjRes.status, 403);

  // Invalid hostKind rejected with 400
  const badHostRes = await POST(
    sessionRequest(
      { projectId: alice.projectId, hostKind: "unknown-host" },
      { Authorization: `Bearer ${pat.token}` },
    ),
  );
  assert.equal(badHostRes.status, 400);

  // Happy path with PAT
  rateLimitCalls.length = 0;
  const okRes = await POST(
    sessionRequest(
      {
        projectId: alice.projectId,
        hostKind: "cursor",
        itemId: "screen-1",
        nodeId: "node-9",
        directionId: "dir-4",
      },
      { Authorization: `Bearer ${pat.token}` },
    ),
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "no-store");
  const okBody = await okRes.json();
  assert.equal(okBody.projectId, alice.projectId);
  assert.ok(typeof okBody.ticket === "string" && okBody.ticket.startsWith("sos_et_"));
  assert.ok(typeof okBody.expiresAt === "number" && okBody.expiresAt > Date.now());
  assert.ok(!okBody.embedUrl.includes(okBody.ticket), "ticket must NEVER appear in embedUrl");
  assert.ok(!okBody.embedUrl.includes("ticket="), "ticket query param must NEVER appear in embedUrl");

  const parsedEmbedUrl = new URL(okBody.embedUrl);
  assert.equal(parsedEmbedUrl.pathname, "/embed/canvas");
  assert.equal(okBody.projectSlug, "alice-project");
  assert.equal(
    parsedEmbedUrl.searchParams.get("project"),
    "alice-project",
    "cursor embedUrl must use canonical project slug for getBySlug",
  );
  assert.equal(parsedEmbedUrl.searchParams.get("host"), "cursor");
  assert.equal(parsedEmbedUrl.searchParams.get("item"), "screen-1");
  assert.equal(parsedEmbedUrl.searchParams.get("node"), "node-9");
  assert.equal(parsedEmbedUrl.searchParams.get("direction"), "dir-4");

  // Rate limiter called with user subject & limit 60
  assert.ok(
    rateLimitCalls.some(
      (c) =>
        c.namespace === "embed-session" &&
        c.limit === 60 &&
        c.subjectKey === `user:${alice.userId}`,
    ),
    "embed-session rate limit must key on authenticated user",
  );

  // Returned ticket consumes once in Convex and rejects replay
  const mintedHash = await hashEmbedTicket(okBody.ticket);
  const consumedApiTicket = await db.run<{ userId: string; projectId: string; sessionId: string } | null>(
    embedSessions.consumeTicket,
    { ticketHash: mintedHash },
  );
  assert.ok(consumedApiTicket && consumedApiTicket.sessionId.startsWith("authSessions:"));
  assert.deepEqual(
    { userId: consumedApiTicket.userId, projectId: consumedApiTicket.projectId },
    { userId: alice.userId, projectId: alice.projectId },
  );
  assert.equal(
    await db.run(embedSessions.consumeTicket, { ticketHash: mintedHash }),
    null,
  );

  // OAuth access token works via authorizeAgentBearerToken
  const oauthToken = "sos_oat_" + "a".repeat(64);
  db.insertRaw("oauthGrants", {
    userId: alice.userId,
    clientId: "soc_proof",
    clientName: "Proof IDE",
    projectId: alice.projectId,
    accessTokenHash: await hashAgentAccessToken(oauthToken),
    accessExpiresAt: Date.now() + 3_600_000,
    refreshTokenHash: "r".repeat(64),
    refreshExpiresAt: Date.now() + 86_400_000,
    createdAt: Date.now(),
  });
  const oauthRes = await POST(
    sessionRequest(
      { projectId: alice.projectId, hostKind: "antigravity" },
      { Authorization: `Bearer ${oauthToken}` },
    ),
  );
  assert.equal(oauthRes.status, 200);
  const oauthBody = await oauthRes.json();
  assert.equal(oauthBody.projectSlug, "alice-project");
  assert.ok(oauthBody.ticket.startsWith("sos_et_"));
  assert.ok(!oauthBody.embedUrl.includes(oauthBody.ticket));
  assert.equal(
    new URL(oauthBody.embedUrl).searchParams.get("project"),
    "alice-project",
    "antigravity embedUrl must use canonical project slug for getBySlug",
  );

  // VS Code IDE embed session also uses canonical project slug in embedUrl
  const vscodeRes = await POST(
    sessionRequest(
      { projectId: alice.projectId, hostKind: "vscode" },
      { Authorization: `Bearer ${oauthToken}` },
    ),
  );
  assert.equal(vscodeRes.status, 200);
  const vscodeBody = await vscodeRes.json();
  assert.equal(vscodeBody.projectSlug, "alice-project");
  assert.equal(
    new URL(vscodeBody.embedUrl).searchParams.get("project"),
    "alice-project",
    "vscode embedUrl must use canonical project slug for getBySlug",
  );

  // Project without a slug falls back cleanly to raw projectId in embedUrl
  const sluglessProjectId = db.insertRaw("projects", {
    ownerId: alice.userId,
    name: "Slugless Project",
    slug: "",
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  const sluglessRes = await POST(
    sessionRequest(
      { projectId: sluglessProjectId, hostKind: "vscode" },
      { Authorization: `Bearer ${pat.token}` },
    ),
  );
  assert.equal(sluglessRes.status, 200);
  const sluglessBody = await sluglessRes.json();
  assert.equal(sluglessBody.projectSlug, undefined);
  assert.equal(
    new URL(sluglessBody.embedUrl).searchParams.get("project"),
    sluglessProjectId,
    "embedUrl falls back to projectId when project has no slug",
  );

  // MCP App embed session authorizes via Convex projectId and puts canonical slug in embedUrl
  const mcpAppRes = await POST(
    sessionRequest(
      { projectId: alice.projectId, hostKind: "mcp-app", itemId: "ab-pricing" },
      { Authorization: `Bearer ${oauthToken}` },
    ),
  );
  assert.equal(mcpAppRes.status, 200);
  const mcpAppBody = await mcpAppRes.json();
  assert.equal(mcpAppBody.projectId, alice.projectId);
  assert.equal(mcpAppBody.projectSlug, "alice-project");
  assert.ok(mcpAppBody.ticket.startsWith("sos_et_"));
  assert.ok(!mcpAppBody.embedUrl.includes(mcpAppBody.ticket));
  const parsedMcpEmbedUrl = new URL(mcpAppBody.embedUrl);
  assert.equal(parsedMcpEmbedUrl.pathname, "/embed/canvas");
  assert.equal(
    parsedMcpEmbedUrl.searchParams.get("project"),
    "alice-project",
    "mcp-app embedUrl must use canonical project slug for getBySlug",
  );
  assert.equal(parsedMcpEmbedUrl.searchParams.get("host"), "mcp-app");
  assert.equal(parsedMcpEmbedUrl.searchParams.get("item"), "ab-pricing");

  // A decision target is validated at ticket mint and again against the
  // authenticated iframe session. Tampering with the URL must fail closed.
  const decisionId = db.insertRaw("componentDecisions", {
    projectId: alice.projectId, ownerId: alice.userId,
  });
  const unrelated = db.insertRaw("componentDecisions", {
    projectId: sluglessProjectId, ownerId: alice.userId,
  });
  const foreign = db.insertRaw("componentDecisions", {
    projectId: alice.projectId, ownerId: bob.userId,
  });
  const componentRequest = (id: string) => POST(sessionRequest(
    { projectId: alice.projectId, hostKind: "mcp-app", decisionId: id },
    { Authorization: `Bearer ${oauthToken}` },
  ));
  const ticketCount = db.rows("embedTickets").length;
  assert.equal((await componentRequest("bad/id")).status, 400);
  for (const id of [unrelated, foreign, "componentDecisions:unknown", alice.projectId]) {
    assert.equal((await componentRequest(id)).status, 403);
  }
  assert.equal(db.rows("embedTickets").length, ticketCount);
  const componentRes = await componentRequest(decisionId);
  assert.equal(componentRes.status, 200);
  const component = await componentRes.json();
  assert.equal(component.decisionId, decisionId);
  assert.equal(component.projectId, alice.projectId);
  assert.equal(component.projectSlug, "alice-project");
  const url = new URL(component.embedUrl);
  assert.equal(url.searchParams.get("project"), "alice-project");
  assert.equal(url.searchParams.get("decision"), decisionId);
  assert.ok(!component.embedUrl.includes(component.ticket));

  const session = await db.run(embedSessions.consumeTicket, {
    ticketHash: await hashEmbedTicket(component.ticket),
  });
  const resolve = (project: string, id = decisionId) =>
    db.run(embedSessions.resolveCanvas, { project, decisionId: id });
  db.as(alice.userId);
  assert.equal(await resolve("alice-project"), null, "an ordinary browser session cannot unlock the iframe");
  db.as(bob.userId, session.sessionId);
  assert.equal(await resolve("alice-project"), null);
  db.as(alice.userId, session.sessionId);
  for (const project of [alice.projectId, "alice-project"]) {
    assert.deepEqual(await resolve(project), { projectSlug: "alice-project" });
    for (const id of [unrelated, foreign, alice.projectId, "bad/id"]) {
      assert.equal(await resolve(project, id), null);
    }
  }
  assert.equal(await resolve(sluglessProjectId), null);
  assert.equal(await resolve("bob-project"), null);
  await db.ctx().db.delete(session.sessionId);
  assert.equal(await resolve("alice-project"), null, "revoked session cannot unlock an iframe");
  assert.equal((await db.run(embedSessions.currentScope, {})).expired, true);
  db.as(null);

  // Rate limit 429 response
  forceRateLimited = true;
  try {
    const limitedRes = await POST(
      sessionRequest(
        { projectId: alice.projectId, hostKind: "vscode" },
        { Authorization: `Bearer ${pat.token}` },
      ),
    );
    assert.equal(limitedRes.status, 429);
    assert.equal(limitedRes.headers.get("retry-after"), "5");
  } finally {
    forceRateLimited = false;
  }

  console.log("[proof:embed-auth] 3. /api/embed/session auth, project access, rate limit & zero-ticket URL verified");
}

async function testProjectScopeEnforcement() {
  const embedSessions = await import("../convex/embedSessions");
  const projects = await import("../convex/projects");
  const references = await import("../convex/references");
  const agentTokens = await import("../convex/agentTokens");
  const oauth = await import("../convex/oauth");
  const publicContent = await import("../convex/publicContent");
  const users = await import("../convex/users");
  const authHelpers = await import("../convex/authHelpers");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const projectA = alice.projectId;
  const projectB = db.insertRaw("projects", {
    ownerId: alice.userId,
    name: "alice's second project",
    slug: "alice-project-b",
    color: "#111111",
    visibility: "private",
    status: "active",
    createdAt: db.now(),
    updatedAt: db.now(),
  });

  // Seed references in both projects + an unscoped reference
  db.as(alice.userId);
  const refA = await db.run(references.create, {
    projectId: projectA,
    imageUrl: "https://example.com/a.png",
    title: "Ref Alpha",
    source: "upload",
    tags: ["alpha"],
  });
  const refB = await db.run(references.create, {
    projectId: projectB,
    imageUrl: "https://example.com/b.png",
    title: "Ref Beta",
    source: "upload",
    tags: ["beta"],
  });
  await db.run(references.create, {
    imageUrl: "https://example.com/unscoped.png",
    title: "Ref Unscoped",
    source: "upload",
    tags: ["alpha"],
  });

  // Seed an active export and share link owned by Alice
  const exported = await db.run<{ id: string; publicId: string }>(publicContent.publishExport, {
    html: "<html><body>ok</body></html>",
  });
  await db.run(publicContent.createShareLink, {
    shareId: "share_link_a_1234",
    projectId: projectA,
    snapshot: [],
  });

  // Unscoped session sees both projects
  const unscopedList = await db.run<Array<{ _id: string }>>(projects.listMine, {});
  assert.deepEqual(
    unscopedList.map((p) => p._id).sort(),
    [projectA, projectB].sort(),
    "unscoped session sees both Alice projects",
  );
  assert.equal(await db.run(embedSessions.currentScope, {}), null);

  // Mint + consume embed ticket for projectA
  const ticket = generateEmbedTicket();
  const ticketHash = await hashEmbedTicket(ticket);
  db.as(null);
  await db.run(embedSessions.mintTicket, {
    serviceSecret: SECRET,
    userId: alice.userId,
    projectId: projectA,
    ticketHash,
    hostKind: "vscode",
  });
  const consumed = await db.run<{ userId: string; projectId: string; sessionId: string } | null>(
    embedSessions.consumeTicket,
    { ticketHash },
  );
  assert.ok(consumed && consumed.sessionId);

  // Sign in as the embed-scoped session
  db.as(alice.userId, consumed.sessionId);
  assert.deepEqual(await db.run(embedSessions.currentScope, {}), { projectId: projectA });

  // projectA operations succeed
  const savedA = await db.run<{ id: string; revision: number }>(projects.saveCanvas, {
    projectId: projectA,
    state: { items: [] },
  });
  assert.equal(savedA.revision, 1);
  const loadedA = await db.run(projects.loadCanvas, { projectId: projectA });
  assert.ok(loadedA);
  const bySlugA = await db.run<{ _id: string } | null>(projects.getBySlug, { slug: "alice-project" });
  assert.equal(bySlugA?._id, projectA);
  const upsertedA = await db.run(projects.upsertBySlug, {
    slug: "alice-project",
    name: "alice's updated project",
  });
  assert.equal(upsertedA, projectA);

  // listMine returns ONLY [projectA]
  const scopedList = await db.run<Array<{ _id: string }>>(projects.listMine, {});
  assert.deepEqual(
    scopedList.map((p) => p._id),
    [projectA],
    "scoped session listMine returns ONLY [projectA]",
  );

  // projectB (also owned by Alice!) fails with PROJECT_FORBIDDEN across projects + references
  assert.match(await db.fails(projects.loadCanvas, { projectId: projectB }), /PROJECT_FORBIDDEN/);
  assert.match(
    await db.fails(projects.saveCanvas, { projectId: projectB, state: { items: [] } }),
    /PROJECT_FORBIDDEN/,
  );
  assert.match(await db.fails(projects.getBySlug, { slug: "alice-project-b" }), /PROJECT_FORBIDDEN/);
  assert.match(
    await db.fails(projects.upsertBySlug, { slug: "alice-project-b", name: "hijack" }),
    /PROJECT_FORBIDDEN/,
  );
  assert.match(
    await db.fails(projects.upsertBySlug, { slug: "brand-new-slug", name: "new" }),
    /PROJECT_FORBIDDEN/,
  );

  // references.* scoped to projectA
  const refsDefault = await db.run<Array<{ _id: string }>>(references.listMine, {});
  assert.deepEqual(refsDefault.map((r) => r._id), [refA]);
  const refsExplicitA = await db.run<Array<{ _id: string }>>(references.listMine, { projectId: projectA });
  assert.deepEqual(refsExplicitA.map((r) => r._id), [refA]);
  assert.match(await db.fails(references.listMine, { projectId: projectB }), /PROJECT_FORBIDDEN/);

  const searchDefault = await db.run<Array<{ _id: string }>>(references.searchMine, { query: "alpha" });
  assert.deepEqual(searchDefault.map((r) => r._id), [refA]);
  assert.match(
    await db.fails(references.searchMine, { query: "beta", projectId: projectB }),
    /PROJECT_FORBIDDEN/,
  );

  const createdRefA = await db.run<string>(references.create, {
    projectId: projectA,
    imageUrl: "https://example.com/a2.png",
    source: "upload",
  });
  assert.ok(createdRefA);
  assert.match(
    await db.fails(references.create, {
      projectId: projectB,
      imageUrl: "https://example.com/b2.png",
      source: "upload",
    }),
    /PROJECT_FORBIDDEN/,
  );
  assert.match(
    await db.fails(references.create, {
      imageUrl: "https://example.com/unscoped2.png",
      source: "upload",
    }),
    /PROJECT_FORBIDDEN/,
  );
  await db.run(references.updateTags, { referenceId: refA, tags: ["updated"], colors: [] });
  assert.match(
    await db.fails(references.updateTags, { referenceId: refB, tags: ["tamper"], colors: [] }),
    /PROJECT_FORBIDDEN/,
  );
  await db.run(references.storeEmbedding, { referenceId: refA, embedding: new Array(1536).fill(0) });
  assert.match(
    await db.fails(references.storeEmbedding, { referenceId: refB, embedding: new Array(1536).fill(0) }),
    /PROJECT_FORBIDDEN/,
  );

  // Account-wide / admin / destructive operations fail with FORBIDDEN or ADMIN_REQUIRED
  assert.match(await db.fails(agentTokens.create, { name: "should-fail" }), /FORBIDDEN/);
  assert.match(await db.fails(agentTokens.listMine, {}), /FORBIDDEN/);
  assert.match(await db.fails(oauth.listMyGrants, {}), /FORBIDDEN/);
  assert.match(await db.fails(projects.deleteProject, { projectId: projectA }), /FORBIDDEN/);
  assert.match(await db.fails(publicContent.listOwnerExports, {}), /FORBIDDEN/);
  assert.match(
    await db.fails(publicContent.unpublishExport, { publicId: exported.publicId }),
    /FORBIDDEN/,
  );
  assert.match(
    await db.fails(publicContent.revokeShareLink, { shareId: "share_link_a_1234" }),
    /FORBIDDEN/,
  );
  assert.match(
    await db.fails(publicContent.createShareLink, {
      shareId: "share_link_b_1234",
      projectId: projectB,
      snapshot: [],
    }),
    /PROJECT_FORBIDDEN/,
  );
  await assert.rejects(() => authHelpers.requireAdmin(db.ctx()), /ADMIN_REQUIRED/);

  // Next.js agent API auth binds boundProjectId for scoped Convex JWTs
  bridgeConvexHttpClient(db, {
    embedSessions,
    projects,
    agentTokens,
    oauth,
    users,
  });
  const { authorizeAgentBearerToken } = await import("../lib/agent/agent-api-auth");
  const { POST } = await import("../app/api/embed/session/route");

  const scopedJwtAuth = await authorizeAgentBearerToken(`${alice.userId}|${consumed.sessionId}`);
  assert.equal(scopedJwtAuth.ok, true);
  if (scopedJwtAuth.ok) {
    assert.equal(scopedJwtAuth.boundProjectId, projectA);
  }
  const unscopedJwtAuth = await authorizeAgentBearerToken(`${alice.userId}|session`);
  assert.equal(unscopedJwtAuth.ok, true);
  if (unscopedJwtAuth.ok) {
    assert.equal(unscopedJwtAuth.boundProjectId, undefined);
  }

  // Scoped Convex JWT cannot mint an embed ticket for projectB via /api/embed/session
  const crossProjSessionRes = await POST(
    sessionRequest(
      { projectId: projectB, hostKind: "vscode" },
      { Authorization: `Bearer ${alice.userId}|${consumed.sessionId}` },
    ),
  );
  assert.equal(crossProjSessionRes.status, 403);

  // Expired embedSessionScopes row rejects with UNAUTHORIZED & 401
  const scopeDoc = db.rows("embedSessionScopes").find((r) => r.sessionId === consumed.sessionId)!;
  await db.ctx().db.patch(scopeDoc._id, { expiresAt: Date.now() - 120_000 });
  await db.run(embedSessions.purgeExpiredTickets, {});
  db.as(alice.userId, consumed.sessionId);
  assert.deepEqual(await db.run(embedSessions.currentScope, {}), {
    projectId: projectA, expired: true,
  }, "an expired JWT scope cannot be purged while the token may still be accepted");
  assert.match(await db.fails(projects.loadCanvas, { projectId: projectA }), /UNAUTHORIZED/);
  const expiredJwtAuth = await authorizeAgentBearerToken(`${alice.userId}|${consumed.sessionId}`);
  assert.equal(expiredJwtAuth.ok, false);
  if (!expiredJwtAuth.ok) {
    assert.equal(expiredJwtAuth.status, 401);
  }

  // Unscoped session still sees both projects
  db.as(alice.userId);
  const finalUnscoped = await db.run<Array<{ _id: string }>>(projects.listMine, {});
  assert.deepEqual(
    finalUnscoped.map((p) => p._id).sort(),
    [projectA, projectB].sort(),
  );

  console.log("[proof:embed-auth] 4. project-scope enforcement across Convex & Next JWT auth verified");
}

function testStaticWiring() {
  const embedSessionsSrc = readSource("convex/embedSessions.ts");
  assert.doesNotMatch(embedSessionsSrc, /function\s+assertServiceSecret\b/, "must not define local assertServiceSecret");
  assert.match(embedSessionsSrc, /from\s+"\.\/authHelpers"/);
  assert.match(embedSessionsSrc, /assertServiceSecret\(/);
  assert.match(embedSessionsSrc, /export const currentScope = query\(/);

  const authSrc = readSource("convex/auth.ts");
  assert.match(authSrc, /ConvexCredentials\(/);
  assert.match(authSrc, /id:\s*"embed-ticket"/);
  assert.match(authSrc, /internal\.embedSessions\.consumeTicket/);
  assert.match(authSrc, /sessionId:\s*consumed\.sessionId/);
  assert.match(authSrc, /getSessionProjectScope/);
  assert.match(authSrc, /requireUnscopedUser/);
  assert.match(authSrc, /process\.env\.ENABLE_ANON_DEV_AUTH === "true" \? \[Anonymous\] : \[\]/);
  assert.match(authSrc, /resolveAuthRedirect\(site, redirectTo\)/);

  const apiAuthSrc = readSource("lib/agent/agent-api-auth.ts");
  assert.match(apiAuthSrc, /api\.embedSessions\.currentScope/);

  const cronsSrc = readSource("convex/crons.ts");
  assert.match(cronsSrc, /hours:\s*1[\s\S]*internal\.embedSessions\.purgeExpiredTickets/);

  const routeSrc = readSource("app/api/embed/session/route.ts");
  assert.match(routeSrc, /authorizeAgentBearerToken\(/);
  assert.match(routeSrc, /authorizeAgentProjectAccess\(req,\s*projectId,\s*preAuth\)/);
  assert.match(routeSrc, /readGuardedJson</);
  assert.match(routeSrc, /agentRateLimitSubject\(preAuth\)/);

  console.log("[proof:embed-auth] 5. static security & auth wiring verified");
}

function testUseConvexProjectIdFallback() {
  const projId = "projects:p_embed_1" as any;
  const otherId = "projects:p_other" as any;

  // Disabled -> unresolved null
  assert.deepEqual(
    resolveConvexProjectIdFromQueries({
      slugOrId: "alice-project",
      enabled: false,
      remoteProject: { _id: projId },
      fallbackProjects: undefined,
    }),
    { resolved: null, isResolved: false },
  );

  // Slug lookup hit -> resolved immediately without needing fallbackProjects
  assert.deepEqual(
    resolveConvexProjectIdFromQueries({
      slugOrId: "alice-project",
      enabled: true,
      remoteProject: { _id: projId },
      fallbackProjects: undefined,
    }),
    { resolved: projId, isResolved: true },
  );

  // Slug lookup returned null, fallback still loading -> not yet resolved
  assert.deepEqual(
    resolveConvexProjectIdFromQueries({
      slugOrId: projId,
      enabled: true,
      remoteProject: null,
      fallbackProjects: undefined,
    }),
    { resolved: null, isResolved: false },
  );

  // Raw Convex projectId (e.g. IDE extension `.studio-os.json`) resolves via listMine fallback
  assert.deepEqual(
    resolveConvexProjectIdFromQueries({
      slugOrId: projId,
      enabled: true,
      remoteProject: null,
      fallbackProjects: [{ _id: otherId, slug: "other" }, { _id: projId, slug: "alice-project" }],
    }),
    { resolved: projId, isResolved: true },
  );

  // Unmatched ID / out-of-scope project in embed session -> resolved null
  assert.deepEqual(
    resolveConvexProjectIdFromQueries({
      slugOrId: otherId,
      enabled: true,
      remoteProject: null,
      fallbackProjects: [{ _id: projId, slug: "alice-project" }],
    }),
    { resolved: null, isResolved: true },
  );

  console.log("[proof:embed-auth] 6. useConvexProjectId raw-ID fallback verified");
}

async function main() {
  await testPureHelpers();
  await testConvexEmbedSessions();
  await testSessionApiRoute();
  await testProjectScopeEnforcement();
  testStaticWiring();
  testUseConvexProjectIdFallback();
  console.log("proof:embed-auth passed (6/6)");
}

main().catch((error) => {
  console.error("proof:embed-auth FAILED", error);
  process.exit(1);
});
