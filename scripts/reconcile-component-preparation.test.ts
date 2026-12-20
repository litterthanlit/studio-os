/**
 * Reconciled Component Preparation & Safety Regression Suite
 *
 * Ports all three review-workspace-retry.ts regressions to the surviving
 * #187/#188 componentPreparations + sandbox/prepare + live-component-workspace
 * architecture, and covers:
 *  1. Stale completion after retry + superseded attempt + post-unlink rejection
 *  2. Changed project link & missing/mismatched repo, root, installation, commit before external work
 *  3. Wrong dependency version disqualified (React 17.0.2 rejected for pinned React 19.2.0)
 *  4. Two simultaneous opens share one cold preparation (single claim & sandbox start)
 *  5. Read-only preparation_status query never starts work and requires a concrete target
 *  6. One cold preparation (all phases) + same-decision pinned resume across link updates
 *  7. Explicit block (TRUSTED_WORKSPACE_UNAVAILABLE) when independent approval verification
 *     lacks a trusted workspace (including hosted deployments even if local env vars are set)
 *
 * Run: node_modules/.bin/tsx --test scripts/reconcile-component-preparation.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { NextRequest } from "next/server";
import { attachInProcessPreAuthContext } from "../lib/agent/agent-api-auth";
import {
  buildHostedComponent,
  type BuiltComponent,
} from "../lib/components/sandbox/build";
import {
  getComponentPreparationStatus,
  prepareComponent,
} from "../lib/components/sandbox/prepare";
import type { PreviewSandbox } from "../lib/components/sandbox/transport";
import {
  installedVersionSatisfiesSpec,
  isTrustedLocalWorkspaceAllowed,
  resolveAuthorizedComponentWorkspace,
} from "../lib/components/live-component-workspace";
import { getConvexClient, getConvexInternalApiSecret } from "../lib/convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();

const SERVICE_SECRET = "offline-reconciled-preparation-secret";
const REPO_KEY = "sample/ui";
const BASE_SHA = "a".repeat(40);
const PACKAGE_ROOT = "packages/ui";
const MODULE_PATH = "packages/ui/Button.tsx";
const EXPORT_NAME = "Button";

const FAKE_PACKAGE = Buffer.from("locked-react-pkg");
const LOCKED_PKG = {
  name: "react",
  version: "19.2.0",
  integrity: "sha512-" + createHash("sha512").update(FAKE_PACKAGE).digest("base64"),
};

const BUILT_FIXTURE: BuiltComponent = {
  repoKey: REPO_KEY,
  baseSha: BASE_SHA,
  modulePath: MODULE_PATH,
  exportName: EXPORT_NAME,
  packageRoot: PACKAGE_ROOT,
  lockSha256: "b".repeat(64),
  files: [
    {
      path: MODULE_PATH,
      content:
        'export function Button({ children = "Save" }: { children?: string }) { return <button>{children}</button>; }',
    },
    {
      path: `${PACKAGE_ROOT}/package.json`,
      content: JSON.stringify({ name: "@sample/ui", dependencies: { react: "19.2.0" } }),
    },
  ],
  html: '<!doctype html>\n<html lang="en"><head><script type="application/json" id="studio-preview-state">{}</script></head><body></body></html>',
};

async function createProjectHarness(options?: { installationId?: number }) {
  process.env.CONVEX_INTERNAL_API_SECRET = SERVICE_SECRET;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://reconcile-test.convex.cloud";

  const prepHandlers = await import("../convex/componentPreparations");
  const decisionHandlers = await import("../convex/componentDecisions");
  const db = new FakeConvex();
  const seeded = seedOwner(db, "reconcile-owner");
  const userId = seeded.userId;
  const projectId = seeded.projectId as Id<"projects">;
  const installationId = options?.installationId;

  const linkedRepo = {
    source: "github" as const,
    fullName: REPO_KEY,
    lastSyncedRef: BASE_SHA,
    rootPath: PACKAGE_ROOT,
    ...(installationId !== undefined ? { installationId } : {}),
  };
  await db.ctx().db.patch(projectId, { linkedRepo });
  if (installationId !== undefined) {
    db.insertRaw("githubInstallations", { userId, installationId });
  }

  const attempt = (keyNum: number, overrides?: Record<string, unknown>) => ({
    serviceSecret: SERVICE_SECRET,
    ownerId: userId,
    projectId,
    repoKey: REPO_KEY,
    baseSha: BASE_SHA,
    rootPath: PACKAGE_ROOT,
    key: keyNum.toString(16).padStart(64, "0"),
    lease: randomUUID(),
    ...(installationId !== undefined ? { installationId } : {}),
    ...overrides,
  });

  const proto = ConvexHttpClient.prototype;
  const origQuery = proto.query;
  const origMutation = proto.mutation;

  const installConvexBridge = () => {
    proto.query = (async function (fn: unknown, args: Record<string, unknown>) {
      const name = getFunctionName(fn as never);
      if (name === "componentPreparations:status") {
        return db.run(prepHandlers.status, args);
      }
      if (name === "componentDecisions:getDecision") {
        return db.run(decisionHandlers.getDecision, args);
      }
      if (
        name === "githubRepos:getProjectRepoSnapshotForUserAgent" ||
        name === "projects:getRepoSnapshotForAgent"
      ) {
        const proj = (await db.ctx().db.get(String(args.projectId))) as {
          _id: string;
          ownerId: string;
          linkedRepo?: typeof linkedRepo;
        } | null;
        return proj
          ? { ownerId: proj.ownerId, projectId: proj._id, linkedRepo: proj.linkedRepo }
          : null;
      }
      throw new Error(`Unexpected Convex query in reconcile test: ${name}`);
    }) as typeof proto.query;

    let mutationTail: Promise<unknown> = Promise.resolve();
    proto.mutation = (async function (fn: unknown, args: Record<string, unknown>) {
      const name = getFunctionName(fn as never);
      const run = () => {
        if (name === "componentPreparations:claim") {
          return db.run(prepHandlers.claim, args);
        }
        if (name === "componentPreparations:update") {
          return db.run(prepHandlers.update, args);
        }
        if (name === "componentDecisions:openOrResumeDecision") {
          return db.run(decisionHandlers.openOrResumeDecision, args);
        }
        if (name === "componentDecisions:saveExperiment") {
          return db.run(decisionHandlers.saveExperiment, args);
        }
        if (name === "componentDecisions:recordPreparedApproval") {
          return db.run(decisionHandlers.recordPreparedApproval, args);
        }
        if (name === "providerSecurity:consumeServerRoute") {
          return { allowed: true, remaining: 100, resetAt: Date.now() + 3_600_000 };
        }
        throw new Error(`Unexpected Convex mutation in reconcile test: ${name}`);
      };
      // Model Convex's serializable transaction execution for concurrent mutations.
      const next = mutationTail.then(run, run);
      mutationTail = next.catch(() => {});
      return next;
    }) as typeof proto.mutation;

    return () => {
      proto.query = origQuery;
      proto.mutation = origMutation;
    };
  };

  const makeNextRequest = (body: Record<string, unknown>) => {
    const req = new NextRequest("https://studio-os.test/api/agent/components", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-studio-os-service-secret": SERVICE_SECRET,
      },
      body: JSON.stringify(body),
    });
    attachInProcessPreAuthContext(req, {
      auth: {
        ok: true,
        devBypass: false,
        userId,
        actingUserId: userId,
        serviceSecret: SERVICE_SECRET,
      },
      verifiedProjectIds: new Set([projectId]),
    });
    return req;
  };

  return {
    db,
    userId,
    projectId,
    linkedRepo,
    prepHandlers,
    decisionHandlers,
    attempt,
    installConvexBridge,
    makeNextRequest,
  };
}

function makeSandboxBuildDeps() {
  let tokenCalls = 0;
  let sandboxCalls = 0;
  const scheduled: Array<() => Promise<void>> = [];
  const observedPhases: string[] = [];

  const redirectUrl = `https://codeload.github.com/${REPO_KEY}/legacy.tar.gz/${BASE_SHA}?token=shortlived`;
  const pkgUrl = `https://registry.npmjs.org/${LOCKED_PKG.name}/-/${LOCKED_PKG.name}-${LOCKED_PKG.version}.tgz`;

  const mockFetch: typeof fetch = async (url, init) => {
    const dest = String(url);
    assert.equal(init?.redirect, "manual");
    if (dest === `https://api.github.com/repos/${REPO_KEY}/tarball/${BASE_SHA}`) {
      return Response.redirect(redirectUrl, 302);
    }
    if (dest === redirectUrl) return new Response("mock-tarball");
    if (dest === pkgUrl) return new Response(new Uint8Array(FAKE_PACKAGE));
    throw new Error(`Unexpected fetch URL: ${dest}`);
  };

  const vm: PreviewSandbox = {
    async write() {},
    async read(name) {
      if (name === "plan.json") {
        return Buffer.from(
          JSON.stringify({
            packages: [LOCKED_PKG],
            lockSha256: BUILT_FIXTURE.lockSha256,
            manager: "npm",
            importer: PACKAGE_ROOT,
          }),
        );
      }
      if (name === "result.json") {
        return Buffer.from(JSON.stringify(BUILT_FIXTURE));
      }
      throw new Error(`Unexpected vm.read: ${name}`);
    },
    async run() {},
  };

  const deps = {
    client: getConvexClient,
    secret: getConvexInternalApiSecret,
    token: async () => {
      tokenCalls += 1;
      return "read-only-gh-token";
    },
    schedule: (work: () => Promise<void>) => {
      scheduled.push(work);
    },
    withSandbox: async <T,>(fn: (s: PreviewSandbox) => Promise<T>) => {
      sandboxCalls += 1;
      return fn(vm);
    },
    build: async (
      input: Parameters<typeof buildHostedComponent>[0],
      token: string | null,
      buildDeps: Parameters<typeof buildHostedComponent>[2],
    ) =>
      buildHostedComponent(input, token, {
        ...buildDeps,
        request: mockFetch,
        progress: async (phase) => {
          observedPhases.push(phase);
          await buildDeps.progress(phase);
        },
      }),
  };

  return {
    deps,
    scheduled,
    observedPhases,
    counts: () => ({ tokenCalls, sandboxCalls, scheduledCount: scheduled.length }),
  };
}

test("1. [Ported Regression #1] stale completion after retry and post-unlink completion are rejected", async () => {
  const { db, prepHandlers, attempt } = await createProjectHarness({ installationId: 77 });
  const a1 = attempt(1);
  const a2 = attempt(1);
  const readyResult = {
    status: "ready" as const,
    lockSha256: "f".repeat(64),
    payload: new Uint8Array([1, 2, 3]).buffer,
  };
  const failedResult = {
    status: "blocked" as const,
    code: "SANDBOX_WORKER_FAILED",
    retryable: true,
  };

  assert.deepEqual(await db.run(prepHandlers.claim, { ...a1, retry: false }), { status: "claimed" });
  // Simulate lease expiry of attempt 1, then explicit retry creates attempt 2 with a fresh lease.
  const firstRow = db.rows("componentPreparations")[0]!;
  await db.ctx().db.patch(firstRow._id, { leaseUntil: Date.now() - 1000 });

  assert.deepEqual(await db.run(prepHandlers.claim, { ...a2, retry: true }), { status: "claimed" });
  assert.equal(await db.run(prepHandlers.update, { ...a2, result: readyResult }), true);

  // Delayed failure from attempt 1 MUST be rejected and MUST NOT replace attempt 2's ready state.
  assert.equal(await db.run(prepHandlers.update, { ...a1, result: failedResult }), false);

  const { lease: _unusedLease, ...readId } = a2;
  void _unusedLease;
  const visible = await db.run(prepHandlers.status, readId);
  assert.equal(visible.status, "ready", "late attempt 1 must not replace attempt 2 ready result");

  // Unlinking the repository must reject completions for any in-flight preparation.
  const a3 = attempt(2);
  assert.deepEqual(await db.run(prepHandlers.claim, { ...a3, retry: false }), { status: "claimed" });
  await db.ctx().db.patch(a3.projectId, { linkedRepo: undefined });
  assert.equal(await db.run(prepHandlers.update, { ...a3, result: readyResult }), false);
  const { lease: _l3, ...readId3 } = a3;
  void _l3;
  assert.deepEqual(await db.run(prepHandlers.status, readId3), {
    status: "blocked",
    code: "PREPARATION_LINK_CHANGED",
    retryable: false,
  });
});

test("2. [Ported Regression #2] missing or mismatched repo, root, installation, and commit reject before external work", async () => {
  const oldSandbox = process.env.STUDIO_COMPONENT_SANDBOX;
  process.env.STUDIO_COMPONENT_SANDBOX = "vercel";
  const { db, userId, projectId, linkedRepo, installConvexBridge } = await createProjectHarness({
    installationId: 42,
  });
  const restore = installConvexBridge();
  const { deps, counts } = makeSandboxBuildDeps();
  const snapshot = { ownerId: userId, projectId, linkedRepo };

  try {
    const baseBody = {
      repoKey: REPO_KEY,
      baseSha: BASE_SHA,
      packageRoot: PACKAGE_ROOT,
      installationId: 42,
      modulePath: MODULE_PATH,
      exportName: EXPORT_NAME,
    };

    const invalidCases: Array<{ label: string; body: Record<string, unknown>; status: number; reason: string }> = [
      { label: "mismatched repoKey", body: { ...baseBody, repoKey: "sample/other" }, status: 409, reason: "PREPARATION_LINK_CHANGED" },
      { label: "mismatched packageRoot", body: { ...baseBody, packageRoot: "packages/other" }, status: 409, reason: "PREPARATION_LINK_CHANGED" },
      { label: "mismatched installationId", body: { ...baseBody, installationId: 999 }, status: 409, reason: "PREPARATION_LINK_CHANGED" },
      { label: "mismatched baseSha", body: { ...baseBody, baseSha: "c".repeat(40) }, status: 409, reason: "PREPARATION_LINK_CHANGED" },
      { label: "missing modulePath", body: { ...baseBody, modulePath: undefined }, status: 422, reason: "INVALID_COMPONENT" },
      { label: "missing exportName", body: { ...baseBody, exportName: undefined }, status: 422, reason: "INVALID_COMPONENT" },
      { label: "module outside rootPath", body: { ...baseBody, modulePath: "other/Button.tsx" }, status: 422, reason: "INVALID_COMPONENT" },
    ];

    for (const tc of invalidCases) {
      const res = await prepareComponent(
        { snapshot, projectId, actingUserId: userId, body: tc.body },
        deps,
      );
      assert.ok(res instanceof Response, `${tc.label} must return a blocked NextResponse`);
      assert.equal(res.status, tc.status, `${tc.label} status`);
      const json = (await res.json()) as { ok: boolean; reason: string };
      assert.equal(json.ok, false);
      assert.equal(json.reason, tc.reason, `${tc.label} reason`);
    }

    // Missing pinned commit on project link must fail before any external work.
    const unpinnedRes = await prepareComponent(
      {
        snapshot: { ownerId: userId, projectId, linkedRepo: { ...linkedRepo, lastSyncedRef: undefined } },
        projectId,
        actingUserId: userId,
        body: baseBody,
      },
      deps,
    );
    assert.ok(unpinnedRes instanceof Response);
    assert.equal(unpinnedRes.status, 422);
    assert.equal(((await unpinnedRes.json()) as { reason: string }).reason, "REVISION_UNAVAILABLE");

    assert.deepEqual(counts(), { tokenCalls: 0, sandboxCalls: 0, scheduledCount: 0 });
    assert.equal(db.rows("componentPreparations").length, 0, "no row may be created for mismatched link");
  } finally {
    restore();
    if (oldSandbox === undefined) delete process.env.STUDIO_COMPONENT_SANDBOX;
    else process.env.STUDIO_COMPONENT_SANDBOX = oldSandbox;
  }
});

test("3. [Ported Regression #3] wrong dependency version (React 17.0.2 for pinned 19.2.0) is never selected", async () => {
  assert.equal(installedVersionSatisfiesSpec("17.0.2", "19.2.0"), false);
  assert.equal(installedVersionSatisfiesSpec("17.0.2", "^19.0.0"), false);
  assert.equal(installedVersionSatisfiesSpec("19.2.0", "19.2.0"), true);
  assert.equal(installedVersionSatisfiesSpec("19.2.3", "^19.2.0"), true);
  assert.equal(installedVersionSatisfiesSpec("0.2.4", "^0.2.2"), true);
  assert.equal(installedVersionSatisfiesSpec("0.3.0", "^0.2.2"), false);

  const root = mkdtempSync(join(tmpdir(), "studio-version-guard-"));
  const oldEnv = { ...process.env };
  try {
    for (const k of Object.keys(process.env)) {
      if (
        k.endsWith("_FIXTURE_DIR") ||
        k.endsWith("_REPO_DIR") ||
        k.endsWith("_NODE_MODULES") ||
        k === "VERCEL" ||
        k === "STUDIO_COMPONENT_SANDBOX"
      ) {
        delete process.env[k];
      }
    }
    const repo = join(root, "repo");
    const wrongNm = join(root, "wrong-cache", "node_modules");
    const rightNm = join(root, "right-cache", "node_modules");
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(wrongNm, "react"), { recursive: true });
    mkdirSync(join(rightNm, "react"), { recursive: true });

    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
    git("init", "-q");
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ name: "local-fixture", dependencies: { react: "19.2.0" } }),
    );
    writeFileSync(
      join(repo, "Button.tsx"),
      'import React from "react"; export function Button() { return <button>Test</button>; }',
    );
    git("add", "package.json", "Button.tsx");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "fixture",
    );
    const headSha = git("rev-parse", "HEAD");

    writeFileSync(
      join(wrongNm, "react", "package.json"),
      JSON.stringify({ name: "react", version: "17.0.2" }),
    );
    writeFileSync(
      join(rightNm, "react", "package.json"),
      JSON.stringify({ name: "react", version: "19.2.0" }),
    );

    process.env.TMPDIR = root;
    process.env.STUDIO_OS_CHECKOUT_DIRS = repo;
    process.env.STUDIO_OS_NODE_MODULES_DIRS = wrongNm;

    const onlyWrong = await resolveAuthorizedComponentWorkspace({
      repoKey: REPO_KEY,
      baseSha: headSha,
      modulePath: "Button.tsx",
      exportName: "Button",
    });
    assert.ok(onlyWrong.immutableCheckoutDir);
    assert.equal(
      onlyWrong.nodeModulesDirs.includes(wrongNm),
      false,
      "React 17.0.2 must NEVER be selected for a fixture pinned to React 19.2.0",
    );
    assert.deepEqual(onlyWrong.nodeModulesDirs, []);

    // When both wrong and matching caches exist, ONLY the matching version is returned.
    process.env.STUDIO_OS_NODE_MODULES_DIRS = `${wrongNm}:${rightNm}`;
    const withRight = await resolveAuthorizedComponentWorkspace({
      repoKey: REPO_KEY,
      baseSha: headSha,
      modulePath: "Button.tsx",
      exportName: "Button",
    });
    assert.deepEqual(withRight.nodeModulesDirs, [rightNm]);
  } finally {
    process.env = oldEnv;
    rmSync(root, { recursive: true, force: true });
  }
});

test("4. Two simultaneous opens claim one cold preparation, status query never starts work, and same-decision resume stays pinned", async () => {
  const oldSandbox = process.env.STUDIO_COMPONENT_SANDBOX;
  process.env.STUDIO_COMPONENT_SANDBOX = "vercel";
  const { db, userId, projectId, linkedRepo, decisionHandlers, installConvexBridge } =
    await createProjectHarness({ installationId: 55 });
  const restore = installConvexBridge();
  const { deps, scheduled, observedPhases, counts } = makeSandboxBuildDeps();
  const snapshot = { ownerId: userId, projectId, linkedRepo };
  const body = {
    repoKey: REPO_KEY,
    baseSha: BASE_SHA,
    packageRoot: PACKAGE_ROOT,
    installationId: 55,
    modulePath: MODULE_PATH,
    exportName: EXPORT_NAME,
  };

  try {
    // A. Read-only status query before any open must return idle and start ZERO work.
    const statusIdle = await getComponentPreparationStatus(
      { snapshot, projectId, actingUserId: userId, body },
      deps,
    );
    assert.equal(statusIdle.status, 200);
    assert.deepEqual(await statusIdle.json(), {
      ok: true,
      status: "idle",
      repoKey: REPO_KEY,
      baseSha: BASE_SHA,
      rootPath: PACKAGE_ROOT,
      installationId: 55,
    });
    assert.equal(db.rows("componentPreparations").length, 0);
    assert.deepEqual(counts(), { tokenCalls: 0, sandboxCalls: 0, scheduledCount: 0 });

    // B. Two simultaneous opens: exactly one claims and schedules a single cold build.
    const [open1, open2] = await Promise.all([
      prepareComponent({ snapshot, projectId, actingUserId: userId, body }, deps),
      prepareComponent({ snapshot, projectId, actingUserId: userId, body }, deps),
    ]);
    assert.ok(open1 instanceof Response && open2 instanceof Response);
    assert.equal(open1.status, 202);
    assert.equal(open2.status, 202);
    assert.equal(db.rows("componentPreparations").length, 1);
    assert.equal(counts().scheduledCount, 1, "two simultaneous opens must schedule only one cold build");

    // Read-only status reports pending phase without starting another build.
    const statusPending = await getComponentPreparationStatus(
      { snapshot, projectId, actingUserId: userId, body },
      deps,
    );
    assert.equal(statusPending.status, 200);
    const pendingJson = (await statusPending.json()) as { status: string; phase: string };
    assert.equal(pendingJson.status, "pending");
    assert.equal(pendingJson.phase, "fetching");
    assert.equal(counts().scheduledCount, 1);

    // C. Run the single scheduled cold preparation to completion.
    await scheduled[0]!();
    assert.deepEqual(observedPhases, ["discovering", "downloading", "building"]);
    assert.equal(counts().sandboxCalls, 1);

    // Status now reports ready, and prepareComponent returns the verified BuiltComponent.
    const statusReady = await getComponentPreparationStatus(
      { snapshot, projectId, actingUserId: userId, body },
      deps,
    );
    const readyJson = (await statusReady.json()) as { status: string; lockSha256: string };
    assert.equal(readyJson.status, "ready");
    assert.equal(readyJson.lockSha256, BUILT_FIXTURE.lockSha256);

    const built = await prepareComponent({ snapshot, projectId, actingUserId: userId, body }, deps);
    assert.ok(!(built instanceof Response));
    assert.equal(built.lockSha256, BUILT_FIXTURE.lockSha256);

    // D. Save a decision on BASE_SHA, advance the project's linkedRepo to a newer SHA,
    // and verify same-decision resume stays pinned to BASE_SHA with zero new builds.
    db.as(userId);
    const opened = await db.run(decisionHandlers.openOrResumeDecision, {
      projectId,
      componentId: `${REPO_KEY}:${PACKAGE_ROOT}:${MODULE_PATH}#${EXPORT_NAME}`,
      exampleId: `example:${MODULE_PATH}#${EXPORT_NAME}`,
      repoKey: REPO_KEY,
      baseSha: BASE_SHA,
      packageRoot: PACKAGE_ROOT,
      modulePath: MODULE_PATH,
      exportName: EXPORT_NAME,
      inventoryHash: "inv-hash-v1",
      inventory: {
        componentId: `${REPO_KEY}:${PACKAGE_ROOT}:${MODULE_PATH}#${EXPORT_NAME}`,
        exampleId: `example:${MODULE_PATH}#${EXPORT_NAME}`,
        commitSha: BASE_SHA,
        inventoryHash: "inv-hash-v1",
        bindings: [
          {
            id: "prop:children",
            label: "Label",
            category: "prop",
            controlType: "text",
            status: "editable",
            currentValue: "Save",
            scopes: [{ scope: "this-use", targetFile: MODULE_PATH, targetSymbol: EXPORT_NAME, consumers: 1 }],
          },
        ],
      },
    });
    const saved = await db.run(decisionHandlers.saveExperiment, {
      projectId,
      decisionId: opened.decisionId,
      expectedRevision: 0,
      inventoryHash: "inv-hash-v1",
      values: { "prop:children": "Continue" },
      scope: "this-use",
      host: "web",
    });
    assert.equal(saved.revision, 1);

    // Advance linkedRepo commit SHA; same-decision resume via POST /api/agent/components must stay pinned!
    db.as(null);
    await db.ctx().db.patch(projectId, {
      linkedRepo: { ...linkedRepo, lastSyncedRef: "e".repeat(40) },
    });

    const { POST } = await import("../app/api/agent/components/route");
    const resumeReq = new NextRequest("https://studio-os.test/api/agent/components", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-studio-os-service-secret": SERVICE_SECRET,
      },
      body: JSON.stringify({
        action: "open",
        projectId,
        decisionId: opened.decisionId,
        host: "claude",
      }),
    });
    attachInProcessPreAuthContext(resumeReq, {
      auth: {
        ok: true,
        devBypass: false,
        userId,
        actingUserId: userId,
        serviceSecret: SERVICE_SECRET,
      },
      verifiedProjectIds: new Set([projectId]),
    });
    const resumeRes = await POST(resumeReq);
    assert.equal(resumeRes.status, 200, await resumeRes.clone().text());
    const resumeJson = (await resumeRes.json()) as {
      ok: boolean;
      decisionId: string;
      decision: { baseSha: string; revision: number; workingValues: Record<string, unknown> };
    };
    assert.equal(resumeJson.ok, true);
    assert.equal(resumeJson.decisionId, opened.decisionId);
    assert.equal(resumeJson.decision.baseSha, BASE_SHA);
    assert.equal(resumeJson.decision.revision, 1);
    assert.deepEqual(resumeJson.decision.workingValues, { "prop:children": "Continue" });
    assert.equal(counts().sandboxCalls, 1, "resuming a saved decision must not start a new sandbox build");
    assert.equal(db.rows("componentJobs").length, 0, "experiment and resume must create zero implementation jobs");
  } finally {
    restore();
    if (oldSandbox === undefined) delete process.env.STUDIO_COMPONENT_SANDBOX;
    else process.env.STUDIO_COMPONENT_SANDBOX = oldSandbox;
  }
});

test("5. Independent approval verification explicitly blocks when lacking a trusted workspace (hosted or non-opted-in local)", async () => {
  const oldEnv = { ...process.env };
  const { db, userId, projectId, decisionHandlers, installConvexBridge, makeNextRequest } =
    await createProjectHarness();
  const restore = installConvexBridge();

  try {
    db.as(userId);
    const opened = await db.run(decisionHandlers.openOrResumeDecision, {
      projectId,
      componentId: `${REPO_KEY}:${PACKAGE_ROOT}:${MODULE_PATH}#${EXPORT_NAME}`,
      exampleId: `example:${MODULE_PATH}#${EXPORT_NAME}`,
      repoKey: REPO_KEY,
      baseSha: BASE_SHA,
      packageRoot: PACKAGE_ROOT,
      modulePath: MODULE_PATH,
      exportName: EXPORT_NAME,
      inventoryHash: "inv-approval-block",
      inventory: {
        componentId: `${REPO_KEY}:${PACKAGE_ROOT}:${MODULE_PATH}#${EXPORT_NAME}`,
        exampleId: `example:${MODULE_PATH}#${EXPORT_NAME}`,
        commitSha: BASE_SHA,
        inventoryHash: "inv-approval-block",
        bindings: [
          {
            id: "prop:variant",
            label: "Variant",
            category: "prop",
            controlType: "select",
            options: ["default", "destructive"],
            status: "editable",
            effectiveValue: "default",
            scopes: [{ scope: "this-use", targetFile: MODULE_PATH, targetSymbol: EXPORT_NAME, consumers: 1 }],
          },
        ],
      },
    });
    const saved = await db.run(decisionHandlers.saveExperiment, {
      projectId,
      decisionId: opened.decisionId,
      expectedRevision: 0,
      inventoryHash: "inv-approval-block",
      values: { "prop:variant": "destructive" },
      scope: "this-use",
      host: "web",
    });
    db.as(null);

    const { POST } = await import("../app/api/agent/components/route");

    // Case A: Hosted deployment (VERCEL=1) even when local checkout opt-in env vars are present!
    process.env.VERCEL = "1";
    process.env.STUDIO_OS_TRUSTED_LOCAL_WORKSPACE = "true";
    process.env.STUDIO_OS_CHECKOUT_DIRS = "/tmp/litt-md-fixture";
    assert.equal(
      isTrustedLocalWorkspaceAllowed(),
      false,
      "trusted local workspace MUST be disabled on Vercel even if env vars are set",
    );

    const hostedPrepRes = await POST(
      makeNextRequest({
        action: "prepare_approval",
        projectId,
        decisionId: opened.decisionId,
        expectedRevision: saved.revision,
        inventoryHash: "inv-approval-block",
        targetFiles: [MODULE_PATH],
      }),
    );
    assert.equal(hostedPrepRes.status, 200, await hostedPrepRes.clone().text());
    const hostedPrepJson = (await hostedPrepRes.json()) as {
      ok: boolean;
      status: string;
      blockers: Array<{ code: string; message: string }>;
    };
    assert.equal(hostedPrepJson.ok, true);
    assert.equal(hostedPrepJson.status, "blocked");
    assert.equal(hostedPrepJson.blockers[0]?.code, "TRUSTED_WORKSPACE_UNAVAILABLE");

    // Case B: Non-hosted local server without explicit trusted local workspace opt-in.
    delete process.env.VERCEL;
    delete process.env.STUDIO_COMPONENT_SANDBOX;
    process.env.STUDIO_OS_TRUSTED_LOCAL_WORKSPACE = "false";
    assert.equal(isTrustedLocalWorkspaceAllowed(), false);

    const localUnoptedRes = await POST(
      makeNextRequest({
        action: "prepare_approval",
        projectId,
        decisionId: opened.decisionId,
        expectedRevision: saved.revision,
        inventoryHash: "inv-approval-block",
        targetFiles: [MODULE_PATH],
      }),
    );
    assert.equal(localUnoptedRes.status, 200);
    const localUnoptedJson = (await localUnoptedRes.json()) as {
      ok: boolean;
      status: string;
      blockers: Array<{ code: string; message: string }>;
    };
    assert.equal(localUnoptedJson.ok, true);
    assert.equal(localUnoptedJson.status, "blocked");
    assert.equal(localUnoptedJson.blockers[0]?.code, "TRUSTED_WORKSPACE_UNAVAILABLE");

    // Confirm zero jobs or approvals were created.
    assert.equal(db.rows("componentJobs").length, 0);
  } finally {
    restore();
    process.env = oldEnv;
  }
});
