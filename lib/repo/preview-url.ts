// lib/repo/preview-url.ts
// Server-only: find a repo's live site from GitHub deployments (e.g. Vercel's).

import { FULL_NAME_REGEX } from "@/lib/repo/github-app";
import { isPublicHttpsUrl, type AddressLookup } from "@/lib/security/public-address";

const GITHUB_API_BASE = "https://api.github.com";

export type GithubDeploymentWithStatus = {
  environment: string;
  createdAt: string;
  state: string | null;
  environmentUrl: string | null;
};

/** Present when a repo holds multiple apps so deployments for a sibling app are not captured. */
export type MonorepoPreviewScope = {
  rootPath: string;
  appRoots: string[];
};

function normalizeRoot(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, "");
}

function appSlugFromRoot(rootPath: string): string {
  const norm = normalizeRoot(rootPath);
  if (!norm) return "";
  const parts = norm.split("/").filter(Boolean);
  return (parts[parts.length - 1] ?? "").toLowerCase();
}

function tokenizeIdentifier(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function textMatchesSlug(text: string, slug: string): boolean {
  if (!slug) return false;
  const slugTokens = tokenizeIdentifier(slug);
  if (slugTokens.length === 0) return false;
  const tokens = tokenizeIdentifier(text);
  for (let i = 0; i <= tokens.length - slugTokens.length; i++) {
    let ok = true;
    for (let j = 0; j < slugTokens.length; j++) {
      if (tokens[i + j] !== slugTokens[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function urlHostText(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function deploymentMonorepoMatch(
  deployment: GithubDeploymentWithStatus,
  scope: MonorepoPreviewScope | undefined,
): "target" | "neutral" | "sibling" {
  if (!scope || scope.appRoots.length <= 1) return "target";
  const chosenRoot = normalizeRoot(scope.rootPath);
  const targetSlug = appSlugFromRoot(chosenRoot);
  const siblingSlugs = scope.appRoots
    .map(appSlugFromRoot)
    .filter((slug) => slug.length > 0 && slug !== targetSlug);

  // Strip the leading "Production" / "Preview" prefix so we inspect the project-specific suffix.
  const envSuffix = deployment.environment
    .trim()
    .replace(/^(?:production|preview)\s*(?:[–—-]\s*)?/i, "");
  const host = urlHostText(deployment.environmentUrl);
  const matchesSibling = siblingSlugs.some(
    (sib) => textMatchesSlug(envSuffix, sib) || textMatchesSlug(host, sib),
  );
  if (matchesSibling) return "sibling";
  if (!targetSlug) return envSuffix.length === 0 ? "target" : "neutral";
  if (textMatchesSlug(envSuffix, targetSlug) || textMatchesSlug(host, targetSlug)) return "target";
  return "neutral";
}

/** "Production", or Vercel's "Production – <project>" style names. */
function matchesEnvironment(name: string, environment: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower === environment || lower.startsWith(`${environment} `) || lower.startsWith(`${environment}–`) || lower.startsWith(`${environment}-`);
}

function newestSuccess(
  deployments: GithubDeploymentWithStatus[],
  environment: string,
  scope?: MonorepoPreviewScope,
): GithubDeploymentWithStatus[] {
  const isMonorepo = Boolean(scope && scope.appRoots.length > 1);
  const matching = deployments
    .filter((d) => matchesEnvironment(d.environment, environment) && d.state === "success" && d.environmentUrl)
    .map((d) => ({ d, match: deploymentMonorepoMatch(d, scope) }))
    .filter((entry) => entry.match !== "sibling");

  // Prefer deployments that explicitly match the chosen app over unscoped deployments.
  // If any deployment in the repo is scoped to a sibling app, never guess an unscoped deployment for a subfolder app.
  const hasSiblingDeployment =
    isMonorepo &&
    deployments.some(
      (d) =>
        (matchesEnvironment(d.environment, "production") || matchesEnvironment(d.environment, "preview")) &&
        deploymentMonorepoMatch(d, scope) === "sibling",
    );
  const targetOnly = matching.filter((entry) => entry.match === "target");
  const usable =
    targetOnly.length > 0
      ? targetOnly
      : isMonorepo && normalizeRoot(scope!.rootPath) && hasSiblingDeployment
        ? []
        : matching;

  return usable
    .map((entry) => entry.d)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** Newest successful Production deploy, then newest successful Preview, then the repo homepage. Public https only. */
export async function pickPreviewUrl(
  deployments: GithubDeploymentWithStatus[],
  homepage: string | null,
  lookup?: AddressLookup,
  scope?: MonorepoPreviewScope,
): Promise<string | null> {
  const candidates = [
    ...newestSuccess(deployments, "production", scope),
    ...newestSuccess(deployments, "preview", scope),
  ].map((d) => d.environmentUrl as string);
  if (homepage) {
    const isSubfolderInMonorepo = Boolean(scope && scope.appRoots.length > 1 && normalizeRoot(scope.rootPath));
    const hasSiblingDeployment =
      isSubfolderInMonorepo &&
      deployments.some(
        (d) =>
          (matchesEnvironment(d.environment, "production") || matchesEnvironment(d.environment, "preview")) &&
          deploymentMonorepoMatch(d, scope) === "sibling",
      );
    const siblingSlugs = isSubfolderInMonorepo
      ? scope!.appRoots
          .map(appSlugFromRoot)
          .filter((slug) => slug.length > 0 && slug !== appSlugFromRoot(scope!.rootPath))
      : [];
    const homepageHost = urlHostText(homepage);
    const homepageMatchesSibling = siblingSlugs.some((sib) => textMatchesSlug(homepageHost, sib));
    const homepageMatchesTarget =
      isSubfolderInMonorepo && textMatchesSlug(homepageHost, appSlugFromRoot(scope!.rootPath));
    if (!isSubfolderInMonorepo || homepageMatchesTarget || (!homepageMatchesSibling && !hasSiblingDeployment)) {
      candidates.push(homepage);
    }
  }
  for (const url of candidates) {
    if (await isPublicHttpsUrl(url, lookup)) return url;
  }
  return null;
}

/**
 * Best-effort: any non-2xx or network failure (e.g. a 403 from a token without the deployments
 * permission) gives null. `homepage`, when given, is the repo record's homepage the caller already
 * read, so the repo is not fetched again. Without a token (the shared 60/h unauthenticated budget)
 * the lookup is frugal: the 5 newest deployments, statuses one at a time, stopping at the first
 * successful Production deploy whose URL is public https.
 */
export async function fetchRepoPreviewUrl(input: {
  fullName: string;
  token: string | null;
  homepage?: string | null;
  scope?: MonorepoPreviewScope;
  fetchImpl?: typeof fetch;
  lookup?: AddressLookup;
}): Promise<string | null> {
  const doFetch = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
  };
  const [owner, repoName] = input.fullName.split("/");
  if (!FULL_NAME_REGEX.test(input.fullName) || owner === "." || owner === ".." || repoName === "." || repoName === "..") return null;
  const base = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repoName!)}`;
  const get = async (url: string): Promise<unknown> => {
    const res = await doFetch(url, { headers, cache: "no-store" });
    if (!res.ok) throw new Error(`GITHUB_${res.status}`);
    return res.json();
  };
  const frugal = !input.token;

  try {
    let homepage: string | null;
    if (input.homepage !== undefined) {
      homepage = input.homepage;
    } else {
      const repo = await get(base);
      homepage = typeof (repo as { homepage?: unknown })?.homepage === "string" ? (repo as { homepage: string }).homepage.trim() || null : null;
    }
    let raw: { id?: number; environment?: string; created_at?: string }[] = [];
    try {
      const list = await get(`${base}/deployments?per_page=${frugal ? 5 : 10}`);
      if (Array.isArray(list)) raw = list;
    } catch {
      // Deployments unreadable (e.g. install predates the permission): fall back to the homepage.
    }
    const withStatus = async (dep: (typeof raw)[number]): Promise<GithubDeploymentWithStatus> => {
      let latest: { state?: string; environment_url?: string } | undefined;
      try {
        const statuses = await get(`${base}/deployments/${dep.id}/statuses?per_page=1`);
        latest = Array.isArray(statuses) ? statuses[0] : undefined;
      } catch {
        // One failed status call only drops that deployment.
      }
      return {
        environment: dep.environment ?? "",
        createdAt: dep.created_at ?? "",
        state: latest?.state ?? null,
        environmentUrl: latest?.environment_url || null,
      };
    };
    const listed = raw.filter((dep) => Number.isInteger(dep.id));
    const hasScopedListing = Boolean(
      input.scope &&
        input.scope.appRoots.length > 1 &&
        listed.some(
          (dep) =>
            (dep.environment ?? "")
              .trim()
              .replace(/^(?:production|preview)\s*(?:[–—-]\s*)?/i, "").length > 0,
        ),
    );
    let deployments: GithubDeploymentWithStatus[];
    if (frugal) {
      // GitHub lists deployments newest first.
      deployments = [];
      for (const dep of listed) {
        const d = await withStatus(dep);
        deployments.push(d);
        const match = deploymentMonorepoMatch(d, input.scope);
        const acceptable = hasScopedListing ? match === "target" : match !== "sibling";
        // Stop only at a Production success matching the chosen app whose URL is usable; otherwise older ones still count.
        if (
          d.state === "success" &&
          d.environmentUrl &&
          matchesEnvironment(d.environment, "production") &&
          acceptable &&
          (await isPublicHttpsUrl(d.environmentUrl, input.lookup))
        ) {
          break;
        }
      }
    } else {
      deployments = await Promise.all(listed.map(withStatus));
    }
    return await pickPreviewUrl(deployments, homepage, input.lookup, input.scope);
  } catch {
    return null;
  }
}
