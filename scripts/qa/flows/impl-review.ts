import type { QaFlow } from "../types";
import { createProject, generateFromPrompt } from "../editor";

type Review = {
  implementationReview?: { verdict: string; diffShare: number; stale: boolean; approvedHash: string; issues: Array<{ kind: string; message: string }>; judge: { winner: string; confidence: number } | null };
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

    // 100% zoom so the screenshot is the artboard at its real size.
    const zoom = page.locator('input[type="number"]').first();
    await zoom.fill("100");
    await zoom.press("Enter");
    await page.waitForTimeout(1200);
    const artboard = page.locator("[data-canvas-item-id]").filter({ hasText: /DESKTOP/ }).first();
    const artboardId = await artboard.getAttribute("data-canvas-item-id");
    const root = artboard.locator("[data-node-id]").first();
    await root.scrollIntoViewIfNeeded();

    // 1x JPEG, like an agent would send (a 2x full-page PNG exceeds the request limit).
    const shoot = async () => `data:image/jpeg;base64,${(await root.screenshot({ scale: "css", type: "jpeg", quality: 85 })).toString("base64")}`;
    const review = (screenshotDataUrl: string, expectedArtboardHash?: string) =>
      session.apiFetch<Review>("/api/agent/review-implementation", {
        body: { projectId, artboardId, screenshotDataUrl, viewportWidth: 1440, ...(expectedArtboardHash ? { expectedArtboardHash } : {}) },
      });

    let faithful = await review(await shoot());
    for (let attempt = 0; faithful.status === 404 && attempt < 3; attempt++) {
      await page.waitForTimeout(6_000);
      faithful = await review(await shoot());
    }
    const first = faithful.body.implementationReview;
    console.log(`  faithful: ${faithful.status} ${first ? `${first.verdict}, drift ${(first.diffShare * 100).toFixed(1)}%, judge ${first.judge ? `${first.judge.winner} (${first.judge.confidence})` : "—"}; ${first.issues.map((i) => i.kind).join(", ") || "no issues"}` : faithful.body.error}`);
    check(faithful.status === 200 && first?.verdict === "pass", "the artboard itself passes review");

    const hidden = await root.evaluate((element) => {
      const button = element.querySelector<HTMLElement>('[data-node-type="button"]');
      if (button) button.style.visibility = "hidden";
      return button?.innerText ?? null;
    });
    await session.shot("implementation-without-button");
    const missing = await review(await shoot(), first?.approvedHash);
    const second = missing.body.implementationReview;
    console.log(`  hid “${hidden}”: ${missing.status} ${second ? `${second.verdict}; ${second.issues.map((i) => i.message).join(" | ")}` : missing.body.error}`);
    check(second?.verdict === "fail" && second.issues.some((issue) => issue.kind === "missing-control"), "a missing approved button fails the review");
    check(second?.stale === false, "the review is not stale when the artboard has not changed");
  },
};
