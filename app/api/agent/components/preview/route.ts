import { NextRequest, NextResponse } from "next/server";
import { authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { buildLiveComponentPreviewDocument } from "@/lib/components/live-component-preview";
import type { BindingScalarValue, RepoFileEntry } from "@/lib/components/live-component-types";

export const runtime = "nodejs";

/**
 * POST /api/agent/components/preview
 * Compiles an isolated HTML/CSS/JS live preview bundle for a real repository React component.
 */
export async function POST(req: NextRequest) {
  const auth = await authorizeAgentRequest(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const guarded = await readGuardedJson<{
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
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.compositionRequestBytes,
    rateLimit: {
      namespace: "agent-components-preview",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(auth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const body = guarded.body ?? {};
  if (!Array.isArray(body.files) || !body.modulePath || !body.exportName) {
    return NextResponse.json(
      { error: "files, modulePath, and exportName are required" },
      { status: 400 },
    );
  }

  const built = await buildLiveComponentPreviewDocument({
    files: body.files,
    modulePath: body.modulePath,
    exportName: body.exportName,
    packageRoot: body.packageRoot,
    initialProps: body.initialProps,
    initialCssVars: body.initialCssVars,
    initialReducedMotion: body.initialReducedMotion,
    context: body.context,
    stylePaths: body.stylePaths,
    childrenText: body.childrenText,
  });

  if (!built.ok) {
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
