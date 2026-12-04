import { NextRequest, NextResponse } from "next/server";
import {
  getGithubAppConfig,
  listUserGithubInstallationsFromConvex,
} from "@/lib/repo/github-app";
import { guardRequest } from "@/lib/security/api-guard";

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

  const config = getGithubAppConfig();
  if (!config) {
    return NextResponse.json({
      configured: false,
      connected: false,
      appSlug: null,
      installations: [],
    });
  }

  try {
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
      connected: installations.length > 0,
      appSlug: config.appSlug,
      installations,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load GitHub status";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
