"use client";

import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { LiveEntry } from "@/app/canvas-v1/components/LiveEntry";
import { PlayAccess } from "./PlayAccess";
import { Notice } from "./CloudEditor";

// Resolve the public-facing slug only in the signed-in owner's project list.
// Never use a cached project ID from another browser session.
export function BySlug(selector: { slug: string } | { projectId: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const projects = useQuery(api.projects.listMine, isAuthenticated ? {} : "skip");
  if (isLoading || (isAuthenticated && !projects)) return <Notice>Opening Studio…</Notice>;
  if (!isAuthenticated) {
    const next = "/cloud?" + new URLSearchParams("slug" in selector ? { project: selector.slug } : selector);
    return <Notice><a href={"/auth/login?next=" + encodeURIComponent(next)}>Sign in to open this project</a></Notice>;
  }
  const matches = projects?.filter(p => p.status === "active" && ("slug" in selector ? p.slug === selector.slug : p._id === selector.projectId));
  if (!matches || matches.length !== 1) return <Notice>
    This project isn’t available for live preview in this account. <a href="/home">View projects</a>
  </Notice>;
  const project = matches[0]!;
  if ("cloudEligible" in project && project.cloudEligible)
    return <LiveEntry key={project._id} projectId={project._id} />;
  const repo = project.linkedRepo;
  if (repo?.source !== "github") return <Notice>Play needs a GitHub project. <a href="/home">View projects</a></Notice>;
  return <PlayAccess key={JSON.stringify([project._id, repo])} projectId={project._id}
    slug={project.slug} name={project.name} repo={repo} />;
}
