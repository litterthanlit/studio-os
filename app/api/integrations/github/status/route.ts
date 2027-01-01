import { NextRequest, NextResponse } from "next/server";
import {
  buildGithubAppManifest,
  getGithubAppConfig,
  getGithubAuthMode,
  listUserGithubInstallationsFromConvex,
} from "@/lib/repo/github-app";
import { INSTALLATION_BLOCK_MESSAGE, installationBlock } from "@/lib/repo/installation-access";
import { guardRequest } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { traceFailure } from "@/lib/feedback-server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return traceFailure(await githubStatus(req), "import");
}

async function githubStatus(req: NextRequest) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: {
      namespace: "github-status",
      limit: 120,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) {
    if (guarded.response.status !== 429) return guarded.response;
    return NextResponse.json({ error: "You’ve reached the GitHub request limit. Wait a little, then try again." },
      { status: 429, headers: guarded.response.headers });
  }

  const authMode = getGithubAuthMode();

  if (authMode === "none") {
    const origin = canonicalOriginFromRequest(req);
    return NextResponse.json({
      configured: false,
      authMode,
      permissionModel: "public-only",
      publicRepoImportEnabled: true,
      connected: false,
      accountLogin: null,
      appSlug: null,
      installations: [],
      manifest: buildGithubAppManifest(origin),
    });
  }

  try {
    const config = getGithubAppConfig()!;
    const rows = await listUserGithubInstallationsFromConvex(req, guarded.userId);
    const installations = rows.map((row) => {
      const block = installationBlock(row);
      return {
        installationId: row.installationId,
        accountLogin: row.accountLogin,
        accountType: row.accountType,
        repositorySelection: row.repositorySelection,
        suspendedAt: row.suspendedAt ?? null,
        blockedReason: block ? INSTALLATION_BLOCK_MESSAGE[block] : null,
      };
    });
    const readable = installations.filter((inst) => inst.blockedReason === null);

    return NextResponse.json({
      configured: true,
      authMode,
      permissionModel: "read-only",
      publicRepoImportEnabled: true,
      connected: readable.length > 0,
      accountLogin: readable[0]?.accountLogin ?? null,
      appSlug: config.appSlug,
      installations,
    });
  } catch {
    return NextResponse.json({ error: "Studio couldn’t check your GitHub connection. Try again in a moment." }, { status: 502 });
  }
}
