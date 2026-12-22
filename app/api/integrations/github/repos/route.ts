import { NextRequest, NextResponse } from "next/server";
import {
  getGithubAuthMode,
  listInstallationRepos,
  listUserGithubInstallationsFromConvex,
} from "@/lib/repo/github-app";
import {
  INSTALLATION_BLOCK_MESSAGE,
  installationBlock,
  type InstallationBlock,
} from "@/lib/repo/installation-access";
import { guardRequest } from "@/lib/security/api-guard";

export const dynamic = "force-dynamic";

type GithubRepoWarning = {
  installationId: number;
  accountLogin: string;
  code: "installation_revoked" | "installation_fetch_failed" | `installation_${InstallationBlock}`;
  message: string;
};

function isStaleOrRevokedInstallationError(message: string): boolean {
  if (/^GITHUB_(?:TOKEN_MINT|REPOS_FETCH)_FAILED:404(?::|$)/.test(message)) {
    return true;
  }
  if (
    /^GITHUB_(?:TOKEN_MINT|REPOS_FETCH)_FAILED:403(?::|$)/.test(message) &&
    !/rate limit/i.test(message)
  ) {
    return true;
  }
  return false;
}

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
    const warnings: GithubRepoWarning[] = [];
    const staleInstallationIds: number[] = [];
    let targetInstallations = installations.filter((inst) => installationBlock(inst) === null);

    if (installationIdParam) {
      const requestedId = Number(installationIdParam);
      if (!Number.isInteger(requestedId) || requestedId <= 0) {
        return NextResponse.json({ error: "Invalid installationId" }, { status: 400 });
      }
      const match = installations.find((inst) => inst.installationId === requestedId);
      if (!match) {
        return NextResponse.json({ error: "GitHub installation not found" }, { status: 403 });
      }
      const block = installationBlock(match);
      if (block) {
        return NextResponse.json({ error: INSTALLATION_BLOCK_MESSAGE[block] }, { status: 403 });
      }
      targetInstallations = [match];
    } else {
      for (const inst of installations) {
        const block = installationBlock(inst);
        if (block) {
          warnings.push({
            installationId: inst.installationId,
            accountLogin: inst.accountLogin,
            code: `installation_${block}`,
            message: `${inst.accountLogin}: ${INSTALLATION_BLOCK_MESSAGE[block]}`,
          });
        }
      }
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

    let succeededCount = 0;
    let lastErrorMessage: string | null = null;

    for (const inst of targetInstallations) {
      try {
        const list = await listInstallationRepos({
          installationId: inst.installationId,
          query,
          perPage: 100,
        });
        succeededCount += 1;
        for (const repo of list) {
          repos.push({
            ...repo,
            installationId: inst.installationId,
            accountLogin: inst.accountLogin,
          });
        }
      } catch (instError) {
        const message =
          instError instanceof Error ? instError.message : "Failed to list GitHub repositories";
        lastErrorMessage = message;
        const stale = isStaleOrRevokedInstallationError(message);
        if (stale) {
          staleInstallationIds.push(inst.installationId);
        }
        warnings.push({
          installationId: inst.installationId,
          accountLogin: inst.accountLogin,
          code: stale ? "installation_revoked" : "installation_fetch_failed",
          message: stale
            ? `GitHub access for ${inst.accountLogin} was revoked or uninstalled. Adjust GitHub access to refresh.`
            : `Could not load repositories for ${inst.accountLogin}.`,
        });
        console.warn(
          `[github-repos] skipping failed installation ${inst.installationId} (${inst.accountLogin}):`,
          message,
        );
      }
    }

    if (
      targetInstallations.length > 0 &&
      succeededCount === 0 &&
      staleInstallationIds.length < targetInstallations.length
    ) {
      return NextResponse.json(
        {
          error: lastErrorMessage ?? "Failed to list GitHub repositories",
          warnings,
          staleInstallationIds,
        },
        { status: 502 },
      );
    }

    repos.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

    return NextResponse.json({ authMode, repos, warnings, staleInstallationIds });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list GitHub repositories";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
