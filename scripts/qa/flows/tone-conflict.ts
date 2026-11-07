import path from "node:path";
import type { QaFlow } from "../types";
import { createProject, dropReferences, generateFromPrompt, zoomToFit } from "../editor";
import { chroma, hexToRgb, rgbToOklab } from "../../../lib/intent/measure/color";

/** Hex colors in a tree with OKLab chroma >= 0.1, and how many 40-degree hue buckets they span. */
function saturatedHues(json: string): { colors: string[]; buckets: number } {
  const colors = [...new Set((json.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map((hex) => hex.toUpperCase()))].filter((hex) => chroma(rgbToOklab(...hexToRgb(hex))) >= 0.1);
  const buckets = new Set(colors.map((hex) => {
    const [, a, b] = rgbToOklab(...hexToRgb(hex));
    return Math.floor((((Math.atan2(b, a) * 180) / Math.PI + 360) % 360) / 40);
  }));
  return { colors, buckets: buckets.size };
}

/** Benchmark v2 CR-1's inputs: two moody editorial references. */
const REFERENCES = ["benchmark-refs/BS-01/ref-01.jpg", "benchmark-refs/BS-01/ref-04.jpg"].map((file) => path.resolve(file));
const PROMPT = "A playful, colorful landing page for a children's science museum (the references are a moody editorial magazine).";

/** Harness fix 3: the brief wins tone conflicts with its references, and the Intent Card says so. */
export const toneConflict: QaFlow = {
  name: "tone-conflict",
  async run(session, check) {
    const { page } = session;
    await createProject(session, `QA tone ${new Date().toISOString().slice(11, 19)}`);
    await dropReferences(session, REFERENCES);
    await page.waitForFunction((count) => document.querySelectorAll('[data-canvas-surface="true"] img').length >= count, REFERENCES.length, { timeout: 90_000 });
    await page.waitForTimeout(1500);

    const { run, payload, runId } = await generateFromPrompt(session, PROMPT);
    const brief = (payload.brief ?? {}) as { conflicts?: Array<{ dimension: string; options: string[]; resolution?: string; source?: string }>; directives?: Array<{ dimension: string; rule: string }> };
    const tone = (brief.conflicts ?? []).filter((c) => c.source === "brief");
    console.log(`  run ${runId}: ${run.status} · tone conflicts ${JSON.stringify(tone.map((c) => `${c.dimension}: ${c.options.join(" vs ")}`))}`);
    for (const p of (payload.perceptions ?? []) as Array<{ referenceId: string; summary: unknown }>) console.log(`    perceived ${p.referenceId}: ${JSON.stringify(p.summary).slice(0, 300)}`);
    check(run.status === "complete", `generation completes (${run.status}${run.error ? `: ${run.error}` : ""})`);
    // The brief wins on what it states; a conflict row appears only when the vision labels read the references' energy.
    const toneRule = (brief.directives ?? []).find((d) => d.dimension === "tone")?.rule ?? "";
    console.log(`    tone rule: ${toneRule.slice(0, 160)}`);
    check(/playful/.test(toneRule) && /colorful/.test(toneRule), "the brief's playful, colorful tone is sent to generation as the tone rule");
    check(tone.length > 0, "at least one tone conflict is shown as won by the brief");

    // CR-1 shipped a neutral page with the editor's blue: the output must carry two saturated hues, not #4B57DB.
    const tree = ((payload.variants ?? []) as Array<{ pageTree?: unknown }>)[0]?.pageTree;
    const hues = saturatedHues(JSON.stringify(tree ?? {}));
    console.log(`    saturated hues in the page: ${hues.colors.join(", ") || "none"}`);
    check(hues.buckets >= 2, `the page uses at least two saturated hues (${hues.buckets})`);
    check(!hues.colors.includes("#4B57DB"), "the editor's accent is not the page's color");

    await page.waitForTimeout(3000);
    const card = page.getByText(/not the references'/).first();
    check(await card.isVisible().catch(() => false), "the Intent Card shows the brief won");
    await session.shot("tone-conflict-intent-card");
    await zoomToFit(session);
    await session.shot("tone-conflict-generated");
  },
};
