import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getFunctionName, type FunctionReference } from "convex/server";
import { analyzeRepoFiles } from "../../lib/repo/analyze-repo";
import { createEmptyCanvas } from "../../lib/canvas/unified-canvas-state";
import { POST as analyze } from "../../app/api/projects/analyze-repo/route";
import { analyzeTarget, requestCapture, setupErrorFrom } from "../../lib/repo/setup-requests";
import { resolveResyncTarget, resyncProject } from "../../lib/repo/resync-project";
import { currentIssue, tracePattern } from "../../lib/feedback";
import { INSTALLATION_BLOCKED_CODE, INSTALLATION_BLOCK_MESSAGE } from "../../lib/repo/installation-access";
import { LOCAL_PROJECT_SAVE_ERROR } from "../../lib/project-store";

const target = { kind: "installed" as const, repo: { id: 101, installationId: 7, fullName: "flora/private" } };
const diagnostics = "PRIVATE source, user text, and provider credentials";
const read = (signal = new AbortController().signal) => analyzeTarget(target, undefined, signal, true);

for (const stage of ["request", "response body", "cancel"]) {
  test("Re-sync stops a stalled GitHub installation lookup during " + stage, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const late = Promise.withResolvers<Response>();
    let active: AbortSignal | undefined;
    const caller = new AbortController();
    const linked = { source: "github" as const, fullName: target.repo.fullName, installationId: 7 };
    const pending = resolveResyncTarget(linked, {
      signal: caller.signal, github: { connected: true, configured: true }, ignoreStoredInstallationId: true,
      fetchImpl: async (url, init) => {
        assert.equal(url, "/api/integrations/github/repos");
        active = init?.signal ?? undefined;
        if (stage !== "response body") return late.promise;
        return { ok: true, json: () => late.promise.then(res => res.json()) } as Response;
      },
    }).then(result => result.kind, error => error);
    await new Promise(resolve => setImmediate(resolve));
    if (stage === "cancel") caller.abort();
    else t.mock.timers.tick(30_000);
    const result = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve("stuck")))]);
    late.resolve(Response.json({ repos: [{ ...target.repo, installationId: 9 }] }));
    assert.notEqual(result, "stuck", "Re-sync must release the button");
    assert(active?.aborted);
    if (stage === "cancel") assert.equal(result.name, "AbortError");
    else {
      assert.equal(caller.signal.aborted, false);
      assert.equal(setupErrorFrom(result).action, "retry");
      assert.match(setupErrorFrom(result).message, /too long.*try again/i);
    }
    assert.equal(await pending, result, "The late response must not start another read");
  });
}

for (const stage of ["request", "response body", "cancel"] as const) {
  test("a stalled project read always ends, including the " + stage, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const slow = Promise.withResolvers<Response>();
    const body = Promise.withResolvers<object>();
    let network: AbortSignal | undefined;
    t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
      network = init.signal ?? undefined;
      // Ignore the signal like a request lost inside an offline service worker.
      if (stage !== "response body") return slow.promise;
      return { ok: true, json: () => body.promise };
    });
    const caller = new AbortController();
    const pending = read(caller.signal).then(() => "accepted", error => error);
    await new Promise(resolve => setImmediate(resolve));
    if (stage === "cancel") caller.abort();
    else t.mock.timers.tick(100_000);
    const result = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve("stuck")))]);
    assert.notEqual(result, "stuck", "the UI needs a retry or a way back");
    assert(network?.aborted);
    if (stage === "cancel") assert.equal((result as Error).name, "AbortError");
    else {
      assert.equal(caller.signal.aborted, false, "Retry must still be possible");
      const error = setupErrorFrom(result);
      assert.equal(error.action, "retry");
      assert.match(error.message, /too long.*try again/i);
    }
    slow.resolve(Response.json({ error: diagnostics }, { status: 502 }));
    body.resolve({ analysis: { name: diagnostics } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(currentIssue("import"), { error: "none" });
  });
}

for (const stage of ["request", "body", "unavailable", "invalid list", "partial list", "missing access"]) {
  test("Re-sync keeps the installed link when GitHub cannot verify access · " + stage, async () => {
    const resolve = (fetchImpl: typeof fetch) => resolveResyncTarget({
      source: "github", fullName: target.repo.fullName, installationId: 7,
    }, { signal: new AbortController().signal, github: { connected: true, configured: true },
      ignoreStoredInstallationId: true, fetchImpl });
    await assert.rejects(resolve(async () => {
      if (stage === "request") throw new Error(diagnostics);
      if (stage === "body") return new Response("{");
      if (stage === "unavailable") return Response.json({ error: diagnostics }, { status: 502 });
      if (stage === "invalid list") return Response.json({});
      if (stage === "missing access") return Response.json({ repos: [{ fullName: target.repo.fullName }] });
      return Response.json({ repos: [], warnings: [{ code: "installation_incomplete" }] });
    }), error => {
      const issue = setupErrorFrom(error);
      assert.equal(issue.action, "retry");
      assert.match(issue.message, /GitHub.*try again/i);
      assert.doesNotMatch(issue.message, /PRIVATE/);
      return true;
    });
    const complete = await resolve(async () => Response.json({ repos: [] }));
    assert.equal(complete.kind, "public", "A complete, empty list still allows the existing public fallback");
  });
}

test("a hung picture response releases setup with no invented capture", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let network: AbortSignal | undefined;
  t.mock.method(globalThis, "fetch", (_input: unknown, init: RequestInit) => {
    network = init.signal ?? undefined;
    return new Promise(() => {});
  });
  const result = requestCapture("https://example.test", ["/"], new AbortController().signal);
  t.mock.timers.tick(25_000);
  assert.equal(await Promise.race([result, new Promise(resolve => setImmediate(() => resolve("stuck")))]), null);
  assert(network?.aborted);
});

test("Re-sync explains an incomplete GitHub project without copying file diagnostics", async t => {
  const analysis = analyzeRepoFiles({
    source: "github", fullName: target.repo.fullName, ref: "b".repeat(40),
    githubRepoId: 101, installationId: 7, rootPath: "", defaultBranch: "main",
    files: [{ path: "app/page.tsx", content: "export default function Cup(){ return <h1>Tea</h1>; }" }],
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    analysis, treeTruncated: true, warnings: ["GitHub truncated the recursive file tree. Pick a rootPath."],
  }));
  const controller = new AbortController();
  const warnings: string[] = [];
  const state = await resyncProject({ id: "tea", convexProjectId: "cloud", linkedRepo: analysis.linkedRepo }, {
    signal: controller.signal, convex: null,
    onWarnings: items => { warnings.push(...items); controller.abort(); },
  });
  assert.equal(state, "aborted");
  assert.match(warnings[0], /GitHub.*pages.*folder/i);
  assert.doesNotMatch(warnings.join(" "), /truncated|recursive|rootPath|deployment|routes/i);
});

for (const stage of ["stalled", "failed", "cancelled", "timeout", "login_wall", "combined"]) {
  test("Re-sync accounts for a " + stage + " picture without dropping finished pages or uploading late", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const pending = Promise.withResolvers<string>();
    const first = Promise.withResolvers<void>();
    const slow = Promise.withResolvers<void>();
    const analysis = analyzeRepoFiles({
      source: "github", fullName: target.repo.fullName, ref: "b".repeat(40),
      githubRepoId: 101, installationId: 7, rootPath: "", defaultBranch: "main",
      files: [{ path: "app/page.tsx", content: "export default function Cup(){ return <h1>Tea</h1>; }" }],
    });
    for (const [key, value] of Object.entries({
      window: { dispatchEvent() {} },
      createImageBitmap: async () => ({ width: 1440, height: 900, close() {} }),
    })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    let uploads = 0, requests = 0, saves = 0;
    const warnings: string[] = [], titles: string[] = [];
    const controller = new AbortController();
    const picture = { ok: true, width: 1440, height: 900, jpegBase64: "MQ==" };
    const unavailable = stage === "login_wall" || stage === "timeout";
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url === "/api/projects/analyze-repo") return Response.json({
        analysis, previewUrl: "https://tea.test", treeTruncated: stage === "combined",
      });
      if (url === "/api/projects/capture-pages") return Response.json({ pages: [
        { ...picture, path: "/" },
        unavailable ? { ok: false, path: "/pricing", reason: stage } : { ...picture, path: "/pricing" },
        ...(stage === "combined" ? [
          { ok: false, path: "/orders", reason: "login_wall" }, { ok: false, path: "/help", reason: "timeout" },
        ] : []),
      ] });
      ++uploads;
      return Response.json({ storageId: "file" });
    });
    const convex = { mutation: async (ref: FunctionReference<"mutation">) => {
      switch (getFunctionName(ref)) {
        case "assets:generateUploadUrl":
          if (++requests === 1) return "https://tea.test/upload";
          slow.resolve();
          return pending.promise;
        case "assets:register":
          first.resolve();
          return { url: "https://tea.test/saved", storageId: "file", contentHash: "picture" };
        case "githubRepos:saveProjectRepoBootstrap": ++saves; break;
        default: assert.fail(getFunctionName(ref));
      }
    } };
    const run = resyncProject({ id: "tea", convexProjectId: "test-" + stage, linkedRepo: analysis.linkedRepo }, {
      signal: controller.signal, convex: convex as never,
      onWarnings: items => warnings.push(...items),
      applyCanvas: merge => {
        const canvas = merge(createEmptyCanvas());
        for (const item of canvas.items) if (item.kind === "reference") titles.push(item.title ?? "");
        return canvas;
      },
    });
    await first.promise;
    if (!unavailable) await slow.promise;
    await new Promise(resolve => setImmediate(resolve));
    if (stage === "cancelled") controller.abort();
    else if (stage === "failed") pending.reject(new Error("Upload unavailable"));
    else t.mock.timers.tick(20_001);
    const result = await Promise.race([run, new Promise(resolve => setImmediate(() => resolve("stuck")))]);
    pending.resolve("https://tea.test/late");
    await run;
    assert.equal(result, stage === "cancelled" ? "aborted" : "applied");
    assert.equal(uploads, 1, "Late upload permission cannot start a second request");
    assert.equal(saves, stage === "cancelled" ? 0 : 1);
    if (stage === "cancelled") assert.deepEqual(titles, []);
    else {
      assert.equal(titles.length, 1);
      if (unavailable) {
        assert.deepEqual(titles, ["/"]);
        assert.match(warnings[0] ?? "", /\/pricing/);
        assert.match(warnings[0] ?? "", stage === "timeout" ? /try again/i : /sign-in.*signed out/i);
      } else {
        assert.match(warnings.join(" "), /1 of 2.*picture.*try again/i);
        if (stage === "combined") {
          assert.match(warnings.join(" "), /GitHub.*pages.*folder/i);
          assert.match(warnings.join(" "), /\/orders needs sign-in/i);
          assert.match(warnings.join(" "), /\/help took too long/i);
        }
      }
    }
  });
}

test("analysis errors and account storage failures stay useful without displaying server details", async t => {
  const block = INSTALLATION_BLOCK_MESSAGE.organization;
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: diagnostics }, { status: 502 }));
  await assert.rejects(read(), error => {
    const safe = setupErrorFrom(error);
    assert.doesNotMatch(safe.message, /PRIVATE/);
    assert.equal(safe.action, "retry");
    assert.match(safe.message, /repo|project/i);
    return true;
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: block, code: INSTALLATION_BLOCKED_CODE }, { status: 403 }));
  await assert.rejects(read(), error => {
    assert.deepEqual(setupErrorFrom(error), { message: block, action: "adjust_access" });
    return true;
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: diagnostics, code: INSTALLATION_BLOCKED_CODE }, { status: 403 }));
  await assert.rejects(read(), error => !setupErrorFrom(error).message.includes("PRIVATE"));
  for (const error of [new TypeError("Failed to fetch"), new Error(diagnostics), new Error("CONVEX [trace] " + diagnostics)]) {
    const issue = setupErrorFrom(error);
    assert.equal(issue.action, "retry");
    assert.doesNotMatch(issue.message, /PRIVATE|fetch|convex/i);
    assert.match(issue.message, /try again/i);
  }
  assert.equal(setupErrorFrom(new Error(LOCAL_PROJECT_SAVE_ERROR)).message, LOCAL_PROJECT_SAVE_ERROR);
});

test("an oversized import suggests a smaller project without repeating the request", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: diagnostics }, { status: 413 }));
  await assert.rejects(read(), error => {
    const issue = setupErrorFrom(error);
    assert.match(issue.message, /smaller repo or a subfolder/);
    assert.doesNotMatch(issue.message, /PRIVATE/);
    assert.equal(issue.action, null);
    return true;
  });
});

test("the analysis route keeps its request reference but drops raw service messages", async t => {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = { ...previous, NEXT_PUBLIC_CONVEX_URL: "https://db.invalid", CONVEX_INTERNAL_API_SECRET: "test",
    STUDIO_OS_DEV_AUTH_BYPASS: "false", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "unused",
    GITHUB_APP_SLUG: "fixture", GITHUB_CLIENT_ID: "unused", GITHUB_CLIENT_SECRET: "unused" };
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => lines.push(line));
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const { path } = JSON.parse(String(init.body));
    const ok = (value: object) => Response.json({ status: "success", value });
    if (path === "users:current") return ok({ _id: "test-user" });
    if (path === "providerSecurity:consumeServerRoute") return ok({ allowed: true, remaining: 1 });
    if (path === "githubRepos:listInstallations") throw Error(diagnostics);
    assert.fail("Unexpected service");
  });
  const response = await analyze(new NextRequest("https://studio.invalid/api/projects/analyze-repo", {
    method: "POST", headers: { authorization: "Bearer fixture", "content-type": "application/json" },
    body: JSON.stringify({ mode: "github", ...target.repo }),
  }));
  assert.equal(response.status, 502);
  assert.match(response.headers.get("x-studio-error-id") ?? "", tracePattern);
  const text = await response.text();
  assert.doesNotMatch(text + lines.join(" "), /PRIVATE/);
  assert.match(text, /GitHub.*try again/i);
});
