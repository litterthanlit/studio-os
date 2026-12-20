/**
 * Cold Drawer & Next.js Route Trace — Reconciled Follow-up Proof
 *
 * Traces a complete cold hosted open through the REAL `<LiveComponentDrawer>` UI in Chromium
 * and REAL Next.js route handlers (`POST /api/agent/components`, `POST /api/agent/components/preview`)
 * with `STUDIO_COMPONENT_SANDBOX="vercel"`:
 *  1. `/api/agent/repo-file` returns 404 (no client `baseSha`, `repoKey`, or `repoFiles` hint).
 *  2. Initial `POST /api/agent/components` (`action: "open"`) returns `202 COMPONENT_PREPARING`
 *     with `statusAction: "preparation_status"` and pinned `{ repoKey, baseSha, rootPath, installationId }`.
 *  3. Client switches to read-only passive `action: "preparation_status"` polling (never creates
 *     a decision and never starts a second build).
 *  4. Drawer renders live preparation progress (`discovering` -> `ready`).
 *  5. On `ready`, client completes the original pinned `action: "open"` ONCE, then renders
 *     `POST /api/agent/components/preview` from the SAME cached preparation (`sandboxStarts === 1`,
 *     `preparationRows === 1`).
 *  6. Switching context (`matte`), saving once, and attempting `Approve` in hosted mode hits
 *     `prepare_approval` and explicitly blocks with `TRUSTED_WORKSPACE_UNAVAILABLE` (zero approvals).
 *
 * External boundaries simulated locally (explicitly labeled):
 *  - Convex HTTP transport (`FakeConvex` running real `convex/componentPreparations` and `convex/componentDecisions`)
 *  - Vercel sandbox VM execution (`buildHostedComponent` compiles the real local `litt.md` fixture
 *    with `buildLiveComponentPreviewDocument({ reusableTemplate: true })`)
 *  - `next/server` `after()` scheduler (runs scheduled work in-process)
 *
 * Run:
 *   LITT_MD_FIXTURE_DIR=/tmp/litt-md-fixture \
 *   LITT_MD_NODE_MODULES=/tmp/litt-gallery-deps/node_modules \
 *   TRACE_OUT_DIR=/path/to/out \
 *   node_modules/.bin/tsx scripts/reconcile-drawer-cold-trace.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { getFunctionName } from "convex/server";
import esbuild from "esbuild";
import { NextRequest } from "next/server";
import { chromium } from "playwright";
import { analyzeComponentStatic } from "../lib/components/analyzer/ts-component-analyzer";
import { buildLiveComponentPreviewDocument } from "../lib/components/live-component-preview";
import { resolveAuthorizedComponentWorkspace } from "../lib/components/live-component-workspace";
import type { BuildTarget, BuiltComponent, PreparedBytes } from "../lib/components/sandbox/build";
import type { PreparationPhase } from "../lib/components/component-preparation-client";
import type { Id } from "../convex/_generated/dataModel";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

const ROOT = process.cwd();
const LITT_FIXTURE_DIR = process.env.LITT_MD_FIXTURE_DIR ?? "/tmp/litt-md-fixture";
const LITT_NODE_MODULES = process.env.LITT_MD_NODE_MODULES ?? "/tmp/litt-gallery-deps/node_modules";
const OUT_DIR = process.env.TRACE_OUT_DIR ?? path.join(ROOT, ".tmp-cold-drawer-trace");
const SCREENSHOTS_DIR = process.env.SCREENSHOTS_DIR ?? OUT_DIR;

installConvexAuthStub();
const SECRET = "reconcile-cold-trace-secret";
process.env.CONVEX_INTERNAL_API_SECRET = SECRET;
process.env.NEXT_PUBLIC_CONVEX_URL = "https://cold-drawer-trace.convex.cloud";

function resolveChromiumExecutable(): string | undefined {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "/opt/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/opt/ms-playwright/chromium-1255/chrome-linux64/chrome",
  ];
  return candidates.find((p): p is string => Boolean(p && existsSync(p)));
}

async function main() {
  assert.ok(existsSync(LITT_FIXTURE_DIR), `Missing LITT_MD_FIXTURE_DIR at ${LITT_FIXTURE_DIR}`);
  assert.ok(existsSync(LITT_NODE_MODULES), `Missing LITT_MD_NODE_MODULES at ${LITT_NODE_MODULES}`);
  process.env.LITT_MD_FIXTURE_DIR = LITT_FIXTURE_DIR;
  process.env.LITT_MD_NODE_MODULES = LITT_NODE_MODULES;
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: LITT_FIXTURE_DIR,
    encoding: "utf8",
  }).trim();
  const repoKey = "litterthanlit/litt.md";
  const rootPath = "gallery";
  const installationId = 9001;
  const buttonPath = "gallery/src/components/button.tsx";
  const lockSha256 = createHash("sha256")
    .update(readFileSync(path.join(LITT_FIXTURE_DIR, "gallery/package.json"), "utf8"))
    .digest("hex");

  // Discover real fixture files & style entries (including tokens.css) before switching
  // the process into hosted mode (STUDIO_COMPONENT_SANDBOX="vercel").
  delete process.env.STUDIO_COMPONENT_SANDBOX;
  const ws = await resolveAuthorizedComponentWorkspace({
    repoKey,
    baseSha,
    packageRoot: rootPath,
    modulePath: buttonPath,
    exportName: "Button",
  });
  assert.ok(ws.immutableCheckoutDir, "Expected local immutable fixture checkout to prebuild simulated sandbox artifact");
  const fixtureFiles = ws.files.slice(0, 120);

  // Pre-build the real reusable preview template once using the repo's real preview bundler
  // (simulates the isolated Vercel sandbox worker output for litterthanlit/litt.md@baseSha).
  const prebuiltPreview = await buildLiveComponentPreviewDocument({
    files: [],
    repoDir: ws.immutableCheckoutDir,
    packageRoot: ws.packageRoot || rootPath,
    nodeModulesDirs: ws.nodeModulesDirs.length > 0 ? ws.nodeModulesDirs : [LITT_NODE_MODULES],
    modulePath: buttonPath,
    exportName: "Button",
    reusableTemplate: true,
    stylePaths: ws.stylePaths,
  });
  assert.equal(prebuiltPreview.ok, true, `Failed to prebuild reusable template: ${(prebuiltPreview as any).error}`);
  // Now enable hosted sandbox mode for the entire Next.js route + drawer trace!
  process.env.STUDIO_COMPONENT_SANDBOX = "vercel";
  const builtComponent: BuiltComponent = {
    repoKey,
    baseSha,
    modulePath: buttonPath,
    exportName: "Button",
    packageRoot: rootPath,
    lockSha256,
    files: fixtureFiles,
    analysis: analyzeComponentStatic({
      repoKey, commitSha: baseSha, packageRoot: rootPath,
      modulePath: buttonPath, exportName: "Button", files: fixtureFiles,
    }),
    html: (prebuiltPreview as { ok: true; html: string }).html,
  };
  const compressed = gzipSync(Buffer.from(JSON.stringify(builtComponent), "utf8"));
  const preparedBytes: PreparedBytes = {
    payload: compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength),
    lockSha256,
  };

  const prepHandlers = await import("../convex/componentPreparations");
  const decisionHandlers = await import("../convex/componentDecisions");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "cold-trace-owner");
  const typedProjectId = projectId as Id<"projects">;
  await db.ctx().db.patch(projectId, {
    linkedRepo: {
      source: "github",
      fullName: repoKey,
      rootPath,
      lastSyncedRef: baseSha,
      installationId,
    },
  });
  db.insertRaw("githubInstallations", { userId, installationId });

  // FakeConvex-backed Convex client passed via lib/convex/server replacement
  let mutationTail: Promise<unknown> = Promise.resolve();
  const fakeConvexClient = {
    query: async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      if (name === "componentPreparations:status") {
        db.as(null);
        return db.run(prepHandlers.status, args);
      }
      if (name === "componentDecisions:getDecision") {
        db.as(userId);
        return db.run(decisionHandlers.getDecision, args);
      }
      throw new Error(`Unexpected Convex query in cold drawer trace: ${name}`);
    },
    mutation: (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      const exec = () => {
        if (name === "componentPreparations:claim") {
          db.as(null);
          return db.run(prepHandlers.claim, args);
        }
        if (name === "componentPreparations:update") {
          db.as(null);
          return db.run(prepHandlers.update, args);
        }
        if (name === "componentDecisions:openOrResumeDecision") {
          db.as(userId);
          return db.run(decisionHandlers.openOrResumeDecision, args);
        }
        if (name === "componentDecisions:recordPreparedApproval") {
          db.as(null);
          return db.run(decisionHandlers.recordPreparedApproval, args);
        }
        throw new Error(`Unexpected Convex mutation in cold drawer trace: ${name}`);
      };
      const next = mutationTail.then(exec, exec);
      mutationTail = next.then(() => undefined, () => undefined);
      return next;
    },
  };

  // Controllable simulated sandbox execution so the drawer genuinely observes intermediate phases
  let sandboxStarts = 0;
  const sandboxPhases: PreparationPhase[] = [];
  let releaseSandbox: (() => void) | null = null;
  let sandboxReadyDone: Promise<void> = Promise.resolve();
  let resolveSandboxDone!: () => void;
  const sandboxGate = new Promise<void>((resolve) => {
    releaseSandbox = resolve;
  });
  sandboxReadyDone = new Promise<void>((resolve) => {
    resolveSandboxDone = resolve;
  });
  const scheduledWork: Array<Promise<void>> = [];

  const load = createRequire(path.join(ROOT, "package.json"));
  const originals = new Map<string, NodeModule | undefined>();
  const replace = (resolvedId: string, exports: object) => {
    originals.set(resolvedId, load.cache[resolvedId]);
    load.cache[resolvedId] = { id: resolvedId, filename: resolvedId, exports, loaded: true } as NodeModule;
  };

  let componentsPOST!: (req: NextRequest) => Promise<Response>;
  let previewPOST!: (req: NextRequest) => Promise<Response>;
  const auth = { ok: true, actingUserId: userId, projectId };

  try {
    const nextServerId = load.resolve("next/server");
    const realNextServer = load(nextServerId);
    replace(nextServerId, {
      ...realNextServer,
      after: (work: () => Promise<void>) => {
        scheduledWork.push(
          Promise.resolve().then(async () => {
            await work();
            resolveSandboxDone();
          }),
        );
      },
    });

    replace(load.resolve("./lib/convex/server.ts"), {
      getConvexClient: () => fakeConvexClient,
      getConvexInternalApiSecret: () => SECRET,
    });

    const buildModId = load.resolve("./lib/components/sandbox/build.ts");
    const realBuildMod = load(buildModId);
    replace(buildModId, {
      ...realBuildMod,
      buildHostedComponent: async (
        _input: BuildTarget,
        _token: string | null,
        deps: { progress: (phase: PreparationPhase) => Promise<void> },
      ) => {
        sandboxStarts += 1;
        sandboxPhases.push("discovering");
        await deps.progress("discovering");
        await sandboxGate;
        sandboxPhases.push("downloading");
        await deps.progress("downloading");
        sandboxPhases.push("building");
        await deps.progress("building");
        return preparedBytes;
      },
    });

    replace(load.resolve("./lib/agent/agent-api-auth.ts"), {
      authorizeAgentRequest: async () => auth,
      authorizeAgentProjectAccess: async () => auth,
      agentConvexAuthFromResult: () => auth,
    });
    replace(load.resolve("./lib/agent/agent-rate-limit.ts"), { agentRateLimitSubject: () => userId });
    replace(load.resolve("./lib/security/api-guard.ts"), {
      API_LIMITS: {},
      readGuardedJson: async (req: NextRequest) => ({ ok: true, body: await req.json() }),
    });
    replace(load.resolve("./lib/security/origin.ts"), {
      canonicalOriginFromRequest: () => "https://studio.example.com",
    });
    replace(load.resolve("./lib/agent/agent-repo-context.ts"), {
      resolveReadOnlyRepoTokenForProject: async () => "simulated-github-installation-token",
    });
    replace(load.resolve("./lib/agent/convex-agent-client.ts"), {
      agentLoadRepoSnapshot: async () => ({
        ownerId: userId,
        projectId: typedProjectId,
        linkedRepo: {
          source: "github" as const,
          fullName: repoKey,
          rootPath,
          lastSyncedRef: baseSha,
          installationId,
        },
      }),
      agentOpenOrResumeComponentDecision: async (_: unknown, args: Record<string, unknown>) => {
        db.as(userId);
        return db.run(decisionHandlers.openOrResumeDecision, args);
      },
      agentGetComponentDecision: async (_: unknown, args: Record<string, unknown>) => {
        db.as(userId);
        return db.run(decisionHandlers.getDecision, args);
      },
      agentRecordPreparedApproval: async (_: unknown, args: Record<string, unknown>) => {
        db.as(userId);
        return db.run(decisionHandlers.recordPreparedApproval, { ...args, serviceSecret: SECRET, actingUserId: userId });
      },
    });

    for (const rel of [
      "./lib/components/sandbox/prepare.ts",
      "./app/api/agent/components/route.ts",
      "./app/api/agent/components/preview/route.ts",
    ]) {
      const id = load.resolve(rel);
      originals.set(id, load.cache[id]);
      delete load.cache[id];
    }

    componentsPOST = load(load.resolve("./app/api/agent/components/route.ts")).POST;
    previewPOST = load(load.resolve("./app/api/agent/components/preview/route.ts")).POST;
  } finally {
    for (const [id, original] of originals) {
      if (original) load.cache[id] = original;
      else delete load.cache[id];
    }
  }

  // Bundle the real LiveComponentDrawer for Chromium
  const builtApp = await esbuild.build({
    stdin: {
      resolveDir: ROOT,
      loader: "tsx",
      contents: `
        import React, { useState } from "react";
        import { createRoot } from "react-dom/client";
        import { LiveComponentDrawer } from "./app/canvas-v1/components/LiveComponentDrawer";

        function ColdHarness() {
          const cfg = window.__COLD_TRACE_CFG__;
          const [decisionId, setDecisionId] = useState(null);
          return (
            <div style={{ minHeight: "100vh", background: "#f4f4f5", padding: 20, fontFamily: "system-ui" }}>
              <div style={{ maxWidth: 460, background: "#fff", border: "1px solid #e4e4e7", borderRadius: 12, padding: 12 }}>
                <div style={{ fontSize: 12, color: "#71717a", marginBottom: 8 }}>
                  Hosted Cold Open Trace (STUDIO_COMPONENT_SANDBOX=vercel)
                </div>
                <LiveComponentDrawer
                  projectId={cfg.projectId}
                  selectedComponent={cfg.componentItem}
                  decisionId={decisionId}
                  onDecisionChange={setDecisionId}
                  onClose={() => {}}
                />
              </div>
            </div>
          );
        }
        createRoot(document.getElementById("root")).render(<ColdHarness />);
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
  const appScript = builtApp.outputFiles[0]!.text;

  const t0 = Date.now();
  const trace: Array<Record<string, unknown>> = [];
  let statusPolls = 0;
  let capturedProgressShot = false;
  let releaseAfterProgress = false;

  const browser = await chromium.launch({
    headless: true,
    executablePath: resolveChromiumExecutable(),
  });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(45_000);
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") {
        console.log(`  [browser ${msg.type()}]`, msg.text());
      }
    });
    page.on("pageerror", (err) => {
      console.log("  [browser pageerror]", err.message);
    });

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
        // Force genuine cold open without client repoFiles or baseSha hints
        trace.push({
          seq: trace.length + 1,
          elapsedMs: Date.now() - t0,
          route: ep,
          requestBody: route.request().postDataJSON(),
          status: 404,
          responseSummary: { error: "Cold cache miss (no local file or SHA hint)" },
          preparationRows: db.rows("componentPreparations").length,
          decisionRows: db.rows("componentDecisions").length,
          sandboxStarts,
        });
        return route.fulfill({ status: 404, json: { error: "Not cached" } });
      }
      if (ep === "/api/agent/components" || ep === "/api/agent/components/preview") {
        const reqBody = route.request().postDataJSON();
        const handler = ep === "/api/agent/components" ? componentsPOST : previewPOST;
        db.as(userId);
        const res = await handler(
          new NextRequest(route.request().url(), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(reqBody),
          }),
        );
        const json = await res.json();
        const summary: Record<string, unknown> = {
          ok: json.ok,
          ...(json.status ? { status: json.status } : {}),
          ...(json.code ? { code: json.code } : {}),
          ...(json.phase ? { phase: json.phase } : {}),
          ...(json.statusAction ? { statusAction: json.statusAction } : {}),
          ...(json.repoKey ? { repoKey: json.repoKey } : {}),
          ...(json.baseSha ? { baseSha: json.baseSha } : {}),
          ...(json.rootPath !== undefined ? { rootPath: json.rootPath } : {}),
          ...(json.installationId !== undefined ? { installationId: json.installationId } : {}),
          ...(json.decisionId ? { decisionId: json.decisionId } : {}),
          ...(json.html ? { htmlBytes: Buffer.byteLength(json.html, "utf8") } : {}),
          ...(json.preparation ? { preparation: json.preparation } : {}),
          ...(json.blockers ? { blockers: json.blockers } : {}),
          ...(json.error ? { error: json.error } : {}),
        };
        trace.push({
          seq: trace.length + 1,
          elapsedMs: Date.now() - t0,
          route: ep,
          action: reqBody.action ?? "preview",
          requestIdentity: {
            hasBaseSha: reqBody.baseSha !== undefined,
            baseSha: reqBody.baseSha ?? null,
            repoKey: reqBody.repoKey ?? null,
            rootPath: reqBody.rootPath ?? null,
            installationId: reqBody.installationId ?? null,
            hasRepoFiles: Array.isArray(reqBody.repoFiles) && reqBody.repoFiles.length > 0,
            hasFiles: Array.isArray(reqBody.files) && reqBody.files.length > 0,
          },
          status: res.status,
          responseSummary: summary,
          preparationRows: db.rows("componentPreparations").length,
          decisionRows: db.rows("componentDecisions").length,
          sandboxStarts,
        });
        console.log(
          `  [${trace.length}] POST ${ep} (${reqBody.action ?? "preview"}) -> ${res.status} ` +
            `${json.status ?? json.code ?? "ok"} phase=${json.phase ?? "-"} preps=${db.rows("componentPreparations").length} starts=${sandboxStarts}`,
        );
        if (reqBody.action === "preparation_status") {
          statusPolls += 1;
          if (statusPolls === 1 && !releaseAfterProgress) {
            releaseAfterProgress = true;
            // Let React paint the "discovering" status note, then finish the simulated sandbox build
            setTimeout(async () => {
              if (!capturedProgressShot) {
                capturedProgressShot = true;
                await page.screenshot({
                  path: path.join(SCREENSHOTS_DIR, "01-drawer-cold-progress.png"),
                  fullPage: false,
                });
              }
              releaseSandbox?.();
              await sandboxReadyDone;
            }, 400);
          }
        }
        return route.fulfill({ status: res.status, json });
      }
      if (ep === "/__convex/query") {
        const { args } = route.request().postDataJSON();
        db.as(userId);
        const data = await db.run(decisionHandlers.getDecision, args);
        return route.fulfill({ json: { data } });
      }
      if (ep === "/__convex/mutation") {
        const { args } = route.request().postDataJSON();
        db.as(userId);
        if ("values" in args) {
          const data = await db.run(decisionHandlers.saveExperiment, args);
          return route.fulfill({ json: { data } });
        }
        throw new Error(`Unexpected mutation in hosted cold trace: ${JSON.stringify(Object.keys(args))}`);
      }
      return route.abort();
    });

    await page.goto("http://studio.test/");
    await page.evaluate(
      (cfg) => {
        (window as any).__COLD_TRACE_CFG__ = cfg;
      },
      {
        projectId,
        componentItem: {
          name: "Button",
          filePath: buttonPath,
          props: ["variant", "size"],
          importPath: "@/components/button",
        },
      },
    );
    await page.addScriptTag({ content: appScript });

    // Wait for the cold preparation to finish and the actual Button to render inside the iframe
    const frame = page.frameLocator("iframe");
    await frame.locator("button").first().waitFor({ state: "visible", timeout: 40_000 });
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02-drawer-cold-ready.png"),
      fullPage: false,
    });

    // Switch context to matte, customize press scale, save, then click Approve to prove hosted
    // approval stays explicitly blocked with TRUSTED_WORKSPACE_UNAVAILABLE (zero approvals created).
    const materialSelect = page.locator('select[aria-label="Context Material"]');
    await materialSelect.waitFor({ state: "visible" });
    await materialSelect.selectOption("matte");
    await frame.locator('button[data-body="matte"]').first().waitFor({ state: "visible" });

    await page.getByText(/All properties/).click();
    const pressCtrl = page.getByLabel(/press scale/i).first();
    await pressCtrl.waitFor({ state: "visible" });
    await pressCtrl.fill("0.94");
    await pressCtrl.dispatchEvent("change");

    // Select exact target instance so patchPreview is unambiguous, then save
    await page.getByText("Source & Approval", { exact: true }).click();
    await page
      .locator('select[aria-label="Target instance"]')
      .selectOption('<Button variant="primary">Save</Button>');

    await page.getByText("Save experiment B", { exact: true }).click();
    await page.getByText(/rev 2/).waitFor();

    // Click Approve in hosted mode -> drawer must display the explicit TRUSTED_WORKSPACE_UNAVAILABLE block
    const approveBtn = page.getByText("Approve frozen target", { exact: true });
    await approveBtn.click();
    await page.getByRole("alert").filter({ hasText: /Approval blocked|TRUSTED_WORKSPACE_UNAVAILABLE/i }).waitFor({
      state: "visible",
    });
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02b-drawer-hosted-approval-blocked.png"),
      fullPage: false,
    });

    await Promise.all(scheduledWork);
    await ctx.close();

    // Assertions on the full HTTP trace
    const openCalls = trace.filter((t) => t.route === "/api/agent/components" && t.action === "open");
    const statusCalls = trace.filter(
      (t) => t.route === "/api/agent/components" && t.action === "preparation_status",
    );
    const previewCalls = trace.filter((t) => t.route === "/api/agent/components/preview");
    const prepApprovalCalls = trace.filter(
      (t) => t.route === "/api/agent/components" && t.action === "prepare_approval",
    );

    assert.equal(
      (openCalls[0]?.requestIdentity as any)?.hasBaseSha,
      false,
      "Initial cold open must start without a client baseSha hint",
    );
    assert.equal(openCalls[0]?.status, 202, "Initial cold open must return 202 COMPONENT_PREPARING");
    assert.equal(
      (openCalls[0]?.responseSummary as any)?.statusAction,
      "preparation_status",
      "202 response must advertise read-only statusAction: preparation_status",
    );
    assert.ok(statusCalls.length >= 2, `Expected >=2 passive preparation_status polls, got ${statusCalls.length}`);
    for (const sc of statusCalls) {
      assert.equal(
        (sc.requestIdentity as any).baseSha,
        baseSha,
        "Every passive preparation_status poll must pin the first baseSha",
      );
      assert.equal(
        (sc.requestIdentity as any).repoKey,
        repoKey,
        "Every passive preparation_status poll must pin the first repoKey",
      );
      assert.equal(
        (sc.requestIdentity as any).rootPath,
        rootPath,
        "Every passive preparation_status poll must pin the first rootPath",
      );
      assert.equal(
        (sc.requestIdentity as any).installationId,
        installationId,
        "Every passive preparation_status poll must pin the first installationId",
      );
      assert.equal(sc.decisionRows, 0, "Passive status polls must never create a decision");
    }
    assert.equal(
      (openCalls[1]?.requestIdentity as any)?.baseSha,
      baseSha,
      "Completion open must send the pinned baseSha",
    );
    assert.equal(openCalls[1]?.status, 200, "Completion open must succeed on the cached preparation");
    assert.ok(previewCalls.length >= 1, "Preview route must be called");
    assert.equal(previewCalls[0]?.status, 200, "Initial preview must succeed from the cached preparation");
    assert.equal(db.rows("componentPreparations").length, 1, "Exactly ONE preparation row must exist");
    assert.equal(sandboxStarts, 1, "Exactly ONE sandbox build must have started");
    assert.equal(prepApprovalCalls.length, 1, "Hosted Approve click must hit prepare_approval");
    assert.equal(
      (prepApprovalCalls[0]?.responseSummary as any)?.status,
      "blocked",
      "Hosted prepare_approval must be blocked",
    );
    assert.equal(
      (prepApprovalCalls[0]?.responseSummary as any)?.blockers?.[0]?.code,
      "TRUSTED_WORKSPACE_UNAVAILABLE",
      "Hosted prepare_approval blocker must be TRUSTED_WORKSPACE_UNAVAILABLE",
    );
    assert.equal(db.rows("componentApprovals").length, 0, "Hosted block must create ZERO approvals");
    assert.equal(db.rows("componentJobs").length, 0, "Hosted trace must create ZERO implementation jobs");

    const report = {
      mode: "hosted_routes_with_local_simulated_sandbox_and_fake_convex",
      repoKey,
      baseSha,
      rootPath,
      installationId,
      sandboxStarts,
      sandboxPhases,
      preparationRows: db.rows("componentPreparations").length,
      decisionRows: db.rows("componentDecisions").length,
      approvalRows: db.rows("componentApprovals").length,
      jobRows: db.rows("componentJobs").length,
      statusPolls: statusCalls.length,
      hostedApprovalBlockedCode: (prepApprovalCalls[0]?.responseSummary as any)?.blockers?.[0]?.code,
      trace,
    };
    writeFileSync(path.join(OUT_DIR, "cold-drawer-trace.json"), JSON.stringify(report, null, 2));
    console.log(
      `PASS Cold Drawer Trace: preps=1 starts=1 statusPolls=${statusCalls.length} ` +
        `openStatus=${openCalls[0]?.status}->${openCalls[1]?.status} preview=${previewCalls[0]?.status} ` +
        `hostedApproval=${report.hostedApprovalBlockedCode}`,
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
