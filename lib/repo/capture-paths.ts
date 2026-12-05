// lib/repo/capture-paths.ts
// Pure: which of a repo's routes are pages worth capturing. Safe for client components
// (capture-pages.ts itself pulls in the server browser).

import type { RepoRouteSummary } from "@/lib/repo/repo-types";

export const MAX_CAPTURE_PATHS = 6;

/** An intercepting route segment: `(.)x`, `(..)x`, `(...)x`, `(..)(..)x`. Not a URL of its own. */
const INTERCEPTING_SEGMENT = /^\(\.{1,3}\)/;

/**
 * Static page paths worth capturing, in order: no dynamic segments, no /api, no parallel-route
 * slots (`@modal`) or intercepting routes (`(.)photo`), route groups `(x)` removed, deduplicated.
 */
export function capturablePaths(routes: RepoRouteSummary[], limit: number = MAX_CAPTURE_PATHS): string[] {
  const paths: string[] = [];
  for (const route of routes) {
    if (paths.length >= limit) break;
    if (route.path.includes("[")) continue;
    const raw = route.path.split("/").filter(Boolean);
    if (raw.some((segment) => segment.startsWith("@") || INTERCEPTING_SEGMENT.test(segment))) continue;
    const segments = raw.filter((segment) => !/^\(.*\)$/.test(segment));
    if (segments[0] === "api") continue;
    const path = `/${segments.join("/")}`;
    if (!paths.includes(path)) paths.push(path);
  }
  return paths;
}
