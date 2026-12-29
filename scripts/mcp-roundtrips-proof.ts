/**
 * Proof — MCP & Claude Panel Convex round-trip elimination (P1 Inefficiency #2).
 *
 * Verifies with real Convex handlers (`FakeConvex`) + real route handlers:
 *  1. Unforgeable WeakMap-bound in-process pre-auth propagation (`/api/mcp` -> `/api/agent/*`):
 *     - PAT resolved ONCE per MCP request (never double-resolved inside `/api/agent/*`).
 *     - Stricter route-specific rate limits (e.g. `agent-canvas` 120/hr) are PRESERVED.
 *     - Duplicate identical-bucket rate limits (`agent-runs` 1200/hr covered by `mcp` 1200/hr) are skipped.
 *     - External HTTP requests with forged headers CANNOT bypass auth (`401`).
 *     - Credential mismatch or expired `expiresAt`/JWT `exp` invalidates pre-auth safely.
 *     - `boundProjectId` & `verifiedProjectIds` enforce project scope while avoiding repeated ownership checks.
 *  2. Lightweight `projects:assertProjectAccess` query + pre-deploy Convex skew fallback:
 *     - Signed-in JWT callers hit `projects:assertProjectAccess` with ZERO `projects:loadCanvas` calls.
 *     - Pre-deploy missing-function error falls back cleanly to `projects:loadCanvas`.
 *     - Application-level `PROJECT_FORBIDDEN` / `PROJECT_NOT_FOUND` does NOT trigger `loadCanvas` fallback.
 *  3. `rememberRevision` deduplication & `get_canvas_changes` exactness:
 *     - Zero mutations when `doc.lastSnapshotRevision === revision` or `snapshotRevisions` includes `revision`.
 *     - Exact snapshot created once on first read of an unsnapshotted designer revision; 0 redundant mutations
 *       on repeated sequential or concurrent reads; `loadCanvasSnapshot` returns the exact revision.
 *     - Zero redundant mutations after `agentSaveCanvas` (`unchanged: false`).
 *     - Transient mutation failure or moved-on revision does NOT poison the cache.
 *  4. `loadEffectiveAgentDesignState` collapses 3 overlapping Design Memory queries into 1:
 *     - Deployed `getSnapshot` resolves tasteLayers + tokenSets + brief + project & cross-project userPreferences
 *       in 1 Convex query (0 `designState:get*`, 0 `designMemory:listPreferences*`).
 *     - Preserves `extractEffectiveReferenceHints` (Bug #20) and unmigrated 0.4 `projectDesignState` fallback.
 *     - Pre-deploy Convex skew (snapshot without `userPreferences`/`legacyDesignState`) falls back cleanly
 *       and produces identical effective taste, tokens, and directives.
 *     - Non-owner viewer on shared/published project gets `userPreferences: []` (zero cross-project leak).
 *
 *  6. MCP option rounds, persisted pick receipts and idempotent retries through the canvas route.
 *  7. Metadata-only approvals and independently authenticated progress, without canvas writes.
 *
 * Run: npm run proof:mcp-roundtrips
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import type { TasteProfile } from "../types/taste-profile";
import { encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { prepareCanvasDocumentSave } from "../lib/canvas/canvas-document";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type CanvasItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";
import type { DesignMemorySnapshot } from "../lib/design-memory/types";
import { ANALYZER_VERSION } from "../lib/engine/types";
import { hexToRgb, rgbToOklab } from "../lib/intent/measure/color";
import { tasteTargets } from "../lib/taste-check/targets";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();

const ORIGIN = "http://localhost:3000";
process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof.convex.cloud";
process.env.CONVEX_INTERNAL_API_SECRET = "proof-mcp-roundtrips-secret";
process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";

type ConvexCallRecord = {
  kind: "query" | "mutation";
  name: string;
  args: Record<string, unknown>;
};

const callLog: ConvexCallRecord[] = [];
let simulateMissingAssertProjectAccess = false;
let simulatePreDeploySnapshot = false;
let simulateMissingApprovals = false;
let simulateMissingCloudHint = false;
let simulateCounterConflicts = 0;
const runIdAliases = new Map<string, string>();

function resetCallLog() {
  callLog.length = 0;
}

function countCalls(namePattern: string | RegExp): number {
  return callLog.filter((entry) =>
    typeof namePattern === "string"
      ? entry.name === namePattern
      : namePattern.test(entry.name),
  ).length;
}

function installCountingConvexBridge(
  db: FakeConvex,
  modules: Record<string, Record<string, unknown>>,
) {
  const proto = ConvexHttpClient.prototype as any;
  const makeCall = (kind: "query" | "mutation") =>
    async function (this: any, ref: unknown, args: Record<string, unknown> = {}) {
      const fullName = getFunctionName(ref as any);
      callLog.push({ kind, name: fullName, args });
      const [moduleName, fnName] = fullName.split(":");
      if (simulateMissingCloudHint && fullName === "projects:listMineForUserAgent" && args.includeCloud) {
        throw new Error("Cloud metadata temporarily unavailable");
      }

      if (moduleName === "providerSecurity") {
        if (simulateCounterConflicts > 0) {
          simulateCounterConflicts--;
          throw new Error('{"code":"OptimisticConcurrencyControlFailure","message":"Documents read from or written to the \\"rateLimitBuckets\\" table changed"}');
        }
        return { allowed: true, retryAfterMs: 0, remaining: 99 };
      }
      if (simulateMissingAssertProjectAccess && fullName === "projects:assertProjectAccess") {
        throw new Error(
          "[CONVEX Q(projects:assertProjectAccess)] Could not find public function for 'projects:assertProjectAccess'. Did you forget to run `npx convex dev` or `npx convex deploy`?",
        );
      }

      if (simulateMissingApprovals && fullName === "approvals:list") {
        throw new Error("Could not find public function for 'approvals:list'");
      }

      const fn = modules[moduleName!]?.[fnName!];
      if (!fn) {
        throw new Error(`Could not find public function for '${fullName}'`);
      }

      const previous = db.identity;
      const rawToken = this.__proofUser as string | null | undefined;
      if (rawToken && rawToken.includes("|")) {
        const [userId, sessionId] = rawToken.split("|");
        db.as(userId || null, sessionId || "session");
      } else {
        db.as(rawToken ?? null);
      }
      try {
        const effectiveArgs =
          moduleName === "generationRuns" &&
          typeof args.runId === "string" &&
          runIdAliases.has(args.runId)
            ? { ...args, runId: runIdAliases.get(args.runId)! }
            : args;
        const res = await db.run(fn, effectiveArgs);
        if (
          simulatePreDeploySnapshot &&
          moduleName === "designMemory" &&
          fnName?.startsWith("getSnapshot") &&
          res &&
          typeof res === "object"
        ) {
          const stripped = { ...(res as Record<string, unknown>) };
          delete stripped.userPreferences;
          delete stripped.legacyDesignState;
          return stripped;
        }
        return res;
      } finally {
        db.identity = previous;
      }
    };

  proto.query = makeCall("query");
  proto.mutation = makeCall("mutation");
  proto.setAuth = function (this: any, token: string) {
    this.__proofUser = token;
  };
  proto.clearAuth = function (this: any) {
    this.__proofUser = null;
  };
}

function sampleCanvas(fontSize: number): UnifiedCanvasState {
  const root: DesignNode = {
    id: "root",
    type: "frame",
    name: "Landing",
    style: { display: "flex", flexDirection: "column", width: 1440 },
    children: [
      {
        id: "h1",
        type: "text",
        name: "Headline",
        style: { fontSize, fontWeight: 600 },
        content: { text: "Studio OS" },
      },
    ],
  };
  const ab: ArtboardItem = {
    id: "ab-1",
    kind: "artboard",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Home",
    pageTree: root,
    compiledCode: "",
  };
  return { ...createEmptyCanvas(), items: [ab] };
}

function wireCanvas(state: UnifiedCanvasState) {
  const prepared = prepareCanvasDocumentSave(state);
  return {
    state: encodeStoredCanvasState(prepared.state),
    schemaVersion: prepared.schemaVersion,
  };
}

const sampleTaste: TasteProfile = {
  summary: "Minimal technical design with warm off-white surface and indigo accent.",
  adjectives: ["minimal", "technical", "clear"],
  archetypeMatch: "minimal-tech",
  archetypeConfidence: 0.9,
  layoutBias: {
    density: "spacious",
    rhythm: "uniform",
    heroStyle: "contained",
    sectionFlow: "stacked",
    gridBehavior: "strict",
    whitespaceIntent: "breathing",
  },
  typographyTraits: {
    scale: "moderate",
    headingTone: "editorial",
    bodyTone: "technical",
    contrast: "high",
    casePreference: "mixed",
    recommendedPairings: ["Georgia", "Arial"],
  },
  colorBehavior: {
    mode: "light",
    palette: "restrained",
    accentStrategy: "single-pop",
    saturation: "muted",
    temperature: "neutral",
    suggestedColors: {
      background: "#FAFAF8",
      surface: "#FFFFFF",
      text: "#1A1A1A",
      accent: "#4B57DB",
    },
  },
  imageTreatment: {
    style: "product",
    sizing: "contained",
    treatment: "raw",
    cornerRadius: "subtle",
    borders: false,
    shadow: "none",
    aspectPreference: "landscape",
  },
  ctaTone: {
    style: "technical",
    shape: "subtle-radius",
    hierarchy: "primary-dominant",
  },
  avoid: [],
  confidence: 0.9,
  referenceCount: 2,
  dominantReferenceType: "ui-screenshot",
  warnings: [],
};

async function mcpToolCall(
  mcpPost: (req: Request) => Promise<Response>,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const req = new Request(`${ORIGIN}/api/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  const res = await mcpPost(req);
  const json = await res.json();
  return { status: res.status, json, retryAfter: res.headers.get("Retry-After") };
}

async function main() {
  const projects = await import("../convex/projects");
  const approvals = await import("../convex/approvals");
  const agentTokens = await import("../convex/agentTokens");
  const oauth = await import("../convex/oauth");
  const users = await import("../convex/users");
  const embedSessions = await import("../convex/embedSessions");
  const designMemory = await import("../convex/designMemory");
  const designState = await import("../convex/designState");
  const generationRuns = await import("../convex/generationRuns");

  const db = new FakeConvex();
  installCountingConvexBridge(db, {
    projects,
    approvals,
    agentTokens,
    oauth,
    users,
    embedSessions,
    designMemory,
    designState,
    generationRuns,
  });

  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");
  const aliceProjectId = alice.projectId as Id<"projects">;
  db.as(alice.userId);
  const aliceSecondProjectId = (await db.run(projects.upsertBySlug, {
    slug: "alice-second",
    name: "Alice Second",
  })) as Id<"projects">;

  await db.run(projects.saveCanvas, {
    projectId: alice.projectId,
    ...wireCanvas(sampleCanvas(56)),
  });

  const {
    attachInProcessPreAuthContext,
    authorizeAgentProjectAccess,
    authorizeAgentRequest,
    getInProcessPreAuthContext,
    resetTokenTouchCacheForTesting,
  } = await import("../lib/agent/agent-api-auth");
  const { resetProjectSlugCacheForTesting } = await import("../lib/agent/canvas-url");
  const { dispatchStudioAgentRoute } = await import(
    "../lib/agent/mcp-inprocess-dispatch"
  );
  const {
    agentAssertProjectAccess,
    agentLoadCanvas,
    agentSaveCanvas,
    rememberRevision,
    resetRememberedRevisionsForTesting,
  } = await import("../lib/agent/convex-agent-client");
  const {
    extractEffectiveReferenceHints,
    loadEffectiveAgentDesignState,
  } = await import("../lib/agent/effective-design-state");
  const { POST: mcpPost } = await import("../app/api/mcp/route");
  const { POST: canvasPost } = await import("../app/api/agent/canvas/route");
  const { POST: claudePanelPost } = await import("../app/api/claude-panel/route");

  // Seed an unscoped PAT and a project-bound PAT for Alice via the real mutation
  db.as(alice.userId);
  const { token: pat } = await db.run(agentTokens.create, { name: "proof-pat" });
  const { token: boundPat } = await db.run(agentTokens.create, {
    name: "proof-bound-pat",
    projectId: alice.projectId,
  });

  // ── 1. Unforgeable in-process pre-auth & rate-limit propagation ───────────
  {
    resetRememberedRevisionsForTesting();
    resetProjectSlugCacheForTesting();
    resetTokenTouchCacheForTesting();
    resetCallLog();

    // 1a. MCP get_canvas resolves PAT ONCE via read-only query, skips duplicate 1200/hr read limit,
    // seeds slug from assertProjectAccess (0 listForUserAgent scans), and omits raw canvasState.
    const res = await mcpToolCall(mcpPost, pat, "get_canvas", {
      projectId: alice.projectId,
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.result?.isError, undefined, JSON.stringify(res.json));
    assert.equal(
      countCalls("agentTokens:resolveReadOnly"),
      1,
      "MCP -> in-process /api/agent/canvas must resolve PAT only ONCE via read-only query",
    );
    const rateLimitNamespaces = callLog
      .filter((c) => c.name === "providerSecurity:consumeServerRoute")
      .map((c) => c.args.namespace);
    assert.deepEqual(
      rateLimitNamespaces,
      ["mcp"],
      "agent-canvas-read (1200/hr) covered by outer mcp (1200/hr) -> no duplicate rate-limit mutation",
    );
    assert.equal(
      countCalls("projects:listForUserAgent"),
      0,
      "assertProjectAccessForUserAgent returns slug -> 0 cold-start project-list scans",
    );
    assert.equal(
      countCalls(/^projects:ensureCanvasSnapshot/),
      0,
      "revision 1 already snapshotted in doc metadata -> 0 ensureCanvasSnapshot mutations",
    );
    const canvasPayload = JSON.parse(res.json.result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
    assert.equal("canvasState" in canvasPayload, false, "get_canvas omits raw canvasState by default");

    // 1a-write. MCP write_canvas preserves stricter route-specific agent-canvas-write (360/hr) rate limit
    resetCallLog();
    const writeRes = await mcpToolCall(mcpPost, pat, "write_canvas", {
      projectId: aliceSecondProjectId,
      operations: [{ type: "add_code_item", name: "Snippet", language: "tsx", content: "export const x = 1;" }],
    });
    assert.equal(writeRes.status, 200);
    assert.equal(writeRes.json.result?.isError, undefined, JSON.stringify(writeRes.json));
    assert.equal(
      countCalls("agentTokens:resolveReadOnly"),
      1,
      "write_canvas resolves PAT ONCE via read-only query",
    );
    assert.equal(
      countCalls("agentTokens:resolve"),
      0,
      "subsequent PAT auth within 60s triggers 0 resolve mutations",
    );
    const writeRateNamespaces = callLog
      .filter((c) => c.name === "providerSecurity:consumeServerRoute")
      .map((c) => c.args.namespace);
    assert.ok(writeRateNamespaces.includes("mcp"), "outer mcp rate limit ran on write");
    assert.ok(
      writeRateNamespaces.includes("agent-canvas-write"),
      "stricter route-specific agent-canvas-write (360/hr) rate limit must be preserved",
    );

    // 1a-counter. Parallel calls can collide on the counter. The call goes on once it is counted, and
    // if it never is, the agent hears when to try again.
    simulateCounterConflicts = 2;
    const countedLate = await mcpToolCall(mcpPost, pat, "get_canvas", { projectId: aliceSecondProjectId });
    assert.equal(countedLate.status, 200);
    assert.equal(countedLate.json.result?.isError, undefined, JSON.stringify(countedLate.json));
    simulateCounterConflicts = Infinity;
    const logError = console.error;
    console.error = () => {};
    const uncounted = await mcpToolCall(mcpPost, pat, "get_canvas", { projectId: aliceSecondProjectId }).finally(() => {
      console.error = logError;
      simulateCounterConflicts = 0;
    });
    assert.equal(uncounted.status, 503);
    assert.ok(Number(uncounted.retryAfter) > 0);
    assert.match(uncounted.json.error, /try again/i);

    // 1b. MCP get_run (/api/agent/runs/[id], 1200/hr) resolves PAT ONCE AND skips duplicate 1200/hr rate limit
    db.as(alice.userId);
    const realRunId = await db.run(generationRuns.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "Hero" },
      inputHash: "h-proof",
      stepKeys: ["brief"],
    });
    const externalRunId = "run_proof_001";
    runIdAliases.set(externalRunId, String(realRunId));
    resetCallLog();
    const runRes = await mcpToolCall(mcpPost, pat, "get_run", { runId: externalRunId });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.json.result?.isError, undefined, JSON.stringify(runRes.json));
    assert.equal(countCalls("agentTokens:resolveReadOnly"), 1, "get_run resolves PAT only ONCE");
    assert.equal(countCalls("agentTokens:resolve"), 0, "get_run triggers 0 PAT resolve mutations within 60s");
    const runRateNamespaces = callLog
      .filter((c) => c.name === "providerSecurity:consumeServerRoute")
      .map((c) => c.args.namespace);
    assert.deepEqual(
      runRateNamespaces,
      ["mcp"],
      "agent-runs (1200/hr) covered by outer mcp (1200/hr) -> no duplicate rate-limit mutation",
    );

    // 1b-batch. JSON-RPC batch on POST /api/mcp consumes outer rate-limit coverage at most ONCE
    resetCallLog();
    const batchReq = new Request(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${pat}`,
      },
      body: JSON.stringify([
        {
          jsonrpc: "2.0",
          id: 101,
          method: "tools/call",
          params: { name: "get_run", arguments: { runId: externalRunId } },
        },
        {
          jsonrpc: "2.0",
          id: 102,
          method: "tools/call",
          params: { name: "get_run", arguments: { runId: externalRunId } },
        },
        {
          jsonrpc: "2.0",
          id: 103,
          method: "tools/call",
          params: { name: "get_run", arguments: { runId: externalRunId } },
        },
      ]),
    });
    const batchRes = await mcpPost(batchReq);
    assert.equal(batchRes.status, 200, "batched MCP POST succeeds");
    const batchRateNamespaces = callLog
      .filter((c) => c.name === "providerSecurity:consumeServerRoute")
      .map((c) => c.args.namespace);
    assert.equal(
      batchRateNamespaces.filter((n) => n === "mcp").length,
      1,
      "outer mcp rate limit ran once",
    );
    assert.equal(
      batchRateNamespaces.filter((n) => n === "agent-runs").length,
      2,
      "2nd and 3rd batched get_run dispatches MUST hit agent-runs rate limit (no 100x batch amplification)",
    );

    // 1c. External HTTP request with forged headers CANNOT bypass auth
    resetCallLog();
    const forgedReq = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-studio-os-preauth": "true",
        "x-studio-os-verified-user": alice.userId,
        "x-forwarded-user": alice.userId,
      },
      body: JSON.stringify({ action: "get", projectId: alice.projectId }),
    });
    const forgedRes = await canvasPost(forgedReq);
    assert.equal(forgedRes.status, 401, "forged headers without valid Bearer token must return 401");

    const forgedBadBearer = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer sos_pat_forged_invalid_token",
        "x-studio-os-preauth": "1",
      },
      body: JSON.stringify({ action: "get", projectId: alice.projectId }),
    });
    const forgedBadRes = await canvasPost(forgedBadBearer);
    assert.equal(forgedBadRes.status, 401, "invalid PAT with forged headers must return 401");

    // 1d. Credential mismatch & expired pre-auth are rejected by getInProcessPreAuthContext
    const expiredReq = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: { Authorization: `Bearer ${pat}` },
    });
    attachInProcessPreAuthContext(expiredReq, {
      auth: {
        ok: true,
        userId: alice.userId,
        actingUserId: alice.userId,
        devBypass: false,
        bearerToken: pat,
        serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET,
        expiresAt: Date.now() - 1000,
      },
    });
    assert.equal(
      getInProcessPreAuthContext(expiredReq),
      null,
      "expired OAuth/pre-auth context must not be reused",
    );

    // Expired JWT exp claim rejected
    const expiredJwtPayload = Buffer.from(
      JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 }),
    ).toString("base64url");
    const expiredJwt = `eyJhbGciOiJSUzI1NiJ9.${expiredJwtPayload}.sig`;
    const expiredJwtReq = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: { Authorization: `Bearer ${expiredJwt}` },
    });
    attachInProcessPreAuthContext(expiredJwtReq, {
      auth: {
        ok: true,
        userId: alice.userId,
        actingUserId: alice.userId,
        devBypass: false,
        bearerToken: expiredJwt,
      },
    });
    assert.equal(
      getInProcessPreAuthContext(expiredJwtReq),
      null,
      "expired JWT exp claim must invalidate cached pre-auth",
    );

    // Mismatched bearer token rejected
    const mismatchedReq = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: { Authorization: "Bearer different-token" },
    });
    attachInProcessPreAuthContext(mismatchedReq, {
      auth: {
        ok: true,
        userId: alice.userId,
        actingUserId: alice.userId,
        devBypass: false,
        bearerToken: pat,
        serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET,
      },
    });
    assert.equal(
      getInProcessPreAuthContext(mismatchedReq),
      null,
      "mismatched Authorization header must invalidate cached pre-auth",
    );

    // 1e. boundProjectId & verifiedProjectIds enforcement across in-process dispatch
    resetCallLog();
    const crossBoundRes = await mcpToolCall(mcpPost, boundPat, "get_canvas", {
      projectId: aliceSecondProjectId,
    });
    assert.equal(crossBoundRes.status, 200);
    assert.equal(
      crossBoundRes.json.result?.isError,
      true,
      "project-bound PAT must still reject another project via in-process dispatch",
    );
    assert.match(
      JSON.stringify(crossBoundRes.json.result),
      /scoped to a different project/i,
    );

    // verifiedProjectIds skips redundant ownership check ONLY for already-verified projectId
    const sharedCtx = {
      auth: {
        ok: true as const,
        userId: alice.userId,
        actingUserId: alice.userId,
        devBypass: false,
        bearerToken: pat,
        serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET,
      },
      verifiedProjectIds: new Set<string>([alice.projectId]),
    };
    resetCallLog();
    const resVerified = await dispatchStudioAgentRoute(
      ORIGIN,
      "/api/agent/canvas",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pat}`,
        },
        body: JSON.stringify({ action: "get", projectId: alice.projectId }),
      },
      undefined,
      sharedCtx,
    );
    assert.equal(resVerified.status, 200);
    assert.equal(countCalls("agentTokens:resolve"), 0, "in-process pre-auth skips PAT resolve");
    assert.equal(
      countCalls("projects:assertProjectAccessForUserAgent"),
      0,
      "pre-verified projectId skips redundant ownership query",
    );

    // Different projectId (Bob's project) MUST still check ownership and reject with 403!
    resetCallLog();
    const resOther = await dispatchStudioAgentRoute(
      ORIGIN,
      "/api/agent/canvas",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pat}`,
        },
        body: JSON.stringify({ action: "get", projectId: bob.projectId }),
      },
      undefined,
      sharedCtx,
    );
    assert.equal(resOther.status, 403, "unverified other-owner project MUST still return 403");
    assert.equal(
      countCalls("projects:assertProjectAccessForUserAgent"),
      1,
      "unverified projectId runs live ownership check",
    );
    assert.equal(
      sharedCtx.verifiedProjectIds.has(bob.projectId),
      false,
      "denied projectId is never added to verifiedProjectIds",
    );

    // 1f. POST /api/claude-panel stays strictly Convex-JWT-only (rejects PAT, OAuth token, service secret)
    const claudePanelBody = JSON.stringify({
      projectId: alice.projectId,
      messages: [{ role: "user", content: "Hello" }],
    });
    resetCallLog();
    const patClaudeRes = await claudePanelPost(
      new NextRequest(`${ORIGIN}/api/claude-panel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pat}`,
        },
        body: claudePanelBody,
      }),
    );
    assert.equal(patClaudeRes.status, 401, "PAT must be rejected with 401 on /api/claude-panel");
    assert.equal(
      countCalls("agentTokens:resolve"),
      0,
      "PAT rejected before calling Convex agentTokens:resolve on /api/claude-panel",
    );

    resetCallLog();
    const oauthClaudeRes = await claudePanelPost(
      new NextRequest(`${ORIGIN}/api/claude-panel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer soso_fake_oauth_access_token_123456",
        },
        body: claudePanelBody,
      }),
    );
    assert.equal(
      oauthClaudeRes.status,
      401,
      "OAuth token must be rejected with 401 on /api/claude-panel",
    );
    assert.equal(
      countCalls("oauth:resolveAccessToken"),
      0,
      "OAuth token rejected before calling Convex oauth:resolveAccessToken on /api/claude-panel",
    );

    resetCallLog();
    const secretClaudeRes = await claudePanelPost(
      new NextRequest(`${ORIGIN}/api/claude-panel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-studio-os-service-secret": process.env.CONVEX_INTERNAL_API_SECRET!,
        },
        body: claudePanelBody,
      }),
    );
    assert.equal(
      secretClaudeRes.status,
      401,
      "service secret must be rejected with 401 on /api/claude-panel",
    );
    assert.equal(callLog.length, 0, "service secret rejected with 0 Convex calls");

    // 1g. guardRequest({ requireAuth: true }) stays Convex-JWT-only even with an in-process context
    const { guardRequest } = await import("../lib/security/api-guard");
    const patGuardedReq = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: { Authorization: `Bearer ${pat}` },
    });
    attachInProcessPreAuthContext(patGuardedReq, {
      auth: {
        ok: true,
        userId: alice.userId,
        actingUserId: alice.userId,
        devBypass: false,
        bearerToken: pat,
        serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET,
      },
    });
    const patGuardRes = await guardRequest(patGuardedReq, { requireAuth: true });
    assert.equal(
      patGuardRes.ok,
      false,
      "guardRequest(requireAuth:true) must NOT accept PAT/OAuth in-process context with serviceSecret",
    );
    if (!patGuardRes.ok) assert.equal(patGuardRes.response.status, 401);

    resetCallLog();
    const jwtGuardedReq = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: { Authorization: `Bearer ${alice.userId}` },
    });
    attachInProcessPreAuthContext(jwtGuardedReq, {
      auth: {
        ok: true,
        userId: alice.userId,
        actingUserId: alice.userId,
        devBypass: false,
        bearerToken: alice.userId,
      },
    });
    const jwtGuardRes = await guardRequest(jwtGuardedReq, { requireAuth: true });
    assert.equal(jwtGuardRes.ok, true, "guardRequest(requireAuth:true) accepts verified JWT in-process context");
    if (jwtGuardRes.ok) assert.equal(jwtGuardRes.userId, alice.userId);
    assert.equal(callLog.length, 0, "verified JWT in-process context skips duplicate users:current call");

    console.log(
      "[proof:mcp-roundtrips] 1. unforgeable WeakMap pre-auth, rate-limit preservation & project scope verified",
    );
  }

  // ── 2. Lightweight projects:assertProjectAccess + pre-deploy skew fallback ─
  {
    const jwtReq = new NextRequest(`${ORIGIN}/api/agent/canvas`, {
      method: "POST",
      headers: { Authorization: `Bearer ${alice.userId}` },
    });

    // 2a. Deployed Convex uses assertProjectAccess (0 loadCanvas calls!)
    resetCallLog();
    const jwtPreAuth = await authorizeAgentRequest(jwtReq);
    assert.equal(jwtPreAuth.ok, true);
    const jwtAccess = await authorizeAgentProjectAccess(jwtReq, alice.projectId, jwtPreAuth);
    assert.equal(jwtAccess.ok, true);
    assert.equal(
      countCalls("projects:assertProjectAccess"),
      1,
      "JWT project access uses lightweight projects:assertProjectAccess",
    );
    assert.equal(
      countCalls("projects:loadCanvas"),
      0,
      "JWT project access must NOT download full projects:loadCanvas payload",
    );

    resetCallLog();
    await agentAssertProjectAccess({ bearerToken: alice.userId }, aliceProjectId);
    assert.equal(countCalls("projects:assertProjectAccess"), 1);
    assert.equal(countCalls("projects:loadCanvas"), 0);

    // 2b. Application-level PROJECT_FORBIDDEN must NOT fall back to loadCanvas
    resetCallLog();
    const deniedAccess = await authorizeAgentProjectAccess(jwtReq, bob.projectId, jwtPreAuth);
    assert.equal(deniedAccess.ok, false);
    if (!deniedAccess.ok) assert.equal(deniedAccess.status, 403);
    assert.equal(countCalls("projects:assertProjectAccess"), 1);
    assert.equal(
      countCalls("projects:loadCanvas"),
      0,
      "PROJECT_FORBIDDEN must NOT trigger loadCanvas fallback",
    );

    // 2c. Pre-deploy Convex skew (missing projects:assertProjectAccess) falls back cleanly to loadCanvas
    simulateMissingAssertProjectAccess = true;
    try {
      resetCallLog();
      const skewAccess = await authorizeAgentProjectAccess(jwtReq, alice.projectId, jwtPreAuth);
      assert.equal(skewAccess.ok, true, "pre-deploy skew falls back cleanly to loadCanvas");
      assert.equal(countCalls("projects:assertProjectAccess"), 1);
      assert.equal(countCalls("projects:loadCanvas"), 1);

      resetCallLog();
      await agentAssertProjectAccess({ bearerToken: alice.userId }, aliceProjectId);
      assert.equal(countCalls("projects:assertProjectAccess"), 1);
      assert.equal(countCalls("projects:loadCanvas"), 1);

      // Still denies Bob's project under skew fallback
      resetCallLog();
      const skewDenied = await authorizeAgentProjectAccess(jwtReq, bob.projectId, jwtPreAuth);
      assert.equal(skewDenied.ok, false);
      if (!skewDenied.ok) assert.equal(skewDenied.status, 403);
    } finally {
      simulateMissingAssertProjectAccess = false;
    }
    console.log(
      "[proof:mcp-roundtrips] 2. lightweight projects:assertProjectAccess & pre-deploy skew fallback verified",
    );
  }

  // ── 3. rememberRevision deduplication & get_canvas_changes exactness ──────
  {
    resetRememberedRevisionsForTesting();
    const userAgentAuth = {
      actingUserId: alice.userId,
      serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET!,
    };

    // 3a. Revision 1 already has lastSnapshotRevision === 1 -> 0 ensureCanvasSnapshot mutations
    resetCallLog();
    const doc1 = await agentLoadCanvas(userAgentAuth, aliceProjectId);
    assert.equal(doc1?.revision, 1);
    await rememberRevision(userAgentAuth, aliceProjectId, doc1?.revision, doc1);
    assert.equal(
      countCalls("projects:ensureCanvasSnapshotForUserAgent"),
      0,
      "revision already in doc.lastSnapshotRevision issues 0 mutations",
    );

    // 3b. Designer edit -> revision 2 (no snapshot yet: lastSnapshotRevision is still 1)
    db.as(alice.userId);
    const designerSave = await db.run(projects.saveCanvas, {
      projectId: alice.projectId,
      ...wireCanvas(sampleCanvas(64)),
      expectedRevision: 1,
    });
    assert.equal(designerSave.revision, 2);

    resetCallLog();
    const doc2 = await agentLoadCanvas(userAgentAuth, aliceProjectId);
    assert.equal(doc2?.revision, 2);
    assert.equal(doc2?.lastSnapshotRevision, 1);

    // Concurrent + sequential reads at revision 2 -> EXACTLY 1 ensureCanvasSnapshot mutation
    await Promise.all([
      rememberRevision(userAgentAuth, aliceProjectId, doc2?.revision, doc2),
      rememberRevision(userAgentAuth, aliceProjectId, doc2?.revision, doc2),
      rememberRevision(userAgentAuth, aliceProjectId, doc2?.revision, doc2),
    ]);
    await rememberRevision(userAgentAuth, aliceProjectId, doc2?.revision, doc2);
    await rememberRevision(userAgentAuth, aliceProjectId, doc2?.revision);
    assert.equal(
      countCalls("projects:ensureCanvasSnapshotForUserAgent"),
      1,
      "concurrent + repeated reads at unsnapshotted rev 2 issue only 1 ensureCanvasSnapshot mutation",
    );

    // Exact snapshot for revision 2 exists in canvasSnapshots for get_canvas_changes!
    const snap2 = await db.run(projects.loadCanvasSnapshotForUserAgent, {
      projectId: alice.projectId,
      revision: 2,
      actingUserId: alice.userId,
      serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET!,
    });
    assert.equal(
      snap2?.revision,
      2,
      "exact snapshot at revision 2 exists for get_canvas_changes(sinceRevision: 2)",
    );

    // 3c. Agent write -> revision 3 (always snapshotted by persistCanvasState) -> 0 rememberRevision mutations
    resetCallLog();
    const agentSave = await agentSaveCanvas(userAgentAuth, {
      projectId: aliceProjectId,
      state: prepareCanvasDocumentSave(sampleCanvas(72)).state,
      expectedRevision: 2,
      schemaVersion: 4,
    });
    assert.equal(agentSave.revision, 3);
    assert.equal(agentSave.unchanged, false);
    await rememberRevision(userAgentAuth, aliceProjectId, agentSave.revision);
    assert.equal(
      countCalls("projects:ensureCanvasSnapshotForUserAgent"),
      0,
      "agentSaveCanvas (!unchanged) marks revision recorded -> 0 ensureCanvasSnapshot mutations",
    );

    // 3d. Transient failure or moved-on revision does NOT poison the cache
    resetRememberedRevisionsForTesting();
    let ensureAttempts = 0;
    const flakyEnsure = async () => {
      ensureAttempts += 1;
      if (ensureAttempts === 1) throw new Error("transient network error");
      if (ensureAttempts === 2) return { revision: 99, created: false }; // moved-on
      return { revision: 50, created: true };
    };
    await rememberRevision(userAgentAuth, aliceProjectId, 50, null, flakyEnsure);
    assert.equal(ensureAttempts, 1);
    await rememberRevision(userAgentAuth, aliceProjectId, 50, null, flakyEnsure);
    assert.equal(ensureAttempts, 2, "failed attempt was NOT cached");
    await rememberRevision(userAgentAuth, aliceProjectId, 50, null, flakyEnsure);
    assert.equal(ensureAttempts, 3, "moved-on revision was NOT cached as recorded");
    await rememberRevision(userAgentAuth, aliceProjectId, 50, null, flakyEnsure);
    assert.equal(ensureAttempts, 3, "confirmed revision IS cached on subsequent reads");

    // 3e. Concurrent caller failure does NOT swallow error for a valid concurrent owner caller
    resetRememberedRevisionsForTesting();
    const viewerAuth = {
      actingUserId: bob.userId,
      serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET!,
    };
    const concurrentCallers: string[] = [];
    let releaseViewerFailure!: () => void;
    const viewerGate = new Promise<void>((resolve) => {
      releaseViewerFailure = resolve;
    });
    const concurrentEnsure: typeof import("../lib/agent/convex-agent-client").agentEnsureCanvasSnapshot =
      async (authArg, _pid, rev) => {
        concurrentCallers.push(authArg.actingUserId ?? "unknown");
        if (authArg.actingUserId === bob.userId) {
          await viewerGate;
          throw new Error("PROJECT_FORBIDDEN");
        }
        return { revision: rev, created: true };
      };

    const viewerPromise = rememberRevision(viewerAuth, aliceProjectId, 60, null, concurrentEnsure);
    const ownerPromise1 = rememberRevision(userAgentAuth, aliceProjectId, 60, null, concurrentEnsure);
    const ownerPromise2 = rememberRevision(userAgentAuth, aliceProjectId, 60, null, concurrentEnsure);
    releaseViewerFailure();
    await Promise.all([viewerPromise, ownerPromise1, ownerPromise2]);
    assert.deepEqual(
      concurrentCallers,
      [bob.userId, alice.userId],
      "when first in-flight caller fails, waiting owner retries once (coalesced across concurrent owners)",
    );
    // Subsequent call at rev 60 hits cache -> 0 new calls
    await rememberRevision(userAgentAuth, aliceProjectId, 60, null, concurrentEnsure);
    assert.equal(
      concurrentCallers.length,
      2,
      "owner retry caches revision 60 so subsequent reads issue 0 mutations",
    );
    console.log(
      "[proof:mcp-roundtrips] 3. rememberRevision metadata/cache/in-flight dedupe & get_canvas_changes exactness verified",
    );
  }

  // ── 4. loadEffectiveAgentDesignState collapses 3 Design Memory queries -> 1 ─
  {
    const userAgentAuth = {
      actingUserId: alice.userId,
      serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET!,
    };

    db.as(alice.userId);
    // Save taste profile + tokens via designState.save (writes tasteLayers + default tokenSet)
    await db.run(designState.save, {
      projectId: alice.projectId,
      tasteProfile: sampleTaste,
      designTokens: {
        colors: { background: "#FAFAF8", surface: "#FFFFFF", text: "#1A1A1A", accent: "#4B57DB" },
        typography: { headingFont: "Georgia", bodyFont: "Arial" },
      },
    });

    // Save a project-scoped preference on project 1 AND a cross-project user-scoped preference on project 2
    const p1 = await db.run(designMemory.proposePreference, {
      projectId: alice.projectId,
      dimension: "radius",
      rule: "Use crisp 4px corners",
      value: 4,
      scope: { level: "project", targetId: alice.projectId },
      eventIds: ["e1"],
      confidence: 0.9,
      origin: "human-edit",
    });
    await db.run(designMemory.setPreferenceStatus, {
      projectId: alice.projectId,
      preferenceId: p1.preferenceId,
      status: "accepted",
    });

    const pUserOther = await db.run(designMemory.proposePreference, {
      projectId: aliceSecondProjectId,
      dimension: "density",
      rule: "Prefer airy spacing across all projects",
      value: "spacious",
      scope: { level: "user" },
      eventIds: ["e2"],
      confidence: 0.95,
      origin: "human-edit",
    });
    await db.run(designMemory.setPreferenceStatus, {
      projectId: aliceSecondProjectId,
      preferenceId: pUserOther.preferenceId,
      status: "accepted",
    });

    // Save a legacy brief (no .directives) + cached referenceAnalysis to verify PR #150 Bug #20 hints parity
    const makeSwatch = (hex: string, area: number, role: "background" | "text" | "accent") => ({
      hex,
      oklab: rgbToOklab(...hexToRgb(hex)),
      area,
      role,
    });
    const refUrl = "https://cdn.example.com/ref-warm-accent.png";
    const refHash = createHash("sha256").update(refUrl).digest("hex");
    await db.run(designMemory.saveReferenceAnalysis, {
      projectId: alice.projectId,
      assetHash: refHash,
      analyzerVersion: ANALYZER_VERSION,
      measured: {
        palette: {
          swatches: [
            makeSwatch("#F6F1E7", 0.62, "background"),
            makeSwatch("#161614", 0.24, "text"),
            makeSwatch("#C84B31", 0.14, "accent"),
          ],
          sampleCount: 9216,
          confidence: 0.92,
        },
      },
      perceived: {
        assetId: refHash,
        composition: { referenceType: "editorial", density: "sparse" },
        qualities: [],
        mode: "light",
        confidence: 0.92,
      },
      confidence: 0.92,
    });
    await db.run(designMemory.saveBrief, {
      projectId: alice.projectId,
      brief: {
        goal: "Warm editorial landing page",
        outputType: "marketing-site",
        outputTypeConfidence: 0.9,
        references: [
          {
            assetId: "ref-item-1",
            weight: "primary",
            roles: ["color"],
            roleSource: "explicit",
          },
        ],
        constraints: [],
        conflicts: [],
        questions: [],
      },
    });

    const canvasItems: CanvasItem[] = [
      {
        id: "ref-item-1",
        kind: "reference",
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        zIndex: 1,
        locked: false,
        imageUrl: refUrl,
      },
    ];
    const refHints = extractEffectiveReferenceHints(canvasItems);

    // 4a. Deployed snapshot -> EXACTLY 1 Convex query!
    resetCallLog();
    const collapsed = await loadEffectiveAgentDesignState({
      auth: userAgentAuth,
      projectId: alice.projectId,
      references: refHints,
    });
    assert.equal(
      callLog.length,
      1,
      `expected exactly 1 Convex query, got ${callLog.length}: ${callLog.map((c) => c.name).join(", ")}`,
    );
    assert.equal(callLog[0]?.name, "designMemory:getSnapshotForUserAgent");
    assert.equal(countCalls(/^designState:/), 0, "0 designState.get queries");
    assert.equal(countCalls(/^designMemory:listPreferences/), 0, "0 listPreferences queries");

    const collapsedTargets = tasteTargets(collapsed.effectiveTaste!, {
      layered: collapsed.layeredTaste,
    }).targets;
    assert.ok(
      collapsedTargets.palette.includes("#c84b31"),
      "Bug #20 extractEffectiveReferenceHints measured accent #c84b31 preserved",
    );
    assert.ok(
      collapsed.layeredTaste?.learned.some((entry) => entry.id === p1.preferenceId),
      "project-scoped accepted preference applied",
    );
    assert.ok(
      collapsed.layeredTaste?.learned.some((entry) => entry.id === pUserOther.preferenceId),
      "cross-project user-scoped accepted preference applied from getSnapshot.userPreferences",
    );

    // 4b. Pre-deploy Convex skew (old getSnapshot without userPreferences/legacyDesignState)
    simulatePreDeploySnapshot = true;
    try {
      resetCallLog();
      const skewResult = await loadEffectiveAgentDesignState({
        auth: userAgentAuth,
        projectId: alice.projectId,
        references: refHints,
      });
      assert.equal(
        countCalls("designMemory:getSnapshotForUserAgent"),
        1,
        "calls getSnapshot",
      );
      assert.equal(
        countCalls("designState:getForUserAgent"),
        0,
        "derives design state from snapshot.tasteLayers/tokenSets even BEFORE Convex deploy",
      );
      assert.equal(
        countCalls("designMemory:listPreferencesForUserAgent"),
        1,
        "falls back to listPreferences for userPreferences when pre-deploy snapshot omits userPreferences",
      );
      assert.deepEqual(
        skewResult.effectiveTaste,
        collapsed.effectiveTaste,
        "pre-deploy skew produces identical effectiveTaste",
      );
      assert.deepEqual(
        skewResult.effectiveTokens,
        collapsed.effectiveTokens,
        "pre-deploy skew produces identical effectiveTokens",
      );
      assert.deepEqual(
        skewResult.layeredTaste,
        collapsed.layeredTaste,
        "pre-deploy skew produces identical layeredTaste",
      );
    } finally {
      simulatePreDeploySnapshot = false;
    }

    // 4c. Unmigrated 0.4 projectDesignState row resolved in 1 query via snapshot.legacyDesignState
    const carol = seedOwner(db, "carol");
    db.insertRaw("projectDesignState", {
      ownerId: carol.userId,
      projectId: carol.projectId,
      tasteProfile: sampleTaste,
      designTokens: {
        colors: { background: "#FAFAF8", surface: "#FFFFFF", text: "#1A1A1A", accent: "#4B57DB" },
        typography: { headingFont: "Georgia", bodyFont: "Arial" },
      },
      tasteUpdatedAt: 100,
      tokensUpdatedAt: 100,
      createdAt: 100,
      updatedAt: 100,
    });
    resetCallLog();
    const legacyEffective = await loadEffectiveAgentDesignState({
      auth: {
        actingUserId: carol.userId,
        serviceSecret: process.env.CONVEX_INTERNAL_API_SECRET!,
      },
      projectId: carol.projectId,
    });
    assert.equal(callLog.length, 1, "unmigrated 0.4 row resolves in 1 getSnapshot query");
    assert.equal(legacyEffective.design.source.tasteProfile, "project");
    assert.equal(legacyEffective.effectiveTaste?.summary, sampleTaste.summary);

    // 4d. Non-owner viewer on shared project gets userPreferences: [] (zero cross-project leak!)
    await db.ctx().db.patch(alice.projectId, { visibility: "shared" });
    db.as(bob.userId);
    const bobSnap = (await db.run(designMemory.getSnapshot, {
      projectId: alice.projectId,
    })) as DesignMemorySnapshot;
    assert.deepEqual(
      bobSnap.userPreferences,
      [],
      "non-owner getSnapshot must never leak owner's cross-project userPreferences",
    );
    assert.ok(
      !bobSnap.preferences.some((p) => p.scope?.level === "user"),
      "non-owner getSnapshot must never leak user-scoped preferences",
    );

    // 4e. Pre-deploy/custom snapshot without userPreferences preserves snapshot.preferences if listPreferences fails
    const fallbackPref = {
      id: "pref-fallback-1",
      ownerId: alice.userId,
      projectId: alice.projectId,
      dimension: "radius",
      rule: "Preserve snapshot preference on fallback failure",
      value: 6,
      scope: { level: "project" as const, targetId: alice.projectId },
      evidence: { eventIds: ["e1"], count: 1 },
      confidence: 0.9,
      status: "accepted" as const,
      origin: "human-edit" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    const preservedOnErr = await loadEffectiveAgentDesignState({
      // Deliberately invalid auth so fallback listPreferences fails
      auth: { bearerToken: null, serviceSecret: null },
      projectId: alice.projectId,
      loadSnapshot: async () => ({
        projectId: alice.projectId,
        tasteLayers: [],
        tokenSets: [],
        brief: null,
        preferences: [fallbackPref],
        legacyDesignState: null,
      }),
    });
    assert.ok(
      preservedOnErr.layeredTaste?.learned.some((entry) => entry.id === "pref-fallback-1"),
      "fallback listPreferences failure must preserve already-loaded snapshot.preferences",
    );

    console.log(
      "[proof:mcp-roundtrips] 4. Design Memory 3->1 query collapse, Bug #20 parity, pre-deploy skew & isolation verified",
    );
  }

  // ── 5. P2 Audit Fixes: Bug #22 (get_run lock), Bug #28 (get_code fields), Bug #29 (JWT before devBypass) ──
  {
    const { GET: getRunRoute, POST: postRunRoute } = await import("../app/api/agent/runs/[id]/route");
    const { POST: canvasRoute } = await import("../app/api/agent/canvas/route");
    const { connectStudioTools } = await import("../lib/claude-panel/inprocess-tools");
    const { createInProcessMcpDispatch } = await import("../lib/agent/mcp-inprocess-dispatch");

    // 5a. Bug #22 — Cross-project run owned by the SAME user (Alice project 2) must be denied when locked to Alice project 1.
    const aliceProject2Id = db.insertRaw("projects", {
      ownerId: alice.userId,
      name: "Alice Second Project",
      slug: "alice-second-project",
      color: "#111111",
      visibility: "private",
      status: "active",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.as(alice.userId);
    const aliceProj1RealRunId = await db.run<string>(generationRuns.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "Proj 1 run" },
    });
    const aliceProj2RealRunId = await db.run<string>(generationRuns.create, {
      projectId: aliceProject2Id,
      kind: "screen",
      input: { prompt: "Proj 2 secret run" },
    });
    db.as(null);
    const aliceProj1RunId = "run_alice_proj1_p2";
    const aliceProj2RunId = "run_alice_proj2_p2";
    runIdAliases.set(aliceProj1RunId, String(aliceProj1RealRunId));
    runIdAliases.set(aliceProj2RunId, String(aliceProj2RealRunId));

    // Direct GET /api/agent/runs/:id?projectId=proj1 for a proj2 run returns 403
    const crossGetRes = await getRunRoute(
      new NextRequest(`${ORIGIN}/api/agent/runs/${aliceProj2RunId}?projectId=${alice.projectId}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${alice.userId}` },
      }),
      { params: Promise.resolve({ id: aliceProj2RunId }) },
    );
    assert.equal(crossGetRes.status, 403, "GET /api/agent/runs/:id rejects cross-project query projectId");

    // Direct POST /api/agent/runs/:id with body { projectId: proj1 } for a proj2 run returns 403
    const crossPostRes = await postRunRoute(
      new NextRequest(`${ORIGIN}/api/agent/runs/${aliceProj2RunId}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${alice.userId}`,
        },
        body: JSON.stringify({ projectId: alice.projectId }),
      }),
      { params: Promise.resolve({ id: aliceProj2RunId }) },
    );
    assert.equal(crossPostRes.status, 403, "POST /api/agent/runs/:id rejects cross-project body projectId");

    // Duplicate conflicting projectId query params return 400
    const dupQueryRes = await getRunRoute(
      new NextRequest(
        `${ORIGIN}/api/agent/runs/${aliceProj1RunId}?projectId=${alice.projectId}&projectId=${aliceProject2Id}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${alice.userId}` },
        },
      ),
      { params: Promise.resolve({ id: aliceProj1RunId }) },
    );
    assert.equal(dupQueryRes.status, 400, "GET /api/agent/runs/:id rejects conflicting duplicate projectId query params");

    // Non-object JSON body on POST returns 400
    const nonObjectPostRes = await postRunRoute(
      new NextRequest(`${ORIGIN}/api/agent/runs/${aliceProj1RunId}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${alice.userId}`,
        },
        body: JSON.stringify(["not-an-object"]),
      }),
      { params: Promise.resolve({ id: aliceProj1RunId }) },
    );
    assert.equal(nonObjectPostRes.status, 400, "POST /api/agent/runs/:id rejects non-object JSON body");

    // Claude Panel in-process tools locked to alice.projectId cannot read aliceProject2Id's run via get_run
    const lockedDispatch = createInProcessMcpDispatch(ORIGIN, undefined, {
      auth: {
        ok: true,
        userId: alice.userId,
        actingUserId: alice.userId,
        boundProjectId: alice.projectId,
        devBypass: false,
        bearerToken: alice.userId,
      },
      verifiedProjectIds: new Set([alice.projectId]),
    });
    const panelTools = await connectStudioTools({
      apiBase: ORIGIN,
      headers: { Authorization: `Bearer ${alice.userId}` },
      defaultProjectId: alice.projectId,
      dispatch: lockedDispatch,
    });
    try {
      const blockedRun = await panelTools.call("get_run", { runId: aliceProj2RunId });
      assert.equal(blockedRun.isError, true, "Claude Panel get_run must block same-user cross-project run");

      const allowedRun = await panelTools.call("get_run", { runId: aliceProj1RunId });
      assert.equal(allowedRun.isError, false, "Claude Panel get_run allows run belonging to locked project");
      const allowedRunBody = JSON.parse(allowedRun.content) as { runId?: string; projectId?: string };
      assert.equal(allowedRunBody.runId, String(aliceProj1RealRunId));
      assert.equal(allowedRunBody.projectId, alice.projectId);
    } finally {
      await panelTools.close();
    }

    // Project-scoped PAT bound to alice.projectId cannot read aliceProject2Id's run
    db.as(alice.userId);
    const boundPat = await db.run<{ token: string }>(agentTokens.create, {
      name: "scoped-run-pat",
      projectId: alice.projectId,
    });
    db.as(null);
    const scopedPatCrossRun = await getRunRoute(
      new NextRequest(`${ORIGIN}/api/agent/runs/${aliceProj2RunId}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${boundPat.token}` },
      }),
      { params: Promise.resolve({ id: aliceProj2RunId }) },
    );
    assert.equal(scopedPatCrossRun.status, 403, "project-scoped PAT cannot read cross-project run");

    // 5b. Bug #28 — POST /api/agent/canvas action=get_code preserves viewMode & previewUrl
    const addCodeRes = await canvasRoute(
      new NextRequest(`${ORIGIN}/api/agent/canvas`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${alice.userId}`,
        },
        body: JSON.stringify({
          action: "write",
          projectId: alice.projectId,
          operations: [
            {
              type: "add_code_item",
              name: "Live Hero Preview",
              language: "tsx",
              content: "export default function Hero() { return <div>Live</div>; }",
              viewMode: "preview",
              previewUrl: "https://preview.studio-os.io/hero",
              width: 720,
              height: 480,
            },
          ],
        }),
      }),
    );
    assert.equal(addCodeRes.status, 200, "add_code_item succeeds");
    const addCodeJson = (await addCodeRes.json()) as {
      summary?: { codeItems?: Array<{ id: string }> };
    };
    const createdCodeId = addCodeJson.summary?.codeItems?.[0]?.id;
    assert.ok(createdCodeId, "created code item id returned");

    const getCodeRes = await canvasRoute(
      new NextRequest(`${ORIGIN}/api/agent/canvas`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${alice.userId}`,
        },
        body: JSON.stringify({
          action: "get_code",
          projectId: alice.projectId,
          itemId: createdCodeId,
        }),
      }),
    );
    assert.equal(getCodeRes.status, 200, "get_code succeeds");
    const getCodeJson = (await getCodeRes.json()) as {
      item?: { viewMode?: string; previewUrl?: string; name?: string; language?: string };
    };
    assert.equal(getCodeJson.item?.viewMode, "preview", "get_code preserves viewMode");
    assert.equal(
      getCodeJson.item?.previewUrl,
      "https://preview.studio-os.io/hero",
      "get_code preserves previewUrl",
    );

    // 5c. Bug #29 — authorizeAgentRequest evaluates explicit JWT / service secret / auth header BEFORE dev bypass
    const prevDevBypass = process.env.STUDIO_OS_DEV_AUTH_BYPASS;
    delete process.env.STUDIO_OS_DEV_AUTH_BYPASS;
    try {
      const devJwtAuth = await authorizeAgentRequest(
        new NextRequest(`${ORIGIN}/api/agent/canvas`, {
          method: "POST",
          headers: { Authorization: `Bearer ${alice.userId}` },
        }),
      );
      assert.equal(devJwtAuth.ok, true, "valid Convex JWT succeeds when dev bypass is enabled");
      if (devJwtAuth.ok) {
        assert.equal(devJwtAuth.devBypass, false, "explicit valid JWT must NOT downgrade to devBypass");
        assert.equal(devJwtAuth.userId, alice.userId, "explicit valid JWT resolves actual userId");
      }

      const devInvalidJwt = await authorizeAgentRequest(
        new NextRequest(`${ORIGIN}/api/agent/canvas`, {
          method: "POST",
          headers: { Authorization: "Bearer invalid-jwt-should-fail" },
        }),
      );
      assert.equal(devInvalidJwt.ok, false, "invalid explicit Bearer JWT must NOT fall back to devBypass");
      if (!devInvalidJwt.ok) assert.equal(devInvalidJwt.status, 401);

      const devWrongSecret = await authorizeAgentRequest(
        new NextRequest(`${ORIGIN}/api/agent/canvas`, {
          method: "POST",
          headers: { "x-studio-os-service-secret": "wrong-service-secret" },
        }),
      );
      assert.equal(devWrongSecret.ok, false, "invalid x-studio-os-service-secret must NOT fall back to devBypass");
      if (!devWrongSecret.ok) assert.equal(devWrongSecret.status, 401);

      const devNonBearer = await authorizeAgentRequest(
        new NextRequest(`${ORIGIN}/api/agent/canvas`, {
          method: "POST",
          headers: { Authorization: "Basic dXNlcjpwYXNz" },
        }),
      );
      assert.equal(devNonBearer.ok, false, "non-Bearer Authorization header must NOT fall back to devBypass");
      if (!devNonBearer.ok) assert.equal(devNonBearer.status, 401);

      const devEmptySecret = await authorizeAgentRequest(
        new NextRequest(`${ORIGIN}/api/agent/canvas`, {
          method: "POST",
          headers: { "x-studio-os-service-secret": "   " },
        }),
      );
      assert.equal(devEmptySecret.ok, false, "empty x-studio-os-service-secret header must NOT fall back to devBypass");
      if (!devEmptySecret.ok) assert.equal(devEmptySecret.status, 401);

      const devEmptyAuth = await authorizeAgentRequest(
        new NextRequest(`${ORIGIN}/api/agent/canvas`, {
          method: "POST",
          headers: { Authorization: "   " },
        }),
      );
      assert.equal(devEmptyAuth.ok, false, "empty Authorization header must NOT fall back to devBypass");
      if (!devEmptyAuth.ok) assert.equal(devEmptyAuth.status, 401);

      const devAnonymous = await authorizeAgentRequest(
        new NextRequest(`${ORIGIN}/api/agent/canvas`, { method: "POST" }),
      );
      assert.equal(devAnonymous.ok, true, "anonymous request without credentials still uses devBypass in local dev");
      if (devAnonymous.ok) {
        assert.equal(devAnonymous.devBypass, true);
        assert.equal(devAnonymous.userId, null);
      }
    } finally {
      if (prevDevBypass === undefined) delete process.env.STUDIO_OS_DEV_AUTH_BYPASS;
      else process.env.STUDIO_OS_DEV_AUTH_BYPASS = prevDevBypass;
    }

    console.log(
      "[proof:mcp-roundtrips] 5. P2 fixes verified: get_run project lock (#22), get_code viewMode/previewUrl (#28), JWT-before-devBypass (#29)",
    );
  }

  // 6. Round IDs must survive MCP -> canvas route -> Convex -> MCP, even on an unchanged retry.
  {
    const projectId = aliceSecondProjectId;
    async function present(title: string, directionId?: string) {
      const { json } = await mcpToolCall(mcpPost, pat, "present_visual_options", {
        projectId, directionId, prompt: "Improve billing",
        options: [{ id: "B", title, summary: title, code: { language: "html", content: `<div>${title}</div>` } }],
      });
      assert.equal(json.result?.isError, undefined, JSON.stringify(json));
      const data = json.result.structuredContent;
      assert.ok(data.directionId && data.optionMessageId);
      assert.equal(data.optionMessageId, JSON.parse(json.result.content[0].text).optionMessageId);
      return data;
    }
    const first = await present("First B");
    const second = await present("Second B", first.directionId);
    assert.notEqual(first.optionMessageId, second.optionMessageId);
    const pick = { directionId: first.directionId, optionId: "B" };
    const savedPick = { ...pick, pickedOptionMessageId: first.optionMessageId };
    for (const invalid of [pick, { ...pick, pickedOptionMessageId: "unknown" }]) {
      const { json } = await mcpToolCall(mcpPost, pat, "app_pick_brainstorm_option", { projectId, ...invalid });
      assert.equal(json.result?.isError, true, "ambiguous and invalid rounds must fail");
    }
    for (const retry of [false, true]) {
      const { json } = await mcpToolCall(mcpPost, pat, "app_pick_brainstorm_option", { projectId, ...savedPick, expectedRevision: second.revision });
      assert.equal(json.result?.isError, undefined, JSON.stringify(json));
      const receipt = JSON.parse(json.result.content[0].text);
      assert.deepEqual(receipt.savedPick, savedPick);
      assert.equal(receipt.revision, second.revision + 1);
      assert.equal(receipt.unchanged, retry);
      assert.equal(receipt.persisted, !retry);
    }
    const delayed = await mcpToolCall(mcpPost, pat, "app_pick_brainstorm_option", {
      projectId, ...pick, pickedOptionMessageId: second.optionMessageId, expectedRevision: second.revision,
    });
    assert.equal(delayed.json.result?.isError, true, "delayed pick cannot overwrite a newer decision");
    const doc = await agentLoadCanvas({ bearerToken: alice.userId }, projectId);
    assert.equal(doc?.revision, second.revision + 1);
    const direction = (doc?.state as UnifiedCanvasState).agentDirections?.find((d) => d.id === first.directionId);
    assert.equal(direction?.pickedOptionId, "B");
    assert.equal(direction?.pickedOptionMessageId, first.optionMessageId);
    console.log("[proof:mcp-roundtrips] 6. pinned pick receipts and unchanged retries verified");
  }

  // 7. Use the actual picked round above. Only the private capture blobs are fixtures.
  {
    const projectId = aliceSecondProjectId;
    const doc = await agentLoadCanvas({ bearerToken: alice.userId }, projectId);
    const direction = (doc?.state as UnifiedCanvasState).agentDirections!.find((d) => d.status === "picked")!;
    const directionId = direction.id;
    const round = direction.messages!.find((m) => m.id === direction.pickedOptionMessageId)!;
    const option = round.options!.find((o) => o.id === direction.pickedOptionId)!;
    const metadata = {
      version: 1, scope: "viewport", stateKey: crypto.randomUUID(), sha256: "a".repeat(64),
      width: 640, height: 480, dpr: 1, scrollX: 0, scrollY: 0, pixelWidth: 640, pixelHeight: 480,
    };
    function capture(role: "target" | "implementation", approvalId?: string) {
      const storageId = `private-storage-${role}`;
      db.storage.set(storageId, { contentType: "image/png", size: 345, url: "https://private.invalid/image" });
      return db.insertRaw("captures", { projectId, metadata, role, storageId, createdAt: db.now(), approvalId });
    }
    const targetCaptureId = capture("target");
    db.as(alice.userId);
    const approvalId = await db.run(approvals.approve, {
      projectId, expectedRevision: doc!.revision, directionId, pickedOptionMessageId: round.id,
      optionId: option.id, itemId: option.artifactItemId, annotations: "Keep filters visible", reason: "People filter first", targetCaptureId,
    });
    const oldDraft = capture("implementation", approvalId);
    const captures = await import("../convex/captures");

    async function readApproval() {
      const { json } = await mcpToolCall(mcpPost, pat, "get_directions", { projectId, status: "done" });
      assert.equal(json.result?.isError, undefined, JSON.stringify(json));
      const data = JSON.parse(json.result.content[0].text);
      assert.equal(data.directions.length, 0, "approvals survive filtering out the mutable thread");
      assert.equal(data.approvals.length, 1);
      assert.doesNotMatch(JSON.stringify(data.approvals), /private-storage|private\.invalid|storageId|data:image/);
      return data.approvals[0];
    }
    resetCallLog();
    const approved = await readApproval();
    assert.equal(approved.approvalId, approvalId);
    assert.equal(approved.pickedOptionMessageId, round.id);
    assert.equal(approved.targetCaptureId, targetCaptureId);
    assert.equal(approved.annotations, "Keep filters visible");
    assert.equal(approved.acknowledgedAt, undefined);
    const identity = { approvalId, approvalHash: approved.approvalHash };
    const handoff = {
      projectId, approvalId, handoffHash: approved.approvalHash, metadata, role: "implementation",
    };
    db.as(alice.userId);
    assert.match(await db.fails(captures.commit, { ...handoff, storageId: "unused", handoffHash: "stale" }), /STALE_APPROVAL/);
    assert.match(await db.fails(captures.commit, {
      ...handoff, storageId: "unused", metadata: { ...metadata, scrollY: 10 },
    }), /CAPTURE_STATE_MISMATCH/);
    for (const op of ["discard", "expire"] as const) {
      db.as(alice.userId);
      const captureId = await db.run(captures.commit, { ...handoff, storageId: op });
      assert.equal((await readApproval()).pendingImplementationCaptureId, captureId);
      db.as(alice.userId);
      if (op === "discard") await db.run(captures.remove, { projectId, captureId });
      else await db.run(captures.expire, { captureId });
      assert.equal((await readApproval()).pendingImplementationCaptureId, undefined);
    }
    db.as(alice.userId);
    const storageId = "pending-implementation";
    db.storage.set(storageId, { contentType: "image/png", size: 345, url: "" });
    await db.run(captures.commit, { ...handoff, storageId });
    assert.match(await db.fails(captures.commit, { ...handoff, storageId: "race" }), /UPLOAD_PENDING/);
    const { pendingImplementationCaptureId: implementationCaptureId } = await readApproval();
    assert.ok(implementationCaptureId, "pending ID recovered from MCP without copying files or IDs");
    const ack = { ...identity, event: "acknowledged" };
    const implemented = { ...identity, event: "implemented", implementationCaptureId, codeRevision: "abc1234" };
    const progress = async (approval: Record<string, unknown>, extra = {}, token = pat) => {
      const { json } = await mcpToolCall(mcpPost, token, "update_direction", {
        projectId, directionId, approval, ...extra,
      });
      return json.result;
    };
    assert.equal((await progress(ack, {}, boundPat)).isError, true, "wrong project scope");
    assert.equal((await progress(ack, { projectId: alice.projectId })).isError, true, "cross-project approval");
    assert.equal((await progress(ack, { status: "done" })).isError, true, "no mixed canvas writes");
    assert.equal((await progress({ ...ack, event: "approved" })).isError, true, "agents cannot approve");
    assert.equal((await progress({ ...ack, approvalHash: "0".repeat(64) })).isError, true, "stale hash");
    assert.equal((await progress(implemented)).isError, true, "acknowledgment required");
    assert.equal((await readApproval()).acknowledgedAt, undefined);
    assert.deepEqual(JSON.parse((await progress(ack)).content[0].text).approval, ack);
    assert.ok((await readApproval()).acknowledgedAt);
    assert.equal((await progress(ack)).isError, true, "duplicate acknowledgment");
    assert.equal((await progress({ ...implemented, implementationCaptureId: targetCaptureId })).isError, true);
    assert.equal((await progress({ ...implemented, implementationCaptureId: oldDraft })).isError, true);
    assert.deepEqual(JSON.parse((await progress(implemented)).content[0].text).approval, implemented);
    const result = await readApproval();
    assert.equal(result.pendingImplementationCaptureId, undefined);
    assert.equal(result.implementationCaptureId, implementationCaptureId);
    assert.equal(result.codeRevision, implemented.codeRevision);
    assert.equal(result.verifiedAt, undefined, "implementation alone never verifies");
    assert.equal(countCalls(/^captures:/), 0, "no capture byte queries from agent tools");
    assert.equal(countCalls(/^projects:saveCanvas/), 0, "approval progress does not mutate canvas state");
    // A rollout gap or a shared reader can still inspect the thread, never the private approval.
    await db.ctx().db.patch(projectId, { visibility: "shared" });
    for (const token of [bob.userId, pat]) {
      simulateMissingApprovals = token === pat;
      const response = await canvasPost(new NextRequest(`${ORIGIN}/api/agent/canvas`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "get_directions", projectId }),
      }));
      simulateMissingApprovals = false;
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.directions[0].id, directionId);
      assert.equal(data.approvals, null);
      assert.match(data.approvalWarning, /unavailable/);
      assert.ok(!JSON.stringify(data).includes(approved.approvalHash));
    }
    console.log("[proof:mcp-roundtrips] 7. approval metadata, acknowledgment and independent implementation verified");
  }

  // ── 8. Agent speed & reliability: batch/shallow get_node, atomic write, unchanged changes, long-poll get_run, workspace bootstrap ──
  {
    // Seed a multi-section canvas on alice.projectId so we can test shallow depth & batch reads
    const multiSectionCanvas = sampleCanvas(60);
    const ab = multiSectionCanvas.items[0] as {
      id: string;
      pageTree: { id: string; type: string; name: string; style: Record<string, unknown>; children: Array<Record<string, unknown>> };
    };
    ab.pageTree.children = [
      {
        id: "sec-hero",
        type: "frame",
        name: "Hero Section",
        style: {},
        children: [
          {
            id: "h1",
            type: "text",
            name: "Headline",
            style: { fontSize: 60 },
            content: { text: "Hello" },
            children: [{ id: "h1-sub", type: "text", name: "Sub", style: {}, content: { text: "Deep" } }],
          },
        ],
      },
      {
        id: "sec-pricing",
        type: "frame",
        name: "Pricing Section",
        style: {},
        children: [{ id: "price-1", type: "text", name: "Price", style: {}, content: { text: "$29" } }],
      },
    ];
    db.as(alice.userId);
    const savedMulti = await db.run(projects.saveCanvas, {
      projectId: alice.projectId,
      ...wireCanvas(multiSectionCanvas),
      expectedRevision: db.rows("canvasDocuments").find((doc) => doc.projectId === alice.projectId)!.revision,
    });

    // 8a. Batch & shallow get_node reads multiple nodes in 1 canvas load and prunes subtrees
    resetCallLog();
    const batchNodeRes = await mcpToolCall(mcpPost, pat, "get_node", {
      projectId: alice.projectId,
      itemId: "ab-1",
      nodeIds: ["sec-hero", "sec-pricing", "does-not-exist"],
      maxDepth: 1,
    });
    assert.equal(batchNodeRes.status, 200);
    assert.equal(batchNodeRes.json.result?.isError, undefined, JSON.stringify(batchNodeRes.json));
    assert.equal(countCalls(/^projects:loadCanvas/), 1, "batch get_node loads canvas only ONCE");
    const batchNodePayload = JSON.parse(batchNodeRes.json.result?.content?.[0]?.text ?? "{}") as {
      nodes: Array<{ id: string; children?: Array<{ id: string; childCount?: number; children?: unknown }> }>;
      missingNodeIds?: string[];
      availableTopLevelNodes?: Array<{ id: string }>;
    };
    assert.deepEqual(batchNodePayload.nodes.map((n) => n.id), ["sec-hero", "sec-pricing"]);
    assert.equal(batchNodePayload.nodes[0]?.children?.[0]?.id, "h1");
    assert.equal(batchNodePayload.nodes[0]?.children?.[0]?.childCount, 1);
    assert.equal("children" in (batchNodePayload.nodes[0]?.children?.[0] ?? {}), false, "maxDepth: 1 prunes grandchildren");
    assert.deepEqual(batchNodePayload.missingNodeIds, ["does-not-exist"]);
    assert.ok(
      batchNodePayload.availableTopLevelNodes?.some((n) => n.id === "sec-hero"),
      "missing nodeIds include actionable top-level node hints",
    );

    // 8b. Single get_node 404 returns actionable hints for missing item and missing node
    const missingNodeHttp = await canvasPost(
      new NextRequest(`${ORIGIN}/api/agent/canvas`, {
        method: "POST",
        headers: { Authorization: `Bearer ${pat}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "get_node", projectId: alice.projectId, itemId: "ab-1", nodeId: "bad-node" }),
      }),
    );
    assert.equal(missingNodeHttp.status, 404);
    const missingNodeBody = (await missingNodeHttp.json()) as { availableTopLevelNodes?: Array<{ id: string }> };
    assert.ok(missingNodeBody.availableTopLevelNodes?.some((n) => n.id === "sec-pricing"));

    const missingItemHttp = await canvasPost(
      new NextRequest(`${ORIGIN}/api/agent/canvas`, {
        method: "POST",
        headers: { Authorization: `Bearer ${pat}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "get_node", projectId: alice.projectId, itemId: "bad-item", nodeId: "h1" }),
      }),
    );
    assert.equal(missingItemHttp.status, 404);
    const missingItemBody = (await missingItemHttp.json()) as { availableItems?: Array<{ id: string }> };
    assert.ok(missingItemBody.availableItems?.some((item) => item.id === "ab-1"));

    // 8c. Atomic write_canvas aborts with 0 Convex saves if any operation fails
    resetCallLog();
    const atomicRes = await mcpToolCall(mcpPost, pat, "write_canvas", {
      projectId: alice.projectId,
      atomic: true,
      operations: [
        { type: "patch_node", itemId: "ab-1", nodeId: "h1", style: { fontSize: 72 } },
        { type: "patch_node", itemId: "ab-1", nodeId: "missing-node", style: { fontSize: 12 } },
      ],
    });
    assert.equal(atomicRes.status, 200);
    assert.equal(atomicRes.json.result?.isError, true, "atomic batch rejects when any op fails");
    assert.equal(countCalls(/^projects:saveCanvas/), 0, "atomic abort performs 0 Convex saves");

    // 8d. Unchanged get_canvas_changes skips historical snapshot query completely
    resetCallLog();
    const unchangedRes = await mcpToolCall(mcpPost, pat, "get_canvas_changes", {
      projectId: alice.projectId,
      sinceRevision: savedMulti.revision,
    });
    assert.equal(unchangedRes.status, 200);
    assert.equal(unchangedRes.json.result?.isError, undefined, JSON.stringify(unchangedRes.json));
    assert.equal(
      countCalls(/^projects:loadCanvasSnapshot/),
      0,
      "unchanged get_canvas_changes must skip loadCanvasSnapshot",
    );

    // 8e. get_run with waitSeconds long-polls server-side until the run completes in 1 call
    db.as(alice.userId);
    const longPollRunId = await db.run(generationRuns.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "Dashboard" },
      inputHash: "h-long-poll",
      stepKeys: ["brief"],
    });
    const externalLongPollId = "run_longpoll_01";
    runIdAliases.set(externalLongPollId, String(longPollRunId));
    setTimeout(() => {
      db.as(alice.userId);
      void db.run(generationRuns.update, {
        runId: longPollRunId,
        status: "complete",
        step: "done",
      });
    }, 90);
    const longPollRes = await mcpToolCall(mcpPost, pat, "get_run", {
      runId: externalLongPollId,
      waitSeconds: 0.6,
    });
    assert.equal(longPollRes.status, 200);
    assert.equal(longPollRes.json.result?.isError, undefined, JSON.stringify(longPollRes.json));
    const longPollPayload = JSON.parse(longPollRes.json.result?.content?.[0]?.text ?? "{}") as { status?: string };
    assert.equal(longPollPayload.status, "complete", "get_run(waitSeconds) waits until completion in one call");

    // 8f. get_workspace_context returns summary, directions, approvals, and brief in 1 call with 0 duplicate rate limits
    await db.ctx().db.patch(alice.projectId, {
      linkedRepoKey: "acme/studio-demo",
      linkedRepo: { fullName: "acme/studio-demo", defaultBranch: "main" },
    });
    resetCallLog();
    const wsRes = await mcpToolCall(mcpPost, pat, "get_workspace_context", {
      repo: "acme/studio-demo",
    });
    assert.equal(wsRes.status, 200);
    assert.equal(wsRes.json.result?.isError, undefined, JSON.stringify(wsRes.json));
    const wsPayload = JSON.parse(wsRes.json.result?.content?.[0]?.text ?? "{}") as {
      matched?: boolean;
      projectId?: string;
      summary?: { artboards?: unknown[] };
      directions?: unknown[];
      brief?: { designTokens?: unknown };
      tryIdeasCommand?: string;
    };
    assert.match(wsPayload.tryIdeasCommand ?? "", new RegExp(`\\.tgz ideas "http://localhost:3000" --project ${alice.projectId}`));
    assert.equal(wsPayload.matched, true);
    assert.equal(wsPayload.projectId, alice.projectId);
    assert.ok(Array.isArray(wsPayload.summary?.artboards));
    assert.ok(Array.isArray(wsPayload.directions));
    assert.ok(wsPayload.brief && typeof wsPayload.brief === "object");
    const wsRateNamespaces = callLog
      .filter((c) => c.name === "providerSecurity:consumeServerRoute")
      .map((c) => c.args.namespace);
    assert.deepEqual(
      wsRateNamespaces,
      ["mcp"],
      "agent-workspace (1200/hr) covered by outer mcp (1200/hr) -> no duplicate rate-limit mutation",
    );

    console.log(
      "[proof:mcp-roundtrips] 8. batch/shallow get_node, atomic write, unchanged changes skip, get_run long-poll, and get_workspace_context verified",
    );
  }

  // Cloud hosts and plain MCP clients use the same permission boundary and links.
  {
    const call = async (name: string, args: Record<string, unknown>, token = pat) => {
      const { json } = await mcpToolCall(mcpPost, token, name, args);
      assert.ok(json.result, JSON.stringify(json.error));
      return json.result;
    };
    const gallery = await call("open_canvas", { mode: "gallery" });
    assert.equal(gallery.structuredContent.projectId, null);
    assert.equal(gallery.structuredContent.canCreateProject, true);
    assert.ok(gallery.structuredContent.projects.length >= 2);
    const latest = [...gallery.structuredContent.projects].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    assert.equal((await call("open_canvas", {})).structuredContent.projectId, latest.id);
    assert.ok(gallery.structuredContent.projects.every((p: { id: string }) => p.id !== bob.projectId));
    const unknown = await call("open_canvas", { repo: "unmatched/unknown" });
    assert.equal(unknown.structuredContent.projectId, null, "never open an unrelated project");
    const scoped = await call("open_canvas", { mode: "gallery" }, boundPat);
    assert.equal(scoped.structuredContent.canCreateProject, false);
    assert.deepEqual(scoped.structuredContent.projects.map((p: { id: string }) => p.id), [alice.projectId]);
    const input = { name: "Cloud project", requestId: "cloud-creation-001" };
    assert.equal((await call("create_project", input, boundPat)).isError, true);
    const created = await call("create_project", input);
    assert.ok(!created.isError, JSON.stringify(created.content));
    const { projectId, projectName, canvasUrl, projects: entries } = created.structuredContent;
    assert.equal(projectName, input.name);
    assert.ok(projectId && entries.some((p: { id: string }) => p.id === projectId));
    assert.ok(created.content[0].text.includes(canvasUrl), "plain text clients get a direct browser link");
    assert.ok(new URL(canvasUrl).searchParams.get("project")?.startsWith("cloud-project-"));
    const replay = await call("create_project", input);
    assert.equal(replay.structuredContent.projectId, projectId);
    assert.equal((await call("open_canvas", { projectId })).structuredContent.projectName, projectName);
    console.log("[proof:mcp-roundtrips] 9. gallery, scope, project creation, retry and browser link verified");
  }

  // 10. The idea a round grew from survives MCP, the route and Convex.
  {
    const projectId = aliceSecondProjectId;
    const present = async (title: string, extra: Record<string, unknown>) => {
      const { json } = await mcpToolCall(mcpPost, pat, "present_visual_options", {
        projectId, ...extra,
        options: [{ id: "B", title, summary: title, code: { language: "html", content: `<div>${title}</div>` } }],
      });
      assert.equal(json.result?.isError, undefined, JSON.stringify(json));
      return json.result.structuredContent;
    };
    const { directionId, optionMessageId } = await present("Idea", { prompt: "Improve billing" });
    const basedOn = { optionMessageId, optionId: "B" };
    const variation = await present("Variation", { directionId, basedOn });
    const doc = await agentLoadCanvas({ bearerToken: alice.userId }, projectId);
    const round = (doc?.state as UnifiedCanvasState).agentDirections!
      .find((d) => d.id === directionId)!.messages!.at(-1)!;
    assert.equal(round.id, variation.optionMessageId);
    assert.deepEqual(round.basedOn, basedOn);
    console.log("[proof:mcp-roundtrips] 10. a round keeps the idea it grew from");
  }

  // 11. An agent that was not there learns what the builder chose, what lost and why, after the thread is gone.
  {
    const projectId = aliceSecondProjectId;
    db.as(alice.userId);
    const { token: newAgent } = await db.run(agentTokens.create, { name: "agent that starts next week" });
    const revision = (await agentLoadCanvas({ bearerToken: alice.userId }, projectId))!.revision;
    db.as(alice.userId);
    await db.run(projects.saveCanvas, { projectId, ...wireCanvas(createEmptyCanvas()), expectedRevision: revision });
    const brief = async (tool: string, token = newAgent) => {
      const { json } = await mcpToolCall(mcpPost, token, tool, { projectId }, { "X-Studio-OS-Tools": "full" });
      assert.equal(json.result?.isError, undefined, JSON.stringify(json));
      return JSON.parse(json.result.content[0].text);
    };
    for (const tool of ["get_workspace_context", "get_design_brief"]) {
      resetCallLog();
      const { pastChoices } = (await brief(tool)).brief;
      assert.equal(pastChoices.choices.length, 1);
      const { chosenOn, directionId, ...choice } = pastChoices.choices[0];
      assert.match(chosenOn, /^\d{4}-\d\d-\d\d$/);
      assert.ok(directionId);
      assert.deepEqual(choice, {
        asked: "Improve billing", chose: { title: "First B", summary: "First B" }, over: [{ title: "Second B", summary: "Second B" }],
        why: "People filter first", notes: "Keep filters visible",
      });
      assert.match(pastChoices.howToUse, /Do not offer/);
      assert.equal(countCalls(/^captures:/), 0, "past choices never touch the private pictures");
    }
    const workspace = await brief("get_workspace_context");
    assert.equal(workspace.directions.length, 0, "the thread is gone");
    assert.ok(workspace.openAppCommand && workspace.tryIdeasCommand, "a local project with a pick keeps both commands");
    assert.equal(workspace.cloud, undefined);
    assert.ok(workspace.approvals.every((approval: Record<string, unknown>) => !("choice" in approval)), "said once, in the brief");

    // This project is shared with Bob, who can open the canvas. The owner's reasons stay private.
    // An embedded canvas acts for the owner but may not read approvals either. Both still get a brief.
    db.insertRaw("embedSessionScopes", { userId: alice.userId, projectId, sessionId: "embedded-brief", expiresAt: Date.now() + 60_000 });
    const { POST: briefPost } = await import("../app/api/agent/design-brief/route");
    const { POST: workspacePost } = await import("../app/api/agent/workspace/route");
    for (const [path, post] of [["design-brief", briefPost], ["workspace", workspacePost]] as const) {
      for (const token of [bob.userId, `${alice.userId}|embedded-brief`, newAgent]) {
        simulateMissingApprovals = token === newAgent;
        const response = await post(new NextRequest(`${ORIGIN}/api/agent/${path}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        }));
        simulateMissingApprovals = false;
        const text = await response.text();
        assert.equal(response.status, 200, text);
        assert.equal(JSON.parse(text).brief.pastChoices, undefined);
        assert.doesNotMatch(text, /People filter first|First B/);
      }
    }
    // A pick made by an agent is not the builder's decision.
    const first = await mcpToolCall(mcpPost, newAgent, "present_visual_options", {
      projectId, prompt: "Rethink billing",
      options: ["A", "B"].map((id) => ({ id, title: `Agent ${id}`, summary: id, code: { language: "html", content: `<p>${id}</p>` } })),
    });
    const { directionId, optionMessageId } = first.json.result.structuredContent;
    const picked = await mcpToolCall(mcpPost, newAgent, "app_pick_brainstorm_option", { projectId, directionId, optionId: "A", pickedOptionMessageId: optionMessageId });
    assert.equal(picked.json.result?.isError, undefined, JSON.stringify(picked.json));
    assert.deepEqual((await brief("get_design_brief")).brief.pastChoices.choices.map((c: { chose: { title: string } }) => c.chose.title), ["First B"]);

    // The newest approval comes first. One saved before choices were kept is read from its thread.
    const row: Record<string, unknown> = { ...db.rows("approvals").find((entry) => entry.projectId === projectId && entry.current)! };
    for (const key of ["_id", "_creationTime", "choice"]) delete row[key];
    db.insertRaw("approvals", { ...row, directionId, pickedOptionMessageId: optionMessageId, optionId: "B", reason: "Fewer steps", approvedAt: Date.now() + 1000 });
    for (const tool of ["get_workspace_context", "get_design_brief"]) {
      const { choices } = (await brief(tool)).brief.pastChoices;
      assert.deepEqual(choices.map((c: { chose: { title: string }; why: string }) => [c.chose.title, c.why]), [["Agent B", "Fewer steps"], ["First B", "People filter first"]]);
    }

    db.as(alice.userId);
    for (const { approvalId } of await db.run(approvals.list, { projectId })) await db.run(approvals.remove, { projectId, approvalId });
    assert.equal((await brief("get_workspace_context")).brief.pastChoices, undefined, "deleting the approval forgets the choice");
    console.log("[proof:mcp-roundtrips] 11. a later agent reads the choice, what lost and why, and only while the owner keeps it");
  }

  // 12. The same agent can work on a synced personal app and a local-only
  // app. Project lookup must use the current link, including after revocation.
  {
    const previous = process.env.STUDIO_CLOUD_ENABLED;
    const { POST: workspacePost } = await import("../app/api/agent/workspace/route");
    const projectId = alice.projectId;
    const repo = "acme/studio-demo";
    const fullLink = {
      source: "github", fullName: repo, defaultBranch: "main", lastSyncedRef: "a".repeat(40),
      installationId: 27, githubRepoId: 35, rootPath: "apps/store",
    };
    const lookup = async (input: Record<string, unknown>, token = pat) => {
      const { json } = await mcpToolCall(mcpPost, token, "get_workspace_context", input);
      assert.equal(json.result?.isError, undefined, JSON.stringify(json));
      return JSON.parse(json.result.content[0].text);
    };
    const local = (result: { cloud?: unknown; tryIdeasCommand?: string }) => {
      assert.equal(result.cloud, undefined);
      assert.ok(result.tryIdeasCommand);
    };
    const direct = async (token: string, input: Record<string, unknown>) => {
      const response = await workspacePost(new NextRequest(ORIGIN + "/api/agent/workspace", {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }));
      assert.equal(response.status, 200);
      return response.json();
    };
    try {
      process.env.STUDIO_CLOUD_ENABLED = "1";
      local(await lookup({ repo }));
      local(await lookup({ projectId: aliceSecondProjectId }));
      const install = db.insertRaw("githubInstallations", {
        userId: alice.userId, installationId: 27, accountLogin: "Acme", accountType: "User", ownAccount: true,
      });
      for (const change of [{ lastSyncedRef: "main" }, { source: "folder-upload" }, { defaultBranch: "" }]) {
        await db.ctx().db.patch(projectId, { linkedRepo: { ...fullLink, ...change } });
        local(await lookup({ repo }));
      }
      await db.ctx().db.patch(projectId, { linkedRepo: fullLink });
      resetCallLog();
      const eligible = await lookup({ repo });
      assert.equal(eligible.cloud.inspect, "inspect_cloud_session");
      assert.equal(eligible.tryIdeasCommand, undefined);
      assert.equal(countCalls("projects:listMineForUserAgent"), 1, "repo matching reuses its project lookup");
      assert.equal((await lookup({}, boundPat)).cloud.projectId, projectId);
      simulateMissingCloudHint = true;
      try {
        for (const result of [await lookup({}, boundPat), await direct(pat, { projectId })]) {
          assert.equal(result.projectId, projectId);
          assert.ok(result.brief);
          local(result);
        }
      } finally {
        simulateMissingCloudHint = false;
      }
      assert.equal((await direct(alice.userId, { projectId })).cloud.projectId, projectId);
      local(await direct(pat, { projectId, local: true }));
      await db.ctx().db.patch(aliceSecondProjectId, {
        linkedRepoKey: repo, linkedRepo: { ...fullLink, rootPath: "apps/admin" },
      });
      local(await direct(bob.userId, { projectId: aliceSecondProjectId }));
      local(await direct(`${alice.userId}|embedded-brief`, { projectId: aliceSecondProjectId }));
      assert.equal((await lookup({ repo })).matched, false, "never guess between two cloud apps");
      assert.equal((await lookup({ repo, rootPath: "apps" })).matched, false);
      assert.equal((await lookup({ repo, rootPath: "apps/admin" })).cloud.projectId, aliceSecondProjectId);
      process.env.STUDIO_CLOUD_ENABLED = "0";
      const legacy = await lookup({ repo });
      local(legacy);
      process.env.STUDIO_CLOUD_ENABLED = "1";
      const explicitLocal = await direct(pat, { repo, local: true });
      local(explicitLocal);
      assert.equal(explicitLocal.projectId, legacy.projectId);
      await db.ctx().db.patch(install, { accountType: "Organization" });
      const organization = await lookup({ repo });
      local(organization);
      assert.equal(organization.projectId, legacy.projectId, "local-only monorepos retain local tie-breaking");
      local(await lookup({ projectId }));
      await db.ctx().db.patch(install, { accountType: "User", suspendedAt: Date.now() });
      local(await lookup({}, boundPat));
    } finally {
      if (previous === undefined) delete process.env.STUDIO_CLOUD_ENABLED;
      else process.env.STUDIO_CLOUD_ENABLED = previous;
    }
    console.log("[proof:mcp-roundtrips] 12. eligible cloud workspaces, local fallback and repo matching verified");
  }

  console.log("proof:mcp-roundtrips passed (12/12)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
