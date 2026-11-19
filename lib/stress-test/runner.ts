import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { tryRenderDesignTree } from "@/lib/render/render";
import { contrastRatio, parseColor } from "@/lib/verify/color";
import { requiredContrast } from "@/lib/verify/checks/contrast";
import { runChecks } from "@/lib/verify/scan";
import { effectiveBackground, fontSizeOf, indexTree, type TreeIndex } from "@/lib/verify/tree";
import type { IssueSeverity, ScanIssue } from "@/lib/verify/types";
import { applyStressRecipe, STRESS_RECIPES } from "./recipes";
import {
  STRESS_RECIPE_IDS,
  type StressCellResult,
  type StressCellStatus,
  type StressFix,
  type StressMatrixResult,
  type StressRecipeId,
} from "./types";

const DEFAULT_DEADLINE_MS = 45_000;

type RawFixCandidate = {
  nodeId: string;
  style?: Partial<DesignNodeStyle>;
  content?: Partial<NonNullable<DesignNode["content"]>>;
  label: string;
  issueId: string;
  recipe: StressRecipeId;
  severity: IssueSeverity;
  check: ScanIssue["check"];
  baseSafe: boolean;
};

/**
 * Find the nearest non-root node (self or ancestor) in `baseIndex` whose rigid pixel `width`
 * or `minWidth` exceeds `viewportWidth`, so narrow-viewport overflow emits a safe responsive fix.
 */
function findRigidWidthCulprit(
  nodeId: string,
  viewportWidth: number,
  baseIndex: TreeIndex,
): DesignNode | null {
  const entry = baseIndex.byId.get(nodeId);
  if (!entry || entry.ancestors.length === 0) return null;
  // Walk from self up toward root, stopping before the root artboard frame (index 0).
  const chain = [entry.node, ...[...entry.ancestors].slice(1).reverse()];
  for (const candidate of chain) {
    const w = candidate.style.width;
    const minW = candidate.style.minWidth;
    if (
      (typeof w === "number" && w > viewportWidth) ||
      (typeof minW === "number" && minW > viewportWidth)
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * Check whether applying a `foreground` patch would satisfy WCAG AA contrast against the node's
 * effective solid background in the base tree. Fails closed when the background is non-solid
 * (gradient/coverImage) or unparseable.
 */
function isForegroundSafeOnBaseTree(
  nodeId: string,
  proposedHex: string,
  baseIndex: TreeIndex,
): boolean {
  const entry = baseIndex.byId.get(nodeId);
  if (!entry) return false;
  const proposed = parseColor(proposedHex);
  const baseBg = effectiveBackground(entry);
  if (!proposed || !baseBg) return false;
  const fontSize = fontSizeOf(entry.node);
  const fontWeight = entry.node.style.fontWeight ?? (entry.node.type === "button" ? 500 : 400);
  const required = requiredContrast(fontSize, fontWeight);
  return contrastRatio(proposed, baseBg) >= required;
}

function severityRank(severity: IssueSeverity): number {
  return severity === "error" ? 0 : 1;
}

/**
 * Collect and deduplicate `patch_node`-compatible fixes across all matrix cells,
 * prioritizing errors first and synthesizing safe responsive overflow fixes for rigid widths.
 */
export function collectStressFixes(
  baseTree: DesignNode,
  cells: StressCellResult[],
): StressFix[] {
  const baseIndex = indexTree(baseTree);
  const candidates: RawFixCandidate[] = [];

  for (const cell of cells) {
    for (const issue of cell.issues) {
      if (issue.fix && issue.fix.patches.length > 0) {
        for (const patch of issue.fix.patches) {
          if (!baseIndex.byId.has(patch.nodeId)) continue;
          let baseSafe = true;
          if (
            issue.check === "contrast" &&
            "style" in patch &&
            typeof patch.style.foreground === "string"
          ) {
            baseSafe = isForegroundSafeOnBaseTree(patch.nodeId, patch.style.foreground, baseIndex);
          }
          candidates.push({
            nodeId: patch.nodeId,
            ...("style" in patch ? { style: { ...patch.style } } : { content: { ...patch.content } }),
            label: issue.fix.label,
            issueId: issue.id,
            recipe: cell.recipe,
            severity: issue.severity,
            check: issue.check,
            baseSafe,
          });
        }
        continue;
      }

      // Synthesize a safe responsive width fix when a rigid fixed pixel width overflows a narrow viewport.
      if (issue.check === "overflow" && issue.id.endsWith(":edge")) {
        const culprit = findRigidWidthCulprit(issue.nodeId, cell.viewport.width, baseIndex);
        if (culprit) {
          const style: Partial<DesignNodeStyle> = { width: "fill", minWidth: 0 };
          candidates.push({
            nodeId: culprit.id,
            style,
            label: `Make "${culprit.name}" responsive (width: fill)`,
            issueId: issue.id,
            recipe: cell.recipe,
            severity: issue.severity,
            check: "overflow",
            baseSafe: true,
          });
        }
      }
    }
  }

  // Sort candidates so baseSafe & error fixes are merged first (preventing dark-only overrides from clobbering light contrast fixes).
  candidates.sort((a, b) => {
    const safeDiff = (a.baseSafe ? 0 : 1) - (b.baseSafe ? 0 : 1);
    if (safeDiff !== 0) return safeDiff;
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    const orderA = baseIndex.byId.get(a.nodeId)?.order ?? 0;
    const orderB = baseIndex.byId.get(b.nodeId)?.order ?? 0;
    if (orderA !== orderB) return orderA - orderB;
    return a.issueId.localeCompare(b.issueId);
  });

  // Deduplicate by (nodeId, kind, baseSafe, sorted property keys).
  const merged = new Map<string, StressFix>();
  // Track which (nodeId, styleProp) already have a baseSafe fix so non-baseSafe dark-only fixes don't collide.
  const baseSafeStyleProps = new Set<string>();

  for (const c of candidates) {
    const kind = c.style ? "style" : "content";
    const keys = Object.keys(c.style ?? c.content ?? {}).sort().join(",");
    const dedupeKey = `${c.nodeId}:${kind}:${c.baseSafe ? "safe" : "theme"}:${keys}`;

    if (c.baseSafe && c.style) {
      for (const k of Object.keys(c.style)) {
        baseSafeStyleProps.add(`${c.nodeId}:${k}`);
      }
    }

    const existing = merged.get(dedupeKey);
    if (existing) {
      if (!existing.issueIds.includes(c.issueId)) existing.issueIds.push(c.issueId);
      if (!existing.recipes.includes(c.recipe)) existing.recipes.push(c.recipe);
      if (severityRank(c.severity) < severityRank(existing.severity)) {
        existing.severity = c.severity;
      }
      continue;
    }

    // If a non-baseSafe fix targets a style key already fixed safely for the base tree, skip duplicating it.
    if (!c.baseSafe && c.style && Object.keys(c.style).every((k) => baseSafeStyleProps.has(`${c.nodeId}:${k}`))) {
      continue;
    }

    merged.set(dedupeKey, {
      id: `fix:${c.nodeId}:${kind}:${keys}`,
      nodeId: c.nodeId,
      ...(c.style ? { style: { ...c.style } } : {}),
      ...(c.content ? { content: { ...c.content } } : {}),
      label: c.label,
      issueIds: [c.issueId],
      recipes: [c.recipe],
      severity: c.severity,
      baseSafe: c.baseSafe,
    });
  }

  return [...merged.values()].sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    const safeDiff = (a.baseSafe !== false ? 0 : 1) - (b.baseSafe !== false ? 0 : 1);
    if (safeDiff !== 0) return safeDiff;
    const orderA = baseIndex.byId.get(a.nodeId)?.order ?? 0;
    const orderB = baseIndex.byId.get(b.nodeId)?.order ?? 0;
    if (orderA !== orderB) return orderA - orderB;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Immutably apply the matrix's base-safe auto-fixes to `tree`.
 * Only patches node IDs that exist in `tree`; never mutates `tree` in place.
 */
export function applyStressFixes(tree: DesignNode, matrix: StressMatrixResult): DesignNode {
  const safeFixes = matrix.fixes.filter((fix) => fix.baseSafe !== false);
  if (safeFixes.length === 0) return tree;

  const byNode = new Map<string, StressFix[]>();
  for (const fix of safeFixes) {
    byNode.set(fix.nodeId, [...(byNode.get(fix.nodeId) ?? []), fix]);
  }

  const apply = (node: DesignNode): DesignNode => {
    const own = byNode.get(node.id);
    let nextStyle = {
      ...node.style,
      ...(node.style.padding ? { padding: { ...node.style.padding } } : {}),
    };
    let nextContent = node.content ? { ...node.content } : undefined;

    if (own) {
      for (const fix of own) {
        if (fix.style) {
          nextStyle = {
            ...nextStyle,
            ...fix.style,
            ...(fix.style.padding
              ? { padding: { ...(nextStyle.padding ?? {}), ...fix.style.padding } }
              : {}),
          };
        }
        if (fix.content) {
          nextContent = { ...(nextContent ?? {}), ...fix.content };
        }
      }
    }

    return {
      ...node,
      style: nextStyle,
      ...(nextContent ? { content: nextContent } : {}),
      ...(node.children ? { children: node.children.map(apply) } : {}),
      ...(node.responsiveOverrides
        ? {
            responsiveOverrides: Object.fromEntries(
              Object.entries(node.responsiveOverrides).map(([bp, st]) => [bp, { ...st }]),
            ) as DesignNode["responsiveOverrides"],
          }
        : {}),
      ...(node.hidden ? { hidden: { ...node.hidden } } : {}),
    };
  };

  return apply(tree);
}

/**
 * Run the Atlas M3 stress-test matrix across the requested recipes (default: all 14).
 * Uses `render` (default: locked-down `tryRenderDesignTree`) and `runChecks` per recipe,
 * respecting `deadlineMs` so routes never hang.
 */
export async function runStressTestMatrix(input: {
  tree: DesignNode;
  recipes?: StressRecipeId[];
  tokens?: DesignSystemTokens | null;
  render?: typeof tryRenderDesignTree;
  deadlineMs?: number;
}): Promise<StressMatrixResult> {
  const started = Date.now();
  const deadlineMs = input.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const renderFn = input.render ?? tryRenderDesignTree;

  const requested: StressRecipeId[] = [];
  const seen = new Set<StressRecipeId>();
  const sourceRecipes = input.recipes && input.recipes.length > 0 ? input.recipes : [...STRESS_RECIPE_IDS];
  for (const recipeId of sourceRecipes) {
    if (!seen.has(recipeId) && STRESS_RECIPES[recipeId]) {
      seen.add(recipeId);
      requested.push(recipeId);
    }
  }

  const cells: StressCellResult[] = [];

  for (const recipeId of requested) {
    const spec = STRESS_RECIPES[recipeId];
    const transformed = applyStressRecipe(input.tree, recipeId);

    const elapsed = Date.now() - started;
    const deadlineReached = elapsed >= deadlineMs;

    let rendered: Awaited<ReturnType<typeof tryRenderDesignTree>> = null;
    let renderMs: number | null = null;

    if (!deadlineReached) {
      const renderStarted = Date.now();
      rendered = await renderFn(transformed, spec.viewport);
      renderMs = rendered ? Date.now() - renderStarted : null;
    }

    const report = runChecks({
      tree: transformed,
      breakpoint: spec.breakpoint,
      render: rendered,
      tokens: input.tokens ?? null,
    });

    const status: StressCellStatus =
      report.counts.error > 0 ? "fail" : report.counts.warning > 0 ? "warn" : "pass";

    cells.push({
      recipe: spec.id,
      label: spec.label,
      category: spec.category,
      viewport: spec.viewport,
      breakpoint: spec.breakpoint,
      status,
      rendered: Boolean(rendered),
      renderMs,
      ...(deadlineReached ? { skippedByDeadline: true } : {}),
      issues: report.issues,
      counts: report.counts,
      ranChecks: report.ran,
      skippedChecks: report.skipped,
    });
  }

  const fixes = collectStressFixes(input.tree, cells);
  const uniqueIssueIds = new Set<string>();
  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  let totalErrors = 0;
  let totalWarnings = 0;
  let renderedRecipes = 0;
  let completedRecipes = 0;

  for (const cell of cells) {
    if (!cell.skippedByDeadline) completedRecipes += 1;
    if (cell.rendered) renderedRecipes += 1;
    if (cell.status === "pass") passCount += 1;
    else if (cell.status === "warn") warnCount += 1;
    else failCount += 1;
    totalErrors += cell.counts.error;
    totalWarnings += cell.counts.warning;
    for (const issue of cell.issues) uniqueIssueIds.add(issue.id);
  }

  return {
    cells,
    fixes,
    summary: {
      totalRecipes: requested.length,
      completedRecipes,
      renderedRecipes,
      passCount,
      warnCount,
      failCount,
      totalErrors,
      totalWarnings,
      uniqueIssueCount: uniqueIssueIds.size,
      fixableCount: fixes.filter((f) => f.baseSafe !== false).length,
      durationMs: Date.now() - started,
    },
  };
}
