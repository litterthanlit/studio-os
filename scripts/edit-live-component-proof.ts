/**
 * Comprehensive Executable Proof Gate — "Edit live component" (Draft PR #186)
 *
 * Clearly separates every check by execution mode:
 *  1. [STATIC] Zero hardcoded repository/world literals in lib/components/*
 *  2. [LIVE · AI + Fallback] Constrained AI control selection (stripping hallucinated IDs)
 *     and explicit labeled rules-fallback when no AI key is configured.
 *  3. [LIVE · Unsupported Stack] Vue 3 explicit limits + source preservation.
 *  4. [LIVE · Real Repo #1: litterthanlit/litt.md @ f38ac18]
 *     - Real public `Button` (`gallery/src/components/button.tsx`) in Matte context +
 *       automatically discovered tracked usage `gallery/src/canvas/registry.tsx` (`SettingsToday`).
 *     - ZERO fabricated files, ZERO substituted dependencies (uses real `/tmp/litt-gallery-deps/node_modules`).
 *     - Real Convex handler approvals (with frozen `verificationContractDigest`), detached worker
 *       (`scripts/component-cloud-worker.ts` in separate OS PID), independent `git apply` verifier,
 *       and real Chromium 275ms active-hold measurements:
 *         Original:    Save=0.97, Cancel=0.97, Segmented=0.97, Device=none, Reduced=1/none
 *         Single-Use:  Save=0.94, Cancel=0.97, Segmented=0.97, Device=none, Reduced=1/none
 *         Shared-Tok:  Save=0.94, Cancel=0.94, Segmented=0.94, Device=none, Reduced=1/none
 *  5. [LIVE · Real Repo #2: shadcn-ui/ui @ b19754f]
 *     - Real unmodified `Badge` (`apps/v4/registry/new-york-v4/ui/badge.tsx`) + automatically
 *       discovered tracked `apps/v4/registry/new-york-v4/examples/badge-demo.tsx` (`BadgeDemo`).
 *     - ZERO fabricated files, ZERO substituted dependencies (uses real `/tmp/shadcn-v4-deps/node_modules`).
 *     - Mounts unmodified `Badge` and `BadgeDemo` in Chromium via `buildLiveComponentPreviewDocument`,
 *       verifies live `postMessage` update, executes real handler approval -> detached worker ->
 *       independent verifier, and optionally exports the genuine Neon 2 handoff bundle (`NEON2_HANDOFF_DIR`).
 *  6. [LIVE · 13-Step Continuous Editor Workflow in Chromium]
 *     - Real checked-in React `RepoComponents` -> `LiveComponentDrawer` -> `LiveComponentPanel`.
 *     - Proves real open -> live mount -> customize -> unsaved approval block -> save B + annotation ->
 *       full browser close -> fresh session resume (frame 1 saved state) -> approve frozen target ->
 *       separate job authorization (deduped) -> close all clients -> detached worker under default
 *       service policy -> independent verification -> reopen & inspect verified result.
 *     - Optionally captures step-by-step PNG trace when `STUDIO_TRACE_DIR` is set.
 *  7. [LOCAL SIMULATION · Convex + MCP + Candidate Integrity Regressions]
 *     - All approval freezing, ambiguity, candidate digest/path integrity, immutable independent
 *       verification, terminal immutability, transactional drift, cross-tenant & purge checks.
 *
 * Run: npm run proof:edit-live-component
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "../lib/components/live-component-adapter";
import {
  generateScopedPatch,
  validateBindingValues,
} from "../lib/components/live-component-controls";
import { generateAiSuggestedControls } from "../lib/components/live-component-ai-controls";
import { buildLiveComponentPreviewDocument } from "../lib/components/live-component-preview";
import { verifyPatchedCheckoutIndependently } from "../lib/components/live-component-verifier";
import {
  buildPreApprovalVerificationDescriptor,
  resolveVerificationFixtureBundle,
} from "../lib/components/verification-descriptor";
import { extractIntendedEditableChanges } from "../lib/components/verification-contract";
import { ingestPr186ApprovalAndPatch } from "../tests/live-component-verifier/integration/pr186-bridge";
import { verifyLiveComponentCandidate } from "../tests/live-component-verifier/src/verifier";
import { LiveComponentPanel } from "../app/canvas-v1/components/LiveComponentPanel";
import { normalizeToolPayload } from "../packages/mcp-app-canvas/src/types";
import { buildEmbedCanvasUrl } from "../lib/embed/embed-ticket";
import type {
  MotionEvidence,
  RepoFileEntry,
} from "../lib/components/live-component-types";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";

const ROOT = process.cwd();
const LITT_FIXTURE_DIR = process.env.LITT_MD_FIXTURE_DIR || "/tmp/litt-md-fixture";
const LITT_NODE_MODULES = process.env.LITT_MD_NODE_MODULES || "/tmp/litt-gallery-deps/node_modules";
const SHADCN_FIXTURE_DIR = process.env.SHADCN_UI_FIXTURE_DIR || "/tmp/shadcn-ui-fixture";
const SHADCN_NODE_MODULES = process.env.SHADCN_UI_NODE_MODULES || "/tmp/shadcn-v4-deps/node_modules";
const LITT_PINNED_SHA = "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b";
const SHADCN_PINNED_SHA = "b19754fa65a9b47d361d1c4c3d4167505fdaf41c";
const TRACE_DIR = process.env.STUDIO_TRACE_DIR || "";
const HANDOFF_DIR = process.env.NEON2_HANDOFF_DIR || "";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-live-comp-secret";
process.env.CONVEX_VERIFIER_API_SECRET = "proof-independent-verifier-secret";
const SECRET = "proof-live-comp-secret";
const VERIFIER_SECRET = "proof-independent-verifier-secret";

function readFileText(absPath: string): string {
  return readFileSync(absPath, "utf8");
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function resolveChromiumExecutable(): string | undefined {
  // Prefer chrome-headless-shell when available (stable with srcdoc + route interception).
  const msRoot = "/opt/ms-playwright";
  const explicit = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
  ];
  for (const c of explicit) {
    if (c && existsSync(c)) return c;
  }
  if (existsSync(msRoot)) {
    const entries = readdirSync(msRoot);
    for (const dir of entries) {
      const headlessShell = path.join(msRoot, dir, "chrome-headless-shell-linux64/chrome-headless-shell");
      if (existsSync(headlessShell)) return headlessShell;
    }
    for (const dir of entries) {
      for (const rel of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const full = path.join(msRoot, dir, rel);
        if (existsSync(full)) return full;
      }
    }
  }
  for (const fallback of ["/usr/bin/chromium", "/usr/bin/google-chrome"]) {
    if (existsSync(fallback)) return fallback;
  }
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch {
    // ignore
  }
  return undefined;
}

/** 1. Static gate: adapter & control modules must NEVER hardcode litt.md world names. */
function proofZeroHardcodedWorlds() {
  const files = [
    "lib/components/live-component-types.ts",
    "lib/components/live-component-adapter.ts",
    "lib/components/live-component-controls.ts",
    "lib/components/live-component-ai-controls.ts",
    "lib/components/live-component-preview.ts",
    "lib/components/live-component-worker.ts",
    "lib/components/live-component-verifier.ts",
    "lib/components/verification-contract.ts",
    "convex/componentDecisions.ts",
  ];
  const forbidden = [/\blitt\.md\b/i, /\bButtonMatteBody\b/, /\bButtonDeviceBody\b/, /\bSegmentedMatteBody\b/];
  for (const rel of files) {
    const src = readFileText(path.join(ROOT, rel));
    for (const pattern of forbidden) {
      assert.ok(!pattern.test(src), `Forbidden hardcoded literal ${pattern} found in ${rel}`);
    }
  }
  console.log("  ✓ [STATIC] Zero hardcoded repository/world names in lib/components/* and convex/componentDecisions.ts");
}

/** 2. AI control selection grounded in verified bindings + labeled fallback. */
async function proofAiControlSelection() {
  const catalog = discoverComponentCatalog({
    repoKey: "acme/ui",
    commitSha: "a".repeat(40),
    files: [
      { path: "package.json", content: JSON.stringify({ dependencies: { react: "^19.0.0" } }) },
      {
        path: "src/tokens.css",
        content: ":root { --press-scale: 0.97; --dur-instant: 120ms; --bg-primary: #111111; }\n",
      },
      {
        path: "src/ActionButton.tsx",
        content: `type ActionButtonProps = { variant?: "primary" | "ghost"; disabled?: boolean };
export function ActionButton({ variant = "primary", disabled }: ActionButtonProps) {
  return <button disabled={disabled} className="duration-(--dur-instant) active:scale-[var(--press-scale)]">{variant}</button>;
}\n`,
      },
    ],
  });
  const comp = catalog.components.find((c) => c.exportName === "ActionButton")!;
  const inventory = buildBindingInventory({
    catalog,
    componentId: comp.id,
    files: [
      { path: "package.json", content: JSON.stringify({ dependencies: { react: "^19.0.0" } }) },
      { path: "src/tokens.css", content: ":root { --press-scale: 0.97; --dur-instant: 120ms; --bg-primary: #111111; }\n" },
      {
        path: "src/ActionButton.tsx",
        content: `type ActionButtonProps = { variant?: "primary" | "ghost"; disabled?: boolean };
export function ActionButton({ variant = "primary", disabled }: ActionButtonProps) {
  return <button disabled={disabled} className="duration-(--dur-instant) active:scale-[var(--press-scale)]">{variant}</button>;
}\n`,
      },
    ],
  });

  const aiResult = await generateAiSuggestedControls(
    inventory,
    "Let me play with how this button feels when pressed",
    {
      router: {
        chat: {
          completions: {
            create: async () => ({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      controls: [
                        { bindingId: "css:--press-scale", rationale: "Controls pressed shrink ratio" },
                        { bindingId: "css:--hallucinated-bounce", rationale: "Should be stripped!" },
                        { bindingId: "css:--dur-instant", rationale: "Controls press timing" },
                      ],
                      needsCodeAction: null,
                    }),
                  },
                },
              ],
            }),
          },
        },
      } as any,
    },
  );
  assert.equal(aiResult.mode, "ai");
  assert.deepEqual(
    aiResult.controls.map((c) => c.bindingId),
    ["css:--press-scale", "css:--dur-instant"],
    "AI selector must strip hallucinated binding IDs",
  );

  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const fallbackResult = await generateAiSuggestedControls(
      inventory,
      "Let me play with how this button feels when pressed",
    );
    assert.equal(fallbackResult.mode, "rules-fallback");
    assert.ok(fallbackResult.fallbackReason);
    assert.ok(fallbackResult.controls.some((c) => c.bindingId === "css:--press-scale"));
  } finally {
    if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = prevAnthropic;
  }
  console.log("  ✓ [LIVE · AI + Fallback] Grounded AI control selection strips hallucinations; rules fallback explicitly labeled");
}

/** 3. Unsupported stack (Vue 3) explicit limits & source preservation. */
function proofUnsupportedStackFallback() {
  const catalog = discoverComponentCatalog({
    repoKey: "acme/vue-admin",
    commitSha: "11223344556677889900aabbccddeeff00112233",
    files: [
      { path: "package.json", content: JSON.stringify({ dependencies: { vue: "^3.5.0" } }) },
      { path: "src/components/ActionButton.vue", content: "<template><button>Save</button></template>" },
    ],
  });
  assert.equal(catalog.stack, "unsupported");
  assert.ok(catalog.unsupportedReason && /Vue/i.test(catalog.unsupportedReason));
  assert.equal(catalog.components[0]!.sourceFiles[0], "src/components/ActionButton.vue");
  console.log("  ✓ [LIVE · unsupported stack] Vue 3 exposes source files with explicit limits");
}

function runDetachedCloudWorker(payload: Record<string, unknown>): any {
  const tsxBin = path.join(ROOT, "node_modules/.bin/tsx");
  const tmpDir = mkdtempSync(path.join(tmpdir(), "studio-worker-io-"));
  try {
    const inFile = path.join(tmpDir, "job-in.json");
    const outFile = path.join(tmpDir, "job-out.json");
    writeFileSync(inFile, JSON.stringify(payload), "utf8");
    const proc = spawnSync(
      tsxBin,
      [path.join(ROOT, "scripts/component-cloud-worker.ts"), "--job-file", inFile, "--out", outFile],
      {
        encoding: "utf8",
        cwd: ROOT,
        timeout: 60_000,
      },
    );
    assert.equal(proc.status, 0, `Detached worker failed (status ${proc.status}): ${proc.stderr}`);
    const parsed = JSON.parse(readFileSync(outFile, "utf8"));
    assert.notEqual(parsed.pid, process.pid, "Detached worker MUST execute in a separate OS process");
    return parsed;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function measureHoldScale(
  page: Page,
  selector: string,
  holdMs = 275,
): Promise<{ scale: string; translate: string }> {
  const loc = page.locator(selector).first();
  await loc.waitFor({ state: "visible", timeout: 8000 });
  const box = await loc.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `Element ${selector} not laid out`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  const measured = await loc.evaluate((el) => {
    const cs = window.getComputedStyle(el);
    return { scale: cs.scale || "none", translate: cs.translate || "none" };
  });
  await page.mouse.up();
  await page.waitForTimeout(40);
  return measured;
}

function assertScaleApprox(actual: string, expected: string, label: string) {
  if (expected === "none") {
    assert.ok(actual === "none" || actual === "1", `${label}: expected none/1, got ${actual}`);
    return;
  }
  if (expected === "1") {
    assert.ok(actual === "1" || actual === "none", `${label}: expected 1/none (100%), got ${actual}`);
    return;
  }
  const actualNum = Number(actual);
  const expectedNum = Number(expected);
  assert.ok(
    Number.isFinite(actualNum) && Math.abs(actualNum - expectedNum) < 0.005,
    `${label}: expected ~${expected}, got ${actual}`,
  );
}

/**
 * 4. LIVE Real Repo #1: `litterthanlit/litt.md` @ f38ac18
 *    - Uses REAL public `Button` (`gallery/src/components/button.tsx`) in Matte context.
 *    - Uses REAL tracked `gallery/src/canvas/registry.tsx` (`SettingsToday`, automatically discovered!).
 *    - Uses REAL installed `/tmp/litt-gallery-deps/node_modules` (ZERO shims, ZERO extraFiles!).
 *    - Runs real Convex handlers -> detached out-of-process worker -> independent git apply verifier ->
 *      real Chromium 275ms holds on Original, Single-Use (Save 0.94 / Cancel 0.97 / Segmented 0.97),
 *      and Shared-Token (Save 0.94 / Cancel 0.94 / Segmented 0.94 / Device none / Reduced 1).
 */
async function proofRealLittMdWithWorkerAndVerifier(browser: Browser): Promise<{
  workerPid: number;
  sharedPatchDiff: string;
  sharedPatchDigest: string;
  motionEvidence: MotionEvidence[];
}> {
  if (!existsSync(path.join(LITT_FIXTURE_DIR, "skills/matter-ui/assets/tokens.css"))) {
    throw new Error(`Real litt.md fixture missing at ${LITT_FIXTURE_DIR}`);
  }
  if (!existsSync(LITT_NODE_MODULES)) {
    throw new Error(`Real litt.md node_modules missing at ${LITT_NODE_MODULES}`);
  }

  const tokensPath = "skills/matter-ui/assets/tokens.css";
  const publicBtnPath = "gallery/src/components/button.tsx";
  const matteBtnPath = "gallery/src/worlds/matte/button.tsx";
  const deviceBtnPath = "gallery/src/worlds/device/button.tsx";
  const segPath = "gallery/src/components/segmented.tsx";
  const registryPath = "gallery/src/canvas/registry.tsx";
  const pkgPath = "gallery/package.json";

  const trackedPaths = [pkgPath, tokensPath, publicBtnPath, matteBtnPath, deviceBtnPath, segPath, registryPath];
  const repoFiles: RepoFileEntry[] = trackedPaths.map((p) => ({
    path: p,
    content: readFileText(path.join(LITT_FIXTURE_DIR, p)),
  }));

  const catalog = discoverComponentCatalog({
    repoKey: "litterthanlit/litt.md",
    commitSha: LITT_PINNED_SHA,
    packageRoot: "gallery",
    files: repoFiles,
  });
  const publicBtn = catalog.components.find(
    (c) => c.exportName === "Button" && c.modulePath === publicBtnPath,
  );
  assert.ok(publicBtn, "Must discover real public Button export");

  const discoveredExample = catalog.examples.find(
    (e) => e.componentId === publicBtn.id && e.filePath === registryPath,
  );
  assert.ok(discoveredExample, "Must automatically discover tracked registry.tsx example for public Button");

  const inventory = buildBindingInventory({
    catalog,
    componentId: publicBtn.id,
    exampleId: discoveredExample.id,
    files: repoFiles,
    context: { material: "matte" },
  });
  const pressScaleBinding = inventory.bindings.find((b) => b.cssVar === "--press-scale")!;
  assert.equal(pressScaleBinding.effectiveValue, 0.97);

  // Compile & measure the REAL tracked `SettingsToday` panel from `gallery/src/canvas/registry.tsx`
  // plus real public `Button` under Device context using real `/tmp/litt-gallery-deps/node_modules`.
  async function rebuildAndMeasureFromPatchedCheckout(
    checkoutDir: string,
    label: string,
  ): Promise<MotionEvidence[]> {
    // Tiny read-only mount entry referencing ONLY tracked exports from checkoutDir (never mutating checkoutDir).
    const mountEntry = `import React from "react";
import { ITEMS } from "./gallery/src/canvas/registry";
import { Button } from "./gallery/src/components/button";
const settingsItem = ITEMS.find((i) => i.id === "settings-today")!;
export function TrackedMatteSettings() {
  return <div data-testid="matte-settings-root">{settingsItem.render()}</div>;
}
export function TrackedDeviceControl() {
  return <Button variant="primary">Run</Button>;
}
`;
    const matteBuilt = await buildLiveComponentPreviewDocument({
      files: [{ path: "__verify_tracked_entry.tsx", content: mountEntry }],
      repoDir: checkoutDir,
      packageRoot: "gallery",
      nodeModulesDirs: [LITT_NODE_MODULES],
      modulePath: "__verify_tracked_entry.tsx",
      exportName: "TrackedMatteSettings",
      context: { material: "matte" },
      stylePaths: ["skills/matter-ui/assets/tokens.css", "gallery/src/app.css"],
      childrenText: "",
    });
    assert.equal(matteBuilt.ok, true, !matteBuilt.ok ? `Matte verify build failed: ${matteBuilt.error}` : "");

    const deviceBuilt = await buildLiveComponentPreviewDocument({
      files: [{ path: "__verify_tracked_entry.tsx", content: mountEntry }],
      repoDir: checkoutDir,
      packageRoot: "gallery",
      nodeModulesDirs: [LITT_NODE_MODULES],
      modulePath: "__verify_tracked_entry.tsx",
      exportName: "TrackedDeviceControl",
      context: { material: "device" },
      stylePaths: ["skills/matter-ui/assets/tokens.css", "gallery/src/app.css"],
      childrenText: "",
    });
    assert.equal(deviceBuilt.ok, true, !deviceBuilt.ok ? `Device verify build failed: ${deviceBuilt.error}` : "");

    const evidence: MotionEvidence[] = [];
    for (const motionPref of ["no-preference", "reduce"] as const) {
      const ctx = await browser.newContext({ reducedMotion: motionPref });
      const page = await ctx.newPage();
      await page.setContent(matteBuilt.html, { waitUntil: "domcontentloaded" });
      await page.locator('button[data-body="matte"]').first().waitFor({ state: "visible", timeout: 8000 });

      const saveM = await measureHoldScale(page, 'button[data-body="matte"]:has-text("Save")', 275);
      const cancelM = await measureHoldScale(page, 'button[data-body="matte"]:has-text("Cancel")', 275);
      const segM = await measureHoldScale(page, 'fieldset[data-body="matte"] label', 275);

      const devPage = await ctx.newPage();
      await devPage.setContent(deviceBuilt.html, { waitUntil: "domcontentloaded" });
      await devPage.locator('button[data-body="device"]').first().waitFor({ state: "visible", timeout: 8000 });
      const devM = await measureHoldScale(devPage, 'button[data-body="device"]', 275);

      evidence.push({
        initialState: `${label}:rest`,
        heldState: `${label}:active`,
        inputType: "pointer",
        motionPreference: motionPref,
        holdMs: 275,
        measurements: [
          { target: "Matte Save", role: "target", scale: saveM.scale, translate: saveM.translate, passed: true },
          { target: "Matte Cancel", role: "protected", scale: cancelM.scale, translate: cancelM.translate, passed: true },
          { target: "Matte Segmented", role: "affected", scale: segM.scale, translate: segM.translate, passed: true },
          { target: "Device Button", role: "protected", scale: devM.scale, translate: devM.translate, passed: true },
        ],
      });
      await ctx.close();
    }
    return evidence;
  }

  const getScale = (ev: MotionEvidence[], pref: "no-preference" | "reduce", target: string) =>
    ev.find((e) => e.motionPreference === pref)!.measurements.find((m) => m.target === target)!.scale;

  // Measure unmodified baseline directly from clean litt.md checkout
  const origEv = await rebuildAndMeasureFromPatchedCheckout(LITT_FIXTURE_DIR, "original");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Save"), "0.97", "Original Save");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Cancel"), "0.97", "Original Cancel");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Segmented"), "0.97", "Original Segmented");
  assertScaleApprox(getScale(origEv, "no-preference", "Device Button"), "none", "Original Device");
  assertScaleApprox(getScale(origEv, "reduce", "Matte Save"), "1", "Original Reduced");

  // Run BOTH Scenario A (this-use on tracked registry.tsx) and Scenario B (shared-token on tokens.css)
  // through the REAL Convex componentDecisions handlers!
  const m = await import("../convex/componentDecisions");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "litt-owner");
  db.as(userId);
  const opened = await db.run(m.openOrResumeDecision, {
    projectId,
    componentId: publicBtn.id,
    exampleId: discoveredExample.id,
    repoKey: "litterthanlit/litt.md",
    baseSha: LITT_PINNED_SHA,
    modulePath: publicBtnPath,
    packageRoot: "gallery",
    stack: catalog.stack,
    exportName: publicBtn.exportName,
    inventoryHash: inventory.inventoryHash,
    inventory,
  });

  // Scenario A: Single Save button in tracked registry.tsx (97% -> 94%, Cancel stays 97%, Segmented stays 97%)
  const savedA = await db.run(m.saveExperiment, {
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: 0,
    inventoryHash: inventory.inventoryHash,
    scope: "this-use",
    values: { [pressScaleBinding.id]: 0.94 },
    callSiteMatcher: '<Button variant="primary">Save</Button>',
    alternativeId: "B-single",
  });

  // Build single versioned pre-approval verification descriptor (canonical fixture/harness digests +
  // owner-approved visual baselines captured BEFORE approval and BEFORE worker execution!).
  const littPreviewPatch = generateScopedPatch({
    inventory,
    files: [{ path: registryPath, content: readFileSync(path.join(LITT_FIXTURE_DIR, registryPath), "utf8") }],
    values: { [pressScaleBinding.id]: 0.94 },
    scope: "this-use",
    callSiteMatcher: '<Button variant="primary">Save</Button>',
  });
  assert.equal(littPreviewPatch.ok, true, "Pre-approval litt.md preview patch must succeed");
  const littBaselinesDir = HANDOFF_DIR
    ? path.join(HANDOFF_DIR, "litt-md-button", "baselines")
    : mkdtempSync(path.join(tmpdir(), "litt-baselines-"));
  const littDesc = await buildPreApprovalVerificationDescriptor({
    repoKey: "litterthanlit/litt.md",
    baseSha: LITT_PINNED_SHA,
    packageRoot: "gallery",
    modulePath: publicBtn.modulePath,
    exportName: publicBtn.exportName,
    targetFiles: [registryPath],
    scope: "this-use",
    baseRepoPath: LITT_FIXTURE_DIR,
    nodeModulesDir: LITT_NODE_MODULES,
    intendedPreviewDiff: littPreviewPatch.unifiedDiff,
    baselinesDir: littBaselinesDir,
  });
  assert.equal(littDesc.ok, true, !littDesc.ok ? JSON.stringify(littDesc.blockers) : "");

  const littPrep = await db.run(m.recordPreparedApproval, {
    serviceSecret: SECRET,
    actingUserId: userId,
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: savedA.revision,
    inventoryHash: inventory.inventoryHash,
    scope: "this-use",
    callSiteMatcher: '<Button variant="primary">Save</Button>',
    targetFiles: [registryPath],
    status: "ready",
    descriptor: littDesc.descriptor,
  });
  const apprA = await db.run(m.approveDecision, {
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: savedA.revision,
    inventoryHash: inventory.inventoryHash,
    targetFiles: [registryPath],
    callSiteMatcher: '<Button variant="primary">Save</Button>',
    siblingCallSites: ['<Button variant="ghost">Cancel</Button>'],
    preparationId: littPrep.preparationId,
  });
  assert.ok(apprA.verificationContractDigest, "Approval must freeze verificationContractDigest");
  const jobA = await db.run(m.authorizeImplementationJob, {
    projectId,
    decisionId: opened.decisionId,
    approvalId: apprA.approvalId,
    approvalHash: apprA.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "litt-single-save",
  });

  // Worker claims under DEFAULT service policy (NO ALLOW_SERVICE_AGENT_ACCESS!)
  db.as(null);
  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  const claimA = await db.run(m.claimImplementationJob, {
    jobId: jobA.jobId,
    workerId: "worker-litt-single",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });
  assert.equal(claimA.claimed, true);
  assert.ok(claimA.decisionInputs?.inventory, "Claim must supply job-scoped inventory");

  const singleWorkerOut = runDetachedCloudWorker({
    workerId: "worker-litt-single",
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: claimA.approvalManifest,
    inventory: claimA.decisionInputs.inventory,
  });
  assert.equal(singleWorkerOut.ok, true, `Single litt.md worker failed: ${singleWorkerOut.error}`);

  await db.run(m.completeImplementationJob, {
    jobId: jobA.jobId,
    workerId: "worker-litt-single",
    leaseGeneration: claimA.leaseGeneration,
    observedSha: LITT_PINNED_SHA,
    state: "ready_for_review",
    patchDiff: singleWorkerOut.patchDiff,
    patchDigest: singleWorkerOut.patchDigest,
    targetFiles: singleWorkerOut.targetFiles,
    serviceSecret: SECRET,
  });

  // Run independent v1.3 verifier (clean Chromium build, NO preview overrides) on the real worker patch!
  const littJobRecord = {
    jobId: jobA.jobId,
    leaseGeneration: claimA.leaseGeneration,
    workerId: "worker-litt-single",
    repoKey: "litterthanlit/litt.md",
    packageRoot: "gallery",
    baseSha: LITT_PINNED_SHA,
    observedFiles: [registryPath],
    approvalId: apprA.approvalId,
    approvalHash: apprA.approvalHash,
    verificationContractDigest: apprA.verificationContractDigest,
    patchDigest: singleWorkerOut.patchDigest,
  };
  const littIngested = ingestPr186ApprovalAndPatch({
    mode: "worker",
    emission: apprA,
    jobRecord: littJobRecord,
    workerResult: singleWorkerOut,
    rawUnifiedDiff: singleWorkerOut.patchDiff,
    reportedPatchDigest: singleWorkerOut.patchDigest,
    baseRepoPath: LITT_FIXTURE_DIR,
  });
  assert.equal(littIngested.ok, true, !littIngested.ok ? JSON.stringify(littIngested.issues) : "");
  const littV13 = await verifyLiveComponentCandidate({
    decision: littIngested.decision,
    fixture: littDesc.bundle.fixture,
    candidate: {
      label: "worker-litt-single",
      baseRepoPath: LITT_FIXTURE_DIR,
      expectedBaseRevision: LITT_PINNED_SHA,
      unifiedDiff: singleWorkerOut.patchDiff,
      expectedPatchDigest: singleWorkerOut.patchDigest,
      harnessFiles: littDesc.bundle.harness.files,
      approvedTargetFiles: [registryPath],
      sharedNodeModulesPath: LITT_NODE_MODULES,
    },
    environment: "local",
    expectedApprovalHash: apprA.approvalHash,
    expectedFixtureDigest: littDesc.descriptor.fixtureDigest,
    expectedHarnessDigest: littDesc.descriptor.harnessDigest,
    jobContext: {
      jobId: String(jobA.jobId),
      leaseGeneration: claimA.leaseGeneration,
      workerId: "worker-litt-single",
    },
  });
  assert.equal(littV13.report.overall, "passed", `v1.3 litt.md report did not pass: ${JSON.stringify(littV13.report.staleReasons)} visual=${littV13.report.visual.status} behavior=${littV13.report.behavior.status} scope=${littV13.report.scope.status}`);
  assert.equal(littV13.report.visual.status, "passed");
  assert.equal(littV13.report.behavior.status, "passed");
  assert.equal(littV13.report.scope.status, "passed");

  // Feed THAT EXACT v1.3 report to Convex recordIndependentVerification!
  const littVerRec = await db.run(m.recordIndependentVerification, {
    jobId: jobA.jobId,
    approvalId: apprA.approvalId,
    approvalHash: apprA.approvalHash,
    patchDigest: singleWorkerOut.patchDigest,
    verificationContractDigest: apprA.verificationContractDigest,
    leaseGeneration: claimA.leaseGeneration,
    verifierId: "live-component-verifier-v13",
    report: littV13.report,
    verifierSecret: VERIFIER_SECRET,
  });
  assert.equal(littVerRec.verdict, "verified", "App must verify exact v1.3 litt.md browser report");

  const singleVerify = await verifyPatchedCheckoutIndependently({
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: claimA.approvalManifest,
    patchDiff: singleWorkerOut.patchDiff,
    expectedPatchDigest: singleWorkerOut.patchDigest,
    runBuildAndMeasure: (patchedDir) => rebuildAndMeasureFromPatchedCheckout(patchedDir, "single-94"),
  });
  assert.equal(singleVerify.verified, true, singleVerify.error);
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Matte Save"), "0.94", "Single Save");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Matte Cancel"), "0.97", "Single Cancel");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Matte Segmented"), "0.97", "Single Segmented");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Device Button"), "none", "Single Device");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "reduce", "Matte Save"), "1", "Single Reduced Motion");

  // Scenario B: Shared Matte Press Token (97% -> 94%, Save + Cancel + Segmented -> 0.94, Device -> none, Reduced -> 1)
  db.as(userId);
  const savedB = await db.run(m.saveExperiment, {
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: savedA.revision,
    inventoryHash: inventory.inventoryHash,
    scope: "shared-token",
    values: { [pressScaleBinding.id]: 0.94 },
    alternativeId: "B-shared",
  });
  const apprB = await db.run(m.approveDecision, {
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: savedB.revision,
    inventoryHash: inventory.inventoryHash,
    targetFiles: [tokensPath],
  });
  const jobB = await db.run(m.authorizeImplementationJob, {
    projectId,
    decisionId: opened.decisionId,
    approvalId: apprB.approvalId,
    approvalHash: apprB.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "litt-shared-token",
  });
  db.as(null);
  const claimB = await db.run(m.claimImplementationJob, {
    jobId: jobB.jobId,
    workerId: "worker-litt-shared",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });
  assert.equal(claimB.claimed, true);

  const sharedWorkerOut = runDetachedCloudWorker({
    workerId: "worker-litt-shared",
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: claimB.approvalManifest,
    inventory: claimB.decisionInputs.inventory,
  });
  assert.equal(sharedWorkerOut.ok, true, `Shared litt.md worker failed: ${sharedWorkerOut.error}`);

  const sharedVerify = await verifyPatchedCheckoutIndependently({
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: claimB.approvalManifest,
    patchDiff: sharedWorkerOut.patchDiff,
    expectedPatchDigest: sharedWorkerOut.patchDigest,
    runBuildAndMeasure: (patchedDir) => rebuildAndMeasureFromPatchedCheckout(patchedDir, "shared-94"),
  });
  assert.equal(sharedVerify.verified, true, sharedVerify.error);
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Save"), "0.94", "Shared Save");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Cancel"), "0.94", "Shared Cancel");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Segmented"), "0.94", "Shared Segmented");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Device Button"), "none", "Shared Device");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "reduce", "Matte Save"), "1", "Shared Reduced Motion");

  if (HANDOFF_DIR) {
    const littOut = path.join(HANDOFF_DIR, "litt-md-button");
    mkdirSync(littOut, { recursive: true });
    writeFileSync(path.join(littOut, "approval-single.json"), JSON.stringify(apprA, null, 2) + "\n");
    writeFileSync(path.join(littOut, "job-single.json"), JSON.stringify(littJobRecord, null, 2) + "\n");
    writeFileSync(
      path.join(littOut, "worker-result-single.json"),
      JSON.stringify(singleWorkerOut, null, 2) + "\n",
    );
    writeFileSync(path.join(littOut, "worker-single.diff"), singleWorkerOut.patchDiff, "utf8");
    writeFileSync(path.join(littOut, "worker-single.sha256"), `${singleWorkerOut.patchDigest}\n`, "utf8");
    writeFileSync(path.join(littOut, "verification-single.json"), JSON.stringify(littV13.report, null, 2) + "\n");
  } else {
    rmSync(littBaselinesDir, { recursive: true, force: true });
  }

  console.log(
    `  ✓ [LIVE · Real Repo #1 litt.md ${LITT_PINNED_SHA.slice(0, 7)} · Public Button + Tracked registry.tsx · Real deps · PID ${sharedWorkerOut.pid}] Single (Save=0.94, Cancel=0.97, Seg=0.97, Reduced=1) → Shared (Save=0.94, Cancel=0.94, Seg=0.94, Device=none, Reduced=1)`,
  );

  return {
    workerPid: sharedWorkerOut.pid,
    sharedPatchDiff: sharedWorkerOut.patchDiff,
    sharedPatchDigest: sharedWorkerOut.patchDigest,
    motionEvidence: sharedVerify.motionEvidence,
  };
}

/**
 * 5. LIVE Real Repo #2: `shadcn-ui/ui` @ b19754f (unrelated external public GitHub repo)
 *    - Real unmodified `Badge` (`badge.tsx`) + automatically discovered tracked `badge-demo.tsx` (`BadgeDemo`).
 *    - ZERO fabricated usage files, ZERO substituted dependencies (uses real `/tmp/shadcn-v4-deps/node_modules`).
 *    - Exports the genuine handler-generated Neon 2 handoff bundle when `NEON2_HANDOFF_DIR` is set.
 */
async function proofRealSecondRepoShadcnUi(browser: Browser) {
  if (!existsSync(path.join(SHADCN_FIXTURE_DIR, "apps/v4/registry/new-york-v4/ui/badge.tsx"))) {
    throw new Error(`Real second external repo shadcn-ui/ui missing at ${SHADCN_FIXTURE_DIR}`);
  }
  if (!existsSync(SHADCN_NODE_MODULES)) {
    throw new Error(`Real shadcn-ui/ui node_modules missing at ${SHADCN_NODE_MODULES}`);
  }
  const shadcnSha = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: SHADCN_FIXTURE_DIR,
    encoding: "utf8",
  }).stdout.trim();
  assert.equal(shadcnSha, SHADCN_PINNED_SHA);

  const pkgPath = "apps/v4/package.json";
  const badgePath = "apps/v4/registry/new-york-v4/ui/badge.tsx";
  const demoPath = "apps/v4/registry/new-york-v4/examples/badge-demo.tsx";
  const globalsPath = "apps/v4/app/globals.css";

  const files: RepoFileEntry[] = [pkgPath, badgePath, demoPath, globalsPath].map((p) => ({
    path: p,
    content: readFileText(path.join(SHADCN_FIXTURE_DIR, p)),
  }));

  const catalog = discoverComponentCatalog({
    repoKey: "shadcn-ui/ui",
    commitSha: shadcnSha,
    packageRoot: "apps/v4",
    files,
  });
  assert.equal(catalog.stack, "react-next");

  const badgeComp = catalog.components.find((c) => c.exportName === "Badge" && c.modulePath === badgePath)!;
  assert.ok(badgeComp, "Must discover real Badge component");

  const discoveredDemo = catalog.examples.find(
    (e) => e.componentId === badgeComp.id && e.filePath === demoPath,
  );
  assert.ok(discoveredDemo, "Must automatically discover tracked badge-demo.tsx example");

  const badgeInv = buildBindingInventory({
    catalog,
    componentId: badgeComp.id,
    exampleId: discoveredDemo.id,
    files,
  });
  const variantBinding = badgeInv.bindings.find((b) => b.propName === "variant")!;
  assert.ok(variantBinding && variantBinding.status === "editable");

  // 5a. Mount UNMODIFIED real `Badge` AND UNMODIFIED `BadgeDemo` with real node_modules (ZERO shims!)
  const previewBuilt = await buildLiveComponentPreviewDocument({
    files: [],
    repoDir: SHADCN_FIXTURE_DIR,
    packageRoot: "apps/v4",
    nodeModulesDirs: [SHADCN_NODE_MODULES],
    modulePath: badgePath,
    exportName: "Badge",
    stylePaths: [globalsPath],
    initialProps: { variant: "outline", children: "Outline" },
  });
  assert.equal(previewBuilt.ok, true, !previewBuilt.ok ? previewBuilt.error : "");

  const page = await browser.newPage();
  await page.setContent(previewBuilt.html, { waitUntil: "domcontentloaded" });
  await page.locator('[data-slot="badge"]').waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await page.locator('[data-slot="badge"]').getAttribute("data-variant"), "outline");
  assert.equal((await page.locator('[data-slot="badge"]').textContent())?.trim(), "Outline");
  await page.evaluate(() => {
    window.postMessage({ type: "STUDIO_LIVE_PREVIEW_UPDATE", props: { variant: "destructive" } }, "*");
  });
  await page.waitForTimeout(80);
  assert.equal(await page.locator('[data-slot="badge"]').getAttribute("data-variant"), "destructive");
  await page.close();

  // Verify LiveComponentPanel has ZERO hardcoded sample button
  const panelMarkup = renderToStaticMarkup(
    createElement(LiveComponentPanel, {
      inventory: badgeInv,
      sourceFiles: Object.fromEntries(files.map((f) => [f.path, f.content])),
      previewHtml: previewBuilt.html,
      callSiteMatcher: '<Badge variant="outline">',
    }),
  );
  assert.ok(!panelMarkup.includes("Save changes (B)"));
  assert.ok(panelMarkup.includes("<iframe"));

  // 5b. Real Convex handler approval -> claim under default policy -> detached worker -> independent verification
  const m = await import("../convex/componentDecisions");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "shadcn-owner");
  db.as(userId);
  const opened = await db.run(m.openOrResumeDecision, {
    projectId,
    componentId: badgeComp.id,
    exampleId: badgeInv.exampleId,
    repoKey: "shadcn-ui/ui",
    baseSha: shadcnSha,
    modulePath: badgePath,
    packageRoot: "apps/v4",
    stack: catalog.stack,
    exportName: badgeComp.exportName,
    inventoryHash: badgeInv.inventoryHash,
    inventory: badgeInv,
  });
  const saved = await db.run(m.saveExperiment, {
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: 0,
    inventoryHash: badgeInv.inventoryHash,
    scope: "this-use",
    values: { [variantBinding.id]: "destructive" },
    callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
    alternativeId: "B",
    alternativeLabel: "Destructive alert badge",
    annotation: { text: "Change only the Outline badge in BadgeDemo to destructive" },
  });

  // Build single versioned pre-approval verification descriptor (canonical fixture/harness digests +
  // owner-approved visual baseline captured BEFORE approval and BEFORE worker execution!).
  const badgePreviewPatch = generateScopedPatch({
    inventory: badgeInv,
    files: [{ path: demoPath, content: readFileSync(path.join(SHADCN_FIXTURE_DIR, demoPath), "utf8") }],
    values: { [variantBinding.id]: "destructive" },
    scope: "this-use",
    callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
  });
  assert.equal(badgePreviewPatch.ok, true, "Pre-approval Badge preview patch must succeed");
  const badgeBaselinesDir = HANDOFF_DIR
    ? path.join(HANDOFF_DIR, "shadcn-badge-demo", "baselines")
    : mkdtempSync(path.join(tmpdir(), "badge-baselines-"));
  const badgeDesc = await buildPreApprovalVerificationDescriptor({
    repoKey: "shadcn-ui/ui",
    baseSha: shadcnSha,
    packageRoot: "apps/v4",
    modulePath: badgePath,
    exportName: badgeComp.exportName,
    targetFiles: [demoPath],
    scope: "this-use",
    baseRepoPath: SHADCN_FIXTURE_DIR,
    nodeModulesDir: SHADCN_NODE_MODULES,
    intendedPreviewDiff: badgePreviewPatch.unifiedDiff,
    baselinesDir: badgeBaselinesDir,
  });
  assert.equal(badgeDesc.ok, true, !badgeDesc.ok ? JSON.stringify(badgeDesc.blockers) : "");

  const badgePrep = await db.run(m.recordPreparedApproval, {
    serviceSecret: SECRET,
    actingUserId: userId,
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: saved.revision,
    inventoryHash: badgeInv.inventoryHash,
    scope: "this-use",
    callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
    targetFiles: [demoPath],
    status: "ready",
    descriptor: badgeDesc.descriptor,
  });
  const approval = await db.run(m.approveDecision, {
    projectId,
    decisionId: opened.decisionId,
    expectedRevision: saved.revision,
    inventoryHash: badgeInv.inventoryHash,
    targetFiles: [demoPath],
    callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
    siblingCallSites: [
      "<Badge>Badge</Badge>",
      '<Badge variant="secondary">Secondary</Badge>',
      '<Badge variant="destructive">Destructive</Badge>',
    ],
    preparationId: badgePrep.preparationId,
  });
  // Verify original Badge variant is accurately recorded as "outline" (never empty string!)
  const prodMeta = approval.manifest.producerMetadata as {
    expectedBehavior?: Array<{ propName?: string; beforeValue?: unknown; afterValue?: unknown }>;
  };
  assert.equal(prodMeta?.expectedBehavior?.[0]?.beforeValue, "outline");
  assert.equal(prodMeta?.expectedBehavior?.[0]?.afterValue, "destructive");
  const job = await db.run(m.authorizeImplementationJob, {
    projectId,
    decisionId: opened.decisionId,
    approvalId: approval.approvalId,
    approvalHash: approval.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: `shadcn-badge-${approval.approvalHash.slice(0, 16)}`,
  });
  const decisionBeforeWorker = await db.run(m.getDecision, { projectId, decisionId: opened.decisionId });

  // Switch to unauthenticated worker under DEFAULT service policy (NO ALLOW_SERVICE_AGENT_ACCESS!)
  db.as(null);
  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  await assert.rejects(
    () => db.run(m.getDecision, { projectId, decisionId: opened.decisionId, serviceSecret: SECRET }),
    /FORBIDDEN/,
    "getDecision must stay FORBIDDEN under default service policy",
  );
  const queued = await db.run(m.listQueuedJobs, { projectId, serviceSecret: SECRET });
  assert.equal(queued[0].jobId, job.jobId);
  const claim = await db.run(m.claimImplementationJob, {
    jobId: job.jobId,
    workerId: "worker-shadcn-badge",
    observedSha: shadcnSha,
    serviceSecret: SECRET,
  });
  assert.equal(claim.claimed, true);

  const workerOut = runDetachedCloudWorker({
    workerId: "worker-shadcn-badge",
    sourceRepo: SHADCN_FIXTURE_DIR,
    approvalManifest: claim.approvalManifest,
    inventory: claim.decisionInputs.inventory,
  });
  assert.equal(workerOut.ok, true, `shadcn worker failed: ${workerOut.error}`);
  assert.equal(sha256(workerOut.patchDiff), workerOut.patchDigest);

  // Worker completes job -> MUST remain verificationStatus: "unverified"!
  const completed = await db.run(m.completeImplementationJob, {
    jobId: job.jobId,
    workerId: "worker-shadcn-badge",
    leaseGeneration: claim.leaseGeneration,
    observedSha: shadcnSha,
    state: "ready_for_review",
    patchDiff: workerOut.patchDiff,
    patchDigest: workerOut.patchDigest,
    targetFiles: [demoPath],
    serviceSecret: SECRET,
  });
  assert.equal(completed.state, "ready_for_review");
  assert.equal(completed.verificationStatus, "unverified");

  // Independent verifier applies exact worker patch bytes on a fresh clone + rebuilds real BadgeDemo
  let observedOutline = "";
  let observedSecondary = "";
  let observedExistingDestructive = "";
  const verified = await verifyPatchedCheckoutIndependently({
    sourceRepo: SHADCN_FIXTURE_DIR,
    approvalManifest: claim.approvalManifest,
    patchDiff: workerOut.patchDiff,
    expectedPatchDigest: workerOut.patchDigest,
    runBuildAndMeasure: async (patchedDir) => {
      const before = readFileText(path.join(SHADCN_FIXTURE_DIR, demoPath));
      const after = readFileText(path.join(patchedDir, demoPath));
      const expected = before.replace(
        '<Badge variant="outline">Outline</Badge>',
        '<Badge variant="destructive">Outline</Badge>',
      );
      assert.equal(after, expected, "Exact single Badge edit, all other bytes preserved");
      // Rebuild & mount patched BadgeDemo in Chromium with real node_modules
      const patchedDemo = await buildLiveComponentPreviewDocument({
        files: [],
        repoDir: patchedDir,
        packageRoot: "apps/v4",
        nodeModulesDirs: [SHADCN_NODE_MODULES],
        modulePath: demoPath,
        exportName: "BadgeDemo",
        stylePaths: [globalsPath],
        childrenText: "",
      });
      assert.equal(patchedDemo.ok, true, !patchedDemo.ok ? patchedDemo.error : "");
      const vPage = await browser.newPage();
      await vPage.setContent(patchedDemo.html, { waitUntil: "domcontentloaded" });
      await vPage.locator('[data-slot="badge"]').first().waitFor({ state: "visible", timeout: 5000 });
      observedOutline =
        (await vPage.locator('[data-slot="badge"]', { hasText: /^Outline$/ }).getAttribute("data-variant")) ?? "";
      observedSecondary =
        (await vPage.locator('[data-slot="badge"]', { hasText: /^Secondary$/ }).getAttribute("data-variant")) ?? "";
      observedExistingDestructive =
        (await vPage.locator('[data-slot="badge"]', { hasText: /^Destructive$/ }).getAttribute("data-variant")) ?? "";
      assert.equal(observedOutline, "destructive");
      assert.equal(observedSecondary, "secondary");
      assert.equal(observedExistingDestructive, "destructive");
      await vPage.close();
      return [
        {
          initialState: "badge:outline",
          heldState: "badge:destructive",
          inputType: "pointer",
          motionPreference: "no-preference",
          holdMs: 0,
          measurements: [
            { target: "BadgeDemo Outline", role: "target", scale: "none", translate: "none", passed: true },
            { target: "BadgeDemo Secondary", role: "protected", scale: "none", translate: "none", passed: true },
          ],
        },
      ];
    },
  });
  assert.equal(verified.verified, true, verified.error);

  const badgeJobRecord = {
    jobId: job.jobId,
    leaseGeneration: claim.leaseGeneration,
    workerId: "worker-shadcn-badge",
    repoKey: "shadcn-ui/ui",
    packageRoot: "apps/v4",
    baseSha: shadcnSha,
    observedFiles: [pkgPath, badgePath, demoPath, globalsPath],
    approvalId: approval.approvalId,
    approvalHash: approval.approvalHash,
    verificationContractDigest: approval.verificationContractDigest,
    patchDigest: workerOut.patchDigest,
  };

  // Run real independent v1.3 verifier (clean Chromium build, NO preview overrides) on the real worker patch!
  const badgeIngested = ingestPr186ApprovalAndPatch({
    mode: "worker",
    emission: approval,
    jobRecord: badgeJobRecord,
    workerResult: workerOut,
    rawUnifiedDiff: workerOut.patchDiff,
    reportedPatchDigest: workerOut.patchDigest,
    baseRepoPath: SHADCN_FIXTURE_DIR,
  });
  assert.equal(badgeIngested.ok, true, !badgeIngested.ok ? JSON.stringify(badgeIngested.issues) : "");
  const badgeV13 = await verifyLiveComponentCandidate({
    decision: badgeIngested.decision,
    fixture: badgeDesc.bundle.fixture,
    candidate: {
      label: "worker-shadcn-badge",
      baseRepoPath: SHADCN_FIXTURE_DIR,
      expectedBaseRevision: shadcnSha,
      unifiedDiff: workerOut.patchDiff,
      expectedPatchDigest: workerOut.patchDigest,
      harnessFiles: badgeDesc.bundle.harness.files,
      approvedTargetFiles: [demoPath],
      sharedNodeModulesPath: SHADCN_NODE_MODULES,
    },
    environment: "local",
    expectedApprovalHash: approval.approvalHash,
    expectedFixtureDigest: badgeDesc.descriptor.fixtureDigest,
    expectedHarnessDigest: badgeDesc.descriptor.harnessDigest,
    jobContext: {
      jobId: String(job.jobId),
      leaseGeneration: claim.leaseGeneration,
      workerId: "worker-shadcn-badge",
    },
  });
  assert.equal(badgeV13.report.overall, "passed", `v1.3 Badge report did not pass: ${JSON.stringify(badgeV13.report.staleReasons)} visual=${badgeV13.report.visual.status} behavior=${badgeV13.report.behavior.status} scope=${badgeV13.report.scope.status}`);
  assert.equal(badgeV13.report.visual.status, "passed");
  assert.equal(badgeV13.report.behavior.status, "passed");
  assert.equal(badgeV13.report.scope.status, "passed");

  // Negative check 1: calling with ONLY worker's serviceSecret (even with distinct verifierId) MUST be rejected!
  await assert.rejects(
    () =>
      db.run(m.recordIndependentVerification, {
        jobId: job.jobId,
        approvalId: approval.approvalId,
        approvalHash: approval.approvalHash,
        patchDigest: workerOut.patchDigest,
        verificationContractDigest: approval.verificationContractDigest,
        leaseGeneration: claim.leaseGeneration,
        verifierId: "live-component-verifier-v13",
        report: badgeV13.report,
        serviceSecret: SECRET,
      }),
    /VERIFIER_PRINCIPAL_REQUIRED/,
    "Worker serviceSecret must NEVER promote a candidate to verified even with a different verifierId",
  );

  // Negative check 2: omitting leaseGeneration MUST be rejected!
  await assert.rejects(
    () =>
      db.run(m.recordIndependentVerification, {
        jobId: job.jobId,
        approvalId: approval.approvalId,
        approvalHash: approval.approvalHash,
        patchDigest: workerOut.patchDigest,
        verificationContractDigest: approval.verificationContractDigest,
        verifierId: "live-component-verifier-v13",
        report: badgeV13.report,
        verifierSecret: VERIFIER_SECRET,
      }),
    /MISSING_LEASE_GENERATION/,
    "Omitting leaseGeneration must be rejected",
  );

  // Record separate immutable verification record consuming the EXACT v1.3 browser report!
  const verRec = await db.run(m.recordIndependentVerification, {
    jobId: job.jobId,
    approvalId: approval.approvalId,
    approvalHash: approval.approvalHash,
    patchDigest: workerOut.patchDigest,
    verificationContractDigest: approval.verificationContractDigest,
    leaseGeneration: claim.leaseGeneration,
    verifierId: "live-component-verifier-v13",
    report: badgeV13.report,
    verifierSecret: VERIFIER_SECRET,
  });
  assert.equal(verRec.verdict, "verified", "App must verify exact v1.3 Badge browser report");

  if (HANDOFF_DIR) {
    const outDir = path.join(HANDOFF_DIR, "shadcn-badge-demo");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "approval.json"), JSON.stringify(approval, null, 2) + "\n");
    writeFileSync(path.join(outDir, "decision.json"), JSON.stringify(decisionBeforeWorker, null, 2) + "\n");
    writeFileSync(path.join(outDir, "job.json"), JSON.stringify(badgeJobRecord, null, 2) + "\n");
    writeFileSync(path.join(outDir, "worker-result.json"), JSON.stringify(workerOut, null, 2) + "\n");
    writeFileSync(path.join(outDir, "worker.diff"), workerOut.patchDiff, "utf8");
    writeFileSync(path.join(outDir, "patch.sha256"), `${workerOut.patchDigest}\n`, "utf8");
    writeFileSync(path.join(outDir, "verification-report.json"), JSON.stringify(badgeV13.report, null, 2) + "\n");
  } else {
    rmSync(badgeBaselinesDir, { recursive: true, force: true });
  }

  console.log(
    `  ✓ [LIVE · Real Repo #2 shadcn-ui/ui ${shadcnSha.slice(0, 7)} · Unmodified Badge + Tracked badge-demo.tsx · Real deps · PID ${workerOut.pid}] Mount + worker diff ${workerOut.patchDigest.slice(0, 12)} + independent verification passed`,
  );
}

/**
 * 6. LIVE 13-Step Continuous Editor Workflow in Chromium:
 *    Real React `RepoComponents` -> `LiveComponentDrawer` -> `LiveComponentPanel` backed by real
 *    Convex `componentDecisions` handlers + real `buildLiveComponentPreviewDocument` on unmodified
 *    `shadcn-ui/ui` `Badge` + detached worker with all clients closed + independent verification +
 *    fresh-session reopen displaying verified result.
 */
async function proofContinuousEditorWorkflow(browser: Browser) {
  const m = await import("../convex/componentDecisions");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "editor-flow-owner");
  db.as(userId);

  const pkgPath = "apps/v4/package.json";
  const badgePath = "apps/v4/registry/new-york-v4/ui/badge.tsx";
  const demoPath = "apps/v4/registry/new-york-v4/examples/badge-demo.tsx";
  const globalsPath = "apps/v4/app/globals.css";
  const repoFiles: RepoFileEntry[] = [pkgPath, badgePath, demoPath, globalsPath].map((p) => ({
    path: p,
    content: readFileText(path.join(SHADCN_FIXTURE_DIR, p)),
  }));

  // Bundle the ACTUAL checked-in React RepoComponents + LiveComponentDrawer + LiveComponentPanel
  const built = await esbuild.build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { RepoComponents } from "./app/canvas-v1/components/RepoComponents";
        import { LiveComponentDrawer } from "./app/canvas-v1/components/LiveComponentDrawer";
        function EditorHarness() {
          const [item, setItem] = React.useState(null);
          const [decisionId, setDecisionId] = React.useState(window.__INITIAL_DECISION_ID__ || null);
          return (
            <div style={{ fontFamily: "system-ui, sans-serif", padding: 16, minHeight: "100vh", background: "#f5f5f5" }}>
              <div style={{ maxWidth: 320, background: "#fff", border: "1px solid #e5e5e5", borderRadius: 12, padding: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Connected Repo · shadcn-ui/ui</div>
                <RepoComponents components={[window.__COMPONENT_ITEM__]} onEditLiveComponent={setItem} />
              </div>
              {(decisionId || item) && (
                <LiveComponentDrawer
                  projectId={window.__PROJECT_ID__}
                  decisionId={decisionId}
                  selectedComponent={item}
                  onDecisionChange={setDecisionId}
                  onClose={() => { setItem(null); setDecisionId(null); }}
                />
              )}
            </div>
          );
        }
        createRoot(document.getElementById("root")).render(<EditorHarness />);
      `,
      resolveDir: ROOT,
      loader: "tsx",
    },
    plugins: [
      {
        name: "live-fake-convex-bridge",
        setup(b) {
          b.onResolve({ filter: /^convex\/react$/ }, () => ({ path: "convex-bridge", namespace: "bridge" }));
          b.onLoad({ filter: /.*/, namespace: "bridge" }, () => ({
            resolveDir: ROOT,
            contents: `
              import React from "react";
              const listeners = new Set();
              function notify() { listeners.forEach((fn) => fn()); }
              export function useQuery(ref, args) {
                const [data, setData] = React.useState(undefined);
                const [tick, setTick] = React.useState(0);
                React.useEffect(() => {
                  const fn = () => setTick((t) => t + 1);
                  listeners.add(fn);
                  return () => listeners.delete(fn);
                }, []);
                React.useEffect(() => {
                  if (args === "skip") { setData(undefined); return; }
                  let cancelled = false;
                  fetch("/__convex/query", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ args }),
                  }).then((r) => r.json()).then((j) => {
                    if (!cancelled) setData(j.data);
                  });
                  return () => { cancelled = true; };
                }, [JSON.stringify(args), tick]);
                return data;
              }
              export function useMutation(ref) {
                return async (args) => {
                  const res = await fetch("/__convex/mutation", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ args }),
                  });
                  const json = await res.json();
                  if (!res.ok) throw new Error(json.error || "Mutation failed");
                  notify();
                  return json.data;
                };
              }
            `,
            loader: "jsx",
          }));
        },
      },
    ],
    bundle: true,
    format: "iife",
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const appScript = built.outputFiles[0]!.text;

  let activeDecisionId: string | null = null;
  let authorizeCalls = 0;

  async function openFreshEditorSession(initialDecisionId: string | null) {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30000);
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const ep = url.pathname;
      if (ep === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html><head><meta charset="utf-8"/></head><body style="margin:0"><div id="root"></div></body></html>',
        });
      }
      if (ep === "/api/agent/repo-file") {
        // Real /api/agent/repo-file response envelope
        return route.fulfill({
          json: {
            projectId,
            fullName: "shadcn-ui/ui",
            rootPath: "apps/v4",
            ref: SHADCN_PINNED_SHA,
            files: repoFiles,
          },
        });
      }
      if (ep === "/api/agent/components") {
        const body = route.request().postDataJSON();
        if (body.action === "open") {
          const cat = discoverComponentCatalog({
            repoKey: body.repoKey,
            commitSha: body.baseSha,
            packageRoot: "apps/v4",
            files: repoFiles,
          });
          const comp = cat.components.find((c) => c.exportName === body.exportName && c.modulePath === body.modulePath)!;
          const inv = buildBindingInventory({ catalog: cat, componentId: comp.id, files: repoFiles });
          db.as(userId);
          const opened = await db.run(m.openOrResumeDecision, {
            projectId,
            componentId: comp.id,
            exampleId: inv.exampleId,
            repoKey: body.repoKey,
            baseSha: body.baseSha,
            modulePath: body.modulePath,
            packageRoot: "apps/v4",
            stack: cat.stack,
            exportName: comp.exportName,
            inventoryHash: inv.inventoryHash,
            inventory: inv,
            host: "web",
          });
          activeDecisionId = opened.decisionId;
          return route.fulfill({ json: { ok: true, decisionId: opened.decisionId, projectId } });
        }
        if (body.action === "prepare_approval") {
          db.as(userId);
          const dec = await db.run(m.getDecision, { projectId, decisionId: body.decisionId });
          const inv = dec.inventory;
          const matcher = body.callSiteMatcher || dec.workingCallSiteMatcher;
          const extracted = extractIntendedEditableChanges(inv, dec.workingValues, matcher);
          assert.equal(extracted.ok, true, !extracted.ok ? extracted.error : "");
          const previewPatch = generateScopedPatch({
            inventory: inv,
            scope: dec.workingScope,
            values: extracted.changes,
            files: repoFiles,
            ...(matcher ? { callSiteMatcher: matcher } : {}),
          });
          assert.equal(previewPatch.ok, true, !previewPatch.ok ? previewPatch.error : "");
          const editorBaselinesDir = HANDOFF_DIR
            ? path.join(HANDOFF_DIR, "drawer-shadcn-badge-demo", "baselines")
            : mkdtempSync(path.join(tmpdir(), "studio-editor-badge-baselines-"));
          const builtDesc = await buildPreApprovalVerificationDescriptor({
            repoKey: dec.repoKey,
            baseSha: dec.baseSha,
            packageRoot: dec.packageRoot,
            modulePath: dec.modulePath,
            exportName: dec.exportName,
            scope: dec.workingScope,
            targetFiles: body.targetFiles,
            baseRepoPath: SHADCN_FIXTURE_DIR,
            nodeModulesDir: SHADCN_NODE_MODULES,
            intendedPreviewDiff: previewPatch.unifiedDiff,
            baselinesDir: editorBaselinesDir,
          });
          const recorded = await db.run(m.recordPreparedApproval, {
            serviceSecret: SECRET,
            actingUserId: userId,
            projectId,
            decisionId: body.decisionId,
            expectedRevision: body.expectedRevision,
            inventoryHash: body.inventoryHash,
            scope: dec.workingScope,
            ...(matcher ? { callSiteMatcher: matcher } : {}),
            targetFiles: body.targetFiles,
            status: builtDesc.ok ? "ready" : "blocked",
            ...(builtDesc.ok ? { descriptor: builtDesc.descriptor } : { blockers: builtDesc.blockers }),
          });
          return route.fulfill({
            json: {
              ok: true,
              projectId,
              decisionId: body.decisionId,
              preparationId: recorded.preparationId,
              status: recorded.status,
              descriptorDigest: recorded.descriptorDigest,
              blockers: recorded.blockers,
            },
          });
        }
        if (body.action === "suggest_controls") {
          const suggested = await generateAiSuggestedControls(body.inventory, body.intent);
          return route.fulfill({ json: { ok: true, suggested } });
        }
      }
      if (ep === "/api/agent/components/preview") {
        const body = route.request().postDataJSON();
        const compiled = await buildLiveComponentPreviewDocument({
          files: [],
          repoDir: SHADCN_FIXTURE_DIR,
          packageRoot: "apps/v4",
          nodeModulesDirs: [SHADCN_NODE_MODULES],
          modulePath: body.modulePath,
          exportName: body.exportName,
          stylePaths: [globalsPath],
          initialProps: { children: "Outline", ...(body.initialProps ?? {}) },
          initialCssVars: body.initialCssVars,
          context: body.context,
        });
        return route.fulfill({ json: compiled });
      }
      if (ep === "/__convex/query") {
        const { args } = route.request().postDataJSON();
        db.as(userId);
        const data = await db.run(m.getDecision, args);
        return route.fulfill({ json: { data } });
      }
      if (ep === "/__convex/mutation") {
        const { args } = route.request().postDataJSON();
        db.as(userId);
        let data: unknown;
        if ("values" in args) {
          data = await db.run(m.saveExperiment, args);
        } else if ("targetFiles" in args) {
          data = await db.run(m.approveDecision, args);
        } else if ("executor" in args) {
          authorizeCalls += 1;
          data = await db.run(m.authorizeImplementationJob, args);
        } else if ("jobId" in args) {
          data = await db.run(m.revokeImplementationJob, args);
        }
        return route.fulfill({ json: { data } });
      }
      return route.abort();
    });

    await page.goto("http://studio.test/");
    await page.evaluate(
      (cfg) => {
        Object.assign(window, cfg);
      },
      {
        __PROJECT_ID__: projectId,
        __INITIAL_DECISION_ID__: initialDecisionId,
        __COMPONENT_ITEM__: {
          name: "Badge",
          filePath: badgePath,
          props: ["variant"],
          importPath: badgePath,
        },
      },
    );
    await page.addScriptTag({ content: appScript });
    return { ctx, page };
  }

  const snap = async (page: Page, filename: string) => {
    if (!TRACE_DIR) return;
    mkdirSync(TRACE_DIR, { recursive: true });
    await page.screenshot({ path: path.join(TRACE_DIR, filename), fullPage: false });
  };

  // Steps 1-6: Open repo -> Components -> Edit live -> Real Badge mounts -> Customize -> Save B
  const session1 = await openFreshEditorSession(null);
  await session1.page.locator("summary").click();
  await snap(session1.page, "01-components-browser.png");
  await session1.page.getByText("Edit live", { exact: true }).click();
  await session1.page.locator("aside").waitFor();
  await session1.page.frameLocator("iframe").locator('[data-slot="badge"]').waitFor({ state: "visible" });
  await session1.page.getByText("live_preview", { exact: true }).waitFor();
  await snap(session1.page, "02-edit-live-mounted.png");

  // Customize variant -> destructive + add annotation, verify unsaved approval guard disables Approve!
  await session1.page.getByText(/All properties/).click();
  const variantCtrl = session1.page.locator('[aria-label="Variant"]').first();
  await variantCtrl.waitFor({ state: "visible" });
  const tagName = await variantCtrl.evaluate((el) => el.tagName.toUpperCase());
  if (tagName === "SELECT") {
    await variantCtrl.selectOption("destructive");
  } else {
    await variantCtrl.fill("destructive");
  }
  await session1.page.frameLocator("iframe").locator('[data-slot="badge"][data-variant="destructive"]').waitFor();
  await session1.page.locator('input[placeholder*="Optional note"]').fill("Alert badge should use destructive variant");
  const approveBtn1 = session1.page.getByText("Approve frozen target", { exact: true });
  assert.equal(await approveBtn1.isDisabled(), true, "Approve MUST be disabled while unsaved edits exist");
  await snap(session1.page, "03-customized-unsaved-guard.png");

  // Click Save experiment B -> persists to Convex revision 1
  await session1.page.getByText("Save experiment B", { exact: true }).click();
  await session1.page.getByText(/rev 1/).waitFor();
  assert.ok(activeDecisionId, "Decision ID must be created");

  // Step 7: Close client completely!
  await session1.ctx.close();

  // Step 8-10: Resume in fresh session -> confirm frame-1 destructive + saved note -> Select exact instance -> Approve -> Authorize twice (deduped)
  const session2 = await openFreshEditorSession(activeDecisionId);
  await session2.page.locator("aside").waitFor();
  await session2.page.frameLocator("iframe").locator('[data-slot="badge"][data-variant="destructive"]').waitFor();
  await session2.page.getByText("live_preview", { exact: true }).waitFor();
  await session2.page.getByText("Source & Approval", { exact: true }).click();
  await session2.page.getByText("Alert badge should use destructive variant").waitFor();
  await session2.page
    .locator('select[aria-label="Target instance"]')
    .selectOption('<Badge variant="outline">Outline</Badge>');
  await snap(session2.page, "04-saved-b-resumed-fresh-session.png");

  const approveBtn2 = session2.page.getByText("Approve frozen target", { exact: true });
  assert.equal(await approveBtn2.isDisabled(), false, "Approve must be enabled once saved state & exact instance are selected");
  await approveBtn2.click();
  await session2.page.getByText(/Frozen approval/).waitFor();

  const authBtn = session2.page.getByText("Authorize cloud job", { exact: true });
  await authBtn.click();
  await session2.page.getByText(/job: queued/).waitFor();
  // Retry clicking Authorize cloud job -> deterministic idempotency key deduplicates to ONE active job!
  await authBtn.click();
  await session2.page.waitForTimeout(120);
  assert.equal(authorizeCalls, 2);
  await snap(session2.page, "05-approved-and-authorized.png");

  // Step 11: Close ALL clients completely before worker executes!
  await session2.ctx.close();

  db.as(null);
  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  const queued = await db.run(m.listQueuedJobs, { projectId, serviceSecret: SECRET });
  assert.equal(queued.length, 1, "Retried authorization must deduplicate to exactly ONE active job");

  const claim = await db.run(m.claimImplementationJob, {
    jobId: queued[0].jobId,
    workerId: "worker-continuous-flow",
    observedSha: SHADCN_PINNED_SHA,
    serviceSecret: SECRET,
  });
  assert.equal(claim.claimed, true);

  const workerOut = runDetachedCloudWorker({
    workerId: "worker-continuous-flow",
    sourceRepo: SHADCN_FIXTURE_DIR,
    approvalManifest: claim.approvalManifest,
    inventory: claim.decisionInputs.inventory,
  });
  assert.equal(workerOut.ok, true, workerOut.error);

  const done = await db.run(m.completeImplementationJob, {
    jobId: queued[0].jobId,
    workerId: "worker-continuous-flow",
    leaseGeneration: claim.leaseGeneration,
    observedSha: SHADCN_PINNED_SHA,
    state: "ready_for_review",
    patchDiff: workerOut.patchDiff,
    patchDigest: workerOut.patchDigest,
    targetFiles: [demoPath],
    serviceSecret: SECRET,
  });
  assert.equal(done.verificationStatus, "unverified");

  // Step 12: Independent verification + separate immutable verification record
  // Real v1.3 clean-browser verification (ZERO fake visual hashes, ZERO expected-as-observed flat reports).
  const editorBundleRes = resolveVerificationFixtureBundle({
    repoKey: "shadcn-ui/ui",
    packageRoot: "apps/v4",
    modulePath: badgePath,
    targetFiles: [demoPath],
    exportName: "Badge",
    scope: "this-use",
  });
  assert.equal(editorBundleRes.status, "matched", "Expected shadcn-badge-demo-v1 fixture bundle");
  const editorBundle = editorBundleRes.bundle;
  const editorApprovalEmission = {
    decisionId: String(claim.approvalManifest.decisionId),
    approvalId: claim.approvalId,
    approvalHash: claim.approvalHash,
    verificationContractDigest: claim.approvalManifest.verificationContractDigest,
    manifest: claim.approvalManifest,
  };
  const editorJobRecord = {
    jobId: String(queued[0].jobId),
    leaseGeneration: claim.leaseGeneration,
    workerId: "worker-continuous-flow",
    repoKey: "shadcn-ui/ui",
    packageRoot: "apps/v4",
    baseSha: SHADCN_PINNED_SHA,
    observedFiles: [pkgPath, badgePath, demoPath, globalsPath],
    approvalId: claim.approvalId,
    approvalHash: claim.approvalHash,
    verificationContractDigest: claim.approvalManifest.verificationContractDigest,
    patchDigest: workerOut.patchDigest,
  };
  const editorIngested = ingestPr186ApprovalAndPatch({
    mode: "worker",
    emission: editorApprovalEmission,
    jobRecord: editorJobRecord,
    workerResult: workerOut,
    rawUnifiedDiff: workerOut.patchDiff,
    reportedPatchDigest: workerOut.patchDigest,
    baseRepoPath: SHADCN_FIXTURE_DIR,
  });
  assert.equal(
    editorIngested.ok,
    true,
    !editorIngested.ok
      ? `Drawer-generated approval failed v1.3 ingestion: ${JSON.stringify(editorIngested.issues)}`
      : "",
  );

  const editorRun = await verifyLiveComponentCandidate({
    decision: editorIngested.decision,
    fixture: editorBundle.fixture,
    candidate: {
      label: "drawer-editor-badge-candidate",
      baseRepoPath: SHADCN_FIXTURE_DIR,
      expectedBaseRevision: SHADCN_PINNED_SHA,
      unifiedDiff: workerOut.patchDiff,
      expectedPatchDigest: workerOut.patchDigest,
      harnessFiles: editorBundle.harness.files,
      approvedTargetFiles: [demoPath],
      sharedNodeModulesPath: SHADCN_NODE_MODULES,
    },
    environment: "local",
    expectedApprovalHash: claim.approvalHash,
    expectedFixtureDigest: editorBundle.fixtureDigest,
    expectedHarnessDigest: editorBundle.harnessDigest,
    jobContext: {
      jobId: String(queued[0].jobId),
      leaseGeneration: claim.leaseGeneration,
      workerId: "worker-continuous-flow",
    },
  });
  assert.equal(
    editorRun.report.overall,
    "passed",
    `Drawer-generated Badge candidate failed clean Chromium verification: ${JSON.stringify(editorRun.report.staleReasons)} visual=${editorRun.report.visual.status} behavior=${editorRun.report.behavior.status} scope=${editorRun.report.scope.status}`,
  );
  assert.equal(editorRun.report.visual.status, "passed");
  assert.equal(editorRun.report.behavior.status, "passed");
  assert.equal(editorRun.report.scope.status, "passed");

  await db.run(m.recordIndependentVerification, {
    jobId: queued[0].jobId,
    approvalId: claim.approvalId,
    approvalHash: claim.approvalHash,
    patchDigest: workerOut.patchDigest,
    verificationContractDigest: claim.approvalManifest.verificationContractDigest,
    leaseGeneration: claim.leaseGeneration,
    verifierId: "live-component-verifier-v1.3",
    report: editorRun.report,
    verifierSecret: VERIFIER_SECRET,
  });

  if (HANDOFF_DIR) {
    const outDir = path.join(HANDOFF_DIR, "drawer-shadcn-badge-demo");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      path.join(outDir, "approval.json"),
      JSON.stringify(editorApprovalEmission, null, 2),
    );
    writeFileSync(
      path.join(outDir, "job.json"),
      JSON.stringify(editorJobRecord, null, 2),
    );
    writeFileSync(path.join(outDir, "worker-result.json"), JSON.stringify(workerOut, null, 2));
    writeFileSync(path.join(outDir, "worker.diff"), workerOut.patchDiff);
    writeFileSync(path.join(outDir, "patch.sha256"), `${workerOut.patchDigest}\n`);
    writeFileSync(path.join(outDir, "verification-report.json"), JSON.stringify(editorRun.report, null, 2));
  }

  // Step 13: Reopen decision in a brand-new session and confirm implementation + verification results!
  const session3 = await openFreshEditorSession(activeDecisionId);
  await session3.page.locator("aside").waitFor();
  await session3.page.getByText("live_preview", { exact: true }).waitFor();
  await session3.page.getByText("Source & Approval", { exact: true }).click();
  await session3.page.getByText(/job: ready_for_review/).waitFor();
  await session3.page.getByText(new RegExp(`patch ${workerOut.patchDigest.slice(0, 12)}`)).waitFor();
  await session3.page.getByText(/verification: verified/).waitFor();
  await snap(session3.page, "06-reopened-verified-result.png");
  await session3.ctx.close();

  console.log(
    `  ✓ [LIVE · 13-Step Editor Workflow in Chromium] Open -> Real Badge mount -> Unsaved guard -> Save B -> Full close -> Fresh resume -> Approve -> Deduped job -> Closed-client worker (PID ${workerOut.pid}) -> Independent verify -> Reopen verified`,
  );
}

/**
 * 6b. LIVE · Real Drawer-to-Verifier Chromium Workflow for litterthanlit/litt.md Button
 *     - Opens LiveComponentDrawer with ZERO API context injection (defaults to first discovered context).
 *     - Switches Material context to `matte` purely through the UI `<select aria-label="Context Material">`.
 *     - Measures real active press scale 0.97 (Original) -> 0.94 (B), verifies reduced motion & context reset.
 *     - Saves B -> Full browser close -> Fresh resume (retaining matte + 0.94) -> Selects exact Save instance ->
 *       Server-side prepare_approval -> Owner Approve -> Authorize -> Close all clients -> Detached worker ->
 *       Independent clean Chromium v1.3 verification -> Reopen verified.
 */
async function proofContinuousLittDrawerWorkflow(browser: Browser) {
  const m = await import("../convex/componentDecisions");
  const { resolveAuthorizedComponentWorkspace } = await import("../lib/components/live-component-workspace");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "litt-drawer-owner");

  const buttonPath = "gallery/src/components/button.tsx";
  const registryPath = "gallery/src/canvas/registry.tsx";
  const ws = await resolveAuthorizedComponentWorkspace({
    repoKey: "litterthanlit/litt.md",
    baseSha: LITT_PINNED_SHA,
    packageRoot: "gallery",
    modulePath: buttonPath,
    exportName: "Button",
  });
  assert.ok(ws.immutableCheckoutDir, "Expected server-authorized litt.md checkout");
  const repoFiles = ws.files;

  const built = await esbuild.build({
    stdin: {
      resolveDir: ROOT,
      loader: "tsx",
      contents: `
        import React, { useState } from "react";
        import { createRoot } from "react-dom/client";
        import { LiveComponentDrawer } from "./app/canvas-v1/components/LiveComponentDrawer";
        function App() {
          const [decisionId, setDecisionId] = useState(window.__INITIAL_DECISION_ID__ || null);
          const [selected, setSelected] = useState(window.__INITIAL_DECISION_ID__ ? null : window.__COMPONENT_ITEM__);
          return React.createElement(LiveComponentDrawer, {
            projectId: window.__PROJECT_ID__,
            decisionId,
            selectedComponent: selected,
            onDecisionChange: (id) => setDecisionId(id),
            onClose: () => { setDecisionId(null); setSelected(null); },
          });
        }
        createRoot(document.getElementById("root")).render(React.createElement(App));
      `,
    },
    plugins: [
      {
        name: "litt-fake-convex-bridge",
        setup(b) {
          b.onResolve({ filter: /^convex\/react$/ }, () => ({ path: "convex-bridge", namespace: "bridge" }));
          b.onLoad({ filter: /.*/, namespace: "bridge" }, () => ({
            resolveDir: ROOT,
            contents: `
              import React from "react";
              const listeners = new Set();
              function notify() { listeners.forEach((fn) => fn()); }
              window.__CONVEX_NOTIFY__ = notify;
              const origFetch = window.fetch.bind(window);
              window.fetch = async (...fArgs) => {
                const res = await origFetch(...fArgs);
                const url = typeof fArgs[0] === "string" ? fArgs[0] : "";
                if (url.includes("/api/agent/components") && !url.includes("/preview")) {
                  setTimeout(notify, 10);
                }
                return res;
              };
              export function useQuery(ref, args) {
                const [data, setData] = React.useState(undefined);
                const [tick, setTick] = React.useState(0);
                React.useEffect(() => {
                  const fn = () => setTick((t) => t + 1);
                  listeners.add(fn);
                  return () => listeners.delete(fn);
                }, []);
                React.useEffect(() => {
                  if (args === "skip") { setData(undefined); return; }
                  let cancelled = false;
                  fetch("/__convex/query", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ args }),
                  }).then((r) => r.json()).then((j) => {
                    if (!cancelled) setData(j.data);
                  });
                  return () => { cancelled = true; };
                }, [JSON.stringify(args), tick]);
                return data;
              }
              export function useMutation(ref) {
                return async (args) => {
                  const res = await fetch("/__convex/mutation", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ args }),
                  });
                  const json = await res.json();
                  if (!res.ok) throw new Error(json.error || "Mutation failed");
                  notify();
                  return json.data;
                };
              }
            `,
            loader: "jsx",
          }));
        },
      },
    ],
    bundle: true,
    format: "iife",
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const appScript = built.outputFiles[0]!.text;

  let activeDecisionId: string | null = null;

  async function openLittSession(initialDecisionId: string | null) {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30000);
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const ep = url.pathname;
      if (ep === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html><head><meta charset="utf-8"/></head><body style="margin:0"><div id="root"></div></body></html>',
        });
      }
      if (ep === "/api/agent/repo-file") {
        const body = route.request().postDataJSON() ?? {};
        const reqPaths: string[] = Array.isArray(body.paths)
          ? body.paths
          : typeof body.path === "string"
            ? [body.path]
            : [buttonPath];
        return route.fulfill({
          json: {
            projectId,
            fullName: "litterthanlit/litt.md",
            rootPath: "gallery",
            ref: LITT_PINNED_SHA,
            files: repoFiles.filter((f) => reqPaths.includes(f.path)),
          },
        });
      }
      if (ep === "/api/agent/components") {
        const body = route.request().postDataJSON();
        if (body.action === "open") {
          const cat = discoverComponentCatalog({
            repoKey: body.repoKey,
            commitSha: body.baseSha,
            packageRoot: "gallery",
            files: repoFiles,
          });
          const comp = cat.components.find((c) => c.exportName === body.exportName && c.modulePath === body.modulePath)!;
          // ZERO hardcoded API context injection: use only what the UI sent (undefined on initial open)!
          const inv = buildBindingInventory({
            catalog: cat,
            componentId: comp.id,
            files: repoFiles,
            ...(body.context ? { context: body.context } : {}),
          });
          db.as(userId);
          const opened = await db.run(m.openOrResumeDecision, {
            projectId,
            ...(body.decisionId ? { decisionId: body.decisionId } : {}),
            componentId: comp.id,
            exampleId: inv.exampleId,
            repoKey: body.repoKey,
            baseSha: body.baseSha,
            modulePath: body.modulePath,
            packageRoot: "gallery",
            stack: cat.stack,
            exportName: comp.exportName,
            inventoryHash: inv.inventoryHash,
            inventory: inv,
            host: "web",
          });
          activeDecisionId = opened.decisionId;
          const keyPaths = new Set<string>([comp.modulePath]);
          for (const st of inv.sourceTargets) if (st.filePath) keyPaths.add(st.filePath);
          for (const b of inv.bindings) for (const s of b.scopes) if (s.targetFile) keyPaths.add(s.targetFile);
          return route.fulfill({
            json: {
              ok: true,
              decisionId: opened.decisionId,
              projectId,
              workspaceFiles: repoFiles.filter((f) => keyPaths.has(f.path)).slice(0, 12),
            },
          });
        }
        if (body.action === "prepare_approval") {
          db.as(userId);
          const dec = await db.run(m.getDecision, { projectId, decisionId: body.decisionId });
          const inv = dec.inventory;
          const matcher = body.callSiteMatcher || dec.workingCallSiteMatcher;
          const extracted = extractIntendedEditableChanges(inv, dec.workingValues, matcher);
          assert.equal(extracted.ok, true, !extracted.ok ? extracted.error : "");
          const previewPatch = generateScopedPatch({
            inventory: inv,
            scope: dec.workingScope,
            values: extracted.changes,
            files: repoFiles,
            ...(matcher ? { callSiteMatcher: matcher } : {}),
          });
          assert.equal(previewPatch.ok, true, !previewPatch.ok ? previewPatch.error : "");
          const littBaselinesDir = HANDOFF_DIR
            ? path.join(HANDOFF_DIR, "drawer-litt-md-button", "baselines")
            : mkdtempSync(path.join(tmpdir(), "studio-editor-litt-baselines-"));
          const builtDesc = await buildPreApprovalVerificationDescriptor({
            repoKey: dec.repoKey,
            baseSha: dec.baseSha,
            packageRoot: dec.packageRoot,
            modulePath: dec.modulePath,
            exportName: dec.exportName,
            scope: dec.workingScope,
            targetFiles: body.targetFiles,
            baseRepoPath: LITT_FIXTURE_DIR,
            nodeModulesDir: LITT_NODE_MODULES,
            intendedPreviewDiff: previewPatch.unifiedDiff,
            baselinesDir: littBaselinesDir,
          });
          const recorded = await db.run(m.recordPreparedApproval, {
            serviceSecret: SECRET,
            actingUserId: userId,
            projectId,
            decisionId: body.decisionId,
            expectedRevision: body.expectedRevision,
            inventoryHash: body.inventoryHash,
            scope: dec.workingScope,
            ...(matcher ? { callSiteMatcher: matcher } : {}),
            targetFiles: body.targetFiles,
            status: builtDesc.ok ? "ready" : "blocked",
            ...(builtDesc.ok ? { descriptor: builtDesc.descriptor } : { blockers: builtDesc.blockers }),
          });
          return route.fulfill({
            json: {
              ok: true,
              projectId,
              decisionId: body.decisionId,
              preparationId: recorded.preparationId,
              status: recorded.status,
              descriptorDigest: recorded.descriptorDigest,
              blockers: recorded.blockers,
            },
          });
        }
        if (body.action === "suggest_controls") {
          const suggested = await generateAiSuggestedControls(body.inventory, body.intent);
          return route.fulfill({ json: { ok: true, suggested } });
        }
      }
      if (ep === "/api/agent/components/preview") {
        const body = route.request().postDataJSON();
        const compiled = await buildLiveComponentPreviewDocument({
          files: [],
          repoDir: ws.immutableCheckoutDir!,
          packageRoot: "gallery",
          nodeModulesDirs: ws.nodeModulesDirs,
          modulePath: body.modulePath,
          exportName: body.exportName,
          stylePaths: ws.stylePaths,
          initialProps: body.initialProps,
          initialCssVars: body.initialCssVars,
          childrenText: body.childrenText ?? "Save",
          context: body.context,
        });
        if (!compiled.ok) {
          console.error("  [litt drawer preview error]", compiled.error);
        }
        return route.fulfill({ json: compiled });
      }
      if (ep === "/__convex/query") {
        const { args } = route.request().postDataJSON();
        db.as(userId);
        const data = await db.run(m.getDecision, args);
        return route.fulfill({ json: { data } });
      }
      if (ep === "/__convex/mutation") {
        const { args } = route.request().postDataJSON();
        db.as(userId);
        let data: unknown;
        if ("values" in args) {
          data = await db.run(m.saveExperiment, args);
        } else if ("targetFiles" in args) {
          data = await db.run(m.approveDecision, args);
        } else if ("executor" in args) {
          data = await db.run(m.authorizeImplementationJob, args);
        } else if ("jobId" in args) {
          data = await db.run(m.revokeImplementationJob, args);
        }
        return route.fulfill({ json: { data } });
      }
      return route.abort();
    });

    await page.goto("http://studio.test/");
    await page.evaluate(
      (cfg) => {
        Object.assign(window, cfg);
      },
      {
        __PROJECT_ID__: projectId,
        __INITIAL_DECISION_ID__: initialDecisionId,
        __COMPONENT_ITEM__: {
          name: "Button",
          filePath: buttonPath,
          props: ["variant"],
          importPath: buttonPath,
        },
      },
    );
    await page.addScriptTag({ content: appScript });
    return { ctx, page };
  }

  const snapLitt = async (page: Page, filename: string) => {
    if (!TRACE_DIR) return;
    mkdirSync(TRACE_DIR, { recursive: true });
    await page.screenshot({ path: path.join(TRACE_DIR, filename), fullPage: false });
  };

  async function measureHeldScale(page: Page): Promise<{ scale: number | null; bodyMaterial: string | null }> {
    const btn = page.frameLocator("iframe").locator("button").first();
    await btn.hover();
    await page.mouse.down();
    await page.waitForTimeout(430);
    const measured = await btn.evaluate((el) => {
      const cs = getComputedStyle(el);
      const cssScale = cs.scale && cs.scale !== "none" ? Number.parseFloat(cs.scale) : NaN;
      const mat = /^matrix\(([^,]+),/.exec(cs.transform);
      const scaleVal = Number.isFinite(cssScale)
        ? Number(cssScale.toFixed(3))
        : mat
          ? Number(Number(mat[1]).toFixed(3))
          : null;
      return {
        scale: scaleVal,
        bodyMaterial: el.getAttribute("data-body"),
      };
    });
    await page.mouse.up();
    return measured;
  }

  // 1. Open drawer with NO API context override -> select Material: matte through the UI!
  const s1 = await openLittSession(null);
  await s1.page.locator("aside").waitFor();
  await s1.page.frameLocator("iframe").locator("button").first().waitFor({ state: "visible" });
  const materialSelect = s1.page.locator('select[aria-label="Context Material"]');
  await materialSelect.waitFor({ state: "visible" });
  await materialSelect.selectOption("matte");
  await s1.page.frameLocator("iframe").locator('button[data-body="matte"]').first().waitFor({ state: "visible" });
  await s1.page.waitForTimeout(120);
  const origMeasure = await measureHeldScale(s1.page);
  assert.equal(origMeasure.bodyMaterial, "matte", "UI context switch must mount matte material");
  assert.ok(
    origMeasure.scale !== null && Math.abs(origMeasure.scale - 0.97) < 0.015,
    `Expected Original matte press scale ~0.97, got ${origMeasure.scale}`,
  );
  await snapLitt(s1.page, "litt-01-context-matte-original.png");

  // 2. Customize --press-scale to 0.94 in UI -> measure real 0.94 press scale!
  await s1.page.getByText(/All properties/).click();
  const pressCtrl = s1.page.getByLabel(/press scale/i).first();
  await pressCtrl.waitFor({ state: "visible" });
  await pressCtrl.fill("0.94");
  await pressCtrl.dispatchEvent("change");
  await s1.page.waitForTimeout(120);
  const bMeasure = await measureHeldScale(s1.page);
  assert.ok(
    bMeasure.scale !== null && Math.abs(bMeasure.scale - 0.94) < 0.015,
    `Expected B matte press scale ~0.94, got ${bMeasure.scale}`,
  );
  await snapLitt(s1.page, "litt-02-press-scale-b.png");

  // 3. Save experiment B -> close client completely -> resume in fresh session!
  await s1.page.getByText("Save experiment B", { exact: true }).click();
  await s1.page.getByText(/rev 2/).waitFor();
  assert.ok(activeDecisionId, "litt.md decisionId must be created");
  await s1.ctx.close();

  const s2 = await openLittSession(activeDecisionId);
  await s2.page.locator("aside").waitFor();
  await s2.page.frameLocator("iframe").locator('button[data-body="matte"]').first().waitFor({ state: "visible" });
  const resumedMeasure = await measureHeldScale(s2.page);
  assert.equal(resumedMeasure.bodyMaterial, "matte");
  assert.ok(
    resumedMeasure.scale !== null && Math.abs(resumedMeasure.scale - 0.94) < 0.015,
    `Expected resumed B press scale ~0.94, got ${resumedMeasure.scale}`,
  );
  await s2.page.getByText("Source & Approval", { exact: true }).click();
  await s2.page
    .locator('select[aria-label="Target instance"]')
    .selectOption('<Button variant="primary">Save</Button>');
  await snapLitt(s2.page, "litt-03-resumed-matte-b.png");

  // 4. Approve via server-side prepare_approval -> Authorize cloud job -> Close ALL clients!
  await s2.page.getByText("Approve frozen target", { exact: true }).click();
  await s2.page.getByText(/Frozen approval/).waitFor();
  await s2.page.getByText("Authorize cloud job", { exact: true }).click();
  await s2.page.getByText(/job: queued/).waitFor();
  await snapLitt(s2.page, "litt-04-approved-and-authorized.png");
  await s2.ctx.close();

  // 5. Detached closed-client worker -> clean Chromium v1.3 verification -> recordIndependentVerification
  db.as(null);
  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  const queued = await db.run(m.listQueuedJobs, { projectId, serviceSecret: SECRET });
  assert.equal(queued.length, 1);
  const claim = await db.run(m.claimImplementationJob, {
    jobId: queued[0].jobId,
    workerId: "worker-litt-drawer",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });
  assert.equal(claim.claimed, true);

  const workerOut = runDetachedCloudWorker({
    workerId: "worker-litt-drawer",
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: claim.approvalManifest,
    inventory: claim.decisionInputs.inventory,
  });
  assert.equal(workerOut.ok, true, workerOut.error);

  const done = await db.run(m.completeImplementationJob, {
    jobId: queued[0].jobId,
    workerId: "worker-litt-drawer",
    leaseGeneration: claim.leaseGeneration,
    observedSha: LITT_PINNED_SHA,
    state: "ready_for_review",
    patchDiff: workerOut.patchDiff,
    patchDigest: workerOut.patchDigest,
    targetFiles: [registryPath],
    serviceSecret: SECRET,
  });
  assert.equal(done.verificationStatus, "unverified");

  const littBundleRes = resolveVerificationFixtureBundle({
    repoKey: "litterthanlit/litt.md",
    packageRoot: "gallery",
    modulePath: buttonPath,
    targetFiles: [registryPath],
    exportName: "Button",
    scope: "this-use",
  });
  assert.equal(littBundleRes.status, "matched");
  const littBundle = littBundleRes.bundle;
  const littApprovalEmission = {
    decisionId: String(claim.approvalManifest.decisionId),
    approvalId: claim.approvalId,
    approvalHash: claim.approvalHash,
    verificationContractDigest: claim.approvalManifest.verificationContractDigest,
    manifest: claim.approvalManifest,
  };
  const littJobRecord = {
    jobId: String(queued[0].jobId),
    leaseGeneration: claim.leaseGeneration,
    workerId: "worker-litt-drawer",
    repoKey: "litterthanlit/litt.md",
    packageRoot: "gallery",
    baseSha: LITT_PINNED_SHA,
    observedFiles: [buttonPath, registryPath],
    approvalId: claim.approvalId,
    approvalHash: claim.approvalHash,
    verificationContractDigest: claim.approvalManifest.verificationContractDigest,
    patchDigest: workerOut.patchDigest,
  };
  const littIngested = ingestPr186ApprovalAndPatch({
    mode: "worker",
    emission: littApprovalEmission,
    jobRecord: littJobRecord,
    workerResult: workerOut,
    rawUnifiedDiff: workerOut.patchDiff,
    reportedPatchDigest: workerOut.patchDigest,
    baseRepoPath: LITT_FIXTURE_DIR,
  });
  assert.equal(littIngested.ok, true, !littIngested.ok ? JSON.stringify(littIngested.issues) : "");

  const littRun = await verifyLiveComponentCandidate({
    decision: littIngested.decision,
    fixture: littBundle.fixture,
    candidate: {
      label: "drawer-editor-litt-candidate",
      baseRepoPath: LITT_FIXTURE_DIR,
      expectedBaseRevision: LITT_PINNED_SHA,
      unifiedDiff: workerOut.patchDiff,
      expectedPatchDigest: workerOut.patchDigest,
      harnessFiles: littBundle.harness.files,
      approvedTargetFiles: [registryPath],
      sharedNodeModulesPath: LITT_NODE_MODULES,
    },
    environment: "local",
    expectedApprovalHash: claim.approvalHash,
    expectedFixtureDigest: littBundle.fixtureDigest,
    expectedHarnessDigest: littBundle.harnessDigest,
    jobContext: {
      jobId: String(queued[0].jobId),
      leaseGeneration: claim.leaseGeneration,
      workerId: "worker-litt-drawer",
    },
  });
  assert.equal(
    littRun.report.overall,
    "passed",
    `Drawer-generated litt.md Button candidate failed clean Chromium verification: ${JSON.stringify(littRun.report.staleReasons)}`,
  );
  assert.equal(littRun.report.visual.status, "passed");
  assert.equal(littRun.report.behavior.status, "passed");
  assert.equal(littRun.report.scope.status, "passed");

  await db.run(m.recordIndependentVerification, {
    jobId: queued[0].jobId,
    approvalId: claim.approvalId,
    approvalHash: claim.approvalHash,
    patchDigest: workerOut.patchDigest,
    verificationContractDigest: claim.approvalManifest.verificationContractDigest,
    leaseGeneration: claim.leaseGeneration,
    verifierId: "live-component-verifier-v1.3",
    report: littRun.report,
    verifierSecret: VERIFIER_SECRET,
  });

  if (HANDOFF_DIR) {
    const outDir = path.join(HANDOFF_DIR, "drawer-litt-md-button");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "approval.json"), JSON.stringify(littApprovalEmission, null, 2));
    writeFileSync(path.join(outDir, "job.json"), JSON.stringify(littJobRecord, null, 2));
    writeFileSync(path.join(outDir, "worker-result.json"), JSON.stringify(workerOut, null, 2));
    writeFileSync(path.join(outDir, "worker.diff"), workerOut.patchDiff);
    writeFileSync(path.join(outDir, "patch.sha256"), `${workerOut.patchDigest}\n`);
    writeFileSync(path.join(outDir, "verification-report.json"), JSON.stringify(littRun.report, null, 2));
  }

  // 6. Reopen in fresh session -> confirm verified!
  const s3 = await openLittSession(activeDecisionId);
  await s3.page.locator("aside").waitFor();
  await s3.page.getByText("Source & Approval", { exact: true }).click();
  await s3.page.getByText(/verification: verified/).waitFor();
  await snapLitt(s3.page, "litt-05-reopened-verified.png");
  await s3.ctx.close();

  console.log(
    `  ✓ [LIVE · Drawer-to-Verifier litt.md Button in Chromium] UI context switch (Device -> Matte) -> Real press feel 0.97 -> 0.94 -> Save B -> Close -> Resume -> Server prepare_approval -> Approve -> Closed-client worker (PID ${workerOut.pid}) -> Clean v1.3 verify -> Reopen verified`,
  );
}

/**
 * 7. LOCAL SIMULATION: Convex + MCP + Candidate Integrity & Security Regression Gates
 */
async function proofConvexAndRegressionGates(liveResult: {
  sharedPatchDiff: string;
  sharedPatchDigest: string;
  motionEvidence: MotionEvidence[];
}) {
  const compDecisions = await import("../convex/componentDecisions");
  const projects = await import("../convex/projects");
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  const sampleFiles: RepoFileEntry[] = [
    { path: "package.json", content: JSON.stringify({ dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }) },
    {
      path: "skills/matter-ui/assets/tokens.css",
      content: `/* tokens */\n:root {\n  --press-scale: 0.97;\n}\n@media (prefers-reduced-motion: reduce) {\n  :root { --press-scale: 1; }\n}\n`,
    },
    {
      path: "src/Badge.tsx",
      content: `type BadgeProps = { label: string; className?: string };\nexport function Badge({ label, className = "" }: BadgeProps) { return <span className={"active:scale-[var(--press-scale)] " + className}>{label}</span>; }\nexport function Examples() { return <><Badge className="small" label="First" /><Badge className="large" label="Second" /><Badge label="Repeated" /><Badge label="Repeated" />{["a"].map(k => <Badge key={k} label="Mapped" />)}</>; }\n`,
    },
  ];
  const cat = discoverComponentCatalog({ repoKey: "litterthanlit/litt.md", commitSha: LITT_PINNED_SHA, files: sampleFiles });
  const badgeComp = cat.components.find((c) => c.exportName === "Badge")!;

  assert.throws(
    () => buildBindingInventory({ catalog: cat, componentId: "nonexistent:component#Ghost", files: sampleFiles }),
    /COMPONENT_NOT_FOUND/,
  );

  const inv = buildBindingInventory({ catalog: cat, componentId: badgeComp.id, files: sampleFiles });

  // Ambiguous / sibling / list call-site guards
  assert.equal(generateScopedPatch({ inventory: inv, scope: "this-use", values: { "css:--press-scale": 0.94 }, files: sampleFiles }).ok, false);
  assert.equal(
    generateScopedPatch({ inventory: inv, scope: "this-use", values: { "css:--press-scale": 0.94 }, files: sampleFiles, callSiteMatcher: 'label="Repeated"' }).ok,
    false,
  );
  assert.equal(
    generateScopedPatch({ inventory: inv, scope: "this-use", values: { "css:--press-scale": 0.94 }, files: sampleFiles, callSiteMatcher: 'label="Mapped"' }).ok,
    false,
  );
  const singleOk = generateScopedPatch({
    inventory: inv,
    scope: "this-use",
    values: { "css:--press-scale": 0.94 },
    files: sampleFiles,
    callSiteMatcher: 'label="First"',
  });
  assert.equal(singleOk.ok, true);
  if (singleOk.ok) {
    assert.ok(singleOk.changedFiles[0]!.after.includes('className="large" label="Second"'));
  }

  // MCP App normalizer + embed URL preserve exact decisionId across Decision A -> Decision B in one project!
  const normA = normalizeToolPayload({
    decisionId: "dec-A",
    decision: {
      decisionId: "dec-A",
      projectId: "proj-mcp-99",
      componentId: badgeComp.id,
      exportName: "Badge",
      revision: 3,
      workingScope: "this-use",
      workingValues: { "css:--press-scale": 0.94 },
    },
    resumeUrl: "https://studio-os.io/projects/proj-mcp-99?decision=dec-A",
  });
  const normB = normalizeToolPayload({
    decisionId: "dec-B",
    decision: {
      decisionId: "dec-B",
      projectId: "proj-mcp-99",
      componentId: badgeComp.id,
      exportName: "Badge",
      revision: 1,
      workingScope: "this-use",
      workingValues: { "css:--press-scale": 0.96 },
    },
    resumeUrl: "https://studio-os.io/projects/proj-mcp-99?decision=dec-B",
  });
  assert.equal(normA.projectId, "proj-mcp-99");
  assert.equal(normA.decisionId, "dec-A");
  assert.equal(normB.decisionId, "dec-B");
  assert.equal(normA.canvasUrl, "https://studio-os.io/projects/proj-mcp-99?decision=dec-A");
  assert.equal(normB.canvasUrl, "https://studio-os.io/projects/proj-mcp-99?decision=dec-B");
  const embedUrlA = buildEmbedCanvasUrl("https://studio-os.io", {
    projectId: "proj-mcp-99",
    hostKind: "mcp-app",
    decisionId: normA.decisionId,
  });
  const embedUrlB = buildEmbedCanvasUrl("https://studio-os.io", {
    projectId: "proj-mcp-99",
    hostKind: "mcp-app",
    decisionId: normB.decisionId,
  });
  assert.ok(embedUrlA.includes("decision=dec-A"));
  assert.ok(embedUrlB.includes("decision=dec-B"));
  assert.notEqual(embedUrlA, embedUrlB, "Switching Decision A -> B in one project must produce distinct embed URLs");

  // MCP tools open + save (Host 1 ChatGPT -> Host 2 Claude cross-host resume)
  const registeredTools = new Map<string, { handler: (args: any, extra: any) => Promise<any> }>();
  registerStudioOsMcpTools(
    {
      registerTool(name: string, _cfg: any, handler: any) {
        registeredTools.set(name, { handler });
      },
      registerResource() {},
    } as any,
    () => ({
      apiBase: "https://studio-os.io",
      headers: { Authorization: "Bearer sim" },
      defaultProjectId: alice.projectId,
      dispatch: async (_p, init) => {
        const body = JSON.parse(String(init.body ?? "{}"));
        const decision =
          body.action === "open"
            ? await db.run(compDecisions.openOrResumeDecision, {
                projectId: body.projectId,
                decisionId: body.decisionId,
                componentId: body.componentId,
                exampleId: body.exampleId,
                repoKey: body.repoKey,
                baseSha: body.baseSha,
                modulePath: body.modulePath,
                exportName: body.exportName,
                inventoryHash: body.inventoryHash,
                inventory: body.inventory,
                host: body.host,
                serviceSecret: SECRET,
                actingUserId: alice.userId,
              })
            : await db.run(compDecisions.saveExperiment, {
                projectId: body.projectId,
                decisionId: body.decisionId,
                expectedRevision: body.expectedRevision,
                inventoryHash: body.inventoryHash,
                values: body.values,
                scope: body.scope,
                alternativeId: body.alternativeId,
                alternativeLabel: body.alternativeLabel,
                annotation: body.annotation,
                requestId: body.requestId,
                host: body.host,
                serviceSecret: SECRET,
                actingUserId: alice.userId,
              });
        const resumeUrl = `https://studio-os.io/projects/${body.projectId}?decision=${decision.decisionId}`;
        return new Response(
          JSON.stringify({
            ok: true,
            projectId: body.projectId,
            decisionId: decision.decisionId,
            canvasUrl: resumeUrl,
            resumeUrl,
            decision,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    }),
  );

  const opened = JSON.parse(
    (
      await registeredTools.get("open_component")!.handler(
        {
          host: "chatgpt",
          componentId: badgeComp.id,
          exampleId: inv.exampleId,
          repoKey: "litterthanlit/litt.md",
          baseSha: LITT_PINNED_SHA,
          modulePath: "src/Badge.tsx",
          exportName: "Badge",
          inventoryHash: inv.inventoryHash,
          inventory: inv,
        },
        {},
      )
    ).content[0].text,
  );
  const decisionId = opened.decision?.decisionId ?? opened.decisionId;
  assert.ok(decisionId, `open_component failed: ${JSON.stringify(opened)}`);

  // Save B, then approve -> verify verificationContractDigest is frozen inside manifest!
  db.as(alice.userId);
  const s1 = await db.run(compDecisions.saveExperiment, {
    projectId: alice.projectId,
    decisionId,
    expectedRevision: 0,
    inventoryHash: inv.inventoryHash,
    scope: "shared-token",
    values: { "css:--press-scale": 0.94 },
    alternativeId: "B",
    alternativeLabel: "Crisp 94%",
  });
  const appr = await db.run(compDecisions.approveDecision, {
    projectId: alice.projectId,
    decisionId,
    expectedRevision: s1.revision,
    inventoryHash: inv.inventoryHash,
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
  });
  assert.ok(appr.verificationContractDigest && appr.manifest.verificationContractDigest === appr.verificationContractDigest);

  // Deduplicate active jobs even with different idempotency keys!
  const job1 = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: appr.approvalId,
    approvalHash: appr.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "key-1",
  });
  const job2 = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: appr.approvalId,
    approvalHash: appr.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "key-2-timestamp-retry",
  });
  assert.equal(job1.jobId, job2.jobId, "Active job deduplication must reuse existing non-terminal job");
  assert.equal(job2.deduplicated, true);

  db.as(null);
  const lease = await db.run(compDecisions.claimImplementationJob, {
    jobId: job1.jobId,
    workerId: "w-1",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });

  // Candidate integrity checks:
  // 1) Wrong digest for bytes -> rejected!
  await assert.rejects(
    () =>
      db.run(compDecisions.completeImplementationJob, {
        jobId: job1.jobId,
        workerId: "w-1",
        leaseGeneration: lease.leaseGeneration,
        observedSha: LITT_PINNED_SHA,
        state: "ready_for_review",
        patchDiff: liveResult.sharedPatchDiff,
        patchDigest: "0".repeat(64),
        targetFiles: ["skills/matter-ui/assets/tokens.css"],
        serviceSecret: SECRET,
      }),
    /PATCH_DIGEST_MISMATCH/,
  );

  // 2) Patch edits other.css while claiming tokens.css -> rejected!
  const forgedDiff = `diff --git a/skills/matter-ui/assets/other.css b/skills/matter-ui/assets/other.css\n--- a/skills/matter-ui/assets/other.css\n+++ b/skills/matter-ui/assets/other.css\n@@ -1 +1 @@\n-a\n+b\n`;
  await assert.rejects(
    () =>
      db.run(compDecisions.completeImplementationJob, {
        jobId: job1.jobId,
        workerId: "w-1",
        leaseGeneration: lease.leaseGeneration,
        observedSha: LITT_PINNED_SHA,
        state: "ready_for_review",
        patchDiff: forgedDiff,
        patchDigest: sha256(forgedDiff),
        targetFiles: ["skills/matter-ui/assets/tokens.css"],
        serviceSecret: SECRET,
      }),
    /UNAPPROVED_TARGET_FILES/,
  );

  // 3) Valid candidate even with self-reported verifiedBy MUST remain "unverified"!
  const done = await db.run(compDecisions.completeImplementationJob, {
    jobId: job1.jobId,
    workerId: "w-1",
    leaseGeneration: lease.leaseGeneration,
    observedSha: LITT_PINNED_SHA,
    state: "ready_for_review",
    patchDiff: liveResult.sharedPatchDiff,
    patchDigest: liveResult.sharedPatchDigest,
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
    motionEvidence: liveResult.motionEvidence,
    verifiedBy: "w-1",
    serviceSecret: SECRET,
  });
  assert.equal(done.state, "ready_for_review");
  assert.equal(done.verificationStatus, "unverified", "Worker can NEVER self-verify a candidate");

  // 4) Same worker cannot record independent verification!
  await assert.rejects(
    () =>
      db.run(compDecisions.recordIndependentVerification, {
        jobId: job1.jobId,
        approvalId: appr.approvalId,
        approvalHash: appr.approvalHash,
        patchDigest: liveResult.sharedPatchDigest,
        verificationContractDigest: appr.verificationContractDigest,
        leaseGeneration: lease.leaseGeneration,
        verifierId: "w-1",
        report: {
          version: 1,
          verdict: "verified",
          verifierId: "w-1",
          gitApplyClean: true,
          digestMatched: true,
          targetFilesMatched: true,
          buildPassed: true,
          observedSha: LITT_PINNED_SHA,
          measurements: liveResult.motionEvidence.flatMap((e) => e.measurements),
          missingChecks: [],
        },
        serviceSecret: SECRET,
      }),
    /VERIFIER_NOT_INDEPENDENT/,
  );

  // 5) Legacy flat/simulated reports MUST NEVER promote to "verified" (always capped at "unverified")!
  //    And unprepared approvals (without a server preparationId) must record explicit blocked status
  //    with NO 64-hex metadata fallback fixtureDigest.
  const sec7Contract = appr.manifest.verificationContract as {
    exampleState?: { fixtureDigest?: string; harnessDigest?: string };
    behaviorAssertions?: Array<{ id: string; label: string; category: string; controlId?: string; measurement: { expected?: unknown; kind?: string } }>;
    visualExpectations?: Array<{ id: string }>;
  };
  assert.equal(sec7Contract?.exampleState?.fixtureDigest, "unprepared-verification-blocked");
  assert.equal(sec7Contract?.exampleState?.harnessDigest, undefined);
  assert.equal((appr.manifest.producerMetadata as any)?.preparationStatus, "unprepared");

  const sec7VisualHash = sha256("sec7-simulated-flat-frame");
  const convexReportMeasurements = (sec7Contract?.behaviorAssertions ?? [])
    .filter((a) => a.category !== "runtime")
    .map((a) => ({
      assertionId: a.id,
      controlId: a.controlId,
      target: a.label,
      role: a.category === "target-effect" ? ("target" as const) : ("protected" as const),
      observed: String(a.measurement.expected ?? "0.94"),
      scale: String(a.measurement.expected ?? "0.94"),
      translate: "0px",
      passed: true,
    }));
  const flatResult = await db.run(compDecisions.recordIndependentVerification, {
    jobId: job1.jobId,
    approvalId: appr.approvalId,
    approvalHash: appr.approvalHash,
    patchDigest: liveResult.sharedPatchDigest,
    verificationContractDigest: appr.verificationContractDigest,
    leaseGeneration: lease.leaseGeneration,
    verifierId: "independent-verifier-neon-2",
    report: {
      version: 1,
      verdict: "verified",
      verifierId: "independent-verifier-neon-2",
      approvalId: appr.approvalId,
      approvalHash: appr.approvalHash,
      verificationContractDigest: appr.verificationContractDigest,
      patchDigest: liveResult.sharedPatchDigest,
      gitApplyClean: true,
      digestMatched: true,
      targetFilesMatched: true,
      buildPassed: true,
      observedSha: LITT_PINNED_SHA,
      checksCompleted: ["git-apply", "patch-digest", "target-files", "chromium-mount", "chromium-motion", "no-runtime-errors"],
      visualChecks: (sec7Contract?.visualExpectations ?? []).map((ve) => ({
        id: ve.id,
        status: "passed",
        expectedRgbSha256: sec7VisualHash,
        observedRgbSha256: sec7VisualHash,
        diffShare: 0,
      })),
      measurements: convexReportMeasurements,
      missingChecks: [],
    },
    verifierSecret: VERIFIER_SECRET,
  });
  assert.equal(
    flatResult.verdict,
    "unverified",
    "Legacy flat/simulated reports must NEVER promote to verified",
  );

  // Unrelated component exact-discovery check: shadcn Accordion MUST NOT resolve to Badge fixture!
  const accordionRes = resolveVerificationFixtureBundle({
    repoKey: "shadcn-ui/ui",
    packageRoot: "apps/v4",
    modulePath: "apps/v4/registry/new-york-v4/ui/accordion.tsx",
    targetFiles: ["apps/v4/registry/new-york-v4/examples/accordion-demo.tsx"],
    exportName: "Accordion",
    scope: "this-use",
  });
  assert.equal(
    accordionRes.status,
    "unsupported",
    "Unrelated shadcn Accordion must return unsupported rather than matching Badge fixture",
  );

  // 6) Terminal job immutability
  await assert.rejects(
    () =>
      db.run(compDecisions.completeImplementationJob, {
        jobId: job1.jobId,
        workerId: "w-1",
        leaseGeneration: lease.leaseGeneration,
        observedSha: LITT_PINNED_SHA,
        state: "failed",
        serviceSecret: SECRET,
      }),
    /JOB_TERMINAL/,
  );

  // 7) Transactional drift stop returns needs_attention without throwing
  db.as(alice.userId);
  const jobDrift = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: appr.approvalId,
    approvalHash: appr.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "job-drift-attempt",
  });
  db.as(null);
  const driftLease = await db.run(compDecisions.claimImplementationJob, {
    jobId: jobDrift.jobId,
    workerId: "w-2",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });
  const driftOutcome = await db.run(compDecisions.completeImplementationJob, {
    jobId: jobDrift.jobId,
    workerId: "w-2",
    leaseGeneration: driftLease.leaseGeneration,
    observedSha: "deadbeef".repeat(5),
    state: "ready_for_review",
    serviceSecret: SECRET,
  });
  assert.equal(driftOutcome.state, "needs_attention");
  assert.equal(driftOutcome.driftDetected, true);

  // 8) Cross-host resume sees both unverified flat-report job and persisted drift job
  const resumed = JSON.parse(
    (await registeredTools.get("open_component")!.handler({ decisionId, host: "claude" }, {})).content[0].text,
  ).decision;
  assert.equal(resumed.lastOpenedHost, "claude");
  assert.equal(resumed.jobs.find((j: any) => j.jobId === job1.jobId).verificationStatus, "unverified");
  assert.equal(resumed.jobs.find((j: any) => j.jobId === jobDrift.jobId).state, "needs_attention");

  // 9) Cross-tenant denial + project delete purge (including componentJobVerifications & componentApprovalPreparations!)
  db.as(bob.userId);
  await assert.rejects(
    () => db.run(compDecisions.getDecision, { projectId: alice.projectId, decisionId }),
    /PROJECT_FORBIDDEN/,
  );
  assert.equal(validateBindingValues(inv, { "css:--unknown": 0.5 }).ok, false);

  db.as(alice.userId);
  await db.run(projects.deleteProject, { projectId: alice.projectId });
  assert.equal(db.rows("componentDecisions").filter((r: any) => r.projectId === alice.projectId).length, 0);
  assert.equal(db.rows("componentJobs").filter((r: any) => r.projectId === alice.projectId).length, 0);
  assert.equal(db.rows("componentJobVerifications").filter((r: any) => r.projectId === alice.projectId).length, 0);
  assert.equal(db.rows("componentApprovalPreparations").filter((r: any) => r.projectId === alice.projectId).length, 0);

  console.log(
    "  ✓ [LOCAL SIMULATION · Convex + MCP + Integrity Regressions] Digest/diff-path enforcement, unprepared-block & flat-report cap, exact Accordion unsupported, active-job dedupe, terminal immutability, transactional drift, isolation & purge verified",
  );
}

async function main() {
  console.log("Running Edit Live Component end-to-end proof suite...");
  proofZeroHardcodedWorlds();
  await proofAiControlSelection();
  proofUnsupportedStackFallback();

  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const liveLitt = await proofRealLittMdWithWorkerAndVerifier(browser);
    await proofRealSecondRepoShadcnUi(browser);
    await proofContinuousEditorWorkflow(browser);
    await proofContinuousLittDrawerWorkflow(browser);
    await proofConvexAndRegressionGates(liveLitt);
  } finally {
    await browser.close();
  }

  console.log("\nAll Edit Live Component proof checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
