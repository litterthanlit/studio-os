/** “What else changes?” in the two other places the editor opens: beside a chat, over stdio, and on the owner's Studio page.
 * The chat app, identity, GitHub and sandbox are simulated. Only this file's own sample code runs. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Browser, FrameLocator, Page } from "playwright";
import { ownerRequest } from "../../app/cloud/editor/request";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { openComponent } from "../../lib/editor/source/open";
import { testStore } from "../cloud/test-store";
import { evidence, launchBrowser, openChat, selectInArtboard } from "./browser";
import { launch } from "./local";
import { ownerPage } from "./owner-page";

const temporary: string[] = [];
const temp = () => { const it = realpathSync(mkdtempSync(join(tmpdir(), "studio-reach-host-"))); temporary.push(it); return it; };
const packages = (at: string) => {
  mkdirSync(join(at, "node_modules"));
  for (const it of readdirSync("node_modules")) if (!it.startsWith(".")) symlinkSync(resolve("node_modules", it), join(at, "node_modules", it));
};
const corner = (view: Page | FrameLocator, title: string, which: string, timeout = 500) =>
  view.frameLocator(`iframe[title="${title}, ${which}"]`).locator("button").first().evaluate((e) => getComputedStyle(e).borderTopLeftRadius, undefined, { timeout });
async function until(what: string, ready: () => Promise<boolean>) {
  for (const end = Date.now() + 15_000; Date.now() < end;) { if (await ready().catch(() => false)) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail(what);
}

async function chat(browser: Browser) {
  const folder = temp(), home = temp();
  cpSync("scripts/fixtures/editor/tailwind", folder, { recursive: true });
  packages(folder);
  const at = (file: string) => join(folder, file);
  writeFileSync(at("src/Billing.tsx"), `import { Button } from "./Button";\nexport function Billing() { return <section className="p-6"><h2>Billing</h2><Button>Pay now</Button></section>; }\n`);
  writeFileSync(at("src/main.tsx"), readFileSync(at("src/main.tsx"), "utf8").replace('import { Team }', 'import { Billing } from "./Billing";\nimport { Team }').replace("<Team />", "<><Team /><Billing /></>"));
  execFileSync("git", ["init", "-q"], { cwd: folder });
  const was = readFileSync(at("src/Button.tsx"), "utf8");
  const client = new Client({ name: "simulated-chat", version: "test" });
  await client.connect(new StdioClientTransport({ ...launch(folder), cwd: "/", env: { HOME: home, PATH: "/usr/bin:/bin" }, stderr: "inherit" }));
  const { tools } = await client.listTools();
  const uri = (tools.find((t) => t.name === "open_design_editor")!._meta!.ui as { resourceUri: string }).resourceUri;
  const { text: html } = (await client.readResource({ uri })).contents[0] as { text: string };
  const it = await openChat(browser, { html, call: (name, args) => client.callTool({ name, arguments: args }) }, { width: 1440, height: 900 });
  it.page.setDefaultTimeout(20_000);
  const { view, page } = it;
  const button = (name: string) => view.getByRole("button", { name, exact: true });
  try {
    const opened = await it.open({ component: { file: "src/Button.tsx" } }) as { structuredContent: { designId: string } };
    const { designId } = opened.structuredContent;
    // Reading and drawing the rest of the app is the panel's to ask for, and so is taking a change back.
    for (const step of ["reach", "draw", "undo"]) {
      const said = await client.callTool({ name: "app_keep_design", arguments: { projectId: "this-computer", designId, key: "guess", step, parts: [], places: [{ file: "src/Billing.tsx", name: "Billing" }] } });
      assert.match((said.content as { text: string }[])[0].text, /Only the person can do this/);
    }
    await button("Edit").click();
    await view.frameLocator(".object iframe").locator("button").waitFor();
    await page.waitForTimeout(500);
    const box = (await view.frameLocator(".object iframe").locator("button").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + 6);
    const panel = view.getByRole("region", { name: "What else changes?" });
    await panel.getByText("Button is also in 2 other places.").waitFor();
    await until("both places are drawn", async () => await corner(view, "Billing", "after") === "6px" && await corner(view, "Team", "after") === "6px");
    await view.getByLabel("Corners value", { exact: true }).fill("16");
    await page.keyboard.press("Enter");
    // A browser doesn't draw a frame that is scrolled away. It is right as soon as it can be seen.
    await panel.getByText("All of them change too.", { exact: false }).waitFor();
    await view.locator('iframe[title="Team, after"]').scrollIntoViewIfNeeded();
    await until("both follow the hand", async () => await corner(view, "Billing", "after") === "16px" && await corner(view, "Team", "after") === "16px");
    // The original frame mounts independently. Wait for its button, then check the first value.
    assert.equal(await corner(view, "Billing", "before", 15_000), "6px");
    await it.shot("chat-reach");
    await button("Keep").click();
    await button("Approve for 3 places").click({ timeout: 40_000 });
    await it.heard(/approved the change they kept/);
    await button("Write to my files").click();
    await view.locator(".else-wrote").getByText("All 3 places look like the version you approved.", { exact: false }).waitFor({ timeout: 40_000 });
    assert.notEqual(readFileSync(at("src/Button.tsx"), "utf8"), was);
    await button("Undo this change").click();
    await it.heard(/took their last change back out of the code/);
    assert.equal(readFileSync(at("src/Button.tsx"), "utf8"), was);
    assert.deepEqual([(await it.state()).refused, it.errors, it.requests], [[], [], []]);
  } catch (error) { await it.shot("missing"); throw error; }
  finally { await it.context.close(); await client.close(); }
}

/** A sandbox takes far longer than a save. The browser has to wait for it. */
async function patience() {
  const { fetch: realFetch, setTimeout: realTimer } = globalThis;
  const waits: number[] = [];
  globalThis.fetch = async () => new Response("{}");
  globalThis.setTimeout = ((run: () => void, ms: number) => (waits.push(ms), realTimer(run, ms))) as typeof setTimeout;
  try { for (const action of ["draw", "build", "sync"]) await ownerRequest({ action }, "token"); }
  finally { Object.assign(globalThis, { fetch: realFetch, setTimeout: realTimer }); }
  assert.equal(waits[0], waits[1], "Drawing other places gets as long as a build");
  assert.ok(waits[2] < waits[0]);
}

const screens = ["Checkout", "Profile", "Orders", "Help", "Gifts", "Offers"];
async function hosted(browser: Browser) {
  await patience();
  const commit = "a".repeat(40), origin = "https://studio.invalid", root = "web";
  const { db, auth, project, projectId } = await testStore(commit, "test/shop", root);
  const ownerId = await db.run(async (ctx) => (await ctx.db.get(projectId))!.ownerId);
  const owner = cloudStore(auth as never, project), agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const files: Record<string, string> = {
    ...Object.fromEntries(["package.json", "package-lock.json", "index.html"].map((it) => [it, readFileSync(join("scripts/cloud/runner/vite", it), "utf8")])),
    "src/Button.jsx": `export default function Button({ children }) { return <button style={{ borderRadius: 8, padding: 12 }}>{children}</button>; }\n`,
    ...Object.fromEntries(screens.map((it) => [`src/${it}.jsx`, `import Button from "./Button";\nconst title = { fontSize: 32 };\nexport default function ${it}() { return <main><h1 style={title}>${it}</h1><Button>${it} now</Button></main>; }\n`])),
    "src/main.jsx": `import { createRoot } from "react-dom/client";\n${screens.map((it) => `import ${it} from "./${it}";\n`).join("")}createRoot(document.getElementById("root")).render(<>${screens.map((it) => `<${it} />`).join("")}</>);\n`,
  };
  const source = Object.fromEntries(Object.entries(files).map(([file, text]) => [`${root}/${file}`, Buffer.from(text)]));
  let builds = 0, together = 0, most = 0;
  const services: WorkshopServices = {
    store: owner, origin, role: "owner", source: async () => source, head: async () => commit,
    build: async ({ files, repo, commit, rootPath, wanted }) => {
      builds++; most = Math.max(most, ++together);
      // Its own folder, as each has its own sandbox.
      const folder = temp();
      packages(folder);
      for (const [path, bytes] of Object.entries(files)) {
        const at = join(folder, path.slice(rootPath.length + 1));
        mkdirSync(dirname(at), { recursive: true });
        writeFileSync(at, bytes);
      }
      try { return await openComponent({ folder, repo, commit, root: rootPath, ...wanted }); } finally { together--; }
    },
  };
  const send = (body: object, role: "owner" | "agent" = "owner") => hostedSession({ ...services, role, store: role === "owner" ? owner : agent }, hostedRequest.parse({ projectId, ...body }));
  const { html, js } = await ownerPage();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: evidence ? 2 : 1, reducedMotion: "reduce" });
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => route.request().url() === origin + "/studio-os-mark.svg" ? route.fulfill({ path: "public/studio-os-mark.svg" })
    : route.request().url().startsWith(origin + "/cloud/editor?") ? route.fulfill({ contentType: "text/html", body: html }) : route.abort());
  await page.exposeFunction("post", (body: object) => send(body));
  await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, words: "checkout" }));
  await page.addScriptTag({ content: js });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Open my app").waitFor();
  const consent = await page.locator("form").innerText();
  await button("Open my app").click();
  const main = page.frameLocator(".object iframe").locator("button");
  await main.waitFor();
  const designId = new URL(page.url()).searchParams.get("designId")!;
  for (const body of [{ action: "reach", parts: [] }, { action: "draw", places: [{ file: "src/Help.jsx", name: "default" }] }])
    await assert.rejects(send({ designId, ...body }, "agent"), /signed-in owner/);
  await assert.rejects(send({ action: "undo", designId }), /drafts only/);
  await page.waitForTimeout(500);
  await selectInArtboard(page, main);
  const panel = page.getByRole("region", { name: "What else changes?" });
  await panel.getByText("Button is also in 5 other places.").waitFor();
  await page.waitForTimeout(500);
  assert.equal(builds, 1, "Naming the places costs nothing. Drawing them waits for the owner");
  if (evidence) await page.screenshot({ path: join(evidence, "hosted-ask.png") });
  await button("Show before and after").click();
  await until("four are drawn", async () => await corner(page, "Gifts", "after") === "8px");
  assert.deepEqual([builds, most], [5, 4]);
  await panel.getByText("Studio only draws the first 4 places here.", { exact: false }).first().waitFor();
  await page.getByLabel("Corners value", { exact: true }).fill("16");
  await page.keyboard.press("Enter");
  await until("a drawn place follows the hand", async () => await corner(page, "Gifts", "after") === "16px");
  const first = page.frameLocator('iframe[title="Gifts, after"]');
  assert.equal(await first.locator("button").evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight), true, "A page that starts with a margin isn't cut off");
  if (evidence) await page.screenshot({ path: join(evidence, "hosted-reach.png") });
  await button("Keep").click();
  await page.locator('.else-review[aria-busy="false"]').waitFor({ timeout: 40_000 });
  const row = page.locator(".else-review li").filter({ has: page.getByRole("heading", { name: "Gifts", exact: true }) });
  assert.equal(await row.getAttribute("data-state"), "changes");
  assert.match(await row.innerText(), /Built from the changed code/);
  assert.equal(await button("Approve").count() + await button("Write to my files").count(), 0, "Here it stays a draft");
  const { diff } = (await owner.draft(designId))!.change;
  assert.match(diff, /borderRadius: 16/);
  if (evidence) await page.screenshot({ path: join(evidence, "hosted-review.png") });
  // Both the draft and the comparison width belong to this Keep, even after
  // a resize. A long review shouldn't put that information below the fold.
  const dialog = page.getByRole("dialog");
  const width = await dialog.frameLocator(".pair iframe").first().locator("button").evaluate(() => innerWidth);
  const status = () => dialog.evaluate((review, width) => {
    const note = Array.from(review.querySelectorAll("p")).find(p => /draft saved in studio/i.test(p.innerText));
    if (!note || !/repository unchanged/i.test(note.innerText) || !note.innerText.includes(width + " px")) return false;
    const rect = note.getBoundingClientRect();
    return rect.height > 0 && rect.top >= review.getBoundingClientRect().top &&
      rect.bottom <= review.querySelector(".foot")!.getBoundingClientRect().top;
  }, width);
  const desktop = await status();
  const code = page.getByRole("region", { name: "Code changes" });
  const wraps = () => code.evaluate(pre => pre.scrollWidth <= pre.clientWidth);
  await button("View code").click();
  const desktopCode = await wraps();
  await button("Summary").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".quiet.widths").waitFor({ state: "detached" });
  const phone = await status();
  // The wide frame stays the same size, but each close-up should fit the phone.
  const fits = await row.locator(".else-crop").evaluateAll(crops => crops.length === 2 && crops.every(crop => {
    const bounds = crop.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth;
  }));
  if (evidence) await page.screenshot({ path: join(evidence, "hosted-review-phone.png") });
  await button("View code").click();
  const phoneCode = await wraps();
  await code.scrollIntoViewIfNeeded();
  if (evidence) await page.screenshot({ path: join(evidence, "hosted-code-phone.png") });
  // The wrapping is visual only. Copy exactly the generated patch.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText(text: string) { document.body.dataset.patch = text; } } });
  });
  await button("Copy for your coding agent").click();
  assert.equal(await page.locator("body").getAttribute("data-patch"), diff);
  assert.deepEqual({ desktop, phone, desktopCode, phoneCode }, { desktop: true, phone: true, desktopCode: true, phoneCode: true },
    "Show where Keep saved the draft and its preview width, and fit long code lines without sideways scrolling");
  assert(fits, "Both shared button previews must fit the screen, even for a desktop layout reviewed on the phone");
  await assert.rejects(send({ action: "draw", designId, change: "not-kept", places: [{ file: "src/Help.jsx", name: "default" }] }), /Keep this version again/);
  // Keep the first change, then try changing a style defined elsewhere.
  await button("Keep editing").click();
  const title = page.frameLocator(".object iframe").locator("h1");
  await selectInArtboard(page, title);
  // The button chosen before this has a type size too.
  await page.getByRole("complementary", { name: "Checkout" }).waitFor();
  const size = page.getByLabel("Type size value", { exact: true });
  const warning = page.locator(".inspector").getByText(/Keep may leave out/);
  const before = await warning.isVisible();
  if (evidence) await page.screenshot({ path: join(evidence, "runtime-styles-phone.png") });
  await size.fill("24");
  await size.press("Enter");
  await button("Keep").click();
  await dialog.locator(".code-left").waitFor();
  const partial = (await owner.draft(designId))!.change;
  assert.equal(partial.diff, diff, "A named style must not overwrite code or remove an earlier edit");
  assert.equal(partial.unresolved[0].field, "font-size");
  assert.match(await dialog.locator(".code-left").innerText(), /Checkout.*Type size/);
  if (evidence) await page.screenshot({ path: join(evidence, "partial-review-phone.png") });
  assert.deepEqual({ before, untouched: /private copy.*Your GitHub stays as it is/.test(consent) },
    { before: true, untouched: true }, "Say what happens to their GitHub beside the button, and warn before editing a style the writer cannot replace");
  assert.deepEqual(errors, []);
  await page.close();
}

async function main() {
  const browser = await launchBrowser();
  try {
    for (const [name, run] of Object.entries({ chat, hosted })) {
      if (process.argv[2] && process.argv[2] !== name) continue;
      await run(browser);
      console.log("ok", name);
    }
  } finally {
    await browser.close();
    for (const it of temporary) rmSync(it, { recursive: true, force: true });
  }
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
