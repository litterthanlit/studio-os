import { agentListProjects, type AgentConvexAuth } from "@/lib/agent/convex-agent-client";

const slugs = new Map<string, string>();

/** The project's slug, for building canvas links. Cached per server instance; null when it cannot be found. */
export async function resolveProjectSlug(auth: AgentConvexAuth, projectId: string): Promise<string | null> {
  const cached = slugs.get(projectId);
  if (cached) return cached;
  try {
    const projects = (await agentListProjects(auth)) as Array<{ _id: string; slug: string }>;
    for (const project of projects) slugs.set(String(project._id), project.slug);
  } catch {
    return null;
  }
  return slugs.get(projectId) ?? null;
}
