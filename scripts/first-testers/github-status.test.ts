/** The real import routes and picker, with only the accounts and transports replaced. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { build } from "esbuild";
import { NextRequest } from "next/server";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { GET as status } from "../../app/api/integrations/github/status/route";
import { GET as repos } from "../../app/api/integrations/github/repos/route";
import { tracePattern } from "../../lib/feedback";
import { launchBrowser } from "../editor/browser";

const origin = "https://studio.invalid";
const trace = "err_11111111-1234-4123-9123-111111111111";
const privateText = "PRIVATE source, token and address";

test("both GitHub endpoints trace rejected requests and never return provider errors", async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, NEXT_PUBLIC_CONVEX_URL: "https://db.invalid", CONVEX_INTERNAL_API_SECRET: "test",
    STUDIO_OS_DEV_AUTH_BYPASS: "false", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "unused",
    GITHUB_APP_SLUG: "fixture", GITHUB_CLIENT_ID: "unused", GITHUB_CLIENT_SECRET: "unused" };
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => lines.push(line));
  let limit = true;
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const { path } = JSON.parse(String(init.body));
    const ok = (value: object) => Response.json({ status: "success", value });
    if (path === "users:current") return ok({ _id: "test-user" });
    if (path === "providerSecurity:consumeServerRoute") return ok({ allowed: !limit, retryAfterMs: 65000, remaining: 0 });
    if (path === "githubRepos:listInstallations") throw Error(privateText);
    assert.fail("Unexpected service");
  });
  for (const get of [status, repos]) for (limit of [true, false]) {
    const response = await get(new NextRequest(origin, { headers: { authorization: "Bearer fixture" } }));
    assert.equal(response.status, limit ? 429 : 502);
    if (limit) assert.equal(response.headers.get("retry-after"), "65");
    const id = response.headers.get("x-studio-error-id")!;
    assert.match(id ?? "", tracePattern);
    assert.deepEqual(JSON.parse(lines.pop()!), { event: "studio_error", screen: "import", status: response.status, trace: id });
    assert.doesNotMatch(await response.text(), /PRIVATE|Too many requests/);
  }
  assert.deepEqual(lines, []);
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
      window.requests = []; window.picks = []; window.popups = [];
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
        root.render(<RepoPicker onPick={target => window.picks.push(target.kind)}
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
