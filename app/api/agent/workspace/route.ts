import { NextRequest, NextResponse } from "next/server";
import type { Id } from "@/convex/_generated/dataModel";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { buildAgentDesignBrief } from "@/lib/agent/agent-design-brief";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasSummary, getCanvasDirections } from "@/lib/agent/canvas-agent-ops";
import { buildCanvasUrl, resolveProjectSlug, seedProjectSlugCache } from "@/lib/agent/canvas-url";
import {
  agentListApprovals,
  agentListProjects,
  agentLoadCanvas,
  agentLoadLinkedRepoFallback,
  agentLoadRepoSnapshot,
  rememberRevision,
  resolveRepoMatchedProjectId,
} from "@/lib/agent/convex-agent-client";
import {
  extractEffectiveReferenceHints,
  loadEffectiveAgentDesignState,
} from "@/lib/agent/effective-design-state";
import { cloudMatches } from "@/lib/agent/mcp-cloud-tools";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { isValidAgentDirectionStatus } from "@/lib/canvas/agent-direction";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { referenceTasteStatus } from "@/lib/engine/reference-taste";
import { engineReferencesFromCanvas } from "@/lib/engine/references";
import { normalizeRepoKey } from "@/lib/repo/repo-types";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { withOpenFixes } from "@/lib/verify/approval-step";
import { pastChoices } from "@/lib/verify/choice";
import { openAppCommand, tryIdeasCommand } from "@/lib/verify/helper";

type AgentProject = Awaited<ReturnType<typeof agentListProjects>>[number];

/**
 * POST /api/agent/workspace
 * Single-call Builder Canvas bootstrap for coding agents.
 *
 * Accepts `{ projectId?, repo?, rootPath?, fidelityMode?, appScreen?, directionStatus? }`
 * and returns the matched project, canvas summary, open directions + approvals,
 * and compiled design brief (zero model calls) in one round-trip.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    repo?: unknown;
    rootPath?: unknown;
    fidelityMode?: unknown;
    appScreen?: unknown;
    directionStatus?: unknown;
    local?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-workspace",
      limit: 1200,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, repo, rootPath, fidelityMode, appScreen, directionStatus } = guarded.body ?? {};

  const preferCloud = process.env.STUDIO_CLOUD_ENABLED === "1" && guarded.body?.local !== true &&
    !preAuth.devBypass && !!preAuth.userId && !!preAuth.bearerToken;
  let resolvedFidelityMode: FidelityMode = "balanced";
  if (fidelityMode !== undefined) {
    if (fidelityMode !== "close" && fidelityMode !== "balanced" && fidelityMode !== "push") {
      return NextResponse.json(
        { error: 'fidelityMode must be "close", "balanced", or "push"' },
        { status: 400 },
      );
    }
    resolvedFidelityMode = fidelityMode;
  }

  if (appScreen !== undefined && typeof appScreen !== "boolean") {
    return NextResponse.json({ error: "appScreen must be a boolean" }, { status: 400 });
  }

  if (
    directionStatus !== undefined &&
    directionStatus !== "open" &&
    directionStatus !== "all" &&
    !isValidAgentDirectionStatus(directionStatus)
  ) {
    return NextResponse.json(
      {
        error:
          'directionStatus must be "open", "all", "pending", "in_progress", "options_ready", "picked", "done", or "dismissed"',
      },
      { status: 400 },
    );
  }

  const explicitProjectId = typeof projectId === "string" && projectId.trim() ? projectId.trim() : null;
  const repoInput = typeof repo === "string" && repo.trim() ? repo.trim() : undefined;
  const rootPathInput = typeof rootPath === "string" && rootPath.trim() ? rootPath.trim() : undefined;
  const requestedRepoKey = repoInput ? normalizeRepoKey(repoInput) : null;

  let targetProjectId = explicitProjectId ?? preAuth.boundProjectId ?? null;
  let matchedProject: AgentProject | undefined;
  let matchedProjectMeta: {
    id: string;
    name: string;
    slug: string | null;
    linkedRepo?: unknown;
  } | null = null;

  try {
    if (!targetProjectId) {
      if (!repoInput) {
        return NextResponse.json(
          { error: "Provide projectId or repo (owner/repo or git remote URL)" },
          { status: 400 },
        );
      }
      if ((preAuth.devBypass || preAuth.serviceSecret) && !preAuth.actingUserId) {
        return NextResponse.json(
          {
            matched: false,
            projects: [],
            matchedProjectId: null,
            matchedRepoKey: requestedRepoKey,
            note: "Repo auto-matching requires a user Bearer token or an explicit projectId",
          },
          { status: 400 },
        );
      }

      const projects = await agentListProjects(agentConvexAuthFromResult(preAuth), preferCloud ? { includeCloud: true } : {});
      const mapped = projects.map((project: AgentProject) => ({
        id: String(project._id),
        name: project.name,
        slug: typeof project.slug === "string" && project.slug.trim() ? project.slug.trim() : null,
        brief: project.brief ?? null,
        updatedAt: project.updatedAt,
        linkedRepo: project.linkedRepo ?? null,
        linkedRepoKey: project.linkedRepoKey ?? null,
        ...(preferCloud && project.cloudEligible ? { cloudEligible: true } : {}),
      }));
      // Local-only repos keep the original root/recency tie-breaker. Never
      // guess which app to open when the repo includes a cloud workspace.
      const candidates = preferCloud ? cloudMatches(mapped, repoInput) : [];
      const matches = rootPathInput ? cloudMatches(candidates, repoInput, rootPathInput) : candidates;
      const { matchedProjectId, matchedRepoKey } = candidates.some(p => p.cloudEligible)
        ? { matchedProjectId: matches.length === 1 ? matches[0]!.id : null, matchedRepoKey: requestedRepoKey }
        : resolveRepoMatchedProjectId(mapped, repoInput, rootPathInput);
      if (!matchedProjectId) {
        return NextResponse.json({
          matched: false,
          matchedProjectId: null,
          matchedRepoKey,
          projects: mapped,
        });
      }
      targetProjectId = matchedProjectId;
      matchedProject = projects.find(project => project._id === matchedProjectId);
      if (matchedProject) {
        const slug = matchedProject.slug?.trim() || null;
        seedProjectSlugCache(matchedProjectId, slug);
        matchedProjectMeta = {
          id: matchedProjectId,
          name: matchedProject.name,
          slug,
          linkedRepo: matchedProject.linkedRepo ?? null,
        };
      }
    }

    const auth = await authorizeAgentProjectAccess(req, targetProjectId, preAuth);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const convexAuth = agentConvexAuthFromResult(auth);
    const resolvedProjectId = auth.projectId as Id<"projects">;
    const origin = originFromRequest(req);

    const canvasDocPromise = agentLoadCanvas(convexAuth, resolvedProjectId);
    const canvasStatePromise = canvasDocPromise.then((canvasDoc) =>
      canvasDoc?.state
        ? normalizeRemoteCanvasState(canvasDoc.state)
        : normalizeRemoteCanvasState(null),
    );

    const [doc, canvasState, effectiveState, approvals, repoSnapshot, projectSlug, workspaceProject] = await Promise.all([
      canvasDocPromise,
      canvasStatePromise,
      loadEffectiveAgentDesignState({
        auth: convexAuth,
        projectId: resolvedProjectId,
        fidelityMode: resolvedFidelityMode,
        references: canvasStatePromise
          .then((state) => extractEffectiveReferenceHints(state.items))
          .catch(() => []),
      }),
      agentListApprovals(convexAuth, resolvedProjectId),
      agentLoadRepoSnapshot(convexAuth, resolvedProjectId),
      resolveProjectSlug(convexAuth, resolvedProjectId),
      // Explicit IDs and bound tokens bypass repo discovery. Look up only
      // the authorized project and never assume an absent hint means cloud.
      preferCloud && !matchedProject
        ? agentListProjects(convexAuth, { projectId: resolvedProjectId, includeCloud: true })
            .then(rows => rows.find(p => p._id === resolvedProjectId))
            .catch(() => undefined)
        : matchedProject,
    ]);
    const hosted = preferCloud && workspaceProject?.cloudEligible === true;

    let linkedRepoFallback: { fullName?: string | null; rootPath?: string | null; lastSyncedRef?: string | null } | null = null;
    if (!repoSnapshot?.linkedRepo) {
      const fallbackRepo = workspaceProject || preferCloud
        ? workspaceProject?.linkedRepo
        : await agentLoadLinkedRepoFallback(convexAuth, resolvedProjectId, targetProjectId);
      if (fallbackRepo) {
        linkedRepoFallback = {
          fullName: fallbackRepo.fullName,
          rootPath: fallbackRepo.rootPath ?? null,
          lastSyncedRef: fallbackRepo.lastSyncedRef ?? null,
        };
      }
    }

    const summary = buildCanvasSummary(canvasState);
    const directionsResult = getCanvasDirections(canvasState, {
      status: directionStatus ?? "open",
    });

    await rememberRevision(convexAuth, resolvedProjectId, doc?.revision, doc).catch(() => undefined);

    const brief = buildAgentDesignBrief({
      tasteProfile: effectiveState.effectiveTaste,
      referenceAnalysis: referenceTasteStatus(engineReferencesFromCanvas(canvasState), effectiveState.design),
      designTokens: effectiveState.effectiveTokens,
      tokensAlreadyLayered: true,
      layeredTaste: effectiveState.layeredTaste,
      references: summary.references,
      existingScreens: summary.artboards,
      sketches: summary.sketches,
      pendingDirections: summary.pendingDirections,
      pastChoices: approvals ? pastChoices(approvals, canvasState.agentDirections) : undefined,
      repoSnapshot,
      linkedRepoFallback,
      fidelityMode: resolvedFidelityMode,
      appScreen: appScreen === true,
    });

    return NextResponse.json({
      matched: true,
      projectId: targetProjectId,
      ...(matchedProjectMeta ? { project: matchedProjectMeta } : {}),
      revision: doc?.revision ?? null,
      canvasUrl: buildCanvasUrl(origin, { projectId: projectSlug ?? targetProjectId }),
      summary,
      ...directionsResult,
      approvals: withOpenFixes(approvals, canvasState.agentDirections),
      ...(hosted
        ? { cloud: { inspect: "inspect_cloud_session", open: "open_cloud_session", projectId: resolvedProjectId } }
        : {
          ...(approvals?.some(({ current }) => current) ? { openAppCommand: openAppCommand(origin, resolvedProjectId) } : {}),
          tryIdeasCommand: tryIdeasCommand(origin, resolvedProjectId),
        }),
      ...(approvals === null
        ? { approvalWarning: "Approval metadata unavailable. Stop before implementing a picked option." }
        : {}),
      selection: summary.selection,
      openComments: summary.comments,
      brief,
    });
  } catch (error) {
    const message =
      getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to load workspace context");
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
