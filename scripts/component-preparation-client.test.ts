/** Run offline with node --import tsx --test scripts/component-preparation-client.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  preparationDelay,
  PreparationError,
  requestComponent,
} from "../lib/components/component-preparation-client";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";

const route = "/api/agent/components";
const body = { action: "open", modulePath: "src/Widget.tsx", exportName: "Widget" };
const pending = (phase: string, retryAfterMs = 0, extra: Record<string, unknown> = {}) =>
  Response.json(
    {
      ok: false,
      code: "COMPONENT_PREPARING",
      baseSha: "a".repeat(40),
      phase,
      retryAfterMs,
      ...extra,
    },
    { status: 202 },
  );

test("polls preserve the original target and only the first call retries a failed job", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: unknown[] = [];
  const notes: string[] = [];
  const responses = [
    pending("fetching"),
    pending("building", 8000),
    Response.json({ ok: true, decisionId: "done" }),
  ];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    return responses.shift();
  });
  const result = requestComponent(route, body, {
    signal: new AbortController().signal,
    onProgress: (note) => notes.push(note),
    retry: true,
  });
  await setImmediate();
  t.mock.timers.tick(3999);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await setImmediate();
  t.mock.timers.tick(7999);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  assert.equal((await result).decisionId, "done");
  const pinned = { ...body, baseSha: "a".repeat(40) };
  assert.deepEqual(calls, [{ ...body, retryPreparation: true }, pinned, pinned]);
  assert.match(notes[0], /Fetching/);
  assert.match(notes[1], /Building/);
  assert.equal(preparationDelay(50, 8), 12000);
  assert.equal(preparationDelay(1e9), 20000);
});

test("large UTF-8 source files are omitted from open and preview, including retries", async (t) => {
  const calls: object[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    return Response.json({ ok: true });
  });
  const files = [{ path: body.modulePath, content: "界".repeat(50_000) }];
  const options = { signal: new AbortController().signal, onProgress() {}, retry: true };
  await requestComponent(route, { ...body, repoFiles: files }, options);
  await requestComponent("/api/agent/components/preview", { ...body, files }, options);
  assert.deepEqual(calls, Array(2).fill({ ...body, retryPreparation: true }));
  await assert.rejects(requestComponent(route, { ...body, context: files }, options), /size limit/);
  assert.equal(calls.length, 2);
});

test("closing the drawer cancels scheduled polls", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const fetchCalls = t.mock.method(globalThis, "fetch", async () => pending("discovering"));
  const request = requestComponent("/api/agent/components/preview", body, {
    signal: controller.signal,
    onProgress() {},
  });
  await setImmediate();
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
  t.mock.timers.tick(300_000);
  assert.equal(fetchCalls.mock.callCount(), 1);
});

test("a hung request times out even before the first status response", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(
    globalThis,
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise((_, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      }),
  );
  const request = requestComponent(route, body, {
    signal: new AbortController().signal,
    onProgress() {},
  });
  await setImmediate();
  t.mock.timers.tick(240_000);
  await assert.rejects(request, /Retry to check progress/);
});

test("permanent and retryable failures never silently start a new job", async (t) => {
  for (const retryable of [false, true]) {
    const mock = t.mock.method(globalThis, "fetch", async () =>
      Response.json(
        { ok: false, code: "COMPONENT_PREPARATION_BLOCKED", error: "blocked", retryable },
        { status: retryable ? 503 : 422 },
      ),
    );
    await assert.rejects(
      requestComponent(route, body, {
        signal: new AbortController().signal,
        onProgress() {},
      }),
      (e) => e instanceof PreparationError && e.retryable === retryable,
    );
    assert.equal(mock.mock.callCount(), 1);
    mock.mock.restore();
  }
});

test("MCP can resume preparation without claiming a decision or a URL prematurely", async () => {
  type Handler = (
    args: object,
    extra: object,
  ) => Promise<{
    content: { text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  }>;
  const handlers = new Map<string, Handler>();
  const calls: Record<string, unknown>[] = [];
  const responses = [
    Response.json(
      { ok: false, code: "COMPONENT_PREPARATION_BLOCKED", error: "busy", retryable: true },
      { status: 503 },
    ),
    pending("building", 8000),
    Response.json({
      ok: true,
      projectId: "bound",
      decisionId: "done",
      resumeUrl: "https://studio.test/projects/bound?decision=done",
      decision: {
        projectId: "bound", decisionId: "done", jobs: [], alternatives: [],
        inventory: { bindings: [], sourceTargets: [] },
      },
    }),
  ];
  registerStudioOsMcpTools(
    {
      registerTool(name: string, _cfg: unknown, handler: Handler) {
        handlers.set(name, handler);
      },
      registerResource() {},
    } as unknown as McpServer,
    () => ({
      apiBase: "https://studio.test",
      headers: {},
      defaultProjectId: "bound",
      dispatch: async (path, init) => {
        assert.equal(path, route);
        calls.push(JSON.parse(init.body!));
        return responses.shift()!;
      },
    }),
  );
  const open = handlers.get("open_component")!;
  const args = {
    modulePath: body.modulePath,
    exportName: body.exportName,
    context: { theme: "dark" },
  };
  const failed = await open(args, {});
  assert.equal(failed.isError, true);
  assert.equal(JSON.parse(failed.content[0].text).retryable, true);
  const waiting = (await open({ ...args, retryPreparation: true }, {})).structuredContent!;
  assert.equal(waiting.ok, false);
  assert.equal(waiting.retryAfterMs, 8000);
  assert.equal(waiting.phase, "building");
  assert.equal(waiting.decisionId, undefined);
  assert.equal(waiting.resumeUrl, undefined);
  const done = (await open(args, {})).structuredContent!;
  assert.equal(done.decisionId, "done");
  assert.equal(calls[0].projectId, "bound");
  assert.deepEqual(calls[0].context, args.context);
  assert.deepEqual(calls[1], { ...calls[0], retryPreparation: true });
  assert.deepEqual(calls[2], calls[0]);
});

test("invalid or conflicting pending identities stop before a second request", async (t) => {
  const badResponses = [
    { ok: false, code: "COMPONENT_PREPARING", baseSha: undefined, phase: "building" },
    { ok: false, code: "COMPONENT_PREPARING", baseSha: "HEAD", phase: "building" },
    { ok: false, code: "COMPONENT_PREPARING", baseSha: "b".repeat(40), phase: "building" },
    { ok: false, code: "COMPONENT_PREPARING", baseSha: "a".repeat(40), repoKey: "other/repo", phase: "building" },
    { ok: false, code: "COMPONENT_PREPARING", baseSha: "a".repeat(40), repoKey: "not a repo", phase: "building" },
    { ok: false, code: "COMPONENT_PREPARING", baseSha: "a".repeat(40), installationId: 99, phase: "building" },
    { ok: false, code: "COMPONENT_PREPARING", baseSha: "a".repeat(40), rootPath: "other", phase: "building" },
  ];
  for (const payload of badResponses) {
    const mock = t.mock.method(globalThis, "fetch", async () =>
      Response.json(payload, { status: 202 }),
    );
    await assert.rejects(
      requestComponent(
        "/api/agent/components/preview",
        {
          ...body,
          baseSha: "a".repeat(40),
          repoKey: "sample/repo",
          rootPath: "",
          installationId: 42,
        },
        {
          signal: new AbortController().signal,
          onProgress() {},
        },
      ),
      (e) => e instanceof PreparationError && !e.retryable,
    );
    assert.equal(mock.mock.callCount(), 1);
    mock.mock.restore();
  }
});
