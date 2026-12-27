/** Real viewer, sandbox and built assets. Auth, repository bytes and network are local fixtures. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";
import { launchBrowser } from "./runner/browser";

async function viewer() {
  const bundle = await build({
    stdin: {
      contents: `import { createRoot } from "react-dom/client";
        import { BuildViewer } from "./app/cloud/build/BuildViewer";
        const root = createRoot(document.getElementById("root"));
        window.show = (token, view = {}) => {
          window.token = token;
          root.render(<BuildViewer projectId="p123" sessionId="s456" {...view} />);
        };
        window.show("");`,
      resolveDir: process.cwd(), loader: "tsx",
    },
    plugins: [{
      name: "fixture-auth",
      setup(build) {
        build.onResolve({ filter: /^(convex\/react|@convex-dev\/auth\/react)$/ },
          () => ({ namespace: "fixture", path: "auth" }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: `export const useConvexAuth = () => ({ isAuthenticated: !!window.token, isLoading: false });
            export const useAuthToken = () => window.token;`,
        }));
      },
    }],
    define: { "process.env.NODE_ENV": '"production"' },
    write: false, jsx: "automatic", bundle: true, minify: true, outfile: "viewer.js",
  });
  const globals = readFileSync("app/globals.css", "utf8").replace(/^@(source|import|custom-variant).*$/gm, "");
  const css = bundle.outputFiles.find(file => file.path.endsWith(".css"))!.text;
  const js = bundle.outputFiles.find(file => file.path.endsWith(".js"))!.text.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>*{box-sizing:border-box;margin:0;padding:0;border:0} :root{--font-geist-sans:Arial} h1,button{font:inherit}
    ${globals} ${css}</style><div id="root"></div><script>${js}</script>`;
}

function file(path: string, value: string | Buffer) {
  return { path, data: Buffer.from(value).toString("base64") };
}

const files = [
  file("index.html", `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="/assets/site.css"><script type="module" src="./assets/form.js"></script>
    <form><label>Amount<input name="amount"></label><button type="submit">Double</button></form>
    <output></output><img alt="Mark" src="mark.svg"><!--${"x".repeat(1_800_000)}-->`),
  file("assets/site.css", `@font-face { font-family: Fixture; src: url("../fonts/sample.woff2") }
    body { font: 16px Fixture; --mode: light } input,button { font: inherit; height: 48px }
    @media (prefers-color-scheme: dark) { body { --mode: dark } }`),
  file("fonts/sample.woff2", readFileSync("node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2")),
  file("mark.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle r="8" cx="16" cy="16"/></svg>'),
  file("assets/form.js", `import { double } from "./calc.js";
    document.querySelector("form").onsubmit = event => {
      event.preventDefault();
      document.querySelector("output").textContent = double(document.querySelector("input").value);
    };
    const mark = new Image();
    mark.src = new URL("../mark.svg", import.meta.url);
    document.body.append(mark);
    const { message } = await import("./ready.js");
    const config = await fetch("./data.json").then(res => res.json());
    if (config.ok) document.querySelector("form").dataset.ready = message;`),
  file("data.json", '{"ok":true}'),
  file("assets/ready.js", 'export const message = "yes";'),
  file("assets/calc.js", "export const double = amount => amount * 2;"),
];

// A light-only page that uses what agents commonly write: saved settings, in-page links, innerHTML images and a plain form.
const plainFiles = [
  file("index.html", `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <h1>Invoice</h1><a href="#terms">Terms</a><form><input name="note"><button>Send</button></form>
    <div id="slot"></div><p id="terms" style="margin-top:2000px">Terms</p>
    <script>
      localStorage.setItem("currency", "EUR");
      slot.innerHTML = '<img id="mark" src="mark.svg">';
      document.body.dataset.currency = localStorage.getItem("currency");
    </script>`),
  file("mark.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>'),
];
// Convex replaces the token on every visit and before it expires. Only the subject names the account.
const jwt = (sub: string, iat: number) => ["{}", JSON.stringify({ sub, iat }), "sig"]
  .map(part => Buffer.from(part).toString("base64url")).join(".");

async function proof() {
  const html = await viewer();
  // CI uses its managed Chrome binary. Also exercise actual touch events in
  // Playwright's mobile WebKit and Chromium Headless Shell with PREVIEW_TOUCH.
  const touch = process.env.PREVIEW_TOUCH;
  const browser = touch === "webkit" ? await webkit.launch({ executablePath: webkit.executablePath() }) :
    touch === "chromium" ? await chromium.launch() : await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
    page.setDefaultTimeout(20_000);
    const origin = "https://studio.test";
    const unexpected: string[] = [];
    let reads = 0, served = files, expired = "";
    const owners = ["owner", jwt("alice", 1), jwt("alice", 2)].map(token => "Bearer " + token);
    await page.context().addCookies([{ url: origin, name: "session", value: "private-cookie" }]);
    await page.route("**/*", route => {
      const req = route.request();
      if (req.url().startsWith("blob:null/")) return route.continue();
      if (req.url().startsWith(origin + "/cloud/build?")) return route.fulfill({
        headers: {
          "Content-Security-Policy": "frame-ancestors 'none'; frame-src 'none'",
          "Referrer-Policy": "no-referrer",
        },
        contentType: "text/html", body: html,
      });
      if (req.url() !== origin + "/api/cloud/build") {
        unexpected.push(req.url());
        return route.abort();
      }
      reads++;
      assert.equal(req.method(), "POST");
      assert.deepEqual(req.postDataJSON(), { projectId: "p123", sessionId: "s456" });
      assert.equal(req.headers().cookie, undefined);
      assert.equal(req.headers().referer, undefined);
      if (expired && req.headers().authorization === "Bearer " + expired) return route.fulfill({ status: 401, body: "Expired" });
      if (!owners.includes(req.headers().authorization)) return route.fulfill({ status: 403, body: "Forbidden" });
      if (reads === 1) return route.abort();
      return route.fulfill({ json: { repo: "owner/private-build", sha: "ab".repeat(20), entry: "build/index.html", files: served } });
    });
    const path = "/cloud/build?p=p123&s=s456";
    await page.goto(origin + path);
    const signIn = page.getByRole("link", { name: "Sign in to Studio" });
    await signIn.waitFor();
    assert.equal(new URL(await signIn.evaluate(a => (a as HTMLAnchorElement).href)).searchParams.get("next"), path);
    assert.equal(reads, 0);
    await page.evaluate('localStorage.setItem("token", "private-token"); window.show("owner")');
    await page.getByRole("button", { name: "Try again" }).click();
    const frame = page.frameLocator("iframe");
    const form = frame.locator("form[data-ready=yes]");
    async function check(width: number, theme: "light" | "dark") {
      await form.waitFor();
      // Chrome runs the sandboxed frame in its own process, so a resize reaches it after the parent has laid out.
      await form.evaluate(async (_, expected) => {
        for (const end = Date.now() + 5_000; innerWidth !== expected && Date.now() < end;)
          await new Promise(requestAnimationFrame);
      }, width);
      const state = await form.evaluate(async el => {
        const doc = el.ownerDocument;
        await Promise.all([doc.fonts.ready, ...[...doc.images].map(image => image.decode())]);
        return {
          width: window.innerWidth, theme: getComputedStyle(doc.body).getPropertyValue("--mode").trim(),
          dark: matchMedia("(prefers-color-scheme: dark)").matches,
          svg: [...doc.images].map(image => image.naturalWidth), font: [...doc.fonts].some(f => f.status === "loaded"),
        };
      });
      assert.deepEqual(state, { width, theme, dark: theme === "dark", svg: [32, 32], font: true });
    }
    await check(390, "dark");
    assert.equal(await page.getByRole("heading").innerText(), "private-build");
    assert.ok(await page.getByRole("button").evaluateAll(els => els.every(el => el.clientWidth >= 44 && el.clientHeight >= 44)));
    assert.equal(await page.evaluate(() => document.cookie), "session=private-cookie");
    const isolation = await form.evaluate(() => {
      const blocked = [() => parent.document, () => parent.localStorage].map(read => {
        try { read(); return false; } catch { return true; }
      });
      let cookies = "";
      try { cookies = document.cookie; } catch { /* An opaque origin may throw or return no cookies. */ }
      return { opaque: window.origin === "null", referrer: document.referrer, cookies, blocked };
    });
    assert.deepEqual(isolation, { opaque: true, referrer: "", cookies: "", blocked: [true, true] });
    assert.equal(await form.evaluate(async () => {
      try { await fetch("https://outside.test/form"); return false; } catch { return true; }
    }), true);
    const input = frame.getByLabel("Amount");
    const action = frame.getByRole("button", { name: "Double" });
    if (touch) await input.tap(); else await input.click();
    await frame.locator("input:focus").waitFor();
    await page.keyboard.type("250");
    if (touch) await action.tap(); else await action.click();
    await frame.getByText("500").waitFor();

    await page.getByRole("button", { name: "1280" }).click();
    await check(1280, "dark");
    assert.equal(Math.round((await page.locator("iframe").boundingBox())!.width), 390);
    assert.equal(await input.inputValue(), "250");
    await page.getByRole("button", { name: "Switch to light" }).click();
    await check(1280, "light");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: "390" }).click();
    await check(390, "light");
    assert.equal(reads, 2);
    await page.evaluate('window.show("other")');
    await page.getByText("View projects").waitFor();
    assert.equal(await page.locator("iframe").count(), 0);
    await page.evaluate('window.show("owner", { width: 390, theme: "light" })');
    await check(390, "light");
    // Chrome reports whichever policy stops the post first: the frame's form-action or the page's frame-src.
    // The failed document may unload before it can dispatch a violation
    // event. Observe the browser's own diagnostic and assert zero requests.
    const rejected = page.waitForEvent("console", {
      predicate: message => /form-action|frame-src/i.test(message.text()) &&
        /refused|violat|block/i.test(message.text()),
    });
    await form.evaluate(() => {
      const post = document.createElement("form");
      post.method = "POST";
      post.action = "https://outside.test/form";
      document.body.append(post);
      post.submit();
    });
    await rejected;
    await page.evaluate('window.show("")');
    await signIn.waitFor();
    assert.equal(await page.locator("iframe").count(), 0);
    assert.equal(await page.getByText("private-build").count(), 0);

    served = plainFiles;
    const show = (token: string, view = {}) => page.evaluate(`window.show(${JSON.stringify(token)}, ${JSON.stringify(view)})`);
    await show(jwt("alice", 1), { width: 390, theme: "dark" });
    const title = frame.getByRole("heading", { name: "Invoice" });
    await title.waitFor();
    // Forcing dark on a page that never asked for it turned its text white on white.
    assert.equal(await title.evaluate(el => getComputedStyle(el).color), "rgb(0, 0, 0)");
    assert.equal(await page.locator("iframe").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    assert.equal(await frame.locator("body").getAttribute("data-currency"), "EUR");
    await frame.locator("#mark").evaluate((el: HTMLImageElement) => el.decode());
    const note = frame.locator("input[name=note]");
    await note.fill("Paid in June");
    await frame.getByRole("button", { name: "Send" }).click();
    await frame.getByRole("link", { name: "Terms" }).click();
    await frame.locator("#terms").evaluate(async el => {
      for (const end = Date.now() + 5_000; el.getBoundingClientRect().top > innerHeight && Date.now() < end;)
        await new Promise(requestAnimationFrame);
      if (el.getBoundingClientRect().top > innerHeight) throw new Error("The in-page link did not scroll");
    });
    const before = reads;
    await show(jwt("alice", 2), { width: 390, theme: "dark" });
    await page.waitForTimeout(300);
    assert.equal(await note.inputValue(), "Paid in June", "a refreshed sign-in must keep the open preview");
    assert.equal(reads, before);
    await show(jwt("bob", 3), { width: 390, theme: "dark" });
    await page.getByText("View projects").waitFor();
    assert.equal(await page.locator("iframe").count(), 0, "another account must never keep the preview");
    assert.equal(reads, before + 1);

    // The first request can carry a token that has just expired. The refreshed one must open the preview.
    expired = jwt("alice", 1);
    await show(expired, { width: 390, theme: "light" });
    await signIn.waitFor();
    await page.waitForTimeout(300);
    assert.equal(reads, before + 2, "a refused token must not be tried again");
    await show(jwt("alice", 2), { width: 390, theme: "light" });
    await title.waitFor();
    assert.equal(reads, before + 3);
    assert.deepEqual(unexpected, []);
    console.log("Built viewer passed: signed out, retry, private 1.8 MB fixture, isolated input, SVG, font, modules, four views, sign-out, light-only page, storage, links, form, refreshed sign-in and account change.");
  } finally { await browser.close(); }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
