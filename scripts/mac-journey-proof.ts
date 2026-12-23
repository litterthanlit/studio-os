/**
 * The whole first use, in the real window: from choosing an app to an idea kept and still there the next day. Then the two ways
 * it can go wrong, a save in the person's editor while an idea shows and Studio being killed. The agent and the website are stand-ins.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { alive, inPage, ready, SHOP, sleep, stage, within } from "./fixtures/mac-app";

async function main() {
  if (!await ready("Mac journey proof")) return;
  const { home, shop, write, git, css, notes, serverPid, running, now, launch, askFor, clear } = await stage();
  write("shapes", "");
  write("code/shop/package.json", JSON.stringify({ ...JSON.parse(SHOP["package.json"]), devDependencies: { vite: "*" } }));
  write("code/shop/node_modules/.keep", "");
  write("code/shop/.gitignore", "node_modules\n");
  // The button places an order. Trying ideas on it must never do that.
  write("code/shop/app.js", `${SHOP["app.js"]}document.querySelector(".order").addEventListener("click", () => { localStorage.orders = Number(localStorage.orders ?? 0) + 1; });\n`);
  git("add", "-A");
  git("commit", "-qm", "vite");
  // The dev server may load the page again at any moment. The count outlives that.
  const orders = async (page: Page) => Number(await within(() => page.evaluate(() => String(localStorage.orders ?? 0)), "Their page never came back."));
  const corner = (page: Page) => page.getByRole("button", { name: "Order now" }).evaluate((button) => getComputedStyle(button).borderRadius);
  const wears = (page: Page, radius: string, what: string) => within(async () => await corner(page) === radius, `${what}: the button never had ${radius}.`);
  const shows = async (page: Page, name: RegExp, radius: string) => {
    await (await inPage(page)).click("radio", name);
    await wears(page, radius, String(name));
  };
  const answers = async ({ see, ui }: Awaited<ReturnType<typeof launch>>) => {
    await see(/Answer below\./);
    await ui.locator("#view-agent textarea").press("y");
  };
  const agents = () => notes().filter(({ started }) => started).map(({ pid }) => Number(pid));
  const ended = (what: string) => within(() => [...running, ...agents()].every((each) => !alive(each)), `${what} left something running.`, 5000);

  try {
    const first = await launch();
    await first.see("Which app are you working on?");
    await first.see(/Runs npm run dev in this folder/);
    await first.shot("choose the app");
    assert.ok(!existsSync(path.join(home, "server.pid")), "Nothing runs before they say so.");
    await first.ui.getByRole("button", { name: "Run shop", exact: true }).click();
    await first.see("Who makes your ideas?");
    await first.ui.getByRole("button", { name: "Use Claude Code" }).click();
    const page = await first.theirs();
    const studio = await inPage(page);
    await studio.find("button", /^Change something$/);
    running.add(serverPid());
    await answers(first);
    await first.shot("their app");
    console.log("  they chose the app and its command, and their agent is connected");

    const start = css();
    await askFor(page, "Make it softer");
    for (const name of [/Round 1/, /Round 2/, /Round 3/]) await studio.find("radio", name);
    assert.equal(css(), start);
    await first.shot("three ideas");
    await shows(page, /Round 2/, "14px");
    // Held first, then dragged. Down is rounder.
    const button = (await page.getByRole("button", { name: "Order now" }).boundingBox())!;
    const [x, y] = [button.x + button.width / 2, button.y + button.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await sleep(600);
    await page.mouse.move(x, y + 60, { steps: 10 });
    await first.shot("shaping B");
    await page.mouse.up();
    const shaped = await within(async () => { const now = await corner(page); return now !== "14px" && now; }, "B was never shaped.");
    assert.ok(Number.parseFloat(shaped) > 14, shaped);
    await shows(page, /Round 1/, "7px");
    await shows(page, /Round 3/, "21px");
    await shows(page, /Round 2/, shaped);
    console.log(`  B is shaped by hand to ${shaped}, and still is after a look at A and C`);

    const keep = async () => {
      await studio.click("button", /^Keep B$/);
      await studio.find("StaticText", /^Kept B/);
      assert.equal(css(), start.replace("border-radius: 4px", `border-radius: ${shaped}`), "The number they chose is in the code, and nothing else changed.");
    };
    await keep();
    await studio.click("button", /^Undo$/);
    await studio.find("button", /^Keep B$/);
    await studio.click("radio", /^Now$/);
    await within(() => css() === start, "Undo didn’t take B out again.");
    await wears(page, "4px", "Now");
    await shows(page, /Round 2/, shaped);
    await keep();
    await first.shot("kept");
    assert.equal(await orders(page), 0, "Trying and shaping ideas pressed their button.");
    await first.quit();
    await ended("Closing");
    const kept = css();
    assert.equal(kept, start.replace("border-radius: 4px", `border-radius: ${shaped}`));
    assert.equal(git("status", "--short").trim(), "M app.css");
    console.log("  kept, undone, kept again, and the only change in the repo is theirs");

    const second = await launch();
    const next = await second.theirs();
    await wears(next, shaped, "The next day");
    running.add(serverPid());
    await second.shot("the next day");
    await next.getByRole("button", { name: "Order now" }).click();
    assert.equal(await orders(next), 1, "The button works as it did.");
    console.log("  the next day it is still there, and the button still orders");

    // They save the same file in their editor while an idea is in it.
    const again = await askFor(next, "Rounder still");
    await answers(second);
    await again.find("radio", /Round 3/);
    await again.click("radio", /Round 3/);
    await within(() => css() !== kept, "The idea never showed.");
    const mine = `${css()}/* my own note */\n`;
    write("code/shop/app.css", mine);
    await sleep(300);
    await again.click("button", /^Put everything back$/);
    await again.find("StaticText", /app\.css changed while/);
    await second.shot("they saved meanwhile");
    await sleep(1500);
    assert.equal(css(), mine, "What they saved stays.");
    await again.click("button", /^Go back to before$/);
    await within(() => css() === kept, "It never went back to before.");
    const [, copy] = await within(async () => /Your version is in (\S+)\./.exec(await said(next)), "Studio never said where their version is.");
    assert.equal(readFileSync(path.join(shop, copy!), "utf8"), mine, "Their version is where Studio says.");
    console.log("  a save in their editor stays until they choose, and both versions are kept");

    // Studio is killed with an idea in the app, and they edit the file before it is back.
    await wears(next, shaped, "Back to before");
    await sleep(500);
    await askFor(next, "Once more");
    await again.find("radio", /Round 1/);
    await again.click("radio", /Round 1/);
    await within(() => css() !== kept, "The idea never showed.");
    const gone = now.app!.waitForEvent("close");
    now.app!.process().kill("SIGKILL");
    await gone;
    now.app = undefined;
    const edited = `${css()}/* after the crash */\n`;
    write("code/shop/app.css", edited);
    const third = await launch();
    await third.see(/may still hold it, because someone changed it since/);
    const back = await inPage(await third.theirs());
    await back.find("StaticText", /app\.css changed while/);
    running.add(serverPid());
    await third.shot("after a crash");
    assert.equal(css(), edited, "What they wrote after the crash stays.");
    await back.click("button", /^Keep my version$/);
    await back.find("StaticText", /^Kept as it is/);
    assert.equal(css(), edited);
    assert.equal(readFileSync(path.join(shop, ".studio-os/before/app.css"), "utf8"), kept, "What was there before the idea is still there.");
    await third.quit();
    await ended("The third time");
    console.log("  after a crash nothing of theirs is replaced, and they choose which version to keep");
    console.log("Mac journey proof passed.");
  } catch (error) {
    console.error("The agent’s side:", notes());
    throw error;
  } finally {
    await clear();
  }
}

/** Everything Studio's part of the page says, as a screen reader hears it. */
async function said(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  return nodes.filter(({ ignored, role }) => !ignored && role?.value === "StaticText").map(({ name }) => String(name?.value ?? "")).join("\n");
}

main().catch((error) => { console.error(error); process.exit(1); });
