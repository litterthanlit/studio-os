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
    db.as(this.__proofUser ?? null);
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

  const firstConsume = await db.run(embedSessions.consumeTicket, { ticketHash: singleHash });
  assert.deepEqual(firstConsume, { userId: alice.userId, projectId: alice.projectId });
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
  const purge1 = await db.run<{ deletedTickets: number }>(embedSessions.purgeExpiredTickets, {});
  assert.equal(purge1.deletedTickets, 200, "purgeExpiredTickets caps batch at 200");
  const purge2 = await db.run<{ deletedTickets: number }>(embedSessions.purgeExpiredTickets, {});
  assert.ok(purge2.deletedTickets >= 5, "second purge tick removes remaining stale rows");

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
  assert.equal(parsedEmbedUrl.searchParams.get("project"), alice.projectId);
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
  assert.deepEqual(
    await db.run(embedSessions.consumeTicket, { ticketHash: mintedHash }),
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
  assert.ok(oauthBody.ticket.startsWith("sos_et_"));
  assert.ok(!oauthBody.embedUrl.includes(oauthBody.ticket));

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

function testStaticWiring() {
  const embedSessionsSrc = readSource("convex/embedSessions.ts");
  assert.doesNotMatch(embedSessionsSrc, /function\s+assertServiceSecret\b/, "must not define local assertServiceSecret");
  assert.match(embedSessionsSrc, /from\s+"\.\/authHelpers"/);
  assert.match(embedSessionsSrc, /assertServiceSecret\(/);

  const authSrc = readSource("convex/auth.ts");
  assert.match(authSrc, /ConvexCredentials\(/);
  assert.match(authSrc, /id:\s*"embed-ticket"/);
  assert.match(authSrc, /internal\.embedSessions\.consumeTicket/);
  assert.match(authSrc, /process\.env\.ENABLE_ANON_DEV_AUTH === "true" \? \[Anonymous\] : \[\]/);
  assert.match(authSrc, /resolveAuthRedirect\(site, redirectTo\)/);

  const cronsSrc = readSource("convex/crons.ts");
  assert.match(cronsSrc, /hours:\s*1[\s\S]*internal\.embedSessions\.purgeExpiredTickets/);

  const routeSrc = readSource("app/api/embed/session/route.ts");
  assert.match(routeSrc, /authorizeAgentBearerToken\(/);
  assert.match(routeSrc, /authorizeAgentProjectAccess\(req,\s*projectId,\s*preAuth\)/);
  assert.match(routeSrc, /readGuardedJson</);
  assert.match(routeSrc, /agentRateLimitSubject\(preAuth\)/);

  console.log("[proof:embed-auth] 4. static security & auth wiring verified");
}

async function main() {
  await testPureHelpers();
  await testConvexEmbedSessions();
  await testSessionApiRoute();
  testStaticWiring();
  console.log("proof:embed-auth passed (4/4)");
}

main().catch((error) => {
  console.error("proof:embed-auth FAILED", error);
  process.exit(1);
});
