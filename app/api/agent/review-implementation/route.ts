import { z } from "zod";
import { ConvexError } from "convex/values";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient, getConvexInternalApiSecret } from "@/lib/convex/server";
import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { extractReferenceUrls } from "@/lib/agent/canvas-agent-ops";
import { MAX_MCP_REFERENCES } from "@/lib/agent/agent-references";
import {
  extractEffectiveReferenceHints,
  loadEffectiveAgentDesignState,
} from "@/lib/agent/effective-design-state";
import {
  sanitizeVisionReferenceUrl,
  sanitizeVisionReferenceUrls,
} from "@/lib/agent/vision-reference-urls";
import { agentLoadCanvas } from "@/lib/agent/convex-agent-client";
import { buildDesignContract } from "@/lib/canvas/agent-design-contract";
import { scoreDesignBenchmarkFidelity } from "@/lib/canvas/design-taste-evaluator";
import { createVisualReviewFromBenchmarkScore } from "@/lib/agent/visual-review-from-score";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import type { ArtboardItem } from "@/lib/canvas/unified-canvas-state";
import { screenIdForArtboard } from "@/lib/taste/preferences";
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
import { compareCapturedScreens, reviewImplementation, screenshotSizeError } from "@/lib/verify/impl-review";
import { keepAliveJson } from "@/lib/http/keep-alive-json";

// A frozen review never accepts caller-supplied pixels or a mutable artboard.
const frozenRequest = z.object({
  projectId: z.string().min(1),
  approvalId: z.string().trim().min(1),
  approvalHash: z.string().regex(/^[a-f0-9]{64}$/),
  implementationCaptureId: z.string().trim().min(1),
}).strict();

async function reviewFrozen(input: z.infer<typeof frozenRequest>, serviceSecret: string, actingUserId?: string) {
  const client = getConvexClient();
  if (!client) throw new Error("Review backend unavailable");
  const args = {
    projectId: input.projectId as Id<"projects">,
    approvalId: input.approvalId as Id<"approvals">,
    approvalHash: input.approvalHash,
    implementationCaptureId: input.implementationCaptureId as Id<"captures">,
    serviceSecret,
    ...(actingUserId ? { actingUserId: actingUserId as Id<"users"> } : {}),
  };
  const stale = {
    verdict: "inconclusive" as const, diffShare: null,
    reason: "Approval or implementation is no longer current. Refresh the decision.",
  };
  const [target, implementation] = await Promise.all([
    client.action(api.approvals.reviewEvidence, { ...args, side: "target" }),
    client.action(api.approvals.reviewEvidence, { ...args, side: "implementation" }),
  ]);
  if (!target || !implementation || target.codeRevision !== implementation.codeRevision) return stale;
  const result = await compareCapturedScreens({
    target: Buffer.from(target.png), implementation: Buffer.from(implementation.png),
    targetMetadata: target.metadata, implementationMetadata: implementation.metadata,
  });
  try {
    await client.mutation(api.approvals.commitReview, {
      ...args, codeRevision: implementation.codeRevision, verdict: result.verdict, reason: result.reason,
    });
  } catch (error) {
    if (error instanceof ConvexError && ["STALE_APPROVAL", "STALE_IMPLEMENTATION", "APPROVAL_NOT_FOUND"].includes(error.data?.code)) {
      return stale;
    }
    throw error;
  }
  return { ...result, codeRevision: implementation.codeRevision };
}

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
    screenshotScope?: "viewport" | "full-page";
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

  const body = guarded.body;
  if (!body || typeof body !== "object" || typeof body.projectId !== "string") {
    return NextResponse.json({ error: "Project required" }, { status: 400 });
  }
  const frozen = "approvalId" in body || "approvalHash" in body || "implementationCaptureId" in body
    ? frozenRequest.safeParse(body) : null;
  if ((frozen && !frozen.success) ||
      (body.screenshotScope !== undefined && !["viewport", "full-page"].includes(body.screenshotScope))) {
    return NextResponse.json({ error: "Invalid review evidence or scope" }, { status: 400 });
  }
  const {
    projectId,
    projectName,
    artboardId,
    screenshotDataUrl,
    tasteProfile,
    viewportWidth,
    expectedArtboardHash,
  } = guarded.body;

  if (!frozen && (!projectId || !artboardId || !screenshotDataUrl)) {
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
  const dailyLimit = async () => {
    if (!dailySubject) return null;
    const daily = await consumeAgentDailyCritiqueCaps(dailySubject);
    if (daily.allowed) return null;
    return NextResponse.json(
      { error: daily.scope === "user"
          ? "Daily visual critique limit reached for this account"
          : "Studio OS is at its daily visual critique capacity" },
      { status: 429, headers: { "Retry-After": String(daily.retryAfterSeconds) } },
    );
  };
  let streamOwnsSlot = false;

  try {
    if (frozen?.success) {
      // Never upgrade an embedded JWT or a local development bypass to service access.
      if (auth.devBypass || (!auth.serviceSecret && (!auth.actingUserId || auth.boundProjectId))) {
        return NextResponse.json({ error: "Owner authorization required" }, { status: 403 });
      }
      const secret = auth.serviceSecret ?? getConvexInternalApiSecret();
      if (!secret) return NextResponse.json({ error: "Review backend unavailable" }, { status: 503 });
      const limit = await dailyLimit();
      if (limit) return limit;
      return keepAliveJson(async () => {
        streamOwnsSlot = true;
        try {
          const result = await reviewFrozen(frozen.data, secret, auth.actingUserId);
          return {
            ok: true, mode: "approval", ...frozen.data,
            implementationReview: { ...result, controls: "unavailable", behavior: "untested" },
          };
        } catch (error) {
          if (error instanceof ConvexError && error.data?.code === "ALREADY_REVIEWED") {
            return { ok: false, error: "Review already recorded. Read the verdict with get_directions." };
          }
          return { ok: false, error: "Could not verify this implementation. Refresh the approval and check its review history." };
        } finally {
          releaseSlot();
        }
      });
    }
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
    const validatedScreenshot = await sanitizeVisionReferenceUrl(screenshotDataUrl, {
      allowHttps: false,
    });
    if (!validatedScreenshot.ok) {
      return NextResponse.json(
        { error: "screenshotDataUrl must be a bounded base64 PNG, JPEG, GIF, or WebP data URL" },
        { status: 400 },
      );
    }
    const sizeError = await screenshotSizeError(validatedScreenshot.url, width);
    if (sizeError) return NextResponse.json({ error: sizeError }, { status: 400 });

    const limit = await dailyLimit();
    if (limit) return limit;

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
          variableStore: canvasState.variables,
          screenshot: validatedScreenshot.url,
          viewportWidth: width,
          expectedArtboardHash,
          screenshotScope: body.screenshotScope,
          references: referenceUrls.map((url, index) => ({ url, label: `Reference ${index + 1}` })),
          generatorModel: modelFor("generate"),
          judge: hasModelKeyFor("pairwiseJudge") ? undefined : null,
        });

        if (implementationReview.verdict === "inconclusive") {
          return { ok: true, mode: "diagnostic", projectId, artboardId, implementationReview };
        }

        // Legacy taste score: only when the project has references and a taste profile.
        const effectiveState =
          referenceUrls.length > 0 && hasModelKeyFor("judge")
            ? await loadEffectiveAgentDesignState({
                auth: agentConvexAuthFromResult(auth),
                projectId: auth.projectId!,
                screenId: screenIdForArtboard(artboard, canvasState.items),
                tasteProfile,
                references: extractEffectiveReferenceHints(canvasState.items),
              })
            : null;
        const resolvedTaste = effectiveState?.effectiveTaste ?? null;
        let legacy: Record<string, unknown> = {};
        if (resolvedTaste) {
          const contract = buildDesignContract({
            projectId,
            projectName: projectName ?? projectId,
            state: canvasState,
            tasteProfile: resolvedTaste,
          });
          const benchmarkScore = await scoreDesignBenchmarkFidelity(
            referenceUrls,
            validatedScreenshot.url,
            resolvedTaste,
          );
          const result = createVisualReviewFromBenchmarkScore({
            contract,
            screenId: artboardId,
            sourceScreenshot: validatedScreenshot.url,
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
          ok: true,
          mode: "diagnostic",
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
