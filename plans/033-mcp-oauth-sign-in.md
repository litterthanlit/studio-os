# Plan 033 (M2A A.6, part 3; pulls OAuth forward from master plan task 5.9): An agent connects to Studio OS by signing in through the browser, with no token to copy

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 7b2d515..HEAD -- convex/schema.ts convex/agentTokens.ts lib/agent/agent-api-auth.ts lib/agent/agent-token.ts app/api/mcp/route.ts proxy.ts app/auth/login/page.tsx lib/utils.ts app/canvas-v1/components/AgentConnectPanel.tsx "app/(dashboard)/settings/AgentConnectionsSection.tsx" lib/agent/mcp-config-snippets.ts scripts/security-regression-check.ts package.json`
> Pull request #78 changes `AgentConnectPanel.tsx`, `mcp-config-snippets.ts`
> and `scripts/agent-platform-proof.ts`; those changes are expected. Any other
> change to an excerpt quoted below is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: MEDIUM (new credential type on the agent auth path)
- **Depends on**: 019 (done), 020 (done), pull request #78 merged
- **Category**: security, agent fluency
- **Planned at**: commit `7b2d515` on `main`, 2026-11-23
- **Model split** (from `CLAUDE.md`): Opus implements. `convex/schema.ts`,
  `lib/agent/agent-api-auth.ts` and `app/api/mcp/route.ts` are hotspot files.
  Opus reviews every step that touches them.

## Why this matters

Today a designer connects a coding agent by minting a token in the canvas,
copying it, and pasting a command or a config snippet that contains it. After
pull request #78 that is one click and one paste for Claude Code, but the
token is still plaintext on their machine and on their clipboard. It also
stops working after 90 days with no way to renew it.

The MCP specification defines a better path. A client that gets a `401` from
an MCP server reads where the server's authorization server is, registers
itself, opens the browser, and the person signs in. The client receives
short-lived tokens and refreshes them on its own. With that in place:

```bash
claude mcp add --transport http studio-os https://studio-os.io/api/mcp
```

Then `/mcp` → Authenticate → the browser opens Studio OS → the designer
signs in, picks a project and clicks Allow. That is the whole setup. The same
flow is what claude.ai and Claude Desktop custom connectors require, and they
cannot be connected at all today. Cursor, Codex, Gemini CLI and Antigravity
support the same flow, so every tab in Connect Agent gets simpler.

It also unblocks a zero-config Claude Code plugin: a plugin's `.mcp.json`
cannot hold a personal token, but it can hold the bare URL once sign-in works.
That plugin is plan 034 and is out of scope here.

## Decision: host the authorization server ourselves

Master plan task 5.9 left "managed authorization server vs self-hosted" open.
This plan decides self-hosted, in Next.js route handlers backed by Convex.

- Identity already lives in Convex Auth (`convex/auth.ts`: Password, Resend
  magic link, Google). A managed provider such as WorkOS AuthKit, Stytch or
  Auth0 would be a second user store that has to be linked to `users` on
  every sign-in. That linking code would be larger than the server itself.
- The surface is small: two metadata documents, client registration, an
  authorize page, a token endpoint and a revocation endpoint.
- Token checks already go through one mutation (`agentTokens.resolve`) called
  with the service secret. OAuth access tokens can use the same pattern, so the
  MCP route and `/api/agent/*` change in one place.

Revisit only if Studio OS adopts a managed identity provider for people as
well. Then the authorization server should move with it.

## Current state

Line numbers are for commit `7b2d515`.

- **The MCP route already advertises OAuth, and the advertisement leads
  nowhere.** `app/api/mcp/route.ts:71-100` wraps the handler in
  `withMcpAuth(..., verifyMcpToken, { required: true })`. In `mcp-handler@1.0.4`
  (`node_modules/mcp-handler/dist/index.js:828-850`) a missing or rejected
  token gets:

  ```
  401
  WWW-Authenticate: Bearer error="invalid_token", error_description="…", resource_metadata="<origin>/.well-known/oauth-protected-resource"
  ```

  `app/.well-known/` does not exist, so that URL returns 404. A client that
  tries OAuth today fails at discovery with an unclear error. Step 2 makes the
  URL real.

- **Token verification** (`app/api/mcp/route.ts:40-69`): `verifyMcpToken`
  calls `authorizeAgentBearerToken` and copies `actingUserId`,
  `boundProjectId` and `devBypass` into `AuthInfo.extra`.
  `lib/agent/agent-api-auth.ts:87-100` dispatches by token shape:

  ```ts
  export async function authorizeAgentBearerToken(token: string | null | undefined): Promise<AgentAuthResult> {
    if (token && isAgentPersonalAccessToken(token)) {
      return authorizeAgentPersonalAccessToken(token);
    }

    if (token) {
      return authorizeConvexJwt(token);
    }
  ```

  `isAgentPersonalAccessToken` checks the `sos_live_` prefix
  (`lib/agent/agent-token.ts:5-7`). `authorizeAgentRequest` (`:102-125`), used
  by `/api/agent/*`, has the same dispatch. Any other string falls through to
  `authorizeConvexJwt`, so a new token type needs its own prefix and a branch
  ahead of that fallthrough in both functions.

- **PAT resolution** (`convex/agentTokens.ts:154-187`): `resolve` takes
  `{ tokenHash, serviceSecret }`, returns `{ userId, projectId? }`,
  `{ expired: true }` or `null`, checks `user.status === "active"`, and stamps
  `lastUsedAt`. `assertServiceSecret` is a private copy in each module
  (`convex/projects.ts:177`, `convex/canvasPresence.ts:75`,
  `convex/waitlist.ts:42`). The new module gets its own copy too.

- **Table** (`convex/schema.ts:542-555`): `agentTokens` with `expiresAt`
  (plan 019). `MAX_TOKENS_PER_USER = 20` (`convex/agentTokens.ts:6`). OAuth
  grants must not count against that cap, which is one reason they get their
  own tables.

- **Project binding.** The MCP instructions
  (`lib/agent/mcp-tool-registry.ts:19`) say: omit `projectId` when the token is
  bound, otherwise call `list_projects`. `:68` throws
  `projectId is required (or bind the token to a project)`. Bound and unbound
  credentials already work, so OAuth grants can be either.

- **Routing** (`proxy.ts:3`):
  `PUBLIC_PREFIXES = ["/auth", "/onboarding", "/share", "/published"]`.
  `/api/*` is always passed through. With `STUDIO_OS_REQUIRE_AUTH=true` in
  production, every other path redirects to `/auth/login`. `/.well-known` and
  `/oauth` must be added, or discovery redirects to an HTML page.

- **Sign-in return path.** `app/auth/login/page.tsx:118` reads
  `safeRedirectPath(searchParams.get("next"))` (`lib/utils.ts:12-21`: must
  start with a single `/` and contain no `://`). `/oauth/authorize?…` passes
  that check, but the query string has `redirect_uri=http%3A%2F%2F…`. The
  encoded form contains no literal `://`, so it passes. Step 4 proves this
  with a test instead of relying on the reading. Google and magic-link sign-in
  return through `resolveAuthRedirect` (`convex/authPolicy.ts`), which accepts
  relative paths.

- **SDK pieces available.** `@modelcontextprotocol/sdk@1.32.2` exports zod
  schemas in `@modelcontextprotocol/sdk/shared/auth.js`:
  `OAuthMetadataSchema`, `OAuthProtectedResourceMetadataSchema`,
  `OAuthClientMetadataSchema`, `OAuthClientInformationFullSchema`,
  `OAuthTokensSchema`, `OAuthErrorResponseSchema`. Its server-side auth router
  is Express-only, so do not use it. `mcp-handler` exports
  `generateProtectedResourceMetadata` and `metadataCorsOptionsRequestHandler`.
  The SDK client (`@modelcontextprotocol/sdk/client/auth.js`, `auth()` with an
  `OAuthClientProvider`) is what the proof drives.

## The design in one page

```
Agent (Claude Code)                Studio OS (Next.js)                     Convex
──────────────────                 ───────────────────                     ──────
POST /api/mcp (no token)  ───────► 401 + resource_metadata URL
GET /.well-known/oauth-protected-resource[/api/mcp]
                          ◄─────── { resource: <origin>/api/mcp, authorization_servers: [<origin>] }
GET /.well-known/oauth-authorization-server
                          ◄─────── issuer, endpoints, S256, grant types
POST /api/oauth/register  ───────► validate redirect URIs ─────────────► oauthClients.insert
open browser: /oauth/authorize?client_id&redirect_uri&code_challenge&state&resource
                                   not signed in → /auth/login?next=…
                                   consent page: client name, redirect host,
                                   project picker, Allow / Deny
                                   Allow ───────────────────────────────► oauth.approve (as the user)
                          ◄─────── 302 redirect_uri?code&state&iss          stores code hash, 60 s
POST /api/oauth/token (code + verifier) ───────────────────────────────► oauth.exchangeCode (service secret)
                          ◄─────── access 1 h (sos_oat_…), refresh 30 d (sos_ort_…)
POST /api/mcp  Bearer sos_oat_…  ► verifyMcpToken → oauth.resolveAccessToken
POST /api/oauth/token (refresh)  ► rotate both tokens; replaying an old refresh token revokes the grant
```

Rules:

1. **Public clients only.** `token_endpoint_auth_method: "none"`. PKCE `S256`
   is mandatory, and `plain` is refused. No client secrets are issued.
2. **Redirect URIs** at registration: `http://localhost` or
   `http://127.0.0.1` / `http://[::1]` with any port and path (RFC 8252 loopback;
   Claude Code, Codex and Cursor use these), or any `https:` URL. Refuse
   everything else (custom schemes, `http:` to non-loopback, fragments). At
   authorize time `redirect_uri` must exactly equal a registered one, except
   that the port of a loopback URI may differ (RFC 8252 §7.3).
3. **Resource indicator** (RFC 8707). If `resource` is sent, it must equal
   `<origin>/api/mcp`. Store it on the grant. `resolveAccessToken` is only
   reachable from the MCP and agent routes, so audience is enforced by where
   the token is accepted.
4. **Tokens** are opaque random strings with prefixes `sos_oat_` (access, 1
   hour) and `sos_ort_` (refresh, 30 days from last use). Only SHA-256 hashes
   are stored (`hashAgentAccessToken` in `lib/agent/agent-token.ts` already
   does this). Each refresh rotates both. Presenting any refresh token the
   grant has already rotated away, however many rotations ago, revokes the
   whole grant (OAuth 2.1 §4.3.1 reuse detection). Spent refresh-token hashes
   are kept in `oauthSpentRefreshTokens` until the grant is revoked.
5. **One grant per approval**, bound to one project by default. The consent
   page lists the user's projects, most recently opened first, plus "All my
   projects", which leaves the grant unbound so the agent uses `list_projects`.
6. **Scope** is the single value `studio-os` for now. Master plan 5.9 adds
   `read` / `write` / `generate` later. Advertise only `studio-os` in metadata.
7. **The issuer is the request origin**, so production, previews and local dev
   each act as their own authorization server with no configuration. Read the
   origin with `originFromRequest` (`lib/agent/mcp-tool-registry.ts`), which the
   MCP route already uses.
8. **Personal access tokens keep working.** OAuth is added alongside them.
   Connect Agent shows sign-in as the main path and the token as "Use a token
   instead".

## Steps

Each step ends in a state where `npm run typecheck` and the listed proof pass.
Commit after each step.

### Step 1: tables and Convex functions

`convex/schema.ts`, add:

```ts
oauthClients: defineTable({
  clientId: v.string(),            // random, "soc_" prefix
  clientName: v.string(),          // from registration, trimmed to 80 chars
  redirectUris: v.array(v.string()),
  createdAt: timestamp,
  lastUsedAt: v.optional(timestamp),
}).index("by_client_id", ["clientId"]),

oauthCodes: defineTable({
  codeHash: v.string(),
  clientId: v.string(),
  userId: v.id("users"),
  projectId: v.optional(v.id("projects")),
  redirectUri: v.string(),
  codeChallenge: v.string(),
  resource: v.optional(v.string()),
  expiresAt: timestamp,            // createdAt + 60 s
  usedAt: v.optional(timestamp),
}).index("by_hash", ["codeHash"]),

oauthGrants: defineTable({
  userId: v.id("users"),
  clientId: v.string(),
  clientName: v.string(),
  projectId: v.optional(v.id("projects")),
  resource: v.optional(v.string()),
  accessTokenHash: v.string(),
  accessExpiresAt: timestamp,
  refreshTokenHash: v.string(),
  refreshExpiresAt: timestamp,
  createdAt: timestamp,
  lastUsedAt: v.optional(timestamp),
  revokedAt: v.optional(timestamp),
})
  .index("by_access_hash", ["accessTokenHash"])
  .index("by_refresh_hash", ["refreshTokenHash"])
  .index("by_user", ["userId"]),

oauthSpentRefreshTokens: defineTable({
  tokenHash: v.string(),
  grantId: v.id("oauthGrants"),
  spentAt: timestamp,
})
  .index("by_hash", ["tokenHash"])
  .index("by_grant", ["grantId"]),
```

`convex/oauth.ts`. Import helpers from `./authHelpers`, not `./auth` (see plan
019 for why: proofs cannot load `./auth`).

| Function | Kind | Caller | Does |
|---|---|---|---|
| `registerClient` | mutation, service secret | `/api/oauth/register` | inserts a validated client and returns it |
| `getClient` | query, public | consent page | `{ clientName, redirectUris }` or null; never anything else |
| `approve` | mutation, `requireUser` | consent page | checks the client, the redirect URI (rule 2) and that the user owns `projectId` (the PAT rule in `agentTokens.create`: `PROJECT_NOT_FOUND`, `PROJECT_FORBIDDEN`); inserts a code; returns the plaintext code once |
| `exchangeCode` | mutation, service secret | `/api/oauth/token` | finds the code by hash; refuses it if used, expired, the client or redirect URI differs, or the PKCE verifier fails; marks it used; creates the grant; returns both plaintext tokens |
| `refresh` | mutation, service secret | `/api/oauth/token` | rule 4, including reuse detection |
| `resolveAccessToken` | mutation, service secret | `lib/agent/agent-api-auth.ts` | same return shape as `agentTokens.resolve`; checks `revokedAt`, `accessExpiresAt` and `user.status`; stamps `lastUsedAt` at most once a minute |
| `revokeToken` | mutation, service secret | `/api/oauth/revoke` | RFC 7009: revokes the grant that owns an access or refresh token; always succeeds |
| `listMyGrants`, `revokeGrant` | query / mutation, `requireUser` | Settings | the user's own grants only |

Put the pure parts in `lib/oauth/`, where proofs can import them without
Convex: `pkce.ts` (S256 verify, constant-time compare), `redirect-uri.ts`
(rule 2), `tokens.ts` (generate with prefixes; reuse `hashAgentAccessToken`).
Convex functions import from `../lib/oauth/*`, as `convex/designMemory.ts`,
`convex/designState.ts` and `convex/generationRuns.ts` already import from
`../lib/`. Keep these files free of Node-only APIs (use Web Crypto), because
Convex runs them in its default runtime.

**Verify**: `npx convex dev --once` against the dev deployment, or
`npx convex codegen` offline. Then run `npm run typecheck` and
`npm run proof:oauth` (Step 6 creates it; start it here with the pure-function
cases: PKCE vectors from RFC 7636 Appendix B, and redirect URIs accepted and
refused per rule 2, including `http://localhost.evil.com`,
`http://127.0.0.1@evil.com`, `https://x/#frag` and `myapp://cb`).

### Step 2: discovery documents

- `app/.well-known/oauth-protected-resource/route.ts`, and the same handler
  re-exported from `app/.well-known/oauth-protected-resource/api/mcp/route.ts`
  (RFC 9728 §3.1 path-suffixed form, which newer clients request first).
  Body: `generateProtectedResourceMetadata({ authServerUrls: [origin], resourceUrl: `${origin}/api/mcp` })`,
  plus `scopes_supported: ["studio-os"]`. `OPTIONS` uses
  `metadataCorsOptionsRequestHandler()`.
- `app/.well-known/oauth-authorization-server/route.ts`: `issuer: origin`,
  `authorization_endpoint: origin + "/oauth/authorize"`,
  `token_endpoint: origin + "/api/oauth/token"`,
  `registration_endpoint: origin + "/api/oauth/register"`,
  `revocation_endpoint: origin + "/api/oauth/revoke"`,
  `response_types_supported: ["code"]`,
  `grant_types_supported: ["authorization_code", "refresh_token"]`,
  `code_challenge_methods_supported: ["S256"]`,
  `token_endpoint_auth_methods_supported: ["none"]`,
  `scopes_supported: ["studio-os"]`. Parse the object with
  `OAuthMetadataSchema` before returning it, so a typo fails the proof.
- `proxy.ts`: add `"/.well-known"` and `"/oauth"` to `PUBLIC_PREFIXES`.
- Cache headers: `Cache-Control: public, max-age=300`.

**Verify**: `npm run dev`, then
`curl -s localhost:3000/.well-known/oauth-protected-resource | jq .` and the
same for the other two URLs. Each must return JSON, not HTML. Then
`curl -si -X POST localhost:3000/api/mcp -H 'Authorization: Bearer nope'`
must show the 401 with a `resource_metadata` URL that the first `curl`
fetches. Set `STUDIO_OS_DEV_AUTH_BYPASS=false` for this check, or the dev
bypass accepts the request.

### Step 3: registration, token and revocation endpoints

All three are `runtime = "nodejs"`, return JSON errors in the RFC 6749 §5.2
shape (`{ error, error_description }`), and send CORS headers like the MCP
route.

- `app/api/oauth/register/route.ts`: parse the body with
  `OAuthClientMetadataSchema`. Refuse a `token_endpoint_auth_method` other than
  `none`, and grant types other than the two supported. Validate each
  redirect URI (rule 2). Call `oauth.registerClient`. Return
  `201` with `OAuthClientInformationFullSchema` fields. Rate-limit with
  `consumeServerRouteLimit` keyed by IP: 30 an hour, namespace `oauth`.
- `app/api/oauth/token/route.ts`: `application/x-www-form-urlencoded` body.
  `grant_type=authorization_code` → `exchangeCode`;
  `grant_type=refresh_token` → `refresh`. Respond with
  `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope: "studio-os" }`
  and `Cache-Control: no-store`. Errors: `invalid_grant` for any bad code,
  verifier or refresh token, and never say which check failed. Rate-limit by
  `client_id`: 120 an hour.
- `app/api/oauth/revoke/route.ts`: form body `token`; call `revokeToken`; always
  `200`.

**Verify**: `proof:oauth` cases for each refusal: a code used twice, a code
after 60 s, the wrong verifier, a mismatched `redirect_uri`, the wrong
`client_id`, `resource` not equal to `/api/mcp`, a refresh token replayed after
rotation (the grant is then revoked and the new access token stops working),
and an unsupported `grant_type`.

### Step 4: the consent page

`app/oauth/authorize/page.tsx` (client component, wrapped in `<Suspense>`
because it reads `useSearchParams()`; see the caveat in `CLAUDE.md`).

1. Validate the query string: `response_type=code`, `client_id`,
   `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, `state`
   (optional), `resource` (optional). If the client or redirect URI is unknown,
   show an error **on the page** and never redirect, because redirecting to an
   unverified URI is an open redirect. Other errors redirect to
   `redirect_uri?error=…&state=…`.
2. If `api.users.current` is null, `router.replace("/auth/login?next=" + encodeURIComponent(currentPathAndQuery))`.
3. Show a small card in the editor's design language (Design System section of
   `CLAUDE.md`: white surface, `#4B57DB` primary button, `rounded-[4px]`,
   `.mono-kicker` heading, Geist Sans). Contents: the client name, then the
   redirect host on its own line in mono (so a designer sees `localhost` or
   `claude.ai`), the project picker (a native `<select>` with a label,
   most recent project first, last option "All my projects"), what the agent
   will be able to do in one sentence, and **Allow** / **Deny**.
   Keyboard: Allow is the default button, and Esc does Deny.
4. Allow → `oauth.approve` → `window.location.assign(redirect_uri + "?code=…&state=…&iss=" + origin)`.
   Deny → the same with `error=access_denied`.
5. Do not allow framing. `next.config.ts:69` sets `X-Frame-Options: DENY`;
   confirm with `curl -sI` that the header reaches `/oauth/authorize`.

Add a test to `proof:oauth` that `safeRedirectPath` keeps a full encoded
`/oauth/authorize?…redirect_uri=http%3A%2F%2Flocalhost%3A5173%2Fcallback…`
unchanged, so sign-in returns to the consent page.

**Verify**: in the browser on `npm run dev`, signed in as a local user:
`/oauth/authorize` with a client registered by `curl` in Step 3 shows the card,
Allow lands on the redirect URI with a code, and that code exchanges at
`/api/oauth/token`. Take a screenshot of the card in light and dark (the
`.editor-shell` tokens) at 1280 px and 390 px.

### Step 5: accept OAuth access tokens on the MCP and agent routes

- `lib/agent/agent-token.ts`: add `AGENT_OAUTH_ACCESS_PREFIX = "sos_oat_"` and
  `isAgentOAuthAccessToken`.
- `lib/agent/agent-api-auth.ts`: add `authorizeAgentOAuthAccessToken(token)`,
  built like `authorizeAgentPersonalAccessToken` but calling
  `api.oauth.resolveAccessToken`. Branch on it **before** the Convex-JWT
  fallthrough in both `authorizeAgentBearerToken` and `authorizeAgentRequest`.
  An expired access token returns `401` with `error: "Token expired"`, and the
  MCP route turns that into `invalid_token`, which makes clients refresh.
- `app/api/mcp/route.ts`: no change beyond what flows through
  `authorizeAgentBearerToken`. Check that `AuthInfo.expiresAt` is set to
  `accessExpiresAt / 1000` for OAuth tokens. `withMcpAuth` rejects expired
  `AuthInfo` itself.
- `scripts/security-regression-check.ts`: add checks that
  `authorizeAgentRequest` and `authorizeAgentBearerToken` both route
  `sos_oat_` before `authorizeConvexJwt`, and that `exchangeCode` compares the
  PKCE verifier.

**Verify**: `proof:oauth` drives the SDK client end to end against the route
handlers with Convex stubbed (follow `scripts/lib/convex-auth-server-stub.ts`).
It runs `auth()` with an `OAuthClientProvider` whose `redirectToAuthorization`
calls `approve` directly instead of opening a browser, then calls the MCP
route with the access token and lists tools. Also run `npm run proof:all` and
`npm run security:regression`.

### Step 6: Connect Agent and Settings

- `lib/agent/mcp-config-snippets.ts`: add `buildClaudeCodeOAuthAddCommand(mcpUrl)`,
  which returns `claude mcp add --transport http --scope user studio-os '<url>'`.
  Keep `buildClaudeCodeAddCommand` for the token path.
- `AgentConnectPanel.tsx`: on the Claude tab the main block becomes the
  token-free command plus "Then run /mcp in Claude Code and choose
  Authenticate. Your browser opens Studio OS to approve it." It needs no
  sign-in and creates no token. Show "Use a token instead" as a quiet text
  button that shows the current flow. Give the other tabs the same treatment
  only after Step 7 confirms the client.
- Add a "Connect to claude.ai or Claude Desktop" row on the Claude tab: the
  server URL to paste into Settings → Connectors → Add custom connector.
- `AgentConnectionsSection.tsx`: list grants (`listMyGrants`): client name,
  project, last used, a Revoke button. Revoking a grant must stop its access
  token on the next call, with no cache.

**Verify**: `proof:agent-platform` gets an exact-string case for the new
builder. `proof:convex-auth-path` keeps passing. Update its expected strings
only where this step changed copy on purpose.

### Step 7: live check with real clients on a preview deployment

Previews only deploy on demand (`SESSION.md`, open item 5): Vercel →
Deployments → Create Deployment. Previews use the dev Convex deployment, so
run `npx convex dev --once` from the branch first.

Vercel deployment protection blocks unauthenticated requests to previews, so
an external client cannot reach `/.well-known/*` there. If protection is on
for previews, run Step 7 against `npm run dev` exposed through
`npx localtunnel` or similar, and say so in the report. Do not turn protection
off without asking Nick.

1. Add `mcp-oauth` to `npm run qa:preview`: Playwright signs in as a local
   user, the SDK client runs `auth()`, `redirectToAuthorization` opens the URL
   in the same Playwright context and clicks Allow, then the client calls
   `list_projects` and `get_selection`. Screenshot the consent card.
2. Do it by hand with the real `claude` CLI:
   `claude mcp add --transport http studio-os <url>/api/mcp`, `/mcp`,
   Authenticate, Allow, then ask Claude to list projects. Record the Claude
   Code version.
3. Add the URL as a custom connector in claude.ai. Its callback is
   `https://claude.ai/api/mcp/auth_callback`; confirm the current value in
   Anthropic's connector docs before testing. Ask it to list projects.
4. Revoke the grant in Settings. The next agent call fails with `401`, and
   Claude Code offers to re-authenticate.

**Done when** all four pass and each has a screenshot or transcript in the PR.

## Test plan

`proof:oauth` (new; add to `package.json`, `docs/VERIFY.md` and the
`proof:all` list) covers:

- PKCE: RFC 7636 Appendix B vector passes; wrong verifier, `plain` method and
  missing challenge are refused.
- Redirect URIs: the accept and refuse table in Step 1; loopback port may
  differ at authorize time; `https` path must match exactly.
- Codes: single use, 60 s, bound to client, redirect URI and user.
- Refresh: rotation; replay of the previous refresh token revokes the grant
  and its live access token; expired refresh refused.
- Resource: wrong `resource` refused at authorize and at token.
- Access: expired → 401 `invalid_token`; revoked → 401; suspended user → 401;
  project binding is enforced exactly like a bound PAT
  (`authorizeAgentProjectAccess` returns 403 for another project).
- Metadata: all three documents parse with the SDK schemas, and every
  endpoint URL in them resolves to a route file that exists.
- End to end: the SDK client from Step 5.
- `safeRedirectPath` keeps the consent URL.

Plus `npm run verify`, `npm run proof:all` and `npm run security:regression`.

## Done criteria

- `claude mcp add --transport http studio-os https://<host>/api/mcp`, then
  `/mcp` → Authenticate → Allow, gives a working connection with no token
  copied anywhere.
- claude.ai custom connector connects to the same URL.
- Access tokens last one hour and refresh silently. A designer who keeps using
  the agent never sees a token expire.
- Revoking in Settings ends access on the next call.
- PATs work exactly as before; `proof:agent-token-expiry` and
  `proof:studio-connect` pass unchanged.
- `plans/README.md` row updated; `SESSION.md` "Last updated" entry added.

## STOP conditions

- An excerpt in "Current state" no longer matches the code.
- `mcp-handler` or `@modelcontextprotocol/sdk` versions differ from 1.0.4 /
  1.32.2 and the APIs named above changed.
- Next.js does not serve `app/.well-known/*` (a dot folder) as routes. Report
  it, and propose a `rewrites` entry in `next.config.ts` instead.
- Claude Code or claude.ai refuses dynamic client registration and requires
  Client ID Metadata Documents (`client_id` as an HTTPS URL). Report which
  client and version; supporting it is a separate step with its own SSRF
  rules.
- Any change would make a PAT stop working, or would require changing
  `agentTokens.resolve`.
- The consent page would need a new color, a gradient, or a radius above
  `6px`.

## Maintenance notes

- Personal access tokens stay. Retiring them is a separate decision, after
  sign-in has worked in the field for a while.
- Master plan 5.9 scopes (`read`, `write`, `generate`, `review`) go into the
  `scope` field and the consent page later. Keep the single scope until then
  so clients do not cache a scope list that changes.
- Plan 034 (Claude Code plugin) depends on this plan: `.claude-plugin/plugin.json`
  plus a marketplace entry at the repo root, `mcpServers` with only the URL,
  and the canvas skill adapted from `extensions/gemini/skills/studio-canvas/`.
  Install: `/plugin marketplace add litterthanlit/studio-os`, then
  `/plugin install studio-os@studio-os`.
- Expired `oauthCodes` and revoked or expired `oauthGrants` rows should be
  deleted by a daily Convex cron. `convex/crons.ts` does not exist at
  `7b2d515`, so this is a follow-up, not part of this plan. Rows are small,
  and a code lives 60 s, so the table grows slowly.
