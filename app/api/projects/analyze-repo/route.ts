import { NextRequest, NextResponse } from "next/server";
import { analyzeRepoFiles } from "@/lib/repo/analyze-repo";
import {
  fetchGitHubRepoFiles,
  isGithubAppConfigured,
  listUserGithubInstallationsFromConvex,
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
  installationId: number;
  fullName: string;
  githubRepoId?: number;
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

type AnalyzeRepoBody = AnalyzeGithubBody | AnalyzeFolderBody;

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
  if (!body || typeof body !== "object" || (body.mode !== "github" && body.mode !== "folder")) {
    return NextResponse.json({ error: "Invalid analysis mode" }, { status: 400 });
  }

  if (body.mode === "github") {
    if (!isGithubAppConfigured()) {
      return NextResponse.json(
        { error: "GitHub App is not configured on this deployment." },
        { status: 501 },
      );
    }

    if (
      typeof body.installationId !== "number" ||
      !Number.isInteger(body.installationId) ||
      body.installationId <= 0 ||
      typeof body.fullName !== "string" ||
      !body.fullName.trim()
    ) {
      return NextResponse.json(
        { error: "installationId and fullName are required" },
        { status: 400 },
      );
    }

    const rootPath = typeof body.rootPath === "string" ? body.rootPath : undefined;
    const branch = typeof body.branch === "string" ? body.branch : undefined;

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
      const message = error instanceof Error ? error.message : "Failed to analyze GitHub repository";
      const status =
        message.startsWith("INVALID_") ? 400 : message.includes(":404:") ? 404 : 502;
      return NextResponse.json({ error: message }, { status });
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
