"use client";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { Account } from "@/app/cloud/Account";
import { useRouter } from "next/navigation";

// MCP links keep their stable, owner-checked /cloud address. From there the
// canvas always opens the same signed-in project, even on a different device.
export function LiveEntry({ projectId, sessionId }: { projectId: string; sessionId?: string }) {
  const { projects, loading } = useStudioProjects();
  const router = useRouter();
  const project = projects.find((p) => p.source === "convex" && p.convexProjectId === projectId);
  if (loading) return <div role="status">Connecting to Studio…</div>;
  if (!project) return <Account projectId={projectId} sessionId={sessionId} />;
  return (
    <Account
      projectId={projectId}
      sessionId={sessionId}
      onSession={(data) => {
        const url = new URL(location.href);
        if (url.searchParams.has("project")) {
          url.searchParams.delete("project");
          url.searchParams.set("projectId", projectId);
        }
        url.searchParams.set("sessionId", data.session.sessionId);
        if (url.href !== location.href) history.replaceState(history.state, "", url);
      }}
      onExit={() => {
        const query = new URLSearchParams({ project: project.id });
        const key = new URL(location.href).searchParams.get("sessionId");
        if (key) query.set("screenSession", key);
        router.push("/canvas?" + query);
      }}
    />
  );
}
