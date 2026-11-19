import { validateAndNormalizeDesignTree } from "@/lib/canvas/design-tree-validator";
import { emptyBodyReason } from "@/lib/verify/empty-body";
import { runChecks } from "@/lib/verify/scan";
import type { EngineStep } from "../types";

/**
 * Structural check of every generated tree, the empty-body check, all tree-level deterministic
 * checks (`lib/verify/scan`), plus the taste-gate warnings the generator produced. A tree only
 * counts when it validates and has a body; the run fails when none does. A single page or screen
 * is held to the page rule (only a shell over nothing is empty); screens in a set to the screen
 * rule. (Screen sets already retry empty screens while generating.)
 */
export const verify: EngineStep<"verify"> = {
  key: "verify",
  async run({ checkpoints, progress }) {
    await progress("verifying");
    const generated = checkpoints.generate!;
    const trees =
      generated.kind === "screen"
        ? generated.result.variants.map((variant) => ({ name: variant.name, tree: variant.pageTree, warnings: variant.tasteGate?.warnings ?? [] }))
        : generated.result.screens.map((screen) => ({ name: screen.name, tree: screen.pageTree, warnings: screen.tasteGate?.warnings ?? [] }));
    const breakpoint = checkpoints.buildBrief?.breakpoint ?? "desktop";
    const tokens = checkpoints.compileTaste?.designTokens ?? null;
    const warnings: string[] = [];
    let valid = 0;
    for (const entry of trees) {
      const empty = emptyBodyReason(entry.tree, generated.kind === "screen" ? "page" : "screen", breakpoint);
      if (!validateAndNormalizeDesignTree(structuredClone(entry.tree)).ok) {
        warnings.push(`${entry.name}: tree failed validation`);
      } else if (empty) {
        warnings.push(`${entry.name}: ${empty}`);
      } else {
        valid++;
        const scan = runChecks({ tree: entry.tree, breakpoint, tokens });
        for (const issue of scan.issues) {
          if (issue.check === "empty-body") continue;
          warnings.push(`${entry.name} [${issue.check}]: ${issue.message}`);
        }
      }
      warnings.push(...entry.warnings.map((warning) => `${entry.name}: ${warning}`));
    }
    if (valid === 0) throw new Error(`Verification failed: no usable DesignNode tree (${warnings.slice(0, 3).join("; ")})`);
    return { ok: true, treeCount: valid, warnings: [...new Set(warnings)].slice(0, 40) };
  },
};
