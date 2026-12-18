import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type LiveComponentDecision,
  sealDecision,
  sha256Hex,
  stableSerialize,
} from "../contract/decision";
import { RepositoryFixtureSchema } from "../contract/fixture";
import { formatGitHubCheckRun, type VerificationReport } from "../contract/report";
import type { CandidateFileOverlay } from "../src/builder";
import { verifyLiveComponentCandidate } from "../src/verifier";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function readJson<T>(relPath: string): T {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), "utf8")) as T;
}

function resolveLittMdRepoPath(): string {
  const fromEnv = process.env.LITT_MD_REPO_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) return path.resolve(fromEnv);
  throw new Error(
    "Set LITT_MD_REPO_PATH to a local checkout of litterthanlit/litt.md at commit f38ac18be0f7d7d67cce10e22e9951c7c2022c8b.",
  );
}

const BASE_FORMS_CSS = "#root section,#root>div{padding:18px;display:flex;align-items:center;gap:26px}\n";

function makeFormsCssOverlay(rule: string): CandidateFileOverlay[] {
  const content = rule
    ? `${BASE_FORMS_CSS.trimEnd()}@media (prefers-reduced-motion:no-preference){${rule}{--press-scale:.94}}\n`
    : BASE_FORMS_CSS;
  return [{ relativePath: "gallery/src/forms.css", content }];
}

async function main(): Promise<void> {
  const littRepoPath = resolveLittMdRepoPath();
  const littNodeModules = path.join(littRepoPath, "gallery/node_modules");
  assert.ok(fs.existsSync(littNodeModules), `Expected litt.md gallery node_modules at ${littNodeModules}`);

  const outDir = process.env.BILLING_PROFILE_OUT_DIR
    ? path.resolve(process.env.BILLING_PROFILE_OUT_DIR)
    : fs.mkdtempSync(path.join(os.tmpdir(), "studio-billing-profile-proof-"));
  fs.mkdirSync(outDir, { recursive: true });

  const fullFixture = RepositoryFixtureSchema.parse(
    readJson("fixtures/litt-md-billing-profile/fixture.json"),
  );
  const noProfileFixture = RepositoryFixtureSchema.parse(
    readJson("fixtures/litt-md-billing-profile/fixture-no-profile.json"),
  );
  const harness = readJson<{ files: CandidateFileOverlay[] }>(
    "fixtures/litt-md-billing-profile/harness.json",
  );
  const decisionRaw = readJson<LiveComponentDecision>(
    "fixtures/litt-md-billing-profile/decisions/only-billing-save-94.decision.json",
  );

  const candidates = {
    baseline: makeFormsCssOverlay(""),
    onlyBilling: makeFormsCssOverlay(".billing .form-submit"),
    bothForms: makeFormsCssOverlay(".form-submit"),
  };

  console.log("=== Billing / Profile Second-Consumer Proof (real litt.md public exports) ===");

  // 1. Capture approved Billing visual baselines from clean onlyBilling build.
  const probe = await verifyLiveComponentCandidate({
    decision: sealDecision(decisionRaw),
    fixture: fullFixture,
    candidate: {
      label: "onlyBilling (baseline probe)",
      baseRepoPath: littRepoPath,
      harnessFiles: harness.files,
      fileOverlays: candidates.onlyBilling,
      sharedNodeModulesPath: littNodeModules,
    },
    environment: "local",
  });
  assert.equal(probe.report.visual.status, "unverified");
  assert.equal(probe.report.overall, "unverified");

  const fullFixtureDigest = sha256Hex(stableSerialize(fullFixture));
  const sealedDecision = sealDecision({
    ...decisionRaw,
    exampleState: {
      ...decisionRaw.exampleState,
      fixtureDigest: fullFixtureDigest,
    },
    visualExpectations: decisionRaw.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: probe.capturedVisuals[v.id]!.rgbSha256,
    })),
  });

  // 2. Run all 3 candidates (baseline, onlyBilling, bothForms) against full Billing + Profile fixture.
  const reports: Record<"baseline" | "onlyBilling" | "bothForms", VerificationReport> = {} as Record<
    "baseline" | "onlyBilling" | "bothForms",
    VerificationReport
  >;
  for (const name of ["baseline", "onlyBilling", "bothForms"] as const) {
    const { report } = await verifyLiveComponentCandidate({
      decision: sealedDecision,
      fixture: fullFixture,
      candidate: {
        label: name,
        baseRepoPath: littRepoPath,
        harnessFiles: harness.files,
        fileOverlays: candidates[name],
        sharedNodeModulesPath: littNodeModules,
      },
      environment: "local",
    });
    reports[name] = report;
    const idleSha = report.visual.checks.find((c) => c.id === "billing-idle")?.observedRgbSha256;
    const heldSha = report.visual.checks.find((c) => c.id === "billing-held-save")?.observedRgbSha256;
    const bSave = report.behavior.checks.find((c) => c.id === "billing-save-press-94")?.observed;
    const cancel = report.behavior.checks.find((c) => c.id === "billing-cancel-stays-97")?.observed;
    const seg = report.behavior.checks.find((c) => c.id === "billing-segmented-stays-97")?.observed;
    const pSave = report.behavior.checks.find((c) => c.id === "profile-save-stays-97")?.observed;
    console.log(
      `  [${name.padEnd(11)}] visual=${report.visual.status.padEnd(6)} behavior=${report.behavior.status.padEnd(6)} scope=${report.scope.status.padEnd(10)} overall=${report.overall.padEnd(10)} | BillingSave=${bSave} Cancel=${cancel} Seg=${seg} ProfileSave=${pSave} | idle=${idleSha?.slice(0, 8)} heldSave=${heldSha?.slice(0, 8)}`,
    );
  }

  // Assert all 3 idle Billing views match bit-for-bit.
  const idleDigests = Object.values(reports).map(
    (r) => r.visual.checks.find((c) => c.id === "billing-idle")!.observedRgbSha256,
  );
  assert.equal(new Set(idleDigests).size, 1, "All 3 Billing idle views must have identical RGB pixels");

  // Assert onlyBilling and bothForms have identical held Billing Save pixels (and differ from baseline).
  const onlyHeld = reports.onlyBilling.visual.checks.find((c) => c.id === "billing-held-save")!.observedRgbSha256;
  const bothHeld = reports.bothForms.visual.checks.find((c) => c.id === "billing-held-save")!.observedRgbSha256;
  const baseHeld = reports.baseline.visual.checks.find((c) => c.id === "billing-held-save")!.observedRgbSha256;
  assert.equal(onlyHeld, bothHeld, "onlyBilling and bothForms must have identical held Billing Save RGB pixels");
  assert.notEqual(onlyHeld, baseHeld, "Edited held Billing Save RGB pixels must differ from baseline");

  // Assert EVERY Billing check passed on BOTH onlyBilling and bothForms!
  const billingCheckIds = [
    "billing-save-press-94",
    "billing-save-release",
    "billing-save-click",
    "billing-save-enter",
    "billing-save-space",
    "billing-save-reduced-motion",
    "billing-cancel-stays-97",
    "billing-segmented-stays-97",
    "device-no-scale",
    "disabled-no-scale",
    "disabled-no-focus",
    "loading-no-scale",
    "loading-no-click",
    "no-runtime-errors",
  ];
  for (const id of billingCheckIds) {
    assert.equal(
      reports.onlyBilling.behavior.checks.find((c) => c.id === id)?.status,
      "passed",
      `onlyBilling Billing check ${id} must pass`,
    );
    assert.equal(
      reports.bothForms.behavior.checks.find((c) => c.id === id)?.status,
      "passed",
      `bothForms Billing check ${id} must pass (Billing alone cannot tell them apart)`,
    );
  }

  // Assert onlyBilling PASSES, and explicitly flags untested known affected use (Team Settings Save)!
  assert.equal(reports.onlyBilling.visual.status, "passed");
  assert.equal(reports.onlyBilling.behavior.status, "passed");
  assert.equal(reports.onlyBilling.scope.status, "passed");
  assert.equal(reports.onlyBilling.overall, "passed");
  assert.equal(reports.onlyBilling.scope.coverage.coverageComplete, false);
  assert.equal(reports.onlyBilling.scope.coverage.sampledKnownAffectedConsumers, 4);
  assert.equal(reports.onlyBilling.scope.coverage.totalKnownAffectedConsumers, 5);
  assert.deepEqual(
    reports.onlyBilling.scope.coverage.untestedAffectedConsumers.map((u) => u.id),
    ["consumer-team-settings-save"],
  );
  console.log(
    `  [PASS] onlyBilling passed and explicitly flagged untested known consumer: ${reports.onlyBilling.scope.coverage.untestedAffectedConsumers.map((u) => `${u.label} (${u.filePath})`).join(", ")}`,
  );

  // Assert bothForms FAILS scope and explicitly names Profile Save!
  assert.equal(reports.bothForms.visual.status, "passed");
  assert.equal(reports.bothForms.behavior.status, "passed");
  assert.equal(reports.bothForms.scope.status, "failed");
  assert.equal(reports.bothForms.overall, "failed");
  assert.deepEqual(
    reports.bothForms.scope.unintendedChanges.map((u) => u.label),
    ["Profile Save"],
  );
  console.log(
    `  [PASS] bothForms rejected with visual=passed, behavior=passed, scope=failed; named unintended change: ${reports.bothForms.scope.unintendedChanges.map((u) => `${u.label} (expected ${u.expected}, got ${u.observed})`).join(", ")}`,
  );

  // 3. Without access to the protected Profile example (fixture-no-profile.json), scope MUST remain unverified!
  const noProfileDecision = sealDecision({
    ...decisionRaw,
    visualExpectations: decisionRaw.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: probe.capturedVisuals[v.id]!.rgbSha256,
    })),
  });
  const withoutProfileOnlyBilling = await verifyLiveComponentCandidate({
    decision: noProfileDecision,
    fixture: noProfileFixture,
    candidate: {
      label: "onlyBilling (without Profile access)",
      baseRepoPath: littRepoPath,
      harnessFiles: harness.files,
      fileOverlays: candidates.onlyBilling,
      sharedNodeModulesPath: littNodeModules,
    },
    environment: "local",
  });
  const withoutProfileBothForms = await verifyLiveComponentCandidate({
    decision: noProfileDecision,
    fixture: noProfileFixture,
    candidate: {
      label: "bothForms (without Profile access)",
      baseRepoPath: littRepoPath,
      harnessFiles: harness.files,
      fileOverlays: candidates.bothForms,
      sharedNodeModulesPath: littNodeModules,
    },
    environment: "local",
  });

  for (const [label, run] of [
    ["onlyBilling without Profile", withoutProfileOnlyBilling],
    ["bothForms without Profile", withoutProfileBothForms],
  ] as const) {
    assert.equal(run.report.visual.status, "passed", `${label}: visual should pass`);
    assert.equal(run.report.behavior.status, "passed", `${label}: Billing behavior should pass`);
    assert.equal(run.report.scope.status, "unverified", `${label}: scope MUST remain unverified without Profile access`);
    assert.equal(run.report.overall, "unverified", `${label}: overall MUST remain unverified`);
    assert.ok(
      run.report.scope.unverifiedControls.some((c) => c.controlId === "profileSave" && c.label === "Profile Save"),
      `${label}: must name Profile Save in unverifiedControls`,
    );
    console.log(
      `  [PASS] ${label} -> visual=${run.report.visual.status}, behavior=${run.report.behavior.status}, scope=${run.report.scope.status}, overall=${run.report.overall} (unverified: ${run.report.scope.unverifiedControls.map((c) => c.label).join(", ")})`,
    );
  }

  // Write representative passing, failing, and unverified reports for archival / packaging.
  fs.writeFileSync(
    path.join(outDir, "billing-profile-passing.report.json"),
    `${JSON.stringify(reports.onlyBilling, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(outDir, "billing-profile-failing-both-forms.report.json"),
    `${JSON.stringify(reports.bothForms, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(outDir, "billing-profile-failing-github-check.json"),
    `${JSON.stringify(formatGitHubCheckRun(reports.bothForms), null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(outDir, "billing-profile-unverified-no-profile.report.json"),
    `${JSON.stringify(withoutProfileBothForms.report, null, 2)}\n`,
    "utf8",
  );

  console.log(`\nBILLING/PROFILE PROOF PASSED. Artifacts written to: ${outDir}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
