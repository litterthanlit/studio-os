/** Production handlers with local Convex, synthetic sign-ins and no outbound calls. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { makeFunctionReference } from "convex/server";
import { ConvexError, convexToJson, jsonToConvex, type Value } from "convex/values";
import { convexTest } from "convex-test";
import { NextRequest } from "next/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { testStore } from "../cloud/test-store";
import { POST as editor } from "../../app/api/cloud/editor/route";
import { CloudError } from "../../lib/cloud/edits";
import { editorRoute } from "../../lib/editor/http";
import { newDoc, NO_LOOK } from "../../lib/editor/document";
import type { Catalog } from "../../lib/editor/cloud/session";

const hour = 3600_000;
const commit = "d".repeat(40);
const origin = "https://studio.invalid";

async function setup(t: TestContext) {
  // A fresh test process gets only inert configuration. Even a failed
  // assertion cannot reach a provider, a live database or a real runner.
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    NODE_ENV: "production",
    NODE_TEST_CONTEXT: env.NODE_TEST_CONTEXT,
    NEXT_PUBLIC_CONVEX_URL: "https://limits.invalid",
    SITE_URL: origin,
    STUDIO_EDITOR_ENABLED: "1",
    STUDIO_CLOUD_ENABLED: "1",
    STUDIO_CLOUD_RUNNER: "vercel",
  };
  let now = Date.UTC(2026, 0, 3, 10, 15);
  t.mock.method(Date, "now", () => now);
  const db = convexTest(schema, {
    "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
    "/convex/projects.ts": () => import("../../convex/projects"),
    "/convex/users.ts": () => import("../../convex/users"),
    "/convex/embedSessions.ts": () => import("../../convex/embedSessions"),
    "/convex/cloudSessions.ts": () => import("../../convex/cloudSessions"),
    "/convex/editorDesigns.ts": () => import("../../convex/editorDesigns"),
    "/convex/providerSecurity.ts": () => import("../../convex/providerSecurity"),
  });
  const { project, ownerId, otherId, installId } = await testStore(commit, "test/first", "", db);
  const first = project.projectId;
  const [second, third] = await db.run(async (ctx) => {
    const source = await ctx.db.get(first);
    const install = await ctx.db.get(installId);
    assert(source?.linkedRepo && install);
    await ctx.db.insert("githubInstallations", {
      userId: otherId,
      installationId: install.installationId,
      accountLogin: install.accountLogin,
      accountType: "User",
      ownAccount: true,
      repositorySelection: "selected",
      permissionsSnapshot: install.permissionsSnapshot,
      createdAt: now,
      updatedAt: now,
    });
    const create = (user: Id<"users">, slug: string, githubRepoId: number) =>
      ctx.db.insert("projects", {
        ownerId: user,
        slug,
        name: slug,
        status: "active",
        visibility: "private",
        color: "#123",
        linkedRepo: { ...source.linkedRepo!, fullName: "test/" + slug, githubRepoId },
        createdAt: now,
        updatedAt: now,
      });
    return [await create(ownerId, "second", 21), await create(otherId, "third", 22)] as const;
  });
  const sessions = new Map<string, ReturnType<typeof db.withIdentity>>();
  for (const [name, userId] of [
    ["laptop", ownerId],
    ["phone", ownerId],
    ["other", otherId],
  ] as const) {
    const id = await db.run((ctx) => ctx.db.insert("authSessions", { userId, expirationTime: now + 48 * hour }));
    sessions.set(name, db.withIdentity({ subject: userId + "|" + id }));
  }
  // Replace only the HTTP transport. All identity, project ownership and
  // quota decisions still run inside the application's own Convex handlers.
  const unexpected: string[] = [];
  t.after(() => assert.deepEqual(unexpected, [], "Only the in-memory Convex transport may be called"));
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (!/^https:\/\/limits\.invalid\/api\/(query|mutation)$/.test(url)) {
      unexpected.push(String(url));
      throw new Error("Unexpected network request");
    }
    const token = new Headers(init.headers).get("authorization")?.replace(/^Bearer /, "");
    const client = sessions.get(token ?? "") ?? db;
    const { path, args } = JSON.parse(String(init.body));
    const input = jsonToConvex(args[0]) as Record<string, Value>;
    try {
      const value = url.endsWith("/query")
        ? await client.query(makeFunctionReference<"query">(path), input)
        : await client.mutation(makeFunctionReference<"mutation">(path), input);
      return Response.json({ status: "success", value: convexToJson(value) });
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      // The Convex server encodes error.data. HTTP responses carry this JSON
      // as errorData, which the actual client decodes before handling it.
      const errorData = typeof error.data === "string" ? JSON.parse(error.data) : error.data;
      return Response.json({ status: "error", errorMessage: "Server Error", errorData }, { status: 560 });
    }
  });
  return {
    db,
    first,
    second,
    third,
    project,
    ownerId,
    otherId,
    sessions,
    nextHour() {
      now += hour;
    },
  };
}

function request(path: string, token: string, body: object) {
  return new NextRequest(origin + "/api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": token === "phone" ? "192.0.2.2" : "192.0.2.1",
      ...(token && { authorization: "Bearer " + token }),
    },
    body: JSON.stringify(body),
  });
}

test("Edit and Play share 20 starts per owner across projects and sign-ins. Saved work still opens.", async (t) => {
  const { db, project, first, second, third, ownerId, otherId, sessions, nextHour } = await setup(t);
  const file = "src/Panel.tsx";
  const files = {
    ...Object.fromEntries(
      ["package.json", "package-lock.json", "index.html"].map((name) => [
        name,
        readFileSync("scripts/cloud/runner/vite/" + name),
      ]),
    ),
    [file]: Buffer.from("export default function Panel() { return <h1>Title</h1>; }"),
  };
  let builds = 0;
  const call = (token: string, projectId: string, body: object) =>
    editorRoute(request("cloud/editor", token, { projectId, ...body }), {
      head: async () => commit,
      source: async () => files,
      build: async ({ wanted, repo }) => {
        builds++;
        return {
          html: "<h1>Title</h1>",
          doc: newDoc(
            {
              entry: wanted,
              files: { [file]: "a".repeat(64) },
              look: NO_LOOK,
              repo,
              commit,
              root: "",
            },
            { title: { name: "Title", tag: "h1", file, parent: null, line: 1 } },
          ),
        };
      },
    });
  const open = async (token: string, id: string) => {
    const catalog = await call(token, id, { action: "catalog" });
    assert.equal(catalog.status, 200);
    const [item] = ((await catalog.json()) as Catalog).candidates;
    assert.equal(item.file, file);
    const body = { action: "build", entry: { file, name: item.name }, pin: item.pin };
    return (fresh = true, user = token) => call(user, id, { ...body, fresh });
  };
  const laptop = await open("laptop", first);
  const phone = await open("phone", second);
  const other = await open("other", third);
  assert.equal((await laptop(true, "")).status, 401);
  assert.equal((await laptop(true, "other")).status, 403);
  const client = sessions.get("laptop")!;
  const link = await client.query(api.editorDesigns.link, project);
  await assert.rejects(
    db.mutation(api.editorDesigns.start, { ...project, pin: link, actingUserId: ownerId }),
    /FORBIDDEN/,
  );
  assert.deepEqual(await db.run((ctx) => ctx.db.query("cloudUsage").collect()), []);
  // The actual Play reservation uses the same server-side counter.
  const play = (sessionId: string) =>
    client.mutation(api.cloudSessions.commit, {
      ...project,
      start: true,
      expected: 0,
      state: JSON.stringify({
        link,
        session: { projectId: first, sessionId, taskId: sessionId, revision: 1, consented: true },
      }),
    });
  await play("preview");
  for (let i = 0; i < 19; i++) assert.equal((await (i % 2 ? phone() : laptop())).status, 200);
  assert.equal(builds, 19);
  const blocked = await phone();
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /hourly preview limit.*next hour.*reopen/i);
  await assert.rejects(play("overflow"), /START_LIMIT/);
  assert.equal((await laptop(false)).status, 200);
  assert.equal(builds, 19, "Refused and cached requests cannot reach the runner");
  assert.equal((await other()).status, 200);
  const usage = await db.run((ctx) => ctx.db.query("cloudUsage").collect());
  assert.deepEqual(Object.fromEntries(usage.map((r) => [r.ownerId, r.starts])), { [ownerId]: 20, [otherId]: 1 });
  nextHour();
  assert.equal((await phone()).status, 200);
  assert.equal(builds, 21);
});

test("An editor failure logs its step and the sentence on screen, and nothing else.", async (t) => {
  const { first } = await setup(t);
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => lines.push(line));
  const body = { projectId: first, action: "catalog" };
  const refuse = (message: string, status: number) =>
    editorRoute(request("cloud/editor", "laptop", body), {
      head: async () => commit,
      source: async () => {
        throw new CloudError(message, status);
      },
      build: async () => assert.fail("Nothing can be built here"),
    });
  for (const [response, status, step] of [
    [await editor(request("cloud/editor", "", body)), 401, {}],
    [await refuse("App source exceeds PRIVATE", 413), 413, { action: "catalog" }],
    [await refuse("PRIVATE", 422), 422, { action: "catalog" }],
  ] as const) {
    const { error } = await response.json();
    assert.doesNotMatch(error, /PRIVATE/);
    assert.deepEqual(JSON.parse(lines.shift()!), {
      event: "studio_error",
      screen: "editor",
      status,
      ...step,
      said: error,
      trace: response.headers.get("x-studio-error-id"),
    });
  }
});

// Short requests reach validation (400) after charging, never a provider.
// On reaching the cap, the guard must answer before reading the prompt.
test("signed-in AI tools charge a person across projects and sign-ins, independently of IP", async (t) => {
  const { db, first, second, third, ownerId, otherId, nextHour } = await setup(t);
  const runs = await import("../../app/api/engine/runs/route");
  const generate = await import("../../app/api/canvas/generate-component/route");
  const tools = [
    [
      "canvas-generate",
      20,
      [
        ["engine/runs", runs],
        ["canvas/generate-component", generate],
      ],
    ],
    ["claude-panel", 30, [["claude-panel", await import("../../app/api/claude-panel/route")]]],
    ["canvas-compose", 30, [["canvas/compose", await import("../../app/api/canvas/compose/route")]]],
    ["ai-tag", 120, [["ai/tag", await import("../../app/api/ai/tag/route")]]],
    ["ai-embed", 120, [["ai/embed", await import("../../app/api/ai/embed/route")]]],
    ["taste-extract", 30, [["taste/extract", await import("../../app/api/taste/extract/route")]]],
    [
      "taste-composition",
      60,
      [["taste/analyze-composition", await import("../../app/api/taste/analyze-composition/route")]],
    ],
    ["canvas-analyze", 60, [["canvas/analyze", await import("../../app/api/canvas/analyze/route")]]],
  ] as const;
  const counts = async (name: string) => {
    const rows = await db.run((ctx) => ctx.db.query("rateLimitBuckets").collect());
    const totals: Record<string, number> = {};
    for (const { namespace, count, subjectKey } of rows) {
      if (namespace === name) totals[subjectKey] = (totals[subjectKey] ?? 0) + count;
    }
    return totals;
  };
  for (const [name, limit, routes] of tools) {
    for (const [path, route] of routes) {
      const signedOut = await route.POST(request(path, "", { projectId: first }));
      assert.equal(signedOut.status, 401, name);
    }
    assert.deepEqual(await counts(name), {}, name + " must authenticate before charging");
    for (let i = 0; i < limit; i++) {
      const [path, route] = routes[i % routes.length];
      const response = await route.POST(
        i % 2 === 0 ? request(path, "laptop", { projectId: first }) : request(path, "phone", { projectId: second }),
      );
      assert.equal(response.status, 400, name + " request " + (i + 1));
    }
    for (const [path, route] of routes) {
      const denied = await route.POST(
        request(path, "phone", {
          projectId: second,
          prompt: "Make it larger",
          messages: [{ role: "user", content: "Make it larger" }],
        }),
      );
      assert.equal(denied.status, 429, name);
      assert.equal(denied.headers.get("Retry-After"), "2700", name);
    }
    const [path, route] = routes[0];
    assert.equal((await route.POST(request(path, "other", { projectId: third }))).status, 400, name);
    assert.deepEqual(await counts(name), { ["user:" + ownerId]: limit, ["user:" + otherId]: 1 }, name);
  }
  nextHour();
  assert.equal((await generate.POST(request("canvas/generate-component", "phone", { projectId: second }))).status, 400);
});

test("engine, connected agent and Claude panel enforce the configured daily limits before model access", async (t) => {
  const { first, second, ownerId, otherId, nextHour } = await setup(t);
  process.env.STUDIO_OS_AGENT_DAILY_GENERATIONS = "1";
  process.env.STUDIO_OS_AGENT_DAILY_CRITIQUES = "1";
  process.env.STUDIO_OS_CLAUDE_PANEL_DAILY_TURNS = "1";
  process.env.ANTHROPIC_API_KEY = "synthetic-only";
  const { consumeAgentDailyCaps, consumeAgentDailyCritiqueCaps, consumeClaudePanelDailyCaps } =
    await import("../../lib/agent/agent-rate-limit");
  const counters = [consumeAgentDailyCaps, consumeAgentDailyCritiqueCaps, consumeClaudePanelDailyCaps];
  for (const charge of counters) assert.deepEqual(await charge("user:" + ownerId), { allowed: true });
  nextHour();
  for (const [path, route, token, projectId] of [
    ["engine/runs", await import("../../app/api/engine/runs/route"), "laptop", first],
    ["agent/generate-screen", await import("../../app/api/agent/generate-screen/route"), "phone", second],
    ["agent/generate-screen-set", await import("../../app/api/agent/generate-screen-set/route"), "laptop", first],
    ["claude-panel", await import("../../app/api/claude-panel/route"), "phone", second],
  ] as const) {
    const denied = await route.POST(
      request(path, token, {
        projectId,
        prompt: "Make it larger",
        messages: [{ role: "user", content: "Make it larger" }],
      }),
    );
    assert.equal(denied.status, 429, path);
    assert.match((await denied.json()).error, /daily .*limit.*account/i, path);
    assert.equal(denied.headers.get("Retry-After"), "45900", path);
  }
  for (const charge of counters) {
    assert.deepEqual(await charge("user:" + ownerId), { allowed: false, scope: "user", retryAfterSeconds: 45900 });
    assert.deepEqual(await charge("user:" + otherId), { allowed: true });
  }
});
