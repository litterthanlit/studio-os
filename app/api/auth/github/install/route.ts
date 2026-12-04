import { NextRequest, NextResponse } from "next/server";
import {
  getGithubAppConfig,
  isGithubAppConfigured,
  signGithubOAuthState,
} from "@/lib/repo/github-app";
import { guardRequest } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { safeRedirectPath } from "@/lib/utils";

export const dynamic = "force-dynamic";

export const GITHUB_OAUTH_STATE_COOKIE = "github_oauth_state";
const STATE_MAX_AGE_SECONDS = 600;

export async function POST(req: NextRequest) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: {
      namespace: "github-install",
      limit: 20,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) return guarded.response;

  if (!isGithubAppConfigured()) {
    return NextResponse.json(
      {
        configured: false,
        error: "GitHub App is not configured on this deployment.",
      },
      { status: 501 },
    );
  }

  if (!guarded.userId) {
    return NextResponse.json(
      { error: "Sign in with a Convex account to connect GitHub." },
      { status: 401 },
    );
  }

  let returnTo = "/home";
  let action: "install" | "oauth" = "install";
  try {
    const raw = await req.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as { returnTo?: unknown; action?: unknown };
      if (typeof parsed.returnTo === "string") {
        returnTo = safeRedirectPath(parsed.returnTo, "/home");
      }
      if (parsed.action === "oauth") {
        action = "oauth";
      }
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const config = getGithubAppConfig()!;
  const origin = canonicalOriginFromRequest(req);
  const state = signGithubOAuthState({
    userId: guarded.userId,
    returnTo,
  });

  const authorizeUrl =
    action === "oauth"
      ? `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(config.clientId)}&redirect_uri=${encodeURIComponent(`${origin}/api/auth/github/callback`)}&state=${encodeURIComponent(state)}`
      : `https://github.com/apps/${encodeURIComponent(config.appSlug)}/installations/new?state=${encodeURIComponent(state)}`;

  const res = NextResponse.json({
    configured: true,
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
