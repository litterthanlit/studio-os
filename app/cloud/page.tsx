import { notFound } from "next/navigation";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { Account } from "./Account";

export const metadata = { title: "Live editor", robots: { index: false, follow: false } };

export default async function CloudPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.STUDIO_CLOUD_ENABLED !== "1" || !isConvexConfigured()) notFound();
  const { projectId, sessionId } = await searchParams;
  if (!projectId || typeof projectId !== "string" || (sessionId !== undefined && typeof sessionId !== "string")) notFound();
  return <Account key={JSON.stringify([projectId, sessionId])} projectId={projectId} sessionId={sessionId} />;
}
