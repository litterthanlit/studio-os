# Plan 019 (M2A task A.6, part 1): New agent tokens expire, and the agent API says so when one has expired

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- convex/schema.ts convex/agentTokens.ts lib/agent/agent-api-auth.ts "app/(dashboard)/settings/AgentConnectionsSection.tsx" app/canvas-v1/components/AgentConnectPanel.tsx scripts/security-regression-check.ts package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. `convex/schema.ts` is a hotspot file, and
> plan 017 adds a table to it. Additions elsewhere in the file are expected.
> A change to an excerpt quoted below is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none. Plan 020 (the connect command) should follow it.
- **Category**: security
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

A coding agent reaches Studio OS with a personal access token. The token is
written into configuration files on the designer's machine: Cursor's,
Claude Code's, or an environment variable for Codex. Tokens never expire. A
token that leaks from one of those files works until someone notices and
revokes it by hand, and it can read, write and generate on the owner's
projects.

Milestone M2A adds a command that writes these tokens into several files at
once (plan 020). Before making that easier, new tokens should expire. After
this plan, a new token lasts 90 days unless the caller asks for another
length, an expired token is refused, the agent API (`/api/agent/*`) answers
with a message that says it expired, and the Settings page shows when each
token ends. Tokens that already exist are not changed.

One limit, stated up front: the MCP endpoint (`/api/mcp`) refuses an expired
token with the same plain 401 it gives any bad token. See Maintenance notes.

## Current state

Line numbers are for commit `25127c3`.

- **The table** (`convex/schema.ts:534-545`):

  ```ts
  agentTokens: defineTable({
    userId: v.id("users"),
    name: v.string(),
    tokenHash: v.string(),
    prefix: v.string(),
    projectId: v.optional(v.id("projects")),
    lastUsedAt: v.optional(timestamp),
    createdAt: timestamp,
    revokedAt: v.optional(timestamp),
  })
    .index("by_user", ["userId"])
    .index("by_hash", ["tokenHash"]),
  ```

- **Creating a token** (`convex/agentTokens.ts:60-114`):

  ```ts
  export const create = mutation({
    args: {
      name: v.string(),
      projectId: v.optional(v.id("projects")),
    },
    returns: v.object({
      id: v.id("agentTokens"),
      token: v.string(),
      prefix: v.string(),
      name: v.string(),
      projectId: v.optional(v.id("projects")),
    }),
    handler: async (ctx, args) => {
      ...
      const activeCount = existing.filter((row) => row.revokedAt == null).length;
      if (activeCount >= MAX_TOKENS_PER_USER) {
        throw new Error("TOKEN_LIMIT_REACHED");
      }

      const token = generatePlaintextToken();
      const tokenHash = await sha256Hex(token);
      const prefix = token.slice(0, 16);
      const time = now();
      const id = await ctx.db.insert("agentTokens", {
        userId: user._id,
        name,
        tokenHash,
        prefix,
        projectId: args.projectId,
        createdAt: time,
      });
      ...
      return { id, token, prefix, name, projectId: args.projectId };
  ```

- **The module imports its helpers from `./auth`**
  (`convex/agentTokens.ts:4`):

  ```ts
  import { now, requireUser, writeAuditLog } from "./auth";
  ```

  `convex/auth.ts` builds the sign-in providers when it loads, which an
  offline proof cannot do (`scripts/lib/convex-auth-server-stub.ts:14-15`
  throws "convexAuth is not available in proofs"). The same three functions
  are exported by `convex/authHelpers.ts` (lines 43, 114, 118), and other
  modules import them from there, for example `convex/assets.ts:4`. Step 2
  changes this import so the proof in Step 5 can load the module.

- **Listing** (`convex/agentTokens.ts:10-17`, `:37-58`): `tokenListItem` has
  `_id`, `name`, `prefix`, `projectId`, `createdAt`, `lastUsedAt`.
  `listMine` returns rows where `revokedAt == null`.

- **Checking a token** (`convex/agentTokens.ts:135-166`):

  ```ts
  export const resolve = mutation({
    args: {
      tokenHash: v.string(),
      serviceSecret: v.string(),
    },
    returns: v.union(
      v.null(),
      v.object({
        userId: v.id("users"),
        projectId: v.optional(v.id("projects")),
      }),
    ),
    handler: async (ctx, args) => {
      assertServiceSecret(args.serviceSecret);
      if (!args.tokenHash.trim()) return null;

      const row = await ctx.db
        .query("agentTokens")
        .withIndex("by_hash", (q) => q.eq("tokenHash", args.tokenHash))
        .unique();
      if (!row || row.revokedAt) return null;

      const user = await ctx.db.get(row.userId);
      if (!user || user.status !== "active") return null;

      await ctx.db.patch(row._id, { lastUsedAt: now() });
      return {
        userId: row.userId as Id<"users">,
        projectId: row.projectId,
      };
    },
  });
  ```

- **The server side that calls it** (`lib/agent/agent-api-auth.ts:31-59`):

  ```ts
  const tokenHash = await hashAgentAccessToken(token);
  const resolved = await client.mutation(api.agentTokens.resolve, {
    tokenHash,
    serviceSecret,
  });
  if (!resolved?.userId) {
    return { ok: false, status: 401, error: "Invalid auth token" };
  }
  ```

- **Where tokens are shown.**
  `app/(dashboard)/settings/AgentConnectionsSection.tsx` lists tokens from
  `api.agentTokens.listMine` (line 82) under the label "Active tokens"
  (line 267) and types each row with `createdAt` and `lastUsedAt` (lines
  277-278). It does not render either date. Each row shows one line of
  small text:

  ```tsx
  // app/(dashboard)/settings/AgentConnectionsSection.tsx:285-287
  <div className="mt-0.5 font-mono text-[11px] text-text-muted">
    {token.prefix}…{bound ? ` · ${bound.name}` : " · all projects"}
  </div>
  ```

  After a token is created, line 259 shows the hint
  "Copy this now. It cannot be shown again. Set it as `{STUDIO_OS_API_TOKEN_ENV}`."
  `app/canvas-v1/components/AgentConnectPanel.tsx` mints a project-bound
  token (line 71, `useMutation(api.agentTokens.create)`) and shows it once
  with the text "Copy this token now. It cannot be shown again." (line 179).

- **Proofs can run Convex functions offline.** `scripts/lib/fake-convex.ts`
  exports `installConvexAuthStub`, `FakeConvex` and `seedOwner`.
  `scripts/preferences-proof.ts` lines 21-37 show the setup: install the
  stub, import the Convex module dynamically inside `main()`, create a
  `FakeConvex`, seed an owner, call `db.as(userId)`, then
  `await db.run(fn, args)`. `db.insertRaw(table, doc)` inserts a row
  directly.

- **Design system rules for the UI text** (`CLAUDE.md`): Geist Sans for UI
  text; secondary text `#6B6B6B`; no new colours; no emojis. Inside the
  editor (`app/canvas-v1`) the semantic token classes are used. Match the
  classes the neighbouring lines already use.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:agent-token-expiry` | exit 0 |
| Auth proofs | `npm run proof:convex-auth-path`, `npm run proof:agent-platform`, `npm run security:regression` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `convex/schema.ts` (one optional field on `agentTokens`)
- `convex/agentTokens.ts`
- `lib/agent/agent-api-auth.ts` (the personal access token branch)
- `app/(dashboard)/settings/AgentConnectionsSection.tsx` (show the expiry)
- `app/canvas-v1/components/AgentConnectPanel.tsx` (one sentence)
- `scripts/agent-token-expiry-proof.ts` (create)
- `scripts/security-regression-check.ts` (one check)
- `package.json` (one script line)
- `plans/README.md` (this plan's status row only)

**Out of scope** (do NOT touch, even though they look related):
- Tokens that already exist. They have no `expiresAt` and keep working.
  Ending them is the owner's decision.
- Token scopes (read, write, generate). Master plan task 5.9 owns those.
- The project list a project-bound token can see (finding S-14).
- Any control in the UI for choosing the lifetime. The default applies.
- `app/api/mcp/route.ts`. It drops the reason a token was refused (line 41,
  `if (!auth.ok) return undefined;`). Passing the reason through the MCP
  library is a separate change. See Maintenance notes.
- Any Convex deploy.

## Git workflow

- Branch: `advisor/019-agent-tokens-expire`, from `main`.
- One commit: `feat(agent): new agent tokens expire after 90 days; expired tokens are refused with a clear message`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Schema

In `convex/schema.ts`, add to the `agentTokens` table, after `revokedAt`:

```ts
/** When the token stops working. Absent on tokens created before expiry existed: those do not expire. */
expiresAt: v.optional(timestamp),
```

**Verify**: `npm run typecheck` exits 0.

### Step 2: Create, list and resolve

In `convex/agentTokens.ts`:

0. Change line 4 to
   `import { now, requireUser, writeAuditLog } from "./authHelpers";`.
   Nothing else about the three functions changes.
1. Add constants near the top:

   ```ts
   const DEFAULT_TOKEN_DAYS = 90;
   const MAX_TOKEN_DAYS = 365;
   const DAY_MS = 24 * 60 * 60 * 1000;
   ```

2. `tokenListItem`: add `expiresAt: v.optional(v.number()),`.
3. `listMine`: include `expiresAt: row.expiresAt` in each returned item.
   Expired tokens stay in the list so the designer can see them and revoke
   them.
4. `create`:
   - Add the argument `expiresInDays: v.optional(v.number()),`.
   - Add `expiresAt: v.number(),` to `returns`.
   - Count only live tokens against the limit:
     `const activeCount = existing.filter((row) => row.revokedAt == null && (row.expiresAt == null || row.expiresAt > time)).length;`
     Move `const time = now();` above this line so it is defined.
   - Compute the lifetime:

     ```ts
     // A value that is not a finite number (NaN, Infinity) falls back to the default. Without this
     // check NaN would produce a token whose expiry comparison is always false, so it would never expire.
     const requestedDays = typeof args.expiresInDays === "number" && Number.isFinite(args.expiresInDays)
       ? args.expiresInDays
       : DEFAULT_TOKEN_DAYS;
     const days = Math.min(MAX_TOKEN_DAYS, Math.max(1, Math.round(requestedDays)));
     const expiresAt = time + days * DAY_MS;
     ```

   - Add `expiresAt` to the inserted row, to the audit log's `metadata`, and
     to the returned object.
5. `resolve`:
   - Extend `returns` with a third variant:
     `v.object({ expired: v.literal(true) })`.
   - After the `revokedAt` check, add:

     ```ts
     if (row.expiresAt != null && row.expiresAt <= now()) return { expired: true as const };
     ```

   An expired token does not update `lastUsedAt`.

**Verify**: `npm run typecheck` exits 0.

### Step 3: Tell the caller the token expired

In `lib/agent/agent-api-auth.ts`, inside `authorizeAgentPersonalAccessToken`,
before the existing `if (!resolved?.userId)` check, add:

```ts
if (resolved && "expired" in resolved && resolved.expired) {
  return { ok: false, status: 401, error: "Token expired. Create a new one in Studio OS, Settings, Agent connections." };
}
```

Change nothing else in the file.

**Verify**: `npm run typecheck` exits 0.

### Step 4: Show the expiry

1. `app/(dashboard)/settings/AgentConnectionsSection.tsx`:
   - Add `expiresAt?: number;` to the row type near line 277.
   - Near the component's other hooks (lines 87-93), add
     `const [nowMs] = React.useState(() => Date.now());`. The file imports
     React as `import * as React from "react"` and calls `React.useState`.
     Do not call `Date.now()` directly while rendering.
     `lib/canvas/canvas-context.tsx:114` uses the same pattern.
   - In the row's small text line (lines 285-287, quoted under Current
     state), append one more part after the project part:
     - no `expiresAt`: ` · No expiry`
     - `expiresAt > nowMs`: ` · Expires <date>`
     - otherwise: ` · Expired <date>`

     where `<date>` is `new Date(token.expiresAt).toLocaleDateString()`.
   - Change the label on line 267 from `Active tokens` to `Tokens`, because
     the list now also shows expired ones.
   - Change the hint on line 259 to
     ``Copy this now. It cannot be shown again. It expires in 90 days. Set it as `{STUDIO_OS_API_TOKEN_ENV}`.``
     keeping the JSX expression as it is.

   Do not add a colour. The word "Expired" carries the meaning, which also
   keeps it readable for people who cannot tell colours apart.
2. `app/canvas-v1/components/AgentConnectPanel.tsx`: change the sentence on
   line 179 to
   `Copy this token now. It cannot be shown again. It expires in 90 days.`

**Verify**: `npm run typecheck`, `npm run lint` and `npm run build` exit 0.

### Step 5: Prove it

Create `scripts/agent-token-expiry-proof.ts` and register
`"proof:agent-token-expiry": "npx tsx scripts/agent-token-expiry-proof.ts",`.
Follow `scripts/preferences-proof.ts` for the fake Convex setup. Set
`process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret"` before importing
`convex/agentTokens`. `seedOwner` creates a user with `status: "active"`,
which `resolve` requires.

Every row you insert with `db.insertRaw("agentTokens", ...)` needs `userId`,
`name`, `prefix`, `createdAt` and its own distinct `tokenHash`. `listMine`
filters by `userId` and sorts by `createdAt`, and `resolve` looks a row up
by `tokenHash` and expects exactly one.

To test `resolve`, compute a token's hash with `hashAgentAccessToken` from
`../lib/agent/agent-token`.

1. **Default lifetime.** `create({ name: "t" })` returns `expiresAt` within
   one second of `Date.now() + 90 * 24 * 60 * 60 * 1000`, and the stored row
   has the same value.
2. **Requested lifetime.** `expiresInDays: 7` gives about 7 days.
   `expiresInDays: 0` gives 1 day. `expiresInDays: 9999` gives 365 days.
   `expiresInDays: NaN` gives 90 days, and the stored `expiresAt` is a
   finite number (`Number.isFinite`).
3. **A live token resolves.** `resolve` with the new token's hash and the
   right secret returns the owner's `userId`, and the row's `lastUsedAt` is
   set.
4. **An expired token is refused.** Insert a row with `db.insertRaw` whose
   `expiresAt` is `Date.now() - 1000` and whose `tokenHash` is the hash of a
   token string you choose. `resolve` returns `{ expired: true }`, and the
   row's `lastUsedAt` is still unset.
5. **A token without `expiresAt` still resolves.** Insert a row with no
   `expiresAt`. `resolve` returns the `userId`.
6. **A revoked token is refused as before.** With `revokedAt` set, `resolve`
   returns `null`, whether or not it is also expired.
7. **The list shows expiry.** `listMine` includes `expiresAt` for the created
   token, and includes the expired token from case 4.
8. **Expired tokens do not count against the limit.** Seed a second user
   who has no tokens. Insert 20 expired rows for that user: `create`
   succeeds. Seed a third user who has no tokens. Insert 20 rows with
   `expiresAt` in the future for that user: `create` throws
   `TOKEN_LIMIT_REACHED`.
9. **Wiring.** `lib/agent/agent-api-auth.ts` read as text matches
   `/Token expired/`.

End with `console.log("[proof:agent-token-expiry] ok");`.

Add one entry to `scripts/security-regression-check.ts`:
`convex/agentTokens.ts` matches `/expiresAt <= now\(\)/`.

**Verify**: `npm run proof:agent-token-expiry` and
`npm run security:regression` exit 0.

### Step 6: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- New `scripts/agent-token-expiry-proof.ts`, nine cases.
- Regression: `proof:convex-auth-path`, `proof:agent-platform`.
- Not testable offline: the Settings page. Give the operator this check,
  marked as not run: create a token on a test copy and confirm the list
  shows "Expires" with a date about 90 days ahead, and that an older token
  shows "No expiry".

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:agent-token-expiry`
- [ ] `grep -c "expiresAt" convex/agentTokens.ts` prints at least `6`
- [ ] `grep -c "Token expired" lib/agent/agent-api-auth.ts` prints `1`
- [ ] `grep -c 'from "./authHelpers"' convex/agentTokens.ts` prints `1`
- [ ] `git status --short` lists only the in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- An excerpt under "Current state" does not match the file.
- `scripts/lib/fake-convex.ts` cannot run `create`, `listMine` or `resolve`
  (for example `crypto.subtle` is missing in the proof's runtime). Report
  what failed.
- Another caller of `api.agentTokens.resolve` exists besides
  `lib/agent/agent-api-auth.ts`
  (`grep -rn "agentTokens.resolve" lib app convex scripts`). It would
  receive the new `{ expired: true }` shape. Report it.
- Another caller of `api.agentTokens.create` passes arguments in a way the
  new optional field breaks.

## Maintenance notes

- **Existing tokens never expire.** They show "No expiry" in Settings. The
  owner can revoke them and mint new ones. Forcing an expiry on old tokens
  would break connected agents without warning, so this plan does not.
- **Ninety days is a default, not a policy.** `create` accepts 1 to 365 days.
  A lifetime picker in the UI is a small follow-up.
- **Renewal.** There is no "extend" action. A designer mints a new token and
  runs the connect command again (plan 020).
- **Plan 020's `doctor` command** reads the "Token expired" message to tell
  the designer why a connection stopped working. It calls
  `/api/agent/projects`, which carries the message.
- **The MCP endpoint does not say why.** `app/api/mcp/route.ts:40-41` turns
  any refused token into `undefined`, and the MCP library answers with its
  own 401. So Claude Code, Codex and Cursor show a plain authentication
  failure for an expired token. `studio-os doctor` (plan 020) is how the
  designer learns the reason. Whether the MCP library can carry a custom
  message was not checked; that is the follow-up.
- Reviewer: confirm that a token with no `expiresAt` still resolves, so
  nothing connected today breaks on deploy.
