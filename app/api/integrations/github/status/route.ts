import { NextRequest, NextResponse } from "next/server";
import {
  buildGithubAppManifest,
  getGithubAppConfig,
  getGithubAuthMode,
  getUserGithubIntegrationMetadataFromConvex,
  listUserGithubInstallationsFromConvex,
} from "@/lib/repo/github-app";
import { guardRequest } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: {
      namespace: "github-status",
      limit: 120,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) return guarded.response;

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
    if (authMode === "github-oauth") {
      const meta = await getUserGithubIntegrationMetadataFromConvex(req, guarded.userId);
      const accountLogin =
        meta?.metadata && typeof meta.metadata.accountLogin === "string"
          ? meta.metadata.accountLogin
          : null;
      return NextResponse.json({
        configured: true,
        authMode,
        permissionModel: "oauth-repo-scope",
        publicRepoImportEnabled: true,
        connected: Boolean(meta?.hasToken),
        accountLogin,
        appSlug: null,
        installations: [],
      });
    }

    const config = getGithubAppConfig()!;
    const rows = await listUserGithubInstallationsFromConvex(req, guarded.userId);
    const installations = rows.map((row) => ({
      installationId: row.installationId,
      accountLogin: row.accountLogin,
      accountType: row.accountType,
      repositorySelection: row.repositorySelection,
      suspendedAt: row.suspendedAt ?? null,
    }));

    return NextResponse.json({
      configured: true,
      authMode,
      permissionModel: "read-only",
      publicRepoImportEnabled: true,
      connected: installations.length > 0,
      accountLogin: installations[0]?.accountLogin ?? null,
      appSlug: config.appSlug,
      installations,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load GitHub status";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
