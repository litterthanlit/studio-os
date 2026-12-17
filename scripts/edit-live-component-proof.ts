/**
 * Executable proof gate — "Edit live component"
 *
 * Clearly distinguishes:
 *  1. [STATIC] Zero hardcoded repository/world names in lib/components/*
 *  2. [LIVE] Real `litterthanlit/litt.md` (pinned commit f38ac18) adapter discovery,
 *     AI Suggested controls, scoped patches (single Matte Button 97% -> 94%, then
 *     shared Matte press token 97% -> 94%), clean Tailwind v4 + esbuild rebuilds,
 *     and real Chromium 275ms press measurements (verifying Segmented, Device,
 *     disabled, loading, and prefers-reduced-motion: reduce).
 *  3. [LIVE] Unrelated React + Storybook + Vite repo (zero worlds) repeating the
 *     exact 97% -> 94% single-instance vs shared-token + reduced-motion proof in
 *     real Chromium.
 *  4. [LIVE] Unsupported stack (Vue 3) explicit limits & source preservation.
 *  5. [LOCAL SIMULATION] Real Convex handlers (FakeConvex) + MCP tool registry
 *     cross-host handoff (ChatGPT -> close all clients -> cloud worker -> resume in
 *     Claude/Antigravity), stop-on-drift, revocation fencing, owner-only approvals,
 *     reapproval superseding, cross-tenant isolation, and project delete purge.
 *
 * Run: npm run proof:edit-live-component
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import { chromium, type Browser, type Page } from "playwright";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "../lib/components/live-component-adapter";
import {
  defaultHostCompatibilityMatrix,
  generateScopedPatch,
  selectSuggestedControls,
  validateBindingValues,
} from "../lib/components/live-component-controls";
import type {
  MotionEvidence,
  MotionMeasurement,
  RepoFileEntry,
} from "../lib/components/live-component-types";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";

const ROOT = process.cwd();
const LITT_FIXTURE_DIR = process.env.LITT_MD_FIXTURE_DIR || "/tmp/litt-md-fixture";
const LITT_PINNED_SHA = "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-live-comp-secret";
const SECRET = "proof-live-comp-secret";

function readRepoFile(absPath: string): string {
  return readFileSync(absPath, "utf8");
}

/** 1. Static gate: adapter & control modules must NEVER hardcode litt.md world names. */
function proofZeroHardcodedWorlds() {
  const files = [
    "lib/components/live-component-types.ts",
    "lib/components/live-component-adapter.ts",
    "lib/components/live-component-controls.ts",
  ];
  const banned = /\b(matte|gloss|paper|heat|litt\.md|matter-ui)\b/i;
  for (const rel of files) {
    const src = readRepoFile(path.join(ROOT, rel));
    // Strip line/block comments before checking executable code.
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    const match = banned.exec(codeOnly);
    assert.equal(
      match,
      null,
      `Found hardcoded repo/world literal "${match?.[0]}" in ${rel}`,
    );
  }
  console.log("  ✓ [STATIC] Zero hardcoded litt.md worlds or repo names in lib/components/*");
}

async function compileTailwindV4Css(workDir: string, entryCss: string): Promise<string> {
  const cssPath = path.join(workDir, "__entry.css");
  writeFileSync(cssPath, entryCss, "utf8");
  const result = await postcss([tailwindcss({ base: workDir })]).process(entryCss, {
    from: cssPath,
  });
  return result.css;
}

async function bundleReactHarness(workDir: string, entryTsxPath: string): Promise<string> {
  const res = await esbuild.build({
    entryPoints: [entryTsxPath],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(ROOT, "node_modules")],
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    loader: {
      ".tsx": "tsx",
      ".ts": "ts",
    },
  });
  return res.outputFiles[0]!.text;
}

async function measureHoldScale(
  page: Page,
  selector: string,
  holdMs = 275,
): Promise<{ scale: string; translate: string }> {
  const locator = page.locator(selector).first();
  await locator.waitFor({ state: "visible" });
  const box = await locator.boundingBox();
  assert.ok(box, `Bounding box missing for ${selector}`);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  const measured = await locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      scale: style.scale || "none",
      translate: style.translate || "none",
    };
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
 * 2. LIVE proof on real `litterthanlit/litt.md` (`f38ac18`):
 *    - Discovers components & `[data-material]` contexts dynamically from source
 *    - Generates AI Suggested controls for press-feel intent
 *    - Builds 3 clean Tailwind v4 + esbuild bundles (Original, Single Matte Button 94%, Shared Matte Token 94%)
 *    - Measures exact computed `scale` in Chromium at 275ms pointer hold across Save, Cancel,
 *      Segmented, Loading, Disabled, Device Button, and `prefers-reduced-motion: reduce`.
 */
async function proofLiveLittMd(browser: Browser): Promise<MotionEvidence[]> {
  if (!existsSync(path.join(LITT_FIXTURE_DIR, "skills/matter-ui/assets/tokens.css"))) {
    throw new Error(
      `Real litt.md fixture not found at ${LITT_FIXTURE_DIR}. Clone litterthanlit/litt.md at ${LITT_PINNED_SHA} first.`,
    );
  }

  const tokensPath = "skills/matter-ui/assets/tokens.css";
  const matteBtnPath = "gallery/src/worlds/matte/button.tsx";
  const matteSegPath = "gallery/src/worlds/matte/segmented.tsx";
  const deviceBtnPath = "gallery/src/worlds/device/button.tsx";
  const pkgPath = "gallery/package.json";
  const harnessCallSitePath = "gallery/src/preview/PressStudy.tsx";

  const tokensCss = readRepoFile(path.join(LITT_FIXTURE_DIR, tokensPath));
  const matteBtnSrc = readRepoFile(path.join(LITT_FIXTURE_DIR, matteBtnPath));
  const matteSegSrc = readRepoFile(path.join(LITT_FIXTURE_DIR, matteSegPath));
  const deviceBtnSrc = readRepoFile(path.join(LITT_FIXTURE_DIR, deviceBtnPath));
  const pkgJson = readRepoFile(path.join(LITT_FIXTURE_DIR, pkgPath));

  // Realistic mount page using the REAL ButtonMatteBody, SegmentedMatteBody, and ButtonDeviceBody.
  const pressStudySrc = `
import React, { useState } from "react";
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
        <ButtonMatteBody variant="primary" size="md" iconOnly={false} blockClass="" className="" loading={false} spinner={null} rootProps={makeRootProps("matte-save")}>Save</ButtonMatteBody>
        <ButtonMatteBody variant="secondary" size="md" iconOnly={false} blockClass="" className="" loading={false} spinner={null} rootProps={makeRootProps("matte-cancel")}>Cancel</ButtonMatteBody>
        <ButtonMatteBody variant="primary" size="md" iconOnly={false} blockClass="" className="" loading={true} spinner={<span>...</span>} rootProps={makeRootProps("matte-loading", { loading: true })}>Saving</ButtonMatteBody>
        <ButtonMatteBody variant="primary" size="md" iconOnly={false} blockClass="" className="" loading={false} spinner={null} rootProps={makeRootProps("matte-disabled", { disabled: true })}>Disabled</ButtonMatteBody>
        <SegmentedMatteBody
          legend="Range"
          showLegend={false}
          name="range"
          value={seg}
          options={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]}
          size="md"
          block={false}
          disabled={false}
          className=""
          select={setSeg}
          enter={{ duration: 0.16 }}
          groupId="study-seg"
        />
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

  // 2a. Repo-independent discovery & inventory
  const catalog = discoverComponentCatalog({
    repoKey: "litterthanlit/litt.md",
    commitSha: LITT_PINNED_SHA,
    packageRoot: "gallery",
    files: repoFiles,
  });
  assert.equal(catalog.stack, "react-vite");
  const materialDim = catalog.contextDimensions.find((d) => d.key === "material");
  assert.ok(materialDim, "Must dynamically discover [data-material] context dimension from tokens.css");
  assert.ok(materialDim.options.includes("matte"), "Discovered material options must include matte");
  assert.ok(materialDim.options.includes("device"), "Discovered material options must include device");

  const matteBtnComp = catalog.components.find((c) => c.exportName === "ButtonMatteBody");
  assert.ok(matteBtnComp, "Must discover ButtonMatteBody from real litt.md");
  const matteBtnExample = catalog.examples.find((ex) => ex.componentId === matteBtnComp.id);
  assert.ok(matteBtnExample, "Must synthesize mount example for ButtonMatteBody");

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

  const pressScaleBinding = inventory.bindings.find((b) => b.cssVar === "--press-scale");
  assert.ok(pressScaleBinding, "Must bind --press-scale from tokens.css");
  assert.equal(pressScaleBinding.effectiveValue, 0.97, "Original Matte --press-scale must be 0.97");
  assert.ok(
    pressScaleBinding.stateGuards.includes("prefers-reduced-motion"),
    "Must detect prefers-reduced-motion guard on --press-scale",
  );
  assert.ok(
    pressScaleBinding.stateGuards.includes("disabled") &&
      pressScaleBinding.stateGuards.includes("loading"),
    "Must detect disabled and loading guards on ButtonMatteBody",
  );

  // Verify SegmentedMatteBody is flagged as an affected consumer on shared-token scope!
  const sharedScope = pressScaleBinding.scopes.find((s) => s.scope === "shared-token");
  assert.ok(sharedScope, "Must include shared-token scope");
  assert.ok(
    sharedScope.affectedConsumers.some((c) => c.filePath.endsWith("worlds/matte/segmented.tsx")),
    "shared-token scope must report Matte Segmented as an affected consumer",
  );
  assert.ok(
    !sharedScope.affectedConsumers.some((c) => c.filePath.endsWith("worlds/device/button.tsx")),
    "shared-token scope must NOT claim Device Button consumes Matte --press-scale",
  );

  // Verify AI Suggested controls for natural-language prompt
  const suggested = selectSuggestedControls(
    inventory,
    "Let me play with how this button feels when pressed.",
  );
  assert.ok(suggested.controls.length >= 2 && suggested.controls.length <= 5);
  assert.ok(
    suggested.controls.some((c) => c.bindingId === pressScaleBinding.id),
    "Suggested controls must include Press Scale",
  );
  const beyondSuggested = selectSuggestedControls(
    inventory,
    "Add a hold-to-confirm keyboard shortcut",
  );
  assert.ok(beyondSuggested.needsCodeAction, "Must flag needsCodeAction for new capabilities beyond controls");

  // 2b. Generate exact scoped patches using our production patcher!
  const singlePatch = generateScopedPatch({
    inventory,
    values: { [pressScaleBinding.id]: 0.94 },
    scope: "this-use",
    files: repoFiles,
    callSiteMatcher: 'makeRootProps("matte-save")',
  });
  assert.equal(singlePatch.ok, true, `Single-use patch failed: ${!singlePatch.ok ? singlePatch.error : ""}`);
  assert.equal(singlePatch.changedFiles.length, 1);
  assert.equal(singlePatch.changedFiles[0]!.path, harnessCallSitePath);

  const sharedPatch = generateScopedPatch({
    inventory,
    values: { [pressScaleBinding.id]: 0.94 },
    scope: "shared-token",
    files: repoFiles,
  });
  assert.equal(sharedPatch.ok, true, `Shared-token patch failed: ${!sharedPatch.ok ? sharedPatch.error : ""}`);
  assert.equal(sharedPatch.changedFiles.length, 1);
  assert.equal(sharedPatch.changedFiles[0]!.path, tokensPath);
  assert.match(sharedPatch.unifiedDiff, /-.*--press-scale:\s*0\.97;/);
  assert.match(sharedPatch.unifiedDiff, /\+.*--press-scale:\s*0\.94;/);

  // Helper to stage, cleanly rebuild Tailwind v4 + esbuild, and measure in real Chromium
  async function buildAndMeasureLittScenario(
    label: string,
    overrides: Record<string, string>,
  ): Promise<MotionEvidence[]> {
    const workDir = mkdtempSync(path.join(tmpdir(), `studio-litt-${label}-`));
    try {
      mkdirSync(path.join(workDir, "src/worlds/matte"), { recursive: true });
      mkdirSync(path.join(workDir, "src/worlds/device"), { recursive: true });
      mkdirSync(path.join(workDir, "src/preview"), { recursive: true });
      mkdirSync(path.join(workDir, "src/components"), { recursive: true });
      mkdirSync(path.join(workDir, "src/motion"), { recursive: true });

      // Minimal stubs for type-only / sound / motion-react dependencies so the REAL component files execute cleanly.
      writeFileSync(
        path.join(workDir, "src/motion/sound.ts"),
        `export function useSound() { return { play: () => {} }; }\n`,
      );
      writeFileSync(
        path.join(workDir, "src/components/button.ts"),
        `export type ButtonSize = "sm" | "md" | "lg";\nexport type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";\nexport type ButtonBodyProps = any;\n`,
      );
      writeFileSync(
        path.join(workDir, "src/components/segmented.ts"),
        `export type SegmentedSize = "sm" | "md";\nexport type SegmentedBodyProps = any;\n`,
      );

      // Rewrite relative `@/` imports in the real litt.md component files so esbuild resolves local stubs
      const cleanMatteBtn = (overrides[matteBtnPath] ?? matteBtnSrc).replace(
        /@\/components\/button/g,
        "../../components/button",
      );
      const cleanMatteSeg = (overrides[matteSegPath] ?? matteSegSrc)
        .replace(/@\/components\/segmented/g, "../../components/segmented")
        .replace(/import\s+\{\s*motion\s*\}\s+from\s+"motion\/react";/, 'const motion = { span: (props: any) => <span {...props} /> };');
      const cleanDeviceBtn = (overrides[deviceBtnPath] ?? deviceBtnSrc)
        .replace(/@\/components\/button/g, "../../components/button")
        .replace(/@\/motion\/sound/g, "../../motion/sound");

      writeFileSync(path.join(workDir, "src/worlds/matte/button.tsx"), cleanMatteBtn);
      writeFileSync(path.join(workDir, "src/worlds/matte/segmented.tsx"), cleanMatteSeg);
      writeFileSync(path.join(workDir, "src/worlds/device/button.tsx"), cleanDeviceBtn);
      writeFileSync(
        path.join(workDir, "src/preview/PressStudy.tsx"),
        overrides[harnessCallSitePath] ?? pressStudySrc,
      );

      const activeTokensCss = overrides[tokensPath] ?? tokensCss;
      const entryCss = `@import "${path.join(ROOT, "node_modules/tailwindcss/index.css")}";\n@source "./src";\n@custom-variant data-loading (&[data-loading]);\n${activeTokensCss}\n`;
      const compiledCss = await compileTailwindV4Css(workDir, entryCss);
      const jsBundle = await bundleReactHarness(
        workDir,
        path.join(workDir, "src/preview/PressStudy.tsx"),
      );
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
          measurements.push({
            target: t.name,
            role: t.role,
            scale: m.scale,
            translate: m.translate,
            passed: true,
          });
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
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  // Run all 3 LIVE clean Tailwind v4 + Chromium builds!
  const origEv = await buildAndMeasureLittScenario("original", {});
  const singleEv = await buildAndMeasureLittScenario("single-matte-94", {
    [harnessCallSitePath]: singlePatch.changedFiles[0]!.after,
  });
  const sharedEv = await buildAndMeasureLittScenario("shared-matte-94", {
    [tokensPath]: sharedPatch.changedFiles[0]!.after,
  });

  const getScale = (ev: MotionEvidence[], pref: "no-preference" | "reduce", target: string) =>
    ev.find((e) => e.motionPreference === pref)!.measurements.find((m) => m.target === target)!.scale;

  // Assert Original
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Save"), "0.97", "Original Matte Save");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Cancel"), "0.97", "Original Matte Cancel");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Segmented"), "0.97", "Original Matte Segmented");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Loading"), "none", "Original Matte Loading");
  assertScaleApprox(getScale(origEv, "no-preference", "Matte Disabled"), "none", "Original Matte Disabled");
  assertScaleApprox(getScale(origEv, "no-preference", "Device Button"), "none", "Original Device Button");
  assertScaleApprox(getScale(origEv, "reduce", "Matte Save"), "1", "Original Reduced Motion Matte Save");

  // Assert Single Matte Button (97% -> 94%)
  assertScaleApprox(getScale(singleEv, "no-preference", "Matte Save"), "0.94", "Single-use Matte Save");
  assertScaleApprox(getScale(singleEv, "no-preference", "Matte Cancel"), "0.97", "Single-use Matte Cancel intact");
  assertScaleApprox(getScale(singleEv, "no-preference", "Matte Segmented"), "0.97", "Single-use Matte Segmented intact");
  assertScaleApprox(getScale(singleEv, "no-preference", "Matte Loading"), "none", "Single-use Matte Loading intact");
  assertScaleApprox(getScale(singleEv, "no-preference", "Matte Disabled"), "none", "Single-use Matte Disabled intact");
  assertScaleApprox(getScale(singleEv, "no-preference", "Device Button"), "none", "Single-use Device intact");
  assertScaleApprox(getScale(singleEv, "reduce", "Matte Save"), "1", "Single-use Reduced Motion intact");

  // Assert Shared Matte Press Token (97% -> 94%)
  assertScaleApprox(getScale(sharedEv, "no-preference", "Matte Save"), "0.94", "Shared-token Matte Save");
  assertScaleApprox(getScale(sharedEv, "no-preference", "Matte Cancel"), "0.94", "Shared-token Matte Cancel");
  assertScaleApprox(getScale(sharedEv, "no-preference", "Matte Segmented"), "0.94", "Shared-token Matte Segmented");
  assertScaleApprox(getScale(sharedEv, "no-preference", "Matte Loading"), "none", "Shared-token Matte Loading intact");
  assertScaleApprox(getScale(sharedEv, "no-preference", "Matte Disabled"), "none", "Shared-token Matte Disabled intact");
  assertScaleApprox(getScale(sharedEv, "no-preference", "Device Button"), "none", "Shared-token Device intact");
  assertScaleApprox(getScale(sharedEv, "reduce", "Matte Save"), "1", "Shared-token Reduced Motion intact");

  console.log(
    `  ✓ [LIVE · litt.md ${LITT_PINNED_SHA.slice(0, 7)}] Original (Save=${getScale(origEv, "no-preference", "Matte Save")}, Seg=${getScale(origEv, "no-preference", "Matte Segmented")}) → Single (Save=${getScale(singleEv, "no-preference", "Matte Save")}, Cancel=${getScale(singleEv, "no-preference", "Matte Cancel")}, Seg=${getScale(singleEv, "no-preference", "Matte Segmented")}, Reduced=${getScale(singleEv, "reduce", "Matte Save")}) → Shared Token (Save=${getScale(sharedEv, "no-preference", "Matte Save")}, Seg=${getScale(sharedEv, "no-preference", "Matte Segmented")}, Device=${getScale(sharedEv, "no-preference", "Device Button")}, Reduced=${getScale(sharedEv, "reduce", "Matte Save")})`,
  );

  return [...origEv, ...singleEv, ...sharedEv];
}

/**
 * 3. LIVE proof on an unrelated React + Storybook + Vite repo (zero worlds):
 *    Proves repo-independence end-to-end with Tailwind v4 + esbuild + real Chromium.
 */
async function proofLiveUnrelatedRepo(browser: Browser) {
  const pkgPath = "package.json";
  const tokensPath = "src/tokens.css";
  const ctaPath = "src/components/PrimaryCta.tsx";
  const storyPath = "src/components/PrimaryCta.stories.tsx";
  const chipPath = "src/components/FilterChip.tsx";
  const previewPath = "src/preview/CheckoutApp.tsx";

  const pkgJson = JSON.stringify(
    {
      name: "acme-checkout-ui",
      dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      devDependencies: { "@storybook/react-vite": "^8.6.0", vite: "^6.0.0", tailwindcss: "^4.0.0" },
    },
    null,
    2,
  );
  const tokensCss = `:root {
  --cta-press-scale: 0.97;
  --cta-press-ms: 140ms;
}
@media (prefers-reduced-motion: reduce) {
  :root {
    --cta-press-scale: 1;
    --cta-press-ms: 0ms;
  }
}
`;
  const ctaSrc = `import React from "react";
export function PrimaryCta({ label, className = "", disabled = false, ...rest }: { label: string; className?: string; disabled?: boolean; [k: string]: any }) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={"px-4 py-2 rounded-lg bg-black text-white transition-[scale] duration-(--cta-press-ms) enabled:active:scale-[var(--cta-press-scale)] disabled:opacity-40 " + className}
      {...rest}
    >
      {label}
    </button>
  );
}
`;
  const storySrc = `import type { Meta, StoryObj } from "@storybook/react";
import { PrimaryCta } from "./PrimaryCta";
const meta: Meta<typeof PrimaryCta> = { title: "Checkout/PrimaryCta", component: PrimaryCta };
export default meta;
export const Default: StoryObj<typeof PrimaryCta> = {
  args: { label: "Checkout now", disabled: false },
};
`;
  const chipSrc = `import React from "react";
export function FilterChip({ label, ...rest }: { label: string; [k: string]: any }) {
  return (
    <button
      type="button"
      className="px-3 py-1 rounded-md border border-neutral-300 transition-[scale] duration-(--cta-press-ms) active:scale-[var(--cta-press-scale)]"
      {...rest}
    >
      {label}
    </button>
  );
}
`;
  const previewSrc = `import React from "react";
import { createRoot } from "react-dom/client";
import { PrimaryCta } from "../components/PrimaryCta";
import { FilterChip } from "../components/FilterChip";

function CheckoutApp() {
  return (
    <div style={{ padding: 24, display: "flex", gap: 16 }}>
      <PrimaryCta label="Pay now" data-testid="cta-primary" />
      <PrimaryCta label="Save draft" data-testid="cta-secondary" />
      <FilterChip label="Express" data-testid="filter-chip" />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<CheckoutApp />);
`;

  const files: RepoFileEntry[] = [
    { path: pkgPath, content: pkgJson },
    { path: tokensPath, content: tokensCss },
    { path: ctaPath, content: ctaSrc },
    { path: storyPath, content: storySrc },
    { path: chipPath, content: chipSrc },
    { path: previewPath, content: previewSrc },
  ];

  const catalog = discoverComponentCatalog({
    repoKey: "acme/checkout-ui",
    commitSha: "99a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d",
    files,
  });
  assert.equal(catalog.stack, "react-storybook", "Must detect Storybook stack on unrelated repo");
  assert.equal(catalog.contextDimensions.length, 0, "Unrelated repo has zero world dimensions");

  const ctaComp = catalog.components.find((c) => c.exportName === "PrimaryCta");
  assert.ok(ctaComp);
  const storyEx = catalog.examples.find((ex) => ex.source === "storybook" && ex.componentId === ctaComp.id);
  assert.ok(storyEx, "Must discover Storybook example Default");
  assert.equal(storyEx.props.label, "Checkout now");

  const checkoutExample = {
    ...storyEx,
    id: `preview:${previewPath}#CheckoutApp`,
    filePath: previewPath,
  };
  const inventory = buildBindingInventory({
    catalog: { ...catalog, examples: [checkoutExample, ...catalog.examples] },
    componentId: ctaComp.id,
    exampleId: checkoutExample.id,
    files,
    context: {},
  });
  const scaleBinding = inventory.bindings.find((b) => b.cssVar === "--cta-press-scale");
  assert.ok(scaleBinding);
  assert.equal(scaleBinding.effectiveValue, 0.97);

  const sharedScope = scaleBinding.scopes.find((s) => s.scope === "shared-token");
  assert.ok(
    sharedScope?.affectedConsumers.some((c) => c.filePath === chipPath),
    "Must report FilterChip as shared-token consumer in unrelated repo",
  );

  const singlePatch = generateScopedPatch({
    inventory,
    values: { [scaleBinding.id]: 0.94 },
    scope: "this-use",
    files,
    callSiteMatcher: 'data-testid="cta-primary"',
  });
  assert.equal(singlePatch.ok, true);

  const sharedPatch = generateScopedPatch({
    inventory,
    values: { [scaleBinding.id]: 0.94 },
    scope: "shared-token",
    files,
  });
  assert.equal(sharedPatch.ok, true);

  async function measureScenario(label: string, overrides: Record<string, string>) {
    const workDir = mkdtempSync(path.join(tmpdir(), `studio-acme-${label}-`));
    try {
      mkdirSync(path.join(workDir, "src/components"), { recursive: true });
      mkdirSync(path.join(workDir, "src/preview"), { recursive: true });
      writeFileSync(path.join(workDir, ctaPath), overrides[ctaPath] ?? ctaSrc);
      writeFileSync(path.join(workDir, chipPath), overrides[chipPath] ?? chipSrc);
      writeFileSync(path.join(workDir, previewPath), overrides[previewPath] ?? previewSrc);

      const css = await compileTailwindV4Css(
        workDir,
        `@import "${path.join(ROOT, "node_modules/tailwindcss/index.css")}";\n@source "./src";\n@custom-variant data-loading (&[data-loading]);\n${overrides[tokensPath] ?? tokensCss}\n`,
      );
      const js = await bundleReactHarness(workDir, path.join(workDir, previewPath));
      const html = `<!doctype html><html><head><meta charset="utf-8"/><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`;

      const out: Record<string, string> = {};
      for (const pref of ["no-preference", "reduce"] as const) {
        const ctx = await browser.newContext({ reducedMotion: pref });
        const page = await ctx.newPage();
        await page.setContent(html, { waitUntil: "load" });
        const cta1 = await measureHoldScale(page, '[data-testid="cta-primary"]', 240);
        const cta2 = await measureHoldScale(page, '[data-testid="cta-secondary"]', 240);
        const chip = await measureHoldScale(page, '[data-testid="filter-chip"]', 240);
        out[`${pref}:cta1`] = cta1.scale;
        out[`${pref}:cta2`] = cta2.scale;
        out[`${pref}:chip`] = chip.scale;
        await ctx.close();
      }
      return out;
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  const orig = await measureScenario("orig", {});
  const single = await measureScenario("single", {
    [previewPath]: singlePatch.changedFiles[0]!.after,
  });
  const shared = await measureScenario("shared", {
    [tokensPath]: sharedPatch.changedFiles[0]!.after,
  });

  assertScaleApprox(orig["no-preference:cta1"]!, "0.97", "Unrelated orig cta1");
  assertScaleApprox(orig["no-preference:chip"]!, "0.97", "Unrelated orig chip");
  assertScaleApprox(single["no-preference:cta1"]!, "0.94", "Unrelated single cta1");
  assertScaleApprox(single["no-preference:cta2"]!, "0.97", "Unrelated single cta2 intact");
  assertScaleApprox(single["no-preference:chip"]!, "0.97", "Unrelated single chip intact");
  assertScaleApprox(single["reduce:cta1"]!, "1", "Unrelated single reduced motion intact");
  assertScaleApprox(shared["no-preference:cta1"]!, "0.94", "Unrelated shared cta1");
  assertScaleApprox(shared["no-preference:cta2"]!, "0.94", "Unrelated shared cta2");
  assertScaleApprox(shared["no-preference:chip"]!, "0.94", "Unrelated shared chip");
  assertScaleApprox(shared["reduce:cta1"]!, "1", "Unrelated shared reduced motion intact");

  console.log(
    `  ✓ [LIVE · unrelated React+Storybook repo] Single (cta1=${single["no-preference:cta1"]}, cta2=${single["no-preference:cta2"]}, chip=${single["no-preference:chip"]}, reduced=${single["reduce:cta1"]}) → Shared (cta1=${shared["no-preference:cta1"]}, chip=${shared["no-preference:chip"]}, reduced=${shared["reduce:cta1"]})`,
  );
}

/** 4. LIVE check: Unsupported stack (Vue 3) gives clear limits + preserves source access. */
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
  assert.ok(catalog.unsupportedLimits.length >= 1);
  assert.equal(catalog.components.length, 1);
  assert.equal(catalog.components[0]!.adapterStatus, "unsupported");
  assert.equal(catalog.components[0]!.sourceFiles[0], "src/components/ActionButton.vue");
  console.log("  ✓ [LIVE · unsupported stack] Vue 3 exposes source files with explicit limits");
}

/**
 * 5. LOCAL SIMULATION — Real Convex handlers (FakeConvex) + MCP tool registry:
 *    - Host 1 (ChatGPT) opens component & saves experiment B via MCP tools
 *    - Owner approves immutable manifest & separately authorizes revocable cloud job
 *    - All clients disconnect while cloud worker executes with lease & baseSha guard
 *    - Host 2 (Claude / Antigravity) resumes the exact decisionId and sees verified evidence
 *    - Proves stop-on-drift, revocation fencing, owner-only approval, reapproval superseding,
 *      cross-tenant denial, and project delete purge.
 */
async function proofConvexAndCrossHostLifecycle(liveMotionEvidence: MotionEvidence[]) {
  const compDecisions = await import("../convex/componentDecisions");
  const projects = await import("../convex/projects");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  // Build real inventory from a minimal fixture
  const sampleFiles: RepoFileEntry[] = [
    { path: "package.json", content: JSON.stringify({ dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }) },
    {
      path: "src/tokens.css",
      content: `:root { --press-scale: 0.97; }\n@media (prefers-reduced-motion: reduce) { :root { --press-scale: 1; } }\n`,
    },
    {
      path: "src/Button.tsx",
      content: `export function Button() { return <button className="enabled:active:scale-[var(--press-scale)]">Save</button>; }\n`,
    },
  ];
  const cat = discoverComponentCatalog({
    repoKey: "litterthanlit/litt.md",
    commitSha: LITT_PINNED_SHA,
    files: sampleFiles,
  });
  const btnComp = cat.components[0]!;
  const btnEx = cat.examples[0]!;
  const inv = buildBindingInventory({
    catalog: cat,
    componentId: btnComp.id,
    exampleId: btnEx.id,
    files: sampleFiles,
    context: {},
  });
  const scaleBinding = inv.bindings.find((b) => b.cssVar === "--press-scale")!;

  // Wire a mock McpServer to verify real `open_component` + `save_experiment` MCP tool schemas & handlers
  const registeredTools = new Map<string, { config: any; handler: (args: any, extra: any) => Promise<any> }>();
  const mockServer = {
    registerTool(name: string, config: any, handler: any) {
      registeredTools.set(name, { config, handler });
    },
    registerResource() {},
  } as any;

  registerStudioOsMcpTools(mockServer, () => ({
    apiBase: "https://studio-os.io",
    headers: { Authorization: "Bearer sim-token" },
    defaultProjectId: alice.projectId,
    dispatch: async (reqPath, init) => {
      assert.equal(reqPath, "/api/agent/components");
      const body = JSON.parse(init.body ?? "{}");
      if (body.action === "open") {
        const decision = await db.run(compDecisions.openOrResumeDecision, {
          projectId: body.projectId,
          decisionId: body.decisionId,
          componentId: body.componentId,
          exampleId: body.exampleId,
          repoKey: body.repoKey,
          baseSha: body.baseSha,
          packageRoot: body.packageRoot,
          modulePath: body.modulePath,
          exportName: body.exportName,
          stack: body.stack,
          adapterStatus: body.adapterStatus,
          inventoryHash: body.inventoryHash,
          inventory: body.inventory,
          intent: body.intent,
          host: body.host,
          serviceSecret: SECRET,
          actingUserId: alice.userId,
        });
        return new Response(
          JSON.stringify({
            ok: true,
            decision,
            resumeUrl: `https://studio-os.io/projects/${body.projectId}?decision=${decision.decisionId}`,
            hostCompatibility: defaultHostCompatibilityMatrix(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (body.action === "save_experiment") {
        const decision = await db.run(compDecisions.saveExperiment, {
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
        return new Response(JSON.stringify({ ok: true, decision }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "unsupported" }), { status: 400 });
    },
  }));

  assert.ok(registeredTools.has("open_component"), "MCP registry must expose open_component");
  assert.ok(registeredTools.has("save_experiment"), "MCP registry must expose save_experiment");

  // Host 1 (ChatGPT) opens component via MCP
  const openRes = await registeredTools.get("open_component")!.handler(
    {
      componentId: btnComp.id,
      exampleId: btnEx.id,
      repoKey: btnComp.repoKey,
      baseSha: LITT_PINNED_SHA,
      packageRoot: btnComp.packageRoot,
      modulePath: btnComp.modulePath,
      exportName: btnComp.exportName,
      stack: btnComp.stack,
      adapterStatus: "live_preview",
      inventoryHash: inv.inventoryHash,
      inventory: inv,
      intent: "Let me play with how this button feels when pressed.",
      host: "chatgpt",
    },
    {},
  );
  assert.notEqual(openRes.isError, true);
  const openedPayload = JSON.parse(openRes.content[0].text);
  const decisionId = openedPayload.decision.decisionId;
  assert.ok(openedPayload.resumeUrl.includes(decisionId));
  assert.equal(openedPayload.hostCompatibility.length, 4);

  // Host 1 (ChatGPT) saves experiment B (0.94, shared-token) + annotation
  const saveRes = await registeredTools.get("save_experiment")!.handler(
    {
      decisionId,
      expectedRevision: 0,
      inventoryHash: inv.inventoryHash,
      values: { [scaleBinding.id]: 0.94 },
      scope: "shared-token",
      alternativeId: "alt-b",
      alternativeLabel: "B (94% press)",
      annotation: { text: "Keep reduced motion at 1", state: "active" },
      requestId: "req-exp-1",
      host: "chatgpt",
    },
    {},
  );
  assert.notEqual(saveRes.isError, true);
  const savedDecision = JSON.parse(saveRes.content[0].text).decision;
  assert.equal(savedDecision.revision, 1);
  assert.equal(savedDecision.currentApprovalId, undefined, "save_experiment must NEVER self-approve");

  // Idempotent retry on requestId returns same revision without double-mutating
  const retryRes = await registeredTools.get("save_experiment")!.handler(
    {
      decisionId,
      expectedRevision: 0,
      inventoryHash: inv.inventoryHash,
      values: { [scaleBinding.id]: 0.94 },
      scope: "shared-token",
      requestId: "req-exp-1",
    },
    {},
  );
  assert.equal(JSON.parse(retryRes.content[0].text).decision.revision, 1);

  // Invalid binding ID rejected cleanly
  const badVal = validateBindingValues(inv, { "css:--invented-var": 0.5 });
  assert.equal(badVal.ok, false);

  // Cross-tenant isolation: Bob cannot read or approve Alice's decision
  db.as(bob.userId);
  await assert.rejects(
    () => db.run(compDecisions.getDecision, { projectId: alice.projectId, decisionId }),
    /PROJECT_FORBIDDEN/,
  );
  await assert.rejects(
    () =>
      db.run(compDecisions.approveDecision, {
        projectId: alice.projectId,
        decisionId,
        expectedRevision: 1,
        inventoryHash: inv.inventoryHash,
        targetFiles: ["skills/matter-ui/assets/tokens.css"],
      }),
    /PROJECT_FORBIDDEN/,
  );

  // Owner (Alice) approves immutable manifest
  db.as(alice.userId);
  const approval1 = await db.run(compDecisions.approveDecision, {
    projectId: alice.projectId,
    decisionId,
    expectedRevision: 1,
    inventoryHash: inv.inventoryHash,
    alternativeId: "alt-b",
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
    motionContract: {
      reducedMotionIntact: true,
      disabledIntact: true,
      loadingIntact: true,
      protectedConsumers: ["Device Button"],
    },
  });
  assert.ok(approval1.approvalHash.length === 64);

  // Owner separately authorizes a revocable cloud job (idempotent on key)
  const job1 = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: approval1.approvalId,
    approvalHash: approval1.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "job-key-1",
  });
  assert.equal(job1.deduplicated, false);
  const job1Dup = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: approval1.approvalId,
    approvalHash: approval1.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: "job-key-1",
  });
  assert.equal(job1Dup.deduplicated, true);
  assert.equal(job1Dup.jobId, job1.jobId);

  // ALL CLIENTS CLOSED -> Cloud worker claims, checkpoints, and completes independently
  db.as(null);
  const claimed = await db.run(compDecisions.claimImplementationJob, {
    jobId: job1.jobId,
    workerId: "cloud-worker-1",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });
  assert.equal(claimed.claimed, true);
  assert.equal(claimed.leaseGeneration, 1);

  await db.run(compDecisions.checkpointImplementationJob, {
    jobId: job1.jobId,
    workerId: "cloud-worker-1",
    leaseGeneration: 1,
    state: "verifying",
    note: "Running clean Tailwind v4 build and Chromium press measurements",
    serviceSecret: SECRET,
  });

  await db.run(compDecisions.completeImplementationJob, {
    jobId: job1.jobId,
    workerId: "cloud-worker-1",
    leaseGeneration: 1,
    observedSha: LITT_PINNED_SHA,
    state: "ready_for_review",
    patchDiff: "--- a/skills/matter-ui/assets/tokens.css\n+++ b/skills/matter-ui/assets/tokens.css\n-  --press-scale: 0.97;\n+  --press-scale: 0.94;",
    patchDigest: "sha256-verified-patch",
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
    motionEvidence: liveMotionEvidence,
    checkSummary: "Clean rebuild + Chromium 275ms press matrix passed (0.94 Matte/Segmented, Device none, Reduced Motion 1)",
    serviceSecret: SECRET,
  });

  // Host 2 (Claude / Antigravity) resumes exact decisionId after all clients were closed!
  const resumedRes = await registeredTools.get("open_component")!.handler(
    { decisionId, host: "claude" },
    {},
  );
  const resumed = JSON.parse(resumedRes.content[0].text).decision;
  assert.equal(resumed.decisionId, decisionId);
  assert.equal(resumed.lastOpenedHost, "claude");
  assert.equal(resumed.currentApprovalHash, approval1.approvalHash);
  assert.equal(resumed.jobs[0].state, "ready_for_review");
  assert.equal(resumed.jobs[0].patchDigest, "sha256-verified-patch");
  assert.ok(Array.isArray(resumed.jobs[0].motionEvidence) && resumed.jobs[0].motionEvidence.length > 0);

  // Stop-on-drift check: new job on drifted commit stops immediately with needs_attention
  db.as(alice.userId);
  const jobDrift = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: approval1.approvalId,
    approvalHash: approval1.approvalHash,
    executor: "codex-cloud",
    idempotencyKey: "job-key-drift",
  });
  db.as(null);
  const driftClaim = await db.run(compDecisions.claimImplementationJob, {
    jobId: jobDrift.jobId,
    workerId: "cloud-worker-2",
    observedSha: "deadbeef00000000000000000000000000000000",
    serviceSecret: SECRET,
  });
  assert.equal(driftClaim.claimed, false);
  assert.equal(driftClaim.driftDetected, true);
  assert.equal(driftClaim.state, "needs_attention");

  // Revocation fencing check: owner revokes active job -> in-flight worker fenced immediately
  db.as(alice.userId);
  const jobRev = await db.run(compDecisions.authorizeImplementationJob, {
    projectId: alice.projectId,
    decisionId,
    approvalId: approval1.approvalId,
    approvalHash: approval1.approvalHash,
    executor: "claude-cloud",
    idempotencyKey: "job-key-revoke",
  });
  db.as(null);
  const revClaim = await db.run(compDecisions.claimImplementationJob, {
    jobId: jobRev.jobId,
    workerId: "cloud-worker-3",
    observedSha: LITT_PINNED_SHA,
    serviceSecret: SECRET,
  });
  assert.equal(revClaim.claimed, true);

  db.as(alice.userId);
  await db.run(compDecisions.revokeImplementationJob, {
    projectId: alice.projectId,
    jobId: jobRev.jobId,
    reason: "Changed my mind",
  });
  db.as(null);
  await assert.rejects(
    () =>
      db.run(compDecisions.completeImplementationJob, {
        jobId: jobRev.jobId,
        workerId: "cloud-worker-3",
        leaseGeneration: revClaim.leaseGeneration,
        observedSha: LITT_PINNED_SHA,
        state: "ready_for_review",
        serviceSecret: SECRET,
      }),
    /JOB_REVOKED/,
  );

  // Reapproval superseding: old approvalHash cannot authorize new jobs
  db.as(alice.userId);
  const approval2 = await db.run(compDecisions.approveDecision, {
    projectId: alice.projectId,
    decisionId,
    expectedRevision: 1,
    inventoryHash: inv.inventoryHash,
    targetFiles: ["skills/matter-ui/assets/tokens.css"],
  });
  assert.notEqual(approval2.approvalId, approval1.approvalId);
  await assert.rejects(
    () =>
      db.run(compDecisions.authorizeImplementationJob, {
        projectId: alice.projectId,
        decisionId,
        approvalId: approval1.approvalId,
        approvalHash: approval1.approvalHash,
        executor: "studio-cloud",
        idempotencyKey: "job-key-stale",
      }),
    /STALE_APPROVAL/,
  );

  // Project delete cascade purge cleans componentDecisions & componentJobs
  await db.run(projects.deleteProject, { projectId: alice.projectId });
  const remainingDecisions = db.rows("componentDecisions").filter((r: any) => r.projectId === alice.projectId);
  const remainingJobs = db.rows("componentJobs").filter((r: any) => r.projectId === alice.projectId);
  assert.equal(remainingDecisions.length, 0, "Project delete must purge componentDecisions");
  assert.equal(remainingJobs.length, 0, "Project delete must purge componentJobs");

  console.log(
    "  ✓ [LOCAL SIMULATION · Convex + MCP] Cross-host handoff (ChatGPT -> clients closed -> cloud worker -> Claude), drift stop, revocation fencing, superseding, isolation, and delete purge verified",
  );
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

async function main() {
  console.log("Running Edit Live Component proof suite...");
  proofZeroHardcodedWorlds();
  proofUnsupportedStackFallback();

  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const liveLittEvidence = await proofLiveLittMd(browser);
    await proofLiveUnrelatedRepo(browser);
    await proofConvexAndCrossHostLifecycle(liveLittEvidence);
  } finally {
    await browser.close();
  }

  console.log("\nAll Edit Live Component proof checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
