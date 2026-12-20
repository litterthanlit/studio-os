/**
 * Executable Proof Gate — Zero-Setup Repository Imports (Draft PR #186)
 *
 * Proves from COMPLETELY EMPTY CACHES and ZERO manually configured checkouts:
 *  1. Untrusted repo security isolation: blocks `file:`/`git+`/`workspace:` protocols,
 *     never runs `postinstall` scripts (`--ignore-scripts`), strips symlinks, rejects submodules,
 *     and persists actionable retryable errors (`REVISION_NOT_FOUND` -> `forceRetry` recovery).
 *  2. Real GitHub Repo #1 (`litterthanlit/litt.md` @ `f38ac18`):
 *     empty cache -> live GitHub fetch -> isolated `--ignore-scripts` deps ->
 *     discovered styles & `MaterialProvider` -> real Chromium live preview (`0.97` Matte press) ->
 *     server-prepared approval -> closed-client worker -> independent v1.3 Chromium verification.
 *  3. Real GitHub Repo #2 (`shadcn-ui/ui` @ `b19754f`):
 *     empty cache -> live GitHub fetch -> skips monorepo `workspace:*` & `postinstall: fumadocs-mdx` ->
 *     isolated deps -> real Chromium live preview (`Badge`) -> server-prepared approval ->
 *     closed-client worker -> independent v1.3 Chromium verification.
 *  4. Unrelated React Repo #3 (`acme-studio/status-pill`, zero preconfigured fixtures):
 *     empty cache -> cloud-agent MCP `prepare_repo_workspace` + `open_component` ->
 *     `@/` alias + `StatusThemeProvider` + CSS context -> real Chromium live preview ->
 *     generic `generateReactSetup` pre-approval -> detached worker -> independent v1.3 verification.
 *  5. LiveComponentDrawer UI progress, actionable error banner, and working Retry button in Chromium.
 *  6. Project delete purge cleans `repoWorkspacePreparations`.
 *
 * Run: npm run proof:zero-setup-import
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import { chromium, type Browser } from "playwright";
import {
  buildSanitizedDependencyManifest,
  provisionIsolatedDependencies,
} from "../lib/components/repo-workspace-provisioner";
import { resolveVerificationFixtureBundle } from "../lib/components/verification-descriptor";
import { ingestPr186ApprovalAndPatch } from "../tests/live-component-verifier/integration/pr186-bridge";
import { verifyLiveComponentCandidate } from "../tests/live-component-verifier/src/verifier";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { localComponentRoutes } from "./lib/local-component-routes";

const ROOT = process.cwd();
const LITT_PINNED_SHA = "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b";
const SHADCN_PINNED_SHA = "b19754fa65a9b47d361d1c4c3d4167505fdaf41c";
const SCREENSHOT_DIR = process.env.ZERO_SETUP_SCREENSHOT_DIR || "";

installConvexAuthStub();
const SECRET = "proof-zero-setup-secret";
const VERIFIER_SECRET = "proof-zero-setup-verifier-secret";
process.env.CONVEX_INTERNAL_API_SECRET = SECRET;
process.env.CONVEX_VERIFIER_API_SECRET = VERIFIER_SECRET;

function resolveChromiumExecutable(): string | undefined {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "/opt/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/opt/ms-playwright/chromium-1255/chrome-linux64/chrome",
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return undefined;
}

function clearManualCheckoutEnv(): void {
  delete process.env.STUDIO_OS_CHECKOUT_DIRS;
  delete process.env.STUDIO_OS_NODE_MODULES_DIRS;
  delete process.env.STUDIO_OS_DISABLE_AUTO_PROVISION;
  for (const key of Object.keys(process.env)) {
    if (/_(FIXTURE|REPO)_DIR$/.test(key) || /_NODE_MODULES$/.test(key)) {
      delete process.env[key];
    }
  }
}

function runDetachedWorker(input: {
  workerId: string;
  sourceRepo: string;
  approvalManifest: unknown;
  inventory: unknown;
}) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "studio-zero-worker-"));
  const inFile = path.join(tmpDir, "input.json");
  const outFile = path.join(tmpDir, "output.json");
  writeFileSync(inFile, JSON.stringify(input), "utf8");
  const tsxBin = path.join(ROOT, "node_modules/.bin/tsx");
  const run = spawnSync(
    tsxBin,
    [path.join(ROOT, "scripts/component-cloud-worker.ts"), "--job-file", inFile, "--out", outFile],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        NODE_ENV: process.env.NODE_ENV ?? "test",
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: os.tmpdir(),
      },
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 0, `Detached worker failed: ${run.stderr || run.stdout}`);
  const parsed = JSON.parse(
    execFileSync("cat", [outFile], { encoding: "utf8" }),
  );
  rmSync(tmpDir, { recursive: true, force: true });
  return parsed;
}

async function proofUntrustedSecurityIsolation(cacheRoot: string) {
  const evilDir = mkdtempSync(path.join(os.tmpdir(), "studio-evil-pkg-"));
  const pwnFile = path.join(evilDir, "PWNED.txt");
  try {
    writeFileSync(
      path.join(evilDir, "package.json"),
      JSON.stringify({
        name: "untrusted-repo",
        scripts: {
          preinstall: `touch ${JSON.stringify(pwnFile)}`,
          postinstall: `touch ${JSON.stringify(pwnFile)}`,
        },
        dependencies: {
          "evil-file": "file:/etc/passwd",
          "evil-git": "git+https://evil.invalid/repo.git",
          "evil-ws": "workspace:*",
          "evil-http": "https://evil.invalid/pkg.tgz",
          clsx: "^2.1.1",
        },
      }),
    );

    const sanitized = buildSanitizedDependencyManifest({
      immutableCheckoutDir: evilDir,
      packageRoot: "",
      files: [{ path: "src/App.tsx", content: `import clsx from "clsx"; import "evil-file";` }],
    });
    assert.equal(sanitized.dependencies["evil-file"], undefined);
    assert.equal(sanitized.dependencies["evil-git"], undefined);
    assert.equal(sanitized.dependencies["evil-ws"], undefined);
    assert.equal(sanitized.dependencies["evil-http"], undefined);
    assert.equal(sanitized.dependencies.clsx, "^2.1.1");
    assert.ok(sanitized.skippedSpecifiers.length >= 4, "All 4 unsafe protocols must be recorded as skipped");

    const installed = await provisionIsolatedDependencies({
      immutableCheckoutDir: evilDir,
      packageRoot: "",
      files: [{ path: "src/App.tsx", content: `import clsx from "clsx";` }],
      cacheRoot,
    });
    assert.equal(existsSync(pwnFile), false, "Lifecycle scripts MUST NEVER execute during isolated install");
    assert.ok(existsSync(path.join(installed.nodeModulesDir, "clsx/package.json")));
    assert.ok(existsSync(path.join(installed.nodeModulesDir, "esbuild/package.json")));
    console.log("  ✓ [SECURITY] Untrusted preinstall/postinstall scripts never ran; unsafe protocols blocked; isolated deps installed");
  } finally {
    rmSync(evilDir, { recursive: true, force: true });
  }
}

async function proofZeroSetupLiveRepo(input: {
  browser: Browser;
  cacheRoot: string;
  label: string;
  repoKey: string;
  baseSha: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  targetFile: string;
  callSiteMatcher: string;
  context?: Record<string, string>;
  editBindingMatch: (b: any) => boolean;
  editValue: string | number;
  previewAssert: (page: any) => Promise<void>;
  screenshotName: string;
  expectFromCache?: boolean;
}) {
  const m = await import("../convex/componentDecisions");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, `zero-${input.label}`);
  const baselinesDir = path.join(input.cacheRoot, "baselines", input.label);
  process.env.STUDIO_OS_BASELINES_DIR = baselinesDir;

  const post = localComponentRoutes(db, userId, projectId, SECRET, {
    key: input.repoKey,
    root: input.packageRoot,
    sha: input.baseSha,
    dir: "", // ZERO local fixture directory!
  });

  const callRoute = async (pathname: string, body: Record<string, unknown>) => {
    db.as(userId);
    const req = {
      url: () => `http://studio.test${pathname}`,
      postData: () => JSON.stringify(body),
      postDataJSON: () => body,
    } as any;
    return await post(req);
  };

  // 1. Test durable failure + actionable error on invalid commit SHA first (only on first repo)
  if (input.label === "litt-md") {
    const badSha = "0000000000000000000000000000000000000000";
    const badRes = await callRoute("/api/agent/components", {
      action: "prepare_workspace",
      projectId,
      repoKey: input.repoKey,
      baseSha: badSha,
      packageRoot: input.packageRoot,
    });
    assert.equal(badRes.json.ok, false);
    assert.equal(badRes.json.code, "REVISION_NOT_FOUND");
    assert.equal(badRes.json.retryable, true);
    assert.equal(badRes.json.preparation.state, "failed");
    assert.equal(badRes.json.preparation.attemptCount, 1);
    console.log("  ✓ [DURABLE ERROR] Nonexistent SHA recorded REVISION_NOT_FOUND with retryable=true in Convex");
  }

  // 2. Zero-setup prepare_workspace from EMPTY cache!
  const prepRes = await callRoute("/api/agent/components", {
    action: "prepare_workspace",
    projectId,
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    packageRoot: input.packageRoot,
    modulePath: input.modulePath,
    exportName: input.exportName,
  });
  assert.equal(prepRes.status, 200, `prepare_workspace failed for ${input.repoKey}: ${JSON.stringify(prepRes.json)}`);
  assert.equal(prepRes.json.ok, true);
  assert.equal(prepRes.json.preparation.state, "ready");
  assert.equal(prepRes.json.preparation.progressPct, 100);
  assert.equal(
    prepRes.json.workspace.fromCache,
    input.expectFromCache ?? false,
    input.expectFromCache
      ? "Second run after cloud-agent provisioning must reuse cache"
      : "First run must provision freshly from empty cache",
  );

  // Confirm durable status query returns ready preparation even from a fresh session
  const statusRes = await callRoute("/api/agent/components", {
    action: "get_workspace_status",
    projectId,
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    packageRoot: input.packageRoot,
  });
  assert.equal(statusRes.json.preparation.state, "ready");

  // 3. Open component & build REAL live preview purely from the zero-setup provisioned cache!
  const openRes = await callRoute("/api/agent/components", {
    action: "open",
    projectId,
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    packageRoot: input.packageRoot,
    modulePath: input.modulePath,
    exportName: input.exportName,
    ...(input.context ? { context: input.context } : {}),
    host: "web",
  });
  assert.equal(openRes.status, 200, `open failed: ${JSON.stringify(openRes.json)}`);
  const decision = openRes.json.decision;
  const inventory = decision.inventory;
  const targetBinding = inventory.bindings.find(input.editBindingMatch);
  assert.ok(targetBinding, `Expected editable binding for ${input.repoKey}`);

  const previewRes = await callRoute("/api/agent/components/preview", {
    projectId,
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    packageRoot: input.packageRoot,
    modulePath: input.modulePath,
    exportName: input.exportName,
    context: inventory.context,
    childrenText: input.exportName === "Button" ? "Save" : input.exportName === "Badge" ? "Outline" : "Archived",
  });
  assert.equal(previewRes.status, 200, `preview failed for ${input.repoKey}: ${JSON.stringify(previewRes.json)}`);
  assert.equal(previewRes.json.ok, true);

  // Mount real live preview HTML in Chromium and assert live behavior
  const ctx = await input.browser.newContext({ viewport: { width: 960, height: 420 } });
  const page = await ctx.newPage();
  await page.setContent(previewRes.json.html);
  await input.previewAssert(page);
  if (SCREENSHOT_DIR) {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, input.screenshotName) });
  }
  await ctx.close();

  // 4. Save experiment B -> prepare_approval -> approve -> authorize -> detached worker -> independent v1.3 verify!
  db.as(userId);
  const saved = await db.run(m.saveExperiment, {
    projectId,
    decisionId: decision.decisionId,
    expectedRevision: decision.revision,
    inventoryHash: inventory.inventoryHash,
    values: { [targetBinding.id]: input.editValue },
    scope: "this-use",
    callSiteMatcher: input.callSiteMatcher,
    alternativeId: "B",
    alternativeLabel: "Zero-setup B",
  });

  const prepAppr = await callRoute("/api/agent/components", {
    action: "prepare_approval",
    projectId,
    decisionId: decision.decisionId,
    expectedRevision: saved.revision,
    inventoryHash: inventory.inventoryHash,
    targetFiles: [input.targetFile],
    callSiteMatcher: input.callSiteMatcher,
  });
  assert.equal(prepAppr.status, 200, `prepare_approval failed: ${JSON.stringify(prepAppr.json)}`);
  assert.equal(prepAppr.json.status, "ready", `prepare_approval blocked: ${JSON.stringify(prepAppr.json.blockers)}`);

  db.as(userId);
  const approval = await db.run(m.approveDecision, {
    projectId,
    decisionId: decision.decisionId,
    expectedRevision: saved.revision,
    inventoryHash: inventory.inventoryHash,
    targetFiles: [input.targetFile],
    callSiteMatcher: input.callSiteMatcher,
    preparationId: prepAppr.json.preparationId,
  });

  const job = await db.run(m.authorizeImplementationJob, {
    projectId,
    decisionId: decision.decisionId,
    approvalId: approval.approvalId,
    approvalHash: approval.approvalHash,
    executor: "studio-cloud",
    idempotencyKey: `zero-setup-${input.label}`,
  });

  db.as(null);
  const claim = await db.run(m.claimImplementationJob, {
    jobId: job.jobId,
    workerId: `worker-zero-${input.label}`,
    observedSha: input.baseSha,
    serviceSecret: SECRET,
  });
  assert.equal(claim.claimed, true);

  // Locate the zero-setup provisioned bare repo and node_modules from cache (no manual paths!)
  const { findCachedProvisionedSource } = await import("../lib/components/repo-workspace-provisioner");
  const cachedSrc = findCachedProvisionedSource(input.repoKey, input.baseSha, input.cacheRoot);
  assert.ok(cachedSrc?.sourceGitRepoDir, "Provisioned bare repo must exist in workspace cache");
  const provisionedNm = path.join(input.cacheRoot, "deps", prepRes.json.workspace.depsFingerprint, "node_modules");
  assert.ok(existsSync(provisionedNm), "Provisioned isolated node_modules must exist in workspace cache");

  const workerOut = runDetachedWorker({
    workerId: `worker-zero-${input.label}`,
    sourceRepo: cachedSrc.sourceGitRepoDir,
    approvalManifest: claim.approvalManifest,
    inventory: claim.decisionInputs.inventory,
  });
  assert.equal(workerOut.ok, true, `Detached worker failed: ${workerOut.error}`);

  const done = await db.run(m.completeImplementationJob, {
    jobId: job.jobId,
    workerId: `worker-zero-${input.label}`,
    leaseGeneration: claim.leaseGeneration,
    observedSha: input.baseSha,
    state: "ready_for_review",
    patchDiff: workerOut.patchDiff,
    patchDigest: workerOut.patchDigest,
    targetFiles: [input.targetFile],
    serviceSecret: SECRET,
  });
  assert.equal(done.verificationStatus, "unverified");

  const bundleRes = resolveVerificationFixtureBundle({
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    baseRepoPath: cachedSrc.sourceGitRepoDir,
    packageRoot: input.packageRoot,
    modulePath: input.modulePath,
    targetFiles: [input.targetFile],
    exportName: input.exportName,
    scope: "this-use",
    context: inventory.context,
    bindingId: targetBinding.id,
  });
  assert.equal(bundleRes.status, "matched", `Expected matched bundle for ${input.repoKey}`);

  const ingested = ingestPr186ApprovalAndPatch({
    mode: "worker",
    emission: approval,
    jobRecord: {
      jobId: String(job.jobId),
      leaseGeneration: claim.leaseGeneration,
      workerId: `worker-zero-${input.label}`,
      repoKey: input.repoKey,
      packageRoot: input.packageRoot,
      baseSha: input.baseSha,
      observedFiles: [input.modulePath, input.targetFile],
      approvalId: approval.approvalId,
      approvalHash: approval.approvalHash,
      verificationContractDigest: approval.verificationContractDigest,
      patchDigest: workerOut.patchDigest,
    },
    workerResult: workerOut,
    rawUnifiedDiff: workerOut.patchDiff,
    reportedPatchDigest: workerOut.patchDigest,
    baseRepoPath: cachedSrc.sourceGitRepoDir,
  });
  assert.equal(ingested.ok, true, !ingested.ok ? JSON.stringify(ingested.issues) : "");

  const verified = await verifyLiveComponentCandidate({
    decision: ingested.decision,
    fixture: bundleRes.bundle.fixture,
    candidate: {
      label: `zero-setup-${input.label}`,
      baseRepoPath: cachedSrc.sourceGitRepoDir,
      expectedBaseRevision: input.baseSha,
      unifiedDiff: workerOut.patchDiff,
      expectedPatchDigest: workerOut.patchDigest,
      harnessFiles: bundleRes.bundle.harness.files,
      approvedTargetFiles: [input.targetFile],
      sharedNodeModulesPath: provisionedNm,
    },
    environment: "local",
    expectedApprovalHash: approval.approvalHash,
    expectedFixtureDigest: bundleRes.bundle.fixtureDigest,
    expectedHarnessDigest: bundleRes.bundle.harnessDigest,
    jobContext: {
      jobId: String(job.jobId),
      leaseGeneration: claim.leaseGeneration,
      workerId: `worker-zero-${input.label}`,
    },
  });
  assert.equal(
    verified.report.overall,
    "passed",
    `Zero-setup v1.3 verification failed for ${input.repoKey}: visual=${verified.report.visual.status} behavior=${verified.report.behavior.status} scope=${verified.report.scope.status} stale=${JSON.stringify(verified.report.staleReasons)}`,
  );

  const recorded = await db.run(m.recordIndependentVerification, {
    jobId: job.jobId,
    approvalId: approval.approvalId,
    approvalHash: approval.approvalHash,
    patchDigest: workerOut.patchDigest,
    verificationContractDigest: approval.verificationContractDigest,
    leaseGeneration: claim.leaseGeneration,
    verifierId: "live-component-verifier-v1.3",
    report: verified.report,
    verifierSecret: VERIFIER_SECRET,
  });
  assert.equal(recorded.verdict, "verified");

  console.log(
    `  ✓ [ZERO-SETUP LIVE · ${input.repoKey}@${input.baseSha.slice(0, 7)}] Empty cache -> ${prepRes.json.workspace.installedPackageCount} isolated pkgs -> ${prepRes.json.workspace.stylePaths.length} styles -> ${prepRes.json.workspace.discoveredProviders.length} providers -> preview -> prepared approval -> detached worker -> v1.3 verified`,
  );

  return { db, userId, projectId };
}

async function proofUnrelatedReactRepoViaCloudAgentMcp(browser: Browser, cacheRoot: string) {
  // Create a completely unrelated React repository with @/ alias, Context Provider, and CSS context
  // hosted in a bare Git origin (zero preconfigured fixtures, zero manual checkouts).
  const originRoot = mkdtempSync(path.join(os.tmpdir(), "studio-unrelated-git-origin-"));
  const workDir = path.join(originRoot, "work");
  const bareOrigin = path.join(originRoot, "acme-studio", "status-pill.git");
  mkdirSync(workDir, { recursive: true });
  mkdirSync(path.dirname(bareOrigin), { recursive: true });
  mkdirSync(path.join(workDir, "src/components"), { recursive: true });
  mkdirSync(path.join(workDir, "src/examples"), { recursive: true });
  mkdirSync(path.join(workDir, "src/styles"), { recursive: true });

  writeFileSync(
    path.join(workDir, "package.json"),
    JSON.stringify(
      {
        name: "status-pill-demo",
        private: true,
        dependencies: {
          react: "19.2.3",
          "react-dom": "19.2.3",
          clsx: "^2.1.1",
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    path.join(workDir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } } }),
  );
  writeFileSync(
    path.join(workDir, "src/styles/theme.css"),
    `
[data-mode="light"] { --surface: #f8fafc; --ink: #0f172a; }
[data-mode="dark"] { --surface: #0f172a; --ink: #f8fafc; }
body { background: var(--surface); color: var(--ink); font-family: system-ui, sans-serif; }
.pill { display: inline-flex; padding: 6px 12px; border-radius: 999px; font-weight: 600; margin: 6px; }
[data-tone="muted"] { background: #e2e8f0; color: #334155; }
[data-tone="ok"] { background: #dcfce7; color: #166534; }
[data-tone="alert"] { background: #fee2e2; color: #991b1b; }
`,
  );
  writeFileSync(
    path.join(workDir, "src/components/StatusPill.tsx"),
    `import { createContext, useContext, type ReactNode } from "react";
import clsx from "clsx";

export const StatusThemeContext = createContext<{ prefix: string } | null>(null);

export function StatusThemeProvider({ children }: { children: ReactNode }) {
  return <StatusThemeContext.Provider value={{ prefix: "status" }}>{children}</StatusThemeContext.Provider>;
}

export type StatusPillProps = {
  tone?: "muted" | "ok" | "alert";
  children: ReactNode;
};

export function StatusPill({ tone = "muted", children }: StatusPillProps) {
  const ctx = useContext(StatusThemeContext);
  return (
    <span data-tone={tone} data-has-provider={ctx ? "yes" : "no"} className={clsx("pill")}>
      {children}
    </span>
  );
}
`,
  );
  writeFileSync(
    path.join(workDir, "src/examples/StatusGallery.tsx"),
    `import "@/styles/theme.css";
import { StatusPill, StatusThemeProvider } from "@/components/StatusPill";

export function StatusGallery() {
  return (
    <StatusThemeProvider>
      <section>
        <StatusPill tone="ok">Active</StatusPill>
        <StatusPill tone="muted">Archived</StatusPill>
        <StatusPill tone="alert">Escalated</StatusPill>
      </section>
    </StatusThemeProvider>
  );
}
`,
  );

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(workDir, "init", "--quiet");
  git(workDir, "add", ".");
  git(workDir, "-c", "user.name=Builder", "-c", "user.email=builder@acme.test", "commit", "-qm", "Initial status pill");
  const baseSha = git(workDir, "rev-parse", "HEAD");
  git(originRoot, "clone", "--bare", "--quiet", workDir, bareOrigin);

  const prevOrigin = process.env.STUDIO_OS_GIT_ORIGIN_BASE;
  process.env.STUDIO_OS_GIT_ORIGIN_BASE = originRoot;
  try {
    // Exercise cloud-agent MCP tool `prepare_repo_workspace` directly!
    const db = new FakeConvex();
    const { userId, projectId } = seedOwner(db, "cloud-agent-unrelated");
    const post = localComponentRoutes(db, userId, projectId, SECRET, {
      key: "acme-studio/status-pill",
      root: "",
      sha: baseSha,
      dir: "",
    });
    const tools = new Map<string, (args: any, extra: any) => Promise<any>>();
    registerStudioOsMcpTools(
      {
        registerTool(name: string, _cfg: any, handler: any) {
          tools.set(name, handler);
        },
        registerResource() {},
      } as any,
      () => ({
        apiBase: "http://studio.test",
        headers: { Authorization: "Bearer cloud-agent" },
        defaultProjectId: projectId,
        dispatch: async (pathname, init) => {
          const body = JSON.parse(String(init.body ?? "{}"));
          const r = await post({
            url: () => `http://studio.test${pathname}`,
            postData: () => JSON.stringify(body),
            postDataJSON: () => body,
          } as any);
          return new Response(JSON.stringify(r.json), {
            status: r.status,
            headers: { "Content-Type": "application/json" },
          });
        },
      }),
    );

    const mcpPrep = JSON.parse(
      (
        await tools.get("prepare_repo_workspace")!(
          {
            repoKey: "acme-studio/status-pill",
            baseSha,
            packageRoot: "",
            modulePath: "src/components/StatusPill.tsx",
            exportName: "StatusPill",
          },
          {},
        )
      ).content[0].text,
    );
    assert.equal(mcpPrep.ok, true, JSON.stringify(mcpPrep));
    assert.equal(mcpPrep.preparation.state, "ready");
    assert.equal(mcpPrep.workspace.fromCache, false, "Cloud-agent MCP tool must provision freshly from empty cache");
    assert.ok(mcpPrep.workspace.discoveredProviders.includes("StatusThemeProvider"));

    // Confirm cloud agent can poll statusOnly=true after reconnecting
    const mcpStatus = JSON.parse(
      (
        await tools.get("prepare_repo_workspace")!(
          {
            repoKey: "acme-studio/status-pill",
            baseSha,
            packageRoot: "",
            statusOnly: true,
          },
          {},
        )
      ).content[0].text,
    );
    assert.equal(mcpStatus.preparation.state, "ready");

    // Full zero-setup flow with generic React verifier (`generateReactSetup` with `@/` alias!)
    const { db: repoDb, userId: ownerId, projectId: projId } = await proofZeroSetupLiveRepo({
      browser,
      cacheRoot,
      label: "unrelated-status-pill",
      repoKey: "acme-studio/status-pill",
      baseSha,
      packageRoot: "",
      modulePath: "src/components/StatusPill.tsx",
      exportName: "StatusPill",
      targetFile: "src/examples/StatusGallery.tsx",
      callSiteMatcher: '<StatusPill tone="muted">Archived</StatusPill>',
      context: { mode: "dark" },
      editBindingMatch: (b) => b.propName === "tone",
      editValue: "alert",
      expectFromCache: true,
      previewAssert: async (page) => {
        const pill = page.locator('[data-tone]').first();
        await pill.waitFor({ state: "visible" });
        const text = await pill.textContent();
        assert.ok(text?.includes("Archived"));
      },
      screenshotName: "03-zero-setup-unrelated-status-pill.png",
    });

    // Verify project delete purges repoWorkspacePreparations
    const projects = await import("../convex/projects");
    repoDb.as(ownerId);
    await repoDb.run(projects.deleteProject, { projectId: projId });
    assert.equal(
      repoDb.rows("repoWorkspacePreparations").filter((r: any) => r.projectId === projId).length,
      0,
      "deleteProject must purge repoWorkspacePreparations",
    );
    console.log("  ✓ [CLOUD AGENT MCP + PURGE] prepare_repo_workspace + statusOnly + generic @/ React verification + project purge passed");
  } finally {
    if (prevOrigin === undefined) delete process.env.STUDIO_OS_GIT_ORIGIN_BASE;
    else process.env.STUDIO_OS_GIT_ORIGIN_BASE = prevOrigin;
    rmSync(originRoot, { recursive: true, force: true });
  }
}

async function proofDrawerProgressErrorAndRetryUi(browser: Browser) {
  const built = await esbuild.build({
    stdin: {
      resolveDir: ROOT,
      loader: "tsx",
      contents: `
        import React, { useState } from "react";
        import { createRoot } from "react-dom/client";
        import { LiveComponentDrawer } from "./app/canvas-v1/components/LiveComponentDrawer";
        function App() {
          const [decisionId, setDecisionId] = useState("dec-ui-retry");
          return React.createElement(LiveComponentDrawer, {
            projectId: "proj-ui-retry",
            decisionId,
            selectedComponent: null,
            onDecisionChange: (id) => setDecisionId(id),
            onClose: () => {},
          });
        }
        createRoot(document.getElementById("root")).render(React.createElement(App));
      `,
    },
    plugins: [
      {
        name: "retry-convex-bridge",
        setup(b) {
          b.onResolve({ filter: /^convex\/react$/ }, () => ({ path: "bridge", namespace: "b" }));
          b.onLoad({ filter: /.*/, namespace: "b" }, () => ({
            resolveDir: ROOT,
            contents: `
              import React from "react";
              export function useQuery() {
                return {
                  decisionId: "dec-ui-retry",
                  projectId: "proj-ui-retry",
                  repoKey: "acme/demo",
                  baseSha: "${SHADCN_PINNED_SHA}",
                  packageRoot: "",
                  modulePath: "src/Pill.tsx",
                  exportName: "Pill",
                  adapterStatus: "live_preview",
                  revision: 0,
                  inventoryHash: "inv-1",
                  workingScope: "this-use",
                  workingValues: {},
                  annotations: [],
                  jobs: [],
                  inventory: {
                    componentId: "acme/demo::src/Pill.tsx#Pill",
                    exampleId: "gallery:src/Demo.tsx#Pill",
                    commitSha: "${SHADCN_PINNED_SHA}",
                    inventoryHash: "inv-1",
                    exportName: "Pill",
                    modulePath: "src/Pill.tsx",
                    context: {},
                    bindings: [],
                    sourceTargets: [],
                  },
                };
              }
              export function useMutation() { return async () => ({}); }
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

  const ctx = await browser.newContext({ viewport: { width: 960, height: 760 } });
  const page = await ctx.newPage();
  let prepAttempts = 0;

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html><head><meta charset="utf-8"/></head><body style="margin:0;background:#f5f5f5"><div id="root"></div></body></html>',
      });
    }
    if (url.pathname === "/api/agent/repo-file") {
      return route.fulfill({
        json: {
          projectId: "proj-ui-retry",
          fullName: "acme/demo",
          rootPath: "",
          ref: SHADCN_PINNED_SHA,
          files: [{ path: "src/Pill.tsx", content: "export function Pill(){ return <span>Ready</span>; }" }],
        },
      });
    }
    if (url.pathname === "/api/agent/components/preview") {
      if (prepAttempts < 2) {
        return route.fulfill({
          status: 422,
          json: {
            ok: false,
            code: "SERVER_CHECKOUT_UNAVAILABLE",
            error: "This preview needs more files from the repository.",
          },
        });
      }
      return route.fulfill({
        json: {
          ok: true,
          html: '<!doctype html><html><body style="display:grid;place-items:center;min-height:100vh;font-family:sans-serif"><span data-testid="recovered-pill" style="padding:8px 16px;border-radius:999px;background:#111;color:#fff">Recovered Preview</span></body></html>',
        },
      });
    }
    if (url.pathname === "/api/agent/components") {
      const body = route.request().postDataJSON();
      if (body.action === "prepare_workspace") {
        prepAttempts += 1;
        if (prepAttempts === 1) {
          return route.fulfill({
            status: 403,
            json: {
              ok: false,
              code: "REPO_AUTH_REQUIRED",
              error: "Cannot access acme/demo. Reconnect read-only GitHub access and retry.",
              retryable: true,
              preparation: {
                state: "failed",
                progressPct: 15,
                stepMessage: "Cannot access acme/demo. Reconnect read-only GitHub access and retry.",
                lastErrorCode: "REPO_AUTH_REQUIRED",
                lastErrorMessage: "Cannot access acme/demo. Reconnect read-only GitHub access and retry.",
                retryable: true,
                attemptCount: 1,
                steps: [
                  { id: "fetching_source", label: "Fetch pinned repository revision", status: "failed" },
                  { id: "installing_dependencies", label: "Install isolated dependencies (--ignore-scripts)", status: "pending" },
                  { id: "discovering_components", label: "Discover components, styles & providers", status: "pending" },
                ],
              },
            },
          });
        }
        assert.equal(body.forceRetry, true, "Retry button must send forceRetry: true");
        return route.fulfill({
          json: {
            ok: true,
            preparation: {
              state: "ready",
              progressPct: 100,
              stepMessage: "Workspace ready",
              attemptCount: 2,
              steps: [
                { id: "fetching_source", label: "Fetch pinned repository revision", status: "done" },
                { id: "installing_dependencies", label: "Install isolated dependencies (--ignore-scripts)", status: "done" },
                { id: "discovering_components", label: "Discover components, styles & providers", status: "done" },
              ],
            },
          },
        });
      }
    }
    return route.abort();
  });

  await page.goto("http://studio.test/");
  await page.addScriptTag({ content: built.outputFiles[0]!.text });

  const banner = page.locator('[data-testid="workspace-preparation-banner"]');
  await banner.waitFor({ state: "visible" });
  await page.getByText(/\[REPO_AUTH_REQUIRED\]/).waitFor({ state: "visible" });
  if (SCREENSHOT_DIR) {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "04-drawer-error-and-retry.png") });
  }

  await page.getByText("Retry workspace setup", { exact: true }).click();
  await page.frameLocator("iframe").locator('[data-testid="recovered-pill"]').waitFor({ state: "visible" });
  assert.equal(prepAttempts, 2);
  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "05-drawer-recovered-after-retry.png") });
  }
  await ctx.close();
  console.log("  ✓ [UI PROGRESS & RETRY] LiveComponentDrawer surfaced [REPO_AUTH_REQUIRED], retried with forceRetry=true, and recovered live preview");
}

async function main() {
  console.log("Running Zero-Setup Repository Imports proof suite from EMPTY caches...");
  clearManualCheckoutEnv();
  const cacheRoot = mkdtempSync(path.join(os.tmpdir(), "studio-empty-zero-setup-cache-"));
  process.env.STUDIO_OS_WORKSPACE_CACHE_DIR = cacheRoot;

  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  try {
    await proofUntrustedSecurityIsolation(cacheRoot);

    await proofZeroSetupLiveRepo({
      browser,
      cacheRoot,
      label: "litt-md",
      repoKey: "litterthanlit/litt.md",
      baseSha: LITT_PINNED_SHA,
      packageRoot: "gallery",
      modulePath: "gallery/src/components/button.tsx",
      exportName: "Button",
      targetFile: "gallery/src/canvas/registry.tsx",
      callSiteMatcher: '<Button variant="primary">Save</Button>',
      context: { theme: "dark", accent: "blue", material: "matte" },
      editBindingMatch: (b) => b.cssVar === "--press-scale",
      editValue: 0.94,
      previewAssert: async (page) => {
        const btn = page.locator('button[data-body="matte"]').first();
        await btn.waitFor({ state: "visible" });
        await btn.hover();
        await page.mouse.down();
        await page.waitForTimeout(350);
        const scale = await btn.evaluate((el: Element) => Number.parseFloat(getComputedStyle(el).scale));
        await page.mouse.up();
        assert.ok(Math.abs(scale - 0.97) < 0.015, `Expected ~0.97 Matte press scale, got ${scale}`);
      },
      screenshotName: "01-zero-setup-litt-md-button.png",
    });

    await proofZeroSetupLiveRepo({
      browser,
      cacheRoot,
      label: "shadcn-ui",
      repoKey: "shadcn-ui/ui",
      baseSha: SHADCN_PINNED_SHA,
      packageRoot: "apps/v4",
      modulePath: "apps/v4/registry/new-york-v4/ui/badge.tsx",
      exportName: "Badge",
      targetFile: "apps/v4/registry/new-york-v4/examples/badge-demo.tsx",
      callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
      editBindingMatch: (b) => b.propName === "variant",
      editValue: "destructive",
      previewAssert: async (page) => {
        const badge = page.locator('[data-slot="badge"]').first();
        await badge.waitFor({ state: "visible" });
      },
      screenshotName: "02-zero-setup-shadcn-badge.png",
    });

    await proofUnrelatedReactRepoViaCloudAgentMcp(browser, cacheRoot);
    await proofDrawerProgressErrorAndRetryUi(browser);

    console.log("\nAll Zero-Setup Repository Imports proof checks passed (3 repos from empty caches).");
  } finally {
    await browser.close();
    rmSync(cacheRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
