// lib/repo/capture-paths.ts
// Pure: which of a repo's routes are pages worth capturing. Safe for client components
// (capture-pages.ts itself pulls in the server browser).

import type { RepoRouteSummary } from "@/lib/repo/repo-types";

export const MAX_CAPTURE_PATHS = 6;

/** An intercepting route segment: `(.)x`, `(..)x`, `(...)x`, `(..)(..)x`. Not a URL of its own. */
const INTERCEPTING_SEGMENT = /^\(\.{1,3}\)/;

/** Error and status routes that should not occupy capture slots. */
const ERROR_ROUTE_SEGMENTS = new Set([
  "401",
  "403",
  "404",
  "500",
  "_error",
  "_not-found",
  "error",
  "global-error",
  "not-found",
]);

/**
 * Static page paths worth capturing, in order: no dynamic segments, no /api, no error pages
 * (`/404`, `/500`, `/_error`, `/not-found`, etc.), no parallel-route slots (`@modal`) or
 * intercepting routes (`(.)photo`), route groups `(x)` removed, deduplicated.
 */
export function capturablePaths(routes: RepoRouteSummary[], limit: number = MAX_CAPTURE_PATHS): string[] {
  const paths: string[] = [];
  for (const route of routes) {
    if (paths.length >= limit) break;
    if (route.path.includes("[")) continue;
    const fileSegments = (route.filePath ?? "").split("/").filter(Boolean);
    if (fileSegments.some((segment) => segment.startsWith("@") || INTERCEPTING_SEGMENT.test(segment))) continue;
    const raw = route.path.split("/").filter(Boolean);
    if (raw.some((segment) => segment.startsWith("@") || INTERCEPTING_SEGMENT.test(segment))) continue;
    const segments = raw.filter((segment) => !/^\(.*\)$/.test(segment));
    if (segments[0] === "api") continue;
    const lastSegment = segments[segments.length - 1]?.toLowerCase();
    if (lastSegment && ERROR_ROUTE_SEGMENTS.has(lastSegment)) continue;
    const path = `/${segments.join("/")}`;
    if (!paths.includes(path)) paths.push(path);
  }
  return paths;
}

/**
 * The path a deployed site lives under, ending in `/`: `/repo/` for `https://u.github.io/repo`
 * (GitHub Pages, a `basePath`), `/` for a site at the root. Null for a URL that does not parse.
 */
export function captureBasePath(baseUrl: string): string | null {
  try {
    const { pathname } = new URL(baseUrl);
    return pathname.endsWith("/") ? pathname : `${pathname}/`;
  } catch {
    return null;
  }
}

/**
 * The absolute URL of the app route `path` on the site at `baseUrl`, resolved under the site's base
 * path, or null when `path` is not a plain site path: it must start with one `/`, have no backslash
 * or control character, and the result must stay on the same origin and under the base path (so
 * `//host`, `/\host` and `/../x` are refused).
 */
export function capturePageUrl(baseUrl: string, path: unknown): string | null {
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 2048) return null;
  if (path.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(path)) return null;
  const basePath = captureBasePath(baseUrl);
  if (!basePath) return null;
  try {
    const base = new URL(baseUrl);
    const url = new URL(path.slice(1), new URL(basePath, base.origin));
    return url.origin === base.origin && url.pathname.startsWith(basePath) ? url.href : null;
  } catch {
    return null;
  }
}
