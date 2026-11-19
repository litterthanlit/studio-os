import type { Breakpoint, DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { RenderMetrics } from "@/lib/render/measure";
import type { RenderedNode } from "@/lib/render/types";
import { MIN_TOUCH_TARGET_PX } from "@/lib/verify/checks/touch";
import { runChecks } from "@/lib/verify/scan";
import { indexTree, type TreeIndex } from "@/lib/verify/tree";
import type { CheckId, IssueSeverity, ScanIssue } from "@/lib/verify/types";
import { applyStressRecipe, STRESS_RECIPES } from "./recipes";
import { createStressRenderSession } from "./render-batch";
import {
  STRESS_RECIPE_IDS,
  type StressAdvisory,
  type StressCellResult,
  type StressCellStatus,
  type StressFix,
  type StressIncompleteReason,
  type StressMatrixResult,
  type StressRecipeId,
} from "./types";

const DEFAULT_DEADLINE_MS = 35_000;

const TREE_CHECK_IDS = new Set<CheckId>([
  "contrast",
  "tokens",
  "spacing",
  "headings",
  "alt",
  "consistency",
  "empty-body",
]);

export type StressRenderFn = (
  tree: DesignNode,
  viewport: { width: number; height: number },
) => Promise<RenderMetrics | null>;

type RawFixCandidate = {
  nodeId: string;
  style?: Partial<DesignNodeStyle>;
  responsiveOverrides?: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>;
  content?: Partial<NonNullable<DesignNode["content"]>>;
  label: string;
  issueId: string;
  recipe: StressRecipeId;
  severity: IssueSeverity;
};

type RawAdvisoryCandidate = {
  id: string;
  nodeId: string;
  check: CheckId;
  recipe: StressRecipeId;
  severity: IssueSeverity;
  message: string;
  reason: string;
};

function effectiveDimension(
  node: DesignNode,
  prop: "width" | "minWidth",
  breakpoint: Breakpoint,
): DesignNodeStyle["width"] | DesignNodeStyle["minWidth"] {
  if (
    breakpoint === "mobile" &&
    node.responsiveOverrides?.mobile &&
    prop in node.responsiveOverrides.mobile
  ) {
    return node.responsiveOverrides.mobile[prop];
  }
  return node.style[prop];
}

/**
 * Find the innermost non-root node (self or ancestor) in `baseIndex` whose OWN rendered box
 * actually overflows `viewportWidth` AND whose effective `width` or `minWidth` at `breakpoint`
 * is a rigid pixel number exceeding `viewportWidth`.
 */
function findRigidWidthCulprit(
  nodeId: string,
  viewportWidth: number,
  baseIndex: TreeIndex,
  renderedNodes: Record<string, RenderedNode> | undefined,
  breakpoint: Breakpoint,
): DesignNode | null {
  const entry = baseIndex.byId.get(nodeId);
  if (!entry || entry.ancestors.length === 0) return null;
  if (!renderedNodes) return null;

  // Walk from self up toward root, stopping before the root artboard frame (index 0).
  const chain = [entry.node, ...[...entry.ancestors].slice(1).reverse()];
  for (const candidate of chain) {
    const box = renderedNodes[candidate.id]?.box;
    if (!box) continue;
    const ownBoxOverflows = box.x + box.width > viewportWidth + 1 || box.width > viewportWidth + 1;
    if (!ownBoxOverflows) continue;

    const w = effectiveDimension(candidate, "width", breakpoint);
    const minW = effectiveDimension(candidate, "minWidth", breakpoint);
    if (
      (typeof w === "number" && w > viewportWidth) ||
      (typeof minW === "number" && minW > viewportWidth)
    ) {
      return candidate;
    }
  }
  return null;
}

function isInteractiveNode(node: DesignNode): boolean {
  return (
    node.type === "button" ||
    node.type === "input" ||
    (node.type === "text" && Boolean(node.content?.href))
  );
}

function severityRank(severity: IssueSeverity): number {
  return severity === "error" ? 0 : 1;
}

function recipeDistortionReason(recipe: StressRecipeId, check: CheckId): string {
  if (recipe === "dark" && check === "contrast") {
    return "Occurs only on the simulated dark surface; define dark-theme color tokens instead of overwriting light-mode base colors.";
  }
  if (recipe === "dark") {
    return "Occurs only under the simulated dark surface recipe and not on the base desktop tree.";
  }
  if (recipe === "text-200") {
    return "Occurs only under 200% text scaling; review typography and container flexibility rather than overwriting desktop base sizes.";
  }
  if (recipe === "rtl") {
    return "Occurs only under RTL mirroring; review directional layout rather than overwriting LTR desktop base styles.";
  }
  if (recipe === "viewport-320" || recipe === "viewport-375") {
    return "Occurs only under mobile breakpoint overrides; update responsiveOverrides.mobile rather than desktop base styles.";
  }
  return `Occurs only under the "${recipe}" stress recipe and not on the base desktop tree.`;
}

function cloneStylePatch(style: Partial<DesignNodeStyle>): Partial<DesignNodeStyle> {
  return {
    ...style,
    ...(style.padding ? { padding: { ...style.padding } } : {}),
  };
}

function mergeStyleObjects(
  base: Partial<DesignNodeStyle>,
  incoming: Partial<DesignNodeStyle>,
): Partial<DesignNodeStyle> {
  const merged: Partial<DesignNodeStyle> = {
    ...base,
    ...incoming,
    ...(incoming.padding
      ? { padding: { ...(base.padding ?? {}), ...incoming.padding } }
      : base.padding
        ? { padding: { ...base.padding } }
        : {}),
  };
  // Preserve stricter numeric minimum touch target dimensions when combining mobile overflow + touch fixes.
  if (typeof base.minWidth === "number" && typeof incoming.minWidth === "number") {
    merged.minWidth = Math.max(base.minWidth, incoming.minWidth);
  }
  if (typeof base.minHeight === "number" && typeof incoming.minHeight === "number") {
    merged.minHeight = Math.max(base.minHeight, incoming.minHeight);
  }
  return merged;
}

/**
 * Derive verified base-safe `patch_node`-compatible fixes and separate recipe-specific `advisories`.
 *
 * Every tree-level fix is re-derived strictly on the unmodified `baseTree` (never copied from a
 * distorted recipe tree such as `text-200`, `rtl`, `dark`, or resolved mobile overrides).
 * Mobile-only `touch` and rigid-width `overflow` fixes are emitted strictly under
 * `responsiveOverrides.mobile` so desktop base styles are never corrupted.
 */
export function collectStressFixes(
  baseTree: DesignNode,
  cells: StressCellResult[],
  options?: {
    tokens?: DesignSystemTokens | null;
    renderedNodesByRecipe?: Partial<Record<StressRecipeId, Record<string, RenderedNode>>>;
  },
): { fixes: StressFix[]; advisories: StressAdvisory[] } {
  const baseIndex = indexTree(baseTree);
  const baseTreeReport = runChecks({
    tree: baseTree,
    breakpoint: "desktop",
    render: null,
    tokens: options?.tokens ?? null,
  });

  const baseIssuesById = new Map<string, ScanIssue>();
  for (const baseIssue of baseTreeReport.issues) {
    baseIssuesById.set(baseIssue.id, baseIssue);
  }

  const fixCandidates: RawFixCandidate[] = [];
  const advisoryCandidates: RawAdvisoryCandidate[] = [];

  for (const cell of cells) {
    const renderedNodes = options?.renderedNodesByRecipe?.[cell.recipe];

    for (const issue of cell.issues) {
      // Synthetic nodes injected by stress recipes (empty/loading/error/forbidden/success/many)
      // do not exist in the base artboard and can never be patched directly.
      if (!baseIndex.byId.has(issue.nodeId)) {
        advisoryCandidates.push({
          id: `advisory:${issue.id}`,
          nodeId: issue.nodeId,
          check: issue.check,
          recipe: cell.recipe,
          severity: issue.severity,
          message: issue.message,
          reason: "Targets a synthetic node injected by the stress recipe that does not exist in the base artboard.",
        });
        continue;
      }

      // 1. Tree-level checks: NEVER take patch values from the distorted recipe tree.
      if (TREE_CHECK_IDS.has(issue.check)) {
        const baseIssue = baseIssuesById.get(issue.id);
        if (baseIssue?.fix && baseIssue.fix.patches.length > 0) {
          for (const patch of baseIssue.fix.patches) {
            if (!baseIndex.byId.has(patch.nodeId)) continue;
            fixCandidates.push({
              nodeId: patch.nodeId,
              ...("style" in patch
                ? { style: cloneStylePatch(patch.style) }
                : { content: { ...patch.content } }),
              label: baseIssue.fix.label,
              issueId: baseIssue.id,
              recipe: cell.recipe,
              severity:
                severityRank(baseIssue.severity) <= severityRank(issue.severity)
                  ? baseIssue.severity
                  : issue.severity,
            });
          }
        } else if (baseIssue) {
          advisoryCandidates.push({
            id: `advisory:${issue.id}`,
            nodeId: issue.nodeId,
            check: issue.check,
            recipe: cell.recipe,
            severity: issue.severity,
            message: baseIssue.message,
            reason: "Detected on the base tree, but requires manual design review (no safe automated fix available).",
          });
        } else {
          advisoryCandidates.push({
            id: `advisory:${issue.id}`,
            nodeId: issue.nodeId,
            check: issue.check,
            recipe: cell.recipe,
            severity: issue.severity,
            message: issue.message,
            reason: recipeDistortionReason(cell.recipe, issue.check),
          });
        }
        continue;
      }

      // 2. Render-only touch target check (mobile recipes only): scope strictly to responsiveOverrides.mobile.
      if (issue.check === "touch") {
        const baseEntry = baseIndex.byId.get(issue.nodeId)!;
        if (cell.breakpoint === "mobile" && isInteractiveNode(baseEntry.node)) {
          const mobileTouch: Partial<DesignNodeStyle> = {};
          const measuredWidth = typeof issue.measured?.width === "number" ? issue.measured.width : undefined;
          const measuredHeight = typeof issue.measured?.height === "number" ? issue.measured.height : undefined;
          if (measuredHeight !== undefined) {
            if (measuredHeight < MIN_TOUCH_TARGET_PX) mobileTouch.minHeight = MIN_TOUCH_TARGET_PX;
          }
          if (measuredWidth !== undefined) {
            if (measuredWidth < MIN_TOUCH_TARGET_PX) mobileTouch.minWidth = MIN_TOUCH_TARGET_PX;
          }
          if (Object.keys(mobileTouch).length === 0 && issue.fix?.patches) {
            for (const patch of issue.fix.patches) {
              if ("style" in patch && patch.nodeId === baseEntry.node.id) {
                if (typeof patch.style.minHeight === "number") mobileTouch.minHeight = MIN_TOUCH_TARGET_PX;
                if (typeof patch.style.minWidth === "number") mobileTouch.minWidth = MIN_TOUCH_TARGET_PX;
              }
            }
          }
          if (Object.keys(mobileTouch).length > 0) {
            fixCandidates.push({
              nodeId: baseEntry.node.id,
              responsiveOverrides: { mobile: mobileTouch },
              label: `Grow "${baseEntry.node.name}" mobile tap target to ${MIN_TOUCH_TARGET_PX}px`,
              issueId: issue.id,
              recipe: cell.recipe,
              severity: issue.severity,
            });
            continue;
          }
        }
        advisoryCandidates.push({
          id: `advisory:${issue.id}`,
          nodeId: issue.nodeId,
          check: issue.check,
          recipe: cell.recipe,
          severity: issue.severity,
          message: issue.message,
          reason: "Touch target sizing requires manual review on this element.",
        });
        continue;
      }

      // 3. Render-only overflow check: attribute strictly to the innermost rigid-width culprit whose
      //    own rendered box overflows, and scope fixes to responsiveOverrides.mobile on mobile recipes only.
      if (issue.check === "overflow") {
        if (issue.id.endsWith(":edge") && cell.breakpoint === "mobile") {
          const culprit = findRigidWidthCulprit(
            issue.nodeId,
            cell.viewport.width,
            baseIndex,
            renderedNodes,
            cell.breakpoint,
          );
          if (culprit) {
            fixCandidates.push({
              nodeId: culprit.id,
              responsiveOverrides: { mobile: { width: "fill", minWidth: 0 } },
              label: `Make "${culprit.name}" responsive on mobile (width: fill)`,
              issueId: issue.id,
              recipe: cell.recipe,
              severity: issue.severity,
            });
            continue;
          }
          advisoryCandidates.push({
            id: `advisory:${issue.id}`,
            nodeId: issue.nodeId,
            check: issue.check,
            recipe: cell.recipe,
            severity: issue.severity,
            message: issue.message,
            reason:
              "Overflow is caused by layout positioning or non-rigid children rather than a single rigid pixel width exceeding the mobile viewport; adjust flex wrapping or spacing manually.",
          });
          continue;
        }

        advisoryCandidates.push({
          id: `advisory:${issue.id}`,
          nodeId: issue.nodeId,
          check: issue.check,
          recipe: cell.recipe,
          severity: issue.severity,
          message: issue.message,
          reason:
            cell.breakpoint !== "mobile"
              ? `Overflow occurs on desktop/tablet recipe "${cell.recipe}"; adjust responsive layout manually rather than overwriting desktop fixed widths.`
              : "Clipped or squeezed overflow requires manual layout or copy review.",
        });
        continue;
      }

      // 4. All other render checks (e.g. alignment): advisory only.
      advisoryCandidates.push({
        id: `advisory:${issue.id}`,
        nodeId: issue.nodeId,
        check: issue.check,
        recipe: cell.recipe,
        severity: issue.severity,
        message: issue.message,
        reason: "Requires manual layout review; no safe automated patch is available.",
      });
    }
  }

  fixCandidates.sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    const orderA = baseIndex.byId.get(a.nodeId)?.order ?? 0;
    const orderB = baseIndex.byId.get(b.nodeId)?.order ?? 0;
    if (orderA !== orderB) return orderA - orderB;
    return a.issueId.localeCompare(b.issueId);
  });

  const mergedFixes = new Map<string, StressFix>();
  for (const c of fixCandidates) {
    const kind = c.responsiveOverrides
      ? "responsiveOverrides"
      : c.style
        ? "style"
        : "content";
    const keys =
      kind === "responsiveOverrides"
        ? Object.keys(c.responsiveOverrides!).sort().join(",")
        : Object.keys((c.style ?? c.content ?? {}) as Record<string, unknown>)
            .sort()
            .join(",");
    const dedupeKey = `${c.nodeId}:${kind}:${keys}`;

    const existing = mergedFixes.get(dedupeKey);
    if (existing) {
      if (!existing.issueIds.includes(c.issueId)) existing.issueIds.push(c.issueId);
      if (!existing.recipes.includes(c.recipe)) existing.recipes.push(c.recipe);
      if (severityRank(c.severity) < severityRank(existing.severity)) {
        existing.severity = c.severity;
      }
      if (c.responsiveOverrides) {
        const nextOverrides: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>> = {
          ...(existing.responsiveOverrides ?? {}),
        };
        for (const [bp, patchStyle] of Object.entries(c.responsiveOverrides) as Array<
          [Breakpoint, Partial<DesignNodeStyle>]
        >) {
          if (!patchStyle) continue;
          nextOverrides[bp] = nextOverrides[bp]
            ? mergeStyleObjects(nextOverrides[bp]!, patchStyle)
            : cloneStylePatch(patchStyle);
        }
        existing.responsiveOverrides = nextOverrides;
      }
      continue;
    }

    const responsiveOverrides = c.responsiveOverrides
      ? (Object.fromEntries(
          Object.entries(c.responsiveOverrides).map(([bp, st]) => [bp, cloneStylePatch(st ?? {})]),
        ) as Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>)
      : undefined;

    mergedFixes.set(dedupeKey, {
      id: `fix:${c.nodeId}:${kind}:${keys}`,
      nodeId: c.nodeId,
      ...(c.style ? { style: cloneStylePatch(c.style) } : {}),
      ...(responsiveOverrides ? { responsiveOverrides } : {}),
      ...(c.content ? { content: { ...c.content } } : {}),
      label: c.label,
      issueIds: [c.issueId],
      recipes: [c.recipe],
      severity: c.severity,
    });
  }

  const mergedAdvisories = new Map<string, StressAdvisory>();
  for (const a of advisoryCandidates) {
    const existing = mergedAdvisories.get(a.id);
    if (existing) {
      if (!existing.recipes.includes(a.recipe)) existing.recipes.push(a.recipe);
      if (severityRank(a.severity) < severityRank(existing.severity)) {
        existing.severity = a.severity;
      }
      continue;
    }
    mergedAdvisories.set(a.id, {
      id: a.id,
      nodeId: a.nodeId,
      check: a.check,
      recipes: [a.recipe],
      severity: a.severity,
      message: a.message,
      reason: a.reason,
    });
  }

  const fixes = [...mergedFixes.values()].sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    const orderA = baseIndex.byId.get(a.nodeId)?.order ?? 0;
    const orderB = baseIndex.byId.get(b.nodeId)?.order ?? 0;
    if (orderA !== orderB) return orderA - orderB;
    return a.id.localeCompare(b.id);
  });

  const advisories = [...mergedAdvisories.values()].sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    const orderA = baseIndex.byId.get(a.nodeId)?.order ?? Number.MAX_SAFE_INTEGER;
    const orderB = baseIndex.byId.get(b.nodeId)?.order ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return a.id.localeCompare(b.id);
  });

  return { fixes, advisories };
}

/**
 * Immutably apply the matrix's verified base-safe fixes (including breakpoint-scoped
 * `responsiveOverrides`) to `tree`. Only patches node IDs that exist in `tree`; never mutates `tree`.
 */
export function applyStressFixes(tree: DesignNode, matrix: StressMatrixResult): DesignNode {
  if (matrix.fixes.length === 0) return tree;

  const byNode = new Map<string, StressFix[]>();
  for (const fix of matrix.fixes) {
    byNode.set(fix.nodeId, [...(byNode.get(fix.nodeId) ?? []), fix]);
  }

  const apply = (node: DesignNode): DesignNode => {
    const own = byNode.get(node.id);
    let nextStyle: DesignNodeStyle = {
      ...node.style,
      ...(node.style.padding ? { padding: { ...node.style.padding } } : {}),
    };
    let nextContent = node.content ? { ...node.content } : undefined;
    let nextOverrides: DesignNode["responsiveOverrides"] = node.responsiveOverrides
      ? (Object.fromEntries(
          Object.entries(node.responsiveOverrides).map(([bp, st]) => [bp, cloneStylePatch(st ?? {})]),
        ) as DesignNode["responsiveOverrides"])
      : undefined;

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
        if (fix.responsiveOverrides) {
          const mergedOverrides: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>> = {
            ...(nextOverrides ?? {}),
          };
          for (const [bp, overrideStyle] of Object.entries(fix.responsiveOverrides) as Array<
            [Breakpoint, Partial<DesignNodeStyle>]
          >) {
            if (!overrideStyle) continue;
            mergedOverrides[bp] = mergedOverrides[bp]
              ? mergeStyleObjects(mergedOverrides[bp]!, overrideStyle)
              : cloneStylePatch(overrideStyle);
          }
          nextOverrides = mergedOverrides;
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
      ...(nextOverrides ? { responsiveOverrides: nextOverrides } : {}),
      ...(node.hidden ? { hidden: { ...node.hidden } } : {}),
    };
  };

  return apply(tree);
}

async function runCustomRenderWithDeadline(
  renderFn: StressRenderFn,
  tree: DesignNode,
  viewport: { width: number; height: number },
  deadlineAt: number,
): Promise<{ metrics: RenderMetrics | null; timedOut: boolean }> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) {
    return { metrics: null, timedOut: true };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const workPromise = Promise.resolve()
    .then(() => renderFn(tree, viewport))
    .then(
      (metrics) => ({ kind: "ok" as const, metrics }),
      () => ({ kind: "error" as const }),
    );
  const timeoutPromise = new Promise<{ kind: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), Math.max(1, remaining));
  });

  try {
    const outcome = await Promise.race([workPromise, timeoutPromise]);
    if (outcome.kind === "timeout") {
      return { metrics: null, timedOut: true };
    }
    if (outcome.kind === "error") {
      return { metrics: null, timedOut: false };
    }
    return { metrics: outcome.metrics, timedOut: false };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void workPromise.catch(() => undefined);
  }
}

/**
 * Run the Atlas M3 stress-test matrix across the requested recipes (default: all 14).
 * Uses a single-browser locked-down batch session (`createStressRenderSession`) by default,
 * or an injected `render` seam for deterministic offline/stall proofs, enforcing `deadlineMs`.
 */
export async function runStressTestMatrix(input: {
  tree: DesignNode;
  recipes?: StressRecipeId[];
  tokens?: DesignSystemTokens | null;
  render?: StressRenderFn;
  deadlineMs?: number;
}): Promise<StressMatrixResult> {
  const started = Date.now();
  const deadlineMs = input.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const deadlineAt = started + deadlineMs;
  const session = input.render ? null : createStressRenderSession(deadlineAt);

  const requested: StressRecipeId[] = [];
  const seen = new Set<StressRecipeId>();
  const sourceRecipes =
    input.recipes && input.recipes.length > 0 ? input.recipes : [...STRESS_RECIPE_IDS];
  for (const recipeId of sourceRecipes) {
    if (!seen.has(recipeId) && STRESS_RECIPES[recipeId]) {
      seen.add(recipeId);
      requested.push(recipeId);
    }
  }

  const cells: StressCellResult[] = [];
  const renderedNodesByRecipe: Partial<Record<StressRecipeId, Record<string, RenderedNode>>> = {};
  let deadlineExpired = false;

  try {
    for (const recipeId of requested) {
      const spec = STRESS_RECIPES[recipeId];
      const transformed = applyStressRecipe(input.tree, recipeId);

      let deadlineReached = deadlineExpired || Date.now() >= deadlineAt;
      let rendered: RenderMetrics | null = null;
      let renderMs: number | null = null;

      if (!deadlineReached) {
        const renderStarted = Date.now();
        if (input.render) {
          const attempt = await runCustomRenderWithDeadline(
            input.render,
            transformed,
            spec.viewport,
            deadlineAt,
          );
          if (attempt.timedOut) {
            deadlineReached = true;
            deadlineExpired = true;
          } else if (attempt.metrics) {
            rendered = attempt.metrics;
            renderMs = Date.now() - renderStarted;
          }
        } else if (session) {
          const attempt = await session.render(transformed, spec.viewport);
          if (attempt.timedOut) {
            deadlineReached = true;
            deadlineExpired = true;
          } else if (attempt.metrics) {
            rendered = attempt.metrics;
            renderMs = Date.now() - renderStarted;
          }
        }
      }

      if (rendered) {
        renderedNodesByRecipe[spec.id] = rendered.nodes;
      }

      const report = runChecks({
        tree: transformed,
        breakpoint: spec.breakpoint,
        render: rendered,
        tokens: input.tokens ?? null,
      });

      let status: StressCellStatus;
      let incompleteReason: StressIncompleteReason | undefined;
      if (report.counts.error > 0) {
        status = "fail";
      } else if (deadlineReached || !rendered) {
        status = "incomplete";
        incompleteReason = deadlineReached ? "deadline" : "render-unavailable";
      } else if (report.counts.warning > 0) {
        status = "warn";
      } else {
        status = "pass";
      }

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
        ...(incompleteReason ? { incompleteReason } : {}),
        issues: report.issues,
        counts: report.counts,
        ranChecks: report.ran,
        skippedChecks: report.skipped,
      });
    }
  } finally {
    await session?.close();
  }

  const { fixes, advisories } = collectStressFixes(input.tree, cells, {
    tokens: input.tokens ?? null,
    renderedNodesByRecipe,
  });

  const uniqueIssueIds = new Set<string>();
  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  let incompleteCount = 0;
  let totalErrors = 0;
  let totalWarnings = 0;
  let renderedRecipes = 0;
  let completedRecipes = 0;

  for (const cell of cells) {
    if (!cell.skippedByDeadline) completedRecipes += 1;
    if (cell.rendered) renderedRecipes += 1;
    if (cell.status === "pass") passCount += 1;
    else if (cell.status === "warn") warnCount += 1;
    else if (cell.status === "fail") failCount += 1;
    else incompleteCount += 1;
    totalErrors += cell.counts.error;
    totalWarnings += cell.counts.warning;
    for (const issue of cell.issues) uniqueIssueIds.add(issue.id);
  }

  return {
    cells,
    fixes,
    advisories,
    summary: {
      totalRecipes: requested.length,
      completedRecipes,
      renderedRecipes,
      passCount,
      warnCount,
      failCount,
      incompleteCount,
      totalErrors,
      totalWarnings,
      uniqueIssueCount: uniqueIssueIds.size,
      fixableCount: fixes.length,
      advisoryCount: advisories.length,
      durationMs: Date.now() - started,
    },
  };
}
