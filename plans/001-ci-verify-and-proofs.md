# Plan 001: Every pull request runs lint, typecheck, the proof scripts and the build automatically

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- package.json scripts/run-all-proofs.ts docs/VERIFY.md .github/`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding. On a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: dx
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

The repository has about 45 proof scripts and a `verify` command, and the
project rules say every pull request must pass all of them. Nothing runs them
automatically. There is no `.github/` directory. A pull request that breaks a
proof can merge, and only `main` deploys, so a broken merge goes straight to
production. After this plan, GitHub runs the same gates on every pull request
and on every push to `main`, and the proof runner reports how many checks were
skipped instead of printing a bare "pass".

## Current state

- `package.json` defines the gates. Relevant scripts:

  ```
  "lint": "eslint",
  "typecheck": "tsc --noEmit",
  "verify": "npm run lint && npm run typecheck && npm run build",
  "build": "next build",
  "proof:all": "npx tsx scripts/run-all-proofs.ts",
  "security:regression": "npx tsx scripts/security-regression-check.ts",
  ```

  `package.json` has no `engines` field and there is no `.nvmrc`. The audit
  machine ran Node `v22.23.4`.

- `scripts/run-all-proofs.ts` (30 lines) discovers every script whose name
  starts with `proof:` plus `security:regression`, runs each with `npm run -s`,
  and treats exit code 0 as a pass:

  ```ts
  // scripts/run-all-proofs.ts:11-15
  const scripts = Object.keys(JSON.parse(readFileSync("package.json", "utf8")).scripts as Record<string, string>);
  const filter = process.argv[2];
  const names = scripts
    .filter((name) => (name.startsWith("proof:") && name !== "proof:all") || name === "security:regression")
    .filter((name) => !filter || name.includes(filter));
  ```

  ```ts
  // scripts/run-all-proofs.ts:18-26
  for (const name of names) {
    const started = Date.now();
    const run = spawnSync("npm", ["run", "-s", name], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim().split("\n");
    const ok = run.status === 0;
    results.push({ name, ok, seconds: (Date.now() - started) / 1000, tail: output.slice(ok ? -1 : -12).join("\n") });
    console.log(`${ok ? "pass" : "FAIL"}  ${name.padEnd(32)} ${((Date.now() - started) / 1000).toFixed(1)}s  ${ok ? output.at(-1) ?? "" : ""}`);
    if (!ok) console.log(results.at(-1)!.tail.replace(/^/gm, "      "));
  }
  ```

- Several proofs skip part of their checks and still exit 0. They print a line
  containing `SKIP` or `Skipping`. Examples:
  - `scripts/agent-platform-proof.ts:411`: `Skipping live generate_screen — OPENROUTER_API_KEY missing`
  - `scripts/render-parity-proof.ts:202`: `[proof] SKIP render parity (no Chromium)`
  - `scripts/render-fonts-proof.ts:148-160`: three `SKIP screenshot font check (...)` lines
  - `scripts/intent-routing-proof.ts:179`, `scripts/model-routes-proof.ts:164`

  The runner shows these as a plain `pass`.

- Proofs are designed to run offline. They mock model calls and start local
  mock servers. No proof needs a real API key to exit 0.

- `vercel.json` deploys only `main`. Vercel is not part of this plan.

- **Stale documentation to ignore**: `CLAUDE.md` line 213 says
  `ignoreBuildErrors: true` is set. It is not. `next.config.ts` has no such
  setting, so `next build` fails on type errors. `CLAUDE.md` line 26 says
  there is no automated test suite. The proof scripts are that suite.

- The advisor could not run any of these commands, because dependencies were
  not installed in the audit environment. Step 1 establishes the real baseline.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0, no errors |
| Proofs | `npm run proof:all` | last line `N/N passed`, exit 0 |
| Build | `npm run build` | exit 0 |
| YAML check | `python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))"` | exit 0, no output |

## Scope

**In scope** (the only files you should modify):
- `.github/workflows/ci.yml` (create)
- `scripts/run-all-proofs.ts`
- `docs/VERIFY.md` (add one short section)

**Out of scope** (do NOT touch, even though they look related):
- Any `scripts/*-proof.ts` file. Do not change, weaken or delete a proof to
  make CI green.
- `package.json` scripts. The existing names are referenced by documentation.
- `vercel.json` and any Vercel or Convex setting. Production settings need the
  owner's approval.
- `CLAUDE.md`, `AGENTS.md`, `SESSION.md`. Their stale statements are tracked
  as a separate finding.

## Git workflow

- Branch: `advisor/001-ci-verify-and-proofs`, created from `main`.
- One commit per step. Message style follows the repository, for example
  `fix(export): links and buttons look the same exported as on the canvas`.
  Use `ci: run lint, typecheck, proofs and build on pull requests` and
  `test(proofs): report skipped checks in proof:all`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Record the baseline

Run, in this order, on an unmodified checkout:

```
npm ci
npm run lint
npm run typecheck
npm run proof:all
npm run build
```

Write down for each: exit code and the final summary line. For `proof:all`,
also write down the names of any proof that printed `SKIP` or `Skipping`.

If `npm run build` fails only because an environment variable is missing, run
it again as `NEXT_PUBLIC_CONVEX_URL=https://ci-build.convex.cloud npm run build`
and record whether that passes. Record the exact variable name the error asked
for.

**Verify**: all five commands exit 0. If any does not, see STOP conditions.

### Step 2: Make `proof:all` report skipped checks

Edit `scripts/run-all-proofs.ts`:

1. After computing `output`, count skip lines:

   ```ts
   const skipped = output.filter((line) => /\bSKIP\b|\bSkipping\b/.test(line)).length;
   ```

2. Add `skipped: number` to the `results` element type and push it.
3. In the per-proof log line, print `pass (N skipped)` when `ok && skipped > 0`,
   otherwise keep `pass` or `FAIL`.
4. Read a `--strict` flag: `const strict = process.argv.includes("--strict");`
   The existing `filter` is `process.argv[2]`. Change it so that a value
   starting with `--` is not used as a filter:
   `const filter = process.argv.slice(2).find((arg) => !arg.startsWith("--"));`
5. In the final summary line, append
   `; N proofs skipped checks: name1, name2` when any proof skipped.
6. Exit code: `1` when any proof failed. Also `1` when `strict` is true and any
   proof skipped a check. Otherwise `0`.

Do not change which scripts are discovered.

**Verify**: `npm run proof:all` exits 0 and its last line names the proofs that
skipped checks, matching the list you recorded in Step 1.
`npm run proof:all -- session` runs only proofs whose name contains `session`.
`npm run proof:all -- --strict` exits 1 if and only if at least one proof
skipped a check.

### Step 3: Add the workflow

Create `.github/workflows/ci.yml` with this content. If Step 1 showed that the
build needs `NEXT_PUBLIC_CONVEX_URL`, keep the `env` block on the build step.
If the build passed without it, delete that `env` block.

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  verify:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run lint
      - run: npm run typecheck
      - name: Proof scripts
        run: npm run proof:all
        env:
          STUDIO_OS_DISABLE_SCREENSHOT: "true"
      - name: Build
        run: npm run build
        env:
          NEXT_PUBLIC_CONVEX_URL: https://ci-build.convex.cloud
```

`STUDIO_OS_DISABLE_SCREENSHOT=true` makes the render proofs skip their
Chromium part in a predictable way. Without it they would try to download
fonts and a browser, which makes CI flaky. The skip is now visible in the
summary line from Step 2.

The workflow uses no secrets. Do not add any.

**Verify**: `python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))"`
exits 0. Then run the workflow's commands locally in the same order with the
same environment variables:
`STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` exits 0, and the build
command exits 0.

### Step 4: Document it

Add a section at the end of `docs/VERIFY.md`:

```markdown
## CI

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`:
`npm ci`, `npm run lint`, `npm run typecheck`, `npm run proof:all`, `npm run build`.
It uses no secrets. Render proofs skip their Chromium checks in CI
(`STUDIO_OS_DISABLE_SCREENSHOT=true`); run them locally with Chromium before
merging render changes. `npm run proof:all -- --strict` fails when any proof
skipped a check.
```

**Verify**: `npm run proof:session-continuity` exits 0.

## Test plan

- No new proof script. The change to `scripts/run-all-proofs.ts` is verified by
  the three invocations in Step 2.
- The workflow cannot run until the branch is pushed. Tell the operator that
  the first run on GitHub is the real verification, and that a failure there
  is expected to be an environment difference to report, not something to fix
  by editing proofs.

## Done criteria

ALL must hold:

- [ ] `.github/workflows/ci.yml` exists and parses as YAML
- [ ] `npm run lint`, `npm run typecheck`, `npm run build` exit 0
- [ ] `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` exits 0 and its summary line lists the proofs that skipped checks
- [ ] `npm run proof:all -- --strict` exits 1 when a proof skipped a check
- [ ] `git status --short` lists only the three in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- Any command in Step 1 fails on the unmodified checkout. Report the command
  and the last 30 lines of output. The repository's own notes claim these are
  green, so a failure is a finding for the owner, not something this plan
  fixes.
- A proof fails only inside the CI-style environment
  (`STUDIO_OS_DISABLE_SCREENSHOT=true`) and passes without it.
- The build needs an environment variable other than `NEXT_PUBLIC_CONVEX_URL`.
- Making CI pass would require editing a proof script or a `package.json`
  script.

## Maintenance notes

- A private repository on GitHub's free plan has a monthly minutes allowance.
  This job should take about five to ten minutes. If minutes become a
  concern, restrict the `push` trigger first, not the `pull_request` trigger.
- When a later plan adds an `npm audit` gate (see plan 006), it goes in this
  workflow as a separate step.
- New proofs are picked up automatically, because the runner discovers every
  `proof:*` script.
- Reviewer: check that the workflow has no `secrets.*` references and that no
  proof file changed.
