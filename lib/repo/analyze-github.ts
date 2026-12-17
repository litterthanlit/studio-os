// lib/repo/analyze-github.ts
// Server-only: read a GitHub repo, analyze it and find its deployed site, for analyze-repo.

import { analyzeRepoFiles } from "@/lib/repo/analyze-repo";
import { fetchGitHubRepoFilesWithToken, mintReadOnlyInstallationToken } from "@/lib/repo/github-app";
import {
  fetchRepoPreviewUrl,
  pickPreviewUrl,
  resolveAccessiblePreviewUrl,
  type MonorepoPreviewScope,
} from "@/lib/repo/preview-url";
import { hasRootWebAppMarker, inferVercelAppRoot, listAppRoots } from "@/lib/repo/repo-picker";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";

export type GithubAnalyzeResult = {
  /** App roots in the whole tree. */
  appRoots: string[];
  /** Null when the tree holds several apps and no rootPath was given: the client asks "Which app?". */
  analysis: RepoAnalysisResult | null;
  previewUrl: string | null;
  /** True when GitHub truncated the recursive git tree (>100k entries or >7MB). */
  treeTruncated?: boolean;
  /** Non-fatal warnings from repository tree discovery. */
  warnings?: string[];
};

const TRUNCATED_TREE_WARNING =
  "GitHub truncated this repository's file tree because it exceeds GitHub's recursive tree limit. Some routes or components may be omitted; specify a subfolder (rootPath) for complete results.";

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
  const cacheScope = installation ? `inst:${installation.installationId}` : "public";

  let cachedRootPackageJson: string | null | undefined;
  let resolvedAppRoots: string[] | null = null;

  const resolveAppRoots = async (
    paths: string[],
    readBlob: (path: string) => Promise<string | null>,
  ): Promise<string[]> => {
    const initial = listAppRoots(paths);
    const hasNestedRoot = initial.some((root) => root !== "");
    if (
      hasNestedRoot &&
      !hasRootWebAppMarker(paths) &&
      paths.includes("package.json")
    ) {
      if (cachedRootPackageJson === undefined) {
        cachedRootPackageJson = await readBlob("package.json");
      }
      resolvedAppRoots = listAppRoots(paths, { rootPackageJson: cachedRootPackageJson });
      return resolvedAppRoots;
    }
    resolvedAppRoots = initial;
    return initial;
  };

  const fetched = await fetchGitHubRepoFilesWithToken({
    token,
    fullName,
    branch,
    rootPath,
    cacheScope,
    stopAfterTree:
      rootPath === undefined
        ? async (paths, readBlob) => (await resolveAppRoots(paths, readBlob)).length > 1
        : undefined,
    resolveRootPath:
      rootPath === undefined
        ? async (paths, readBlob) => {
            const roots = resolvedAppRoots ?? (await resolveAppRoots(paths, readBlob));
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

  const effectiveRootPath =
    fetched.resolvedRootPath || (rootPath === "" ? "" : undefined);
  const truncationFields = fetched.truncated
    ? {
        treeTruncated: true as const,
        warnings: [
          effectiveRootPath
            ? `GitHub truncated the file tree for "${effectiveRootPath}" because it exceeds GitHub's recursive tree limit. Some routes or components may be omitted.`
            : TRUNCATED_TREE_WARNING,
        ],
      }
    : {};
  const rootPkgContent =
    cachedRootPackageJson ?? fetched.files.find((f) => f.path === "package.json")?.content ?? null;
  const appRoots =
    resolvedAppRoots ?? listAppRoots(fetched.allPaths, { rootPackageJson: rootPkgContent });
  if (fetched.stoppedAfterTree) {
    return { appRoots, analysis: null, previewUrl: null, ...truncationFields };
  }

  const requestedBranch = branch?.trim() || undefined;
  const analysis = analyzeRepoFiles({
    source: "github",
    fullName,
    githubRepoId: installation?.githubRepoId,
    installationId: installation?.installationId,
    defaultBranch: requestedBranch ?? fetched.defaultBranch,
    rootPath: effectiveRootPath,
    ref: fetched.resolvedRef,
    files: fetched.files,
    allPaths: fetched.allPaths,
  });
  const scope: MonorepoPreviewScope | undefined =
    appRoots.length > 1 ? { rootPath: rootPath ?? "", appRoots } : undefined;
  const rawPreviewUrl = await (installation
    ? installedPreviewUrl(installation.installationId, fullName, fetched.homepage, scope)
    : fetchRepoPreviewUrl({ fullName, token: null, homepage: fetched.homepage, scope })
  ).catch(() => null);
  const previewUrl = await resolveAccessiblePreviewUrl({
    primaryUrl: rawPreviewUrl,
    fallbackHomepage: fetched.homepage,
    scope,
  }).catch(() => rawPreviewUrl);
  return { appRoots, analysis, previewUrl, ...truncationFields };
}
