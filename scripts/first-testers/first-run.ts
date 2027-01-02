import assert from "node:assert/strict";
import type { Page } from "playwright";
import { accessibleLogin, audit, focused } from "./accessibility";

/** Two independent sign-ins. A copied session can rotate in the sample
 * browser and invalidate the original browser's next consent check. */
export async function firstRun(signedIn: Page, base: string, signUp: (page: Page, base: string) => Promise<void>) {
  const context = await signedIn.context().browser()!.newContext({
    viewport: { width: 390, height: 844 }, reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const runs: string[] = [];
  page.on("request", r => {
    if (/\/api\/(cloud|integrations\/github|projects\/analyze-repo)/.test(r.url())) runs.push(r.url());
  });
  try {
    await accessibleLogin(page, base);
    await signUp(page, base);
    await page.getByRole("button", { name: /^Start from a repo/ }).waitFor();
    await page.getByRole("button", { name: "Open starter canvas", exact: true }).waitFor();
    assert.match(await page.getByRole("main").innerText(), /sample project/i);
    assert.doesNotMatch(await page.getByRole("main").innerText(), /import tokens|its tokens/i);
    await audit(page);
    const data = page.getByRole("link", { name: "What Studio reads, runs and stores" });
    const [details] = await Promise.all([page.waitForEvent("popup"), data.click()]);
    await details.getByRole("heading", { name: "What Studio reads, runs and stores" }).waitFor();
    await audit(details);
    const explanation = await details.getByRole("main").innerText();
    for (const topic of [/signed out/i, /permission/i, /GitHub/i, /browser/i, /agent/i, /\bAI providers\b/i, /delete project/i, /feedback/i])
      assert.match(explanation, topic);
    await details.close();

    const send = page.getByRole("button", { name: "Send feedback" });
    await send.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    assert.match(await dialog.innerText(), /Projects/);
    await audit(page);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await focused(send);
    await send.press("Enter");
    const report = dialog.getByRole("button", { name: "Send report" });
    await report.waitFor();
    const [submission] = await Promise.all([page.waitForRequest(base + "/api/feedback"), report.click()]);
    const headers = await submission.allHeaders();
    assert(!headers.authorization && !headers.cookie, "feedback must omit account credentials");
    assert.equal(headers.referer, base + "/");
    await dialog.getByText("Thank you.", { exact: false }).waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Open starter canvas", exact: true }).click();
    await page.waitForURL(/\/canvas\?project=starter-canvas/);
    const sample = page.locator("[data-canvas-item-id=starter-desktop-proof]");
    await sample.waitFor();
    await page.reload();
    await sample.waitFor();
    assert.deepEqual(runs, [], "the sample must not use a linked repo or a preview service");
    await page.getByRole("link", { name: "Studio OS Home" }).click();
    await page.waitForURL(base + "/home");
  } finally { await context.close(); }
}
