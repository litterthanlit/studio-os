import { NextRequest, NextResponse } from "next/server";
import { analyzeRepoFiles } from "@/lib/repo/analyze-repo";
import {
  fetchGitHubRepoFiles,
  fetchGitHubRepoFilesWithToken,
  getGithubAuthMode,
  getUserGithubOAuthTokenFromConvex,
  listUserGithubInstallationsFromConvex,
  parsePublicGithubRepo,
} from "@/lib/repo/github-app";
import {
  isBlockedSecretPath,
  REPO_MAX_FILE_BYTES,
  REPO_MAX_FILES,
  REPO_MAX_TOTAL_BYTES,
  sanitizeRelativeRepoPath,
} from "@/lib/repo/repo-file-filter";
import type { RepoFileInput } from "@/lib/repo/repo-types";
import { readGuardedJson } from "@/lib/security/api-guard";

export const dynamic = "force-dynamic";

type AnalyzeGithubBody = {
  mode: "github";
  installationId?: number;
  fullName: string;
  githubRepoId?: number;
  branch?: string;
  rootPath?: string;
};

type AnalyzePublicGithubBody = {
  mode: "github-public";
  repo: string;
  branch?: string;
  rootPath?: string;
};

type AnalyzeFolderBody = {
  mode: "folder";
  folderName: string;
  rootPath?: string;
  files: Array<{ path: string; content: string }>;
  allPaths?: string[];
};

type AnalyzeRepoBody = AnalyzeGithubBody | AnalyzePublicGithubBody | AnalyzeFolderBody;

function mapGithubFetchErrorStatus(message: string): number {
  if (message.startsWith("INVALID_")) return 400;
  if (message.startsWith("GITHUB_RATE_LIMITED") || message.includes(":429")) return 429;
  if (message.includes(":404")) return 404;
  return 502;
}

function formatGithubFetchErrorMessage(message: string, isPublic: boolean): string {
  if (message.startsWith("GITHUB_RATE_LIMITED") || message.includes(":429")) {
    return isPublic
      ? "GitHub API rate limit reached for unauthenticated public imports. Connect GitHub or use Upload Folder instead."
      : "GitHub API rate limit reached. Please retry in a moment or use Upload Folder instead.";
  }
  if (message.startsWith("GITHUB_FILES_FETCH_INCOMPLETE")) {
    return isPublic
      ? "Could not read repository files from GitHub. Retry, connect GitHub, or use Upload Folder."
      : "Could not read repository files from GitHub. Please retry or use Upload Folder.";
  }
  return message;
}

export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<AnalyzeRepoBody>(req, {
    requireAuth: true,
    maxBytes: REPO_MAX_TOTAL_BYTES,
    rateLimit: {
      namespace: "analyze-repo",
      limit: 30,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) return guarded.response;

  const body = guarded.body;
  if (
    !body ||
    typeof body !== "object" ||
    (body.mode !== "github" && body.mode !== "github-public" && body.mode !== "folder")
  ) {
    return NextResponse.json({ error: "Invalid analysis mode" }, { status: 400 });
  }

  if (body.mode === "github-public") {
    const fullName = parsePublicGithubRepo(typeof body.repo === "string" ? body.repo : "");
    if (!fullName) {
      return NextResponse.json(
        { error: "Enter a valid public GitHub repository (owner/repo or https://github.com/owner/repo)." },
        { status: 400 },
      );
    }

    const rootPath = typeof body.rootPath === "string" ? body.rootPath : undefined;
    const branch = typeof body.branch === "string" ? body.branch : undefined;

    try {
      const fetched = await fetchGitHubRepoFilesWithToken({
        token: null,
        fullName,
        branch,
        rootPath,
      });

      const analysis = analyzeRepoFiles({
        source: "github",
        fullName,
        defaultBranch: fetched.defaultBranch,
        rootPath,
        ref: fetched.resolvedRef,
        files: fetched.files,
        allPaths: fetched.allPaths,
      });

      return NextResponse.json({ analysis });
    } catch (error) {
      const rawMessage =
        error instanceof Error ? error.message : "Failed to analyze public GitHub repository";
      return NextResponse.json(
        { error: formatGithubFetchErrorMessage(rawMessage, true) },
        { status: mapGithubFetchErrorStatus(rawMessage) },
      );
    }
  }

  if (body.mode === "github") {
    const authMode = getGithubAuthMode();
    if (authMode === "none") {
      return NextResponse.json(
        { error: "GitHub OAuth is not configured on this deployment." },
        { status: 501 },
      );
    }

    if (typeof body.fullName !== "string" || !body.fullName.trim()) {
      return NextResponse.json({ error: "fullName is required" }, { status: 400 });
    }

    const rootPath = typeof body.rootPath === "string" ? body.rootPath : undefined;
    const branch = typeof body.branch === "string" ? body.branch : undefined;

    if (authMode === "github-oauth") {
      if (body.installationId !== undefined && body.installationId !== 0) {
        return NextResponse.json(
          { error: "Invalid installationId for GitHub OAuth mode" },
          { status: 400 },
        );
      }

      try {
        const { token } = await getUserGithubOAuthTokenFromConvex(req, guarded.userId);
        if (!token) {
          return NextResponse.json(
            { error: "GitHub is not connected for current user" },
            { status: 401 },
          );
        }

        const fetched = await fetchGitHubRepoFilesWithToken({
          token,
          fullName: body.fullName,
          branch,
          rootPath,
        });

        const analysis = analyzeRepoFiles({
          source: "github",
          fullName: body.fullName.trim(),
          githubRepoId: typeof body.githubRepoId === "number" ? body.githubRepoId : undefined,
          defaultBranch: fetched.defaultBranch,
          rootPath,
          ref: fetched.resolvedRef,
          files: fetched.files,
          allPaths: fetched.allPaths,
        });

        return NextResponse.json({ analysis });
      } catch (error) {
        const rawMessage =
          error instanceof Error ? error.message : "Failed to analyze GitHub repository";
        return NextResponse.json(
          { error: formatGithubFetchErrorMessage(rawMessage, false) },
          { status: mapGithubFetchErrorStatus(rawMessage) },
        );
      }
    }

    if (
      typeof body.installationId !== "number" ||
      !Number.isInteger(body.installationId) ||
      body.installationId <= 0
    ) {
      return NextResponse.json(
        { error: "installationId and fullName are required" },
        { status: 400 },
      );
    }

    try {
      const installations = await listUserGithubInstallationsFromConvex(req, guarded.userId);
      const owned = installations.find((inst) => inst.installationId === body.installationId);
      if (!owned) {
        return NextResponse.json(
          { error: "GitHub installation not found for current user" },
          { status: 403 },
        );
      }
      if (owned.suspendedAt) {
        return NextResponse.json(
          { error: "GitHub installation is suspended" },
          { status: 403 },
        );
      }

      const fetched = await fetchGitHubRepoFiles({
        installationId: body.installationId,
        fullName: body.fullName,
        branch,
        rootPath,
      });

      const analysis = analyzeRepoFiles({
        source: "github",
        fullName: body.fullName.trim(),
        githubRepoId: typeof body.githubRepoId === "number" ? body.githubRepoId : undefined,
        installationId: body.installationId,
        defaultBranch: fetched.defaultBranch,
        rootPath,
        ref: fetched.resolvedRef,
        files: fetched.files,
        allPaths: fetched.allPaths,
      });

      return NextResponse.json({ analysis });
    } catch (error) {
      const rawMessage =
        error instanceof Error ? error.message : "Failed to analyze GitHub repository";
      return NextResponse.json(
        { error: formatGithubFetchErrorMessage(rawMessage, false) },
        { status: mapGithubFetchErrorStatus(rawMessage) },
      );
    }
  }

  // mode === "folder"
  if (typeof body.folderName !== "string" || !body.folderName.trim()) {
    return NextResponse.json({ error: "folderName is required" }, { status: 400 });
  }
  if (!Array.isArray(body.files) || body.files.length === 0) {
    return NextResponse.json({ error: "files array is required" }, { status: 400 });
  }

  const safeFiles: RepoFileInput[] = [];
  let totalBytes = 0;
  for (const entry of body.files) {
    if (safeFiles.length >= REPO_MAX_FILES) break;
    if (!entry || typeof entry.path !== "string" || typeof entry.content !== "string") continue;
    const cleanPath = sanitizeRelativeRepoPath(entry.path);
    if (!cleanPath || isBlockedSecretPath(cleanPath)) continue;
    const byteLen = Buffer.byteLength(entry.content, "utf8");
    if (byteLen > REPO_MAX_FILE_BYTES) continue;
    if (totalBytes + byteLen > REPO_MAX_TOTAL_BYTES) break;
    totalBytes += byteLen;
    safeFiles.push({ path: cleanPath, content: entry.content });
  }

  if (safeFiles.length === 0) {
    return NextResponse.json(
      { error: "No valid non-secret repository files were provided" },
      { status: 400 },
    );
  }

  const safeAllPaths = Array.isArray(body.allPaths)
    ? body.allPaths
        .filter((p): p is string => typeof p === "string")
        .map((p) => sanitizeRelativeRepoPath(p))
        .filter((p): p is string => p !== null && !isBlockedSecretPath(p))
        .slice(0, 5000)
    : undefined;

  try {
    const analysis = analyzeRepoFiles({
      source: "folder-upload",
      fullName: body.folderName.trim().slice(0, 120),
      rootPath: typeof body.rootPath === "string" ? body.rootPath : undefined,
      files: safeFiles,
      allPaths: safeAllPaths,
    });
    return NextResponse.json({ analysis });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to analyze folder";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
