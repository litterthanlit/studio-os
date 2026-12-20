/** Offline test of owner authorization, pinned fetch, queued work and both Next handlers.
 * The default uses a tiny fake compiler response. Pass directories from the isolated
 * worker proof to exercise its actual HTML and package bytes in Chromium too. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { NextRequest, NextResponse } from "next/server";
import {
  FakeConvex,
  installConvexAuthStub,
  seedOwner,
} from "./lib/fake-convex";
import { handleStudioOsMcpHttpRequest } from "../lib/agent/mcp-http-server";
import { attachInProcessPreAuthContext } from "../lib/agent/agent-api-auth";
import {
  getConvexClient,
  getConvexInternalApiSecret,
} from "../lib/convex/server";
import {
  buildHostedComponent,
  fetchPinnedArchive,
  unpackPrepared,
  type BuiltComponent,
} from "../lib/components/sandbox/build";
import { prepareComponent } from "../lib/components/sandbox/prepare";
import { analyzeComponentStatic } from "../lib/components/analyzer/ts-component-analyzer";
import { renderPreparedDocument } from "../lib/components/sandbox/document";
import type { PreviewSandbox } from "../lib/components/sandbox/transport";
import type { Id } from "../convex/_generated/dataModel";

installConvexAuthStub();
const serviceSecret = "test-component-service";
const fakePackage = Buffer.from("locked");
const pkg = {
  name: "react",
  version: "19.2.0",
  integrity:
    "sha512-" + createHash("sha512").update(fakePackage).digest("base64"),
};
const fixture: BuiltComponent = {
  repoKey: "sample/repo",
  baseSha: "a".repeat(40),
  modulePath: "src/Button.tsx",
  exportName: "Button",
  packageRoot: "",
  lockSha256: "b".repeat(64),
  files: [
    {
      path: "src/Button.tsx",
      content:
        'import css from "./Button.module.css"; export function Button({children}: {children: string}) {return <button className={css.primary}>{children}</button>}',
    },
    { path: "src/Button.module.css", content: ".primary { color: var(--ink) }" },
    { path: "src/index.css", content: ":root { --ink: blue } .dark { --ink: white }" },
    {
      path: "src/examples/demo.tsx",
      content: 'import { Button } from "../Button"; export function Demo() {return <Button>Save</Button>}',
    },
    {
      path: "package.json",
      content: JSON.stringify({ dependencies: { react: "19.2.0" } }),
    },
  ],
  html: '<!doctype html>\n<html lang="en" >\n  <head><script type="application/json" id="studio-preview-state">{}</script></head><body></body></html>',
};

fixture.analysis = analyzeComponentStatic({ ...fixture, commitSha: fixture.baseSha });

async function exercise(dir?: string) {
  const read = (name: string) => readFileSync(path.join(dir!, name));
  const result: BuiltComponent = dir
    ? JSON.parse(read("result.json").toString())
    : fixture;
  const plan = dir
    ? JSON.parse(read("plan.json").toString())
    : {
        packages: [pkg],
        lockSha256: result.lockSha256,
        manager: "npm",
        importer: ".",
      };
  const { repoKey, baseSha, modulePath, exportName, packageRoot } = result;
  const input = { repoKey, baseSha, modulePath, exportName, packageRoot };
  const link = {
    fullName: repoKey,
    source: "github" as const,
    rootPath: packageRoot,
    lastSyncedRef: baseSha,
  };
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "test-owner");
  await db.ctx().db.patch(projectId, { linkedRepo: link });
  const snapshot = { ownerId: userId, projectId, linkedRepo: link };
  const state = await import("../convex/componentPreparations");
  const decisions = await import("../convex/componentDecisions");
  const auth = {
    ok: true as const,
    devBypass: false,
    userId,
    actingUserId: userId,
    serviceSecret,
  };
  const proto = ConvexHttpClient.prototype;
  const original = { query: proto.query, mutation: proto.mutation };
  const tasks: (() => Promise<void>)[] = [];
  const phases: string[] = [];
  const uploads = new Set<string>();
  const packages = new Map<string, number>();
  for (const [idx, p] of plan.packages.entries())
    packages.set(
      "https://registry.npmjs.org/" +
        p.name +
        "/-/" +
        p.name.split("/").at(-1) +
        "-" +
        p.version +
        ".tgz",
      idx,
    );
  const redirect =
    "https://codeload.github.com/" +
    repoKey +
    "/legacy.tar.gz/" +
    baseSha +
    "?token=shortlived";
  const request: typeof fetch = async (url, options) => {
    const dest = String(url);
    assert.equal(options?.redirect, "manual");
    const headers = new Headers(options?.headers);
    if (
      dest ===
      "https://api.github.com/repos/" + repoKey + "/tarball/" + baseSha
    ) {
      assert.equal(headers.get("Authorization"), "Bearer read-only");
      return Response.redirect(redirect, 302);
    }
    assert.equal(headers.has("authorization"), false);
    if (dest === redirect) return new Response("mock-archive");
    const index = packages.get(dest);
    assert.notEqual(index, undefined);
    return new Response(
      new Uint8Array(dir ? read("packages/" + index + ".tgz") : fakePackage),
    );
  };
  const vm: PreviewSandbox = {
    async write(name, data) {
      uploads.add(name);
      if (name === "input.json")
        assert.deepEqual(JSON.parse(data.toString()), input);
    },
    async read(name) {
      assert.ok(["plan.json", "result.json"].includes(name));
      return Buffer.from(JSON.stringify(name === "plan.json" ? plan : result));
    },
    async run(name) {
      phases.push(name);
    },
  };
  let builds = 0;
  const deps = {
    client: getConvexClient,
    secret: getConvexInternalApiSecret,
    token: async () => "read-only",
    schedule: (work: () => Promise<void>) => tasks.push(work),
    withSandbox: async <T>(run: (vm: PreviewSandbox) => Promise<T>) => {
      builds++;
      return run(vm);
    },
    build: (...args: Parameters<typeof buildHostedComponent>) =>
      buildHostedComponent(args[0], args[1], { ...args[2], request }),
  };
  const base = {
    snapshot,
    projectId: projectId as Id<"projects">,
    actingUserId: userId,
    body: input,
  };
  try {
    proto.query = (async (
      ref: Parameters<typeof getFunctionName>[0],
      args: Record<string, unknown>,
    ) => {
      if (getFunctionName(ref) === "componentDecisions:recentDecisions")
        return db.run(decisions.recentDecisions, args);
      if (getFunctionName(ref) === "componentDecisions:getDecision")
        return db.run(decisions.getDecision, args);
      assert.equal(
        getFunctionName(ref),
        "githubRepos:getProjectRepoSnapshotForUserAgent",
      );
      return snapshot;
    }) as typeof proto.query;
    proto.mutation = (async (
      ref: Parameters<typeof getFunctionName>[0],
      args: Record<string, unknown>,
    ) => {
      const key = getFunctionName(ref);
      if (key === "providerSecurity:consumeServerRoute")
        return { allowed: true };
      if (key === "componentPreparations:claim")
        return db.run(state.claim, args);
      if (key === "componentPreparations:update")
        return db.run(state.update, args);
      if (key === "componentDecisions:openOrResumeDecision")
        return db.run(decisions.openOrResumeDecision, args);
      if (key === "componentDecisions:saveExperiment")
        return db.run(decisions.saveExperiment, args);
      if (key === "embedSessions:mintTicket")
        return db.run(
          (await import("../convex/embedSessions")).mintTicket,
          args,
        );
      throw new Error("Unexpected mutation " + key);
    }) as typeof proto.mutation;

    // Fresh, stateless HTTP transports. Model calls use the same project grant,
    // with no shared chat history, browser storage or prior widget instance.
    let requestId = 0;
    async function tool(
      name: string,
      args: Record<string, unknown>,
      error = false,
    ) {
      const request = new Request("https://studio.test/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: ++requestId,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const response = await handleStudioOsMcpHttpRequest(
        request,
        {
          token: "offline",
          clientId: "test",
          scopes: [],
          extra: { boundProjectId: projectId },
        },
        {
          auth: { ...auth, bearerToken: "offline", boundProjectId: projectId },
          verifiedProjectIds: new Set([projectId]),
        },
      );
      const envelope = await response.json();
      assert.equal(envelope.error, undefined, JSON.stringify(envelope.error));
      const data = envelope.result;
      assert.equal(
        Boolean(data.isError),
        error,
        JSON.stringify(data).slice(0, 340),
      );
      assert.doesNotMatch(
        JSON.stringify(data.content),
        /workspaceFiles|patchDiff|sos_et_|currentApprovalManifest/,
      );
      return { data: JSON.parse(data.content[0].text), meta: data._meta };
    }

    const open = await import("../app/api/agent/components/route");
    const preview = await import("../app/api/agent/components/preview/route");
    const call = async (
      route: typeof open | typeof preview,
      extra: Record<string, unknown>,
      status = 200,
    ) => {
      const req = new NextRequest(
        "https://studio.test/api/agent/components" +
          (route === open ? "" : "/preview"),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-studio-os-service-secret": serviceSecret,
          },
          body: JSON.stringify({
            action: "open",
            projectId,
            ...input,
            ...extra,
          }),
        },
      );
      attachInProcessPreAuthContext(req, {
        auth,
        verifiedProjectIds: new Set([projectId]),
      });
      const response = await route.POST(req);
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data).slice(0, 320));
      return data;
    };
    for (const invalid of [
      { ...base, actingUserId: "other" },
      { ...base, body: { ...input, baseSha: "1".repeat(40) } },
      { ...base, body: { ...input, modulePath: "../outside.tsx" } },
    ]) {
      const denied = await prepareComponent(invalid, deps);
      assert.ok(denied instanceof NextResponse && denied.status >= 400);
    }
    assert.equal(tasks.length, 0);
    const start = await prepareComponent(base, deps);
    assert.ok(start instanceof NextResponse && start.status === 202);
    const pending = await call(open, {}, 202);
    assert.equal(pending.code, "COMPONENT_PREPARING");
    const empty = await tool("list_component_decisions", {});
    assert.deepEqual(empty.data.decisions, []);
    await tool("list_component_decisions", { projectId: "other" }, true);
    const polling = await tool("open_component", {
      modulePath,
      exportName,
      host: "chatgpt",
    });
    assert.equal(polling.data.code, "COMPONENT_PREPARING");
    assert.equal(polling.data.decisionId, undefined);
    assert.deepEqual(polling.meta.componentRequest, {
      projectId,
      repoKey,
      modulePath,
      exportName,
      baseSha,
      host: "chatgpt",
    });
    await call(
      preview,
      { files: [{ path: modulePath, content: "caller content" }] },
      202,
    );
    assert.equal(tasks.length, 1);
    await tasks.shift()!();
    assert.deepEqual(phases, ["plan", "build"]);
    assert.equal(uploads.size, plan.packages.length + 2);
    const first = await tool("open_component", polling.meta.componentRequest);
    assert.equal(first.data.decision.lastOpenedHost, "chatgpt");
    assert.equal(first.data.decision.baseSha, baseSha);
    const opened = await call(open, {
      inventory: { inventoryHash: "caller" },
      repoFiles: [{ path: modulePath, content: "caller content" }],
    });
    assert.ok(opened.decisionId);
    assert.equal(first.data.decisionId, opened.decisionId);
    assert.notEqual(opened.decision.inventoryHash, "caller");
    if (result.analysis && !opened.decision.inventory.exampleId.startsWith("generated:")) {
      assert.equal(opened.decision.inventory.staticAnalyzerVersion, result.analysis.analyzerVersion);
      assert.ok(opened.decision.inventory.baseInventoryHash);
      assert.notEqual(opened.decision.inventoryHash, opened.decision.inventory.baseInventoryHash);
    }
    assert.ok(
      opened.workspaceFiles.some(
        (f: { path: string; content: string }) =>
          f.path === modulePath && f.content !== "caller content",
      ),
    );
    const resumed = await call(open, { decisionId: opened.decisionId });
    assert.equal(resumed.decisionId, opened.decisionId);
    if (!dir) {
      assert.equal(opened.decision.inventory.exampleId, "gallery:src/examples/demo.tsx#Button");
      assert.equal(opened.decision.inventory.contextDimensions.find(
        (dim: { key: string }) => dim.key === "theme",
      )?.mechanism, "class");
    }
    const theme = {
      ...opened.decision.inventory.context,
      ...(!dir ? { theme: "dark" } : {}),
      ...(result.approximateTheme ? { material: "matte" } : {}),
    };
    if (Object.keys(theme).length) {
      const updated = await call(open, {
        decisionId: opened.decisionId,
        context: theme,
      });
      assert.deepEqual(updated.decision.inventory.context, theme);
    }
    const decisionId = opened.decisionId;
    const { data: current } = await tool("open_component", {
      decisionId,
      host: "chatgpt",
    });
    const press = "css:--press-scale";
    const hasPress = current.decision.inventory.bindings.some(
      (b: { id: string }) => b.id === press,
    );
    if (result.approximateTheme) assert.ok(hasPress);
    const experiment = {
      decisionId,
      requestId: "save-once",
      expectedRevision: current.decision.revision,
      inventoryHash: current.decision.inventoryHash,
      host: "chatgpt",
      scope: hasPress ? "shared-token" : "this-use",
      values: hasPress ? { [press]: 0.92 } : {},
      alternativeId: "B",
      alternativeLabel: "Handoff",
      annotation: { text: "Check the press." },
    };
    const saved = (await tool("save_experiment", experiment)).data;
    assert.equal(saved.decision.revision, experiment.expectedRevision + 1);
    assert.equal(
      (await tool("save_experiment", experiment)).data.decision.revision,
      saved.decision.revision,
    );
    const stale = await tool(
      "save_experiment",
      { ...experiment, requestId: "older-chat" },
      true,
    );
    assert.equal(stale.data.code, "COMPONENT_EDIT_CONFLICT");
    for (const host of ["claude", "antigravity"]) {
      const recent = (await tool("list_component_decisions", {})).data;
      assert.equal(recent.decisions.length, 1);
      const [entry] = recent.decisions;
      assert.equal(entry.decisionId, decisionId);
      assert.equal(entry.resumeUrl, saved.resumeUrl);
      assert.equal(entry.inventory, undefined);
      const url = new URL(entry.resumeUrl);
      assert.equal(url.origin, "https://studio.test");
      assert.equal(url.searchParams.get("decision"), decisionId);
      assert.equal(url.searchParams.size, 1);
      const { decision } = (
        await tool("open_component", { decisionId: entry.decisionId, host })
      ).data;
      assert.equal(decision.lastOpenedHost, host);
      assert.equal(decision.revision, saved.decision.revision);
      assert.equal(decision.activeAlternativeId, "B");
      assert.equal(decision.annotations.length, 1);
      assert.equal(decision.workingScope, experiment.scope);
      assert.equal(decision.baseSha, baseSha);
      assert.deepEqual(decision.inventory.context, theme);
      assert.deepEqual(decision.workingValues, saved.decision.workingValues);
      if (hasPress) assert.equal(decision.workingValues[press], 0.92);
    }
    // The repo picker uses a path instead of an ID. Its default context must
    // not undo the prior host's selected theme, alternative or saved revision.
    const reselected = (
      await tool("open_component", { modulePath, exportName })
    ).data;
    assert.equal(reselected.decisionId, decisionId);
    assert.deepEqual(reselected.decision.inventory.context, theme);
    assert.equal(reselected.decision.revision, saved.decision.revision);
    assert.deepEqual(
      reselected.decision.workingValues,
      saved.decision.workingValues,
    );
    const refresh = (
      await tool("open_component", { decisionId, intent: "Tune press feel" })
    ).data;
    assert.equal(refresh.suggested?.intent, "Tune press feel");
    const fresh = (
      await tool("open_component", { decisionId, intent: "Adjust color" })
    ).data;
    assert.equal(fresh.suggested?.intent, "Adjust color");
    assert.equal(fresh.suggested?.inventoryHash, saved.decision.inventoryHash);
    assert.equal(fresh.decision.adapterStatus, opened.decision.adapterStatus);
    const ticket = await tool("app_create_embed_ticket", {
      projectId,
      decisionId,
    });
    assert.match(ticket.meta.ticket, /^sos_et_/);
    assert.equal(
      new URL(ticket.data.embedUrl).searchParams.get("decision"),
      decisionId,
    );
    assert.equal(db.rows("componentJobs").length, 0);
    const edited = await call(preview, {
      packageRoot: opened.decision.packageRoot,
      context: theme,
      initialCssVars: { "--press-scale": "0.92" },
      initialProps: { variant: "secondary" },
      childrenText: "Saved",
    });
    assert.ok(edited.html.includes("Content-Security-Policy"));
    assert.equal(edited.preparation.lockSha256, result.lockSha256);
    assert.equal(builds, 1);
    await call(preview, { baseSha: "e".repeat(40) }, 409);
    await call(preview, { repoDir: "/tmp" }, 400);
    assert.equal(
      renderPreparedDocument(result, { context: { theme: '"' } }),
      null,
    );
    const safe = renderPreparedDocument(result, {
      childrenText: "</script>$&",
    });
    assert.ok(safe?.includes("\\u003c/script>$&"));
    if (dir) {
      const { chromium } = await import("playwright");
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH,
      });
      try {
        const page = await browser.newPage({
          viewport: { width: 480, height: 240 },
          deviceScaleFactor: 2,
        });
        await page.route("**/*", (route) => route.abort());
        await page.setContent(
          '<body style="margin:0;background:' +
            (theme.theme === "dark" ? "#171717" : "#fafafa") +
            '"><iframe style="border:0;width:100vw;height:100vh" sandbox="allow-scripts"></iframe>',
        );
        await page.evaluate((html) => {
          document.querySelector("iframe")!.srcdoc = html;
        }, edited.html);
        const element = page
          .frameLocator("iframe")
          .locator('[data-studio-live-mount="true"] > :first-child');
        await element.waitFor({ state: "visible", timeout: 5000 });
        assert.equal(await element.textContent(), "Saved");
        if (result.approximateTheme) {
          assert.equal(await element.getAttribute("data-body"), "matte");
          assert.equal((await element.boundingBox())?.height, 40);
          await element.hover();
          await page.mouse.down();
          await page.waitForTimeout(500);
          assert.equal(
            await element.evaluate((el) => getComputedStyle(el).scale),
            "0.92",
          );
          await page.screenshot({ path: path.join(dir, "pressed-state.png") });
          await page.mouse.up();
          await page.mouse.move(1, 1);
          await page.waitForTimeout(380);
        }
        await page.screenshot({ path: path.join(dir, "saved-state.png") });
      } finally {
        await browser.close();
      }
    }
    console.log(
      "PASS",
      exportName,
      "HTTP MCP polling, cross-host resume, conflict rejection, scoped ticket, preview,",
      plan.packages.length,
      "packages",
      dir ? "(recorded worker output + Chromium)" : "(synthetic)",
    );
    if (hasPress) {
      const reset = (
        await tool("save_experiment", {
          decisionId,
          expectedRevision: saved.decision.revision,
          inventoryHash: saved.decision.inventoryHash,
          values: { [press]: current.decision.workingValues[press] },
          scope: "shared-token",
          host: "claude",
        })
      ).data;
      assert.equal(
        reset.decision.workingValues[press],
        current.decision.workingValues[press],
      );
    }
    const stored = db.rows("componentPreparations")[0]!.result;
    assert.throws(
      () => unpackPrepared({ ...input, exportName: "Other" }, stored),
      /INVALID_RESULT/,
    );
    await assert.rejects(
      fetchPinnedArchive(input, "read-only", async () =>
        Response.redirect("https://other.invalid/" + baseSha, 302),
      ),
      /INVALID_ARCHIVE/,
    );
    await assert.rejects(
      fetchPinnedArchive(
        input,
        null,
        async () => new Response(null, { status: 404 }),
      ),
      /REVISION_UNAVAILABLE/,
    );
  } finally {
    Object.assign(proto, original);
  }
}

async function main() {
  Object.assign(process.env, {
    OPENROUTER_API_KEY: "",
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    SITE_URL: "https://studio.test",
    NEXT_PUBLIC_CONVEX_URL: "https://offline.convex.cloud",
    CONVEX_INTERNAL_API_SECRET: serviceSecret,
    STUDIO_COMPONENT_SANDBOX: "vercel",
  });
  await exercise();
  for (const dir of process.argv.slice(2)) await exercise(dir);
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
