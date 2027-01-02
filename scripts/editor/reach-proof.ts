/** “What else changes?” in the editor on this computer, on a small Next app with three screens that share a button.
 * From the first drag to the written files, and back again in one step. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { serveEditor } from "../../lib/editor/source/serve";
import { editorPage } from "../../prototypes/matter-editor/page.mjs";
import { evidence, launchBrowser, selectInArtboard } from "./browser";

const screen = (title: string, body: string, more = "") => `import Button from "../../components/Button";
${more}
export default function ${title.replace(/\W/g, "")}() {
  return (
    <main className="mx-auto max-w-sm p-6">
      <h1 className="text-2xl">${title}</h1>
      ${body}
    </main>
  );
}
`;
const app: Record<string, string> = {
  "package.json": `{ "name": "print-club", "private": true, "dependencies": { "next": "*", "react": "*" } }`,
  "postcss.config.mjs": `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
  "app/globals.css": `@import "tailwindcss";\n.primary { background: #2545b4; color: white; min-height: 48px; }\n.old button { border-radius: 8px !important; }\n`,
  "app/layout.jsx": `import "./globals.css";\nexport default function Layout({ children }) { return <html lang="en"><body>{children}</body></html>; }\n`,
  "app/page.jsx": `export default function Home() { return <h1>Print club</h1>; }\n`,
  "app/checkout/page.jsx": screen("Checkout", `<div id="actions" className="flex flex-col gap-1"><p>Your card was declined.</p><Button done="Paid">Pay $28.00</Button></div>`),
  "app/sign-up/page.jsx": screen("Sign up", `<Button done="Made">Create account</Button>`),
  "app/settings/page.jsx": screen("Settings", `<Button done="Saved">Save changes</Button>`),
  "app/account/page.jsx": `import { cookies } from "next/headers";\nimport Button from "../../components/Button";\nexport default async function Account() { await cookies(); return <Button done="Out">Sign out</Button>; }\n`,
  "components/Button.jsx": `"use client";
import { useState } from "react";

export default function Button({ children, done }) {
  const [on, set] = useState(false);
  return (
    <button type="button" className="primary w-full rounded-lg" onClick={() => set(!on)}>
      {on ? done : children}
    </button>
  );
}
`,
};

const temporary: string[] = [];
function project(more: Record<string, string> = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "studio-reach-")));
  temporary.push(folder);
  mkdirSync(join(folder, "node_modules"));
  for (const it of readdirSync("node_modules")) if (!it.startsWith(".")) symlinkSync(resolve("node_modules", it), join(folder, "node_modules", it));
  const write = (file: string, text: string) => (mkdirSync(dirname(join(folder, file)), { recursive: true }), writeFileSync(join(folder, file), text));
  for (const [file, text] of Object.entries({ ...app, ...more })) write(file, text);
  const read = (file: string) => readFileSync(join(folder, file), "utf8");
  const all = Object.keys({ ...app, ...more });
  const was = all.map(read);
  return { folder, read, write, changed: () => all.filter((f, i) => read(f) !== was[i]) };
}

async function open(browser: Browser, html: string, it: ReturnType<typeof project>, file: string, size = { width: 1720, height: 1000 }) {
  const server = await serveEditor({ folder: it.folder, file }, () => html);
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: evidence ? 2 : 1 });
  page.setDefaultTimeout(15_000);
  const problems: string[] = [], asked: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("request", (r) => r.method() === "POST" && asked.push(new URL(r.url()).pathname));
  // A slow first build can still be opening when the editor's hit area mounts.
  if (size.width === 390) await page.route("**/open", async route => {
    const reply = await route.fetch();
    await new Promise(resolve => setTimeout(resolve, 900));
    await route.fulfill({ response: reply });
  });
  await page.goto(server.url);
  const main = page.frameLocator(".object iframe");
  const pick = async (words: string) => {
    await main.getByText(words, { exact: true }).waitFor();
    await page.waitForTimeout(400);
    await selectInArtboard(page, main.getByText(words, { exact: true }));
  };
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  const place = (title: string) => page.locator(".else-place").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  const corner = (title: string, which: "before" | "after") => page.frameLocator(`iframe[title="${title}, ${which}"]`).locator("button").evaluate((e) => getComputedStyle(e).borderTopLeftRadius);
  const review = async () => {
    await button("Keep").click();
    await page.locator('.else-review[aria-busy="false"]').waitFor({ timeout: 40_000 });
    return page.getByRole("dialog");
  };
  const row = (title: string) => page.locator(".else-review li").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  const shot = async (name: string) => { if (evidence) await page.screenshot({ path: join(evidence, name + ".png") }); };
  return { page, main, pick, button, place, corner, review, row, shot, problems, asked, close: async () => { assert.deepEqual(problems, []); await page.close(); await server.close(); } };
}
/** Names, roles and contrast, as an automatic check sees them. */
async function readable(page: Page, where: string) {
  // Whatever just opened has finished fading in.
  await page.waitForTimeout(500);
  await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
  const found = await page.evaluate(async (where) => {
    const { violations } = await (window as unknown as { axe: { run(at: object, options: object): Promise<{ violations: { id: string; nodes: { html: string; failureSummary: string }[] }[] }> } }).axe
      .run({ include: [where], exclude: [["iframe"]] }, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"], iframes: false });
    return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 140) + " " + n.failureSummary).join(" | ")}`);
  }, where);
  assert.deepEqual(found, []);
}
const ready = (page: Page) => page.waitForFunction(() => document.querySelectorAll(".else-place figure iframe").length === 4);

async function everywhere(browser: Browser, html: string) {
  const it = project();
  const at = await open(browser, html, it, "app/checkout/page.jsx");
  const { page, button } = at;
  await at.pick("Pay $28.00");
  const panel = page.getByRole("region", { name: "What else changes?" });
  await panel.getByText("Button is also in 3 other places.").waitFor();
  await ready(page);
  assert.match(await panel.innerText(), /Not checked\s+Account\. It loads its data on a server/);
  assert.match(await panel.innerText(), /Home never uses it/);

  // Other screens follow the hand, and nothing is asked of the server while it moves.
  const track = (await page.locator(".tune:has(#s-radius) .matter-tray").boundingBox())!;
  const y = track.y + track.height / 2;
  const before = at.asked.length;
  await page.mouse.move(track.x + track.width * 0.17, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(track.x + track.width * (0.17 + i * 0.03), y);
  const moving = `${await page.locator("#s-radius").getAttribute("aria-valuenow")}px`;
  assert.notEqual(moving, "8px");
  for (const title of ["Sign up", "Settings"]) {
    for (let i = 0; i < 40 && (await at.corner(title, "after")) !== moving; i += 1) await page.waitForTimeout(25);
    assert.equal(await at.corner(title, "after"), moving, `${title} follows the drag`);
    assert.equal(await at.corner(title, "before"), "8px");
  }
  assert.equal(at.asked.length, before, "A drag builds and sends nothing");
  await page.mouse.up();
  await page.getByLabel("Corners value", { exact: true }).fill("16");
  await page.keyboard.press("Enter");
  await at.place("Settings").getByText("Corners 8 to 16 px. Nothing else moves.").waitFor();
  await panel.getByText("2 places change too.").waitFor();
  await readable(page, ".else");
  await at.shot("everywhere");
  assert.deepEqual(it.changed(), []);

  const dialog = await at.review();
  assert.equal(await dialog.getByRole("button", { name: "Approve for 3 places" }).count(), 1);
  for (const title of ["Sign up", "Settings"]) assert.match(await at.row(title).innerText(), /Corners 8 to 16 px\. Nothing else moves\.[\s\S]*Your saved code[\s\S]*Built from the changed code/);
  assert.match(await dialog.innerText(), /Not checked\s+Account/);
  await readable(page, ".dialog");
  await at.shot("review");
  // In the dark, by keyboard: closing the review goes back to the edit, and it is still there.
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.keyboard.press("t");
  await page.waitForTimeout(400);
  await readable(page, ".else");
  await at.shot("dark");
  await button(/^(?:Keep|Review)$/).click();
  await page.locator('.else-review[aria-busy="false"]').waitFor({ timeout: 40_000 });
  await readable(page, ".dialog");
  await at.shot("dark-review");
  assert.deepEqual(it.changed(), []);
  await button("Approve for 3 places").click();
  assert.deepEqual(it.changed(), [], "Approving writes nothing");
  await button("Write to my files").click();
  const wrote = page.locator(".else-wrote");
  await wrote.getByText("All 3 places look like the version you approved.", { exact: false }).waitFor({ timeout: 40_000 });
  assert.deepEqual(it.changed(), ["components/Button.jsx"], "One shared change is one edit in one file");
  assert.match(it.read("components/Button.jsx"), /className="primary w-full rounded-(?:2xl|\[16px\])"/);
  await at.shot("written");
  await button("Undo this change").click();
  await wrote.getByText("All 3 places look as before.", { exact: false }).waitFor({ timeout: 40_000 });
  assert.deepEqual(it.changed(), [], "One step puts every byte back");
  await at.close();
}

async function onlyHere(browser: Browser, html: string) {
  const it = project();
  const at = await open(browser, html, it, "app/checkout/page.jsx");
  const { page, button } = at;
  await at.pick("Pay $28.00");
  await ready(page);
  await page.getByLabel("Corners value", { exact: true }).fill("16");
  await page.keyboard.press("Enter");
  await at.place("Settings").getByText("Corners 8 to 16 px.", { exact: false }).waitFor();
  // The look already chosen goes along, and it is one step to undo.
  await button("Only here").click();
  await at.place("Settings").getByText("Stays as it is.").waitFor();
  await page.getByText("None of them change.").waitFor();
  assert.equal(await at.main.locator("button").evaluate((e) => getComputedStyle(e).borderTopLeftRadius), "16px");
  assert.equal(await at.corner("Sign up", "after"), "8px");
  await at.shot("only-here");
  await button("Undo (⌘Z)").click();
  await at.place("Settings").getByText("Corners 8 to 16 px.", { exact: false }).waitFor();
  await button("Redo (⇧⌘Z)").click();

  const dialog = await at.review();
  for (const title of ["Sign up", "Settings"]) assert.equal(await at.row(title).getAttribute("data-state"), "same");
  assert.match(await dialog.innerText(), /Every other place it is used stayed as it was|Every other place it is used stays as it was/);
  assert.equal(await dialog.getByRole("button", { name: "Approve", exact: true }).count(), 1);
  await at.shot("only-here-review");
  await button("Approve").click();
  await button("Write to my files").click();
  await page.locator(".else-wrote").getByText("All 3 places", { exact: false }).waitFor({ timeout: 40_000 });
  assert.deepEqual(it.changed().sort(), ["app/checkout/page.jsx", "components/Button.jsx"]);
  assert.match(it.read("app/checkout/page.jsx"), /<Button style=\{\{ borderRadius: 16 \}\} done="Paid">/);
  assert.match(it.read("components/Button.jsx"), /\{ children, done, style \}/);
  // Someone else's work since then is worth more than an undo.
  it.write("components/Button.jsx", it.read("components/Button.jsx") + "// mine\n");
  await button("Undo this change").click();
  await page.getByText("so nothing was taken back", { exact: false }).waitFor();
  assert.match(it.read("app/checkout/page.jsx"), /borderRadius: 16/);
  assert.match(it.read("components/Button.jsx"), /\/\/ mine/);
  await at.close();
}

/** A shared edit that doesn't arrive everywhere has to fail the check, however good it looked on screen. */
async function oneLeftBehind(browser: Browser, html: string) {
  const it = project({ "app/settings/page.jsx": app["app/settings/page.jsx"].replace("<main className=\"", "<main className=\"old ") });
  const at = await open(browser, html, it, "app/checkout/page.jsx");
  await at.pick("Pay $28.00");
  await ready(at.page);
  await at.page.getByLabel("Corners value", { exact: true }).fill("16");
  await at.page.keyboard.press("Enter");
  const dialog = await at.review();
  assert.equal(await at.row("Settings").getAttribute("data-state"), "differs");
  assert.match(await at.row("Settings").innerText(), /isn’t what you saw\. Corners 16 to 8 px/);
  assert.equal(await at.row("Sign up").getAttribute("data-state"), "changes");
  assert.equal(await dialog.getByRole("button", { name: /^Approve for/ }).count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Approve anyway" }).count(), 1);
  await at.shot("left-behind");
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** A change that belongs to one screen says so, and a component on its own shows every screen that has it. */
async function oneScreen(browser: Browser, html: string) {
  const it = project();
  const at = await open(browser, html, it, "app/checkout/page.jsx");
  await at.main.locator("button").waitFor();
  // The space between the two belongs to the box around them. On a whole page it is too thin to aim at, so use the list.
  await at.button("Layers (L)").click();
  await at.page.getByRole("treeitem", { name: "Box" }).getByText("Box", { exact: true }).first().click();
  // Studio's own Layout block, with a field for each way.
  await at.page.getByLabel("Column gap", { exact: true }).fill("8");
  await at.page.getByLabel("Row gap", { exact: true }).fill("8");
  await at.page.keyboard.press("Enter");
  await at.page.getByText("Nothing. Only Checkout uses this", { exact: false }).waitFor();
  const dialog = await at.review();
  assert.match(await dialog.innerText(), /Nothing else in your app uses this\.[\s\S]*Compared at 1440 px wide/);
  await at.button("Approve").click();
  await at.button("Write to my files").click();
  await at.page.locator(".else-wrote").getByText("Checked again from your files. It looks", { exact: false }).waitFor({ timeout: 40_000 });
  assert.deepEqual(it.changed(), ["app/checkout/page.jsx"]);
  assert.match(it.read("app/checkout/page.jsx"), /flex flex-col gap-2/);
  await at.close();

  const phone = await open(browser, html, project(), "components/Button.jsx", { width: 390, height: 844 });
  await phone.main.locator("button").waitFor();
  await phone.page.getByText("Opening component…").waitFor({ state: "hidden" });
  assert.ok(await phone.main.locator("button").isVisible(), "The mobile component must be ready before selection");
  await phone.page.locator(".code-hit").click();
  const panel = phone.page.getByRole("region", { name: "What else changes?" });
  await panel.getByText("Button is also in 4 other places.").waitFor();
  await phone.page.waitForFunction(() => document.querySelectorAll(".else-place figure iframe").length === 6);
  await panel.scrollIntoViewIfNeeded();
  await phone.shot("phone");
  const edge = (await phone.page.locator(".else-crop").first().boundingBox())!;
  assert.ok(edge.x >= 16 && edge.x + edge.width <= 390 - 16, "On a phone the whole picture fits");
  assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await phone.button("Only here").count(), 0, "On its own there is no here");
  await phone.close();
}

/** A single source edit can change several things on one screen, even beyond the phone viewport. */
async function repeated(browser: Browser, html: string) {
  const file = "app/plans/page.jsx";
  const it = project({ [file]: screen("Plans", `
    <div style={{ display: "flex", gap: 16 }}>
      {["Taster", "Monthly", "Yearly"].map(plan =>
        <button key={plan} className="primary" style={{ borderRadius: 999, minWidth: 180, height: 48 }}>{plan}</button>)}
    </div>
    {["Two teas", "Four teas"].map(detail => <p key={detail} style={{ fontSize: 16 }}>{detail}</p>)}`) });
  const at = await open(browser, html, it, file, { width: 390, height: 844 });
  const { page, button } = at;
  await at.pick("Taster");
  await page.locator(".inshead").getByText(/3 on screen/).waitFor();
  async function checkScope(count: number) {
    // The full explanation is below the fold. Make the effect clear before the first edit.
    const header = page.locator(".inshead p");
    assert.match(await header.innerText(), new RegExp(`Edits affect all ${count} on screen`));
    assert.equal(await header.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
    }), true, "The repeated selection warning must be visible without scrolling");
  }
  await checkScope(3);
  await page.locator(".inspector .else").getByText(/all 3 copies on this screen/).waitFor();
  // The actual app overflows. Keep the copy count, but never draw its outlines on Studio.
  const copies = page.locator(".code-copy:visible");
  assert.equal(await copies.count(), 1, "The third button is entirely outside the phone");
  async function checkEdges() {
    const borders = await page.locator(".code-copy:visible, .selection-frame, .selection").evaluateAll(nodes => {
      const frame = document.querySelector(".object iframe")!.getBoundingClientRect();
      return nodes.map(node => {
        const box = node.getBoundingClientRect();
        return Math.max(frame.left - box.left, box.right - frame.right);
      });
    });
    assert.equal(borders.length, 3);
    for (const by of borders) assert(by <= 4.1, "The outline crosses the phone edge by " + by + " px");
  }
  await checkEdges();
  assert.equal(await page.locator(".selection .handle:visible").count(), 4);
  await at.pick("Monthly");
  await page.waitForFunction(() => document.querySelectorAll(".selection .handle").length > 0 &&
    document.querySelectorAll(".selection .handle.ne, .selection .handle.se").length === 0);
  await checkEdges();
  assert.equal(await page.locator(".selection .handle:visible").count(), 2);
  await page.locator(".selection .handle.nw").click({ trial: true });
  await at.shot("repeated-selection");
  await page.getByLabel("Corners value", { exact: true }).fill("9");
  await page.keyboard.press("Enter");
  const review = await at.review();
  const built = page.frameLocator(".pair iframe").last().locator("button");
  await built.last().waitFor();
  assert.deepEqual(await built.evaluateAll(nodes => nodes.map(el => [
    getComputedStyle(el).borderTopLeftRadius, el.getBoundingClientRect().left < innerWidth,
  ])), [["9px", true], ["9px", true], ["9px", false]]);
  assert.match(await review.innerText(), /1 change in 1 file/);
  const corners = review.locator(".diffrow", { hasText: "Corners" });
  assert.match(await corners.innerText(), /3 copies on this screen/);
  assert.match(await review.locator(".else-review").innerText(), /no other pages or components/i);
  assert.doesNotMatch(await review.innerText(), /Nothing else in your app/);
  await at.shot("repeated-phone");

  // The next review must count each edit independently of the current selection.
  await button("Keep editing").click();
  await page.setViewportSize({ width: 1366, height: 844 });
  await at.pick("Two teas");
  await page.locator(".inshead").getByText(/2 on screen/).waitFor();
  await checkScope(2);
  await page.getByLabel("Type size value", { exact: true }).fill("20");
  await page.keyboard.press("Enter");
  // Next to its controls, and not in a window of its own, a page is compared for as long as the button is held.
  await page.setViewportSize({ width: 768, height: 844 });
  const original = button("Hold for the original (O)");
  assert.match(await original.innerText(), /hold.*original/i, "The button itself must explain that comparison lasts while held");
  const prior = at.main.getByText("Two teas", { exact: true });
  const expectSize = (px: number) => prior.evaluate(async (element, size) => {
    const end = performance.now() + 5000;
    while (getComputedStyle(element).fontSize !== size + "px") {
      if (performance.now() > end) throw Error("The example text did not reach " + size + " px");
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }, px);
  await expectSize(20);
  await original.focus();
  await page.keyboard.down("Space");
  await expectSize(16);
  await page.keyboard.up("Space");
  await expectSize(20);
  // A key released over the next button no longer reaches Original.
  await page.keyboard.down("Space");
  await expectSize(16);
  await page.keyboard.press("Tab");
  await page.keyboard.up("Space");
  assert.equal(await original.getAttribute("aria-pressed"), "false", "Leaving the button must end the comparison");
  await expectSize(20);
  await page.setViewportSize({ width: 1366, height: 844 });
  await at.review();
  assert.match(await corners.innerText(), /3 copies on this screen/);
  assert.match(await review.locator(".diffrow", { hasText: "Type size" }).innerText(), /2 copies on this screen/);
  await at.shot("repeated-desktop");
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** The selected button and its neighbour change even when the first copy is already that size. */
async function repeatedSize(browser: Browser, html: string) {
  const file = "app/plans/page.jsx";
  const it = project({
    [file]: screen("Plans", `<div>{["Taster", "Monthly", "Yearly"].map(plan =>
      <button key={plan} style={{ display: "block" }}>{plan}</button>)}</div>`),
    "app/globals.css": app["app/globals.css"] + `@layer base {
      button { width: 140px; height: 48px; min-width: 80px; min-height: 20px; max-width: 320px; max-height: 96px; }
      button:first-child { width: 180px; height: 64px; min-width: 90px; min-height: 24px; max-width: 280px; max-height: 80px; aspect-ratio: 16/9; }
    }`,
  });
  const at = await open(browser, html, it, file, { width: 1366, height: 844 });
  const { page, button } = at;
  await at.pick("Monthly");
  await button("All properties").click();
  const set = async (label: string, value: number) => {
    const field = page.locator(".editor-inspector").getByLabel(label, { exact: true });
    await field.fill(String(value));
    await field.blur();
  };
  await set("Width", 180);
  const review = await at.review();
  const widths = async (side: number) => {
    const buttons = page.frameLocator(".pair iframe").nth(side).locator("button");
    await buttons.last().waitFor();
    return buttons.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().width));
  };
  assert.deepEqual(await widths(0), [180, 140, 140]);
  await at.shot("repeated-width");
  assert.deepEqual(await widths(1), [180, 180, 180], await review.innerText());
  assert.match(await review.innerText(), /1 change in 1 file/);
  assert.match(await review.locator(".diffrow").innerText(), /2 copies on this screen\s+Width\s+140px\s+to\s+180px/);
  await button("Keep editing").click();

  await set("Height", 64);
  await button("Min, max and ratio").click();
  await set("Min width", 90);
  await set("Min height", 24);
  await set("Max width", 280);
  await set("Max height", 80);
  await page.getByLabel("Aspect ratio", { exact: true }).selectOption("16/9");
  await at.review();
  await at.shot("repeated-size");
  assert.match(await review.innerText(), /7 changes in 1 file/);
  for (const label of ["Width", "Height", "Min width", "Min height", "Max width", "Max height", "Aspect ratio"]) {
    const row = review.locator(".diffrow", { hasText: new RegExp(label) });
    assert.match(await row.innerText(), /2 copies on this screen/, label);
  }
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** A matching first copy must never stand in for the changed code on the remaining buttons. */
async function repeatedSizeConflict(browser: Browser, html: string) {
  const file = "app/plans/page.jsx";
  const it = project({
    [file]: screen("Plans", `<div>{["Taster", "Monthly", "Yearly"].map(plan =>
      <button key={plan} className="primary">{plan}</button>)}</div>`),
    "app/globals.css": app["app/globals.css"] + "button { width: 140px; } button:first-child { width: 180px; }",
  });
  const at = await open(browser, html, it, file);
  await at.pick("Monthly");
  await at.button("All properties").click();
  const field = at.page.locator(".editor-inspector").getByLabel("Width", { exact: true });
  await field.fill("180");
  await field.blur();
  const review = await at.review();
  await at.shot("repeated-width-conflict");
  assert.match(await review.innerText(), /1 change in 1 file/);
  assert.match(await review.locator(".else-wrong").innerText(), /isn’t what you saw/);
  assert.doesNotMatch(await review.innerText(), /copies on this screen/);
  assert.equal(await at.button("Approve anyway").count(), 1);
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** The last copy can lose a style even when every copy inside the scan limit matches. */
async function repeatedLimit(browser: Browser, html: string) {
  const file = "app/plans/page.jsx";
  const it = project({
    [file]: screen("Plans", `{Array.from({ length: 1501 }, (_, i) =>
      <button key={i} style={{ fontSize: 16, width: 64, height: 36, verticalAlign: "top" }}>{i + 1}</button>)}`),
    "app/globals.css": app["app/globals.css"] + "button:last-child { font-size: 16px !important; }",
  });
  const at = await open(browser, html, it, file);
  const { page, button } = at;
  await at.pick("1");
  await page.getByLabel("Type size value", { exact: true }).fill("20");
  await page.keyboard.press("Enter");
  const review = await at.review();
  const sizes = async (frame: string) => {
    const buttons = page.frameLocator(frame).locator("button");
    await buttons.last().waitFor();
    return buttons.evaluateAll(nodes => [nodes.length, getComputedStyle(nodes[0]).fontSize, getComputedStyle(nodes.at(-1)!).fontSize]);
  };
  assert.deepEqual(await sizes(".object iframe"), [1501, "20px", "20px"]);
  assert.deepEqual(await sizes('.pair iframe[title="Built with the change"]'), [1501, "20px", "16px"]);
  await review.locator(".else-review").scrollIntoViewIfNeeded();
  await at.shot("repeated-limit");
  const words = await review.innerText();
  assert.match(words, /Not checked\s+Plans\s+Only the first 1,500 elements were compared\./);
  assert.match(words, /Check your edit in the app/);
  assert.doesNotMatch(words, /copies on this screen|Compared at|Built and compared with what you made/);
  assert.equal(await button("Approve").count(), 1);
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** At the limit the whole screen is checked. One more element on the fresh run makes it incomplete. */
async function afterTruncated(browser: Browser, html: string) {
  const file = "app/plans/page.jsx";
  const it = project({ [file]: screen("Plans", `{Array.from({ length: 1498 }, (_, i) =>
    <button key={i} style={{ fontSize: 16, width: 64, height: 36 }}>{i + 1}</button>)}`) });
  const at = await open(browser, html, it, file);
  const { page, button } = at;
  await at.pick("1");
  const parts = at.main.locator("[data-studio-part],[data-studio-use]");
  assert.equal(await parts.count(), 1500);
  await page.getByLabel("Type size value", { exact: true }).fill("20");
  await page.keyboard.press("Enter");
  const review = await at.review();
  assert.match(await review.innerText(), /Built and compared with what you made/);
  await button("Approve").click();
  await page.route("**/open", async route => {
    const reply = await route.fetch();
    const fresh = await reply.json();
    fresh.html = fresh.html.replace("</body>", '<span hidden data-studio-part="extra"></span></body>');
    await route.fulfill({ response: reply, json: fresh });
  }, { times: 1 });
  await button("Write to my files").click();
  const wrote = page.locator(".else-wrote");
  await wrote.getByText(/Checked again|couldn’t compare|Look at |1,500 elements/).waitFor({ timeout: 40_000 });
  assert.equal(await parts.count(), 1501);
  await at.shot("after-truncated");
  assert.match(await wrote.innerText(), /Only the first 1,500 elements were compared\./);
  assert.doesNotMatch(await wrote.innerText(), /looks like the version you approved|All \d+ places/);
  await button("Undo this change").click();
  await wrote.getByText(/Checked again from your files\. It looks as before\./).waitFor({ timeout: 40_000 });
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** A truncated usage response must not make a local Write claim that zero places matched. */
async function afterFailedRead(browser: Browser, html: string) {
  const it = project();
  const at = await open(browser, html, it, "app/checkout/page.jsx");
  const { page, button } = at;
  await page.route("**/reach", route => route.fulfill({ contentType: "application/json", body: "{" }));
  await at.pick("Pay $28.00");
  await button("Check again").waitFor();
  await page.getByLabel("Corners value", { exact: true }).fill("16");
  await page.keyboard.press("Enter");
  const dialog = await at.review();
  assert.match(await dialog.innerText(), /Not checked\s+The rest of your app/);
  assert.match(await dialog.innerText(), /Compared at 1440 px wide/);
  await button("Approve").click();
  // Changing the size of the editor cannot change what was approved.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".quiet.widths").waitFor({ state: "detached" });
  await page.evaluate(() => {
    const widths: number[] = [];
    new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (node instanceof HTMLIFrameElement && node.getAttribute("aria-hidden") === "true")
          widths.push(node.clientWidth);
      }
      document.body.dataset.comparisons = widths.join(",");
    }).observe(document.body, { childList: true });
  });
  await button("Write to my files").click();
  const wrote = page.locator(".else-wrote");
  await button("Undo this change").waitFor();
  await wrote.getByText("Checked again from your files.", { exact: false }).waitFor();
  assert.deepEqual(it.changed(), ["components/Button.jsx"]);
  const status = await wrote.innerText();
  assert.doesNotMatch(status, /All 0 places/);
  assert.match(status, /Checked again from your files. It looks like the version you approved/);
  assert.match(status, /unchecked|couldn.t check|not checked|haven.t checked/i);
  await button("Undo this change").click();
  await wrote.getByText("Checked again from your files. It looks as before.", { exact: false }).waitFor();
  assert.deepEqual(it.changed(), []);
  assert.equal(await page.locator("body").getAttribute("data-comparisons"), "1440,1440,1440,1440",
    "Recheck the file and Undo at the width of the approved comparison");
  await at.close();
}

/** The words and the box can both match while the file's fresh run hides the approved heading. */
async function afterHiddenWords(browser: Browser, html: string) {
  const it = project();
  const at = await open(browser, html, it, "app/checkout/page.jsx");
  const { page, button } = at;
  await at.pick("Checkout");
  const words = page.getByRole("textbox", { name: "Words", exact: true });
  await words.fill("Your order");
  await words.press("Tab");
  await at.main.getByText("Your order").waitFor();
  assert.match(await (await at.review()).innerText(), /Built and compared with what you made/);
  await button("Approve").click();
  await page.route("**/open", async route => {
    const reply = await route.fetch();
    const fresh = await reply.json();
    fresh.html = fresh.html.replace("</head>", "<style>h1{visibility:hidden}</style></head>");
    await route.fulfill({ response: reply, json: fresh });
  }, { times: 1 });
  await button("Write to my files").click();
  const wrote = page.locator(".else-wrote");
  await wrote.getByText(/Look at |Checked again|couldn’t compare/).waitFor();
  assert.match(it.read("app/checkout/page.jsx"), /Your order/);
  assert.equal(await at.main.locator("h1").evaluate(e => getComputedStyle(e).visibility), "hidden");
  assert.match(await wrote.innerText(), /Look at Checkout\. It isn’t like the version you approved/);
  await button("Undo this change").click();
  await wrote.getByText("Checked again from your files. It looks as before.", { exact: false }).waitFor();
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** A failed rebuild after Write leaves an unchecked screen. It is not evidence that the file looks wrong. */
async function afterFailedDraw(browser: Browser, html: string) {
  const it = project();
  const at = await open(browser, html, it, "app/checkout/page.jsx");
  const { page, button } = at;
  await at.pick("Pay $28.00");
  await ready(page);
  await page.getByLabel("Corners value", { exact: true }).fill("16");
  await page.keyboard.press("Enter");
  await at.review();
  await button("Approve for 3 places").click();
  await page.route("**/draw", route => route.fulfill({ json: [
    { ok: false, why: "Studio took too long to rebuild this screen." },
    { ok: false, why: "Studio couldn’t open this page." },
  ] }));
  await button("Write to my files").click();
  const wrote = page.locator(".else-wrote");
  await wrote.getByText(/Look at |Checked again|couldn’t compare/).waitFor();
  const status = await wrote.innerText();
  assert.doesNotMatch(status, /Look at |isn’t like|All 3/);
  assert.match(status, /Checked again from your files. It looks like the version you approved/);
  assert.match(status, /not checked/);
  assert.deepEqual(it.changed(), ["components/Button.jsx"]);
  await page.unroute("**/draw");
  await button("Undo this change").click();
  await wrote.getByText("All 3 places look as before.", { exact: false }).waitFor({ timeout: 40_000 });
  assert.deepEqual(it.changed(), []);
  await at.close();
}

/** Words that several screens share change on all of them, whether they are written in the shared part or handed to one inside it. */
async function sharedWords(browser: Browser, html: string) {
  const it = project({
    "components/Link.jsx": `export default function Link({ children }) { return <a href="#">{children}</a>; }\n`,
    "components/Note.jsx": `import Link from "./Link";\nexport default function Note() { return <footer><p>Free returns</p><Link>Read more</Link></footer>; }\n`,
    "app/checkout/page.jsx": `import Note from "../../components/Note";\nexport default function Checkout() { return <main><h1>Checkout</h1><Note /></main>; }\n`,
    "app/sign-up/page.jsx": `import Note from "../../components/Note";\nexport default function SignUp() { return <main><h1>Sign up</h1><Note /></main>; }\n`,
  });
  // On a laptop some of the other places are below the fold, where the browser draws no frames.
  const at = await open(browser, html, it, "app/checkout/page.jsx", { width: 1440, height: 700 });
  for (const [was, now] of [["Free returns", "Free returns for a year"], ["Read more", "How it works"]]) {
    await at.main.getByText(was, { exact: true }).waitFor();
    await at.page.waitForTimeout(400);
    await selectInArtboard(at.page, at.main.getByText(was, { exact: true }), 2);
    // The box of the part before stays until this one is chosen.
    await at.page.waitForFunction((words) => document.activeElement instanceof HTMLInputElement && document.activeElement.value === words, was);
    // Still typing, so nothing has said that the edit is finished.
    await at.page.keyboard.type(now);
    const card = at.place("Sign up");
    await card.getByText(`Words ${was} to ${now}`, { exact: false }).waitFor();
  }
  const dialog = await at.review();
  assert.match(await at.row("Sign up").innerText(), /Words Free returns to Free returns for a year/);
  assert.match(await dialog.innerText(), /Read more[\s\S]*How it works/);
  await at.button("Approve for 2 places").click();
  await at.close();
}

async function main() {
  const browser = await launchBrowser();
  try {
    const html = await editorPage({ entry: "code.jsx", title: "Reach", connect: "'self'" });
    const only = process.argv[2];
    for (const [name, run] of Object.entries({ everywhere, onlyHere, oneLeftBehind, oneScreen, repeated, repeatedSize, repeatedSizeConflict, repeatedLimit, afterTruncated, sharedWords, afterFailedRead, afterFailedDraw, afterHiddenWords })) {
      if (only && only !== name) continue;
      await run(browser, html);
      console.log("ok", name);
    }
  } finally {
    await browser.close();
    for (const at of temporary) rmSync(at, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
