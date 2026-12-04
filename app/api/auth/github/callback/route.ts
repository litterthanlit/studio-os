import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import {
  assertReadOnlyGithubPermissions,
  exchangeGithubUserCode,
  exchangeGithubUserCodeWithOAuth,
  fetchGithubUserProfile,
  getGithubAuthMode,
  listUserInstallations,
  verifyGithubOAuthState,
} from "@/lib/repo/github-app";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { safeRedirectPath } from "@/lib/utils";
import { GITHUB_OAUTH_STATE_COOKIE } from "../install/route";

export const dynamic = "force-dynamic";

type GithubCallbackStatus = "connected" | "cancelled" | "pending" | "error";

const ALLOWED_CALLBACK_STATUSES = new Set<GithubCallbackStatus>([
  "connected",
  "cancelled",
  "pending",
  "error",
]);

const STATUS_MESSAGES: Record<GithubCallbackStatus, string> = {
  connected: "GitHub connected. You can close this window.",
  cancelled: "GitHub connection was cancelled.",
  pending: "GitHub installation request is pending approval.",
  error: "Could not complete GitHub connection.",
};

function statesMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function clearStateCookie(res: NextResponse, origin: string): void {
  res.cookies.set(GITHUB_OAUTH_STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https://"),
    path: "/api/auth/github",
    maxAge: 0,
  });
}

function respondWithStatus(
  origin: string,
  returnTo: string,
  status: GithubCallbackStatus,
  isPopup: boolean,
): NextResponse {
  const safeStatus: GithubCallbackStatus = ALLOWED_CALLBACK_STATUSES.has(status) ? status : "error";
  const safePath = safeRedirectPath(returnTo, "/home");
  const target = new URL(safePath, origin);
  target.searchParams.set("github", safeStatus);

  if (isPopup) {
    const serializedOrigin = JSON.stringify(origin).replace(/</g, "\\u003c");
    const serializedPayload = JSON.stringify({
      type: "studio-os:github-auth",
      status: safeStatus,
    }).replace(/</g, "\\u003c");
    const serializedFallback = JSON.stringify(target.toString()).replace(/</g, "\\u003c");
    const statusMessage = STATUS_MESSAGES[safeStatus];

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>GitHub Connection</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; min-height: 100vh; margin: 0; align-items: center; justify-content: center; background: #0a0a0a; color: #f5f5f5; }
    main { text-align: center; padding: 24px; max-width: 360px; }
    p { margin: 0 0 12px; font-size: 14px; line-height: 1.5; color: #d4d4d8; }
  </style>
</head>
<body>
  <main>
    <p>${statusMessage}</p>
  </main>
  <script>
    (function () {
      const targetOrigin = ${serializedOrigin};
      const payload = ${serializedPayload};
      const fallbackUrl = ${serializedFallback};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, targetOrigin);
          window.close();
          return;
        }
      } catch (_err) {
        // Fall through to full-page redirect
      }
      window.location.replace(fallbackUrl);
    })();
  </script>
</body>
</html>`;

    const res = new NextResponse(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
      },
    });
    clearStateCookie(res, origin);
    return res;
  }

  const res = NextResponse.redirect(target);
  clearStateCookie(res, origin);
  return res;
}

export async function GET(req: NextRequest) {
  const origin = canonicalOriginFromRequest(req);
  const searchParams = req.nextUrl.searchParams;
  const state = searchParams.get("state") ?? "";
  const cookieState = req.cookies.get(GITHUB_OAUTH_STATE_COOKIE)?.value ?? "";
  const code = searchParams.get("code") ?? "";
  const setupAction = searchParams.get("setup_action") ?? "";
  const oauthError = searchParams.get("error") ?? "";

  const authMode = getGithubAuthMode();
  if (authMode === "none") {
    return respondWithStatus(origin, "/home", "error", false);
  }

  if (!state || !cookieState || !statesMatch(state, cookieState)) {
    return respondWithStatus(origin, "/home", "error", false);
  }

  const verified = verifyGithubOAuthState(state);
  if (!verified) {
    return respondWithStatus(origin, "/home", "error", false);
  }

  const isPopup = Boolean(verified.popup);

  if (oauthError) {
    return respondWithStatus(origin, verified.returnTo, "cancelled", isPopup);
  }

  if (!code) {
    if (setupAction === "request") {
      return respondWithStatus(origin, verified.returnTo, "pending", isPopup);
    }
    return respondWithStatus(origin, verified.returnTo, "error", isPopup);
  }

  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
  const client = getConvexClient();
  if (!serviceSecret || !client) {
    return respondWithStatus(origin, verified.returnTo, "error", isPopup);
  }

  try {
    const callbackUrl = `${origin}/api/auth/github/callback`;

    if (authMode === "github-app") {
      const oauth = await exchangeGithubUserCode(code, callbackUrl);
      const installations = await listUserInstallations(oauth.accessToken);

      const validatedInstallations = installations.map((inst) => ({
        ...inst,
        readOnlyPerms: assertReadOnlyGithubPermissions(inst.permissions),
      }));

      await client.action(api.providerTokens.storeTokensForServer, {
        serviceSecret,
        userId: verified.userId as Id<"users">,
        provider: "github",
        accessToken: oauth.accessToken,
        refreshToken: oauth.refreshToken,
        scopes: oauth.scopes,
        expiresAt: oauth.expiresAt,
        metadata: {
          mode: "app",
          installationIds: validatedInstallations.map((i) => i.installationId),
        },
      });

      for (const inst of validatedInstallations) {
        await client.mutation(api.githubRepos.upsertInstallationForServer, {
          serviceSecret,
          userId: verified.userId as Id<"users">,
          installationId: inst.installationId,
          accountLogin: inst.accountLogin,
          accountType: inst.accountType,
          repositorySelection: inst.repositorySelection,
          permissionsSnapshot: inst.readOnlyPerms,
          suspendedAt: inst.suspendedAt,
        });
      }
    } else {
      const oauth = await exchangeGithubUserCodeWithOAuth(code, callbackUrl);
      const profile = await fetchGithubUserProfile(oauth.accessToken);

      await client.action(api.providerTokens.storeTokensForServer, {
        serviceSecret,
        userId: verified.userId as Id<"users">,
        provider: "github",
        accessToken: oauth.accessToken,
        refreshToken: oauth.refreshToken,
        scopes: oauth.scopes,
        expiresAt: oauth.expiresAt,
        metadata: {
          mode: "oauth",
          accountLogin: profile.login,
          avatarUrl: profile.avatarUrl,
        },
      });
    }

    return respondWithStatus(origin, verified.returnTo, "connected", isPopup);
  } catch {
    return respondWithStatus(origin, verified.returnTo, "error", isPopup);
  }
}
