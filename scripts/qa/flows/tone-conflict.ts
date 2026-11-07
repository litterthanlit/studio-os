import path from "node:path";
import type { QaFlow } from "../types";
import { createProject, dropReferences, generateFromPrompt, zoomToFit } from "../editor";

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
    check(tone.some((c) => c.dimension === "tone-energy" && c.resolution === "playful"), "the brief's playful tone wins over the moody references");
    check((brief.directives ?? []).some((d) => d.dimension === "tone"), "a tone directive is sent to generation");

    await page.waitForTimeout(3000);
    const card = page.getByText(/not the references'/).first();
    check(await card.isVisible().catch(() => false), "the Intent Card shows the brief won");
    await session.shot("tone-conflict-intent-card");
    await zoomToFit(session);
    await session.shot("tone-conflict-generated");
  },
};
