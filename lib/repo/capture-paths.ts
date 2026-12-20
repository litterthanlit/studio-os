// lib/repo/capture-paths.ts
// Pure: which of a repo's routes are pages worth capturing. Safe for client components
// (capture-pages.ts itself pulls in the server browser).

import type { RepoRouteSummary } from "@/lib/repo/repo-types";

export const MAX_CAPTURE_PATHS = 6;
/** Additional static fallback routes sent alongside the primary 6 when live navigation discovery runs. */
export const MAX_FALLBACK_CAPTURE_PATHS = 18;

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

/** Low-value auth, legal, and utility route segments deprioritized or skipped during discovery. */
const UTILITY_ROUTE_SEGMENTS = new Set([
  "auth",
  "callback",
  "cookie-policy",
  "cookies",
  "dmca",
  "forgot-password",
  "health",
  "healthz",
  "legal",
  "log-in",
  "log-out",
  "login",
  "logout",
  "oauth",
  "oauth2",
  "privacy",
  "privacy-policy",
  "register",
  "reset-password",
  "robots",
  "sign-in",
  "sign-out",
  "sign-up",
  "signin",
  "signout",
  "signup",
  "sitemap",
  "sso",
  "status",
  "terms",
  "terms-of-service",
  "tos",
]);

/** Secondary marketing/meta routes kept behind core product & overview screens when slots are tight. */
const SECONDARY_ROUTE_SEGMENTS = new Set([
  "blog",
  "careers",
  "changelog",
  "contact",
  "faq",
  "help",
  "jobs",
  "news",
  "press",
  "security",
  "support",
]);

/** High-signal overview, showcase, and core product keywords boosted in static & overflow nav ranking. */
const HIGH_SIGNAL_ROUTE_PATTERN =
  /\b(overview|components?|systems?|design-system|tokens?|gallery|showcase|dashboard|home|features?|pricing|docs?|templates?|workspace|projects?|studio|explore)\b/i;

/** Asset/file extensions that are downloads or static assets rather than HTML screens. */
const NON_PAGE_EXTENSION =
  /\.(?:png|jpe?g|gif|webp|avif|svg|ico|pdf|zip|tar|gz|tgz|xml|json|txt|csv|rss|atom|css|mjs|cjs|js|map|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav)$/i;

export type DiscoveredNavLink = {
  /** Absolute or site-relative href extracted from the live rendered DOM. */
  href: string;
  /** Structural region where the link appeared. */
  tier: "nav" | "main" | "footer";
  /** Trimmed visible link label, if any. */
  label?: string;
  /** 0-based document order index. */
  order: number;
  /** True when aria-current marks the link as the active route. */
  isActive?: boolean;
};

/** Unfilled Next.js and React Router segments need a concrete URL before capture. */
export function hasRouteParameters(path: string) {
  return path.split("/").some((segment) => /\[[^\]]+\]|^[:*]/.test(segment));
}

/** Use the same public routes in the Pages browser and automatic capture.
 * The analyzer may already have removed a parallel slot from the URL. */
export function repoPageRoute(route: RepoRouteSummary) {
  if (!route || typeof route.path !== "string" || !route.path.trim()) return null;
  const raw = route.path.split("/").filter(Boolean);
  const fileSegments = (route.filePath ?? "").split("/");
  if ([...raw, ...fileSegments].some((segment) => segment.startsWith("@") || INTERCEPTING_SEGMENT.test(segment))) {
    return null;
  }
  const segments = raw.filter((segment) => !/^\(.*\)$/.test(segment));
  if (segments[0] === "api") return null;
  const last = segments.at(-1)?.toLowerCase();
  if (last && ERROR_ROUTE_SEGMENTS.has(last)) return null;
  const displayPath = `/${segments.join("/")}`;
  return { displayPath, isDynamic: hasRouteParameters(displayPath) };
}

/** A route group or duplicate source file should describe just one screen in
 * Pages and in the in-canvas assistant. Keep parameterized paths searchable. */
export function listRepoPages(routes: RepoRouteSummary[]) {
  const seen = new Set<string>();
  const pages: { displayPath: string; isDynamic: boolean; filePath: string }[] = [];
  for (const route of routes) {
    const page = repoPageRoute(route);
    if (!page || seen.has(page.displayPath)) continue;
    seen.add(page.displayPath);
    pages.push({ ...page, filePath: route.filePath ?? "" });
  }
  const rank = new Map(prioritizeCapturablePaths(routes, routes.length).map((path, i) => [path, i]));
  return pages.sort((a, b) => (rank.get(a.displayPath) ?? rank.size) - (rank.get(b.displayPath) ?? rank.size));
}

/** Automatic capture needs concrete URLs. The Pages browser can ask for parameters. */
export function capturablePaths(routes: RepoRouteSummary[], limit: number = MAX_CAPTURE_PATHS): string[] {
  const paths = new Set<string>();
  for (const route of routes) {
    if (paths.size >= limit) break;
    const page = repoPageRoute(route);
    if (page && !page.isDynamic) paths.add(page.displayPath);
  }
  return [...paths];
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

/**
 * Resolves a live URL (such as a post-redirect `page.url()` or a discovered `<a href>`) back to a
 * canonical site-relative route path under `baseUrl` (for example `/depth` or `/matte/components`).
 * Returns null for cross-origin URLs, paths outside `baseUrl`'s basePath, or invalid schemes.
 */
export function siteRelativePath(
  baseUrl: string,
  targetUrl: string,
  opts?: { rejectQueryParams?: boolean },
): string | null {
  if (typeof targetUrl !== "string" || !targetUrl.trim()) return null;
  const basePath = captureBasePath(baseUrl);
  if (!basePath) return null;
  try {
    const base = new URL(baseUrl);
    const resolved = new URL(targetUrl, new URL(basePath, base.origin));
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return null;
    if (resolved.origin !== base.origin) return null;
    if (opts?.rejectQueryParams && resolved.search.length > 0) return null;

    let pathname = resolved.pathname.replace(/\/{2,}/g, "/");
    if (basePath !== "/") {
      const bareBase = basePath.slice(0, -1);
      if (pathname === bareBase) {
        pathname = "/";
      } else if (pathname.startsWith(basePath)) {
        pathname = `/${pathname.slice(basePath.length)}`;
      } else {
        return null;
      }
    }
    const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : "/";
    return capturePageUrl(baseUrl, normalized) ? normalized : null;
  } catch {
    return null;
  }
}

/** True for non-HTML assets, API routes, error pages, auth gates, and legal/utility routes. */
export function isUtilityOrNonPagePath(path: string): boolean {
  if (!path.startsWith("/")) return true;
  if (NON_PAGE_EXTENSION.test(path)) return true;
  const segments = path
    .split("/")
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());
  if (segments.length === 0) return false;
  if (segments[0] === "api" || segments[0] === "_next") return true;
  for (const segment of segments) {
    if (ERROR_ROUTE_SEGMENTS.has(segment) || UTILITY_ROUTE_SEGMENTS.has(segment)) return true;
  }
  return false;
}

function staticPathScore(path: string): number {
  if (path === "/") return 1000;
  if (isUtilityOrNonPagePath(path)) return -500;
  const segments = path.split("/").filter(Boolean);
  let score = 100;
  if (segments.length === 1) score += 30;
  else if (segments.length === 2) score += 15;
  else score -= (segments.length - 2) * 15;
  if (segments.some((s) => HIGH_SIGNAL_ROUTE_PATTERN.test(s))) score += 25;
  if (segments.some((s) => SECONDARY_ROUTE_SEGMENTS.has(s.toLowerCase()))) score -= 35;
  return score;
}

/**
 * Ranks static repo routes so the homepage `/` comes first, followed by core overview and top-level
 * product routes, pushing legal/auth/deeply-nested routes to the end. Deterministic on ties.
 */
export function prioritizeCapturablePaths(
  routes: RepoRouteSummary[],
  limit: number = MAX_CAPTURE_PATHS,
): string[] {
  // Rank every analyzed candidate before limiting the batch so file order cannot hide core routes.
  const all = capturablePaths(routes, routes.length);
  const ranked = all
    .map((path, index) => ({ path, index, score: staticPathScore(path) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.path);
  return ranked.slice(0, limit);
}

/**
 * Splits ranked static routes into the primary batch (up to `MAX_CAPTURE_PATHS`) and extra
 * fallback candidates (up to `MAX_FALLBACK_CAPTURE_PATHS`) used when redirects or broken links
 * free up capture slots during navigation-aware discovery.
 */
export function splitCaptureCandidates(routes: RepoRouteSummary[]): {
  paths: string[];
  fallbackPaths: string[];
} {
  const ranked = prioritizeCapturablePaths(routes, MAX_CAPTURE_PATHS + MAX_FALLBACK_CAPTURE_PATHS);
  return {
    paths: ranked.slice(0, MAX_CAPTURE_PATHS),
    fallbackPaths: ranked.slice(MAX_CAPTURE_PATHS, MAX_CAPTURE_PATHS + MAX_FALLBACK_CAPTURE_PATHS),
  };
}

function isRepresentativeMainLink(path: string, staticSet: ReadonlySet<string>): boolean {
  if (staticSet.has(path)) return true;
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0 || segments.length > 2) return false;
  // Skip date-archived posts or long article slugs in body links unless they are static routes.
  if (segments.some((s) => /^\d{4}$/.test(s) || s.length > 36)) return false;
  if (SECONDARY_ROUTE_SEGMENTS.has(segments[0]!.toLowerCase())) return false;
  return true;
}

/**
 * Builds the ordered queue of next routes to capture after inspecting the entry page's rendered
 * navigation. Primary `<header>`/`<nav>` links come first in visual order (with overview/component
 * links preserved when nav overflows), followed by representative `<main>` links, ranked static
 * routes, and footer links last. Already-visited or already-captured canonical paths are omitted.
 */
export function mergeDiscoveredNavigationPaths(input: {
  baseUrl: string;
  navLinks: DiscoveredNavLink[];
  staticPaths: string[];
  visitedPaths: ReadonlySet<string>;
  capturedFinalPaths: ReadonlySet<string>;
  maxAdditional?: number;
}): string[] {
  const tierRank: Record<DiscoveredNavLink["tier"], number> = { nav: 0, main: 1, footer: 2 };
  const byPath = new Map<string, { path: string; tier: DiscoveredNavLink["tier"]; label: string; order: number; isActive: boolean }>();

  for (const link of input.navLinks) {
    const path = siteRelativePath(input.baseUrl, link.href, { rejectQueryParams: true });
    if (!path || path === "/") continue;
    if (isUtilityOrNonPagePath(path)) continue;
    const label = (link.label ?? "").trim();
    const prev = byPath.get(path);
    if (!prev) {
      byPath.set(path, { path, tier: link.tier, label, order: link.order, isActive: Boolean(link.isActive) });
    } else {
      const betterTier = tierRank[link.tier] < tierRank[prev.tier];
      byPath.set(path, {
        path,
        tier: betterTier ? link.tier : prev.tier,
        label: betterTier && label ? label : prev.label || label,
        order: betterTier ? link.order : Math.min(prev.order, link.order),
        isActive: prev.isActive || Boolean(link.isActive),
      });
    }
  }

  const blocked = (path: string) => input.visitedPaths.has(path) || input.capturedFinalPaths.has(path);
  const staticNormalized: string[] = [];
  const staticSet = new Set<string>();
  for (const raw of input.staticPaths) {
    const path = siteRelativePath(input.baseUrl, capturePageUrl(input.baseUrl, raw) ?? "");
    if (!path || staticSet.has(path)) continue;
    staticSet.add(path);
    staticNormalized.push(path);
  }

  const navAll = [...byPath.values()]
    .filter((entry) => entry.tier === "nav" && !entry.isActive && !blocked(entry.path))
    .sort((a, b) => a.order - b.order);

  // When primary nav has more links than remaining capture slots, keep high-signal overview/component
  // links ahead of secondary marketing links (blog/contact/careers) while keeping relative nav order.
  const slotHint = input.maxAdditional ?? MAX_CAPTURE_PATHS;
  const navOrdered =
    navAll.length > slotHint
      ? [
          ...navAll.filter((entry) => {
            const firstSeg = entry.path.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
            return !SECONDARY_ROUTE_SEGMENTS.has(firstSeg) &&
              (HIGH_SIGNAL_ROUTE_PATTERN.test(entry.path) || HIGH_SIGNAL_ROUTE_PATTERN.test(entry.label));
          }),
          ...navAll.filter((entry) => {
            const firstSeg = entry.path.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
            return !SECONDARY_ROUTE_SEGMENTS.has(firstSeg) &&
              !(HIGH_SIGNAL_ROUTE_PATTERN.test(entry.path) || HIGH_SIGNAL_ROUTE_PATTERN.test(entry.label));
          }),
          ...navAll.filter((entry) => {
            const firstSeg = entry.path.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
            return SECONDARY_ROUTE_SEGMENTS.has(firstSeg);
          }),
        ]
      : navAll;

  const mainOrdered = [...byPath.values()]
    .filter((entry) => entry.tier === "main" && !entry.isActive && !blocked(entry.path) && isRepresentativeMainLink(entry.path, staticSet))
    .sort((a, b) => {
      const aHigh = HIGH_SIGNAL_ROUTE_PATTERN.test(a.path) || HIGH_SIGNAL_ROUTE_PATTERN.test(a.label) ? 1 : 0;
      const bHigh = HIGH_SIGNAL_ROUTE_PATTERN.test(b.path) || HIGH_SIGNAL_ROUTE_PATTERN.test(b.label) ? 1 : 0;
      const aStatic = staticSet.has(a.path) ? 1 : 0;
      const bStatic = staticSet.has(b.path) ? 1 : 0;
      return bHigh - aHigh || bStatic - aStatic || a.order - b.order;
    });

  const footerOrdered = [...byPath.values()]
    .filter((entry) => entry.tier === "footer" && !entry.isActive && !blocked(entry.path))
    .sort((a, b) => a.order - b.order);

  const staticNonUtility = staticNormalized.filter((path) => !blocked(path) && !isUtilityOrNonPagePath(path));
  const staticUtility = staticNormalized.filter((path) => !blocked(path) && isUtilityOrNonPagePath(path));

  const out: string[] = [];
  const seen = new Set<string>();
  const push = (path: string) => {
    if (seen.has(path) || blocked(path)) return;
    seen.add(path);
    out.push(path);
  };

  for (const entry of navOrdered) push(entry.path);
  for (const entry of mainOrdered) push(entry.path);
  for (const path of staticNonUtility) push(path);
  for (const entry of footerOrdered) push(entry.path);
  for (const path of staticUtility) push(path);

  return out;
}
