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
import { traceFailure } from "@/lib/feedback-server";

export const dynamic = "force-dynamic";
const unavailable = "Studio couldn’t load your GitHub repositories. Try again in a moment.";
const limited = "You’ve reached the GitHub request limit. Wait a little, then try again.";

type GithubRepoWarning = {
  installationId: number;
  accountLogin: string;
  code: "installation_incomplete" | "installation_revoked" | "installation_fetch_failed" | `installation_${InstallationBlock}`;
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
  return traceFailure(await githubRepos(req), "import");
}

async function githubRepos(req: NextRequest) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: {
      namespace: "github-repos",
      limit: 60,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) {
    if (guarded.response.status !== 429) return guarded.response;
    return NextResponse.json({ error: limited }, { status: 429, headers: guarded.response.headers });
  }

  const authMode = getGithubAuthMode();
  if (authMode === "none") {
    return NextResponse.json(
      { error: "GitHub import is unavailable here. Paste a public repository link or upload a folder." },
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
        return NextResponse.json({ error: "Choose a connected GitHub account and try again." }, { status: 400 });
      }
      const match = installations.find((inst) => inst.installationId === requestedId);
      if (!match) {
        return NextResponse.json({ error: "Reconnect your GitHub account and try again." }, { status: 403 });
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
    let rateLimited = false;

    for (const inst of targetInstallations) {
      try {
        const list = await listInstallationRepos({
          installationId: inst.installationId,
          query,
          perPage: 100,
        });
        succeededCount += 1;
        if (list.incomplete) {
          warnings.push({
            installationId: inst.installationId,
            accountLogin: inst.accountLogin,
            code: "installation_incomplete",
            message: "Only some repositories are shown. Adjust GitHub access to select the repositories you need.",
          });
        }
        for (const repo of list.repos) {
          repos.push({
            ...repo,
            installationId: inst.installationId,
            accountLogin: inst.accountLogin,
          });
        }
      } catch (instError) {
        const message =
          instError instanceof Error ? instError.message : "Failed to list GitHub repositories";
        if (message.startsWith("GITHUB_RATE_LIMITED:429")) rateLimited = true;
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
      }
    }

    if (
      targetInstallations.length > 0 &&
      succeededCount === 0 &&
      staleInstallationIds.length < targetInstallations.length
    ) {
      return NextResponse.json(
        {
          error: rateLimited ? limited : unavailable,
          warnings,
          staleInstallationIds,
        },
        { status: rateLimited ? 429 : 502 },
      );
    }

    repos.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

    return NextResponse.json({ authMode, repos, warnings, staleInstallationIds });
  } catch {
    return NextResponse.json({ error: unavailable }, { status: 502 });
  }
}
