# Plan 005: Agent and MCP requests are rate-limited per user, and model-spending routes have daily caps

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- lib/security/api-guard.ts lib/agent/agent-api-auth.ts app/api/agent app/api/mcp/route.ts lib/convex/server.ts .env.example scripts/security-regression-check.ts package.json`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding. On a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (touches ten routes; limits change for real users)
- **Depends on**: none (plan 001 recommended first)
- **Category**: security
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

Coding agents call Studio OS through ten routes under `/api/agent/`. Three of
them run the generation pipeline on the operator's model API key. One cold
generation is roughly 18 to 24 model calls. The only limit on these routes is
a per-hour request count, and it is keyed by the caller's IP address, not by
the user or the token. This has three consequences:

1. The hosted MCP endpoint calls these routes from the server itself, so all
   MCP users are probably counted against the server's own address and share
   one bucket. One busy user can lock everyone out.
2. A caller who changes IP address gets a fresh bucket each time.
3. The limit is counted before the token is checked, so unauthenticated
   requests create rate-limit rows in the database.

There is also no cap per day and no cap across all users, so nothing bounds
total model spend. After this plan, a request is authenticated first, counted
against the user who owns the token, and generation routes also count against
a per-user daily cap and a global daily cap.

## Current state

All line numbers are for commit `3ccda8b`.

- `lib/security/api-guard.ts` is the shared request guard.

  ```ts
  // lib/security/api-guard.ts:6-16
  type GuardOptions = {
    requireAuth?: boolean;
    maxBytes?: number;
    rateLimit?: {
      limit: number;
      windowMs: number;
      namespace: string;
    };
  };

  type RequestGuardOptions = Omit<GuardOptions, "maxBytes">;
  ```

  ```ts
  // lib/security/api-guard.ts:71-81  (inside guardRequest)
  if (options.rateLimit) {
    const subjectKey = userId ? `user:${userId}` : `ip:${getClientIp(req)}`;
    const limited = await consumeServerRouteLimit({
      namespace: options.rateLimit.namespace,
      subjectKey,
      limit: options.rateLimit.limit,
      windowMs: options.rateLimit.windowMs,
      provider: routeProvider(options.rateLimit.namespace),
      route: options.rateLimit.namespace,
      costCategory: options.rateLimit.limit <= 30 ? "expensive" : "standard",
    });
  ```

  `userId` is only set when `options.requireAuth` is true. `readGuardedJson`
  (lines 101-145) checks `content-length`, calls `guardRequest`, then reads and
  parses the body.

- Every agent route passes `requireAuth: false` and authenticates afterwards.
  Example:

  ```ts
  // app/api/agent/generate-screen/route.ts:32-47
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: { namespace: "agent-generate-screen", limit: 20, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, prompt } = guarded.body;
  if (!projectId || !prompt?.trim()) {
    return NextResponse.json({ error: "projectId and prompt are required" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  ```

  The ten routes and their current hourly limits:

  | File | Namespace | Limit per hour |
  |---|---|---|
  | `app/api/agent/projects/route.ts:23` | `agent-projects` | 60 |
  | `app/api/agent/generate-screen/route.ts:35` | `agent-generate-screen` | 20 |
  | `app/api/agent/request-design/route.ts:43` | `agent-request-design` | 20 |
  | `app/api/agent/review-implementation/route.ts:31` | `agent-review-implementation` | 30 |
  | `app/api/agent/design-contract/route.ts:31` | `agent-design-contract` | 60 |
  | `app/api/agent/canvas/route.ts:47` | `agent-canvas` | 120 |
  | `app/api/agent/generate-screen-set/route.ts:34` | `agent-generate-screen-set` | 10 |
  | `app/api/agent/visual-review/route.ts:40` | `agent-visual-review` | 30 |
  | `app/api/agent/screen-design/route.ts:28` | `agent-screen-design` | 120 |
  | `app/api/agent/runs/[id]/route.ts:15` | `agent-runs` | 1200 |

- `lib/agent/agent-api-auth.ts` authenticates agent callers.

  ```ts
  // lib/agent/agent-api-auth.ts:7-17
  export type AgentAuthResult =
    | {
        ok: true;
        userId: string | null;
        actingUserId?: string;
        boundProjectId?: string;
        devBypass: boolean;
        bearerToken?: string;
        serviceSecret?: string;
      }
    | { ok: false; status: number; error: string };
  ```

  `authorizeAgentRequest(req)` (lines 97-118) reads only headers. It returns
  `ok: true` with a `userId` for a personal access token or a signed-in
  session token, with `userId: null` and `serviceSecret` set for the internal
  service header, and with `devBypass: true` in local development.

  ```ts
  // lib/agent/agent-api-auth.ts:120-125
  export async function authorizeAgentProjectAccess(
    req: NextRequest | Request,
    projectId: string,
  ): Promise<AgentAuthResult & { projectId?: Id<"projects"> }> {
    const auth = await authorizeAgentRequest(req);
    if (!auth.ok) return auth;
  ```

  Resolving a personal access token runs a Convex mutation
  (`api.agentTokens.resolve`, line 40), so authenticating twice per request
  would double that write.

- `lib/convex/server.ts:12-37` exports `consumeServerRouteLimit(input)`, which
  calls the Convex mutation `providerSecurity.consumeServerRoute`. It takes
  `namespace`, `subjectKey`, `limit`, `windowMs`, `provider`, `route`,
  `costCategory` and optional `costUnits`. The bucket is a fixed window keyed
  by `namespace`, `subjectKey` and the window start
  (`convex/providerSecurity.ts:63-66`), so any `windowMs` works, including 24
  hours.

- `app/api/mcp/route.ts` serves the remote MCP endpoint. It has no rate
  limit. After token verification the request carries the user id:

  ```ts
  // app/api/mcp/route.ts:39-52  (inside verifyMcpToken)
  if (bearerToken) {
    const auth = await authorizeAgentBearerToken(bearerToken);
    if (!auth.ok) return undefined;
    return {
      token: bearerToken,
      clientId: auth.actingUserId ?? auth.userId ?? "studio-os",
      scopes: ["studio-os"],
      extra: {
        apiBase,
        actingUserId: auth.actingUserId ?? auth.userId,
        boundProjectId: auth.boundProjectId,
        devBypass: auth.devBypass,
      },
    };
  }
  ```

  ```ts
  // app/api/mcp/route.ts:67-70
  const authedHandler = withMcpAuth(
    (req) => handleStudioOsMcpHttpRequest(req, (req as AuthedRequest).auth),
    verifyMcpToken,
    { required: true },
  ```

  Each MCP tool call then calls an agent route over HTTP with the same bearer
  token (`lib/agent/mcp-tool-registry.ts:30-49`, `callStudioApi`). Once agent
  routes count by user, MCP traffic is counted by user as well.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered as `proof:<name>` in `package.json`. Proof scripts resolve the
  `@/` import alias through `tsconfig.json`. `scripts/agent-platform-proof.ts`
  is an existing proof that imports agent code.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:agent-rate-limit` | exit 0 |
| Agent proofs | `npm run proof:agent-platform`, `npm run proof:agent-runs`, `npm run security:regression` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `lib/security/api-guard.ts`
- `lib/agent/agent-api-auth.ts` (one optional parameter)
- `lib/agent/agent-rate-limit.ts` (create)
- the ten route files listed in the table above
- `app/api/mcp/route.ts`
- `scripts/agent-rate-limit-proof.ts` (create)
- `scripts/security-regression-check.ts` (add checks)
- `.env.example` (two variable names with placeholder numbers)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- `convex/providerSecurity.ts` and the Convex schema. The existing bucket
  mutation is enough.
- `lib/agent/mcp-tool-registry.ts`. It is a hotspot file and needs no change.
- The existing hourly limit numbers. Keep each namespace and number as it is.
- Non-agent routes such as `app/api/engine/runs/route.ts` and
  `app/api/canvas/generate-component/route.ts`. They already count by user.
- Token scopes and token expiry. Master plan task 5.9 owns those.
- Billing, credits, or per-user token metering.

## Git workflow

- Branch: `advisor/005-agent-rate-limits-per-user`, from `main`.
- Commits: `feat(security): rate limit subject can be supplied by the caller`,
  `fix(agent): authenticate before rate limiting and count by user`,
  `feat(agent): daily caps on model-spending agent routes`,
  `fix(mcp): rate limit the MCP endpoint per user`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Let the guard accept a subject and a limiter

In `lib/security/api-guard.ts`:

1. Extend the `rateLimit` option:

   ```ts
   rateLimit?: {
     limit: number;
     windowMs: number;
     namespace: string;
     /** Overrides the default subject (signed-in user, else client IP). */
     subjectKey?: string | null;
   };
   ```

2. Add to `GuardOptions`:
   `limiter?: typeof consumeServerRouteLimit;` (used by tests).
3. In `guardRequest`, compute
   `const subjectKey = options.rateLimit.subjectKey ?? (userId ? \`user:${userId}\` : \`ip:${getClientIp(req)}\`);`
   and call `(options.limiter ?? consumeServerRouteLimit)(...)`.
4. In `readGuardedJson`, pass `limiter: options.limiter` through to
   `guardRequest`.

Behaviour for every existing caller is unchanged, because both new fields are
optional.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Add the agent rate-limit helper

Create `lib/agent/agent-rate-limit.ts`:

```ts
import type { AgentAuthResult } from "@/lib/agent/agent-api-auth";
import { consumeServerRouteLimit } from "@/lib/convex/server";

type OkAuth = Extract<AgentAuthResult, { ok: true }>;

/** Rate-limit subject for an authenticated agent caller. Null means "fall back to IP". */
export function agentRateLimitSubject(auth: OkAuth): string | null {
  if (auth.userId) return `user:${auth.userId}`;
  if (auth.serviceSecret) return "service:internal";
  return null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function positiveIntFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function agentDailyCaps() {
  return {
    perUser: positiveIntFromEnv("STUDIO_OS_AGENT_DAILY_GENERATIONS", 100),
    global: positiveIntFromEnv("STUDIO_OS_GLOBAL_DAILY_GENERATIONS", 2000),
  };
}

/**
 * Daily caps for routes that spend model budget. Call after the hourly guard passed.
 * Returns the seconds to wait when a cap is reached.
 */
export async function consumeAgentDailyCaps(
  subjectKey: string,
  limiter: typeof consumeServerRouteLimit = consumeServerRouteLimit,
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number; scope: "user" | "global" }> {
  const caps = agentDailyCaps();
  const base = { windowMs: DAY_MS, provider: "internal" as const, costCategory: "free" as const, costUnits: 0 };
  const user = await limiter({ ...base, namespace: "agent-generation-day", route: "agent-generation-day", subjectKey, limit: caps.perUser });
  if (!user.allowed) return { allowed: false, retryAfterSeconds: Math.ceil(user.retryAfterMs / 1000), scope: "user" };
  const global = await limiter({ ...base, namespace: "agent-generation-day-global", route: "agent-generation-day-global", subjectKey: "global", limit: caps.global });
  if (!global.allowed) return { allowed: false, retryAfterSeconds: Math.ceil(global.retryAfterMs / 1000), scope: "global" };
  return { allowed: true };
}
```

The numbers 100 and 2000 are placeholders for the owner to tune. They are
high enough not to affect normal use.

**Verify**: `npm run typecheck` exits 0.

### Step 3: Let project authorization reuse an earlier result

In `lib/agent/agent-api-auth.ts`, add an optional third parameter to
`authorizeAgentProjectAccess`:

```ts
export async function authorizeAgentProjectAccess(
  req: NextRequest | Request,
  projectId: string,
  preAuthorized?: AgentAuthResult,
): Promise<AgentAuthResult & { projectId?: Id<"projects"> }> {
  const auth = preAuthorized ?? (await authorizeAgentRequest(req));
  if (!auth.ok) return auth;
```

Change nothing else in the function.

**Verify**: `npm run typecheck` exits 0.

### Step 4: Authenticate first in every agent route

For each of the ten route files, apply the same pattern. Shown for
`app/api/agent/generate-screen/route.ts`:

```ts
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{ ... }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-generate-screen",
      limit: 20,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;
  ...
  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
```

Rules:
- Import `authorizeAgentRequest` from `@/lib/agent/agent-api-auth` and
  `agentRateLimitSubject` from `@/lib/agent/agent-rate-limit`.
- Keep `requireAuth: false`. The agent routes use their own authentication,
  not the guard's.
- Keep each route's namespace, limit and window exactly as in the table.
- Where a route calls `authorizeAgentProjectAccess(req, projectId)`, pass
  `preAuth` as the third argument. Where a route calls
  `authorizeAgentRequest(req)` directly a second time (for example
  `projects/route.ts` and `runs/[id]/route.ts`), reuse `preAuth` instead.
- Routes that use `guardRequest` rather than `readGuardedJson` get the same
  treatment through `rateLimit.subjectKey`.

**Verify**: `npm run typecheck` exits 0.
`grep -L "agentRateLimitSubject" app/api/agent/*/route.ts "app/api/agent/runs/[id]/route.ts"`
prints nothing (every route uses it).

### Step 5: Add daily caps to the three generation routes

In `app/api/agent/generate-screen/route.ts`,
`app/api/agent/generate-screen-set/route.ts` and
`app/api/agent/request-design/route.ts`, after project authorization succeeds
and before any run is started:

```ts
const dailySubject = agentRateLimitSubject(preAuth);
if (dailySubject) {
  const daily = await consumeAgentDailyCaps(dailySubject);
  if (!daily.allowed) {
    return NextResponse.json(
      { error: daily.scope === "user" ? "Daily generation limit reached for this account" : "Studio OS is at its daily generation capacity" },
      { status: 429, headers: { "Retry-After": String(daily.retryAfterSeconds) } },
    );
  }
}
```

When `dailySubject` is `null` (local development bypass) no daily cap is
applied.

**Verify**: `npm run typecheck` exits 0.
`grep -l "consumeAgentDailyCaps" app/api/agent/*/route.ts | wc -l` prints `3`.

### Step 6: Rate limit the MCP endpoint

In `app/api/mcp/route.ts`, wrap the handler passed to `withMcpAuth`:

```ts
const authedHandler = withMcpAuth(
  async (req) => {
    const auth = (req as AuthedRequest).auth;
    const actingUserId = (auth?.extra as { actingUserId?: string } | undefined)?.actingUserId;
    if (actingUserId) {
      const limited = await consumeServerRouteLimit({
        namespace: "mcp",
        route: "mcp",
        subjectKey: `user:${actingUserId}`,
        limit: 1200,
        windowMs: 60 * 60 * 1000,
        provider: "internal",
        costCategory: "standard",
      });
      if (!limited.allowed) {
        return new Response(JSON.stringify({ error: "Too many requests" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)) },
        });
      }
    }
    return handleStudioOsMcpHttpRequest(req, auth);
  },
  verifyMcpToken,
  { required: true },
```

Import `consumeServerRouteLimit` from `@/lib/convex/server`. The existing
`withCors` wrapper around the handler's response must still apply to the 429
response; check how `authedHandler` is used below line 70 and keep that
wrapping.

**Verify**: `npm run typecheck` and `npm run build` exit 0.

### Step 7: Document the two variables

Add to `.env.example`, after the `STUDIO_OS_*` lines, with these placeholder
values and a comment line above them:

```
# Daily caps on agent generation routes (per user, and across all users).
STUDIO_OS_AGENT_DAILY_GENERATIONS=100
STUDIO_OS_GLOBAL_DAILY_GENERATIONS=2000
```

**Verify**: `grep -c "DAILY_GENERATIONS" .env.example` prints `2`.

### Step 8: Prove it

Create `scripts/agent-rate-limit-proof.ts`. Use a fake limiter that records
its calls and returns `{ configured: true, allowed, retryAfterMs, remaining }`.

1. **Subject.** `agentRateLimitSubject` returns `user:<id>` for an auth result
   with a `userId`, `service:internal` for `userId: null` with a
   `serviceSecret`, and `null` for the development bypass.
2. **Guard uses the supplied subject.** Call `guardRequest` with a
   `NextRequest` carrying `x-forwarded-for: 203.0.113.9`, `requireAuth: false`,
   a `rateLimit` with `subjectKey: "user:abc"` and the fake limiter. The fake
   limiter received `subjectKey: "user:abc"`.
3. **Guard falls back to IP.** Same call with `subjectKey: null`. The fake
   limiter received `ip:203.0.113.9`.
4. **Guard returns 429.** With a fake limiter that returns
   `allowed: false, retryAfterMs: 5000`, the result is `ok: false` and the
   response has status 429 and `Retry-After: 5`.
5. **Daily caps: allowed.** `consumeAgentDailyCaps("user:abc", fake)` calls the
   limiter twice, first with `namespace: "agent-generation-day"` and
   `subjectKey: "user:abc"`, then with `subjectKey: "global"`. Both use a
   24-hour window and `costUnits: 0`.
6. **Daily caps: user cap reached.** When the first call is denied, the result
   is `{ allowed: false, scope: "user" }` and the limiter was called once.
7. **Daily caps: global cap reached.** When only the second call is denied,
   the scope is `"global"`.
8. **Env override.** With `STUDIO_OS_AGENT_DAILY_GENERATIONS=7` set in
   `process.env`, `agentDailyCaps().perUser` is 7. With it set to `abc` or
   `-1`, it is 100.
9. **Wiring.** For each of the ten route files, the source matches
   `/authorizeAgentRequest\(req\)/` before the first match of
   `/readGuardedJson|guardRequest\(/`, and matches `/agentRateLimitSubject\(/`.

If importing `lib/security/api-guard.ts` from a `tsx` script fails because of
`next/server` or the generated Convex API, keep cases 1 and 5 to 9, replace
cases 2 to 4 with source-text assertions on `api-guard.ts`, and say so in
your report.

Register `"proof:agent-rate-limit": "npx tsx scripts/agent-rate-limit-proof.ts",`.

Add one entry to `scripts/security-regression-check.ts`: every agent route
file matches `/agentRateLimitSubject\(/`.

**Verify**: `npm run proof:agent-rate-limit`, `npm run security:regression`
and `npm run proof:all` exit 0.

## Test plan

- New `scripts/agent-rate-limit-proof.ts` with the nine cases above.
- Regression: `proof:agent-platform`, `proof:agent-runs`,
  `proof:agent-write-rebase`, `proof:visual-loop-mcp`.
- Not testable offline: the real limiter on a deployment. Give the operator
  this check for a test copy: call `/api/agent/projects` 61 times in an hour
  with one token and confirm the 61st returns 429, then call it with a second
  user's token and confirm it returns 200.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:agent-rate-limit`
- [ ] Every agent route file contains `agentRateLimitSubject(`
- [ ] Exactly three route files contain `consumeAgentDailyCaps(`
- [ ] `app/api/mcp/route.ts` contains `namespace: "mcp"`
- [ ] `git status --short` lists only the in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- A route's existing limit or namespace differs from the table.
- A route cannot authenticate before reading the body, because its
  authentication depends on a body field other than `projectId`.
- An agent proof fails after Step 4 for a reason other than a text pattern
  that needs updating.
- `consumeServerRouteLimit` no longer accepts `provider: "internal"` or
  `costUnits`.
- You would need to change `convex/providerSecurity.ts`.

## Maintenance notes

- **Tune the caps.** 100 per user per day and 2000 across all users per day
  are placeholders. Set real values in Vercel once there is usage data. A
  value that is too low blocks paying users with a 429.
- **Counting unit.** These caps count requests, not tokens or money. Per-user
  cost metering needs an owner id on the `modelCalls` table, which the master
  plan's Appendix B already specifies (`ownerId`, index `by_owner_day`) and
  the current schema lacks. That is a separate plan.
- **Order of consumption.** The per-user daily bucket is consumed before the
  global one. A request refused by the global cap still used one unit of the
  user's daily cap.
- **Rate-limit rows are never deleted** (`rateLimitBuckets` grows without
  bound). Keying by user reduces the row count, since a user has one subject,
  where IP keys create one per address. A cleanup job is a separate finding.
- **Reviewer**: check that no route authenticates twice (each personal access
  token check is a Convex mutation), and that unauthenticated requests now
  return 401 without calling the limiter.
