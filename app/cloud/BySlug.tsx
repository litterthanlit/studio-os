"use client";

import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { LiveEntry } from "@/app/canvas-v1/components/LiveEntry";
import { Notice } from "./CloudEditor";

// Resolve the public-facing slug only in the signed-in owner's project list.
// Never use a cached project ID from another browser session.
export function BySlug({ slug }: { slug: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const projects = useQuery(api.projects.listMine, isAuthenticated ? {} : "skip");
  if (isLoading || (isAuthenticated && !projects)) return <Notice>Opening Studio…</Notice>;
  if (!isAuthenticated) {
    const next = "/cloud?project=" + encodeURIComponent(slug);
    return <Notice><a href={"/auth/login?next=" + encodeURIComponent(next)}>Sign in to open this project</a></Notice>;
  }
  const matches = projects?.filter(p => p.slug === slug && "cloudEligible" in p && p.cloudEligible);
  if (!matches || matches.length !== 1) return <Notice>
    This project isn’t available for live preview in this account. <a href="/home">View projects</a>
  </Notice>;
  return <LiveEntry key={matches[0]!._id} projectId={matches[0]!._id} />;
}
