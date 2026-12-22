/**
 * Real headless Chromium verification proof for shadcn-ui/ui BadgeDemo (fourth Outline badge -> destructive).
 *
 * All component-specific selectors, harness, and build commands live in `fixtures/shadcn-badge/`.
 * Tests three real builds on pinned shadcn-ui/ui @ b19754fa65a9b47d361d1c4c3d4167505fdaf41c:
 *   1. Original (unpatched)      -> scope=failed, overall=failed (target change missing)
 *   2. Fourth Badge only (diff)  -> scope=passed, behavior=passed, visual=unverified, overall=unverified (no pre-approved visual baseline)
 *   3. Fourth Badge + sibling    -> scope=failed, overall=failed (identifies first Badge defaultBadge unintended change)
 *
 * Also confirms `cli.ts accept-handoff` on the unmodified 610b5a7 shadcn handoff returns `status: "blocked"` and exits 3.
 *
 * Provenance: local diagnostic Chromium runs using reference control.diff (NOT a real accepted worker approval).
 * No expected visual baseline is ever derived from a candidate.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  DECISION_SCHEMA_VERSION,
  sealDecision,
  sha256Hex,
  stableSerialize,
} from "../contract/decision";
import { RepositoryFixtureSchema } from "../contract/fixture";
import { type CandidateFileOverlay, computeHarnessFilesDigest } from "../src/builder";
import { verifyLiveComponentCandidate } from "../src/verifier";

const ROOT = path.resolve(__dirname, "..");
const PINNED_SHA = "b19754fa65a9b47d361d1c4c3d4167505fdaf41c";
const USAGE_FILE = "apps/v4/registry/new-york-v4/examples/badge-demo.tsx";

const readJson = <T,>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as T;

async function main(): Promise<void> {
  const shadcnRepoPath = process.env.SHADCN_UI_FIXTURE_DIR;
  const badgeNodeModules = process.env.BADGE_NODE_MODULES;
  if (!shadcnRepoPath || !fs.existsSync(shadcnRepoPath)) {
    throw new Error("Set SHADCN_UI_FIXTURE_DIR to a clean local checkout of shadcn-ui/ui at b19754f.");
  }
  if (!badgeNodeModules || !fs.existsSync(badgeNodeModules)) {
    throw new Error("Set BADGE_NODE_MODULES to installed node_modules for the shadcn Badge harness.");
  }

  const outDir = process.env.BADGE_OUT_DIR ? path.resolve(process.env.BADGE_OUT_DIR) : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const fixture = RepositoryFixtureSchema.parse(readJson("fixtures/shadcn-badge/fixture.json"));
  const harness = readJson<{ files: CandidateFileOverlay[] }>("fixtures/shadcn-badge/harness.json");
  const sampleContract = readJson<{ verificationContract: Record<string, unknown> }>(
    "fixtures/shadcn-badge/sample-shared-contract-badge-v1.json",
  ).verificationContract as {
    repositoryName: string;
    repositoryUrl?: string;
    rationale: string;
    sourceIdentity: { componentName: string; filePath: string; exportName?: string; instanceId?: string };
    exampleState: {
      fixtureId: string;
      route: string;
      stateDescription: string;
      viewport: { width: number; height: number; dpr: number };
      pauseUnrelatedAnimations: string[];
    };
    scopeSpec: {
      summary: string;
      targetControlId: string;
      inScopeControlIds: string[];
      protectedControlIds: string[];
    };
    visualExpectations: Array<{ id: string; label: string; mode: "idle" | "held-control" }>;
    behaviorAssertions: Array<{ id: string; label: string; category: string; controlId?: string; trigger: string; measurement: Record<string, unknown> }>;
    protectedConsumers: Array<{ controlId: string; label: string; reason: string; expectedSummary: string }>;
  };

  // Use the real 610b5a7 worker.diff ONLY as a local browser diagnostic (explicitly NOT an accepted approval).
  const requestedDiff = fs.readFileSync(
    path.join(ROOT, "fixtures/pr186-610b5a7-negative/shadcn-badge-demo/worker.diff"),
    "utf8",
  );
  const siblingEditedDiff = requestedDiff
    .replace(/^index .*?\n/m, "")
    .replace(
      "         <Badge>Badge</Badge>",
      '-        <Badge>Badge</Badge>\n+        <Badge variant="secondary">Badge</Badge>',
    );
  assert.ok(siblingEditedDiff.includes('variant="secondary">Badge'));

  const fixtureDigest = sha256Hex(stableSerialize(fixture));
  const harnessDigest = computeHarnessFilesDigest(harness.files);
  assert.ok(harnessDigest);

  // Notice visualExpectations carries NO expectedRgbSha256 (never derived from candidate!) -> visual stays unverified.
  const decision = sealDecision({
    schemaVersion: DECISION_SCHEMA_VERSION,
    approval: {
      approvalId: "local-badge-diagnostic",
      projectId: "local-diagnostic-project",
      directionId: "shadcn-badge-fourth-outline-to-destructive",
      approvedBy: "local-diagnostic",
      approvedAt: 1,
    },
    sourceIdentity: {
      ...sampleContract.sourceIdentity,
      approvedTargetFiles: [USAGE_FILE],
    },
    exampleState: {
      ...sampleContract.exampleState,
      fixtureDigest,
      harnessDigest,
    },
    repository: {
      name: sampleContract.repositoryName,
      url: sampleContract.repositoryUrl,
      baseRevision: PINNED_SHA,
    },
    scope: {
      kind: "this-use",
      ...sampleContract.scopeSpec,
    },
    rationale: sampleContract.rationale,
    visualExpectations: sampleContract.visualExpectations,
    behaviorAssertions: sampleContract.behaviorAssertions as never,
    protectedConsumers: sampleContract.protectedConsumers,
  });

  console.log("=== shadcn-ui/ui BadgeDemo Real Chromium Diagnostic (fourth Outline -> destructive) ===");
  for (const [label, diff] of [
    ["original", ""],
    ["requested-fourth-only", requestedDiff],
    ["sibling-edited", siblingEditedDiff],
  ] as const) {
    const { report } = await verifyLiveComponentCandidate({
      decision,
      fixture,
      candidate: {
        label,
        baseRepoPath: path.resolve(shadcnRepoPath),
        expectedBaseRevision: PINNED_SHA,
        harnessFiles: harness.files,
        approvedTargetFiles: [USAGE_FILE],
        sharedNodeModulesPath: path.resolve(badgeNodeModules),
        ...(diff ? { unifiedDiff: diff, expectedPatchDigest: sha256Hex(Buffer.from(diff, "utf8")) } : {}),
      },
      environment: "local",
      expectedFixtureDigest: fixtureDigest,
      expectedHarnessDigest: harnessDigest,
    });

    console.log(
      `  [${label.padEnd(21)}] visual=${report.visual.status.padEnd(10)} behavior=${report.behavior.status.padEnd(6)} scope=${report.scope.status.padEnd(6)} overall=${report.overall}`,
    );

    assert.equal(report.visual.status, "unverified", `${label}: missing visual baseline must stay unverified`);
    assert.equal(report.provenance.builtFromGitTree, true);
    if (label === "original") {
      assert.equal(report.scope.status, "failed");
      assert.equal(report.overall, "failed");
      assert.equal(report.behavior.checks.find((c) => c.id === "target-badge-variant-destructive")?.status, "failed");
    } else if (label === "requested-fourth-only") {
      assert.equal(report.behavior.status, "passed");
      assert.equal(report.scope.status, "passed");
      assert.equal(report.overall, "unverified");
      assert.equal(report.scope.unintendedChanges.length, 0);
    } else {
      assert.equal(report.scope.status, "failed");
      assert.equal(report.overall, "failed");
      assert.deepEqual(
        report.scope.unintendedChanges.map((u) => u.controlId),
        ["defaultBadge"],
        "Sibling edit must identify defaultBadge",
      );
    }

    if (outDir) {
      fs.writeFileSync(path.join(outDir, `badge-${label}.report.json`), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }
  }

  // Confirm positive CLI command `accept-handoff` returns distinct blocked status + exit 3 on 610b5a7 shadcn handoff.
  const tsxBin = path.resolve(ROOT, "../../node_modules/.bin/tsx");
  const handoffRun = spawnSync(
    tsxBin,
    [
      path.join(ROOT, "cli.ts"),
      "accept-handoff",
      "--handoff-dir",
      path.join(ROOT, "fixtures/pr186-610b5a7-negative/shadcn-badge-demo"),
      "--repo",
      path.resolve(shadcnRepoPath),
      "--fixture",
      path.join(ROOT, "fixtures/shadcn-badge/fixture.json"),
      "--harness",
      path.join(ROOT, "fixtures/shadcn-badge/harness.json"),
    ],
    { encoding: "utf8" },
  );
  const handoffJson = JSON.parse(handoffRun.stdout || "{}");
  assert.equal(handoffRun.status, 3, `accept-handoff on 610b5a7 badge must exit 3 (blocked), got ${handoffRun.status}`);
  assert.equal(handoffJson.status, "blocked");
  assert.equal(handoffJson.ownerHashVerified, true);
  assert.equal(handoffJson.contractDigestVerified, true);
  console.log("  [PASS] cli.ts accept-handoff on 610b5a7 shadcn-badge-demo exited 3 (blocked) with ownerHashVerified=true.");

  console.log("\nSHADCN BADGE BROWSER PROOF PASSED.");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
