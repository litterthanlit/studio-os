import { NextRequest, NextResponse } from "next/server";
import { resolveDesignStateForOptionalProject } from "@/lib/agent/agent-design-state-route";
import {
  buildDesignContract,
} from "@/lib/canvas/agent-design-contract";
import { scoreDesignBenchmarkFidelity } from "@/lib/canvas/design-taste-evaluator";
import { createVisualReviewFromBenchmarkScore } from "@/lib/agent/visual-review-from-score";
import type { UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import type { TasteProfile } from "@/types/taste-profile";
import type { ProjectContext } from "@/types/agent-design-harness";
import { authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, capStringArray, readGuardedJson } from "@/lib/security/api-guard";
import { hasModelKeyFor, MISSING_MODEL_KEY } from "@/lib/ai/model-router";

/**
 * POST /api/agent/visual-review
 *
 * Screenshot-based visual critique using the production benchmark scorer.
 * Agents call this after implementing UI to get drift detection + fix prompts.
 */
export async function POST(req: NextRequest) {
  const auth = await authorizeAgentRequest(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const guarded = await readGuardedJson<{
    projectId: string;
    projectName: string;
    canvasState: UnifiedCanvasState;
    tasteProfile?: TasteProfile | null;
    screenId: string;
    screenshotDataUrl: string;
    referenceUrls?: string[];
    comparedAgainstArtboard?: string;
    projectContext?: Partial<ProjectContext> | null;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.publishRequestBytes,
    rateLimit: {
      namespace: "agent-visual-review",
      limit: 30,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(auth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    projectId,
    projectName,
    canvasState,
    tasteProfile,
    screenId,
    screenshotDataUrl,
    referenceUrls,
    comparedAgainstArtboard,
    projectContext,
  } = guarded.body;

  // Taste + project scope check: request body, else the project's stored design state.
  const design = await resolveDesignStateForOptionalProject(req, projectId, { tasteProfile }, auth);
  if (!design.ok) {
    return NextResponse.json({ error: design.error }, { status: design.status });
  }
  const resolvedProjectId = design.projectId ?? "";

  if (!resolvedProjectId || !projectName || !canvasState || !screenId || !screenshotDataUrl) {
    return NextResponse.json(
      { error: "projectId, projectName, canvasState, screenId, and screenshotDataUrl are required" },
      { status: 400 },
    );
  }

  const resolvedTaste = design.tasteProfile;
  if (!resolvedTaste) {
    return NextResponse.json(
      { error: "No taste profile: pass tasteProfile or extract taste in the project first" },
      { status: 400 },
    );
  }

  const contract = buildDesignContract({
    projectId: resolvedProjectId,
    projectName,
    state: canvasState,
    tasteProfile: resolvedTaste,
    projectContext: projectContext ?? null,
  });

  const refs = capStringArray(referenceUrls, API_LIMITS.maxReferenceUrls);
  let benchmarkScore = null;
  if (refs.length > 0 && hasModelKeyFor("judgeRealtime")) {
    try {
      benchmarkScore = await scoreDesignBenchmarkFidelity(
        refs,
        screenshotDataUrl,
        resolvedTaste,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Visual scoring failed";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  } else {
    return NextResponse.json(
      { error: `referenceUrls and a model API key are required for screenshot scoring (${MISSING_MODEL_KEY})` },
      { status: 400 },
    );
  }

  const result = createVisualReviewFromBenchmarkScore({
    contract,
    screenId,
    sourceScreenshot: screenshotDataUrl,
    comparedAgainstArtboard: comparedAgainstArtboard ?? screenId,
    score: benchmarkScore,
  });

  return NextResponse.json({
    mode: "benchmark",
    benchmarkScore,
    visualReview: result.review,
    observedIssues: result.observedIssues,
    recommendedAgentPrompt: result.review.recommendedAgentPrompt,
  });
}
