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
import { isAllowedRedirectUri, matchesRegisteredRedirectUri } from "../lib/oauth/redirect-uri";
import { buildAuthorizationServerMetadata, buildProtectedResourceMetadata } from "../lib/oauth/metadata";
import { OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema } from "@modelcontextprotocol/sdk/shared/auth.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
  assert.deepEqual(buildProtectedResourceMetadata(ORIGIN).authorization_servers, [server.issuer]);

  const endpoints = [buildProtectedResourceMetadata(ORIGIN).resource];
  for (const url of endpoints) {
    assert.ok(routeFileFor(url), `no route file serves ${url}`);
  }

  const proxySrc = readFileSync("proxy.ts", "utf8");
  assert.match(proxySrc, /PUBLIC_PREFIXES = \[[^\]]*"\/\.well-known"[^\]]*"\/oauth"/);
  console.log("[proof:oauth] metadata: documents parse with the SDK schemas, every endpoint has a route file, proxy lets them through");
}

async function main() {
  await pkceCases();
  redirectUriCases();
  await metadataCases();
  console.log("[proof:oauth] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
