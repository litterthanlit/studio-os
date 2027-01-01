/** Production Owner, request transport and canvas bridge. The provider and
 * the editor can be stalled independently. No project or remote service. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import type { Frame } from "playwright";
import { launchBrowser } from "./browser";

async function bundle() {
  const mocks: Record<string, string> = {
    "next/navigation": "export const useSearchParams = () => new URLSearchParams(location.search)",
    "@/convex/_generated/api": "export const api = { users: { current: 'users:current' } }",
    "convex/react": `
      export const useConvex = () => ({ url: location.origin });
      export const useConvexAuth = () => ({ isAuthenticated: true, isLoading: window.start === "loading" });
      export const useQueries = () => ({ user: window.start === "lookup" ? undefined :
        window.start === "error" ? new Error("private diagnostic") : { _id: "owner" } });`,
    "@convex-dev/auth/react": `
      export const useAuthToken = () => window.token;
      export const useConvexAuth = () => ({ fetchAccessToken: () => new Promise(resolve => {
        window.releaseRefresh = resolve;
        document.body.dataset.refresh = "started";
      }) });`,
    "convex/browser": `
      export class ConvexHttpClient {
        constructor(url, options) { this.token = options.auth; }
        query() {
          if (window.stall) return new Promise(resolve => {
            window.releaseLookup = (id = "visitor") => resolve({ _id: id });
            document.body.dataset.lookup = "started";
          });
          return Promise.resolve({ _id: window.account ?? (this.token === "visitor" ? "visitor" : "owner") });
        }
      }`,
    "./Workshop": `
      import { useEffect } from "react";
      export const Status = ({ alert, children }) => <main role={alert ? "alert" : "status"}>{children}</main>;
      export function Workshop({ ownerId, post, onOpened, checking, notice }) {
        useEffect(() => { onOpened(); }, [onOpened]);
        window.inspectUsage = () => {
          document.body.dataset.usage = "waiting";
          const request = new AbortController();
          window.cancelUsage = () => request.abort();
          post({ action: "reach", parts: ["heading"] }, request.signal).then(
            () => document.body.dataset.usage = "ready",
            () => document.body.dataset.usage = "blocked"
          );
        };
        window.save = () => {
          document.body.dataset.save = "saving";
          const controller = new AbortController();
          window.cancel = () => controller.abort();
          post({ action: "sync", steps: [{ path: ["edits"] }] }, controller.signal).then(
            () => document.body.dataset.save = "saved",
            error => document.body.dataset.save = controller.signal.aborted ? "cancelled" : error.message
          );
        };
        return <section data-owner={ownerId} data-notice={notice}>
          <input aria-label="Draft" />
          {checking && <span>Checking your account…</span>}
        </section>;
      }`,
  };
  const result = await build({
    stdin: { contents: `
      import { flushSync } from "react-dom";
      import { createRoot } from "react-dom/client";
      import { Owner } from "./app/cloud/editor/Owner";
      import { CanvasBridge } from "./app/cloud/editor/CanvasBridge";
      window.token = "initial";
      window.posts = [];
      window.fetch = async (url, init) => {
        if (url !== "/api/cloud/editor") throw new Error("Unexpected request");
        window.posts.push(init.headers.Authorization);
        return window.expired ? Response.json({}, { status: 401 }) : Response.json({ revision: 2 });
      };
      const root = createRoot(document.querySelector("#app"));
      window.update = patch => {
        Object.assign(window, patch);
        // A renewal changes nothing on screen, so a test has nothing to wait for.
        flushSync(() => root.render(<><CanvasBridge /><Owner query={location.search.slice(1)} /></>));
      };
      window.update({});
    `, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, platform: "browser", jsx: "automatic", minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "account-provider", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => {
        if (Object.hasOwn(mocks, path)) return { path, namespace: "fixture" };
      });
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) =>
        ({ contents: mocks[path], loader: "tsx", resolveDir: process.cwd() }));
    } }],
  });
  return result.outputFiles[0].text;
}

const origin = "https://studio.invalid";
const editor = "/cloud/editor?projectId=project&canvas=my-canvas&item=one";
const draft = (frame: Frame) => frame.getByRole("textbox", { name: "Draft" });
const login = (account: string, session: string) =>
  ["e30", Buffer.from(JSON.stringify({ sub: account + "|" + session })).toString("base64url"), "signature"].join(".");
const posts = (frame: Frame) => frame.evaluate<string[]>("window.posts");

test("owner account checks", async suite => {
  const script = await bundle();
  const browser = await launchBrowser();
  suite.after(() => browser.close());
  async function open(start = "ready") {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(3_000);
    await page.clock.install();
    let mode = start;
    await page.route("**/*", route => {
      const address = route.request().url();
      if (address === origin + "/owner.js") return route.fulfill({ contentType: "text/javascript", body: script });
      if (address === origin + "/canvas") return route.fulfill({ contentType: "text/html",
        body: `<style>body{margin:0}iframe{border:0;width:100%;height:100vh}</style>
          <script>onmessage=e=>document.body.dataset.returned=e.data</script><iframe name="editor" src="${editor}"></iframe>` });
      if (address !== origin + editor) return route.abort();
      return route.fulfill({ contentType: "text/html", body:
        `<div id="app"></div><script>window.start=${JSON.stringify(mode)}</script><script src="/owner.js"></script>` });
    });
    await page.goto(origin + "/canvas");
    const frame = page.frame({ name: "editor" })!;
    if (start === "ready") await draft(frame).fill("Work in progress");
    return { page, frame, retry: () => { mode = "ready"; } };
  }

  for (const mode of ["loading", "lookup", "error"]) await suite.test("initial " + mode + " offers retry and Back", async t => {
    const { page, frame, retry } = await open(mode);
    t.after(() => page.close());
    await frame.locator("main").waitFor();
    await page.clock.fastForward(30_000);
    const alert = frame.getByRole("alert");
    await alert.waitFor();
    assert.doesNotMatch(await alert.innerText(), /private diagnostic/i);
    assert.deepEqual(await posts(frame), []);
    await alert.getByRole("link", { name: "Back to canvas" }).click();
    await page.locator('body[data-returned="studio:back"]').waitFor();
    retry();
    await alert.getByRole("button", { name: "Try again" }).click();
    await draft(frame).waitFor();
  });

  await suite.test("replacement login times out privately, then retries without dropping the editor", async t => {
    const { page, frame } = await open();
    t.after(() => page.close());
    const field = (await draft(frame).elementHandle())!;
    await frame.evaluate('window.update({ token: "replacement", stall: true })');
    await frame.locator("body[data-lookup]").waitFor();
    await page.clock.fastForward(30_000);
    const retry = frame.getByRole("button", { name: "Try again" });
    await retry.waitFor();
    assert(!await field.isVisible());
    await frame.evaluate("window.save()");
    assert.deepEqual(await posts(frame), [], "No draft under an unchecked login");
    await frame.evaluate("window.stall = false");
    await retry.click();
    await draft(frame).waitFor();
    await frame.evaluate("window.releaseLookup()");
    await frame.evaluate("window.save()");
    await frame.locator('body[data-save="saved"]').waitFor();
    assert.deepEqual(await posts(frame), ["Bearer replacement"]);
    assert.equal(await field.inputValue(), "Work in progress");
    assert.equal(await frame.locator("section").getAttribute("data-notice"), null);
  });

  await suite.test("a renewed login never interrupts its own account", async t => {
    const { page, frame } = await open();
    t.after(() => page.close());
    const renewed = login("owner", "renewed");
    await draft(frame).press("End");
    await frame.evaluate(`window.update({ token: "${renewed}", stall: true })`);
    await page.keyboard.type(", and more");
    assert.equal(await draft(frame).inputValue(), "Work in progress, and more", "Typing must survive the renewal");
    assert.equal(await frame.locator("body").getAttribute("data-lookup"), null, "The login already names its account");
    await frame.evaluate("window.save()");
    await frame.locator('body[data-save="saved"]').waitFor();
    assert.deepEqual(await posts(frame), ["Bearer " + renewed]);
    const verified = () => frame.evaluate(() =>
      !document.dispatchEvent(new Event("studio:check-owner", { cancelable: true })));
    assert.equal(await verified(), true, "Back to the canvas needs no second check");

    await frame.evaluate(`window.update({ token: "${login("visitor", "first")}", stall: false, account: "visitor" })`);
    await frame.getByText("Use the account that opened this design.", { exact: true }).waitFor();
    assert(!await draft(frame).isVisible(), "Another account still hides the draft");
    assert.equal(await verified(), false);
    await frame.evaluate(`window.update({ token: "${login("owner", "returned")}", account: undefined })`);
    await draft(frame).waitFor();
    assert.equal(await draft(frame).inputValue(), "Work in progress, and more");
  });

  for (const result of ["owner", "visitor", "cancel", "timeout"]) {
    await suite.test("a reloaded design checks other uses during login refresh • " + result, async t => {
      const { page, frame } = await open();
      t.after(() => page.close());
      await frame.evaluate('window.update({ token: "replacement", stall: true })');
      await frame.locator("body[data-lookup]").waitFor();
      await frame.evaluate("window.inspectUsage()");
      assert.deepEqual(await posts(frame), [], "No reach before confirming the login");
      assert.equal(await frame.locator("body").getAttribute("data-usage"), "waiting",
        "Opening a saved design during token rotation must not show a false account error");
      if (result === "timeout") await page.clock.fastForward(30_000);
      if (result === "cancel") await frame.evaluate("window.cancelUsage()");
      await frame.evaluate(result === "visitor" ? "window.releaseLookup()" : 'window.releaseLookup("owner")');
      await frame.locator(result === "owner" ? 'body[data-usage="ready"]' : 'body[data-usage="blocked"]').waitFor();
      assert.deepEqual(await posts(frame), result === "owner" ? ["Bearer replacement"] : []);
    });
  }

  await suite.test("a confirmed refresh retries the save once", async t => {
    const { page, frame } = await open();
    t.after(() => page.close());
    await frame.evaluate("window.expired = true; window.save()");
    await frame.locator("body[data-refresh]").waitFor();
    await frame.evaluate('window.expired = false; window.releaseRefresh("renewed")');
    await frame.locator('body[data-save="saved"]').waitFor();
    assert.deepEqual(await posts(frame), ["Bearer initial", "Bearer renewed"]);
  });

  for (const event of ["storage", "pageshow", "refresh in progress", "canvas closed first"]) {
    await suite.test("an explicit sign-out hides a live draft until the owner returns • " + event, async t => {
      const { page, frame } = await open();
      t.after(() => page.close());
      const field = (await draft(frame).elementHandle())!;
      if (event === "refresh in progress") {
        await frame.evaluate("window.expired = true; window.save()");
        await frame.locator("body[data-refresh]").waitFor();
      }
      if (event === "canvas closed first") {
        // The parent may have seen an account change before the child.
        assert(await frame.evaluate(() =>
          !document.dispatchEvent(new Event("studio:lock-draft", { cancelable: true }))), "Owner acknowledged the lock");
      } else if (event === "pageshow") {
        await frame.evaluate(() => {
          localStorage.setItem("studio:session-cleared", "closed");
          window.dispatchEvent(new Event("pageshow"));
        });
      } else {
        // The provider can still report a valid token in this tab.
        await page.evaluate(() => localStorage.setItem("studio:session-cleared", "closed"));
      }
      const signIn = frame.getByRole("link", { name: "Sign in", exact: true });
      await signIn.waitFor();
      assert.equal(await signIn.getAttribute("target"), "_blank");
      const verified = () => frame.evaluate(() =>
        !document.dispatchEvent(new Event("studio:check-owner", { cancelable: true })));
      assert.equal(await verified(), false, "Sign-out blocks returning to the canvas");
      assert(!await field.isVisible());
      if (event === "refresh in progress") {
        await frame.evaluate('window.expired = false; window.releaseRefresh("late")');
        await frame.locator('body[data-save]:not([data-save="saving"])').waitFor();
      }
      await frame.evaluate("window.save()");
      await frame.locator('body[data-save]:not([data-save="saving"])').waitFor();
      assert.deepEqual(await posts(frame), event === "refresh in progress" ? ["Bearer initial"] : []);
      await frame.evaluate("window.update({ token: null })");
      await signIn.waitFor();
      assert(!await field.isVisible());
      await frame.evaluate('window.update({ token: "visitor" })');
      await frame.getByText("Use the account that opened this design.", { exact: true }).waitFor();
      assert(!await field.isVisible());
      assert.equal(await verified(), false, "Another account cannot reopen the canvas");
      await frame.evaluate('window.update({ token: "returned" })');
      await draft(frame).waitFor();
      assert.equal(await verified(), true, "Only the original owner can reopen the canvas");
      assert.equal(await field.inputValue(), "Work in progress");
      await frame.evaluate("window.save()");
      await frame.locator('body[data-save="saved"]').waitFor();
      assert.equal((await posts(frame)).at(-1), "Bearer returned");
    });
  }

  await suite.test("temporary expiry leaves the existing draft available", async t => {
    const { page, frame } = await open();
    t.after(() => page.close());
    await frame.evaluate("window.update({ token: null })");
    await frame.locator('section[data-notice="signin"]').waitFor();
    assert.equal(await draft(frame).inputValue(), "Work in progress");
  });

  for (const how of ["timeout", "cancel", "different account"]) await suite.test("forced refresh • " + how, async t => {
    const { page, frame } = await open();
    t.after(() => page.close());
    const field = (await draft(frame).elementHandle())!;
    await frame.evaluate("window.expired = true; window.save()");
    await frame.locator("body[data-refresh]").waitFor();
    if (how === "timeout") await page.clock.fastForward(30_000);
    else if (how === "cancel") await frame.evaluate("window.cancel()");
    else await frame.evaluate('window.releaseRefresh("visitor")');
    await frame.locator('body[data-save]:not([data-save="saving"])').waitFor();
    const result = await frame.locator("body").getAttribute("data-save");
    assert.match(result!, how === "timeout" ? /try again/i : how === "cancel" ? /cancelled/ : /sign in|account/i);
    await frame.evaluate('window.releaseRefresh("late"); window.expired = false');
    assert.deepEqual(await posts(frame), ["Bearer initial"], "A late or unverified refresh cannot replay a save");
    await frame.evaluate("window.save()");
    await frame.locator('body[data-save="saved"]').waitFor();
    assert.equal(await field.inputValue(), "Work in progress");
  });
});
