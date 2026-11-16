# Plan 006: Runtime dependencies with critical and high advisories are upgraded, and CI fails on new critical ones

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- package.json package-lock.json next.config.ts .github/workflows/ci.yml`
> If any in-scope file changed since this plan was written, re-run the audit
> command in Step 1 and work from its current output. Version numbers in this
> plan are a snapshot.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (a framework minor upgrade and an image-library upgrade)
- **Depends on**: plans/001-ci-verify-and-proofs.md (for Step 6 only; Steps 1-5 stand alone)
- **Category**: security
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

`npm audit --omit=dev` reported 3 critical, 19 high and 10 moderate
advisories on 2026-11-13. The critical ones are in `next` (the web framework)
and `@auth/core` (sign-in). The high ones include the MCP server libraries
that sit behind the public `/api/mcp` endpoint and `sharp`, which decodes
images that users upload. An earlier security pass upgraded Next once; it has
since fallen behind again, and nothing checks for this automatically. After
this plan the reachable advisories are closed and CI fails when a new
critical one appears.

## Current state

Snapshot from `npm audit --omit=dev --json` at commit `3ccda8b`. Direct
dependencies only:

| Package | Declared in `package.json` | Installed | Severity | Fixed in | Notes |
|---|---|---|---|---|---|
| `next` | `16.2.6` (exact pin) | 16.2.6 | critical | `16.4.6` | Proxy bypass, Server Actions denial of service and request forgery. `eslint-config-next` is pinned to `16.2.6` and must move with it. |
| `@auth/core` | `^0.41.1` | 0.41.1 | critical | `>=0.41.3` | Email normaliser, malformed bearer token crash, OAuth state binding. `@convex-dev/auth@0.0.95` declares the peer range `^0.41.1`, so 0.41.x stays compatible. |
| `@modelcontextprotocol/sdk` | `^1.29.0` | 1.29.0 | high | `>=1.32.0` | Memory exhaustion from one request; task and session binding. Serves `/api/mcp`. |
| `mcp-handler` | `^1.0.4` | 1.0.4 | high | `>=1.1.0` | Tool response leak across concurrent sessions. Serves `/api/mcp`. |
| `nanoid` | `^5.1.6` | 5.1.6 | high | `>=5.1.16` | Infinite loop with unusual sizes. |
| `zod` | `^4.4.3` | 4.4.3 | high | `>=4.6.6` | Memory exhaustion on oversized collections. |
| `sharp` | `^0.34.5` | 0.34.5 | high | `0.35.5` | Bundled image libraries (libvips, libheif, librsvg). Outside the `^0.34` range, so it is a breaking-range bump. |
| `puppeteer-core` | `^24.2.0` | 24.2.0 | high | `25.17.0` (major) | Advisories come from its dependencies `@puppeteer/browsers` and `chromium-bidi`. **Out of scope here**, see below. |

Where the risky packages are used:

- `sharp` is imported in `lib/intent/measure/image.ts`, `lib/ai/tagger.ts`,
  `lib/taste/extract-core.ts`, `lib/taste/analyze-composition-core.ts`,
  `lib/canvas/design-node-taste-validator.ts` and others. `next.config.ts`
  excludes sharp's musl binaries from function bundles:

  ```ts
  // next.config.ts:9-12
  // Vercel runs glibc Linux; sharp's musl (Alpine) binaries are dead weight in every function using sharp.
  outputFileTracingExcludes: {
    "*": ["node_modules/@img/sharp-libvips-linuxmusl-*/**", "node_modules/@img/sharp-linuxmusl-*/**"],
  },
  ```

- `puppeteer-core` drives a headless browser for server-side screenshots. It
  is tied to `@sparticuz/chromium-min`, pinned to `133.0.0`, and to a browser
  pack downloaded at cold start (`CHROMIUM_PACK_URL`). The repository's
  `SESSION.md` says these must be bumped together. A previous attempt to
  change this area caused production failures on Vercel. The advisories on
  `puppeteer-core` are in code paths that download and unpack browsers, which
  this application does not use at runtime. For those reasons the major bump
  is deferred to its own plan.

- The repository deploys only from `main`, through Vercel. A branch gets a
  test copy only when someone creates one by hand in Vercel.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Audit | `npm audit --omit=dev` | see each step |
| Installed version | `npm ls <package>` | prints the version |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

All of these need network access to the npm registry.

## Scope

**In scope** (the only files you should modify):
- `package.json`
- `package-lock.json` (only through `npm` commands, never by hand)
- `.github/workflows/ci.yml` (Step 6, only if the file exists)

**Out of scope** (do NOT touch, even though they look related):
- `puppeteer-core`, `@sparticuz/chromium-min`, `playwright` and anything under
  `lib/render/`. Deferred, as explained above.
- `@convex-dev/auth` and `convex`. Their versions stay.
- `react`, `react-dom`, `typescript`, `tailwindcss`, `eslint`.
- Source code. If an upgrade needs a source change to compile, that is a STOP
  condition, so the owner can decide.
- `npm audit fix --force`. Never run it. It applies breaking upgrades,
  including the deferred `puppeteer-core` one.

## Git workflow

- Branch: `advisor/006-upgrade-vulnerable-dependencies`, from `main`.
- One commit per step, so a bad upgrade can be reverted alone:
  `chore(deps): update auth, MCP, nanoid and zod within their ranges`,
  `chore(deps): next 16.4.6`, `chore(deps): sharp 0.35.5`,
  `ci: fail on critical npm advisories`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Baseline

```
npm ci
npm audit --omit=dev
npm run lint && npm run typecheck && npm run proof:all && npm run build
```

Record the audit summary line and whether the gates pass.

**Verify**: the four gates exit 0 before any change. If not, STOP.

### Step 2: Upgrades that stay inside the declared ranges

```
npm update @auth/core @modelcontextprotocol/sdk mcp-handler nanoid zod
```

**Verify**:
- `npm ls @auth/core` shows `0.41.3` or later within `0.41.x`.
- `npm ls @modelcontextprotocol/sdk` shows `1.32.0` or later.
- `npm ls mcp-handler` shows `1.1.0` or later.
- `npm ls nanoid` shows `5.1.16` or later for the top-level package.
- `npm ls zod` shows `4.6.6` or later for the top-level package.
- `npm ls` reports no `invalid` or `missing peer` lines for these packages.
- `npm run typecheck`, `npm run lint`, `npm run proof:all`, `npm run build`
  exit 0. Pay attention to `proof:agent-platform`, `proof:visual-loop-mcp`
  and `proof:convex-auth-path`, which exercise the MCP and auth code.

Commit.

### Step 3: Next.js

```
npm install --save-exact next@16.4.6 eslint-config-next@16.4.6
```

**Verify**:
- `npm ls next` shows `16.4.6`. `npm ls eslint-config-next` shows `16.4.6`.
- `npm run lint`, `npm run typecheck`, `npm run proof:all`, `npm run build`
  exit 0.
- The build output lists the same route groups as the Step 1 build. Compare
  the route table printed at the end of both builds; no route disappears.

Commit.

### Step 4: sharp

```
npm install sharp@0.35.5
```

**Verify**:
- `npm ls sharp` shows `0.35.5` at the top level.
- `ls node_modules/@img | grep sharp` still lists packages named
  `sharp-libvips-linuxmusl-*` and `sharp-linuxmusl-*`, or lists none with
  `musl` in the name. Either is fine. If sharp now ships its binaries under a
  different package name, record the names in your report; the exclude rule in
  `next.config.ts` may need a follow-up, which is the owner's call.
- `npm run proof:intent-measure`, `npm run proof:intent-engine`,
  `npm run proof:design-node-taste`, then `npm run proof:all`,
  `npm run typecheck`, `npm run build` exit 0.

Commit.

### Step 5: Re-audit

```
npm audit --omit=dev
```

**Verify**: zero `critical` advisories. Every remaining `high` advisory
traces to `puppeteer-core` or its dependencies (`@puppeteer/browsers`,
`chromium-bidi`, `proxy-agent`, `pac-proxy-agent`, `get-uri`, `basic-ftp`,
`extract-zip`). Use `npm audit --omit=dev --json` and read the `via` chains to
confirm. List anything else in your report.

### Step 6: Gate in CI (only if `.github/workflows/ci.yml` exists)

Add a step after `npm ci`:

```yaml
      - name: Dependency advisories
        run: npm audit --omit=dev --audit-level=critical
```

The level is `critical`, not `high`, because the deferred `puppeteer-core`
chain still reports `high`. Raising the level is a note for the plan that
upgrades that chain.

**Verify**: `npm audit --omit=dev --audit-level=critical` exits 0 locally, and
the workflow file still parses:
`python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))"`.

Commit.

## Test plan

- No new tests. The existing gates are the regression suite.
- Not testable here: the deployed behaviour of the Next and sharp upgrades on
  Vercel. Tell the operator to create a test copy of the branch in Vercel and
  run the repository's smoke check against it before merging:

  ```bash
  npm run qa:preview -- <test-copy-url> render-probe generate
  ```

  That check signs in, renders a fixture through server-side Chromium and runs
  one generation. State in your report that you did not run it.

## Done criteria

ALL must hold:

- [ ] `npm audit --omit=dev --audit-level=critical` exits 0
- [ ] `npm ls next` shows `16.4.6`; `npm ls sharp` shows `0.35.5`
- [ ] `npm run lint`, `npm run typecheck`, `npm run proof:all`, `npm run build` exit 0
- [ ] `git diff --stat main` shows only `package.json`, `package-lock.json` and, if it existed, `.github/workflows/ci.yml`
- [ ] The report lists every remaining `high` advisory and its `via` chain
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- Any gate fails before the first change.
- An upgrade makes typecheck, lint, a proof or the build fail and the fix
  needs a source-code change. Revert that step's commit, keep the earlier
  steps, and report the error.
- `npm update` in Step 2 wants to move `@auth/core` out of `0.41.x`, or `npm`
  reports a peer conflict with `@convex-dev/auth`.
- Fixed versions named in this plan no longer exist, or the registry reports
  a newer advisory against them. Work from the current `npm audit` output and
  report the difference.
- After Step 5 a `critical` advisory remains.

## Maintenance notes

- **Deferred**: `puppeteer-core` 24 to 25, together with
  `@sparticuz/chromium-min` and the `CHROMIUM_PACK_URL` pack. It needs its own
  plan with a render check on a Vercel test copy, because the three move
  together and the last change in this area broke screenshots in production.
- **Keep `next` and `eslint-config-next` on the same exact version.**
- **Reviewer**: read the lockfile diff for unexpected major bumps of packages
  not named in this plan.
- **Recurring**: the CI step from Step 6 only catches critical advisories.
  Run `npm audit --omit=dev` by hand each release until the level can be
  raised to `high`.
