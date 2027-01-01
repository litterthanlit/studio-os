/** The real import routes and picker, with only the accounts and transports replaced. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { resolve } from "node:path";
import { build } from "esbuild";
import { NextRequest } from "next/server";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { POST as install } from "../../app/api/auth/github/install/route";
import { GET as status } from "../../app/api/integrations/github/status/route";
import { GET as repos } from "../../app/api/integrations/github/repos/route";
import { POST as disconnect } from "../../app/api/integrations/github/disconnect/route";
import { tracePattern } from "../../lib/feedback";
import { launchBrowser } from "../editor/browser";

const origin = "https://studio.invalid";
const trace = "err_11111111-1234-4123-9123-111111111111";
const privateText = "PRIVATE source, token and address";

function mockGithubEndpoints(t: TestContext, limited: () => boolean) {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, NEXT_PUBLIC_CONVEX_URL: "https://db.invalid", CONVEX_INTERNAL_API_SECRET: "test",
    STUDIO_OS_DEV_AUTH_BYPASS: "false", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "unused",
    GITHUB_APP_SLUG: "fixture", GITHUB_CLIENT_ID: "unused", GITHUB_CLIENT_SECRET: "unused" };
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => lines.push(line));
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const { path } = JSON.parse(String(init.body));
    const ok = (value: object) => Response.json({ status: "success", value });
    if (path === "users:current") return ok({ _id: "test-user" });
    if (path === "providerSecurity:consumeServerRoute") return ok({ allowed: !limited(), retryAfterMs: 65000, remaining: 0 });
    if (path === "githubRepos:listInstallations" || path === "githubRepos:disconnectGithub") throw Error(privateText);
    assert.fail("Unexpected service");
  });
  return lines;
}

test("GitHub endpoints trace rejected requests and never return provider errors", async t => {
  let limit = true;
  const lines = mockGithubEndpoints(t, () => limit);
  for (const operation of [status, repos, disconnect]) for (limit of [true, false]) {
    const response = await operation(new NextRequest(origin, {
      method: operation === disconnect ? "POST" : "GET", headers: { origin, authorization: "Bearer fixture" },
    }));
    assert.equal(response.status, limit ? 429 : 502);
    if (limit) assert.equal(response.headers.get("retry-after"), "65");
    const id = response.headers.get("x-studio-error-id")!;
    assert.match(id ?? "", tracePattern);
    assert.deepEqual(JSON.parse(lines.pop()!), { event: "studio_error", screen: "import", status: response.status, trace: id });
    assert.doesNotMatch(await response.text(), /PRIVATE|Too many requests/);
  }
  assert.deepEqual(lines, []);
});

for (const code of [429, 401, 400]) test("GitHub Connect traces a rejected request with status " + code, async t => {
  const lines = mockGithubEndpoints(t, () => code === 429);
  const response = await install(new NextRequest(origin + "/api/auth/github/install", {
    method: "POST",
    headers: code === 401 ? { origin } : { origin, authorization: "Bearer fixture" },
    body: code === 400 ? privateText : JSON.stringify({ returnTo: "/settings", popup: true }),
  }));
  assert.equal(response.status, code);
  if (code === 429) assert.equal(response.headers.get("retry-after"), "65");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("location"), null);
  const id = response.headers.get("x-studio-error-id");
  assert.match(id ?? "", tracePattern);
  assert.deepEqual(lines.map(line => JSON.parse(line)), [
    { event: "studio_error", screen: "import", status: code, trace: id },
  ]);
  assert.doesNotMatch(await response.text(), /PRIVATE|Too many requests|authorizeUrl/);
});

async function picker() {
  const fixtures: Record<string, string> = {
    "node:crypto": "export default {}",
    "convex/react": "export const useQuery = () => window.user;",
    "@/convex/_generated/api": 'export const api = { users: { current: "current" } };',
  };
  return (await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { RepoPicker } from "./components/new-project/RepoPicker";
      import { currentIssue } from "./lib/feedback";
      const root = createRoot(document.querySelector("main"));
      window.requests = []; window.picks = []; window.pickedNames = []; window.popups = [];
      window.issue = () => currentIssue("import");
      // Deliberately ignore abort. A late answer must be harmless even then.
      window.fetch = (url, options) => new Promise(resolve => window.requests.push({
        path: url.split("/").pop(), signal: options.signal,
        reply: (body, status = 200) => resolve(Response.json(body, { status,
          headers: { "Retry-After": "65", "x-studio-error-id": "${trace}" } })),
      }));
      window.open = () => { const popup = { closed: false }; window.popups.push(popup); return popup; };
      window.show = (user) => {
        window.user = user;
        root.render(<RepoPicker onPick={target => {
          window.picks.push(target.kind);
          window.pickedNames.push(target.kind === "installed" ? target.repo.fullName : target.fullName);
        }}
          onStartBlank={() => {}} onUploadFolder={() => {}} />);
      };
      window.show(window.initial);
    `, resolveDir: process.cwd(), loader: "tsx" }, platform: "browser", jsx: "automatic", bundle: true, write: false,
    define: { "process.env.NEXT_PUBLIC_CONVEX_URL": '"https://db.invalid"', "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "test-picker", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(fixtures, path) ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: fixtures[path] }));
    } }],
  })).outputFiles[0].text;
}

const connected = { configured: true, connected: true };
const disconnected = { configured: true, connected: false };
const listing = { repos: [
  { id: 1, installationId: 7, fullName: "flora/tea-shop", language: "TypeScript", private: true, pushedAt: new Date().toISOString() },
  { id: 2, installationId: 8, fullName: "other/tea", private: false },
] };

test("import at 390 px", async suite => {
  const code = await picker();
  const css = await postcss([tailwind({ optimize: false })]).process(
    '@import "tailwindcss" source(none); @source "../components/new-project/RepoPicker.tsx";',
    { from: resolve("app/globals.css") });
  const browser = await launchBrowser();
  suite.after(() => browser.close());
  async function open(pending = false) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5_000);
    await page.clock.install();
    await page.route("**/*", route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html", body: '<style>' + css.css + '</style><main style="padding:24px"></main>' })
      : route.abort());
    await page.goto(origin + "/home");
    if (!pending) await page.evaluate("window.initial = { _id:'one' }");
    await page.addScriptTag({ content: code });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const query = page.getByRole("textbox");
    await query.waitFor();
    const alert = page.getByRole("alert");
    const request = async (index: number, path: string, reply?: object, status = 200) => {
      await page.waitForFunction("window.requests.length > " + index);
      assert.equal(await page.evaluate("window.requests[" + index + "].path"), path);
      if (reply) await page.evaluate("window.requests[" + index + "].reply(" + JSON.stringify(reply) + "," + status + ")");
    };
    return { page, alert, query, button, request };
  }

  for (const stage of ["status", "repos", "install"]) await suite.test(stage + " failures are safe and actionable", async t => {
    const { page, alert, request, button } = await open();
    t.after(() => page.close());
    if (stage === "repos") await request(0, "status", connected);
    if (stage === "install") {
      await request(0, "status", disconnected);
      await button("Continue with GitHub (read-only)").click();
    }
    await request(stage === "status" ? 0 : 1, stage, { error: privateText }, 429);
    const message = await alert.innerText();
    assert.doesNotMatch(message, /PRIVATE|Too many requests/);
    assert.match(message, /try again in 2 minutes/i);
    if (stage !== "install") assert.deepEqual(await page.evaluate("window.issue()"), { error: "limit", trace });
  });

  for (const stage of ["status", "repos", "install"]) await suite.test(stage + " times out and ignores its late answer", async t => {
    const { page, alert, request, button } = await open();
    t.after(() => page.close());
    const connect = button("Continue with GitHub (read-only)");
    if (stage === "repos") await request(0, "status", connected);
    if (stage === "install") { await request(0, "status", disconnected); await connect.click(); }
    const index = stage === "status" ? 0 : 1;
    await request(index, stage);
    await page.clock.fastForward(21_000);
    assert(await page.evaluate("window.requests[" + index + "].signal?.aborted"));
    assert.match(await alert.innerText(), /try again/i);
    await (stage === "install" ? connect : button("Retry")).click();
    await request(index + 1, stage, stage === "repos" ? listing : stage === "install" ? { authorizeUrl: "https://github.invalid" } : disconnected);
    await request(index, stage, { error: privateText }, 502);
    if (stage === "install") {
      await page.waitForFunction("window.popups.length === 1");
      await page.clock.fastForward(601_000);
      assert.match(await alert.innerText(), /try again/i);
      assert(await connect.isEnabled());
    } else {
      await (stage === "repos" ? page.getByText("flora/tea-shop") : connect).waitFor();
      assert.equal(await alert.count(), 0);
      assert.deepEqual(await page.evaluate("window.issue()"), { error: "none" });
    }
  });

  await suite.test("a stalled sign-in offers a way back without reading GitHub", async t => {
    const { page, alert } = await open(true);
    t.after(() => page.close());
    await page.clock.fastForward(21_000);
    assert.equal(await alert.count(), 1);
    assert.match(await alert.innerText(), /sign in/i);
    assert.equal(await page.getByRole("link", { name: "Sign in" }).getAttribute("href"), "/auth/login?next=/home");
    assert.equal(await page.evaluate("window.requests.length"), 0);
  });

  await suite.test("an expired Studio session offers sign-in instead of retrying a private listing", async t => {
    const { page, alert, request } = await open();
    t.after(() => page.close());
    await request(0, "status", connected);
    await request(1, "repos", { error: privateText }, 401);
    assert.match(await alert.innerText(), /sign in/i);
    assert.equal(await alert.getByRole("link", { name: "Sign in" }).count(), 1);
    assert.equal(await alert.getByRole("button", { name: "Retry" }).count(), 0);
    assert.deepEqual(await page.evaluate("window.issue()"), { error: "access", trace });
  });

  await suite.test("partial listings preserve healthy choices and keep missing private links out of public import", async t => {
    const { page, alert, query, request, button } = await open();
    t.after(() => page.close());
    await request(0, "status", connected);
    await request(1, "repos", {
      repos: [listing.repos[0]], warnings: [{ code: "installation_fetch_failed", accountLogin: "other", message: privateText }],
    });
    await page.getByText("flora/tea-shop").waitFor();
    await query.fill("https://github.com/other/tea");
    await query.press("Enter");
    assert.deepEqual(await page.evaluate("window.picks"), []);
    assert.doesNotMatch(await alert.innerText(), /PRIVATE/);
    await button("Retry").click();
    await request(2, "repos", listing);
    await page.getByText("other/tea").waitFor();
    await query.press("Enter");
    assert.deepEqual(await page.evaluate("window.picks"), ["installed"]);
  });

  await suite.test("a private URL beyond the listing cap never falls back to public import", async t => {
    const { page, alert, query, request } = await open();
    t.after(() => page.close());
    await request(0, "status", connected);
    await request(1, "repos", { ...listing, warnings: [{ code: "installation_incomplete", accountLogin: "Flora" }] });
    await page.getByText("flora/tea-shop").waitFor();
    await query.fill("https://github.com/flora/private-501");
    await query.press("Enter");
    assert.deepEqual(await page.evaluate("window.picks"), []);
    assert.match(await alert.innerText(), /Adjust GitHub access/);
    assert.equal(await page.getByRole("button", { name: "Continue" }).count(), 0);
    await query.fill("https://github.com/flora/tea-shop");
    await query.press("Enter");
    assert.deepEqual(await page.evaluate("window.picks"), ["installed"]);
  });

  await suite.test("a pasted URL waits for the private listing, and signing out hides it immediately", async t => {
    const { page, request, query } = await open();
    t.after(() => page.close());
    await request(0, "status", connected);
    await request(1, "repos");
    await query.fill("https://github.com/flora/tea-shop");
    await query.press("Enter");
    assert.deepEqual(await page.evaluate("window.picks"), []);
    await request(1, "repos", listing);
    await page.getByText("Private", { exact: true }).first().waitFor();
    await query.press("Enter");
    assert.deepEqual(await page.evaluate("window.picks"), ["installed"]);
    await page.evaluate("window.show(null)");
    await page.getByText("Sign in to open your repos.").waitFor();
    assert.doesNotMatch(await page.locator("main").innerText(), /flora/);
  });

  await suite.test("the whole repository name and search hint are legible before Continue on a phone", async t => {
    const { page, query, request } = await open();
    t.after(() => page.close());
    // The full-screen modal uses 16px outer and 24px inner margins on either side.
    await page.locator("main").evaluate(el => { el.style.padding = "40px"; });
    await request(0, "status", connected);
    const longName = "flora-international-studios/spring-tea-catalog-with-personalized-gifts";
    await request(1, "repos", { repos: [listing.repos[0], { ...listing.repos[0], id: 2, fullName: longName }] });
    for (const repo of ["flora/tea-shop", longName]) {
      const row = page.getByText(repo, { exact: true });
      assert(await row.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight &&
        el.getBoundingClientRect().width >= 100), repo + " must be readable before choosing Continue");
    }
    assert(await query.evaluate(input => {
      const context = document.createElement("canvas").getContext("2d")!;
      const style = getComputedStyle(input);
      context.font = style.fontSize + " " + style.fontFamily;
      return context.measureText((input as HTMLInputElement).placeholder).width <= input.clientWidth;
    }), "the search hint must fit beside the account name");
  });

  await suite.test("a visible check follows the selected repository on a phone", async t => {
    const { page, request } = await open();
    t.after(() => page.close());
    await page.locator("main").evaluate(el => { el.style.padding = "40px"; });
    await request(0, "status", connected);
    await request(1, "repos", { repos: [listing.repos[0], { ...listing.repos[0], id: 2, fullName: "flora/order-page" }] });
    const list = page.getByRole("listitem").getByRole("button");
    const selected = page.getByRole("button", { pressed: true });
    await list.nth(1).waitFor();
    async function expectSelected(index: number) {
      assert.equal(await selected.count(), 1);
      assert.equal(await list.nth(index).getAttribute("aria-pressed"), "true");
      assert.equal(await list.locator("svg.lucide-check:visible").count(), 1, "Use a visible cue in addition to the background");
      assert(await selected.locator("svg.lucide-check").isVisible());
      assert(await page.evaluate("document.documentElement.scrollWidth <= 390"));
      assert.deepEqual(await page.evaluate("window.picks"), []);
    }
    await expectSelected(0);
    await list.nth(1).click();
    await expectSelected(1);
    await page.keyboard.press("ArrowUp");
    await expectSelected(0);
  });

  await suite.test("Enter in the unchanged search imports the same checked repository as Continue", async t => {
    const { page, query, request, button } = await open();
    t.after(() => page.close());
    await request(0, "status", connected);
    await request(1, "repos", listing);
    await query.fill("tea");
    const choices = page.getByRole("listitem").getByRole("button");
    await choices.nth(1).click();
    await query.click();
    const checked = page.getByRole("button", { pressed: true });
    assert(await checked.getByText("other/tea", { exact: true }).isVisible());
    assert(await checked.locator("svg.lucide-check").isVisible());
    assert.deepEqual(await page.evaluate("window.picks"), []);
    await query.press("Enter");
    await button("Continue").click();
    assert.deepEqual(await page.evaluate("window.pickedNames"), ["other/tea", "other/tea"]);
    assert.deepEqual(await page.evaluate("window.picks"), ["installed", "installed"]);
    await query.fill("");
    await query.press("Enter");
    await query.fill("tea-shop");
    await query.press("Enter");
    assert.deepEqual(await page.evaluate("window.pickedNames"), ["other/tea", "other/tea", "flora/tea-shop"]);
  });

  await suite.test("keyboard account selection, escape, phone width and one local search", async t => {
    const { page, query, request } = await open();
    t.after(() => page.close());
    await request(0, "status", connected);
    await request(1, "repos", listing);
    const account = page.getByRole("button", { name: /Switch GitHub account/ });
    await account.press("ArrowDown");
    assert.equal(await page.evaluate("document.activeElement?.getAttribute('role')"), "menuitemradio");
    await page.keyboard.press("Escape");
    assert(await account.evaluate(el => document.activeElement === el));
    await account.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert(await query.evaluate(el => document.activeElement === el));
    await query.fill("tea");
    assert.equal(await page.getByRole("listitem").count(), 1);
    const name = page.getByText("flora/tea-shop");
    assert(await name.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert(await page.evaluate("document.documentElement.scrollWidth <= 390"));
    await query.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate("window.picks"), ["installed"]);
    assert.equal(await page.evaluate("window.requests.length"), 2);
  });
});

/** Mount the Settings section and the canvas chip with their real connection and re-sync hooks.
 * The transport ignores abort, both before the headers arrive and during the JSON read. */
async function statusViews() {
  const fixtures: Record<string, string> = {
    "node:crypto": "export default {}",
    "convex/react": "export const useQuery = () => window.user, useConvex = () => null;",
    "@/convex/_generated/api": 'export const api = { users: { current: "current" } };',
    "@/hooks/use-studio-projects": "export const useStudioProjects = () => ({ projects: [window.project, ...window.others] });",
    "@/lib/canvas/canvas-context": "export const useCanvas = () => ({ state: {}, isHydrated: true });",
    "@/lib/repo/resync-project": `
      export const resyncActions = () => { throw Error("No canvas writes in this test"); };
      export async function resyncProject(project, { github, signal, onSaving, onWarnings }) {
        window.identity = [project.ownerId, project.convexProjectId, project.localId, project.createdAt];
        window.runs.push([project.id, project.linkedRepo.installationId ?? null, github?.connected, github?.configured]);
        if (window.holdSync) return new Promise((resolve, reject) => {
          window.pending.push({
            signal,
            saving(warning) {
              if (warning) onWarnings(Array.isArray(warning) ? warning : [warning], { treeTruncated: Array.isArray(warning) });
              onSaving?.();
            },
            finish: result => result === "error" ? reject(Error("No access")) : resolve(result),
          });
        });
        if (window.denied) throw Object.assign(Error("No access"), { action: "adjust_access" });
        return "applied";
      }
    `,
  };
  return (await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { GitHubConnectionSection } from "./app/(dashboard)/settings/GitHubConnectionSection";
      import { RepoSyncChip } from "./app/canvas-v1/components/RepoSyncChip";
      import { PlayAccess } from "./app/cloud/PlayAccess";
      const main = document.querySelector("main");
      const root = createRoot(main);
      window.requests = []; window.runs = []; window.popups = [];
      window.pending = []; window.others = [];
      window.fetch = (url, options = {}) => new Promise(resolve => window.requests.push({
        path: url.split("?")[0].split("/").pop(), signal: options.signal,
        report: url === "/api/feedback" ? JSON.parse(options.body) : undefined,
        reply: (body, status = 200, reference = "${trace}") => resolve(Response.json(body, {
          status, headers: { "Retry-After": "65", ...(reference ? { "x-studio-error-id": reference } : {}) },
        })),
        holdBody() {
          resolve({ ok: true, status: 200, json: () => new Promise(finish => { this.finish = finish; }) });
        },
      }));
      window.open = () => { const popup = { closed: false }; window.popups.push(popup); return popup; };
      window.show = (owner = "one", id = "tea", installed = true, overrides = {}) => {
        window.user = owner && { _id: owner };
        window.project = { id, name: "Tea", ownerId: owner, convexProjectId: "cloud-" + id,
          localId: "local", createdAt: "2025-03-01", ...overrides, linkedRepo: {
          source: "github", fullName: "shop/tea", defaultBranch: "main", installationId: installed ? 7 : undefined,
        } };
        flushSync(() => root.render(location.pathname === "/settings" ?
          <GitHubConnectionSection /> : location.pathname === "/play" ?
          <PlayAccess key={window.project.convexProjectId} slug={id} projectId={window.project.convexProjectId}
            name="Tea" repo={window.project.linkedRepo} /> : <RepoSyncChip project={window.project} />));
        return main.textContent;
      };
      window.show();
    `, resolveDir: process.cwd(), loader: "tsx" }, platform: "browser", jsx: "automatic", bundle: true, write: false,
    define: { "process.env.NEXT_PUBLIC_CONVEX_URL": '"https://db.invalid"', "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "test-status", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(fixtures, path) ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: fixtures[path] }));
    } }],
  })).outputFiles[0].text;
}

async function connectionFixture(suite: TestContext) {
  const code = await statusViews();
  const browser = await launchBrowser();
  suite.after(() => browser.close());
  const account = { ...connected, installations: [
    { installationId: 7, accountLogin: "garden", accountType: "User", repositorySelection: "selected" },
  ] };
  async function open(view: "settings" | "canvas" | "play") {
    const page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    await page.clock.install();
    await page.route("**/*", route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html", body: "<main></main>" }) : route.abort());
    await page.goto(origin + "/" + view);
    await page.addScriptTag({ content: code });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const sync = page.getByRole("button", { name: /^Re-sync / });
    const refresh = button("Refresh GitHub connection status");
    const alert = page.getByRole("alert");
    const request = async (index: number, path = "status", body?: object, status = 200, reference = trace) => {
      await page.waitForFunction("window.requests.length > " + index);
      assert.equal(await page.evaluate("window.requests[" + index + "].path"), path);
      if (body) await page.evaluate("window.requests[" + index + "].reply(" + JSON.stringify(body) + "," + status + "," +
        JSON.stringify(reference) + ")");
    };
    const runs = () => page.evaluate("window.runs");
    const completePopup = async (index: number) => {
      await request(index, "install", { authorizeUrl: "https://github.invalid" });
      await page.waitForFunction("window.popups.length === 1");
      await page.evaluate(() => window.postMessage({ type: "studio-os:github-auth", status: "connected" }, location.origin));
    };
    return { page, button, sync, refresh, alert, request, runs, completePopup };
  }

  return { open, account };
}

test("Settings and canvas GitHub status", async suite => {
  const { open, account } = await connectionFixture(suite);
  for (const view of ["settings", "canvas"] as const) {
    await suite.test(view + " announces one check and waits before re-sync", async t => {
      const { page, request, sync, refresh, runs } = await open(view);
      t.after(() => page.close());
      if (view === "canvas") await sync.click();
      await request(0);
      assert.match(await page.locator("main").innerText(), /Checking/);
      assert.match((await page.getByRole("status").allTextContents()).join(" "), /Checking/);
      if (view === "settings") assert(await refresh.isDisabled());
      assert(await sync.isDisabled());
      await sync.press("Enter");
      assert.deepEqual(await runs(), []);
      assert.equal(await page.evaluate("window.requests.length"), 1);
      await request(0, "status", account);
      if (view === "settings") await sync.click();
      await page.waitForFunction("window.runs.length > 0");
      assert.deepEqual(await runs(), [["tea", 7, true, true]]);
    });

    for (const stalled of ["headers", "body"]) await suite.test(view + " times out during " + stalled + " and ignores late data", async t => {
      const { page, request, sync, refresh, button, alert, runs } = await open(view);
      t.after(() => page.close());
      if (view === "canvas") await sync.click();
      await request(0);
      if (stalled === "body") {
        await page.evaluate("window.requests[0].holdBody()");
        await page.waitForFunction("!!window.requests[0].finish");
      }
      await page.clock.fastForward(21_000);
      assert(await page.evaluate("window.requests[0].signal?.aborted"));
      assert.match(await alert.innerText(), /try again/i);
      assert.deepEqual(await runs(), []);
      await (view === "settings" ? refresh : button("Try again")).click();
      await request(1, "status", disconnected);
      if (view === "settings") await button("Connect GitHub").waitFor();
      else await page.waitForFunction("window.runs.length === 1");
      if (stalled === "body") await page.evaluate("window.requests[0].finish(" + JSON.stringify(account) + ")");
      else await request(0, "status", account);
      await page.clock.runFor(100);
      assert.doesNotMatch(await page.locator("main").innerText(), /garden|Checking/);
      assert.equal(await alert.count(), 0);
      assert.deepEqual(await runs(), view === "settings" ? [] : [["tea", 7, false, true]]);
    });

    for (const status of [429, 401, 403, 502]) await suite.test(view + " gives safe recovery for status " + status, async t => {
      const { page, request, sync, alert, runs } = await open(view);
      t.after(() => page.close());
      if (view === "canvas") await sync.click();
      await request(0, "status", { error: privateText }, status);
      await page.waitForFunction("document.querySelector('[role=alert]') || window.runs.length");
      assert.deepEqual(await runs(), []);
      const message = await alert.innerText();
      assert.doesNotMatch(message, /PRIVATE/);
      assert.match(message, status === 401 ? /sign in/i : status === 403 ? /reconnect your personal GitHub account/i :
        status === 429 ? /try again in 2 minutes/i : /try again/i);
      if (status === 401) assert.equal(await alert.getByRole("link", { name: "Sign in" }).getAttribute("href"),
        view === "settings" ? "/auth/login?next=/settings" : "/auth/login?next=%2Fcanvas%3Fproject%3Dtea");
      if (status === 403) assert(await page.getByRole("button", { name: /GitHub access|Connect GitHub/i }).isVisible());
    });

    await suite.test(view + " discards a pending check when another owner takes over", async t => {
      const { page, request, sync, runs } = await open(view);
      t.after(() => page.close());
      if (view === "canvas") await sync.click();
      await request(0);
      await page.evaluate('window.show("two")');
      await request(0, "status", account);
      await page.clock.runFor(100);
      assert(await page.evaluate("window.requests[0].signal?.aborted"));
      assert.doesNotMatch(await page.locator("main").innerText(), /garden/);
      assert.deepEqual(await runs(), []);
    });
  }

  await suite.test("Settings preserves the project identity through a re-sync", async t => {
    const { page, request, sync } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    await sync.click();
    await page.waitForFunction("window.runs.length > 0");
    assert.deepEqual(await page.evaluate("window.identity"), ["one", "cloud-tea", "local", "2025-03-01"]);
  });

  await suite.test("manual Refresh clears old access, stops on a stalled body and can recover", async t => {
    const { page, request, alert, refresh, sync } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    await refresh.click();
    await request(1);
    await page.evaluate("window.requests[1].holdBody()");
    await page.waitForFunction("!!window.requests[1].finish");
    assert.doesNotMatch(await page.locator("main").innerText(), /garden|Disconnect/);
    await page.clock.fastForward(21_000);
    assert(await page.evaluate("window.requests[1].signal?.aborted"));
    assert.match(await alert.innerText(), /try again/i);
    assert(await sync.isDisabled());
    await refresh.click();
    await request(2, "status", { configured: false, connected: false });
    await page.getByText(/Public GitHub URL import/).waitFor();
    assert(await sync.isEnabled());
  });

  await suite.test("Settings clears previous accounts immediately and after a failed read", async t => {
    const { page, request, alert } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    const first = await page.evaluate<string>('window.show("two")');
    await request(1, "status", { error: privateText }, 502);
    await alert.waitFor();
    assert.doesNotMatch(first + await page.locator("main").innerText(), /garden|Disconnect|Manage Repos|PRIVATE/);
    await page.evaluate("window.show(null)");
    await page.getByRole("link", { name: "Sign in to connect GitHub" }).waitFor();
    assert.equal(await page.evaluate("window.requests.length"), 2);
  });

  await suite.test("Settings shows paused accounts and rechecks after managing access", async t => {
    const { page, request, button, completePopup, refresh } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", { ...disconnected, installations: [
      { installationId: 8, accountLogin: "team", accountType: "Organization", repositorySelection: "all",
        blockedReason: "Organization repos are off for now. Studio OS can't yet check which ones you're allowed to see." },
    ] });
    await page.getByText("Organization · paused").waitFor();
    await page.getByText(/Organization repos are off/).waitFor();
    await button("Reconnect / Manage Repos").click();
    await completePopup(1);
    await request(2, "status", account);
    await page.getByText("@garden").waitFor();
    assert.doesNotMatch(await page.locator("main").innerText(), /@team/);
    await button("Disconnect").click();
    await request(3, "disconnect", { error: privateText }, 502);
    assert.doesNotMatch(await page.getByRole("alert").innerText(), /PRIVATE/);
    assert.equal(await button("Disconnect").count(), 0);
    await refresh.click();
    await request(4, "status", account);
    await page.getByText("@garden").waitFor();
    await button("Disconnect").click();
    await request(5, "disconnect", { ok: true });
    await request(6, "status", disconnected);
    await button("Connect GitHub").waitFor();
    assert.doesNotMatch(await page.locator("main").innerText(), /garden/);
  });

  await suite.test("a different project cannot inherit an old canvas check", async t => {
    const { page, request, sync, runs } = await open("canvas");
    t.after(() => page.close());
    await sync.click();
    await request(0);
    await page.evaluate('window.show("one", "coffee", false)');
    await request(0, "status", account);
    await page.clock.runFor(100);
    assert.deepEqual(await runs(), []);
    await sync.click();
    await request(1, "status", { configured: false, connected: false });
    await page.waitForFunction("window.runs.length === 1");
    assert.deepEqual(await runs(), [["coffee", null, false, false]]);
  });

  for (const field of ["convexProjectId", "localId", "createdAt"]) await suite.test("replacing " + field + " cancels the canvas check", async t => {
    const { page, request, sync, runs } = await open("canvas");
    t.after(() => page.close());
    const original = field === "convexProjectId" ? {} : { convexProjectId: null };
    const changed = { ...original, [field]: field === "createdAt" ? "2025-03-02" : "another" };
    const show = (fields: object) => page.evaluate('window.show("one", "tea", true, ' + JSON.stringify(fields) + ')');
    await show(original);
    await sync.click();
    await request(0);
    await show(changed);
    await request(0, "status", account);
    await page.clock.runFor(100);
    assert.deepEqual(await runs(), []);
    assert(await page.evaluate("window.requests[0].signal?.aborted"));
  });

  for (const changed of [true, false]) await suite.test("canvas only resumes after a connected popup result, connected=" + changed, async t => {
    const { page, request, sync, button, completePopup, runs } = await open("canvas");
    t.after(() => page.close());
    await page.evaluate("window.denied = true");
    await sync.click();
    await request(0, "status", disconnected);
    await button("Adjust GitHub access").click();
    await page.evaluate("window.denied = false");
    await completePopup(1);
    await request(2, "status", changed ? account : disconnected);
    if (changed) await page.waitForFunction("window.runs.length === 2");
    await page.clock.runFor(100);
    assert.deepEqual(await runs(), changed ? [["tea", 7, false, true], ["tea", 7, true, true]] : [["tea", 7, false, true]]);
  });
});

test("GitHub Settings explains all read permissions before connecting", async t => {
  const { open } = await connectionFixture(t);
  const { page, request, button } = await open("settings");
  await request(0, "status", disconnected);
  await button("Connect GitHub").waitFor();
  const text = await page.locator("main").innerText();
  assert.match(text, /read-only/i);
  assert.match(text, /files.*project details.*website/i);
  assert.match(text, /never.*(changes|writes)/i);
  assert.doesNotMatch(text, /tokens|Tailwind|CSS variables|routes|catalogs|metadata: read/i);
  const scopes = page.locator("details").filter({ hasText: "GitHub permissions" });
  await scopes.locator("summary").click();
  for (const permission of ["contents", "metadata", "deployments"]) {
    assert((await scopes.innerText()).includes(permission + ": read"));
  }
  assert.equal(await page.evaluate("window.requests.length"), 1);
});

test("GitHub Settings feedback names the screen and contains only the error category and trace", async suite => {
  const { open, account } = await connectionFixture(suite);
  for (const step of ["status", "disconnect"]) await suite.test(step, async t => {
    const { page, button, request, alert } = await open("settings");
    t.after(() => page.close());
    if (step === "disconnect") {
      await request(0, "status", account);
      await button("Disconnect").click();
    }
    const index = step === "status" ? 0 : 1;
    await request(index, step, { error: privateText }, 502);
    await alert.waitFor();
    assert(await button("Send feedback").isVisible(), "A failed GitHub action needs a way to include its reference");
    await button("Send feedback").click();
    const dialog = page.getByRole("dialog");
    assert.match(await dialog.innerText(), /GitHub settings/);
    assert.doesNotMatch(await dialog.innerText(), /garden|PRIVATE|shop\/tea/);
    await button("Send report").click();
    await request(index + 1, "feedback", { id: trace.slice(4) });
    assert.deepEqual(await page.evaluate("window.requests.at(-1).report"), {
      screen: "settings", error: "unavailable", reason: "failed", trace,
    });
    await button("Done").click();
  });
});

test("GitHub Settings uses the latest connection error and reference", async suite => {
  const { open, account } = await connectionFixture(suite);
  const installTrace = "err_22222222-1234-4123-9123-222222222222";
  async function reconnect(t: TestContext) {
    const view = await open("settings");
    const { page, alert, request, button } = view;
    t.after(() => page.close());
    await request(0, "status", { error: privateText }, 403);
    assert.match(await alert.innerText(), /reconnect your personal GitHub account/i);
    await button("Connect GitHub").click();
    await request(1, "install");
    return view;
  }

  await suite.test("a rate limit replaces the previous access alert and clears after Refresh", async t => {
    const { page, alert, request, button, refresh } = await reconnect(t);
    await request(1, "install", { error: privateText }, 429, installTrace);
    await button("Connect GitHub").waitFor();
    assert.match(await alert.innerText(), /try again in 2 minutes/i);
    assert.doesNotMatch(await page.locator("main").innerText(), /PRIVATE|reconnect your personal/i);
    await refresh.click();
    await request(2, "status", account);
    await page.getByText("@garden").waitFor();
    assert.equal(await alert.count(), 0);
    assert.equal(await button("Send feedback").count(), 0);
  });

  await suite.test("an expired session replaces the old access alert with a sign-in link", async t => {
    const { alert, request, button } = await reconnect(t);
    await request(1, "install", { error: privateText }, 401, installTrace);
    await button("Connect GitHub").waitFor();
    assert.match(await alert.innerText(), /sign in/i);
    assert.doesNotMatch(await alert.innerText(), /PRIVATE|reconnect your personal/i);
    assert.equal(await alert.getByRole("link", { name: "Sign in" }).getAttribute("href"), "/auth/login?next=/settings");
  });

  const failures = [
    { name: "a request limit with a reference", reference: installTrace, expected: { error: "limit", trace: installTrace } },
    { name: "a request limit without a reference", reference: "", expected: { error: "limit" } },
    { name: "a timeout followed by a late response", timeout: true, reference: installTrace, expected: { error: "problem" } },
  ];
  for (const failure of failures) await suite.test("feedback reflects " + failure.name, async t => {
    const { page, request, button } = await reconnect(t);
    if (failure.timeout) await page.clock.fastForward(21_000);
    await request(1, "install", { error: privateText }, 429, failure.reference);
    await button("Connect GitHub").waitFor();
    await button("Send feedback").click();
    const dialog = page.getByRole("dialog");
    assert.doesNotMatch(await dialog.innerText(), /PRIVATE|garden|shop\/tea/);
    await button("Send report").click();
    await request(2, "feedback", { id: trace.slice(4) });
    assert.deepEqual(await page.evaluate("window.requests.at(-1).report"), {
      screen: "settings", reason: "failed", ...failure.expected,
    });
    await button("Done").click();
  });

  await suite.test("a fresh status check supersedes an earlier connection error", async t => {
    const { page, request, button, alert, refresh } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", disconnected);
    await button("Connect GitHub").click();
    await request(1, "install", { error: privateText }, 429, installTrace);
    assert.match(await alert.innerText(), /try again in 2 minutes/i);
    await refresh.click();
    await request(2, "status", { error: privateText }, 401);
    await alert.getByRole("link", { name: "Sign in" }).waitFor();
    assert.doesNotMatch(await alert.innerText(), /PRIVATE|request limit/i);
    await refresh.click();
    await request(3, "status", account);
    await page.getByText("@garden").waitFor();
    assert.equal(await alert.count(), 0);
    assert.equal(await button("Send feedback").count(), 0);
  });
});

test("Disconnect errors require a fresh connection check", async suite => {
  const { open, account } = await connectionFixture(suite);
  for (const code of [502, 401, 429]) await suite.test("Disconnect returns " + code, async t => {
    const { page, button, request, refresh, alert, sync } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    await button("Disconnect").click();
    await request(1, "disconnect", { error: privateText }, code);
    const message = await alert.innerText();
    assert.doesNotMatch(message, /PRIVATE/);
    assert.match(message, code === 401 ? /sign in/i : code === 429 ? /try again in 2 minutes/i : /couldn’t confirm.*refresh/i);
    if (code === 401) assert.equal(await alert.getByRole("link", { name: "Sign in" }).getAttribute("href"),
      "/auth/login?next=/settings");
    assert.doesNotMatch(await page.locator("main").innerText(), /garden|Connected|Manage Repos|Disconnecting/);
    assert.equal(await page.locator("main [class*=emerald]").count(), 0, "No green connection indicators until checked");
    assert.equal(await button("Disconnect").count(), 0);
    assert(await sync.isDisabled());
    assert(await refresh.isEnabled());
    await refresh.click();
    await request(2, "status");
    assert.equal(await button("Disconnect").count(), 0);
    await request(2, "status", disconnected);
    await button("Connect GitHub").waitFor();
    assert.equal(await alert.count(), 0);
    assert.deepEqual(await page.evaluate("window.requests.map(r => r.path)"), ["status", "disconnect", "status"]);
  });
});

test("Disconnect ends on time and keeps a late response out of another account", async suite => {
  const { open, account } = await connectionFixture(suite);
  for (const stage of ["stalled", "signed out"]) await suite.test(stage, async t => {
    const { page, button, request, refresh, alert, sync } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", account);
    await button("Disconnect").click();
    await request(1, "disconnect");
    assert(await sync.isDisabled());
    assert(await refresh.isDisabled());
    if (stage === "signed out") {
      await page.evaluate('window.show("second")');
      await request(2, "status", disconnected);
    } else {
      await page.clock.fastForward(21_000);
      assert(await refresh.isEnabled(), "A lost reply cannot block a fresh GitHub check");
      assert.match(await alert.innerText(), /couldn’t confirm.*refresh/i);
      assert.doesNotMatch(await page.locator("main").innerText(), /garden|Disconnecting|Connected/);
      assert(await sync.isDisabled(), "First confirm which GitHub account is connected");
      await refresh.click();
      await request(2, "status", disconnected);
    }
    assert(await page.evaluate("window.requests[1].signal?.aborted"));
    await button("Connect GitHub").waitFor();
    await page.evaluate("window.requests[1].reply({ ok: true })");
    await page.clock.runFor(250);
    assert.equal(await page.evaluate("window.requests.length"), 3, "The late response must not start another lookup");
    assert.equal(await alert.count(), 0);
    assert.doesNotMatch(await page.locator("main").innerText(), /garden|Disconnecting/);
  });
});

test("Re-sync after a project replacement", async suite => {
  const { open, account } = await connectionFixture(suite);
  const replacements = [
    { field: "convexProjectId", before: {}, after: { convexProjectId: "another" } },
    { field: "localId", before: { convexProjectId: null }, after: { convexProjectId: null, localId: "another" } },
    { field: "createdAt", before: { convexProjectId: null, localId: null },
      after: { convexProjectId: null, localId: null, createdAt: "2025-03-02" } },
  ];
  for (const { field, before, after } of replacements) for (const failed of [true, false]) {
    await suite.test("Settings replacement " + field + " never inherits " + (failed ? "an error" : "a success"), async t => {
      const { page, request, sync, alert } = await open("settings");
      t.after(() => page.close());
      const show = (fields: object) => page.evaluate('window.show("one", "tea", true, ' + JSON.stringify(fields) + ')');
      await show(before);
      await request(0, "status", account);
      await page.getByText("@garden").waitFor();
      await page.evaluate("window.denied = " + failed);
      await sync.click();
      await (failed ? alert : page.getByText(/synced just now/).first()).waitFor();
      await show(before);
      const row = page.getByRole("listitem");
      assert.match(await row.innerText(), failed ? /try again/i : /synced just now/);
      await show(after);
      assert.match(await row.innerText(), /not synced yet/);
      assert.equal(await alert.count(), 0);
      assert(await sync.isEnabled());
    });
  }

  for (const late of ["applied", "error", "aborted"]) await suite.test("late " + late + " cannot block or change a replacement", async t => {
    const { page, request, sync, alert } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    await page.evaluate("window.holdSync = true");
    await sync.click();
    await page.waitForFunction("window.pending.length === 1");
    await page.evaluate('window.show("one", "tea", true, { convexProjectId: "replacement" })');
    assert.match(await page.getByRole("listitem").innerText(), /not synced yet/);
    assert(await sync.isEnabled());
    await sync.click();
    await page.waitForFunction("window.pending.length === 2");
    assert(await page.evaluate("window.pending[0].signal.aborted"));
    await page.evaluate('window.pending[1].finish("' + (late === "applied" ? "error" : "applied") + '")');
    await (late === "applied" ? alert : page.getByText(/synced just now/).first()).waitFor();
    const before = await page.getByRole("listitem").innerText();
    await page.evaluate('window.pending[0].finish("' + late + '")');
    await page.clock.runFor(100);
    assert.equal(await page.getByRole("listitem").innerText(), before);
  });

  await suite.test("a new account can re-sync while a previous account is still waiting", async t => {
    const { page, request, sync, alert } = await open("settings");
    t.after(() => page.close());
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    await page.evaluate("window.holdSync = true");
    await sync.click();
    await page.waitForFunction("window.pending.length === 1");
    await page.evaluate('window.show("two")');
    await request(1, "status", disconnected);
    await sync.click();
    await page.waitForFunction("window.pending.length === 2");
    assert(await page.evaluate("window.pending[0].signal.aborted"));
    await page.evaluate('window.pending[0].finish("error")');
    await page.clock.runFor(100);
    assert.equal(await alert.count(), 0);
    assert.match(await page.getByRole("listitem").innerText(), /Re-syncing/);
    await page.evaluate('window.pending[1].finish("applied")');
    await page.getByText(/synced just now/).first().waitFor();
  });

  await suite.test("unrelated projects still re-sync one at a time", async t => {
    const { page, request, runs } = await open("settings");
    t.after(() => page.close());
    await page.evaluate(`window.holdSync = true;
      window.others = [{...window.project, id: "coffee", name: "Coffee", convexProjectId: "other"}];
      window.show();`);
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    await page.getByRole("button", { name: /^Re-sync Tea/ }).click();
    await page.waitForFunction("window.pending.length === 1");
    await page.getByRole("button", { name: /^Re-sync Coffee/ }).click();
    await page.clock.runFor(100);
    assert.deepEqual(await runs(), [["tea", 7, true, true]]);
    await page.evaluate('window.pending[0].finish("applied")');
    await page.waitForFunction("window.pending.length === 2");
    assert.deepEqual(await runs(), [["tea", 7, true, true], ["coffee", 7, true, true]]);
    await page.evaluate('window.pending[1].finish("applied")');
  });
});

const personal = { repos: [
  { fullName: "shop/tea", accountLogin: "shop", defaultBranch: "main", installationId: 7, id: 21 },
] };

test("Re-sync pending saves and warnings", async suite => {
  const { open, account } = await connectionFixture(suite);
  for (const view of ["settings", "canvas", "play"] as const) for (const outcome of ["applied", "error"]) {
    await suite.test(view + " keeps one pending save and shows its late " + outcome, async t => {
      const { page, request, sync, alert, button, runs } = await open(view);
      t.after(() => page.close());
      await page.evaluate("window.holdSync = true");
      if (view === "play") {
        await request(0, "repos", personal);
        await button("Re-sync & open Play").click();
        await request(1, "repos", personal);
      } else {
        if (view === "canvas") await sync.click();
        await request(0, "status", account);
        if (view === "settings") await sync.click();
      }
      await page.waitForFunction("window.pending.length === 1");
      const check = button("Check save");
      await page.clock.fastForward(31_000);
      assert.equal(await check.count(), 0, "Capturing pages is not a pending save");
      await page.evaluate("window.pending[0].saving()");
      await page.clock.fastForward(28_000);
      assert.equal(await check.count(), 0, "Give the save time to finish");
      await page.clock.fastForward(3_000);
      const text = await page.locator("body").innerText();
      assert.match(text, /hasn’t confirmed the save/i);
      assert.doesNotMatch(text, /synced just now|Re-syncing…|failed/i);
      await check.click();
      assert.match(await page.locator("body").innerText(), /still waiting for the save/i);
      await check.click();
      assert.deepEqual(await runs(), [["tea", 7, true, true]]);
      assert.equal(await page.evaluate("window.requests.length"), view === "play" ? 2 : 1);
      assert.equal(await page.evaluate("window.pending[0].signal.aborted"), false);
      await page.evaluate('window.pending[0].finish("' + outcome + '")');
      if (view === "play") await page.getByText(outcome === "error" ? /try again/i : /Check access in Settings/i).waitFor();
      else if (outcome === "error") assert.match(await alert.innerText(), /try again/i);
      else await page.getByText(/synced just now/i).first().waitFor();
      assert.equal(await check.count(), 0);
      assert.doesNotMatch(await page.locator("body").innerText(), /waiting for the save|hasn’t confirmed/i);
    });
  }

  await suite.test("the next project can capture pages while another save waits", async t => {
    const { page, request, runs } = await open("settings");
    t.after(() => page.close());
    await page.evaluate(`window.holdSync = true;
      window.others = [{...window.project, id: "coffee", name: "Coffee", convexProjectId: "other"}];
      window.show();`);
    await request(0, "status", account);
    await page.getByText("@garden").waitFor();
    await page.getByRole("button", { name: /^Re-sync Tea/ }).click();
    await page.waitForFunction("window.pending.length === 1");
    await page.getByRole("button", { name: /^Re-sync Coffee/ }).click();
    await page.clock.runFor(100);
    assert.deepEqual(await runs(), [["tea", 7, true, true]]);
    await page.evaluate("window.pending[0].saving()");
    await page.clock.runFor(100);
    assert.deepEqual(await runs(), [["tea", 7, true, true], ["coffee", 7, true, true]]);
    await page.evaluate('window.pending[1].finish("applied")');
    await page.clock.fastForward(31_000);
    const rows = page.getByRole("listitem");
    assert.match(await rows.nth(1).innerText(), /synced just now/);
    assert.match(await rows.first().innerText(), /hasn’t confirmed the save/i);
    await page.evaluate('window.pending[0].finish("error")');
    await rows.first().getByRole("alert").waitFor();
    assert.match(await rows.nth(1).innerText(), /synced just now/);
  });

  await suite.test("Settings explains a missing picture even when the project synced", async t => {
    const { page, request, sync } = await open("settings");
    t.after(() => page.close());
    await page.evaluate("window.holdSync = true");
    await request(0, "status", account);
    await sync.click();
    await page.waitForFunction("window.pending.length === 1");
    const warning = "The project synced, but Studio couldn’t refresh the page picture.";
    await page.evaluate('window.pending[0].saving(' + JSON.stringify(warning) + '); window.pending[0].finish("applied")');
    await page.getByText(/synced just now/i).first().waitFor();
    const row = page.getByRole("listitem");
    assert((await row.innerText()).includes(warning));
    await page.clock.fastForward(31_000);
    assert.doesNotMatch(await row.innerText(), /hasn’t confirmed the save/i);
    await page.evaluate('window.show("one", "tea", true, { convexProjectId: "replacement" })');
    assert(!(await row.innerText()).includes(warning));
  });
});

test("Combined Re-sync warnings stay visible", async suite => {
  const { open, account } = await connectionFixture(suite);
  for (const view of ["settings", "canvas"] as const) await suite.test(view, async t => {
    const { page, request, sync } = await open(view);
    t.after(() => page.close());
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate("window.holdSync = true");
    if (view === "canvas") await sync.click();
    await request(0, "status", account);
    if (view === "settings") await sync.click();
    await page.waitForFunction("window.pending.length === 1");
    const warnings = ["Studio saved 1 of 2 page pictures.", "/orders needs sign-in.", "Some pages may be missing."];
    await page.evaluate('window.pending[0].saving(' + JSON.stringify(warnings) + '); window.pending[0].finish("applied")');
    await page.getByText(/Studio saved 1 of 2/).first().waitFor();
    const text = await page.locator("main").innerText();
    for (const warning of warnings) assert(text.includes(warning), view + " omitted " + warning);
  });
});

test("Play access checks", async suite => {
  const { open } = await connectionFixture(suite);
  for (const step of ["repos", "status"]) for (const stalled of ["headers", "body"]) {
    await suite.test(step + " stalls during " + stalled + " after the owner asks to re-sync", async t => {
      const { page, button, request, runs } = await open("play");
      t.after(() => page.close());
      await request(0, "repos", personal);
      const start = button("Re-sync & open Play");
      await start.click();
      await request(1, "repos");
      const index = step === "repos" ? 1 : 2;
      if (step === "status") {
        await page.clock.fastForward(12_000);
        await request(1, "repos", { repos: [] });
        await request(2, "status");
      }
      if (stalled === "body") {
        await page.evaluate("window.requests[" + index + "].holdBody()");
        await page.waitForFunction("!!window.requests[" + index + "].finish");
      }
      await page.clock.fastForward(step === "status" ? 9_000 : 21_000);
      assert(await page.evaluate("window.requests[" + index + "].signal.aborted"));
      assert.match(await page.getByRole("status").innerText(), /check GitHub access/i);
      assert.deepEqual(await runs(), []);
      await button("Try again").click();
      await request(index + 1, "repos", personal);
      await start.waitFor();
      // The old answer could start a re-sync or replace the healthy grant with a fork prompt.
      const late = step === "repos" ? personal : { installations: [{ accountLogin: "shop", accountType: "Organization" }] };
      if (stalled === "body") await page.evaluate("window.requests[" + index + "].finish(" + JSON.stringify(late) + ")");
      else await request(index, step, late);
      await page.clock.runFor(100);
      assert(await start.isEnabled());
      assert.deepEqual(await runs(), []);
      await start.click();
      await request(index + 2, "repos", personal);
      await page.waitForFunction("window.runs.length === 1");
      assert.deepEqual(await runs(), [["tea", 7, true, true]]);
    });
  }

  await suite.test("a late unavailable response cannot replace a successful retry", async t => {
    const { page, button, request, runs } = await open("play");
    t.after(() => page.close());
    await request(0, "repos");
    await page.clock.fastForward(21_000);
    assert(await page.evaluate("window.requests[0].signal.aborted"));
    await button("Try again").click();
    await request(1, "repos", personal);
    await button("Re-sync & open Play").waitFor();
    await request(0, "repos", { error: privateText }, 501);
    await page.clock.runFor(100);
    assert(await button("Re-sync & open Play").isVisible());
    assert.doesNotMatch(await page.locator("body").innerText(), /unavailable|PRIVATE/);
    assert.deepEqual(await runs(), []);
  });

  await suite.test("an organization cannot grant Play access through a different account", async t => {
    const { page, request, runs } = await open("play");
    t.after(() => page.close());
    await request(0, "repos", { repos: [{ ...personal.repos[0], accountLogin: "other" }] });
    await request(1, "status", { installations: [{ accountLogin: "shop", accountType: "Organization" }] });
    await page.getByRole("heading", { name: "Play with your own copy" }).waitFor();
    assert.equal(await page.getByRole("button").count(), 0);
    assert.deepEqual(await runs(), []);
  });
});
