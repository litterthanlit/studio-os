// lib/repo/preview-url.ts
// Server-only: find a repo's live site from GitHub deployments (e.g. Vercel's).

import { fetchPublicResource, type PublicTransport } from "@/lib/render/public-fetch";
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

function stripEnvironmentPrefix(environment: string): string {
  return environment.trim().replace(/^(?:production|preview)\s*(?:[–—-]\s*)?/i, "");
}

const SCOPED_PREVIEW_ENV_RE = /^preview(\s*(?:[–—-]\s*|\s+))(.+)$/i;
const MAX_SCOPED_PRODUCTION_ENVS = 6;

function extractScopedPreviewProject(
  environment: string,
): { project: string; separator: string } | null {
  const match = environment.trim().match(SCOPED_PREVIEW_ENV_RE);
  if (!match) return null;
  const separator = match[1]!;
  const project = match[2]!.trim();
  if (!project) return null;
  return { project, separator };
}

function monorepoMatch(
  environment: string,
  environmentUrl: string | null,
  scope: MonorepoPreviewScope | undefined,
): "target" | "neutral" | "sibling" {
  if (!scope || scope.appRoots.length <= 1) return "target";
  const chosenRoot = normalizeRoot(scope.rootPath);
  const targetSlug = appSlugFromRoot(chosenRoot);
  const siblingSlugs = scope.appRoots
    .map(appSlugFromRoot)
    .filter((slug) => slug.length > 0 && slug !== targetSlug);

  // Strip the leading "Production" / "Preview" prefix so we inspect the project-specific suffix.
  const envSuffix = stripEnvironmentPrefix(environment);
  const host = urlHostText(environmentUrl);
  const matchesSibling = siblingSlugs.some(
    (sib) => textMatchesSlug(envSuffix, sib) || textMatchesSlug(host, sib),
  );
  if (matchesSibling) return "sibling";
  if (!targetSlug) return envSuffix.length === 0 ? "target" : "neutral";
  if (textMatchesSlug(envSuffix, targetSlug) || textMatchesSlug(host, targetSlug)) return "target";
  return "neutral";
}

function deploymentMonorepoMatch(
  deployment: GithubDeploymentWithStatus,
  scope: MonorepoPreviewScope | undefined,
): "target" | "neutral" | "sibling" {
  return monorepoMatch(deployment.environment, deployment.environmentUrl, scope);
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

// A Vercel project may drop the folder's "-web" suffix on its public alias.
// Only infer that exact hostname for a unique app, never a partial match or
// a name already claimed by another folder. Deployment matching stays strict.
function homepageMatch(homepage: string, scope: MonorepoPreviewScope): "target" | "sibling" | "neutral" {
  const host = urlHostText(homepage);
  const target = normalizeRoot(scope.rootPath);
  const slug = appSlugFromRoot(target);
  const siblings = scope.appRoots.filter((root) => normalizeRoot(root) !== target).map(appSlugFromRoot);
  if (textMatchesSlug(host, slug)) return "target";
  if (siblings.some((other) => textMatchesSlug(host, other))) return "sibling";

  const isWebAlias = (name: string) =>
    name.endsWith("-web") && host === `${name.slice(0, -4)}.vercel.app`;
  if (siblings.some(isWebAlias)) return "sibling";
  return isWebAlias(slug) ? "target" : "neutral";
}

function selectPreviewCandidateUrls(
  deployments: GithubDeploymentWithStatus[],
  homepage: string | null,
  scope?: MonorepoPreviewScope,
): string[] {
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
    const match = isSubfolderInMonorepo ? homepageMatch(homepage, scope!) : "target";
    if (match === "target" || (match === "neutral" && !hasSiblingDeployment)) {
      candidates.push(homepage);
    }
  }
  return candidates;
}

/** Newest successful Production deploy, then newest successful Preview, then the repo homepage. Public https only. */
export async function pickPreviewUrl(
  deployments: GithubDeploymentWithStatus[],
  homepage: string | null,
  lookup?: AddressLookup,
  scope?: MonorepoPreviewScope,
): Promise<string | null> {
  for (const url of selectPreviewCandidateUrls(deployments, homepage, scope)) {
    if (await isPublicHttpsUrl(url, lookup)) return url;
  }
  return null;
}

/**
 * Best-effort: any non-2xx or network failure (e.g. a 403 from a token without the deployments
 * permission) gives null. `homepage`, when given, is the repo record's homepage the caller already
 * read, so the repo is not fetched again. Queries unfiltered page 1 first so exact `Production`
 * and scoped `Production – <app>` deployments are compared together by timestamp without letting
 * an older `Production` beat a newer scoped deploy, then falls back to `environment=Production`
 * (plus scoped `Production – <slug>` / `Production - <slug>` when a subfolder app slug is known,
 * merged and sorted newest-first) and `environment=production` when PR Previews push Production
 * off page 1. Statuses are resolved lazily newest-first, stopping at the first usable target
 * Production deploy; isolated transient status errors (5xx/network) skip only that deployment
 * while 401/403/429 short-circuit. On monorepo subfolders, unresolved page-1 Preview deployments
 * are checked for sibling hostname evidence before accepting an unscoped neutral Production URL.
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
  const perPage = input.token ? 10 : 5;
  const publicUrlCache = new Map<string, Promise<boolean>>();
  const checkPublicHttpsUrl = (url: string): Promise<boolean> => {
    let cached = publicUrlCache.get(url);
    if (!cached) {
      cached = isPublicHttpsUrl(url, input.lookup);
      publicUrlCache.set(url, cached);
    }
    return cached;
  };

  // Auth/permission/rate-limit errors apply across the whole repo lookup and short-circuit immediately.
  const isFatalHttpStatus = (status: number): boolean =>
    status === 401 || status === 403 || status === 429;

  type RawDeployment = { id?: number; environment?: string; created_at?: string };
  type ListOutcome = { items: RawDeployment[]; fatal: boolean; ok: boolean };
  const listDeployments = async (query: string): Promise<ListOutcome> => {
    let res: Response;
    try {
      res = await doFetch(`${base}/deployments?${query}`, { headers, cache: "no-store" });
    } catch {
      return { items: [], fatal: false, ok: false };
    }
    if (!res.ok) {
      return {
        items: [],
        fatal: isFatalHttpStatus(res.status),
        ok: false,
      };
    }
    try {
      const data = await res.json();
      return Array.isArray(data)
        ? { items: data as RawDeployment[], fatal: false, ok: true }
        : { items: [], fatal: false, ok: false };
    } catch {
      return { items: [], fatal: false, ok: false };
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
        // Isolated network failure only skips this deployment; continue checking remaining candidates.
      }
      if (res) {
        if (!res.ok) {
          if (isFatalHttpStatus(res.status)) {
            statusFatal = true;
          }
          // Transient 5xx or 404 only skips this deployment so older successful deployments still win.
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

    const isMonorepo = Boolean(input.scope && input.scope.appRoots.length > 1);
    const isMonorepoSubfolder = Boolean(isMonorepo && normalizeRoot(input.scope!.rootPath));
    const targetSlug = input.scope?.rootPath ? appSlugFromRoot(input.scope.rootPath) : "";
    const seenIds = new Set<number>();
    const deployments: GithubDeploymentWithStatus[] = [];
    const previewCandidates: Array<RawDeployment & { id: number }> = [];
    const seenPreviewIds = new Set<number>();
    let sawScopedDeployment = false;

    const resolveEnvironmentBatch = async (
      raw: RawDeployment[],
      environment: "production" | "preview",
      requireTargetMatchForEarlyStop: boolean,
    ): Promise<string | null> => {
      if (
        isMonorepo &&
        raw.some((dep) => {
          const env = dep.environment ?? "";
          return (
            (matchesEnvironment(env, "production") || matchesEnvironment(env, "preview")) &&
            stripEnvironmentPrefix(env).length > 0
          );
        })
      ) {
        sawScopedDeployment = true;
      }

      const candidates: Array<RawDeployment & { id: number }> = [];
      for (const dep of raw) {
        const env = dep.environment ?? "";
        if (!matchesEnvironment(env, environment)) {
          if (
            environment === "production" &&
            matchesEnvironment(env, "preview") &&
            Number.isInteger(dep.id) &&
            !seenPreviewIds.has(dep.id!)
          ) {
            seenPreviewIds.add(dep.id!);
            if (monorepoMatch(env, null, input.scope) === "sibling") {
              deployments.push({
                environment: env,
                createdAt: dep.created_at ?? "",
                state: null,
                environmentUrl: null,
              });
            } else {
              previewCandidates.push(dep as RawDeployment & { id: number });
            }
          }
          continue;
        }
        if (!Number.isInteger(dep.id) || seenIds.has(dep.id!)) continue;
        seenIds.add(dep.id!);
        if (monorepoMatch(env, null, input.scope) === "sibling") {
          // Record sibling presence for monorepo scoping without burning a status call.
          deployments.push({
            environment: env,
            createdAt: dep.created_at ?? "",
            state: null,
            environmentUrl: null,
          });
          continue;
        }
        candidates.push(dep as RawDeployment & { id: number });
      }

      // Always resolve newest candidates first so a newer scoped deploy ("Production – <app>")
      // is checked before an older exact "Production" deploy and vice versa.
      candidates.sort((a, b) => parseTimestamp(b.created_at ?? "") - parseTimestamp(a.created_at ?? ""));

      const requireTarget = isMonorepo && (requireTargetMatchForEarlyStop || sawScopedDeployment);
      for (const dep of candidates) {
        if (statusFatal) break;
        const d = await withStatus(dep);
        deployments.push(d);
        if (statusFatal) break;
        const match = monorepoMatch(d.environment, d.environmentUrl, input.scope);
        const acceptable = requireTarget ? match === "target" : match !== "sibling";
        if (
          d.state === "success" &&
          d.environmentUrl &&
          acceptable &&
          (await checkPublicHttpsUrl(d.environmentUrl))
        ) {
          return d.environmentUrl;
        }
      }
      return null;
    };

    // 1. Inspect unfiltered page 1 first so exact "Production" and scoped "Production – <app>"
    //    deployments are compared together by timestamp before any Production URL is returned.
    const unfiltered = await listDeployments(`per_page=${perPage}`);
    let fatal = unfiltered.fatal;
    if (unfiltered.items.length > 0) {
      const prodUrl = await resolveEnvironmentBatch(unfiltered.items, "production", isMonorepoSubfolder);
      if (prodUrl) return prodUrl;
    }

    // If unfiltered page 1 succeeded with fewer than `perPage` items, every deployment in the repo
    // has already been seen, so environment-filtered fallbacks cannot uncover anything newer or missed.
    const unfilteredExhausted = unfiltered.ok && unfiltered.items.length < perPage;
    // In a monorepo subfolder (or when unfiltered page 1 failed transiently), require an explicit
    // target match to early-stop so neutral deploys do not preempt older hostname-matched targets/siblings.
    const requireTargetOnFiltered = isMonorepoSubfolder || !unfiltered.ok;

    // 2. When PR Previews push Production off page 1 (or unfiltered failed transiently),
    //    query ?environment=Production explicitly. Also derive scoped Production project names
    //    from target-matching Preview deployments seen on page 1 (e.g. "Preview – ai-sdk-docs"
    //    when rootPath is "apps/docs") plus `targetSlug`, capped to avoid API spam, and merge all
    //    fallback candidates newest-first before resolving statuses so a newer scoped deploy
    //    always beats an older exact "Production" or stale slug-named deploy.
    let sawLowercaseProduction = false;
    if (!fatal && !statusFatal && !unfilteredExhausted) {
      const prod = await listDeployments(`environment=Production&per_page=${perPage}`);
      fatal = prod.fatal;
      sawLowercaseProduction = prod.items.some(
        (dep) => (dep.environment ?? "").trim() === "production",
      );
      const fallbackProdItems: RawDeployment[] = [...prod.items];
      const scopedEnvs: Array<{ project: string; envName: string }> = [];
      const seenScopedEnvKeys = new Set<string>();
      const observedPreviewProjects = new Set<string>();
      const addScopedEnv = (project: string, separator: string) => {
        const projectKey = project.toLowerCase();
        const envName = `Production${separator}${project}`;
        const envKey = envName.toLowerCase();
        if (!projectKey || seenScopedEnvKeys.has(envKey) || scopedEnvs.length >= MAX_SCOPED_PRODUCTION_ENVS) {
          return;
        }
        seenScopedEnvKeys.add(envKey);
        scopedEnvs.push({ project, envName });
      };

      // Prioritize exact scoped environment names from target-matching page-1 Preview deployments (newest first),
      // preserving distinct observed spellings (e.g. "Production – ai-sdk-docs" and "Production - ai-sdk-docs")
      // so both are queried and compared by deployment timestamp.
      const sortedUnfiltered = [...unfiltered.items].sort(
        (a, b) => parseTimestamp(b.created_at ?? "") - parseTimestamp(a.created_at ?? ""),
      );
      for (const dep of sortedUnfiltered) {
        const env = dep.environment ?? "";
        if (!matchesEnvironment(env, "preview")) continue;
        if (monorepoMatch(env, null, input.scope) !== "target") continue;
        const extracted = extractScopedPreviewProject(env);
        if (extracted) {
          observedPreviewProjects.add(extracted.project.toLowerCase());
          addScopedEnv(extracted.project, extracted.separator);
        }
      }
      if (targetSlug && !observedPreviewProjects.has(targetSlug.toLowerCase())) {
        addScopedEnv(targetSlug, " – ");
      }

      const queriedScopedEnvKeys = new Set<string>();
      for (const { project, envName } of scopedEnvs) {
        if (fatal) break;
        const primaryKey = envName.toLowerCase();
        if (queriedScopedEnvKeys.has(primaryKey)) continue;
        queriedScopedEnvKeys.add(primaryKey);
        const primaryScoped = await listDeployments(
          `environment=${encodeURIComponent(envName)}&per_page=${perPage}`,
        );
        fatal = primaryScoped.fatal;
        fallbackProdItems.push(...primaryScoped.items);
        if (!fatal && primaryScoped.items.length === 0) {
          const alternateEnv =
            envName === `Production – ${project}`
              ? `Production - ${project}`
              : `Production – ${project}`;
          const altKey = alternateEnv.toLowerCase();
          if (!seenScopedEnvKeys.has(altKey) && !queriedScopedEnvKeys.has(altKey)) {
            queriedScopedEnvKeys.add(altKey);
            const altScoped = await listDeployments(
              `environment=${encodeURIComponent(alternateEnv)}&per_page=${perPage}`,
            );
            fatal = altScoped.fatal;
            fallbackProdItems.push(...altScoped.items);
          }
        }
      }
      if (!fatal && fallbackProdItems.length > 0) {
        const prodUrl = await resolveEnvironmentBatch(
          fallbackProdItems,
          "production",
          requireTargetOnFiltered,
        );
        if (prodUrl) return prodUrl;
      }
    }

    // 3. Fallback to lowercase "production" unless step 2 already returned lowercase deployments
    //    via case-insensitive matching.
    if (!fatal && !statusFatal && !unfilteredExhausted && !sawLowercaseProduction) {
      const lowerProd = await listDeployments(`environment=production&per_page=${perPage}`);
      fatal = lowerProd.fatal;
      if (lowerProd.items.length > 0) {
        const prodUrl = await resolveEnvironmentBatch(lowerProd.items, "production", requireTargetOnFiltered);
        if (prodUrl) return prodUrl;
      }
    }

    // 4. Prefer a usable neutral Production deploy before spending status calls on Preview
    //    deployments. On a monorepo subfolder, if Production only yielded neutral matches (no
    //    confirmed target and no sibling yet), inspect unresolved page-1 Preview deployments for
    //    sibling hostname evidence BEFORE accepting the neutral Production URL.
    let productionMatches = newestSuccess(deployments, "production", input.scope);
    if (
      isMonorepoSubfolder &&
      productionMatches.length > 0 &&
      !productionMatches.some((d) => deploymentMonorepoMatch(d, input.scope) === "target") &&
      !fatal &&
      !statusFatal &&
      previewCandidates.length > 0
    ) {
      const pendingPreviews = previewCandidates
        .splice(0)
        .sort((a, b) => parseTimestamp(b.created_at ?? "") - parseTimestamp(a.created_at ?? ""));
      for (let i = 0; i < pendingPreviews.length; i += 1) {
        if (statusFatal) break;
        const d = await withStatus(pendingPreviews[i]!);
        deployments.push(d);
        if (statusFatal) break;
        if (deploymentMonorepoMatch(d, input.scope) === "sibling") {
          if (i + 1 < pendingPreviews.length) {
            previewCandidates.push(...pendingPreviews.slice(i + 1));
          }
          break;
        }
      }
      productionMatches = newestSuccess(deployments, "production", input.scope);
    }

    for (const d of productionMatches) {
      if (d.environmentUrl && (await checkPublicHttpsUrl(d.environmentUrl))) {
        return d.environmentUrl;
      }
    }

    // 5. No usable Production deploy found: check any Preview deployments already resolved during
    //    the monorepo sibling check (already ordered newest-first), then lazily resolve remaining
    //    Preview candidates seen on page 1.
    for (const d of newestSuccess(deployments, "preview", input.scope)) {
      if (d.environmentUrl && (await checkPublicHttpsUrl(d.environmentUrl))) {
        return d.environmentUrl;
      }
    }
    if (!fatal && !statusFatal && previewCandidates.length > 0) {
      const previewUrl = await resolveEnvironmentBatch(previewCandidates, "preview", isMonorepoSubfolder);
      if (previewUrl) return previewUrl;
    }

    // 6. Final selection (neutral Preview or repo homepage with monorepo/SSRF guards).
    for (const url of selectPreviewCandidateUrls(deployments, homepage, input.scope)) {
      if (await checkPublicHttpsUrl(url)) return url;
    }
    return null;
  } catch {
    return null;
  }
}

const PREVIEW_PROBE_TIMEOUT_MS = 2_500;
const PREVIEW_PROBE_MAX_BYTES = 128 * 1024;
const PREVIEW_PROBE_MAX_HOPS = 2;
const NON_APP_HOMEPAGE_HOSTS = new Set(["github.com", "www.github.com", "npmjs.com", "www.npmjs.com"]);
const AUTH_REDIRECT_PATH =
  /(?:^|\/)(?:sso-api|sso|login|log-in|signin|sign-in|oauth2?|auth)(?:\/|$)/i;
const SIGNUP_REDIRECT_PATH = /(?:^|\/)(?:signup|sign-up|register)(?:\/|$)/i;
const AUTH_TITLE_PATTERN = /\b(authentication required|vercel authentication|log ?in|sign ?in)\b/i;

function normalizeComparableUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return null;
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

function isAuthRedirectTarget(locationUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(locationUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;
  if (SIGNUP_REDIRECT_PATH.test(pathname)) return false;
  if (host === "accounts.google.com" || host === "login.microsoftonline.com" || host === "auth0.com" || host.endsWith(".auth0.com") || host.endsWith(".clerk.accounts.dev")) {
    return true;
  }
  if ((host === "vercel.com" || host.endsWith(".vercel.com")) && /(?:sso|login|signin)/i.test(pathname)) {
    return true;
  }
  return AUTH_REDIRECT_PATH.test(pathname);
}

function isLoginWallHtmlBody(contentType: string, body: Buffer): boolean {
  if (!/text\/html/i.test(contentType) || body.length > 48 * 1024) return false;
  const html = body.toString("utf8");
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  return AUTH_TITLE_PATTERN.test(title);
}

type PreviewProbeStatus = "accessible" | "login_wall" | "unusable";

async function probePreviewAccessibility(
  initialUrl: string,
  options: { lookup?: AddressLookup; transport?: PublicTransport; timeoutMs?: number },
): Promise<PreviewProbeStatus> {
  let currentUrl = initialUrl;
  const timeoutMs = options.timeoutMs ?? PREVIEW_PROBE_TIMEOUT_MS;
  for (let hop = 0; hop <= PREVIEW_PROBE_MAX_HOPS; hop += 1) {
    const res = await fetchPublicResource(currentUrl, {
      maxBytes: PREVIEW_PROBE_MAX_BYTES,
      timeoutMs,
      lookup: options.lookup,
      transport: options.transport,
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    });
    if (!res.ok) {
      // A >128 KiB HTTP 200 body means a real public page started streaming, not a login gate.
      return res.reason === "too-large" ? "accessible" : "unusable";
    }
    if ("location" in res) {
      if (isAuthRedirectTarget(res.location)) return "login_wall";
      if (hop === PREVIEW_PROBE_MAX_HOPS) return "unusable";
      currentUrl = res.location;
      continue;
    }
    if (res.status === 401 || res.status === 403) return "login_wall";
    if (res.status >= 200 && res.status < 300) {
      return isLoginWallHtmlBody(res.contentType, res.body) ? "login_wall" : "accessible";
    }
    return "unusable";
  }
  return "unusable";
}

function isEligibleHomepageFallback(
  primaryUrl: string,
  fallbackHomepage: string | null | undefined,
  scope?: MonorepoPreviewScope,
): string | null {
  if (!fallbackHomepage?.trim()) return null;
  const trimmed = fallbackHomepage.trim();
  const primaryNorm = normalizeComparableUrl(primaryUrl);
  const fallbackNorm = normalizeComparableUrl(trimmed);
  if (!primaryNorm || !fallbackNorm || primaryNorm === fallbackNorm) return null;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    if (NON_APP_HOMEPAGE_HOSTS.has(host)) return null;
  } catch {
    return null;
  }
  // A locked deploy alone isn't evidence that a neutral repo homepage belongs to this app.
  if (scope && scope.appRoots.length > 1 && normalizeRoot(scope.rootPath) &&
      homepageMatch(trimmed, scope) !== "target") return null;
  return trimmed;
}

/**
 * When GitHub's chosen deployment URL is locked behind a login wall (such as Vercel's default
 * Deployment Protection SSO on hashed `*-<team>.vercel.app` URLs) or unreachable, check if the
 * repository's public `homepage` URL (e.g. production domain / `.vercel.app` alias) responds
 * publicly without a login wall and prefer it instead.
 */
export async function resolveAccessiblePreviewUrl(input: {
  primaryUrl: string | null;
  fallbackHomepage: string | null | undefined;
  scope?: MonorepoPreviewScope;
  lookup?: AddressLookup;
  transport?: PublicTransport;
  timeoutMs?: number;
}): Promise<string | null> {
  if (!input.primaryUrl) return null;
  const candidateHomepage = isEligibleHomepageFallback(
    input.primaryUrl,
    input.fallbackHomepage,
    input.scope,
  );
  if (!candidateHomepage) return input.primaryUrl;
  if (!(await isPublicHttpsUrl(candidateHomepage, input.lookup))) {
    return input.primaryUrl;
  }

  const primaryStatus = await probePreviewAccessibility(input.primaryUrl, input);
  if (primaryStatus === "accessible") return input.primaryUrl;

  const fallbackStatus = await probePreviewAccessibility(candidateHomepage, input);
  return fallbackStatus === "accessible" ? candidateHomepage : input.primaryUrl;
}
