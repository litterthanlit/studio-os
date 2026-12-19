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
        "export function Button({children}: {children: string}) {return <button>{children}</button>}",
    },
    {
      path: "package.json",
      content: JSON.stringify({ dependencies: { react: "19.2.0" } }),
    },
  ],
  html: '<!doctype html>\n<html lang="en" >\n  <head><script type="application/json" id="studio-preview-state">{}</script></head><body></body></html>',
};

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
    proto.query = (async (ref: Parameters<typeof getFunctionName>[0]) => {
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
      throw new Error("Unexpected mutation " + key);
    }) as typeof proto.mutation;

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
    await call(
      preview,
      { files: [{ path: modulePath, content: "caller content" }] },
      202,
    );
    assert.equal(tasks.length, 1);
    await tasks.shift()!();
    assert.deepEqual(phases, ["plan", "build"]);
    assert.equal(uploads.size, plan.packages.length + 2);
    const opened = await call(open, {
      inventory: { inventoryHash: "caller" },
      repoFiles: [{ path: modulePath, content: "caller content" }],
    });
    assert.ok(opened.decisionId);
    assert.notEqual(opened.decision.inventoryHash, "caller");
    assert.ok(
      opened.workspaceFiles.some(
        (f: { path: string; content: string }) =>
          f.path === modulePath && f.content !== "caller content",
      ),
    );
    const resumed = await call(open, { decisionId: opened.decisionId });
    assert.equal(resumed.decisionId, opened.decisionId);
    const theme = {
      ...opened.decision.inventory.context,
      ...(result.approximateTheme ? { material: "matte" } : {}),
    };
    if (Object.keys(theme).length) {
      const updated = await call(open, {
        decisionId: opened.decisionId,
        context: theme,
      });
      assert.deepEqual(updated.decision.inventory.context, theme);
    }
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
      "shared open/preview, authorized revision, resume, saved settings,",
      plan.packages.length,
      "packages",
      dir ? "(recorded worker output + Chromium)" : "(synthetic)",
    );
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
