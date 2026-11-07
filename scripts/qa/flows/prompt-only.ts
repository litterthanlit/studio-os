import type { QaFlow } from "../types";
import { createProject, generateFromPrompt, zoomToFit } from "../editor";
import type { DesignNode } from "../../../lib/canvas/design-node";

/** Harness fix 4: with no references the design picks its own palette, not the editor's chrome. */
export const promptOnly: QaFlow = {
  name: "prompt-only",
  async run(session, check) {
    const { page } = session;
    await createProject(session, `QA prompt-only ${new Date().toISOString().slice(11, 19)}`);
    const { run, payload, runId } = await generateFromPrompt(session, "A landing page for a neighborhood bakery that bakes sourdough at dawn.");
    const tree = ((payload.variants ?? []) as Array<{ pageTree?: DesignNode }>)[0]?.pageTree;
    const colors = new Set<string>();
    const visit = (node: DesignNode) => {
      for (const key of ["background", "foreground", "borderColor"] as const) {
        const value = node.style?.[key];
        if (typeof value === "string" && value.startsWith("#")) colors.add(value.toUpperCase());
      }
      node.children?.forEach(visit);
    };
    if (tree) visit(tree);
    console.log(`  run ${runId}: ${run.status} · ${colors.size} colors: ${[...colors].slice(0, 12).join(" ")}`);
    check(run.status === "complete", `generation completes (${run.status}${run.error ? `: ${run.error}` : ""})`);
    check(Boolean(tree), "a tree comes back");
    check(!colors.has("#4B57DB") && !colors.has("#FAFAF8"), "the design does not reuse the editor's accent or canvas color");
    await page.waitForTimeout(3000);
    await zoomToFit(session);
    await session.shot("prompt-only-generated");
  },
};
