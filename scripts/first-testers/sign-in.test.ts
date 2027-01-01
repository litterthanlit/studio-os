/** The actual account screens with a deliberately stalled or unavailable provider. */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";
import { launchBrowser } from "../editor/browser";

async function login() {
  const fixtures: Record<string, string> = {
    "next/navigation": 'export const useRouter = () => ({ replace: path => window.redirect = path }); export const useSearchParams = () => new URLSearchParams(location.search);',
    "convex/react": 'export const useQuery = () => window.providers;',
    "@/convex/_generated/api": 'export const api = { users: { authProviders: "authProviders" } };',
    "@/lib/convex/is-configured": 'export const isConvexConfigured = () => window.available;',
    "@convex-dev/auth/react": `
      export const useAuthActions = () => ({ signIn: async (method, options) => {
        window.calls.push([method, options?.get?.("flow")]);
        if (window.stall) return new Promise((resolve, reject) => { window.fail = () => reject(new Error('PRIVATE')) });
        throw new Error(window.reason);
      } });
    `,
  };
  return accountScreen(`
      import { createRoot } from "react-dom/client";
      import LoginPage from "./app/auth/login/page";
      window.calls = [];
      createRoot(document.getElementById("app")).render(<LoginPage/>);
  `, fixtures);
}

async function accountScreen(contents: string, fixtures: Record<string, string>) {
  return (await build({
    stdin: { contents, resolveDir: process.cwd(), loader: "tsx" }, platform: "browser", jsx: "automatic", bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_ENABLE_ANON_DEV_AUTH": '"false"' },
    plugins: [{ name: "test-login", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(fixtures, path) ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: fixtures[path] }));
    } }],
  })).outputFiles[0].text;
}

test("a tester can recover from a sign-in problem without provider jargon", async suite => {
  const code = await login();
  const browser = await launchBrowser();
  try {
    async function open(reason = "", stall = false, available = true, reducedMotion: "reduce" | "no-preference" = "reduce", methods = "all") {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion });
      page.setDefaultTimeout(7_000);
      await page.clock.install();
      await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: '<div id="app"></div>' }));
      await page.goto("https://studio.invalid/auth/login?next=/home");
      await page.evaluate(opts => Object.assign(window, opts) && true, { reason, stall, available, providers: {
        github: methods === "all", google: methods === "all", resend: methods === "all", anonymous: false,
      } });
      await page.addScriptTag({ content: code });
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      if (available && methods === "all") {
        await button("Continue with GitHub").waitFor();
        await page.getByLabel("Email", { exact: true }).fill("tester@example.test");
      }
      return { page, button };
    }
    const css = await postcss([tailwind({ optimize: false })]).process(
      '@import "tailwindcss" source(none); @source "./auth/login/page.tsx"; @source "../components/modals/send-feedback.tsx";',
      { from: resolve("app/globals.css") });
    for (const methods of ["password only", "all"]) await suite.test("Create account explains what to fill in first · " + methods, async t => {
      const { page, button } = await open("", false, true, "reduce", methods);
      t.after(() => page.close());
      await page.addStyleTag({ content: css.css });
      const email = page.getByLabel("Email", { exact: true });
      const instruction = page.getByText(/enter your email.*password.*create account/i);
      if (methods === "all") {
        await email.clear();
        assert.equal(await instruction.isVisible(), false);
        await button("Use a password instead").click();
      }
      const create = button("Create account");
      await create.waitFor();
      assert(await create.isDisabled());
      assert(await instruction.isVisible(), "Explain how to create an account before either field is filled");
      await email.fill("tester@example.test");
      const password = page.getByLabel("Password", { exact: true });
      await password.fill("short");
      assert(await create.isDisabled());
      await password.fill("sample-password");
      assert(await create.isEnabled());
      await create.click();
      assert.deepEqual(await page.evaluate("window.calls"), [["password", "signUp"]]);
    });
    const privateText = /PRIVATE|AUTH_|NEXT_PUBLIC|Convex|deployment|stack trace/i;
    await suite.test("a delayed account setup gives a retry and keeps both fields", async t => {
      const { page, button } = await open("PRIVATE Function execution timed out (maximum duration: 1s)");
      t.after(() => page.close());
      await button("Use a password instead").click();
      const password = page.getByLabel("Password", { exact: true });
      await password.fill("sample-password");
      await button("Create account").click();
      const message = await page.getByRole("alert").innerText();
      assert.doesNotMatch(message, privateText);
      assert.match(message, /too long/i);
      assert.match(message, /try again/i);
      assert.equal(await page.getByLabel("Email", { exact: true }).inputValue(), "tester@example.test");
      assert.equal(await password.inputValue(), "sample-password");
      assert(await button("Create account").isEnabled());
    });
    for (const [label, reason] of [
      ["Continue with GitHub", "GitHub auth PRIVATE"],
      ["Continue with Google", "OAuth configuration PRIVATE"],
      ["Send magic link", "resend PRIVATE"],
      ["Continue with GitHub", "Unexpected failure at PRIVATE"],
    ]) await suite.test(label + " · safe message", async t => {
      const { page, button } = await open(reason);
      t.after(() => page.close());
      await button(label).click();
      const text = await page.getByRole("alert").innerText();
      assert.doesNotMatch(text, privateText);
      assert.match(text, /password|try again/i);
    });
    await suite.test("unavailable sign-in gives a next step", async t => {
      const { page } = await open("", false, false);
      t.after(() => page.close());
      await page.getByRole("heading").waitFor();
      const text = await page.locator("body").innerText();
      assert.doesNotMatch(text, privateText);
      assert.match(text, /try again/i);
      assert.equal(await page.getByRole("link").count() + await page.getByRole("button").count() > 0, true);
    });
    await suite.test("Enter uses the selected password method", async t => {
      const { page, button } = await open("InvalidSecret");
      t.after(() => page.close());
      await button("Use a password instead").click();
      const secret = page.getByLabel("Password", { exact: true });
      await secret.fill("sample-password");
      await secret.press("Enter");
      await page.getByRole("alert").waitFor();
      assert.deepEqual(await page.evaluate("window.calls"), [["password", "signIn"]]);
      assert.match(await page.getByRole("alert").innerText(), /don’t match/);
    });
    await suite.test("Sign in stays under the pointer as the Create account error appears", async t => {
      const { page, button } = await open("Account already@example.test already exists", false, true, "no-preference");
      t.after(() => page.close());
      await page.addStyleTag({ content: css.css });
      await button("Use a password instead").click();
      await page.getByLabel("Password", { exact: true }).fill("sample-password");
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1_000));
      await button("Create account").click();
      await page.clock.runFor(64);
      await page.getByText("Wrong password. This email already has an account.").waitFor();
      await page.evaluate('window.reason = "InvalidSecret"');
      // Press and release at the same spot. Locator clicks wait out moving buttons.
      const { x, y, width, height } = (await button("Sign in").boundingBox())!;
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      await page.clock.runFor(120);
      await page.mouse.up();
      assert.deepEqual(await page.evaluate("window.calls"), [["password", "signUp"], ["password", "signIn"]]);
      await page.getByRole("alert").getByText("That email and password don’t match.").waitFor();
    });
    await suite.test("a late email link error cannot replace a password attempt", async t => {
      const { page, button } = await open("", true);
      t.after(() => page.close());
      await button("Send magic link").click();
      await page.clock.fastForward(21_000);
      await page.getByRole("alert").waitFor();
      await button("Use a password instead").click();
      const password = page.getByLabel("Password", { exact: true });
      await password.fill("keep-my-typing");
      await page.evaluate("window.lateFailure = window.fail");
      await password.press("Enter");
      // This response belongs to the abandoned link request.
      await page.evaluate("window.lateFailure()");
      await page.clock.runFor(1_000);
      assert.equal(await button("Create account").isDisabled(), true);
      assert.equal(await password.count(), 1);
      assert.equal(await password.inputValue(), "keep-my-typing");
    });
    for (const method of ["Continue with GitHub", "Send magic link", "Create account"]) {
      await suite.test("bounded wait · " + method, async t => {
        const { page, button } = await open("", true);
        t.after(() => page.close());
        if (method === "Create account") {
          await button("Use a password instead").click();
          await page.getByLabel("Password", { exact: true }).fill("sample-password");
        }
        await button(method).click();
        await page.clock.fastForward(21_000);
        await page.getByRole("alert").waitFor();
        assert.equal(await page.getByRole("alert").count(), 1);
        assert.match(await page.getByRole("alert").innerText(), /try again|check your connection/i);
        assert(await button(method).isEnabled());
        assert.equal(await page.evaluate("window.calls.length"), 1);
      });
    }
  } finally { await browser.close(); }
});

function settingsScreen() {
  return accountScreen(`
    import { createRoot } from "react-dom/client";
    import { SettingsAccountAuth } from "./app/(dashboard)/settings/SettingsAccountAuth";
    import { CanvasProvider, useCanvas } from "./lib/canvas/canvas-context";
    import { persistStarterCanvas } from "./lib/canvas/starter-canvas";
    import { createCodeItem } from "./lib/canvas/unified-canvas-state";
    import { clearUserSessionStorage } from "./lib/project-store";
    function Sample() {
      const { savedCanvasLoaded, dispatch } = useCanvas();
      return savedCanvasLoaded && <button onClick={() => dispatch({
        type: "ADD_ITEM", item: createCodeItem({
          id: window.account === "visitor" ? "visitor-change" : "private-change", x: 0, y: 0,
        }),
      })}>Edit sample</button>;
    }
    const root = createRoot(document.getElementById("app"));
    window.unmount = () => root.unmount();
    window.clearSession = clearUserSessionStorage;
    window.openSample = persistStarterCanvas;
    window.calls = 0;
    window.signOut = async () => {
      window.calls++;
      await new Promise((resolve, reject) => {
        window.finish = success => success ? resolve() : reject(new Error("PRIVATE provider diagnostic"));
      });
      window.show(null);
    };
    window.show = account => {
      window.account = account;
      root.render(location.pathname === "/settings" ? <SettingsAccountAuth />
        : <CanvasProvider projectId="starter-canvas"><Sample /></CanvasProvider>);
    };
    window.show(location.search === "?visitor" ? "visitor" : "owner");
  `, {
    "@/lib/convex/is-configured": "export const isConvexConfigured = () => window.configured !== false",
    "@/convex/_generated/api": "export const api = {users: {current: 'user'}, projects: {listMine: 'list'}, canvasPresence: {}}",
    "@convex-dev/auth/react": `
      export const useAuthToken = () => window.account;
      export const useAuthActions = () => ({signOut: window.signOut});`,
    "convex/react": `
      export const useConvexAuth = () => ({isLoading: window.checking, isAuthenticated: !!window.account});
      export const useQuery = key => key === "user" && window.account ? {_id: window.account, name: window.account}
        : key === "list" ? [] : null;
      export const useQueries = () => ({});
      export const useMutation = () => async () => {};`,
  });
}

describe("signing out with browser-only work", () => {
  let code: string;
  let browser: Awaited<ReturnType<typeof launchBrowser>>;
  before(async () => {
    code = await settingsScreen();
    browser = await launchBrowser();
  });
  after(() => browser?.close());
  const origin = "https://studio.invalid";
  const body = "studio-os:canvas-v3:starter-canvas";
  async function open(direct = false) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    context.setDefaultTimeout(10_000);
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      return route.fulfill(url.pathname === "/fixture.js" ? { contentType: "text/javascript", body: code }
        : { contentType: "text/html", body: '<div id="app"></div><script src="/fixture.js"></script>' });
    });
    const settings = await context.newPage();
    await settings.goto(origin + "/settings");
    if (!direct) await settings.evaluate("window.openSample()");
    const canvas = await context.newPage();
    await canvas.goto(origin + "/canvas");
    await canvas.getByRole("button", { name: "Edit sample" }).click();
    await canvas.waitForFunction(key => localStorage.getItem(key)?.includes("private-change"), body);
    await settings.bringToFront();
    const button = settings.getByRole("button", { name: "Sign out", exact: true });
    const dialog = settings.getByRole("dialog", { name: /sign out/i });
    const confirm = () => dialog.getByRole("button", { name: /sign out/i }).click();
    const saved = () => settings.evaluate(key => localStorage.getItem(key), body);
    return { context, canvas, settings, button, dialog, confirm, saved };
  }

  test("the warning is visible before a click and cancellation keeps the edit", async t => {
    const { context, settings, button, dialog, saved } = await open();
    t.after(() => context.close());
    const warning = await settings.locator("body").innerText();
    assert.match(warning, /starter canvas/i);
    assert.match(warning, /browser/i);
    assert.match(warning, /online project edits waiting to sync/i);
    assert.match(warning, /sign back in.*same account/i);
    const before = await saved();
    await button.press("Enter");
    assert.equal(await settings.evaluate("window.calls"), 0);
    assert.match(await dialog.innerText(), /clear|erase|delete/i);
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    assert(await cancel.evaluate(el => document.activeElement === el));
    await settings.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await button.evaluate(el => document.activeElement === el));
    await button.click();
    await cancel.click();
    assert.equal(await saved(), before);
    assert.equal(await settings.evaluate("window.calls"), 0);
  });

  test("unavailable sign-in in Settings offers a way back in plain language", async t => {
    const { context, settings, button } = await open();
    t.after(() => context.close());
    await settings.evaluate('window.configured = false; window.show("owner")');
    await button.waitFor({ state: "hidden" });
    const copy = await settings.locator("body").innerText();
    assert.doesNotMatch(copy, /convex|deployment|environment variable|NEXT_PUBLIC|cloud auth/i);
    assert.match(copy, /sign.in.*unavailable/i);
    assert.equal(await settings.getByRole("link", { name: /projects/i }).getAttribute("href"), "/home");
  });

  test("both sign-out warnings distinguish an unsynced online canvas from a screen editor draft", async t => {
    const { context, button, dialog } = await open();
    t.after(() => context.close());
    const description = (control: typeof button) => control.evaluate(el =>
      document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent ?? "");
    const warning = await description(button);
    await button.click();
    for (const text of [warning, await description(dialog)]) {
      assert.match(text, /erase[^.]*unsynced canvas edits[^.]*online projects/i);
      assert.match(text, /screen editor[^.]*sign back in|sign back in[^.]*screen editor/i);
      assert.match(text, /conflict copies/i);
    }
  });

  for (const waiting of ["account check", "sign-out"]) {
    test("a stalled " + waiting + " in Settings gives a safe way to check again", async t => {
      const { context, settings, button, confirm } = await open();
      t.after(() => context.close());
      await settings.clock.install();
      if (waiting === "account check") {
        await settings.evaluate('window.checking = true; window.show("owner")');
        await settings.getByRole("status").waitFor();
      } else {
        await button.click();
        await confirm();
        await settings.getByRole("button", { name: /signing out/i }).waitFor();
      }
      await settings.clock.fastForward(21_000);
      const alert = settings.getByRole("alert");
      assert.equal(await alert.count(), 1);
      assert.match(await alert.innerText(), /connection/i);
      if (waiting === "sign-out") assert.match(await alert.innerText(), /device/i);
      const reload = alert.getByRole("button", { name: /reload/i });
      await reload.focus();
      assert.equal(await settings.evaluate("window.calls"), waiting === "sign-out" ? 1 : 0);
      await reload.press("Enter");
      await button.waitFor();
      assert.equal(await alert.count(), 0);
    });
  }

  test("a failed sign-out explains the loss, protects private work and allows retry", async t => {
    const { context, settings, button, confirm, saved } = await open();
    t.after(() => context.close());
    await button.click();
    assert.equal(await settings.evaluate("window.calls"), 0, "Sign out waits for confirmation");
    await confirm();
    assert.equal(await settings.evaluate("window.calls"), 1);
    assert.equal(await saved(), null);
    await settings.evaluate("window.finish(false)");
    const alert = await settings.getByRole("alert").innerText();
    assert.match(alert, /sign.?out|sign you out/i);
    assert.match(alert, /clear|eras|delet/i);
    assert.match(alert, /try again|retry/i);
    assert.doesNotMatch(alert, /PRIVATE|provider/i);
    await button.click();
    await confirm();
    await settings.evaluate("window.finish(true)");
    await settings.getByText("Not signed in", { exact: true }).waitFor();
    assert.equal(await settings.evaluate("window.calls"), 2);
  });

  test("a confirmation belongs to the account that opened it", async t => {
    const { context, settings, button, dialog, saved } = await open();
    t.after(() => context.close());
    await button.click();
    assert(await dialog.isVisible());
    await settings.evaluate('window.show("visitor")');
    await settings.getByText("visitor", { exact: true }).waitFor();
    assert.equal(await dialog.isVisible(), false);
    assert.match((await saved())!, /private-change/);
    assert.equal(await settings.evaluate("window.calls"), 0);
  });

  for (const change of ["a different account", "a newer sign-out in another tab", "leaving Settings", "a new project before this tab sees the new login"]) {
    test("a late sign-out failure cannot erase the new sample after " + change, async t => {
      const { context, canvas, settings, button, confirm, saved } = await open();
      t.after(() => context.close());
      await button.click();
      await confirm();
      assert.equal(await saved(), null);
      if (change === "a different account") {
        await settings.evaluate('window.show("visitor")');
        await settings.getByText("visitor", { exact: true }).waitFor();
      } else if (change === "a newer sign-out in another tab") {
        // The Settings tab may still be showing the earlier account.
        await canvas.evaluate("window.clearSession()");
      } else if (change === "leaving Settings") {
        await settings.evaluate("window.unmount()");
      }
      // The visitor can also open a direct canvas link without a project card.
      if (change !== "leaving Settings") await settings.evaluate("window.openSample()");
      await canvas.goto(origin + "/canvas?visitor");
      const edit = canvas.getByRole("button", { name: "Edit sample" });
      await edit.click();
      await canvas.waitForFunction(key => localStorage.getItem(key)?.includes("visitor-change"), body);
      await settings.evaluate("window.finish(false)");
      const reopened = await saved();
      assert(reopened && reopened.includes("visitor-change"), "The earlier sign-out erased the new account’s edit");
      assert(!reopened.includes("private-change"));
      assert.equal(await settings.getByRole("alert").count(), 0);
      assert(await edit.isVisible(), "The new account’s canvas must stay open");
    });
  }

  test("the signed-out screen can appear before the final cleanup of a late write", async t => {
    const { context, settings, button, confirm, saved } = await open();
    t.after(() => context.close());
    await button.click();
    await confirm();
    await settings.evaluate("window.show(null)");
    await settings.getByText("Not signed in", { exact: true }).waitFor();
    await settings.evaluate(key => localStorage.setItem(key, "late browser copy"), body);
    await settings.evaluate("window.finish(true)");
    assert.equal(await saved(), null);
  });

  test("blocked site data stops sign-out until browser cleanup can be retried", async t => {
    const { context, settings, button, confirm, saved } = await open();
    t.after(() => context.close());
    const before = await saved();
    await button.click();
    await settings.evaluate(`
      window.originalStorage = Object.getOwnPropertyDescriptor(window, "localStorage");
      Object.defineProperty(window, "localStorage", {
        configurable: true, get() { throw new DOMException("PRIVATE", "SecurityError") },
      });
    `);
    await confirm();
    assert.equal(await settings.evaluate("window.calls"), 0, "A new account must not inherit these edits");
    const alert = await settings.getByRole("alert").innerText();
    assert.match(alert, /sign.?out|sign you out/i);
    assert.match(alert, /site data|browser storage/i);
    assert.match(alert, /try again|retry/i);
    assert.doesNotMatch(alert, /PRIVATE|SecurityError/);
    await settings.evaluate('Object.defineProperty(window, "localStorage", window.originalStorage); true');
    assert.equal(await saved(), before);
    await button.click();
    await confirm();
    assert.equal(await settings.evaluate("window.calls"), 1);
    assert.equal(await saved(), null);
    // A write from another tab can land while the provider finishes.
    await settings.evaluate(key => localStorage.setItem(key, "late browser copy"), body);
    await settings.evaluate("window.finish(true)");
    await settings.getByText("Not signed in", { exact: true }).waitFor();
    assert.equal(await saved(), null);
  });

  for (const direct of [false, true]) {
    test("an obsolete sample tab cannot restore private edits after sign-out " +
      (direct ? "from a direct link" : "from Home"), async t => {
      const { context, canvas, settings, saved } = await open(direct);
      t.after(() => context.close());
      await settings.evaluate("window.clearSession()");
      assert.equal(await saved(), null);
      await canvas.evaluate("window.unmount()");
      await settings.evaluate('window.show("visitor"); window.openSample()');
      const reopened = await saved();
      assert(reopened);
      assert.equal(reopened.includes("private-change"), false, "The next account should get a fresh sample");
    });
  }
});
