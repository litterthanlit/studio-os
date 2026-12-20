import { NextRequest, NextResponse } from "next/server";
import type { Id } from "@/convex/_generated/dataModel";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentLoadRepoSnapshot } from "@/lib/agent/convex-agent-client";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { buildLiveComponentPreviewDocument } from "@/lib/components/live-component-preview";
import { resolveAuthorizedComponentWorkspace } from "@/lib/components/live-component-workspace";
import type { BindingScalarValue, RepoFileEntry } from "@/lib/components/live-component-types";

import { needsHostedWorkspace, prepareComponent } from "@/lib/components/sandbox/prepare";
import { previewMetadata, renderPreparedDocument } from "@/lib/components/sandbox/document";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * POST /api/agent/components/preview
 * Compiles an isolated HTML/CSS/JS live preview bundle for a real repository React component.
 * Resolves the authorized immutable checkout, package root, style entry points, and real
 * dependencies server-side; NEVER accepts client filesystem paths (`repoDir` / `nodeModulesDirs`).
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: string;
    retryPreparation?: boolean;
    repoKey?: string;
    baseSha?: string;
    files?: RepoFileEntry[];
    modulePath?: string;
    exportName?: string;
    packageRoot?: string;
    initialProps?: Record<string, BindingScalarValue>;
    initialCssVars?: Record<string, string>;
    initialReducedMotion?: boolean;
    context?: Record<string, string>;
    stylePaths?: string[];
    childrenText?: string;
    // Explicitly ignored / rejected if a client ever attempts to supply host paths
    repoDir?: unknown;
    nodeModulesDirs?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.compositionRequestBytes,
    rateLimit: {
      namespace: "agent-components-preview",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const body = guarded.body ?? {};
  if (body.repoDir !== undefined || body.nodeModulesDirs !== undefined) {
    return NextResponse.json(
      { error: "Client filesystem paths (repoDir/nodeModulesDirs) are not permitted." },
      { status: 400 },
    );
  }
  if (!body.modulePath || !body.exportName) {
    return NextResponse.json(
      { error: "modulePath and exportName are required" },
      { status: 400 },
    );
  }

  const callerFiles = Array.isArray(body.files) ? body.files : [];
  let resolvedRepoDir: string | undefined;
  let missingSnapshot = false;
  let resolvedPackageRoot = body.packageRoot;
  let resolvedNodeModulesDirs: string[] | undefined;
  let resolvedStylePaths = body.stylePaths;
  let resolvedFiles: RepoFileEntry[] = callerFiles;

  // Authorize project & resolve immutable pinned checkout on the server when projectId is present.
  const projectId =
    typeof body.projectId === "string" && body.projectId.trim()
      ? body.projectId.trim()
      : preAuth.boundProjectId ?? "";

  if (!projectId && needsHostedWorkspace()) {
    return NextResponse.json({ error: "A linked project is required." }, { status: 400 });
  }
  if (projectId) {
    const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const convexAuth = agentConvexAuthFromResult(auth);
    const snapshot = await agentLoadRepoSnapshot(
      convexAuth,
      (auth.projectId ?? projectId) as Id<"projects">,
    ).catch(() => null);
    if (needsHostedWorkspace()) {
      const prepared = await prepareComponent({
        snapshot,
        projectId: (auth.projectId ?? projectId) as Id<"projects">,
        actingUserId: auth.actingUserId,
        body,
      });
      if (prepared instanceof NextResponse) return prepared;
      const html = renderPreparedDocument(prepared, body);
      if (!html) {
        return NextResponse.json({ error: "Invalid preview settings." }, { status: 400 });
      }
      return NextResponse.json({
        ok: true, html, compiledBytes: Buffer.byteLength(html), mountedExport: prepared.exportName,
        mountedModule: prepared.modulePath, preparation: previewMetadata(prepared),
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const linkedRepo = snapshot?.linkedRepo;
    if (
      linkedRepo?.source === "github" &&
      typeof body.repoKey === "string" &&
      body.repoKey.trim() &&
      body.repoKey.trim() !== linkedRepo.fullName
    ) {
      return NextResponse.json(
        {
          ok: false,
          code: "COMPONENT_PREPARATION_BLOCKED",
          reason: "PREPARATION_LINK_CHANGED",
          error: "The linked repository changed. Reopen the component from the current revision.",
          retryable: false,
        },
        { status: 409 },
      );
    }
    const repoKey = linkedRepo?.fullName ?? (typeof body.repoKey === "string" ? body.repoKey : "");
    const baseSha =
      (typeof body.baseSha === "string" && body.baseSha.trim() && body.baseSha.trim() !== "HEAD"
        ? body.baseSha.trim()
        : linkedRepo?.lastSyncedRef) ?? "";
    const packageRoot = linkedRepo?.rootPath ?? body.packageRoot ?? "";

    if (repoKey && baseSha) {
      const ws = await resolveAuthorizedComponentWorkspace({
        repoKey,
        baseSha,
        packageRoot,
        modulePath: body.modulePath,
        exportName: body.exportName,
        fallbackFiles: callerFiles,
      });
      resolvedRepoDir = ws.immutableCheckoutDir;
      missingSnapshot = !resolvedRepoDir;
      resolvedPackageRoot = ws.packageRoot || resolvedPackageRoot;
      resolvedNodeModulesDirs = ws.nodeModulesDirs.length > 0 ? ws.nodeModulesDirs : undefined;
      if ((!resolvedStylePaths || resolvedStylePaths.length === 0) && ws.stylePaths.length > 0) {
        resolvedStylePaths = ws.stylePaths;
      }
      if (ws.immutableCheckoutDir) {
        // When backed by the immutable git archive checkout on disk, let the preview bundler
        // resolve directly from the immutable tree (only overlaying non-checkout files if needed).
        resolvedFiles = [];
      } else if (ws.files.length > 0) {
        resolvedFiles = ws.files;
      }
    }
  }

  if (!resolvedRepoDir && resolvedFiles.length === 0) {
    return NextResponse.json(
      { error: "files or an authorized pinned repository projectId is required" },
      { status: 400 },
    );
  }

  const built = await buildLiveComponentPreviewDocument({
    files: resolvedFiles,
    repoDir: resolvedRepoDir,
    packageRoot: resolvedPackageRoot,
    nodeModulesDirs: resolvedNodeModulesDirs,
    modulePath: body.modulePath,
    exportName: body.exportName,
    initialProps: body.initialProps,
    initialCssVars: body.initialCssVars,
    initialReducedMotion: body.initialReducedMotion,
    context: body.context,
    stylePaths: resolvedStylePaths,
    childrenText: body.childrenText,
  });

  if (!built.ok) {
    // A standalone component may compile from a single file. When its imports
    // are missing, distinguish incomplete server preparation from broken JSX.
    if (missingSnapshot && /could not resolve|cannot find module/i.test(built.error)) {
      return NextResponse.json({
        ok: false,
        code: "SERVER_CHECKOUT_UNAVAILABLE",
        error: "This preview needs more files from the repository. Retry after the server has the linked revision and its dependencies.",
      }, { status: 422 });
    }
    return NextResponse.json({ ok: false, error: built.error }, { status: 422 });
  }

  return NextResponse.json({
    ok: true,
    html: built.html,
    compiledBytes: built.compiledBytes,
    mountedExport: built.mountedExport,
    mountedModule: built.mountedModule,
  });
}
