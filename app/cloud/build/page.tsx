import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { BuildViewer } from "./BuildViewer";

export const metadata: Metadata = {
  title: "Private preview",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function BuildPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { p, s, width, theme } = await searchParams;
  if (process.env.STUDIO_CLOUD_ENABLED !== "1" || !isConvexConfigured()) notFound();
  if (typeof p !== "string" || !/^[\w-]{1,128}$/.test(p) ||
    typeof s !== "string" || !/^[\w-]{1,2400}$/.test(s) ||
    (width !== undefined && width !== "390" && width !== "1280") ||
    (theme !== undefined && theme !== "light" && theme !== "dark")) notFound();

  // The URL locates a pinned build. Only an authenticated owner request can read it.
  return <BuildViewer projectId={p} sessionId={s}
    width={width === "390" ? 390 : width === "1280" ? 1280 : undefined}
    theme={theme} />;
}
