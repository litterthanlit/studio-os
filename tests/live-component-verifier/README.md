# Independent Live Component Browser Verifier (Neon 2 · v1.3)

Isolated headless browser verification layer for **Edit Live Component**. Coordinates with Neon 1 solely through a versioned shared wire contract (`contract/shared-contract-v1.md` & `contract/shared-contract-v1.schema.json`), with zero edits to tracked files in `studio-os`.

## Base commits & pinned references

- **Studio OS base commit:** `debf54e2286a4633423b33cfae2a6bed06b4b089` (`main`)
- **PR #186 frozen negative + synthetic control revision:** `64e43006d66a6438a73a680e63ac503f1e7956d2`
- **PR #186 unmodified handoff negative fixtures revision:** `610b5a78d1be8214c6fec6edfa37b4e025ccfceb`
- **Pinned `litterthanlit/litt.md` commit:** `f38ac18be0f7d7d67cce10e22e9951c7c2022c8b`
- **Pinned `shadcn-ui/ui` commit:** `b19754fa65a9b47d361d1c4c3d4167505fdaf41c`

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
