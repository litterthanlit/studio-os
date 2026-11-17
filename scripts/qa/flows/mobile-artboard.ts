import type { QaFlow } from "../types";
import { createProject, generateFromPrompt, zoomToFit } from "../editor";

/** Text narrower than this many font sizes, with more than a word in it, breaks mid-word. */
const SQUEEZED_EMS = 3;

/**
 * A generated site's mobile artboard renders its mobile layout: no text squeezed into a column
 * so narrow that words break letter by letter.
 */
export const mobileArtboard: QaFlow = {
  name: "mobile-artboard",
  async run(session, check) {
    const { page } = session;
    await createProject(session, `QA mobile ${new Date().toISOString().slice(11, 19)}`);
    const { run } = await generateFromPrompt(session, "A one-page site for a neighbourhood bakery that opens at 7am");
    check(run.status === "complete", `generation completes (${run.status}${run.error ? `: ${run.error}` : ""})`);
    if (run.status !== "complete") return;
    await page.waitForTimeout(3000);
    await zoomToFit(session);
    await session.shot("artboards");

    const report = await page.evaluate((ems) => {
      const artboards = Array.from(document.querySelectorAll<HTMLElement>("[data-canvas-item-id]"));
      const mobile = artboards.find((artboard) => /MOBILE/.test(artboard.querySelector(".font-mono")?.textContent ?? ""));
      if (!mobile) return { found: false, squeezed: [] as string[] };
      const root = mobile.querySelector<HTMLElement>("[data-node-id]");
      const scale = root ? root.getBoundingClientRect().width / root.offsetWidth : 1;
      const squeezed = Array.from(mobile.querySelectorAll<HTMLElement>('[data-node-type="text"]')).flatMap((element) => {
        const text = (element.innerText || "").trim();
        const width = element.getBoundingClientRect().width / scale;
        const fontSize = parseFloat(getComputedStyle(element).fontSize) || 16;
        return text.length > 8 && width < fontSize * ems ? [`${text.slice(0, 24)} (${Math.round(width)}px)`] : [];
      });
      return { found: true, squeezed };
    }, SQUEEZED_EMS);
    console.log(`  mobile artboard: ${report.found ? `${report.squeezed.length} squeezed text nodes` : "not found"}${report.squeezed.length ? ` · ${report.squeezed.slice(0, 5).join(" · ")}` : ""}`);
    check(report.found, "the site has a mobile artboard");
    // Without mobile overrides every multi-column section squeezes (15 nodes in QA). A node or two
    // can still be squeezed by the generated layout itself; the verification strip flags those.
    check(report.squeezed.length <= 2, `the mobile artboard renders its mobile layout (${report.squeezed.length} squeezed nodes; ≤ 2 are design issues for the checks)`);
  },
};
