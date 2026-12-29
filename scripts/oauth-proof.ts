/**
 * Proof gate: OAuth sign-in for MCP clients (plan 033).
 *
 * Pure rules (PKCE, redirect URIs) and, in later sections, the real convex/oauth handlers on
 * FakeConvex, the route handlers, and the MCP SDK client end to end.
 *
 * Run: npm run proof:oauth
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { isValidCodeVerifier, s256Challenge, verifyPkceS256 } from "../lib/oauth/pkce";
import { ANTIGRAVITY_CIMD_CLIENT_ID, ANTIGRAVITY_OAUTH_REDIRECT_URI } from "../lib/oauth/known-clients";
import { isAllowedRedirectUri, matchesRegisteredRedirectUri } from "../lib/oauth/redirect-uri";
import { buildAuthorizationServerMetadata, buildProtectedResourceMetadata } from "../lib/oauth/metadata";
import { OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema } from "@modelcontextprotocol/sdk/shared/auth.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { installConvexAuthStub, FakeConvex, seedOwner } from "./lib/fake-convex";
import { hashAgentAccessToken } from "../lib/agent/agent-token";
import { authorizePathForSignIn, buildAuthorizeRedirect, checkAuthorizeRequest } from "../lib/oauth/authorize";
import { safeRedirectPath } from "../lib/utils";
import { readCappedBody } from "../lib/oauth/http";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret";
process.env.NEXT_PUBLIC_CONVEX_URL = "https://oauth-proof-123.convex.cloud";
process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";
const SECRET = "proof-secret";

const ORIGIN = "http://localhost:3000";

// RFC 7636 Appendix B.
const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

async function pkceCases() {
  assert.equal(await s256Challenge(RFC_VERIFIER), RFC_CHALLENGE);
  assert.equal(await verifyPkceS256(RFC_VERIFIER, RFC_CHALLENGE), true);
  assert.equal(await verifyPkceS256(`${RFC_VERIFIER.slice(0, -1)}A`, RFC_CHALLENGE), false, "wrong verifier");
  assert.equal(await verifyPkceS256(RFC_VERIFIER, RFC_VERIFIER), false, "plain: challenge equal to verifier");
  assert.equal(await verifyPkceS256(RFC_VERIFIER, ""), false, "missing challenge");
  assert.equal(isValidCodeVerifier("short"), false);
  assert.equal(isValidCodeVerifier("a".repeat(129)), false);
  console.log("[proof:oauth] pkce: RFC 7636 vector, wrong verifier, plain and missing challenge");
}

function redirectUriCases() {
  const accepted = [
    "http://localhost/callback",
    "http://localhost:5173/callback",
    "http://127.0.0.1:33418/oauth/callback",
    "http://[::1]:8080/cb",
    "https://claude.ai/api/mcp/auth_callback",
    "https://example.com/cb?x=1",
  ];
  const refused = [
    "http://localhost.evil.com/cb",
    "http://127.0.0.1@evil.com/cb",
    "http://user:pw@localhost/cb",
    "https://x/#frag",
    "http://localhost/cb#frag",
    "myapp://cb",
    "http://example.com/cb",
    "javascript:alert(1)",
    "not a url",
    "",
  ];
  for (const uri of accepted) assert.equal(isAllowedRedirectUri(uri), true, `accepts ${uri}`);
  for (const uri of refused) assert.equal(isAllowedRedirectUri(uri), false, `refuses ${uri}`);

  const registered = ["http://127.0.0.1:33418/callback", "https://claude.ai/api/mcp/auth_callback"];
  assert.equal(matchesRegisteredRedirectUri(registered, "http://127.0.0.1:33418/callback"), true);
  assert.equal(matchesRegisteredRedirectUri(registered, "http://127.0.0.1:50000/callback"), true, "loopback port may differ");
  assert.equal(matchesRegisteredRedirectUri(registered, "http://127.0.0.1:50000/other"), false, "loopback path must match");
  assert.equal(matchesRegisteredRedirectUri(registered, "http://localhost:33418/callback"), false, "loopback host must match");
  assert.equal(matchesRegisteredRedirectUri(registered, "https://claude.ai/api/mcp/auth_callback"), true);
  assert.equal(matchesRegisteredRedirectUri(registered, "https://claude.ai/api/mcp/auth_callback/"), false, "https path exact");
  assert.equal(matchesRegisteredRedirectUri(registered, "https://claude.ai:8443/api/mcp/auth_callback"), false, "https port exact");
  assert.equal(matchesRegisteredRedirectUri(registered, "https://evil.com/api/mcp/auth_callback"), false);
  console.log("[proof:oauth] redirect URIs: loopback and https accepted, the rest refused; loopback port may differ");
}

/** Maps an endpoint URL on ORIGIN to the app router file that serves it. */
function routeFileFor(url: string): string | null {
  const path = new URL(url).pathname;
  for (const candidate of [join("app", path, "route.ts"), join("app", path, "page.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function metadataCases() {
  const { GET: getResource } = await import("../app/.well-known/oauth-protected-resource/route");
  const { GET: getResourceSuffixed } = await import("../app/.well-known/oauth-protected-resource/api/mcp/route");
  const { GET: getServer } = await import("../app/.well-known/oauth-authorization-server/route");

  for (const get of [getResource, getResourceSuffixed]) {
    const res = get(new Request(`${ORIGIN}/.well-known/oauth-protected-resource`));
    assert.equal(res.headers.get("cache-control"), "public, max-age=300");
    const body = OAuthProtectedResourceMetadataSchema.parse(await res.json());
    assert.equal(body.resource, `${ORIGIN}/api/mcp`);
    assert.deepEqual(body.authorization_servers, [ORIGIN]);
    assert.deepEqual(body.scopes_supported, ["studio-os"]);
  }

  const server = OAuthMetadataSchema.parse(
    await getServer(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`)).json(),
  );
  assert.deepEqual(server, buildAuthorizationServerMetadata(ORIGIN));
  assert.equal(server.issuer, ORIGIN);
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(server.token_endpoint_auth_methods_supported, ["none"]);
  assert.equal(server.client_id_metadata_document_supported, false);
  assert.deepEqual(buildProtectedResourceMetadata(ORIGIN).authorization_servers, [server.issuer]);

  const endpoints = [
    server.authorization_endpoint,
    server.token_endpoint,
    server.registration_endpoint!,
    server.revocation_endpoint!,
    buildProtectedResourceMetadata(ORIGIN).resource,
  ];
  for (const url of endpoints) {
    assert.ok(routeFileFor(url), `no route file serves ${url}`);
  }

  const proxySrc = readFileSync("proxy.ts", "utf8");
  assert.match(proxySrc, /PUBLIC_PREFIXES = \[[^\]]*"\/\.well-known"[^\]]*"\/oauth"/);
  console.log("[proof:oauth] metadata: documents parse with the SDK schemas, every endpoint has a route file, proxy lets them through");
}

type Modules = Record<string, Record<string, unknown>>;

const rateLimitCalls: Array<{ route: string; subjectKey: string; limit: number }> = [];
/** Convex functions ("module:function") the bridge makes throw, to stand in for an outage. */
const failingFunctions = new Set<string>();

/**
 * Routes `ConvexHttpClient` calls made by the route handlers to the real convex/* handlers on
 * FakeConvex. Service-secret calls run with no identity; `setAuth(userId)` signs in as that user.
 */
function bridgeConvexHttpClient(db: FakeConvex, modules: Modules) {
  const proto = ConvexHttpClient.prototype as any;
  const call = async function (this: any, ref: unknown, args: Record<string, unknown> = {}) {
    const [moduleName, fnName] = getFunctionName(ref as any).split(":");
    if (moduleName === "providerSecurity") {
      rateLimitCalls.push({ route: String(args.route), subjectKey: String(args.subjectKey), limit: Number(args.limit) });
      return { allowed: true, retryAfterMs: 0, remaining: 1 };
    }
    if (failingFunctions.has(`${moduleName}:${fnName}`)) throw new Error("proof: Convex unavailable");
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

function formRequest(path: string, fields: Record<string, string>): NextRequest {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.7" },
    body: new URLSearchParams(fields).toString(),
  });
}

function jsonRequest(path: string, body: unknown): NextRequest {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.7" },
    body: JSON.stringify(body),
  });
}

async function endpointCases(db: FakeConvex, oauth: any) {
  const register = (await import("../app/api/oauth/register/route")).POST;
  const token = (await import("../app/api/oauth/token/route")).POST;
  const revoke = (await import("../app/api/oauth/revoke/route")).POST;
  const RESOURCE = `${ORIGIN}/api/mcp`;
  const REDIRECT = "http://127.0.0.1:33418/callback";

  // Registration.
  const refusedRegistrations: Array<[unknown, string]> = [
    [{ redirect_uris: ["myapp://cb"] }, "invalid_redirect_uri"],
    [{ redirect_uris: ["http://example.com/cb"] }, "invalid_redirect_uri"],
    [{ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" }, "invalid_client_metadata"],
    [{ redirect_uris: [REDIRECT], grant_types: ["client_credentials"] }, "invalid_client_metadata"],
    [{ client_name: "no uris" }, "invalid_client_metadata"],
    [{ redirect_uris: Array.from({ length: 11 }, (_, i) => `http://127.0.0.1/cb${i}`) }, "invalid_redirect_uri"],
  ];
  for (const [body, error] of refusedRegistrations) {
    const res = await register(jsonRequest("/api/oauth/register", body));
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json()).error, error);
  }
  const registered = await register(
    jsonRequest("/api/oauth/register", { client_name: "Claude Code (studio-os)", redirect_uris: [REDIRECT] }),
  );
  assert.equal(registered.status, 201);
  const clientInfo = await registered.json();
  assert.match(clientInfo.client_id, /^soc_[0-9a-f]{32}$/);
  assert.equal(clientInfo.token_endpoint_auth_method, "none");
  assert.equal(clientInfo.client_secret, undefined, "no client secret is issued");
  const clientId: string = clientInfo.client_id;

  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  const verifier = "proof-verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
  const challenge = await s256Challenge(verifier);
  const approve = async (overrides: Record<string, unknown> = {}) => {
    db.as(alice.userId);
    const { code } = await db.run<{ code: string }>(oauth.approve, {
      clientId,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
      projectId: alice.projectId,
      resource: RESOURCE,
      ...overrides,
    });
    db.as(null);
    return code;
  };
  const exchange = (code: string, overrides: Record<string, string> = {}) =>
    token(
      formRequest("/api/oauth/token", {
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
        ...overrides,
      }),
    );
  const expectError = async (res: Response, error: string, label: string) => {
    assert.equal(res.status, 400, label);
    const body = await res.json();
    assert.equal(body.error, error, label);
    return body;
  };

  // Approve refuses an unknown client, an unregistered redirect URI, a project the user cannot read
  // and a challenge that is not S256.
  db.as(alice.userId);
  assert.match(await db.fails(oauth.approve, { clientId: "soc_nope", redirectUri: REDIRECT, codeChallenge: challenge }), /INVALID_CLIENT/);
  assert.match(await db.fails(oauth.approve, { clientId, redirectUri: "https://evil.com/cb", codeChallenge: challenge }), /INVALID_REDIRECT_URI/);
  assert.match(await db.fails(oauth.approve, { clientId, redirectUri: REDIRECT, codeChallenge: verifier }), /INVALID_CODE_CHALLENGE/);
  assert.match(
    await db.fails(oauth.approve, { clientId, redirectUri: REDIRECT, codeChallenge: challenge, projectId: bob.projectId }),
    /PROJECT_FORBIDDEN/,
  );
  const bobShared = db.insertRaw("projects", {
    ownerId: bob.userId,
    name: "bob's shared project",
    slug: "bob-shared",
    visibility: "shared",
    status: "active",
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  assert.match(
    await db.fails(oauth.approve, { clientId, redirectUri: REDIRECT, codeChallenge: challenge, projectId: bobShared }),
    /PROJECT_FORBIDDEN/,
    "a project shared by another user cannot be bound (owner-only, like a PAT)",
  );
  db.as(null);
  assert.match(await db.fails(oauth.approve, { clientId, redirectUri: REDIRECT, codeChallenge: challenge }), /UNAUTHENTICATED/);

  // The happy path, then the same code again.
  const code = await approve();
  const first = await exchange(code);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const tokens = await first.json();
  assert.match(tokens.access_token, /^sos_oat_[0-9a-f]{64}$/);
  assert.match(tokens.refresh_token, /^sos_ort_[0-9a-f]{64}$/);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, "studio-os");

  // Presenting a spent code again is refused and revokes the grant that code issued.
  const replayed = await approve();
  const replayedTokens = await (await exchange(replayed)).json();
  await expectError(await exchange(replayed), "invalid_grant", "code used twice");
  assert.equal(
    await hashAgentAccessToken(replayedTokens.access_token).then((tokenHash) =>
      db.run(oauth.resolveAccessToken, { tokenHash, serviceSecret: SECRET }),
    ),
    null,
    "a replayed code revokes the grant it issued",
  );

  // Rate limits: the token endpoint keys its per-client budget by IP too; revoke is limited by IP.
  assert.ok(rateLimitCalls.some((c) => c.route === "oauth-token" && c.subjectKey === `ip:203.0.113.7|client:${clientId}`));
  assert.ok(rateLimitCalls.some((c) => c.route === "oauth-token-ip" && c.subjectKey === "ip:203.0.113.7"));
  assert.ok(!rateLimitCalls.some((c) => c.subjectKey === `client:${clientId}`), "no budget a stranger can exhaust by client_id alone");
  assert.ok(rateLimitCalls.some((c) => c.route === "oauth-register" && c.subjectKey === "ip:203.0.113.7"));

  // A chunked body with no Content-Length: the reader stops as soon as it passes 16 KB.
  let chunksPulled = 0;
  const chunked = new Request(`${ORIGIN}/api/oauth/token`, {
    method: "POST",
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled > 64) controller.close();
        else controller.enqueue(new Uint8Array(1024).fill(120));
      },
    }),
    duplex: "half",
  } as RequestInit);
  assert.equal(chunked.headers.get("content-length"), null);
  assert.equal(await readCappedBody(chunked), null, "chunked body over 16 KB");
  assert.ok(chunksPulled <= 18, `reader stopped early (pulled ${chunksPulled} of 64 chunks)`);
  const split = new TextEncoder().encode("token=é");
  const small = new Request(`${ORIGIN}/api/oauth/revoke`, {
    method: "POST",
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(split.slice(0, split.length - 1));
        controller.enqueue(split.slice(split.length - 1));
        controller.close();
      },
    }),
    duplex: "half",
  } as RequestInit);
  assert.equal(await readCappedBody(small), "token=é", "a character split across chunks decodes whole");

  // Bodies over 16 KB are refused.
  const oversized = "x".repeat(17 * 1024);
  await expectError(await exchange(await approve(), { pad: oversized }), "invalid_request", "token body over 16 KB");
  await expectError(await revoke(formRequest("/api/oauth/revoke", { token: oversized })), "invalid_request", "revoke body over 16 KB");
  assert.ok(rateLimitCalls.some((c) => c.route === "oauth-revoke" && c.subjectKey === "ip:203.0.113.7"));

  // The loopback port may differ between registration and the authorization request.
  const otherPort = "http://127.0.0.1:50999/callback";
  const portCode = await approve({ redirectUri: otherPort });
  assert.equal((await exchange(portCode, { redirect_uri: otherPort })).status, 200, "loopback port may differ");

  // Refusals, each with a fresh code. Every one answers invalid_grant without saying why.
  const expired = await approve();
  const codeRows = () => db.rows("oauthCodes");
  const expiredHash = await hashAgentAccessToken(expired);
  const row = codeRows().find((r) => r.codeHash === expiredHash)!;
  await db.ctx().db.patch(row._id, { expiresAt: Date.now() - 1 });
  await expectError(await exchange(expired), "invalid_grant", "code after 60 s");

  const badVerifier = await approve();
  const wrongVerifierBody = await expectError(
    await exchange(badVerifier, { code_verifier: `${verifier.slice(0, -1)}X` }),
    "invalid_grant",
    "wrong verifier",
  );
  assert.equal(wrongVerifierBody.error_description, undefined, "the error does not say which check failed");
  await expectError(await exchange(badVerifier), "invalid_grant", "a code spent on a failed attempt stays spent");

  await expectError(await exchange(await approve(), { redirect_uri: "http://127.0.0.1:33418/other" }), "invalid_grant", "redirect_uri mismatch");
  await expectError(await exchange(await approve(), { client_id: "soc_00000000000000000000000000000000" }), "invalid_grant", "wrong client_id");
  await expectError(await exchange(await approve(), { resource: "http://localhost:3000/api/other" }), "invalid_target", "resource at token");
  await expectError(await exchange(await approve({ resource: "http://evil.example/api/mcp" })), "invalid_grant", "resource stored at authorize");
  await expectError(
    await token(formRequest("/api/oauth/token", { grant_type: "password", client_id: clientId, username: "a", password: "b" })),
    "unsupported_grant_type",
    "grant_type",
  );
  await expectError(
    await token(formRequest("/api/oauth/token", { grant_type: "authorization_code", client_id: clientId, code: "x" })),
    "invalid_request",
    "missing verifier",
  );

  // Access token resolution.
  const resolve = (accessToken: string) =>
    hashAgentAccessToken(accessToken).then((tokenHash) => db.run(oauth.resolveAccessToken, { tokenHash, serviceSecret: SECRET }));
  const resolved = await resolve(tokens.access_token);
  assert.equal(resolved.userId, alice.userId);
  assert.equal(resolved.projectId, alice.projectId, "the grant is bound to the approved project");
  assert.ok(resolved.expiresAt > Date.now() + 3500 * 1000 && resolved.expiresAt <= Date.now() + 3600 * 1000);
  await assert.rejects(() => db.run(oauth.resolveAccessToken, { tokenHash: "x", serviceSecret: "wrong" }), /FORBIDDEN/);

  // Refresh rotates both tokens; the old access token stops working.
  const refresh = (refreshToken: string, overrides: Record<string, string> = {}) =>
    token(formRequest("/api/oauth/token", { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, ...overrides }));
  const rotatedRes = await refresh(tokens.refresh_token);
  assert.equal(rotatedRes.status, 200);
  const rotated = await rotatedRes.json();
  assert.notEqual(rotated.access_token, tokens.access_token);
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);
  assert.equal(await resolve(tokens.access_token), null, "the previous access token is replaced");
  assert.equal((await resolve(rotated.access_token)).userId, alice.userId);
  await expectError(await refresh(rotated.refresh_token, { client_id: "soc_00000000000000000000000000000000" }), "invalid_grant", "refresh with another client");

  // Replaying the rotated-away refresh token revokes the grant, including its live access token.
  await expectError(await refresh(tokens.refresh_token), "invalid_grant", "refresh replay");
  assert.equal(await resolve(rotated.access_token), null, "replay revokes the live access token");
  await expectError(await refresh(rotated.refresh_token), "invalid_grant", "replay revokes the current refresh token");

  // Any spent refresh token counts, not only the last one: three rotations, then the first token.
  const chain = [await (await exchange(await approve())).json()];
  for (let i = 0; i < 3; i++) {
    const next = await refresh(chain[chain.length - 1].refresh_token);
    assert.equal(next.status, 200, `rotation ${i + 1}`);
    chain.push(await next.json());
  }
  const chainAccessHash = await hashAgentAccessToken(chain[3].access_token);
  const chainGrant = db.rows("oauthGrants").find((g) => g.accessTokenHash === chainAccessHash)!;
  assert.equal(db.rows("oauthSpentRefreshTokens").filter((r) => r.grantId === chainGrant._id).length, 3);
  assert.equal((await resolve(chain[3].access_token)).userId, alice.userId);
  await expectError(await refresh(chain[0].refresh_token), "invalid_grant", "refresh token three rotations old");
  assert.equal(await resolve(chain[3].access_token), null, "an old spent refresh token revokes the grant");
  await expectError(await refresh(chain[3].refresh_token), "invalid_grant", "the current refresh token dies with the grant");
  assert.equal(
    db.rows("oauthSpentRefreshTokens").filter((r) => r.grantId === chainGrant._id).length,
    0,
    "a revoked grant's spent rows are deleted",
  );

  // Expiry and status.
  const freshTokens = await (await exchange(await approve())).json();
  const grantFor = async (accessToken: string) => {
    const hash = await hashAgentAccessToken(accessToken);
    return db.rows("oauthGrants").find((g) => g.accessTokenHash === hash)!;
  };
  const grant = await grantFor(freshTokens.access_token);
  await db.ctx().db.patch(grant._id, { accessExpiresAt: Date.now() - 1 });
  assert.deepEqual(await resolve(freshTokens.access_token), { expired: true });
  await db.ctx().db.patch(grant._id, { refreshExpiresAt: Date.now() - 1 });
  await expectError(await refresh(freshTokens.refresh_token), "invalid_grant", "expired refresh token");

  const suspendTokens = await (await exchange(await approve())).json();
  await db.ctx().db.patch(alice.userId, { status: "disabled" });
  assert.equal(await resolve(suspendTokens.access_token), null, "suspended user");
  await db.ctx().db.patch(alice.userId, { status: "active" });

  // Revocation (RFC 7009): 200 for a revoked, unknown or already revoked token; 400 without a token;
  // 503 when it could not be recorded, so the client knows to retry.
  const revokeTokens = await (await exchange(await approve())).json();
  assert.equal((await revoke(formRequest("/api/oauth/revoke", { token: revokeTokens.refresh_token }))).status, 200);
  assert.equal(await resolve(revokeTokens.access_token), null, "revoked by refresh token");
  assert.equal((await revoke(formRequest("/api/oauth/revoke", { token: revokeTokens.refresh_token }))).status, 200, "already revoked");
  assert.equal((await revoke(formRequest("/api/oauth/revoke", { token: "sos_oat_unknown" }))).status, 200, "unknown token");
  await expectError(await revoke(formRequest("/api/oauth/revoke", {})), "invalid_request", "missing token");

  const outageTokens = await (await exchange(await approve())).json();
  const expect503 = async (res: Response, label: string) => {
    assert.equal(res.status, 503, label);
    assert.equal((await res.json()).error, "temporarily_unavailable", label);
  };
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  delete process.env.NEXT_PUBLIC_CONVEX_URL;
  await expect503(await revoke(formRequest("/api/oauth/revoke", { token: outageTokens.access_token })), "no Convex client");
  process.env.NEXT_PUBLIC_CONVEX_URL = convexUrl;
  delete process.env.CONVEX_INTERNAL_API_SECRET;
  await expect503(await revoke(formRequest("/api/oauth/revoke", { token: outageTokens.access_token })), "no service secret");
  process.env.CONVEX_INTERNAL_API_SECRET = SECRET;
  failingFunctions.add("oauth:revokeToken");
  await expect503(await revoke(formRequest("/api/oauth/revoke", { token: outageTokens.access_token })), "mutation throws");
  failingFunctions.delete("oauth:revokeToken");
  assert.equal((await resolve(outageTokens.access_token)).userId, alice.userId, "nothing was revoked during the outage");
  assert.equal((await revoke(formRequest("/api/oauth/revoke", { token: outageTokens.access_token }))).status, 200, "retry succeeds");
  assert.equal(await resolve(outageTokens.access_token), null);

  // Settings: listMyGrants shows only the caller's live grants; revokeGrant ends access at once.
  const listedTokens = await (await exchange(await approve({ projectId: undefined }))).json();
  db.as(alice.userId);
  const listed = await db.run<any[]>(oauth.listMyGrants, {});
  const listedGrant = await grantFor(listedTokens.access_token);
  assert.ok(listed.some((g) => g._id === listedGrant._id && g.clientName === "Claude Code (studio-os)" && g.projectId === undefined));
  assert.ok(listed.every((g) => !("accessTokenHash" in g) && !("refreshTokenHash" in g)), "no hashes leave Convex");
  db.as(bob.userId);
  assert.deepEqual(await db.run(oauth.listMyGrants, {}), []);
  assert.match(await db.fails(oauth.revokeGrant, { grantId: listedGrant._id }), /GRANT_NOT_FOUND/);
  db.as(alice.userId);
  await db.run(oauth.revokeGrant, { grantId: listedGrant._id });
  db.as(null);
  assert.equal(await resolve(listedTokens.access_token), null, "revoked in Settings");
  // Pairing from a cloud CLI must still go through owner consent + PKCE.
  const pair = (await import("../app/api/oauth/pair/route")).POST;
  const previous = process.env.STUDIO_CLOUD_ENABLED;
  const start = (overrides = {}) => pair(formRequest("/api/oauth/pair", {
    client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge,
    code_challenge_method: "S256", response_type: "code", resource: RESOURCE, scope: "studio-os", ...overrides,
  }));
  const poll = (device: string) => pair(formRequest("/api/oauth/pair", { device }));
  try {
    process.env.STUDIO_CLOUD_ENABLED = "0";
    assert.equal((await start()).status, 404);
    process.env.STUDIO_CLOUD_ENABLED = "1";
    assert.equal((await start({ resource: "https://other.invalid/api/mcp" })).status, 400);
    assert.equal((await start({ redirect_uri: "https://other.invalid/callback" })).status, 400);
    const first = await start();
    assert.equal(first.status, 201);
    const { requestId, device, confirmation } = await first.json();
    assert.match(device, /^[a-f0-9]{64}$/);
    assert.match(confirmation, /^[A-F0-9]{8}$/);
    assert.ok(!JSON.stringify(db.rows("oauthPairings")).includes(device));
    assert.deepEqual(await (await poll(device)).json(), { pending: true });
    const consent = { requestId, resource: RESOURCE, decision: { projectId: alice.projectId, confirmation } };
    assert.match(await db.fails(oauth.decidePair, consent), /UNAUTHENTICATED/);
    db.as(bob.userId);
    assert.match(await db.fails(oauth.decidePair, consent), /PROJECT_FORBIDDEN/);
    db.as(alice.userId);
    assert.equal(await db.run(oauth.decidePair, { ...consent, resource: "https://other.invalid/api/mcp" }), "expired");
    const wrong = { ...consent, decision: { ...consent.decision, confirmation: "BAD" } };
    assert.equal(await db.run(oauth.decidePair, wrong), "mismatch");
    assert.equal(await db.run(oauth.decidePair, consent), "approved");
    assert.equal(await db.run(oauth.decidePair, consent), "expired");
    db.as(null);
    const claimed = await (await poll(device)).json();
    assert.equal((await poll(device)).status, 400);
    const grant = await resolve((await (await exchange(claimed.code)).json()).access_token);
    assert.equal(grant.projectId, alice.projectId);
    assert.equal(grant.userId, alice.userId);
    await expectError(await exchange(claimed.code), "invalid_grant", "no code replay");
    for (const kind of ["expired", "denied", "locked", "pkce"]) {
      const row = await (await start()).json();
      db.as(alice.userId);
      const decide = (decision: unknown) => db.run(oauth.decidePair, { requestId: row.requestId, resource: RESOURCE, decision });
      if (kind === "expired") await db.ctx().db.patch(row.requestId, { expiresAt: Date.now() - 1 });
      if (kind === "denied") assert.equal(await decide("deny"), "denied");
      if (kind === "locked") for (let i = 0; i < 5; i++) assert.equal(await decide(wrong.decision), i === 4 ? "denied" : "mismatch");
      assert.equal(await decide({ confirmation: row.confirmation, projectId: alice.projectId }), kind === "pkce" ? "approved" : "expired");
      db.as(null);
      const res = await poll(row.device);
      if (kind === "pkce") await expectError(await exchange((await res.json()).code, { code_verifier: verifier + "x" }), "invalid_grant", "pairing requires PKCE");
      else assert.equal(res.status, 400);
    }
    console.log("[proof:oauth] cloud pairing: explicit owner consent, project scope, expiry, retry cap, denial, PKCE and single use");
  } finally {
    db.as(null);
    if (previous === undefined) delete process.env.STUDIO_CLOUD_ENABLED;
    else process.env.STUDIO_CLOUD_ENABLED = previous;
  }


  console.log(
    "[proof:oauth] endpoints: registration rules, single-use 60 s codes bound to client, redirect URI, verifier and resource; " +
      "refresh rotation with reuse detection; expiry, suspension, revocation and Settings grants",
  );
  return { clientId, alice, bob, verifier, challenge, REDIRECT, RESOURCE };
}

async function consentCases() {
  const challenge = await s256Challenge(RFC_VERIFIER);
  const client = { redirectUris: ["http://localhost:5173/callback"] };
  const base = {
    response_type: "code",
    client_id: "soc_0123456789abcdef0123456789abcdef",
    redirect_uri: "http://localhost:5173/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${ORIGIN}/api/mcp`,
  };
  const check = (overrides: Record<string, string | null>, known = client) => {
    const params = new URLSearchParams(base);
    for (const [key, value] of Object.entries(overrides)) {
      if (value === null) params.delete(key);
      else params.set(key, value);
    }
    return checkAuthorizeRequest(params, known, ORIGIN);
  };

  assert.equal(check({}).kind, "ok");
  assert.equal(check({ redirect_uri: "http://localhost:6000/callback" }).kind, "ok", "loopback port may differ");
  assert.equal(check({ resource: null }).kind, "ok", "resource is optional");
  // Unknown client or redirect URI: shown on the page, never redirected to.
  assert.equal(check({}, null as any).kind, "show-error");
  assert.equal(check({ redirect_uri: "https://evil.com/callback" }).kind, "show-error");
  assert.equal(check({ client_id: null }, null as any).kind, "show-error");
  const redirected = (overrides: Record<string, string | null>) => {
    const result = check(overrides);
    assert.equal(result.kind, "redirect-error", JSON.stringify(overrides));
    return result.kind === "redirect-error" ? result.error : "";
  };
  assert.equal(redirected({ response_type: "token" }), "unsupported_response_type");
  assert.equal(redirected({ code_challenge_method: "plain" }), "invalid_request");
  assert.equal(redirected({ code_challenge: null }), "invalid_request");
  assert.equal(redirected({ resource: `${ORIGIN}/api/other` }), "invalid_target");

  assert.equal(
    buildAuthorizeRedirect("http://127.0.0.1:1234/cb?keep=1", { code: "c", state: "s t", iss: ORIGIN, error: undefined }),
    "http://127.0.0.1:1234/cb?keep=1&code=c&state=s+t&iss=http%3A%2F%2Flocalhost%3A3000",
  );

  // Sign-in returns to the consent page: the login page reads `next` with searchParams.get and
  // passes it through safeRedirectPath.
  const consentPath = authorizePathForSignIn(new URLSearchParams(base));
  assert.match(consentPath, /redirect_uri=http%3A%2F%2Flocalhost%3A5173%2Fcallback/);
  const loginUrl = new URL(`${ORIGIN}/auth/login?next=${encodeURIComponent(consentPath)}`);
  assert.equal(safeRedirectPath(loginUrl.searchParams.get("next")), consentPath);
  // A client that did not encode its redirect_uri still gets back to the consent page.
  const raw = new URL(`${ORIGIN}/oauth/authorize?client_id=soc_x&redirect_uri=http://localhost:5173/callback`);
  const rawPath = authorizePathForSignIn(raw.searchParams);
  assert.equal(safeRedirectPath(rawPath), rawPath);

  const panelSrc = readFileSync("app/canvas-v1/components/AgentConnectPanel.tsx", "utf8");
  assert.match(panelSrc, /connectInstructions/);
  assert.doesNotMatch(panelSrc, /api\.agentTokens\.create/, "editor panel has no personal access token creation");
  const instructionsSrc = readFileSync("lib/agent/connect-instructions.ts", "utf8");
  assert.match(instructionsSrc, /buildClaudeCodeOAuthAddCommand\(mcpUrl\)/);
  const settingsSrc = readFileSync("app/(dashboard)/settings/AgentConnectionsSection.tsx", "utf8");
  assert.match(settingsSrc, /Use a token instead/);
  assert.match(settingsSrc, /api\.oauth\.listMyGrants/);
  assert.match(settingsSrc, /api\.oauth\.revokeGrant/);

  const cardSrc = readFileSync("app/oauth/authorize/ConsentCard.tsx", "utf8");
  assert.match(cardSrc, /Returns to/);
  assert.match(cardSrc, /performance\.now\(\) >= armedAt\.current/, "Allow ignores activations right after mount or tab focus");
  assert.match(cardSrc, /visibilitychange/);

  const pageSrc = readFileSync("app/oauth/authorize/page.tsx", "utf8");
  assert.match(pageSrc, /<React\.Suspense>/, "useSearchParams sits inside Suspense");
  console.log("[proof:oauth] consent: request checks, no redirect to unknown URIs, sign-in returns to the consent page");
}

type RouteHandler = (req: any) => Promise<Response> | Response;

/** In-process fetch: requests to ORIGIN go to the app router handlers, nothing leaves the process. */
async function routerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input instanceof Request ? input : String(input), init);
  const url = new URL(req.url);
  assert.equal(url.origin, ORIGIN, `unexpected request to ${url.href}`);
  const routes: Record<string, Record<string, unknown>> = {
    "/.well-known/oauth-protected-resource": await import("../app/.well-known/oauth-protected-resource/route"),
    "/.well-known/oauth-protected-resource/api/mcp": await import("../app/.well-known/oauth-protected-resource/api/mcp/route"),
    "/.well-known/oauth-authorization-server": await import("../app/.well-known/oauth-authorization-server/route"),
    "/api/oauth/register": await import("../app/api/oauth/register/route"),
    "/api/oauth/token": await import("../app/api/oauth/token/route"),
    "/api/oauth/revoke": await import("../app/api/oauth/revoke/route"),
    "/api/mcp": await import("../app/api/mcp/route"),
    "/api/agent/projects": await import("../app/api/agent/projects/route"),
  };
  const handler = routes[url.pathname]?.[req.method] as RouteHandler | undefined;
  if (!handler) return new Response("not found", { status: 404 });
  return handler(new NextRequest(req));
}

class ProofProvider implements OAuthClientProvider {
  info?: OAuthClientInformationMixed;
  saved?: OAuthTokens;
  verifier = "";
  authorizationUrl?: URL;
  constructor(
    readonly redirectUrl = "http://127.0.0.1:33418/callback",
    readonly clientName = "Proof client",
  ) {}
  get clientMetadata() {
    return {
      client_name: this.clientName,
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
}

/** Does what the consent page does when the designer clicks Allow, and returns the redirect. */
async function approveLikeConsentPage(db: FakeConvex, oauth: any, userId: string, authorizationUrl: URL, projectId?: string) {
  const client = await db.run(oauth.getClient, { clientId: authorizationUrl.searchParams.get("client_id") ?? "" });
  const check = checkAuthorizeRequest(authorizationUrl.searchParams, client, ORIGIN);
  assert.equal(check.kind, "ok", JSON.stringify(check));
  if (check.kind !== "ok") throw new Error("unreachable");
  db.as(userId);
  const { code } = await db.run<{ code: string }>(oauth.approve, {
    clientId: check.request.clientId,
    redirectUri: check.request.redirectUri,
    codeChallenge: check.request.codeChallenge,
    projectId,
    resource: check.request.resource,
  });
  db.as(null);
  return new URL(buildAuthorizeRedirect(check.request.redirectUri, { code, state: check.request.state, iss: ORIGIN }));
}

async function connect(provider: ProofProvider) {
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/api/mcp`), {
    authProvider: provider,
    fetch: routerFetch,
  });
  const client = new Client({ name: "oauth-proof", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport };
}

async function endToEndCases(db: FakeConvex, oauth: any) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = routerFetch as typeof fetch;
  try {
    const carol = seedOwner(db, "carol");
    const dave = seedOwner(db, "dave");

    // The challenge must use the configured origin even behind an untrusted proxy.
    const bare = await routerFetch(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-Forwarded-Host": "proxy.invalid",
        "X-Forwarded-Proto": "https",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(bare.status, 401);
    assert.match(bare.headers.get("www-authenticate") ?? "", /resource_metadata="http:\/\/localhost:3000\/\.well-known\/oauth-protected-resource"/);

    // A hosted public client uses the same discovery and PKCE flow without a loopback listener.
    const hosted = new ProofProvider("https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT");
    await assert.rejects(() => connect(hosted), UnauthorizedError);
    const authParams = hosted.authorizationUrl!.searchParams;
    assert.equal(authParams.get("redirect_uri"), hosted.redirectUrl);
    assert.equal(authParams.get("code_challenge_method"), "S256");
    const freshUser = db.insertRaw("users", { name: "Cloud builder", status: "active" });
    const hostedCallback = await approveLikeConsentPage(db, oauth, freshUser, hosted.authorizationUrl!);
    assert.equal(hostedCallback.origin + hostedCallback.pathname, hosted.redirectUrl);
    const hostedTransport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/api/mcp`), {
      authProvider: hosted, fetch: routerFetch,
    });
    await hostedTransport.finishAuth(hostedCallback.searchParams.get("code")!);
    const hostedSession = await connect(hosted);
    const gallery = CallToolResultSchema.parse(
      await hostedSession.client.callTool({ name: "open_canvas", arguments: { mode: "gallery" } }),
    );
    assert.equal(gallery.structuredContent?.canCreateProject, true, JSON.stringify(gallery.content));
    assert.deepEqual(gallery.structuredContent?.projects, []);
    const createTool = { name: "create_project", arguments: { name: "Cloud canvas", requestId: "cloud-first-canvas" } };
    const created = CallToolResultSchema.parse(await hostedSession.client.callTool(createTool));
    assert.equal(created.structuredContent?.projectName, "Cloud canvas", JSON.stringify(created.content));
    assert.equal(created.structuredContent?.canCreateProject, true);
    assert.deepEqual(created.structuredContent?.items, []);
    const hostedProjects = await hostedSession.client.callTool({ name: "list_projects", arguments: {} });
    assert.match(JSON.stringify(hostedProjects.content), /Cloud canvas/);
    assert.doesNotMatch(JSON.stringify(hostedProjects.content), new RegExp(carol.projectId));
    await hostedSession.client.close();
    console.log("[proof:oauth] hosted callback: isolated empty gallery, account-wide creation, canvas opened");

    // The SDK client discovers, registers and asks for the browser.
    const provider = new ProofProvider();
    await assert.rejects(() => connect(provider), UnauthorizedError);
    assert.ok(provider.authorizationUrl, "the client asked to open the browser");
    assert.match(provider.info?.client_id ?? "", /^soc_/);
    assert.equal(provider.authorizationUrl!.origin + provider.authorizationUrl!.pathname, `${ORIGIN}/oauth/authorize`);
    assert.equal(provider.authorizationUrl!.searchParams.get("resource"), `${ORIGIN}/api/mcp`);

    // The designer allows it for one project; the client finishes with the code.
    const callback = await approveLikeConsentPage(db, oauth, carol.userId, provider.authorizationUrl!, carol.projectId);
    assert.equal(callback.searchParams.get("iss"), ORIGIN);
    const pending = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/api/mcp`), { authProvider: provider, fetch: routerFetch });
    await pending.finishAuth(callback.searchParams.get("code")!);
    assert.match(provider.saved?.access_token ?? "", /^sos_oat_/);

    const { client } = await connect(provider);
    const restricted = await client.callTool(createTool);
    assert.equal(restricted.isError, true, "single-project consent cannot create projects");
    const tools = await client.listTools();
    assert.ok(tools.tools.some((tool) => tool.name === "list_projects"), "tools are listed with the OAuth access token");
    const listed = await client.callTool({ name: "list_projects", arguments: {} });
    assert.notEqual(listed.isError, true, JSON.stringify(listed));
    assert.match(JSON.stringify(listed.content), new RegExp(carol.projectId));
    await client.close();

    // Project binding is enforced exactly like a bound personal access token.
    const { authorizeAgentProjectAccess, authorizeAgentRequest } = await import("../lib/agent/agent-api-auth");
    const bearer = (token: string) =>
      new Request(`${ORIGIN}/api/agent/canvas`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    const access = provider.saved!.access_token;
    const own = await authorizeAgentProjectAccess(bearer(access), carol.projectId);
    assert.equal(own.ok, true, JSON.stringify(own));
    const other = await authorizeAgentProjectAccess(bearer(access), dave.projectId);
    assert.deepEqual(other.ok ? null : other.status, 403);

    // Expired access token: 401 invalid_token on /api/mcp and "Token expired" on /api/agent/*.
    const grant = db.rows("oauthGrants").find((g) => g.userId === carol.userId)!;
    await db.ctx().db.patch(grant._id, { accessExpiresAt: Date.now() - 1 });
    const expiredAgent = await authorizeAgentRequest(bearer(access));
    assert.deepEqual(expiredAgent, { ok: false, status: 401, error: "Token expired" });
    const expiredMcp = await routerFetch(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(expiredMcp.status, 401);
    assert.match(expiredMcp.headers.get("www-authenticate") ?? "", /error="invalid_token"/);

    // The client refreshes on its own and keeps working.
    const again = await connect(provider);
    assert.ok((await again.client.listTools()).tools.length > 0, "refreshed silently");
    assert.notEqual(provider.saved!.access_token, access);
    await again.client.close();

    // Revoked in Settings: the next call fails with 401 at once.
    db.as(carol.userId);
    await db.run(oauth.revokeGrant, { grantId: grant._id });
    db.as(null);
    const revoked = await authorizeAgentRequest(bearer(provider.saved!.access_token));
    assert.equal(revoked.ok ? 200 : revoked.status, 401);

    // Personal access tokens keep working on the same paths.
    const tokens = await import("../convex/agentTokens");
    db.as(carol.userId);
    const pat = await db.run<{ token: string }>(tokens.create, { name: "pat", projectId: carol.projectId });
    db.as(null);
    const patAuth = await authorizeAgentRequest(bearer(pat.token));
    assert.equal(patAuth.ok, true);
    assert.equal(patAuth.ok && patAuth.boundProjectId, carol.projectId);
    assert.equal(patAuth.ok && patAuth.expiresAt, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
  console.log(
    "[proof:oauth] end to end: SDK client discovers, registers, is approved, lists tools and projects, " +
      "refreshes after expiry, stops at revocation; bound project enforced; PATs unchanged",
  );
}

async function antigravityCimdCases(db: FakeConvex, oauth: any) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = routerFetch as typeof fetch;
  try {
    const token = (await import("../app/api/oauth/token/route")).POST;
    const eve = seedOwner(db, "eve");
    const RESOURCE = `${ORIGIN}/api/mcp`;
    const verifier = "antigravity-cimd-verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
    const challenge = await s256Challenge(verifier);

    // Pre-allowlisted CIMD client resolves without calling /api/oauth/register.
    const client = await db.run<{ clientName: string; redirectUris: string[] } | null>(oauth.getClient, {
      clientId: ANTIGRAVITY_CIMD_CLIENT_ID,
    });
    assert.deepEqual(client, {
      clientName: "Google Antigravity",
      redirectUris: [ANTIGRAVITY_OAUTH_REDIRECT_URI],
    });

    // Unregistered redirect URI is refused for CIMD clients just like DCR clients.
    const badParams = new URLSearchParams({
      response_type: "code",
      client_id: ANTIGRAVITY_CIMD_CLIENT_ID,
      redirect_uri: "https://evil.example/oauth-callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    });
    assert.equal(checkAuthorizeRequest(badParams, client, ORIGIN).kind, "show-error");

    const authUrl = new URL(`${ORIGIN}/oauth/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", ANTIGRAVITY_CIMD_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", ANTIGRAVITY_OAUTH_REDIRECT_URI);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("resource", RESOURCE);
    authUrl.searchParams.set("state", "ag-state-1");

    const callback = await approveLikeConsentPage(db, oauth, eve.userId, authUrl, eve.projectId);
    assert.equal(callback.origin + callback.pathname, ANTIGRAVITY_OAUTH_REDIRECT_URI);
    assert.equal(callback.searchParams.get("state"), "ag-state-1");
    assert.equal(callback.searchParams.get("iss"), ORIGIN);
    const code = callback.searchParams.get("code")!;
    assert.ok(code);

    const exchangeRes = await token(
      formRequest("/api/oauth/token", {
        grant_type: "authorization_code",
        code,
        client_id: ANTIGRAVITY_CIMD_CLIENT_ID,
        redirect_uri: ANTIGRAVITY_OAUTH_REDIRECT_URI,
        code_verifier: verifier,
        resource: RESOURCE,
      }),
    );
    assert.equal(exchangeRes.status, 200);
    const tokens = await exchangeRes.json();
    assert.match(tokens.access_token, /^sos_oat_/);
    assert.match(tokens.refresh_token, /^sos_ort_/);

    // Works against /api/mcp directly.
    const mcpRes = await routerFetch(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(mcpRes.status, 200);
    assert.match(await mcpRes.text(), /list_projects/);

    // Grant appears in Settings under "Google Antigravity" and rotates cleanly.
    db.as(eve.userId);
    const grants = await db.run<Array<{ _id: string; clientName: string; projectId?: string }>>(oauth.listMyGrants, {});
    db.as(null);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].clientName, "Google Antigravity");
    assert.equal(grants[0].projectId, eve.projectId);

    const refreshRes = await token(
      formRequest("/api/oauth/token", {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: ANTIGRAVITY_CIMD_CLIENT_ID,
        resource: RESOURCE,
      }),
    );
    assert.equal(refreshRes.status, 200);
    const rotated = await refreshRes.json();
    assert.notEqual(rotated.access_token, tokens.access_token);
    assert.match(rotated.access_token, /^sos_oat_/);

    // Revoking the grant ends access immediately.
    db.as(eve.userId);
    await db.run(oauth.revokeGrant, { grantId: grants[0]._id });
    db.as(null);
    const afterRevoke = await routerFetch(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${rotated.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    globalThis.fetch = realFetch;
  }
  console.log("[proof:oauth] antigravity CIMD: resolves without DCR, authorizes, exchanges, lists tools, rotates, revokes");
}

/** Callbacks each host sends, as it registers them. Sources are in the pull request. */
const HOST_REGISTRATIONS: Array<[string, string[]]> = [
  ["ChatGPT", ["https://chatgpt.com/connector/oauth/abc123XYZ_-9"]],
  ["ChatGPT", ["https://chatgpt.com/connector_platform_oauth_redirect"]],
  ["Codex", ["http://127.0.0.1:52144/callback/XuuuHAzzHOni"]],
  ["Claude", ["https://claude.ai/api/mcp/auth_callback"]],
  ["Claude", ["https://claude.com/api/mcp/auth_callback"]],
  ["Claude Code (studio-os)", ["http://localhost:3118/callback"]],
  [
    "Cursor",
    [
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "https://www.cursor.com/agents/mcp/oauth/callback",
      "http://localhost:8787/callback",
    ],
  ],
  [
    "Visual Studio Code",
    [
      "https://insiders.vscode.dev/redirect",
      "https://vscode.dev/redirect",
      "http://127.0.0.1/",
      "http://127.0.0.1:33418/",
    ],
  ],
  ["Gemini CLI MCP Client", ["http://localhost:7777/oauth/callback"]],
];

const LOOKALIKE_REGISTRATIONS: Array<[string, string]> = [
  // Another host's callback under this name.
  ["ChatGPT", "https://claude.ai/api/mcp/auth_callback"],
  ["ChatGPT", "cursor://anysphere.cursor-mcp/oauth/callback"],
  ["Claude", "https://chatgpt.com/connector/oauth/abc123"],
  ["Claude", "cursor://anysphere.cursor-mcp/oauth/callback"],
  ["Cursor", "https://claude.com/api/mcp/auth_callback"],
  ["Codex", "https://chatgpt.com/connector/oauth/abc123"],
  ["Antigravity", "cursor://anysphere.cursor-mcp/oauth/callback"],
  // Host.
  ["ChatGPT", "https://chatgpt.com.evil.test/connector/oauth/abc123"],
  ["ChatGPT", "https://evilchatgpt.com/connector/oauth/abc123"],
  ["ChatGPT", "https://sub.chatgpt.com/connector/oauth/abc123"],
  ["ChatGPT", "https://chatgpt.com./connector/oauth/abc123"],
  ["ChatGPT", "https://CHATGPT.com/connector/oauth/abc123"],
  ["ChatGPT", "https://chatgpt.com:443/connector/oauth/abc123"],
  ["ChatGPT", "https://chatgpt.com:8443/connector/oauth/abc123"],
  ["ChatGPT", "https://chatgpt.com@evil.test/connector/oauth/abc123"],
  ["ChatGPT", "https://user@chatgpt.com/connector/oauth/abc123"],
  ["ChatGPT", "https://chatg\u0440t.com/connector/oauth/abc123"],
  ["ChatGPT", "http://chatgpt.com/connector/oauth/abc123"],
  ["Claude", "https://claude.com.evil.test/api/mcp/auth_callback"],
  ["Claude", "https://claude.ai./api/mcp/auth_callback"],
  // Path.
  ["Claude", "https://claude.ai/cb"],
  ["Claude", "https://anthropic.com/cb"],
  ["Claude", "https://claude.com/api/mcp/auth_callback/"],
  ["Claude", "https://claude.com/API/mcp/auth_callback"],
  ["Claude", "https://claude.com/api/mcp/auth_callback?next=https://evil.test"],
  ["Claude", "https://claude.com/api/mcp/auth_callback#frag"],
  ["ChatGPT", "https://chatgpt.com/connector/oauth/"],
  ["ChatGPT", "https://chatgpt.com/connector/oauth/abc/def"],
  ["ChatGPT", "https://chatgpt.com/connector/oauth/abc%2Fdef"],
  ["ChatGPT", "https://chatgpt.com/connector/oauth%2Fabc123"],
  ["ChatGPT", "https://chatgpt.com/connector/oauth/.."],
  ["ChatGPT", "https://chatgpt.com/connector/oauth/%2e%2e"],
  ["ChatGPT", "https://chatgpt.com/x/../connector/oauth/abc123"],
  ["ChatGPT", "https://chatgpt.com/connector/oauth/abc123%0A"],
  ["ChatGPT", `https://chatgpt.com/connector/oauth/${"a".repeat(129)}`],
  ["Cursor", "https://cursor.com/agents/mcp/oauth/callback"],
  ["Cursor", "https://www.cursor.com/agents/mcp/oauth/callback/x"],
  // Custom schemes: one whole address, nothing near it.
  ["Cursor", "cursor://anysphere.cursor-mcp/oauth/callback/"],
  ["Cursor", "cursor://anysphere.cursor-mcp/oauth/callback?x=1"],
  ["Cursor", "cursor://anysphere.cursor-mcp/oauth/other"],
  ["Cursor", "cursor://evil.cursor-mcp/oauth/callback"],
  ["Cursor", "cursor://user@anysphere.cursor-mcp/oauth/callback"],
  ["Cursor", "CURSOR://anysphere.cursor-mcp/oauth/callback"],
  ["Some app", "vscode://anysphere.cursor-mcp/oauth/callback"],
];

async function hostCases(db: FakeConvex, oauth: any) {
  const register = (await import("../app/api/oauth/register/route")).POST;
  const token = (await import("../app/api/oauth/token/route")).POST;
  for (const name of ["CHATGPT", "CODEX", "CURSOR", "GEMINI_CLI"]) delete process.env[`STUDIO_OS_OAUTH_${name}_REDIRECT_URIS`];

  const owner = seedOwner(db, "hosts");
  const verifier = "host-verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
  const challenge = await s256Challenge(verifier);

  for (const [name, uris] of HOST_REGISTRATIONS) {
    const res = await register(jsonRequest("/api/oauth/register", { client_name: name, redirect_uris: uris }));
    assert.equal(res.status, 201, `${name} registers ${uris.join(" ")}`);
    const { client_id: clientId, redirect_uris: stored } = await res.json();
    assert.deepEqual(stored, uris);
    for (const uri of uris) {
      const check = checkAuthorizeRequest(
        new URLSearchParams({
          client_id: clientId,
          redirect_uri: uri,
          response_type: "code",
          code_challenge: challenge,
          code_challenge_method: "S256",
          state: "s1",
        }),
        { redirectUris: stored },
        ORIGIN,
      );
      assert.equal(check.kind, "ok", `${name} authorizes ${uri}`);
      const approve = async () => {
        db.as(owner.userId);
        const { code } = await db.run<{ code: string }>(oauth.approve, {
          clientId,
          redirectUri: uri,
          codeChallenge: challenge,
          projectId: owner.projectId,
        });
        db.as(null);
        assert.ok(buildAuthorizeRedirect(uri, { code }).startsWith(`${uri}?code=`), `${name} returns to ${uri}`);
        return code;
      };
      const exchange = (code: string, redirectUri: string) =>
        token(
          formRequest("/api/oauth/token", {
            grant_type: "authorization_code",
            code,
            client_id: clientId,
            redirect_uri: redirectUri,
            code_verifier: verifier,
          }),
        );
      assert.equal((await exchange(await approve(), `${uri}x`)).status, 400, `${name}: another address at token`);
      assert.equal((await exchange(await approve(), uri)).status, 200, `${name} exchanges ${uri}`);
    }
  }

  for (const [name, uri] of LOOKALIKE_REGISTRATIONS) {
    const res = await register(jsonRequest("/api/oauth/register", { client_name: name, redirect_uris: [uri] }));
    assert.equal(res.status, 400, `${name} is refused ${JSON.stringify(uri)}`);
  }

  console.log("[proof:oauth] host callbacks: register, authorize and token with no environment variables; lookalikes refused");
}

async function main() {
  await pkceCases();
  redirectUriCases();
  await metadataCases();
  await consentCases();

  const db = new FakeConvex();
  const modules: Modules = {
    oauth: await import("../convex/oauth"),
    agentTokens: await import("../convex/agentTokens"),
    projects: await import("../convex/projects"),
    designState: await import("../convex/designState"),
  };
  bridgeConvexHttpClient(db, modules);
  await endpointCases(db, modules.oauth);
  await endToEndCases(db, modules.oauth);
  await antigravityCimdCases(db, modules.oauth);
  await hostCases(db, modules.oauth);
  console.log("[proof:oauth] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
