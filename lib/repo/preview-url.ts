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
  return (
    lower === environment ||
    lower.startsWith(`${environment} `) ||
    lower.startsWith(`${environment}–`) ||
    lower.startsWith(`${environment}—`) ||
    lower.startsWith(`${environment}-`)
  );
}

function parseTimestamp(iso: string): number {
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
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
    .sort((a, b) => parseTimestamp(b.createdAt) - parseTimestamp(a.createdAt));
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
 * read, so the repo is not fetched again. Queries `environment=Production` first so frequent PR
 * Preview deployments cannot push Production off page 1, falling back to `environment=production`
 * and then unfiltered page 1 for scoped monorepo names ("Production – <app>") or Preview-only repos.
 * Without a token (the shared 60/h unauthenticated budget) the lookup is frugal: 5 deployments per
 * page, statuses one at a time, stopping at the first usable successful Production deploy.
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
  const perPage = frugal ? 5 : 10;
  const isMonorepoSubfolder = Boolean(
    input.scope && input.scope.appRoots.length > 1 && normalizeRoot(input.scope.rootPath),
  );
  const publicUrlCache = new Map<string, Promise<boolean>>();
  const checkPublicHttpsUrl = (url: string): Promise<boolean> => {
    let cached = publicUrlCache.get(url);
    if (!cached) {
      cached = isPublicHttpsUrl(url, input.lookup);
      publicUrlCache.set(url, cached);
    }
    return cached;
  };

  const isFatalHttpStatus = (status: number): boolean =>
    status === 401 || status === 403 || status === 429 || status >= 500;

  type RawDeployment = { id?: number; environment?: string; created_at?: string };
  type ListOutcome = { items: RawDeployment[]; fatal: boolean };
  const listDeployments = async (query: string): Promise<ListOutcome> => {
    let res: Response;
    try {
      res = await doFetch(`${base}/deployments?${query}`, { headers, cache: "no-store" });
    } catch {
      return { items: [], fatal: true };
    }
    if (!res.ok) {
      // Stop immediately on auth/permission/rate-limit/server errors; fall back to homepage.
      return {
        items: [],
        fatal: isFatalHttpStatus(res.status),
      };
    }
    try {
      const data = await res.json();
      return { items: Array.isArray(data) ? (data as RawDeployment[]) : [], fatal: false };
    } catch {
      return { items: [], fatal: false };
    }
  };

  try {
    let homepage: string | null;
    if (input.homepage !== undefined) {
      homepage = input.homepage;
    } else {
      const repo = await get(base);
      homepage = typeof (repo as { homepage?: unknown })?.homepage === "string" ? (repo as { homepage: string }).homepage.trim() || null : null;
    }

    let statusFatal = false;
    const withStatus = async (dep: RawDeployment & { id: number }): Promise<GithubDeploymentWithStatus> => {
      let latest: { state?: string; environment_url?: string } | undefined;
      let res: Response | null = null;
      try {
        res = await doFetch(`${base}/deployments/${dep.id}/statuses?per_page=1`, {
          headers,
          cache: "no-store",
        });
      } catch {
        statusFatal = true;
      }
      if (res) {
        if (!res.ok) {
          if (isFatalHttpStatus(res.status)) {
            statusFatal = true;
          }
        } else {
          try {
            const statuses = await res.json();
            latest = Array.isArray(statuses) ? statuses[0] : undefined;
          } catch {
            // Malformed JSON only drops this deployment.
          }
        }
      }
      return {
        environment: dep.environment ?? "",
        createdAt: dep.created_at ?? "",
        state: typeof latest?.state === "string" ? latest.state.trim().toLowerCase() || null : null,
        environmentUrl: typeof latest?.environment_url === "string" ? latest.environment_url.trim() || null : null,
      };
    };

    const seenIds = new Set<number>();
    const deployments: GithubDeploymentWithStatus[] = [];

    const resolveBatch = async (
      raw: RawDeployment[],
      requireTargetMatchForEarlyStop: boolean,
    ): Promise<void> => {
      const listed = raw.filter(
        (dep): dep is RawDeployment & { id: number } =>
          Number.isInteger(dep.id) && !seenIds.has(dep.id!),
      );
      if (listed.length === 0) return;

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
      if (frugal) {
        // GitHub lists deployments newest first.
        for (const dep of listed) {
          if (statusFatal) break;
          seenIds.add(dep.id);
          const d = await withStatus(dep);
          deployments.push(d);
          if (statusFatal) break;
          const match = deploymentMonorepoMatch(d, input.scope);
          const acceptable =
            requireTargetMatchForEarlyStop || hasScopedListing
              ? match === "target"
              : match !== "sibling";
          // Stop only at a Production success matching the chosen app whose URL is usable; otherwise older ones still count.
          if (
            d.state === "success" &&
            d.environmentUrl &&
            matchesEnvironment(d.environment, "production") &&
            acceptable &&
            (await checkPublicHttpsUrl(d.environmentUrl))
          ) {
            break;
          }
        }
      } else {
        for (const dep of listed) seenIds.add(dep.id);
        deployments.push(...(await Promise.all(listed.map(withStatus))));
      }
    };

    const findConclusiveProductionUrl = async (): Promise<string | null> => {
      const candidates = newestSuccess(deployments, "production", input.scope).filter((d) =>
        isMonorepoSubfolder ? deploymentMonorepoMatch(d, input.scope) === "target" : true,
      );
      for (const d of candidates) {
        if (d.environmentUrl && (await checkPublicHttpsUrl(d.environmentUrl))) {
          return d.environmentUrl;
        }
      }
      return null;
    };

    // 1. Query Production explicitly first so PR Preview deployments cannot push Production off page 1.
    const prod = await listDeployments(`environment=Production&per_page=${perPage}`);
    if (prod.items.length > 0) {
      await resolveBatch(prod.items, isMonorepoSubfolder);
      const conclusive = await findConclusiveProductionUrl();
      if (conclusive) return conclusive;
    }

    // 2. Fallback to lowercase "production" (skip if step 1 already returned lowercase "production"
    //    deployments via case-insensitive matching, or if deployments/statuses hit a fatal error).
    const sawLowercaseProduction = prod.items.some(
      (dep) => (dep.environment ?? "").trim() === "production",
    );
    let fatal = prod.fatal;
    if (!fatal && !statusFatal && !sawLowercaseProduction) {
      const lowerProd = await listDeployments(`environment=production&per_page=${perPage}`);
      fatal = lowerProd.fatal;
      if (lowerProd.items.length > 0) {
        await resolveBatch(lowerProd.items, isMonorepoSubfolder);
        const conclusive = await findConclusiveProductionUrl();
        if (conclusive) return conclusive;
      }
    }

    // 3. Fallback to unfiltered page 1 for scoped monorepo environments ("Production – <app>"),
    //    Preview-only repos, or monorepo sibling detection when only neutral deployments were seen.
    if (!fatal && !statusFatal) {
      const unfiltered = await listDeployments(`per_page=${perPage}`);
      if (unfiltered.items.length > 0) {
        await resolveBatch(unfiltered.items, false);
      }
    }

    return await pickPreviewUrl(deployments, homepage, input.lookup, input.scope);
  } catch {
    return null;
  }
}
