/**
 * Real headless Chromium verification proof for the ACTUAL tracked `Save` button in
 * `litterthanlit/litt.md` `gallery/src/canvas/registry.tsx` (`SettingsToday` panel) @ f38ac18.
 *
 * Tests:
 *   1. Original (unpatched registry.tsx)             -> scope=failed, overall=failed (Save is still 0.97)
 *   2. Exact 610b5a7 worker-single.diff (diagnostic) -> Save=0.94, Cancel=0.97, Segmented=0.97, Device=1.0,
 *      reduced-motion=1.0, disabled & loading intact -> behavior=passed, scope=passed, visual=unverified, overall=unverified
 *   3. Broader registry.tsx edit (Save + Cancel)     -> scope=failed, overall=failed (names Cancel)
 *
 * Also confirms `cli.ts accept-handoff` on the unmodified 610b5a7 litt-md-button handoff returns `status: "blocked"` and exits 3.
 *
 * Provenance: local diagnostic Chromium runs; no visual baseline is derived from candidates.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  type LiveComponentDecision,
  sealDecision,
  sha256Hex,
  stableSerialize,
} from "../contract/decision";
import { RepositoryFixtureSchema } from "../contract/fixture";
import { type CandidateFileOverlay, computeHarnessFilesDigest } from "../src/builder";
import { verifyLiveComponentCandidate } from "../src/verifier";

const ROOT = path.resolve(__dirname, "..");
const PINNED_SHA = "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b";
const TARGET_FILE = "gallery/src/canvas/registry.tsx";

const readJson = <T,>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as T;

async function main(): Promise<void> {
  const littRepoPath = process.env.LITT_MD_REPO_PATH;
  if (!littRepoPath || !fs.existsSync(littRepoPath)) {
    throw new Error("Set LITT_MD_REPO_PATH to a clean local checkout of litterthanlit/litt.md at f38ac18.");
  }
  const littNodeModules = path.join(path.resolve(littRepoPath), "gallery/node_modules");
  const outDir = process.env.LITT_REGISTRY_OUT_DIR ? path.resolve(process.env.LITT_REGISTRY_OUT_DIR) : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const fixture = RepositoryFixtureSchema.parse(readJson("fixtures/litt-md-registry/fixture.json"));
  const harness = readJson<{ files: CandidateFileOverlay[] }>("fixtures/litt-md-registry/harness.json");
  const template = readJson<Omit<LiveComponentDecision, "approval"> & { approval: Omit<LiveComponentDecision["approval"], "approvalHash"> }>(
    "fixtures/litt-md-registry/decisions/registry-save-94.decision.json",
  );

  const fixtureDigest = sha256Hex(stableSerialize(fixture));
  const harnessDigest = computeHarnessFilesDigest(harness.files);
  assert.ok(harnessDigest);

  // No expectedRgbSha256 is manufactured from any candidate -> visual stays unverified until pre-approved!
  const decision = sealDecision({
    ...template,
    exampleState: {
      ...template.exampleState,
      fixtureDigest,
      harnessDigest,
    },
  });

  const singleDiff = fs.readFileSync(
    path.join(ROOT, "fixtures/pr186-610b5a7-negative/litt-md-button/worker-single.diff"),
    "utf8",
  );
  const bothButtonsDiff = singleDiff
    .replace(/^index .*?\n/m, "")
    .replace(
      '         <Button variant="ghost">Cancel</Button>',
      '-        <Button variant="ghost">Cancel</Button>\n+        <Button variant="ghost" className="motion-safe:enabled:not-data-loading:active:scale-[0.94]">Cancel</Button>',
    );
  assert.ok(bothButtonsDiff.includes('Cancel</Button>'));

  console.log("=== litt.md Tracked gallery/src/canvas/registry.tsx Save Proof (real Chromium) ===");
  for (const [label, diff] of [
    ["original", ""],
    ["tracked-save-only", singleDiff],
    ["save-and-cancel", bothButtonsDiff],
  ] as const) {
    const { report } = await verifyLiveComponentCandidate({
      decision,
      fixture,
      candidate: {
        label,
        baseRepoPath: path.resolve(littRepoPath),
        expectedBaseRevision: PINNED_SHA,
        harnessFiles: harness.files,
        approvedTargetFiles: [TARGET_FILE],
        sharedNodeModulesPath: littNodeModules,
        ...(diff ? { unifiedDiff: diff, expectedPatchDigest: sha256Hex(Buffer.from(diff, "utf8")) } : {}),
      },
      environment: "local",
      expectedFixtureDigest: fixtureDigest,
      expectedHarnessDigest: harnessDigest,
    });

    const saveObs = report.behavior.checks.find((c) => c.id === "save-press-94")?.observed;
    const cancelObs = report.behavior.checks.find((c) => c.id === "cancel-stays-97")?.observed;
    const segObs = report.behavior.checks.find((c) => c.id === "segmented-stays-97")?.observed;
    const devObs = report.behavior.checks.find((c) => c.id === "device-stays-1")?.observed;
    const rmObs = report.behavior.checks.find((c) => c.id === "save-reduced-motion-1")?.observed;
    console.log(
      `  [${label.padEnd(17)}] visual=${report.visual.status.padEnd(10)} behavior=${report.behavior.status.padEnd(6)} scope=${report.scope.status.padEnd(6)} overall=${report.overall.padEnd(10)} | Save=${saveObs} Cancel=${cancelObs} Seg=${segObs} Dev=${devObs} RM=${rmObs}`,
    );

    assert.equal(report.visual.status, "unverified", `${label}: missing visual baseline must stay unverified`);
    assert.equal(report.provenance.builtFromGitTree, true);
    if (label === "original") {
      assert.equal(report.scope.status, "failed");
      assert.equal(report.overall, "failed");
    } else if (label === "tracked-save-only") {
      assert.equal(report.behavior.status, "passed");
      assert.equal(report.scope.status, "passed");
      assert.equal(report.overall, "unverified");
      assert.equal(report.scope.unintendedChanges.length, 0);
    } else {
      assert.equal(report.scope.status, "failed");
      assert.equal(report.overall, "failed");
      assert.deepEqual(
        report.scope.unintendedChanges.map((u) => u.controlId),
        ["cancel"],
        "Broader registry.tsx edit must identify Cancel",
      );
    }

    if (outDir) {
      fs.writeFileSync(
        path.join(outDir, `litt-registry-${label}.report.json`),
        `${JSON.stringify(report, null, 2)}\n`,
        "utf8",
      );
    }
  }

  // Confirm positive CLI command `accept-handoff` exits 3 (blocked) on 610b5a7 litt-md-button handoff.
  const tsxBin = path.resolve(ROOT, "../../node_modules/.bin/tsx");
  const handoffRun = spawnSync(
    tsxBin,
    [
      path.join(ROOT, "cli.ts"),
      "accept-handoff",
      "--handoff-dir",
      path.join(ROOT, "fixtures/pr186-610b5a7-negative/litt-md-button"),
      "--repo",
      path.resolve(littRepoPath),
      "--fixture",
      path.join(ROOT, "fixtures/litt-md-registry/fixture.json"),
      "--harness",
      path.join(ROOT, "fixtures/litt-md-registry/harness.json"),
    ],
    { encoding: "utf8" },
  );
  const handoffJson = JSON.parse(handoffRun.stdout || "{}");
  assert.equal(handoffRun.status, 3, `accept-handoff on 610b5a7 litt-md must exit 3 (blocked), got ${handoffRun.status}`);
  assert.equal(handoffJson.status, "blocked");
  assert.equal(handoffJson.ownerHashVerified, true);
  assert.equal(handoffJson.contractDigestVerified, true);
  assert.ok(
    handoffJson.blockers.some((b: { code: string }) => b.code === "MISSING_WORKER_RESULT"),
    "Must report MISSING_WORKER_RESULT separately",
  );
  console.log("  [PASS] cli.ts accept-handoff on 610b5a7 litt-md-button exited 3 (blocked) with ownerHashVerified=true & MISSING_WORKER_RESULT.");

  console.log("\nLITT.MD REGISTRY BROWSER PROOF PASSED.");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
