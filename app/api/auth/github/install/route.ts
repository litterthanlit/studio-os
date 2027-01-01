import { NextRequest, NextResponse } from "next/server";
import {
  getGithubAppConfig,
  getGithubAuthMode,
  listUserGithubInstallationsFromConvex,
  resolveConvexUserId,
  signGithubOAuthState,
} from "@/lib/repo/github-app";
import { installationBlock } from "@/lib/repo/installation-access";
import { traceFailure } from "@/lib/feedback-server";
import { guardRequest } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { safeRedirectPath } from "@/lib/utils";

export const dynamic = "force-dynamic";

export const GITHUB_OAUTH_STATE_COOKIE = "github_oauth_state";
const STATE_MAX_AGE_SECONDS = 600;

export async function POST(req: NextRequest) {
  return traceFailure(await githubInstall(req), "import");
}

async function githubInstall(req: NextRequest) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: {
      namespace: "github-install",
      limit: 20,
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
    return NextResponse.json(
      {
        configured: false,
        authMode: "none",
        error: "The GitHub App is not configured on this deployment.",
      },
      { status: 501 },
    );
  }

  const userId = await resolveConvexUserId(req, guarded.userId);
  if (!userId) {
    return NextResponse.json(
      { error: "Sign in with a Convex account to connect GitHub." },
      { status: 401 },
    );
  }

  let returnTo = "/home";
  let action: "auto" | "install" | "oauth" = "auto";
  let popup = false;
  try {
    const raw = await req.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as {
        returnTo?: unknown;
        action?: unknown;
        popup?: unknown;
      };
      if (typeof parsed.returnTo === "string") {
        returnTo = safeRedirectPath(parsed.returnTo, "/home");
      }
      if (parsed.action === "oauth" || parsed.action === "install") {
        action = parsed.action;
      }
      if (typeof parsed.popup === "boolean") {
        popup = parsed.popup;
      }
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  let resolvedAction: "install" | "oauth";
  if (action === "auto") {
    // Start unconnected users on GitHub App OAuth so returning users who already
    // installed the App on GitHub connect in 1 click (never stuck on GitHub's
    // "updated installation" settings page). Users who already have installations
    // in Studio OS go straight to the installation picker to adjust repo access. Rows that
    // still need the account confirmed go through OAuth, which is the step that confirms it.
    try {
      const existing = await listUserGithubInstallationsFromConvex(req, userId);
      const needsConfirmation = existing.some((inst) => installationBlock(inst) === "unconfirmed");
      resolvedAction = existing.length > 0 && !needsConfirmation ? "install" : "oauth";
    } catch {
      resolvedAction = "oauth";
    }
  } else {
    resolvedAction = action;
  }

  const origin = canonicalOriginFromRequest(req);
  const state = signGithubOAuthState({
    userId,
    returnTo,
    popup,
    ...(resolvedAction === "install" ? { installAttempted: true } : {}),
  });

  const callbackUri = `${origin}/api/auth/github/callback`;
  const config = getGithubAppConfig()!;
  const authorizeUrl =
    resolvedAction === "oauth"
      ? `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(config.clientId)}&redirect_uri=${encodeURIComponent(callbackUri)}&state=${encodeURIComponent(state)}`
      : `https://github.com/apps/${encodeURIComponent(config.appSlug)}/installations/new?state=${encodeURIComponent(state)}`;

  const res = NextResponse.json({
    configured: true,
    authMode,
    authorizeUrl,
  });

  res.cookies.set(GITHUB_OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https://"),
    path: "/api/auth/github",
    maxAge: STATE_MAX_AGE_SECONDS,
  });

  return res;
}
