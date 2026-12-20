# Independent Live Component Browser Verifier (Neon 2 · v1.3)

Isolated headless browser verification layer for **Edit Live Component**. Coordinates with Neon 1 solely through a versioned shared wire contract (`contract/shared-contract-v1.md` & `contract/shared-contract-v1.schema.json`), with zero edits to tracked files in `studio-os`.

## Base commits & pinned references

- **Studio OS base commit:** `debf54e2286a4633423b33cfae2a6bed06b4b089` (`main`)
- **PR #186 frozen negative + synthetic control revision:** `64e43006d66a6438a73a680e63ac503f1e7956d2`
- **PR #186 unmodified handoff negative fixtures revision:** `610b5a78d1be8214c6fec6edfa37b4e025ccfceb`
- **Pinned `litterthanlit/litt.md` commit:** `f38ac18be0f7d7d67cce10e22e9951c7c2022c8b`
- **Pinned `shadcn-ui/ui` commit:** `b19754fa65a9b47d361d1c4c3d4167505fdaf41c`

### Run the editor proof from a clean checkout

After `npm ci`, run `npm run proof:edit-live-component -- --provision` with Git and Chrome or Chromium installed.
GitHub Actions runs this setup automatically. It fetches both public commits into a temporary directory,
checks the revisions and runs `npm ci --ignore-scripts` using the gallery lockfile and the Badge demo's
locked subset of the shadcn workspace dependencies in `fixtures/shadcn-badge/deps`. The process removes
the directory at exit. Without the flag, local runs continue to use the configured fixture paths.

## What changed in v1.3

1. **Isolated minimal build & browser environments (`src/builder.ts`, `src/browser-verifier.ts`, `src/verifier.ts`):** Replaced inherited `process.env` with an explicit minimal allowlist (`buildMinimalSubprocessEnv`) across both repo build and Chromium subprocesses; rejects sensitive/unsafe `fixture.build.buildEnv` overrides (`UNSAFE_BUILD_ENV_OVERRIDE`); removes in-process hosted signing (`HOSTED_ISOLATION_BLOCKED`). Hosted mode remains blocked locally until an uncredentialed disposable sandbox with no shared writable dependency store is separated from the trusted signing & publishing service.
2. **Single-worker binding (`integration/pr186-bridge.ts`):** Default `mode: "worker"` requires one successful `candidate_ready` worker result (`driftDetected: false`, `observedSha === manifest.baseSha`, exact UTF-8 `patchDiff` & 64-hex `patchDigest` equality, and `targetFiles` reconciled with Git-derived changed files and approved `manifest.targetFiles`). Patch-only local diagnostics are isolated behind `inspectPr186PatchDiagnosticOnly` (`eligibleForTrustedSuccess: false`).
3. **Hardened authoritative gate & payload preparation (`contract/report.ts`, `cli.ts`):** `prepareTrustedHostedCheckRun` and `cli.ts prepare-hosted-check` require every authoritative comparison field independently (making absent `undefined` vs explicit `null` distinct; never filling expectations from the report), recompute target/protected scope outcomes from actual observations, reject duplicate/contradictory observations, enforce clean Git-tree build provenance (`independentCleanBuild && builtFromGitTree`), enforce independent verifier identity (`verifierId !== workerId`), and keep payload preparation (`readyToPublish: true, published: false`) strictly separate from external publication.
4. **Permanent `610b5a7` negative fixtures, machine-readable spec & positive `accept-handoff` CLI:** Preserved both unmodified `610b5a7` handoffs (`fixtures/pr186-610b5a7-negative/{shadcn-badge-demo,litt-md-button}/`). Bridge verifies owner `approvalHash` and `verificationContractDigest` BEFORE validating `EmbeddedVerificationContractSchema`, reporting incompatible contract fields separately from bad hashes and `MISSING_WORKER_RESULT` separately from invalid patch bytes. Added `contract/shared-contract-v1.schema.json`, `contract/validate-shared-contract.ts`, and `cli.ts accept-handoff` (returns distinct `status: "blocked"` and exits `3` until valid new exports exist).
5. **Two real browser fixture suites (all component details in fixtures):**
   - `proof/run-badge-browser-proof.ts` — real `shadcn-ui/ui` `BadgeDemo` fourth Outline → destructive (original fails; fourth-only passes scope & stays `visual: unverified`; sibling edit fails naming `defaultBadge`).
   - `proof/run-litt-registry-proof.ts` — real tracked `Save` button in `litt.md` `gallery/src/canvas/registry.tsx` (`SettingsToday` panel: Save=`0.94`, Cancel=`0.97`, Segmented=`0.97`, Device=`1.0`, reduced-motion=`1.0`, disabled & loading intact), alongside the preserved Billing/Profile proof (`proof/run-billing-profile-proof.ts`).

## Evidence provenance distinctions

| Label | `environment` | `executionTrust` | Meaning |
| --- | --- | --- | --- |
| Local browser / git run | `local` | `untrusted-local` | Real Chromium + clean `git archive` build executed locally on this devbox. |
| Spoofed CLI flag | `hosted` | `untrusted-local` | Local CLI passed `--env hosted` without valid cloud attestation; **blocked** by `prepareTrustedHostedCheckRun` (`UNTRUSTED_HOSTED_CLAIM`). |
| Simulated | `simulated` | `simulated` | In-memory handler simulation (`FakeConvex`), synthetic contract controls, or local HMAC signing tests. |
| Genuinely hosted | `hosted` | `attested-hosted` | Executed in an uncredentialed disposable cloud sandbox separate from the trusted signer/publisher. _(Blocked pending sandbox infrastructure; zero hosted runs in this package.)_ |

## Reproducible test commands

```bash
# 1. Permanent v1.3 security, worker-binding, authoritative-gate, and 610b5a7 handoff regressions
SHADCN_UI_FIXTURE_DIR=/path/to/shadcn-ui \
LITT_MD_REPO_PATH=/path/to/litt.md \
  npx tsx tests/live-component-verifier/proof/run-v13-security-regressions.ts

# 2. Core v1.2 deterministic regressions (R1-R7)
npx tsx tests/live-component-verifier/proof/run-regressions.ts

# 3. Real shadcn-ui/ui BadgeDemo Chromium proof (fourth Outline -> destructive + accept-handoff blocked check)
SHADCN_UI_FIXTURE_DIR=/path/to/shadcn-ui \
BADGE_NODE_MODULES=/path/to/badge-deps/node_modules \
  npx tsx tests/live-component-verifier/proof/run-badge-browser-proof.ts

# 4. Real litt.md tracked registry.tsx Save Chromium proof (+ accept-handoff blocked check)
LITT_MD_REPO_PATH=/path/to/litt.md \
  npx tsx tests/live-component-verifier/proof/run-litt-registry-proof.ts

# 5. Billing / Profile same-file second-consumer scope + unverified-without-Profile proof
LITT_MD_REPO_PATH=/path/to/litt.md \
  npx tsx tests/live-component-verifier/proof/run-billing-profile-proof.ts

# 6. Core litt.md 4-build scope disambiguation + unrelated acme/billing-ui CLI portability
LITT_MD_REPO_PATH=/path/to/litt.md \
  npx tsx tests/live-component-verifier/proof/run-proof.ts

# 7. Frozen PR #186 (64e4300) negative test + isolated synthetic control
PR186_REPO_PATH=/path/to/studio-os-pr186-64e4300 \
LITT_MD_REPO_PATH=/path/to/litt.md \
  npx tsx tests/live-component-verifier/proof/run-pr186-integration.ts

# 8. Shared contract validator & positive integration CLI (exits 3=blocked until valid new exports exist)
npx tsx tests/live-component-verifier/contract/validate-shared-contract.ts \
  --handoff <new-handoff-dir> --repo <pinned-repo>
npx tsx tests/live-component-verifier/cli.ts accept-handoff \
  --handoff-dir <new-handoff-dir> --repo <pinned-repo> --fixture <fixture.json> [--harness <harness.json>]

# 9. Static typecheck & lint isolation check inside studio-os
npx tsc --noEmit && npx eslint tests/live-component-verifier/
```

### Reproduce a saved component edit locally

Run from the Studio OS root. Use disposable, credential-free environments with preinstalled dependencies. The browser proofs execute repository code. All results remain local.

```bash
PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
VERIFICATION_INTENT_OUTPUT_DIR=/tmp/intent-evidence \
node_modules/.bin/tsx scripts/verification-intent-proof.ts
```

This creates an unrelated React example with a provider and two protected siblings. It checks a correct edit, a wrong value, a changed sibling, ambiguous selection and a conflicting preview. The generated setup supports a single tracked, zero-prop React example with a direct import, unique literal labels and a string prop exposed as a data attribute. Other examples require a compatible fixture or return a blocker.

For a real drawer test set `LITT_MD_FIXTURE_DIR`, `LITT_MD_NODE_MODULES`, `SHADCN_UI_FIXTURE_DIR`, `SHADCN_UI_NODE_MODULES`, `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` and `PUPPETEER_EXECUTABLE_PATH`. Use the commits pinned in `scripts/edit-live-component-proof.ts`. The functional drawer routes requests to the actual Next.js POST handlers. The proof substitutes identity, GitHub reads, request guards and database transport locally.

```bash
STUDIO_DRAWER_PROOF=save-92 NEON2_HANDOFF_DIR=/tmp/save-92 \
STUDIO_TRACE_DIR=/tmp/save-92/screens npm run proof:edit-live-component

handoff=/tmp/save-92/drawer-litt-md-button
node_modules/.bin/tsx tests/live-component-verifier/cli.ts accept-handoff \
  --handoff-dir "$handoff" --fixture "$handoff/fixture.json" \
  --repo "$LITT_MD_FIXTURE_DIR" --node-modules "$LITT_MD_NODE_MODULES" \
  --expected-lease 1 --out /tmp/save-92/replay.json
```

Other scenarios are `save`, `save-91`, `badge`, `secondary`, `other-target`, `fork` and `blocked`. Use a separate output directory per run. Omit `STUDIO_DRAWER_PROOF` for the full suite. The blocked scenario removes the checkout at preparation time and checks that no approval or job was created.

The CLI uses the handoff's context-specific `harness.json` unless an explicit harness is supplied. It checks both fixture digests and validates the decoded RGB pixels of every approved `baselines/<sha256>.png` before execution. Keep the same Chromium build, OS fonts and dependency set for replay. A missing or corrupt reference blocks verification. A genuine pixel mismatch reports the differing fraction. Only the screenshot step seeks the CSS timeline to the specified hold duration. Interaction checks still run with normal browser timing.
