/** The actual sign-in screen with a deliberately stalled or unavailable provider. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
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
  return (await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import LoginPage from "./app/auth/login/page";
      window.calls = [];
      createRoot(document.getElementById("app")).render(<LoginPage/>);
    `, resolveDir: process.cwd(), loader: "tsx" }, platform: "browser", jsx: "automatic", bundle: true, write: false,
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
    async function open(reason = "", stall = false, available = true) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(7_000);
      await page.clock.install();
      await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: '<div id="app"></div>' }));
      await page.goto("https://studio.invalid/auth/login?next=/home");
      await page.evaluate(opts => Object.assign(window, opts) && true, { reason, stall, available, providers: {
        github: true, google: true, resend: true, anonymous: false,
      } });
      await page.addScriptTag({ content: code });
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      if (available) {
        await button("Continue with GitHub").waitFor();
        await page.getByLabel("Email", { exact: true }).fill("tester@example.test");
      }
      return { page, button };
    }
    const privateText = /PRIVATE|AUTH_|NEXT_PUBLIC|Convex|deployment|stack trace/i;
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
