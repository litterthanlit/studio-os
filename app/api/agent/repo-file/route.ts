import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { resolveReadOnlyRepoTokenForProject } from "@/lib/agent/agent-repo-context";
import {
  agentListProjects,
  agentLoadRepoSnapshot,
} from "@/lib/agent/convex-agent-client";
import { fetchGitHubRepoFileContentsWithToken } from "@/lib/repo/github-app";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/agent/repo-file
 * Body: { projectId, path? | paths?, ref? }
 *
 * Reads up to 8 safe, non-secret text source files from the project's linked GitHub
 * repository, pinned by default to `linkedRepo.lastSyncedRef` (falling back to
 * `defaultBranch`), using a read-only GitHub App installation token for private repos.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    path?: unknown;
    paths?: unknown;
    ref?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-repo-file",
      limit: 120,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, path, paths, ref } = guarded.body ?? {};
  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  const requestedPaths: string[] = [];
  if (typeof path === "string" && path.trim()) {
    requestedPaths.push(path.trim());
  }
  if (Array.isArray(paths)) {
    for (const item of paths) {
      if (typeof item === "string" && item.trim()) {
        requestedPaths.push(item.trim());
      }
    }
  }
  if (requestedPaths.length === 0) {
    return NextResponse.json({ error: "path or paths (non-empty) is required" }, { status: 400 });
  }
  if (ref !== undefined && typeof ref !== "string") {
    return NextResponse.json({ error: "ref must be a string" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const snapshot = await agentLoadRepoSnapshot(convexAuth, auth.projectId!);
    let linkedRepo = snapshot?.linkedRepo ?? null;
    if (!linkedRepo) {
      const projects = await agentListProjects(convexAuth);
      const match = projects.find((p) => p._id === auth.projectId || p.slug === projectId);
      linkedRepo = match?.linkedRepo ?? null;
    }

    if (!linkedRepo || linkedRepo.source !== "github" || !linkedRepo.fullName) {
      return NextResponse.json(
        { error: "This project is not linked to a GitHub repository." },
        { status: 404 },
      );
    }

    const ownerId =
      snapshot && typeof (snapshot as { ownerId?: unknown }).ownerId === "string"
        ? (snapshot as { ownerId: string }).ownerId
        : auth.actingUserId ?? null;

    const token = await resolveReadOnlyRepoTokenForProject({
      ownerId,
      installationId: linkedRepo.installationId ?? null,
    });

    const targetRef =
      (typeof ref === "string" && ref.trim()) ||
      snapshot?.ref ||
      linkedRepo.lastSyncedRef ||
      linkedRepo.defaultBranch ||
      undefined;

    const result = await fetchGitHubRepoFileContentsWithToken({
      token,
      fullName: linkedRepo.fullName,
      ref: targetRef,
      paths: requestedPaths,
    });

    return NextResponse.json({
      projectId,
      fullName: linkedRepo.fullName,
      rootPath: linkedRepo.rootPath ?? null,
      ref: result.ref,
      files: result.files,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to read repo files";
    const status =
      message.startsWith("INVALID_")
        ? 400
        : message.includes(":429")
          ? 429
          : message.startsWith("GITHUB_INSTALLATION_")
            ? 403
            : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
