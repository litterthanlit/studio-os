import { BySlug } from "./BySlug";
import { notFound, redirect } from "next/navigation";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { LiveEntry } from "@/app/canvas-v1/components/LiveEntry";

export const metadata = { title: "Live editor", robots: { index: false, follow: false } };

export default async function CloudPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId, sessionId, project } = await searchParams;
  if (process.env.STUDIO_CLOUD_ENABLED !== "1" || !isConvexConfigured()) notFound();
  if (project === undefined && projectId === undefined && sessionId === undefined) redirect("/home");
  if (project !== undefined) {
    if (projectId !== undefined || sessionId !== undefined || typeof project !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(project)) notFound();
    return <BySlug slug={project} />;
  }
  if (
    !projectId ||
    typeof projectId !== "string" ||
    (sessionId !== undefined && typeof sessionId !== "string")
  )
    notFound();
  if (sessionId === undefined) return <BySlug projectId={projectId} />;
  return (
    <LiveEntry key={JSON.stringify([projectId, sessionId])} projectId={projectId} sessionId={sessionId} />
  );
}
