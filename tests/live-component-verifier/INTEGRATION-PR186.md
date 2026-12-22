# PR #186 Integration Report (v1.3) · Neon 1 ↔ Neon 2 Contract Boundary

**Reviewed PR #186 revisions:**
- `64e43006d66a6438a73a680e63ac503f1e7956d2` (frozen negative + synthetic control in `proof/run-pr186-integration.ts`)
- `610b5a78d1be8214c6fec6edfa37b4e025ccfceb` (permanent unmodified negative fixtures in `fixtures/pr186-610b5a7-negative/{shadcn-badge-demo,litt-md-button}/`)
- **Studio OS base:** `debf54e2286a4633423b33cfae2a6bed06b4b089`
- **Pinned `litterthanlit/litt.md`:** `f38ac18be0f7d7d67cce10e22e9951c7c2022c8b`
- **Pinned `shadcn-ui/ui`:** `b19754fa65a9b47d361d1c4c3d4167505fdaf41c`

**Shared wire specification for Neon 1:**
- Human-readable spec: `contract/shared-contract-v1.md`
- Machine-readable JSON Schema: `contract/shared-contract-v1.schema.json`
- Shared validation test: `npx tsx tests/live-component-verifier/contract/validate-shared-contract.ts --handoff <dir> [--repo <path>]`
- Positive integration CLI: `npx tsx tests/live-component-verifier/cli.ts accept-handoff --handoff-dir <dir> --repo <path> --fixture <path> [--harness <path>]`

> **Provenance note:** All runs in this package are **local** (real `git archive`, `git apply --check`, Vite/esbuild/Tailwind builds, and headless Chromium) or **simulated** (PR #186 `FakeConvex`, local HMAC signing in tests). **Zero genuinely hosted cloud worker executions or live GitHub check publications occurred.**

---

## 1. Exact Findings on PR #186 `610b5a78d1be8214c6fec6edfa37b4e025ccfceb`

Both locally regenerated handoff exports from `610b5a7` are preserved verbatim under `fixtures/pr186-610b5a7-negative/` (never repaired, re-signed, or substituted):

| Export | Owner `approvalHash` | `verificationContractDigest` | `git apply --check` & `patchDigest` | Exact v1.3 Bridge Diagnostics |
| --- | --- | --- | --- | --- |
| `shadcn-badge-demo` (`b19754f`) | **PASS** (`ownerHashVerified: true`) | **PASS** (`contractDigestVerified: true`) | **PASS** (`bede59318e01…`) | Rejected with `INCOMPATIBLE_VERIFICATION_CONTRACT` (incompatible/missing paths: `contractVersion`, `repositoryName`, `sourceIdentity`, `exampleState`, `scopeSpec`, `visualExpectations`, `behaviorAssertions`). Zero hash/patch/worker errors. |
| `litt-md-button` (`f38ac18`) | **PASS** (`ownerHashVerified: true`) | **PASS** (`contractDigestVerified: true`) | **PASS** (`586e1c2c3ee1…`) | Rejected with `INCOMPATIBLE_VERIFICATION_CONTRACT` (same 7 missing wire paths) **AND** `MISSING_WORKER_RESULT` (complete `worker-result-single.json` was not exported) reported separately from bad hashes and patch bytes. |

---

## 2. Exact Input Needed from Neon 1 to Turn `accept-handoff` Green

1. **Emit `EmbeddedVerificationContractSchema` (`contractVersion: "live-component-verification-contract/v1"`)** inside `ComponentApprovalManifest.verificationContract` **before** computing `approvalHash` and `verificationContractDigest`:
   - Include `repositoryName`, `sourceIdentity`, `exampleState` (with pinned `fixtureId`, `fixtureDigest`, optional `harnessDigest`, `route`, `viewport`, `pauseUnrelatedAnimations`), `scopeSpec` (`targetControlId`, `inScopeControlIds`, `protectedControlIds`), edit-specific `behaviorAssertions`, explicit non-empty `protectedConsumers`, and pre-approved `visualExpectations` (never derived from the worker candidate!).
2. **Export the complete `worker-result.json` (or `worker-result-single.json`) for every run** (including `litt-md-button`) with `ok: true`, `state: "candidate_ready"`, `driftDetected: false`, `observedSha === manifest.baseSha`, `workerId`, exact UTF-8 `patchDiff`, matching 64-hex `patchDigest`, and `targetFiles`.
3. **Export the matching `job.json` (or `job-single.json`)** with `jobId`, `leaseGeneration`, `workerId`, `baseSha`, `approvalId`, `approvalHash`, and `patchDigest`.
4. **In `convex/componentDecisions.ts` (`recordIndependentVerification`):** validate complete `VerificationReport` observations against authoritative Convex approval/job/lease state (not `v.any()` + summary booleans) and enforce independent verifier identity (`verifierId !== workerId`).
5. **Run `validate-shared-contract.ts` & `cli.ts accept-handoff`:** until fresh exports matching `EmbeddedVerificationContractSchema` exist, `cli.ts accept-handoff` returns `status: "blocked"` and exits `3`.

---

## 3. Remaining Infrastructure Blockers for Hosted Mode

- Untrusted repository builds and Chromium must run inside an **uncredentialed, disposable sandbox** with **no shared writable dependency store** and **zero access to signing or GitHub credentials**.
- A separate trusted signing/publishing service must call `prepareTrustedHostedCheckRun` with all authoritative comparison fields from Convex before signing or calling the GitHub Checks API.
