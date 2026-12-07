// lib/repo/analyze-github.ts
// Server-only: read a GitHub repo, analyze it and find its deployed site, for analyze-repo.

import { analyzeRepoFiles } from "@/lib/repo/analyze-repo";
import { fetchGitHubRepoFilesWithToken, mintReadOnlyInstallationToken } from "@/lib/repo/github-app";
import { fetchRepoPreviewUrl, pickPreviewUrl, type MonorepoPreviewScope } from "@/lib/repo/preview-url";
import { inferVercelAppRoot, listAppRoots } from "@/lib/repo/repo-picker";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";

export type GithubAnalyzeResult = {
  /** App roots in the whole tree. */
  appRoots: string[];
  /** Null when the tree holds several apps and no rootPath was given: the client asks "Which app?". */
  analysis: RepoAnalysisResult | null;
  previewUrl: string | null;
};

/** Scopes of the token used only for the deployed-site lookup. */
export const PREVIEW_LOOKUP_PERMISSIONS = { metadata: "read", deployments: "read" } as const;

/**
 * Installed repos read files with a contents token and look up deployments with a second token
 * minted for `deployments: read` only. An installation that predates that permission (mint 422)
 * or any other mint failure falls back to the repo homepage already read (still public https only,
 * no extra GitHub call); it never fails the analysis.
 */
async function installedPreviewUrl(
  installationId: number,
  fullName: string,
  homepage: string | null,
  scope?: MonorepoPreviewScope,
): Promise<string | null> {
  let token: string;
  try {
    ({ token } = await mintReadOnlyInstallationToken(installationId, { ...PREVIEW_LOOKUP_PERMISSIONS }));
  } catch {
    return pickPreviewUrl([], homepage, undefined, scope);
  }
  return fetchRepoPreviewUrl({ fullName, token, homepage, scope });
}

/**
 * Tree, then (unless the tree holds several apps and no `rootPath` was chosen) files, analysis
 * and the deployed-site lookup, in that order: the lookup runs only after the files are read, so
 * it can never use up the GitHub budget the analysis needs. `rootPath: ""` is the repo root, chosen.
 * Throws the github-app fetch errors (`GITHUB_…:<status>`) for the route to map.
 */
export async function analyzeGithubRepo(input: {
  fullName: string;
  branch?: string;
  rootPath?: string;
  installation?: { installationId: number; githubRepoId?: number };
}): Promise<GithubAnalyzeResult> {
  const { fullName, branch, rootPath, installation } = input;
  const token = installation ? (await mintReadOnlyInstallationToken(installation.installationId)).token : null;
  const fetched = await fetchGitHubRepoFilesWithToken({
    token,
    fullName,
    branch,
    rootPath,
    stopAfterTree: (paths) => rootPath === undefined && listAppRoots(paths).length > 1,
    resolveRootPath:
      rootPath === undefined
        ? async (paths, readBlob) => {
            const roots = listAppRoots(paths);
            if (roots.length === 1 && roots[0]) return roots[0];
            if (roots.length === 0 && paths.includes("vercel.json")) {
              const vercelJson = await readBlob("vercel.json");
              if (vercelJson) {
                const inferred = inferVercelAppRoot(vercelJson, paths);
                if (inferred) return inferred;
              }
            }
            return undefined;
          }
        : undefined,
  });
  const appRoots = listAppRoots(fetched.allPaths);
  if (fetched.stoppedAfterTree) return { appRoots, analysis: null, previewUrl: null };

  const effectiveRootPath =
    fetched.resolvedRootPath || (rootPath === "" ? "" : undefined);
  const analysis = analyzeRepoFiles({
    source: "github",
    fullName,
    githubRepoId: installation?.githubRepoId,
    installationId: installation?.installationId,
    defaultBranch: fetched.defaultBranch,
    rootPath: effectiveRootPath,
    ref: fetched.resolvedRef,
    files: fetched.files,
    allPaths: fetched.allPaths,
  });
  const scope: MonorepoPreviewScope | undefined =
    appRoots.length > 1 ? { rootPath: rootPath ?? "", appRoots } : undefined;
  const previewUrl = await (installation
    ? installedPreviewUrl(installation.installationId, fullName, fetched.homepage, scope)
    : fetchRepoPreviewUrl({ fullName, token: null, homepage: fetched.homepage, scope })
  ).catch(() => null);
  return { appRoots, analysis, previewUrl };
}
