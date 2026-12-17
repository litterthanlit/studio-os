/**
 * Proof gate 0.10 — async agent runs (lifts the 60 s MCP cap).
 *
 * Drives the real MCP tool handlers (`generate_screen_set`, `generate_screen`,
 * `get_run`) against an in-process stand-in for the Next routes that uses the
 * same `startAgentRun` + executor code, the real screen-set core, and a mocked
 * model router (no network, no key needed).
 *
 * 1. The MCP call returns { runId, status: "queued" } in under 5 s, while
 *    generation keeps running.
 * 2. A mocked 4-screen set completes by polling get_run.
 * 3. An injected failure yields `failed` with a message.
 * 4. A partial run lists the missing screen ids.
 *
 * Run: npm run proof:agent-runs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import {
  createMemoryAgentRunStore,
  startAgentRun,
  type AgentRunRecord,
} from "../lib/agent/agent-runs";
import {
  defaultAgentGenerationDeps,
  executeAgentGenerateScreen,
  executeAgentGenerateScreenSet,
  type AgentGenerationDeps,
} from "../lib/agent/agent-generation";
import { ENGINE_STEPS } from "../lib/engine/types";
import { setRouterForTesting } from "../lib/ai/model-router";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";

const PROJECT_ID = "proj_runs_proof";
const MODEL_DELAY_MS = 400;

const PLAN = {
  screens: [
    { id: "overview", name: "Overview", screenRole: "overview", purpose: "Account overview", keyElements: ["stats", "activity"] },
    { id: "billing", name: "Billing", screenRole: "billing", purpose: "Plans and invoices", keyElements: ["plan card", "invoice table"] },
    { id: "members", name: "Members", screenRole: "members", purpose: "Team members", keyElements: ["member table", "invite"] },
    { id: "settings", name: "Settings", screenRole: "settings", purpose: "Preferences", keyElements: ["profile", "notifications"] },
  ],
};

function screenTree(name: string): DesignNode {
  return {
    id: `root-${name.toLowerCase()}`,
    type: "frame",
    name: `${name} Screen`,
    style: { display: "flex", flexDirection: "row", width: 1440, height: 900, background: "#FAFAF8" },
    children: [
      { id: `sidebar-${name.toLowerCase()}`, type: "frame", name: "Sidebar", style: { width: 240, display: "flex", flexDirection: "column" }, children: [] },
      {
        id: `main-${name.toLowerCase()}`,
        type: "frame",
        name: "Main",
        style: { display: "flex", flexDirection: "column", flexGrow: 1 },
        children: [
          { id: `title-${name.toLowerCase()}`, type: "text", name: "Title", style: { fontSize: 18, fontWeight: 600 }, content: { text: name } },
          { id: `body-${name.toLowerCase()}`, type: "text", name: "Body", style: { fontSize: 14 }, content: { text: `${name} details` } },
          { id: `action-${name.toLowerCase()}`, type: "button", name: "Action", style: {}, content: { text: "Save" } },
        ],
      },
    ],
  };
}

type RouterMode = { failPlan?: boolean; failScreens?: string[] };

function installFakeRouter(mode: RouterMode) {
  let calls = 0;
  const router = {
    chat: {
      completions: {
        create: async (params: { messages: Array<{ content: unknown }> }) => {
          calls++;
          await new Promise((resolve) => setTimeout(resolve, MODEL_DELAY_MS));
          const text = JSON.stringify(params.messages.map((m) => m.content));
          if (text.includes("You are planning a multi-screen app UI flow")) {
            if (mode.failPlan) throw new Error("injected failure: planner unavailable");
            return { choices: [{ message: { content: JSON.stringify(PLAN) }, finish_reason: "stop" }] };
          }
          const focus = text.match(/Generate ONLY the complete DesignNode tree for: \\"([^"\\]+)\\"/);
          const screen = focus?.[1] ?? "Screen";
          if (mode.failScreens?.includes(screen)) throw new Error(`injected failure: ${screen}`);
          return { choices: [{ message: { content: JSON.stringify(screenTree(screen)) }, finish_reason: "stop" }] };
        },
      },
    },
  };
  setRouterForTesting(router as never);
  return () => calls;
}

type Route = (body: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;

/** In-process stand-in for the Next routes: same startAgentRun + executors; `after()` becomes a detached task. */
function createHarness() {
  const runs = new Map<string, AgentRunRecord>();
  const rawStore = createMemoryAgentRunStore(runs);
  let createCalls = 0;
  const updateLog: Array<{ runId: string; step?: string; status?: string }> = [];
  const store: typeof rawStore = {
    ...rawStore,
    create: async (args) => {
      createCalls += 1;
      return rawStore.create(args);
    },
    update: async (runId, patch) => {
      updateLog.push({ runId, step: patch.step, status: patch.status });
      return rawStore.update(runId, patch);
    },
  };
  const pending: Promise<void>[] = [];
  let canvasState: unknown = createEmptyCanvas();
  let revision = 1;

  const deps: AgentGenerationDeps = {
    ...defaultAgentGenerationDeps,
    loadCanvas: async () => ({ state: canvasState, revision }),
    loadDesignState: async () => null,
    saveCanvas: async (_auth, args) => {
      canvasState = args.state;
      revision += 1;
      return { id: "doc" as never, revision, unchanged: false };
    },
  };

  const schedule = (task: () => Promise<void>) => {
    pending.push(new Promise<void>((resolve) => setTimeout(() => void task().then(resolve, resolve), 0)));
  };

  const routes: Record<string, Route> = {
    "/api/agent/generate-screen-set": async (body) => {
      assert.equal(body.async, true, "MCP generate_screen_set requests an async run");
      const started = await startAgentRun({
        store,
        projectId: String(body.projectId),
        kind: "screen-set",
        stepKeys: [...ENGINE_STEPS],
        input: { prompt: body.prompt },
        schedule,
        execute: (_progress, { runId }) =>
          executeAgentGenerateScreenSet(
            {
              auth: { serviceSecret: "proof" },
              projectId: body.projectId as never,
              prompt: String(body.prompt),
              existingRun: { runId, store },
            },
            deps,
          ),
      });
      return { status: 202, body: { ...started, pollWith: "get_run" } };
    },
    "/api/agent/generate-screen": async (body) => {
      assert.equal(body.async, true, "MCP generate_screen requests an async run");
      const started = await startAgentRun({
        store,
        projectId: String(body.projectId),
        kind: "screen",
        stepKeys: [...ENGINE_STEPS],
        input: { prompt: body.prompt },
        schedule,
        execute: (_progress, { runId }) =>
          executeAgentGenerateScreen(
            {
              auth: { serviceSecret: "proof" },
              projectId: body.projectId as never,
              prompt: String(body.prompt),
              existingRun: { runId, store },
            },
            { ...deps, generateScreen: async () => { throw new Error("injected failure: generator crashed"); } },
          ),
      });
      return { status: 202, body: { ...started, pollWith: "get_run" } };
    },
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const runMatch = url.pathname.match(/^\/api\/agent\/runs\/([^/]+)$/);
    let result: { status: number; body: unknown };
    if (runMatch) {
      const run = await store.get(decodeURIComponent(runMatch[1]!));
      result = run ? { status: 200, body: run } : { status: 404, body: { error: "Run not found" } };
    } else if (routes[url.pathname]) {
      result = await routes[url.pathname]!(body);
    } else {
      result = { status: 404, body: { error: `no route ${url.pathname}` } };
    }
    return new Response(JSON.stringify(result.body), { status: result.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  const tools: Record<string, (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>> = {};
  registerStudioOsMcpTools(
    { registerTool: (name: string, _config: unknown, handler: never) => { tools[name] = handler; } } as never,
    () => ({ apiBase: "http://proof.local", headers: {}, defaultProjectId: PROJECT_ID }),
    { profile: "full" },
  );

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const handler = tools[name];
    assert.ok(handler, `MCP tool ${name} is registered`);
    const result = await handler(args, {});
    const payload = JSON.parse(result.content[0]!.text);
    if (result.isError) throw new Error(payload.error);
    return payload;
  };

  const pollRun = async (runId: string, timeoutMs = 60_000): Promise<AgentRunRecord> => {
    const started = Date.now();
    for (;;) {
      const run = (await callTool("get_run", { runId })) as AgentRunRecord;
      if (["complete", "partial", "failed"].includes(run.status)) return run;
      if (Date.now() - started > timeoutMs) throw new Error(`run ${runId} did not finish: ${run.status}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  return {
    callTool,
    pollRun,
    runs,
    store,
    getCreateCalls: () => createCalls,
    updateLog,
    settle: () => Promise.all(pending),
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

async function withEnv<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { key: process.env.OPENROUTER_API_KEY, shot: process.env.STUDIO_OS_DISABLE_SCREENSHOT, lummi: process.env.LUMMI_API_KEY };
  process.env.OPENROUTER_API_KEY = "proof-mock-key";
  process.env.STUDIO_OS_DISABLE_SCREENSHOT = "true";
  delete process.env.LUMMI_API_KEY;
  try {
    return await fn();
  } finally {
    setRouterForTesting(null);
    if (saved.key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = saved.key;
    if (saved.shot === undefined) delete process.env.STUDIO_OS_DISABLE_SCREENSHOT;
    else process.env.STUDIO_OS_DISABLE_SCREENSHOT = saved.shot;
    if (saved.lummi !== undefined) process.env.LUMMI_API_KEY = saved.lummi;
  }
}

async function testCompleteFourScreenSet() {
  const harness = createHarness();
  const modelCalls = installFakeRouter({});
  try {
    const t0 = Date.now();
    const started = await harness.callTool("generate_screen_set", { prompt: "Billing, members and settings for a SaaS dashboard app" });
    const elapsed = Date.now() - t0;
    assert.equal(started.status, "queued");
    assert.ok(typeof started.runId === "string" && started.runId.length > 0, "returns a runId");
    assert.ok(elapsed < 5000, `MCP call returned in ${elapsed}ms (< 5000)`);
    assert.ok(modelCalls() <= 1, "generation had not finished when the MCP call returned");

    const run = await harness.pollRun(started.runId);
    const generationMs = Date.now() - t0;
    assert.equal(run.status, "complete", run.error ?? "");
    assert.deepEqual(run.missingScreenIds, []);
    const screens = (run.result?.screens as Array<{ planId: string }>) ?? [];
    assert.deepEqual(screens.map((s) => s.planId), ["overview", "billing", "members", "settings"]);
    const steps = run.progress.map((p) => p.step);
    for (const step of ["queued", "running", "loading-context", "generating", "planned", "screen-complete", "writing-canvas", "complete"]) {
      assert.ok(steps.includes(step), `progress row "${step}"`);
    }
    assert.equal(steps.filter((s) => s === "screen-complete").length, 4);
    await harness.settle();

    // Single generationRuns row & zero doubled progress/status mutations (Inefficiency #5).
    assert.equal(harness.getCreateCalls(), 1, "async generate_screen_set creates exactly 1 generationRuns row");
    assert.equal(harness.runs.size, 1, "no orphaned duplicate generationRuns row exists in store");
    assert.equal(steps.filter((s) => s === "running").length, 1, "no duplicate running progress mutation");
    assert.equal(steps.filter((s) => s === "complete").length, 1, "no duplicate complete progress mutation");
    assert.equal(steps.filter((s) => s === "loading-context").length, 1, "loading-context written once");
    assert.equal(steps.filter((s) => s === "writing-canvas").length, 1, "writing-canvas written once");
    const terminalUpdates = harness.updateLog.filter(
      (u) => u.runId === started.runId && (u.status === "complete" || u.status === "partial" || u.status === "failed"),
    );
    assert.equal(terminalUpdates.length, 1, "exactly 1 terminal status mutation written to the single row");
    console.log(`[proof] 1+2. generate_screen_set returned in ${elapsed}ms; 4-screen run completed by polling after ${generationMs}ms (${modelCalls()} mocked calls, 1 run row, 0 duplicate writes)`);
  } finally {
    harness.restore();
  }
}

async function testInjectedFailure() {
  const harness = createHarness();
  installFakeRouter({ failPlan: true });
  try {
    const setRun = await harness.callTool("generate_screen_set", { prompt: "Settings and billing for a SaaS dashboard app" });
    const failedSet = await harness.pollRun(setRun.runId);
    assert.equal(failedSet.status, "failed");
    assert.ok(failedSet.error && failedSet.error.length > 0, "failed run carries a message");

    const screenRun = await harness.callTool("generate_screen", { prompt: "Settings screen" });
    assert.equal(screenRun.status, "queued");
    const failedScreen = await harness.pollRun(screenRun.runId);
    assert.equal(failedScreen.status, "failed");
    assert.match(failedScreen.error ?? "", /injected failure: generator crashed/);
    await harness.settle();

    assert.equal(harness.getCreateCalls(), 2, "two async runs create exactly 2 rows total (1 each)");
    assert.equal(harness.runs.size, 2, "no duplicate rows created on failed runs");
    assert.equal(failedScreen.progress.filter((p) => p.step === "failed").length, 1, "single failed progress row");
    assert.equal(failedSet.progress.filter((p) => p.step === "failed").length, 1, "single failed progress row on set");

    // Pre-pipeline failure (e.g. loadCanvas throws before executePipeline starts) must still mark the single row failed.
    let prePipelineTask: Promise<void> = Promise.resolve();
    const preFail = await startAgentRun({
      store: harness.store,
      projectId: PROJECT_ID,
      kind: "screen",
      stepKeys: [...ENGINE_STEPS],
      input: { prompt: "Fail before pipeline" },
      schedule: (task) => {
        prePipelineTask = task();
      },
      execute: (_progress, { runId }) =>
        executeAgentGenerateScreen(
          {
            auth: { serviceSecret: "proof" },
            projectId: PROJECT_ID as never,
            prompt: "Fail before pipeline",
            existingRun: { runId, store: harness.store },
          },
          {
            ...defaultAgentGenerationDeps,
            loadCanvas: async () => {
              throw new Error("canvas load unavailable");
            },
          },
        ),
    });
    await prePipelineTask;
    const preFailRun = await harness.store.get(preFail.runId);
    assert.equal(preFailRun?.status, "failed", "pre-pipeline error marks single run row failed cleanly");
    assert.match(preFailRun?.error ?? "", /canvas load unavailable/);
    assert.equal(harness.getCreateCalls(), 3, "pre-pipeline failure still created only 1 run row");

    // Failed unified existingRun must not call a post-failure store.get (nor let a read failure clobber the error),
    // and if executePipeline's terminal `result` write fails, it must fall back so the run never strands in "running".
    let terminalFailAttempts = 0;
    let getAfterTerminalFailure = 0;
    let sawTerminalFailureWrite = false;
    const flakyFailureStore: typeof harness.store = {
      ...harness.store,
      get: async (id) => {
        if (sawTerminalFailureWrite) {
          getAfterTerminalFailure += 1;
          throw new Error("transient read error after failure");
        }
        return harness.store.get(id);
      },
      update: async (id, patch) => {
        if (patch.status === "failed" && patch.result !== undefined && terminalFailAttempts === 0) {
          terminalFailAttempts += 1;
          throw new Error("RUN_RESULT_TOO_LARGE");
        }
        if (patch.status === "failed") {
          sawTerminalFailureWrite = true;
        }
        return harness.store.update(id, patch);
      },
    };
    let retryFailTask: Promise<void> = Promise.resolve();
    const retryFail = await startAgentRun({
      store: flakyFailureStore,
      projectId: PROJECT_ID,
      kind: "screen",
      stepKeys: [...ENGINE_STEPS],
      input: { prompt: "Terminal write fallback" },
      schedule: (task) => {
        retryFailTask = task();
      },
      execute: (_progress, { runId }) =>
        executeAgentGenerateScreen(
          {
            auth: { serviceSecret: "proof" },
            projectId: PROJECT_ID as never,
            prompt: "Terminal write fallback",
            existingRun: { runId, store: flakyFailureStore },
          },
          {
            ...defaultAgentGenerationDeps,
            loadCanvas: async () => ({ state: createEmptyCanvas(), revision: 1 }),
            generateScreen: async () => {
              throw new Error("injected failure: oversized debug crash");
            },
          },
        ),
    });
    await retryFailTask;
    const retryFailRun = await harness.store.get(retryFail.runId);
    assert.equal(retryFailRun?.status, "failed", "terminal failure write retries without result instead of stranding in running");
    assert.match(retryFailRun?.error ?? "", /injected failure: oversized debug crash/);
    assert.equal(getAfterTerminalFailure, 0, "failed existingRun skips superfluous post-failure store.get");

    // 0-screen screen-set outcome must set status="failed" WITH a non-empty error message.
    let zeroScreenTask: Promise<void> = Promise.resolve();
    const zeroScreen = await startAgentRun({
      store: harness.store,
      projectId: PROJECT_ID,
      kind: "screen-set",
      stepKeys: [...ENGINE_STEPS],
      input: { prompt: "Zero screen outcome" },
      schedule: (task) => {
        zeroScreenTask = task();
      },
      execute: (_progress, { runId }) =>
        executeAgentGenerateScreenSet(
          {
            auth: { serviceSecret: "proof" },
            projectId: PROJECT_ID as never,
            prompt: "Zero screen outcome",
            existingRun: { runId, store: harness.store },
          },
          {
            ...defaultAgentGenerationDeps,
            loadCanvas: async () => ({ state: createEmptyCanvas(), revision: 1 }),
            saveCanvas: async () => ({ id: "doc_1" as never, revision: 2, unchanged: true }),
            generateScreenSet: async () => ({
              ok: true,
              siteName: "Zero",
              effectiveArchetype: "minimal-tech",
              plan: [
                {
                  id: "overview",
                  name: "Overview",
                  purpose: "Overview",
                  keyElements: ["Header"],
                  screenRole: "dashboard",
                },
              ],
              screens: [],
              pendingScreenIds: [],
              failures: {},
              intentProfile: {} as never,
              designKnobs: {} as never,
            }),
          },
        ),
    });
    await zeroScreenTask;
    const zeroScreenRun = await harness.store.get(zeroScreen.runId);
    assert.equal(zeroScreenRun?.status, "failed", "0-screen screen-set marks run failed");
    assert.ok(
      typeof zeroScreenRun?.error === "string" && zeroScreenRun.error.length > 0,
      "0-screen failed screen-set populates non-empty error message",
    );

    console.log(`[proof] 3. injected failures → failed (1 row each, 0 orphaned rows): "${failedSet.error}" / "${failedScreen.error}"`);
  } finally {
    harness.restore();
  }
}

async function testPartialRun() {
  const harness = createHarness();
  installFakeRouter({ failScreens: ["Billing", "Members"] });
  try {
    const started = await harness.callTool("generate_screen_set", { prompt: "Billing, members and settings for a SaaS dashboard app" });
    const run = await harness.pollRun(started.runId);
    assert.equal(run.status, "partial");
    assert.deepEqual(run.missingScreenIds, ["billing", "members"]);
    assert.match(run.error ?? "", /Missing screens: billing, members/);
    // Each failed screen gets two attempts (harness fix 1).
    assert.equal(run.progress.filter((p) => p.step === "screen-failed").length, 4);
    await harness.settle();
    assert.equal(harness.getCreateCalls(), 1, "partial async run creates exactly 1 generationRuns row");
    assert.equal(run.progress.filter((p) => p.step === "partial").length, 1, "single partial terminal progress row");
    console.log(`[proof] 4. partial run lists missing ids: ${run.missingScreenIds.join(", ")}`);
  } finally {
    harness.restore();
  }
}

function testWiring() {
  for (const route of ["app/api/agent/generate-screen/route.ts", "app/api/agent/generate-screen-set/route.ts"]) {
    const src = readFileSync(route, "utf8");
    assert.match(src, /startAgentRun\(/, `${route} starts async runs`);
    assert.match(src, /after\(task\)/, `${route} executes with next/server after()`);
    assert.match(src, /export const maxDuration = \d+/, `${route} sets maxDuration`);
    assert.match(src, /existingRun:\s*\{\s*runId,\s*store\s*\}/, `${route} passes existingRun to reuse the single generationRuns row`);
    assert.doesNotMatch(src, /onProgress:\s*progress/, `${route} does not double-write progress via onProgress forwarding`);
    assert.doesNotMatch(src, /\.\.\.runInput/, `${route} allowlists async inputs instead of spreading raw JSON body`);
  }
  assert.match(readFileSync("app/api/agent/runs/[id]/route.ts", "utf8"), /agentRunStoreFor/);
  assert.match(readFileSync("convex/schema.ts", "utf8"), /generationRuns: defineTable/);
  assert.match(readFileSync("extensions/cursor/skills/studio-canvas/SKILL.md", "utf8"), /get_run/);
  assert.match(readFileSync("extensions/claude/skills/studio-canvas/SKILL.md", "utf8"), /get_run/);
  assert.match(readFileSync("extensions/antigravity/skills/studio-canvas/SKILL.md", "utf8"), /get_run/);
  console.log("[proof] wiring: routes use after(); runs route + generationRuns table + skill doc present");
}

async function main() {
  testWiring();
  await withEnv(async () => {
    await testCompleteFourScreenSet();
    await testInjectedFailure();
    await testPartialRun();
  });
  console.log("agent-runs proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
