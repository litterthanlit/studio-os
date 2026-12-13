import JSZip from "jszip";
import { readFileSync } from "node:fs";
import type { QaFlow } from "../types";
import { createProject, generateFromPrompt } from "../editor";

type Review = {
  implementationReview?: { verdict: string; diffShare: number | null; stale: boolean; approvedHash: string; issues: Array<{ kind: string; message: string }>; judge: { winner: string; confidence: number } | null };
  error?: string;
};

/**
 * Implementation review against the approved artboard, live: the artboard itself passes; the
 * same screen with its primary button hidden fails on a missing control.
 */
export const implReview: QaFlow = {
  name: "impl-review",
  async run(session, check) {
    const { page } = session;
    await createProject(session, `QA review ${new Date().toISOString().slice(11, 19)}`);
    const { run, projectId } = await generateFromPrompt(session, "A one-page site for a neighbourhood bakery that opens at 7am");
    check(run.status === "complete", `generation completes (${run.status})`);
    if (run.status !== "complete") return;
    // The editor saves the canvas to Convex on an 8 s debounce; the review reads the saved artboard.
    await page.waitForTimeout(12_000);

    const artboard = page.locator("[data-canvas-item-id]").filter({ hasText: /DESKTOP/ }).first();
    const artboardId = await artboard.getAttribute("data-canvas-item-id");
    await artboard.locator("[data-node-id]").first().click();

    // The "implementation" is the exported page (what a developer would ship), opened clean at 1440 px.
    await page.locator("xpath=//button[normalize-space()='Agent']/following-sibling::button[1]").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download ZIP" }).click()]);
    const html = await (await JSZip.loadAsync(readFileSync(await download.path()))).file("index.html")!.async("string");
    const implementation = await session.context.newPage();
    await implementation.setViewportSize({ width: 1440, height: 900 });
    await implementation.setContent(html, { waitUntil: "networkidle" });
    const shoot = async () =>
      `data:image/jpeg;base64,${(await implementation.screenshot({ fullPage: true, scale: "css", type: "jpeg", quality: 85 })).toString("base64")}`;

    const review = (screenshotDataUrl: string, expectedArtboardHash?: string) =>
      session.apiFetch<Review>("/api/agent/review-implementation", {
        body: { projectId, artboardId, screenshotDataUrl, screenshotScope: "full-page", viewportWidth: 1440, ...(expectedArtboardHash ? { expectedArtboardHash } : {}) },
      });

    let faithful = await review(await shoot());
    for (let attempt = 0; faithful.status === 404 && attempt < 3; attempt++) {
      await page.waitForTimeout(6_000);
      faithful = await review(await shoot());
    }
    const first = faithful.body.implementationReview;
    console.log(`  faithful: ${faithful.status} ${first ? `${first.verdict}, drift ${first.diffShare == null ? "unknown" : (first.diffShare * 100).toFixed(1) + "%"}, judge ${first.judge ? `${first.judge.winner} (${first.judge.confidence})` : "—"}; ${first.issues.map((i) => i.kind).join(", ") || "no issues"}` : faithful.body.error}`);
    check(faithful.status === 200 && first?.verdict === "pass", "the artboard itself passes review");

    await session.shot("implementation", implementation);
    const hidden = await implementation.evaluate(() => {
      const button = document.querySelector<HTMLElement>("button, a[role=button]");
      if (button) button.style.visibility = "hidden";
      return button?.innerText ?? null;
    });
    await session.shot("implementation-without-button", implementation);
    const missing = await review(await shoot(), first?.approvedHash);
    const second = missing.body.implementationReview;
    console.log(`  hid “${hidden}”: ${missing.status} ${second ? `${second.verdict}; ${second.issues.map((i) => i.message).join(" | ")}` : missing.body.error}`);
    check(second?.verdict === "fail" && second.issues.some((issue) => issue.kind === "missing-control"), "a missing approved button fails the review");
    check(second?.stale === false, "the review is not stale when the artboard has not changed");
  },
};
