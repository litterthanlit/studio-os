import { NextRequest, NextResponse } from "next/server";
import {
  getGithubAuthMode,
  listInstallationRepos,
  listUserGithubInstallationsFromConvex,
} from "@/lib/repo/github-app";
import { guardRequest } from "@/lib/security/api-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: {
      namespace: "github-repos",
      limit: 60,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) return guarded.response;

  const authMode = getGithubAuthMode();
  if (authMode === "none") {
    return NextResponse.json(
      { error: "The GitHub App is not configured on this deployment." },
      { status: 501 },
    );
  }

  const installationIdParam = req.nextUrl.searchParams.get("installationId");
  const query = req.nextUrl.searchParams.get("q") ?? undefined;

  try {
    const installations = await listUserGithubInstallationsFromConvex(req, guarded.userId);
    let targetInstallations = installations.filter((inst) => !inst.suspendedAt);

    if (installationIdParam) {
      const requestedId = Number(installationIdParam);
      if (!Number.isInteger(requestedId) || requestedId <= 0) {
        return NextResponse.json({ error: "Invalid installationId" }, { status: 400 });
      }
      const match = installations.find((inst) => inst.installationId === requestedId);
      if (!match) {
        return NextResponse.json({ error: "GitHub installation not found" }, { status: 403 });
      }
      if (match.suspendedAt) {
        return NextResponse.json({ error: "GitHub installation is suspended" }, { status: 403 });
      }
      targetInstallations = [match];
    }

    const repos: Array<{
      id: number;
      installationId: number;
      accountLogin: string;
      fullName: string;
      name: string;
      owner: string;
      private: boolean;
      defaultBranch: string;
      description: string | null;
      updatedAt: string | null;
      htmlUrl: string;
    }> = [];

    for (const inst of targetInstallations) {
      const list = await listInstallationRepos({
        installationId: inst.installationId,
        query,
        perPage: 100,
      });
      for (const repo of list) {
        repos.push({
          ...repo,
          installationId: inst.installationId,
          accountLogin: inst.accountLogin,
        });
      }
    }

    repos.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

    return NextResponse.json({ authMode, repos });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list GitHub repositories";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
