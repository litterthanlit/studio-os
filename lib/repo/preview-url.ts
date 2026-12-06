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

/** "Production", or Vercel's "Production – <project>" style names. */
function matchesEnvironment(name: string, environment: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower === environment || lower.startsWith(`${environment} `) || lower.startsWith(`${environment}–`) || lower.startsWith(`${environment}-`);
}

function newestSuccess(deployments: GithubDeploymentWithStatus[], environment: string): GithubDeploymentWithStatus[] {
  return deployments
    .filter((d) => matchesEnvironment(d.environment, environment) && d.state === "success" && d.environmentUrl)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** Newest successful Production deploy, then newest successful Preview, then the repo homepage. Public https only. */
export async function pickPreviewUrl(
  deployments: GithubDeploymentWithStatus[],
  homepage: string | null,
  lookup?: AddressLookup,
): Promise<string | null> {
  const candidates = [
    ...newestSuccess(deployments, "production"),
    ...newestSuccess(deployments, "preview"),
  ].map((d) => d.environmentUrl as string);
  if (homepage) candidates.push(homepage);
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
    let deployments: GithubDeploymentWithStatus[];
    if (frugal) {
      // GitHub lists deployments newest first.
      deployments = [];
      for (const dep of listed) {
        const d = await withStatus(dep);
        deployments.push(d);
        // Stop only at a Production success whose URL is usable; otherwise older ones still count.
        if (
          d.state === "success" &&
          d.environmentUrl &&
          matchesEnvironment(d.environment, "production") &&
          (await isPublicHttpsUrl(d.environmentUrl, input.lookup))
        ) {
          break;
        }
      }
    } else {
      deployments = await Promise.all(listed.map(withStatus));
    }
    return await pickPreviewUrl(deployments, homepage, input.lookup);
  } catch {
    return null;
  }
}
