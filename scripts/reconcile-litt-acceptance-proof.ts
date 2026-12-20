/**
 * Acceptance Journey Proof — Reconciled #185 + #186 + #187 + #188
 *
 * Proves the exact end-to-end acceptance journey in Chromium:
 *  1. Open a real `litterthanlit/litt.md@f38ac18` Button from the #185 Pages & Components
 *     browser (`RepoComponents` exposing both "Use in prompt" and "Edit live").
 *  2. Mount the actual Button in `LiveComponentDrawer` via real Next.js route handlers,
 *     switch context to `matte`, change press scale to a supported value (`0.94`), and save ONCE.
 *  3. Close the browser context completely.
 *  4. Reopen the exact decision in TWO fresh Chromium sessions (web + embedded host) and assert
 *     identical repository, baseSha, decisionId, revision, context, inventoryHash, scope, and value.
 *  5. Assert ZERO implementation jobs and ZERO approvals were created by the experiment.
 *
 * Run:
 *   LITT_MD_FIXTURE_DIR=/tmp/litt-md-fixture \
 *   LITT_MD_NODE_MODULES=/tmp/litt-gallery-deps/node_modules \
 *   node_modules/.bin/tsx scripts/reconcile-litt-acceptance-proof.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import { chromium, type Page } from "playwright";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { localComponentRoutes } from "./lib/local-component-routes";

const ROOT = process.cwd();
const LITT_FIXTURE_DIR = process.env.LITT_MD_FIXTURE_DIR ?? "/tmp/litt-md-fixture";
const LITT_NODE_MODULES = process.env.LITT_MD_NODE_MODULES ?? "/tmp/litt-gallery-deps/node_modules";
const SCREENSHOTS_DIR = process.env.SCREENSHOTS_DIR ?? "";

installConvexAuthStub();
const SECRET = "reconcile-acceptance-secret";
process.env.CONVEX_INTERNAL_API_SECRET = SECRET;

function resolveChromiumExecutable(): string | undefined {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "/opt/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/opt/ms-playwright/chromium-1255/chrome-linux64/chrome",
  ];
  return candidates.find((p): p is string => Boolean(p && existsSync(p)));
}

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

async function maybeShot(page: Page, name: string) {
  if (!SCREENSHOTS_DIR) return;
  mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, name), fullPage: false });
}

async function main() {
  assert.ok(existsSync(LITT_FIXTURE_DIR), `Missing LITT_MD_FIXTURE_DIR at ${LITT_FIXTURE_DIR}`);
  assert.ok(existsSync(LITT_NODE_MODULES), `Missing LITT_MD_NODE_MODULES at ${LITT_NODE_MODULES}`);
  process.env.LITT_MD_FIXTURE_DIR = LITT_FIXTURE_DIR;
  process.env.LITT_MD_NODE_MODULES = LITT_NODE_MODULES;

  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: LITT_FIXTURE_DIR,
    encoding: "utf8",
  }).trim();
  const repoKey = "litterthanlit/litt.md";
  const buttonPath = "gallery/src/components/button.tsx";

  const m = await import("../convex/componentDecisions");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "litt-acceptance-owner");
  await db.ctx().db.patch(projectId, {
    linkedRepo: {
      source: "github",
      fullName: repoKey,
      rootPath: "gallery",
      lastSyncedRef: baseSha,
    },
  });

  const post = localComponentRoutes(db, userId, projectId, SECRET, {
    key: repoKey,
    root: "gallery",
    sha: baseSha,
    dir: LITT_FIXTURE_DIR,
  });

  const built = await esbuild.build({
    stdin: {
      resolveDir: ROOT,
      loader: "tsx",
      contents: `
        import React, { useState } from "react";
        import { createRoot } from "react-dom/client";
        import { RepoComponents } from "./app/canvas-v1/components/RepoComponents";
        import { LiveComponentDrawer } from "./app/canvas-v1/components/LiveComponentDrawer";

        function Harness() {
          const cfg = window.__ACCEPTANCE_CFG__;
          const [selected, setSelected] = useState(null);
          const [decisionId, setDecisionId] = useState(cfg.initialDecisionId);
          const [promptSnippet, setPromptSnippet] = useState("");
          return (
            <div style={{ display: "flex", gap: 16, padding: 16, fontFamily: "system-ui" }}>
              <div style={{ width: 280 }}>
                <RepoComponents
                  components={[cfg.componentItem]}
                  onUseComponent={(c) => setPromptSnippet(\`Use \${c.name} (\${c.importPath})\`)}
                  onEditLiveComponent={(c) => {
                    setDecisionId(null);
                    setSelected(c);
                  }}
                />
                {promptSnippet ? <div data-testid="prompt-snippet">{promptSnippet}</div> : null}
              </div>
              {selected || decisionId ? (
                <LiveComponentDrawer
                  projectId={cfg.projectId}
                  selectedComponent={selected}
                  decisionId={decisionId}
                  onDecisionChange={setDecisionId}
                  onClose={() => { setSelected(null); setDecisionId(null); }}
                  embedConfig={cfg.embedConfig}
                />
              ) : null}
            </div>
          );
        }

        createRoot(document.getElementById("root")).render(<Harness />);
      `,
    },
    plugins: [
      {
        name: "stub-convex-react",
        setup(build) {
          build.onResolve({ filter: /^convex\/react$/ }, () => ({
            path: "convex-react-stub",
            namespace: "stub",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            resolveDir: ROOT,
            contents: `
              import React from "react";
              const listeners = new Set();
              function notify() { listeners.forEach((fn) => fn()); }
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
              export function useMutation() {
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

  const browser = await chromium.launch({
    headless: true,
    executablePath: resolveChromiumExecutable(),
  });

  let createdDecisionId: string | null = null;
  let saveCalls = 0;

  async function openFreshSession(opts: {
    initialDecisionId: string | null;
    embedConfig?: { host: string; parentOrigin: string; decisionSeq: number };
  }) {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 860 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const ep = url.pathname;
      if (ep === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html><head><meta charset="utf-8"/></head><body style="margin:0"><div id="root"></div></body></html>',
        });
      }
      if (ep.startsWith("/api/agent/")) {
        db.as(userId);
        const result = await post(route.request());
        if (result.json?.decisionId && !createdDecisionId) {
          createdDecisionId = result.json.decisionId;
        }
        return route.fulfill(result);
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
          saveCalls += 1;
          data = await db.run(m.saveExperiment, args);
        } else {
          throw new Error(`Unexpected mutation during experiment acceptance journey: ${JSON.stringify(Object.keys(args))}`);
        }
        return route.fulfill({ json: { data } });
      }
      return route.abort();
    });

    await page.goto("http://studio.test/");
    await page.evaluate(
      (cfg) => {
        (window as any).__ACCEPTANCE_CFG__ = cfg;
      },
      {
        projectId,
        initialDecisionId: opts.initialDecisionId,
        embedConfig: opts.embedConfig,
        componentItem: {
          name: "Button",
          filePath: buttonPath,
          props: ["variant", "size"],
          importPath: "@/components/button",
        },
      },
    );
    await page.addScriptTag({ content: appScript });
    return { ctx, page };
  }

  try {
    // 1. Open litt.md Button from the Pages & Components browser (verifying both #185 Use in prompt and #186 Edit live coexist)
    const s0 = await openFreshSession({ initialDecisionId: null });
    await s0.page.locator("summary").click();
    await s0.page.getByRole("button", { name: "Use in prompt" }).waitFor({ state: "visible" });
    await maybeShot(s0.page, "03-pages-components-browser.png");
    await s0.page.getByRole("button", { name: "Edit live" }).click();

    // Wait for real component preview iframe to mount
    const frame0 = s0.page.frameLocator("iframe");
    await frame0.locator("button").first().waitFor({ state: "visible" });

    // Switch Material context to matte through the real UI selector
    const materialSelect = s0.page.locator('select[aria-label="Context Material"]');
    await materialSelect.waitFor({ state: "visible" });
    await materialSelect.selectOption("matte");
    await frame0.locator('button[data-body="matte"]').first().waitFor({ state: "visible" });
    await s0.page.waitForTimeout(150);

    // Measure actual pointer-hold scale on the unmodified Matte Button (~0.97)
    const originalHold = await measureHeldScale(s0.page);
    assert.equal(originalHold.bodyMaterial, "matte", "Original preview must mount matte body");
    assert.ok(
      originalHold.scale !== null && Math.abs(originalHold.scale - 0.97) < 0.015,
      `Expected Original Matte Button pointer-hold scale ~0.97, got ${originalHold.scale}`,
    );

    // Change press scale to supported value 0.94 and measure actual pointer hold (~0.94)
    await s0.page.getByText(/All properties/).click();
    const pressCtrl = s0.page.getByLabel(/press scale/i).first();
    await pressCtrl.waitFor({ state: "visible" });
    await pressCtrl.fill("0.94");
    await pressCtrl.dispatchEvent("change");
    await s0.page.waitForTimeout(150);

    const editedHold = await measureHeldScale(s0.page);
    assert.equal(editedHold.bodyMaterial, "matte", "Edited preview must remain matte body");
    assert.ok(
      editedHold.scale !== null && Math.abs(editedHold.scale - 0.94) < 0.015,
      `Expected customized Matte Button pointer-hold scale ~0.94, got ${editedHold.scale}`,
    );

    // Save ONCE
    await s0.page.getByText("Save experiment B", { exact: true }).click();
    await s0.page.getByText(/rev 2/).waitFor();
    await s0.page.evaluate(() => window.scrollTo(0, 0));
    await maybeShot(s0.page, "04-matte-button-094-saved.png");
    assert.equal(saveCalls, 1, "experiment must be saved exactly once");
    assert.ok(createdDecisionId, "decisionId must be created");

    db.as(userId);
    const savedDecision = await db.run(m.getDecision, {
      projectId,
      decisionId: createdDecisionId,
    });
    assert.match(savedDecision.inventory.adapterVersion, /\+static-/);
    assert.ok(savedDecision.inventory.baseInventoryHash);
    assert.notEqual(savedDecision.inventory.baseInventoryHash, savedDecision.inventoryHash);
    const pressKey = Object.keys(savedDecision.workingValues).find(
      (k) => Number(savedDecision.workingValues[k]) === 0.94,
    );
    assert.ok(
      pressKey,
      `Expected saved press scale 0.94 in workingValues, got: ${JSON.stringify(savedDecision.workingValues)}`,
    );

    const expectedSnapshot = {
      repoKey: savedDecision.repoKey,
      baseSha: savedDecision.baseSha,
      decisionId: savedDecision.decisionId,
      revision: savedDecision.revision,
      context: (savedDecision.inventory as any)?.context,
      inventoryHash: savedDecision.inventoryHash,
      scope: savedDecision.workingScope,
      pressKey,
      value: savedDecision.workingValues[pressKey],
    };

    assert.equal(expectedSnapshot.repoKey, repoKey);
    assert.equal(expectedSnapshot.baseSha, baseSha);
    assert.equal(expectedSnapshot.revision, 2);
    assert.equal(expectedSnapshot.context?.material, "matte");
    assert.equal(expectedSnapshot.value, 0.94);

    // Close initial session completely
    await s0.ctx.close();

    // 2. Reopen in TWO completely fresh sessions (Session 1: Web, Session 2: Embedded MCP App host)
    const inspectFreshSession = async (
      label: string,
      shotName: string,
      embedConfig?: { host: string; parentOrigin: string; decisionSeq: number },
    ) => {
      const session = await openFreshSession({
        initialDecisionId: createdDecisionId,
        embedConfig,
      });
      try {
        await session.page.getByText(/rev 2/).waitFor();
        const frame = session.page.frameLocator("iframe");
        await frame.locator('button[data-body="matte"]').first().waitFor({ state: "visible" });
        const uiMaterial = await session.page.locator('select[aria-label="Context Material"]').inputValue();
        assert.equal(uiMaterial, "matte", `${label}: UI context Material must match matte`);
        await session.page.getByText(/All properties/).click();
        const uiSliderVal = await session.page.getByLabel(/press scale/i).first().inputValue();
        assert.equal(Number(uiSliderVal), 0.94, `${label}: UI press scale must match 0.94`);

        // Measure actual pointer-hold scale in the fresh resumed session (~0.94)
        await session.page.waitForTimeout(150);
        const resumedHold = await measureHeldScale(session.page);
        assert.equal(resumedHold.bodyMaterial, "matte", `${label}: resumed preview must be matte`);
        assert.ok(
          resumedHold.scale !== null && Math.abs(resumedHold.scale - 0.94) < 0.015,
          `${label}: expected resumed pointer-hold scale ~0.94, got ${resumedHold.scale}`,
        );
        await maybeShot(session.page, shotName);

        // Also inspect authoritative persisted decision read for this fresh session
        db.as(userId);
        const resumed = await db.run(m.getDecision, {
          projectId,
          decisionId: createdDecisionId,
        });
        const actualSnapshot = {
          repoKey: resumed.repoKey,
          baseSha: resumed.baseSha,
          decisionId: resumed.decisionId,
          revision: resumed.revision,
          context: (resumed.inventory as any)?.context,
          inventoryHash: resumed.inventoryHash,
          scope: resumed.workingScope,
          pressKey,
          value: resumed.workingValues[pressKey],
        };
        assert.deepEqual(actualSnapshot, expectedSnapshot, `${label}: resumed snapshot mismatch`);
        return { snapshot: actualSnapshot, heldScale: resumedHold.scale };
      } finally {
        await session.ctx.close();
      }
    };

    const freshWeb = await inspectFreshSession("Fresh Session 1 (Web)", "05-fresh-resume-web.png");
    const freshEmbed = await inspectFreshSession(
      "Fresh Session 2 (Embedded Host)",
      "06-fresh-resume-embedded.png",
      {
        host: "claude",
        parentOrigin: "https://claude.ai",
        decisionSeq: 1,
      },
    );

    assert.deepEqual(freshWeb.snapshot, expectedSnapshot);
    assert.deepEqual(freshEmbed.snapshot, expectedSnapshot);
    assert.equal(saveCalls, 1, "reopening in two fresh sessions must not trigger extra saves");
    assert.equal(db.rows("componentJobs").length, 0, "experiment must create ZERO implementation jobs");
    assert.equal(db.rows("componentApprovals").length, 0, "experiment must create ZERO approvals");

    console.log(
      `PASS Acceptance Journey: ${expectedSnapshot.repoKey}@${expectedSnapshot.baseSha.slice(0, 7)} ` +
        `decision=${expectedSnapshot.decisionId} rev=${expectedSnapshot.revision} ` +
        `context=${JSON.stringify(expectedSnapshot.context)} inv=${expectedSnapshot.inventoryHash.slice(0, 12)} ` +
        `scope=${expectedSnapshot.scope} ${pressKey}=${expectedSnapshot.value} ` +
        `holdScale(orig=${originalHold.scale}->edited=${editedHold.scale}->web=${freshWeb.heldScale}->embed=${freshEmbed.heldScale}) ` +
        `jobs=0 (verified across 2 fresh Chromium sessions)`,
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
