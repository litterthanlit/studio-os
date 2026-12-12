import type { DesignNode } from "@/lib/canvas/design-node";
import { alignmentCheck } from "./checks/alignment";
import { altCheck } from "./checks/alt";
import { consistencyCheck } from "./checks/consistency";
import { contrastCheck } from "./checks/contrast";
import { emptyBodyCheck } from "./checks/empty-body";
import { headingsCheck } from "./checks/headings";
import { overflowCheck } from "./checks/overflow";
import { spacingCheck } from "./checks/spacing";
import { tokensCheck } from "./checks/tokens";
import { touchCheck } from "./checks/touch";
import type { CheckContext, CheckId, ContentPatch, DesignCheck, ScanIssue, ScanReport, StylePatch } from "./types";

export const CHECKS: readonly DesignCheck[] = [
  emptyBodyCheck,
  contrastCheck,
  tokensCheck,
  spacingCheck,
  overflowCheck,
  touchCheck,
  alignmentCheck,
  headingsCheck,
  altCheck,
  consistencyCheck,
];

/** Runs every check that can run in `ctx` (or only `only`). Errors sort before warnings, then tree order. */
export function runChecks(ctx: CheckContext, only?: CheckId[]): ScanReport {
  const ran: CheckId[] = [];
  const skipped: ScanReport["skipped"] = [];
  const issues: ScanIssue[] = [];
  for (const check of CHECKS) {
    if (only && !only.includes(check.id)) continue;
    const reason = check.needs === "render" && !ctx.render ? "no render" : (check.unavailable?.(ctx) ?? null);
    if (reason) {
      skipped.push({ id: check.id, reason });
      continue;
    }
    ran.push(check.id);
    issues.push(...check.run(ctx));
  }
  const order = new Map<string, number>();
  let position = 0;
  const visit = (node: DesignNode) => {
    order.set(node.id, position++);
    node.children?.forEach(visit);
  };
  visit(ctx.tree);
  issues.sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) ||
      (order.get(a.nodeId) ?? 0) - (order.get(b.nodeId) ?? 0) ||
      a.id.localeCompare(b.id),
  );
  return {
    issues,
    ran,
    skipped,
    counts: {
      error: issues.filter((issue) => issue.severity === "error").length,
      warning: issues.filter((issue) => issue.severity === "warning").length,
    },
  };
}

/** The style and content patches of these issues' fixes, in issue order. */
export function fixPatches(issues: ScanIssue[]): Array<StylePatch | ContentPatch> {
  return issues.flatMap((issue) => issue.fix?.patches ?? []);
}

/** Returns a new tree with the fixes applied; the input is not mutated. */
export function applyFixes(tree: DesignNode, issues: ScanIssue[]): DesignNode {
  const patches = fixPatches(issues);
  if (patches.length === 0) return tree;
  const byNode = new Map<string, Array<StylePatch | ContentPatch>>();
  for (const patch of patches) byNode.set(patch.nodeId, [...(byNode.get(patch.nodeId) ?? []), patch]);
  const apply = (node: DesignNode): DesignNode => {
    const own = byNode.get(node.id) ?? [];
    let next: DesignNode = node;
    for (const patch of own) {
      next =
        "style" in patch
          ? { ...next, style: { ...next.style, ...patch.style } }
          : { ...next, content: { ...next.content, ...patch.content } };
    }
    return node.children ? { ...next, children: node.children.map(apply) } : next;
  };
  return apply(tree);
}
