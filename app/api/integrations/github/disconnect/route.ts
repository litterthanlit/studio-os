import { NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import { extractBearerToken } from "@/lib/repo/github-app";
import { guardRequest } from "@/lib/security/api-guard";
import { traceFailure } from "@/lib/feedback-server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return traceFailure(await disconnectGithub(req), "import");
}

async function disconnectGithub(req: NextRequest) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: {
      namespace: "github-disconnect",
      limit: 20,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) {
    if (guarded.response.status !== 429) return guarded.response;
    return NextResponse.json({ error: "You’ve reached the GitHub request limit. Wait a little, then try again." },
      { status: 429, headers: guarded.response.headers });
  }

  const client = getConvexClient();
  if (!client) {
    return NextResponse.json({ error: "Studio can’t disconnect GitHub right now. Try again later." }, { status: 500 });
  }

  try {
    const bearerToken = extractBearerToken(req);
    if (bearerToken) {
      client.setAuth(bearerToken);
      try {
        const result = await client.mutation(api.githubRepos.disconnectGithub, {});
        return NextResponse.json(result);
      } finally {
        client.clearAuth();
      }
    }

    const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
    if (guarded.userId && serviceSecret) {
      const result = await client.mutation(api.githubRepos.disconnectGithubForServer, {
        serviceSecret,
        userId: guarded.userId as Id<"users">,
      });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  } catch {
    return NextResponse.json({ error: "Studio couldn’t confirm that GitHub disconnected. Refresh to check, then try again." }, { status: 502 });
  }
}
