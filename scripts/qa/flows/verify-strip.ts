import type { QaFlow } from "../types";
import { createProject, generateFromPrompt, zoomToFit } from "../editor";

async function counts(page: import("playwright").Page) {
  const text = (await page.locator("text=/\\d+ (errors?|warnings?)|All pass/").first().textContent().catch(() => "")) ?? "";
  const row = page.locator("div.h-10").filter({ hasText: "Checks" }).first();
  const label = (await row.textContent().catch(() => text)) ?? text;
  const errors = Number(label.match(/(\d+) errors?/)?.[1] ?? 0);
  const warnings = Number(label.match(/(\d+) warnings?/)?.[1] ?? 0);
  return { errors, warnings, label: label.replace(/\s+/g, " ").trim() };
}

/** Verification strip on a generated artboard: Scan, heatmap, Fix, and one undo back. */
export const verifyStrip: QaFlow = {
  name: "verify-strip",
  async run(session, check) {
    const { page } = session;
    await createProject(session, `QA checks ${new Date().toISOString().slice(11, 19)}`);
    const { run } = await generateFromPrompt(session, "A one-page site for a neighbourhood bakery that opens at 7am");
    check(run.status === "complete", `generation completes (${run.status})`);
    if (run.status !== "complete") return;
    await page.waitForTimeout(3000);
    await zoomToFit(session);
    // The strip sits above the artboard's top edge: pan the canvas down a little.
    await page.mouse.move(900, 500);
    await page.mouse.wheel(0, -160);
    await page.waitForTimeout(400);
    const artboard = page.locator("[data-canvas-item-id]").filter({ hasText: /DESKTOP/ }).first();
    await artboard.locator("[data-node-id]").first().click();
    await page.waitForTimeout(500);
    // Variant comparison is open after generation; fixes apply once a variant is picked.
    const useThis = page.getByRole("button", { name: /use this/i });
    if (await useThis.isVisible().catch(() => false)) {
      await useThis.click();
      await page.waitForTimeout(800);
      await artboard.locator("[data-node-id]").first().click();
      await page.waitForTimeout(500);
    }

    const scan = page.getByRole("button", { name: "Scan" });
    await scan.waitFor({ state: "visible", timeout: 15_000 });
    await scan.click();
    await page.waitForTimeout(800);
    const scanned = await counts(page);
    console.log(`  after scan: ${scanned.label}`);
    check(/Checks/.test(scanned.label) && /error|warning|All pass/.test(scanned.label), "Scan shows check counts");
    const heatTags = await page.locator('button[aria-label*="error"], button[aria-label*="warning"]').count();
    console.log(`  heatmap tags: ${heatTags}`);
    await session.shot("scanned-heatmap");

    await page.getByRole("button", { name: "Show issues" }).click();
    await page.waitForTimeout(300);
    await session.shot("issue-list");

    const fixAll = page.getByRole("button", { name: /^Fix \d+$/ });
    if (await fixAll.isVisible().catch(() => false)) {
      await fixAll.click();
      await page.waitForTimeout(1200);
      const fixed = await counts(page);
      console.log(`  after Fix: ${fixed.label}`);
      check(fixed.errors + fixed.warnings < scanned.errors + scanned.warnings, "Fix lowers the issue count (re-scanned automatically)");
      await session.shot("after-fix");

      await page.locator('[data-canvas-surface="true"]').first().click({ position: { x: 20, y: 20 } });
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(1200);
      await artboard.locator("[data-node-id]").first().click();
      await page.waitForTimeout(800);
      const rescan = page.getByRole("button", { name: /Scan|Rescan/ });
      await rescan.click();
      await page.waitForTimeout(800);
      const undone = await counts(page);
      console.log(`  after undo: ${undone.label}`);
      check(undone.errors === scanned.errors && undone.warnings === scanned.warnings, "one undo brings every fixed issue back");
    } else {
      console.log("  no fixable issues on this generation");
    }
  },
};
