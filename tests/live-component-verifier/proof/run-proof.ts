import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type LiveComponentDecision,
  renderAcceptanceCriteria,
  sealDecision,
  validateDecision,
} from "../contract/decision";
import { RepositoryFixtureSchema } from "../contract/fixture";
import {
  formatGitHubCheckRun,
  validateEvidenceBinding,
  type VerificationReport,
} from "../contract/report";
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

function buildLittCandidates(
  littRepoPath: string,
  harnessFiles: CandidateFileOverlay[],
): Record<"Original" | "Save instance" | "Matte Button" | "Shared Matte token", CandidateFileOverlay[]> {
  const fixtureSrc = harnessFiles.find((f) => f.relativePath === "gallery/src/verifier-fixture.tsx")?.content;
  assert.ok(fixtureSrc, "verifier-fixture.tsx template missing");

  const saveInstanceFixture = fixtureSrc.replace(
    'data-testid="matte-save"\n              variant="primary"',
    'data-testid="matte-save"\n              variant="primary"\n              className="[--press-scale:0.94] motion-reduce:[--press-scale:1]"',
  );
  assert.notEqual(saveInstanceFixture, fixtureSrc, "Save instance replacement failed");

  const matteButtonPath = path.join(littRepoPath, "gallery/src/worlds/matte/button.tsx");
  const matteButtonSrc = fs.readFileSync(matteButtonPath, "utf8");
  const matteButtonEdited = matteButtonSrc.replace(
    "enabled:not-data-loading:active:scale-[var(--press-scale)]",
    "enabled:not-data-loading:active:scale-[0.94] motion-reduce:enabled:not-data-loading:active:scale-[1]",
  );
  assert.notEqual(matteButtonEdited, matteButtonSrc, "Matte Button replacement failed");

  const tokensPath = path.join(littRepoPath, "skills/matter-ui/assets/tokens.css");
  const tokensSrc = fs.readFileSync(tokensPath, "utf8");
  const tokensEdited = tokensSrc.replace("--press-scale: 0.97;", "--press-scale: 0.94;");
  assert.notEqual(tokensEdited, tokensSrc, "Shared Matte token replacement failed");

  return {
    Original: [],
    "Save instance": [
      { relativePath: "gallery/src/verifier-fixture.tsx", content: saveInstanceFixture },
    ],
    "Matte Button": [
      { relativePath: "gallery/src/worlds/matte/button.tsx", content: matteButtonEdited },
    ],
    "Shared Matte token": [
      { relativePath: "skills/matter-ui/assets/tokens.css", content: tokensEdited },
    ],
  };
}

function createAcmeGitRepo(): {
  repoDir: string;
  commits: Record<"base" | "scopedPayOnly" | "sharedTokenLeak" | "runtimeError" | "brokenReducedMotion", string>;
  cleanup: () => void;
} {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "acme-billing-repo-"));
  const template = readJson<{ files: CandidateFileOverlay[] }>("fixtures/acme-billing/repo-template.json");

  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Studio Verifier Proof",
        GIT_AUTHOR_EMAIL: "verifier@studio-os.local",
        GIT_COMMITTER_NAME: "Studio Verifier Proof",
        GIT_COMMITTER_EMAIL: "verifier@studio-os.local",
      },
    }).trim();

  const writeFiles = (files: CandidateFileOverlay[]) => {
    for (const file of files) {
      const dest = path.join(repoDir, file.relativePath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.content, "utf8");
    }
  };

  git(["init", "-b", "main"]);
  writeFiles(template.files);
  git(["add", "."]);
  git(["commit", "-m", "base: Acme billing toolbar"]);
  const base = git(["rev-parse", "HEAD"]);

  const baseCss = fs.readFileSync(path.join(repoDir, "src/styles.css"), "utf8");
  const baseJs = fs.readFileSync(path.join(repoDir, "src/app.js"), "utf8");

  // Branch 1: Correctly scoped to #btn-pay-now only, respecting prefers-reduced-motion.
  git(["checkout", "-b", "cand/scoped-pay-only", base]);
  fs.writeFileSync(
    path.join(repoDir, "src/styles.css"),
    baseCss.replace(
      "/* PAY_INSTANCE_OVERRIDE_SLOT */",
      "#btn-pay-now { --action-press-offset: 4px; }\n@media (prefers-reduced-motion: reduce) { #btn-pay-now { --action-press-offset: 0px; } }",
    ),
    "utf8",
  );
  git(["commit", "-am", "feat: deepen press travel on Pay invoice only"]);
  const scopedPayOnly = git(["rev-parse", "HEAD"]);

  // Branch 2: Over-scoped edit changes shared --action-press-offset token (visually identical on Pay invoice!).
  git(["checkout", "-b", "cand/shared-token-leak", base]);
  fs.writeFileSync(
    path.join(repoDir, "src/styles.css"),
    baseCss.replace("--action-press-offset: 2px;", "--action-press-offset: 4px;"),
    "utf8",
  );
  git(["commit", "-am", "feat: change shared --action-press-offset to 4px"]);
  const sharedTokenLeak = git(["rev-parse", "HEAD"]);

  // Branch 3: Scoped styling but throws an uncaught runtime error when Pay invoice is clicked.
  git(["checkout", "-b", "cand/runtime-error", scopedPayOnly]);
  fs.writeFileSync(
    path.join(repoDir, "src/app.js"),
    baseJs.replace(
      "/* EXTRA_RUNTIME_HOOK */",
      'document.getElementById("btn-pay-now")?.addEventListener("click", () => { throw new Error("Billing telemetry hook crashed"); });',
    ),
    "utf8",
  );
  git(["commit", "-am", "bug: throw runtime error on Pay invoice click"]);
  const runtimeError = git(["rev-parse", "HEAD"]);

  // Branch 4: Scoped styling that forgets reduced-motion safety (still translates 4px under reduce).
  git(["checkout", "-b", "cand/broken-reduced-motion", base]);
  fs.writeFileSync(
    path.join(repoDir, "src/styles.css"),
    baseCss.replace(
      "/* PAY_INSTANCE_OVERRIDE_SLOT */",
      "#btn-pay-now:enabled:active { translate: 0 4px; }",
    ),
    "utf8",
  );
  git(["commit", "-am", "bug: ignore prefers-reduced-motion on Pay invoice"]);
  const brokenReducedMotion = git(["rev-parse", "HEAD"]);

  git(["checkout", "main"]);

  return {
    repoDir,
    commits: { base, scopedPayOnly, sharedTokenLeak, runtimeError, brokenReducedMotion },
    cleanup: () => fs.rmSync(repoDir, { recursive: true, force: true }),
  };
}

async function main(): Promise<void> {
  const outDir = process.env.PROOF_OUT_DIR
    ? path.resolve(process.env.PROOF_OUT_DIR)
    : fs.mkdtempSync(path.join(os.tmpdir(), "studio-live-verifier-proof-"));
  fs.mkdirSync(outDir, { recursive: true });

  console.log("=== Part 1: Real litt.md 4-build behavioral scope proof ===");
  const littRepoPath = resolveLittMdRepoPath();
  const littFixture = RepositoryFixtureSchema.parse(readJson("fixtures/litt-md/fixture.json"));
  const littHarness = readJson<{ files: CandidateFileOverlay[] }>("fixtures/litt-md/harness.json");
  const littNodeModules = path.join(littRepoPath, "gallery/node_modules");
  assert.ok(fs.existsSync(littNodeModules), `Expected litt.md gallery node_modules at ${littNodeModules}`);

  const saveDecisionRaw = readJson<LiveComponentDecision>(
    "fixtures/litt-md/decisions/save-instance-94.decision.json",
  );
  const sharedDecisionRaw = readJson<LiveComponentDecision>(
    "fixtures/litt-md/decisions/shared-matte-token-94.decision.json",
  );
  const littCandidates = buildLittCandidates(littRepoPath, littHarness.files);

  // First capture the approved target visual baselines from the clean Save-instance build
  // (before sealing visual digests into the decisions).
  const baselineProbe = await verifyLiveComponentCandidate({
    decision: sealDecision(saveDecisionRaw),
    fixture: littFixture,
    candidate: {
      label: "Save instance (baseline probe)",
      baseRepoPath: littRepoPath,
      harnessFiles: littHarness.files,
      fileOverlays: littCandidates["Save instance"],
      sharedNodeModulesPath: littNodeModules,
    },
    environment: "local",
  });
  // Without visual baselines attached yet, visual fidelity MUST be unverified and overall CANNOT pass!
  assert.equal(baselineProbe.report.visual.status, "unverified", "Missing visual baseline must be unverified");
  assert.equal(baselineProbe.report.overall, "unverified", "Missing evidence must never pass");
  console.log("  [PASS] Missing visual baseline cleanly blocked from passing (visual=unverified, overall=unverified).");

  const approvedIdleSha = baselineProbe.capturedVisuals["idle-stage"]!.rgbSha256;
  const approvedHeldSaveSha = baselineProbe.capturedVisuals["held-save"]!.rgbSha256;

  // Seal both versioned decisions with the exact approved visual digests.
  const saveDecision = sealDecision({
    ...saveDecisionRaw,
    visualExpectations: saveDecisionRaw.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: v.id === "idle-stage" ? approvedIdleSha : approvedHeldSaveSha,
    })),
  });
  const sharedDecision = sealDecision({
    ...sharedDecisionRaw,
    visualExpectations: sharedDecisionRaw.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: v.id === "idle-stage" ? approvedIdleSha : approvedHeldSaveSha,
    })),
  });

  // Verify acceptance criteria generation is deterministic and human-readable.
  const criteriaMd = renderAcceptanceCriteria(saveDecision);
  assert.ok(criteriaMd.includes("Only this Save button should press to 94%."));
  assert.ok(criteriaMd.includes("Cancel button (Matte secondary)"));
  fs.writeFileSync(path.join(outDir, "litt-save-instance-criteria.md"), criteriaMd, "utf8");

  const littSaveResults: Record<string, VerificationReport> = {};
  for (const name of ["Original", "Save instance", "Matte Button", "Shared Matte token"] as const) {
    const { report } = await verifyLiveComponentCandidate({
      decision: saveDecision,
      fixture: littFixture,
      candidate: {
        label: name,
        baseRepoPath: littRepoPath,
        harnessFiles: littHarness.files,
        fileOverlays: littCandidates[name],
        sharedNodeModulesPath: littNodeModules,
      },
      environment: "local",
      screenshotOutDir: path.join(outDir, "litt-screenshots", name.toLowerCase().replace(/\s+/g, "-")),
    });
    littSaveResults[name] = report;
    const idleSha = report.visual.checks.find((c) => c.id === "idle-stage")?.observedRgbSha256;
    const heldSha = report.visual.checks.find((c) => c.id === "held-save")?.observedRgbSha256;
    const saveScale = report.behavior.checks.find((c) => c.id === "save-press-scale-94")?.observed;
    const cancelScale = report.behavior.checks.find((c) => c.id === "cancel-stays-97")?.observed;
    const segScale = report.behavior.checks.find((c) => c.id === "segmented-stays-97")?.observed;
    const rmScale = report.behavior.checks.find((c) => c.id === "save-reduced-motion")?.observed;
    console.log(
      `  [Only Save] ${name.padEnd(19)} | visual=${report.visual.status.padEnd(6)} behavior=${report.behavior.status.padEnd(6)} scope=${report.scope.status.padEnd(6)} overall=${report.overall.padEnd(6)} | Save=${saveScale} Cancel=${cancelScale} Seg=${segScale} RM=${rmScale} | idle=${idleSha?.slice(0, 8)} heldSave=${heldSha?.slice(0, 8)}`,
    );
  }

  // Assert the core thesis: ALL 4 idle screens have identical RGB pixels!
  const idleHashes = Object.values(littSaveResults).map(
    (r) => r.visual.checks.find((c) => c.id === "idle-stage")!.observedRgbSha256,
  );
  assert.equal(new Set(idleHashes).size, 1, "All four resting builds must have identical RGB pixels");

  // Assert ALL 3 edited builds have identical held-Save RGB pixels (visually indistinguishable on Save!)
  const editedHeldHashes = (["Save instance", "Matte Button", "Shared Matte token"] as const).map(
    (name) => littSaveResults[name]!.visual.checks.find((c) => c.id === "held-save")!.observedRgbSha256,
  );
  assert.equal(new Set(editedHeldHashes).size, 1, "All three edited builds must have identical held-Save RGB pixels");
  assert.notEqual(
    littSaveResults["Original"]!.visual.checks.find((c) => c.id === "held-save")!.observedRgbSha256,
    editedHeldHashes[0],
    "Original held-Save RGB pixels must differ from edited 94% builds",
  );

  // Assert exact verdicts under "Only Save":
  assert.equal(littSaveResults["Original"]!.overall, "failed");
  assert.equal(littSaveResults["Save instance"]!.visual.status, "passed");
  assert.equal(littSaveResults["Save instance"]!.behavior.status, "passed");
  assert.equal(littSaveResults["Save instance"]!.scope.status, "passed");
  assert.equal(littSaveResults["Save instance"]!.overall, "passed");

  assert.equal(littSaveResults["Matte Button"]!.visual.status, "passed");
  assert.equal(littSaveResults["Matte Button"]!.behavior.status, "passed");
  assert.equal(littSaveResults["Matte Button"]!.scope.status, "failed");
  assert.deepEqual(
    littSaveResults["Matte Button"]!.scope.unintendedChanges.map((u) => u.controlId),
    ["cancel"],
  );

  assert.equal(littSaveResults["Shared Matte token"]!.visual.status, "passed");
  assert.equal(littSaveResults["Shared Matte token"]!.behavior.status, "passed");
  assert.equal(littSaveResults["Shared Matte token"]!.scope.status, "failed");
  assert.deepEqual(
    littSaveResults["Shared Matte token"]!.scope.unintendedChanges.map((u) => u.controlId).sort(),
    ["cancel", "segmented"],
  );

  // Now run Save instance vs Shared Matte token against the EXPLICIT SHARED-TOKEN approval and show verdicts flip!
  console.log("\n=== Part 2: Re-verifying same candidates under explicit Shared Matte token approval ===");
  const sharedTokenOnSave = await verifyLiveComponentCandidate({
    decision: sharedDecision,
    fixture: littFixture,
    candidate: {
      label: "Save instance",
      baseRepoPath: littRepoPath,
      harnessFiles: littHarness.files,
      fileOverlays: littCandidates["Save instance"],
      sharedNodeModulesPath: littNodeModules,
    },
    environment: "local",
  });
  const sharedTokenOnShared = await verifyLiveComponentCandidate({
    decision: sharedDecision,
    fixture: littFixture,
    candidate: {
      label: "Shared Matte token",
      baseRepoPath: littRepoPath,
      harnessFiles: littHarness.files,
      fileOverlays: littCandidates["Shared Matte token"],
      sharedNodeModulesPath: littNodeModules,
    },
    environment: "local",
  });
  console.log(
    `  [Shared Token] Save instance       | visual=${sharedTokenOnSave.report.visual.status} behavior=${sharedTokenOnSave.report.behavior.status} scope=${sharedTokenOnSave.report.scope.status} overall=${sharedTokenOnSave.report.overall}`,
  );
  console.log(
    `  [Shared Token] Shared Matte token  | visual=${sharedTokenOnShared.report.visual.status} behavior=${sharedTokenOnShared.report.behavior.status} scope=${sharedTokenOnShared.report.scope.status} overall=${sharedTokenOnShared.report.overall}`,
  );
  assert.equal(sharedTokenOnSave.report.overall, "failed");
  assert.equal(sharedTokenOnSave.report.scope.status, "failed");
  assert.equal(sharedTokenOnShared.report.visual.status, "passed");
  assert.equal(sharedTokenOnShared.report.behavior.status, "passed");
  assert.equal(sharedTokenOnShared.report.scope.status, "passed");
  assert.equal(sharedTokenOnShared.report.overall, "passed");

  // Save sample passing & failing reports and GitHub Check Run outputs.
  fs.writeFileSync(
    path.join(outDir, "litt-passing-report.json"),
    `${JSON.stringify(littSaveResults["Save instance"], null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(outDir, "litt-failing-report.json"),
    `${JSON.stringify(littSaveResults["Shared Matte token"], null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(outDir, "litt-failing-github-check.json"),
    `${JSON.stringify(formatGitHubCheckRun(littSaveResults["Shared Matte token"]!), null, 2)}\n`,
    "utf8",
  );

  console.log("\n=== Part 3: Contract tamper, stale evidence, and missing-evidence gates ===");
  // 3a. Tampered approvalHash rejected at contract parse time.
  const tampered = {
    ...saveDecision,
    rationale: "Silently changed rationale after approval",
  };
  const tamperedCheck = validateDecision(tampered);
  assert.equal(tamperedCheck.ok, false);
  if (!tamperedCheck.ok) {
    assert.equal(tamperedCheck.code, "APPROVAL_HASH_MISMATCH");
  }
  console.log("  [PASS] Tampered decision approvalHash rejected with APPROVAL_HASH_MISMATCH.");

  // 3b. Stale approvalHash & stale patchDigest rejected by validateEvidenceBinding.
  const validPassReport = littSaveResults["Save instance"]!;
  assert.equal(validPassReport.binding.patchDigest, null, "fileOverlays-only build has null patchDigest");
  assert.match(validPassReport.binding.overlayBundleDigest ?? "", /^[0-9a-f]{64}$/);
  const bindingOk = validateEvidenceBinding(validPassReport, {
    expectedApprovalId: saveDecision.approval.approvalId,
    expectedApprovalHash: saveDecision.approval.approvalHash,
    expectedCandidateRevision: validPassReport.binding.candidateRevision,
    expectedPatchDigest: validPassReport.binding.patchDigest,
    expectedOverlayBundleDigest: validPassReport.binding.overlayBundleDigest,
  });
  assert.equal(bindingOk.ok, true);

  const staleApprovalCheck = validateEvidenceBinding(validPassReport, {
    expectedApprovalId: saveDecision.approval.approvalId,
    expectedApprovalHash: sharedDecision.approval.approvalHash,
    expectedCandidateRevision: validPassReport.binding.candidateRevision,
  });
  assert.equal(staleApprovalCheck.ok, false);
  if (!staleApprovalCheck.ok) {
    assert.ok(staleApprovalCheck.reasons.some((r) => r.code === "STALE_APPROVAL_HASH"));
  }
  console.log("  [PASS] Stale approvalHash rejected with STALE_APPROVAL_HASH.");

  const stalePatchCheck = validateEvidenceBinding(validPassReport, {
    expectedApprovalId: saveDecision.approval.approvalId,
    expectedApprovalHash: saveDecision.approval.approvalHash,
    expectedPatchDigest: "0".repeat(64),
  });
  assert.equal(stalePatchCheck.ok, false);
  if (!stalePatchCheck.ok) {
    assert.ok(stalePatchCheck.reasons.some((r) => r.code === "STALE_PATCH_DIGEST"));
  }
  const staleOverlayCheck = validateEvidenceBinding(validPassReport, {
    expectedApprovalId: saveDecision.approval.approvalId,
    expectedApprovalHash: saveDecision.approval.approvalHash,
    expectedOverlayBundleDigest: "0".repeat(64),
  });
  assert.equal(staleOverlayCheck.ok, false);
  if (!staleOverlayCheck.ok) {
    assert.ok(staleOverlayCheck.reasons.some((r) => r.code === "STALE_OVERLAY_DIGEST"));
  }
  console.log("  [PASS] Stale patchDigest and overlayBundleDigest rejected independently.");

  // 3c. Simulated evidence rejected when production evidence is required.
  const simulatedReport: VerificationReport = {
    ...validPassReport,
    provenance: { ...validPassReport.provenance, environment: "simulated" },
  };
  const simulatedCheck = validateEvidenceBinding(simulatedReport, {
    expectedApprovalId: saveDecision.approval.approvalId,
    expectedApprovalHash: saveDecision.approval.approvalHash,
  });
  assert.equal(simulatedCheck.ok, false);
  if (!simulatedCheck.ok) {
    assert.ok(simulatedCheck.reasons.some((r) => r.code === "SIMULATED_EVIDENCE_REJECTED"));
  }
  console.log("  [PASS] Simulated evidence rejected when production/PR evidence is required.");

  // 3d. Forged overall="passed" with unverified dimension rejected.
  const forgedPass: VerificationReport = {
    ...baselineProbe.report,
    overall: "passed",
  };
  const forgedCheck = validateEvidenceBinding(forgedPass, {
    expectedApprovalId: baselineProbe.report.binding.approvalId,
    expectedApprovalHash: baselineProbe.report.binding.approvalHash,
  });
  assert.equal(forgedCheck.ok, false);
  if (!forgedCheck.ok) {
    assert.ok(forgedCheck.reasons.some((r) => r.code === "INCOMPLETE_EVIDENCE_CANNOT_PASS"));
  }
  console.log("  [PASS] Forged overall=passed with unverified visual dimension rejected.");

  console.log("\n=== Part 4: Unrelated repository portability proof (acme/billing-ui via Git commits + CLI) ===");
  const acme = createAcmeGitRepo();
  try {
    const acmeFixture = RepositoryFixtureSchema.parse(readJson("fixtures/acme-billing/fixture.json"));
    const acmeDecisionTemplate = readJson<LiveComponentDecision>(
      "fixtures/acme-billing/decisions/pay-only-4px.decision.json",
    );
    const acmeDecisionBase: LiveComponentDecision = {
      ...acmeDecisionTemplate,
      repository: { ...acmeDecisionTemplate.repository, baseRevision: acme.commits.base },
    };

    // Probe approved visual baselines from the scoped Pay-only commit.
    const acmeProbe = await verifyLiveComponentCandidate({
      decision: sealDecision(acmeDecisionBase),
      fixture: acmeFixture,
      candidate: {
        label: "scoped-pay-only",
        baseRepoPath: acme.repoDir,
        candidateCommit: acme.commits.scopedPayOnly,
      },
      environment: "local",
    });
    const acmeDecision = sealDecision({
      ...acmeDecisionBase,
      visualExpectations: acmeDecisionBase.visualExpectations.map((v) => ({
        ...v,
        expectedRgbSha256: acmeProbe.capturedVisuals[v.id]!.rgbSha256,
      })),
    });

    const acmeDecisionPath = path.join(outDir, "acme-pay-only-4px.sealed.decision.json");
    fs.writeFileSync(acmeDecisionPath, `${JSON.stringify(acmeDecision, null, 2)}\n`, "utf8");
    const acmeFixturePath = path.join(ROOT, "fixtures/acme-billing/fixture.json");
    const cliPath = path.join(ROOT, "cli.ts");

    // 4a. Run headless CLI on PASSING scoped git commit (hosted provenance label simulation).
    const cliPass = spawnSync(
      "npx",
      [
        "tsx",
        cliPath,
        "verify",
        "--decision",
        acmeDecisionPath,
        "--fixture",
        acmeFixturePath,
        "--repo",
        acme.repoDir,
        "--commit",
        acme.commits.scopedPayOnly,
        "--label",
        "acme-scoped-pay-only",
        "--env",
        "local",
        "--format",
        "github-check",
        "--out",
        path.join(outDir, "acme-passing-report.json"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(cliPass.status, 0, `Expected CLI exit 0 for passing Acme commit, got ${cliPass.status}: ${cliPass.stderr}`);
    const acmePassCheck = JSON.parse(cliPass.stdout) as ReturnType<typeof formatGitHubCheckRun>;
    assert.equal(acmePassCheck.conclusion, "success");
    assert.deepEqual(acmePassCheck.dimensions, { visual: "passed", behavior: "passed", scope: "passed" });
    console.log(`  [CLI PASS] acme/billing-ui scoped-pay-only -> exit=0, conclusion=${acmePassCheck.conclusion}`);

    // 4b. Run headless CLI on FAILING over-scoped shared-token git commit (visually identical on Pay invoice!).
    const cliFail = spawnSync(
      "npx",
      [
        "tsx",
        cliPath,
        "verify",
        "--decision",
        acmeDecisionPath,
        "--fixture",
        acmeFixturePath,
        "--repo",
        acme.repoDir,
        "--commit",
        acme.commits.sharedTokenLeak,
        "--label",
        "acme-shared-token-leak",
        "--env",
        "local",
        "--format",
        "github-check",
        "--out",
        path.join(outDir, "acme-failing-report.json"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(cliFail.status, 1, `Expected CLI exit 1 for over-scoped Acme commit, got ${cliFail.status}: ${cliFail.stderr}`);
    const acmeFailCheck = JSON.parse(cliFail.stdout) as ReturnType<typeof formatGitHubCheckRun>;
    assert.equal(acmeFailCheck.conclusion, "failure");
    assert.deepEqual(acmeFailCheck.dimensions, { visual: "passed", behavior: "passed", scope: "failed" });
    const acmeFailReport = JSON.parse(
      fs.readFileSync(path.join(outDir, "acme-failing-report.json"), "utf8"),
    ) as VerificationReport;
    assert.deepEqual(
      acmeFailReport.scope.unintendedChanges.map((u) => u.controlId).sort(),
      ["autopayToggle", "downloadPdf"],
    );
    console.log(
      `  [CLI FAIL] acme/billing-ui shared-token-leak -> exit=1, visual=${acmeFailCheck.dimensions.visual}, behavior=${acmeFailCheck.dimensions.behavior}, scope=${acmeFailCheck.dimensions.scope}, leaked=${acmeFailReport.scope.unintendedChanges.map((u) => u.label).join(", ")}`,
    );

    // 4c. Runtime error candidate rejected on behavior dimension.
    const runtimeErrRun = await verifyLiveComponentCandidate({
      decision: acmeDecision,
      fixture: acmeFixture,
      candidate: {
        label: "acme-runtime-error",
        baseRepoPath: acme.repoDir,
        candidateCommit: acme.commits.runtimeError,
      },
      environment: "local",
    });
    assert.equal(runtimeErrRun.report.visual.status, "passed");
    assert.equal(runtimeErrRun.report.scope.status, "passed");
    assert.equal(runtimeErrRun.report.behavior.status, "failed");
    assert.ok(
      runtimeErrRun.report.runtimeErrors.pageErrors.some((e) => e.includes("Billing telemetry hook crashed")),
    );
    console.log("  [PASS] Injected runtime pageerror caught and rejected on behavior dimension.");

    // 4d. Broken reduced-motion candidate rejected on behavior dimension.
    const brokenRmRun = await verifyLiveComponentCandidate({
      decision: acmeDecision,
      fixture: acmeFixture,
      candidate: {
        label: "acme-broken-reduced-motion",
        baseRepoPath: acme.repoDir,
        candidateCommit: acme.commits.brokenReducedMotion,
      },
      environment: "local",
    });
    assert.equal(brokenRmRun.report.visual.status, "passed");
    assert.equal(brokenRmRun.report.behavior.status, "failed");
    assert.equal(
      brokenRmRun.report.behavior.checks.find((c) => c.id === "pay-now-reduced-motion")?.status,
      "failed",
    );
    console.log("  [PASS] Broken prefers-reduced-motion candidate caught and rejected on behavior dimension.");

    // 4e. Preview-override leak guard: stripped by default (passes), detected if kept (fails).
    const previewOverrideOverlay: CandidateFileOverlay[] = [
      {
        relativePath: "src/preview-overrides.js",
        content: "window.__STUDIO_PREVIEW_OVERRIDES__ = { active: true };",
      },
    ];
    const strippedRun = await verifyLiveComponentCandidate({
      decision: acmeDecision,
      fixture: acmeFixture,
      candidate: {
        label: "acme-override-stripped",
        baseRepoPath: acme.repoDir,
        candidateCommit: acme.commits.scopedPayOnly,
        fileOverlays: previewOverrideOverlay,
      },
      environment: "local",
    });
    assert.equal(strippedRun.report.provenance.previewOverridesStripped, true);
    assert.equal(strippedRun.report.provenance.previewOverridesDetectedAtRuntime, false);
    assert.equal(strippedRun.report.overall, "passed");

    const leakedOverrideRun = await verifyLiveComponentCandidate({
      decision: acmeDecision,
      fixture: acmeFixture,
      candidate: {
        label: "acme-override-leaked-negative-test",
        baseRepoPath: acme.repoDir,
        candidateCommit: acme.commits.scopedPayOnly,
        fileOverlays: previewOverrideOverlay,
        unsafeKeepPreviewOverrideForNegativeTest: true,
      },
      environment: "local",
    });
    assert.equal(leakedOverrideRun.report.provenance.previewOverridesDetectedAtRuntime, true);
    assert.equal(leakedOverrideRun.report.behavior.status, "failed");
    assert.equal(leakedOverrideRun.report.overall, "failed");
    console.log("  [PASS] Clean-build preview-override stripping verified (stripped passes; leaked fails).");
  } finally {
    acme.cleanup();
  }

  console.log(`\nALL PROOFS PASSED. Artifacts written to: ${outDir}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
