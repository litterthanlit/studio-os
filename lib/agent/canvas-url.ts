// lib/agent/canvas-url.ts
// Deep links into the canvas: /canvas?project=<project>&item=<itemId>&node=<nodeId>

import type { AgentConvexAuth } from "@/lib/agent/convex-agent-client";

const CANVAS_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,120}$/;

function isValidCanvasId(value: string | null | undefined): value is string {
  return typeof value === "string" && CANVAS_ID_PATTERN.test(value);
}

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

/**
 * Build a canvas deep-link URL:
 *   `${origin}/canvas?project=${encodeURIComponent(projectId)}[&item=...[&node=...]][&direction=...]`
 *
 * Values that do not look like safe canvas ids are dropped, and `nodeId` is only
 * included when a valid `itemId` is also provided. `directionId` is included independently.
 */
export function buildCanvasUrl(
  origin: string,
  params: {
    projectId: string;
    itemId?: string | null;
    nodeId?: string | null;
    directionId?: string | null;
  },
): string {
  const base = normalizeOrigin(origin);
  let url = `${base}/canvas?project=${encodeURIComponent(params.projectId)}`;
  if (isValidCanvasId(params.itemId)) {
    url += `&item=${encodeURIComponent(params.itemId)}`;
    if (isValidCanvasId(params.nodeId)) {
      url += `&node=${encodeURIComponent(params.nodeId)}`;
    }
  }
  if (isValidCanvasId(params.directionId)) {
    url += `&direction=${encodeURIComponent(params.directionId)}`;
  }
  return url;
}

/**
 * Parse `item`, `node`, and `direction` deep-link parameters from a query string, URL, or URLSearchParams.
 * Drops unsafe or malformed values; `nodeId` is only returned when `itemId` is valid.
 * `directionId` is parsed independently even when `item` is absent.
 */
export function parseCanvasDeepLink(
  search: string | URLSearchParams,
): { itemId: string | null; nodeId: string | null; directionId: string | null } {
  let params: URLSearchParams;
  if (search instanceof URLSearchParams) {
    params = search;
  } else {
    const trimmed = search.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        params = new URL(trimmed).searchParams;
      } catch {
        return { itemId: null, nodeId: null, directionId: null };
      }
    } else {
      const queryIndex = trimmed.indexOf("?");
      const rawQuery = queryIndex >= 0 ? trimmed.slice(queryIndex + 1) : trimmed;
      params = new URLSearchParams(rawQuery);
    }
  }

  const rawDirection = params.get("direction");
  const directionId = isValidCanvasId(rawDirection) ? rawDirection : null;

  const rawItem = params.get("item");
  if (!isValidCanvasId(rawItem)) {
    return { itemId: null, nodeId: null, directionId };
  }

  const rawNode = params.get("node");
  return {
    itemId: rawItem,
    nodeId: isValidCanvasId(rawNode) ? rawNode : null,
    directionId,
  };
}

const projectSlugCache = new Map<string, string>();

/** Seed the per-instance project slug cache from an already-fetched project row. */
export function seedProjectSlugCache(projectId: string, slug: string | null | undefined): void {
  if (typeof slug === "string" && slug.trim()) {
    projectSlugCache.set(projectId, slug.trim());
  }
}

export function resetProjectSlugCacheForTesting(): void {
  projectSlugCache.clear();
}

/**
 * Resolve a Convex project id to its URL slug for `/canvas?project=<slug>`.
 * Cached per server instance; returns null when unavailable (e.g. dev bypass).
 */
export async function resolveProjectSlug(
  auth: AgentConvexAuth,
  projectId: string,
): Promise<string | null> {
  const cached = projectSlugCache.get(projectId);
  if (cached) return cached;
  try {
    const { agentListProjects } = await import("@/lib/agent/convex-agent-client");
    const projects = (await agentListProjects(auth)) as Array<{ _id: string; slug?: string }>;
    for (const project of projects) {
      if (project._id && typeof project.slug === "string" && project.slug.trim()) {
        projectSlugCache.set(String(project._id), project.slug.trim());
      }
    }
  } catch {
    return null;
  }
  return projectSlugCache.get(projectId) ?? null;
}

/**
 * Resolve the project's slug (falling back to `projectId` if unavailable) and
 * build a canvas deep link for agent API responses.
 */
export async function buildAgentCanvasUrl(args: {
  origin: string;
  auth: AgentConvexAuth;
  projectId: string;
  itemId?: string | null;
  nodeId?: string | null;
  directionId?: string | null;
}): Promise<string> {
  const slug = await resolveProjectSlug(args.auth, args.projectId);
  return buildCanvasUrl(args.origin, {
    projectId: slug ?? args.projectId,
    itemId: args.itemId,
    nodeId: args.nodeId,
    directionId: args.directionId,
  });
}
