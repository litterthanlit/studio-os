import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  agentListProjects,
  resolveRepoMatchedProjectId,
} from "@/lib/agent/convex-agent-client";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { normalizeRepoKey } from "@/lib/repo/repo-types";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

type AgentProject = Awaited<ReturnType<typeof agentListProjects>>[number];

/**
 * POST /api/agent/projects
 * List Convex projects for the authenticated user, optionally auto-matching
 * a linked repository (`repo` + `rootPath`).
 */
export async function POST(req: NextRequest) {
  const auth = await authorizeAgentRequest(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const guarded = await readGuardedJson<{
    repo?: unknown;
    rootPath?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-projects",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(auth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const repoInput = typeof guarded.body?.repo === "string" ? guarded.body.repo : undefined;
  const rootPathInput =
    typeof guarded.body?.rootPath === "string" ? guarded.body.rootPath : undefined;
  const requestedRepoKey = repoInput ? normalizeRepoKey(repoInput) : null;

  if (auth.devBypass && !auth.actingUserId) {
    return NextResponse.json({
      projects: [],
      matchedProjectId: null,
      matchedRepoKey: requestedRepoKey,
      note: "list_projects requires a user Bearer token",
    });
  }

  if (auth.serviceSecret && !auth.actingUserId) {
    return NextResponse.json({
      projects: [],
      matchedProjectId: null,
      matchedRepoKey: requestedRepoKey,
      note: "list_projects requires a user Bearer token",
    });
  }

  try {
    const projects = await agentListProjects(agentConvexAuthFromResult(auth));
    const visibleProjects = auth.boundProjectId
      ? projects.filter(
          (project: AgentProject) =>
            String(project._id ?? (project as { id?: string }).id) === auth.boundProjectId,
        )
      : projects;

    const mappedProjects = visibleProjects.map((project: AgentProject) => ({
      id: project._id,
      name: project.name,
      slug: project.slug,
      brief: project.brief ?? null,
      updatedAt: project.updatedAt,
      linkedRepo: project.linkedRepo ?? null,
      linkedRepoKey: project.linkedRepoKey ?? null,
    }));

    const { matchedProjectId, matchedRepoKey } = resolveRepoMatchedProjectId(
      mappedProjects,
      repoInput,
      rootPathInput,
    );

    return NextResponse.json({
      projects: mappedProjects,
      canCreateProject: Boolean(auth.actingUserId && !auth.boundProjectId && !auth.devBypass),
      matchedProjectId,
      matchedRepoKey,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list projects";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
