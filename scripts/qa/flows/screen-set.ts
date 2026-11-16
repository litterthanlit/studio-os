import type { QaFlow } from "../types";
import { createProject, generateFromPrompt, zoomToFit } from "../editor";
import { emptyBodyReason } from "../../../lib/verify/empty-body";
import type { DesignNode } from "../../../lib/canvas/design-node";

/**
 * Harness fix 1: an app prompt becomes a screen set that runs one screen per serverless
 * invocation and finishes (or names what is missing), with no empty-bodied screens.
 */
export const screenSet: QaFlow = {
  name: "screen-set",
  async run(session, check) {
    const { page } = session;
    await createProject(session, `QA screen set ${new Date().toISOString().slice(11, 19)}`);
    const started = Date.now();
    const { run, payload, runId } = await generateFromPrompt(
      session,
      "A SaaS admin app: a members table, a billing page with plan and invoices, and account settings.",
    );
    const seconds = Math.round((Date.now() - started) / 1000);
    const progress = ((run.progress ?? []) as Array<{ step: string; detail?: string }>);
    const handoffs = progress.filter((row) => row.step === "continuing");
    const variants = (payload.variants ?? []) as Array<{ id: string; name: string; pageTree?: DesignNode }>;
    console.log(`  run ${runId}: ${run.status} in ${seconds}s · ${variants.length} screens · ${handoffs.length} hand-offs · missing ${JSON.stringify(run.missingScreenIds ?? [])}`);
    for (const row of progress.filter((r) => r.step === "continuing" || r.step === "screen-failed" || r.step === "screen-complete")) {
      console.log(`    ${row.step}: ${row.detail ?? ""}`);
    }

    check(payload.kind === "screen-set", `the prompt routes to a screen set (${String(payload.kind)})`);
    check(run.status === "complete", `the screen set completes (${run.status}${run.error ? `: ${run.error}` : ""})`);
    check(handoffs.length >= variants.length - 1 && handoffs.length > 0, `screens run in separate invocations (${handoffs.length} hand-offs for ${variants.length} screens)`);
    check(seconds > 0 && variants.length >= 2, `at least two screens land (${variants.length})`);
    const empty = variants.filter((variant) => variant.pageTree && emptyBodyReason(variant.pageTree, "screen"));
    check(empty.length === 0, `no screen has an empty body${empty.length ? ` (${empty.map((v) => v.name).join(", ")})` : ""}`);

    await page.waitForTimeout(4000);
    await zoomToFit(session);
    await session.shot("screen-set");
  },
};
