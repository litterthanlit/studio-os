import assert from "node:assert/strict";
import axe from "axe-core";
import type { Locator, Page } from "playwright";

/** Only inject into local Studio documents. Never run this in the sealed preview. */
export async function audit(page: Page) {
  const { hostname, pathname } = new URL(page.url());
  assert(["localhost", "127.0.0.1"].includes(hostname));
  await page.evaluate(() => document.fonts.ready);
  await page.addScriptTag({ content: axe.source });
  const errors = await page.evaluate(async () => {
    const { violations } = await (window as typeof window & { axe: typeof axe }).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      resultTypes: ["violations"],
    });
    return violations.map(v => ({
      rule: v.id, nodes: v.nodes.map(n => ({ location: n.target, issue: n.failureSummary })),
    }));
  });
  assert.deepEqual(errors, [], pathname + " accessibility");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), pathname + " overflow");
}

export async function focused(control: Locator) {
  assert(await control.evaluate(el => {
    const style = getComputedStyle(el);
    return el === document.activeElement && el.matches(":focus-visible") &&
      style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
  }), String(control) + " needs a visible keyboard outline");
}

export async function accessibleLogin(page: Page, base: string) {
  await page.goto(base + "/auth/login?next=/home");
  const email = page.getByLabel("Email", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  await password.waitFor();
  await email.focus();
  await page.keyboard.press("Tab");
  await focused(password);
  await page.keyboard.press("Shift+Tab");
  await focused(email);
  const moving = await page.locator("input,button").evaluateAll(controls =>
    controls.filter(el => getComputedStyle(el).transitionDuration.split(",").some(s => parseFloat(s) > 0.001))
      .map(el => el.getAttribute("aria-label") || el.textContent));
  assert.deepEqual(moving, [], "reduced motion on sign-in controls");
  await audit(page);
}
