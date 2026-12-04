import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import {
  assertReadOnlyGithubPermissions,
  exchangeGithubUserCode,
  isGithubAppConfigured,
  listUserInstallations,
  verifyGithubOAuthState,
} from "@/lib/repo/github-app";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { safeRedirectPath } from "@/lib/utils";
import { GITHUB_OAUTH_STATE_COOKIE } from "../install/route";

export const dynamic = "force-dynamic";

function statesMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function redirectWithStatus(
  origin: string,
  returnTo: string,
  status: "connected" | "cancelled" | "pending" | "error",
): NextResponse {
  const safePath = safeRedirectPath(returnTo, "/home");
  const target = new URL(safePath, origin);
  target.searchParams.set("github", status);
  const res = NextResponse.redirect(target);
  res.cookies.set(GITHUB_OAUTH_STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https://"),
    path: "/api/auth/github",
    maxAge: 0,
  });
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

  if (!isGithubAppConfigured()) {
    return redirectWithStatus(origin, "/home", "error");
  }

  if (!state || !cookieState || !statesMatch(state, cookieState)) {
    return redirectWithStatus(origin, "/home", "error");
  }

  const verified = verifyGithubOAuthState(state);
  if (!verified) {
    return redirectWithStatus(origin, "/home", "error");
  }

  if (oauthError) {
    return redirectWithStatus(origin, verified.returnTo, "cancelled");
  }

  if (!code) {
    if (setupAction === "request") {
      return redirectWithStatus(origin, verified.returnTo, "pending");
    }
    return redirectWithStatus(origin, verified.returnTo, "error");
  }

  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
  const client = getConvexClient();
  if (!serviceSecret || !client) {
    return redirectWithStatus(origin, verified.returnTo, "error");
  }

  try {
    const callbackUrl = `${origin}/api/auth/github/callback`;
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

    return redirectWithStatus(origin, verified.returnTo, "connected");
  } catch {
    return redirectWithStatus(origin, verified.returnTo, "error");
  }
}
