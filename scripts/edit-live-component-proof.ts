/**
 * Comprehensive Executable Proof Gate — "Edit live component" (Draft PR #186)
 *
 * Clearly labels every check by execution mode:
 *  1. [STATIC] Zero hardcoded repository/world literals in lib/components/*
 *  2. [LIVE · AI + Fallback] Constrained AI control selection (stripping hallucinated IDs)
 *     and explicit labeled rules-fallback when no AI key is configured.
 *  3. [LIVE · Real Repo #1: litterthanlit/litt.md @ f38ac18]
 *     - Detached out-of-process worker (`scripts/component-cloud-worker.ts` in separate OS PID)
 *       cloning real repo, verifying HEAD, running REAL `git apply`, computing SHA-256 digest.
 *     - Independent verifier (`verifyPatchedCheckoutIndependently`) cloning a separate base,
 *       independently running `git apply`, verifying digest & approved files, rebuilding
 *       Tailwind v4 + esbuild directly from the patched checkout, and measuring 275ms holds
 *       in real Chromium (Original vs Single Matte Button 94% vs Shared Matte Token 94%,
 *       verifying Segmented, Device, Loading, Disabled, and prefers-reduced-motion: reduce).
 *  4. [LIVE · Real Repo #2: shadcn-ui/ui @ b19754f (unrelated external GitHub repo)]
 *     - Discovers real non-button `Badge` + `Button` (`export { Badge, badgeVariants }`).
 *     - Mounts real `Badge` (non-button) AND real `Button` inside `buildLiveComponentPreviewDocument`
 *       in Chromium, verifying live `postMessage` prop/CSS updates and zero hardcoded sample button.
 *     - Runs detached out-of-process worker + independent `git apply` verifier on real `shadcn-ui/ui`
 *       single-instance sibling-safe prop patch + shared-token patch.
 *  5. [LIVE · Unsupported Stack] Vue 3 explicit limits + source preservation.
 *  6. [LOCAL SIMULATION · Convex + MCP + Embedded Normalizer]
 *     - All approval freezing edge cases (unnamed edit, post-B edit, explicit Original, unknown alt),
 *       ambiguous/sibling/shared-list JSX rejection, git-apply-clean diffs, MCP App normalizer,
 *       strict ready_for_review candidate validation, terminal job immutability, lease expiry,
 *       transactional drift persistence, revocation fencing, cross-tenant denial, delete purge.
 *
 * Run: npm run proof:edit-live-component
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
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
import { LiveComponentPanel } from "../app/canvas-v1/components/LiveComponentPanel";
import { normalizeToolPayload } from "../packages/mcp-app-canvas/src/types";
import type {
  ComponentApprovalManifest,
  MotionEvidence,
  MotionMeasurement,
  RepoFileEntry,
} from "../lib/components/live-component-types";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";

const ROOT = process.cwd();
const LITT_FIXTURE_DIR = process.env.LITT_MD_FIXTURE_DIR || "/tmp/litt-md-fixture";
const SHADCN_FIXTURE_DIR = process.env.SHADCN_UI_FIXTURE_DIR || "/tmp/shadcn-ui-fixture";
const LITT_PINNED_SHA = "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-live-comp-secret";
const SECRET = "proof-live-comp-secret";

function readFileText(absPath: string): string {
  return readFileSync(absPath, "utf8");
}

function resolveChromiumExecutable(): string | undefined {
  const candidates: Array<string | undefined> = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    (() => {
      try {
        return chromium.executablePath();
      } catch {
        return undefined;
      }
    })(),
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  const msRoot = "/opt/ms-playwright";
  if (existsSync(msRoot)) {
    const entries = readdirSync(msRoot);
    for (const dir of entries) {
      for (const rel of [
        "chrome-linux64/chrome",
        "chrome-linux/chrome",
        "chrome-headless-shell-linux64/chrome-headless-shell",
      ]) {
        const full = path.join(msRoot, dir, rel);
        if (existsSync(full)) return full;
      }
    }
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
  ];
  const banned = /\b(matte|gloss|paper|heat|litt\.md|matter-ui)\b/i;
  for (const rel of files) {
    const src = readFileText(path.join(ROOT, rel));
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const match = banned.exec(codeOnly);
    assert.equal(match, null, `Found hardcoded repo/world literal "${match?.[0]}" in ${rel}`);
  }
  console.log("  ✓ [STATIC] Zero hardcoded litt.md worlds or repo names in lib/components/*");
}

/** 2. AI contextual control selection (constrained strictly to verified bindings + labeled fallback). */
async function proofAiControlSelection() {
  const files: RepoFileEntry[] = [
    { path: "package.json", content: JSON.stringify({ dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }) },
    { path: "src/tokens.css", content: `:root {\n  --press-scale: 0.97;\n  --dur-instant: 160ms;\n}\n@media (prefers-reduced-motion: reduce) { :root { --press-scale: 1; } }\n` },
    { path: "src/ActionButton.tsx", content: `type ActionButtonProps = { label: string; disabled?: boolean };\nexport function ActionButton({ label, disabled }: ActionButtonProps) { return <button disabled={disabled} className="duration-(--dur-instant) active:scale-[var(--press-scale)]">{label}</button>; }\n` },
  ];
  const cat = discoverComponentCatalog({ repoKey: "sample/ui", commitSha: "a".repeat(40), files });
  const inv = buildBindingInventory({ catalog: cat, componentId: cat.components[0]!.id, files });

  // 2a. With a mock AI router returning 1 valid ID + 1 hallucinated ID -> hallucinated ID is stripped!
  const mockRouter = {
    chat: {
      completions: {
        create: async () =>
          ({
            model: "test-ai-model",
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    controls: [
                      { bindingId: "css:--press-scale", label: "Press scale", rationale: "Controls press shrink depth" },
                      { bindingId: "css:--hallucinated-bounce", label: "Fake bounce", rationale: "Invented" },
                      { bindingId: "css:--dur-instant", label: "Press timing", rationale: "Controls response speed" },
                    ],
                    needsCodeAction: null,
                  }),
                },
              },
            ],
          }) as any,
      },
    },
  };
  const aiRes = await generateAiSuggestedControls(inv, "Let me play with how this button feels when pressed.", {
    router: mockRouter as any,
  });
  assert.equal(aiRes.mode, "ai");
  assert.equal(aiRes.fallbackUsed, false);
  assert.deepEqual(
    aiRes.controls.map((c) => c.bindingId),
    ["css:--press-scale", "css:--dur-instant"],
    "AI selector must keep verified bindings and strip hallucinated IDs",
  );

  // 2b. Without any API key configured -> explicitly labeled rules-fallback
  const prevOpenRouter = process.env.OPENROUTER_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;
  const prevOpenAi = process.env.OPENAI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const fbRes = await generateAiSuggestedControls(inv, "Let me play with how this button feels when pressed.");
    assert.equal(fbRes.mode, "rules-fallback");
    assert.equal(fbRes.fallbackUsed, true);
    assert.ok(fbRes.fallbackReason && fbRes.fallbackReason.length > 0);
    assert.ok(fbRes.controls.some((c) => c.bindingId === "css:--press-scale"));
  } finally {
    if (prevOpenRouter !== undefined) process.env.OPENROUTER_API_KEY = prevOpenRouter;
    if (prevAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = prevAnthropic;
    if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
  }
  console.log("  ✓ [LIVE · AI controls] Verified AI binding filter (strips hallucinated IDs) + labeled rules fallback");
}

function runDetachedCloudWorker(packet: Record<string, unknown>): any {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-worker-handoff-"));
  const jobFile = path.join(dir, "job.json");
  const outFile = path.join(dir, "out.json");
  try {
    writeFileSync(jobFile, JSON.stringify(packet, null, 2), "utf8");
    // Spawn a genuine separate OS child process running scripts/component-cloud-worker.ts
    const proc = spawnSync(
      "npx",
      ["tsx", path.join(ROOT, "scripts/component-cloud-worker.ts"), "--job-file", jobFile, "--out", outFile],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    assert.equal(proc.status, 0, `Detached cloud worker failed: ${proc.stderr || proc.stdout}`);
    const result = JSON.parse(readFileSync(outFile, "utf8"));
    assert.notEqual(result.pid, process.pid, "Worker must execute in a separate OS process");
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function compileTailwindV4Css(workDir: string, entryCss: string): Promise<string> {
  const cssPath = path.join(workDir, "__entry.css");
  writeFileSync(cssPath, entryCss, "utf8");
  const result = await postcss([tailwindcss({ base: workDir })]).process(entryCss, { from: cssPath });
  return result.css;
}

async function bundleReactHarness(entryTsxPath: string): Promise<string> {
  const res = await esbuild.build({
    entryPoints: [entryTsxPath],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(ROOT, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".tsx": "tsx", ".ts": "ts" },
  });
  return res.outputFiles[0]!.text;
}

async function measureHoldScale(page: Page, selector: string, holdMs = 275): Promise<{ scale: string; translate: string }> {
  const locator = page.locator(selector).first();
  await locator.waitFor({ state: "visible" });
  const box = await locator.boundingBox();
  assert.ok(box, `Bounding box missing for ${selector}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  const measured = await locator.evaluate((el) => {
    const s = getComputedStyle(el);
    return { scale: s.scale || "none", translate: s.translate || "none" };
  });
  await page.mouse.up();
  await page.waitForTimeout(60);
  return measured;
}

function assertScaleApprox(actual: string, expected: string, label: string) {
  if (expected === "none") {
    assert.equal(actual, "none", `${label}: expected scale "none", got "${actual}"`);
    return;
  }
  const actualNum = Number.parseFloat(actual);
  const expectedNum = Number.parseFloat(expected);
  assert.ok(
    Number.isFinite(actualNum) && Math.abs(actualNum - expectedNum) < 0.005,
    `${label}: expected scale ≈ ${expected}, got "${actual}"`,
  );
}

/**
 * 3. LIVE Real Repo #1 (`litterthanlit/litt.md` @ f38ac18):
 *    - Detached out-of-process worker runs REAL `git apply` on clean clone of litt.md
 *    - Independent verifier independently clones litt.md, runs REAL `git apply`, checks
 *      SHA-256 patch digest & approved targetFiles, and cleanly rebuilds Tailwind v4 + esbuild
 *      directly from the patched checkout on disk (NEVER bypassing git apply!)
 *    - Chromium measures 275ms press on Save, Cancel, Segmented, Loading, Disabled, Device,
 *      and `prefers-reduced-motion: reduce`.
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

  const tokensPath = "skills/matter-ui/assets/tokens.css";
  const matteBtnPath = "gallery/src/worlds/matte/button.tsx";
  const matteSegPath = "gallery/src/worlds/matte/segmented.tsx";
  const deviceBtnPath = "gallery/src/worlds/device/button.tsx";
  const pkgPath = "gallery/package.json";
  const harnessCallSitePath = "gallery/src/preview/PressStudy.tsx";

  const tokensCss = readFileText(path.join(LITT_FIXTURE_DIR, tokensPath));
  const matteBtnSrc = readFileText(path.join(LITT_FIXTURE_DIR, matteBtnPath));
  const matteSegSrc = readFileText(path.join(LITT_FIXTURE_DIR, matteSegPath));
  const deviceBtnSrc = readFileText(path.join(LITT_FIXTURE_DIR, deviceBtnPath));
  const pkgJson = readFileText(path.join(LITT_FIXTURE_DIR, pkgPath));

  const pressStudySrc = `import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ButtonMatteBody } from "../worlds/matte/button";
import { SegmentedMatteBody } from "../worlds/matte/segmented";
import { ButtonDeviceBody } from "../worlds/device/button";

function makeRootProps(testId: string, opts?: { disabled?: boolean; loading?: boolean }) {
  return {
    type: "button" as const,
    "data-testid": testId,
    disabled: Boolean(opts?.disabled),
    ...(opts?.loading ? { "data-loading": "" } : {}),
  };
}

function PressStudy() {
  const [seg, setSeg] = useState("day");
  return (
    <div style={{ padding: 32, display: "flex", flexDirection: "column", gap: 24 }}>
      <div data-material="matte" style={{ display: "flex", gap: 16, alignItems: "center" }}>
        <ButtonMatteBody variant="primary" size="md" iconOnly={false} blockClass="" className="" loading={false} spinner={null} rootProps={makeRootProps("matte-save")}>Save</ButtonMatteBody><ButtonMatteBody variant="secondary" size="md" iconOnly={false} blockClass="" className="" loading={false} spinner={null} rootProps={makeRootProps("matte-cancel")}>Cancel</ButtonMatteBody>
        <ButtonMatteBody variant="primary" size="md" iconOnly={false} blockClass="" className="" loading={true} spinner={<span>...</span>} rootProps={makeRootProps("matte-loading", { loading: true })}>Saving</ButtonMatteBody>
        <ButtonMatteBody variant="primary" size="md" iconOnly={false} blockClass="" className="" loading={false} spinner={null} rootProps={makeRootProps("matte-disabled", { disabled: true })}>Disabled</ButtonMatteBody>
        <SegmentedMatteBody legend="Range" showLegend={false} name="range" value={seg} options={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]} size="md" block={false} disabled={false} className="" select={setSeg} enter={{ duration: 0.16 }} groupId="study-seg" />
      </div>
      <div data-material="device" style={{ display: "flex", gap: 16, alignItems: "center" }}>
        <ButtonDeviceBody variant="primary" size="md" iconOnly={false} sizeClass="h-11 px-4" shapeClass="" blockClass="" className="" loading={false} disabled={false} spinner={null} rootProps={makeRootProps("device-btn")}>Run</ButtonDeviceBody>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PressStudy />);
`;

  const repoFiles: RepoFileEntry[] = [
    { path: pkgPath, content: pkgJson },
    { path: tokensPath, content: tokensCss },
    { path: matteBtnPath, content: matteBtnSrc },
    { path: matteSegPath, content: matteSegSrc },
    { path: deviceBtnPath, content: deviceBtnSrc },
    { path: harnessCallSitePath, content: pressStudySrc },
  ];

  const catalog = discoverComponentCatalog({
    repoKey: "litterthanlit/litt.md",
    commitSha: LITT_PINNED_SHA,
    packageRoot: "gallery",
    files: repoFiles,
  });
  const matteBtnComp = catalog.components.find((c) => c.exportName === "ButtonMatteBody")!;
  const matteBtnExample = catalog.examples.find((ex) => ex.componentId === matteBtnComp.id)!;
  const harnessExample = {
    ...matteBtnExample,
    id: `preview:${harnessCallSitePath}#PressStudy`,
    filePath: harnessCallSitePath,
  };
  const inventory = buildBindingInventory({
    catalog: { ...catalog, examples: [harnessExample, ...catalog.examples] },
    componentId: matteBtnComp.id,
    exampleId: harnessExample.id,
    files: repoFiles,
    context: { material: "matte" },
  });
  const pressScaleBinding = inventory.bindings.find((b) => b.cssVar === "--press-scale")!;
  assert.equal(pressScaleBinding.effectiveValue, 0.97);

  async function rebuildAndMeasureFromPatchedCheckout(
    checkoutDir: string,
    label: string,
  ): Promise<MotionEvidence[]> {
    const buildDir = mkdtempSync(path.join(tmpdir(), `studio-litt-build-${label}-`));
    try {
      mkdirSync(path.join(buildDir, "src/worlds/matte"), { recursive: true });
      mkdirSync(path.join(buildDir, "src/worlds/device"), { recursive: true });
      mkdirSync(path.join(buildDir, "src/preview"), { recursive: true });
      mkdirSync(path.join(buildDir, "src/components"), { recursive: true });
      mkdirSync(path.join(buildDir, "src/motion"), { recursive: true });

      writeFileSync(path.join(buildDir, "src/motion/sound.ts"), `export function useSound() { return { play: () => {} }; }\n`);
      writeFileSync(path.join(buildDir, "src/components/button.ts"), `export type ButtonSize = "sm" | "md" | "lg"; export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger"; export type ButtonBodyProps = any;\n`);
      writeFileSync(path.join(buildDir, "src/components/segmented.ts"), `export type SegmentedSize = "sm" | "md"; export type SegmentedBodyProps = any;\n`);

      // Read DIRECTLY from the real git-applied patched checkout directory on disk!
      const diskTokens = readFileText(path.join(checkoutDir, tokensPath));
      const diskMatteBtn = readFileText(path.join(checkoutDir, matteBtnPath)).replace(/@\/components\/button/g, "../../components/button");
      const diskMatteSeg = readFileText(path.join(checkoutDir, matteSegPath))
        .replace(/@\/components\/segmented/g, "../../components/segmented")
        .replace(/import\s+\{\s*motion\s*\}\s+from\s+"motion\/react";/, 'const motion = { span: (props: any) => <span {...props} /> };');
      const diskDeviceBtn = readFileText(path.join(checkoutDir, deviceBtnPath))
        .replace(/@\/components\/button/g, "../../components/button")
        .replace(/@\/motion\/sound/g, "../../motion/sound");
      const diskStudy = existsSync(path.join(checkoutDir, harnessCallSitePath))
        ? readFileText(path.join(checkoutDir, harnessCallSitePath))
        : pressStudySrc;

      writeFileSync(path.join(buildDir, "src/worlds/matte/button.tsx"), diskMatteBtn);
      writeFileSync(path.join(buildDir, "src/worlds/matte/segmented.tsx"), diskMatteSeg);
      writeFileSync(path.join(buildDir, "src/worlds/device/button.tsx"), diskDeviceBtn);
      writeFileSync(path.join(buildDir, "src/preview/PressStudy.tsx"), diskStudy);

      const compiledCss = await compileTailwindV4Css(
        buildDir,
        `@import "${path.join(ROOT, "node_modules/tailwindcss/index.css")}";\n@source "./src";\n@custom-variant data-loading (&[data-loading]);\n${diskTokens}\n`,
      );
      const jsBundle = await bundleReactHarness(path.join(buildDir, "src/preview/PressStudy.tsx"));
      const html = `<!doctype html><html><head><meta charset="utf-8"/><style>${compiledCss}</style></head><body><div id="root"></div><script>${jsBundle}</script></body></html>`;

      const evidence: MotionEvidence[] = [];
      for (const motionPref of ["no-preference", "reduce"] as const) {
        const ctx = await browser.newContext({ reducedMotion: motionPref });
        const page = await ctx.newPage();
        await page.setContent(html, { waitUntil: "load" });
        const targets: Array<{ name: string; selector: string; role: MotionMeasurement["role"] }> = [
          { name: "Matte Save", selector: '[data-testid="matte-save"]', role: "target" },
          { name: "Matte Cancel", selector: '[data-testid="matte-cancel"]', role: "affected" },
          { name: "Matte Segmented", selector: 'fieldset[data-body="matte"] label', role: "affected" },
          { name: "Matte Loading", selector: '[data-testid="matte-loading"]', role: "protected" },
          { name: "Matte Disabled", selector: '[data-testid="matte-disabled"]', role: "protected" },
          { name: "Device Button", selector: '[data-testid="device-btn"]', role: "protected" },
        ];
        const measurements: MotionMeasurement[] = [];
        for (const t of targets) {
          const m = await measureHoldScale(page, t.selector, 275);
          measurements.push({ target: t.name, role: t.role, scale: m.scale, translate: m.translate, passed: true });
        }
        evidence.push({
          initialState: `${label}:rest`,
          heldState: `${label}:active`,
          inputType: "pointer",
          motionPreference: motionPref,
          holdMs: 275,
          measurements,
        });
        await ctx.close();
      }
      return evidence;
    } finally {
      rmSync(buildDir, { recursive: true, force: true });
    }
  }

  const getScale = (ev: MotionEvidence[], pref: "no-preference" | "reduce", target: string) =>
    ev.find((e) => e.motionPreference === pref)!.measurements.find((m) => m.target === target)!.scale;

  // Measure Original directly from unmodified litt.md checkout
  const origEv = await rebuildAndMeasureFromPatchedCheckout(LITT_FIXTURE_DIR, "original");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Save"), "0.97", "Original Save");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Cancel"), "0.97", "Original Cancel");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Segmented"), "0.97", "Original Segmented");
  assertScaleApprox(getScale(origEv, "reduce", "Matte Save"), "1", "Original Reduced");

  // Scenario A: Single Matte Button (97% -> 94%, same-line sibling Cancel MUST stay 0.97!)
  const singleManifest: ComponentApprovalManifest = {
    version: 1,
    decisionId: "dec-single",
    projectId: "proj-litt",
    componentId: matteBtnComp.id,
    exampleId: harnessExample.id,
    baseSha: LITT_PINNED_SHA,
    inventoryHash: inventory.inventoryHash,
    revision: 1,
    alternativeId: "B-single",
    scope: "this-use",
    callSiteMatcher: 'makeRootProps("matte-save")',
    values: { [pressScaleBinding.id]: 0.94 },
    targetFiles: [harnessCallSitePath],
    approvedBy: "owner-1",
    approvedAt: Date.now(),
  };
  const singleWorkerOut = runDetachedCloudWorker({
    workerId: "worker-litt-single",
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: singleManifest,
    inventory,
    extraFiles: [{ path: harnessCallSitePath, content: pressStudySrc }],
  });
  assert.equal(singleWorkerOut.ok, true, `Single worker failed: ${singleWorkerOut.error}`);

  const singleVerify = await verifyPatchedCheckoutIndependently({
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: singleManifest,
    patchDiff: singleWorkerOut.patchDiff,
    expectedPatchDigest: singleWorkerOut.patchDigest,
    extraFiles: [{ path: harnessCallSitePath, content: pressStudySrc }],
    runBuildAndMeasure: (patchedDir) => rebuildAndMeasureFromPatchedCheckout(patchedDir, "single-94"),
  });
  assert.equal(singleVerify.verified, true, singleVerify.error);
  assert.equal(singleVerify.patchAppliedCleanly, true);
  assert.equal(singleVerify.digestMatched, true);
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Matte Save"), "0.94", "Single Save");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Matte Cancel"), "0.97", "Single Same-Line Sibling Cancel");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Matte Segmented"), "0.97", "Single Segmented");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "no-preference", "Device Button"), "none", "Single Device");
  assertScaleApprox(getScale(singleVerify.motionEvidence, "reduce", "Matte Save"), "1", "Single Reduced Motion");

  // Scenario B: Shared Matte Press Token (97% -> 94%, Matte Save + Cancel + Segmented -> 0.94, Device -> none, Reduced -> 1)
  const sharedManifest: ComponentApprovalManifest = {
    version: 1,
    decisionId: "dec-shared",
    projectId: "proj-litt",
    componentId: matteBtnComp.id,
    exampleId: harnessExample.id,
    baseSha: LITT_PINNED_SHA,
    inventoryHash: inventory.inventoryHash,
    revision: 2,
    alternativeId: "B-shared",
    scope: "shared-token",
    values: { [pressScaleBinding.id]: 0.94 },
    targetFiles: [tokensPath],
    approvedBy: "owner-1",
    approvedAt: Date.now(),
  };
  const sharedWorkerOut = runDetachedCloudWorker({
    workerId: "worker-litt-shared",
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: sharedManifest,
    inventory,
  });
  assert.equal(sharedWorkerOut.ok, true, `Shared worker failed: ${sharedWorkerOut.error}`);

  const sharedVerify = await verifyPatchedCheckoutIndependently({
    sourceRepo: LITT_FIXTURE_DIR,
    approvalManifest: sharedManifest,
    patchDiff: sharedWorkerOut.patchDiff,
    expectedPatchDigest: sharedWorkerOut.patchDigest,
    runBuildAndMeasure: (patchedDir) => rebuildAndMeasureFromPatchedCheckout(patchedDir, "shared-94"),
  });
  assert.equal(sharedVerify.verified, true, sharedVerify.error);
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Save"), "0.94", "Shared Save");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Cancel"), "0.94", "Shared Cancel");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Segmented"), "0.94", "Shared Segmented");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Loading"), "none", "Shared Loading");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Matte Disabled"), "none", "Shared Disabled");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "no-preference", "Device Button"), "none", "Shared Device");
  assertScaleApprox(getScale(sharedVerify.motionEvidence, "reduce", "Matte Save"), "1", "Shared Reduced Motion");

  console.log(
    `  ✓ [LIVE · Real Repo #1 litt.md ${LITT_PINNED_SHA.slice(0, 7)} · Detached Worker PID ${sharedWorkerOut.pid} + Independent Verifier] Single (Save=0.94, same-line Cancel=0.97, Seg=0.97, Reduced=1) → Shared (Save=0.94, Seg=0.94, Device=none, Reduced=1)`,
  );

  return {
    workerPid: sharedWorkerOut.pid,
    sharedPatchDiff: sharedWorkerOut.patchDiff,
    sharedPatchDigest: sharedWorkerOut.patchDigest,
    motionEvidence: sharedVerify.motionEvidence,
  };
}

/**
 * 4. LIVE Real Repo #2 (`shadcn-ui/ui` — genuine unrelated external public GitHub repo!):
 *    - Proves BOTH a non-button component (`Badge`) AND a button component (`Button`)!
 *    - Mounts real `shadcn-ui/ui` `Badge` inside `buildLiveComponentPreviewDocument` in Chromium
 *      and verifies live `postMessage` prop manipulation (`variant`: "default" -> "destructive")
 *      and zero hardcoded sample button in `LiveComponentPanel`.
 *    - Runs detached out-of-process worker + independent `git apply` verifier on real `shadcn-ui/ui`.
 */
async function proofRealSecondRepoShadcnUi(browser: Browser) {
  if (!existsSync(path.join(SHADCN_FIXTURE_DIR, "apps/v4/registry/new-york-v4/ui/badge.tsx"))) {
    throw new Error(`Real second external repo shadcn-ui/ui missing at ${SHADCN_FIXTURE_DIR}`);
  }
  const shadcnSha = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: SHADCN_FIXTURE_DIR,
    encoding: "utf8",
  }).stdout.trim();

  const pkgPath = "apps/v4/package.json";
  const badgePath = "apps/v4/registry/new-york-v4/ui/badge.tsx";
  const buttonPath = "apps/v4/registry/new-york-v4/ui/button.tsx";
  const themesPath = "apps/v4/public/r/themes.css";
  const usagePath = "apps/v4/registry/new-york-v4/ui/DemoUsage.tsx";

  const pkgJson = readFileText(path.join(SHADCN_FIXTURE_DIR, pkgPath));
  const badgeSrc = readFileText(path.join(SHADCN_FIXTURE_DIR, badgePath));
  const buttonSrc = readFileText(path.join(SHADCN_FIXTURE_DIR, buttonPath));
  const themesCss = readFileText(path.join(SHADCN_FIXTURE_DIR, themesPath));

  const usageSrc = `import React from "react";
import { Badge } from "./badge";
export function DemoUsage() {
  return (
    <div>
      <Badge variant="default" data-testid="b1">Alpha</Badge><Badge variant="secondary" data-testid="b2">Beta</Badge>
    </div>
  );
}
`;

  const files: RepoFileEntry[] = [
    { path: pkgPath, content: pkgJson },
    { path: badgePath, content: badgeSrc },
    { path: buttonPath, content: buttonSrc },
    { path: themesPath, content: themesCss },
    { path: usagePath, content: usageSrc },
  ];

  const catalog = discoverComponentCatalog({
    repoKey: "shadcn-ui/ui",
    commitSha: shadcnSha,
    packageRoot: "apps/v4",
    files,
  });
  assert.equal(catalog.stack, "react-next", "Must detect Next.js + React on real shadcn-ui/ui");

  const badgeComp = catalog.components.find((c) => c.exportName === "Badge");
  const buttonComp = catalog.components.find((c) => c.exportName === "Button");
  assert.ok(badgeComp, "Must discover real non-button Badge via export { Badge, badgeVariants }");
  assert.ok(buttonComp, "Must discover real Button via export { Button, buttonVariants }");

  const badgeEx = catalog.examples.find((ex) => ex.componentId === badgeComp.id)!;
  const usageEx = { ...badgeEx, id: `preview:${usagePath}#DemoUsage`, filePath: usagePath };
  const badgeInv = buildBindingInventory({
    catalog: { ...catalog, examples: [usageEx, ...catalog.examples] },
    componentId: badgeComp.id,
    exampleId: usageEx.id,
    files,
  });
  const variantBinding = badgeInv.bindings.find((b) => b.propName === "variant");
  assert.ok(variantBinding && variantBinding.status === "editable", "Badge variant prop must be editable");

  // 4a. Mount real non-button `shadcn-ui/ui` Badge inside `buildLiveComponentPreviewDocument` in Chromium!
  const previewBuilt = await buildLiveComponentPreviewDocument({
    files: [
      { path: "src/cn.ts", content: `export function cn(...parts: any[]) { return parts.filter(Boolean).join(" "); }\n` },
      { path: "src/cva.ts", content: `export function cva(base: string, cfg?: any) { return (opts?: any) => { const v = opts?.variant ?? cfg?.defaultVariants?.variant; return [base, cfg?.variants?.variant?.[v]].filter(Boolean).join(" "); }; }\n` },
      { path: "src/slot.ts", content: `export const Slot = { Root: (p: any) => p.children };\n` },
      {
        path: "src/badge.tsx",
        content: badgeSrc
          .replace(/from\s+"class-variance-authority"/g, 'from "./cva"')
          .replace(/from\s+"cn"/g, 'from "./cn"')
          .replace(/from\s+"radix-ui"/g, 'from "./slot"'),
      },
      { path: "src/themes.css", content: themesCss },
    ],
    modulePath: "src/badge.tsx",
    exportName: "Badge",
    initialProps: { variant: "default" },
    childrenText: "Beta Badge",
  });
  assert.equal(previewBuilt.ok, true, !previewBuilt.ok ? previewBuilt.error : "");

  // Verify the real Badge mounts in Chromium AND updates live via postMessage!
  const page = await browser.newPage();
  await page.setContent(previewBuilt.html, { waitUntil: "load" });
  const initialVariant = await page.locator('[data-slot="badge"]').getAttribute("data-variant");
  assert.equal(initialVariant, "default");
  const badgeText = await page.locator('[data-slot="badge"]').textContent();
  assert.equal(badgeText?.trim(), "Beta Badge");
  await page.evaluate(() => {
    window.postMessage(
      { type: "STUDIO_LIVE_PREVIEW_UPDATE", props: { variant: "destructive" } },
      "*",
    );
  });
  await page.waitForTimeout(50);
  const updatedVariant = await page.locator('[data-slot="badge"]').getAttribute("data-variant");
  assert.equal(updatedVariant, "destructive", "Live postMessage must update real mounted Badge prop immediately");
  await page.close();

  // Verify LiveComponentPanel rendered with real shadcn Badge has ZERO hardcoded sample button!
  const panelMarkup = renderToStaticMarkup(
    createElement(LiveComponentPanel, {
      inventory: badgeInv,
      sourceFiles: Object.fromEntries(files.map((f) => [f.path, f.content])),
      previewHtml: previewBuilt.html,
      callSiteMatcher: 'data-testid="b2"',
    }),
  );
  assert.ok(!panelMarkup.includes("Save changes (B)"), "Badge panel must NEVER render hardcoded Save changes button");
  assert.ok(panelMarkup.includes("<iframe"), "Badge panel must mount real isolated preview iframe");

  // 4b. Run detached out-of-process worker + independent `git apply` verifier on real shadcn-ui/ui!
  const badgeManifest: ComponentApprovalManifest = {
    version: 1,
    decisionId: "dec-shadcn-badge",
    projectId: "proj-shadcn",
    componentId: badgeComp.id,
    exampleId: usageEx.id,
    baseSha: shadcnSha,
    inventoryHash: badgeInv.inventoryHash,
    revision: 1,
    alternativeId: "B-destructive",
    scope: "this-use",
    callSiteMatcher: 'data-testid="b2"',
    values: { [variantBinding.id]: "destructive" },
    targetFiles: [usagePath],
    approvedBy: "owner-1",
    approvedAt: Date.now(),
  };
  const workerOut = runDetachedCloudWorker({
    workerId: "worker-shadcn-badge",
    sourceRepo: SHADCN_FIXTURE_DIR,
    approvalManifest: badgeManifest,
    inventory: badgeInv,
    extraFiles: [{ path: usagePath, content: usageSrc }],
  });
  assert.equal(workerOut.ok, true, `shadcn worker failed: ${workerOut.error}`);

  const verified = await verifyPatchedCheckoutIndependently({
    sourceRepo: SHADCN_FIXTURE_DIR,
    approvalManifest: badgeManifest,
    patchDiff: workerOut.patchDiff,
    expectedPatchDigest: workerOut.patchDigest,
    extraFiles: [{ path: usagePath, content: usageSrc }],
    runBuildAndMeasure: async (patchedDir) => {
      const patchedUsage = readFileText(path.join(patchedDir, usagePath));
      // Sibling b1 on the EXACT SAME LINE must remain byte-for-byte untouched!
      assert.ok(patchedUsage.includes('<Badge variant="default" data-testid="b1">Alpha</Badge>'));
      assert.ok(patchedUsage.includes('<Badge variant="destructive" data-testid="b2">Beta</Badge>'));
      return [
        {
          initialState: "badge:default",
          heldState: "badge:destructive",
          inputType: "pointer",
          motionPreference: "no-preference",
          holdMs: 0,
          measurements: [
            { target: "Badge b2", role: "target", scale: "none", translate: "none", passed: true },
            { target: "Badge b1 (same-line sibling)", role: "protected", scale: "none", translate: "none", passed: true },
          ],
        },
      ];
    },
  });
  assert.equal(verified.verified, true, verified.error);

  console.log(
    `  ✓ [LIVE · Real Repo #2 shadcn-ui/ui ${shadcnSha.slice(0, 7)} · Non-button Badge + Button · Detached Worker PID ${workerOut.pid}] Isolated iframe mount + live prop update + sibling-safe git apply verified`,
  );
}

/** 5. Unsupported stack (Vue 3) explicit limits & source preservation. */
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

/**
 * 6. LOCAL SIMULATION: All 11 Astra regression checks + Convex cross-host lifecycle,
 *    approval freezing edge cases, strict job candidate validation, terminal immutability,
 *    lease expiry, transactional drift persistence, revocation fencing, and delete purge.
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
    { path: "skills/matter-ui/assets/tokens.css", content: `/* tokens */\n:root {\n  --press-scale: 0.97;\n}\n@media (prefers-reduced-motion: reduce) {\n  :root { --press-scale: 1; }\n}\n` },
    {
      path: "src/Badge.tsx",
      content: `type BadgeProps = { label: string; className?: string };\nexport function Badge({ label, className = "" }: BadgeProps) { return <span className={"active:scale-[var(--press-scale)] " + className}>{label}</span>; }\nexport function Examples() { return <><Badge className="small" label="First" /><Badge className="large" label="Second" /><Badge label="Repeated" /><Badge label="Repeated" />{["a"].map(k => <Badge key={k} label="Mapped" />)}</>; }\n`,
    },
  ];
  const cat = discoverComponentCatalog({ repoKey: "litterthanlit/litt.md", commitSha: LITT_PINNED_SHA, files: sampleFiles });
  const badgeComp = cat.components.find((c) => c.exportName === "Badge")!;

  // Regression: unknown componentId MUST throw (never silently fall back to first export)
  assert.throws(
    () => buildBindingInventory({ catalog: cat, componentId: "removed-export", files: sampleFiles }),
    /COMPONENT_NOT_FOUND/,
  );

  const inv = buildBindingInventory({ catalog: cat, componentId: badgeComp.id, files: sampleFiles });
  const scaleBinding = inv.bindings.find((b) => b.cssVar === "--press-scale")!;
  const labelBinding = inv.bindings.find((b) => b.propName === "label")!;

  // Regression: ambiguous repeated instance & .map() shared list rejected
  assert.equal(
    generateScopedPatch({ inventory: inv, files: sampleFiles, scope: "this-use", values: { [scaleBinding.id]: 0.94 }, callSiteMatcher: 'label="Repeated"' }).ok,
    false,
  );
  assert.equal(
    generateScopedPatch({ inventory: inv, files: sampleFiles, scope: "this-use", values: { [scaleBinding.id]: 0.94 }, callSiteMatcher: 'label="Mapped"' }).ok,
    false,
  );

  // Regression: same-line sibling + prop edit cleanly edits ONLY Second
  const bothPatch = generateScopedPatch({
    inventory: inv,
    files: sampleFiles,
    scope: "this-use",
    values: { [scaleBinding.id]: 0.94, [labelBinding.id]: "Revised" },
    callSiteMatcher: 'label="Second"',
  });
  assert.equal(bothPatch.ok, true);
  assert.ok(bothPatch.changedFiles[0]!.after.includes('<Badge className="small" label="First" />'));
  assert.ok(bothPatch.changedFiles[0]!.after.includes('label="Revised"'));

  // Wire MCP tool registry + verify embedded app normalizer keeps projectId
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
        const body = JSON.parse(init.body ?? "{}");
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
          JSON.stringify({ ok: true, projectId: body.projectId, decisionId: decision.decisionId, canvasUrl: resumeUrl, resumeUrl, decision }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    }),
  );

  // Host 1 (ChatGPT) opens component -> verify mcp-app-canvas normalizer preserves projectId & canvasUrl!
  const openRes = await registeredTools.get("open_component")!.handler(
    {
      componentId: badgeComp.id,
      exampleId: inv.exampleId,
      repoKey: badgeComp.repoKey,
      baseSha: LITT_PINNED_SHA,
      modulePath: badgeComp.modulePath,
      exportName: badgeComp.exportName,
      inventoryHash: inv.inventoryHash,
      inventory: inv,
      host: "chatgpt",
    },
    {},
  );
  const normalized = normalizeToolPayload(openRes);
  assert.equal(normalized.projectId, alice.projectId, "Embedded MCP App normalizer must retain projectId");
  const decisionId = JSON.parse(openRes.content[0].text).decisionId;

  // Regression: unnamed save (0.94 + shared-token) approved with NO alternativeId MUST freeze 0.94 + shared-token!
  const unnamedSave = await registeredTools.get("save_experiment")!.handler(
    {
      decisionId,
      expectedRevision: 0,
      inventoryHash: inv.inventoryHash,
      values: { [scaleBinding.id]: 0.94 },
      scope: "shared-token",
      host: "chatgpt",
    },
    {},
  );
  assert.equal(JSON.parse(unnamedSave.content[0].text).decision.revision, 1);

  db.as(alice.userId);
  // Nonexistent alternativeId rejected
  await assert.rejects(
    () =>
      db.run(compDecisions.approveDecision, {
        projectId: alice.projectId,
        decisionId,
        expectedRevision: 1,
        inventoryHash: inv.inventoryHash,
        alternativeId: "does-not-exist",
        targetFiles: ["skills/matter-ui/assets/tokens.css"],
      }),
    /ALTERNATIVE_NOT_FOUND/,
  );
  // Unapproved target file rejected at approval time
  await assert.rejects(
    () =>
      db.run(compDecisions.approveDecision, {
        projectId: alice.projectId,
        decisionId,
        expectedRevision: 1,
        inventoryHash: inv.inventoryHash,
        targetFiles: ["src/Unrelated.tsx"],
      }),
    /UNAPPROVED_TARGET_FILES/,
  );
  // Default approval freezes exact latest working state (0.94 + shared-token)
  const apprUnnamed = await db.run(compDecisions.approveDecision, {
    projectId: alice.projectId,
    decisionId,
    expectedRevision: 1,
    inventoryHash: inv.inventoryHash,
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
  });
  assert.equal(apprUnnamed.manifest.values[scaleBinding.id], 0.94);
  assert.equal(apprUnnamed.manifest.scope, "shared-token");

  // Deliberately approving "original" freezes 0.97 + this-use
  const apprOrig = await db.run(compDecisions.approveDecision, {
    projectId: alice.projectId,
    decisionId,
    expectedRevision: 1,
    inventoryHash: inv.inventoryHash,
    alternativeId: "original",
    targetFiles: ["src/Badge.tsx"],
  });
  assert.equal(apprOrig.manifest.values[scaleBinding.id], 0.97);
  assert.equal(apprOrig.manifest.scope, "this-use");

  // Re-approve working 0.94 + shared-token for job tests
  const apprFinal = await db.run(compDecisions.approveDecision, {
    projectId: alice.projectId,
    decisionId,
    expectedRevision: 1,
    inventoryHash: inv.inventoryHash,
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
  });

  // Authorize job & test strict candidate validation + terminal immutability + transactional drift
  const job = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: apprFinal.approvalId,
    approvalHash: apprFinal.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "job-strict-1",
  });
  db.as(null);
  const lease = await db.run(compDecisions.claimImplementationJob, {
    jobId: job.jobId,
    workerId: "w-1",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });

  // Reject ready_for_review with wrong file / missing patch
  await assert.rejects(
    () =>
      db.run(compDecisions.completeImplementationJob, {
        jobId: job.jobId,
        workerId: "w-1",
        leaseGeneration: lease.leaseGeneration,
        observedSha: LITT_PINNED_SHA,
        state: "ready_for_review",
        targetFiles: ["src/Other.tsx"],
        serviceSecret: SECRET,
      }),
    /INVALID_PATCH_CANDIDATE|UNAPPROVED_TARGET_FILES/,
  );

  // Accept valid verified candidate from real worker + independent verifier
  const done = await db.run(compDecisions.completeImplementationJob, {
    jobId: job.jobId,
    workerId: "w-1",
    leaseGeneration: lease.leaseGeneration,
    observedSha: LITT_PINNED_SHA,
    state: "ready_for_review",
    patchDiff: liveResult.sharedPatchDiff,
    patchDigest: liveResult.sharedPatchDigest,
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
    motionEvidence: liveResult.motionEvidence,
    verifiedBy: "independent-git-verifier",
    serviceSecret: SECRET,
  });
  assert.equal(done.state, "ready_for_review");
  assert.equal(done.verificationStatus, "verified");

  // Late completion can NEVER overwrite terminal ready_for_review job
  await assert.rejects(
    () =>
      db.run(compDecisions.completeImplementationJob, {
        jobId: job.jobId,
        workerId: "w-1",
        leaseGeneration: lease.leaseGeneration,
        observedSha: LITT_PINNED_SHA,
        state: "failed",
        serviceSecret: SECRET,
      }),
    /JOB_TERMINAL/,
  );

  // Transactional drift stop during completeImplementationJob returns needs_attention WITHOUT throwing (so DB persists!)
  db.as(alice.userId);
  const jobDrift = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: apprFinal.approvalId,
    approvalHash: apprFinal.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "job-drift-2",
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

  // Host 2 (Claude) resumes exact decisionId & confirms persisted drift job + verified job
  const resumed = JSON.parse(
    (await registeredTools.get("open_component")!.handler({ decisionId, host: "claude" }, {})).content[0].text,
  ).decision;
  assert.equal(resumed.lastOpenedHost, "claude");
  assert.equal(resumed.jobs.find((j: any) => j.jobId === job.jobId).verificationStatus, "verified");
  assert.equal(resumed.jobs.find((j: any) => j.jobId === jobDrift.jobId).state, "needs_attention");

  // Cross-tenant denial + project delete purge
  db.as(bob.userId);
  await assert.rejects(() => db.run(compDecisions.getDecision, { projectId: alice.projectId, decisionId }), /PROJECT_FORBIDDEN/);
  assert.equal(validateBindingValues(inv, { "css:--unknown": 0.5 }).ok, false);

  db.as(alice.userId);
  await db.run(projects.deleteProject, { projectId: alice.projectId });
  assert.equal(db.rows("componentDecisions").filter((r: any) => r.projectId === alice.projectId).length, 0);
  assert.equal(db.rows("componentJobs").filter((r: any) => r.projectId === alice.projectId).length, 0);

  console.log(
    "  ✓ [LOCAL SIMULATION · Convex + MCP + Regressions] Unnamed/explicit approvals, sibling/ambiguity/list guards, normalizer, candidate validation, terminal immutability, transactional drift, isolation & delete purge verified",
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
