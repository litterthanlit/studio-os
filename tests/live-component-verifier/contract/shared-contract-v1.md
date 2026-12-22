# Shared Versioned Contract · Neon 1 ↔ Neon 2 (`live-component-verification-contract/v1`)

This is the **smallest** versioned wire contract between Neon 1 (editor + Convex approval + cloud worker) and Neon 2 (independent headless verifier + GitHub PR check).

- **Machine-readable JSON Schema:** `contract/shared-contract-v1.schema.json`
- **Shared validation CLI test:** `npx tsx tests/live-component-verifier/contract/validate-shared-contract.ts --handoff <dir> [--repo <pinned-repo>]`
- **Edit-specific Badge sample:** `fixtures/shadcn-badge/sample-shared-contract-badge-v1.json`

---

## 1. Agreed Digest & Identity Definitions

| Field | Exact Definition | Owner |
| --- | --- | --- |
| `approvalId` | Owner-issued immutable ID (`comp-appr-...`). Preserved verbatim by verifier. | Neon 1 |
| `approvalHash` | `sha256(stableSerialize({ ...manifest, approvalId }))` computed **after** embedding `verificationContract` and `verificationContractDigest`. Preserved verbatim by verifier. | Neon 1 |
| `verificationContractDigest` | `sha256(stableSerialize(manifest.verificationContract))`. Verified independently before contract schema validation. | Neon 1 + Neon 2 |
| `patchDigest` | `sha256(Buffer.from(rawWorkerUnifiedDiff, "utf8"))` — **64-hex lowercase SHA-256 of the exact UTF-8 bytes of the emitted worker `git diff`**. | Agreed (Neon 1 + Neon 2) |
| `overlayBundleDigest` | Separate 64-hex SHA-256 for structured file overlays (never stored in `patchDigest`). | Neon 2 |
| `harnessDigest` | `sha256(stableSerialize(sortedHarnessFiles))` — changing any harness file invalidates prior evidence. | Neon 1 / Neon 2 |
| `fixtureDigest` | `sha256(stableSerialize(fixtureJson))` — changing any selector/build command invalidates prior evidence. | Neon 1 / Neon 2 |
| `approvedBaselinesDigest` | `sha256(stableSerialize(visualExpectations))` — frozen expected visual baselines before execution. | Neon 2 |
| `observedChangedFiles` | Derived independently from the approved Git tree (`git archive <baseSha>` + `git apply`), then reconciled with BOTH `workerResult.targetFiles` and `manifest.targetFiles`. | Neon 2 |
| `verifierId` vs `workerId` | Independent verifier identity in `hostedAttestation.verifierId` (MUST satisfy `verifierId !== workerId`). | Agreed (Neon 1 + Neon 2) |

---

## 2. Required Wire Artifacts for Positive Handoff (`cli.ts accept-handoff`)

A positive handoff directory must contain unmodified exports:
1. `approval.json` (or `approval-single.json`) — containing `decisionId`, `approvalId`, `approvalHash`, `verificationContractDigest`, and `manifest` with `manifest.verificationContract` matching `EmbeddedVerificationContractSchema` (`contractVersion: "live-component-verification-contract/v1"`), including explicit `protectedConsumers` and pre-approved `visualExpectations`.
2. `worker-result.json` (or `worker-result-single.json`) — complete worker execution output with `ok: true`, `state: "candidate_ready"`, `driftDetected: false`, `observedSha === manifest.baseSha`, exact UTF-8 `patchDiff`, matching 64-hex `patchDigest`, `workerId`, and `targetFiles` matching Git-derived changed files.
3. `worker.diff` (or `worker-single.diff`) — exact UTF-8 unified diff bytes identical to `workerResult.patchDiff`.
4. `patch.sha256` (or `worker-single.sha256`) — 64-hex SHA-256 matching `workerResult.patchDigest` and `sha256(utf8(worker.diff))`.
5. `job.json` (or `job-single.json`) — job binding record (`jobId`, `leaseGeneration`, `workerId`, `baseSha`, `approvalId`, `approvalHash`, `patchDigest`).

---

## 3. Complete Verification Report & Job Binding (App Consumption)

When Studio OS consumes a `VerificationReport` (`live-component-verification-report/v1`) for a job:
- Validate the full report against authoritative Convex/DB state (`expectedApprovalId`, `expectedApprovalHash`, `expectedDecision`, `expectedVerificationSpecDigest`, `expectedFixtureDigest`, `expectedHarnessDigest`, `expectedBaselinesDigest`, `expectedVerifiedInputsDigest`, `expectedCandidateRevision`, `expectedPatchDigest`, `expectedOverlayBundleDigest`, `expectedJobId`, `expectedWorkerId`, `expectedLeaseGeneration`, `revokedJobIds`) — **never** fill expected values from the report itself.
- Recompute `visual`, `behavior`, and `scope` (including `target-effect` and `protected-invariant` checks) from actual observations; reject empty, duplicate, or contradictory observations.
- Require `provenance.independentCleanBuild === true` and `provenance.builtFromGitTree === true`.
- Require independent verifier identity (`hostedAttestation.verifierId !== job.workerId`).

---

## 4. Hosted Isolation Infrastructure Requirement (Hosted Mode Remains Blocked Locally)

Local process-environment sanitization (`buildMinimalSubprocessEnv` in `src/builder.ts` and `src/browser-verifier.ts`) prevents untrusted repo builds and Chromium subprocesses from inheriting `STUDIO_TRUSTED_WORKER_SECRET` or unsafe fixture `buildEnv` overrides, and `verifyLiveComponentCandidate` refuses in-process signing.

However, **a local environment test alone cannot prove hosted isolation**. Before enabling genuinely hosted `attested-hosted` runs or live GitHub check publication, infrastructure must provide:
1. An **uncredentialed, disposable container/microVM sandbox** for cloning, building, and running Chromium on untrusted repo code (with no access to signer keys, GitHub tokens, Convex service secrets, or host metadata endpoints).
2. **No shared writable dependency store** between untrusted builds (`sharedNodeModulesPath` is for local dev/proof only; hosted sandboxes must use ephemeral or read-only content-addressed installs).
3. A **separate trusted signing and publishing service** outside the sandbox that validates the raw build/browser artifacts against authoritative Convex approval/job/lease state via `prepareTrustedHostedCheckRun` before signing or calling GitHub Checks API.
