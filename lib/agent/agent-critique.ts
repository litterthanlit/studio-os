// lib/agent/agent-critique.ts
// Pure / injectable unbiased server-side design critique engine for MCP agents.
// Combines deterministic layout/a11y checks (`runChecks`), deterministic taste checks
// (`checkTaste`), and a strictly cross-family vision judge (`critique`) whose region
// bboxes are mapped back to concrete DesignNode section & node IDs.

import { createHash } from "node:crypto";
import {
  hasModelKey,
  modelFor,
  type ModelRoute,
} from "@/lib/ai/model-router";
import { BREAKPOINT_WIDTHS, MOBILE_MEDIA_MAX_WIDTH, type Breakpoint } from "@/lib/canvas/compose";
import { resolveTree as resolveComponentTree } from "@/lib/canvas/component-resolver";
import type { ComponentMaster, DesignNode } from "@/lib/canvas/design-node";
import { sanitizeDesignVariableStore, type DesignVariableStore } from "@/lib/canvas/design-variables";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import { artboardBreakpoint, resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import {
  collectDesignFontFamilies,
  SYMBOL_FALLBACK_FAMILIES,
  treeUsesUnicodeSymbols,
} from "@/lib/canvas/font-links";
import { launchRenderBrowser, lockDownPage, setContentAndWaitForIdle } from "@/lib/render/browser";
import { measureRenderedNodes } from "@/lib/render/measure";
import { buildRenderDocument, designTreeHash, designVariablesHash, renderDesignTree, withRenderCsp } from "@/lib/render/render";
import type { FontCheck, RenderedNode, RenderResult, RenderViewport } from "@/lib/render/types";
import { checkTaste } from "@/lib/taste-check/check-taste";
import { collectPageFacts, MAX_ELEMENTS } from "@/lib/taste-check/collect-in-page";
import type { PageFacts, TasteCheckResult } from "@/lib/taste-check/types";
import {
  assertIndependentJudge,
  critique as runJudgeCritique,
  JUDGE_RUBRIC,
  type CritiqueVerdict,
  type JudgeCriterion,
} from "@/lib/verify/judge";
import { runChecks } from "@/lib/verify/scan";
import { indexTree } from "@/lib/verify/tree";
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
    breakpoint?: "desktop" | "mobile";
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
export const MIN_CRITIQUE_WIDTH = 320;
export const MAX_CRITIQUE_WIDTH = 2560;
export const MOBILE_VIEWPORT_MAX = MOBILE_MEDIA_MAX_WIDTH;
const KNOWN_MODEL_FAMILIES = new Set([
  "anthropic", "openai", "google", "deepseek", "meta-llama", "mistralai", "qwen", "x-ai",
]);

/** Recognize an explicit provider or model identifier. An MCP host does not disclose its model. */
export function normalizeAuthorFamily(input?: string | null): string | null {
  const raw = (input ?? "").trim().toLowerCase();
  const family = raw.match(/^([a-z][a-z0-9-]*)(?:\/[a-z0-9][a-z0-9._:+-]*)?$/)?.[1];
  const canonical = family === "xai" ? "x-ai" : family;
  if (canonical && KNOWN_MODEL_FAMILIES.has(canonical)) return canonical;
  if (/^(?:claude(?:-(?:\d|sonnet|opus|haiku)[a-z0-9.-]*)?|(?:sonnet|opus|haiku)(?:-\d[a-z0-9.-]*)?)$/.test(raw)) return "anthropic";
  if (/^(?:gpt(?:-\d[a-z0-9.+-]*)?|o[134](?:-[a-z0-9.-]+)*|codex-mini-latest)$/.test(raw)) return "openai";
  if (/^gemini(?:-\d[a-z0-9.-]*)?$/.test(raw)) return "google";
  return null;
}

/**
 * Pick a configured vision model from a different provider family than the known author.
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
      reason: "author-model-unknown" | "no-cross-family-model-configured";
      authorFamily: string;
    } {
  const authorFamily = normalizeAuthorFamily(authorInput);
  if (!authorFamily) return { available: false, reason: "author-model-unknown", authorFamily: "unknown" };
  const checkKey = options.hasKey ?? hasModelKey;
  const route = options.routeModel ?? modelFor;

  const candidates = Array.from(
    new Set([route("pairwiseJudge"), route("perceive"), FALLBACK_GOOGLE_JUDGE]),
  );

  for (const candidate of candidates) {
    const judgeFamily = normalizeAuthorFamily(candidate);
    if (!judgeFamily || judgeFamily === authorFamily) continue;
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

/** Use the canvas breakpoint unless a width was requested. Native mobile artboards stay mobile. */
export function resolveCritiqueViewport(
  item: CanvasItem,
  requestedWidth: number | undefined,
  activeBreakpoint: Breakpoint,
): { width: number; breakpoint: Breakpoint } {
  const width = requestedWidth === undefined ? undefined : Math.round(requestedWidth);
  const requestedBreakpoint = width === undefined ? activeBreakpoint : width <= MOBILE_VIEWPORT_MAX ? "mobile" : "desktop";
  const artboard = item.kind === "artboard" ? item : null;
  const breakpoint = artboardBreakpoint(artboard, requestedBreakpoint);
  const fallbackWidth = artboard
    ? artboard.breakpoint === breakpoint &&
      artboard.width > 0 &&
      (breakpoint === "desktop" || artboard.width !== BREAKPOINT_WIDTHS.desktop)
      ? Math.round(artboard.width)
      : BREAKPOINT_WIDTHS[breakpoint]
    : Math.max(MIN_CRITIQUE_WIDTH, Math.min(MAX_CRITIQUE_WIDTH, Math.round(item.width || BREAKPOINT_WIDTHS.desktop)));
  return { width: width ?? fallbackWidth, breakpoint };
}

/** Freeze the selected styles so HTML export cannot apply a different breakpoint at this width. */
function materializeCritiqueTree(tree: DesignNode, components: ComponentMaster[], breakpoint: Breakpoint): DesignNode {
  const resolved = resolveBreakpointTree(resolveComponentTree(tree, components), breakpoint);
  function stripOverrides(node: DesignNode): DesignNode {
    const { responsiveOverrides: _overrides, hidden, ...rest } = node;
    void _overrides;
    const frozenHidden = hidden
      ? { desktop: Boolean(hidden[breakpoint]), mobile: Boolean(hidden[breakpoint]) }
      : undefined;
    return {
      ...rest,
      ...(frozenHidden ? { hidden: frozenHidden } : {}),
      ...(node.children ? { children: node.children.map(stripOverrides) } : {}),
    };
  }
  return sanitizeTreeStyles(stripOverrides(resolved));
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

function formatCheckIssueForAgent(
  itemId: string,
  issue: ScanIssue,
  sourceNode: DesignNode | undefined,
  breakpoint: Breakpoint,
): AgentCheckIssue {
  const patches = issue.fix?.patches ?? [];
  // Component descendants exist in the critique tree only; patch_node edits the saved tree.
  const matching = sourceNode ? patches.filter((patch) => patch.nodeId === issue.nodeId) : [];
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
        ...(breakpoint === "mobile" ? { breakpoint: "mobile" } : {}),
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

export function computeArtboardCritiqueHash(
  tree: DesignNode,
  width: number,
  variableStore?: DesignVariableStore | null,
): string {
  const cleanVariables = variableStore ? sanitizeDesignVariableStore(variableStore) : undefined;
  const payload = cleanVariables ? { width, tree, variables: cleanVariables } : { width, tree };
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(payload))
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
    if (timer !== undefined) clearTimeout(timer);
    promise.catch(() => undefined);
  }
}

const CRITIQUE_VIEWPORT_HEIGHT = 720;
const TASTE_CHECK_VIEWPORT_HEIGHT = 900;
const CRITIQUE_SCREENSHOT_TIMEOUT_MS = 12_000;
const CRITIQUE_FACTS_TIMEOUT_MS = 5_000;
const MEASURE_NODES_SCRIPT = `(() => {
  globalThis.__name = globalThis.__name || ((fn) => fn);
  const measured = (${measureRenderedNodes.toString()})(document.body, 1);
  const scroller = document.scrollingElement || document.documentElement;
  return { ...measured, document: { width: scroller.scrollWidth, height: scroller.scrollHeight } };
})()`;

async function closePageBounded(page: { close(): Promise<void> }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    page.close().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 2_000);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function closeBrowserBounded(browser: Awaited<ReturnType<typeof launchRenderBrowser>>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closed = await Promise.race([
    browser
      .close()
      .then(() => true)
      .catch(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 3_000);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
  if (!closed) {
    try {
      browser.process()?.kill("SIGKILL");
    } catch {
      // Ignore kill errors if the Chromium child already exited.
    }
    try {
      browser.disconnect();
    } catch {
      // Ignore disconnect errors if the transport already closed.
    }
  }
}

/**
 * Single locked-down Chromium render pass that captures both `RenderResult` (for `runChecks` and
 * the visual judge at height 720) and `PageFacts` (for `checkTaste` at height 900) so
 * `critique_design` never launches headless Chromium twice on the same tree.
 */
export async function renderCritiqueTreeSinglePass(
  tree: DesignNode,
  width: number,
  options?: { variableStore?: DesignVariableStore | null },
): Promise<{ rendered: RenderResult; pageFacts?: PageFacts }> {
  const vp: RenderViewport = { width, height: CRITIQUE_VIEWPORT_HEIGHT, deviceScaleFactor: 1 };
  const cleanVariables = options?.variableStore
    ? sanitizeDesignVariableStore(options.variableStore)
    : undefined;
  const treeHash = designTreeHash(tree);
  const varsHash = designVariablesHash(cleanVariables);
  const cacheKey = varsHash
    ? `${treeHash}:${vp.width}x${vp.height}@${vp.deviceScaleFactor}:v=${varsHash}`
    : `${treeHash}:${vp.width}x${vp.height}@${vp.deviceScaleFactor}`;
  const fontFamilies = [
    ...collectDesignFontFamilies(tree),
    ...(treeUsesUnicodeSymbols(tree) ? SYMBOL_FALLBACK_FAMILIES : []),
  ];
  const html = buildRenderDocument(
    tree,
    cleanVariables ? { variableStore: cleanVariables } : undefined,
  );
  const started = Date.now();
  const browser = await launchRenderBrowser();
  let browserClosed = false;
  const ensureBrowserClosed = async () => {
    if (browserClosed) return;
    browserClosed = true;
    await closeBrowserBounded(browser);
  };

  try {
    const page = await browser.newPage();
    await lockDownPage(page, "design");
    await page.emulateTimezone("UTC");
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
    await page.setViewport(vp);
    await setContentAndWaitForIdle(page, withRenderCsp(html, "design"), 20_000);

    const fonts: FontCheck[] = await page.evaluate(async (families: string[]) => {
      await Promise.all(families.map((family) => document.fonts.load(`16px "${family}"`).catch(() => [])));
      await document.fonts.ready;
      return families.map((family) => ({
        family,
        loaded:
          document.fonts.check(`16px "${family}"`) &&
          [...document.fonts].some((face) => face.family.replace(/["']/g, "") === family && face.status === "loaded"),
      }));
    }, fontFamilies);
    await page.evaluate(() =>
      Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null)))),
    );

    const measured = (await page.evaluate(MEASURE_NODES_SCRIPT)) as {
      nodes: Record<string, RenderedNode>;
      document: { width: number; height: number };
    };

    let buffer: Uint8Array;
    try {
      buffer = await withTimeout(
        page.screenshot({ type: "png", fullPage: true, captureBeyondViewport: true }),
        CRITIQUE_SCREENSHOT_TIMEOUT_MS,
        "Critique screenshot",
      );
    } catch {
      await closePageBounded(page);
      await ensureBrowserClosed();
      const fallback = await renderDesignTree(
        tree,
        { width },
        cleanVariables ? { variableStore: cleanVariables } : undefined,
      );
      return { rendered: fallback };
    }
    const renderMs = Date.now() - started;

    let pageFacts: PageFacts | undefined;
    try {
      await page.setViewport({ width, height: TASTE_CHECK_VIEWPORT_HEIGHT, deviceScaleFactor: 1 });
      await page.evaluate("globalThis.__name = globalThis.__name || ((fn) => fn)");
      const rawFacts = await withTimeout(
        page.evaluate(
          collectPageFacts,
          "body > [data-node-id]",
          MAX_ELEMENTS,
          "artboard" as const,
        ),
        CRITIQUE_FACTS_TIMEOUT_MS,
        "Critique page facts",
      );
      if (rawFacts && typeof rawFacts === "object" && !("error" in rawFacts)) {
        pageFacts = rawFacts;
      }
    } catch {
      // Fall back to checkTaste's own measure path if in-page fact collection failed.
    }

    return {
      rendered: {
        cacheKey,
        treeHash,
        viewport: vp,
        png: `data:image/png;base64,${Buffer.from(buffer).toString("base64")}`,
        document: measured.document,
        nodes: measured.nodes,
        fonts,
        ms: renderMs,
      },
      pageFacts,
    };
  } finally {
    await ensureBrowserClosed();
  }
}

export type ExecuteAgentCritiqueDeps = {
  render?: (
    tree: DesignNode,
    viewport: { width: number },
    options?: { variableStore?: DesignVariableStore | null },
  ) => Promise<RenderResult>;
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
    breakpoint: Breakpoint;
    prompt: string;
    briefText?: string;
    tasteProfile?: TasteProfile | null;
    layeredTaste?: import("@/lib/taste/compile").LayeredTaste | null;
    designTokens?: DesignSystemTokens | null;
    canvasItems: CanvasItem[];
    components?: ComponentMaster[];
    variableStore?: DesignVariableStore | null;
    authorModel?: string | null;
    includeImage?: boolean;
  },
  deps: ExecuteAgentCritiqueDeps = {},
): Promise<AgentCritiqueResult> {
  const critiqueTree = materializeCritiqueTree(args.tree, args.components ?? [], args.breakpoint);
  const cleanVariables = args.variableStore
    ? sanitizeDesignVariableStore(args.variableStore)
    : undefined;
  const artboardHash = computeArtboardCritiqueHash(critiqueTree, args.width, cleanVariables);
  const warnings: string[] = [];
  const effectiveTaste = args.layeredTaste?.tasteProfile ?? args.tasteProfile;

  let rendered: RenderResult;
  let sharedPageFacts: PageFacts | undefined;
  const renderOpts = cleanVariables ? { variableStore: cleanVariables } : undefined;
  if (!deps.render && !deps.runTasteCheck && effectiveTaste) {
    const singlePass = await renderCritiqueTreeSinglePass(critiqueTree, args.width, renderOpts);
    rendered = singlePass.rendered;
    sharedPageFacts = singlePass.pageFacts;
  } else {
    const renderFn =
      deps.render ??
      ((tree, vp, opts) => renderDesignTree(tree, { width: vp.width }, opts));
    rendered = await renderFn(critiqueTree, { width: args.width }, renderOpts);
  }

  // 1. Deterministic structural/layout/a11y checks
  const scan = runChecks({
    tree: critiqueTree,
    breakpoint: args.breakpoint,
    render: rendered,
    ...(args.designTokens ? { tokens: args.designTokens } : {}),
  });
  const sourceNodes = indexTree(args.tree).byId;
  const checkIssues = scan.issues.map((issue) =>
    formatCheckIssueForAgent(args.itemId, issue, sourceNodes.get(issue.nodeId)?.node, args.breakpoint),
  );

  // 2. Deterministic taste check (if project has a taste profile)
  let tasteResult: TasteCheckResult | null = null;
  if (effectiveTaste) {
    try {
      const tasteFn = deps.runTasteCheck ?? checkTaste;
      tasteResult = await tasteFn({
        taste: effectiveTaste,
        layered: args.layeredTaste,
        source: {
          kind: "artboard",
          tree: critiqueTree,
          width: args.width,
          ...(sharedPageFacts ? { facts: sharedPageFacts } : {}),
        },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "unknown error";
      warnings.push(`Taste check skipped: ${msg}`);
    }
  } else {
    warnings.push("Taste check skipped: project has no taste profile yet");
  }

  // Check cross-family judge eligibility and judge budget BEFORE fetching or
  // Sharp-encoding reference images so skipped or over-budget critiques do zero
  // reference I/O or image processing.
  const resolved = resolveIndependentCritiqueModel(args.authorModel, {
    hasKey: deps.hasKey,
    routeModel: deps.routeModel,
  });

  let referenceCountUsed = 0;
  let visualJudge: AgentVisualJudgeResult;
  if (!resolved.available) {
    visualJudge = {
      available: false,
      independent: false,
      reason: resolved.reason,
      authorFamily: resolved.authorFamily,
    };
    warnings.push(resolved.reason === "author-model-unknown"
      ? "Returning deterministic checks only. Supply the design author's model or provider in authorModel to request a cross-family visual critique."
      : `Cross-family visual judge unavailable for author family "${resolved.authorFamily}". Returning deterministic checks only.`);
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
      let judgeReferences: Array<{ url: string; label: string }> = [];
      try {
        const preparedRefs = await prepareAgentReferences({
          items: args.canvasItems,
          maxWidth: 768,
          includeRegions: true,
          fetchImage: deps.fetchImage,
        });
        referenceCountUsed = preparedRefs.returnedCount;
        judgeReferences = judgeReferencesFromPrepared(preparedRefs, { includeRegions: true });
        for (const skipped of preparedRefs.skipped) {
          warnings.push(`Reference ${skipped.id} skipped for visual critique: ${skipped.reason}`);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : "unknown error";
        warnings.push(`Reference preparation skipped: ${msg}`);
      }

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
          const mapped = mapRegionToDesignNodes(critiqueTree, rendered, region.bbox);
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
    referenceCountUsed,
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
