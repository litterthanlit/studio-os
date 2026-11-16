# Plan 004: The admin role requires a verified email, and sign-in redirects only to this site's exact origin

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- convex/auth.ts convex/authHelpers.ts convex/authorization.ts convex/users.ts scripts/security-regression-check.ts package.json`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding. On a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

Two sign-in checks trust more than they should.

First, a user becomes an admin when their email address is on an allowlist.
The email is copied from the sign-up form. The Password provider does not
verify that the person owns the address. Someone who signs up with an admin's
address and any password is given the admin role. Admin unlocks the
inspiration-library administration functions, which spend third-party API
quota, and the evaluation labelling functions.

Second, after sign-in the server decides where to send the browser. It accepts
any address that starts with the site's address as text. An address on a
different host that merely begins with the same characters passes the check.
Sign-in links carry a one-time code to that address.

After this plan the admin role is granted only when the email is verified, and
redirects are accepted only when their origin equals the site's origin.

## Current state

All line numbers are for commit `3ccda8b`.

- `convex/auth.ts` configures Convex Auth:

  ```ts
  // convex/auth.ts:46-58
  export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
    providers: [
      Password,
      Resend({
        from: authFromAddress(),
        ...(process.env.AUTH_RESEND_KEY || process.env.RESEND_API_KEY
          ? { apiKey: process.env.AUTH_RESEND_KEY ?? process.env.RESEND_API_KEY }
          : {}),
      }),
      Google,
      Anonymous,
    ],
  ```

  `Password` is used with no options, so it does not verify email addresses.

  ```ts
  // convex/auth.ts:59-78
  callbacks: {
    async redirect({ redirectTo }) {
      const site = (process.env.SITE_URL ?? "").replace(/\/$/, "");
      // Without SITE_URL the auth library crashes on a relative URL with an unreadable error.
      if (!site) throw new Error("SITE_URL is not set on this Convex deployment. Set it to the site's address.");
      if (!redirectTo) return site;
      if (redirectTo.startsWith("/") && !redirectTo.startsWith("//") && !redirectTo.includes("://")) {
        return `${site}${redirectTo}`;
      }
      if (redirectTo.startsWith(site)) return redirectTo;
      return site;
    },
    async afterUserCreatedOrUpdated(ctx, { userId, profile }) {
      await syncStudioUserRecord(ctx, userId, {
        email: profile.email ?? null,
        name: typeof profile.name === "string" ? profile.name : null,
        pictureUrl: typeof profile.image === "string" ? profile.image : null,
      });
    },
  },
  ```

  The line `if (redirectTo.startsWith(site)) return redirectTo;` is the prefix
  match.

- `convex/authHelpers.ts` grants the role:

  ```ts
  // convex/authHelpers.ts:148-164  (inside syncStudioUserRecord)
  const existing = await ctx.db.get(userId);
  if (!existing) return userId;
  const time = now();
  const email = (identity?.email ?? existing.email)?.toLowerCase();
  await ctx.db.patch(userId, {
    ...
    email,
    ...
  });
  await ensureAllowlistedAdminRole(ctx, userId, email, time);
  return userId;
  ```

  ```ts
  // convex/authHelpers.ts:167-185
  export async function ensureAllowlistedAdminRole(
    ctx: MutationCtx,
    userId: Id<"users">,
    email: string | undefined,
    time: number
  ) {
    if (!email || !adminEmails().has(email)) return;
    const existingRole = await ctx.db
      .query("roles")
      .withIndex("by_user_role", (q: any) => q.eq("userId", userId).eq("role", "admin"))
      .unique();
    if (existingRole) {
      await ctx.db.patch(existingRole._id, { updatedAt: time });
      return;
    }
    await ctx.db.insert("roles", {
      userId,
      role: "admin",
      source: "allowlist",
      createdAt: time,
      updatedAt: time,
    });
  }
  ```

  `adminEmails()` reads the comma-separated `CONVEX_ADMIN_EMAILS` (or
  `ADMIN_EMAILS`) environment variable and lowercases each entry.

  `syncStudioUserRecord` is called from `convex/auth.ts:71` (the callback
  above) and from `convex/users.ts:19`, `:31`, `:46` (the `storeCurrent`
  mutation, which any signed-in user can call).

- The admin check also has an allowlist shortcut that needs no role row:

  ```ts
  // convex/authHelpers.ts:53-71
  export async function requireAdmin(ctx: AnyCtx): Promise<Doc<"users">> {
    const identity = await requireIdentity(ctx);
    const user = await getCurrentUser(ctx);
    const email = identity.email?.toLowerCase();
    const allowlisted = Boolean(email && adminEmails().has(email));

    if (!user) {
      if (allowlisted) throw new Error("ADMIN_USER_NOT_STORED");
      throw new Error("UNAUTHORIZED");
    }

    const role = await ctx.db
      .query("roles")
      .withIndex("by_user_role", (q: any) => q.eq("userId", user._id).eq("role", "admin"))
      .unique();

    if (!allowlisted && !role) throw new Error("ADMIN_REQUIRED");
    return user;
  }
  ```

  `convex/authorization.ts:6-28` (`assertAdminIdentity`, an internal query
  called from `convex/inspirationAdminActions.ts:147`) repeats the same logic
  with an `email` argument.

- The `users` table already records verification:

  ```ts
  // convex/schema.ts:38-45
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
  ```

  Convex Auth sets `emailVerificationTime` when a provider proves the address:
  OAuth sign-in (Google) and email-link sign-in (Resend). A Password sign-up
  without the `verify` option leaves it unset. Step 1 confirms this against
  the installed library, because the advisor could not read `node_modules`.

- `scripts/security-regression-check.ts` is the security gate. It is a list of
  `[name, () => void]` checks that read source files as text. Model new
  entries on the existing ones (lines 11-30).

- `convex/` files that export only plain functions are allowed. A helper file
  with no Convex function exports deploys fine and can be imported by a
  `tsx` proof script, as long as it does not import `@convex-dev/auth` or
  `./_generated/server`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:auth-policy` | exit 0 |
| Security gate | `npm run security:regression` | exit 0 |
| Auth proof | `npm run proof:convex-auth-path` | exit 0 |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `convex/authPolicy.ts` (create; pure helpers only)
- `convex/auth.ts` (the `redirect` callback only)
- `convex/authHelpers.ts` (`syncStudioUserRecord`, `ensureAllowlistedAdminRole`, `requireAdmin`)
- `convex/authorization.ts` (`assertAdminIdentity`, plus one new internal query)
- `scripts/auth-policy-proof.ts` (create)
- `scripts/security-regression-check.ts` (add checks)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- The provider list in `convex/auth.ts`. Do not add `verify` to `Password`,
  and do not remove `Anonymous`. Both are owner decisions with their own
  rollout (email delivery, and the test-copy guest sign-in).
- Deleting any `roles` row, in any deployment. This plan adds a read-only
  query that lists suspect rows. The owner decides what to remove.
- Any Convex deploy or environment variable change. Do not run
  `npx convex deploy`. Do not read or print the value of
  `CONVEX_ADMIN_EMAILS`.
- `app/auth/login/page.tsx`. Its client-side redirect sanitising stays.

## Git workflow

- Branch: `advisor/004-admin-role-and-auth-redirect`, from `main`.
- Two commits: `fix(auth): grant the allowlisted admin role only for a verified email`
  and `fix(auth): accept sign-in redirects only on the site's own origin`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Confirm how the library records verification

Run:

```
grep -rln "emailVerificationTime" node_modules/@convex-dev/auth/dist/server | head
```

Open the file that builds the user document on sign-in (in version 0.0.95 it
is under `node_modules/@convex-dev/auth/dist/server/implementation/`). Confirm
both statements:

1. `emailVerificationTime` is set when the provider type is OAuth or when the
   profile carries `emailVerified`.
2. For a credentials provider (Password) without verification, it is not set.

**Verify**: you can quote the lines for both statements in your report. If
either is false, see STOP conditions.

### Step 2: Add the pure policy helpers

Create `convex/authPolicy.ts` with no imports:

```ts
/** True only when the stored user's email is verified and on the allowlist. */
export function isVerifiedAllowlistedAdmin(
  user: { email?: string | null; emailVerificationTime?: number | null } | null | undefined,
  allowlist: ReadonlySet<string>,
): boolean {
  if (!user?.emailVerificationTime) return false;
  const email = user.email?.trim().toLowerCase();
  return Boolean(email && allowlist.has(email));
}

/**
 * Where to send the browser after sign-in. Relative paths are joined to the
 * site. Absolute URLs are accepted only when their origin equals the site's.
 */
export function resolveAuthRedirect(siteUrl: string, redirectTo: string | null | undefined): string {
  const site = siteUrl.replace(/\/$/, "");
  if (!redirectTo) return site;
  if (redirectTo.startsWith("/") && !redirectTo.startsWith("//") && !redirectTo.includes("://") && !redirectTo.includes("\\")) {
    return `${site}${redirectTo}`;
  }
  try {
    if (new URL(redirectTo).origin === new URL(site).origin) return redirectTo;
  } catch {
    // Not a URL: fall through to the site root.
  }
  return site;
}
```

**Verify**: `npm run typecheck` exits 0.

### Step 3: Use the redirect helper

In `convex/auth.ts`, import `resolveAuthRedirect` from `./authPolicy` and
replace the body of `redirect` after the `SITE_URL` check:

```ts
async redirect({ redirectTo }) {
  const site = (process.env.SITE_URL ?? "").replace(/\/$/, "");
  // Without SITE_URL the auth library crashes on a relative URL with an unreadable error.
  if (!site) throw new Error("SITE_URL is not set on this Convex deployment. Set it to the site's address.");
  return resolveAuthRedirect(site, redirectTo);
},
```

**Verify**: `grep -n "startsWith(site)" convex/auth.ts` returns no matches.

### Step 4: Require a verified email for the role

In `convex/authHelpers.ts`:

1. Import `isVerifiedAllowlistedAdmin` from `./authPolicy`.
2. In `syncStudioUserRecord`, replace the call
   `await ensureAllowlistedAdminRole(ctx, userId, email, time);` with:

   ```ts
   const fresh = await ctx.db.get(userId);
   if (isVerifiedAllowlistedAdmin(fresh, adminEmails())) {
     await ensureAllowlistedAdminRole(ctx, userId, email, time);
   }
   ```

3. In `requireAdmin`, replace the two lines that compute `email` and
   `allowlisted` so the shortcut uses the stored, verified email:

   ```ts
   const identityEmail = identity.email?.toLowerCase();
   const identityAllowlisted = Boolean(identityEmail && adminEmails().has(identityEmail));
   const allowlisted = isVerifiedAllowlistedAdmin(user, adminEmails());
   ```

   and change the `if (!user)` block to use `identityAllowlisted` for the
   `ADMIN_USER_NOT_STORED` error. The final line
   `if (!allowlisted && !role) throw new Error("ADMIN_REQUIRED");` stays.

4. Leave `ensureAllowlistedAdminRole` itself unchanged. It stays exported.

In `convex/authorization.ts`, apply the same change to `assertAdminIdentity`:
compute `allowlisted` with `isVerifiedAllowlistedAdmin(user, adminEmails())`
after loading `user`, and keep the `args.email` allowlist test only for the
`ADMIN_USER_NOT_STORED` error.

**Verify**: `npm run typecheck` exits 0.
`grep -n "ensureAllowlistedAdminRole(" convex/authHelpers.ts` shows the call
inside the `if (isVerifiedAllowlistedAdmin(` block and the function definition,
and nothing else.

### Step 5: Add a read-only audit query

In `convex/authorization.ts`, add an `internalQuery` named
`listUnverifiedAllowlistAdmins` with no arguments. It reads `roles` through
the `by_role` index for `role === "admin"`, loads each user, and returns
`{ roleId, userId, source, hasVerifiedEmail }` for every row where
`source === "allowlist"` and the user has no `emailVerificationTime`. It must
not return email addresses and must not write anything.

**Verify**: `npm run typecheck` exits 0. The function is exported with
`internalQuery`, not `query`.

### Step 6: Prove the policy

Create `scripts/auth-policy-proof.ts`, importing the two helpers from
`../convex/authPolicy`. Assert:

`isVerifiedAllowlistedAdmin`, with allowlist `new Set(["owner@example.com"])`:
1. Verified, allowlisted email → `true`.
2. Allowlisted email, no `emailVerificationTime` → `false`.
3. Verified, email not on the list → `false`.
4. Mixed-case stored email with verification → `true`.
5. `null` user → `false`.

`resolveAuthRedirect`, with site `https://studio-os.io`:
6. `undefined` → the site.
7. `/canvas?project=abc` → `https://studio-os.io/canvas?project=abc`.
8. `https://studio-os.io/home` → unchanged.
9. A URL on a different host whose text begins with the site string (build it
   in the test as `` `${site}.example.org/x` ``) → the site.
10. A URL with the site as its user-info part (build it as
    `` `${site}@example.org/x` ``) → the site.
11. `//example.org/x` → the site.
12. A string that is not a URL → the site.
13. Site given with a trailing slash behaves the same.

Then read `convex/auth.ts` and `convex/authHelpers.ts` as text and assert
`convex/auth.ts` matches `/resolveAuthRedirect\(site, redirectTo\)/` and does
not match `/startsWith\(site\)/`, and `convex/authHelpers.ts` matches
`/isVerifiedAllowlistedAdmin\(fresh, adminEmails\(\)\)/`.

Register `"proof:auth-policy": "npx tsx scripts/auth-policy-proof.ts",` in
`package.json`.

**Verify**: `npm run proof:auth-policy` exits 0.

### Step 7: Extend the security gate

In `scripts/security-regression-check.ts`, add two entries to `checks`:

- "admin allowlist requires a verified email": `convex/authHelpers.ts` matches
  `/isVerifiedAllowlistedAdmin/` and `convex/authorization.ts` matches it too.
- "auth redirect compares origins": `convex/auth.ts` does not match
  `/redirectTo\.startsWith\(site\)/`.

**Verify**: `npm run security:regression` and `npm run proof:all` exit 0.

## Test plan

- New `scripts/auth-policy-proof.ts`, 13 behavioural cases plus wiring checks.
- `proof:convex-auth-path` must still pass.
- Not testable offline: the live sign-in flow. Give the operator this check:
  on the dev deployment, sign in with Google and confirm the redirect to
  `/home` works; then request a sign-in with a `redirectTo` on another host
  and confirm the browser lands on the site root.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:auth-policy`
- [ ] `grep -n "startsWith(site)" convex/auth.ts` returns no matches
- [ ] `convex/authPolicy.ts` has no `import` lines
- [ ] `git status --short` lists only the in-scope files
- [ ] The report tells the operator how to run the audit query (see Maintenance notes)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- Step 1 shows the library does not set `emailVerificationTime` for Google or
  email-link sign-in. Applying Step 4 would then lock every admin out.
- The `users` table in `convex/schema.ts` no longer has
  `emailVerificationTime`.
- You find a third place that grants or checks admin from an email. Report its
  `file:line`.
- The typecheck fails inside `convex/_generated`. Those files are generated;
  do not edit them.

## Maintenance notes

- **For the owner, after deploy.** Run the audit query against each
  deployment and review the rows before removing anything:

  ```bash
  npx convex run authorization:listUnverifiedAllowlistAdmins
  ```

  A row means an admin role was granted from the allowlist to a user whose
  email was never verified. A legitimate admin who signed up with a password
  appears here too. They keep working, because the role row is still honoured.
  To clear the row, have them sign in once with Google or an email link, or
  remove the row by hand.
- **New admins** must sign in with Google or an email link. A password-only
  account on the allowlist is no longer promoted.
- **Related open items not fixed here**: the Password provider still accepts
  unverified sign-ups, the Anonymous provider is still enabled on production,
  and `@auth/core` has an advisory about email normalisation (plan 006).
- **Reviewer**: confirm `requireAdmin` still honours an existing role row, so
  no current admin loses access on deploy.
