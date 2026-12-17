/**
 * Proof gate — Next.js API, OAuth, MCP dispatch, and route security hardening (Task A1b).
 *
 * Covers:
 *  1. `canonicalOriginFromRequest` & `/.well-known/*` `Vary`: rejects forged `X-Forwarded-Host`
 *     (`evil.example`, `127.0.0.1:8080`) and comma-injected headers while honoring `SITE_URL`,
 *     `VERCEL_URL`, and non-production loopback.
 *  2. In-process `/api/mcp` dispatch (`list_projects`): never calls `globalThis.fetch` against an
 *     external host (zero internal HTTP hop) and filters `list_projects` strictly to `boundProjectId`
 *     for project-bound OAuth and PAT tokens.
 *  3. Project-bound token calling `request-design`, `visual-review`, or `design-contract` with a
 *     different `projectId` returns HTTP `403`.
 *  4. `safeRedirectPath` & `GET /auth/callback`: block `/\evil.com`, `//evil.com`, and control chars
 *     while preserving `?client_id=https%3A%2F%2Fantigravity.google...` on `/oauth/authorize?...`.
 *  5. OAuth `scope` validation (`invalid_scope`), `Content-Type: application/x-www-form-urlencoded`
 *     enforcement on `/api/oauth/token`, and DCR brand-spoofing rejection (`"Google Antigravity"` or
 *     `"Claude Code"` with `https://evil.example/cb` -> `400`, while `"Claude Code (studio-os)"`
 *     with `http://127.0.0.1:33418/cb` -> `201`).
 *  6. Route & media guards: `waitlist` 8 KB cap + `getClientIp` proxy precedence, `sharp` 36 MP
 *     pixel cap in `prepareAgentReferences`, `resolveDesignMediaUrls` `<= 24` probe cap batched `6`
 *     at a time + own-tenant Convex storage hostname check, and engine/render/critique concurrency
 *     and daily cap guards.
 *
 * Run: npm run proof:api-oauth-security
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { installConvexAuthStub, FakeConvex, seedOwner } from "./lib/fake-convex";
import { canonicalOriginFromRequest } from "../lib/security/origin";
import { getClientIp } from "../lib/security/api-guard";
import { safeRedirectPath } from "../lib/utils";
import { checkAuthorizeRequest } from "../lib/oauth/authorize";
import { s256Challenge } from "../lib/oauth/pkce";
import { ANTIGRAVITY_CIMD_CLIENT_ID, ANTIGRAVITY_OAUTH_REDIRECT_URI } from "../lib/oauth/known-clients";
import { prepareAgentReferences } from "../lib/agent/agent-references";
import { continuationFor } from "../lib/engine/continuation";
import { resolveDesignMediaUrls } from "../lib/canvas/design-media-resolver";
import type { DesignNode } from "../lib/canvas/design-node";
import type { ReferenceItem } from "../lib/canvas/unified-canvas-state";

installConvexAuthStub();

const SECRET = "a1b-proof-secret";
const CONVEX_ORIGIN = "https://own-tenant-123.convex.cloud";
const LOCAL_ORIGIN = "http://localhost:3000";

process.env.CONVEX_INTERNAL_API_SECRET = SECRET;
process.env.NEXT_PUBLIC_CONVEX_URL = CONVEX_ORIGIN;
process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";

type Modules = Record<string, Record<string, unknown>>;

function bridgeConvexHttpClient(db: FakeConvex, modules: Modules) {
  const proto = ConvexHttpClient.prototype as any;
  const call = async function (this: any, ref: unknown, args: Record<string, unknown> = {}) {
    const [moduleName, fnName] = getFunctionName(ref as any).split(":");
    if (moduleName === "providerSecurity") {
      return { allowed: true, retryAfterMs: 0, remaining: 99 };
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

function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) {
    saved[key] = process.env[key];
    const next = patch[key];
    if (next === undefined) delete process.env[key];
    else process.env[key] = next;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, val] of Object.entries(saved)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    });
}

async function proof1CanonicalOriginAndWellKnownVary() {
  await withEnv(
    {
      SITE_URL: "https://studio-os.io",
      NEXT_PUBLIC_APP_URL: undefined,
      VERCEL_PROJECT_PRODUCTION_URL: undefined,
      VERCEL_URL: "studio-os-git-feat.vercel.app",
      VERCEL_BRANCH_URL: undefined,
      NODE_ENV: "production",
    },
    async () => {
      // Forged X-Forwarded-Host / X-Forwarded-Proto are ignored completely.
      const forged = new Request("https://studio-os.io/api/mcp", {
        headers: {
          host: "studio-os.io",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "http",
        },
      });
      assert.equal(canonicalOriginFromRequest(forged), "https://studio-os.io");

      const forgedLoopback = new Request("https://studio-os.io/api/mcp", {
        headers: {
          host: "127.0.0.1:8080",
          "x-forwarded-host": "127.0.0.1:8080",
        },
      });
      assert.equal(canonicalOriginFromRequest(forgedLoopback), "https://studio-os.io");

      const commaInjected = new Request("https://evil.example/api/mcp", {
        headers: {
          host: "studio-os.io, evil.example",
          "x-forwarded-host": "studio-os.io, evil.example",
        },
      });
      assert.equal(canonicalOriginFromRequest(commaInjected), "https://studio-os.io");

      // Trusted preview VERCEL_URL is honored when the request arrives on that preview host.
      const previewReq = new Request("https://studio-os-git-feat.vercel.app/.well-known/oauth-protected-resource", {
        headers: {
          host: "studio-os-git-feat.vercel.app",
          "x-forwarded-host": "evil.example",
        },
      });
      assert.equal(canonicalOriginFromRequest(previewReq), "https://studio-os-git-feat.vercel.app");

      // In production with SITE_URL set, a forged loopback req.url falls back to SITE_URL.
      const prodLoopback = new Request("http://127.0.0.1:8080/api/mcp", {
        headers: { host: "127.0.0.1:8080" },
      });
      assert.equal(canonicalOriginFromRequest(prodLoopback), "https://studio-os.io");
    },
  );

  // Non-production loopback is honored when Host matches req.url.host (and rejected if Host is forged).
  await withEnv(
    {
      SITE_URL: "https://studio-os.io",
      NEXT_PUBLIC_APP_URL: undefined,
      VERCEL_PROJECT_PRODUCTION_URL: undefined,
      VERCEL_URL: undefined,
      VERCEL_BRANCH_URL: undefined,
      NODE_ENV: "development",
    },
    () => {
      const devLoopback = new Request("http://localhost:3000/api/mcp", {
        headers: { host: "localhost:3000", "x-forwarded-host": "evil.example" },
      });
      assert.equal(canonicalOriginFromRequest(devLoopback), "http://localhost:3000");

      const mismatchedHost = new Request("http://localhost:3000/api/mcp", {
        headers: { host: "evil.example" },
      });
      assert.equal(canonicalOriginFromRequest(mismatchedHost), "https://studio-os.io");
    },
  );

  // /.well-known/* endpoints include Vary and never poison metadata with X-Forwarded-Host.
  const { GET: getAuthServer } = await import("../app/.well-known/oauth-authorization-server/route");
  const { GET: getResource } = await import("../app/.well-known/oauth-protected-resource/route");
  const { GET: getResourceMcp } = await import("../app/.well-known/oauth-protected-resource/api/mcp/route");

  await withEnv({ SITE_URL: "https://studio-os.io", NODE_ENV: "production" }, async () => {
    for (const [label, handler] of [
      ["oauth-authorization-server", getAuthServer],
      ["oauth-protected-resource", getResource],
      ["oauth-protected-resource/api/mcp", getResourceMcp],
    ] as const) {
      const res = handler(
        new Request("https://studio-os.io/.well-known/test", {
          headers: {
            host: "studio-os.io",
            "x-forwarded-host": "evil.example",
            "x-forwarded-proto": "http",
          },
        }),
      );
      const vary = res.headers.get("vary") ?? "";
      assert.match(vary, /Host/i, `${label} includes Vary: Host`);
      const jsonText = await res.text();
      assert.doesNotMatch(jsonText, /evil\.example/, `${label} rejects X-Forwarded-Host`);
      assert.match(jsonText, /https:\/\/studio-os\.io/, `${label} uses canonical origin`);
    }
  });

  // continuationFor pins canonicalOriginFromRequest so spoofed Host / X-Forwarded-Host never leak
  // VERCEL_AUTOMATION_BYPASS_SECRET or Authorization headers on continuation callbacks.
  await withEnv(
    {
      SITE_URL: "https://studio-os.io",
      VERCEL_AUTOMATION_BYPASS_SECRET: "top-secret-bypass-token",
      NODE_ENV: "production",
    },
    async () => {
      const realFetch = globalThis.fetch;
      let capturedUrl = "";
      let capturedHeaders: Record<string, string> = {};
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response("{}", { status: 202 });
      }) as typeof fetch;
      try {
        const spoofedContinuationReq = new NextRequest("https://evil.example/api/engine/runs", {
          method: "POST",
          headers: {
            host: "evil.example",
            "x-forwarded-host": "evil.example",
            authorization: "Bearer secret-user-jwt",
          },
        });
        await continuationFor(spoofedContinuationReq, "proj_123")("run_456")("tok_789");
        assert.equal(
          capturedUrl,
          "https://studio-os.io/api/engine/runs/run_456?projectId=proj_123",
          "continuationFor ignores spoofed Host and posts to canonical SITE_URL",
        );
        assert.doesNotMatch(capturedUrl, /evil\.example/);
        assert.equal(capturedHeaders["x-vercel-protection-bypass"], "top-secret-bypass-token");
        assert.equal(capturedHeaders["authorization"], "Bearer secret-user-jwt");
      } finally {
        globalThis.fetch = realFetch;
      }
    },
  );

  console.log("[proof:api-oauth-security] 1. canonicalOriginFromRequest, continuationFor & /.well-known Vary block forged host headers");
}

async function proof2InProcessMcpAndProjectFilteredList(db: FakeConvex, modules: Modules) {
  const alice = seedOwner(db, "alice");
  const secondProjectId = db.insertRaw("projects", {
    ownerId: alice.userId,
    name: "Alice Second Project",
    slug: "alice-second",
    visibility: "private",
    status: "active",
    createdAt: db.now(),
    updatedAt: db.now(),
  });

  const agentTokens = modules.agentTokens as any;
  const oauth = modules.oauth as any;

  // Create a project-bound PAT, an unbound PAT, and a project-bound OAuth access token.
  db.as(alice.userId);
  const boundPat = await db.run<{ token: string }>(agentTokens.create, {
    name: "bound-pat",
    projectId: alice.projectId,
  });
  const unboundPat = await db.run<{ token: string }>(agentTokens.create, {
    name: "unbound-pat",
  });
  db.as(null);

  const registerPost = (await import("../app/api/oauth/register/route")).POST;
  const tokenPost = (await import("../app/api/oauth/token/route")).POST;
  const mcpPost = (await import("../app/api/mcp/route")).POST;

  const redirectUri = "http://127.0.0.1:33418/cb";
  const regRes = await registerPost(
    new NextRequest(`${LOCAL_ORIGIN}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Claude Code (studio-os)", redirect_uris: [redirectUri] }),
    }),
  );
  assert.equal(regRes.status, 201);
  const { client_id: clientId } = await regRes.json();

  const verifier = "mcp-bound-verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
  const challenge = await s256Challenge(verifier);
  db.as(alice.userId);
  const { code } = await db.run<{ code: string }>(oauth.approve, {
    clientId,
    redirectUri,
    codeChallenge: challenge,
    projectId: alice.projectId,
    resource: `${LOCAL_ORIGIN}/api/mcp`,
  });
  db.as(null);

  const tokRes = await tokenPost(
    new NextRequest(`${LOCAL_ORIGIN}/api/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: `${LOCAL_ORIGIN}/api/mcp`,
      }).toString(),
    }),
  );
  assert.equal(tokRes.status, 200);
  const { access_token: boundOAuthToken } = await tokRes.json();

  // Replace globalThis.fetch with a trap: any internal fetch from /api/mcp to /api/agent/* or
  // any external host would throw immediately. Only the test's own transport -> /api/mcp is routed.
  const realFetch = globalThis.fetch;
  const internalFetchUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    internalFetchUrls.push(url);
    throw new Error(`Unexpected outbound globalThis.fetch during MCP dispatch: ${url}`);
  }) as typeof fetch;

  try {
    const callListProjectsViaMcp = async (bearer: string) => {
      const transportFetch: typeof fetch = async (input, init) => {
        const req = new Request(input instanceof Request ? input : String(input), init);
        const url = new URL(req.url);
        assert.equal(url.pathname, "/api/mcp", `MCP client only talks to /api/mcp, got ${url.pathname}`);
        // Inject a hostile X-Forwarded-Host to prove MCP never forwards tokens to evil.example.
        const headers = new Headers(req.headers);
        headers.set("x-forwarded-host", "evil.example");
        const forgedReq = new Request(req.url, {
          method: req.method,
          headers,
          body: req.method !== "GET" && req.method !== "HEAD" ? await req.text() : undefined,
        });
        return mcpPost(forgedReq);
      };

      const transport = new StreamableHTTPClientTransport(new URL(`${LOCAL_ORIGIN}/api/mcp`), {
        fetch: transportFetch,
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      });
      const client = new Client({ name: "a1b-security-proof", version: "1.0.0" });
      await client.connect(transport);
      const res = await client.callTool({ name: "list_projects", arguments: {} });
      await client.close();
      assert.notEqual(res.isError, true, JSON.stringify(res));
      const textBlock = (res.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text");
      assert.ok(textBlock?.text);
      return JSON.parse(textBlock.text) as { projects: Array<{ id: string }> };
    };

    const oauthListed = await callListProjectsViaMcp(boundOAuthToken);
    assert.deepEqual(
      oauthListed.projects.map((p) => p.id),
      [alice.projectId],
      "project-bound OAuth token sees only boundProjectId",
    );

    const patListed = await callListProjectsViaMcp(boundPat.token);
    assert.deepEqual(
      patListed.projects.map((p) => p.id),
      [alice.projectId],
      "project-bound PAT sees only boundProjectId",
    );

    const unboundListed = await callListProjectsViaMcp(unboundPat.token);
    assert.equal(unboundListed.projects.length, 2, "unbound PAT still sees both owned projects");
    assert.ok(unboundListed.projects.some((p) => p.id === secondProjectId));

    assert.deepEqual(internalFetchUrls, [], "zero globalThis.fetch calls were made inside /api/mcp");
  } finally {
    globalThis.fetch = realFetch;
  }

  console.log("[proof:api-oauth-security] 2. in-process /api/mcp makes zero outbound fetches and filters list_projects to boundProjectId");
  return { alice, secondProjectId, boundPat: boundPat.token, boundOAuthToken };
}

async function proof3BoundTokenCrossProject403(
  db: FakeConvex,
  modules: Modules,
  ctx: {
    alice: { userId: string; projectId: string };
    secondProjectId: string;
    boundPat: string;
    boundOAuthToken: string;
  },
) {
  const requestDesignPost = (await import("../app/api/agent/request-design/route")).POST;
  const visualReviewPost = (await import("../app/api/agent/visual-review/route")).POST;
  const designContractPost = (await import("../app/api/agent/design-contract/route")).POST;

  for (const token of [ctx.boundPat, ctx.boundOAuthToken]) {
    const reqDesignRes = await requestDesignPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/agent/request-design`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ctx.secondProjectId,
          prompt: "Landing hero",
          tasteProfile: { summary: "Minimal" },
          tokens: { colors: { background: "#fff", foreground: "#000" } },
        }),
      }),
    );
    assert.equal(reqDesignRes.status, 403, "request-design rejects cross-project call on bound token");

    const visReviewRes = await visualReviewPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/agent/visual-review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ctx.secondProjectId,
          projectName: "Other",
          canvasState: { items: [] },
          screenId: "s1",
          screenshotDataUrl: "data:image/png;base64,AAAA",
          tasteProfile: { summary: "Minimal" },
        }),
      }),
    );
    assert.equal(visReviewRes.status, 403, "visual-review rejects cross-project call on bound token");

    const contractRes = await designContractPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/agent/design-contract`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: ctx.secondProjectId,
          projectName: "Other",
          canvasState: { items: [] },
          tasteProfile: { summary: "Minimal" },
          designTokens: { colors: { background: "#fff", foreground: "#000" } },
        }),
      }),
    );
    assert.equal(contractRes.status, 403, "design-contract rejects cross-project call on bound token");
  }

  // Bound token on a deleted project with inline tasteProfile + designTokens must NOT short-circuit
  // past authorizeAgentProjectAccess (must return 403/404 even when projectId is omitted or matches).
  const deletedProjectId = db.insertRaw("projects", {
    ownerId: ctx.alice.userId,
    name: "Ephemeral Project",
    slug: "ephemeral-project",
    visibility: "private",
    status: "active",
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  db.as(ctx.alice.userId);
  const deletedBoundPat = await db.run<{ token: string }>((modules.agentTokens as any).create, {
    name: "deleted-project-pat",
    projectId: deletedProjectId,
  });
  db.as(null);
  db.table("projects").delete(deletedProjectId);

  for (const passedProjectId of [deletedProjectId, undefined]) {
    const deletedContractRes = await designContractPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/agent/design-contract`, {
        method: "POST",
        headers: { Authorization: `Bearer ${deletedBoundPat.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(passedProjectId ? { projectId: passedProjectId } : {}),
          projectName: "Deleted",
          canvasState: { items: [] },
          tasteProfile: { summary: "Minimal" },
          designTokens: { colors: { background: "#fff", foreground: "#000" } },
        }),
      }),
    );
    assert.ok(
      deletedContractRes.status === 403 || deletedContractRes.status === 404,
      `design-contract rejects bound token on deleted project with inline taste+tokens (got ${deletedContractRes.status})`,
    );

    const deletedReqDesignRes = await requestDesignPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/agent/request-design`, {
        method: "POST",
        headers: { Authorization: `Bearer ${deletedBoundPat.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(passedProjectId ? { projectId: passedProjectId } : {}),
          prompt: "Landing hero",
          tasteProfile: { summary: "Minimal" },
          tokens: { colors: { background: "#fff", foreground: "#000" } },
        }),
      }),
    );
    assert.ok(
      deletedReqDesignRes.status === 403 || deletedReqDesignRes.status === 404,
      `request-design rejects bound token on deleted project with inline taste+tokens (got ${deletedReqDesignRes.status})`,
    );
  }

  console.log("[proof:api-oauth-security] 3. project-bound tokens get HTTP 403 on cross-project and deleted-project calls (even with inline tasteProfile+designTokens)");
}

async function proof4SafeRedirectAndAuthCallback() {
  const hostileRedirects = [
    "/\\evil.com",
    "//evil.com",
    "///evil.com",
    "https://evil.com/path",
    "javascript:alert(1)",
    "/home\r\nSet-Cookie: evil=1",
    "/home\u0000evil",
    "\\evil.com",
  ];
  for (const input of hostileRedirects) {
    assert.equal(safeRedirectPath(input), "/home", `safeRedirectPath blocks ${JSON.stringify(input)}`);
  }

  const antigravityAuthorizeNext =
    `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(ANTIGRAVITY_CIMD_CLIENT_ID)}` +
    `&redirect_uri=${encodeURIComponent(ANTIGRAVITY_OAUTH_REDIRECT_URI)}&state=xyz123`;
  assert.equal(
    safeRedirectPath(antigravityAuthorizeNext),
    antigravityAuthorizeNext,
    "safeRedirectPath preserves URL-valued query parameters on /oauth/authorize",
  );

  const authCallbackGet = (await import("../app/auth/callback/route")).GET;

  // Hostile /\evil.com falls back to same-origin /home.
  const blockedRes = await authCallbackGet(
    new NextRequest(`${LOCAL_ORIGIN}/auth/callback?next=${encodeURIComponent("/\\evil.com")}`),
  );
  assert.equal(blockedRes.status, 307);
  assert.equal(blockedRes.headers.get("location"), `${LOCAL_ORIGIN}/home`);

  const blockedDoubleSlash = await authCallbackGet(
    new NextRequest(`${LOCAL_ORIGIN}/auth/callback?next=${encodeURIComponent("//evil.com/phish")}`),
  );
  assert.equal(blockedDoubleSlash.headers.get("location"), `${LOCAL_ORIGIN}/home`);

  // Valid /oauth/authorize?... preserves query parameters instead of stripping search!
  const preservedRes = await authCallbackGet(
    new NextRequest(`${LOCAL_ORIGIN}/auth/callback?next=${encodeURIComponent(antigravityAuthorizeNext)}`),
  );
  assert.equal(preservedRes.status, 307);
  assert.equal(preservedRes.headers.get("location"), `${LOCAL_ORIGIN}${antigravityAuthorizeNext}`);

  console.log("[proof:api-oauth-security] 4. safeRedirectPath & GET /auth/callback block /\\evil.com, //evil.com, control chars, and preserve /oauth/authorize query params");
}

async function proof5OAuthScopeContentTypeAndDcrBrandSpoofing() {
  const registerPost = (await import("../app/api/oauth/register/route")).POST;
  const tokenPost = (await import("../app/api/oauth/token/route")).POST;
  const revokePost = (await import("../app/api/oauth/revoke/route")).POST;

  const challenge = await s256Challenge("scope-verifier-0123456789-abcdefghijklmnopqrstuvwxyz");

  // Authorize scope validation.
  const badScopeAuthorize = checkAuthorizeRequest(
    new URLSearchParams({
      response_type: "code",
      client_id: "soc_0123456789abcdef0123456789abcdef",
      redirect_uri: "http://127.0.0.1:33418/cb",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "openid profile",
    }),
    { redirectUris: ["http://127.0.0.1:33418/cb"] },
    LOCAL_ORIGIN,
  );
  assert.equal(badScopeAuthorize.kind, "redirect-error");
  if (badScopeAuthorize.kind === "redirect-error") {
    assert.equal(badScopeAuthorize.error, "invalid_scope");
  }

  const goodScopeAuthorize = checkAuthorizeRequest(
    new URLSearchParams({
      response_type: "code",
      client_id: "soc_0123456789abcdef0123456789abcdef",
      redirect_uri: "http://127.0.0.1:33418/cb",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "studio-os",
    }),
    { redirectUris: ["http://127.0.0.1:33418/cb"] },
    LOCAL_ORIGIN,
  );
  assert.equal(goodScopeAuthorize.kind, "ok");

  // /api/oauth/token Content-Type enforcement (JSON or text/plain rejected).
  for (const badContentType of ["application/json", "text/plain"]) {
    const res = await tokenPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": badContentType },
        body: "grant_type=authorization_code&client_id=soc_1234&code=abc&code_verifier=xyz",
      }),
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "invalid_request");
  }

  // /api/oauth/revoke Content-Type & malformed client_id enforcement.
  const badRevokeCt = await revokePost(
    new NextRequest(`${LOCAL_ORIGIN}/api/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "token=sos_oat_test",
    }),
  );
  assert.equal(badRevokeCt.status, 400);

  const badRevokeClient = await revokePost(
    new NextRequest(`${LOCAL_ORIGIN}/api/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: "sos_oat_test", client_id: "bad id with spaces" }).toString(),
    }),
  );
  assert.equal(badRevokeClient.status, 400);

  // /api/oauth/token scope validation -> invalid_scope.
  const badTokenScope = await tokenPost(
    new NextRequest(`${LOCAL_ORIGIN}/api/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "soc_0123456789abcdef0123456789abcdef",
        code: "abc",
        code_verifier: "scope-verifier-0123456789-abcdefghijklmnopqrstuvwxyz",
        scope: "studio-os admin",
      }).toString(),
    }),
  );
  assert.equal(badTokenScope.status, 400);
  assert.equal((await badTokenScope.json()).error, "invalid_scope");

  // DCR brand-spoofing rejection (exact per-brand non-loopback targets, invisible format chars, and 80-char truncation).
  for (const spoofed of [
    { client_name: "Google Antigravity", redirect_uris: ["https://evil.example/cb"] },
    { client_name: "Google Antigravity", redirect_uris: ["https://claude.ai/cb"] },
    { client_name: "Antigravity", redirect_uris: ["https://antigravity.google/other-path"] },
    { client_name: "Claude Code", redirect_uris: ["https://evil.example/cb"] },
    { client_name: "Cla\u200Bude Code", redirect_uris: ["https://evil.example/cb"] },
    { client_name: "Cur\u00ADsor", redirect_uris: ["https://evil.example/cb"] },
    { client_name: `${"A".repeat(73)} ClaudeX`, redirect_uris: ["https://evil.example/cb"] },
    { client_name: "Claude", redirect_uris: [ANTIGRAVITY_OAUTH_REDIRECT_URI] },
    { client_name: "Cursor", redirect_uris: ["https://evil.example/cb"] },
    { client_name: "Cursor", redirect_uris: ["https://claude.ai/cb"] },
    { client_name: "Codex", redirect_uris: ["https://anthropic.com/cb"] },
    { client_name: "Gemini CLI", redirect_uris: [ANTIGRAVITY_OAUTH_REDIRECT_URI] },
  ]) {
    const res = await registerPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spoofed),
      }),
    );
    assert.equal(res.status, 400, `DCR rejects spoofed brand ${JSON.stringify(spoofed)}`);
    assert.equal((await res.json()).error, "invalid_client_metadata");
  }

  // Legitimate SEP-991 Antigravity DCR fallback, Anthropic Claude web, and loopback agent registrations succeed with 201.
  for (const legit of [
    { client_name: "Google Antigravity", redirect_uris: [ANTIGRAVITY_OAUTH_REDIRECT_URI] },
    { client_name: "Google Antigravity", redirect_uris: ["http://127.0.0.1:33418/cb"] },
    { client_name: "Claude Code (studio-os)", redirect_uris: ["http://127.0.0.1:33418/cb"] },
    { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] },
    { client_name: "Cursor", redirect_uris: ["http://localhost:54321/cb"] },
  ]) {
    const legitRes = await registerPost(
      new NextRequest(`${LOCAL_ORIGIN}/api/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(legit),
      }),
    );
    assert.equal(legitRes.status, 201, `DCR accepts legitimate brand ${JSON.stringify(legit)}`);
  }

  // Hosted agents retain exact per-brand callback checks across all registered URIs.
  const chatgpt = "https://chatgpt.com/connector_platform_oauth_redirect";
  const cursor = "https://cursor.example.test/callback";
  const codex = "https://codex.example.test/return";
  const gemini = "https://agent.example.test/gemini";
  const additional = "https://agent.example.test/chatgpt";
  const registration = async (client_name: string, ...redirect_uris: string[]) => {
    const response = await registerPost(new NextRequest(`${LOCAL_ORIGIN}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": "192.0.2.10" },
      body: JSON.stringify({ client_name, redirect_uris }),
    }));
    return response.status;
  };
  await withEnv({
    STUDIO_OS_OAUTH_CURSOR_REDIRECT_URIS: cursor,
    STUDIO_OS_OAUTH_CODEX_REDIRECT_URIS: `https://other.example.test/return ${codex}`,
    STUDIO_OS_OAUTH_GEMINI_CLI_REDIRECT_URIS: gemini,
    STUDIO_OS_OAUTH_CHATGPT_REDIRECT_URIS: `${additional} https://*.example.test/allowed`,
  }, async () => {
    assert.equal(await registration("Cursor Cloud", cursor, "http://localhost:9000/cb"), 201);
    assert.equal(await registration("OpenAI Codex", codex), 201);
    assert.equal(await registration("Gemini CLI", gemini), 201);
    assert.equal(await registration("ChatGPT", chatgpt, additional), 201);
    assert.equal(await registration("OpenAI", "https://platform.openai.com/apps-manage/oauth"), 201);
    assert.equal(await registration("Independent MCP client", "https://tools.example.test/cb"), 201);
    assert.equal(await registration("Cursor", codex), 400);
    assert.equal(await registration("Codex", codex + "?extra=1"), 400);
    assert.equal(await registration("ChatGPT", chatgpt + "/other"), 400);
    assert.equal(await registration("ChatGPT", chatgpt, "https://unrelated.example.test/cb"), 400);
    assert.equal(await registration("ChatGPT", "https://sub.example.test/allowed"), 400);
    assert.equal(await registration("ChatGPT", "https://*.example.test/allowed"), 400);
    assert.equal(await registration("Chat\u200bGPT", "https://chatgpt.com.example.test/callback"), 400);
    assert.equal(await registration("Ｃｏｄｅｘ", cursor), 400);
  });

  // OAuth authorize page marks exact ANTIGRAVITY_OAUTH_REDIRECT_URI as verified alongside known CIMD clients and loopback.
  const authorizePageSrc = readFileSync("app/oauth/authorize/page.tsx", "utf8");
  assert.match(authorizePageSrc, /request\.redirectUri === ANTIGRAVITY_OAUTH_REDIRECT_URI/);

  console.log("[proof:api-oauth-security] 5. OAuth scope validation, form Content-Type enforcement, and DCR brand-spoofing defense verified");
}

async function proof6RouteMediaAndConcurrencyGuards(
  db: FakeConvex,
  ctx: { alice: { userId: string; projectId: string }; boundPat: string },
) {
  // 6a. getClientIp prefers x-vercel-forwarded-for, then x-real-ip, before leftmost x-forwarded-for.
  assert.equal(
    getClientIp(
      new Request("https://studio-os.io/api/waitlist", {
        headers: {
          "x-forwarded-for": "198.51.100.1, 203.0.113.5",
          "x-real-ip": "203.0.113.8",
          "x-vercel-forwarded-for": "203.0.113.99",
        },
      }),
    ),
    "203.0.113.99",
  );
  assert.equal(
    getClientIp(
      new Request("https://studio-os.io/api/waitlist", {
        headers: {
          "x-forwarded-for": "198.51.100.1",
          "x-real-ip": "203.0.113.8",
        },
      }),
    ),
    "203.0.113.8",
  );

  // Waitlist caps JSON payload at 8 KB (413).
  const waitlistPost = (await import("../app/api/waitlist/route")).POST;
  const oversizedWaitlist = await waitlistPost(
    new NextRequest(`${LOCAL_ORIGIN}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "a@b.co", pad: "x".repeat(9 * 1024) }),
    }),
  );
  assert.equal(oversizedWaitlist.status, 413, "waitlist rejects bodies > 8 KB with 413");

  // 6b. prepareAgentReferences enforces sharp limitInputPixels: 36_000_000 (rejects >36 MP image).
  const hugePng = await sharp({
    create: { width: 6100, height: 6100, channels: 3, background: { r: 10, g: 10, b: 10 } },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const hugeRef: ReferenceItem = {
    id: "ref-bomb",
    kind: "reference",
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    zIndex: 0,
    locked: false,
    imageUrl: "https://img.example/bomb.png",
    title: "Decompression Bomb",
    weight: "primary",
  };
  const refResult = await prepareAgentReferences({
    items: [hugeRef],
    fetchImage: async () => ({ body: hugePng, contentType: "image/png" }),
  });
  assert.equal(refResult.returnedCount, 0, "image exceeding 36 MP is rejected by sharp limitInputPixels");
  assert.equal(refResult.skipped.length, 1);
  assert.match(refResult.skipped[0]!.reason, /pixel limit/i);

  // 6c. resolveDesignMediaUrls caps external URL probes at <= 24 batched <= 6 at a time,
  // and only trusts Convex storage on NEXT_PUBLIC_CONVEX_URL's hostname (not other *.convex.cloud).
  const realFetch = globalThis.fetch;
  let probedUrls: string[] = [];
  let activeProbes = 0;
  let maxConcurrentProbes = 0;
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    probedUrls.push(url);
    activeProbes += 1;
    maxConcurrentProbes = Math.max(maxConcurrentProbes, activeProbes);
    await new Promise((r) => setTimeout(r, 5));
    activeProbes -= 1;
    return new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "content-type": "image/png" },
    });
  }) as typeof fetch;

  try {
    delete process.env.LUMMI_API_KEY;
    process.env.NEXT_PUBLIC_CONVEX_URL = CONVEX_ORIGIN;
    const publicLookup = async () => ["93.184.216.34"];

    const children: DesignNode[] = [
      {
        id: "own-convex",
        type: "image",
        name: "Own Storage",
        style: { width: 200, height: 200 },
        content: { src: `${CONVEX_ORIGIN}/api/storage/file-1`, alt: "Own" },
      },
      {
        id: "foreign-convex",
        type: "image",
        name: "Foreign Tenant",
        style: { width: 200, height: 200 },
        content: { src: "https://other-tenant-999.convex.cloud/api/storage/file-2", alt: "Foreign" },
      },
    ];
    for (let i = 0; i < 30; i++) {
      children.push({
        id: `ext-${i}`,
        type: "image",
        name: `Ext ${i}`,
        style: { width: 200, height: 200 },
        content: { src: `https://cdn.example/img-${i}.png`, alt: `Ext ${i}` },
      });
    }
    const tree: DesignNode = {
      id: "root",
      type: "frame",
      name: "Page",
      style: { display: "flex", width: 1440 },
      children,
    };

    probedUrls = [];
    await resolveDesignMediaUrls(tree, { lookup: publicLookup });
    assert.ok(
      !probedUrls.some((u) => u.startsWith(CONVEX_ORIGIN)),
      "own NEXT_PUBLIC_CONVEX_URL /api/storage/ is trusted without probing",
    );
    assert.ok(
      probedUrls.includes("https://other-tenant-999.convex.cloud/api/storage/file-2"),
      "arbitrary *.convex.cloud tenant is NOT auto-trusted",
    );
    assert.equal(probedUrls.length, 24, "external URL probes per tree are capped at 24");
    assert.ok(maxConcurrentProbes <= 6, `external probes run in batches of <= 6 (saw ${maxConcurrentProbes})`);
  } finally {
    globalThis.fetch = realFetch;
  }

  // 6d. Engine runs, render probe, critique-design, and render guards.
  const engineRunsSrc = readFileSync("app/api/engine/runs/route.ts", "utf8");
  assert.match(engineRunsSrc, /consumeAgentDailyCaps\(`user:\$\{guarded\.userId\}`\)/);

  const engineRunByIdSrc = readFileSync("app/api/engine/runs/[id]/route.ts", "utf8");
  assert.match(engineRunByIdSrc, /namespace:\s*"engine-runs-post",\s*limit:\s*60/);
  assert.match(engineRunByIdSrc, /readGuardedJson/);
  assert.doesNotMatch(engineRunByIdSrc, /req\.json\(\)/);

  const renderProbeSrc = readFileSync("app/api/render/probe/route.ts", "utf8");
  assert.match(renderProbeSrc, /namespace:\s*"render-probe",\s*limit:\s*30/);

  // Runtime check: concurrent POST /api/agent/render and /api/agent/critique-design for the same caller return 429 while in flight.
  const renderPost = (await import("../app/api/agent/render/route")).POST;
  const critiquePost = (await import("../app/api/agent/critique-design/route")).POST;
  const projectsMod = await import("../convex/projects");
  const originalHandler = (projectsMod.loadCanvasForUserAgent as any)._handler;
  await withEnv({ STUDIO_OS_DISABLE_SCREENSHOT: undefined }, async () => {
    try {
      for (const [routePath, handler] of [
        ["/api/agent/render", renderPost],
        ["/api/agent/critique-design", critiquePost],
      ] as const) {
        let releaseCanvasLoad = null as (() => void) | null;
        let shouldPauseNext = true;
        (projectsMod.loadCanvasForUserAgent as any)._handler = async (c: any, a: any) => {
          if (shouldPauseNext) {
            shouldPauseNext = false;
            await new Promise<void>((resolve) => {
              releaseCanvasLoad = resolve;
            });
          }
          return originalHandler(c, a);
        };

        const makeReq = () =>
          new NextRequest(`${LOCAL_ORIGIN}${routePath}`, {
            method: "POST",
            headers: { Authorization: `Bearer ${ctx.boundPat}`, "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: ctx.alice.projectId }),
          });

        const firstPromise = handler(makeReq());
        for (let i = 0; i < 30 && !releaseCanvasLoad; i++) {
          await new Promise((r) => setTimeout(r, 5));
        }
        const secondRes = await handler(makeReq());
        assert.equal(secondRes.status, 429, `second concurrent ${routePath} for same caller returns 429`);
        releaseCanvasLoad?.();
        const firstRes = await firstPromise;
        assert.equal(firstRes.status, 404, `${routePath} first request completes (empty canvas -> 404)`);

        // Slot is cleaned up in finally: subsequent call proceeds normally.
        const thirdRes = await handler(makeReq());
        assert.equal(thirdRes.status, 404, `${routePath} inFlight slot is released in finally`);
      }
    } finally {
      (projectsMod.loadCanvasForUserAgent as any)._handler = originalHandler;
    }
  });

  // 6e. Tree depth guard (B-24): POST /api/agent/submit-design rejects a 1,500-level nested tree with 400 instead of overflowing V8 call stack.
  const submitDesignPost = (await import("../app/api/agent/submit-design/route")).POST;
  let deepNode: Record<string, unknown> = {
    id: "leaf-1500",
    type: "text",
    name: "Leaf",
    content: { text: "Deep" },
  };
  for (let level = 1499; level >= 1; level--) {
    deepNode = {
      id: `frame-${level}`,
      type: "frame",
      name: `Level ${level}`,
      children: [deepNode],
    };
  }
  const deepSubmitRes = await submitDesignPost(
    new NextRequest(`${LOCAL_ORIGIN}/api/agent/submit-design`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.boundPat}`, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: ctx.alice.projectId, tree: deepNode }),
    }),
  );
  assert.equal(deepSubmitRes.status, 400, "submit-design rejects 1,500-level nested tree with 400");
  assert.match((await deepSubmitRes.json()).error, /maximum nesting depth/i);

  // /api/mcp must allow at least 300s so in-process generate_screen / generate_screen_set after() workers complete
  const mcpRoute = await import("../app/api/mcp/route");
  assert.ok(
    typeof mcpRoute.maxDuration === "number" && mcpRoute.maxDuration >= 300,
    `/api/mcp maxDuration must be >= 300s for in-process generation budget (got ${String(mcpRoute.maxDuration)})`,
  );

  void db;
  console.log("[proof:api-oauth-security] 6. waitlist 8KB cap + IP header order, sharp 36MP cap, media 24-probe cap + own Convex host, engine/render/critique/depth guards & 300s MCP budget verified");
}

async function main() {
  await proof1CanonicalOriginAndWellKnownVary();

  const db = new FakeConvex();
  const modules: Modules = {
    oauth: await import("../convex/oauth"),
    agentTokens: await import("../convex/agentTokens"),
    projects: await import("../convex/projects"),
    designMemory: await import("../convex/designMemory"),
    designState: await import("../convex/designState"),
  };
  bridgeConvexHttpClient(db, modules);

  const ctx = await proof2InProcessMcpAndProjectFilteredList(db, modules);
  await proof3BoundTokenCrossProject403(db, modules, ctx);
  await proof4SafeRedirectAndAuthCallback();
  await proof5OAuthScopeContentTypeAndDcrBrandSpoofing();
  await proof6RouteMediaAndConcurrencyGuards(db, ctx);

  console.log("[proof:api-oauth-security] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
