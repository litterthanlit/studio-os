import path from "node:path";
import type { QaFlow } from "../types";
import { createProject, dropReferences, generateFromPrompt, zoomToFit } from "../editor";

const REFERENCE = path.resolve("benchmark-refs/BS-01/ref-01.jpg");

/** A designer's first generation: new project, one reference, a prompt; the visual-refine pass runs. */
export const generate: QaFlow = {
  name: "generate",
  async run(session, check) {
    const { page } = session;
    await createProject(session, `QA generate ${new Date().toISOString().slice(11, 19)}`);
    await dropReferences(session, [REFERENCE]);
    await page.locator('[data-canvas-surface="true"] img').first().waitFor({ state: "visible", timeout: 60_000 });
    await page.waitForTimeout(1500);
    await session.shot("reference-dropped");

    const { run, payload, runId } = await generateFromPrompt(session, "A calm landing page for an independent architecture studio");
    const debug = (payload.v6Debug ?? {}) as Record<string, unknown>;
    const loop = debug.visualLoop as { version: number; stopped: string; rounds: Array<{ round: number; autoFixes: number; flaggedSections: string[]; repairedSections: string[]; judge: { winner: string; confidence: number } | null; accepted: boolean }> } | undefined;
    console.log(`  run ${runId}: ${run.status} · refine attempted=${debug.visualRefineAttempted} applied=${debug.visualRefineApplied ?? false}`);
    check(run.status === "complete" || run.status === "completed", `generation run completes (${run.status}${run.error ? `: ${run.error}` : ""})`);
    check(debug.visualRefineAttempted === true, "the visual pass is attempted");
    if (loop) {
      console.log(`  visual loop v3: stopped=${loop.stopped} · ${loop.rounds.map((r) => `round ${r.round}: ${r.autoFixes} auto-fixes, flagged [${r.flaggedSections.join(", ")}], repaired [${r.repairedSections.join(", ")}], judge ${r.judge ? `${r.judge.winner} (${r.judge.confidence})` : "—"}, ${r.accepted ? "kept" : "not kept"}`).join(" | ")}`);
      check(loop.stopped !== "no-render", "v3 renders the page on the server");
      check(loop.rounds.length > 0 || loop.stopped === "deadline", "v3 runs a round, or stops for the run deadline");
    } else {
      console.log(`  visual loop v2: score=${debug.visualScore ?? "none"} iterations=${JSON.stringify(debug.visualRefineIterations ?? [])}`);
      check(typeof debug.visualScore === "number", "the visual-refine pass scores a server screenshot");
      const iterations = (debug.visualRefineIterations ?? []) as { applied: boolean }[];
      if (iterations.some((iteration) => iteration.applied)) {
        check(iterations.length >= 2, "a regenerated tree is scored, not discarded");
      }
    }

    await page.waitForTimeout(4000);
    await zoomToFit(session);
    await session.shot("generated");
  },
};
