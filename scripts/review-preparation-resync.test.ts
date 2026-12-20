/** Offline regression for re-sync, repository/installation relink, and passive status polling
 * while a drawer is waiting for its first preview.
 * Tests the actual request loop and server preparation routines. The DB is in memory.
 * No token, sandbox, GitHub call or live project is used. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  FakeConvex,
  installConvexAuthStub,
  seedOwner,
} from "./lib/fake-convex";
import {
  PreparationError,
  requestComponent,
} from "../lib/components/component-preparation-client";
import {
  getComponentPreparationStatus,
  prepareComponent,
} from "../lib/components/sandbox/prepare";
import type { Id } from "../convex/_generated/dataModel";

installConvexAuthStub();
const first = "a".repeat(40);
const next = "b".repeat(40);

for (const pinned of [true, false]) {
  test(
    "A re-sync during preparation must never start work on a second commit — " +
      (pinned ? "explicit SHA" : "drawer fallback without repo files"),
    async (t) => {
      const env = {
        STUDIO_COMPONENT_SANDBOX: "vercel",
        CONVEX_INTERNAL_API_SECRET: "local-regression-only",
      };
      const previous = { ...process.env };
      Object.assign(process.env, env);
      t.after(() => {
        for (const key of Object.keys(env)) {
          if (previous[key] === undefined) delete process.env[key];
          else process.env[key] = previous[key];
        }
      });
      const db = new FakeConvex();
      const { userId, projectId } = seedOwner(db, "test-owner");
      const state = await import("../convex/componentPreparations");
      const status = "status" in state ? state.status : undefined;
      const linkedRepo = {
        source: "github" as const,
        fullName: "example/ui",
        rootPath: "",
        lastSyncedRef: first,
        installationId: 42,
      };
      await db.ctx().db.patch(projectId, { linkedRepo: { ...linkedRepo } });
      await db
        .ctx()
        .db.insert("githubInstallations", { userId, installationId: 42 });
      const starts: string[] = [];
      const calls: Array<{
        action?: string;
        baseSha?: string;
        repoKey?: string;
        installationId?: number | null;
        status: number;
        reason?: string;
      }> = [];
      const ctrl = new AbortController();
      t.mock.timers.enable({ apis: ["setTimeout"] });
      t.mock.method(
        globalThis,
        "fetch",
        async (_url: string, init: RequestInit) => {
          const body = JSON.parse(String(init.body));
          const snapshot = {
            ownerId: userId,
            projectId,
            linkedRepo: { ...linkedRepo },
          };
          const deps = {
            client: () => ({
              mutation: (_ref: unknown, args: Record<string, unknown>) =>
                db.run(state.claim, args),
              query: (_ref: unknown, args: Record<string, unknown>) =>
                db.run(status!, args),
            }),
            secret: () => env.CONVEX_INTERNAL_API_SECRET,
            schedule: () => {
              starts.push(snapshot.linkedRepo.lastSyncedRef);
            },
          };
          const req = {
            snapshot,
            projectId: projectId as Id<"projects">,
            actingUserId: userId,
            body,
          };
          const operation =
            body.action === "preparation_status"
              ? getComponentPreparationStatus
              : prepareComponent;
          const result = await operation(
            req,
            deps as unknown as Parameters<typeof prepareComponent>[1],
          );
          assert.ok(result instanceof Response);
          const data = await result.clone().json();
          calls.push({
            action: body.action,
            baseSha: body.baseSha,
            repoKey: body.repoKey,
            installationId: body.installationId,
            status: result.status,
            reason: data.reason,
          });
          return result;
        },
      );
      const pending = requestComponent(
        "/api/agent/components",
        {
          projectId,
          action: "open",
          modulePath: "src/Button.tsx",
          exportName: "Button",
          ...(pinned ? { baseSha: first } : {}),
        },
        { signal: ctrl.signal, onProgress() {} },
      );
      const completed = pending.then(
        () => null,
        (error: unknown) => error,
      );
      try {
        for (let i = 0; i < 30 && calls.length === 0; i++) await setImmediate();
        assert.equal(calls[0]?.status, 202, JSON.stringify(calls));
        assert.deepEqual(starts, [first]);
        linkedRepo.lastSyncedRef = next;
        await db.ctx().db.patch(projectId, { linkedRepo: { ...linkedRepo } });
        t.mock.timers.tick(5000);
        for (let i = 0; i < 30 && calls.length < 2; i++) await setImmediate();
        assert.deepEqual(
          starts,
          [first],
          "A passive progress poll scheduled a second revision",
        );
        assert.equal(calls[1]?.action, "preparation_status");
        assert.equal(calls[1]?.baseSha, first);
        assert.equal(calls[1]?.repoKey, "example/ui");
        assert.equal(calls[1]?.installationId, 42);
        assert.equal(calls[1]?.reason, "PREPARATION_LINK_CHANGED");
        assert.equal(calls[1]?.status, 409);
      } finally {
        ctrl.abort();
        await completed;
      }
    },
  );
}

for (const scenario of [
  {
    name: "relink to another repository with the SAME commit SHA (no source hints)",
    mutate: (link: {
      fullName: string;
      rootPath: string;
      lastSyncedRef: string;
      installationId?: number;
    }) => {
      link.fullName = "other/ui";
    },
  },
  {
    name: "relink to a different GitHub installation with the SAME repo and commit SHA (no source hints)",
    mutate: (link: {
      fullName: string;
      rootPath: string;
      lastSyncedRef: string;
      installationId?: number;
    }) => {
      link.installationId = 99;
    },
  },
  {
    name: "relink changing rootPath with the SAME repo and commit SHA (no source hints)",
    mutate: (link: {
      fullName: string;
      rootPath: string;
      lastSyncedRef: string;
      installationId?: number;
    }) => {
      link.rootPath = "packages/ui";
    },
  },
]) {
  test(`Server identity validation blocks ${scenario.name}`, async (t) => {
    const env = {
      STUDIO_COMPONENT_SANDBOX: "vercel",
      CONVEX_INTERNAL_API_SECRET: "local-regression-only",
    };
    const previous = { ...process.env };
    Object.assign(process.env, env);
    t.after(() => {
      for (const key of Object.keys(env)) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    });
    const db = new FakeConvex();
    const { userId, projectId } = seedOwner(db, "test-owner-relink");
    const state = await import("../convex/componentPreparations");
    const linkedRepo: {
      source: "github";
      fullName: string;
      rootPath: string;
      lastSyncedRef: string;
      installationId?: number;
    } = {
      source: "github",
      fullName: "example/ui",
      rootPath: "",
      lastSyncedRef: first,
      installationId: 42,
    };
    await db.ctx().db.patch(projectId, { linkedRepo: { ...linkedRepo } });
    await db
      .ctx()
      .db.insert("githubInstallations", { userId, installationId: 42 });
    await db
      .ctx()
      .db.insert("githubInstallations", { userId, installationId: 99 });

    const starts: string[] = [];
    const calls: Array<{
      action?: string;
      repoKey?: string;
      baseSha?: string;
      rootPath?: string;
      installationId?: number | null;
      status: number;
      reason?: string;
    }> = [];
    const ctrl = new AbortController();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(
      globalThis,
      "fetch",
      async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        const snapshot = {
          ownerId: userId,
          projectId,
          linkedRepo: { ...linkedRepo },
        };
        const deps = {
          client: () => ({
            mutation: (_ref: unknown, args: Record<string, unknown>) =>
              db.run(state.claim, args),
            query: (_ref: unknown, args: Record<string, unknown>) =>
              db.run(state.status, args),
          }),
          secret: () => env.CONVEX_INTERNAL_API_SECRET,
          schedule: () => {
            starts.push(`${snapshot.linkedRepo.fullName}@${snapshot.linkedRepo.lastSyncedRef}`);
          },
        };
        const req = {
          snapshot,
          projectId: projectId as Id<"projects">,
          actingUserId: userId,
          body,
        };
        const operation =
          body.action === "preparation_status"
            ? getComponentPreparationStatus
            : prepareComponent;
        const result = await operation(
          req,
          deps as unknown as Parameters<typeof prepareComponent>[1],
        );
        assert.ok(result instanceof Response);
        const data = await result.clone().json();
        calls.push({
          action: body.action,
          repoKey: body.repoKey,
          baseSha: body.baseSha,
          rootPath: body.rootPath,
          installationId: body.installationId,
          status: result.status,
          reason: data.reason,
        });
        return result;
      },
    );

    const pending = requestComponent(
      "/api/agent/components",
      {
        projectId,
        action: "open",
        modulePath: "packages/ui/Button.tsx",
        exportName: "Button",
      },
      { signal: ctrl.signal, onProgress() {} },
    );
    const completed = pending.then(
      () => null,
      (error: unknown) => error,
    );
    try {
      for (let i = 0; i < 30 && calls.length === 0; i++) await setImmediate();
      assert.equal(calls[0]?.status, 202);
      assert.deepEqual(starts, [`example/ui@${first}`]);
      scenario.mutate(linkedRepo);
      await db.ctx().db.patch(projectId, { linkedRepo: { ...linkedRepo } });
      t.mock.timers.tick(5000);
      const err = await completed;
      assert.ok(err instanceof PreparationError && !err.retryable);
      assert.deepEqual(starts, [`example/ui@${first}`]);
      assert.equal(calls[1]?.action, "preparation_status");
      assert.equal(calls[1]?.status, 409);
      assert.equal(calls[1]?.reason, "PREPARATION_LINK_CHANGED");
    } finally {
      ctrl.abort();
      await completed;
    }
  });
}

test("Passive preparation_status polls until ready, never restarts on idle, and completes original pinned open once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const notes: string[] = [];
  const baseIdentity = {
    repoKey: "example/ui",
    baseSha: first,
    rootPath: "",
    installationId: 42,
  };
  const queue = [
    Response.json(
      {
        ok: false,
        code: "COMPONENT_PREPARING",
        ...baseIdentity,
        phase: "fetching",
        retryAfterMs: 5000,
        statusAction: "preparation_status",
      },
      { status: 202 },
    ),
    Response.json({
      ok: true,
      status: "pending",
      code: "COMPONENT_PREPARING",
      ...baseIdentity,
      phase: "building",
      retryAfterMs: 5000,
    }),
    Response.json({
      ok: true,
      status: "ready",
      ...baseIdentity,
      lockSha256: "f".repeat(64),
      packageRoot: "",
    }),
    Response.json({
      ok: true,
      decisionId: "dec-pinned-1",
    }),
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return queue.shift();
  });

  const promise = requestComponent(
    "/api/agent/components",
    {
      projectId: "proj-1",
      action: "open",
      modulePath: "src/Button.tsx",
      exportName: "Button",
    },
    {
      signal: new AbortController().signal,
      onProgress: (note) => notes.push(note),
    },
  );
  await setImmediate();
  t.mock.timers.tick(5000);
  await setImmediate();
  t.mock.timers.tick(5000);
  const res = await promise;
  assert.equal(res.decisionId, "dec-pinned-1");
  assert.equal(calls.length, 4);
  assert.equal(calls[0]!.body.action, "open");
  assert.equal(calls[1]!.body.action, "preparation_status");
  assert.equal(calls[2]!.body.action, "preparation_status");
  assert.equal(calls[3]!.body.action, "open");
  assert.equal(calls[3]!.body.baseSha, first);
  assert.equal(calls[3]!.body.repoKey, "example/ui");
  assert.equal(calls[3]!.body.installationId, 42);
  assert.match(notes[0]!, /Fetching/);
  assert.match(notes[1]!, /Building/);

  // Status returning "idle" must NEVER silently restart a build; it throws a retryable PreparationError.
  const idleCalls: string[] = [];
  const idleQueue = [
    Response.json(
      {
        ok: false,
        code: "COMPONENT_PREPARING",
        ...baseIdentity,
        phase: "fetching",
        retryAfterMs: 5000,
        statusAction: "preparation_status",
      },
      { status: 202 },
    ),
    Response.json({ ok: true, status: "idle", ...baseIdentity }),
  ];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    idleCalls.push(b.action);
    return idleQueue.shift();
  });
  const idlePromise = requestComponent(
    "/api/agent/components",
    { projectId: "proj-1", action: "open", modulePath: "src/Button.tsx", exportName: "Button" },
    { signal: new AbortController().signal, onProgress() {} },
  );
  const idleErrPromise = idlePromise.then(
    () => null,
    (e: unknown) => e,
  );
  await setImmediate();
  t.mock.timers.tick(5000);
  const idleErr = await idleErrPromise;
  assert.ok(idleErr instanceof PreparationError && idleErr.retryable === true);
  assert.deepEqual(idleCalls, ["open", "preparation_status"]);
});
