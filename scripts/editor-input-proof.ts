/** Run with npx tsx scripts/editor-input-proof.ts. All browser requests are intercepted. */
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Page } from "puppeteer-core";
import { launchProofBrowser } from "./fixtures/browser-proof";

async function checkInspector(page: Page) {
  const contents = () => page.$eval("output", (el) => el.textContent);
  async function append(text: string) {
    await page.focus("textarea");
    await page.keyboard.press("End");
    await page.keyboard.type(text);
  }

  await page.click("#a");
  await append("XYZ");
  await page.click("#b");
  // Wait beyond the 400 ms debounce to catch a late write to B.
  await wait(450);
  assert.equal(await contents(), "AlphaXYZ|Bravo");
  await page.click("#undo");
  assert.equal(await contents(), "Alpha|Bravo", "one undo restores the entire typing burst");

  await page.click("#a");
  await append("1");
  await wait(450);
  await append("2");
  await page.click("#clear");
  assert.equal(await contents(), "Alpha12|Bravo", "unmount preserves the last edit");
  await page.click("#undo");
  assert.equal(await contents(), "Alpha1|Bravo", "idle starts a new undo entry");

  await page.click("#b");
  await append("X");
  // Simulate a remote update without a pointer event or blur.
  await page.$eval("#reload", (button) => (button as HTMLButtonElement).click());
  await wait(450);
  assert.equal(await contents(), "Remote|Remote", "late input cannot overwrite a remote reload");
}

async function checkWaitlist(page: Page) {
  async function tab(reverse = false) {
    if (reverse) await page.keyboard.down("Shift");
    await page.keyboard.press("Tab");
    if (reverse) await page.keyboard.up("Shift");
    return page.evaluate(() => {
      const el = document.activeElement;
      return el?.id || el?.getAttribute("aria-label") || el?.textContent;
    });
  }

  await page.click("#open");
  await page.waitForSelector("#waitlist-email:focus");
  assert.equal(await tab(true), "Close");
  assert.equal(await tab(true), "privacy policy");
  assert.equal(await tab(true), "waitlist-email", "skip the disabled submit button");
  assert.equal(await tab(), "privacy policy");
  assert.equal(await tab(), "Close");
  await page.focus("#open");
  await page.waitForSelector("#waitlist-email:focus");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#open:focus");
  await page.waitForSelector('[role="dialog"]', { hidden: true });

  await page.click("#open");
  await page.waitForSelector("#waitlist-email:focus");
  await page.keyboard.type("proof@example.com");
  assert.equal(await tab(), "Join waitlist");
  assert.equal(await tab(), "privacy policy");
  assert.equal(await tab(), "Close");
  assert.equal(await tab(true), "privacy policy");
  assert.equal(await tab(true), "Join waitlist");
  const pendingRequest = page.waitForRequest((req) => req.url().endsWith("/api/waitlist"));
  await page.keyboard.press("Enter");
  const request = await pendingRequest;
  await page.waitForSelector("#waitlist-email:read-only:focus");
  assert.equal(await tab(), "privacy policy", "skip the loading button");
  assert.equal(await tab(), "Close");
  await request.respond({ contentType: "application/json", body: '{"ok":true,"alreadyRegistered":false}' });
  await page.waitForFunction(() => document.activeElement?.textContent === "Done");
  assert.equal(await tab(), "Close");
  assert.equal(await tab(true), "Done");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#open:focus");
}

async function main() {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    entryPoints: ["scripts/fixtures/editor-input.tsx"],
    define: { "process.env.NODE_ENV": '"production"' },
    bundle: true,
    write: false,
  });
  const browser = await launchProofBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/waitlist")) {
        return req.respond({ contentType: "text/html", body: "<!doctype html><body>" });
      }
    });
    await page.goto("https://editor.invalid/");
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.waitForSelector("#a");
    await checkInspector(page);
    await checkWaitlist(page);
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("Editor input and waitlist focus checks passed.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
