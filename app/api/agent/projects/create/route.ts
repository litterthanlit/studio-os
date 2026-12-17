import { NextRequest, NextResponse } from "next/server";
import { agentConvexAuthFromResult, authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, seedProjectSlugCache } from "@/lib/agent/canvas-url";
import { agentCreateProject } from "@/lib/agent/convex-agent-client";
import { parseAgentProjectInput } from "@/lib/agent/project-create";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { readGuardedJson } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

/** Create a private, unlinked canvas in the signed-in builder's account. */
export async function POST(req: NextRequest) {
  const auth = await authorizeAgentRequest(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (auth.devBypass || !auth.userId || auth.boundProjectId) {
    return NextResponse.json({ error: "Connect with an account-wide user token to create projects." }, { status: 403 });
  }

  const guarded = await readGuardedJson<{ name?: unknown; requestId?: unknown }>(req, {
    requireAuth: false,
    maxBytes: 4096,
    rateLimit: {
      namespace: "agent-project-create",
      limit: 30,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(auth),
    },
  });
  if (!guarded.ok) return guarded.response;
  const input = parseAgentProjectInput(guarded.body?.name, guarded.body?.requestId);
  if (!input) {
    return NextResponse.json({
      error: "Provide a single-line name (1–100 characters) and requestId (8–100 letters, digits, underscores or hyphens).",
    }, { status: 400 });
  }

  try {
    const project = await agentCreateProject(agentConvexAuthFromResult(auth), input);
    seedProjectSlugCache(project.projectId, project.slug);
    return NextResponse.json({
      ...project,
      canvasUrl: buildCanvasUrl(canonicalOriginFromRequest(req), { projectId: project.slug }),
    });
  } catch (error) {
    switch (getConvexErrorCode(error)) {
      case "PROJECT_REQUEST_CONFLICT":
        return NextResponse.json({ error: "That requestId was already used. Use a new requestId for a new project." }, { status: 409 });
      case "FORBIDDEN":
      case "UNAUTHORIZED":
      case "UNAUTHENTICATED":
        return NextResponse.json({ error: "Project creation is unavailable for this account." }, { status: 403 });
      default:
        return NextResponse.json({ error: "Could not confirm project creation. Retry with the same name and requestId." }, { status: 503 });
    }
  }
}
