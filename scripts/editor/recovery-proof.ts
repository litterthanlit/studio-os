/** Real Workshop, fetch transport, pinned installs and sealed review frames.
 * Each failure is injected locally at the HTTP, GitHub or sandbox boundary. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { firefox, webkit, type Browser } from "playwright";
import { CloudError } from "../../lib/cloud/edits";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { component } from "../../lib/editor/component";
import type { Capture } from "../../lib/editor/document";
import { DesignError } from "../../lib/editor/session";
import { testStore } from "../cloud/test-store";
import { launchBrowser } from "./browser";
import { expectSize, origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";
import { testBuild } from "./test-build";

const commit = "a".repeat(40), next = "b".repeat(40);
const file = "src/Panel.tsx";
const source = `import React from "react";
export default function Panel({ caption }: { caption: string }) {
  return <main style={{ padding: 32 }}>
    <h1 style={{ fontSize: 32 }}>Ginger tea</h1>
    <small>{caption}</small>
    <p>Original copy</p>
  </main>;
}`;
const fixture = (path: string) => readFileSync("scripts/cloud/runner/vite/" + path);
const until = async (label: string, test: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300; i++) {
    if (await test()) return;
    await delay(50);
  }
  assert.fail("Timed out waiting for " + label);
};

async function journey(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const { auth, project, projectId } = await testStore(commit, "test/editor-recovery");
  const store = cloudStore(auth as never, project);
  const files: Record<string, Buffer> = {
    "package.json": fixture("package.json"), "package-lock.json": fixture("package-lock.json"),
    "index.html": fixture("index.html"), [file]: Buffer.from(source),
    "config/secrets.json": Buffer.from("fixture-secret-bytes"),
    "public/renamed.json": Buffer.from(JSON.stringify({ type: "service_account", private_key: "fixture-secret-bytes" })),
  };
  /** What each commit held before the next one was pushed. */
  const past: Record<string, Record<string, Buffer>> = {};
  const push = (commit: string, code: string) => {
    past[tip] = { ...files };
    tip = commit;
    files[file] = Buffer.from(code);
  };
  let tip = commit, builds = 0, keeps = 0, saves = 0;
  let during: (() => void) | undefined, lostKeep = false, lostSave = false, failedPage = false;
  let connection = "online", searchFailed = false;
  const failures = ["Install failed. Check the app’s npm lockfile.", "The sandbox timed out."];
  let hold: Promise<void> | undefined;
  const services: WorkshopServices = {
    store, origin, role: "owner", head: async () => tip,
    async source(link, omitted) {
      if (link.baseSha === next) omitted?.push("new/service-account.json");
      return past[link.baseSha] ?? files;
    },
    async build(input) {
      assert(!input.files["config/secrets.json"] && !input.files["public/renamed.json"]);
      const problem = failures.shift();
      if (problem) throw new CloudError(problem, 503);
      builds++;
      const built = await testBuild(input, [], /fixture-token/, { framework: "vite", measure() {} });
      during?.();
      during = undefined;
      return built;
    },
  };
  const bundle = await ownerPage(true, true);
  const { button, field, title, select, loaded, check } = await serveOwner(page, bundle, async () => assert.fail("Expected HTTP"));
  const calls: string[] = [];
  await page.route(origin + "/api/cloud/editor", async route => {
    const req = route.request();
    assert.equal(req.method(), "POST");
    assert.equal(req.headers().authorization, "Bearer fixture-token");
    const body = hostedRequest.parse(req.postDataJSON());
    const action = body.action;
    calls.push(action);
    if (action === "catalog" && !searchFailed) {
      searchFailed = true;
      return route.abort();
    }
    if (action === "page" && failedPage) {
      failedPage = false;
      return route.fulfill({ status: 503, json: { error: "Couldn’t open the design." } });
    }
    if (action === "sync") {
      if (connection === "offline") return route.abort();
      if (connection === "expired") return route.fulfill({ status: 401, json: { error: "Expired" } });
    }
    if (action === "keep") keeps++;
    try {
      const json = await hostedSession(services, body);
      assert(!JSON.stringify(json).includes("fixture-secret-bytes"));
      if (body.action === "sync" && body.steps?.length) {
        saves++;
        if (lostSave) { lostSave = false; return route.abort(); }
      }
      if (action === "keep") {
        await hold;
        if (lostKeep) { lostKeep = false; return route.abort(); }
      }
      return route.fulfill({ json });
    } catch (e) {
      if (!(e instanceof CloudError || e instanceof DesignError)) throw e;
      return route.fulfill({ status: e.status, json: { error: e.message } });
    }
  });
  const edit = async (px: number) => {
    await field.fill(String(px));
    await expectSize(title, px);
    await field.press("Enter");
  };
  const backup = () => page.evaluate(() => JSON.stringify(sessionStorage));
  const journals = () => page.evaluate(() => Object.entries(localStorage)
    .filter(([key]) => key.startsWith("studio:unsaved:")).map(([, values]) => values));
  const saved = () => until("acknowledged edits", async () => !(await backup()).includes("studio:pending:"));
  try {
    await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, file }));
    await button("Try again to load all components").click();
    await page.getByRole("region", { name: "All components" }).getByRole("button", { name: /Panel/ }).click();
    const omitted = page.getByRole("list", { name: "Files left out" });
    await omitted.waitFor();
    assert.deepEqual(await omitted.getByRole("listitem").allTextContents(), ["config/secrets.json", "public/renamed.json"]);
    const data = page.getByRole("link", { name: "What Studio reads, runs and stores" });
    assert.equal(await data.getAttribute("href"), "/project-data");
    assert.match(await data.evaluate(el => getComputedStyle(el).textDecorationLine), /underline/,
      "The data policy looks like plain text in the permission question");
    console.log("PASS owner sees the omitted paths before running, without their contents");
    const caption = page.locator('[name="value:caption"]');
    await caption.fill("Private fixture value");
    // Two synchronous submissions must still start only one build.
    await button("Run and open").evaluate(el => {
      const form = (el as HTMLButtonElement).form!;
      form.requestSubmit();
      form.requestSubmit();
    });
    for (const failure of [/couldn’t prepare this app.*Try again/i, /too long to open the preview.*Try again/i]) {
      await page.getByText(failure).waitFor();
      assert.equal(await caption.inputValue(), "Private fixture value");
      assert.equal(await store.latest(), undefined, "A failed build wrote a design");
      await button("Try again").click();
    }
    await title.waitFor({ timeout: 100_000 });
    assert.equal(calls.filter(action => action === "build").length, 3);
    const summary = page.getByText("Left out of the copy (2)");
    await summary.waitFor();
    const backgrounds = new Set<string>();
    for (const [theme, width, height] of [["dark", 390, 844], ["light", 1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.locator(".mobiletools").waitFor({ state: width < 560 ? "visible" : "hidden" });
      const notice = await summary.evaluate(el => {
        const panel = el.closest('[role="status"]')!;
        const probe = panel.parentElement!.appendChild(document.createElement("i"));
        probe.style.background = "var(--panel)";
        const bar = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const toolbar = document.querySelector(".mobiletools") ?? document.querySelector("[data-component-editor] header")!;
        return {
          top: panel.getBoundingClientRect().top,
          toolbar: toolbar.getBoundingClientRect().bottom,
          background: getComputedStyle(panel).backgroundColor,
          bar,
        };
      });
      assert(notice.top >= notice.toolbar, "The file list must clear the editor toolbar");
      assert.equal(notice.background, notice.bar);
      backgrounds.add(notice.background);
    }
    assert.equal(backgrounds.size, 2, "The notice follows the light and dark project bar");
    await summary.click();
    assert.deepEqual(await omitted.getByRole("listitem").allTextContents(), ["config/secrets.json", "public/renamed.json"]);
    await button("Dismiss").click();
    const design = new URL(page.url()).searchParams.get("designId")!;
    const record = async () => (await store.read(design))!;
    assert.equal(await page.frameLocator(".object iframe").locator("small").innerText(), "Private fixture value");
    assert.equal(await page.locator(".object iframe").getAttribute("sandbox"), "allow-scripts");
    assert(!calls.includes("page"), "Don't fetch a newly committed page twice");
    await expectSize(title, 32);
    await select();
    console.log("PASS retry search, install and timeout with the original values");

    // A real scrub in the deferred inspector should stay entirely local as well.
    const opened = loaded.size;
    await button("All properties").click();
    const input = page.getByLabel("Font size", { exact: true });
    await input.waitFor();
    assert(loaded.size > opened);
    await input.scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    const box = (await input.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    connection = "offline";
    const before = calls.length;
    await page.mouse.down();
    await page.mouse.move(x + 8, y, { steps: 8 });
    await expectSize(title, 40);
    await page.waitForTimeout(600);
    assert.equal(calls.length, before, "Request during inspector scrub");
    assert.equal(await backup(), "{}", "Storage write during inspector scrub");
    assert.deepEqual(await journals(), [], "No durable storage write during a drag");
    await page.mouse.up();
    await button("Retry saving").waitFor();
    await expectSize(title, 40);
    assert.match(await backup(), /fontSize/);
    connection = "online";
    await button("Retry saving").click();
    await until("one save for scrub", () => saves === 1);
    await saved();
    await button("Main controls").click();
    await button("Undo (⌘Z)").click();
    await expectSize(title, 32);
    await saved();
    console.log("PASS offline inspector scrub, no request or storage write until release, one save and one undo");

    connection = "offline";
    await edit(35);
    await button("Retry saving").waitFor();
    assert.match(await backup(), /fontSize/);
    assert.doesNotMatch(await backup(), /Private fixture value|fixture-token|<!doctype|Original copy|source|parts/i);
    await expectSize(title, 35);
    connection = "expired";
    await button("Retry saving").click();
    const login = page.getByRole("link", { name: "Sign in", exact: true });
    const href = new URL((await login.getAttribute("href"))!, origin);
    assert.equal(href.pathname, "/auth/login");
    assert.equal(await login.getAttribute("target"), "_blank", "Sign-in leaves the open design in this tab");
    assert.equal(new URL(page.url()).searchParams.get("designId"), design);
    assert.equal(await page.getByRole("alert").count(), 1, "Sign-in replaces the offline failure");
    await expectSize(title, 35);
    // Account checks keep the Workshop alive under a hidden ancestor.
    // Keyboard events on the visible sign-in prompt belong to that prompt.
    const pending = await backup();
    const shortcuts = await page.evaluate(() => {
      const shell = document.querySelector<HTMLElement>("[data-component-editor]")!;
      const outside = document.createElement("button");
      document.body.append(outside);
      shell.hidden = true;
      outside.focus();
      const allowed = ["z", "d", "g"].map(key => outside.dispatchEvent(new KeyboardEvent(
        "keydown", { key, ctrlKey: true, cancelable: true, bubbles: true },
      )));
      shell.hidden = false;
      outside.remove();
      return allowed;
    });
    assert.deepEqual(shortcuts, [true, true, true], "A hidden editor cannot intercept Undo, Duplicate or Group");
    assert.equal(await backup(), pending, "Keyboard events outside the private editor must not overwrite the backup");
    await expectSize(title, 35);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".mobiletools").waitFor();
    const [notice, tools] = [(await page.getByRole("alert").boundingBox())!, (await page.locator(".mobiletools").boundingBox())!];
    assert(notice.y >= tools.y + tools.height, "On a phone the notice clears the tools");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".mobiletools").waitFor({ state: "detached" });
    const [back, list] = [(await page.locator("nav a").first().boundingBox())!, (await page.locator("nav a").nth(1).boundingBox())!];
    assert.equal(list.x, back.x + back.width, "The two ways out sit together");

    // No Enter, no blur, no successful save. The latest visible value wins.
    await field.fill("41");
    await expectSize(title, 41);
    // Closing a tab on a phone can skip both blur and pagehide. A typed
    // value that's already visible must be recoverable without either.
    assert.match((await journals()).join(""), /"value":41\b/, "Back up visible input before blur");
    assert.doesNotMatch((await journals()).join(""), /Private fixture value|fixture-token|<!doctype|Original copy|source|parts/i);
    // A second authorized tab saved a different property while this one
    // was disconnected. Recovery must not replace its whole document.
    const part = (await title.getAttribute("data-studio-part"))!;
    await hostedSession(services, { action: "sync", projectId, designId: design, revision: (await record()).revision,
      steps: [{ path: ["variants", "a", "edits", part, "style", "opacity"], value: 0.75 }] });
    // Two more tabs closed offline. One changed the weight. One undid
    // the same 41px edit without it reaching Studio. A local recovery
    // must not be mistaken for an acknowledgement of that last request.
    await page.evaluate(({ projectId, design, commit, part }) => {
      const prefix = "studio:unsaved:" + JSON.stringify(["fixture-owner", projectId, design]) + ":";
      const path = ["variants", "a", "edits", part, "style", "fontWeight"];
      localStorage.setItem(prefix + crypto.randomUUID(), JSON.stringify([{ commit, revision: 3, steps: [{ path, value: 600 }], before: [{ path }] }]));
      const size = [...path.slice(0, -1), "fontSize"];
      localStorage.setItem(prefix + crypto.randomUUID(), JSON.stringify([{ commit, revision: 3, steps: [], before: [],
        sending: [{ path: size, value: 41 }], after: [{ path: size }] }]));
    }, { projectId, design, commit, part });
    assert.equal((await journals()).length, 3);
    failedPage = true;
    connection = "offline";
    await page.reload();
    await button("Retry opening").waitFor();
    assert.match(await backup(), /fontSize/);
    await button("Retry opening").click();
    await title.waitFor();
    assert.match(await backup(), /fontSize/, "Retry opening must recover the same pending edits");
    await expectSize(title, 41);
    assert.equal(await title.evaluate(el => getComputedStyle(el).opacity), "0.75");
    assert.equal(await title.evaluate(el => getComputedStyle(el).fontWeight), "600", "Recover all closed tabs");
    assert.equal(builds, 1, "Reload spawned a sandbox");
    await button("Retry saving").waitFor();
    connection = "online";
    await button("Retry saving").click();
    await saved();
    assert.match(JSON.stringify((await record()).doc), /"fontSize":41/);
    assert.deepEqual(await journals(), [], "Acknowledgement removes the typed value");
    assert.match(JSON.stringify((await record()).doc), /"opacity":0.75/);
    assert.match(JSON.stringify((await record()).doc), /"fontWeight":600/);
    console.log("PASS lost connection, 401, reload mid-input, failed page load, recovery and acknowledgement");

    await select();
    lostSave = true;
    const revision = (await record()).revision;
    await edit(37);
    await button("Retry saving").click();
    await saved();
    assert.equal((await record()).revision, revision + 1, "Lost save reply duplicated the edit");

    // Duplicate activation and a lost Keep response must reuse one draft.
    lostKeep = true;
    await button("Keep").evaluate(el => { (el as HTMLElement).click(); (el as HTMLElement).click(); });
    await button("Retry Keep").waitFor({ timeout: 100_000 });
    assert.equal(keeps, 1);
    assert.equal(builds, 2);
    assert.match((await store.draft(design))!.change.diff, /fontSize.*37/);
    await expectSize(title, 37);
    await button("Retry Keep").click();
    await button("Copy for your coding agent").waitFor();
    assert.equal(builds, 2);
    await expectSize(page.frameLocator('iframe[title="In the code now"]').locator("h1"), 32);
    await expectSize(page.frameLocator('iframe[title="Built with the change"]').locator("h1"), 37);
    await button("Keep editing").click();
    console.log("PASS lost save and Keep replies, double Keep, draft reuse and two live review frames");

    await edit(38);
    await saved();
    let release!: () => void;
    hold = new Promise(done => { release = done; });
    await button("Keep").click();
    await until("Keep built", async () => (await store.draft(design))?.revision === (await record()).revision);
    await edit(39);
    await saved();
    release();
    hold = undefined;
    await button("Keep").waitFor();
    await expectSize(title, 39);
    assert.equal(await button("Copy for your coding agent").count(), 0, "A late Keep covered a later edit");

    // Someone pushes to this page while Keep checks it. The draft is for the code it was opened from.
    during = () => push(next, source.replace("Original copy", "New copy"));
    await button("Keep").click();
    await button("Copy for your coding agent").waitFor({ timeout: 100_000 });
    assert.match((await store.draft(design))!.change.diff, /fontSize.*39[\s\S]*Original copy/);
    await button("Keep editing").click();
    await edit(38);
    await edit(39);
    await saved();
    await button("Keep").click();
    await page.getByText(/newer code.*edits are saved.*Open it again/i).waitFor({ timeout: 20_000 });
    await expectSize(title, 39);
    const steps = await page.evaluate(() => history.length);
    const beforeConsent = builds;
    await button("Open it again").click();
    const consent = page.getByRole("dialog", { name: "Review the newer code" });
    await consent.waitFor();
    assert.deepEqual(await consent.getByRole("list", { name: "Files left out" }).getByRole("listitem").allTextContents(),
      ["config/secrets.json", "new/service-account.json", "public/renamed.json"],
      "Review the newer revision’s excluded files before giving permission");
    assert.match(await consent.innerText(), /check.*secrets/i);
    assert.doesNotMatch(await consent.innerText(), /fixture-secret-bytes/);
    assert.equal(builds, beforeConsent, "Reading the list must not start a build");
    await button("Run & share newer code").click();
    await page.frameLocator(".object iframe").getByText("New copy").waitFor({ timeout: 100_000 });
    await expectSize(title, 39);
    assert.equal(await page.evaluate(() => history.length), steps, "Reopening must not add a browser Back step");
    await page.getByText("Left out of the copy (3)").click();
    assert.deepEqual(await omitted.getByRole("listitem").allTextContents(),
      ["config/secrets.json", "new/service-account.json", "public/renamed.json"]);
    await button("Dismiss").click();
    await button("Keep").click();
    await button("Copy for your coding agent").waitFor({ timeout: 100_000 });
    assert.match((await store.draft(design))!.change.diff, /fontSize.*39/);
    console.log("PASS late Keep cannot cover newer edits, a push during Keep and reopen on fresh code");

    // Drop just the first frame handshake after navigation. Retry uses the
    // already-authorized page, never a new sandbox or weaker frame permissions.
    await page.addInitScript(() => {
      if (window !== window.top) return;
      let first = true;
      addEventListener("message", e => {
        if (first && e.data?.studio === "editable") { first = false; e.stopImmediatePropagation(); }
      }, true);
    });
    const ran = builds;
    await page.evaluate(({ projectId, design, next, part }) => {
      const key = "studio:pending:" + JSON.stringify(["different-owner", projectId, design]);
      sessionStorage.setItem(key, JSON.stringify([{ commit: next, steps: [
        { path: ["variants", "a", "edits", part, "style", "fontSize"], value: 60 },
      ] }]));
    }, { projectId, design, next, part });
    await page.reload();
    await page.getByText("Opening component…").waitFor();
    await button("Retry preview").waitFor({ timeout: 20_000 });
    await button("Retry preview").click();
    await expectSize(title, 39);
    assert.equal(builds, ran);
    check();
    console.log("PASS missing frame handshake, visible retry and resumed hand edits");

    // Only a capture from another tab still references the removed paragraph.
    // Changes to the heading in that capture and the active version still fit.
    const paragraph = page.frameLocator(".object iframe").locator("p");
    const removed = (await paragraph.getAttribute("data-studio-part"))!;
    const capture: Capture = { id: "snapshot", name: "Original offer", at: 123,
      edits: { [part]: { style: { fontSize: 44 } }, [removed]: { text: "Last offer", style: { opacity: 0.6 } } } };
    await hostedSession(services, { action: "sync", projectId, designId: design, revision: (await record()).revision,
      steps: [{ path: ["captures", capture.id], value: capture }] });
    const previous = await record();
    push("c".repeat(40), source.replace("<p>Original copy</p>", "<aside>Updated</aside>"));
    await button("Studio OS · Project menu").click();
    await button("Open the code again").click();
    await consent.waitFor();
    assert.deepEqual(await consent.getByRole("list", { name: "Files left out" }).getByRole("listitem").allTextContents(),
      ["config/secrets.json", "public/renamed.json"], "The previous revision’s warning must not carry over");
    await button("Run & share newer code").click();
    await button("Retry opening").waitFor({ timeout: 100_000 });
    const values = page.getByLabel("Edits that no longer fit");
    assert.equal(await values.count(), 1, "A removed element in a capture must have reviewable values");
    const text = await values.inputValue();
    assert.match(text, /Original offer/);
    assert.match(text, /Last offer/);
    assert.doesNotMatch(text, /44px|39px|Private fixture/);
    await expectSize(title, 39);
    assert.deepEqual((await record()).doc, previous.doc);
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); });
    await button("Copy values").click();
    await until("manual copy fallback", () => values.evaluate((el: HTMLTextAreaElement) =>
      el.selectionStart === 0 && el.selectionEnd === el.value.length));
    await button("Open without these edits").click();
    await page.frameLocator(".object iframe").getByText("Updated").waitFor({ timeout: 100_000 });
    await expectSize(title, 39);
    assert.deepEqual(component.parse((await record()).doc).captures, [{ ...capture, edits: { [part]: capture.edits[part] } }]);
    check();
    console.log("PASS captured-only conflict, manual copy and explicit reopen preserve matching edits");

    // Both stores are full. A failed consolidation or later pagehide must
    // not delete either durable copy. Then recover with only local space.
    await page.evaluate(({ projectId, design, commit }) => {
      const prefix = "studio:unsaved:" + JSON.stringify(["fixture-owner", projectId, design]) + ":";
      for (const value of ["First", "Second"]) localStorage.setItem(prefix + crypto.randomUUID(),
        JSON.stringify([{ commit, steps: [{ path: ["variants", "a", "name"], value }] }]));
    }, { projectId, design, commit });
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if ((this === sessionStorage && key.startsWith("studio:pending:")) ||
            (this === localStorage && key.startsWith("studio:unsaved:") && !localStorage.getItem("test-durable-restored")))
          throw new DOMException("Full", "QuotaExceededError");
        set.call(this, key, value);
      };
    });
    const unread = (await journals()).sort();
    assert.equal(unread.length, 2);
    for (let reload = 0; reload < 2; reload++) {
      await page.reload();
      await page.getByText(/This tab can’t back up edits/).waitFor();
      assert.deepEqual((await journals()).sort(), unread);
    }
    await page.evaluate(() => localStorage.setItem("test-durable-restored", "true"));
    await page.reload();
    await page.getByText("Unsaved values", { exact: true }).click();
    const restored = await page.getByRole("alert").innerText();
    assert.match(restored, /First/);
    assert.match(restored, /Second/);
    assert.doesNotMatch(restored, /This tab can’t back up edits/);
    const merged = await journals();
    assert.equal(merged.length, 1);
    assert.deepEqual(JSON.parse(merged[0]).map((entry: unknown) => JSON.stringify([entry])).sort(), unread);
    check();
    console.log("PASS storage failure cannot discard the unsaved edits from closed tabs");
  } catch (error) {
    console.error("Last owner state", (await page.locator("body").innerText()).slice(0, 900), calls.slice(-10));
    throw error;
  } finally { await page.close(); }
}

async function main() {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  const engine = process.argv[2] ?? "chromium";
  assert(["chromium", "firefox", "webkit"].includes(engine));
  const browser = engine === "chromium" ? await launchBrowser() : await (engine === "firefox" ? firefox : webkit).launch();
  try {
    console.log("Hosted owner recovery", engine, browser.version());
    await journey(browser);
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
