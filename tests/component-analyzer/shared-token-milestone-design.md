# Shared-Token Milestone — Independent Verification Test Design

**Status:** Design & contract test specification only. The existing `this-use` restriction in `lib/components/verification-intent.ts` and all approval logic remain **completely untouched** in this pass.

## 1. Objective

Extend independent verification from single-instance edits (`this-use`) to **one narrowly specified `shared-token` case** without weakening provenance, revision binding, or collateral-change rejection.

## 2. Frozen Approval Contract Fields Required Before Execution

At owner approval time, freeze the following immutable fields into the verification contract:

- `approvalId` & `approvalHash` (64-hex SHA-256 of the versioned approval manifest)
- `pinnedBaseSha` (exact 40-hex Git commit SHA)
- `scope: "shared-token"`
- `tokenFile` & `tokenName` (e.g. `gallery/src/styles/tokens.css`, `--press-scale`)
- `fromValue` → `toValue` (e.g. `0.97` → `0.94`)
- `allowedChangedFiles` (exact allow-list: `["gallery/src/styles/tokens.css"]`)
- `consumers` (exhaustive list of intended AND protected consumers, each pinned to its context, selector/target, metric, expected value, and tolerance):

| Consumer ID | Role | Context | Metric | Expected Value |
| --- | --- | --- | --- | --- |
| `matte:BillingSaveButton` | **Intended #1** | `{ material: "matte", theme: "light" }` | `pressed.scale` | `0.94 ± 0.005` |
| `matte:BillingCancelButton` | **Intended #2** | `{ material: "matte", theme: "light" }` | `pressed.scale` | `0.94 ± 0.005` |
| `device:DeviceConfirmButton` | **Protected #1** | `{ material: "device", theme: "light" }` | `pressed.scale` | `1.00 ± 0.005` (must stay unchanged) |

## 3. Required Pass & Failure Matrix

| Case | Candidate Input | Required Verdict | Required Reason Code |
| --- | --- | --- | --- |
| **Positive Control** | Exact `pinnedBaseSha`, `approvalHash`, only `tokens.css` modified, both intended consumers measure `0.94`, protected `DeviceConfirmButton` measures `1.00`, zero runtime errors. | **`passed`** | *(none)* |
| **Failure 1 · Incomplete Coverage** | Protected consumer `device:DeviceConfirmButton` (or either intended consumer) was not measured / missing from observations. | **`blocked`** (never `passed`) | `INCOMPLETE_COVERAGE` |
| **Failure 2 · Wrong Revision** | Candidate `observedBaseSha !== pinnedBaseSha` (or `approvalHash` stale/superseded). | **`failed`** | `WRONG_REVISION` / `STALE_APPROVAL_HASH` |
| **Failure 3 · Unexpected Sibling Change** | Protected consumer `device:DeviceConfirmButton` unexpectedly changed (`0.94` instead of `1.00`), OR worker modified a file outside `allowedChangedFiles`. | **`failed`** | `UNEXPECTED_SIBLING_CHANGE` / `UNEXPECTED_CHANGED_FILE` |

## 4. Executable Specification Test

See `tests/component-analyzer/shared-token-milestone-design.test.ts`, which simultaneously:
1. Proves the production `readVerificationIntent` gate still rejects `scope: "shared-token"` today (`UNSUPPORTED_VERIFICATION_SCOPE`).
2. Exercises the positive control and all three required failure cases deterministically.
