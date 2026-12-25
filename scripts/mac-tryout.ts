/** The page people try Studio on: what was kept lasts until they start over, and the app they chose is the one that opens. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser, Page } from "playwright";
import { inPage, sleep, within } from "./fixtures/mac-app";

const PAGE = "https://tryout.test/";

export async function tryoutChecks(browser: Browser, shots?: string) {
  const { buildTryout } = await import("../packages/mac/tryout/build.mjs");
  const out = await mkdtemp(path.join(tmpdir(), "studio-tryout-proof-"));
  const asked: string[] = [];
  const wrong: string[] = [];
  try {
    const html = await readFile(await buildTryout({ out }), "utf8");
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    page.on("console", (message) => { if (message.type() === "error") wrong.push(message.text()); });
    page.on("pageerror", (error) => wrong.push(error.message));
    await page.route("**/*", (route) => {
      if (route.request().url() === PAGE) return route.fulfill({ contentType: "text/html", body: html });
      asked.push(route.request().url());
      return route.abort();
    });
    await page.goto(PAGE);
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: path.join(shots, `tryout-${name}.png`) }); };
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const shop = page.frameLocator("#shop");
    /** What the button in the shop looks like, which is what was kept. */
    const button = () => shop.locator(".order").evaluate((element) => { const { boxShadow, borderRadius } = getComputedStyle(element); return `${borderRadius} ${boxShadow}`; });
    const opened = (name: string) => arrived(page, name);

    await page.getByText("The shop, the agent and saving are simulated").waitFor();
    await page.getByRole("heading", { name: "Hello. Which app are you working on?" }).waitFor();
    await page.locator("label").filter({ hasText: "dashboard" }).click();
    await shot("picker");
    await press("Run dashboard");
    await press("Use Claude Code");
    await opened("dashboard");
    await shot("open");
    const plain = await button();

    // The layer that runs in someone's own app, used as they would.
    const studio = await inPage(page, true);
    await studio.click("button", /^Change something$/);
    const at = (await shop.locator(".order").boundingBox())!;
    const middle = [at.x + at.width / 2, at.y + at.height / 2] as const;
    await page.mouse.click(...middle);
    await studio.find("dialog", /^Change/);
    await page.keyboard.type("Make it feel friendlier");
    await page.keyboard.press("Enter");
    await studio.click("radio", /Made to be pressed/);
    await within(async () => (await button()) !== plain, "B never showed.");
    const untouched = await button();
    await page.mouse.move(...middle);
    await page.mouse.down();
    await page.mouse.move(middle[0], middle[1] + 20, { steps: 4 });
    await page.mouse.move(middle[0], middle[1] + 90, { steps: 8 });
    await page.mouse.up();
    await within(async () => (await button()) !== untouched, "B was never shaped.");
    await studio.click("button", /^Keep B$/);
    await studio.find("StaticText", /Made to be pressed/);
    await sleep(400);
    const shaped = await button();
    assert.notEqual(shaped, untouched);
    assert.notEqual(shaped, plain);
    await shot("kept");

    await press("Open it the next day");
    await page.getByRole("status").getByText("Whatever you kept is still there.").waitFor();
    // Not the window that is still closing.
    await page.getByText("Starting dashboard").waitFor();
    await opened("dashboard");
    assert.equal(await button(), shaped, "B is there as it was shaped.");
    await sleep(600);
    await shot("next-day");
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await sleep(500);
    await within(async () => (await button()) === shaped, "Loading the page again lost what was kept.");

    await press("Start over and forget what you kept");
    await page.getByRole("status").getByText("Everything you kept is gone.").waitFor();
    await page.getByRole("heading", { name: "Hello. Which app are you working on?" }).waitFor();
    // The same folder, because each keeps its own.
    await page.locator("label").filter({ hasText: "dashboard" }).click();
    await press("Run dashboard");
    await press("Set up later");
    await opened("dashboard");
    assert.equal(await button(), plain, "Starting over clears what was kept.");
    await context.close();
    assert.deepEqual([asked, wrong], [[], []], "The page needs nothing but itself.");
    console.log("[proof] the try-out: what was kept lasts to the next day with its shape, starting over clears it, and the chosen app is the one that opens");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

async function arrived(page: Page, name: string) {
  await page.locator("#shop:not([hidden])").waitFor({ timeout: 10_000 });
  await page.locator("header").getByText(name, { exact: true }).waitFor();
  await page.frameLocator("#shop").locator(".order").waitFor();
}
