// lib/agent/agent-critique.ts
// Pure / injectable unbiased server-side design critique engine for MCP agents.
// Combines deterministic layout/a11y checks (`runChecks`), deterministic taste checks
// (`checkTaste`), and a strictly cross-family vision judge (`critique`) whose region
// bboxes are mapped back to concrete DesignNode section & node IDs.

import { createHash } from "node:crypto";
import {
  hasModelKey,
  modelFamily,
  modelFor,
  type ModelRoute,
} from "@/lib/ai/model-router";
import type { DesignNode } from "@/lib/canvas/design-node";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import { renderDesignTree } from "@/lib/render/render";
import type { RenderResult } from "@/lib/render/types";
import { checkTaste } from "@/lib/taste-check/check-taste";
import type { TasteCheckResult } from "@/lib/taste-check/types";
import {
  assertIndependentJudge,
  critique as runJudgeCritique,
  JUDGE_RUBRIC,
  type CritiqueVerdict,
  type JudgeCriterion,
} from "@/lib/verify/judge";
import { runChecks } from "@/lib/verify/scan";
import type { ScanIssue, ScanReport } from "@/lib/verify/types";
import type { TasteProfile } from "@/types/taste-profile";
import {
  judgeReferencesFromPrepared,
  prepareAgentReferences,
  type ReferenceImageFetcher,
} from "./agent-references";

export type CritiqueOverallVerdict = "pass" | "revise" | "fail";

export type AgentCheckIssue = {
  id: string;
  check: ScanIssue["check"];
  severity: ScanIssue["severity"];
  nodeId: string;
  message: string;
  measured?: ScanIssue["measured"];
  patchNode?: {
    itemId: string;
    nodeId: string;
    style?: Record<string, unknown>;
    content?: Record<string, unknown>;
  };
};

export type AgentCritiqueRegionIssue = {
  bbox: [number, number, number, number];
  issue: string;
  sectionIds: string[];
  nodeIds: string[];
};

export type AgentVisualJudgeResult =
  | {
      available: true;
      independent: true;
      judgeModel: string;
      judgeFamily: string;
      authorFamily: string;
      scores: Record<JudgeCriterion, number>;
      rationale: string;
      regionIssues: AgentCritiqueRegionIssue[];
    }
  | {
      available: false;
      independent: false;
      reason: string;
      authorFamily: string;
    };

export type AgentCritiqueResult = {
  artboardHash: string;
  verdict: CritiqueOverallVerdict;
  width: number;
  breakpoint: "desktop" | "mobile";
  referenceCountUsed: number;
  checks: {
    ran: ScanReport["ran"];
    counts: ScanReport["counts"];
    issues: AgentCheckIssue[];
  };
  tasteCheck: TasteCheckResult | null;
  visualJudge: AgentVisualJudgeResult;
  renderedPngDataUrl?: string;
  warnings: string[];
};

const FALLBACK_GOOGLE_JUDGE = "google/gemini-2.5-pro";
const DEFAULT_JUDGE_TIMEOUT_MS = 45_000;

/**
 * Normalize an author model string or MCP client name into a canonical provider family.
 * Defaults to "anthropic" when unknown/empty so `pairwiseJudge` (OpenAI GPT-5) is chosen.
 */
export function normalizeAuthorFamily(input?: string | null): string {
  const raw = (input ?? "").trim().toLowerCase();
  if (!raw) return "anthropic";

  if (raw.includes("/")) {
    const family = modelFamily(raw).trim();
    if (family) return family;
  }

  if (
    raw === "anthropic" ||
    raw.includes("claude") ||
    raw.includes("sonnet") ||
    raw.includes("opus") ||
    raw.includes("haiku")
  ) {
    return "anthropic";
  }

  if (
    raw === "openai" ||
    raw.includes("codex") ||
    raw.includes("gpt") ||
    raw.includes("chatgpt") ||
    /^o[134](?:$|[-_\s])/.test(raw)
  ) {
    return "openai";
  }

  if (
    raw === "google" ||
    raw.includes("gemini") ||
    raw.includes("antigravity")
  ) {
    return "google";
  }

  // Generic IDE hosts (cursor, windsurf, etc.) don't reveal the underlying model;
  // default to anthropic (most common default) unless the caller passes authorModel.
  return "anthropic";
}

/**
 * Pick a configured vision model guaranteed to be from a DIFFERENT provider family
 * than `authorModel` / `clientName`. Never silently returns a same-family model.
 */
export function resolveIndependentCritiqueModel(
  authorInput?: string | null,
  options: {
    hasKey?: (model: string) => boolean;
    routeModel?: (route: ModelRoute) => string;
  } = {},
):
  | {
      available: true;
      judgeModel: string;
      judgeFamily: string;
      authorFamily: string;
    }
  | {
      available: false;
      reason: "no-cross-family-model-configured";
      authorFamily: string;
    } {
  const authorFamily = normalizeAuthorFamily(authorInput);
  const checkKey = options.hasKey ?? hasModelKey;
  const route = options.routeModel ?? modelFor;

  const candidates = Array.from(
    new Set([route("pairwiseJudge"), route("perceive"), FALLBACK_GOOGLE_JUDGE]),
  );

  for (const candidate of candidates) {
    const judgeFamily = modelFamily(candidate);
    if (judgeFamily === authorFamily) continue;
    if (!checkKey(candidate)) continue;
    // Double-check with the canonical guard from lib/verify/judge.ts.
    assertIndependentJudge(candidate, `${authorFamily}/author`);
    return {
      available: true,
      judgeModel: candidate,
      judgeFamily,
      authorFamily,
    };
  }

  return {
    available: false,
    reason: "no-cross-family-model-configured",
    authorFamily,
  };
}

/**
 * Map a normalized [x, y, w, h] judge issue region back to overlapping top-level sections
 * and the most specific overlapping DesignNodes from the Chromium render layout tree.
 */
export function mapRegionToDesignNodes(
  tree: DesignNode,
  render: Pick<RenderResult, "nodes" | "document">,
  bbox: [number, number, number, number],
  maxNodes = 5,
): { sectionIds: string[]; nodeIds: string[] } {
  const docW = Math.max(1, render.document.width);
  const docH = Math.max(1, render.document.height);
  const rx1 = bbox[0] * docW;
  const ry1 = bbox[1] * docH;
  const rx2 = (bbox[0] + bbox[2]) * docW;
  const ry2 = (bbox[1] + bbox[3]) * docH;
  const regionH = Math.max(1, ry2 - ry1);
  const regionArea = Math.max(1, (rx2 - rx1) * regionH);

  // 1. Overlapping top-level sections (matching visual-loop-v3's 30% vertical overlap rule).
  const sectionIds = (tree.children ?? []).flatMap((section) => {
    const box = render.nodes[section.id]?.box;
    if (!box) return [];
    const overlapY = Math.min(ry2, box.y + box.height) - Math.max(ry1, box.y);
    const overlapX = Math.min(rx2, box.x + box.width) - Math.max(rx1, box.x);
    if (overlapX <= 0 || overlapY <= 0) return [];
    const sectionH = Math.max(1, box.height);
    const ratio = Math.max(overlapY / regionH, overlapY / sectionH);
    return ratio >= 0.3 ? [section.id] : [];
  });

  // 2. Specific overlapping nodes (excluding root; preferring deeper/more targeted matches).
  const candidates: Array<{
    id: string;
    depth: number;
    isLeaf: boolean;
    coverage: number;
    overlapArea: number;
  }> = [];

  const walk = (node: DesignNode, depth: number) => {
    if (depth > 0) {
      const box = render.nodes[node.id]?.box;
      if (box && box.width > 0 && box.height > 0) {
        const ox = Math.min(rx2, box.x + box.width) - Math.max(rx1, box.x);
        const oy = Math.min(ry2, box.y + box.height) - Math.max(ry1, box.y);
        if (ox > 0 && oy > 0) {
          const overlapArea = ox * oy;
          const nodeArea = Math.max(1, box.width * box.height);
          const coverage = Math.max(overlapArea / nodeArea, overlapArea / regionArea);
          if (coverage >= 0.15) {
            candidates.push({
              id: node.id,
              depth,
              isLeaf: !node.children?.length,
              coverage,
              overlapArea,
            });
          }
        }
      }
    }
    for (const child of node.children ?? []) {
      walk(child, depth + 1);
    }
  };
  walk(tree, 0);

  // Prefer deeper nodes (depth >= 2) if any matched; otherwise keep section-level matches.
  const deepMatches = candidates.filter((c) => c.depth >= 2);
  const pool = deepMatches.length > 0 ? deepMatches : candidates;

  pool.sort(
    (a, b) =>
      (a.isLeaf === b.isLeaf ? 0 : a.isLeaf ? -1 : 1) ||
      b.coverage - a.coverage ||
      b.depth - a.depth ||
      b.overlapArea - a.overlapArea,
  );

  const nodeIds = pool.slice(0, maxNodes).map((c) => c.id);
  return { sectionIds, nodeIds };
}

export function formatCheckIssueForAgent(itemId: string, issue: ScanIssue): AgentCheckIssue {
  const patches = issue.fix?.patches ?? [];
  const matching = patches.filter((patch) => patch.nodeId === issue.nodeId);
  let patchNode: AgentCheckIssue["patchNode"];

  if (matching.length > 0) {
    const mergedStyle: Record<string, unknown> = {};
    const mergedContent: Record<string, unknown> = {};
    let hasStyle = false;
    let hasContent = false;
    for (const p of matching) {
      if ("style" in p && p.style) {
        Object.assign(mergedStyle, p.style);
        hasStyle = true;
      }
      if ("content" in p && p.content) {
        Object.assign(mergedContent, p.content);
        hasContent = true;
      }
    }
    if (hasStyle || hasContent) {
      patchNode = {
        itemId,
        nodeId: issue.nodeId,
        ...(hasStyle ? { style: mergedStyle } : {}),
        ...(hasContent ? { content: mergedContent } : {}),
      };
    }
  }

  return {
    id: issue.id,
    check: issue.check,
    severity: issue.severity,
    nodeId: issue.nodeId,
    message: issue.message,
    ...(issue.measured !== undefined ? { measured: issue.measured } : {}),
    ...(patchNode ? { patchNode } : {}),
  };
}

export function computeCritiqueVerdict(args: {
  checkErrorCount: number;
  checkWarningCount: number;
  tasteVerdict?: TasteCheckResult["verdict"] | null;
  visualScores?: Record<JudgeCriterion, number> | null;
  visualRegionIssueCount?: number;
}): CritiqueOverallVerdict {
  const minScore = args.visualScores
    ? Math.min(...JUDGE_RUBRIC.map((c) => args.visualScores![c]))
    : null;

  if (
    args.checkErrorCount > 0 ||
    args.tasteVerdict === "off-taste" ||
    (minScore !== null && minScore <= 4)
  ) {
    return "fail";
  }

  if (
    args.checkWarningCount > 0 ||
    args.tasteVerdict === "close" ||
    (minScore !== null && minScore < 7) ||
    (args.visualRegionIssueCount ?? 0) > 0
  ) {
    return "revise";
  }

  return "pass";
}

export function computeArtboardCritiqueHash(tree: DesignNode, width: number): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify({ width, tree }))
    .digest("hex")
    .slice(0, 16)}`;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type ExecuteAgentCritiqueDeps = {
  render?: (tree: DesignNode, viewport: { width: number }) => Promise<RenderResult>;
  runTasteCheck?: typeof checkTaste;
  runJudge?: typeof runJudgeCritique;
  fetchImage?: ReferenceImageFetcher;
  hasKey?: (model: string) => boolean;
  routeModel?: (route: ModelRoute) => string;
  judgeTimeoutMs?: number;
  /** Called right before invoking the paid cross-family vision judge; returning allowed:false skips the LLM judge cleanly. */
  consumeJudgeBudget?: () => Promise<{ allowed: true } | { allowed: false; reason: string }>;
};

export async function executeAgentCritiqueDesign(
  args: {
    itemId: string;
    tree: DesignNode;
    width: number;
    breakpoint: "desktop" | "mobile";
    prompt: string;
    briefText?: string;
    tasteProfile?: TasteProfile | null;
    designTokens?: DesignSystemTokens | null;
    canvasItems: CanvasItem[];
    authorModel?: string | null;
    includeImage?: boolean;
  },
  deps: ExecuteAgentCritiqueDeps = {},
): Promise<AgentCritiqueResult> {
  const sanitizedTree = sanitizeTreeStyles(args.tree);
  const artboardHash = computeArtboardCritiqueHash(sanitizedTree, args.width);
  const warnings: string[] = [];

  const renderFn = deps.render ?? ((tree, vp) => renderDesignTree(tree, { width: vp.width }));
  const rendered = await renderFn(sanitizedTree, { width: args.width });

  // 1. Deterministic structural/layout/a11y checks
  const scan = runChecks({
    tree: sanitizedTree,
    breakpoint: args.breakpoint,
    render: rendered,
    ...(args.designTokens ? { tokens: args.designTokens } : {}),
  });
  const checkIssues = scan.issues.map((issue) => formatCheckIssueForAgent(args.itemId, issue));

  // 2. Deterministic taste check (if project has a taste profile)
  let tasteResult: TasteCheckResult | null = null;
  if (args.tasteProfile) {
    try {
      const tasteFn = deps.runTasteCheck ?? checkTaste;
      tasteResult = await tasteFn({
        taste: args.tasteProfile,
        source: { kind: "artboard", tree: sanitizedTree, width: args.width },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "unknown error";
      warnings.push(`Taste check skipped: ${msg}`);
    }
  } else {
    warnings.push("Taste check skipped: project has no taste profile yet");
  }

  // 3. Prepare top 4 non-muted references as safe data URLs for the cross-family judge
  let judgeReferences: Array<{ url: string; label: string }> = [];
  try {
    const preparedRefs = await prepareAgentReferences({
      items: args.canvasItems,
      maxWidth: 768,
      includeRegions: false,
      fetchImage: deps.fetchImage,
    });
    judgeReferences = judgeReferencesFromPrepared(preparedRefs);
    for (const skipped of preparedRefs.skipped) {
      warnings.push(`Reference ${skipped.id} skipped for visual critique: ${skipped.reason}`);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : "unknown error";
    warnings.push(`Reference preparation skipped: ${msg}`);
  }

  // 4. Cross-family vision judge (strictly independent — never same-family)
  const resolved = resolveIndependentCritiqueModel(args.authorModel, {
    hasKey: deps.hasKey,
    routeModel: deps.routeModel,
  });

  let visualJudge: AgentVisualJudgeResult;
  if (!resolved.available) {
    visualJudge = {
      available: false,
      independent: false,
      reason: resolved.reason,
      authorFamily: resolved.authorFamily,
    };
    warnings.push(
      `Cross-family visual judge unavailable for author family "${resolved.authorFamily}"; returning deterministic checks only.`,
    );
  } else {
    const budget = deps.consumeJudgeBudget
      ? await deps.consumeJudgeBudget()
      : ({ allowed: true } as const);

    if (!budget.allowed) {
      visualJudge = {
        available: false,
        independent: false,
        reason: budget.reason,
        authorFamily: resolved.authorFamily,
      };
      warnings.push(`Cross-family visual judge skipped: ${budget.reason}`);
    } else {
      try {
        const judgeFn = deps.runJudge ?? runJudgeCritique;
        const verdict: CritiqueVerdict = await withTimeout(
          judgeFn(
            { id: args.itemId, image: rendered.png },
            {
              prompt: args.prompt,
              brief: args.briefText,
              references: judgeReferences,
              generatorModel: `${resolved.authorFamily}/author`,
            },
            { model: resolved.judgeModel },
          ),
          deps.judgeTimeoutMs ?? DEFAULT_JUDGE_TIMEOUT_MS,
          "Cross-family visual critique",
        );

        const mappedRegions: AgentCritiqueRegionIssue[] = verdict.regionIssues.map((region) => {
          const mapped = mapRegionToDesignNodes(sanitizedTree, rendered, region.bbox);
          return {
            bbox: region.bbox,
            issue: region.issue,
            sectionIds: mapped.sectionIds,
            nodeIds: mapped.nodeIds,
          };
        });

        visualJudge = {
          available: true,
          independent: true,
          judgeModel: verdict.judgeModel,
          judgeFamily: resolved.judgeFamily,
          authorFamily: resolved.authorFamily,
          scores: verdict.scores,
          rationale: verdict.rationale,
          regionIssues: mappedRegions,
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : "unknown error";
        visualJudge = {
          available: false,
          independent: false,
          reason: `judge-failed: ${msg}`,
          authorFamily: resolved.authorFamily,
        };
        warnings.push(`Cross-family visual judge failed: ${msg}`);
      }
    }
  }

  const verdict = computeCritiqueVerdict({
    checkErrorCount: scan.counts.error,
    checkWarningCount: scan.counts.warning,
    tasteVerdict: tasteResult?.verdict ?? null,
    visualScores: visualJudge.available ? visualJudge.scores : null,
    visualRegionIssueCount: visualJudge.available ? visualJudge.regionIssues.length : 0,
  });

  return {
    artboardHash,
    verdict,
    width: args.width,
    breakpoint: args.breakpoint,
    referenceCountUsed: judgeReferences.length,
    checks: {
      ran: scan.ran,
      counts: scan.counts,
      issues: checkIssues,
    },
    tasteCheck: tasteResult,
    visualJudge,
    ...(args.includeImage ? { renderedPngDataUrl: rendered.png } : {}),
    warnings,
  };
}
