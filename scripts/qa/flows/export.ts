import JSZip from "jszip";
import { readFileSync } from "node:fs";
import type { QaFlow } from "../types";
import { createProject, generateFromPrompt, zoomToFit } from "../editor";

const DESIGN_WIDTH = 1440;

/**
 * Generate a page, export it as a ZIP from the Export tab (the same HTML publish serves), and
 * open its index.html at the design width. Also records whether publish preflight allows a link.
 */
export const exportZip: QaFlow = {
  name: "export",
  async run(session, check) {
    const { page, context } = session;
    await createProject(session, `QA export ${new Date().toISOString().slice(11, 19)}`);
    const { run } = await generateFromPrompt(session, "A one-page site for a neighbourhood bakery that opens at 7am");
    check(run.status === "complete", `generation completes (${run.status}${run.error ? `: ${run.error}` : ""})`);
    if (run.status !== "complete") return;

    await page.waitForTimeout(3000);
    await zoomToFit(session);
    await page.locator("[data-node-id]").first().click();
    await page.waitForTimeout(500);
    await session.shot("canvas-artboard");

    // The EXPORT tab sits right after AGENT in the right rail (other "Export" buttons open dialogs).
    await page.locator("xpath=//button[normalize-space()='Agent']/following-sibling::button[1]").click();
    await page.getByRole("button", { name: "Download ZIP" }).waitFor({ state: "visible", timeout: 15_000 });
    const publishEnabled = await page.getByRole("button", { name: "Publish link" }).isEnabled();
    console.log(`  publish link ${publishEnabled ? "enabled" : "blocked by preflight"}`);
    await session.shot("export-tab");

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download ZIP" }).click()]);
    const zip = await JSZip.loadAsync(readFileSync(await download.path()));
    const html = await zip.file("index.html")?.async("string");
    check(Boolean(html), "the ZIP contains index.html");
    if (!html) return;

    const exported = await context.newPage();
    await exported.setViewportSize({ width: DESIGN_WIDTH, height: 900 });
    await exported.setContent(html, { waitUntil: "networkidle" });
    const width = await exported.evaluate(() => document.documentElement.scrollWidth);
    await session.shot("exported-page", exported);
    check(width <= DESIGN_WIDTH, `exported page fits the ${DESIGN_WIDTH}px design width (scroll width ${width}px)`);
    await exported.close();
  },
};
