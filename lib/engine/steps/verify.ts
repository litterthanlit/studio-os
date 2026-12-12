import { validateAndNormalizeDesignTree } from "@/lib/canvas/design-tree-validator";
import { emptyBodyReason } from "@/lib/verify/empty-body";
import { runChecks } from "@/lib/verify/scan";
import type { EngineStep } from "../types";

/** Scan warnings kept per tree; the rest are summed up in one line. */
const MAX_SCAN_WARNINGS_PER_TREE = 8;

/**
 * Structural check of every generated tree, the empty-body check, all tree-level deterministic
 * checks (`lib/verify/scan`), plus the taste-gate warnings the generator produced. A tree only
 * counts when it validates and has a body; the run fails when none does. A single page or screen
 * is held to the page rule (only a shell over nothing is empty); screens in a set to the screen
 * rule. (Screen sets already retry empty screens while generating.)
 */
export const verify: EngineStep<"verify"> = {
  key: "verify",
  async run({ runId, deps, checkpoints, progress }) {
    await progress("verifying");
    const generated = checkpoints.generate!;
    const trees =
      generated.kind === "screen"
        ? generated.result.variants.map((variant, index) => ({
            index,
            name: variant.name,
            tree: variant.pageTree,
            warnings: variant.tasteGate?.warnings ?? [],
          }))
        : generated.result.screens.map((screen, index) => ({
            index,
            name: screen.name,
            tree: screen.pageTree,
            warnings: screen.tasteGate?.warnings ?? [],
          }));
    const breakpoint = checkpoints.buildBrief?.breakpoint ?? "desktop";
    const tokens = checkpoints.compileTaste?.designTokens ?? null;
    const warnings: string[] = [];
    const validIndices: number[] = [];
    let valid = 0;
    for (const entry of trees) {
      const empty = emptyBodyReason(entry.tree, generated.kind === "screen" ? "page" : "screen", breakpoint);
      const tasteWarnings = entry.warnings.map((warning) => `${entry.name}: ${warning}`);
      if (!validateAndNormalizeDesignTree(structuredClone(entry.tree)).ok) {
        warnings.push(`${entry.name}: tree failed validation`, ...tasteWarnings);
        continue;
      }
      if (empty) {
        warnings.push(`${entry.name}: ${empty}`, ...tasteWarnings);
        continue;
      }
      valid++;
      validIndices.push(entry.index);
      // Taste-gate warnings go before scan warnings, and scan warnings are capped per tree, so one
      // tree with many scan issues cannot push later trees' warnings past the overall cap.
      warnings.push(...tasteWarnings);
      const scan = runChecks({ tree: entry.tree, breakpoint, tokens });
      const scanWarnings = [...new Set(scan.issues.filter((issue) => issue.check !== "empty-body").map((issue) => `${entry.name} [${issue.check}]: ${issue.message}`))];
      warnings.push(...scanWarnings.slice(0, MAX_SCAN_WARNINGS_PER_TREE));
      if (scanWarnings.length > MAX_SCAN_WARNINGS_PER_TREE) {
        warnings.push(`${entry.name}: ${scanWarnings.length - MAX_SCAN_WARNINGS_PER_TREE} more scan issues`);
      }
    }
    if (valid === 0) throw new Error(`Verification failed: no usable DesignNode tree (${warnings.slice(0, 3).join("; ")})`);
    if (generated.kind === "screen" && validIndices.length < generated.result.variants.length) {
      generated.result.variants = validIndices.map((idx) => generated.result.variants[idx]!);
      if (runId && deps.store) {
        await deps.store
          .update(runId, { stepKey: "generate", stepStatus: "done", checkpoint: { json: JSON.stringify(generated) } })
          .catch(() => undefined);
      }
    }
    return { ok: true, treeCount: valid, warnings: [...new Set(warnings)].slice(0, 40) };
  },
};
