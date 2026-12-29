import { notFound } from "next/navigation";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { Pair } from "./Pair";

export const metadata = { title: "Connect a cloud agent", robots: { index: false }, referrer: "no-referrer" as const };

export default async function PairPage({ searchParams }: { searchParams: Promise<{ request?: string }> }) {
  const { request } = await searchParams;
  if (process.env.STUDIO_CLOUD_ENABLED !== "1" || !isConvexConfigured() ||
      typeof request !== "string" || !/^[a-z0-9]{16,64}$/.test(request)) notFound();
  return <Pair key={request} requestId={request} />;
}
