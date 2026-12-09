import { NextRequest, NextResponse } from "next/server";
import { resolveAgentDesignState } from "@/lib/agent/agent-design-state";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { extractReferenceUrls } from "@/lib/agent/canvas-agent-ops";
import { MAX_MCP_REFERENCES } from "@/lib/agent/agent-references";
import { sanitizeVisionReferenceUrls } from "@/lib/agent/vision-reference-urls";
import { agentLoadCanvas } from "@/lib/agent/convex-agent-client";
import { buildDesignContract } from "@/lib/canvas/agent-design-contract";
import { scoreDesignBenchmarkFidelity } from "@/lib/canvas/design-taste-evaluator";
import { createVisualReviewFromBenchmarkScore } from "@/lib/agent/visual-review-from-score";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import type { ArtboardItem } from "@/lib/canvas/unified-canvas-state";
import type { TasteProfile } from "@/types/taste-profile";
import {
  agentRateLimitSubject,
  consumeAgentDailyCritiqueCaps,
} from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { hasModelKeyFor, modelFor } from "@/lib/ai/model-router";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { BREAKPOINT_WIDTHS, isDesignNodeTree, MOBILE_MEDIA_MAX_WIDTH } from "@/lib/canvas/compose";
import type { DesignNode } from "@/lib/canvas/design-node";
import { reviewImplementation, screenshotSizeError } from "@/lib/verify/impl-review";
import { keepAliveJson } from "@/lib/http/keep-alive-json";

/**
 * POST /api/agent/review-implementation
 * Reviews an implementation screenshot against the approved artboard (master plan 2.8): pixel
 * and per-control diff at the implementation's viewport, the independent judge on intent, and
 * a stale flag when `expectedArtboardHash` no longer matches. When the project has references
 * and taste, the legacy benchmark score is included too.
 */
export const maxDuration = 120;

/**
 * At most one implementation review in flight per caller on this server instance.
 * Callers without a rate-limit subject share the "anonymous" slot.
 */
const inFlight = new Map<string, boolean>();
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId: string;
    projectName?: string;
    artboardId: string;
    screenshotDataUrl: string;
    tasteProfile?: TasteProfile | null;
    /** CSS width the screenshot was taken at; defaults to the artboard's breakpoint width. */
    viewportWidth?: number;
    /** The artboard hash from a previous review, to detect a design that changed since. */
    expectedArtboardHash?: string;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.publishRequestBytes,
    rateLimit: {
      namespace: "agent-review-implementation",
      limit: 30,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    projectId,
    projectName,
    artboardId,
    screenshotDataUrl,
    tasteProfile,
    viewportWidth,
    expectedArtboardHash,
  } = guarded.body;

  if (!projectId || !artboardId || !screenshotDataUrl) {
    return NextResponse.json(
      { error: "projectId, artboardId, and screenshotDataUrl are required" },
      { status: 400 },
    );
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const dailySubject = agentRateLimitSubject(preAuth);
  const slot = dailySubject ?? "anonymous";
  if (inFlight.get(slot)) {
    return NextResponse.json(
      { error: "An implementation review is already running for this caller; wait for it to finish" },
      { status: 429 },
    );
  }
  inFlight.set(slot, true);
  let released = false;
  const releaseSlot = () => {
    if (!released) {
      released = true;
      inFlight.delete(slot);
    }
  };
  let streamOwnsSlot = false;

  try {
    const doc = await agentLoadCanvas(agentConvexAuthFromResult(auth), auth.projectId!);
    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);
    const artboard = canvasState.items.find(
      (item): item is ArtboardItem => item.id === artboardId && item.kind === "artboard",
    );
    const approvedTree = artboard ? getNodeTree(artboard) : null;
    if (!artboard || !approvedTree || !isDesignNodeTree(approvedTree)) {
      return NextResponse.json({ error: "Artboard not found or not a DesignNode artboard" }, { status: 404 });
    }
    const requestedWidth =
      typeof viewportWidth === "number" && Number.isFinite(viewportWidth)
        ? viewportWidth
        : BREAKPOINT_WIDTHS[artboard.breakpoint ?? "desktop"];
    const width = Math.round(Math.min(2560, Math.max(320, requestedWidth)));
    const effectiveBreakpoint =
      artboard.breakpoint === "mobile" || width <= MOBILE_MEDIA_MAX_WIDTH
        ? "mobile"
        : "desktop";
    const resolvedApprovedTree = sanitizeTreeStyles(
      resolveBreakpointTree(
        resolveTree(approvedTree as DesignNode, canvasState.components ?? []),
        effectiveBreakpoint,
      ),
    );
    const sizeError = await screenshotSizeError(screenshotDataUrl, width);
    if (sizeError) return NextResponse.json({ error: sizeError }, { status: 400 });

    if (dailySubject) {
      const daily = await consumeAgentDailyCritiqueCaps(dailySubject);
      if (!daily.allowed) {
        return NextResponse.json(
          {
            error:
              daily.scope === "user"
                ? "Daily visual critique limit reached for this account"
                : "Studio OS is at its daily visual critique capacity",
          },
          { status: 429, headers: { "Retry-After": String(daily.retryAfterSeconds) } },
        );
      }
    }

    // Rendering plus the judge outlasts some proxies' idle limits: stream keep-alive bytes.
    return keepAliveJson(async () => {
      streamOwnsSlot = true;
      try {
        const { urls: referenceUrls } = await sanitizeVisionReferenceUrls(
          extractReferenceUrls(canvasState),
          { maxCount: MAX_MCP_REFERENCES },
        );
        const implementationReview = await reviewImplementation({
          approvedTree: resolvedApprovedTree,
          components: canvasState.components,
          variableStore: canvasState.variables,
          screenshot: screenshotDataUrl,
          viewportWidth: width,
          expectedArtboardHash,
          references: referenceUrls.map((url, index) => ({ url, label: `Reference ${index + 1}` })),
          generatorModel: modelFor("generate"),
          judge: hasModelKeyFor("pairwiseJudge") ? undefined : null,
        });

        // Legacy taste score: only when the project has references and a taste profile.
        const design = referenceUrls.length > 0 && hasModelKeyFor("judge")
          ? await resolveAgentDesignState({ auth: agentConvexAuthFromResult(auth), projectId: auth.projectId!, tasteProfile })
          : null;
        const resolvedTaste = design?.tasteProfile ?? null;
        let legacy: Record<string, unknown> = {};
        if (resolvedTaste) {
          const contract = buildDesignContract({
            projectId,
            projectName: projectName ?? projectId,
            state: canvasState,
            tasteProfile: resolvedTaste,
          });
          const benchmarkScore = await scoreDesignBenchmarkFidelity(referenceUrls, screenshotDataUrl, resolvedTaste);
          const result = createVisualReviewFromBenchmarkScore({
            contract,
            screenId: artboardId,
            sourceScreenshot: screenshotDataUrl,
            comparedAgainstArtboard: artboardId,
            score: benchmarkScore,
          });
          legacy = {
            benchmarkScore,
            visualReview: result.review,
            observedIssues: result.observedIssues,
            recommendedAgentPrompt: result.review.recommendedAgentPrompt,
          };
        }

        return {
          mode: "approved-artboard",
          projectId,
          artboardId,
          implementationReview,
          ...legacy,
        };
      } finally {
        releaseSlot();
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Visual review failed";
    return NextResponse.json({ error: message }, { status: 502 });
  } finally {
    if (!streamOwnsSlot) {
      releaseSlot();
    }
  }
}
