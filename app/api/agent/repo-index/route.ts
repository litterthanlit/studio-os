import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import {
  buildAgentRepoIndexPayload,
  resolveReadOnlyRepoTokenForProject,
} from "@/lib/agent/agent-repo-context";
import {
  agentLoadLinkedRepoFallback,
  agentLoadRepoSnapshot,
} from "@/lib/agent/convex-agent-client";
import { fetchGitHubRepoTreeWithToken } from "@/lib/repo/github-app";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/agent/repo-index
 * Body: { projectId, query?, group?, limit?, includeTree? }
 *
 * Returns the indexed linked repository catalog (components with inferred group/world tags,
 * routes, fonts, extracted CSS variables, and linkedRepo metadata at `lastSyncedRef`).
 * When `includeTree: true` (or the snapshot has 0 indexed components/routes and the repo
 * is linked to GitHub), also searches the sanitized read-only git tree at `lastSyncedRef`.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    query?: unknown;
    group?: unknown;
    limit?: unknown;
    includeTree?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-repo-index",
      limit: 120,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, query, group, limit, includeTree } = guarded.body ?? {};
  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (query !== undefined && typeof query !== "string") {
    return NextResponse.json({ error: "query must be a string" }, { status: 400 });
  }
  if (group !== undefined && typeof group !== "string") {
    return NextResponse.json({ error: "group must be a string" }, { status: 400 });
  }
  if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0)) {
    return NextResponse.json({ error: "limit must be a positive number" }, { status: 400 });
  }
  if (includeTree !== undefined && typeof includeTree !== "boolean") {
    return NextResponse.json({ error: "includeTree must be a boolean" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const snapshot = await agentLoadRepoSnapshot(convexAuth, auth.projectId!);
    const linkedRepoFallback =
      snapshot?.linkedRepo ??
      (await agentLoadLinkedRepoFallback(convexAuth, auth.projectId!, projectId));

    const linkedRepo = snapshot?.linkedRepo ?? linkedRepoFallback;
    let treePaths: string[] | null = null;
    let treeRef: string | null = null;

    if (includeTree === true && linkedRepo?.source === "github" && linkedRepo.fullName) {
      const ownerId =
        typeof snapshot?.ownerId === "string" && snapshot.ownerId
          ? snapshot.ownerId
          : auth.actingUserId ?? null;
      const token = await resolveReadOnlyRepoTokenForProject({
        ownerId,
        installationId: linkedRepo.installationId ?? null,
      });
      const targetRef = snapshot?.ref || linkedRepo.lastSyncedRef || linkedRepo.defaultBranch || undefined;
      const fetchedTree = await fetchGitHubRepoTreeWithToken({
        token,
        fullName: linkedRepo.fullName,
        ref: targetRef,
      });
      treePaths = fetchedTree.paths;
      treeRef = fetchedTree.resolvedRef;
    }

    const payload = buildAgentRepoIndexPayload({
      projectId,
      snapshot,
      linkedRepoFallback,
      query,
      group,
      limit,
      treePaths,
      treeRef,
    });

    return NextResponse.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load repo index";
    const status = message.includes(":429")
      ? 429
      : message.startsWith("GITHUB_INSTALLATION_")
        ? 403
        : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
