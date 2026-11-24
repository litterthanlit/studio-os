import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentListProjects } from "@/lib/agent/convex-agent-client";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

type AgentProject = Awaited<ReturnType<typeof agentListProjects>>[number];

/**
 * POST /api/agent/projects
 * List Convex projects for the authenticated user.
 */
export async function POST(req: NextRequest) {
  const auth = await authorizeAgentRequest(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const guarded = await readGuardedJson<Record<string, never>>(req, {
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

  if (auth.devBypass && !auth.actingUserId) {
    return NextResponse.json({
      projects: [],
      note: "list_projects requires a user Bearer token",
    });
  }

  if (auth.serviceSecret && !auth.actingUserId) {
    return NextResponse.json({
      projects: [],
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
    return NextResponse.json({
      projects: visibleProjects.map((project: AgentProject) => ({
        id: project._id,
        name: project.name,
        slug: project.slug,
        brief: project.brief ?? null,
        updatedAt: project.updatedAt,
      })),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list projects";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
