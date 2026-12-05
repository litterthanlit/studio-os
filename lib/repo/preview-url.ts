// lib/repo/preview-url.ts
// Server-only: find a repo's live site from GitHub deployments (e.g. Vercel's).

import { isPublicHttpsUrl, type AddressLookup } from "@/lib/security/public-address";

const GITHUB_API_BASE = "https://api.github.com";

export type GithubDeploymentWithStatus = {
  environment: string;
  createdAt: string;
  state: string | null;
  environmentUrl: string | null;
};

function newestSuccess(deployments: GithubDeploymentWithStatus[], environment: string): GithubDeploymentWithStatus[] {
  return deployments
    .filter((d) => d.environment.toLowerCase() === environment && d.state === "success" && d.environmentUrl)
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

/** Best-effort: any non-2xx or network failure (e.g. a 403 from an install without the deployments permission) gives null. */
export async function fetchRepoPreviewUrl(input: {
  fullName: string;
  token: string | null;
  fetchImpl?: typeof fetch;
  lookup?: AddressLookup;
}): Promise<string | null> {
  const doFetch = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
  };
  const base = `${GITHUB_API_BASE}/repos/${input.fullName}`;
  const get = async (url: string): Promise<unknown> => {
    const res = await doFetch(url, { headers, cache: "no-store" });
    if (!res.ok) throw new Error(`GITHUB_${res.status}`);
    return res.json();
  };

  try {
    const [repo, list] = await Promise.all([get(base), get(`${base}/deployments?per_page=10`)]);
    const homepage = typeof (repo as { homepage?: unknown })?.homepage === "string" ? (repo as { homepage: string }).homepage.trim() || null : null;
    const raw = Array.isArray(list) ? (list as { id?: number; environment?: string; created_at?: string }[]) : [];
    const deployments = await Promise.all(
      raw.map(async (dep): Promise<GithubDeploymentWithStatus> => {
        const statuses = await get(`${base}/deployments/${dep.id}/statuses?per_page=1`);
        const latest = Array.isArray(statuses) ? (statuses[0] as { state?: string; environment_url?: string } | undefined) : undefined;
        return {
          environment: dep.environment ?? "",
          createdAt: dep.created_at ?? "",
          state: latest?.state ?? null,
          environmentUrl: latest?.environment_url || null,
        };
      }),
    );
    return await pickPreviewUrl(deployments, homepage, input.lookup);
  } catch {
    return null;
  }
}
