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
import {
  agentRateLimitSubject,
  consumeAgentDailyCritiqueCaps,
} from "@/lib/agent/agent-rate-limit";
import {
  sanitizeVisionReferenceUrl,
  sanitizeVisionReferenceUrls,
} from "@/lib/agent/vision-reference-urls";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { hasModelKeyFor, MISSING_MODEL_KEY } from "@/lib/ai/model-router";

/**
 * At most one visual review in flight per caller on this server instance.
 * Callers without a rate-limit subject share the "anonymous" slot.
 */
const inFlight = new Map<string, boolean>();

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

  const validatedScreenshot = await sanitizeVisionReferenceUrl(screenshotDataUrl);
  if (!validatedScreenshot.ok) {
    return NextResponse.json(
      { error: "screenshotDataUrl must be a bounded image data URL or public HTTPS image URL" },
      { status: 400 },
    );
  }

  const { urls: refs, rejectedCount } = await sanitizeVisionReferenceUrls(referenceUrls, {
    maxCount: API_LIMITS.maxReferenceUrls,
  });
  if (refs.length === 0) {
    return NextResponse.json(
      {
        error:
          rejectedCount > 0
            ? "No valid referenceUrls provided: only public HTTPS image URLs and bounded image data URLs are allowed"
            : "At least one valid referenceUrl is required for screenshot scoring",
      },
      { status: 400 },
    );
  }
  if (!hasModelKeyFor("judge")) {
    return NextResponse.json(
      { error: `A model API key is required for screenshot scoring (${MISSING_MODEL_KEY})` },
      { status: 503 },
    );
  }

  let benchmarkScore = null;
  const dailySubject = agentRateLimitSubject(auth);
  const slot = dailySubject ?? "anonymous";
  if (inFlight.get(slot)) {
    return NextResponse.json(
      { error: "A visual review is already running for this caller; wait for it to finish" },
      { status: 429 },
    );
  }
  inFlight.set(slot, true);
  try {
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
    benchmarkScore = await scoreDesignBenchmarkFidelity(
      refs,
      validatedScreenshot.url,
      resolvedTaste,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Visual scoring failed";
    return NextResponse.json({ error: message }, { status: 502 });
  } finally {
    inFlight.delete(slot);
  }

  const result = createVisualReviewFromBenchmarkScore({
    contract,
    screenId,
    sourceScreenshot: validatedScreenshot.url,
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
