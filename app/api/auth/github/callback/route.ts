import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import {
  assertReadOnlyGithubPermissions,
  exchangeGithubUserCode,
  fetchGithubUserId,
  getGithubAppConfig,
  getGithubAuthMode,
  listAllUserInstallations,
  signGithubOAuthState,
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

function parseExpectedInstallationId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

type ValidatedGithubInstallation = {
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
  readOnlyPerms: { contents: "read"; metadata: "read" };
  ownAccount: boolean;
  suspendedAt?: number;
};

/** The user's installations, each marked with whether it sits on the user's own GitHub account. */
async function listInstallationsWithOwnership(userAccessToken: string) {
  const [userId, { installations, complete }] = await Promise.all([
    fetchGithubUserId(userAccessToken),
    listAllUserInstallations(userAccessToken),
  ]);
  return {
    complete,
    installations: installations.map((inst) => ({
      ...inst,
      ownAccount: inst.accountType === "User" && inst.accountId === userId,
    })),
  };
}

function isMissingConvexFunctionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if ("data" in err && (err as { data?: unknown }).data !== undefined) return false;
  const message = err instanceof Error ? err.message : String(err);
  return /could not find (?:public )?function|function .* not found|no function named/i.test(message);
}

async function persistGithubInstallations(
  client: NonNullable<ReturnType<typeof getConvexClient>>,
  serviceSecret: string,
  userId: Id<"users">,
  installations: ValidatedGithubInstallation[],
  options: { pruneStale: boolean },
): Promise<void> {
  if (options.pruneStale) {
    try {
      await client.mutation(api.githubRepos.syncInstallationsForServer, {
        serviceSecret,
        userId,
        installations: installations.map((inst) => ({
          installationId: inst.installationId,
          accountLogin: inst.accountLogin,
          accountType: inst.accountType,
          repositorySelection: inst.repositorySelection,
          permissionsSnapshot: inst.readOnlyPerms,
          ownAccount: inst.ownAccount,
          ...(inst.suspendedAt !== undefined ? { suspendedAt: inst.suspendedAt } : {}),
        })),
      });
      return;
    } catch (err) {
      if (!isMissingConvexFunctionError(err)) {
        throw err;
      }
      console.warn(
        "[github-callback] syncInstallationsForServer not deployed yet; falling back to upsertInstallationForServer",
      );
    }
  } else {
    console.warn(
      "[github-callback] installation pagination did not complete; upserting without pruning stale rows",
    );
  }

  for (const inst of installations) {
    await client.mutation(api.githubRepos.upsertInstallationForServer, {
      serviceSecret,
      userId,
      installationId: inst.installationId,
      accountLogin: inst.accountLogin,
      accountType: inst.accountType,
      repositorySelection: inst.repositorySelection,
      permissionsSnapshot: inst.readOnlyPerms,
      ownAccount: inst.ownAccount,
      ...(inst.suspendedAt !== undefined ? { suspendedAt: inst.suspendedAt } : {}),
    });
  }
}

function setStateCookie(res: NextResponse, origin: string, state: string): void {
  res.cookies.set(GITHUB_OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https://"),
    path: "/api/auth/github",
    maxAge: 600,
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
    button { display: none; margin: 8px auto 0; padding: 8px 14px; border: 1px solid #3f3f46; border-radius: 6px; background: #18181b; color: #f5f5f5; font-size: 13px; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <p>${statusMessage}</p>
    <button id="close-btn" type="button">Close window</button>
  </main>
  <script>
    (function () {
      const targetOrigin = ${serializedOrigin};
      const payload = ${serializedPayload};
      const fallbackUrl = ${serializedFallback};
      const closeBtn = document.getElementById("close-btn");
      if (closeBtn) {
        closeBtn.addEventListener("click", function () { window.close(); });
      }
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, targetOrigin);
          window.close();
          if (closeBtn) closeBtn.style.display = "inline-block";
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
  const expectedInstallationId = parseExpectedInstallationId(searchParams.get("installation_id") ?? "");
  const oauthError = searchParams.get("error") ?? "";

  const authMode = getGithubAuthMode();
  if (authMode === "none") {
    return respondWithStatus(origin, "/home", "error", true);
  }

  if (!state || !cookieState || !statesMatch(state, cookieState)) {
    return respondWithStatus(origin, "/home", "error", true);
  }

  const verified = verifyGithubOAuthState(state);
  if (!verified) {
    return respondWithStatus(origin, "/home", "error", true);
  }

  const isPopup = Boolean(verified.popup);

  if (oauthError) {
    return respondWithStatus(origin, verified.returnTo, "cancelled", isPopup);
  }

  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  const client = getConvexClient();
  const config = getGithubAppConfig();
  if (!serviceSecret || !client || !config) {
    return respondWithStatus(origin, verified.returnTo, "error", isPopup);
  }

  if (!code) {
    if (setupAction === "request") {
      return respondWithStatus(origin, verified.returnTo, "pending", isPopup);
    }
    // If GitHub returned from installation/update without an OAuth `code`, sync
    // installations using the user's already-stored GitHub OAuth token when available.
    if (setupAction === "install" || setupAction === "update") {
      let listed: Awaited<ReturnType<typeof listInstallationsWithOwnership>> | null = null;
      try {
        const storedToken = await client.action(api.providerTokens.getAccessTokenForServer, {
          serviceSecret,
          userId: verified.userId as Id<"users">,
          provider: "github",
        });
        if (storedToken) {
          listed = await listInstallationsWithOwnership(storedToken);
        }
      } catch (err) {
        console.warn(
          "[github-callback] stored-token installation lookup unavailable, falling back to OAuth:",
          err instanceof Error ? err.message : err,
        );
      }

      if (listed !== null) {
        try {
          const validatedInstallations = listed.installations.map((inst) => ({
            ...inst,
            readOnlyPerms: assertReadOnlyGithubPermissions(inst.permissions),
          }));
          const sawExpectedInstallation =
            expectedInstallationId === null ||
            validatedInstallations.some((inst) => inst.installationId === expectedInstallationId);
          if (sawExpectedInstallation) {
            await persistGithubInstallations(
              client,
              serviceSecret,
              verified.userId as Id<"users">,
              validatedInstallations,
              { pruneStale: listed.complete },
            );
            if (validatedInstallations.length > 0) {
              return respondWithStatus(origin, verified.returnTo, "connected", isPopup);
            }
            return respondWithStatus(origin, verified.returnTo, "cancelled", isPopup);
          }
          // Stored token could not see the newly installed/updated installation_id;
          // fall through to a fresh OAuth authorize step so the user's token refreshes.
          console.warn(
            "[github-callback] stored token did not include installation_id; retrying OAuth",
          );
        } catch (err) {
          console.error("[github-callback] post-install sync failed:", err instanceof Error ? err.message : err);
          return respondWithStatus(origin, verified.returnTo, "error", isPopup);
        }
      }

      // Fall back to a fresh OAuth authorize step so the user connects without an error.
      const nextState = signGithubOAuthState({
        userId: verified.userId,
        returnTo: verified.returnTo,
        popup: isPopup,
        installAttempted: true,
      });
      const callbackUri = `${origin}/api/auth/github/callback`;
      const oauthUrl = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(config.clientId)}&redirect_uri=${encodeURIComponent(callbackUri)}&state=${encodeURIComponent(nextState)}`;
      const redirectRes = NextResponse.redirect(oauthUrl);
      setStateCookie(redirectRes, origin, nextState);
      return redirectRes;
    }
    return respondWithStatus(origin, verified.returnTo, "error", isPopup);
  }

  try {
    const callbackUrl = `${origin}/api/auth/github/callback`;

    const oauth = await exchangeGithubUserCode(code, callbackUrl);
    const { installations, complete } = await listInstallationsWithOwnership(oauth.accessToken);

    const validatedInstallations = installations.map((inst) => ({
      ...inst,
      readOnlyPerms: assertReadOnlyGithubPermissions(inst.permissions),
    }));

    await persistGithubInstallations(
      client,
      serviceSecret,
      verified.userId as Id<"users">,
      validatedInstallations,
      { pruneStale: complete },
    );

    try {
      const tokenResult = await client.action(api.providerTokens.storeTokensForServer, {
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
      if (tokenResult?.skippedReason === "encryption_key_missing") {
        // GitHub App repo access uses installation tokens minted from GITHUB_APP_PRIVATE_KEY,
        // so missing PROVIDER_TOKEN_ENCRYPTION_KEY on Convex should not block connecting.
        console.warn(
          "[github-callback] PROVIDER_TOKEN_ENCRYPTION_KEY is not configured on Convex; skipping encrypted user-token storage",
        );
      }
    } catch (tokenErr) {
      // Production Convex redacts ordinary Error messages to "Server Error" (e.g. before
      // Convex is redeployed with the typed skippedReason result). User-token persistence
      // is optional for GitHub App access, so warn and continue the connect/install flow.
      console.warn(
        "[github-callback] optional encrypted user-token storage failed; continuing GitHub App flow:",
        tokenErr instanceof Error ? tokenErr.message : tokenErr,
      );
    }

    // First-time user completed OAuth but has not installed the GitHub App on any
    // account yet: forward straight to the App installation screen in the same popup.
    if (validatedInstallations.length === 0) {
      if (verified.installAttempted || setupAction === "install") {
        return respondWithStatus(origin, verified.returnTo, "cancelled", isPopup);
      }
      const nextState = signGithubOAuthState({
        userId: verified.userId,
        returnTo: verified.returnTo,
        popup: isPopup,
        installAttempted: true,
      });
      const installUrl = `https://github.com/apps/${encodeURIComponent(config.appSlug)}/installations/new?state=${encodeURIComponent(nextState)}`;
      const redirectRes = NextResponse.redirect(installUrl);
      setStateCookie(redirectRes, origin, nextState);
      return redirectRes;
    }

    return respondWithStatus(origin, verified.returnTo, "connected", isPopup);
  } catch (err) {
    console.error("[github-callback] OAuth exchange failed:", err instanceof Error ? err.message : err);
    return respondWithStatus(origin, verified.returnTo, "error", isPopup);
  }
}
